/**
 * Mock-OpenCode-Server fuer Integrationstests.
 *
 * Spricht die verifizierten v2-API-Routen (Server 2.3.0, SDK 1.19.6)
 * gegen einen echten HTTP-Stack, damit SessionService, EventStreamService
 * und der echte SDK-Client ohne laufenden OpenCode-Server getestet werden
 * koennen:
 * - HTTP Basic Auth (User "opencode", konfigurierbares Passwort)
 * - Location-Envelope `{ location, data }` auf /api/-Routen
 *   (Ausnahme /message: direkter Payload `{ data, cursor }` wie beim echten Server)
 * - Named Errors `{"_tag","message"}` bei 4xx
 * - SSE unter GET /api/event (`id:` + `data:`-Frames), inkl. Last-Event-ID
 *
 * Kein echter Provider wird aufgerufen; SSE-Events werden von den Tests
 * explizit per `sendEvent()` erzeugt.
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
  /** Letztes Event-Id, das der Client gesendet hat (nur /api/event). */
  lastEventId?: string;
}

export interface MockOptions {
  /** Wenn gesetzt, wird HTTP Basic Auth verlangt (User "opencode"). */
  password?: string;
  /** Modelle fuer GET /api/model. */
  models?: ModelV2Info[];
  /** Agenten fuer GET /api/agent. */
  agents?: AgentV2Info[];
  /** Verzeichnis, das in Envelope-Locations zurueckgegeben wird. */
  directory?: string;
  /** Server 2.3.x: Permission-Antwort mit `reply` statt `decision`. */
  legacyPermissionReply?: boolean;
  /** Verzoeffert passende Routen (Timeout-Tests). */
  slow?: { match: (method: string, path: string) => boolean; ms: number };
}

interface SseConn {
  res: ServerResponse;
  socket: Socket | null;
}

export class MockOpencode {
  /** Basis-URL; verfügbar, sobald der Server laeuft. */
  get baseUrl(): string {
    const addr = this.server.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    return `http://127.0.0.1:${port}`;
  }
  /** Alle Anfragen in Empfangsreihenfolge. */
  readonly requests: RecordedRequest[] = [];
  /** Alle per sendEvent() erzeugten SSE-Events (inkl. zugewiesener id). */
  readonly emitted: Array<{ id: string; type: string; data: unknown }> = [];
  /** Last-Event-ID je /api/event-Verbindung (undefined = keine gesendet). */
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
  /** Dateiänderungen je Session (GET /api/session/:id/diff, Server 2.4.3). */
  private readonly diffs = new Map<string, Array<Record<string, unknown>>>();
  /** Subagent-Jobs (GET /api/experimental/job, Server 2.4.3). */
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

  // ---- Test-Aufriss -------------------------------------------------------

  /** Session in den Mock einspielen (z. B. fuer Historie-Tests). */
  addSession(info: SessionV2Info): void {
    this.sessions.set(info.id, info);
  }

  /** Nachrichtenhistorie einer Session setzen. */
  setMessages(sessionID: string, msgs: SessionMessage[]): void {
    this.messages.set(sessionID, msgs);
  }

  /** Session als aktiv (nicht idle) markieren. */
  markActive(sessionID: string, active: boolean): void {
    if (active) this.active.add(sessionID);
    else this.active.delete(sessionID);
  }

  /** Frage-Forms der Session setzen (Form-List-Endpunkt, Server 2.3.2). */
  setForms(sessionID: string, forms: Array<Record<string, unknown>>): void {
    if (forms.length === 0) this.forms.delete(sessionID);
    else this.forms.set(sessionID, forms);
  }

  /** Dateiänderungen einer Session setzen (`FileDiff.Info[]`). */
  setDiff(sessionID: string, files: Array<Record<string, unknown>>): void {
    this.diffs.set(sessionID, files);
  }

  /**
   * Subagent-Job anlegen (kind "subagent", Job-ID = Kind-Session). Wie der
   * echte Server listet GET /api/experimental/job nur laufende Jobs.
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

  /** Anzahl offener SSE-Verbindungen. */
  get sseConnectionCount(): number {
    return this.sseConns.size;
  }

  /** Sende ein Event an alle offenen SSE-Verbindungen; liefert die Event-Id. */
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

  /** Beendet alle SSE-Verbindungen sauber (Stream-Ende). */
  endSse(): void {
    for (const c of [...this.sseConns]) {
      this.sseConns.delete(c);
      if (!c.res.writableEnded) c.res.end();
    }
  }

  /** Trennt alle SSE-Verbindungen abrupt (Socket-Destruktion). */
  dropSse(): void {
    for (const c of [...this.sseConns]) {
      this.sseConns.delete(c);
      c.socket?.destroy();
    }
  }

  /** Beendet den Server und alle Verbindungen. */
  async stop(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.endSse();
    const server = this.server;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // ---- HTTP-Handling -------------------------------------------------------

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const lastEventId = req.headers["last-event-id"];

    // Auth pruefen (vor der Routing-Antwort).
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

    // Jobs-API (experimentell, Server 2.4.3, live verifiziert)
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
        // POST /api/session/:id/agent – Agenten-Wechsel (204, kein Event;
        // Tests koennen das Bestaetigungs-Event selbst per sendEvent() senden).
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
        // GET /api/session/:id/diff?from=msg_… → flach { data: FileDiff.Info[] }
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
        // GET /api/session/:id/form (Server 2.3.2: ausstehende Fragen)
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
      // /api/session/:id/form/:formID/reply (Server 2.3.2: Frage-Form)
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
        // Permission-Antwort: Server 2.4.x verlangt `decision`, 2.3.x `reply`
        // (live verifiziert: falscher Schlüssel → 400 „Missing key“).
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
    // Wie Server 2.3.2: `directory` filtert exakt auf location.directory
    // (keine Unter-/Elternordner).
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
   * GET /api/session/:id/message – Verhalten wie der echte Server 2.3.0:
   * - limit wird validiert (1..200), darüber 400 InvalidRequestError
   * - Default-Order ist desc; cursor und order werden nicht kombiniert
   * - Antwort ist der direkte Payload `{ data, cursor }` (kein Location-Envelope)
   * - cursor: opaker Base64-Wert mit { order, offset }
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
    // Wie beim echten Server: bei vorhandenem Cursor bestimmt der Cursor
    // selbst die Order (der Order-Wert ist darin kodiert); ohne Cursor gilt
    // der Query-Parameter mit Default desc (neueste zuerst).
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
      title: "Neue Sitzung",
      location: isRecord(b.location)
        ? (b.location as SessionV2Info["location"])
        : { directory: this.directory },
      ...(isModelRef(b.model) ? { model: b.model } : {})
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
    // Wire-Shape wie beim echten Server: PromptInput flach (`text`/`files`),
    // verschachteltes `prompt` wird abgelehnt.
    if (typeof b.text !== "string") {
      return this.json(res, 400, {
        _tag: "InvalidRequestError",
        message: 'Missing key\n  at ["text"]',
        kind: "Payload"
      });
    }
    const prompt: { text: string; files?: unknown[] } = { text: b.text };
    if (Array.isArray(b.files)) prompt.files = b.files;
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

/** Opaquer Paginierungs-Cursor (Base64 von { order, offset }). */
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
    // ungueltiger Cursor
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

/** Startet einen Mock-Server auf einem freien Port. */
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
