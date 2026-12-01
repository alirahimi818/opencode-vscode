/**
 * ServiceDiscovery-Tests: State-Datei (Pfad je Plattform, Parsen,
 * Kandidaten-Auswahl), Health-Check (Probe) und der komplette
 * Discovery-Fluss. FS und Netzwerk werden über die injizierbaren
 * Abhängigkeiten mocked – kein echtes FS, kein echtes fetch.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  discoverService,
  parseServiceState,
  probeService,
  readServiceState,
  serviceStateDir,
  serviceStateFiles,
  type DiscoveryDeps
} from "../../src/serviceDiscovery";

const VALID_STATE = {
  id: "a1b2c3d4-e5f6",
  version: "2.4.3",
  url: "http://127.0.0.1:28894",
  pid: 40952,
  password: "service-pw"
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Pfade
// ---------------------------------------------------------------------------

describe("serviceStateDir", () => {
  it("nutzt XDG_STATE_HOME auf POSIX", () => {
    vi.stubEnv("XDG_STATE_HOME", "/xdg-state");
    expect(serviceStateDir()).toBe("/xdg-state/opencode");
  });

  it("nutzt ~/.local/state ohne XDG_STATE_HOME (POSIX)", () => {
    vi.stubEnv("XDG_STATE_HOME", "");
    vi.stubEnv("HOME", "/home/testuser");
    expect(serviceStateDir()).toBe("/home/testuser/.local/state/opencode");
  });

  it("nutzt %USERPROFILE% auf Windows", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    vi.stubEnv("USERPROFILE", "C:\\Users\\ali");
    expect(serviceStateDir()).toBe("C:\\Users\\ali\\.local\\state\\opencode");
  });
});

describe("serviceStateFiles", () => {
  it("liefert service.json vor service-prod.json", () => {
    vi.stubEnv("XDG_STATE_HOME", "/s");
    expect(serviceStateFiles()).toEqual([
      "/s/opencode/service.json",
      "/s/opencode/service-prod.json"
    ]);
  });

  it("nutzt Windows-Pfade unter win32", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    vi.stubEnv("USERPROFILE", "C:\\Users\\ali");
    expect(serviceStateFiles()).toEqual([
      "C:\\Users\\ali\\.local\\state\\opencode\\service.json",
      "C:\\Users\\ali\\.local\\state\\opencode\\service-prod.json"
    ]);
  });
});

// ---------------------------------------------------------------------------
// Parsen der State-Datei
// ---------------------------------------------------------------------------

describe("parseServiceState", () => {
  it("parst eine gültige State-Datei", () => {
    expect(parseServiceState(JSON.stringify(VALID_STATE))).toEqual(VALID_STATE);
  });

  it("stript abschließende Slashes von der URL", () => {
    const state = parseServiceState(
      JSON.stringify({ ...VALID_STATE, url: "http://127.0.0.1:28894//" })
    );
    expect(state?.url).toBe("http://127.0.0.1:28894");
  });

  it("toleriert fehlende id/version", () => {
    const { id: _id, version: _version, ...rest } = VALID_STATE;
    const state = parseServiceState(JSON.stringify(rest));
    expect(state).toMatchObject({
      url: VALID_STATE.url,
      pid: VALID_STATE.pid,
      password: VALID_STATE.password
    });
    expect(state?.id).toBe("");
    expect(state?.version).toBe("");
  });

  it.each([
    ["kein JSON", "{ nope"],
    ["JSON-Array", "[1, 2]"],
    ["URL fehlt", JSON.stringify({ password: "x", pid: 1 })],
    ["URL ohne Schema", JSON.stringify({ ...VALID_STATE, url: "127.0.0.1:8080" })],
    ["URL mit anderem Schema", JSON.stringify({ ...VALID_STATE, url: "ftp://127.0.0.1" })],
    ["Passwort fehlt", JSON.stringify({ url: "http://127.0.0.1:1", pid: 1 })],
    ["Passwort leer", JSON.stringify({ ...VALID_STATE, password: "" })],
    ["PID nicht ganzzahlig", JSON.stringify({ ...VALID_STATE, pid: 1.5 })],
    ["PID als String", JSON.stringify({ ...VALID_STATE, pid: "40952" })]
  ])("liefert null bei: %s", (_label, text) => {
    expect(parseServiceState(text)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Kandidaten-Auswahl (service.json → service-prod.json)
// ---------------------------------------------------------------------------

function fsMock(files: Record<string, string | Error>): DiscoveryDeps {
  return {
    readStateFile: async (file: string) => {
      const value = files[file];
      if (value === undefined) throw new Error("ENOENT: " + file);
      if (value instanceof Error) throw value;
      return value;
    }
  };
}

describe("readServiceState", () => {
  // Plattform-pfade (Tests laufen auf dem Host)
  const files = serviceStateFiles();
  const primary = files[0] as string;
  const channel = files[1] as string;

  it("bevorzugt service.json, wenn beide gültig sind", async () => {
    const deps = fsMock({
      [primary]: JSON.stringify(VALID_STATE),
      [channel]: JSON.stringify({ ...VALID_STATE, url: "http://127.0.0.1:9999" })
    });
    const state = await readServiceState(deps);
    expect(state?.url).toBe(VALID_STATE.url);
  });

  it("fällt auf service-prod.json zurück, wenn service.json fehlerhaft ist", async () => {
    const deps = fsMock({
      [primary]: "{ kaputt",
      [channel]: JSON.stringify({ ...VALID_STATE, pid: 7 })
    });
    const state = await readServiceState(deps);
    expect(state?.pid).toBe(7);
  });

  it("liefert null, wenn keine Datei existiert", async () => {
    expect(await readServiceState(fsMock({}))).toBeNull();
  });

  it("überspringt nicht lesbare Dateien", async () => {
    const deps = fsMock({ [primary]: new Error("EACCES"), [channel]: JSON.stringify(VALID_STATE) });
    const state = await readServiceState(deps);
    expect(state?.url).toBe(VALID_STATE.url);
  });
});

// ---------------------------------------------------------------------------
// Health-Check (Probe)
// ---------------------------------------------------------------------------

function fetchMock(status: number): { deps: DiscoveryDeps; calls: Array<unknown> } {
  const calls: Array<unknown> = [];
  return {
    deps: {
      fetch: async (url: string, init?: Record<string, unknown>) => {
        calls.push({ url, init });
        return { status };
      }
    },
    calls
  };
}

describe("probeService", () => {
  it("liefert ok bei 200 – mit Basic-Auth-Header", async () => {
    const { deps, calls } = fetchMock(200);
    expect(await probeService("http://127.0.0.1:28894", "pw", deps)).toBe("ok");
    const call = calls[0] as { url: string; init: { headers: Record<string, string> } };
    expect(call.url).toBe("http://127.0.0.1:28894/api/session?limit=1");
    expect(call.init.headers.Authorization).toBe(
      "Basic " + Buffer.from("opencode:pw", "utf8").toString("base64")
    );
  });

  it("liefert auth-error bei 401", async () => {
    expect(await probeService("http://127.0.0.1:1", "pw", fetchMock(401).deps)).toBe("auth-error");
  });

  it("liefert unreachable bei anderen Status", async () => {
    expect(await probeService("http://127.0.0.1:1", "pw", fetchMock(500).deps)).toBe("unreachable");
  });

  it("liefert unreachable bei Netzwerkfehlern", async () => {
    const deps: DiscoveryDeps = {
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      }
    };
    expect(await probeService("http://127.0.0.1:1", "pw", deps)).toBe("unreachable");
  });
});

// ---------------------------------------------------------------------------
// Kompletter Discovery-Fluss
// ---------------------------------------------------------------------------

describe("discoverService", () => {
  it("liefert URL + Passwort eines bestätigten Dienstes", async () => {
    const primary = serviceStateFiles()[0] as string;
    const fsDeps = fsMock({ [primary]: JSON.stringify(VALID_STATE) });
    const { deps: fetchDeps } = fetchMock(200);
    const service = await discoverService({ ...fsDeps, ...fetchDeps });
    expect(service).toEqual({
      baseUrl: VALID_STATE.url,
      password: VALID_STATE.password,
      version: VALID_STATE.version,
      pid: VALID_STATE.pid
    });
  });

  it("liefert null bei falschem Passwort (veraltete State-Datei)", async () => {
    const primary = serviceStateFiles()[0] as string;
    const fsDeps = fsMock({ [primary]: JSON.stringify(VALID_STATE) });
    const { deps: fetchDeps } = fetchMock(401);
    expect(await discoverService({ ...fsDeps, ...fetchDeps })).toBeNull();
  });

  it("liefert null ohne State-Datei (keine Probes)", async () => {
    const { deps: fetchDeps, calls } = fetchMock(200);
    expect(await discoverService({ ...fsMock({}), ...fetchDeps })).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
