import { describe, expect, it } from "vitest";
import {
  automationCallOf,
  EXPIRES_TEXT,
  expiresText,
  newRuns,
  runIntervalMinutes,
  scheduledRunOf,
  type RunWatch,
  automationPayload,
  draftProblem,
  durationText,
  toAutomationView,
  toAutomationViews
} from "../../src/chat/automations";
import {
  isExtensionMessage,
  isWebviewMessage,
  type AutomationDraft,
  type AutomationView
} from "../../src/protocol";
import { messagesToViews } from "../../src/chat/history";
import { toChatEvent } from "../../src/chat/chatEvent";
import { createChatSessionState, messagesOf, reduceChatEvent } from "../../src/chat/chatState";

/** Real server payloads (server 2.4.3, captured live). */
const CRON = {
  id: "aut_259fdd327001zB15X1BG72CIZ7",
  name: "probe cron",
  projectID: "6ac859a4",
  sessionID: "ses_da6022d34ffexu5FBq16Wi2VuZ",
  directory: "/home/ali/development/opencode-chat",
  trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Berlin" },
  tz: "Europe/Berlin",
  action: { type: "prompt", prompt: "Say OK", to: { session: "ses_da6022d34ffexu5FBq16Wi2VuZ" } },
  status: "active",
  nextDueAt: 1796889600000,
  runCount: 0,
  time: { created: 1796806136614, updated: 1796806136614 }
};
const FIRED = {
  id: "aut_259fdfc51001yFUexWx31ExskG",
  name: "probe fire",
  projectID: "6ac859a4",
  sessionID: "ses_da6022d34ffexu5FBq16Wi2VuZ",
  directory: "/home/ali/development/opencode-chat",
  trigger: { type: "at", at: "2026-12-09T08:50:07.152Z" },
  tz: "Europe/Berlin",
  action: { type: "shell", command: "echo probe-ok" },
  status: "done",
  runCount: 1,
  lastRunAt: 1796806207153,
  lastOutcome: "fired",
  lastOutput: "Exit code: 0\nprobe-ok\n",
  time: { created: 1796806147152, updated: 1796806207153 }
};
const SUBAGENT = {
  ...CRON,
  id: "aut_3",
  name: "probe at",
  trigger: { type: "at", at: "2027-01-05T09:30" },
  action: { type: "prompt", prompt: "Say OK", to: { subagent: "explore" } },
  expires: 1797065336709,
  status: "paused",
  time: { created: 1796806136782, updated: 1796806136782 }
};

describe("automation views", () => {
  it("maps server info (prompt to own session, shell output, subagent, expiry)", () => {
    expect(toAutomationView(CRON)).toEqual({
      id: CRON.id,
      name: "probe cron",
      projectID: "6ac859a4",
      sessionID: CRON.sessionID,
      directory: CRON.directory,
      trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Berlin" },
      tz: "Europe/Berlin",
      action: { type: "prompt", prompt: "Say OK", session: CRON.sessionID },
      status: "active",
      nextDueAt: 1796889600000,
      runCount: 0,
      created: 1796806136614
    });
    expect(toAutomationView(FIRED)).toMatchObject({
      status: "done",
      action: { type: "shell", command: "echo probe-ok" },
      lastOutcome: "fired",
      lastOutput: "Exit code: 0\nprobe-ok\n",
      runCount: 1
    });
    expect(toAutomationView(FIRED)?.nextDueAt).toBeUndefined();
    expect(toAutomationView(SUBAGENT)).toMatchObject({
      action: { type: "prompt", prompt: "Say OK", subagent: "explore" },
      expires: 1797065336709,
      status: "paused"
    });
  });

  it("drops unusable entries and unknown outcomes; truncates long output", () => {
    expect(toAutomationView({ id: "aut_x", trigger: { type: "weird" }, action: {} })).toBe(
      undefined
    );
    expect(toAutomationView({ ...FIRED, lastOutcome: "exploded" })?.lastOutcome).toBeUndefined();
    const long = toAutomationView({ ...FIRED, lastOutput: "x".repeat(10000) });
    expect(long?.lastOutput?.length).toBeLessThan(4100);
  });

  it("sorts active before paused before finished, newest first", () => {
    const list = toAutomationViews({
      data: [FIRED, SUBAGENT, CRON, { ...CRON, id: "aut_new", time: { created: 1796806999999 } }]
    });
    expect(list.map((a) => a.id)).toEqual(["aut_new", CRON.id, "aut_3", FIRED.id]);
  });
});

describe("automation drafts", () => {
  const base: AutomationDraft = {
    name: "Daily tests",
    trigger: { type: "cron", cron: "0  9 * *   1-5", tz: "Europe/Berlin" },
    action: { type: "prompt", prompt: "  Run the tests  " },
    expires: "in 7 days"
  };

  it("builds the server body (session, normalized cron, trimmed prompt, expiry)", () => {
    expect(automationPayload("ses_1", base)).toEqual({
      sessionID: "ses_1",
      name: "Daily tests",
      trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Berlin" },
      action: { type: "prompt", prompt: "Run the tests" },
      expires: "in 7 days"
    });
  });

  it("subagent target, shell action; a one-shot never carries an expiry", () => {
    expect(
      automationPayload("ses_1", {
        name: "x",
        trigger: { type: "at", at: "2027-01-05T09:30" },
        action: { type: "prompt", prompt: "p", subagent: "explore" },
        expires: "in 1 day"
      })
    ).toEqual({
      sessionID: "ses_1",
      name: "x",
      trigger: { type: "at", at: "2027-01-05T09:30" },
      action: { type: "prompt", prompt: "p", to: { subagent: "explore" } }
    });
    expect(
      automationPayload("ses_1", {
        name: "x",
        trigger: { type: "every", every: "2 hours" },
        action: { type: "shell", command: " npm test " }
      }).action
    ).toEqual({ type: "shell", command: "npm test" });
  });

  it("validates name, trigger formats, text and expiry", () => {
    expect(draftProblem(base)).toBeNull();
    expect(draftProblem({ ...base, name: "  " })).toBe("name");
    expect(draftProblem({ ...base, name: "x".repeat(81) })).toBe("name");
    expect(draftProblem({ ...base, trigger: { type: "at", at: "tomorrow" } })).toBe("at");
    expect(draftProblem({ ...base, trigger: { type: "every", every: "90 seconds" } })).toBe(
      "every"
    );
    expect(draftProblem({ ...base, trigger: { type: "every", every: "1 day" } })).toBeNull();
    expect(draftProblem({ ...base, trigger: { type: "cron", cron: "0 9 * *" } })).toBe("cron");
    expect(draftProblem({ ...base, action: { type: "shell", command: " " } })).toBe("action");
    expect(draftProblem({ ...base, expires: "forever" })).toBe("expires");
  });

  it("duration text matches the server's form", () => {
    expect(durationText(1, "hours")).toBe("1 hour");
    expect(durationText(15, "minutes")).toBe("15 minutes");
  });
});

describe("automation messages", () => {
  it("webview → extension guards", () => {
    const draft: AutomationDraft = {
      name: "n",
      trigger: { type: "every", every: "1 hour" },
      action: { type: "prompt", prompt: "p" }
    };
    expect(isWebviewMessage({ type: "listAutomations" })).toBe(true);
    expect(isWebviewMessage({ type: "createAutomation", draft })).toBe(true);
    // Only the agent's tool creates event triggers / code actions.
    expect(
      isWebviewMessage({
        type: "createAutomation",
        draft: { ...draft, trigger: { type: "event", server: "s", event: "e" } }
      })
    ).toBe(false);
    expect(
      isWebviewMessage({ type: "createAutomation", draft: { ...draft, action: { type: "code" } } })
    ).toBe(false);
    expect(isWebviewMessage({ type: "automationAction", id: "aut_1", op: "pause" })).toBe(true);
    expect(isWebviewMessage({ type: "automationAction", id: "aut_1", op: "explode" })).toBe(false);
    expect(isWebviewMessage({ type: "automationAction", id: "ses_1", op: "delete" })).toBe(false);
  });

  it("extension → webview guards", () => {
    const items = toAutomationViews({ data: [CRON, FIRED, SUBAGENT] });
    expect(isExtensionMessage({ type: "automations", items, agents: ["explore"] })).toBe(true);
    expect(isExtensionMessage({ type: "automations", items: [{ id: 1 }], agents: [] })).toBe(false);
    expect(isExtensionMessage({ type: "automationCreated", ok: false, error: "x" })).toBe(true);
    expect(isExtensionMessage({ type: "openAutomations" })).toBe(true);
  });
});

describe("the agent's automation tools", () => {
  const INPUT = {
    name: "Daily tests",
    trigger: { type: "cron", cron: "0 9 * * 1-5" },
    action: { type: "prompt", prompt: "Run the tests" },
    expires: "in 7 days"
  };

  it("recognizes both tool names (model: automation_create, server: automation.create)", () => {
    const expected = {
      op: "create",
      name: "Daily tests",
      trigger: { type: "cron", cron: "0 9 * * 1-5" },
      action: { type: "prompt", prompt: "Run the tests" },
      expires: "in 7 days"
    };
    expect(automationCallOf("automation_create", INPUT)).toEqual(expected);
    expect(automationCallOf("automation.create", INPUT)).toEqual(expected);
    expect(automationCallOf("automation_pause", { id: "aut_1" })).toEqual({
      op: "pause",
      id: "aut_1"
    });
    expect(automationCallOf("automation_delete", {})).toEqual({ op: "delete" });
    // `list` and other tools stay plain tool rows.
    expect(automationCallOf("automation_list", {})).toBeUndefined();
    expect(automationCallOf("bash", INPUT)).toBeUndefined();
  });

  it("an input still streaming in (partial) gives a partial card", () => {
    expect(automationCallOf("automation_create", { name: "x" })).toEqual({
      op: "create",
      name: "x"
    });
  });

  it("history and live events carry the call", () => {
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
            name: "automation_create",
            state: { status: "completed", input: INPUT, content: [] }
          }
        ]
      }
    ] as unknown as Parameters<typeof messagesToViews>[1];
    expect(messagesToViews("s", msgs)[0]!.parts![0]!.automation?.name).toBe("Daily tests");

    const ev = (type: string, data: Record<string, unknown>) =>
      toChatEvent({ id: "e", type, created: 1, data } as unknown as Parameters<
        typeof toChatEvent
      >[0])!;
    const base = { sessionID: "s", assistantMessageID: "a1", callID: "c1" };
    let st = createChatSessionState("s");
    for (const e of [
      ev("session.tool.input.started", { ...base, name: "automation_create" }),
      ev("session.tool.called", { ...base, tool: "automation_create", input: INPUT })
    ]) {
      st = reduceChatEvent(st, e).state;
    }
    expect(messagesOf(st)[0]!.parts![0]!.automation).toMatchObject({
      op: "create",
      trigger: { type: "cron", cron: "0 9 * * 1-5" }
    });
  });
});

describe("scheduled runs: badge, frequency, keep-end, new runs", () => {
  it("reads metadata.automation (server run, run now, garbage)", () => {
    expect(
      scheduledRunOf({
        automation: { id: "aut_1", name: "Daily", run: 3, dueAt: 1, late: true }
      })
    ).toEqual({ id: "aut_1", name: "Daily", run: 3, late: true });
    expect(scheduledRunOf({ automation: { id: "aut_1", manual: true } })).toEqual({
      id: "aut_1",
      name: "aut_1",
      manual: true
    });
    expect(scheduledRunOf({ automation: { name: "no id" } })).toBeUndefined();
    expect(scheduledRunOf({ background: true })).toBeUndefined();
    expect(scheduledRunOf(undefined)).toBeUndefined();
  });

  it("live inbox echo and history carry the badge", () => {
    const meta = { automation: { id: "aut_1", name: "Daily", run: 2 } };
    const ev = toChatEvent({
      id: "e",
      type: "session.inbox.enqueued",
      created: 5,
      data: {
        sessionID: "s",
        inboxID: "msg_aut_1_2",
        item: {
          type: "user",
          payload: { text: "Run the tests", metadata: meta },
          delivery: "steer"
        }
      }
    } as unknown as Parameters<typeof toChatEvent>[0])!;
    const st = reduceChatEvent(createChatSessionState("s"), ev).state;
    expect(messagesOf(st)[0]!.scheduled).toEqual({ id: "aut_1", name: "Daily", run: 2 });

    const views = messagesToViews("s", [
      {
        id: "m1",
        type: "user",
        time: { created: 1 },
        text: "Run the tests",
        metadata: meta
      },
      { id: "m2", type: "user", time: { created: 2 }, text: "plain" }
    ] as unknown as Parameters<typeof messagesToViews>[1]);
    expect(views[0]!.scheduled?.run).toBe(2);
    expect(views[1]!.scheduled).toBeUndefined();
  });

  it("estimates how often a trigger runs", () => {
    expect(runIntervalMinutes({ type: "every", every: "5 minutes" })).toBe(5);
    expect(runIntervalMinutes({ type: "every", every: "1 hour" })).toBe(60);
    expect(runIntervalMinutes({ type: "every", every: "2 days" })).toBe(2880);
    expect(runIntervalMinutes({ type: "cron", cron: "* * * * *" })).toBe(1);
    expect(runIntervalMinutes({ type: "cron", cron: "*/10 * * * *" })).toBe(10);
    expect(runIntervalMinutes({ type: "cron", cron: "0,20,40 * * * *" })).toBe(20);
    expect(runIntervalMinutes({ type: "cron", cron: "0,50 * * * *" })).toBe(10);
    expect(runIntervalMinutes({ type: "cron", cron: "5 * * * *" })).toBe(60);
    expect(runIntervalMinutes({ type: "cron", cron: "0 */2 * * *" })).toBe(120);
    expect(runIntervalMinutes({ type: "cron", cron: "0 9 * * 1-5" })).toBeUndefined();
    expect(runIntervalMinutes({ type: "at", at: "2027-01-05T09:30" })).toBeUndefined();
  });

  it("keeps an end as relative text the server accepts", () => {
    const now = 1_000_000;
    expect(expiresText(now + 90 * 60_000, now)).toBe("in 2 hours");
    expect(expiresText(now + 30 * 60_000, now)).toBe("in 1 hour");
    expect(expiresText(now + 50 * 86_400_000, now)).toBe("in 50 days");
    expect(expiresText(now - 1, now)).toBeUndefined();
    for (const v of [expiresText(now + 3_600_000, now), expiresText(now + 60 * 86_400_000, now)]) {
      expect(v).toMatch(EXPIRES_TEXT);
    }
  });

  it("new runs: the first look only records, then growing counts", () => {
    const view = (id: string, runCount: number, lastRunAt?: number) =>
      ({ id, runCount, ...(lastRunAt ? { lastRunAt } : {}) }) as AutomationView;
    const watch: RunWatch = { primed: false, counts: new Map() };
    expect(newRuns(watch, [view("a", 3, 1)])).toEqual([]);
    expect(newRuns(watch, [view("a", 3, 1)])).toEqual([]);
    expect(newRuns(watch, [view("a", 4, 2)]).map((a) => a.id)).toEqual(["a"]);
    // Created and already run between two looks; one without a run stays quiet.
    expect(
      newRuns(watch, [view("a", 4, 2), view("b", 1, 3), view("c", 0)]).map((a) => a.id)
    ).toEqual(["b"]);
    // A project without schedules still primes (its first run notifies).
    const empty: RunWatch = { primed: false, counts: new Map() };
    expect(newRuns(empty, [])).toEqual([]);
    expect(newRuns(empty, [view("x", 1, 1)]).map((a) => a.id)).toEqual(["x"]);
  });
});

describe("message guards: run now, edit, server lifetime", () => {
  const draft = {
    name: "x",
    trigger: { type: "every", every: "1 hour" },
    action: { type: "shell", command: "true" }
  };
  it("accepts run/update with an aut_ id only", () => {
    expect(isWebviewMessage({ type: "automationAction", id: "aut_1", op: "run" })).toBe(true);
    expect(isWebviewMessage({ type: "automationAction", id: "aut_1", op: "edit" })).toBe(false);
    expect(isWebviewMessage({ type: "updateAutomation", id: "aut_1", draft })).toBe(true);
    expect(isWebviewMessage({ type: "updateAutomation", id: "ses_1", draft })).toBe(false);
    expect(
      isWebviewMessage({
        type: "updateAutomation",
        id: "aut_1",
        draft: { ...draft, trigger: { type: "event", server: "s", event: "e" } }
      })
    ).toBe(false);
  });
  it("serverLifetime is window or absent", () => {
    const base = { type: "automations", items: [], agents: [] };
    expect(isExtensionMessage({ ...base, serverLifetime: "window" })).toBe(true);
    expect(isExtensionMessage(base)).toBe(true);
    expect(isExtensionMessage({ ...base, serverLifetime: "forever" })).toBe(false);
  });
});
