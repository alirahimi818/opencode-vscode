/**
 * Detection of a running OpenCode background service (desktop app,
 * `opencode serve --service`).
 *
 * While running, the service writes a live state file (Linux/WSL:
 * `~/.local/state/opencode/service.json`, or `$XDG_STATE_HOME/opencode/`;
 * Windows: `%USERPROFILE%\.local\state\opencode\service.json`) with the
 * schema
 *
 *   { "id": "<uuid>", "version": "2.4.3", "url": "http://127.0.0.1:28894",
 *     "pid": 40952, "password": "<40 chars>" }
 *
 * The file is deleted when the service stops. After a crash a stale entry
 * may remain (different/new port) – so discovery is always confirmed by an
 * HTTP health check. The port is random per service start, so only reading
 * the state file (not a manually maintained setting) stays correct.
 *
 * Deliberately vscode-free (Node APIs, injectable dependencies for tests).
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";

/** Parsed content of the service state file. */
export interface ServiceState {
  /** Service instance ID (UUID). */
  id: string;
  /** The service's OpenCode version, e.g. "2.4.3". */
  version: string;
  /** Base URL of the running server (no trailing slash). */
  url: string;
  /** Process ID of the running service. */
  pid: number;
  /** Server password (HTTP Basic, username "opencode"). */
  password: string;
}

/** Health check result: reachable, wrong password or dead. */
export type ProbeResult = "ok" | "auth-error" | "unreachable";

/** Discovery result (null = no usable service). */
export interface DiscoveredService {
  baseUrl: string;
  password: string;
  /** Version from the state file (empty if the field was missing). */
  version: string;
  /** PID of the running service. */
  pid: number;
}

/** Injectable dependencies (tests without real FS/network). */
export interface DiscoveryDeps {
  /** Reads a state file; default: node:fs. May throw. */
  readStateFile?: (file: string) => Promise<string>;
  /** HTTP client for the probe; default: global fetch. */
  fetch?: (
    url: string,
    init?: { signal?: AbortSignal; headers?: Record<string, string> }
  ) => Promise<{ status: number }>;
}

/** State directory of the OpenCode service (platform-dependent). */
export function serviceStateDir(): string {
  if (process.platform === "win32") {
    const user = process.env.USERPROFILE ?? homedir();
    return path.win32.join(user, ".local", "state", "opencode");
  }
  // Per the XDG spec an empty XDG_STATE_HOME counts as unset.
  const state = process.env.XDG_STATE_HOME || path.posix.join(homedir(), ".local", "state");
  return path.posix.join(state, "opencode");
}

/** Candidate state files (channel variants), in check order. */
export function serviceStateFiles(): string[] {
  const dir = serviceStateDir();
  const join = process.platform === "win32" ? path.win32.join : path.posix.join;
  return [join(dir, "service.json"), join(dir, "service-prod.json")];
}

/**
 * Parses and validates a state file. null = unusable (no JSON,
 * missing/invalid url, password or pid). The URL is normalized (trailing
 * slashes stripped).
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
 * Reads the first valid state file (service.json, then service-prod.json).
 * null = none present or none valid.
 */
export async function readServiceState(deps: DiscoveryDeps = {}): Promise<ServiceState | null> {
  const read = deps.readStateFile ?? ((file: string) => readFile(file, "utf8"));
  for (const file of serviceStateFiles()) {
    let text: string;
    try {
      text = await read(file);
    } catch {
      continue; // file missing or unreadable → next candidate
    }
    const state = parseServiceState(text);
    if (state) return state;
  }
  return null;
}

/**
 * Liveness check of the service (HTTP Basic, username "opencode"):
 * 200 = reachable, 401 = wrong password (stale state file), anything else
 * or a network error = unreachable.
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
 * Detects the running background service: reads the state file and
 * confirms it with a health check. null = no state file, invalid, or the
 * service does not respond (stale entry after a crash, wrong password, port
 * taken) – the caller then falls back to the previous behavior (own server /
 * manual configuration).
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
