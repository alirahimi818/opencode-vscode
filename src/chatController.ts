/**
 * ChatController: zentrale Logik der Extension, geteilt von Sidebar- und
 * Editor-Webview. Hält die Verbindung zum OpenCode-Server (Health-Check,
 * globaler SSE-Stream), den pro-Session-Chat-Zustand, Anhänge, Modell-
 * und Permission-Modi und den Status. VS Code wird bewusst nicht importiert – alle VS-Code-
 * spezifischen Zugriffe (Clipboard, Editoren, Dialoge, Workspace) kommen
 * über injizierte Aktionen und Quellen, dadurch bleibt die Klasse in
 * Node unit-testbar.
 */
import type { V2Event } from "@opencode-ai/sdk/v2/types";
import type { OpencodeClient } from "@opencode-ai/sdk/v2/client";
import type {
  AttachmentRef,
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
  WebviewToExtension
} from "./protocol";
import { isWebviewMessage } from "./protocol";
import type { ServerConfig } from "./config";
import type { PermissionMode } from "./chat/permissionMode";
import { sessionRulesFor, shouldAutoApprove } from "./chat/permissionMode";
import type { ChatEvent } from "./chat/chatEvent";
import type { ChatSessionState } from "./chat/chatState";
import { createChatSessionState, messagesOf, reduceChatEvent } from "./chat/chatState";
import { messagesToViews } from "./chat/history";
import { toPromptInput } from "./chat/context";
import type { SubagentJobStatus } from "./chat/chatEvent";
import { subagentResultOf } from "./chat/agentParts";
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
import { buildClient } from "./server/client";
import { ChatServerError, classifyError } from "./server/errors";
import { parseModelRef } from "./modelref";
import { usageFor } from "./usage";
import { t, type Locale } from "./i18n";

export interface DisposableLike {
  dispose(): void;
}

/**
 * Strukturiertes Minimum eines VS Code Webview (testbar mit Fake).
 * Der Dispose-Zeitpunkt kommt vom Host (Panel/View) über das
 * zurückgegebene Disposable von registerWebview.
 */
export interface WebviewLike {
  postMessage(message: unknown): Thenable<unknown> | void | undefined;
  onDidReceiveMessage(listener: (message: unknown) => void): DisposableLike;
}

export interface WorkspaceInfo {
  name: string;
  path: string;
}

/** VS Code-seitige Aktionen, die der Webview per Protokoll anfordert. */
export interface ChatControllerActions {
  copyText(text: string): Promise<void> | void;
  insertAtCursor(text: string, language?: string): Promise<void> | void;
  openCodeFile(code: string, language: string): Promise<void> | void;
  /** Liefert neue Anhänge (aktive Datei/Auswahl) oder null. */
  attachActiveFile(): Promise<AttachmentRef[] | null>;
  attachSelection(): Promise<AttachmentRef[] | null>;
  /**
   * Lokale Dateien (aus dem System-Dateidialog des Webviews, als
   * data-URLs) anhängen: Bilder inline, andere Dateien als temporäre
   * Datei auf dem Host. Liefert die neuen Anhänge oder null.
   */
  saveLocalFiles(files: FilePayload[]): Promise<AttachmentRef[] | null>;
  /** Optional: Session als Editor-Tab öffnen (undefined = aktuelle Session). */
  openEditorPanel?(initial?: string | null): void;
  /** Optional: einen neuen, leeren Chat-Tab im Editor öffnen. */
  openNewChatTab?(): void;
  /** Optional: lokalen OpenCode-Server neu starten (neue Konfiguration laden). */
  restartServer?(): void | Promise<void>;
  /** Optional: Server-Passwort-Dialog im Extension-Host öffnen. */
  requestPasswordChange?(): void | Promise<void>;
  /**
   * Optional: Bestätigung vor dem Wechsel in den Modus "bypass" (gibt
   * auch Shell-Befehle ungefragt frei). false = Wechsel abbrechen.
   * Ohne Implementierung wird nicht nachgefragt.
   */
  confirmBypassMode?(): Promise<boolean>;
  /**
   * Optional: Daten für das Verwaltungs-Modal (Skills bzw. MCP) laden und
   * per postCatalog an das auslösende Webview schicken.
   */
  openCatalog?(what: CatalogTab, target?: WebviewLike): void | Promise<void>;
  /** Optional: einen Patch (unified diff) einer Datei anzeigen. */
  openPatch?(
    file: string,
    patch: string,
    options?: { kind: "session" | "revert" | "tool"; directory?: string }
  ): void | Promise<void>;
  /** Optional: eine Aktion aus dem Verwaltungs-Modal ausführen. */
  catalogAction?(action: CatalogAction, target?: WebviewLike): void | Promise<void>;
  /** Optional: Server-Adresse manuell setzen (Eingabefeld der Extension). */
  setServerUrl?: () => void | Promise<void>;
  /** Optional: Suchleiste offen/zu (Kontext-Schlüssel für Tastenkürzel). */
  setSearchOpen?: (open: boolean) => void;
  /** Optional: Aufgabenliste (`experimental.todo`) in opencode.json schalten. */
  setTodoEnabled?: (enabled: boolean) => void | Promise<void>;
  /** Optional: Aktion aus dem Einrichtungs-Banner (src/setup.ts). */
  setupAction?: (action: SetupAction) => void | Promise<void>;
}

/** Strukturiertes Minimum der ConfigService (Settings + SecretStorage). */
export interface ConfigSource {
  get(): Promise<ServerConfig>;
  onDidChange(cb: () => void): DisposableLike;
  dispose(): void;
}

/** Strukturiertes Minimum der LocalTitleStore. */
export interface TitleStore {
  titleOf(sessionID: string): string | undefined;
  set(sessionID: string, title: string): Promise<void>;
  clear(sessionID: string): Promise<void>;
}

/** Strukturiertes Minimum von vscode.Memento (update(key, undefined) löscht). */
export interface MementoLike {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

export interface ChatControllerOptions {
  config: ConfigSource;
  titles: TitleStore;
  workspaceState: MementoLike;
  actions: ChatControllerActions;
  /** Liefert den ersten Workspace-Ordner (Name + Pfad) oder null. */
  getWorkspace?: () => WorkspaceInfo | null;
  /** Statusbar-Aktualisierung (Status, Detail, aktive Session busy?). */
  onStatus?: (status: ConnectionStatus, detail: string | undefined, busy: boolean) => void;
  /** Session-Liste wurde aktualisiert (für Titel-Pflege der Editor-Tabs). */
  onSessionsChanged?: (sessions: SessionSummary[]) => void;
  /** Ein Webview wurde an eine andere Session gebunden (Tab-Titel). */
  onWebviewSessionChanged?: (webview: WebviewLike, sessionID: string | null) => void;
  /** Nutzerhinweise (Fehlermeldungen als Info/Toast). */
  notify: (text: string, kind: "info" | "error") => void;
  /** Diagnose-Logging (Kanal "OpenCode Chat"); optional. */
  log?: (message: string) => void;
  /** Override für Tests: Client-Factory statt buildClient. */
  makeClient?: (baseUrl: string, password?: string) => OpencodeClient;
  /** Override für Tests: eigener Event-Stream statt client.v2.event.subscribe. */
  subscribe?: (client: OpencodeClient) => (signal: AbortSignal) => Promise<SseStream<V2Event>>;
  /** Override für Tests: Stuck-Check-Verzögerung (Standard 15000). */
  stuckCheckDelayMs?: number;
  /** Override für Tests: Entprellung des Katalog-Re-Fetches (Standard 500). */
  catalogRefreshDelayMs?: number;
  /** Locale für lokalisierte Meldungen (Default Deutsch). */
  locale?: Locale;
}

const MAX_STATES = 30;
const META_REFRESH_DELAY_MS = 500;
/** agent/model/command.updated: der Server schickt die Benachrichtigungen
 * gebündelt; ein gemeinsamer Re-Fetch-Timeout reicht. */
const CATALOG_REFRESH_DELAY_MS = 500;
// Stuck-Check: eine busy-Session ohne Frage-/Permission-Karte wartet vermutlich
// auf eine unsichtbare Anfrage; nach dieser Zeit aktiv beim Server nachfragen.
const STUCK_CHECK_DELAY_MS = 15000;
const SELECTED_MODEL_KEY = "opencodeChat.selectedModel";
const ACTIVE_SESSION_KEY = "opencodeChat.activeSession";
/** Wie viele beendete Hintergrund-Aufgaben die Liste noch zeigt. */
const MAX_FINISHED_JOBS = 30;
/** Text für „Weiter“ nach einer Unterbrechung (Abbruch, Zeitüberschreitung). */
const CONTINUE_PROMPT = "Continue where you left off.";

/** Ergebnis-Zustand eines Subagenten → Status. */
function toSubagentStatus(state: string): SubagentJobStatus {
  if (state === "completed" || state === "running" || state === "cancelled") return state;
  return "failed";
}
/** Entwürfe des Eingabefelds pro Chat ("" = neuer Chat), überleben Reloads. */
const DRAFTS_KEY = "opencodeChat.drafts";
/** Höchstzahl gespeicherter Entwürfe (älteste fallen weg). */
const MAX_DRAFTS = 200;
/** Zuletzt gesendete Prompts des Projekts (neueste zuerst). */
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

/** Chat-Tab im Panel-Webview (rechte Fläche). */
export interface PanelTab {
  id: string;
  /** An den Tab gebundene Session (null = neuer Chat). */
  sessionID: string | null;
}

/**
 * Dekodiert die persistierten Panel-Tabs (workspaceState) defensiv.
 * Liefert null, wenn der Wert unbrauchbar ist – dann legt der Aufrufer
 * einen frischen Tab-Satz an.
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
 * Liest die `cause`-Kette eines (möglicherweise verschachtelten) Fehlers
 * bis zum tiefsten Fehler und gibt eine kurze, logbare Beschreibung zurück.
 * Wichtig, weil Fetch-/Network-Fehler (z. B. proxy-agent) das eigentliche
 * Problem oft erst in der tiefsten `cause` tragen
 * (z. B. "fetch failed" -> "ECONNREFUSED 127.0.0.1:4096").
 */
function describeCause(err: unknown): string {
  let current: unknown = (err as { cause?: unknown } | null)?.cause;
  let deepest: unknown;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth++) {
    deepest = current;
    // Solange die cause selbst ein Error mit eigener cause ist: tiefer gehen.
    if (current instanceof Error) {
      const next = (current as { cause?: unknown }).cause;
      if (next !== undefined && next !== null) {
        current = next;
        continue;
      }
    }
    break;
  }
  if (deepest === undefined || deepest === null) return "keine";
  if (deepest instanceof Error) return `${deepest.name}: ${deepest.message}`;
  if (typeof deepest === "string") return deepest;
  try {
    return JSON.stringify(deepest);
  } catch {
    return String(deepest);
  }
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
   * Pro Webview die gebundene Session (null = leerer Chat). Ein Webview
   * zeigt immer genau diese Session; globale Operationen (ohne Ziel-Webview)
   * verschieben nur die Webviews, die auf der alten Global-Session saßen.
   */
  private readonly webviewSessions = new Map<WebviewLike, string | null>();
  private imageSeq = 0;
  private readonly sessionStates = new Map<string, ChatSessionState>();
  private readonly lastEventAt = new Map<string, number>();
  private readonly loading = new Set<string>();
  private readonly pendingEvents = new Map<string, ChatEvent[]>();
  private sessionList: SessionSummary[] = [];
  private searchQuery = "";
  /** Umfang der Chat-Liste (pro Workspace gespeichert, Default: Projekt). */
  private sessionScope: SessionScope = "project";
  private metaTimer: ReturnType<typeof setTimeout> | null = null;
  /** model/command.updated -> entprellter Katalog-Re-Fetch. */
  private catalogTimer: ReturnType<typeof setTimeout> | null = null;
  private catalogPending = new Set<"models" | "commands" | "skills">();
  private models: ModelChoice[] = [];
  /** Einrichtungs-Zustand (Ersteinrichtung, Dienst-Start, Provider). */
  private setupIssue: SetupIssue | null = null;
  /**
   * Status der Subagenten (Kind-Session-ID → Status) aus Jobs-API,
   * `experimental.job.updated` und `Session.outcome`.
   */
  private readonly subagentStatus = new Map<string, SubagentJobStatus>();
  /** Server-Funktionen aus der Konfiguration (undefined = unbekannt). */
  private todoEnabled: boolean | undefined;
  /** Session → Modus, dessen Server-Regeln zuletzt gesetzt wurden. */
  private readonly appliedRules = new Map<string, PermissionMode>();
  /** Kind-Session (Subagent) → Eltern-Session; für Weiterleitung und Modus. */
  private readonly childParent = new Map<string, string>();
  /** Vom Nutzer gestoppte Jobs (zählen nicht als „unterbrochen“). */
  private readonly userStopped = new Set<string>();
  /** Hintergrund-Aufgaben (Job-ID → Job), laufend und zuletzt beendet. */
  private readonly jobs = new Map<string, JobView>();
  /** Webviews mit offener Suchleiste (Kontext-Schlüssel für Esc). */
  private readonly searchOpenWebviews = new Set<WebviewLike>();
  /** Zuletzt geladene Dateiänderungen pro Session (Änderungs-Panel). */
  private readonly changes = new Map<string, SessionFileDiff[]>();
  private selectedModel: ModelRef | null = null;
  /**
   * Permission-Modus pro Session (Default "ask"). Extension-seitig,
   * überlebt Webview-Reloads über den chatState-Snapshot; beim
   * Extension-Host-Neustart fällt er auf "ask" zurück.
   */
  private readonly permissionModes = new Map<string, PermissionMode>();
  /**
   * Agent vor dem Betreten des Plan-Modus (pro Session). Beim Verlassen
   * des Plans (Wahl von Ask/Auto/Bypass) wird dieser wiederhergestellt;
   * ohne Eintrag (Plan z. B. per TUI betreten) ist "build" der
   * Standard-Agent des Servers.
   */
  private readonly planReturnAgents = new Map<string, string>();
  /**
   * Webviews mit leerem Chat, in denen Plan gewählt wurde: die nächste
   * von diesem Webview erstellte Session wird direkt auf dem
   * Plan-Agenten erzeugt (session.create mit agent).
   */
  private readonly pendingPlanWebviews = new Set<WebviewLike>();
  /** Leerer Chat: gewählter (nicht-Plan-)Agent für die nächste Session. */
  private readonly pendingAgents = new Map<WebviewLike, string>();
  /**
   * Permission-Modus, der in einem leeren Chat gewählt wurde: gilt für
   * die nächste von diesem Webview erstellte Session (vorher wurde die
   * Wahl ohne Session still verworfen).
   */
  private readonly pendingModes = new Map<WebviewLike, PermissionMode>();
  /** Verfügbare Slash-Befehle des Servers (Name + Beschreibung). */
  private commands: CommandItem[] = [];
  /** Skills des Servers (Slash-Menü + Skill-Verwaltung). */
  private skills: SkillItem[] = [];
  /** Roh-Revert-Zustand je Session (`Session.Revert` inkl. Patches). */
  private readonly reverts = new Map<string, unknown>();
  /** Modal-Öffnung, die auf das "ready" der Seitenleiste wartet. */
  private pendingCatalog: CatalogTab | null = null;
  private readonly attachments = new Map<string, AttachmentRef[]>();
  /**
   * Editor-Kontext der Extension (aktive Datei + aktuelle Auswahl):
   * Quelle der automatisch angehängten Composer-Chips. Gesendet werden
   * die Anhänge wie bisher erst mit der Nachricht – die Erkennung läuft
   * unabhängig davon immer weiter.
   */
  private editorContext: { file: AttachmentRef | null; selection: AttachmentRef | null } = {
    file: null,
    selection: null
  };
  /**
   * Verworfene Auto-Anhänge (× am Chip), pro Chip-Key (Session oder ""
   * für leere Chats): Quelle-Schlüssel wie "file:<uri>" bzw.
   * "sel:<uri>" (Datei-Granularität). Bleibt, bis die zugehörige Webview
   * wieder angezeigt wird (onWebviewShown leert den Eintrag).
   */
  private readonly dismissedAuto = new Map<string, Set<string>>();
  /** IDs automatisch angehängter Chips, pro Chip-Key – zur Unterscheidung
   * von manuell angehängten Chips mit derselben ID. */
  private readonly autoChipIds = new Map<string, Set<string>>();
  private activeSessionID: string | null = null;
  /** Chat-Tabs im Panel-Webview (rechte Fläche); Invariante: mindestens 1. */
  private panelTabs: PanelTab[] = [];
  private activePanelTabId: string | null = null;
  private panelTabSeq = 1;
  /** Aktuell registriertes Panel-Webview (null = Panel nicht offen). */
  private panelWebview: WebviewLike | null = null;
  private focusRequested = false;
  /** Unbekannte Event-Typen, die bereits einmal in die Diagnose-Logs kamen. */
  private readonly unmappedLogged = new Set<string>();
  private readonly stuckCheckDelayMs: number;
  /** Entprellung für agent/model/command.updated (Test-Override). */
  private readonly catalogRefreshDelayMs: number;
  /** Locale für lokalisierte Meldungen (Default Deutsch). */
  private readonly locale: Locale;
  /** Aktive Stuck-Checks pro Session (sessionID -> Timer). */
  private readonly stuckChecks = new Map<string, ReturnType<typeof setTimeout>>();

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
    const stored = this.state.get<unknown>(SELECTED_MODEL_KEY);
    this.selectedModel = isModelRefValue(stored) ? stored : null;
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
      // Erster Start: ein Tab, der – wie bisher – die persistierte globale
      // Session öffnet.
      this.panelTabs = [{ id: "tab-1", sessionID: this.activeSessionID }];
      this.activePanelTabId = "tab-1";
      this.panelTabSeq = 2;
    }
  }

  /** Protokolliert eine Diagnose-Zeile (wirft nie, wenn Callback fehlt/bricht). */
  private logLine(message: string): void {
    if (!this.log) return;
    try {
      this.log(message);
    } catch {
      // Logging darf die Chat-Logik nicht stören.
    }
  }

  // -------------------------------------------------------------------------
  // Verbindung
  // -------------------------------------------------------------------------

  /**
   * (Neu) verbindet: Health-Check (ping), danach SSE-Stream, Modelle und
   * Session-Liste laden. Concurrente Aufrufe werden entprellt; ältere
   * Generationen verwerfen ihre Ergebnisse.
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
      // Historie der global aktiven Session und aller an Webviews
      // gebundenen Sessions neu laden.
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
      `Verbindungsversuch: ${cfg.baseUrl}` +
        (cfg.discoveredService ? " [erkannter Service]" : "") +
        ` (Timeout ${cfg.timeoutMs} ms, ` +
        `Passwort: ${cfg.password ? "vorhanden" : "keins"})`
    );
    this.setStatus("connecting");
    const client = this.makeClient(cfg.baseUrl, cfg.password);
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
        `Ping Fehlschlag nach ${Date.now() - t0} ms: code=${e.code}, ` +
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
        this.logLine(`Unbekannter Event-Typ (einmalig gemeldet): ${type}`);
      },
      onState: (st, detail) => {
        this.logLine(`Stream-Zustand: ${st}${detail ? ` (Detail: ${detail})` : ""}`);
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
    this.logLine(`Status: ${this.status} -> ${status}${detail ? ` (Detail: ${detail})` : ""}`);
    this.status = status;
    this.statusDetail = detail;
    this.emitStatus();
    this.broadcast({ type: "connection", status, detail });
  }

  private emitStatus(): void {
    try {
      this.onStatus?.(this.status, this.statusDetail, this.activeBusy());
    } catch {
      // Ein Fehler im Status-Callback darf die Chat-Logik nicht brechen.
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
   * Registriert einen Webview; das zurückgegebene Disposable meldet ihn
   * ab (im Extension-Code auf onDidDispose von Panel/View aufrufen).
   * `sessionID` wählt die Start-Sitzung: undefined = folgt der global
   * aktiven Session, null = leerer Chat, string = genau diese Session.
   * `kind` markiert das Panel-Webview, dessen Bindung nicht der
   * Global-Session, sondern dem aktiven Chat-Tab folgt.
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
    // Ein neu registrierter Webview (z. B. nach Window-Restore) soll
    // sofort die aktuellen Auto-Chips sehen.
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
   * Suchleiste je Webview: Der Kontext-Schlüssel (Esc stoppt nicht) gilt,
   * solange irgendein Webview die Suche offen hat; geschlossene oder neu
   * geladene Webviews zählen nicht mehr.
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
   * Lädt die Historie einer an einen Webview gebundenen Session nach,
   * falls sie noch fehlt: Beim Window-Restore kann die Verbindung (und
   * damit der Historie-Reload in reconnect) fertig sein, bevor der Tab
   * registriert wird – ohne diesen Aufruf bliebe der Tab leer. Der
   * Zustand wird danach an die gebundenen Webviews gesendet, falls das
   * initiale Snapshot bereits ohne Historie ging.
   */
  private ensureHistoryLoaded(sessionID: string | null): void {
    if (sessionID === null || this.status !== "connected") return;
    if (this.sessionStates.has(sessionID) || this.loading.has(sessionID)) return;
    void this.loadHistory(sessionID)
      .then(() => this.notifyWebviewsOf(sessionID))
      .catch((err) => this.notifyError(err));
  }

  /** Session eines registrierten Webviews (null = leerer Chat). */
  webviewSession(wv: WebviewLike): string | null | undefined {
    return this.webviewSessions.get(wv);
  }

  /** Global aktive Session (Statusleiste, Extension-Befehle). */
  getActiveSessionID(): string | null {
    return this.activeSessionID;
  }

  /**
   * Ziel-Session einer Webview-Nachricht: Bindung des Ziel-Webviews,
   * ohne Ziel-Webview die global aktive Session.
   */
  private sessionOf(target?: WebviewLike): string | null {
    if (target === undefined) return this.activeSessionID;
    const bound = this.webviewSessions.get(target);
    // null = leere Chat-Bindung (bewusst) – keine Rückfall auf Global.
    return bound === undefined ? this.activeSessionID : bound;
  }

  /** Bindet ein Webview an eine Session; ruft onWebviewSessionChanged. */
  private setWebviewSession(wv: WebviewLike, sessionID: string | null): void {
    if (this.webviewSessions.get(wv) === sessionID) return;
    this.webviewSessions.set(wv, sessionID);
    // Eine echte Bindung hebt die gemerkten Wahlen für den leeren Chat auf.
    if (sessionID !== null) {
      this.pendingPlanWebviews.delete(wv);
      this.pendingAgents.delete(wv);
      this.pendingModes.delete(wv);
    }
    try {
      this.onWebviewSessionChanged?.(wv, sessionID);
    } catch {
      // Ein Fehler im Callback darf die Chat-Logik nicht stören.
    }
  }

  /** Alle an Webviews gebundenen Session-IDs (ohne leere Chats). */
  private boundSessionIDs(): Set<string> {
    const out = new Set<string>();
    for (const id of this.webviewSessions.values()) if (id !== null) out.add(id);
    return out;
  }

  /**
   * Verschiebt die Webviews, die genau an previousGlobal gebunden sind,
   * auf newID (Follower-Regel für globale Operationen ohne Ziel).
   */
  private rebindGlobalFollowers(previousGlobal: string | null, newID: string | null): void {
    for (const [wv, bound] of this.webviewSessions) {
      // Das Panel-Webview folgt seinem aktiven Tab, nicht der Global-Session.
      if (wv === this.panelWebview) continue;
      if (bound === previousGlobal) this.setWebviewSession(wv, newID);
    }
  }

  private hasEmptyWebview(): boolean {
    for (const bound of this.webviewSessions.values()) if (bound === null) return true;
    return false;
  }

  /** Fokussiert das Eingabefeld im nächsten bereit gemeldeten Webview. */
  requestFocusInput(): void {
    this.focusRequested = true;
  }

  /** Fokussiert das Eingabefeld im angegebenen Webview (direkt, ohne das Einmal-Flag). */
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
      // Webview ist unterwegs entsorgt – ignorieren.
    }
  }

  private broadcast(msg: ExtensionToWebview): void {
    for (const t of this.webviews) this.postTo(t, msg);
  }

  private broadcastMany(msgs: ExtensionToWebview[]): void {
    for (const m of msgs) this.broadcast(m);
  }

  /** Vollständiger Zustand für ein (neu geladenes) Webview. */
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
    // Nur das Panel-Webview rendert den Tab-Strip.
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
      // Snapshot aus derselben Funktion, die auch das Webview live nutzt
      // (src/usage.ts) – dort wird der Wert nach jedem Schritt selbst
      // neu berechnet, hier dient er als konsistenter Startwert.
      usage: st ? usageFor(messages, this.effectiveModelRef(), this.models) : undefined,
      ...(sessionID && this.reverts.has(sessionID)
        ? { revert: toRevertView(this.reverts.get(sessionID)) }
        : {}),
      ...(this.draftOf(key) !== undefined ? { draft: this.draftOf(key) } : {})
    };
  }

  /**
   * Permission-Modus der Session; ohne Eintrag ist "ask" der Default.
   * Leerer Chat: die gemerkte Moduswahl des Ziel-Webviews.
   */
  private modeFor(sessionID: string | null, target?: WebviewLike): PermissionMode {
    if (sessionID) return this.permissionModes.get(sessionID) ?? "ask";
    return (target ? this.pendingModes.get(target) : undefined) ?? "ask";
  }

  /**
   * Aktueller Agent der Session aus der Session-Liste (Server-Wahrheit).
   * Ohne Session: gemerkte Plan-Wahl für den leeren Chat des Ziel-Webviews.
   */
  private agentOf(sessionID: string | null, target?: WebviewLike): string | undefined {
    if (sessionID) return this.sessionList.find((s) => s.id === sessionID)?.agent;
    return this.pendingAgentFor(target);
  }

  /** Im leeren Chat gemerkter Agent (Plan hat Vorrang). */
  private pendingAgentFor(target?: WebviewLike): string | undefined {
    if (target === undefined) return undefined;
    if (this.pendingPlanWebviews.has(target)) return "plan";
    return this.pendingAgents.get(target);
  }

  /**
   * Wechselt den Agenten der Session des Webviews (Agenten-Tab im Modal).
   * Plan läuft über enterPlan (Rückkehr-Agent); im leeren Chat gilt die
   * Wahl für die nächste Session. Optimistisch wie enterPlan.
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
      this.logLine(`Agent gemerkt (leerer Chat): ${agent}`);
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
      this.logLine(`Agentenwechsel fehlgeschlagen (${id} -> ${agent}): ${describeCause(err)}`);
      this.notifyError(err);
    });
  }

  /** Alle sichtbaren Agenten des Servers (Agenten-Tab). */
  async listAgentViews(): Promise<AgentView[]> {
    const s = this.sessions;
    if (!s) return [];
    return s.listAgentViews(this.catalogLocation());
  }

  /** Sendet jedem Webview den chatState seiner eigenen Session. */
  private broadcastChatStates(): void {
    for (const wv of this.webviews) {
      this.postTo(wv, this.chatStateFor(this.sessionOf(wv), wv));
    }
  }

  /** Sendet jedem Webview die Session-Liste mit seiner eigenen aktiven ID. */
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
      scope: projectAvailable ? this.sessionScope : "all",
      projectAvailable
    };
  }

  private hasWorkspace(): boolean {
    return (this.getWorkspace?.() ?? null) !== null;
  }

  /**
   * Projektordner für den Listen-Filter: derselbe Pfad, mit dem neue
   * Sessions angelegt werden (erster Workspace-Ordner). undefined bei
   * Umfang "alle" oder ohne Workspace.
   */
  private sessionListDirectory(): string | undefined {
    if (this.sessionScope !== "project") return undefined;
    return this.getWorkspace?.()?.path;
  }

  /** Nur Webviews, die genau an sessionID gebunden sind, bekommen den chatState. */
  private notifyWebviewsOf(sessionID: string | null): void {
    for (const wv of this.webviews) {
      if (this.sessionOf(wv) === sessionID) this.postTo(wv, this.chatStateFor(sessionID, wv));
    }
  }

  // -------------------------------------------------------------------------
  // Chat-Tabs (Panel-Webview, rechte Fläche)
  // -------------------------------------------------------------------------

  /** Der aktive Panel-Tab (Fallback: erster Tab; null = keine Tabs). */
  private activePanelTab(): PanelTab | null {
    if (this.panelTabs.length === 0) return null;
    return this.panelTabs.find((t) => t.id === this.activePanelTabId) ?? this.panelTabs[0] ?? null;
  }

  /** Aktueller Tab-Zustand als Nachricht für das Panel-Webview. */
  private chatTabsMessage(): ExtensionToWebview {
    return {
      type: "chatTabs",
      tabs: this.panelTabs.map((t) => ({ id: t.id, sessionID: t.sessionID })),
      activeId: this.activePanelTab()?.id ?? ""
    };
  }

  /** Persistiert den Tab-Zustand und sendet ihn an das Panel-Webview. */
  private persistPanelTabs(): void {
    void this.state.update(PANEL_TABS_KEY, {
      tabs: this.panelTabs,
      activeId: this.activePanelTabId,
      next: this.panelTabSeq
    });
    this.broadcastChatTabs();
  }

  /** Sendet den aktuellen Tab-Zustand an das Panel-Webview (wenn vorhanden). */
  private broadcastChatTabs(): void {
    if (this.panelWebview) this.postTo(this.panelWebview, this.chatTabsMessage());
  }

  /**
   * Setzt den aktiven Tab; Panel-Webview und global aktive Session (für
   * Statusleiste & Co.) folgen dem Tab.
   */
  private setActivePanelTab(id: string): void {
    const tab = this.panelTabs.find((t) => t.id === id);
    if (!tab) return;
    this.activePanelTabId = id;
    this.setActive(tab.sessionID);
    if (this.panelWebview) this.setWebviewSession(this.panelWebview, tab.sessionID);
  }

  /**
   * Legt einen neuen Chat-Tab an ("+" im Panel, Strg+Alt+N). Ist
   * sessionID nicht null und in einem anderen Tab bereits offen, wird
   * dieser Tab stattdessen aktiviert.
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

  /** Aktiviert einen Tab (Nachricht des Panel-Webviews). */
  selectPanelTab(id: string): void {
    const tab = this.panelTabs.find((t) => t.id === id);
    if (!tab || this.activePanelTabId === id) return;
    this.setActivePanelTab(id);
    this.persistPanelTabs();
    this.notifyWebviewsOf(tab.sessionID);
    if (tab.sessionID) this.ensureHistoryLoaded(tab.sessionID);
  }

  /**
   * Schließt einen Tab (Nachricht des Panel-Webviews). War es der letzte
   * Tab, übernimmt ein neuer, leerer Tab seinen Platz.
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
   * Ordnet eine neu erstellte Server-Session dem aktiven (leeren) Panel-Tab
   * zu – die Server-Session entsteht erst mit dem ersten Prompt.
   */
  private promotePanelTab(sessionID: string): void {
    const tab = this.activePanelTab();
    if (tab && tab.sessionID === null) {
      tab.sessionID = sessionID;
      this.persistPanelTabs();
    }
  }

  /**
   * Synchronisiert die Panel-Tabs, nachdem das Panel-Webview an eine
   * Session gebunden wurde (openSession aus dem Panel): Der vorhandene
   * Tab der Session wird aktiviert, sonst entsteht ein neuer Tab.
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

  /** Fokussiert das Eingabefeld im Panel-Webview (falls es schon offen ist). */
  focusPanelInput(): void {
    this.focusRequested = true;
    if (this.panelWebview) this.postTo(this.panelWebview, { type: "focusInput" });
  }

  // -------------------------------------------------------------------------
  // Event-Routing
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
        // Betroffene Webviews auf einen leeren Chat umbinden.
        for (const wv of this.webviews) {
          if (this.webviewSessions.get(wv) === deletedID) {
            this.setWebviewSession(wv, null);
            this.postTo(wv, this.chatStateFor(null, wv));
          }
        }
        if (this.activeSessionID === deletedID) this.setActive(null);
        // Panel-Tabs aufräumen: aktiver Tab der Session schließt sich,
        // Hintergrund-Tabs dieser Session werden zu leeren Tabs.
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
    // Agent-Wechsel (TUI, CLI oder Extension): Anzeigedaten der
    // Session-Liste aktuell halten; Webviews der Session erhalten den
    // neuen Agenten im chatState (Modus-Pill zeigt dann "Plan").
    if (ev.kind === "agentSwitched") {
      const entry = this.sessionList.find((x) => x.id === ev.sessionID);
      if (entry) {
        entry.agent = ev.agent;
        this.broadcastSessionLists();
        this.notifyWebviewsOf(ev.sessionID);
      }
      return;
    }
    // Katalog-Benachrichtigung (model/command.updated): die Payload ist
    // leer, nur das Location. Die Liste kann sich geändert haben, daher
    // entprellt neu laden. ("agents" wird ignoriert – es gibt kein
    // Agenten-Menü mehr, s. 0.6.0.)
    if (ev.kind === "catalogChanged") {
      if (ev.what !== "agents") this.scheduleCatalogRefresh(ev.what);
      return;
    }
    // Kompaktierung abgeschlossen: der Server hat die Historie asynchron
    // umgeschrieben. Neu laden und alle Webviews benachrichtigen, damit
    // Nachrichtenliste und Nutzungsanzeige die Zusammenfassung zeigen.
    // Zurückspulen (Server-Events, auch aus anderen Clients): Zustand
    // übernehmen; nach dem commit sind Nachrichten weg → Historie neu.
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
    // Ergebnis eines Subagenten (auch nach „Weiter“ ein zweites): der
    // neueste Zustand gilt für Karte und Hintergrund-Liste.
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
    // Ein Session-Fehler ohne sessionID trifft jede gerade aktive Session.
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
    const finalEmitted = this.maybeAutoApproveEmit(sessionID, emitted);
    this.broadcastMany(finalEmitted);
    this.forwardToRoot(sessionID, finalEmitted);
    if (finalEmitted.some((m) => m.type === "busyChanged")) this.emitStatus();
  }

  /**
   * Setzt die Server-Regeln passend zum Permission-Modus (Subagenten: Modus
   * des Haupt-Chats). Nur bei Änderung; ältere Server ohne Session-Regeln
   * lehnen ab – dann bleibt es bei der Auto-Freigabe der Extension.
   */
  private async applySessionRules(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    const mode = this.modeFor(this.rootOf(sessionID));
    if (this.appliedRules.get(sessionID) === mode) return;
    this.appliedRules.set(sessionID, mode);
    try {
      await s.setSessionPermissions(sessionID, sessionRulesFor(mode));
      this.logLine(`Server-Regeln für ${sessionID}: ${mode}`);
    } catch (err) {
      this.logLine(`Server-Regeln für ${sessionID} nicht gesetzt: ${describeCause(err)}`);
    }
  }

  /** Oberste Session eines Subagenten-Baums (die Session selbst, wenn keine Kind-Session). */
  private rootOf(sessionID: string): string {
    let id = sessionID;
    for (let i = 0; i < 20; i++) {
      const parent = this.childParent.get(id);
      if (!parent) break;
      id = parent;
    }
    return id;
  }

  /** Anzeigename eines Subagenten (Agent · Aufgabe) für weitergeleitete Karten. */
  private subagentLabel(childID: string): string {
    const job = this.jobs.get(childID);
    return [job?.agent, job?.description ?? job?.title].filter(Boolean).join(" · ") || childID;
  }

  /**
   * Berechtigungs-Anfragen eines Subagenten erscheinen auch im Haupt-Chat:
   * Kind-Sessions sind an kein Webview gebunden, ohne Weiterleitung warteten
   * sie unbemerkt (live beobachtet). Die Karte behält die Kind-Session (die
   * Antwort geht dorthin) und trägt den Subagenten als Hinweis.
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

  /** Offene Anfragen der Subagenten eines Chats (für den Snapshot). */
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
   * Auto-Freigabe nach dem Permission-Modus: Neuaufgetretene
   * Permission-Karten, die der Modus der Session automatisch freigibt,
   * werden (noch vor dem Broadcast) als `autoApproved` markiert und die
   * Freigabe wird an den Server gesendet. Das Webview rendert solche
   * Karten gedimmt mit Badge statt Aktionsknöpfen.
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
   * Markiert die übergebenen (bereits im Session-Zustand vorhandenen)
   * Karten, deren Aktion der aktuelle Modus automatisch freigibt, als
   * `autoApproved` und sendet die Freigaben. Liefert die freigegebenen
   * Request-IDs (leer, wenn keine passt).
   */
  private markAutoApproved(sessionID: string, cards: PermissionCard[]): string[] {
    const st = this.sessionStates.get(sessionID);
    if (!st) return [];
    // Subagenten folgen dem Modus ihres Haupt-Chats.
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
   * Sendet die Auto-Freigabe (reply "once") an den Server und löst den
   * Request lokal auf. Schlägt die Antwort fehl (z. B. Request wurde
   * woanders bereits beantwortet), wird die Karte wieder actionierbar –
   * der Modus darf den Nutzer nicht blockieren.
   */
  private async autoApprovePermission(sessionID: string, card: PermissionCard): Promise<void> {
    const s = this.sessions;
    if (!s || this.disposed) return;
    try {
      await s.replyPermission(sessionID, card.id, "once");
      // Lokale Auflösung, damit die Karte verschwindet, falls das
      // Server-Echo (permission.v2.replied) nicht oder spät kommt.
      this.applyEvent(sessionID, {
        kind: "permissionReplied",
        sessionID,
        requestID: card.id,
        reply: "once"
      });
    } catch (err) {
      this.unmarkAutoApproved(sessionID, card.id);
      this.logLine(
        `Auto-Freigabe fehlgeschlagen (${card.id}, Aktion ${card.action}): ${describeCause(err)}`
      );
    }
  }

  /** Entmarkiert eine Karte nach fehlgeschlagener Auto-Freigabe. */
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
   * Begrenzt den Zustands-Cache; älteste inaktive Session wird verworfen.
   * Die globale Session und alle an Webviews gebundenen bleiben erhalten.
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
  // Stuck-Check (Rettung bei unsichtbar ausstehenden Requests)
  // -------------------------------------------------------------------------

  /**
   * Stuck-Rettung: eine busy-Session ohne Karte wartet vermutlich auf eine
   * Anfrage, die die Extension nie erhalten hat (Events kommen nach einem
   * Reconnect nicht erneut). Setzt einen Einweg-Timer, der `syncPendingRequests`
   * auslöst; bei Cards oder Idle wird ein laufender Timer storniert.
   */
  private maybeScheduleStuckCheck(sessionID: string): void {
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
   * Holt ausstehende Frage-/Permission-Requests der Session vom Server und
   * zeigt neue Karten in den Webviews (nur neue Karten werden ergänzt,
   * vorhandene bleiben unangetastet). Läuft der Session-Zustand während
   * des Abrufs weg, wird verworfen. Solange die Session busy ohne Karten
   * bleibt, wiederholt sich der Check; schlägt der Abruf selbst fehl,
   * wird nicht erneut geplant (nächste Events triggern ihn wieder).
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
        `Stuck-Check: ${added} ausstehende ${added === 1 ? "Anfrage" : "Anfragen"} für ${sessionID} nachgeladen`
      );
      // Nachgeladene Karten, die der Modus automatisch freigibt, genauso
      // behandeln wie live aufgetretene.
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

  /** session.created/updated/deleted -> entprellte Aktualisierung der Liste. */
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

  /**
   * model/command.updated -> entprellte Aktualisierung der betroffenen
   * Kataloge.
   */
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

  private async refreshSessions(): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    let list: SessionSummary[];
    try {
      const infos = await s.listSessions(
        this.searchQuery.length > 0 ? this.searchQuery : undefined,
        this.sessionListDirectory()
      );
      let active: Set<string>;
      try {
        active = await s.activeSessions();
      } catch {
        active = new Set();
      }
      // Leere Sessions (nie beantwortet) ausblenden – außer sie sind gerade
      // in Benutzung (aktiv, geöffnet, laufend) oder lokal benannt.
      const inUse = new Set<string>(
        [this.activeSessionID, ...this.webviewSessions.values()].filter(
          (id): id is string => typeof id === "string"
        )
      );
      list = infos
        // Kind-Sessions (Subagenten) erscheinen als Karte im Eltern-Chat.
        .filter((info) => typeof info.parentID !== "string" || inUse.has(info.id))
        .filter(
          (info) =>
            !isEmptySession(info) ||
            inUse.has(info.id) ||
            active.has(info.id) ||
            this.titles.titleOf(info.id) !== undefined
        )
        .map((info) =>
          sessionToSummary(info, {
            localTitle: this.titles.titleOf(info.id),
            busy: active.has(info.id)
          })
        );
    } catch {
      return; // Server gerade nicht erreichbar: alte Liste behalten.
    }
    if (this.searchQuery.length > 0) {
      const q = this.searchQuery.toLowerCase();
      list = list.filter((x) => (x.localTitle ?? x.title).toLowerCase().includes(q));
    }
    this.sessionList = list;
    try {
      this.onSessionsChanged?.(list);
    } catch {
      // Ein Fehler im Callback darf die Chat-Logik nicht stören.
    }
    this.broadcastSessionLists();
  }

  /**
   * Öffnet eine Session (Historie laden); null = leerer Chat. Mit `target`
   * wird nur dieses Webview umgebunden; ohne Ziel wandern die Webviews,
   * die auf der alten Global-Session saßen, mit (Follower-Regel).
   */
  async openSession(sessionID: string | null, target?: WebviewLike): Promise<void> {
    const previousGlobal = this.activeSessionID;
    this.setActive(sessionID);
    if (target !== undefined) {
      this.setWebviewSession(target, sessionID);
      // Panel: Tab für diese Session aktivieren oder neu anlegen.
      if (target === this.panelWebview) this.syncPanelTabTo(sessionID);
    } else {
      this.rebindGlobalFollowers(previousGlobal, sessionID);
    }
    if (sessionID) await this.loadHistory(sessionID);
    this.notifyWebviewsOf(sessionID);
    this.emitStatus();
  }

  /**
   * Lädt die Historie einer Session (ohne Bindung oder Broadcast).
   * Werft, wenn die Abrufe fehlschlagen.
   */
  private async loadHistory(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    this.loading.add(sessionID);
    let messages;
    let busy = false;
    let questions: QuestionCard[] | null = null;
    let permissions: PermissionCard[] | null = null;
    try {
      [messages, busy, questions, permissions] = await Promise.all([
        s.getMessages(sessionID),
        s
          .activeSessions()
          .then((set) => set.has(sessionID))
          .catch(() => false),
        // Ausstehende Requests nachladen: SSE-Events kommen nach einem
        // Reconnect nicht erneut, ohne diesen Abruf bleiben verpasste
        // Fragen/Permissions unsichtbar (Session hängt "busy").
        s.listPendingQuestions(sessionID).catch(() => null),
        s.listPendingPermissions(sessionID).catch(() => null),
        // Vorgemerktes Zurückspulen (überlebt Neuladen/Reconnect).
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
      // Live-Nachrichten, die der Server noch nicht persistiert hat
      // (z. B. laufende Antwort), behalten ihren Platz am Ende.
      if (old) {
        for (const id of old.messageOrder) {
          const m = old.messages.get(id);
          if (m && !known.has(m.id)) {
            all.push(m);
            known.add(m.id);
          }
        }
      }
      const st = createChatSessionState(sessionID);
      st.messageOrder = all.map((v) => v.id);
      st.messages = new Map(all.map((v) => [v.id, v]));
      st.busy = busy;
      st.status = busy ? "busy" : "idle";
      // Ausstehende Karten: der Server gewinnt (seine Liste ist aktuell);
      // nur wenn der Abruf fehlgeschlagen ist, überleben die Karten, die
      // wir lokal kennen.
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
   * Leerer Chat; die Server-Session entsteht erst mit dem ersten Prompt.
   * Mit `target` wird nur dieses Webview geleert.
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
   * Umbenennen: zuerst auf dem Server (PATCH, sichtbar für alle Clients);
   * gelingt das nicht (älterer Server, offline), bleibt es beim lokalen
   * Anzeigetitel wie bisher. Ein Server-Titel ersetzt einen alten lokalen.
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
        this.logLine(
          `Umbenennen auf dem Server fehlgeschlagen (${sessionID}): ${describeCause(err)}`
        );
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
   * Session endgültig löschen (inkl. Kind-Sessions). Das Server-Event
   * `session.deleted` räumt Zustand, Tabs und die aktive Session auf.
   */
  async deleteSession(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    await s.deleteSession(sessionID);
    this.logLine(`Session gelöscht: ${sessionID}`);
    if (this.titles.titleOf(sessionID) !== undefined) await this.titles.clear(sessionID);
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
    // Sofort umschalten (Umschalter-Zustand), Liste folgt vom Server.
    this.broadcastSessionLists();
    await this.refreshSessions();
  }

  // -------------------------------------------------------------------------
  // Senden / Stoppen / Wiederholen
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
      this.logLine("Senden abgelehnt: status=auth-error");
      this.notify(t(this.locale, "notifyAuth"), "error");
      return;
    }
    if (this.status === "unreachable" || this.status === "disconnected") {
      this.logLine(`Senden abgelehnt: status=${this.status}`);
      this.notify(t(this.locale, "notifyNoConnection"), "error");
      return;
    }
    const s = this.sessions;
    if (!s || !this.cfg) {
      this.logLine(
        `Senden abgebrochen: ${!s ? "keine SessionService" : "keine Konfiguration"} ` +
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
          // Leerer Chat mit Agenten-Wahl (Plan oder anderer): Session direkt darauf.
          this.pendingAgentFor(target)
        );
        sessionID = info.id;
        this.logLine(`Session erstellt: ${sessionID}`);
        // NOCH VOR der Bindung aufräumen: setWebviewSession hebt die
        // gemerkten Wahlen für den leeren Chat auf.
        this.applyPendingCreation(sessionID, target);
        if (target !== undefined) {
          this.setWebviewSession(target, sessionID);
        } else {
          this.rebindGlobalFollowers(previousGlobal, sessionID);
        }
        // Panel: der leere Tab wird zum Tab der neuen Session.
        if (target === this.panelWebview) this.promotePanelTab(sessionID);
        this.sessionStates.set(sessionID, createChatSessionState(sessionID));
        // Die Chips des leeren Chats wandern in die neue Session; solange
        // noch ein Webview auf "" hängt, bleiben deren Chips dort.
        if (!this.hasEmptyWebview()) this.attachments.delete("");
      }
      this.setActive(sessionID);
      this.attachments.set(sessionID, chips);
      this.broadcast({ type: "attachments", sessionID, attachments: chips });
      // Vorgemerktes Zurückspulen gilt mit der neuen Nachricht als bestätigt.
      await this.commitPendingRevert(sessionID);
      // Server-Regeln zum Modus (auch für ältere Sessions ohne Regeln).
      await this.applySessionRules(sessionID);
      const input = toPromptInput(trimmed, this.collectSendAttachments(chips));
      // „Stoppen und senden“: laufende Antwort erst unterbrechen.
      if (delivery === "interrupt" && this.sessionStates.get(sessionID)?.busy) {
        await s.interrupt(sessionID);
      } else if (delivery === "steer" || delivery === "queue") {
        input.delivery = delivery;
      }
      await s.sendPrompt(sessionID, input);
      // Der Prompt ist angenommen: die Composer-Chips wandern jetzt in der
      // Nutzernachricht mit und werden verbraucht. Ohne Leeren klebt der Chip
      // und ein leeres Enter versendet dieselben Anhänge erneut.
      this.attachments.set(sessionID, []);
      this.broadcast({ type: "attachments", sessionID, attachments: [] });
      // Auto-Chips (aktive Datei/Auswahl) erscheinen danach wieder: die
      // Erkennung läuft immer weiter, gesendet wurden sie nur mit
      // dieser einen Nachricht.
      this.refreshAutoChips();
      this.logLine(
        `Prompt gesendet: session=${sessionID}, Zeichen=${trimmed.length}, Anhänge=${chips.length}`
      );
      // Die Nutzernachricht erscheint per Server-Echo (session.inbox.enqueued).
      this.notifyWebviewsOf(sessionID);
      this.broadcastSessionLists();
    } catch (err) {
      this.logLine(
        `Senden Fehlschlag: ${err instanceof Error ? err.message : String(err)}, ` +
          `cause=${describeCause(err)}`
      );
      this.notifyError(err);
    }
  }

  /**
   * Führt einen Slash-Befehl in der Session des Ziel-Webviews aus
   * (Status-Wächter und Session-Erstellung wie bei `send`). Die
   * Composer-Chips des leeren Chats werden mitgesendet und danach
   * geleert – der Befehl-Body selbst nimmt keine Anhänge auf.
   */
  async runCommand(name: string, text: string | undefined, target?: WebviewLike): Promise<void> {
    const args = (text ?? "").trim();
    if (this.status === "auth-error") {
      this.logLine("Befehl abgelehnt: status=auth-error");
      this.notify(t(this.locale, "notifyAuth"), "error");
      return;
    }
    if (this.status === "unreachable" || this.status === "disconnected") {
      this.logLine(`Befehl abgelehnt: status=${this.status}`);
      this.notify(t(this.locale, "notifyNoConnection"), "error");
      return;
    }
    const s = this.sessions;
    if (!s || !this.cfg) {
      this.logLine(
        `Befehl abgebrochen: ${!s ? "keine SessionService" : "keine Konfiguration"} ` +
          `(status=${this.status})`
      );
      return;
    }
    let sessionID = this.sessionOf(target);
    try {
      if (!sessionID) {
        const previousGlobal = this.activeSessionID;
        const ws = this.getWorkspace?.() ?? null;
        // Die Location ist Pflicht: der Command-Endpunkt antwortet ohne
        // Location der Session mit 404.
        const info = await s.createSession(
          this.effectiveModelRef() ?? undefined,
          ws ? { directory: ws.path } : undefined,
          // Leerer Chat mit Agenten-Wahl (Plan oder anderer): Session direkt darauf.
          this.pendingAgentFor(target)
        );
        sessionID = info.id;
        this.logLine(`Session erstellt: ${sessionID}`);
        // NOCH VOR der Bindung aufräumen: setWebviewSession hebt die
        // gemerkten Wahlen für den leeren Chat auf.
        this.applyPendingCreation(sessionID, target);
        if (target !== undefined) {
          this.setWebviewSession(target, sessionID);
        } else {
          this.rebindGlobalFollowers(previousGlobal, sessionID);
        }
        // Panel: der leere Tab wird zum Tab der neuen Session.
        if (target === this.panelWebview) this.promotePanelTab(sessionID);
        this.sessionStates.set(sessionID, createChatSessionState(sessionID));
      }
      this.setActive(sessionID);
      // Composer-Chips verbrauchen (Befehl-Body nimmt keine Anhänge auf).
      this.attachments.set(sessionID, []);
      this.broadcast({ type: "attachments", sessionID, attachments: [] });
      // Auto-Chips erscheinen danach wie bei `send` wieder.
      this.refreshAutoChips();
      await s.runCommand(sessionID, name, args);
      this.logLine(`Befehl gesendet: session=${sessionID}, name=${name}, Argumente=${args.length}`);
      // Der neue Turn erscheint wie üblich per Server-Events (SSE).
      this.notifyWebviewsOf(sessionID);
      this.broadcastSessionLists();
    } catch (err) {
      this.logLine(
        `Befehl Fehlschlag: ${err instanceof Error ? err.message : String(err)}, ` +
          `cause=${describeCause(err)}`
      );
      this.notifyError(err);
    }
  }

  /** Optionaler Workspace-Kontext (Name + Pfad) vor die Eingabe setzen. */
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
    try {
      await s.interrupt(id);
    } catch (err) {
      this.notifyError(err);
    }
  }

  /**
   * Kompaktiert die Session (serverseitige Zusammenfassung, 204). Nur
   * möglich, wenn die Session gerade nicht arbeitet – sonst würde die
   * Kompaktierung mit dem laufenden Lauf kollidieren. Der Server revidiert
   * die Historie anschließend asynchron; wir laden sie nach dem Aufruf
   * direkt neu und schicken allen betroffenen Webviews frischen chatState.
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

  /** Letzten User-Prompt (mit seinen Anhängen) als neuen Prompt senden. */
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

  /** Letzter Antworten-Text (Text-Parts), für die Copy-/Insert-Befehle. */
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
  // Modelle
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
        this.logLine(`Modell-Liste fehlgeschlagen: ${describeCause(err)}`);
        return;
      }
      try {
        models = await s.listModels();
      } catch (err2) {
        this.logLine(`Modell-Liste fehlgeschlagen (mit und ohne Location): ${describeCause(err2)}`);
        return;
      }
    }
    this.models = models;
    this.broadcast({ type: "modelChanged", model: this.effectiveModelRef(), models });
    // Kein einziges Modell = kein Provider angemeldet → Hinweis mit Aktion.
    if (models.length === 0) this.setSetupIssue({ kind: "no-models" });
    else if (this.setupIssue?.kind === "no-models") this.setSetupIssue(null);
  }

  // -------------------------------------------------------------------------
  // Entwürfe und Prompt-Verlauf (workspaceState, überleben Reload/Neustart)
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

  /** Entwurf eines Chats ("" = neuer Chat); undefined = keiner. */
  draftOf(sessionID: string): string | undefined {
    return this.drafts()[sessionID]?.t;
  }

  /** Speichert (oder löscht bei leerem Text) den Entwurf eines Chats. */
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

  /** Gesendeten Prompt vorn im Verlauf merken (ohne Dubletten). */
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

  /** Öffnet die Liste der Hintergrund-Aufgaben (Default: Seitenleiste). */
  openJobs(target?: WebviewLike): void {
    const wv = target ?? this.panelWebview;
    if (wv) this.postTo(wv, { type: "openJobs" });
  }

  /** Öffnet die Suche im angegebenen Webview (Default: Seitenleiste). */
  openSearch(target?: WebviewLike): void {
    const wv = target ?? this.panelWebview;
    if (wv) this.postTo(wv, { type: "openSearch" });
  }

  /** Meldet den Zustand der Aufgabenliste (`experimental.todo`) allen Webviews. */
  setTodoEnabled(enabled: boolean): void {
    if (this.todoEnabled === enabled) return;
    this.todoEnabled = enabled;
    this.broadcast({ type: "features", todo: enabled });
  }

  /** Aktueller Einrichtungs-Zustand (null = in Ordnung). */
  getSetupIssue(): SetupIssue | null {
    return this.setupIssue;
  }

  setSetupIssue(issue: SetupIssue | null): void {
    if (JSON.stringify(issue) === JSON.stringify(this.setupIssue)) return;
    this.setupIssue = issue;
    this.broadcast({ type: "setupIssue", issue });
  }

  /**
   * Lädt die verfügbaren Slash-Befehle des Servers (mit Workspace-Location,
   * bei Fehlschlag ohne Location). Fehlschläge landen in den Diagnose-Logs;
   * das Menü fällt dann auf die bisherige (ggf. leere) Liste zurück.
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
        this.logLine(`Befehls-Liste fehlgeschlagen: ${describeCause(err)}`);
        return;
      }
      try {
        commands = await s.listCommands();
      } catch (err2) {
        this.logLine(
          `Befehls-Liste fehlgeschlagen (mit und ohne Location): ${describeCause(err2)}`
        );
        return;
      }
    }
    this.commands = commands;
    this.broadcast({ type: "commands", commands });
  }

  // -------------------------------------------------------------------------
  // Skills / MCP (Katalog-Verwaltung)
  // -------------------------------------------------------------------------

  /** Location des ersten Workspace-Ordners (Projekt-Skills/-MCP), sonst undefined. */
  catalogLocation(): { directory: string } | undefined {
    const ws = this.getWorkspace?.() ?? null;
    return ws ? { directory: ws.path } : undefined;
  }

  getSkills(): SkillItem[] {
    return this.skills;
  }

  /**
   * Lädt die Skills des Servers neu (mit Workspace-Location). Fehler landen
   * in den Diagnose-Logs; die bisherige Liste bleibt dann bestehen.
   */
  async refreshSkills(): Promise<SkillItem[]> {
    const s = this.sessions;
    if (!s) return this.skills;
    try {
      this.skills = await s.listSkills(this.catalogLocation());
    } catch (err) {
      this.logLine(`Skill-Liste fehlgeschlagen: ${describeCause(err)}`);
      return this.skills;
    }
    this.broadcast({ type: "skills", skills: this.skills });
    return this.skills;
  }

  /** MCP-Server-Status (wirft ChatServerError; ohne Verbindung leere Liste). */
  async listMcp(): Promise<McpServerItem[]> {
    const s = this.sessions;
    if (!s) return [];
    return s.listMcp(this.catalogLocation());
  }

  /** MCP-Server zur Laufzeit verbinden/trennen (wirft ChatServerError). */
  async setMcpConnected(name: string, connected: boolean): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    await s.setMcpConnected(name, connected, this.catalogLocation());
    this.logLine(`MCP ${name}: ${connected ? "connect" : "disconnect"}`);
  }

  /**
   * Hängt einen Skill als Chip an den Composer des Webviews an; er geht
   * mit der nächsten Nachricht als `skills: [{ id }]` an den Server.
   */
  attachSkill(skillID: string, target?: WebviewLike): void {
    const skill = this.skills.find((x) => x.id === skillID);
    this.addChips(
      [{ id: `skill:${skillID}`, kind: "skill", label: skill?.name ?? skillID, skillID }],
      target ?? this.panelWebview ?? undefined
    );
  }

  // -------------------------------------------------------------------------
  // Zurückspulen (Revert)
  // -------------------------------------------------------------------------

  /** Allen Webviews der Session den Revert-Zustand schicken (inkl. Dimmen). */
  private postRevert(sessionID: string): void {
    const revert = toRevertView(this.reverts.get(sessionID)) ?? null;
    for (const wv of this.webviews) {
      if (this.sessionOf(wv) === sessionID)
        this.postTo(wv, { type: "revertChanged", sessionID, revert });
    }
  }

  /**
   * Zurückspulen bis vor `messageID` (eine Nutzernachricht): Dateien sofort
   * auf den damaligen Stand, Nachricht zum Bearbeiten ins Eingabefeld.
   * Bestätigt wird mit rewindConfirm oder der nächsten Nachricht.
   */
  async rewind(messageID: string, target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    const id = this.sessionOf(target);
    if (!s || !id) return;
    // Ein bereits vorgemerkter Punkt wird erst bestätigt bzw. ersetzt –
    // der Server erlaubt genau einen.
    const raw = await s.revertStageRaw(id, messageID);
    if (raw !== undefined) this.reverts.set(id, raw);
    this.postRevert(id);
    const text = this.sessionStates.get(id)?.messages.get(messageID)?.text;
    if (text) this.setComposerText(text, target);
    this.logLine(`Zurückgespult: ${id} vor ${messageID}`);
  }

  /** Vorgemerktes Zurückspulen zurücknehmen: Dateien wieder wie vorher. */
  async rewindUndo(target?: WebviewLike): Promise<void> {
    const s = this.sessions;
    const id = this.sessionOf(target);
    if (!s || !id || !this.reverts.has(id)) return;
    await s.revertClear(id);
    this.reverts.delete(id);
    this.postRevert(id);
  }

  /** Zurückspulen bestätigen: Nachrichten ab dem Punkt endgültig entfernen. */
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

  /** Patch einer wiederhergestellten Datei anzeigen (aus dem Revert-Zustand). */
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
   * Lädt die Dateiänderungen des Chats im Webview (seit der ersten
   * Nachricht) und schickt sie an genau dieses Webview.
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
      this.logLine(`Änderungen laden fehlgeschlagen: ${describeCause(err)}`);
      const e =
        err instanceof ChatServerError
          ? err
          : classifyError(err, this.cfg?.baseUrl ?? "", this.locale);
      send(this.changes.get(id) ?? [], { error: e.message });
    }
  }

  /** Geänderte Datei im Diff-Editor öffnen (vorher ↔ jetzt). */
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

  /** Arbeitsverzeichnis einer Session (Location, sonst der Workspace). */
  private sessionDirectory(sessionID: string): string | undefined {
    const loc = this.sessionList.find((x) => x.id === sessionID)?.location;
    return loc || this.getWorkspace?.()?.path;
  }

  /**
   * Bricht einen laufenden Subagenten ab: über die Jobs-API (Job-ID =
   * Kind-Session; der Server meldet danach `cancelled`), bei älteren
   * Servern ohne Jobs-Route per Interrupt der Kind-Session.
   */
  async stopSubagent(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    this.userStopped.add(sessionID);
    try {
      await s.cancelJob(sessionID);
      this.logLine(`Subagent ${sessionID} abgebrochen (Job)`);
      return;
    } catch (err) {
      this.logLine(`Job-Abbruch nicht möglich (${describeCause(err)}) – Interrupt`);
    }
    try {
      await s.interrupt(sessionID);
      this.logLine(`Subagent ${sessionID} abgebrochen`);
    } catch (err) {
      this.notifyError(err);
    }
  }

  /**
   * Hintergrund-Aufgaben übernehmen (Event oder Jobs-API) und melden;
   * Subagenten setzen zugleich den Karten-Status. Beendete Jobs bleiben
   * (begrenzt) sichtbar, damit die Liste zeigt, was gerade fertig wurde.
   */
  private upsertJobs(jobs: JobView[]): void {
    if (jobs.length === 0) return;
    for (const job of jobs) {
      const byUser = job.status === "cancelled" && this.userStopped.has(job.id);
      this.jobs.set(job.id, { ...this.jobs.get(job.id), ...job, ...(byUser ? { byUser } : {}) });
      if (job.childSessionID) {
        this.childParent.set(job.childSessionID, job.sessionID);
        // Neuer Subagent: Regeln des Haupt-Chats übernehmen.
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

  /** Laufende Aufgaben einer Session samt Unter-Sessions nachladen (nach Reload). */
  private async refreshJobs(sessionID: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    let running: JobView[];
    try {
      running = await s.listJobs(sessionID);
    } catch {
      return; // ältere Server ohne Jobs-Route
    }
    // Was wir als laufend kannten, aber nicht mehr läuft, ist beendet.
    const ids = new Set(running.map((j) => j.id));
    const stale = [...this.jobs.values()].filter(
      (j) => j.status === "running" && !ids.has(j.id) && j.sessionID === sessionID
    );
    for (const j of stale) this.jobs.delete(j.id);
    if (running.length > 0) this.upsertJobs(running);
    else if (stale.length > 0) this.broadcast(this.jobsMessage());
    // Offene Anfragen laufender Subagenten nachladen (Events nach Reload weg).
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

  /** Hintergrund-Aufgabe abbrechen. */
  async cancelJob(id: string): Promise<void> {
    const s = this.sessions;
    if (!s) return;
    this.userStopped.add(id);
    try {
      await s.cancelJob(id);
      this.logLine(`Job ${id} abgebrochen`);
    } catch (err) {
      this.notifyError(err);
    }
  }

  /**
   * „Weiter“: Prompt an eine unterbrochene Session. Bei einer Kind-Session
   * (Subagent) erhält die Eltern-Session danach automatisch ein neues
   * Ergebnis und arbeitet weiter (live verifiziert 2.4.3).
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
      this.logLine(`Session ${sessionID} fortgesetzt`);
    } catch (err) {
      this.notifyError(err);
    }
  }

  /** Übernimmt Subagent-Status und meldet die Änderungen allen Webviews. */
  private setSubagentStatus(entries: Iterable<[string, SubagentJobStatus]>): void {
    let changed = false;
    let jobsChanged = false;
    for (const [id, status] of entries) {
      if (this.subagentStatus.get(id) === status) continue;
      this.subagentStatus.set(id, status);
      changed = true;
      // Job-Eintrag mitziehen (z. B. nach „Weiter“ wieder „läuft“, nach dem
      // neuen Ergebnis „fertig“) – sonst zählte er weiter als unterbrochen.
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
   * Status der Subagenten einer Session nach dem Laden der Historie: Ohne
   * Ergebnis-Nachricht wäre eine Karte sonst dauerhaft „läuft“ (z. B. nach
   * Reload, Abbruch oder Fehler). Laufend = in der Jobs-Liste (die nur
   * laufende Jobs enthält); sonst entscheidet `outcome` der Kind-Session.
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
      return; // ältere Server ohne Jobs-Route: Karten bleiben wie bisher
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

  /** Schickt Daten an das Verwaltungs-Modal des Webviews (Default: Seitenleiste). */
  postCatalog(data: CatalogData, target?: WebviewLike): void {
    const wv = target ?? this.panelWebview;
    if (wv) this.postTo(wv, { type: "catalog", data });
  }

  /**
   * Öffnet das Verwaltungs-Modal in der Seitenleiste (Befehlspalette).
   * Ist sie noch nicht geladen, folgt das Öffnen nach ihrem "ready".
   */
  showCatalog(what: CatalogTab): void {
    if (this.panelWebview) {
      this.postTo(this.panelWebview, { type: "showCatalog", what });
      return;
    }
    this.pendingCatalog = what;
  }

  /**
   * Hängt einen Agenten-Chip an (Subagent ansprechen); er geht mit der
   * nächsten Nachricht als `agents: [{ name }]` an den Server.
   */
  attachAgent(name: string, target?: WebviewLike): void {
    this.addChips(
      [{ id: `agent:${name}`, kind: "agent", label: "@" + name, agentName: name }],
      target ?? this.panelWebview ?? undefined
    );
  }

  /** Agent der Session des Webviews (bzw. im leeren Chat gemerkt). */
  currentAgentOf(target?: WebviewLike): string | undefined {
    return this.agentOf(this.sessionOf(target), target);
  }

  /** Setzt den Text des Eingabefelds (z. B. vorbereiteter Skill-Prompt). */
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
  // Anhänge
  // -------------------------------------------------------------------------

  private chipKeyOf(target?: WebviewLike): string {
    return this.sessionOf(target) ?? "";
  }

  /** Fügt Anhänge hinzu und sendet die neue Liste (auch für leere Chats). */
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
    // × an einem Datei-/Auswahl-Chip: Quelle für diese Session verwerfen,
    // damit die Auto-Erkennung sie nicht sofort wieder anhängt. Bis zur
    // erneuten Anzeige der Webview (onWebviewShown) bleibt es entfernt.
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
   * Editor-Kontext der Extension (aktive Datei + aktuelle Auswahl) setzen:
   * die Quelle der automatisch angehängten Composer-Chips. Rufen die
   * Auto-Chips in allen Session-Chip-Listen neu an (Broadcast nur bei
   * tatsächlicher Änderung).
   */
  setEditorContext(file: AttachmentRef | null, selection: AttachmentRef | null): void {
    this.editorContext = { file, selection };
    this.refreshAutoChips();
  }

  /**
   * Webview wurde (wieder) angezeigt (Panel/Tab geöffnet): verworfene
   * Auto-Anhänge der Session zurücksetzen und neu erkennen – die
   * Auto-Attach-Entscheidung beginnt von vorn. Fokussiert außerdem das
   * Eingabefeld (bisheriger Sichtbarkeits-Verhalten).
   */
  onWebviewShown(target: WebviewLike): void {
    this.dismissedAuto.delete(this.chipKeyOf(target));
    this.refreshAutoChips();
    this.focusWebviewInput(target);
  }

  /**
   * Quellen-Schlüssel eines auto-erkennbaren Anhangs (Datei bzw. Auswahl
   * pro Datei) oder null (Bilder, lokale Dateien, Workspace …).
   */
  private autoSourceOf(ref: AttachmentRef): string | null {
    if (ref.kind === "file" && ref.uri) return "file:" + ref.uri;
    if (ref.kind === "selection" && ref.uri) return "sel:" + ref.uri;
    return null;
  }

  /**
   * Hält die Auto-Chips (aktive Datei + Auswahl) in allen Chip-Listen
   * aktuell: neue Kandidaten anhängen, veraltete entfernen, verworfene
   * (×) auslassen. Manuell angehängte Chips bleiben unberührt.
   */
  private refreshAutoChips(): void {
    const keys = new Set<string>([
      ...this.attachments.keys(),
      ...Array.from(this.webviewSessions.values()).filter((k): k is string => k !== null)
    ]);
    // Leere Chats haben den Chip-Key "", der sonst nur existiert, wenn
    // bereits Chips angehängt wurden – aber genau dort sollen die
    // Auto-Chips zuerst erscheinen.
    if (this.hasEmptyWebview()) keys.add("");
    for (const key of keys) {
      const current = this.attachments.get(key) ?? [];
      const auto = this.autoChipIds.get(key) ?? new Set<string>();
      const dismissed = this.dismissedAuto.get(key);
      // Veraltete Auto-Chips herausfiltern; der Rest (manuelle Chips) bleibt.
      const base = current.filter((a) => !auto.has(a.id));
      const next = [...base];
      const nextAuto = new Set<string>();
      for (const candidate of [this.editorContext.file, this.editorContext.selection]) {
        if (!candidate) continue;
        const source = this.autoSourceOf(candidate);
        if (source !== null && dismissed?.has(source)) continue;
        if (next.some((a) => a.id === candidate.id)) {
          // Gleiche ID bereits vorhanden (ggf. manuell angehängt) –
          // nur als auto markieren, keinen Duplikat.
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

  /** Bilder (z. B. per Zwischenablage) als Chips anhängen. */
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
   * Aus dem System-Dateidialog des Webviews gewählte Dateien anhängen.
   * Der Extension-Host entscheidet über die Darstellung: Bilder inline
   * (data-URL), alle anderen Dateien als temporäre Datei auf dem Host
   * (der OpenCode-Server liest file://-URIs von der Platte).
   */
  async attachLocalFiles(files: FilePayload[], target?: WebviewLike): Promise<void> {
    const result = await this.actions.saveLocalFiles(files);
    if (!result || result.length === 0) return;
    this.addChips(result, target);
  }

  // -------------------------------------------------------------------------
  // Permissions / Fragen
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
      // Lokale Auflösung, damit die Karte sofort verschwindet, falls das
      // Server-Echo (permission.v2.replied) nicht oder spät kommt.
      this.applyEvent(sessionID, { kind: "permissionReplied", sessionID, requestID, reply });
    } catch (err) {
      this.notifyError(err);
    }
  }

  /**
   * Setzt den Permission-Modus der dem Webview zugeordneten Session.
   * Bestehende ausstehende Karten, die den neuen Modus automatisch
   * freigibt, werden sofort freigegeben; die Webviews der Session
   * erhalten den aktualisierten chatState (Pill + Karten).
   */
  setPermissionMode(mode: PermissionMode, target?: WebviewLike): void {
    // Leerer Chat: die Wahl gilt für die nächste Session; ein Arbeitsmodus
    // hebt außerdem eine gemerkte Plan-Wahl auf.
    if (target !== undefined && this.webviewSessions.get(target) === null) {
      const hadPlan = this.pendingPlanWebviews.delete(target);
      if (!hadPlan && this.pendingModes.get(target) === mode) return;
      this.pendingModes.set(target, mode);
      this.postTo(target, this.chatStateFor(null, target));
      this.logLine(`Permission-Modus für die nächste Session gewählt: ${mode}`);
      return;
    }
    const id = this.sessionOf(target);
    if (!id) return;
    // Ein Arbeitsmodus verlässt den Plan-Agenten – auch wenn sich der
    // Permission-Modus selbst nicht ändert.
    if (this.agentOf(id) === "plan") this.exitPlan(id);
    const prev = this.modeFor(id);
    if (prev === mode) return;
    this.permissionModes.set(id, mode);
    this.logLine(`Permission-Modus für ${id}: ${prev} -> ${mode}`);
    void this.applySessionRules(id);
    // Laufende Subagenten folgen dem Modus ihres Haupt-Chats.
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
   * Stellt die dem Webview zugeordnete Session auf den Plan-Agenten um
   * (Server-seitig, read-only – der Agent plant, ohne etwas zu ändern).
   * Der vorherige Agent wird gemerkt, damit die Rückkehr per
   * Moduswahl (Ask/Auto/Bypass) zum Ausgangspunkt führt. Ohne aktive
   * Session (leerer Chat) wird die Wahl gemerkt und die nächste
   * erstellte Session direkt auf dem Plan-Agenten erzeugt.
   *
   * Optimistisch: die UI wird sofort aktualisiert; das Server-Echo
   * (session.next.agent.switched) ist message-scoped und kommt erst mit
   * der nächsten Nachricht – ohne das sofortige Update würde sich die
   * Pill erst dann umschalten.
   */
  enterPlan(target?: WebviewLike): void {
    const s = this.sessions;
    if (!s) return;
    if (target !== undefined && this.webviewSessions.get(target) === null) {
      if (this.pendingPlanWebviews.has(target)) return;
      this.pendingPlanWebviews.add(target);
      this.postTo(target, this.chatStateFor(null, target));
      this.logLine("Plan-Modus gemerkt (leerer Chat): gilt für die nächste Session");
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
      this.logLine(`Plan-Modus betreten fehlgeschlagen (${id}): ${describeCause(err)}`);
      this.notifyError(err);
    });
  }

  /** Verlässt den Plan-Modus: stellt den vorherigen Agenten wieder her. */
  private exitPlan(id: string): void {
    const s = this.sessions;
    const back = this.planReturnAgents.get(id) || "build";
    this.planReturnAgents.delete(id);
    if (!s) return;
    this.setSessionAgent(id, back);
    void s.switchAgent(id, back).catch((err) => {
      // Server ist weiterhin auf Plan: UI und Merk-Eintrag wiederherstellen.
      this.planReturnAgents.set(id, back);
      this.setSessionAgent(id, "plan");
      this.logLine(`Plan-Modus verlassen fehlgeschlagen (${id} -> ${back}): ${describeCause(err)}`);
      this.notifyError(err);
    });
  }

  /**
   * Uebertraegt die im leeren Chat gemerkten Wahlen (Plan-Agent,
   * Permission-Modus) auf die gerade erstellte Session und räumt sie
   * auf. Nur bei erfolgreicher Erstellung: scheitert die Session, bleibt
   * der Zustand für den erneuten Versuch erhalten.
   */
  private applyPendingCreation(sessionID: string, target?: WebviewLike): void {
    if (target === undefined) return;
    if (this.pendingPlanWebviews.delete(target)) {
      this.logLine(`Session ${sessionID} startet auf dem Plan-Agenten`);
    }
    const agent = this.pendingAgents.get(target);
    if (agent !== undefined) {
      this.pendingAgents.delete(target);
      this.logLine(`Session ${sessionID} startet auf dem Agenten ${agent}`);
    }
    const mode = this.pendingModes.get(target);
    if (mode) {
      this.permissionModes.set(sessionID, mode);
      this.pendingModes.delete(target);
    }
  }

  /**
   * Setzt den Agenten in der lokalen Session-Liste und informiert die
   * gebundenen Webviews sofort (Optimistic Update – siehe enterPlan).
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
      // Server 2.3.2: Karten aus Frage-Forms (alle Fragen mit Feld-Key)
      // werden über den Form-Reply-Endpunkt beantwortet; sonst Legacy.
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
          // Bei Einzelwahl kann ein eigener Text die Option ersetzen –
          // der letzte Eintrag des Arrays hat Vorrang.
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
  // Webview-Nachrichten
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
        this.logLine(`Webview bereit (aktueller Status: ${this.status})`);
        // Neu geladenes Webview: eine vorher offene Suche ist weg.
        this.setSearchOpenFor(target, false);
        this.sendSnapshot(target);
        if (this.pendingCatalog && target === this.panelWebview) {
          this.postTo(target, { type: "showCatalog", what: this.pendingCatalog });
          this.pendingCatalog = null;
        }
        return;
      case "webviewError":
        this.logLine(`Webview-Fehler: ${msg.message}`);
        return;
      case "newSession":
        // Panel: "+" legt einen neuen leeren Tab an, sonst neue globale Session.
        if (target === this.panelWebview) this.createPanelTab(null);
        else await this.newSession(target);
        return;
      case "newChatTab":
        // Panel: neuer Tab im Tab-Strip; Editor-Webview: echter VS-Code-Chat-Tab.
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
          // Nur fragen, wenn sich tatsächlich etwas ändert.
          if (
            this.modeFor(this.sessionOf(target), target) !== "bypass" &&
            !(await this.actions.confirmBypassMode())
          ) {
            this.logLine("Bypass-Modus vom Nutzer abgelehnt");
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
        // Kind-Session als eigener Editor-Tab (live mitlesen, nachfragen).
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
    this.sessionStates.clear();
    this.pendingEvents.clear();
  }
}
