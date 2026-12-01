/**
 * Chat-App des Webviews: hält den lokalen Spiegel des Chat-Zustands,
 * wendet ExtensionToWebview-Nachrichten an und rendert die DOM-Bereiche.
 * Sämtliche Serverkommunikation läuft ausschließlich über das postMessage-
 * Protokoll (WebviewToExtension) an die Extension.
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
  TodoItem,
  WebviewToExtension
} from "../protocol";

/** Eintrag des "/"-Menüs: Server-Befehl, Skill oder Verwaltungs-Aktion. */
type SlashEntry =
  | { kind: "command"; name: string; description?: string }
  | { kind: "skill"; name: string; id: string; description?: string }
  | { kind: "manageSkills"; name: string };
import { isExtensionMessage } from "../protocol";
import { CatalogModal } from "./catalogModal";
import { usageFor } from "../usage";
import { PERMISSION_MODES, type PermissionMode } from "../chat/permissionMode";
import { t, type Locale } from "../i18n";
import { textDirectionOf } from "../uiDirection";
import {
  decorateCodeBlocks,
  el,
  formatCost,
  formatCount,
  formatRelative,
  formatTimestamp,
  formatUsage,
  GAUGE_CIRCUMFERENCE,
  icon,
  iconButton,
  renderMarkdown,
  ringGauge,
  tooltipWrap,
  type IconName
} from "./render";

/** Einträge des Modus-Menüs: die drei Permission-Modi plus Plan-Agent. */
type ModeMenuItem = PermissionMode | "plan";

/** Feste Reihenfolge der Einträge im Modus-Menü (Plan zuletzt). */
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
  /** Umfang der Chat-Liste (Projekt oder alle). */
  sessionScope: SessionScope;
  /** False ohne Workspace-Ordner: Umschalter ausgeblendet. */
  projectAvailable: boolean;
  model: ModelRef | null;
  models: ModelChoice[];
  /** Permission-Modus der eigenen Session (Default "ask"). */
  permissionMode: PermissionMode;
  /** Aktueller Agent der Session (Server-Wahrheit); "plan" = Plan-Modus. */
  agent?: string;
  /** Vorgemerktes Zurückspulen der Session (Leiste + gedimmte Nachrichten). */
  revert?: RevertView;
  /** Verfügbare Slash-Befehle des Servers (Befehlsmenü der Eingabe). */
  commands: CommandItem[];
  /** Skills des Servers (im "/"-Menü, Auswahl hängt einen Skill-Chip an). */
  skills: SkillItem[];
  busy: boolean;
  loading: boolean;
  messages: ChatMessageView[];
  attachments: AttachmentRef[];
  permissions: PermissionCard[];
  questions: QuestionCard[];
  errorBanner: ChatErrorView | null;
  /** Einrichtungs-Zustand (CLI fehlt, Dienst startet, kein Modell, …). */
  setupIssue: SetupIssue | null;
  toasts: Toast[];
  /** Chat-Tabs des Panels (nur im Panel-Webview gefüllt). */
  tabs: PanelTabInfo[];
  activeTabId: string | null;
}

/** Letztes Segment eines Ordnerpfads ("/a/b/proj" → "proj"); undefined ohne Pfad. */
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

/** Obergrenze für per Zwischenablage angehängte Bilder. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** Obergrenze für Dateien aus dem System-Dateidialog (20 MB pro Datei). */
const MAX_LOCAL_FILE_BYTES = 20 * 1024 * 1024;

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
  /** Leiste "Zurückgespult – rückgängig / bestätigen". */
  private revertBar!: HTMLElement;
  /** "/"-Button der Aktionszeile (zählt beim Outside-Klick zum Menü). */
  private slashBtn!: HTMLButtonElement;
  /** Gemeinsamer mousedown-Listener: schließt "/"-Menü und Chat-Liste bei Outside-Klick. */
  private outsidePointer: ((e: MouseEvent) => void) | null = null;
  /** Subagent-Karten → zugehöriger Tool-Part (für Status-Updates). */
  private readonly subagentCards = new WeakMap<HTMLElement, ChatPart>();
  /** Auf-/zugeklappte Tool-, Shell- und Denk-Zeilen (Part-ID → offen); überlebt das Neuzeichnen (Grundregel: „offen, solange es läuft“). */
  private readonly partOpen = new Map<string, boolean>();
  /** Hintergrund-Aufgaben (Jobs) aus der Extension. */
  private jobs: JobView[] = [];
  private jobsToggle!: HTMLElement;
  private jobsDot!: HTMLElement;
  private jobsModal: HTMLElement | null = null;
  private jobsTimer: ReturnType<typeof setInterval> | null = null;
  /** Abschnitt „Beendet“ aufgeklappt; Subagenten mit aufgeklappten Befehlen. */
  private jobsShowFinished = false;
  private readonly jobsExpanded = new Set<string>();
  /** Schwebende Leiste über dem Eingabefeld (Hintergrund + Aufgabenliste). */
  private floatBar!: HTMLElement;
  /** Aufgabenliste in der schwebenden Leiste per Klick aufgeklappt. */
  private todoPopOpen = false;
  private todoPopOutside: ((e: MouseEvent) => void) | null = null;
  /** Zuletzt gezeichneter Inhalt der schwebenden Leiste. */
  private floatBarSignature = "";
  /** Status der Subagenten (Kind-Session → Status) aus der Extension. */
  private subagentStatus: Record<string, SubagentStatus> = {};
  /** Verwaltungs-Modal für Skills und MCP-Server. */
  private catalog: CatalogModal | null = null;
  private headerStatus!: HTMLElement;
  private headerTitle!: HTMLElement;
  /** Modell-Pill in der Composer-Zeile; öffnet das Modell-Menü (Dropdown). */
  private modelPill!: HTMLButtonElement;
  private modelMenu!: HTMLElement;
  private modelMenuOpen = false;
  /** Hervorgehobener Eintrag des Modell-Menüs (-1 = keiner). */
  private modelMenuIndex = -1;
  private modelOutsideClick: ((e: MouseEvent) => void) | null = null;
  /** Permission-Modus-Pill in der Composer-Zeile; öffnet das Modus-Menü. */
  private modePill!: HTMLButtonElement;
  private modeMenu!: HTMLElement;
  private modeMenuOpen = false;
  /** Hervorgehobener Eintrag des Modus-Menüs (-1 = keiner). */
  private modeMenuIndex = -1;
  private modeOutsideClick: ((e: MouseEvent) => void) | null = null;
  /** Re-Positionierung des Modus-Menüs beim Resize (z. B. Sidebar-Ziehen). */
  private modeMenuResize: (() => void) | null = null;
  private sessionPanel!: HTMLElement;
  /** Suche im Chat (Strg+F): Leiste, Treffer (mark-Elemente), aktueller Index. */
  private searchToggle!: HTMLElement;
  private searchBar!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchCount!: HTMLElement;
  private searchHits: HTMLElement[] = [];
  private searchIndex = -1;
  private findTimer: ReturnType<typeof setTimeout> | null = null;
  /** Auch im Denken (reasoning) suchen? Gemerkt im Webview (localStorage). */
  private searchThinking = loadSearchThinking();
  private searchThinkingBtn!: HTMLElement;
  /** Änderungs-Panel (Dateien, die dieser Chat geändert hat). */
  private changesPanel!: HTMLElement;
  /** Menüpunkt „Aufgabenliste“ (experimental.todo); undefined-Zustand = verborgen. */
  private todoItem!: HTMLElement;
  private todoEnabled: boolean | undefined;
  private changesToggle!: HTMLElement;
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
  private cardsEl!: HTMLElement;
  private jumpBtn!: HTMLButtonElement;
  private chipsEl!: HTMLElement;
  /** Composer-Box (position:relative, Anker der Pick-Menüs). */
  private composer!: HTMLDivElement;
  private input!: HTMLTextAreaElement;
  /**
   * Entwurf pro Chat: Schlüssel des Chats, dessen Entwurf gerade im
   * Eingabefeld steht ("" = neuer Chat, undefined = noch keiner geladen).
   */
  private draftKey: string | undefined;
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  /** Prompt-Verlauf des Projekts (neueste zuerst) aus der Extension. */
  private projectHistory: string[] = [];
  /** ↑/↓-Verlauf: Position (-1 = eigener Entwurf), Liste und gemerkter Entwurf. */
  private historyIndex = -1;
  private historyList: string[] = [];
  private historyStash = "";
  private historyNavigating = false;
  private fileInput!: HTMLInputElement;
  private sendBtn!: HTMLButtonElement;
  /** Kontextmenü des Senden-Buttons (Zustellart). */
  private sendMenu!: HTMLElement;
  private sendMenuOutside: ((e: MouseEvent) => void) | null = null;
  private slashMenu!: HTMLElement;
  private editHint!: HTMLElement;
  /** Session-Nutzungszeile über dem Nachrichtenbereich (Tokens + Kosten). */
  private usageRow!: HTMLElement;
  private usageText!: HTMLElement;
  /** Inhalt des Usage-Tooltip (Hover): Detail-Zeilen, pro Render neu. */
  private usageDetail!: HTMLElement;
  /** Ring-Gauge-Wrapper (Trigger + Tooltip) in der Composer-Aktionszeile. */
  private contextTipWrap!: HTMLElement;
  /** Ring-Gauge als Tooltip-Trigger (role="meter", Icon-Groesse). */
  private contextRing!: HTMLButtonElement;
  /** Fortschrittskreis des Gauges (dashoffset = Auslastung). */
  private ringProgress!: SVGCircleElement;
  /** Inhalt des Kontext-Tooltip (Hover): Detail-Zeilen + Kompaktieren. */
  private contextDetail!: HTMLElement;
  /** Kompaktieren-Button, lebt nur im Kontext-Tooltip (Hover). */
  private compactBtn!: HTMLButtonElement;
  private toastsEl!: HTMLElement;
  /** Zahnrad-Button und Drop-Down der Einstellungen (Kopfzeile). */
  private settingsBtn!: HTMLElement;
  private settingsMenu!: HTMLElement;
  private settingsWrap!: HTMLElement;
  private settingsOutsideClick: ((e: MouseEvent) => void) | null = null;
  /** Vollbild-Ansicht fuer Nachrichten-Bilder; erst beim ersten Klick gebaut. */
  private lightboxEl: HTMLDivElement | null = null;

  private readonly messageEls = new Map<string, HTMLElement>();
  /**
   * Lange Chats: nur die letzten `renderLimit` Nachrichten liegen im DOM
   * (Markdown/Hervorhebung kosten pro Nachricht); „Frühere Nachrichten“
   * lädt blockweise nach. Zurückgesetzt bei jedem Chat-Wechsel.
   */
  private renderLimit = INITIAL_RENDER_LIMIT;
  /** Nachrichten, die zuletzt mit „letzte Nachricht“-Aktionen gerendert wurden. */
  private readonly lastFlagged = new Set<string>();
  private readonly dirty = new Set<string>();
  private rafQueued = false;
  private autoScroll = true;
  private editResendMode = false;
  /** Aktiver Eintrag des Befehlsmenüs (-1 = keines). */
  private slashIndex = -1;
  /**
   * Menü per "/"-Button geöffnet: Dann wird auch ohne "/" am Feldanfang
   * gefiltert (Feld leer/beliebiger Text), damit der Klick ohne Tippvorgang
   * das Menü öffnet.
   */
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
    this.outsidePointer = (e: MouseEvent) => this.onOutsidePointer(e);
    document.addEventListener("mousedown", this.outsidePointer, true);
    this.installErrorBridge();
    this.api.onDidReceiveMessage((raw) => this.onMessage(raw));
    this.renderAll();
    void this.api.postMessage({ type: "ready" });
    this.input.focus();
  }

  /**
   * Schickt unbehandelte Webview-Fehler (uncaught Exceptions, ungelöste
   * Promises) in die Diagnose-Logs der Extension – wichtig, weil Webview-
   * Fehler im VS-Code-Fenster oft unsichtbar bleiben.
   */
  private installErrorBridge(): void {
    window.addEventListener("error", (event: ErrorEvent) => {
      const ev = event as ErrorEvent & { lineNumber?: number };
      // event.message trägt bei Skriptfehlern bereits den "Uncaught"-Präfix.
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

  // -------------------------------------------------------------------------
  // DOM-Aufbau (einmalig)
  // -------------------------------------------------------------------------

  private buildDom(): void {
    const root = this.root;
    if (!root) return;
    const app = el("div", "chat-app");

    // Kopfzeile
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
    // Hintergrund-Aufgaben: grüner Punkt, solange im Chat (oder seinen
    // Unter-Sessions) etwas läuft; Klick öffnet die Liste.
    this.jobsToggle = iconButton("agents", t(this.locale, "jobsToggle"), () =>
      this.openJobsModal()
    );
    this.jobsToggle.classList.add("jobs-toggle");
    this.jobsDot = el("span", "jobs-dot");
    this.jobsDot.hidden = true;
    this.jobsToggle.appendChild(this.jobsDot);
    this.buildSettingsMenu();
    header.append(
      this.sessionsToggle,
      this.headerStatus,
      this.headerTitle,
      this.searchToggle,
      this.jobsToggle,
      this.changesToggle,
      newBtn,
      editorBtn,
      this.settingsWrap
    );

    // Tab-Leiste (nur im Panel sichtbar; die Extension sendet die Tabs)
    this.tabStrip = el("div", "tab-strip");
    this.tabStrip.setAttribute("role", "tablist");
    this.tabStrip.setAttribute("aria-label", t(this.locale, "chatTabsLabel"));
    this.tabStrip.hidden = true;

    // Chat-Liste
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
    // Umfang: "Dieses Projekt" / "Alle Projekte" (Segment-Umschalter)
    this.sessionScopeBar = el("div", "session-scope");
    this.sessionScopeBar.setAttribute("role", "group");
    this.sessionScopeBar.setAttribute("aria-label", t(this.locale, "sessionScopeLabel"));
    this.sessionScopeBar.hidden = true;
    const scopes: [SessionScope, "sessionScopeProject" | "sessionScopeAll"][] = [
      ["project", "sessionScopeProject"],
      ["all", "sessionScopeAll"]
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
    this.sessionPanel.append(this.sessionSearch, this.sessionScopeBar, this.sessionList);

    this.changesPanel = el("section", "changes-panel");
    this.changesPanel.hidden = true;
    this.changesPanel.setAttribute("aria-label", t(this.locale, "changesTitle"));

    // Nachrichtenbereich
    const region = el("div", "message-region");
    // Session-Nutzungszeile ganz oben (Tokens + Kosten des gesamten
    // Chats); bei Hover zeigt ein Tooltip die Details (Tokens, Kosten,
    // Kontextauslastung).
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
    // Runder ↓-Button über dem Eingabebereich; Punkt = neue Inhalte, während
    // nach oben gescrollt ist.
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
    this.buildSearchBar();
    region.append(
      this.usageRow,
      this.searchBar,
      this.bannerEl,
      this.messagesEl,
      this.cardsEl,
      this.jumpBtn
    );

    // Eingabe (Claude-artig: ein Feld mit Chips, Eingabe und Aktionszeile)
    const footer = el("footer", "input-area");
    this.editHint = el("div", "edit-hint");
    this.editHint.hidden = true;

    // Ring-Gauge fuer das belegte Kontextfenster; Tooltip bei Hover/Focus zeigt
    // Details plus den Kompaktieren-Button (serverseitige Zusammenfassung),
    // der nur im Tooltip sichtbar ist. Ohne Session verborgen.
    const gauge = ringGauge();
    this.ringProgress = gauge.progress;
    this.contextRing = el("button", "context-ring", gauge.svg);
    this.contextRing.type = "button";
    this.contextRing.setAttribute("role", "meter");
    // Klick darf keinen Fokus zurücklassen – sonst bleibt der Tooltip
    // über :focus-within offen, wenn der Zeiger den Trigger verlässt.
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

    // Modell-Pill in der unteren Composer-Zeile (öffnet das Modell-Menü).
    // Die Denk-Stufe ist ein Punkt-Regler im Modell-Menü selbst.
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

    // Permission-Modus-Pill neben der Modell-Pill (öffnet das Modus-Menü).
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
    this.input.placeholder = t(this.locale, "inputPlaceholder");
    this.input.setAttribute("aria-label", t(this.locale, "inputAriaLabel"));
    this.input.title = t(this.locale, "inputHint");
    this.input.addEventListener("keydown", (e) => this.onInputKey(e));
    this.input.addEventListener("input", () => {
      this.autogrow();
      this.slashIndex = 0;
      // Beim Blättern im Verlauf (z. B. „/review“) kein Befehlsmenü öffnen –
      // sonst übernähmen ↑/↓/Enter das Menü statt des Verlaufs.
      if (this.historyNavigating) this.closeSlashMenu();
      else this.updateSlashMenu();
      this.updateComposerDirection();
      // Eigene Eingabe beendet das Blättern im Verlauf und wird Entwurf.
      if (!this.historyNavigating) this.historyIndex = -1;
      this.scheduleDraftSave();
      // Senden/Stoppen-Button folgt dem Inhalt (leer + busy = Stopp).
      this.renderInput();
    });
    // Beim Ausblenden/Schließen den Entwurf sofort sichern (Reload, Tab zu).
    window.addEventListener("pagehide", () => this.flushDraft());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.flushDraft();
    });
    this.input.addEventListener("paste", (e) => this.onPaste(e));

    // Befehlsmenü für `/` – schwebt über dem Composer.
    this.slashMenu = el("div", "slash-menu");
    this.slashMenu.hidden = true;
    this.slashMenu.setAttribute("role", "listbox");
    this.slashMenu.setAttribute("aria-label", t(this.locale, "commandsLabel"));

    this.sendBtn = el("button", "send-btn");
    this.sendBtn.type = "button";
    this.sendBtn.appendChild(icon("send", 15));
    this.sendBtn.setAttribute("aria-label", t(this.locale, "send"));
    this.sendBtn.title = t(this.locale, "send");
    // Ein Button für Senden und Stoppen: arbeitet der Agent und ist das
    // Eingabefeld leer, stoppt er; sobald Text da ist, sendet er wieder.
    this.sendBtn.addEventListener("click", () => {
      if (this.sendBtn.classList.contains("stop-mode")) this.post({ type: "stop" });
      else this.send();
    });
    // Rechtsklick: Zustellart wählen (jetzt / einreihen / stoppen und senden).
    this.sendBtn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.toggleSendMenu();
    });
    this.sendMenu = this.buildSendMenu();
    const actionsSpacer = el("div", "composer-spacer");
    const composerActions = el("div", "composer-actions");
    // Verstecktes Datei-Feld: öffnet den nativen System-Dateidialog des
    // Webview (auf dem Rechner des Nutzers, nicht im Extension-Host).
    this.fileInput = document.createElement("input");
    this.fileInput.type = "file";
    this.fileInput.multiple = true;
    this.fileInput.style.display = "none";
    this.fileInput.tabIndex = -1;
    this.fileInput.setAttribute("aria-hidden", "true");
    this.fileInput.addEventListener("change", () => this.onLocalFilesPicked());
    composerActions.appendChild(this.fileInput);
    // Anhängen (Paperclip): beliebige Dateien aus dem System-Dialog –
    // erster Button der Aktionszeile. Die aktive Datei und die Auswahl
    // hängen sich jetzt automatisch an, daher gibt es dafür keine
    // eigenen Buttons mehr.
    composerActions.appendChild(
      iconButton("paperclip", t(this.locale, "attachFiles"), () => this.fileInput.click())
    );
    // "/"-Button: öffnet das Befehlsmenü, ohne tippen zu müssen
    // (gleiches Verhalten wie ein "/" am Anfang des Feldes); zweiter
    // Klick schließt es.
    this.slashBtn = iconButton("slash", t(this.locale, "openCommands"), () => this.openSlashMenu());
    composerActions.appendChild(this.slashBtn);
    composerActions.appendChild(this.modelPill);
    // Ring-Gauge hinter der Modell-Pill.
    composerActions.appendChild(this.contextTipWrap);
    composerActions.appendChild(actionsSpacer);
    // Permission-Modus direkt neben Senden: er bestimmt, was beim Senden
    // ohne Rückfrage passieren darf.
    composerActions.appendChild(this.modePill);
    composerActions.appendChild(this.sendBtn);
    const composer = el("div", "composer");
    this.composer = composer;
    // Die Pick-Menüs (Modell, Permission-Modus) sind Kinder des Composers
    // (position: relative) und schweben wie das Befehlsmenü über ihm.
    composer.append(
      this.chipsEl,
      this.slashMenu,
      this.input,
      composerActions,
      this.sendMenu,
      this.modelMenu,
      this.modeMenu
    );
    // Leiste für ein vorgemerktes Zurückspulen (über dem Composer).
    this.revertBar = el("div", "revert-bar");
    this.revertBar.hidden = true;
    this.revertBar.setAttribute("role", "status");
    this.floatBar = el("div", "float-bar");
    this.floatBar.hidden = true;
    // Eine Zeile über der Eingabe: „arbeitet…“, Hintergrund-Aufgaben und
    // Aufgabenliste nebeneinander (die frühere eigene „arbeitet“-Zeile entfällt).
    footer.append(this.editHint, this.floatBar, this.revertBar, composer);

    this.toastsEl = el("div", "toasts");
    this.toastsEl.setAttribute("role", "status");

    app.append(
      header,
      this.tabStrip,
      this.sessionPanel,
      this.changesPanel,
      region,
      footer,
      this.toastsEl
    );
    root.append(app);
  }

  /**
   * Einstellungen-Menü (Zahnrad) in der Kopfzeile. Der Button steht am
   * letzten Platz der Kopfzeile – damit liegt er am rechten Rand
   * (in RTL rückt ihn die CSS-`order` an die erste, ebenfalls rechte
   * Position). Die Liste bietet die Server-/Verbindungsaktionen; der
   * frühere, isolierte "Server neu starten"-Button ist der erste Eintrag.
   */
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
        // Erst fokussieren, dann handeln: ein geöffnetes Modal behält den
        // Fokus und kehrt beim Schließen zum Einstellungs-Button zurück.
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

  /** Öffnet das Einstellungen-Menü; der Outside-Click-Listener läuft nur,
   *  solange das Menü offen ist. */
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

  // -------------------------------------------------------------------------
  // Eingaben des Nutzers
  // -------------------------------------------------------------------------

  private post(message: WebviewToExtension): void {
    void this.api.postMessage(message);
  }

  private onInputKey(e: KeyboardEvent): void {
    // Befehlsmenü steuern, solange es offen ist.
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
          // Kein aktiver Eintrag: Enter sendet normal weiter.
          if (e.key === "Enter") {
            this.send();
            return;
          }
        }
      } else {
        // Menü ohne Treffer geschlossen halten.
        this.slashMenu.hidden = true;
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
      // Alt+Enter: einreihen (nach der laufenden Arbeit zustellen).
      this.send(e.altKey ? "queue" : undefined);
    }
  }

  /** Menü „Jetzt senden / Einreihen / Stoppen und senden“ (Rechtsklick). */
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
      // Ohne Text gibt es nichts zu senden; „Stoppen und senden“ nur bei laufender Antwort.
      row.disabled = empty || (row.dataset.delivery === "interrupt" && !this.state.busy);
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

  // -------------------------------------------------------------------------
  // Entwürfe und Prompt-Verlauf
  // -------------------------------------------------------------------------

  /** Entwurf entprellt an die Extension (workspaceState) schicken. */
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
    // Beim Blättern im Verlauf bleibt der eigene Entwurf der gespeicherte.
    const text = this.historyIndex >= 0 ? this.historyStash : this.input.value;
    this.post({ type: "saveDraft", sessionID: this.draftKey, text });
  }

  /** Eingabefeld auf den Entwurf eines (anderen) Chats umstellen. */
  private loadDraft(key: string, draft: string | undefined): void {
    if (this.draftKey === key) return;
    this.flushDraft();
    this.draftKey = key;
    this.historyIndex = -1;
    this.input.value = draft ?? "";
    this.autogrow();
    this.updateComposerDirection();
    this.renderInput();
  }

  /**
   * Verlauf: ↑ am Anfang des Eingabefelds (bzw. leer) holt den vorigen
   * Prompt, ↓ am Ende den nächsten; hinter dem neuesten kommt der eigene
   * Entwurf zurück. Reihenfolge: Prompts dieses Chats (neueste zuerst),
   * dann die übrigen des Projekts. false = Taste nicht verbraucht (normale
   * Cursor-Bewegung im mehrzeiligen Text).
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
    if (next >= this.historyList.length) return true; // ältester erreicht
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

  /**
   * Sendet die Eingabe. Busy ist keine Sperre mehr: weitere Nachrichten
   * werden vom Server als Steuereingaben angenommen (eingereiht).
   */
  private send(delivery?: SendDelivery): void {
    this.closeSendMenu();
    const text = this.input.value;
    const chips = this.state.attachments;
    if (text.trim().length === 0 && chips.length === 0) return;
    const cmd = this.matchSlashCommand(text);
    if (this.editResendMode) {
      this.post({ type: "editResend", text });
    } else if (cmd) {
      // Befehl-Body nimmt keine Anhänge auf – die Composer-Chips
      // werden lokal geleert (die Extension bestätigt per attachments).
      this.post({ type: "runCommand", name: cmd.name, text: cmd.args });
      this.state.attachments = [];
    } else {
      this.post({
        type: "send",
        text,
        attachments: chips,
        ...(delivery && delivery !== "steer" ? { delivery } : {})
      });
      // Optimistisch leeren: die Nachricht trägt die Chips jetzt selbst.
      // Die Extension bestaetigt anschliessend per attachments-Message.
      this.state.attachments = [];
    }
    this.input.value = "";
    this.historyIndex = -1;
    // Gesendet → Entwurf dieses Chats löschen.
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

  // -------------------------------------------------------------------------
  // Befehlsmenü ("/")
  // -------------------------------------------------------------------------

  /**
   * Treffer des Befehlsmenüs: die Eingabe muss exakt `/\S*` sein
   * (Präfixfilter, Groß-/Kleinschreibung egal). Max. 12 Einträge.
   * Per "/"-Button geöffnet (`slashForced`) zählt der ganze Inhalt als
   * Filter; passt kein Befehl, werden alle angezeigt statt das Menü zu
   * schließen.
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
    // Verwaltung als letzter Eintrag des ungefilterten Menüs.
    if (q.length > 0) return filtered.slice(0, 40);
    const manage: SlashEntry = { kind: "manageSkills", name: t(this.locale, "manageSkills") };
    return [...filtered.slice(0, 40), manage];
  }

  /**
   * Öffnet das Befehlsmenü über den "/"-Button (ohne Tippvorgang); ein
   * zweiter Klick schließt es wieder (Toggle-Verhalten).
   */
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

  /** Rendert das Menü neu; ohne Treffer wird es geschlossen. */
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
        e.preventDefault(); // Fokus im Textfeld behalten
        this.applySlashEntry(c);
      });
      this.slashMenu.appendChild(item);
    }
    this.slashMenu.hidden = false;
  }

  /**
   * Führt einen Menü-Eintrag aus: Befehl → `/name ` ins Feld; Skill →
   * Skill-Chip anhängen (der getippte `/filter` wird entfernt);
   * Verwaltung → Skill-Verwaltung im Extension Host öffnen.
   */
  private applySlashEntry(entry: SlashEntry): void {
    if (entry.kind === "command") {
      this.applySlashCommand(entry.name);
      return;
    }
    if (/^\/\S*$/.test(this.input.value)) this.input.value = "";
    this.closeSlashMenu();
    this.autogrow();
    this.input.focus();
    if (entry.kind === "skill") this.post({ type: "attachSkill", skillID: entry.id });
    else this.catalog?.open("skills");
  }

  /** Füllt das Feld mit `/name ` und schließt das Menü. */
  private applySlashCommand(name: string): void {
    this.input.value = "/" + name + " ";
    this.closeSlashMenu();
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

  /**
   * Zerlegt `name args` in Befehl und Argumente – nur wenn der Name in
   * der Befehlsliste des Servers vorkommt, sonst normale Nachricht.
   */
  private matchSlashCommand(text: string): { name: string; args: string } | null {
    const t = text.trim();
    if (!t.startsWith("/")) return null;
    const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(t);
    if (!m) return null;
    const name = m[1];
    if (!name || !this.state.commands.some((c) => c.name === name)) return null;
    return { name, args: (m[2] ?? "").trim() };
  }

  /** Picker-Eintrag des aktuell gewählten Modells (laut `state.model`). */
  private currentModelChoice(): ModelChoice | undefined {
    const m = this.state.model;
    if (!m) return undefined;
    return this.state.models.find((c) => c.ref.id === m.id && c.ref.providerID === m.providerID);
  }

  /**
   * Modell-Menü (Dropdown der Modell-Pill): Einträge = "Standard" plus
   * alle verfügbaren Modelle, unten die Denk-Stufen als Punkt-Regler.
   */
  private toggleModelMenu(): void {
    if (this.modelMenuOpen) this.closeModelMenu();
    else this.openModelMenu();
  }

  private openModelMenu(): void {
    this.closeSlashMenu();
    // Hervorhebung auf dem aktuell gewählten Eintrag starten.
    const n = this.state.models.length + 1; // +1 = "Standard"-Eintrag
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

  /**
   * Tastatur im geöffneten Modell-Menü: Pfeile wechseln die Hervorhebung,
   * Enter wählt, Escape schließt (Fokus bleibt auf der Pill).
   */
  private onModelMenuKey(e: KeyboardEvent): void {
    if (!this.modelMenuOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      this.closeModelMenu();
      this.modelPill.focus();
      return;
    }
    const n = this.state.models.length + 1; // +1 = "Standard"-Eintrag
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

  /** Eintrag i des Menüs: 0 = "Standard", sonst Modelle[i-1]. */
  private modelMenuItemRef(index: number): ModelRef | null {
    if (index === 0) return null;
    const choice = this.state.models[index - 1];
    return choice ? { id: choice.ref.id, providerID: choice.ref.providerID } : null;
  }

  /** Wählt den Menü-Eintrag i: meldet selectModel und schließt das Menü. */
  private applyModelMenuItem(index: number): void {
    const ref = this.modelMenuItemRef(index);
    this.closeModelMenu();
    this.modelPill.focus();
    this.post({ type: "selectModel", model: ref });
  }

  /**
   * Wählt eine Denk-Stufe: 0 = Standard (keine Variante), sonst
   * Varianten[stufe-1]. Das Menü bleibt geöffnet, der Punkt-Regler
   * aktualisiert sich per modelChanged-Broadcast.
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

  /** Modell ist aktuell gewählt (Variante zählt nicht). */
  private isModelSelected(choice: ModelChoice): boolean {
    const m = this.state.model;
    return !!m && m.id === choice.ref.id && m.providerID === choice.ref.providerID;
  }

  /**
   * Beschreibungzeile eines Modell-Eintrags aus den Server-Metadaten
   * (Provider · Kontext · Vision · Release-Jahr); leer, wenn nichts da ist.
   */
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

  // -------------------------------------------------------------------------
  // Permission-Modus-Menü
  // -------------------------------------------------------------------------

  /** Ist die Session gerade auf dem Plan-Agenten (Server-Wahrheit)? */
  private isPlanActive(): boolean {
    return this.state.agent === "plan";
  }

  /** Label eines Menü-Eintrags (i18n-Kurzform). */
  private modeName(key: ModeMenuItem): string {
    return key === "ask"
      ? t(this.locale, "modeAsk")
      : key === "auto"
        ? t(this.locale, "modeAuto")
        : key === "bypass"
          ? t(this.locale, "modeBypass")
          : t(this.locale, "modePlan");
  }

  /** Beschreibung eines Menü-Eintrags (zweite Menü-Zeile). */
  private modeDesc(key: ModeMenuItem): string {
    return key === "ask"
      ? t(this.locale, "modeAskDesc")
      : key === "auto"
        ? t(this.locale, "modeAutoDesc")
        : key === "bypass"
          ? t(this.locale, "modeBypassDesc")
          : t(this.locale, "modePlanDesc");
  }

  /** Index des aktiven Menü-Eintrags (Plan hat Vorrang vor dem Modus). */
  private selectedModeIndex(): number {
    if (this.isPlanActive()) return MODE_ITEMS.length - 1;
    return Math.max(0, PERMISSION_MODES.indexOf(this.state.permissionMode));
  }

  /** Modus-Pill aktualisieren: Label + Titel (Plan zeigt Listen-Icon). */
  private renderModePill(): void {
    const plan = this.isPlanActive();
    const agent = this.state.agent;
    // Eigener primärer Agent (nicht build/plan): Name vor dem Modus zeigen.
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
   * Füllt das Modus-Menü: Titel plus die drei Permission-Modi und den
   * Plan-Agenten (4. Eintrag; im leeren Chat gilt er für die nächste
   * Session) – je mit Beschreibung und Häkchen beim aktiven Eintrag.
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
      // mousedown statt click: der Fokus bleibt auf der Pill (Pfeiltasten).
      opt.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.applyModeMenuItem(index);
      });
      // QuickPick-Verhalten wie im Modell-Menü: nur die „active“-Klasse
      // an den BESTEHENDEN Zeilen umhängen, nie neu rendern oder
      // scrollIntoView (würde beim Wheel-Scrolling haften bleiben).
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
    // Hervorgehobene Zeile ins Sichtfeld schieben.
    list.querySelector(".mode-item.active")?.scrollIntoView({ block: "nearest" });
  }

  /** Modus-UI aktualisieren: Pill immer, Menü nur wenn offen. */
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
    // Hervorhebung auf dem aktuellen Eintrag starten (Plan hat Vorrang).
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
   * Legt das Modus-Menü horizontal direkt über die Modus-Pill (bündig an
   * deren Inline-Startkante in LTR, Endkante in RTL). Das Pill-Offset hängt
   * von der variablen Modell-Pill-Breite ab und ist daher nicht statisch
   * bekannt; der Composer begrenzt das Menü, es läuft nie hinaus.
   */
  private positionModeMenu(): void {
    const menuW = this.modeMenu.offsetWidth;
    const pillLeft = this.modePill.offsetLeft;
    const pillRight = pillLeft + this.modePill.offsetWidth;
    // Pill steht rechts neben Senden: Menü endet an ihrer Außenkante
    // (LTR rechts, RTL links), damit es nicht über den Rand ragt.
    let left = document.documentElement.dir === "rtl" ? pillLeft : pillRight - menuW;
    left = Math.max(0, Math.min(left, this.composer.clientWidth - menuW));
    this.modeMenu.style.left = `${left}px`;
    this.modeMenu.style.right = "auto";
  }

  /**
   * Tastatur im geöffneten Modus-Menü: Pfeile wechseln die Hervorhebung,
   * Enter wählt, Escape schließt (Fokus bleibt auf der Pill).
   */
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
   * Wählt Menü-Eintrag i: meldet setPermissionMode bzw. enterPlan (Plan;
   * ohne aktive Session gilt die Wahl für die nächste Session). Schließt
   * das Menü.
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
   * Bilder aus der Zwischenablage (Strg+V) einlesen und als Anhänge
   * weiterreichen. Maximale Größe: MAX_IMAGE_BYTES.
   */
  private onPaste(e: ClipboardEvent): void {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || !item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    if (files.length === 0) return;
    e.preventDefault();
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

  /**
   * Aus dem nativen System-Dateidialog gewählte Dateien einlesen und als
   * Anhänge weiterreichen. Die Extension entscheidet, ob eine Datei als
   * Bild-Chip (inline) oder als Datei-Chip (tmp-Datei auf dem Host)
   * erscheint. Maximale Größe: MAX_LOCAL_FILE_BYTES pro Datei.
   */
  private onLocalFilesPicked(): void {
    const files = Array.from(this.fileInput.files ?? []);
    // Eingabe zurücksetzen, damit dieselbe Datei erneut gewählt werden kann.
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

  /**
   * Klick außerhalb: "/"-Menü (zählt Eingabefeld und "/"-Button mit) und
   * Chat-Liste (zählt den Listen-Button mit) schließen.
   */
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

  /** Menüpunkt der Aufgabenliste: Zustand als Häkchen + Beschreibung. */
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

  // -------------------------------------------------------------------------
  // Suche im Chat
  // -------------------------------------------------------------------------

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
    // Strg+F / Cmd+F im Webview (zusätzlich zum VS-Code-Tastenkürzel).
    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        this.openSearch();
      }
    });
  }

  /** Umschalter „Denken durchsuchen“: Zustand, Beschriftung, Hervorhebung. */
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

  /** Entprellt suchen; `jump` = zum (neuesten) Treffer springen. */
  private scheduleSearch(jump: boolean): void {
    if (this.findTimer) clearTimeout(this.findTimer);
    this.findTimer = setTimeout(() => {
      this.findTimer = null;
      this.runSearch(jump);
    }, 150);
  }

  /**
   * Sucht im gesamten Chat: Liegt ein Treffer in einer (noch) nicht
   * gerenderten älteren Nachricht, wird das Render-Fenster bis dorthin
   * erweitert – gezählt und markiert wird dann im DOM (sichtbarer Text).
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
      this.renderMessages(); // setzt die Markierungen selbst
      if (jump) this.focusSearchHit(this.searchHits.length - 1);
      return;
    }
    this.applySearchHighlights(jump);
  }

  /** Markierungen im Nachrichtenbereich neu setzen; `jump` = neuesten Treffer zeigen. */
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
      // Beim Nachzeichnen (Streaming) den aktuellen Treffer halten, ohne zu scrollen.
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

  /** Vor (+1, neuer) / zurück (−1, älter), mit Umlauf. */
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
    // Treffer in zugeklappten Tool-Zeilen sichtbar machen.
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

  // -------------------------------------------------------------------------
  // Hintergrund-Aufgaben (Jobs) und schwebende Leiste
  // -------------------------------------------------------------------------

  /**
   * Chat + alle Unter-Sessions (Subagenten, auch verschachtelt) – über die
   * Kind-Sessions der Jobs und der Subagent-Karten.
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

  /** Jobs dieses Chats: laufende zuerst, dann die zuletzt beendeten. */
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

  /** Punkt am Kopfzeilen-Symbol, schwebende Leiste und offenes Modal aktualisieren. */
  private renderJobs(): void {
    const running = this.chatJobs().filter((j) => j.status === "running").length;
    this.jobsDot.hidden = running === 0;
    this.jobsToggle.classList.toggle("active", running > 0);
    this.renderFloatBar();
    if (this.jobsModal) this.fillJobsModal();
  }

  /** Neueste Aufgabenliste des Chats (letzter todowrite-Aufruf). */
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
   * Schwebende Leiste über dem Eingabefeld: „N laufen im Hintergrund“ (Klick
   * → Liste) und der Fortschritt der Aufgabenliste (Hover/Klick → Liste).
   * Sichtbar auch, wenn der Haupt-Agent schon fertig ist – sonst sähe es so
   * aus, als sei alles erledigt, während Subagenten noch arbeiten.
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
    // Nur neu zeichnen, wenn sich der Inhalt geändert hat – sonst ersetzte
    // jedes Streaming-Update die Leiste (Flackern, offene Liste geht zu).
    // „arbeitet…“ auch, wenn nur noch Subagenten laufen (Haupt-Agent fertig).
    const working = this.state.busy || running > 0;
    // Offene (nicht automatisch freigegebene) Anfragen – auch von Subagenten.
    const waiting = this.state.permissions.filter((p) => !p.autoApproved).length;
    const signature = JSON.stringify([working, running, waiting, showTodos ? todos : null]);
    if (signature === this.floatBarSignature) return;
    this.floatBarSignature = signature;
    if (!showTodos) this.setTodoPopOpen(false);
    bar.replaceChildren();
    if (working) {
      const w = el("span", "float-working");
      w.setAttribute("role", "status");
      w.append(el("span", "spin"), el("span", "working-text", t(L, "working")));
      bar.appendChild(w);
    }
    if (waiting > 0) {
      const chip = el("button", "float-chip waiting-chip");
      chip.type = "button";
      chip.append(icon("alert", 13), el("span", "", t(L, "permWaitingChip", { count: waiting })));
      // Zu den Karten springen (sie stehen über der Eingabe).
      chip.addEventListener("click", () => {
        this.cardsEl.scrollIntoView?.({ block: "nearest" });
        this.cardsEl.querySelector<HTMLButtonElement>(".card-btn")?.focus();
      });
      bar.appendChild(chip);
    }
    if (running > 0) {
      const chip = el("button", "float-chip jobs-chip");
      chip.type = "button";
      // Kurz in der Leiste (passt auch in eine schmale Seitenleiste), voll als Tooltip.
      const long =
        running === 1 ? t(L, "jobsRunningOne") : t(L, "jobsRunningChip", { count: running });
      chip.title = long;
      chip.setAttribute("aria-label", long);
      chip.append(
        el("span", "jobs-dot"),
        el("span", "", t(L, "jobsRunningShort", { count: running }))
      );
      chip.addEventListener("click", () => this.openJobsModal());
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
      // Nur per Klick: Chip öffnet/schließt, Klick außerhalb schließt.
      chip.addEventListener("click", () => this.setTodoPopOpen(!this.todoPopOpen));
      wrap.append(chip, pop);
      bar.appendChild(wrap);
    }
    bar.hidden = bar.children.length === 0;
  }

  /** Aufgabenliste der schwebenden Leiste öffnen/schließen. */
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
    this.jobsModal = overlay;
    this.root?.appendChild(overlay);
    this.fillJobsModal();
    overlay.querySelector<HTMLElement>("button")?.focus();
    // Laufzeit-Anzeige sekündlich aktualisieren, solange das Modal offen ist.
    this.jobsTimer = setInterval(() => this.fillJobsModal(), 1000);
  }

  private closeJobsModal(): void {
    if (this.jobsTimer) clearInterval(this.jobsTimer);
    this.jobsTimer = null;
    this.jobsModal?.remove();
    this.jobsModal = null;
    this.jobsToggle.focus();
  }

  private fillJobsModal(): void {
    const overlay = this.jobsModal;
    if (!overlay) return;
    const L = this.locale;
    const box = el("div", "jobs-box");
    const head = el("div", "jobs-head");
    head.appendChild(el("span", "jobs-title", t(L, "jobsTitle")));
    head.appendChild(iconButton("x", t(L, "jobsClose"), () => this.closeJobsModal()));
    box.appendChild(head);
    const jobs = this.chatJobs();
    const agents = jobs.filter((j) => j.kind === "subagent");
    const agentSessions = new Set(
      agents.flatMap((j) => (j.childSessionID ? [j.childSessionID] : []))
    );
    const commandsOf = (sessionID: string): JobView[] =>
      jobs.filter((j) => j.kind !== "subagent" && j.sessionID === sessionID);
    // Befehle, die keinem bekannten Subagenten gehören (Chat selbst).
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
    const focused = overlay.contains(document.activeElement);
    overlay.replaceChildren(box);
    if (focused) box.querySelector<HTMLElement>("button")?.focus();
  }

  /** Eine Zeile (+ ggf. die Befehle des Subagenten eingerückt darunter). */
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
        ? el("span", "spin")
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
    main.appendChild(el("span", "jobs-status", status));
    li.appendChild(main);
    const actions = el("div", "jobs-actions");
    const child = j.childSessionID;
    const btn = (label: string, msg: WebviewToExtension, title?: string): void => {
      const b = el("button", "cm-btn ghost", label);
      b.type = "button";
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
    // Befehle des Subagenten: laufende sichtbar, beendete nur als Zahl.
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

  /** Lädt die Änderungen des aktuellen Chats (nur bei offenem Panel). */
  private requestChanges(): void {
    if (this.changesPanel.hidden) return;
    if (!this.state.activeSessionID) {
      this.changes = { sessionID: "", files: [], loading: false };
      this.renderChanges();
      return;
    }
    // Sofort „lädt…“ zeigen (bisherige Liste bleibt sichtbar).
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

  /** Schließt die Chat-Liste, z. B. nachdem ein Chat ausgewählt wurde. */
  private closeSessions(): void {
    this.sessionPanel.hidden = true;
    this.sessionsToggle.setAttribute("aria-expanded", "false");
  }

  // -------------------------------------------------------------------------
  // Nachrichten der Extension
  // -------------------------------------------------------------------------

  private onMessage(raw: unknown): void {
    if (this.disposed) return;
    if (!isExtensionMessage(raw)) return;
    switch (raw.type) {
      case "connection":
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
      case "jobs":
        this.jobs = raw.jobs;
        this.renderJobs();
        break;
      case "features":
        this.todoEnabled = raw.todo;
        this.renderTodoItem();
        break;
      case "sessionChanges":
        // Verspätete Antwort für einen anderen Chat (nach Chat-Wechsel) verwerfen.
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
        // Busy-Punkte und Titel der Tabs aktualisieren.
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
        }
        this.state.activeSessionID = raw.sessionID === "" ? null : raw.sessionID;
        // Jeder Chat hat seinen eigenen Entwurf (auch nach Reload/Neustart).
        this.loadDraft(raw.sessionID, raw.draft);
        this.state.messages = raw.messages;
        this.state.busy = raw.busy;
        this.state.attachments = raw.attachments;
        // Kopien: Listen werden lokal verändert (push/filter) – nie die Nachricht selbst.
        this.state.permissions = [...raw.permissions];
        this.state.questions = [...raw.questions];
        this.state.model = raw.model;
        this.state.models = raw.models;
        this.state.permissionMode = raw.permissionMode;
        this.state.agent = raw.agent;
        this.state.revert = raw.revert;
        // Hinweis: Das `usage`-Feld im chatState wird nicht übernommen –
        // renderUsage() berechnet den Wert live aus den Nachrichten
        // (src/usage.ts), damit er sofort nach jedem Schritt aktuell ist.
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
        // Das Kontextfenster (und damit Ring + Usage-Zeile) hängt am
        // gewählten Modell.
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
      case "showCatalog":
        this.catalog?.open(raw.what);
        break;
      case "setInput":
        this.historyIndex = -1;
        this.input.value = raw.text;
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
          // Am Schrittende trägt die Nachricht neue Tokens/Kosten – Ring
          // und Usage-Zeile sofort aktualisieren (sonst erst beim
          // nächsten chatState, d. h. erst mit dem folgenden Prompt).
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
          // Entfernte Nachrichten könnten Tokens/Kosten getragen haben
          // (z. B. Edit-Resend) – Summen neu berechnen.
          this.renderUsage();
        }
        break;
      case "busyChanged":
        if (raw.sessionID !== this.key()) break;
        // Runde beendet → offenes Änderungs-Panel aktualisieren.
        if (this.state.busy && !raw.busy) this.requestChanges();
        this.state.busy = raw.busy;
        // Kein Neuaufbau der Nachrichtenliste (teuer in langen Chats): nur
        // Rahmen + die Nachrichten, deren Aktionen vom Busy-Zustand abhängen.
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
        // Nur übernehmen, wenn das Webview selbst fokussiert ist – sonst
        // würde z. B. der zweite Klick auf das Titelzeilen-Icon (Fokus
        // zurück in den Editor) den Fokus sofort wieder ins Eingabefeld
        // ziehen. Beim ersten Öffnen kann der Panel-Fokus noch ankommen:
        // kurze, begrenzte Wiederholung.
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

  // -------------------------------------------------------------------------
  // Zustand anwenden (Spiegel des Reducers)
  // -------------------------------------------------------------------------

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

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  /** Leiste für das vorgemerkte Zurückspulen (Dateien + Aktionen). */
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

  /** Alles außer Nachrichtenliste und Chat-Liste (günstig, z. B. bei busy). */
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
   * Rendert die Session-Nutzungszeile (oben) und die Kontextzeile (über
   * dem Composer). Beide sind ohne Session verborgen. Der Nutzungsstatus
   * wird hier LIVE aus den aktuellen Nachrichten berechnet (derselbe
   * src/usage.ts wie die Extension) und nicht aus einem Snapshot
   * übernommen – so sind Ring und Zeile nach jedem Schritt der Antwort
   * aktuell, ohne auf das nächste chatState warten zu müssen. Das
   * Ring-Gauge wechselt je nach Auslastung die Farbe (unter 60 % ok,
   * 60–85 % warn, ab 85 % err); fehlt das Kontextfenster des Modells,
   * bleibt der Ring leer und es wird nur die belegte Menge gezeigt. Die
   * Details stehen in den Hover-Tooltips (Kontext: je Wert eine Zeile +
   * Kompaktieren; Usage: Tokens, Kosten, Kontext).
   */
  private renderUsage(): void {
    const usage =
      this.state.activeSessionID !== null
        ? usageFor(this.state.messages, this.state.model, this.state.models)
        : undefined;
    const show = usage !== undefined;
    const total = usage?.contextTotal;
    const pct = usage && total ? Math.min(100, (usage.contextUsed / total) * 100) : 0;

    // Session-Zeile oben (Kurztext + Hover-Tooltip mit Details).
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

    // Kontextzeile über dem Composer (Ring-Gauge + Hover-Tooltip).
    this.contextTipWrap.hidden = !show;
    if (!show || !usage) return;
    // Ohne bekanntes Kontextfenster ist kein Anteil darstellbar – der
    // Ring bleibt leer, die Zeilen zeigen die belegte Menge.
    this.ringProgress.style.strokeDashoffset = String(
      GAUGE_CIRCUMFERENCE * (total ? 1 - pct / 100 : 1)
    );
    this.contextRing.classList.remove("ok", "warn", "err");
    if (!total) this.contextRing.classList.add("ok");
    else if (pct >= 85) this.contextRing.classList.add("err");
    else if (pct >= 60) this.contextRing.classList.add("warn");
    else this.contextRing.classList.add("ok");

    // Tooltip-Inhalt: Titel + je Wert eine Zeile, dann der
    // Kompaktieren-Button (nur hier sichtbar).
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
    // Während der Session arbeitet oder ohne Server ist die
    // Kompaktierung deaktiviert (die Extension prüft das zusätzlich).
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
      // Bei auth-error bringt "neu verbinden" nichts (selbes Passwort) –
      // stattdessen direkt das Passwort-Dialog öffnen.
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

  /** Tab-Leiste des Panels: je Tab ein Klick-/Tastatur-Ziel. */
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
        // Klick auf den Schließen-Button zählt nicht als Tab-Klick.
        if (close.contains(e.target as Node)) return;
        if (!active) this.post({ type: "selectChatTab", id: tab.id });
      });
      item.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && e.target === item && !active) {
          this.post({ type: "selectChatTab", id: tab.id });
        }
      });
      // Mitteltaste schließt den Tab (wie Browser-Tabs).
      item.addEventListener("auxclick", (e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        this.post({ type: "closeChatTab", id: tab.id });
      });
      // Auto-Scroll des Browsers bei mittlerer Maustaste unterbinden.
      item.addEventListener("mousedown", (e) => {
        if (e.button === 1) e.preventDefault();
      });
      strip.appendChild(item);
    }
  }

  /**
   * Modell-Pill: Name des aktuellen Modells plus Denk-Stufe
   * (z. B. "Qwen3.8 27B · high"); ohne Modell "Auto".
   */
  private renderModelPill(): void {
    const m = this.state.model;
    const name = this.currentModelChoice()?.label ?? m?.id ?? t(this.locale, "modelAuto");
    const label = m ? (m.variant ? name + " · " + m.variant : name) : t(this.locale, "modelAuto");
    this.modelPill.replaceChildren(el("span", "model-pill-label", label), icon("chevron-down", 12));
    this.modelPill.title = label;
  }

  /**
   * Füllt das Modell-Menü: Titel, "Standard"-Eintrag, Modell-Liste mit
   * Beschreibung und Häkchen beim aktuellen Modell, unten der Punkt-Regler
   * der Denk-Stufen (nur bei Varianten).
   */
  private renderModelMenu(): void {
    const menu = this.modelMenu;
    menu.replaceChildren();
    menu.appendChild(el("div", "model-menu-title", t(this.locale, "modelMenuTitle")));
    const list = el("div", "model-menu-list");
    // Eintragsindex pro Zeile: 0 = "Standard", danach die Modelle in
    // Listenreihenfolge. myIndex wird pro Aufruf eingefangen, damit die
    // Closure über den korrekten Eintrag verfügt.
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
      // mousedown statt click: der Fokus bleibt auf der Pill (Pfeiltasten).
      opt.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.applyModelMenuItem(myIndex);
      });
      // QuickPick-Verhalten: der Highlight-Cursor folgt der Maus, damit
      // „Hervorhebung“ und „Mausposition“ nie widersprüchlich aussehen.
      // (Das Häkchen markiert weiterhin das tatsächlich gewählte Modell.)
      // Wichtig: nur die „active“-Klasse an den BESTEHENDEN Zeilen
      // umhängen, NICHT neu rendern – ein replaceChildren() +
      // scrollIntoView unter einem stillstehenden Cursor löst beim
      // Wheel-Scrolling endlose Enter/Render-Zyklen aus (die Liste
      // „hängt“, weil jeder Scroll-Schub sofort wieder zunichte geht).
      // Ein scrollIntoView ist hier ohnehin überflüssig: die
      // überflogene Zeile liegt per Definition unter dem Cursor.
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
    // Hervorgehobene Zeile ins Sichtfeld schieben (lange Modell-Listen).
    list.querySelector(".model-item.active")?.scrollIntoView({ block: "nearest" });

    // Denk-Stufen des aktuellen Modells als Punkt-Regler (Claude-artig):
    // Punkt 0 = Standard, danach je Punkt eine Variante.
    const m = this.state.model;
    const choice = this.currentModelChoice();
    const variants = m && choice ? (choice.variants ?? []) : [];
    if (m && variants.length > 0) {
      // Gewählter Punkt: 0 = Standard, danach je Punkt eine Variante
      // (Variante v sitzt an Punkt 1 + indexInVariants).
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

  /** Modell-UI aktualisieren: Pill immer, Menü nur wenn offen. */
  private renderModelControls(): void {
    this.renderModelPill();
    if (this.modelMenuOpen) this.renderModelMenu();
  }

  private renderSessionScope(): void {
    this.sessionScopeBar.hidden = !this.state.projectAvailable;
    for (const b of Array.from(this.sessionScopeBar.children) as HTMLElement[]) {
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
            this.state.projectAvailable && this.state.sessionScope === "project"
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
      // Bei "Alle Projekte": Projektordner der Session als Kennzeichen.
      const folder = this.state.sessionScope === "all" ? folderName(s.location) : undefined;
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
      row.append(titleEl);
      if (folderEl) row.append(folderEl);
      row.append(meta, tabBtn, rename, del);
      row.addEventListener("click", (e) => {
        const target = e.target as Node;
        if (rename.contains(target) || tabBtn.contains(target) || del.contains(target)) return;
        if (row.dataset.confirming === "1") return;
        this.openSession(s.id);
      });
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && e.target === row) this.openSession(s.id);
      });
      item.appendChild(row);
      list.appendChild(item);
    }
  }

  private openSession(id: string): void {
    // Die Liste ist ein Auswahlfeld: eine Auswahl schließt sie wieder,
    // damit der gewählte Chat direkt sichtbar ist.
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

  /** Löschen bestätigen – direkt in der Zeile (endgültig, inkl. Subagenten). */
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
    // Vorgemerktes Zurückspulen: ab dem Punkt gedimmt (wird verworfen).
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
    // Neu aufgebaute Nachrichten verlieren die Markierungen → neu setzen.
    if (this.searchActive()) this.applySearchHighlights(false);
  }

  /** „Frühere Nachrichten anzeigen (N)“ – lädt den nächsten Block, Position bleibt. */
  private buildEarlierButton(hidden: number): HTMLElement {
    const b = el("button", "earlier-btn", t(this.locale, "earlierMessages", { count: hidden }));
    b.type = "button";
    b.addEventListener("click", () => {
      const box = this.messagesEl;
      const fromBottom = box.scrollHeight - box.scrollTop;
      this.renderLimit += RENDER_LIMIT_STEP;
      this.renderMessages();
      // Ansicht an derselben Nachricht halten (nicht nach oben springen).
      box.scrollTop = box.scrollHeight - fromBottom;
    });
    return b;
  }

  /**
   * Nach einem Busy-Wechsel: Aktionen „Bearbeiten“/„Neu erzeugen“ hängen am
   * Busy-Zustand und an der jeweils letzten Nachricht – genau diese (und
   * die zuvor so gerenderten) neu füllen.
   */
  private refreshLastMessages(): void {
    const ids = new Set(this.lastFlagged);
    const lastUser = this.lastMessageOfRole("user");
    const lastAssistant = this.lastMessageOfRole("assistant");
    if (lastUser) ids.add(lastUser.id);
    if (lastAssistant) ids.add(lastAssistant.id);
    // Auch „Bis hierher zurückspulen“ (jede Nutzernachricht) und „Erneut
    // versuchen“ (Fehler) hängen am Busy-Zustand – nur gerenderte zählen.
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

  private fillMessageEl(
    wrap: HTMLElement,
    msg: ChatMessageView,
    isLastUser: boolean,
    isLastAssistant: boolean
  ): void {
    wrap.classList.remove("user", "assistant", "system");
    wrap.classList.add(msg.role);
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
    if (msg.role === "assistant" && msg.model) meta.appendChild(el("span", "msg-model", msg.model));
    if (msg.role === "assistant") {
      const usage = formatUsage(msg.cost, msg.tokens, this.locale);
      if (usage) meta.appendChild(el("span", "msg-usage", usage));
    }
    const actions = el("span", "msg-actions");
    actions.appendChild(
      iconButton("copy", t(this.locale, "copyMessage"), () => this.copyMessage(msg))
    );
    // Zurückspulen bis vor diese Nachricht (nur Server-Nachrichten, nicht
    // während einer Antwort und nicht im bereits verworfenen Bereich).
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
    if (actions.children.length > 0) meta.appendChild(actions);

    const body = el("div", "msg-body");
    if (msg.role === "user") {
      if (msg.attachments && msg.attachments.length > 0) {
        const chips = el("div", "msg-attachments");
        for (const a of msg.attachments) {
          if (a.kind === "image" && a.dataUrl) {
            // Bild gross in der Nachricht zeigen, Klick oeffnet die Lichtbox.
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
      md.innerHTML = renderMarkdown(msg.text ?? "");
      body.appendChild(md);
    } else if (msg.role === "system") {
      // System-/synthetische Nachricht: Text (früher fälschlich als "…"),
      // Subagent-Ergebnisse als einklappbare Karte.
      if (msg.subagentResult) {
        body.appendChild(this.buildSubagentResult(msg.subagentResult, msg.text ?? ""));
      } else {
        const md = el("div", "md");
        md.innerHTML = renderMarkdown(msg.text ?? "");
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
        // Nicht wiederholbar (z. B. Zeitüberschreitung beim Provider):
        // „Weiter“ lässt den Agenten dort fortfahren, wo er aufgehört hat.
        const sessionID = this.state.activeSessionID;
        const go = el("button", "banner-btn", t(this.locale, "jobsContinue"));
        go.type = "button";
        go.title = t(this.locale, "jobsContinueHint");
        go.addEventListener("click", () => this.post({ type: "continueSession", sessionID }));
        err.appendChild(go);
      }
      body.appendChild(err);
    }

    wrap.replaceChildren(meta, body);
    decorateCodeBlocks(wrap, (m) => this.post(m), this.locale);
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
        md.innerHTML = renderMarkdown(part.text ?? "");
        return md;
      }
      case "reasoning": {
        const det = el("details", "reasoning");
        this.applyOpenState(det, part.id, part.streaming === true);
        det.appendChild(el("summary", "reasoning-summary", t(this.locale, "thinkingLabel")));
        const md = el("div", "md reasoning-md");
        md.innerHTML = renderMarkdown(part.text ?? "");
        det.appendChild(md);
        return det;
      }
      case "tool":
        if (part.subagent) return this.buildSubagentCard(part);
        if (part.todos) return this.buildTodoPart(part.todos);
        return this.buildToolPart(part);
      case "shell":
        return this.buildShellPart(part);
    }
  }

  private buildToolPart(part: ChatPart): HTMLElement {
    const status = part.toolStatus ?? "running";
    const det = el("details", "tool tool-" + status);
    // Offen, solange das Tool läuft (bzw. bei Fehler); fertig = zugeklappt.
    // Früher öffnete jede Zeile mit Detailtext – live trägt jede Zeile die
    // Tool-Eingabe als Detail, damit blieben alle Zeilen offen.
    this.applyOpenState(det, part.id, status === "running" || status === "failed");
    const summary = el("summary", "tool-summary");
    summary.appendChild(
      status === "running"
        ? icon("tool", 13)
        : status === "success"
          ? icon("check", 13)
          : icon("alert", 13)
    );
    if (status === "running") summary.appendChild(el("span", "spin"));
    summary.appendChild(el("span", "tool-name", part.toolName ?? t(this.locale, "toolLabel")));
    // Lange Zusammenfassungen (z. B. JSON-Ergebnisse) höchstens zweizeilig;
    // der volle Text steht im aufklappbaren Bereich.
    const longSummary = (part.toolSummary?.length ?? 0) > 160;
    if (part.toolSummary) {
      const sum = el("span", "tool-summary tool-sum-text", part.toolSummary);
      if (longSummary) sum.classList.add("clamped");
      summary.appendChild(sum);
    }
    if (part.fileDiffs) {
      // Geänderte Zeilen direkt in der Kopfzeile; aufgeklappt folgt der Diff.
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
   * Farbiger Diff einer Tool-Änderung (edit/patch): Datei, +/−, „Diff
   * öffnen“ und die Hunks. Sehr lange Diffs werden nach MAX_DIFF_LINES
   * Zeilen abgeschnitten (der Editor zeigt alles).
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
    // Kopfzeilen (Index/---/+++) nur VOR dem ersten Hunk entfernen – eine
    // gelöschte Zeile „-- Kommentar“ erscheint im Patch als „--- Kommentar“.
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
    // Nach „Weiter“ gibt es mehrere Ergebnisse – das neueste zählt.
    for (let i = this.state.messages.length - 1; i >= 0; i--) {
      const r = this.state.messages[i]?.subagentResult;
      if (r?.childID === childID) return r;
    }
    return undefined;
  }

  /** Auf-/Zu-Zustand einer Zeile: die Wahl des Nutzers (Klick auf die Kopfzeile) hat Vorrang vor der Grundregel `defaultOpen`. */
  private applyOpenState(det: HTMLDetailsElement, partID: string, defaultOpen: boolean): void {
    det.open = this.partOpen.get(partID) ?? defaultOpen;
    det.addEventListener("click", (e) => {
      // Nur Klicks auf die eigene Kopfzeile (nicht auf verschachtelte Zeilen).
      const summary = (e.target as HTMLElement | null)?.closest("summary");
      if (!summary || summary.parentElement !== det) return;
      // Der Klick schaltet erst nach diesem Handler um → neuer Zustand = !open.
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
    // Vorrang: Tool-Fehler > Ergebnis-Nachricht > Server-Status (Jobs-API /
    // outcome) > „läuft“ (noch nichts bekannt).
    const job = sa.sessionID ? this.subagentStatus[sa.sessionID] : undefined;
    const state = part.toolStatus === "failed" ? "failed" : subagentCardState(job ?? result?.state);
    card.className = "subagent-card " + state;
    card.dataset.child = sa.sessionID ?? "";
    const head = el("div", "subagent-head");
    head.appendChild(
      state === "running"
        ? el("span", "spin")
        : icon(state === "done" ? "check" : state === "cancelled" ? "stop" : "alert", 13)
    );
    head.appendChild(el("span", "subagent-agent", sa.agent));
    head.appendChild(el("span", "subagent-desc", sa.description || t(L, "subagentLabel")));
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
        // Unterbrochen: in der Kind-Session weitermachen; die Eltern-Session
        // erhält danach automatisch das neue Ergebnis.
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

  /** Karten aktualisieren (ein Kind nach seinem Ergebnis, ohne ID alle). */
  private refreshSubagentCards(childID?: string): void {
    for (const card of Array.from(
      this.messagesEl.querySelectorAll<HTMLElement>(".subagent-card")
    )) {
      if (childID !== undefined && card.dataset.child !== childID) continue;
      const part = this.subagentCards.get(card);
      if (part) this.fillSubagentCard(card, part);
    }
  }

  /** Einklappbare Ergebnis-Karte eines Subagenten. */
  private buildSubagentResult(result: SubagentResult, text: string): HTMLElement {
    const L = this.locale;
    const state = subagentCardState(result.state);
    const det = el("details", "subagent-result " + state);
    const summary = el("summary", "subagent-head");
    summary.appendChild(
      icon(state === "done" ? "check" : state === "cancelled" ? "stop" : "alert", 13)
    );
    summary.appendChild(el("span", "subagent-agent", result.agent ?? "subagent"));
    summary.appendChild(
      el(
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
      )
    );
    const open = el("button", "cm-btn ghost subagent-open", t(L, "subagentOpen"));
    open.type = "button";
    open.addEventListener("click", (e) => {
      e.preventDefault();
      this.post({ type: "openSubagent", sessionID: result.childID });
    });
    summary.appendChild(open);
    det.appendChild(summary);
    const md = el("div", "md subagent-body");
    md.innerHTML = renderMarkdown(text);
    det.appendChild(md);
    return det;
  }

  /** Aufgabenliste des Agenten (todowrite) als Checkliste. */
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
    // Offen, solange der Befehl läuft (Ausgabe live sichtbar); danach zu.
    this.applyOpenState(det, part.id, part.streaming === true);
    const summary = el("summary", "tool-summary");
    summary.appendChild(icon("terminal", 13));
    if (running) summary.appendChild(el("span", "spin"));
    summary.appendChild(el("span", "tool-name cmd", "$ " + (part.command ?? "")));
    det.appendChild(summary);
    if (part.output) det.appendChild(el("pre", "shell-output", part.output));
    return det;
  }

  private buildEmptyState(): HTMLElement {
    const box = el("div", "empty-state");
    // Farbiges Logo (von der Extension als data-logo übergeben), sonst
    // das einfarbige Chat-Symbol.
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
      // Weitergeleitet aus einer Kind-Session: sonst sähe man nicht, wer fragt.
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
      // Automatisch freigegeben: keine Aktionsknöpfe, die Karte wird
      // gedimmt gerendert, bis der Request aufgelöst ist.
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
   * Frage-Karte als Tab-Widget: jede Frage hat eigenen Tab (Label = Header
   * der Frage), beantwortete Tabs zeigen ein Häkchen statt der Nummer.
   * Senden ist gesperrt, bis alle Fragen beantwortet sind (Option oder
   * eigene Antwort). Bei nur einer Frage entfällt die Tab-Leiste.
   */
  private buildQuestionCard(card: QuestionCard): HTMLElement {
    const locale = this.locale;
    const box = el("div", "card question");
    const head = el("div", "card-head");
    head.appendChild(icon("alert", 14));
    head.appendChild(el("span", "card-title", t(locale, "questionServerTitle")));
    box.appendChild(head);

    const n = card.questions.length;
    // Gesammelt wird der Wire-Wert (opt.value ?? label): Frage-Forms
    // (Server 2.3.2) antworten über den Option-Wert, nicht das Label.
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
        b.append(ind, el("span", "qtab-label", q.header));
        b.addEventListener("click", () => activate(qi));
        strip.appendChild(b);
        tabBtns.push(b);
        tabInds.push(ind);
      });
      // Pfeiltasten durch die Tabs (in RTL spiegelt sich die Richtung).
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
      if (text !== "") panel.appendChild(el("div", "question-text", text));

      const options = el("div", "question-options");
      for (const opt of q.options) {
        const value = opt.value ?? opt.label;
        const o = el("button", "option-row");
        o.type = "button";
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
          // Erste Aktion primär, weitere sekundär.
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
    // Zweite Option im Offline-Banner: Server-Adresse manuell setzen (z. B.
    // wenn die automatische Service-Erkennung keinen Dienst gefunden hat).
    const serverUrlBtn = {
      label: t(this.locale, "bannerServerUrlAction"),
      onClick: () => this.post({ type: "setServerUrl" })
    };
    const s = this.state.status;
    // Einrichtungs-Hinweise haben Vorrang vor den Verbindungs-Bannern: Sie
    // nennen die eigentliche Ursache und bieten die passende Aktion an.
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

  /** Zeigt ein Nachrichten-Bild im Vollbild an; Klick oder Esc schliesst. */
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
    // Busy sperrt die Eingabe bewusst nicht: während die Session arbeitet,
    // dürfen weitere Nachrichten eintippen und gesendet werden (der Server
    // nimmt sie als Steuereingaben an).
    this.input.disabled = offline;
    const empty = this.input.value.trim().length === 0 && this.state.attachments.length === 0;
    // Arbeitet der Agent und ist nichts eingegeben → derselbe Button stoppt.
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

  // -------------------------------------------------------------------------
  // Scrollverhalten
  // -------------------------------------------------------------------------

  private onScroll(): void {
    const nearBottom =
      this.messagesEl.scrollTop + this.messagesEl.clientHeight >= this.messagesEl.scrollHeight - 48;
    this.autoScroll = nearBottom;
    this.updateJumpButton();
  }

  private updateJumpButton(): void {
    this.jumpBtn.hidden = this.autoScroll || this.state.loading;
    if (this.jumpBtn.hidden) this.jumpBtn.classList.remove("has-new");
  }

  private scrollBottom(force: boolean): void {
    if (force || this.autoScroll) this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  private afterContentChange(): void {
    // Aufgabenliste/Subagenten können sich mit jeder Nachricht ändern.
    this.renderJobs();
    // Neue Inhalte, während der Nutzer weiter oben liest → Punkt am ↓-Button.
    if (!this.autoScroll) this.jumpBtn.classList.add("has-new");
    this.scrollBottom(false);
    this.updateJumpButton();
    this.renderInput();
  }

  // -------------------------------------------------------------------------
  // Gezieltes Rendering (Streaming)
  // -------------------------------------------------------------------------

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
      // Streaming ersetzt den Inhalt der Nachricht → Treffer neu zählen.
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

  // -------------------------------------------------------------------------
  // Aktionen
  // -------------------------------------------------------------------------

  private copyMessage(msg: ChatMessageView): void {
    if (msg.role === "user") {
      this.post({ type: "copyText", text: msg.text ?? "" });
      return;
    }
    const parts = (msg.parts ?? [])
      .filter((p) => p.kind === "text")
      .map((p) => p.text ?? "")
      .join("\n\n");
    this.post({ type: "copyText", text: parts.length > 0 ? parts : (msg.text ?? "") });
  }

  private editResend(msg: ChatMessageView): void {
    this.input.value = msg.text ?? "";
    this.setEditResendMode(true);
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
   * Das Eingabefeld folgt der Schreibrichtung des ersten starken Zeichens
   * (Persisch/Arabisch/Hebräisch → rechtsbündig). Leerer bzw. neutraler
   * Inhalt erbt die Richtung der gesamten Oberfläche.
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
 * Kartenzustand aus Ergebnis- bzw. Server-Status: completed → fertig,
 * cancelled → abgebrochen, failed/error/sonstiges Ende → fehlgeschlagen,
 * nichts bekannt (bzw. running) → läuft.
 */
function subagentCardState(
  status: string | undefined
): "running" | "done" | "failed" | "cancelled" {
  if (status === undefined || status === "running") return "running";
  if (status === "completed") return "done";
  if (status === "cancelled") return "cancelled";
  return "failed";
}

/** Lange Chats: so viele Nachrichten rendert die Ansicht zunächst … */
const INITIAL_RENDER_LIMIT = 80;
/** … und so viele kommen pro Klick auf „Frühere Nachrichten“ dazu. */
const RENDER_LIMIT_STEP = 100;

/** Durchsuchbarer Text einer Nachricht (Vorfilter, klein geschrieben). */
function searchableText(m: ChatMessageView, everything: boolean): string {
  // Aus: nur das Gespräch (Nachrichtentext + Antwort-Text); an: auch Denken,
  // Tool-Zeilen (gelesene/geänderte Dateien, Shell), Diffs, Aufgaben.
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
 * Markiert alle Vorkommen von `q` (klein geschrieben) in den Textknoten
 * unter `root` mit `<mark class="search-hit">`; liefert sie in
 * Dokument-Reihenfolge. Eingabefelder und Buttons bleiben unberührt.
 */
function highlightMatches(root: HTMLElement, q: string, thinking: boolean): HTMLElement[] {
  // Nur Gespräch: Denken, Tool-/Shell-Zeilen, Diffs, Aufgaben und
  // Subagent-Startkarten bleiben außen vor.
  const skip =
    "button, textarea, input, .earlier-btn, .msg-meta" +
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

/** Gemerkte Einstellung „Denken durchsuchen“ (Default: aus). */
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
    // Speicher nicht verfügbar – gilt dann nur für diese Ansicht.
  }
}

/** Laufzeit kompakt: 45 s, 3 min 05 s, 1 h 02 min. */
function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec} s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ${String(sec % 60).padStart(2, "0")} s`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
}

/** Höchstzahl beendeter Zeilen je Abschnitt in der Hintergrund-Liste. */
const MAX_FINISHED_ROWS = 20;
