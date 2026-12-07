/**
 * Suggested follow-up prompts ("suggested next prompt").
 *
 * After the agent's final reply the extension asks a throwaway ("scratch")
 * session for one short follow-up prompt; the suggestion then shows up as a
 * placeholder in the composer, which the user accepts with Tab.
 *
 * Wire details (live verified, server 2.4.3):
 * - The v2 flat prompt body accepts `text`/`files`/`agents`/`delivery`
 *   only – `system` and `tools` in the body are silently ignored (identical
 *   input tokens with and without `system`; the model answered the user text
 *   over a conflicting system and called a shell tool despite
 *   `tools: {}`). Hence the "no tools" instruction lives in the prompt text.
 * - The built-in `title` agent (session titles) answers "no tools, one short
 *   reply" prompts without tool calls and with a tiny base context
 *   (~650 input tokens vs ~9.7k for the default `build` agent).
 * - Session create takes `{ model: { providerID, id }, agent }`;
 *   `DELETE /api/session/{id}` → 204.
 */
import type { ChatSessionState } from "./chatState";

/** Built-in agent used for the scratch session (small context, no tools). */
export const SUGGESTION_AGENT = "title";

/** Max characters per side of the last exchange in the meta prompt. */
const MAX_SIDE_CHARS = 4000;

/** Max length of the suggestion (it renders as a composer placeholder). */
const MAX_SUGGESTION_CHARS = 300;

export interface SuggestionExchange {
  /** Text of the last user message. */
  user: string;
  /** Text of the last assistant reply. */
  assistant: string;
}

function truncateSide(text: string): string {
  if (text.length <= MAX_SIDE_CHARS) return text;
  return text.slice(0, MAX_SIDE_CHARS).trimEnd() + "\n… [truncated]";
}

/**
 * Meta prompt for the scratch session. All instructions are in `text`:
 * the server ignores `system`/`tools` in the prompt body (live verified),
 * so the reply has to be constrained by the text alone.
 */
export function buildSuggestionPrompt(exchange: SuggestionExchange): string {
  return [
    "You are a helpful assistant. A user is chatting with a coding agent.",
    "Based on the last exchange below, suggest exactly one short follow-up",
    "prompt that the user would most likely want to send next.",
    "",
    "Rules:",
    "- Reply with ONLY the suggested prompt text.",
    "- No quotes, no numbering, no labels, no explanation.",
    "- One sentence, keep it short (ideally fewer than 20 words).",
    "- Do not use any tools. Do not run commands. Do not read or modify files.",
    "- Write the suggestion in the same language as the conversation.",
    "",
    "Last exchange:",
    "User:",
    truncateSide(exchange.user),
    "",
    "Assistant:",
    truncateSide(exchange.assistant)
  ].join("\n");
}

/**
 * Normalizes the raw scratch reply into the suggestion text: fences,
 * first line only, leading list markers/labels and surrounding quotes
 * are stripped; the result is capped at MAX_SUGGESTION_CHARS.
 * Empty string = no suggestion.
 */
export function normalizeSuggestion(raw: string): string {
  let out = (raw ?? "").trim();
  if (out.length === 0) return "";
  // Code fences the model sometimes wraps the reply in.
  out = out.replace(/^```[A-Za-z]*\s*\r?\n?/, "").replace(/\r?\n?```\s*$/, "");
  out = out.trim();
  // First line only; anything after a newline is explanation.
  const firstLine = out.split(/\r?\n/)[0];
  out = (firstLine ?? "").trim();
  // Leading list marker ("1.", "2)", "-", "•", "*").
  out = out.replace(/^(\d+[.)]|[-•*])\s+/, "");
  // Leading label ("Suggestion:", "Next prompt:", …).
  out = out.replace(
    /^(?:suggested?\s+(?:follow[\s-]?up\s+)?prompt|next\s+prompt|suggestion|next\s+step)\s*:\s*/i,
    ""
  );
  // Surrounding quotes (ASCII and typographic).
  const first = out.charAt(0);
  const last = out.charAt(out.length - 1);
  if (
    out.length >= 2 &&
    ((first === '"' && last === '"') ||
      (first === "“" && last === "”") ||
      (first === "'" && last === "'") ||
      (first === "‘" && last === "’"))
  ) {
    out = out.slice(1, -1).trim();
  }
  if (out.length > MAX_SUGGESTION_CHARS) out = out.slice(0, MAX_SUGGESTION_CHARS).trimEnd();
  return out;
}

/**
 * The last assistant reply text of the session state (text parts joined) –
 * for the scratch session this is the raw suggestion reply.
 */
export function extractSuggestionText(state: ChatSessionState): string {
  for (let i = state.messageOrder.length - 1; i >= 0; i--) {
    const id = state.messageOrder[i];
    const m = id ? state.messages.get(id) : undefined;
    if (!m || m.role !== "assistant") continue;
    const text = (m.parts ?? [])
      .filter((p) => p.kind === "text" && (p.text ?? "").length > 0)
      .map((p) => p.text)
      .join("\n\n");
    if (text.length > 0) return text;
  }
  return "";
}
