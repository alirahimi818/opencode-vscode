/**
 * Scheduled prompts ("automations", server 2.4.x, experimental API).
 * vscode-free, pure (unit-testable).
 *
 * Wire details (live verified, server 2.4.3):
 * - `POST /api/experimental/automation`
 *   `{ sessionID, name, trigger, action, expires? }` → `{ data: Info }`.
 *   Every action needs a session: without `sessionID` the server answers
 *   400 ("A prompt action needs `to` when there is no session", "A shell
 *   action needs a session", "A prompt to a subagent needs a session to be
 *   its parent").
 * - Triggers: `{ type: "at", at }` (ISO instant, wall-clock
 *   "2027-01-05T09:30" in `tz`, or "in 10 minutes"), `{ type: "every",
 *   every: "2 hours" }` (at least 1 minute), `{ type: "cron", cron }`, each
 *   with an optional `tz` (server default: its own zone); `{ type: "event" }`
 *   is only created by the agent's tool.
 * - Actions: `{ type: "prompt", prompt, to? }` (default target: the
 *   session itself; `to: { subagent }` starts a child session),
 *   `{ type: "shell", command }` (output only in `lastOutput`, nothing in
 *   the chat), `{ type: "code", code }` (agent tool only).
 * - `expires` accepts "in 3 days" and comes back as epoch ms.
 * - Info: `status` active|paused|done (a one-shot `at` is `done` after it
 *   fired), `nextDueAt`, `runCount`, `lastRunAt`, `lastOutcome`
 *   (fired|late|skipped|disabled|failed|expired), `lastOutput`.
 * - `GET …/automation?directory=` does NOT filter (returns all) – the
 *   extension filters by `projectID` itself.
 * - pause/resume: `POST …/{id}/pause|resume` → Info; delete: `DELETE …/{id}`.
 * - No SSE events for automations: lists are refreshed by polling.
 */
import type {
  AutomationActionView,
  AutomationCallView,
  AutomationDraft,
  AutomationTrigger,
  AutomationView,
  ScheduledRun
} from "../protocol";

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function str(x: unknown): string | undefined {
  return typeof x === "string" && x.length > 0 ? x : undefined;
}

function num(x: unknown): number | undefined {
  return typeof x === "number" && Number.isFinite(x) ? x : undefined;
}

const OUTCOMES: ReadonlySet<string> = new Set([
  "fired",
  "late",
  "skipped",
  "disabled",
  "failed",
  "expired"
]);

/** Max length of `lastOutput` sent to the webview. */
const MAX_OUTPUT = 4000;

export function triggerOf(raw: unknown): AutomationTrigger | undefined {
  if (!isRecord(raw)) return undefined;
  const tz = str(raw.tz);
  const withTz = <T extends object>(t: T): T => (tz ? { ...t, tz } : t);
  switch (raw.type) {
    case "at": {
      const at = str(raw.at);
      return at ? withTz({ type: "at" as const, at }) : undefined;
    }
    case "every": {
      const every = str(raw.every);
      return every ? withTz({ type: "every" as const, every }) : undefined;
    }
    case "cron": {
      const cron = str(raw.cron);
      return cron ? withTz({ type: "cron" as const, cron }) : undefined;
    }
    case "event": {
      const server = str(raw.server);
      const event = str(raw.event);
      return server && event ? { type: "event", server, event } : undefined;
    }
    default:
      return undefined;
  }
}

export function actionOf(raw: unknown): AutomationActionView | undefined {
  if (!isRecord(raw)) return undefined;
  switch (raw.type) {
    case "prompt": {
      const prompt = typeof raw.prompt === "string" ? raw.prompt : "";
      const to = isRecord(raw.to) ? raw.to : {};
      const subagent = str(to.subagent);
      const session = str(to.session);
      return {
        type: "prompt",
        prompt,
        ...(subagent ? { subagent } : {}),
        ...(session ? { session } : {})
      };
    }
    case "shell":
      return { type: "shell", command: typeof raw.command === "string" ? raw.command : "" };
    case "code":
      return { type: "code", code: typeof raw.code === "string" ? raw.code : "" };
    default:
      return undefined;
  }
}

/** One automation from the server (`Automation.Info`); undefined = unusable. */
export function toAutomationView(raw: unknown): AutomationView | undefined {
  if (!isRecord(raw)) return undefined;
  const id = str(raw.id);
  const trigger = triggerOf(raw.trigger);
  const action = actionOf(raw.action);
  if (!id || !trigger || !action) return undefined;
  const status =
    raw.status === "paused" || raw.status === "done" ? raw.status : ("active" as const);
  const time = isRecord(raw.time) ? raw.time : {};
  const view: AutomationView = {
    id,
    name: str(raw.name) ?? id,
    projectID: str(raw.projectID) ?? "",
    directory: str(raw.directory) ?? "",
    trigger,
    tz: str(raw.tz) ?? "",
    action,
    status,
    runCount: num(raw.runCount) ?? 0,
    created: num(time.created) ?? 0
  };
  const sessionID = str(raw.sessionID);
  if (sessionID) view.sessionID = sessionID;
  const expires = num(raw.expires);
  if (expires !== undefined) view.expires = expires;
  const nextDueAt = num(raw.nextDueAt);
  if (nextDueAt !== undefined) view.nextDueAt = nextDueAt;
  const lastRunAt = num(raw.lastRunAt);
  if (lastRunAt !== undefined) view.lastRunAt = lastRunAt;
  if (typeof raw.lastOutcome === "string" && OUTCOMES.has(raw.lastOutcome)) {
    view.lastOutcome = raw.lastOutcome as NonNullable<AutomationView["lastOutcome"]>;
  }
  const out = str(raw.lastOutput);
  if (out) view.lastOutput = out.length > MAX_OUTPUT ? out.slice(0, MAX_OUTPUT) + "\n…" : out;
  return view;
}

/**
 * List payload (`{ data: Info[] }` or a bare array) → views, newest first;
 * active ones before paused, finished ones last.
 */
export function toAutomationViews(raw: unknown): AutomationView[] {
  const list = isRecord(raw) && Array.isArray(raw.data) ? raw.data : Array.isArray(raw) ? raw : [];
  const rank = { active: 0, paused: 1, done: 2 } as const;
  return list
    .map(toAutomationView)
    .filter((a): a is AutomationView => a !== undefined)
    .sort((a, b) => rank[a.status] - rank[b.status] || b.created - a.created);
}

/**
 * The agent's own automation tools (server 2.4.3: namespace `automation`,
 * tools create/list/pause/resume/delete; the model sees `automation_create`,
 * the server names it `automation.create`). `create` takes the HTTP body
 * without `sessionID` (`{ name, trigger, action, expires? }`), the others
 * `{ id }`. `list` stays a plain tool row (undefined here).
 */
export function automationCallOf(
  tool: string | undefined,
  input: unknown
): AutomationCallView | undefined {
  const m = /^automation[._](create|pause|resume|delete)$/.exec(tool ?? "");
  if (!m) return undefined;
  const op = m[1] as AutomationCallView["op"];
  const i = isRecord(input) ? input : {};
  if (op !== "create") {
    const id = str(i.id);
    return id ? { op, id } : { op };
  }
  const call: AutomationCallView = { op };
  const name = str(i.name);
  if (name) call.name = name;
  const trigger = triggerOf(i.trigger);
  if (trigger) call.trigger = trigger;
  const action = actionOf(i.action);
  if (action) call.action = action;
  const expires = str(i.expires);
  if (expires) call.expires = expires;
  return call;
}

/** Duration units the form offers ("every N <unit>"). */
export const DURATION_UNITS = ["minutes", "hours", "days"] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];

/** "every" duration for the server: `2 hours`, `1 day`, … */
export function durationText(amount: number, unit: DurationUnit): string {
  const singular = unit.slice(0, -1);
  return `${amount} ${amount === 1 ? singular : unit}`;
}

/** Name rule of the form (also checked again in the message guard). */
export const MAX_AUTOMATION_NAME = 80;

/** Max length of a scheduled prompt / shell command. */
export const MAX_AUTOMATION_TEXT = 20000;

/** Wall-clock date-time as the form produces it (`2027-01-05T09:30`). */
export const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** Five-field cron (minute hour day month weekday), loosely checked. */
export const CRON_EXPR = /^\s*\S+(\s+\S+){4}\s*$/;

/** Relative expiry as the form offers it (`in 7 days`). */
export const EXPIRES_TEXT = /^in \d{1,3} (hours?|days?|weeks?)$/;

/**
 * Validates a draft from the webview (untrusted). Returns an error key
 * reason or null when it is usable.
 */
export function draftProblem(d: AutomationDraft): string | null {
  const name = d.name.trim();
  if (name.length === 0 || name.length > MAX_AUTOMATION_NAME) return "name";
  const tr = d.trigger;
  if (tr.type === "at" && !WALL_CLOCK.test(tr.at)) return "at";
  if (tr.type === "every" && !/^\d{1,4} (minutes?|hours?|days?)$/.test(tr.every)) return "every";
  if (tr.type === "cron" && !CRON_EXPR.test(tr.cron)) return "cron";
  const a = d.action;
  const text = a.type === "prompt" ? a.prompt : a.command;
  if (text.trim().length === 0 || text.length > MAX_AUTOMATION_TEXT) return "action";
  if (d.expires !== undefined && !EXPIRES_TEXT.test(d.expires)) return "expires";
  return null;
}

/** Request body for `POST /api/experimental/automation`. */
export function automationPayload(sessionID: string, d: AutomationDraft): Record<string, unknown> {
  const tr = d.trigger;
  const tz = tr.tz ? { tz: tr.tz } : {};
  const trigger =
    tr.type === "at"
      ? { type: "at", at: tr.at, ...tz }
      : tr.type === "every"
        ? { type: "every", every: tr.every, ...tz }
        : { type: "cron", cron: tr.cron.trim().replace(/\s+/g, " "), ...tz };
  const a = d.action;
  const action =
    a.type === "prompt"
      ? {
          type: "prompt",
          prompt: a.prompt.trim(),
          ...(a.subagent ? { to: { subagent: a.subagent } } : {})
        }
      : { type: "shell", command: a.command.trim() };
  return {
    sessionID,
    name: d.name.trim(),
    trigger,
    action,
    ...(d.expires && tr.type !== "at" ? { expires: d.expires } : {})
  };
}

/**
 * `metadata.automation` of a user message (live verified 2.4.3: the
 * server's runs send `{ id, name, run, dueAt, late }`; "Run now" sends
 * `{ id, name, manual: true }`). History has it on the message, the live
 * inbox event in `payload.metadata`.
 */
export function scheduledRunOf(metadata: unknown): ScheduledRun | undefined {
  if (!isRecord(metadata) || !isRecord(metadata.automation)) return undefined;
  const a = metadata.automation;
  const id = str(a.id);
  if (!id) return undefined;
  const run: ScheduledRun = { id, name: str(a.name) ?? id };
  const n = num(a.run);
  if (n !== undefined) run.run = n;
  if (a.late === true) run.late = true;
  if (a.manual === true) run.manual = true;
  return run;
}

/** Prompts more often than this get a cost / rate-limit warning in the form. */
export const FREQUENT_PROMPT_MINUTES = 15;

/**
 * Shortest gap between two runs in minutes (estimate), undefined for a
 * one-shot or an unreadable trigger. Cron: `*` / `*\/n` / lists in the
 * minute field with every hour, else hourly or slower.
 */
export function runIntervalMinutes(
  tr: AutomationTrigger | AutomationDraft["trigger"]
): number | undefined {
  if (tr.type === "every") {
    const m = /^(\d+)\s+(minute|hour|day)s?$/i.exec(tr.every.trim());
    if (!m) return undefined;
    const n = Number(m[1]);
    const unit = m[2]!.toLowerCase();
    return unit === "minute" ? n : unit === "hour" ? n * 60 : n * 1440;
  }
  if (tr.type !== "cron") return undefined;
  const f = tr.cron.trim().split(/\s+/);
  if (f.length !== 5) return undefined;
  const [min, hour] = f as [string, string];
  const everyHour = hour === "*";
  if (min === "*") return 1;
  const step = /^\*\/(\d+)$/.exec(min);
  if (step) return Number(step[1]);
  if (/^\d+(,\d+)+$/.test(min)) {
    const v = min
      .split(",")
      .map(Number)
      .sort((a, b) => a - b);
    let gap = 60 - v[v.length - 1]! + v[0]!;
    for (let i = 1; i < v.length; i++) gap = Math.min(gap, v[i]! - v[i - 1]!);
    return gap;
  }
  if (everyHour) return 60;
  const hstep = /^\*\/(\d+)$/.exec(hour);
  if (hstep) return Number(hstep[1]) * 60;
  return undefined;
}

/** Remaining time until `expires` as the server's relative text (edit: keep the end). */
export function expiresText(expires: number, now = Date.now()): string | undefined {
  const ms = expires - now;
  if (ms <= 0) return undefined;
  const hours = Math.ceil(ms / 3_600_000);
  if (hours <= 999) return `in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.min(999, Math.ceil(ms / 86_400_000));
  return `in ${days} days`;
}

/** What `newRuns` remembers between two looks. */
export interface RunWatch {
  /** false until the first look (which only records). */
  primed: boolean;
  /** Automation ID → run count at the last look. */
  counts: Map<string, number>;
}

/**
 * Runs since the last look: automations whose `runCount` grew, or new ones
 * that already ran (e.g. "in 1 minute" between two looks). The first look
 * only records. `watch` is updated in place.
 */
export function newRuns(watch: RunWatch, items: AutomationView[]): AutomationView[] {
  const out: AutomationView[] = [];
  for (const a of items) {
    const before = watch.counts.get(a.id);
    if (watch.primed && a.runCount > (before ?? 0) && a.lastRunAt !== undefined) out.push(a);
    watch.counts.set(a.id, a.runCount);
  }
  watch.primed = true;
  return out;
}

/** `{ scheduled }` for a message view / event, or nothing. */
export function scheduledField(metadata: unknown): { scheduled?: ScheduledRun } {
  const run = scheduledRunOf(metadata);
  return run ? { scheduled: run } : {};
}
