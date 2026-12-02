import { describe, expect, it } from "vitest";
import type { ChatEvent } from "../../src/chat/chatEvent";
import {
  createChatSessionState,
  filesToAttachments,
  messagesOf,
  reduceChatEvent,
  summarizeToolInput,
  type ChatSessionState,
  type ReduceResult
} from "../../src/chat/chatState";
import type { ExtensionToWebview } from "../../src/protocol";

function apply(state: ChatSessionState, ...events: ChatEvent[]): ReduceResult {
  let st = state;
  const emitted: ExtensionToWebview[] = [];
  for (const ev of events) {
    const r = reduceChatEvent(st, ev);
    st = r.state;
    emitted.push(...r.emitted);
  }
  return { state: st, emitted };
}

function newSession(): ChatSessionState {
  return createChatSessionState("s");
}

const prompt = (messageID = "u1", text = "Hello", ts = 1000): ChatEvent => ({
  kind: "prompted",
  sessionID: "s",
  messageID,
  text,
  timestamp: ts
});

const stepStarted = (messageID = "a1", ts = 2000): ChatEvent => ({
  kind: "stepStarted",
  sessionID: "s",
  assistantMessageID: messageID,
  agent: "build",
  model: { id: "gpt", providerID: "openai" },
  timestamp: ts
});

const stepEnded = (messageID: string, cost: number, ts = 3000): ChatEvent => ({
  kind: "stepEnded",
  sessionID: "s",
  assistantMessageID: messageID,
  finish: "stop",
  cost,
  tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 0, write: 0 } },
  timestamp: ts
});

describe("chatState: prompt", () => {
  it("adds a user message with attachments", () => {
    const ev: ChatEvent = {
      kind: "prompted",
      sessionID: "s",
      messageID: "u1",
      text: "Look",
      files: [{ uri: "file:///w/a.ts", name: "a.ts", mime: "text/typescript" }],
      timestamp: 42
    };
    const { state, emitted } = apply(newSession(), ev);
    const msgs = messagesOf(state);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ id: "u1", role: "user", text: "Look", timestamp: 42 });
    expect(msgs[0]?.attachments).toEqual([
      { id: "file:file:///w/a.ts", kind: "file", label: "a.ts", uri: "file:///w/a.ts" }
    ]);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.type).toBe("messageAdded");
  });

  it("ignores a duplicate messageID", () => {
    const { state } = apply(newSession(), prompt("u1"), prompt("u1"));
    expect(messagesOf(state)).toHaveLength(1);
  });
});

describe("chatState: steps and streaming", () => {
  it("stepStarted creates a streaming assistant message and sets busy", () => {
    const { state, emitted } = apply(newSession(), stepStarted());
    expect(state.busy).toBe(true);
    expect(state.status).toBe("busy");
    const msg = state.messages.get("a1");
    expect(msg).toMatchObject({
      role: "assistant",
      streaming: true,
      model: "openai/gpt",
      agent: "build"
    });
    expect(emitted.map((e) => e.type)).toEqual(["messageAdded", "busyChanged"]);
  });

  it("stepStarted on an existing non-streaming message sets streaming", () => {
    const base = apply(newSession(), stepStarted("a1"), stepEnded("a1", 1), {
      kind: "idle",
      sessionID: "s"
    }).state;
    expect(base.messages.get("a1")?.streaming).toBe(false);
    const { state, emitted } = apply(base, stepStarted("a1", 5000));
    expect(state.messages.get("a1")?.streaming).toBe(true);
    expect(emitted.map((e) => e.type)).toContain("messageUpdated");
  });

  it("text lifecycle: started, delta, ended; ended replaces the text", () => {
    const { state, emitted } = apply(
      newSession(),
      stepStarted(),
      {
        kind: "textStarted",
        sessionID: "s",
        assistantMessageID: "a1",
        partID: "t1",
        timestamp: 2100
      },
      {
        kind: "textDelta",
        sessionID: "s",
        assistantMessageID: "a1",
        partID: "t1",
        delta: "Hello "
      },
      { kind: "textDelta", sessionID: "s", assistantMessageID: "a1", partID: "t1", delta: "world" },
      {
        kind: "textEnded",
        sessionID: "s",
        assistantMessageID: "a1",
        partID: "t1",
        text: "Hello world",
        timestamp: 2200
      }
    );
    const part = state.messages.get("a1")?.parts?.find((p) => p.id === "t1");
    expect(part).toMatchObject({ kind: "text", text: "Hello world", streaming: false });
    const deltas = emitted.filter((e) => e.type === "textDelta");
    expect(deltas.map((e) => (e as { delta: string }).delta)).toEqual(["Hello ", "world"]);
  });

  it("delta without prior started creates part and message", () => {
    const { state } = apply(newSession(), {
      kind: "textDelta",
      sessionID: "s",
      assistantMessageID: "a9",
      partID: "t9",
      delta: "Plotsch"
    });
    const part = state.messages.get("a9")?.parts?.find((p) => p.id === "t9");
    expect(part).toMatchObject({ kind: "text", text: "Plotsch", streaming: true });
  });

  it("reasoning parts work the same way and stay separate", () => {
    const { state } = apply(
      newSession(),
      stepStarted(),
      {
        kind: "reasoningStarted",
        sessionID: "s",
        assistantMessageID: "a1",
        partID: "r1",
        timestamp: 2100
      },
      {
        kind: "reasoningDelta",
        sessionID: "s",
        assistantMessageID: "a1",
        partID: "r1",
        delta: "Hm"
      },
      {
        kind: "reasoningEnded",
        sessionID: "s",
        assistantMessageID: "a1",
        partID: "r1",
        text: "Hm, good",
        timestamp: 2200
      }
    );
    const parts = state.messages.get("a1")?.parts ?? [];
    expect(parts.find((p) => p.id === "r1")).toMatchObject({
      kind: "reasoning",
      text: "Hm, good",
      streaming: false
    });
  });

  it("ended without a known part is a no-op", () => {
    const base = newSession();
    const { state } = apply(base, {
      kind: "textEnded",
      sessionID: "s",
      assistantMessageID: "a1",
      partID: "tX",
      text: "nothing",
      timestamp: 1
    });
    expect(state).toBe(base);
  });

  it("stepEnded accumulates cost and tokens across steps", () => {
    const { state } = apply(
      newSession(),
      stepStarted(),
      stepEnded("a1", 0.1),
      stepEnded("a1", 0.2, 4000)
    );
    const msg = state.messages.get("a1");
    expect(msg?.cost).toBeCloseTo(0.3);
    expect(msg?.tokens).toEqual({ input: 20, output: 10, reasoning: 2 });
    expect(msg?.finish).toBe("stop");
  });

  it("stepFailed marks the message as failed", () => {
    const { state, emitted } = apply(
      newSession(),
      stepStarted(),
      {
        kind: "textStarted",
        sessionID: "s",
        assistantMessageID: "a1",
        partID: "t1",
        timestamp: 2100
      },
      { kind: "textDelta", sessionID: "s", assistantMessageID: "a1", partID: "t1", delta: "x" },
      {
        kind: "stepFailed",
        sessionID: "s",
        assistantMessageID: "a1",
        message: "Broken",
        timestamp: 5000
      }
    );
    const msg = state.messages.get("a1");
    expect(msg?.streaming).toBe(false);
    expect(msg?.error).toEqual({ message: "Broken", retryable: true });
    expect(msg?.parts?.[0]?.streaming).toBe(false);
    expect(emitted.at(-1)?.type).toBe("messageUpdated");
    // A terminal error finalizes the session to idle (the server does not
    // always send an explicit idle event afterwards).
    expect(state.busy).toBe(false);
    expect(state.status).toBe("idle");
    expect(emitted).toContainEqual({
      type: "busyChanged",
      sessionID: "s",
      busy: false,
      status: "idle"
    });
  });
});

describe("chatState: idle and finalization", () => {
  it("idle ends streaming and resets busy", () => {
    const { state, emitted } = apply(
      newSession(),
      stepStarted(),
      {
        kind: "textStarted",
        sessionID: "s",
        assistantMessageID: "a1",
        partID: "t1",
        timestamp: 2100
      },
      { kind: "textDelta", sessionID: "s", assistantMessageID: "a1", partID: "t1", delta: "x" },
      { kind: "idle", sessionID: "s" }
    );
    expect(state.busy).toBe(false);
    expect(state.status).toBe("idle");
    expect(state.messages.get("a1")?.streaming).toBe(false);
    expect(state.messages.get("a1")?.parts?.[0]?.streaming).toBe(false);
    expect(emitted.map((e) => e.type)).toEqual([
      "messageAdded",
      "busyChanged",
      "partUpdated",
      "textDelta",
      "busyChanged",
      "messageUpdated"
    ]);
  });

  it("idle without an active run changes nothing", () => {
    const base = newSession();
    const { state, emitted } = apply(base, { kind: "idle", sessionID: "s" });
    expect(state).toBe(base);
    expect(emitted).toHaveLength(0);
  });

  it("busyStatus: unchanged status is a no-op", () => {
    const base = newSession();
    const { state } = apply(base, {
      kind: "busyStatus",
      sessionID: "s",
      status: { type: "busy" }
    });
    const { state: again } = apply(state, {
      kind: "busyStatus",
      sessionID: "s",
      status: { type: "busy" }
    });
    expect(again).toBe(state);
  });

  it("busyStatus retry shows status and sets busy", () => {
    const { state } = apply(newSession(), {
      kind: "busyStatus",
      sessionID: "s",
      status: { type: "retry", attempt: 2, message: "Zeit", next: 100 }
    });
    expect(state.busy).toBe(true);
    expect(state.status).toBe("retry");
  });
});

describe("chatState: errors", () => {
  it("MessageAbortedError creates no banner and no error mark", () => {
    const { state, emitted } = apply(
      newSession(),
      stepStarted(),
      { kind: "textDelta", sessionID: "s", assistantMessageID: "a1", partID: "t1", delta: "x" },
      {
        kind: "sessionError",
        sessionID: "s",
        name: "MessageAbortedError",
        message: "Aborted",
        retryable: false
      }
    );
    expect(state.messages.get("a1")?.error).toBeUndefined();
    expect(state.messages.get("a1")?.streaming).toBe(true);
    expect(emitted.some((e) => e.type === "errorBanner")).toBe(false);
    expect(emitted.some((e) => e.type === "messageUpdated")).toBe(false);
  });

  it("other errors mark the streaming message and send a banner", () => {
    const { state, emitted } = apply(
      newSession(),
      stepStarted(),
      { kind: "textDelta", sessionID: "s", assistantMessageID: "a1", partID: "t1", delta: "x" },
      {
        kind: "sessionError",
        name: "ApiError",
        message: "500",
        retryable: true
      }
    );
    expect(state.messages.get("a1")?.error).toEqual({ message: "500", retryable: true });
    expect(state.messages.get("a1")?.streaming).toBe(false);
    const banner = emitted.find((e) => e.type === "errorBanner");
    expect(banner).toMatchObject({
      type: "errorBanner",
      error: { code: "ApiError", message: "500" }
    });
    expect(state.busy).toBe(false);
    expect(state.status).toBe("idle");
  });

  it("errors of another session are ignored", () => {
    const base = newSession();
    const { state } = apply(base, {
      kind: "sessionError",
      sessionID: "other",
      name: "UnknownError",
      message: "no",
      retryable: false
    });
    expect(state).toBe(base);
  });

  it("error without message uses the fallback text", () => {
    const { state } = apply(newSession(), stepStarted(), {
      kind: "sessionError",
      name: "UnknownError",
      message: "",
      retryable: false
    });
    expect(state.messages.get("a1")?.error?.message).toBe("Unbekannter Serverfehler.");
  });

  it("retried shows retry status and a banner with the attempt number", () => {
    const { state, emitted } = apply(newSession(), {
      kind: "retried",
      sessionID: "s",
      attempt: 3,
      message: "Timeout",
      retryable: true
    });
    expect(state.status).toBe("retry");
    const banner = emitted.find((e) => e.type === "errorBanner");
    expect(banner).toMatchObject({
      type: "errorBanner",
      error: { code: "retry", message: "Server wiederholt den Versuch (Nr. 3): Timeout" }
    });
  });
});

describe("chatState: tools", () => {
  const inputStarted = (callID = "c1", ts = 2100): ChatEvent => ({
    kind: "toolInputStarted",
    sessionID: "s",
    assistantMessageID: "a1",
    callID,
    name: "read",
    timestamp: ts
  });

  it("full tool lifecycle", () => {
    const { state } = apply(
      newSession(),
      stepStarted(),
      inputStarted(),
      {
        kind: "toolInputEnded",
        sessionID: "s",
        assistantMessageID: "a1",
        callID: "c1",
        text: "JSON-Input",
        timestamp: 2150
      },
      {
        kind: "toolCalled",
        sessionID: "s",
        assistantMessageID: "a1",
        callID: "c1",
        tool: "read",
        input: { path: "/tmp/a.ts" },
        timestamp: 2200
      },
      {
        kind: "toolProgress",
        sessionID: "s",
        assistantMessageID: "a1",
        callID: "c1",
        summary: "reading...",
        timestamp: 2250
      },
      {
        kind: "toolSuccess",
        sessionID: "s",
        assistantMessageID: "a1",
        callID: "c1",
        summary: "42 lines",
        outputPaths: ["/tmp/a.ts"],
        timestamp: 2300
      }
    );
    const part = state.messages.get("a1")?.parts?.find((p) => p.id === "c1");
    expect(part).toMatchObject({
      kind: "tool",
      toolName: "read",
      toolStatus: "success",
      toolSummary: "42 lines",
      toolDetail: "/tmp/a.ts",
      streaming: false
    });
  });

  it("toolSuccess without outputPaths keeps the detail", () => {
    const base = apply(newSession(), stepStarted(), inputStarted(), {
      kind: "toolInputEnded",
      sessionID: "s",
      assistantMessageID: "a1",
      callID: "c1",
      text: "Detail",
      timestamp: 2150
    }).state;
    const { state } = apply(base, {
      kind: "toolSuccess",
      sessionID: "s",
      assistantMessageID: "a1",
      callID: "c1",
      summary: "ok",
      timestamp: 2300
    });
    expect(state.messages.get("a1")?.parts?.find((p) => p.id === "c1")?.toolDetail).toBe("Detail");
  });

  it("toolFailed sets the error message", () => {
    const base = apply(newSession(), stepStarted(), inputStarted()).state;
    const { state } = apply(base, {
      kind: "toolFailed",
      sessionID: "s",
      assistantMessageID: "a1",
      callID: "c1",
      error: "File missing",
      timestamp: 2300
    });
    const part = state.messages.get("a1")?.parts?.find((p) => p.id === "c1");
    expect(part?.toolStatus).toBe("failed");
    expect(part?.toolError).toBe("File missing");
  });

  it("unknown callID is ignored", () => {
    const base = newSession();
    const { state } = apply(base, {
      kind: "toolSuccess",
      sessionID: "s",
      assistantMessageID: "a1",
      callID: "cX",
      summary: "x",
      timestamp: 1
    });
    expect(state).toBe(base);
  });
});

describe("chatState: shell", () => {
  it("shell starts its own message (callID as messageID) and ends with output", () => {
    const { state } = apply(
      newSession(),
      { kind: "shellStarted", sessionID: "s", callID: "sh1", command: "ls", timestamp: 9000 },
      { kind: "shellEnded", sessionID: "s", callID: "sh1", output: "a b c", timestamp: 9500 }
    );
    const msg = state.messages.get("sh1");
    expect(msg?.role).toBe("assistant");
    expect(msg?.parts?.[0]).toMatchObject({
      id: "sh1",
      kind: "shell",
      command: "ls",
      output: "a b c",
      streaming: false
    });
  });
});

describe("chatState: permissions and questions", () => {
  it("permission lifecycle", () => {
    const base = newSession();
    const asked: ChatEvent = {
      kind: "permissionAsked",
      sessionID: "s",
      requestID: "p1",
      action: "edit",
      resources: ["a.ts"]
    };
    const { state, emitted } = apply(base, asked);
    expect(state.pendingPermissions.get("p1")).toMatchObject({
      id: "p1",
      action: "edit",
      resources: ["a.ts"]
    });
    expect(emitted.at(-1)).toMatchObject({
      type: "permissionRequested",
      permission: expect.objectContaining({ id: "p1" })
    });

    const { state: done, emitted: e2 } = apply(state, {
      kind: "permissionReplied",
      sessionID: "s",
      requestID: "p1",
      reply: "once"
    });
    expect(done.pendingPermissions.size).toBe(0);
    expect(e2).toEqual([
      { type: "permissionResolved", sessionID: "s", requestID: "p1", reply: "once" }
    ]);
  });

  it("permissionReplied without a pending request still emits the event", () => {
    const { state, emitted } = apply(newSession(), {
      kind: "permissionReplied",
      sessionID: "s",
      requestID: "pX",
      reply: "reject"
    });
    expect(state.pendingPermissions.size).toBe(0);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.type).toBe("permissionResolved");
  });

  it("question lifecycle with multiple questions", () => {
    const qs = [
      { header: "Color", question: "Which?", options: [], multiple: false, custom: true },
      {
        header: "Size",
        question: "How big?",
        options: [{ label: "M", description: "" }],
        multiple: true,
        custom: false
      }
    ];
    const { state } = apply(newSession(), {
      kind: "questionAsked",
      sessionID: "s",
      requestID: "q1",
      questions: qs
    });
    expect(state.pendingQuestions.get("q1")?.questions).toHaveLength(2);
    const { state: done } = apply(state, {
      kind: "questionResolved",
      sessionID: "s",
      requestID: "q1"
    });
    expect(done.pendingQuestions.size).toBe(0);
  });

  it("questionResolved without a pending request does not change state", () => {
    const base = newSession();
    const { state } = apply(base, { kind: "questionResolved", sessionID: "s", requestID: "qX" });
    expect(state).toBe(base);
  });
});

describe("chatState: sessionMeta", () => {
  it("does not change the state", () => {
    const base = newSession();
    const { state, emitted } = apply(base, {
      kind: "sessionMeta",
      meta: { sessionID: "s", title: "T", updatedAt: 1, deleted: false }
    });
    expect(state).toBe(base);
    expect(emitted).toHaveLength(0);
  });
});

describe("filesToAttachments", () => {
  it("returns [] without files", () => {
    expect(filesToAttachments()).toEqual([]);
    expect(filesToAttachments([])).toEqual([]);
  });

  it("marks a selection with start/end as selection", () => {
    const out = filesToAttachments([
      {
        uri: "file:///w/b.ts",
        name: "b.ts",
        mime: "text/typescript",
        source: { start: 10, end: 20, text: "snippet" }
      }
    ]);
    expect(out).toEqual([
      {
        id: "sel:file:///w/b.ts:10:20",
        kind: "selection",
        label: "b.ts",
        uri: "file:///w/b.ts",
        start: 10,
        end: 20,
        text: "snippet"
      }
    ]);
  });

  it("marks a selection in storage format (data + source.uri + mention) as selection", () => {
    const out = filesToAttachments([
      {
        data: "bGluZQ==",
        mime: "text/plain",
        name: "b.ts:2-2",
        source: { type: "uri", uri: "file:///w/b.ts" },
        mention: { start: 10, end: 20, text: "snippet" }
      }
    ]);
    expect(out).toEqual([
      {
        id: "sel:file:///w/b.ts:10:20",
        kind: "selection",
        label: "b.ts:2-2",
        uri: "file:///w/b.ts",
        start: 10,
        end: 20,
        text: "snippet"
      }
    ]);
  });

  it("maps a stored file (source.uri, no mention) to a file reference", () => {
    const out = filesToAttachments([
      {
        data: "QUJD",
        mime: "text/plain",
        name: "c.txt",
        source: { type: "uri", uri: "file:///w/c.txt" }
      }
    ]);
    expect(out).toEqual([
      { id: "file:0", kind: "file", label: "c.txt", uri: "data:text/plain;base64,QUJD" }
    ]);
  });

  it("derives the label from the URI basename when no name is given", () => {
    const out = filesToAttachments([{ uri: "file:///w/c.ts", mime: "text/typescript" }]);
    expect(out[0]?.label).toBe("c.ts");
  });

  it("maps a stored inline image ({data, mime}) to an image reference", () => {
    const out = filesToAttachments([
      { data: "QUJD", mime: "image/png", name: "image.png", source: { type: "inline" } }
    ]);
    expect(out).toEqual([
      {
        id: "img:0",
        kind: "image",
        label: "image.png",
        dataUrl: "data:image/png;base64,QUJD"
      }
    ]);
  });

  it("maps a stored inline file ({data, mime}) to a file reference", () => {
    const out = filesToAttachments([{ data: "QUJD", mime: "application/pdf", name: "doc.pdf" }]);
    expect(out).toEqual([
      { id: "file:0", kind: "file", label: "doc.pdf", uri: "data:application/pdf;base64,QUJD" }
    ]);
  });

  it("detects image data: URLs in the live echo", () => {
    const out = filesToAttachments([{ uri: "data:image/png;base64,QUJD", name: "screenshot.png" }]);
    expect(out).toEqual([
      {
        id: "img:0",
        kind: "image",
        label: "screenshot.png",
        dataUrl: "data:image/png;base64,QUJD"
      }
    ]);
  });
});

describe("summarizeToolInput", () => {
  it("prefers known fields (path before command)", () => {
    expect(summarizeToolInput({ path: "/a/b.ts" })).toBe("/a/b.ts");
    expect(summarizeToolInput({ path: "/x", command: "npm test" })).toBe("/x");
    expect(summarizeToolInput({ command: "npm test" })).toBe("npm test");
    expect(summarizeToolInput({ query: "x" })).toBe("x");
  });

  it("falls back to JSON", () => {
    expect(summarizeToolInput({ a: 1 })).toBe('{"a":1}');
  });

  it("truncates very long values", () => {
    expect(summarizeToolInput({ path: "x".repeat(500) }).length).toBe(200);
  });
});

describe("reduceChatEvent: compaction divider", () => {
  it("started adds a running divider, deltas stream into its summary", () => {
    const { state, emitted } = apply(
      newSession(),
      {
        kind: "compactionStarted",
        sessionID: "s",
        messageID: "msg_c",
        reason: "manual",
        timestamp: 5
      },
      { kind: "compactionDelta", sessionID: "s", text: "## Obj" },
      { kind: "compactionDelta", sessionID: "s", text: "ective" }
    );
    const msgs = messagesOf(state);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({
      id: "msg_c",
      role: "system",
      text: "## Objective",
      compaction: { status: "running", reason: "manual", summary: "## Objective" }
    });
    expect(emitted.map((e) => e.type)).toEqual([
      "messageAdded",
      "messageUpdated",
      "messageUpdated"
    ]);
  });

  it("without inputID a local ID is used; a delta without a divider is ignored", () => {
    const r1 = apply(newSession(), { kind: "compactionDelta", sessionID: "s", text: "x" });
    expect(messagesOf(r1.state)).toEqual([]);
    const r2 = apply(newSession(), {
      kind: "compactionStarted",
      sessionID: "s",
      reason: "auto",
      timestamp: 9
    });
    expect(messagesOf(r2.state)[0]?.id).toBe("compaction_live_9");
  });
});

describe("reduceChatEvent: waiting messages (server inbox)", () => {
  const busy = (): ChatSessionState => ({ ...newSession(), busy: true, status: "busy" });
  const queued = (delivery: "steer" | "queue", id = "msg_q"): ChatEvent => ({
    kind: "prompted",
    sessionID: "s",
    messageID: id,
    text: "later",
    timestamp: 5,
    delivery
  });

  it("sent while busy → queued until delivered", () => {
    const r1 = apply(busy(), queued("queue"));
    expect(r1.state.messages.get("msg_q")?.queued).toBe("queue");
    const r2 = apply(r1.state, { kind: "inboxDelivered", sessionID: "s", inboxID: "msg_q" });
    expect(r2.state.messages.get("msg_q")?.queued).toBeUndefined();
    expect(r2.emitted).toEqual([
      expect.objectContaining({
        type: "messageUpdated",
        message: expect.not.objectContaining({ queued: expect.anything() })
      })
    ]);
  });

  it("idle session: no badge (delivered within milliseconds)", () => {
    const r = apply(newSession(), queued("steer"));
    expect(r.state.messages.get("msg_q")?.queued).toBeUndefined();
    // delivered for a message without badge: no update
    const r2 = apply(r.state, { kind: "inboxDelivered", sessionID: "s", inboxID: "msg_q" });
    expect(r2.emitted).toEqual([]);
  });

  it("cancelled → message removed", () => {
    const r1 = apply(busy(), queued("steer"));
    const r2 = apply(r1.state, { kind: "inboxCancelled", sessionID: "s", inboxID: "msg_q" });
    expect(r2.state.messages.has("msg_q")).toBe(false);
    expect(r2.state.messageOrder).not.toContain("msg_q");
    expect(r2.emitted).toEqual([{ type: "messageRemoved", sessionID: "s", messageID: "msg_q" }]);
    // unknown ID: nothing
    expect(
      apply(r2.state, { kind: "inboxCancelled", sessionID: "s", inboxID: "x" }).emitted
    ).toEqual([]);
  });
});
