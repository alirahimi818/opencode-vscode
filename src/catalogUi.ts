/**
 * Extension-Seite des Verwaltungs-Modals (Skills / MCP-Server) im Webview:
 * liefert die Daten (CatalogData) und führt die Aktionen aus. Nur
 * VS-Code-Verdrahtung (Editor öffnen, Terminal); Server-Aufrufe laufen über
 * die ChatController, Datei-Logik liegt in den vscode-freien Modulen
 * src/chat/mcpConfig.ts und src/chat/skillTemplate.ts.
 */
import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ChatController, WebviewLike } from "./chatController";
import { splitCommandLine } from "./serverProcess";
import {
  MCP_PRESETS,
  addServer,
  presetEntry,
  configCandidates,
  isValidMcpName,
  listConfigured,
  removeServer,
  setServerDisabled,
  setTodoFlag,
  todoFlag,
  type McpEntry
} from "./chat/mcpConfig";
import {
  isValidSkillName,
  skillAuthoringPrompt,
  skillFilePath,
  skillTemplate
} from "./chat/skillTemplate";
import { t, type Locale } from "./i18n";
import type { AgentView, CatalogAction, CatalogData, CatalogTab, McpServerView } from "./protocol";
import {
  agentAuthoringPrompt,
  agentFileCandidates,
  agentFilePath,
  agentTemplate
} from "./chat/agentTemplate";

export interface CatalogDeps {
  controller: ChatController;
  locale: Locale;
  /** Kommando für "opencode" (für `opencode mcp auth` im Terminal). */
  serverCommand: () => Promise<string>;
}

type Scope = "project" | "global";
type Notice = CatalogData["notice"];

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

function workspaceDir(deps: CatalogDeps): string | undefined {
  return deps.controller.catalogLocation()?.directory;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Daten
// ---------------------------------------------------------------------------

interface ConfigHit {
  scope: Scope;
  file: string;
  disabled: boolean;
}

/** Wo ist welcher Server eingetragen? (Projekt vor global.) */
async function configuredServers(deps: CatalogDeps): Promise<Map<string, ConfigHit>> {
  const out = new Map<string, ConfigHit>();
  for (const scope of ["project", "global"] as const) {
    for (const file of configCandidates(scope, workspaceDir(deps))) {
      let text: string;
      try {
        text = await fs.readFile(file, "utf8");
      } catch {
        continue;
      }
      for (const c of listConfigured(text)) {
        if (!out.has(c.name)) out.set(c.name, { scope, file, disabled: c.disabled });
      }
    }
  }
  return out;
}

/** Server-Status + Konfigurations-Herkunft (wirft bei Serverfehlern). */
async function mcpViews(deps: CatalogDeps): Promise<McpServerView[]> {
  const [servers, configured] = await Promise.all([
    deps.controller.listMcp(),
    configuredServers(deps)
  ]);
  return servers.map((s) => {
    const view: McpServerView = { ...s };
    const hit = configured.get(s.name);
    if (hit) {
      view.scope = hit.scope;
      view.disabled = hit.disabled;
    }
    return view;
  });
}

/** Agenten des Servers + Herkunft (eigene Datei im Projekt/global). */
async function agentViews(deps: CatalogDeps): Promise<AgentView[]> {
  const agents = await deps.controller.listAgentViews();
  const ws = workspaceDir(deps);
  return Promise.all(
    agents.map(async (a) => {
      const hit = await agentFileOf(a.id, ws);
      return hit ? { ...a, scope: hit.scope } : a;
    })
  );
}

async function agentFileOf(
  id: string,
  ws: string | undefined
): Promise<{ scope: Scope; file: string } | undefined> {
  for (const c of agentFileCandidates(id, ws)) if (await exists(c.file)) return c;
  return undefined;
}

/** Lädt die Modal-Daten und schickt sie an das Webview. */
export async function sendCatalog(
  deps: CatalogDeps,
  what: CatalogTab,
  target?: WebviewLike,
  extra: { busy?: string; notice?: Notice } = {}
): Promise<void> {
  const data: CatalogData = { what, hasWorkspace: workspaceDir(deps) !== undefined, ...extra };
  if (what === "skills") {
    data.skills = await deps.controller.refreshSkills();
  } else if (what === "agents") {
    try {
      data.agents = await agentViews(deps);
    } catch (err) {
      data.agents = [];
      data.notice = { kind: "error", text: errorText(err) };
    }
    const current = deps.controller.currentAgentOf(target);
    if (current) data.currentAgent = current;
  } else {
    data.presets = MCP_PRESETS.map((p) => p.id);
    try {
      data.mcp = await mcpViews(deps);
    } catch (err) {
      data.mcp = [];
      data.notice = {
        kind: "error",
        text: t(deps.locale, "mcpListError", { error: errorText(err) })
      };
    }
  }
  deps.controller.postCatalog(data, target);
}

// ---------------------------------------------------------------------------
// Aktionen
// ---------------------------------------------------------------------------

/** Führt eine Modal-Aktion aus und schickt danach den neuen Stand. */
export async function runCatalogAction(
  deps: CatalogDeps,
  action: CatalogAction,
  target?: WebviewLike
): Promise<void> {
  const { locale } = deps;
  try {
    switch (action.kind) {
      case "openSkillFile":
        await openSkillFile(deps, action.id);
        return;
      case "useAgent":
        deps.controller.useAgent(action.id, target);
        return;
      case "openAgentFile": {
        const hit = await agentFileOf(action.id, workspaceDir(deps));
        if (hit) await vscode.window.showTextDocument(vscode.Uri.file(hit.file));
        return;
      }
      case "createAgent":
        await createAgent(deps, action, target);
        return;
      case "createSkill":
        await createSkill(deps, action, target);
        return;
      case "mcp":
        await mcpOp(deps, action.name, action.op, target);
        return;
      case "addMcp":
        await addMcp(deps, action, target);
        return;
    }
  } catch (err) {
    const what: CatalogTab =
      action.kind === "openSkillFile" || action.kind === "createSkill"
        ? "skills"
        : action.kind === "mcp" || action.kind === "addMcp"
          ? "mcp"
          : "agents";
    await sendCatalog(deps, what, target, {
      notice: { kind: "error", text: t(locale, "mcpActionError", { error: errorText(err) }) }
    });
  }
}

async function openSkillFile(deps: CatalogDeps, id: string): Promise<void> {
  const skill = deps.controller.getSkills().find((s) => s.id === id);
  const file = skill?.path && !skill.path.startsWith("skill://") ? skill.path : undefined;
  if (file) await vscode.window.showTextDocument(vscode.Uri.file(file));
}

async function createSkill(
  deps: CatalogDeps,
  action: Extract<CatalogAction, { kind: "createSkill" }>,
  target?: WebviewLike
): Promise<void> {
  const { controller, locale } = deps;
  const name = action.name.trim();
  const description = action.description.trim();
  const fail = (text: string): Promise<void> =>
    sendCatalog(deps, "skills", target, { notice: { kind: "error", text } });
  if (!isValidSkillName(name)) return fail(t(locale, "skillNameInvalid"));
  const file = skillFilePath(action.scope, name, workspaceDir(deps));
  if (!file) return fail(t(locale, "noWorkspaceForProject"));
  if (await exists(file)) return fail(t(locale, "skillExists", { path: file }));
  if (action.mode === "agent") {
    // Nur vorbereiten: der Nutzer sieht den Prompt und sendet selbst.
    controller.setComposerText(skillAuthoringPrompt(name, description, file), target);
    return;
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, skillTemplate(name, description), { flag: "wx" });
  await vscode.window.showTextDocument(vscode.Uri.file(file));
  await sendCatalog(deps, "skills", target, {
    notice: { kind: "info", text: t(locale, "skillCreated", { path: file }) }
  });
}

async function createAgent(
  deps: CatalogDeps,
  action: Extract<CatalogAction, { kind: "createAgent" }>,
  target?: WebviewLike
): Promise<void> {
  const { controller, locale } = deps;
  const name = action.name.trim();
  const fail = (text: string): Promise<void> =>
    sendCatalog(deps, "agents", target, { notice: { kind: "error", text } });
  if (!isValidSkillName(name)) return fail(t(locale, "skillNameInvalid"));
  const file = agentFilePath(action.scope, name, workspaceDir(deps));
  if (!file) return fail(t(locale, "noWorkspaceForProject"));
  if (await exists(file)) return fail(t(locale, "agentExists", { path: file }));
  if (action.how === "agent") {
    controller.setComposerText(
      agentAuthoringPrompt(name, action.description.trim(), action.mode, file, action.prompt),
      target
    );
    return;
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, agentTemplate(action.description, action.mode, action.prompt), {
    flag: "wx"
  });
  await vscode.window.showTextDocument(vscode.Uri.file(file));
  // Der Server registriert neue Agenten nach kurzer Zeit (lazy).
  await new Promise((r) => setTimeout(r, 1500));
  await sendCatalog(deps, "agents", target, {
    notice: { kind: "info", text: t(locale, "agentCreated", { path: file }) }
  });
}

/**
 * Effektiver Zustand der Aufgabenliste (`experimental.todo`). OpenCode führt
 * mehrere Projekt-Dateien zusammen (`opencode.json(c)` im Projekt, dann
 * `.opencode/opencode.json(c)` mit höherem Vorrang); die Projekt-
 * Konfiguration überschreibt die globale, nirgends gesetzt = aus.
 * `files` = wohin ein Umschalten schreibt: alle Projekt-Dateien, die den
 * Wert setzen (so stimmt das Ergebnis unabhängig von ihrer Reihenfolge),
 * sonst die globale Konfiguration.
 */
export async function readTodoSetting(
  workspace: string | undefined
): Promise<{ enabled: boolean; files: string[] }> {
  const flagOf = async (file: string): Promise<boolean | undefined> => {
    try {
      return todoFlag(await fs.readFile(file, "utf8"));
    } catch {
      return undefined;
    }
  };
  // Kandidaten in Vorrang-Reihenfolge (niedrig → hoch); der letzte gewinnt.
  const defining: { file: string; value: boolean }[] = [];
  for (const file of configCandidates("project", workspace)) {
    const value = await flagOf(file);
    if (value !== undefined) defining.push({ file, value });
  }
  const winner = defining[defining.length - 1];
  if (winner) return { enabled: winner.value, files: defining.map((d) => d.file) };
  let globalFile = configCandidates("global")[0]!;
  for (const file of configCandidates("global")) {
    if (await exists(file)) {
      globalFile = file;
      break;
    }
  }
  return { enabled: (await flagOf(globalFile)) ?? false, files: [globalFile] };
}

/** Schaltet die Aufgabenliste um; liefert den neuen Zustand und die Dateien. */
export async function writeTodoSetting(
  workspace: string | undefined,
  enabled: boolean
): Promise<{ enabled: boolean; files: string[] }> {
  const { files } = await readTodoSetting(workspace);
  for (const file of files) await updateConfig(file, (text) => setTodoFlag(text, enabled));
  return { enabled, files };
}

/** Erste vorhandene Konfigurationsdatei des Scopes, sonst die Standard-Datei. */
async function targetConfigFile(deps: CatalogDeps, scope: Scope): Promise<string | undefined> {
  const candidates = configCandidates(scope, workspaceDir(deps));
  for (const file of candidates) if (await exists(file)) return file;
  return candidates[0];
}

/** Liest, transformiert und schreibt eine Konfigurationsdatei. */
async function updateConfig(file: string, change: (text: string) => string): Promise<void> {
  let text = "";
  try {
    text = await fs.readFile(file, "utf8");
  } catch {
    // Datei fehlt: wird neu angelegt.
  }
  const next = change(text);
  if (next === text) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, next, "utf8");
}

async function mcpOp(
  deps: CatalogDeps,
  name: string,
  op: Extract<CatalogAction, { kind: "mcp" }>["op"],
  target?: WebviewLike
): Promise<void> {
  const { controller, locale } = deps;
  const hit = (await configuredServers(deps)).get(name);
  switch (op) {
    case "connect":
    case "disconnect":
      await sendCatalog(deps, "mcp", target, { busy: t(locale, "mcpWaiting", { name }) });
      await controller.setMcpConnected(name, op === "connect");
      await waitForStatus(deps, name, target);
      return;
    case "auth": {
      const term = vscode.window.createTerminal({ name: `MCP auth: ${name}` });
      term.show();
      term.sendText(`${await deps.serverCommand()} mcp auth ${name}`);
      return;
    }
    case "openConfig":
      if (hit) await vscode.window.showTextDocument(vscode.Uri.file(hit.file));
      return;
    case "enable":
    case "disable":
    case "remove": {
      if (!hit) return;
      await updateConfig(hit.file, (text) =>
        op === "remove" ? removeServer(text, name) : setServerDisabled(text, name, op === "disable")
      );
      // Der Server lädt die Datei nach ~2 s neu – Status danach abholen.
      await sendCatalog(deps, "mcp", target, { busy: t(locale, "mcpConfigSaved", { name }) });
      await new Promise((r) => setTimeout(r, 2500));
      await sendCatalog(deps, "mcp", target, {
        notice: { kind: "info", text: t(locale, "mcpConfigSaved", { name }) }
      });
      return;
    }
  }
}

async function addMcp(
  deps: CatalogDeps,
  action: Extract<CatalogAction, { kind: "addMcp" }>,
  target?: WebviewLike
): Promise<void> {
  const { locale } = deps;
  const name = action.name.trim();
  const fail = (text: string): Promise<void> =>
    sendCatalog(deps, "mcp", target, { notice: { kind: "error", text } });
  if (!isValidMcpName(name)) return fail(t(locale, "mcpNameInvalid"));
  let entry: McpEntry | undefined = action.preset
    ? presetEntry(action.preset, action.scope)
    : undefined;
  if (!entry && action.command) {
    const command = splitCommandLine(action.command);
    if (command.length === 0) return fail(t(locale, "mcpCommandRequired"));
    entry = { type: "local", command };
  }
  if (!entry && action.url) {
    const url = action.url.trim();
    if (!/^https?:\/\/\S+$/.test(url)) return fail(t(locale, "mcpUrlInvalid"));
    entry = { type: "remote", url };
  }
  if (!entry) return fail(t(locale, "mcpCommandRequired"));
  const file = await targetConfigFile(deps, action.scope);
  if (!file) return fail(t(locale, "noWorkspaceForProject"));
  const finalEntry = entry;
  // Relatives Arbeitsverzeichnis (Playwright) muss existieren, sonst
  // startet der MCP-Server nicht.
  const ws = workspaceDir(deps);
  if (finalEntry.type === "local" && finalEntry.cwd && action.scope === "project" && ws) {
    await fs.mkdir(path.resolve(ws, finalEntry.cwd), { recursive: true });
  }
  await updateConfig(file, (text) => addServer(text, name, finalEntry));
  await sendCatalog(deps, "mcp", target, { busy: t(locale, "mcpWaiting", { name }) });
  await waitForStatus(deps, name, target, file);
}

/**
 * Wartet, bis der Server den MCP-Server meldet und er nicht mehr
 * "pending" ist (opencode.json wird nach ~2 s neu geladen, npx-Pakete
 * brauchen beim ersten Start länger), und schickt dann das Ergebnis.
 */
async function waitForStatus(
  deps: CatalogDeps,
  name: string,
  target?: WebviewLike,
  file?: string
): Promise<void> {
  const { controller, locale } = deps;
  const deadline = Date.now() + 60_000;
  let last: McpServerView | undefined;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      last = (await controller.listMcp()).find((s) => s.name === name);
    } catch {
      last = undefined;
    }
    if (last && last.status !== "pending") break;
  }
  let notice: Notice;
  if (!last) {
    notice = {
      kind: "error",
      text: file ? t(locale, "mcpSavedNotLoaded", { name, file }) : t(locale, "mcpStatusUnknown")
    };
  } else if (last.status === "failed" || last.status === "needs_auth") {
    notice = { kind: "error", text: `${name}: ${last.error ?? last.status}` };
  }
  await sendCatalog(deps, "mcp", target, notice ? { notice } : {});
}
