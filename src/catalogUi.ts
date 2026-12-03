/**
 * Extension side of the management modal (skills / MCP servers) in the
 * webview: provides the data (CatalogData) and executes the actions. Only
 * VS Code wiring (opening editors, terminals); server calls go through
 * the ChatController, file logic lives in the vscode-free modules
 * src/chat/mcpConfig.ts and src/chat/skillTemplate.ts.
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
  setBrowserVisible,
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
import { SKILL_LIBRARY, librarySkillFile } from "./chat/skillLibrary";
import { AGENT_LIBRARY, libraryAgentFile } from "./chat/agentLibrary";
import { t, type Locale } from "./i18n";
import type {
  AgentView,
  CatalogAction,
  CatalogData,
  CatalogTab,
  McpServerView,
  ProviderAuthView,
  StatsRange
} from "./protocol";
import {
  agentAuthoringPrompt,
  agentFileCandidates,
  agentFilePath,
  agentTemplate
} from "./chat/agentTemplate";

export interface CatalogDeps {
  controller: ChatController;
  locale: Locale;
  /** Command for "opencode" (for `opencode mcp auth` in the terminal). */
  serverCommand: () => Promise<string>;
  /** `opencode auth login` in a terminal (sign-in flows with questions). */
  login?: () => void | Promise<void>;
  /** Opens a URL in the browser (OAuth sign-in). */
  openUrl?: (url: string) => void | Promise<void>;
}

type Scope = "project" | "global";

/** Range of the statistics tab (kept while the window lives). */
let statsRange: StatsRange = "30d";

/** Running OAuth sign-in of the providers tab (one at a time). */
let oauth: ProviderAuthView | undefined;
let oauthTimer: ReturnType<typeof setInterval> | undefined;
/** Poll interval and maximum duration of an OAuth sign-in in the browser. */
export const OAUTH_POLL_MS = 2000;
const OAUTH_MAX_MS = 10 * 60 * 1000;

function stopOAuthPolling(): void {
  if (oauthTimer !== undefined) clearInterval(oauthTimer);
  oauthTimer = undefined;
}

/** Forgets a running sign-in (tests, server switch). */
export function resetProviderAuth(): void {
  stopOAuthPolling();
  oauth = undefined;
}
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

interface ConfigHit {
  scope: Scope;
  file: string;
  disabled: boolean;
  browser?: "headless" | "visible";
}

/** Where each server is registered (project before global). */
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
        if (out.has(c.name)) continue;
        const hit: ConfigHit = { scope, file, disabled: c.disabled };
        if (c.browser) hit.browser = c.browser;
        out.set(c.name, hit);
      }
    }
  }
  return out;
}

/** Server status + config origin (throws on server errors). */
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
      if (hit.browser) view.browser = hit.browser;
    }
    return view;
  });
}

/** Agents of the server + origin (own file in project/global). */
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

export async function sendCatalog(
  deps: CatalogDeps,
  what: CatalogTab,
  target?: WebviewLike,
  extra: { busy?: string; notice?: Notice } = {}
): Promise<void> {
  const data: CatalogData = { what, hasWorkspace: workspaceDir(deps) !== undefined, ...extra };
  if (what === "instructions") {
    try {
      const rules = await deps.controller.listChatRules(target);
      if (rules) data.rules = rules;
    } catch (err) {
      data.rules = [];
      data.notice ??= {
        kind: "error",
        text: t(deps.locale, "catalogLoadError", { error: errorText(err) })
      };
    }
  } else if (what === "providers") {
    try {
      data.providers = await deps.controller.listProviders();
    } catch (err) {
      data.providers = [];
      data.notice ??= {
        kind: "error",
        text: t(deps.locale, "catalogLoadError", { error: errorText(err) })
      };
    }
    if (oauth) data.providerAuth = oauth;
  } else if (what === "permissions") {
    try {
      data.savedPermissions = await deps.controller.listSavedPermissions();
    } catch (err) {
      data.savedPermissions = [];
      data.notice = {
        kind: "error",
        text: t(deps.locale, "catalogLoadError", { error: errorText(err) })
      };
    }
  } else if (what === "stats") {
    try {
      // Plan limits are experimental – a failure must not hide the statistics.
      const [stats, limits] = await Promise.all([
        deps.controller.getStats(statsRange),
        deps.controller.getPlanLimits().catch(() => undefined)
      ]);
      if (stats) data.stats = stats;
      if (limits) data.planLimits = limits;
    } catch (err) {
      data.notice = {
        kind: "error",
        text: t(deps.locale, "catalogLoadError", { error: errorText(err) })
      };
    }
  } else if (what === "skills") {
    data.skills = await deps.controller.refreshSkills();
    data.skillLibrary = SKILL_LIBRARY.map((s) => ({ id: s.id, description: s.description }));
  } else if (what === "agents") {
    try {
      data.agents = await agentViews(deps);
    } catch (err) {
      data.agents = [];
      data.notice = { kind: "error", text: errorText(err) };
    }
    const current = deps.controller.currentAgentOf(target);
    if (current) data.currentAgent = current;
    data.agentLibrary = AGENT_LIBRARY.map((a) => ({
      id: a.id,
      description: a.description,
      mode: a.mode,
      ...(a.readOnly ? { readOnly: true } : {})
    }));
  } else {
    data.presets = MCP_PRESETS.map((p) => ({
      id: p.id,
      title: p.title,
      kind: p.entry.type,
      ...(p.signIn ? { signIn: true } : {})
    }));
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

/** Executes a modal action and then sends the new state. */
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
      case "installSkill":
        await installSkill(deps, action, target);
        return;
      case "installAgent":
        await installAgent(deps, action, target);
        return;
      case "mcp":
        await mcpOp(deps, action.name, action.op, target);
        return;
      case "addMcp":
        await addMcp(deps, action, target);
        return;
      case "deletePermission":
        await deps.controller.deleteSavedPermission(action.id);
        await sendCatalog(deps, "permissions", target);
        return;
      case "statsRange":
        statsRange = action.range;
        await sendCatalog(deps, "stats", target);
        return;
      case "providerKey":
        await sendCatalog(deps, "providers", target, { busy: t(locale, "providerSaving") });
        await deps.controller.connectProviderKey(
          action.providerID,
          action.key.trim(),
          action.label?.trim() || undefined
        );
        await sendCatalog(deps, "providers", target, {
          notice: { kind: "info", text: t(locale, "providerConnected") }
        });
        return;
      case "providerOAuth":
        await startOAuth(deps, action.providerID, action.methodID, target);
        return;
      case "providerOAuthCode": {
        await sendCatalog(deps, "providers", target, { busy: t(locale, "providerSaving") });
        await deps.controller.completeProviderOAuth(
          action.providerID,
          action.attemptID,
          action.code.trim()
        );
        resetProviderAuth();
        await sendCatalog(deps, "providers", target, {
          notice: { kind: "info", text: t(locale, "providerConnected") }
        });
        return;
      }
      case "providerOAuthCancel":
        resetProviderAuth();
        await deps.controller
          .cancelProviderOAuth(action.providerID, action.attemptID)
          .catch(() => undefined);
        await sendCatalog(deps, "providers", target);
        return;
      case "rulePut":
        await deps.controller.putChatRule(action.key, action.text, action.json === true, target);
        await sendCatalog(deps, "instructions", target, {
          notice: { kind: "info", text: t(locale, "rulesSaved") }
        });
        return;
      case "ruleDelete":
        await deps.controller.deleteChatRule(action.key, target);
        await sendCatalog(deps, "instructions", target);
        return;
      case "providerActivate":
        await deps.controller.activateProviderCredential(action.credentialID);
        await sendCatalog(deps, "providers", target);
        return;
      case "providerDisconnect":
        await deps.controller.disconnectProvider(action.credentialID);
        await sendCatalog(deps, "providers", target);
        return;
      case "providerTerminal":
        await deps.login?.();
        return;
    }
  } catch (err) {
    const what: CatalogTab =
      action.kind === "openSkillFile" ||
      action.kind === "createSkill" ||
      action.kind === "installSkill"
        ? "skills"
        : action.kind === "mcp" || action.kind === "addMcp"
          ? "mcp"
          : action.kind === "deletePermission"
            ? "permissions"
            : action.kind.startsWith("provider")
              ? "providers"
              : action.kind.startsWith("rule")
                ? "instructions"
                : action.kind === "statsRange"
                  ? "stats"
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
    // Only prepare: the user sees the prompt and sends it themselves.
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

/** Writes a library skill's SKILL.md (never overwrites an existing skill). */
async function installSkill(
  deps: CatalogDeps,
  action: Extract<CatalogAction, { kind: "installSkill" }>,
  target?: WebviewLike
): Promise<void> {
  const { locale } = deps;
  const fail = (text: string): Promise<void> =>
    sendCatalog(deps, "skills", target, { notice: { kind: "error", text } });
  const skill = SKILL_LIBRARY.find((s) => s.id === action.id);
  if (!skill) return fail(t(locale, "skillNameInvalid"));
  const file = skillFilePath(action.scope, skill.id, workspaceDir(deps));
  if (!file) return fail(t(locale, "noWorkspaceForProject"));
  if (await exists(file)) return fail(t(locale, "skillExists", { path: file }));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, librarySkillFile(skill), { flag: "wx" });
  // The server picks up new skill folders after a short moment.
  await sendCatalog(deps, "skills", target, {
    busy: t(locale, "skillInstalling", { name: skill.id })
  });
  await new Promise((r) => setTimeout(r, 1500));
  await sendCatalog(deps, "skills", target, {
    notice: { kind: "info", text: t(locale, "skillInstalled", { name: skill.id, path: file }) }
  });
}

/** Writes a library agent's file (never overwrites an existing agent). */
async function installAgent(
  deps: CatalogDeps,
  action: Extract<CatalogAction, { kind: "installAgent" }>,
  target?: WebviewLike
): Promise<void> {
  const { locale } = deps;
  const fail = (text: string): Promise<void> =>
    sendCatalog(deps, "agents", target, { notice: { kind: "error", text } });
  const agent = AGENT_LIBRARY.find((a) => a.id === action.id);
  if (!agent) return fail(t(locale, "skillNameInvalid"));
  const file = agentFilePath(action.scope, agent.id, workspaceDir(deps));
  if (!file) return fail(t(locale, "noWorkspaceForProject"));
  if (await exists(file)) return fail(t(locale, "agentExists", { path: file }));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, libraryAgentFile(agent), { flag: "wx" });
  await sendCatalog(deps, "agents", target, {
    busy: t(locale, "agentInstalling", { name: agent.id })
  });
  // The server registers new agents after a short time (lazy).
  await new Promise((r) => setTimeout(r, 1500));
  await sendCatalog(deps, "agents", target, {
    notice: { kind: "info", text: t(locale, "agentInstalled", { name: agent.id, path: file }) }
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
  // The server registers new agents after a short time (lazy).
  await new Promise((r) => setTimeout(r, 1500));
  await sendCatalog(deps, "agents", target, {
    notice: { kind: "info", text: t(locale, "agentCreated", { path: file }) }
  });
}

/**
 * Effective state of the todo list (`experimental.todo`). OpenCode
 * merges: `opencode.json(c)` in the project, then
 * `.opencode/opencode.json(c)` (higher priority); project overrides
 * global, set nowhere = off. `files` = where a toggle writes:
 * all project files that set the value (order-independent), otherwise
 * the global configuration.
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
  // Candidates in priority order (low → high); the last one wins.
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

export async function writeTodoSetting(
  workspace: string | undefined,
  enabled: boolean
): Promise<{ enabled: boolean; files: string[] }> {
  const { files } = await readTodoSetting(workspace);
  for (const file of files) await updateConfig(file, (text) => setTodoFlag(text, enabled));
  return { enabled, files };
}

/** First existing config file of the scope, otherwise the default file. */
async function targetConfigFile(deps: CatalogDeps, scope: Scope): Promise<string | undefined> {
  const candidates = configCandidates(scope, workspaceDir(deps));
  for (const file of candidates) if (await exists(file)) return file;
  return candidates[0];
}

async function updateConfig(file: string, change: (text: string) => string): Promise<void> {
  let text = "";
  try {
    text = await fs.readFile(file, "utf8");
  } catch {
    // File missing: it is created anew.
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
    case "showBrowser":
    case "hideBrowser": {
      if (!hit) return;
      await updateConfig(hit.file, (text) => setBrowserVisible(text, name, op === "showBrowser"));
      // The running server process keeps its arguments: let the server reload
      // the file (~2 s), then restart the MCP server with the new command.
      await sendCatalog(deps, "mcp", target, { busy: t(locale, "mcpWaiting", { name }) });
      await new Promise((r) => setTimeout(r, 2500));
      await controller.setMcpConnected(name, false);
      await controller.setMcpConnected(name, true);
      await waitForStatus(deps, name, target);
      return;
    }
    case "enable":
    case "disable":
    case "remove": {
      if (!hit) return;
      await updateConfig(hit.file, (text) =>
        op === "remove" ? removeServer(text, name) : setServerDisabled(text, name, op === "disable")
      );
      // The server reloads the file after ~2 s – fetch the status after that.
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
  // A relative working directory (Playwright) must exist, otherwise
  // the MCP server does not start.
  const ws = workspaceDir(deps);
  if (finalEntry.type === "local" && finalEntry.cwd && action.scope === "project" && ws) {
    await fs.mkdir(path.resolve(ws, finalEntry.cwd), { recursive: true });
  }
  await updateConfig(file, (text) => addServer(text, name, finalEntry));
  await sendCatalog(deps, "mcp", target, { busy: t(locale, "mcpWaiting", { name }) });
  await waitForStatus(deps, name, target, file);
}

/**
 * Waits until the server reports the MCP server and it is no longer
 * "pending" (opencode.json is reloaded after ~2 s, npx packages
 * take longer on first start), then sends the result.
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

/**
 * OAuth sign-in: the server creates an attempt with a URL; it opens in the
 * browser. Mode "auto" finishes there (polled here), mode "code" shows a
 * code the user pastes into the modal.
 */
async function startOAuth(
  deps: CatalogDeps,
  providerID: string,
  methodID: string,
  target?: WebviewLike
): Promise<void> {
  const { controller, locale } = deps;
  if (oauth) {
    const prev = oauth;
    resetProviderAuth();
    await controller.cancelProviderOAuth(prev.providerID, prev.attemptID).catch(() => undefined);
  }
  const attempt = await controller.startProviderOAuth(providerID, methodID);
  if (!attempt) throw new Error(t(locale, "errUnknownServer"));
  oauth = attempt;
  await deps.openUrl?.(attempt.url);
  await sendCatalog(deps, "providers", target);
  if (attempt.mode !== "auto") return;
  const started = Date.now();
  let polling = false;
  oauthTimer = setInterval(() => {
    if (polling || oauth?.attemptID !== attempt.attemptID) return;
    polling = true;
    void (async () => {
      try {
        if (Date.now() - started > OAUTH_MAX_MS) {
          resetProviderAuth();
          await controller
            .cancelProviderOAuth(providerID, attempt.attemptID)
            .catch(() => undefined);
          await sendCatalog(deps, "providers", target, {
            notice: { kind: "error", text: t(locale, "providerAuthTimeout") }
          });
          return;
        }
        const st = await controller.providerOAuthStatus(providerID, attempt.attemptID);
        if (oauth?.attemptID !== attempt.attemptID || st.status === "pending") return;
        stopOAuthPolling();
        if (st.status === "complete") {
          oauth = undefined;
          await sendCatalog(deps, "providers", target, {
            notice: { kind: "info", text: t(locale, "providerConnected") }
          });
        } else {
          oauth = { ...attempt, status: "failed", ...(st.message ? { message: st.message } : {}) };
          await sendCatalog(deps, "providers", target);
        }
      } catch {
        // Transient (network) – the next tick tries again.
      } finally {
        polling = false;
      }
    })();
  }, OAUTH_POLL_MS);
}
