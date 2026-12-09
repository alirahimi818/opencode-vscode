import { describe, expect, it } from "vitest";
import type { SessionMessage } from "@opencode-ai/sdk/v2/types";
import { questionAnswersOf, questionsOf, withAnswers } from "../../src/chat/agentParts";
import { messagesToViews } from "../../src/chat/history";
import { toChatEvent } from "../../src/chat/chatEvent";
import { createChatSessionState, messagesOf, reduceChatEvent } from "../../src/chat/chatState";

/** `question` tool input as the server records it (live data, 2.4.x). */
const INPUT = {
  questions: [
    {
      question: "Where should the fix go?",
      header: "Where to fix",
      options: [
        { label: "Carmazoon side (Recommended)", description: "Raise the modal z-index" },
        { label: "ARI site side", description: "Lower the header z-index" }
      ]
    },
    { question: "Which tests?", options: [{ label: "Unit" }, { label: "E2E" }], multiple: true }
  ]
};

describe("question tool parsing", () => {
  it("reads questions, headers, options and the multi-select flag", () => {
    expect(questionsOf("question", INPUT)).toEqual([
      {
        question: "Where should the fix go?",
        header: "Where to fix",
        options: [
          { label: "Carmazoon side (Recommended)", description: "Raise the modal z-index" },
          { label: "ARI site side", description: "Lower the header z-index" }
        ]
      },
      {
        question: "Which tests?",
        options: [{ label: "Unit" }, { label: "E2E" }],
        multiple: true
      }
    ]);
  });

  it("ignores other tools and unusable input", () => {
    expect(questionsOf("edit", INPUT)).toBeUndefined();
    expect(questionsOf("question", {})).toBeUndefined();
    expect(questionsOf("question", { questions: [{ options: [] }] })).toBeUndefined();
  });

  it("reads answers from metadata and merges them by index", () => {
    const answers = questionAnswersOf({ answers: [["ARI site side"], ["Unit", "E2E", 3]] });
    expect(answers).toEqual([["ARI site side"], ["Unit", "E2E"]]);
    expect(questionAnswersOf({ truncated: false })).toBeUndefined();
    const merged = withAnswers(questionsOf("question", INPUT)!, answers);
    expect(merged.map((q) => q.answers)).toEqual([["ARI site side"], ["Unit", "E2E"]]);
  });
});

describe("question tool in history and live", () => {
  it("history: a completed question call carries questions with answers", () => {
    const msgs = [
      {
        id: "a1",
        time: { created: 1 },
        type: "assistant",
        agent: "build",
        content: [
          {
            type: "tool",
            id: "t1",
            name: "question",
            state: {
              status: "completed",
              input: INPUT,
              content: [{ type: "text", text: "User has answered your questions: …" }],
              metadata: { answers: [["Carmazoon side (Recommended)"], ["Only smoke tests"]] }
            }
          }
        ]
      }
    ] as unknown as SessionMessage[];
    const part = messagesToViews("s", msgs)[0]!.parts![0]!;
    expect(part.toolStatus).toBe("success");
    expect(part.questions?.map((q) => q.answers)).toEqual([
      ["Carmazoon side (Recommended)"],
      ["Only smoke tests"]
    ]);
  });

  it("live: toolCalled sets the questions, toolSuccess adds the answers", () => {
    const ev = (type: string, data: Record<string, unknown>) =>
      toChatEvent({ id: "e", type, created: 1, data } as unknown as Parameters<
        typeof toChatEvent
      >[0])!;
    const base = { sessionID: "s", assistantMessageID: "a1", callID: "c1" };
    let st = createChatSessionState("s");
    for (const e of [
      ev("session.tool.input.started", { ...base, name: "question" }),
      ev("session.tool.called", { ...base, tool: "question", input: INPUT }),
      ev("session.tool.success", {
        ...base,
        content: [{ type: "text", text: "User has answered your questions: …" }],
        metadata: { answers: [["ARI site side"], ["Unit"]], truncated: false }
      })
    ]) {
      st = reduceChatEvent(st, e).state;
    }
    const part = messagesOf(st)[0]!.parts![0]!;
    expect(part.toolStatus).toBe("success");
    expect(part.questions?.[0]?.question).toBe("Where should the fix go?");
    expect(part.questions?.map((q) => q.answers)).toEqual([["ARI site side"], ["Unit"]]);
  });
});
