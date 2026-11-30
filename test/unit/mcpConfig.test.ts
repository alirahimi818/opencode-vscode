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

describe("mcpConfig: Format-Erkennung", () => {
  it("leer/ohne mcp → v2", () => {
    expect(detectFormat("")).toBe("v2");
    expect(detectFormat('{"provider":{}}')).toBe("v2");
  });

  it("servers → v2, Einträge mit type direkt unter mcp → v1", () => {
    expect(detectFormat('{"mcp":{"servers":{}}}')).toBe("v2");
    expect(detectFormat('{"mcp":{"x":{"type":"local","command":["a"]}}}')).toBe("v1");
  });
});

describe("mcpConfig: Eintragen", () => {
  it("legt bei leerer Datei eine Konfiguration im v2-Format an", () => {
    const out = addServer("", "playwright", PW);
    expect(parse(out)).toEqual({
      $schema: "https://opencode.ai/config.json",
      mcp: { servers: { playwright: PW } }
    });
  });

  it("behält Kommentare und andere Schlüssel (z. B. provider) bei", () => {
    const text = '{\n  // eigener Provider\n  "provider": { "x": { "name": "X" } }\n}\n';
    const out = addServer(text, "playwright", PW);
    expect(out).toContain("// eigener Provider");
    const root = parse(out) as { provider: unknown; mcp: { servers: Record<string, unknown> } };
    expect(root.provider).toEqual({ x: { name: "X" } });
    expect(root.mcp.servers.playwright).toEqual(PW);
  });

  it("folgt dem vorhandenen v1-Format", () => {
    const text = '{"mcp":{"old":{"type":"local","command":["a"]}}}';
    const root = parse(addServer(text, "playwright", PW)) as { mcp: Record<string, unknown> };
    expect(root.mcp.playwright).toEqual(PW);
    expect(root.mcp.servers).toBeUndefined();
  });
});

describe("mcpConfig: (De)aktivieren und Entfernen", () => {
  it("v2: disabled setzen und wieder entfernen", () => {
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

  it("entfernt nur den genannten Server; Unbekanntes lässt den Text unverändert", () => {
    const two = addServer(addServer("", "a", PW), "b", PW);
    const out = removeServer(two, "a");
    expect(listConfigured(out).map((c) => c.name)).toEqual(["b"]);
    expect(removeServer(out, "gibtsnicht")).toBe(out);
    expect(setServerDisabled(out, "gibtsnicht", true)).toBe(out);
  });
});

describe("mcpConfig: Namen und Pfade", () => {
  it("validiert Server-Namen", () => {
    expect(isValidMcpName("playwright")).toBe(true);
    expect(isValidMcpName("my_server-2")).toBe(true);
    expect(isValidMcpName("")).toBe(false);
    expect(isValidMcpName("a/b")).toBe(false);
    expect(isValidMcpName("-x")).toBe(false);
  });

  it("globale Konfiguration respektiert XDG_CONFIG_HOME", () => {
    expect(globalConfigDir({ XDG_CONFIG_HOME: "/x/cfg" })).toBe("/x/cfg/opencode");
  });

  it("Projekt-Kandidaten in Lese-Reihenfolge; ohne Workspace keine", () => {
    expect(configCandidates("project", "/w/p")).toEqual([
      "/w/p/opencode.json",
      "/w/p/opencode.jsonc",
      "/w/p/.opencode/opencode.json",
      "/w/p/.opencode/opencode.jsonc"
    ]);
    expect(configCandidates("project")).toEqual([]);
  });
});

describe("mcpConfig: Vorlagen", () => {
  it("Playwright im Projekt: alle Dateien nach .playwright-mcp (cwd + --ignore-roots)", () => {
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

  it("Playwright global: kein cwd (Ordner fehlt in anderen Projekten), nur --output-dir", () => {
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

  it("andere Vorlagen unverändert, unbekannte → undefined", () => {
    expect(presetEntry("context7", "project")).toEqual({
      type: "remote",
      url: "https://mcp.context7.com/mcp"
    });
    expect(presetEntry("gibtsnicht", "project")).toBeUndefined();
  });
});
