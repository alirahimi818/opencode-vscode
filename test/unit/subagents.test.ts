import { describe, expect, it } from "vitest";
import type { SessionMessage } from "@opencode-ai/sdk/v2/types";
import {
  childSessionOf,
  stripSubagentEnvelope,
  subagentOf,
  subagentResultOf,
  todosOf
} from "../../src/chat/agentParts";
import { messagesToViews } from "../../src/chat/history";
import { toChatEvent, type ChatEvent } from "../../src/chat/chatEvent";
import { createChatSessionState, messagesOf, reduceChatEvent } from "../../src/chat/chatState";
import { isWebviewMessage } from "../../src/protocol";
import { revertPatchOf, toAgentViews, toRevertView } from "../../src/chat/sessions";
import { toPromptInput } from "../../src/chat/context";
import {
  agentAuthoringPrompt,
  agentFileCandidates,
  agentFilePath,
  agentTemplate
} from "../../src/chat/agentTemplate";

const CHILD = "ses_e11ba5108ffeygpqH7VZXGcAHS";
const RUNNING_TEXT = `The subagent is working in the background (sessionID: ${CHILD}). You will receive …`;

describe("agentParts", () => {
  it("erkennt Subagent-Aufrufe (subagent/task) mit Agent und Beschreibung", () => {
    expect(
      subagentOf("subagent", { agent: "explore", description: "Logs prüfen", prompt: "x" })
    ).toEqual({ agent: "explore", description: "Logs prüfen" });
    expect(subagentOf("task", { subagent_type: "general" })).toEqual({
      agent: "general",
      description: ""
    });
    expect(subagentOf("read", { agent: "x" })).toBeUndefined();
  });

  it("findet die Kind-Session in Metadaten, strukturiertem Ergebnis oder Text", () => {
    expect(childSessionOf({ sessionID: CHILD, status: "running" })).toBe(CHILD);
    expect(childSessionOf(undefined, { childSessionID: CHILD })).toBe(CHILD);
    expect(childSessionOf({}, RUNNING_TEXT)).toBe(CHILD);
    expect(childSessionOf({ sessionID: "kein-ses" }, "nichts")).toBeUndefined();
  });

  it("liest Aufgabenlisten aus todowrite", () => {
    expect(
      todosOf("todowrite", {
        todos: [
          { content: "Tests", status: "completed" },
          { content: "Lint", status: "in_progress" },
          { content: "" },
          "kaputt"
        ]
      })
    ).toEqual([
      { content: "Tests", status: "completed" },
      { content: "Lint", status: "in_progress" }
    ]);
    expect(todosOf("todowrite", {})).toBeUndefined();
    expect(todosOf("edit", { todos: [] })).toBeUndefined();
  });

  it("erkennt Subagent-Ergebnisse und entfernt die <subagent>-Hülle", () => {
    expect(
      subagentResultOf(
        { source: "subagent", childID: CHILD, agent: "Explore", state: "completed" },
        "Logs"
      )
    ).toEqual({ childID: CHILD, agent: "Explore", state: "completed", description: "Logs" });
    expect(subagentResultOf({ source: "user" })).toBeUndefined();
    expect(
      stripSubagentEnvelope(
        `<subagent sessionID="${CHILD}" state="completed">\n\n## Ergebnis\nok\n</subagent>`
      )
    ).toBe("## Ergebnis\nok");
  });
});

describe("Historie: Subagenten und Aufgaben", () => {
  it("Tool-Part subagent → Karte mit Kind-Session; synthetic → Ergebnis", () => {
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
            name: "subagent",
            state: {
              status: "completed",
              input: { agent: "explore", description: "Logs prüfen", prompt: "…" },
              content: [{ type: "text", text: RUNNING_TEXT }],
              metadata: { sessionID: CHILD, status: "running" }
            }
          },
          {
            type: "tool",
            id: "t2",
            name: "todowrite",
            state: {
              status: "completed",
              input: { todos: [{ content: "A", status: "pending" }] },
              content: []
            }
          }
        ]
      },
      {
        id: "y1",
        time: { created: 2 },
        type: "synthetic",
        text: `<subagent sessionID="${CHILD}" state="completed">\n## Ergebnis\nalles gut\n</subagent>`,
        metadata: { source: "subagent", childID: CHILD, agent: "Explore", state: "completed" }
      },
      { id: "y2", time: { created: 3 }, type: "synthetic", text: "normaler Hinweis" }
    ] as unknown as SessionMessage[];
    const views = messagesToViews("s", msgs);
    expect(views[0]!.parts![0]!.subagent).toEqual({
      agent: "explore",
      description: "Logs prüfen",
      sessionID: CHILD
    });
    expect(views[0]!.parts![1]!.todos).toEqual([{ content: "A", status: "pending" }]);
    expect(views[1]).toMatchObject({
      role: "system",
      text: "## Ergebnis\nalles gut",
      subagentResult: { childID: CHILD, state: "completed", agent: "Explore" }
    });
    expect(views[2]).toMatchObject({ role: "system", text: "normaler Hinweis" });
    expect(views[2]!.subagentResult).toBeUndefined();
  });
});

describe("Live: Subagent-Events", () => {
  const ev = (type: string, data: Record<string, unknown>): Parameters<typeof toChatEvent>[0] =>
    ({ id: "evt_1", type, created: 5, data }) as unknown as Parameters<typeof toChatEvent>[0];

  it("toolSuccess trägt die Kind-Session (structured oder Text)", () => {
    const base = { sessionID: "s", assistantMessageID: "a1", callID: "c1" };
    expect(
      toChatEvent(
        ev("session.next.tool.success", { ...base, structured: { sessionID: CHILD }, content: [] })
      )
    ).toMatchObject({ kind: "toolSuccess", childSessionID: CHILD });
    expect(
      toChatEvent(
        ev("session.next.tool.success", {
          ...base,
          structured: {},
          content: [{ type: "text", text: RUNNING_TEXT }]
        })
      )
    ).toMatchObject({ kind: "toolSuccess", childSessionID: CHILD });
  });

  it("Server 2.3.2: Tool-Events mit `id` statt `callID` werden angeglichen (live verifiziert)", () => {
    const base = { sessionID: "s", assistantMessageID: "a1", id: "chatcmpl-tool-1" };
    expect(
      toChatEvent(ev("session.tool.input.started", { ...base, name: "subagent" }))
    ).toMatchObject({ kind: "toolInputStarted", callID: "chatcmpl-tool-1" });
    expect(
      toChatEvent(
        ev("session.tool.called", { ...base, input: { agent: "explore" }, executed: false })
      )
    ).toMatchObject({ kind: "toolCalled", callID: "chatcmpl-tool-1" });
    expect(
      toChatEvent(
        ev("session.tool.success", {
          ...base,
          content: [{ type: "text", text: RUNNING_TEXT }],
          metadata: { sessionID: CHILD, status: "running", truncated: false },
          executed: false
        })
      )
    ).toMatchObject({ kind: "toolSuccess", callID: "chatcmpl-tool-1", childSessionID: CHILD });
  });

  it("Subagent-Ergebnis kommt als session.inbox.enqueued (item synthetic)", () => {
    expect(
      toChatEvent(
        ev("session.inbox.enqueued", {
          inboxID: "msg_y1",
          sessionID: "s",
          item: {
            type: "synthetic",
            payload: {
              text: `<subagent sessionID="${CHILD}" state="completed">ok</subagent>`,
              description: "List files",
              metadata: { source: "subagent", childID: CHILD, agent: "Explore", state: "completed" }
            },
            delivery: "steer"
          }
        })
      )
    ).toMatchObject({
      kind: "synthetic",
      messageID: "msg_y1",
      description: "List files",
      metadata: { childID: CHILD }
    });
  });

  it("synthetic-Event → Nachricht (ID aus messageID, sonst Event-ID)", () => {
    expect(
      toChatEvent(
        ev("session.synthetic", {
          sessionID: "s",
          text: "x",
          metadata: { source: "subagent", childID: CHILD, state: "completed" }
        })
      )
    ).toMatchObject({ kind: "synthetic", messageID: "evt_1", metadata: { childID: CHILD } });
    expect(toChatEvent(ev("session.next.synthetic", { sessionID: "s" }))).toBeNull();
  });

  it("Reducer: Aufruf → Karte, Erfolg → Kind-Session, synthetic → Ergebnis-Nachricht", () => {
    const events: ChatEvent[] = [
      { kind: "stepStarted", sessionID: "s", assistantMessageID: "a1", timestamp: 1 } as ChatEvent,
      {
        kind: "toolInputStarted",
        sessionID: "s",
        assistantMessageID: "a1",
        callID: "c1",
        name: "subagent",
        timestamp: 2
      } as ChatEvent,
      {
        kind: "toolCalled",
        sessionID: "s",
        assistantMessageID: "a1",
        callID: "c1",
        tool: "subagent",
        input: { agent: "general", description: "E2E" },
        timestamp: 3
      },
      {
        kind: "toolSuccess",
        sessionID: "s",
        assistantMessageID: "a1",
        callID: "c1",
        summary: RUNNING_TEXT,
        childSessionID: CHILD,
        timestamp: 4
      },
      {
        kind: "synthetic",
        sessionID: "s",
        messageID: "y1",
        text: "<subagent>fertig</subagent>",
        metadata: { source: "subagent", childID: CHILD, agent: "General", state: "completed" },
        timestamp: 5
      }
    ];
    let st = createChatSessionState("s");
    for (const e of events) st = reduceChatEvent(st, e).state;
    const msgs = messagesOf(st);
    const part = msgs.find((m) => m.id === "a1")?.parts?.find((p) => p.id === "c1");
    expect(part?.subagent).toEqual({ agent: "general", description: "E2E", sessionID: CHILD });
    expect(msgs.find((m) => m.id === "y1")).toMatchObject({
      role: "system",
      text: "fertig",
      subagentResult: { childID: CHILD, state: "completed" }
    });
  });

  it("Protokoll: openSubagent/stopSubagent nur mit Session-ID", () => {
    expect(isWebviewMessage({ type: "openSubagent", sessionID: CHILD })).toBe(true);
    expect(isWebviewMessage({ type: "stopSubagent", sessionID: "x" })).toBe(false);
  });
});

describe("Agenten", () => {
  it("toAgentViews: versteckte raus, Name/Modus/Beschreibung", () => {
    expect(
      toAgentViews([
        { id: "build", name: "Build", mode: "primary", hidden: false, description: " Default " },
        { id: "title", name: "Title", mode: "primary", hidden: true },
        { id: "explore", mode: "subagent" },
        { id: "x", mode: "seltsam" },
        { name: "ohne-id" }
      ])
    ).toEqual([
      { id: "build", name: "Build", mode: "primary", description: "Default" },
      { id: "explore", name: "explore", mode: "subagent" },
      { id: "x", name: "x", mode: "all" }
    ]);
  });

  it("Agenten-Chips → agents[{name}] im Prompt", () => {
    expect(
      toPromptInput("los", [
        { id: "agent:explore", kind: "agent", label: "@explore", agentName: "explore" },
        { id: "agent:explore2", kind: "agent", label: "@explore", agentName: "explore" }
      ])
    ).toEqual({ text: "los", files: undefined, agents: [{ name: "explore" }] });
  });

  it("Dateien: Projekt .opencode/agents, Kandidaten inkl. agent/ und global", () => {
    expect(agentFilePath("project", "rev", "/w/p")).toBe("/w/p/.opencode/agents/rev.md");
    expect(agentFilePath("project", "rev")).toBeUndefined();
    expect(agentFilePath("global", "rev")).toMatch(/opencode\/agents\/rev\.md$/);
    const c = agentFileCandidates("rev", "/w/p").map((x) => x.file);
    expect(c[0]).toBe("/w/p/.opencode/agents/rev.md");
    expect(c[1]).toBe("/w/p/.opencode/agent/rev.md");
    expect(c.length).toBe(4);
  });

  it("Vorlage: Frontmatter + Prompt bzw. Gerüst", () => {
    expect(agentTemplate("Reviews: streng", "subagent", "Du prüfst.")).toBe(
      '---\ndescription: "Reviews: streng"\nmode: subagent\n---\n\nDu prüfst.\n'
    );
    expect(agentTemplate("x", "primary", "")).toContain("You are …");
    const p = agentAuthoringPrompt("rev", "prüft", "subagent", "/f.md", "nur TS");
    expect(p).toContain('"rev"');
    expect(p).toContain("/f.md");
    expect(p).toContain("nur TS");
  });

  it("Protokoll: attachAgent, useAgent, createAgent", () => {
    expect(isWebviewMessage({ type: "attachAgent", name: "explore" })).toBe(true);
    expect(isWebviewMessage({ type: "openCatalog", what: "agents" })).toBe(true);
    expect(
      isWebviewMessage({ type: "catalogAction", action: { kind: "useAgent", id: "plan" } })
    ).toBe(true);
    expect(
      isWebviewMessage({
        type: "catalogAction",
        action: {
          kind: "createAgent",
          name: "a",
          description: "b",
          mode: "all",
          prompt: "",
          scope: "global",
          how: "template"
        }
      })
    ).toBe(false);
  });
});

describe("Zurückspulen: Server-Formen", () => {
  const raw = {
    messageID: "msg_1",
    snapshot: "s",
    files: [
      { file: "a.ts", patch: "P", additions: 1, deletions: 2, status: "deleted" },
      { file: "b.ts", patch: "Q", additions: 3, deletions: 0, status: "seltsam" },
      { patch: "ohne-name" }
    ]
  };

  it("toRevertView: Dateien ohne Patches, unbekannter Status → modified", () => {
    expect(toRevertView(raw)).toEqual({
      messageID: "msg_1",
      files: [
        { file: "a.ts", status: "deleted", additions: 1, deletions: 2 },
        { file: "b.ts", status: "modified", additions: 3, deletions: 0 }
      ]
    });
    expect(toRevertView({ files: [] })).toBeUndefined();
    expect(toRevertView(null)).toBeUndefined();
  });

  it("revertPatchOf findet den Patch einer Datei", () => {
    expect(revertPatchOf(raw, "b.ts")).toBe("Q");
    expect(revertPatchOf(raw, "c.ts")).toBeUndefined();
  });

  it("Events staged/cleared/committed (live verifiziert)", () => {
    const e = (type: string, data: Record<string, unknown>) =>
      toChatEvent({ id: "e", type, created: 1, data } as unknown as Parameters<
        typeof toChatEvent
      >[0]);
    expect(e("session.revert.staged", { sessionID: "s", revert: raw })).toMatchObject({
      kind: "revertStaged",
      sessionID: "s"
    });
    expect(e("session.revert.cleared", { sessionID: "s" })).toEqual({
      kind: "revertCleared",
      sessionID: "s"
    });
    expect(e("session.revert.committed", { sessionID: "s", to: "msg_1" })).toEqual({
      kind: "revertCommitted",
      sessionID: "s"
    });
    expect(e("session.revert.staged", { sessionID: "s" })).toBeNull();
  });

  it("Protokoll: rewind nur mit Server-Nachrichten-ID", () => {
    expect(isWebviewMessage({ type: "rewind", messageID: "msg_1" })).toBe(true);
    expect(isWebviewMessage({ type: "rewind", messageID: "u-lokal" })).toBe(false);
    expect(isWebviewMessage({ type: "rewindConfirm" })).toBe(true);
    expect(isWebviewMessage({ type: "openRevertFile", file: "a.ts" })).toBe(true);
  });
});
