/**
 * Shared usage calculation for the context ring and the session usage line.
 * Used by the extension (snapshot in chatState) AND the webview (live after
 * every message change) so both always show the same values (vscode-free,
 * like i18n).
 */
import type { ChatMessageView, ChatUsage, ModelChoice, ModelRef, SessionTotals } from "./protocol";
import { parseModelRef } from "./modelref";

/**
 * The active context equals the input tokens of the last assistant message
 * (the context the server actually used in the last step); the selected
 * model's context window comes from the model catalog (may be missing).
 * Session totals cover all messages (tokens + cost).
 */
export function usageFor(
  messages: ChatMessageView[],
  modelRef: ModelRef | null,
  models: ModelChoice[],
  totals?: SessionTotals
): ChatUsage {
  let contextUsed = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && m.role === "assistant" && m.tokens) {
      contextUsed = m.tokens.input;
      break;
    }
  }
  let sessionTokens = 0;
  let sessionCost = 0;
  for (const m of messages) {
    if (m.tokens) sessionTokens += m.tokens.input + m.tokens.output + m.tokens.reasoning;
    sessionCost += m.cost ?? 0;
  }
  const find = (
    ref: { id: string; providerID: string } | null | undefined
  ): ModelChoice | undefined =>
    ref
      ? models.find((c) => c.ref.id === ref.id && c.ref.providerID === ref.providerID)
      : undefined;
  // Without an explicit model (server default) or with an unknown model: use
  // the last assistant message's model – otherwise the context window would
  // stay "unknown" although the session knows its model.
  let choice = find(modelRef);
  for (let i = messages.length - 1; !choice && i >= 0; i--) {
    const m = messages[i];
    if (m && m.role === "assistant" && m.model) choice = find(parseModelRef(m.model));
  }
  // Server totals (`session.usage.updated` / Session.Info) also count title
  // generation and compaction, which no message carries – the larger value
  // wins (messages may be ahead while a step is still streaming).
  return {
    contextUsed,
    contextTotal: choice?.context,
    sessionTokens: Math.max(sessionTokens, totals?.tokens ?? 0),
    sessionCost: Math.max(sessionCost, totals?.cost ?? 0)
  };
}
