import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentV2Info,
  CommandV2Info,
  ModelV2Info,
  SessionV2Info
} from "@opencode-ai/sdk/v2/types";
import {
  LocalTitleStore,
  SessionService,
  sessionToSummary,
  toAgentChoices,
  toCommandItems,
  toModelChoices,
  toPermissionCards,
  toQuestionCards,
  type KeyValueStore,
  type SessionApi
} from "../../src/chat/sessions";
import { ChatServerError } from "../../src/server/errors";

// ---------------------------------------------------------------------------
// Test fakes
// ---------------------------------------------------------------------------

function ok(data: unknown): Record<string, unknown> {
  return { data, error: undefined, response: { status: 200 }, request: {} };
}

function fail(status: number, error: unknown): Record<string, unknown> {
  return { data: undefined, error, response: { status }, request: {} };
}

function makeApi() {
  const session = {
    list: vi.fn(),
    create: vi.fn(),
    get: vi.fn(),
    messages: vi.fn(),
    active: vi.fn(),
    prompt: vi.fn(),
    interrupt: vi.fn(),
    compact: vi.fn(),
    switchModel: vi.fn(),
    switchAgent: vi.fn(),
    permission: { reply: vi.fn(), list: vi.fn() },
    question: { reply: vi.fn(), list: vi.fn() }
  };
  const model = { list: vi.fn() };
  const command = { list: vi.fn() };
  const agent = { list: vi.fn() };
  return {
    session,
    model,
    command,
    agent,
    api: { session, model, command, agent } as unknown as SessionApi
  };
}

const svc = (api: SessionApi, timeoutMs = 5000) =>
  new SessionService(api, "http://127.0.0.1:4096", timeoutMs);

/** Stubs the global fetch and returns the call mock. */
function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" }
      })
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

function sessionInfo(over: Partial<SessionV2Info> = {}): SessionV2Info {
  return {
    id: "ses1",
    projectID: "p",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 100, updated: 200 },
    title: "Test",
    location: { directory: "/w" },
    ...over
  };
}

function cmd(over: Partial<CommandV2Info> = {}): CommandV2Info {
  return {
    name: "init",
    template: "Initialize the project.",
    ...over
  };
}

function model(over: Partial<ModelV2Info> = {}): ModelV2Info {
  return {
    id: "gpt",
    providerID: "openai",
    name: "GPT",
    api: { id: "api", type: "native", settings: {} },
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    request: { headers: {}, body: {} },
    variants: [],
    time: { released: 0 },
    cost: [],
    status: "active",
    enabled: true,
    limit: { context: 100000, output: 8000 },
    ...over
  };
}

function agent(over: Partial<AgentV2Info> = {}): AgentV2Info {
  return {
    id: "build",
    request: { headers: {}, body: {} },
    mode: "primary",
    hidden: false,
    permissions: [],
    ...over
  };
}

// ---------------------------------------------------------------------------

describe("LocalTitleStore", () => {
  function fakeStore(): KeyValueStore & { map: Map<string, unknown> } {
    const map = new Map<string, unknown>();
    return {
      map,
      get: <T>(key: string): T | undefined => map.get(key) as T | undefined,
      update: vi.fn(async (key: string, value: unknown) => {
        if (value === undefined) map.delete(key);
        else map.set(key, value);
      })
    };
  }

  it("sets, reads and clears local titles with prefix", async () => {
    const store = fakeStore();
    const titles = new LocalTitleStore(store);
    expect(titles.titleOf("s1")).toBeUndefined();
    await titles.set("s1", "My title");
    expect(store.update).toHaveBeenCalledWith("opencodeChat.localTitle.s1", "My title");
    expect(titles.titleOf("s1")).toBe("My title");
    await titles.clear("s1");
    expect(store.update).toHaveBeenCalledWith("opencodeChat.localTitle.s1", undefined);
    expect(titles.titleOf("s1")).toBeUndefined();
  });

  it("ignores non-string or empty values", () => {
    const store = fakeStore();
    store.map.set("opencodeChat.localTitle.s1", 42);
    expect(new LocalTitleStore(store).titleOf("s1")).toBeUndefined();
    store.map.set("opencodeChat.localTitle.s1", "");
    expect(new LocalTitleStore(store).titleOf("s1")).toBeUndefined();
  });
});

describe("sessionToSummary", () => {
  it("maps base fields and optional extras", () => {
    const info = sessionInfo({ model: { id: "gpt", providerID: "openai" }, title: "T" });
    const s = sessionToSummary(info, { localTitle: "Local", busy: true });
    expect(s).toEqual({
      id: "ses1",
      title: "T",
      localTitle: "Local",
      updatedAt: 200,
      model: "openai/gpt",
      location: "/w",
      busy: true
    });
  });

  it("copes with missing fields", () => {
    const s = sessionToSummary(
      sessionInfo({
        model: undefined,
        location: {} as never,
        time: { created: 1 } as SessionV2Info["time"]
      })
    );
    expect(s.model).toBeUndefined();
    expect(s.location).toBeUndefined();
    expect(s.updatedAt).toBe(0);
    expect(s.busy).toBeUndefined();
  });
});

describe("toModelChoices", () => {
  it("lists one entry per model with its variants", () => {
    const out = toModelChoices([
      model({ variants: [{ id: "fast", headers: {}, body: {} }] }),
      model({
        id: "other",
        providerID: "anthropic",
        name: "Claude",
        variants: [
          { id: "low", headers: {}, body: {} },
          { id: "high", headers: {}, body: {} }
        ]
      })
    ]);
    expect(out).toEqual([
      {
        ref: { id: "gpt", providerID: "openai" },
        label: "GPT",
        providerName: "openai",
        variants: ["fast"],
        context: 100000,
        vision: false
      },
      {
        ref: { id: "other", providerID: "anthropic" },
        label: "Claude",
        providerName: "anthropic",
        variants: ["low", "high"],
        context: 100000,
        vision: false
      }
    ]);
  });

  it("filters disabled, deprecated and invalid entries", () => {
    const out = toModelChoices([
      model({ enabled: false }),
      model({ id: "old", name: "Old", status: "deprecated" }),
      { ...model(), id: "" },
      { ...model(), providerID: "" },
      { ...model(), name: "" }
    ] as ModelV2Info[]);
    expect(out).toEqual([]);
  });

  it("skips variants without id", () => {
    const out = toModelChoices([model({ variants: [{ id: "", headers: {}, body: {} }] })]);
    expect(out).toEqual([
      {
        ref: { id: "gpt", providerID: "openai" },
        label: "GPT",
        providerName: "openai",
        variants: [],
        context: 100000,
        vision: false
      }
    ]);
  });

  it("merges duplicate models (variants combined)", () => {
    const out = toModelChoices([
      model({ variants: [{ id: "fast", headers: {}, body: {} }] }),
      model({
        variants: [
          { id: "fast", headers: {}, body: {} },
          { id: "slow", headers: {}, body: {} }
        ]
      })
    ]);
    expect(out).toEqual([
      {
        ref: { id: "gpt", providerID: "openai" },
        label: "GPT",
        providerName: "openai",
        variants: ["fast", "slow"],
        context: 100000,
        vision: false
      }
    ]);
  });

  it("maps display metadata (context, vision, release time)", () => {
    const out = toModelChoices([
      model({
        capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
        limit: { context: 128000, output: 8000 },
        time: { released: Date.UTC(2024, 5, 1) }
      })
    ]);
    expect(out).toEqual([
      {
        ref: { id: "gpt", providerID: "openai" },
        label: "GPT",
        providerName: "openai",
        variants: [],
        context: 128000,
        vision: true,
        released: Date.UTC(2024, 5, 1)
      }
    ]);
  });

  it("omits missing or invalid metadata", () => {
    const out = toModelChoices([
      model({ limit: { context: 0, output: 8000 }, time: { released: 0 } })
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.context).toBeUndefined();
    expect(out[0]!.vision).toBe(false);
    expect(out[0]!.released).toBeUndefined();
  });
});

describe("toAgentChoices", () => {
  it("maps primary agents (label = id, description trimmed)", () => {
    const out = toAgentChoices([
      agent({ description: "  Builds and changes code.  " }),
      agent({ id: "plan", mode: "all", description: "Read-only plan" })
    ]);
    expect(out).toEqual([
      { id: "build", label: "build", description: "Builds and changes code." },
      { id: "plan", label: "plan", description: "Read-only plan" }
    ]);
  });

  it("filters subagents and hidden agents", () => {
    const out = toAgentChoices([
      agent({ id: "sub", mode: "subagent" }),
      agent({ id: "hidden", hidden: true }),
      agent({ id: "build" })
    ]);
    expect(out).toEqual([{ id: "build", label: "build" }]);
  });

  it("ignores empty IDs and merges duplicates", () => {
    const out = toAgentChoices([
      { ...agent(), id: "" },
      agent({ id: "build" }),
      agent({ id: "build", description: "Duplicate" })
    ]);
    expect(out).toEqual([{ id: "build", label: "build" }]);
  });

  it("ignores empty descriptions", () => {
    const out = toAgentChoices([agent({ description: "   " })]);
    expect(out).toEqual([{ id: "build", label: "build" }]);
  });
});

describe("toCommandItems", () => {
  it("maps name and description", () => {
    const out = toCommandItems([
      cmd({ name: "init", description: "Initializes the project." }),
      cmd({ name: "review" })
    ]);
    expect(out).toEqual([
      { name: "init", description: "Initializes the project." },
      { name: "review" }
    ]);
  });

  it("filters invalid names and merges duplicates", () => {
    const out = toCommandItems([
      { ...cmd(), name: "" },
      cmd({ name: "review" }),
      cmd({ name: "review", description: "Duplicate" })
    ]);
    expect(out).toEqual([{ name: "review" }]);
  });

  it("ignores empty descriptions", () => {
    const out = toCommandItems([cmd({ description: "  " })]);
    expect(out).toEqual([{ name: "init" }]);
  });
});

describe("toQuestionCards / toPermissionCards", () => {
  const questionReq = {
    id: "q1",
    sessionID: "other",
    questions: [
      { header: "Color", question: "Which?", options: [{ label: "Red", description: "" }] }
    ]
  };
  const expectedQuestion = [
    {
      id: "q1",
      sessionID: "s1",
      questions: [
        {
          header: "Color",
          question: "Which?",
          options: [{ label: "Red", description: "" }],
          multiple: false,
          custom: false
        }
      ]
    }
  ];

  it("converts bare arrays and envelopes with the requested session ID", () => {
    expect(toQuestionCards("s1", [questionReq])).toEqual(expectedQuestion);
    expect(toQuestionCards("s1", { data: [questionReq] })).toEqual(expectedQuestion);
    expect(toQuestionCards("s1", { location: { directory: "/w" }, data: [questionReq] })).toEqual(
      expectedQuestion
    );
    // Entries without ID and non-records are skipped.
    expect(toQuestionCards("s1", [{ id: "", questions: [] }, "Junk"])).toEqual([]);
  });

  it("gives empty or invalid question lists a placeholder question", () => {
    expect(toQuestionCards("s1", { data: [{ id: "q1", questions: [] }] })).toEqual([
      {
        id: "q1",
        sessionID: "s1",
        questions: [{ header: "Frage", question: "", options: [], multiple: false, custom: true }]
      }
    ]);
    expect(toQuestionCards("s1", { data: [{ id: "q1", questions: [42] }] })).toEqual([
      {
        id: "q1",
        sessionID: "s1",
        questions: [{ header: "Frage", question: "", options: [], multiple: false, custom: true }]
      }
    ]);
  });

  it("maps empty and foreign bodies to the empty list", () => {
    expect(toQuestionCards("s1", { data: [] })).toEqual([]);
    expect(toQuestionCards("s1", "nonsense")).toEqual([]);
    expect(toQuestionCards("s1", null)).toEqual([]);
    expect(toPermissionCards("s1", [])).toEqual([]);
    expect(toPermissionCards("s1", { data: "broken" })).toEqual([]);
  });

  it("converts permissions, filters non-strings and keeps metadata", () => {
    const out = toPermissionCards("s1", [
      {
        id: "p1",
        sessionID: "other",
        action: "bash",
        resources: ["npm i", 42],
        metadata: { a: 1 }
      },
      { id: 7, action: "x", resources: [] }
    ]);
    expect(out).toEqual([
      { id: "p1", sessionID: "s1", action: "bash", resources: ["npm i"], metadata: { a: 1 } }
    ]);
  });
});

describe("SessionService", () => {
  it("ping resolves on 200 and calls session.list(limit 1)", async () => {
    const { api, session } = makeApi();
    session.list.mockResolvedValue(ok({ data: [sessionInfo()], cursor: null }));
    await expect(svc(api).ping()).resolves.toBeUndefined();
    expect(session.list).toHaveBeenCalledWith(
      { order: "desc", limit: 1 },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("ping classifies 401 as auth error", async () => {
    const { api, session } = makeApi();
    session.list.mockResolvedValue(
      fail(401, { _tag: "UnauthorizedError", message: "Authentication required" })
    );
    await expect(svc(api).ping()).rejects.toMatchObject({
      name: "ChatServerError",
      code: "auth",
      status: 401
    });
  });

  it("ping classifies abort (timeout) as unreachable", async () => {
    const { api, session } = makeApi();
    session.list.mockImplementation(
      (_params: unknown, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          const onAbort = () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          if (options.signal.aborted) onAbort();
          options.signal.addEventListener("abort", onAbort);
        })
    );
    await expect(svc(api, 15).ping()).rejects.toBeInstanceOf(ChatServerError);
    await expect(svc(api, 15).ping()).rejects.toMatchObject({ code: "unreachable" });
  });

  /** Query of the n-th fetch call as a plain object. */
  const queryOf = (fn: ReturnType<typeof mockFetch>, n = -1): Record<string, string> => {
    const [url] = fn.mock.calls.at(n) as [string];
    expect(new URL(url).pathname).toBe("/api/session");
    return Object.fromEntries(new URL(url).searchParams);
  };

  it("listSessions fetches newest first and passes the search on (direct GET)", async () => {
    const { api, session } = makeApi();
    const fn = mockFetch(200, {
      data: [sessionInfo({ id: "a" }), sessionInfo({ id: "b" })],
      cursor: null
    });
    const list = await svc(api).listSessions("foo");
    expect(list.map((x) => x.id)).toEqual(["a", "b"]);
    expect(queryOf(fn)).toEqual({ order: "desc", limit: "200", archived: "false", search: "foo" });
    // SDK 1.19.6 drops `archived` – the SDK list must not be used here.
    expect(session.list).not.toHaveBeenCalled();
  });

  it("listSessions passes the project folder as directory and the archive filter", async () => {
    const { api } = makeApi();
    const fn = mockFetch(200, { data: [], cursor: null });
    await svc(api).listSessions(undefined, "/w/proj");
    expect(queryOf(fn)).toEqual({
      order: "desc",
      limit: "200",
      archived: "false",
      directory: "/w/proj"
    });
    await svc(api).listSessions("foo", "");
    expect(queryOf(fn)).toEqual({ order: "desc", limit: "200", archived: "false", search: "foo" });
    await svc(api).listSessions(undefined, undefined, true);
    expect(queryOf(fn)).toEqual({ order: "desc", limit: "200", archived: "true" });
  });

  it("listSessions with an invalid response → empty list", async () => {
    const { api } = makeApi();
    mockFetch(200, { data: "broken" });
    expect(await svc(api).listSessions()).toEqual([]);
  });

  it("saved permissions, stats and export use the 2.4.3 routes", async () => {
    const { api } = makeApi();
    const fn = mockFetch(200, { data: [] });
    const s = svc(api);
    await s.listSavedPermissions({ directory: "/w/proj" });
    let [url, init] = fn.mock.calls.at(-1) as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/permission/saved");
    expect(new URL(url).searchParams.get("location[directory]")).toBe("/w/proj");
    expect(init.method).toBe("GET");

    await s.getStats(1000.7, "Europe/Berlin");
    [url] = fn.mock.calls.at(-1) as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/experimental/session/stats");
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
      tools: "detail",
      from: "1000",
      timezone: "Europe/Berlin"
    });
    await s.getStats(undefined, undefined);
    [url] = fn.mock.calls.at(-1) as [string, RequestInit];
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ tools: "detail" });

    await s.exportSession("ses_1");
    [url] = fn.mock.calls.at(-1) as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/experimental/session/ses_1/export");

    const del = mockFetch(200, {});
    await s.deleteSavedPermission("psv_1");
    [url, init] = del.mock.calls.at(-1) as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/permission/saved/psv_1");
    expect(init.method).toBe("DELETE");
  });

  it("401 is classified as auth error", async () => {
    const { api } = makeApi();
    mockFetch(401, { _tag: "UnauthorizedError", message: "Authentication required" });
    await expect(svc(api).listSessions()).rejects.toMatchObject({
      name: "ChatServerError",
      code: "auth",
      status: 401,
      message: "Authentication required"
    });
  });

  it("404 with named error is classified as not-found", async () => {
    const { api, session } = makeApi();
    session.get.mockResolvedValue(fail(404, { _tag: "NotFoundError", message: "Session missing" }));
    await expect(svc(api).getSession("x")).rejects.toMatchObject({
      code: "not-found",
      message: "Session missing"
    });
  });

  it("createSession POSTs model and location as JSON body", async () => {
    const { api } = makeApi();
    const info = sessionInfo();
    const fn = mockFetch(200, { data: info });
    const s = new SessionService(api, "http://127.0.0.1:4096", 5000, "pw");
    const out = await s.createSession({ id: "gpt", providerID: "openai" }, { directory: "/w" });
    expect(out).toEqual(info);
    expect(fn).toHaveBeenCalledTimes(1);
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:4096/api/session");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      model: { id: "gpt", providerID: "openai" },
      location: { directory: "/w" }
    });
  });

  it("createSession sends an empty JSON object without parameters (not an empty body)", async () => {
    const { api } = makeApi();
    const info = sessionInfo();
    const fn = mockFetch(200, { data: info });
    const s = new SessionService(api, "http://127.0.0.1:4096", 5000, "pw");
    await s.createSession();
    const [, init] = fn.mock.calls[0] as [string, RequestInit];
    // The SDK would send a completely empty body here, which the server
    // rejects with 400 "Expected object" – hence always "{}".
    expect(String(init?.body)).toBe("{}");
  });

  it("getMessages fetches with limit 200 and order asc (one page)", async () => {
    const { api, session } = makeApi();
    const msg = { id: "u1", time: { created: 1 }, text: "t", type: "user" } as const;
    session.messages.mockResolvedValue(ok({ data: [msg], cursor: null }));
    expect(await svc(api).getMessages("s1")).toEqual([msg]);
    expect(session.messages).toHaveBeenCalledTimes(1);
    expect(session.messages).toHaveBeenCalledWith(
      { sessionID: "s1", limit: 200, order: "asc" },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("getMessages paginates via cursor.next until an empty page", async () => {
    const { api, session } = makeApi();
    const m = (id: string) => ({ id, time: { created: 1 }, text: "t", type: "user" }) as const;
    // Like the real server: the last page has a cursor too; pagination
    // only ends with an empty page.
    session.messages
      .mockResolvedValueOnce(ok({ data: [m("a1"), m("a2")], cursor: { next: "c1" } }))
      .mockResolvedValueOnce(ok({ data: [m("a3")], cursor: { next: "c2" } }))
      .mockResolvedValueOnce(ok({ data: [], cursor: { next: null } }));
    const out = await svc(api).getMessages("s1");
    expect(out.map((x) => x.id)).toEqual(["a1", "a2", "a3"]);
    expect(session.messages).toHaveBeenNthCalledWith(
      1,
      { sessionID: "s1", limit: 200, order: "asc" },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    // Following pages: cursor instead of order (the combination is not allowed).
    expect(session.messages).toHaveBeenNthCalledWith(
      2,
      { sessionID: "s1", limit: 200, cursor: "c1" },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(session.messages).toHaveBeenNthCalledWith(
      3,
      { sessionID: "s1", limit: 200, cursor: "c2" },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("getMessages stops on a null cursor (no further page)", async () => {
    const { api, session } = makeApi();
    const msg = { id: "u1", time: { created: 1 }, text: "t", type: "user" } as const;
    session.messages.mockResolvedValue(ok({ data: [msg], cursor: {} }));
    expect(await svc(api).getMessages("s1")).toEqual([msg]);
    expect(session.messages).toHaveBeenCalledTimes(1);
  });

  it("getMessages also accepts the location envelope and a bare array", async () => {
    const { api, session } = makeApi();
    const msg = { id: "u1", time: { created: 1 }, text: "t", type: "user" } as const;
    session.messages.mockResolvedValueOnce(
      ok({ location: { directory: "/w" }, data: { data: [msg], cursor: { next: null } } })
    );
    expect(await svc(api).getMessages("s1")).toEqual([msg]);
    session.messages.mockResolvedValueOnce(ok({ location: { directory: "/w" }, data: [msg] }));
    expect(await svc(api).getMessages("s2")).toEqual([msg]);
  });

  it("activeSessions returns the set of keys", async () => {
    const { api, session } = makeApi();
    session.active.mockResolvedValue(ok({ data: { sesA: { busy: true }, sesB: {} } }));
    expect(await svc(api).activeSessions()).toEqual(new Set(["sesA", "sesB"]));
  });

  describe("sendPrompt (direct POST, flat wire shape)", () => {
    it("sends the PromptInput flat with Basic auth and returns the admitted input", async () => {
      const { api } = makeApi();
      const admitted = {
        id: "msg_1",
        sessionID: "s1",
        type: "user",
        payload: { text: "x" },
        delivery: "steer",
        time: { created: 1 }
      };
      const fn = mockFetch(200, { data: admitted });
      const s = new SessionService(api, "http://127.0.0.1:4096", 5000, "pw");
      const out = await s.sendPrompt("s1", { text: "x", files: [{ uri: "file:///f" }] });
      expect(out).toEqual(admitted);
      expect(fn).toHaveBeenCalledTimes(1);
      const [url, init] = fn.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://127.0.0.1:4096/api/session/s1/prompt");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ text: "x", files: [{ uri: "file:///f" }] });
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        "Basic " + Buffer.from("opencode:pw", "utf8").toString("base64")
      );
    });

    it("classifies a 400 named error (Missing key) as bad-request", async () => {
      const { api } = makeApi();
      mockFetch(400, {
        _tag: "InvalidRequestError",
        message: 'Missing key\n  at ["text"]',
        kind: "Payload"
      });
      const s = new SessionService(api, "http://127.0.0.1:4096", 5000, "pw");
      await expect(s.sendPrompt("s1", { text: "x" })).rejects.toMatchObject({
        code: "bad-request",
        named: "InvalidRequestError"
      });
    });
  });

  it("interrupt and switchModel resolve on 204 (no payload)", async () => {
    const { api, session } = makeApi();
    session.interrupt.mockResolvedValue({ error: undefined, response: { status: 204 } });
    session.switchModel.mockResolvedValue({ error: undefined, response: { status: 204 } });
    const s = svc(api);
    await expect(s.interrupt("s1")).resolves.toBeUndefined();
    await expect(s.switchModel("s1", { id: "gpt", providerID: "openai" })).resolves.toBeUndefined();
    await expect(s.switchModel("s1", null)).resolves.toBeUndefined();
    expect(session.switchModel).toHaveBeenLastCalledWith(
      { sessionID: "s1" },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  describe("compact (direct POST – the server requires a body)", () => {
    function mockFetch(status: number, body: unknown) {
      const fn = vi.fn(
        async (_url: string, _init?: RequestInit) =>
          new Response(JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" }
          })
      );
      vi.stubGlobal("fetch", fn);
      return fn;
    }
    afterEach(() => vi.unstubAllGlobals());

    it("sends the empty object body with Basic auth and resolves", async () => {
      const { api } = makeApi();
      const fn = mockFetch(200, { data: { id: "msg_1", sessionID: "s1", type: "compaction" } });
      const s = new SessionService(api, "http://127.0.0.1:4096", 5000, "pw");
      await expect(s.compact("s1")).resolves.toBeUndefined();
      const [url, init] = fn.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://127.0.0.1:4096/api/session/s1/compact");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({});
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        "Basic " + Buffer.from("opencode:pw", "utf8").toString("base64")
      );
    });

    it("classifies response errors (e.g. 409 for an active session)", async () => {
      mockFetch(409, { _tag: "ConflictError", message: "Session active" });
      const s = new SessionService(makeApi().api, "http://127.0.0.1:4096", 5000, "pw");
      await expect(s.compact("s1")).rejects.toMatchObject({
        code: "conflict",
        message: "Session active"
      });
    });
  });

  it("switchAgent resolves on 204 and sends session + agent", async () => {
    const { api, session } = makeApi();
    session.switchAgent.mockResolvedValue({ error: undefined, response: { status: 204 } });
    const s = svc(api);
    await expect(s.switchAgent("s1", "plan")).resolves.toBeUndefined();
    expect(session.switchAgent).toHaveBeenCalledWith(
      { sessionID: "s1", agent: "plan" },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("replyPermission and answerQuestion use the correct payloads", async () => {
    const { api, session } = makeApi();
    session.question.reply.mockResolvedValue({ error: undefined, response: { status: 204 } });
    const s = svc(api);
    // Server 2.4.x: `decision` (live verified), direct POST instead of SDK.
    const fetchFn = mockFetch(200, {});
    await s.replyPermission("s1", "p1", "always", "please");
    expect(String(fetchFn.mock.calls[0]?.[0])).toBe(
      "http://127.0.0.1:4096/api/session/s1/permission/p1/reply"
    );
    expect(JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body))).toEqual({
      decision: "always",
      message: "please"
    });
    expect(session.permission.reply).not.toHaveBeenCalled();
    await s.answerQuestion("s1", "q1", [["Red"], ["M", "L"]]);
    expect(session.question.reply).toHaveBeenCalledWith(
      { sessionID: "s1", requestID: "q1", questionV2Reply: { answers: [["Red"], ["M", "L"]] } },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("response errors on a 204 call are classified", async () => {
    const { api, session } = makeApi();
    session.interrupt.mockResolvedValue(
      fail(409, { _tag: "ConflictError", message: "Session active" })
    );
    await expect(svc(api).interrupt("s1")).rejects.toMatchObject({
      code: "conflict",
      message: "Session active"
    });
  });

  it("listModels unwraps the location envelope and filters", async () => {
    const { api, model: modelApi } = makeApi();
    modelApi.list.mockResolvedValue(
      ok({
        location: { directory: "/w" },
        data: [model({}), model({ id: "alt", name: "Old", status: "deprecated" })]
      })
    );
    const s = svc(api);
    const out = await s.listModels({ directory: "/w" });
    expect(out).toEqual([
      {
        ref: { id: "gpt", providerID: "openai" },
        label: "GPT",
        providerName: "openai",
        variants: [],
        context: 100000,
        vision: false
      }
    ]);
    expect(modelApi.list).toHaveBeenCalledWith(
      { location: { directory: "/w" } },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("listAgents unwraps the location envelope and filters", async () => {
    const { api, agent: agentApi } = makeApi();
    agentApi.list.mockResolvedValue(
      ok({
        location: { directory: "/w" },
        data: [
          agent({ description: "Builds and changes code." }),
          agent({ id: "sub", mode: "subagent" }),
          agent({ id: "hidden", hidden: true })
        ]
      })
    );
    const s = svc(api);
    const out = await s.listAgents({ directory: "/w" });
    expect(out).toEqual([{ id: "build", label: "build", description: "Builds and changes code." }]);
    expect(agentApi.list).toHaveBeenCalledWith(
      { location: { directory: "/w" } },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("listCommands unwraps the location envelope (with and without location)", async () => {
    const { api, command: commandApi } = makeApi();
    commandApi.list.mockResolvedValue(
      ok({
        location: { directory: "/w" },
        data: [
          cmd({ name: "init", description: "Initializes the project." }),
          cmd({ name: "review" })
        ]
      })
    );
    const s = svc(api);
    const out = await s.listCommands({ directory: "/w" });
    expect(out).toEqual([
      { name: "init", description: "Initializes the project." },
      { name: "review" }
    ]);
    expect(commandApi.list).toHaveBeenCalledWith(
      { location: { directory: "/w" } },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );

    commandApi.list.mockReset();
    commandApi.list.mockResolvedValue(ok({ data: [] }));
    expect(await s.listCommands()).toEqual([]);
    expect(commandApi.list).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("listCommands classifies server errors", async () => {
    const { api, command: commandApi } = makeApi();
    commandApi.list.mockResolvedValue(fail(404, { _tag: "NotFoundError", message: "no location" }));
    await expect(svc(api).listCommands()).rejects.toMatchObject({
      code: "not-found",
      named: "NotFoundError"
    });
  });

  describe("listPendingQuestions (form endpoint, server 2.3.2)", () => {
    function mockFetch(status: number, body: unknown, empty = false) {
      const fn = vi.fn(
        async (_url: string, _init?: RequestInit) =>
          new Response(empty ? "" : JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" }
          })
      );
      vi.stubGlobal("fetch", fn);
      return fn;
    }
    afterEach(() => vi.unstubAllGlobals());

    it("converts the form list into cards and filters non-question forms", async () => {
      const { api, session } = makeApi();
      const fn = mockFetch(200, {
        data: [
          {
            id: "frm_1",
            sessionID: "s1",
            title: "Questions",
            metadata: { kind: "question", tool: { messageID: "m1", id: "t1" } },
            fields: [
              {
                key: "q0",
                title: "Color",
                description: "Which?",
                type: "string",
                options: [
                  { value: "red", label: "Red", description: "" },
                  { value: "blue", label: "Blue", description: "" }
                ],
                custom: true
              }
            ]
          },
          {
            id: "frm_2",
            sessionID: "s1",
            title: "Other",
            metadata: { kind: "other" },
            fields: [{ key: "x", title: "X", type: "string" }]
          }
        ]
      });
      const s = new SessionService(api, "http://127.0.0.1:4096", 5000, "pw");
      expect(await s.listPendingQuestions("s1")).toEqual([
        {
          id: "frm_1",
          sessionID: "s1",
          questions: [
            {
              key: "q0",
              header: "Color",
              question: "Which?",
              options: [
                { label: "Red", description: "", value: "red" },
                { label: "Blue", description: "", value: "blue" }
              ],
              multiple: false,
              custom: true
            }
          ]
        }
      ]);
      expect(session.question.list).not.toHaveBeenCalled();
      const [url, init] = fn.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://127.0.0.1:4096/api/session/s1/form");
      expect(init?.method).toBe("GET");
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        "Basic " + Buffer.from("opencode:pw", "utf8").toString("base64")
      );
    });

    it("returns the empty list for an empty form list (no legacy fallback)", async () => {
      const { api, session } = makeApi();
      mockFetch(200, { data: [] });
      const s = svc(api);
      expect(await s.listPendingQuestions("s1")).toEqual([]);
      expect(session.question.list).not.toHaveBeenCalled();
    });

    it("falls back to the legacy list without the form endpoint", async () => {
      const { api, session } = makeApi();
      mockFetch(404, { _tag: "NotFound", message: "not found" });
      session.question.list.mockResolvedValue(
        ok({
          data: [
            {
              id: "q1",
              sessionID: "s1",
              questions: [
                {
                  header: "Color",
                  question: "Which?",
                  options: [{ label: "Red", description: "" }]
                }
              ]
            }
          ]
        })
      );
      const s = svc(api);
      expect(await s.listPendingQuestions("s1")).toEqual([
        {
          id: "q1",
          sessionID: "s1",
          questions: [
            {
              header: "Color",
              question: "Which?",
              options: [{ label: "Red", description: "" }],
              multiple: false,
              custom: false
            }
          ]
        }
      ]);
      expect(session.question.list).toHaveBeenCalledWith(
        { sessionID: "s1" },
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    });

    it("classifies server errors of both endpoints", async () => {
      const { api, session } = makeApi();
      mockFetch(404, { _tag: "NotFound", message: "not found" });
      session.question.list.mockResolvedValue(
        fail(404, { _tag: "SessionNotFoundError", message: "Session missing" })
      );
      await expect(svc(api).listPendingQuestions("s1")).rejects.toMatchObject({
        code: "not-found",
        named: "SessionNotFoundError"
      });
    });
  });

  describe("listPendingPermissions", () => {
    function mockFetch(status: number, body: unknown, empty = false) {
      const fn = vi.fn(
        async (_url: string, _init?: RequestInit) =>
          new Response(empty ? "" : JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" }
          })
      );
      vi.stubGlobal("fetch", fn);
      return fn;
    }
    afterEach(() => vi.unstubAllGlobals());

    it("converts the envelope into cards and passes the session ID", async () => {
      const { api, session } = makeApi();
      mockFetch(200, { data: [] });
      session.permission.list.mockResolvedValue(
        ok({ data: [{ id: "p1", sessionID: "s1", action: "bash", resources: ["npm i"] }] })
      );
      const s = svc(api);
      expect(await s.listPendingPermissions("s1")).toEqual([
        { id: "p1", sessionID: "s1", action: "bash", resources: ["npm i"] }
      ]);
      expect(session.permission.list).toHaveBeenCalledWith(
        { sessionID: "s1" },
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    });
  });

  describe("answerForm (question form, server 2.3.2)", () => {
    function mockFetch(status: number, body: unknown, empty = false) {
      const fn = vi.fn(
        async (_url: string, _init?: RequestInit) =>
          new Response(empty ? null : JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" }
          })
      );
      vi.stubGlobal("fetch", fn);
      return fn;
    }
    afterEach(() => vi.unstubAllGlobals());

    it("sends the field map to the reply endpoint (204)", async () => {
      const { api } = makeApi();
      const fn = mockFetch(204, null, true);
      const s = new SessionService(api, "http://127.0.0.1:4096", 5000, "pw");
      await s.answerForm("s1", "frm_1", { q0: "red", q1: ["A", "B"] });
      expect(fn).toHaveBeenCalledTimes(1);
      const [url, init] = fn.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://127.0.0.1:4096/api/session/s1/form/frm_1/reply");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ answer: { q0: "red", q1: ["A", "B"] } });
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        "Basic " + Buffer.from("opencode:pw", "utf8").toString("base64")
      );
    });

    it("classifies errors of the reply endpoint", async () => {
      const { api } = makeApi();
      mockFetch(409, { _tag: "FormAlreadySettledError", message: "already answered" });
      await expect(svc(api).answerForm("s1", "frm_1", { q0: "x" })).rejects.toMatchObject({
        code: "conflict",
        named: "FormAlreadySettledError"
      });
    });
  });

  describe("runCommand (direct POST, flat wire shape)", () => {
    function mockFetch(status: number, body: unknown, empty = false) {
      const fn = vi.fn(
        async (_url: string, _init?: RequestInit) =>
          new Response(empty ? "" : JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" }
          })
      );
      vi.stubGlobal("fetch", fn);
      return fn;
    }
    afterEach(() => vi.unstubAllGlobals());

    it("sends { name, text } flat to the command endpoint", async () => {
      const { api } = makeApi();
      const fn = mockFetch(200, { data: { id: "adm_1", sessionID: "s1" } });
      const s = new SessionService(api, "http://127.0.0.1:4096", 5000, "pw");
      await s.runCommand("s1", "review", "focus on tests");
      expect(fn).toHaveBeenCalledTimes(1);
      const [url, init] = fn.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://127.0.0.1:4096/api/session/s1/command");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({
        name: "review",
        text: "focus on tests"
      });
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        "Basic " + Buffer.from("opencode:pw", "utf8").toString("base64")
      );
    });

    it("defaults text to empty (server requires the key)", async () => {
      const { api } = makeApi();
      const fn = mockFetch(200, { data: {} });
      const s = svc(api);
      await s.runCommand("s1", "init");
      const [, init] = fn.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init?.body))).toEqual({ name: "init", text: "" });
    });

    it("classifies an unknown command (404) as not-found", async () => {
      const { api } = makeApi();
      mockFetch(404, {
        _tag: "CommandNotFoundError",
        command: "zzz",
        message: "Command not found: zzz"
      });
      await expect(svc(api).runCommand("s1", "zzz")).rejects.toMatchObject({
        code: "not-found",
        named: "CommandNotFoundError"
      });
    });
  });

  it("timeout is classified as unreachable", async () => {
    const { api, session } = makeApi();
    session.get.mockImplementation(
      (_params: unknown, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          const onAbort = () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          if (options.signal.aborted) onAbort();
          options.signal.addEventListener("abort", onAbort);
        })
    );
    await expect(svc(api, 15).getSession("s1")).rejects.toBeInstanceOf(ChatServerError);
    await expect(svc(api, 15).getSession("s1")).rejects.toMatchObject({ code: "unreachable" });
  });
});

describe("SessionService: providers, inbox, background (direct routes)", () => {
  const base = "http://127.0.0.1:4096";
  const call = (fn: ReturnType<typeof vi.fn>, n = 0): [string, RequestInit] =>
    fn.mock.calls[n] as [string, RequestInit];

  it("listIntegrations: GET /api/integration with the location", async () => {
    const f = mockFetch(200, { data: [] });
    await svc(makeApi().api).listIntegrations({ directory: "/w/p" });
    const [url, init] = call(f);
    expect(url.startsWith(base + "/api/integration?")).toBe(true);
    expect(decodeURIComponent(url)).toContain("location[directory]=/w/p");
    expect(init.method).toBe("GET");
  });

  it("connectKey / startOAuth / completeOAuth / cancelOAuth / deleteCredential", async () => {
    const s = svc(makeApi().api);
    let f = mockFetch(200, {});
    await s.connectKey("open ai", "sk-1");
    expect(call(f)[0]).toBe(base + "/api/integration/open%20ai/connect/key");
    expect(call(f)[1].method).toBe("POST");
    expect(JSON.parse(String(call(f)[1].body))).toEqual({ key: "sk-1" });

    f = mockFetch(200, {
      data: { attemptID: "a1", url: "https://x", instructions: "", mode: "auto" }
    });
    expect(await s.startOAuth("openai", "m1")).toMatchObject({ data: { attemptID: "a1" } });
    expect(call(f)[0]).toBe(base + "/api/integration/openai/connect/oauth");
    expect(JSON.parse(String(call(f)[1].body))).toEqual({ methodID: "m1" });

    f = mockFetch(200, { data: { status: "pending" } });
    await s.oauthStatus("openai", "a1");
    expect(call(f)[0]).toBe(base + "/api/integration/openai/connect/oauth/a1");

    f = mockFetch(200, {});
    await s.completeOAuth("openai", "a1", "CODE");
    expect(call(f)[0]).toBe(base + "/api/integration/openai/connect/oauth/a1/complete");
    expect(JSON.parse(String(call(f)[1].body))).toEqual({ code: "CODE" });

    f = mockFetch(200, {});
    await s.cancelOAuth("openai", "a1");
    expect(call(f)[1].method).toBe("DELETE");

    f = mockFetch(200, {});
    await s.deleteCredential("cred_1");
    expect(call(f)[0]).toBe(base + "/api/credential/cred_1");
    expect(call(f)[1].method).toBe("DELETE");
  });

  it("connectKey with a name; listCredentials / activateCredential / getUsageLimits", async () => {
    const s = svc(makeApi().api);
    let f = mockFetch(200, {});
    await s.connectKey("anthropic", "sk-2", "private", { directory: "/w" });
    expect(JSON.parse(String(call(f)[1].body))).toEqual({ key: "sk-2", label: "private" });
    // Same server location as the list (without it the server may not find
    // the integration – seen live 2.4.3).
    expect(decodeURIComponent(call(f)[0])).toBe(
      base + "/api/integration/anthropic/connect/key?location[directory]=/w"
    );
    f = mockFetch(200, {});
    await s.completeOAuth("openai", "a1", "C", { directory: "/w" });
    expect(decodeURIComponent(call(f)[0])).toBe(
      base + "/api/integration/openai/connect/oauth/a1/complete?location[directory]=/w"
    );
    f = mockFetch(200, { data: [] });
    await s.listCredentials();
    expect(call(f)[0]).toBe(base + "/api/credential");
    f = mockFetch(200, {});
    await s.activateCredential("cred_2");
    expect(call(f)[0]).toBe(base + "/api/credential/cred_2/activate");
    expect(call(f)[1].method).toBe("POST");
    f = mockFetch(200, { data: null });
    expect(await s.getUsageLimits({ directory: "/w" })).toEqual({ data: null });
    expect(call(f)[0].startsWith(base + "/api/experimental/usage/limits?")).toBe(true);
  });

  it("listInbox / cancelInbox / backgroundTools", async () => {
    const s = svc(makeApi().api);
    let f = mockFetch(200, { data: [] });
    await s.listInbox("ses_1");
    expect(call(f)[0]).toBe(base + "/api/session/ses_1/inbox");
    f = mockFetch(200, {});
    await s.cancelInbox("ses_1", "msg_2");
    expect(call(f)[0]).toBe(base + "/api/session/ses_1/inbox/msg_2");
    expect(call(f)[1].method).toBe("DELETE");
    f = mockFetch(200, {});
    await s.backgroundTools("ses_1");
    expect(call(f)[0]).toBe(base + "/api/session/ses_1/background");
    expect(call(f)[1].method).toBe("POST");
  });

  it("server errors are thrown", async () => {
    mockFetch(404, { _tag: "IntegrationNotFoundError", integrationID: "x", message: "nope" });
    await expect(svc(makeApi().api).connectKey("x", "k")).rejects.toThrow();
  });
});
