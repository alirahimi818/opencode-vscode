/**
 * Erkennung eines laufenden OpenCode-Hintergrund-Dienstes (Desktop-App,
 * `opencode serve --service`).
 *
 * Solange der Dienst läuft, schreibt er eine Live-State-Datei
 * (Linux/WSL: `~/.local/state/opencode/service.json`, respektive
 * `$XDG_STATE_HOME/opencode/`; Windows:
 * `%USERPROFILE%\.local\state\opencode\service.json`) mit dem Schema
 *
 *   { "id": "<uuid>", "version": "2.4.3", "url": "http://127.0.0.1:28894",
 *     "pid": 40952, "password": "<40 Zeichen>" }
 *
 * Beim Stoppen des Dienstes wird die Datei gelöscht. Nach einem Crash kann
 * ein veralteter Eintrag zurückbleiben (anderer/neuer Port) – deshalb wird
 * die Entdeckung immer mit einem HTTP-Health-Check bestätigt. Der Port ist
 * pro Dienst-Start zufällig, daher bleibt nur das Lesen der State-Datei
 * (und keine manuell gepflegte Einstellung) dauerhaft richtig.
 *
 * Dieses Modul ist bewusst vscode-frei (Node-APIs, injizierbare
 * Abhängigkeiten für Tests).
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";

/** Geparster Inhalt der Service-State-Datei. */
export interface ServiceState {
  /** Dienst-Instanz-ID (UUID). */
  id: string;
  /** OpenCode-Version des Dienstes, z. B. "2.4.3". */
  version: string;
  /** Basis-URL des laufenden Servers (ohne abschließenden Slash). */
  url: string;
  /** Prozess-ID des laufenden Dienstes. */
  pid: number;
  /** Server-Passwort (HTTP Basic, Username "opencode"). */
  password: string;
}

/** Ergebnis des Health-Checks: erreichbar, falsches Passwort oder tot. */
export type ProbeResult = "ok" | "auth-error" | "unreachable";

/** Ergebnis der Discovery (null = kein nutzbarer Dienst). */
export interface DiscoveredService {
  baseUrl: string;
  password: string;
  /** Version aus der State-Datei (leer, wenn das Feld fehlte). */
  version: string;
  /** PID des laufenden Dienstes. */
  pid: number;
}

/** Injizierbare Abhängigkeiten (Tests ohne echtes FS/Netzwerk). */
export interface DiscoveryDeps {
  /** Liest eine State-Datei; Default: node:fs. Fehler dürfen geworfen werden. */
  readStateFile?: (file: string) => Promise<string>;
  /** HTTP-Client für den Probe; Default: globaler fetch. */
  fetch?: (
    url: string,
    init?: { signal?: AbortSignal; headers?: Record<string, string> }
  ) => Promise<{ status: number }>;
}

/** State-Verzeichnis des OpenCode-Dienstes (plattformabhängig). */
export function serviceStateDir(): string {
  if (process.platform === "win32") {
    const user = process.env.USERPROFILE ?? homedir();
    return path.win32.join(user, ".local", "state", "opencode");
  }
  // Leeres XDG_STATE_HOME gilt laut XDG-Spec als nicht gesetzt.
  const state = process.env.XDG_STATE_HOME || path.posix.join(homedir(), ".local", "state");
  return path.posix.join(state, "opencode");
}

/** Kandidaten-State-Dateien (Kanalvarianten), in Prüf-Reihenfolge. */
export function serviceStateFiles(): string[] {
  const dir = serviceStateDir();
  const join = process.platform === "win32" ? path.win32.join : path.posix.join;
  return [join(dir, "service.json"), join(dir, "service-prod.json")];
}

/**
 * Parst und validiert eine State-Datei. null = nicht nutzbar (kein JSON,
 * fehlende/ungültige url, password oder pid). Der URL-Weg wird normalisiert
 * (abschließende Slashes gestrippt).
 */
export function parseServiceState(text: string): ServiceState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.url !== "string" || !/^https?:\/\//.test(o.url)) return null;
  if (typeof o.password !== "string" || o.password === "") return null;
  if (typeof o.pid !== "number" || !Number.isInteger(o.pid)) return null;
  return {
    id: typeof o.id === "string" ? o.id : "",
    version: typeof o.version === "string" ? o.version : "",
    url: o.url.replace(/\/+$/, ""),
    pid: o.pid,
    password: o.password
  };
}

/**
 * Liest die erste gültige State-Datei (service.json, dann
 * service-prod.json). null = keine vorhanden oder keine gültig.
 */
export async function readServiceState(deps: DiscoveryDeps = {}): Promise<ServiceState | null> {
  const read = deps.readStateFile ?? ((file: string) => readFile(file, "utf8"));
  for (const file of serviceStateFiles()) {
    let text: string;
    try {
      text = await read(file);
    } catch {
      continue; // Datei fehlt oder ist nicht lesbar → nächste Kandidatin
    }
    const state = parseServiceState(text);
    if (state) return state;
  }
  return null;
}

/**
 * Liveness-Check des Dienstes (HTTP Basic, Username "opencode"):
 * 200 = erreichbar, 401 = falsches Passwort (veraltete State-Datei),
 * sonst oder Netzwerkfehler = nicht erreichbar.
 */
export async function probeService(
  baseUrl: string,
  password: string,
  deps: DiscoveryDeps = {}
): Promise<ProbeResult> {
  const doFetch = deps.fetch ?? ((url, init) => fetch(url, init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await doFetch(`${baseUrl}/api/session?limit=1`, {
      signal: controller.signal,
      headers: {
        Authorization: "Basic " + Buffer.from("opencode:" + password, "utf8").toString("base64")
      }
    });
    if (res.status === 200) return "ok";
    if (res.status === 401) return "auth-error";
    return "unreachable";
  } catch {
    return "unreachable";
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Erkennt den laufenden Hintergrund-Dienst: State-Datei lesen und per
 * Health-Check bestätigen. null = keine State-Datei, ungültig oder der
 * Dienst antwortet nicht (veralteter Eintrag nach Crash, falsches Passwort,
 * Port belegt) – in diesen Fällen greift der Aufrufer auf das bisherige
 * Verhalten (eigener Server / manuelle Konfiguration) zurück.
 */
export async function discoverService(deps: DiscoveryDeps = {}): Promise<DiscoveredService | null> {
  const state = await readServiceState(deps);
  if (!state) return null;
  const probe = await probeService(state.url, state.password, deps);
  if (probe !== "ok") return null;
  return {
    baseUrl: state.url,
    password: state.password,
    version: state.version,
    pid: state.pid
  };
}
