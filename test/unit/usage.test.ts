import { describe, expect, it } from "vitest";
import { usageFor } from "../../src/usage";
import type { ChatMessageView, ModelChoice } from "../../src/protocol";

const MODELS: ModelChoice[] = [
  { ref: { id: "qwen3.8-27b", providerID: "twos" }, label: "Qwen", context: 262144 },
  { ref: { id: "small", providerID: "twos" }, label: "Small", context: 32768 }
];

const msgs: ChatMessageView[] = [
  { id: "u1", sessionID: "s", role: "user", timestamp: 1, text: "hi" },
  {
    id: "a1",
    sessionID: "s",
    role: "assistant",
    timestamp: 2,
    model: "twos/qwen3.8-27b/default",
    tokens: { input: 29000, output: 100, reasoning: 50 },
    cost: 0.01
  }
];

describe("usageFor", () => {
  it("explizit gewähltes Modell bestimmt das Kontextfenster", () => {
    expect(usageFor(msgs, { id: "small", providerID: "twos" }, MODELS)).toMatchObject({
      contextUsed: 29000,
      contextTotal: 32768
    });
  });

  it("ohne Modellwahl (Server-Standard): Modell der letzten Antwort (mit Variante)", () => {
    expect(usageFor(msgs, null, MODELS)).toEqual({
      contextUsed: 29000,
      contextTotal: 262144,
      sessionTokens: 29150,
      sessionCost: 0.01
    });
  });

  it("unbekanntes gewähltes Modell → ebenfalls Rückfall auf die Session", () => {
    expect(usageFor(msgs, { id: "weg", providerID: "x" }, MODELS).contextTotal).toBe(262144);
  });

  it("ganz ohne Treffer bleibt das Fenster unbekannt", () => {
    expect(usageFor(msgs, null, []).contextTotal).toBeUndefined();
  });
});
