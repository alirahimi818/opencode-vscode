/**
 * Session-Verwaltung gegen den OpenCode-Server (v2 API).
 * Dünne, testbare Hülle um das SDK: Timeouts, Fehlerklassifikation
 * (ChatServerError) und Envelope-Auflösung. Die Webview sieht nur
 * SessionSummary- und SessionMessage-Ansichten.
 */
import type { OpencodeClient } from "@opencode-ai/sdk/v2/client";
import type {
  AgentV2Info,
  CommandV2Info,
  LocationRef,
  ModelRef as SdkModelRef,
  ModelV2Info,
  PromptInput,
  SessionMessage,
  SessionV2Info
} from "@opencode-ai/sdk/v2/types";
import type {
  AgentView,
  JobView,
  RevertFile,
  RevertView,
  CommandItem,
  SkillItem,
  ModelChoice,
  PermissionCard,
  PermissionReply,
  QuestionCard,
  SessionSummary
} from "../protocol";
import { formatModelRef } from "../modelref";
import type { PermissionRule } from "./permissionMode";
import { isPathInside } from "./paths";
import { t, type Locale } from "../i18n";
import { buildAuthHeader, payloadOf } from "../server/client";
import { toFormFieldInfos, toJobView, toQuestionInfos } from "./chatEvent";
import { ChatServerError, classifyError } from "../server/errors";

/** Admitted-Input-Antwort des Prompt-Endpunkts (flacher `{ data }`-Body). */
export interface AdmittedPrompt {
  id: string;
  sessionID: string;
  type?: string;
  payload?: { text?: string; files?: unknown[] };
  delivery?: string;
  time?: { created?: number };
}

/** Die SDK-Aufrufe, die der Chat benötigt (schmale, testbare Oberfläche). */
export type SessionApi = Pick<OpencodeClient["v2"], "session" | "model" | "command" | "agent">;

/**
 * Minimale Key-Value-Store-Oberfläche. VS Codes globalState/Memento
 * erfüllt sie; Test-Fakes sind einfache Objekte.
 * Memento kennt kein remove – `update(key, undefined)` entfernt den Key.
 */
export interface KeyValueStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

/**
 * Maximale Seiten-Größe beim Historie-Laden. Der Server valider
 * limit ≤ 200 – darüber antwortet er mit 400
 * `InvalidRequestError "Expected a value less than or equal to 200 at ["limit"]"`.
 */
const MESSAGE_PAGE_SIZE = 200;

/** Sicherheits-Deckel gegen endlose Paginierung (z. B. kaputter Cursor). */
const MESSAGE_MAX_PAGES = 200;

const LOCAL_TITLE_PREFIX = "opencodeChat.localTitle.";

/**
 * Lokal gespeicherte Session-Titel. Die Server-API bietet kein Umbenennen,
 * daher leben Titel als reine Anzeige-Override in der Extension.
 */
export class LocalTitleStore {
  constructor(private readonly store: KeyValueStore) {}

  titleOf(sessionID: string): string | undefined {
    const v = this.store.get<string>(LOCAL_TITLE_PREFIX + sessionID);
    return typeof v === "string" && v.length > 0 ? v : undefined;
  }

  async set(sessionID: string, title: string): Promise<void> {
    await this.store.update(LOCAL_TITLE_PREFIX + sessionID, title);
  }

  async clear(sessionID: string): Promise<void> {
    await this.store.update(LOCAL_TITLE_PREFIX + sessionID, undefined);
  }
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null;
}

/** SessionV2Info in die Webview-Ansicht; lokale Titel und Busy-Flag optional. */
/**
 * Leere Session: ohne Titel, ohne Kosten und ohne einen einzigen Token –
 * also nie beantwortet. Entsteht, wenn nach dem Anlegen der erste Prompt
 * scheitert (die Extension legt die Session vor dem Senden an; z. B. der
 * 400er bei Auswahl-Anhängen vor 1.0.1). Die v2-API kennt kein Löschen,
 * daher blendet die Liste solche Sessions aus.
 */
export function isEmptySession(info: SessionV2Info): boolean {
  if (typeof info.title === "string" && info.title.trim().length > 0) return false;
  if (typeof info.cost === "number" && info.cost > 0) return false;
  const tk: Record<string, unknown> = isRecord(info.tokens) ? info.tokens : {};
  const cache: Record<string, unknown> = isRecord(tk.cache) ? tk.cache : {};
  const counts = [tk.input, tk.output, tk.reasoning, cache.read, cache.write];
  return counts.every((n) => typeof n !== "number" || n === 0);
}

export function sessionToSummary(
  info: SessionV2Info,
  extra?: { localTitle?: string; busy?: boolean }
): SessionSummary {
  return {
    id: info.id,
    title: typeof info.title === "string" ? info.title : "",
    localTitle: extra?.localTitle,
    updatedAt: info.time && typeof info.time.updated === "number" ? info.time.updated : 0,
    model: info.model ? formatModelRef(info.model) : undefined,
    agent: typeof info.agent === "string" && info.agent.length > 0 ? info.agent : undefined,
    location:
      isRecord(info.location) && typeof info.location.directory === "string"
        ? info.location.directory
        : undefined,
    busy: extra?.busy
  };
}

/**
 * ModelV2Info-Liste in Picker-Einträge. Deaktivierte und deprecated
 * Modelle werden ausgeblendet; je (providerID, id)-Paar entsteht genau ein
 * Eintrag. Die verfügbaren Varianten (Thinking-Stufen) des Modells werden
 * als `variants`-Liste mitgeliefert; duplizierte Modelle werden
 * zusammengeführt (Varianten-Listen vereinigt).
 */
export function toModelChoices(models: ModelV2Info[]): ModelChoice[] {
  const byKey = new Map<string, ModelChoice>();
  const out: ModelChoice[] = [];
  for (const m of models) {
    if (!isRecord(m)) continue;
    const id = m.id;
    const providerID = m.providerID;
    const name = m.name;
    if (typeof id !== "string" || id.length === 0) continue;
    if (typeof providerID !== "string" || providerID.length === 0) continue;
    if (typeof name !== "string" || name.length === 0) continue;
    if (m.enabled === false || m.status === "deprecated") continue;
    const variants: string[] = [];
    if (Array.isArray(m.variants)) {
      for (const v of m.variants) {
        if (
          isRecord(v) &&
          typeof v.id === "string" &&
          v.id.length > 0 &&
          !variants.includes(v.id)
        ) {
          variants.push(v.id);
        }
      }
    }
    const choice: ModelChoice = {
      ref: { id, providerID },
      label: name,
      providerName: providerID,
      variants,
      // Anzeige-Metadaten für das Modell-Menü (Kontext, Vision, Release-Jahr).
      context:
        isRecord(m.limit) && typeof m.limit.context === "number" && m.limit.context > 0
          ? m.limit.context
          : undefined,
      vision:
        isRecord(m.capabilities) && Array.isArray(m.capabilities.input)
          ? m.capabilities.input.includes("image")
          : false,
      released:
        isRecord(m.time) && typeof m.time.released === "number" && m.time.released > 0
          ? m.time.released
          : undefined
    };
    const key = `${providerID}/${id}`;
    const existing = byKey.get(key);
    if (existing) {
      const list = existing.variants ?? [];
      for (const v of variants) {
        if (!list.includes(v)) list.push(v);
      }
      existing.variants = list;
      continue;
    }
    byKey.set(key, choice);
    out.push(choice);
  }
  return out;
}

/**
 * Schmale Agenten-Ansicht (API-Schicht, kein Webview-Protokoll mehr seit
 * 0.6.0 – das Agenten-Menü wurde durch die Permission-Modi ersetzt).
 */
export interface AgentChoice {
  id: string;
  label: string;
  description?: string;
}

/**
 * AgentV2Info-Liste in schmale Einträge. Nur primäre Agenten sind als
 * Session-Modi relevant (`mode: "primary"` oder `"all"`); reine Subagenten
 * (`"subagent"`) und versteckte Agenten (`hidden`) werden ausgeblendet.
 * Duplikate mit gleicher ID werden zusammengeführt.
 */
export function toAgentChoices(agents: AgentV2Info[]): AgentChoice[] {
  const byId = new Map<string, AgentChoice>();
  const out: AgentChoice[] = [];
  for (const a of agents) {
    if (!isRecord(a)) continue;
    const id = a.id;
    if (typeof id !== "string" || id.length === 0) continue;
    if (a.mode !== "primary" && a.mode !== "all") continue;
    if (a.hidden === true) continue;
    const existing = byId.get(id);
    if (existing) continue;
    const choice: AgentChoice = { id, label: id };
    const description = typeof a.description === "string" ? a.description.trim() : "";
    if (description.length > 0) choice.description = description;
    byId.set(id, choice);
    out.push(choice);
  }
  return out;
}

/**
 * Löst die CommandV2Info-Liste aus dem Antwort-Body auf. Je nach Server-
 * Version ist der Body eine Location-Envelope `{ location, data }`, eine
 * Envelope ohne Location `{ data }` oder ein nacktes Array. Alle Varianten
 * werden akzeptiert; eine andere Form liefert die leere Liste.
 */
function unwrapCommandList(body: unknown): CommandV2Info[] {
  if (Array.isArray(body)) return body;
  if (isRecord(body) && Array.isArray(body.data)) return body.data as CommandV2Info[];
  return [];
}

/**
 * CommandV2Info-Liste in die schmale Webview-Ansicht (Name + Beschreibung).
 * Duplikate mit gleichem Namen werden zusammengeführt; leere (nur
 * Leerzeichen) Beschreibungen werden weggelassen.
 */
export function toCommandItems(commands: CommandV2Info[]): CommandItem[] {
  const seen = new Set<string>();
  const out: CommandItem[] = [];
  for (const c of commands) {
    if (!isRecord(c)) continue;
    const name = c.name;
    if (typeof name !== "string" || name.length === 0) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    const item: CommandItem = { name };
    const description = typeof c.description === "string" ? c.description.trim() : "";
    if (description.length > 0) item.description = description;
    out.push(item);
  }
  return out;
}

/**
 * Löst eine Request-Liste aus dem Antwort-Body auf (per-Session-List-
 * Endpoints `/api/session/{id}/question` bzw. `/permission`). Der Body
 * ist je nach Server-Version ein nacktes Array, eine Envelope `{ data }`
 * oder eine Location-Envelope `{ location, data }`; alle Varianten werden
 * akzeptiert, jede andere Form liefert die leere Liste.
 */
function unwrapRequestList(body: unknown): unknown[] {
  const payload = payloadOf<unknown>(body);
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload) && Array.isArray(payload.data)) return payload.data;
  return [];
}

/**
 * Frage-Requests in Webview-Karten. Die sessionID der Karte ist immer die
 * abgefragte Session (das Routing der Antwort erfolgt über den
 * Session-Endpunkt), nicht die ID im Payload. Eintrag ohne ID werden
 * übersprungen; leere Fragen-Listen bekommen über toQuestionInfos eine
 * beantwortbare Platzhalter-Frage.
 */
export function toQuestionCards(
  sessionID: string,
  body: unknown,
  locale: Locale = "de"
): QuestionCard[] {
  const out: QuestionCard[] = [];
  for (const req of unwrapRequestList(body)) {
    if (!isRecord(req)) continue;
    const id = typeof req.id === "string" ? req.id : "";
    if (id.length === 0) continue;
    out.push({ id, sessionID, questions: toQuestionInfos(req.questions, locale) });
  }
  return out;
}

/**
 * Frage-Forms (Server 2.3.2) in Webview-Karten: nur Forms mit
 * `metadata.kind === "question"` werden Karten; die Form-ID ist die
 * Request-ID des Reply-Endpunkts.
 */
export function toFormCards(
  sessionID: string,
  body: unknown,
  locale: Locale = "de"
): QuestionCard[] {
  const out: QuestionCard[] = [];
  for (const item of unwrapRequestList(body)) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id : "";
    if (id.length === 0) continue;
    const metadata = isRecord(item.metadata) ? item.metadata : null;
    if (metadata === null || metadata.kind !== "question") continue;
    out.push({ id, sessionID, questions: toFormFieldInfos(item.fields, locale) });
  }
  return out;
}

/** Permission-Requests in Webview-Karten (siehe toQuestionCards). */
export function toPermissionCards(sessionID: string, body: unknown): PermissionCard[] {
  const out: PermissionCard[] = [];
  for (const req of unwrapRequestList(body)) {
    if (!isRecord(req)) continue;
    const id = typeof req.id === "string" ? req.id : "";
    if (id.length === 0) continue;
    const card: PermissionCard = {
      id,
      sessionID,
      action: typeof req.action === "string" ? req.action : "",
      resources: Array.isArray(req.resources)
        ? req.resources.filter((r): r is string => typeof r === "string")
        : []
    };
    if (isRecord(req.metadata)) card.metadata = { ...req.metadata };
    out.push(card);
  }
  return out;
}

/**
 * Löst eine Nachrichtenseite aus dem Antwort-Body auf. Je nach Server-Version
 * ist der Body der direkte Payload `{ data, cursor }` (SDK-Shape, Server
 * 2.3.0), eine Location-Envelope `{ location, data }` oder ein nacktes
 * Array (ältere Server). Alle Varianten werden akzeptiert; `next` ist
 * `cursor.next`, wenn vorhanden.
 */
function unwrapMessagePage(body: unknown): {
  messages: SessionMessage[];
  next: string | undefined;
} {
  const payload = payloadOf<unknown>(body);
  const list = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.data)
      ? (payload.data as SessionMessage[])
      : [];
  let next: string | undefined;
  if (isRecord(payload) && isRecord(payload.cursor) && typeof payload.cursor.next === "string") {
    next = payload.cursor.next;
  }
  return { messages: list, next };
}

/**
 * Strukturell kompatible Form des SDK-Aufruf-Ergebnisses
 * (hey-api `RequestResult` im "fields"-Stil), damit die Klassifikation
 * hier unabhängig von den generischen SDK-Typen bleibt.
 */
interface SdkOkResult<T> {
  data?: T;
  error?: unknown;
  response?: { status: number; statusText?: string } | null;
  request?: unknown;
}

/** Bricht einen SDK-Aufruf nach `timeoutMs` ab (Zeitüberschreitung). */
async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

export class SessionService {
  constructor(
    private readonly api: SessionApi,
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
    private readonly password?: string,
    private readonly locale: Locale = "de"
  ) {}

  /**
   * Assertet, dass das SDK-Ergebnis eine 2xx-Payload enthält,
   * und wirft sonst einen klassifizierten ChatServerError.
   */
  private assertOk<T>(res: SdkOkResult<T>): asserts res is SdkOkResult<T> & {
    data: T;
    error: undefined;
  } {
    if (res.error !== undefined || res.data === undefined) {
      throw classifyError(res, this.baseUrl, this.locale);
    }
  }

  /** Wie assertOk, aber für 204-Aufrufe ohne Payload. */
  private ensureNoError(res: SdkOkResult<unknown>): void {
    if (res.error !== undefined) {
      throw classifyError(res, this.baseUrl, this.locale);
    }
  }

  /**
   * Führt einen SDK-Aufruf mit Timeout aus und klassifiziert
   * Transportfehler (Netzwerk, Abbruch) als ChatServerError.
   */
  private async call<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    try {
      return await withTimeout(run, this.timeoutMs);
    } catch (err) {
      const e = classifyError(err, this.baseUrl, this.locale);
      // Ursprünglichen Fehler als cause erhalten – damit die Diagnose-Logs
      // die eigentliche Transport-Ursache (errno, Fetch-Fehler) zeigen.
      e.cause = err;
      throw e;
    }
  }

  /**
   * Lichthupe: prüft nur Erreichbarkeit und Auth (keine Session-Daten).
   * Wirft ChatServerError mit code "auth" bzw. "unreachable" bei Problemen.
   */
  async ping(): Promise<void> {
    const res = await this.call((signal) =>
      this.api.session.list({ order: "desc", limit: 1 }, { signal })
    );
    this.assertOk(res);
  }

  /**
   * Sessions neueste zuerst; optional mit Suchbegriff und Projektordner
   * (beides Server-seitig). `directory` filtert exakt auf
   * `location.directory` – Unter- und Elternordner zählen nicht
   * (live verifiziert, Server 2.3.2).
   */
  async listSessions(search?: string, directory?: string): Promise<SessionV2Info[]> {
    const params: { order: "desc"; limit: number; search?: string; directory?: string } = {
      order: "desc",
      limit: 200
    };
    if (search && search.length > 0) params.search = search;
    if (directory && directory.length > 0) params.directory = directory;
    const res = await this.call((signal) => this.api.session.list(params, { signal }));
    this.assertOk(res);
    const list = res.data.data;
    return Array.isArray(list) ? list : [];
  }

  /**
   * Session anlegen. Direkter POST statt `api.session.create`: das SDK
   * (hey-api `buildClientParams`) löscht einen leeren Body `{}` (kein
   * Modell, keine Location, kein Agent) komplett, der Server antwortet
   * dann mit 400 `InvalidRequestError "Expected object"`. Der direkte
   * POST schickt immer ein JSON-Objekt (live verifiziert, Server 2.3.2:
   * `{}` → 200, leerer Body → 400).
   */
  async createSession(
    model?: SdkModelRef,
    location?: LocationRef,
    agent?: string
  ): Promise<SessionV2Info> {
    const body: { model?: SdkModelRef; location?: LocationRef; agent?: string } = {};
    if (model) body.model = model;
    if (location) body.location = location;
    if (agent) body.agent = agent;
    const res = await this.call((signal) => this.postJson("/api/session", body, signal));
    this.assertOk(res);
    const parsed = res.data as { data?: SessionV2Info } | null;
    if (!parsed || typeof parsed !== "object" || !parsed.data) {
      throw new ChatServerError("unknown", t(this.locale, "errUnknownServer"));
    }
    return parsed.data;
  }

  /**
   * Berechtigungs-Regeln einer Session setzen (`PATCH /api/session/{id}`
   * `{ permissions }`, Server 2.4.x; überschreiben die Standardregeln).
   */
  async setSessionPermissions(sessionID: string, rules: PermissionRule[]): Promise<void> {
    const path = `/api/session/${encodeURIComponent(sessionID)}`;
    const res = await this.call((signal) =>
      this.request("PATCH", path, { permissions: rules }, signal)
    );
    this.ensureNoError(res);
  }

  async getSession(sessionID: string): Promise<SessionV2Info> {
    const res = await this.call((signal) => this.api.session.get({ sessionID }, { signal }));
    this.assertOk(res);
    return res.data.data;
  }

  /**
   * Projektionierte Nachrichten der Session in chronologischer Reihenfolge
   * (älteste zuerst). Der Server liefert max. 200 pro Seite; die Seiten
   * werden über `cursor.next` nachgezogen, bis eine Seite leer ist – auch
   * auf der letzten Seite liefert der Server noch einen Cursor, daher ist
   * die leere Seite das Endkriterium.
   */
  async getMessages(sessionID: string): Promise<SessionMessage[]> {
    const all: SessionMessage[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MESSAGE_MAX_PAGES; page++) {
      const params: { sessionID: string; limit: number; order?: "asc"; cursor?: string } = {
        sessionID,
        limit: MESSAGE_PAGE_SIZE
      };
      if (cursor) {
        // Cursor und order dürfen laut Server-API nicht kombiniert werden.
        params.cursor = cursor;
      } else {
        // Chronologisch aufsteigend – ohne order liefert der Server desc
        // (neueste zuerst), was die Chat-Ansicht falsch rendert.
        params.order = "asc";
      }
      const res = await this.call((signal) => this.api.session.messages(params, { signal }));
      this.assertOk(res);
      const current = unwrapMessagePage(res.data);
      all.push(...current.messages);
      if (current.messages.length === 0) break;
      cursor = current.next;
      if (!cursor) break;
    }
    return all;
  }

  /** IDs der gerade aktiven (nicht idle) Sessions. */
  async activeSessions(): Promise<Set<string>> {
    const res = await this.call((signal) => this.api.session.active({ signal }));
    this.assertOk(res);
    const raw = res.data.data;
    return new Set(isRecord(raw) ? Object.keys(raw) : []);
  }

  /**
   * Sendet einen Prompt; das Ergebnis ist die admitted Eingabe
   * (Streaming läuft via SSE).
   *
   * Wire-Shape (Server 2.3.0): der PromptInput geht flach als Body
   * (`{ text, files }`). Das SDK 1.19.6 verschachtelt ihn unter `prompt`,
   * worauf der Server mit `InvalidRequestError "Missing key at ["text"]"`
   * antwortet – daher direkter POST statt `api.session.prompt`.
   */
  async sendPrompt(sessionID: string, input: PromptInput): Promise<AdmittedPrompt> {
    const res = await this.call((signal) =>
      this.postJson(`/api/session/${encodeURIComponent(sessionID)}/prompt`, input, signal)
    );
    this.assertOk(res);
    const admitted = (res.data as { data?: AdmittedPrompt }).data;
    if (!admitted) {
      throw new ChatServerError("unknown", t(this.locale, "errNoAdmittedPrompt"));
    }
    return admitted;
  }

  /**
   * Direkter JSON-POST für Endpunkte, deren Wire-Shape vom SDK abweicht.
   * Liefert das Ergebnis-Format der SDK-Aufrufe, damit `assertOk` und
   * `classifyError` unverändert weiterpassen; Transportfehler werden
   * weitergeworfen und von `call` klassifiziert.
   */
  private postJson(
    path: string,
    body: unknown,
    signal: AbortSignal
  ): Promise<SdkOkResult<unknown>> {
    return this.request("POST", path, body, signal);
  }

  /**
   * Direkter JSON-GET für Endpunkte, die das SDK 1.19.6 nicht kennt.
   * Wie postJson: Ergebnis-Format der SDK-Aufrufe, damit assertOk und
   * classifyError unverändert weiterpassen.
   */
  private getJson(path: string, signal: AbortSignal): Promise<SdkOkResult<unknown>> {
    return this.request("GET", path, undefined, signal);
  }

  /**
   * Gemeinsamer Roh-Request für postJson/getJson und die MCP-Aufrufe.
   * `body === undefined` sendet keinen Body (z. B. GET, MCP-connect).
   */
  private async request(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body: unknown,
    signal: AbortSignal
  ): Promise<SdkOkResult<unknown>> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.password) headers.Authorization = buildAuthHeader(this.password);
    const response = await fetch(this.baseUrl.replace(/\/+$/, "") + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal
    });
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = text;
    }
    const status = { status: response.status, statusText: response.statusText };
    if (!response.ok) {
      return { error: parsed, response: status };
    }
    return { data: parsed, response: status };
  }

  /** Unterbricht die aktive Ausführung (idle = No-op). */
  async interrupt(sessionID: string): Promise<void> {
    const res = await this.call((signal) => this.api.session.interrupt({ sessionID }, { signal }));
    this.ensureNoError(res);
  }

  /**
   * Kompaktiert den Session-Verlauf (serverseitige Zusammenfassung).
   *
   * Wire-Shape (Server 2.3.0+): Die Route verlangt einen (leeren)
   * JSON-Body `{}`; ohne Body antwortet sie `InvalidRequestError
   * "Expected object"`. Das SDK 1.19.6 sendet bei `compact` keinen Body
   * (der `Options`-Typ schließt `body` aus) – daher direkter POST wie
   * bei `sendPrompt`. Antwort: 200 mit Envelope um die admitted
   * Compaction-Nachricht.
   *
   * Der Server revidiert die Historie anschließend asynchron (Events);
   * die Extension lädt sie nach dem Aufruf neu.
   */
  async compact(sessionID: string): Promise<void> {
    const res = await this.call((signal) =>
      this.postJson(`/api/session/${encodeURIComponent(sessionID)}/compact`, {}, signal)
    );
    this.ensureNoError(res);
  }

  /** Schaltet das Modell für folgende Turns (null = Server-Standard). */
  async switchModel(sessionID: string, model: SdkModelRef | null): Promise<void> {
    const params: { sessionID: string; model?: SdkModelRef } = { sessionID };
    if (model) params.model = model;
    const res = await this.call((signal) => this.api.session.switchModel(params, { signal }));
    this.ensureNoError(res);
  }

  /**
   * Schaltet den Agenten (= Mode) für folgende Turns der Session (204).
   * Der Server bestätigt asynchron per Event `session.next.agent.switched`.
   */
  async switchAgent(sessionID: string, agent: string): Promise<void> {
    const res = await this.call((signal) =>
      this.api.session.switchAgent({ sessionID, agent }, { signal })
    );
    this.ensureNoError(res);
  }

  /** Antwortet auf eine ausstehende Permission-Anfrage (204). */
  async replyPermission(
    sessionID: string,
    requestID: string,
    reply: PermissionReply,
    message?: string
  ): Promise<void> {
    // Server 2.4.x erwartet `{ decision }` (live verifiziert: `{ reply }` →
    // 400 „Missing key at ["decision"]“), 2.3.x noch `{ reply }` wie das SDK
    // 1.19.6. Erst die neue Form, bei einem Body-Fehler die alte.
    const path =
      `/api/session/${encodeURIComponent(sessionID)}/permission/` +
      `${encodeURIComponent(requestID)}/reply`;
    const body = (key: "decision" | "reply"): Record<string, string> => ({
      [key]: reply,
      ...(message ? { message } : {})
    });
    const res = await this.call((signal) => this.request("POST", path, body("decision"), signal));
    const error = (res as { error?: unknown }).error;
    if (error !== undefined && /\b(decision|reply)\b/.test(JSON.stringify(error))) {
      const old = await this.call((signal) => this.request("POST", path, body("reply"), signal));
      this.ensureNoError(old);
      return;
    }
    this.ensureNoError(res);
  }

  /** Beantwortet eine ausstehende Frage-Anfrage (eines Array pro Frage). */
  async answerQuestion(sessionID: string, requestID: string, answers: string[][]): Promise<void> {
    const res = await this.call((signal) =>
      this.api.session.question.reply(
        { sessionID, requestID, questionV2Reply: { answers } },
        { signal }
      )
    );
    this.ensureNoError(res);
  }

  /**
   * Beantwortet eine ausstehende Frage-Form (Server 2.3.2, 204).
   * Die Antwort ist die Feld-Map: Multi-Select-Felder erhalten ein
   * String-Array, alle anderen Felder einen einzelnen Wert.
   */
  async answerForm(
    sessionID: string,
    formID: string,
    answer: Record<string, string | string[]>
  ): Promise<void> {
    const res = await this.call((signal) =>
      this.postJson(
        `/api/session/${encodeURIComponent(sessionID)}/form/${encodeURIComponent(formID)}/reply`,
        { answer },
        signal
      )
    );
    this.ensureNoError(res);
  }

  /**
   * Ausstehende Fragen der Session als Karten (leere Liste, wenn keine).
   * Wichtig beim (Neu-)Verbinden: Frage-Events (`question.v2.asked` bzw.
   * `form.created`) werden nach einem Reconnect nicht erneut gesendet,
   * daher ist dieser Abruf der einzige Weg, verpasste Fragen zu sehen.
   * Server 2.3.2 stellt Fragen über den Form-Endpunkt (die
   * Question-Endpoints antworten dort mit 404); wenn der Form-Endpunkt
   * nicht verfügbar ist (ältere Server), greift der Legacy-Endpunkt.
   */
  async listPendingQuestions(sessionID: string): Promise<QuestionCard[]> {
    try {
      const res = await this.call((signal) =>
        this.getJson(`/api/session/${encodeURIComponent(sessionID)}/form`, signal)
      );
      this.assertOk(res);
      return toFormCards(sessionID, res.data, this.locale);
    } catch {
      // Form-Endpunkt nicht verfügbar (ältere Server-Version) → Legacy.
    }
    const res = await this.call((signal) =>
      this.api.session.question.list({ sessionID }, { signal })
    );
    this.assertOk(res);
    return toQuestionCards(sessionID, res.data, this.locale);
  }

  /** Ausstehende Permission-Anfragen der Session (leere Liste, wenn keine). */
  async listPendingPermissions(sessionID: string): Promise<PermissionCard[]> {
    const res = await this.call((signal) =>
      this.api.session.permission.list({ sessionID }, { signal })
    );
    this.assertOk(res);
    return toPermissionCards(sessionID, res.data);
  }

  /** Verfügbare Modelle des Servers (Envelope wird hier aufgelöst). */
  async listModels(location?: { directory?: string; workspace?: string }): Promise<ModelChoice[]> {
    const res = await this.call((signal) =>
      this.api.model.list(location ? { location } : undefined, { signal })
    );
    this.assertOk(res);
    return toModelChoices(payloadOf<ModelV2Info[]>(res.data));
  }

  /**
   * Verfügbare Agenten (= Modi) des Servers (Envelope wird hier aufgelöst).
   * Mit Location werden zusätzlich projekt- und agentenspezifische
   * Agenten geladen, ohne Location nur die globalen.
   */
  async listAgents(location?: { directory?: string; workspace?: string }): Promise<AgentChoice[]> {
    const res = await this.call((signal) =>
      this.api.agent.list(location ? { location } : undefined, { signal })
    );
    this.assertOk(res);
    return toAgentChoices(payloadOf<AgentV2Info[]>(res.data));
  }

  /**
   * Verfügbare Slash-Befehle des Servers (Envelope wird hier aufgelöst).
   * Mit Location werden zusätzlich projekt- und agentenspezifische
   * Befehle geladen, ohne Location nur die globalen.
   */
  async listCommands(location?: {
    directory?: string;
    workspace?: string;
  }): Promise<CommandItem[]> {
    const res = await this.call((signal) =>
      this.api.command.list(location ? { location } : undefined, { signal })
    );
    this.assertOk(res);
    return toCommandItems(unwrapCommandList(res.data));
  }

  /**
   * Führt einen Slash-Befehl in der Session aus (Server 2.3.0).
   * Wire-Shape: flacher Body `{ name, text }` direkt auf
   * `/api/session/{id}/command`. Das SDK 1.19.6 sendet stattdessen den
   * Body-Key `command`, worauf der Server mit 400 antwortet – daher
   * direkter POST statt `api.session.command`. Der Befehl startet einen
   * neuen Turn; das Streaming läuft wie üblich via SSE.
   */
  async runCommand(sessionID: string, name: string, text?: string): Promise<void> {
    const body: { name: string; text: string } = { name, text: text ?? "" };
    const res = await this.call((signal) =>
      this.postJson(`/api/session/${encodeURIComponent(sessionID)}/command`, body, signal)
    );
    this.assertOk(res);
  }

  /**
   * Skills des Servers (`GET /api/skill`, Server 2.3.x; das SDK 1.19.6
   * beschreibt eine veraltete Form). Mit Location kommen die
   * Projekt-Skills (.opencode/skills, .claude/skills, .agents/skills)
   * hinzu; das Location-Verzeichnis dient zugleich der Herkunfts-Einordnung.
   */
  async listSkills(location?: { directory: string }): Promise<SkillItem[]> {
    const res = await this.call((signal) =>
      this.getJson("/api/skill" + locationQuery(location), signal)
    );
    this.assertOk(res);
    return toSkillItems(payloadOf<unknown>(res.data), location?.directory);
  }

  /**
   * Alle sichtbaren Agenten (`GET /api/agent`, inkl. Subagenten) für den
   * Agenten-Tab. Projekt-Agenten liest der Server aus `.opencode/agents/`
   * bzw. `.opencode/agent/`, globale aus `~/.config/opencode/agents/`
   * (live verifiziert, Server 2.3.2) – und lazy wie Skills.
   */
  async listAgentViews(location?: { directory: string }): Promise<AgentView[]> {
    const res = await this.call((signal) =>
      this.getJson("/api/agent" + locationQuery(location), signal)
    );
    this.assertOk(res);
    return toAgentViews(payloadOf<unknown>(res.data));
  }

  /** Status aller MCP-Server (`GET /api/mcp`, Server 2.3.x). */
  async listMcp(location?: { directory: string }): Promise<McpServerItem[]> {
    const res = await this.call((signal) =>
      this.getJson("/api/mcp" + locationQuery(location), signal)
    );
    this.assertOk(res);
    return toMcpItems(payloadOf<unknown>(res.data));
  }

  /**
   * MCP-Server zur Laufzeit verbinden/trennen
   * (`POST /api/experimental/mcp/{name}/connect|disconnect` → 204).
   * Nicht persistent – dauerhaft (de)aktivieren geht über opencode.json.
   */
  /**
   * Session auf dem Server umbenennen (`PATCH /api/session/{id}` `{ title }`
   * → 204, Event `session.renamed`; live verifiziert, Server 2.3.2 – im
   * SDK 1.19.6 fehlend).
   */
  async renameSession(sessionID: string, title: string): Promise<void> {
    const path = `/api/session/${encodeURIComponent(sessionID)}`;
    const res = await this.call((signal) => this.request("PATCH", path, { title }, signal));
    this.ensureNoError(res);
  }

  /**
   * Session endgültig löschen (`DELETE /api/session/{id}` → 204, Event
   * `session.deleted`; Kind-Sessions werden mitgelöscht – live verifiziert).
   */
  async deleteSession(sessionID: string): Promise<void> {
    const path = `/api/session/${encodeURIComponent(sessionID)}`;
    const res = await this.call((signal) => this.request("DELETE", path, undefined, signal));
    this.ensureNoError(res);
  }

  /**
   * Zurückspulen vormerken (`POST /api/session/{id}/revert/stage`
   * `{ messageID, files: true }`, live verifiziert): stellt die Dateien
   * sofort auf den Stand vor `messageID` her; Nachrichten bleiben bis zum
   * commit erhalten. 409 `SessionBusyError`, solange die Session läuft.
   */
  async revertStageRaw(sessionID: string, messageID: string): Promise<unknown> {
    const path = `/api/session/${encodeURIComponent(sessionID)}/revert/stage`;
    const res = await this.call((signal) =>
      this.request("POST", path, { messageID, files: true }, signal)
    );
    this.ensureNoError(res);
    // Flacher Body `{ data: Session.Revert }` (keine Location-Envelope, live
    // verifiziert) – roh inkl. Patches; toRevertView liefert die Anzeigeform.
    const body = payloadOf<unknown>(res.data);
    const raw = isRecord(body) && isRecord(body.data) ? body.data : body;
    return toRevertView(raw) ? raw : undefined;
  }

  /** Vorgemerktes Zurückspulen zurücknehmen (`DELETE …/revert`): Dateien wie vorher. */
  async revertClear(sessionID: string): Promise<void> {
    const path = `/api/session/${encodeURIComponent(sessionID)}/revert`;
    const res = await this.call((signal) => this.request("DELETE", path, undefined, signal));
    this.ensureNoError(res);
  }

  /** Zurückspulen bestätigen (`POST …/revert/commit`): Nachrichten ab dem Punkt weg. */
  async revertCommit(sessionID: string): Promise<void> {
    const path = `/api/session/${encodeURIComponent(sessionID)}/revert/commit`;
    const res = await this.call((signal) => this.request("POST", path, undefined, signal));
    this.ensureNoError(res);
  }

  /** Aktueller Roh-Revert-Zustand der Session (aus `GET /api/session/{id}`). */
  async getRevertRaw(sessionID: string): Promise<unknown> {
    const info = (await this.getSession(sessionID)) as unknown as { revert?: unknown };
    return toRevertView(info?.revert) ? info.revert : undefined;
  }

  /**
   * ID der ersten Nachricht der Session (`GET …/message?limit=1&order=asc`);
   * undefined = leere Session.
   */
  async firstMessageID(sessionID: string): Promise<string | undefined> {
    const res = await this.call((signal) =>
      this.api.session.messages({ sessionID, limit: 1, order: "asc" }, { signal })
    );
    this.assertOk(res);
    return unwrapMessagePage(res.data).messages[0]?.id;
  }

  /**
   * Dateiänderungen der Session (`GET /api/session/{id}/diff?from=<msg_…>`,
   * live verifiziert 2.4.3): `from` = erste Nachricht → alle Änderungen des
   * Chats; ohne `from` nur die letzte Runde. Ohne `context` enthält jeder
   * Patch die **ganze Datei** als Kontext (→ vorher/nachher rekonstruierbar,
   * src/chat/patch.ts). Flacher Body `{ data: FileDiff.Info[] }`.
   */
  async sessionDiff(sessionID: string, fromMessageID?: string): Promise<SessionFileDiff[]> {
    const query = fromMessageID ? `?from=${encodeURIComponent(fromMessageID)}` : "";
    const res = await this.call((signal) =>
      this.getJson(`/api/session/${encodeURIComponent(sessionID)}/diff${query}`, signal)
    );
    this.assertOk(res);
    const body = payloadOf<unknown>(res.data);
    const list = isRecord(body) && Array.isArray(body.data) ? body.data : body;
    return Array.isArray(list) ? list.flatMap(toSessionFileDiff) : [];
  }

  /**
   * Laufende Subagent-Jobs der Session (`GET /api/experimental/job?sessionID&kind=subagent`,
   * live verifiziert 2.4.3): die Liste enthält **nur laufende** Jobs –
   * abgeschlossene verschwinden. Job-ID = Kind-Session-ID.
   */
  /**
   * Laufende Hintergrund-Aufgaben einer Session samt Unter-Sessions
   * (`descendants=true`): Subagenten und Shell-Jobs (nur laufende – der
   * Server listet abgeschlossene nicht).
   */
  async listJobs(sessionID: string): Promise<JobView[]> {
    const path =
      `/api/experimental/job?sessionID=${encodeURIComponent(sessionID)}` + `&descendants=true`;
    const res = await this.call((signal) => this.getJson(path, signal));
    this.assertOk(res);
    const body = payloadOf<unknown>(res.data);
    const list = isRecord(body) && Array.isArray(body.data) ? body.data : body;
    if (!Array.isArray(list)) return [];
    return list.flatMap((j) => {
      const job = toJobView(j);
      return job ? [job] : [];
    });
  }

  async runningSubagents(sessionID: string): Promise<string[]> {
    const path =
      `/api/experimental/job?sessionID=${encodeURIComponent(sessionID)}&kind=subagent` +
      `&status=running`;
    const res = await this.call((signal) => this.getJson(path, signal));
    this.assertOk(res);
    const body = payloadOf<unknown>(res.data);
    const list = isRecord(body) && Array.isArray(body.data) ? body.data : body;
    if (!Array.isArray(list)) return [];
    return list.flatMap((j) =>
      isRecord(j) && j.status === "running" && typeof j.childSessionID === "string"
        ? [j.childSessionID]
        : []
    );
  }

  /**
   * Bricht einen Job ab (`POST /api/experimental/job/{id}/cancel` → 204,
   * live verifiziert: Event `experimental.job.updated` mit `cancelled`,
   * danach ein Subagent-Ergebnis mit `state: "cancelled"`).
   */
  async cancelJob(jobID: string): Promise<void> {
    const path = `/api/experimental/job/${encodeURIComponent(jobID)}/cancel`;
    const res = await this.call((signal) => this.request("POST", path, undefined, signal));
    this.ensureNoError(res);
  }

  /** Ergebnis einer beendeten Session (`Session.Info.outcome`); undefined = läuft/unbekannt. */
  async sessionOutcome(
    sessionID: string
  ): Promise<"succeeded" | "failed" | "interrupted" | undefined> {
    const info = (await this.getSession(sessionID)) as unknown as { outcome?: unknown };
    const o = info?.outcome;
    return o === "succeeded" || o === "failed" || o === "interrupted" ? o : undefined;
  }

  async setMcpConnected(
    name: string,
    connected: boolean,
    location?: { directory: string }
  ): Promise<void> {
    const action = connected ? "connect" : "disconnect";
    const path =
      `/api/experimental/mcp/${encodeURIComponent(name)}/${action}` + locationQuery(location);
    const res = await this.call((signal) => this.request("POST", path, undefined, signal));
    this.ensureNoError(res);
  }
}

/** Eine Dateiänderung der Session (`FileDiff.Info`) inkl. Patch. */
export interface SessionFileDiff {
  file: string;
  status: "added" | "deleted" | "modified";
  additions: number;
  deletions: number;
  patch: string;
}

function toSessionFileDiff(raw: unknown): SessionFileDiff[] {
  if (!isRecord(raw) || typeof raw.file !== "string" || raw.file === "") return [];
  const status =
    raw.status === "added" || raw.status === "deleted" ? raw.status : ("modified" as const);
  return [
    {
      file: raw.file,
      status,
      additions: typeof raw.additions === "number" ? raw.additions : 0,
      deletions: typeof raw.deletions === "number" ? raw.deletions : 0,
      patch: typeof raw.patch === "string" ? raw.patch : ""
    }
  ];
}

/** `Session.Revert` (Server) → RevertView; ohne messageID undefined. */
export function toRevertView(raw: unknown): RevertView | undefined {
  if (!isRecord(raw) || typeof raw.messageID !== "string" || raw.messageID.length === 0) {
    return undefined;
  }
  const files: RevertFile[] = [];
  for (const f of Array.isArray(raw.files) ? raw.files : []) {
    if (!isRecord(f) || typeof f.file !== "string") continue;
    const status = f.status === "added" || f.status === "deleted" ? f.status : "modified";
    files.push({
      file: f.file,
      status,
      additions: typeof f.additions === "number" ? f.additions : 0,
      deletions: typeof f.deletions === "number" ? f.deletions : 0
    });
  }
  return { messageID: raw.messageID, files };
}

/** Patch einer Datei aus dem Revert-Rohzustand (für die Diff-Anzeige). */
export function revertPatchOf(raw: unknown, file: string): string | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.files)) return undefined;
  for (const f of raw.files) {
    if (isRecord(f) && f.file === file && typeof f.patch === "string") return f.patch;
  }
  return undefined;
}

/** Rohliste von `/api/agent` → AgentView[] (versteckte Agenten entfallen). */
export function toAgentViews(raw: unknown): AgentView[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentView[] = [];
  for (const a of raw) {
    if (!isRecord(a) || typeof a.id !== "string" || a.id.length === 0 || a.hidden === true)
      continue;
    const mode = a.mode === "primary" || a.mode === "subagent" || a.mode === "all" ? a.mode : "all";
    const view: AgentView = {
      id: a.id,
      name: typeof a.name === "string" && a.name.length > 0 ? a.name : a.id,
      mode
    };
    const description = typeof a.description === "string" ? a.description.trim() : "";
    if (description.length > 0) view.description = description;
    out.push(view);
  }
  return out;
}

/** Status eines MCP-Servers laut `GET /api/mcp`. */
export interface McpServerItem {
  name: string;
  status: "connected" | "pending" | "disabled" | "failed" | "needs_auth" | "unknown";
  error?: string;
}

/** Query-String `?location[directory]=…` (leer ohne Location). */
export function locationQuery(location?: { directory: string }): string {
  if (!location) return "";
  return `?${encodeURIComponent("location[directory]")}=${encodeURIComponent(location.directory)}`;
}

/**
 * Rohliste von `/api/skill` → SkillItem[] (defensiv; doppelte IDs einmal,
 * nach Name sortiert). Herkunft: `skill://…` = builtin, Pfad unter dem
 * Workspace = project, sonst user.
 */
export function toSkillItems(raw: unknown, workspaceDir?: string): SkillItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SkillItem[] = [];
  for (const s of raw) {
    if (!isRecord(s) || typeof s.id !== "string" || s.id.length === 0) continue;
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    const path = typeof s.path === "string" ? s.path : "";
    const scope: SkillItem["scope"] = path.startsWith("skill://")
      ? "builtin"
      : workspaceDir !== undefined && isPathInside(path, workspaceDir)
        ? "project"
        : "user";
    const item: SkillItem = {
      id: s.id,
      name: typeof s.name === "string" && s.name.length > 0 ? s.name : s.id,
      scope
    };
    const description = typeof s.description === "string" ? s.description.trim() : "";
    if (description.length > 0) item.description = description;
    if (path.length > 0) item.path = path;
    out.push(item);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const MCP_STATES: ReadonlySet<string> = new Set([
  "connected",
  "pending",
  "disabled",
  "failed",
  "needs_auth"
]);

/** Rohliste von `/api/mcp` → McpServerItem[] (defensiv, nach Name sortiert). */
export function toMcpItems(raw: unknown): McpServerItem[] {
  if (!Array.isArray(raw)) return [];
  const out: McpServerItem[] = [];
  for (const m of raw) {
    if (!isRecord(m) || typeof m.name !== "string" || m.name.length === 0) continue;
    const st = isRecord(m.status) ? m.status : {};
    const status =
      typeof st.status === "string" && MCP_STATES.has(st.status) ? st.status : "unknown";
    const item: McpServerItem = { name: m.name, status: status as McpServerItem["status"] };
    if (typeof st.error === "string" && st.error.length > 0) item.error = st.error;
    out.push(item);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
