/**
 * Management modal in the webview: skills, agents and MCP servers – instead of QuickPick dialogs in the
 * VS Code window. Holds only view state; data arrives as a `catalog` message, actions go to the
 * extension as `catalogAction` (or `attachSkill`).
 */
import type {
  AgentView,
  CatalogAction,
  CatalogData,
  CatalogTab,
  ChatRuleView,
  LibraryAgentView,
  LibrarySkillView,
  McpPresetView,
  McpServerView,
  PlanLimitsView,
  ProviderAuthView,
  ProviderView,
  SavedPermissionView,
  SkillItem,
  StatsRange,
  StatsView,
  WebviewToExtension
} from "../protocol";
import { intlTag, t, type CatalogKey, type Locale } from "../i18n";
import { el, icon, iconButton } from "./render";
import { ruleKey } from "../chat/rules";

type Tab = CatalogTab;
type Post = (msg: WebviewToExtension) => void;

/** Same rules as src/chat/skillTemplate.ts / mcpConfig.ts (which use node:path). */
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** Providers shown without a search (the full list has several hundred). */
const PROVIDER_PAGE = 30;
/** Debounce for server change events (`catalogStale`). */
export const STALE_DEBOUNCE_MS = 400;

function button(label: string, onClick: () => void, cls = ""): HTMLButtonElement {
  const b = el("button", "cm-btn" + (cls ? " " + cls : ""), label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

/** Descriptions of the recommended MCP servers (unknown id → no description). */
const PRESET_DESC: Record<string, CatalogKey> = {
  playwright: "mcpPresetPlaywright",
  "chrome-devtools": "mcpPresetChromeDevtools",
  context7: "mcpPresetContext7",
  deepwiki: "mcpPresetDeepwiki",
  grep: "mcpPresetGrep",
  "sequential-thinking": "mcpPresetSequentialThinking",
  sentry: "mcpPresetSentry",
  linear: "mcpPresetLinear",
  "microsoft-learn": "mcpPresetMicrosoftLearn",
  atlassian: "mcpPresetAtlassian",
  notion: "mcpPresetNotion",
  stripe: "mcpPresetStripe",
  vercel: "mcpPresetVercel"
};

function field(label: string, control: HTMLElement): HTMLElement {
  const wrap = el("label", "cm-field");
  wrap.append(el("span", "cm-label", label), control);
  return wrap;
}

export class CatalogModal {
  private readonly overlay: HTMLElement;
  private readonly dialog: HTMLElement;
  private readonly tabButtons = new Map<Tab, HTMLButtonElement>();
  private readonly banner: HTMLElement;
  private readonly body: HTMLElement;
  private tab: Tab = "skills";
  private staleTimer: ReturnType<typeof setTimeout> | undefined;
  /** Latest data per tab (null = loading). */
  private data: Record<Tab, CatalogData | null> = {
    skills: null,
    mcp: null,
    agents: null,
    permissions: null,
    stats: null,
    providers: null,
    instructions: null
  };
  /** Provider whose API key field is open. */
  private keyFormFor: string | null = null;
  private query = "";
  private formOpen = false;
  /** MCP server whose removal is awaiting confirmation. */
  private confirmRemove: string | null = null;
  /** Target of "Install"/"Add" in the recommended lists (null = default). */
  private recommendScope: "project" | "global" | null = null;
  private returnFocus: HTMLElement | null = null;

  constructor(
    host: HTMLElement,
    private readonly locale: Locale,
    private readonly post: Post
  ) {
    this.overlay = el("div", "cm-overlay");
    this.overlay.hidden = true;
    this.overlay.addEventListener("mousedown", (e) => {
      if (e.target === this.overlay) this.close();
    });
    this.dialog = el("div", "cm-dialog");
    this.dialog.setAttribute("role", "dialog");
    this.dialog.setAttribute("aria-modal", "true");
    this.dialog.setAttribute("aria-label", t(locale, "catalogTitle"));
    this.dialog.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });

    const head = el("div", "cm-head");
    const tabs = el("div", "cm-tabs");
    tabs.setAttribute("role", "tablist");
    for (const [id, label, ic] of [
      ["skills", t(locale, "tabSkills"), "sparkle"],
      ["agents", t(locale, "tabAgents"), "chat"],
      ["mcp", t(locale, "tabMcp"), "plug"],
      ["instructions", t(locale, "tabRules"), "list"],
      ["providers", t(locale, "tabProviders"), "lock"],
      ["permissions", t(locale, "tabPermissions"), "shield"],
      ["stats", t(locale, "tabStats"), "chart"]
    ] as const) {
      const b = el("button", "cm-tab");
      b.type = "button";
      b.setAttribute("role", "tab");
      b.append(icon(ic, 13), el("span", undefined, label));
      b.addEventListener("click", () => this.open(id));
      this.tabButtons.set(id, b);
      tabs.appendChild(b);
    }
    head.append(
      tabs,
      iconButton("x", t(locale, "close"), () => this.close(), "cm-close")
    );
    this.banner = el("div", "cm-banner");
    this.banner.setAttribute("role", "status");
    this.body = el("div", "cm-body");
    this.dialog.append(head, this.banner, this.body);
    this.overlay.appendChild(this.dialog);
    host.appendChild(this.overlay);
  }

  get isOpen(): boolean {
    return !this.overlay.hidden;
  }

  /** Opens the modal (or switches tab) and requests fresh data. */
  open(tab: Tab): void {
    if (!this.isOpen) {
      this.returnFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      this.overlay.hidden = false;
    }
    if (this.tab !== tab) {
      this.formOpen = false;
      this.query = "";
      this.confirmRemove = null;
      this.keyFormFor = null;
    }
    this.tab = tab;
    this.post({ type: "openCatalog", what: tab });
    this.render();
    this.tabButtons.get(tab)?.focus();
  }

  close(): void {
    if (!this.isOpen) return;
    this.overlay.hidden = true;
    this.formOpen = false;
    this.confirmRemove = null;
    this.returnFocus?.focus();
  }

  /**
   * The server reports a change (e.g. `mcp.status.changed`): if that tab is
   * open, fresh data is requested – debounced, events come in bursts.
   */
  stale(what: Tab): void {
    if (!this.isOpen || this.tab !== what) return;
    if (this.staleTimer !== undefined) clearTimeout(this.staleTimer);
    this.staleTimer = setTimeout(() => {
      this.staleTimer = undefined;
      if (this.isOpen && this.tab === what) this.post({ type: "openCatalog", what });
    }, STALE_DEBOUNCE_MS);
  }

  update(data: CatalogData): void {
    // Background refreshes (`stale`) usually bring the same data: then leave
    // the DOM alone, so clicks, focus and scrolling are not disturbed.
    const prev = this.data[data.what];
    if (prev && JSON.stringify(prev) === JSON.stringify(data)) return;
    this.data[data.what] = data;
    if (this.isOpen && data.what === this.tab) this.render();
  }

  private send(action: CatalogAction): void {
    this.post({ type: "catalogAction", action });
  }

  private render(): void {
    for (const [id, b] of this.tabButtons) {
      b.classList.toggle("active", id === this.tab);
      b.setAttribute("aria-selected", String(id === this.tab));
    }
    const data = this.data[this.tab];
    this.renderBanner(data);
    // Keep form focus when data (e.g. status) is refreshed.
    const focusedName = document.activeElement?.getAttribute("data-cm") ?? null;
    this.body.replaceChildren(
      this.tab === "skills"
        ? this.renderSkills(data)
        : this.tab === "agents"
          ? this.renderAgents(data)
          : this.tab === "instructions"
            ? this.renderRules(data)
            : this.tab === "providers"
              ? this.renderProviders(data)
              : this.tab === "permissions"
                ? this.renderPermissions(data)
                : this.tab === "stats"
                  ? this.renderStats(data)
                  : this.renderMcp(data)
    );
    if (focusedName) {
      this.body.querySelector<HTMLElement>(`[data-cm="${focusedName}"]`)?.focus();
    }
  }

  private renderBanner(data: CatalogData | null): void {
    this.banner.replaceChildren();
    this.banner.className = "cm-banner";
    if (!data) {
      this.banner.append(el("span", "cm-spinner"), t(this.locale, "catalogLoading"));
      this.banner.classList.add("busy");
    } else if (data.busy) {
      this.banner.append(el("span", "cm-spinner"), data.busy);
      this.banner.classList.add("busy");
    } else if (data.notice) {
      this.banner.append(data.notice.text);
      this.banner.classList.add(data.notice.kind);
    }
    this.banner.hidden = this.banner.childNodes.length === 0;
  }

  private scopeSelect(hasWorkspace: boolean, name: string): HTMLSelectElement {
    const sel = el("select", "cm-input");
    sel.setAttribute("data-cm", name);
    for (const [value, label] of [
      ["project", t(this.locale, "scopeProject")],
      ["global", t(this.locale, "scopeGlobal")]
    ] as const) {
      const o = el("option", undefined, label);
      o.value = value;
      if (value === "project" && !hasWorkspace) o.disabled = true;
      sel.appendChild(o);
    }
    sel.value = hasWorkspace ? "project" : "global";
    return sel;
  }

  private renderSkills(data: CatalogData | null): HTMLElement {
    const L = this.locale;
    const root = el("div", "cm-pane");
    const bar = el("div", "cm-toolbar");
    const search = el("input", "cm-input cm-search");
    search.type = "search";
    search.placeholder = t(L, "skillSearch");
    search.setAttribute("aria-label", t(L, "skillSearch"));
    search.setAttribute("data-cm", "skill-search");
    search.value = this.query;
    search.addEventListener("input", () => {
      this.query = search.value;
      this.renderSkillList(list, data?.skills ?? []);
    });
    const add = button(
      t(L, "skillNew"),
      () => {
        this.formOpen = !this.formOpen;
        this.render();
        this.body.querySelector<HTMLElement>('[data-cm="skill-name"]')?.focus();
      },
      "primary"
    );
    add.prepend(icon("plus", 13));
    bar.append(search, add);
    root.appendChild(bar);
    if (this.formOpen && data) root.appendChild(this.skillForm(data.hasWorkspace));
    const list = el("div", "cm-list");
    this.renderSkillList(list, data?.skills ?? []);
    root.appendChild(list);
    if (data) {
      const installed = new Set((data.skills ?? []).map((s) => s.name));
      const q = this.query.trim().toLowerCase();
      const recommended = (data.skillLibrary ?? []).filter(
        (s) =>
          !installed.has(s.id) &&
          (q.length === 0 || s.id.includes(q) || s.description.toLowerCase().includes(q))
      );
      if (recommended.length > 0) {
        root.appendChild(
          this.recommendedSection(
            t(L, "skillsRecommended"),
            data.hasWorkspace,
            recommended.map((s) => this.librarySkillRow(s, data.hasWorkspace))
          )
        );
      }
    }
    return root;
  }

  /** Scope for the recommended lists: chosen one, otherwise project if possible. */
  private targetScope(hasWorkspace: boolean): "project" | "global" {
    if (this.recommendScope === "project" && hasWorkspace) return "project";
    if (this.recommendScope === "global") return "global";
    return hasWorkspace ? "project" : "global";
  }

  /** "Recommended" heading with the install target, followed by the rows. */
  private recommendedSection(
    label: string,
    hasWorkspace: boolean,
    rows: HTMLElement[]
  ): HTMLElement {
    const L = this.locale;
    const section = el("div", "cm-list cm-recommended");
    const head = el("div", "cm-group cm-group-row");
    const scope = this.scopeSelect(hasWorkspace, "recommend-scope");
    scope.value = this.targetScope(hasWorkspace);
    scope.setAttribute("aria-label", t(L, "installTo"));
    scope.addEventListener("change", () => {
      this.recommendScope = scope.value === "global" ? "global" : "project";
    });
    const target = el("label", "cm-group-scope");
    target.append(el("span", undefined, t(L, "installTo")), scope);
    head.append(el("span", undefined, label), target);
    section.append(head, ...rows);
    return section;
  }

  private librarySkillRow(skill: LibrarySkillView, hasWorkspace: boolean): HTMLElement {
    const L = this.locale;
    const row = el("div", "cm-row");
    const main = el("div", "cm-main");
    const title = el("div", "cm-title");
    title.append(icon("sparkle", 12), el("span", "cm-name", skill.id));
    main.append(title, el("div", "cm-desc", skill.description));
    const actions = el("div", "cm-actions");
    actions.appendChild(
      button(t(L, "skillInstall"), () =>
        this.send({ kind: "installSkill", id: skill.id, scope: this.targetScope(hasWorkspace) })
      )
    );
    row.append(main, actions);
    return row;
  }

  private renderSkillList(list: HTMLElement, skills: SkillItem[]): void {
    const L = this.locale;
    list.replaceChildren();
    const q = this.query.trim().toLowerCase();
    const shown = skills.filter(
      (s) =>
        q.length === 0 ||
        s.name.toLowerCase().includes(q) ||
        (s.description ?? "").toLowerCase().includes(q)
    );
    if (this.data.skills && shown.length === 0) {
      list.appendChild(el("div", "cm-empty", t(L, "skillsEmpty")));
      return;
    }
    const groups: [SkillItem["scope"], string][] = [
      ["project", t(L, "skillGroupProject")],
      ["user", t(L, "skillGroupUser")],
      ["builtin", t(L, "skillGroupBuiltin")]
    ];
    for (const [scope, label] of groups) {
      const items = shown.filter((s) => s.scope === scope);
      if (items.length === 0) continue;
      list.appendChild(el("div", "cm-group", label));
      for (const skill of items) {
        const row = el("div", "cm-row");
        const main = el("div", "cm-main");
        const title = el("div", "cm-title");
        title.append(icon("sparkle", 12), el("span", "cm-name", skill.name));
        main.appendChild(title);
        if (skill.description) main.appendChild(el("div", "cm-desc", skill.description));
        const actions = el("div", "cm-actions");
        actions.appendChild(
          button(
            t(L, "skillUse"),
            () => {
              this.post({ type: "attachSkill", skillID: skill.id });
              this.close();
            },
            "primary"
          )
        );
        if (skill.path && !skill.path.startsWith("skill://")) {
          actions.appendChild(
            iconButton("file", t(L, "skillOpenFile"), () =>
              this.send({ kind: "openSkillFile", id: skill.id })
            )
          );
        }
        row.append(main, actions);
        list.appendChild(row);
      }
    }
  }

  private skillForm(hasWorkspace: boolean): HTMLElement {
    const L = this.locale;
    const form = el("div", "cm-form");
    const name = el("input", "cm-input");
    name.placeholder = "my-skill";
    name.setAttribute("data-cm", "skill-name");
    const desc = el("textarea", "cm-input");
    desc.rows = 3;
    desc.setAttribute("data-cm", "skill-desc");
    const scope = this.scopeSelect(hasWorkspace, "skill-scope");
    const error = el("div", "cm-error");
    error.hidden = true;
    const submit = (mode: "template" | "agent"): void => {
      const n = name.value.trim();
      const d = desc.value.trim();
      let msg = "";
      if (!SKILL_NAME.test(n) || n.length > 64) msg = t(L, "skillNameInvalid");
      else if (d.length === 0) msg = t(L, "skillDescriptionRequired");
      error.textContent = msg;
      error.hidden = msg.length === 0;
      if (msg) return;
      this.send({
        kind: "createSkill",
        name: n,
        description: d,
        scope: scope.value === "global" ? "global" : "project",
        mode
      });
      this.formOpen = false;
      // The agent prompt goes into the composer – close the modal for it.
      if (mode === "agent") this.close();
      else this.render();
    };
    const buttons = el("div", "cm-form-actions");
    buttons.append(
      button(t(L, "skillModeAgent"), () => submit("agent"), "primary"),
      button(t(L, "skillModeTemplate"), () => submit("template")),
      button(
        t(L, "cancel"),
        () => {
          this.formOpen = false;
          this.render();
        },
        "ghost"
      )
    );
    form.append(
      field(t(L, "skillNameLabel"), name),
      field(t(L, "skillDescLabel"), desc),
      field(t(L, "scopeLabel"), scope),
      error,
      buttons
    );
    return form;
  }

  private renderAgents(data: CatalogData | null): HTMLElement {
    const L = this.locale;
    const root = el("div", "cm-pane");
    const bar = el("div", "cm-toolbar");
    bar.appendChild(el("div", "cm-hint", t(L, "agentsHint")));
    const add = button(
      t(L, "agentNew"),
      () => {
        this.formOpen = !this.formOpen;
        this.render();
        this.body.querySelector<HTMLElement>('[data-cm="agent-name"]')?.focus();
      },
      "primary"
    );
    add.prepend(icon("plus", 13));
    bar.appendChild(add);
    root.appendChild(bar);
    if (this.formOpen && data) root.appendChild(this.agentForm(data.hasWorkspace));
    const list = el("div", "cm-list");
    const agents = data?.agents ?? [];
    if (data && agents.length === 0) list.appendChild(el("div", "cm-empty", t(L, "agentsEmpty")));
    const groups: [string, (a: AgentView) => boolean][] = [
      [t(L, "agentGroupPrimary"), (a) => a.mode !== "subagent"],
      [t(L, "agentGroupSubagent"), (a) => a.mode === "subagent"]
    ];
    for (const [label, match] of groups) {
      const items = agents.filter(match);
      if (items.length === 0) continue;
      list.appendChild(el("div", "cm-group", label));
      for (const a of items) list.appendChild(this.agentRow(a, data?.currentAgent));
    }
    root.appendChild(list);
    if (data) {
      const installed = new Set(agents.map((a) => a.id));
      const recommended = (data.agentLibrary ?? []).filter((a) => !installed.has(a.id));
      if (recommended.length > 0) {
        root.appendChild(
          this.recommendedSection(
            t(L, "agentsRecommended"),
            data.hasWorkspace,
            recommended.map((a) => this.libraryAgentRow(a, data.hasWorkspace))
          )
        );
      }
    }
    return root;
  }

  private libraryAgentRow(agent: LibraryAgentView, hasWorkspace: boolean): HTMLElement {
    const L = this.locale;
    const row = el("div", "cm-row");
    const main = el("div", "cm-main");
    const title = el("div", "cm-title");
    title.append(
      el("span", "cm-name", agent.id),
      el(
        "span",
        "cm-badge",
        t(L, agent.mode === "subagent" ? "agentBadgeSubagent" : "agentBadgePrimary")
      )
    );
    if (agent.readOnly) title.appendChild(el("span", "cm-badge", t(L, "agentReadOnly")));
    main.append(title, el("div", "cm-desc", agent.description));
    const actions = el("div", "cm-actions");
    actions.appendChild(
      button(t(L, "agentInstall"), () =>
        this.send({ kind: "installAgent", id: agent.id, scope: this.targetScope(hasWorkspace) })
      )
    );
    row.append(main, actions);
    return row;
  }

  private agentRow(a: AgentView, current: string | undefined): HTMLElement {
    const L = this.locale;
    const row = el("div", "cm-row");
    const main = el("div", "cm-main");
    const title = el("div", "cm-title");
    title.append(el("span", "cm-name", a.id));
    const active = a.mode !== "subagent" && (current ?? "build") === a.id;
    if (active) title.appendChild(el("span", "cm-badge cm-badge-active", t(L, "agentActive")));
    if (a.scope) {
      title.appendChild(
        el("span", "cm-badge", t(L, a.scope === "project" ? "scopeProject" : "scopeGlobal"))
      );
    }
    main.appendChild(title);
    if (a.description) main.appendChild(el("div", "cm-desc", a.description));
    const actions = el("div", "cm-actions");
    if (a.mode !== "subagent" && !active) {
      actions.appendChild(
        button(
          t(L, "agentUse"),
          () => {
            this.send({ kind: "useAgent", id: a.id });
            this.close();
          },
          "primary"
        )
      );
    }
    if (a.mode !== "primary") {
      // Address a subagent directly: @ chip on the next message.
      actions.appendChild(
        button("@ " + t(L, "agentMention"), () => {
          this.post({ type: "attachAgent", name: a.id });
          this.close();
        })
      );
    }
    if (a.scope) {
      actions.appendChild(
        iconButton("file", t(L, "agentOpenFile"), () =>
          this.send({ kind: "openAgentFile", id: a.id })
        )
      );
    }
    row.append(main, actions);
    return row;
  }

  private agentForm(hasWorkspace: boolean): HTMLElement {
    const L = this.locale;
    const form = el("div", "cm-form");
    const name = el("input", "cm-input");
    name.placeholder = "reviewer";
    name.setAttribute("data-cm", "agent-name");
    const desc = el("input", "cm-input");
    desc.setAttribute("data-cm", "agent-desc");
    const mode = el("select", "cm-input");
    mode.setAttribute("data-cm", "agent-mode");
    for (const [value, label] of [
      ["subagent", t(L, "agentModeSubagent")],
      ["primary", t(L, "agentModePrimary")]
    ] as const) {
      const o = el("option", undefined, label);
      o.value = value;
      mode.appendChild(o);
    }
    const prompt = el("textarea", "cm-input");
    prompt.rows = 5;
    prompt.placeholder = t(L, "agentPromptPlaceholder");
    prompt.setAttribute("data-cm", "agent-prompt");
    const scope = this.scopeSelect(hasWorkspace, "agent-scope");
    const error = el("div", "cm-error");
    error.hidden = true;
    const submit = (how: "template" | "agent"): void => {
      const n = name.value.trim();
      const d = desc.value.trim();
      let msg = "";
      if (!SKILL_NAME.test(n) || n.length > 64) msg = t(L, "skillNameInvalid");
      else if (d.length === 0) msg = t(L, "agentDescriptionRequired");
      error.textContent = msg;
      error.hidden = msg.length === 0;
      if (msg) return;
      this.send({
        kind: "createAgent",
        name: n,
        description: d,
        mode: mode.value === "primary" ? "primary" : "subagent",
        prompt: prompt.value.trim(),
        scope: scope.value === "global" ? "global" : "project",
        how
      });
      this.formOpen = false;
      if (how === "agent") this.close();
      else this.render();
    };
    const buttons = el("div", "cm-form-actions");
    buttons.append(
      button(t(L, "skillModeAgent"), () => submit("agent"), "primary"),
      button(t(L, "agentCreateFile"), () => submit("template")),
      button(
        t(L, "cancel"),
        () => {
          this.formOpen = false;
          this.render();
        },
        "ghost"
      )
    );
    form.append(
      field(t(L, "skillNameLabel"), name),
      field(t(L, "agentDescLabel"), desc),
      field(t(L, "agentModeLabel"), mode),
      field(t(L, "agentPromptLabel"), prompt),
      field(t(L, "scopeLabel"), scope),
      error,
      buttons
    );
    return form;
  }

  // ---- Chat rules -------------------------------------------------------

  private renderRules(data: CatalogData | null): HTMLElement {
    const L = this.locale;
    const root = el("div", "cm-pane");
    root.appendChild(el("div", "cm-hint", t(L, "rulesIntro")));
    if (!data) return root;
    const rules = data.rules;
    if (!rules) {
      root.appendChild(el("div", "cm-empty", t(L, "rulesNoChat")));
      return root;
    }
    const busy = Boolean(data.busy);
    const list = el("div", "cm-list");
    if (rules.length === 0) list.appendChild(el("div", "cm-empty", t(L, "rulesEmpty")));
    for (const r of rules) list.appendChild(this.ruleCard(r, busy));
    root.appendChild(list);
    root.appendChild(this.ruleForm(new Set(rules.map((r) => r.key)), busy));
    return root;
  }

  private ruleCard(r: ChatRuleView, busy: boolean): HTMLElement {
    const L = this.locale;
    const card = el("div", "cm-rule");
    const head = el("div", "cm-title");
    head.append(icon("list", 12), el("span", "cm-name", r.key));
    if (r.json) head.appendChild(el("span", "cm-badge", t(L, "rulesJson")));
    const actions = el("div", "cm-actions cm-rule-actions");
    const text = el("textarea", "cm-input cm-rule-text");
    text.value = r.text;
    text.rows = Math.min(8, Math.max(2, r.text.split("\n").length));
    text.setAttribute("aria-label", t(L, "rulesText") + " – " + r.key);
    text.setAttribute("data-cm", "rule-" + r.key);
    const save = button(
      t(L, "rulesSave"),
      () =>
        this.send({
          kind: "rulePut",
          key: r.key,
          text: text.value,
          ...(r.json ? { json: true } : {})
        }),
      "primary"
    );
    save.disabled = true;
    text.addEventListener("input", () => {
      save.disabled = busy || text.value === r.text || text.value.trim().length === 0;
    });
    const del = iconButton("trash", t(L, "rulesDelete"), () =>
      this.send({ kind: "ruleDelete", key: r.key })
    );
    del.disabled = busy;
    actions.append(save, del);
    head.appendChild(actions);
    card.append(head, text);
    return card;
  }

  private ruleForm(taken: ReadonlySet<string>, busy: boolean): HTMLElement {
    const L = this.locale;
    const form = el("form", "cm-form");
    const name = el("input", "cm-input");
    name.type = "text";
    name.placeholder = t(L, "rulesNamePlaceholder");
    name.setAttribute("data-cm", "rule-name");
    const text = el("textarea", "cm-input cm-rule-text");
    text.rows = 3;
    text.placeholder = t(L, "rulesTextPlaceholder");
    text.setAttribute("data-cm", "rule-new");
    const add = button(t(L, "rulesAdd"), () => undefined, "primary");
    add.type = "submit";
    add.disabled = busy;
    add.prepend(icon("plus", 13));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const value = text.value.trim();
      if (!value) {
        text.focus();
        return;
      }
      this.send({ kind: "rulePut", key: ruleKey(name.value, taken), text: value });
    });
    form.append(field(t(L, "rulesName"), name), field(t(L, "rulesText"), text), add);
    return form;
  }

  // ---- Providers / sign-in ----------------------------------------------

  private renderProviders(data: CatalogData | null): HTMLElement {
    const L = this.locale;
    const root = el("div", "cm-pane");
    const bar = el("div", "cm-toolbar");
    const search = el("input", "cm-input cm-search");
    search.type = "search";
    search.placeholder = t(L, "providerSearch");
    search.setAttribute("aria-label", t(L, "providerSearch"));
    search.setAttribute("data-cm", "provider-search");
    search.value = this.query;
    search.addEventListener("input", () => {
      this.query = search.value;
      this.renderProviderList(list, data);
    });
    bar.appendChild(search);
    root.appendChild(bar);
    root.appendChild(el("div", "cm-hint", t(L, "providersIntro")));
    if (data?.providerAuth) root.appendChild(this.providerAuthBox(data.providerAuth));
    const list = el("div", "cm-list");
    this.renderProviderList(list, data);
    root.appendChild(list);
    return root;
  }

  private renderProviderList(list: HTMLElement, data: CatalogData | null): void {
    const L = this.locale;
    list.replaceChildren();
    if (!data) return;
    const q = this.query.trim().toLowerCase();
    const all = data.providers ?? [];
    const hits =
      q.length === 0
        ? all
        : all.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q));
    if (hits.length === 0) {
      list.appendChild(el("div", "cm-empty", t(L, "providersEmpty")));
      return;
    }
    // Without a search: signed-in/usable ones plus the first others –
    // the full list has several hundred entries.
    const shown = q.length === 0 ? hits.slice(0, Math.max(PROVIDER_PAGE, this.usable(all))) : hits;
    for (const p of shown) list.appendChild(this.providerRow(p, Boolean(data.busy)));
    if (shown.length < hits.length) {
      list.appendChild(
        el("div", "cm-empty", t(L, "providersMore", { count: String(hits.length - shown.length) }))
      );
    }
  }

  private usable(all: ProviderView[]): number {
    return all.filter((p) => p.credentials.length > 0 || p.hasModels).length;
  }

  private providerRow(p: ProviderView, busy: boolean): HTMLElement {
    const L = this.locale;
    const wrap = el("div", "cm-provider");
    const row = el("div", "cm-row");
    const main = el("div", "cm-main");
    const title = el("div", "cm-title");
    title.append(icon("lock", 12), el("span", "cm-name", p.name));
    if (p.credentials.length > 0) {
      title.appendChild(el("span", "cm-badge cm-badge-active", t(L, "providerSignedIn")));
    } else if (p.hasModels) {
      const b = el("span", "cm-badge", t(L, "providerAvailable"));
      b.title = t(L, "providerAvailableHint");
      title.appendChild(b);
    }
    main.appendChild(title);
    const several = p.credentials.length > 1;
    for (const c of p.credentials) {
      const line = el("div", "cm-desc cm-cred");
      line.append(el("span", undefined, c.label || c.method));
      // Several sign-ins: the active one is marked, the others can be used.
      if (several && c.active === true) {
        line.appendChild(el("span", "cm-badge cm-badge-active", t(L, "providerActive")));
      } else if (several && c.active === false) {
        const use = button(t(L, "providerUse"), () =>
          this.send({ kind: "providerActivate", credentialID: c.id })
        );
        use.classList.add("cm-btn-small");
        use.disabled = busy;
        line.appendChild(use);
      }
      if (c.needsAuth) {
        line.appendChild(
          el("span", "cm-err-text", " · " + t(L, "providerNeedsAuth", { reason: c.needsAuth }))
        );
      }
      const del = iconButton("trash", t(L, "providerDisconnect"), () =>
        this.send({ kind: "providerDisconnect", credentialID: c.id })
      );
      del.disabled = busy;
      line.appendChild(del);
      main.appendChild(line);
    }
    if (p.envNames.length > 0 && p.credentials.length === 0) {
      main.appendChild(
        el("div", "cm-desc", t(L, "providerEnvHint", { names: p.envNames.join(", ") }))
      );
    }
    const actions = el("div", "cm-actions");
    for (const m of p.methods) {
      if (m.kind === "key") {
        const b = button(t(L, "providerApiKey"), () => {
          this.keyFormFor = this.keyFormFor === p.id ? null : p.id;
          this.render();
          this.body.querySelector<HTMLElement>('[data-cm="provider-key"]')?.focus();
        });
        b.disabled = busy;
        actions.appendChild(b);
      } else if (m.kind === "oauth") {
        const b = button(m.label, () =>
          this.send({ kind: "providerOAuth", providerID: p.id, methodID: m.id })
        );
        b.disabled = busy;
        actions.appendChild(b);
      } else {
        const b = button(t(L, "providerTerminal"), () => this.send({ kind: "providerTerminal" }));
        b.title = t(L, "providerTerminalHint", { label: m.label });
        actions.appendChild(b);
      }
    }
    row.append(main, actions);
    wrap.appendChild(row);
    if (this.keyFormFor === p.id) wrap.appendChild(this.providerKeyForm(p, busy));
    return wrap;
  }

  private providerKeyForm(p: ProviderView, busy: boolean): HTMLElement {
    const L = this.locale;
    const form = el("form", "cm-form cm-inline-form");
    const input = el("input", "cm-input");
    input.type = "password";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = t(L, "providerKeyPlaceholder");
    input.setAttribute("aria-label", t(L, "providerApiKey") + " – " + p.name);
    input.setAttribute("data-cm", "provider-key");
    // Name to tell several keys apart (e.g. "work" / "private").
    const name = el("input", "cm-input cm-key-label");
    name.type = "text";
    name.autocomplete = "off";
    name.placeholder = t(L, "providerKeyLabel");
    name.setAttribute("aria-label", t(L, "providerKeyLabel"));
    name.setAttribute("data-cm", "provider-key-label");
    const save = button(t(L, "providerSave"), () => undefined, "primary");
    save.type = "submit";
    save.disabled = busy;
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const key = input.value.trim();
      if (!key) return;
      const label = name.value.trim();
      // The key leaves the field right away (never kept in the view state).
      input.value = "";
      this.keyFormFor = null;
      this.send({
        kind: "providerKey",
        providerID: p.id,
        key,
        ...(label ? { label } : {})
      });
    });
    form.append(input, name, save);
    return form;
  }

  private providerAuthBox(a: ProviderAuthView): HTMLElement {
    const L = this.locale;
    const box = el("div", "cm-auth" + (a.status === "failed" ? " failed" : ""));
    const cancel = (): void =>
      this.send({ kind: "providerOAuthCancel", providerID: a.providerID, attemptID: a.attemptID });
    if (a.status === "failed") {
      box.appendChild(
        el("div", "cm-err-text", t(L, "providerAuthFailed", { reason: a.message ?? "" }))
      );
      box.appendChild(button(t(L, "close"), cancel));
      return box;
    }
    const head = el("div", "cm-auth-head");
    head.append(el("span", "cm-spinner"), el("span", undefined, t(L, "providerAuthWaiting")));
    box.appendChild(head);
    if (a.instructions) box.appendChild(el("div", "cm-desc cm-auth-text", a.instructions));
    const actions = el("div", "cm-actions");
    if (/^https?:\/\//i.test(a.url)) {
      const link = el("a", "cm-btn", t(L, "providerAuthReopen"));
      link.href = a.url;
      actions.appendChild(link);
    }
    actions.appendChild(button(t(L, "cancel"), cancel));
    if (a.mode === "code") {
      const form = el("form", "cm-form cm-inline-form");
      const input = el("input", "cm-input");
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = t(L, "providerAuthCodeLabel");
      input.setAttribute("aria-label", t(L, "providerAuthCodeLabel"));
      input.setAttribute("data-cm", "provider-code");
      const submit = button(t(L, "providerAuthSubmit"), () => undefined, "primary");
      submit.type = "submit";
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const code = input.value.trim();
        if (!code) return;
        this.send({
          kind: "providerOAuthCode",
          providerID: a.providerID,
          attemptID: a.attemptID,
          code
        });
      });
      form.append(input, submit);
      box.appendChild(form);
    }
    box.appendChild(actions);
    return box;
  }

  // ---- Saved permissions -------------------------------------------------

  private renderPermissions(data: CatalogData | null): HTMLElement {
    const L = this.locale;
    const root = el("div", "cm-pane");
    const bar = el("div", "cm-toolbar");
    bar.appendChild(el("div", "cm-hint", t(L, "permissionsIntro")));
    root.appendChild(bar);
    const list = el("div", "cm-list");
    const rules = data?.savedPermissions ?? [];
    if (data && rules.length === 0)
      list.appendChild(el("div", "cm-empty", t(L, "permissionsEmpty")));
    // Grouped by action (shell, edit, …) – one heading per group.
    let group = "";
    for (const r of rules) {
      if (r.action !== group) {
        group = r.action;
        list.appendChild(el("div", "cm-group", r.action || "—"));
      }
      list.appendChild(this.permissionRow(r, Boolean(data?.busy)));
    }
    root.appendChild(list);
    return root;
  }

  private permissionRow(r: SavedPermissionView, busy: boolean): HTMLElement {
    const row = el("div", "cm-row");
    const main = el("div", "cm-main");
    const title = el("div", "cm-title");
    title.append(icon("shield", 12), el("span", "cm-name cm-resource", r.resource || "*"));
    main.appendChild(title);
    const actions = el("div", "cm-actions");
    const del = iconButton("trash", t(this.locale, "permissionDelete"), () =>
      this.send({ kind: "deletePermission", id: r.id })
    );
    del.disabled = busy;
    actions.appendChild(del);
    row.append(main, actions);
    return row;
  }

  // ---- Statistics ---------------------------------------------------------

  private compact(n: number): string {
    return new Intl.NumberFormat(intlTag(this.locale), {
      notation: "compact",
      maximumFractionDigits: 1
    }).format(n);
  }

  private money(n: number): string {
    return new Intl.NumberFormat(intlTag(this.locale), {
      style: "currency",
      currency: "USD",
      currencyDisplay: "narrowSymbol",
      maximumFractionDigits: n >= 100 ? 0 : 2
    }).format(n);
  }

  private renderStats(data: CatalogData | null): HTMLElement {
    const L = this.locale;
    const root = el("div", "cm-pane");
    const bar = el("div", "cm-toolbar");
    bar.appendChild(el("div", "cm-hint", t(L, "statsAllProjects")));
    const seg = el("div", "cm-seg");
    seg.setAttribute("role", "group");
    const current: StatsRange = data?.stats?.range ?? "30d";
    for (const [range, key] of [
      ["7d", "statsRange7d"],
      ["30d", "statsRange30d"],
      ["all", "statsRangeAll"]
    ] as const) {
      const b = button(t(L, key), () => {
        if (range !== current) this.send({ kind: "statsRange", range });
      });
      b.classList.add("cm-seg-btn");
      b.classList.toggle("active", range === current);
      b.setAttribute("aria-pressed", String(range === current));
      seg.appendChild(b);
    }
    bar.appendChild(seg);
    root.appendChild(bar);
    if (data?.planLimits) root.appendChild(this.planLimits(data.planLimits));
    const s = data?.stats;
    if (!s) return root;
    if (s.steps === 0 && s.prompts === 0) {
      root.appendChild(el("div", "cm-empty", t(L, "statsEmpty")));
      return root;
    }
    root.append(this.statsKpis(s), this.statsActivity(s));
    if (s.tools.usage.length > 0) root.appendChild(this.statsTools(s));
    if (s.models.length > 0) root.appendChild(this.statsModels(s));
    return root;
  }

  private statsKpis(s: StatsView): HTMLElement {
    const L = this.locale;
    const grid = el("div", "cm-kpis");
    const kpi = (label: string, value: string, hint?: string): void => {
      const box = el("div", "cm-kpi");
      box.append(el("div", "cm-kpi-value", value), el("div", "cm-kpi-label", label));
      if (hint) box.title = hint;
      grid.appendChild(box);
    };
    const tk = s.tokens;
    kpi(t(L, "statsSessions"), this.compact(s.sessions));
    kpi(t(L, "statsPrompts"), this.compact(s.prompts));
    kpi(t(L, "statsSteps"), this.compact(s.steps));
    kpi(t(L, "statsSubagents"), this.compact(s.subagents));
    kpi(t(L, "statsCost"), this.money(s.cost));
    kpi(
      t(L, "statsTokens"),
      this.compact(tk.input + tk.output + tk.reasoning + tk.cacheRead),
      t(L, "statsTokensDetail", {
        input: this.compact(tk.input),
        output: this.compact(tk.output),
        reasoning: this.compact(tk.reasoning)
      })
    );
    kpi(t(L, "statsActiveDays"), String(s.activeDays));
    kpi(t(L, "statsStreak"), t(L, "statsStreakValue", { n: s.streak }));
    return grid;
  }

  /** One bar per day; days without activity in between are filled with 0. */
  private statsActivity(s: StatsView): HTMLElement {
    const L = this.locale;
    const section = el("div", "cm-list");
    section.appendChild(el("div", "cm-group", t(L, "statsActivity")));
    const days = fillDays(s.activity, 120);
    const max = Math.max(1, ...days.map((d) => d.steps));
    const chart = el("div", "cm-bars");
    chart.setAttribute("role", "img");
    for (const d of days) {
      const bar = el("div", "cm-bar");
      const fill = el("div", "cm-bar-fill");
      fill.style.height = `${Math.max(d.steps > 0 ? 4 : 0, (d.steps / max) * 100)}%`;
      bar.appendChild(fill);
      bar.title = `${d.date}: ${d.steps.toLocaleString(intlTag(L))}`;
      chart.appendChild(bar);
    }
    chart.setAttribute("aria-label", t(L, "statsActivity"));
    const axis = el("div", "cm-bars-axis");
    axis.append(
      el("span", undefined, days[0]?.date ?? ""),
      el("span", undefined, days.at(-1)?.date ?? "")
    );
    section.append(chart, axis);
    return section;
  }

  /** Time until a reset, compact ("3 h", "2 d"). */
  private resetIn(at: number): string {
    const ms = at - Date.now();
    if (!at || ms <= 0) return "";
    const fmt = new Intl.RelativeTimeFormat(intlTag(this.locale), { numeric: "always" });
    const h = ms / 3_600_000;
    return h < 1
      ? fmt.format(Math.ceil(ms / 60_000), "minute")
      : h < 48
        ? fmt.format(Math.round(h), "hour")
        : fmt.format(Math.round(h / 24), "day");
  }

  /** Plan limits of an OpenCode account (only shown when the server has any). */
  private planLimits(p: PlanLimitsView): HTMLElement {
    const L = this.locale;
    const section = el("div", "cm-list cm-limits");
    const head = el("div", "cm-group cm-group-row");
    head.appendChild(el("span", undefined, t(L, "limitsTitle", { workspace: p.workspace })));
    if (/^https?:\/\//i.test(p.usageURL)) {
      const link = el("a", "cm-status", t(L, "limitsOpen"));
      link.href = p.usageURL;
      head.appendChild(link);
    }
    section.appendChild(head);
    const row = (name: string, pct: number, limited: boolean, value: string): HTMLElement => {
      const r = el("div", "cm-meter-row" + (limited || pct >= 90 ? " limited" : ""));
      const meter = el("div", "cm-meter");
      meter.setAttribute("role", "meter");
      meter.setAttribute("aria-valuemin", "0");
      meter.setAttribute("aria-valuemax", "100");
      meter.setAttribute("aria-valuenow", String(Math.round(pct)));
      meter.setAttribute("aria-label", name);
      const fill = el("div", limited || pct >= 90 ? "cm-meter-bad" : "cm-meter-ok");
      fill.style.width = `${Math.min(100, pct)}%`;
      meter.appendChild(fill);
      r.append(el("span", "cm-meter-name", name), meter, el("span", "cm-meter-value", value));
      return r;
    };
    for (const m of p.meters) {
      const reset = this.resetIn(m.resetsAt);
      const value =
        (m.limited ? t(L, "limitsReached") : `${Math.round(m.percent)}%`) +
        (reset ? " · " + t(L, "limitsResets", { when: reset }) : "");
      const name = t(
        L,
        m.period === "rolling"
          ? "limitsRolling"
          : m.period === "weekly"
            ? "limitsWeekly"
            : "limitsMonthly"
      );
      section.appendChild(row(name, m.percent, m.limited, value));
    }
    for (const b of p.budgets) {
      const pct = b.limit > 0 ? (b.spent / b.limit) * 100 : 0;
      const reset = this.resetIn(b.resetsAt);
      const value =
        `${this.money(b.spent)} / ${this.money(b.limit)}` +
        (reset ? " · " + t(L, "limitsResets", { when: reset }) : "");
      section.appendChild(
        row(b.label || t(L, "limitsBudgetAll"), pct, b.limit > 0 && b.spent >= b.limit, value)
      );
    }
    return section;
  }

  private statsTools(s: StatsView): HTMLElement {
    const L = this.locale;
    const section = el("div", "cm-list");
    const head = el("div", "cm-group cm-group-row");
    head.append(
      el("span", undefined, t(L, "statsTools")),
      el(
        "span",
        "cm-status",
        t(L, "statsToolCalls", {
          calls: this.compact(s.tools.calls),
          failed: this.compact(s.tools.failed)
        })
      )
    );
    section.appendChild(head);
    const top = s.tools.usage.slice(0, 10);
    const max = Math.max(1, ...top.map((u) => u.calls));
    for (const u of top) {
      const row = el("div", "cm-meter-row");
      const meter = el("div", "cm-meter");
      const ok = el("div", "cm-meter-ok");
      ok.style.width = `${((u.calls - u.failed) / max) * 100}%`;
      const bad = el("div", "cm-meter-bad");
      bad.style.width = `${(u.failed / max) * 100}%`;
      meter.append(ok, bad);
      const value = el("span", "cm-meter-value", this.compact(u.calls));
      if (u.failed > 0)
        value.appendChild(el("span", "cm-err-text", ` · ${this.compact(u.failed)} ✕`));
      row.append(el("span", "cm-meter-name", u.name), meter, value);
      section.appendChild(row);
    }
    return section;
  }

  private statsModels(s: StatsView): HTMLElement {
    const L = this.locale;
    const section = el("div", "cm-list");
    section.appendChild(el("div", "cm-group", t(L, "statsModels")));
    for (const m of s.models) {
      const row = el("div", "cm-row");
      const main = el("div", "cm-main");
      main.append(
        el("div", "cm-name", m.model),
        el(
          "div",
          "cm-desc",
          t(L, "statsModelLine", {
            steps: this.compact(m.steps),
            tokens: this.compact(m.tokens),
            cost: this.money(m.cost)
          })
        )
      );
      row.appendChild(main);
      section.appendChild(row);
    }
    return section;
  }

  private renderMcp(data: CatalogData | null): HTMLElement {
    const L = this.locale;
    const root = el("div", "cm-pane");
    const bar = el("div", "cm-toolbar");
    bar.appendChild(el("div", "cm-hint", t(L, "mcpHint")));
    const add = button(
      t(L, "mcpAddServer"),
      () => {
        this.formOpen = !this.formOpen;
        this.render();
      },
      "primary"
    );
    add.prepend(icon("plus", 13));
    bar.appendChild(add);
    root.appendChild(bar);
    if (this.formOpen && data) root.appendChild(this.mcpForm(data));
    const list = el("div", "cm-list");
    const servers = data?.mcp ?? [];
    if (data && servers.length === 0) list.appendChild(el("div", "cm-empty", t(L, "mcpNoneYet")));
    for (const s of servers) list.appendChild(this.mcpRow(s, Boolean(data?.busy)));
    root.appendChild(list);
    if (data) {
      const names = new Set(servers.map((s) => s.name));
      const recommended = (data.presets ?? []).filter((p) => !names.has(p.id));
      if (recommended.length > 0) {
        root.appendChild(
          this.recommendedSection(
            t(L, "mcpRecommended"),
            data.hasWorkspace,
            recommended.map((p) => this.presetRow(p, data))
          )
        );
      }
    }
    return root;
  }

  private presetRow(p: McpPresetView, data: CatalogData): HTMLElement {
    const L = this.locale;
    const row = el("div", "cm-row");
    const main = el("div", "cm-main");
    const title = el("div", "cm-title");
    title.append(icon("plug", 12), el("span", "cm-name", p.title));
    title.appendChild(
      el("span", "cm-badge", t(L, p.kind === "local" ? "mcpBadgeLocal" : "mcpBadgeRemote"))
    );
    if (p.signIn) title.appendChild(el("span", "cm-badge", t(L, "mcpBadgeSignIn")));
    main.appendChild(title);
    const desc = PRESET_DESC[p.id];
    if (desc) main.appendChild(el("div", "cm-desc", t(L, desc)));
    const actions = el("div", "cm-actions");
    const add = button(t(L, "mcpAddPreset"), () =>
      this.send({
        kind: "addMcp",
        name: p.id,
        preset: p.id,
        scope: this.targetScope(data.hasWorkspace)
      })
    );
    add.disabled = Boolean(data.busy);
    actions.appendChild(add);
    row.append(main, actions);
    return row;
  }

  private statusLabel(status: McpServerView["status"]): string {
    const L = this.locale;
    switch (status) {
      case "connected":
        return t(L, "mcpStatusConnected");
      case "failed":
        return t(L, "mcpStatusFailed");
      case "needs_auth":
        return t(L, "mcpStatusNeedsAuth");
      case "disabled":
        return t(L, "mcpStatusDisabled");
      case "pending":
        return t(L, "mcpStatusPending");
      default:
        return t(L, "mcpStatusUnknown");
    }
  }

  private mcpRow(s: McpServerView, busy: boolean): HTMLElement {
    const L = this.locale;
    const row = el("div", "cm-row");
    const main = el("div", "cm-main");
    const title = el("div", "cm-title");
    title.append(
      el("span", `cm-dot ${s.status}`),
      el("span", "cm-name", s.name),
      el("span", `cm-status ${s.status}`, this.statusLabel(s.status))
    );
    if (s.scope) {
      title.appendChild(
        el("span", "cm-badge", t(L, s.scope === "project" ? "scopeProject" : "scopeGlobal"))
      );
    }
    main.appendChild(title);
    if (s.error) main.appendChild(el("div", "cm-desc cm-err-text", s.error));
    const actions = el("div", "cm-actions");
    const op = (o: Extract<CatalogAction, { kind: "mcp" }>["op"]): void =>
      this.send({ kind: "mcp", name: s.name, op: o });
    if (this.confirmRemove === s.name) {
      actions.append(
        button(
          t(L, "mcpRemoveConfirmShort"),
          () => {
            this.confirmRemove = null;
            op("remove");
          },
          "danger"
        ),
        button(
          t(L, "cancel"),
          () => {
            this.confirmRemove = null;
            this.render();
          },
          "ghost"
        )
      );
    } else {
      if (s.status === "needs_auth")
        actions.appendChild(button(t(L, "mcpAuth"), () => op("auth"), "primary"));
      if (s.status === "connected") {
        actions.appendChild(button(t(L, "mcpDisconnect"), () => op("disconnect")));
      } else if (!s.disabled) {
        actions.appendChild(button(t(L, "mcpConnect"), () => op("connect")));
      }
      if (s.browser && !s.disabled) {
        const show = s.browser === "headless";
        const b = button(t(L, show ? "mcpShowBrowser" : "mcpHideBrowser"), () =>
          op(show ? "showBrowser" : "hideBrowser")
        );
        b.title = t(L, show ? "mcpShowBrowserTitle" : "mcpHideBrowserTitle");
        actions.appendChild(b);
      }
      if (s.scope) {
        actions.appendChild(
          s.disabled
            ? button(t(L, "mcpEnableShort"), () => op("enable"))
            : button(t(L, "mcpDisableShort"), () => op("disable"))
        );
        actions.append(
          iconButton("file", t(L, "mcpOpenConfig"), () => op("openConfig")),
          iconButton("x", t(L, "mcpRemove"), () => {
            this.confirmRemove = s.name;
            this.render();
          })
        );
      }
    }
    if (busy) for (const b of Array.from(actions.querySelectorAll("button"))) b.disabled = true;
    row.append(main, actions);
    return row;
  }

  private mcpForm(data: CatalogData): HTMLElement {
    const L = this.locale;
    const form = el("div", "cm-form");
    const kind = el("select", "cm-input");
    kind.setAttribute("data-cm", "mcp-kind");
    const presets = (data.presets ?? []).map((p) => p.id);
    const presetLabel = (p: McpPresetView): string => p.title;
    for (const [value, label] of [
      ...(data.presets ?? []).map((p) => [p.id, presetLabel(p)] as const),
      ["local", t(L, "mcpCustomLocal")] as const,
      ["remote", t(L, "mcpCustomRemote")] as const
    ]) {
      const o = el("option", undefined, label);
      o.value = value;
      kind.appendChild(o);
    }
    const name = el("input", "cm-input");
    name.setAttribute("data-cm", "mcp-name");
    const command = el("input", "cm-input");
    command.placeholder = "npx -y @modelcontextprotocol/server-filesystem /path";
    command.setAttribute("data-cm", "mcp-command");
    const url = el("input", "cm-input");
    url.placeholder = "https://example.com/mcp";
    url.setAttribute("data-cm", "mcp-url");
    const commandField = field(t(L, "mcpCommandPrompt"), command);
    const urlField = field(t(L, "mcpUrlPrompt"), url);
    const scope = this.scopeSelect(data.hasWorkspace, "mcp-scope");
    const error = el("div", "cm-error");
    error.hidden = true;
    const sync = (): void => {
      commandField.hidden = kind.value !== "local";
      urlField.hidden = kind.value !== "remote";
      if (presets.includes(kind.value)) name.value = kind.value;
      else if (presets.includes(name.value)) name.value = "";
    };
    kind.addEventListener("change", sync);
    sync();
    const submit = (): void => {
      const n = name.value.trim();
      let msg = "";
      if (!MCP_NAME.test(n)) msg = t(L, "mcpNameInvalid");
      else if (kind.value === "local" && command.value.trim().length === 0) {
        msg = t(L, "mcpCommandRequired");
      } else if (kind.value === "remote" && !/^https?:\/\/\S+$/.test(url.value.trim())) {
        msg = t(L, "mcpUrlInvalid");
      }
      error.textContent = msg;
      error.hidden = msg.length === 0;
      if (msg) return;
      const action: Extract<CatalogAction, { kind: "addMcp" }> = {
        kind: "addMcp",
        name: n,
        scope: scope.value === "global" ? "global" : "project"
      };
      if (kind.value === "local") action.command = command.value.trim();
      else if (kind.value === "remote") action.url = url.value.trim();
      else action.preset = kind.value;
      this.send(action);
      this.formOpen = false;
      this.render();
    };
    const buttons = el("div", "cm-form-actions");
    buttons.append(
      button(t(L, "mcpAddButton"), submit, "primary"),
      button(
        t(L, "cancel"),
        () => {
          this.formOpen = false;
          this.render();
        },
        "ghost"
      )
    );
    form.append(
      field(t(L, "mcpTypeLabel"), kind),
      field(t(L, "mcpNamePrompt"), name),
      commandField,
      urlField,
      field(t(L, "scopeLabel"), scope),
      error,
      buttons
    );
    return form;
  }
}

/**
 * Continuous days between the first and last entry (YYYY-MM-DD, UTC date
 * math), missing days as 0 – at most the last `maxDays`.
 */
export function fillDays(
  activity: { date: string; steps: number }[],
  maxDays: number
): { date: string; steps: number }[] {
  if (activity.length === 0) return [];
  const byDate = new Map(activity.map((a) => [a.date, a.steps]));
  const parse = (d: string): number => Date.parse(d + "T00:00:00Z");
  const first = parse(activity[0]!.date);
  const last = parse(activity[activity.length - 1]!.date);
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) return activity;
  const out: { date: string; steps: number }[] = [];
  for (let ts = last; ts >= first && out.length < maxDays; ts -= 86_400_000) {
    const date = new Date(ts).toISOString().slice(0, 10);
    out.push({ date, steps: byDate.get(date) ?? 0 });
  }
  return out.reverse();
}
