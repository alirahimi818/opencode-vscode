import type { V2Event } from "@opencode-ai/sdk/v2/types";
import { describe, expect, it } from "vitest";
import { contentText, toChatEvent, truncateText } from "../../src/chat/chatEvent";

function ev(type: string, data: unknown): V2Event {
  return { id: "evt_1", type, data } as unknown as V2Event;
}

/** Event mit Top-Level-Feld `created` (wie der echte Server es sendet). */
function evAt(type: string, data: unknown, created: number): V2Event {
  return { id: "evt_1", type, created, data } as unknown as V2Event;
}

const SESSION_INFO = {
  id: "ses_1",
  slug: "abc",
  title: "Mein Chat",
  time: { created: 100, updated: 200 },
  directory: "/home/ali/dev"
};

describe("toChatEvent: Unbekannte und ungültige Events", () => {
  it("liefert null fuer nicht gemappte Event-Typen", () => {
    expect(toChatEvent(ev("file.edited", { path: "/x" }))).toBeNull();
    expect(toChatEvent(ev("pty.created", { ptyID: "pty_1" }))).toBeNull();
    expect(toChatEvent(ev("server.connected", {}))).toBeNull();
    expect(
      toChatEvent(ev("session.step.first-token", { sessionID: "s", assistantMessageID: "m" }))
    ).toBeNull();
    expect(toChatEvent(ev("project.updated", { id: "p1" }))).toBeNull();
  });

  it("liefert null bei fehlendem oder nicht-objekthaftem Event", () => {
    expect(toChatEvent(null as unknown as V2Event)).toBeNull();
    expect(toChatEvent(42 as unknown as V2Event)).toBeNull();
    expect(toChatEvent({} as unknown as V2Event)).toBeNull();
  });

  it("liefert null bei fehlenden Pflichtfeldern in data", () => {
    expect(toChatEvent(ev("session.text.delta", { sessionID: "s" }))).toBeNull();
    expect(toChatEvent(ev("session.idle", {}))).toBeNull();
    expect(toChatEvent(ev("session.text.delta", {}))).toBeNull();
    expect(
      toChatEvent(ev("session.step.ended", { sessionID: "s", assistantMessageID: "m" }))
    ).toBeNull();
  });
});

describe("toChatEvent: Session-Metadaten", () => {
  it("mappt session.created zu sessionMeta (deleted=false)", () => {
    const r = toChatEvent(ev("session.created", { sessionID: "ses_1", info: SESSION_INFO }));
    expect(r).toEqual({
      kind: "sessionMeta",
      meta: {
        sessionID: "ses_1",
        title: "Mein Chat",
        updatedAt: 200,
        model: undefined,
        deleted: false
      }
    });
  });

  it("mappt session.created im flachen durable-Format (Live-Shape 2.3.0)", () => {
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

  it("mappt session.deleted im flachen Format (nur sessionID)", () => {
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

  it("mappt session.deleted mit deleted=true und Modell-Referenz", () => {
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

  it("toleriert kaputtes info-Objekt (Fallback auf flache Form)", () => {
    // info ist kein Objekt -> die flache Form wird genutzt (sessionID genügt).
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

  it("liefert null bei fehlender sessionID", () => {
    expect(toChatEvent(ev("session.updated", { info: SESSION_INFO }))).toBeNull();
  });

  it("mappt session.renamed (Top-Level-created als updatedAt)", () => {
    const r = toChatEvent(
      evAt("session.renamed", { sessionID: "ses_1", title: "Neuer Titel" }, 999)
    );
    expect(r).toEqual({
      kind: "sessionMeta",
      meta: {
        sessionID: "ses_1",
        title: "Neuer Titel",
        updatedAt: 999,
        model: undefined,
        deleted: false
      }
    });
    expect(toChatEvent(ev("session.renamed", { sessionID: "ses_1" }))).toBeNull();
  });
});

describe("toChatEvent: Agent-Wechsel", () => {
  it("mappt den Server-Namen session.agent.switched", () => {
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

  it("mappt den SDK-Namen session.next.agent.switched (Fallback)", () => {
    const r = toChatEvent(
      ev("session.next.agent.switched", { sessionID: "ses_1", agent: "build" })
    );
    expect(r).toEqual({ kind: "agentSwitched", sessionID: "ses_1", agent: "build" });
  });

  it("liefert null bei fehlenden Pflichtfeldern", () => {
    expect(toChatEvent(ev("session.agent.switched", { agent: "plan" }))).toBeNull();
    expect(toChatEvent(ev("session.agent.switched", { sessionID: "ses_1" }))).toBeNull();
    expect(toChatEvent(ev("session.agent.switched", {}))).toBeNull();
  });
});

describe("toChatEvent: Katalog-Benachrichtigungen (agent/model/command.updated)", () => {
  // Der Server sendet diese Events mit leerem `data` und nur dem Location
  // (beobachtet am Live-Server 2.3.x); die Payload ist für den Re-Fetch
  // irrelevant, daher wird sie nicht validiert.
  it("mappt agent.updated auf catalogChanged (agents)", () => {
    const r = toChatEvent(ev("agent.updated", {}));
    expect(r).toEqual({ kind: "catalogChanged", what: "agents" });
  });

  it("mappt model.updated auf catalogChanged (models)", () => {
    const r = toChatEvent(ev("model.updated", {}));
    expect(r).toEqual({ kind: "catalogChanged", what: "models" });
  });

  it("mappt command.updated auf catalogChanged (commands)", () => {
    const r = toChatEvent(ev("command.updated", {}));
    expect(r).toEqual({ kind: "catalogChanged", what: "commands" });
  });

  it("skill.updated → Skill-Katalog neu laden", () => {
    expect(toChatEvent(ev("skill.updated", {}))).toEqual({
      kind: "catalogChanged",
      what: "skills"
    });
  });

  it("ignoriert andere *-updated-Events (z. B. provider.updated) weiterhin", () => {
    expect(toChatEvent(ev("provider.updated", {}))).toBeNull();
  });
});

describe("toChatEvent: Busy-Status", () => {
  it("mappt busy, idle und retry", () => {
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

  it("liefert null bei unbekanntem Status-Typ", () => {
    expect(
      toChatEvent(ev("session.status", { sessionID: "ses_1", status: { type: "weird" } }))
    ).toBeNull();
  });

  it("mappt session.idle und Execution-Ende zu idle", () => {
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

  it("mappt session.execution.started zu busy", () => {
    expect(toChatEvent(ev("session.execution.started", { sessionID: "ses_1" }))).toEqual({
      kind: "busyStatus",
      sessionID: "ses_1",
      status: { type: "busy" }
    });
    expect(toChatEvent(ev("session.execution.started", {}))).toBeNull();
  });
});

describe("toChatEvent: Kompaktierung", () => {
  it("mappt session.next.compaction.ended zu compactionEnded", () => {
    expect(
      toChatEvent(ev("session.next.compaction.ended", { sessionID: "ses_1", timestamp: 42 }))
    ).toEqual({ kind: "compactionEnded", sessionID: "ses_1", timestamp: 42 });
  });

  it("liefert null ohne sessionID", () => {
    expect(toChatEvent(ev("session.next.compaction.ended", { timestamp: 42 }))).toBeNull();
  });
});

describe("toChatEvent: Fehler", () => {
  it("mappt Legacy-Fehler {name, data:{message}}", () => {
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

  it("mappt strukturierte Fehler {type, message, retryAfterMs}", () => {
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

  it("verwendet Fallback-Texte, wenn keine Nachricht da ist", () => {
    const r1 = toChatEvent(
      ev("session.error", { error: { name: "MessageOutputLengthError", data: {} } })
    );
    expect(r1).toMatchObject({
      kind: "sessionError",
      message: "Antwort wurde wegen des Längenlimits abgebrochen."
    });
    const r2 = toChatEvent(
      ev("session.error", { error: { type: "ContextOverflowError", message: "" } })
    );
    expect(r2).toMatchObject({ message: "Kontextlimit des Modells erreicht." });
  });

  it("mappt session.execution.failed wie session.error", () => {
    const r = toChatEvent(
      ev("session.execution.failed", {
        sessionID: "ses_1",
        error: { type: "ModelError", message: "ctx zu groß" }
      })
    );
    expect(r).toEqual({
      kind: "sessionError",
      sessionID: "ses_1",
      name: "ModelError",
      message: "ctx zu groß",
      retryable: false
    });
  });

  it("mappt ApiError mit isRetryable und ohne sessionID", () => {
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

  it("liefert null ohne nutzbaren Fehler", () => {
    expect(toChatEvent(ev("session.error", { sessionID: "ses_1" }))).toBeNull();
    expect(toChatEvent(ev("session.error", { error: { data: {} } }))).toBeNull();
    expect(
      toChatEvent(ev("session.execution.failed", { sessionID: "ses_1", error: "oops" }))
    ).toBeNull();
  });
});

describe("toChatEvent: Prompt-Echo", () => {
  it("mappt session.inbox.enqueued (Echotext, Dateien, Top-Level-created)", () => {
    const files = [{ uri: "file:///a.ts", name: "a.ts" }];
    const r = toChatEvent(
      evAt(
        "session.inbox.enqueued",
        {
          inboxID: "msg_1",
          sessionID: "ses_1",
          item: { type: "user", payload: { text: "Hallo", files }, delivery: "steer" }
        },
        1794990919732
      )
    );
    expect(r).toEqual({
      kind: "prompted",
      sessionID: "ses_1",
      messageID: "msg_1",
      text: "Hallo",
      files,
      timestamp: 1794990919732
    });
  });

  it("mappt session.inbox.enqueued mit gespeicherter Datei-Form ({data, mime})", () => {
    const files = [{ data: "QUJD", mime: "image/png", name: "bild.png" }];
    const r = toChatEvent(
      evAt(
        "session.inbox.enqueued",
        {
          inboxID: "msg_2",
          sessionID: "ses_1",
          item: { type: "user", payload: { text: "Schau", files }, delivery: "steer" }
        },
        1794990919733
      )
    );
    expect(r).toEqual({
      kind: "prompted",
      sessionID: "ses_1",
      messageID: "msg_2",
      text: "Schau",
      files,
      timestamp: 1794990919733
    });
  });

  it("verwirft nicht-user Items und fehlende inboxID", () => {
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

  it("mappt das Legacy-Format session.next.prompted", () => {
    const files = [{ uri: "file:///a.ts", name: "a.ts" }];
    const r = toChatEvent(
      ev("session.next.prompted", {
        sessionID: "ses_1",
        messageID: "msg_1",
        prompt: { text: "Hallo", files },
        timestamp: 123
      })
    );
    expect(r).toEqual({
      kind: "prompted",
      sessionID: "ses_1",
      messageID: "msg_1",
      text: "Hallo",
      files,
      timestamp: 123
    });
  });
});

describe("toChatEvent: Steps", () => {
  it("mappt step.started (Feld started, sonst Top-Level-created)", () => {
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

  it("mappt step.ended (ohne timestamp -> Top-Level-created)", () => {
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

  it("mappt step.failed (strukturiert und Legacy)", () => {
    expect(
      toChatEvent(
        evAt(
          "session.step.failed",
          {
            sessionID: "ses_1",
            assistantMessageID: "m1",
            error: { type: "ModelError", message: "kaputt" },
            tokens: {}
          },
          7
        )
      )
    ).toEqual({
      kind: "stepFailed",
      sessionID: "ses_1",
      assistantMessageID: "m1",
      message: "kaputt",
      timestamp: 7
    });
    expect(
      toChatEvent(
        ev("session.next.step.failed", {
          sessionID: "ses_1",
          assistantMessageID: "m1",
          error: { message: "Schritt fehlgeschlagen" },
          timestamp: 7
        })
      )
    ).toEqual({
      kind: "stepFailed",
      sessionID: "ses_1",
      assistantMessageID: "m1",
      message: "Schritt fehlgeschlagen",
      timestamp: 7
    });
    expect(
      toChatEvent(
        ev("session.step.failed", { sessionID: "ses_1", assistantMessageID: "m1", error: "x" })
      )
    ).toMatchObject({ kind: "stepFailed", message: "Schritt fehlgeschlagen" });
  });
});

describe("toChatEvent: Text- und Reasoning-Deltas", () => {
  it("mappt Text-Events mit ordinal (partID = text-<ordinal>)", () => {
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
          { sessionID: "s", assistantMessageID: "m", ordinal: 2, text: "Hallo Welt" },
          11
        )
      )
    ).toEqual({
      kind: "textEnded",
      sessionID: "s",
      assistantMessageID: "m",
      partID: "text-2",
      text: "Hallo Welt",
      timestamp: 11
    });
  });

  it("mappt Reasoning-Events analog (partID = reasoning-<ordinal>)", () => {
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

  it("mappt Legacy-Events mit textID/reasoningID (partID = <art>-<id>)", () => {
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
          text: "Hallo Welt",
          timestamp: 2
        })
      )
    ).toEqual({
      kind: "textEnded",
      sessionID: "s",
      assistantMessageID: "m",
      partID: "text-t1",
      text: "Hallo Welt",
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

  it("verwirft Events ohne Part-Kennung", () => {
    expect(
      toChatEvent(ev("session.text.started", { sessionID: "s", assistantMessageID: "m" }))
    ).toBeNull();
    expect(
      toChatEvent(ev("session.reasoning.delta", { sessionID: "s", assistantMessageID: "m" }))
    ).toBeNull();
  });
});

describe("toChatEvent: Tools", () => {
  const base = { sessionID: "s", assistantMessageID: "m", callID: "c1" };

  it("mappt den Tool-Lebenszyklus (echte Namen)", () => {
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
      toChatEvent(ev("session.tool.progress", { ...base, metadata: { title: "Lesen..." } }))
    ).toMatchObject({ kind: "toolProgress", summary: "Lesen..." });
    expect(
      toChatEvent(
        ev("session.tool.success", {
          ...base,
          content: [
            { type: "text", text: "Gelesen" },
            { type: "file", uri: "file:///tmp/a.ts" }
          ]
        })
      )
    ).toMatchObject({
      kind: "toolSuccess",
      summary: "Gelesen\n[Datei: a.ts]",
      outputPaths: ["file:///tmp/a.ts"]
    });
    expect(
      toChatEvent(
        ev("session.tool.failed", { ...base, error: { type: "ToolError", message: "Datei fehlt" } })
      )
    ).toMatchObject({ kind: "toolFailed", error: "Datei fehlt" });
  });

  it("mappt den Legacy-Lebenszyklus (session.next.tool.*)", () => {
    const baseNext = { ...base, timestamp: 1 };
    expect(
      toChatEvent(ev("session.next.tool.input.started", { ...baseNext, name: "read" }))
    ).toMatchObject({ kind: "toolInputStarted", name: "read", timestamp: 1 });
    expect(
      toChatEvent(
        ev("session.next.tool.success", {
          ...baseNext,
          content: [{ type: "text", text: "Gelesen" }],
          outputPaths: ["/tmp/a.ts"]
        })
      )
    ).toMatchObject({ kind: "toolSuccess", summary: "Gelesen", outputPaths: ["/tmp/a.ts"] });
  });

  it("liefert null ohne assistantMessageID", () => {
    expect(toChatEvent(ev("session.tool.called", { sessionID: "s", callID: "c1" }))).toBeNull();
    expect(
      toChatEvent(ev("session.next.tool.called", { sessionID: "s", callID: "c1" }))
    ).toBeNull();
  });
});

describe("toChatEvent: Shell", () => {
  it("mappt shell.started/ended mit verschachteltem shell-Objekt", () => {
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

  it("mappt das flache Legacy-Format", () => {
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

describe("toChatEvent: Retry, Permissions, Fragen", () => {
  it("mappt session.retry.scheduled", () => {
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

  it("mappt das Legacy-Format session.next.retried", () => {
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

  it("mappt permission.asked (v2-Felder und v1-Felder)", () => {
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

  it("mappt permission replied/rejected; ungültige Antwort wird verworfen", () => {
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

  it("mappt question.asked mit mehreren Fragen und resolved-Events", () => {
    const r = toChatEvent(
      ev("question.v2.asked", {
        id: "q_1",
        sessionID: "s",
        questions: [
          {
            header: "Farbe",
            question: "Welche Farbe?",
            options: [
              { label: "Rot", description: "" },
              { label: "Blau", description: "kühl" }
            ],
            multiple: false,
            custom: true
          },
          {
            header: "Größe",
            question: "Wie groß?",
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
          header: "Farbe",
          question: "Welche Farbe?",
          options: [
            { label: "Rot", description: "" },
            { label: "Blau", description: "kühl" }
          ],
          multiple: false,
          custom: true
        },
        {
          header: "Größe",
          question: "Wie groß?",
          options: [{ label: "M", description: "" }],
          multiple: true,
          custom: false
        }
      ]
    });
    expect(
      toChatEvent(
        ev("question.v2.replied", { sessionID: "s", requestID: "q_1", answers: [["Rot"]] })
      )
    ).toEqual({ kind: "questionResolved", sessionID: "s", requestID: "q_1" });
    expect(toChatEvent(ev("question.v2.rejected", { sessionID: "s", requestID: "q_1" }))).toEqual({
      kind: "questionResolved",
      sessionID: "s",
      requestID: "q_1"
    });
  });

  it("ersetzt question.asked ohne gültige Fragen durch eine Platzhalter-Frage", () => {
    // Regression: ein leeres/ungültiges Event wurde still verworfen, wodurch
    // die Session ewig "busy" blieb, ohne dass eine Karte erschien.
    const placeholder = {
      header: "Frage",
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

  it("erlaubt ohne Optionen immer die Freitext-Antwort", () => {
    expect(
      toChatEvent(
        ev("question.v2.asked", {
          id: "q_1",
          sessionID: "s",
          questions: [{ header: "Farbe", question: "Welche?", options: [] }]
        })
      )
    ).toMatchObject({
      kind: "questionAsked",
      questions: [
        { header: "Farbe", question: "Welche?", options: [], multiple: false, custom: true }
      ]
    });
  });

  it("mappt form.created (Frage-Form, Server 2.3.2) zu questionAsked", () => {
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
              title: "Farbe",
              description: "Welche Farbe magst du?",
              type: "string",
              options: [
                { value: "red", label: "Rot", description: "" },
                { value: "blue", label: "Blau", description: "kühl" }
              ],
              custom: true
            },
            {
              key: "q1",
              title: "Größe",
              description: "Mehrere möglich.",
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
          header: "Farbe",
          question: "Welche Farbe magst du?",
          options: [
            { label: "Rot", description: "", value: "red" },
            { label: "Blau", description: "kühl", value: "blue" }
          ],
          multiple: false,
          custom: true
        },
        {
          key: "q1",
          header: "Größe",
          question: "Mehrere möglich.",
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

  it("mappt form.replied und form.cancelled zu questionResolved", () => {
    expect(
      toChatEvent(ev("form.replied", { id: "frm_1", sessionID: "s", answer: { q0: "Rot" } }))
    ).toEqual({ kind: "questionResolved", sessionID: "s", requestID: "frm_1" });
    expect(toChatEvent(ev("form.cancelled", { id: "frm_1", sessionID: "s" }))).toEqual({
      kind: "questionResolved",
      sessionID: "s",
      requestID: "frm_1"
    });
  });

  it("ignoriert form.created ohne Frage-Kind und ungueltige Formen", () => {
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

  it("ersetzt form.created ohne gueltige Felder durch eine Platzhalter-Frage", () => {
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
      questions: [{ header: "Frage", question: "", options: [], multiple: false, custom: true }]
    });
  });
});

describe("contentText", () => {
  it("fugt Text- und Datei-Content zusammen", () => {
    expect(
      contentText([
        { type: "text", text: "Erste Zeile" },
        { type: "file", name: "a.ts" },
        { type: "file", uri: "file:///b.ts" },
        { type: "file" },
        "unseriös"
      ] as never)
    ).toBe("Erste Zeile\n[Datei: a.ts]\n[Datei: b.ts]\n[Datei: ?]");
  });

  it("liefert leere Zeichenkette bei leerem oder fehlendem Content", () => {
    expect(contentText(undefined)).toBe("");
    expect(contentText([])).toBe("");
  });

  it("kürzt lange Inhalte", () => {
    const long = "x".repeat(2500);
    expect(contentText([{ type: "text", text: long }] as never)).toHaveLength(2000);
    expect(contentText([{ type: "text", text: long }] as never, 50)).toBe("x".repeat(49) + "…");
  });
});

describe("truncateText", () => {
  it("kürzt nur bei Überschreitung", () => {
    expect(truncateText("kurz", 10)).toBe("kurz");
    expect(truncateText("123456", 4)).toBe("123…");
    expect(truncateText("123456", 6)).toBe("123456");
  });
});
