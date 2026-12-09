/**
 * Shared postMessage protocol between the extension host and the webview.
 * All messages are decoded defensively on the extension side
 * (isWebviewMessage), since webview content is not trusted.
 */
import type { PermissionMode } from "./chat/permissionMode";

export type PermissionReply = "once" | "always" | "reject";

export interface ModelRef {
  id: string;
  providerID: string;
  variant?: string;
}

export interface ModelChoice {
  ref: ModelRef;
  label: string;
  providerName?: string;
  /** Available variants (thinking levels) of the model, possibly empty. */
  variants?: string[];
  /** Context window in tokens (when provided by the server). */
  context?: number;
  vision?: boolean;
  /** Release timestamp (Unix ms) when provided by the server. */
  released?: number;
}

/** A slash command of the OpenCode server (e.g. init, review). */
export interface CommandItem {
  name: string;
  description?: string;
}

/**
 * A skill of the OpenCode server (`GET /api/skill`, server 2.3.x).
 * scope: origin – "project" (in the workspace), "user" (home directory,
 * e.g. ~/.claude/skills) or "builtin" (`skill://…`, bundled in the server).
 */
export interface SkillItem {
  id: string;
  name: string;
  description?: string;
  scope: "project" | "user" | "builtin";
  /** Absolute path of the SKILL.md (for builtin: `skill://…`). */
  path?: string;
}

/** An MCP server as shown in the management modal. */
export interface McpServerView {
  name: string;
  status: "connected" | "pending" | "disabled" | "failed" | "needs_auth" | "unknown";
  error?: string;
  /** Where the server is registered (absent = not in a known file). */
  scope?: "project" | "global";
  /** Persistently disabled (per the config file). */
  disabled?: boolean;
  /** Browser server (Playwright, Chrome DevTools): window hidden or shown. */
  browser?: "headless" | "visible";
}

/** A recommended MCP server (MCP tab, "Recommended"). */
export interface McpPresetView {
  id: string;
  title: string;
  kind: "local" | "remote";
  /** Needs a sign-in after adding. */
  signIn?: boolean;
}

/** A skill that ships with the extension (skills tab, "Recommended"). */
export interface LibrarySkillView {
  id: string;
  description: string;
}

/** An agent that ships with the extension (agents tab, "Recommended"). */
export interface LibraryAgentView {
  id: string;
  description: string;
  mode: "primary" | "subagent";
  readOnly?: boolean;
}

/** An agent of the server (agents tab). */
export interface AgentView {
  id: string;
  name: string;
  description?: string;
  mode: "primary" | "subagent" | "all";
  /** Own agent file (absent = built-in or via configuration). */
  scope?: "project" | "global";
}

/** Tabs of the management modal. */
export type CatalogTab =
  "skills" | "mcp" | "agents" | "permissions" | "stats" | "providers" | "instructions";

/**
 * A rule attached to one chat (server instruction entry): the model sees it
 * from the next step on. `json` = the value is not plain text (shown and
 * saved as JSON).
 */
export interface ChatRuleView {
  key: string;
  text: string;
  json: boolean;
}

/**
 * Sign-in method of a provider (server `Integration.Method`): API key, OAuth
 * in the browser, or – for flows with extra questions (form), external or
 * command methods – the terminal (`opencode auth login`).
 */
export type ProviderMethodView =
  | { kind: "key"; label?: string }
  | { kind: "oauth"; id: string; label: string }
  | { kind: "terminal"; label: string };

/** A model provider (server `Integration.Info`). */
export interface ProviderView {
  id: string;
  name: string;
  /**
   * Stored sign-ins (credentials) – removable; with several, one is `active`
   * (the one the server uses) and the others can be switched to.
   */
  credentials: {
    id: string;
    label: string;
    method: string;
    needsAuth?: string;
    active?: boolean;
  }[];
  /** Environment variables the server reads the key from. */
  envNames: string[];
  /** Models of this provider are available (config, env or sign-in). */
  hasModels: boolean;
  methods: ProviderMethodView[];
}

/**
 * Plan limits of an OpenCode account (Zen/Go, server `UsageLimits.Info`):
 * rolling/weekly/monthly meters and spending budgets. Absent for own
 * provider keys (the server answers `data: null`).
 */
export interface PlanLimitsView {
  workspace: string;
  usageURL: string;
  meters: {
    period: "rolling" | "weekly" | "monthly";
    percent: number;
    limited: boolean;
    resetsAt: number;
  }[];
  budgets: { id: string; label: string; spent: number; limit: number; resetsAt: number }[];
}

/** Running OAuth sign-in (server attempt). */
export interface ProviderAuthView {
  providerID: string;
  attemptID: string;
  url: string;
  instructions: string;
  /** auto = the browser finishes it; code = paste the shown code here. */
  mode: "auto" | "code";
  status: "pending" | "failed";
  message?: string;
}

/**
 * A saved permission ("always allow", server `PermissionSaved.Info`): the
 * server stops asking for `action` on `resource` in this project.
 */
export interface SavedPermissionView {
  id: string;
  /** e.g. "shell", "edit", "read", "webfetch". */
  action: string;
  /** Pattern, e.g. "curl *", "src/**", "*". */
  resource: string;
  updatedAt: number;
}

/** Time range of the statistics tab. */
export type StatsRange = "7d" | "30d" | "all";

/** Usage statistics (server `SessionStats.Info`, all projects). */
export interface StatsView {
  range: StatsRange;
  from: number;
  to: number;
  sessions: number;
  subagents: number;
  prompts: number;
  steps: number;
  activeDays: number;
  streak: number;
  cost: number;
  tokens: { input: number; output: number; reasoning: number; cacheRead: number };
  /** Steps per day (YYYY-MM-DD, ascending). */
  activity: { date: string; steps: number }[];
  tools: {
    calls: number;
    failed: number;
    usage: { name: string; calls: number; failed: number }[];
  };
  /** Per model (e.g. "twos/qwen3.8-27b"), most steps first. */
  models: { model: string; steps: number; cost: number; tokens: number }[];
}

export interface CatalogData {
  what: CatalogTab;
  agents?: AgentView[];
  /** Agent of the webview's session (agents tab: "active"). */
  currentAgent?: string;
  skills?: SkillItem[];
  mcp?: McpServerView[];
  /** Recommended MCP servers (presets). */
  presets?: McpPresetView[];
  /** Skills that ship with the extension and can be installed. */
  skillLibrary?: LibrarySkillView[];
  /** Agents that ship with the extension and can be installed. */
  agentLibrary?: LibraryAgentView[];
  /** A workspace is open (project scope selectable). */
  hasWorkspace: boolean;
  /** Saved permissions of the project ("permissions" tab). */
  savedPermissions?: SavedPermissionView[];
  /** Usage statistics ("stats" tab). */
  stats?: StatsView;
  /** Rules of the webview's chat ("instructions" tab); absent without a chat. */
  rules?: ChatRuleView[];
  /** Plan limits of an OpenCode account ("stats" tab, only if there are any). */
  planLimits?: PlanLimitsView;
  /** Model providers ("providers" tab). */
  providers?: ProviderView[];
  /** Running OAuth sign-in ("providers" tab). */
  providerAuth?: ProviderAuthView;
  /** Running action (text) – the modal shows a progress hint. */
  busy?: string;
  notice?: { text: string; kind: "info" | "error" };
}

/** Actions from the management modal. */
export type CatalogAction =
  | { kind: "openSkillFile"; id: string }
  | { kind: "useAgent"; id: string }
  | { kind: "openAgentFile"; id: string }
  | {
      kind: "createAgent";
      name: string;
      description: string;
      mode: "primary" | "subagent";
      /** System prompt (empty = template, or let the agent write it). */
      prompt: string;
      scope: "project" | "global";
      how: "template" | "agent";
    }
  | {
      kind: "createSkill";
      name: string;
      description: string;
      scope: "project" | "global";
      mode: "template" | "agent";
    }
  | {
      kind: "mcp";
      name: string;
      op:
        | "connect"
        | "disconnect"
        | "enable"
        | "disable"
        | "remove"
        | "auth"
        | "openConfig"
        | "showBrowser"
        | "hideBrowser";
    }
  /** Remove a saved permission (the server asks again). */
  | { kind: "deletePermission"; id: string }
  /** Store an API key for a provider. */
  | { kind: "providerKey"; providerID: string; key: string; label?: string }
  /** Add or replace a rule of the webview's chat. */
  | { kind: "rulePut"; key: string; text: string; json?: boolean }
  /** Remove a rule of the webview's chat. */
  | { kind: "ruleDelete"; key: string }
  /** Switch to another stored sign-in of the same provider. */
  | { kind: "providerActivate"; credentialID: string }
  /** Start an OAuth sign-in (opens the browser). */
  | { kind: "providerOAuth"; providerID: string; methodID: string }
  /** Finish an OAuth sign-in with the code from the browser. */
  | { kind: "providerOAuthCode"; providerID: string; attemptID: string; code: string }
  /** Abort a running OAuth sign-in. */
  | { kind: "providerOAuthCancel"; providerID: string; attemptID: string }
  /** Remove a stored sign-in (credential). */
  | { kind: "providerDisconnect"; credentialID: string }
  /** Sign in in the terminal (`opencode auth login`). */
  | { kind: "providerTerminal" }
  /** Load the statistics for another range. */
  | { kind: "statsRange"; range: StatsRange }
  /** Install a skill from the extension's library. */
  | { kind: "installSkill"; id: string; scope: "project" | "global" }
  /** Install an agent from the extension's library. */
  | { kind: "installAgent"; id: string; scope: "project" | "global" }
  | {
      kind: "addMcp";
      name: string;
      scope: "project" | "global";
      /** Preset (e.g. "playwright") or own command/URL. */
      preset?: string;
      command?: string;
      url?: string;
    };

export type AttachmentKind = "file" | "selection" | "workspace" | "image" | "skill" | "agent";

export interface AttachmentRef {
  id: string;
  kind: AttachmentKind;
  label: string;
  uri?: string;
  relativePath?: string;
  start?: number;
  end?: number;
  text?: string;
  description?: string;
  /** Image content as data URL (only kind "image"). */
  dataUrl?: string;
  /** Skill ID (only kind "skill") – goes into the prompt as `skills: [{ id }]`. */
  skillID?: string;
  /** Agent (only kind "agent") – goes into the prompt as `agents: [{ name }]`. */
  agentName?: string;
}

/** A file chosen locally (on the webview's machine) as data URL. */
export interface FilePayload {
  name: string;
  mime: string;
  dataUrl: string;
}

export type ConnectionStatus =
  "connected" | "connecting" | "disconnected" | "auth-error" | "unreachable";

/**
 * Setup state (initial setup / self-healing, src/setup.ts):
 * what is missing or currently happening. null = everything is fine.
 */
export type SetupIssue =
  /** No OpenCode CLI found; installCommand = official installer (if available). */
  | { kind: "cli-missing"; env: string; installCommand?: string }
  /** CLI too old (OpenCode 1) – the extension needs OpenCode 2. */
  | { kind: "cli-outdated"; version: string }
  /** Install/upgrade running in the terminal; the extension waits for the CLI. */
  | { kind: "installing" }
  /** Background service is starting. */
  | { kind: "starting" }
  /** Start failed (CLI message); portInUse = the service port is taken by another program. */
  | { kind: "start-failed"; message: string; portInUse?: number }
  /** Connected, but no model available (no provider signed in). */
  | { kind: "no-models" };

/**
 * Background job (`Job.Info`, Jobs API/`experimental.job.updated`,
 * server 2.4.3): subagent (job ID = child session) or shell command.
 */
export interface JobView {
  id: string;
  kind: string;
  /** Session the job runs in (the subagent's parent session). */
  sessionID: string;
  status: SubagentStatus;
  title?: string;
  childSessionID?: string;
  agent?: string;
  description?: string;
  command?: string;
  started?: number;
  completed?: number;
  /** Stopped by the user (does not count as "interrupted"). */
  byUser?: boolean;
}

function isJobView(x: unknown): x is JobView {
  return (
    isRecord(x) &&
    isNonEmptyString(x.id) &&
    typeof x.kind === "string" &&
    typeof x.sessionID === "string" &&
    typeof x.status === "string" &&
    SUBAGENT_STATUSES.has(x.status)
  );
}

/** Delivery mode of a message while a response is running. */
export type SendDelivery = "steer" | "queue" | "interrupt";
/** Delivery of a message waiting in the server inbox. */
export type QueuedDelivery = "steer" | "queue";

/** Status of a subagent (Jobs API or `Session.outcome`). */
export type SubagentStatus = "running" | "completed" | "failed" | "cancelled";

const SUBAGENT_STATUSES: ReadonlySet<string> = new Set<SubagentStatus>([
  "running",
  "completed",
  "failed",
  "cancelled"
]);

/** Actions from the setup banner. */
export type SetupAction =
  "install" | "upgrade" | "locateCli" | "download" | "login" | "retry" | "showLog" | "changePort";

const SETUP_ACTIONS: ReadonlySet<string> = new Set<SetupAction>([
  "install",
  "upgrade",
  "locateCli",
  "download",
  "login",
  "retry",
  "showLog",
  "changePort"
]);

function isRevertFile(x: unknown): x is RevertFile {
  return (
    isRecord(x) &&
    isNonEmptyString(x.file) &&
    (x.status === "added" || x.status === "deleted" || x.status === "modified") &&
    typeof x.additions === "number" &&
    typeof x.deletions === "number"
  );
}

function isSetupIssue(x: unknown): x is SetupIssue {
  if (!isRecord(x)) return false;
  switch (x.kind) {
    case "cli-missing":
      return (
        typeof x.env === "string" &&
        (x.installCommand === undefined || typeof x.installCommand === "string")
      );
    case "cli-outdated":
      return typeof x.version === "string";
    case "start-failed":
      return (
        typeof x.message === "string" &&
        (x.portInUse === undefined || typeof x.portInUse === "number")
      );
    case "installing":
    case "starting":
    case "no-models":
      return true;
    default:
      return false;
  }
}

/**
 * Scope of the chat list: only chats of the open project (first
 * workspace folder), all chats of the server, or the archived chats
 * (all projects).
 */
export type SessionScope = "project" | "all" | "archived";

export interface SessionSummary {
  id: string;
  title: string;
  localTitle?: string;
  updatedAt: number;
  model?: string;
  /** Current agent of the session (server truth, e.g. "build"). */
  agent?: string;
  location?: string;
  busy?: boolean;
  /** The chat runs in a git worktree of the project (its name). */
  worktree?: string;
  /** Branch the worktree chat works on (live, from `/api/vcs`). */
  branch?: string;
}

/** Git worktree a chat runs in. */
export interface WorktreeView {
  name: string;
  directory: string;
}

/** Git branch of the chat's folder (`current` absent = detached HEAD). */
export interface GitBranchView {
  current?: string;
  /** The repository's default branch (e.g. main). */
  default?: string;
}

export type ChatPartKind = "text" | "reasoning" | "tool" | "shell";

/** A file restored by the rewind (`FileDiff.Info`). */
export interface RevertFile {
  file: string;
  status: "added" | "deleted" | "modified";
  additions: number;
  deletions: number;
}

/**
 * Pending rewind (`Session.Revert`, server 2.3.2): from
 * `messageID` on, the messages are discarded and the files already
 * restored – until confirmed (commit) or undone (clear).
 */
export interface RevertView {
  messageID: string;
  files: RevertFile[];
}

/** Subagent started by the agent (tool `subagent`, server 2.3.x). */
export interface SubagentInfo {
  agent: string;
  description: string;
  /** Child session (once the server has reported it). */
  sessionID?: string;
}

/** An entry of the agent's todo list (tool `todowrite`). */
/**
 * One question of a `question` tool call (`input.questions[]`) plus the
 * answer the user gave (`metadata.answers[i]`, live verified 2.4.x: one
 * array of labels per question; a typed answer is a label that matches no
 * option).
 */
export interface QuestionItem {
  question: string;
  header?: string;
  options: Array<{ label: string; description?: string }>;
  multiple?: boolean;
  /** Selected labels; undefined = not answered (yet). */
  answers?: string[];
}

export interface TodoItem {
  content: string;
  /** pending | in_progress | completed | cancelled (server values, possibly more). */
  status: string;
}

/** Result message of a subagent (synthetic, `metadata.source = "subagent"`). */
export interface SubagentResult {
  childID: string;
  agent?: string;
  /** completed | failed | … (server value) */
  state: string;
  description?: string;
}

export interface ChatPart {
  id: string;
  kind: ChatPartKind;
  streaming?: boolean;
  /** Content for "text"/"reasoning" */
  text?: string;
  /** "tool" */
  toolName?: string;
  toolStatus?: "running" | "success" | "failed";
  toolSummary?: string;
  toolDetail?: string;
  toolError?: string;
  /** "shell" */
  command?: string;
  output?: string;
  /** "tool" = subagent start (card instead of tool line). */
  subagent?: SubagentInfo;
  /** "tool" = todo list (checklist instead of tool line). */
  todos?: TodoItem[];
  /** "tool" = the agent's automation tool (card instead of tool line). */
  automation?: AutomationCallView;
  /** "tool" = `question` call (questions + answers instead of tool line). */
  questions?: QuestionItem[];
  /** "tool" = changed files (edit/patch: `metadata.files`), patch with short context. */
  fileDiffs?: ToolFileDiff[];
}

/**
 * File change of a tool call (`metadata.files[]` from edit/patch,
 * live verified 2.4.3 – in history and `session.tool.success`).
 */
export interface ToolFileDiff {
  file: string;
  status: "added" | "deleted" | "modified";
  additions: number;
  deletions: number;
  /** Unified diff (3 lines of context); shortened for very large patches. */
  patch: string;
  truncated?: boolean;
}

export interface ChatTokens {
  input: number;
  output: number;
  reasoning: number;
}

export interface ChatMessageView {
  id: string;
  sessionID: string;
  role: "user" | "assistant" | "system";
  /** Unix timestamp in ms */
  timestamp: number;
  text?: string;
  parts?: ChatPart[];
  attachments?: AttachmentRef[];
  /**
   * role "user": still waiting in the server inbox (sent while busy) – "steer"
   * goes in before the next model call, "queue" after the current work.
   * Cleared by `session.inbox.delivered`; cancellable until then.
   */
  queued?: QueuedDelivery;
  agent?: string;
  model?: string;
  finish?: string;
  cost?: number;
  tokens?: ChatTokens;
  error?: { message: string; retryable: boolean };
  streaming?: boolean;
  /** role "system": result of a subagent (own card). */
  subagentResult?: SubagentResult;
  /**
   * role "system": context compaction (server 2.4.3 message type
   * `compaction`, live events `session.compaction.*`). `text` holds the
   * summary as well (copy).
   */
  compaction?: CompactionView;
  /**
   * role "user": sent by a scheduled prompt (`metadata.automation` on the
   * message; the server's own runs and "Run now" from the modal).
   */
  scheduled?: ScheduledRun;
}

/** `metadata.automation` of a message a scheduled prompt sent. */
export interface ScheduledRun {
  /** Automation ID (aut_…). */
  id: string;
  name: string;
  /** Run number (server runs; absent for "Run now"). */
  run?: number;
  /** The server was down when it was due: it ran late. */
  late?: boolean;
  /** Started by hand ("Run now"). */
  manual?: boolean;
}

export interface CompactionView {
  status: "running" | "completed" | "failed";
  reason: "auto" | "manual";
  /** Summary written by the model (streams in while running). */
  summary: string;
  /** Error message when status is "failed". */
  error?: string;
}

export interface PermissionCard {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  metadata?: Record<string, unknown>;
  /**
   * Auto-approved by the extension in permission mode (auto/bypass) –
   * the card is rendered dimmed with a badge instead of action buttons
   * until the request is resolved.
   */
  autoApproved?: boolean;
  /**
   * Request from a subagent (child session), shown in the main chat:
   * display name of the subagent. `sessionID` stays the child session.
   */
  subagent?: string;
}

export interface QuestionOption {
  label: string;
  description: string;
  /** Wire value sent back with the answer (forms); absent = label. */
  value?: string;
}

/** A single question; a request can contain several questions. */
export interface QuestionInfo {
  /** Short heading (max. 30 characters). */
  header: string;
  question: string;
  options: QuestionOption[];
  multiple: boolean;
  /** Free-form answer alongside the options allowed. */
  custom: boolean;
  /** Field key of a question form (server 2.3.2); absent in the legacy format. */
  key?: string;
}

export interface QuestionCard {
  id: string;
  sessionID: string;
  questions: QuestionInfo[];
}

export interface ChatErrorView {
  code: string;
  message: string;
}

/**
 * Usage status, computed by the extension from the messages (no
 * separate REST call). `contextUsed` = input tokens of the last
 * assistant message; `sessionTokens`/`sessionCost` = session totals.
 */
/** Running session totals from the server (cost in USD, tokens in+out+reasoning). */
export interface SessionTotals {
  cost: number;
  tokens: number;
}

export interface ChatUsage {
  /** Tokens in the active context window (server value of the last step). */
  contextUsed: number;
  /** Context window of the model in tokens (if known). */
  contextTotal?: number;
  /** Total tokens (in + out + reasoning) of all messages of the session. */
  sessionTokens: number;
  /** Total cost of the session in USD. */
  sessionCost: number;
}

/** When a scheduled prompt runs (server `Automation.Trigger`). */
export type AutomationTrigger =
  | { type: "at"; at: string; tz?: string }
  | { type: "every"; every: string; tz?: string }
  | { type: "cron"; cron: string; tz?: string }
  /** Push event of an MCP server (only the agent's tool creates these). */
  | { type: "event"; server: string; event: string };

/** What a scheduled automation does (server `Automation.Action`). */
export type AutomationActionView =
  | { type: "prompt"; prompt: string; subagent?: string; session?: string }
  | { type: "shell"; command: string }
  /** Code Mode program (only the agent's tool creates these). */
  | { type: "code"; code: string };

/** A scheduled automation of the server (management modal). */
export interface AutomationView {
  id: string;
  name: string;
  projectID: string;
  /** Session it belongs to (prompts go there unless `action.subagent`). */
  sessionID?: string;
  /** Display title of that session (if known to the extension). */
  sessionTitle?: string;
  directory: string;
  trigger: AutomationTrigger;
  /** Effective time zone (server default when none was given). */
  tz: string;
  action: AutomationActionView;
  status: "active" | "paused" | "done";
  /** Epoch ms after which it stops (absent = never). */
  expires?: number;
  nextDueAt?: number;
  runCount: number;
  lastRunAt?: number;
  lastOutcome?: "fired" | "late" | "skipped" | "disabled" | "failed" | "expired";
  lastOutput?: string;
  created: number;
}

/** A call of the agent's automation tools (card in the chat). */
export interface AutomationCallView {
  op: "create" | "pause" | "resume" | "delete";
  /** pause/resume/delete: the automation. */
  id?: string;
  /** create: what the agent scheduled (may still be streaming in). */
  name?: string;
  trigger?: AutomationTrigger;
  action?: AutomationActionView;
  expires?: string;
}

/** A new scheduled prompt from the modal's form. */
export interface AutomationDraft {
  name: string;
  trigger:
    | { type: "at"; at: string; tz?: string }
    | { type: "every"; every: string; tz?: string }
    | { type: "cron"; cron: string; tz?: string };
  action:
    { type: "prompt"; prompt: string; subagent?: string } | { type: "shell"; command: string };
  /** Relative expiry such as "in 7 days" (repeating triggers only). */
  expires?: string;
}

export type WebviewToExtension =
  | { type: "ready" }
  | { type: "webviewError"; message: string }
  | { type: "newSession" }
  /** New chat in a fresh git worktree (`branch` = existing branch, optional). */
  | { type: "newWorktreeChat"; name: string; branch?: string }
  /** Remove a git worktree (its folder); `force` also with uncommitted changes. */
  | { type: "removeWorktree"; directory: string; force?: boolean }
  /** Open a worktree folder in a new VS Code window. */
  | { type: "openWorktree"; directory: string }
  /** Branch names of the project (suggestions for the worktree form). */
  | { type: "listBranches" }
  /** Scheduled prompts of the project (answer: `automations`). */
  | { type: "listAutomations" }
  /** Schedule a prompt in the webview's chat (an empty chat gets a new session). */
  | { type: "createAutomation"; draft: AutomationDraft }
  /** Pause, resume, delete or run a scheduled prompt now ("run": extension side). */
  | { type: "automationAction"; id: string; op: "pause" | "resume" | "delete" | "run" }
  /**
   * Replace a scheduled prompt with an edited one (the server cannot edit:
   * create the new one in the same chat, then delete the old one; answer:
   * `automationCreated`).
   */
  | { type: "updateAutomation"; id: string; draft: AutomationDraft }
  | { type: "newChatTab" }
  /** Activate a chat tab in the panel (right area). */
  | { type: "selectChatTab"; id: string }
  /** Close a chat tab in the panel (right area). */
  | { type: "closeChatTab"; id: string }
  | { type: "switchSession"; sessionID: string }
  | { type: "renameSession"; sessionID: string; title: string }
  | { type: "deleteSession"; sessionID: string }
  /** Save a chat as a file (Markdown or JSON, chosen in the save dialog). */
  | { type: "exportSession"; sessionID: string }
  /** Archive (true) or restore (false) a chat. */
  | { type: "archiveSession"; sessionID: string; archived: boolean }
  /** Take a waiting message (server inbox) back before it is delivered. */
  | { type: "cancelQueued"; messageID: string }
  /** Move the running shell command of the chat to the background (job). */
  | { type: "backgroundTools" }
  /**
   * Forks the webview's chat into a new one and opens it there:
   * without `beforeMessageID` the whole history, otherwise everything
   * before that message. `prefill` goes into the composer of the fork.
   */
  | { type: "forkSession"; beforeMessageID?: string; prefill?: string }
  | { type: "rewind"; messageID: string }
  | { type: "rewindUndo" }
  | { type: "rewindConfirm" }
  | { type: "openRevertFile"; file: string }
  /** Toggle the agent's todo list on/off (`experimental.todo`). */
  | { type: "setTodo"; enabled: boolean }
  /**
   * Save the input draft for a chat ("" = new chat);
   * empty text deletes the draft.
   */
  | { type: "saveDraft"; sessionID: string; text: string }
  /** Search bar opened/closed (context for the Esc key). */
  | { type: "searchState"; open: boolean }
  /** Cancel a background job (Jobs API). */
  | { type: "cancelJob"; id: string }
  /**
   * Continue an interrupted session ("Continue"): prompt to this
   * session (child session of a subagent or the chat itself).
   */
  | { type: "continueSession"; sessionID: string }
  /** Show the patch of a tool change in the editor. */
  | { type: "openToolDiff"; file: string; patch: string }
  /** Load the file changes of the current chat (changes panel). */
  | { type: "loadChanges" }
  /** Open a changed file in the diff editor (before ↔ now). */
  | { type: "openChange"; file: string }
  | { type: "searchSessions"; query: string }
  | { type: "setSessionScope"; scope: SessionScope }
  | {
      type: "send";
      text: string;
      attachments: AttachmentRef[];
      /**
       * Delivery while the agent is working (server 2.4.3, live
       * verified): "steer" = before the next model call (default),
       * "queue" = after the running work, "interrupt" = stop first,
       * then send (extension side).
       */
      delivery?: SendDelivery;
    }
  | {
      type: "runCommand";
      /** Command name without the slash, e.g. "init". */
      name: string;
      /** Arguments after the command name; empty allowed. */
      text?: string;
    }
  | { type: "stop" }
  /** Compacts the session (server-side summarization, 204). */
  | { type: "compactSession" }
  | { type: "retry" }
  | { type: "editResend"; text: string }
  | { type: "selectModel"; model: ModelRef | null }
  /**
   * Set the permission mode of the active session (ask/auto/bypass);
   * controls which permission requests the extension answers
   * automatically with "once".
   */
  | { type: "setPermissionMode"; mode: PermissionMode }
  /**
   * Switch the session to the plan agent (server-side, read-only).
   * Leaving plan mode happens implicitly via setPermissionMode.
   */
  | { type: "enterPlan" }
  | { type: "attachActiveFile" }
  | { type: "attachSelection" }
  | { type: "attachImages"; images: FilePayload[] }
  | {
      type: "attachLocalFiles";
      /** Files chosen from the webview's system file dialog. */
      files: FilePayload[];
    }
  | { type: "openInEditor"; sessionID?: string }
  | { type: "removeAttachment"; id: string }
  | { type: "attachSkill"; skillID: string }
  | { type: "openCatalog"; what: CatalogTab }
  | { type: "attachAgent"; name: string }
  | { type: "catalogAction"; action: CatalogAction }
  | { type: "openSubagent"; sessionID: string }
  | { type: "stopSubagent"; sessionID: string }
  | { type: "approvePermission"; sessionID: string; requestID: string; reply: PermissionReply }
  | { type: "answerQuestion"; sessionID: string; requestID: string; answers: string[][] }
  | { type: "reconnect" }
  | { type: "restartServer" }
  | { type: "setPassword" }
  /**
   * Set the server address manually (extension input field; empty =
   * back to automatic service discovery).
   */
  | { type: "setServerUrl" }
  | { type: "setupAction"; action: SetupAction }
  | { type: "copyText"; text: string }
  | { type: "insertAtCursor"; text: string; language?: string }
  | { type: "openCodeFile"; code: string; language: string };

/** Chat tab in the panel (right area); only the panel webview receives this. */
export interface PanelTabInfo {
  id: string;
  /** Session bound to the tab (null = new chat). */
  sessionID: string | null;
}

export type ExtensionToWebview =
  | { type: "connection"; status: ConnectionStatus; detail?: string }
  /** Setup state (null = fine). */
  | { type: "setupIssue"; issue: SetupIssue | null }
  /** Open the list of background jobs (command). */
  | { type: "openJobs" }
  /** Known background jobs (running + most recently finished). */
  | { type: "jobs"; jobs: JobView[] }
  /** Open the in-chat search (Ctrl+F / command). */
  | { type: "openSearch" }
  /** Open the "new chat in worktree" modal (command). */
  | { type: "openWorktreeModal" }
  /** Server features from the configuration (todo = `experimental.todo`). */
  | { type: "features"; todo: boolean }
  /**
   * Status of the subagents (child session ID → status), full table
   * (Jobs API / `experimental.job.updated` / `Session.outcome`).
   */
  | { type: "subagentStatus"; statuses: Record<string, SubagentStatus> }
  /**
   * File changes of a chat (`GET /api/session/{id}/diff?from=<first
   * message>`); loading = fetch running, error = fetch failed.
   */
  | {
      type: "sessionChanges";
      sessionID: string;
      files: RevertFile[];
      loading?: boolean;
      error?: string;
    }
  | {
      type: "sessionList";
      sessions: SessionSummary[];
      activeID: string | null;
      scope: SessionScope;
      /** False without a workspace folder: then only "all" exists, no switcher. */
      projectAvailable: boolean;
    }
  | {
      type: "chatState";
      sessionID: string;
      messages: ChatMessageView[];
      busy: boolean;
      attachments: AttachmentRef[];
      permissions: PermissionCard[];
      questions: QuestionCard[];
      model: ModelRef | null;
      models: ModelChoice[];
      /** Permission mode of the session (default: "ask"). */
      permissionMode: PermissionMode;
      /** Current agent of the session (server truth, e.g. "build"/"plan"). */
      agent?: string;
      /** Usage status (context + session totals); absent without a session. */
      usage?: ChatUsage;
      /** Server totals of the session (live via `sessionTotals`). */
      totals?: SessionTotals;
      /** The chat runs in a git worktree (absent = the project folder). */
      worktree?: WorktreeView;
      /** Git branch of the chat's folder (absent = not a git repository / unknown). */
      branch?: GitBranchView;
      /** Pending rewind of the session (absent = none). */
      revert?: RevertView;
      /** Saved input draft for this chat (absent = empty). */
      draft?: string;
    }
  /** Most recently sent prompts of the project (newest first) for ↑/↓. */
  | { type: "promptHistory"; items: string[] }
  | { type: "revertChanged"; sessionID: string; revert: RevertView | null }
  | { type: "messageAdded"; sessionID: string; message: ChatMessageView }
  | { type: "textDelta"; sessionID: string; messageID: string; partID: string; delta: string }
  | { type: "partUpdated"; sessionID: string; messageID: string; part: ChatPart }
  | { type: "messageUpdated"; sessionID: string; message: ChatMessageView }
  | { type: "messageRemoved"; sessionID: string; messageID: string }
  | { type: "busyChanged"; sessionID: string; busy: boolean; status?: "idle" | "busy" | "retry" }
  | { type: "permissionRequested"; sessionID: string; permission: PermissionCard }
  | { type: "permissionResolved"; sessionID: string; requestID: string; reply: PermissionReply }
  | { type: "questionRequested"; sessionID: string; question: QuestionCard }
  | { type: "questionResolved"; sessionID: string; requestID: string }
  | { type: "errorBanner"; sessionID: string; error: ChatErrorView | null }
  | { type: "attachments"; sessionID: string; attachments: AttachmentRef[] }
  | { type: "modelChanged"; model: ModelRef | null; models: ModelChoice[] }
  | { type: "commands"; commands: CommandItem[] }
  | { type: "skills"; skills: SkillItem[] }
  | { type: "catalog"; data: CatalogData }
  | { type: "showCatalog"; what: CatalogTab }
  | { type: "focusInput" }
  | { type: "setInput"; text: string }
  /** Follow-up prompt suggestion (composer placeholder, accepted with Tab). */
  | { type: "suggestion"; sessionID: string; text: string }
  | { type: "chatTabs"; tabs: PanelTabInfo[]; activeId: string }
  | { type: "toast"; text: string; kind: "info" | "error" }
  /** Live session totals (`session.usage.updated`). */
  | { type: "sessionTotals"; sessionID: string; totals: SessionTotals }
  /** Server-side catalog changed – an open modal on that tab reloads. */
  | { type: "catalogStale"; what: CatalogTab }
  /** Removing a worktree needs force (uncommitted changes) – ask again. */
  | { type: "worktreeDirty"; directory: string }
  /** Git branch of the webview's chat changed (absent = none / detached). */
  | { type: "gitBranch"; branch?: GitBranchView }
  /** Answer to `listBranches`. */
  | { type: "branches"; branches: string[] }
  /** Open the scheduled-prompts modal (command). */
  | { type: "openAutomations" }
  /**
   * Scheduled prompts of the project; `agents` = subagents a prompt can be
   * sent to; `error` = listing failed (e.g. server without the feature).
   */
  | {
      type: "automations";
      items: AutomationView[];
      agents: string[];
      error?: string;
      /**
       * "window": the server was started by this VS Code window and stops
       * with it – schedules due meanwhile run late (hint in the modal).
       */
      serverLifetime?: "window";
    }
  /** Outcome of `createAutomation` (the form closes on success). */
  | { type: "automationCreated"; ok: boolean; error?: string };

// ---------------------------------------------------------------------------
// Defensive decoding (extension side)
// ---------------------------------------------------------------------------

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isSessionScope(x: unknown): x is SessionScope {
  return x === "project" || x === "all" || x === "archived";
}

function isNonEmptyString(x: unknown): x is string {
  return typeof x === "string" && x.length > 0;
}

function isModelRef(x: unknown): x is ModelRef {
  return isRecord(x) && isNonEmptyString(x.id) && isNonEmptyString(x.providerID);
}

function isFilePayload(x: unknown): x is FilePayload {
  return (
    isRecord(x) &&
    isNonEmptyString(x.name) &&
    isNonEmptyString(x.mime) &&
    typeof x.dataUrl === "string" &&
    /^data:[^;,]+;base64,/.test(x.dataUrl)
  );
}

function isAttachmentRef(x: unknown): x is AttachmentRef {
  if (!isRecord(x) || !isNonEmptyString(x.id) || !isNonEmptyString(x.label)) return false;
  if (x.kind === "image") {
    return typeof x.dataUrl === "string" && x.dataUrl.startsWith("data:");
  }
  if (x.kind === "skill") return isNonEmptyString(x.skillID);
  if (x.kind === "agent") return isNonEmptyString(x.agentName);
  return x.kind === "file" || x.kind === "selection" || x.kind === "workspace";
}

function isOptNumber(x: unknown): boolean {
  return x === undefined || (typeof x === "number" && Number.isFinite(x));
}

function isAutomationTrigger(x: unknown): x is AutomationTrigger {
  if (!isRecord(x)) return false;
  switch (x.type) {
    case "at":
      return isNonEmptyString(x.at) && isOptString(x.tz);
    case "every":
      return isNonEmptyString(x.every) && isOptString(x.tz);
    case "cron":
      return isNonEmptyString(x.cron) && isOptString(x.tz);
    case "event":
      return isNonEmptyString(x.server) && isNonEmptyString(x.event);
    default:
      return false;
  }
}

function isAutomationView(x: unknown): x is AutomationView {
  if (!isRecord(x)) return false;
  const a = x.action;
  const actionOk =
    isRecord(a) &&
    ((a.type === "prompt" &&
      typeof a.prompt === "string" &&
      isOptString(a.subagent) &&
      isOptString(a.session)) ||
      (a.type === "shell" && typeof a.command === "string") ||
      (a.type === "code" && typeof a.code === "string"));
  return (
    isNonEmptyString(x.id) &&
    typeof x.name === "string" &&
    typeof x.projectID === "string" &&
    isOptString(x.sessionID) &&
    isOptString(x.sessionTitle) &&
    typeof x.directory === "string" &&
    isAutomationTrigger(x.trigger) &&
    typeof x.tz === "string" &&
    actionOk &&
    (x.status === "active" || x.status === "paused" || x.status === "done") &&
    isOptNumber(x.expires) &&
    isOptNumber(x.nextDueAt) &&
    typeof x.runCount === "number" &&
    isOptNumber(x.lastRunAt) &&
    isOptString(x.lastOutcome) &&
    isOptString(x.lastOutput) &&
    typeof x.created === "number"
  );
}

/** Shape check only; the controller validates the content (`draftProblem`). */
function isAutomationDraft(x: unknown): x is AutomationDraft {
  if (!isRecord(x) || typeof x.name !== "string") return false;
  const tr = x.trigger;
  if (!isAutomationTrigger(tr) || tr.type === "event") return false;
  const a = x.action;
  const actionOk =
    isRecord(a) &&
    ((a.type === "prompt" &&
      typeof a.prompt === "string" &&
      (a.subagent === undefined || isNonEmptyString(a.subagent))) ||
      (a.type === "shell" && typeof a.command === "string"));
  return actionOk && isOptString(x.expires);
}

export function isWebviewMessage(x: unknown): x is WebviewToExtension {
  if (!isRecord(x)) return false;
  const t = x.type;
  switch (t) {
    case "newWorktreeChat":
      return isWorktreeName(x.name) && (x.branch === undefined || isNonEmptyString(x.branch));
    case "removeWorktree":
      return (
        isNonEmptyString(x.directory) && (x.force === undefined || typeof x.force === "boolean")
      );
    case "openWorktree":
      return isNonEmptyString(x.directory);
    case "ready":
    case "newSession":
    case "newChatTab":
    case "enterPlan":
    case "stop":
    case "compactSession":
    case "retry":
    case "attachActiveFile":
    case "attachSelection":
    case "reconnect":
    case "restartServer":
    case "setPassword":
    case "setServerUrl":
    case "listBranches":
    case "listAutomations":
      return Object.keys(x).length <= 1;
    case "createAutomation":
      return isAutomationDraft(x.draft);
    case "automationAction":
      return (
        isNonEmptyString(x.id) &&
        x.id.startsWith("aut_") &&
        (x.op === "pause" || x.op === "resume" || x.op === "delete" || x.op === "run")
      );
    case "updateAutomation":
      return isNonEmptyString(x.id) && x.id.startsWith("aut_") && isAutomationDraft(x.draft);
    case "setupAction":
      return typeof x.action === "string" && SETUP_ACTIONS.has(x.action);
    case "loadChanges":
      return Object.keys(x).length <= 1;
    case "setTodo":
      return typeof x.enabled === "boolean";
    case "openChange":
      return isNonEmptyString(x.file);
    case "searchState":
      return typeof x.open === "boolean";
    case "saveDraft":
      return typeof x.sessionID === "string" && typeof x.text === "string";
    case "cancelJob":
      return isNonEmptyString(x.id);
    case "continueSession":
      return isNonEmptyString(x.sessionID);
    case "openToolDiff":
      return isNonEmptyString(x.file) && typeof x.patch === "string";
    case "openInEditor":
      return x.sessionID === undefined || isNonEmptyString(x.sessionID);
    case "attachImages":
      return Array.isArray(x.images) && x.images.length > 0 && x.images.every(isFilePayload);
    case "attachLocalFiles":
      return Array.isArray(x.files) && x.files.length > 0 && x.files.every(isFilePayload);
    case "switchSession":
      return isNonEmptyString(x.sessionID);
    case "removeAttachment":
    case "selectChatTab":
    case "closeChatTab":
      return isNonEmptyString(x.id);
    case "renameSession":
      return (
        isNonEmptyString(x.sessionID) && typeof x.title === "string" && x.title.trim().length > 0
      );
    case "deleteSession":
      return isNonEmptyString(x.sessionID) && x.sessionID.startsWith("ses");
    case "exportSession":
      return isNonEmptyString(x.sessionID) && x.sessionID.startsWith("ses");
    case "backgroundTools":
      return true;
    case "cancelQueued":
      return isNonEmptyString(x.messageID) && x.messageID.startsWith("msg");
    case "archiveSession":
      return (
        isNonEmptyString(x.sessionID) &&
        x.sessionID.startsWith("ses") &&
        typeof x.archived === "boolean"
      );
    case "forkSession":
      return (
        (x.beforeMessageID === undefined ||
          (isNonEmptyString(x.beforeMessageID) && x.beforeMessageID.startsWith("msg_"))) &&
        (x.prefill === undefined || typeof x.prefill === "string")
      );
    case "rewind":
      return isNonEmptyString(x.messageID) && x.messageID.startsWith("msg_");
    case "rewindUndo":
    case "rewindConfirm":
      return Object.keys(x).length === 1;
    case "openRevertFile":
      return isNonEmptyString(x.file);
    case "searchSessions":
      return typeof x.query === "string";
    case "setSessionScope":
      return isSessionScope(x.scope);
    case "webviewError":
      return typeof x.message === "string";
    case "send":
      return (
        typeof x.text === "string" &&
        Array.isArray(x.attachments) &&
        x.attachments.every(isAttachmentRef) &&
        (x.delivery === undefined ||
          x.delivery === "steer" ||
          x.delivery === "queue" ||
          x.delivery === "interrupt")
      );
    case "runCommand":
      return isNonEmptyString(x.name) && (x.text === undefined || typeof x.text === "string");
    case "attachSkill":
      return isNonEmptyString(x.skillID);
    case "openCatalog":
      return isCatalogTab(x.what);
    case "attachAgent":
      return isNonEmptyString(x.name);
    case "catalogAction":
      return isCatalogAction(x.action);
    case "openSubagent":
    case "stopSubagent":
      return isNonEmptyString(x.sessionID) && x.sessionID.startsWith("ses");
    case "editResend":
      return typeof x.text === "string";
    case "selectModel":
      return x.model === null || isModelRef(x.model);
    case "setPermissionMode":
      return x.mode === "ask" || x.mode === "auto" || x.mode === "bypass";
    case "approvePermission":
      return (
        isNonEmptyString(x.sessionID) &&
        isNonEmptyString(x.requestID) &&
        (x.reply === "once" || x.reply === "always" || x.reply === "reject")
      );
    case "answerQuestion":
      return (
        isNonEmptyString(x.sessionID) &&
        isNonEmptyString(x.requestID) &&
        Array.isArray(x.answers) &&
        x.answers.every((a) => Array.isArray(a) && a.every(isNonEmptyString))
      );
    case "copyText":
      return typeof x.text === "string";
    case "insertAtCursor":
      return (
        typeof x.text === "string" && (x.language === undefined || typeof x.language === "string")
      );
    case "openCodeFile":
      return typeof x.code === "string" && isNonEmptyString(x.language);
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Defensive decoding (webview side, incoming extension messages)
// ---------------------------------------------------------------------------

function isModelChoice(x: unknown): x is ModelChoice {
  return (
    isRecord(x) &&
    isModelRef(x.ref) &&
    isNonEmptyString(x.label) &&
    (x.variants === undefined ||
      (Array.isArray(x.variants) && x.variants.every(isNonEmptyString))) &&
    (x.context === undefined || (typeof x.context === "number" && x.context > 0)) &&
    (x.vision === undefined || typeof x.vision === "boolean") &&
    (x.released === undefined || (typeof x.released === "number" && x.released >= 0))
  );
}

function isChatUsage(x: unknown): x is ChatUsage {
  return (
    isRecord(x) &&
    typeof x.contextUsed === "number" &&
    x.contextUsed >= 0 &&
    (x.contextTotal === undefined || (typeof x.contextTotal === "number" && x.contextTotal > 0)) &&
    typeof x.sessionTokens === "number" &&
    x.sessionTokens >= 0 &&
    typeof x.sessionCost === "number" &&
    x.sessionCost >= 0
  );
}

const MCP_OPS: ReadonlySet<string> = new Set([
  "connect",
  "disconnect",
  "enable",
  "disable",
  "remove",
  "auth",
  "openConfig",
  "showBrowser",
  "hideBrowser"
]);

const MCP_STATUS: ReadonlySet<string> = new Set([
  "connected",
  "pending",
  "disabled",
  "failed",
  "needs_auth",
  "unknown"
]);

function isCatalogTab(x: unknown): x is CatalogTab {
  return (
    x === "skills" ||
    x === "mcp" ||
    x === "agents" ||
    x === "permissions" ||
    x === "stats" ||
    x === "providers" ||
    x === "instructions"
  );
}

function isGitBranch(x: unknown): x is GitBranchView {
  return (
    isRecord(x) &&
    (x.current === undefined || isNonEmptyString(x.current)) &&
    (x.default === undefined || isNonEmptyString(x.default))
  );
}

/** Worktree name = folder name: letters, digits, . _ - (no path). */
export const WORKTREE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

function isWorktreeName(x: unknown): x is string {
  return typeof x === "string" && WORKTREE_NAME.test(x) && !x.includes("..");
}

/** Server pattern of instruction entry keys (live 2.4.3: 400 otherwise). */
export const RULE_KEY = /^[a-z0-9][a-z0-9._-]*$/;

function isRuleKey(x: unknown): x is string {
  return typeof x === "string" && x.length <= 64 && RULE_KEY.test(x);
}

function isProviderMethodView(x: unknown): x is ProviderMethodView {
  if (!isRecord(x)) return false;
  if (x.kind === "key") return isOptString(x.label);
  if (x.kind === "oauth") return isNonEmptyString(x.id) && typeof x.label === "string";
  return x.kind === "terminal" && typeof x.label === "string";
}

function isProviderView(x: unknown): x is ProviderView {
  return (
    isRecord(x) &&
    isNonEmptyString(x.id) &&
    typeof x.name === "string" &&
    typeof x.hasModels === "boolean" &&
    Array.isArray(x.envNames) &&
    x.envNames.every((n) => typeof n === "string") &&
    Array.isArray(x.methods) &&
    x.methods.every(isProviderMethodView) &&
    Array.isArray(x.credentials) &&
    x.credentials.every(
      (c) =>
        isRecord(c) &&
        isNonEmptyString(c.id) &&
        typeof c.label === "string" &&
        typeof c.method === "string" &&
        isOptString(c.needsAuth) &&
        (c.active === undefined || typeof c.active === "boolean")
    )
  );
}

function isPlanLimitsView(x: unknown): x is PlanLimitsView {
  return (
    isRecord(x) &&
    typeof x.workspace === "string" &&
    typeof x.usageURL === "string" &&
    Array.isArray(x.meters) &&
    x.meters.every(
      (m) =>
        isRecord(m) &&
        (m.period === "rolling" || m.period === "weekly" || m.period === "monthly") &&
        isNum(m.percent) &&
        typeof m.limited === "boolean" &&
        isNum(m.resetsAt)
    ) &&
    Array.isArray(x.budgets) &&
    x.budgets.every(
      (b) =>
        isRecord(b) &&
        isNonEmptyString(b.id) &&
        typeof b.label === "string" &&
        isNum(b.spent) &&
        isNum(b.limit) &&
        isNum(b.resetsAt)
    )
  );
}

function isProviderAuthView(x: unknown): x is ProviderAuthView {
  return (
    isRecord(x) &&
    isNonEmptyString(x.providerID) &&
    isNonEmptyString(x.attemptID) &&
    typeof x.url === "string" &&
    typeof x.instructions === "string" &&
    (x.mode === "auto" || x.mode === "code") &&
    (x.status === "pending" || x.status === "failed") &&
    isOptString(x.message)
  );
}

function isSessionTotals(x: unknown): x is SessionTotals {
  return isRecord(x) && isNum(x.cost) && isNum(x.tokens);
}

function isStatsRange(x: unknown): x is StatsRange {
  return x === "7d" || x === "30d" || x === "all";
}

function isNum(x: unknown): x is number {
  return typeof x === "number" && Number.isFinite(x);
}

function isSavedPermissionView(x: unknown): x is SavedPermissionView {
  return (
    isRecord(x) &&
    isNonEmptyString(x.id) &&
    typeof x.action === "string" &&
    typeof x.resource === "string" &&
    isNum(x.updatedAt)
  );
}

function isStatsView(x: unknown): x is StatsView {
  if (!isRecord(x) || !isStatsRange(x.range)) return false;
  for (const k of [
    "from",
    "to",
    "sessions",
    "subagents",
    "prompts",
    "steps",
    "activeDays",
    "streak",
    "cost"
  ] as const) {
    if (!isNum(x[k])) return false;
  }
  return (
    isRecord(x.tokens) &&
    Array.isArray(x.activity) &&
    isRecord(x.tools) &&
    Array.isArray(x.tools.usage) &&
    Array.isArray(x.models)
  );
}

function isAgentView(x: unknown): x is AgentView {
  return (
    isRecord(x) &&
    isNonEmptyString(x.id) &&
    isNonEmptyString(x.name) &&
    isOptString(x.description) &&
    (x.mode === "primary" || x.mode === "subagent" || x.mode === "all") &&
    (x.scope === undefined || isScope(x.scope))
  );
}

function isScope(x: unknown): x is "project" | "global" {
  return x === "project" || x === "global";
}

function isOptString(x: unknown): boolean {
  return x === undefined || typeof x === "string";
}

function isCatalogAction(x: unknown): x is CatalogAction {
  if (!isRecord(x)) return false;
  switch (x.kind) {
    case "openSkillFile":
    case "useAgent":
    case "openAgentFile":
    case "deletePermission":
      return isNonEmptyString(x.id);
    case "statsRange":
      return isStatsRange(x.range);
    case "providerKey":
      return isNonEmptyString(x.providerID) && isNonEmptyString(x.key) && isOptString(x.label);
    case "providerActivate":
      return isNonEmptyString(x.credentialID);
    case "rulePut":
      return (
        isRuleKey(x.key) &&
        typeof x.text === "string" &&
        (x.json === undefined || typeof x.json === "boolean")
      );
    case "ruleDelete":
      return isRuleKey(x.key);
    case "providerOAuth":
      return isNonEmptyString(x.providerID) && isNonEmptyString(x.methodID);
    case "providerOAuthCode":
      return (
        isNonEmptyString(x.providerID) && isNonEmptyString(x.attemptID) && isNonEmptyString(x.code)
      );
    case "providerOAuthCancel":
      return isNonEmptyString(x.providerID) && isNonEmptyString(x.attemptID);
    case "providerDisconnect":
      return isNonEmptyString(x.credentialID);
    case "providerTerminal":
      return true;
    case "installSkill":
    case "installAgent":
      return isNonEmptyString(x.id) && isScope(x.scope);
    case "createAgent":
      return (
        isNonEmptyString(x.name) &&
        isNonEmptyString(x.description) &&
        (x.mode === "primary" || x.mode === "subagent") &&
        typeof x.prompt === "string" &&
        isScope(x.scope) &&
        (x.how === "template" || x.how === "agent")
      );
    case "createSkill":
      return (
        isNonEmptyString(x.name) &&
        isNonEmptyString(x.description) &&
        isScope(x.scope) &&
        (x.mode === "template" || x.mode === "agent")
      );
    case "mcp":
      return isNonEmptyString(x.name) && typeof x.op === "string" && MCP_OPS.has(x.op);
    case "addMcp":
      return (
        isNonEmptyString(x.name) &&
        isScope(x.scope) &&
        isOptString(x.preset) &&
        isOptString(x.command) &&
        isOptString(x.url) &&
        (isNonEmptyString(x.preset) || isNonEmptyString(x.command) || isNonEmptyString(x.url))
      );
    default:
      return false;
  }
}

function isMcpServerView(x: unknown): x is McpServerView {
  return (
    isRecord(x) &&
    isNonEmptyString(x.name) &&
    typeof x.status === "string" &&
    MCP_STATUS.has(x.status) &&
    isOptString(x.error) &&
    (x.scope === undefined || isScope(x.scope)) &&
    (x.disabled === undefined || typeof x.disabled === "boolean") &&
    (x.browser === undefined || x.browser === "headless" || x.browser === "visible")
  );
}

function isMcpPresetView(x: unknown): x is McpPresetView {
  return (
    isRecord(x) &&
    isNonEmptyString(x.id) &&
    isNonEmptyString(x.title) &&
    (x.kind === "local" || x.kind === "remote") &&
    (x.signIn === undefined || typeof x.signIn === "boolean")
  );
}

function isLibrarySkillView(x: unknown): x is LibrarySkillView {
  return isRecord(x) && isNonEmptyString(x.id) && typeof x.description === "string";
}

function isLibraryAgentView(x: unknown): x is LibraryAgentView {
  return (
    isRecord(x) &&
    isNonEmptyString(x.id) &&
    typeof x.description === "string" &&
    (x.mode === "primary" || x.mode === "subagent") &&
    (x.readOnly === undefined || typeof x.readOnly === "boolean")
  );
}

function isCatalogData(x: unknown): x is CatalogData {
  if (!isRecord(x) || !isCatalogTab(x.what)) return false;
  if (x.agents !== undefined && !(Array.isArray(x.agents) && x.agents.every(isAgentView))) {
    return false;
  }
  if (!isOptString(x.currentAgent)) return false;
  if (
    x.savedPermissions !== undefined &&
    !(Array.isArray(x.savedPermissions) && x.savedPermissions.every(isSavedPermissionView))
  ) {
    return false;
  }
  if (x.stats !== undefined && !isStatsView(x.stats)) return false;
  if (
    x.providers !== undefined &&
    !(Array.isArray(x.providers) && x.providers.every(isProviderView))
  ) {
    return false;
  }
  if (x.providerAuth !== undefined && !isProviderAuthView(x.providerAuth)) return false;
  if (x.planLimits !== undefined && !isPlanLimitsView(x.planLimits)) return false;
  if (
    x.rules !== undefined &&
    !(
      Array.isArray(x.rules) &&
      x.rules.every(
        (r) =>
          isRecord(r) &&
          isNonEmptyString(r.key) &&
          typeof r.text === "string" &&
          typeof r.json === "boolean"
      )
    )
  ) {
    return false;
  }
  if (typeof x.hasWorkspace !== "boolean" || !isOptString(x.busy)) return false;
  if (x.skills !== undefined && !(Array.isArray(x.skills) && x.skills.every(isSkillItem))) {
    return false;
  }
  if (x.mcp !== undefined && !(Array.isArray(x.mcp) && x.mcp.every(isMcpServerView))) {
    return false;
  }
  if (x.presets !== undefined && !(Array.isArray(x.presets) && x.presets.every(isMcpPresetView))) {
    return false;
  }
  if (
    x.skillLibrary !== undefined &&
    !(Array.isArray(x.skillLibrary) && x.skillLibrary.every(isLibrarySkillView))
  ) {
    return false;
  }
  if (
    x.agentLibrary !== undefined &&
    !(Array.isArray(x.agentLibrary) && x.agentLibrary.every(isLibraryAgentView))
  ) {
    return false;
  }
  if (x.notice !== undefined) {
    const n = x.notice;
    if (!isRecord(n) || typeof n.text !== "string" || (n.kind !== "info" && n.kind !== "error")) {
      return false;
    }
  }
  return true;
}

function isSkillItem(x: unknown): x is SkillItem {
  return (
    isRecord(x) &&
    isNonEmptyString(x.id) &&
    isNonEmptyString(x.name) &&
    (x.description === undefined || typeof x.description === "string") &&
    (x.scope === "project" || x.scope === "user" || x.scope === "builtin") &&
    (x.path === undefined || typeof x.path === "string")
  );
}

function isCommandItem(x: unknown): x is CommandItem {
  return (
    isRecord(x) &&
    isNonEmptyString(x.name) &&
    (x.description === undefined || typeof x.description === "string")
  );
}

export function isExtensionMessage(x: unknown): x is ExtensionToWebview {
  if (!isRecord(x)) return false;
  const t = x.type;
  switch (t) {
    case "connection":
      return (
        x.status === "connected" ||
        x.status === "connecting" ||
        x.status === "disconnected" ||
        x.status === "auth-error" ||
        x.status === "unreachable"
      );
    case "setupIssue":
      return x.issue === null || isSetupIssue(x.issue);
    case "features":
      return typeof x.todo === "boolean";
    case "openSearch":
    case "openWorktreeModal":
    case "openJobs":
    case "openAutomations":
      return Object.keys(x).length === 1;
    case "automations":
      return (
        Array.isArray(x.items) &&
        x.items.every(isAutomationView) &&
        Array.isArray(x.agents) &&
        x.agents.every(isNonEmptyString) &&
        (x.error === undefined || typeof x.error === "string") &&
        (x.serverLifetime === undefined || x.serverLifetime === "window")
      );
    case "automationCreated":
      return typeof x.ok === "boolean" && (x.error === undefined || typeof x.error === "string");
    case "jobs":
      return Array.isArray(x.jobs) && x.jobs.every(isJobView);
    case "sessionChanges":
      return (
        typeof x.sessionID === "string" &&
        Array.isArray(x.files) &&
        x.files.every(isRevertFile) &&
        (x.loading === undefined || typeof x.loading === "boolean") &&
        (x.error === undefined || typeof x.error === "string")
      );
    case "subagentStatus":
      return (
        isRecord(x.statuses) &&
        Object.values(x.statuses).every((v) => typeof v === "string" && SUBAGENT_STATUSES.has(v))
      );
    case "sessionList":
      return (
        Array.isArray(x.sessions) &&
        (x.activeID === null || typeof x.activeID === "string") &&
        isSessionScope(x.scope) &&
        typeof x.projectAvailable === "boolean"
      );
    case "chatState":
      return (
        typeof x.sessionID === "string" &&
        Array.isArray(x.messages) &&
        typeof x.busy === "boolean" &&
        Array.isArray(x.attachments) &&
        Array.isArray(x.permissions) &&
        Array.isArray(x.questions) &&
        (x.model === null || isModelRef(x.model)) &&
        Array.isArray(x.models) &&
        x.models.every(isModelChoice) &&
        (x.permissionMode === "ask" ||
          x.permissionMode === "auto" ||
          x.permissionMode === "bypass") &&
        (x.agent === undefined || typeof x.agent === "string") &&
        (x.usage === undefined || isChatUsage(x.usage)) &&
        (x.totals === undefined || isSessionTotals(x.totals)) &&
        (x.branch === undefined || isGitBranch(x.branch)) &&
        (x.draft === undefined || typeof x.draft === "string")
      );
    case "promptHistory":
      return Array.isArray(x.items) && x.items.every((i) => typeof i === "string");
    case "messageAdded":
    case "messageUpdated":
      return isNonEmptyString(x.sessionID) && isRecord(x.message) && isNonEmptyString(x.message.id);
    case "textDelta":
      return (
        isNonEmptyString(x.sessionID) &&
        isNonEmptyString(x.messageID) &&
        isNonEmptyString(x.partID) &&
        typeof x.delta === "string"
      );
    case "partUpdated":
      return isNonEmptyString(x.sessionID) && isNonEmptyString(x.messageID) && isRecord(x.part);
    case "messageRemoved":
      return isNonEmptyString(x.sessionID) && isNonEmptyString(x.messageID);
    case "busyChanged":
      return isNonEmptyString(x.sessionID) && typeof x.busy === "boolean";
    case "permissionRequested":
      return (
        isNonEmptyString(x.sessionID) && isRecord(x.permission) && isNonEmptyString(x.permission.id)
      );
    case "permissionResolved":
      return (
        isNonEmptyString(x.sessionID) &&
        isNonEmptyString(x.requestID) &&
        (x.reply === "once" || x.reply === "always" || x.reply === "reject")
      );
    case "questionRequested":
      return (
        isNonEmptyString(x.sessionID) && isRecord(x.question) && isNonEmptyString(x.question.id)
      );
    case "questionResolved":
      return isNonEmptyString(x.sessionID) && isNonEmptyString(x.requestID);
    case "errorBanner":
      return isNonEmptyString(x.sessionID) && (x.error === null || isRecord(x.error));
    case "attachments":
      return (
        typeof x.sessionID === "string" &&
        Array.isArray(x.attachments) &&
        x.attachments.every(isAttachmentRef)
      );
    case "modelChanged":
      return (
        (x.model === null || isModelRef(x.model)) &&
        Array.isArray(x.models) &&
        x.models.every(isModelChoice)
      );
    case "commands":
      return Array.isArray(x.commands) && x.commands.every(isCommandItem);
    case "skills":
      return Array.isArray(x.skills) && x.skills.every(isSkillItem);
    case "catalog":
      return isCatalogData(x.data);
    case "showCatalog":
      return isCatalogTab(x.what);
    case "revertChanged":
      return (
        isNonEmptyString(x.sessionID) &&
        (x.revert === null ||
          (isRecord(x.revert) &&
            isNonEmptyString(x.revert.messageID) &&
            Array.isArray(x.revert.files)))
      );
    case "focusInput":
      return Object.keys(x).length === 1;
    case "setInput":
      return typeof x.text === "string";
    case "suggestion":
      return isNonEmptyString(x.sessionID) && isNonEmptyString(x.text);
    case "chatTabs":
      return (
        isNonEmptyString(x.activeId) &&
        Array.isArray(x.tabs) &&
        x.tabs.every(
          (t) =>
            isRecord(t) &&
            isNonEmptyString(t.id) &&
            (t.sessionID === null || isNonEmptyString(t.sessionID))
        )
      );
    case "toast":
      return typeof x.text === "string" && (x.kind === "info" || x.kind === "error");
    case "sessionTotals":
      return isNonEmptyString(x.sessionID) && isSessionTotals(x.totals);
    case "catalogStale":
      return isCatalogTab(x.what);
    case "worktreeDirty":
      return isNonEmptyString(x.directory);
    case "gitBranch":
      return x.branch === undefined || isGitBranch(x.branch);
    case "branches":
      return Array.isArray(x.branches) && x.branches.every(isNonEmptyString);
    default:
      return false;
  }
}
