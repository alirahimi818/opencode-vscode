/**
 * Chat app of the webview: mirror of the chat state, renders the DOM regions;
 * all server communication goes to the extension via the postMessage protocol
 * (WebviewToExtension).
 */
import type {
  AttachmentRef,
  ChatErrorView,
  ChatMessageView,
  ChatPart,
  CommandItem,
  ConnectionStatus,
  ModelChoice,
  ModelRef,
  PanelTabInfo,
  PermissionCard,
  QuestionCard,
  SessionScope,
  SessionSummary,
  SkillItem,
  RevertFile,
  RevertView,
  JobView,
  SendDelivery,
  SetupAction,
  SetupIssue,
  SubagentStatus,
  ToolFileDiff,
  SubagentResult,
  CompactionView,
  SessionTotals,
  AutomationCallView,
  QuestionItem,
  TodoItem,
  WebviewToExtension,
  WorktreeView,
  GitBranchView
} from "../protocol";
import { WORKTREE_NAME } from "../protocol";

/** Tools the server can move to the background (live verified: shell). */
const BACKGROUND_TOOLS = new Set(["shell", "bash"]);

/** Default name for a new worktree chat (local time): `wt-YYYYMMDD-HHMM`. */
function defaultWorktreeName(): string {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, "0");
  return `wt-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** Existing branch → valid worktree name (`feature/x` → `feature-x`). */
function branchToWorktreeName(branch: string): string {
  return branch
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/\.+$/, "")
    .slice(0, 63);
}

/** Entry of the "/" menu: server command, skill, or management action. */
type SlashEntry =
  | { kind: "command"; name: string; description?: string }
  | { kind: "skill"; name: string; id: string; description?: string }
  | { kind: "manageSkills"; name: string };
import { isExtensionMessage } from "../protocol";
import { CatalogModal } from "./catalogModal";
import { AutomationModal, describeTrigger } from "./automationModal";
import { markdownToPlainText } from "./plainText";
import { usageFor } from "../usage";
import { PERMISSION_MODES, type PermissionMode } from "../chat/permissionMode";
import { t, type Locale } from "../i18n";
import { textDirectionOf } from "../uiDirection";
import {
  decorateCodeBlocks,
  decorateTables,
  el,
  formatCost,
  formatCount,
  formatRelative,
  formatTimestamp,
  formatUsage,
  GAUGE_CIRCUMFERENCE,
  icon,
  iconButton,
  copyButton,
  setMarkdown,
  ringGauge,
  tooltipWrap,
  type IconName
} from "./render";

/**
 * Entries of the mode menu: the three permission modes plus the plan agent.
 * The order is fixed – the indices carry semantics (plan last).
 */
type ModeMenuItem = PermissionMode | "plan";

const MODE_ITEMS: readonly ModeMenuItem[] = ["ask", "auto", "bypass", "plan"];

export interface WebviewApi {
  postMessage(message: WebviewToExtension): void;
  onDidReceiveMessage(listener: (message: unknown) => void): { dispose(): void };
}

interface Toast {
  id: number;
  text: string;
  kind: "info" | "error";
}

interface WebviewState {
  status: ConnectionStatus;
  statusDetail?: string;
  sessions: SessionSummary[];
  activeSessionID: string | null;
  sessionScope: SessionScope;
  /** False without a workspace folder: toggle hidden. */
  projectAvailable: boolean;
  model: ModelRef | null;
  models: ModelChoice[];
  /** Permission mode of the own session (default "ask"). */
  permissionMode: PermissionMode;
  /** Current agent of the session (server truth); "plan" = plan mode. */
  agent?: string;
  /** Pending rewind of the session (bar + dimmed messages). */
  revert?: RevertView;
  /** The open chat runs in a git worktree. */
  worktree?: WorktreeView;
  /** Git branch of the open chat's folder (absent = no git / detached). */
  branch?: GitBranchView;
  /** Available slash commands of the server (command menu of the input). */
  commands: CommandItem[];
  /** Skills of the server (in the "/" menu; selecting one attaches a skill chip). */
  skills: SkillItem[];
  busy: boolean;
  loading: boolean;
  messages: ChatMessageView[];
  attachments: AttachmentRef[];
  permissions: PermissionCard[];
  questions: QuestionCard[];
  errorBanner: ChatErrorView | null;
  /** Setup state (CLI missing, service starting, no model, …). */
  setupIssue: SetupIssue | null;
  toasts: Toast[];
  /** Chat tabs of the panel (only populated in the panel webview). */
  tabs: PanelTabInfo[];
  activeTabId: string | null;
}

/** Last segment of a folder path ("/a/b/proj" → "proj"); undefined without a path. */
export function folderName(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const parts = path.split(/[\\/]+/).filter((p) => p.length > 0);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

function statusLabel(locale: Locale, s: ConnectionStatus): string {
  switch (s) {
    case "connected":
      return t(locale, "webStatusConnected");
    case "connecting":
      return t(locale, "webStatusConnecting");
    case "disconnected":
      return t(locale, "webStatusDisconnected");
    case "auth-error":
      return t(locale, "webStatusAuthError");
    case "unreachable":
      return t(locale, "webStatusUnreachable");
  }
}

function suggestions(locale: Locale): string[] {
  return [
    t(locale, "suggestionExplain"),
    t(locale, "suggestionImprove"),
    t(locale, "suggestionTest")
  ];
}

/** Upper limit for images attached via clipboard. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** Upper limit for files from the system file dialog (20 MB per file). */
const MAX_LOCAL_FILE_BYTES = 20 * 1024 * 1024;

/** Pasted text longer than this is attached as a temp file instead of being typed into the input. */
const PASTE_TEXT_TO_FILE_CHARS = 2000;

/** Whether pasted text is large enough to become a temp-file attachment. */
export function isLargePastedText(text: string): boolean {
  return text.trim().length > PASTE_TEXT_TO_FILE_CHARS;
}

/** Maximum characters a quoted message may bring into the prompt. */
const QUOTE_MAX_CHARS = 2000;

/**
 * Markdown blockquote for a quoted message: every line is prefixed with
 * `> `, empty lines become a bare `>`. Longer quotes are cut at a line
 * boundary and ended with an ellipsis line.
 */
export function quoteToBlock(text: string, maxChars = QUOTE_MAX_CHARS): string {
  let body = text.trim();
  if (body.length > maxChars) {
    const cut = body.slice(0, maxChars);
    const nl = cut.lastIndexOf("\n");
    body = (nl > cut.length - 300 ? cut.slice(0, nl) : cut) + "\n…";
  }
  return body
    .split("\n")
    .map((l) => (l === "" ? ">" : `> ${l}`))
    .join("\n");
}

/** `.spin` rotation period (webview.css `oc-rotate`). */
const SPIN_MS = 800;

/**
 * Spinner whose rotation follows the clock: a spinner rebuilt by a re-render
 * continues where the old one was instead of jumping back to the start.
 */
function spinner(): HTMLElement {
  const s = el("span", "spin");
  s.style.animationDelay = `-${Math.round(performance.now() % SPIN_MS)}ms`;
  return s;
}

export class ChatApp {
  private readonly api: WebviewApi;
  private readonly state: WebviewState = {
    status: "connecting",
    sessions: [],
    activeSessionID: null,
    sessionScope: "project",
    projectAvailable: false,
    model: null,
    models: [],
    permissionMode: "ask",
    commands: [],
    skills: [],
    busy: false,
    loading: true,
    messages: [],
    attachments: [],
    permissions: [],
    questions: [],
    errorBanner: null,
    setupIssue: null,
    toasts: [],
    tabs: [],
    activeTabId: null
  };

  private root: HTMLElement | null = null;
  private revertBar!: HTMLElement;
  /** "/" button of the action row (counts toward the menu for outside clicks). */
  private slashBtn!: HTMLButtonElement;
  /** Shared mousedown listener: closes the "/" menu and chat list on outside click. */
  private outsidePointer: ((e: MouseEvent) => void) | null = null;
  /** Subagent cards → associated tool part (for status updates). */
  private readonly subagentCards = new WeakMap<HTMLElement, ChatPart>();
  /** Expanded/collapsed tool, shell, and thinking rows (part ID → open); survives re-render (rule: "open while it runs"). */
  private readonly partOpen = new Map<string, boolean>();
  /** Background tasks (jobs) from the extension. */
  private jobs: JobView[] = [];
  private jobsModal: HTMLElement | null = null;
  private jobsTimer: ReturnType<typeof setInterval> | null = null;
  /** List area of the open jobs modal (the frame with title and × stays). */
  private jobsBody: HTMLElement | null = null;
  /** What the list was last built from – unchanged → only the times tick. */
  private jobsSignature = "";
  /** Mouse button held in the modal: rebuild after release (no lost clicks). */
  private jobsPressed = false;
  private jobsPending = false;
  /** "Finished" section expanded; subagents with expanded commands. */
  private jobsShowFinished = false;
  private readonly jobsExpanded = new Set<string>();
  /** Floating bar above the input field (background + task list). */
  private floatBar!: HTMLElement;
  /** Task list in the floating bar, expanded by click. */
  private todoPopOpen = false;
  private todoPopOutside: ((e: MouseEvent) => void) | null = null;
  /** Last rendered content of the floating bar. */
  private floatBarSignature = "";
  /** Status of the subagents (child session → status) from the extension. */
  private subagentStatus: Record<string, SubagentStatus> = {};
  private catalog: CatalogModal | null = null;
  /** Scheduled prompts (modal + header badge). */
  private automations: AutomationModal | null = null;
  private automationBtn!: HTMLButtonElement;
  private automationBadge!: HTMLElement;
  private headerStatus!: HTMLElement;
  private headerTitle!: HTMLElement;
  private modelPill!: HTMLButtonElement;
  private modelMenu!: HTMLElement;
  private modelMenuOpen = false;
  /** Highlighted entry of the model menu (-1 = none). */
  private modelMenuIndex = -1;
  private modelOutsideClick: ((e: MouseEvent) => void) | null = null;
  private modePill!: HTMLButtonElement;
  private modeMenu!: HTMLElement;
  private modeMenuOpen = false;
  /** Highlighted entry of the mode menu (-1 = none). */
  private modeMenuIndex = -1;
  private modeOutsideClick: ((e: MouseEvent) => void) | null = null;
  /** Re-positioning of the mode menu on resize (e.g. dragging the sidebar). */
  private modeMenuResize: (() => void) | null = null;
  private sessionPanel!: HTMLElement;
  /** Search in the chat (Ctrl+F): bar, hits (mark elements), current index. */
  private searchToggle!: HTMLElement;
  private searchBar!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchCount!: HTMLElement;
  private searchHits: HTMLElement[] = [];
  private searchIndex = -1;
  private findTimer: ReturnType<typeof setTimeout> | null = null;
  /** Also search in thinking (reasoning)? Remembered in the webview (localStorage). */
  private searchThinking = loadSearchThinking();
  private searchThinkingBtn!: HTMLElement;
  /** Changes panel (files this chat has changed). */
  private changesPanel!: HTMLElement;
  /** Menu item "Task list" (experimental.todo); undefined state = hidden. */
  private todoItem!: HTMLElement;
  private todoEnabled: boolean | undefined;
  private changesToggle!: HTMLElement;
  private worktreeChip!: HTMLButtonElement;
  /** Header button (next to "new chat"): new chat in a worktree (modal). */
  private worktreeNewBtn!: HTMLButtonElement;
  private branchChip!: HTMLElement;
  /** Branch names for the worktree modal (`branches`, loaded when it opens). */
  private branchList?: HTMLDataListElement;
  private branchNames: string[] = [];
  private worktreeToggle!: HTMLButtonElement;
  /** Worktree modal (rebuilt on every open, hidden while closed). */
  private worktreeModal: HTMLElement | null = null;
  private worktreeNameInput!: HTMLInputElement;
  private worktreeBranchInput!: HTMLInputElement;
  private worktreeCreateBtn!: HTMLButtonElement;
  private worktreeError: HTMLElement | null = null;
  /** The generated name currently prefilled (branch sync only while default). */
  private worktreeDefaultName = "";
  /** Worktree whose removal needs force (server: uncommitted changes). */
  private dirtyWorktree: string | null = null;
  /** Server totals per session (`session.usage.updated`, cumulative). */
  private readonly totals = new Map<string, SessionTotals>();
  private changes: {
    sessionID: string;
    files: RevertFile[];
    loading: boolean;
    error?: string;
  } | null = null;
  private tabStrip!: HTMLElement;
  private sessionsToggle!: HTMLElement;
  private sessionSearch!: HTMLInputElement;
  private sessionScopeBar!: HTMLElement;
  private sessionList!: HTMLElement;
  private bannerEl!: HTMLElement;
  private messagesEl!: HTMLElement;
  /** Sticky copy of the latest user message scrolled past the top edge. */
  private pinnedEl!: HTMLElement;
  private pinnedKey = "";
  private pinnedExpanded = false;
  private cardsEl!: HTMLElement;
  private jumpBtn!: HTMLButtonElement;
  private chipsEl!: HTMLElement;
  /** Composer box (position:relative, anchor of the pick menus). */
  private composer!: HTMLDivElement;
  private input!: HTMLTextAreaElement;
  /** Draft per chat: key of the chat whose draft is in the field ("" = new chat, undefined = none loaded). */
  private draftKey: string | undefined;
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  /** Follow-up prompt suggestion (composer placeholder; null = none). */
  private suggestion: string | null = null;
  /** Regular placeholder (the suggestion replaces it while it is shown). */
  private basePlaceholder = "";
  /** Prompt history of the project (newest first) from the extension. */
  private projectHistory: string[] = [];
  /** ↑/↓ history: position (-1 = own draft), list, and stashed draft. */
  private historyIndex = -1;
  private historyList: string[] = [];
  private historyStash = "";
  private historyNavigating = false;
  private fileInput!: HTMLInputElement;
  private sendBtn!: HTMLButtonElement;
  /** Context menu of the send button (delivery mode). */
  private sendMenu!: HTMLElement;
  private sendMenuOutside: ((e: MouseEvent) => void) | null = null;
  private slashMenu!: HTMLElement;
  private editHint!: HTMLElement;
  /** Quote bar above the composer: the message/selection the next prompt replies to. */
  private replyBar!: HTMLElement;
  /** Active quote; null = not replying. */
  private replyQuote: { name: string; text: string } | null = null;
  /** Floating "reply to selection" button shown above a text selection in the chat. */
  private selReplyBtn!: HTMLButtonElement;
  /** Session usage row above the message area (tokens + cost). */
  private usageRow!: HTMLElement;
  private usageText!: HTMLElement;
  /** Content of the usage tooltip (hover): detail rows, rebuilt per render. */
  private usageDetail!: HTMLElement;
  /** Ring gauge wrapper (trigger + tooltip) in the composer action row. */
  private contextTipWrap!: HTMLElement;
  /** Ring gauge as tooltip trigger (role="meter", icon size). */
  private contextRing!: HTMLButtonElement;
  /** Progress circle of the gauge (dashoffset = utilization). */
  private ringProgress!: SVGCircleElement;
  /** Content of the context tooltip (hover): detail rows + compact. */
  private contextDetail!: HTMLElement;
  /** Compact button, only lives in the context tooltip (hover). */
  private compactBtn!: HTMLButtonElement;
  private toastsEl!: HTMLElement;
  private settingsBtn!: HTMLElement;
  private settingsMenu!: HTMLElement;
  private settingsWrap!: HTMLElement;
  private settingsOutsideClick: ((e: MouseEvent) => void) | null = null;
  /** Fullscreen view for message images; built on first click. */
  private lightboxEl: HTMLDivElement | null = null;

  private readonly messageEls = new Map<string, HTMLElement>();
  /** Long chats: only the last `renderLimit` messages in the DOM (Markdown is expensive); "Earlier messages" loads more in blocks, switching chats resets. */
  private renderLimit = INITIAL_RENDER_LIMIT;
  /** Messages last rendered by the "latest message" actions. */
  private readonly lastFlagged = new Set<string>();
  private readonly dirty = new Set<string>();
  private rafQueued = false;
  private autoScroll = true;
  private editResendMode = false;
  /** Active entry of the command menu (-1 = none). */
  private slashIndex = -1;
  /** Menu opened via the "/" button: filtering then also works without a "/" at the field start, so the click alone opens the menu. */
  private slashForced = false;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private toastSeq = 0;
  private disposed = false;

  constructor(
    api: WebviewApi,
    private readonly locale: Locale = "de"
  ) {
    this.api = api;
  }

  start(root: HTMLElement): void {
    this.root = root;
    this.buildDom();
    this.catalog = new CatalogModal(root, this.locale, (m) => this.post(m));
    this.automations = new AutomationModal(
      root,
      this.locale,
      (m) => this.post(m),
      () => this.state.activeSessionID,
      () => this.renderAutomationBadge(),
      (text) => this.insertIntoComposer(text)
    );
    // The badge stays fresh without a timer here: the extension looks for
    // scheduled runs every minute and sends the list to every view.
    this.outsidePointer = (e: MouseEvent) => this.onOutsidePointer(e);
    document.addEventListener("mousedown", this.outsidePointer, true);
    this.installErrorBridge();
    this.api.onDidReceiveMessage((raw) => this.onMessage(raw));
    this.renderAll();
    void this.api.postMessage({ type: "ready" });
    this.input.focus();
  }

  /** Forwards unhandled webview errors (exceptions, unhandled promises) to the extension's diagnostics logs – in the VS Code window they would be invisible. */
  private installErrorBridge(): void {
    window.addEventListener("error", (event: ErrorEvent) => {
      const ev = event as ErrorEvent & { lineNumber?: number };
      // event.message already carries the "Uncaught" prefix for script errors.
      const base = ev.message || "Unbekannter Fehler";
      const loc = ev.filename && ev.lineNumber ? ` (${ev.filename}:${ev.lineNumber})` : "";
      this.post({ type: "webviewError", message: `${base}${loc}` });
    });
    window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
      const r = event.reason;
      const text = r instanceof Error ? (r.stack ?? r.message) : String(r);
      this.post({ type: "webviewError", message: `Unhandled rejection: ${text}` });
    });
  }

  dispose(): void {
    this.disposed = true;
    this.automations?.close();
    if (this.outsidePointer) {
      document.removeEventListener("mousedown", this.outsidePointer, true);
      this.outsidePointer = null;
    }
    if (this.searchTimer) clearTimeout(this.searchTimer);
    if (this.settingsOutsideClick) {
      document.removeEventListener("click", this.settingsOutsideClick);
      this.settingsOutsideClick = null;
    }
    if (this.modelOutsideClick) {
      document.removeEventListener("click", this.modelOutsideClick);
      this.modelOutsideClick = null;
    }
    if (this.modeMenuResize) {
      window.removeEventListener("resize", this.modeMenuResize);
      this.modeMenuResize = null;
    }
  }

  private buildDom(): void {
    const root = this.root;
    if (!root) return;
    const app = el("div", "chat-app");

    const header = el("header", "chat-header");
    this.sessionsToggle = iconButton("list", t(this.locale, "chatListToggle"), () =>
      this.toggleSessions()
    );
    this.sessionsToggle.setAttribute("aria-expanded", "false");
    this.headerStatus = el("div", "status", "…");
    this.headerStatus.setAttribute("role", "status");
    this.headerTitle = el("div", "header-title");
    const newBtn = iconButton("plus", t(this.locale, "newChatTab"), () =>
      this.post({ type: "newChatTab" })
    );
    // New chat in its own worktree (opens the modal): a sibling of "new
    // chat", so next to it – only with a project.
    this.worktreeNewBtn = iconButton("layers-plus", t(this.locale, "worktreeNew"), () =>
      this.openWorktreeModal()
    );
    this.worktreeNewBtn.hidden = true;
    const editorBtn = iconButton("tab", t(this.locale, "openEditorTab"), () =>
      this.post({ type: "openInEditor" })
    );
    this.changesToggle = iconButton("diff", t(this.locale, "changesTitle"), () =>
      this.toggleChanges()
    );
    this.changesToggle.setAttribute("aria-expanded", "false");
    this.searchToggle = iconButton("search", t(this.locale, "searchToggle"), () =>
      this.searchBar.hidden ? this.openSearch() : this.closeSearch()
    );
    this.searchToggle.setAttribute("aria-expanded", "false");
    // Scheduled prompts: clock with a count of this chat's active schedules.
    this.automationBtn = iconButton("clock", t(this.locale, "autoHeaderButton"), () =>
      this.automations?.open()
    );
    this.automationBtn.classList.add("auto-btn");
    this.automationBadge = el("span", "auto-badge");
    this.automationBadge.hidden = true;
    this.automationBtn.appendChild(this.automationBadge);
    this.buildSettingsMenu();
    header.append(
      this.sessionsToggle,
      this.headerStatus,
      this.headerTitle,
      this.searchToggle,
      this.changesToggle,
      this.automationBtn,
      newBtn,
      this.worktreeNewBtn,
      editorBtn,
      this.settingsWrap
    );

    // Tab strip (only visible in the panel; the extension sends the tabs)
    this.tabStrip = el("div", "tab-strip");
    this.tabStrip.setAttribute("role", "tablist");
    this.tabStrip.setAttribute("aria-label", t(this.locale, "chatTabsLabel"));
    this.tabStrip.hidden = true;

    this.sessionPanel = el("section", "session-panel");
    this.sessionPanel.hidden = true;
    this.sessionPanel.setAttribute("aria-label", t(this.locale, "chatListLabel"));
    this.sessionSearch = document.createElement("input");
    this.sessionSearch.type = "search";
    this.sessionSearch.className = "session-search";
    this.sessionSearch.placeholder = t(this.locale, "searchPlaceholder");
    this.sessionSearch.setAttribute("aria-label", t(this.locale, "searchLabel"));
    this.sessionSearch.addEventListener("input", () => this.onSearchInput());
    this.sessionList = el("ul", "session-list");
    this.sessionList.setAttribute("role", "listbox");
    this.sessionList.setAttribute("aria-label", t(this.locale, "chatsLabel"));
    this.sessionScopeBar = el("div", "session-scope");
    this.sessionScopeBar.setAttribute("role", "group");
    this.sessionScopeBar.setAttribute("aria-label", t(this.locale, "sessionScopeLabel"));
    this.sessionScopeBar.hidden = true;
    const scopes: [
      SessionScope,
      "sessionScopeProject" | "sessionScopeAll" | "sessionScopeArchived"
    ][] = [
      ["project", "sessionScopeProject"],
      ["all", "sessionScopeAll"],
      ["archived", "sessionScopeArchived"]
    ];
    for (const [scope, key] of scopes) {
      const b = el("button", "session-scope-btn", t(this.locale, key));
      b.type = "button";
      b.dataset.scope = scope;
      b.setAttribute("aria-pressed", "false");
      b.addEventListener("click", () => {
        if (this.state.sessionScope === scope) return;
        this.state.sessionScope = scope;
        this.renderSessionScope();
        this.post({ type: "setSessionScope", scope });
      });
      this.sessionScopeBar.appendChild(b);
    }
    this.worktreeToggle = el("button", "session-worktree-new");
    this.worktreeToggle.type = "button";
    this.worktreeToggle.append(
      icon("layers", 13),
      el("span", undefined, t(this.locale, "worktreeNew"))
    );
    this.worktreeToggle.hidden = true;
    this.worktreeToggle.addEventListener("click", () => this.openWorktreeModal());
    this.sessionPanel.append(
      this.sessionSearch,
      this.sessionScopeBar,
      this.worktreeToggle,
      this.sessionList
    );

    this.changesPanel = el("section", "changes-panel");
    this.changesPanel.hidden = true;
    this.changesPanel.setAttribute("aria-label", t(this.locale, "changesTitle"));

    const region = el("div", "message-region");
    // Usage row at the top of the region (chat tokens + cost); the hover tooltip shows the details.
    this.usageRow = el("div", "usage-row");
    this.usageRow.hidden = true;
    this.usageText = el("span", "usage-text");
    this.usageDetail = el("div", "tooltip-content");
    this.usageRow.append(tooltipWrap(this.usageText, this.usageDetail, "down"));
    this.bannerEl = el("div", "banner");
    this.bannerEl.hidden = true;
    this.messagesEl = el("div", "messages");
    this.messagesEl.setAttribute("role", "log");
    this.messagesEl.setAttribute("aria-live", "polite");
    this.messagesEl.addEventListener("scroll", () => this.onScroll());
    this.cardsEl = el("div", "cards");
    // ↓ button; dot = new content while scrolled up.
    this.jumpBtn = el("button", "jump-latest");
    this.jumpBtn.type = "button";
    this.jumpBtn.hidden = true;
    this.jumpBtn.title = t(this.locale, "jumpToLatest");
    this.jumpBtn.setAttribute("aria-label", t(this.locale, "jumpToLatest"));
    this.jumpBtn.append(icon("chevron-down", 16), el("span", "jump-dot"));
    this.jumpBtn.addEventListener("click", () => {
      this.autoScroll = true;
      this.scrollBottom(true);
    });
    this.pinnedEl = el("div", "pinned-user");
    this.pinnedEl.hidden = true;
    this.buildSearchBar();
    region.append(
      this.usageRow,
      this.searchBar,
      this.bannerEl,
      this.messagesEl,
      this.cardsEl,
      this.pinnedEl,
      this.jumpBtn
    );

    const footer = el("footer", "input-area");
    this.editHint = el("div", "edit-hint");
    this.editHint.hidden = true;
    this.replyBar = el("div", "reply-hint");
    this.replyBar.hidden = true;

    // Ring gauge for the used context window; the hover/focus tooltip shows
    // details plus the compact button (server-side summarization),
    // which is only visible in the tooltip. Hidden without a session.
    const gauge = ringGauge();
    this.ringProgress = gauge.progress;
    this.contextRing = el("button", "context-ring", gauge.svg);
    this.contextRing.type = "button";
    this.contextRing.setAttribute("role", "meter");
    // A click must not leave focus behind – otherwise the tooltip stays
    // open via :focus-within when the pointer leaves the trigger.
    this.contextRing.addEventListener("mousedown", (e) => e.preventDefault());
    this.contextDetail = el("div", "tooltip-content");
    this.compactBtn = el("button", "compact-btn");
    this.compactBtn.type = "button";
    this.compactBtn.append(
      icon("compress", 13),
      el("span", "compact-label", t(this.locale, "compactSession"))
    );
    this.compactBtn.addEventListener("click", () => this.post({ type: "compactSession" }));
    this.contextTipWrap = tooltipWrap(this.contextRing, this.contextDetail, "up");
    this.contextTipWrap.hidden = true;

    this.chipsEl = el("div", "chips");

    // The thinking level is a dot selector in the model menu itself.
    this.modelPill = el("button", "model-pill");
    this.modelPill.type = "button";
    this.modelPill.setAttribute("aria-haspopup", "listbox");
    this.modelPill.setAttribute("aria-expanded", "false");
    this.modelPill.setAttribute("aria-label", t(this.locale, "selectModel"));
    this.modelPill.addEventListener("click", () => this.toggleModelMenu());
    this.modelPill.addEventListener("keydown", (e) => this.onModelMenuKey(e));
    this.modelMenu = el("div", "model-menu");
    this.modelMenu.hidden = true;
    this.modelMenu.setAttribute("role", "listbox");
    this.modelMenu.setAttribute("aria-label", t(this.locale, "selectModel"));
    this.modelMenu.addEventListener("keydown", (e) => this.onModelMenuKey(e));

    this.modePill = el("button", "mode-pill");
    this.modePill.type = "button";
    this.modePill.setAttribute("aria-haspopup", "listbox");
    this.modePill.setAttribute("aria-expanded", "false");
    this.modePill.setAttribute("aria-label", t(this.locale, "selectMode"));
    this.modePill.addEventListener("click", () => this.toggleModeMenu());
    this.modePill.addEventListener("keydown", (e) => this.onModeMenuKey(e));
    this.modeMenu = el("div", "mode-menu");
    this.modeMenu.hidden = true;
    this.modeMenu.setAttribute("role", "listbox");
    this.modeMenu.setAttribute("aria-label", t(this.locale, "selectMode"));
    this.modeMenu.addEventListener("keydown", (e) => this.onModeMenuKey(e));

    this.input = document.createElement("textarea");
    this.input.rows = 1;
    this.input.className = "chat-input";
    this.basePlaceholder = t(this.locale, "inputPlaceholder");
    this.input.placeholder = this.basePlaceholder;
    this.input.setAttribute("aria-label", t(this.locale, "inputAriaLabel"));
    this.input.title = t(this.locale, "inputHint");
    this.input.addEventListener("keydown", (e) => this.onInputKey(e));
    this.input.addEventListener("input", () => {
      this.autogrow();
      this.renderSuggestionPlaceholder();
      this.slashIndex = 0;
      // While browsing history (e.g. "/review") do not open the command menu –
      // otherwise ↑/↓/Enter would drive the menu instead of the history.
      if (this.historyNavigating) this.closeSlashMenu();
      else this.updateSlashMenu();
      this.updateComposerDirection();
      // Own input ends history browsing (the text becomes the draft).
      if (!this.historyNavigating) this.historyIndex = -1;
      this.scheduleDraftSave();
      this.renderInput();
    });
    // Save the draft immediately on hiding/closing (reload, tab closed).
    window.addEventListener("pagehide", () => this.flushDraft());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.flushDraft();
    });
    this.input.addEventListener("paste", (e) => this.onPaste(e));

    this.slashMenu = el("div", "slash-menu");
    this.slashMenu.hidden = true;
    this.slashMenu.setAttribute("role", "listbox");
    this.slashMenu.setAttribute("aria-label", t(this.locale, "commandsLabel"));

    this.sendBtn = el("button", "send-btn");
    this.sendBtn.type = "button";
    this.sendBtn.appendChild(icon("send", 15));
    this.sendBtn.setAttribute("aria-label", t(this.locale, "send"));
    this.sendBtn.title = t(this.locale, "send");
    // One button for send and stop: if the agent is working and the input
    // is empty it stops; as soon as there is text it sends again.
    this.sendBtn.addEventListener("click", () => {
      if (this.sendBtn.classList.contains("stop-mode")) this.post({ type: "stop" });
      else this.send();
    });
    this.sendBtn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.toggleSendMenu();
    });
    this.sendMenu = this.buildSendMenu();
    const actionsSpacer = el("div", "composer-spacer");
    const composerActions = el("div", "composer-actions");
    // Hidden file input: opens the webview's native system file dialog
    // (on the user's machine, not in the extension host).
    this.fileInput = document.createElement("input");
    this.fileInput.type = "file";
    this.fileInput.multiple = true;
    this.fileInput.style.display = "none";
    this.fileInput.tabIndex = -1;
    this.fileInput.setAttribute("aria-hidden", "true");
    this.fileInput.addEventListener("change", () => this.onLocalFilesPicked());
    composerActions.appendChild(this.fileInput);
    // Attach (paperclip): files from the system dialog; the active file and
    // the selection are attached automatically – no dedicated buttons for that anymore.
    composerActions.appendChild(
      iconButton("paperclip", t(this.locale, "attachFiles"), () => this.fileInput.click())
    );
    // "/" button: opens the command menu without typing (like a "/" at the field start);
    // a second click closes it.
    this.slashBtn = iconButton("slash", t(this.locale, "openCommands"), () => this.openSlashMenu());
    composerActions.appendChild(this.slashBtn);
    composerActions.appendChild(this.modelPill);
    // Worktree chip: the chat works in its own copy of the project.
    this.worktreeChip = el("button", "worktree-chip");
    this.worktreeChip.type = "button";
    this.worktreeChip.hidden = true;
    this.worktreeChip.addEventListener("click", () => {
      const wt = this.state.worktree;
      if (wt) this.post({ type: "openWorktree", directory: wt.directory });
    });
    composerActions.appendChild(this.worktreeChip);
    // Ring gauge behind the model pill.
    composerActions.appendChild(this.contextTipWrap);
    // Git branch of the chat's folder (display only), right of the gauge.
    this.branchChip = el("span", "branch-chip");
    this.branchChip.hidden = true;
    composerActions.appendChild(this.branchChip);
    composerActions.appendChild(actionsSpacer);
    // Permission mode right next to send: it determines what may happen on send
    // without a confirmation prompt.
    composerActions.appendChild(this.modePill);
    composerActions.appendChild(this.sendBtn);
    const composer = el("div", "composer");
    this.composer = composer;
    // The pick menus (model, permission mode) are children of the composer
    // (position: relative) and float over it like the command menu.
    composer.append(
      this.chipsEl,
      this.slashMenu,
      this.input,
      composerActions,
      this.sendMenu,
      this.modelMenu,
      this.modeMenu
    );
    this.revertBar = el("div", "revert-bar");
    this.revertBar.hidden = true;
    this.revertBar.setAttribute("role", "status");
    this.floatBar = el("div", "float-bar");
    this.floatBar.hidden = true;
    // One row above the input: "working…", background tasks, and the task
    // list side by side (the former separate "working" row is gone).
    footer.append(this.editHint, this.replyBar, this.floatBar, this.revertBar, composer);

    // Floating "reply to selection" button, anchored to the selection rect
    // (position:fixed), shown by mouseup/selectionchange in the chat.
    this.selReplyBtn = iconButton("reply", t(this.locale, "replyToSelection"), () =>
      this.applySelectionReply()
    );
    this.selReplyBtn.classList.add("sel-reply-btn");
    this.selReplyBtn.hidden = true;
    this.messagesEl.addEventListener("scroll", () => this.hideSelectionReply(), true);
    this.messagesEl.addEventListener("mouseup", () => this.updateSelectionReply());
    document.addEventListener("selectionchange", () => this.updateSelectionReply());
    document.addEventListener("mousedown", (e) => {
      if (e.target !== this.selReplyBtn && !this.selReplyBtn.contains(e.target as Node)) {
        this.hideSelectionReply();
      }
    });

    this.toastsEl = el("div", "toasts");
    this.toastsEl.setAttribute("role", "status");

    app.append(
      header,
      this.tabStrip,
      this.sessionPanel,
      this.changesPanel,
      region,
      footer,
      this.toastsEl,
      this.selReplyBtn
    );
    root.append(app);
  }

  /** Settings menu (gear): button at the last header slot so it sits at the right edge (in RTL the CSS `order` moves it to the first right-side position). */
  private buildSettingsMenu(): void {
    this.settingsWrap = el("div", "settings-wrap");
    this.settingsBtn = iconButton("gear", t(this.locale, "settingsLabel"), () =>
      this.toggleSettingsMenu()
    );
    this.settingsBtn.setAttribute("aria-haspopup", "menu");
    this.settingsBtn.setAttribute("aria-expanded", "false");
    this.settingsWrap.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !this.settingsMenu.hidden) {
        e.preventDefault();
        this.closeSettingsMenu();
        this.settingsBtn.focus();
      }
    });

    this.settingsMenu = el("div", "settings-menu");
    this.settingsMenu.hidden = true;
    this.settingsMenu.setAttribute("role", "menu");
    this.settingsMenu.setAttribute("aria-label", t(this.locale, "settingsLabel"));
    const item = (
      iconName: IconName,
      label: string,
      description: string,
      action: () => void
    ): HTMLElement => {
      const row = el("button", "settings-item");
      row.type = "button";
      row.setAttribute("role", "menuitem");
      row.title = description;
      row.appendChild(icon(iconName, 14));
      const text = el("span", "settings-item-text");
      text.appendChild(el("span", "settings-item-label", label));
      text.appendChild(el("span", "settings-item-desc", description));
      row.appendChild(text);
      row.addEventListener("click", () => {
        this.closeSettingsMenu();
        // Focus first, then act: an opened modal keeps focus and returns to
        // the settings button when it closes.
        this.settingsBtn.focus();
        action();
      });
      return row;
    };
    this.settingsMenu.append(
      item("sparkle", t(this.locale, "tabSkills"), t(this.locale, "settingsSkillsDesc"), () =>
        this.catalog?.open("skills")
      ),
      item("chat", t(this.locale, "tabAgents"), t(this.locale, "settingsAgentsDesc"), () =>
        this.catalog?.open("agents")
      ),
      item("plug", t(this.locale, "tabMcp"), t(this.locale, "settingsMcpDesc"), () =>
        this.catalog?.open("mcp")
      ),
      item("list", t(this.locale, "tabRules"), t(this.locale, "settingsRulesDesc"), () =>
        this.catalog?.open("instructions")
      ),
      item("lock", t(this.locale, "tabProviders"), t(this.locale, "settingsProvidersDesc"), () =>
        this.catalog?.open("providers")
      ),
      item(
        "shield",
        t(this.locale, "tabPermissions"),
        t(this.locale, "settingsPermissionsDesc"),
        () => this.catalog?.open("permissions")
      ),
      item("chart", t(this.locale, "tabStats"), t(this.locale, "settingsStatsDesc"), () =>
        this.catalog?.open("stats")
      ),
      (this.todoItem = item("check", t(this.locale, "todoMenuLabel"), "", () => {
        if (this.todoEnabled === undefined) return;
        this.post({ type: "setTodo", enabled: !this.todoEnabled });
      })),
      el("div", "settings-sep"),
      item(
        "refresh",
        t(this.locale, "settingsRestartTitle"),
        t(this.locale, "settingsRestartDesc"),
        () => this.post({ type: "restartServer" })
      ),
      item(
        "link",
        t(this.locale, "settingsReconnectTitle"),
        t(this.locale, "settingsReconnectDesc"),
        () => this.post({ type: "reconnect" })
      ),
      item(
        "terminal",
        t(this.locale, "settingsServerUrlTitle"),
        t(this.locale, "settingsServerUrlDesc"),
        () => this.post({ type: "setServerUrl" })
      ),
      item(
        "lock",
        t(this.locale, "settingsPasswordTitle"),
        t(this.locale, "settingsPasswordDesc"),
        () => this.post({ type: "setPassword" })
      )
    );
    this.settingsWrap.append(this.settingsBtn, this.settingsMenu);
    this.renderTodoItem();
  }

  /** Opens the settings menu; the outside-click listener is only active while it is open. */
  private openSettingsMenu(): void {
    this.settingsMenu.hidden = false;
    this.settingsBtn.setAttribute("aria-expanded", "true");
    if (!this.settingsOutsideClick) {
      this.settingsOutsideClick = (e: MouseEvent) => {
        if (this.disposed || this.settingsWrap.contains(e.target as Node)) return;
        this.closeSettingsMenu();
      };
      document.addEventListener("click", this.settingsOutsideClick);
    }
  }

  private closeSettingsMenu(): void {
    this.settingsMenu.hidden = true;
    this.settingsBtn.setAttribute("aria-expanded", "false");
    if (this.settingsOutsideClick) {
      document.removeEventListener("click", this.settingsOutsideClick);
      this.settingsOutsideClick = null;
    }
  }

  private toggleSettingsMenu(): void {
    if (this.settingsMenu.hidden) this.openSettingsMenu();
    else this.closeSettingsMenu();
  }

  private post(message: WebviewToExtension): void {
    void this.api.postMessage(message);
  }

  private onInputKey(e: KeyboardEvent): void {
    if (!this.slashMenu.hidden) {
      const matches = this.slashMatches();
      if (matches.length > 0) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const n = matches.length;
          const step = e.key === "ArrowDown" ? 1 : -1;
          this.slashIndex = (this.slashIndex + step + n) % n;
          this.updateSlashMenu();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          this.closeSlashMenu();
          return;
        }
        if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.isComposing)) {
          e.preventDefault();
          const active = matches[this.slashIndex];
          if (this.slashIndex >= 0 && active) {
            this.applySlashEntry(active);
            return;
          }
          // No active entry: Enter sends normally.
          if (e.key === "Enter") {
            this.send();
            return;
          }
        }
      } else {
        this.slashMenu.hidden = true;
      }
    }
    // Suggested follow-up prompt: Tab accepts it as a draft, Esc dismisses.
    // Only while the suggestion is actually shown (empty field).
    if (this.suggestion !== null && this.input.value === "") {
      if (e.key === "Tab") {
        e.preventDefault();
        this.input.value = this.suggestion;
        this.setSuggestion(null);
        this.autogrow();
        this.scheduleDraftSave();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        this.setSuggestion(null);
        return;
      }
    }
    if (
      (e.key === "ArrowUp" || e.key === "ArrowDown") &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.isComposing &&
      this.navigateHistory(e.key === "ArrowUp" ? 1 : -1)
    ) {
      e.preventDefault();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      // Alt+Enter: enqueue (deliver after the running work).
      this.send(e.altKey ? "queue" : undefined);
    }
  }

  /** "Send now / Queue / Stop and send" menu (right-click). */
  private buildSendMenu(): HTMLElement {
    const menu = el("div", "send-menu");
    menu.hidden = true;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", t(this.locale, "sendMenuLabel"));
    const entries: [SendDelivery, IconName, "sendSteer" | "sendQueue" | "sendInterrupt"][] = [
      ["steer", "send", "sendSteer"],
      ["queue", "list", "sendQueue"],
      ["interrupt", "stop", "sendInterrupt"]
    ];
    for (const [delivery, iconName, key] of entries) {
      const row = el("button", "settings-item send-menu-item");
      row.type = "button";
      row.setAttribute("role", "menuitem");
      row.dataset.delivery = delivery;
      row.appendChild(icon(iconName, 14));
      const text = el("span", "settings-item-text");
      text.append(
        el("span", "settings-item-label", t(this.locale, key)),
        el("span", "settings-item-desc", t(this.locale, `${key}Desc` as Parameters<typeof t>[1]))
      );
      row.appendChild(text);
      row.addEventListener("click", () => this.send(delivery));
      menu.appendChild(row);
    }
    // Schedule the composer text instead of sending it now.
    const schedule = el("button", "settings-item send-menu-item");
    schedule.type = "button";
    schedule.setAttribute("role", "menuitem");
    schedule.dataset.delivery = "schedule";
    schedule.appendChild(icon("clock", 14));
    const scheduleText = el("span", "settings-item-text");
    scheduleText.append(
      el("span", "settings-item-label", t(this.locale, "sendSchedule")),
      el("span", "settings-item-desc", t(this.locale, "sendScheduleDesc"))
    );
    schedule.appendChild(scheduleText);
    schedule.addEventListener("click", () => {
      this.closeSendMenu();
      this.automations?.open("create", this.input.value, () => {
        // Scheduled instead of sent: the composer is consumed.
        this.input.value = "";
        this.scheduleDraftSave();
        this.autogrow();
      });
    });
    menu.appendChild(schedule);
    menu.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.closeSendMenu();
        this.input.focus();
      }
    });
    return menu;
  }

  private toggleSendMenu(): void {
    if (!this.sendMenu.hidden) {
      this.closeSendMenu();
      return;
    }
    const empty = this.input.value.trim().length === 0 && this.state.attachments.length === 0;
    for (const row of Array.from(this.sendMenu.querySelectorAll<HTMLButtonElement>("button"))) {
      // Without text there is nothing to send; "Stop and send" only while a response is running.
      row.disabled =
        empty ||
        (row.dataset.delivery === "interrupt" && !this.state.busy) ||
        // A schedule carries text only (no attachments).
        (row.dataset.delivery === "schedule" && this.input.value.trim().length === 0);
    }
    this.sendMenu.hidden = false;
    this.sendMenu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    this.sendMenuOutside = (e: MouseEvent) => {
      if (!this.sendMenu.contains(e.target as Node) && e.target !== this.sendBtn) {
        this.closeSendMenu();
      }
    };
    document.addEventListener("mousedown", this.sendMenuOutside, true);
  }

  private closeSendMenu(): void {
    if (!this.sendMenu || this.sendMenu.hidden) return;
    this.sendMenu.hidden = true;
    if (this.sendMenuOutside) {
      document.removeEventListener("mousedown", this.sendMenuOutside, true);
      this.sendMenuOutside = null;
    }
  }

  /** Send the debounced draft to the extension (workspaceState). */
  private scheduleDraftSave(): void {
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => this.flushDraft(), 400);
  }

  private flushDraft(): void {
    if (this.draftTimer) {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
    }
    if (this.draftKey === undefined) return;
    // While browsing history, the own draft remains the one that is saved.
    const text = this.historyIndex >= 0 ? this.historyStash : this.input.value;
    this.post({ type: "saveDraft", sessionID: this.draftKey, text });
  }

  /** Switch the input field to the draft of (another) chat. */
  private loadDraft(key: string, draft: string | undefined): void {
    if (this.draftKey === key) return;
    this.flushDraft();
    this.draftKey = key;
    this.historyIndex = -1;
    this.input.value = draft ?? "";
    this.renderSuggestionPlaceholder();
    this.autogrow();
    this.updateComposerDirection();
    this.renderInput();
  }

  /**
   * Sets the suggested follow-up prompt (null = none). It shows as a
   * placeholder while the field is empty; Tab accepts it, Esc dismisses.
   */
  private setSuggestion(text: string | null): void {
    this.suggestion = text && text.length > 0 ? text : null;
    this.renderSuggestionPlaceholder();
  }

  private renderSuggestionPlaceholder(): void {
    if (this.suggestion !== null && this.input.value === "") {
      this.input.placeholder = `${t(this.locale, "suggestionPrefix")} ${this.suggestion}`;
      this.input.title = t(this.locale, "suggestionHint");
      this.input.classList.add("chat-input--suggestion");
      return;
    }
    this.input.placeholder = this.basePlaceholder;
    this.input.title = t(this.locale, "inputHint");
    this.input.classList.remove("chat-input--suggestion");
  }

  /**
   * History: ↑ at the field start fetches the previous prompt, ↓ at the field end the next one;
   * after the latest sits the own draft. Order: prompts of this chat (newest
   * first), then those of the project. false = key not consumed (normal
   * cursor movement in the multi-line text).
   */
  private navigateHistory(dir: 1 | -1): boolean {
    if (this.editResendMode) return false;
    const box = this.input;
    const caretAtStart = box.selectionStart === 0 && box.selectionEnd === 0;
    const caretAtEnd =
      box.selectionStart === box.value.length && box.selectionEnd === box.value.length;
    if (dir === 1 && !caretAtStart) return false;
    if (dir === -1 && (!caretAtEnd || this.historyIndex < 0)) return false;
    if (this.historyIndex < 0) {
      this.historyList = this.buildHistory();
      if (this.historyList.length === 0) return false;
      this.historyStash = box.value;
    }
    const next = this.historyIndex + dir;
    if (next >= this.historyList.length) return true; // oldest reached
    this.historyIndex = next;
    this.historyNavigating = true;
    box.value = next < 0 ? this.historyStash : (this.historyList[next] ?? "");
    box.dispatchEvent(new Event("input"));
    this.historyNavigating = false;
    const pos = dir === 1 ? 0 : box.value.length;
    box.setSelectionRange(pos, pos);
    return true;
  }

  private buildHistory(): string[] {
    const own = this.state.messages
      .filter((m) => m.role === "user" && (m.text ?? "").trim() !== "")
      .map((m) => m.text ?? "")
      .reverse();
    const seen = new Set<string>();
    const out: string[] = [];
    for (const text of [...own, ...this.projectHistory]) {
      if (seen.has(text) || text === this.input.value) continue;
      seen.add(text);
      out.push(text);
    }
    return out;
  }

  /** Sends the input; busy is no lock – further messages are accepted by the server as steering input. */
  private send(delivery?: SendDelivery): void {
    this.closeSendMenu();
    // Active quote: the message/selection the prompt refers to, as a
    // blockquote prefix above the typed text.
    const quote = this.replyQuote;
    const text = quote
      ? `${t(this.locale, "replyingTo", { name: quote.name })}:\n${quoteToBlock(quote.text)}\n\n${
          this.input.value
        }`
      : this.input.value;
    const chips = this.state.attachments;
    if (text.trim().length === 0 && chips.length === 0) return;
    const cmd = this.matchSlashCommand(text);
    if (this.editResendMode) {
      this.post({ type: "editResend", text });
    } else if (cmd) {
      // A command body takes no attachments – the composer chips
      // are cleared locally (the extension confirms via attachments).
      this.post({ type: "runCommand", name: cmd.name, text: cmd.args });
      this.state.attachments = [];
    } else {
      this.post({
        type: "send",
        text,
        attachments: chips,
        ...(delivery && delivery !== "steer" ? { delivery } : {})
      });
      // Clear optimistically – the extension confirms afterwards via an attachments message.
      this.state.attachments = [];
    }
    this.setReplyQuote(null);
    this.input.value = "";
    this.setSuggestion(null);
    this.historyIndex = -1;
    // Sent → delete this chat's draft.
    this.flushDraft();
    this.autogrow();
    this.updateComposerDirection();
    this.closeSlashMenu();
    this.setEditResendMode(false);
    this.state.errorBanner = null;
    this.renderBanner();
    this.renderChips();
    this.renderInput();
    this.autoScroll = true;
    this.input.focus();
  }

  /**
   * Matches of the command menu: the input must be exactly `/\S*`
   * (prefix filter, case-insensitive), max 40 entries.
   * With `slashForced` the whole content counts as filter; if no command matches,
   * all are shown instead of closing the menu.
   */
  private slashMatches(): SlashEntry[] {
    const value = this.input.value;
    const m = /^\/(\S*)$/.exec(value);
    if (!m && !this.slashForced) return [];
    const q = (m ? (m[1] ?? "") : value.replace(/^\//, "").trim()).toLowerCase();
    const all: SlashEntry[] = [
      ...this.state.commands.map((c): SlashEntry => ({ kind: "command", ...c })),
      ...this.state.skills.map((sk): SlashEntry => ({
        kind: "skill",
        name: sk.name,
        id: sk.id,
        description: sk.description
      }))
    ];
    let filtered = all.filter(
      (e) =>
        e.name.toLowerCase().startsWith(q) ||
        (e.kind === "skill" && e.id.toLowerCase().startsWith(q))
    );
    if (filtered.length === 0 && this.slashForced) filtered = all;
    // Management as the last entry of the unfiltered menu.
    if (q.length > 0) return filtered.slice(0, 40);
    const manage: SlashEntry = { kind: "manageSkills", name: t(this.locale, "manageSkills") };
    return [...filtered.slice(0, 40), manage];
  }

  /** Opens the command menu via the "/" button (without typing); a second click closes it. */
  private openSlashMenu(): void {
    if (!this.slashMenu.hidden) {
      this.closeSlashMenu();
      return;
    }
    this.slashForced = true;
    this.slashIndex = 0;
    this.updateSlashMenu();
    this.input.focus();
  }

  private updateSlashMenu(): void {
    const matches = this.slashMatches();
    if (matches.length === 0) {
      this.closeSlashMenu();
      return;
    }
    if (this.slashIndex < 0 || this.slashIndex >= matches.length) this.slashIndex = 0;
    this.slashMenu.replaceChildren();
    for (let i = 0; i < matches.length; i++) {
      const c = matches[i];
      if (!c) continue;
      const item = el(
        "div",
        `slash-item slash-${c.kind}` + (i === this.slashIndex ? " active" : "")
      );
      const head = el("span", "slash-head");
      if (c.kind === "manageSkills") {
        head.appendChild(icon("gear", 12));
        head.appendChild(el("span", "slash-name", c.name));
      } else {
        if (c.kind === "skill") head.appendChild(icon("sparkle", 12));
        head.appendChild(el("span", "slash-name", "/" + c.name));
        if (c.kind === "skill")
          head.appendChild(el("span", "slash-badge", t(this.locale, "skillBadge")));
      }
      item.appendChild(head);
      if (c.kind !== "manageSkills" && c.description) {
        item.appendChild(el("span", "slash-desc", c.description));
      }
      item.addEventListener("mousedown", (e) => {
        e.preventDefault(); // keep focus in the text field
        this.applySlashEntry(c);
      });
      this.slashMenu.appendChild(item);
    }
    this.slashMenu.hidden = false;
  }

  /** Run a menu entry: command → `/name ` into the field; skill → attach a chip (typed `/filter` is removed); management → skill management in the extension host. */
  private applySlashEntry(entry: SlashEntry): void {
    if (entry.kind === "command") {
      this.applySlashCommand(entry.name);
      return;
    }
    if (/^\/\S*$/.test(this.input.value)) this.input.value = "";
    this.closeSlashMenu();
    this.renderSuggestionPlaceholder();
    this.autogrow();
    this.input.focus();
    if (entry.kind === "skill") this.post({ type: "attachSkill", skillID: entry.id });
    else this.catalog?.open("skills");
  }

  private applySlashCommand(name: string): void {
    this.input.value = "/" + name + " ";
    this.closeSlashMenu();
    this.renderSuggestionPlaceholder();
    this.autogrow();
    this.updateComposerDirection();
    const len = this.input.value.length;
    this.input.setSelectionRange(len, len);
    this.input.focus();
  }

  private closeSlashMenu(): void {
    this.slashIndex = -1;
    this.slashForced = false;
    this.slashMenu.hidden = true;
    this.slashMenu.replaceChildren();
  }

  /** Splits `name args` into command and arguments – only if the name appears in the server command list, otherwise a normal message. */
  private matchSlashCommand(text: string): { name: string; args: string } | null {
    const t = text.trim();
    if (!t.startsWith("/")) return null;
    const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(t);
    if (!m) return null;
    const name = m[1];
    if (!name || !this.state.commands.some((c) => c.name === name)) return null;
    return { name, args: (m[2] ?? "").trim() };
  }

  private currentModelChoice(): ModelChoice | undefined {
    const m = this.state.model;
    if (!m) return undefined;
    return this.state.models.find((c) => c.ref.id === m.id && c.ref.providerID === m.providerID);
  }

  /** Model menu (dropdown of the model pill): "Standard" plus all models, the thinking levels at the bottom as a dot selector. */
  private toggleModelMenu(): void {
    if (this.modelMenuOpen) this.closeModelMenu();
    else this.openModelMenu();
  }

  private openModelMenu(): void {
    this.closeSlashMenu();
    const n = this.state.models.length + 1; // +1 = the "Standard" entry
    this.modelMenuIndex = this.state.model
      ? this.state.models.findIndex((c) => this.isModelSelected(c))
      : 0;
    if (this.modelMenuIndex < 0) this.modelMenuIndex = Math.min(1, n - 1);
    this.modelMenuOpen = true;
    this.modelMenu.hidden = false;
    this.renderModelMenu();
    this.modelPill.setAttribute("aria-expanded", "true");
    if (!this.modelOutsideClick) {
      this.modelOutsideClick = (e: MouseEvent) => {
        if (this.disposed) return;
        const target = e.target as Node;
        if (this.modelPill.contains(target) || this.modelMenu.contains(target)) return;
        this.closeModelMenu();
      };
      document.addEventListener("click", this.modelOutsideClick);
    }
  }

  private closeModelMenu(): void {
    this.modelMenuOpen = false;
    this.modelMenuIndex = -1;
    this.modelMenu.hidden = true;
    this.modelPill.setAttribute("aria-expanded", "false");
    if (this.modelOutsideClick) {
      document.removeEventListener("click", this.modelOutsideClick);
      this.modelOutsideClick = null;
    }
  }

  /** Keyboard in the open model menu: arrows = highlight, Enter selects, Escape closes (focus stays on the pill). */
  private onModelMenuKey(e: KeyboardEvent): void {
    if (!this.modelMenuOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      this.closeModelMenu();
      this.modelPill.focus();
      return;
    }
    const n = this.state.models.length + 1; // +1 = the "Standard" entry
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      this.modelMenuIndex = (this.modelMenuIndex + step + n) % n;
      this.renderModelMenu();
      return;
    }
    if (e.key === "Enter" && this.modelMenuIndex >= 0 && this.modelMenuIndex < n) {
      e.preventDefault();
      this.applyModelMenuItem(this.modelMenuIndex);
    }
  }

  /** Menu entry i: 0 = "Standard", otherwise models[i-1]. */
  private modelMenuItemRef(index: number): ModelRef | null {
    if (index === 0) return null;
    const choice = this.state.models[index - 1];
    return choice ? { id: choice.ref.id, providerID: choice.ref.providerID } : null;
  }

  private applyModelMenuItem(index: number): void {
    const ref = this.modelMenuItemRef(index);
    this.closeModelMenu();
    this.modelPill.focus();
    this.post({ type: "selectModel", model: ref });
  }

  /**
   * Select thinking level: 0 = standard (no variant), otherwise variants[level-1];
   * the menu stays open, the dot selector updates via the modelChanged broadcast.
   */
  private applyThinkingLevel(level: number): void {
    const m = this.state.model;
    const choice = this.currentModelChoice();
    if (!m || !choice) return;
    const variants = choice.variants ?? [];
    const variant = level === 0 ? undefined : variants[level - 1];
    if (level > 0 && variant === undefined) return;
    const ref: ModelRef = { id: m.id, providerID: m.providerID };
    if (variant) ref.variant = variant;
    this.post({ type: "selectModel", model: ref });
  }

  /** The model is currently selected (the variant does not count). */
  private isModelSelected(choice: ModelChoice): boolean {
    const m = this.state.model;
    return !!m && m.id === choice.ref.id && m.providerID === choice.ref.providerID;
  }

  /** Description line of a model entry from the server metadata (provider · context · vision · release year); empty when nothing is set. */
  private modelDescription(choice: ModelChoice): string {
    const parts: string[] = [];
    if (choice.providerName) parts.push(choice.providerName);
    if (choice.context !== undefined && choice.context >= 1000) {
      parts.push(t(this.locale, "modelContextDesc", { n: Math.round(choice.context / 1000) }));
    }
    if (choice.vision) parts.push(t(this.locale, "modelVisionDesc"));
    if (choice.released !== undefined && choice.released > 0) {
      const year = new Date(choice.released).getFullYear();
      if (year >= 1970) parts.push(t(this.locale, "modelReleasedDesc", { n: year }));
    }
    return parts.join(" · ");
  }

  /** Is the session currently on the plan agent (server truth)? */
  private isPlanActive(): boolean {
    return this.state.agent === "plan";
  }

  private modeName(key: ModeMenuItem): string {
    return key === "ask"
      ? t(this.locale, "modeAsk")
      : key === "auto"
        ? t(this.locale, "modeAuto")
        : key === "bypass"
          ? t(this.locale, "modeBypass")
          : t(this.locale, "modePlan");
  }

  private modeDesc(key: ModeMenuItem): string {
    return key === "ask"
      ? t(this.locale, "modeAskDesc")
      : key === "auto"
        ? t(this.locale, "modeAutoDesc")
        : key === "bypass"
          ? t(this.locale, "modeBypassDesc")
          : t(this.locale, "modePlanDesc");
  }

  /** Index of the active menu entry (plan takes precedence over the mode). */
  private selectedModeIndex(): number {
    if (this.isPlanActive()) return MODE_ITEMS.length - 1;
    return Math.max(0, PERMISSION_MODES.indexOf(this.state.permissionMode));
  }

  private renderModePill(): void {
    const plan = this.isPlanActive();
    const agent = this.state.agent;
    // Own primary agent (not build/plan): show its name before the mode.
    const custom = !plan && agent !== undefined && agent !== "build" ? agent + " · " : "";
    const label = plan
      ? this.modeName("plan")
      : custom + this.modeName(this.state.permissionMode as ModeMenuItem);
    this.modePill.replaceChildren(
      icon(plan ? "list" : "lock", 13),
      el("span", "mode-pill-label", label),
      icon("chevron-down", 12)
    );
    this.modePill.title = label;
  }

  /**
   * Fills the mode menu: the three permission modes plus the plan agent (in an
   * empty chat it applies to the next session), checkmark on the active entry.
   */
  private renderModeMenu(): void {
    const menu = this.modeMenu;
    menu.replaceChildren();
    menu.appendChild(el("div", "mode-menu-title", t(this.locale, "modeMenuTitle")));
    const list = el("div", "mode-menu-list");
    MODE_ITEMS.forEach((key, index) => {
      const selected =
        key === "plan"
          ? this.isPlanActive()
          : !this.isPlanActive() && this.state.permissionMode === key;
      const opt = el("div", "mode-item" + (index === this.modeMenuIndex ? " active" : ""));
      opt.setAttribute("role", "option");
      opt.setAttribute("aria-selected", String(selected));
      const text = el("span", "mode-item-text");
      text.appendChild(el("span", "mode-item-name", this.modeName(key)));
      text.appendChild(el("span", "mode-item-desc", this.modeDesc(key)));
      opt.appendChild(text);
      if (selected) opt.appendChild(icon("check", 14));
      // mousedown instead of click: focus stays on the pill (arrow keys).
      opt.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.applyModeMenuItem(index);
      });
      // QuickPick as in the model menu: only toggle the "active" class on the existing
      // rows, never re-render or scrollIntoView (wheel scrolling).
      opt.addEventListener("mouseenter", () => {
        if (this.modeMenuOpen && this.modeMenuIndex !== index) {
          this.modeMenuIndex = index;
          list
            .querySelectorAll<HTMLElement>(".mode-item")
            .forEach((it, i) => it.classList.toggle("active", i === index));
        }
      });
      list.appendChild(opt);
    });
    menu.appendChild(list);
    list.querySelector(".mode-item.active")?.scrollIntoView({ block: "nearest" });
  }

  private renderModeControls(): void {
    this.renderModePill();
    if (this.modeMenuOpen) this.renderModeMenu();
  }

  private toggleModeMenu(): void {
    if (this.modeMenuOpen) this.closeModeMenu();
    else this.openModeMenu();
  }

  private openModeMenu(): void {
    this.closeSlashMenu();
    this.closeModelMenu();
    this.modeMenuIndex = this.selectedModeIndex();
    this.modeMenuOpen = true;
    this.modeMenu.hidden = false;
    this.renderModeMenu();
    this.positionModeMenu();
    this.modePill.setAttribute("aria-expanded", "true");
    if (!this.modeOutsideClick) {
      this.modeOutsideClick = (e: MouseEvent) => {
        if (this.disposed) return;
        const target = e.target as Node;
        if (this.modePill.contains(target) || this.modeMenu.contains(target)) return;
        this.closeModeMenu();
      };
      document.addEventListener("click", this.modeOutsideClick);
    }
    if (!this.modeMenuResize) {
      this.modeMenuResize = () => {
        if (this.disposed || !this.modeMenuOpen) return;
        this.positionModeMenu();
      };
      window.addEventListener("resize", this.modeMenuResize);
    }
  }

  private closeModeMenu(): void {
    this.modeMenuOpen = false;
    this.modeMenuIndex = -1;
    this.modeMenu.hidden = true;
    this.modePill.setAttribute("aria-expanded", "false");
    if (this.modeOutsideClick) {
      document.removeEventListener("click", this.modeOutsideClick);
      this.modeOutsideClick = null;
    }
    if (this.modeMenuResize) {
      window.removeEventListener("resize", this.modeMenuResize);
      this.modeMenuResize = null;
    }
  }

  /**
   * Lay the mode menu horizontally over the mode pill (flush with its
   * inline start edge in LTR, end edge in RTL); the offset depends on the
   * model pill's width, the composer bounds the menu.
   */
  private positionModeMenu(): void {
    const menuW = this.modeMenu.offsetWidth;
    const pillLeft = this.modePill.offsetLeft;
    const pillRight = pillLeft + this.modePill.offsetWidth;
    // The pill sits right next to send: the menu ends at its outer edge
    // (right in LTR, left in RTL) so it does not protrude past the edge.
    let left = document.documentElement.dir === "rtl" ? pillLeft : pillRight - menuW;
    left = Math.max(0, Math.min(left, this.composer.clientWidth - menuW));
    this.modeMenu.style.left = `${left}px`;
    this.modeMenu.style.right = "auto";
  }

  /** Keyboard in the open mode menu: arrows = highlight, Enter selects, Escape closes (focus stays on the pill). */
  private onModeMenuKey(e: KeyboardEvent): void {
    if (!this.modeMenuOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      this.closeModeMenu();
      this.modePill.focus();
      return;
    }
    const n = MODE_ITEMS.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      this.modeMenuIndex = (this.modeMenuIndex + step + n) % n;
      this.renderModeMenu();
      return;
    }
    if (e.key === "Enter" && this.modeMenuIndex >= 0 && this.modeMenuIndex < n) {
      e.preventDefault();
      this.applyModeMenuItem(this.modeMenuIndex);
    }
  }

  /**
   * Selects menu entry i: posts setPermissionMode or enterPlan (without an
   * active session the choice applies to the next session) and closes the menu.
   */
  private applyModeMenuItem(index: number): void {
    const key = MODE_ITEMS[index];
    if (!key) return;
    this.closeModeMenu();
    this.modePill.focus();
    if (key === "plan") this.post({ type: "enterPlan" });
    else this.post({ type: "setPermissionMode", mode: key });
  }

  /**
   * Read the clipboard (Ctrl+V): images become image chips, and large text
   * becomes a temp-file attachment (blob) instead of flooding the input –
   * short text is left to the default paste.
   */
  private onPaste(e: ClipboardEvent): void {
    const cd = e.clipboardData;
    if (!cd) return;
    const files: File[] = [];
    const items = cd.items;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || !item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    const text = cd.getData("text/plain");
    const textAsFile = isLargePastedText(text);
    if (files.length === 0 && !textAsFile) return;
    e.preventDefault();
    if (textAsFile) this.attachPastedText(text);
    let pending = 0;
    const done = (): void => {
      pending -= 1;
      if (pending > 0) return;
    };
    for (const file of files) {
      if (file.size > MAX_IMAGE_BYTES) {
        this.pushToast(
          t(this.locale, "imageTooBig", { name: file.name || t(this.locale, "attachmentImage") }),
          "error"
        );
        continue;
      }
      pending += 1;
      const reader = new FileReader();
      reader.onload = () => {
        this.post({
          type: "attachImages",
          images: [
            {
              name: file.name || t(this.locale, "attachmentImage"),
              mime: file.type || "image/png",
              dataUrl: String(reader.result)
            }
          ]
        });
        done();
      };
      reader.onerror = () => {
        this.pushToast(t(this.locale, "imageReadError"), "error");
        done();
      };
      reader.readAsDataURL(file);
    }
  }

  /** Attach pasted text as a temp-file blob (the server reads the file:// URI). */
  private attachPastedText(text: string): void {
    const name = `pasted-text-${Date.now()}.txt`;
    const file = new File([text], name, { type: "text/plain" });
    if (file.size > MAX_LOCAL_FILE_BYTES) {
      this.pushToast(t(this.locale, "localFileTooBig", { name }), "error");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      this.post({
        type: "attachLocalFiles",
        files: [{ name, mime: "text/plain", dataUrl: String(reader.result) }]
      });
      this.pushToast(t(this.locale, "pasteTextAttached"), "info");
    };
    reader.onerror = () => {
      this.pushToast(t(this.locale, "localFileReadError", { name }), "error");
    };
    reader.readAsDataURL(file);
  }

  /**
   * Read files from the system file dialog and pass them on as attachments;
   * the extension decides between an image chip (inline) and a file chip
   * (tmp file on the host), max. MAX_LOCAL_FILE_BYTES per file.
   */
  private onLocalFilesPicked(): void {
    const files = Array.from(this.fileInput.files ?? []);
    // Reset the input so the same file can be picked again.
    this.fileInput.value = "";
    if (files.length === 0) return;
    const payloads: { name: string; mime: string; dataUrl: string }[] = [];
    let pending = 0;
    const done = (): void => {
      pending -= 1;
      if (pending > 0) return;
      if (payloads.length > 0) this.post({ type: "attachLocalFiles", files: payloads });
    };
    for (const file of files) {
      if (file.size > MAX_LOCAL_FILE_BYTES) {
        this.pushToast(
          t(this.locale, "localFileTooBig", {
            name: file.name || t(this.locale, "attachmentFile")
          }),
          "error"
        );
        continue;
      }
      pending += 1;
      const reader = new FileReader();
      reader.onload = () => {
        payloads.push({
          name: file.name || t(this.locale, "attachmentFile"),
          mime: file.type || "application/octet-stream",
          dataUrl: String(reader.result)
        });
        done();
      };
      reader.onerror = () => {
        this.pushToast(
          t(this.locale, "localFileReadError", {
            name: file.name || t(this.locale, "attachmentFile")
          }),
          "error"
        );
        done();
      };
      reader.readAsDataURL(file);
    }
  }

  private onSearchInput(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.post({ type: "searchSessions", query: this.sessionSearch.value.trim() });
    }, 200);
  }

  /** An outside click closes the "/" menu (input field and "/" button count as inside) and the chat list (the list button counts as inside). */
  private onOutsidePointer(e: MouseEvent): void {
    if (this.disposed) return;
    const node = e.target as Node | null;
    if (!node) return;
    const inside = (...els: (Element | undefined)[]): boolean =>
      els.some((x) => x !== undefined && x.contains(node));
    if (!this.slashMenu.hidden && !inside(this.slashMenu, this.input, this.slashBtn)) {
      this.closeSlashMenu();
    }
    if (!this.sessionPanel.hidden && !inside(this.sessionPanel, this.sessionsToggle)) {
      this.closeSessions();
    }
  }

  private toggleSessions(): void {
    const open = this.sessionPanel.hidden;
    if (open) {
      this.sessionPanel.hidden = false;
      this.sessionsToggle.setAttribute("aria-expanded", "true");
      this.sessionSearch.focus();
    } else {
      this.closeSessions();
    }
  }

  private renderTodoItem(): void {
    const row = this.todoItem;
    row.hidden = this.todoEnabled === undefined;
    row.setAttribute("role", "menuitemcheckbox");
    row.setAttribute("aria-checked", String(this.todoEnabled === true));
    row.classList.toggle("off", this.todoEnabled === false);
    const desc = t(this.locale, this.todoEnabled ? "todoMenuOn" : "todoMenuOff");
    row.title = desc;
    const d = row.querySelector(".settings-item-desc");
    if (d) d.textContent = desc;
  }

  private buildSearchBar(): void {
    const L = this.locale;
    this.searchBar = el("div", "search-bar");
    this.searchBar.hidden = true;
    this.searchBar.setAttribute("role", "search");
    this.searchBar.appendChild(icon("search", 13));
    this.searchInput = document.createElement("input");
    this.searchInput.type = "text";
    this.searchInput.className = "search-input";
    this.searchInput.placeholder = t(L, "searchPlaceholder2");
    this.searchInput.setAttribute("aria-label", t(L, "searchPlaceholder2"));
    this.searchInput.addEventListener("input", () => this.scheduleSearch(true));
    this.searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.stepSearch(e.shiftKey ? 1 : -1);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.closeSearch();
      }
    });
    this.searchCount = el("span", "search-count");
    this.searchCount.setAttribute("aria-live", "polite");
    this.searchThinkingBtn = iconButton(
      "layers",
      "",
      () => {
        this.searchThinking = !this.searchThinking;
        saveSearchThinking(this.searchThinking);
        this.renderSearchThinking();
        this.runSearch(true);
        this.searchInput.focus();
      },
      "search-btn search-thinking"
    );
    this.renderSearchThinking();
    this.searchBar.append(
      this.searchInput,
      this.searchCount,
      this.searchThinkingBtn,
      iconButton("chevron-up", t(L, "searchPrev"), () => this.stepSearch(-1), "search-btn"),
      iconButton("chevron-down", t(L, "searchNext"), () => this.stepSearch(1), "search-btn"),
      iconButton("x", t(L, "searchClose"), () => this.closeSearch(), "search-btn")
    );
    // Ctrl+F / Cmd+F in the webview (in addition to the VS Code keybinding).
    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        this.openSearch();
      }
    });
  }

  private renderSearchThinking(): void {
    const b = this.searchThinkingBtn;
    const label = t(this.locale, this.searchThinking ? "searchThinkingOn" : "searchThinkingOff");
    b.setAttribute("aria-pressed", String(this.searchThinking));
    b.setAttribute("aria-label", label);
    b.title = label;
    b.classList.toggle("active", this.searchThinking);
  }

  private searchActive(): boolean {
    return !this.searchBar.hidden && this.searchInput.value.trim() !== "";
  }

  private openSearch(): void {
    const wasHidden = this.searchBar.hidden;
    this.searchBar.hidden = false;
    this.searchToggle.setAttribute("aria-expanded", "true");
    this.searchInput.focus();
    this.searchInput.select();
    if (wasHidden) {
      this.post({ type: "searchState", open: true });
      if (this.searchInput.value.trim() !== "") this.runSearch(true);
    }
  }

  private closeSearch(): void {
    if (this.searchBar.hidden) return;
    this.searchBar.hidden = true;
    this.searchToggle.setAttribute("aria-expanded", "false");
    if (this.findTimer) clearTimeout(this.findTimer);
    this.clearSearchHighlights();
    this.searchHits = [];
    this.searchIndex = -1;
    this.post({ type: "searchState", open: false });
    this.input.focus();
  }

  /** Debounced search; `jump` = jump to the (latest) hit. */
  private scheduleSearch(jump: boolean): void {
    if (this.findTimer) clearTimeout(this.findTimer);
    this.findTimer = setTimeout(() => {
      this.findTimer = null;
      this.runSearch(jump);
    }, 150);
  }

  /**
   * Search across the whole chat: if a hit lies in an unrendered older
   * message, the render window is extended up to it; counting and marking
   * happen in the DOM (visible text).
   */
  private runSearch(jump: boolean): void {
    const q = this.searchInput.value.trim().toLowerCase();
    if (q === "") {
      this.clearSearchHighlights();
      this.searchHits = [];
      this.searchIndex = -1;
      this.searchCount.textContent = "";
      return;
    }
    const msgs = this.state.messages;
    const first = msgs.findIndex((m) => searchableText(m, this.searchThinking).includes(q));
    if (first >= 0 && first < msgs.length - this.renderLimit) {
      this.renderLimit = msgs.length - first;
      this.renderMessages(); // sets the marks itself
      if (jump) this.focusSearchHit(this.searchHits.length - 1);
      return;
    }
    this.applySearchHighlights(jump);
  }

  private applySearchHighlights(jump: boolean): void {
    const q = this.searchInput.value.trim().toLowerCase();
    const previous = this.searchIndex;
    this.clearSearchHighlights();
    this.searchHits = q === "" ? [] : highlightMatches(this.messagesEl, q, this.searchThinking);
    if (this.searchHits.length === 0) {
      this.searchIndex = -1;
      this.searchCount.textContent = q === "" ? "" : t(this.locale, "searchNoResults");
      this.searchBar.classList.toggle("no-results", q !== "");
      return;
    }
    this.searchBar.classList.remove("no-results");
    if (jump || previous < 0) {
      this.focusSearchHit(this.searchHits.length - 1);
    } else {
      // When re-rendering (streaming) keep the current hit without scrolling.
      this.searchIndex = Math.min(previous, this.searchHits.length - 1);
      this.searchHits[this.searchIndex]!.classList.add("current");
      this.renderSearchCount();
    }
  }

  private clearSearchHighlights(): void {
    for (const mark of Array.from(this.messagesEl.querySelectorAll("mark.search-hit"))) {
      const parent = mark.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
      parent.normalize();
    }
  }

  /** Forward (+1, newer) / back (−1, older), with wraparound. */
  private stepSearch(delta: number): void {
    if (this.searchHits.length === 0) {
      this.runSearch(true);
      return;
    }
    const n = this.searchHits.length;
    this.focusSearchHit((this.searchIndex + delta + n) % n);
  }

  private focusSearchHit(index: number): void {
    const hit = this.searchHits[index];
    if (!hit) return;
    this.searchHits[this.searchIndex]?.classList.remove("current");
    this.searchIndex = index;
    hit.classList.add("current");
    // Make hits inside collapsed tool rows visible.
    for (let n: HTMLElement | null = hit.parentElement; n; n = n.parentElement) {
      if (n instanceof HTMLDetailsElement) n.open = true;
    }
    this.autoScroll = false;
    hit.scrollIntoView?.({ block: "center" });
    this.renderSearchCount();
  }

  private renderSearchCount(): void {
    this.searchCount.textContent = t(this.locale, "searchCount", {
      current: this.searchIndex + 1,
      total: this.searchHits.length
    });
  }

  /**
   * The chat + all sub-sessions (subagents, also nested) – via the child
   * sessions of the jobs and the subagent cards.
   */
  private sessionTree(): Set<string> {
    const tree = new Set<string>();
    if (!this.state.activeSessionID) return tree;
    tree.add(this.state.activeSessionID);
    for (const m of this.state.messages) {
      for (const p of m.parts ?? []) if (p.subagent?.sessionID) tree.add(p.subagent.sessionID);
    }
    let grew = true;
    while (grew) {
      grew = false;
      for (const j of this.jobs) {
        if (j.childSessionID && tree.has(j.sessionID) && !tree.has(j.childSessionID)) {
          tree.add(j.childSessionID);
          grew = true;
        }
      }
    }
    return tree;
  }

  /** Jobs of this chat: running first, then the most recently finished. */
  private chatJobs(): JobView[] {
    const tree = this.sessionTree();
    return this.jobs
      .filter((j) => tree.has(j.sessionID))
      .sort(
        (a, b) =>
          Number(b.status === "running") - Number(a.status === "running") ||
          (b.started ?? 0) - (a.started ?? 0)
      );
  }

  /** Update the dot on the header icon, the floating bar, and the open modal. */
  private renderJobs(): void {
    this.renderFloatBar();
    if (this.jobsModal) this.fillJobsModal();
  }

  /** Newest task list of the chat (last todowrite call). */
  private latestTodos(): TodoItem[] | undefined {
    for (let i = this.state.messages.length - 1; i >= 0; i--) {
      const parts = this.state.messages[i]?.parts ?? [];
      for (let k = parts.length - 1; k >= 0; k--) {
        const todos = parts[k]?.todos;
        if (todos && todos.length > 0) return todos;
      }
    }
    return undefined;
  }

  /**
   * Floating bar above the input field: "N running in the background" (click
   * → list) and the task list progress (hover/click → list).
   * Visible even after the main agent is done – otherwise it would look
   * as if everything were finished while subagents are still working.
   */
  private renderFloatBar(): void {
    const bar = this.floatBar;
    if (!bar) return;
    const L = this.locale;
    const running = this.chatJobs().filter((j) => j.status === "running").length;
    const todos = this.latestTodos();
    const showTodos =
      todos !== undefined &&
      todos.some((x) => x.status !== "completed" && x.status !== "cancelled");
    // Only re-render when the content changed – otherwise every streaming
    // update would replace the bar (flicker, open list closes).
    // "working…" also when only subagents are running (main agent done).
    const working = this.state.busy || running > 0;
    // Interrupted/failed subagents (not stopped by the user) –
    // need a decision (continue/open).
    const stopped = this.chatJobs().filter(
      (j) =>
        j.kind === "subagent" && (j.status === "failed" || (j.status === "cancelled" && !j.byUser))
    ).length;
    // Open (not auto-approved) requests – also from subagents.
    const waiting = this.state.permissions.filter((p) => !p.autoApproved).length;
    const signature = JSON.stringify([
      working,
      running,
      stopped,
      waiting,
      showTodos ? todos : null
    ]);
    if (signature === this.floatBarSignature) return;
    this.floatBarSignature = signature;
    if (!showTodos) this.setTodoPopOpen(false);
    bar.replaceChildren();
    if (working) {
      const w = el("span", "float-working");
      w.setAttribute("role", "status");
      w.append(spinner(), el("span", "working-text", t(L, "working")));
      bar.appendChild(w);
    }
    if (waiting > 0) {
      const chip = el("button", "float-chip waiting-chip");
      chip.type = "button";
      chip.append(icon("alert", 13), el("span", "", t(L, "permWaitingChip", { count: waiting })));
      // Jump to the cards (they sit above the input).
      chip.addEventListener("click", () => {
        this.cardsEl.scrollIntoView?.({ block: "nearest" });
        this.cardsEl.querySelector<HTMLButtonElement>(".card-btn")?.focus();
      });
      bar.appendChild(chip);
    }
    if (running > 0) {
      const chip = el("button", "float-chip jobs-chip");
      chip.type = "button";
      // Short in the bar (fits a narrow sidebar too), full as tooltip.
      const long =
        running === 1 ? t(L, "jobsRunningOne") : t(L, "jobsRunningChip", { count: running });
      chip.title = long;
      chip.setAttribute("aria-label", long);
      chip.append(el("span", "jobs-dot"), ...chipCount(running, t(L, "jobsRunningWord")));
      chip.addEventListener("click", () => this.openJobsModal());
      bar.appendChild(chip);
    }
    if (stopped > 0) {
      const chip = el("button", "float-chip stopped-chip");
      chip.type = "button";
      const title = t(L, "jobsStoppedTitle", { count: stopped });
      chip.title = title;
      chip.setAttribute("aria-label", title);
      chip.append(icon("stop", 12), ...chipCount(stopped, t(L, "jobsStoppedWord")));
      chip.addEventListener("click", () => {
        // Show the section with the finished tasks directly.
        this.jobsShowFinished = true;
        this.openJobsModal();
      });
      bar.appendChild(chip);
    }
    if (todos && showTodos) {
      const done = todos.filter((x) => x.status === "completed").length;
      const wrap = el("div", "float-todo");
      const chip = el("button", "float-chip todo-chip");
      chip.type = "button";
      const label = t(L, "todoChip", { done, total: todos.length });
      chip.title = label;
      chip.setAttribute("aria-label", label);
      chip.append(icon("list", 13), el("span", "", `${done}/${todos.length}`));
      const pop = el("div", "float-todo-pop");
      pop.appendChild(this.buildTodoPart(todos));
      if (this.todoPopOpen) wrap.classList.add("open");
      chip.setAttribute("aria-expanded", String(this.todoPopOpen));
      // Only via click: the chip toggles, an outside click closes.
      chip.addEventListener("click", () => this.setTodoPopOpen(!this.todoPopOpen));
      wrap.append(chip, pop);
      bar.appendChild(wrap);
    }
    bar.hidden = bar.children.length === 0;
  }

  /** Open/close the task list of the floating bar. */
  private setTodoPopOpen(open: boolean): void {
    if (this.todoPopOpen === open) return;
    this.todoPopOpen = open;
    const wrap = this.floatBar.querySelector(".float-todo");
    wrap?.classList.toggle("open", open);
    wrap?.querySelector(".todo-chip")?.setAttribute("aria-expanded", String(open));
    if (open) {
      this.todoPopOutside = (e: MouseEvent) => {
        const w = this.floatBar.querySelector(".float-todo");
        if (w && !w.contains(e.target as Node)) this.setTodoPopOpen(false);
      };
      document.addEventListener("mousedown", this.todoPopOutside, true);
    } else if (this.todoPopOutside) {
      document.removeEventListener("mousedown", this.todoPopOutside, true);
      this.todoPopOutside = null;
    }
  }

  private openJobsModal(): void {
    if (this.jobsModal) return;
    const overlay = el("div", "jobs-modal");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", t(this.locale, "jobsTitle"));
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) this.closeJobsModal();
    });
    overlay.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.closeJobsModal();
      }
    });
    overlay.addEventListener("pointerdown", () => {
      this.jobsPressed = true;
    });
    const release = (): void => {
      if (!this.jobsPressed) return;
      this.jobsPressed = false;
      if (this.jobsPending) {
        this.jobsPending = false;
        // After the click handler of the pressed button has run.
        setTimeout(() => this.fillJobsModal(), 0);
      }
    };
    overlay.addEventListener("pointerup", release);
    overlay.addEventListener("pointercancel", release);
    overlay.addEventListener("pointerleave", release);
    // Frame built once: title and × are never replaced.
    const box = el("div", "jobs-box");
    const head = el("div", "jobs-head");
    head.appendChild(el("span", "jobs-title", t(this.locale, "jobsTitle")));
    const close = iconButton("x", t(this.locale, "jobsClose"), () => this.closeJobsModal());
    head.appendChild(close);
    const body = el("div", "jobs-body");
    box.append(head, body);
    overlay.appendChild(box);
    this.jobsModal = overlay;
    this.jobsBody = body;
    this.jobsSignature = "";
    this.root?.appendChild(overlay);
    this.fillJobsModal();
    close.focus();
    // Only the running times tick every second; the list is rebuilt on changes.
    this.jobsTimer = setInterval(() => this.tickJobTimes(), 1000);
  }

  private closeJobsModal(): void {
    if (this.jobsTimer) clearInterval(this.jobsTimer);
    this.jobsTimer = null;
    this.jobsModal?.remove();
    this.jobsModal = null;
    this.jobsBody = null;
    this.jobsPressed = false;
    this.jobsPending = false;
    this.input.focus();
  }

  /**
   * List of background tasks. So it does not grow with every short shell
   * command: at the top only agents and commands of the chat itself,
   * commands of a subagent indented below (finished ones only as a count,
   * expandable), finished items in a collapsed section.
   */
  private fillJobsModal(): void {
    const overlay = this.jobsModal;
    const body = this.jobsBody;
    if (!overlay || !body) return;
    const L = this.locale;
    const jobs = this.chatJobs();
    // Same content as last time (events come in bursts): leave the DOM alone
    // so buttons stay clickable and focus/hover/scroll stay where they are.
    const signature = JSON.stringify([
      jobs.map((j) => [
        j.id,
        j.kind,
        j.status,
        j.sessionID,
        j.childSessionID,
        j.agent,
        j.description,
        j.title,
        j.command
      ]),
      this.state.permissions.filter((p) => !p.autoApproved).map((p) => p.sessionID),
      this.jobsShowFinished,
      [...this.jobsExpanded]
    ]);
    if (signature === this.jobsSignature) {
      this.tickJobTimes();
      return;
    }
    if (this.jobsPressed) {
      this.jobsPending = true;
      return;
    }
    this.jobsSignature = signature;
    const box = el("div", "jobs-content");
    const agents = jobs.filter((j) => j.kind === "subagent");
    const agentSessions = new Set(
      agents.flatMap((j) => (j.childSessionID ? [j.childSessionID] : []))
    );
    const commandsOf = (sessionID: string): JobView[] =>
      jobs.filter((j) => j.kind !== "subagent" && j.sessionID === sessionID);
    // Commands that belong to no known subagent (the chat itself).
    const topLevel = [
      ...agents,
      ...jobs.filter((j) => j.kind !== "subagent" && !agentSessions.has(j.sessionID))
    ];
    const running = topLevel.filter((j) => j.status === "running");
    const finished = topLevel.filter((j) => j.status !== "running");

    const list = el("ul", "jobs-list");
    for (const j of running) this.appendJobRow(list, j, commandsOf);
    if (running.length === 0) {
      box.appendChild(
        el("div", "changes-empty", t(L, jobs.length === 0 ? "jobsEmpty" : "jobsNoneRunning"))
      );
    } else {
      box.appendChild(list);
    }

    if (finished.length > 0) {
      const toggle = el("button", "jobs-section");
      toggle.type = "button";
      toggle.dataset.key = "finished";
      toggle.setAttribute("aria-expanded", String(this.jobsShowFinished));
      toggle.append(
        icon("chevron-down", 12),
        el("span", "", t(L, "jobsFinishedSection", { count: finished.length }))
      );
      toggle.addEventListener("click", () => {
        this.jobsShowFinished = !this.jobsShowFinished;
        this.fillJobsModal();
      });
      box.appendChild(toggle);
      if (this.jobsShowFinished) {
        const done = el("ul", "jobs-list");
        for (const j of finished.slice(0, MAX_FINISHED_ROWS))
          this.appendJobRow(done, j, commandsOf);
        box.appendChild(done);
      }
    }
    // Focus stays on the same button (by key) – not on the × or the first one.
    // (Scrolling is on .jobs-box, which is kept, so the position stays too.)
    const active = document.activeElement;
    const focusKey =
      active instanceof HTMLElement && body.contains(active) ? active.dataset.key : undefined;
    body.replaceChildren(box);
    if (focusKey) {
      const again = Array.from(body.querySelectorAll<HTMLElement>("[data-key]")).find(
        (b) => b.dataset.key === focusKey
      );
      (again ?? overlay.querySelector<HTMLElement>(".jobs-head button"))?.focus();
    }
  }

  /** Running times of the open modal, updated in place (no rebuild). */
  private tickJobTimes(): void {
    const body = this.jobsBody;
    if (!body) return;
    for (const s of Array.from(body.querySelectorAll<HTMLElement>(".jobs-status[data-started]"))) {
      const started = Number(s.dataset.started);
      s.textContent = t(this.locale, "jobsStatusRunning", {
        time: formatElapsed(Date.now() - started)
      });
    }
  }

  /** One row (+ optionally the subagent's commands indented below). */
  private appendJobRow(
    list: HTMLElement,
    j: JobView,
    commandsOf: (sessionID: string) => JobView[],
    nested = false
  ): void {
    const L = this.locale;
    const li = el("li", "jobs-row " + j.status + (nested ? " nested" : ""));
    li.appendChild(
      j.status === "running"
        ? spinner()
        : icon(j.kind === "shell" ? "terminal" : "agents", nested ? 12 : 14)
    );
    const main = el("div", "jobs-main");
    const name =
      j.kind === "shell"
        ? "$ " + (j.command ?? j.title ?? "")
        : [j.agent, j.description ?? j.title].filter(Boolean).join(" · ");
    const nameEl = el("span", "jobs-name", name || j.id);
    nameEl.title = name;
    main.appendChild(nameEl);
    const waiting =
      j.status === "running" &&
      j.kind === "subagent" &&
      this.state.permissions.some((p) => !p.autoApproved && p.sessionID === j.childSessionID);
    if (waiting) li.classList.add("waiting");
    const status = waiting
      ? t(L, "jobsStatusWaiting")
      : j.status === "running"
        ? t(L, "jobsStatusRunning", { time: formatElapsed(Date.now() - (j.started ?? Date.now())) })
        : t(
            L,
            j.status === "completed"
              ? "jobsStatusCompleted"
              : j.status === "cancelled"
                ? "jobsStatusCancelled"
                : "jobsStatusFailed"
          );
    const statusEl = el("span", "jobs-status", status);
    if (!waiting && j.status === "running") {
      statusEl.dataset.started = String(j.started ?? Date.now());
    }
    main.appendChild(statusEl);
    li.appendChild(main);
    const actions = el("div", "jobs-actions");
    const child = j.childSessionID;
    const btn = (label: string, msg: WebviewToExtension, title?: string): void => {
      const b = el("button", "cm-btn ghost", label);
      b.type = "button";
      b.dataset.key = `${msg.type}:${j.id}`;
      if (title) b.title = title;
      b.addEventListener("click", () => this.post(msg));
      actions.appendChild(b);
    };
    if (child) btn(t(L, "jobsOpen"), { type: "openSubagent", sessionID: child });
    if (j.status === "running") btn(t(L, "jobsStop"), { type: "cancelJob", id: j.id });
    else if (child && (j.status === "cancelled" || j.status === "failed")) {
      btn(
        t(L, "jobsContinue"),
        { type: "continueSession", sessionID: child },
        t(L, "jobsContinueHint")
      );
    }
    li.appendChild(actions);
    list.appendChild(li);

    if (j.kind !== "subagent" || !child) return;
    // Commands of the subagent: running ones shown, finished ones only as a count.
    const commands = commandsOf(child);
    for (const c of commands.filter((x) => x.status === "running")) {
      this.appendJobRow(list, c, commandsOf, true);
    }
    const done = commands.filter((x) => x.status !== "running");
    if (done.length === 0) return;
    const open = this.jobsExpanded.has(child);
    const sub = el("li", "jobs-sub");
    const toggle = el("button", "jobs-sub-toggle");
    toggle.type = "button";
    toggle.dataset.key = `commands:${child}`;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.append(
      icon("chevron-down", 11),
      el(
        "span",
        "",
        done.length === 1
          ? t(L, "jobsCommandsOne")
          : t(L, "jobsCommandsFinished", { count: done.length })
      )
    );
    toggle.addEventListener("click", () => {
      if (open) this.jobsExpanded.delete(child);
      else this.jobsExpanded.add(child);
      this.fillJobsModal();
    });
    sub.appendChild(toggle);
    list.appendChild(sub);
    if (open) {
      for (const c of done.slice(0, MAX_FINISHED_ROWS))
        this.appendJobRow(list, c, commandsOf, true);
    }
  }

  private toggleChanges(): void {
    if (this.changesPanel.hidden) {
      this.changesPanel.hidden = false;
      this.changesToggle.setAttribute("aria-expanded", "true");
      this.requestChanges();
    } else {
      this.changesPanel.hidden = true;
      this.changesToggle.setAttribute("aria-expanded", "false");
    }
  }

  private requestChanges(): void {
    if (this.changesPanel.hidden) return;
    if (!this.state.activeSessionID) {
      this.changes = { sessionID: "", files: [], loading: false };
      this.renderChanges();
      return;
    }
    // Show "loading…" immediately (the previous list stays visible).
    const sid = this.state.activeSessionID;
    this.changes = {
      sessionID: sid,
      files: this.changes?.sessionID === sid ? this.changes.files : [],
      loading: true
    };
    this.renderChanges();
    this.post({ type: "loadChanges" });
  }

  private renderChanges(): void {
    const panel = this.changesPanel;
    panel.replaceChildren();
    const L = this.locale;
    const c = this.changes;
    const head = el("div", "changes-head");
    head.appendChild(el("span", "changes-title", t(L, "changesTitle")));
    if (c && c.files.length > 0) {
      const add = c.files.reduce((n, f) => n + f.additions, 0);
      const del = c.files.reduce((n, f) => n + f.deletions, 0);
      head.appendChild(
        el("span", "changes-summary", t(L, "changesSummary", { files: c.files.length, add, del }))
      );
    }
    if (this.state.activeSessionID) {
      head.appendChild(
        iconButton("refresh", t(L, "changesRefresh"), () => this.requestChanges(), "changes-btn")
      );
    }
    head.appendChild(
      iconButton("x", t(L, "changesClose"), () => this.toggleChanges(), "changes-btn")
    );
    panel.appendChild(head);
    if (!this.state.activeSessionID) {
      panel.appendChild(el("div", "changes-empty", t(L, "changesNoSession")));
      return;
    }
    if (c?.error) panel.appendChild(el("div", "changes-error", c.error));
    if (!c || (c.loading && c.files.length === 0)) {
      panel.appendChild(el("div", "changes-empty", t(L, "changesLoading")));
      return;
    }
    if (c.files.length === 0) {
      panel.appendChild(el("div", "changes-empty", t(L, "changesEmpty")));
      return;
    }
    const list = el("ul", "changes-list");
    for (const f of c.files) {
      const li = el("li", "changes-item");
      const b = el("button", "changes-file " + f.status);
      b.type = "button";
      b.title = t(L, "changesOpen", { file: f.file });
      const slash = Math.max(f.file.lastIndexOf("/"), f.file.lastIndexOf("\\"));
      b.append(
        el(
          "span",
          "changes-status",
          f.status === "added" ? "A" : f.status === "deleted" ? "D" : "M"
        ),
        el("span", "changes-name", f.file.slice(slash + 1)),
        el("span", "changes-dir", slash > 0 ? f.file.slice(0, slash) : ""),
        el("span", "revert-add", "+" + f.additions),
        el("span", "revert-del", "−" + f.deletions)
      );
      b.addEventListener("click", () => this.post({ type: "openChange", file: f.file }));
      li.appendChild(b);
      list.appendChild(li);
    }
    panel.appendChild(list);
  }

  private closeSessions(): void {
    this.sessionPanel.hidden = true;
    this.sessionsToggle.setAttribute("aria-expanded", "false");
  }

  private onMessage(raw: unknown): void {
    if (this.disposed) return;
    if (!isExtensionMessage(raw)) return;
    switch (raw.type) {
      case "connection":
        if (raw.status === "connected" && this.state.status !== "connected") {
          this.post({ type: "listAutomations" });
        }
        this.state.status = raw.status;
        this.state.statusDetail = raw.detail;
        this.renderHeaderStatus();
        this.renderBanner();
        this.renderUsage();
        this.renderInput();
        break;
      case "setupIssue":
        this.state.setupIssue = raw.issue;
        this.renderBanner();
        break;
      case "promptHistory":
        this.projectHistory = raw.items;
        break;
      case "openSearch":
        this.openSearch();
        break;
      case "openJobs":
        this.openJobsModal();
        break;
      case "jobs":
        this.jobs = raw.jobs;
        this.renderJobs();
        break;
      case "features":
        this.todoEnabled = raw.todo;
        this.renderTodoItem();
        break;
      case "sessionChanges":
        // Discard a late reply for a different chat (after a chat switch).
        if ((raw.sessionID || null) !== this.state.activeSessionID) break;
        this.changes = {
          sessionID: raw.sessionID,
          files: raw.files,
          loading: raw.loading === true,
          error: raw.error
        };
        this.renderChanges();
        break;
      case "subagentStatus":
        this.subagentStatus = raw.statuses;
        this.refreshSubagentCards();
        break;
      case "sessionList":
        this.state.sessions = raw.sessions;
        this.state.activeSessionID = raw.activeID;
        this.state.sessionScope = raw.scope;
        this.state.projectAvailable = raw.projectAvailable;
        this.renderSessionScope();
        this.renderSessionList();
        this.renderHeaderTitle();
        this.renderTabs();
        break;
      case "chatTabs":
        this.state.tabs = raw.tabs;
        this.state.activeTabId = raw.activeId;
        this.renderTabs();
        break;
      case "chatState":
        if ((raw.sessionID || null) !== this.state.activeSessionID) {
          this.changes = null;
          this.renderLimit = INITIAL_RENDER_LIMIT;
          this.state.activeSessionID = raw.sessionID === "" ? null : raw.sessionID;
          this.requestChanges();
          // The suggestion belongs to the chat it was generated in.
          this.setSuggestion(null);
          this.renderAutomationBadge();
        }
        this.state.activeSessionID = raw.sessionID === "" ? null : raw.sessionID;
        // Every chat has its own draft (also after reload/restart).
        this.loadDraft(raw.sessionID, raw.draft);
        this.state.messages = raw.messages;
        this.state.busy = raw.busy;
        this.state.attachments = raw.attachments;
        // Copies: the lists are mutated locally (push/filter) – never the message itself.
        this.state.permissions = [...raw.permissions];
        this.state.questions = [...raw.questions];
        this.state.model = raw.model;
        this.state.models = raw.models;
        this.state.permissionMode = raw.permissionMode;
        this.state.agent = raw.agent;
        this.state.revert = raw.revert;
        this.state.worktree = raw.worktree;
        this.renderWorktreeChip();
        this.state.branch = raw.branch;
        this.renderBranchChip();
        // The `usage` field of chatState is not adopted – renderUsage()
        // computes it live from the messages (src/usage.ts) plus the
        // server totals (they include e.g. title generation).
        if (raw.totals && raw.sessionID) this.totals.set(raw.sessionID, raw.totals);
        this.state.loading = false;
        this.state.errorBanner = null;
        this.setEditResendMode(false);
        this.renderAll();
        this.scrollBottom(true);
        break;
      case "modelChanged":
        this.state.model = raw.model;
        this.state.models = raw.models;
        this.renderModelControls();
        // The context window (and thus ring + usage row) depends on the selected model.
        this.renderUsage();
        break;
      case "commands":
        this.state.commands = raw.commands;
        if (!this.slashMenu.hidden) this.updateSlashMenu();
        break;
      case "skills":
        this.state.skills = raw.skills;
        if (!this.slashMenu.hidden) this.updateSlashMenu();
        break;
      case "revertChanged":
        if (raw.sessionID !== this.key()) break;
        this.state.revert = raw.revert ?? undefined;
        this.renderMessages();
        this.renderRevertBar();
        break;
      case "catalog":
        this.catalog?.update(raw.data);
        break;
      case "catalogStale":
        this.catalog?.stale(raw.what);
        break;
      case "gitBranch":
        this.state.branch = raw.branch;
        this.renderBranchChip();
        break;
      case "branches":
        this.branchNames = raw.branches;
        this.fillBranchList();
        break;
      case "worktreeDirty":
        this.dirtyWorktree = raw.directory;
        this.renderSessionList();
        break;
      case "automations":
        this.automations?.setData(raw.items, raw.agents, raw.error, raw.serverLifetime);
        break;
      case "automationCreated":
        this.automations?.setCreated(raw.ok, raw.error);
        break;
      case "openAutomations":
        this.automations?.open();
        break;
      case "openWorktreeModal": {
        // Command: open the worktree modal, name selected.
        this.openWorktreeModal();
        break;
      }
      case "sessionTotals":
        this.totals.set(raw.sessionID, raw.totals);
        if (raw.sessionID === this.state.activeSessionID) this.renderUsage();
        break;
      case "showCatalog":
        this.catalog?.open(raw.what);
        break;
      case "suggestion":
        if (raw.sessionID !== this.key()) break;
        this.setSuggestion(raw.text);
        break;
      case "setInput":
        this.historyIndex = -1;
        this.input.value = raw.text;
        this.renderSuggestionPlaceholder();
        this.scheduleDraftSave();
        this.autogrow();
        this.updateComposerDirection();
        this.input.focus();
        break;
      case "messageAdded":
        if (raw.sessionID !== this.key()) break;
        this.state.messages.push(raw.message);
        this.renderMessageEl(raw.message);
        if (raw.message.subagentResult) {
          this.refreshSubagentCards(raw.message.subagentResult.childID);
        }
        this.afterContentChange();
        break;
      case "textDelta":
        if (raw.sessionID !== this.key()) break;
        this.applyDelta(raw.messageID, raw.partID, raw.delta);
        this.scheduleMessageRender(raw.messageID);
        break;
      case "partUpdated":
        if (raw.sessionID !== this.key()) break;
        this.upsertPart(raw.messageID, raw.part);
        this.scheduleMessageRender(raw.messageID);
        break;
      case "messageUpdated":
        if (raw.sessionID !== this.key()) break;
        {
          const idx = this.state.messages.findIndex((m) => m.id === raw.message.id);
          if (idx >= 0) this.state.messages[idx] = raw.message;
          else this.state.messages.push(raw.message);
          this.scheduleMessageRender(raw.message.id);
          // At the end of a step the message carries new tokens/cost – update
          // ring and usage row immediately (otherwise only at the next chatState).
          this.renderUsage();
        }
        break;
      case "messageRemoved":
        if (raw.sessionID !== this.key()) break;
        {
          const idx = this.state.messages.findIndex((m) => m.id === raw.messageID);
          if (idx >= 0) this.state.messages.splice(idx, 1);
          const node = this.messageEls.get(raw.messageID);
          if (node) {
            node.remove();
            this.messageEls.delete(raw.messageID);
          }
          // Removed messages may have carried tokens/cost – recompute the sums.
          this.renderUsage();
        }
        break;
      case "busyChanged":
        if (raw.sessionID !== this.key()) break;
        // Turn finished → refresh the open changes panel.
        if (this.state.busy && !raw.busy) this.requestChanges();
        this.state.busy = raw.busy;
        // No rebuild of the message list (expensive in long chats): only the
        // chrome + the messages whose actions depend on the busy state.
        this.renderChrome();
        this.refreshLastMessages();
        this.afterContentChange();
        break;
      case "permissionRequested":
        if (raw.sessionID !== this.key()) break;
        this.state.permissions.push(raw.permission);
        this.renderCards();
        this.afterContentChange();
        break;
      case "permissionResolved":
        if (raw.sessionID !== this.key()) break;
        this.state.permissions = this.state.permissions.filter((p) => p.id !== raw.requestID);
        this.renderCards();
        break;
      case "questionRequested":
        if (raw.sessionID !== this.key()) break;
        this.state.questions.push(raw.question);
        this.renderCards();
        this.afterContentChange();
        break;
      case "questionResolved":
        if (raw.sessionID !== this.key()) break;
        this.state.questions = this.state.questions.filter((q) => q.id !== raw.requestID);
        this.renderCards();
        break;
      case "errorBanner":
        if (raw.sessionID !== this.key()) break;
        this.state.errorBanner = raw.error;
        this.renderBanner();
        break;
      case "attachments":
        if (raw.sessionID !== this.key()) break;
        this.state.attachments = raw.attachments;
        this.renderChips();
        this.renderInput();
        break;
      case "focusInput": {
        // Only take over when the webview is focused – otherwise, e.g., the
        // second click on the title row icon would pull focus back to the
        // input field right away (the panel focus may still arrive: bounded retry).
        const attemptFocus = (attempts: number): void => {
          if (document.hasFocus()) {
            this.input.focus();
            return;
          }
          if (attempts > 0 && typeof requestAnimationFrame === "function") {
            requestAnimationFrame(() => attemptFocus(attempts - 1));
          }
        };
        attemptFocus(10);
        break;
      }
      case "toast":
        this.pushToast(raw.text, raw.kind);
        break;
    }
  }

  private key(): string {
    return this.state.activeSessionID ?? "";
  }

  private applyDelta(messageID: string, partID: string, delta: string): void {
    let msg = this.state.messages.find((m) => m.id === messageID);
    if (!msg) {
      msg = {
        id: messageID,
        sessionID: this.key(),
        role: "assistant",
        timestamp: Date.now(),
        streaming: true,
        parts: []
      };
      this.state.messages.push(msg);
    }
    let parts = msg.parts;
    if (!parts) {
      parts = [];
      msg.parts = parts;
    }
    let part = parts.find((p) => p.id === partID);
    if (!part) {
      part = { id: partID, kind: "text", streaming: true, text: "" };
      parts.push(part);
    }
    if (part.kind === "text" || part.kind === "reasoning") {
      part.text = (part.text ?? "") + delta;
      part.streaming = true;
    }
  }

  private upsertPart(messageID: string, part: ChatPart): void {
    const msg = this.state.messages.find((m) => m.id === messageID);
    if (!msg) return;
    let parts = msg.parts;
    if (!parts) {
      parts = [];
      msg.parts = parts;
    }
    const idx = parts.findIndex((p) => p.id === part.id);
    if (idx >= 0) parts[idx] = part;
    else parts.push(part);
  }

  private renderRevertBar(): void {
    const bar = this.revertBar;
    const rv = this.state.revert;
    bar.replaceChildren();
    bar.hidden = !rv;
    if (!rv) return;
    const L = this.locale;
    const head = el("div", "revert-head");
    head.appendChild(icon("undo", 13));
    head.appendChild(
      el(
        "span",
        "revert-text",
        rv.files.length > 0
          ? t(L, "rewindActive", { count: rv.files.length })
          : t(L, "rewindActiveNoFiles")
      )
    );
    const undo = el("button", "cm-btn", t(L, "rewindUndo"));
    undo.type = "button";
    undo.addEventListener("click", () => this.post({ type: "rewindUndo" }));
    const ok = el("button", "cm-btn primary", t(L, "rewindConfirm"));
    ok.type = "button";
    ok.addEventListener("click", () => this.post({ type: "rewindConfirm" }));
    head.append(undo, ok);
    bar.appendChild(head);
    if (rv.files.length > 0) {
      const files = el("div", "revert-files");
      for (const f of rv.files) {
        const b = el("button", "revert-file " + f.status);
        b.type = "button";
        b.title = t(L, "rewindShowPatch");
        b.append(
          el("span", "revert-file-name", f.file),
          el("span", "revert-add", "+" + f.additions),
          el("span", "revert-del", "−" + f.deletions)
        );
        b.addEventListener("click", () => this.post({ type: "openRevertFile", file: f.file }));
        files.appendChild(b);
      }
      bar.appendChild(files);
    }
  }

  private renderAll(): void {
    this.renderSessionList();
    this.renderMessages();
    this.renderChrome();
    this.renderJobs();
  }

  /** Everything except the message list and chat list (cheap, e.g. on busy). */
  private renderChrome(): void {
    this.renderHeaderStatus();
    this.renderHeaderTitle();
    this.renderTabs();
    this.renderModelControls();
    this.renderModeControls();
    this.renderCards();
    this.renderBanner();
    this.renderChips();
    this.renderUsage();
    this.renderRevertBar();
    this.renderInput();
  }

  /**
   * Session usage row (top) and context row (above the composer), hidden
   * without a session. The status is computed live from the current messages
   * (the same src/usage.ts as the extension, not from the chatState
   * snapshot) so ring and row are current after every step. Ring color:
   * below 60 % ok, 60–85 % warn, 85 % and up err; without a known context
   * window the ring stays empty and only the used amount is shown.
   * Hover tooltips: context (one row per value + compact) and usage
   * (tokens, cost, context).
   */
  /** Header clock: count of this chat's active schedules (dot: only elsewhere in the project). */
  private renderAutomationBadge(): void {
    const badge = this.automationBadge;
    if (!badge || !this.automations) return;
    const active = this.automations.all.filter((a) => a.status === "active");
    const sid = this.state.activeSessionID;
    const here = sid ? active.filter((a) => a.sessionID === sid).length : 0;
    badge.hidden = active.length === 0;
    badge.classList.toggle("dot", here === 0);
    badge.textContent = here > 0 ? String(here) : "";
    const label = t(this.locale, "autoHeaderButton");
    this.automationBtn.title = here > 0 ? `${label} (${here})` : label;
  }

  private renderUsage(): void {
    const usage =
      this.state.activeSessionID !== null
        ? usageFor(
            this.state.messages,
            this.state.model,
            this.state.models,
            this.totals.get(this.state.activeSessionID)
          )
        : undefined;
    const show = usage !== undefined;
    const total = usage?.contextTotal;
    const pct = usage && total ? Math.min(100, (usage.contextUsed / total) * 100) : 0;

    this.usageRow.hidden = !show;
    if (show && usage) {
      const tokens = formatCount(usage.sessionTokens, this.locale);
      this.usageText.textContent = t(this.locale, "sessionUsageLabel", {
        tokens,
        cost: formatCost(usage.sessionCost)
      });
      const lines = [
        el("div", "tooltip-title", t(this.locale, "usageTooltipTitle")),
        el("div", "tooltip-line", t(this.locale, "usageTokensLine", { tokens })),
        el(
          "div",
          "tooltip-line",
          t(this.locale, "usageCostLine", { cost: formatCost(usage.sessionCost) })
        )
      ];
      lines.push(
        el(
          "div",
          "tooltip-line",
          total
            ? t(this.locale, "usageContextLine", {
                used: formatCount(usage.contextUsed, this.locale),
                total: formatCount(total, this.locale),
                percent: Math.round(pct)
              })
            : t(this.locale, "usageContextNoTotalLine", {
                used: formatCount(usage.contextUsed, this.locale)
              })
        )
      );
      this.usageDetail.replaceChildren(...lines);
    }

    this.contextTipWrap.hidden = !show;
    if (!show || !usage) return;
    // Without a known context window no fraction is representable – the
    // ring stays empty, the rows show the used amount.
    this.ringProgress.style.strokeDashoffset = String(
      GAUGE_CIRCUMFERENCE * (total ? 1 - pct / 100 : 1)
    );
    this.contextRing.classList.remove("ok", "warn", "err");
    if (!total) this.contextRing.classList.add("ok");
    else if (pct >= 85) this.contextRing.classList.add("err");
    else if (pct >= 60) this.contextRing.classList.add("warn");
    else this.contextRing.classList.add("ok");

    const tokensUnit = t(this.locale, "tokensUnit");
    const used = formatCount(usage.contextUsed, this.locale);
    const detail: HTMLElement[] = [
      el("div", "tooltip-title", t(this.locale, "contextTooltipTitle"))
    ];
    if (total) {
      detail.push(
        el("div", "tooltip-line", t(this.locale, "contextUsedLine", { used, tokens: tokensUnit })),
        el(
          "div",
          "tooltip-line",
          t(this.locale, "contextTotalLine", {
            total: formatCount(total, this.locale),
            tokens: tokensUnit
          })
        ),
        el("div", "tooltip-line", t(this.locale, "contextPctLine", { percent: Math.round(pct) })),
        el(
          "div",
          "tooltip-line",
          t(this.locale, "contextRemainingLine", {
            remaining: formatCount(Math.max(0, total - usage.contextUsed), this.locale),
            tokens: tokensUnit
          })
        )
      );
    } else {
      detail.push(
        el(
          "div",
          "tooltip-line",
          t(this.locale, "contextNoTotalLine", { used, tokens: tokensUnit })
        )
      );
    }
    detail.push(this.compactBtn);
    this.contextDetail.replaceChildren(...detail);

    const ariaParts = [t(this.locale, "contextTooltipTitle")];
    ariaParts.push(
      total
        ? `${used} / ${formatCount(total, this.locale)} ${tokensUnit}, ${Math.round(pct)} %`
        : `${used} ${tokensUnit}`
    );
    this.contextRing.setAttribute("aria-label", ariaParts.join(" – "));
    this.contextRing.setAttribute("aria-valuenow", String(usage.contextUsed));
    if (total) {
      this.contextRing.setAttribute("aria-valuemax", String(total));
      this.contextRing.setAttribute("aria-valuemin", "0");
    }
    // While the session is working or without a server, compaction is
    // disabled (the extension checks that additionally).
    this.compactBtn.disabled = this.state.busy || this.state.status !== "connected";
  }

  private renderHeaderStatus(): void {
    const s = this.state.status;
    this.headerStatus.replaceChildren(
      el("span", "status-dot"),
      el("span", "status-label", statusLabel(this.locale, s))
    );
    this.headerStatus.classList.remove("ok", "warn", "err", "busy");
    if (s === "connected") this.headerStatus.classList.add("ok");
    else if (s === "connecting") this.headerStatus.classList.add("busy");
    else if (s === "auth-error") this.headerStatus.classList.add("err");
    else this.headerStatus.classList.add("warn");
    const clickable = s === "disconnected" || s === "auth-error" || s === "unreachable";
    const detail = this.state.statusDetail ?? "";
    this.headerStatus.title =
      s === "auth-error"
        ? (detail || t(this.locale, "bannerAuthText")) +
          "\n" +
          t(this.locale, "headerStatusAuthClick")
        : detail + (clickable ? "\n" + t(this.locale, "headerStatusReconnectClick") : "");
    if (clickable) {
      this.headerStatus.classList.add("clickable");
      this.headerStatus.tabIndex = 0;
      this.headerStatus.setAttribute("role", "button");
      // With auth-error, "reconnect" helps nothing (same password) –
      // instead open the password dialog directly.
      const postAction = (): void => {
        if (s === "auth-error") this.post({ type: "setPassword" });
        else this.post({ type: "reconnect" });
      };
      this.headerStatus.onclick = postAction;
      this.headerStatus.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          postAction();
        }
      };
    } else {
      this.headerStatus.classList.remove("clickable");
      this.headerStatus.removeAttribute("tabindex");
      this.headerStatus.removeAttribute("role");
      this.headerStatus.onclick = null;
      this.headerStatus.onkeydown = null;
    }
  }

  private renderHeaderTitle(): void {
    const active = this.state.sessions.find((s) => s.id === this.state.activeSessionID);
    const title = active ? (active.localTitle ?? active.title) : t(this.locale, "newChatTitle");
    this.headerTitle.replaceChildren(el("span", "header-title-text", title));
    this.headerTitle.title = title;
  }

  private renderTabs(): void {
    const strip = this.tabStrip;
    strip.replaceChildren();
    strip.hidden = this.state.tabs.length === 0;
    for (const tab of this.state.tabs) {
      const session = this.state.sessions.find((s) => s.id === tab.sessionID);
      const fallback = t(this.locale, "chatFallback");
      const title =
        tab.sessionID === null
          ? t(this.locale, "newChatTitle")
          : session
            ? (session.localTitle ?? session.title ?? fallback)
            : fallback;
      const active = tab.id === this.state.activeTabId;
      const item = el("div", "chat-tab" + (active ? " active" : ""));
      item.setAttribute("role", "tab");
      item.setAttribute("aria-selected", active ? "true" : "false");
      item.tabIndex = 0;
      if (tab.sessionID !== null && session?.busy) item.appendChild(el("span", "chat-tab-dot"));
      item.appendChild(el("span", "chat-tab-label", title));
      const close = iconButton(
        "x",
        t(this.locale, "tabClose"),
        () => this.post({ type: "closeChatTab", id: tab.id }),
        "chat-tab-close"
      );
      item.appendChild(close);
      item.addEventListener("click", (e) => {
        // A click on the close button does not count as a tab click.
        if (close.contains(e.target as Node)) return;
        if (!active) this.post({ type: "selectChatTab", id: tab.id });
      });
      item.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && e.target === item && !active) {
          this.post({ type: "selectChatTab", id: tab.id });
        }
      });
      // Middle mouse button closes the tab (like browser tabs).
      item.addEventListener("auxclick", (e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        this.post({ type: "closeChatTab", id: tab.id });
      });
      // Prevent the browser's auto-scroll on middle mouse button.
      item.addEventListener("mousedown", (e) => {
        if (e.button === 1) e.preventDefault();
      });
      strip.appendChild(item);
    }
  }

  /** Model pill: name of the current model plus thinking level (e.g. "Qwen3.8 27B · high"); without a model, "Auto". */
  private renderModelPill(): void {
    const m = this.state.model;
    const name = this.currentModelChoice()?.label ?? m?.id ?? t(this.locale, "modelAuto");
    const label = m ? (m.variant ? name + " · " + m.variant : name) : t(this.locale, "modelAuto");
    this.modelPill.replaceChildren(el("span", "model-pill-label", label), icon("chevron-down", 12));
    this.modelPill.title = label;
  }

  /**
   * Fills the model menu: the "Default" entry, the model list with description
   * and a checkmark on the current model, and at the bottom the dot slider of the
   * thinking levels (only with variants).
   */
  private renderModelMenu(): void {
    const menu = this.modelMenu;
    menu.replaceChildren();
    menu.appendChild(el("div", "model-menu-title", t(this.locale, "modelMenuTitle")));
    const list = el("div", "model-menu-list");
    // myIndex is captured per call so the closure has the correct entry.
    const addOption = (selected: boolean, name: string, desc: string): void => {
      const myIndex = list.children.length;
      const opt = el("div", "model-item" + (myIndex === this.modelMenuIndex ? " active" : ""));
      opt.setAttribute("role", "option");
      opt.setAttribute("aria-selected", String(selected));
      const text = el("span", "model-item-text");
      text.appendChild(el("span", "model-item-name", name));
      if (desc.length > 0) text.appendChild(el("span", "model-item-desc", desc));
      opt.appendChild(text);
      if (selected) opt.appendChild(icon("check", 14));
      // mousedown instead of click: focus stays on the pill (arrow keys).
      opt.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.applyModelMenuItem(myIndex);
      });
      // QuickPick: the highlight cursor follows the mouse (the checkmark marks
      // the actually selected model). Important: only toggle the "active" class
      // on the existing rows, do NOT re-render – replaceChildren()
      // + scrollIntoView under a stationary cursor triggers endless
      // Enter/render cycles during wheel scrolling; scrollIntoView is
      // redundant anyway, the hovered row sits under the cursor.
      opt.addEventListener("mouseenter", () => {
        if (this.modelMenuOpen && this.modelMenuIndex !== myIndex) {
          this.modelMenuIndex = myIndex;
          list
            .querySelectorAll<HTMLElement>(".model-item")
            .forEach((it, i) => it.classList.toggle("active", i === myIndex));
        }
      });
      list.appendChild(opt);
    };
    addOption(
      this.state.model === null,
      t(this.locale, "modelDefaultItem"),
      t(this.locale, "modelDefaultDesc")
    );
    for (const choice of this.state.models) {
      addOption(this.isModelSelected(choice), choice.label, this.modelDescription(choice));
    }
    menu.appendChild(list);
    list.querySelector(".model-item.active")?.scrollIntoView({ block: "nearest" });

    // Thinking levels as a dot slider: dot 0 = Standard, then one variant per dot.
    const m = this.state.model;
    const choice = this.currentModelChoice();
    const variants = m && choice ? (choice.variants ?? []) : [];
    if (m && variants.length > 0) {
      // Selected dot: 0 = Standard, then one variant per dot
      // (variant v sits at dot 1 + indexInVariants).
      const levelIdx = m.variant ? Math.max(variants.indexOf(m.variant) + 1, 0) : 0;
      const levelName =
        levelIdx === 0 ? t(this.locale, "standard") : (variants[levelIdx - 1] ?? "");
      const think = el("div", "model-think");
      think.appendChild(
        el("span", "model-think-label", t(this.locale, "thinkingLevel") + " (" + levelName + ")")
      );
      const dots = el("div", "think-dots");
      dots.setAttribute("role", "group");
      dots.setAttribute("aria-label", t(this.locale, "selectThinkLevel"));
      const filledUpTo = levelIdx;
      for (let i = 0; i <= variants.length; i++) {
        const levelNameOf = i === 0 ? t(this.locale, "standard") : (variants[i - 1] ?? "");
        const dot = el("button", "think-dot" + (i <= filledUpTo ? " on" : ""));
        dot.type = "button";
        dot.title = levelNameOf;
        dot.setAttribute("aria-label", t(this.locale, "thinkingLevel") + ": " + levelNameOf);
        dot.addEventListener("click", () => this.applyThinkingLevel(i));
        dots.appendChild(dot);
      }
      think.appendChild(dots);
      menu.appendChild(think);
    }
  }

  private renderModelControls(): void {
    this.renderModelPill();
    if (this.modelMenuOpen) this.renderModelMenu();
  }

  private renderWorktreeChip(): void {
    const wt = this.state.worktree;
    this.worktreeChip.hidden = !wt;
    if (!wt) return;
    this.worktreeChip.replaceChildren(icon("layers", 12), el("span", undefined, wt.name));
    const tip =
      t(this.locale, "worktreeBadge", { name: wt.name }) + " – " + t(this.locale, "worktreeOpen");
    this.worktreeChip.title = tip + "\n" + wt.directory;
    this.worktreeChip.setAttribute("aria-label", tip);
  }

  private renderBranchChip(): void {
    const b = this.state.branch;
    // A worktree on a branch of its own name: the worktree chip says it already.
    const same = b?.current !== undefined && b.current === this.state.worktree?.name;
    this.branchChip.hidden = !b?.current || same;
    if (!b?.current || same) return;
    this.branchChip.replaceChildren(icon("branch", 12), el("span", undefined, b.current));
    const tip =
      b.default && b.default !== b.current
        ? t(this.locale, "branchTipDefault", { branch: b.current, default: b.default })
        : t(this.locale, "branchTip", { branch: b.current });
    this.branchChip.title = tip;
    this.branchChip.setAttribute("aria-label", tip);
  }

  /** Modal "New chat in worktree" (name + optional existing branch). */
  private openWorktreeModal(): void {
    if (!this.state.projectAvailable) return;
    // Built per open: labels always match the current locale.
    this.worktreeModal?.remove();
    const modal = this.buildWorktreeModal();
    this.worktreeModal = modal;
    this.root?.appendChild(modal);
    // Fresh values on each open; the generated name is selected on focus, so
    // Create works with one Enter. A branch entered below takes over the
    // name while the field still holds the default.
    this.worktreeDefaultName = defaultWorktreeName();
    this.worktreeNameInput.value = this.worktreeDefaultName;
    this.worktreeBranchInput.value = "";
    const create = this.worktreeCreateBtn;
    create.disabled = false;
    create.textContent = t(this.locale, "worktreeCreate");
    this.worktreeNameInput.focus();
    this.worktreeNameInput.select();
    // Only existing branches work – suggest them (`listBranches`).
    this.post({ type: "listBranches" });
  }

  private closeWorktreeModal(): void {
    if (this.worktreeModal && !this.worktreeModal.hidden) {
      this.worktreeModal.hidden = true;
      this.worktreeNewBtn.focus();
    }
  }

  private buildWorktreeModal(): HTMLElement {
    const L = this.locale;
    const overlay = el("div", "worktree-modal");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", t(L, "worktreeNew"));
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) this.closeWorktreeModal();
    });
    overlay.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.closeWorktreeModal();
      }
    });
    const box = el("form", "worktree-modal-box");
    box.addEventListener("submit", (e) => {
      e.preventDefault();
      this.submitWorktree();
    });
    const head = el("div", "worktree-modal-head");
    head.append(icon("layers", 15), el("span", "worktree-modal-title", t(L, "worktreeNew")));
    head.appendChild(iconButton("x", t(L, "close"), () => this.closeWorktreeModal()));
    const body = el("div", "worktree-modal-body");
    body.appendChild(el("div", "worktree-hint", t(L, "worktreeHint")));
    const row = el("div", "worktree-modal-row");
    const name = document.createElement("input");
    name.className = "cm-input";
    name.placeholder = t(L, "worktreeNamePlaceholder");
    name.setAttribute("aria-label", t(L, "worktreeNameLabel"));
    name.autocomplete = "off";
    name.spellcheck = false;
    this.worktreeNameInput = name;
    const branch = document.createElement("input");
    branch.className = "cm-input";
    branch.placeholder = t(L, "worktreeBranchPlaceholder");
    branch.setAttribute("aria-label", t(L, "worktreeBranchPlaceholder"));
    branch.autocomplete = "off";
    branch.spellcheck = false;
    this.worktreeBranchInput = branch;
    const syncName = (): void => {
      const fromBranch = branchToWorktreeName(branch.value.trim());
      if (fromBranch !== "" && name.value === this.worktreeDefaultName) {
        name.value = fromBranch;
      }
    };
    branch.addEventListener("input", syncName);
    branch.addEventListener("change", syncName);
    // Only existing branches work – suggest them (`listBranches`).
    const branchList = document.createElement("datalist");
    branchList.id = "worktree-branches";
    branch.setAttribute("list", branchList.id);
    this.branchList = branchList;
    this.fillBranchList();
    row.append(name, branch, branchList);
    body.appendChild(row);
    const error = el("div", "worktree-error");
    error.hidden = true;
    this.worktreeError = error;
    body.appendChild(error);
    const foot = el("div", "worktree-modal-foot");
    const cancel = el("button", "cm-btn ghost", t(L, "cancel"));
    cancel.type = "button";
    cancel.addEventListener("click", () => this.closeWorktreeModal());
    const create = el("button", "cm-btn primary", t(L, "worktreeCreate"));
    create.type = "submit";
    this.worktreeCreateBtn = create;
    foot.append(cancel, create);
    box.append(head, body, foot);
    overlay.appendChild(box);
    return overlay;
  }

  /** Submit the modal: validate, then create (close immediately – the new
   *  session arrives as the active session; errors surface as notifications). */
  private submitWorktree(): void {
    const L = this.locale;
    const n = this.worktreeNameInput.value.trim();
    if (!WORKTREE_NAME.test(n) || n.includes("..")) {
      this.showWorktreeError(t(L, "worktreeNameInvalid"));
      this.worktreeNameInput.focus();
      return;
    }
    const b = this.worktreeBranchInput.value.trim();
    this.worktreeCreateBtn.disabled = true;
    this.worktreeCreateBtn.textContent = t(L, "worktreeCreating");
    this.post({ type: "newWorktreeChat", name: n, ...(b ? { branch: b } : {}) });
    this.closeWorktreeModal();
  }

  private fillBranchList(): void {
    this.branchList?.replaceChildren(
      ...this.branchNames.map((b) => {
        const o = document.createElement("option");
        o.value = b;
        return o;
      })
    );
  }

  private showWorktreeError(text: string): void {
    if (!this.worktreeError) return;
    this.worktreeError.textContent = text;
    this.worktreeError.hidden = false;
  }

  /** Inline confirm in a row: remove the chat's worktree (again with force if dirty). */
  private confirmWorktreeRemoval(s: SessionSummary, row: HTMLElement, force: boolean): void {
    if (!s.location || !s.worktree) return;
    const directory = s.location;
    row.dataset.confirming = "1";
    const L = this.locale;
    const text = el(
      "span",
      "session-confirm-text",
      t(L, force ? "worktreeDirtyConfirm" : "worktreeRemoveConfirm", { name: s.worktree })
    );
    const yes = el("button", "cm-btn danger", t(L, "worktreeRemoveYes"));
    yes.type = "button";
    yes.addEventListener("click", (e) => {
      e.stopPropagation();
      yes.disabled = true;
      this.dirtyWorktree = null;
      this.post({ type: "removeWorktree", directory, ...(force ? { force: true } : {}) });
    });
    const no = el("button", "cm-btn ghost", t(L, "cancel"));
    no.type = "button";
    no.addEventListener("click", (e) => {
      e.stopPropagation();
      this.dirtyWorktree = null;
      this.renderSessionList();
    });
    row.replaceChildren(text, yes, no);
    no.focus();
  }

  private renderSessionScope(): void {
    // Without a project only "All" and "Archived" make sense.
    this.sessionScopeBar.hidden = false;
    this.worktreeToggle.hidden = !this.state.projectAvailable;
    this.worktreeNewBtn.hidden = !this.state.projectAvailable;
    for (const b of Array.from(this.sessionScopeBar.children) as HTMLElement[]) {
      if (b.dataset.scope === "project") b.hidden = !this.state.projectAvailable;
      const on = b.dataset.scope === this.state.sessionScope;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    }
  }

  private renderSessionList(): void {
    const list = this.sessionList;
    list.replaceChildren();
    if (this.state.sessions.length === 0) {
      list.appendChild(
        el(
          "li",
          "session-empty",
          t(
            this.locale,
            this.state.sessionScope === "archived"
              ? "noArchivedChats"
              : this.state.projectAvailable && this.state.sessionScope === "project"
                ? "noChatsInProject"
                : "noChatsFound"
          )
        )
      );
      return;
    }
    for (const s of this.state.sessions) {
      const item = el("li", "session-item");
      const row = el("div", "session-row" + (s.id === this.state.activeSessionID ? " active" : ""));
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(s.id === this.state.activeSessionID));
      row.tabIndex = 0;
      const title = s.localTitle ?? s.title;
      const titleEl = el("span", "session-title", title);
      // The title follows its own language (Persian/Arabic → right).
      titleEl.dir = "auto";
      // In the "All projects"/"Archived" scope: the project folder as a marker.
      const folder = this.state.sessionScope !== "project" ? folderName(s.location) : undefined;
      const folderEl = folder ? el("span", "session-folder", folder) : null;
      if (folderEl) folderEl.title = s.location ?? "";
      const meta = el(
        "span",
        "session-meta",
        formatRelative(s.updatedAt, this.locale) + (s.busy ? t(this.locale, "runningSuffix") : "")
      );
      const rename = iconButton("pencil", t(this.locale, "renameTitle"), () =>
        this.startRename(s, row)
      );
      const tabBtn = iconButton("tab", t(this.locale, "openEditorTab"), () => {
        this.closeSessions();
        this.post({ type: "openInEditor", sessionID: s.id });
      });
      const del = iconButton("trash", t(this.locale, "deleteChat"), () =>
        this.confirmDelete(s, row)
      );
      del.classList.add("session-delete");
      const isArchived = this.state.sessionScope === "archived";
      const archive = iconButton(
        isArchived ? "unarchive" : "archive",
        t(this.locale, isArchived ? "unarchiveChat" : "archiveChat"),
        () => this.post({ type: "archiveSession", sessionID: s.id, archived: !isArchived })
      );
      row.append(titleEl);
      if (folderEl) row.append(folderEl);
      let wtRemove: HTMLButtonElement | null = null;
      if (s.worktree) {
        const badge = el("span", "session-worktree");
        badge.append(icon("layers", 11), el("span", undefined, s.worktree));
        // Branch (live): hidden when it equals the worktree name – the
        // badge name says it already.
        if (s.branch && s.branch !== s.worktree) {
          badge.append(el("span", "session-worktree-branch", "· " + s.branch));
        }
        badge.title =
          t(this.locale, "worktreeBadge", { name: s.worktree }) +
          (s.branch && s.branch !== s.worktree
            ? "\n" + t(this.locale, "branchTip", { branch: s.branch })
            : "") +
          "\n" +
          (s.location ?? "");
        row.append(badge);
        wtRemove = iconButton("x", t(this.locale, "worktreeRemove"), () =>
          this.confirmWorktreeRemoval(s, row, false)
        );
      }
      const exportBtn = iconButton("download", t(this.locale, "exportChat"), () =>
        this.post({ type: "exportSession", sessionID: s.id })
      );
      row.append(meta, tabBtn, rename, exportBtn, archive);
      if (wtRemove) row.append(wtRemove);
      row.append(del);
      row.addEventListener("click", (e) => {
        const target = e.target as Node;
        if (
          rename.contains(target) ||
          tabBtn.contains(target) ||
          exportBtn.contains(target) ||
          archive.contains(target) ||
          (wtRemove !== null && wtRemove.contains(target)) ||
          del.contains(target)
        ) {
          return;
        }
        if (row.dataset.confirming === "1") return;
        this.openSession(s.id);
      });
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && e.target === row) this.openSession(s.id);
      });
      item.appendChild(row);
      list.appendChild(item);
      // Removal refused (uncommitted changes): ask again with force – once,
      // on the first chat of that worktree.
      if (this.dirtyWorktree !== null && s.location === this.dirtyWorktree && s.worktree) {
        this.confirmWorktreeRemoval(s, row, true);
        this.dirtyWorktree = null;
      }
    }
  }

  private openSession(id: string): void {
    // The list is a selector: a selection closes it again,
    // so the chosen chat is immediately visible.
    this.closeSessions();
    if (id === this.state.activeSessionID) return;
    this.post({ type: "switchSession", sessionID: id });
    this.state.loading = true;
    this.state.messages = [];
    this.state.attachments = [];
    this.state.permissions = [];
    this.state.questions = [];
    this.state.errorBanner = null;
    this.messageEls.clear();
    this.renderAll();
    this.input.focus();
  }

  /** Confirm deletion – inline in the row (final, incl. subagents). */
  private confirmDelete(s: SessionSummary, row: HTMLElement): void {
    if (row.dataset.confirming === "1") return;
    row.dataset.confirming = "1";
    const L = this.locale;
    const text = el(
      "span",
      "session-confirm-text",
      t(L, "deleteChatConfirm", { title: s.localTitle ?? s.title })
    );
    const yes = el("button", "cm-btn danger", t(L, "deleteChatYes"));
    yes.type = "button";
    yes.addEventListener("click", (e) => {
      e.stopPropagation();
      this.post({ type: "deleteSession", sessionID: s.id });
      row.classList.add("deleting");
      yes.disabled = true;
    });
    const no = el("button", "cm-btn ghost", t(L, "cancel"));
    no.type = "button";
    no.addEventListener("click", (e) => {
      e.stopPropagation();
      this.renderSessionList();
    });
    row.replaceChildren(text, yes, no);
    no.focus();
  }

  private startRename(s: SessionSummary, row: HTMLElement): void {
    if (row.dataset.renaming === "1") return;
    row.dataset.renaming = "1";
    const input = document.createElement("input");
    input.className = "session-rename-input";
    input.value = s.localTitle ?? s.title;
    input.setAttribute("aria-label", t(this.locale, "newTitlePlaceholder"));
    const commit = (): void => {
      const v = input.value.trim();
      if (v.length > 0) this.post({ type: "renameSession", sessionID: s.id, title: v });
      this.renderSessionList();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") commit();
      if (e.key === "Escape") this.renderSessionList();
    });
    input.addEventListener("blur", commit);
    row.replaceChildren(input);
    input.focus();
    input.select();
  }

  private renderMessages(): void {
    const container = this.messagesEl;
    container.replaceChildren();
    this.messageEls.clear();
    this.dirty.clear();
    if (this.state.loading) {
      for (let i = 0; i < 3; i++) {
        const sk = el("div", "msg assistant skeleton");
        sk.appendChild(el("div", "skeleton-line w40"));
        sk.appendChild(el("div", "skeleton-line w90"));
        sk.appendChild(el("div", "skeleton-line w70"));
        container.appendChild(sk);
      }
      return;
    }
    if (this.state.messages.length === 0) {
      container.appendChild(this.buildEmptyState());
      return;
    }
    const lastUser = this.lastMessageOfRole("user");
    const lastAssistant = this.lastMessageOfRole("assistant");
    // Pending revert: dimmed from that point on (it will be discarded).
    const cut = this.state.revert
      ? this.state.messages.findIndex((m) => m.id === this.state.revert?.messageID)
      : -1;
    const total = this.state.messages.length;
    const start = Math.max(0, total - this.renderLimit);
    if (start > 0) container.appendChild(this.buildEarlierButton(start));
    this.lastFlagged.clear();
    for (let i = start; i < total; i++) {
      const msg = this.state.messages[i]!;
      const node = el("div", "msg " + msg.role);
      if (cut >= 0 && i >= cut) node.classList.add("reverted");
      this.fillMessageEl(node, msg, msg.id === lastUser?.id, msg.id === lastAssistant?.id);
      this.messageEls.set(msg.id, node);
      container.appendChild(node);
    }
    this.updateJumpButton();
    this.updatePinnedUser();
    // Rebuilt messages lose the marks → set them again.
    if (this.searchActive()) this.applySearchHighlights(false);
  }

  /** "Show earlier messages (N)" – loads the next block, position stays. */
  private buildEarlierButton(hidden: number): HTMLElement {
    const b = el("button", "earlier-btn", t(this.locale, "earlierMessages", { count: hidden }));
    b.type = "button";
    b.addEventListener("click", () => {
      const box = this.messagesEl;
      const fromBottom = box.scrollHeight - box.scrollTop;
      this.renderLimit += RENDER_LIMIT_STEP;
      this.renderMessages();
      // Keep the view on the same message (do not jump up).
      box.scrollTop = box.scrollHeight - fromBottom;
    });
    return b;
  }

  /**
   * After a busy change, refill what depends on the busy state: last
   * user/assistant message, "Rewind to here" (every user message), "Retry" (error) – only rendered ones count.
   */
  private refreshLastMessages(): void {
    const ids = new Set(this.lastFlagged);
    const lastUser = this.lastMessageOfRole("user");
    const lastAssistant = this.lastMessageOfRole("assistant");
    if (lastUser) ids.add(lastUser.id);
    if (lastAssistant) ids.add(lastAssistant.id);
    for (const m of this.state.messages) {
      if (!this.messageEls.has(m.id)) continue;
      if (m.role === "user" || m.error) ids.add(m.id);
    }
    for (const id of ids) this.scheduleMessageRender(id);
  }

  private buildMessageEl(
    msg: ChatMessageView,
    isLastUser: boolean,
    isLastAssistant: boolean
  ): HTMLElement {
    const wrap = el("div", "msg " + msg.role);
    this.fillMessageEl(wrap, msg, isLastUser, isLastAssistant);
    this.messageEls.set(msg.id, wrap);
    return wrap;
  }

  private renderMessageEl(msg: ChatMessageView): void {
    let node = this.messageEls.get(msg.id);
    if (!node) {
      node = this.buildMessageEl(msg, false, false);
      this.messagesEl.appendChild(node);
    } else {
      this.fillMessageEl(node, msg, false, false);
    }
  }

  /** Appends text to the composer (blank line between), e.g. a command's output. */
  private insertIntoComposer(text: string): void {
    const cur = this.input.value.replace(/\s+$/, "");
    this.input.value = cur ? `${cur}\n\n${text}` : text;
    this.historyIndex = -1;
    this.renderSuggestionPlaceholder();
    this.scheduleDraftSave();
    this.autogrow();
    this.updateComposerDirection();
    this.input.focus();
    this.input.setSelectionRange(this.input.value.length, this.input.value.length);
  }

  private fillMessageEl(
    wrap: HTMLElement,
    msg: ChatMessageView,
    isLastUser: boolean,
    isLastAssistant: boolean
  ): void {
    wrap.classList.remove("user", "assistant", "system", "compaction", "queued");
    wrap.classList.add(msg.role);
    if (msg.compaction) wrap.classList.add("compaction");
    if (msg.queued) wrap.classList.add("queued");
    wrap.dataset.id = msg.id;
    if (isLastUser || isLastAssistant) this.lastFlagged.add(msg.id);
    else this.lastFlagged.delete(msg.id);

    const meta = el("div", "msg-meta");
    meta.appendChild(
      el(
        "span",
        "msg-label",
        msg.role === "user"
          ? t(this.locale, "roleYou")
          : msg.role === "assistant"
            ? "OpenCode"
            : t(this.locale, "roleSystem")
      )
    );
    meta.appendChild(el("span", "msg-time", formatTimestamp(msg.timestamp, this.locale)));
    // Sent while busy and not yet handed to the model: badge + take back.
    if (msg.role === "user" && msg.queued) {
      const badge = el(
        "span",
        "msg-queued",
        t(this.locale, msg.queued === "queue" ? "queuedBadgeQueue" : "queuedBadgeSteer")
      );
      badge.title = t(this.locale, msg.queued === "queue" ? "queuedHintQueue" : "queuedHintSteer");
      meta.appendChild(badge);
      const cancel = iconButton("x", t(this.locale, "cancelQueued"), () => {
        cancel.disabled = true;
        this.post({ type: "cancelQueued", messageID: msg.id });
      });
      cancel.classList.add("msg-queued-cancel");
      meta.appendChild(cancel);
    }
    // Sent by a scheduled prompt (server run or "Run now").
    if (msg.role === "user" && msg.scheduled) {
      const sch = msg.scheduled;
      const badge = el("span", "msg-scheduled");
      const extra =
        sch.manual === true
          ? t(this.locale, "scheduledManual")
          : sch.run !== undefined
            ? t(this.locale, "scheduledRun", { n: sch.run })
            : "";
      const label = el(
        "span",
        "msg-scheduled-name",
        `${t(this.locale, "scheduledBadge")} · ${sch.name}`
      );
      label.dir = "auto";
      badge.append(icon("clock", 11), label);
      if (sch.late) badge.classList.add("late");
      const parts = [sch.name, extra, sch.late ? t(this.locale, "scheduledLate") : ""];
      badge.title = parts.filter((x) => x).join(" · ");
      badge.addEventListener("click", () => this.automations?.open());
      badge.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        this.automations?.open();
      });
      badge.setAttribute("role", "button");
      badge.tabIndex = 0;
      meta.appendChild(badge);
    }
    if (msg.role === "assistant" && msg.model) meta.appendChild(el("span", "msg-model", msg.model));
    if (msg.role === "assistant") {
      const usage = formatUsage(msg.cost, msg.tokens, this.locale);
      if (usage) meta.appendChild(el("span", "msg-usage", usage));
    }
    const actions = el("span", "msg-actions");
    actions.appendChild(
      copyButton("copy", t(this.locale, "copyMessage"), () => this.copyMessage(msg, "markdown"))
    );
    actions.appendChild(
      copyButton("type", t(this.locale, "copyMessagePlain"), () => this.copyMessage(msg, "plain"))
    );
    // Reply: quote this message (or a part of it) in the next prompt.
    if (msg.role !== "system" && this.messageQuoteText(msg).trim().length > 0) {
      actions.appendChild(
        iconButton("reply", t(this.locale, "replyToMessage"), () => this.replyToMessage(msg))
      );
    }
    // Rewind to before this message (server messages only, not
    // during a response and not within the already discarded range).
    if (
      msg.role === "user" &&
      msg.id.startsWith("msg_") &&
      !this.state.busy &&
      !wrap.classList.contains("reverted")
    ) {
      actions.appendChild(
        iconButton("undo", t(this.locale, "rewindHere"), () =>
          this.post({ type: "rewind", messageID: msg.id })
        )
      );
    }
    // Fork: a new chat with the history up to here. On a user message
    // "from here" (before it, the message goes into the composer of the
    // fork – try a different wording); on an answer "after it".
    if (!this.state.busy && !wrap.classList.contains("reverted")) {
      if (msg.role === "user" && msg.id.startsWith("msg_")) {
        actions.appendChild(
          iconButton("fork", t(this.locale, "forkFromHere"), () =>
            this.post({ type: "forkSession", beforeMessageID: msg.id, prefill: msg.text ?? "" })
          )
        );
      } else if (msg.role === "assistant") {
        const next = this.nextUserMessageAfter(msg.id);
        if (next === null || next.id.startsWith("msg_")) {
          actions.appendChild(
            iconButton("fork", t(this.locale, "forkAfterAnswer"), () =>
              this.post(
                next === null
                  ? { type: "forkSession" }
                  : { type: "forkSession", beforeMessageID: next.id }
              )
            )
          );
        }
      }
    }
    if (msg.role === "user" && isLastUser && !this.state.busy) {
      actions.appendChild(
        iconButton("edit", t(this.locale, "editResend"), () => this.editResend(msg))
      );
    }
    if (msg.role === "assistant" && isLastAssistant && !this.state.busy) {
      actions.appendChild(
        iconButton("refresh", t(this.locale, "regenerate"), () => this.post({ type: "retry" }))
      );
    }

    const body = el("div", "msg-body");
    if (msg.role === "user") {
      if (msg.attachments && msg.attachments.length > 0) {
        const chips = el("div", "msg-attachments");
        for (const a of msg.attachments) {
          if (a.kind === "image" && a.dataUrl) {
            const img = document.createElement("img");
            img.className = "msg-attachment-img";
            img.src = a.dataUrl;
            img.alt = a.label;
            img.title = a.label;
            img.loading = "lazy";
            const src = a.dataUrl;
            img.addEventListener("click", () => this.openLightbox(src, a.label));
            chips.appendChild(img);
          } else {
            chips.appendChild(this.buildChip(a, false));
          }
        }
        body.appendChild(chips);
      }
      const md = el("div", "md");
      setMarkdown(md, msg.text ?? "");
      body.appendChild(md);
    } else if (msg.role === "system") {
      if (msg.compaction) {
        body.appendChild(this.buildCompaction(msg.id, msg.compaction));
      } else if (msg.subagentResult) {
        body.appendChild(this.buildSubagentResult(msg.subagentResult, msg.text ?? ""));
      } else {
        const md = el("div", "md");
        setMarkdown(md, msg.text ?? "");
        body.appendChild(md);
      }
    } else {
      body.appendChild(this.buildAssistantBody(msg));
    }
    if (msg.error) {
      const err = el("div", "msg-error");
      err.appendChild(icon("alert", 14));
      err.appendChild(el("span", "msg-error-text", msg.error.message));
      if (msg.error.retryable && !this.state.busy) {
        const retry = el("button", "banner-btn", t(this.locale, "retryButton"));
        retry.type = "button";
        retry.addEventListener("click", () => this.post({ type: "retry" }));
        err.appendChild(retry);
      } else if (!this.state.busy && this.state.activeSessionID) {
        // Not retryable (e.g. a provider timeout):
        // "Continue" lets the agent resume where it stopped.
        const sessionID = this.state.activeSessionID;
        const go = el("button", "banner-btn", t(this.locale, "jobsContinue"));
        go.type = "button";
        go.title = t(this.locale, "jobsContinueHint");
        go.addEventListener("click", () => this.post({ type: "continueSession", sessionID }));
        err.appendChild(go);
      }
      body.appendChild(err);
    }

    // Message actions sit below the message (under the bubble for user messages).
    const footer = el("div", "msg-footer");
    footer.appendChild(actions);
    wrap.replaceChildren(meta, body, footer);
    decorateCodeBlocks(wrap, (m) => this.post(m), this.locale);
    decorateTables(wrap, (m) => this.post(m), this.locale, this.root ?? wrap);
  }

  private buildAssistantBody(msg: ChatMessageView): HTMLElement {
    const holder = el("div", "assistant-body");
    const parts = msg.parts ?? [];
    if (parts.length === 0) {
      if (!msg.error) holder.appendChild(el("div", "typing", "…"));
      return holder;
    }
    for (const part of parts) {
      holder.appendChild(this.buildPart(part));
    }
    const last = parts[parts.length - 1];
    if (last && (last.kind === "text" || last.kind === "reasoning") && last.streaming) {
      const target =
        (holder.querySelector(":scope .md:last-of-type") as HTMLElement | null) ?? holder;
      target.appendChild(el("span", "caret"));
    }
    return holder;
  }

  private buildPart(part: ChatPart): HTMLElement {
    switch (part.kind) {
      case "text": {
        const md = el("div", "md");
        setMarkdown(md, part.text ?? "");
        return md;
      }
      case "reasoning": {
        const det = el("details", "reasoning");
        this.applyOpenState(det, part.id, part.streaming === true);
        det.appendChild(el("summary", "reasoning-summary", t(this.locale, "thinkingLabel")));
        const md = el("div", "md reasoning-md");
        setMarkdown(md, part.text ?? "");
        det.appendChild(md);
        return det;
      }
      case "tool":
        if (part.subagent) return this.buildSubagentCard(part);
        if (part.todos) return this.buildTodoPart(part.todos);
        if (part.questions) return this.buildQuestionPart(part, part.questions);
        if (part.automation) return this.buildAutomationCall(part, part.automation);
        return this.buildToolPart(part);
      case "shell":
        return this.buildShellPart(part);
    }
  }

  private buildToolPart(part: ChatPart): HTMLElement {
    const status = part.toolStatus ?? "running";
    const det = el("details", "tool tool-" + status);
    // Open while the tool is running (or on error); done = collapsed.
    this.applyOpenState(det, part.id, status === "running" || status === "failed");
    const summary = el("summary", "tool-summary");
    summary.appendChild(
      status === "running"
        ? icon("tool", 13)
        : status === "success"
          ? icon("check", 13)
          : icon("alert", 13)
    );
    if (status === "running") summary.appendChild(spinner());
    summary.appendChild(el("span", "tool-name", part.toolName ?? t(this.locale, "toolLabel")));
    // Long-running shell command: hand it over as a background job, the
    // agent continues (POST …/background).
    if (status === "running" && BACKGROUND_TOOLS.has(part.toolName ?? "")) {
      const bg = el("button", "tool-bg", t(this.locale, "toolToBackground"));
      bg.type = "button";
      bg.title = t(this.locale, "toolToBackgroundTitle");
      bg.addEventListener("click", (e) => {
        // Inside <summary>: do not toggle the details.
        e.preventDefault();
        e.stopPropagation();
        bg.disabled = true;
        this.post({ type: "backgroundTools" });
      });
      summary.appendChild(bg);
    }
    // Long summaries (e.g. JSON results) clamped to at most two lines;
    // the full text sits in the expandable area.
    const longSummary = (part.toolSummary?.length ?? 0) > 160;
    if (part.toolSummary) {
      const sum = el("span", "tool-summary tool-sum-text", part.toolSummary);
      if (longSummary) sum.classList.add("clamped");
      // The summary text follows its own language (Persian/Arabic → right).
      sum.dir = "auto";
      summary.appendChild(sum);
    }
    if (part.fileDiffs) {
      const add = part.fileDiffs.reduce((n, f) => n + f.additions, 0);
      const del = part.fileDiffs.reduce((n, f) => n + f.deletions, 0);
      summary.append(el("span", "revert-add", "+" + add), el("span", "revert-del", "−" + del));
    }
    det.appendChild(summary);
    const detail = el("div", "tool-detail");
    for (const f of part.fileDiffs ?? []) detail.appendChild(this.buildToolDiff(f));
    if (longSummary && part.toolSummary) {
      detail.appendChild(el("pre", "tool-detail-pre", part.toolSummary));
    }
    if (part.toolError) detail.appendChild(el("pre", "tool-error", part.toolError));
    if (part.toolDetail) detail.appendChild(el("pre", "tool-detail-pre", part.toolDetail));
    if (detail.children.length > 0) det.appendChild(detail);
    return det;
  }

  /**
   * Colored diff of a tool change (edit/patch): file, +/−, "Open diff" and the hunks;
   * very long diffs are cut off after MAX_DIFF_LINES lines (the editor shows everything).
   */
  private buildToolDiff(f: ToolFileDiff): HTMLElement {
    const L = this.locale;
    const box = el("div", "tool-diff");
    const head = el("div", "tool-diff-head");
    head.append(
      el("span", "changes-name", f.file),
      el("span", "revert-add", "+" + f.additions),
      el("span", "revert-del", "−" + f.deletions)
    );
    const open = el("button", "cm-btn ghost tool-diff-open", t(L, "toolDiffOpen"));
    open.type = "button";
    open.addEventListener("click", () =>
      this.post({ type: "openToolDiff", file: f.file, patch: f.patch })
    );
    head.appendChild(open);
    box.appendChild(head);
    const pre = el("pre", "tool-diff-pre");
    // Header lines (Index/---/+++) removed only BEFORE the first hunk – a
    // deleted line "-- comment" shows up in the patch as "--- comment".
    const all = f.patch.split("\n");
    const firstHunk = all.findIndex((l) => l.startsWith("@@"));
    const lines = (firstHunk >= 0 ? all.slice(firstHunk) : all).filter((l) => l !== "");
    const MAX_DIFF_LINES = 400;
    for (const line of lines.slice(0, MAX_DIFF_LINES)) {
      const cls = line.startsWith("@@")
        ? "d-hunk"
        : line.startsWith("+")
          ? "d-add"
          : line.startsWith("-")
            ? "d-del"
            : "d-ctx";
      pre.appendChild(el("span", cls, line + "\n"));
    }
    if (lines.length > MAX_DIFF_LINES || f.truncated) {
      pre.appendChild(el("span", "d-hunk", t(L, "toolDiffTruncated")));
    }
    box.appendChild(pre);
    return box;
  }

  private subagentResultFor(childID: string): SubagentResult | undefined {
    // After "Continue" there are several results – the newest one counts.
    for (let i = this.state.messages.length - 1; i >= 0; i--) {
      const r = this.state.messages[i]?.subagentResult;
      if (r?.childID === childID) return r;
    }
    return undefined;
  }

  /** Open/closed state of a row: the user's choice (click on the header) takes precedence over the default rule `defaultOpen`. */
  private applyOpenState(det: HTMLDetailsElement, partID: string, defaultOpen: boolean): void {
    det.open = this.partOpen.get(partID) ?? defaultOpen;
    det.addEventListener("click", (e) => {
      // Only clicks on its own header (not on nested rows).
      const summary = (e.target as HTMLElement | null)?.closest("summary");
      if (!summary || summary.parentElement !== det) return;
      // The click only toggles after this handler → new state = !open.
      this.partOpen.set(partID, !det.open);
    });
  }

  private buildSubagentCard(part: ChatPart): HTMLElement {
    const card = el("div", "subagent-card");
    this.subagentCards.set(card, part);
    this.fillSubagentCard(card, part);
    return card;
  }

  private fillSubagentCard(card: HTMLElement, part: ChatPart): void {
    const L = this.locale;
    const sa = part.subagent;
    if (!sa) return;
    const result = sa.sessionID ? this.subagentResultFor(sa.sessionID) : undefined;
    // Precedence: tool error > extension status (jobs API, results,
    // "Continue" – always the newest) > last result message > "running".
    const job = sa.sessionID ? this.subagentStatus[sa.sessionID] : undefined;
    const state = part.toolStatus === "failed" ? "failed" : subagentCardState(job ?? result?.state);
    card.className = "subagent-card " + state;
    card.dataset.child = sa.sessionID ?? "";
    const head = el("div", "subagent-head");
    head.appendChild(
      state === "running"
        ? spinner()
        : icon(state === "done" ? "check" : state === "cancelled" ? "stop" : "alert", 13)
    );
    head.appendChild(el("span", "subagent-agent", sa.agent));
    const desc = el("span", "subagent-desc", sa.description || t(L, "subagentLabel"));
    // The description follows its own language (Persian/Arabic → right).
    desc.dir = "auto";
    head.appendChild(desc);
    const status = el(
      "span",
      "subagent-status",
      t(
        L,
        state === "running"
          ? "subagentRunning"
          : state === "done"
            ? "subagentDone"
            : state === "cancelled"
              ? "subagentCancelled"
              : "subagentFailed"
      )
    );
    const actions = el("div", "subagent-actions");
    actions.appendChild(status);
    const child = sa.sessionID;
    if (child) {
      const open = el("button", "cm-btn", t(L, "subagentOpen"));
      open.type = "button";
      open.addEventListener("click", () => this.post({ type: "openSubagent", sessionID: child }));
      actions.appendChild(open);
      if (state === "running") {
        const stop = el("button", "cm-btn ghost", t(L, "subagentStop"));
        stop.type = "button";
        stop.addEventListener("click", () => this.post({ type: "stopSubagent", sessionID: child }));
        actions.appendChild(stop);
      } else if (state === "cancelled" || state === "failed") {
        // Interrupted: continue in the child session; the parent session
        // receives the new result automatically afterwards.
        const go = el("button", "cm-btn ghost", t(L, "jobsContinue"));
        go.type = "button";
        go.title = t(L, "jobsContinueHint");
        go.addEventListener("click", () =>
          this.post({ type: "continueSession", sessionID: child })
        );
        actions.appendChild(go);
      }
    }
    if (part.toolError) actions.appendChild(el("span", "subagent-error", part.toolError));
    card.replaceChildren(head, actions);
  }

  private refreshSubagentCards(childID?: string): void {
    for (const card of Array.from(
      this.messagesEl.querySelectorAll<HTMLElement>(".subagent-card")
    )) {
      if (childID !== undefined && card.dataset.child !== childID) continue;
      const part = this.subagentCards.get(card);
      if (part) this.fillSubagentCard(card, part);
    }
  }

  /**
   * Compaction divider: "Compacting…" while running (summary streams in),
   * "Context compacted" with the collapsible summary, or the failure reason.
   */
  private buildCompaction(id: string, c: CompactionView): HTMLElement {
    const det = document.createElement("details");
    det.className = "compaction-card " + c.status;
    const head = el("summary", "compaction-summary");
    head.appendChild(icon(c.status === "failed" ? "alert" : "compress", 14));
    const label =
      c.status === "running"
        ? t(this.locale, "compactionRunning")
        : c.status === "failed"
          ? t(this.locale, "compactionFailed", {
              reason: c.error ?? t(this.locale, "errUnknownServer")
            })
          : t(this.locale, "compactionDone");
    head.appendChild(el("span", "compaction-label", label));
    if (c.reason === "auto") {
      head.appendChild(el("span", "compaction-reason", t(this.locale, "compactionAuto")));
    }
    if (c.status === "running") head.appendChild(el("span", "caret"));
    det.appendChild(head);
    if (c.summary.length > 0) {
      const md = el("div", "md compaction-md");
      setMarkdown(md, c.summary);
      det.appendChild(md);
      this.applyOpenState(det, id, false);
    }
    return det;
  }

  private buildSubagentResult(result: SubagentResult, text: string): HTMLElement {
    const L = this.locale;
    const state = subagentCardState(result.state);
    const det = el("details", "subagent-result " + state);
    const summary = el("summary", "subagent-head");
    summary.appendChild(
      icon(state === "done" ? "check" : state === "cancelled" ? "stop" : "alert", 13)
    );
    summary.appendChild(el("span", "subagent-agent", result.agent ?? "subagent"));
    const desc = el(
      "span",
      "subagent-desc",
      result.description ||
        t(
          L,
          state === "done"
            ? "subagentDone"
            : state === "cancelled"
              ? "subagentCancelled"
              : "subagentFailed"
        )
    );
    // The description follows its own language (Persian/Arabic → right).
    desc.dir = "auto";
    summary.appendChild(desc);
    const open = el("button", "cm-btn ghost subagent-open", t(L, "subagentOpen"));
    open.type = "button";
    open.addEventListener("click", (e) => {
      e.preventDefault();
      this.post({ type: "openSubagent", sessionID: result.childID });
    });
    summary.appendChild(open);
    det.appendChild(summary);
    const md = el("div", "md subagent-body");
    setMarkdown(md, text);
    det.appendChild(md);
    return det;
  }

  /** The agent's task list (todowrite) as a checklist. */
  /**
   * `question` tool call: always-open card with every question, its
   * options and the answer the user picked (highlighted); a typed answer
   * that matches no option is shown as "Your answer".
   */
  private buildQuestionPart(part: ChatPart, questions: QuestionItem[]): HTMLElement {
    const L = this.locale;
    const status = part.toolStatus ?? "running";
    const state =
      status === "running" ? "waiting" : status === "success" ? "answered" : "dismissed";
    const box = el("div", "qa-card " + state);
    const head = el("div", "qa-head");
    head.appendChild(icon("chat", 13));
    head.appendChild(
      el(
        "span",
        "qa-title",
        t(L, questions.length > 1 ? "questionCardTitlePlural" : "questionCardTitle")
      )
    );
    const badge = el("span", "qa-status");
    if (state === "waiting") badge.appendChild(spinner());
    else badge.appendChild(icon(state === "answered" ? "check" : "x", 12));
    badge.appendChild(
      el(
        "span",
        "",
        t(
          L,
          state === "waiting"
            ? "questionCardWaiting"
            : state === "answered"
              ? "questionCardAnswered"
              : "questionCardDismissed"
        )
      )
    );
    head.appendChild(badge);
    box.appendChild(head);

    for (const q of questions) {
      const block = el("div", "qa-item");
      if (q.header) {
        const h = el("span", "qa-header", q.header);
        h.dir = "auto";
        block.appendChild(h);
      }
      const text = el("div", "qa-question", q.question);
      text.dir = "auto";
      block.appendChild(text);
      const picked = new Set(q.answers ?? []);
      const list = el("ul", "qa-options");
      for (const o of q.options) {
        const selected = picked.has(o.label);
        const li = el("li", "qa-option" + (selected ? " selected" : ""));
        li.dir = "auto";
        const mark = el("span", "qa-mark" + (q.multiple ? " box" : ""));
        if (selected) mark.appendChild(icon("check", 11));
        li.appendChild(mark);
        const body = el("span", "qa-option-body");
        body.appendChild(el("span", "qa-option-label", o.label));
        if (o.description) body.appendChild(el("span", "qa-option-desc", o.description));
        li.appendChild(body);
        list.appendChild(li);
      }
      if (q.options.length > 0) block.appendChild(list);
      // Answers typed by the user (no matching option).
      const known = new Set(q.options.map((o) => o.label));
      for (const a of q.answers ?? []) {
        if (known.has(a)) continue;
        const own = el("div", "qa-own");
        own.dir = "auto";
        own.appendChild(icon("pencil", 11));
        own.appendChild(el("span", "qa-own-label", t(L, "questionCardOwnAnswer") + ":"));
        own.appendChild(el("span", "qa-own-text", a));
        block.appendChild(own);
      }
      box.appendChild(block);
    }
    return box;
  }

  /**
   * The agent's automation tools: `create` as a card (name, schedule, what
   * runs, status), pause/resume/delete as a compact row – both with
   * "Manage", which opens the scheduled-prompts modal.
   */
  private buildAutomationCall(part: ChatPart, call: AutomationCallView): HTMLElement {
    const L = this.locale;
    const status = part.toolStatus ?? "running";
    const manage = el("button", "cm-btn cm-btn-small auto-call-manage", t(L, "autoCallManage"));
    manage.type = "button";
    manage.addEventListener("click", () => this.automations?.open());
    if (call.op !== "create") {
      const row = el("div", "auto-call-row " + status);
      row.appendChild(
        status === "running"
          ? spinner()
          : icon(call.op === "pause" ? "pause" : call.op === "resume" ? "play" : "trash", 13)
      );
      const key =
        status === "failed"
          ? "autoCallFailedOp"
          : call.op === "pause"
            ? "autoCallPaused"
            : call.op === "resume"
              ? "autoCallResumed"
              : "autoCallDeleted";
      row.appendChild(el("span", "auto-call-text", t(L, key)));
      if (call.id) row.appendChild(el("code", "auto-call-id", call.id));
      row.appendChild(manage);
      if (part.toolError) row.title = part.toolError;
      return row;
    }
    const card = el("div", "auto-call " + status);
    const head = el("div", "auto-call-head");
    head.append(icon("clock", 13), el("span", "auto-call-title", t(L, "autoCallTitle")));
    const badge = el("span", "auto-call-status");
    if (status === "running") badge.appendChild(spinner());
    else badge.appendChild(icon(status === "success" ? "check" : "alert", 12));
    badge.appendChild(
      el(
        "span",
        undefined,
        t(
          L,
          status === "running"
            ? "autoCreating"
            : status === "success"
              ? "autoCallScheduled"
              : "autoCallFailed"
        )
      )
    );
    head.append(badge, manage);
    card.appendChild(head);
    if (call.name) {
      const name = el("div", "auto-call-name", call.name);
      name.dir = "auto";
      card.appendChild(name);
    }
    if (call.trigger) {
      const when = el("div", "auto-when");
      const text = el("span", undefined, describeTrigger(call.trigger, L));
      text.dir = "auto";
      when.append(icon("clock", 12), text);
      if (call.expires && call.trigger.type !== "at") {
        const ends = el("span", "auto-tz", `${t(L, "autoExpires")} ${call.expires}`);
        ends.dir = "auto";
        when.appendChild(ends);
      }
      card.appendChild(when);
    }
    const act = call.action;
    if (act) {
      const what = el("div", "auto-what " + act.type);
      if (act.type === "prompt") {
        if (act.subagent) {
          const to = el("span", "auto-to");
          to.append(icon("agents", 11), el("span", undefined, act.subagent));
          what.appendChild(to);
        }
        const p = el("div", "auto-prompt", act.prompt);
        p.dir = "auto";
        what.appendChild(p);
      } else if (act.type === "shell") {
        const cmd = el("code", "auto-cmd", act.command);
        cmd.dir = "ltr";
        what.append(icon("terminal", 12), cmd);
      } else {
        what.append(icon("tool", 12), el("span", "auto-code", t(L, "autoCodeAction")));
        what.title = act.code;
      }
      card.appendChild(what);
    }
    if (status === "failed" && part.toolError) {
      card.appendChild(el("div", "auto-call-error", part.toolError));
    }
    return card;
  }

  private buildTodoPart(todos: TodoItem[]): HTMLElement {
    const L = this.locale;
    const box = el("div", "todo-card");
    const done = todos.filter((x) => x.status === "completed").length;
    const head = el("div", "todo-head");
    head.appendChild(icon("list", 13));
    head.appendChild(el("span", "todo-title", t(L, "todoTitle")));
    head.appendChild(el("span", "todo-count", `${done}/${todos.length}`));
    box.appendChild(head);
    const list = el("ul", "todo-list");
    for (const item of todos) {
      const li = el("li", "todo-item " + item.status.replace(/[^a-z_]/g, ""));
      // The item text follows its own language (Persian/Arabic → right).
      li.dir = "auto";
      li.appendChild(
        el(
          "span",
          "todo-mark",
          item.status === "completed"
            ? "✓"
            : item.status === "in_progress"
              ? "◐"
              : item.status === "cancelled"
                ? "✕"
                : "○"
        )
      );
      li.appendChild(el("span", "todo-text", item.content));
      list.appendChild(li);
    }
    box.appendChild(list);
    return box;
  }

  private buildShellPart(part: ChatPart): HTMLElement {
    const det = el("details", "tool shell");
    const running = part.streaming === true && !part.output;
    // Open while the command is running (output visible live); closed afterwards.
    this.applyOpenState(det, part.id, part.streaming === true);
    const summary = el("summary", "tool-summary");
    summary.appendChild(icon("terminal", 13));
    if (running) summary.appendChild(spinner());
    summary.appendChild(el("span", "tool-name cmd", "$ " + (part.command ?? "")));
    det.appendChild(summary);
    if (part.output) det.appendChild(el("pre", "shell-output", part.output));
    return det;
  }

  private buildEmptyState(): HTMLElement {
    const box = el("div", "empty-state");
    // Colored logo (passed from the extension as data-logo), otherwise
    // the monochrome chat icon.
    const logo = document.documentElement.dataset.logo;
    if (logo) {
      const img = document.createElement("img");
      img.className = "empty-logo";
      img.src = logo;
      img.alt = "";
      img.width = 48;
      img.height = 48;
      box.appendChild(img);
    } else {
      const mark = icon("chat", 30);
      mark.classList.add("empty-icon");
      box.appendChild(mark);
    }
    box.appendChild(el("div", "empty-title", "OpenCode Chat"));
    box.appendChild(el("div", "empty-sub", t(this.locale, "emptyHint")));
    const list = el("div", "empty-suggestions");
    for (const s of suggestions(this.locale)) {
      const btn = el("button", "suggestion", s);
      btn.type = "button";
      btn.addEventListener("click", () => {
        this.input.value = s;
        this.autogrow();
        this.send();
      });
      list.appendChild(btn);
    }
    box.appendChild(list);
    return box;
  }

  private renderCards(): void {
    this.cardsEl.replaceChildren();
    for (const p of this.state.permissions) this.cardsEl.appendChild(this.buildPermissionCard(p));
    for (const q of this.state.questions) this.cardsEl.appendChild(this.buildQuestionCard(q));
  }

  private buildPermissionCard(card: PermissionCard): HTMLElement {
    const box = el("div", "card permission" + (card.autoApproved ? " card-auto" : ""));
    const head = el("div", "card-head");
    head.appendChild(icon(card.autoApproved ? "check" : "tool", 14));
    head.appendChild(
      el("span", "card-title", t(this.locale, "permissionAllowPrefix") + card.action)
    );
    if (card.autoApproved) {
      head.appendChild(el("span", "card-auto-badge", t(this.locale, "autoApproved")));
    }
    box.appendChild(head);
    if (card.subagent) {
      // Forwarded from a child session: otherwise one would not see who is asking.
      box.appendChild(
        el("div", "card-subagent", t(this.locale, "permFromSubagent", { name: card.subagent }))
      );
    }
    if (card.resources.length > 0) {
      const res = el("div", "card-resources");
      for (const r of card.resources) res.appendChild(el("pre", "resource", r));
      box.appendChild(res);
    }
    if (card.autoApproved) {
      // Auto-approved: no action buttons, the card is rendered dimmed
      // until the request is resolved.
      return box;
    }
    const row = el("div", "card-actions");
    const make = (
      label: string,
      reply: "once" | "always" | "reject",
      cls = ""
    ): HTMLButtonElement => {
      const b = el("button", "card-btn " + cls, label);
      b.type = "button";
      b.addEventListener("click", () => {
        row.replaceChildren(el("span", "card-done", t(this.locale, "responseSent")));
        this.post({
          type: "approvePermission",
          sessionID: card.sessionID,
          requestID: card.id,
          reply
        });
      });
      return b;
    };
    row.append(
      make(t(this.locale, "permAllowOnce"), "once"),
      make(t(this.locale, "permAllowAlways"), "always"),
      make(t(this.locale, "permDeny"), "reject", "danger")
    );
    box.appendChild(row);
    return box;
  }

  /**
   * Question card as a tab widget: every question has its own tab (label = the question's header),
   * answered tabs show a checkmark instead of the number; sending is locked until all
   * questions are answered (option or own answer). With a single question the tab strip is omitted.
   */
  private buildQuestionCard(card: QuestionCard): HTMLElement {
    const locale = this.locale;
    const box = el("div", "card question");
    const head = el("div", "card-head");
    head.appendChild(icon("alert", 14));
    head.appendChild(el("span", "card-title", t(locale, "questionServerTitle")));
    box.appendChild(head);

    const n = card.questions.length;
    // The wire value (opt.value ?? label) is what is collected: question
    // forms (server 2.3.2) answer via the option value, not the label.
    const selections: Set<string>[] = card.questions.map(() => new Set<string>());
    const customs: string[] = card.questions.map(() => "");
    const tabBtns: HTMLButtonElement[] = [];
    const tabInds: HTMLElement[] = [];
    const panels: HTMLElement[] = [];
    let active = 0;

    const isAnswered = (qi: number): boolean => {
      const sel = selections[qi];
      const custom = customs[qi] ?? "";
      return (sel ? sel.size > 0 : false) || custom.trim().length > 0;
    };

    const progressText = el("span", "question-progress-text", "");
    const progressTrack = el("div", "question-progress");
    const progressFill = el("div", "question-progress-fill");
    progressTrack.appendChild(progressFill);

    const row = el("div", "card-actions question-actions");
    const submit = el("button", "card-btn primary question-submit", t(locale, "questionSend"));
    submit.type = "button";
    submit.disabled = true;
    row.append(progressText, submit);

    const refresh = (): void => {
      const done = card.questions.reduce((sum, _q, i) => sum + (isAnswered(i) ? 1 : 0), 0);
      progressText.textContent = t(locale, "questionProgress", { answered: done, total: n });
      progressFill.style.width = (n > 0 ? Math.round((done / n) * 100) : 0) + "%";
      submit.disabled = done < n;
      tabBtns.forEach((b, i) => b.classList.toggle("qtab-done", isAnswered(i)));
      tabInds.forEach((ind, i) => {
        const done = isAnswered(i);
        if (ind.dataset.state !== String(done)) {
          ind.dataset.state = String(done);
          ind.replaceChildren(done ? icon("check", 11) : document.createTextNode(String(i + 1)));
        }
      });
    };

    const activate = (i: number): void => {
      active = i;
      panels.forEach((p, j) => {
        p.hidden = j !== i;
      });
      tabBtns.forEach((b, j) => {
        b.classList.toggle("qtab-active", j === i);
        b.setAttribute("aria-selected", j === i ? "true" : "false");
      });
    };

    if (n > 1) {
      const strip = el("div", "qtabs");
      strip.setAttribute("role", "tablist");
      strip.setAttribute("aria-label", t(locale, "questionServerTitle"));
      card.questions.forEach((q, qi) => {
        const b = el("button", "qtab");
        b.type = "button";
        b.setAttribute("role", "tab");
        b.setAttribute("aria-selected", qi === 0 ? "true" : "false");
        b.title = q.header;
        const ind = el("span", "qtab-ind", String(qi + 1));
        ind.dataset.state = "false";
        const label = el("span", "qtab-label", q.header);
        // The header follows its own language (Persian/Arabic → right).
        label.dir = "auto";
        b.append(ind, label);
        b.addEventListener("click", () => activate(qi));
        strip.appendChild(b);
        tabBtns.push(b);
        tabInds.push(ind);
      });
      // Arrow keys through the tabs (the direction is mirrored in RTL).
      strip.addEventListener("keydown", (e: KeyboardEvent) => {
        const rtl = document.documentElement.getAttribute("dir") === "rtl";
        let next: number | null = null;
        if (e.key === "ArrowRight") next = (active + (rtl ? -1 : 1) + n) % n;
        else if (e.key === "ArrowLeft") next = (active + (rtl ? 1 : -1) + n) % n;
        else if (e.key === "Home") next = 0;
        else if (e.key === "End") next = n - 1;
        if (next !== null) {
          e.preventDefault();
          activate(next);
          tabBtns[next]?.focus();
        }
      });
      box.appendChild(strip);
    }

    box.appendChild(progressTrack);

    const wrap = el("div", "question-panels");
    card.questions.forEach((q, qi) => {
      const panel = el("div", "qpanel");
      panel.setAttribute("role", "tabpanel");
      panel.hidden = qi !== 0;
      const text = q.question !== "" ? q.question : q.header;
      if (text !== "") {
        const qText = el("div", "question-text", text);
        // The question follows its own language (Persian/Arabic → right).
        qText.dir = "auto";
        panel.appendChild(qText);
      }

      const options = el("div", "question-options");
      for (const opt of q.options) {
        const value = opt.value ?? opt.label;
        const o = el("button", "option-row");
        o.type = "button";
        // The option label follows its own language (Persian/Arabic → right).
        o.dir = "auto";
        o.setAttribute("aria-pressed", "false");
        const glyph = el("span", "qopt-glyph" + (q.multiple ? " box" : ""));
        const body = el("span", "qopt-body");
        body.appendChild(el("span", "qopt-label", opt.label));
        if (opt.description) body.appendChild(el("span", "qopt-desc", opt.description));
        o.append(glyph, body);
        o.addEventListener("click", () => {
          if (q.multiple) {
            const sel = selections[qi] ?? new Set<string>();
            if (sel.has(value)) sel.delete(value);
            else sel.add(value);
            const on = sel.has(value);
            o.classList.toggle("selected", on);
            o.setAttribute("aria-pressed", String(on));
            if (on) glyph.replaceChildren(icon("check", 11));
            else glyph.replaceChildren();
          } else {
            for (const other of options.querySelectorAll(".option-row")) {
              other.classList.remove("selected");
              other.setAttribute("aria-pressed", "false");
              other.querySelector(".qopt-glyph")?.replaceChildren();
            }
            o.classList.add("selected");
            o.setAttribute("aria-pressed", "true");
            selections[qi] = new Set([value]);
          }
          refresh();
        });
        options.appendChild(o);
      }
      panel.appendChild(options);

      if (q.custom) {
        const ci = document.createElement("input");
        ci.type = "text";
        ci.dir = "auto";
        ci.className = "custom-answer";
        ci.placeholder = t(locale, "ownAnswerPlaceholder");
        ci.setAttribute("aria-label", t(locale, "ownAnswerLabel"));
        ci.addEventListener("input", () => {
          customs[qi] = ci.value;
          refresh();
        });
        panel.appendChild(ci);
      }
      wrap.appendChild(panel);
      panels.push(panel);
    });
    box.appendChild(wrap);
    box.appendChild(row);

    submit.addEventListener("click", () => {
      const answers: string[][] = card.questions.map((_q, qi) => {
        const custom = (customs[qi] ?? "").trim();
        const base = [...(selections[qi] ?? new Set<string>())];
        return custom.length > 0 ? [...base, custom] : base;
      });
      if (answers.some((a) => a.length === 0)) return;
      row.replaceChildren(el("span", "card-done", t(locale, "responseSent")));
      this.post({ type: "answerQuestion", sessionID: card.sessionID, requestID: card.id, answers });
    });

    activate(0);
    refresh();
    return box;
  }

  private renderBanner(): void {
    const b = this.bannerEl;
    b.replaceChildren();
    b.className = "banner";
    b.hidden = true;
    type BannerButton = { label: string; onClick: () => void };
    const show = (warn: boolean, text: string, ...buttons: (BannerButton | undefined)[]): void => {
      b.className = "banner " + (warn ? "banner-warn" : "banner-err");
      b.appendChild(icon("alert", 15));
      b.appendChild(el("span", "banner-text", text));
      const defs = buttons.filter((x): x is BannerButton => x !== undefined);
      if (defs.length > 0) {
        const actions = el("span", "banner-actions");
        defs.forEach((buttonDef, i) => {
          const button = el(
            "button",
            i === 0 ? "banner-btn" : "banner-btn banner-btn-secondary",
            buttonDef.label
          );
          button.type = "button";
          button.addEventListener("click", buttonDef.onClick);
          actions.appendChild(button);
        });
        b.appendChild(actions);
      }
      b.hidden = false;
    };
    const setup = (labelKey: Parameters<typeof t>[1], action: SetupAction): BannerButton => ({
      label: t(this.locale, labelKey),
      onClick: () => this.post({ type: "setupAction", action })
    });
    // Second option in the offline banner: set the server address manually (when auto-detection found no service).
    const serverUrlBtn = {
      label: t(this.locale, "bannerServerUrlAction"),
      onClick: () => this.post({ type: "setServerUrl" })
    };
    const s = this.state.status;
    // Setup hints take precedence over the connection banners: cause + matching action.
    const issue = this.state.setupIssue;
    if (issue && s !== "connected" && issue.kind !== "no-models") {
      switch (issue.kind) {
        case "cli-missing":
          show(
            false,
            t(this.locale, "setupCliMissing", { env: issue.env }),
            issue.installCommand
              ? setup("setupInstallAction", "install")
              : setup("setupDownloadAction", "download"),
            setup("setupLocateAction", "locateCli"),
            issue.installCommand ? setup("setupDownloadAction", "download") : undefined,
            serverUrlBtn
          );
          return;
        case "cli-outdated":
          show(
            false,
            t(this.locale, "setupCliOutdated", { version: issue.version }),
            setup("setupUpgradeAction", "upgrade"),
            setup("setupLocateAction", "locateCli")
          );
          return;
        case "installing":
          show(true, t(this.locale, "setupInstalling"), setup("setupCheckAgainAction", "retry"));
          return;
        case "starting":
          show(true, t(this.locale, "setupStarting"));
          return;
        case "start-failed":
          // Port taken by another program: switching the port is the fix.
          if (issue.portInUse !== undefined) {
            show(
              false,
              t(this.locale, "setupPortInUse", { port: issue.portInUse }),
              setup("setupChangePortAction", "changePort"),
              setup("setupShowLogAction", "showLog"),
              serverUrlBtn
            );
            return;
          }
          show(
            false,
            t(this.locale, "setupStartFailed", { message: issue.message }),
            setup("setupRetryAction", "retry"),
            setup("setupShowLogAction", "showLog"),
            serverUrlBtn
          );
          return;
      }
    }
    if (issue?.kind === "no-models" && s === "connected") {
      show(
        true,
        t(this.locale, "setupNoModels"),
        setup("setupLoginAction", "login"),
        setup("setupCheckAgainAction", "retry")
      );
      return;
    }
    if (s === "auth-error") {
      show(false, t(this.locale, "bannerAuthText"), {
        label: t(this.locale, "bannerAuthAction"),
        onClick: () => this.post({ type: "setPassword" })
      });
      return;
    }
    if (s === "unreachable") {
      show(
        false,
        t(this.locale, "bannerOfflineText") +
          (this.state.statusDetail ? ": " + this.state.statusDetail : ""),
        {
          label: t(this.locale, "bannerOfflineAction"),
          onClick: () => this.post({ type: "reconnect" })
        },
        serverUrlBtn
      );
      return;
    }
    if (s === "disconnected") {
      show(
        true,
        t(this.locale, "bannerDisconnectedText"),
        {
          label: t(this.locale, "bannerOfflineAction"),
          onClick: () => this.post({ type: "reconnect" })
        },
        serverUrlBtn
      );
      return;
    }
    if (s === "connecting") {
      show(true, t(this.locale, "bannerConnectingText"));
      return;
    }
    if (this.state.errorBanner) {
      show(false, this.state.errorBanner.message, {
        label: t(this.locale, "retryButton"),
        onClick: () => this.post({ type: "retry" })
      });
    }
  }

  private renderChips(): void {
    this.chipsEl.replaceChildren();
    for (const a of this.state.attachments) this.chipsEl.appendChild(this.buildChip(a, true));
  }

  private buildChip(a: AttachmentRef, removable: boolean): HTMLElement {
    const chip = el("span", "chip");
    if (a.kind === "image" && a.dataUrl) {
      const img = document.createElement("img");
      img.className = "chip-thumb";
      img.src = a.dataUrl;
      img.alt = a.label;
      chip.appendChild(img);
    } else {
      chip.appendChild(
        icon(
          a.kind === "file"
            ? "file"
            : a.kind === "selection"
              ? "type"
              : a.kind === "image"
                ? "image"
                : a.kind === "skill"
                  ? "sparkle"
                  : a.kind === "agent"
                    ? "chat"
                    : "folder",
          12
        )
      );
    }
    chip.appendChild(el("span", "chip-label", a.label));
    if (removable) {
      const x = iconButton("x", t(this.locale, "attachmentRemovePrefix") + a.label, () => {
        this.post({ type: "removeAttachment", id: a.id });
      });
      x.classList.add("chip-x");
      chip.appendChild(x);
    }
    return chip;
  }

  /** Shows a message image full screen; a click or Esc closes it. */
  private openLightbox(src: string, alt: string): void {
    if (!this.root) return;
    if (!this.lightboxEl) {
      const box = el("div", "lightbox");
      box.hidden = true;
      box.tabIndex = -1;
      const img = document.createElement("img");
      img.className = "lightbox-img";
      box.appendChild(img);
      box.addEventListener("click", () => this.closeLightbox());
      box.addEventListener("keydown", (e) => {
        if (e.key === "Escape") this.closeLightbox();
      });
      this.root.appendChild(box);
      this.lightboxEl = box;
    }
    const img = this.lightboxEl.querySelector("img.lightbox-img");
    if (img instanceof HTMLImageElement) {
      img.src = src;
      img.alt = alt;
    }
    this.lightboxEl.hidden = false;
    this.lightboxEl.focus();
  }

  private closeLightbox(): void {
    if (this.lightboxEl) this.lightboxEl.hidden = true;
  }

  private renderInput(): void {
    const offline =
      this.state.status === "unreachable" ||
      this.state.status === "disconnected" ||
      this.state.status === "auth-error";
    // Busy deliberately does not lock the input: while the session is working,
    // further messages can be typed and sent (the server accepts them as
    // steering inputs).
    this.input.disabled = offline;
    const empty = this.input.value.trim().length === 0 && this.state.attachments.length === 0;
    // The agent is working and nothing is typed → the same button stops.
    const stopMode = this.state.busy && empty && !offline;
    if (this.sendBtn.classList.contains("stop-mode") !== stopMode) {
      this.sendBtn.classList.toggle("stop-mode", stopMode);
      this.sendBtn.replaceChildren(icon(stopMode ? "stop" : "send", stopMode ? 13 : 15));
    }
    this.sendBtn.disabled = offline || (empty && !stopMode);
    this.renderFloatBar();
    const title = stopMode
      ? t(this.locale, "stopResponse")
      : this.state.busy
        ? t(this.locale, "sendBusyTitle")
        : offline
          ? t(this.locale, "noConnection")
          : t(this.locale, "send");
    this.sendBtn.title = title;
    this.sendBtn.setAttribute("aria-label", title);
  }

  private pushToast(text: string, kind: "info" | "error"): void {
    const id = ++this.toastSeq;
    this.state.toasts.push({ id, text, kind });
    this.renderToasts();
    setTimeout(() => {
      const idx = this.state.toasts.findIndex((t) => t.id === id);
      if (idx >= 0) {
        this.state.toasts.splice(idx, 1);
        this.renderToasts();
      }
    }, 4500);
  }

  private renderToasts(): void {
    this.toastsEl.replaceChildren(
      ...this.state.toasts.map((t) => el("div", "toast toast-" + t.kind, t.text))
    );
  }

  private onScroll(): void {
    const nearBottom =
      this.messagesEl.scrollTop + this.messagesEl.clientHeight >= this.messagesEl.scrollHeight - 48;
    this.autoScroll = nearBottom;
    this.updateJumpButton();
    this.updatePinnedUser();
  }

  /**
   * Pins the latest user message whose top edge has scrolled above the
   * visible area – i.e. the prompt that is currently being worked on. Once
   * scrolling brings it back into view, the previous one takes its place.
   */
  private updatePinnedUser(): void {
    const box = this.messagesEl;
    let target: HTMLElement | undefined;
    if (!this.state.loading && box.clientHeight > 0) {
      const top = box.getBoundingClientRect().top;
      const users = box.querySelectorAll<HTMLElement>(".msg.user");
      for (let i = users.length - 1; i >= 0; i--) {
        const n = users[i]!;
        if (n.getBoundingClientRect().top < top - 1) {
          target = n;
          break;
        }
      }
    }
    const msg = target ? this.state.messages.find((m) => m.id === target.dataset.id) : undefined;
    if (!target || !msg) {
      if (!this.pinnedEl.hidden) {
        this.pinnedEl.hidden = true;
        this.pinnedEl.replaceChildren();
      }
      this.pinnedKey = "";
      this.pinnedExpanded = false;
      return;
    }
    this.pinnedEl.style.top = box.offsetTop + "px";
    const key = `${msg.id}\u0000${msg.text ?? ""}\u0000${this.locale}`;
    if (key === this.pinnedKey && !this.pinnedEl.hidden) return;
    if (!this.pinnedKey.startsWith(msg.id + "\u0000")) this.pinnedExpanded = false;
    this.pinnedKey = key;
    this.renderPinnedUser(msg, target);
  }

  private renderPinnedUser(msg: ChatMessageView, node: HTMLElement): void {
    const pin = this.pinnedEl;
    pin.hidden = false;
    pin.classList.toggle("expanded", this.pinnedExpanded);
    const head = el("div", "pinned-head");
    head.append(
      el("span", "msg-label", t(this.locale, "roleYou")),
      el("span", "msg-time", formatTimestamp(msg.timestamp, this.locale))
    );
    const jump = iconButton("chevron-up", t(this.locale, "pinnedJump"), () =>
      this.jumpToMessage(node)
    );
    jump.classList.add("pinned-jump");
    head.appendChild(jump);
    const text = el("div", "pinned-text md");
    setMarkdown(text, msg.text ?? "");
    const more = el("button", "pinned-more");
    more.type = "button";
    more.textContent = t(this.locale, this.pinnedExpanded ? "showLess" : "showMore");
    more.setAttribute("aria-expanded", String(this.pinnedExpanded));
    more.addEventListener("click", () => {
      this.pinnedExpanded = !this.pinnedExpanded;
      this.renderPinnedUser(msg, node);
    });
    pin.title = t(this.locale, "pinnedJump");
    // The whole box jumps to the message – except links, the buttons and
    // clicks that end a text selection (copying from the pin stays possible).
    pin.onclick = (e) => {
      const target = e.target as Element | null;
      if (target?.closest("a, button")) return;
      if ((window.getSelection()?.toString() ?? "") !== "") return;
      this.jumpToMessage(node);
    };
    pin.replaceChildren(head, text, more);
    // Only offer "Show more" when the collapsed text is actually clipped.
    more.hidden = !this.pinnedExpanded && text.scrollHeight <= text.clientHeight + 1;
    pin.classList.toggle("clipped", !more.hidden);
  }

  /** Scrolls a message to the top of the list and briefly highlights it. */
  private jumpToMessage(node: HTMLElement): void {
    const box = this.messagesEl;
    const top =
      box.scrollTop + node.getBoundingClientRect().top - box.getBoundingClientRect().top - 10;
    if (typeof box.scrollTo === "function") box.scrollTo({ top, behavior: "smooth" });
    else box.scrollTop = top;
    node.classList.remove("pin-flash");
    void node.offsetWidth; // restart the animation on repeated clicks
    node.classList.add("pin-flash");
    window.setTimeout(() => node.classList.remove("pin-flash"), 1600);
  }

  private updateJumpButton(): void {
    this.jumpBtn.hidden = this.autoScroll || this.state.loading;
    if (this.jumpBtn.hidden) this.jumpBtn.classList.remove("has-new");
  }

  private scrollBottom(force: boolean): void {
    if (force || this.autoScroll) this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  private afterContentChange(): void {
    // Task list/subagents can change with every message.
    this.renderJobs();
    // New content while the user is reading further up → dot on the ↓ button.
    if (!this.autoScroll) this.jumpBtn.classList.add("has-new");
    this.scrollBottom(false);
    this.updateJumpButton();
    this.updatePinnedUser();
    this.renderInput();
  }

  private scheduleMessageRender(messageID: string): void {
    this.dirty.add(messageID);
    if (this.rafQueued) return;
    this.rafQueued = true;
    requestAnimationFrame(() => {
      this.rafQueued = false;
      const ids = [...this.dirty];
      this.dirty.clear();
      const lastUser = this.lastMessageOfRole("user");
      const lastAssistant = this.lastMessageOfRole("assistant");
      for (const id of ids) {
        const node = this.messageEls.get(id);
        const msg = this.state.messages.find((m) => m.id === id);
        if (!node || !msg) continue;
        this.fillMessageEl(node, msg, msg.id === lastUser?.id, msg.id === lastAssistant?.id);
      }
      // Streaming replaces the message content → recount hits.
      if (this.searchActive()) this.scheduleSearch(false);
      this.afterContentChange();
    });
  }

  private lastMessageOfRole(role: "user" | "assistant"): ChatMessageView | undefined {
    for (let i = this.state.messages.length - 1; i >= 0; i--) {
      const m = this.state.messages[i];
      if (m && m.role === role) return m;
    }
    return undefined;
  }

  /** The first user message after `id` in the chat (null = none follows). */
  private nextUserMessageAfter(id: string): ChatMessageView | null {
    const msgs = this.state.messages;
    const i = msgs.findIndex((m) => m.id === id);
    if (i < 0) return null;
    for (let j = i + 1; j < msgs.length; j++) {
      const m = msgs[j];
      if (m && m.role === "user") return m;
    }
    return null;
  }

  /** Copies a message as Markdown source or as plain text (Markdown syntax removed). */
  private copyMessage(msg: ChatMessageView, format: "markdown" | "plain"): void {
    let source = msg.text ?? "";
    if (msg.role === "assistant") {
      const parts = (msg.parts ?? [])
        .filter((p) => p.kind === "text")
        .map((p) => p.text ?? "")
        .join("\n\n");
      if (parts.length > 0) source = parts;
    }
    const text = format === "plain" ? markdownToPlainText(source) : source;
    this.post({ type: "copyText", text });
  }

  /** Markdown source of a message for quoting (assistant: its text parts). */
  private messageQuoteText(msg: ChatMessageView): string {
    let text = msg.text ?? "";
    if (msg.role === "assistant") {
      const parts = (msg.parts ?? [])
        .filter((p) => p.kind === "text")
        .map((p) => p.text ?? "")
        .join("\n\n");
      if (parts.length > 0) text = parts;
    }
    return text;
  }

  /** Starts replying to a whole message: shows the quote bar above the composer. */
  private replyToMessage(msg: ChatMessageView): void {
    const text = this.messageQuoteText(msg);
    if (text.trim().length === 0) return;
    this.setReplyQuote({
      name: msg.role === "user" ? t(this.locale, "roleYou") : "OpenCode",
      text
    });
  }

  /** Starts replying to the current text selection (floating button). */
  private applySelectionReply(): void {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const text = sel.toString();
    if (text.trim().length === 0) {
      this.hideSelectionReply();
      return;
    }
    const node = sel.getRangeAt(0).startContainer;
    const holder = node instanceof Element ? node : node.parentElement;
    const msgEl = holder ? holder.closest(".msg") : null;
    const name =
      msgEl?.classList.contains("user") === true
        ? t(this.locale, "roleYou")
        : msgEl
          ? "OpenCode"
          : t(this.locale, "selectionLabel");
    this.setReplyQuote({ name, text });
    this.hideSelectionReply();
  }

  /** Shows or clears the quote bar; the bar names the quoted speaker with a preview. */
  private setReplyQuote(quote: { name: string; text: string } | null): void {
    this.replyQuote = quote;
    if (!quote) {
      this.replyBar.hidden = true;
      this.replyBar.replaceChildren();
      return;
    }
    const preview = markdownToPlainText(quote.text).replace(/\s+/g, " ").trim();
    const short = preview.length > 90 ? preview.slice(0, 90) + "…" : preview;
    this.replyBar.replaceChildren(
      icon("reply", 13),
      el(
        "span",
        "reply-hint-text",
        `${t(this.locale, "replyingTo", { name: quote.name })}: ${short}`
      ),
      iconButton("x", t(this.locale, "editCancel"), () => this.setReplyQuote(null))
    );
    this.replyBar.hidden = false;
  }

  /** (Re)positions the floating selection button, or hides it. */
  private updateSelectionReply(): void {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      this.hideSelectionReply();
      return;
    }
    const range = sel.getRangeAt(0);
    // No layout (e.g. tests): nothing to anchor the button to.
    if (typeof range.getBoundingClientRect !== "function") {
      this.selReplyBtn.hidden = true;
      return;
    }
    const node = range.startContainer;
    const holder = node instanceof Element ? node : node.parentElement;
    if (!holder || !holder.closest(".msg")) {
      this.hideSelectionReply();
      return;
    }
    const rect = range.getBoundingClientRect();
    const top = Math.max(4, Math.round(rect.top - 34));
    const left = Math.min(
      window.innerWidth - 36,
      Math.max(4, Math.round(rect.left + rect.width / 2 - 16))
    );
    this.selReplyBtn.style.top = `${top}px`;
    this.selReplyBtn.style.left = `${left}px`;
    this.selReplyBtn.hidden = false;
  }

  private hideSelectionReply(): void {
    this.selReplyBtn.hidden = true;
  }

  private editResend(msg: ChatMessageView): void {
    this.input.value = msg.text ?? "";
    this.setEditResendMode(true);
    this.renderSuggestionPlaceholder();
    this.autogrow();
    this.updateComposerDirection();
    this.input.focus();
  }

  private setEditResendMode(on: boolean): void {
    this.editResendMode = on;
    this.editHint.hidden = !on;
    if (on) {
      this.editHint.replaceChildren(
        el("span", "edit-hint-text", t(this.locale, "editResendMode")),
        iconButton("x", t(this.locale, "editCancel"), () => this.setEditResendMode(false))
      );
    } else {
      this.editHint.replaceChildren();
    }
  }

  private autogrow(): void {
    this.input.style.height = "auto";
    this.input.style.height = Math.min(this.input.scrollHeight, 160) + "px";
  }

  /**
   * The input field follows the writing direction of the first strong character
   * (Persian/Arabic/Hebrew → right-aligned). Empty or neutral content
   * inherits the direction of the entire surface.
   */
  private updateComposerDirection(): void {
    const dir = textDirectionOf(this.input.value);
    if (dir) {
      this.input.setAttribute("dir", dir);
    } else {
      this.input.removeAttribute("dir");
    }
  }
}

/**
 * Card state: completed → done, cancelled → aborted, failed/error/other →
 * failed, nothing known (i.e. running) → running.
 */
function subagentCardState(
  status: string | undefined
): "running" | "done" | "failed" | "cancelled" {
  if (status === undefined || status === "running") return "running";
  if (status === "completed") return "done";
  if (status === "cancelled") return "cancelled";
  return "failed";
}

/** Long chats: the number of messages the view renders initially. */
const INITIAL_RENDER_LIMIT = 80;
/** How many are added per click on "Show earlier messages". */
const RENDER_LIMIT_STEP = 100;

/** Searchable text of a message (prefilter, lowercased). */
function searchableText(m: ChatMessageView, everything: boolean): string {
  // Off: conversation only (text); on: also thinking, tool rows, diffs, tasks.
  const parts = (m.parts ?? [])
    .filter((p) => everything || p.kind === "text")
    .map((p) =>
      [
        p.text,
        p.toolName,
        p.toolSummary,
        p.toolDetail,
        p.toolError,
        p.command,
        p.output,
        p.subagent?.description,
        ...(p.todos ?? []).map((x) => x.content),
        ...(p.fileDiffs ?? []).map((d) => d.file + "\n" + d.patch)
      ]
        .filter(Boolean)
        .join("\n")
    );
  return [m.text ?? "", ...parts].join("\n").toLowerCase();
}

/**
 * Marks all occurrences of `q` (lowercased) in the text nodes under `root`
 * with `<mark class="search-hit">`; returns them in document order.
 */
function highlightMatches(root: HTMLElement, q: string, thinking: boolean): HTMLElement[] {
  // Conversation only: thinking, tool/shell rows, diffs, tasks, subagent cards are left out.
  const skip =
    "button, textarea, input, .earlier-btn, .msg-meta, .msg-footer" +
    (thinking ? "" : ", .reasoning, details.tool, .todo-card, .subagent-card");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement;
      if (!parent || parent.closest(skip)) {
        return NodeFilter.FILTER_REJECT;
      }
      return (node.nodeValue ?? "").toLowerCase().includes(q)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    }
  });
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  const hits: HTMLElement[] = [];
  for (const node of nodes) {
    const text = node.nodeValue ?? "";
    const lower = text.toLowerCase();
    const frag = document.createDocumentFragment();
    let pos = 0;
    for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, i + q.length)) {
      if (i > pos) frag.appendChild(document.createTextNode(text.slice(pos, i)));
      const mark = document.createElement("mark");
      mark.className = "search-hit";
      mark.textContent = text.slice(i, i + q.length);
      frag.appendChild(mark);
      hits.push(mark);
      pos = i + q.length;
    }
    if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
    node.parentNode?.replaceChild(frag, node);
  }
  return hits;
}

const SEARCH_THINKING_KEY = "opencodeChat.searchThinking";

/** Remembered setting "Search thinking" (default: off). */
function loadSearchThinking(): boolean {
  try {
    return window.localStorage.getItem(SEARCH_THINKING_KEY) === "1";
  } catch {
    return false;
  }
}

function saveSearchThinking(on: boolean): void {
  try {
    window.localStorage.setItem(SEARCH_THINKING_KEY, on ? "1" : "0");
  } catch {
    // Storage not available – then it only applies to this view.
  }
}

/** Elapsed time compact: 45 s, 3 min 05 s, 1 h 02 min. */
function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec} s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ${String(sec % 60).padStart(2, "0")} s`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
}

/** Maximum number of finished rows per section in the background list. */
const MAX_FINISHED_ROWS = 20;

/**
 * Number + word of a chip separated: in very narrow sidebars
 * CSS hides the word (only icon + number), the full text sits in the tooltip.
 */
function chipCount(count: number, word: string): HTMLElement[] {
  return [el("span", "chip-num", String(count)), el("span", "chip-word", " " + word)];
}
