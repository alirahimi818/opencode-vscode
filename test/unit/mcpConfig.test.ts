import { describe, expect, it } from "vitest";
import { parse } from "jsonc-parser";
import {
  addServer,
  configCandidates,
  detectFormat,
  globalConfigDir,
  isValidMcpName,
  listConfigured,
  presetEntry,
  removeServer,
  setServerDisabled
} from "../../src/chat/mcpConfig";

const PW = { type: "local" as const, command: ["npx", "-y", "@playwright/mcp@latest"] };

describe("mcpConfig: format detection", () => {
  it("empty/without mcp → v2", () => {
    expect(detectFormat("")).toBe("v2");
    expect(detectFormat('{"provider":{}}')).toBe("v2");
  });

  it("servers → v2, entries with type directly under mcp → v1", () => {
    expect(detectFormat('{"mcp":{"servers":{}}}')).toBe("v2");
    expect(detectFormat('{"mcp":{"x":{"type":"local","command":["a"]}}}')).toBe("v1");
  });
});

describe("mcpConfig: adding", () => {
  it("creates a v2-format config for an empty file", () => {
    const out = addServer("", "playwright", PW);
    expect(parse(out)).toEqual({
      $schema: "https://opencode.ai/config.json",
      mcp: { servers: { playwright: PW } }
    });
  });

  it("keeps comments and other keys (e.g. provider)", () => {
    const text = '{\n  // custom provider\n  "provider": { "x": { "name": "X" } }\n}\n';
    const out = addServer(text, "playwright", PW);
    expect(out).toContain("// custom provider");
    const root = parse(out) as { provider: unknown; mcp: { servers: Record<string, unknown> } };
    expect(root.provider).toEqual({ x: { name: "X" } });
    expect(root.mcp.servers.playwright).toEqual(PW);
  });

  it("follows the existing v1 format", () => {
    const text = '{"mcp":{"old":{"type":"local","command":["a"]}}}';
    const root = parse(addServer(text, "playwright", PW)) as { mcp: Record<string, unknown> };
    expect(root.mcp.playwright).toEqual(PW);
    expect(root.mcp.servers).toBeUndefined();
  });
});

describe("mcpConfig: enabling/disabling and removing", () => {
  it("v2: set disabled and remove it again", () => {
    const base = addServer("", "pw", PW);
    const off = setServerDisabled(base, "pw", true);
    expect(listConfigured(off)).toEqual([{ name: "pw", disabled: true, format: "v2" }]);
    const on = setServerDisabled(off, "pw", false);
    expect(listConfigured(on)).toEqual([{ name: "pw", disabled: false, format: "v2" }]);
    expect((parse(on) as { mcp: { servers: { pw: object } } }).mcp.servers.pw).not.toHaveProperty(
      "disabled"
    );
  });

  it("v1: enabled:false", () => {
    const text = '{"mcp":{"pw":{"type":"local","command":["a"]}}}';
    const off = setServerDisabled(text, "pw", true);
    expect((parse(off) as { mcp: { pw: { enabled: boolean } } }).mcp.pw.enabled).toBe(false);
    expect(listConfigured(off)[0]?.disabled).toBe(true);
  });

  it("removes only the named server; unknown names leave the text unchanged", () => {
    const two = addServer(addServer("", "a", PW), "b", PW);
    const out = removeServer(two, "a");
    expect(listConfigured(out).map((c) => c.name)).toEqual(["b"]);
    expect(removeServer(out, "doesnotexist")).toBe(out);
    expect(setServerDisabled(out, "doesnotexist", true)).toBe(out);
  });
});

describe("mcpConfig: names and paths", () => {
  it("validates server names", () => {
    expect(isValidMcpName("playwright")).toBe(true);
    expect(isValidMcpName("my_server-2")).toBe(true);
    expect(isValidMcpName("")).toBe(false);
    expect(isValidMcpName("a/b")).toBe(false);
    expect(isValidMcpName("-x")).toBe(false);
  });

  it("global config respects XDG_CONFIG_HOME", () => {
    expect(globalConfigDir({ XDG_CONFIG_HOME: "/x/cfg" })).toBe("/x/cfg/opencode");
  });

  it("project candidates in read order; none without workspace", () => {
    expect(configCandidates("project", "/w/p")).toEqual([
      "/w/p/opencode.json",
      "/w/p/opencode.jsonc",
      "/w/p/.opencode/opencode.json",
      "/w/p/.opencode/opencode.jsonc"
    ]);
    expect(configCandidates("project")).toEqual([]);
  });
});

describe("mcpConfig: presets", () => {
  it("Playwright in project: all files go to .playwright-mcp (cwd + --ignore-roots)", () => {
    expect(presetEntry("playwright", "project")).toEqual({
      type: "local",
      command: [
        "npx",
        "-y",
        "@playwright/mcp@latest",
        "--headless",
        "--ignore-roots",
        "--output-dir",
        "."
      ],
      cwd: ".playwright-mcp"
    });
  });

  it("Playwright global: no cwd (folder missing in other projects), only --output-dir", () => {
    const e = presetEntry("playwright", "global");
    expect(e).toEqual({
      type: "local",
      command: [
        "npx",
        "-y",
        "@playwright/mcp@latest",
        "--headless",
        "--output-dir",
        ".playwright-mcp"
      ]
    });
  });

  it("other presets unchanged, unknown → undefined", () => {
    expect(presetEntry("context7", "project")).toEqual({
      type: "remote",
      url: "https://mcp.context7.com/mcp"
    });
    expect(presetEntry("doesnotexist", "project")).toBeUndefined();
  });
});
