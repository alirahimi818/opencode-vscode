/**
 * ChatController tests: complete flow against a fake SDK client and a fake
 * SSE stream (no network). Covers: connection (ok, 401, unreachable),
 * send/stop/retry, live events, permissions, questions, model selection,
 * webview handshake and messages, dispose.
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

/** Simple event queue, read as an AsyncGenerator (SSE stream fake). */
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
      followUpSuggestions: false,
      followUpSuggestionsModel: "",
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
  /** Fetch calls to the form endpoints (server 2.3.2), separate from prompt. */
  formFetch: ReturnType<typeof vi.fn>;
  catalog: ReturnType<typeof vi.fn>;
  sessionMutate: ReturnType<typeof vi.fn>;
  /** Fork (`POST /api/session/{id}/fork`, server 2.4.3). */
  forkFetch: ReturnType<typeof vi.fn>;
  backgroundFetch: ReturnType<typeof vi.fn>;
  inboxFetch: ReturnType<typeof vi.fn>;
  /** `/api/location` + `/api/worktree` (server 2.4.3); `worktrees` = saved directories. */
  worktreeFetch: ReturnType<typeof vi.fn>;
  worktrees: string[];
  /** Chat rules (`…/instructions/entries`); `rules` = sessionID → key → value. */
  rulesFetch: ReturnType<typeof vi.fn>;
  rules: Map<string, Map<string, unknown>>;
  /** `/api/vcs` + `/api/vcs/branch`; `vcs` = folder → current branch (absent = no git). */
  vcsFetch: ReturnType<typeof vi.fn>;
  vcs: Map<string, string>;
  integrationFetch: ReturnType<typeof vi.fn>;
  /** Jobs API (`/api/experimental/job…`, server 2.4.3): list + cancel. */
  jobFetch: ReturnType<typeof vi.fn>;
  revertFetch: ReturnType<typeof vi.fn>;
  modelList: ReturnType<typeof vi.fn>;
  commandList: ReturnType<typeof vi.fn>;
  agentList: ReturnType<typeof vi.fn>;
  switchAgent: ReturnType<typeof vi.fn>;
  /** git in the workspace (branch pre-creation for worktree chats). */
  gitEnsure: ReturnType<typeof vi.fn>;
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
    .mockResolvedValue(ok({ data: sessionInfo({ id: "ses_new", title: "New" }) }));
  // sendPrompt goes via direct fetch (flat wire shape) – the global
  // fetch is stubbed here; the calls land in the `prompt` spy.
  const prompt = vi.fn(
    async (_input?: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ data: { id: "adm_1", sessionID: "ses_new" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
  );
  // Form endpoints (server 2.3.2, listPendingQuestions/answerForm): GET
  // returns 404 by default (older server → fallback to the legacy
  // `question.list` mocks), POST (reply) 204.
  const formFetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (String(init?.method ?? "GET").toUpperCase() === "POST") {
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ _tag: "NotFound", message: "not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" }
    });
  });
  // The compact endpoint also goes via direct fetch (SDK 1.19.6 cannot
  // send a body; the server requires an empty `{}`) – the calls land in
  // the `compact` spy.
  const compact = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(
        JSON.stringify({ data: { id: "msg_c1", sessionID: "ses_new", type: "compaction" } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
  );
  // Catalog endpoints (server 2.3.x, direct fetch): skills and MCP.
  const catalog = vi.fn(async (url: string, _init?: RequestInit) => {
    const data = /\/api\/skill/.test(url)
      ? [
          {
            id: "review-pr",
            name: "review-pr",
            description: "Review PRs",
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
  // Rewind (server 2.3.2): stage returns a flat `{ data }` body.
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
  // Session rename/delete (PATCH/DELETE /api/session/{id}, server 2.3.2).
  const sessionMutate = vi.fn(
    async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 })
  );
  const integrationFetch = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          data: [
            { id: "zeta", name: "Zeta", methods: [{ type: "key" }], connections: [] },
            { id: "openai", name: "OpenAI", methods: [{ type: "key" }], connections: [] }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
  );
  const inboxFetch = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "DELETE"
      ? new Response(null, { status: 204 })
      : new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
  );
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" }
    });
  const worktrees: string[] = ["/w/proj"];
  const worktreeFetch = vi.fn(async (url: string, init?: RequestInit) => {
    // Live 2.4.3: both routes answer without a `data` envelope.
    if (url.includes("/api/location")) return json({ project: { id: "prj_1" } });
    const method = String(init?.method ?? "GET").toUpperCase();
    if (method === "GET") return json(worktrees.map((directory) => ({ directory })));
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    if (method === "POST") {
      const directory = `/data/opencode/worktree/prj_1/${String(body.name)}`;
      worktrees.push(directory);
      return json({ directory });
    }
    const i = worktrees.indexOf(String(body.directory));
    if (i >= 0) worktrees.splice(i, 1);
    return new Response(null, { status: 204 });
  });
  const vcs = new Map<string, string>([["/w/proj", "main"]]);
  const vcsFetch = vi.fn(async (url: string) => {
    const dir = new URL(url).searchParams.get("location[directory]") ?? "";
    if (/\/api\/vcs\/branch/.test(url)) {
      return json({ location: { directory: dir }, data: vcs.has(dir) ? ["main", "feat"] : [] });
    }
    const current = vcs.get(dir);
    return json({
      location: { directory: dir },
      data: current ? { provider: "git", branch: { current, default: "main" } } : { branch: {} }
    });
  });
  const rules = new Map<string, Map<string, unknown>>();
  const rulesFetch = vi.fn(async (url: string, init?: RequestInit) => {
    const m = /\/session\/([^/]+)\/instructions\/entries(?:\/([^/?]+))?/.exec(url);
    const sid = decodeURIComponent(m?.[1] ?? "");
    const key = m?.[2] === undefined ? undefined : decodeURIComponent(m[2]);
    const entries = rules.get(sid) ?? new Map<string, unknown>();
    rules.set(sid, entries);
    const method = String(init?.method ?? "GET").toUpperCase();
    if (method === "GET") {
      return json({ data: [...entries].map(([k, value]) => ({ key: k, value })) });
    }
    if (key === undefined) return json({ _tag: "BadRequest" }, 400);
    if (method === "PUT") {
      entries.set(key, (JSON.parse(String(init?.body ?? "{}")) as { value: unknown }).value);
    } else entries.delete(key);
    return new Response(null, { status: 204 });
  });
  const backgroundFetch = vi.fn(
    async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 })
  );
  const forkFetch = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(
        JSON.stringify({ data: sessionInfo({ id: "ses_fork", title: "x (fork #1)" }) }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" }
        }
      )
  );
  const jobFetch = vi.fn(async (url: string, _init?: RequestInit) =>
    /\/cancel$/.test(url)
      ? new Response(null, { status: 204 })
      : new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
  );
  // git in the workspace for worktree chats (branch pre-creation);
  // undefined by default (no git → detached start).
  const gitEnsure = vi.fn(async (_repoDir: string, _name: string) => undefined);
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = String(init?.method ?? "GET").toUpperCase();
    if (/\/api\/experimental\/job/.test(url)) return jobFetch(url, init);
    // Session list goes via direct GET (SDK 1.19.6 drops `archived`) –
    // route through the `list` spy so its assertions keep their meaning.
    if (method === "GET" && /\/api\/session\?/.test(url)) {
      const q = new URL(url).searchParams;
      const params: Record<string, unknown> = {};
      for (const [k, v] of q) params[k] = k === "limit" ? Number(v) : v;
      const result = (await list(params, {})) as {
        data?: unknown;
        error?: unknown;
        response?: { status?: number } | null;
      };
      const failed = result.error !== undefined;
      return new Response(JSON.stringify(failed ? result.error : (result.data ?? null)), {
        status: failed ? (result.response?.status ?? 500) : 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    // Permission reply (server 2.4.x: direct POST with `decision`) → map
    // onto the existing spy so expectations stay the same.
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
    if (/\/api\/session\/[^/]+\/fork$/.test(url)) return forkFetch(url, init);
    if (/\/api\/session\/[^/]+\/background$/.test(url)) return backgroundFetch(url, init);
    if (/\/api\/session\/[^/]+\/inbox(\/|$)/.test(url)) return inboxFetch(url, init);
    if (/\/instructions\/entries(\/|\?|$)/.test(url)) return rulesFetch(url, init);
    if (/\/api\/(location|worktree)(\?|\/|$)/.test(url)) return worktreeFetch(url, init);
    if (/\/api\/vcs(\?|\/|$)/.test(url)) return vcsFetch(url);
    if (/\/api\/integration(\?|\/|$)/.test(url)) return integrationFetch(url, init);
    if (/\/api\/experimental\/session\/[^/]+\/export$/.test(url)) {
      return new Response(
        JSON.stringify({
          data: {
            info: sessionInfo({ title: "My chat" }),
            messages: [{ id: "msg_u", time: { created: 1 }, type: "user", text: "Hi there" }]
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if ((method === "PATCH" || method === "DELETE") && /\/api\/session\/ses/.test(url)) {
      return sessionMutate(url, init);
    }
    if (/\/api\/(skill|mcp)|\/api\/experimental\/mcp\//.test(url)) return catalog(url, init);
    if (/\/form(\/|$)/.test(url)) return formFetch(input, init);
    if (/\/compact(\/|$)/.test(url)) return compact(input, init);
    // createSession goes via direct fetch (the SDK drops empty bodies) –
    // route through the `create` spy so the existing assertions on
    // `h.create` stay valid.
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
          template: "Initialize the project.",
          description: "Initializes the project."
        },
        { name: "review", template: "Review the code." }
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
          description: "Builds and modifies code."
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
    forkFetch,
    backgroundFetch,
    inboxFetch,
    worktreeFetch,
    worktrees,
    rulesFetch,
    rules,
    vcsFetch,
    vcs,
    integrationFetch,
    jobFetch,
    revertFetch,
    modelList,
    commandList,
    agentList,
    switchAgent,
    gitEnsure,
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
    catalogRefreshDelayMs: options.catalogRefreshDelayMs,
    ensureBranch: h.gitEnsure
  });
  return { controller, statuses, notified, log };
}

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Gives the event loop time so async parts (stream, refreshes) arrive. */
async function settle(n = 4): Promise<void> {
  for (let i = 0; i < n; i++) await tick();
}

/** `settle()` for fake-timer tests: flushes microtasks without real time. */
async function settleFake(n = 8): Promise<void> {
  for (let i = 0; i < n; i++) await vi.advanceTimersByTimeAsync(0);
}

async function connect(c: ControllerSetup): Promise<void> {
  await c.controller.reconnect();
  await settle();
}

/** First argument of the i-th mock call (undefined if not called). */
function argOf(fn: ReturnType<typeof vi.fn>, i = 0): unknown {
  const calls = fn.mock.calls[i];
  return calls ? calls[0] : undefined;
}

/** JSON body of the i-th prompt POST call (fetch spy from the harness). */
function promptBodyOf(fn: ReturnType<typeof vi.fn>, i = 0): Record<string, unknown> {
  const call = fn.mock.calls[i] as [string, RequestInit | undefined] | undefined;
  return JSON.parse(String(call?.[1]?.body)) as Record<string, unknown>;
}

/** URL of the i-th prompt POST call (fetch spy from the harness). */
function promptUrlOf(fn: ReturnType<typeof vi.fn>, i = 0): string | undefined {
  const call = fn.mock.calls[i] as [string] | undefined;
  return call?.[0];
}

afterEach(() => vi.unstubAllGlobals());

/** Connected + prompt sent (active session "ses_new"); webview registered. */
async function sendInConnected(c: ControllerSetup, text = "Hello world"): Promise<FakeWebview> {
  await connect(c);
  const wv = makeWebview();
  c.controller.registerWebview(wv.wv);
  await c.controller.send(text, [], wv.wv);
  return wv;
}

// ---------------------------------------------------------------------------

describe("ChatController: Setup", () => {
  it("reports no-models when the server delivers no models, and clears it again", async () => {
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

  it("sends the setup state in the snapshot and forwards actions", async () => {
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

describe("ChatController: Connection", () => {
  it("Ping ok -> connected, stream open, models and sessions loaded", async () => {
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

  it("wrong password -> auth-error, stream is not opened", async () => {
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

  it("server unreachable -> unreachable", async () => {
    const h = makeHarness();
    h.list.mockRejectedValue(new Error("fetch failed"));
    const c = makeController(h);
    await c.controller.reconnect();
    await settle();
    expect(c.controller.getStatus()).toBe("unreachable");
    expect(h.subscribeCalls.length).toBe(0);
  });
});

describe("ChatController: Send / Stop / Retry", () => {
  it("send creates the session (with workspace) and transmits the prompt", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await c.controller.send("Hello world", []);
    expect(h.create).toHaveBeenCalledTimes(1);
    const createArg = argOf(h.create) as { location?: { directory?: string } };
    expect(createArg.location?.directory).toBe("/w/proj");
    expect(h.prompt).toHaveBeenCalledTimes(1);
    expect(promptUrlOf(h.prompt)).toBe("http://127.0.0.1:4096/api/session/ses_new/prompt");
    expect(promptBodyOf(h.prompt)).toEqual({ text: "Hello world" });
    expect(h.memento.map.get("opencodeChat.activeSession")).toBe("ses_new");
    expect(wv.last("sessionList")).toMatchObject({ type: "sessionList", activeID: "ses_new" });
    expect(wv.last("attachments")).toMatchObject({
      type: "attachments",
      sessionID: "ses_new",
      attachments: []
    });
  });

  it("consumes the composer chips after a successful send", async () => {
    // Regression: if the chip stuck around after sending, an empty
    // Enter would resend the same attachments.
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
    await c.controller.send("Glance", [chip]);
    expect(h.prompt).toHaveBeenCalledTimes(1);
    expect(wv.last("attachments")).toMatchObject({
      type: "attachments",
      sessionID: "ses_new",
      attachments: []
    });
  });

  it("workspace context is set as a preamble before the input", async () => {
    const h = makeHarness({ includeWorkspace: true });
    const c = makeController(h);
    await sendInConnected(c, "Hello");
    const text = promptBodyOf(h.prompt).text as string;
    expect(text).toContain("proj (/w/proj)");
    expect(text).toContain("Hello");
  });

  it("send without a connection blocks and notifies", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await c.controller.send("Hello", []);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.prompt).not.toHaveBeenCalled();
    expect(c.notified.length).toBe(1);
    expect(c.notified[0]?.kind).toBe("error");
  });

  it("send on auth-error blocks and notifies", async () => {
    const h = makeHarness();
    h.list.mockResolvedValue(
      fail(401, { _tag: "UnauthorizedError", message: "Authentication required" })
    );
    const c = makeController(h);
    await c.controller.reconnect();
    await settle();
    await c.controller.send("Hello", []);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.prompt).not.toHaveBeenCalled();
    expect(c.notified[0]?.kind).toBe("error");
  });

  it("stop interrupts the active session", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c);
    await c.controller.stop();
    expect(h.interrupt).toHaveBeenCalledTimes(1);
    const arg = argOf(h.interrupt) as { sessionID: string };
    expect(arg.sessionID).toBe("ses_new");
  });

  it("compact compacts the session and reloads the history", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    const messagesBefore = h.messages.mock.calls.length;
    await c.controller.compact();
    expect(h.compact).toHaveBeenCalledTimes(1);
    // Direct POST with an empty JSON body (the server rejects a
    // POST without body) to the correct session.
    expect(promptUrlOf(h.compact)).toBe("http://127.0.0.1:4096/api/session/ses_new/compact");
    const compactCall = h.compact.mock.calls[0] as [string, RequestInit | undefined];
    expect(JSON.parse(String(compactCall[1]?.body))).toEqual({});
    // History is reloaded after the call and a fresh chatState is sent.
    expect(h.messages.mock.calls.length).toBeGreaterThan(messagesBefore);
    expect(c.notified.some((n) => n.kind === "info")).toBe(true);
    const st = wv.last("chatState");
    expect(st).toMatchObject({ type: "chatState", sessionID: "ses_new" });
    if (st && st.type === "chatState") {
      expect(st.usage).toBeDefined();
    }
  });

  it("delivery type: queue/steer go along as delivery, interrupt stops first", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c);
    h.queue.push(ev("session.status", { sessionID: "ses_new", status: { type: "busy" } }));
    await settle();
    await c.controller.send("later please", [], undefined, "queue");
    expect(promptBodyOf(h.prompt, 1)).toEqual({ text: "later please", delivery: "queue" });
    await c.controller.send("now", [], undefined, "steer");
    expect(promptBodyOf(h.prompt, 2)).toEqual({ text: "now", delivery: "steer" });
    h.interrupt.mockClear();
    await c.controller.send("start over", [], undefined, "interrupt");
    expect(h.interrupt).toHaveBeenCalledWith({ sessionID: "ses_new" }, expect.anything());
    expect(promptBodyOf(h.prompt, 3)).toEqual({ text: "start over" });
  });

  it("compact on a busy session is rejected (no server call)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c);
    h.queue.push(ev("session.status", { sessionID: "ses_new", status: { type: "busy" } }));
    await settle();
    await c.controller.compact();
    expect(h.compact).not.toHaveBeenCalled();
    expect(c.notified.some((n) => n.kind === "error")).toBe(true);
  });

  it("compact errors are notified as errors", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c);
    h.compact.mockImplementation(
      async () =>
        new Response(JSON.stringify({ _tag: "ConflictError", message: "Session active" }), {
          status: 409,
          headers: { "Content-Type": "application/json" }
        })
    );
    await c.controller.compact();
    expect(c.notified.some((n) => n.kind === "error")).toBe(true);
  });

  it("retry resends the last user prompt", async () => {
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
        item: { type: "user", payload: { text: "Hello world" }, delivery: "steer" }
      }
    } as unknown as V2Event);
    await settle();
    await c.controller.retry();
    expect(h.prompt).toHaveBeenCalledTimes(2);
    expect(promptUrlOf(h.prompt, 1)).toBe("http://127.0.0.1:4096/api/session/ses_new/prompt");
    expect(promptBodyOf(h.prompt, 1).text).toBe("Hello world");
  });

  it("retry without a user message reports an error", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    await c.controller.retry();
    expect(h.prompt).not.toHaveBeenCalled();
    expect(c.notified.length).toBe(1);
    expect(c.notified[0]?.kind).toBe("error");
  });
});

describe("ChatController: Follow-up Suggestion Timeout", () => {
  afterEach(() => vi.useRealTimers());

  it("abandons the scratch session when the reply does not arrive within the timeout", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    // Enable the feature (harness default: off).
    vi.mocked(h.config.get).mockImplementation(async () => ({
      baseUrl: "http://127.0.0.1:4096",
      password: "pw",
      timeoutMs: 2000,
      defaultModel: "",
      includeWorkspace: false,
      autoStartServer: false,
      serverCommand: "opencode",
      followUpSuggestions: true,
      followUpSuggestionsModel: ""
    }));
    // Separate ids for the user session and the suggestion scratch.
    let created = 0;
    h.create.mockImplementation(async () => {
      created += 1;
      return ok({ data: sessionInfo({ id: created === 1 ? "ses_chat" : `ses_sug${created}` }) });
    });
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await c.controller.reconnect();
    await settleFake();
    await c.controller.send("Fix the bug", [], wv.wv);
    await settleFake();
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.prompt).toHaveBeenCalledTimes(1);

    // The server echoes the user message; the turn ends with a final text.
    h.queue.push(
      ev("session.inbox.enqueued", {
        inboxID: "msg_u1",
        sessionID: "ses_chat",
        item: { type: "user", payload: { text: "Fix the bug" } }
      })
    );
    const msg = "msg_a1";
    h.queue.push(
      ev("session.step.started", {
        sessionID: "ses_chat",
        assistantMessageID: msg,
        agent: "build",
        started: 10
      })
    );
    h.queue.push(
      ev("session.text.started", { sessionID: "ses_chat", assistantMessageID: msg, ordinal: 0 })
    );
    h.queue.push(
      ev("session.text.ended", {
        sessionID: "ses_chat",
        assistantMessageID: msg,
        ordinal: 0,
        text: "Fixed the bug."
      })
    );
    h.queue.push(ev("session.execution.succeeded", { sessionID: "ses_chat" }));
    await settleFake();

    // The scratch session is created with the `title` agent and prompted;
    // its reply never arrives.
    expect(h.create).toHaveBeenCalledTimes(2);
    expect((argOf(h.create, 1) as { agent?: string }).agent).toBe("title");
    expect(promptUrlOf(h.prompt, 1)).toBe("http://127.0.0.1:4096/api/session/ses_sug2/prompt");
    // Session deletes issued so far (send() also PATCHes session rules, so
    // filter by method).
    const deleteCalls = (): Array<string | undefined> =>
      h.sessionMutate.mock.calls
        .filter((call) => call[1]?.method === "DELETE")
        .map((call) => call[0]);
    expect(h.interrupt).not.toHaveBeenCalled();
    expect(deleteCalls()).toHaveLength(0);
    expect(wv.last("suggestion")).toBeUndefined();

    // Advance the clock past the suggestion timeout (SUGGESTION_TIMEOUT_MS).
    await vi.advanceTimersByTimeAsync(61_000);
    await settleFake();

    // The run timed out: the scratch is interrupted and deleted, and no
    // suggestion is broadcast.
    expect(c.log).toContain("Follow-up suggestion for ses_chat timed out");
    expect(h.interrupt).toHaveBeenCalledTimes(1);
    expect(argOf(h.interrupt)).toEqual({ sessionID: "ses_sug2" });
    expect(deleteCalls()).toEqual(["http://127.0.0.1:4096/api/session/ses_sug2"]);
    expect(wv.last("suggestion")).toBeUndefined();

    // A later idle of the target session still starts a fresh suggestion
    // (the timed-out run was cleaned up, no stale run blocks it).
    const msg2 = "msg_a2";
    h.queue.push(
      ev("session.text.started", { sessionID: "ses_chat", assistantMessageID: msg2, ordinal: 0 })
    );
    h.queue.push(
      ev("session.text.ended", {
        sessionID: "ses_chat",
        assistantMessageID: msg2,
        ordinal: 0,
        text: "Second reply."
      })
    );
    h.queue.push(ev("session.execution.succeeded", { sessionID: "ses_chat" }));
    await settleFake();
    expect(h.create).toHaveBeenCalledTimes(3);
    expect((argOf(h.create, 2) as { agent?: string }).agent).toBe("title");

    vi.useRealTimers();
    c.controller.dispose();
  });
});

describe("ChatController: Live-Events", () => {
  it("forwards text deltas of the active session to the webview", async () => {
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
        item: { type: "user", payload: { text: "Hello world" }, delivery: "steer" }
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

  it("busy status changes emit busyChanged", async () => {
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

describe("ChatController: Permissions and Questions", () => {
  it("permission card appears and disappears after the answer", async () => {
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

  it("question is answered via the server API", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("question.v2.asked", {
        id: "q1",
        sessionID: "ses_new",
        questions: [
          {
            header: "Color",
            question: "Which color?",
            options: [{ label: "Red", description: "" }],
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
      question: { id: "q1", questions: [{ header: "Color", question: "Which color?" }] }
    });
    await c.controller.answerQuestion("ses_new", "q1", [["Red"]]);
    expect(h.questionReply).toHaveBeenCalledTimes(1);
    const arg = argOf(h.questionReply) as {
      sessionID: string;
      requestID: string;
      questionV2Reply: { answers: string[][] };
    };
    expect(arg.questionV2Reply.answers).toEqual([["Red"]]);
    expect(wv.last("questionResolved")).toMatchObject({
      type: "questionResolved",
      requestID: "q1"
    });
  });

  it("answers question forms (server 2.3.2) via the form endpoint", async () => {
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
              title: "Color",
              description: "Which color?",
              type: "string",
              options: [{ value: "Red", label: "Red", description: "" }],
              custom: true
            },
            {
              key: "q1",
              title: "Size",
              description: "Multiple possible.",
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
    await c.controller.answerQuestion("ses_new", "frm_1", [["Red"], ["A", "B"]]);
    expect(h.questionReply).not.toHaveBeenCalled();
    expect(h.formFetch).toHaveBeenCalledTimes(1);
    const [url, init] = h.formFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:4096/api/session/ses_new/form/frm_1/reply");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ answer: { q0: "Red", q1: ["A", "B"] } });
    expect(wv.last("questionResolved")).toMatchObject({
      type: "questionResolved",
      requestID: "frm_1"
    });
  });

  it("openSession restores pending requests from the server", async () => {
    // Regression: after a reconnect, question.v2.asked events were not
    // resent; the session stayed "busy" without any card coming.
    const h = makeHarness();
    h.questionList.mockResolvedValue(
      ok({
        data: [
          {
            id: "q1",
            sessionID: "ses_new",
            questions: [
              {
                header: "Color",
                question: "Which?",
                options: [{ label: "Red", description: "" }],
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
              header: "Color",
              question: "Which?",
              options: [{ label: "Red", description: "" }],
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

  it("keeps local cards on a fetch error", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("question.v2.asked", {
        id: "q1",
        sessionID: "ses_new",
        questions: [
          { header: "Color", question: "Which?", options: [{ label: "Red", description: "" }] }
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

  it("fetches pending requests via the stuck-check when busy without cards", async () => {
    const h = makeHarness();
    h.questionList.mockResolvedValue(
      ok({
        data: [
          {
            id: "q1",
            sessionID: "ses_new",
            questions: [{ header: "Color", question: "Which?", options: [], custom: true }]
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
            { header: "Color", question: "Which?", options: [], multiple: false, custom: true }
          ]
        }
      ]);
    }
  });
});

describe("ChatController: Webview Handshake and Messages", () => {
  it("sends the full snapshot on registration and on ready", async () => {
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

  it("delivers focusInput exactly once to the next webview", () => {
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

  it("newSession clears the active session", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "newSession" });
    await settle();
    expect(h.memento.map.get("opencodeChat.activeSession")).toBeNull();
    expect(wv.last("chatState")).toMatchObject({ type: "chatState", sessionID: "" });
  });

  it("renameSession: the server title appears in the session list", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    // The server delivers the new title after the PATCH.
    h.list.mockResolvedValue(ok({ data: [sessionInfo({ id: "ses_a", title: "My title" })] }));
    wv.send({ type: "renameSession", sessionID: "ses_a", title: "My title" });
    await settle();
    const sl = wv.last("sessionList");
    expect(sl && sl.type === "sessionList" ? sl.sessions.map((s) => s.title) : []).toContain(
      "My title"
    );
    expect(h.titles.titleOf("ses_a")).toBeUndefined();
  });

  it("searchSessions passes the search term to the server", async () => {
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

  it("chat list is restricted to the project folder by default", async () => {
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

  it("setSessionScope 'all' loads without a filter and is stored", async () => {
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
    // A new controller takes over the stored scope.
    const c2 = makeController(h);
    await connect(c2);
    await settle();
    expect((h.list.mock.calls.at(-1)?.[0] as Record<string, unknown>).directory).toBeUndefined();
    // Back to project: the key is removed.
    await c2.controller.setSessionScope("project");
    expect(h.memento.map.has("opencodeChat.sessionScope")).toBe(false);
    expect(h.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ directory: "/w/proj" }),
      expect.anything()
    );
  });

  it("without a workspace folder: all chats, no toggle", async () => {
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

  it("stop message from the webview interrupts", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "stop" });
    await settle();
    expect(h.interrupt).toHaveBeenCalledTimes(1);
  });

  it("compactSession message from the webview compacts", async () => {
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

  it("compactionEnded reloads the history (async server summary)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    const callsBefore = h.messages.mock.calls.length;
    h.queue.push(ev("session.next.compaction.ended", { sessionID: "ses_new", timestamp: 500 }));
    await settle(8);
    // The server rewrote the history – the extension reloads it
    // and sends a fresh chatState.
    expect(h.messages.mock.calls.length).toBeGreaterThan(callsBefore);
    const st = wv.last("chatState");
    expect(st).toMatchObject({ type: "chatState", sessionID: "ses_new" });
  });

  it("ignores unknown and malformed messages", async () => {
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

describe("ChatController: Models", () => {
  it("selectModel stores the selection and broadcasts it", async () => {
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

  it("selectModel switches the model of the active session", async () => {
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

describe("ChatController: Permission Modes", () => {
  it("chatState contains the permission mode (default: ask)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    const cs = wv.last("chatState");
    expect(cs).toBeDefined();
    if (cs && cs.type === "chatState") {
      expect(cs.permissionMode).toBe("ask");
    }
  });

  it("setPermissionMode from the webview stores the mode (chatState confirmation)", async () => {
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

  it("bypass asks beforehand; declining leaves the mode unchanged", async () => {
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

  it("bypass active after confirmation; re-selecting does not ask again", async () => {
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

  it("auto does not ask", async () => {
    const h = makeHarness();
    const confirm = vi.fn(async () => false);
    h.actions.confirmBypassMode = confirm;
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("last explicitly chosen mode is persisted to workspace state", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    expect(h.memento.map.get("opencodeChat.lastPermissionMode")).toBe("auto");
  });

  it("empty chat defaults to the last explicitly chosen mode", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    await c.controller.openSession(null, wv.wv);
    const cs = wv.last("chatState");
    expect(cs && cs.type === "chatState" ? cs.permissionMode : undefined).toBe("auto");
  });

  it("new session inherits the persisted last mode (controller restart)", async () => {
    const h = makeHarness();
    h.memento.map.set("opencodeChat.lastPermissionMode", "bypass");
    const c = makeController(h);
    const wv = await sendInConnected(c);
    const cs = wv.last("chatState");
    expect(cs && cs.type === "chatState" ? cs.permissionMode : undefined).toBe("bypass");
  });

  it("mode auto approves file permissions automatically (reply once)", async () => {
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
    // The card appears as autoApproved …
    const req = wv.last("permissionRequested");
    if (req && req.type === "permissionRequested") {
      expect(req.permission.autoApproved).toBe(true);
    }
    // … and is resolved locally immediately (server echo independent of that).
    expect(wv.last("permissionResolved")).toMatchObject({
      type: "permissionResolved",
      sessionID: "ses_new",
      requestID: "perm1",
      reply: "once"
    });
  });

  it("mode bypass also approves non-file permissions", async () => {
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

  it("mode auto leaves other actions (e.g. bash) with the user", async () => {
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

  it("mode ask (default) approves nothing automatically", async () => {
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

  it("mode change auto-approves already open cards", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    // First in ask: the card stays open, no reply goes out.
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
    // Switch to bypass → the open card is released immediately.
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

  it("a failed auto-approval makes the card operable again", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    h.permissionReply.mockRejectedValueOnce(
      fail(404, { _tag: "NotFoundError", message: "expired" })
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
    // The card stays, but without the autoApproved marker.
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.permissions.length).toBe(1);
      expect(cs.permissions[0]!.id).toBe("perm6");
      expect(cs.permissions[0]!.autoApproved).toBeUndefined();
    }
    expect(c.log.some((l) => l.includes("Auto-approval failed"))).toBe(true);
  });

  it("agentSwitched event maintains the session list (foreign session: no chat broadcast)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    // The session does NOT belong to the webview (it sits on ses_new):
    // for foreign sessions only the list changes, the chatState broadcast
    // (mode pill) only goes to the webviews of the affected session.
    h.queue.push(ev("session.next.agent.switched", { sessionID: "ses_a", agent: "plan" }));
    await settle();
    const sl = wv.last("sessionList");
    expect(sl).toBeDefined();
    if (sl && sl.type === "sessionList") {
      const sesA = sl.sessions.find((s) => s.id === "ses_a");
      expect(sesA?.agent).toBe("plan");
    }
  });

  it("agent.updated is ignored (no agent menu anymore)", async () => {
    const h = makeHarness();
    const c = makeController(h, { catalogRefreshDelayMs: 20 });
    c.controller.registerWebview(makeWebview().wv);
    await connect(c);
    // Connect now only loads models and commands – no agents.
    expect(h.modelList).toHaveBeenCalledTimes(1);
    expect(h.commandList).toHaveBeenCalledTimes(1);
    expect(h.agentList).not.toHaveBeenCalled();
    h.queue.push(ev("agent.updated", {}));
    await tick(80);
    // No re-fetch, no broadcast.
    expect(h.agentList).not.toHaveBeenCalled();
  });
});

describe("ChatController: Plan Mode", () => {
  /** Harness whose session list contains ses_new with agent "build". */
  function harnessWithNewSession(): Harness {
    const h = makeHarness();
    h.list.mockResolvedValue(
      ok({
        data: [sessionInfo(), sessionInfo({ id: "ses_new", title: "New", agent: "build" })],
        cursor: undefined
      })
    );
    return h;
  }

  it("enterPlan switches the session to the plan agent", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "enterPlan" });
    await settle();
    expect(h.switchAgent).toHaveBeenCalledTimes(1);
    expect(argOf(h.switchAgent)).toEqual({ sessionID: "ses_new", agent: "plan" });
  });

  it("enterPlan is a no-op while the plan agent is active", async () => {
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

  it("agent switch reaches the webview in chatState (agent: plan)", async () => {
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

  it("mode selection leaves the plan agent (return to the remembered agent)", async () => {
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
    // Back to a working mode: the remembered agent ("build") comes back.
    wv.send({ type: "setPermissionMode", mode: "auto" });
    await settle();
    expect(h.switchAgent).toHaveBeenCalledTimes(2);
    expect(argOf(h.switchAgent, 1)).toEqual({ sessionID: "ses_new", agent: "build" });
  });

  it("without a remembered agent, the plan exit goes to build", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    // Plan entered via TUI (no enterPlan from the webview, no memo entry).
    h.queue.push(
      ev("session.next.agent.switched", { sessionID: "ses_new", agent: "plan" }, "evt_plan4")
    );
    await settle();
    wv.send({ type: "setPermissionMode", mode: "bypass" });
    await settle();
    expect(h.switchAgent).toHaveBeenCalledTimes(1);
    expect(argOf(h.switchAgent)).toEqual({ sessionID: "ses_new", agent: "build" });
  });

  it("enterPlan updates the webview immediately (optimistic, without server echo)", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "enterPlan" });
    await settle(1);
    // The server echo (message-scoped) only arrives with the next
    // message – the chatState must still show the switch immediately.
    const cs = wv.last("chatState");
    expect(cs?.type).toBe("chatState");
    if (cs && cs.type === "chatState") expect(cs.agent).toBe("plan");
  });

  it("enterPlan rolls back on a server error and reports it", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.switchAgent.mockRejectedValueOnce(new Error("plan agent missing"));
    wv.send({ type: "enterPlan" });
    await settle();
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") expect(cs.agent).toBe("build");
    expect(c.notified.some((n) => n.kind === "error")).toBe(true);
  });

  it("mode selection moves the pill back from the plan agent immediately (no server echo)", async () => {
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

  it("enterPlan in an empty chat remembers the plan and creates the session on plan", async () => {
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
    await c.controller.send("Hello", [], wv.wv);
    await settle();
    expect(argOf(h.create, 0)).toMatchObject({ agent: "plan" });
  });

  it("a working mode in an empty chat clears the remembered plan", async () => {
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
    await c.controller.send("Hello", [], wv.wv);
    await settle();
    const body = argOf(h.create, 0) as Record<string, unknown>;
    expect(body.agent).toBeUndefined();
    // The chosen mode applies to the new session.
    cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.sessionID).toBe("ses_new");
      expect(cs.permissionMode).toBe("auto");
    }
  });

  it("the mode chosen in an empty chat applies to the next session", async () => {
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
    await c.controller.send("Hello", [], wv.wv);
    await settle();
    cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.sessionID).toBe("ses_new");
      expect(cs.permissionMode).toBe("bypass");
    }
  });

  it("switching to an existing session clears the remembered plan", async () => {
    const h = harnessWithNewSession();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    wv.send({ type: "enterPlan" });
    await settle(1);
    wv.send({ type: "switchSession", sessionID: "ses_a" });
    await settle();
    // Back in the empty chat: the plan is no longer remembered.
    wv.send({ type: "newSession" });
    await settle(1);
    const cs = wv.last("chatState");
    if (cs && cs.type === "chatState") {
      expect(cs.sessionID).toBe("");
      expect(cs.agent).toBeUndefined();
    }
  });
});

describe("ChatController: Slash Commands", () => {
  it("loads the commands after connecting and shares them", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    expect(h.commandList).toHaveBeenCalledTimes(1);
    expect(argOf(h.commandList)).toEqual({ location: { directory: "/w/proj" } });
    expect(wv.last("commands")).toEqual({
      type: "commands",
      commands: [{ name: "init", description: "Initializes the project." }, { name: "review" }]
    });
  });

  it("runCommand posts { name, text } to the command endpoint and consumes the chips", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    // Attach a chip to the active session (the webview is bound to ses_new).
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

    await c.controller.runCommand("review", "focus on tests", wv.wv);
    expect(h.prompt).toHaveBeenCalledTimes(2);
    expect(promptUrlOf(h.prompt, 1)).toBe("http://127.0.0.1:4096/api/session/ses_new/command");
    expect(promptBodyOf(h.prompt, 1)).toEqual({ name: "review", text: "focus on tests" });
    att = wv.last("attachments");
    expect(att).toMatchObject({
      type: "attachments",
      sessionID: "ses_new",
      attachments: []
    });
  });

  it("runCommand without an active session creates one with a location", async () => {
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

  it("runCommand message from the webview is decoded and executed", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "runCommand", name: "review", text: "focus on tests" });
    await settle();
    expect(h.prompt).toHaveBeenCalledTimes(2);
    expect(promptUrlOf(h.prompt, 1)).toBe("http://127.0.0.1:4096/api/session/ses_new/command");
    expect(promptBodyOf(h.prompt, 1)).toEqual({ name: "review", text: "focus on tests" });
  });

  it("runCommand without a connection blocks and notifies", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await c.controller.runCommand("init", undefined);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.prompt).not.toHaveBeenCalled();
    expect(c.notified.length).toBe(1);
    expect(c.notified[0]?.kind).toBe("error");
  });
});

describe("ChatController: Per-Webview Isolation", () => {
  it("two webviews send in parallel to their own sessions", async () => {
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
    await c.controller.send("First", [], wv1.wv);
    await c.controller.send("Second", [], wv2.wv);
    // Each webview sits exactly on its own session.
    expect(c.controller.webviewSession(wv1.wv)).toBe("ses_A");
    expect(c.controller.webviewSession(wv2.wv)).toBe("ses_B");
    // Per webview: the chatState of its own session.
    expect(wv1.last("chatState")).toMatchObject({ type: "chatState", sessionID: "ses_A" });
    expect(wv2.last("chatState")).toMatchObject({ type: "chatState", sessionID: "ses_B" });
    // Session list per webview with its own active ID.
    const sl1 = wv1.last("sessionList");
    const sl2 = wv2.last("sessionList");
    if (sl1 && sl1.type === "sessionList") expect(sl1.activeID).toBe("ses_A");
    if (sl2 && sl2.type === "sessionList") expect(sl2.activeID).toBe("ses_B");
    // Globally active is the most recently used session.
    expect(c.controller.getActiveSessionID()).toBe("ses_B");
    expect(h.memento.map.get("opencodeChat.activeSession")).toBe("ses_B");
  });

  it("switchSession rebinds only the sending webview", async () => {
    const h = makeHarness();
    h.create.mockResolvedValueOnce(ok({ data: sessionInfo({ id: "ses_A", title: "A" }) }));
    const c = makeController(h);
    await connect(c);
    const wv1 = makeWebview();
    const wv2 = makeWebview();
    c.controller.registerWebview(wv1.wv, null);
    c.controller.registerWebview(wv2.wv, null);
    await c.controller.send("First", [], wv1.wv);
    // The second webview (empty chat) switches to ses_a; wv1 stays on ses_A.
    wv2.send({ type: "switchSession", sessionID: "ses_a" });
    await settle();
    expect(c.controller.webviewSession(wv1.wv)).toBe("ses_A");
    expect(c.controller.webviewSession(wv2.wv)).toBe("ses_a");
    expect(c.controller.getActiveSessionID()).toBe("ses_a");
    expect(wv2.last("chatState")).toMatchObject({ type: "chatState", sessionID: "ses_a" });
    expect(wv1.last("chatState")).toMatchObject({ type: "chatState", sessionID: "ses_A" });
  });

  it("openInEditor invokes the action with the bound session", async () => {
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

  it("newChatTab invokes the chat-tab action (without a session switch)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, "ses_a");
    wv.send({ type: "newChatTab" });
    await settle();
    expect(h.actions.openNewChatTab).toHaveBeenCalledTimes(1);
    // The bound session stays untouched.
    expect(c.controller.webviewSession(wv.wv)).toBe("ses_a");
  });

  it("restartServer invokes the server-restart action", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    wv.send({ type: "restartServer" });
    await settle();
    expect(h.actions.restartServer).toHaveBeenCalledTimes(1);
  });

  it("setPassword invokes the password action", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    wv.send({ type: "setPassword" });
    await settle();
    expect(h.actions.requestPasswordChange).toHaveBeenCalledTimes(1);
  });

  it("attachImages and attachLocalFiles attach chips to the empty chat", async () => {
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

  it("loads the history of the bound session after a finished reconnect", async () => {
    // Order on window restore with an external server: the connection
    // (and its history reload) is done before the tab is registered –
    // without the catch-up load, the tab would stay empty.
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    h.messages.mockResolvedValue(
      ok({
        data: [{ id: "msg_1", time: { created: 100 }, text: "Hello", type: "user" }]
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
      expect(st.messages.map((m) => m.text)).toContain("Hello");
    }
  });

  it("chatState carries the session usage (context, token sum, costs)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    await connect(c);
    h.messages.mockResolvedValue(
      ok({
        data: [
          { id: "msg_u1", time: { created: 100 }, text: "Hello", type: "user" },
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
            content: [{ type: "text", id: "p2", text: "Again" }],
            tokens: { input: 1800, output: 200, reasoning: 0 },
            cost: 0.02
          }
        ]
      })
    );
    c.controller.registerWebview(wv.wv, "ses_a");
    await settle(8);
    // Context window of the chosen model (limit.context = 100000).
    wv.send({ type: "selectModel", model: { id: "gpt", providerID: "openai" } });
    await settle(8);
    const st = wv.last("chatState");
    if (!st || st.type !== "chatState") throw new Error("no chatState received");
    // Context = input tokens of the last assistant message; totals run
    // over all messages; costs are summed.
    expect(st.usage).toEqual({
      contextUsed: 1800,
      contextTotal: 100000,
      sessionTokens: 3600,
      sessionCost: expect.any(Number)
    });
    expect(st.usage?.sessionCost).toBeCloseTo(0.03);
  });
});

describe("ChatController: Session Lifecycle and Dispose", () => {
  it("clears the active session on a server-side deletion", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("session.deleted", {
        sessionID: "ses_new",
        info: { id: "ses_new", title: "X", time: { created: 1, updated: 5 }, directory: "/w" }
      })
    );
    await tick(700); // debounce of the list refresh (500 ms)
    expect(h.memento.map.get("opencodeChat.activeSession")).toBeNull();
    expect(wv.last("chatState")).toMatchObject({ type: "chatState", sessionID: "" });
  });

  it("does not connect anymore after dispose", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const before = h.list.mock.calls.length;
    c.controller.dispose();
    await c.controller.reconnect();
    expect(h.list.mock.calls.length).toBe(before);
  });
});

describe("ChatController: Diagnostic Logging", () => {
  it("logged: connection attempt, ping OK, status and stream changes", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    expect(
      c.log.some(
        (l) =>
          l.startsWith("Connecting: http://127.0.0.1:4096 (timeout 2000 ms, ") &&
          l.includes("password: set")
      )
    ).toBe(true);
    expect(c.log.some((l) => l.startsWith("Ping OK in "))).toBe(true);
    expect(c.log).toContain("Status: disconnected -> connecting");
    expect(c.log).toContain("Status: connecting -> connected");
    expect(c.log.some((l) => l.startsWith("Stream state: open"))).toBe(true);
  });

  it("logged: ping failure with code, message, and cause", async () => {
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
          l.startsWith("Ping failed after ") &&
          l.includes("code=unreachable") &&
          l.includes('message="OpenCode-Server nicht erreichbar unter') &&
          l.includes("cause=Error: ECONNREFUSED 127.0.0.1:4096")
      )
    ).toBe(true);
  });

  it("logged: send without a connection is logged as an abort", async () => {
    const h = makeHarness();
    h.list.mockRejectedValue(new Error("fetch failed"));
    const c = makeController(h);
    await c.controller.reconnect();
    await settle();
    await c.controller.send("Hello", []);
    expect(c.log.some((l) => l.startsWith("Send rejected: status=unreachable"))).toBe(true);
  });

  it("logged: successful send (session creation + prompt)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await sendInConnected(c, "Test message");
    expect(c.log.some((l) => l.startsWith("Session created: ses_new"))).toBe(true);
    expect(
      c.log.some((l) => l.startsWith("Prompt sent: session=ses_new, chars=12, attachments=0"))
    ).toBe(true);
  });

  it("logged: send failure with cause", async () => {
    const h = makeHarness();
    h.create.mockRejectedValue(
      Object.assign(new Error("boom create"), { cause: new Error("ECONNRESET") })
    );
    const c = makeController(h);
    await connect(c);
    await c.controller.send("Hello", []);
    expect(
      c.log.some(
        (l) => l.startsWith("Send failed: boom create") && l.includes("cause=Error: ECONNRESET")
      )
    ).toBe(true);
  });

  it("logged: webview ready and webview error", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    wv.send({ type: "ready" });
    wv.send({ type: "webviewError", message: "Uncaught TypeError: x is not a function" });
    await settle();
    expect(c.log.some((l) => l.startsWith("Webview ready (current status: "))).toBe(true);
    expect(c.log).toContain("Webview error: Uncaught TypeError: x is not a function");
  });

  it("logged: unknown event type appears in the log exactly once", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    h.queue.push(ev("project.updated", { id: "p1" }));
    h.queue.push(ev("project.updated", { id: "p1" }));
    await settle();
    expect(c.log.filter((l) => l.startsWith("Unknown event type"))).toEqual([
      "Unknown event type (reported once): project.updated"
    ]);
  });
});

describe("ChatController: Panel Tabs", () => {
  it("seeds the tab strip with the last active session", () => {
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

  it("newChatTab from the panel creates a tab, from the editor a VS Code tab", async () => {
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
    await settle(); // safeRun runs via a microtask
    expect(h.actions.openNewChatTab).toHaveBeenCalledTimes(1);
    expect(editor.count("chatTabs")).toBe(0);
  });

  it("createPanelTab: new tab or activate the existing tab of the session", () => {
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

    // Second empty tab, then the same session again: no duplicate.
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

  it("selectChatTab and closeChatTab switch and close tabs", () => {
    const h = makeHarness();
    const c = makeController(h);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    c.controller.createPanelTab("ses_a");
    c.controller.createPanelTab(null); // tab-3 empty, active

    panel.send({ type: "selectChatTab", id: "tab-2" });
    expect(c.controller.getActiveSessionID()).toBe("ses_a");
    expect(c.controller.webviewSession(panel.wv)).toBe("ses_a");

    // Close the active tab: the neighbor (right, else last) becomes active.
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

  it("the last tab is replaced by a new, empty tab", () => {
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

  it("persists the tab state and restores it on restart", () => {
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
    // The tab counter continues.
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

  it("promotes the empty tab to a new server session on send", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    await c.controller.send("Hello", [], panel.wv);
    expect(panel.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [{ id: "tab-1", sessionID: "ses_new" }],
      activeId: "tab-1"
    });
    expect(c.controller.webviewSession(panel.wv)).toBe("ses_new");
    expect(c.controller.getActiveSessionID()).toBe("ses_new");
  });

  it("closes the active panel tab on a server-side session deletion", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    c.controller.createPanelTab("ses_a"); // tab-2, active
    h.queue.push(ev("session.deleted", { sessionID: "ses_a" }));
    await tick(700); // debounce of the list refresh
    expect(panel.last("chatTabs")).toEqual({
      type: "chatTabs",
      tabs: [{ id: "tab-1", sessionID: null }],
      activeId: "tab-1"
    });
    expect(c.controller.getActiveSessionID()).toBeNull();
    expect(c.controller.webviewSession(panel.wv)).toBeNull();
  });

  it("turns background tabs of a deleted session into empty tabs", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const panel = makeWebview();
    c.controller.registerWebview(panel.wv, undefined, "panel");
    c.controller.createPanelTab("ses_a"); // tab-2
    c.controller.createPanelTab("ses_b"); // tab-3, active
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

  it("sends chatTabs in the snapshot and after reconnect – never to editor webviews", async () => {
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

describe("ChatController: Auto Attachments (Editor Context)", () => {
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
  /** A new selection in the same file (different ID, same source key). */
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

  it("attaches the active file and selection automatically", async () => {
    const { c, wv } = await setup();
    c.controller.setEditorContext(fileRef, selRef);
    await settle();
    expect(attOf(wv).map((a) => a.id)).toEqual([fileRef.id, selRef.id]);
  });

  it("× removes the chip for the session – even on re-detection", async () => {
    const { c, wv } = await setup();
    c.controller.setEditorContext(fileRef, selRef);
    await settle();
    expect(attOf(wv)).toHaveLength(2);

    c.controller.removeAttachment(selRef.id, wv.wv);
    await settle();
    expect(attOf(wv).map((a) => a.id)).toEqual([fileRef.id]);

    // Same file, newly selected range: the dismissal applies per
    // source (file), so the selection chip stays away.
    c.controller.setEditorContext(fileRef, selRef2);
    await settle();
    expect(attOf(wv).map((a) => a.id)).toEqual([fileRef.id]);
  });

  it("re-showing the webview resets the × dismissal", async () => {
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

  it("a new selection replaces the old one; an empty context removes the auto chips", async () => {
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

  it("manually attached chips survive context switches", async () => {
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

  it("auto chips go along with the message and reappear afterwards", async () => {
    const h = makeHarness();
    const c = makeController(h);
    await connect(c);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv, null);
    c.controller.setEditorContext(fileRef, selRef);
    await settle();

    // Like the webview: send text plus the chips visible in the composer.
    wv.send({ type: "send", text: "Explain that", attachments: attOf(wv) });
    await settle(8);

    // The prompt carries both attachments (selection with mention range).
    const body = promptBodyOf(h.prompt);
    expect(body.text).toBe("Explain that");
    const files = (body.files ?? []) as Array<{ uri?: string; mention?: unknown }>;
    expect(files.map((f) => f.uri)).toContain(fileRef.uri);
    expect(files.some((f) => f.mention !== undefined)).toBe(true);

    // The auto chips are back in the composer (detection keeps running).
    expect(attOf(wv).map((a) => a.id)).toEqual([fileRef.id, selRef.id]);
  });
});

describe("ChatController: Skills and MCP", () => {
  it("loads skills on connecting (with location) and sends them to the webview", async () => {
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

  it("attachSkill creates a skill chip; sending includes skills[{id}]", async () => {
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
    await c.controller.send("Please review", chips, wv.wv);
    expect(promptBodyOf(h.prompt)).toMatchObject({
      text: "Please review",
      skills: [{ id: "review-pr" }]
    });
  });

  it("listMcp returns the server status; openCatalog delegates to the action", async () => {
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

describe("ChatController: Empty Sessions", () => {
  it("hides never-answered sessions without a title – except its own", async () => {
    const h = makeHarness();
    h.list.mockResolvedValue(
      ok({
        data: [
          sessionInfo({ id: "ses_voll", title: "Real", cost: 0.1 }),
          sessionInfo({ id: "ses_leer", title: undefined }),
          // Freshly created via send: still without title and tokens.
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

describe("ChatController: Subagents", () => {
  it("child sessions do not appear in the chat list; open/stop", async () => {
    const h = makeHarness();
    h.list.mockResolvedValue(
      ok({
        data: [
          sessionInfo({ id: "ses_eltern", title: "Parent", cost: 1 }),
          sessionInfo({ id: "ses_kind", title: "Child", cost: 1, parentID: "ses_eltern" })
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
    // Stopping via the jobs API (job ID = child session), no interrupt needed.
    expect(h.jobFetch.mock.calls.map((c) => String(c[0]))).toContainEqual(
      expect.stringMatching(/\/api\/experimental\/job\/ses_kind\/cancel$/)
    );
    expect(h.interrupt).not.toHaveBeenCalledWith({ sessionID: "ses_kind" }, expect.anything());

    // Older server without a jobs route → fall back to interrupting the child session.
    h.jobFetch.mockResolvedValueOnce(new Response("Not Found", { status: 404 }));
    wv.send({ type: "stopSubagent", sessionID: "ses_kind" });
    await settle();
    expect(h.interrupt).toHaveBeenCalledWith({ sessionID: "ses_kind" }, expect.anything());
  });
});

describe("ChatController: Subagent Status, Changes, Task List", () => {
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
            input: { agent: "general", description: "count", prompt: "…" },
            content: [],
            metadata: { sessionID: CHILD }
          }
        }
      ]
    }
  ];

  it("job events update the status of all webviews", async () => {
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

  it("after loading: running per the jobs API, otherwise Session.outcome", async () => {
    const h = makeHarness();
    h.messages.mockResolvedValue(ok({ data: subagentHistory }));
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);

    // 1) job still running → running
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

    // 2) no longer in the list → outcome of the child session (interrupted → cancelled)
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

  it("changes: first message as from, list to the webview, opening → openPatch", async () => {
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

  it("task list: state in the snapshot, toggling via the action", async () => {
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

describe("ChatController: Drafts and Prompt History", () => {
  it("stores drafts per chat in workspaceState and delivers them in chatState", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "saveDraft", sessionID: "ses_a", text: "half done" });
    wv.send({ type: "saveDraft", sessionID: "", text: "new chat" });
    await settle();
    expect(h.memento.get("opencodeChat.drafts")).toMatchObject({
      ses_a: { t: "half done" },
      "": { t: "new chat" }
    });
    await c.controller.openSession("ses_a", wv.wv);
    await settle();
    expect(wv.last("chatState")).toMatchObject({ sessionID: "ses_a", draft: "half done" });

    // A new controller (reload) reads the same storage.
    const c2 = makeController(h);
    expect(c2.controller.draftOf("ses_a")).toBe("half done");
    // Empty text deletes.
    wv.send({ type: "saveDraft", sessionID: "ses_a", text: "  " });
    await settle();
    expect(c.controller.draftOf("ses_a")).toBeUndefined();
  });

  it("remembers sent prompts (newest first, without duplicates) and reports them", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "send", text: "first", attachments: [] });
    await settle();
    wv.send({ type: "send", text: "second", attachments: [] });
    await settle();
    wv.send({ type: "send", text: "first", attachments: [] });
    await settle();
    expect(wv.last("promptHistory")).toEqual({
      type: "promptHistory",
      items: ["first", "second"]
    });
    expect(c.controller.promptHistory()).toEqual(["first", "second"]);
  });
});

describe("ChatController: Search Bar (Esc Context)", () => {
  it("the context applies while a webview has the search open; close/reload resets it", async () => {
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
    b.send({ type: "ready" }); // b reloaded → no longer counts
    await settle();
    expect(setSearchOpen.mock.calls).toEqual([[true]]);
    regA.dispose(); // a closed → no one anymore
    await settle();
    expect(setSearchOpen.mock.calls).toEqual([[true], [false]]);
  });
});

describe('ChatController: Background Tasks and "Continue"', () => {
  const JOB = {
    kind: "subagent",
    id: "ses_kind",
    sessionID: "ses_a",
    childSessionID: "ses_kind",
    agent: "General",
    description: "count",
    status: "running",
    time: { started: 1000 }
  };
  const jsonResponse = (body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });

  it("job events and the job list (with sub-sessions) go to the webview as jobs", async () => {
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

    // Shell job of a sub-session via event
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

    // Stopping via the jobs API
    wv.send({ type: "cancelJob", id: "sh_1" });
    await settle();
    expect(h.jobFetch.mock.calls.map((x) => String(x[0]))).toContainEqual(
      expect.stringMatching(/\/api\/experimental\/job\/sh_1\/cancel$/)
    );
  });

  it('"Continue": prompt to the child session or to its own chat', async () => {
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

  it("a (new) subagent result sets the status", async () => {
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
            description: "count",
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

describe("ChatController: Subagent Requests in the Main Chat", () => {
  const childJob = (status = "running") =>
    ev("experimental.job.updated", {
      info: {
        kind: "subagent",
        id: "ses_kind",
        sessionID: "ses_new",
        childSessionID: "ses_kind",
        agent: "General",
        description: "Research",
        status,
        time: { started: 1 }
      }
    });

  it("forwards the request to the main chat; the answer goes to the child session", async () => {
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
        subagent: "General · Research"
      }
    });
    // The snapshot (e.g. after reloading the webview) also contains the card.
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

  it("the main chat's mode applies to subagents (bypass releases)", async () => {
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

describe("ChatController: Interrupted vs. Stopped by the User", () => {
  it('cancelJob marks byUser; "Continue" + a new result update the job status', async () => {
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

    // "Continue" → running again (no longer byUser), new result → done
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

describe("ChatController: Agents", () => {
  it("useAgent switches the session's agent (optimistic, switchAgent)", async () => {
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

  it("empty chat: the agent applies to the next session; the @ chip goes along as agents[]", async () => {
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
    await c.controller.send("Analyze", chips, wv.wv);
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ agent: "reviewer" }));
    expect(promptBodyOf(h.prompt)).toMatchObject({ agents: [{ name: "explore" }] });
  });
});

describe("ChatController: Server Rules for the Permission Mode", () => {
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

  it("before the first prompt: rules for the mode (default ask); mode change resets", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    expect(patches(h).map((p) => [p.session, effects(p)])).toEqual([
      ["ses_new", { edit: "ask", shell: "ask" }]
    ]);
    wv.send({ type: "setPermissionMode", mode: "bypass" });
    await settle();
    expect(effects(patches(h).at(-1)!)).toMatchObject({ edit: "allow", shell: "allow" });
    // Same mode: no repeat PATCH on the next send
    const n = patches(h).length;
    await c.controller.send("one more thing", [], wv.wv);
    expect(patches(h).length).toBe(n);
  });

  it("a new subagent receives the main chat's rules", async () => {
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

describe("ChatController: Renaming and Deleting Sessions (Server)", () => {
  it("renaming via PATCH; an old local title is discarded", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await h.titles.set("ses_a", "Old local title");
    wv.send({ type: "renameSession", sessionID: "ses_a", title: "  New  " });
    await settle();
    const [url, init] = h.sessionMutate.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/session\/ses_a$/);
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ title: "New" });
    expect(h.titles.titleOf("ses_a")).toBeUndefined();
  });

  it("server cannot rename → the local display title stays as before", async () => {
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
    wv.send({ type: "renameSession", sessionID: "ses_a", title: "Local" });
    await settle();
    expect(h.titles.titleOf("ses_a")).toBe("Local");
  });

  it("deleting via DELETE; errors appear as hints", async () => {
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

describe("ChatController: Archive and Fork", () => {
  it("archiveSession: PATCH { archived } and the chat leaves the list", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.list.mockResolvedValue(ok({ data: [] }));
    wv.send({ type: "archiveSession", sessionID: "ses_a", archived: true });
    await settle();
    const [url, init] = h.sessionMutate.mock.calls.at(-1) as [string, RequestInit];
    expect(url).toMatch(/\/api\/session\/ses_a$/);
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ archived: true });
    const sl = wv.last("sessionList");
    expect(sl && sl.type === "sessionList" ? sl.sessions.map((s) => s.id) : []).not.toContain(
      "ses_a"
    );
  });

  it("archived scope lists with archived=true", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "setSessionScope", scope: "archived" });
    await settle();
    const last = h.list.mock.calls.at(-1)?.[0] as { archived?: string };
    expect(last.archived).toBe("true");
    const sl = wv.last("sessionList");
    expect(sl && sl.type === "sessionList" ? sl.scope : undefined).toBe("archived");
  });

  it("forkSession: POST fork, opens the fork, prefill goes into the input", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c, "Hello");
    wv.send({ type: "forkSession", beforeMessageID: "msg_1", prefill: "Hello again" });
    await settle();
    const [url, init] = h.forkFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/session\/ses_[^/]+\/fork$/);
    expect(JSON.parse(String(init.body))).toEqual({ before: "msg_1" });
    expect(wv.last("chatState")).toMatchObject({ sessionID: "ses_fork" });
    expect(wv.last("setInput")).toEqual({ type: "setInput", text: "Hello again" });
  });

  it("forkSession without a message forks the whole chat; errors become hints", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "forkSession" });
    await settle();
    const [, init] = h.forkFetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({});
    h.forkFetch.mockResolvedValue(
      new Response(
        JSON.stringify({ _tag: "InvalidRequestError", message: "Cannot fork empty session" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      )
    );
    wv.send({ type: "forkSession" });
    await settle();
    expect(c.notified.some((n) => n.kind === "error")).toBe(true);
  });
});

describe("ChatController: Export", () => {
  it("exportSession hands Markdown and JSON to saveExport and reports the file", async () => {
    const h = makeHarness();
    const saveExport = vi.fn(async () => "/w/My chat.md");
    h.actions.saveExport = saveExport;
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "exportSession", sessionID: "ses_a" });
    await settle();
    expect(saveExport).toHaveBeenCalledTimes(1);
    const arg = (
      saveExport.mock.calls[0] as unknown as [{ title: string; markdown: string; json: string }]
    )[0];
    expect(arg.title).toBe("My chat");
    expect(arg.markdown).toMatch(/^# My chat\n\n## (You|Du) · /);
    expect(arg.markdown).toContain("Hi there");
    expect(JSON.parse(arg.json)).toMatchObject({
      info: { title: "My chat" },
      messages: [{ id: "msg_u" }]
    });
    expect(c.notified.some((n) => n.kind === "info" && n.text.includes("/w/My chat.md"))).toBe(
      true
    );
  });

  it("a cancelled save dialog reports nothing", async () => {
    const h = makeHarness();
    h.actions.saveExport = vi.fn(async () => undefined);
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    const before = c.notified.length;
    wv.send({ type: "exportSession", sessionID: "ses_a" });
    await settle();
    expect(c.notified.length).toBe(before);
  });
});

describe("ChatController: Rewind", () => {
  it("rewind: stage with files, bar + message text into the input field; undo/confirm", async () => {
    const h = makeHarness();
    const openPatch = vi.fn();
    h.actions.openPatch = openPatch;
    const c = makeController(h);
    const wv = await sendInConnected(c, "Please change a.ts");
    // The controller knows the user message from the server echo.
    h.queue.push(
      ev("session.inbox.enqueued", {
        inboxID: "msg_u1",
        sessionID: "ses_new",
        item: { type: "user", payload: { text: "Please change a.ts" } }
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
    expect(wv.last("setInput")).toEqual({ type: "setInput", text: "Please change a.ts" });
    // Show the patch
    wv.send({ type: "openRevertFile", file: "a.ts" });
    await settle();
    expect(openPatch).toHaveBeenCalledWith(
      "a.ts",
      "diff --git a/a.ts b/a.ts\n-x\n-y\n",
      expect.objectContaining({ kind: "revert" })
    );
    // Undo → DELETE …/revert, bar gone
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

  it("sending with a staged rewind confirms it first (commit)", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "rewind", messageID: "msg_u1" });
    await settle();
    await c.controller.send("New attempt", [], wv.wv);
    const urls = h.revertFetch.mock.calls.map((x) => String(x[0]));
    expect(urls.some((u) => /\/revert\/commit$/.test(u))).toBe(true);
    // Without a staged point, no further commit.
    const before = h.revertFetch.mock.calls.length;
    await c.controller.send("One more", [], wv.wv);
    expect(h.revertFetch.mock.calls.length).toBe(before);
  });

  it("server events staged/cleared from other clients update the bar", async () => {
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

describe("ChatController: live totals, update notice, MCP status", () => {
  it("session.usage.updated → sessionTotals to the session's webview, totals in chatState", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(
      ev("session.usage.updated", {
        sessionID: "ses_new",
        cost: 0.5,
        tokens: { input: 1000, output: 200, reasoning: 0 }
      })
    );
    await settle();
    const st = wv.last("sessionTotals");
    expect(st).toEqual({
      type: "sessionTotals",
      sessionID: "ses_new",
      totals: { cost: 0.5, tokens: 1200 }
    });
    // Foreign session: no message to this webview.
    h.queue.push(ev("session.usage.updated", { sessionID: "ses_other", cost: 9, tokens: {} }));
    await settle();
    expect(wv.last("sessionTotals")).toEqual(st);
  });

  it("installation.update-available offers the update once per version", async () => {
    const h = makeHarness();
    const offer = vi.fn(async () => undefined);
    h.actions.offerUpdate = offer;
    const c = makeController(h);
    c.controller.registerWebview(makeWebview().wv);
    await connect(c);
    h.queue.push(ev("installation.update-available", { version: "2.5.0" }));
    h.queue.push(ev("installation.update-available", { version: "2.5.0" }));
    await settle();
    expect(offer).toHaveBeenCalledTimes(1);
    expect(offer).toHaveBeenCalledWith("2.5.0");
    h.queue.push(ev("installation.update-available", { version: "2.5.1" }));
    await settle();
    expect(offer).toHaveBeenCalledTimes(2);
  });

  it("mcp.status.changed → catalogStale (mcp) to the webviews", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    h.queue.push(ev("mcp.status.changed", { server: "playwright" }));
    await settle();
    expect(wv.last("catalogStale")).toEqual({ type: "catalogStale", what: "mcp" });
  });
});

describe("ChatController: background", () => {
  it("backgroundTools: POST …/background for the webview's session", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "backgroundTools" });
    await settle();
    expect(h.backgroundFetch).toHaveBeenCalledTimes(1);
    const [url, init] = h.backgroundFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/session\/ses_new\/background$/);
    expect(init.method).toBe("POST");
    expect(c.notified).toEqual([]);
  });

  it("server error becomes a notification", async () => {
    const h = makeHarness();
    h.backgroundFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ _tag: "NotFoundError", message: "gone" }), {
        status: 404,
        headers: { "Content-Type": "application/json" }
      })
    );
    const c = makeController(h);
    const wv = await sendInConnected(c);
    wv.send({ type: "backgroundTools" });
    await settle();
    expect(c.notified.length).toBe(1);
  });
});

describe("ChatController: waiting messages (inbox)", () => {
  it("cancelQueued: DELETE …/inbox/{id}; the cancelled event removes the message", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(ev("session.status", { sessionID: "ses_new", status: { type: "busy" } }));
    h.queue.push(
      ev("session.inbox.enqueued", {
        inboxID: "msg_q",
        sessionID: "ses_new",
        item: { type: "user", payload: { text: "later" }, delivery: "queue" }
      })
    );
    await settle();
    const added = wv.received.find((m) => m.type === "messageAdded" && m.message.id === "msg_q");
    expect(added && added.type === "messageAdded" ? added.message.queued : undefined).toBe("queue");
    wv.send({ type: "cancelQueued", messageID: "msg_q" });
    await settle();
    const del = h.inboxFetch.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === "DELETE"
    ) as [string, RequestInit] | undefined;
    expect(del?.[0]).toMatch(/\/api\/session\/ses_new\/inbox\/msg_q$/);
    h.queue.push(ev("session.inbox.cancelled", { sessionID: "ses_new", inboxID: "msg_q" }));
    await settle();
    expect(wv.last("messageRemoved")).toEqual({
      type: "messageRemoved",
      sessionID: "ses_new",
      messageID: "msg_q"
    });
  });

  it("history load shows messages still waiting in the inbox", async () => {
    const h = makeHarness();
    h.inboxFetch.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: "msg_w",
                sessionID: "ses_a",
                type: "user",
                delivery: "steer",
                payload: { text: "waiting" },
                time: { created: 99999999999999 }
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
    );
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "switchSession", sessionID: "ses_a" });
    await settle(8);
    const cs = wv.last("chatState");
    const m = cs && cs.type === "chatState" ? cs.messages.find((x) => x.id === "msg_w") : undefined;
    expect(m).toMatchObject({ role: "user", text: "waiting", queued: "steer" });
  });
});

describe("ChatController: providers", () => {
  it("listProviders marks providers with models in the catalog as usable", async () => {
    const h = makeHarness();
    const c = makeController(h);
    c.controller.registerWebview(makeWebview().wv);
    await connect(c);
    const list = await c.controller.listProviders();
    // MODEL_INFO belongs to "openai" → usable, sorted before "zeta".
    expect(list.map((p) => [p.id, p.hasModels])).toEqual([
      ["openai", true],
      ["zeta", false]
    ]);
  });

  it("credential/integration events reload models and mark the providers tab stale", async () => {
    const h = makeHarness();
    const c = makeController(h, { catalogRefreshDelayMs: 20 });
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    const before = h.modelList.mock.calls.length;
    h.queue.push(ev("credential.updated", {}));
    await settle();
    expect(wv.last("catalogStale")).toEqual({ type: "catalogStale", what: "providers" });
    await tick(80);
    expect(h.modelList.mock.calls.length).toBeGreaterThan(before);
  });
});

describe("ChatController: git worktrees", () => {
  const WT = "/data/opencode/worktree/prj_1/feature-x";

  it("newWorktreeChat creates branch + worktree, opens a chat in it and shows the chip", async () => {
    const h = makeHarness();
    h.gitEnsure.mockResolvedValue("feature-x");
    h.list.mockImplementation(async (params?: { directory?: string }) => {
      const dir = params?.directory;
      return ok({
        data:
          typeof dir === "string" && dir.startsWith("/data/opencode/worktree/")
            ? [sessionInfo({ id: "ses_new", title: "New", location: { directory: dir } })]
            : [sessionInfo()],
        cursor: undefined
      });
    });
    h.create.mockResolvedValue(
      ok({ data: sessionInfo({ id: "ses_new", title: "New", location: { directory: WT } }) })
    );
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "newWorktreeChat", name: "feature-x" });
    await settle(8);
    expect(h.gitEnsure).toHaveBeenCalledWith("/w/proj", "feature-x");
    const post = h.worktreeFetch.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST"
    ) as [string, RequestInit] | undefined;
    expect(JSON.parse(String(post?.[1].body))).toEqual({
      projectID: "prj_1",
      name: "feature-x",
      branch: "feature-x"
    });
    const createArg = argOf(h.create) as { location?: { directory?: string } };
    expect(createArg.location?.directory).toBe(WT);
    const cs = wv.last("chatState");
    expect(cs && cs.type === "chatState" ? cs.worktree : undefined).toEqual({
      name: "feature-x",
      directory: WT
    });
    expect(cs && cs.type === "chatState" ? cs.branch : undefined).toMatchObject({
      current: "feature-x"
    });
    // The row carries worktree + branch.
    const sl = wv.last("sessionList");
    const row =
      sl && sl.type === "sessionList" ? sl.sessions.find((x) => x.id === "ses_new") : undefined;
    expect(row).toMatchObject({ worktree: "feature-x", branch: "feature-x" });
  });

  it("an explicit branch skips branch creation; without git the worktree starts detached", async () => {
    const h = makeHarness();
    h.list.mockImplementation(async (params?: { directory?: string }) => {
      const dir = params?.directory;
      return ok({
        data:
          typeof dir === "string" && dir.startsWith("/data/opencode/worktree/")
            ? [sessionInfo({ id: "ses_new", title: "New", location: { directory: dir } })]
            : [sessionInfo()],
        cursor: undefined
      });
    });
    h.create.mockResolvedValue(
      ok({ data: sessionInfo({ id: "ses_new", title: "New", location: { directory: WT } }) })
    );
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    // Explicit branch: no local git call.
    wv.send({ type: "newWorktreeChat", name: "x", branch: "main" });
    await settle(8);
    expect(h.gitEnsure).not.toHaveBeenCalled();
    const post = h.worktreeFetch.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST"
    ) as [string, RequestInit] | undefined;
    expect(JSON.parse(String(post?.[1].body))).toMatchObject({ name: "x", branch: "main" });
    // git unavailable (undefined): the worktree is created without a branch.
    wv.send({ type: "newWorktreeChat", name: "y" });
    await settle(8);
    expect(h.gitEnsure).toHaveBeenCalledWith("/w/proj", "y");
    const posts = h.worktreeFetch.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST"
    );
    const last = posts.at(-1) as [string, RequestInit] | undefined;
    expect(JSON.parse(String(last?.[1].body))).toEqual({ projectID: "prj_1", name: "y" });
    const sl = wv.last("sessionList");
    const row =
      sl && sl.type === "sessionList" ? sl.sessions.find((x) => x.worktree === "y") : undefined;
    expect(row?.id).toBe("ses_new");
    expect(row?.branch).toBeUndefined();
  });

  it("openWorktreeModal posts the message to the target webview", () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    c.controller.openWorktreeModal(wv.wv);
    expect(wv.last("openWorktreeModal")).toEqual({ type: "openWorktreeModal" });
  });

  it("a vcs.branch.updated event updates the worktree row in the session list", async () => {
    const h = makeHarness();
    h.worktrees.push(WT);
    h.list.mockImplementation(async (params?: { directory?: string }) => {
      const dir = params?.directory;
      return ok({
        data:
          dir === WT
            ? [sessionInfo({ id: "ses_wt", title: "In worktree", location: { directory: WT } })]
            : [sessionInfo()],
        cursor: undefined
      });
    });
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await settle(8);
    h.queue.push({
      id: "evt_wt1",
      type: "vcs.branch.updated",
      data: { branch: "feat-x" },
      location: { directory: WT }
    } as unknown as V2Event);
    await settle(8);
    const sl = wv.last("sessionList");
    const list = sl && sl.type === "sessionList" ? sl.sessions : [];
    expect(list.find((x) => x.id === "ses_wt")).toMatchObject({
      worktree: "feature-x",
      branch: "feat-x"
    });
  });

  it("an existing branch goes along; a git error reaches the user without the fatal prefix", async () => {
    const h = makeHarness();
    h.worktreeFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/api/location")) {
        return new Response(JSON.stringify({ project: { id: "prj_1" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (init?.method === "POST") {
        return new Response(
          JSON.stringify({
            _tag: "WorktreeError",
            data: { message: "fatal: invalid reference: nope" }
          }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "newWorktreeChat", name: "x", branch: "nope" });
    await settle(8);
    expect(h.gitEnsure).not.toHaveBeenCalled();
    const post = h.worktreeFetch.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST"
    ) as [string, RequestInit] | undefined;
    expect(JSON.parse(String(post?.[1].body))).toMatchObject({ branch: "nope" });
    expect(h.create).not.toHaveBeenCalled();
    expect(c.notified.at(-1)).toMatchObject({ kind: "error" });
    expect(c.notified.at(-1)?.text).toContain("invalid reference: nope");
    expect(c.notified.at(-1)?.text).not.toContain("fatal:");
  });

  it("chats in a known worktree are listed with the project and tagged", async () => {
    const h = makeHarness();
    h.worktrees.push(WT);
    h.list.mockImplementation(async (params?: { directory?: string }) => {
      const dir = params?.directory;
      return ok({
        data:
          dir === WT
            ? [sessionInfo({ id: "ses_wt", title: "In worktree", location: { directory: WT } })]
            : [sessionInfo()],
        cursor: undefined
      });
    });
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    await settle(8);
    const sl = wv.last("sessionList");
    const list = sl && sl.type === "sessionList" ? sl.sessions : [];
    expect(list.find((x) => x.id === "ses_wt")?.worktree).toBe("feature-x");
  });

  it("removeWorktree: dirty asks again, force removes", async () => {
    const h = makeHarness();
    let dirty = true;
    const base = h.worktreeFetch.getMockImplementation()!;
    h.worktreeFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE" && dirty) {
        dirty = false;
        return new Response(
          JSON.stringify({ _tag: "WorktreeError", data: { forceRequired: true, message: "x" } }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      return base(url, init);
    });
    h.worktrees.push(WT);
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "removeWorktree", directory: WT });
    await settle();
    expect(wv.last("worktreeDirty")).toEqual({ type: "worktreeDirty", directory: WT });
    expect(h.worktrees).toContain(WT);
    wv.send({ type: "removeWorktree", directory: WT, force: true });
    await settle();
    const dels = h.worktreeFetch.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "DELETE"
    ) as Array<[string, RequestInit]>;
    expect(JSON.parse(String(dels.at(-1)?.[1].body))).toEqual({
      projectID: "prj_1",
      directory: WT,
      force: true
    });
    expect(h.worktrees).not.toContain(WT);
    expect(c.notified.at(-1)).toMatchObject({ kind: "info" });
  });

  it("openWorktree hands the folder to the extension", async () => {
    const h = makeHarness();
    const openFolder = vi.fn(async () => undefined);
    h.actions.openFolder = openFolder;
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "openWorktree", directory: WT });
    await settle();
    expect(openFolder).toHaveBeenCalledWith(WT);
  });
});

describe("ChatController: chat rules", () => {
  it("put, list and delete go to the open chat's instruction entries", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    await c.controller.putChatRule("tests-only", "Only write tests", false, wv.wv);
    await c.controller.putChatRule("cfg", '{"a": 1}', true, wv.wv);
    expect(h.rules.get("ses_new")?.get("cfg")).toEqual({ a: 1 });
    expect(await c.controller.listChatRules(wv.wv)).toEqual([
      { key: "cfg", text: '{\n  "a": 1\n}', json: true },
      { key: "tests-only", text: "Only write tests", json: false }
    ]);
    await c.controller.deleteChatRule("cfg", wv.wv);
    expect([...(h.rules.get("ses_new")?.keys() ?? [])]).toEqual(["tests-only"]);
    const put = h.rulesFetch.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === "PUT"
    ) as [string, RequestInit] | undefined;
    expect(put?.[0]).toMatch(
      /\/api\/experimental\/session\/ses_new\/instructions\/entries\/tests-only$/
    );
    expect(JSON.parse(String(put?.[1].body))).toEqual({ value: "Only write tests" });
  });

  it("without an open chat there are no rules", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    expect(await c.controller.listChatRules(wv.wv)).toBeUndefined();
    expect(h.rulesFetch).not.toHaveBeenCalled();
  });

  it("session.instructions.updated marks the rules tab stale", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = await sendInConnected(c);
    h.queue.push(ev("session.instructions.updated", { sessionID: "ses_new" }));
    await settle();
    expect(wv.last("catalogStale")).toEqual({ type: "catalogStale", what: "instructions" });
  });
});

describe("ChatController: git branch", () => {
  const vcsEv = (directory: string, branch?: string): V2Event =>
    ({
      id: "evt_vcs",
      type: "vcs.branch.updated",
      location: { directory },
      data: branch ? { branch } : {}
    }) as unknown as V2Event;

  it("the branch of the chat's folder is looked up once and arrives as gitBranch", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "ready" });
    await settle();
    expect(wv.last("gitBranch")).toEqual({
      type: "gitBranch",
      branch: { current: "main", default: "main" }
    });
    // Known now: the next chatState carries it, without asking again.
    const calls = h.vcsFetch.mock.calls.length;
    wv.send({ type: "newSession" });
    await settle();
    const cs = wv.last("chatState");
    expect(cs && cs.type === "chatState" ? cs.branch : undefined).toEqual({
      current: "main",
      default: "main"
    });
    expect(h.vcsFetch.mock.calls.length).toBe(calls);
  });

  it("vcs.branch.updated updates webviews in that folder only; detached hides it", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "ready" });
    await settle();
    const before = wv.received.filter((m) => m.type === "gitBranch").length;
    h.queue.push(vcsEv("/elsewhere", "dev"));
    await settle();
    expect(wv.received.filter((m) => m.type === "gitBranch").length).toBe(before);
    h.queue.push(vcsEv("/w/proj", "feat"));
    await settle();
    expect(wv.last("gitBranch")).toEqual({
      type: "gitBranch",
      branch: { current: "feat", default: "main" }
    });
    h.queue.push(vcsEv("/w/proj"));
    await settle();
    expect(wv.last("gitBranch")).toEqual({ type: "gitBranch" });
  });

  it("a folder without git shows nothing and is not asked again right away", async () => {
    const h = makeHarness();
    h.vcs.clear();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "ready" });
    await settle();
    wv.send({ type: "newSession" });
    await settle();
    expect(wv.last("gitBranch")).toBeUndefined();
    const cs = wv.last("chatState");
    expect(cs && cs.type === "chatState" ? cs.branch : "x").toBeUndefined();
    expect(h.vcsFetch).toHaveBeenCalledTimes(1);
  });

  it("listBranches answers with the project's branches", async () => {
    const h = makeHarness();
    const c = makeController(h);
    const wv = makeWebview();
    c.controller.registerWebview(wv.wv);
    await connect(c);
    wv.send({ type: "ready" });
    await settle();
    wv.send({ type: "listBranches" });
    await settle();
    expect(wv.last("branches")).toEqual({ type: "branches", branches: ["main", "feat"] });
  });
});
