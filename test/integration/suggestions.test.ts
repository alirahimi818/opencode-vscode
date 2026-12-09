/**
 * Integration test for the follow-up suggestion flow (setting
 * `followUpSuggestions`): a real `ChatController` with a real `SessionService`
 * (direct fetch) and the real SDK client, against the mock OpenCode server.
 *
 * After the final reply of a visible session (`idle`) the controller creates a
 * scratch session (agent "title"), sends a meta-prompt, and when the scratch
 * session settles it broadcasts the normalized suggestion to the target
 * composer and deletes the scratch session. A newer user prompt abandons the
 * in-flight run (interrupt + delete) and the stale reply is not broadcast.
 *
 * Edge cases covered: the `followUpSuggestionsModel` override reaches the
 * scratch session's create request; a final reply without assistant text
 * (tool-only) and a user stop do not start a scratch; a scratch session
 * error is discarded and the scratch is cleaned up.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelV2Info } from "@opencode-ai/sdk/v2/types";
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
import type { ExtensionToWebview } from "../../src/protocol";
import { startMockOpencode, type MockOpencode } from "./mockOpencode";

const PW = "mock-password";
const DIR = "/mock/workspace";

function modelFixture(): ModelV2Info {
  return {
    id: "qwen3.8-27b",
    providerID: "twos",
    name: "Qwen3.8 27B",
    api: { id: "aisdk", type: "aisdk", package: "@ai-sdk/openai-compatible" },
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    request: { headers: {}, body: {} },
    variants: [],
    time: { released: 0 },
    cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
    status: "active",
    enabled: true,
    limit: { context: 128000, output: 8192 }
  };
}

/** Records every message the controller posts to it. */
class FakeWebview implements WebviewLike {
  readonly messages: ExtensionToWebview[] = [];
  postMessage(message: unknown): void {
    this.messages.push(message as ExtensionToWebview);
  }
  onDidReceiveMessage(_listener: (message: unknown) => void) {
    return { dispose(): void {} };
  }
  /** The last broadcast `suggestion` (if any). */
  suggestion(): { sessionID: string; text: string } | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m && m.type === "suggestion") return { sessionID: m.sessionID, text: m.text };
    }
    return undefined;
  }
}

function makeConfig(baseUrl: string, over: Partial<ServerConfig> = {}): ConfigSource {
  const cfg: ServerConfig = {
    baseUrl,
    password: PW,
    timeoutMs: 5000,
    defaultModel: "",
    includeWorkspace: false,
    autoStartServer: false,
    serverCommand: "opencode",
    followUpSuggestions: true,
    followUpSuggestionsModel: "",
    ...over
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

function makeTitles(): TitleStore {
  return {
    titleOf: () => undefined,
    set: async () => {},
    clear: async () => {}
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

async function waitFor(cond: () => boolean, timeoutMs = 5000, stepMs = 10): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`waitFor: condition not met after ${timeoutMs} ms`);
}

async function waitForValue<T>(
  value: () => T | undefined,
  timeoutMs = 5000,
  stepMs = 10
): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = value();
    if (v !== undefined) return v;
    if (Date.now() >= end) throw new Error(`waitForValue: not met after ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

/** Drives a session from step start to `idle` (final reply = `text`). */
function driveTurn(mock: MockOpencode, sessionID: string, text: string, agent = "build"): void {
  const msg = `msg_${sessionID}`;
  mock.sendEvent("session.step.started", {
    sessionID,
    assistantMessageID: msg,
    agent,
    started: 1
  });
  mock.sendEvent("session.text.started", { sessionID, assistantMessageID: msg, ordinal: 0 });
  mock.sendEvent("session.text.delta", {
    sessionID,
    assistantMessageID: msg,
    ordinal: 0,
    delta: text
  });
  mock.sendEvent("session.text.ended", { sessionID, assistantMessageID: msg, ordinal: 0, text });
  mock.sendEvent("session.execution.succeeded", { sessionID });
}

/** The id of the non-target session (the scratch), once it exists. */
function scratchID(mock: MockOpencode, targetID: string): string | undefined {
  for (const id of mock.sessionIDs()) if (id !== targetID) return id;
  return undefined;
}

/**
 * Resolves the scratch id once the controller has fully set up the run:
 * the scratch's prompt request only reaches the server after the controller
 * has registered the scratch (hidden) and started the run, so waiting for it
 * (plus a settle for the HTTP round-trip) removes the race between driving
 * the scratch and the controller wiring up `suggestionRuns`.
 */
async function waitScratchReady(mock: MockOpencode, targetID: string): Promise<string> {
  const scratch = await waitForValue(() => scratchID(mock, targetID));
  await waitFor(() =>
    mock.requests.some((r) => r.method === "POST" && r.path === `/api/session/${scratch}/prompt`)
  );
  await new Promise((r) => setTimeout(r, 50));
  return scratch;
}

interface Harness {
  mock: MockOpencode;
  controller: ChatController;
  webview: FakeWebview;
  /** id of the session created by the first `send()` (the visible chat). */
  targetID: string;
  dispose(): Promise<void>;
}

async function makeHarness(over: Partial<ServerConfig> = {}): Promise<Harness> {
  const mock = await startMockOpencode({ password: PW, directory: DIR, models: [modelFixture()] });
  const webview = new FakeWebview();
  const controller = new ChatController({
    config: makeConfig(mock.baseUrl, over),
    titles: makeTitles(),
    workspaceState: makeMemento(),
    actions,
    getWorkspace: () => ({ name: "mock", path: DIR }),
    notify: () => {},
    makeClient: (baseUrl, password) => buildClient({ baseUrl, password })
  });
  controller.registerWebview(webview);
  await controller.reconnect();
  await waitFor(() => mock.sseConnectionCount === 1);
  await controller.send("Add a login page", []);
  const targetID = await waitForValue(() =>
    mock.sessionIDs().length === 1 ? mock.sessionIDs()[0] : undefined
  );
  return {
    mock,
    controller,
    webview,
    targetID,
    dispose: async () => {
      controller.dispose();
      await mock.stop();
    }
  };
}

describe("follow-up suggestions (mock server)", () => {
  let h: Harness | null = null;

  beforeEach(async () => {
    h = await makeHarness();
  });
  afterEach(async () => {
    if (h) await h.dispose();
    h = null;
  });

  it("broadcasts a normalized suggestion and removes the scratch session", async () => {
    const { mock, webview, targetID } = h!;
    driveTurn(mock, targetID, "Done, it is in src/login.ts.");
    // The scratch session is created asynchronously on idle.
    const scratch = await waitScratchReady(mock, targetID);
    expect(scratch).not.toBe(targetID);
    driveTurn(mock, scratch, "Run the test suite to verify the login flow.", "title");

    await waitFor(() => webview.suggestion() !== undefined);
    expect(webview.suggestion()).toEqual({
      sessionID: targetID,
      text: "Run the test suite to verify the login flow."
    });
    // The scratch was removed from the server.
    await waitFor(() => !mock.hasSession(scratch));
    // … via a real DELETE, and the scratch was created on the `title` agent.
    expect(
      mock.requests.some((r) => r.method === "DELETE" && r.path === `/api/session/${scratch}`)
    ).toBe(true);
    const scratchCreate = mock.requests.find(
      (r) =>
        r.method === "POST" &&
        r.path === "/api/session" &&
        (r.body as { agent?: string } | undefined)?.agent === "title"
    );
    expect(scratchCreate).toBeDefined();
    // The meta-prompt is carried in the flat `text` field (no tools/system).
    const scratchPrompt = mock.requests.find(
      (r) => r.method === "POST" && r.path === `/api/session/${scratch}/prompt`
    );
    const body = scratchPrompt?.body as { text?: string };
    expect(typeof body?.text).toBe("string");
    expect(body?.text).toContain("Add a login page");
    expect(body?.text).toContain("Done, it is in src/login.ts.");
  });

  it("normalizes a chatty reply (fence, label, quotes) to a one-liner", async () => {
    const { mock, webview, targetID } = h!;
    driveTurn(mock, targetID, "I refactored the parser.");
    const scratch = await waitScratchReady(mock, targetID);
    driveTurn(
      mock,
      scratch,
      '```text\nSuggestion: "Add property-based tests for the parser"\n```',
      "title"
    );
    await waitFor(() => webview.suggestion() !== undefined);
    expect(webview.suggestion()?.text).toBe("Add property-based tests for the parser");
    await waitFor(() => !mock.hasSession(scratch));
  });

  it("does nothing when the feature is disabled", async () => {
    // Rebuild with the flag off.
    if (h) await h.dispose();
    h = null;
    h = await makeHarness({ followUpSuggestions: false });
    const { mock, webview, targetID } = h;
    driveTurn(mock, targetID, "Done.");
    // Give any (buggy) async start a chance to run.
    await new Promise((r) => setTimeout(r, 120));
    expect(mock.sessionIDs()).toHaveLength(1);
    expect(webview.suggestion()).toBeUndefined();
  });

  it("ignores the idle of a session no webview shows (another window's scratch)", async () => {
    const { mock, webview } = h!;
    const creates = () =>
      mock.requests.filter((r) => r.method === "POST" && r.path === "/api/session").length;
    const before = creates();
    // Another VS Code window shares the server: its hidden scratch session
    // finishes a reply. Answering it with a scratch of our own would make
    // the windows trigger each other endlessly.
    driveTurn(mock, "ses_other_window_scratch", "Run the tests next.", "title");
    await new Promise((r) => setTimeout(r, 150));
    expect(creates()).toBe(before);
    expect(webview.suggestion()).toBeUndefined();
  });

  it("a newer prompt abandons the in-flight scratch run", async () => {
    const { mock, webview, targetID } = h!;
    driveTurn(mock, targetID, "First answer.");
    const scratch = await waitScratchReady(mock, targetID);
    // The user sends another prompt before the scratch settles.
    await h!.controller.send("Now add a logout button", []);
    // The in-flight scratch is interrupted and deleted.
    await waitFor(() => !mock.hasSession(scratch));
    expect(
      mock.requests.some(
        (r) => r.method === "POST" && r.path === `/api/session/${scratch}/interrupt`
      )
    ).toBe(true);
    expect(
      mock.requests.some((r) => r.method === "DELETE" && r.path === `/api/session/${scratch}`)
    ).toBe(true);
    // And the stale run must not broadcast a suggestion.
    await new Promise((r) => setTimeout(r, 120));
    expect(webview.suggestion()).toBeUndefined();
  });

  it("creates the scratch session with the overridden model", async () => {
    // Rebuild with a model override.
    if (h) await h.dispose();
    h = null;
    h = await makeHarness({ followUpSuggestionsModel: "acme/fast" });
    const { mock, targetID } = h;
    driveTurn(mock, targetID, "Done.");
    const scratch = await waitScratchReady(mock, targetID);
    // The scratch's create request (agent "title") carries the override.
    const create = mock.requests.find(
      (r) =>
        r.method === "POST" &&
        r.path === "/api/session" &&
        (r.body as { agent?: string } | undefined)?.agent === "title"
    );
    expect((create?.body as { model?: unknown } | undefined)?.model).toEqual({
      providerID: "acme",
      id: "fast"
    });
    // The normal flow still completes and the scratch is removed.
    driveTurn(mock, scratch, "Run the tests.", "title");
    await waitFor(() => !mock.hasSession(scratch));
  });

  it("does not start a scratch for a final reply without assistant text", async () => {
    const { mock, webview, targetID } = h!;
    // A turn that only calls a tool: no text parts at all.
    const msg = `msg_tool_${targetID}`;
    mock.sendEvent("session.step.started", {
      sessionID: targetID,
      assistantMessageID: msg,
      agent: "build",
      started: 1
    });
    mock.sendEvent("session.tool.called", {
      sessionID: targetID,
      assistantMessageID: msg,
      callID: "call_1",
      tool: "bash",
      input: { command: "npm test" }
    });
    mock.sendEvent("session.tool.success", {
      sessionID: targetID,
      assistantMessageID: msg,
      callID: "call_1"
    });
    mock.sendEvent("session.execution.succeeded", { sessionID: targetID });
    // Give any (buggy) async start a chance to run.
    await new Promise((r) => setTimeout(r, 120));
    expect(mock.sessionIDs()).toHaveLength(1);
    expect(webview.suggestion()).toBeUndefined();
  });

  it("discards the suggestion and cleans up the scratch on a scratch error", async () => {
    const { mock, webview, targetID } = h!;
    driveTurn(mock, targetID, "Done.");
    const scratch = await waitScratchReady(mock, targetID);
    mock.sendEvent("session.error", {
      sessionID: scratch,
      error: { name: "ModelError", data: { message: "provider down" } }
    });
    // The scratch is interrupted and deleted.
    await waitFor(() => !mock.hasSession(scratch));
    expect(
      mock.requests.some(
        (r) => r.method === "POST" && r.path === `/api/session/${scratch}/interrupt`
      )
    ).toBe(true);
    // … and no suggestion is broadcast.
    await new Promise((r) => setTimeout(r, 100));
    expect(webview.suggestion()).toBeUndefined();
  });

  it("no suggestion after the user stops the reply (interrupted turn)", async () => {
    const { mock, webview, targetID } = h!;
    const msg = `msg_stop_${targetID}`;
    mock.sendEvent("session.step.started", {
      sessionID: targetID,
      assistantMessageID: msg,
      agent: "build",
      started: 1
    });
    mock.sendEvent("session.text.started", {
      sessionID: targetID,
      assistantMessageID: msg,
      ordinal: 0
    });
    mock.sendEvent("session.text.delta", {
      sessionID: targetID,
      assistantMessageID: msg,
      ordinal: 0,
      delta: "Working on it"
    });
    // The user stops the running reply.
    await h!.controller.stop();
    expect(
      mock.requests.some(
        (r) => r.method === "POST" && r.path === `/api/session/${targetID}/interrupt`
      )
    ).toBe(true);
    // The interrupted step ends: idle, but no suggestion for the partial reply.
    mock.sendEvent("session.text.ended", {
      sessionID: targetID,
      assistantMessageID: msg,
      ordinal: 0,
      text: "Working on it"
    });
    mock.sendEvent("session.execution.succeeded", { sessionID: targetID });
    await new Promise((r) => setTimeout(r, 120));
    expect(mock.sessionIDs()).toHaveLength(1);
    expect(webview.suggestion()).toBeUndefined();
  });
});
