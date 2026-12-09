/**
 * Integration test for scheduled prompts: a real `ChatController` with a
 * real `SessionService` (direct fetch) against the mock OpenCode server,
 * driven through the webview message channel like the real webview.
 *
 * Covered: the list is narrowed to the workspace's project (the server's
 * directory filter does not filter); a schedule goes into the webview's
 * chat; an empty chat first gets its own session (named after the
 * schedule); a server 400 reaches the form as its message; pause, resume
 * and delete refresh the list.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildClient } from "../../src/server/client";
import {
  ChatController,
  type ChatControllerActions,
  type ConfigSource,
  type MementoLike,
  type TitleStore,
  type WebviewLike
} from "../../src/chatController";
import type { ServerConfig } from "../../src/config";
import type { AutomationDraft, ExtensionToWebview, WebviewToExtension } from "../../src/protocol";
import { startMockOpencode, type MockOpencode } from "./mockOpencode";

const PW = "mock-password";
const DIR = "/mock/workspace";

/** Records posted messages; `receive` plays the webview → extension side. */
class FakeWebview implements WebviewLike {
  readonly messages: ExtensionToWebview[] = [];
  private listener: ((message: unknown) => void) | null = null;
  postMessage(message: unknown): void {
    this.messages.push(message as ExtensionToWebview);
  }
  onDidReceiveMessage(listener: (message: unknown) => void) {
    this.listener = listener;
    return { dispose: (): void => {} };
  }
  receive(msg: WebviewToExtension): void {
    this.listener?.(msg);
  }
  last<T extends ExtensionToWebview["type"]>(
    type: T
  ): Extract<ExtensionToWebview, { type: T }> | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m && m.type === type) return m as Extract<ExtensionToWebview, { type: T }>;
    }
    return undefined;
  }
  count(type: ExtensionToWebview["type"]): number {
    return this.messages.filter((m) => m.type === type).length;
  }
}

function makeConfig(baseUrl: string): ConfigSource {
  const cfg: ServerConfig = {
    baseUrl,
    password: PW,
    timeoutMs: 5000,
    defaultModel: "",
    includeWorkspace: false,
    autoStartServer: false,
    serverCommand: "opencode",
    followUpSuggestions: false,
    followUpSuggestionsModel: ""
  };
  return {
    get: async () => cfg,
    onDidChange: () => ({ dispose(): void {} }),
    dispose(): void {}
  };
}

function makeMemento(): MementoLike {
  const map = new Map<string, unknown>();
  return {
    get: <T>(key: string) => map.get(key) as T | undefined,
    update: async (key: string, value: unknown) => {
      if (value === undefined) map.delete(key);
      else map.set(key, value);
    }
  };
}

function makeTitles(): TitleStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    titleOf: (id) => map.get(id),
    set: async (id, title) => {
      map.set(id, title);
    },
    clear: async (id) => {
      map.delete(id);
    }
  };
}

const actions: ChatControllerActions = {
  copyText: () => {},
  insertAtCursor: () => {},
  openCodeFile: () => {},
  attachActiveFile: async () => null,
  attachSelection: async () => null,
  saveLocalFiles: async () => null
};

async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`waitFor: condition not met after ${timeoutMs} ms`);
}

const DRAFT: AutomationDraft = {
  name: "Daily tests",
  trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Berlin" },
  action: { type: "prompt", prompt: "Run the test suite and summarize failures." },
  expires: "in 7 days"
};

describe("scheduled prompts (mock server)", () => {
  let mock: MockOpencode;
  let controller: ChatController;
  let webview: FakeWebview;
  let titles: ReturnType<typeof makeTitles>;

  beforeEach(async () => {
    mock = await startMockOpencode({ password: PW, directory: DIR });
    webview = new FakeWebview();
    titles = makeTitles();
    controller = new ChatController({
      config: makeConfig(mock.baseUrl),
      titles,
      workspaceState: makeMemento(),
      actions,
      getWorkspace: () => ({ name: "mock", path: DIR }),
      notify: () => {},
      makeClient: (baseUrl, password) => buildClient({ baseUrl, password })
    });
    controller.registerWebview(webview);
    await controller.reconnect();
    await waitFor(() => mock.sseConnectionCount === 1);
  });

  afterEach(async () => {
    controller.dispose();
    await mock.stop();
  });

  it("lists only the workspace project's schedules", async () => {
    const base = {
      directory: DIR,
      trigger: { type: "every", every: "1 hour" },
      tz: "Europe/Berlin",
      action: { type: "shell", command: "true" },
      status: "active",
      runCount: 0,
      time: { created: 1, updated: 1 }
    };
    mock.addAutomation({ ...base, id: "aut_mine", name: "Mine", projectID: "proj_mock" });
    mock.addAutomation({ ...base, id: "aut_other", name: "Other", projectID: "proj_other" });
    webview.receive({ type: "listAutomations" });
    await waitFor(() => webview.last("automations") !== undefined);
    const msg = webview.last("automations")!;
    expect(msg.error).toBeUndefined();
    expect(msg.items.map((a) => a.id)).toEqual(["aut_mine"]);
  });

  it("schedules in the webview's chat", async () => {
    await controller.send("Hello", []);
    await waitFor(() => mock.sessionIDs().length === 1);
    const sessionID = mock.sessionIDs()[0]!;
    webview.receive({ type: "createAutomation", draft: DRAFT });
    await waitFor(() => webview.last("automationCreated") !== undefined);
    expect(webview.last("automationCreated")).toEqual({ type: "automationCreated", ok: true });
    const post = mock.requests.find(
      (r) => r.method === "POST" && r.path === "/api/experimental/automation"
    );
    expect(post?.body).toEqual({
      sessionID,
      name: "Daily tests",
      trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Berlin" },
      action: { type: "prompt", prompt: "Run the test suite and summarize failures." },
      expires: "in 7 days"
    });
    // No extra session; every webview gets the fresh list.
    expect(mock.sessionIDs()).toHaveLength(1);
    await waitFor(() => (webview.last("automations")?.items.length ?? 0) === 1);
    expect(webview.last("automations")!.items[0]).toMatchObject({
      name: "Daily tests",
      sessionID,
      status: "active"
    });
  });

  it("an empty chat first gets its own session, named after the schedule", async () => {
    expect(mock.sessionIDs()).toHaveLength(0);
    webview.receive({ type: "createAutomation", draft: DRAFT });
    await waitFor(() => webview.last("automationCreated") !== undefined);
    expect(webview.last("automationCreated")?.ok).toBe(true);
    expect(mock.sessionIDs()).toHaveLength(1);
    const sessionID = mock.sessionIDs()[0]!;
    expect(titles.map.get(sessionID)).toBe("Daily tests");
    // The webview now shows that chat.
    await waitFor(() => webview.last("chatState")?.sessionID === sessionID);
    const auto = mock.automation(mock.automationIDs()[0]!);
    expect(auto?.sessionID).toBe(sessionID);
  });

  it("an invalid draft is rejected before it reaches the server", async () => {
    await controller.send("Hello", []);
    await waitFor(() => mock.sessionIDs().length === 1);
    webview.receive({
      type: "createAutomation",
      draft: { ...DRAFT, trigger: { type: "every", every: "30 seconds" } }
    });
    // The draft check already rejects seconds – nothing reaches the server.
    await waitFor(() => webview.last("automationCreated") !== undefined);
    expect(webview.last("automationCreated")?.ok).toBe(false);
    expect(
      mock.requests.some((r) => r.method === "POST" && r.path === "/api/experimental/automation")
    ).toBe(false);
  });

  it("server errors reach the form with the server's message", async () => {
    await controller.send("Hello", []);
    await waitFor(() => mock.sessionIDs().length === 1);
    // Unknown session on the server side: 404 SessionNotFoundError.
    const sid = mock.sessionIDs()[0]!;
    await fetch(`${mock.baseUrl}/api/session/${sid}`, {
      method: "DELETE",
      headers: { Authorization: "Basic " + Buffer.from("opencode:" + PW).toString("base64") }
    });
    webview.receive({ type: "createAutomation", draft: DRAFT });
    await waitFor(() => webview.last("automationCreated") !== undefined);
    const res = webview.last("automationCreated")!;
    expect(res.ok).toBe(false);
    expect(res.error).toContain("session not found");
  });

  it("pause, resume and delete refresh the list", async () => {
    await controller.send("Hello", []);
    await waitFor(() => mock.sessionIDs().length === 1);
    webview.receive({ type: "createAutomation", draft: DRAFT });
    await waitFor(() => (webview.last("automations")?.items.length ?? 0) === 1);
    const id = mock.automationIDs()[0]!;

    webview.receive({ type: "automationAction", id, op: "pause" });
    await waitFor(() => webview.last("automations")?.items[0]?.status === "paused");
    webview.receive({ type: "automationAction", id, op: "resume" });
    await waitFor(() => webview.last("automations")?.items[0]?.status === "active");
    webview.receive({ type: "automationAction", id, op: "delete" });
    await waitFor(() => webview.last("automations")?.items.length === 0);
    expect(mock.automation(id)).toBeUndefined();
    expect(
      mock.requests.some(
        (r) => r.method === "DELETE" && r.path === `/api/experimental/automation/${id}`
      )
    ).toBe(true);
  });
});

describe("the agent's automation tools (mock server)", () => {
  it("a finished automation_create refreshes the list without the modal", async () => {
    const mock = await startMockOpencode({ password: PW, directory: DIR });
    const webview = new FakeWebview();
    const controller = new ChatController({
      config: makeConfig(mock.baseUrl),
      titles: makeTitles(),
      workspaceState: makeMemento(),
      actions,
      getWorkspace: () => ({ name: "mock", path: DIR }),
      notify: () => {},
      makeClient: (baseUrl, password) => buildClient({ baseUrl, password })
    });
    try {
      controller.registerWebview(webview);
      await controller.reconnect();
      await waitFor(() => mock.sseConnectionCount === 1);
      await controller.send("Remind me every morning", []);
      await waitFor(() => mock.sessionIDs().length === 1);
      const sessionID = mock.sessionIDs()[0]!;
      const before = webview.count("automations");
      const base = { sessionID, assistantMessageID: "msg_a1", callID: "call_1" };
      mock.sendEvent("session.step.started", {
        sessionID,
        assistantMessageID: "msg_a1",
        agent: "build",
        started: 1
      });
      mock.sendEvent("session.tool.input.started", { ...base, name: "automation_create" });
      mock.sendEvent("session.tool.called", {
        ...base,
        tool: "automation_create",
        input: {
          name: "Morning reminder",
          trigger: { type: "cron", cron: "0 9 * * *" },
          action: { type: "prompt", prompt: "Good morning" }
        }
      });
      // The tool created it on the server side.
      mock.addAutomation({
        id: "aut_tool",
        name: "Morning reminder",
        projectID: "proj_mock",
        sessionID,
        directory: DIR,
        trigger: { type: "cron", cron: "0 9 * * *" },
        tz: "Europe/Berlin",
        action: { type: "prompt", prompt: "Good morning", to: { session: sessionID } },
        status: "active",
        runCount: 0,
        time: { created: 1, updated: 1 }
      });
      mock.sendEvent("session.tool.success", {
        ...base,
        content: [{ type: "text", text: 'Created: aut_tool "Morning reminder"' }]
      });
      await waitFor(() => webview.count("automations") > before);
      expect(webview.last("automations")!.items.map((a) => a.id)).toEqual(["aut_tool"]);
      const card = webview
        .last("chatState")
        ?.messages.flatMap((m) => m.parts ?? [])
        .find((p) => p.automation);
      const updated = webview.messages
        .filter((m) => m.type === "partUpdated")
        .map((m) => (m as { part: { automation?: unknown } }).part)
        .find((p) => p.automation);
      expect(card ?? updated).toMatchObject({ automation: { op: "create" } });
    } finally {
      controller.dispose();
      await mock.stop();
    }
  });
});

describe("run now, edit, notifications, server lifetime (mock server)", () => {
  let mock: MockOpencode;
  let controller: ChatController;
  let webview: FakeWebview;
  let notes: Array<{ text: string; kind: string; label: string }>;
  let press: boolean;
  let opened: Array<string | null | undefined>;

  const session = (id: string) =>
    ({
      id,
      projectID: "proj_mock",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 1000, updated: 1000 },
      title: "Session " + id,
      location: { directory: DIR }
    }) as unknown as Parameters<MockOpencode["addSession"]>[0];

  const automation = (over: Record<string, unknown>) => ({
    id: "aut_p",
    name: "Daily report",
    projectID: "proj_mock",
    sessionID: "ses_b",
    directory: DIR,
    trigger: { type: "cron", cron: "0 9 * * 1-5" },
    tz: "Europe/Berlin",
    action: { type: "prompt", prompt: "Write the report", to: { session: "ses_b" } },
    status: "active",
    runCount: 0,
    time: { created: 1, updated: 1 },
    ...over
  });

  beforeEach(async () => {
    mock = await startMockOpencode({ password: PW, directory: DIR });
    mock.addSession(session("ses_a"));
    mock.addSession(session("ses_b"));
    webview = new FakeWebview();
    notes = [];
    press = false;
    opened = [];
    controller = new ChatController({
      config: makeConfig(mock.baseUrl),
      titles: makeTitles(),
      workspaceState: makeMemento(),
      actions: {
        ...actions,
        openEditorPanel: (initial) => {
          opened.push(initial);
        },
        notifyAction: async (text, kind, label) => {
          notes.push({ text, kind, label });
          return press;
        }
      },
      getWorkspace: () => ({ name: "mock", path: DIR }),
      notify: () => {},
      makeClient: (baseUrl, password) => buildClient({ baseUrl, password }),
      serverLifetime: () => "window",
      automationPollMs: 40,
      locale: "en"
    });
    controller.registerWebview(webview);
    await controller.reconnect();
    await waitFor(() => mock.sseConnectionCount === 1);
  });

  afterEach(async () => {
    controller.dispose();
    await mock.stop();
  });

  const requests = (path: string) =>
    mock.requests.filter((r) => r.method === "POST" && r.path === path);

  it("the list says when the server stops with this window", async () => {
    webview.receive({ type: "listAutomations" });
    await waitFor(() => webview.last("automations") !== undefined);
    expect(webview.last("automations")!.serverLifetime).toBe("window");
  });

  it("run now: a prompt goes to its chat like a server run and the view follows", async () => {
    mock.addAutomation(automation({}));
    webview.receive({ type: "switchSession", sessionID: "ses_a" });
    await waitFor(() => webview.last("chatState")?.sessionID === "ses_a");
    webview.receive({ type: "automationAction", id: "aut_p", op: "run" });
    await waitFor(() => requests("/api/session/ses_b/prompt").length === 1);
    expect(requests("/api/session/ses_b/prompt")[0]!.body).toEqual({
      text: "Write the report",
      delivery: "steer",
      metadata: { automation: { id: "aut_p", name: "Daily report", manual: true } }
    });
    // The webview now shows that chat; the echo carries the badge.
    await waitFor(() => webview.last("chatState")?.sessionID === "ses_b");
    await waitFor(() =>
      webview.messages.some(
        (m) => m.type === "messageAdded" && m.message.scheduled?.manual === true
      )
    );
  });

  it("run now: a subagent prompt addresses the agent, a shell command uses /shell", async () => {
    mock.addAutomation(
      automation({
        id: "aut_sub",
        action: { type: "prompt", prompt: "Check logs", to: { subagent: "explore" } }
      })
    );
    mock.addAutomation(
      automation({ id: "aut_sh", action: { type: "shell", command: "npm test" } })
    );
    webview.receive({ type: "automationAction", id: "aut_sub", op: "run" });
    await waitFor(() => requests("/api/session/ses_b/prompt").length === 1);
    expect(requests("/api/session/ses_b/prompt")[0]!.body).toMatchObject({
      text: "Check logs",
      agents: [{ name: "explore" }]
    });
    webview.receive({ type: "automationAction", id: "aut_sh", op: "run" });
    await waitFor(() => requests("/api/session/ses_b/shell").length === 1);
    expect(requests("/api/session/ses_b/shell")[0]!.body).toEqual({ command: "npm test" });
  });

  it("edit replaces: new one in the old chat (paused stays paused), old one deleted", async () => {
    mock.addAutomation(automation({ status: "paused" }));
    webview.receive({
      type: "updateAutomation",
      id: "aut_p",
      draft: {
        name: "Weekly report",
        trigger: { type: "cron", cron: "0 9 * * 1", tz: "Europe/Berlin" },
        action: { type: "prompt", prompt: "Write the weekly report" }
      }
    });
    await waitFor(() => webview.last("automationCreated") !== undefined);
    expect(webview.last("automationCreated")).toEqual({ type: "automationCreated", ok: true });
    expect(mock.automation("aut_p")).toBeUndefined();
    const ids = mock.automationIDs();
    expect(ids).toHaveLength(1);
    const created = mock.automation(ids[0]!)!;
    expect(created).toMatchObject({ name: "Weekly report", sessionID: "ses_b", status: "paused" });
  });

  it("edit of a deleted schedule answers with an error", async () => {
    webview.receive({
      type: "updateAutomation",
      id: "aut_gone",
      draft: {
        name: "x",
        trigger: { type: "every", every: "1 hour" },
        action: { type: "shell", command: "true" }
      }
    });
    await waitFor(() => webview.last("automationCreated") !== undefined);
    expect(webview.last("automationCreated")!.ok).toBe(false);
    expect(mock.automationIDs()).toEqual([]);
  });

  it("notifies a run in a chat that is not open; the button opens that chat", async () => {
    mock.addAutomation(automation({}));
    webview.receive({ type: "listAutomations" });
    await waitFor(() => webview.last("automations")?.items.length === 1);
    press = true;
    Object.assign(mock.automation("aut_p")!, {
      runCount: 1,
      lastRunAt: Date.now(),
      lastOutcome: "late"
    });
    await waitFor(() => notes.length === 1);
    expect(notes[0]).toMatchObject({ kind: "info", label: "Open chat" });
    expect(notes[0]!.text).toContain("Daily report");
    expect(notes[0]!.text).toContain("late");
    await waitFor(() => opened.length === 1);
    expect(opened).toEqual(["ses_b"]);
    // Only once per run.
    await new Promise((r) => setTimeout(r, 150));
    expect(notes).toHaveLength(1);
  });

  it("quiet for a prompt whose chat is open; a failed shell run always notifies", async () => {
    mock.addAutomation(automation({}));
    mock.addAutomation(
      automation({ id: "aut_sh", name: "Lint", action: { type: "shell", command: "npm run lint" } })
    );
    webview.receive({ type: "switchSession", sessionID: "ses_b" });
    await waitFor(() => webview.last("chatState")?.sessionID === "ses_b");
    webview.receive({ type: "listAutomations" });
    await waitFor(() => webview.last("automations")?.items.length === 2);
    const now = Date.now();
    Object.assign(mock.automation("aut_p")!, { runCount: 1, lastRunAt: now, lastOutcome: "fired" });
    Object.assign(mock.automation("aut_sh")!, {
      runCount: 1,
      lastRunAt: now,
      lastOutcome: "failed"
    });
    await waitFor(() => notes.length >= 1);
    await new Promise((r) => setTimeout(r, 150));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: "error", label: "Show output" });
    expect(notes[0]!.text).toContain("Lint");
  });
});
