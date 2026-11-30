/**
 * Gemeinsame Nutzungsberechnung für Kontextring und Session-Usage-Zeile.
 * Wird von der Extension (Snapshot im chatState) UND vom Webview (live
 * nach jeder Nachrichtenänderung) verwendet – dieselbe Funktion, damit
 * beide stets dieselben Werte zeigen (vscode-frei, wie i18n).
 */
import type { ChatMessageView, ChatUsage, ModelChoice, ModelRef } from "./protocol";

/**
 * Der aktive Kontext entspricht den Input-Tokens der letzten
 * Assistant-Nachricht (der vom Server im letzten Schritt tatsächlich
 * belegte Kontext); das Kontextfenster des gewählten Modells kommt aus
 * dem Modell-Katalog (kann fehlen). Die Session-Summen laufen über alle
 * Nachrichten (Tokens + Kosten).
 */
export function usageFor(
  messages: ChatMessageView[],
  modelRef: ModelRef | null,
  models: ModelChoice[]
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
  const choice = modelRef
    ? models.find((c) => c.ref.id === modelRef.id && c.ref.providerID === modelRef.providerID)
    : undefined;
  return {
    contextUsed,
    contextTotal: choice?.context,
    sessionTokens,
    sessionCost
  };
}
