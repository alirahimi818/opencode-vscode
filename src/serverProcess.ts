/**
 * Verwaltet einen von der Erweiterung gestarteten lokalen OpenCode-Server
 * ("opencode serve") als Kinderprozess. Bewusst vscode-frei, damit die
 * Prozesslogik unit-testbar ist; die Extension-Datei liefert spawn,
 * Logging und Benachrichtigungen.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";

export interface ServerProcessOptions {
  port: number;
  /** Wird als OPENCODE_SERVER_PASSWORD an den Prozess übergeben (leer = ohne Auth). */
  password?: string;
  /** Kommando für den OpenCode-CLI, Standard "opencode". */
  command?: string;
  /** Bind-Adresse, Standard "127.0.0.1" – der Server darf nie ins Netz lauschen. */
  hostname?: string;
  /** Test-Injektion: Plattform (Default process.platform). */
  platform?: NodeJS.Platform;
  /** Test-Injektion: Prozessbaum beenden (Windows: taskkill /T /F). */
  killTree?: (pid: number) => void;
  /** Test-Injektion: eigenen spawn verwenden. */
  spawn?: (command: string, args: string[], options: ServerSpawnOptions) => ChildProcess;
  /** Jede stdout/stderr-Zeile des Servers (für den Output-Channel). */
  onOutput?: (line: string) => void;
  /** Prozess ist (nach einem erfolgreichen Start) mit dem Code beendet. */
  onExit?: (code: number | null, signal: string | null) => void;
  /** Start ist fehlgeschlagen (z. B. ENOENT, Kommando nicht im PATH). */
  onError?: (message: string) => void;
}

export interface ServerSpawnOptions {
  env: Record<string, string | undefined>;
  /** Über die Shell starten (Windows: .cmd/.bat-Shims). */
  shell?: boolean;
}

/** Wie der Server-Befehl tatsächlich gestartet wird. */
export interface ResolvedCommand {
  /** Ausführbare Datei (bzw. bei shell die komplette Befehlszeile). */
  file: string;
  args: string[];
  shell: boolean;
}

/** Zerlegt eine Befehlszeile in Teile ("…"/'…' gruppieren). */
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
 * Löst `opencodeChat.serverCommand` in Datei + Argumente auf.
 *
 * - Ein vorhandener Pfad gilt als Ganzes (auch mit Leerzeichen, z. B.
 *   `C:\Program Files\…`); sonst wird die Zeile zerlegt, sodass z. B.
 *   `wsl.exe -e opencode` möglich ist.
 * - Windows (live verifiziert mit dem Node von VS Code, v24): `spawn`
 *   findet ohne Endung nur `.exe` (ENOENT für den npm-Shim `opencode.cmd`)
 *   und verweigert `.cmd` ohne Shell (EINVAL, CVE-2024-27980). Daher wird
 *   im PATH mit PATHEXT gesucht; `.cmd`/`.bat` laufen über die Shell als
 *   eine fertig gequotete Befehlszeile.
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

/** Windows: ganzen Prozessbaum beenden (Server hinter einem .cmd-Shim). */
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

/** Hosts, bei denen ein lokaler Server-Start sicher ist. */
export const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/**
 * "opencode serve" ohne OPENCODE_SERVER_PASSWORD generiert ein Passwort
 * und gibt eine Zeile "server password <wert>" aus. Liefert den Wert oder
 * undefined, wenn die Zeile kein generiertes Passwort ist.
 * ANSI-Farbcodes (SGR) werden vorher entfernt – die Zeile kann farbig
 * umschlossen sein, und ein Nicht-Erkennen würde den Passwort-Neustart
 * dauerhaft blockieren.
 */
// SGR-Farbcodes (ESC [ … m); das ESC-Zeichen ist ein Kontrollzeichen,
// das der Regelausnahme-Comment legitimiert.
const SGR_COLOR_CODE = /\u001b\[[0-9;]*m/g; // eslint-disable-line no-control-regex

export function parseGeneratedPassword(line: string): string | undefined {
  const m = line.replace(SGR_COLOR_CODE, "").match(/^\s*server password (\S+)\s*$/);
  return m ? m[1] : undefined;
}

/** Zerlegt eine Server-Base-URL in Host und Port (Default 4096). */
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
 * True, wenn die Base-URL per unverschlüsseltem HTTP auf einen nicht-lokalen
 * Host zeigt – dann ginge der Basic-Auth-Header (Passwort) im Klartext
 * übers Netz. Ungültige URLs gelten nicht als unsicher (eigene Meldung).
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
 * Startet, überwacht und beendet genau einen "opencode serve"-Prozess.
 * Mehrere parallele Instanzen werden abgelehnt (already-running).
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
      // z. B. ENOENT, wenn das opencode-Binary fehlt – 'exit' folgt ggf. nicht.
      this.cleanup();
      options.onOutput?.(`[Fehler] ${err.message}`);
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
    // Windows: kill() träfe nur den direkten Kindprozess – bei einem
    // .cmd-Shim ist das cmd.exe, der eigentliche Server liefe verwaist
    // weiter (live verifiziert). taskkill /T beendet den ganzen Baum.
    if (this.platform === "win32" && typeof child.pid === "number") {
      try {
        this.killTree(child.pid);
        return;
      } catch {
        // Rückfall auf kill() unten.
      }
    }
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
    // Spätestens nach 3 s hart beenden, falls SIGTERM nicht greift.
    this.killTimer = setTimeout(() => {
      this.killTimer = null;
      if (this.child === child) {
        try {
          child.kill("SIGKILL");
        } catch {
          // bereits beendet
        }
      }
    }, 3000);
    this.killTimer.unref?.();
  }

  /** stop() + Lösen der Listener – beim Deactivate der Erweiterung aufrufen. */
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
