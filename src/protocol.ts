/**
 * Gemeinsames postMessage-Protokoll zwischen Extension Host und Webview.
 * Alle Nachrichten werden auf der Extension-Seite defensiv dekodiert
 * (isWebviewMessage), da der Webview-Inhalt als nicht vertrauenswürdig gilt.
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
  /** Verfügbare Varianten (Thinking-Stufen) des Modells, ggf. leer. */
  variants?: string[];
  /** Kontextfenster in Tokens (wenn der Server es mitliefert). */
  context?: number;
  vision?: boolean;
  /** Veröffentlichungszeitstempel (Unix-ms), wenn vom Server mitgeliefert. */
  released?: number;
}

/** Ein Slash-Befehl des OpenCode-Servers (z. B. init, review). */
export interface CommandItem {
  name: string;
  description?: string;
}

/**
 * Ein Skill des OpenCode-Servers (`GET /api/skill`, Server 2.3.x).
 * scope: Herkunft – "project" (im Workspace), "user" (Home-Verzeichnis,
 * z. B. ~/.claude/skills) oder "builtin" (`skill://…`, im Server enthalten).
 */
export interface SkillItem {
  id: string;
  name: string;
  description?: string;
  scope: "project" | "user" | "builtin";
  /** Absoluter Pfad der SKILL.md (bei builtin `skill://…`). */
  path?: string;
}

/** Ein MCP-Server, wie ihn das Verwaltungs-Modal anzeigt. */
export interface McpServerView {
  name: string;
  status: "connected" | "pending" | "disabled" | "failed" | "needs_auth" | "unknown";
  error?: string;
  /** Wo der Server eingetragen ist (fehlt = nicht in einer bekannten Datei). */
  scope?: "project" | "global";
  /** Dauerhaft deaktiviert (laut Konfigurationsdatei). */
  disabled?: boolean;
}

/** Ein Agent des Servers (Agenten-Tab). */
export interface AgentView {
  id: string;
  name: string;
  description?: string;
  mode: "primary" | "subagent" | "all";
  /** Eigene Agenten-Datei (fehlt = eingebaut bzw. per Konfiguration). */
  scope?: "project" | "global";
}

/** Tabs des Verwaltungs-Modals. */
export type CatalogTab = "skills" | "mcp" | "agents";

export interface CatalogData {
  what: CatalogTab;
  agents?: AgentView[];
  /** Agent der Session des Webviews (Agenten-Tab: "aktiv"). */
  currentAgent?: string;
  skills?: SkillItem[];
  mcp?: McpServerView[];
  /** IDs der MCP-Vorlagen (z. B. "playwright"). */
  presets?: string[];
  /** Ein Workspace ist offen (Projekt-Scope wählbar). */
  hasWorkspace: boolean;
  /** Laufende Aktion (Text) – das Modal zeigt einen Fortschrittshinweis. */
  busy?: string;
  notice?: { text: string; kind: "info" | "error" };
}

/** Aktionen aus dem Verwaltungs-Modal. */
export type CatalogAction =
  | { kind: "openSkillFile"; id: string }
  | { kind: "useAgent"; id: string }
  | { kind: "openAgentFile"; id: string }
  | {
      kind: "createAgent";
      name: string;
      description: string;
      mode: "primary" | "subagent";
      /** System-Prompt (leer = Gerüst bzw. vom Agenten schreiben lassen). */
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
      op: "connect" | "disconnect" | "enable" | "disable" | "remove" | "auth" | "openConfig";
    }
  | {
      kind: "addMcp";
      name: string;
      scope: "project" | "global";
      /** Vorlage (z. B. "playwright") oder eigener Befehl/URL. */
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
  /** Bildinhalt als data-URL (nur kind "image"). */
  dataUrl?: string;
  /** Skill-ID (nur kind "skill") – geht als `skills: [{ id }]` an den Prompt. */
  skillID?: string;
  /** Agent (nur kind "agent") – geht als `agents: [{ name }]` an den Prompt. */
  agentName?: string;
}

/** Eine lokal (am Rechner der Webview) gewählte Datei als data-URL. */
export interface FilePayload {
  name: string;
  mime: string;
  dataUrl: string;
}

export type ConnectionStatus =
  "connected" | "connecting" | "disconnected" | "auth-error" | "unreachable";

/**
 * Einrichtungs-Zustand (Ersteinrichtung / Selbstheilung, src/setup.ts):
 * was fehlt bzw. gerade passiert. null = alles in Ordnung.
 */
export type SetupIssue =
  /** Keine OpenCode-CLI gefunden; installCommand = offizieller Installer (falls verfügbar). */
  | { kind: "cli-missing"; env: string; installCommand?: string }
  /** CLI zu alt (OpenCode 1) – die Extension braucht OpenCode 2. */
  | { kind: "cli-outdated"; version: string }
  /** Installation/Update läuft im Terminal; die Extension wartet auf die CLI. */
  | { kind: "installing" }
  /** Hintergrund-Dienst wird gestartet. */
  | { kind: "starting" }
  /** Start fehlgeschlagen (Meldung der CLI). */
  | { kind: "start-failed"; message: string }
  /** Verbunden, aber kein Modell verfügbar (kein Provider angemeldet). */
  | { kind: "no-models" };

/**
 * Hintergrund-Aufgabe (`Job.Info`, Jobs-API/`experimental.job.updated`,
 * Server 2.4.3): Subagent (Job-ID = Kind-Session) oder Shell-Befehl.
 */
export interface JobView {
  id: string;
  kind: string;
  /** Session, in der der Job läuft (Eltern-Session des Subagenten). */
  sessionID: string;
  status: SubagentStatus;
  title?: string;
  childSessionID?: string;
  agent?: string;
  description?: string;
  command?: string;
  started?: number;
  completed?: number;
  /** Vom Nutzer gestoppt (zählt nicht als „unterbrochen“). */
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

/** Zustellart einer Nachricht während einer laufenden Antwort. */
export type SendDelivery = "steer" | "queue" | "interrupt";

/** Status eines Subagenten (Jobs-API bzw. `Session.outcome`). */
export type SubagentStatus = "running" | "completed" | "failed" | "cancelled";

const SUBAGENT_STATUSES: ReadonlySet<string> = new Set<SubagentStatus>([
  "running",
  "completed",
  "failed",
  "cancelled"
]);

/** Aktionen aus dem Einrichtungs-Banner. */
export type SetupAction =
  "install" | "upgrade" | "locateCli" | "download" | "login" | "retry" | "showLog";

const SETUP_ACTIONS: ReadonlySet<string> = new Set<SetupAction>([
  "install",
  "upgrade",
  "locateCli",
  "download",
  "login",
  "retry",
  "showLog"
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
      return typeof x.message === "string";
    case "installing":
    case "starting":
    case "no-models":
      return true;
    default:
      return false;
  }
}

/**
 * Umfang der Chat-Liste: nur Chats des geöffneten Projekts (erster
 * Workspace-Ordner) oder alle Chats des Servers.
 */
export type SessionScope = "project" | "all";

export interface SessionSummary {
  id: string;
  title: string;
  localTitle?: string;
  updatedAt: number;
  model?: string;
  /** Aktueller Agent der Session (Server-Wahrheit, z. B. "build"). */
  agent?: string;
  location?: string;
  busy?: boolean;
}

export type ChatPartKind = "text" | "reasoning" | "tool" | "shell";

/** Eine durch das Zurückspulen wiederhergestellte Datei (`FileDiff.Info`). */
export interface RevertFile {
  file: string;
  status: "added" | "deleted" | "modified";
  additions: number;
  deletions: number;
}

/**
 * Vorgemerktes Zurückspulen (`Session.Revert`, Server 2.3.2): ab
 * `messageID` sind die Nachrichten verworfen und die Dateien bereits
 * wiederhergestellt – bis zur Bestätigung (commit) oder Rücknahme (clear).
 */
export interface RevertView {
  messageID: string;
  files: RevertFile[];
}

/** Vom Agenten gestarteter Subagent (Tool `subagent`, Server 2.3.x). */
export interface SubagentInfo {
  agent: string;
  description: string;
  /** Kind-Session (sobald der Server sie gemeldet hat). */
  sessionID?: string;
}

/** Eintrag der Aufgabenliste des Agenten (Tool `todowrite`). */
export interface TodoItem {
  content: string;
  /** pending | in_progress | completed | cancelled (Server-Werte, ggf. weitere). */
  status: string;
}

/** Ergebnis-Nachricht eines Subagenten (synthetic, `metadata.source = "subagent"`). */
export interface SubagentResult {
  childID: string;
  agent?: string;
  /** completed | failed | … (Server-Wert) */
  state: string;
  description?: string;
}

export interface ChatPart {
  id: string;
  kind: ChatPartKind;
  streaming?: boolean;
  /** Inhalt für "text"/"reasoning" */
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
  /** "tool" = Subagent-Start (Karte statt Tool-Zeile). */
  subagent?: SubagentInfo;
  /** "tool" = Aufgabenliste (Checkliste statt Tool-Zeile). */
  todos?: TodoItem[];
  /** "tool" = geänderte Dateien (edit/patch: `metadata.files`), Patch mit kurzem Kontext. */
  fileDiffs?: ToolFileDiff[];
}

/**
 * Dateiänderung eines Tool-Aufrufs (`metadata.files[]` von edit/patch,
 * live verifiziert 2.4.3 – in Historie und `session.tool.success`).
 */
export interface ToolFileDiff {
  file: string;
  status: "added" | "deleted" | "modified";
  additions: number;
  deletions: number;
  /** Unified Diff (3 Zeilen Kontext); bei sehr großen Patches gekürzt. */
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
  /** Unix-Zeitstempel in ms */
  timestamp: number;
  text?: string;
  parts?: ChatPart[];
  attachments?: AttachmentRef[];
  agent?: string;
  model?: string;
  finish?: string;
  cost?: number;
  tokens?: ChatTokens;
  error?: { message: string; retryable: boolean };
  streaming?: boolean;
  /** role "system": Ergebnis eines Subagenten (eigene Karte). */
  subagentResult?: SubagentResult;
}

export interface PermissionCard {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  metadata?: Record<string, unknown>;
  /**
   * Von der Extension im Permission-Modus (auto/bypass) automatisch
   * freigegeben – die Karte wird gedimmt mit Badge statt Aktionsknöpfen
   * gerendert, bis der Request aufgelöst ist.
   */
  autoApproved?: boolean;
  /**
   * Anfrage eines Subagenten (Kind-Session), im Haupt-Chat angezeigt:
   * Anzeigename des Subagenten. `sessionID` bleibt die Kind-Session.
   */
  subagent?: string;
}

export interface QuestionOption {
  label: string;
  description: string;
  /** Wire-Wert, der bei der Antwort zurückgesendet wird (Forms); fehlt = label. */
  value?: string;
}

/** Eine einzelne Frage; eine Anfrage kann mehrere Fragen enthalten. */
export interface QuestionInfo {
  /** Kurze Überschrift (max. 30 Zeichen). */
  header: string;
  question: string;
  options: QuestionOption[];
  multiple: boolean;
  /** Freie Antwort neben den Optionen erlaubt. */
  custom: boolean;
  /** Feld-Key einer Frage-Form (Server 2.3.2); im Legacy-Format abwesend. */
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
 * Nutzungsstatus, von der Extension aus den Nachrichten berechnet (kein
 * separater REST-Aufruf). `contextUsed` = Input-Tokens der letzten
 * Assistant-Nachricht; `sessionTokens`/`sessionCost` = Session-Summen.
 */
export interface ChatUsage {
  /** Tokens im aktiven Kontextfenster (Server-Wert des letzten Schritts). */
  contextUsed: number;
  /** Kontextfenster des Modells in Tokens (falls bekannt). */
  contextTotal?: number;
  /** Gesamt-Tokens (in + out + Reasoning) aller Nachrichten der Session. */
  sessionTokens: number;
  /** Gesamtkosten der Session in USD. */
  sessionCost: number;
}

export type WebviewToExtension =
  | { type: "ready" }
  | { type: "webviewError"; message: string }
  | { type: "newSession" }
  | { type: "newChatTab" }
  /** Chat-Tab im Panel (rechte Fläche) aktivieren. */
  | { type: "selectChatTab"; id: string }
  /** Chat-Tab im Panel (rechte Fläche) schließen. */
  | { type: "closeChatTab"; id: string }
  | { type: "switchSession"; sessionID: string }
  | { type: "renameSession"; sessionID: string; title: string }
  | { type: "deleteSession"; sessionID: string }
  | { type: "rewind"; messageID: string }
  | { type: "rewindUndo" }
  | { type: "rewindConfirm" }
  | { type: "openRevertFile"; file: string }
  /** Aufgabenliste des Agenten (`experimental.todo`) ein-/ausschalten. */
  | { type: "setTodo"; enabled: boolean }
  /**
   * Entwurf des Eingabefelds für einen Chat speichern ("" = neuer Chat);
   * leerer Text löscht den Entwurf.
   */
  | { type: "saveDraft"; sessionID: string; text: string }
  /** Suchleiste geöffnet/geschlossen (Kontext für die Esc-Taste). */
  | { type: "searchState"; open: boolean }
  /** Hintergrund-Aufgabe abbrechen (Jobs-API). */
  | { type: "cancelJob"; id: string }
  /**
   * Unterbrochene Session weiterlaufen lassen („Weiter“): Prompt an diese
   * Session (Kind-Session eines Subagenten oder der Chat selbst).
   */
  | { type: "continueSession"; sessionID: string }
  /** Patch einer Tool-Änderung im Editor zeigen. */
  | { type: "openToolDiff"; file: string; patch: string }
  /** Dateiänderungen des aktuellen Chats laden (Änderungs-Panel). */
  | { type: "loadChanges" }
  /** Eine geänderte Datei im Diff-Editor öffnen (vorher ↔ jetzt). */
  | { type: "openChange"; file: string }
  | { type: "searchSessions"; query: string }
  | { type: "setSessionScope"; scope: SessionScope }
  | {
      type: "send";
      text: string;
      attachments: AttachmentRef[];
      /**
       * Zustellung, während der Agent arbeitet (Server 2.4.3, live
       * verifiziert): "steer" = vor dem nächsten Modellaufruf (Standard),
       * "queue" = nach der laufenden Arbeit, "interrupt" = erst stoppen,
       * dann senden (Extension-seitig).
       */
      delivery?: SendDelivery;
    }
  | {
      type: "runCommand";
      /** Befehlsname ohne Schrägstrich, z. B. "init". */
      name: string;
      /** Argumente nach dem Befehlsnamen; leer erlaubt. */
      text?: string;
    }
  | { type: "stop" }
  /** Kompaktiert die Session (serverseitige Zusammenfassung, 204). */
  | { type: "compactSession" }
  | { type: "retry" }
  | { type: "editResend"; text: string }
  | { type: "selectModel"; model: ModelRef | null }
  /**
   * Permission-Modus der aktiven Session setzen (ask/auto/bypass);
   * steuert, welche Permission-Requests die Extension automatisch
   * mit "once" beantwortet.
   */
  | { type: "setPermissionMode"; mode: PermissionMode }
  /**
   * Session auf den Plan-Agenten (Server-seitig, read-only) umstellen.
   * Verlassen des Plan-Modus erfolgt implizit über setPermissionMode.
   */
  | { type: "enterPlan" }
  | { type: "attachActiveFile" }
  | { type: "attachSelection" }
  | { type: "attachImages"; images: FilePayload[] }
  | {
      type: "attachLocalFiles";
      /** Aus dem System-Dateidialog des Webviews gewählte Dateien. */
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
   * Server-Adresse manuell setzen (Eingabefeld der Extension; leer =
   * zurück zur automatischen Service-Erkennung).
   */
  | { type: "setServerUrl" }
  | { type: "setupAction"; action: SetupAction }
  | { type: "copyText"; text: string }
  | { type: "insertAtCursor"; text: string; language?: string }
  | { type: "openCodeFile"; code: string; language: string };

/** Chat-Tab im Panel (rechte Fläche); nur das Panel-Webview erhält diese. */
export interface PanelTabInfo {
  id: string;
  /** An den Tab gebundene Session (null = neuer Chat). */
  sessionID: string | null;
}

export type ExtensionToWebview =
  | { type: "connection"; status: ConnectionStatus; detail?: string }
  /** Einrichtungs-Zustand (null = in Ordnung). */
  | { type: "setupIssue"; issue: SetupIssue | null }
  /** Liste der Hintergrund-Aufgaben öffnen (Befehl). */
  | { type: "openJobs" }
  /** Bekannte Hintergrund-Aufgaben (laufend + zuletzt beendet). */
  | { type: "jobs"; jobs: JobView[] }
  /** Suche im Chat öffnen (Strg+F / Befehl). */
  | { type: "openSearch" }
  /** Server-Funktionen aus der Konfiguration (todo = `experimental.todo`). */
  | { type: "features"; todo: boolean }
  /**
   * Status der Subagenten (Kind-Session-ID → Status), vollständige Tabelle
   * (Jobs-API / `experimental.job.updated` / `Session.outcome`).
   */
  | { type: "subagentStatus"; statuses: Record<string, SubagentStatus> }
  /**
   * Dateiänderungen eines Chats (`GET /api/session/{id}/diff?from=<erste
   * Nachricht>`); loading = Abruf läuft, error = Abruf fehlgeschlagen.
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
      /** False ohne Workspace-Ordner: dann gibt es nur "alle", ohne Umschalter. */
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
      /** Permission-Modus der Session (Default: "ask"). */
      permissionMode: PermissionMode;
      /** Aktueller Agent der Session (Server-Wahrheit, z. B. "build"/"plan"). */
      agent?: string;
      /** Nutzungsstatus (Kontext + Session-Gesamt); ohne Session abwesend. */
      usage?: ChatUsage;
      /** Vorgemerktes Zurückspulen der Session (fehlt = keines). */
      revert?: RevertView;
      /** Gespeicherter Entwurf des Eingabefelds für diesen Chat (fehlt = leer). */
      draft?: string;
    }
  /** Zuletzt gesendete Prompts des Projekts (neueste zuerst) für ↑/↓. */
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
  | { type: "chatTabs"; tabs: PanelTabInfo[]; activeId: string }
  | { type: "toast"; text: string; kind: "info" | "error" };

// ---------------------------------------------------------------------------
// Defensives Dekodieren (Extension-Seite)
// ---------------------------------------------------------------------------

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isSessionScope(x: unknown): x is SessionScope {
  return x === "project" || x === "all";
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

export function isWebviewMessage(x: unknown): x is WebviewToExtension {
  if (!isRecord(x)) return false;
  const t = x.type;
  switch (t) {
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
      return Object.keys(x).length <= 1;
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
// Defensives Dekodieren (Webview-Seite, eingehende Extension-Nachrichten)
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
  "openConfig"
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
  return x === "skills" || x === "mcp" || x === "agents";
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
      return isNonEmptyString(x.id);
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
    (x.disabled === undefined || typeof x.disabled === "boolean")
  );
}

function isCatalogData(x: unknown): x is CatalogData {
  if (!isRecord(x) || !isCatalogTab(x.what)) return false;
  if (x.agents !== undefined && !(Array.isArray(x.agents) && x.agents.every(isAgentView))) {
    return false;
  }
  if (!isOptString(x.currentAgent)) return false;
  if (typeof x.hasWorkspace !== "boolean" || !isOptString(x.busy)) return false;
  if (x.skills !== undefined && !(Array.isArray(x.skills) && x.skills.every(isSkillItem))) {
    return false;
  }
  if (x.mcp !== undefined && !(Array.isArray(x.mcp) && x.mcp.every(isMcpServerView))) {
    return false;
  }
  if (
    x.presets !== undefined &&
    !(Array.isArray(x.presets) && x.presets.every((p) => typeof p === "string"))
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
    case "openJobs":
      return Object.keys(x).length === 1;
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
    default:
      return false;
  }
}
