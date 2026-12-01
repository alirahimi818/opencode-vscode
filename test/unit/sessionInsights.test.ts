/**
 * Subagent-Status (Jobs-API), Änderungen eines Chats (Session-Diff) und
 * Aufgabenliste (`experimental.todo`): Event-Parsing, Protokoll und
 * Konfigurations-Helfer. Formen live verifiziert gegen Server 2.4.3.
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
  id: "ses_kind",
  sessionID: "ses_eltern",
  title: "count lines",
  time: { started: 1 },
  childSessionID: "ses_kind",
  agent: "General",
  description: "count lines"
};

describe("experimental.job.updated → jobUpdated", () => {
  it("bildet die Server-Status ab (error → failed)", () => {
    for (const [server, mapped] of [
      ["running", "running"],
      ["completed", "completed"],
      ["cancelled", "cancelled"],
      ["error", "failed"]
    ] as const) {
      expect(toChatEvent(jobEvent({ ...SUBAGENT_JOB, status: server }))).toEqual({
        kind: "jobUpdated",
        job: {
          id: "ses_kind",
          kind: "subagent",
          sessionID: "ses_eltern",
          status: mapped,
          title: "count lines",
          childSessionID: "ses_kind",
          agent: "General",
          description: "count lines",
          started: 1
        }
      });
    }
  });

  it("Shell-Jobs werden ebenfalls geliefert, unbekannte Status nicht", () => {
    expect(
      toChatEvent(
        jobEvent({
          kind: "shell",
          id: "sh_1",
          sessionID: "ses_kind",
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

describe("Protokoll", () => {
  it("Webview → Extension: Änderungen, Aufgabenliste", () => {
    expect(isWebviewMessage({ type: "loadChanges" })).toBe(true);
    expect(isWebviewMessage({ type: "loadChanges", x: 1 })).toBe(false);
    expect(isWebviewMessage({ type: "openChange", file: "src/a.ts" })).toBe(true);
    expect(isWebviewMessage({ type: "openChange", file: "" })).toBe(false);
    expect(isWebviewMessage({ type: "setTodo", enabled: true })).toBe(true);
    expect(isWebviewMessage({ type: "setTodo", enabled: "ja" })).toBe(false);
  });

  it("Extension → Webview: sessionChanges, subagentStatus, features", () => {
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
  it("liest den Wert (fehlt → undefined)", () => {
    expect(todoFlag('{ "experimental": { "todo": true } }')).toBe(true);
    expect(todoFlag('{ "experimental": { "todo": false } }')).toBe(false);
    expect(todoFlag('{ "experimental": {} }')).toBeUndefined();
    expect(todoFlag("")).toBeUndefined();
  });

  it("setzt den Wert und erhält Kommentare", () => {
    const text = '{\n  // meine Config\n  "model": "x/y"\n}\n';
    const on = setTodoFlag(text, true);
    expect(on).toContain("// meine Config");
    expect(todoFlag(on)).toBe(true);
    expect(todoFlag(setTodoFlag(on, false))).toBe(false);
    expect(todoFlag(setTodoFlag("", true))).toBe(true);
  });
});

describe("Tool-Diffs (edit: metadata.files)", () => {
  const PATCH =
    "Index: a.txt\n===================================================================\n" +
    "--- a.txt\n+++ a.txt\n@@ -1,2 +1,2 @@\n hello\n-world\n+planet\n";
  const files = [{ file: "a.txt", patch: PATCH, status: "modified", additions: 1, deletions: 1 }];

  it("fileDiffsOf liest metadata.files und kürzt sehr große Patches", () => {
    expect(fileDiffsOf({ files })).toEqual([
      { file: "a.txt", status: "modified", additions: 1, deletions: 1, patch: PATCH }
    ]);
    expect(fileDiffsOf({ truncated: false })).toBeUndefined();
    const big = fileDiffsOf({ files: [{ ...files[0], patch: "x".repeat(25000) }] })!;
    expect(big[0]!.patch.length).toBe(20000);
    expect(big[0]!.truncated).toBe(true);
  });

  it("Live-Event session.tool.success trägt die Diffs (live verifiziert 2.4.3)", () => {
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

  it("Historie: abgeschlossenes edit → fileDiffs am Tool-Part", () => {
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

  it("Protokoll: openToolDiff", () => {
    expect(isWebviewMessage({ type: "openToolDiff", file: "a.txt", patch: PATCH })).toBe(true);
    expect(isWebviewMessage({ type: "openToolDiff", file: "", patch: PATCH })).toBe(false);
  });
});

describe("Suche im Chat: Protokoll", () => {
  it("searchState (Webview → Extension) und openSearch (Extension → Webview)", () => {
    expect(isWebviewMessage({ type: "searchState", open: true })).toBe(true);
    expect(isWebviewMessage({ type: "searchState" })).toBe(false);
    expect(isExtensionMessage({ type: "openSearch" })).toBe(true);
    expect(isExtensionMessage({ type: "openSearch", x: 1 })).toBe(false);
  });
});

describe("Entwürfe & Verlauf: Protokoll", () => {
  it("saveDraft, promptHistory, chatState.draft", () => {
    expect(isWebviewMessage({ type: "saveDraft", sessionID: "", text: "x" })).toBe(true);
    expect(isWebviewMessage({ type: "saveDraft", sessionID: "ses_1" })).toBe(false);
    expect(isExtensionMessage({ type: "promptHistory", items: ["a", "b"] })).toBe(true);
    expect(isExtensionMessage({ type: "promptHistory", items: [1] })).toBe(false);
  });
});

describe("Senden: Zustellart im Protokoll", () => {
  it("delivery steer/queue/interrupt, sonst abgelehnt", () => {
    for (const delivery of ["steer", "queue", "interrupt"]) {
      expect(isWebviewMessage({ type: "send", text: "x", attachments: [], delivery })).toBe(true);
    }
    expect(isWebviewMessage({ type: "send", text: "x", attachments: [], delivery: "now" })).toBe(
      false
    );
  });
});

describe("Subagent-Ergebnis: Hülle von Server 2.4.x", () => {
  it("entfernt <background-result …> wie <subagent …>", async () => {
    const { stripSubagentEnvelope } = await import("../../src/chat/agentParts");
    expect(
      stripSubagentEnvelope(
        '<background-result kind="subagent" sessionID="ses_1" state="completed">\n\nFertig.\n</background-result>'
      )
    ).toBe("Fertig.");
    expect(stripSubagentEnvelope('<subagent sessionID="ses_1">\nok\n</subagent>')).toBe("ok");
  });
});
