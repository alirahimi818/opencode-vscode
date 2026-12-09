/**
 * Mock OpenCode server for integration tests.
 *
 * Speaks the verified v2 API routes (server 2.3.0, SDK 1.19.6) over a real
 * HTTP stack so SessionService, EventStreamService and the real SDK client
 * can be tested without a running OpenCode server:
 * - HTTP Basic auth (user "opencode", configurable password)
 * - Location envelope `{ location, data }` on /api/ routes
 *   (exception /message: direct payload `{ data, cursor }` like the real server)
 * - Named errors `{"_tag","message"}` on 4xx
 * - SSE on GET /api/event (`id:` + `data:` frames), incl. Last-Event-ID
 *
 * No real provider is called; SSE events are generated explicitly by the
 * tests via `sendEvent()`.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type {
  AgentV2Info,
  ModelV2Info,
  SessionMessage,
  SessionV2Info
} from "@opencode-ai/sdk/v2/types";

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string | null>;
  body: unknown;
  auth: { user: string; pass: string } | null;
  /** Last event id sent by the client (only /api/event). */
  lastEventId?: string;
}

export interface MockOptions {
  /** When set, HTTP Basic auth is required (user "opencode"). */
  password?: string;
  /** Models for GET /api/model. */
  models?: ModelV2Info[];
  /** Agents for GET /api/agent. */
  agents?: AgentV2Info[];
  /** Directory returned in envelope locations. */
  directory?: string;
  /** Server 2.3.x: permission reply with `reply` instead of `decision`. */
  legacyPermissionReply?: boolean;
  /** Delays matching routes (timeout tests). */
  slow?: { match: (method: string, path: string) => boolean; ms: number };
}

interface SseConn {
  res: ServerResponse;
  socket: Socket | null;
}

export class MockOpencode {
  /** Base URL; available once the server is running. */
  get baseUrl(): string {
    const addr = this.server.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    return `http://127.0.0.1:${port}`;
  }
  /** All requests in receive order. */
  readonly requests: RecordedRequest[] = [];
  /** All SSE events generated via sendEvent() (incl. assigned id). */
  readonly emitted: Array<{ id: string; type: string; data: unknown }> = [];
  /** Last-Event-ID per /api/event connection (undefined = none sent). */
  readonly lastEventIds: Array<string | undefined> = [];

  private readonly server: Server;
  private readonly password?: string;
  private readonly directory: string;
  private readonly models: ModelV2Info[];
  private readonly agents: AgentV2Info[];
  private readonly slow?: { match: (method: string, path: string) => boolean; ms: number };
  private readonly legacyPermissionReply: boolean;

  private readonly sessions = new Map<string, SessionV2Info>();
  private readonly messages = new Map<string, SessionMessage[]>();
  private readonly forms = new Map<string, Array<Record<string, unknown>>>();
  /** File changes per session (GET /api/session/:id/diff, server 2.4.3). */
  private readonly diffs = new Map<string, Array<Record<string, unknown>>>();
  /** Scheduled prompts (/api/experimental/automation, server 2.4.3). */
  private readonly automations = new Map<string, Record<string, unknown>>();
  /** Subagent jobs (GET /api/experimental/job, server 2.4.3). */
  private readonly jobs = new Map<string, Record<string, unknown>>();
  private readonly active = new Set<string>();
  private sseConns = new Set<SseConn>();
  private counter = 0;
  private closed = false;

  constructor(server: Server, opts: MockOptions) {
    this.server = server;
    this.password = opts.password;
    this.directory = opts.directory ?? "/mock/workspace";
    this.models = opts.models ?? [];
    this.agents = opts.agents ?? [];
    this.slow = opts.slow;
    this.legacyPermissionReply = opts.legacyPermissionReply === true;
  }

  // ---- Test API -----------------------------------------------------------

  /** Seed an automation (e.g. one of another project). */
  addAutomation(info: Record<string, unknown>): void {
    this.automations.set(String(info.id), info);
  }

  /** Current automation (undefined = deleted). */
  automation(id: string): Record<string, unknown> | undefined {
    return this.automations.get(id);
  }

  automationIDs(): string[] {
    return [...this.automations.keys()];
  }

  /** Seed a session into the mock (e.g. for history tests). */
  addSession(info: SessionV2Info): void {
    this.sessions.set(info.id, info);
  }

  /** Set a session's message history. */
  setMessages(sessionID: string, msgs: SessionMessage[]): void {
    this.messages.set(sessionID, msgs);
  }

  /** Mark a session as active (not idle). */
  markActive(sessionID: string, active: boolean): void {
    if (active) this.active.add(sessionID);
    else this.active.delete(sessionID);
  }

  /** Set a session's question forms (form list endpoint, server 2.3.2). */
  setForms(sessionID: string, forms: Array<Record<string, unknown>>): void {
    if (forms.length === 0) this.forms.delete(sessionID);
    else this.forms.set(sessionID, forms);
  }

  /** Set a session's file changes (`FileDiff.Info[]`). */
  setDiff(sessionID: string, files: Array<Record<string, unknown>>): void {
    this.diffs.set(sessionID, files);
  }

  /**
   * Create a subagent job (kind "subagent", job id = child session). Like
   * the real server, GET /api/experimental/job only lists running jobs.
   */
  addSubagentJob(parentID: string, childID: string, status = "running"): void {
    this.jobs.set(childID, {
      kind: "subagent",
      id: childID,
      sessionID: parentID,
      status,
      title: "job",
      time: { started: 1 },
      childSessionID: childID,
      agent: "general",
      description: "job"
    });
  }

  /** Number of open SSE connections. */
  get sseConnectionCount(): number {
    return this.sseConns.size;
  }

  /** Session ids currently known (for tests). */
  sessionIDs(): string[] {
    return [...this.sessions.keys()];
  }

  /** Whether a session exists (for tests). */
  hasSession(sessionID: string): boolean {
    return this.sessions.has(sessionID);
  }

  /** Send an event to all open SSE connections; returns the event id. */
  sendEvent(type: string, data: unknown): string {
    const id = `evt_${++this.counter}`;
    const wire = { id, type, data };
    this.emitted.push(wire);
    const frame = `id: ${id}\ndata: ${JSON.stringify(wire)}\n\n`;
    for (const c of this.sseConns) {
      if (!c.res.writableEnded) c.res.write(frame);
    }
    return id;
  }

  /** Ends all SSE connections cleanly (stream end). */
  endSse(): void {
    for (const c of [...this.sseConns]) {
      this.sseConns.delete(c);
      if (!c.res.writableEnded) c.res.end();
    }
  }

  /** Drops all SSE connections abruptly (socket destruction). */
  dropSse(): void {
    for (const c of [...this.sseConns]) {
      this.sseConns.delete(c);
      c.socket?.destroy();
    }
  }

  /** Stops the server and all connections. */
  async stop(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.endSse();
    const server = this.server;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // ---- HTTP handling ------------------------------------------------------

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const lastEventId = req.headers["last-event-id"];

    // Check auth (before the routing response).
    let auth: { user: string; pass: string } | null = null;
    const header = req.headers.authorization;
    if (header && header.startsWith("Basic ")) {
      try {
        const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
        const i = decoded.indexOf(":");
        if (i >= 0) auth = { user: decoded.slice(0, i), pass: decoded.slice(i + 1) };
      } catch {
        auth = null;
      }
    }
    const query: Record<string, string | null> = {};
    for (const [k, v] of url.searchParams) query[k] = v;
    const body = await this.readBody(req);
    this.requests.push({
      method,
      path,
      query,
      body,
      auth,
      ...(typeof lastEventId === "string" && lastEventId.length > 0 ? { lastEventId } : {})
    });
    if (path === "/api/event") {
      this.lastEventIds.push(
        typeof lastEventId === "string" && lastEventId.length > 0 ? lastEventId : undefined
      );
    }

    if (this.password !== undefined) {
      if (!auth || auth.user !== "opencode" || auth.pass !== this.password) {
        this.json(res, 401, { _tag: "Unauthorized", message: "invalid credentials" });
        return;
      }
    }

    const slow = this.slow;
    if (slow?.match(method, path)) {
      await new Promise((r) => setTimeout(r, slow.ms));
    }

    const seg = path.split("/").filter(Boolean);
    if (seg[0] !== "api") {
      this.json(res, 404, { _tag: "NotFound", message: "not found" });
      return;
    }

    try {
      this.route(method, seg, query, body, res);
    } catch (err) {
      this.json(res, 500, { _tag: "UnknownError", message: String(err) });
    }
  }

  private route(
    method: string,
    seg: string[],
    query: Record<string, string | null>,
    body: unknown,
    res: ServerResponse
  ): void {
    const loc = { directory: this.directory };

    if (seg[1] === "model") {
      if (method !== "GET") {
        return this.json(res, 405, { _tag: "MethodNotAllowed", message: "method not allowed" });
      }
      return this.json(res, 200, { location: loc, data: this.models });
    }

    if (seg[1] === "agent") {
      if (method !== "GET") {
        return this.json(res, 405, { _tag: "MethodNotAllowed", message: "method not allowed" });
      }
      return this.json(res, 200, { location: loc, data: this.agents });
    }

    if (seg[1] === "event") {
      return this.handleSse(res);
    }

    // Project of a directory (GET /api/location, server 2.4.3)
    if (seg[1] === "location" && seg.length === 2 && method === "GET") {
      return this.json(res, 200, {
        directory: query.directory ?? this.directory,
        project: { id: "proj_mock" }
      });
    }

    // Automations (experimental, server 2.4.3, live verified): every action
    // needs a session; `every` at least 1 minute; the directory query does
    // not filter.
    if (seg[1] === "experimental" && seg[2] === "automation") {
      const bad = (message: string): void =>
        this.json(res, 400, { _tag: "InvalidRequestError", message, kind: "automation" });
      if (seg.length === 3 && method === "GET") {
        return this.json(res, 200, { data: [...this.automations.values()] });
      }
      if (seg.length === 3 && method === "POST") {
        const b = isRecord(body) ? body : {};
        const trigger = isRecord(b.trigger) ? b.trigger : {};
        const action = isRecord(b.action) ? b.action : {};
        const sessionID = typeof b.sessionID === "string" ? b.sessionID : undefined;
        if (!sessionID) return bad("A prompt action needs `to` when there is no session");
        if (!this.sessions.has(sessionID)) {
          return this.json(res, 404, {
            _tag: "SessionNotFoundError",
            sessionID,
            message: "session not found"
          });
        }
        if (trigger.type === "every" && /second/.test(String(trigger.every))) {
          return bad("every must be at least 1 minute");
        }
        const now = Date.now();
        const id = `aut_mock_${++this.counter}`;
        const info: Record<string, unknown> = {
          id,
          name: b.name,
          projectID: "proj_mock",
          sessionID,
          directory: this.directory,
          trigger,
          tz: typeof trigger.tz === "string" ? trigger.tz : "Europe/Berlin",
          action:
            action.type === "prompt" && !isRecord(action.to)
              ? { ...action, to: { session: sessionID } }
              : action,
          status: "active",
          nextDueAt: now + 3_600_000,
          runCount: 0,
          time: { created: now, updated: now },
          ...(typeof b.expires === "string" ? { expires: now + 7 * 86_400_000 } : {})
        };
        this.automations.set(id, info);
        return this.json(res, 200, { data: info });
      }
      const info = this.automations.get(seg[3] ?? "");
      if (!info) {
        return this.json(res, 404, { _tag: "AutomationNotFoundError", message: "not found" });
      }
      if (seg.length === 4 && method === "GET") return this.json(res, 200, { data: info });
      if (seg.length === 4 && method === "DELETE") {
        this.automations.delete(String(info.id));
        return this.noContent(res);
      }
      if (seg.length === 5 && method === "POST" && (seg[4] === "pause" || seg[4] === "resume")) {
        info.status = seg[4] === "pause" ? "paused" : "active";
        return this.json(res, 200, { data: info });
      }
    }

    // Jobs API (experimental, server 2.4.3, live verified)
    if (seg[1] === "experimental" && seg[2] === "job") {
      if (seg.length === 3 && method === "GET") {
        const data = [...this.jobs.values()].filter(
          (j) =>
            j.status === "running" &&
            (!query.sessionID || j.sessionID === query.sessionID) &&
            (!query.kind || j.kind === query.kind)
        );
        return this.json(res, 200, { data });
      }
      if (seg.length === 5 && seg[4] === "cancel" && method === "POST") {
        const job = this.jobs.get(seg[3] ?? "");
        if (!job)
          return this.json(res, 404, { _tag: "JobNotFoundError", message: "job not found" });
        job.status = "cancelled";
        this.sendEvent("experimental.job.updated", { info: { ...job } });
        return this.noContent(res);
      }
    }

    if (seg[1] === "session") {
      // GET/POST /api/session
      if (seg.length === 2) {
        if (method === "GET") return this.listSessions(query, res);
        if (method === "POST") return this.createSession(body, res);
        return this.json(res, 405, { _tag: "MethodNotAllowed", message: "method not allowed" });
      }
      const sessionID = seg[2];
      if (sessionID === undefined) {
        return this.json(res, 404, { _tag: "NotFound", message: "not found" });
      }
      if (sessionID === "active" && seg.length === 3 && method === "GET") {
        return this.json(res, 200, {
          location: loc,
          data: Object.fromEntries([...this.active].map((id) => [id, { type: "busy" }]))
        });
      }
      // DELETE /api/session/:id (server 2.3.2: 204; 404 for an unknown id)
      if (seg.length === 3 && method === "DELETE") {
        const existed = this.sessions.delete(sessionID);
        this.messages.delete(sessionID);
        this.forms.delete(sessionID);
        this.diffs.delete(sessionID);
        this.active.delete(sessionID);
        if (!existed) {
          return this.json(res, 404, {
            _tag: "SessionNotFoundError",
            message: "session not found"
          });
        }
        return this.noContent(res);
      }
      // GET /api/session/:id
      if (seg.length === 3) {
        if (method !== "GET") {
          return this.json(res, 405, { _tag: "MethodNotAllowed", message: "method not allowed" });
        }
        const info = this.sessions.get(sessionID);
        if (!info) {
          return this.json(res, 404, {
            _tag: "SessionNotFoundError",
            message: "session not found"
          });
        }
        return this.json(res, 200, { location: loc, data: info });
      }
      // /api/session/:id/<sub>
      if (seg.length === 4) {
        const sub = seg[3];
        if (sub === "message" && method === "GET") {
          if (!this.sessions.has(sessionID)) {
            return this.json(res, 404, {
              _tag: "SessionNotFoundError",
              message: "session not found"
            });
          }
          return this.listMessages(sessionID, query, res);
        }
        if (sub === "prompt" && method === "POST") return this.prompt(sessionID, body, res);
        // POST /api/session/:id/shell { command } → 204 (live 2.4.3; the
        // output would follow as session.shell.* events).
        if (sub === "shell" && method === "POST") {
          if (!this.sessions.has(sessionID)) {
            return this.json(res, 404, {
              _tag: "SessionNotFoundError",
              message: "session not found"
            });
          }
          return this.noContent(res);
        }
        if (sub === "interrupt" && method === "POST") {
          if (!this.sessions.has(sessionID)) {
            return this.json(res, 404, {
              _tag: "SessionNotFoundError",
              message: "session not found"
            });
          }
          this.active.delete(sessionID);
          return this.noContent(res);
        }
        if (sub === "model" && method === "POST") {
          const info = this.sessions.get(sessionID);
          if (!info) {
            return this.json(res, 404, {
              _tag: "SessionNotFoundError",
              message: "session not found"
            });
          }
          const m = isRecord(body) ? body.model : undefined;
          if (isModelRef(m)) info.model = m;
          return this.noContent(res);
        }
        // POST /api/session/:id/agent – agent switch (204, no event;
        // tests can send the confirmation event themselves via sendEvent()).
        if (sub === "agent" && method === "POST") {
          const info = this.sessions.get(sessionID);
          if (!info) {
            return this.json(res, 404, {
              _tag: "SessionNotFoundError",
              message: "session not found"
            });
          }
          const a = isRecord(body) ? body.agent : undefined;
          if (typeof a === "string" && a.length > 0) info.agent = a;
          return this.noContent(res);
        }
        // GET /api/session/:id/diff?from=msg_… → flat { data: FileDiff.Info[] }
        if (sub === "diff" && method === "GET") {
          if (query.from && !query.from.startsWith("msg_")) {
            return this.json(res, 400, {
              _tag: "InvalidRequestError",
              message: 'Expected a string starting with "msg_"\n  at ["from"]',
              kind: "Query"
            });
          }
          return this.json(res, 200, { data: query.from ? (this.diffs.get(sessionID) ?? []) : [] });
        }
        // GET /api/session/:id/form (server 2.3.2: pending questions)
        if (sub === "form" && method === "GET") {
          if (!this.sessions.has(sessionID)) {
            return this.json(res, 404, {
              _tag: "SessionNotFoundError",
              message: "session not found"
            });
          }
          return this.json(res, 200, {
            location: loc,
            data: this.forms.get(sessionID) ?? []
          });
        }
      }
      // /api/session/:id/form/:formID/reply (server 2.3.2: question form)
      if (seg.length === 6 && seg[4] === "form" && seg[5] === "reply" && method === "POST") {
        if (!this.sessions.has(sessionID)) {
          return this.json(res, 404, {
            _tag: "SessionNotFoundError",
            message: "session not found"
          });
        }
        return this.noContent(res);
      }
      // /api/session/:id/permission|question/:rid/reply
      if (seg.length === 6 && seg[5] === "reply" && method === "POST") {
        if (!this.sessions.has(sessionID)) {
          return this.json(res, 404, {
            _tag: "SessionNotFoundError",
            message: "session not found"
          });
        }
        // Permission reply: server 2.4.x expects `decision`, 2.3.x `reply`
        // (live verified: wrong key → 400 "Missing key").
        if (seg[3] === "permission") {
          const key = this.legacyPermissionReply ? "reply" : "decision";
          if (!isRecord(body) || typeof body[key] !== "string") {
            return this.json(res, 400, {
              _tag: "InvalidRequestError",
              message: `Missing key\n  at ["${key}"]`,
              kind: "Payload"
            });
          }
        }
        return this.noContent(res);
      }
    }

    this.json(res, 404, { _tag: "NotFound", message: "not found" });
  }

  private listSessions(query: Record<string, string | null>, res: ServerResponse): void {
    const loc = { directory: this.directory };
    const search = query.search;
    const limit = query.limit ? Number.parseInt(query.limit, 10) : undefined;
    let list = [...this.sessions.values()];
    // Like server 2.3.2: `directory` filters exactly on location.directory
    // (no sub/parent folders).
    const dir = query.directory;
    if (dir) list = list.filter((info) => info.location?.directory === dir);
    if (search) {
      const s = search.toLowerCase();
      list = list.filter((info) => info.title.toLowerCase().includes(s));
    }
    list.sort((a, b) => b.time.updated - a.time.updated);
    if (Number.isFinite(limit)) list = list.slice(0, (limit as number) | 0);
    this.json(res, 200, { location: loc, data: list });
  }

  /**
   * GET /api/session/:id/message – behaves like the real server 2.3.0:
   * - limit is validated (1..200), above that 400 InvalidRequestError
   * - default order is desc; cursor and order are not combined
   * - response is the direct payload `{ data, cursor }` (no location envelope)
   * - cursor: opaque Base64 value with { order, offset }
   */
  private listMessages(
    sessionID: string,
    query: Record<string, string | null>,
    res: ServerResponse
  ): void {
    const rawLimit = query.limit ?? "200";
    const limit = Number.parseInt(rawLimit, 10);
    if (!Number.isInteger(limit) || limit < 1 || String(limit) !== rawLimit) {
      return this.json(res, 400, {
        _tag: "InvalidRequestError",
        message: 'Expected a number\n  at ["limit"]',
        kind: "Query"
      });
    }
    if (limit > 200) {
      return this.json(res, 400, {
        _tag: "InvalidRequestError",
        message: 'Expected a value less than or equal to 200\n  at ["limit"]',
        kind: "Query"
      });
    }
    // Like the real server: with an existing cursor, the cursor itself
    // determines the order (the order value is encoded in it); without a
    // cursor the query parameter applies with default desc (newest first).
    const decoded = query.cursor ? decodeMockCursor(query.cursor) : null;
    if (query.cursor && !decoded) {
      return this.json(res, 400, {
        _tag: "InvalidCursorError",
        message: 'Invalid cursor\n  at ["cursor"]'
      });
    }
    const order: "asc" | "desc" = decoded ? decoded.order : query.order === "asc" ? "asc" : "desc";
    const descending = order === "desc";
    const all = this.messages.get(sessionID) ?? [];
    const sorted = descending ? [...all].reverse() : all;
    const offset = decoded ? decoded.offset : 0;

    const page = sorted.slice(offset, offset + limit);
    const nextOffset = offset + page.length;
    this.json(res, 200, {
      data: page,
      cursor: {
        previous: null,
        next: nextOffset < sorted.length ? encodeMockCursor(order, nextOffset) : null
      }
    });
  }

  private createSession(body: unknown, res: ServerResponse): void {
    const loc = { directory: this.directory };
    const b = isRecord(body) ? body : {};
    const id = typeof b.id === "string" && b.id.length > 0 ? b.id : `ses_mock_${++this.counter}`;
    const now = Date.now();
    const info: SessionV2Info = {
      id,
      projectID: "proj_mock",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: now, updated: now },
      title: "New session",
      location: isRecord(b.location)
        ? (b.location as SessionV2Info["location"])
        : { directory: this.directory },
      ...(isModelRef(b.model) ? { model: b.model } : {}),
      ...(typeof b.agent === "string" && b.agent.length > 0 ? { agent: b.agent } : {})
    };
    this.sessions.set(id, info);
    this.sendEvent("session.created", { sessionID: id, info });
    this.json(res, 200, { location: loc, data: info });
  }

  private prompt(sessionID: string, body: unknown, res: ServerResponse): void {
    const loc = { directory: this.directory };
    if (!this.sessions.has(sessionID)) {
      return this.json(res, 404, { _tag: "SessionNotFoundError", message: "session not found" });
    }
    const b = isRecord(body) ? body : {};
    // Wire shape like the real server: PromptInput flat (`text`/`files`),
    // nested `prompt` is rejected.
    if (typeof b.text !== "string") {
      return this.json(res, 400, {
        _tag: "InvalidRequestError",
        message: 'Missing key\n  at ["text"]',
        kind: "Payload"
      });
    }
    const prompt: { text: string; files?: unknown[]; metadata?: Record<string, unknown> } = {
      text: b.text
    };
    if (Array.isArray(b.files)) prompt.files = b.files;
    // Live 2.4.3: metadata is stored on the message (echo in the payload).
    if (isRecord(b.metadata)) prompt.metadata = b.metadata;
    const delivery = b.delivery === "steer" ? "steer" : "queue";
    const admittedSeq = ++this.counter;
    const admitted = {
      admittedSeq,
      id: `in_${admittedSeq}`,
      sessionID,
      prompt,
      delivery,
      timeCreated: Date.now()
    };
    this.active.add(sessionID);
    this.sendEvent("session.inbox.enqueued", {
      inboxID: admitted.id,
      sessionID,
      item: { type: "user", payload: prompt, delivery }
    });
    this.json(res, 200, { location: loc, data: admitted });
  }

  private handleSse(res: ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive"
    });
    res.write(": connected\n\n");
    const conn: SseConn = { res, socket: res.socket ?? null };
    this.sseConns.add(conn);
    res.on("close", () => this.sseConns.delete(conn));
  }

  private json(res: ServerResponse, status: number, data: unknown): void {
    const payload = JSON.stringify(data);
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(payload);
  }

  private noContent(res: ServerResponse): void {
    res.writeHead(204);
    res.end();
  }

  private async readBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    if (raw.length === 0) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Opaque pagination cursor (Base64 of { order, offset }). */
function encodeMockCursor(order: "asc" | "desc", offset: number): string {
  return Buffer.from(JSON.stringify({ order, offset }), "utf8").toString("base64");
}

function decodeMockCursor(raw: string): { order: "asc" | "desc"; offset: number } | null {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    if (
      isRecord(decoded) &&
      (decoded.order === "asc" || decoded.order === "desc") &&
      typeof decoded.offset === "number" &&
      Number.isInteger(decoded.offset) &&
      decoded.offset >= 0
    ) {
      return { order: decoded.order, offset: decoded.offset };
    }
  } catch {
    // invalid cursor
  }
  return null;
}

function isModelRef(x: unknown): x is { id: string; providerID: string; variant?: string } {
  return (
    isRecord(x) &&
    typeof x.id === "string" &&
    x.id.length > 0 &&
    typeof x.providerID === "string" &&
    x.providerID.length > 0
  );
}

/** Starts a mock server on a free port. */
export async function startMockOpencode(opts: MockOptions = {}): Promise<MockOpencode> {
  const server = createServer((req, res) => {
    void mock.handle(req, res);
  });
  const mock = new MockOpencode(server, opts);
  server.on("clientError", (_err, socket) => {
    socket.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return mock;
}
