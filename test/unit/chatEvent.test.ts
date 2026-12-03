import type { V2Event } from "@opencode-ai/sdk/v2/types";
import { describe, expect, it } from "vitest";
import { contentText, toChatEvent, truncateText } from "../../src/chat/chatEvent";

function ev(type: string, data: unknown): V2Event {
  return { id: "evt_1", type, data } as unknown as V2Event;
}

/** Event with a top-level `created` field (as the real server sends it). */
function evAt(type: string, data: unknown, created: number): V2Event {
  return { id: "evt_1", type, created, data } as unknown as V2Event;
}

const SESSION_INFO = {
  id: "ses_1",
  slug: "abc",
  title: "My chat",
  time: { created: 100, updated: 200 },
  directory: "/home/ali/dev"
};

describe("toChatEvent: unknown and invalid events", () => {
  it("returns null for unmapped event types", () => {
    expect(toChatEvent(ev("file.edited", { path: "/x" }))).toBeNull();
    expect(toChatEvent(ev("pty.created", { ptyID: "pty_1" }))).toBeNull();
    expect(toChatEvent(ev("server.connected", {}))).toBeNull();
    expect(
      toChatEvent(ev("session.step.first-token", { sessionID: "s", assistantMessageID: "m" }))
    ).toBeNull();
    expect(toChatEvent(ev("project.updated", { id: "p1" }))).toBeNull();
  });

  it("returns null for a missing or non-object event", () => {
    expect(toChatEvent(null as unknown as V2Event)).toBeNull();
    expect(toChatEvent(42 as unknown as V2Event)).toBeNull();
    expect(toChatEvent({} as unknown as V2Event)).toBeNull();
  });

  it("returns null for missing required fields in data", () => {
    expect(toChatEvent(ev("session.text.delta", { sessionID: "s" }))).toBeNull();
    expect(toChatEvent(ev("session.idle", {}))).toBeNull();
    expect(toChatEvent(ev("session.text.delta", {}))).toBeNull();
    expect(
      toChatEvent(ev("session.step.ended", { sessionID: "s", assistantMessageID: "m" }))
    ).toBeNull();
  });
});

describe("toChatEvent: session metadata", () => {
  it("maps session.created to sessionMeta (deleted=false)", () => {
    const r = toChatEvent(ev("session.created", { sessionID: "ses_1", info: SESSION_INFO }));
    expect(r).toEqual({
      kind: "sessionMeta",
      meta: {
        sessionID: "ses_1",
        title: "My chat",
        updatedAt: 200,
        model: undefined,
        deleted: false
      }
    });
  });

  it("maps session.created in the flat durable format (live shape 2.3.0)", () => {
    const r = toChatEvent(
      ev("session.created", {
        sessionID: "ses_1",
        slug: "lucky-cabin",
        version: "2.3.0",
        projectID: "p1",
        location: { directory: "/home/ali/dev" },
        subpath: ""
      })
    );
    expect(r).toEqual({
      kind: "sessionMeta",
      meta: {
        sessionID: "ses_1",
        title: "",
        updatedAt: 0,
        model: undefined,
        deleted: false
      }
    });
  });

  it("maps session.deleted in the flat format (sessionID only)", () => {
    const r = toChatEvent(ev("session.deleted", { sessionID: "ses_1" }));
    expect(r).toEqual({
      kind: "sessionMeta",
      meta: {
        sessionID: "ses_1",
        title: "",
        updatedAt: 0,
        model: undefined,
        deleted: true
      }
    });
  });

  it("maps session.deleted with deleted=true and model reference", () => {
    const info = {
      ...SESSION_INFO,
      model: { id: "gpt-x", providerID: "openai", variant: "high" }
    };
    const r = toChatEvent(ev("session.deleted", { sessionID: "ses_1", info }));
    expect(r).toMatchObject({
      kind: "sessionMeta",
      meta: { deleted: true, model: { id: "gpt-x", providerID: "openai", variant: "high" } }
    });
  });

  it("tolerates a broken info object (falls back to the flat form)", () => {
    // info is not an object -> the flat form is used (sessionID suffices).
    const r = toChatEvent(ev("session.updated", { sessionID: "ses_1", info: 42 }));
    expect(r).toEqual({
      kind: "sessionMeta",
      meta: {
        sessionID: "ses_1",
        title: "",
        updatedAt: 0,
        model: undefined,
        deleted: false
      }
    });
  });

  it("returns null when sessionID is missing", () => {
    expect(toChatEvent(ev("session.updated", { info: SESSION_INFO }))).toBeNull();
  });

  it("maps session.renamed (top-level created as updatedAt)", () => {
    const r = toChatEvent(evAt("session.renamed", { sessionID: "ses_1", title: "New title" }, 999));
    expect(r).toEqual({
      kind: "sessionMeta",
      meta: {
        sessionID: "ses_1",
        title: "New title",
        updatedAt: 999,
        model: undefined,
        deleted: false
      }
    });
    expect(toChatEvent(ev("session.renamed", { sessionID: "ses_1" }))).toBeNull();
  });
});

describe("toChatEvent: agent switch", () => {
  it("maps the server name session.agent.switched", () => {
    const r = toChatEvent(
      ev("session.agent.switched", {
        timestamp: 123,
        sessionID: "ses_1",
        messageID: "msg_1",
        agent: "plan"
      })
    );
    expect(r).toEqual({ kind: "agentSwitched", sessionID: "ses_1", agent: "plan" });
  });

  it("maps the SDK name session.next.agent.switched (fallback)", () => {
    const r = toChatEvent(
      ev("session.next.agent.switched", { sessionID: "ses_1", agent: "build" })
    );
    expect(r).toEqual({ kind: "agentSwitched", sessionID: "ses_1", agent: "build" });
  });

  it("maps the 2.4.3 name session.agent.selected", () => {
    const r = toChatEvent(
      ev("session.agent.selected", { sessionID: "ses_1", agent: "plan", previous: "build" })
    );
    expect(r).toEqual({ kind: "agentSwitched", sessionID: "ses_1", agent: "plan" });
  });

  it("returns null for missing required fields", () => {
    expect(toChatEvent(ev("session.agent.switched", { agent: "plan" }))).toBeNull();
    expect(toChatEvent(ev("session.agent.switched", { sessionID: "ses_1" }))).toBeNull();
    expect(toChatEvent(ev("session.agent.switched", {}))).toBeNull();
  });
});

describe("toChatEvent: catalog notifications (agent/model/command.updated)", () => {
  // The server sends these events with empty `data` and only the location
  // (observed on live server 2.3.x); the payload is irrelevant for the
  // re-fetch, so it is not validated.
  it("maps agent.updated to catalogChanged (agents)", () => {
    const r = toChatEvent(ev("agent.updated", {}));
    expect(r).toEqual({ kind: "catalogChanged", what: "agents" });
  });

  it("maps model.updated to catalogChanged (models)", () => {
    const r = toChatEvent(ev("model.updated", {}));
    expect(r).toEqual({ kind: "catalogChanged", what: "models" });
  });

  it("maps command.updated to catalogChanged (commands)", () => {
    const r = toChatEvent(ev("command.updated", {}));
    expect(r).toEqual({ kind: "catalogChanged", what: "commands" });
  });

  it("skill.updated → reload skill catalog", () => {
    expect(toChatEvent(ev("skill.updated", {}))).toEqual({
      kind: "catalogChanged",
      what: "skills"
    });
  });

  it("maps sign-in changes (integration/credential/provider) to catalogChanged (providers)", () => {
    for (const type of [
      "integration.updated",
      "credential.updated",
      "credential.switched",
      "provider.updated"
    ]) {
      expect(toChatEvent(ev(type, {}))).toEqual({ kind: "catalogChanged", what: "providers" });
    }
  });

  it("still ignores other *-updated events", () => {
    expect(toChatEvent(ev("workspace.updated", {}))).toBeNull();
  });
});

describe("toChatEvent: busy status", () => {
  it("maps busy, idle and retry", () => {
    expect(
      toChatEvent(ev("session.status", { sessionID: "ses_1", status: { type: "busy" } }))
    ).toEqual({
      kind: "busyStatus",
      sessionID: "ses_1",
      status: { type: "busy" }
    });
    expect(
      toChatEvent(ev("session.status", { sessionID: "ses_1", status: { type: "idle" } }))
    ).toEqual({
      kind: "busyStatus",
      sessionID: "ses_1",
      status: { type: "idle" }
    });
    expect(
      toChatEvent(
        ev("session.status", {
          sessionID: "ses_1",
          status: { type: "retry", attempt: 2, message: "Rate limit", next: 5000 }
        })
      )
    ).toEqual({
      kind: "busyStatus",
      sessionID: "ses_1",
      status: { type: "retry", attempt: 2, message: "Rate limit", next: 5000 }
    });
  });

  it("returns null for an unknown status type", () => {
    expect(
      toChatEvent(ev("session.status", { sessionID: "ses_1", status: { type: "weird" } }))
    ).toBeNull();
  });

  it("maps session.idle and execution end to idle", () => {
    expect(toChatEvent(ev("session.idle", { sessionID: "ses_1" }))).toEqual({
      kind: "idle",
      sessionID: "ses_1"
    });
    expect(toChatEvent(ev("session.execution.succeeded", { sessionID: "ses_1" }))).toEqual({
      kind: "idle",
      sessionID: "ses_1"
    });
    expect(
      toChatEvent(ev("session.execution.interrupted", { sessionID: "ses_1", reason: "user" }))
    ).toEqual({ kind: "idle", sessionID: "ses_1" });
    expect(toChatEvent(ev("session.execution.succeeded", {}))).toBeNull();
  });

  it("maps session.execution.started to busy", () => {
    expect(toChatEvent(ev("session.execution.started", { sessionID: "ses_1" }))).toEqual({
      kind: "busyStatus",
      sessionID: "ses_1",
      status: { type: "busy" }
    });
    expect(toChatEvent(ev("session.execution.started", {}))).toBeNull();
  });
});

describe("toChatEvent: compaction", () => {
  it("maps session.next.compaction.ended to compactionEnded", () => {
    expect(
      toChatEvent(ev("session.next.compaction.ended", { sessionID: "ses_1", timestamp: 42 }))
    ).toEqual({ kind: "compactionEnded", sessionID: "ses_1", timestamp: 42 });
  });

  it("returns null without sessionID", () => {
    expect(toChatEvent(ev("session.next.compaction.ended", { timestamp: 42 }))).toBeNull();
  });
});

describe("toChatEvent: errors", () => {
  it("maps legacy errors {name, data:{message}}", () => {
    const r = toChatEvent(
      ev("session.error", {
        sessionID: "ses_1",
        error: { name: "UnknownError", data: { message: "Boom" } }
      })
    );
    expect(r).toEqual({
      kind: "sessionError",
      sessionID: "ses_1",
      name: "UnknownError",
      message: "Boom",
      retryable: false
    });
  });

  it("maps structured errors {type, message, retryAfterMs}", () => {
    const r = toChatEvent(
      ev("session.error", {
        sessionID: "ses_1",
        error: { type: "APIError", message: "Rate limit hit", status: 429, retryAfterMs: 5000 }
      })
    );
    expect(r).toEqual({
      kind: "sessionError",
      sessionID: "ses_1",
      name: "APIError",
      message: "Rate limit hit",
      retryable: true
    });
  });

  it("uses fallback texts when there is no message", () => {
    const r1 = toChatEvent(
      ev("session.error", { error: { name: "MessageOutputLengthError", data: {} } })
    );
    // German UI string (DE catalog)
    expect(r1).toMatchObject({
      kind: "sessionError",
      message: "Antwort wurde wegen des Längenlimits abgebrochen."
    });
    const r2 = toChatEvent(
      ev("session.error", { error: { type: "ContextOverflowError", message: "" } })
    );
    // German UI string (DE catalog)
    expect(r2).toMatchObject({ message: "Kontextlimit des Modells erreicht." });
  });

  it("maps session.execution.failed like session.error", () => {
    const r = toChatEvent(
      ev("session.execution.failed", {
        sessionID: "ses_1",
        error: { type: "ModelError", message: "ctx too large" }
      })
    );
    expect(r).toEqual({
      kind: "sessionError",
      sessionID: "ses_1",
      name: "ModelError",
      message: "ctx too large",
      retryable: false
    });
  });

  it("maps ApiError with isRetryable and without sessionID", () => {
    const r = toChatEvent(
      ev("session.error", {
        error: {
          name: "APIError",
          data: { message: "Rate limit hit", statusCode: 429, isRetryable: true }
        }
      })
    );
    expect(r).toEqual({
      kind: "sessionError",
      sessionID: undefined,
      name: "APIError",
      message: "Rate limit hit",
      retryable: true
    });
  });

  it("returns null without a usable error", () => {
    expect(toChatEvent(ev("session.error", { sessionID: "ses_1" }))).toBeNull();
    expect(toChatEvent(ev("session.error", { error: { data: {} } }))).toBeNull();
    expect(
      toChatEvent(ev("session.execution.failed", { sessionID: "ses_1", error: "oops" }))
    ).toBeNull();
  });
});

describe("toChatEvent: prompt echo", () => {
  it("maps session.inbox.enqueued (echo text, files, top-level created)", () => {
    const files = [{ uri: "file:///a.ts", name: "a.ts" }];
    const r = toChatEvent(
      evAt(
        "session.inbox.enqueued",
        {
          inboxID: "msg_1",
          sessionID: "ses_1",
          item: { type: "user", payload: { text: "Hello", files }, delivery: "steer" }
        },
        1794990919732
      )
    );
    expect(r).toEqual({
      kind: "prompted",
      sessionID: "ses_1",
      messageID: "msg_1",
      text: "Hello",
      files,
      timestamp: 1794990919732,
      delivery: "steer"
    });
  });

  it("maps session.inbox.delivered / .cancelled (live 2.4.3)", () => {
    const data = { sessionID: "ses_1", inboxID: "msg_9" };
    expect(toChatEvent(ev("session.inbox.delivered", data))).toEqual({
      kind: "inboxDelivered",
      ...data
    });
    expect(toChatEvent(ev("session.inbox.cancelled", data))).toEqual({
      kind: "inboxCancelled",
      ...data
    });
    expect(toChatEvent(ev("session.inbox.cancelled", { sessionID: "ses_1" }))).toBeNull();
  });

  it("maps session.inbox.enqueued with the stored file form ({data, mime})", () => {
    const files = [{ data: "QUJD", mime: "image/png", name: "image.png" }];
    const r = toChatEvent(
      evAt(
        "session.inbox.enqueued",
        {
          inboxID: "msg_2",
          sessionID: "ses_1",
          item: { type: "user", payload: { text: "Look", files }, delivery: "steer" }
        },
        1794990919733
      )
    );
    expect(r).toEqual({
      kind: "prompted",
      sessionID: "ses_1",
      messageID: "msg_2",
      text: "Look",
      files,
      timestamp: 1794990919733,
      delivery: "steer"
    });
  });

  it("drops non-user items and missing inboxID", () => {
    expect(
      toChatEvent(
        ev("session.inbox.enqueued", {
          inboxID: "msg_1",
          sessionID: "ses_1",
          item: { type: "system", payload: { text: "x" } }
        })
      )
    ).toBeNull();
    expect(
      toChatEvent(
        ev("session.inbox.enqueued", {
          sessionID: "ses_1",
          item: { type: "user", payload: { text: "x" } }
        })
      )
    ).toBeNull();
  });

  it("maps the legacy format session.next.prompted", () => {
    const files = [{ uri: "file:///a.ts", name: "a.ts" }];
    const r = toChatEvent(
      ev("session.next.prompted", {
        sessionID: "ses_1",
        messageID: "msg_1",
        prompt: { text: "Hello", files },
        timestamp: 123
      })
    );
    expect(r).toEqual({
      kind: "prompted",
      sessionID: "ses_1",
      messageID: "msg_1",
      text: "Hello",
      files,
      timestamp: 123
    });
  });
});

describe("toChatEvent: steps", () => {
  it("maps step.started (field started, else top-level created)", () => {
    expect(
      toChatEvent(
        ev("session.step.started", {
          sessionID: "ses_1",
          assistantMessageID: "m1",
          agent: "build",
          model: { id: "gpt-x", providerID: "openai" },
          started: 5
        })
      )
    ).toEqual({
      kind: "stepStarted",
      sessionID: "ses_1",
      assistantMessageID: "m1",
      agent: "build",
      model: { id: "gpt-x", providerID: "openai" },
      timestamp: 5
    });
    expect(
      toChatEvent(
        evAt(
          "session.step.started",
          { sessionID: "ses_1", assistantMessageID: "m1", agent: "build" },
          77
        )
      )
    ).toMatchObject({ kind: "stepStarted", timestamp: 77 });
    expect(
      toChatEvent(
        ev("session.next.step.started", {
          sessionID: "ses_1",
          assistantMessageID: "m1",
          agent: "build",
          model: { id: "gpt-x", providerID: "openai" },
          timestamp: 5
        })
      )
    ).toMatchObject({ kind: "stepStarted", timestamp: 5 });
  });

  it("maps step.ended (no timestamp -> top-level created)", () => {
    expect(
      toChatEvent(
        evAt(
          "session.step.ended",
          {
            sessionID: "ses_1",
            assistantMessageID: "m1",
            finish: "stop",
            rawFinish: "stop",
            cost: 0.01,
            tokens: { input: 10, output: 20, reasoning: 0, cache: { read: 1, write: 2 } }
          },
          66
        )
      )
    ).toEqual({
      kind: "stepEnded",
      sessionID: "ses_1",
      assistantMessageID: "m1",
      finish: "stop",
      cost: 0.01,
      tokens: { input: 10, output: 20, reasoning: 0, cache: { read: 1, write: 2 } },
      timestamp: 66
    });
    expect(
      toChatEvent(
        ev("session.next.step.ended", {
          sessionID: "ses_1",
          assistantMessageID: "m1",
          finish: "stop",
          cost: 0.01,
          tokens: { input: 10, output: 20, reasoning: 0, cache: { read: 1, write: 2 } },
          timestamp: 6
        })
      )
    ).toMatchObject({ kind: "stepEnded", timestamp: 6 });
  });

  it("maps step.failed (structured and legacy)", () => {
    expect(
      toChatEvent(
        evAt(
          "session.step.failed",
          {
            sessionID: "ses_1",
            assistantMessageID: "m1",
            error: { type: "ModelError", message: "broken" },
            tokens: {}
          },
          7
        )
      )
    ).toEqual({
      kind: "stepFailed",
      sessionID: "ses_1",
      assistantMessageID: "m1",
      message: "broken",
      timestamp: 7
    });
    expect(
      toChatEvent(
        ev("session.next.step.failed", {
          sessionID: "ses_1",
          assistantMessageID: "m1",
          error: { name: "StepError", data: { message: "step blew up" } },
          timestamp: 7
        })
      )
    ).toEqual({
      kind: "stepFailed",
      sessionID: "ses_1",
      assistantMessageID: "m1",
      message: "step blew up",
      timestamp: 7
    });
    expect(
      toChatEvent(
        ev("session.step.failed", { sessionID: "ses_1", assistantMessageID: "m1", error: "x" })
      )
      // German UI string (DE catalog)
    ).toMatchObject({ kind: "stepFailed", message: "Schritt fehlgeschlagen" });
  });
});

describe("toChatEvent: text and reasoning deltas", () => {
  it("maps text events with ordinal (partID = text-<ordinal>)", () => {
    expect(
      toChatEvent(
        evAt("session.text.started", { sessionID: "s", assistantMessageID: "m", ordinal: 2 }, 10)
      )
    ).toEqual({
      kind: "textStarted",
      sessionID: "s",
      assistantMessageID: "m",
      partID: "text-2",
      timestamp: 10
    });
    expect(
      toChatEvent(
        ev("session.text.delta", {
          sessionID: "s",
          assistantMessageID: "m",
          ordinal: 2,
          delta: "He"
        })
      )
    ).toEqual({
      kind: "textDelta",
      sessionID: "s",
      assistantMessageID: "m",
      partID: "text-2",
      delta: "He"
    });
    expect(
      toChatEvent(
        evAt(
          "session.text.ended",
          { sessionID: "s", assistantMessageID: "m", ordinal: 2, text: "Hello world" },
          11
        )
      )
    ).toEqual({
      kind: "textEnded",
      sessionID: "s",
      assistantMessageID: "m",
      partID: "text-2",
      text: "Hello world",
      timestamp: 11
    });
  });

  it("maps reasoning events the same way (partID = reasoning-<ordinal>)", () => {
    expect(
      toChatEvent(
        ev("session.reasoning.delta", {
          sessionID: "s",
          assistantMessageID: "m",
          ordinal: 0,
          delta: "Hmm"
        })
      )
    ).toEqual({
      kind: "reasoningDelta",
      sessionID: "s",
      assistantMessageID: "m",
      partID: "reasoning-0",
      delta: "Hmm"
    });
    expect(
      toChatEvent(
        evAt(
          "session.reasoning.ended",
          { sessionID: "s", assistantMessageID: "m", ordinal: 0, text: "Hmm... ok" },
          3
        )
      )
    ).toMatchObject({
      kind: "reasoningEnded",
      partID: "reasoning-0",
      text: "Hmm... ok",
      timestamp: 3
    });
  });

  it("maps legacy events with textID/reasoningID (partID = <kind>-<id>)", () => {
    expect(
      toChatEvent(
        ev("session.next.text.started", {
          sessionID: "s",
          assistantMessageID: "m",
          textID: "t1",
          timestamp: 1
        })
      )
    ).toEqual({
      kind: "textStarted",
      sessionID: "s",
      assistantMessageID: "m",
      partID: "text-t1",
      timestamp: 1
    });
    expect(
      toChatEvent(
        ev("session.next.text.delta", { sessionID: "s", assistantMessageID: "m", textID: "t1" })
      )
    ).toEqual({
      kind: "textDelta",
      sessionID: "s",
      assistantMessageID: "m",
      partID: "text-t1",
      delta: ""
    });
    expect(
      toChatEvent(
        ev("session.next.text.ended", {
          sessionID: "s",
          assistantMessageID: "m",
          textID: "t1",
          text: "Hello world",
          timestamp: 2
        })
      )
    ).toEqual({
      kind: "textEnded",
      sessionID: "s",
      assistantMessageID: "m",
      partID: "text-t1",
      text: "Hello world",
      timestamp: 2
    });
    expect(
      toChatEvent(
        ev("session.next.reasoning.delta", {
          sessionID: "s",
          assistantMessageID: "m",
          reasoningID: "r1",
          delta: "Hmm"
        })
      )
    ).toEqual({
      kind: "reasoningDelta",
      sessionID: "s",
      assistantMessageID: "m",
      partID: "reasoning-r1",
      delta: "Hmm"
    });
  });

  it("drops events without a part identifier", () => {
    expect(
      toChatEvent(ev("session.text.started", { sessionID: "s", assistantMessageID: "m" }))
    ).toBeNull();
    expect(
      toChatEvent(ev("session.reasoning.delta", { sessionID: "s", assistantMessageID: "m" }))
    ).toBeNull();
  });
});

describe("toChatEvent: tools", () => {
  const base = { sessionID: "s", assistantMessageID: "m", callID: "c1" };

  it("maps the tool lifecycle (real names)", () => {
    expect(toChatEvent(evAt("session.tool.input.started", { ...base, name: "read" }, 1))).toEqual({
      kind: "toolInputStarted",
      sessionID: "s",
      assistantMessageID: "m",
      callID: "c1",
      name: "read",
      timestamp: 1
    });
    expect(
      toChatEvent(ev("session.tool.input.ended", { ...base, text: '{"path":"a"}' }))
    ).toMatchObject({ kind: "toolInputEnded", text: '{"path":"a"}' });
    expect(
      toChatEvent(ev("session.tool.called", { ...base, tool: "read", input: { path: "a.ts" } }))
    ).toMatchObject({ kind: "toolCalled", tool: "read", input: { path: "a.ts" } });
    expect(
      toChatEvent(ev("session.tool.progress", { ...base, metadata: { title: "Reading..." } }))
    ).toMatchObject({ kind: "toolProgress", summary: "Reading..." });
    expect(
      toChatEvent(
        ev("session.tool.success", {
          ...base,
          content: [
            { type: "text", text: "Done reading" },
            { type: "file", uri: "file:///tmp/a.ts" }
          ]
        })
      )
      // [Datei: …] is a German UI string (DE catalog)
    ).toMatchObject({
      kind: "toolSuccess",
      summary: "Done reading\n[Datei: a.ts]",
      outputPaths: ["file:///tmp/a.ts"]
    });
    expect(
      toChatEvent(
        ev("session.tool.failed", {
          ...base,
          error: { type: "ToolError", message: "File missing" }
        })
      )
    ).toMatchObject({ kind: "toolFailed", error: "File missing" });
  });

  it("maps the legacy lifecycle (session.next.tool.*)", () => {
    const baseNext = { ...base, timestamp: 1 };
    expect(
      toChatEvent(ev("session.next.tool.input.started", { ...baseNext, name: "read" }))
    ).toMatchObject({ kind: "toolInputStarted", name: "read", timestamp: 1 });
    expect(
      toChatEvent(
        ev("session.next.tool.success", {
          ...baseNext,
          content: [{ type: "text", text: "Done reading" }],
          outputPaths: ["/tmp/a.ts"]
        })
      )
    ).toMatchObject({ kind: "toolSuccess", summary: "Done reading", outputPaths: ["/tmp/a.ts"] });
  });

  it("returns null without assistantMessageID", () => {
    expect(toChatEvent(ev("session.tool.called", { sessionID: "s", callID: "c1" }))).toBeNull();
    expect(
      toChatEvent(ev("session.next.tool.called", { sessionID: "s", callID: "c1" }))
    ).toBeNull();
  });
});

describe("toChatEvent: shell", () => {
  it("maps shell.started/ended with a nested shell object", () => {
    expect(
      toChatEvent(
        evAt(
          "session.shell.started",
          { sessionID: "s", shell: { id: "sh1", status: "running", command: "ls -la" } },
          9
        )
      )
    ).toEqual({
      kind: "shellStarted",
      sessionID: "s",
      callID: "sh1",
      command: "ls -la",
      timestamp: 9
    });
    expect(
      toChatEvent(
        ev("session.shell.ended", { sessionID: "s", shell: { id: "sh1" }, output: "a b c" })
      )
    ).toEqual({
      kind: "shellEnded",
      sessionID: "s",
      callID: "sh1",
      output: "a b c",
      timestamp: 0
    });
  });

  it("maps the flat legacy format", () => {
    expect(
      toChatEvent(
        ev("session.next.shell.started", {
          sessionID: "s",
          callID: "sh1",
          command: "ls -la",
          timestamp: 9
        })
      )
    ).toEqual({
      kind: "shellStarted",
      sessionID: "s",
      callID: "sh1",
      command: "ls -la",
      timestamp: 9
    });
    expect(
      toChatEvent(
        ev("session.next.shell.ended", { sessionID: "s", callID: "sh1", output: "a b c" })
      )
    ).toMatchObject({ kind: "shellEnded", output: "a b c" });
  });
});

describe("toChatEvent: retry, permissions, questions", () => {
  it("maps session.retry.scheduled", () => {
    expect(
      toChatEvent(
        ev("session.retry.scheduled", {
          sessionID: "s",
          attempt: 2,
          at: 1234,
          error: { type: "APIError", message: "Rate limit", retryAfterMs: 5000 }
        })
      )
    ).toEqual({
      kind: "retried",
      sessionID: "s",
      attempt: 2,
      message: "Rate limit",
      retryable: true
    });
    expect(
      toChatEvent(ev("session.retry.scheduled", { sessionID: "s", attempt: 1, at: 1 }))
    ).toEqual({ kind: "retried", sessionID: "s", attempt: 1, message: "", retryable: true });
    expect(toChatEvent(ev("session.retry.scheduled", { attempt: 1 }))).toBeNull();
  });

  it("maps the legacy format session.next.retried", () => {
    expect(
      toChatEvent(
        ev("session.next.retried", {
          sessionID: "s",
          attempt: 3,
          error: { message: "Rate limit", isRetryable: true }
        })
      )
    ).toEqual({
      kind: "retried",
      sessionID: "s",
      attempt: 3,
      message: "Rate limit",
      retryable: true
    });
  });

  it("maps permission.asked (v2 fields and v1 fields)", () => {
    expect(
      toChatEvent(
        ev("permission.asked", {
          id: "req_1",
          sessionID: "s",
          action: "edit",
          resources: ["/tmp/a.ts"]
        })
      )
    ).toEqual({
      kind: "permissionAsked",
      sessionID: "s",
      requestID: "req_1",
      action: "edit",
      resources: ["/tmp/a.ts"]
    });
    expect(
      toChatEvent(
        ev("permission.asked", {
          id: "req_2",
          sessionID: "s",
          permission: "bash",
          patterns: ["rm *"]
        })
      )
    ).toEqual({
      kind: "permissionAsked",
      sessionID: "s",
      requestID: "req_2",
      action: "bash",
      resources: ["rm *"]
    });
    expect(toChatEvent(ev("permission.asked", { sessionID: "s" }))).toBeNull();
  });

  it("maps permission replied/rejected; invalid reply is dropped", () => {
    expect(
      toChatEvent(ev("permission.replied", { sessionID: "s", requestID: "req_1", reply: "once" }))
    ).toEqual({ kind: "permissionReplied", sessionID: "s", requestID: "req_1", reply: "once" });
    expect(toChatEvent(ev("permission.rejected", { sessionID: "s", requestID: "req_1" }))).toEqual({
      kind: "permissionReplied",
      sessionID: "s",
      requestID: "req_1",
      reply: "reject"
    });
    expect(
      toChatEvent(ev("permission.replied", { sessionID: "s", requestID: "req_1", reply: "maybe" }))
    ).toBeNull();
    expect(
      toChatEvent(
        ev("permission.v2.replied", { sessionID: "s", requestID: "req_1", reply: "always" })
      )
    ).toMatchObject({ kind: "permissionReplied", reply: "always" });
  });

  it("maps question.asked with multiple questions and resolved events", () => {
    const r = toChatEvent(
      ev("question.v2.asked", {
        id: "q_1",
        sessionID: "s",
        questions: [
          {
            header: "Color",
            question: "Which color?",
            options: [
              { label: "Red", description: "" },
              { label: "Blue", description: "cool" }
            ],
            multiple: false,
            custom: true
          },
          {
            header: "Size",
            question: "How big?",
            options: [{ label: "M", description: "" }],
            multiple: true,
            custom: false
          }
        ]
      })
    );
    expect(r).toEqual({
      kind: "questionAsked",
      sessionID: "s",
      requestID: "q_1",
      questions: [
        {
          header: "Color",
          question: "Which color?",
          options: [
            { label: "Red", description: "" },
            { label: "Blue", description: "cool" }
          ],
          multiple: false,
          custom: true
        },
        {
          header: "Size",
          question: "How big?",
          options: [{ label: "M", description: "" }],
          multiple: true,
          custom: false
        }
      ]
    });
    expect(
      toChatEvent(
        ev("question.v2.replied", { sessionID: "s", requestID: "q_1", answers: [["Red"]] })
      )
    ).toEqual({ kind: "questionResolved", sessionID: "s", requestID: "q_1" });
    expect(toChatEvent(ev("question.v2.rejected", { sessionID: "s", requestID: "q_1" }))).toEqual({
      kind: "questionResolved",
      sessionID: "s",
      requestID: "q_1"
    });
  });

  it("replaces question.asked without valid questions with a placeholder question", () => {
    // Regression: an empty/invalid event was silently dropped, leaving the
    // session "busy" forever without a card appearing.
    const placeholder = {
      header: "Frage", // German UI string (DE catalog)
      question: "",
      options: [],
      multiple: false,
      custom: true
    };
    expect(
      toChatEvent(ev("question.v2.asked", { id: "q_1", sessionID: "s", questions: [] }))
    ).toEqual({
      kind: "questionAsked",
      sessionID: "s",
      requestID: "q_1",
      questions: [placeholder]
    });
    expect(
      toChatEvent(
        ev("question.v2.asked", { id: "q_1", sessionID: "s", questions: [{ header: 42 }] })
      )
    ).toEqual({
      kind: "questionAsked",
      sessionID: "s",
      requestID: "q_1",
      questions: [placeholder]
    });
  });

  it("always allows a free-text answer without options", () => {
    expect(
      toChatEvent(
        ev("question.v2.asked", {
          id: "q_1",
          sessionID: "s",
          questions: [{ header: "Color", question: "Which?", options: [] }]
        })
      )
    ).toMatchObject({
      kind: "questionAsked",
      questions: [
        { header: "Color", question: "Which?", options: [], multiple: false, custom: true }
      ]
    });
  });

  it("maps form.created (question form, server 2.3.2) to questionAsked", () => {
    const r = toChatEvent(
      ev("form.created", {
        form: {
          id: "frm_1",
          sessionID: "s",
          title: "Questions",
          metadata: { kind: "question", tool: { messageID: "m1", id: "t1" } },
          fields: [
            {
              key: "q0",
              title: "Color",
              description: "Which color do you like?",
              type: "string",
              options: [
                { value: "red", label: "Red", description: "" },
                { value: "blue", label: "Blue", description: "cool" }
              ],
              custom: true
            },
            {
              key: "q1",
              title: "Size",
              description: "Multiple allowed.",
              type: "multiselect",
              options: [
                { value: "M", label: "M", description: "" },
                { value: "L", label: "L", description: "" }
              ]
            }
          ]
        }
      })
    );
    expect(r).toEqual({
      kind: "questionAsked",
      sessionID: "s",
      requestID: "frm_1",
      questions: [
        {
          key: "q0",
          header: "Color",
          question: "Which color do you like?",
          options: [
            { label: "Red", description: "", value: "red" },
            { label: "Blue", description: "cool", value: "blue" }
          ],
          multiple: false,
          custom: true
        },
        {
          key: "q1",
          header: "Size",
          question: "Multiple allowed.",
          options: [
            { label: "M", description: "" },
            { label: "L", description: "" }
          ],
          multiple: true,
          custom: false
        }
      ]
    });
  });

  it("maps form.replied and form.cancelled to questionResolved", () => {
    expect(
      toChatEvent(ev("form.replied", { id: "frm_1", sessionID: "s", answer: { q0: "Red" } }))
    ).toEqual({ kind: "questionResolved", sessionID: "s", requestID: "frm_1" });
    expect(toChatEvent(ev("form.cancelled", { id: "frm_1", sessionID: "s" }))).toEqual({
      kind: "questionResolved",
      sessionID: "s",
      requestID: "frm_1"
    });
  });

  it("ignores form.created without question kind and invalid forms", () => {
    expect(
      toChatEvent(
        ev("form.created", {
          form: {
            id: "frm_1",
            sessionID: "s",
            title: "T",
            metadata: { kind: "other" },
            fields: []
          }
        })
      )
    ).toBeNull();
    expect(
      toChatEvent(
        ev("form.created", { form: { id: "frm_1", sessionID: "s", title: "T", fields: [] } })
      )
    ).toBeNull();
    expect(toChatEvent(ev("form.created", { form: { sessionID: "s", fields: [] } }))).toBeNull();
    expect(toChatEvent(ev("form.created", {}))).toBeNull();
  });

  it("replaces form.created without valid fields with a placeholder question", () => {
    const r = toChatEvent(
      ev("form.created", {
        form: {
          id: "frm_1",
          sessionID: "s",
          title: "Q",
          metadata: { kind: "question" },
          fields: []
        }
      })
    );
    expect(r).toEqual({
      kind: "questionAsked",
      sessionID: "s",
      requestID: "frm_1",
      questions: [
        // "Frage" is a German UI string (DE catalog)
        { header: "Frage", question: "", options: [], multiple: false, custom: true }
      ]
    });
  });
});

describe("contentText", () => {
  it("joins text and file content", () => {
    expect(
      contentText([
        { type: "text", text: "First line" },
        { type: "file", name: "a.ts" },
        { type: "file", uri: "file:///b.ts" },
        { type: "file" },
        "bogus"
      ] as never)
      // [Datei: …] is a German UI string (DE catalog)
    ).toBe("First line\n[Datei: a.ts]\n[Datei: b.ts]\n[Datei: ?]");
  });

  it("returns an empty string for empty or missing content", () => {
    expect(contentText(undefined)).toBe("");
    expect(contentText([])).toBe("");
  });

  it("truncates long content", () => {
    const long = "x".repeat(2500);
    expect(contentText([{ type: "text", text: long }] as never)).toHaveLength(2000);
    expect(contentText([{ type: "text", text: long }] as never, 50)).toBe("x".repeat(49) + "…");
  });
});

describe("truncateText", () => {
  it("truncates only when exceeding the limit", () => {
    expect(truncateText("short", 10)).toBe("short");
    expect(truncateText("123456", 4)).toBe("123…");
    expect(truncateText("123456", 6)).toBe("123456");
  });
});

describe("toChatEvent: compaction and list events (server 2.4.3 names)", () => {
  it("maps session.compaction.started and .delta", () => {
    expect(
      toChatEvent(
        evAt(
          "session.compaction.started",
          { sessionID: "ses_1", reason: "manual", inputID: "msg_c" },
          50
        )
      )
    ).toEqual({
      kind: "compactionStarted",
      sessionID: "ses_1",
      messageID: "msg_c",
      reason: "manual",
      timestamp: 50
    });
    expect(
      toChatEvent(evAt("session.compaction.started", { sessionID: "ses_1", reason: "auto" }, 51))
    ).toEqual({ kind: "compactionStarted", sessionID: "ses_1", reason: "auto", timestamp: 51 });
    expect(
      toChatEvent(ev("session.compaction.delta", { sessionID: "ses_1", text: "## O" }))
    ).toEqual({ kind: "compactionDelta", sessionID: "ses_1", text: "## O" });
    expect(toChatEvent(ev("session.compaction.delta", { sessionID: "ses_1" }))).toBeNull();
  });

  it("maps session.compaction.ended (without next.)", () => {
    expect(
      toChatEvent(evAt("session.compaction.ended", { sessionID: "ses_1", reason: "auto" }, 77))
    ).toEqual({ kind: "compactionEnded", sessionID: "ses_1", timestamp: 77 });
  });

  it("maps session.compaction.failed with the error message", () => {
    expect(
      toChatEvent(
        ev("session.compaction.failed", {
          sessionID: "ses_1",
          reason: "manual",
          error: { type: "provider", message: "Context too large" }
        })
      )
    ).toEqual({ kind: "compactionFailed", sessionID: "ses_1", message: "Context too large" });
    expect(toChatEvent(ev("session.compaction.failed", { sessionID: "ses_1" }))).toEqual({
      kind: "compactionFailed",
      sessionID: "ses_1",
      message: ""
    });
    expect(toChatEvent(ev("session.compaction.failed", {}))).toBeNull();
  });

  it("maps forked/archived/unarchived/moved/model.selected to a list refresh", () => {
    for (const type of [
      "session.forked",
      "session.archived",
      "session.unarchived",
      "session.moved",
      "session.model.selected"
    ]) {
      expect(toChatEvent(ev(type, { sessionID: "ses_9" }))).toEqual({
        kind: "sessionListChanged",
        sessionID: "ses_9"
      });
      expect(toChatEvent(ev(type, {}))).toBeNull();
    }
  });
});

describe("toChatEvent: usage totals, updates, MCP status (2.4.3)", () => {
  it("maps session.usage.updated to cumulative usageTotals (cache not counted)", () => {
    const r = toChatEvent(
      ev("session.usage.updated", {
        sessionID: "ses_1",
        cost: 0.42,
        tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 900, write: 0 } }
      })
    );
    expect(r).toEqual({ kind: "usageTotals", sessionID: "ses_1", cost: 0.42, tokens: 125 });
  });

  it("rejects usage.updated without sessionID or cost", () => {
    expect(toChatEvent(ev("session.usage.updated", { cost: 1 }))).toBeNull();
    expect(toChatEvent(ev("session.usage.updated", { sessionID: "s" }))).toBeNull();
  });

  it("maps installation.update-available (version required)", () => {
    expect(toChatEvent(ev("installation.update-available", { version: "2.5.0" }))).toEqual({
      kind: "updateAvailable",
      version: "2.5.0"
    });
    expect(toChatEvent(ev("installation.update-available", { version: "" }))).toBeNull();
  });

  it("maps vcs.branch.updated with the folder from the location (no branch = detached)", () => {
    const at = (data: unknown, location?: unknown): V2Event =>
      ({ id: "evt_1", type: "vcs.branch.updated", data, location }) as unknown as V2Event;
    expect(toChatEvent(at({ branch: "feat" }, { directory: "/w/proj" }))).toEqual({
      kind: "vcsBranch",
      directory: "/w/proj",
      branch: "feat"
    });
    expect(toChatEvent(at({}, { directory: "/w/proj" }))).toEqual({
      kind: "vcsBranch",
      directory: "/w/proj"
    });
    expect(toChatEvent(at({ branch: "feat" }))).toBeNull();
  });

  it("maps mcp.status.changed and mcp.resources.changed to catalogChanged (mcp)", () => {
    for (const type of ["mcp.status.changed", "mcp.resources.changed"]) {
      expect(toChatEvent(ev(type, { server: "playwright" }))).toEqual({
        kind: "catalogChanged",
        what: "mcp"
      });
    }
  });
});
