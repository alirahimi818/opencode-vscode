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
  it("explicitly selected model determines the context window", () => {
    expect(usageFor(msgs, { id: "small", providerID: "twos" }, MODELS)).toMatchObject({
      contextUsed: 29000,
      contextTotal: 32768
    });
  });

  it("without a model choice (server default): model of the last reply (with variant)", () => {
    expect(usageFor(msgs, null, MODELS)).toEqual({
      contextUsed: 29000,
      contextTotal: 262144,
      sessionTokens: 29150,
      sessionCost: 0.01
    });
  });

  it("unknown selected model → also falls back to the session", () => {
    expect(usageFor(msgs, { id: "weg", providerID: "x" }, MODELS).contextTotal).toBe(262144);
  });

  it("without any match the window stays unknown", () => {
    expect(usageFor(msgs, null, []).contextTotal).toBeUndefined();
  });

  it("server totals raise tokens/cost (title generation), never lower them", () => {
    expect(usageFor(msgs, null, MODELS, { cost: 0.03, tokens: 40000 })).toMatchObject({
      sessionTokens: 40000,
      sessionCost: 0.03
    });
    // Stale totals (older than the messages) do not shrink the live sums.
    expect(usageFor(msgs, null, MODELS, { cost: 0.001, tokens: 10 })).toMatchObject({
      sessionTokens: 29150,
      sessionCost: 0.01
    });
  });
});
