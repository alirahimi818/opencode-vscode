/**
 * ChatController: core extension logic, shared by sidebar and editor
 * webviews. Owns the OpenCode server connection (health check, global SSE
 * stream), per-session chat state, attachments, model and permission modes
 * and status. Deliberately does not import VS Code – all VS Code access
 * (clipboard, editors, dialogs, workspace) comes via injected actions and
 * sources, so the class stays unit-testable in Node.
 */
import type { SessionV2Info, V2Event } from "@opencode-ai/sdk/v2/types";
import type { OpencodeClient } from "@opencode-ai/sdk/v2/client";
import type {
  AttachmentRef,
  AutomationDraft,
  AutomationView,
  ChatMessageView,
  ChatRuleView,
  PlanLimitsView,
  WorktreeView,
  GitBranchView,
  ProviderAuthView,
  ProviderView,
  AgentView,
  CatalogAction,
  CatalogTab,
  CatalogData,
  CommandItem,
  SkillItem,
  ConnectionStatus,
  JobView,
  SendDelivery,
  SetupAction,
  SetupIssue,
  ExtensionToWebview,
  FilePayload,
  ModelChoice,
  ModelRef,
  PermissionCard,
  PermissionReply,
  QuestionCard,
  SessionScope,
  SessionSummary,
  SavedPermissionView,
  SessionTotals,
  StatsRange,
  StatsView,
  WebviewToExtension
} from "./protocol";
import { isWebviewMessage } from "./protocol";
import type { ServerConfig } from "./config";
import type { PermissionMode } from "./chat/permissionMode";
import { isPermissionMode, sessionRulesFor, shouldAutoApprove } from "./chat/permissionMode";
import type { ChatEvent } from "./chat/chatEvent";
import type { ChatSessionState } from "./chat/chatState";
import { createChatSessionState, messagesOf, reduceChatEvent } from "./chat/chatState";
import { inboxToViews, messagesToViews } from "./chat/history";
import {
  sessionToMarkdown,
  statsFrom,
  toExportedSession,
  toSavedPermissions,
  toStatsView
} from "./chat/insights";
import { ruleValue, toChatRules } from "./chat/rules";
import {
  activeCredentials,
  toAttemptStatus,
  toOAuthAttempt,
  toPlanLimits,
  toProviderViews
} from "./chat/providers";
import { toPromptInput } from "./chat/context";
import {
  SUGGESTION_AGENT,
  buildSuggestionPrompt,
  extractSuggestionText,
  normalizeSuggestion
} from "./chat/suggestions";
import type { SubagentJobStatus } from "./chat/chatEvent";
import { subagentResultOf } from "./chat/agentParts";
import { draftProblem, newRuns, type RunWatch } from "./chat/automations";
import type { WirePromptInput } from "./chat/context";
import {
  SessionService,
  isEmptySession,
  revertPatchOf,
  sessionToSummary,
  toRevertView,
  type McpServerItem,
  type SessionApi
} from "./chat/sessions";
import { EventStreamService, type SseStream } from "./chat/stream";
import type { SessionFileDiff } from "./chat/sessions";
import { ensureBranch } from "./git";
import { buildClient } from "./server/client";
import { ChatServerError, classifyError } from "./server/errors";
import { parseModelRef } from "./modelref";
import { usageFor } from "./usage";
import { t, type Locale } from "./i18n";

export interface DisposableLike {
  dispose(): void;
}

/**
 * Structural minimum of a VS Code webview (testable with a fake).
 * Disposal is driven by the host (panel/view) via the disposable
 * returned from registerWebview.
 */
export interface WebviewLike {
  postMessage(message: unknown): Thenable<unknown> | void | undefined;
  onDidReceiveMessage(listener: (message: unknown) => void): DisposableLike;
}

export interface WorkspaceInfo {
  name: string;
  path: string;
}

/** VS Code-side actions the webview requests via the protocol. */
export interface ChatControllerActions {
  copyText(text: string): Promise<void> | void;
  insertAtCursor(text: string, language?: string): Promise<void> | void;
  openCodeFile(code: string, language: string): Promise<void> | void;
  /** Returns new attachments (active file/selection) or null. */
  attachActiveFile(): Promise<AttachmentRef[] | null>;
  attachSelection(): Promise<AttachmentRef[] | null>;
  /**
   * Attach local files (from the webview's system file dialog, as data
   * URLs): images inline, other files as a temp file on the host.
   * Returns the new attachments or null.
   */
  saveLocalFiles(files: FilePayload[]): Promise<AttachmentRef[] | null>;
  /** Optional: open a session as an editor tab (undefined = current session). */
  openEditorPanel?(initial?: string | null): void;
  /** Optional: open a new, empty chat tab in the editor. */
  openNewChatTab?(): void;
  /** Optional: restart the local OpenCode server (reload configuration). */
  restartServer?(): void | Promise<void>;
  /** Optional: open the server password dialog in the extension host. */
  requestPasswordChange?(): void | Promise<void>;
  /**
   * Optional: confirm before switching to "bypass" mode (also approves
   * shell commands without asking). false = cancel the switch.
   * Without an implementation there is no prompt.
   */
  confirmBypassMode?(): Promise<boolean>;
  /**
   * Optional: load data for the management modal (skills or MCP) and send
   * it to the requesting webview via postCatalog.
   */
  openCatalog?(what: CatalogTab, target?: WebviewLike): void | Promise<void>;
  /** Optional: show a file's patch (unified diff). */
  openPatch?(
    file: string,
    patch: string,
    options?: { kind: "session" | "revert" | "tool"; directory?: string }
  ): void | Promise<void>;
  /** Optional: run an action from the management modal. */
  catalogAction?(action: CatalogAction, target?: WebviewLike): void | Promise<void>;
  /**
   * Optional: offer an OpenCode update (`installation.update-available`),
   * e.g. a notification with an "Update" button. Without it: info hint.
   */
  offerUpdate?(version: string): void | Promise<void>;
  /**
   * Optional: save an exported chat (save dialog: Markdown or JSON).
   * Returns the chosen file path, undefined = cancelled.
   */
  /** Opens a folder in a new VS Code window (worktree). */
  openFolder?(directory: string): void | Promise<void>;
  saveExport?(file: {
    title: string;
    markdown: string;
    json: string;
  }): Promise<string | undefined> | string | undefined;
  /** Optional: set the server address manually (extension input box). */
  setServerUrl?: () => void | Promise<void>;
  /** Optional: search bar open/closed (context key for keybindings). */
  setSearchOpen?: (open: boolean) => void;
  /** Optional: toggle the todo list (`experimental.todo`) in opencode.json. */
  setTodoEnabled?: (enabled: boolean) => void | Promise<void>;
  /** Optional: action from the setup banner (src/setup.ts). */
  setupAction?: (action: SetupAction) => void | Promise<void>;
  /**
   * Optional: notification with one button; resolves true when it was
   * pressed. Without it: plain `notify` (no button).
   */
  notifyAction?: (text: string, kind: "info" | "error", label: string) => Promise<boolean>;
}

/** Structural minimum of ConfigService (settings + SecretStorage). */
export interface ConfigSource {
  get(): Promise<ServerConfig>;
  onDidChange(cb: () => void): DisposableLike;
  dispose(): void;
}

/** Structural minimum of LocalTitleStore. */
export interface TitleStore {
  titleOf(sessionID: string): string | undefined;
  set(sessionID: string, title: string): Promise<void>;
  clear(sessionID: string): Promise<void>;
}

/** Structural minimum of vscode.Memento (update(key, undefined) deletes). */
export interface MementoLike {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

export interface ChatControllerOptions {
  config: ConfigSource;
  titles: TitleStore;
  workspaceState: MementoLike;
  actions: ChatControllerActions;
  /** Returns the first workspace folder (name + path) or null. */
  getWorkspace?: () => WorkspaceInfo | null;
  /** Status bar update (status, detail, active session busy?). */
  onStatus?: (status: ConnectionStatus, detail: string | undefined, busy: boolean) => void;
  /** Session list updated (keeps editor tab titles current). */
  onSessionsChanged?: (sessions: SessionSummary[]) => void;
  /** A webview was bound to a different session (tab title). */
  onWebviewSessionChanged?: (webview: WebviewLike, sessionID: string | null) => void;
  /** User notifications (errors as info/toast). */
  notify: (text: string, kind: "info" | "error") => void;
  /** Diagnostic logging (channel "OpenCode Chat"); optional. */
  log?: (message: string) => void;
  /** Test override: client factory instead of buildClient. */
  makeClient?: (baseUrl: string, password?: string) => OpencodeClient;
  /** Test override: custom event stream instead of client.v2.event.subscribe. */
  subscribe?: (client: OpencodeClient) => (signal: AbortSignal) => Promise<SseStream<V2Event>>;
  /** Test override: stuck-check delay (default 15000). */
  stuckCheckDelayMs?: number;
  /** Test override: catalog re-fetch debounce (default 500). */
  catalogRefreshDelayMs?: number;
  /** Locale for localized messages (default German). */
  locale?: Locale;
  /**
   * Test override: branch creation for worktree chats (git in the
   * workspace folder). Returns the branch to check out or undefined
   * (worktree starts detached).
   */
  ensureBranch?: (repoDir: string, name: string) => Promise<string | undefined>;
  /**
   * "window": the server was started by this window and stops with it
   * (scheduled prompts then run late); undefined = a lasting service or
   * unknown.
   */
  serverLifetime?: () => "window" | undefined;
  /** Test override: how often the extension looks for finished scheduled runs. */
  automationPollMs?: number;
}

const MAX_STATES = 30;
/** How often the extension looks for finished scheduled runs. */
const AUTOMATION_POLL_MS = 60_000;
const META_REFRESH_DELAY_MS = 500;
/** agent/model/command.updated: the server sends these in bursts; one shared
 * re-fetch timeout is enough. */
const CATALOG_REFRESH_DELAY_MS = 500;
// Stuck check: a busy session without a question/permission card is probably
// waiting on an invisible request; after this delay, actively ask the server.
const STUCK_CHECK_DELAY_MS = 15000;
const SELECTED_MODEL_KEY = "opencodeChat.selectedModel";
const LAST_MODE_KEY = "opencodeChat.lastPermissionMode";
const ACTIVE_SESSION_KEY = "opencodeChat.activeSession";
/** How many finished background jobs the list still shows. */
const MAX_FINISHED_JOBS = 30;
/** Text for "Continue" after an interruption (abort, timeout). */
const CONTINUE_PROMPT = "Continue where you left off.";

/** Subagent result state → status. */
function toSubagentStatus(state: string): SubagentJobStatus {
  if (state === "completed" || state === "running" || state === "cancelled") return state;
  return "failed";
}
/** Composer drafts per chat ("" = new chat), survive reloads. */
const DRAFTS_KEY = "opencodeChat.drafts";
/** Maximum stored drafts (oldest are dropped). */
const MAX_DRAFTS = 200;
/** Recently sent prompts of the project (newest first). */
const PROMPT_HISTORY_KEY = "opencodeChat.promptHistory";
const MAX_PROMPT_HISTORY = 100;
const PANEL_TABS_KEY = "opencodeChat.panelTabs";
const SESSION_SCOPE_KEY = "opencodeChat.sessionScope";

function isModelRefValue(x: unknown): x is ModelRef {
  if (!x || typeof x !== "object") return false;
  const r = x as Partial<ModelRef>;
  return typeof r.id === "string" && r.id.length > 0 && typeof r.providerID === "string";
}

function isRecordValue(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isNonEmptyStringValue(x: unknown): x is string {
  return typeof x === "string" && x.length > 0;
}

/** Chat tab in the panel webview (right-hand area). */
export interface PanelTab {
  id: string;
  /** Session bound to the tab (null = new chat). */
  sessionID: string | null;
}

/**
 * Defensively decodes the persisted panel tabs (workspaceState).
 * Returns null if the value is unusable – the caller then creates a
 * fresh tab set.
 */
function parseStoredPanelTabs(
  raw: unknown
): { tabs: PanelTab[]; activeId: string; next: number } | null {
  if (!isRecordValue(raw) || !Array.isArray(raw.tabs)) return null;
  const seen = new Set<string>();
  const tabs: PanelTab[] = [];
  for (const t of raw.tabs) {
    if (!isRecordValue(t) || !isNonEmptyStringValue(t.id) || seen.has(t.id)) return null;
    if (t.sessionID !== null && !isNonEmptyStringValue(t.sessionID)) return null;
    seen.add(t.id);
    tabs.push({ id: t.id, sessionID: t.sessionID });
  }
  if (tabs.length === 0) return null;
  const first = tabs[0];
  if (!first) return null;
  const storedActive = raw.activeId;
  const activeId =
    isNonEmptyStringValue(storedActive) && seen.has(storedActive) ? storedActive : first.id;
  let next = 1;
  for (const t of tabs) {
    const m = /^tab-(\d+)$/.exec(t.id);
    const n = m ? Number(m[1]) : Number.NaN;
    if (Number.isInteger(n) && n >= 1) next = Math.max(next, n + 1);
  }
  if (typeof raw.next === "number" && Number.isInteger(raw.next) && raw.next >= 1) {
    next = Math.max(next, raw.next);
  }
  return { tabs, activeId, next };
}

/**
 * Follows an error's `cause` chain to the deepest error and returns a short,
 * loggable description. Fetch/network errors (e.g. proxy-agent) often carry
 * the real problem only in the deepest `cause`
 * (e.g. "fetch failed" -> "ECONNREFUSED 127.0.0.1:4096").
 */
function describeCause(err: unknown): string {
  let current: unknown = (err as { cause?: unknown } | null)?.cause;
  let deepest: unknown;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth++) {
    deepest = current;
    // Descend while the cause is itself an Error with its own cause.
    if (current instanceof Error) {
      const next = (current as { cause?: unknown }).cause;
      if (next !== undefined && next !== null) {
        current = next;
        continue;
      }
    }
    break;
  }
  if (deepest === undefined || deepest === null) return "none";
  if (deepest instanceof Error) return `${deepest.name}: ${deepest.message}`;
  if (typeof deepest === "string") return deepest;
  try {
    return JSON.stringify(deepest);
  } catch {
    return String(deepest);
  }
}

/** Fallback if the suggestion's scratch session never reports idle. */
const SUGGESTION_TIMEOUT_MS = 60_000;

/** In-flight follow-up suggestion for one target session. */
interface SuggestionRun {
  /** Turn counter at start (a newer prompt makes the run stale). */
  turn: number;
  scratchID: string;
  timer: ReturnType<typeof setTimeout>;
}

export class ChatController {
  private readonly config: ConfigSource;
  private readonly titles: TitleStore;
  private readonly state: MementoLike;
  private readonly actions: ChatControllerActions;
  private readonly getWorkspace?: () => WorkspaceInfo | null;
  private readonly onStatus?: (
    status: ConnectionStatus,
    detail: string | undefined,
    busy: boolean
  ) => void;
  private readonly onSessionsChanged?: (sessions: SessionSummary[]) => void;
  private readonly onWebviewSessionChanged?: (
    webview: WebviewLike,
    sessionID: string | null
  ) => void;
  private readonly notify: (text: string, kind: "info" | "error") => void;
  private readonly log?: (message: string) => void;
  private readonly makeClient: (baseUrl: string, password?: string) => OpencodeClient;
  private readonly subscribeFn?: (
    client: OpencodeClient
  ) => (signal: AbortSignal) => Promise<SseStream<V2Event>>;

  private cfg: ServerConfig | null = null;
  private sessions: SessionService | null = null;
  private stream: EventStreamService | null = null;
  private status: ConnectionStatus = "disconnected";
  private statusDetail: string | undefined;
  private connectGeneration = 0;
  private connecting = false;
  private reconnectPending = false;
  private disposed = false;

  private readonly webviews = new Set<WebviewLike>();
  /**
   * Bound session per webview (null = empty chat). A webview always shows
   * exactly this session; global operations (no target webview) only move
   * webviews that were on the old global session.
   */
  private readonly webviewSessions = new Map<WebviewLike, string | null>();
  private imageSeq = 0;
  private readonly sessionStates = new Map<string, ChatSessionState>();
  /** Server totals per session (Session.Info / `session.usage.updated`). */
  private readonly sessionTotals = new Map<string, SessionTotals>();
  /** Folder → git branch (`/api/vcs`, live via `vcs.branch.updated`). */
  private readonly gitBranches = new Map<string, GitBranchView>();
  /** Folder → time of the last branch lookup (no repeated lookups for non-git folders). */
  private readonly gitBranchTried = new Map<string, number>();
  /** OpenCode versions already offered as an update (this window). */
  private readonly updateOffered = new Set<string>();
  private readonly lastEventAt = new Map<string, number>();
  private readonly loading = new Set<string>();
  private readonly pendingEvents = new Map<string, ChatEvent[]>();
  private sessionList: SessionSummary[] = [];
  private searchQuery = "";
  /** Chat list scope (stored per workspace, default: project). */
  private sessionScope: SessionScope = "project";
  private metaTimer: ReturnType<typeof setTimeout> | null = null;
  /** model/command.updated -> debounced catalog re-fetch. */
  private catalogTimer: ReturnType<typeof setTimeout> | null = null;
  private catalogPending = new Set<"models" | "commands" | "skills">();
  private models: ModelChoice[] = [];
  /** Setup state (first-run setup, service start, provider). */
  private setupIssue: SetupIssue | null = null;
  /**
   * Subagent status (child session ID → status) from the jobs API,
   * `experimental.job.updated` and `Session.outcome`.
   */
  private readonly subagentStatus = new Map<string, SubagentJobStatus>();
  /** Server features from the configuration (undefined = unknown). */
  private todoEnabled: boolean | undefined;
  /** Session → mode whose server rules were last applied. */
  private readonly appliedRules = new Map<string, PermissionMode>();
  /** Child session (subagent) → parent session; for forwarding and mode. */
  private readonly childParent = new Map<string, string>();
  /** Jobs stopped by the user (do not count as "interrupted"). */
  private readonly userStopped = new Set<string>();
  /** Background jobs (job ID → job), running and recently finished. */
  private readonly jobs = new Map<string, JobView>();
  /** Webviews with an open search bar (context key for Esc). */
  private readonly searchOpenWebviews = new Set<WebviewLike>();
  /** Last loaded file changes per session (changes panel). */
  private readonly changes = new Map<string, SessionFileDiff[]>();
  private selectedModel: ModelRef | null = null;
  /**
   * Permission mode per session (default: the last explicitly chosen mode).
   * Extension-side; survives webview reloads via the chatState snapshot,
   * falls back to the persisted last choice on extension host restart.
   */
  private readonly permissionModes = new Map<string, PermissionMode>();
  /**
   * Last permission mode the user explicitly selected; becomes the default
   * for new sessions instead of the built-in "ask" (persisted in workspace
   * state under LAST_MODE_KEY).
   */
  private lastSetMode: PermissionMode | undefined;
  /**
   * Agent before entering plan mode (per session), restored when leaving
   * plan (choosing Ask/Auto/Bypass); without an entry (e.g. plan entered
   * via TUI) the server's default agent "build" is used.
   */
  private readonly planReturnAgents = new Map<string, string>();
  /**
   * Empty-chat webviews where plan was chosen: the next session created
   * from this webview starts directly on the plan agent (session.create
   * with agent).
   */
  private readonly pendingPlanWebviews = new Set<WebviewLike>();
  /** Empty chat: chosen (non-plan) agent for the next session. */
  private readonly pendingAgents = new Map<WebviewLike, string>();
  /** Workspace → server project ID (worktrees). */
  private projectCache: { dir: string; id: string } | undefined;
  /** Known git worktrees of the project: directory → name. */
  private worktreeDirs = new Map<string, string>();
  /**
   * Permission mode chosen in an empty chat: applies to the next session
   * created from this webview (previously silently dropped without a
   * session).
   */
  private readonly pendingModes = new Map<WebviewLike, PermissionMode>();
  /** Server's available slash commands (name + description). */
  private commands: CommandItem[] = [];
  /** Server skills (slash menu + skill management). */
  private skills: SkillItem[] = [];
  /** Raw revert state per session (`Session.Revert` incl. patches). */
  private readonly reverts = new Map<string, unknown>();
  /** Modal open request waiting for the sidebar's "ready". */
  private pendingCatalog: CatalogTab | null = null;
  private readonly attachments = new Map<string, AttachmentRef[]>();
  /**
   * Editor context (active file + current selection): source of the
   * auto-attached composer chips. Attachments are only sent with the
   * message; detection keeps running regardless.
   */
  private editorContext: { file: AttachmentRef | null; selection: AttachmentRef | null } = {
    file: null,
    selection: null
  };
  /**
   * Dismissed auto attachments (× on the chip), per chip key (session or ""
   * for empty chats): source keys like "file:<uri>" or "sel:<uri>" (file
   * granularity). Kept until the webview is shown again (onWebviewShown
   * clears the entry).
   */
  private readonly dismissedAuto = new Map<string, Set<string>>();
  /** IDs of auto-attached chips per chip key – to tell them apart from
   * manually attached chips with the same ID. */
  private readonly autoChipIds = new Map<string, Set<string>>();
  private activeSessionID: string | null = null;
  /** Chat tabs in the panel webview (right-hand area); invariant: at least 1. */
  private panelTabs: PanelTab[] = [];
  private activePanelTabId: string | null = null;
  private panelTabSeq = 1;
  /** Currently registered panel webview (null = panel not open). */
  private panelWebview: WebviewLike | null = null;
  private focusRequested = false;
  /** Unknown event types already logged once to diagnostics. */
  private readonly unmappedLogged = new Set<string>();
  private readonly stuckCheckDelayMs: number;
  /** Debounce for agent/model/command.updated (test override). */
  private readonly catalogRefreshDelayMs: number;
  /** Locale for localized messages (default German). */
  private readonly locale: Locale;
  /** Branch creation for worktree chats (git in the workspace; test override). */
  private readonly ensureBranchFn: (repoDir: string, name: string) => Promise<string | undefined>;
  /** Active stuck checks per session (sessionID -> timer). */
  private readonly stuckChecks = new Map<string, ReturnType<typeof setTimeout>>();
  /** Follow-up suggestions: target session → in-flight run. */
  private readonly suggestionRuns = new Map<string, SuggestionRun>();
  /** Scratch session ID → target session (scratch sessions stay hidden). */
  private readonly suggestionScratch = new Map<string, string>();
  /** Turn counter per session (incremented on every `prompted`). */
  private readonly suggestionTurns = new Map<string, number>();
  /** Sessions interrupted by the user: no suggestion for the next idle. */
  private readonly suggestionSkipped = new Set<string>();
  /** Subagent names for scheduled prompts (refetched after a few minutes). */
  private automationAgentCache: { at: number; names: string[] } | null = null;
  private automationRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** Looks for finished scheduled runs (notifications, header badge). */
  private automationPollTimer: ReturnType<typeof setInterval> | null = null;
  /** Run counts at the last look (`newRuns`); reset with every connection. */
  private runWatch: RunWatch = { primed: false, counts: new Map() };
  private readonly serverLifetime: (() => "window" | undefined) | undefined;

  constructor(options: ChatControllerOptions) {
    this.config = options.config;
    this.titles = options.titles;
    this.state = options.workspaceState;
    this.actions = options.actions;
    this.getWorkspace = options.getWorkspace;
    this.onStatus = options.onStatus;
    this.onSessionsChanged = options.onSessionsChanged;
    this.onWebviewSessionChanged = options.onWebviewSessionChanged;
    this.notify = options.notify;
    this.log = options.log;
    this.makeClient =
      options.makeClient ?? ((baseUrl, password) => buildClient({ baseUrl, password }));
    this.subscribeFn = options.subscribe;
    this.stuckCheckDelayMs = options.stuckCheckDelayMs ?? STUCK_CHECK_DELAY_MS;
    this.catalogRefreshDelayMs = options.catalogRefreshDelayMs ?? CATALOG_REFRESH_DELAY_MS;
    this.locale = options.locale ?? "de";
    this.ensureBranchFn = options.ensureBranch ?? ensureBranch;
    this.serverLifetime = options.serverLifetime;
    // The server sends no automation events: look now and then (only while
    // connected and a chat view exists).
    this.automationPollTimer = setInterval(() => {
      if (this.disposed || !this.sessions || this.getStatus() !== "connected") return;
      if (this.webviews.size === 0) return;
      void this.postAutomations();
    }, options.automationPollMs ?? AUTOMATION_POLL_MS);
    if (typeof this.automationPollTimer.unref === "function") this.automationPollTimer.unref();
    const stored = this.state.get<unknown>(SELECTED_MODEL_KEY);
    this.selectedModel = isModelRefValue(stored) ? stored : null;
    const storedMode = this.state.get<unknown>(LAST_MODE_KEY);
    if (isPermissionMode(storedMode)) this.lastSetMode = storedMode;
    const storedSession = this.state.get<string>(ACTIVE_SESSION_KEY);
    this.activeSessionID =
      typeof storedSession === "string" && storedSession.length > 0 ? storedSession : null;
    if (this.state.get<unknown>(SESSION_SCOPE_KEY) === "all") this.sessionScope = "all";
    const storedTabs = parseStoredPanelTabs(this.state.get<unknown>(PANEL_TABS_KEY));
    if (storedTabs) {
      this.panelTabs = storedTabs.tabs;
      this.activePanelTabId = storedTabs.activeId;
      this.panelTabSeq = storedTabs.next;
    } else {
      // First start: one tab that opens the persisted global session.
      this.panelTabs = [{ id: "tab-1", sessionID: this.activeSessionID }];
      this.activePanelTabId = "tab-1";
      this.panelTabSeq = 2;
    }
  }

  /** Logs a diagnostic line (never throws if the callback is missing/fails). */
  private logLine(message: string): void {
    if (!this.log) return;
    try {
      this.log(message);
    } catch {
      // Logging must not disrupt chat logic.
    }
  }

  // -------------------------------------------------------------------------
  // Connection
  // -------------------------------------------------------------------------

  /**
   * (Re)connects: health check (ping), then SSE stream, models and session
   * list. Concurrent calls are coalesced; older generations discard their
   * results.
   */
  async reconnect(): Promise<void> {
    if (this.disposed) return;
    if (this.connecting) {
      this.reconnectPending = true;
      return;
    }
    this.connecting = true;
    try {
      this.stopStream();
      this.resetSessionData();
      await this.connect();
      if (this.status !== "connected") return;
      // Reload history of the global active session and all webview-bound sessions.
      const toLoad = new Set<string>(this.boundSessionIDs());
      if (this.activeSessionID) toLoad.add(this.activeSessionID);
      for (const id of toLoad) {
        try {
          await this.loadHistory(id);
        } catch {
          if (id === this.activeSessionID) this.setActive(null);
        }
      }
      this.broadcastChatStates();
      this.broadcastChatTabs();
    } catch (err) {
      this.notifyError(err);
    } finally {
      this.connecting = false;
      if (this.reconnectPending) {
        this.reconnectPending = false;
        void this.reconnect();
      }
    }
  }

  private async connect(): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.connectGeneration;
    const cfg = await this.config.get();
    this.cfg = cfg;
    if (generation !== this.connectGeneration) return;
    this.logLine(
      `Connecting: ${cfg.baseUrl}` +
        (cfg.discoveredService ? " [discovered service]" : "") +
        ` (timeout ${cfg.timeoutMs} ms, ` +
        `password: ${cfg.password ? "set" : "none"})`
    );
    this.setStatus("connecting");
    const client = this.makeClient(cfg.baseUrl, cfg.password);
    // Another server: its run counts mean nothing here (no notification burst).
    this.runWatch = { primed: false, counts: new Map() };
    this.sessions = new SessionService(
      client.v2 as SessionApi,
      cfg.baseUrl,
      cfg.timeoutMs,
      cfg.password,
      this.locale
    );
    const t0 = Date.now();
    try {
      await this.sessions.ping();
      this.logLine(`Ping OK in ${Date.now() - t0} ms`);
    } catch (err) {
      if (generation !== this.connectGeneration) return;
      const e = err instanceof ChatServerError ? err : classifyError(err, cfg.baseUrl, this.locale);
      this.logLine(
        `Ping failed after ${Date.now() - t0} ms: code=${e.code}, ` +
          `message="${e.message}", cause=${describeCause(err)}`
      );
      if (e.code === "auth") this.setStatus("auth-error", e.message);
      else this.setStatus("unreachable", e.message);
      return;
    }
    if (generation !== this.connectGeneration) return;
    this.setStatus("connected");
    this.startStream(client, generation);
    void this.refreshModels();
    void this.refreshCommands();
    void this.refreshSkills();
    void this.refreshSessions();
  }

  private startStream(client: OpencodeClient, generation: number): void {
    this.stopStream();
    const subscribe = this.subscribeFn
      ? this.subscribeFn(client)
      : (signal: AbortSignal) => client.v2.event.subscribe({ signal });
    this.stream = new EventStreamService({
      subscribe,
      onEvent: (ev) => this.handleEvent(ev),
      onUnmapped: (type) => {
        if (this.unmappedLogged.has(type)) return;
        this.unmappedLogged.add(type);
        this.logLine(`Unknown event type (reported once): ${type}`);
      },
      onState: (st, detail) => {
        this.logLine(`Stream state: ${st}${detail ? ` (detail: ${detail})` : ""}`);
        if (this.disposed || generation !== this.connectGeneration) return;
        if (st === "open") {
          this.setStatus("connected");
        } else if (st === "reconnecting") {
          this.setStatus("disconnected", detail ?? t(this.locale, "streamReconnectDetail"));
        } else if (st === "connecting" && this.status !== "connected") {
          this.setStatus("connecting");
        }
      },
      locale: this.locale
    });
    this.stream.start();
  }

  private stopStream(): void {
    this.stream?.stop();
    this.stream = null;
  }

  private resetSessionData(): void {
    this.sessionStates.clear();
    this.attachments.clear();
    this.pendingEvents.clear();
    this.sessionList = [];
    this.searchQuery = "";
    this.metaTimerCancel();
    this.catalogTimerCancel();
    this.cancelAllStuckChecks();
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  private setStatus(status: ConnectionStatus, detail?: string): void {
    this.logLine(`Status: ${this.status} -> ${status}${detail ? ` (detail: ${detail})` : ""}`);
    this.status = status;
    this.statusDetail = detail;
    this.emitStatus();
    this.broadcast({ type: "connection", status, detail });
  }

  private emitStatus(): void {
    try {
      this.onStatus?.(this.status, this.statusDetail, this.activeBusy());
    } catch {
      // An error in the status callback must not break chat logic.
    }
  }

  private activeBusy(): boolean {
    return this.activeSessionID
      ? (this.sessionStates.get(this.activeSessionID)?.busy ?? false)
      : false;
  }

  // -------------------------------------------------------------------------
  // Webviews
  // -------------------------------------------------------------------------

  /**
   * Registers a webview; the returned disposable unregisters it (call on
   * the panel/view's onDidDispose). `sessionID` picks the initial session:
   * undefined = follow the global active session, null = empty chat,
   * string = exactly this session. `kind` marks the panel webview, whose
   * binding follows the active chat tab instead of the global session.
   */
  registerWebview(
    wv: WebviewLike,
    sessionID?: string | null,
    kind?: "panel" | "editor"
  ): DisposableLike {
    const bound =
      kind === "panel"
        ? (this.activePanelTab()?.sessionID ?? null)
        : sessionID === undefined
          ? this.activeSessionID
          : sessionID;
    if (kind === "panel") this.panelWebview = wv;
    this.webviews.add(wv);
    this.setWebviewSession(wv, bound);
    const msgSub = wv.onDidReceiveMessage((raw) => {
      if (isWebviewMessage(raw)) void this.handleWebviewMessage(raw, wv);
    });
    this.sendSnapshot(wv);
    // A newly registered webview (e.g. after window restore) should see the
    // current auto chips immediately.
    this.refreshAutoChips();
    this.ensureHistoryLoaded(bound);
    return {
      dispose: () => {
        msgSub.dispose();
        this.webviews.delete(wv);
        this.webviewSessions.delete(wv);
        this.pendingPlanWebviews.delete(wv);
        this.pendingAgents.delete(wv);
        this.pendingModes.delete(wv);
        if (this.panelWebview === wv) this.panelWebview = null;
        this.setSearchOpenFor(wv, false);
      }
    };
  }

  /**
   * Search bar per webview: the context key (Esc does not stop) holds while
   * any webview has search open; closed or reloaded webviews no longer count.
   */
  private setSearchOpenFor(wv: WebviewLike | undefined, open: boolean): void {
    if (!wv) return;
    const before = this.searchOpenWebviews.size > 0;
    if (open) this.searchOpenWebviews.add(wv);
    else this.searchOpenWebviews.delete(wv);
    const after = this.searchOpenWebviews.size > 0;
    if (before !== after) this.safeRun(() => this.actions.setSearchOpen?.(after));
  }

  /**
   * Loads the history of a webview-bound session if missing: on window
   * restore the connection (and thus the history reload in reconnect) can
   * finish before the tab registers – without this the tab stays empty.
   * The state is then sent to bound webviews, in case the initial snapshot
   * went out without history.
   */
  private ensureHistoryLoaded(sessionID: string | null): void {
    if (sessionID === null || this.status !== "connected") return;
    if (this.sessionStates.has(sessionID) || this.loading.has(sessionID)) return;
    void this.loadHistory(sessionID)
      .then(() => this.notifyWebviewsOf(sessionID))
      .catch((err) => this.notifyError(err));
  }

  /** Session of a registered webview (null = empty chat). */
  webviewSession(wv: WebviewLike): string | null | undefined {
    return this.webviewSessions.get(wv);
  }

  /** Global active session (status bar, extension commands). */
  getActiveSessionID(): string | null {
    return this.activeSessionID;
  }

  /**
   * Target session of a webview message: the target webview's binding,
   * or the global active session without a target.
   */
  private sessionOf(target?: WebviewLike): string | null {
    if (target === undefined) return this.activeSessionID;
    const bound = this.webviewSessions.get(target);
    // null = deliberate empty-chat binding – no fallback to global.
    return bound === undefined ? this.activeSessionID : bound;
  }

  /** Binds a webview to a session; calls onWebviewSessionChanged. */
  private setWebviewSession(wv: WebviewLike, sessionID: string | null): void {
    if (this.webviewSessions.get(wv) === sessionID) return;
    this.webviewSessions.set(wv, sessionID);
    // A real binding clears the remembered empty-chat choices.
    if (sessionID !== null) {
      this.pendingPlanWebviews.delete(wv);
      this.pendingAgents.delete(wv);
      this.pendingModes.delete(wv);
    }
    try {
      this.onWebviewSessionChanged?.(wv, sessionID);
    } catch {
      // A callback error must not disrupt chat logic.
    }
  }

  /** All webview-bound session IDs (excluding empty chats). */
  private boundSessionIDs(): Set<string> {
    const out = new Set<string>();
    for (const id of this.webviewSessions.values()) if (id !== null) out.add(id);
    return out;
  }

  /**
   * Moves webviews bound exactly to previousGlobal to newID (follower rule
   * for global operations without a target).
   */
  private rebindGlobalFollowers(previousGlobal: string | null, newID: string | null): void {
    for (const [wv, bound] of this.webviewSessions) {
      // The panel webview follows its active tab, not the global session.
      if (wv === this.panelWebview) continue;
      if (bound === previousGlobal) this.setWebviewSession(wv, newID);
    }
  }

  private hasEmptyWebview(): boolean {
    for (const bound of this.webviewSessions.values()) if (bound === null) return true;
    return false;
  }

  /** Focuses the input in the next webview that reports ready. */
  requestFocusInput(): void {
    this.focusRequested = true;
  }

  /** Focuses the input in the given webview (directly, without the one-shot flag). */
  focusWebviewInput(target: WebviewLike): void {
    this.postTo(target, { type: "focusInput" });
  }

  private postTo(target: WebviewLike, msg: ExtensionToWebview): void {
    try {
      const r = target.postMessage(msg);
      if (r && typeof (r as Promise<void>).catch === "function") {
        (r as Promise<void>).catch(() => undefined);
      }
    } catch {
      // Webview was disposed meanwhile – ignore.
    }
  }

  private broadcast(msg: ExtensionToWebview): void {
    for (const t of this.webviews) this.postTo(t, msg);
  }

  private broadcastMany(msgs: ExtensionToWebview[]): void {
    for (const m of msgs) this.broadcast(m);
  }

  /** Full state for a (re)loaded webview. */
  private sendSnapshot(target: WebviewLike): void {
    const sessionID = this.sessionOf(target);
    this.postTo(target, { type: "connection", status: this.status, detail: this.statusDetail });
    this.postTo(target, { type: "setupIssue", issue: this.setupIssue });
    this.postTo(target, this.subagentStatusMessage());
    this.postTo(target, this.jobsMessage());
    this.postTo(target, { type: "promptHistory", items: this.promptHistory() });
    if (this.todoEnabled !== undefined) {
      this.postTo(target, { type: "features", todo: this.todoEnabled });
    }
    this.postTo(target, this.sessionListMessage(sessionID));
    this.postTo(target, {
      type: "modelChanged",
      model: this.effectiveModelRef(),
      models: this.models
    });
    this.postTo(target, { type: "commands", commands: this.commands });
    this.postTo(target, { type: "skills", skills: this.skills });
    this.postTo(target, this.chatStateFor(sessionID, target));
    // Only the panel webview renders the tab strip.
    if (target === this.panelWebview) this.postTo(target, this.chatTabsMessage());
    if (this.focusRequested) {
      this.focusRequested = false;
      this.postTo(target, { type: "focusInput" });
    }
  }

  private chatStateFor(sessionID: string | null, target?: WebviewLike): ExtensionToWebview {
    const key = sessionID ?? "";
    const st = sessionID ? this.sessionStates.get(sessionID) : undefined;
    const messages = st ? messagesOf(st) : [];
    return {
      type: "chatState",
      sessionID: key,
      messages,
      busy: st?.busy ?? false,
      attachments: this.attachments.get(key) ?? [],
      permissions: [
        ...(st ? [...st.pendingPermissions.values()] : []),
        ...(sessionID ? this.childPermissions(sessionID) : [])
      ],
      questions: st ? [...st.pendingQuestions.values()] : [],
      model: this.effectiveModelRef(),
      models: this.models,
      permissionMode: this.modeFor(sessionID, target),
      agent: this.agentOf(sessionID, target),
      // Same function the webview uses live (src/usage.ts), which recomputes
      // after each step; here it serves as a consistent initial value.
      usage: st
        ? usageFor(
            messages,
            this.effectiveModelRef(),
            this.models,
            sessionID ? this.sessionTotals.get(sessionID) : undefined
          )
        : undefined,
      ...(sessionID && this.sessionTotals.has(sessionID)
        ? { totals: this.sessionTotals.get(sessionID) }
        : {}),
      ...(sessionID && this.reverts.has(sessionID)
        ? { revert: toRevertView(this.reverts.get(sessionID)) }
        : {}),
      ...this.worktreeField(sessionID),
      ...this.branchField(sessionID),
      ...(this.draftOf(key) !== undefined ? { draft: this.draftOf(key) } : {})
    };
  }

  /**
   * Session's permission mode; defaults to the last mode the user
   * explicitly chose (built-in fallback: "ask").
   * Empty chat: the target webview's remembered mode choice.
   */
  private modeFor(sessionID: string | null, target?: WebviewLike): PermissionMode {
    if (sessionID) return this.permissionModes.get(sessionID) ?? this.lastSetMode ?? "ask";
    return (target ? this.pendingModes.get(target) : undefined) ?? this.lastSetMode ?? "ask";
  }

  /**
   * Session's current agent from the session list (server truth).
   * Without a session: the remembered choice for the target webview's empty chat.
   */
  private agentOf(sessionID: string | null, target?: WebviewLike): string | undefined {
    if (sessionID) return this.sessionList.find((s) => s.id === sessionID)?.agent;
    return this.pendingAgentFor(target);
  }

  /** Agent remembered in an empty chat (plan takes precedence). */
  private pendingAgentFor(target?: WebviewLike): string | undefined {
    if (target === undefined) return undefined;
    if (this.pendingPlanWebviews.has(target)) return "plan";
    return this.pendingAgents.get(target);
  }

  /**
   * Switches the agent of the webview's session (agents tab in the modal).
   * Plan goes through enterPlan (return agent); in an empty chat the choice
   * applies to the next session. Optimistic like enterPlan.
   */
  useAgent(agent: string, target?: WebviewLike): void {
    if (agent === "plan") {
      this.enterPlan(target);
      return;
    }
    const s = this.sessions;
    if (!s) return;
    if (target !== undefined && this.webviewSessions.get(target) === null) {
      this.pendingPlanWebviews.delete(target);
      if (agent === "build") this.pendingAgents.delete(target);
      else this.pendingAgents.set(target, agent);
      this.postTo(target, this.chatStateFor(null, target));
      this.logLine(`Agent remembered (empty chat): ${agent}`);
      return;
    }
    const id = this.sessionOf(target);
    if (!id) return;
    const previous = this.agentOf(id) ?? "build";
    if (previous === agent) return;
    this.planReturnAgents.delete(id);
    this.setSessionAgent(id, agent);
    void s.switchAgent(id, agent).catch((err) => {
      this.setSessionAgent(id, previous);
      this.logLine(`Agent switch failed (${id} -> ${agent}): ${describeCause(err)}`);
      this.notifyError(err);
    });
  }

  /** All visible server agents (agents tab). */
  async listAgentViews(): Promise<AgentView[]> {
    const s = this.sessions;
    if (!s) return [];
    return s.listAgentViews(this.catalogLocation());
  }

  /** Sends each webview the chatState of its own session. */
  private broadcastChatStates(): void {
    for (const wv of this.webviews) {
      this.postTo(wv, this.chatStateFor(this.sessionOf(wv), wv));
    }
  }

  /** Sends each webview the session list with its own active ID. */
  private broadcastSessionLists(): void {
    for (const wv of this.webviews) {
      this.postTo(wv, this.sessionListMessage(this.sessionOf(wv)));
    }
  }

  private sessionListMessage(activeID: string | null): ExtensionToWebview {
    const projectAvailable = this.hasWorkspace();
    return {
      type: "sessionList",
      sessions: this.sessionList,
      activeID,
      scope: projectAvailable || this.sessionScope === "archived" ? this.sessionScope : "all",
      projectAvailable
    };
  }

  private hasWorkspace(): boolean {
    return (this.getWorkspace?.() ?? null) !== null;
  }

  /**
   * Project folder for the list filter: the same path new sessions are
   * created with (first workspace folder). undefined for scope "all" or
   * without a workspace.
   */
  private sessionListDirectory(): string | undefined {
    if (this.sessionScope !== "project") return undefined;
    return this.getWorkspace?.()?.path;
  }

  /** Only webviews bound exactly to sessionID get the chatState. */
  private notifyWebviewsOf(sessionID: string | null): void {
    for (const wv of this.webviews) {
      if (this.sessionOf(wv) === sessionID) this.postTo(wv, this.chatStateFor(sessionID, wv));
    }
  }

  // -------------------------------------------------------------------------
  // Chat tabs (panel webview, right-hand area)
  // -------------------------------------------------------------------------

  /** The active panel tab (fallback: first tab; null = no tabs). */
  private activePanelTab(): PanelTab | null {
    if (this.panelTabs.length === 0) return null;
    return this.panelTabs.find((t) => t.id === this.activePanelTabId) ?? this.panelTabs[0] ?? null;
  }

  /** Current tab state as a message for the panel webview. */
  private chatTabsMessage(): ExtensionToWebview {
    return {
      type: "chatTabs",
      tabs: this.panelTabs.map((t) => ({ id: t.id, sessionID: t.sessionID })),
      activeId: this.activePanelTab()?.id ?? ""
    };
  }

  /** Persists the tab state and sends it to the panel webview. */
  private persistPanelTabs(): void {
    void this.state.update(PANEL_TABS_KEY, {
      tabs: this.panelTabs,
      activeId: this.activePanelTabId,
      next: this.panelTabSeq
    });
    this.broadcastChatTabs();
  }

  /** Sends the current tab state to the panel webview (if any). */
  private broadcastChatTabs(): void {
    if (this.panelWebview) this.postTo(this.panelWebview, this.chatTabsMessage());
  }

  /**
   * Sets the active tab; the panel webview and the global active session
   * (status bar etc.) follow the tab.
   */
  private setActivePanelTab(id: string): void {
    const tab = this.panelTabs.find((t) => t.id === id);
    if (!tab) return;
    this.activePanelTabId = id;
    this.setActive(tab.sessionID);
    if (this.panelWebview) this.setWebviewSession(this.panelWebview, tab.sessionID);
  }

  /**
   * Creates a new chat tab ("+" in the panel, Ctrl+Alt+N). If sessionID is
   * non-null and already open in another tab, that tab is activated instead.
   */
  createPanelTab(sessionID: string | null): void {
    if (sessionID !== null) {
      const existing = this.panelTabs.find((t) => t.sessionID === sessionID);
      if (existing) {
        this.setActivePanelTab(existing.id);
        this.persistPanelTabs();
        this.notifyWebviewsOf(sessionID);
        return;
      }
    }
    const id = `tab-${this.panelTabSeq++}`;
    this.panelTabs.push({ id, sessionID });
    this.setActivePanelTab(id);
    this.persistPanelTabs();
    if (sessionID) {
      this.notifyWebviewsOf(sessionID);
      this.ensureHistoryLoaded(sessionID);
    } else if (this.panelWebview) {
      this.postTo(this.panelWebview, this.chatStateFor(null, this.panelWebview));
    }
  }

  /** Activates a tab (panel webview message). */
  selectPanelTab(id: string): void {
    const tab = this.panelTabs.find((t) => t.id === id);
    if (!tab || this.activePanelTabId === id) return;
    this.setActivePanelTab(id);
    this.persistPanelTabs();
    this.notifyWebviewsOf(tab.sessionID);
    if (tab.sessionID) this.ensureHistoryLoaded(tab.sessionID);
  }

  /**
   * Closes a tab (panel webview message). If it was the last tab, a new
   * empty tab takes its place.
   */
  closePanelTab(id: string): void {
    const idx = this.panelTabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const wasActive = this.activePanelTabId === id;
    this.panelTabs.splice(idx, 1);
    if (this.panelTabs.length === 0) {
      const fresh = { id: `tab-${this.panelTabSeq++}`, sessionID: null };
      this.panelTabs.push(fresh);
      this.activePanelTabId = fresh.id;
      this.setActive(null);
      if (this.panelWebview) this.setWebviewSession(this.panelWebview, null);
    } else if (wasActive) {
      const neighbor = this.panelTabs[Math.min(idx, this.panelTabs.length - 1)];
      if (neighbor) this.setActivePanelTab(neighbor.id);
    }
    this.persistPanelTabs();
    if (this.panelWebview && wasActive) {
      this.postTo(
        this.panelWebview,
        this.chatStateFor(this.activePanelTab()?.sessionID ?? null, this.panelWebview)
      );
    }
  }

  /**
   * Assigns a newly created server session to the active (empty) panel tab –
   * the server session only comes into being with the first prompt.
   */
  private promotePanelTab(sessionID: string): void {
    const tab = this.activePanelTab();
    if (tab && tab.sessionID === null) {
      tab.sessionID = sessionID;
      this.persistPanelTabs();
    }
  }

  /**
   * Syncs panel tabs after the panel webview was bound to a session
   * (openSession from the panel): activates the session's existing tab,
   * otherwise creates a new one.
   */
  private syncPanelTabTo(sessionID: string | null): void {
    const existing = this.panelTabs.find((t) => t.sessionID === sessionID);
    if (existing) {
      this.activePanelTabId = existing.id;
    } else {
      const id = `tab-${this.panelTabSeq++}`;
      this.panelTabs.push({ id, sessionID });
      this.activePanelTabId = id;
    }
    this.persistPanelTabs();
  }

  /** Focuses the input in the panel webview (if already open). */
  focusPanelInput(): void {
    this.focusRequested = true;
    if (this.panelWebview) this.postTo(this.panelWebview, { type: "focusInput" });
  }

  // -------------------------------------------------------------------------
  // Event routing
  // -------------------------------------------------------------------------

  private handleEvent(ev: ChatEvent): void {
    if (this.disposed) return;
    if (ev.kind === "sessionMeta") {
      if (ev.meta.deleted) {
        const deletedID = ev.meta.sessionID;
        this.sessionStates.delete(deletedID);
        this.pendingEvents.delete(deletedID);
        this.lastEventAt.delete(deletedID);
        this.attachments.delete(deletedID);
        this.permissionModes.delete(deletedID);
        this.planReturnAgents.delete(deletedID);
        this.cancelStuckCheck(deletedID);
        // Rebind affected webviews to an empty chat.
        for (const wv of this.webviews) {
          if (this.webviewSessions.get(wv) === deletedID) {
            this.setWebviewSession(wv, null);
            this.postTo(wv, this.chatStateFor(null, wv));
          }
        }
        if (this.activeSessionID === deletedID) this.setActive(null);
        // Clean up panel tabs: the session's active tab closes, background
        // tabs of this session become empty tabs.
        if (this.panelTabs.some((t) => t.sessionID === deletedID)) {
          const active = this.activePanelTab();
          if (active && active.sessionID === deletedID) {
            this.closePanelTab(active.id);
          } else {
            for (const t of this.panelTabs) if (t.sessionID === deletedID) t.sessionID = null;
            this.persistPanelTabs();
          }
        }
        this.notifyWebviewsOf(null);
        this.broadcastSessionLists();
      }
      this.scheduleSessionListRefresh();
      return;
    }
    // Agent switch (TUI, CLI or extension): keep session list data current;
    // the session's webviews get the new agent in chatState (mode pill then
    // shows "Plan").
    if (ev.kind === "agentSwitched") {
      const entry = this.sessionList.find((x) => x.id === ev.sessionID);
      if (entry) {
        entry.agent = ev.agent;
        this.broadcastSessionLists();
        this.notifyWebviewsOf(ev.sessionID);
      }
      return;
    }
    // Catalog notification (model/command.updated): empty payload, only the
    // location. The list may have changed, so reload debounced. ("agents" is
    // ignored – there is no agent menu anymore, see 0.6.0.)
    if (ev.kind === "catalogChanged") {
      if (ev.what === "models" || ev.what === "commands" || ev.what === "skills") {
        this.scheduleCatalogRefresh(ev.what);
      }
      // A new/removed sign-in changes which models exist.
      if (ev.what === "providers") this.scheduleCatalogRefresh("models");
      // An open management modal on that tab reloads itself (debounced there).
      if (
        ev.what === "mcp" ||
        ev.what === "skills" ||
        ev.what === "agents" ||
        ev.what === "providers" ||
        ev.what === "instructions"
      ) {
        for (const wv of this.webviews) this.postTo(wv, { type: "catalogStale", what: ev.what });
      }
      return;
    }
    if (ev.kind === "usageTotals") {
      const totals = { cost: ev.cost, tokens: ev.tokens };
      this.sessionTotals.set(ev.sessionID, totals);
      for (const wv of this.webviews) {
        if (this.sessionOf(wv) === ev.sessionID) {
          this.postTo(wv, { type: "sessionTotals", sessionID: ev.sessionID, totals });
        }
      }
      return;
    }
    if (ev.kind === "vcsBranch") {
      const known = this.gitBranches.get(ev.directory);
      const next: GitBranchView = {
        ...(ev.branch ? { current: ev.branch } : {}),
        ...(known?.default ? { default: known.default } : {})
      };
      this.setGitBranch(ev.directory, next);
      return;
    }
    if (ev.kind === "updateAvailable") {
      // Once per version and window – the server may repeat it.
      if (this.updateOffered.has(ev.version)) return;
      this.updateOffered.add(ev.version);
      this.logLine(`OpenCode update available: ${ev.version}`);
      if (this.actions.offerUpdate) void this.actions.offerUpdate(ev.version);
      else this.notify(t(this.locale, "updateAvailable", { version: ev.version }), "info");
      return;
    }
    // Compaction finished: the server rewrote the history asynchronously.
    // Reload and notify all webviews so the message list and usage display
    // show the summary.
    // Revert (server events, also from other clients): adopt the state;
    // after commit messages are gone → reload history.
    if (ev.kind === "revertStaged") {
      this.reverts.set(ev.sessionID, ev.revert);
      this.postRevert(ev.sessionID);
      return;
    }
    if (ev.kind === "revertCleared") {
      this.reverts.delete(ev.sessionID);
      this.postRevert(ev.sessionID);
      return;
    }
    if (ev.kind === "revertCommitted") {
      this.reverts.delete(ev.sessionID);
      void this.loadHistory(ev.sessionID)
        .then(() => this.notifyWebviewsOf(ev.sessionID))
        .catch((err) => this.notifyError(err));
      return;
    }
    if (ev.kind === "jobUpdated") {
      this.upsertJobs([ev.job]);
      return;
    }
    // Subagent result (a second one after "Continue"): the latest state
    // applies to the card and the background list.
    if (ev.kind === "synthetic") {
      const result = subagentResultOf(ev.metadata, ev.description);
      if (result) this.setSubagentStatus([[result.childID, toSubagentStatus(result.state)]]);
    }
    if (ev.kind === "compactionEnded") {
      void this.loadHistory(ev.sessionID)
        .then(() => this.notifyWebviewsOf(ev.sessionID))
        .catch((err) => this.notifyError(err));
      return;
    }
    if (ev.kind === "compactionFailed") {
      this.logLine(`Compaction failed (${ev.sessionID}): ${ev.message}`);
      // The server keeps a failed compaction entry – reload so the live
      // "Compacting…" divider turns into it.
      void this.loadHistory(ev.sessionID)
        .then(() => this.notifyWebviewsOf(ev.sessionID))
        .catch((err) => this.notifyError(err));
      // Only for a chat on screen – an auto compaction of a background chat
      // must not pop up unrelated errors.
      if ([...this.webviews].some((wv) => this.sessionOf(wv) === ev.sessionID)) {
        this.notify(
          t(this.locale, "notifyCompactFailed", {
            reason: ev.message.length > 0 ? ev.message : t(this.locale, "errUnknownServer")
          }),
          "error"
        );
      }
      return;
    }
    if (ev.kind === "sessionListChanged") {
      this.scheduleSessionListRefresh();
      return;
    }
    // A session error without sessionID hits every currently busy session.
    const targets: string[] =
      ev.kind === "sessionError"
        ? ev.sessionID === undefined
          ? this.busySessionIDs()
          : [ev.sessionID]
        : [ev.sessionID];
    for (const id of targets) this.applyEvent(id, ev);
  }

  private busySessionIDs(): string[] {
    const out: string[] = [];
    for (const [id, st] of this.sessionStates) if (st.busy) out.push(id);
    return out;
  }

  private applyEvent(sessionID: string, ev: ChatEvent): void {
    if (this.loading.has(sessionID)) {
      const list = this.pendingEvents.get(sessionID) ?? [];
      list.push(ev);
      this.pendingEvents.set(sessionID, list);
      return;
    }
    this.lastEventAt.set(sessionID, Date.now());
    const prev = this.sessionStates.get(sessionID) ?? createChatSessionState(sessionID);
    const { state, emitted } = reduceChatEvent(prev, ev, this.locale);
    this.sessionStates.set(sessionID, state);
    this.evictStates();
    this.maybeScheduleStuckCheck(sessionID);
    if (ev.kind === "toolSuccess" && ev.childSessionID) {
      this.childParent.set(ev.childSessionID, sessionID);
    }
    // The agent changed a schedule itself: refresh lists and badges (the
    // server sends no automation events).
    if (
      (ev.kind === "toolSuccess" || ev.kind === "toolFailed") &&
      emitted.some((m) => m.type === "partUpdated" && m.part.automation !== undefined)
    ) {
      this.scheduleAutomationRefresh();
    }
    const finalEmitted = this.maybeAutoApproveEmit(sessionID, emitted);
    this.broadcastMany(finalEmitted);
    this.forwardToRoot(sessionID, finalEmitted);
    if (finalEmitted.some((m) => m.type === "busyChanged")) this.emitStatus();
    this.handleSuggestionEvent(sessionID, ev);
  }

  // -------------------------------------------------------------------------
  // Follow-up suggestions (setting `followUpSuggestions`)
  // -------------------------------------------------------------------------

  /**
   * Event side of the follow-up suggestion flow: on the final reply
   * (`idle`) of a visible session a scratch session asks the model for
   * one short next prompt; when the scratch session settles, the
   * normalized reply is broadcast to the composer and the scratch session
   * is deleted. A newer user prompt (`prompted`) aborts the in-flight run.
   */
  private handleSuggestionEvent(sessionID: string, ev: ChatEvent): void {
    if (this.suggestionScratch.has(sessionID)) {
      if (ev.kind === "idle" || ev.kind === "sessionError") {
        this.finishSuggestion(sessionID, ev.kind === "sessionError");
      }
      return;
    }
    if (ev.kind === "prompted") {
      if (this.suggestionRuns.has(sessionID)) this.abandonSuggestion(sessionID);
      this.suggestionTurns.set(sessionID, (this.suggestionTurns.get(sessionID) ?? 0) + 1);
      return;
    }
    if (ev.kind === "idle") this.maybeStartSuggestion(sessionID);
  }

  /** Starts the suggestion for a just-idle session (best effort, async). */
  private maybeStartSuggestion(sessionID: string): void {
    if (this.suggestionSkipped.has(sessionID)) {
      // The reply was interrupted by the user – no suggestion right after.
      this.suggestionSkipped.delete(sessionID);
      return;
    }
    if (!this.cfg?.followUpSuggestions || this.disposed) return;
    if (this.suggestionRuns.has(sessionID)) return;
    // Only for a chat this window actually shows. The event stream carries
    // every session of the shared server – including other windows' hidden
    // scratch sessions, which this window cannot tell apart from real chats.
    // Answering their `idle` with a new scratch made windows trigger each
    // other in an endless loop (hundreds of model requests per minute).
    if (![...this.webviews].some((wv) => this.sessionOf(wv) === sessionID)) return;
    const st = this.sessionStates.get(sessionID);
    if (!st) return;
    if (extractSuggestionText(st).trim().length === 0) return; // e.g. tools only
    void this.startSuggestion(sessionID);
  }

  private async startSuggestion(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    const st = this.sessionStates.get(sessionID);
    if (!st) return;
    const assistant = extractSuggestionText(st);
    if (assistant.trim().length === 0) return;
    const user = this.lastUserMessageOf(sessionID)?.text ?? "";
    const turn = this.suggestionTurns.get(sessionID) ?? 0;
    const text = buildSuggestionPrompt({ user, assistant });
    const model = this.suggestionModelRef();
    const ws = this.getWorkspace?.() ?? null;
    const location = ws ? { directory: ws.path } : undefined;
    // The `title` agent has a tiny base context and never calls tools for
    // this prompt; if the server rejects it (unknown agent at prompt
    // time), retry once with the default agent.
    for (const agent of [SUGGESTION_AGENT, undefined]) {
      if (this.disposed || (this.suggestionTurns.get(sessionID) ?? 0) !== turn) return;
      let scratchID: string | undefined;
      try {
        const info = await s.createSession(model ?? undefined, location, agent);
        scratchID = info.id;
        // Register before the prompt: the server's `session.created` event
        // schedules a session-list refresh that must already see the scratch
        // as hidden (otherwise it can flash into the list).
        this.suggestionScratch.set(scratchID, sessionID);
        await s.sendPrompt(scratchID, { text });
      } catch (err) {
        this.logLine(
          `Follow-up suggestion start failed (agent=${agent ?? "default"}): ` +
            `${describeCause(err)}`
        );
        if (scratchID) {
          this.suggestionScratch.delete(scratchID);
          this.sessionStates.delete(scratchID);
          await s.deleteSession(scratchID).catch(() => undefined);
        }
        if (this.disposed || (this.suggestionTurns.get(sessionID) ?? 0) !== turn) return;
        continue;
      }
      const run: SuggestionRun = {
        turn,
        scratchID,
        timer: setTimeout(() => {
          this.logLine(`Follow-up suggestion for ${sessionID} timed out`);
          this.abandonSuggestion(sessionID);
        }, SUGGESTION_TIMEOUT_MS)
      };
      if (typeof run.timer.unref === "function") run.timer.unref();
      this.suggestionRuns.set(sessionID, run);
      this.logLine(`Follow-up suggestion started: ${sessionID} → ${scratchID}`);
      return;
    }
  }

  /** A newer prompt arrived: abort the in-flight run (interrupt + delete). */
  private abandonSuggestion(targetID: string): void {
    const run = this.suggestionRuns.get(targetID);
    if (!run) return;
    clearTimeout(run.timer);
    this.suggestionRuns.delete(targetID);
    this.cancelSuggestionScratch(run.scratchID, true);
  }

  /**
   * The scratch session settled (idle or error): read the reply, clean up
   * (interrupt if it is still running, then delete), broadcast the
   * suggestion to the target session's composer.
   */
  private finishSuggestion(scratchID: string, errored: boolean): void {
    const target = this.suggestionScratch.get(scratchID);
    const run = target ? this.suggestionRuns.get(target) : undefined;
    if (!target || !run || run.scratchID !== scratchID) return; // cleaned up
    const st = this.sessionStates.get(scratchID);
    const raw = st ? extractSuggestionText(st) : "";
    clearTimeout(run.timer);
    this.suggestionRuns.delete(target);
    this.cancelSuggestionScratch(scratchID, errored);
    if (errored) {
      this.logLine(`Follow-up suggestion failed (target ${target})`);
      return;
    }
    const text = normalizeSuggestion(raw);
    if (text.length === 0) {
      this.logLine(`Follow-up suggestion for ${target}: no usable reply`);
      return;
    }
    if ((this.suggestionTurns.get(target) ?? 0) !== run.turn) {
      this.logLine(`Follow-up suggestion for ${target}: stale, discarded`);
      return;
    }
    this.logLine(`Follow-up suggestion for ${target}: ${text}`);
    this.broadcast({ type: "suggestion", sessionID: target, text });
  }

  /** Deregisters the scratch session and removes it from the server. */
  private cancelSuggestionScratch(scratchID: string, interrupted: boolean): void {
    const target = this.suggestionScratch.get(scratchID);
    if (target) {
      const run = this.suggestionRuns.get(target);
      if (run && run.scratchID === scratchID) {
        clearTimeout(run.timer);
        this.suggestionRuns.delete(target);
      }
    }
    this.suggestionScratch.delete(scratchID);
    this.sessionStates.delete(scratchID);
    const s = this.sessions;
    if (!s) return;
    // Best effort – the server keeps running after the extension host is
    // disposed, so the scratch session must not be left behind.
    const interrupt = interrupted
      ? s.interrupt(scratchID).catch(() => undefined)
      : Promise.resolve(undefined);
    void interrupt.then(() => s.deleteSession(scratchID)).catch(() => undefined);
  }

  /** Model for the scratch session: override setting, else the session model. */
  private suggestionModelRef(): ModelRef | null {
    const override = this.cfg?.followUpSuggestionsModel ?? "";
    if (override.trim().length > 0) return parseModelRef(override.trim()) ?? null;
    return this.effectiveModelRef();
  }

  /**
   * Sets server rules matching the permission mode (subagents: the main
   * chat's mode). Only on change; older servers without session rules
   * reject – then the extension's auto-approval remains.
   */
  private async applySessionRules(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    const mode = this.modeFor(this.rootOf(sessionID));
    if (this.appliedRules.get(sessionID) === mode) return;
    this.appliedRules.set(sessionID, mode);
    try {
      await s.setSessionPermissions(sessionID, sessionRulesFor(mode));
      this.logLine(`Server rules for ${sessionID}: ${mode}`);
    } catch (err) {
      this.logLine(`Server rules for ${sessionID} not set: ${describeCause(err)}`);
    }
  }

  /** Root session of a subagent tree (the session itself if not a child). */
  private rootOf(sessionID: string): string {
    let id = sessionID;
    for (let i = 0; i < 20; i++) {
      const parent = this.childParent.get(id);
      if (!parent) break;
      id = parent;
    }
    return id;
  }

  /** Subagent display name (agent · task) for forwarded cards. */
  private subagentLabel(childID: string): string {
    const job = this.jobs.get(childID);
    return [job?.agent, job?.description ?? job?.title].filter(Boolean).join(" · ") || childID;
  }

  /**
   * Subagent permission requests also show in the main chat: child sessions
   * are not bound to any webview, so without forwarding they waited unnoticed
   * (observed live). The card keeps the child session (the reply goes there)
   * and carries the subagent as a hint.
   */
  private forwardToRoot(sessionID: string, emitted: ExtensionToWebview[]): void {
    const root = this.rootOf(sessionID);
    if (root === sessionID) return;
    for (const m of emitted) {
      if (m.type === "permissionRequested") {
        this.broadcast({
          type: "permissionRequested",
          sessionID: root,
          permission: { ...m.permission, subagent: this.subagentLabel(sessionID) }
        });
      } else if (m.type === "permissionResolved") {
        this.broadcast({ ...m, sessionID: root });
      }
    }
  }

  /** Pending subagent requests of a chat (for the snapshot). */
  private childPermissions(rootID: string): PermissionCard[] {
    const out: PermissionCard[] = [];
    for (const [id, st] of this.sessionStates) {
      if (id === rootID || this.rootOf(id) !== rootID) continue;
      for (const card of st.pendingPermissions.values()) {
        out.push({ ...card, subagent: this.subagentLabel(id) });
      }
    }
    return out;
  }

  /**
   * Auto-approval by permission mode: new permission cards the session's
   * mode approves are marked `autoApproved` (before the broadcast) and the
   * approval is sent to the server. The webview renders such cards dimmed
   * with a badge instead of action buttons.
   */
  private maybeAutoApproveEmit(
    sessionID: string,
    emitted: ExtensionToWebview[]
  ): ExtensionToWebview[] {
    const requested = emitted.filter(
      (m): m is Extract<ExtensionToWebview, { type: "permissionRequested" }> =>
        m.type === "permissionRequested"
    );
    if (requested.length === 0) return emitted;
    const approved = this.markAutoApproved(
      sessionID,
      requested.map((m) => m.permission)
    );
    if (approved.length === 0) return emitted;
    const ids = new Set(approved);
    return emitted.map((m) =>
      m.type === "permissionRequested" && ids.has(m.permission.id)
        ? { ...m, permission: { ...m.permission, autoApproved: true } }
        : m
    );
  }

  /**
   * Marks the given cards (already in session state) whose action the
   * current mode auto-approves as `autoApproved` and sends the approvals.
   * Returns the approved request IDs (empty if none match).
   */
  private markAutoApproved(sessionID: string, cards: PermissionCard[]): string[] {
    const st = this.sessionStates.get(sessionID);
    if (!st) return [];
    // Subagents follow their main chat's mode.
    const mode = this.modeFor(this.rootOf(sessionID));
    const auto = cards.filter((c) => shouldAutoApprove(mode, c.action));
    if (auto.length === 0) return [];
    const ps = new Map(st.pendingPermissions);
    for (const card of auto) ps.set(card.id, { ...card, autoApproved: true });
    this.sessionStates.set(sessionID, { ...st, pendingPermissions: ps });
    for (const card of auto)
      void this.autoApprovePermission(sessionID, { ...card, autoApproved: true });
    return auto.map((c) => c.id);
  }

  /**
   * Sends the auto-approval (reply "once") to the server and resolves the
   * request locally. If the reply fails (e.g. already answered elsewhere),
   * the card becomes actionable again – the mode must not block the user.
   */
  private async autoApprovePermission(sessionID: string, card: PermissionCard): Promise<void> {
    const s = this.sessions;
    if (!s || this.disposed) return;
    try {
      await s.replyPermission(sessionID, card.id, "once");
      // Resolve locally so the card disappears even if the server echo
      // (permission.v2.replied) is missing or late.
      this.applyEvent(sessionID, {
        kind: "permissionReplied",
        sessionID,
        requestID: card.id,
        reply: "once"
      });
    } catch (err) {
      this.unmarkAutoApproved(sessionID, card.id);
      this.logLine(
        `Auto-approval failed (${card.id}, action ${card.action}): ${describeCause(err)}`
      );
    }
  }

  /** Unmarks a card after a failed auto-approval. */
  private unmarkAutoApproved(sessionID: string, requestID: string): void {
    const st = this.sessionStates.get(sessionID);
    const card = st ? st.pendingPermissions.get(requestID) : undefined;
    if (!st || !card || !card.autoApproved) return;
    const clean: PermissionCard = { ...card };
    delete clean.autoApproved;
    const ps = new Map(st.pendingPermissions);
    ps.set(requestID, clean);
    this.sessionStates.set(sessionID, { ...st, pendingPermissions: ps });
    this.notifyWebviewsOf(sessionID);
  }

  /**
   * Bounds the state cache by dropping the oldest inactive session.
   * The global session and all webview-bound sessions are kept.
   */
  private evictStates(): void {
    const protectedIDs = this.boundSessionIDs();
    while (this.sessionStates.size > MAX_STATES) {
      let oldest: string | null = null;
      let oldestAt = Infinity;
      for (const id of this.sessionStates.keys()) {
        if (id === this.activeSessionID) continue;
        if (protectedIDs.has(id)) continue;
        const at = this.lastEventAt.get(id) ?? 0;
        if (at < oldestAt) {
          oldestAt = at;
          oldest = id;
        }
      }
      if (!oldest) break;
      this.sessionStates.delete(oldest);
      this.lastEventAt.delete(oldest);
      this.attachments.delete(oldest);
      this.pendingEvents.delete(oldest);
    }
  }

  // -------------------------------------------------------------------------
  // Stuck check (rescue for invisibly pending requests)
  // -------------------------------------------------------------------------

  /**
   * Stuck rescue: a busy session without a card is probably waiting on a
   * request the extension never received (events are not replayed after a
   * reconnect). Sets a one-shot timer that triggers `syncPendingRequests`;
   * cards or idle cancel a running timer.
   */
  private maybeScheduleStuckCheck(sessionID: string): void {
    if (this.suggestionScratch.has(sessionID)) return; // scratch session
    const st = this.sessionStates.get(sessionID);
    if (!st || !st.busy || st.pendingQuestions.size > 0 || st.pendingPermissions.size > 0) {
      this.cancelStuckCheck(sessionID);
      return;
    }
    if (this.stuckChecks.has(sessionID)) return;
    const timer = setTimeout(() => {
      this.stuckChecks.delete(sessionID);
      void this.syncPendingRequests(sessionID);
    }, this.stuckCheckDelayMs);
    if (typeof timer.unref === "function") timer.unref();
    this.stuckChecks.set(sessionID, timer);
  }

  private cancelStuckCheck(sessionID: string): void {
    const timer = this.stuckChecks.get(sessionID);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.stuckChecks.delete(sessionID);
    }
  }

  private cancelAllStuckChecks(): void {
    for (const timer of this.stuckChecks.values()) clearTimeout(timer);
    this.stuckChecks.clear();
  }

  /**
   * Fetches the session's pending question/permission requests from the
   * server and shows new cards (existing ones stay untouched). Discarded if
   * the session state goes away during the fetch. Repeats while the session
   * stays busy without cards; if the fetch itself fails, it is not
   * rescheduled (the next events trigger it again).
   */
  private async syncPendingRequests(sessionID: string): Promise<void> {
    if (this.disposed || this.loading.has(sessionID)) return;
    const s = this.sessions;
    const st = this.sessionStates.get(sessionID);
    if (!s || !st || !st.busy) return;
    const [questions, permissions] = await Promise.all([
      s.listPendingQuestions(sessionID).catch(() => null),
      s.listPendingPermissions(sessionID).catch(() => null)
    ]);
    if (this.disposed) return;
    const current = this.sessionStates.get(sessionID);
    if (!current || !current.busy) return;
    let next: ChatSessionState = current;
    let added = 0;
    for (const card of questions ?? []) if (!next.pendingQuestions.has(card.id)) added += 1;
    for (const card of permissions ?? []) if (!next.pendingPermissions.has(card.id)) added += 1;
    if (added > 0) {
      const qs = new Map(next.pendingQuestions);
      for (const card of questions ?? []) if (!qs.has(card.id)) qs.set(card.id, card);
      const ps = new Map(next.pendingPermissions);
      const newPerms: PermissionCard[] = [];
      for (const card of permissions ?? []) {
        if (!ps.has(card.id)) {
          ps.set(card.id, card);
          newPerms.push(card);
        }
      }
      next = { ...next, pendingQuestions: qs, pendingPermissions: ps };
      this.sessionStates.set(sessionID, next);
      this.logLine(
        `Stuck check: loaded ${added} pending ${added === 1 ? "request" : "requests"} for ${sessionID}`
      );
      // Treat late-loaded cards the mode auto-approves like live ones.
      this.markAutoApproved(sessionID, newPerms);
      this.notifyWebviewsOf(sessionID);
    }
    const bothFailed = questions === null && permissions === null;
    if (!bothFailed) this.maybeScheduleStuckCheck(sessionID);
  }

  private metaTimerCancel(): void {
    if (this.metaTimer) {
      clearTimeout(this.metaTimer);
      this.metaTimer = null;
    }
  }

  /** session.created/updated/deleted -> debounced list refresh. */
  private scheduleSessionListRefresh(): void {
    if (this.metaTimer) return;
    this.metaTimer = setTimeout(() => {
      this.metaTimer = null;
      void this.refreshSessions();
    }, META_REFRESH_DELAY_MS);
    if (typeof this.metaTimer.unref === "function") this.metaTimer.unref();
  }

  private catalogTimerCancel(): void {
    if (this.catalogTimer) {
      clearTimeout(this.catalogTimer);
      this.catalogTimer = null;
    }
    this.catalogPending.clear();
  }

  /** model/command.updated -> debounced refresh of the affected catalogs. */
  private scheduleCatalogRefresh(what: "models" | "commands" | "skills"): void {
    this.catalogPending.add(what);
    if (this.catalogTimer) return;
    this.catalogTimer = setTimeout(() => {
      const pending = [...this.catalogPending];
      this.catalogPending.clear();
      this.catalogTimer = null;
      if (pending.includes("models")) void this.refreshModels();
      if (pending.includes("commands")) void this.refreshCommands();
      if (pending.includes("skills")) void this.refreshSkills();
    }, this.catalogRefreshDelayMs);
    if (typeof this.catalogTimer.unref === "function") this.catalogTimer.unref();
  }

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  /** Session.Info totals (cost, tokens) – they only grow, keep the larger one. */
  private rememberTotals(info: SessionV2Info): void {
    if (typeof info.cost !== "number") return;
    const tk = info.tokens as { input?: number; output?: number; reasoning?: number } | undefined;
    const tokens = (tk?.input ?? 0) + (tk?.output ?? 0) + (tk?.reasoning ?? 0);
    const prev = this.sessionTotals.get(info.id);
    this.sessionTotals.set(info.id, {
      cost: Math.max(info.cost, prev?.cost ?? 0),
      tokens: Math.max(tokens, prev?.tokens ?? 0)
    });
  }

  private async refreshSessions(): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    let list: SessionSummary[];
    try {
      const search = this.searchQuery.length > 0 ? this.searchQuery : undefined;
      const archived = this.sessionScope === "archived";
      const dir = this.sessionListDirectory();
      let infos = await s.listSessions(search, dir, archived);
      // Project view: chats in the project's git worktrees belong to it too
      // (the server's directory filter is exact).
      if (dir !== undefined) {
        const extra = await Promise.all(
          (await this.refreshWorktrees()).map((wt) =>
            s.listSessions(search, wt, archived).catch(() => [])
          )
        );
        if (extra.some((l) => l.length > 0)) {
          infos = [...infos, ...extra.flat()].sort(
            (a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0)
          );
        }
      }
      for (const info of infos) this.rememberTotals(info);
      let active: Set<string>;
      try {
        active = await s.activeSessions();
      } catch {
        active = new Set();
      }
      // Hide empty sessions (never answered) – unless in use (active, open,
      // running) or locally named.
      const inUse = new Set<string>(
        [this.activeSessionID, ...this.webviewSessions.values()].filter(
          (id): id is string => typeof id === "string"
        )
      );
      list = infos
        // Scratch sessions for follow-up suggestions are never shown.
        .filter((info) => !this.suggestionScratch.has(info.id))
        // Child sessions (subagents) appear as a card in the parent chat.
        .filter((info) => typeof info.parentID !== "string" || inUse.has(info.id))
        .filter(
          (info) =>
            !isEmptySession(info) ||
            inUse.has(info.id) ||
            active.has(info.id) ||
            this.titles.titleOf(info.id) !== undefined
        )
        .map((info) => {
          const summary = sessionToSummary(info, {
            localTitle: this.titles.titleOf(info.id),
            busy: active.has(info.id)
          });
          const wt = this.worktreeName(summary.location);
          if (!wt) return summary;
          // Worktree rows show the branch too (`/api/vcs`, live-tracked).
          const branch = summary.location
            ? this.gitBranches.get(summary.location)?.current
            : undefined;
          return { ...summary, worktree: wt, ...(branch ? { branch } : {}) };
        });
    } catch {
      return; // Server currently unreachable: keep the old list.
    }
    if (this.searchQuery.length > 0) {
      const q = this.searchQuery.toLowerCase();
      list = list.filter((x) => (x.localTitle ?? x.title).toLowerCase().includes(q));
    }
    this.sessionList = list;
    try {
      this.onSessionsChanged?.(list);
    } catch {
      // A callback error must not disrupt chat logic.
    }
    this.broadcastSessionLists();
  }

  /**
   * Opens a session (loads history); null = empty chat. With `target` only
   * that webview is rebound; without, webviews on the old global session
   * follow (follower rule).
   */
  async openSession(sessionID: string | null, target?: WebviewLike): Promise<void> {
    const previousGlobal = this.activeSessionID;
    this.setActive(sessionID);
    if (target !== undefined) {
      this.setWebviewSession(target, sessionID);
      // Panel: activate or create the tab for this session.
      if (target === this.panelWebview) this.syncPanelTabTo(sessionID);
    } else {
      this.rebindGlobalFollowers(previousGlobal, sessionID);
    }
    if (sessionID) await this.loadHistory(sessionID);
    this.notifyWebviewsOf(sessionID);
    this.emitStatus();
  }

  /**
   * Loads a session's history (no binding or broadcast).
   * Throws if the fetches fail.
   */
  private async loadHistory(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    this.loading.add(sessionID);
    let messages;
    let busy = false;
    let questions: QuestionCard[] | null = null;
    let permissions: PermissionCard[] | null = null;
    let inbox: ChatMessageView[] | null = null;
    try {
      [messages, busy, questions, permissions, inbox] = await Promise.all([
        s.getMessages(sessionID),
        s
          .activeSessions()
          .then((set) => set.has(sessionID))
          .catch(() => false),
        // Load pending requests: SSE events are not replayed after a
        // reconnect; without this, missed questions/permissions stay
        // invisible (session hangs "busy").
        s.listPendingQuestions(sessionID).catch(() => null),
        s.listPendingPermissions(sessionID).catch(() => null),
        // Messages still waiting in the inbox (sent while busy) are not in
        // the history yet.
        s
          .listInbox(sessionID)
          .then((body) => inboxToViews(sessionID, body, this.locale))
          .catch(() => null),
        // Staged revert (survives reload/reconnect).
        s
          .getRevertRaw(sessionID)
          .then((raw) => {
            if (raw !== undefined) this.reverts.set(sessionID, raw);
            else this.reverts.delete(sessionID);
          })
          .catch(() => undefined)
      ]);
      const views = messagesToViews(sessionID, messages, this.locale);
      const old = this.sessionStates.get(sessionID);
      const known = new Set(views.map((v) => v.id));
      const all = [...views];
      // Live messages not yet persisted by the server (e.g. a running
      // reply) keep their place at the end.
      if (old) {
        for (const id of old.messageOrder) {
          const m = old.messages.get(id);
          // Compaction dividers: the server history is the truth (a live
          // placeholder without server ID must not survive the reload).
          if (m && !known.has(m.id) && !m.compaction) {
            // A waiting message that is no longer in the inbox was
            // cancelled (delivered ones are in the history).
            if (m.queued !== undefined && inbox !== null) continue;
            all.push(m);
            known.add(m.id);
          }
        }
      }
      for (const m of inbox ?? []) {
        if (!known.has(m.id)) {
          all.push(m);
          known.add(m.id);
        }
      }
      const st = createChatSessionState(sessionID);
      st.messageOrder = all.map((v) => v.id);
      st.messages = new Map(all.map((v) => [v.id, v]));
      st.busy = busy;
      st.status = busy ? "busy" : "idle";
      // Pending cards: the server wins (its list is current); only if the
      // fetch failed do locally known cards survive.
      if (questions !== null) {
        st.pendingQuestions = new Map(questions.map((q) => [q.id, q]));
      } else if (old && old.pendingQuestions.size > 0) {
        st.pendingQuestions = old.pendingQuestions;
      }
      if (permissions !== null) {
        st.pendingPermissions = new Map(permissions.map((p) => [p.id, p]));
      } else if (old && old.pendingPermissions.size > 0) {
        st.pendingPermissions = old.pendingPermissions;
      }
      this.sessionStates.set(sessionID, st);
      this.lastEventAt.set(sessionID, Date.now());
    } finally {
      this.loading.delete(sessionID);
    }
    void this.refreshSubagentStatus(sessionID);
    void this.refreshJobs(sessionID);
    const pending = this.pendingEvents.get(sessionID);
    if (pending) {
      this.pendingEvents.delete(sessionID);
      for (const ev of pending) this.applyEvent(sessionID, ev);
    }
    this.maybeScheduleStuckCheck(sessionID);
  }

  /**
   * Empty chat; the server session only comes into being with the first
   * prompt. With `target` only that webview is cleared.
   */
  async newSession(target?: WebviewLike): Promise<void> {
    const previousGlobal = this.activeSessionID;
    this.setActive(null);
    if (target !== undefined) {
      this.setWebviewSession(target, null);
    } else {
      this.rebindGlobalFollowers(previousGlobal, null);
    }
    this.notifyWebviewsOf(null);
  }

  private setActive(sessionID: string | null): void {
    this.activeSessionID = sessionID;
    void this.state.update(ACTIVE_SESSION_KEY, sessionID);
    this.emitStatus();
  }

  /**
   * Rename: on the server first (PATCH, visible to all clients); if that
   * fails (older server, offline), fall back to the local display title.
   * A server title replaces an old local one.
   */
  async renameSession(sessionID: string, title: string): Promise<void> {
    const t = title.trim();
    if (t.length === 0) return;
    const s = this.sessions;
    let onServer = false;
    if (s) {
      try {
        await s.renameSession(sessionID, t);
        onServer = true;
      } catch (err) {
        this.logLine(`Rename on server failed (${sessionID}): ${describeCause(err)}`);
      }
    }
    if (onServer) {
      const entry = this.sessionList.find((x) => x.id === sessionID);
      if (entry) entry.title = t;
      if (this.titles.titleOf(sessionID) !== undefined) await this.titles.clear(sessionID);
    } else {
      await this.titles.set(sessionID, t);
    }
    void this.refreshSessions();
  }

  /**
   * Permanently deletes a session (incl. child sessions). The server event
   * `session.deleted` cleans up state, tabs and the active session.
   */
  async deleteSession(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    await s.deleteSession(sessionID);
    this.logLine(`Session deleted: ${sessionID}`);
    if (this.titles.titleOf(sessionID) !== undefined) await this.titles.clear(sessionID);
    void this.refreshSessions();
  }

  /**
   * Archives or restores a chat on the server. An archived chat leaves the
   * normal list (scope "archived" shows it); open tabs keep working.
   */
  async archiveSession(sessionID: string, archived: boolean): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    await s.setArchived(sessionID, archived);
    this.logLine(`Session ${archived ? "archived" : "restored"}: ${sessionID}`);
    // Immediately out of the current list; the refresh confirms.
    this.sessionList = this.sessionList.filter((x) => x.id !== sessionID);
    this.broadcastSessionLists();
    void this.refreshSessions();
  }

  /**
   * Takes a waiting message back; the server's `session.inbox.cancelled`
   * removes it from the chat.
   */
  async cancelQueued(messageID: string, target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    const id = this.sessionOf(target);
    if (!s || !id) return;
    await s.cancelInbox(id, messageID);
    this.logLine(`Queued message cancelled: ${messageID}`);
  }

  /** Running shell command of the webview's chat → background job. */
  async backgroundTools(target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    const id = this.sessionOf(target);
    if (!s || !id) return;
    await s.backgroundTools(id);
    this.logLine(`Tools moved to background: ${id}`);
  }

  /**
   * Forks the webview's chat (whole history, or everything before
   * `beforeMessageID`) and opens the fork in the same webview; `prefill`
   * goes into its composer (fork "from here" = edit that message there).
   */
  async forkSession(
    beforeMessageID: string | undefined,
    prefill: string | undefined,
    target?: WebviewLike
  ): Promise<void> {
    const s = this.sessions;
    const id = this.sessionOf(target);
    if (!s || !id) return;
    const fork = await s.forkSession(id, beforeMessageID);
    this.logLine(
      `Session forked: ${id} → ${fork.id}` + (beforeMessageID ? ` (before ${beforeMessageID})` : "")
    );
    await this.openSession(fork.id, target);
    if (prefill && prefill.trim().length > 0) this.setComposerText(prefill, target);
    void this.refreshSessions();
  }

  async searchSessions(query: string): Promise<void> {
    this.searchQuery = query.trim();
    void this.refreshSessions();
  }

  async setSessionScope(scope: SessionScope): Promise<void> {
    if (scope === this.sessionScope) return;
    this.sessionScope = scope;
    void this.state.update(SESSION_SCOPE_KEY, scope === "all" ? "all" : undefined);
    // Switch immediately (toggle state); the list follows from the server.
    this.broadcastSessionLists();
    await this.refreshSessions();
  }

  // -------------------------------------------------------------------------
  // Send / stop / retry
  // -------------------------------------------------------------------------

  async send(
    text: string,
    chips: AttachmentRef[],
    target?: WebviewLike,
    delivery?: SendDelivery
  ): Promise<void> {
    const trimmed = text.trim();
    if (trimmed.length === 0 && chips.length === 0) return;
    if (this.status === "auth-error") {
      this.logLine("Send rejected: status=auth-error");
      this.notify(t(this.locale, "notifyAuth"), "error");
      return;
    }
    if (this.status === "unreachable" || this.status === "disconnected") {
      this.logLine(`Send rejected: status=${this.status}`);
      this.notify(t(this.locale, "notifyNoConnection"), "error");
      return;
    }
    const s = this.sessions;
    if (!s || !this.cfg) {
      this.logLine(
        `Send aborted: ${!s ? "no SessionService" : "no configuration"} ` +
          `(status=${this.status})`
      );
      return;
    }
    let sessionID = this.sessionOf(target);
    try {
      if (!sessionID) {
        const previousGlobal = this.activeSessionID;
        const ws = this.getWorkspace?.() ?? null;
        const info = await s.createSession(
          this.effectiveModelRef() ?? undefined,
          ws ? { directory: ws.path } : undefined,
          // Empty chat with an agent choice (plan or other): create the session on it.
          this.pendingAgentFor(target)
        );
        sessionID = info.id;
        this.logLine(`Session created: ${sessionID}`);
        // Clean up BEFORE binding: setWebviewSession clears the remembered
        // empty-chat choices.
        this.applyPendingCreation(sessionID, target);
        if (target !== undefined) {
          this.setWebviewSession(target, sessionID);
        } else {
          this.rebindGlobalFollowers(previousGlobal, sessionID);
        }
        // Panel: the empty tab becomes the new session's tab.
        if (target === this.panelWebview) this.promotePanelTab(sessionID);
        this.sessionStates.set(sessionID, createChatSessionState(sessionID));
        // The empty chat's chips move to the new session; while a webview is
        // still on "", its chips stay there.
        if (!this.hasEmptyWebview()) this.attachments.delete("");
      }
      this.setActive(sessionID);
      this.attachments.set(sessionID, chips);
      this.broadcast({ type: "attachments", sessionID, attachments: chips });
      // A staged revert counts as confirmed with the new message.
      await this.commitPendingRevert(sessionID);
      // Server rules for the mode (also for older sessions without rules).
      await this.applySessionRules(sessionID);
      const input = toPromptInput(trimmed, this.collectSendAttachments(chips));
      // "Stop and send": interrupt the running reply first.
      if (delivery === "interrupt" && this.sessionStates.get(sessionID)?.busy) {
        this.suggestionSkipped.add(sessionID);
        await s.interrupt(sessionID);
      } else if (delivery === "steer" || delivery === "queue") {
        input.delivery = delivery;
      }
      await s.sendPrompt(sessionID, input);
      // Prompt accepted: the composer chips went with the user message and
      // are consumed. Without clearing, the chip sticks and an empty Enter
      // resends the same attachments.
      this.attachments.set(sessionID, []);
      this.broadcast({ type: "attachments", sessionID, attachments: [] });
      // Auto chips (active file/selection) reappear: detection keeps
      // running, they were only sent with this one message.
      this.refreshAutoChips();
      this.logLine(
        `Prompt sent: session=${sessionID}, chars=${trimmed.length}, attachments=${chips.length}`
      );
      // The user message appears via server echo (session.inbox.enqueued).
      this.notifyWebviewsOf(sessionID);
      this.broadcastSessionLists();
    } catch (err) {
      this.logLine(
        `Send failed: ${err instanceof Error ? err.message : String(err)}, ` +
          `cause=${describeCause(err)}`
      );
      this.notifyError(err);
    }
  }

  /**
   * Runs a slash command in the target webview's session (status guards
   * and session creation as in `send`). The composer chips are consumed –
   * the command body itself takes no attachments.
   */
  async runCommand(name: string, text: string | undefined, target?: WebviewLike): Promise<void> {
    const args = (text ?? "").trim();
    if (this.status === "auth-error") {
      this.logLine("Command rejected: status=auth-error");
      this.notify(t(this.locale, "notifyAuth"), "error");
      return;
    }
    if (this.status === "unreachable" || this.status === "disconnected") {
      this.logLine(`Command rejected: status=${this.status}`);
      this.notify(t(this.locale, "notifyNoConnection"), "error");
      return;
    }
    const s = this.sessions;
    if (!s || !this.cfg) {
      this.logLine(
        `Command aborted: ${!s ? "no SessionService" : "no configuration"} ` +
          `(status=${this.status})`
      );
      return;
    }
    let sessionID = this.sessionOf(target);
    try {
      if (!sessionID) {
        const previousGlobal = this.activeSessionID;
        const ws = this.getWorkspace?.() ?? null;
        // The location is required: without the session's location the
        // command endpoint returns 404.
        const info = await s.createSession(
          this.effectiveModelRef() ?? undefined,
          ws ? { directory: ws.path } : undefined,
          // Empty chat with an agent choice (plan or other): create the session on it.
          this.pendingAgentFor(target)
        );
        sessionID = info.id;
        this.logLine(`Session created: ${sessionID}`);
        // Clean up BEFORE binding: setWebviewSession clears the remembered
        // empty-chat choices.
        this.applyPendingCreation(sessionID, target);
        if (target !== undefined) {
          this.setWebviewSession(target, sessionID);
        } else {
          this.rebindGlobalFollowers(previousGlobal, sessionID);
        }
        // Panel: the empty tab becomes the new session's tab.
        if (target === this.panelWebview) this.promotePanelTab(sessionID);
        this.sessionStates.set(sessionID, createChatSessionState(sessionID));
      }
      this.setActive(sessionID);
      // Consume composer chips (the command body takes no attachments).
      this.attachments.set(sessionID, []);
      this.broadcast({ type: "attachments", sessionID, attachments: [] });
      // Auto chips reappear afterwards, as with `send`.
      this.refreshAutoChips();
      await s.runCommand(sessionID, name, args);
      this.logLine(`Command sent: session=${sessionID}, name=${name}, args=${args.length}`);
      // The new turn appears via server events (SSE) as usual.
      this.notifyWebviewsOf(sessionID);
      this.broadcastSessionLists();
    } catch (err) {
      this.logLine(
        `Command failed: ${err instanceof Error ? err.message : String(err)}, ` +
          `cause=${describeCause(err)}`
      );
      this.notifyError(err);
    }
  }

  /** Adds optional workspace context (name + path) to the input. */
  private collectSendAttachments(chips: AttachmentRef[]): AttachmentRef[] {
    const out = [...chips];
    if (this.cfg?.includeWorkspace) {
      const ws = this.getWorkspace?.() ?? null;
      if (ws) out.push({ id: "workspace:0", kind: "workspace", label: ws.name, uri: ws.path });
    }
    return out;
  }

  async stop(target?: WebviewLike): Promise<void> {
    const id = this.sessionOf(target);
    const s = this.sessions;
    if (!id || !s) return;
    if (target !== undefined) this.setActive(id);
    this.suggestionSkipped.add(id);
    try {
      await s.interrupt(id);
    } catch (err) {
      this.notifyError(err);
    }
  }

  /**
   * Compacts the session (server-side summary, 204). Only while the session
   * is idle – otherwise compaction would collide with the running turn. The
   * server rewrites history asynchronously; we reload it right after the
   * call and send fresh chatState to all affected webviews.
   */
  async compact(target?: WebviewLike): Promise<void> {
    const id = this.sessionOf(target);
    const s = this.sessions;
    if (!id || !s) return;
    if (this.sessionStates.get(id)?.busy) {
      this.notify(t(this.locale, "notifyCompactBusy"), "error");
      return;
    }
    if (target !== undefined) this.setActive(id);
    try {
      await s.compact(id);
    } catch (err) {
      this.notifyError(err);
      return;
    }
    this.notify(t(this.locale, "notifyCompactStarted"), "info");
    try {
      await this.loadHistory(id);
    } catch (err) {
      this.notifyError(err);
    }
    this.notifyWebviewsOf(id);
  }

  /** Resends the last user prompt (with its attachments) as a new prompt. */
  async retry(target?: WebviewLike): Promise<void> {
    const id = this.sessionOf(target);
    if (target !== undefined && id) this.setActive(id);
    const last = this.lastUserMessageOf(id);
    if (!last || last.text.trim().length === 0) {
      this.notify(t(this.locale, "notifyRetryNoMessage"), "error");
      return;
    }
    await this.send(last.text, last.attachments, target);
  }

  async editResend(text: string, target?: WebviewLike): Promise<void> {
    const id = this.sessionOf(target);
    if (target !== undefined && id) this.setActive(id);
    const last = this.lastUserMessageOf(id);
    await this.send(text, last?.attachments ?? [], target);
  }

  private lastUserMessageOf(
    sessionID: string | null
  ): { text: string; attachments: AttachmentRef[] } | null {
    const st = sessionID ? this.sessionStates.get(sessionID) : undefined;
    if (!st) return null;
    for (let i = st.messageOrder.length - 1; i >= 0; i--) {
      const id = st.messageOrder[i];
      if (id === undefined) continue;
      const m = st.messages.get(id);
      if (m && m.role === "user") {
        return { text: m.text ?? "", attachments: m.attachments ?? [] };
      }
    }
    return null;
  }

  /** Last assistant reply text (text parts), for the copy/insert commands. */
  getLastAssistantText(): string | null {
    const st = this.activeSessionID ? this.sessionStates.get(this.activeSessionID) : undefined;
    if (!st) return null;
    for (let i = st.messageOrder.length - 1; i >= 0; i--) {
      const id = st.messageOrder[i];
      if (id === undefined) continue;
      const m = st.messages.get(id);
      if (m && m.role === "assistant") {
        const text = (m.parts ?? [])
          .filter((p) => p.kind === "text" && (p.text ?? "").length > 0)
          .map((p) => p.text)
          .join("\n\n");
        if (text.length > 0) return text;
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Models
  // -------------------------------------------------------------------------

  private effectiveModelRef(): ModelRef | null {
    if (this.selectedModel) return this.selectedModel;
    const def = this.cfg?.defaultModel ?? "";
    return parseModelRef(def) ?? null;
  }

  private async refreshModels(): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    const ws = this.getWorkspace?.() ?? null;
    const location = ws ? { directory: ws.path } : undefined;
    let models: ModelChoice[];
    try {
      models = location ? await s.listModels(location) : await s.listModels();
    } catch (err) {
      if (!location) {
        this.logLine(`Model list failed: ${describeCause(err)}`);
        return;
      }
      try {
        models = await s.listModels();
      } catch (err2) {
        this.logLine(`Model list failed (with and without location): ${describeCause(err2)}`);
        return;
      }
    }
    this.models = models;
    this.broadcast({ type: "modelChanged", model: this.effectiveModelRef(), models });
    // No models at all = no provider logged in → hint with action.
    if (models.length === 0) this.setSetupIssue({ kind: "no-models" });
    else if (this.setupIssue?.kind === "no-models") this.setSetupIssue(null);
  }

  // -------------------------------------------------------------------------
  // Drafts and prompt history (workspaceState, survive reload/restart)
  // -------------------------------------------------------------------------

  private drafts(): Record<string, { t: string; at: number }> {
    const raw = this.state.get<unknown>(DRAFTS_KEY);
    if (typeof raw !== "object" || raw === null) return {};
    const out: Record<string, { t: string; at: number }> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const r = v as { t?: unknown; at?: unknown };
      if (typeof r?.t === "string" && r.t !== "") {
        out[k] = { t: r.t, at: typeof r.at === "number" ? r.at : 0 };
      }
    }
    return out;
  }

  /** Draft of a chat ("" = new chat); undefined = none. */
  draftOf(sessionID: string): string | undefined {
    return this.drafts()[sessionID]?.t;
  }

  /** Saves a chat's draft (deletes it on empty text). */
  saveDraft(sessionID: string, text: string): void {
    const all = this.drafts();
    if (text.trim() === "") {
      if (!(sessionID in all)) return;
      delete all[sessionID];
    } else {
      if (all[sessionID]?.t === text) return;
      all[sessionID] = { t: text, at: Date.now() };
      const keys = Object.keys(all);
      if (keys.length > MAX_DRAFTS) {
        keys
          .sort((a, b) => all[a]!.at - all[b]!.at)
          .slice(0, keys.length - MAX_DRAFTS)
          .forEach((k) => delete all[k]);
      }
    }
    void this.state.update(DRAFTS_KEY, all);
  }

  promptHistory(): string[] {
    const raw = this.state.get<unknown>(PROMPT_HISTORY_KEY);
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  }

  /** Records a sent prompt at the front of the history (no duplicates). */
  private recordPrompt(text: string): void {
    const trimmed = text.trim();
    if (trimmed === "") return;
    const items = [text, ...this.promptHistory().filter((x) => x !== text)].slice(
      0,
      MAX_PROMPT_HISTORY
    );
    void this.state.update(PROMPT_HISTORY_KEY, items);
    this.broadcast({ type: "promptHistory", items });
  }

  /** Opens the background jobs list (default: sidebar). */
  openJobs(target?: WebviewLike): void {
    const wv = target ?? this.panelWebview;
    if (wv) this.postTo(wv, { type: "openJobs" });
  }

  /** Opens search in the given webview (default: sidebar). */
  openSearch(target?: WebviewLike): void {
    const wv = target ?? this.panelWebview;
    if (wv) this.postTo(wv, { type: "openSearch" });
  }

  /** Opens the "new chat in worktree" form in the target webview (command). */
  openWorktreeModal(target?: WebviewLike): void {
    const wv = target ?? this.panelWebview;
    if (wv) this.postTo(wv, { type: "openWorktreeModal" });
  }

  /** Reports the todo list state (`experimental.todo`) to all webviews. */
  setTodoEnabled(enabled: boolean): void {
    if (this.todoEnabled === enabled) return;
    this.todoEnabled = enabled;
    this.broadcast({ type: "features", todo: enabled });
  }

  /** Current setup state (null = OK). */
  getSetupIssue(): SetupIssue | null {
    return this.setupIssue;
  }

  setSetupIssue(issue: SetupIssue | null): void {
    if (JSON.stringify(issue) === JSON.stringify(this.setupIssue)) return;
    this.setupIssue = issue;
    this.broadcast({ type: "setupIssue", issue });
  }

  /**
   * Loads the server's slash commands (with workspace location, falling back
   * to none). Failures go to the diagnostic log; the menu then keeps the
   * previous (possibly empty) list.
   */
  private async refreshCommands(): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    const ws = this.getWorkspace?.() ?? null;
    const location = ws ? { directory: ws.path } : undefined;
    let commands: CommandItem[];
    try {
      commands = location ? await s.listCommands(location) : await s.listCommands();
    } catch (err) {
      if (!location) {
        this.logLine(`Command list failed: ${describeCause(err)}`);
        return;
      }
      try {
        commands = await s.listCommands();
      } catch (err2) {
        this.logLine(`Command list failed (with and without location): ${describeCause(err2)}`);
        return;
      }
    }
    this.commands = commands;
    this.broadcast({ type: "commands", commands });
  }

  // -------------------------------------------------------------------------
  // Skills / MCP (catalog management)
  // -------------------------------------------------------------------------

  /** Location of the first workspace folder (project skills/MCP), else undefined. */
  catalogLocation(): { directory: string } | undefined {
    const ws = this.getWorkspace?.() ?? null;
    return ws ? { directory: ws.path } : undefined;
  }

  getSkills(): SkillItem[] {
    return this.skills;
  }

  /**
   * Reloads the server's skills (with workspace location). Errors go to the
   * diagnostic log; the previous list is kept.
   */
  async refreshSkills(): Promise<SkillItem[]> {
    const s = this.sessions;
    if (!s) return this.skills;
    try {
      this.skills = await s.listSkills(this.catalogLocation());
    } catch (err) {
      this.logLine(`Skill list failed: ${describeCause(err)}`);
      return this.skills;
    }
    this.broadcast({ type: "skills", skills: this.skills });
    return this.skills;
  }

  /** Saved permissions of the open project (throws ChatServerError). */
  async listSavedPermissions(): Promise<SavedPermissionView[]> {
    const s = this.sessions;
    if (!s) return [];
    return toSavedPermissions(await s.listSavedPermissions(this.catalogLocation()));
  }

  // ---- Scheduled prompts (automations) ---------------------------------------

  /** Opens the scheduled-prompts modal in the target webview (command). */
  openAutomations(target?: WebviewLike): void {
    const wv = target ?? this.panelWebview;
    if (wv) this.postTo(wv, { type: "openAutomations" });
  }

  /** Debounced list refresh after the agent's automation tools ran. */
  private scheduleAutomationRefresh(): void {
    if (this.automationRefreshTimer) clearTimeout(this.automationRefreshTimer);
    this.automationRefreshTimer = setTimeout(() => {
      this.automationRefreshTimer = null;
      if (!this.disposed) void this.postAutomations();
    }, 300);
    if (typeof this.automationRefreshTimer.unref === "function") {
      this.automationRefreshTimer.unref();
    }
  }

  /** Subagents a scheduled prompt can start (cached for a few minutes). */
  private async automationAgents(): Promise<string[]> {
    const s = this.sessions;
    if (!s) return [];
    const now = Date.now();
    if (this.automationAgentCache && now - this.automationAgentCache.at < 5 * 60_000) {
      return this.automationAgentCache.names;
    }
    const ws = this.getWorkspace?.()?.path;
    try {
      const views = await s.listAgentViews(ws ? { directory: ws } : undefined);
      const names = views.filter((a) => a.mode !== "primary").map((a) => a.name);
      this.automationAgentCache = { at: now, names };
      return names;
    } catch {
      return this.automationAgentCache?.names ?? [];
    }
  }

  /**
   * Sends the project's scheduled prompts to one webview (or to all). The
   * server's `directory` filter does not filter, so the list is narrowed to
   * the workspace's project here; without a workspace everything is shown.
   */
  async postAutomations(target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    const send = (msg: ExtensionToWebview): void => {
      if (target) this.postTo(target, msg);
      else this.broadcast(msg);
    };
    if (!s) {
      send({
        type: "automations",
        items: [],
        agents: [],
        error: t(this.locale, "notifyNoConnection")
      });
      return;
    }
    try {
      const [all, agents, pid] = await Promise.all([
        s.listAutomations(),
        this.automationAgents(),
        this.workspaceProjectID().catch(() => undefined)
      ]);
      const open = this.boundSessionIDs();
      const titles = new Map(this.sessionList.map((x) => [x.id, x.localTitle ?? x.title]));
      const items = all
        .filter(
          (a) =>
            pid === undefined ||
            a.projectID === pid ||
            (a.sessionID !== undefined && open.has(a.sessionID))
        )
        .map((a) => {
          const title =
            a.sessionID !== undefined
              ? (titles.get(a.sessionID) ?? this.titles.titleOf(a.sessionID))
              : undefined;
          return title ? { ...a, sessionTitle: title } : a;
        });
      for (const a of newRuns(this.runWatch, items)) void this.notifyRun(a);
      const lifetime = this.serverLifetime?.();
      send({
        type: "automations",
        items,
        agents,
        ...(lifetime === "window" ? { serverLifetime: lifetime } : {})
      });
    } catch (err) {
      const e = classifyError(err, this.cfg?.baseUrl ?? "", this.locale);
      this.logLine(`Automations: list failed: ${describeCause(err)}`);
      send({ type: "automations", items: [], agents: [], error: e.message });
    }
  }

  /**
   * Schedules a prompt in the webview's chat. Every automation needs a
   * session (server rule), so an empty chat first gets one – named after
   * the schedule so it stays in the chat list before its first run.
   */
  async createAutomation(draft: AutomationDraft, target?: WebviewLike): Promise<void> {
    const reply = (ok: boolean, error?: string): void => {
      const msg: ExtensionToWebview = {
        type: "automationCreated",
        ok,
        ...(error ? { error } : {})
      };
      if (target) this.postTo(target, msg);
      else this.broadcast(msg);
    };
    const problem = draftProblem(draft);
    if (problem !== null) {
      reply(false, t(this.locale, "automationInvalid"));
      return;
    }
    const s = this.sessions;
    if (!s) {
      reply(false, t(this.locale, "notifyNoConnection"));
      return;
    }
    try {
      let sessionID = this.sessionOf(target);
      if (!sessionID) {
        const ws = this.getWorkspace?.() ?? null;
        const previousGlobal = this.activeSessionID;
        const info = await s.createSession(
          this.effectiveModelRef() ?? undefined,
          ws ? { directory: ws.path } : undefined,
          this.pendingAgentFor(target)
        );
        sessionID = info.id;
        this.logLine(`Session created for a scheduled prompt: ${sessionID}`);
        this.applyPendingCreation(sessionID, target);
        if (target !== undefined) this.setWebviewSession(target, sessionID);
        else this.rebindGlobalFollowers(previousGlobal, sessionID);
        if (target === this.panelWebview) this.promotePanelTab(sessionID);
        this.sessionStates.set(sessionID, createChatSessionState(sessionID));
        this.setActive(sessionID);
        await this.titles.set(sessionID, draft.name.trim());
        this.notifyWebviewsOf(sessionID);
      }
      const created = await s.createAutomation(sessionID, draft);
      this.logLine(`Automation created: ${created.id} (${created.trigger.type}) in ${sessionID}`);
      reply(true);
    } catch (err) {
      const e = classifyError(err, this.cfg?.baseUrl ?? "", this.locale);
      this.logLine(`Automation create failed: ${describeCause(err)}`);
      reply(false, e.message);
      return;
    }
    await this.refreshSessions();
    await this.postAutomations();
  }

  /** Pause, resume, delete or run now; every webview gets the fresh list. */
  async automationAction(
    id: string,
    op: "pause" | "resume" | "delete" | "run",
    target?: WebviewLike
  ): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    if (op === "run") {
      await this.runAutomationNow(id, target);
      return;
    }
    try {
      await s.automationAction(id, op);
      this.logLine(`Automation ${op}: ${id}`);
    } catch (err) {
      this.notifyError(err);
    }
    await this.postAutomations();
  }

  /**
   * "Run now": the server has no route for it, so the extension does what a
   * run does – a prompt goes to the automation's chat with `delivery:
   * "steer"` and `metadata.automation` (badge in the chat; a subagent is
   * addressed as `agents`), a shell command runs in the chat's folder
   * (`/shell`, output in the chat). Not counted as a server run. The
   * requesting webview then shows that chat.
   */
  private async runAutomationNow(id: string, target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    try {
      const a = (await s.listAutomations()).find((x) => x.id === id);
      if (!a) throw new ChatServerError("unknown", t(this.locale, "autoNotFound"));
      const sessionID = a.sessionID;
      if (!sessionID) throw new ChatServerError("unknown", t(this.locale, "autoRunNoChat"));
      const act = a.action;
      if (act.type === "prompt") {
        const input: WirePromptInput = {
          text: act.prompt,
          delivery: "steer",
          metadata: { automation: { id: a.id, name: a.name, manual: true } },
          ...(act.subagent ? { agents: [{ name: act.subagent }] } : {})
        };
        await s.sendPrompt(sessionID, input);
      } else if (act.type === "shell") {
        await s.runShell(sessionID, act.command);
      } else {
        throw new ChatServerError("unknown", t(this.locale, "autoRunUnsupported"));
      }
      this.logLine(`Automation run now: ${id} (${act.type}) in ${sessionID}`);
      if (target && this.sessionOf(target) !== sessionID) await this.openSession(sessionID, target);
    } catch (err) {
      this.logLine(`Automation run now failed: ${describeCause(err)}`);
      this.notifyError(err);
    }
  }

  /**
   * Edit = replace (the server cannot change an automation): the new one is
   * created in the old one's chat, paused when the old one was, then the
   * old one is deleted. Answer: `automationCreated`.
   */
  async updateAutomation(id: string, draft: AutomationDraft, target?: WebviewLike): Promise<void> {
    const reply = (ok: boolean, error?: string): void => {
      const msg: ExtensionToWebview = {
        type: "automationCreated",
        ok,
        ...(error ? { error } : {})
      };
      if (target) this.postTo(target, msg);
      else this.broadcast(msg);
    };
    if (draftProblem(draft) !== null) {
      reply(false, t(this.locale, "automationInvalid"));
      return;
    }
    const s = this.sessions;
    if (!s) {
      reply(false, t(this.locale, "notifyNoConnection"));
      return;
    }
    try {
      const old = (await s.listAutomations()).find((x) => x.id === id);
      if (!old?.sessionID) {
        reply(false, t(this.locale, "autoNotFound"));
        return;
      }
      const created = await s.createAutomation(old.sessionID, draft);
      if (old.status === "paused") {
        await s.automationAction(created.id, "pause").catch((err: unknown) => {
          this.logLine(`Automation pause after edit failed: ${describeCause(err)}`);
        });
      }
      try {
        await s.automationAction(old.id, "delete");
      } catch (err) {
        // The new one exists; the old one stays visible in the list.
        this.notifyError(err);
      }
      this.logLine(`Automation edited: ${old.id} → ${created.id}`);
      reply(true);
    } catch (err) {
      const e = classifyError(err, this.cfg?.baseUrl ?? "", this.locale);
      this.logLine(`Automation edit failed: ${describeCause(err)}`);
      reply(false, e.message);
      return;
    }
    await this.postAutomations();
  }

  /**
   * A scheduled run happened (seen by the poll). Quiet for a prompt whose
   * chat is open here (it shows up there); failures and shell commands
   * (output only in the list) always notify. Setting
   * `opencodeChat.scheduleNotifications`.
   */
  private async notifyRun(a: AutomationView): Promise<void> {
    if (this.cfg?.scheduleNotifications === false) return;
    const L = this.locale;
    const failed = a.lastOutcome === "failed";
    const act = a.action;
    const inChat = act.type === "prompt";
    if (!failed && inChat && a.sessionID && this.boundSessionIDs().has(a.sessionID)) return;
    const late = a.lastOutcome === "late" ? " " + t(L, "autoRunLateSuffix") : "";
    const text = failed
      ? t(L, "autoRunFailedNote", { name: a.name })
      : t(L, inChat ? "autoRunPromptNote" : "autoRunShellNote", { name: a.name }) + late;
    const kind = failed ? "error" : "info";
    const openChat = inChat && a.sessionID !== undefined;
    const label = t(L, openChat ? "autoOpenChat" : "autoRunShowOutput");
    if (!this.actions.notifyAction) {
      this.notify(text, kind);
      return;
    }
    const pressed = await this.actions.notifyAction(text, kind, label);
    if (!pressed || this.disposed) return;
    const wv = this.panelWebview ?? [...this.webviews][0];
    if (openChat && a.sessionID) {
      if (this.actions.openEditorPanel) this.actions.openEditorPanel(a.sessionID);
      else if (wv) await this.openSession(a.sessionID, wv);
    } else if (wv) {
      this.postTo(wv, { type: "openAutomations" });
    }
  }

  // ---- Git worktrees ---------------------------------------------------------

  /** Project ID of the workspace (cached per folder). */
  private async workspaceProjectID(): Promise<string | undefined> {
    const s = this.sessions;
    const ws = this.getWorkspace?.()?.path;
    if (!s || !ws) return undefined;
    if (this.projectCache?.dir === ws) return this.projectCache.id;
    const id = await s.projectIDOf({ directory: ws });
    if (id) this.projectCache = { dir: ws, id };
    return id;
  }

  /**
   * Reloads the project's worktrees (without the main checkout) and returns
   * their directories; on errors the known ones.
   */
  private async refreshWorktrees(): Promise<string[]> {
    const s = this.sessions;
    const ws = this.getWorkspace?.()?.path;
    if (!s || !ws) return [];
    try {
      const pid = await this.workspaceProjectID();
      if (!pid) return [];
      const dirs = (await s.listWorktrees(pid)).filter((d) => !samePath(d, ws));
      this.worktreeDirs = new Map(dirs.map((d) => [d, baseName(d)]));
    } catch {
      // Older server without worktrees: keep what is known.
    }
    return [...this.worktreeDirs.keys()];
  }

  /** Name of the worktree a directory belongs to (undefined = none). */
  private worktreeName(dir: string | undefined): string | undefined {
    if (!dir) return undefined;
    const known = this.worktreeDirs.get(dir);
    if (known) return known;
    // Server default place (`…/opencode/worktree/<project>/<name>`), also
    // for worktrees of other projects in the "all" view.
    return /[\\/]opencode[\\/]worktree[\\/][^\\/]+[\\/][^\\/]+[\\/]?$/.test(dir)
      ? baseName(dir)
      : undefined;
  }

  private worktreeField(sessionID: string | null): { worktree?: WorktreeView } {
    if (!sessionID) return {};
    const dir = this.sessionList.find((x) => x.id === sessionID)?.location;
    const name = this.worktreeName(dir);
    return dir && name ? { worktree: { name, directory: dir } } : {};
  }

  /**
   * New chat in a fresh git worktree of the project: without an explicit
   * `branch` the chat gets one named like the worktree (created in the main
   * checkout from the current HEAD – the server only accepts existing
   * branches); with `branch` it starts on that one. The chat session is
   * created right in the worktree and opened in the webview.
   */
  async newWorktreeChat(
    name: string,
    branch: string | undefined,
    target?: WebviewLike
  ): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    const pid = await this.workspaceProjectID();
    if (!pid) {
      this.notify(t(this.locale, "worktreeNoProject"), "error");
      return;
    }
    let wtBranch = branch;
    if (!wtBranch) {
      const ws = this.getWorkspace?.()?.path;
      if (ws) {
        wtBranch = await this.ensureBranchFn(ws, name);
        if (!wtBranch) {
          this.logLine(`Worktree ${name}: branch not created (git failed) – starts detached`);
        }
      }
    }
    const directory = await s.createWorktree(pid, name, wtBranch);
    if (wtBranch) this.setGitBranch(directory, { current: wtBranch });
    this.worktreeDirs.set(directory, baseName(directory));
    this.logLine(`Worktree created: ${directory}`);
    const info = await s.createSession(
      this.effectiveModelRef() ?? undefined,
      { directory },
      this.pendingAgentFor(target)
    );
    this.applyPendingCreation(info.id, target);
    // Known before the list refresh, so chip and row show the worktree.
    this.sessionList = [
      {
        ...sessionToSummary(info),
        worktree: baseName(directory),
        ...(wtBranch ? { branch: wtBranch } : {})
      },
      ...this.sessionList.filter((x) => x.id !== info.id)
    ];
    await this.openSession(info.id, target);
    void this.refreshSessions();
  }

  /**
   * Removes a worktree folder. With uncommitted changes the server wants
   * `force` – the webview then asks again (`worktreeDirty`).
   */
  async removeWorktree(directory: string, force: boolean, target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    const pid = await this.workspaceProjectID();
    if (!pid) return;
    const result = await s.removeWorktree(pid, directory, force);
    if (result === "dirty") {
      if (target) this.postTo(target, { type: "worktreeDirty", directory });
      return;
    }
    this.worktreeDirs.delete(directory);
    this.logLine(`Worktree removed: ${directory}`);
    this.notify(t(this.locale, "worktreeRemoved", { name: baseName(directory) }), "info");
    void this.refreshSessions();
  }

  // ---- Git branch ------------------------------------------------------------

  /** Folder a chat works in: its location, an empty chat the workspace. */
  private chatDirectory(sessionID: string | null): string | undefined {
    return sessionID ? this.sessionDirectory(sessionID) : this.getWorkspace?.()?.path;
  }

  /**
   * Known branch of the chat's folder. Unknown → looked up in the background
   * (at most every 30 s per folder; the answer arrives as `gitBranch`).
   */
  private branchField(sessionID: string | null): { branch?: GitBranchView } {
    const dir = this.chatDirectory(sessionID);
    if (!dir) return {};
    const known = this.gitBranches.get(dir);
    if (known) return known.current ? { branch: known } : {};
    // Not connected yet: ask after connecting (the next chatState).
    if (!this.sessions) return {};
    const last = this.gitBranchTried.get(dir);
    if (last === undefined || Date.now() - last > 30_000) {
      this.gitBranchTried.set(dir, Date.now());
      void this.loadGitBranch(dir);
    }
    return {};
  }

  private async loadGitBranch(dir: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    try {
      const info = await s.gitBranch({ directory: dir });
      // `{}` = no git, detached or the server is still loading the folder;
      // then the event fills it in (stays unknown otherwise).
      if (info.current) this.setGitBranch(dir, info);
    } catch {
      // Older server without /api/vcs: no branch display.
    }
  }

  /**
   * Stores a folder's branch, updates the worktree rows in the chat list
   * (they show the branch) and tells the webviews whose chat works there.
   */
  private setGitBranch(dir: string, info: GitBranchView): void {
    const prev = this.gitBranches.get(dir);
    if (prev && prev.current === info.current && prev.default === info.default) return;
    this.gitBranches.set(dir, info);
    // Worktree rows in the chat list show the branch too (live) – only
    // re-broadcast if a row actually changed (no list traffic otherwise).
    let rowChanged = false;
    this.sessionList = this.sessionList.map((x) => {
      if (!x.worktree || !x.location || !samePath(x.location, dir)) return x;
      rowChanged = true;
      return info.current ? { ...x, branch: info.current } : { ...x, branch: undefined };
    });
    if (rowChanged) this.broadcastSessionLists();
    for (const wv of this.webviews) {
      const own = this.chatDirectory(this.sessionOf(wv));
      if (own && samePath(own, dir)) {
        this.postTo(wv, { type: "gitBranch", ...(info.current ? { branch: info } : {}) });
      }
    }
  }

  /** Branch names of the project (worktree form); empty without git or on errors. */
  async listBranches(): Promise<string[]> {
    const s = this.sessions;
    const ws = this.getWorkspace?.()?.path;
    if (!s || !ws) return [];
    try {
      return await s.listBranches({ directory: ws });
    } catch {
      return [];
    }
  }

  // ---- Chat rules (instruction entries of the webview's chat) --------------

  /** Rules of the webview's chat; undefined without a chat. */
  async listChatRules(target?: WebviewLike): Promise<ChatRuleView[] | undefined> {
    const s = this.sessions;
    const id = this.sessionOf(target);
    if (!s || !id) return undefined;
    return toChatRules(await s.listRules(id));
  }

  async putChatRule(key: string, text: string, json: boolean, target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    const id = this.sessionOf(target);
    if (!s || !id) return;
    await s.putRule(id, key, ruleValue(text, json));
    this.logLine(`Chat rule saved: ${id} ${key}`);
  }

  async deleteChatRule(key: string, target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    const id = this.sessionOf(target);
    if (!s || !id) return;
    await s.deleteRule(id, key);
    this.logLine(`Chat rule removed: ${id} ${key}`);
  }

  // ---- Providers / sign-in -------------------------------------------------

  /** Model providers with sign-in methods; usable ones first. */
  async listProviders(): Promise<ProviderView[]> {
    const s = this.sessions;
    if (!s) return [];
    const withModels = new Set(this.models.map((m) => m.ref.providerID));
    const [integrations, active] = await Promise.all([
      s.listIntegrations(this.catalogLocation()),
      // Only id → active is kept (the body holds the secrets).
      s
        .listCredentials()
        .then(activeCredentials)
        .catch(() => new Map<string, boolean>())
    ]);
    return toProviderViews(integrations, withModels, active);
  }

  /** Switches the provider to another stored sign-in; models reload. */
  async activateProviderCredential(credentialID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    await s.activateCredential(credentialID);
    this.logLine(`Provider sign-in switched: ${credentialID}`);
    this.scheduleCatalogRefresh("models");
  }

  /** Plan limits of an OpenCode account; undefined without any (own keys). */
  async getPlanLimits(): Promise<PlanLimitsView | undefined> {
    const s = this.sessions;
    if (!s) return undefined;
    return toPlanLimits(await s.getUsageLimits(this.catalogLocation()));
  }

  /** Stores an API key; the model list reloads (new provider → new models). */
  async connectProviderKey(providerID: string, key: string, label?: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    await s.connectKey(providerID, key, label, this.catalogLocation());
    this.logLine(`Provider signed in (API key): ${providerID}`);
    this.scheduleCatalogRefresh("models");
  }

  /** Starts an OAuth sign-in; undefined without connection or on a broken answer. */
  async startProviderOAuth(
    providerID: string,
    methodID: string
  ): Promise<ProviderAuthView | undefined> {
    const s = this.sessions;
    if (!s) return undefined;
    return toOAuthAttempt(
      await s.startOAuth(providerID, methodID, this.catalogLocation()),
      providerID
    );
  }

  async providerOAuthStatus(
    providerID: string,
    attemptID: string
  ): Promise<ReturnType<typeof toAttemptStatus>> {
    const s = this.sessions;
    if (!s) return { status: "failed" };
    const st = toAttemptStatus(await s.oauthStatus(providerID, attemptID, this.catalogLocation()));
    if (st.status === "complete") {
      this.logLine(`Provider signed in (OAuth): ${providerID}`);
      this.scheduleCatalogRefresh("models");
    }
    return st;
  }

  async completeProviderOAuth(providerID: string, attemptID: string, code: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    await s.completeOAuth(providerID, attemptID, code, this.catalogLocation());
    this.logLine(`Provider signed in (OAuth code): ${providerID}`);
    this.scheduleCatalogRefresh("models");
  }

  async cancelProviderOAuth(providerID: string, attemptID: string): Promise<void> {
    await this.sessions?.cancelOAuth(providerID, attemptID, this.catalogLocation());
  }

  /** Removes a stored sign-in; the model list reloads. */
  async disconnectProvider(credentialID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    await s.deleteCredential(credentialID);
    this.logLine(`Provider sign-in removed: ${credentialID}`);
    this.scheduleCatalogRefresh("models");
  }

  /** Removes a saved permission – the server asks again next time. */
  async deleteSavedPermission(id: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    await s.deleteSavedPermission(id);
    this.logLine(`Saved permission removed: ${id}`);
  }

  /** Usage statistics of all projects for a range (undefined without connection). */
  async getStats(range: StatsRange): Promise<StatsView | undefined> {
    const s = this.sessions;
    if (!s) return undefined;
    let timezone: string | undefined;
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      timezone = undefined;
    }
    return toStatsView(await s.getStats(statsFrom(range), timezone), range);
  }

  /**
   * Exports a chat: complete transcript as JSON plus a readable Markdown
   * version; the extension asks where to save it.
   */
  async exportSession(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s || !this.actions.saveExport) return;
    const raw = await s.exportSession(sessionID);
    const exported = toExportedSession(raw);
    if (!exported) throw new ChatServerError("unknown", t(this.locale, "errUnknownServer"));
    const data = (raw as { data: unknown }).data;
    const file = await this.actions.saveExport({
      title: exported.title,
      markdown: sessionToMarkdown(sessionID, exported, this.locale),
      json: JSON.stringify(data, null, 2) + "\n"
    });
    if (file) {
      this.logLine(`Session exported: ${sessionID} → ${file}`);
      this.notify(t(this.locale, "exportSaved", { file }), "info");
    }
  }

  /** MCP server status (throws ChatServerError; empty list without connection). */
  async listMcp(): Promise<McpServerItem[]> {
    const s = this.sessions;
    if (!s) return [];
    return s.listMcp(this.catalogLocation());
  }

  /** Connects/disconnects an MCP server at runtime (throws ChatServerError). */
  async setMcpConnected(name: string, connected: boolean): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    await s.setMcpConnected(name, connected, this.catalogLocation());
    this.logLine(`MCP ${name}: ${connected ? "connect" : "disconnect"}`);
  }

  /**
   * Attaches a skill as a composer chip; it goes to the server with the
   * next message as `skills: [{ id }]`.
   */
  attachSkill(skillID: string, target?: WebviewLike): void {
    const skill = this.skills.find((x) => x.id === skillID);
    this.addChips(
      [{ id: `skill:${skillID}`, kind: "skill", label: skill?.name ?? skillID, skillID }],
      target ?? this.panelWebview ?? undefined
    );
  }

  // -------------------------------------------------------------------------
  // Rewind (revert)
  // -------------------------------------------------------------------------

  /** Sends the revert state to all of the session's webviews (incl. dimming). */
  private postRevert(sessionID: string): void {
    const revert = toRevertView(this.reverts.get(sessionID)) ?? null;
    for (const wv of this.webviews) {
      if (this.sessionOf(wv) === sessionID)
        this.postTo(wv, { type: "revertChanged", sessionID, revert });
    }
  }

  /**
   * Rewinds to before `messageID` (a user message): files revert immediately,
   * the message goes into the input for editing. Confirmed by rewindConfirm
   * or the next message.
   */
  async rewind(messageID: string, target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    const id = this.sessionOf(target);
    if (!s || !id) return;
    // An already staged point is replaced – the server allows exactly one.
    const raw = await s.revertStageRaw(id, messageID);
    if (raw !== undefined) this.reverts.set(id, raw);
    this.postRevert(id);
    const text = this.sessionStates.get(id)?.messages.get(messageID)?.text;
    if (text) this.setComposerText(text, target);
    this.logLine(`Rewound: ${id} before ${messageID}`);
  }

  /** Undoes a staged rewind: files back as before. */
  async rewindUndo(target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    const id = this.sessionOf(target);
    if (!s || !id || !this.reverts.has(id)) return;
    await s.revertClear(id);
    this.reverts.delete(id);
    this.postRevert(id);
  }

  /** Confirms a rewind: permanently removes messages from that point. */
  async rewindConfirm(target?: WebviewLike): Promise<void> {
    const id = this.sessionOf(target);
    if (!id) return;
    await this.commitPendingRevert(id);
  }

  private async commitPendingRevert(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s || !this.reverts.has(sessionID)) return;
    await s.revertCommit(sessionID);
    this.reverts.delete(sessionID);
    await this.loadHistory(sessionID);
    this.notifyWebviewsOf(sessionID);
  }

  /** Shows the patch of a restored file (from the revert state). */
  openRevertFile(file: string, target?: WebviewLike): void {
    const id = this.sessionOf(target);
    const patch = id ? revertPatchOf(this.reverts.get(id), file) : undefined;
    if (patch) {
      this.safeRun(() =>
        this.actions.openPatch?.(file, patch, {
          kind: "revert",
          directory: id ? this.sessionDirectory(id) : undefined
        })
      );
    }
  }

  /**
   * Loads the chat's file changes (since the first message) and sends them
   * to exactly this webview.
   */
  async loadChanges(target: WebviewLike): Promise<void> {
    const id = this.sessionOf(target);
    const s = this.sessions;
    const send = (files: SessionFileDiff[], extra: { loading?: boolean; error?: string } = {}) =>
      this.postTo(target, {
        type: "sessionChanges",
        sessionID: id ?? "",
        files: files.map(({ file, status, additions, deletions }) => ({
          file,
          status,
          additions,
          deletions
        })),
        ...extra
      });
    if (!id || !s) {
      send([]);
      return;
    }
    send(this.changes.get(id) ?? [], { loading: true });
    try {
      const from = await s.firstMessageID(id);
      const diffs = from ? await s.sessionDiff(id, from) : [];
      this.changes.set(id, diffs);
      send(diffs);
    } catch (err) {
      this.logLine(`Loading changes failed: ${describeCause(err)}`);
      const e =
        err instanceof ChatServerError
          ? err
          : classifyError(err, this.cfg?.baseUrl ?? "", this.locale);
      send(this.changes.get(id) ?? [], { error: e.message });
    }
  }

  /** Opens a changed file in the diff editor (before ↔ now). */
  openChange(file: string, target: WebviewLike): void {
    const id = this.sessionOf(target);
    const diff = id ? this.changes.get(id)?.find((d) => d.file === file) : undefined;
    if (!id || !diff) return;
    this.safeRun(() =>
      this.actions.openPatch?.(file, diff.patch, {
        kind: "session",
        directory: this.sessionDirectory(id)
      })
    );
  }

  /** Working directory of a session (location, else the workspace). */
  private sessionDirectory(sessionID: string): string | undefined {
    const loc = this.sessionList.find((x) => x.id === sessionID)?.location;
    return loc || this.getWorkspace?.()?.path;
  }

  /**
   * Cancels a running subagent via the jobs API (job ID = child session; the
   * server then reports `cancelled`); on older servers without the jobs
   * route, by interrupting the child session.
   */
  async stopSubagent(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    this.userStopped.add(sessionID);
    try {
      await s.cancelJob(sessionID);
      this.logLine(`Subagent ${sessionID} cancelled (job)`);
      return;
    } catch (err) {
      this.logLine(`Job cancel not possible (${describeCause(err)}) – interrupt`);
    }
    try {
      await s.interrupt(sessionID);
      this.logLine(`Subagent ${sessionID} cancelled`);
    } catch (err) {
      this.notifyError(err);
    }
  }

  /**
   * Adopts and reports background jobs (event or jobs API); subagents also
   * set the card status. Finished jobs stay visible (bounded) so the list
   * shows what just completed.
   */
  private upsertJobs(jobs: JobView[]): void {
    if (jobs.length === 0) return;
    for (const job of jobs) {
      const byUser = job.status === "cancelled" && this.userStopped.has(job.id);
      this.jobs.set(job.id, { ...this.jobs.get(job.id), ...job, ...(byUser ? { byUser } : {}) });
      if (job.childSessionID) {
        this.childParent.set(job.childSessionID, job.sessionID);
        // New subagent: adopt the main chat's rules.
        if (job.status === "running") void this.applySessionRules(job.childSessionID);
      }
    }
    const finished = [...this.jobs.values()].filter((j) => j.status !== "running");
    for (const old of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_JOBS))) {
      this.jobs.delete(old.id);
    }
    this.setSubagentStatus(
      jobs.flatMap((j) =>
        j.kind === "subagent"
          ? [[j.childSessionID ?? j.id, j.status] as [string, SubagentJobStatus]]
          : []
      )
    );
    this.broadcast(this.jobsMessage());
  }

  private jobsMessage(): ExtensionToWebview {
    return { type: "jobs", jobs: [...this.jobs.values()] };
  }

  /** Reloads a session's running jobs incl. sub-sessions (after reload). */
  private async refreshJobs(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    let running: JobView[];
    try {
      running = await s.listJobs(sessionID);
    } catch {
      return; // older servers without jobs route
    }
    // What we knew as running but no longer runs is finished.
    const ids = new Set(running.map((j) => j.id));
    const stale = [...this.jobs.values()].filter(
      (j) => j.status === "running" && !ids.has(j.id) && j.sessionID === sessionID
    );
    for (const j of stale) this.jobs.delete(j.id);
    if (running.length > 0) this.upsertJobs(running);
    else if (stale.length > 0) this.broadcast(this.jobsMessage());
    // Reload pending requests of running subagents (events lost after reload).
    for (const job of running) {
      const child = job.kind === "subagent" ? job.childSessionID : undefined;
      if (!child) continue;
      const cards = await s.listPendingPermissions(child).catch(() => [] as PermissionCard[]);
      const known = this.sessionStates.get(child)?.pendingPermissions;
      for (const card of cards) {
        if (known?.has(card.id)) continue;
        this.applyEvent(child, {
          kind: "permissionAsked",
          sessionID: child,
          requestID: card.id,
          action: card.action,
          resources: card.resources
        });
      }
    }
  }

  /** Cancels a background job. */
  async cancelJob(id: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    this.userStopped.add(id);
    try {
      await s.cancelJob(id);
      this.logLine(`Job ${id} cancelled`);
    } catch (err) {
      this.notifyError(err);
    }
  }

  /**
   * "Continue": prompt to an interrupted session. For a child session
   * (subagent) the parent then automatically gets a new result and carries
   * on (live verified 2.4.3).
   */
  async continueSession(sessionID: string, target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    if (sessionID === this.sessionOf(target)) {
      await this.send(CONTINUE_PROMPT, [], target);
      return;
    }
    try {
      await s.sendPrompt(sessionID, { text: CONTINUE_PROMPT });
      this.setSubagentStatus([[sessionID, "running"]]);
      this.logLine(`Session ${sessionID} continued`);
    } catch (err) {
      this.notifyError(err);
    }
  }

  /** Adopts subagent status and reports changes to all webviews. */
  private setSubagentStatus(entries: Iterable<[string, SubagentJobStatus]>): void {
    let changed = false;
    let jobsChanged = false;
    for (const [id, status] of entries) {
      if (this.subagentStatus.get(id) === status) continue;
      this.subagentStatus.set(id, status);
      changed = true;
      // Update the job entry too (e.g. "running" again after "Continue",
      // "done" after the new result) – otherwise it still counts as interrupted.
      const job = this.jobs.get(id);
      if (job && job.status !== status) {
        if (status === "running") this.userStopped.delete(id);
        this.jobs.set(id, {
          ...job,
          status,
          byUser: status === "cancelled" && this.userStopped.has(id)
        });
        jobsChanged = true;
      }
    }
    if (changed) this.broadcast(this.subagentStatusMessage());
    if (jobsChanged) this.broadcast(this.jobsMessage());
  }

  private subagentStatusMessage(): ExtensionToWebview {
    return { type: "subagentStatus", statuses: Object.fromEntries(this.subagentStatus) };
  }

  /**
   * Subagent status of a session after loading history: without a result
   * message a card would stay "running" forever (e.g. after reload, abort
   * or error). Running = in the jobs list (which only holds running jobs);
   * otherwise the child session's `outcome` decides.
   */
  private async refreshSubagentStatus(sessionID: string): Promise<void> {
    const s = this.sessions;
    const st = this.sessionStates.get(sessionID);
    if (!s || !st) return;
    const messages = messagesOf(st);
    const finished = new Set(
      messages.flatMap((m) => (m.subagentResult ? [m.subagentResult.childID] : []))
    );
    const open = messages
      .flatMap((m) => m.parts ?? [])
      .flatMap((p) => (p.subagent?.sessionID ? [p.subagent.sessionID] : []))
      .filter((id) => !finished.has(id));
    if (open.length === 0) return;
    let running: Set<string>;
    try {
      running = new Set(await s.runningSubagents(sessionID));
    } catch {
      return; // older servers without jobs route: cards stay as they are
    }
    const updates: [string, SubagentJobStatus][] = [];
    for (const id of open) {
      if (running.has(id)) {
        updates.push([id, "running"]);
        continue;
      }
      const outcome = await s.sessionOutcome(id).catch(() => undefined);
      if (outcome === "succeeded") updates.push([id, "completed"]);
      else if (outcome === "interrupted") updates.push([id, "cancelled"]);
      else if (outcome === "failed") updates.push([id, "failed"]);
    }
    this.setSubagentStatus(updates);
  }

  /** Sends data to the webview's management modal (default: sidebar). */
  postCatalog(data: CatalogData, target?: WebviewLike): void {
    const wv = target ?? this.panelWebview;
    if (wv) this.postTo(wv, { type: "catalog", data });
  }

  /**
   * Opens the management modal in the sidebar (command palette). If the
   * sidebar isn't loaded yet, it opens after its "ready".
   */
  showCatalog(what: CatalogTab): void {
    if (this.panelWebview) {
      this.postTo(this.panelWebview, { type: "showCatalog", what });
      return;
    }
    this.pendingCatalog = what;
  }

  /**
   * Attaches an agent chip (address a subagent); it goes to the server with
   * the next message as `agents: [{ name }]`.
   */
  attachAgent(name: string, target?: WebviewLike): void {
    this.addChips(
      [{ id: `agent:${name}`, kind: "agent", label: "@" + name, agentName: name }],
      target ?? this.panelWebview ?? undefined
    );
  }

  /** Agent of the webview's session (or remembered in an empty chat). */
  currentAgentOf(target?: WebviewLike): string | undefined {
    return this.agentOf(this.sessionOf(target), target);
  }

  /** Sets the input text (e.g. a prepared skill prompt). */
  setComposerText(text: string, target?: WebviewLike): void {
    const wv = target ?? this.panelWebview;
    if (wv) this.postTo(wv, { type: "setInput", text });
  }

  async selectModel(ref: ModelRef | null, target?: WebviewLike): Promise<void> {
    this.selectedModel = ref;
    void this.state.update(SELECTED_MODEL_KEY, ref ?? undefined);
    const s = this.sessions;
    const id = this.sessionOf(target);
    if (target !== undefined && id) this.setActive(id);
    if (s && id) {
      try {
        await s.switchModel(id, ref);
      } catch (err) {
        this.notifyError(err);
      }
    }
    this.broadcast({ type: "modelChanged", model: this.effectiveModelRef(), models: this.models });
    this.broadcastChatStates();
  }

  // -------------------------------------------------------------------------
  // Attachments
  // -------------------------------------------------------------------------

  private chipKeyOf(target?: WebviewLike): string {
    return this.sessionOf(target) ?? "";
  }

  /** Adds attachments and sends the new list (also for empty chats). */
  private addChips(newOnes: AttachmentRef[], target?: WebviewLike): void {
    const key = this.chipKeyOf(target);
    const list = [...(this.attachments.get(key) ?? [])];
    for (const a of newOnes) {
      if (!list.some((x) => x.id === a.id)) list.push(a);
    }
    this.attachments.set(key, list);
    this.broadcast({ type: "attachments", sessionID: key, attachments: list });
  }

  private async addAttachments(kind: "active" | "selection", target?: WebviewLike): Promise<void> {
    const result =
      kind === "active"
        ? await this.actions.attachActiveFile()
        : await this.actions.attachSelection();
    if (!result || result.length === 0) return;
    this.addChips(result, target);
  }

  removeAttachment(id: string, target?: WebviewLike): void {
    const key = this.chipKeyOf(target);
    const list = this.attachments.get(key);
    if (!list) return;
    const removed = list.find((a) => a.id === id);
    const next = list.filter((a) => a.id !== id);
    if (next.length === list.length) return;
    // × on a file/selection chip: dismiss the source for this session so
    // auto-detection does not re-attach it right away. Stays removed until
    // the webview is shown again (onWebviewShown).
    if (removed) {
      const source = this.autoSourceOf(removed);
      if (source) {
        let set = this.dismissedAuto.get(key);
        if (!set) {
          set = new Set<string>();
          this.dismissedAuto.set(key, set);
        }
        set.add(source);
      }
    }
    this.attachments.set(key, next);
    this.broadcast({ type: "attachments", sessionID: key, attachments: next });
    this.refreshAutoChips();
  }

  attachSelection(): Promise<void> {
    return this.addAttachments("selection");
  }

  /**
   * Sets the editor context (active file + current selection), the source
   * of auto-attached composer chips. Refreshes the auto chips in all chip
   * lists (broadcast only on actual change).
   */
  setEditorContext(file: AttachmentRef | null, selection: AttachmentRef | null): void {
    this.editorContext = { file, selection };
    this.refreshAutoChips();
  }

  /**
   * Webview shown (again) (panel/tab opened): resets the session's dismissed
   * auto attachments and re-detects – the auto-attach decision starts over.
   * Also focuses the input.
   */
  onWebviewShown(target: WebviewLike): void {
    this.dismissedAuto.delete(this.chipKeyOf(target));
    this.refreshAutoChips();
    this.focusWebviewInput(target);
  }

  /**
   * Source key of an auto-detectable attachment (file, or selection per
   * file) or null (images, local files, workspace …).
   */
  private autoSourceOf(ref: AttachmentRef): string | null {
    if (ref.kind === "file" && ref.uri) return "file:" + ref.uri;
    if (ref.kind === "selection" && ref.uri) return "sel:" + ref.uri;
    return null;
  }

  /**
   * Keeps the auto chips (active file + selection) current in all chip
   * lists: add new candidates, remove stale ones, skip dismissed (×).
   * Manually attached chips stay untouched.
   */
  private refreshAutoChips(): void {
    const keys = new Set<string>([
      ...this.attachments.keys(),
      ...Array.from(this.webviewSessions.values()).filter((k): k is string => k !== null)
    ]);
    // Empty chats use chip key "", which otherwise only exists once chips
    // were attached – but that is exactly where auto chips should appear first.
    if (this.hasEmptyWebview()) keys.add("");
    for (const key of keys) {
      const current = this.attachments.get(key) ?? [];
      const auto = this.autoChipIds.get(key) ?? new Set<string>();
      const dismissed = this.dismissedAuto.get(key);
      // Filter out stale auto chips; the rest (manual chips) stays.
      const base = current.filter((a) => !auto.has(a.id));
      const next = [...base];
      const nextAuto = new Set<string>();
      for (const candidate of [this.editorContext.file, this.editorContext.selection]) {
        if (!candidate) continue;
        const source = this.autoSourceOf(candidate);
        if (source !== null && dismissed?.has(source)) continue;
        if (next.some((a) => a.id === candidate.id)) {
          // Same ID already present (possibly manual) – only mark as auto,
          // no duplicate.
          nextAuto.add(candidate.id);
          continue;
        }
        next.push(candidate);
        nextAuto.add(candidate.id);
      }
      const changed =
        next.length !== current.length || next.some((a, i) => current[i]?.id !== a.id);
      if (changed) {
        this.attachments.set(key, next);
        this.broadcast({ type: "attachments", sessionID: key, attachments: next });
      }
      if (nextAuto.size > 0) this.autoChipIds.set(key, nextAuto);
      else this.autoChipIds.delete(key);
    }
  }

  /** Attaches images (e.g. from the clipboard) as chips. */
  attachImages(images: FilePayload[], target?: WebviewLike): void {
    const refs: AttachmentRef[] = images.map((img) => ({
      id: `img:${++this.imageSeq}`,
      kind: "image",
      label: img.name,
      dataUrl: img.dataUrl
    }));
    this.addChips(refs, target);
  }

  /**
   * Attaches files chosen in the webview's system file dialog. The extension
   * host decides the representation: images inline (data URL), all other
   * files as a temp file on the host (the OpenCode server reads file:// URIs
   * from disk).
   */
  async attachLocalFiles(files: FilePayload[], target?: WebviewLike): Promise<void> {
    const result = await this.actions.saveLocalFiles(files);
    if (!result || result.length === 0) return;
    this.addChips(result, target);
  }

  // -------------------------------------------------------------------------
  // Permissions / questions
  // -------------------------------------------------------------------------

  async approvePermission(
    sessionID: string,
    requestID: string,
    reply: PermissionReply
  ): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    try {
      await s.replyPermission(sessionID, requestID, reply);
      // Resolve locally so the card disappears immediately even if the server
      // echo (permission.v2.replied) is missing or late.
      this.applyEvent(sessionID, { kind: "permissionReplied", sessionID, requestID, reply });
    } catch (err) {
      this.notifyError(err);
    }
  }

  /**
   * Sets the permission mode of the webview's session. Pending cards the new
   * mode auto-approves are approved immediately; the session's webviews get
   * the updated chatState (pill + cards).
   */
  setPermissionMode(mode: PermissionMode, target?: WebviewLike): void {
    // Empty chat: the choice applies to the next session; a work mode also
    // clears a remembered plan choice.
    if (target !== undefined && this.webviewSessions.get(target) === null) {
      const hadPlan = this.pendingPlanWebviews.delete(target);
      if (!hadPlan && this.pendingModes.get(target) === mode) return;
      this.pendingModes.set(target, mode);
      this.lastSetMode = mode;
      void this.state.update(LAST_MODE_KEY, mode);
      this.postTo(target, this.chatStateFor(null, target));
      this.logLine(`Permission mode chosen for the next session: ${mode}`);
      return;
    }
    const id = this.sessionOf(target);
    if (!id) return;
    // A work mode leaves the plan agent – even if the permission mode itself
    // does not change.
    if (this.agentOf(id) === "plan") this.exitPlan(id);
    const prev = this.modeFor(id);
    if (prev === mode) return;
    this.permissionModes.set(id, mode);
    this.lastSetMode = mode;
    void this.state.update(LAST_MODE_KEY, mode);
    this.logLine(`Permission mode for ${id}: ${prev} -> ${mode}`);
    void this.applySessionRules(id);
    // Running subagents follow their main chat's mode.
    for (const [child] of this.childParent) {
      if (child !== id && this.rootOf(child) === id) void this.applySessionRules(child);
    }
    const st = this.sessionStates.get(id);
    if (st) {
      const pending = [...st.pendingPermissions.values()].filter((c) => !c.autoApproved);
      if (pending.length > 0) this.markAutoApproved(id, pending);
    }
    this.notifyWebviewsOf(id);
  }

  /**
   * Switches the webview's session to the plan agent (server-side,
   * read-only – the agent plans without changing anything). The previous
   * agent is remembered so choosing a mode (Ask/Auto/Bypass) returns to it.
   * Without a session (empty chat) the choice is remembered and the next
   * created session starts on the plan agent.
   *
   * Optimistic: the UI updates immediately; the server echo
   * (session.next.agent.switched) is message-scoped and only arrives with
   * the next message – without the immediate update the pill would only
   * switch then.
   */
  enterPlan(target?: WebviewLike): void {
    const s = this.sessions;
    if (!s) return;
    if (target !== undefined && this.webviewSessions.get(target) === null) {
      if (this.pendingPlanWebviews.has(target)) return;
      this.pendingPlanWebviews.add(target);
      this.postTo(target, this.chatStateFor(null, target));
      this.logLine("Plan mode remembered (empty chat): applies to the next session");
      return;
    }
    const id = this.sessionOf(target);
    if (!id || this.agentOf(id) === "plan") return;
    const previous = this.agentOf(id) ?? "build";
    this.planReturnAgents.set(id, previous);
    this.setSessionAgent(id, "plan");
    void s.switchAgent(id, "plan").catch((err) => {
      this.planReturnAgents.delete(id);
      this.setSessionAgent(id, previous);
      this.logLine(`Entering plan mode failed (${id}): ${describeCause(err)}`);
      this.notifyError(err);
    });
  }

  /** Leaves plan mode: restores the previous agent. */
  private exitPlan(id: string): void {
    const s = this.sessions;
    const back = this.planReturnAgents.get(id) || "build";
    this.planReturnAgents.delete(id);
    if (!s) return;
    this.setSessionAgent(id, back);
    void s.switchAgent(id, back).catch((err) => {
      // Server is still on plan: restore UI and the remembered entry.
      this.planReturnAgents.set(id, back);
      this.setSessionAgent(id, "plan");
      this.logLine(`Leaving plan mode failed (${id} -> ${back}): ${describeCause(err)}`);
      this.notifyError(err);
    });
  }

  /**
   * Transfers the choices remembered in the empty chat (plan agent,
   * permission mode) to the just-created session and clears them. Only on
   * successful creation: if it fails, the state is kept for the retry.
   */
  private applyPendingCreation(sessionID: string, target?: WebviewLike): void {
    if (target === undefined) return;
    if (this.pendingPlanWebviews.delete(target)) {
      this.logLine(`Session ${sessionID} starts on the plan agent`);
    }
    const agent = this.pendingAgents.get(target);
    if (agent !== undefined) {
      this.pendingAgents.delete(target);
      this.logLine(`Session ${sessionID} starts on agent ${agent}`);
    }
    const mode = this.pendingModes.get(target);
    if (mode) {
      this.permissionModes.set(sessionID, mode);
      this.pendingModes.delete(target);
    }
  }

  /**
   * Sets the agent in the local session list and notifies bound webviews
   * immediately (optimistic update – see enterPlan).
   */
  private setSessionAgent(sessionID: string, agent: string): void {
    const entry = this.sessionList.find((x) => x.id === sessionID);
    if (entry && entry.agent === agent) return;
    if (entry) entry.agent = agent;
    this.notifyWebviewsOf(sessionID);
    this.broadcastSessionLists();
  }

  async answerQuestion(sessionID: string, requestID: string, answers: string[][]): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    try {
      // Server 2.3.2: cards from question forms (all questions keyed) are
      // answered via the form reply endpoint; otherwise legacy.
      const st = this.sessionStates.get(sessionID);
      const card = st ? st.pendingQuestions.get(requestID) : undefined;
      const isForm =
        card !== undefined &&
        card.questions.length > 0 &&
        card.questions.every((q) => typeof q.key === "string" && q.key.length > 0);
      if (isForm) {
        const answer: Record<string, string | string[]> = {};
        card.questions.forEach((q, i) => {
          const vals = answers[i] ?? [];
          // For single choice a custom text may replace the option – the
          // last array entry wins.
          answer[q.key as string] = q.multiple ? vals : (vals[vals.length - 1] ?? "");
        });
        await s.answerForm(sessionID, requestID, answer);
      } else {
        await s.answerQuestion(sessionID, requestID, answers);
      }
      this.applyEvent(sessionID, { kind: "questionResolved", sessionID, requestID });
    } catch (err) {
      this.notifyError(err);
    }
  }

  // -------------------------------------------------------------------------
  // Webview messages
  // -------------------------------------------------------------------------

  private async handleWebviewMessage(msg: WebviewToExtension, target: WebviewLike): Promise<void> {
    try {
      await this.dispatchWebviewMessage(msg, target);
    } catch (err) {
      this.notifyError(err);
    }
  }

  private async dispatchWebviewMessage(
    msg: WebviewToExtension,
    target: WebviewLike
  ): Promise<void> {
    switch (msg.type) {
      case "ready":
        this.logLine(`Webview ready (current status: ${this.status})`);
        // Reloaded webview: a previously open search is gone.
        this.setSearchOpenFor(target, false);
        this.sendSnapshot(target);
        if (this.pendingCatalog && target === this.panelWebview) {
          this.postTo(target, { type: "showCatalog", what: this.pendingCatalog });
          this.pendingCatalog = null;
        }
        return;
      case "webviewError":
        this.logLine(`Webview error: ${msg.message}`);
        return;
      case "newWorktreeChat":
        try {
          await this.newWorktreeChat(msg.name, msg.branch, target);
        } catch (err) {
          this.notifyError(err);
        }
        return;
      case "removeWorktree":
        try {
          await this.removeWorktree(msg.directory, msg.force === true, target);
        } catch (err) {
          this.notifyError(err);
        }
        return;
      case "openWorktree":
        await this.actions.openFolder?.(msg.directory);
        return;
      case "listBranches":
        if (target) this.postTo(target, { type: "branches", branches: await this.listBranches() });
        return;
      case "listAutomations":
        await this.postAutomations(target);
        return;
      case "createAutomation":
        await this.createAutomation(msg.draft, target);
        return;
      case "automationAction":
        await this.automationAction(msg.id, msg.op, target);
        break;
      case "updateAutomation":
        await this.updateAutomation(msg.id, msg.draft, target);
        return;
      case "newSession":
        // Panel: "+" creates a new empty tab, otherwise a new global session.
        if (target === this.panelWebview) this.createPanelTab(null);
        else await this.newSession(target);
        return;
      case "newChatTab":
        // Panel: new tab in the tab strip; editor webview: a real VS Code chat tab.
        if (target === this.panelWebview) {
          this.createPanelTab(null);
          this.focusWebviewInput(target);
        } else {
          this.safeRun(() => this.actions.openNewChatTab?.());
        }
        return;
      case "selectChatTab":
        this.selectPanelTab(msg.id);
        return;
      case "closeChatTab":
        this.closePanelTab(msg.id);
        return;
      case "switchSession":
        try {
          await this.openSession(msg.sessionID, target);
        } catch (err) {
          this.notifyError(err);
        }
        return;
      case "renameSession":
        try {
          await this.renameSession(msg.sessionID, msg.title);
        } catch (err) {
          this.notifyError(err);
        }
        return;
      case "exportSession":
        try {
          await this.exportSession(msg.sessionID);
        } catch (err) {
          this.notifyError(err);
        }
        return;
      case "cancelQueued":
        try {
          await this.cancelQueued(msg.messageID, target);
        } catch (err) {
          this.notifyError(err);
        }
        return;
      case "backgroundTools":
        try {
          await this.backgroundTools(target);
        } catch (err) {
          this.notifyError(err);
        }
        return;
      case "archiveSession":
        try {
          await this.archiveSession(msg.sessionID, msg.archived);
        } catch (err) {
          this.notifyError(err);
        }
        return;
      case "forkSession":
        try {
          await this.forkSession(msg.beforeMessageID, msg.prefill, target);
        } catch (err) {
          this.notifyError(err);
        }
        return;
      case "rewind":
      case "rewindUndo":
      case "rewindConfirm":
        try {
          if (msg.type === "rewind") await this.rewind(msg.messageID, target);
          else if (msg.type === "rewindUndo") await this.rewindUndo(target);
          else await this.rewindConfirm(target);
        } catch (err) {
          this.notifyError(err);
        }
        return;
      case "loadChanges":
        if (target) await this.loadChanges(target);
        return;
      case "saveDraft":
        this.saveDraft(msg.sessionID, msg.text);
        return;
      case "searchState":
        this.setSearchOpenFor(target, msg.open);
        return;
      case "setTodo":
        this.safeRun(() => this.actions.setTodoEnabled?.(msg.enabled));
        return;
      case "openChange":
        if (target) this.openChange(msg.file, target);
        return;
      case "cancelJob":
        await this.cancelJob(msg.id);
        return;
      case "continueSession":
        await this.continueSession(msg.sessionID, target);
        return;
      case "openToolDiff": {
        const id = this.sessionOf(target);
        this.safeRun(() =>
          this.actions.openPatch?.(msg.file, msg.patch, {
            kind: "tool",
            directory: id ? this.sessionDirectory(id) : this.getWorkspace?.()?.path
          })
        );
        return;
      }
      case "openRevertFile":
        this.openRevertFile(msg.file, target);
        return;
      case "deleteSession":
        try {
          await this.deleteSession(msg.sessionID);
        } catch (err) {
          this.notifyError(err);
        }
        return;
      case "searchSessions":
        await this.searchSessions(msg.query);
        return;
      case "setSessionScope":
        await this.setSessionScope(msg.scope);
        return;
      case "send":
        this.recordPrompt(msg.text);
        await this.send(msg.text, msg.attachments, target, msg.delivery);
        return;
      case "runCommand":
        this.recordPrompt(`/${msg.name}${msg.text ? " " + msg.text : ""}`);
        await this.runCommand(msg.name, msg.text, target);
        return;
      case "stop":
        await this.stop(target);
        return;
      case "compactSession":
        await this.compact(target);
        return;
      case "retry":
        await this.retry(target);
        return;
      case "editResend":
        this.recordPrompt(msg.text);
        await this.editResend(msg.text, target);
        return;
      case "selectModel":
        await this.selectModel(msg.model, target);
        return;
      case "setPermissionMode":
        if (msg.mode === "bypass" && this.actions.confirmBypassMode) {
          // Only ask if something actually changes.
          if (
            this.modeFor(this.sessionOf(target), target) !== "bypass" &&
            !(await this.actions.confirmBypassMode())
          ) {
            this.logLine("Bypass mode declined by user");
            return;
          }
        }
        this.setPermissionMode(msg.mode, target);
        return;
      case "enterPlan":
        this.enterPlan(target);
        return;
      case "attachActiveFile":
        await this.addAttachments("active", target);
        return;
      case "attachSelection":
        await this.addAttachments("selection", target);
        return;
      case "attachImages":
        this.attachImages(msg.images, target);
        return;
      case "attachLocalFiles":
        await this.attachLocalFiles(msg.files, target);
        return;
      case "openInEditor":
        this.actions.openEditorPanel?.(msg.sessionID ?? this.sessionOf(target));
        return;
      case "removeAttachment":
        this.removeAttachment(msg.id, target);
        return;
      case "attachSkill":
        this.attachSkill(msg.skillID, target);
        return;
      case "attachAgent":
        this.attachAgent(msg.name, target);
        return;
      case "openCatalog":
        this.safeRun(() => this.actions.openCatalog?.(msg.what, target));
        return;
      case "catalogAction":
        this.safeRun(() => this.actions.catalogAction?.(msg.action, target));
        return;
      case "openSubagent":
        // Child session as its own editor tab (follow live, ask follow-ups).
        this.actions.openEditorPanel?.(msg.sessionID);
        return;
      case "stopSubagent":
        await this.stopSubagent(msg.sessionID);
        return;
      case "approvePermission":
        await this.approvePermission(msg.sessionID, msg.requestID, msg.reply);
        return;
      case "answerQuestion":
        await this.answerQuestion(msg.sessionID, msg.requestID, msg.answers);
        return;
      case "reconnect":
        await this.reconnect();
        return;
      case "restartServer":
        this.safeRun(() => this.actions.restartServer?.());
        return;
      case "setPassword":
        this.safeRun(() => this.actions.requestPasswordChange?.());
        return;
      case "setServerUrl":
        this.safeRun(() => this.actions.setServerUrl?.());
        return;
      case "setupAction":
        this.safeRun(() => this.actions.setupAction?.(msg.action));
        return;
      case "copyText":
        this.safeRun(() => this.actions.copyText(msg.text));
        return;
      case "insertAtCursor":
        this.safeRun(() => this.actions.insertAtCursor(msg.text, msg.language));
        return;
      case "openCodeFile":
        this.safeRun(() => this.actions.openCodeFile(msg.code, msg.language));
        return;
    }
  }

  private safeRun(fn: () => unknown): void {
    Promise.resolve()
      .then(fn)
      .catch((err) => this.notifyError(err));
  }

  private notifyError(err: unknown): void {
    const e =
      err instanceof ChatServerError
        ? err
        : classifyError(err, this.cfg?.baseUrl ?? "", this.locale);
    this.notify(e.message, "error");
  }

  // -------------------------------------------------------------------------

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.connectGeneration++;
    this.stopStream();
    this.metaTimerCancel();
    this.catalogTimerCancel();
    this.cancelAllStuckChecks();
    this.panelWebview = null;
    this.webviews.clear();
    this.webviewSessions.clear();
    for (const run of this.suggestionRuns.values()) {
      clearTimeout(run.timer);
      this.cancelSuggestionScratch(run.scratchID, true);
    }
    this.suggestionRuns.clear();
    this.suggestionScratch.clear();
    if (this.automationRefreshTimer) clearTimeout(this.automationRefreshTimer);
    this.automationRefreshTimer = null;
    if (this.automationPollTimer) clearInterval(this.automationPollTimer);
    this.automationPollTimer = null;
    this.sessionStates.clear();
    this.pendingEvents.clear();
  }
}

/** Last path segment (POSIX or Windows separators). */
function baseName(dir: string): string {
  const parts = dir.split(/[\\/]+/).filter((p) => p.length > 0);
  return parts[parts.length - 1] ?? dir;
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => p.replace(/[\\/]+$/, "");
  return norm(a) === norm(b);
}
