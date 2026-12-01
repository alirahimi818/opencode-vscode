/**
 * Subagent status (jobs API), a chat's changes (session diff) and the
 * todo list (`experimental.todo`): event parsing, protocol and config
 * helpers. Shapes live verified against server 2.4.3.
 */
import { describe, expect, it } from "vitest";
import type { V2Event } from "@opencode-ai/sdk/v2/types";
import { toChatEvent } from "../../src/chat/chatEvent";
import { isExtensionMessage, isWebviewMessage } from "../../src/protocol";
import { setTodoFlag, todoFlag } from "../../src/chat/mcpConfig";
import { fileDiffsOf } from "../../src/chat/agentParts";
import { messagesToViews } from "../../src/chat/history";
import type { SessionMessage } from "@opencode-ai/sdk/v2/types";

function jobEvent(info: Record<string, unknown>): V2Event {
  return {
    id: "evt_1",
    created: 1,
    type: "experimental.job.updated",
    data: { info }
  } as unknown as V2Event;
}

const SUBAGENT_JOB = {
  kind: "subagent",
  id: "ses_child",
  sessionID: "ses_parent",
  title: "count lines",
  time: { started: 1 },
  childSessionID: "ses_child",
  agent: "General",
  description: "count lines"
};

describe("experimental.job.updated → jobUpdated", () => {
  it("maps the server statuses (error → failed)", () => {
    for (const [server, mapped] of [
      ["running", "running"],
      ["completed", "completed"],
      ["cancelled", "cancelled"],
      ["error", "failed"]
    ] as const) {
      expect(toChatEvent(jobEvent({ ...SUBAGENT_JOB, status: server }))).toEqual({
        kind: "jobUpdated",
        job: {
          id: "ses_child",
          kind: "subagent",
          sessionID: "ses_parent",
          status: mapped,
          title: "count lines",
          childSessionID: "ses_child",
          agent: "General",
          description: "count lines",
          started: 1
        }
      });
    }
  });

  it("shell jobs are delivered too, unknown statuses are not", () => {
    expect(
      toChatEvent(
        jobEvent({
          kind: "shell",
          id: "sh_1",
          sessionID: "ses_child",
          status: "completed",
          command: "wc -l a.txt",
          time: { started: 1, completed: 2 }
        })
      )
    ).toMatchObject({
      kind: "jobUpdated",
      job: { id: "sh_1", kind: "shell", command: "wc -l a.txt", status: "completed", completed: 2 }
    });
    expect(toChatEvent(jobEvent({ ...SUBAGENT_JOB, status: "paused" }))).toBeNull();
  });
});

describe("protocol", () => {
  it("webview → extension: changes, todo list", () => {
    expect(isWebviewMessage({ type: "loadChanges" })).toBe(true);
    expect(isWebviewMessage({ type: "loadChanges", x: 1 })).toBe(false);
    expect(isWebviewMessage({ type: "openChange", file: "src/a.ts" })).toBe(true);
    expect(isWebviewMessage({ type: "openChange", file: "" })).toBe(false);
    expect(isWebviewMessage({ type: "setTodo", enabled: true })).toBe(true);
    expect(isWebviewMessage({ type: "setTodo", enabled: "yes" })).toBe(false);
  });

  it("extension → webview: sessionChanges, subagentStatus, features", () => {
    const file = { file: "a.ts", status: "modified", additions: 1, deletions: 2 };
    expect(isExtensionMessage({ type: "sessionChanges", sessionID: "ses_1", files: [file] })).toBe(
      true
    );
    expect(
      isExtensionMessage({
        type: "sessionChanges",
        sessionID: "ses_1",
        files: [],
        loading: true,
        error: "x"
      })
    ).toBe(true);
    expect(
      isExtensionMessage({
        type: "sessionChanges",
        sessionID: "ses_1",
        files: [{ ...file, status: "renamed" }]
      })
    ).toBe(false);
    expect(
      isExtensionMessage({
        type: "subagentStatus",
        statuses: { ses_a: "running", ses_b: "cancelled" }
      })
    ).toBe(true);
    expect(isExtensionMessage({ type: "subagentStatus", statuses: { ses_a: "weird" } })).toBe(
      false
    );
    expect(isExtensionMessage({ type: "features", todo: false })).toBe(true);
    expect(isExtensionMessage({ type: "features" })).toBe(false);
  });
});

describe("experimental.todo in opencode.json", () => {
  it("reads the value (missing → undefined)", () => {
    expect(todoFlag('{ "experimental": { "todo": true } }')).toBe(true);
    expect(todoFlag('{ "experimental": { "todo": false } }')).toBe(false);
    expect(todoFlag('{ "experimental": {} }')).toBeUndefined();
    expect(todoFlag("")).toBeUndefined();
  });

  it("sets the value and keeps comments", () => {
    const text = '{\n  // my config\n  "model": "x/y"\n}\n';
    const on = setTodoFlag(text, true);
    expect(on).toContain("// my config");
    expect(todoFlag(on)).toBe(true);
    expect(todoFlag(setTodoFlag(on, false))).toBe(false);
    expect(todoFlag(setTodoFlag("", true))).toBe(true);
  });
});

describe("tool diffs (edit: metadata.files)", () => {
  const PATCH =
    "Index: a.txt\n===================================================================\n" +
    "--- a.txt\n+++ a.txt\n@@ -1,2 +1,2 @@\n hello\n-world\n+planet\n";
  const files = [{ file: "a.txt", patch: PATCH, status: "modified", additions: 1, deletions: 1 }];

  it("fileDiffsOf reads metadata.files and truncates very large patches", () => {
    expect(fileDiffsOf({ files })).toEqual([
      { file: "a.txt", status: "modified", additions: 1, deletions: 1, patch: PATCH }
    ]);
    expect(fileDiffsOf({ truncated: false })).toBeUndefined();
    const big = fileDiffsOf({ files: [{ ...files[0], patch: "x".repeat(25000) }] })!;
    expect(big[0]!.patch.length).toBe(20000);
    expect(big[0]!.truncated).toBe(true);
  });

  it("live event session.tool.success carries the diffs (live verified against 2.4.3)", () => {
    const ev = toChatEvent({
      id: "evt_1",
      created: 1,
      type: "session.tool.success",
      data: {
        sessionID: "ses_1",
        assistantMessageID: "msg_a",
        callID: "call_1",
        content: [{ type: "text", text: "Edit applied successfully." }],
        metadata: { files, truncated: false }
      }
    } as unknown as V2Event);
    expect(ev).toMatchObject({ kind: "toolSuccess", fileDiffs: [{ file: "a.txt" }] });
  });

  it("history: completed edit → fileDiffs on the tool part", () => {
    const views = messagesToViews("ses_1", [
      {
        id: "msg_a",
        type: "assistant",
        time: { created: 1 },
        content: [
          {
            type: "tool",
            id: "t1",
            name: "edit",
            state: {
              status: "completed",
              input: { path: "/w/a.txt", oldString: "world", newString: "planet" },
              content: [{ type: "text", text: "ok" }],
              metadata: { files, truncated: false }
            }
          }
        ]
      }
    ] as unknown as SessionMessage[]);
    expect(views[0]!.parts![0]!.fileDiffs).toEqual([
      { file: "a.txt", status: "modified", additions: 1, deletions: 1, patch: PATCH }
    ]);
  });

  it("protocol: openToolDiff", () => {
    expect(isWebviewMessage({ type: "openToolDiff", file: "a.txt", patch: PATCH })).toBe(true);
    expect(isWebviewMessage({ type: "openToolDiff", file: "", patch: PATCH })).toBe(false);
  });
});

describe("chat search: protocol", () => {
  it("searchState (webview → extension) and openSearch (extension → webview)", () => {
    expect(isWebviewMessage({ type: "searchState", open: true })).toBe(true);
    expect(isWebviewMessage({ type: "searchState" })).toBe(false);
    expect(isExtensionMessage({ type: "openSearch" })).toBe(true);
    expect(isExtensionMessage({ type: "openSearch", x: 1 })).toBe(false);
  });
});

describe("drafts & history: protocol", () => {
  it("saveDraft, promptHistory, chatState.draft", () => {
    expect(isWebviewMessage({ type: "saveDraft", sessionID: "", text: "x" })).toBe(true);
    expect(isWebviewMessage({ type: "saveDraft", sessionID: "ses_1" })).toBe(false);
    expect(isExtensionMessage({ type: "promptHistory", items: ["a", "b"] })).toBe(true);
    expect(isExtensionMessage({ type: "promptHistory", items: [1] })).toBe(false);
  });
});

describe("sending: delivery mode in the protocol", () => {
  it("delivery steer/queue/interrupt, anything else rejected", () => {
    for (const delivery of ["steer", "queue", "interrupt"]) {
      expect(isWebviewMessage({ type: "send", text: "x", attachments: [], delivery })).toBe(true);
    }
    expect(isWebviewMessage({ type: "send", text: "x", attachments: [], delivery: "now" })).toBe(
      false
    );
  });
});

describe("subagent result: envelope from server 2.4.x", () => {
  it("strips <background-result …> like <subagent …>", async () => {
    const { stripSubagentEnvelope } = await import("../../src/chat/agentParts");
    expect(
      stripSubagentEnvelope(
        '<background-result kind="subagent" sessionID="ses_1" state="completed">\n\nDone.\n</background-result>'
      )
    ).toBe("Done.");
    expect(stripSubagentEnvelope('<subagent sessionID="ses_1">\nok\n</subagent>')).toBe("ok");
  });
});
