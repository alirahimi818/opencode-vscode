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
  /** Browser server (Playwright, Chrome DevTools): window hidden or shown. */
  browser?: "headless" | "visible";
}

/** Presets for quick add (name = suggested key). */
export interface McpPreset {
  id: string;
  name: string;
  /** Display name in the recommended list. */
  title: string;
  entry: McpEntry;
  /** Remote server that needs a sign-in (`opencode mcp auth`, OAuth with dynamic registration). */
  signIn?: boolean;
}

/** Location for Playwright files (screenshots, snapshots) in the project. */
export const PLAYWRIGHT_DIR = ".playwright-mcp";

/**
 * Recommended servers (checked 2026-12: npm packages exist, remote URLs
 * answer MCP `initialize`; the sign-in servers support OAuth dynamic client
 * registration, which `opencode mcp auth` needs – GitHub, Supabase and Figma
 * do not or only for approved clients, so they are not listed).
 */
export const MCP_PRESETS: readonly McpPreset[] = [
  {
    // Headless: WSL/remote usually has no display ("Show browser" switches).
    id: "playwright",
    name: "playwright",
    title: "Playwright",
    entry: { type: "local", command: ["npx", "-y", "@playwright/mcp@latest", "--headless"] }
  },
  {
    id: "chrome-devtools",
    name: "chrome-devtools",
    title: "Chrome DevTools",
    entry: { type: "local", command: ["npx", "-y", "chrome-devtools-mcp@latest", "--headless"] }
  },
  {
    id: "context7",
    name: "context7",
    title: "Context7",
    entry: { type: "remote", url: "https://mcp.context7.com/mcp" }
  },
  {
    id: "deepwiki",
    name: "deepwiki",
    title: "DeepWiki",
    entry: { type: "remote", url: "https://mcp.deepwiki.com/mcp" }
  },
  {
    id: "grep",
    name: "grep",
    title: "Grep (GitHub code search)",
    entry: { type: "remote", url: "https://mcp.grep.app" }
  },
  {
    id: "microsoft-learn",
    name: "microsoft-learn",
    title: "Microsoft Learn",
    entry: { type: "remote", url: "https://learn.microsoft.com/api/mcp" }
  },
  {
    id: "sequential-thinking",
    name: "sequential-thinking",
    title: "Sequential Thinking",
    entry: {
      type: "local",
      command: ["npx", "-y", "@modelcontextprotocol/server-sequential-thinking"]
    }
  },
  {
    id: "sentry",
    name: "sentry",
    title: "Sentry",
    entry: { type: "remote", url: "https://mcp.sentry.dev/mcp" },
    signIn: true
  },
  {
    id: "linear",
    name: "linear",
    title: "Linear",
    entry: { type: "remote", url: "https://mcp.linear.app/mcp" },
    signIn: true
  },
  {
    id: "atlassian",
    name: "atlassian",
    title: "Atlassian (Jira, Confluence)",
    entry: { type: "remote", url: "https://mcp.atlassian.com/v1/mcp" },
    signIn: true
  },
  {
    id: "notion",
    name: "notion",
    title: "Notion",
    entry: { type: "remote", url: "https://mcp.notion.com/mcp" },
    signIn: true
  },
  {
    id: "stripe",
    name: "stripe",
    title: "Stripe",
    entry: { type: "remote", url: "https://mcp.stripe.com" },
    signIn: true
  },
  {
    id: "vercel",
    name: "vercel",
    title: "Vercel",
    entry: { type: "remote", url: "https://mcp.vercel.com" },
    signIn: true
  }
];

/** npm packages of MCP servers that drive a browser and know `--headless`. */
const BROWSER_PACKAGES = [/^@playwright\/mcp(@|$)/, /^chrome-devtools-mcp(@|$)/];

/** Index of the browser package in a local command, -1 = no browser server. */
function browserPackageIndex(command: unknown): number {
  if (!Array.isArray(command)) return -1;
  return command.findIndex(
    (c) => typeof c === "string" && BROWSER_PACKAGES.some((re) => re.test(c))
  );
}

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
  const withBrowser = (c: ConfiguredMcp, v: Record<string, unknown>): ConfiguredMcp => {
    if (browserPackageIndex(v.command) < 0) return c;
    const headless = (v.command as unknown[]).includes("--headless");
    return { ...c, browser: headless ? "headless" : "visible" };
  };
  if (isRecord(mcp.servers)) {
    for (const [name, v] of Object.entries(mcp.servers)) {
      if (isRecord(v))
        out.push(withBrowser({ name, disabled: v.disabled === true, format: "v2" }, v));
    }
  }
  for (const [name, v] of Object.entries(mcp)) {
    if (name === "servers" || name === "timeout") continue;
    if (isRecord(v) && typeof v.type === "string") {
      out.push(withBrowser({ name, disabled: v.enabled === false, format: "v1" }, v));
    }
  }
  return out;
}

/**
 * Shows or hides the browser window of a browser MCP server (Playwright,
 * Chrome DevTools): removes or adds `--headless` right after the package.
 * Unknown name or no browser server → text unchanged.
 */
export function setBrowserVisible(text: string, name: string, visible: boolean): string {
  const found = listConfigured(text).find((c) => c.name === name);
  if (!found?.browser) return text;
  const p = [...entryPath(found.format, name), "command"];
  const root = parseRoot(text);
  const entry: unknown =
    found.format === "v2"
      ? (root.mcp as { servers: Record<string, unknown> }).servers[name]
      : (root.mcp as Record<string, unknown>)[name];
  const command = (entry as { command: unknown[] }).command.filter((c) => c !== "--headless");
  if (!visible) command.splice(browserPackageIndex(command) + 1, 0, "--headless");
  return edit(text, p, command);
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
