import { describe, expect, it } from "vitest";
import type {
  SessionMessage,
  SessionMessageAssistant,
  SessionMessageShell,
  SessionMessageUser
} from "@opencode-ai/sdk/v2/types";
import { inboxToViews, messagesToViews } from "../../src/chat/history";

const userMsg = (over: Partial<SessionMessageUser> = {}): SessionMessage => ({
  id: "u1",
  time: { created: 100 },
  text: "Hello",
  type: "user",
  ...over
});

const assistantMsg = (over: Partial<SessionMessageAssistant> = {}): SessionMessage => ({
  id: "a1",
  time: { created: 200 },
  type: "assistant",
  agent: "build",
  model: { id: "gpt", providerID: "openai" },
  content: [],
  ...over
});

describe("messagesToViews", () => {
  it("maps a user message with file and selection attachments", () => {
    const views = messagesToViews("s", [
      userMsg({
        files: [
          { uri: "file:///w/a.ts", name: "a.ts", mime: "text/typescript" },
          {
            uri: "file:///w/b.ts",
            mime: "text/typescript",
            source: { start: 1, end: 9, text: "selection" }
          }
        ]
      })
    ]);
    expect(views).toEqual([
      {
        id: "u1",
        sessionID: "s",
        role: "user",
        timestamp: 100,
        text: "Hello",
        attachments: [
          { id: "file:file:///w/a.ts", kind: "file", label: "a.ts", uri: "file:///w/a.ts" },
          {
            id: "sel:file:///w/b.ts:1:9",
            kind: "selection",
            label: "b.ts",
            uri: "file:///w/b.ts",
            start: 1,
            end: 9,
            text: "selection"
          }
        ]
      }
    ]);
  });

  it("maps assistant text and reasoning", () => {
    const views = messagesToViews("s", [
      assistantMsg({
        content: [
          { type: "reasoning", id: "r1", text: "Thinking" },
          { type: "text", id: "t1", text: "Answer" },
          { type: "unknown-art" as never, id: "x", text: "?" as never }
        ],
        finish: "stop",
        cost: 0.5,
        tokens: { input: 10, output: 20, reasoning: 3, cache: { read: 1, write: 2 } }
      })
    ]);
    const v = views[0];
    expect(v?.role).toBe("assistant");
    expect(v?.model).toBe("openai/gpt");
    expect(v?.agent).toBe("build");
    expect(v?.finish).toBe("stop");
    expect(v?.cost).toBe(0.5);
    expect(v?.tokens).toEqual({ input: 10, output: 20, reasoning: 3 });
    expect(v?.parts).toEqual([
      { id: "r1", kind: "reasoning", text: "Thinking" },
      { id: "t1", kind: "text", text: "Answer" },
      { id: "unknown", kind: "text", text: "" }
    ]);
  });

  it("maps tool status pending (input as string) and running", () => {
    const views = messagesToViews("s", [
      assistantMsg({
        content: [
          {
            type: "tool",
            id: "t1",
            name: "read",
            state: { status: "pending", input: "raw input" },
            time: { created: 1 }
          },
          {
            type: "tool",
            id: "t2",
            name: "bash",
            state: {
              status: "running",
              input: { command: "ls -la" },
              structured: {},
              content: []
            },
            time: { created: 1 }
          }
        ]
      })
    ]);
    const parts = views[0]?.parts ?? [];
    expect(parts[0]).toMatchObject({
      id: "t1",
      kind: "tool",
      toolName: "read",
      toolStatus: "running",
      toolDetail: "raw input"
    });
    expect(parts[1]).toMatchObject({
      id: "t2",
      kind: "tool",
      toolName: "bash",
      toolStatus: "running",
      toolDetail: "ls -la"
    });
  });

  it("maps tool status completed and error", () => {
    const views = messagesToViews("s", [
      assistantMsg({
        content: [
          {
            type: "tool",
            id: "t1",
            name: "write",
            state: {
              status: "completed",
              input: {},
              content: [{ type: "text", text: "42 lines written" }],
              outputPaths: ["/w/x.ts"],
              structured: {}
            },
            time: { created: 1 }
          },
          {
            type: "tool",
            id: "t2",
            name: "bash",
            state: {
              status: "error",
              input: {},
              content: [{ type: "text", text: "partial output" }],
              structured: {},
              error: { type: "unknown", message: "Random" }
            },
            time: { created: 1 }
          }
        ]
      })
    ]);
    const parts = views[0]?.parts ?? [];
    expect(parts[0]).toMatchObject({
      id: "t1",
      toolStatus: "success",
      toolSummary: "42 lines written",
      toolDetail: "/w/x.ts"
    });
    expect(parts[1]).toMatchObject({
      id: "t2",
      toolStatus: "failed",
      toolError: "Random",
      toolSummary: "partial output"
    });
  });

  it("maps system and synthetic messages to the system role", () => {
    const views = messagesToViews("s", [
      { id: "sys", time: { created: 5 }, type: "system", text: "Sys" },
      { id: "syn", time: { created: 6 }, sessionID: "s", text: "Syn", type: "synthetic" }
    ]);
    expect(views).toEqual([
      { id: "sys", sessionID: "s", role: "system", timestamp: 5, text: "Sys" },
      { id: "syn", sessionID: "s", role: "system", timestamp: 6, text: "Syn" }
    ]);
  });

  it("maps shell messages and truncates very long output", () => {
    const shell: SessionMessageShell = {
      id: "sh",
      time: { created: 7 },
      type: "shell",
      callID: "c9",
      command: "ls",
      output: "x".repeat(20000)
    };
    const views = messagesToViews("s", [shell]);
    const part = views[0]?.parts?.[0];
    expect(part?.kind).toBe("shell");
    expect(part?.command).toBe("ls");
    expect(part?.output?.length).toBe(10000);
  });

  it("skips agent-switched and model-switched", () => {
    const views = messagesToViews("s", [
      { id: "as", time: { created: 1 }, type: "agent-switched", agent: "plan" },
      {
        id: "ms",
        time: { created: 2 },
        type: "model-switched",
        model: { id: "m", providerID: "p" }
      }
    ]);
    expect(views).toEqual([]);
  });

  it("maps compaction entries (server 2.4.3: completed / failed / running)", () => {
    const views = messagesToViews("s", [
      {
        id: "cp1",
        time: { created: 3 },
        type: "compaction",
        status: "completed",
        reason: "manual",
        summary: "\n\n## Objective\n- x"
      },
      {
        id: "cp2",
        time: { created: 4 },
        type: "compaction",
        status: "failed",
        reason: "auto",
        error: { type: "compaction.unavailable", message: "Nothing to compact yet" }
      },
      {
        id: "cp3",
        time: { created: 5 },
        type: "compaction",
        status: "running",
        reason: "auto",
        summary: ""
      }
    ] as unknown as Parameters<typeof messagesToViews>[1]);
    expect(views).toEqual([
      {
        id: "cp1",
        sessionID: "s",
        role: "system",
        timestamp: 3,
        text: "## Objective\n- x",
        compaction: { status: "completed", reason: "manual", summary: "## Objective\n- x" }
      },
      {
        id: "cp2",
        sessionID: "s",
        role: "system",
        timestamp: 4,
        text: "",
        compaction: {
          status: "failed",
          reason: "auto",
          summary: "",
          error: "Nothing to compact yet"
        }
      },
      {
        id: "cp3",
        sessionID: "s",
        role: "system",
        timestamp: 5,
        text: "",
        compaction: { status: "running", reason: "auto", summary: "" }
      }
    ]);
  });

  it("maps assistant errors with retryable=false", () => {
    const views = messagesToViews("s", [
      assistantMsg({ error: { type: "unknown", message: "Broken" } })
    ]);
    expect(views[0]?.error).toEqual({ message: "Broken", retryable: false });
  });
});

describe("inboxToViews", () => {
  it("waiting user items become queued views (oldest first); others are skipped", () => {
    const body = {
      data: [
        {
          id: "msg_b",
          sessionID: "s",
          type: "user",
          delivery: "queue",
          payload: { text: "second" },
          time: { created: 20 }
        },
        {
          id: "msg_a",
          sessionID: "s",
          type: "user",
          delivery: "steer",
          payload: { text: "first", files: [{ uri: "file:///w/a.ts", name: "a.ts" }] },
          time: { created: 10 }
        },
        { id: "msg_s", type: "synthetic", delivery: "steer", payload: { text: "x" } },
        { type: "user", payload: { text: "no id" } }
      ]
    };
    const views = inboxToViews("s", body, "en");
    expect(views.map((v) => [v.id, v.queued, v.text])).toEqual([
      ["msg_a", "steer", "first"],
      ["msg_b", "queue", "second"]
    ]);
    expect(views[0]!.attachments).toHaveLength(1);
    expect(views[0]!.role).toBe("user");
  });

  it("tolerates broken bodies", () => {
    expect(inboxToViews("s", null, "en")).toEqual([]);
    expect(inboxToViews("s", { data: {} }, "en")).toEqual([]);
  });
});
