import { describe, expect, it } from "vitest";
import type {
  SessionMessage,
  SessionMessageAssistant,
  SessionMessageShell,
  SessionMessageUser
} from "@opencode-ai/sdk/v2/types";
import { messagesToViews } from "../../src/chat/history";

const userMsg = (over: Partial<SessionMessageUser> = {}): SessionMessage => ({
  id: "u1",
  time: { created: 100 },
  text: "Hallo",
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
  it("mappt User-Nachricht mit Datei- und Auswahl-Anhaengte", () => {
    const views = messagesToViews("s", [
      userMsg({
        files: [
          { uri: "file:///w/a.ts", name: "a.ts", mime: "text/typescript" },
          {
            uri: "file:///w/b.ts",
            mime: "text/typescript",
            source: { start: 1, end: 9, text: "auswahl" }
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
        text: "Hallo",
        attachments: [
          { id: "file:file:///w/a.ts", kind: "file", label: "a.ts", uri: "file:///w/a.ts" },
          {
            id: "sel:file:///w/b.ts:1:9",
            kind: "selection",
            label: "b.ts",
            uri: "file:///w/b.ts",
            start: 1,
            end: 9,
            text: "auswahl"
          }
        ]
      }
    ]);
  });

  it("mappt Assistant-Text und Reasoning", () => {
    const views = messagesToViews("s", [
      assistantMsg({
        content: [
          { type: "reasoning", id: "r1", text: "Nachdenken" },
          { type: "text", id: "t1", text: "Antwort" },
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
      { id: "r1", kind: "reasoning", text: "Nachdenken" },
      { id: "t1", kind: "text", text: "Antwort" },
      { id: "unknown", kind: "text", text: "" }
    ]);
  });

  it("mappt Tool-Status pending (Input als String) und running", () => {
    const views = messagesToViews("s", [
      assistantMsg({
        content: [
          {
            type: "tool",
            id: "t1",
            name: "read",
            state: { status: "pending", input: "roher input" },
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
      toolDetail: "roher input"
    });
    expect(parts[1]).toMatchObject({
      id: "t2",
      kind: "tool",
      toolName: "bash",
      toolStatus: "running",
      toolDetail: "ls -la"
    });
  });

  it("mappt Tool-Status completed und error", () => {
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
              content: [{ type: "text", text: "42 Zeilen geschrieben" }],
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
              content: [{ type: "text", text: "Teiloutput" }],
              structured: {},
              error: { type: "unknown", message: "Zufall" }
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
      toolSummary: "42 Zeilen geschrieben",
      toolDetail: "/w/x.ts"
    });
    expect(parts[1]).toMatchObject({
      id: "t2",
      toolStatus: "failed",
      toolError: "Zufall",
      toolSummary: "Teiloutput"
    });
  });

  it("mappt System- und Synthetic-Nachrichten als system-Rolle", () => {
    const views = messagesToViews("s", [
      { id: "sys", time: { created: 5 }, type: "system", text: "Sys" },
      { id: "syn", time: { created: 6 }, sessionID: "s", text: "Syn", type: "synthetic" }
    ]);
    expect(views).toEqual([
      { id: "sys", sessionID: "s", role: "system", timestamp: 5, text: "Sys" },
      { id: "syn", sessionID: "s", role: "system", timestamp: 6, text: "Syn" }
    ]);
  });

  it("mappt Shell-Nachrichten und kuerzt sehr langen Output", () => {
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

  it("sprueft agent-switched, model-switched und compaction ueber", () => {
    const views = messagesToViews("s", [
      { id: "as", time: { created: 1 }, type: "agent-switched", agent: "plan" },
      {
        id: "ms",
        time: { created: 2 },
        type: "model-switched",
        model: { id: "m", providerID: "p" }
      },
      {
        id: "cp",
        time: { created: 3 },
        type: "compaction",
        reason: "auto",
        summary: "s",
        recent: "r"
      }
    ]);
    expect(views).toEqual([]);
  });

  it("mappt Assistant-Fehler mit retryable=false", () => {
    const views = messagesToViews("s", [
      assistantMsg({ error: { type: "unknown", message: "Kaputt" } })
    ]);
    expect(views[0]?.error).toEqual({ message: "Kaputt", retryable: false });
  });
});
