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
// Test-Fakes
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

/** Stubbt den globalen fetch und liefert den Aufruf-Mock. */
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
    template: "Initialisiere das Projekt.",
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

  it("setzt, liest und raeumt lokale Titel mit Praefix", async () => {
    const store = fakeStore();
    const titles = new LocalTitleStore(store);
    expect(titles.titleOf("s1")).toBeUndefined();
    await titles.set("s1", "Mein Titel");
    expect(store.update).toHaveBeenCalledWith("opencodeChat.localTitle.s1", "Mein Titel");
    expect(titles.titleOf("s1")).toBe("Mein Titel");
    await titles.clear("s1");
    expect(store.update).toHaveBeenCalledWith("opencodeChat.localTitle.s1", undefined);
    expect(titles.titleOf("s1")).toBeUndefined();
  });

  it("ignoriert nicht-String- oder leere Werte", () => {
    const store = fakeStore();
    store.map.set("opencodeChat.localTitle.s1", 42);
    expect(new LocalTitleStore(store).titleOf("s1")).toBeUndefined();
    store.map.set("opencodeChat.localTitle.s1", "");
    expect(new LocalTitleStore(store).titleOf("s1")).toBeUndefined();
  });
});

describe("sessionToSummary", () => {
  it("mappt Basisfeldern und optionalen Zusatz", () => {
    const info = sessionInfo({ model: { id: "gpt", providerID: "openai" }, title: "T" });
    const s = sessionToSummary(info, { localTitle: "Lokal", busy: true });
    expect(s).toEqual({
      id: "ses1",
      title: "T",
      localTitle: "Lokal",
      updatedAt: 200,
      model: "openai/gpt",
      location: "/w",
      busy: true
    });
  });

  it("kann mit fehlenden Feldern leben", () => {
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
  it("listet je Modell einen Eintrag mit Varianten-Liste", () => {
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

  it("filtert deaktivierte, deprecated und ungueltige Eintraege", () => {
    const out = toModelChoices([
      model({ enabled: false }),
      model({ id: "old", name: "Alt", status: "deprecated" }),
      { ...model(), id: "" },
      { ...model(), providerID: "" },
      { ...model(), name: "" }
    ] as ModelV2Info[]);
    expect(out).toEqual([]);
  });

  it("spruegt Varianten ohne id ueber", () => {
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

  it("fuehrt duplizierte Modelle zusammen (Varianten vereinigt)", () => {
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

  it("mappt Anzeige-Metadaten (Kontext, Vision, Release-Zeitpunkt)", () => {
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

  it("laesst fehlende oder ungueltige Metadaten weg", () => {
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
  it("mappt primäre Agenten (label = id, Beschreibung getrimmt)", () => {
    const out = toAgentChoices([
      agent({ description: "  Baut und ändert Code.  " }),
      agent({ id: "plan", mode: "all", description: "Leseplan" })
    ]);
    expect(out).toEqual([
      { id: "build", label: "build", description: "Baut und ändert Code." },
      { id: "plan", label: "plan", description: "Leseplan" }
    ]);
  });

  it("filtert Subagenten und versteckte Agenten", () => {
    const out = toAgentChoices([
      agent({ id: "sub", mode: "subagent" }),
      agent({ id: "versteckt", hidden: true }),
      agent({ id: "build" })
    ]);
    expect(out).toEqual([{ id: "build", label: "build" }]);
  });

  it("ignoriert leere IDs und fuehrt Duplikate zusammen", () => {
    const out = toAgentChoices([
      { ...agent(), id: "" },
      agent({ id: "build" }),
      agent({ id: "build", description: "Doppelt" })
    ]);
    expect(out).toEqual([{ id: "build", label: "build" }]);
  });

  it("ignoriert leere Beschreibungen", () => {
    const out = toAgentChoices([agent({ description: "   " })]);
    expect(out).toEqual([{ id: "build", label: "build" }]);
  });
});

describe("toCommandItems", () => {
  it("mappt Name und Beschreibung", () => {
    const out = toCommandItems([
      cmd({ name: "init", description: "Initialisiert das Projekt." }),
      cmd({ name: "review" })
    ]);
    expect(out).toEqual([
      { name: "init", description: "Initialisiert das Projekt." },
      { name: "review" }
    ]);
  });

  it("filtert ungueltige Namen und fuehrt Duplikate zusammen", () => {
    const out = toCommandItems([
      { ...cmd(), name: "" },
      cmd({ name: "review" }),
      cmd({ name: "review", description: "Doppelt" })
    ]);
    expect(out).toEqual([{ name: "review" }]);
  });

  it("ignoriert leere Beschreibungen", () => {
    const out = toCommandItems([cmd({ description: "  " })]);
    expect(out).toEqual([{ name: "init" }]);
  });
});

describe("toQuestionCards / toPermissionCards", () => {
  const questionReq = {
    id: "q1",
    sessionID: "other",
    questions: [
      { header: "Farbe", question: "Welche?", options: [{ label: "Rot", description: "" }] }
    ]
  };
  const expectedQuestion = [
    {
      id: "q1",
      sessionID: "s1",
      questions: [
        {
          header: "Farbe",
          question: "Welche?",
          options: [{ label: "Rot", description: "" }],
          multiple: false,
          custom: false
        }
      ]
    }
  ];

  it("konvertiert nacktes Array und Envelopes mit der abgefragten Session-ID", () => {
    expect(toQuestionCards("s1", [questionReq])).toEqual(expectedQuestion);
    expect(toQuestionCards("s1", { data: [questionReq] })).toEqual(expectedQuestion);
    expect(toQuestionCards("s1", { location: { directory: "/w" }, data: [questionReq] })).toEqual(
      expectedQuestion
    );
    // Einträge ohne ID und nicht-Records werden übersprungen.
    expect(toQuestionCards("s1", [{ id: "", questions: [] }, "Junk"])).toEqual([]);
  });

  it("verliehlt leere oder ungültige Fragenlisten eine Platzhalter-Frage", () => {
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

  it("filtert leere und fremde Bodies auf die leere Liste", () => {
    expect(toQuestionCards("s1", { data: [] })).toEqual([]);
    expect(toQuestionCards("s1", "nonsense")).toEqual([]);
    expect(toQuestionCards("s1", null)).toEqual([]);
    expect(toPermissionCards("s1", [])).toEqual([]);
    expect(toPermissionCards("s1", { data: "kaputt" })).toEqual([]);
  });

  it("konvertiert Permissions, filtert Nicht-Strings und uebernimmt Metadaten", () => {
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
  it("ping loest bei 200 auf und ruft session.list(limit 1) auf", async () => {
    const { api, session } = makeApi();
    session.list.mockResolvedValue(ok({ data: [sessionInfo()], cursor: null }));
    await expect(svc(api).ping()).resolves.toBeUndefined();
    expect(session.list).toHaveBeenCalledWith(
      { order: "desc", limit: 1 },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("ping klassifiziert 401 als auth-Fehler", async () => {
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

  it("ping klassifiziert Abbruch (Timeout) als unreachable", async () => {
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

  it("listSessions holt neueste zuerst und gibt Suche weiter", async () => {
    const { api, session } = makeApi();
    session.list.mockResolvedValue(
      ok({ data: [sessionInfo({ id: "a" }), sessionInfo({ id: "b" })], cursor: null })
    );
    const s = svc(api);
    const list = await s.listSessions("foo");
    expect(list.map((x) => x.id)).toEqual(["a", "b"]);
    expect(session.list).toHaveBeenCalledWith(
      { order: "desc", limit: 200, search: "foo" },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("listSessions gibt den Projektordner als directory weiter", async () => {
    const { api, session } = makeApi();
    session.list.mockResolvedValue(ok({ data: [], cursor: null }));
    await svc(api).listSessions(undefined, "/w/proj");
    expect(session.list).toHaveBeenCalledWith(
      { order: "desc", limit: 200, directory: "/w/proj" },
      expect.anything()
    );
    await svc(api).listSessions("foo", "");
    expect(session.list).toHaveBeenLastCalledWith(
      { order: "desc", limit: 200, search: "foo" },
      expect.anything()
    );
  });

  it("listSessions ohne Suchbegriff und mit ungültiger Antwort", async () => {
    const { api, session } = makeApi();
    session.list.mockResolvedValue(ok({ data: "kaputt" }));
    const s = svc(api);
    expect(await s.listSessions()).toEqual([]);
    expect(session.list).toHaveBeenCalledWith(
      { order: "desc", limit: 200 },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("401 wird als auth-Fehler klassifiziert", async () => {
    const { api, session } = makeApi();
    session.list.mockResolvedValue(
      fail(401, { _tag: "UnauthorizedError", message: "Authentication required" })
    );
    await expect(svc(api).listSessions()).rejects.toMatchObject({
      name: "ChatServerError",
      code: "auth",
      status: 401,
      message: "Authentication required"
    });
  });

  it("404 mit Named Error wird als not-found klassifiziert", async () => {
    const { api, session } = makeApi();
    session.get.mockResolvedValue(fail(404, { _tag: "NotFoundError", message: "Session fehlt" }));
    await expect(svc(api).getSession("x")).rejects.toMatchObject({
      code: "not-found",
      message: "Session fehlt"
    });
  });

  it("createSession POSTet model und location als JSON-Body", async () => {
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

  it("createSession schickt ohne Parameter ein leeres JSON-Objekt (nicht leerer Body)", async () => {
    const { api } = makeApi();
    const info = sessionInfo();
    const fn = mockFetch(200, { data: info });
    const s = new SessionService(api, "http://127.0.0.1:4096", 5000, "pw");
    await s.createSession();
    const [, init] = fn.mock.calls[0] as [string, RequestInit];
    // Das SDK würde hier einen komplett leeren Body senden, den der
    // Server mit 400 "Expected object" ablehnt – daher immer "{}".
    expect(String(init?.body)).toBe("{}");
  });

  it("getMessages holt mit limit 200 und order asc (eine Seite)", async () => {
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

  it("getMessages paginiert über cursor.next bis zur leeren Seite", async () => {
    const { api, session } = makeApi();
    const m = (id: string) => ({ id, time: { created: 1 }, text: "t", type: "user" }) as const;
    // Wie der echte Server: auch auf der letzten Seite gibt es einen Cursor,
    // die Paginierung endet erst mit einer leeren Seite.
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
    // Folgende Seiten: Cursor statt order (die Kombination ist nicht erlaubt).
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

  it("getMessages bricht bei null-Cursor ab (keine weitere Seite)", async () => {
    const { api, session } = makeApi();
    const msg = { id: "u1", time: { created: 1 }, text: "t", type: "user" } as const;
    session.messages.mockResolvedValue(ok({ data: [msg], cursor: {} }));
    expect(await svc(api).getMessages("s1")).toEqual([msg]);
    expect(session.messages).toHaveBeenCalledTimes(1);
  });

  it("getMessages akzeptiert auch Location-Envelope und nacktes Array", async () => {
    const { api, session } = makeApi();
    const msg = { id: "u1", time: { created: 1 }, text: "t", type: "user" } as const;
    session.messages.mockResolvedValueOnce(
      ok({ location: { directory: "/w" }, data: { data: [msg], cursor: { next: null } } })
    );
    expect(await svc(api).getMessages("s1")).toEqual([msg]);
    session.messages.mockResolvedValueOnce(ok({ location: { directory: "/w" }, data: [msg] }));
    expect(await svc(api).getMessages("s2")).toEqual([msg]);
  });

  it("activeSessions liefert die Set aus den Keys", async () => {
    const { api, session } = makeApi();
    session.active.mockResolvedValue(ok({ data: { sesA: { busy: true }, sesB: {} } }));
    expect(await svc(api).activeSessions()).toEqual(new Set(["sesA", "sesB"]));
  });

  describe("sendPrompt (direkter POST, flache Wire-Shape)", () => {
    it("sendet den PromptInput flach mit Basic-Auth und liefert die admitted Eingabe", async () => {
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

    it("klassifiziert ein 400-Named-Error (Missing key) als bad-request", async () => {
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

  it("interrupt und switchModel loesen auf 204 (ohne Payload)", async () => {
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

  describe("compact (direkter POST – der Server verlangt einen Body)", () => {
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

    it("sendet den leeren Objekt-Body mit Basic-Auth und loest auf", async () => {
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

    it("klassifiziert Antwortfehler (z. B. 409 bei aktiver Session)", async () => {
      mockFetch(409, { _tag: "ConflictError", message: "Session aktiv" });
      const s = new SessionService(makeApi().api, "http://127.0.0.1:4096", 5000, "pw");
      await expect(s.compact("s1")).rejects.toMatchObject({
        code: "conflict",
        message: "Session aktiv"
      });
    });
  });

  it("switchAgent loest auf 204 und sendet Session + Agent", async () => {
    const { api, session } = makeApi();
    session.switchAgent.mockResolvedValue({ error: undefined, response: { status: 204 } });
    const s = svc(api);
    await expect(s.switchAgent("s1", "plan")).resolves.toBeUndefined();
    expect(session.switchAgent).toHaveBeenCalledWith(
      { sessionID: "s1", agent: "plan" },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("replyPermission und answerQuestion nutzen die korrekten Payloads", async () => {
    const { api, session } = makeApi();
    session.permission.reply.mockResolvedValue({ error: undefined, response: { status: 204 } });
    session.question.reply.mockResolvedValue({ error: undefined, response: { status: 204 } });
    const s = svc(api);
    await s.replyPermission("s1", "p1", "always", "bitte");
    expect(session.permission.reply).toHaveBeenCalledWith(
      { sessionID: "s1", requestID: "p1", reply: "always", message: "bitte" },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    await s.replyPermission("s1", "p1", "once");
    expect(session.permission.reply).toHaveBeenLastCalledWith(
      { sessionID: "s1", requestID: "p1", reply: "once" },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    await s.answerQuestion("s1", "q1", [["Rot"], ["M", "L"]]);
    expect(session.question.reply).toHaveBeenCalledWith(
      { sessionID: "s1", requestID: "q1", questionV2Reply: { answers: [["Rot"], ["M", "L"]] } },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("Antwortfehler bei 204-Aufruf wird klassifiziert", async () => {
    const { api, session } = makeApi();
    session.interrupt.mockResolvedValue(
      fail(409, { _tag: "ConflictError", message: "Session aktiv" })
    );
    await expect(svc(api).interrupt("s1")).rejects.toMatchObject({
      code: "conflict",
      message: "Session aktiv"
    });
  });

  it("listModels loest die Location-Envelope auf und filtert", async () => {
    const { api, model: modelApi } = makeApi();
    modelApi.list.mockResolvedValue(
      ok({
        location: { directory: "/w" },
        data: [model({}), model({ id: "alt", name: "Alt", status: "deprecated" })]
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

  it("listAgents loest die Location-Envelope auf und filtert", async () => {
    const { api, agent: agentApi } = makeApi();
    agentApi.list.mockResolvedValue(
      ok({
        location: { directory: "/w" },
        data: [
          agent({ description: "Baut und ändert Code." }),
          agent({ id: "sub", mode: "subagent" }),
          agent({ id: "versteckt", hidden: true })
        ]
      })
    );
    const s = svc(api);
    const out = await s.listAgents({ directory: "/w" });
    expect(out).toEqual([{ id: "build", label: "build", description: "Baut und ändert Code." }]);
    expect(agentApi.list).toHaveBeenCalledWith(
      { location: { directory: "/w" } },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("listCommands loest die Location-Envelope auf (mit und ohne Location)", async () => {
    const { api, command: commandApi } = makeApi();
    commandApi.list.mockResolvedValue(
      ok({
        location: { directory: "/w" },
        data: [
          cmd({ name: "init", description: "Initialisiert das Projekt." }),
          cmd({ name: "review" })
        ]
      })
    );
    const s = svc(api);
    const out = await s.listCommands({ directory: "/w" });
    expect(out).toEqual([
      { name: "init", description: "Initialisiert das Projekt." },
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

  it("listCommands klassifiziert Serverfehler", async () => {
    const { api, command: commandApi } = makeApi();
    commandApi.list.mockResolvedValue(
      fail(404, { _tag: "NotFoundError", message: "keine Location" })
    );
    await expect(svc(api).listCommands()).rejects.toMatchObject({
      code: "not-found",
      named: "NotFoundError"
    });
  });

  describe("listPendingQuestions (Form-Endpunkt, Server 2.3.2)", () => {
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

    it("konvertiert die Form-Liste in Karten und filtert nicht-Frage-Forms", async () => {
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
                title: "Farbe",
                description: "Welche?",
                type: "string",
                options: [
                  { value: "red", label: "Rot", description: "" },
                  { value: "blue", label: "Blau", description: "" }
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
              header: "Farbe",
              question: "Welche?",
              options: [
                { label: "Rot", description: "", value: "red" },
                { label: "Blau", description: "", value: "blue" }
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

    it("liefert bei leerer Form-Liste die leere Liste (ohne Legacy-Fallback)", async () => {
      const { api, session } = makeApi();
      mockFetch(200, { data: [] });
      const s = svc(api);
      expect(await s.listPendingQuestions("s1")).toEqual([]);
      expect(session.question.list).not.toHaveBeenCalled();
    });

    it("faellt ohne Form-Endpunkt auf die Legacy-Liste zurueck", async () => {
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
                  header: "Farbe",
                  question: "Welche?",
                  options: [{ label: "Rot", description: "" }]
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
              header: "Farbe",
              question: "Welche?",
              options: [{ label: "Rot", description: "" }],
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

    it("klassifiziert Serverfehler beider Endpunkte", async () => {
      const { api, session } = makeApi();
      mockFetch(404, { _tag: "NotFound", message: "not found" });
      session.question.list.mockResolvedValue(
        fail(404, { _tag: "SessionNotFoundError", message: "Session fehlt" })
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

    it("konvertiert die Envelope in Karten und uebergibt die Session-ID", async () => {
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

  describe("answerForm (Frage-Form, Server 2.3.2)", () => {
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

    it("sendet die Feld-Map auf den Reply-Endpunkt (204)", async () => {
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

    it("klassifiziert Fehler des Reply-Endpunkts", async () => {
      const { api } = makeApi();
      mockFetch(409, { _tag: "FormAlreadySettledError", message: "already answered" });
      await expect(svc(api).answerForm("s1", "frm_1", { q0: "x" })).rejects.toMatchObject({
        code: "conflict",
        named: "FormAlreadySettledError"
      });
    });
  });

  describe("runCommand (direkter POST, flache Wire-Shape)", () => {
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

    it("sendet { name, text } flach auf den Command-Endpunkt", async () => {
      const { api } = makeApi();
      const fn = mockFetch(200, { data: { id: "adm_1", sessionID: "s1" } });
      const s = new SessionService(api, "http://127.0.0.1:4096", 5000, "pw");
      await s.runCommand("s1", "review", "fokus auf tests");
      expect(fn).toHaveBeenCalledTimes(1);
      const [url, init] = fn.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://127.0.0.1:4096/api/session/s1/command");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({
        name: "review",
        text: "fokus auf tests"
      });
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        "Basic " + Buffer.from("opencode:pw", "utf8").toString("base64")
      );
    });

    it("defaultet text auf leer (Server verlangt den Key)", async () => {
      const { api } = makeApi();
      const fn = mockFetch(200, { data: {} });
      const s = svc(api);
      await s.runCommand("s1", "init");
      const [, init] = fn.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init?.body))).toEqual({ name: "init", text: "" });
    });

    it("klassifiziert einen unbekannten Befehl (404) als not-found", async () => {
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

  it("Zeitueberschreitung wird als unreachable klassifiziert", async () => {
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
