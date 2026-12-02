/** Converts server history (SessionMessage[]) into displayable ChatMessageView objects. */
import type {
  SessionMessage,
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageCompaction
} from "@opencode-ai/sdk/v2/types";
import type { ChatMessageView, ChatPart } from "../protocol";
import { formatModelRef } from "../modelref";
import { type Locale } from "../i18n";
import { contentText, truncateText } from "./chatEvent";
import { filesToAttachments, summarizeToolInput } from "./chatState";
import {
  childSessionOf,
  fileDiffsOf,
  stripSubagentEnvelope,
  subagentOf,
  subagentResultOf,
  todosOf
} from "./agentParts";

export function messagesToViews(
  sessionID: string,
  messages: SessionMessage[],
  locale: Locale = "de"
): ChatMessageView[] {
  const out: ChatMessageView[] = [];
  for (const m of messages) {
    switch (m.type) {
      case "user": {
        out.push({
          id: m.id,
          sessionID,
          role: "user",
          timestamp: m.time.created,
          text: m.text,
          attachments: filesToAttachments(m.files, locale)
        });
        break;
      }
      case "assistant": {
        out.push(assistantToView(sessionID, m, locale));
        break;
      }
      case "system": {
        out.push({ id: m.id, sessionID, role: "system", timestamp: m.time.created, text: m.text });
        break;
      }
      case "synthetic": {
        // Subagent results carry metadata.source = "subagent" (own card).
        const extra = m as { metadata?: unknown; description?: unknown };
        const result = subagentResultOf(
          extra.metadata,
          typeof extra.description === "string" ? extra.description : undefined
        );
        out.push({
          id: m.id,
          sessionID,
          role: "system",
          timestamp: m.time.created,
          text: result ? stripSubagentEnvelope(m.text) : m.text,
          ...(result ? { subagentResult: result } : {})
        });
        break;
      }
      case "shell": {
        out.push({
          id: m.id,
          sessionID,
          role: "assistant",
          timestamp: m.time.created,
          parts: [
            {
              id: m.callID,
              kind: "shell",
              command: m.command,
              output: truncateText(m.output, 10000)
            }
          ]
        });
        break;
      }
      case "compaction": {
        out.push(compactionToView(sessionID, m));
        break;
      }
      default:
        // agent-switched / model-switched: not shown
        break;
    }
  }
  return out;
}

function assistantToView(
  sessionID: string,
  m: SessionMessageAssistant,
  locale: Locale = "de"
): ChatMessageView {
  return {
    id: m.id,
    sessionID,
    role: "assistant",
    timestamp: m.time.created,
    agent: m.agent || undefined,
    model: m.model ? formatModelRef(m.model) : undefined,
    parts: m.content.map((p) => partToView(p, locale)),
    finish: m.finish,
    cost: m.cost,
    tokens: m.tokens
      ? { input: m.tokens.input, output: m.tokens.output, reasoning: m.tokens.reasoning }
      : undefined,
    error: m.error ? { message: m.error.message, retryable: false } : undefined
  };
}

type AssistantContentPart = SessionMessageAssistant["content"][number];

function partToView(part: AssistantContentPart, locale: Locale = "de"): ChatPart {
  switch (part.type) {
    case "text":
      return { id: part.id, kind: "text", text: part.text };
    case "reasoning":
      return { id: part.id, kind: "reasoning", text: part.text };
    case "tool":
      return toolToView(part, locale);
    default:
      return { id: "unknown", kind: "text", text: "" };
  }
}

function toolToView(part: SessionMessageAssistantTool, locale: Locale = "de"): ChatPart {
  const base: ChatPart = { id: part.id, kind: "tool", toolName: part.name };
  const input: unknown = (part.state as { input?: unknown }).input;
  const subagent = subagentOf(part.name, input);
  if (subagent) {
    const st = part.state as { metadata?: unknown; content?: unknown };
    const text = Array.isArray(st.content) ? JSON.stringify(st.content) : undefined;
    const child = childSessionOf(st.metadata, text);
    if (child) subagent.sessionID = child;
    base.subagent = subagent;
  }
  const todos = todosOf(part.name, input);
  if (todos) base.todos = todos;
  switch (part.state.status) {
    case "pending":
      return { ...base, toolStatus: "running", toolDetail: truncateText(part.state.input, 2000) };
    case "running":
      return {
        ...base,
        toolStatus: "running",
        toolDetail: truncateText(summarizeToolInput(part.state.input), 2000)
      };
    case "completed": {
      const fileDiffs = fileDiffsOf((part.state as { metadata?: unknown }).metadata);
      return {
        ...base,
        ...(fileDiffs ? { fileDiffs } : {}),
        toolStatus: "success",
        toolSummary: contentText(part.state.content, 2000, locale),
        toolDetail:
          part.state.outputPaths && part.state.outputPaths.length > 0
            ? part.state.outputPaths.join("\n")
            : undefined
      };
    }
    case "error":
      return {
        ...base,
        toolStatus: "failed",
        toolError: part.state.error.message,
        toolSummary: contentText(part.state.content, 2000, locale)
      };
  }
}

/**
 * Compaction entry (server 2.4.3: `status` running|completed|failed,
 * `summary`, `error` – the SDK 1.19.6 type knows neither status nor error).
 */
function compactionToView(sessionID: string, m: SessionMessageCompaction): ChatMessageView {
  const raw = m as unknown as Record<string, unknown>;
  const status =
    raw.status === "running" || raw.status === "failed" ? raw.status : ("completed" as const);
  const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
  const err = typeof raw.error === "object" && raw.error !== null ? raw.error : undefined;
  const errMsg =
    err && typeof (err as { message?: unknown }).message === "string"
      ? (err as { message: string }).message
      : undefined;
  return {
    id: m.id,
    sessionID,
    role: "system",
    timestamp: m.time.created,
    text: summary,
    compaction: {
      status,
      reason: m.reason === "auto" ? "auto" : "manual",
      summary,
      ...(status === "failed" && errMsg ? { error: errMsg } : {})
    }
  };
}
