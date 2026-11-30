/**
 * Verwaltet einen von der Erweiterung gestarteten lokalen OpenCode-Server
 * ("opencode serve") als Kinderprozess. Bewusst vscode-frei, damit die
 * Prozesslogik unit-testbar ist; die Extension-Datei liefert spawn,
 * Logging und Benachrichtigungen.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

export interface ServerProcessOptions {
  port: number;
  /** Wird als OPENCODE_SERVER_PASSWORD an den Prozess übergeben (leer = ohne Auth). */
  password?: string;
  /** Kommando für den OpenCode-CLI, Standard "opencode". */
  command?: string;
  /** Bind-Adresse, Standard "127.0.0.1" – der Server darf nie ins Netz lauschen. */
  hostname?: string;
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
}

export type ServerStartResult =
  | { started: true }
  | { started: false; reason: "already-running" }
  | { started: false; reason: "spawn-error"; error: string };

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

    let child: ChildProcess;
    try {
      child = options.spawn ? options.spawn(command, args, { env }) : spawn(command, args, { env });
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
