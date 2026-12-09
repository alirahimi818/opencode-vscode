/**
 * Session management against the OpenCode server (v2 API).
 * Thin, testable wrapper around the SDK: timeouts, error classification
 * (ChatServerError) and envelope resolution. The webview only sees
 * SessionSummary and SessionMessage views.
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
  AutomationDraft,
  AutomationView,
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
import { automationPayload, toAutomationView, toAutomationViews } from "./automations";
import type { WirePromptInput } from "./context";
import { ChatServerError, classifyError } from "../server/errors";

/** Admitted-input response of the prompt endpoint (flat `{ data }` body). */
export interface AdmittedPrompt {
  id: string;
  sessionID: string;
  type?: string;
  payload?: { text?: string; files?: unknown[] };
  delivery?: string;
  time?: { created?: number };
}

/** The SDK calls the chat needs (narrow, testable surface). */
export type SessionApi = Pick<OpencodeClient["v2"], "session" | "model" | "command" | "agent">;

/**
 * Minimal key-value store surface. VS Code's globalState/Memento satisfies
 * it; test fakes are plain objects.
 * Memento has no remove – `update(key, undefined)` removes the key.
 */
export interface KeyValueStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

/**
 * Max page size when loading history. The server validates limit ≤ 200 –
 * above that it answers 400
 * `InvalidRequestError "Expected a value less than or equal to 200 at ["limit"]"`.
 */
const MESSAGE_PAGE_SIZE = 200;

/** Safety cap against endless pagination (e.g. broken cursor). */
const MESSAGE_MAX_PAGES = 200;

const LOCAL_TITLE_PREFIX = "opencodeChat.localTitle.";

/**
 * Locally stored session titles. The server API offered no rename, so titles
 * live as pure display overrides in the extension.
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

/**
 * Empty session: no title, no cost and not a single token – i.e. never
 * answered. Happens when the first prompt fails after creation (the
 * extension creates the session before sending; e.g. the 400 for selection
 * attachments before 1.0.1). The v2 API had no delete, so the list hides
 * such sessions.
 */
export function isEmptySession(info: SessionV2Info): boolean {
  if (typeof info.title === "string" && info.title.trim().length > 0) return false;
  // A fork (server 2.4.3: `fork: { sessionID, boundary }`) starts with
  // copied history but zero usage – it is not empty.
  if (isRecord((info as { fork?: unknown }).fork)) return false;
  if (typeof info.cost === "number" && info.cost > 0) return false;
  const tk: Record<string, unknown> = isRecord(info.tokens) ? info.tokens : {};
  const cache: Record<string, unknown> = isRecord(tk.cache) ? tk.cache : {};
  const counts = [tk.input, tk.output, tk.reasoning, cache.read, cache.write];
  return counts.every((n) => typeof n !== "number" || n === 0);
}

/** SessionV2Info to the webview view; local titles and busy flag optional. */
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
 * ModelV2Info list to picker entries. Disabled and deprecated models are
 * hidden; each (providerID, id) pair yields exactly one entry. The model's
 * available variants (thinking levels) are included as `variants`;
 * duplicate models are merged (variant lists combined).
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
      // Display metadata for the model menu (context, vision, release year).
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
 * Narrow agent view (API layer, no longer part of the webview protocol
 * since 0.6.0 – the agent menu was replaced by the permission modes).
 */
export interface AgentChoice {
  id: string;
  label: string;
  description?: string;
}

/**
 * AgentV2Info list to narrow entries. Only primary agents are relevant as
 * session modes (`mode: "primary"` or `"all"`); pure subagents
 * (`"subagent"`) and hidden agents (`hidden`) are filtered out. Duplicates
 * with the same ID are merged.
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
 * Extracts the CommandV2Info list from the response body. Depending on the
 * server version the body is a location envelope `{ location, data }`, an
 * envelope without location `{ data }` or a bare array. All are accepted;
 * any other shape yields an empty list.
 */
function unwrapCommandList(body: unknown): CommandV2Info[] {
  if (Array.isArray(body)) return body;
  if (isRecord(body) && Array.isArray(body.data)) return body.data as CommandV2Info[];
  return [];
}

/**
 * CommandV2Info list to the narrow webview view (name + description).
 * Duplicates with the same name are merged; blank descriptions are dropped.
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
 * Extracts a request list from the response body (per-session list
 * endpoints `/api/session/{id}/question` and `/permission`). Depending on
 * the server version the body is a bare array, an envelope `{ data }` or a
 * location envelope `{ location, data }`; all are accepted, any other shape
 * yields an empty list.
 */
function unwrapRequestList(body: unknown): unknown[] {
  const payload = payloadOf<unknown>(body);
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload) && Array.isArray(payload.data)) return payload.data;
  return [];
}

/**
 * Question requests to webview cards. The card's sessionID is always the
 * queried session (the answer is routed via the session endpoint), not the
 * ID in the payload. Entries without an ID are skipped; empty question
 * lists get an answerable placeholder question via toQuestionInfos.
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
 * Question forms (server 2.3.2) to webview cards: only forms with
 * `metadata.kind === "question"` become cards; the form ID is the request
 * ID of the reply endpoint.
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

/** Permission requests to webview cards (see toQuestionCards). */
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
 * Extracts a message page from the response body. Depending on the server
 * version the body is the direct payload `{ data, cursor }` (SDK shape,
 * server 2.3.0), a location envelope `{ location, data }` or a bare array
 * (older servers). All are accepted; `next` is `cursor.next` if present.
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
 * Structurally compatible form of the SDK call result (hey-api
 * `RequestResult` in "fields" style), so classification here stays
 * independent of the generic SDK types.
 */
interface SdkOkResult<T> {
  data?: T;
  error?: unknown;
  response?: { status: number; statusText?: string } | null;
  request?: unknown;
}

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
   * Asserts that the SDK result contains a 2xx payload, otherwise throws a
   * classified ChatServerError.
   */
  private assertOk<T>(res: SdkOkResult<T>): asserts res is SdkOkResult<T> & {
    data: T;
    error: undefined;
  } {
    if (res.error !== undefined || res.data === undefined) {
      throw classifyError(res, this.baseUrl, this.locale);
    }
  }

  /** Like assertOk, but for 204 calls without a payload. */
  private ensureNoError(res: SdkOkResult<unknown>): void {
    if (res.error !== undefined) {
      throw classifyError(res, this.baseUrl, this.locale);
    }
  }

  /**
   * Runs an SDK call with a timeout and classifies transport errors
   * (network, abort) as ChatServerError.
   */
  private async call<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    try {
      return await withTimeout(run, this.timeoutMs);
    } catch (err) {
      const e = classifyError(err, this.baseUrl, this.locale);
      // Keep the original error as cause so the diagnostic logs show the actual
      // transport cause (errno, fetch error).
      e.cause = err;
      throw e;
    }
  }

  /**
   * Quick ping: only checks reachability and auth (no session data).
   * Throws ChatServerError with code "auth" or "unreachable" on problems.
   */
  async ping(): Promise<void> {
    const res = await this.call((signal) =>
      this.api.session.list({ order: "desc", limit: 1 }, { signal })
    );
    this.assertOk(res);
  }

  /**
   * Sessions newest first; optionally with a search term and project folder
   * (both server-side). `directory` filters exactly on `location.directory` –
   * sub- and parent folders don't count (live verified, server 2.3.2).
   */
  /**
   * Lists sessions. `archived`: true = only archived, false = without archived
   * ones. Server 2.4.3 returns BOTH when the parameter is omitted, and SDK
   * 1.19.6 silently DROPS `archived` from the query (live verified: the
   * request goes out as `?order=desc&limit=200`) – hence a direct GET that
   * always sends it.
   */
  async listSessions(
    search?: string,
    directory?: string,
    archived = false
  ): Promise<SessionV2Info[]> {
    const q = new URLSearchParams({
      order: "desc",
      limit: "200",
      archived: archived ? "true" : "false"
    });
    if (search && search.length > 0) q.set("search", search);
    if (directory && directory.length > 0) q.set("directory", directory);
    const res = await this.call((signal) => this.getJson(`/api/session?${q.toString()}`, signal));
    this.assertOk(res);
    const body = res.data as { data?: unknown } | null;
    const list = body && typeof body === "object" ? body.data : undefined;
    return Array.isArray(list) ? (list as SessionV2Info[]) : [];
  }

  /**
   * Creates a session. Direct POST instead of `api.session.create`: the SDK
   * (hey-api `buildClientParams`) drops an empty body `{}` (no model, no
   * location, no agent) entirely, and the server then answers 400
   * `InvalidRequestError "Expected object"`. The direct POST always sends a
   * JSON object (live verified, server 2.3.2: `{}` → 200, empty body → 400).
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
   * Sets a session's permission rules (`PATCH /api/session/{id}`
   * `{ permissions }`, server 2.4.x; they override the default rules).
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
   * Projected messages of the session in chronological order (oldest first).
   * The server returns max. 200 per page; further pages are fetched via
   * `cursor.next` until a page is empty – the server still returns a cursor
   * on the last page, so the empty page is the end criterion.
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
        // Per the server API, cursor and order must not be combined.
        params.cursor = cursor;
      } else {
        // Ascending chronologically – without order the server returns desc
        // (newest first), which the chat view renders wrong.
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

  /** IDs of the currently active (non-idle) sessions. */
  async activeSessions(): Promise<Set<string>> {
    const res = await this.call((signal) => this.api.session.active({ signal }));
    this.assertOk(res);
    const raw = res.data.data;
    return new Set(isRecord(raw) ? Object.keys(raw) : []);
  }

  /**
   * Sends a prompt; the result is the admitted input (streaming runs via SSE).
   *
   * Wire shape (server 2.3.0): the PromptInput is sent flat as the body
   * (`{ text, files }`). SDK 1.19.6 nests it under `prompt`, to which the
   * server answers `InvalidRequestError "Missing key at ["text"]"` – hence a
   * direct POST instead of `api.session.prompt`.
   */
  async sendPrompt(
    sessionID: string,
    input: PromptInput | WirePromptInput
  ): Promise<AdmittedPrompt> {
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
   * Direct JSON POST for endpoints whose wire shape differs from the SDK.
   * Returns the SDK call result format so `assertOk` and `classifyError` keep
   * working unchanged; transport errors are rethrown and classified by `call`.
   */
  private postJson(
    path: string,
    body: unknown,
    signal: AbortSignal
  ): Promise<SdkOkResult<unknown>> {
    return this.request("POST", path, body, signal);
  }

  /**
   * Direct JSON GET for endpoints unknown to SDK 1.19.6.
   * Like postJson: SDK call result format, so assertOk and classifyError keep
   * working unchanged.
   */
  private getJson(path: string, signal: AbortSignal): Promise<SdkOkResult<unknown>> {
    return this.request("GET", path, undefined, signal);
  }

  /**
   * Shared raw request for postJson/getJson and the MCP calls.
   * `body === undefined` sends no body (e.g. GET, MCP connect).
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

  /** Interrupts the active execution (idle = no-op). */
  async interrupt(sessionID: string): Promise<void> {
    const res = await this.call((signal) => this.api.session.interrupt({ sessionID }, { signal }));
    this.ensureNoError(res);
  }

  /**
   * Compacts the session history (server-side summary).
   *
   * Wire shape (server 2.3.0+): the route requires an (empty) JSON body `{}`;
   * without a body it answers `InvalidRequestError "Expected object"`. SDK
   * 1.19.6 sends no body for `compact` (its `Options` type excludes `body`) –
   * hence a direct POST as in `sendPrompt`. Response: 200 with an envelope
   * around the admitted compaction message.
   *
   * The server then rewrites the history asynchronously (events); the
   * extension reloads it after the call.
   */
  async compact(sessionID: string): Promise<void> {
    const res = await this.call((signal) =>
      this.postJson(`/api/session/${encodeURIComponent(sessionID)}/compact`, {}, signal)
    );
    this.ensureNoError(res);
  }

  /** Switches the model for subsequent turns (null = server default). */
  async switchModel(sessionID: string, model: SdkModelRef | null): Promise<void> {
    const params: { sessionID: string; model?: SdkModelRef } = { sessionID };
    if (model) params.model = model;
    const res = await this.call((signal) => this.api.session.switchModel(params, { signal }));
    this.ensureNoError(res);
  }

  /**
   * Switches the session's agent (= mode) for subsequent turns (204).
   * The server confirms asynchronously via the `session.next.agent.switched` event.
   */
  async switchAgent(sessionID: string, agent: string): Promise<void> {
    const res = await this.call((signal) =>
      this.api.session.switchAgent({ sessionID, agent }, { signal })
    );
    this.ensureNoError(res);
  }

  /** Answers a pending permission request (204). */
  async replyPermission(
    sessionID: string,
    requestID: string,
    reply: PermissionReply,
    message?: string
  ): Promise<void> {
    // Server 2.4.x expects `{ decision }` (live verified: `{ reply }` →
    // 400 "Missing key at ["decision"]"), 2.3.x still `{ reply }` like SDK
    // 1.19.6. Try the new form first, the old one on a body error.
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

  /** Answers a pending question request (one array per question). */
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
   * Answers a pending question form (server 2.3.2, 204).
   * The answer is the field map: multi-select fields get a string array, all
   * other fields a single value.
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
   * Pending questions of the session as cards (empty list if none).
   * Important on (re)connect: question events (`question.v2.asked` or
   * `form.created`) are not resent after a reconnect, so this fetch is the
   * only way to see missed questions. Server 2.3.2 asks questions via the
   * form endpoint (the question endpoints answer 404 there); if the form
   * endpoint is unavailable (older servers), the legacy endpoint is used.
   */
  async listPendingQuestions(sessionID: string): Promise<QuestionCard[]> {
    try {
      const res = await this.call((signal) =>
        this.getJson(`/api/session/${encodeURIComponent(sessionID)}/form`, signal)
      );
      this.assertOk(res);
      return toFormCards(sessionID, res.data, this.locale);
    } catch {
      // Form endpoint unavailable (older server version) → legacy.
    }
    const res = await this.call((signal) =>
      this.api.session.question.list({ sessionID }, { signal })
    );
    this.assertOk(res);
    return toQuestionCards(sessionID, res.data, this.locale);
  }

  /** Pending permission requests of the session (empty list if none). */
  async listPendingPermissions(sessionID: string): Promise<PermissionCard[]> {
    const res = await this.call((signal) =>
      this.api.session.permission.list({ sessionID }, { signal })
    );
    this.assertOk(res);
    return toPermissionCards(sessionID, res.data);
  }

  /** Available server models (envelope is resolved here). */
  async listModels(location?: { directory?: string; workspace?: string }): Promise<ModelChoice[]> {
    const res = await this.call((signal) =>
      this.api.model.list(location ? { location } : undefined, { signal })
    );
    this.assertOk(res);
    return toModelChoices(payloadOf<ModelV2Info[]>(res.data));
  }

  /**
   * Available server agents (= modes) (envelope is resolved here).
   * With a location, project- and agent-specific agents are loaded as well;
   * without one, only the global ones.
   */
  async listAgents(location?: { directory?: string; workspace?: string }): Promise<AgentChoice[]> {
    const res = await this.call((signal) =>
      this.api.agent.list(location ? { location } : undefined, { signal })
    );
    this.assertOk(res);
    return toAgentChoices(payloadOf<AgentV2Info[]>(res.data));
  }

  /**
   * Available server slash commands (envelope is resolved here).
   * With a location, project- and agent-specific commands are loaded as well;
   * without one, only the global ones.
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
   * Runs a slash command in the session (server 2.3.0).
   * Wire shape: flat body `{ name, text }` directly on
   * `/api/session/{id}/command`. SDK 1.19.6 sends the body key `command`
   * instead, which the server answers with 400 – hence a direct POST instead
   * of `api.session.command`. The command starts a new turn; streaming runs
   * via SSE as usual.
   */
  async runCommand(sessionID: string, name: string, text?: string): Promise<void> {
    const body: { name: string; text: string } = { name, text: text ?? "" };
    const res = await this.call((signal) =>
      this.postJson(`/api/session/${encodeURIComponent(sessionID)}/command`, body, signal)
    );
    this.assertOk(res);
  }

  /**
   * Server skills (`GET /api/skill`, server 2.3.x; SDK 1.19.6 describes an
   * outdated shape). With a location, project skills (.opencode/skills,
   * .claude/skills, .agents/skills) are added; the location directory also
   * serves to classify the origin.
   */
  async listSkills(location?: { directory: string }): Promise<SkillItem[]> {
    const res = await this.call((signal) =>
      this.getJson("/api/skill" + locationQuery(location), signal)
    );
    this.assertOk(res);
    return toSkillItems(payloadOf<unknown>(res.data), location?.directory);
  }

  /**
   * All visible agents (`GET /api/agent`, incl. subagents) for the agents
   * tab. The server reads project agents from `.opencode/agents/` or
   * `.opencode/agent/`, global ones from `~/.config/opencode/agents/` (live
   * verified, server 2.3.2) – and lazily, like skills.
   */
  async listAgentViews(location?: { directory: string }): Promise<AgentView[]> {
    const res = await this.call((signal) =>
      this.getJson("/api/agent" + locationQuery(location), signal)
    );
    this.assertOk(res);
    return toAgentViews(payloadOf<unknown>(res.data));
  }

  /** Status of all MCP servers (`GET /api/mcp`, server 2.3.x). */
  async listMcp(location?: { directory: string }): Promise<McpServerItem[]> {
    const res = await this.call((signal) =>
      this.getJson("/api/mcp" + locationQuery(location), signal)
    );
    this.assertOk(res);
    return toMcpItems(payloadOf<unknown>(res.data));
  }

  /**
   * Renames the session on the server (`PATCH /api/session/{id}` `{ title }`
   * → 204, event `session.renamed`; live verified, server 2.3.2 – missing in
   * SDK 1.19.6).
   */
  async renameSession(sessionID: string, title: string): Promise<void> {
    const path = `/api/session/${encodeURIComponent(sessionID)}`;
    const res = await this.call((signal) => this.request("PATCH", path, { title }, signal));
    this.ensureNoError(res);
  }

  /**
   * Archives or restores a session (`PATCH /api/session/{id}` `{ archived }`
   * → 204, `time.archived` set; events `session.archived` /
   * `session.unarchived` – live verified, server 2.4.3).
   */
  async setArchived(sessionID: string, archived: boolean): Promise<void> {
    const path = `/api/session/${encodeURIComponent(sessionID)}`;
    const res = await this.call((signal) => this.request("PATCH", path, { archived }, signal));
    this.ensureNoError(res);
  }

  /**
   * Forks a session into a new one (`POST /api/session/{id}/fork`, live
   * verified, server 2.4.3 – missing in SDK 1.19.6). `{}` copies the whole
   * history, `{ before: messageID }` everything before that message. The new
   * session has `fork: { sessionID, boundary }`, title "<title> (fork #n)";
   * the server emits `session.forked`, no `session.created`. An empty
   * session answers 400 `InvalidRequestError` (`kind: "empty_session"`).
   */
  async forkSession(sessionID: string, beforeMessageID?: string): Promise<SessionV2Info> {
    const path = `/api/session/${encodeURIComponent(sessionID)}/fork`;
    const body = beforeMessageID ? { before: beforeMessageID } : {};
    const res = await this.call((signal) => this.postJson(path, body, signal));
    this.assertOk(res);
    const parsed = res.data as { data?: SessionV2Info } | null;
    if (!parsed || typeof parsed !== "object" || !parsed.data || !parsed.data.id) {
      throw new ChatServerError("unknown", t(this.locale, "errUnknownServer"));
    }
    return parsed.data;
  }

  // ---- Worktrees (`/api/worktree`, live verified 2.4.3) ----

  /** Project ID of a directory (`GET /api/location` → `{ project: { id } }`). */
  async projectIDOf(location: { directory: string }): Promise<string | undefined> {
    const res = await this.call((signal) =>
      this.getJson("/api/location" + locationQuery(location), signal)
    );
    this.assertOk(res);
    const d = res.data;
    return isRecord(d) && isRecord(d.project) && typeof d.project.id === "string"
      ? d.project.id
      : undefined;
  }

  /** Saved worktrees of a project (incl. the main checkout): directories. */
  async listWorktrees(projectID: string): Promise<string[]> {
    const res = await this.call((signal) =>
      this.getJson("/api/worktree?projectID=" + encodeURIComponent(projectID), signal)
    );
    this.assertOk(res);
    const list = Array.isArray(res.data) ? res.data : [];
    return list
      .filter((w): w is { directory: string } => isRecord(w) && typeof w.directory === "string")
      .map((w) => w.directory);
  }

  /**
   * Creates a worktree (git: detached at the current commit, or `branch` =
   * an **existing** branch checked out; a new name answers 400 "invalid
   * reference"). Server places it under its data dir; returns the directory.
   */
  async createWorktree(projectID: string, name: string, branch?: string): Promise<string> {
    const body: Record<string, string> = { projectID, name };
    if (branch) body.branch = branch;
    const res = await this.call((signal) => this.postJson("/api/worktree", body, signal));
    if (res.error !== undefined) throw worktreeError(res, this.baseUrl, this.locale);
    const d = res.data;
    if (!isRecord(d) || typeof d.directory !== "string") {
      throw new ChatServerError("unknown", t(this.locale, "errUnknownServer"));
    }
    return d.directory;
  }

  /**
   * Removes a worktree. "dirty" = it has changes and needs `force` (server
   * 400 `WorktreeError` with `data.forceRequired: true`).
   */
  async removeWorktree(
    projectID: string,
    directory: string,
    force: boolean
  ): Promise<"ok" | "dirty"> {
    const res = await this.call((signal) =>
      this.request("DELETE", "/api/worktree", { projectID, directory, force }, signal)
    );
    if (res.error === undefined) return "ok";
    const e = res.error;
    if (isRecord(e) && isRecord(e.data) && e.data.forceRequired === true) return "dirty";
    throw worktreeError(res, this.baseUrl, this.locale);
  }

  // ---- Scheduled prompts (`/api/experimental/automation`, live verified 2.4.3) ----

  /** All automations of the server (its `directory` filter does not filter). */
  async listAutomations(): Promise<AutomationView[]> {
    const res = await this.call((signal) =>
      this.request("GET", "/api/experimental/automation", undefined, signal)
    );
    this.assertOk(res);
    return toAutomationViews(res.data);
  }

  /** Creates a scheduled prompt in a session (server 400 → ChatServerError with its message). */
  async createAutomation(sessionID: string, draft: AutomationDraft): Promise<AutomationView> {
    const res = await this.call((signal) =>
      this.request(
        "POST",
        "/api/experimental/automation",
        automationPayload(sessionID, draft),
        signal
      )
    );
    this.assertOk(res);
    const view = toAutomationView(isRecord(res.data) ? res.data.data : undefined);
    if (!view) throw new ChatServerError("unknown", t(this.locale, "errUnknownServer"));
    return view;
  }

  /** Pause, resume or delete an automation. */
  async automationAction(id: string, op: "pause" | "resume" | "delete"): Promise<void> {
    const path = `/api/experimental/automation/${encodeURIComponent(id)}`;
    const res = await this.call((signal) =>
      op === "delete"
        ? this.request("DELETE", path, undefined, signal)
        : this.request("POST", `${path}/${op}`, undefined, signal)
    );
    this.ensureNoError(res);
  }

  /**
   * Runs one shell command in the session's folder (`POST
   * /api/session/{id}/shell { command }` → 204, live verified 2.4.3). The
   * output arrives in the chat as a shell message (`session.shell.*`).
   * Not in SDK 1.19.6.
   */
  async runShell(sessionID: string, command: string): Promise<void> {
    const res = await this.call((signal) =>
      this.request(
        "POST",
        `/api/session/${encodeURIComponent(sessionID)}/shell`,
        { command },
        signal
      )
    );
    this.ensureNoError(res);
  }

  // ---- Git (`/api/vcs`, live verified 2.4.3) ----

  /**
   * Current and default branch of a folder. `{}` outside git, on a detached
   * HEAD (fresh worktree) and while the server is still loading the folder
   * (`vcs.branch.updated` follows then).
   */
  async gitBranch(location: {
    directory: string;
  }): Promise<{ current?: string; default?: string }> {
    const res = await this.call((signal) =>
      this.getJson("/api/vcs" + locationQuery(location), signal)
    );
    this.assertOk(res);
    const body = res.data;
    const data = isRecord(body) && isRecord(body.data) ? body.data : {};
    const b = isRecord(data.branch) ? data.branch : {};
    const out: { current?: string; default?: string } = {};
    if (typeof b.current === "string" && b.current) out.current = b.current;
    if (typeof b.default === "string" && b.default) out.default = b.default;
    return out;
  }

  /** Branch names of a folder's repository (local and remote, e.g. `origin/main`). */
  async listBranches(location: { directory: string }): Promise<string[]> {
    const res = await this.call((signal) =>
      this.getJson("/api/vcs/branch" + locationQuery(location), signal)
    );
    this.assertOk(res);
    const body = res.data;
    const list = isRecord(body) && Array.isArray(body.data) ? body.data : [];
    return list.filter((b): b is string => typeof b === "string" && b.length > 0);
  }

  // ---- Chat rules (instruction entries, live verified 2.4.3) ----

  private rulesPath(sessionID: string, key?: string): string {
    return (
      `/api/experimental/session/${encodeURIComponent(sessionID)}/instructions/entries` +
      (key === undefined ? "" : "/" + encodeURIComponent(key))
    );
  }

  /** `{ data: [{ key, value }] }` – value is any JSON. */
  async listRules(sessionID: string): Promise<unknown> {
    const res = await this.call((signal) => this.getJson(this.rulesPath(sessionID), signal));
    this.assertOk(res);
    return res.data;
  }

  /** Adds/replaces an entry (204); the model sees it from the next step. */
  async putRule(sessionID: string, key: string, value: unknown): Promise<void> {
    const path = this.rulesPath(sessionID, key);
    const res = await this.call((signal) => this.request("PUT", path, { value }, signal));
    this.ensureNoError(res);
  }

  /** Removes an entry (204, also when it does not exist). */
  async deleteRule(sessionID: string, key: string): Promise<void> {
    const path = this.rulesPath(sessionID, key);
    const res = await this.call((signal) => this.request("DELETE", path, undefined, signal));
    this.ensureNoError(res);
  }

  // ---- Providers / sign-in (`/api/integration`, live verified 2.4.3) ----

  /** All integrations (model providers) with methods and stored sign-ins. */
  async listIntegrations(location?: { directory: string }): Promise<unknown> {
    const res = await this.call((signal) =>
      this.getJson("/api/integration" + locationQuery(location), signal)
    );
    this.assertOk(res);
    return res.data;
  }

  /** Stores an API key as a credential of the provider (optional name). */
  async connectKey(
    integrationID: string,
    key: string,
    label?: string,
    location?: { directory: string }
  ): Promise<void> {
    const path =
      `/api/integration/${encodeURIComponent(integrationID)}/connect/key` + locationQuery(location);
    const body = label ? { key, label } : { key };
    const res = await this.call((signal) => this.request("POST", path, body, signal));
    this.ensureNoError(res);
  }

  /**
   * Stored credentials (`GET /api/credential`). **The body contains the
   * secret values** – callers only read id/active (providers.ts
   * `activeCredentials`) and never log it.
   */
  async listCredentials(): Promise<unknown> {
    const res = await this.call((signal) => this.getJson("/api/credential", signal));
    this.assertOk(res);
    return res.data;
  }

  /** Makes a credential the one the server uses for its provider. */
  async activateCredential(credentialID: string): Promise<void> {
    const path = `/api/credential/${encodeURIComponent(credentialID)}/activate`;
    const res = await this.call((signal) => this.request("POST", path, {}, signal));
    this.ensureNoError(res);
  }

  /**
   * Plan limits of an OpenCode account (`GET /api/experimental/usage/limits`;
   * live 2.4.3 with own provider keys: `{ data: null }`).
   */
  async getUsageLimits(location?: { directory: string }): Promise<unknown> {
    const res = await this.call((signal) =>
      this.getJson("/api/experimental/usage/limits" + locationQuery(location), signal)
    );
    this.assertOk(res);
    return res.data;
  }

  /** Starts an OAuth sign-in → `{ data: { attemptID, url, instructions, mode } }`. */
  async startOAuth(
    integrationID: string,
    methodID: string,
    location?: { directory: string }
  ): Promise<unknown> {
    const path =
      `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth` +
      locationQuery(location);
    const res = await this.call((signal) => this.postJson(path, { methodID }, signal));
    this.assertOk(res);
    return res.data;
  }

  private attemptPath(
    integrationID: string,
    attemptID: string,
    location?: { directory: string },
    suffix = ""
  ): string {
    return (
      `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth/` +
      encodeURIComponent(attemptID) +
      suffix +
      locationQuery(location)
    );
  }

  /** Status of an OAuth attempt → `{ data: { status: pending|complete|failed } }`. */
  async oauthStatus(
    integrationID: string,
    attemptID: string,
    location?: { directory: string }
  ): Promise<unknown> {
    const path = this.attemptPath(integrationID, attemptID, location);
    const res = await this.call((signal) => this.getJson(path, signal));
    this.assertOk(res);
    return res.data;
  }

  /** Finishes an OAuth attempt of mode "code" with the pasted code. */
  async completeOAuth(
    integrationID: string,
    attemptID: string,
    code: string,
    location?: { directory: string }
  ): Promise<void> {
    const path = this.attemptPath(integrationID, attemptID, location, "/complete");
    const res = await this.call((signal) => this.request("POST", path, { code }, signal));
    this.ensureNoError(res);
  }

  /** Aborts an OAuth attempt. */
  async cancelOAuth(
    integrationID: string,
    attemptID: string,
    location?: { directory: string }
  ): Promise<void> {
    const path = this.attemptPath(integrationID, attemptID, location);
    const res = await this.call((signal) => this.request("DELETE", path, undefined, signal));
    this.ensureNoError(res);
  }

  /** Removes a stored sign-in (`DELETE /api/credential/{id}`). */
  async deleteCredential(credentialID: string): Promise<void> {
    const path = `/api/credential/${encodeURIComponent(credentialID)}`;
    const res = await this.call((signal) => this.request("DELETE", path, undefined, signal));
    this.ensureNoError(res);
  }

  /**
   * Items still waiting in the session's inbox (`GET /api/session/{id}/inbox`,
   * live verified 2.4.3: `{ data: [{ id: "msg_…", type: "user", delivery,
   * payload { text, files? }, time { created } }] }`).
   */
  async listInbox(sessionID: string): Promise<unknown> {
    const path = `/api/session/${encodeURIComponent(sessionID)}/inbox`;
    const res = await this.call((signal) => this.getJson(path, signal));
    this.assertOk(res);
    return res.data;
  }

  /**
   * Takes a waiting message back (`DELETE …/inbox/{inboxID}`, 204; the server
   * emits `session.inbox.cancelled`). Changing the delivery of a waiting
   * "queue" item to "steer" is refused live (409) – not offered.
   */
  async cancelInbox(sessionID: string, inboxID: string): Promise<void> {
    const path =
      `/api/session/${encodeURIComponent(sessionID)}/inbox/` + encodeURIComponent(inboxID);
    const res = await this.call((signal) => this.request("DELETE", path, undefined, signal));
    this.ensureNoError(res);
  }

  /**
   * Moves the session's running tool calls (shell) to the background
   * (`POST /api/session/{id}/background`, live verified 2.4.3: 204; the
   * command keeps running as a job, the agent continues right away).
   */
  async backgroundTools(sessionID: string): Promise<void> {
    const path = `/api/session/${encodeURIComponent(sessionID)}/background`;
    const res = await this.call((signal) => this.request("POST", path, {}, signal));
    this.ensureNoError(res);
  }

  /**
   * Saved permissions ("always allow") of the project at `location`
   * (`GET /api/permission/saved`, project from the location; live verified
   * 2.4.3: `{ data: [{ id: "psv_…", projectID, action, resource, time }] }`).
   */
  async listSavedPermissions(location?: { directory: string }): Promise<unknown> {
    const res = await this.call((signal) =>
      this.getJson("/api/permission/saved" + locationQuery(location), signal)
    );
    this.assertOk(res);
    return res.data;
  }

  /** Removes a saved permission (`DELETE /api/permission/saved/{id}` → 204). */
  async deleteSavedPermission(id: string): Promise<void> {
    const path = `/api/permission/saved/${encodeURIComponent(id)}`;
    const res = await this.call((signal) => this.request("DELETE", path, undefined, signal));
    this.ensureNoError(res);
  }

  /**
   * Usage statistics of all projects (`GET /api/experimental/session/stats`,
   * live verified 2.4.3). `from` in Unix ms (omitted = since the first
   * message); activity grouped per day in `timezone`.
   */
  async getStats(from: number | undefined, timezone: string | undefined): Promise<unknown> {
    const q = new URLSearchParams({ tools: "detail" });
    if (from !== undefined) q.set("from", String(Math.floor(from)));
    if (timezone) q.set("timezone", timezone);
    const res = await this.call((signal) =>
      this.getJson(`/api/experimental/session/stats?${q.toString()}`, signal)
    );
    this.assertOk(res);
    return res.data;
  }

  /**
   * Complete transcript of a chat (`GET /api/experimental/session/{id}/export`
   * → `{ data: { info: Session.Info, messages: Session.Message[] } }`, live
   * verified 2.4.3). The matching import route answered 500 for a re-import
   * under a new ID, so it is not used.
   */
  async exportSession(sessionID: string): Promise<unknown> {
    const path = `/api/experimental/session/${encodeURIComponent(sessionID)}/export`;
    const res = await this.call((signal) => this.getJson(path, signal));
    this.assertOk(res);
    return res.data;
  }

  /**
   * Deletes the session permanently (`DELETE /api/session/{id}` → 204, event
   * `session.deleted`; child sessions are deleted too – live verified).
   */
  async deleteSession(sessionID: string): Promise<void> {
    const path = `/api/session/${encodeURIComponent(sessionID)}`;
    const res = await this.call((signal) => this.request("DELETE", path, undefined, signal));
    this.ensureNoError(res);
  }

  /**
   * Stages a rewind (`POST /api/session/{id}/revert/stage`
   * `{ messageID, files: true }`, live verified): immediately restores the
   * files to the state before `messageID`; messages are kept until commit.
   * 409 `SessionBusyError` while the session is running.
   */
  async revertStageRaw(sessionID: string, messageID: string): Promise<unknown> {
    const path = `/api/session/${encodeURIComponent(sessionID)}/revert/stage`;
    const res = await this.call((signal) =>
      this.request("POST", path, { messageID, files: true }, signal)
    );
    this.ensureNoError(res);
    // Flat body `{ data: Session.Revert }` (no location envelope, live
    // verified) – raw incl. patches; toRevertView produces the display form.
    const body = payloadOf<unknown>(res.data);
    const raw = isRecord(body) && isRecord(body.data) ? body.data : body;
    return toRevertView(raw) ? raw : undefined;
  }

  /** Undoes a staged rewind (`DELETE …/revert`): files as before. */
  async revertClear(sessionID: string): Promise<void> {
    const path = `/api/session/${encodeURIComponent(sessionID)}/revert`;
    const res = await this.call((signal) => this.request("DELETE", path, undefined, signal));
    this.ensureNoError(res);
  }

  /** Commits the rewind (`POST …/revert/commit`): messages from that point are removed. */
  async revertCommit(sessionID: string): Promise<void> {
    const path = `/api/session/${encodeURIComponent(sessionID)}/revert/commit`;
    const res = await this.call((signal) => this.request("POST", path, undefined, signal));
    this.ensureNoError(res);
  }

  /** Current raw revert state of the session (from `GET /api/session/{id}`). */
  async getRevertRaw(sessionID: string): Promise<unknown> {
    const info = (await this.getSession(sessionID)) as unknown as { revert?: unknown };
    return toRevertView(info?.revert) ? info.revert : undefined;
  }

  /**
   * ID of the session's first message (`GET …/message?limit=1&order=asc`);
   * undefined = empty session.
   */
  async firstMessageID(sessionID: string): Promise<string | undefined> {
    const res = await this.call((signal) =>
      this.api.session.messages({ sessionID, limit: 1, order: "asc" }, { signal })
    );
    this.assertOk(res);
    return unwrapMessagePage(res.data).messages[0]?.id;
  }

  /**
   * File changes of the session (`GET /api/session/{id}/diff?from=<msg_…>`,
   * live verified 2.4.3): `from` = first message → all changes of the chat;
   * without `from` only the last round. Without `context` each patch contains
   * the **whole file** as context (→ before/after reconstructable,
   * src/chat/patch.ts). Flat body `{ data: FileDiff.Info[] }`.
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
   * Running background jobs of a session incl. sub-sessions
   * (`GET /api/experimental/job?sessionID&descendants=true`, live verified
   * 2.4.3): subagents (job ID = child session ID) and shell jobs – only
   * running ones, the server does not list completed jobs.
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
   * Cancels a job (`POST /api/experimental/job/{id}/cancel` → 204, live
   * verified: event `experimental.job.updated` with `cancelled`, followed by
   * a subagent result with `state: "cancelled"`).
   */
  async cancelJob(jobID: string): Promise<void> {
    const path = `/api/experimental/job/${encodeURIComponent(jobID)}/cancel`;
    const res = await this.call((signal) => this.request("POST", path, undefined, signal));
    this.ensureNoError(res);
  }

  /** Result of a finished session (`Session.Info.outcome`); undefined = running/unknown. */
  async sessionOutcome(
    sessionID: string
  ): Promise<"succeeded" | "failed" | "interrupted" | undefined> {
    const info = (await this.getSession(sessionID)) as unknown as { outcome?: unknown };
    const o = info?.outcome;
    return o === "succeeded" || o === "failed" || o === "interrupted" ? o : undefined;
  }

  /**
   * Connects/disconnects an MCP server at runtime
   * (`POST /api/experimental/mcp/{name}/connect|disconnect` → 204).
   * Not persistent – permanent enable/disable goes through opencode.json.
   */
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

/** A file change of the session (`FileDiff.Info`) incl. patch. */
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

/** `Session.Revert` (server) → RevertView; undefined without messageID. */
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

/** Patch of a file from the raw revert state (for the diff view). */
export function revertPatchOf(raw: unknown, file: string): string | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.files)) return undefined;
  for (const f of raw.files) {
    if (isRecord(f) && f.file === file && typeof f.patch === "string") return f.patch;
  }
  return undefined;
}

/** Raw list from `/api/agent` → AgentView[] (hidden agents are dropped). */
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

/** Status of an MCP server per `GET /api/mcp`. */
export interface McpServerItem {
  name: string;
  status: "connected" | "pending" | "disabled" | "failed" | "needs_auth" | "unknown";
  error?: string;
}

/** Query string `?location[directory]=…` (empty without location). */
export function locationQuery(location?: { directory: string }): string {
  if (!location) return "";
  return `?${encodeURIComponent("location[directory]")}=${encodeURIComponent(location.directory)}`;
}

/**
 * Raw list from `/api/skill` → SkillItem[] (defensive; duplicate IDs once,
 * sorted by name). Origin: `skill://…` = builtin, path under the workspace
 * = project, otherwise user.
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

/** Raw list from `/api/mcp` → McpServerItem[] (defensive, sorted by name). */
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

/** `WorktreeError` → its git message (`data.message`), otherwise the usual classification. */
function worktreeError(res: SdkOkResult<unknown>, baseUrl: string, locale: Locale): Error {
  const e = res.error;
  if (
    isRecord(e) &&
    e._tag === "WorktreeError" &&
    isRecord(e.data) &&
    typeof e.data.message === "string"
  ) {
    return new ChatServerError("bad-request", e.data.message.replace(/^fatal:\s*/, ""));
  }
  return classifyError(res, baseUrl, locale);
}
