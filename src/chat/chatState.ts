/**
 * Reducer for live chat events per session.
 * Pure: `reduceChatEvent(state, event)` returns the new state plus the
 * webview messages that reflect the result.
 */
import {
  questionsOf,
  stripSubagentEnvelope,
  subagentOf,
  subagentResultOf,
  todosOf,
  withAnswers
} from "./agentParts";
import { automationCallOf } from "./automations";
import type {
  AttachmentRef,
  ChatMessageView,
  ChatPart,
  ExtensionToWebview,
  PermissionCard,
  QuestionCard
} from "../protocol";
import { formatModelRef } from "../modelref";
import { t, type Locale } from "../i18n";
import { truncateText } from "./chatEvent";
import type { ChatEvent } from "./chatEvent";

export type ChatBusyState = "idle" | "busy" | "retry";

export interface ChatSessionState {
  sessionID: string;
  messageOrder: string[];
  messages: Map<string, ChatMessageView>;
  busy: boolean;
  status: ChatBusyState;
  pendingPermissions: Map<string, PermissionCard>;
  pendingQuestions: Map<string, QuestionCard>;
}

export interface ReduceResult {
  state: ChatSessionState;
  emitted: ExtensionToWebview[];
}

const ABORT_ERROR_NAME = "MessageAbortedError";

export function createChatSessionState(sessionID: string): ChatSessionState {
  return {
    sessionID,
    messageOrder: [],
    messages: new Map(),
    busy: false,
    status: "idle",
    pendingPermissions: new Map(),
    pendingQuestions: new Map()
  };
}

export function messagesOf(state: ChatSessionState): ChatMessageView[] {
  return state.messageOrder
    .map((id) => state.messages.get(id))
    .filter((m): m is ChatMessageView => m !== undefined);
}

/**
 * A file attachment of a user message as returned by the server.
 * Two forms coexist (network data, so read defensively):
 * - Prompt input form (live echo `session.inbox.enqueued`): `uri`
 *   (images as data: URL), plus `mention` for selection excerpts.
 * - Storage form (history / `GET message` of the running server version):
 *   inline content as `{data (Base64), mime, source: {type: "inline"}}`
 *   or `{source: {type: "uri", uri}}` – without its own `uri`.
 * The SDK type PromptFileAttachment matches neither form exactly, hence
 * this looser structural type.
 */
export interface MessageFile {
  uri?: string;
  data?: string;
  mime?: string;
  name?: string;
  description?: string;
  /**
   * Storage form: `{type: "inline"} | {type: "uri", uri}`.
   * `start`/`end`/`text` are kept defensively (earlier prompt input variant,
   * rejected by server 2.3.x but possibly present in old data).
   */
  source?: { start?: number; end?: number; text?: string; type?: string; uri?: string };
  /** Selection excerpt (server 2.3.x, `Prompt.Mention`). */
  mention?: { start?: number; end?: number; text?: string };
}

/**
 * Maps server file attachments to display entries.
 * A selection (mention with start/end) is marked as "selection".
 * Inline images (data: URL or {data, mime}) are returned as "image" with a
 * data URL so the webview can show them in the message.
 */
export function filesToAttachments(files?: MessageFile[], locale: Locale = "de"): AttachmentRef[] {
  if (!files) return [];
  const out: AttachmentRef[] = [];
  for (const f of files) {
    if (!f || typeof f !== "object") continue;
    const name = typeof f.name === "string" && f.name.length > 0 ? f.name : undefined;
    const description = typeof f.description === "string" ? f.description : undefined;
    // Selection excerpt: new via `mention` (server 2.3.x), old via `source`
    // with start/end (kept defensively).
    const m = f.mention;
    const hasMention =
      !!m && typeof m.start === "number" && typeof m.end === "number"
        ? m
        : f.source && typeof f.source.start === "number" && typeof f.source.end === "number"
          ? f.source
          : undefined;
    // In the storage form the URI is in source.uri, not uri.
    const uri =
      typeof f.uri === "string" && f.uri.length > 0
        ? f.uri
        : f.source &&
            f.source.type === "uri" &&
            typeof f.source.uri === "string" &&
            f.source.uri.length > 0
          ? f.source.uri
          : undefined;
    if (hasMention && uri && !uri.startsWith("data:")) {
      out.push({
        id: `sel:${uri}:${hasMention.start}:${hasMention.end}`,
        kind: "selection",
        label: name ?? basenameOfUri(uri),
        uri,
        start: hasMention.start,
        end: hasMention.end,
        text: typeof hasMention.text === "string" ? hasMention.text : undefined,
        description
      });
      continue;
    }
    // Inline content from history: {data (Base64), mime}
    if (typeof f.data === "string" && f.data.length > 0) {
      const mime =
        typeof f.mime === "string" && f.mime.includes("/") ? f.mime : "application/octet-stream";
      const dataUrl = f.data.startsWith("data:") ? f.data : `data:${mime};base64,${f.data}`;
      if (mime.startsWith("image/")) {
        out.push({
          id: `img:${out.length}`,
          kind: "image",
          label: name ?? t(locale, "attachmentImage"),
          dataUrl,
          description
        });
      } else {
        out.push({
          id: `file:${out.length}`,
          kind: "file",
          label: name ?? t(locale, "attachmentFile"),
          uri: dataUrl,
          description
        });
      }
      continue;
    }
    if (!uri) continue;
    const isDataUrl = uri.startsWith("data:");
    const label = name ?? (isDataUrl ? t(locale, "attachmentFile") : basenameOfUri(uri));
    if (isDataUrl && uri.startsWith("data:image/")) {
      // Live echo of a pasted image: data: URL as uri.
      out.push({
        id: `img:${out.length}`,
        kind: "image",
        label,
        dataUrl: uri,
        description
      });
    } else {
      out.push({
        id: isDataUrl ? `file:${out.length}` : `file:${uri}`,
        kind: "file",
        label,
        uri,
        description
      });
    }
  }
  return out;
}

function basenameOfUri(uri: string): string {
  const clean = uri.replace(/^file:\/\//, "");
  const idx = clean.lastIndexOf("/");
  return idx >= 0 && idx < clean.length - 1 ? clean.slice(idx + 1) : clean;
}

/** Short, human-readable summary of a tool input. */
export function summarizeToolInput(input: Record<string, unknown>): string {
  const keys = ["path", "file_path", "filePath", "command", "pattern", "query", "url"];
  for (const k of keys) {
    const v = input[k];
    if (typeof v === "string" && v.length > 0) return truncateText(v, 200);
  }
  try {
    return truncateText(JSON.stringify(input), 200);
  } catch {
    return "";
  }
}

function addMessage(state: ChatSessionState, msg: ChatMessageView): ChatSessionState {
  const messages = new Map(state.messages);
  messages.set(msg.id, msg);
  return { ...state, messages, messageOrder: [...state.messageOrder, msg.id] };
}

function updateMessage(state: ChatSessionState, msg: ChatMessageView): ChatSessionState {
  const messages = new Map(state.messages);
  messages.set(msg.id, msg);
  return { ...state, messages };
}

function setPart(state: ChatSessionState, messageID: string, part: ChatPart): ChatSessionState {
  const msg = state.messages.get(messageID);
  if (!msg) return state;
  const parts = msg.parts ?? [];
  const next = parts.some((p) => p.id === part.id)
    ? parts.map((p) => (p.id === part.id ? part : p))
    : [...parts, part];
  return updateMessage(state, { ...msg, parts: next });
}

function ensureAssistant(
  state: ChatSessionState,
  messageID: string,
  timestamp: number,
  emitted: ExtensionToWebview[]
): ChatSessionState {
  if (state.messages.has(messageID)) return state;
  const msg: ChatMessageView = {
    id: messageID,
    sessionID: state.sessionID,
    role: "assistant",
    timestamp,
    streaming: true,
    parts: []
  };
  let st = addMessage(state, msg);
  emitted.push({ type: "messageAdded", sessionID: state.sessionID, message: msg });
  if (!st.busy) {
    st = { ...st, busy: true, status: "busy" };
    emitted.push({ type: "busyChanged", sessionID: state.sessionID, busy: true, status: "busy" });
  }
  return st;
}

function finalizeStreaming(
  state: ChatSessionState,
  emitted: ExtensionToWebview[]
): ChatSessionState {
  let st = state;
  for (const msg of state.messages.values()) {
    if (!msg.streaming && !msg.parts?.some((p) => p.streaming)) continue;
    const updated: ChatMessageView = {
      ...msg,
      streaming: false,
      parts: msg.parts?.map((p) => (p.streaming ? { ...p, streaming: false } : p))
    };
    st = updateMessage(st, updated);
    emitted.push({ type: "messageUpdated", sessionID: st.sessionID, message: updated });
  }
  return st;
}

function markErrorInStreaming(state: ChatSessionState, message: string): ChatSessionState {
  let st = state;
  for (const msg of state.messages.values()) {
    if (msg.role !== "assistant" || !msg.streaming) continue;
    const updated: ChatMessageView = {
      ...msg,
      streaming: false,
      error: { message, retryable: true },
      parts: msg.parts?.map((p) => (p.streaming ? { ...p, streaming: false } : p))
    };
    st = updateMessage(st, updated);
  }
  return st;
}

function startPart(
  state: ChatSessionState,
  emitted: ExtensionToWebview[],
  messageID: string,
  timestamp: number,
  partID: string,
  kind: "text" | "reasoning"
): ReduceResult {
  let st = ensureAssistant(state, messageID, timestamp, emitted);
  const part: ChatPart = { id: partID, kind, streaming: true, text: "" };
  st = setPart(st, messageID, part);
  emitted.push({ type: "partUpdated", sessionID: st.sessionID, messageID, part });
  return { state: st, emitted };
}

function findPart(
  state: ChatSessionState,
  messageID: string,
  partID: string
): ChatPart | undefined {
  return state.messages.get(messageID)?.parts?.find((p) => p.id === partID);
}

/**
 * Terminal errors (step error, session error, abort) end the execution; the
 * server does not always send an explicit idle event afterwards. So if the
 * session is still busy, it is set to idle here. A subsequent `retried`
 * event restores the busy state if needed.
 */
function toIdleIfBusy(state: ChatSessionState, emitted: ExtensionToWebview[]): ChatSessionState {
  if (!state.busy) return state;
  emitted.push({ type: "busyChanged", sessionID: state.sessionID, busy: false, status: "idle" });
  return { ...state, busy: false, status: "idle" };
}

export function reduceChatEvent(
  prev: ChatSessionState,
  ev: ChatEvent,
  locale: Locale = "de"
): ReduceResult {
  const emitted: ExtensionToWebview[] = [];
  switch (ev.kind) {
    case "sessionMeta":
      return { state: prev, emitted };

    case "busyStatus": {
      const busy = ev.status.type !== "idle";
      if (prev.busy === busy && prev.status === ev.status.type) return { state: prev, emitted };
      let state: ChatSessionState = { ...prev, busy, status: ev.status.type };
      emitted.push({
        type: "busyChanged",
        sessionID: state.sessionID,
        busy,
        status: ev.status.type
      });
      if (!busy) state = finalizeStreaming(state, emitted);
      return { state, emitted };
    }

    case "idle": {
      if (!prev.busy) return { state: prev, emitted };
      let state: ChatSessionState = { ...prev, busy: false, status: "idle" };
      emitted.push({
        type: "busyChanged",
        sessionID: state.sessionID,
        busy: false,
        status: "idle"
      });
      state = finalizeStreaming(state, emitted);
      return { state, emitted };
    }

    case "sessionError": {
      if (ev.sessionID !== undefined && ev.sessionID !== prev.sessionID) {
        return { state: prev, emitted };
      }
      const message = ev.message.length > 0 ? ev.message : t(locale, "errUnknownServer");
      let state = ev.name === ABORT_ERROR_NAME ? prev : markErrorInStreaming(prev, message);
      if (ev.name !== ABORT_ERROR_NAME) {
        emitted.push({
          type: "errorBanner",
          sessionID: state.sessionID,
          error: { code: ev.name, message }
        });
      }
      state = toIdleIfBusy(state, emitted);
      return { state, emitted };
    }

    case "retried": {
      const state: ChatSessionState = { ...prev, busy: true, status: "retry" };
      emitted.push({
        type: "busyChanged",
        sessionID: state.sessionID,
        busy: true,
        status: "retry"
      });
      emitted.push({
        type: "errorBanner",
        sessionID: state.sessionID,
        error: {
          code: "retry",
          message: t(locale, "retryBanner", { attempt: ev.attempt, message: ev.message }).trim()
        }
      });
      return { state, emitted };
    }

    case "synthetic": {
      if (prev.messages.has(ev.messageID)) return { state: prev, emitted };
      const result = subagentResultOf(ev.metadata, ev.description);
      const msg: ChatMessageView = {
        id: ev.messageID,
        sessionID: prev.sessionID,
        role: "system",
        timestamp: ev.timestamp,
        text: result ? stripSubagentEnvelope(ev.text) : ev.text,
        ...(result ? { subagentResult: result } : {})
      };
      const state = addMessage(prev, msg);
      emitted.push({ type: "messageAdded", sessionID: prev.sessionID, message: msg });
      return { state, emitted };
    }

    case "compactionStarted": {
      // Live divider "Compacting…"; the history reload after ended/failed
      // replaces it with the server's compaction entry.
      const id = ev.messageID ?? `compaction_live_${ev.timestamp}`;
      if (prev.messages.has(id)) return { state: prev, emitted };
      const msg: ChatMessageView = {
        id,
        sessionID: prev.sessionID,
        role: "system",
        timestamp: ev.timestamp,
        text: "",
        compaction: { status: "running", reason: ev.reason, summary: "" }
      };
      const state = addMessage(prev, msg);
      emitted.push({ type: "messageAdded", sessionID: prev.sessionID, message: msg });
      return { state, emitted };
    }

    case "compactionDelta": {
      // Append to the newest running compaction (there is at most one).
      for (let i = prev.messageOrder.length - 1; i >= 0; i--) {
        const m = prev.messages.get(prev.messageOrder[i] ?? "");
        if (m?.compaction?.status !== "running") continue;
        const summary = m.compaction.summary + ev.text;
        const updated: ChatMessageView = {
          ...m,
          text: summary,
          compaction: { ...m.compaction, summary }
        };
        emitted.push({ type: "messageUpdated", sessionID: prev.sessionID, message: updated });
        return { state: updateMessage(prev, updated), emitted };
      }
      return { state: prev, emitted };
    }

    case "prompted": {
      if (prev.messages.has(ev.messageID)) return { state: prev, emitted };
      const msg: ChatMessageView = {
        id: ev.messageID,
        sessionID: prev.sessionID,
        role: "user",
        timestamp: ev.timestamp,
        text: ev.text,
        attachments: filesToAttachments(ev.files, locale),
        ...(ev.scheduled ? { scheduled: ev.scheduled } : {}),
        // Only sent while busy does it wait in the inbox – an idle session
        // delivers within milliseconds (no badge flicker).
        ...(prev.busy && ev.delivery ? { queued: ev.delivery } : {})
      };
      const state = addMessage(prev, msg);
      emitted.push({ type: "messageAdded", sessionID: prev.sessionID, message: msg });
      return { state, emitted };
    }

    case "inboxDelivered": {
      const msg = prev.messages.get(ev.inboxID);
      if (!msg || msg.queued === undefined) return { state: prev, emitted };
      const updated: ChatMessageView = { ...msg };
      delete updated.queued;
      emitted.push({ type: "messageUpdated", sessionID: prev.sessionID, message: updated });
      return { state: updateMessage(prev, updated), emitted };
    }

    case "inboxCancelled": {
      if (!prev.messages.has(ev.inboxID)) return { state: prev, emitted };
      const messages = new Map(prev.messages);
      messages.delete(ev.inboxID);
      const state = {
        ...prev,
        messages,
        messageOrder: prev.messageOrder.filter((id) => id !== ev.inboxID)
      };
      emitted.push({ type: "messageRemoved", sessionID: prev.sessionID, messageID: ev.inboxID });
      return { state, emitted };
    }

    case "stepStarted": {
      let state = prev;
      const existing = state.messages.get(ev.assistantMessageID);
      if (!existing) {
        const msg: ChatMessageView = {
          id: ev.assistantMessageID,
          sessionID: prev.sessionID,
          role: "assistant",
          timestamp: ev.timestamp,
          agent: ev.agent || undefined,
          model: ev.model ? formatModelRef(ev.model) : undefined,
          streaming: true,
          parts: []
        };
        state = addMessage(state, msg);
        emitted.push({ type: "messageAdded", sessionID: prev.sessionID, message: msg });
      } else if (!existing.streaming) {
        const updated = { ...existing, streaming: true };
        state = updateMessage(state, updated);
        emitted.push({ type: "messageUpdated", sessionID: prev.sessionID, message: updated });
      }
      if (!state.busy) {
        state = { ...state, busy: true, status: "busy" };
        emitted.push({
          type: "busyChanged",
          sessionID: state.sessionID,
          busy: true,
          status: "busy"
        });
      }
      return { state, emitted };
    }

    case "stepEnded": {
      const msg = prev.messages.get(ev.assistantMessageID);
      if (!msg) return { state: prev, emitted };
      const prevTokens = msg.tokens ?? { input: 0, output: 0, reasoning: 0 };
      const updated: ChatMessageView = {
        ...msg,
        finish: ev.finish,
        cost: (msg.cost ?? 0) + ev.cost,
        tokens: {
          input: prevTokens.input + ev.tokens.input,
          output: prevTokens.output + ev.tokens.output,
          reasoning: prevTokens.reasoning + ev.tokens.reasoning
        }
      };
      const state = updateMessage(prev, updated);
      emitted.push({ type: "messageUpdated", sessionID: prev.sessionID, message: updated });
      return { state, emitted };
    }

    case "stepFailed": {
      const msg = prev.messages.get(ev.assistantMessageID);
      if (!msg) return { state: prev, emitted };
      const updated: ChatMessageView = {
        ...msg,
        streaming: false,
        error: { message: ev.message, retryable: true },
        parts: msg.parts?.map((p) => (p.streaming ? { ...p, streaming: false } : p))
      };
      const state = toIdleIfBusy(updateMessage(prev, updated), emitted);
      emitted.push({ type: "messageUpdated", sessionID: prev.sessionID, message: updated });
      return { state, emitted };
    }

    case "textStarted":
      return startPart(prev, emitted, ev.assistantMessageID, ev.timestamp, ev.partID, "text");

    case "reasoningStarted":
      return startPart(prev, emitted, ev.assistantMessageID, ev.timestamp, ev.partID, "reasoning");

    case "textDelta":
    case "reasoningDelta": {
      const messageID = ev.assistantMessageID;
      const partID = ev.partID;
      let state = ensureAssistant(prev, messageID, 0, emitted);
      const existing = findPart(state, messageID, partID);
      if (!existing) {
        const part: ChatPart = {
          id: partID,
          kind: ev.kind === "textDelta" ? "text" : "reasoning",
          streaming: true,
          text: ev.delta
        };
        state = setPart(state, messageID, part);
        emitted.push({ type: "partUpdated", sessionID: state.sessionID, messageID, part });
      }
      emitted.push({
        type: "textDelta",
        sessionID: state.sessionID,
        messageID,
        partID,
        delta: ev.delta
      });
      return { state, emitted };
    }

    case "textEnded":
    case "reasoningEnded": {
      const messageID = ev.assistantMessageID;
      const partID = ev.partID;
      const existing = findPart(prev, messageID, partID);
      if (!existing) return { state: prev, emitted };
      const part: ChatPart = { ...existing, text: ev.text, streaming: false };
      const state = setPart(prev, messageID, part);
      emitted.push({ type: "partUpdated", sessionID: state.sessionID, messageID, part });
      return { state, emitted };
    }

    case "toolInputStarted": {
      let state = ensureAssistant(prev, ev.assistantMessageID, ev.timestamp, emitted);
      const part: ChatPart = {
        id: ev.callID,
        kind: "tool",
        toolName: ev.name,
        toolStatus: "running",
        streaming: true
      };
      state = setPart(state, ev.assistantMessageID, part);
      emitted.push({
        type: "partUpdated",
        sessionID: state.sessionID,
        messageID: ev.assistantMessageID,
        part
      });
      return { state, emitted };
    }

    case "toolInputEnded": {
      const existing = findPart(prev, ev.assistantMessageID, ev.callID);
      if (!existing) return { state: prev, emitted };
      const part: ChatPart = { ...existing, toolDetail: truncateText(ev.text, 2000) };
      const state = setPart(prev, ev.assistantMessageID, part);
      emitted.push({
        type: "partUpdated",
        sessionID: state.sessionID,
        messageID: ev.assistantMessageID,
        part
      });
      return { state, emitted };
    }

    case "toolCalled": {
      const existing = findPart(prev, ev.assistantMessageID, ev.callID);
      if (!existing) return { state: prev, emitted };
      const toolName = ev.tool || existing.toolName;
      const part: ChatPart = {
        ...existing,
        toolName,
        toolSummary: summarizeToolInput(ev.input),
        streaming: false
      };
      const subagent = subagentOf(toolName, ev.input);
      if (subagent) {
        const known = existing.subagent?.sessionID;
        part.subagent = known ? { ...subagent, sessionID: known } : subagent;
      }
      const todos = todosOf(toolName, ev.input);
      if (todos) part.todos = todos;
      const questions = questionsOf(toolName, ev.input);
      if (questions) part.questions = questions;
      const automation = automationCallOf(toolName, ev.input);
      if (automation) part.automation = automation;
      const state = setPart(prev, ev.assistantMessageID, part);
      emitted.push({
        type: "partUpdated",
        sessionID: state.sessionID,
        messageID: ev.assistantMessageID,
        part
      });
      return { state, emitted };
    }

    case "toolProgress": {
      const existing = findPart(prev, ev.assistantMessageID, ev.callID);
      if (!existing) return { state: prev, emitted };
      const part: ChatPart = { ...existing, toolSummary: ev.summary };
      const state = setPart(prev, ev.assistantMessageID, part);
      emitted.push({
        type: "partUpdated",
        sessionID: state.sessionID,
        messageID: ev.assistantMessageID,
        part
      });
      return { state, emitted };
    }

    case "toolSuccess": {
      const existing = findPart(prev, ev.assistantMessageID, ev.callID);
      if (!existing) return { state: prev, emitted };
      const part: ChatPart = {
        ...existing,
        toolStatus: "success",
        streaming: false,
        toolSummary: ev.summary,
        toolDetail:
          ev.outputPaths && ev.outputPaths.length > 0
            ? ev.outputPaths.join("\n")
            : existing.toolDetail,
        ...(ev.fileDiffs ? { fileDiffs: ev.fileDiffs } : {})
      };
      if (part.questions && ev.answers) part.questions = withAnswers(part.questions, ev.answers);
      if (part.subagent && ev.childSessionID) {
        part.subagent = { ...part.subagent, sessionID: ev.childSessionID };
      }
      const state = setPart(prev, ev.assistantMessageID, part);
      emitted.push({
        type: "partUpdated",
        sessionID: state.sessionID,
        messageID: ev.assistantMessageID,
        part
      });
      return { state, emitted };
    }

    case "toolFailed": {
      const existing = findPart(prev, ev.assistantMessageID, ev.callID);
      if (!existing) return { state: prev, emitted };
      const part: ChatPart = {
        ...existing,
        toolStatus: "failed",
        streaming: false,
        toolError: ev.error
      };
      const state = setPart(prev, ev.assistantMessageID, part);
      emitted.push({
        type: "partUpdated",
        sessionID: state.sessionID,
        messageID: ev.assistantMessageID,
        part
      });
      return { state, emitted };
    }

    case "shellStarted": {
      let state = ensureAssistant(prev, ev.callID, ev.timestamp, emitted);
      const part: ChatPart = { id: ev.callID, kind: "shell", command: ev.command, streaming: true };
      state = setPart(state, ev.callID, part);
      emitted.push({ type: "partUpdated", sessionID: state.sessionID, messageID: ev.callID, part });
      return { state, emitted };
    }

    case "shellEnded": {
      const existing = findPart(prev, ev.callID, ev.callID);
      if (!existing) return { state: prev, emitted };
      const part: ChatPart = { ...existing, output: ev.output, streaming: false };
      const state = setPart(prev, ev.callID, part);
      emitted.push({ type: "partUpdated", sessionID: state.sessionID, messageID: ev.callID, part });
      return { state, emitted };
    }

    case "permissionAsked": {
      const card: PermissionCard = {
        id: ev.requestID,
        sessionID: prev.sessionID,
        action: ev.action,
        resources: ev.resources
      };
      const pendingPermissions = new Map(prev.pendingPermissions).set(ev.requestID, card);
      const state = { ...prev, pendingPermissions };
      emitted.push({ type: "permissionRequested", sessionID: prev.sessionID, permission: card });
      return { state, emitted };
    }

    case "permissionReplied": {
      const pendingPermissions = new Map(prev.pendingPermissions);
      pendingPermissions.delete(ev.requestID);
      const state =
        pendingPermissions.size === prev.pendingPermissions.size
          ? prev
          : { ...prev, pendingPermissions };
      emitted.push({
        type: "permissionResolved",
        sessionID: prev.sessionID,
        requestID: ev.requestID,
        reply: ev.reply
      });
      return { state, emitted };
    }

    case "questionAsked": {
      const card: QuestionCard = {
        id: ev.requestID,
        sessionID: prev.sessionID,
        questions: ev.questions
      };
      const pendingQuestions = new Map(prev.pendingQuestions).set(ev.requestID, card);
      const state = { ...prev, pendingQuestions };
      emitted.push({ type: "questionRequested", sessionID: prev.sessionID, question: card });
      return { state, emitted };
    }

    case "questionResolved": {
      const pendingQuestions = new Map(prev.pendingQuestions);
      const had = pendingQuestions.delete(ev.requestID);
      const state = had ? { ...prev, pendingQuestions } : prev;
      emitted.push({
        type: "questionResolved",
        sessionID: prev.sessionID,
        requestID: ev.requestID
      });
      return { state, emitted };
    }

    default:
      return { state: prev, emitted };
  }
}
