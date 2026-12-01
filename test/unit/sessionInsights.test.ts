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

describe("experimental.job.updated → subagentJob", () => {
  it("bildet die Server-Status ab (error → failed)", () => {
    for (const [server, mapped] of [
      ["running", "running"],
      ["completed", "completed"],
      ["cancelled", "cancelled"],
      ["error", "failed"]
    ] as const) {
      expect(toChatEvent(jobEvent({ ...SUBAGENT_JOB, status: server }))).toEqual({
        kind: "subagentJob",
        sessionID: "ses_eltern",
        childID: "ses_kind",
        status: mapped
      });
    }
  });

  it("ignoriert andere Job-Arten und unbekannte Status", () => {
    expect(
      toChatEvent(
        jobEvent({ kind: "shell", id: "sh_1", sessionID: "ses_kind", status: "completed" })
      )
    ).toBeNull();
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
