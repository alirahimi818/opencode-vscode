/**
 * ChatController-Tests: kompletter Ablauf gegen einen Fake-SDK-Client und
 * einen Fake-SSE-Stream (kein Netzwerk). Abgedeckt: Verbindung (ok, 401,
 * unerreichbar), Senden/Stoppen/Wiederholen, Live-Events, Permissions,
 * Fragen, Modellwahl, Webview-Handshake und -Nachrichten, Dispose.
 */
import type { OpencodeClient } from "@opencode-ai/sdk/v2/client";
import type { ModelV2Info, SessionV2Info, V2Event } from "@opencode-ai/sdk/v2/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChatController,
  type ChatControllerActions,
  type ConfigSource,
  type MementoLike,
  type TitleStore,
  type WebviewLike
} from "../../src/chatController";
import type { AttachmentRef, ConnectionStatus, ExtensionToWebview } from "../../src/protocol";

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

function ok(data: unknown): Record<string, unknown> {
  return { data, error: undefined, response: { status: 200 }, request: {} };
}

function fail(status: number, error: unknown): Record<string, unknown> {
  return { data: undefined, error, response: { status }, request: {} };
}

function sessionInfo(over: Partial<SessionV2Info> = {}): SessionV2Info {
  return {
    id: "ses_a",
    projectID: "p",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 100, updated: 200 },
    title: "Foo Bar",
    location: { directory: "/w" },
    ...over
  };
}

const MODEL_INFO: ModelV2Info = {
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
  limit: { context: 100000, output: 8000 }
};

function ev(type: string, data: unknown, id = "evt_1"): V2Event {
  return { id, type, data } as unknown as V2Event;
}

/** Einfache Ereignis-Queue, die als AsyncGenerator (SSE-Stream-Fake) gelesen wird. */
class EventQueue {
  private items: V2Event[] = [];
  private waiters: Array<() => void> = [];
  private closed = false;

  push(item: V2Event): void {
    this.items.push(item);
    const w = this.waiters.shift();
    if (w) w();
  }

  close(): void {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w();
  }

  async *stream(): AsyncGenerator<V2Event, void, unknown> {
    for (;;) {
      while (this.items.length > 0) {
        const item = this.items.shift();
        if (item === undefined) break;
        yield item;
      }
      if (this.closed) return;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }
}

interface FakeWebview {
  wv: WebviewLike;
  received: ExtensionToWebview[];
  send(message: unknown): void;
  last(type: string): ExtensionToWebview | undefined;
  count(type: string): number;
}

function makeWebview(): FakeWebview {
  const received: ExtensionToWebview[] = [];
  const listeners = new Set<(m: unknown) => void>();
  const wv: WebviewLike = {
    postMessage: (m: unknown) => {
      received.push(m as ExtensionToWebview);
    },
    onDidReceiveMessage: (listener: (m: unknown) => void) => {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        }
      };
    }
  };
  return {
    wv,
    received,
    send: (m: unknown) => {
      for (const l of [...listeners]) l(m);
    },
    last: (type: string) => {
      for (let i = received.length - 1; i >= 0; i--) {
        const m = received[i];
        if (m && m.type === type) return m;
      }
      return undefined;
    },
    count: (type: string) => received.filter((m) => m.type === type).length
  };
}

function makeMemento(): MementoLike & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    get: <T>(key: string): T | undefined => map.get(key) as T | undefined,
    update: (key: string, value: unknown) => {
      if (value === undefined) map.delete(key);
      else map.set(key, value);
      return Promise.resolve();
    }
  };
}

function makeConfig(over: Partial<Record<string, unknown>> = {}): ConfigSource {
  return {
    get: vi.fn(async () => ({
      baseUrl: "http://127.0.0.1:4096",
      password: "pw",
      timeoutMs: 2000,
      defaultModel: "",
      includeWorkspace: false,
      autoStartServer: false,
      serverCommand: "opencode",
      ...over
    })),
    onDidChange: () => ({ dispose: () => undefined }),
    dispose: () => undefined
  };
}

function makeTitles(): TitleStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    titleOf: (id: string) => map.get(id),
    set: async (id: string, title: string) => {
      map.set(id, title);
    },
    clear: async (id: string) => {
      map.delete(id);
    }
  };
}

function makeActions(): ChatControllerActions {
  return {
    copyText: vi.fn(async () => undefined),
    insertAtCursor: vi.fn(async () => undefined),
    openCodeFile: vi.fn(async () => undefined),
    attachActiveFile: vi.fn(async () => null),
    attachSelection: vi.fn(async () => null),
    saveLocalFiles: vi.fn(async () => null),
    openEditorPanel: vi.fn(() => undefined),
    openNewChatTab: vi.fn(() => undefined),
    restartServer: vi.fn(async () => undefined),
    requestPasswordChange: vi.fn(async () => undefined)
  };
}

interface Harness {
  client: OpencodeClient;
  list: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  prompt: ReturnType<typeof vi.fn>;
  interrupt: ReturnType<typeof vi.fn>;
  compact: ReturnType<typeof vi.fn>;
  switchModel: ReturnType<typeof vi.fn>;
  permissionReply: ReturnType<typeof vi.fn>;
  questionReply: ReturnType<typeof vi.fn>;
  permissionList: ReturnType<typeof vi.fn>;
  questionList: ReturnType<typeof vi.fn>;
  messages: ReturnType<typeof vi.fn>;
  /** Fetch-Aufrufe an die Form-Endpunkte (Server 2.3.2), separat vom prompt. */
  formFetch: ReturnType<typeof vi.fn>;
  catalog: ReturnType<typeof vi.fn>;
  sessionMutate: ReturnType<typeof vi.fn>;
  /** Jobs-API (`/api/experimental/job…`, Server 2.4.3): Liste + cancel. */
  jobFetch: ReturnType<typeof vi.fn>;
  revertFetch: ReturnType<typeof vi.fn>;
  modelList: ReturnType<typeof vi.fn>;
  commandList: ReturnType<typeof vi.fn>;
  agentList: ReturnType<typeof vi.fn>;
  switchAgent: ReturnType<typeof vi.fn>;
  queue: EventQueue;
  subscribeCalls: AbortSignal[];
  memento: MementoLike & { map: Map<string, unknown> };
  titles: TitleStore & { map: Map<string, string> };
  actions: ChatControllerActions;
  config: ConfigSource;
  workspace: { name: string; path: string } | null;
}

function makeHarness(options: { includeWorkspace?: boolean } = {}): Harness {
  const list = vi.fn().mockResolvedValue(ok({ data: [sessionInfo()], cursor: undefined }));
  const create = vi
    .fn()
    .mockResolvedValue(ok({ data: sessionInfo({ id: "ses_new", title: "Neu" }) }));
  // sendPrompt geht per direktem fetch (flache Wire-Shape) – der globale
  // fetch wird hier gestubbt; die Aufrufe landen im `prompt`-Spy.
  const prompt = vi.fn(
    async (_input?: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ data: { id: "adm_1", sessionID: "ses_new" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
  );
  // Form-Endpunkte (Server 2.3.2, listPendingQuestions/answerForm): GET
  // liefert standardmaeßig 404 (älterer Server → Fallback auf die
  // Legacy-`question.list`-Mocks), POST (Reply) 204.
  const formFetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (String(init?.method ?? "GET").toUpperCase() === "POST") {
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ _tag: "NotFound", message: "not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" }
    });
  });
  // Das Compact-Endpunkt geht ebenfalls per direktem fetch (das SDK
  // 1.19.6 kann keinen Body senden; der Server verlangt ein leeres
  // `{}`) – die Aufrufe landen im `compact`-Spy.
  const compact = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(
        JSON.stringify({ data: { id: "msg_c1", sessionID: "ses_new", type: "compaction" } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
  );
  // Katalog-Endpunkte (Server 2.3.x, direkter fetch): Skills und MCP.
  const catalog = vi.fn(async (url: string, _init?: RequestInit) => {
    const data = /\/api\/skill/.test(url)
      ? [
          {
            id: "review-pr",
            name: "review-pr",
            description: "PRs reviewen",
            path: "/w/proj/.opencode/skills/review-pr/SKILL.md",
            content: "x"
          },
          { id: "opencode", name: "OpenCode", path: "skill://opencode/SKILL.md", content: "x" }
        ]
      : /\/api\/mcp/.test(url)
        ? [{ name: "playwright", status: { status: "connected" } }]
        : null;
    if (data === null) return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ location: { directory: "/w/proj" }, data }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  });
  // Zurückspulen (Server 2.3.2): stage liefert einen flachen `{ data }`-Body.
  const revertFetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (/\/revert\/stage$/.test(url)) {
      return new Response(
        JSON.stringify({
          data: {
            messageID: "msg_u1",
            snapshot: "abc",
            files: [
              {
                file: "a.ts",
                status: "modified",
                additions: 0,
                deletions: 2,
                patch: "diff --git a/a.ts b/a.ts\n-x\n-y\n"
              }
            ]
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(null, { status: 204 });
  });
  // Session umbenennen/löschen (PATCH/DELETE /api/session/{id}, Server 2.3.2).
  const sessionMutate = vi.fn(
    async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 })
  );
  const jobFetch = vi.fn(async (url: string, _init?: RequestInit) =>
    /\/cancel$/.test(url)
      ? new Response(null, { status: 204 })
      : new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
  );
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = String(init?.method ?? "GET").toUpperCase();
    if (/\/api\/experimental\/job/.test(url)) return jobFetch(url, init);
    // Permission-Antwort (Server 2.4.x: direkter POST mit `decision`) → auf
    // den bisherigen Spy abbilden, damit die Erwartungen gleich bleiben.
    const perm = /\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/.exec(url);
    if (perm) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, string>;
      const params: Record<string, string> = {
        sessionID: decodeURIComponent(perm[1]!),
        requestID: decodeURIComponent(perm[2]!),
        reply: body.decision ?? body.reply ?? ""
      };
      if (body.message) params.message = body.message;
      try {
        await permissionReply(params, {});
        return new Response(null, { status: 204 });
      } catch (err) {
        return new Response(JSON.stringify({ _tag: "Error", message: String(err) }), {
          status: 500,
          headers: { "Content-Type": "application/json" }
        });
      }
    }
    if (/\/revert(\/|$)/.test(url)) return revertFetch(url, init);
    if ((method === "PATCH" || method === "DELETE") && /\/api\/session\/ses/.test(url)) {
      return sessionMutate(url, init);
    }
    if (/\/api\/(skill|mcp)|\/api\/experimental\/mcp\//.test(url)) return catalog(url, init);
    if (/\/form(\/|$)/.test(url)) return formFetch(input, init);
    if (/\/compact(\/|$)/.test(url)) return compact(input, init);
    // createSession geht per direktem fetch (das SDK löscht leere
    // Bodies) – über den `create`-Spy weiterleiten, damit die
    // Bestands-Assertions an `h.create` gültig bleiben.
    if (url.endsWith("/api/session")) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const result = (await create(body)) as {
        data?: unknown;
        response?: { status?: number } | null;
      };
      return new Response(result.data === undefined ? "null" : JSON.stringify(result.data), {
        status: result.response?.status ?? 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    return prompt(input, init);
  });
  const interrupt = vi.fn().mockResolvedValue(ok(undefined));
  const switchModel = vi.fn().mockResolvedValue(ok(undefined));
  const permissionReply = vi.fn().mockResolvedValue(ok(undefined));
  const questionReply = vi.fn().mockResolvedValue(ok(undefined));
  const permissionList = vi.fn().mockResolvedValue(ok({ data: [] }));
  const questionList = vi.fn().mockResolvedValue(ok({ data: [] }));
  const modelList = vi
    .fn()
    .mockResolvedValue(ok({ location: { directory: "/w/proj" }, data: [MODEL_INFO] }));
  const commandList = vi.fn().mockResolvedValue(
    ok({
      location: { directory: "/w/proj" },
      data: [
        {
          name: "init",
          template: "Initialisiere das Projekt.",
          description: "Initialisiert das Projekt."
        },
        { name: "review", template: "Reviewe den Code." }
      ]
    })
  );
  const messages = vi.fn().mockResolvedValue(ok({ data: [] }));
  const agentList = vi.fn().mockResolvedValue(
    ok({
      location: { directory: "/w/proj" },
      data: [
        {
          id: "build",
          request: { headers: {}, body: {} },
          mode: "primary",
          hidden: false,
          permissions: [],
          description: "Baut und ändert Code."
        },
        {
          id: "plan",
          request: { headers: {}, body: {} },
          mode: "all",
          hidden: false,
          permissions: []
        }
      ]
    })
  );
  const switchAgent = vi.fn().mockResolvedValue(ok(undefined));
  const client = {
    v2: {
      session: {
        list,
        create,
        get: vi.fn().mockResolvedValue(ok({ data: sessionInfo() })),
        messages,
        active: vi.fn().mockResolvedValue(ok({ data: {} })),
        interrupt,
        compact,
        switchModel,
        switchAgent,
        permission: { reply: permissionReply, list: permissionList },
        question: { reply: questionReply, list: questionList }
      },
      model: { list: modelList },
      command: { list: commandList },
      agent: { list: agentList },
      event: { subscribe: vi.fn() }
    }
  } as unknown as OpencodeClient;
  const config = makeConfig({ includeWorkspace: options.includeWorkspace ?? false });
  return {
    client,
    list,
    create,
    prompt,
    interrupt,
    compact,
    switchModel,
    permissionReply,
    questionReply,
    permissionList,
    questionList,
    messages,
    formFetch,
    catalog,
    sessionMutate,
    jobFetch,
    revertFetch,
    modelList,
    commandList,
    agentList,
    switchAgent,
    queue: new EventQueue(),
    subscribeCalls: [],
    memento: makeMemento(),
    titles: makeTitles(),
    actions: makeActions(),
    config,
    workspace: { name: "proj", path: "/w/proj" }
  };
}

interface ControllerSetup {
  controller: ChatController;
  statuses: Array<{ status: ConnectionStatus; detail?: string; busy: boolean }>;
  notified: Array<{ text: string; kind: "info" | "error" }>;
  log: string[];
}

function makeController(
  h: Harness,
  options: { stuckCheckDelayMs?: number; catalogRefreshDelayMs?: number } = {}
): ControllerSetup {
  const statuses: ControllerSetup["statuses"] = [];
  const notified: ControllerSetup["notified"] = [];
  const log: string[] = [];
  const controller = new ChatController({
    config: h.config,
    titles: h.titles,
    workspaceState: h.memento,
    actions: h.actions,
    getWorkspace: () => h.workspace,
    onStatus: (status, detail, busy) => {
      statuses.push({ status, detail, busy });
    },
    notify: (text, kind) => {
      notified.push({ text, kind });
    },
    log: (message) => log.push(message),
    makeClient: () => h.client,
    subscribe: () => (signal: AbortSignal) => {
      h.subscribeCalls.push(signal);
      return Promise.resolve({ stream: h.queue.stream() });
    },
    stuckCheckDelayMs: options.stuckCheckDelayMs,
    catalogRefreshDelayMs: options.catalogRefreshDelayMs
  });
  return { controller, statuses, notified, log };
}

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Gibt das Event-Loop Zeit, damit asynchrone Aeste (Stream, Refreshes) ankommen. */
async function settle(n = 4): Promise<void> {
  for (let i = 0; i < n; i++) await tick();
}

async function connect(c: ControllerSetup): Promise<void> {
  await c.controller.reconnect();
  await settle();
}

/** Erstes Argument des i-ten Mock-Aufrufs (undefined, wenn nicht aufgerufen). */
function argOf(fn: ReturnType<typeof vi.fn>, i = 0): unknown {
  const calls = fn.mock.calls[i];
  return calls ? calls[0] : undefined;
}

/** JSON-Body des i-ten Prompt-POST-Aufrufs (fetch-Spy aus dem Harness). */
function promptBodyOf(fn: ReturnType<typeof vi.fn>, i = 0): Record<string, unknown> {
  const call = fn.mock.calls[i] as [string, RequestInit | undefined] | undefined;
  return JSON.parse(String(call?.[1]?.body)) as Record<string, unknown>;
}

/** URL des i-ten Prompt-POST-Aufrufs (fetch-Spy aus dem Harness). */
function promptUrlOf(fn: ReturnType<typeof vi.fn>, i = 0): string | undefined {
  const call = fn.mock.calls[i] as [string] | undefined;
  return call?.[0];
}

afterEach(() => vi.unstubAllGlobals());

/** Verbunden + Prompt gesendet (aktive Session "ses_new"); Webview registriert. */
async function sendInConnected(c: ControllerSetup, text = "Hallo Welt"): Promise<FakeWebview> {
  await connect(c);
  const wv = makeWebview();
  c.controller.registerWebview(wv.wv);
  await c.controller.send(text, [], wv.wv);
  return wv;
}

// ---------------------------------------------------------------------------

describe("ChatController: Einrichtung", () => {
  it("meldet no-models, wenn der Server keine Modelle liefert, und hebt es wieder auf", async () => {
    const h = makeHarness();
    h.modelList.mockResolvedValue(ok({ location: { directory: "/w/proj" }, data: [] }));
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    expect(c.controller.getSetupIssue()).toEqual({ kind: "no-models" });
    expect(wv.last("setupIssue")).toEqual({ type: "setupIssue", issue: { kind: "no-models" } });

    h.modelList.mockResolvedValue(ok({ location: { directory: "/w/proj" }, data: [MODEL_INFO] }));
    await connect(c);
    expect(c.controller.getSetupIssue()).toBeNull();
    expect(wv.last("setupIssue")).toEqual({ type: "setupIssue", issue: null });
  });

  it("schickt den Einrichtungs-Zustand im Snapshot und leitet Aktionen weiter", async () => {
    const h = makeHarness();
    const setupAction = vi.fn();
    h.actions.setupAction = setupAction;
    const c = makeController(h);
    c.controller.setSetupIssue({ kind: "cli-missing", env: "WSL" });
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    wv.send({ type: "ready" });
    await settle();
    expect(wv.last("setupIssue")).toEqual({
      type: "setupIssue",
      issue: { kind: "cli-missing", env: "WSL" }
    });
    wv.send({ type: "setupAction", action: "install" });
    await settle();
    expect(setupAction).toHaveBeenCalledWith("install");
  });
});

describe("ChatController: Verbindung", () => {
  it("Ping ok -> verbunden, Stream offen, Modelle und Sessions geladen", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    expect(c.controller.getStatus()).toBe("connected");
    expect(h.subscribeCalls.length).toBe(1);
    expect(wv.last("connection")).toEqual({ type: "connection", status: "connected" });
    const sl = wv.last("sessionList");
    expect(sl).toMatchObject({ type: "sessionList", activeID: null });
    expect(sl).toBeDefined();
    if (sl && sl.type === "sessionList") {
      expect(sl.sessions.map((s) => s.id)).toEqual(["ses_a"]);
    }
    expect(wv.last("modelChanged")).toMatchObject({
      type: "modelChanged",
      model: null,
      models: [{ ref: { id: "gpt", providerID: "openai" }, label: "GPT", providerName: "openai" }]
    });
    expect(wv.last("chatState")).toMatchObject({
      type: "chatState",
      sessionID: "",
      messages: [],
      busy: false
    });
    expect(c.statuses.some((s) => s.status === "connected")).toBe(true);
  });

  it("falsches Passwort -> auth-error, Stream wird nicht geöffnet", async () => {
    const h = makeHarness();
    h.list.mockResolvedValue(
      fail(401, { _tag: "UnauthorizedError", message: "Authentication required" })
    );
    const c = makeController(h);
    await c.controller.reconnect();
    await settle();
    expect(c.controller.getStatus()).toBe("auth-error");
    expect(h.subscribeCalls.length).toBe(0);
    expect(c.statuses.some((s) => s.status === "auth-error")).toBe(true);
  });

  it("Server unerreichbar -> unreachable", async () => {
    const h = makeHarness();
    h.list.mockRejectedValue(new Error("fetch failed"));
    const c = makeController(h);
    await c.controller.reconnect();
    await settle();
    expect(c.controller.getStatus()).toBe("unreachable");
    expect(h.subscribeCalls.length).toBe(0);
  });
});

describe("ChatController: Senden / Stoppen / Wiederholen", () => {
  it("send legt Session an (mit Workspace) und übermittelt den Prompt", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await c.controller.send("Hallo Welt", []);
    expect(h.create).toHaveBeenCalledTimes(1);
    const createArg = argOf(h.create) as { location?: { directory?: string } };
    expect(createArg.location?.directory).toBe("/w/proj");
    expect(h.prompt).toHaveBeenCalledTimes(1);
    expect(promptUrlOf(h.prompt)).toBe("http://127.0.0.1:4096/api/session/ses_new/prompt");
    expect(promptBodyOf(h.prompt)).toEqual({ text: "Hallo Welt" });
    expect(h.memento.map.get("opencodeChat.activeSession")).toBe("ses_new");
    expect(wv.last("sessionList")).toMatchObject({ type: "sessionList", activeID: "ses_new" });
    expect(wv.last("attachments")).toMatchObject({
      type: "attachments",
      sessionID: "ses_new",
      attachments: []
    });
  });

  it("verbraucht Composer-Chips nach erfolgreichem Senden", async () => {
    // Regression: klebte der Chip nach dem Senden, versendete ein leeres
    // Enter dieselben Anhänge erneut.
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    const chip: AttachmentRef = {
      id: "img:0",
      kind: "image",
      label: "bild.png",
      dataUrl: "data:image/png;base64,QUJD"
    };
    await c.controller.send("Blick", [chip]);
    expect(h.prompt).toHaveBeenCalledTimes(1);
    expect(wv.last("attachments")).toMatchObject({
      type: "attachments",
      sessionID: "ses_new",
      attachments: []
    });
  });

  it("Workspace-Kontext wird als Praeambul vor die Eingabe gesetzt", async () => {
    const h = makeHarness({ includeWorkspace: true });
    const c = makeController(h);
    await sendInConnected(c, "Hallo");
    const text = promptBodyOf(h.prompt).text as string;
    expect(text).toContain("proj (/w/proj)");
    expect(text).toContain("Hallo");
  });

  it("send ohne Verbindung blockt und meldet sich", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await c.controller.send("Hallo", []);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.prompt).not.toHaveBeenCalled();
    expect(c.notified.length).toBe(1);
    expect(c.notified[0]?.kind).toBe("error");
  });

  it("send bei auth-error blockt und meldet sich", async () => {
    const h = makeHarness();
    h.list.mockResolvedValue(
      fail(401, { _tag: "UnauthorizedError", message: "Authentication required" })
    );
    const c = makeController(h);
    await c.controller.reconnect();
    await settle();
    await c.controller.send("Hallo", []);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.prompt).not.toHaveBeenCalled();
    expect(c.notified[0]?.kind).toBe("error");
  });

  it("stop unterbricht die aktive Session", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c);
    await c.controller.stop();
    expect(h.interrupt).toHaveBeenCalledTimes(1);
    const arg = argOf(h.interrupt) as { sessionID: string };
    expect(arg.sessionID).toBe("ses_new");
  });

  it("compact kompaktiert die Session und laedt die Historie neu", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    const messagesBefore = h.messages.mock.calls.length;
    await c.controller.compact();
    expect(h.compact).toHaveBeenCalledTimes(1);
    // Direkter POST mit leerem JSON-Body (der Server lehnt einen
    // POST ohne Body ab) an die korrekte Session.
    expect(promptUrlOf(h.compact)).toBe("http://127.0.0.1:4096/api/session/ses_new/compact");
    const compactCall = h.compact.mock.calls[0] as [string, RequestInit | undefined];
    expect(JSON.parse(String(compactCall[1]?.body))).toEqual({});
    // Historie wird nach dem Aufruf neu geladen und frischer chatState verschickt.
    expect(h.messages.mock.calls.length).toBeGreaterThan(messagesBefore);
    expect(c.notified.some((n) => n.kind === "info")).toBe(true);
    const st = wv.last("chatState");
    expect(st).toMatchObject({ type: "chatState", sessionID: "ses_new" });
    if (st && st.type === "chatState") {
      expect(st.usage).toBeDefined();
    }
  });

  it("Zustellart: queue/steer gehen als delivery mit, interrupt stoppt erst", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c);
    h.queue.push(ev("session.status", { sessionID: "ses_new", status: { type: "busy" } }));
    await settle();
    await c.controller.send("später bitte", [], undefined, "queue");
    expect(promptBodyOf(h.prompt, 1)).toEqual({ text: "später bitte", delivery: "queue" });
    await c.controller.send("sofort", [], undefined, "steer");
    expect(promptBodyOf(h.prompt, 2)).toEqual({ text: "sofort", delivery: "steer" });
    h.interrupt.mockClear();
    await c.controller.send("neu anfangen", [], undefined, "interrupt");
    expect(h.interrupt).toHaveBeenCalledWith({ sessionID: "ses_new" }, expect.anything());
    expect(promptBodyOf(h.prompt, 3)).toEqual({ text: "neu anfangen" });
  });

  it("compact bei busy Session wird abgelehnt (kein Serveraufruf)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c);
    h.queue.push(ev("session.status", { sessionID: "ses_new", status: { type: "busy" } }));
    await settle();
    await c.controller.compact();
    expect(h.compact).not.toHaveBeenCalled();
    expect(c.notified.some((n) => n.kind === "error")).toBe(true);
  });

  it("compact-Fehler wird als Fehler benachrichtigt", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c);
    h.compact.mockImplementation(
      async () =>
        new Response(JSON.stringify({ _tag: "ConflictError", message: "Session aktiv" }), {
          status: 409,
          headers: { "Content-Type": "application/json" }
        })
    );
    await c.controller.compact();
    expect(c.notified.some((n) => n.kind === "error")).toBe(true);
  });

  it("retry sendet den letzten User-Prompt erneut", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c);
    h.queue.push({
      id: "evt_2",
      type: "session.inbox.enqueued",
      created: 5,
      data: {
        inboxID: "msg_u1",
        sessionID: "ses_new",
        item: { type: "user", payload: { text: "Hallo Welt" }, delivery: "steer" }
      }
    } as unknown as V2Event);
    await settle();
    await c.controller.retry();
    expect(h.prompt).toHaveBeenCalledTimes(2);
    expect(promptUrlOf(h.prompt, 1)).toBe("http://127.0.0.1:4096/api/session/ses_new/prompt");
    expect(promptBodyOf(h.prompt, 1).text).toBe("Hallo Welt");
  });

  it("retry ohne Nutzernachricht meldet Fehler", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    await c.controller.retry();
    expect(h.prompt).not.toHaveBeenCalled();
    expect(c.notified.length).toBe(1);
    expect(c.notified[0]?.kind).toBe("error");
  });
});

describe("ChatController: Live-Events", () => {
  it("leitet Text-Deltas der aktiven Session an den Webview weiter", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push({
      id: "evt_2",
      type: "session.inbox.enqueued",
      created: 5,
      data: {
        inboxID: "msg_u1",
        sessionID: "ses_new",
        item: { type: "user", payload: { text: "Hallo Welt" }, delivery: "steer" }
      }
    } as unknown as V2Event);
    h.queue.push(ev("session.execution.started", { sessionID: "ses_new" }));
    h.queue.push(
      ev("session.step.started", {
        sessionID: "ses_new",
        assistantMessageID: "msg_a1",
        agent: "build",
        started: 10
      })
    );
    h.queue.push(
      ev("session.text.started", {
        sessionID: "ses_new",
        assistantMessageID: "msg_a1",
        ordinal: 0
      })
    );
    h.queue.push(
      ev("session.text.delta", {
        sessionID: "ses_new",
        assistantMessageID: "msg_a1",
        ordinal: 0,
        delta: "He"
      })
    );
    h.queue.push(
      ev("session.text.delta", {
        sessionID: "ses_new",
        assistantMessageID: "msg_a1",
        ordinal: 0,
        delta: "llo"
      })
    );
    await settle();
    expect(wv.last("textDelta")).toMatchObject({
      type: "textDelta",
      sessionID: "ses_new",
      messageID: "msg_a1",
      partID: "text-0",
      delta: "llo"
    });
    const added = wv.received.filter((m) => m.type === "messageAdded");
    expect(added.length).toBe(2);
    const roles = added.map((m) => (m.type === "messageAdded" ? m.message.role : undefined));
    expect(roles).toEqual(["user", "assistant"]);
  });

  it("Busy-Statuswechsel emittiert busyChanged", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(ev("session.status", { sessionID: "ses_new", status: { type: "busy" } }));
    await settle();
    expect(wv.last("busyChanged")).toMatchObject({
      type: "busyChanged",
      sessionID: "ses_new",
      busy: true,
      status: "busy"
    });
  });
});

describe("ChatController: Permissions und Fragen", () => {
  it("Permission-Karte erscheint und verschwindet nach Antwort", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("permission.v2.asked", {
        id: "perm1",
        sessionID: "ses_new",
        action: "bash",
        resources: ["npm install"]
      })
    );
    await settle();
    expect(wv.last("permissionRequested")).toMatchObject({
      type: "permissionRequested",
      sessionID: "ses_new",
      permission: { id: "perm1", action: "bash", resources: ["npm install"] }
    });
    await c.controller.approvePermission("ses_new", "perm1", "once");
    expect(h.permissionReply).toHaveBeenCalledTimes(1);
    const arg = argOf(h.permissionReply) as {
      sessionID: string;
      requestID: string;
      reply: string;
    };
    expect(arg).toEqual({ sessionID: "ses_new", requestID: "perm1", reply: "once" });
    expect(wv.last("permissionResolved")).toMatchObject({
      type: "permissionResolved",
      requestID: "perm1",
      reply: "once"
    });
    await c.controller.openSession("ses_new");
    await settle();
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.permissions).toEqual([]);
    }
  });

  it("Frage wird ueber die Server-API beantwortet", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("question.v2.asked", {
        id: "q1",
        sessionID: "ses_new",
        questions: [
          {
            header: "Farbe",
            question: "Welche Farbe?",
            options: [{ label: "Rot", description: "" }],
            multiple: false,
            custom: false
          }
        ]
      })
    );
    await settle();
    expect(wv.last("questionRequested")).toMatchObject({
      type: "questionRequested",
      sessionID: "ses_new",
      question: { id: "q1", questions: [{ header: "Farbe", question: "Welche Farbe?" }] }
    });
    await c.controller.answerQuestion("ses_new", "q1", [["Rot"]]);
    expect(h.questionReply).toHaveBeenCalledTimes(1);
    const arg = argOf(h.questionReply) as {
      sessionID: string;
      requestID: string;
      questionV2Reply: { answers: string[][] };
    };
    expect(arg.questionV2Reply.answers).toEqual([["Rot"]]);
    expect(wv.last("questionResolved")).toMatchObject({
      type: "questionResolved",
      requestID: "q1"
    });
  });

  it("beantwortet Frage-Forms (Server 2.3.2) ueber den Form-Endpunkt", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("form.created", {
        form: {
          id: "frm_1",
          sessionID: "ses_new",
          title: "Questions",
          metadata: { kind: "question", tool: { messageID: "m1", id: "t1" } },
          fields: [
            {
              key: "q0",
              title: "Farbe",
              description: "Welche Farbe?",
              type: "string",
              options: [{ value: "Rot", label: "Rot", description: "" }],
              custom: true
            },
            {
              key: "q1",
              title: "Groesse",
              description: "Mehrere moeglich.",
              type: "multiselect",
              options: [
                { value: "A", label: "A", description: "" },
                { value: "B", label: "B", description: "" }
              ]
            }
          ]
        }
      })
    );
    await settle();
    expect(wv.last("questionRequested")).toMatchObject({
      type: "questionRequested",
      sessionID: "ses_new",
      question: { id: "frm_1", questions: [{ key: "q0" }, { key: "q1" }] }
    });
    await c.controller.answerQuestion("ses_new", "frm_1", [["Rot"], ["A", "B"]]);
    expect(h.questionReply).not.toHaveBeenCalled();
    expect(h.formFetch).toHaveBeenCalledTimes(1);
    const [url, init] = h.formFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:4096/api/session/ses_new/form/frm_1/reply");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ answer: { q0: "Rot", q1: ["A", "B"] } });
    expect(wv.last("questionResolved")).toMatchObject({
      type: "questionResolved",
      requestID: "frm_1"
    });
  });

  it("openSession stellt ausstehende Requests aus dem Server wieder her", async () => {
    // Regression: nach einem Reconnect wurden question.v2.asked-Events nicht
    // erneut gesendet; die Session blieb "busy", ohne dass eine Karte kam.
    const h = makeHarness();
    h.questionList.mockResolvedValue(
      ok({
        data: [
          {
            id: "q1",
            sessionID: "ses_new",
            questions: [
              {
                header: "Farbe",
                question: "Welche?",
                options: [{ label: "Rot", description: "" }],
                custom: true
              }
            ]
          }
        ]
      })
    );
    h.permissionList.mockResolvedValue(
      ok({ data: [{ id: "p1", sessionID: "ses_new", action: "bash", resources: ["npm i"] }] })
    );
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await c.controller.openSession("ses_new");
    await settle();
    expect(h.questionList).toHaveBeenCalledWith({ sessionID: "ses_new" }, expect.anything());
    expect(h.permissionList).toHaveBeenCalledWith({ sessionID: "ses_new" }, expect.anything());
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.sessionID).toBe("ses_new");
      expect(cs.questions).toEqual([
        {
          id: "q1",
          sessionID: "ses_new",
          questions: [
            {
              header: "Farbe",
              question: "Welche?",
              options: [{ label: "Rot", description: "" }],
              multiple: false,
              custom: true
            }
          ]
        }
      ]);
      expect(cs.permissions).toEqual([
        { id: "p1", sessionID: "ses_new", action: "bash", resources: ["npm i"] }
      ]);
    }
  });

  it("behaelt bei Fetch-Fehler die lokalen Karten", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("question.v2.asked", {
        id: "q1",
        sessionID: "ses_new",
        questions: [
          { header: "Farbe", question: "Welche?", options: [{ label: "Rot", description: "" }] }
        ]
      })
    );
    await settle();
    h.questionList.mockRejectedValue(new Error("fetch failed"));
    h.permissionList.mockRejectedValue(new Error("fetch failed"));
    await c.controller.openSession("ses_new");
    await settle();
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.questions.map((q) => q.id)).toContain("q1");
    }
  });

  it("holt bei busy ohne Karten ausstehende Requests per Stuck-Check nach", async () => {
    const h = makeHarness();
    h.questionList.mockResolvedValue(
      ok({
        data: [
          {
            id: "q1",
            sessionID: "ses_new",
            questions: [{ header: "Farbe", question: "Welche?", options: [], custom: true }]
          }
        ]
      })
    );
    const c = makeController(h, { stuckCheckDelayMs: 50 });
    const wv = await sendInConnected(c);
    h.queue.push(ev("session.status", { sessionID: "ses_new", status: { type: "busy" } }));
    await settle();
    expect(h.questionList).not.toHaveBeenCalled();
    await tick(150);
    expect(h.questionList).toHaveBeenCalledTimes(1);
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.questions).toEqual([
        {
          id: "q1",
          sessionID: "ses_new",
          questions: [
            { header: "Farbe", question: "Welche?", options: [], multiple: false, custom: true }
          ]
        }
      ]);
    }
  });
});

describe("ChatController: Webview-Handshake und -Nachrichten", () => {
  it("sendet beim Registrieren und auf ready den vollen Snapshot", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    expect(wv.count("connection")).toBe(1);
    expect(wv.count("sessionList")).toBe(1);
    expect(wv.count("modelChanged")).toBe(1);
    expect(wv.count("chatState")).toBe(1);
    wv.received.length = 0;
    wv.send({ type: "ready" });
    await settle();
    expect(wv.count("connection")).toBe(1);
    expect(wv.count("sessionList")).toBe(1);
    expect(wv.count("modelChanged")).toBe(1);
    expect(wv.count("chatState")).toBe(1);
  });

  it("liefert focusInput genau einmal an den naechsten Webview", () => {
    const h = makeHarness();
    const c = makeController(h);
    c.controller.requestFocusInput();
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    expect(wv.received.some((m) => m.type === "focusInput")).toBe(true);
    const wv2 = makeWebview();
    c.controller.registerWebview(wv2.wv);
    expect(wv2.received.some((m) => m.type === "focusInput")).toBe(false);
  });

  it("newSession raeumt die aktive Session", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "newSession" });
    await settle();
    expect(h.memento.map.get("opencodeChat.activeSession")).toBeNull();
    expect(wv.last("chatState")).toMatchObject({ type: "chatState", sessionID: "" });
  });

  it("renameSession: der Server-Titel erscheint in der Session-Liste", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    // Der Server liefert nach dem PATCH den neuen Titel.
    h.list.mockResolvedValue(ok({ data: [sessionInfo({ id: "ses_a", title: "Mein Titel" })] }));
    wv.send({ type: "renameSession", sessionID: "ses_a", title: "Mein Titel" });
    await settle();
    const sl = wv.last("sessionList");
    expect(sl && sl.type === "sessionList" ? sl.sessions.map((s) => s.title) : []).toContain(
      "Mein Titel"
    );
    expect(h.titles.titleOf("ses_a")).toBeUndefined();
  });

  it("searchSessions gibt den Suchbegriff an den Server weiter", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    await c.controller.searchSessions("foo");
    await settle();
    expect(h.list).toHaveBeenCalledWith(
      expect.objectContaining({ search: "foo" }),
      expect.anything()
    );
  });

  it("Chat-Liste ist standardmäßig auf den Projektordner beschränkt", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await settle();
    expect(h.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ directory: "/w/proj" }),
      expect.anything()
    );
    expect(wv.last("sessionList")).toMatchObject({ scope: "project", projectAvailable: true });
  });

  it("setSessionScope 'all' lädt ohne Filter und wird gespeichert", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "setSessionScope", scope: "all" });
    await settle();
    const last = h.list.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(last.directory).toBeUndefined();
    expect(wv.last("sessionList")).toMatchObject({ scope: "all" });
    expect(h.memento.map.get("opencodeChat.sessionScope")).toBe("all");
    // Neuer Controller übernimmt den gespeicherten Umfang.
    const c2 = makeController(h);
    await connect(c2);
    await settle();
    expect((h.list.mock.calls.at(-1)?.[0] as Record<string, unknown>).directory).toBeUndefined();
    // Zurück auf Projekt: Schlüssel wird entfernt.
    await c2.controller.setSessionScope("project");
    expect(h.memento.map.has("opencodeChat.sessionScope")).toBe(false);
    expect(h.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ directory: "/w/proj" }),
      expect.anything()
    );
  });

  it("ohne Workspace-Ordner: alle Chats, kein Umschalter", async () => {
    const h = makeHarness();
    h.workspace = null;
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await settle();
    expect((h.list.mock.calls.at(-1)?.[0] as Record<string, unknown>).directory).toBeUndefined();
    expect(wv.last("sessionList")).toMatchObject({ scope: "all", projectAvailable: false });
  });

  it("stop-Nachricht aus dem Webview unterbricht", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "stop" });
    await settle();
    expect(h.interrupt).toHaveBeenCalledTimes(1);
  });

  it("compactSession-Nachricht aus dem Webview kompaktiert", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "compactSession" });
    await settle();
    expect(h.compact).toHaveBeenCalledTimes(1);
    expect(promptUrlOf(h.compact)).toBe("http://127.0.0.1:4096/api/session/ses_new/compact");
    const compactCall = h.compact.mock.calls[0] as [string, RequestInit | undefined];
    expect(JSON.parse(String(compactCall[1]?.body))).toEqual({});
  });

  it("compactionEnded laedt die Historie neu (asynchrone Server-Zusammenfassung)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    const callsBefore = h.messages.mock.calls.length;
    h.queue.push(ev("session.next.compaction.ended", { sessionID: "ses_new", timestamp: 500 }));
    await settle(8);
    // Der Server hat die Historie umgeschrieben – die Extension lädt sie
    // neu und verschickt einen frischen chatState.
    expect(h.messages.mock.calls.length).toBeGreaterThan(callsBefore);
    const st = wv.last("chatState");
    expect(st).toMatchObject({ type: "chatState", sessionID: "ses_new" });
  });

  it("ignoriert unbekannte und fehlformatierte Nachrichten", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    wv.send({ type: "bogus" });
    wv.send({ type: "send", text: 42 });
    wv.send("not an object");
    await settle();
    expect(c.notified).toEqual([]);
  });
});

describe("ChatController: Modelle", () => {
  it("selectModel speichert die Auswahl und broadcastet sie", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await c.controller.selectModel({ id: "gpt", providerID: "openai" });
    expect(h.memento.map.get("opencodeChat.selectedModel")).toEqual({
      id: "gpt",
      providerID: "openai"
    });
    expect(wv.last("modelChanged")).toMatchObject({
      type: "modelChanged",
      model: { id: "gpt", providerID: "openai" }
    });
  });

  it("selectModel wechselt das Modell der aktiven Session", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c);
    await c.controller.selectModel(null);
    expect(h.switchModel).toHaveBeenCalledTimes(1);
    const arg = argOf(h.switchModel) as Record<string, unknown>;
    expect(arg.sessionID).toBe("ses_new");
    expect(arg.model).toBeUndefined();
  });
});

describe("ChatController: Permission-Modi", () => {
  it("chatState enthaelt den Permission-Modus (Standard: ask)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    const cs = wv.last("chatState");
    expect(cs).toBeDefined();
    if (cs && cs.type === "chatState") {
      expect(cs.permissionMode).toBe("ask");
    }
  });

  it("setPermissionMode aus dem Webview speichert den Modus (chatState-Bestaetigung)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.permissionMode).toBe("auto");
    }
  });

  it("bypass fragt vorher nach; Ablehnen laesst den Modus unveraendert", async () => {
    const h = makeHarness();
    const confirm = vi.fn(async () => false);
    h.actions.confirmBypassMode = confirm;
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "bypass" });
    await settle();
    expect(confirm).toHaveBeenCalledTimes(1);
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.permissionMode).toBe("ask");
    }
  });

  it("bypass nach Bestaetigung aktiv; erneute Wahl fragt nicht noch einmal", async () => {
    const h = makeHarness();
    const confirm = vi.fn(async () => true);
    h.actions.confirmBypassMode = confirm;
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "bypass" });
    await settle();
    const cs = wv.last("chatState");
    expect(cs && cs.type === "chatState" ? cs.permissionMode : undefined).toBe("bypass");
    wv.send({ type: "setPermissionMode", mode: "bypass" });
    await settle();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("auto fragt nicht nach", async () => {
    const h = makeHarness();
    const confirm = vi.fn(async () => false);
    h.actions.confirmBypassMode = confirm;
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("Modus auto genehmigt Datei-Permissionen automatisch (reply once)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    h.queue.push(
      ev("permission.v2.asked", {
        id: "perm1",
        sessionID: "ses_new",
        action: "edit",
        resources: ["/w/proj/a.ts"]
      })
    );
    await settle();
    expect(h.permissionReply).toHaveBeenCalledTimes(1);
    expect(argOf(h.permissionReply)).toEqual({
      sessionID: "ses_new",
      requestID: "perm1",
      reply: "once"
    });
    // Die Karte erscheint als autoApproved …
    const req = wv.last("permissionRequested");
    if (req && req.type === "permissionRequested") {
      expect(req.permission.autoApproved).toBe(true);
    }
    // … und wird sofort lokal aufgelöst (Server-Echo unabhängeig davon).
    expect(wv.last("permissionResolved")).toMatchObject({
      type: "permissionResolved",
      sessionID: "ses_new",
      requestID: "perm1",
      reply: "once"
    });
  });

  it("Modus bypass genehmigt auch nicht-Datei-Permissionen", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "bypass" });
    await settle();
    h.queue.push(
      ev("permission.v2.asked", {
        id: "perm2",
        sessionID: "ses_new",
        action: "bash",
        resources: ["npm install"]
      })
    );
    await settle();
    expect(h.permissionReply).toHaveBeenCalledTimes(1);
    expect(argOf(h.permissionReply)).toEqual({
      sessionID: "ses_new",
      requestID: "perm2",
      reply: "once"
    });
    const req = wv.last("permissionRequested");
    if (req && req.type === "permissionRequested") {
      expect(req.permission.autoApproved).toBe(true);
    }
  });

  it("Modus auto laesst andere Actions (z. B. bash) beim Nutzer", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    h.queue.push(
      ev("permission.v2.asked", {
        id: "perm3",
        sessionID: "ses_new",
        action: "bash",
        resources: ["rm -rf /tmp/x"]
      })
    );
    await settle();
    expect(h.permissionReply).not.toHaveBeenCalled();
    const req = wv.last("permissionRequested");
    if (req && req.type === "permissionRequested") {
      expect(req.permission.autoApproved).toBeUndefined();
    }
  });

  it("Modus ask (Standard) genehmigt nichts automatisch", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("permission.v2.asked", {
        id: "perm4",
        sessionID: "ses_new",
        action: "edit",
        resources: ["/w/proj/b.ts"]
      })
    );
    await settle();
    expect(h.permissionReply).not.toHaveBeenCalled();
    const req = wv.last("permissionRequested");
    if (req && req.type === "permissionRequested") {
      expect(req.permission.autoApproved).toBeUndefined();
    }
  });

  it("Moduswechsel genehmigt bereits offene Karten automatisch", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    // Zuerst in ask: die Karte bleibt offen, es geht kein Reply raus.
    h.queue.push(
      ev("permission.v2.asked", {
        id: "perm5",
        sessionID: "ses_new",
        action: "edit",
        resources: ["/w/proj/c.ts"]
      })
    );
    await settle();
    expect(h.permissionReply).not.toHaveBeenCalled();
    // Auf bypass wechseln → die offene Karte wird sofort freigegeben.
    wv.send({ type: "setPermissionMode", mode: "bypass" });
    await settle();
    expect(h.permissionReply).toHaveBeenCalledTimes(1);
    expect(argOf(h.permissionReply)).toEqual({
      sessionID: "ses_new",
      requestID: "perm5",
      reply: "once"
    });
    expect(wv.last("permissionResolved")).toMatchObject({
      type: "permissionResolved",
      sessionID: "ses_new",
      requestID: "perm5",
      reply: "once"
    });
    await c.controller.openSession("ses_new");
    await settle();
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.permissions).toEqual([]);
    }
  });

  it("Fehlgeschlagene Auto-Freigabe macht die Karte wieder bedienbar", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    h.permissionReply.mockRejectedValueOnce(
      fail(404, { _tag: "NotFoundError", message: "abgelaufen" })
    );
    h.queue.push(
      ev("permission.v2.asked", {
        id: "perm6",
        sessionID: "ses_new",
        action: "write",
        resources: ["/w/proj/d.ts"]
      })
    );
    await settle();
    // Die Karte bleibt stehen, aber ohne autoApproved-Markierung.
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.permissions.length).toBe(1);
      expect(cs.permissions[0]!.id).toBe("perm6");
      expect(cs.permissions[0]!.autoApproved).toBeUndefined();
    }
    expect(c.log.some((l) => l.includes("Auto-Freigabe fehlgeschlagen"))).toBe(true);
  });

  it("agentSwitched-Event pflegt die Session-Liste (fremde Session: kein Chat-Broadcast)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    // Die Session gehört NICHT zum Webview (das sitzt auf ses_new):
    // für fremde Sessions ändert sich nur die Liste, der chatState-Broadcast
    // (Modus-Pill) geht nur an die Webviews der betroffenen Session.
    h.queue.push(ev("session.next.agent.switched", { sessionID: "ses_a", agent: "plan" }));
    await settle();
    const sl = wv.last("sessionList");
    expect(sl).toBeDefined();
    if (sl && sl.type === "sessionList") {
      const sesA = sl.sessions.find((s) => s.id === "ses_a");
      expect(sesA?.agent).toBe("plan");
    }
  });

  it("agent.updated wird ignoriert (kein Agenten-Menü mehr)", async () => {
    const h = makeHarness();
    const c = makeController(h, { catalogRefreshDelayMs: 20 });
    c.controller.registerWebview(makeWebview().wv);
    await connect(c);
    // Das Connect laedt nur noch Modelle und Befehle – keine Agenten.
    expect(h.modelList).toHaveBeenCalledTimes(1);
    expect(h.commandList).toHaveBeenCalledTimes(1);
    expect(h.agentList).not.toHaveBeenCalled();
    h.queue.push(ev("agent.updated", {}));
    await tick(80);
    // Kein Re-Fetch, kein Broadcast.
    expect(h.agentList).not.toHaveBeenCalled();
  });
});

describe("ChatController: Plan-Modus", () => {
  /** Harness, in dessen Session-Liste ses_new mit Agent "build" steht. */
  function harnessWithNewSession(): Harness {
    const h = makeHarness();
    h.list.mockResolvedValue(
      ok({
        data: [sessionInfo(), sessionInfo({ id: "ses_new", title: "Neu", agent: "build" })],
        cursor: undefined
      })
    );
    return h;
  }

  it("enterPlan stellt die Session auf den Plan-Agenten um", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "enterPlan" });
    await settle();
    expect(h.switchAgent).toHaveBeenCalledTimes(1);
    expect(argOf(h.switchAgent)).toEqual({ sessionID: "ses_new", agent: "plan" });
  });

  it("enterPlan ist ein No-op, waehrend der Plan-Agent aktiv ist", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("session.next.agent.switched", { sessionID: "ses_new", agent: "plan" }, "evt_plan1")
    );
    await settle();
    wv.send({ type: "enterPlan" });
    await settle();
    expect(h.switchAgent).not.toHaveBeenCalled();
  });

  it("Agent-Wechsel erreicht das Webview im chatState (agent: plan)", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("session.next.agent.switched", { sessionID: "ses_new", agent: "plan" }, "evt_plan2")
    );
    await settle();
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.agent).toBe("plan");
    }
  });

  it("Moduswahl verlaesst den Plan-Agenten (Rueckkehr zum gemerkten Agenten)", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "enterPlan" });
    await settle();
    expect(argOf(h.switchAgent, 0)).toEqual({ sessionID: "ses_new", agent: "plan" });
    h.queue.push(
      ev("session.next.agent.switched", { sessionID: "ses_new", agent: "plan" }, "evt_plan3")
    );
    await settle();
    // Zurueck auf einen Arbeitsmodus: der gemerkte Agent ("build") kommt zurueck.
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    expect(h.switchAgent).toHaveBeenCalledTimes(2);
    expect(argOf(h.switchAgent, 1)).toEqual({ sessionID: "ses_new", agent: "build" });
  });

  it("Ohne gemerkten Agenten geht der Plan-Exit zu build", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    // Plan per TUI betreten (kein enterPlan aus dem Webview, kein Merk-Eintrag).
    h.queue.push(
      ev("session.next.agent.switched", { sessionID: "ses_new", agent: "plan" }, "evt_plan4")
    );
    await settle();
    wv.send({ type: "setPermissionMode", mode: "bypass" });
    await settle();
    expect(h.switchAgent).toHaveBeenCalledTimes(1);
    expect(argOf(h.switchAgent)).toEqual({ sessionID: "ses_new", agent: "build" });
  });

  it("enterPlan aktualisiert das Webview sofort (Optimistic, ohne Server-Echo)", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "enterPlan" });
    await settle(1);
    // Das Server-Echo (message-scoped) kommt erst mit der naechsten
    // Nachricht – das chatState muss den Wechsel trotzdem sofort zeigen.
    const cs = wv.last("chatState");
    expect(cs?.type).toBe("chatState");
    if (cs && cs.type === "chatState") expect(cs.agent).toBe("plan");
  });

  it("enterPlan rollt bei Server-Fehler zurueck und meldet den Fehler", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.switchAgent.mockRejectedValueOnce(new Error("plan-agent fehlt"));
    wv.send({ type: "enterPlan" });
    await settle();
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") expect(cs.agent).toBe("build");
    expect(c.notified.some((n) => n.kind === "error")).toBe(true);
  });

  it("Moduswahl wechselt die Pill sofort vom Plan-Agenten zurueck (ohne Server-Echo)", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "enterPlan" });
    await settle(1);
    let cs = wv.last("chatState");
    if (cs && cs.type === "chatState") expect(cs.agent).toBe("plan");
    wv.send({ type: "setPermissionMode", mode: "ask" });
    await settle(1);
    cs = wv.last("chatState");
    if (cs && cs.type === "chatState") expect(cs.agent).toBe("build");
    expect(argOf(h.switchAgent, 1)).toEqual({ sessionID: "ses_new", agent: "build" });
  });

  it("enterPlan im leeren Chat merkt den Plan und erzeugt die Session auf plan", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    wv.send({ type: "enterPlan" });
    await settle(1);
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.sessionID).toBe("");
      expect(cs.agent).toBe("plan");
    }
    await c.controller.send("Hallo", [], wv.wv);
    await settle();
    expect(argOf(h.create, 0)).toMatchObject({ agent: "plan" });
  });

  it("Arbeitsmodus im leeren Chat hebt den gemerkten Plan auf", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    wv.send({ type: "enterPlan" });
    await settle(1);
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle(1);
    let cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.sessionID).toBe("");
      expect(cs.agent).toBeUndefined();
      expect(cs.permissionMode).toBe("auto");
    }
    await c.controller.send("Hallo", [], wv.wv);
    await settle();
    const body = argOf(h.create, 0) as Record<string, unknown>;
    expect(body.agent).toBeUndefined();
    // Der gewaehlte Modus gilt fuer die neue Session.
    cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.sessionID).toBe("ses_new");
      expect(cs.permissionMode).toBe("auto");
    }
  });

  it("im leeren Chat gewaehlter Modus gilt fuer die naechste Session", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    wv.send({ type: "setPermissionMode", mode: "bypass" });
    await settle(1);
    let cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.sessionID).toBe("");
      expect(cs.permissionMode).toBe("bypass");
    }
    await c.controller.send("Hallo", [], wv.wv);
    await settle();
    cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.sessionID).toBe("ses_new");
      expect(cs.permissionMode).toBe("bypass");
    }
  });

  it("Wechsel auf eine bestehende Session hebt den gemerkten Plan auf", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    wv.send({ type: "enterPlan" });
    await settle(1);
    wv.send({ type: "switchSession", sessionID: "ses_a" });
    await settle();
    // Zurueck im leeren Chat: der Plan ist NICHT mehr gemerkt.
    wv.send({ type: "newSession" });
    await settle(1);
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.sessionID).toBe("");
      expect(cs.agent).toBeUndefined();
    }
  });
});

describe("ChatController: Slash-Befehle", () => {
  it("laedt die Befehle nach der Verbindung und teilt sie mit", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    expect(h.commandList).toHaveBeenCalledTimes(1);
    expect(argOf(h.commandList)).toEqual({ location: { directory: "/w/proj" } });
    expect(wv.last("commands")).toEqual({
      type: "commands",
      commands: [{ name: "init", description: "Initialisiert das Projekt." }, { name: "review" }]
    });
  });

  it("runCommand postet { name, text } auf den Command-Endpunkt und verbraucht die Chips", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    // Chip an die aktive Session haengen (Webview ist an ses_new gebunden).
    wv.send({
      type: "attachImages",
      images: [{ name: "p.png", mime: "image/png", dataUrl: "data:image/png;base64,AA==" }]
    });
    await settle();
    let att = wv.last("attachments");
    expect(att).toMatchObject({ type: "attachments", sessionID: "ses_new" });
    if (att && att.type === "attachments") {
      expect(att.attachments).toHaveLength(1);
    }

    await c.controller.runCommand("review", "fokus auf tests", wv.wv);
    expect(h.prompt).toHaveBeenCalledTimes(2);
    expect(promptUrlOf(h.prompt, 1)).toBe("http://127.0.0.1:4096/api/session/ses_new/command");
    expect(promptBodyOf(h.prompt, 1)).toEqual({ name: "review", text: "fokus auf tests" });
    att = wv.last("attachments");
    expect(att).toMatchObject({
      type: "attachments",
      sessionID: "ses_new",
      attachments: []
    });
  });

  it("runCommand ohne aktive Session legt eine mit Location an", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await c.controller.runCommand("init", undefined, wv.wv);
    expect(h.create).toHaveBeenCalledTimes(1);
    const createArg = argOf(h.create) as { location?: { directory?: string } };
    expect(createArg.location?.directory).toBe("/w/proj");
    expect(h.prompt).toHaveBeenCalledTimes(1);
    expect(promptUrlOf(h.prompt)).toBe("http://127.0.0.1:4096/api/session/ses_new/command");
    expect(promptBodyOf(h.prompt)).toEqual({ name: "init", text: "" });
    expect(wv.last("sessionList")).toMatchObject({ type: "sessionList", activeID: "ses_new" });
  });

  it("runCommand-Nachricht aus dem Webview wird dekodiert und ausgefuehrt", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "runCommand", name: "review", text: "fokus auf tests" });
    await settle();
    expect(h.prompt).toHaveBeenCalledTimes(2);
    expect(promptUrlOf(h.prompt, 1)).toBe("http://127.0.0.1:4096/api/session/ses_new/command");
    expect(promptBodyOf(h.prompt, 1)).toEqual({ name: "review", text: "fokus auf tests" });
  });

  it("runCommand ohne Verbindung blockt und meldet sich", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await c.controller.runCommand("init", undefined);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.prompt).not.toHaveBeenCalled();
    expect(c.notified.length).toBe(1);
    expect(c.notified[0]?.kind).toBe("error");
  });
});

describe("ChatController: Pro-Webview-Isolation", () => {
  it("zwei Webviews senden parallel in eigene Sessions", async () => {
    const h = makeHarness();
    h.create
      .mockResolvedValueOnce(ok({ data: sessionInfo({ id: "ses_A", title: "A" }) }))
      .mockResolvedValueOnce(ok({ data: sessionInfo({ id: "ses_B", title: "B" }) }));
    const c = makeController(h);
    await connect(c);
    const wv1 = makeWebview();
    const wv2 = makeWebview();
    c.controller.registerWebview(wv1.wv, null);
    c.controller.registerWebview(wv2.wv, null);
    await c.controller.send("Erste", [], wv1.wv);
    await c.controller.send("Zweite", [], wv2.wv);
    // Jedes Webview liegt genau auf seiner eigenen Session.
    expect(c.controller.webviewSession(wv1.wv)).toBe("ses_A");
    expect(c.controller.webviewSession(wv2.wv)).toBe("ses_B");
    // Je Webview der chatState der eigenen Session.
    expect(wv1.last("chatState")).toMatchObject({ type: "chatState", sessionID: "ses_A" });
    expect(wv2.last("chatState")).toMatchObject({ type: "chatState", sessionID: "ses_B" });
    // Session-Liste je Webview mit eigener aktiver ID.
    const sl1 = wv1.last("sessionList");
    const sl2 = wv2.last("sessionList");
    if (sl1 && sl1.type === "sessionList") expect(sl1.activeID).toBe("ses_A");
    if (sl2 && sl2.type === "sessionList") expect(sl2.activeID).toBe("ses_B");
    // Global aktiv ist die zuletzt verwendete Session.
    expect(c.controller.getActiveSessionID()).toBe("ses_B");
    expect(h.memento.map.get("opencodeChat.activeSession")).toBe("ses_B");
  });

  it("switchSession bindet nur das sendende Webview um", async () => {
    const h = makeHarness();
    h.create.mockResolvedValueOnce(ok({ data: sessionInfo({ id: "ses_A", title: "A" }) }));
    const c = makeController(h);
    await connect(c);
    const wv1 = makeWebview();
    const wv2 = makeWebview();
    c.controller.registerWebview(wv1.wv, null);
    c.controller.registerWebview(wv2.wv, null);
    await c.controller.send("Erste", [], wv1.wv);
    // Das zweite Webview (leerer Chat) wechselt zu ses_a; wv1 bleibt auf ses_A.
    wv2.send({ type: "switchSession", sessionID: "ses_a" });
    await settle();
    expect(c.controller.webviewSession(wv1.wv)).toBe("ses_A");
    expect(c.controller.webviewSession(wv2.wv)).toBe("ses_a");
    expect(c.controller.getActiveSessionID()).toBe("ses_a");
    expect(wv2.last("chatState")).toMatchObject({ type: "chatState", sessionID: "ses_a" });
    expect(wv1.last("chatState")).toMatchObject({ type: "chatState", sessionID: "ses_A" });
  });

  it("openInEditor ruft die Aktion mit der gebundenen Session auf", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wvA = makeWebview();
    const wvEmpty = makeWebview();
    c.controller.registerWebview(wvA.wv, "ses_a");
    c.controller.registerWebview(wvEmpty.wv, null);
    wvA.send({ type: "openInEditor" });
    await settle();
    expect(h.actions.openEditorPanel).toHaveBeenCalledWith("ses_a");
    wvEmpty.send({ type: "openInEditor" });
    await settle();
    expect(h.actions.openEditorPanel).toHaveBeenLastCalledWith(null);
  });

  it("newChatTab ruft die Chat-Tab-Aktion auf (ohne Sessionwechsel)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, "ses_a");
    wv.send({ type: "newChatTab" });
    await settle();
    expect(h.actions.openNewChatTab).toHaveBeenCalledTimes(1);
    // Die gebundene Session bleibt unangetastet.
    expect(c.controller.webviewSession(wv.wv)).toBe("ses_a");
  });

  it("restartServer ruft die Server-Neustart-Aktion auf", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    wv.send({ type: "restartServer" });
    await settle();
    expect(h.actions.restartServer).toHaveBeenCalledTimes(1);
  });

  it("setPassword ruft die Passwort-Aktion auf", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    wv.send({ type: "setPassword" });
    await settle();
    expect(h.actions.requestPasswordChange).toHaveBeenCalledTimes(1);
  });

  it("attachImages und attachLocalFiles haeften Chips am leeren Chat", async () => {
    const h = makeHarness();
    h.actions.saveLocalFiles = vi.fn(async () => [
      {
        id: "file:local:/tmp/opencode-chat-attachments/1-notiz.txt",
        kind: "file",
        label: "notiz.txt",
        uri: "file:///tmp/opencode-chat-attachments/1-notiz.txt"
      } as AttachmentRef
    ]);
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    wv.send({
      type: "attachImages",
      images: [{ name: "p.png", mime: "image/png", dataUrl: "data:image/png;base64,AA==" }]
    });
    await settle();
    let att = wv.last("attachments");
    expect(att).toMatchObject({ type: "attachments", sessionID: "" });
    if (att && att.type === "attachments") {
      expect(att.attachments).toHaveLength(1);
      expect(att.attachments[0]).toMatchObject({ kind: "image", label: "p.png" });
    }
    const payload = [
      { name: "notiz.txt", mime: "text/plain", dataUrl: "data:text/plain;base64,aGk=" }
    ];
    wv.send({ type: "attachLocalFiles", files: payload });
    await settle();
    expect(h.actions.saveLocalFiles).toHaveBeenCalledWith(payload);
    att = wv.last("attachments");
    if (att && att.type === "attachments") {
      expect(att.attachments).toHaveLength(2);
      expect(att.attachments[1]).toMatchObject({ kind: "file", label: "notiz.txt" });
    }
  });

  it("laedt nach fertigem Reconnect die Historie der gebundenen Session nach", async () => {
    // Reihenfolge beim Window-Restore mit externem Server: die Verbindung
    // (und ihr Historie-Reload) ist fertig, bevor der Tab registriert wird –
    // ohne den Nachladeschutz bliebe der Tab leer.
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    h.messages.mockResolvedValue(
      ok({
        data: [{ id: "msg_1", time: { created: 100 }, text: "Hallo", type: "user" }]
      })
    );
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, "ses_a");
    await settle(8);
    expect(h.messages).toHaveBeenCalledWith(
      expect.objectContaining({ sessionID: "ses_a" }),
      expect.anything()
    );
    const st = wv.last("chatState");
    expect(st).toMatchObject({ type: "chatState", sessionID: "ses_a" });
    if (st && st.type === "chatState") {
      expect(st.messages.map((m) => m.text)).toContain("Hallo");
    }
  });

  it("chatState traegt die Session-Nutzung (Kontext, Token-Summe, Kosten)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    await connect(c);
    h.messages.mockResolvedValue(
      ok({
        data: [
          { id: "msg_u1", time: { created: 100 }, text: "Hallo", type: "user" },
          {
            id: "msg_a1",
            time: { created: 200 },
            type: "assistant",
            content: [{ type: "text", id: "p1", text: "Hi" }],
            tokens: { input: 1200, output: 300, reasoning: 100 },
            cost: 0.01
          },
          {
            id: "msg_a2",
            time: { created: 300 },
            type: "assistant",
            content: [{ type: "text", id: "p2", text: "Nochmal" }],
            tokens: { input: 1800, output: 200, reasoning: 0 },
            cost: 0.02
          }
        ]
      })
    );
    c.controller.registerWebview(wv.wv, "ses_a");
    await settle(8);
    // Kontextfenster des gewaehlten Modells (limit.context = 100000).
    wv.send({ type: "selectModel", model: { id: "gpt", providerID: "openai" } });
    await settle(8);
    const st = wv.last("chatState");
    if (!st || st.type !== "chatState") throw new Error("kein chatState erhalten");
    // Kontext = Input-Tokens der letzten Assistant-Nachricht; Summen laeuft
    // ueber alle Nachrichten; Kosten wird summiert.
    expect(st.usage).toEqual({
      contextUsed: 1800,
      contextTotal: 100000,
      sessionTokens: 3600,
      sessionCost: expect.any(Number)
    });
    expect(st.usage?.sessionCost).toBeCloseTo(0.03);
  });
});

describe("ChatController: Session-Lebenszyklus und Dispose", () => {
  it("loescht die aktive Session bei serverseitiger Loeschung", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("session.deleted", {
        sessionID: "ses_new",
        info: { id: "ses_new", title: "X", time: { created: 1, updated: 5 }, directory: "/w" }
      })
    );
    await tick(700); // Entprellung der Listen-Refresh (500 ms)
    expect(h.memento.map.get("opencodeChat.activeSession")).toBeNull();
    expect(wv.last("chatState")).toMatchObject({ type: "chatState", sessionID: "" });
  });

  it("fuehrt nach dispose keine Verbindung mehr auf", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const before = h.list.mock.calls.length;
    c.controller.dispose();
    await c.controller.reconnect();
    expect(h.list.mock.calls.length).toBe(before);
  });
});

describe("ChatController: Diagnose-Logging", () => {
  it("logged: Verbindungsversuch, Ping-OK, Status- und Stream-Wechsel", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    expect(
      c.log.some(
        (l) =>
          l.startsWith("Verbindungsversuch: http://127.0.0.1:4096 (Timeout 2000 ms, ") &&
          l.includes("Passwort: vorhanden")
      )
    ).toBe(true);
    expect(c.log.some((l) => l.startsWith("Ping OK in "))).toBe(true);
    expect(c.log).toContain("Status: disconnected -> connecting");
    expect(c.log).toContain("Status: connecting -> connected");
    expect(c.log.some((l) => l.startsWith("Stream-Zustand: open"))).toBe(true);
  });

  it("logged: Ping-Fehlschlag mit Code, Message und Ursache", async () => {
    const h = makeHarness();
    h.list.mockRejectedValue(
      Object.assign(new Error("fetch failed"), { cause: new Error("ECONNREFUSED 127.0.0.1:4096") })
    );
    const c = makeController(h);
    await c.controller.reconnect();
    await settle();
    expect(c.controller.getStatus()).toBe("unreachable");
    expect(
      c.log.some(
        (l) =>
          l.startsWith("Ping Fehlschlag nach ") &&
          l.includes("code=unreachable") &&
          l.includes('message="OpenCode-Server nicht erreichbar unter') &&
          l.includes("cause=Error: ECONNREFUSED 127.0.0.1:4096")
      )
    ).toBe(true);
  });

  it("logged: send ohne Verbindung wird als Abbruch protokolliert", async () => {
    const h = makeHarness();
    h.list.mockRejectedValue(new Error("fetch failed"));
    const c = makeController(h);
    await c.controller.reconnect();
    await settle();
    await c.controller.send("Hallo", []);
    expect(c.log.some((l) => l.startsWith("Senden abgelehnt: status=unreachable"))).toBe(true);
  });

  it("logged: erfolgreiches Senden (Session-Anlage + Prompt)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c, "Testmeldung");
    expect(c.log.some((l) => l.startsWith("Session erstellt: ses_new"))).toBe(true);
    expect(
      c.log.some((l) => l.startsWith("Prompt gesendet: session=ses_new, Zeichen=11, Anhänge=0"))
    ).toBe(true);
  });

  it("logged: Senden-Fehlschlag mit Ursache", async () => {
    const h = makeHarness();
    h.create.mockRejectedValue(
      Object.assign(new Error("boom create"), { cause: new Error("ECONNRESET") })
    );
    const c = makeController(h);
    await connect(c);
    await c.controller.send("Hallo", []);
    expect(
      c.log.some(
        (l) =>
          l.startsWith("Senden Fehlschlag: boom create") && l.includes("cause=Error: ECONNRESET")
      )
    ).toBe(true);
  });

  it("logged: Webview-ready und Webview-Fehler", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    wv.send({ type: "ready" });
    wv.send({ type: "webviewError", message: "Uncaught TypeError: x is not a function" });
    await settle();
    expect(c.log.some((l) => l.startsWith("Webview bereit (aktueller Status: "))).toBe(true);
    expect(c.log).toContain("Webview-Fehler: Uncaught TypeError: x is not a function");
  });

  it("logged: unbekannter Event-Typ kommt genau einmal in den Log", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    h.queue.push(ev("project.updated", { id: "p1" }));
    h.queue.push(ev("project.updated", { id: "p1" }));
    await settle();
    expect(c.log.filter((l) => l.startsWith("Unbekannter Event-Typ"))).toEqual([
      "Unbekannter Event-Typ (einmalig gemeldet): project.updated"
    ]);
  });
});

describe("ChatController: Panel-Tabs", () => {
  it("seedet den Tab-Strip mit der zuletzt aktiven Session", () => {
    const h = makeHarness();
    h.memento.map.set("opencodeChat.activeSession", "ses_a");
    const c = makeController(h);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    expect(panel.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [{ id: "tab-1", sessionID: "ses_a" }],
      activeId: "tab-1"
    });
    expect(c.controller.getActiveSessionID()).toBe("ses_a");
    expect(c.controller.webviewSession(panel.wv)).toBe("ses_a");
  });

  it("newChatTab aus dem Panel legt einen Tab an, aus dem Editor einen VS-Code-Tab", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    panel.send({ type: "newChatTab" });
    expect(h.actions.openNewChatTab).not.toHaveBeenCalled();
    expect(panel.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [
        { id: "tab-1", sessionID: null },
        { id: "tab-2", sessionID: null }
      ],
      activeId: "tab-2"
    });
    expect(c.controller.getActiveSessionID()).toBeNull();

    const editor = makeWebview();
    c.controller.registerWebview(editor.wv, "ses_a", "editor");
    editor.send({ type: "newChatTab" });
    await settle(); // safeRun laeuft ueber ein Microtask
    expect(h.actions.openNewChatTab).toHaveBeenCalledTimes(1);
    expect(editor.count("chatTabs")).toBe(0);
  });

  it("createPanelTab: neuer Tab bzw. bestehenden Tab der Session aktivieren", () => {
    const h = makeHarness();
    const c = makeController(h);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    c.controller.createPanelTab("ses_a");
    expect(panel.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [
        { id: "tab-1", sessionID: null },
        { id: "tab-2", sessionID: "ses_a" }
      ],
      activeId: "tab-2"
    });
    expect(c.controller.webviewSession(panel.wv)).toBe("ses_a");
    expect(c.controller.getActiveSessionID()).toBe("ses_a");

    // Zweiter leerer Tab, dann dieselbe Session erneut: kein Duplikat.
    c.controller.createPanelTab(null);
    c.controller.createPanelTab("ses_a");
    expect(panel.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [
        { id: "tab-1", sessionID: null },
        { id: "tab-2", sessionID: "ses_a" },
        { id: "tab-3", sessionID: null }
      ],
      activeId: "tab-2"
    });
  });

  it("selectChatTab und closeChatTab wechseln und schließen Tabs", () => {
    const h = makeHarness();
    const c = makeController(h);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    c.controller.createPanelTab("ses_a");
    c.controller.createPanelTab(null); // tab-3 leer, aktiv

    panel.send({ type: "selectChatTab", id: "tab-2" });
    expect(c.controller.getActiveSessionID()).toBe("ses_a");
    expect(c.controller.webviewSession(panel.wv)).toBe("ses_a");

    // Aktiven Tab schließen: Nachbar (rechts, sonst letzter) wird aktiv.
    panel.send({ type: "closeChatTab", id: "tab-2" });
    expect(panel.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [
        { id: "tab-1", sessionID: null },
        { id: "tab-3", sessionID: null }
      ],
      activeId: "tab-3"
    });
    expect(c.controller.getActiveSessionID()).toBeNull();
  });

  it("der letzte Tab wird durch einen neuen, leeren Tab ersetzt", () => {
    const h = makeHarness();
    const c = makeController(h);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    panel.send({ type: "closeChatTab", id: "tab-1" });
    expect(panel.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [{ id: "tab-2", sessionID: null }],
      activeId: "tab-2"
    });
  });

  it("persistiert den Tab-Zustand und stellt ihn beim Neustart wieder her", () => {
    const h = makeHarness();
    const c1 = makeController(h);
    const panel = makeWebview();
    c1.controller.registerWebview(panel.wv, undefined, "panel");
    c1.controller.createPanelTab("ses_a");
    expect(h.memento.map.get("opencodeChat.panelTabs")).toEqual({
      tabs: [
        { id: "tab-1", sessionID: null },
        { id: "tab-2", sessionID: "ses_a" }
      ],
      activeId: "tab-2",
      next: 3
    });
    c1.controller.dispose();

    const c2 = makeController(h);
    const panel2 = makeWebview();
    c2.controller.registerWebview(panel2.wv, undefined, "panel");
    expect(panel2.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [
        { id: "tab-1", sessionID: null },
        { id: "tab-2", sessionID: "ses_a" }
      ],
      activeId: "tab-2"
    });
    expect(c2.controller.getActiveSessionID()).toBe("ses_a");
    // Tab-Zähler wird fortgeführt.
    c2.controller.createPanelTab(null);
    expect(panel2.last("chatTabs")).toMatchObject({
      tabs: [
        { id: "tab-1", sessionID: null },
        { id: "tab-2", sessionID: "ses_a" },
        { id: "tab-3", sessionID: null }
      ],
      activeId: "tab-3"
    });
  });

  it("promovt den leeren Tab beim Senden zur neuen Server-Session", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    await c.controller.send("Hallo", [], panel.wv);
    expect(panel.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [{ id: "tab-1", sessionID: "ses_new" }],
      activeId: "tab-1"
    });
    expect(c.controller.webviewSession(panel.wv)).toBe("ses_new");
    expect(c.controller.getActiveSessionID()).toBe("ses_new");
  });

  it("schließt den aktiven Panel-Tab bei serverseitiger Loeschung der Session", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    c.controller.createPanelTab("ses_a"); // tab-2, aktiv
    h.queue.push(ev("session.deleted", { sessionID: "ses_a" }));
    await tick(700); // Entprellung der Listen-Refresh
    expect(panel.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [{ id: "tab-1", sessionID: null }],
      activeId: "tab-1"
    });
    expect(c.controller.getActiveSessionID()).toBeNull();
    expect(c.controller.webviewSession(panel.wv)).toBeNull();
  });

  it("macht Hintergrund-Tabs einer gelöschten Session zu leeren Tabs", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    c.controller.createPanelTab("ses_a"); // tab-2
    c.controller.createPanelTab("ses_b"); // tab-3, aktiv
    h.queue.push(ev("session.deleted", { sessionID: "ses_a" }));
    await tick(700);
    expect(panel.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [
        { id: "tab-1", sessionID: null },
        { id: "tab-2", sessionID: null },
        { id: "tab-3", sessionID: "ses_b" }
      ],
      activeId: "tab-3"
    });
    expect(c.controller.getActiveSessionID()).toBe("ses_b");
  });

  it("sendet chatTabs im Snapshot und nach dem Reconnect – nie an Editor-Webviews", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    expect(panel.count("chatTabs")).toBe(1);

    const editor = makeWebview();
    c.controller.registerWebview(editor.wv, "ses_a", "editor");
    expect(editor.count("chatTabs")).toBe(0);

    panel.received.length = 0;
    await connect(c);
    expect(panel.count("chatTabs")).toBe(1);
    expect(editor.count("chatTabs")).toBe(0);
  });
});

// ---------------------------------------------------------------------------

describe("ChatController: Auto-Anhänge (Editor-Kontext)", () => {
  const fileRef: AttachmentRef = {
    id: "file:file:///w/proj/src/app.ts",
    kind: "file",
    label: "src/app.ts",
    uri: "file:///w/proj/src/app.ts",
    relativePath: "src/app.ts"
  };
  const selRef: AttachmentRef = {
    id: "sel:file:///w/proj/src/app.ts:10:40",
    kind: "selection",
    label: "src/app.ts:2-5",
    uri: "file:///w/proj/src/app.ts",
    relativePath: "src/app.ts",
    start: 10,
    end: 40,
    text: "const a = 1;"
  };
  /** Neue Auswahl in derselben Datei (andere ID, gleicher Quellen-Schlüssel). */
  const selRef2: AttachmentRef = {
    id: "sel:file:///w/proj/src/app.ts:50:80",
    kind: "selection",
    label: "src/app.ts:9-12",
    uri: "file:///w/proj/src/app.ts",
    relativePath: "src/app.ts",
    start: 50,
    end: 80,
    text: "const b = 2;"
  };

  function attOf(wv: FakeWebview): AttachmentRef[] {
    const m = wv.last("attachments");
    if (!m || m.type !== "attachments") return [];
    return m.attachments;
  }

  async function setup(): Promise<{ c: ControllerSetup; wv: FakeWebview; h: Harness }> {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    return { c, wv, h };
  }

  it("haengt aktive Datei und Auswahl automatisch an", async () => {
    const { c, wv } = await setup();
    c.controller.setEditorContext(fileRef, selRef);
    await settle();
    expect(attOf(wv).map((a) => a.id)).toEqual([fileRef.id, selRef.id]);
  });

  it("× entfernt den Chip für die Session – auch bei erneuter Erkennung", async () => {
    const { c, wv } = await setup();
    c.controller.setEditorContext(fileRef, selRef);
    await settle();
    expect(attOf(wv)).toHaveLength(2);

    c.controller.removeAttachment(selRef.id, wv.wv);
    await settle();
    expect(attOf(wv).map((a) => a.id)).toEqual([fileRef.id]);

    // Gleiche Datei, neu ausgewählter Bereich: die Verwerfung gilt pro
    // Quelle (Datei), die Auswahl-Chips bleibt also weg.
    c.controller.setEditorContext(fileRef, selRef2);
    await settle();
    expect(attOf(wv).map((a) => a.id)).toEqual([fileRef.id]);
  });

  it("erneute Anzeige der Webview setzt die ×-Verwerfung zurück", async () => {
    const { c, wv } = await setup();
    c.controller.setEditorContext(fileRef, selRef);
    await settle();
    c.controller.removeAttachment(selRef.id, wv.wv);
    await settle();
    expect(attOf(wv)).toHaveLength(1);

    c.controller.onWebviewShown(wv.wv);
    await settle();
    expect(attOf(wv).map((a) => a.id)).toEqual([fileRef.id, selRef.id]);
    expect(wv.last("focusInput")).toMatchObject({ type: "focusInput" });
  });

  it("neue Auswahl ersetzt die alte; leerer Kontext entfernt die Auto-Chips", async () => {
    const { c, wv } = await setup();
    c.controller.setEditorContext(fileRef, selRef);
    await settle();
    c.controller.setEditorContext(fileRef, selRef2);
    await settle();
    expect(attOf(wv).map((a) => a.id)).toEqual([fileRef.id, selRef2.id]);
    c.controller.setEditorContext(null, null);
    await settle();
    expect(attOf(wv)).toEqual([]);
  });

  it("manuell angehängte Chips überleben Kontext-Wechsel", async () => {
    const { c, wv, h } = await setup();
    h.actions.saveLocalFiles = vi.fn(async () => [
      {
        id: "file:local:/tmp/opencode-chat-attachments/notiz.txt",
        kind: "file",
        label: "notiz.txt",
        uri: "file:///tmp/opencode-chat-attachments/notiz.txt"
      } as AttachmentRef
    ]);
    wv.send({
      type: "attachLocalFiles",
      files: [{ name: "notiz.txt", mime: "text/plain", dataUrl: "data:text/plain;base64,aGk=" }]
    });
    await settle();
    expect(attOf(wv)).toHaveLength(1);
    const manualId = attOf(wv)[0]!.id;

    c.controller.setEditorContext(fileRef, selRef);
    await settle();
    expect(attOf(wv).map((a) => a.id)).toEqual([manualId, fileRef.id, selRef.id]);

    c.controller.setEditorContext(null, null);
    await settle();
    expect(attOf(wv).map((a) => a.id)).toEqual([manualId]);
  });

  it("Auto-Chips gehen mit der Nachricht und erscheinen danach wieder", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    c.controller.setEditorContext(fileRef, selRef);
    await settle();

    // Wie die Webview: Text plus die im Composer sichtbaren Chips senden.
    wv.send({ type: "send", text: "Erkläre das", attachments: attOf(wv) });
    await settle(8);

    // Der Prompt trägt beide Anhänge (Auswahl mit Mention-Bereich).
    const body = promptBodyOf(h.prompt);
    expect(body.text).toBe("Erkläre das");
    const files = (body.files ?? []) as Array<{ uri?: string; mention?: unknown }>;
    expect(files.map((f) => f.uri)).toContain(fileRef.uri);
    expect(files.some((f) => f.mention !== undefined)).toBe(true);

    // Die Auto-Chips sind im Composer wieder da (Erkennung läuft weiter).
    expect(attOf(wv).map((a) => a.id)).toEqual([fileRef.id, selRef.id]);
  });
});

describe("ChatController: Skills und MCP", () => {
  it("lädt Skills beim Verbinden (mit Location) und schickt sie an das Webview", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await settle();
    const url = String((h.catalog.mock.calls[0] as [string])[0]);
    expect(url).toContain("/api/skill?location%5Bdirectory%5D=");
    const msg = wv.last("skills");
    expect(msg && msg.type === "skills" ? msg.skills.map((s) => [s.id, s.scope]) : []).toEqual([
      ["opencode", "builtin"],
      ["review-pr", "project"]
    ]);
  });

  it("attachSkill legt einen Skill-Chip an; Senden schickt skills[{id}] mit", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await settle();
    wv.send({ type: "attachSkill", skillID: "review-pr" });
    await settle();
    const att = wv.last("attachments");
    const chips = att && att.type === "attachments" ? att.attachments : [];
    expect(chips).toEqual([
      { id: "skill:review-pr", kind: "skill", label: "review-pr", skillID: "review-pr" }
    ]);
    await c.controller.send("Bitte reviewen", chips, wv.wv);
    expect(promptBodyOf(h.prompt)).toMatchObject({
      text: "Bitte reviewen",
      skills: [{ id: "review-pr" }]
    });
  });

  it("listMcp liefert den Server-Status; openCatalog delegiert an die Aktion", async () => {
    const h = makeHarness();
    const openCatalog = vi.fn();
    h.actions.openCatalog = openCatalog;
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    expect(await c.controller.listMcp()).toEqual([{ name: "playwright", status: "connected" }]);
    await c.controller.setMcpConnected("playwright", false);
    const last = h.catalog.mock.calls.at(-1) as [string, RequestInit];
    expect(last[0]).toContain("/api/experimental/mcp/playwright/disconnect");
    expect(last[1].method).toBe("POST");
    wv.send({ type: "openCatalog", what: "mcp" });
    await settle();
    expect(openCatalog).toHaveBeenCalledWith("mcp", wv.wv);
  });
});

describe("ChatController: leere Sessions", () => {
  it("blendet nie beantwortete Sessions ohne Titel aus – außer die eigene", async () => {
    const h = makeHarness();
    h.list.mockResolvedValue(
      ok({
        data: [
          sessionInfo({ id: "ses_voll", title: "Echt", cost: 0.1 }),
          sessionInfo({ id: "ses_leer", title: undefined }),
          // Frisch per Senden angelegt: noch ohne Titel und Tokens.
          sessionInfo({ id: "ses_new", title: undefined })
        ]
      })
    );
    const c = makeController(h);
    const wv = await sendInConnected(c);
    await c.controller.reconnect();
    await settle();
    const sl = wv.last("sessionList");
    const ids = sl && sl.type === "sessionList" ? sl.sessions.map((x) => x.id) : [];
    expect(ids).toEqual(["ses_voll", "ses_new"]);
  });
});

describe("ChatController: Subagenten", () => {
  it("Kind-Sessions erscheinen nicht in der Chat-Liste; öffnen/stoppen", async () => {
    const h = makeHarness();
    h.list.mockResolvedValue(
      ok({
        data: [
          sessionInfo({ id: "ses_eltern", title: "Eltern", cost: 1 }),
          sessionInfo({ id: "ses_kind", title: "Kind", cost: 1, parentID: "ses_eltern" })
        ]
      })
    );
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    const sl = wv.last("sessionList");
    expect(sl && sl.type === "sessionList" ? sl.sessions.map((x) => x.id) : []).toEqual([
      "ses_eltern"
    ]);
    wv.send({ type: "openSubagent", sessionID: "ses_kind" });
    wv.send({ type: "stopSubagent", sessionID: "ses_kind" });
    await settle();
    expect(h.actions.openEditorPanel).toHaveBeenCalledWith("ses_kind");
    // Stoppen über die Jobs-API (Job-ID = Kind-Session), kein Interrupt nötig.
    expect(h.jobFetch.mock.calls.map((c) => String(c[0]))).toContainEqual(
      expect.stringMatching(/\/api\/experimental\/job\/ses_kind\/cancel$/)
    );
    expect(h.interrupt).not.toHaveBeenCalledWith({ sessionID: "ses_kind" }, expect.anything());

    // Älterer Server ohne Jobs-Route → Rückfall auf Interrupt der Kind-Session.
    h.jobFetch.mockResolvedValueOnce(new Response("Not Found", { status: 404 }));
    wv.send({ type: "stopSubagent", sessionID: "ses_kind" });
    await settle();
    expect(h.interrupt).toHaveBeenCalledWith({ sessionID: "ses_kind" }, expect.anything());
  });
});

describe("ChatController: Subagent-Status, Änderungen, Aufgabenliste", () => {
  const CHILD = "ses_kind";
  const subagentHistory = [
    {
      id: "msg_a1",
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
            input: { agent: "general", description: "zählen", prompt: "…" },
            content: [],
            metadata: { sessionID: CHILD }
          }
        }
      ]
    }
  ];

  it("Job-Events aktualisieren den Status aller Webviews", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    h.queue.push({
      id: "evt_j",
      type: "experimental.job.updated",
      data: {
        info: {
          kind: "subagent",
          id: CHILD,
          sessionID: "ses_a",
          childSessionID: CHILD,
          status: "cancelled",
          time: { started: 1 }
        }
      }
    } as unknown as V2Event);
    await settle();
    expect(wv.last("subagentStatus")).toEqual({
      type: "subagentStatus",
      statuses: { [CHILD]: "cancelled" }
    });
  });

  it("nach dem Laden: laufend laut Jobs-API, sonst Session.outcome", async () => {
    const h = makeHarness();
    h.messages.mockResolvedValue(ok({ data: subagentHistory }));
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);

    // 1) Job läuft noch → running
    h.jobFetch.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            data: [{ kind: "subagent", id: CHILD, childSessionID: CHILD, status: "running" }]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
    );
    await c.controller.openSession("ses_a", wv.wv);
    await settle();
    expect(wv.last("subagentStatus")).toEqual({
      type: "subagentStatus",
      statuses: { [CHILD]: "running" }
    });

    // 2) nicht mehr in der Liste → outcome der Kind-Session (interrupted → cancelled)
    h.jobFetch.mockImplementation(
      async () =>
        new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
    );
    const get = h.client.v2.session.get as ReturnType<typeof vi.fn>;
    get.mockResolvedValue(ok({ data: { ...sessionInfo({ id: CHILD }), outcome: "interrupted" } }));
    await c.controller.openSession("ses_a", wv.wv);
    await settle();
    expect(wv.last("subagentStatus")).toEqual({
      type: "subagentStatus",
      statuses: { [CHILD]: "cancelled" }
    });
  });

  it("Änderungen: erste Nachricht als from, Liste ans Webview, Öffnen → openPatch", async () => {
    const h = makeHarness();
    h.messages.mockResolvedValue(
      ok({ data: [{ id: "msg_first", type: "user", text: "hi", time: { created: 1 } }] })
    );
    const openPatch = vi.fn();
    h.actions.openPatch = openPatch;
    const diffCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      ((prev) => async (input: string, init?: RequestInit) => {
        if (/\/diff(\?|$)/.test(String(input))) {
          diffCalls.push(String(input));
          return new Response(
            JSON.stringify({
              data: [
                {
                  file: "src/a.ts",
                  status: "modified",
                  additions: 1,
                  deletions: 1,
                  patch: "@@ -1,1 +1,1 @@\n-a\n+b\n"
                }
              ]
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return prev(input, init);
      })(globalThis.fetch as (input: string, init?: RequestInit) => Promise<Response>)
    );
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await c.controller.openSession("ses_a", wv.wv);
    await settle();
    wv.send({ type: "loadChanges" });
    await settle();
    expect(diffCalls[0]).toMatch(/\/api\/session\/ses_a\/diff\?from=msg_first$/);
    expect(wv.last("sessionChanges")).toEqual({
      type: "sessionChanges",
      sessionID: "ses_a",
      files: [{ file: "src/a.ts", status: "modified", additions: 1, deletions: 1 }]
    });
    wv.send({ type: "openChange", file: "src/a.ts" });
    await settle();
    expect(openPatch).toHaveBeenCalledWith(
      "src/a.ts",
      "@@ -1,1 +1,1 @@\n-a\n+b\n",
      expect.objectContaining({ kind: "session" })
    );
  });

  it("Aufgabenliste: Zustand im Snapshot, Umschalten über die Aktion", async () => {
    const h = makeHarness();
    const setTodoEnabled = vi.fn();
    h.actions.setTodoEnabled = setTodoEnabled;
    const c = makeController(h);
    c.controller.setTodoEnabled(false);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    wv.send({ type: "ready" });
    await settle();
    expect(wv.last("features")).toEqual({ type: "features", todo: false });
    wv.send({ type: "setTodo", enabled: true });
    await settle();
    expect(setTodoEnabled).toHaveBeenCalledWith(true);
  });
});

describe("ChatController: Entwürfe und Prompt-Verlauf", () => {
  it("speichert Entwürfe pro Chat im workspaceState und liefert sie im chatState", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "saveDraft", sessionID: "ses_a", text: "halb fertig" });
    wv.send({ type: "saveDraft", sessionID: "", text: "neuer Chat" });
    await settle();
    expect(h.memento.get("opencodeChat.drafts")).toMatchObject({
      ses_a: { t: "halb fertig" },
      "": { t: "neuer Chat" }
    });
    await c.controller.openSession("ses_a", wv.wv);
    await settle();
    expect(wv.last("chatState")).toMatchObject({ sessionID: "ses_a", draft: "halb fertig" });

    // Neuer Controller (Reload) liest denselben Speicher.
    const c2 = makeController(h);
    expect(c2.controller.draftOf("ses_a")).toBe("halb fertig");
    // Leerer Text löscht.
    wv.send({ type: "saveDraft", sessionID: "ses_a", text: "  " });
    await settle();
    expect(c.controller.draftOf("ses_a")).toBeUndefined();
  });

  it("merkt gesendete Prompts (neueste zuerst, ohne Dubletten) und meldet sie", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "send", text: "erster", attachments: [] });
    await settle();
    wv.send({ type: "send", text: "zweiter", attachments: [] });
    await settle();
    wv.send({ type: "send", text: "erster", attachments: [] });
    await settle();
    expect(wv.last("promptHistory")).toEqual({
      type: "promptHistory",
      items: ["erster", "zweiter"]
    });
    expect(c.controller.promptHistory()).toEqual(["erster", "zweiter"]);
  });
});

describe("ChatController: Suchleiste (Esc-Kontext)", () => {
  it("Kontext gilt, solange ein Webview die Suche offen hat; Schließen/Reload setzt zurück", async () => {
    const h = makeHarness();
    const setSearchOpen = vi.fn();
    h.actions.setSearchOpen = setSearchOpen;
    const c = makeController(h);
    const a = makeWebview();
    const b = makeWebview();
    const regA = c.controller.registerWebview(a.wv);
    c.controller.registerWebview(b.wv);
    a.send({ type: "searchState", open: true });
    b.send({ type: "searchState", open: true });
    await settle();
    expect(setSearchOpen.mock.calls).toEqual([[true]]);
    b.send({ type: "ready" }); // b neu geladen → zählt nicht mehr
    await settle();
    expect(setSearchOpen.mock.calls).toEqual([[true]]);
    regA.dispose(); // a geschlossen → niemand mehr
    await settle();
    expect(setSearchOpen.mock.calls).toEqual([[true], [false]]);
  });
});

describe("ChatController: Hintergrund-Aufgaben und „Weiter“", () => {
  const JOB = {
    kind: "subagent",
    id: "ses_kind",
    sessionID: "ses_a",
    childSessionID: "ses_kind",
    agent: "General",
    description: "zählen",
    status: "running",
    time: { started: 1000 }
  };
  const jsonResponse = (body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });

  it("Job-Events und Job-Liste (mit Unter-Sessions) gehen als jobs an das Webview", async () => {
    const h = makeHarness();
    h.jobFetch.mockImplementation(async (url: string) =>
      /cancel$/.test(url) ? new Response(null, { status: 204 }) : jsonResponse({ data: [JOB] })
    );
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await c.controller.openSession("ses_a", wv.wv);
    await settle();
    const listCall = h.jobFetch.mock.calls
      .map((x) => String(x[0]))
      .find((u) => /descendants=true/.test(u));
    expect(listCall).toMatch(/sessionID=ses_a&descendants=true/);
    expect(wv.last("jobs")).toMatchObject({
      type: "jobs",
      jobs: [{ id: "ses_kind", status: "running" }]
    });

    // Shell-Job einer Unter-Session per Event
    h.queue.push(
      ev("experimental.job.updated", {
        info: {
          kind: "shell",
          id: "sh_1",
          sessionID: "ses_kind",
          status: "completed",
          command: "ls",
          time: { started: 1 }
        }
      })
    );
    await settle();
    const jobs = wv.last("jobs");
    expect(jobs && jobs.type === "jobs" ? jobs.jobs.map((j) => j.id).sort() : []).toEqual([
      "ses_kind",
      "sh_1"
    ]);

    // Stoppen über die Jobs-API
    wv.send({ type: "cancelJob", id: "sh_1" });
    await settle();
    expect(h.jobFetch.mock.calls.map((x) => String(x[0]))).toContainEqual(
      expect.stringMatching(/\/api\/experimental\/job\/sh_1\/cancel$/)
    );
  });

  it("„Weiter“: Prompt an die Kind-Session bzw. an den eigenen Chat", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    const before = h.prompt.mock.calls.length;
    wv.send({ type: "continueSession", sessionID: "ses_kind" });
    await settle();
    expect(promptUrlOf(h.prompt, before)).toMatch(/\/api\/session\/ses_kind\/prompt$/);
    expect(promptBodyOf(h.prompt, before)).toEqual({ text: "Continue where you left off." });
    expect(wv.last("subagentStatus")).toMatchObject({ statuses: { ses_kind: "running" } });

    wv.send({ type: "continueSession", sessionID: "ses_new" });
    await settle();
    expect(promptUrlOf(h.prompt, before + 1)).toMatch(/\/api\/session\/ses_new\/prompt$/);
  });

  it("ein (neues) Subagent-Ergebnis setzt den Status", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("session.inbox.enqueued", {
        sessionID: "ses_new",
        inboxID: "msg_r2",
        item: {
          type: "synthetic",
          payload: {
            text: '<background-result kind="subagent" sessionID="ses_kind" state="completed">ok</background-result>',
            description: "zählen",
            metadata: {
              source: "subagent",
              childID: "ses_kind",
              agent: "General",
              state: "completed"
            }
          }
        }
      })
    );
    await settle();
    expect(wv.last("subagentStatus")).toMatchObject({ statuses: { ses_kind: "completed" } });
  });
});

describe("ChatController: Anfragen von Subagenten im Haupt-Chat", () => {
  const childJob = (status = "running") =>
    ev("experimental.job.updated", {
      info: {
        kind: "subagent",
        id: "ses_kind",
        sessionID: "ses_new",
        childSessionID: "ses_kind",
        agent: "General",
        description: "Recherche",
        status,
        time: { started: 1 }
      }
    });

  it("leitet die Anfrage an den Haupt-Chat weiter; Antwort geht an die Kind-Session", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(childJob());
    h.queue.push(
      ev("permission.v2.asked", {
        id: "per_k",
        sessionID: "ses_kind",
        action: "websearch",
        resources: ["LLM agents"]
      })
    );
    await settle();
    expect(wv.received).toContainEqual({
      type: "permissionRequested",
      sessionID: "ses_new",
      permission: {
        id: "per_k",
        sessionID: "ses_kind",
        action: "websearch",
        resources: ["LLM agents"],
        subagent: "General · Recherche"
      }
    });
    // Snapshot (z. B. nach Neuladen des Webviews) enthält die Karte ebenfalls.
    wv.send({ type: "ready" });
    await settle();
    const st = wv.last("chatState");
    expect(st && st.type === "chatState" ? st.permissions.map((p) => p.id) : []).toContain("per_k");

    wv.send({
      type: "approvePermission",
      sessionID: "ses_kind",
      requestID: "per_k",
      reply: "always"
    });
    await settle();
    expect(argOf(h.permissionReply)).toMatchObject({
      sessionID: "ses_kind",
      requestID: "per_k",
      reply: "always"
    });
    expect(wv.received).toContainEqual(
      expect.objectContaining({
        type: "permissionResolved",
        sessionID: "ses_new",
        requestID: "per_k"
      })
    );
  });

  it("der Modus des Haupt-Chats gilt für Subagenten (bypass gibt frei)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "bypass" });
    await settle();
    h.queue.push(childJob());
    h.queue.push(
      ev("permission.v2.asked", {
        id: "per_b",
        sessionID: "ses_kind",
        action: "websearch",
        resources: ["x"]
      })
    );
    await settle();
    expect(h.permissionReply).toHaveBeenCalledWith(
      expect.objectContaining({ sessionID: "ses_kind", requestID: "per_b", reply: "once" }),
      expect.anything()
    );
  });
});

describe("ChatController: unterbrochen vs. selbst gestoppt", () => {
  it("cancelJob markiert byUser; „Weiter“ + neues Ergebnis ziehen den Job-Status mit", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    const jobEv = (status: string) =>
      ev("experimental.job.updated", {
        info: {
          kind: "subagent",
          id: "ses_kind",
          sessionID: "ses_new",
          childSessionID: "ses_kind",
          status,
          time: { started: 1 }
        }
      });
    h.queue.push(jobEv("running"));
    await settle();
    wv.send({ type: "cancelJob", id: "ses_kind" });
    await settle();
    h.queue.push(jobEv("cancelled"));
    await settle();
    const jobsOf = () => {
      const m = wv.last("jobs");
      return m && m.type === "jobs" ? m.jobs : [];
    };
    expect(jobsOf()[0]).toMatchObject({ status: "cancelled", byUser: true });

    // „Weiter“ → läuft wieder (nicht mehr byUser), neues Ergebnis → fertig
    wv.send({ type: "continueSession", sessionID: "ses_kind" });
    await settle();
    expect(jobsOf()[0]).toMatchObject({ status: "running", byUser: false });
    h.queue.push(
      ev("session.inbox.enqueued", {
        sessionID: "ses_new",
        inboxID: "msg_r",
        item: {
          type: "synthetic",
          payload: {
            text: "ok",
            metadata: {
              source: "subagent",
              childID: "ses_kind",
              agent: "General",
              state: "completed"
            }
          }
        }
      })
    );
    await settle();
    expect(jobsOf()[0]).toMatchObject({ status: "completed" });
  });
});

describe("ChatController: Agenten", () => {
  it("useAgent wechselt den Agenten der Session (optimistisch, switchAgent)", async () => {
    const h = makeHarness();
    h.list.mockResolvedValue(ok({ data: [sessionInfo({ id: "ses_new", agent: "build" })] }));
    const c = makeController(h);
    const wv = await sendInConnected(c);
    c.controller.useAgent("reviewer", wv.wv);
    await settle();
    expect(c.controller.currentAgentOf(wv.wv)).toBe("reviewer");
    expect(h.switchAgent).toHaveBeenCalledWith(
      { sessionID: "ses_new", agent: "reviewer" },
      expect.anything()
    );
  });

  it("leerer Chat: Agent gilt für die nächste Session; @-Chip geht als agents[] mit", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await c.controller.newSession(wv.wv);
    await settle();
    c.controller.useAgent("reviewer", wv.wv);
    expect(c.controller.currentAgentOf(wv.wv)).toBe("reviewer");
    wv.send({ type: "attachAgent", name: "explore" });
    await settle();
    const att = wv.last("attachments");
    const chips = att && att.type === "attachments" ? att.attachments : [];
    await c.controller.send("Analysiere", chips, wv.wv);
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ agent: "reviewer" }));
    expect(promptBodyOf(h.prompt)).toMatchObject({ agents: [{ name: "explore" }] });
  });
});

describe("ChatController: Server-Regeln zum Permission-Modus", () => {
  const patches = (h: ReturnType<typeof makeHarness>) =>
    h.sessionMutate.mock.calls
      .map(([url, init]) => [String(url), init as RequestInit] as const)
      .filter(([, init]) => init.method === "PATCH")
      .map(([url, init]) => ({
        session: /\/api\/session\/([^/?]+)$/.exec(url)?.[1],
        body: JSON.parse(String(init.body)) as {
          permissions?: { action: string; effect: string }[];
        }
      }))
      .filter((p) => p.body.permissions);
  const effects = (p: { body: { permissions?: { action: string; effect: string }[] } }) =>
    Object.fromEntries((p.body.permissions ?? []).map((r) => [r.action, r.effect]));

  it("vor dem ersten Prompt: Regeln zum Modus (Standard Fragen); Moduswechsel setzt neu", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    expect(patches(h).map((p) => [p.session, effects(p)])).toEqual([
      ["ses_new", { edit: "ask", shell: "ask" }]
    ]);
    wv.send({ type: "setPermissionMode", mode: "bypass" });
    await settle();
    expect(effects(patches(h).at(-1)!)).toMatchObject({ edit: "allow", shell: "allow" });
    // Gleicher Modus: kein erneutes PATCH beim nächsten Senden
    const n = patches(h).length;
    await c.controller.send("noch was", [], wv.wv);
    expect(patches(h).length).toBe(n);
  });

  it("ein neuer Subagent erhält die Regeln des Haupt-Chats", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    h.queue.push(
      ev("experimental.job.updated", {
        info: {
          kind: "subagent",
          id: "ses_kind",
          sessionID: "ses_new",
          childSessionID: "ses_kind",
          status: "running",
          time: { started: 1 }
        }
      })
    );
    await settle();
    const child = patches(h).find((p) => p.session === "ses_kind");
    expect(child && effects(child)).toEqual({ edit: "allow", shell: "ask" });
  });
});

describe("ChatController: Sessions umbenennen und löschen (Server)", () => {
  it("Umbenennen per PATCH; ein alter lokaler Titel wird verworfen", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await h.titles.set("ses_a", "Alter lokaler Titel");
    wv.send({ type: "renameSession", sessionID: "ses_a", title: "  Neu  " });
    await settle();
    const [url, init] = h.sessionMutate.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/session\/ses_a$/);
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ title: "Neu" });
    expect(h.titles.titleOf("ses_a")).toBeUndefined();
  });

  it("Server kann nicht umbenennen → lokaler Anzeigetitel wie bisher", async () => {
    const h = makeHarness();
    h.sessionMutate.mockResolvedValue(
      new Response(JSON.stringify({ _tag: "NotFound", message: "nope" }), {
        status: 404,
        headers: { "Content-Type": "application/json" }
      })
    );
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "renameSession", sessionID: "ses_a", title: "Lokal" });
    await settle();
    expect(h.titles.titleOf("ses_a")).toBe("Lokal");
  });

  it("Löschen per DELETE; Fehler erscheinen als Hinweis", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "deleteSession", sessionID: "ses_a" });
    await settle();
    const [url, init] = h.sessionMutate.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/session\/ses_a$/);
    expect(init.method).toBe("DELETE");
    h.sessionMutate.mockResolvedValue(
      new Response(JSON.stringify({ _tag: "SessionNotFoundError", message: "Session not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" }
      })
    );
    wv.send({ type: "deleteSession", sessionID: "ses_weg" });
    await settle();
    expect(c.notified.some((n) => n.kind === "error")).toBe(true);
  });
});

describe("ChatController: Zurückspulen", () => {
  it("rewind: stage mit files, Leiste + Nachrichtentext ins Eingabefeld; undo/confirm", async () => {
    const h = makeHarness();
    const openPatch = vi.fn();
    h.actions.openPatch = openPatch;
    const c = makeController(h);
    const wv = await sendInConnected(c, "Bitte a.ts ändern");
    // Die Nutzernachricht kennt der Controller aus dem Server-Echo.
    h.queue.push(
      ev("session.inbox.enqueued", {
        inboxID: "msg_u1",
        sessionID: "ses_new",
        item: { type: "user", payload: { text: "Bitte a.ts ändern" } }
      })
    );
    await settle();
    wv.send({ type: "rewind", messageID: "msg_u1" });
    await settle();
    const [stageUrl, stageInit] = h.revertFetch.mock.calls[0] as [string, RequestInit];
    expect(stageUrl).toMatch(/\/api\/session\/ses_new\/revert\/stage$/);
    expect(JSON.parse(String(stageInit.body))).toEqual({ messageID: "msg_u1", files: true });
    expect(wv.last("revertChanged")).toEqual({
      type: "revertChanged",
      sessionID: "ses_new",
      revert: {
        messageID: "msg_u1",
        files: [{ file: "a.ts", status: "modified", additions: 0, deletions: 2 }]
      }
    });
    expect(wv.last("setInput")).toEqual({ type: "setInput", text: "Bitte a.ts ändern" });
    // Patch anzeigen
    wv.send({ type: "openRevertFile", file: "a.ts" });
    await settle();
    expect(openPatch).toHaveBeenCalledWith(
      "a.ts",
      "diff --git a/a.ts b/a.ts\n-x\n-y\n",
      expect.objectContaining({ kind: "revert" })
    );
    // Rückgängig → DELETE …/revert, Leiste weg
    wv.send({ type: "rewindUndo" });
    await settle();
    const [clearUrl, clearInit] = h.revertFetch.mock.calls[1] as [string, RequestInit];
    expect(clearUrl).toMatch(/\/revert$/);
    expect(clearInit.method).toBe("DELETE");
    expect(wv.last("revertChanged")).toEqual({
      type: "revertChanged",
      sessionID: "ses_new",
      revert: null
    });
  });

  it("Senden bei vorgemerktem Zurückspulen bestätigt es zuerst (commit)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "rewind", messageID: "msg_u1" });
    await settle();
    await c.controller.send("Neuer Versuch", [], wv.wv);
    const urls = h.revertFetch.mock.calls.map((x) => String(x[0]));
    expect(urls.some((u) => /\/revert\/commit$/.test(u))).toBe(true);
    // Ohne vorgemerkten Punkt kein weiterer commit.
    const before = h.revertFetch.mock.calls.length;
    await c.controller.send("Noch einer", [], wv.wv);
    expect(h.revertFetch.mock.calls.length).toBe(before);
  });

  it("Server-Events staged/cleared aus anderen Clients aktualisieren die Leiste", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("session.revert.staged", {
        sessionID: "ses_new",
        revert: { messageID: "msg_x", files: [] }
      })
    );
    await settle();
    expect(wv.last("revertChanged")).toMatchObject({ revert: { messageID: "msg_x", files: [] } });
    h.queue.push(ev("session.revert.cleared", { sessionID: "ses_new" }));
    await settle();
    expect(wv.last("revertChanged")).toMatchObject({ revert: null });
  });
});
