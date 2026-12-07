/**
 * Unit tests for the follow-up suggestion helpers (src/chat/suggestions.ts):
 * meta-prompt building, reply normalization and extracting the last
 * assistant text from a session state.
 */
import { describe, expect, it } from "vitest";
import type { ChatMessageView } from "../../src/protocol";
import { createChatSessionState, type ChatSessionState } from "../../src/chat/chatState";
import {
  SUGGESTION_AGENT,
  buildSuggestionPrompt,
  extractSuggestionText,
  normalizeSuggestion
} from "../../src/chat/suggestions";

function assistantText(
  id: string,
  text: string,
  over: Partial<ChatMessageView> = {}
): ChatMessageView {
  return {
    id,
    sessionID: "ses",
    role: "assistant",
    timestamp: 0,
    parts: [{ id: `${id}-t`, kind: "text", text }],
    ...over
  };
}

function stateWith(...messages: ChatMessageView[]): ChatSessionState {
  const state = createChatSessionState("ses");
  for (const m of messages) {
    state.messageOrder.push(m.id);
    state.messages.set(m.id, m);
  }
  return state;
}

describe("SUGGESTION_AGENT", () => {
  it("uses the tiny-context title agent", () => {
    expect(SUGGESTION_AGENT).toBe("title");
  });
});

describe("buildSuggestionPrompt", () => {
  it("contains both sides of the last exchange", () => {
    const p = buildSuggestionPrompt({
      user: "Add a login page",
      assistant: "Done, it is in src/login.ts."
    });
    expect(p).toContain("Add a login page");
    expect(p).toContain("Done, it is in src/login.ts.");
    expect(p).toMatch(/User:/);
    expect(p).toMatch(/Assistant:/);
  });

  it("carries the no-tools / one-line / same-language constraints", () => {
    const p = buildSuggestionPrompt({ user: "u", assistant: "a" });
    expect(p).toMatch(/ONLY the suggested prompt/i);
    expect(p).toMatch(/Do not use any tools/i);
    expect(p).toMatch(/same language/i);
  });

  it("truncates very long sides and keeps the structure", () => {
    const long = "x".repeat(5000);
    const p = buildSuggestionPrompt({ user: long, assistant: "short answer" });
    expect(p).toContain("… [truncated]");
    expect(p).toContain("short answer");
    // The raw 5000-char blob must not survive.
    expect(p).not.toContain(long);
  });

  it("handles an empty user side", () => {
    const p = buildSuggestionPrompt({ user: "", assistant: "here you go" });
    expect(p).toContain("here you go");
    expect(p).toMatch(/User:/);
  });
});

describe("normalizeSuggestion", () => {
  it("returns the clean one-liner as-is", () => {
    expect(normalizeSuggestion("Refactor the login flow to use hooks")).toBe(
      "Refactor the login flow to use hooks"
    );
  });

  it.each([
    ["", "empty"],
    ["   ", "whitespace only"],
    ["\n\n", "newlines only"]
  ])("empty input (%s) → empty string", (input) => {
    expect(normalizeSuggestion(input)).toBe("");
  });

  it("strips code fences", () => {
    expect(normalizeSuggestion("```text\nMake the toggle respect dark mode\n```")).toBe(
      "Make the toggle respect dark mode"
    );
    expect(normalizeSuggestion("```\nAdd tests for the parser\n```")).toBe(
      "Add tests for the parser"
    );
  });

  it("keeps only the first line (explanation dropped)", () => {
    expect(normalizeSuggestion("Run the test suite\n\nThat should cover it.")).toBe(
      "Run the test suite"
    );
  });

  it("strips a leading list marker", () => {
    expect(normalizeSuggestion("1. Add unit tests")).toBe("Add unit tests");
    expect(normalizeSuggestion("- Add unit tests")).toBe("Add unit tests");
    expect(normalizeSuggestion("• Add unit tests")).toBe("Add unit tests");
    expect(normalizeSuggestion("* Add unit tests")).toBe("Add unit tests");
  });

  it("strips a leading label", () => {
    expect(normalizeSuggestion("Suggestion: Add unit tests")).toBe("Add unit tests");
    expect(normalizeSuggestion("Next prompt: Add unit tests")).toBe("Add unit tests");
    expect(normalizeSuggestion("Suggested follow-up prompt: Add unit tests")).toBe(
      "Add unit tests"
    );
    expect(normalizeSuggestion("suggested prompt: Add unit tests")).toBe("Add unit tests");
    expect(normalizeSuggestion("Next step: Add unit tests")).toBe("Add unit tests");
  });

  it("strips surrounding quotes (ASCII and typographic)", () => {
    expect(normalizeSuggestion('"Add unit tests"')).toBe("Add unit tests");
    expect(normalizeSuggestion("“Add unit tests”")).toBe("Add unit tests");
    expect(normalizeSuggestion("'Add unit tests'")).toBe("Add unit tests");
    expect(normalizeSuggestion("‘Add unit tests’")).toBe("Add unit tests");
  });

  it("leaves a single unmatched quote intact", () => {
    expect(normalizeSuggestion("What's the plan?")).toBe("What's the plan?");
  });

  it("caps the length at 300 characters", () => {
    const long = "w".repeat(500);
    const out = normalizeSuggestion(long);
    expect(out.length).toBe(300);
    expect(out).toBe("w".repeat(300));
  });

  it("combines fence + label + quotes", () => {
    expect(
      normalizeSuggestion('```text\nSuggestion: "Make the parser streaming-friendly"\n```')
    ).toBe("Make the parser streaming-friendly");
  });
});

describe("extractSuggestionText", () => {
  it("returns the last assistant text", () => {
    const state = stateWith(
      { id: "m1", sessionID: "ses", role: "user", timestamp: 0, text: "hello" },
      assistantText("m2", "first reply"),
      assistantText("m3", "last reply")
    );
    expect(extractSuggestionText(state)).toBe("last reply");
  });

  it("skips non-assistant and empty messages", () => {
    const state = stateWith(
      assistantText("m1", "real reply"),
      { id: "m2", sessionID: "ses", role: "user", timestamp: 0, text: "hi" },
      assistantText("m3", "", { parts: [] })
    );
    expect(extractSuggestionText(state)).toBe("real reply");
  });

  it("joins multiple text parts of the last assistant message", () => {
    const state = stateWith(
      assistantText("m1", "part one", {
        parts: [
          { id: "m1-a", kind: "text", text: "part one" },
          { id: "m1-b", kind: "text", text: "part two" }
        ]
      })
    );
    expect(extractSuggestionText(state)).toBe("part one\n\npart two");
  });

  it("ignores reasoning parts", () => {
    const state = stateWith(
      assistantText("m1", "visible", {
        parts: [
          { id: "m1-r", kind: "reasoning", text: "thinking out loud" },
          { id: "m1-t", kind: "text", text: "visible" }
        ]
      })
    );
    expect(extractSuggestionText(state)).toBe("visible");
  });

  it("returns empty for an empty state", () => {
    expect(extractSuggestionText(createChatSessionState("ses"))).toBe("");
  });

  it("returns empty when there is no assistant message", () => {
    const state = stateWith({ id: "m1", sessionID: "ses", role: "user", timestamp: 0, text: "hi" });
    expect(extractSuggestionText(state)).toBe("");
  });
});
