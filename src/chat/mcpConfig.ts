/**
 * MCP-Server dauerhaft in opencode.json(c) eintragen, (de)aktivieren und
 * entfernen. Bewusst vscode-frei (unit-testbar); Textänderungen laufen über
 * jsonc-parser, damit Kommentare und Formatierung der Datei erhalten bleiben.
 *
 * Live verifiziert (Server 2.3.2):
 * - Der Server liest beide Formen: v2 `mcp: { servers: { <name>: {…} } }`
 *   und v1 `mcp: { <name>: {…} }`.
 * - Änderungen an der Datei lädt er nach ~2 s selbst neu (kein Neustart).
 * - v2 deaktiviert mit `disabled: true`, v1 mit `enabled: false`.
 * - `PUT /api/experimental/mcp/{name}` wirkt nur zur Laufzeit und schreibt
 *   nichts – deshalb dieses Modul für die Persistenz.
 */
import { applyEdits, modify, parse, type JSONPath } from "jsonc-parser";
import * as os from "node:os";
import * as path from "node:path";

export interface McpLocalEntry {
  type: "local";
  command: string[];
  /** Arbeitsverzeichnis; relativ = zum Projektordner (muss existieren). */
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

/** Ein in einer Konfigurationsdatei eingetragener MCP-Server. */
export interface ConfiguredMcp {
  name: string;
  disabled: boolean;
  format: McpConfigFormat;
}

/** Vorlagen für den Schnell-Eintrag (Name = Vorschlag für den Schlüssel). */
export interface McpPreset {
  id: string;
  name: string;
  entry: McpEntry;
}

/** Ablage für Playwright-Dateien (Screenshots, Snapshots) im Projekt. */
export const PLAYWRIGHT_DIR = ".playwright-mcp";

export const MCP_PRESETS: readonly McpPreset[] = [
  {
    // Headless: unter WSL/Remote gibt es meist kein Display.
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
 * Konkreter Eintrag einer Vorlage für den Ziel-Scope.
 *
 * Playwright (live verifiziert): Dateien mit explizitem Namen landen in der
 * „Workspace-Root“ – OpenCode meldet per MCP-roots den Projektordner, daher
 * lagen Screenshots wie `ui-main.png` im Projekt. Projekt-Scope: `cwd`
 * `.playwright-mcp` (relativ zum Projekt, muss existieren) + `--ignore-roots`
 * + `--output-dir .` → alle Dateien landen dort. Global gibt es den Ordner
 * nicht in jedem Projekt (fehlendes `cwd` = Startfehler), daher nur
 * `--output-dir` für automatisch benannte Dateien.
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

/** Erlaubte Schlüssel für MCP-Server (Pfad-Segment der Server-API). */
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
 * Format der vorhandenen mcp-Sektion: `servers` → v2; Einträge mit
 * `type` direkt unter `mcp` → v1; leer/fehlend → v2 (Server-2.x-Form).
 */
export function detectFormat(text: string): McpConfigFormat {
  const mcp = parseRoot(text).mcp;
  if (!isRecord(mcp)) return "v2";
  if (isRecord(mcp.servers)) return "v2";
  const v1 = Object.values(mcp).some((v) => isRecord(v) && typeof v.type === "string");
  return v1 ? "v1" : "v2";
}

/** Alle in der Datei eingetragenen MCP-Server (beide Formen). */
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

/** Trägt einen Server ein (überschreibt einen gleichnamigen Eintrag). */
export function addServer(text: string, name: string, entry: McpEntry): string {
  const base = text.trim().length === 0 ? EMPTY_CONFIG : text;
  return edit(base, entryPath(detectFormat(base), name), entry);
}

/** Setzt den dauerhaften Aktiv-Zustand; unbekannter Name → Text unverändert. */
export function setServerDisabled(text: string, name: string, disabled: boolean): string {
  const found = listConfigured(text).find((c) => c.name === name);
  if (!found) return text;
  const p = entryPath(found.format, name);
  // Aktiv = Schalter entfernen (Default des Servers), statt false/true zu schreiben.
  return found.format === "v2"
    ? edit(text, [...p, "disabled"], disabled ? true : undefined)
    : edit(text, [...p, "enabled"], disabled ? false : undefined);
}

/** Entfernt einen Server; unbekannter Name → Text unverändert. */
export function removeServer(text: string, name: string): string {
  const found = listConfigured(text).find((c) => c.name === name);
  if (!found) return text;
  return edit(text, entryPath(found.format, name), undefined);
}

/** Basisverzeichnis der globalen OpenCode-Konfiguration (XDG). */
export function globalConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME;
  return path.join(xdg && xdg.length > 0 ? xdg : path.join(os.homedir(), ".config"), "opencode");
}

/**
 * Kandidaten der Konfigurationsdatei in Lese-Reihenfolge. Die erste
 * vorhandene wird bearbeitet; gibt es keine, wird die erste angelegt.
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
// Aufgabenliste des Agenten (`experimental.todo`)
// ---------------------------------------------------------------------------
//
// Schaltet das Tool `todowrite` frei – laut Server-Schema „Off by default in
// every build“ (2.4.3). Der Server lädt die Datei nach ~2–4 s selbst neu
// (live verifiziert); die Projekt-Datei überschreibt die globale.

/** Wert von `experimental.todo` in der Datei (undefined = nicht gesetzt). */
export function todoFlag(text: string): boolean | undefined {
  const experimental = parseRoot(text).experimental;
  if (!isRecord(experimental)) return undefined;
  return typeof experimental.todo === "boolean" ? experimental.todo : undefined;
}

/** Setzt `experimental.todo` (Kommentare/Formatierung bleiben erhalten). */
export function setTodoFlag(text: string, enabled: boolean): string {
  const base = text.trim().length === 0 ? EMPTY_CONFIG : text;
  return edit(base, ["experimental", "todo"], enabled);
}
