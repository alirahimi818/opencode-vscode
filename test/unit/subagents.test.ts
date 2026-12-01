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
  it("detects subagent calls (subagent/task) with agent and description", () => {
    expect(
      subagentOf("subagent", { agent: "explore", description: "Check logs", prompt: "x" })
    ).toEqual({ agent: "explore", description: "Check logs" });
    expect(subagentOf("task", { subagent_type: "general" })).toEqual({
      agent: "general",
      description: ""
    });
    expect(subagentOf("read", { agent: "x" })).toBeUndefined();
  });

  it("finds the child session in metadata, structured result or text", () => {
    expect(childSessionOf({ sessionID: CHILD, status: "running" })).toBe(CHILD);
    expect(childSessionOf(undefined, { childSessionID: CHILD })).toBe(CHILD);
    expect(childSessionOf({}, RUNNING_TEXT)).toBe(CHILD);
    expect(childSessionOf({ sessionID: "not-ses" }, "nothing")).toBeUndefined();
  });

  it("reads todo lists from todowrite", () => {
    expect(
      todosOf("todowrite", {
        todos: [
          { content: "Tests", status: "completed" },
          { content: "Lint", status: "in_progress" },
          { content: "" },
          "broken"
        ]
      })
    ).toEqual([
      { content: "Tests", status: "completed" },
      { content: "Lint", status: "in_progress" }
    ]);
    expect(todosOf("todowrite", {})).toBeUndefined();
    expect(todosOf("edit", { todos: [] })).toBeUndefined();
  });

  it("detects subagent results and strips the <subagent> envelope", () => {
    expect(
      subagentResultOf(
        { source: "subagent", childID: CHILD, agent: "Explore", state: "completed" },
        "Logs"
      )
    ).toEqual({ childID: CHILD, agent: "Explore", state: "completed", description: "Logs" });
    expect(subagentResultOf({ source: "user" })).toBeUndefined();
    expect(
      stripSubagentEnvelope(
        `<subagent sessionID="${CHILD}" state="completed">\n\n## Result\nok\n</subagent>`
      )
    ).toBe("## Result\nok");
  });
});

describe("history: subagents and todos", () => {
  it("tool part subagent → card with child session; synthetic → result", () => {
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
              input: { agent: "explore", description: "Check logs", prompt: "…" },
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
        text: `<subagent sessionID="${CHILD}" state="completed">\n## Result\nall good\n</subagent>`,
        metadata: { source: "subagent", childID: CHILD, agent: "Explore", state: "completed" }
      },
      { id: "y2", time: { created: 3 }, type: "synthetic", text: "regular notice" }
    ] as unknown as SessionMessage[];
    const views = messagesToViews("s", msgs);
    expect(views[0]!.parts![0]!.subagent).toEqual({
      agent: "explore",
      description: "Check logs",
      sessionID: CHILD
    });
    expect(views[0]!.parts![1]!.todos).toEqual([{ content: "A", status: "pending" }]);
    expect(views[1]).toMatchObject({
      role: "system",
      text: "## Result\nall good",
      subagentResult: { childID: CHILD, state: "completed", agent: "Explore" }
    });
    expect(views[2]).toMatchObject({ role: "system", text: "regular notice" });
    expect(views[2]!.subagentResult).toBeUndefined();
  });
});

describe("live: subagent events", () => {
  const ev = (type: string, data: Record<string, unknown>): Parameters<typeof toChatEvent>[0] =>
    ({ id: "evt_1", type, created: 5, data }) as unknown as Parameters<typeof toChatEvent>[0];

  it("toolSuccess carries the child session (structured or text)", () => {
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

  it("server 2.3.2: tool events with `id` instead of `callID` are normalized (live verified)", () => {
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

  it("subagent result arrives as session.inbox.enqueued (item synthetic)", () => {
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

  it("synthetic event → message (ID from messageID, else event ID)", () => {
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

  it("reducer: call → card, success → child session, synthetic → result message", () => {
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
        text: "<subagent>done</subagent>",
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
      text: "done",
      subagentResult: { childID: CHILD, state: "completed" }
    });
  });

  it("protocol: openSubagent/stopSubagent only with a session ID", () => {
    expect(isWebviewMessage({ type: "openSubagent", sessionID: CHILD })).toBe(true);
    expect(isWebviewMessage({ type: "stopSubagent", sessionID: "x" })).toBe(false);
  });
});

describe("agents", () => {
  it("toAgentViews: hidden ones dropped, name/mode/description", () => {
    expect(
      toAgentViews([
        { id: "build", name: "Build", mode: "primary", hidden: false, description: " Default " },
        { id: "title", name: "Title", mode: "primary", hidden: true },
        { id: "explore", mode: "subagent" },
        { id: "x", mode: "weird" },
        { name: "no-id" }
      ])
    ).toEqual([
      { id: "build", name: "Build", mode: "primary", description: "Default" },
      { id: "explore", name: "explore", mode: "subagent" },
      { id: "x", name: "x", mode: "all" }
    ]);
  });

  it("agent chips → agents[{name}] in the prompt", () => {
    expect(
      toPromptInput("go", [
        { id: "agent:explore", kind: "agent", label: "@explore", agentName: "explore" },
        { id: "agent:explore2", kind: "agent", label: "@explore", agentName: "explore" }
      ])
    ).toEqual({ text: "go", files: undefined, agents: [{ name: "explore" }] });
  });

  it("files: project .opencode/agents, candidates incl. agent/ and global", () => {
    expect(agentFilePath("project", "rev", "/w/p")).toBe("/w/p/.opencode/agents/rev.md");
    expect(agentFilePath("project", "rev")).toBeUndefined();
    expect(agentFilePath("global", "rev")).toMatch(/opencode\/agents\/rev\.md$/);
    const c = agentFileCandidates("rev", "/w/p").map((x) => x.file);
    expect(c[0]).toBe("/w/p/.opencode/agents/rev.md");
    expect(c[1]).toBe("/w/p/.opencode/agent/rev.md");
    expect(c.length).toBe(4);
  });

  it("template: frontmatter + prompt or skeleton", () => {
    expect(agentTemplate("Reviews: strict", "subagent", "You review.")).toBe(
      '---\ndescription: "Reviews: strict"\nmode: subagent\n---\n\nYou review.\n'
    );
    expect(agentTemplate("x", "primary", "")).toContain("You are …");
    const p = agentAuthoringPrompt("rev", "reviews", "subagent", "/f.md", "TS only");
    expect(p).toContain('"rev"');
    expect(p).toContain("/f.md");
    expect(p).toContain("TS only");
  });

  it("protocol: attachAgent, useAgent, createAgent", () => {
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

describe("rewind: server shapes", () => {
  const raw = {
    messageID: "msg_1",
    snapshot: "s",
    files: [
      { file: "a.ts", patch: "P", additions: 1, deletions: 2, status: "deleted" },
      { file: "b.ts", patch: "Q", additions: 3, deletions: 0, status: "weird" },
      { patch: "no-name" }
    ]
  };

  it("toRevertView: files without patches, unknown status → modified", () => {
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

  it("revertPatchOf finds a file's patch", () => {
    expect(revertPatchOf(raw, "b.ts")).toBe("Q");
    expect(revertPatchOf(raw, "c.ts")).toBeUndefined();
  });

  it("events staged/cleared/committed (live verified)", () => {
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

  it("protocol: rewind only with a server message ID", () => {
    expect(isWebviewMessage({ type: "rewind", messageID: "msg_1" })).toBe(true);
    expect(isWebviewMessage({ type: "rewind", messageID: "u-local" })).toBe(false);
    expect(isWebviewMessage({ type: "rewindConfirm" })).toBe(true);
    expect(isWebviewMessage({ type: "openRevertFile", file: "a.ts" })).toBe(true);
  });
});
