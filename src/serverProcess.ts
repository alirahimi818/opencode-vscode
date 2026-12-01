/**
 * Manages a local OpenCode server ("opencode serve") started by the
 * extension as a child process. Deliberately vscode-free so the process
 * logic is unit-testable; the extension file supplies spawn, logging and
 * notifications.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";

export interface ServerProcessOptions {
  port: number;
  /** Passed to the process as OPENCODE_SERVER_PASSWORD (empty = no auth). */
  password?: string;
  /** Command for the OpenCode CLI, default "opencode". */
  command?: string;
  /** Bind address, default "127.0.0.1" – the server must never listen on the network. */
  hostname?: string;
  /** Test injection: platform (default process.platform). */
  platform?: NodeJS.Platform;
  /** Test injection: kill the process tree (Windows: taskkill /T /F). */
  killTree?: (pid: number) => void;
  /** Test injection: custom spawn. */
  spawn?: (command: string, args: string[], options: ServerSpawnOptions) => ChildProcess;
  /** Every stdout/stderr line of the server (for the output channel). */
  onOutput?: (line: string) => void;
  /** Process exited with the code (after a successful start). */
  onExit?: (code: number | null, signal: string | null) => void;
  /** Start failed (e.g. ENOENT, command not on PATH). */
  onError?: (message: string) => void;
}

export interface ServerSpawnOptions {
  env: Record<string, string | undefined>;
  /** Start via the shell (Windows: .cmd/.bat shims). */
  shell?: boolean;
}

/** How the server command is actually started. */
export interface ResolvedCommand {
  /** Executable (or, with shell, the complete command line). */
  file: string;
  args: string[];
  shell: boolean;
}

/** Splits a command line into parts ("…"/'…' group). */
export function splitCommandLine(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

function quoteForCmd(arg: string): string {
  return /[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

/**
 * Resolves `opencodeChat.serverCommand` into file + arguments.
 *
 * - An existing path counts as a whole (even with spaces, e.g.
 *   `C:\Program Files\…`); otherwise the line is split so that e.g.
 *   `wsl.exe -e opencode` works.
 * - Windows (live verified with VS Code's Node, v24): without an extension
 *   `spawn` only finds `.exe` (ENOENT for the npm shim `opencode.cmd`) and
 *   refuses `.cmd` without a shell (EINVAL, CVE-2024-27980). Hence the PATH
 *   is searched with PATHEXT; `.cmd`/`.bat` run via the shell as one fully
 *   quoted command line.
 */
export function resolveServerCommand(
  command: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = existsSync
): ResolvedCommand {
  const trimmed = command.trim();
  const parts = exists(trimmed) ? [trimmed] : splitCommandLine(trimmed);
  const head = parts[0] ?? "opencode";
  const allArgs = [...parts.slice(1), ...args];
  if (platform !== "win32") return { file: head, args: allArgs, shell: false };

  const win = path.win32;
  const exts = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((e) => e.toLowerCase())
    .filter((e) => [".com", ".exe", ".bat", ".cmd"].includes(e));
  const withExt = (base: string): string | undefined => {
    if (win.extname(base) !== "" && exists(base)) return base;
    for (const e of exts) if (exists(base + e)) return base + e;
    return undefined;
  };
  let file: string | undefined;
  if (/[\\/]/.test(head)) {
    file = withExt(head);
  } else {
    const dirs = (env.PATH ?? env.Path ?? "").split(";").filter((d) => d.length > 0);
    for (const dir of dirs) {
      file = withExt(win.join(dir, head));
      if (file) break;
    }
  }
  const resolved = file ?? head;
  const ext = win.extname(resolved).toLowerCase();
  if (ext === ".cmd" || ext === ".bat") {
    return { file: [resolved, ...allArgs].map(quoteForCmd).join(" "), args: [], shell: true };
  }
  return { file: resolved, args: allArgs, shell: false };
}

export type ServerStartResult =
  | { started: true }
  | { started: false; reason: "already-running" }
  | { started: false; reason: "spawn-error"; error: string };

/** Windows: kill the whole process tree (server behind a .cmd shim). */
function defaultKillTree(pid: number): void {
  const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true
  });
  killer.on("error", () => undefined);
  killer.unref();
}

export interface ServerTarget {
  host: string;
  port: number;
}

/** Hosts for which starting a local server is safe. */
export const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/**
 * "opencode serve" without OPENCODE_SERVER_PASSWORD generates a password
 * and prints a line "server password <value>". Returns the value, or
 * undefined if the line is not a generated password.
 * ANSI color codes (SGR) are stripped first – the line may be colored, and
 * missing it would permanently block the password restart.
 */
// SGR color codes (ESC [ … m); ESC is a control character, hence the
// rule exception comment.
const SGR_COLOR_CODE = /\u001b\[[0-9;]*m/g; // eslint-disable-line no-control-regex

export function parseGeneratedPassword(line: string): string | undefined {
  const m = line.replace(SGR_COLOR_CODE, "").match(/^\s*server password (\S+)\s*$/);
  return m ? m[1] : undefined;
}

/** Splits a server base URL into host and port (default 4096). */
export function parseServerTarget(baseUrl: string): ServerTarget | null {
  try {
    const u = new URL(baseUrl);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const port = u.port !== "" ? Number(u.port) : 4096;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  } catch {
    return null;
  }
}

/**
 * True if the base URL points to a non-local host via unencrypted HTTP –
 * the Basic auth header (password) would then cross the network in plain
 * text. Invalid URLs do not count as insecure (separate message).
 */
export function isInsecureRemoteUrl(baseUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    return false;
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  return u.protocol === "http:" && !LOCAL_HOSTS.has(host);
}

/**
 * Starts, monitors and stops exactly one "opencode serve" process.
 * Parallel instances are rejected (already-running).
 */
export class ServerProcess {
  private child: ChildProcess | null = null;
  private killTimer: NodeJS.Timeout | null = null;
  private platform: NodeJS.Platform = process.platform;
  private killTree: (pid: number) => void = defaultKillTree;

  isRunning(): boolean {
    return this.child !== null;
  }

  start(options: ServerProcessOptions): ServerStartResult {
    if (this.child !== null) return { started: false, reason: "already-running" };

    const command = options.command ?? "opencode";
    const hostname = options.hostname ?? "127.0.0.1";
    const args = ["serve", "--port", String(options.port), "--hostname", hostname];
    const env: Record<string, string | undefined> = { ...process.env };
    if (options.password) env.OPENCODE_SERVER_PASSWORD = options.password;

    const platform = options.platform ?? process.platform;
    this.platform = platform;
    this.killTree = options.killTree ?? defaultKillTree;
    const resolved = resolveServerCommand(command, args, platform, env);
    const spawnOptions: ServerSpawnOptions = resolved.shell ? { env, shell: true } : { env };
    let child: ChildProcess;
    try {
      child = options.spawn
        ? options.spawn(resolved.file, resolved.args, spawnOptions)
        : spawn(resolved.file, resolved.args, spawnOptions);
    } catch (err) {
      return {
        started: false,
        reason: "spawn-error",
        error: err instanceof Error ? err.message : String(err)
      };
    }

    this.child = child;
    const pipe = (stream: NodeJS.ReadableStream | null): void => {
      stream?.on("data", (chunk: Buffer) => {
        for (const line of chunk.toString("utf8").split(/\r?\n/)) {
          if (line.trim() !== "") options.onOutput?.(line);
        }
      });
    };
    pipe(child.stdout);
    pipe(child.stderr);
    child.on("error", (err) => {
      // e.g. ENOENT if the opencode binary is missing – 'exit' may not follow.
      this.cleanup();
      options.onOutput?.(`[Error] ${err.message}`);
      options.onError?.(err.message);
    });
    child.on("exit", (code, signal) => {
      this.cleanup();
      options.onExit?.(code, signal);
    });
    child.unref?.();
    return { started: true };
  }

  stop(): void {
    const child = this.child;
    if (child === null) return;
    // Windows: kill() only hits the direct child – with a .cmd shim that is
    // cmd.exe and the actual server would keep running orphaned (live
    // verified). taskkill /T kills the whole tree.
    if (this.platform === "win32" && typeof child.pid === "number") {
      try {
        this.killTree(child.pid);
        return;
      } catch {
        // Fall back to kill() below.
      }
    }
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
    // Force kill after 3 s at the latest if SIGTERM does not work.
    this.killTimer = setTimeout(() => {
      this.killTimer = null;
      if (this.child === child) {
        try {
          child.kill("SIGKILL");
        } catch {
          // already exited
        }
      }
    }, 3000);
    this.killTimer.unref?.();
  }

  /** stop() + detach listeners – call on extension deactivate. */
  dispose(): void {
    this.stop();
    this.cleanup();
  }

  private cleanup(): void {
    if (this.killTimer !== null) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
    if (this.child !== null) {
      this.child.removeAllListeners();
      this.child = null;
    }
  }
}
