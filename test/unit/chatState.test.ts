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

const prompt = (messageID = "u1", text = "Hallo", ts = 1000): ChatEvent => ({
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

describe("chatState: Prompt", () => {
  it("fuegt User-Nachricht mit Anhaengte hinzu", () => {
    const ev: ChatEvent = {
      kind: "prompted",
      sessionID: "s",
      messageID: "u1",
      text: "Schau",
      files: [{ uri: "file:///w/a.ts", name: "a.ts", mime: "text/typescript" }],
      timestamp: 42
    };
    const { state, emitted } = apply(newSession(), ev);
    const msgs = messagesOf(state);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ id: "u1", role: "user", text: "Schau", timestamp: 42 });
    expect(msgs[0]?.attachments).toEqual([
      { id: "file:file:///w/a.ts", kind: "file", label: "a.ts", uri: "file:///w/a.ts" }
    ]);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.type).toBe("messageAdded");
  });

  it("ignoriert duplizierte messageID", () => {
    const { state } = apply(newSession(), prompt("u1"), prompt("u1"));
    expect(messagesOf(state)).toHaveLength(1);
  });
});

describe("chatState: Steps und Streaming", () => {
  it("stepStarted erstellt streamende Assistentennachricht und setzt busy", () => {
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

  it("stepStarted auf bestehende nicht-streamende Nachricht setzt streaming", () => {
    const base = apply(newSession(), stepStarted("a1"), stepEnded("a1", 1), {
      kind: "idle",
      sessionID: "s"
    }).state;
    expect(base.messages.get("a1")?.streaming).toBe(false);
    const { state, emitted } = apply(base, stepStarted("a1", 5000));
    expect(state.messages.get("a1")?.streaming).toBe(true);
    expect(emitted.map((e) => e.type)).toContain("messageUpdated");
  });

  it("Text-Lebenszyklus: started, delta, ended; ended ersetzt den Text", () => {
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
        delta: "Hallo "
      },
      { kind: "textDelta", sessionID: "s", assistantMessageID: "a1", partID: "t1", delta: "Welt" },
      {
        kind: "textEnded",
        sessionID: "s",
        assistantMessageID: "a1",
        partID: "t1",
        text: "Hallo Welt",
        timestamp: 2200
      }
    );
    const part = state.messages.get("a1")?.parts?.find((p) => p.id === "t1");
    expect(part).toMatchObject({ kind: "text", text: "Hallo Welt", streaming: false });
    const deltas = emitted.filter((e) => e.type === "textDelta");
    expect(deltas.map((e) => (e as { delta: string }).delta)).toEqual(["Hallo ", "Welt"]);
  });

  it("Delta ohne vorheriges started erstellt Teil und Nachricht", () => {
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

  it("Reasoning-Teile arbeiten analog und bleiben eigenstaendig", () => {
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
        text: "Hm, gut",
        timestamp: 2200
      }
    );
    const parts = state.messages.get("a1")?.parts ?? [];
    expect(parts.find((p) => p.id === "r1")).toMatchObject({
      kind: "reasoning",
      text: "Hm, gut",
      streaming: false
    });
  });

  it("ended ohne bekanntes Teil ist ein No-op", () => {
    const base = newSession();
    const { state } = apply(base, {
      kind: "textEnded",
      sessionID: "s",
      assistantMessageID: "a1",
      partID: "tX",
      text: "nichts",
      timestamp: 1
    });
    expect(state).toBe(base);
  });

  it("stepEnded akkumuliert Kosten und Tokens ueber mehrere Steps", () => {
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

  it("stepFailed markiert die Nachricht als fehlgeschlagen", () => {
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
        message: "Kaputt",
        timestamp: 5000
      }
    );
    const msg = state.messages.get("a1");
    expect(msg?.streaming).toBe(false);
    expect(msg?.error).toEqual({ message: "Kaputt", retryable: true });
    expect(msg?.parts?.[0]?.streaming).toBe(false);
    expect(emitted.at(-1)?.type).toBe("messageUpdated");
    // Terminaler Fehler finalisiert die Session auf idle (der Server liefert
    // danach nicht immer ein explizites Idle-Event).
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

describe("chatState: Idle und Finalisierung", () => {
  it("idle beendet Streaming und setzt busy zurueck", () => {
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

  it("idle ohne aktiven Lauf veraendert nichts", () => {
    const base = newSession();
    const { state, emitted } = apply(base, { kind: "idle", sessionID: "s" });
    expect(state).toBe(base);
    expect(emitted).toHaveLength(0);
  });

  it("busyStatus: gleichbleibender Status ist ein No-op", () => {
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

  it("busyStatus retry zeigt Status und setzt busy", () => {
    const { state } = apply(newSession(), {
      kind: "busyStatus",
      sessionID: "s",
      status: { type: "retry", attempt: 2, message: "Zeit", next: 100 }
    });
    expect(state.busy).toBe(true);
    expect(state.status).toBe("retry");
  });
});

describe("chatState: Fehler", () => {
  it("MessageAbortedError erzeugt kein Banner und keine Fehlermarke", () => {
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

  it("anderer Fehler markiert streamende Nachricht und sendet Banner", () => {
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

  it("Fehler anderer Session wird ignoriert", () => {
    const base = newSession();
    const { state } = apply(base, {
      kind: "sessionError",
      sessionID: "other",
      name: "UnknownError",
      message: "nein",
      retryable: false
    });
    expect(state).toBe(base);
  });

  it("Fehler ohne Meldung nutzt Fallback-Text", () => {
    const { state } = apply(newSession(), stepStarted(), {
      kind: "sessionError",
      name: "UnknownError",
      message: "",
      retryable: false
    });
    expect(state.messages.get("a1")?.error?.message).toBe("Unbekannter Serverfehler.");
  });

  it("retried zeigt retry-Status und Banner mit Versuchsnummer", () => {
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

describe("chatState: Tools", () => {
  const inputStarted = (callID = "c1", ts = 2100): ChatEvent => ({
    kind: "toolInputStarted",
    sessionID: "s",
    assistantMessageID: "a1",
    callID,
    name: "read",
    timestamp: ts
  });

  it("vollstaendiger Tool-Lebenszyklus", () => {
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
        summary: "lies...",
        timestamp: 2250
      },
      {
        kind: "toolSuccess",
        sessionID: "s",
        assistantMessageID: "a1",
        callID: "c1",
        summary: "42 Zeilen",
        outputPaths: ["/tmp/a.ts"],
        timestamp: 2300
      }
    );
    const part = state.messages.get("a1")?.parts?.find((p) => p.id === "c1");
    expect(part).toMatchObject({
      kind: "tool",
      toolName: "read",
      toolStatus: "success",
      toolSummary: "42 Zeilen",
      toolDetail: "/tmp/a.ts",
      streaming: false
    });
  });

  it("toolSuccess ohne outputPaths behaelt Detail", () => {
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

  it("toolFailed setzt Fehlermeldung", () => {
    const base = apply(newSession(), stepStarted(), inputStarted()).state;
    const { state } = apply(base, {
      kind: "toolFailed",
      sessionID: "s",
      assistantMessageID: "a1",
      callID: "c1",
      error: "Datei fehlt",
      timestamp: 2300
    });
    const part = state.messages.get("a1")?.parts?.find((p) => p.id === "c1");
    expect(part?.toolStatus).toBe("failed");
    expect(part?.toolError).toBe("Datei fehlt");
  });

  it("unbekannte callID wird ignoriert", () => {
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

describe("chatState: Shell", () => {
  it("shell startet eigene Nachricht (callID als messageID) und endet mit Output", () => {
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

describe("chatState: Permissions und Fragen", () => {
  it("Permission-Lebenszyklus", () => {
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

  it("permissionReplied ohne offene Anfrage sendet trotzdem das Event", () => {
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

  it("Question-Lebenszyklus mit mehr Fragen", () => {
    const qs = [
      { header: "Farbe", question: "Welche?", options: [], multiple: false, custom: true },
      {
        header: "Groeße",
        question: "Wie gross?",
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

  it("questionResolved ohne offene Anfrage veraendert Zustand nicht", () => {
    const base = newSession();
    const { state } = apply(base, { kind: "questionResolved", sessionID: "s", requestID: "qX" });
    expect(state).toBe(base);
  });
});

describe("chatState: sessionMeta", () => {
  it("veraendert den Zustand nicht", () => {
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
  it("liefert [] ohne Dateien", () => {
    expect(filesToAttachments()).toEqual([]);
    expect(filesToAttachments([])).toEqual([]);
  });

  it("markiert Auswahl mit Start/Ende als selection", () => {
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

  it("markiert Auswahl im Speicher-Format (data + source.uri + mention) als selection", () => {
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

  it("mappt Speicher-Datei (source.uri, ohne mention) auf Datei-Referenz", () => {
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

  it("leitet Label aus URI-Basisnamen ab, wenn kein name da ist", () => {
    const out = filesToAttachments([{ uri: "file:///w/c.ts", mime: "text/typescript" }]);
    expect(out[0]?.label).toBe("c.ts");
  });

  it("mappt gespeichertes Inline-Bild ({data, mime}) auf Bild-Referenz", () => {
    const out = filesToAttachments([
      { data: "QUJD", mime: "image/png", name: "bild.png", source: { type: "inline" } }
    ]);
    expect(out).toEqual([
      {
        id: "img:0",
        kind: "image",
        label: "bild.png",
        dataUrl: "data:image/png;base64,QUJD"
      }
    ]);
  });

  it("mappt gespeichertes Inline-File ({data, mime}) auf Datei-Referenz", () => {
    const out = filesToAttachments([{ data: "QUJD", mime: "application/pdf", name: "doc.pdf" }]);
    expect(out).toEqual([
      { id: "file:0", kind: "file", label: "doc.pdf", uri: "data:application/pdf;base64,QUJD" }
    ]);
  });

  it("erkennet data:-URL von Bildern im Live-Echo", () => {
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
  it("beguenstigt bekannte Felder (path vor command)", () => {
    expect(summarizeToolInput({ path: "/a/b.ts" })).toBe("/a/b.ts");
    expect(summarizeToolInput({ path: "/x", command: "npm test" })).toBe("/x");
    expect(summarizeToolInput({ command: "npm test" })).toBe("npm test");
    expect(summarizeToolInput({ query: "x" })).toBe("x");
  });

  it("faellt auf JSON zurueck", () => {
    expect(summarizeToolInput({ a: 1 })).toBe('{"a":1}');
  });

  it("kuerzt sehr lange Werte", () => {
    expect(summarizeToolInput({ path: "x".repeat(500) }).length).toBe(200);
  });
});
