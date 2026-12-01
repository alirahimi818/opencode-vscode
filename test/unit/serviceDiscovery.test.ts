/**
 * ServiceDiscovery tests: state file (path per platform, parsing, candidate
 * selection), health check (probe) and the complete discovery flow. FS and
 * network are mocked via the injectable dependencies – no real FS or fetch.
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
// Paths
// ---------------------------------------------------------------------------

describe("serviceStateDir", () => {
  it("uses XDG_STATE_HOME on POSIX", () => {
    vi.stubEnv("XDG_STATE_HOME", "/xdg-state");
    expect(serviceStateDir()).toBe("/xdg-state/opencode");
  });

  it("uses ~/.local/state without XDG_STATE_HOME (POSIX)", () => {
    vi.stubEnv("XDG_STATE_HOME", "");
    vi.stubEnv("HOME", "/home/testuser");
    expect(serviceStateDir()).toBe("/home/testuser/.local/state/opencode");
  });

  it("uses %USERPROFILE% on Windows", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    vi.stubEnv("USERPROFILE", "C:\\Users\\ali");
    expect(serviceStateDir()).toBe("C:\\Users\\ali\\.local\\state\\opencode");
  });
});

describe("serviceStateFiles", () => {
  it("returns service.json before service-prod.json", () => {
    vi.stubEnv("XDG_STATE_HOME", "/s");
    expect(serviceStateFiles()).toEqual([
      "/s/opencode/service.json",
      "/s/opencode/service-prod.json"
    ]);
  });

  it("uses Windows paths on win32", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    vi.stubEnv("USERPROFILE", "C:\\Users\\ali");
    expect(serviceStateFiles()).toEqual([
      "C:\\Users\\ali\\.local\\state\\opencode\\service.json",
      "C:\\Users\\ali\\.local\\state\\opencode\\service-prod.json"
    ]);
  });
});

// ---------------------------------------------------------------------------
// Parsing the state file
// ---------------------------------------------------------------------------

describe("parseServiceState", () => {
  it("parses a valid state file", () => {
    expect(parseServiceState(JSON.stringify(VALID_STATE))).toEqual(VALID_STATE);
  });

  it("strips trailing slashes from the URL", () => {
    const state = parseServiceState(
      JSON.stringify({ ...VALID_STATE, url: "http://127.0.0.1:28894//" })
    );
    expect(state?.url).toBe("http://127.0.0.1:28894");
  });

  it("tolerates missing id/version", () => {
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
    ["no JSON", "{ nope"],
    ["JSON array", "[1, 2]"],
    ["URL missing", JSON.stringify({ password: "x", pid: 1 })],
    ["URL without scheme", JSON.stringify({ ...VALID_STATE, url: "127.0.0.1:8080" })],
    ["URL with another scheme", JSON.stringify({ ...VALID_STATE, url: "ftp://127.0.0.1" })],
    ["password missing", JSON.stringify({ url: "http://127.0.0.1:1", pid: 1 })],
    ["password empty", JSON.stringify({ ...VALID_STATE, password: "" })],
    ["PID not an integer", JSON.stringify({ ...VALID_STATE, pid: 1.5 })],
    ["PID as string", JSON.stringify({ ...VALID_STATE, pid: "40952" })]
  ])("returns null for: %s", (_label, text) => {
    expect(parseServiceState(text)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Candidate selection (service.json → service-prod.json)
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
  // Platform paths (tests run on the host)
  const files = serviceStateFiles();
  const primary = files[0] as string;
  const channel = files[1] as string;

  it("prefers service.json when both are valid", async () => {
    const deps = fsMock({
      [primary]: JSON.stringify(VALID_STATE),
      [channel]: JSON.stringify({ ...VALID_STATE, url: "http://127.0.0.1:9999" })
    });
    const state = await readServiceState(deps);
    expect(state?.url).toBe(VALID_STATE.url);
  });

  it("falls back to service-prod.json when service.json is invalid", async () => {
    const deps = fsMock({
      [primary]: "{ kaputt",
      [channel]: JSON.stringify({ ...VALID_STATE, pid: 7 })
    });
    const state = await readServiceState(deps);
    expect(state?.pid).toBe(7);
  });

  it("returns null when no file exists", async () => {
    expect(await readServiceState(fsMock({}))).toBeNull();
  });

  it("skips unreadable files", async () => {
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
  it("returns ok on 200 – with Basic auth header", async () => {
    const { deps, calls } = fetchMock(200);
    expect(await probeService("http://127.0.0.1:28894", "pw", deps)).toBe("ok");
    const call = calls[0] as { url: string; init: { headers: Record<string, string> } };
    expect(call.url).toBe("http://127.0.0.1:28894/api/session?limit=1");
    expect(call.init.headers.Authorization).toBe(
      "Basic " + Buffer.from("opencode:pw", "utf8").toString("base64")
    );
  });

  it("returns auth-error on 401", async () => {
    expect(await probeService("http://127.0.0.1:1", "pw", fetchMock(401).deps)).toBe("auth-error");
  });

  it("returns unreachable on other statuses", async () => {
    expect(await probeService("http://127.0.0.1:1", "pw", fetchMock(500).deps)).toBe("unreachable");
  });

  it("returns unreachable on network errors", async () => {
    const deps: DiscoveryDeps = {
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      }
    };
    expect(await probeService("http://127.0.0.1:1", "pw", deps)).toBe("unreachable");
  });
});

// ---------------------------------------------------------------------------
// Complete discovery flow
// ---------------------------------------------------------------------------

describe("discoverService", () => {
  it("returns URL + password of a confirmed service", async () => {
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

  it("returns null on a wrong password (stale state file)", async () => {
    const primary = serviceStateFiles()[0] as string;
    const fsDeps = fsMock({ [primary]: JSON.stringify(VALID_STATE) });
    const { deps: fetchDeps } = fetchMock(401);
    expect(await discoverService({ ...fsDeps, ...fetchDeps })).toBeNull();
  });

  it("returns null without a state file (no probes)", async () => {
    const { deps: fetchDeps, calls } = fetchMock(200);
    expect(await discoverService({ ...fsMock({}), ...fetchDeps })).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
