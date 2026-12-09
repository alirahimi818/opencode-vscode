/**
 * Scheduled prompts ("automations") in the webview: one modal with two
 * views – the list (status, schedule, next/last run, output; pause, resume,
 * delete, open the chat) and the form for a new schedule. Holds only view
 * state; data arrives as `automations` / `automationCreated`, actions go to
 * the extension as `listAutomations` / `createAutomation` /
 * `automationAction` / `switchSession`.
 */
import type {
  AutomationDraft,
  AutomationTrigger,
  AutomationView,
  WebviewToExtension
} from "../protocol";
import { intlTag, t, type CatalogKey, type Locale } from "../i18n";
import { el, icon, iconButton } from "./render";
import { expiresText, FREQUENT_PROMPT_MINUTES, runIntervalMinutes } from "../chat/automations";

type Post = (msg: WebviewToExtension) => void;
type View = "list" | "create";
type Scope = "chat" | "project";
type WhenKind = "once" | "repeat" | "cron";
type Unit = "minutes" | "hours" | "days";

/** Refresh while the modal is open (the server sends no automation events). */
export const AUTOMATION_POLL_MS = 15_000;

/** The browser's time zone (sent with every trigger, shown in the summary). */
export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

/** Time zones for the form's select (local first; empty when Intl lacks the list). */
export function timeZones(): string[] {
  try {
    const list = (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.(
      "timeZone"
    );
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** `Date` → wall-clock value of `<input type="datetime-local">`. */
export function toWallClock(d: Date): string {
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

/** Wall-clock value → local `Date` (NaN date when malformed). */
function fromWallClock(v: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return new Date(NaN);
  return new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
}

function formatDateTime(d: Date, locale: Locale): string {
  return d.toLocaleString(intlTag(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {})
  });
}

/** "in 2 hours" / "5 minutes ago" (Intl.RelativeTimeFormat). */
export function formatFromNow(ts: number, locale: Locale, now = Date.now()): string {
  const diff = ts - now;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(intlTag(locale), { numeric: "auto" });
  if (abs < 60_000) return rtf.format(Math.round(diff / 1000), "second");
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), "minute");
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), "hour");
  return rtf.format(Math.round(diff / 86_400_000), "day");
}

function weekdayName(day: number, locale: Locale): string {
  // 2023-01-01 was a Sunday (cron weekday 0).
  return new Date(2023, 0, 1 + (day % 7)).toLocaleDateString(intlTag(locale), {
    weekday: "long"
  });
}

const UNIT_KEYS: Record<Unit, [CatalogKey, CatalogKey]> = {
  minutes: ["autoUnitMinute", "autoUnitMinutes"],
  hours: ["autoUnitHour", "autoUnitHours"],
  days: ["autoUnitDay", "autoUnitDays"]
};

/** "2 hours" (server form) → localized "2 hours" / "2 Stunden". */
function localizeDuration(every: string, locale: Locale): string {
  const m = /^(\d+)\s+(minute|hour|day)s?$/i.exec(every.trim());
  if (!m) return every;
  const n = Number(m[1]);
  const unit = (m[2]!.toLowerCase() + "s") as Unit;
  const [one, many] = UNIT_KEYS[unit];
  return `${n} ${t(locale, n === 1 ? one : many)}`;
}

/**
 * Human text for a trigger: common cron shapes are spelled out
 * ("Weekdays at 09:00"), anything else shows the expression.
 */
export function describeTrigger(tr: AutomationTrigger, locale: Locale): string {
  switch (tr.type) {
    case "at": {
      const d = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(tr.at)
        ? fromWallClock(tr.at)
        : new Date(tr.at);
      const when = Number.isNaN(d.getTime()) ? tr.at : formatDateTime(d, locale);
      return t(locale, "autoDescOnce", { when });
    }
    case "every":
      return t(locale, "autoDescEvery", { every: localizeDuration(tr.every, locale) });
    case "cron":
      return describeCron(tr.cron, locale);
    case "event":
      return t(locale, "autoDescEvent", { event: `${tr.server} · ${tr.event}` });
  }
}

export function describeCron(expr: string, locale: Locale): string {
  const f = expr.trim().split(/\s+/);
  const fallback = t(locale, "autoDescCron", { cron: expr.trim() });
  if (f.length !== 5) return fallback;
  const [min, hour, dom, mon, dow] = f as [string, string, string, string, string];
  const num = (x: string): boolean => /^\d{1,2}$/.test(x);
  const rest = dom === "*" && mon === "*" && dow === "*";
  // "*/5 * * * *" → every 5 minutes, "0 */2 * * *" → every 2 hours.
  const minStep = /^\*\/(\d{1,2})$/.exec(min);
  if (minStep && hour === "*" && rest) {
    return t(locale, "autoDescEvery", { every: localizeDuration(`${minStep[1]} minutes`, locale) });
  }
  const hourStep = /^\*\/(\d{1,2})$/.exec(hour);
  if (min === "0" && hourStep && rest) {
    return t(locale, "autoDescEvery", { every: localizeDuration(`${hourStep[1]} hours`, locale) });
  }
  if (!num(min)) return fallback;
  if (hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    return t(locale, "autoDescHourly", { minute: pad(+min) });
  }
  if (!num(hour) || dom !== "*" || mon !== "*") return fallback;
  const time = `${pad(+hour)}:${pad(+min)}`;
  if (dow === "*") return t(locale, "autoDescDaily", { time });
  if (dow === "1-5") return t(locale, "autoDescWeekdays", { time });
  if (/^\d$/.test(dow)) {
    return t(locale, "autoDescWeekly", { day: weekdayName(+dow, locale), time });
  }
  return fallback;
}

function button(label: string, onClick: () => void, cls = ""): HTMLButtonElement {
  const b = el("button", "cm-btn" + (cls ? " " + cls : ""), label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

/** Segmented control; returns the wrapper and a setter for the active value. */
function segmented<T extends string>(
  options: [T, string][],
  value: T,
  onChange: (v: T) => void,
  label: string
): HTMLElement {
  const wrap = el("div", "cm-seg auto-seg");
  wrap.setAttribute("role", "radiogroup");
  wrap.setAttribute("aria-label", label);
  for (const [v, text] of options) {
    const b = el("button", "cm-btn cm-seg-btn" + (v === value ? " active" : ""), text);
    b.type = "button";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(v === value));
    b.dataset.value = v;
    b.addEventListener("click", () => {
      for (const o of Array.from(wrap.children)) {
        const on = (o as HTMLElement).dataset.value === v;
        o.classList.toggle("active", on);
        o.setAttribute("aria-checked", String(on));
      }
      onChange(v);
    });
    wrap.appendChild(b);
  }
  return wrap;
}

function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const wrap = el("div", "auto-field");
  wrap.appendChild(el("div", "auto-label", label));
  wrap.appendChild(control);
  if (hint) wrap.appendChild(hintEl(hint));
  return wrap;
}

/** Hint line; its own text direction (English hint in an RTL layout). */
function hintEl(text: string): HTMLElement {
  const h = el("div", "auto-hint", text);
  h.dir = "auto";
  return h;
}

function chip(label: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", "auto-chip", label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

/** Form state (kept while the modal is open; reset on each "New"). */
interface FormState {
  name: string;
  nameTouched: boolean;
  what: "prompt" | "shell";
  prompt: string;
  command: string;
  subagent: string;
  when: WhenKind;
  at: string;
  everyN: number;
  everyUnit: Unit;
  cron: string;
  /** "" = never, "in N days", or KEEP_EXPIRES (edit: keep the old end). */
  expires: string;
  /** Edit: the old end (epoch ms) for KEEP_EXPIRES. */
  keepExpires?: number;
  /** Time zone of "once" and cron triggers. */
  tz: string;
}

/** Expiry select value: keep the edited schedule's end. */
const KEEP_EXPIRES = "keep";

const CRON_PRESETS: [string, CatalogKey][] = [
  ["0 9 * * 1-5", "autoPresetWeekdays"],
  ["0 9 * * *", "autoPresetDaily"],
  ["0 * * * *", "autoPresetHourly"],
  ["0 9 * * 1", "autoPresetMondays"]
];

const EXPIRY_OPTIONS: [string, CatalogKey][] = [
  ["", "autoExpiresNever"],
  ["in 1 day", "autoExpires1d"],
  ["in 7 days", "autoExpires7d"],
  ["in 30 days", "autoExpires30d"]
];

/** Default name from the prompt: its first words. */
export function nameFromText(text: string, max = 50): string {
  const line = (text.trim().split(/\r?\n/)[0] ?? "").replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  // Cut at a word boundary; a single huge word is cut hard.
  const cut = line.slice(0, max + 1);
  const space = cut.lastIndexOf(" ");
  return (
    (space > max / 2 ? cut.slice(0, space) : line.slice(0, max)).replace(/[\s,.;:–-]+$/, "") + "…"
  );
}

export class AutomationModal {
  private overlay: HTMLElement | null = null;
  private body: HTMLElement | null = null;
  private headTitle: HTMLElement | null = null;
  private headActions: HTMLElement | null = null;
  private view: View = "list";
  private scope: Scope | null = null;
  private items: AutomationView[] = [];
  private agents: string[] = [];
  private error: string | undefined;
  private loaded = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private form: FormState = AutomationModal.emptyForm();
  private submitting = false;
  private formError: HTMLElement | null = null;
  private submitBtn: HTMLButtonElement | null = null;
  private summary: HTMLElement | null = null;
  /** Delete pressed once (id → reset timer): the second press deletes. */
  private armedDelete: { id: string; timer: ReturnType<typeof setTimeout> } | null = null;
  /** Called after a successful create from the composer (clears it). */
  private onCreated: (() => void) | null = null;
  /** The schedule being edited (form saves = replace), null = new one. */
  private editing: AutomationView | null = null;
  private serverLifetime: "window" | undefined;
  private warnEl: HTMLElement | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly locale: Locale,
    private readonly post: Post,
    /** Session of the webview (null = empty chat). */
    private readonly sessionID: () => string | null,
    /** Called whenever the item list changes (header badge). */
    private readonly onItems: (items: AutomationView[]) => void = () => {},
    /** Puts text into the composer (a command's output). */
    private readonly insert: (text: string) => void = () => {}
  ) {}

  private static emptyForm(): FormState {
    const at = new Date(Date.now() + 60 * 60_000);
    at.setSeconds(0, 0);
    return {
      name: "",
      nameTouched: false,
      what: "prompt",
      prompt: "",
      command: "",
      subagent: "",
      when: "once",
      at: toWallClock(at),
      everyN: 1,
      everyUnit: "hours",
      cron: "0 9 * * 1-5",
      expires: "",
      tz: localTimeZone()
    };
  }

  get isOpen(): boolean {
    return this.overlay !== null;
  }

  /** Items of the current chat / project (for the header badge). */
  get all(): AutomationView[] {
    return this.items;
  }

  /** Opens the list, or the form (`prefill` = prompt text from the composer). */
  open(view: View = "list", prefill?: string, onCreated?: () => void): void {
    if (!this.overlay) this.build();
    this.onCreated = onCreated ?? null;
    if (view === "create") this.startCreate(prefill);
    else this.show("list");
    this.post({ type: "listAutomations" });
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => this.post({ type: "listAutomations" }), AUTOMATION_POLL_MS);
  }

  close(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.armedDelete) clearTimeout(this.armedDelete.timer);
    this.armedDelete = null;
    this.overlay?.remove();
    this.overlay = null;
    this.body = null;
    this.submitting = false;
  }

  /** `automations` message from the extension. */
  setData(
    items: AutomationView[],
    agents: string[],
    error?: string,
    serverLifetime?: "window"
  ): void {
    this.items = items;
    this.agents = agents;
    this.error = error;
    this.serverLifetime = serverLifetime;
    this.loaded = true;
    this.onItems(items);
    if (this.overlay && this.view === "list") this.renderList();
    if (this.overlay && this.view === "create") this.refreshAgentSelect();
  }

  /** `automationCreated` message: close the form on success, else show the error. */
  setCreated(ok: boolean, error?: string): void {
    this.submitting = false;
    if (!this.overlay || this.view !== "create") return;
    if (ok) {
      this.onCreated?.();
      this.onCreated = null;
      // An edit stays in its scope (the schedule may belong to another chat).
      if (!this.editing) this.scope = "chat";
      this.editing = null;
      this.show("list");
      return;
    }
    this.showFormError(error ?? t(this.locale, "autoCreateFailed"));
    if (this.submitBtn) {
      this.submitBtn.disabled = false;
      this.submitBtn.textContent = t(this.locale, this.editing ? "autoSave" : "autoCreate");
    }
  }

  // ---- frame ---------------------------------------------------------------

  private build(): void {
    const L = this.locale;
    const overlay = el("div", "auto-modal");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", t(L, "autoTitle"));
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) this.close();
    });
    overlay.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (this.view === "create" && this.items.length > 0) this.show("list");
      else this.close();
    });
    const box = el("div", "auto-box");
    const head = el("div", "auto-head");
    this.headTitle = el("div", "auto-title");
    this.headActions = el("div", "auto-head-actions");
    head.append(this.headTitle, this.headActions);
    const body = el("div", "auto-body");
    box.append(head, body);
    overlay.appendChild(box);
    this.overlay = overlay;
    this.body = body;
    this.root.appendChild(overlay);
  }

  private show(view: View): void {
    this.view = view;
    if (view === "list") this.renderList();
    else this.renderForm();
  }

  private renderHead(view: View): void {
    const L = this.locale;
    const title = this.headTitle;
    const actions = this.headActions;
    if (!title || !actions) return;
    title.replaceChildren();
    actions.replaceChildren();
    if (view === "create") {
      if (this.items.length > 0 || this.loaded) {
        const back = iconButton("chevron-left", t(L, "autoBack"), () => this.show("list"));
        back.classList.add("auto-back");
        title.appendChild(back);
      }
      title.append(
        icon("clock", 15),
        el("span", undefined, t(L, this.editing ? "autoEditTitle" : "autoNewTitle"))
      );
    } else {
      title.append(icon("clock", 15), el("span", undefined, t(L, "autoTitle")));
      const add = button(t(L, "autoNew"), () => this.startCreate(), "primary cm-btn-small");
      add.prepend(icon("plus", 12));
      actions.appendChild(add);
    }
    actions.appendChild(iconButton("x", t(L, "close"), () => this.close()));
  }

  // ---- list ----------------------------------------------------------------

  private renderList(): void {
    const body = this.body;
    if (!body) return;
    const L = this.locale;
    this.renderHead("list");
    const scroll = body.scrollTop;
    body.replaceChildren();
    if (this.error) {
      const err = el("div", "auto-banner error");
      err.append(icon("alert", 13), el("span", undefined, this.error));
      body.appendChild(err);
    }
    if (!this.loaded) {
      body.appendChild(el("div", "auto-loading", t(L, "autoLoading")));
      return;
    }
    if (this.serverLifetime === "window" && this.items.some((a) => a.status === "active")) {
      body.appendChild(this.lifetimeBanner());
    }
    const sid = this.sessionID();
    const inChat = sid ? this.items.filter((a) => a.sessionID === sid) : [];
    // Default scope: this chat when it has schedules, else the project.
    const scope: Scope = this.scope ?? (inChat.length > 0 ? "chat" : "project");
    if (sid && this.items.length > 0) {
      const bar = el("div", "auto-scope");
      bar.appendChild(
        segmented<Scope>(
          [
            ["chat", t(L, "autoScopeChat", { n: inChat.length })],
            ["project", t(L, "autoScopeProject", { n: this.items.length })]
          ],
          scope,
          (v) => {
            this.scope = v;
            this.renderList();
          },
          t(L, "autoScopeLabel")
        )
      );
      body.appendChild(bar);
    }
    const shown = scope === "chat" && sid ? inChat : this.items;
    if (shown.length === 0) {
      body.appendChild(this.emptyState(scope === "chat" && this.items.length > 0));
      return;
    }
    const list = el("ul", "auto-list");
    for (const a of shown) list.appendChild(this.row(a, sid));
    body.appendChild(list);
    body.scrollTop = scroll;
  }

  /** The server stops with VS Code: due runs then come late. */
  private lifetimeBanner(): HTMLElement {
    const b = el("div", "auto-banner warn");
    const text = el("span", undefined, t(this.locale, "autoServerWindow"));
    text.dir = "auto";
    b.append(icon("alert", 13), text);
    return b;
  }

  private emptyState(onlyThisChat: boolean): HTMLElement {
    const L = this.locale;
    const box = el("div", "auto-empty");
    const art = el("div", "auto-empty-icon");
    art.appendChild(icon("clock", 26));
    box.append(
      art,
      el("div", "auto-empty-title", t(L, onlyThisChat ? "autoEmptyChat" : "autoEmptyTitle")),
      el("div", "auto-empty-text", t(L, "autoEmptyText"))
    );
    const go = button(t(L, "autoEmptyCta"), () => this.startCreate(), "primary");
    go.prepend(icon("plus", 12));
    box.appendChild(go);
    return box;
  }

  private row(a: AutomationView, currentSession: string | null): HTMLElement {
    const L = this.locale;
    const li = el("li", "auto-item " + a.status);
    li.dataset.id = a.id;

    const top = el("div", "auto-item-top");
    const name = el("span", "auto-name", a.name);
    name.dir = "auto";
    const status = el(
      "span",
      "auto-status " + a.status,
      t(L, a.status === "active" ? "autoActive" : a.status === "paused" ? "autoPaused" : "autoDone")
    );
    top.append(name, status);
    const tools = el("div", "auto-tools");
    if (a.sessionID && (a.action.type === "prompt" || a.action.type === "shell")) {
      tools.appendChild(
        iconButton("send", t(L, "autoRunNow"), () => {
          this.post({ type: "automationAction", id: a.id, op: "run" });
          this.close();
        })
      );
    }
    if (AutomationModal.editable(a)) {
      tools.appendChild(iconButton("pencil", t(L, "autoEdit"), () => this.startEdit(a)));
    }
    if (a.status !== "done") {
      const paused = a.status === "paused";
      tools.appendChild(
        iconButton(paused ? "play" : "pause", t(L, paused ? "autoResume" : "autoPause"), () =>
          this.post({ type: "automationAction", id: a.id, op: paused ? "resume" : "pause" })
        )
      );
    }
    if (a.sessionID && a.sessionID !== currentSession) {
      const sid = a.sessionID;
      tools.appendChild(
        iconButton("chat", t(L, "autoOpenChat"), () => {
          this.post({ type: "switchSession", sessionID: sid });
          this.close();
        })
      );
    }
    tools.appendChild(this.deleteButton(a.id));
    top.appendChild(tools);
    li.appendChild(top);

    const when = el("div", "auto-when");
    const whenText = el("span", undefined, describeTrigger(a.trigger, L));
    whenText.dir = "auto";
    when.append(icon("clock", 12), whenText);
    const localTz = localTimeZone();
    if (a.tz && a.tz !== localTz && a.trigger.type !== "every" && a.trigger.type !== "event") {
      when.appendChild(el("span", "auto-tz", a.tz));
    }
    li.appendChild(when);

    li.appendChild(this.actionPreview(a));

    const meta = el("div", "auto-meta");
    const add = (label: string, value: string, cls = "", title?: string): void => {
      const m = el("span", "auto-meta-item" + (cls ? " " + cls : ""));
      const v = el("span", "auto-meta-value", value);
      // Mixed text ("1 hour ago · ran") must not be reordered in RTL.
      v.dir = "auto";
      m.append(el("span", "auto-meta-label", label), v);
      if (title) m.title = title;
      meta.appendChild(m);
    };
    if (a.status === "active" && a.nextDueAt !== undefined) {
      add(
        t(L, "autoNext"),
        formatFromNow(a.nextDueAt, L),
        "next",
        formatDateTime(new Date(a.nextDueAt), L)
      );
    }
    if (a.lastRunAt !== undefined) {
      const outcome = a.lastOutcome ? " · " + this.outcomeText(a.lastOutcome) : "";
      add(
        t(L, "autoLast"),
        formatFromNow(a.lastRunAt, L) + outcome,
        a.lastOutcome === "failed" ? "bad" : a.lastOutcome === "fired" ? "good" : "",
        formatDateTime(new Date(a.lastRunAt), L)
      );
    }
    add(t(L, "autoRuns"), String(a.runCount));
    if (a.expires !== undefined && a.status !== "done") {
      add(t(L, "autoExpires"), formatDateTime(new Date(a.expires), L));
    }
    if (a.sessionID && a.sessionID !== currentSession) {
      add(t(L, "autoChat"), a.sessionTitle ?? a.sessionID);
    }
    li.appendChild(meta);

    if (a.lastOutput) {
      const det = el("details", "auto-output");
      det.appendChild(el("summary", undefined, t(L, "autoLastOutput")));
      det.appendChild(el("pre", "auto-output-pre", a.lastOutput));
      const output = a.lastOutput;
      const ins = button(
        t(L, "autoInsertOutput"),
        () => {
          const outcome = a.lastOutcome ? this.outcomeText(a.lastOutcome) : "";
          const head = t(L, "autoOutputQuote", { name: a.name, outcome }).replace(" ()", "");
          this.insert(`${head}\n\n\`\`\`\n${output.replace(/\n+$/, "")}\n\`\`\`\n`);
          this.close();
        },
        "ghost cm-btn-small auto-insert"
      );
      ins.prepend(icon("chat", 12));
      det.appendChild(ins);
      li.appendChild(det);
    }
    return li;
  }

  private actionPreview(a: AutomationView): HTMLElement {
    const L = this.locale;
    const act = a.action;
    const box = el("div", "auto-what " + act.type);
    if (act.type === "prompt") {
      if (act.subagent) {
        const to = el("span", "auto-to");
        to.append(icon("agents", 11), el("span", undefined, act.subagent));
        box.appendChild(to);
      }
      const text = el("div", "auto-prompt", act.prompt);
      text.dir = "auto";
      box.appendChild(text);
    } else if (act.type === "shell") {
      const cmd = el("code", "auto-cmd", act.command);
      cmd.dir = "ltr";
      box.append(icon("terminal", 12), cmd);
    } else {
      box.append(icon("tool", 12), el("span", "auto-code", t(L, "autoCodeAction")));
      box.title = act.code;
    }
    return box;
  }

  private outcomeText(o: NonNullable<AutomationView["lastOutcome"]>): string {
    const keys: Record<typeof o, CatalogKey> = {
      fired: "autoOutcomeFired",
      late: "autoOutcomeLate",
      skipped: "autoOutcomeSkipped",
      disabled: "autoOutcomeDisabled",
      failed: "autoOutcomeFailed",
      expired: "autoOutcomeExpired"
    };
    return t(this.locale, keys[o]);
  }

  /** Delete needs a second press within 4 s ("Delete?"). */
  private deleteButton(id: string): HTMLElement {
    const L = this.locale;
    if (this.armedDelete?.id === id) {
      const confirm = button(
        t(L, "autoDeleteConfirm"),
        () => {
          if (this.armedDelete) clearTimeout(this.armedDelete.timer);
          this.armedDelete = null;
          this.post({ type: "automationAction", id, op: "delete" });
        },
        "danger cm-btn-small auto-delete-confirm"
      );
      return confirm;
    }
    return iconButton("trash", t(L, "autoDelete"), () => {
      if (this.armedDelete) clearTimeout(this.armedDelete.timer);
      this.armedDelete = {
        id,
        timer: setTimeout(() => {
          this.armedDelete = null;
          if (this.view === "list") this.renderList();
        }, 4000)
      };
      this.renderList();
      this.body?.querySelector<HTMLButtonElement>(".auto-delete-confirm")?.focus();
    });
  }

  // ---- form ----------------------------------------------------------------

  /** Form fields can represent it (agent-only triggers/actions cannot). */
  private static editable(a: AutomationView): boolean {
    return a.trigger.type !== "event" && a.action.type !== "code" && a.sessionID !== undefined;
  }

  /** Opens the form with an existing schedule (saving replaces it). */
  private startEdit(a: AutomationView): void {
    const f = AutomationModal.emptyForm();
    f.name = a.name;
    f.nameTouched = true;
    const act = a.action;
    if (act.type === "prompt") {
      f.what = "prompt";
      f.prompt = act.prompt;
      f.subagent = act.subagent ?? "";
    } else if (act.type === "shell") {
      f.what = "shell";
      f.command = act.command;
    }
    const tr = a.trigger;
    if (tr.type === "at") {
      f.when = "once";
      const d = new Date(tr.at);
      f.at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(tr.at)
        ? tr.at
        : Number.isNaN(d.getTime())
          ? f.at
          : toWallClock(d);
    } else if (tr.type === "every") {
      f.when = "repeat";
      const m = /^(\d+)\s+(minute|hour|day)s?$/i.exec(tr.every.trim());
      if (m) {
        f.everyN = Number(m[1]);
        f.everyUnit = (m[2]!.toLowerCase() + "s") as Unit;
      }
    } else if (tr.type === "cron") {
      f.when = "cron";
      f.cron = tr.cron;
    }
    const tz = (tr.type !== "event" ? tr.tz : undefined) ?? a.tz;
    if (tz) f.tz = tz;
    if (a.expires !== undefined) {
      f.expires = KEEP_EXPIRES;
      f.keepExpires = a.expires;
    }
    this.form = f;
    this.editing = a;
    this.onCreated = null;
    this.submitting = false;
    this.show("create");
  }

  private startCreate(prefill?: string): void {
    this.editing = null;
    this.form = AutomationModal.emptyForm();
    if (prefill && prefill.trim()) {
      this.form.prompt = prefill.trim();
      this.form.name = nameFromText(prefill);
    }
    this.submitting = false;
    this.show("create");
  }

  private renderForm(): void {
    const body = this.body;
    if (!body) return;
    const L = this.locale;
    const f = this.form;
    this.renderHead("create");
    body.replaceChildren();
    const form = el("form", "auto-form");
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      this.submit();
    });

    // Name
    const name = document.createElement("input");
    name.className = "cm-input";
    name.value = f.name;
    name.maxLength = 80;
    name.placeholder = t(L, "autoNamePlaceholder");
    name.dir = "auto";
    name.addEventListener("input", () => {
      f.name = name.value;
      f.nameTouched = name.value.trim().length > 0;
    });
    form.appendChild(field(t(L, "autoName"), name));

    // What
    const whatBox = el("div", "auto-what-box");
    const whatControls = el("div", "auto-subfield");
    const renderWhat = (): void => {
      whatControls.replaceChildren();
      if (f.what === "prompt") {
        const ta = document.createElement("textarea");
        ta.className = "cm-input auto-textarea";
        ta.rows = 4;
        ta.value = f.prompt;
        ta.dir = "auto";
        ta.placeholder = t(L, "autoPromptPlaceholder");
        ta.addEventListener("input", () => {
          f.prompt = ta.value;
          if (!f.nameTouched) {
            f.name = nameFromText(ta.value);
            name.value = f.name;
          }
          this.updateSummary();
        });
        whatControls.appendChild(ta);
        whatControls.appendChild(hintEl(t(L, "autoPromptHint")));
        const target = el("div", "auto-inline");
        target.appendChild(el("span", "auto-inline-label", t(L, "autoSendTo")));
        const sel = document.createElement("select");
        sel.className = "cm-input auto-select auto-agent-select";
        this.fillAgentSelect(sel);
        sel.addEventListener("change", () => {
          f.subagent = sel.value;
          this.updateSummary();
        });
        target.appendChild(sel);
        whatControls.appendChild(target);
      } else {
        const cmd = document.createElement("input");
        cmd.className = "cm-input auto-mono";
        cmd.value = f.command;
        cmd.placeholder = "npm test";
        cmd.spellcheck = false;
        cmd.addEventListener("input", () => {
          f.command = cmd.value;
          if (!f.nameTouched) {
            f.name = nameFromText(cmd.value);
            name.value = f.name;
          }
        });
        whatControls.appendChild(cmd);
        whatControls.appendChild(hintEl(t(L, "autoShellHint")));
      }
    };
    whatBox.appendChild(
      segmented<"prompt" | "shell">(
        [
          ["prompt", t(L, "autoWhatPrompt")],
          ["shell", t(L, "autoWhatShell")]
        ],
        f.what,
        (v) => {
          f.what = v;
          renderWhat();
          this.updateSummary();
        },
        t(L, "autoWhat")
      )
    );
    renderWhat();
    whatBox.appendChild(whatControls);
    form.appendChild(field(t(L, "autoWhat"), whatBox));

    // When
    const whenBox = el("div", "auto-when-box");
    const whenControls = el("div", "auto-subfield");
    const renderWhen = (): void => {
      whenControls.replaceChildren();
      if (f.when === "once") {
        const at = document.createElement("input");
        at.type = "datetime-local";
        at.className = "cm-input auto-datetime";
        at.value = f.at;
        at.min = toWallClock(new Date());
        at.addEventListener("input", () => {
          f.at = at.value;
          this.updateSummary();
        });
        whenControls.appendChild(at);
        const chips = el("div", "auto-chips");
        const setAt = (d: Date): void => {
          d.setSeconds(0, 0);
          f.at = toWallClock(d);
          at.value = f.at;
          this.updateSummary();
        };
        chips.append(
          chip(t(L, "autoIn30m"), () => setAt(new Date(Date.now() + 30 * 60_000))),
          chip(t(L, "autoIn1h"), () => setAt(new Date(Date.now() + 60 * 60_000))),
          chip(t(L, "autoTomorrow9"), () => {
            const d = new Date();
            d.setDate(d.getDate() + 1);
            d.setHours(9, 0);
            setAt(d);
          }),
          chip(t(L, "autoMonday9"), () => {
            const d = new Date();
            d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
            d.setHours(9, 0);
            setAt(d);
          })
        );
        whenControls.appendChild(chips);
      } else if (f.when === "repeat") {
        const row = el("div", "auto-inline");
        row.appendChild(el("span", "auto-inline-label", t(L, "autoEvery")));
        const n = document.createElement("input");
        n.type = "number";
        n.min = "1";
        n.max = "999";
        n.className = "cm-input auto-number";
        n.value = String(f.everyN);
        n.setAttribute("aria-label", t(L, "autoEvery"));
        n.addEventListener("input", () => {
          f.everyN = Math.floor(Number(n.value));
          this.updateSummary();
        });
        const unit = document.createElement("select");
        unit.className = "cm-input auto-select";
        for (const u of ["minutes", "hours", "days"] as Unit[]) {
          const o = document.createElement("option");
          o.value = u;
          o.textContent = t(L, UNIT_KEYS[u][1]);
          o.selected = u === f.everyUnit;
          unit.appendChild(o);
        }
        unit.addEventListener("change", () => {
          f.everyUnit = unit.value as Unit;
          this.updateSummary();
        });
        row.append(n, unit);
        whenControls.appendChild(row);
        whenControls.appendChild(hintEl(t(L, "autoEveryHint")));
      } else {
        const cron = document.createElement("input");
        cron.className = "cm-input auto-mono";
        cron.value = f.cron;
        cron.spellcheck = false;
        cron.placeholder = "0 9 * * 1-5";
        cron.addEventListener("input", () => {
          f.cron = cron.value;
          this.updateSummary();
        });
        whenControls.appendChild(cron);
        const chips = el("div", "auto-chips");
        for (const [expr, key] of CRON_PRESETS) {
          chips.appendChild(
            chip(t(L, key), () => {
              f.cron = expr;
              cron.value = expr;
              this.updateSummary();
            })
          );
        }
        whenControls.appendChild(chips);
        whenControls.appendChild(hintEl(t(L, "autoCronHint")));
      }
      if (f.when !== "repeat") whenControls.appendChild(this.tzRow());
      if (f.when !== "once") {
        const row = el("div", "auto-inline");
        row.appendChild(el("span", "auto-inline-label", t(L, "autoEnds")));
        const sel = document.createElement("select");
        sel.className = "cm-input auto-select";
        if (f.keepExpires !== undefined) {
          const o = document.createElement("option");
          o.value = KEEP_EXPIRES;
          o.textContent = t(L, "autoExpiresKeep", {
            date: formatDateTime(new Date(f.keepExpires), L)
          });
          o.selected = f.expires === KEEP_EXPIRES;
          sel.appendChild(o);
        }
        for (const [v, key] of EXPIRY_OPTIONS) {
          const o = document.createElement("option");
          o.value = v;
          o.textContent = t(L, key);
          o.selected = v === f.expires;
          sel.appendChild(o);
        }
        sel.addEventListener("change", () => {
          f.expires = sel.value;
          this.updateSummary();
        });
        row.appendChild(sel);
        whenControls.appendChild(row);
      }
    };
    whenBox.appendChild(
      segmented<WhenKind>(
        [
          ["once", t(L, "autoWhenOnce")],
          ["repeat", t(L, "autoWhenRepeat")],
          ["cron", t(L, "autoWhenCron")]
        ],
        f.when,
        (v) => {
          f.when = v;
          renderWhen();
          this.updateSummary();
        },
        t(L, "autoWhen")
      )
    );
    renderWhen();
    whenBox.appendChild(whenControls);
    whenBox.appendChild(hintEl(t(L, "autoEventHint")));
    form.appendChild(field(t(L, "autoWhen"), whenBox));
    if (this.serverLifetime === "window") form.appendChild(this.lifetimeBanner());

    // Summary + error + footer
    const summary = el("div", "auto-summary");
    summary.setAttribute("aria-live", "polite");
    this.summary = summary;
    form.appendChild(summary);
    const warn = el("div", "auto-warn");
    warn.hidden = true;
    this.warnEl = warn;
    form.appendChild(warn);
    if (this.editing) form.appendChild(hintEl(t(L, "autoEditHint")));
    const error = el("div", "auto-form-error");
    error.hidden = true;
    error.setAttribute("role", "alert");
    this.formError = error;
    form.appendChild(error);
    const foot = el("div", "auto-foot");
    foot.appendChild(
      button(t(L, "cancel"), () => (this.loaded ? this.show("list") : this.close()), "ghost")
    );
    const submit = el("button", "cm-btn primary", t(L, this.editing ? "autoSave" : "autoCreate"));
    submit.type = "submit";
    this.submitBtn = submit;
    foot.appendChild(submit);
    form.appendChild(foot);
    body.appendChild(form);
    this.updateSummary();
    (f.what === "prompt" && f.prompt ? name : (form.querySelector("textarea") ?? name)).focus();
  }

  /** Time zone select (local zone first). */
  private tzRow(): HTMLElement {
    const L = this.locale;
    const f = this.form;
    const row = el("div", "auto-inline");
    row.appendChild(el("span", "auto-inline-label", t(L, "autoTimeZone")));
    const sel = document.createElement("select");
    sel.className = "cm-input auto-select auto-tz-select";
    const local = localTimeZone();
    const zones = [local, f.tz, ...timeZones()].filter(
      (z, i, all) => z !== "" && all.indexOf(z) === i
    );
    for (const z of zones) {
      const o = document.createElement("option");
      o.value = z;
      o.textContent = z === local ? t(L, "autoTzLocal", { tz: z }) : z;
      o.selected = z === f.tz;
      sel.appendChild(o);
    }
    sel.addEventListener("change", () => {
      f.tz = sel.value;
      this.updateSummary();
    });
    row.appendChild(sel);
    return row;
  }

  private fillAgentSelect(sel: HTMLSelectElement): void {
    const L = this.locale;
    const f = this.form;
    sel.replaceChildren();
    const here = document.createElement("option");
    here.value = "";
    here.textContent = t(L, this.sessionID() ? "autoToThisChat" : "autoToNewChat");
    sel.appendChild(here);
    for (const a of this.agents) {
      const o = document.createElement("option");
      o.value = a;
      o.textContent = t(L, "autoToSubagent", { agent: a });
      sel.appendChild(o);
    }
    if (f.subagent && !this.agents.includes(f.subagent)) f.subagent = "";
    sel.value = f.subagent;
  }

  private refreshAgentSelect(): void {
    const sel = this.body?.querySelector<HTMLSelectElement>(".auto-agent-select");
    if (sel) this.fillAgentSelect(sel);
  }

  /** Draft from the form, or an error text when something is missing. */
  private draft(): AutomationDraft | string {
    const L = this.locale;
    const f = this.form;
    const name = f.name.trim() || nameFromText(f.what === "prompt" ? f.prompt : f.command);
    if (f.what === "prompt" && !f.prompt.trim()) return t(L, "autoErrPrompt");
    if (f.what === "shell" && !f.command.trim()) return t(L, "autoErrCommand");
    if (!name) return t(L, "autoErrName");
    const tz = f.when === "repeat" ? localTimeZone() : f.tz || localTimeZone();
    const withTz = tz ? { tz } : {};
    let trigger: AutomationDraft["trigger"];
    if (f.when === "once") {
      const d = fromWallClock(f.at);
      if (Number.isNaN(d.getTime())) return t(L, "autoErrAt");
      // Only checkable in the local zone (another zone: the server checks).
      if (tz === localTimeZone() && d.getTime() <= Date.now()) return t(L, "autoErrPast");
      trigger = { type: "at", at: f.at, ...withTz };
    } else if (f.when === "repeat") {
      if (!Number.isInteger(f.everyN) || f.everyN < 1 || f.everyN > 999) {
        return t(L, "autoErrEvery");
      }
      const unit = f.everyN === 1 ? f.everyUnit.slice(0, -1) : f.everyUnit;
      trigger = { type: "every", every: `${f.everyN} ${unit}`, ...withTz };
    } else {
      if (f.cron.trim().split(/\s+/).length !== 5) return t(L, "autoErrCron");
      trigger = { type: "cron", cron: f.cron.trim(), ...withTz };
    }
    const action: AutomationDraft["action"] =
      f.what === "prompt"
        ? {
            type: "prompt",
            prompt: f.prompt.trim(),
            ...(f.subagent ? { subagent: f.subagent } : {})
          }
        : { type: "shell", command: f.command.trim() };
    const expires =
      f.expires === KEEP_EXPIRES
        ? f.keepExpires !== undefined
          ? expiresText(f.keepExpires)
          : undefined
        : f.expires || undefined;
    return {
      name: name.slice(0, 80),
      trigger,
      action,
      ...(expires && f.when !== "once" ? { expires } : {})
    };
  }

  private updateSummary(): void {
    const box = this.summary;
    if (!box) return;
    const L = this.locale;
    const d = this.draft();
    box.replaceChildren();
    if (typeof d === "string") {
      box.classList.add("muted");
      const msg = el("span", undefined, t(L, "autoSummaryIncomplete"));
      msg.dir = "auto";
      box.append(icon("clock", 13), msg);
      this.updateWarning(null);
      return;
    }
    box.classList.remove("muted");
    const where =
      d.action.type === "prompt" && d.action.subagent
        ? t(L, "autoWhereSubagent", { agent: d.action.subagent })
        : this.sessionID()
          ? t(L, "autoWhereChat")
          : t(L, "autoWhereNewChat");
    const tz = d.trigger.tz ?? "";
    box.append(icon("clock", 13));
    const text = el("span", undefined);
    text.dir = "auto";
    text.append(
      el("strong", undefined, describeTrigger(d.trigger, L)),
      document.createTextNode(" · " + where + (tz && d.trigger.type !== "every" ? ` (${tz})` : ""))
    );
    box.appendChild(text);
    this.updateWarning(d);
  }

  /** Cost / rate-limit warning for prompts that run very often. */
  private updateWarning(d: AutomationDraft | null): void {
    const w = this.warnEl;
    if (!w) return;
    const every = d && d.action.type === "prompt" ? runIntervalMinutes(d.trigger) : undefined;
    if (every === undefined || every >= FREQUENT_PROMPT_MINUTES) {
      w.hidden = true;
      return;
    }
    w.replaceChildren();
    const text = el("span", undefined, t(this.locale, "autoFrequentWarn", { n: every }));
    text.dir = "auto";
    w.append(icon("alert", 13), text);
    w.hidden = false;
  }

  private showFormError(text: string): void {
    if (!this.formError) return;
    this.formError.textContent = text;
    this.formError.hidden = false;
  }

  private submit(): void {
    if (this.submitting) return;
    const d = this.draft();
    if (typeof d === "string") {
      this.showFormError(d);
      return;
    }
    if (this.formError) this.formError.hidden = true;
    this.submitting = true;
    if (this.submitBtn) {
      this.submitBtn.disabled = true;
      this.submitBtn.textContent = t(this.locale, this.editing ? "autoSaving" : "autoCreating");
    }
    if (this.editing) this.post({ type: "updateAutomation", id: this.editing.id, draft: d });
    else this.post({ type: "createAutomation", draft: d });
  }
}
