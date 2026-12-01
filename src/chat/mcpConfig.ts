/**
 * Persistently add, enable/disable and remove MCP servers in
 * opencode.json(c). Deliberately vscode-free (unit-testable); text edits go
 * through jsonc-parser so the file's comments and formatting are preserved.
 *
 * Live verified (server 2.3.2):
 * - The server reads both forms: v2 `mcp: { servers: { <name>: {…} } }`
 *   and v1 `mcp: { <name>: {…} }`.
 * - It reloads file changes on its own after ~2 s (no restart).
 * - v2 disables with `disabled: true`, v1 with `enabled: false`.
 * - `PUT /api/experimental/mcp/{name}` only affects the runtime and writes
 *   nothing – hence this module for persistence.
 */
import { applyEdits, modify, parse, type JSONPath } from "jsonc-parser";
import * as os from "node:os";
import * as path from "node:path";

export interface McpLocalEntry {
  type: "local";
  command: string[];
  /** Working directory; relative = to the project folder (must exist). */
  cwd?: string;
  environment?: Record<string, string>;
}

export interface McpRemoteEntry {
  type: "remote";
  url: string;
  headers?: Record<string, string>;
}

export type McpEntry = McpLocalEntry | McpRemoteEntry;

export type McpConfigFormat = "v2" | "v1";

/** An MCP server entered in a config file. */
export interface ConfiguredMcp {
  name: string;
  disabled: boolean;
  format: McpConfigFormat;
}

/** Presets for quick add (name = suggested key). */
export interface McpPreset {
  id: string;
  name: string;
  entry: McpEntry;
}

/** Location for Playwright files (screenshots, snapshots) in the project. */
export const PLAYWRIGHT_DIR = ".playwright-mcp";

export const MCP_PRESETS: readonly McpPreset[] = [
  {
    // Headless: WSL/remote usually has no display.
    id: "playwright",
    name: "playwright",
    entry: { type: "local", command: ["npx", "-y", "@playwright/mcp@latest", "--headless"] }
  },
  {
    id: "context7",
    name: "context7",
    entry: { type: "remote", url: "https://mcp.context7.com/mcp" }
  }
];

/**
 * Concrete entry of a preset for the target scope.
 *
 * Playwright (live verified): explicitly named files land in the "workspace
 * root" – OpenCode reports the project folder via MCP roots, so screenshots
 * like `ui-main.png` ended up in the project. Project scope: `cwd`
 * `.playwright-mcp` (relative to the project, must exist) + `--ignore-roots`
 * + `--output-dir .` → all files land there. Globally the folder does not
 * exist in every project (missing `cwd` = startup error), so only
 * `--output-dir` for automatically named files.
 */
export function presetEntry(id: string, scope: "project" | "global"): McpEntry | undefined {
  const preset = MCP_PRESETS.find((p) => p.id === id);
  if (!preset) return undefined;
  if (id !== "playwright" || preset.entry.type !== "local") return preset.entry;
  return scope === "project"
    ? {
        type: "local",
        command: [...preset.entry.command, "--ignore-roots", "--output-dir", "."],
        cwd: PLAYWRIGHT_DIR
      }
    : { type: "local", command: [...preset.entry.command, "--output-dir", PLAYWRIGHT_DIR] };
}

/** Allowed MCP server keys (path segment of the server API). */
export function isValidMcpName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name);
}

const FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } };

const EMPTY_CONFIG = '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function parseRoot(text: string): Record<string, unknown> {
  const root: unknown = parse(text, [], { allowTrailingComma: true });
  return isRecord(root) ? root : {};
}

/**
 * Format of the existing mcp section: `servers` → v2; entries with `type`
 * directly under `mcp` → v1; empty/missing → v2 (server 2.x form).
 */
export function detectFormat(text: string): McpConfigFormat {
  const mcp = parseRoot(text).mcp;
  if (!isRecord(mcp)) return "v2";
  if (isRecord(mcp.servers)) return "v2";
  const v1 = Object.values(mcp).some((v) => isRecord(v) && typeof v.type === "string");
  return v1 ? "v1" : "v2";
}

/** All MCP servers entered in the file (both forms). */
export function listConfigured(text: string): ConfiguredMcp[] {
  const mcp = parseRoot(text).mcp;
  if (!isRecord(mcp)) return [];
  const out: ConfiguredMcp[] = [];
  if (isRecord(mcp.servers)) {
    for (const [name, v] of Object.entries(mcp.servers)) {
      if (isRecord(v)) out.push({ name, disabled: v.disabled === true, format: "v2" });
    }
  }
  for (const [name, v] of Object.entries(mcp)) {
    if (name === "servers" || name === "timeout") continue;
    if (isRecord(v) && typeof v.type === "string") {
      out.push({ name, disabled: v.enabled === false, format: "v1" });
    }
  }
  return out;
}

function entryPath(format: McpConfigFormat, name: string): JSONPath {
  return format === "v2" ? ["mcp", "servers", name] : ["mcp", name];
}

function edit(text: string, p: JSONPath, value: unknown): string {
  return applyEdits(text, modify(text, p, value, FORMAT));
}

/** Adds a server (overwrites an entry with the same name). */
export function addServer(text: string, name: string, entry: McpEntry): string {
  const base = text.trim().length === 0 ? EMPTY_CONFIG : text;
  return edit(base, entryPath(detectFormat(base), name), entry);
}

/** Sets the persistent enabled state; unknown name → text unchanged. */
export function setServerDisabled(text: string, name: string, disabled: boolean): string {
  const found = listConfigured(text).find((c) => c.name === name);
  if (!found) return text;
  const p = entryPath(found.format, name);
  // Enabled = remove the switch (server default) instead of writing false/true.
  return found.format === "v2"
    ? edit(text, [...p, "disabled"], disabled ? true : undefined)
    : edit(text, [...p, "enabled"], disabled ? false : undefined);
}

/** Removes a server; unknown name → text unchanged. */
export function removeServer(text: string, name: string): string {
  const found = listConfigured(text).find((c) => c.name === name);
  if (!found) return text;
  return edit(text, entryPath(found.format, name), undefined);
}

/** Base directory of the global OpenCode config (XDG). */
export function globalConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME;
  return path.join(xdg && xdg.length > 0 ? xdg : path.join(os.homedir(), ".config"), "opencode");
}

/**
 * Config file candidates in read order. The first existing one is edited;
 * if none exists, the first is created.
 */
export function configCandidates(scope: "project" | "global", workspaceDir?: string): string[] {
  if (scope === "global") {
    const dir = globalConfigDir();
    return [path.join(dir, "opencode.json"), path.join(dir, "opencode.jsonc")];
  }
  if (!workspaceDir) return [];
  return [
    path.join(workspaceDir, "opencode.json"),
    path.join(workspaceDir, "opencode.jsonc"),
    path.join(workspaceDir, ".opencode", "opencode.json"),
    path.join(workspaceDir, ".opencode", "opencode.jsonc")
  ];
}

// ---------------------------------------------------------------------------
// Agent todo list (`experimental.todo`)
// ---------------------------------------------------------------------------
//
// Enables the `todowrite` tool – per the server schema "Off by default in
// every build" (2.4.3). The server reloads the file on its own after ~2–4 s
// (live verified); the project file overrides the global one.

/** Value of `experimental.todo` in the file (undefined = not set). */
export function todoFlag(text: string): boolean | undefined {
  const experimental = parseRoot(text).experimental;
  if (!isRecord(experimental)) return undefined;
  return typeof experimental.todo === "boolean" ? experimental.todo : undefined;
}

/** Sets `experimental.todo` (comments/formatting are preserved). */
export function setTodoFlag(text: string, enabled: boolean): string {
  const base = text.trim().length === 0 ? EMPTY_CONFIG : text;
  return edit(base, ["experimental", "todo"], enabled);
}
