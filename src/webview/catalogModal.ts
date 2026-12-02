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
  LibraryAgentView,
  LibrarySkillView,
  McpPresetView,
  McpServerView,
  SkillItem,
  WebviewToExtension
} from "../protocol";
import { t, type CatalogKey, type Locale } from "../i18n";
import { el, icon, iconButton } from "./render";

type Tab = CatalogTab;
type Post = (msg: WebviewToExtension) => void;

/** Same rules as src/chat/skillTemplate.ts / mcpConfig.ts (which use node:path). */
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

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
  /** Latest data per tab (null = loading). */
  private data: Record<Tab, CatalogData | null> = { skills: null, mcp: null, agents: null };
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
      ["mcp", t(locale, "tabMcp"), "plug"]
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

  update(data: CatalogData): void {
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
