/**
 * Integration tests against a mock OpenCode server (real HTTP stack,
 * real SDK client from buildClient, real SSE connection).
 *
 * Covered:
 * - auth (Basic, user "opencode"), error classification (auth/unreachable/
 *   not-found/server-version/timeout)
 * - session lifecycle: create/list/get/messages/prompt/active/interrupt/
 *   switchModel/switchAgent/permission+question reply, envelope resolution
 * - EventStreamService via client.v2.event.subscribe: turn events in
 *   order, SDK-internal retry with Last-Event-ID on abrupt drop,
 *   external reconnect on clean stream end, 401 on the SSE endpoint
 * - server 2.4.3: session diff (`from` = first message), jobs API
 *   (running jobs only, cancel + `experimental.job.updated`), `outcome`
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  AgentV2Info,
  ModelV2Info,
  SessionMessage,
  SessionV2Info
} from "@opencode-ai/sdk/v2/types";
import { buildClient } from "../../src/server/client";
import { ChatServerError } from "../../src/server/errors";
import { SessionService } from "../../src/chat/sessions";
import { EventStreamService, type EventStreamState } from "../../src/chat/stream";
import type { ChatEvent } from "../../src/chat/chatEvent";
import { startMockOpencode, type MockOpencode } from "./mockOpencode";

const PW = "mock-password";
const DIR = "/mock/workspace";

function modelFixture(over: Partial<ModelV2Info> = {}): ModelV2Info {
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
    limit: { context: 128000, output: 8192 },
    ...over
  };
}

function agentFixture(over: Partial<AgentV2Info> = {}): AgentV2Info {
  return {
    id: "build",
    request: { headers: {}, body: {} },
    description: "Builds and modifies code.",
    mode: "primary",
    hidden: false,
    permissions: [],
    ...over
  };
}

function sessionFixture(id: string, over: Partial<SessionV2Info> = {}): SessionV2Info {
  return {
    id,
    projectID: "proj_mock",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1000, updated: 1000 },
    title: "Session " + id,
    location: { directory: DIR },
    ...over
  };
}

function userMessage(id: string, text: string): SessionMessage {
  return { id, time: { created: 1000 }, text, type: "user" };
}

/**
 * Waits until the stream reports "open" AND the mock server has actually
 * registered the SSE connection. Without the latter the tests are flaky
 * under CPU load (reproduced: events went to zero connections).
 */
async function waitForSse(
  es: { state: string },
  mock: { sseConnectionCount: number },
  timeoutMs = 5000
): Promise<void> {
  await waitFor(() => es.state === "open" && mock.sseConnectionCount === 1, timeoutMs);
}

async function waitFor(cond: () => boolean, timeoutMs = 5000, stepMs = 10): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`waitFor: condition not met after ${timeoutMs} ms`);
}

const MODELS: ModelV2Info[] = [
  modelFixture({ variants: [{ id: "fast", headers: {}, body: {} }] }),
  modelFixture({ id: "old-model", name: "Old model", status: "deprecated" }),
  modelFixture({ id: "off-model", name: "Disabled", enabled: false })
];

const AGENTS: AgentV2Info[] = [
  agentFixture(),
  agentFixture({ id: "plan", description: "Creates a reading plan." }),
  agentFixture({ id: "explorer", mode: "subagent", description: "Subagent only" }),
  agentFixture({ id: "hidden", hidden: true })
];

describe("SessionService against mock server", () => {
  let mock: MockOpencode;

  beforeEach(async () => {
    mock = await startMockOpencode({
      password: PW,
      directory: DIR,
      models: MODELS,
      agents: AGENTS
    });
  });
  afterEach(async () => {
    await mock.stop();
  });

  it("ping() succeeds with the correct password and sends Basic auth", async () => {
    await new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    ).ping();
    const req = mock.requests[0];
    expect(req).toMatchObject({ method: "GET", path: "/api/session" });
    expect(req?.query).toMatchObject({ order: "desc", limit: "1" });
    expect(req?.auth).toEqual({ user: "opencode", pass: PW });
  });

  it("wrong password is classified as 'auth'", async () => {
    const bad = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: "wrong" }).v2,
      mock.baseUrl,
      5000,
      "wrong"
    );
    const err = await bad.ping().then(
      () => undefined,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(ChatServerError);
    expect((err as ChatServerError).code).toBe("auth");
    expect((err as ChatServerError).status).toBe(401);
    expect(mock.requests.at(-1)?.auth?.pass).toBe("wrong");
  });

  it("unreachable server is classified as 'unreachable'", async () => {
    const dead = new SessionService(
      buildClient({ baseUrl: "http://127.0.0.1:1", password: PW }).v2,
      "http://127.0.0.1:1",
      3000,
      PW
    );
    const err = await dead.ping().then(
      () => undefined,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(ChatServerError);
    expect((err as ChatServerError).code).toBe("unreachable");
  });

  it("text/html response is classified as 'server-version'", async () => {
    const s = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>not found</html>");
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    try {
      const svc = new SessionService(buildClient({ baseUrl: url, password: PW }).v2, url, 5000, PW);
      const err = await svc.ping().then(
        () => undefined,
        (e: unknown) => e
      );
      expect(err).toBeInstanceOf(ChatServerError);
      expect((err as ChatServerError).code).toBe("server-version");
    } finally {
      await new Promise<void>((r) => s.close(() => r()));
    }
  });

  it("createSession() POSTs model+location and registers the session", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const info = await svc.createSession(
      { id: "qwen3.8-27b", providerID: "twos" },
      { directory: DIR }
    );
    expect(info.id).toMatch(/^ses_mock_/);
    expect(info.model).toEqual({ id: "qwen3.8-27b", providerID: "twos" });
    expect(info.location.directory).toBe(DIR);
    const post = mock.requests.find((r) => r.path === "/api/session" && r.method === "POST");
    expect(post?.body).toMatchObject({
      model: { id: "qwen3.8-27b", providerID: "twos" },
      location: { directory: DIR }
    });
    expect(mock.emitted.some((e) => e.type === "session.created")).toBe(true);
    const list = await svc.listSessions();
    expect(list.map((s) => s.id)).toContain(info.id);
  });

  it("listSessions() sorts newest first and filters server-side", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    mock.addSession(
      sessionFixture("ses_a", { time: { created: 1, updated: 100 }, title: "Alpha Project" })
    );
    mock.addSession(
      sessionFixture("ses_b", { time: { created: 2, updated: 300 }, title: "Beta Project" })
    );
    mock.addSession(
      sessionFixture("ses_c", { time: { created: 3, updated: 200 }, title: "Gamma" })
    );
    const list = await svc.listSessions();
    expect(list.map((s) => s.id)).toEqual(["ses_b", "ses_c", "ses_a"]);
    expect(mock.requests.at(-1)?.query.limit).toBe("200");
    const filtered = await svc.listSessions("project");
    expect(filtered.map((s) => s.id)).toEqual(["ses_b", "ses_a"]);
    expect(mock.requests.at(-1)?.query.search).toBe("project");
  });

  it("listSessions() filters by directory exactly to the project folder", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    mock.addSession(sessionFixture("ses_here"));
    mock.addSession(sessionFixture("ses_other", { location: { directory: "/other/proj" } }));
    mock.addSession(sessionFixture("ses_sub", { location: { directory: DIR + "/src" } }));
    const mine = await svc.listSessions(undefined, DIR);
    expect(mine.map((s) => s.id)).toEqual(["ses_here"]);
    // The SDK serializes flat as ?directory=… (not location[directory]).
    expect(mock.requests.at(-1)?.query.directory).toBe(DIR);
    const all = await svc.listSessions();
    expect(all.map((s) => s.id).sort()).toEqual(["ses_here", "ses_other", "ses_sub"]);
  });

  it("unknown session is classified as 'not-found'", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const err = await svc.getSession("ses_missing").then(
      () => undefined,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(ChatServerError);
    expect((err as ChatServerError).code).toBe("not-found");
    expect((err as ChatServerError).status).toBe(404);
  });

  it("sendPrompt() returns admitted, session becomes active, interrupt makes it idle", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const created = await svc.createSession();
    const admitted = await svc.sendPrompt(created.id, { text: "Hello world" });
    expect(admitted.sessionID).toBe(created.id);
    expect(admitted.id).toMatch(/^in_/);
    const post = mock.requests.find((r) => r.path === `/api/session/${created.id}/prompt`);
    expect(post?.body).toMatchObject({ text: "Hello world" });
    const active = await svc.activeSessions();
    expect(active.has(created.id)).toBe(true);
    await svc.interrupt(created.id);
    const after = await svc.activeSessions();
    expect(after.has(created.id)).toBe(false);
    const ev = mock.emitted.find((e) => e.type === "session.inbox.enqueued");
    expect(ev?.data).toMatchObject({
      sessionID: created.id,
      item: { type: "user", payload: { text: "Hello world" }, delivery: "queue" }
    });
  });

  it("switchModel() updates the session model (204)", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const created = await svc.createSession();
    await svc.switchModel(created.id, { id: "other", providerID: "twos" });
    const info = await svc.getSession(created.id);
    expect(info.model).toEqual({ id: "other", providerID: "twos" });
    const post = mock.requests.find((r) => r.path === `/api/session/${created.id}/model`);
    expect(post?.body).toMatchObject({ model: { id: "other", providerID: "twos" } });
  });

  it("replyPermission() sends decision+message (server 2.4.x, 204)", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const created = await svc.createSession();
    await svc.replyPermission(created.id, "perm_1", "always", "Yes, please");
    const posts = mock.requests.filter(
      (r) => r.path === `/api/session/${created.id}/permission/perm_1/reply`
    );
    expect(posts.map((p) => p.body)).toEqual([{ decision: "always", message: "Yes, please" }]);
  });

  it("replyPermission() falls back to reply on server 2.3.x", async () => {
    await mock.stop();
    mock = await startMockOpencode({ password: PW, directory: DIR, legacyPermissionReply: true });
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const created = await svc.createSession();
    await svc.replyPermission(created.id, "perm_1", "once");
    const posts = mock.requests.filter(
      (r) => r.path === `/api/session/${created.id}/permission/perm_1/reply`
    );
    expect(posts.map((p) => p.body)).toEqual([{ decision: "once" }, { reply: "once" }]);
  });

  it("answerQuestion() sends questionV2Reply (204)", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const created = await svc.createSession();
    await svc.answerQuestion(created.id, "q_1", [["Best"], ["A", "B"]]);
    const post = mock.requests.find(
      (r) => r.path === `/api/session/${created.id}/question/q_1/reply`
    );
    // The SDK parameter `questionV2Reply` is sent directly as the request body.
    expect(post?.body).toEqual({ answers: [["Best"], ["A", "B"]] });
  });

  it("answerForm() sends the field map to the form reply endpoint (204)", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const created = await svc.createSession();
    await svc.answerForm(created.id, "frm_1", { q0: "Red", q1: ["A", "B"] });
    const post = mock.requests.find(
      (r) => r.path === `/api/session/${created.id}/form/frm_1/reply`
    );
    expect(post?.method).toBe("POST");
    expect(post?.body).toEqual({ answer: { q0: "Red", q1: ["A", "B"] } });
  });

  it("listPendingQuestions() reads the form endpoint and filters non-question forms", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const created = await svc.createSession();
    mock.setForms(created.id, [
      {
        id: "frm_1",
        sessionID: created.id,
        title: "Questions",
        metadata: { kind: "question", tool: { messageID: "m1", id: "t1" } },
        fields: [
          {
            key: "q0",
            title: "Color",
            description: "Which one?",
            type: "string",
            options: [{ value: "red", label: "Red", description: "" }],
            custom: true
          }
        ]
      },
      {
        id: "frm_2",
        sessionID: created.id,
        title: "Other",
        metadata: { kind: "other" },
        fields: [{ key: "x", title: "X", type: "string" }]
      }
    ]);
    const cards = await svc.listPendingQuestions(created.id);
    expect(cards).toEqual([
      {
        id: "frm_1",
        sessionID: created.id,
        questions: [
          {
            key: "q0",
            header: "Color",
            question: "Which one?",
            options: [{ label: "Red", description: "", value: "red" }],
            multiple: false,
            custom: true
          }
        ]
      }
    ]);
  });

  it("getMessages() returns the stored history", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    mock.addSession(sessionFixture("ses_h"));
    mock.setMessages("ses_h", [userMessage("m1", "Hello"), userMessage("m2", "And the answer?")]);
    const msgs = await svc.getMessages("ses_h");
    expect(msgs).toHaveLength(2);
    expect(msgs.map((m) => m.id)).toEqual(["m1", "m2"]);
    // limit > 200 is rejected by the server – the request must send limit 200.
    expect(mock.requests.at(-1)?.query.limit).toBe("200");
    expect(mock.requests.at(-1)?.query.order).toBe("asc");
  });

  it("getMessages() paginates pages of 200 via cursor and returns the complete history", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    mock.addSession(sessionFixture("ses_big"));
    const many = Array.from({ length: 250 }, (_, i) => userMessage(`m${i}`, `Message ${i}`));
    mock.setMessages("ses_big", many);
    const msgs = await svc.getMessages("ses_big");
    expect(msgs).toHaveLength(250);
    expect(msgs.map((m) => m.id)).toEqual(many.map((m) => m.id));
    const reqs = mock.requests.filter((r) => r.path === "/api/session/ses_big/message");
    expect(reqs).toHaveLength(2);
    // First page: order asc, no cursor. Second page: cursor instead of order.
    expect(reqs[0]?.query).toMatchObject({ limit: "200", order: "asc" });
    expect(reqs[0]?.query.cursor).toBeUndefined();
    expect(reqs[1]?.query).toMatchObject({ limit: "200" });
    expect(reqs[1]?.query.cursor).toBeTruthy();
    expect(reqs[1]?.query.order).toBeUndefined();
  });

  it("listModels() returns picker entries, deprecated/disabled filtered", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const choices = await svc.listModels();
    // One entry per model, variants as a list on the entry.
    expect(choices).toContainEqual({
      ref: { id: "qwen3.8-27b", providerID: "twos" },
      label: "Qwen3.8 27B",
      providerName: "twos",
      variants: ["fast"],
      context: 128000,
      vision: false
    });
    expect(choices.some((c) => c.ref.id === "old-model")).toBe(false);
    expect(choices.some((c) => c.ref.id === "off-model")).toBe(false);
  });

  it("listAgents() returns picker entries, subagents/hidden filtered", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const choices = await svc.listAgents();
    expect(choices).toEqual([
      { id: "build", label: "build", description: "Builds and modifies code." },
      { id: "plan", label: "plan", description: "Creates a reading plan." }
    ]);
    const get = mock.requests.find((r) => r.path === "/api/agent");
    expect(get?.method).toBe("GET");
  });

  it("switchAgent() updates the session agent (204)", async () => {
    const svc = new SessionService(
      buildClient({ baseUrl: mock.baseUrl, password: PW }).v2,
      mock.baseUrl,
      5000,
      PW
    );
    const created = await svc.createSession();
    await svc.switchAgent(created.id, "plan");
    const info = await svc.getSession(created.id);
    expect(info.agent).toBe("plan");
    const post = mock.requests.find((r) => r.path === `/api/session/${created.id}/agent`);
    expect(post?.body).toEqual({ agent: "plan" });
  });

  it("timeout is classified as 'unreachable'", async () => {
    const slow = await startMockOpencode({
      password: PW,
      slow: { match: (m, p) => m === "GET" && p === "/api/session", ms: 400 }
    });
    try {
      const svc = new SessionService(
        buildClient({ baseUrl: slow.baseUrl, password: PW }).v2,
        slow.baseUrl,
        150,
        PW
      );
      const err = await svc.ping().then(
        () => undefined,
        (e: unknown) => e
      );
      expect(err).toBeInstanceOf(ChatServerError);
      expect((err as ChatServerError).code).toBe("unreachable");
      // German UI string (DE catalog)
      expect((err as ChatServerError).message).toContain("Zeitüberschreitung");
    } finally {
      await slow.stop();
    }
  });
});

describe("EventStreamService + SDK against mock server", () => {
  let mock: MockOpencode;

  beforeEach(async () => {
    mock = await startMockOpencode({ password: PW, directory: DIR });
  });
  afterEach(async () => {
    await mock.stop();
  });

  function makeStream(
    client: ReturnType<typeof buildClient>,
    collect: { events: ChatEvent[]; states: EventStreamState[] }
  ): EventStreamService {
    return new EventStreamService({
      subscribe: (signal) =>
        client.v2.event.subscribe({ signal, sseDefaultRetryDelay: 30, sseMaxRetryDelay: 120 }),
      onEvent: (e) => collect.events.push(e),
      onState: (s) => collect.states.push(s),
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 25))),
      minDelayMs: 10,
      maxDelayMs: 40
    });
  }

  it("delivers a complete turn as ChatEvents in order", async () => {
    const client = buildClient({ baseUrl: mock.baseUrl, password: PW });
    const collect = { events: [] as ChatEvent[], states: [] as EventStreamState[] };
    const es = makeStream(client, collect);
    es.start();
    // The stream reports "open" as soon as subscribe() returns – the SDK
    // delivers the stream lazily, though, and the HTTP connection only
    // exists once reading starts. Hence also wait for the connection on the
    // server (otherwise events were lost under load).
    await waitForSse(es, mock);
    expect(mock.sseConnectionCount).toBe(1);

    const sid = "ses_stream";
    const mid = "msg_1";
    // Event sequence as from the real server (opencode 2.3.x):
    mock.sendEvent("session.execution.started", { sessionID: sid });
    mock.sendEvent("session.step.started", {
      started: 1,
      sessionID: sid,
      assistantMessageID: mid,
      agent: "default",
      model: { id: "qwen3.8-27b", providerID: "twos" }
    });
    mock.sendEvent("session.text.started", {
      sessionID: sid,
      assistantMessageID: mid,
      ordinal: 0
    });
    mock.sendEvent("session.text.delta", {
      sessionID: sid,
      assistantMessageID: mid,
      ordinal: 0,
      delta: "Hello"
    });
    mock.sendEvent("session.text.delta", {
      sessionID: sid,
      assistantMessageID: mid,
      ordinal: 0,
      delta: " world"
    });
    mock.sendEvent("session.text.ended", {
      sessionID: sid,
      assistantMessageID: mid,
      ordinal: 0,
      text: "Hello world"
    });
    mock.sendEvent("session.step.ended", {
      sessionID: sid,
      assistantMessageID: mid,
      finish: "stop",
      rawFinish: "stop",
      cost: 0.01,
      tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }
    });
    mock.sendEvent("session.execution.succeeded", { sessionID: sid });

    await waitFor(() => collect.events.length === 8);
    expect(collect.events.map((e) => e.kind)).toEqual([
      "busyStatus",
      "stepStarted",
      "textStarted",
      "textDelta",
      "textDelta",
      "textEnded",
      "stepEnded",
      "idle"
    ]);
    expect(collect.events.filter((e) => e.kind === "textDelta").map((e) => e.delta)).toEqual([
      "Hello",
      " world"
    ]);
    expect(collect.events[6]).toMatchObject({
      kind: "stepEnded",
      finish: "stop",
      tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }
    });
    expect(collect.states).toEqual(["connecting", "open"]);
    es.stop();
    expect(es.state).toBe("stopped");
  });

  it("reconnects internally on abrupt drop and sends Last-Event-ID", async () => {
    const client = buildClient({ baseUrl: mock.baseUrl, password: PW });
    const collect = { events: [] as ChatEvent[], states: [] as EventStreamState[] };
    const es = makeStream(client, collect);
    es.start();
    // The stream reports "open" as soon as subscribe() returns – the SDK
    // delivers the stream lazily, though, and the HTTP connection only
    // exists once reading starts. Hence also wait for the connection on the
    // server (otherwise events were lost under load).
    await waitForSse(es, mock);

    const id = mock.sendEvent("session.status", { sessionID: "s", status: { type: "busy" } });
    await waitFor(() => collect.events.length === 1);
    mock.dropSse();

    // SDK-internal retry: new connection with Last-Event-ID.
    await waitFor(() => mock.lastEventIds.length >= 2 && mock.sseConnectionCount === 1, 5000);
    expect(mock.lastEventIds[1]).toBe(id);
    expect(es.state).toBe("open");

    // After the retry, events flow again.
    mock.sendEvent("session.idle", { sessionID: "s" });
    await waitFor(() => collect.events.length === 2);
    expect(collect.events[1]).toMatchObject({ kind: "idle", sessionID: "s" });
    es.stop();
  });

  it("reconnects externally on clean stream end (reconnecting -> open)", async () => {
    const client = buildClient({ baseUrl: mock.baseUrl, password: PW });
    const collect = { events: [] as ChatEvent[], states: [] as EventStreamState[] };
    const es = makeStream(client, collect);
    es.start();
    // The stream reports "open" as soon as subscribe() returns – the SDK
    // delivers the stream lazily, though, and the HTTP connection only
    // exists once reading starts. Hence also wait for the connection on the
    // server (otherwise events were lost under load).
    await waitForSse(es, mock);

    mock.sendEvent("session.idle", { sessionID: "s" });
    await waitFor(() => collect.events.length === 1);
    mock.endSse(); // clean end of the SSE response

    await waitFor(() => es.state === "open" && collect.states.includes("reconnecting"), 5000);
    // The new connection must have arrived at the server (see waitForSse).
    await waitFor(() => mock.lastEventIds.length >= 2 && mock.sseConnectionCount === 1, 5000);
    expect(mock.lastEventIds).toHaveLength(2);
    // The external reconnect creates a fresh subscribe: no Last-Event-ID.
    expect(mock.lastEventIds[1]).toBeUndefined();

    mock.sendEvent("session.status", { sessionID: "s", status: { type: "busy" } });
    await waitFor(() => collect.events.length === 2);
    expect(collect.events[1]).toMatchObject({ kind: "busyStatus", sessionID: "s" });
    es.stop();
  });

  it("SSE with wrong password ends after the retry limit without events", async () => {
    const bad = buildClient({ baseUrl: mock.baseUrl, password: "wrong" });
    const controller = new AbortController();
    const res = await bad.v2.event.subscribe({
      signal: controller.signal,
      sseDefaultRetryDelay: 5,
      sseMaxRetryDelay: 10,
      sseMaxRetryAttempts: 1
    });
    const events: unknown[] = [];
    const consumed = (async () => {
      for await (const e of res.stream) events.push(e);
    })();
    await Promise.race([consumed, new Promise((r) => setTimeout(r, 3000))]);
    controller.abort();
    await consumed.catch(() => undefined);
    expect(events).toHaveLength(0);
  });

  it("invalid events do not end the stream", async () => {
    const client = buildClient({ baseUrl: mock.baseUrl, password: PW });
    const collect = { events: [] as ChatEvent[], states: [] as EventStreamState[] };
    const es = makeStream(client, collect);
    es.start();
    // The stream reports "open" as soon as subscribe() returns – the SDK
    // delivers the stream lazily, though, and the HTTP connection only
    // exists once reading starts. Hence also wait for the connection on the
    // server (otherwise events were lost under load).
    await waitForSse(es, mock);

    mock.sendEvent("unknown.event", { whatever: 1 });
    mock.sendEvent("session.idle", { notAString: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(collect.events).toHaveLength(0);
    expect(es.state).toBe("open");

    mock.sendEvent("session.idle", { sessionID: "s" });
    await waitFor(() => collect.events.length === 1);
    expect(collect.events[0]).toMatchObject({ kind: "idle", sessionID: "s" });
    es.stop();
  });

  it("agent/model.updated (server 2.3.x) are delivered as catalogChanged", async () => {
    const client = buildClient({ baseUrl: mock.baseUrl, password: PW });
    const collect = { events: [] as ChatEvent[], states: [] as EventStreamState[] };
    const es = makeStream(client, collect);
    es.start();
    // The stream reports "open" as soon as subscribe() returns – the SDK
    // delivers the stream lazily, though, and the HTTP connection only
    // exists once reading starts. Hence also wait for the connection on the
    // server (otherwise events were lost under load).
    await waitForSse(es, mock);

    // The live server registers workspace agents lazily and then pushes
    // `agent.updated` with empty `data` (location only) –
    // the reliable signal for a catalog re-fetch.
    mock.sendEvent("agent.updated", { location: { directory: DIR } });
    mock.sendEvent("model.updated", {});
    await waitFor(() => collect.events.length === 2);
    expect(collect.events[0]).toEqual({ kind: "catalogChanged", what: "agents" });
    expect(collect.events[1]).toEqual({ kind: "catalogChanged", what: "models" });
    es.stop();
  });
});

describe("Changes, subagent jobs and outcome against mock server (server 2.4.3)", () => {
  let mock: MockOpencode;

  beforeEach(async () => {
    mock = await startMockOpencode({ password: PW, directory: DIR });
  });
  afterEach(async () => {
    await mock.stop();
  });

  function service(): { client: ReturnType<typeof buildClient>; s: SessionService } {
    const client = buildClient({ baseUrl: mock.baseUrl, password: PW });
    return { client, s: new SessionService(client.v2, mock.baseUrl, 5000, PW) };
  }

  it("sessionDiff(): first message as from, flat body, patches", async () => {
    const { s } = service();
    mock.addSession(sessionFixture("ses_d"));
    mock.setMessages("ses_d", [userMessage("msg_first", "a"), userMessage("msg_second", "b")]);
    mock.setDiff("ses_d", [
      {
        file: "src/a.ts",
        patch: "@@ -1,1 +1,1 @@\n-a\n+b\n",
        additions: 1,
        deletions: 1,
        status: "modified"
      },
      {
        file: "new.md",
        patch: "@@ -0,0 +1,1 @@\n+x\n",
        additions: 1,
        deletions: 0,
        status: "added"
      }
    ]);
    const from = await s.firstMessageID("ses_d");
    expect(from).toBe("msg_first");
    const files = await s.sessionDiff("ses_d", from);
    expect(files.map((f) => [f.file, f.status, f.additions, f.deletions])).toEqual([
      ["src/a.ts", "modified", 1, 1],
      ["new.md", "added", 1, 0]
    ]);
    const req = mock.requests.find((r) => r.path === "/api/session/ses_d/diff");
    expect(req?.query.from).toBe("msg_first");
    // Without from (last round only) → empty here; invalid from → error.
    expect(await s.sessionDiff("ses_d")).toEqual([]);
    await expect(s.sessionDiff("ses_d", "wrong")).rejects.toBeInstanceOf(ChatServerError);
  });

  it("runningSubagents() / cancelJob(): running jobs only, cancel reports the event", async () => {
    const { client, s } = service();
    mock.addSubagentJob("ses_p", "ses_k1");
    mock.addSubagentJob("ses_p", "ses_k2", "completed");
    mock.addSubagentJob("ses_x", "ses_k3");
    expect(await s.runningSubagents("ses_p")).toEqual(["ses_k1"]);

    const events: ChatEvent[] = [];
    const stream = new EventStreamService({
      subscribe: (signal) => client.v2.event.subscribe({ signal }),
      onEvent: (e) => events.push(e),
      onState: () => undefined
    });
    stream.start();
    await waitFor(() => mock.sseConnectionCount > 0);
    await s.cancelJob("ses_k1");
    await waitFor(() => events.some((e) => e.kind === "jobUpdated"));
    stream.stop();
    expect(events.find((e) => e.kind === "jobUpdated")).toMatchObject({
      kind: "jobUpdated",
      job: {
        id: "ses_k1",
        kind: "subagent",
        sessionID: "ses_p",
        childSessionID: "ses_k1",
        status: "cancelled"
      }
    });
    expect(await s.runningSubagents("ses_p")).toEqual([]);
    await expect(s.cancelJob("ses_unknown")).rejects.toBeInstanceOf(ChatServerError);
  });

  it("sessionOutcome(): succeeded/failed/interrupted, missing while the session runs", async () => {
    const { s } = service();
    mock.addSession({ ...sessionFixture("ses_ok"), outcome: "succeeded" } as SessionV2Info);
    mock.addSession({ ...sessionFixture("ses_stop"), outcome: "interrupted" } as SessionV2Info);
    mock.addSession(sessionFixture("ses_run"));
    expect(await s.sessionOutcome("ses_ok")).toBe("succeeded");
    expect(await s.sessionOutcome("ses_stop")).toBe("interrupted");
    expect(await s.sessionOutcome("ses_run")).toBeUndefined();
  });
});
