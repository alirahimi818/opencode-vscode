/**
 * Findet und bedient die OpenCode-CLI der aktuellen Umgebung (WSL/Linux,
 * macOS, Windows nativ) – Grundlage der Ersteinrichtung:
 *
 * - `locateCli`: konfigurierter Befehl → PATH → bekannte Installationsorte
 *   (der Extension Host erbt oft nicht den PATH der Login-Shell, z. B.
 *   fehlt `~/.opencode/bin` im VS-Code-Server unter WSL).
 * - `checkCli`: Version prüfen – die Extension braucht OpenCode 2 (v2-API).
 * - `installPlan`: Installationsweg für OpenCode 2 (Linux/macOS/WSL:
 *   offizieller Installer `opencode.ai/v2/install`; Windows: dessen
 *   Schritte als PowerShell-Skript, ohne npm). Das Skript unter
 *   `opencode.ai/install` und das npm-Paket `opencode-ai` installieren nur
 *   OpenCode 1.
 * - `startService`: `opencode service start` startet den offiziellen
 *   Hintergrund-Dienst (losgelöster Prozess, eine Instanz pro Benutzer,
 *   schreibt `service.json` für die Discovery). Live verifiziert (WSL,
 *   2.3.2): Rückkehr nach ~0,4 s, Ausgabe = URL, Port bleibt über
 *   `service restart` gleich, `service stop` entfernt die State-Datei.
 *
 * Bewusst vscode-frei (injizierbare Umgebung + Prozess-Runner für Tests).
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { resolveServerCommand, splitCommandLine } from "./serverProcess";

/** Mindest-Hauptversion der CLI (die Extension spricht die v2-API). */
export const MIN_CLI_MAJOR = 2;
/** Download-Seite (Desktop-App inkl. CLI) – Rückfall ohne Installer. */
export const DOWNLOAD_URL = "https://opencode.ai/download";

/** Umgebung für die Suche (injizierbar). */
export interface CliEnv {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  exists: (p: string) => boolean;
}

export function defaultCliEnv(): CliEnv {
  return { platform: process.platform, env: process.env, home: homedir(), exists: existsSync };
}

/** Ergebnis eines CLI-Aufrufs. */
export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type CliRunner = (command: string, args: string[], timeoutMs: number) => Promise<CliResult>;

/**
 * Führt die CLI aus (gleiche Auflösung wie der Server-Start: Windows-PATHEXT,
 * `.cmd`-Shims über die Shell, Befehlszeilen wie `wsl.exe -e …`).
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

/** Bekannte Installationsorte der CLI, in Prüf-Reihenfolge. */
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
      // Sidecar der Desktop-App (gleiche CLI, eigener Name)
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

/** Sucht ein Programm im PATH (Windows mit PATHEXT). */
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
 * True, wenn serverCommand eine Befehlszeile mit Argumenten ist (z. B.
 * `wsl.exe -e opencode`) und kein vorhandener Pfad. Solche Befehle laufen
 * in einer anderen Umgebung – die Service-Discovery dieser Umgebung sieht
 * deren State-Datei nicht, deshalb nutzt die Extension dafür weiterhin
 * den eigenen Server-Prozess.
 */
export function isCommandLine(configured: string, exists: (p: string) => boolean): boolean {
  const c = configured.trim();
  return c !== "" && !exists(c) && splitCommandLine(c).length > 1;
}

/** Gefundene CLI und woher sie stammt. */
export interface LocatedCli {
  command: string;
  source: "setting" | "path" | "known";
}

/**
 * Findet die CLI. Ein gesetzter, aber hier nicht vorhandener Pfad (z. B.
 * eine Linux-Pfad-Einstellung, die per Settings-Sync unter Windows landet)
 * fällt auf die automatische Suche zurück.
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

/** "opencode v2.3.2" / "2.4.3" → Version; null = nicht erkennbar. */
export function parseCliVersion(output: string): { text: string; major: number } | null {
  const m = output.match(/(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?/);
  if (!m) return null;
  return { text: m[0], major: Number(m[1]) };
}

export type CliCheck =
  | { kind: "ok"; command: string; version: string; source: LocatedCli["source"] }
  | { kind: "missing" }
  | { kind: "outdated"; command: string; version: string }
  | { kind: "broken"; command: string; message: string };

/** CLI finden und Version prüfen. */
export async function checkCli(
  configured: string,
  e: CliEnv = defaultCliEnv(),
  run: CliRunner = runCli
): Promise<CliCheck> {
  const located = locateCli(configured, e);
  if (!located) return { kind: "missing" };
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
 * Windows-Installer (PowerShell, ohne npm/Node): dieselben Schritte wie der
 * offizielle v2-Installer `opencode.ai/v2/install` – aktuelle Version über
 * `opencode.ai/update/api/latest/cli/npm`, Ziel `windows-x64`
 * (`-baseline` ohne AVX2) bzw. `windows-arm64`, Tarball aus der
 * npm-Registry, `package/bin/opencode.exe` nach `~/.opencode/bin`. Das
 * System-`tar.exe` (Windows 10+) entpackt – nicht ein Git-`tar` aus dem PATH,
 * das mit `C:\`-Pfaden nicht umgehen kann. Ergänzt den Benutzer-PATH (für
 * neue Terminals); die Extension selbst findet die CLI über knownCliPaths().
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

/** Installationsweg: Terminal-Befehl, ggf. mit vorher zu schreibendem Skript. */
export interface InstallPlan {
  commandLine: string;
  /** Windows: PowerShell-Skript, das vor dem Befehl nach `path` geschrieben wird. */
  script?: { path: string; content: string };
}

/** Offizieller Installationsweg für OpenCode 2; null = nur Download-Seite. */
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
 * Befehlszeile für ein Terminal: CLI mit Argumenten. POSIX-Shells: Pfad
 * in einfachen Anführungszeichen; Windows (PowerShell-Terminal der
 * Extension): Aufruf-Operator `&` mit Pfad in doppelten Anführungszeichen.
 * Befehlszeilen (`wsl.exe -e …`) bleiben unverändert.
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

/** Letzte URL-Zeile aus der Ausgabe von `opencode service start/status`. */
export function parseServiceUrl(output: string): string | null {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^https?:\/\/\S+$/.test(l));
  const last = lines[lines.length - 1];
  return last ? last.replace(/\/+$/, "") : null;
}

export type ServiceResult = { ok: true; url: string | null } | { ok: false; message: string };

/** `opencode service start|restart|stop`. */
export async function serviceCommand(
  cli: string,
  verb: "start" | "restart" | "stop",
  run: CliRunner = runCli
): Promise<ServiceResult> {
  const r = await run(cli, ["service", verb], 60000);
  if (r.code === 0) return { ok: true, url: parseServiceUrl(r.stdout) };
  const message = (r.stderr || r.stdout).trim() || `exit ${r.code ?? "?"}`;
  return { ok: false, message: firstLine(message) };
}

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== "") ?? text;
  return line.length > 300 ? line.slice(0, 300) + "…" : line;
}
