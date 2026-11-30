/** Wandert Server-Historie (SessionMessage[]) in anzeigbare ChatMessageView-Objekte. */
import type {
  SessionMessage,
  SessionMessageAssistant,
  SessionMessageAssistantTool
} from "@opencode-ai/sdk/v2/types";
import type { ChatMessageView, ChatPart } from "../protocol";
import { formatModelRef } from "../modelref";
import { type Locale } from "../i18n";
import { contentText, truncateText } from "./chatEvent";
import { filesToAttachments, summarizeToolInput } from "./chatState";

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
      case "system":
      case "synthetic": {
        out.push({ id: m.id, sessionID, role: "system", timestamp: m.time.created, text: m.text });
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
      default:
        // agent-switched / model-switched / compaction: nicht anzeigen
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
  switch (part.state.status) {
    case "pending":
      return { ...base, toolStatus: "running", toolDetail: truncateText(part.state.input, 2000) };
    case "running":
      return {
        ...base,
        toolStatus: "running",
        toolDetail: truncateText(summarizeToolInput(part.state.input), 2000)
      };
    case "completed":
      return {
        ...base,
        toolStatus: "success",
        toolSummary: contentText(part.state.content, 2000, locale),
        toolDetail:
          part.state.outputPaths && part.state.outputPaths.length > 0
            ? part.state.outputPaths.join("\n")
            : undefined
      };
    case "error":
      return {
        ...base,
        toolStatus: "failed",
        toolError: part.state.error.message,
        toolSummary: contentText(part.state.content, 2000, locale)
      };
  }
}
