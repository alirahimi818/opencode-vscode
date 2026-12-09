/**
 * Narrow chat events derived from the SDK V2Event stream.
 * Chat state (chatState.ts) and the extension work on these events; SDK
 * types are referenced type-only.
 * `toChatEvent` returns null for events the chat does not need or that have
 * an invalid shape (network data is untrusted).
 */
import type { LlmToolContent, V2Event } from "@opencode-ai/sdk/v2/types";
import { childSessionOf, fileDiffsOf, questionAnswersOf } from "./agentParts";
import type {
  PermissionReply,
  QuestionInfo,
  QuestionOption,
  JobView,
  QueuedDelivery,
  ScheduledRun,
  SubagentStatus,
  ToolFileDiff
} from "../protocol";
import type { ModelRefLite } from "../modelref";
import type { MessageFile } from "./chatState";
import { t, type Locale } from "../i18n";
import { scheduledField } from "./automations";

export type ChatBusyStatus =
  | { type: "idle" }
  | { type: "busy" }
  | { type: "retry"; attempt: number; message: string; next: number };

export interface ChatStepTokens {
  input: number;
  output: number;
  reasoning: number;
  cache: { read: number; write: number };
}

export interface SessionMetaEvent {
  sessionID: string;
  title: string;
  updatedAt: number;
  model?: ModelRefLite;
  deleted: boolean;
}

export type ChatEvent =
  | { kind: "sessionMeta"; meta: SessionMetaEvent }
  /** The session agent (= mode) was switched (TUI, CLI or extension). */
  | { kind: "agentSwitched"; sessionID: string; agent: string }
  /**
   * Server catalog changed (agents, models or slash commands). The events
   * `agent.updated`/`model.updated`/`command.updated` (server 2.3.x) carry
   * only the location and an empty `data` – they are a "reload" signal, not
   * the new list itself.
   */
  | {
      kind: "catalogChanged";
      what: "agents" | "models" | "commands" | "skills" | "mcp" | "providers" | "instructions";
    }
  /**
   * Running session totals (`session.usage.updated`, live verified 2.4.3:
   * cumulative cost/tokens incl. title generation and compaction).
   */
  | { kind: "usageTotals"; sessionID: string; cost: number; tokens: number }
  /** A newer OpenCode is available (`installation.update-available`). */
  | { kind: "updateAvailable"; version: string }
  /**
   * Git branch of a folder changed (`vcs.branch.updated`, live 2.4.3; also
   * sent when the server first loads a folder). No branch = detached HEAD.
   */
  | { kind: "vcsBranch"; directory: string; branch?: string }
  | { kind: "busyStatus"; sessionID: string; status: ChatBusyStatus }
  | { kind: "idle"; sessionID: string }
  | { kind: "sessionError"; sessionID?: string; name: string; message: string; retryable: boolean }
  | {
      kind: "prompted";
      sessionID: string;
      messageID: string;
      text: string;
      files?: MessageFile[];
      timestamp: number;
      /** Inbox delivery (`item.delivery`, 2.4.3). */
      delivery?: QueuedDelivery;
      /** Sent by a scheduled prompt (`payload.metadata.automation`). */
      scheduled?: ScheduledRun;
    }
  /** Inbox item handed to the model (`session.inbox.delivered`). */
  | { kind: "inboxDelivered"; sessionID: string; inboxID: string }
  /** Inbox item taken back (`session.inbox.cancelled`). */
  | { kind: "inboxCancelled"; sessionID: string; inboxID: string }
  | {
      kind: "stepStarted";
      sessionID: string;
      assistantMessageID: string;
      agent: string;
      model?: ModelRefLite;
      timestamp: number;
    }
  | {
      kind: "stepEnded";
      sessionID: string;
      assistantMessageID: string;
      finish: string;
      cost: number;
      tokens: ChatStepTokens;
      timestamp: number;
    }
  | {
      kind: "stepFailed";
      sessionID: string;
      assistantMessageID: string;
      message: string;
      timestamp: number;
    }
  | {
      kind: "textStarted";
      sessionID: string;
      assistantMessageID: string;
      partID: string;
      timestamp: number;
    }
  | {
      kind: "textDelta";
      sessionID: string;
      assistantMessageID: string;
      partID: string;
      delta: string;
    }
  | {
      kind: "textEnded";
      sessionID: string;
      assistantMessageID: string;
      partID: string;
      text: string;
      timestamp: number;
    }
  | {
      kind: "reasoningStarted";
      sessionID: string;
      assistantMessageID: string;
      partID: string;
      timestamp: number;
    }
  | {
      kind: "reasoningDelta";
      sessionID: string;
      assistantMessageID: string;
      partID: string;
      delta: string;
    }
  | {
      kind: "reasoningEnded";
      sessionID: string;
      assistantMessageID: string;
      partID: string;
      text: string;
      timestamp: number;
    }
  | {
      kind: "toolInputStarted";
      sessionID: string;
      assistantMessageID: string;
      callID: string;
      name: string;
      timestamp: number;
    }
  | {
      kind: "toolInputEnded";
      sessionID: string;
      assistantMessageID: string;
      callID: string;
      text: string;
      timestamp: number;
    }
  | {
      kind: "toolCalled";
      sessionID: string;
      assistantMessageID: string;
      callID: string;
      tool: string;
      input: Record<string, unknown>;
      timestamp: number;
    }
  | {
      kind: "toolProgress";
      sessionID: string;
      assistantMessageID: string;
      callID: string;
      summary: string;
      timestamp: number;
    }
  | {
      kind: "toolSuccess";
      sessionID: string;
      assistantMessageID: string;
      callID: string;
      summary: string;
      outputPaths?: string[];
      /** Child session of a subagent call (structured/metadata/text). */
      childSessionID?: string;
      /** Changed files (edit/patch, `metadata.files`). */
      fileDiffs?: ToolFileDiff[];
      /** `question` tool: selected labels per question (`metadata.answers`). */
      answers?: string[][];
      timestamp: number;
    }
  | { kind: "revertStaged"; sessionID: string; revert: unknown }
  | { kind: "revertCleared"; sessionID: string }
  | { kind: "revertCommitted"; sessionID: string }
  | {
      kind: "synthetic";
      sessionID: string;
      messageID: string;
      text: string;
      description?: string;
      metadata?: Record<string, unknown>;
      timestamp: number;
    }
  | {
      kind: "toolFailed";
      sessionID: string;
      assistantMessageID: string;
      callID: string;
      error: string;
      timestamp: number;
    }
  | { kind: "shellStarted"; sessionID: string; callID: string; command: string; timestamp: number }
  | { kind: "shellEnded"; sessionID: string; callID: string; output: string; timestamp: number }
  | { kind: "retried"; sessionID: string; attempt: number; message: string; retryable: boolean }
  | {
      kind: "permissionAsked";
      sessionID: string;
      requestID: string;
      action: string;
      resources: string[];
    }
  | { kind: "permissionReplied"; sessionID: string; requestID: string; reply: PermissionReply }
  | { kind: "questionAsked"; sessionID: string; requestID: string; questions: QuestionInfo[] }
  | { kind: "questionResolved"; sessionID: string; requestID: string }
  | { kind: "compactionEnded"; sessionID: string; timestamp: number }
  | { kind: "compactionFailed"; sessionID: string; message: string }
  | {
      kind: "compactionStarted";
      sessionID: string;
      /** ID of the compaction message (`inputID`), if the server sends it. */
      messageID?: string;
      reason: "auto" | "manual";
      timestamp: number;
    }
  | { kind: "compactionDelta"; sessionID: string; text: string }
  /**
   * The session's list entry changed in a way the list must re-fetch
   * (`session.forked`, `.archived`, `.unarchived`, `.moved`,
   * `.model.selected` – server 2.4.3).
   */
  | { kind: "sessionListChanged"; sessionID: string }
  /**
   * Background job changed (event `experimental.job.updated`, live verified
   * 2.4.3): subagents (job ID = child session) and shell jobs.
   */
  | { kind: "jobUpdated"; job: JobView };

/** Job status of a subagent (server: running | completed | error | cancelled). */
export type SubagentJobStatus = SubagentStatus;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null;
}

function isStr(x: unknown): x is string {
  return typeof x === "string";
}

function isNum(x: unknown): x is number {
  return typeof x === "number";
}

function num(x: unknown, fallback = 0): number {
  return isNum(x) ? x : fallback;
}

export function truncateText(text: string, maxLen: number): string {
  return text.length > maxLen ? text.slice(0, maxLen - 1) + "…" : text;
}

function fileLabel(c: Record<string, unknown>): string {
  if (isStr(c.name) && c.name.length > 0) return c.name;
  if (isStr(c.uri)) {
    const clean = c.uri.replace(/^file:\/\//, "");
    const idx = clean.lastIndexOf("/");
    return idx >= 0 && idx < clean.length - 1 ? clean.slice(idx + 1) : clean;
  }
  return "?";
}

/** Joins tool content into a readable summary (text + file labels). */
export function contentText(
  content: LlmToolContent[] | undefined,
  maxLen = 2000,
  locale: Locale = "de"
): string {
  if (!content) return "";
  const parts: string[] = [];
  for (const c of content) {
    if (!isRecord(c)) continue;
    if (c.type === "text" && isStr(c.text)) {
      parts.push(c.text);
    } else if (c.type === "file") {
      parts.push(t(locale, "filePart", { name: fileLabel(c) }));
    }
  }
  return truncateText(parts.join("\n"), maxLen);
}

function toModelRef(m: unknown): ModelRefLite | undefined {
  if (!isRecord(m) || !isStr(m.id) || !isStr(m.providerID)) return undefined;
  const variant = isStr(m.variant) ? m.variant : undefined;
  return variant
    ? { id: m.id, providerID: m.providerID, variant }
    : { id: m.id, providerID: m.providerID };
}

function fallbackErrorMessage(name: string, locale: Locale = "de"): string {
  switch (name) {
    case "MessageOutputLengthError":
      return t(locale, "errOutputLength");
    case "ContextOverflowError":
      return t(locale, "errContextOverflow");
    default:
      return t(locale, "errUnknownServer");
  }
}

function toSessionMetaEvent(ev: V2Event, deleted: boolean): SessionMetaEvent | null {
  // ev.data differs in width per event union member; go via unknown defensively.
  const d = ev.data as unknown;
  if (!isRecord(d) || !isStr(d.sessionID)) return null;
  // Two wire formats: legacy {sessionID, info:{...}} and the new "durable"
  // family with flat fields ({sessionID, title?, model?, ...}), or just
  // {sessionID} for session.deleted.
  const src = isRecord(d.info) ? d.info : d;
  const time = isRecord(src.time) ? src.time : undefined;
  return {
    sessionID: d.sessionID,
    title: isStr(src.title) ? src.title : "",
    updatedAt: time && isNum(time.updated) ? time.updated : 0,
    model: toModelRef(src.model),
    deleted
  };
}

function toQuestionInfo(q: unknown, locale: Locale = "de"): QuestionInfo | null {
  if (!isRecord(q)) return null;
  const options = Array.isArray(q.options)
    ? q.options.flatMap((o): { label: string; description: string }[] => {
        if (!isRecord(o) || !isStr(o.label)) return [];
        return [{ label: o.label, description: isStr(o.description) ? o.description : "" }];
      })
    : [];
  let header = isStr(q.header) ? q.header : "";
  const question = isStr(q.question) ? q.question : "";
  // Without text the question is empty but still exists: instead of a silent
  // drop, use a placeholder header so the card stays visible and answerable.
  if (header === "" && question === "") header = t(locale, "questionDefaultHeader");
  return {
    header,
    question,
    options,
    multiple: q.multiple === true,
    // Without options, free text is the only way to answer.
    custom: q.custom === true || options.length === 0
  };
}

/**
 * Returns a `questions` payload as a list with at least one question: empty
 * or only invalid entries are replaced by an answerable placeholder question
 * (always free text). So `question.v2.asked` can never vanish invisibly –
 * that used to hang sessions waiting for an answer that could not be shown.
 */
export function toQuestionInfos(raw: unknown, locale: Locale = "de"): QuestionInfo[] {
  const list = Array.isArray(raw)
    ? raw.map((q) => toQuestionInfo(q, locale)).filter((q): q is QuestionInfo => q !== null)
    : [];
  if (list.length > 0) return list;
  return [
    {
      header: t(locale, "questionDefaultHeader"),
      question: "",
      options: [],
      multiple: false,
      custom: true
    }
  ];
}

/**
 * Form field (question form of server 2.3.2) to a question: `title` becomes
 * the header, `description` the question text; the option `value` is the
 * answer's wire value (falls back to the label).
 */
export function toFormFieldInfo(f: unknown, locale: Locale = "de"): QuestionInfo | null {
  if (!isRecord(f)) return null;
  const key = isStr(f.key) && f.key.length > 0 ? f.key : undefined;
  const title = isStr(f.title) ? f.title : "";
  const description = isStr(f.description) ? f.description : "";
  if (key === undefined && title === "" && description === "") return null;
  const options = Array.isArray(f.options)
    ? f.options.flatMap((o): QuestionOption[] => {
        if (!isRecord(o) || !isStr(o.label)) return [];
        const opt: QuestionOption = {
          label: o.label,
          description: isStr(o.description) ? o.description : ""
        };
        const value = isStr(o.value) && o.value.length > 0 ? o.value : o.label;
        if (value !== o.label) opt.value = value;
        return [opt];
      })
    : [];
  return {
    key,
    header: title !== "" ? title : t(locale, "questionDefaultHeader"),
    question: description !== "" ? description : title,
    options,
    multiple: f.type === "multiselect",
    custom: f.custom === true || options.length === 0
  };
}

/** Like `toQuestionInfos`, but for form fields (incl. placeholder). */
export function toFormFieldInfos(raw: unknown, locale: Locale = "de"): QuestionInfo[] {
  const list = Array.isArray(raw)
    ? raw.map((f) => toFormFieldInfo(f, locale)).filter((q): q is QuestionInfo => q !== null)
    : [];
  if (list.length > 0) return list;
  return [
    {
      header: t(locale, "questionDefaultHeader"),
      question: "",
      options: [],
      multiple: false,
      custom: true
    }
  ];
}

/**
 * Parses the `error` field of server events. Server generation 2.x uses
 * structured errors `{type, message, retryAfterMs?}`; older events send
 * `{name, data: {message, isRetryable?}}`. Both are recognized.
 */
function parseServerError(
  err: unknown,
  locale: Locale = "de"
): { name: string; message: string; retryable: boolean } | null {
  if (!isRecord(err)) return null;
  const name = isStr(err.name) && err.name.length > 0 ? err.name : isStr(err.type) ? err.type : "";
  if (name === "") return null;
  const rawData = err.data as unknown;
  const data = isRecord(rawData) ? rawData : undefined;
  const dataMessage = data !== undefined && isStr(data.message) ? data.message : "";
  const message =
    dataMessage.length > 0
      ? dataMessage
      : isStr(err.message) && err.message.length > 0
        ? err.message
        : fallbackErrorMessage(name, locale);
  const retryable =
    (data !== undefined && data.isRetryable === true) || typeof err.retryAfterMs === "number";
  return { name, message, retryable };
}

/** Part identity from the server's `ordinal`; null if the field is missing. */
function ordinalPartID(kind: "text" | "reasoning", d: Record<string, unknown>): string | null {
  return isNum(d.ordinal) ? `${kind}-${d.ordinal}` : null;
}

/** File paths from tool content (file parts with uri or name). */
function outputPathsOf(content: unknown): string[] | undefined {
  if (!Array.isArray(content)) return undefined;
  const out = content
    .filter((c): c is Record<string, unknown> => isRecord(c) && c.type === "file")
    .map((c) => (isStr(c.uri) ? c.uri : isStr(c.name) ? c.name : ""))
    .filter((s) => s.length > 0);
  return out.length > 0 ? out : undefined;
}

export function filesOf(payload: Record<string, unknown> | undefined): MessageFile[] | undefined {
  if (!payload || !Array.isArray(payload.files)) return undefined;
  // Both forms possible: {uri} (input echo) and {data, mime} (stored).
  const files = payload.files.filter(
    (f): f is Record<string, unknown> => isRecord(f) && (isStr(f.uri) || isStr(f.data))
  );
  return files.length > 0 ? (files as unknown as MessageFile[]) : undefined;
}

/**
 * Converts an SDK V2Event into a narrow ChatEvent; null if irrelevant.
 *
 * The running server (opencode 2.3.x) emits the event family
 * `session.inbox.*`, `session.execution.*`, `session.step.*`, `session.text.*`
 * (with `ordinal`), `session.reasoning.*`, `session.tool.*`, `session.shell.*`,
 * `session.renamed` and `permission.asked/replied/rejected` – these names are
 * handled primarily here. The SDK's `session.next.*` family remains as a
 * fallback for other server versions (e.g. `session.next.agent.switched`).
 */
export function toChatEvent(ev: V2Event, locale: Locale = "de"): ChatEvent | null {
  if (!ev || typeof ev !== "object" || typeof ev.type !== "string") return null;
  const rec = ev as Record<string, unknown>;
  const created = isNum(rec.created) ? rec.created : 0;
  const raw = isRecord(rec.data) ? rec.data : null;
  // Server 2.3.2 names the call ID of session.tool.* events `id` instead of
  // `callID` (live verified) – without normalizing, all tool events were
  // dropped and tool rows only appeared after loading history.
  const data =
    raw !== null && /^session\.(next\.)?tool\./.test(String(rec.type)) && !isStr(raw.callID)
      ? { ...raw, callID: raw.id }
      : raw;
  // Switch on string: the server emits event names not yet in the SDK type
  // (session.inbox.*, session.step.*, ...).
  const type: string = ev.type;
  switch (type) {
    case "session.created":
    case "session.updated":
    case "session.deleted": {
      const meta = toSessionMetaEvent(ev, ev.type === "session.deleted");
      return meta ? { kind: "sessionMeta", meta } : null;
    }
    case "experimental.job.updated": {
      const job = toJobView(data && isRecord(data.info) ? data.info : undefined);
      return job ? { kind: "jobUpdated", job } : null;
    }
    case "session.renamed": {
      if (!data || !isStr(data.sessionID) || !isStr(data.title)) return null;
      return {
        kind: "sessionMeta",
        meta: {
          sessionID: data.sessionID,
          title: data.title,
          updatedAt: created,
          model: undefined,
          deleted: false
        }
      };
    }
    // Server 2.4.3 names it `session.agent.selected` (live schema); the
    // older names stay for other server versions.
    case "session.agent.selected":
    case "session.agent.switched":
    case "session.next.agent.switched": {
      if (!data || !isStr(data.sessionID) || !isStr(data.agent)) return null;
      return { kind: "agentSwitched", sessionID: data.sessionID, agent: data.agent };
    }
    case "mcp.status.changed":
    case "mcp.resources.changed":
      return { kind: "catalogChanged", what: "mcp" };
    case "session.instructions.updated":
      return { kind: "catalogChanged", what: "instructions" };
    // Sign-in stored/removed/switched (live 2.4.3 event names).
    case "integration.updated":
    case "credential.updated":
    case "credential.switched":
    case "provider.updated":
      return { kind: "catalogChanged", what: "providers" };
    case "session.usage.updated": {
      if (!data || !isStr(data.sessionID) || !isNum(data.cost)) return null;
      const tk = isRecord(data.tokens) ? data.tokens : {};
      return {
        kind: "usageTotals",
        sessionID: data.sessionID,
        cost: data.cost,
        tokens: num(tk.input) + num(tk.output) + num(tk.reasoning)
      };
    }
    case "vcs.branch.updated": {
      const loc = isRecord(rec.location) ? rec.location : null;
      if (!loc || !isStr(loc.directory) || loc.directory.length === 0) return null;
      const branch = data && isStr(data.branch) && data.branch.length > 0 ? data.branch : undefined;
      return { kind: "vcsBranch", directory: loc.directory, ...(branch ? { branch } : {}) };
    }
    case "installation.update-available":
      return data && isStr(data.version) && data.version.length > 0
        ? { kind: "updateAvailable", version: data.version }
        : null;
    case "agent.updated":
    case "model.updated":
    case "skill.updated":
    case "command.updated": {
      // Catalog change without a list in the payload: the workspace catalog
      // may only be fully registered AFTER connecting (observed on the live
      // server), so the event is the reliable signal for a re-fetch.
      if (type === "agent.updated") return { kind: "catalogChanged", what: "agents" };
      if (type === "model.updated") return { kind: "catalogChanged", what: "models" };
      if (type === "skill.updated") return { kind: "catalogChanged", what: "skills" };
      return { kind: "catalogChanged", what: "commands" };
    }
    case "session.status": {
      if (!data || !isStr(data.sessionID) || !isRecord(data.status) || !isStr(data.status.type)) {
        return null;
      }
      const status = data.status;
      if (status.type === "busy") {
        return { kind: "busyStatus", sessionID: data.sessionID, status: { type: "busy" } };
      }
      if (status.type === "idle") {
        return { kind: "busyStatus", sessionID: data.sessionID, status: { type: "idle" } };
      }
      if (status.type === "retry") {
        return {
          kind: "busyStatus",
          sessionID: data.sessionID,
          status: {
            type: "retry",
            attempt: num(status.attempt),
            message: isStr(status.message) ? status.message : "",
            next: num(status.next)
          }
        };
      }
      return null;
    }
    case "session.idle":
    case "session.execution.succeeded":
    case "session.execution.interrupted": {
      return data && isStr(data.sessionID) ? { kind: "idle", sessionID: data.sessionID } : null;
    }
    case "session.compaction.started":
    case "session.next.compaction.started": {
      if (!data || !isStr(data.sessionID)) return null;
      return {
        kind: "compactionStarted",
        sessionID: data.sessionID,
        ...(isStr(data.inputID) && data.inputID.length > 0 ? { messageID: data.inputID } : {}),
        reason: data.reason === "auto" ? "auto" : "manual",
        timestamp: created
      };
    }
    case "session.compaction.delta":
    case "session.next.compaction.delta": {
      if (!data || !isStr(data.sessionID) || !isStr(data.text)) return null;
      return { kind: "compactionDelta", sessionID: data.sessionID, text: data.text };
    }
    case "session.compaction.failed":
    case "session.next.compaction.failed": {
      if (!data || !isStr(data.sessionID)) return null;
      const err = isRecord(data.error) ? data.error : {};
      return {
        kind: "compactionFailed",
        sessionID: data.sessionID,
        message: isStr(err.message) && err.message.length > 0 ? err.message : ""
      };
    }
    case "session.forked":
    case "session.archived":
    case "session.unarchived":
    case "session.moved":
    case "session.model.selected": {
      return data && isStr(data.sessionID)
        ? { kind: "sessionListChanged", sessionID: data.sessionID }
        : null;
    }
    // Server 2.4.3 emits `session.compaction.ended` (no `next.`, live schema).
    case "session.compaction.ended":
    case "session.next.compaction.ended": {
      // Compaction rewrites history asynchronously; the end event is the
      // reliable signal to reload the chat and update the usage display
      // (context + cost).
      if (!data || !isStr(data.sessionID)) return null;
      return {
        kind: "compactionEnded",
        sessionID: data.sessionID,
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.execution.started": {
      return data && isStr(data.sessionID)
        ? { kind: "busyStatus", sessionID: data.sessionID, status: { type: "busy" } }
        : null;
    }
    case "session.error":
    case "session.execution.failed": {
      if (!data) return null;
      const parsed = parseServerError(data.error, locale);
      if (!parsed) return null;
      return {
        kind: "sessionError",
        sessionID: isStr(data.sessionID) ? data.sessionID : undefined,
        name: parsed.name,
        message: parsed.message,
        retryable: parsed.retryable
      };
    }
    case "session.inbox.enqueued": {
      // Echo of the user message: item.type === "user", payload = PromptInput.
      // item.type === "synthetic": e.g. subagent result (live verified,
      // payload { text, description, metadata { source: "subagent", … } }).
      if (!data || !isStr(data.sessionID) || !isStr(data.inboxID)) return null;
      const item = data.item;
      if (!isRecord(item)) return null;
      const payload = isRecord(item.payload) ? item.payload : {};
      if (item.type === "synthetic") {
        if (!isStr(payload.text)) return null;
        return {
          kind: "synthetic",
          sessionID: data.sessionID,
          messageID: data.inboxID,
          text: payload.text,
          ...(isStr(payload.description) ? { description: payload.description } : {}),
          ...(isRecord(payload.metadata) ? { metadata: payload.metadata } : {}),
          timestamp: created
        };
      }
      if (item.type !== "user") return null;
      return {
        kind: "prompted",
        sessionID: data.sessionID,
        messageID: data.inboxID,
        text: isStr(payload.text) ? payload.text : "",
        files: filesOf(payload),
        timestamp: created,
        ...(item.delivery === "steer" || item.delivery === "queue"
          ? { delivery: item.delivery }
          : {}),
        ...scheduledField(payload.metadata)
      };
    }
    case "session.inbox.delivered":
    case "session.inbox.cancelled":
      if (!data || !isStr(data.sessionID) || !isStr(data.inboxID)) return null;
      return {
        kind: type === "session.inbox.delivered" ? "inboxDelivered" : "inboxCancelled",
        sessionID: data.sessionID,
        inboxID: data.inboxID
      };
    case "session.step.started":
    case "session.next.step.started": {
      if (!data || !isStr(data.sessionID) || !isStr(data.assistantMessageID)) return null;
      return {
        kind: "stepStarted",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        agent: isStr(data.agent) ? data.agent : "",
        model: toModelRef(data.model),
        timestamp: isNum(data.started)
          ? data.started
          : isNum(data.timestamp)
            ? data.timestamp
            : created
      };
    }
    case "session.step.ended":
    case "session.next.step.ended": {
      if (
        !data ||
        !isStr(data.sessionID) ||
        !isStr(data.assistantMessageID) ||
        !isRecord(data.tokens)
      ) {
        return null;
      }
      const cache = isRecord(data.tokens.cache) ? data.tokens.cache : undefined;
      return {
        kind: "stepEnded",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        finish: isStr(data.finish) ? data.finish : "",
        cost: num(data.cost),
        tokens: {
          input: num(data.tokens.input),
          output: num(data.tokens.output),
          reasoning: num(data.tokens.reasoning),
          cache: { read: num(cache?.read), write: num(cache?.write) }
        },
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.step.failed":
    case "session.next.step.failed": {
      if (!data || !isStr(data.sessionID) || !isStr(data.assistantMessageID)) return null;
      const parsed = parseServerError(data.error, locale);
      return {
        kind: "stepFailed",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        message: parsed ? parsed.message : t(locale, "stepFailed"),
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.text.started":
    case "session.next.text.started": {
      if (!data || !isStr(data.sessionID) || !isStr(data.assistantMessageID)) return null;
      const partID =
        ordinalPartID("text", data) ?? (isStr(data.textID) ? `text-${data.textID}` : null);
      if (partID === null) return null;
      return {
        kind: "textStarted",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        partID,
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.text.delta":
    case "session.next.text.delta": {
      if (!data || !isStr(data.sessionID) || !isStr(data.assistantMessageID)) return null;
      const partID =
        ordinalPartID("text", data) ?? (isStr(data.textID) ? `text-${data.textID}` : null);
      if (partID === null) return null;
      return {
        kind: "textDelta",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        partID,
        delta: isStr(data.delta) ? data.delta : ""
      };
    }
    case "session.text.ended":
    case "session.next.text.ended": {
      if (!data || !isStr(data.sessionID) || !isStr(data.assistantMessageID)) return null;
      const partID =
        ordinalPartID("text", data) ?? (isStr(data.textID) ? `text-${data.textID}` : null);
      if (partID === null) return null;
      return {
        kind: "textEnded",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        partID,
        text: isStr(data.text) ? data.text : "",
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.reasoning.started":
    case "session.next.reasoning.started": {
      if (!data || !isStr(data.sessionID) || !isStr(data.assistantMessageID)) return null;
      const partID =
        ordinalPartID("reasoning", data) ??
        (isStr(data.reasoningID) ? `reasoning-${data.reasoningID}` : null);
      if (partID === null) return null;
      return {
        kind: "reasoningStarted",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        partID,
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.reasoning.delta":
    case "session.next.reasoning.delta": {
      if (!data || !isStr(data.sessionID) || !isStr(data.assistantMessageID)) return null;
      const partID =
        ordinalPartID("reasoning", data) ??
        (isStr(data.reasoningID) ? `reasoning-${data.reasoningID}` : null);
      if (partID === null) return null;
      return {
        kind: "reasoningDelta",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        partID,
        delta: isStr(data.delta) ? data.delta : ""
      };
    }
    case "session.reasoning.ended":
    case "session.next.reasoning.ended": {
      if (!data || !isStr(data.sessionID) || !isStr(data.assistantMessageID)) return null;
      const partID =
        ordinalPartID("reasoning", data) ??
        (isStr(data.reasoningID) ? `reasoning-${data.reasoningID}` : null);
      if (partID === null) return null;
      return {
        kind: "reasoningEnded",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        partID,
        text: isStr(data.text) ? data.text : "",
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.revert.staged":
    case "session.next.revert.staged": {
      // Pass through raw: the controller also needs the patches (diff view).
      if (!data || !isStr(data.sessionID) || !isRecord(data.revert)) return null;
      return { kind: "revertStaged", sessionID: data.sessionID, revert: data.revert };
    }
    case "session.revert.cleared":
    case "session.next.revert.cleared":
      return data && isStr(data.sessionID)
        ? { kind: "revertCleared", sessionID: data.sessionID }
        : null;
    case "session.revert.committed":
    case "session.next.revert.committed":
      return data && isStr(data.sessionID)
        ? { kind: "revertCommitted", sessionID: data.sessionID }
        : null;
    case "session.synthetic":
    case "session.next.synthetic": {
      // Synthetic message (e.g. subagent result, metadata.source).
      if (!data || !isStr(data.sessionID) || !isStr(data.text)) return null;
      const messageID = isStr(data.messageID) ? data.messageID : isStr(rec.id) ? rec.id : "";
      if (messageID.length === 0) return null;
      return {
        kind: "synthetic",
        sessionID: data.sessionID,
        messageID,
        text: data.text,
        ...(isStr(data.description) ? { description: data.description } : {}),
        ...(isRecord(data.metadata) ? { metadata: data.metadata } : {}),
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.next.prompted": {
      if (!data || !isStr(data.sessionID) || !isStr(data.messageID) || !isRecord(data.prompt)) {
        return null;
      }
      return {
        kind: "prompted",
        sessionID: data.sessionID,
        messageID: data.messageID,
        text: isStr(data.prompt.text) ? data.prompt.text : "",
        files: filesOf(data.prompt),
        timestamp: num(data.timestamp),
        ...scheduledField(isRecord(data.metadata) ? data.metadata : data.prompt.metadata)
      };
    }
    case "session.tool.input.started":
    case "session.next.tool.input.started": {
      if (
        !data ||
        !isStr(data.sessionID) ||
        !isStr(data.assistantMessageID) ||
        !isStr(data.callID)
      ) {
        return null;
      }
      return {
        kind: "toolInputStarted",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        callID: data.callID,
        name: isStr(data.name) ? data.name : "",
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.tool.input.ended":
    case "session.next.tool.input.ended": {
      if (
        !data ||
        !isStr(data.sessionID) ||
        !isStr(data.assistantMessageID) ||
        !isStr(data.callID)
      ) {
        return null;
      }
      return {
        kind: "toolInputEnded",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        callID: data.callID,
        text: isStr(data.text) ? data.text : "",
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.tool.called":
    case "session.next.tool.called": {
      if (
        !data ||
        !isStr(data.sessionID) ||
        !isStr(data.assistantMessageID) ||
        !isStr(data.callID)
      ) {
        return null;
      }
      return {
        kind: "toolCalled",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        callID: data.callID,
        tool: isStr(data.tool) ? data.tool : "",
        input: isRecord(data.input) ? data.input : {},
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.tool.progress":
    case "session.next.tool.progress": {
      if (
        !data ||
        !isStr(data.sessionID) ||
        !isStr(data.assistantMessageID) ||
        !isStr(data.callID)
      ) {
        return null;
      }
      const fromContent = contentText(data.content as LlmToolContent[] | undefined, 2000, locale);
      const metadata = isRecord(data.metadata) ? data.metadata : undefined;
      const fromMetadata = metadata !== undefined && isStr(metadata.title) ? metadata.title : "";
      return {
        kind: "toolProgress",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        callID: data.callID,
        summary: fromContent.length > 0 ? fromContent : fromMetadata,
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.tool.success":
    case "session.next.tool.success": {
      if (
        !data ||
        !isStr(data.sessionID) ||
        !isStr(data.assistantMessageID) ||
        !isStr(data.callID)
      ) {
        return null;
      }
      const explicit = Array.isArray(data.outputPaths) ? data.outputPaths.filter(isStr) : undefined;
      const outputPaths = explicit && explicit.length > 0 ? explicit : outputPathsOf(data.content);
      const summary = contentText(data.content as LlmToolContent[] | undefined, 2000, locale);
      const childSessionID = childSessionOf(data.structured, data.metadata, data.result, summary);
      const fileDiffs = fileDiffsOf(data.metadata);
      const answers = questionAnswersOf(data.metadata);
      return {
        kind: "toolSuccess",
        ...(fileDiffs ? { fileDiffs } : {}),
        ...(answers ? { answers } : {}),
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        callID: data.callID,
        summary,
        outputPaths,
        ...(childSessionID ? { childSessionID } : {}),
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.tool.failed":
    case "session.next.tool.failed": {
      if (
        !data ||
        !isStr(data.sessionID) ||
        !isStr(data.assistantMessageID) ||
        !isStr(data.callID)
      ) {
        return null;
      }
      const parsed = parseServerError(data.error, locale);
      return {
        kind: "toolFailed",
        sessionID: data.sessionID,
        assistantMessageID: data.assistantMessageID,
        callID: data.callID,
        error: parsed ? parsed.message : t(locale, "toolError"),
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.shell.started":
    case "session.next.shell.started": {
      // 2.3.x nests the shell info: {shell: {id, command, ...}}.
      const shell = isRecord(data?.shell) ? data.shell : undefined;
      if (!data || !isStr(data.sessionID)) return null;
      const callID = shell !== undefined ? shell.id : data.callID;
      const command = shell !== undefined ? shell.command : data.command;
      if (!isStr(callID) || !isStr(command)) return null;
      return {
        kind: "shellStarted",
        sessionID: data.sessionID,
        callID,
        command,
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.shell.ended":
    case "session.next.shell.ended": {
      const shell = isRecord(data?.shell) ? data.shell : undefined;
      if (!data || !isStr(data.sessionID)) return null;
      const callID = shell !== undefined ? shell.id : data.callID;
      if (!isStr(callID)) return null;
      return {
        kind: "shellEnded",
        sessionID: data.sessionID,
        callID,
        output: isStr(data.output) ? data.output : "",
        timestamp: isNum(data.timestamp) ? data.timestamp : created
      };
    }
    case "session.retry.scheduled": {
      if (!data || !isStr(data.sessionID)) return null;
      const parsed = parseServerError(data.error, locale);
      return {
        kind: "retried",
        sessionID: data.sessionID,
        attempt: num(data.attempt),
        message: parsed ? parsed.message : "",
        retryable: parsed ? parsed.retryable : true
      };
    }
    case "session.next.retried": {
      if (!data || !isStr(data.sessionID) || !isRecord(data.error)) return null;
      return {
        kind: "retried",
        sessionID: data.sessionID,
        attempt: num(data.attempt),
        message: isStr(data.error.message) ? data.error.message : "",
        retryable: data.error.isRetryable === true
      };
    }
    case "permission.asked":
    case "permission.v2.asked": {
      if (!data || !isStr(data.id) || !isStr(data.sessionID)) return null;
      // v2: {action, resources}; v1: {permission, patterns}.
      const action = isStr(data.action)
        ? data.action
        : isStr(data.permission)
          ? data.permission
          : "";
      const rawResources = Array.isArray(data.resources)
        ? data.resources
        : Array.isArray(data.patterns)
          ? data.patterns
          : [];
      return {
        kind: "permissionAsked",
        sessionID: data.sessionID,
        requestID: data.id,
        action,
        resources: rawResources.filter(isStr)
      };
    }
    case "permission.replied":
    case "permission.v2.replied": {
      if (!data || !isStr(data.sessionID) || !isStr(data.requestID)) return null;
      const reply = data.reply;
      if (reply !== "once" && reply !== "always" && reply !== "reject") return null;
      return {
        kind: "permissionReplied",
        sessionID: data.sessionID,
        requestID: data.requestID,
        reply
      };
    }
    case "permission.rejected": {
      if (!data || !isStr(data.sessionID) || !isStr(data.requestID)) return null;
      return {
        kind: "permissionReplied",
        sessionID: data.sessionID,
        requestID: data.requestID,
        reply: "reject"
      };
    }
    case "form.created": {
      // Server 2.3.2: question tool calls appear as a form instead of
      // question.v2.asked; only question forms (metadata.kind === "question")
      // become cards, other form kinds stay invisible here.
      const form = data && isRecord(data.form) ? data.form : null;
      if (!form || !isStr(form.id) || !isStr(form.sessionID)) return null;
      const metadata = isRecord(form.metadata) ? form.metadata : null;
      if (metadata === null || metadata.kind !== "question") return null;
      return {
        kind: "questionAsked",
        sessionID: form.sessionID,
        requestID: form.id,
        questions: toFormFieldInfos(form.fields, locale)
      };
    }
    case "form.replied":
    case "form.cancelled": {
      // The payload has no kind (filtering for question forms impossible);
      // resolving an unknown ID is a no-op in the state.
      return data && isStr(data.id) && isStr(data.sessionID)
        ? { kind: "questionResolved", sessionID: data.sessionID, requestID: data.id }
        : null;
    }
    case "question.v2.asked": {
      if (!data || !isStr(data.id) || !isStr(data.sessionID)) return null;
      return {
        kind: "questionAsked",
        sessionID: data.sessionID,
        requestID: data.id,
        questions: toQuestionInfos(data.questions, locale)
      };
    }
    case "question.v2.replied":
    case "question.v2.rejected": {
      return data && isStr(data.sessionID) && isStr(data.requestID)
        ? { kind: "questionResolved", sessionID: data.sessionID, requestID: data.requestID }
        : null;
    }
    default:
      return null;
  }
}

/**
 * `Job.Info` (jobs API / `experimental.job.updated`) → JobView; server status
 * `error` is called `failed` here. null = unusable.
 */
export function toJobView(info: unknown): JobView | null {
  if (!isRecord(info) || !isStr(info.id) || !isStr(info.kind) || !isStr(info.sessionID)) {
    return null;
  }
  const status =
    info.status === "running" || info.status === "completed" || info.status === "cancelled"
      ? info.status
      : info.status === "error"
        ? "failed"
        : null;
  if (!status) return null;
  const time = isRecord(info.time) ? info.time : {};
  const job: JobView = { id: info.id, kind: info.kind, sessionID: info.sessionID, status };
  if (isStr(info.title)) job.title = info.title;
  if (isStr(info.childSessionID)) job.childSessionID = info.childSessionID;
  if (isStr(info.agent)) job.agent = info.agent;
  if (isStr(info.description)) job.description = info.description;
  if (isStr(info.command)) job.command = info.command;
  if (isNum(time.started)) job.started = time.started;
  if (isNum(time.completed)) job.completed = time.completed;
  return job;
}
