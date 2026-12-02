/**
 * Finds and drives the OpenCode CLI of the current environment (WSL/Linux,
 * macOS, native Windows) – basis of the first-run setup:
 *
 * - `locateCli`: configured command → PATH → known install locations (the
 *   extension host often does not inherit the login shell's PATH, e.g.
 *   `~/.opencode/bin` is missing in the VS Code server under WSL).
 * - `checkCli`: checks the version – the extension needs OpenCode 2 (v2 API).
 * - `installPlan`: install path for OpenCode 2 (Linux/macOS/WSL: official
 *   installer `opencode.ai/v2/install`; Windows: its steps as a PowerShell
 *   script, without npm). The script at `opencode.ai/install` and the npm
 *   package `opencode-ai` only install OpenCode 1.
 * - `startService`: `opencode service start` starts the official background
 *   service (detached process, one instance per user, writes `service.json`
 *   for discovery). Live verified (WSL, 2.3.2): returns after ~0.4 s,
 *   output = URL, port stays the same across `service restart`,
 *   `service stop` removes the state file.
 *
 * Deliberately vscode-free (injectable environment + process runner for tests).
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { resolveServerCommand, splitCommandLine } from "./serverProcess";

/** Minimum CLI major version (the extension speaks the v2 API). */
export const MIN_CLI_MAJOR = 2;
/** Download page (desktop app incl. CLI) – fallback without an installer. */
export const DOWNLOAD_URL = "https://opencode.ai/download";

/** Environment for the search (injectable). */
export interface CliEnv {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  exists: (p: string) => boolean;
}

export function defaultCliEnv(): CliEnv {
  return { platform: process.platform, env: process.env, home: homedir(), exists: existsSync };
}

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type CliRunner = (command: string, args: string[], timeoutMs: number) => Promise<CliResult>;

/**
 * Runs the CLI (same resolution as the server start: Windows PATHEXT, `.cmd`
 * shims via the shell, command lines like `wsl.exe -e …`).
 */
export const runCli: CliRunner = (command, args, timeoutMs) =>
  new Promise((resolve) => {
    const r = resolveServerCommand(command, args);
    execFile(
      r.file,
      r.args,
      { timeout: timeoutMs, shell: r.shell, windowsHide: true, encoding: "utf8" },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ code: 0, stdout, stderr });
          return;
        }
        const code = typeof err.code === "number" ? err.code : null;
        resolve({ code: code ?? 1, stdout: stdout ?? "", stderr: stderr || err.message });
      }
    );
  });

/** Known CLI install locations, in check order. */
export function knownCliPaths(e: CliEnv): string[] {
  if (e.platform === "win32") {
    const w = path.win32;
    const profile = e.env.USERPROFILE || e.home;
    const local = e.env.LOCALAPPDATA || w.join(profile, "AppData", "Local");
    const roaming = e.env.APPDATA || w.join(profile, "AppData", "Roaming");
    return [
      w.join(profile, ".opencode", "bin", "opencode.exe"),
      w.join(roaming, "npm", "opencode.cmd"),
      w.join(local, "Programs", "opencode-cli", "opencode.exe"),
      w.join(profile, "scoop", "shims", "opencode.exe"),
      w.join(e.env.ProgramData || "C:\\ProgramData", "chocolatey", "bin", "opencode.exe"),
      // Desktop app sidecar (same CLI, different name)
      w.join(local, "Programs", "ai.opencode.desktop", "resources", "opencode-cli.exe")
    ];
  }
  const p = path.posix;
  return [
    p.join(e.home, ".opencode", "bin", "opencode"),
    p.join(e.home, ".local", "bin", "opencode"),
    p.join(e.home, ".bun", "bin", "opencode"),
    p.join(e.home, ".npm-global", "bin", "opencode"),
    "/usr/local/bin/opencode",
    "/opt/homebrew/bin/opencode",
    "/home/linuxbrew/.linuxbrew/bin/opencode",
    "/usr/bin/opencode",
    "/snap/bin/opencode"
  ];
}

/** Searches a program on the PATH (Windows with PATHEXT). */
export function findInPath(name: string, e: CliEnv): string | undefined {
  if (e.platform === "win32") {
    const r = resolveServerCommand(name, [], "win32", e.env, e.exists);
    const file = r.shell ? (splitCommandLine(r.file)[0] ?? "") : r.file;
    return path.win32.isAbsolute(file) && e.exists(file) ? file : undefined;
  }
  for (const dir of (e.env.PATH ?? "").split(":")) {
    if (dir === "") continue;
    const candidate = path.posix.join(dir, name);
    if (e.exists(candidate)) return candidate;
  }
  return undefined;
}

/**
 * True if serverCommand is a command line with arguments (e.g.
 * `wsl.exe -e opencode`) and not an existing path. Such commands run in
 * another environment – this environment's service discovery cannot see
 * their state file, so the extension keeps using its own server process.
 */
export function isCommandLine(configured: string, exists: (p: string) => boolean): boolean {
  const c = configured.trim();
  return c !== "" && !exists(c) && splitCommandLine(c).length > 1;
}

/** Located CLI and where it came from. */
export interface LocatedCli {
  command: string;
  source: "setting" | "path" | "known";
}

/**
 * Finds the CLI. A configured path that does not exist here (e.g. a Linux
 * path setting that reached Windows via Settings Sync) falls back to the
 * automatic search.
 */
export function locateCli(configured: string, e: CliEnv): LocatedCli | null {
  const c = configured.trim();
  if (c !== "" && c !== "opencode") {
    if (e.exists(c)) return { command: c, source: "setting" };
    if (isCommandLine(c, e.exists)) return { command: c, source: "setting" };
    if (!/[\\/]/.test(c)) {
      const found = findInPath(c, e);
      if (found) return { command: found, source: "setting" };
    }
  }
  const inPath = findInPath("opencode", e);
  if (inPath) return { command: inPath, source: "path" };
  for (const p of knownCliPaths(e)) if (e.exists(p)) return { command: p, source: "known" };
  return null;
}

/**
 * Every CLI the automatic search can see, in search order: all PATH hits,
 * then the known install locations (deduplicated). Needed because the v2
 * installer (also `opencode upgrade --major`) installs into
 * `~/.opencode/bin` and leaves an old 1.x binary in e.g. `~/.local/bin`,
 * which often comes first on the PATH.
 */
export function cliCandidates(e: CliEnv): LocatedCli[] {
  const out: LocatedCli[] = [];
  const seen = new Set<string>();
  const add = (command: string, source: LocatedCli["source"]): void => {
    const key = e.platform === "win32" ? command.toLowerCase() : command;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ command, source });
  };
  if (e.platform === "win32") {
    const found = findInPath("opencode", e);
    if (found) add(found, "path");
  } else {
    for (const dir of (e.env.PATH ?? "").split(":")) {
      if (dir === "") continue;
      const candidate = path.posix.join(dir, "opencode");
      if (e.exists(candidate)) add(candidate, "path");
    }
  }
  for (const p of knownCliPaths(e)) if (e.exists(p)) add(p, "known");
  return out;
}

/** "opencode v2.3.2" / "2.4.3" → version; null = not recognizable. */
export function parseCliVersion(output: string): { text: string; major: number } | null {
  const m = output.match(/(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?/);
  if (!m) return null;
  return { text: m[0], major: Number(m[1]) };
}

export type CliCheck =
  | {
      kind: "ok";
      command: string;
      version: string;
      source: LocatedCli["source"];
      /** An outdated CLI found earlier in the search (e.g. 1.x first on the PATH). */
      shadowed?: { command: string; version: string };
    }
  | { kind: "missing" }
  | { kind: "outdated"; command: string; version: string }
  | { kind: "broken"; command: string; message: string };

/**
 * Finds the CLI and checks its version. An explicitly configured CLI is
 * taken as is; with the automatic search an outdated hit does not end the
 * search – the first OpenCode 2 among all candidates wins.
 */
export async function checkCli(
  configured: string,
  e: CliEnv = defaultCliEnv(),
  run: CliRunner = runCli
): Promise<CliCheck> {
  const located = locateCli(configured, e);
  if (!located) return { kind: "missing" };
  const first = await checkOne(located, run);
  if (first.kind === "ok" || located.source === "setting") return first;
  for (const c of cliCandidates(e)) {
    if (c.command === located.command) continue;
    const r = await checkOne(c, run);
    if (r.kind !== "ok") continue;
    return first.kind === "outdated"
      ? { ...r, shadowed: { command: first.command, version: first.version } }
      : r;
  }
  return first;
}

async function checkOne(located: LocatedCli, run: CliRunner): Promise<CliCheck> {
  const r = await run(located.command, ["--version"], 20000);
  const version = parseCliVersion(`${r.stdout}\n${r.stderr}`);
  if (!version) {
    const message = (r.stderr || r.stdout).trim() || `exit ${r.code ?? "?"}`;
    return { kind: "broken", command: located.command, message: firstLine(message) };
  }
  if (version.major < MIN_CLI_MAJOR) {
    return { kind: "outdated", command: located.command, version: version.text };
  }
  return { kind: "ok", command: located.command, version: version.text, source: located.source };
}

/**
 * Windows installer (PowerShell, no npm/Node): same steps as the official
 * v2 installer `opencode.ai/v2/install` – latest version via
 * `opencode.ai/update/api/latest/cli/npm`, target `windows-x64`
 * (`-baseline` without AVX2) or `windows-arm64`, tarball from the npm
 * registry, `package/bin/opencode.exe` to `~/.opencode/bin`. Extracted with
 * the system `tar.exe` (Windows 10+) – not a Git `tar` from the PATH, which
 * cannot handle `C:\` paths. Extends the user PATH (for new terminals); the
 * extension itself finds the CLI via knownCliPaths().
 */
export const WINDOWS_INSTALL_PS1 = String.raw`param(
  [string]$InstallDir = (Join-Path $env:USERPROFILE ".opencode\bin"),
  [switch]$NoPath
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$meta = Invoke-RestMethod "https://opencode.ai/update/api/latest/cli/npm"
$version = $meta.version
$package = $meta.metadata.package
if (-not $version -or -not $package) { throw "Could not determine the latest OpenCode version." }
$scope = $package -replace "/cli$", ""

$arch = "x64"
if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64" -or $env:PROCESSOR_ARCHITEW6432 -eq "ARM64") { $arch = "arm64" }
$target = "windows-$arch"
if ($arch -eq "x64") {
  try {
    $k = Add-Type -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(int f);' -Name K32 -Namespace OpencodeChatInstall -PassThru
    if (-not $k::IsProcessorFeaturePresent(40)) { $target = "$target-baseline" }
  } catch { }
}

$file = "cli-$target-$version.tgz"
$url = "https://registry.npmjs.org/$scope/cli-$target/-/$file"
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("opencode-install-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  Write-Host "Downloading OpenCode $version ($target) ..."
  Invoke-WebRequest -Uri $url -OutFile (Join-Path $tmp $file) -UseBasicParsing
  & "$env:SystemRoot\System32\tar.exe" -xzf (Join-Path $tmp $file) -C $tmp
  if ($LASTEXITCODE -ne 0) { throw "tar failed (exit $LASTEXITCODE)" }
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  Copy-Item (Join-Path $tmp "package\bin\opencode.exe") (Join-Path $InstallDir "opencode.exe") -Force
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}

if (-not $NoPath) {
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if (-not $userPath) { $userPath = "" }
  if (-not (($userPath -split ";") -contains $InstallDir)) {
    $newPath = (($userPath.TrimEnd(";") + ";" + $InstallDir).TrimStart(";"))
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    Write-Host "Added $InstallDir to the user PATH (applies to new terminals)."
  }
}

& (Join-Path $InstallDir "opencode.exe") --version
Write-Host "OpenCode installed: $(Join-Path $InstallDir 'opencode.exe')"
`;

/** Install path: terminal command, optionally with a script to write first. */
export interface InstallPlan {
  commandLine: string;
  /** Windows: PowerShell script written to `path` before the command. */
  script?: { path: string; content: string };
}

/** Official install path for OpenCode 2; null = download page only. */
export function installPlan(e: CliEnv): InstallPlan | null {
  if (e.platform === "win32") {
    const profile = e.env.USERPROFILE || e.home;
    const temp = e.env.TEMP || path.win32.join(profile, "AppData", "Local", "Temp");
    const scriptPath = path.win32.join(temp, "opencode-chat-install.ps1");
    return {
      commandLine: `powershell -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`,
      script: { path: scriptPath, content: WINDOWS_INSTALL_PS1 }
    };
  }
  if (findInPath("curl", e)) {
    return { commandLine: "curl -fsSL https://opencode.ai/v2/install | bash" };
  }
  if (findInPath("wget", e)) {
    return { commandLine: "wget -qO- https://opencode.ai/v2/install | bash" };
  }
  return null;
}

/**
 * Command line for a terminal: CLI with arguments. POSIX shells: path in
 * single quotes; Windows (the extension's PowerShell terminal): call
 * operator `&` with the path in double quotes. Command lines
 * (`wsl.exe -e …`) stay unchanged.
 */
export function terminalCommand(
  cli: string,
  args: string[],
  platform: NodeJS.Platform,
  exists: (p: string) => boolean = existsSync
): string {
  const tail = args.length > 0 ? " " + args.join(" ") : "";
  if (isCommandLine(cli, exists)) return cli + tail;
  if (platform === "win32") return `& "${cli.replace(/"/g, '`"')}"${tail}`;
  return `'${cli.replace(/'/g, "'\\''")}'${tail}`;
}

/** Last URL line from the output of `opencode service start/status`. */
export function parseServiceUrl(output: string): string | null {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^https?:\/\/\S+$/.test(l));
  const last = lines[lines.length - 1];
  return last ? last.replace(/\/+$/, "") : null;
}

export type ServiceResult =
  | { ok: true; url: string | null }
  | {
      ok: false;
      /** Short form for banner/notification: first line + last meaningful line. */
      message: string;
      /** Full output (capped) for the log – holds the server's stderr. */
      detail: string;
      /** The service port is taken by another program (`opencode service set port` helps). */
      portInUse?: number;
    };

/** `opencode service start|restart|stop`. */
export async function serviceCommand(
  cli: string,
  verb: "start" | "restart" | "stop",
  run: CliRunner = runCli
): Promise<ServiceResult> {
  const r = await run(cli, ["service", verb], 60000);
  if (r.code === 0) return { ok: true, url: parseServiceUrl(r.stdout) };
  const output = [r.stderr, r.stdout].map((x) => x.trim()).filter((x) => x !== "");
  const full = output.join("\n") || `exit ${r.code ?? "?"}`;
  const portInUse = parsePortInUse(full);
  return {
    ok: false,
    message: summarizeError(full),
    detail: full.length > 4000 ? full.slice(0, 4000) + "…" : full,
    ...(portInUse !== null ? { portInUse } : {})
  };
}

/**
 * "Managed service port 49374 on 127.0.0.1 is already in use by another
 * process" (server 2.4.x) → 49374; null = a different error.
 */
export function parsePortInUse(text: string): number | null {
  const m =
    text.match(/service port (\d+)\b[^\n]*already in use/i) ??
    text.match(/Is port (\d+) in use\?/i);
  if (!m) return null;
  const port = Number(m[1]);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

/** `opencode service set port <port>` – the port takes effect on the next start. */
export async function serviceSetPort(
  cli: string,
  port: number,
  run: CliRunner = runCli
): Promise<{ ok: true } | { ok: false; message: string }> {
  const r = await run(cli, ["service", "set", "port", String(port)], 30000);
  if (r.code === 0) return { ok: true };
  const full = [r.stderr, r.stdout]
    .map((x) => x.trim())
    .filter((x) => x !== "")
    .join("\n");
  return { ok: false, message: summarizeError(full || `exit ${r.code ?? "?"}`) };
}

/**
 * "Server process exited with code 1" alone says nothing – the service
 * appends the server's stderr below it. Shows the first line plus the
 * actual cause: the next `…Error: …` line, otherwise the last line that is
 * neither a stack frame nor just brackets.
 */
function summarizeError(text: string): string {
  const head = firstLine(text);
  const rest = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && l !== head && !/^at\s/.test(l) && /[A-Za-z0-9]/.test(l));
  const cause = rest.find((l) => /^\w*Error:\s*\S/.test(l)) ?? rest[rest.length - 1];
  if (!cause) return head;
  return `${head} – ${cause.length > 300 ? cause.slice(0, 300) + "…" : cause}`;
}

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== "") ?? text;
  return line.length > 300 ? line.slice(0, 300) + "…" : line;
}
