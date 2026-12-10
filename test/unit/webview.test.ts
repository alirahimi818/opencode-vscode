// @vitest-environment jsdom
/**
 * Webview smoke test: runs the real entry point (webview.ts) against a mock
 * of the REAL VS Code webview API – deliberately only postMessage/getState/
 * setState, since that is all window.acquireVsCodeApi() provides. Messages
 * from the extension arrive as DOM `message` events on window.
 *
 * Would have caught the 0.2.x bug where the app crashed on startup
 * (api.onDidReceiveMessage does not exist on the webview side) and the UI
 * hung forever on the „Verbinde mit dem OpenCode-Server…“ placeholder.
 */
import { expect, it, vi } from "vitest";
import { GAUGE_CIRCUMFERENCE, tableToMarkdown } from "../../src/webview/render";
import { isLargePastedText, quoteToBlock } from "../../src/webview/app";
import { STALE_DEBOUNCE_MS } from "../../src/webview/catalogModal";

const posts: unknown[] = [];

/** Real shape of acquireVsCodeApi(): NO onDidReceiveMessage. */
function installVsCodeApi(): void {
  (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
    postMessage: (m: unknown) => posts.push(m),
    getState: () => null,
    setState: () => undefined
  });
}

it("webview app starts with the real VS Code API and processes messages", async () => {
  installVsCodeApi();
  document.body.innerHTML = '<div id="root"></div>';

  // Scenario: Persian system (browser language fa-IR) with LTR VS Code
  // (no data-ui-language) → the UI stays LTR.
  vi.stubGlobal("navigator", {
    ...navigator,
    language: "fa-IR",
    languages: ["fa-IR"]
  });

  // Scenario: German VS Code – the extension sets data-locale="de" in the
  // HTML (base language de → German, otherwise en).
  document.documentElement.setAttribute("data-locale", "de");

  // main() runs on import; if the API shape is wrong (old bug:
  // onDidReceiveMessage is not a function), the import rejects.
  await import("../../src/webview/webview");
  vi.unstubAllGlobals();

  // The app reported ready and shows the connection placeholder in its
  // initial state ("connecting").
  expect(posts.some((p) => (p as { type?: string })?.type === "ready")).toBe(true);
  expect(document.body.textContent).toContain("Verbinde mit dem OpenCode-Server…");

  // Fallback without dir attribute: LTR despite fa-IR browser language,
  // because the (LTR) VS Code decides the direction.
  expect(document.documentElement.getAttribute("dir")).toBe("ltr");
  expect(document.documentElement.getAttribute("lang")).toBe("de");

  // The extension reports the connected status as a DOM message event.
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "connection", status: "connected" } })
  );
  await new Promise((r) => setTimeout(r, 10));

  // The placeholder must disappear once the status is updated.
  expect(document.body.textContent).not.toContain("Verbinde mit dem OpenCode-Server…");
});

it("a dir attribute set by the extension host is preserved (e.g. RTL)", async () => {
  // The extension host sets dir in the HTML; the app must not override it,
  // even if the browser language is LTR.
  vi.resetModules();
  document.documentElement.setAttribute("dir", "rtl");
  await import("../../src/webview/webview");
  expect(document.documentElement.getAttribute("dir")).toBe("rtl");
});

it("auto: an RTL VS Code language (data attribute) leads to RTL", async () => {
  // Without dir attribute (auto mode) but with VS Code language "fa", the
  // extension passes data-ui-language → the webview picks RTL.
  vi.resetModules();
  document.documentElement.removeAttribute("dir");
  document.documentElement.setAttribute("data-ui-language", "fa");
  await import("../../src/webview/webview");
  expect(document.documentElement.getAttribute("dir")).toBe("rtl");
});

it("chat tab closes on middle click (auxclick)", async () => {
  posts.length = 0;
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatTabs",
        tabs: [
          { id: "tab-1", sessionID: "ses_1" },
          { id: "tab-2", sessionID: null }
        ],
        activeId: "tab-1"
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  const tab = document.querySelector<HTMLElement>(".chat-tab");
  expect(tab).toBeTruthy();

  tab?.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 10));

  expect(
    posts.some(
      (p) =>
        (p as { type?: string })?.type === "closeChatTab" && (p as { id?: string }).id === "tab-1"
    )
  ).toBe(true);
});

it("selecting a chat in the chat list closes the list", async () => {
  vi.resetModules();
  // Remove all earlier app instances from the DOM – the test talks only to
  // the current instance.
  document.getElementById("root")?.replaceChildren();
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app");
  expect(app).not.toBeNull();
  const panel = app!.querySelector(".session-panel") as HTMLElement;
  const toggle = app!.querySelector(
    'button[aria-label="Chat-Liste anzeigen/ausblenden"]'
  ) as HTMLElement;

  // Fill the chat list with two sessions.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "sessionList",
        sessions: [
          { id: "ses-a", title: "Chat A", updatedAt: Date.now() },
          { id: "ses-b", title: "Chat B", updatedAt: Date.now() }
        ],
        activeID: "ses-a",
        scope: "all",
        projectAvailable: false
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  // Open the list and pick another chat.
  toggle.click();
  expect(panel.hidden).toBe(false);
  const before = posts.length;
  const row = Array.from(app!.querySelectorAll(".session-row")).find(
    (r) => r.querySelector(".session-title")?.textContent === "Chat B"
  ) as HTMLElement;
  row.click();

  // The list must have closed by itself …
  expect(panel.hidden).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  // …and the selected session must have been reported to the extension.
  expect(
    posts
      .slice(before)
      .some(
        (p) =>
          (p as { type?: string; sessionID?: string })?.type === "switchSession" &&
          (p as { sessionID?: string }).sessionID === "ses-b"
      )
  ).toBe(true);
});

it("settings menu: gear opens it, an entry posts the message", async () => {
  vi.resetModules();
  // Remove all earlier app instances from the DOM – the test talks only to
  // the current instance.
  document.getElementById("root")?.replaceChildren();
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app");
  expect(app).not.toBeNull();
  const gear = app!.querySelector('button[aria-label="Einstellungen"]') as HTMLElement;
  const menu = app!.querySelector(".settings-menu") as HTMLElement;
  expect(gear).toBeTruthy();
  expect(menu).toBeTruthy();
  expect(menu.hidden).toBe(true);

  // The menu starts closed.
  gear.click();
  expect(menu.hidden).toBe(false);
  expect(gear.getAttribute("aria-expanded")).toBe("true");

  // Escape closes the menu again (focus is on the gear).
  gear.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(menu.hidden).toBe(true);
  expect(gear.getAttribute("aria-expanded")).toBe("false");

  // Reopen it and pick the first entry ("Restart local server" = the former
  // reload button): the menu closes and the message goes to the extension.
  gear.click();
  const before = posts.length;
  const items = Array.from(menu.querySelectorAll<HTMLElement>(".settings-item"));
  // Skills, agents, MCP servers, chat rules, providers, permissions, statistics, task list, then the server entries.
  expect(items.length).toBe(12);
  // Task list stays hidden until the extension reports its state.
  expect(items[7]!.hidden).toBe(true);
  items[8]!.click();
  expect(menu.hidden).toBe(true);
  expect(posts.slice(before).some((p) => (p as { type?: string })?.type === "restartServer")).toBe(
    true
  );

  // State "off" → visible, unchecked; click turns it on.
  window.dispatchEvent(new MessageEvent("message", { data: { type: "features", todo: false } }));
  await new Promise((r) => setTimeout(r, 10));
  expect(items[7]!.hidden).toBe(false);
  expect(items[7]!.getAttribute("aria-checked")).toBe("false");
  gear.click();
  items[7]!.click();
  expect(posts).toContainEqual({ type: "setTodo", enabled: true });
});

it("model pill: menu with description, checkmark and thinking-level dots", async () => {
  vi.resetModules();
  // jsdom has no scrollIntoView – the app uses it to scroll the highlighted
  // row of the model menu into view.
  (
    Element.prototype as unknown as { scrollIntoView: (o?: ScrollIntoViewOptions) => void }
  ).scrollIntoView = () => undefined;
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  posts.length = 0;
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app");
  expect(app).not.toBeNull();
  const pill = app!.querySelector(".model-pill") as HTMLElement;
  const menu = app!.querySelector(".model-menu") as HTMLElement;
  expect(pill).toBeTruthy();
  expect(menu).toBeTruthy();
  expect(menu.hidden).toBe(true);
  expect(pill.querySelector(".model-pill-label")?.textContent).toBe("Auto");

  // The extension reports two models with metadata and a selection.
  const models = [
    {
      ref: { id: "gpt", providerID: "openai" },
      label: "GPT",
      providerName: "openai",
      variants: ["low", "high"],
      context: 128000,
      vision: true,
      released: Date.UTC(2024, 5, 1)
    },
    {
      ref: { id: "qwen", providerID: "twos" },
      label: "Qwen",
      providerName: "twos",
      variants: ["fast"]
    }
  ];
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "",
        messages: [],
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: { id: "gpt", providerID: "openai" },
        models,
        permissionMode: "ask"
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(pill.querySelector(".model-pill-label")?.textContent).toBe("GPT");

  // Open the menu: default entry plus both models with description.
  pill.click();
  expect(menu.hidden).toBe(false);
  const items = Array.from(menu.querySelectorAll<HTMLElement>(".model-item"));
  expect(items.length).toBe(3);
  expect(items[0]!.querySelector(".model-item-name")?.textContent).toBe("Default (recommended)");
  const gpt = items[1]!;
  expect(gpt.querySelector(".model-item-name")?.textContent).toBe("GPT");
  const gptDesc = gpt.querySelector(".model-item-desc")?.textContent ?? "";
  expect(gptDesc).toContain("openai");
  expect(gptDesc).toContain("128k");
  expect(gptDesc).toContain("2024");
  // GPT is selected → checkmark; the default entry is not.
  expect(gpt.querySelector("svg")).toBeTruthy();
  expect(items[0]!.querySelector("svg")).toBeNull();

  // The highlight cursor follows the mouse (QuickPick behavior), the checkmark
  // stays on the selected model – the two need not coincide, but must never
  // look contradictory.
  gpt.dispatchEvent(new MouseEvent("mouseenter"));
  expect(
    menu.querySelector(".model-item.active")?.querySelector(".model-item-name")?.textContent
  ).toBe("GPT");
  items[0]!.dispatchEvent(new MouseEvent("mouseenter"));
  expect(
    menu.querySelector(".model-item.active")?.querySelector(".model-item-name")?.textContent
  ).toBe("Default (recommended)");
  expect(items[1]!.querySelector("svg")).toBeTruthy();

  // Regression (0.4.2): the hover update must NOT re-render – the same DOM
  // nodes must stay, otherwise replaceChildren() + scrollIntoView under a
  // stationary cursor cause endless enter/render cycles on wheel scrolling
  // (the list won't scroll, "hangs").
  const nodesAfterHover = Array.from(menu.querySelectorAll<HTMLElement>(".model-item"));
  nodesAfterHover.forEach((n, i) => expect(n).toBe(items[i]));

  // Pick Qwen via mousedown (focus stays on the pill) → selectModel.
  const before = posts.length;
  items[2]!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(true);
  const qwenPost = posts
    .slice(before)
    .map(
      (p) => p as { type?: string; model?: { id?: string; providerID?: string; variant?: string } }
    )
    .find((p) => p.type === "selectModel");
  expect(qwenPost?.model?.id).toBe("qwen");
  expect(qwenPost?.model?.providerID).toBe("twos");
  expect(qwenPost?.model?.variant).toBeUndefined();

  // The extension confirms the selection → menu with dot slider:
  // without a variant only the default dot is filled.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "modelChanged", model: { id: "qwen", providerID: "twos" }, models }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(pill.querySelector(".model-pill-label")?.textContent).toBe("Qwen");
  pill.click();
  let dots = Array.from(menu.querySelectorAll<HTMLElement>(".think-dot"));
  expect(dots.length).toBe(2);
  expect(dots[0]!.classList.contains("on")).toBe(true);
  expect(dots[1]!.classList.contains("on")).toBe(false);

  // Pick variant "fast" via dot → selectModel with variant.
  const beforeDot = posts.length;
  dots[1]!.click();
  const variantPost = posts
    .slice(beforeDot)
    .map((p) => p as { type?: string; model?: { id?: string; variant?: string } })
    .find((p) => p.type === "selectModel");
  expect(variantPost?.model?.id).toBe("qwen");
  expect(variantPost?.model?.variant).toBe("fast");

  // Confirmation with variant → both dots filled, pill shows the level.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "modelChanged",
        model: { id: "qwen", providerID: "twos", variant: "fast" },
        models
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(pill.querySelector(".model-pill-label")?.textContent).toBe("Qwen · fast");
  dots = Array.from(menu.querySelectorAll<HTMLElement>(".think-dot"));
  expect(dots[0]!.classList.contains("on")).toBe(true);
  expect(dots[1]!.classList.contains("on")).toBe(true);

  // Back to default (first dot) → selectModel without variant.
  const beforeReset = posts.length;
  dots[0]!.click();
  const resetPost = posts
    .slice(beforeReset)
    .map((p) => p as { type?: string; model?: { id?: string; variant?: string } })
    .find((p) => p.type === "selectModel");
  expect(resetPost?.model?.id).toBe("qwen");
  expect(resetPost?.model?.variant).toBeUndefined();
});

it("mode pill: menu with three modes plus Plan, description and checkmark", async () => {
  vi.resetModules();
  (
    Element.prototype as unknown as { scrollIntoView: (o?: ScrollIntoViewOptions) => void }
  ).scrollIntoView = () => undefined;
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  posts.length = 0;
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app");
  expect(app).not.toBeNull();
  const pill = app!.querySelector(".mode-pill") as HTMLElement;
  const menu = app!.querySelector(".mode-menu") as HTMLElement;
  expect(pill).toBeTruthy();
  expect(menu).toBeTruthy();
  expect(menu.hidden).toBe(true);
  // Default mode is "Ask".
  expect(pill.querySelector(".mode-pill-label")?.textContent).toBe("Ask");

  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_1",
        messages: [],
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "auto"
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(pill.querySelector(".mode-pill-label")?.textContent).toBe("Auto");

  // Open the menu: the three modes plus Plan as fourth entry.
  pill.click();
  expect(menu.hidden).toBe(false);
  const items = Array.from(menu.querySelectorAll<HTMLElement>(".mode-item"));
  expect(items.length).toBe(4);
  expect(items[0]!.querySelector(".mode-item-name")?.textContent).toBe("Ask");
  expect(items[0]!.querySelector(".mode-item-desc")?.textContent).toBe("Ask before every change");
  expect(items[3]!.querySelector(".mode-item-name")?.textContent).toBe("Plan");
  expect(items[3]!.querySelector(".mode-item-desc")?.textContent).toBe(
    "Agent plans without changing anything"
  );
  // "Auto" is selected → checkmark; "Ask" and "Plan" are not.
  expect(items[1]!.querySelector("svg")).toBeTruthy();
  expect(items[0]!.querySelector("svg")).toBeNull();
  expect(items[3]!.querySelector("svg")).toBeNull();

  // Hover: the highlight cursor follows the mouse …
  items[0]!.dispatchEvent(new MouseEvent("mouseenter"));
  expect(
    menu.querySelector(".mode-item.active")?.querySelector(".mode-item-name")?.textContent
  ).toBe("Ask");
  // … and the checkmark stays on the selected mode.
  expect(items[1]!.querySelector("svg")).toBeTruthy();

  // Regression (0.4.2): the hover update must NOT re-render – the same DOM
  // nodes must remain (otherwise wheel scrolling hangs).
  const nodesAfterHover = Array.from(menu.querySelectorAll<HTMLElement>(".mode-item"));
  nodesAfterHover.forEach((n, i) => expect(n).toBe(items[i]));

  // Pick "Bypass" via mousedown → setPermissionMode to the extension.
  const before = posts.length;
  items[2]!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(true);
  const post = posts
    .slice(before)
    .map((p) => p as { type?: string; mode?: string })
    .find((p) => p.type === "setPermissionMode");
  expect(post?.mode).toBe("bypass");

  // Extension confirmation (full chatState) → pill shows the new mode.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_1",
        messages: [],
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "bypass"
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(pill.querySelector(".mode-pill-label")?.textContent).toBe("Bypass");

  // Pick Plan via mousedown → enterPlan to the extension.
  pill.click();
  expect(menu.hidden).toBe(false);
  const planItems = Array.from(menu.querySelectorAll<HTMLElement>(".mode-item"));
  const beforePlan = posts.length;
  planItems[3]!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(true);
  const planPost = posts
    .slice(beforePlan)
    .map((p) => p as { type?: string })
    .find((p) => p.type === "enterPlan");
  expect(planPost).toBeTruthy();

  // Without a session (empty chat) Plan is selectable too – the choice applies
  // to the next session (enterPlan, not disabled).
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "",
        messages: [],
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "bypass"
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  pill.click();
  expect(menu.hidden).toBe(false);
  const emptyItems = Array.from(menu.querySelectorAll<HTMLElement>(".mode-item"));
  expect(emptyItems[3]!.getAttribute("aria-disabled")).toBeNull();
  const beforeEmptyPlan = posts.length;
  emptyItems[3]!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(true);
  const emptyPlanPost = posts
    .slice(beforeEmptyPlan)
    .map((p) => p as { type?: string })
    .find((p) => p.type === "enterPlan");
  expect(emptyPlanPost).toBeTruthy();
});

it('"/" button opens the command menu without a typed /', async () => {
  vi.resetModules();
  (
    Element.prototype as unknown as { scrollIntoView: (o?: ScrollIntoViewOptions) => void }
  ).scrollIntoView = () => undefined;
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  posts.length = 0;
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app");
  expect(app).not.toBeNull();
  const input = app!.querySelector<HTMLTextAreaElement>("textarea.chat-input");
  const menu = app!.querySelector(".slash-menu") as HTMLElement;
  expect(input).toBeTruthy();
  expect(menu.hidden).toBe(true);

  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "commands",
        commands: [
          { name: "init", description: "Initializes the project." },
          { name: "review" },
          { name: "status" }
        ]
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  const names = (): string[] =>
    Array.from(menu.querySelectorAll(".slash-name")).map((n) => n.textContent ?? "");

  // The button opens the menu on an empty field – all commands are listed
  // (forced mode, no "/" needed).
  const btn = app!.querySelector('button[aria-label="Open command menu"]');
  expect(btn).toBeTruthy();
  btn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(false);
  expect(names()).toEqual(["/init", "/review", "/status", "Manage skills…"]);

  // A second click closes the menu (toggle) – a third reopens it.
  btn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(true);
  btn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(false);
  expect(names()).toEqual(["/init", "/review", "/status", "Manage skills…"]);

  // Typing filters the content without a leading "/" as prefix …
  input!.value = "re";
  input!.dispatchEvent(new Event("input", { bubbles: true }));
  expect(menu.hidden).toBe(false);
  expect(names()).toEqual(["/review"]);

  // … and mousedown picks: "/review " in the field, menu closed.
  menu
    .querySelector(".slash-item")!
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(true);
  expect(input!.value).toBe("/review ");

  // Classic behavior remains: a typed "/" at the start of the field still
  // opens the menu (prefix filter as before).
  input!.value = "/in";
  input!.dispatchEvent(new Event("input", { bubbles: true }));
  expect(menu.hidden).toBe(false);
  expect(names()).toEqual(["/init"]);
});

it("skills in the / menu: selection adds a skill chip, manage opens the catalog", async () => {
  const app = document.querySelector(".chat-app");
  const input = app!.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
  const menu = app!.querySelector(".slash-menu") as HTMLElement;
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "skills",
        skills: [
          { id: "review-pr", name: "review-pr", description: "PRs reviewen", scope: "project" }
        ]
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const names = (): string[] =>
    Array.from(menu.querySelectorAll(".slash-name")).map((n) => n.textContent ?? "");

  // Prefix "rev" matches command and skill; the skill carries a badge.
  input.value = "/rev";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(names()).toEqual(["/review", "/review-pr"]);
  expect(menu.querySelector(".slash-skill .slash-badge")?.textContent).toBe("skill");

  // Selecting the skill: chip request to the extension, typed filter gone.
  posts.length = 0;
  menu
    .querySelector(".slash-skill")!
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(posts).toContainEqual({ type: "attachSkill", skillID: "review-pr" });
  expect(input.value).toBe("");
  expect(menu.hidden).toBe(true);

  // "/" alone: manage entry at the very bottom → openCatalog.
  input.value = "/";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  posts.length = 0;
  menu
    .querySelector(".slash-manageSkills")!
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(posts).toContainEqual({ type: "openCatalog", what: "skills" });
  // Close the modal again (Esc).
  document
    .querySelector(".cm-dialog")!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect((document.querySelector(".cm-overlay") as HTMLElement).hidden).toBe(true);
  // The former plug button in the action row is gone.
  expect(app!.querySelector('button[aria-label^="MCP servers"]')).toBeNull();
});

it("click outside closes the / menu and the chat list", async () => {
  const app = document.querySelector(".chat-app")!;
  const input = app.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
  const menu = app.querySelector(".slash-menu") as HTMLElement;
  const panel = app.querySelector(".session-panel") as HTMLElement;
  const down = (node: Element): void => {
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  };
  input.value = "/";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(menu.hidden).toBe(false);
  // A click into the input keeps the menu open …
  down(input);
  expect(menu.hidden).toBe(false);
  // … a click into the message area closes it.
  down(app.querySelector(".chat-header")!);
  expect(menu.hidden).toBe(true);

  const toggle = app.querySelector<HTMLButtonElement>('button[aria-label="Show/hide chat list"]')!;
  expect(toggle).toBeTruthy();
  toggle.click();
  expect(panel.hidden).toBe(false);
  down(panel);
  expect(panel.hidden).toBe(false);
  down(input);
  expect(panel.hidden).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});

it("manage modal: MCP tab with status, actions and add", async () => {
  const app = document.querySelector(".chat-app")!;
  const overlay = document.querySelector(".cm-overlay") as HTMLElement;
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "catalog", data } }));
  };
  const click = (node: Element | null | undefined): void => {
    node!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  };
  const buttons = (root: Element): HTMLButtonElement[] =>
    Array.from(root.querySelectorAll<HTMLButtonElement>("button.cm-btn"));
  const byText = (root: Element, text: string): HTMLButtonElement | undefined =>
    buttons(root).find((b) => b.textContent === text);

  // Settings → "MCP servers" opens the modal on the MCP tab and requests data.
  posts.length = 0;
  click(app.querySelector(".settings-wrap > button"));
  click(Array.from(app.querySelectorAll(".settings-item"))[2]);
  expect(overlay.hidden).toBe(false);
  expect(posts).toContainEqual({ type: "openCatalog", what: "mcp" });
  expect(overlay.querySelector(".cm-banner")?.textContent).toContain("Loading");

  send({
    what: "mcp",
    hasWorkspace: true,
    presets: [
      { id: "playwright", title: "Playwright", kind: "local" },
      { id: "context7", title: "Context7", kind: "remote" },
      { id: "sentry", title: "Sentry", kind: "remote", signIn: true }
    ],
    mcp: [
      {
        name: "playwright",
        status: "connected",
        scope: "project",
        disabled: false,
        browser: "headless"
      },
      { name: "broken", status: "failed", error: "exit 1" }
    ]
  });
  await new Promise((r) => setTimeout(r, 0));
  // Recommended: only presets that are not installed yet, with badges.
  const recommended = overlay.querySelector(".cm-recommended")!;
  expect(Array.from(recommended.querySelectorAll(".cm-name")).map((n) => n.textContent)).toEqual([
    "Context7",
    "Sentry"
  ]);
  expect(recommended.textContent).toContain("Sign-in");
  expect(recommended.textContent).toContain("Up-to-date documentation");
  posts.length = 0;
  click(byText(recommended.querySelectorAll(".cm-row")[1]!, "Add"));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "addMcp", name: "sentry", preset: "sentry", scope: "project" }
  });
  // Install target "Global" applies to the next add.
  const target = recommended.querySelector<HTMLSelectElement>('[data-cm="recommend-scope"]')!;
  target.value = "global";
  target.dispatchEvent(new Event("change"));
  posts.length = 0;
  click(byText(recommended.querySelectorAll(".cm-row")[0]!, "Add"));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "addMcp", name: "context7", preset: "context7", scope: "global" }
  });

  const rows = Array.from(overlay.querySelectorAll(".cm-list:not(.cm-recommended) > .cm-row"));
  expect(rows.map((r) => r.querySelector(".cm-name")?.textContent)).toEqual([
    "playwright",
    "broken"
  ]);
  expect(rows[1]!.querySelector(".cm-err-text")?.textContent).toBe("exit 1");

  // Headless browser server → "Show browser".
  posts.length = 0;
  click(byText(rows[0]!, "Show browser"));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "mcp", name: "playwright", op: "showBrowser" }
  });
  expect(byText(rows[1]!, "Show browser")).toBeUndefined();

  // Disconnect → catalogAction; remove only after confirmation.
  posts.length = 0;
  click(byText(rows[0]!, "Disconnect"));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "mcp", name: "playwright", op: "disconnect" }
  });
  posts.length = 0;
  click(rows[0]!.querySelector('button[aria-label="Remove"]'));
  expect(posts).toEqual([]);
  const confirmRow = overlay.querySelectorAll(".cm-row")[0]!;
  click(byText(confirmRow, "Really remove?"));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "mcp", name: "playwright", op: "remove" }
  });

  // Add: Playwright template is preselected (name prefilled).
  click(byText(overlay, "Add server"));
  const nameInput = overlay.querySelector<HTMLInputElement>('[data-cm="mcp-name"]')!;
  expect(nameInput.value).toBe("playwright");
  // Custom command without input → validation error, nothing sent.
  const kind = overlay.querySelector<HTMLSelectElement>('[data-cm="mcp-kind"]')!;
  kind.value = "local";
  kind.dispatchEvent(new Event("change"));
  nameInput.value = "fs";
  posts.length = 0;
  click(byText(overlay, "Add"));
  expect(posts).toEqual([]);
  expect(overlay.querySelector(".cm-error")?.textContent).toBe("Please enter a command.");
  overlay.querySelector<HTMLInputElement>('[data-cm="mcp-command"]')!.value = "npx -y srv /tmp";
  click(byText(overlay, "Add"));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "addMcp", name: "fs", scope: "project", command: "npx -y srv /tmp" }
  });

  // Progress: busy banner, action buttons disabled.
  send({
    what: "mcp",
    hasWorkspace: true,
    busy: "Waiting for fs…",
    mcp: [{ name: "fs", status: "pending", scope: "project" }]
  });
  expect(overlay.querySelector(".cm-banner.busy")?.textContent).toBe("Waiting for fs…");
  expect(buttons(overlay.querySelector(".cm-row")!).every((b) => b.disabled)).toBe(true);

  // Esc closes.
  overlay
    .querySelector(".cm-dialog")!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(overlay.hidden).toBe(true);
});

it("manage modal: skills tab – search, use, create", async () => {
  const overlay = document.querySelector(".cm-overlay") as HTMLElement;
  const click = (node: Element | null | undefined): void => {
    node!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  };
  const byText = (text: string): HTMLButtonElement | undefined =>
    Array.from(overlay.querySelectorAll<HTMLButtonElement>("button.cm-btn")).find(
      (b) => b.textContent === text
    );

  // Open from the command palette (showCatalog).
  posts.length = 0;
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "showCatalog", what: "skills" } })
  );
  expect(overlay.hidden).toBe(false);
  expect(posts).toContainEqual({ type: "openCatalog", what: "skills" });
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "catalog",
        data: {
          what: "skills",
          hasWorkspace: false,
          skills: [
            {
              id: "pdf",
              name: "pdf",
              description: "PDFs bearbeiten",
              scope: "user",
              path: "/h/pdf/SKILL.md"
            },
            {
              id: "opencode",
              name: "OpenCode",
              scope: "builtin",
              path: "skill://opencode/SKILL.md"
            }
          ],
          skillLibrary: [
            { id: "pdf", description: "already installed → not recommended" },
            { id: "code-review", description: "Review code changes for bugs" }
          ]
        }
      }
    })
  );
  const names = (): string[] =>
    Array.from(overlay.querySelectorAll(".cm-list:not(.cm-recommended) .cm-row .cm-name")).map(
      (n) => n.textContent ?? ""
    );
  expect(names()).toEqual(["pdf", "OpenCode"]);
  // Recommended: library skills that are not installed; no workspace → global.
  const recommended = overlay.querySelector(".cm-recommended")!;
  expect(Array.from(recommended.querySelectorAll(".cm-name")).map((n) => n.textContent)).toEqual([
    "code-review"
  ]);
  posts.length = 0;
  click(
    Array.from(recommended.querySelectorAll("button")).find((b) => b.textContent === "Install")
  );
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "installSkill", id: "code-review", scope: "global" }
  });
  // Built-in skills have no "open file" button.
  expect(overlay.querySelectorAll('.cm-row button[aria-label="Open SKILL.md"]').length).toBe(1);

  const search = overlay.querySelector<HTMLInputElement>('[data-cm="skill-search"]')!;
  search.value = "pdfs";
  search.dispatchEvent(new Event("input"));
  expect(names()).toEqual(["pdf"]);

  // Use → request skill chip, modal closes.
  posts.length = 0;
  click(byText("Use"));
  expect(posts).toContainEqual({ type: "attachSkill", skillID: "pdf" });
  expect(overlay.hidden).toBe(true);

  // Create (no workspace: only "Global" selectable) – let the agent write it.
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "showCatalog", what: "skills" } })
  );
  click(byText("New skill"));
  const scope = overlay.querySelector<HTMLSelectElement>('[data-cm="skill-scope"]')!;
  expect(scope.value).toBe("global");
  overlay.querySelector<HTMLInputElement>('[data-cm="skill-name"]')!.value = "Bad Name";
  posts.length = 0;
  click(byText("Let the agent write it"));
  expect(posts).toEqual([]);
  expect(overlay.querySelector<HTMLElement>(".cm-error")?.hidden).toBe(false);
  overlay.querySelector<HTMLInputElement>('[data-cm="skill-name"]')!.value = "release-notes";
  overlay.querySelector<HTMLTextAreaElement>('[data-cm="skill-desc"]')!.value = "Schreibt Notizen";
  click(byText("Let the agent write it"));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: {
      kind: "createSkill",
      name: "release-notes",
      description: "Schreibt Notizen",
      scope: "global",
      mode: "agent"
    }
  });
  expect(overlay.hidden).toBe(true);
});

it("catalog: catalogStale reloads the open tab (debounced), other tabs not", async () => {
  window.dispatchEvent(new MessageEvent("message", { data: { type: "showCatalog", what: "mcp" } }));
  posts.length = 0;
  for (let i = 0; i < 3; i++) {
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "catalogStale", what: "mcp" } })
    );
  }
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "catalogStale", what: "skills" } })
  );
  expect(posts).toEqual([]);
  await new Promise((r) => setTimeout(r, STALE_DEBOUNCE_MS + 50));
  // (Earlier imports left several app instances – each open modal reloads once.)
  expect(posts.length).toBeGreaterThan(0);
  expect(
    posts.every((p) => JSON.stringify(p) === JSON.stringify({ type: "openCatalog", what: "mcp" }))
  ).toBe(true);
  document.querySelector<HTMLButtonElement>(".cm-close")?.click();
});

it("catalog: providers tab – search, API key, OAuth, terminal, sign-in box", async () => {
  const overlay = document.querySelector<HTMLElement>(".cm-overlay")!;
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "showCatalog", what: "providers" } })
  );
  expect(posts).toContainEqual({ type: "openCatalog", what: "providers" });
  const providers = [
    {
      id: "anthropic",
      name: "Anthropic",
      credentials: [{ id: "cred_1", label: "work", method: "key" }],
      envNames: ["ANTHROPIC_API_KEY"],
      hasModels: true,
      methods: [{ kind: "key" }]
    },
    {
      id: "openai",
      name: "OpenAI",
      credentials: [],
      envNames: ["OPENAI_API_KEY"],
      hasModels: false,
      methods: [
        { kind: "key" },
        { kind: "oauth", id: "chatgpt", label: "Sign in with ChatGPT" },
        { kind: "terminal", label: "Codex device code" }
      ]
    },
    ...Array.from({ length: 40 }, (_, i) => ({
      id: "p" + i,
      name: "Provider " + i,
      credentials: [],
      envNames: [],
      hasModels: false,
      methods: [{ kind: "key" }]
    }))
  ];
  const deliver = (extra: Record<string, unknown> = {}): void => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "catalog",
          data: { what: "providers", hasWorkspace: true, providers, ...extra }
        }
      })
    );
  };
  deliver();
  const dialog = overlay.querySelector(".cm-dialog")!;
  const rows = (): HTMLElement[] =>
    Array.from(dialog.querySelectorAll<HTMLElement>(".cm-provider"));
  // Without a search: first page plus the "more" hint.
  expect(rows().length).toBe(30);
  expect(dialog.textContent).toContain("12 more");
  expect(rows()[0]!.textContent).toContain("Signed in");
  expect(rows()[0]!.textContent).toContain("work");

  // Search narrows the list.
  const search = dialog.querySelector<HTMLInputElement>('[data-cm="provider-search"]')!;
  search.value = "open";
  search.dispatchEvent(new Event("input"));
  expect(rows().map((r) => r.querySelector(".cm-name")?.textContent)).toEqual(["OpenAI"]);
  const openai = rows()[0]!;
  expect(openai.textContent).toContain("Or set OPENAI_API_KEY");

  // API key: the field opens, submit sends the key and clears the field.
  posts.length = 0;
  Array.from(openai.querySelectorAll<HTMLButtonElement>("button"))
    .find((b) => b.textContent === "API key")!
    .click();
  const key = dialog.querySelector<HTMLInputElement>('[data-cm="provider-key"]')!;
  expect(key.type).toBe("password");
  key.value = "sk-test";
  key.closest("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "providerKey", providerID: "openai", key: "sk-test" }
  });
  expect(key.value).toBe("");

  // OAuth and terminal buttons.
  const btn = (label: string): HTMLButtonElement =>
    Array.from(rows()[0]!.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === label
    )!;
  btn("Sign in with ChatGPT").click();
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "providerOAuth", providerID: "openai", methodID: "chatgpt" }
  });
  btn("Sign in in terminal…").click();
  expect(posts).toContainEqual({ type: "catalogAction", action: { kind: "providerTerminal" } });

  // Remove a stored sign-in.
  // (The API key toggle re-rendered the pane – fresh search field.)
  const search2 = dialog.querySelector<HTMLInputElement>('[data-cm="provider-search"]')!;
  search2.value = "anthro";
  search2.dispatchEvent(new Event("input"));
  rows()[0]!.querySelector<HTMLButtonElement>(".cm-cred button")!.click();
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "providerDisconnect", credentialID: "cred_1" }
  });

  // Running sign-in with code entry.
  deliver({
    providerAuth: {
      providerID: "openai",
      attemptID: "att_1",
      url: "https://auth.example/x",
      instructions: "Enter the code shown",
      mode: "code",
      status: "pending"
    }
  });
  const box = dialog.querySelector<HTMLElement>(".cm-auth")!;
  expect(box.textContent).toContain("Enter the code shown");
  expect(box.querySelector<HTMLAnchorElement>("a")!.href).toBe("https://auth.example/x");
  const code = box.querySelector<HTMLInputElement>('[data-cm="provider-code"]')!;
  code.value = "AB-12";
  code.closest("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "providerOAuthCode", providerID: "openai", attemptID: "att_1", code: "AB-12" }
  });
  Array.from(box.querySelectorAll<HTMLButtonElement>("button"))
    .find((b) => b.textContent === "Cancel")!
    .click();
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "providerOAuthCancel", providerID: "openai", attemptID: "att_1" }
  });
  document.querySelector<HTMLButtonElement>(".cm-close")?.click();
});

it("catalog: several sign-ins – active marked, switch, key with a name", async () => {
  const overlay = document.querySelector<HTMLElement>(".cm-overlay")!;
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "showCatalog", what: "providers" } })
  );
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "catalog",
        data: {
          what: "providers",
          hasWorkspace: true,
          providers: [
            {
              id: "anthropic",
              name: "Anthropic",
              credentials: [
                { id: "cred_1", label: "work", method: "key", active: true },
                { id: "cred_2", label: "private", method: "key", active: false }
              ],
              envNames: [],
              hasModels: true,
              methods: [{ kind: "key" }]
            }
          ]
        }
      }
    })
  );
  const dialog = overlay.querySelector(".cm-dialog")!;
  const creds = Array.from(dialog.querySelectorAll<HTMLElement>(".cm-cred"));
  expect(creds[0]!.textContent).toContain("In use");
  expect(creds[0]!.textContent).not.toContain("Use");
  const use = Array.from(creds[1]!.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.textContent === "Use"
  )!;
  posts.length = 0;
  use.click();
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "providerActivate", credentialID: "cred_2" }
  });
  // Add a third key with a name.
  Array.from(dialog.querySelectorAll<HTMLButtonElement>(".cm-provider > .cm-row button"))
    .find((b) => b.textContent === "API key")!
    .click();
  dialog.querySelector<HTMLInputElement>('[data-cm="provider-key"]')!.value = "sk-3";
  const label = dialog.querySelector<HTMLInputElement>('[data-cm="provider-key-label"]')!;
  label.value = " ci ";
  label.closest("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "providerKey", providerID: "anthropic", key: "sk-3", label: "ci" }
  });
  document.querySelector<HTMLButtonElement>(".cm-close")?.click();
});

it("catalog: stats tab shows plan limits only when there are any", async () => {
  const overlay = document.querySelector<HTMLElement>(".cm-overlay")!;
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "showCatalog", what: "stats" } })
  );
  const deliver = (extra: Record<string, unknown>): void => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "catalog", data: { what: "stats", hasWorkspace: true, ...extra } }
      })
    );
  };
  deliver({});
  const dialog = overlay.querySelector(".cm-dialog")!;
  expect(dialog.querySelector(".cm-limits")).toBeNull();
  deliver({
    planLimits: {
      workspace: "Ali",
      usageURL: "https://opencode.ai/workspace/w/usage",
      meters: [
        { period: "rolling", percent: 40, limited: false, resetsAt: Date.now() + 3 * 3_600_000 },
        { period: "weekly", percent: 100, limited: true, resetsAt: Date.now() + 3 * 86_400_000 }
      ],
      budgets: [{ id: "b1", label: "", spent: 12.5, limit: 50, resetsAt: 0 }]
    }
  });
  const box = dialog.querySelector<HTMLElement>(".cm-limits")!;
  expect(box.textContent).toContain("Plan limits · Ali");
  expect(box.textContent).toContain("Short-term");
  expect(box.textContent).toContain("40%");
  expect(box.textContent).toContain("in 3 hours");
  expect(box.textContent).toContain("Limit reached");
  expect(box.textContent).toContain("All models");
  expect(box.textContent).toContain("$12.50 / $50.00");
  const rows = box.querySelectorAll(".cm-meter-row");
  expect(rows[1]!.classList.contains("limited")).toBe(true);
  expect(box.querySelector<HTMLAnchorElement>("a")!.href).toBe(
    "https://opencode.ai/workspace/w/usage"
  );
  document.querySelector<HTMLButtonElement>(".cm-close")?.click();
});

it("catalog: permissions tab lists rules per action and removes one", async () => {
  const overlay = document.querySelector<HTMLElement>(".cm-overlay")!;
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "showCatalog", what: "permissions" } })
  );
  expect(posts).toContainEqual({ type: "openCatalog", what: "permissions" });
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "catalog",
        data: {
          what: "permissions",
          hasWorkspace: true,
          savedPermissions: [
            { id: "psv_3", action: "edit", resource: "*", updatedAt: 1 },
            { id: "psv_1", action: "shell", resource: "cat *", updatedAt: 5 },
            { id: "psv_2", action: "shell", resource: "curl *", updatedAt: 20 }
          ]
        }
      }
    })
  );
  const groups = Array.from(overlay.querySelectorAll(".cm-body .cm-group")).map(
    (g) => g.textContent
  );
  expect(groups).toEqual(["edit", "shell"]);
  const names = Array.from(overlay.querySelectorAll(".cm-resource")).map((n) => n.textContent);
  expect(names).toEqual(["*", "cat *", "curl *"]);
  posts.length = 0;
  overlay
    .querySelectorAll<HTMLButtonElement>('.cm-row button[aria-label="Remove – ask again"]')[2]!
    .click();
  expect(posts).toEqual([
    { type: "catalogAction", action: { kind: "deletePermission", id: "psv_2" } }
  ]);
  // Empty list → hint.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "catalog",
        data: { what: "permissions", hasWorkspace: true, savedPermissions: [] }
      }
    })
  );
  expect(overlay.querySelector(".cm-empty")?.textContent).toBe(
    "No saved permissions in this project."
  );
});

it("catalog: statistics tab shows KPIs, activity, tools, models and switches range", async () => {
  const overlay = document.querySelector<HTMLElement>(".cm-overlay")!;
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "showCatalog", what: "stats" } })
  );
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "catalog",
        data: {
          what: "stats",
          hasWorkspace: true,
          stats: {
            range: "30d",
            from: 1,
            to: 2,
            sessions: 28,
            subagents: 17,
            prompts: 94,
            steps: 3188,
            activeDays: 5,
            streak: 3,
            cost: 63.26,
            tokens: { input: 190080816, output: 761956, reasoning: 1836714, cacheRead: 0 },
            activity: [
              { date: "2026-11-26", steps: 463 },
              { date: "2026-11-29", steps: 1471 }
            ],
            tools: {
              calls: 4817,
              failed: 71,
              usage: [
                { name: "read", calls: 1559, failed: 1 },
                { name: "edit", calls: 1546, failed: 33 }
              ]
            },
            models: [{ model: "twos/qwen3.8-27b", steps: 3188, cost: 63.26, tokens: 192679486 }]
          }
        }
      }
    })
  );
  const labels = Array.from(overlay.querySelectorAll(".cm-kpi-label")).map((n) => n.textContent);
  expect(labels).toEqual([
    "Chats",
    "Prompts",
    "Model steps",
    "Subagents",
    "Cost",
    "Tokens",
    "Active days",
    "Streak"
  ]);
  const values = Array.from(overlay.querySelectorAll(".cm-kpi-value")).map((n) => n.textContent);
  expect(values[0]).toBe("28");
  expect(values[4]).toBe("$63.26");
  expect(values[7]).toBe("3 days");
  // Days in between are filled: 26, 27, 28, 29.
  const bars = Array.from(overlay.querySelectorAll<HTMLElement>(".cm-bar"));
  expect(bars.map((b) => b.title)).toEqual([
    "2026-11-26: 463",
    "2026-11-27: 0",
    "2026-11-28: 0",
    "2026-11-29: 1,471"
  ]);
  expect(Array.from(overlay.querySelectorAll(".cm-meter-name")).map((n) => n.textContent)).toEqual([
    "read",
    "edit"
  ]);
  expect(overlay.querySelector(".cm-body")!.textContent).toContain("twos/qwen3.8-27b");
  const active = overlay.querySelector<HTMLButtonElement>(".cm-seg-btn.active")!;
  expect(active.textContent).toBe("30 days");
  posts.length = 0;
  Array.from(overlay.querySelectorAll<HTMLButtonElement>(".cm-seg-btn"))
    .find((b) => b.textContent === "7 days")!
    .click();
  expect(posts).toEqual([{ type: "catalogAction", action: { kind: "statsRange", range: "7d" } }]);
  posts.length = 0;
  active.click();
  expect(posts).toEqual([]);
});

it("question tool: always-open card with questions and the picked answers", async () => {
  const app = document.querySelector(".chat-app")!;
  const state = (status: "running" | "success" | "failed", answers?: string[][]) => ({
    type: "chatState",
    sessionID: "ses_q",
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask",
    messages: [
      {
        id: "aq",
        sessionID: "ses_q",
        role: "assistant",
        timestamp: 1,
        parts: [
          {
            id: "tq",
            kind: "tool",
            toolName: "question",
            toolStatus: status,
            toolSummary: "User has answered your questions: …",
            questions: [
              {
                question: "فیکس رو کجا اعمال کنم؟",
                header: "Where to fix",
                options: [
                  { label: "Carmazoon side", description: "z-index 10000" },
                  { label: "ARI site side" }
                ],
                ...(answers ? { answers: answers[0] } : {})
              },
              {
                question: "Which tests?",
                options: [{ label: "Unit" }],
                multiple: true,
                ...(answers ? { answers: answers[1] } : {})
              }
            ]
          }
        ]
      }
    ]
  });

  window.dispatchEvent(new MessageEvent("message", { data: state("running") }));
  await new Promise((r) => setTimeout(r, 10));
  let card = app.querySelector<HTMLElement>(".qa-card")!;
  // Not a collapsible tool row, no raw JSON.
  expect(card.tagName).toBe("DIV");
  expect(app.querySelector('[data-id="aq"] details.tool')).toBeNull();
  expect(card.classList.contains("waiting")).toBe(true);
  expect(card.querySelector(".qa-title")?.textContent).toBe("Questions");
  expect(card.querySelector(".qa-status")?.textContent).toBe("Waiting for your answer");
  expect(card.querySelectorAll(".qa-item").length).toBe(2);
  expect(card.querySelector(".qa-header")?.textContent).toBe("Where to fix");
  const q = card.querySelector<HTMLElement>(".qa-question")!;
  expect(q.textContent).toBe("فیکس رو کجا اعمال کنم؟");
  expect(q.dir).toBe("auto");
  expect(card.querySelectorAll(".qa-option.selected").length).toBe(0);
  expect(card.textContent).not.toContain("User has answered");

  window.dispatchEvent(
    new MessageEvent("message", {
      data: state("success", [["Carmazoon side"], ["Unit", "Only smoke tests"]])
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  card = app.querySelector<HTMLElement>(".qa-card")!;
  expect(card.classList.contains("answered")).toBe(true);
  expect(card.querySelector(".qa-status")?.textContent).toBe("Answered");
  const selected = Array.from(card.querySelectorAll(".qa-option.selected .qa-option-label")).map(
    (e) => e.textContent
  );
  expect(selected).toEqual(["Carmazoon side", "Unit"]);
  expect(card.querySelector(".qa-option.selected .qa-option-desc")?.textContent).toBe(
    "z-index 10000"
  );
  // Multi-select options use a square mark.
  expect(card.querySelectorAll(".qa-item")[1]!.querySelector(".qa-mark.box")).not.toBeNull();
  // A typed answer (no matching option) is shown as "Your answer".
  const own = card.querySelector(".qa-own")!;
  expect(own.querySelector(".qa-own-label")?.textContent).toBe("Your answer:");
  expect(own.querySelector(".qa-own-text")?.textContent).toBe("Only smoke tests");

  window.dispatchEvent(new MessageEvent("message", { data: state("failed") }));
  await new Promise((r) => setTimeout(r, 10));
  card = app.querySelector<HTMLElement>(".qa-card")!;
  expect(card.classList.contains("dismissed")).toBe(true);
  expect(card.querySelector(".qa-status")?.textContent).toBe("Not answered");
});

it("subagent card, result card, task list and system text", async () => {
  const CHILD = "ses_child1";
  const app = document.querySelector(".chat-app")!;
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_p",
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask",
        messages: [
          {
            id: "a1",
            sessionID: "ses_p",
            role: "assistant",
            timestamp: 1,
            parts: [
              {
                id: "t1",
                kind: "tool",
                toolName: "subagent",
                toolStatus: "success",
                subagent: { agent: "explore", description: "Check logs", sessionID: CHILD }
              },
              {
                id: "t2",
                kind: "tool",
                toolName: "todowrite",
                toolStatus: "success",
                todos: [
                  { content: "Tests", status: "completed" },
                  { content: "Lint", status: "in_progress" }
                ]
              }
            ]
          },
          { id: "y0", sessionID: "ses_p", role: "system", timestamp: 2, text: "Hinweis-Text" }
        ]
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const card = app.querySelector<HTMLElement>(".subagent-card")!;
  expect(card.classList.contains("running")).toBe(true);
  expect(card.querySelector(".subagent-agent")?.textContent).toBe("explore");
  expect(card.querySelector(".subagent-desc")?.textContent).toBe("Check logs");
  const btn = (root: Element, text: string): HTMLButtonElement =>
    Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === text
    )!;
  posts.length = 0;
  btn(card, "Stop").click();
  btn(card, "Open").click();
  expect(posts).toEqual([
    { type: "stopSubagent", sessionID: CHILD },
    { type: "openSubagent", sessionID: CHILD }
  ]);
  // Task list
  const todo = app.querySelector(".todo-card")!;
  expect(todo.querySelector(".todo-count")?.textContent).toBe("1/2");
  expect(todo.querySelectorAll(".todo-item.completed").length).toBe(1);
  // System message shows its text (previously just "…").
  expect(app.querySelector('[data-id="y0"] .md')?.textContent).toContain("Hinweis-Text");

  // Result arrives → card "done", no stop; result card appears.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "messageAdded",
        sessionID: "ses_p",
        message: {
          id: "y1",
          sessionID: "ses_p",
          role: "system",
          timestamp: 3,
          text: "## Ergebnis\nalles gut",
          subagentResult: { childID: CHILD, agent: "Explore", state: "completed" }
        }
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const updated = app.querySelector<HTMLElement>(".subagent-card")!;
  expect(updated.classList.contains("done")).toBe(true);
  expect(Array.from(updated.querySelectorAll("button")).map((b) => b.textContent)).toEqual([
    "Open"
  ]);
  const result = app.querySelector(".subagent-result")!;
  expect(result.querySelector(".subagent-body h2")?.textContent).toBe("Ergebnis");
});

it("manage modal: agents tab – use, mention, create", async () => {
  const app = document.querySelector(".chat-app")!;
  const overlay = document.querySelector(".cm-overlay") as HTMLElement;
  const click = (node: Element | null | undefined): void => {
    node!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  };
  const byText = (root: Element, text: string): HTMLButtonElement | undefined =>
    Array.from(root.querySelectorAll<HTMLButtonElement>("button.cm-btn")).find(
      (b) => b.textContent === text
    );
  posts.length = 0;
  click(app.querySelector(".settings-wrap > button"));
  click(Array.from(app.querySelectorAll(".settings-item"))[1]);
  expect(posts).toContainEqual({ type: "openCatalog", what: "agents" });
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "catalog",
        data: {
          what: "agents",
          hasWorkspace: true,
          currentAgent: "build",
          agents: [
            { id: "build", name: "Build", mode: "primary", description: "Default" },
            { id: "reviewer", name: "reviewer", mode: "primary", scope: "project" },
            { id: "explore", name: "Explore", mode: "subagent", description: "Codebase" }
          ],
          agentLibrary: [
            { id: "reviewer", description: "installed → hidden", mode: "subagent", readOnly: true },
            { id: "debugger", description: "Finds root causes", mode: "subagent" },
            { id: "security-auditor", description: "Audits", mode: "subagent", readOnly: true }
          ]
        }
      }
    })
  );
  await new Promise((r) => setTimeout(r, 0));
  // Recommended: library agents that are not installed, read-only badge.
  const recommended = overlay.querySelector(".cm-recommended")!;
  expect(Array.from(recommended.querySelectorAll(".cm-name")).map((n) => n.textContent)).toEqual([
    "debugger",
    "security-auditor"
  ]);
  expect(recommended.querySelectorAll(".cm-row")[1]!.textContent).toContain("Read-only");
  posts.length = 0;
  click(byText(recommended.querySelectorAll(".cm-row")[0]!, "Install"));
  // The install target chosen in the MCP tab ("Global") is remembered.
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "installAgent", id: "debugger", scope: "global" }
  });
  const rows = Array.from(overlay.querySelectorAll(".cm-list:not(.cm-recommended) > .cm-row"));
  expect(rows.map((r) => r.querySelector(".cm-name")?.textContent)).toEqual([
    "build",
    "reviewer",
    "explore"
  ]);
  // Active agent: badge, no "Use"; own file: open button.
  expect(rows[0]!.querySelector(".cm-badge-active")).not.toBeNull();
  expect(byText(rows[0]!, "Use")).toBeUndefined();
  expect(rows[1]!.querySelector('button[aria-label="Open agent file"]')).not.toBeNull();
  // Mention a subagent → @ chip, modal closed.
  posts.length = 0;
  click(byText(rows[2]!, "@ Mention"));
  expect(posts).toContainEqual({ type: "attachAgent", name: "explore" });
  expect(overlay.hidden).toBe(true);
  // Use a primary agent.
  click(app.querySelector(".settings-wrap > button"));
  click(Array.from(app.querySelectorAll(".settings-item"))[1]);
  posts.length = 0;
  click(byText(overlay.querySelectorAll(".cm-row")[1]!, "Use"));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "useAgent", id: "reviewer" }
  });
  // Create (file).
  click(app.querySelector(".settings-wrap > button"));
  click(Array.from(app.querySelectorAll(".settings-item"))[1]);
  click(byText(overlay, "New agent"));
  overlay.querySelector<HTMLInputElement>('[data-cm="agent-name"]')!.value = "tester";
  overlay.querySelector<HTMLInputElement>('[data-cm="agent-desc"]')!.value = "Schreibt Tests";
  overlay.querySelector<HTMLTextAreaElement>('[data-cm="agent-prompt"]')!.value = "Du testest.";
  posts.length = 0;
  click(byText(overlay, "Create file"));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: {
      kind: "createAgent",
      name: "tester",
      description: "Schreibt Tests",
      mode: "subagent",
      prompt: "Du testest.",
      scope: "project",
      how: "template"
    }
  });
  overlay
    .querySelector(".cm-dialog")!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
});

it("start screen shows the colored logo (data-logo), otherwise the chat icon", async () => {
  vi.resetModules();
  document.documentElement.setAttribute("data-locale", "en");
  document.documentElement.setAttribute("data-logo", "https://file.test/media/icon.png");
  document.getElementById("root")?.replaceChildren();
  await import("../../src/webview/webview");
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "",
        messages: [],
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask"
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const logo = document.querySelector<HTMLImageElement>(".empty-state .empty-logo");
  expect(logo?.getAttribute("src")).toBe("https://file.test/media/icon.png");
  expect(document.querySelector(".empty-state .empty-icon")).toBeNull();
  document.documentElement.removeAttribute("data-logo");
});

it("chat list: delete with inline confirmation", async () => {
  const app = document.querySelector(".chat-app")!;
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "sessionList",
        sessions: [{ id: "ses_x", title: "Old chat", updatedAt: 1 }],
        activeID: null,
        scope: "project",
        projectAvailable: true
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const row = app.querySelector<HTMLElement>(".session-row")!;
  posts.length = 0;
  row.querySelector<HTMLButtonElement>('button[aria-label="Delete chat"]')!.click();
  // Confirmation first, nothing sent yet; the row does not open the chat.
  expect(posts).toEqual([]);
  expect(row.querySelector(".session-confirm-text")?.textContent).toBe(
    "Delete “Old chat” permanently?"
  );
  row.click();
  expect(posts).toEqual([]);
  const yes = Array.from(row.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.textContent === "Delete"
  )!;
  yes.click();
  expect(posts).toEqual([{ type: "deleteSession", sessionID: "ses_x" }]);
});

it("chat list: project/all/archived toggle and folder marker", async () => {
  const app = document.querySelector(".chat-app")!;
  const bar = app.querySelector<HTMLElement>(".session-scope")!;
  const list = (scope: "project" | "all" | "archived", projectAvailable: boolean): void => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "sessionList",
          sessions: [{ id: "ses_1", title: "Eins", updatedAt: 1, location: "/home/u/dev/alpha" }],
          activeID: null,
          scope,
          projectAvailable
        }
      })
    );
  };
  list("project", true);
  await new Promise((r) => setTimeout(r, 10));
  expect(bar.hidden).toBe(false);
  const [projBtn, allBtn, archBtn] = Array.from(
    bar.querySelectorAll<HTMLButtonElement>("button")
  ) as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement];
  expect(archBtn.textContent).toBe("Archived");
  expect(projBtn.textContent).toBe("This project");
  expect(projBtn.getAttribute("aria-pressed")).toBe("true");
  expect(app.querySelector(".session-folder")).toBeNull();

  posts.length = 0;
  allBtn.click();
  expect(posts).toEqual([{ type: "setSessionScope", scope: "all" }]);
  expect(allBtn.getAttribute("aria-pressed")).toBe("true");
  list("all", true);
  await new Promise((r) => setTimeout(r, 10));
  const tag = app.querySelector<HTMLElement>(".session-folder");
  expect(tag?.textContent).toBe("alpha");
  expect(tag?.title).toBe("/home/u/dev/alpha");

  // Export from the row.
  posts.length = 0;
  app.querySelector<HTMLButtonElement>('.session-row button[aria-label="Export chat…"]')!.click();
  expect(posts).toEqual([{ type: "exportSession", sessionID: "ses_1" }]);

  // Rows offer "Archive" outside the archived scope.
  posts.length = 0;
  app.querySelector<HTMLButtonElement>('.session-row button[aria-label="Archive chat"]')!.click();
  expect(posts).toEqual([{ type: "archiveSession", sessionID: "ses_1", archived: true }]);

  // Archived scope: rows offer "Restore", folder marker stays.
  list("archived", true);
  await new Promise((r) => setTimeout(r, 10));
  expect(archBtn.getAttribute("aria-pressed")).toBe("true");
  expect(app.querySelector(".session-folder")?.textContent).toBe("alpha");
  posts.length = 0;
  app
    .querySelector<HTMLButtonElement>(
      '.session-row button[aria-label="Restore chat from archive"]'
    )!
    .click();
  expect(posts).toEqual([{ type: "archiveSession", sessionID: "ses_1", archived: false }]);

  // Without a workspace folder: no "This project" button, the rest stays.
  list("all", false);
  await new Promise((r) => setTimeout(r, 10));
  expect(bar.hidden).toBe(false);
  expect(projBtn.hidden).toBe(true);
  expect(allBtn.hidden).toBe(false);
  expect(archBtn.hidden).toBe(false);
});

it("fork: from a user message (with prefill) and after an answer", async () => {
  const app = document.querySelector(".chat-app")!;
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_f",
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask",
        messages: [
          { id: "msg_u1", sessionID: "ses_f", role: "user", timestamp: 1, text: "Erste" },
          { id: "msg_a1", sessionID: "ses_f", role: "assistant", timestamp: 2, parts: [] },
          { id: "msg_u2", sessionID: "ses_f", role: "user", timestamp: 3, text: "Zweite" },
          { id: "msg_a2", sessionID: "ses_f", role: "assistant", timestamp: 4, parts: [] }
        ]
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const forkBtn = (id: string): HTMLButtonElement | null =>
    app.querySelector<HTMLButtonElement>(`[data-id="${id}"] button[aria-label^="Fork "]`);
  posts.length = 0;
  forkBtn("msg_u2")!.click();
  expect(posts).toEqual([{ type: "forkSession", beforeMessageID: "msg_u2", prefill: "Zweite" }]);
  // After the first answer: everything before the next user message.
  posts.length = 0;
  forkBtn("msg_a1")!.click();
  expect(posts).toEqual([{ type: "forkSession", beforeMessageID: "msg_u2" }]);
  // After the last answer: the whole chat.
  posts.length = 0;
  forkBtn("msg_a2")!.click();
  expect(posts).toEqual([{ type: "forkSession" }]);
});

it("compaction: divider with collapsible summary, failure reason, running state", async () => {
  const app = document.querySelector(".chat-app")!;
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_c",
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask",
        messages: [
          {
            id: "msg_c1",
            sessionID: "ses_c",
            role: "system",
            timestamp: 1,
            text: "## Objective",
            compaction: { status: "completed", reason: "manual", summary: "## Objective" }
          },
          {
            id: "msg_c2",
            sessionID: "ses_c",
            role: "system",
            timestamp: 2,
            text: "",
            compaction: {
              status: "failed",
              reason: "auto",
              summary: "",
              error: "Nothing to compact yet"
            }
          },
          {
            id: "msg_c3",
            sessionID: "ses_c",
            role: "system",
            timestamp: 3,
            text: "",
            compaction: { status: "running", reason: "manual", summary: "" }
          }
        ]
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const card = (id: string): HTMLDetailsElement =>
    app.querySelector<HTMLDetailsElement>(`[data-id="${id}"] .compaction-card`)!;
  expect(card("msg_c1").querySelector(".compaction-label")?.textContent).toContain(
    "Context compacted"
  );
  expect(card("msg_c1").open).toBe(false);
  expect(card("msg_c1").querySelector(".compaction-md h2")?.textContent).toBe("Objective");
  expect(card("msg_c2").classList.contains("failed")).toBe(true);
  expect(card("msg_c2").textContent).toContain("Nothing to compact yet");
  expect(card("msg_c2").textContent).toContain("automatic");
  expect(card("msg_c3").querySelector(".compaction-label")?.textContent).toBe(
    "Compacting context…"
  );
  expect(card("msg_c3").querySelector(".caret")).not.toBeNull();
});

it("rewind: button on user messages, bar, dimmed messages", async () => {
  const app = document.querySelector(".chat-app")!;
  const base = {
    type: "chatState",
    sessionID: "ses_r",
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask",
    messages: [
      { id: "msg_u1", sessionID: "ses_r", role: "user", timestamp: 1, text: "Erste" },
      { id: "msg_a1", sessionID: "ses_r", role: "assistant", timestamp: 2, parts: [] },
      { id: "msg_u2", sessionID: "ses_r", role: "user", timestamp: 3, text: "Zweite" },
      { id: "msg_a2", sessionID: "ses_r", role: "assistant", timestamp: 4, parts: [] }
    ]
  };
  window.dispatchEvent(new MessageEvent("message", { data: base }));
  await new Promise((r) => setTimeout(r, 10));
  const bar = app.querySelector<HTMLElement>(".revert-bar")!;
  expect(bar.hidden).toBe(true);
  const rewindBtn = (id: string): HTMLButtonElement | null =>
    app.querySelector<HTMLButtonElement>(
      `[data-id="${id}"] button[aria-label="Rewind to here (restore files to this point)"]`
    );
  expect(rewindBtn("msg_u1")).not.toBeNull();
  expect(rewindBtn("msg_a1")).toBeNull();
  posts.length = 0;
  rewindBtn("msg_u2")!.click();
  expect(posts).toEqual([{ type: "rewind", messageID: "msg_u2" }]);

  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "revertChanged",
        sessionID: "ses_r",
        revert: {
          messageID: "msg_u2",
          files: [{ file: "a.ts", status: "modified", additions: 1, deletions: 3 }]
        }
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(bar.hidden).toBe(false);
  expect(bar.querySelector(".revert-text")?.textContent).toContain("1 file(s) restored");
  // Dimmed from the point on, not before; no rewind button in the dimmed area.
  expect(app.querySelector('[data-id="msg_u1"]')!.classList.contains("reverted")).toBe(false);
  expect(app.querySelector('[data-id="msg_u2"]')!.classList.contains("reverted")).toBe(true);
  expect(app.querySelector('[data-id="msg_a2"]')!.classList.contains("reverted")).toBe(true);
  expect(rewindBtn("msg_u2")).toBeNull();
  posts.length = 0;
  bar.querySelector<HTMLButtonElement>(".revert-file")!.click();
  const btn = (text: string): HTMLButtonElement =>
    Array.from(bar.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === text
    )!;
  btn("Undo rewind").click();
  btn("Confirm").click();
  expect(posts).toEqual([
    { type: "openRevertFile", file: "a.ts" },
    { type: "rewindUndo" },
    { type: "rewindConfirm" }
  ]);
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "revertChanged", sessionID: "ses_r", revert: null }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(bar.hidden).toBe(true);
  expect(app.querySelector('[data-id="msg_u2"]')!.classList.contains("reverted")).toBe(false);
});

it("invalid messages from the extension are ignored (no crash)", async () => {
  window.dispatchEvent(new MessageEvent("message", { data: { type: "ready" } }));
  window.dispatchEvent(new MessageEvent("message", { data: "quatsch" }));
  window.dispatchEvent(new MessageEvent("message", { data: null }));
  await new Promise((r) => setTimeout(r, 10));
  // The app keeps running and stays functional: a valid connection event
  // still updates the status.
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "connection", status: "connected" } })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(document.body.textContent).not.toContain("Verbinde mit dem OpenCode-Server…");
});

it("usage: context row and session usage row from chatState", async () => {
  vi.resetModules();
  (
    Element.prototype as unknown as { scrollIntoView: (o?: ScrollIntoViewOptions) => void }
  ).scrollIntoView = () => undefined;
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  posts.length = 0;
  await import("../../src/webview/webview");

  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "connection", status: "connected" } })
  );
  await new Promise((r) => setTimeout(r, 10));

  const app = document.querySelector(".chat-app");
  const usageRow = app!.querySelector(".usage-row") as HTMLElement;
  // The ring gauge lives in the composer action row (next to the pills).
  const contextTip = app!.querySelector(".composer-actions .tooltip") as HTMLElement;
  expect(usageRow).not.toBeNull();
  expect(contextTip).not.toBeNull();
  expect(contextTip.parentElement!.classList.contains("composer-actions")).toBe(true);
  // Without a session both displays are hidden.
  expect(usageRow.hidden).toBe(true);
  expect(contextTip.hidden).toBe(true);

  // No `usage` field in chatState: the webview computes the usage state itself
  // from messages + model catalog (src/usage.ts) so it updates live with each step.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_1",
        messages: [
          { id: "m1", sessionID: "ses_1", role: "user", timestamp: 5, text: "Hello", parts: [] },
          {
            id: "m2",
            sessionID: "ses_1",
            role: "assistant",
            timestamp: 10,
            parts: [],
            tokens: { input: 150000, output: 100000, reasoning: 0 },
            cost: 1.2345
          }
        ],
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: { id: "test-model", providerID: "prov" },
        models: [
          { ref: { id: "test-model", providerID: "prov" }, label: "Test Model", context: 200000 }
        ],
        permissionMode: "ask"
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  expect(usageRow.hidden).toBe(false);
  expect(contextTip.hidden).toBe(false);
  // Session row: token total (compact) + cost in USD.
  expect(usageRow.textContent).toContain("250k");
  expect(usageRow.textContent).toContain("$1.2345");
  // Usage tooltip (hover): title + one row per value.
  const usageTip = usageRow.querySelector(".tooltip-pop .tooltip-content") as HTMLElement;
  expect(usageTip).not.toBeNull();
  expect(usageTip.textContent).toContain("Session usage");
  expect(usageTip.textContent).toContain("Tokens: 250k");
  expect(usageTip.textContent).toContain("Cost: $1.2345");
  expect(usageTip.textContent).toContain("150k of 200k tokens (75%)");

  // Live server totals (`session.usage.updated`, incl. title generation)
  // raise the session row; totals of another session are ignored.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "sessionTotals", sessionID: "ses_x", totals: { cost: 9, tokens: 900000 } }
    })
  );
  expect(usageRow.textContent).toContain("250k");
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "sessionTotals", sessionID: "ses_1", totals: { cost: 2.5, tokens: 300000 } }
    })
  );
  expect(usageRow.textContent).toContain("300k");
  expect(usageRow.textContent).toContain("$2.5");
  // Back to the message sums for the rest of this test.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "sessionTotals", sessionID: "ses_1", totals: { cost: 0, tokens: 0 } }
    })
  );

  // Ring gauge: at 75 % → warn color, arc 75 % full.
  const ring = contextTip.querySelector(".context-ring") as HTMLButtonElement;
  const progress = contextTip.querySelector(".gauge-progress") as SVGCircleElement;
  expect(ring.classList.contains("warn")).toBe(true);
  expect(ring.getAttribute("role")).toBe("meter");
  // (jsdom normalizes numeric CSS values – tolerance 1e-3.)
  expect(parseFloat(progress.style.strokeDashoffset)).toBeCloseTo(GAUGE_CIRCUMFERENCE * 0.25, 3);
  // Context tooltip (hover): one row per value + compact button.
  const ctxTip = contextTip.querySelector(".tooltip-pop .tooltip-content") as HTMLElement;
  expect(ctxTip).not.toBeNull();
  expect(ctxTip.textContent).toContain("Context window");
  expect(ctxTip.textContent).toContain("Used: 150k tokens");
  expect(ctxTip.textContent).toContain("Total: 200k tokens");
  expect(ctxTip.textContent).toContain("Load: 75%");
  expect(ctxTip.textContent).toContain("Remaining: 50k tokens");
  // Hover intent: the popup opens only after a ~250 ms pointer pause (no
  // flashing when sweeping over) and closes immediately on leave.
  contextTip.dispatchEvent(new MouseEvent("mouseenter"));
  await new Promise((r) => setTimeout(r, 100));
  expect(contextTip.classList.contains("tip-open")).toBe(false);
  await new Promise((r) => setTimeout(r, 300));
  expect(contextTip.classList.contains("tip-open")).toBe(true);
  contextTip.dispatchEvent(new MouseEvent("mouseleave"));
  expect(contextTip.classList.contains("tip-open")).toBe(false);

  // The compact button lives only in the tooltip and posts compactSession.
  const compactBtn = ctxTip.querySelector(".compact-btn") as HTMLButtonElement;
  expect(compactBtn).not.toBeNull();
  expect(contextTip.querySelector(".tooltip-pop")!.contains(compactBtn)).toBe(true);
  posts.length = 0;
  compactBtn.click();
  expect(posts.some((p) => (p as { type?: string })?.type === "compactSession")).toBe(true);

  // Regression (reported: "only shows on the next prompt"): after each step
  // the webview gets a messageUpdated with new tokens/cost – ring and usage
  // row must update WITHOUT a new chatState.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "messageUpdated",
        sessionID: "ses_1",
        message: {
          id: "m2",
          sessionID: "ses_1",
          role: "assistant",
          timestamp: 11,
          parts: [],
          tokens: { input: 180000, output: 100000, reasoning: 0 },
          cost: 1.5678
        }
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  // Session row and tooltip show the new totals (180k + 100k).
  expect(usageRow.textContent).toContain("280k");
  expect(usageRow.textContent).toContain("$1.5678");
  expect(usageTip.textContent).toContain("Cost: $1.5678");
  // Ring: 180k/200k = 90 % → err color, arc 90 % full.
  expect(ring.classList.contains("err")).toBe(true);
  expect(parseFloat(progress.style.strokeDashoffset)).toBeCloseTo(GAUGE_CIRCUMFERENCE * 0.1, 3);
  // Context tooltip shows the new consumption.
  expect(ctxTip.textContent).toContain("Used: 180k tokens");
});

it("question card: tab per question, answered tabs marked, send only when all answered", async () => {
  vi.resetModules();
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  posts.length = 0;
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app")!;
  expect(app).not.toBeNull();

  // Set the active session so questionRequested (session gate) passes.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_q",
        messages: [],
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask"
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "questionRequested",
        sessionID: "ses_q",
        question: {
          id: "q_1",
          sessionID: "ses_q",
          questions: [
            {
              header: "Farbe",
              question: "Which color?",
              options: [
                { label: "Rot", description: "warm", value: "r" },
                { label: "Blau", description: "", value: "b" }
              ],
              multiple: false,
              custom: false
            },
            {
              header: "Groesse",
              question: "Which sizes?",
              options: [
                { label: "M", description: "" },
                { label: "L", description: "" }
              ],
              multiple: true,
              custom: true
            }
          ]
        }
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  const card = app.querySelector(".card.question") as HTMLElement;
  expect(card).toBeTruthy();

  // Two tabs (label = header), tab 1 active, answer numbers visible.
  const tabs = Array.from(card.querySelectorAll<HTMLButtonElement>(".qtab"));
  expect(tabs.length).toBe(2);
  expect(tabs[0]!.querySelector(".qtab-label")?.textContent).toBe("Farbe");
  expect(tabs[1]!.querySelector(".qtab-label")?.textContent).toBe("Groesse");
  expect(tabs[0]!.classList.contains("qtab-active")).toBe(true);
  expect(tabs[1]!.classList.contains("qtab-active")).toBe(false);
  expect(tabs[0]!.querySelector(".qtab-ind")?.textContent).toBe("1");

  const panels = Array.from(card.querySelectorAll<HTMLElement>(".qpanel"));
  expect(panels.length).toBe(2);
  expect(panels[0]!.hidden).toBe(false);
  expect(panels[1]!.hidden).toBe(true);

  const submit = card.querySelector<HTMLButtonElement>(".question-submit")!;
  expect(submit).toBeTruthy();
  // No answer yet → send button disabled, progress 0 of 2.
  expect(submit.disabled).toBe(true);
  expect(card.querySelector(".question-progress-text")?.textContent).toBe("Answered 0 of 2");

  // Answer question 1 (single select): wire value "r" is collected.
  const rot = Array.from(panels[0]!.querySelectorAll<HTMLElement>(".option-row")).find(
    (r) => r.querySelector(".qopt-label")?.textContent === "Rot"
  )!;
  rot.click();
  expect(rot.classList.contains("selected")).toBe(true);
  // Tab 1 is now "answered": checkmark instead of number, progress 1 of 2.
  expect(tabs[0]!.classList.contains("qtab-done")).toBe(true);
  expect(tabs[0]!.querySelector(".qtab-ind svg")).not.toBeNull();
  expect(submit.disabled).toBe(true);
  expect(card.querySelector(".question-progress-text")?.textContent).toBe("Answered 1 of 2");

  // Switch to tab 2: only panel 2 visible.
  tabs[1]!.click();
  expect(panels[0]!.hidden).toBe(true);
  expect(panels[1]!.hidden).toBe(false);
  expect(tabs[1]!.classList.contains("qtab-active")).toBe(true);

  // Question 2 (multi select): pick M, unpick it (tab open again),
  // then pick M and L.
  const rows2 = Array.from(panels[1]!.querySelectorAll<HTMLElement>(".option-row"));
  const rowM = rows2.find((r) => r.querySelector(".qopt-label")?.textContent === "M")!;
  const rowL = rows2.find((r) => r.querySelector(".qopt-label")?.textContent === "L")!;
  rowM.click();
  expect(tabs[1]!.classList.contains("qtab-done")).toBe(true);
  rowM.click();
  expect(tabs[1]!.classList.contains("qtab-done")).toBe(false);
  expect(submit.disabled).toBe(true);
  rowM.click();
  rowL.click();
  expect(rowM.classList.contains("selected")).toBe(true);
  expect(rowL.classList.contains("selected")).toBe(true);
  expect(tabs[1]!.classList.contains("qtab-done")).toBe(true);
  // All answered → send button enabled.
  expect(submit.disabled).toBe(false);
  expect(card.querySelector(".question-progress-text")?.textContent).toBe("Answered 2 of 2");

  // Send: answers in question order, wire values + option labels.
  const before = posts.length;
  submit.click();
  const post = posts
    .slice(before)
    .map((p) => p as { type?: string; requestID?: string; answers?: string[][] })
    .find((p) => p.type === "answerQuestion");
  expect(post?.requestID).toBe("q_1");
  expect(post?.answers).toEqual([["r"], ["M", "L"]]);
  // The card shows "answer sent" until the request is resolved.
  expect(card.querySelector(".card-done")?.textContent).toBe("Response sent");

  // questionResolved removes the card.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "questionResolved", sessionID: "ses_q", requestID: "q_1" }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(app.querySelector(".card.question")).toBeNull();
});

it("question card: single question → no tab bar, custom answer counts", async () => {
  vi.resetModules();
  document.documentElement.setAttribute("data-locale", "de");
  document.getElementById("root")?.replaceChildren();
  posts.length = 0;
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app")!;
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_q2",
        messages: [],
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask"
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "questionRequested",
        sessionID: "ses_q2",
        question: {
          id: "q_2",
          sessionID: "ses_q2",
          questions: [
            {
              header: "Name",
              question: "What should the chat be called?",
              options: [{ label: "Default", description: "" }],
              multiple: false,
              custom: true
            }
          ]
        }
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  const card = app.querySelector(".card.question") as HTMLElement;
  expect(card).toBeTruthy();
  // A single question: no tab bar.
  expect(card.querySelector(".qtabs")).toBeNull();
  const submit = card.querySelector<HTMLButtonElement>(".question-submit")!;
  expect(submit.disabled).toBe(true);

  // Type a custom answer → the question counts as answered.
  const ci = card.querySelector<HTMLInputElement>(".custom-answer")!;
  ci.value = "My chat";
  ci.dispatchEvent(new Event("input", { bubbles: true }));
  expect(submit.disabled).toBe(false);

  const before = posts.length;
  submit.click();
  const post = posts
    .slice(before)
    .map((p) => p as { type?: string; answers?: string[][] })
    .find((p) => p.type === "answerQuestion");
  expect(post?.answers).toEqual([["My chat"]]);
});

it("setup banner: missing CLI with actions, click posts setupAction", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  send({ type: "connection", status: "unreachable", detail: "ECONNREFUSED" });
  send({
    type: "setupIssue",
    issue: {
      kind: "cli-missing",
      env: "WSL",
      installCommand: "curl -fsSL https://opencode.ai/v2/install | bash"
    }
  });
  await new Promise((r) => setTimeout(r, 10));

  const banner = document.querySelector(".banner:not([hidden])");
  expect(banner?.textContent).toContain("OpenCode is not installed in this environment (WSL).");
  const buttons = [...(banner?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
  expect(buttons).toEqual([
    "Install OpenCode",
    "Choose program…",
    "Download page",
    "Server address…"
  ]);
  (banner?.querySelector("button") as HTMLButtonElement).click();
  expect(posts).toContainEqual({ type: "setupAction", action: "install" });

  // Connected without models → provider hint instead of connection banner.
  send({ type: "connection", status: "connected" });
  send({ type: "setupIssue", issue: { kind: "no-models" } });
  await new Promise((r) => setTimeout(r, 10));
  const b2 = document.querySelector(".banner:not([hidden])");
  expect(b2?.textContent).toContain("No AI model available");
  (b2?.querySelector("button") as HTMLButtonElement).click();
  expect(posts).toContainEqual({ type: "setupAction", action: "login" });

  // Service port taken by another program → "Use another port" first.
  send({ type: "connection", status: "unreachable", detail: "ECONNREFUSED" });
  send({
    type: "setupIssue",
    issue: { kind: "start-failed", message: "Server process exited", portInUse: 49374 }
  });
  await new Promise((r) => setTimeout(r, 10));
  const b3 = document.querySelector(".banner:not([hidden])");
  expect(b3?.textContent).toContain("port 49374 is already used by another program");
  const b3Buttons = [...(b3?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
  expect(b3Buttons).toEqual(["Use another port", "Show log", "Server address…"]);
  (b3?.querySelector("button") as HTMLButtonElement).click();
  expect(posts).toContainEqual({ type: "setupAction", action: "changePort" });
});

it("changes panel: loads on open, lists files, click opens the diff; subagent aborted", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 10));
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "ses_1",
    messages: [
      {
        id: "a1",
        sessionID: "ses_1",
        role: "assistant",
        timestamp: 1,
        text: "",
        parts: [
          {
            kind: "tool",
            id: "t1",
            tool: "subagent",
            toolStatus: "completed",
            subagent: { agent: "general", description: "count", sessionID: "ses_kind" }
          }
        ]
      }
    ],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  await tick();

  // Subagent without result: "running" at first, "aborted" after server status.
  const card = (): HTMLElement | null => document.querySelector(".subagent-card");
  expect(card()?.classList.contains("running")).toBe(true);
  send({ type: "subagentStatus", statuses: { ses_kind: "cancelled" } });
  await tick();
  expect(card()?.classList.contains("cancelled")).toBe(true);
  expect(card()?.textContent).toContain("stopped");
  // No stop anymore, instead "Continue" (resume child session).
  const ghost = Array.from(card()?.querySelectorAll("button.ghost") ?? []).map(
    (b) => b.textContent
  );
  expect(ghost).toEqual(["Continue"]);

  // Open the panel → loadChanges
  const toggle = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Changes in this chat"]'
  );
  expect(toggle).not.toBeNull();
  toggle!.click();
  expect(posts).toContainEqual({ type: "loadChanges" });
  const panel = document.querySelector<HTMLElement>(".changes-panel")!;
  expect(panel.hidden).toBe(false);
  expect(panel.textContent).toContain("Loading changes…");

  send({
    type: "sessionChanges",
    sessionID: "ses_1",
    files: [
      { file: "src/a.ts", status: "modified", additions: 3, deletions: 1 },
      { file: "neu.md", status: "added", additions: 5, deletions: 0 }
    ]
  });
  await tick();
  expect(panel.textContent).toContain("2 files · +8 −1");
  const rows = Array.from(panel.querySelectorAll<HTMLButtonElement>(".changes-file"));
  expect(rows.map((r) => r.querySelector(".changes-name")?.textContent)).toEqual([
    "a.ts",
    "neu.md"
  ]);
  expect(rows[0]!.querySelector(".changes-dir")?.textContent).toBe("src");
  rows[0]!.click();
  expect(posts).toContainEqual({ type: "openChange", file: "src/a.ts" });

  // Round ends (busy → idle) with the panel open → reload.
  const before = posts.filter((p) => (p as { type?: string }).type === "loadChanges").length;
  send({ type: "busyChanged", sessionID: "ses_1", busy: true });
  send({ type: "busyChanged", sessionID: "ses_1", busy: false });
  await tick();
  expect(posts.filter((p) => (p as { type?: string }).type === "loadChanges").length).toBe(
    before + 1
  );
});

it('tool row of a change: +/− in the header, colored diff, "Open diff"', async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const patch = "--- a.txt\n+++ a.txt\n@@ -1,2 +1,2 @@\n hello\n-world\n+planet\n";
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_1",
        messages: [
          {
            id: "a1",
            sessionID: "ses_1",
            role: "assistant",
            timestamp: 1,
            text: "",
            parts: [
              {
                id: "t1",
                kind: "tool",
                toolName: "edit",
                toolStatus: "success",
                toolSummary: "Edit applied successfully.",
                fileDiffs: [
                  { file: "a.txt", status: "modified", additions: 1, deletions: 1, patch }
                ]
              }
            ]
          }
        ],
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask"
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const tool = document.querySelector<HTMLDetailsElement>("details.tool")!;
  expect(tool.querySelector("summary")?.textContent).toContain("+1−1");
  const pre = tool.querySelector(".tool-diff-pre")!;
  expect(Array.from(pre.children).map((c) => c.className)).toEqual([
    "d-hunk",
    "d-ctx",
    "d-del",
    "d-add"
  ]);
  expect(pre.textContent).not.toContain("+++ a.txt");
  tool.querySelector<HTMLButtonElement>(".tool-diff-open")!.click();
  expect(posts).toContainEqual({ type: "openToolDiff", file: "a.txt", patch });
});

it('long chats: only the last 80 messages in the DOM, "earlier" loads more, busy rebuilds nothing', async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const messages = Array.from({ length: 250 }, (_, i) => ({
    id: `m${i}`,
    sessionID: "ses_long",
    role: i % 2 === 0 ? "user" : "assistant",
    timestamp: i,
    text: `Message ${i}`
  }));
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 20));
  send({
    type: "chatState",
    sessionID: "ses_long",
    messages,
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  await tick();
  const rendered = (): number => document.querySelectorAll(".messages > .msg").length;
  expect(rendered()).toBe(80);
  const earlier = document.querySelector<HTMLButtonElement>(".earlier-btn")!;
  expect(earlier.textContent).toBe("Show earlier messages (170)");

  // Busy change: same DOM nodes (no rebuild), "Regenerate" disappears from
  // the last answer and comes back afterwards.
  const first = document.querySelector(".messages > .msg");
  const last = (): Element | null => document.querySelector('.msg[data-id="m249"]');
  expect(last()?.querySelector('button[aria-label="Regenerate"]')).not.toBeNull();
  send({ type: "busyChanged", sessionID: "ses_long", busy: true });
  await tick();
  expect(document.querySelector(".messages > .msg")).toBe(first);
  expect(last()?.querySelector('button[aria-label="Regenerate"]')).toBeNull();
  send({ type: "busyChanged", sessionID: "ses_long", busy: false });
  await tick();
  expect(document.querySelector(".messages > .msg")).toBe(first);
  expect(last()?.querySelector('button[aria-label="Regenerate"]')).not.toBeNull();

  earlier.click();
  expect(rendered()).toBe(180);
  document.querySelector<HTMLButtonElement>(".earlier-btn")!.click();
  expect(rendered()).toBe(250);
  expect(document.querySelector(".earlier-btn")).toBeNull();
});

it("chat search: Ctrl+F/icon, highlight hits, Enter jumps, old messages are loaded", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  // 200 messages; "zebra" is in no. 4 (outside the 80 window) and twice in no. 190.
  const messages = Array.from({ length: 200 }, (_, i) => ({
    id: `m${i}`,
    sessionID: "ses_s",
    role: i % 2 === 0 ? "user" : "assistant",
    timestamp: i,
    text: i === 4 ? "a Zebra in the zoo" : i === 190 ? "Zebra and another zebra" : `Text ${i}`
  }));
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const wait = (ms = 200): Promise<void> => new Promise((r) => setTimeout(r, ms));
  send({
    type: "chatState",
    sessionID: "ses_s",
    messages,
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  await wait(20);
  const bar = document.querySelector<HTMLElement>(".search-bar")!;
  expect(bar.hidden).toBe(true);
  expect(document.querySelectorAll(".messages > .msg").length).toBe(80);

  // Ctrl+F opens the bar and reports the state (Esc context).
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  expect(bar.hidden).toBe(false);
  expect(posts).toContainEqual({ type: "searchState", open: true });

  const input = bar.querySelector<HTMLInputElement>(".search-input")!;
  input.value = "zebra";
  input.dispatchEvent(new Event("input"));
  await wait();
  // Message 4 was rendered; 3 hits, the newest is current.
  expect(document.querySelector('.msg[data-id="m4"]')).not.toBeNull();
  const hits = document.querySelectorAll("mark.search-hit");
  expect(hits.length).toBe(3);
  expect(bar.querySelector(".search-count")?.textContent).toBe("3 of 3");
  expect(hits[2]!.classList.contains("current")).toBe(true);

  // Enter = older hit, Shift+Enter = newer (wrapping).
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(bar.querySelector(".search-count")?.textContent).toBe("2 of 3");
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true })
  );
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true })
  );
  expect(bar.querySelector(".search-count")?.textContent).toBe("1 of 3");

  input.value = "notpresent";
  input.dispatchEvent(new Event("input"));
  await wait();
  expect(bar.querySelector(".search-count")?.textContent).toBe("No results");
  expect(document.querySelectorAll("mark.search-hit").length).toBe(0);

  // Esc closes, highlights gone, state reported; the icon reopens.
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(bar.hidden).toBe(true);
  expect(posts).toContainEqual({ type: "searchState", open: false });
  document.querySelector<HTMLButtonElement>('button[aria-label="Find in chat (Ctrl+F)"]')!.click();
  expect(bar.hidden).toBe(false);
  // A VS Code command (keybinding) opens it too.
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  send({ type: "openSearch" });
  await wait(20);
  expect(bar.hidden).toBe(false);
});

it("search: thinking only with toggle (light bulb), setting is remembered", async () => {
  vi.resetModules();
  window.localStorage.removeItem("opencodeChat.searchThinking");
  installVsCodeApi();
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_t",
        messages: [
          {
            id: "a1",
            sessionID: "ses_t",
            role: "assistant",
            timestamp: 1,
            parts: [
              { id: "r1", kind: "reasoning", text: "Thinking about hummingbirds" },
              { id: "x1", kind: "text", text: "Answer without the word" }
            ]
          }
        ],
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask"
      }
    })
  );
  await new Promise((r) => setTimeout(r, 20));
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  const bar = document.querySelector<HTMLElement>(".search-bar")!;
  const input = bar.querySelector<HTMLInputElement>(".search-input")!;
  input.value = "hummingbird";
  input.dispatchEvent(new Event("input"));
  await new Promise((r) => setTimeout(r, 200));
  expect(bar.querySelector(".search-count")?.textContent).toBe("No results");

  const toggle = bar.querySelector<HTMLButtonElement>(".search-thinking")!;
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  toggle.click();
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(bar.querySelector(".search-count")?.textContent).toBe("1 of 1");
  const reasoning = document.querySelector<HTMLDetailsElement>("details.reasoning")!;
  expect(reasoning.open).toBe(true);
  expect(reasoning.querySelector("mark.search-hit.current")?.textContent).toBe("hummingbird");
  expect(window.localStorage.getItem("opencodeChat.searchThinking")).toBe("1");
  toggle.click();
  expect(document.querySelectorAll("mark.search-hit").length).toBe(0);
});

it("draft per chat + history with ↑/↓", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const wait = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const chatState = (sessionID: string, draft?: string, messages: unknown[] = []) => ({
    type: "chatState",
    sessionID,
    messages,
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask",
    ...(draft !== undefined ? { draft } : {})
  });
  const userMsg = (id: string, text: string) => ({
    id,
    sessionID: "ses_a",
    role: "user",
    timestamp: 1,
    text
  });
  send({ type: "connection", status: "connected" });
  send({ type: "promptHistory", items: ["from another chat"] });
  send(chatState("ses_a", "mein Entwurf A", [userMsg("u1", "alt 1"), userMsg("u2", "alt 2")]));
  await wait();
  const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
  expect(input.value).toBe("mein Entwurf A");

  // Typing → saved debounced (with chat ID).
  input.value = "mein Entwurf A!";
  input.dispatchEvent(new Event("input"));
  await wait(450);
  expect(posts).toContainEqual({ type: "saveDraft", sessionID: "ses_a", text: "mein Entwurf A!" });

  // ↑ only at the start: cursor at the end → normal movement.
  input.setSelectionRange(input.value.length, input.value.length);
  const key = (k: string): KeyboardEvent => {
    const ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
    input.dispatchEvent(ev);
    return ev;
  };
  expect(key("ArrowUp").defaultPrevented).toBe(false);
  input.setSelectionRange(0, 0);
  expect(key("ArrowUp").defaultPrevented).toBe(true);
  expect(input.value).toBe("alt 2");
  key("ArrowUp");
  expect(input.value).toBe("alt 1");
  key("ArrowUp");
  expect(input.value).toBe("from another chat");
  key("ArrowUp"); // oldest reached – stays
  expect(input.value).toBe("from another chat");
  // ↓ at the end back to the own draft.
  input.setSelectionRange(input.value.length, input.value.length);
  key("ArrowDown");
  key("ArrowDown");
  key("ArrowDown");
  expect(input.value).toBe("mein Entwurf A!");
  expect(key("ArrowDown").defaultPrevented).toBe(false);

  // Chat switch: old draft saved, new one loaded.
  posts.length = 0;
  send(chatState("ses_b", "Entwurf B"));
  await wait();
  expect(posts).toContainEqual({ type: "saveDraft", sessionID: "ses_a", text: "mein Entwurf A!" });
  expect(input.value).toBe("Entwurf B");

  // Sending clears this chat's draft.
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(posts).toContainEqual({ type: "saveDraft", sessionID: "ses_b", text: "" });
  expect(input.value).toBe("");
});

it('review fixes: rewind buttons follow busy, foreign changes dropped, history opens no / menu, diff keeps "-- " lines', async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const user = (id: string, text: string) => ({
    id,
    sessionID: "ses_r",
    role: "user",
    timestamp: 1,
    text
  });
  send({ type: "connection", status: "connected" });
  send({ type: "promptHistory", items: ["/review"] });
  send({
    type: "chatState",
    sessionID: "ses_r",
    messages: [
      user("msg_u1", "erste"),
      {
        id: "a1",
        sessionID: "ses_r",
        role: "assistant",
        timestamp: 2,
        parts: [
          {
            id: "t1",
            kind: "tool",
            toolName: "edit",
            toolStatus: "success",
            fileDiffs: [
              {
                file: "a.sql",
                status: "modified",
                additions: 1,
                deletions: 1,
                patch: "--- a.sql\n+++ a.sql\n@@ -1,1 +1,1 @@\n--- old note\n+select 1;\n"
              }
            ]
          }
        ]
      },
      user("msg_u2", "zweite")
    ],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  await wait();
  const rewindOn = (id: string): boolean =>
    document.querySelector(`.msg[data-id="${id}"] button[aria-label^="Rewind to here"]`) !== null;
  expect(rewindOn("msg_u1")).toBe(true);
  send({ type: "busyChanged", sessionID: "ses_r", busy: true });
  await wait();
  expect(rewindOn("msg_u1")).toBe(false);
  send({ type: "busyChanged", sessionID: "ses_r", busy: false });
  await wait();
  expect(rewindOn("msg_u1")).toBe(true);

  // Diff: the deleted line "-- old note" ("--- old note" in the patch) stays visible.
  const pre = document.querySelector(".tool-diff-pre")!;
  expect(Array.from(pre.children).map((c) => c.textContent)).toEqual([
    "@@ -1,1 +1,1 @@\n",
    "--- old note\n",
    "+select 1;\n"
  ]);

  // Late changes of another chat are ignored.
  document.querySelector<HTMLButtonElement>('button[aria-label="Changes in this chat"]')!.click();
  send({
    type: "sessionChanges",
    sessionID: "ses_ANDERS",
    files: [{ file: "x.ts", status: "modified", additions: 1, deletions: 0 }]
  });
  await wait();
  expect(document.querySelector(".changes-panel")!.textContent).not.toContain("x.ts");

  // History with "/review": no command menu, ↑ keeps paging.
  const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
  input.value = "";
  input.setSelectionRange(0, 0);
  const up = (): void => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })
    );
  };
  up(); // second
  up(); // first
  up(); // /review
  expect(input.value).toBe("/review");
  expect(document.querySelector<HTMLElement>(".slash-menu")!.hidden).toBe(true);
});

it("send/stop in one button, context menu and Alt+Enter; search without tool rows", async () => {
  vi.resetModules();
  window.localStorage.removeItem("opencodeChat.searchThinking");
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "ses_s",
    messages: [
      {
        id: "a1",
        sessionID: "ses_s",
        role: "assistant",
        timestamp: 1,
        parts: [
          { id: "x1", kind: "text", text: "Reading the file." },
          {
            id: "t1",
            kind: "tool",
            toolName: "read",
            toolStatus: "success",
            toolSummary: "Content with penguin"
          }
        ]
      }
    ],
    busy: true,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  await wait();
  const btn = document.querySelector<HTMLButtonElement>(".send-btn")!;
  const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
  // busy + empty → stop
  expect(btn.classList.contains("stop-mode")).toBe(true);
  expect(btn.disabled).toBe(false);
  btn.click();
  expect(posts).toContainEqual({ type: "stop" });
  expect(document.querySelector(".stop-btn")).toBeNull(); // no second button anymore

  // Typing text → send again
  input.value = "something else";
  input.dispatchEvent(new Event("input"));
  expect(btn.classList.contains("stop-mode")).toBe(false);

  // Right click → menu with three delivery modes plus "Schedule…"; "Queue" sends with delivery queue.
  btn.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const menu = document.querySelector<HTMLElement>(".send-menu")!;
  expect(menu.hidden).toBe(false);
  const items = Array.from(menu.querySelectorAll<HTMLButtonElement>(".send-menu-item"));
  expect(items.map((i) => i.dataset.delivery)).toEqual(["steer", "queue", "interrupt", "schedule"]);
  items[1]!.click();
  expect(posts).toContainEqual({
    type: "send",
    text: "something else",
    attachments: [],
    delivery: "queue"
  });
  expect(menu.hidden).toBe(true);

  // Alt+Enter = queue, Enter = now (no delivery = server default steer)
  input.value = "per Tastatur";
  input.dispatchEvent(new Event("input"));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }));
  expect(posts).toContainEqual({
    type: "send",
    text: "per Tastatur",
    attachments: [],
    delivery: "queue"
  });
  input.value = "normal";
  input.dispatchEvent(new Event("input"));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(posts).toContainEqual({ type: "send", text: "normal", attachments: [] });

  // Search: tool output only with "search everything"
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  const bar = document.querySelector<HTMLElement>(".search-bar")!;
  const sInput = bar.querySelector<HTMLInputElement>(".search-input")!;
  sInput.value = "penguin";
  sInput.dispatchEvent(new Event("input"));
  await wait(200);
  expect(bar.querySelector(".search-count")?.textContent).toBe("No results");
  bar.querySelector<HTMLButtonElement>(".search-thinking")!.click();
  expect(bar.querySelector(".search-count")?.textContent).toBe("1 of 1");
});

it("tool/shell rows: open while running, closed afterwards; user choice survives re-render", async () => {
  vi.resetModules();
  installVsCodeApi();
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const wait = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const tool = (over: Record<string, unknown>) => ({
    id: "call_1",
    kind: "tool",
    toolName: "read",
    ...over
  });
  const msg = (parts: unknown[]) => ({
    id: "a1",
    sessionID: "ses_o",
    role: "assistant",
    timestamp: 1,
    parts
  });
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "ses_o",
    messages: [msg([tool({ toolStatus: "running", toolDetail: "{ path: a.ts }" })])],
    busy: true,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  await wait();
  const row = (): HTMLDetailsElement => document.querySelector<HTMLDetailsElement>("details.tool")!;
  expect(row().open).toBe(true); // running

  // Finished live – the input stays as detail, the row still collapses.
  const done = tool({ toolStatus: "success", toolSummary: "ok", toolDetail: "{ path: a.ts }" });
  send({ type: "partUpdated", sessionID: "ses_o", messageID: "a1", part: done });
  send({ type: "messageUpdated", sessionID: "ses_o", message: msg([done]) });
  await wait();
  expect(row().open).toBe(false);

  // User expands → stays open even after re-render.
  row()
    .querySelector("summary")!
    .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  row().open = true; // jsdom does not toggle details itself
  send({ type: "messageUpdated", sessionID: "ses_o", message: msg([done]) });
  await wait();
  expect(row().open).toBe(true);

  // Shell: open while running, closed afterwards (previously the reverse).
  const shell = (over: Record<string, unknown>) => ({
    id: "sh_1",
    kind: "shell",
    command: "ls",
    ...over
  });
  send({
    type: "messageUpdated",
    sessionID: "ses_o",
    message: msg([done, shell({ streaming: true })])
  });
  await wait();
  const shellRow = (): HTMLDetailsElement =>
    document.querySelector<HTMLDetailsElement>("details.tool.shell")!;
  expect(shellRow().open).toBe(true);
  send({
    type: "messageUpdated",
    sessionID: "ses_o",
    message: msg([done, shell({ streaming: false, output: "a.ts\nb.ts" })])
  });
  await wait();
  expect(shellRow().open).toBe(false);
});

it("background: green dot, floating bar, modal with stop/continue; tasks chip", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "ses_p",
    messages: [
      {
        id: "a1",
        sessionID: "ses_p",
        role: "assistant",
        timestamp: 1,
        parts: [
          {
            id: "td",
            kind: "tool",
            toolName: "todowrite",
            toolStatus: "success",
            todos: [
              { content: "Plan", status: "completed" },
              { content: "Bauen", status: "in_progress" },
              { content: "Testen", status: "pending" }
            ]
          }
        ]
      }
    ],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  // One running subagent of the chat, one aborted in a child session,
  // one job of a foreign chat (must not count).
  send({
    type: "jobs",
    jobs: [
      {
        id: "ses_k1",
        kind: "subagent",
        sessionID: "ses_p",
        childSessionID: "ses_k1",
        status: "running",
        agent: "General",
        description: "Tests",
        started: Date.now() - 65000
      },
      {
        id: "ses_k2",
        kind: "subagent",
        sessionID: "ses_k1",
        childSessionID: "ses_k2",
        status: "cancelled",
        agent: "Explore",
        description: "Suche"
      },
      {
        id: "ses_x",
        kind: "subagent",
        sessionID: "ses_fremd",
        childSessionID: "ses_x",
        status: "running"
      }
    ]
  });
  await wait();
  // No header icon anymore – everything is in the row above the input.
  expect(document.querySelector(".jobs-toggle")).toBeNull();
  const bar = document.querySelector<HTMLElement>(".float-bar")!;
  expect(bar.hidden).toBe(false);
  expect(bar.querySelector(".jobs-chip")?.textContent).toBe("1 running");
  expect(bar.querySelector(".jobs-chip")?.getAttribute("title")).toBe(
    "1 running in the background"
  );
  expect(bar.querySelector(".todo-chip")?.textContent).toBe("1/3");
  expect(bar.querySelector(".todo-chip")?.getAttribute("title")).toBe("Tasks 1/3");

  bar.querySelector<HTMLButtonElement>(".jobs-chip")!.click();
  const modal = document.querySelector<HTMLElement>(".jobs-modal")!;
  const names = (): (string | null | undefined)[] =>
    Array.from(modal.querySelectorAll(".jobs-row .jobs-name")).map((n) => n.textContent);
  // Running on top, finished collapsed.
  expect(names()).toEqual(["General · Tests"]);
  const section = modal.querySelector<HTMLButtonElement>(".jobs-section")!;
  expect(section.textContent).toBe("Finished (1)");
  section.click();
  expect(names()).toEqual(["General · Tests", "Explore · Suche"]);
  const rows = Array.from(modal.querySelectorAll(".jobs-row"));
  expect(rows[0]!.querySelector(".jobs-status")?.textContent).toMatch(/^running 1 min 0\d s$/);
  const buttons = (row: Element): string[] =>
    Array.from(row.querySelectorAll(".jobs-actions button")).map((b) => b.textContent ?? "");
  expect(buttons(rows[0]!)).toEqual(["Open", "Stop"]);
  expect(buttons(rows[1]!)).toEqual(["Open", "Continue"]);
  (rows[0]!.querySelectorAll(".jobs-actions button")[1] as HTMLButtonElement).click();
  expect(posts).toContainEqual({ type: "cancelJob", id: "ses_k1" });
  (rows[1]!.querySelectorAll(".jobs-actions button")[1] as HTMLButtonElement).click();
  expect(posts).toContainEqual({ type: "continueSession", sessionID: "ses_k2" });

  // Esc closes; all done → dot and bar gone (task list stays).
  modal.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.querySelector(".jobs-modal")).toBeNull();
  send({
    type: "jobs",
    jobs: [
      {
        id: "ses_k1",
        kind: "subagent",
        sessionID: "ses_p",
        childSessionID: "ses_k1",
        status: "completed"
      }
    ]
  });
  await wait();
  expect(bar.querySelector(".jobs-chip")).toBeNull();
  expect(bar.querySelector(".todo-chip")).not.toBeNull();
});

it("tasks chip: opens/closes only on click, click outside closes, no re-render on updates", async () => {
  vi.resetModules();
  installVsCodeApi();
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const msg = (text: string) => ({
    id: "a1",
    sessionID: "ses_t",
    role: "assistant",
    timestamp: 1,
    parts: [
      {
        id: "td",
        kind: "tool",
        toolName: "todowrite",
        toolStatus: "success",
        todos: [
          { content: "A", status: "completed" },
          { content: "B", status: "pending" }
        ]
      },
      { id: "x1", kind: "text", text }
    ]
  });
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "ses_t",
    messages: [msg("eins")],
    busy: true,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  await wait();
  const wrap = (): HTMLElement => document.querySelector<HTMLElement>(".float-todo")!;
  const chip = document.querySelector<HTMLButtonElement>(".todo-chip")!;
  expect(chip.textContent).toBe("1/2");
  expect(wrap().classList.contains("open")).toBe(false);

  chip.click();
  expect(wrap().classList.contains("open")).toBe(true);
  // Streaming update with the same task list: chip stays the same element, list stays open.
  send({ type: "messageUpdated", sessionID: "ses_t", message: msg("eins zwei") });
  await wait();
  expect(document.querySelector(".todo-chip")).toBe(chip);
  expect(wrap().classList.contains("open")).toBe(true);

  // Click outside closes.
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  expect(wrap().classList.contains("open")).toBe(false);
  // Chip opens and closes again.
  chip.click();
  expect(wrap().classList.contains("open")).toBe(true);
  chip.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  chip.click();
  expect(wrap().classList.contains("open")).toBe(false);
});

it("background list does not grow with every command: commands under their subagent, finished only counted", async () => {
  vi.resetModules();
  installVsCodeApi();
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "ses_p",
    messages: [],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  const shells = Array.from({ length: 12 }, (_, i) => ({
    id: `sh_${i}`,
    kind: "shell",
    sessionID: "ses_review",
    status: i === 0 ? "running" : "completed",
    command: `git diff ${i}`
  }));
  send({
    type: "jobs",
    jobs: [
      {
        id: "ses_review",
        kind: "subagent",
        sessionID: "ses_p",
        childSessionID: "ses_review",
        status: "running",
        agent: "General",
        description: "Review cleanup",
        started: Date.now()
      },
      ...shells
    ]
  });
  await new Promise((r) => setTimeout(r, 20));
  window.dispatchEvent(new MessageEvent("message", { data: { type: "openJobs" } }));
  const modal = document.querySelector<HTMLElement>(".jobs-modal")!;
  const rowNames = (): string[] =>
    Array.from(modal.querySelectorAll(".jobs-row .jobs-name")).map((n) => n.textContent ?? "");
  // Agent + its running command (indented); 11 finished only as a number.
  expect(rowNames()).toEqual(["General · Review cleanup", "$ git diff 0"]);
  expect(modal.querySelector(".jobs-row.nested")).not.toBeNull();
  const sub = modal.querySelector<HTMLButtonElement>(".jobs-sub-toggle")!;
  expect(sub.textContent).toBe("11 commands finished");
  expect(modal.querySelector(".jobs-section")).toBeNull(); // nothing finished at the top level
  sub.click();
  expect(rowNames().length).toBe(2 + 11);
  modal.querySelector<HTMLButtonElement>(".jobs-sub-toggle")!.click();
  expect(rowNames().length).toBe(2);
});

it('one row: "working…" first – even if only subagents run –, then background and tasks', async () => {
  vi.resetModules();
  installVsCodeApi();
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const state = (busy: boolean) => ({
    type: "chatState",
    sessionID: "ses_w",
    messages: [
      {
        id: "a1",
        sessionID: "ses_w",
        role: "assistant",
        timestamp: 1,
        parts: [
          {
            id: "td",
            kind: "tool",
            toolName: "todowrite",
            toolStatus: "success",
            todos: [{ content: "A", status: "pending" }]
          }
        ]
      }
    ],
    busy,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  send({ type: "connection", status: "connected" });
  send(state(false));
  await wait();
  const bar = document.querySelector<HTMLElement>(".float-bar")!;
  const kinds = (): string[] => Array.from(bar.children).map((c) => c.className);
  // Main agent done, nothing in the background → only the tasks
  expect(kinds()).toEqual(["float-todo"]);
  // Only a subagent runs → "working…" still appears, first
  send({
    type: "jobs",
    jobs: [
      {
        id: "ses_k",
        kind: "subagent",
        sessionID: "ses_w",
        childSessionID: "ses_k",
        status: "running"
      }
    ]
  });
  await wait();
  expect(kinds()).toEqual(["float-working", "float-chip jobs-chip", "float-todo"]);
  expect(bar.querySelector(".float-working")?.textContent).toContain("working");
  expect(document.querySelector(".working-row")).toBeNull(); // no separate row anymore
  // Subagent done, main agent working → only "working…" + tasks
  send({
    type: "jobs",
    jobs: [
      {
        id: "ses_k",
        kind: "subagent",
        sessionID: "ses_w",
        childSessionID: "ses_k",
        status: "completed"
      }
    ]
  });
  send({ type: "busyChanged", sessionID: "ses_w", busy: true });
  await wait();
  expect(kinds()).toEqual(["float-working", "float-todo"]);
});

it('request from a background agent: hint on the card, "awaiting approval" chip, status in the list', async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "ses_p",
    messages: [],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  send({
    type: "jobs",
    jobs: [
      {
        id: "ses_k",
        kind: "subagent",
        sessionID: "ses_p",
        childSessionID: "ses_k",
        status: "running",
        agent: "General",
        description: "Recherche",
        started: Date.now()
      }
    ]
  });
  send({
    type: "permissionRequested",
    sessionID: "ses_p",
    permission: {
      id: "per_k",
      sessionID: "ses_k",
      action: "websearch",
      resources: ["LLM agents"],
      subagent: "General · Recherche"
    }
  });
  await wait();
  const card = document.querySelector<HTMLElement>(".card.permission")!;
  expect(card.querySelector(".card-subagent")?.textContent).toBe(
    "Request from a background agent: General · Recherche"
  );
  // Answer goes to the child session
  card.querySelectorAll<HTMLButtonElement>(".card-btn")[1]!.click();
  expect(posts).toContainEqual({
    type: "approvePermission",
    sessionID: "ses_k",
    requestID: "per_k",
    reply: "always"
  });

  const chip = document.querySelector<HTMLElement>(".waiting-chip")!;
  expect(chip.textContent).toBe("1 waiting for approval");
  window.dispatchEvent(new MessageEvent("message", { data: { type: "openJobs" } }));
  expect(document.querySelector(".jobs-row.waiting .jobs-status")?.textContent).toBe(
    "waiting for your approval"
  );
});

it("mode pill sits right before the send button", async () => {
  vi.resetModules();
  installVsCodeApi();
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const actions = document.querySelector(".composer-actions")!;
  const children = Array.from(actions.children);
  const send = children.findIndex((c) => c.classList.contains("send-btn"));
  expect(children[send - 1]?.classList.contains("mode-pill")).toBe(true);
  expect(children.findIndex((c) => c.classList.contains("composer-spacer"))).toBeLessThan(send - 1);
});

it('"N interrupted": only subagents not stopped/failed by the user; click shows finished', async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "ses_s",
    messages: [],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  const job = (id: string, status: string, byUser?: boolean) => ({
    id,
    kind: "subagent",
    sessionID: "ses_s",
    childSessionID: id,
    status,
    agent: "General",
    description: id,
    ...(byUser ? { byUser } : {})
  });
  send({
    type: "jobs",
    jobs: [
      job("ses_a", "cancelled"),
      job("ses_b", "failed"),
      job("ses_c", "cancelled", true),
      job("ses_d", "completed")
    ]
  });
  await wait();
  const chip = document.querySelector<HTMLButtonElement>(".stopped-chip")!;
  expect(chip.textContent).toBe("2 stopped");
  chip.click();
  const modal = document.querySelector<HTMLElement>(".jobs-modal")!;
  // Finished expanded directly
  expect(modal.querySelectorAll(".jobs-row").length).toBe(4);
  // Stopped by the user + done → no chip anymore
  send({ type: "jobs", jobs: [job("ses_c", "cancelled", true), job("ses_d", "completed")] });
  await wait();
  expect(document.querySelector(".stopped-chip")).toBeNull();
});

it("pinned prompt: latest user message above the top edge, previous one once it is back in view; show more", async () => {
  const app = document.querySelector(".chat-app")!;
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_pin",
        busy: true,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask",
        messages: [
          { id: "msg_p1", sessionID: "ses_pin", role: "user", timestamp: 1, text: "First prompt" },
          { id: "msg_pa1", sessionID: "ses_pin", role: "assistant", timestamp: 2, parts: [] },
          { id: "msg_p2", sessionID: "ses_pin", role: "user", timestamp: 3, text: "Second prompt" },
          { id: "msg_pa2", sessionID: "ses_pin", role: "assistant", timestamp: 4, parts: [] }
        ]
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const box = app.querySelector<HTMLElement>(".messages")!;
  const pin = app.querySelector<HTMLElement>(".pinned-user")!;
  // jsdom has no layout: fake the container and message positions.
  const tops: Record<string, number> = { msg_p1: 100, msg_pa1: 200, msg_p2: 300, msg_pa2: 400 };
  let scroll = 0;
  const rect = (top: number): DOMRect =>
    ({ top, bottom: top + 50, left: 0, right: 0, width: 0, height: 50 }) as DOMRect;
  Object.defineProperty(box, "clientHeight", { configurable: true, value: 200 });
  box.getBoundingClientRect = () => rect(100);
  for (const n of Array.from(box.querySelectorAll<HTMLElement>(".msg"))) {
    n.getBoundingClientRect = () => rect(tops[n.dataset.id ?? ""]! - scroll);
  }
  const scrollTo = (y: number): void => {
    scroll = y;
    box.dispatchEvent(new Event("scroll"));
  };

  scrollTo(0);
  expect(pin.hidden).toBe(true);
  // Scrolled past the latest prompt → it is pinned.
  scrollTo(250);
  expect(pin.hidden).toBe(false);
  expect(pin.querySelector(".pinned-text")!.textContent).toContain("Second prompt");
  // Latest prompt back in view → the previous one takes its place.
  scrollTo(150);
  expect(pin.querySelector(".pinned-text")!.textContent).toContain("First prompt");

  // Show more toggles the expanded (internally scrolling) state.
  const more = pin.querySelector<HTMLButtonElement>(".pinned-more")!;
  more.hidden = false;
  more.click();
  expect(pin.classList.contains("expanded")).toBe(true);
  expect(pin.querySelector(".pinned-more")!.textContent).toBe("Show less");
  // Another prompt pinned → collapsed again.
  scrollTo(250);
  expect(pin.classList.contains("expanded")).toBe(false);

  // Jump button scrolls the original message into view.
  // (message top 50 = 300 − 250, container top 100, 10px breathing room)
  box.scrollTop = 500;
  pin.querySelector<HTMLButtonElement>(".pinned-jump")!.click();
  expect(box.scrollTop).toBe(500 + 50 - 100 - 10);
  // Clicking the pinned text itself jumps as well and highlights the message.
  box.scrollTop = 500;
  pin.querySelector<HTMLElement>(".pinned-text")!.click();
  expect(box.scrollTop).toBe(500 + 50 - 100 - 10);
  expect(box.querySelector('[data-id="msg_p2"]')!.classList.contains("pin-flash")).toBe(true);
  // "Show more" does not jump.
  box.scrollTop = 500;
  pin.querySelector<HTMLButtonElement>(".pinned-more")!.click();
  expect(box.scrollTop).toBe(500);
});

it("running shell tool: 'To background' button posts backgroundTools once", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const tool = (id: string, toolName: string, toolStatus: string): unknown => ({
    kind: "tool",
    id,
    toolName,
    toolStatus,
    toolSummary: "sleep 25"
  });
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "ses_1",
    messages: [
      {
        id: "a1",
        sessionID: "ses_1",
        role: "assistant",
        timestamp: 1,
        parts: [
          tool("t1", "shell", "running"),
          tool("t2", "shell", "success"),
          tool("t3", "read", "running")
        ]
      }
    ],
    busy: true,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  await new Promise((r) => setTimeout(r, 10));
  const buttons = document.querySelectorAll<HTMLButtonElement>(".tool-bg");
  expect(buttons.length).toBe(1);
  expect(buttons[0]!.textContent).toBe("To background");
  const details = buttons[0]!.closest("details")!;
  const wasOpen = details.open;
  buttons[0]!.click();
  expect(details.open).toBe(wasOpen);
  expect(buttons[0]!.disabled).toBe(true);
  expect(posts.filter((p) => JSON.stringify(p) === '{"type":"backgroundTools"}')).toHaveLength(1);
});

it("waiting message: badge + take back; delivered update removes the badge", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const user = (queued?: string): unknown => ({
    id: "msg_q",
    sessionID: "ses_1",
    role: "user",
    timestamp: 1,
    text: "later",
    ...(queued ? { queued } : {})
  });
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "ses_1",
    messages: [user("queue")],
    busy: true,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  await new Promise((r) => setTimeout(r, 10));
  const node = (): HTMLElement => document.querySelector<HTMLElement>('.msg[data-id="msg_q"]')!;
  expect(node().classList.contains("queued")).toBe(true);
  expect(node().querySelector(".msg-queued")?.textContent).toBe("Queued");
  const cancel = node().querySelector<HTMLButtonElement>(".msg-queued-cancel")!;
  cancel.click();
  expect(cancel.disabled).toBe(true);
  expect(posts).toContainEqual({ type: "cancelQueued", messageID: "msg_q" });

  send({ type: "messageUpdated", sessionID: "ses_1", message: user() });
  await new Promise((r) => requestAnimationFrame(() => r(undefined)));
  await new Promise((r) => setTimeout(r, 30));
  expect(node().classList.contains("queued")).toBe(false);
  expect(node().querySelector(".msg-queued")).toBeNull();
});

it("chat rules tab: lists rules, saves an edit, removes one, adds a new one", async () => {
  const overlay = document.querySelector<HTMLElement>(".cm-overlay")!;
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "showCatalog", what: "instructions" } })
  );
  expect(posts).toContainEqual({ type: "openCatalog", what: "instructions" });
  const deliver = (rules?: unknown): void => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "catalog",
          data: { what: "instructions", hasWorkspace: true, ...(rules ? { rules } : {}) }
        }
      })
    );
  };
  // No open chat → hint instead of a form.
  deliver();
  expect(overlay.querySelector(".cm-body .cm-form")).toBeNull();
  deliver([
    { key: "cfg", text: "{}", json: true },
    { key: "tests-only", text: "Only tests", json: false }
  ]);
  const cards = Array.from(overlay.querySelectorAll<HTMLElement>(".cm-rule"));
  expect(cards.map((c) => c.querySelector(".cm-name")?.textContent)).toEqual(["cfg", "tests-only"]);
  posts.length = 0;
  const text = cards[1]!.querySelector<HTMLTextAreaElement>("textarea")!;
  const save = Array.from(cards[1]!.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.textContent === "Save"
  )!;
  expect(save.disabled).toBe(true);
  text.value = "Only unit tests";
  text.dispatchEvent(new Event("input"));
  expect(save.disabled).toBe(false);
  save.click();
  cards[0]!.querySelector<HTMLButtonElement>('button[aria-label="Remove rule"]')!.click();
  const form = overlay.querySelector<HTMLFormElement>(".cm-body .cm-form")!;
  form.querySelector<HTMLInputElement>('[data-cm="rule-name"]')!.value = "Tests Only";
  form.querySelector<HTMLTextAreaElement>('[data-cm="rule-new"]')!.value = "  No docs  ";
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(posts).toEqual([
    {
      type: "catalogAction",
      action: { kind: "rulePut", key: "tests-only", text: "Only unit tests" }
    },
    { type: "catalogAction", action: { kind: "ruleDelete", key: "cfg" } },
    // Taken key → suffix.
    { type: "catalogAction", action: { kind: "rulePut", key: "tests-only-2", text: "No docs" } }
  ]);
  document.querySelector<HTMLButtonElement>(".cm-close")?.click();
});

it("worktrees: form validates the name, row badge removes (again with force), chip opens", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const WT = "/data/opencode/worktree/p/feature-x";
  send({ type: "connection", status: "connected" });
  send({
    type: "sessionList",
    sessions: [
      { id: "ses_wt", title: "In worktree", updated: 1, location: WT, worktree: "feature-x" },
      { id: "ses_1", title: "Plain", updated: 0 }
    ],
    activeID: null,
    scope: "project",
    projectAvailable: true
  });
  await new Promise((r) => setTimeout(r, 10));
  // Chat list button opens the modal.
  const toggle = document.querySelector<HTMLButtonElement>(".session-worktree-new")!;
  expect(toggle.hidden).toBe(false);
  toggle.click();
  const form = document.querySelector<HTMLFormElement>(".worktree-modal-box")!;
  expect(form.closest<HTMLElement>(".worktree-modal")!.hidden).toBe(false);
  const [name, branch] = Array.from(form.querySelectorAll<HTMLInputElement>("input"));
  name!.value = "bad name";
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(form.querySelector<HTMLElement>(".worktree-error")!.hidden).toBe(false);
  expect(posts.some((p) => (p as { type?: string }).type === "newWorktreeChat")).toBe(false);
  name!.value = "feature-y";
  branch!.value = "main";
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(posts).toContainEqual({ type: "newWorktreeChat", name: "feature-y", branch: "main" });
  // Submit closes the modal.
  expect(form.closest<HTMLElement>(".worktree-modal")!.hidden).toBe(true);

  // Badge only on the worktree chat; removal asks inline, dirty asks again with force.
  const badges = document.querySelectorAll(".session-worktree");
  expect(badges.length).toBe(1);
  expect(badges[0]!.textContent).toBe("feature-x");
  const row = (): HTMLElement => badges[0]!.closest<HTMLElement>(".session-row")!;
  row().querySelector<HTMLButtonElement>('button[aria-label="Remove worktree"]')!.click();
  const yes = (): HTMLButtonElement =>
    Array.from(document.querySelectorAll<HTMLButtonElement>(".session-row button")).find(
      (b) => b.textContent === "Remove"
    )!;
  yes().click();
  expect(posts).toContainEqual({ type: "removeWorktree", directory: WT });
  send({ type: "worktreeDirty", directory: WT });
  await new Promise((r) => setTimeout(r, 10));
  yes().click();
  expect(posts).toContainEqual({ type: "removeWorktree", directory: WT, force: true });

  // Chip on the open chat opens the folder.
  send({
    type: "chatState",
    sessionID: "ses_wt",
    messages: [],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask",
    worktree: { name: "feature-x", directory: WT }
  });
  await new Promise((r) => setTimeout(r, 10));
  const chip = document.querySelector<HTMLButtonElement>(".worktree-chip")!;
  expect(chip.hidden).toBe(false);
  expect(chip.textContent).toBe("feature-x");
  chip.click();
  expect(posts).toContainEqual({ type: "openWorktree", directory: WT });
});

it("worktrees: row badge shows the branch; openWorktreeModal opens the prefilled modal", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const WT = "/data/opencode/worktree/p/feature-x";
  send({ type: "connection", status: "connected" });
  send({
    type: "sessionList",
    sessions: [
      {
        id: "ses_wt",
        title: "In worktree",
        updated: 1,
        location: WT,
        worktree: "feature-x",
        branch: "feat-x"
      }
    ],
    activeID: null,
    scope: "project",
    projectAvailable: true
  });
  await new Promise((r) => setTimeout(r, 10));
  // The badge shows worktree + branch (hidden when the two are equal).
  const badge = document.querySelector<HTMLElement>(".session-worktree")!;
  expect(badge.textContent).toBe("feature-x· feat-x");

  // Command: opens the modal with a generated default name.
  send({ type: "openWorktreeModal" });
  await new Promise((r) => setTimeout(r, 10));
  const modal = document.querySelector<HTMLElement>(".worktree-modal")!;
  expect(modal.hidden).toBe(false);
  const form = document.querySelector<HTMLFormElement>(".worktree-modal-box")!;
  const [name, branch] = Array.from(form.querySelectorAll<HTMLInputElement>("input"));
  expect(name!.value).toMatch(/^wt-\d{8}-\d{4}$/);
  // Choosing a branch takes over the name while it still holds the default.
  branch!.value = "feature/foo";
  branch!.dispatchEvent(new Event("input", { bubbles: true }));
  expect(name!.value).toBe("feature-foo");
  // Escape and backdrop close the modal.
  modal.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(modal.hidden).toBe(true);
});

it("branch chip follows chatState/gitBranch; worktree form suggests branches and keeps input", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 10));
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "",
    messages: [],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask",
    branch: { current: "main", default: "main" }
  });
  await flush();
  const chip = document.querySelector<HTMLElement>(".branch-chip")!;
  expect(chip.hidden).toBe(false);
  expect(chip.textContent).toBe("main");
  expect(chip.title).toBe("Git branch: main");
  send({ type: "gitBranch", branch: { current: "feat", default: "main" } });
  await flush();
  expect(chip.textContent).toBe("feat");
  expect(chip.title).toBe("Git branch: feat (default branch: main)");
  send({ type: "gitBranch" });
  await flush();
  expect(chip.hidden).toBe(true);
  // Worktree on a branch of the same name: the worktree chip already says it.
  send({
    type: "chatState",
    sessionID: "ses_wt",
    messages: [],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask",
    worktree: { name: "react-19", directory: "/wt/react-19" },
    branch: { current: "react-19", default: "main" }
  });
  await flush();
  expect(chip.hidden).toBe(true);
  send({ type: "gitBranch", branch: { current: "fix/modal", default: "main" } });
  await flush();
  expect(chip.hidden).toBe(false);

  send({
    type: "sessionList",
    sessions: [],
    activeID: null,
    scope: "project",
    projectAvailable: true
  });
  await flush();
  posts.length = 0;
  document.querySelector<HTMLButtonElement>(".session-worktree-new")!.click();
  expect(posts).toEqual([{ type: "listBranches" }]);
  send({ type: "branches", branches: ["main", "origin/main"] });
  await flush();
  const form = document.querySelector<HTMLFormElement>(".worktree-modal-box")!;
  const [name, branch] = Array.from(form.querySelectorAll<HTMLInputElement>("input"));
  const list = document.getElementById(branch!.getAttribute("list")!)!;
  expect(Array.from(list.querySelectorAll("option")).map((o) => o.value)).toEqual([
    "main",
    "origin/main"
  ]);
  // A list update while typing keeps the modal (and asks for branches only once).
  name!.value = "half-typ";
  send({
    type: "sessionList",
    sessions: [],
    activeID: null,
    scope: "project",
    projectAvailable: true
  });
  await flush();
  expect(form.querySelector<HTMLInputElement>("input")!.value).toBe("half-typ");
  expect(posts.filter((p) => (p as { type?: string }).type === "listBranches").length).toBe(1);
});

it("jobs modal: bursts of updates keep buttons, focus and spinners; rebuild waits for the click", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
  send({ type: "connection", status: "connected" });
  send({
    type: "chatState",
    sessionID: "ses_p",
    messages: [],
    busy: true,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  });
  const agent = {
    id: "ses_k1",
    kind: "subagent",
    sessionID: "ses_p",
    childSessionID: "ses_k1",
    status: "running",
    agent: "General",
    description: "Tests",
    started: Date.now() - 5000
  };
  const shell = (id: string, status: string): unknown => ({
    id,
    kind: "shell",
    sessionID: "ses_k1",
    status,
    command: "npm test",
    started: Date.now() - 1000
  });
  send({ type: "jobs", jobs: [agent] });
  await wait();
  document.querySelector<HTMLButtonElement>(".float-bar .jobs-chip")!.click();
  const modal = document.querySelector<HTMLElement>(".jobs-modal")!;
  const close = modal.querySelector<HTMLButtonElement>(".jobs-head button")!;
  expect(document.activeElement).toBe(close);
  const stop = (): HTMLButtonElement =>
    Array.from(modal.querySelectorAll<HTMLButtonElement>(".jobs-actions button")).find(
      (b) => b.textContent === "Stop"
    )!;
  const stopBefore = stop();
  const spinBefore = modal.querySelector(".jobs-row .spin");
  expect((spinBefore as HTMLElement).style.animationDelay).toMatch(/^-\d+ms$/);

  // Same content again (event burst): nothing is replaced.
  stopBefore.focus();
  for (let i = 0; i < 5; i++) send({ type: "jobs", jobs: [agent] });
  await wait();
  expect(stop()).toBe(stopBefore);
  expect(modal.querySelector(".jobs-row .spin")).toBe(spinBefore);
  expect(document.activeElement).toBe(stopBefore);

  // Real change: the list is rebuilt, focus stays on "Stop" – not on the ×.
  send({ type: "jobs", jobs: [agent, shell("j1", "running")] });
  await wait();
  expect(stop()).not.toBe(stopBefore);
  expect(document.activeElement?.textContent).toBe("Stop");
  expect(document.activeElement).not.toBe(close);
  expect(modal.querySelector(".jobs-head button")).toBe(close);

  // Mouse button held: the change waits until it is released.
  const current = stop();
  current.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  send({ type: "jobs", jobs: [agent, shell("j1", "completed")] });
  await wait();
  expect(stop()).toBe(current);
  current.dispatchEvent(new Event("pointerup", { bubbles: true }));
  current.click();
  expect(posts).toContainEqual({ type: "cancelJob", id: "ses_k1" });
  await wait();
  expect(modal.querySelector(".jobs-sub-toggle")?.textContent).toBe("1 command finished");
  modal.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
});

it("paragraph direction: content blocks get dir=auto (Persian aligns right, UI stays LTR)", async () => {
  vi.resetModules();
  // The scenario: an LTR UI (explicit setting) with Persian content – the
  // chrome must stay LTR while each content block aligns by its own text.
  document.documentElement.setAttribute("dir", "ltr");
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  await import("../../src/webview/webview");

  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_rtl",
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask",
        messages: [
          { id: "u1", sessionID: "ses_rtl", role: "user", timestamp: 1, text: "سلام" },
          {
            id: "a1",
            sessionID: "ses_rtl",
            role: "assistant",
            timestamp: 2,
            parts: [
              { id: "p1", kind: "reasoning", text: "باید اول endpoint ها را بررسی کنم" },
              {
                id: "p2",
                kind: "text",
                text: "این پاسخ به فارسی است\n\n| قابلیت | وضعیت |\n| --- | --- |\n| راست‌چین | زنده است |"
              },
              {
                id: "p3",
                kind: "tool",
                toolName: "todowrite",
                toolStatus: "success",
                todos: [{ content: "وظیفهٔ فارسی", status: "completed" }]
              },
              {
                id: "p4",
                kind: "tool",
                toolName: "read",
                toolStatus: "success",
                toolSummary: "برنامهٔ کار به‌روزرسانی شد"
              }
            ]
          }
        ]
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  const app = document.querySelector(".chat-app")!;
  // The UI chrome keeps its explicit LTR direction …
  expect(document.documentElement.getAttribute("dir")).toBe("ltr");
  // … while every content block carries dir="auto", so the browser derives
  // the base direction from the block's own text: Persian (any RTL script)
  // aligns right, English stays left – one mechanism, no language detection.
  const mdBlocks = app.querySelectorAll(".md p, .md li, .md th, .md td, .md h1, .md blockquote");
  expect(mdBlocks.length).toBeGreaterThan(0);
  mdBlocks.forEach((b) => expect(b.getAttribute("dir")).toBe("auto"));
  expect(app.querySelector(".todo-item")?.getAttribute("dir")).toBe("auto");
  expect(app.querySelector(".tool-sum-text")?.getAttribute("dir")).toBe("auto");
});

it("code blocks follow the Markdown standard: fenced code becomes a code block; bare code and inline spans stay in the text", async () => {
  vi.resetModules();
  document.documentElement.setAttribute("dir", "ltr");
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  await import("../../src/webview/webview");

  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_code",
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask",
        messages: [
          {
            id: "a1",
            sessionID: "ses_code",
            role: "assistant",
            timestamp: 1,
            parts: [
              {
                id: "p1",
                kind: "text",
                text: 'Use this:\n```python\ndef add(a, b):\n    return a + b\n```\n\nBare lines stay prose: def add(a, b) returns a + b.\nor set the `dir="auto"` attribute.'
              }
            ]
          }
        ]
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  const app = document.querySelector(".chat-app")!;
  const blocks = Array.from(app.querySelectorAll(".codeblock"));
  // Only the fenced Python block becomes a code block …
  expect(blocks.length).toBe(1);
  const python = blocks[0]!;
  expect(python.querySelector(".codeblock-lang")?.textContent).toBe("python");
  expect(python.querySelector("code")?.textContent).toBe("def add(a, b):\n    return a + b");
  // … with copy / insert / open-in-file.
  expect(python.querySelectorAll(".codeblock-actions button").length).toBe(3);
  posts.length = 0;
  python
    .querySelector<HTMLButtonElement>('.codeblock-actions button[aria-label="Copy code"]')!
    .click();
  expect(posts).toEqual([{ type: "copyText", text: "def add(a, b):\n    return a + b" }]);
  // The inline span stays inline in the sentence, but carries its own copy button.
  const inline = app.querySelector(".md .inline-code")!;
  expect(inline.querySelector("code")?.textContent).toBe('dir="auto"');
  posts.length = 0;
  inline.querySelector<HTMLButtonElement>(".icon-btn")!.click();
  expect(posts).toEqual([{ type: "copyText", text: 'dir="auto"' }]);
  // The surrounding prose stays plain text – bare code-like lines are not
  // promoted to a block.
  expect(app.querySelector(".md")?.textContent).toContain("Use this:");
  expect(app.querySelector(".md")?.textContent).toContain("Bare lines stay prose:");
  expect(app.querySelector(".md")?.textContent).toContain('or set the dir="auto" attribute.');
});

it("markdown table: hover toolbar copies the source, click opens the full-screen modal", async () => {
  vi.resetModules();
  document.documentElement.setAttribute("dir", "ltr");
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  await import("../../src/webview/webview");

  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_table",
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask",
        messages: [
          {
            id: "a1",
            sessionID: "ses_table",
            role: "assistant",
            timestamp: 1,
            parts: [
              {
                id: "p1",
                kind: "text",
                text: "Plan:\n\n| Step | Owner |\n| --- | --- |\n| Build | `alice` |"
              }
            ]
          }
        ]
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  const app = document.querySelector(".chat-app")!;
  const block = app.querySelector(".tableblock")!;
  expect(block).not.toBeNull();
  // No header bar – just the floating corner actions (copy, full screen).
  expect(block.querySelector(".tableblock-header")).toBeNull();
  const actions = block.querySelectorAll(".tableblock-actions button");
  expect(actions.length).toBe(2);
  // Copy posts the table's Markdown source.
  posts.length = 0;
  block
    .querySelector<HTMLButtonElement>('.tableblock-actions button[aria-label="Copy table"]')!
    .click();
  expect(posts).toEqual([
    { type: "copyText", text: "| Step | Owner |\n| --- | --- |\n| Build | `alice` |" }
  ]);
  // Clicking the table opens the full-screen modal with a copy of the table.
  block.querySelector("table")!.click();
  const modal = document.querySelector(".table-modal")!;
  expect(modal).not.toBeNull();
  // The clone lives in an `md` body, so the table keeps its styling.
  expect(modal.querySelector(".table-modal-body")!.classList.contains("md")).toBe(true);
  const cloned = modal.querySelector(".table-modal-body table")!;
  expect(cloned.textContent).toContain("Step");
  expect(cloned.textContent).toContain("Build");
  // Closing removes the modal.
  modal.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
  expect(document.querySelector(".table-modal")).toBeNull();
});

it("tableToMarkdown rebuilds the source with inline formatting and escaped pipes", () => {
  const holder = document.createElement("div");
  holder.innerHTML =
    '<table><thead><tr><th><code>x</code></th><th><a href="https://a.b">link</a></th></tr></thead>' +
    "<tbody><tr><td>1</td><td>2|3</td></tr></tbody></table>";
  const table = holder.querySelector("table")!;
  expect(tableToMarkdown(table)).toBe(
    "| `x` | [link](https://a.b) |\n| --- | --- |\n| 1 | 2\\|3 |"
  );
});

it("isLargePastedText: threshold at 2000 trimmed characters", () => {
  expect(isLargePastedText("x".repeat(2001))).toBe(true);
  expect(isLargePastedText("x".repeat(2000))).toBe(false);
  expect(isLargePastedText("  " + "x".repeat(2001) + "  ")).toBe(true); // trimmed
  expect(isLargePastedText("   ")).toBe(false);
  expect(isLargePastedText("")).toBe(false);
});

it("paste: large text becomes a temp-file attachment, short text stays for the input", async () => {
  vi.resetModules();
  document.documentElement.setAttribute("dir", "ltr");
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  posts.length = 0;
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app")!;
  const input = app.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
  const paste = (text: string): Event => {
    const ev = new Event("paste", { cancelable: true, bubbles: true });
    Object.defineProperty(ev, "clipboardData", {
      value: { getData: (t: string) => (t === "text/plain" ? text : ""), items: [] },
      configurable: true
    });
    input.dispatchEvent(ev);
    return ev;
  };

  // Large text is intercepted and attached as a file (async FileReader).
  const large = "line\n".repeat(500); // ~3000 chars
  const evBig = paste(large);
  expect(evBig.defaultPrevented).toBe(true);
  await new Promise((r) => setTimeout(r, 50));
  const attach = posts.find((p) => (p as { type?: string }).type === "attachLocalFiles");
  expect(attach).toBeTruthy();
  const files = (attach as { files: { name: string; mime: string; dataUrl: string }[] }).files;
  expect(files).toHaveLength(1);
  expect(files[0]!.name).toMatch(/^pasted-text-\d+\.txt$/);
  expect(files[0]!.mime).toBe("text/plain");
  const b64 = files[0]!.dataUrl.replace(/^data:text\/plain;base64,/, "");
  expect(atob(b64)).toBe(large);

  // Short text is left alone – the default paste (typing into the input).
  posts.length = 0;
  const evSmall = paste("hello");
  expect(evSmall.defaultPrevented).toBe(false);
  await new Promise((r) => setTimeout(r, 10));
  expect(posts.filter((p) => (p as { type?: string }).type === "attachLocalFiles")).toHaveLength(0);
});

it("quoteToBlock: prefixes lines, keeps empty lines, truncates at a line boundary", () => {
  expect(quoteToBlock("a\n\nb")).toBe("> a\n>\n> b");
  expect(quoteToBlock("  x  ")).toBe("> x");
  const long = Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n");
  const block = quoteToBlock(long, 400);
  const lines = block.split("\n");
  expect(lines.every((l) => l === ">" || l.startsWith("> "))).toBe(true);
  expect(lines[lines.length - 1]).toBe("> …");
  // The quoted content itself respects the cap (prefixes add their own bytes).
  const content = lines.map((l) => l.replace(/^> ?/, "")).join("\n");
  expect(content.length).toBeLessThanOrEqual(403);
});

function dispatchChatState(messages: unknown[]): void {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_r",
        busy: false,
        attachments: [],
        permissions: [],
        questions: [],
        model: null,
        models: [],
        permissionMode: "ask",
        messages
      }
    })
  );
}

it("reply: message button shows the quote bar; the prompt carries the blockquote", async () => {
  vi.resetModules();
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  posts.length = 0;
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app")!;
  dispatchChatState([
    { id: "u1", sessionID: "ses_r", role: "user", timestamp: 1, text: "do the thing" },
    {
      id: "a1",
      sessionID: "ses_r",
      role: "assistant",
      timestamp: 2,
      parts: [{ id: "p1", kind: "text", text: "The thing is done.\nIt worked." }]
    }
  ]);
  await new Promise((r) => setTimeout(r, 10));

  const msgs = Array.from(app.querySelectorAll<HTMLElement>(".msg"));
  const last = msgs[msgs.length - 1]!;
  expect(last.classList.contains("assistant")).toBe(true);
  const replyBtn = Array.from(last.querySelectorAll<HTMLButtonElement>(".msg-actions button")).find(
    (b) => b.getAttribute("aria-label") === "Reply to message"
  )!;
  expect(replyBtn).toBeTruthy();
  replyBtn.click();

  const bar = app.querySelector<HTMLElement>(".reply-hint")!;
  expect(bar.hidden).toBe(false);
  expect(bar.textContent).toContain("Replying to OpenCode");
  expect(bar.textContent).toContain("The thing is done");

  // Cancelling via the x button clears the quote.
  bar.querySelector<HTMLButtonElement>(".icon-btn")!.click();
  expect(bar.hidden).toBe(true);

  // Reply again, type and send: the sent text carries the quote block.
  replyBtn.click();
  const input = app.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
  input.value = "and then?";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  app.querySelector<HTMLButtonElement>(".send-btn")!.click();

  const sent = posts.find((p) => (p as { type?: string }).type === "send") as
    | {
        text: string;
        attachments: unknown[];
      }
    | undefined;
  expect(sent).toBeTruthy();
  expect(sent!.text).toBe("Replying to OpenCode:\n> The thing is done.\n> It worked.\n\nand then?");
  expect(sent!.attachments).toEqual([]);
  expect(bar.hidden).toBe(true); // cleared after sending
});

it("reply: a text selection shows the floating button and quotes the selection", async () => {
  vi.resetModules();
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  posts.length = 0;
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app")!;
  dispatchChatState([
    {
      id: "a1",
      sessionID: "ses_r",
      role: "assistant",
      timestamp: 2,
      parts: [{ id: "p1", kind: "text", text: "hello world selection" }]
    }
  ]);
  await new Promise((r) => setTimeout(r, 10));

  const p = app.querySelector(".msg.assistant .md p")!;
  const range = document.createRange();
  range.setStart(p.firstChild!, 6);
  range.setEnd(p.firstChild!, 11);
  // jsdom has no layout: give the anchor rect manually.
  range.getBoundingClientRect = () => ({
    top: 120,
    left: 40,
    right: 100,
    bottom: 134,
    width: 60,
    height: 14,
    x: 40,
    y: 120,
    toJSON: () => undefined
  });
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  app.querySelector(".msg.assistant")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

  const btn = app.querySelector<HTMLButtonElement>(".sel-reply-btn")!;
  expect(btn.hidden).toBe(false);
  btn.click();

  const bar = app.querySelector<HTMLElement>(".reply-hint")!;
  expect(bar.hidden).toBe(false);
  expect(bar.textContent).toContain("Replying to OpenCode");

  const input = app.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
  input.value = "why?";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  app.querySelector<HTMLButtonElement>(".send-btn")!.click();

  const sent = posts.find((p) => (p as { type?: string }).type === "send") as
    | {
        text: string;
      }
    | undefined;
  expect(sent).toBeTruthy();
  expect(sent!.text).toBe("Replying to OpenCode:\n> world\n\nwhy?");
  expect(bar.hidden).toBe(true);
});

it("suggested follow-up prompt: shows as placeholder, Tab accepts, Esc dismisses", async () => {
  vi.resetModules();
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  posts.length = 0;
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app")!;
  const input = app.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
  expect(input).toBeTruthy();

  // Bind the webview to a session (so `key()` matches the suggestion's target).
  dispatchChatState([]);
  await new Promise((r) => setTimeout(r, 10));
  const base = "Ask OpenCode… (/ for commands)";
  expect(input.placeholder).toBe(base);
  expect(input.classList.contains("chat-input--suggestion")).toBe(false);

  // The extension delivers a suggestion for this session.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "suggestion", sessionID: "ses_r", text: "Run the tests" }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(input.placeholder).toBe("↹ Run the tests");
  expect(input.title).toBe("Suggested next prompt – Tab fills the input, Esc dismisses");
  expect(input.classList.contains("chat-input--suggestion")).toBe(true);
  // … but the field itself stays empty (it is only a placeholder/draft).
  expect(input.value).toBe("");

  // A suggestion for another session is ignored.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "suggestion", sessionID: "ses_other", text: "Nope" }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(input.placeholder).toBe("↹ Run the tests");

  // Typing dismisses the styled placeholder (the user is composing now).
  input.value = "x";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(input.classList.contains("chat-input--suggestion")).toBe(false);
  expect(input.placeholder).toBe(base);

  // Re-deliver and accept with Tab: the suggestion becomes the draft text.
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "suggestion", sessionID: "ses_r", text: "Run the tests" }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const tabEvt = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  input.dispatchEvent(tabEvt);
  expect(tabEvt.defaultPrevented).toBe(true);
  expect(input.value).toBe("Run the tests");
  expect(input.classList.contains("chat-input--suggestion")).toBe(false);
  expect(input.placeholder).toBe(base);

  // Re-deliver and dismiss with Esc: nothing is filled in.
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "suggestion", sessionID: "ses_r", text: "Run the tests" }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const escEvt = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  input.dispatchEvent(escEvt);
  expect(escEvt.defaultPrevented).toBe(true);
  expect(input.value).toBe("");
  expect(input.classList.contains("chat-input--suggestion")).toBe(false);
  expect(input.placeholder).toBe(base);
});

it("scheduled prompts: header badge, list actions, form → createAutomation", async () => {
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  send({
    type: "chatState",
    sessionID: "ses_auto",
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask",
    messages: []
  });
  await new Promise((r) => setTimeout(r, 10));
  const item = (over: Record<string, unknown>) => ({
    id: "aut_1",
    name: "Daily tests",
    projectID: "p",
    sessionID: "ses_auto",
    directory: "/w",
    trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Berlin" },
    tz: "Europe/Berlin",
    action: { type: "prompt", prompt: "Run the tests" },
    status: "active",
    nextDueAt: Date.now() + 3_600_000,
    runCount: 2,
    lastRunAt: Date.now() - 60_000,
    lastOutcome: "fired",
    lastOutput: "ok",
    created: 2,
    ...over
  });
  const items = [
    item({}),
    item({
      id: "aut_2",
      name: "Nightly lint",
      sessionID: "ses_other",
      sessionTitle: "Lint chat",
      trigger: { type: "every", every: "2 hours" },
      action: { type: "shell", command: "npm run lint" },
      status: "paused",
      created: 1
    })
  ];

  // Badge: one active schedule in this chat.
  send({ type: "automations", items, agents: ["explore"] });
  await new Promise((r) => setTimeout(r, 10));
  const badge = document.querySelector<HTMLElement>(".auto-btn .auto-badge")!;
  expect(badge.hidden).toBe(false);
  expect(badge.textContent).toBe("1");

  // Header button opens the modal and asks for a fresh list.
  posts.length = 0;
  document.querySelector<HTMLButtonElement>(".auto-btn")!.click();
  const modal = document.querySelector<HTMLElement>(".auto-modal")!;
  expect(modal).not.toBeNull();
  expect(posts).toContainEqual({ type: "listAutomations" });
  // Default scope "this chat": only the chat's own schedule.
  expect(modal.querySelectorAll(".auto-item").length).toBe(1);
  const row = modal.querySelector<HTMLElement>('.auto-item[data-id="aut_1"]')!;
  expect(row.classList.contains("active")).toBe(true);
  expect(row.querySelector(".auto-when")?.textContent).toContain("09:00");
  expect(row.querySelector(".auto-prompt")?.textContent).toBe("Run the tests");
  expect(row.querySelector(".auto-output-pre")?.textContent).toBe("ok");
  // Project scope shows both, the other chat's with its title.
  const segBtns = modal.querySelectorAll<HTMLButtonElement>(".auto-scope .cm-seg-btn");
  segBtns[1]!.click();
  expect(modal.querySelectorAll(".auto-item").length).toBe(2);
  const other = modal.querySelector<HTMLElement>('.auto-item[data-id="aut_2"]')!;
  expect(other.classList.contains("paused")).toBe(true);
  expect(other.querySelector(".auto-cmd")?.textContent).toBe("npm run lint");
  expect(other.textContent).toContain("Lint chat");

  // Resume (paused) and delete (needs a second press).
  posts.length = 0;
  const tools = (r: HTMLElement) =>
    Array.from(r.querySelectorAll<HTMLButtonElement>(".auto-tools button"));
  const byLabel = (r: HTMLElement, label: string) =>
    r.querySelector<HTMLButtonElement>(`.auto-tools button[aria-label="${label}"]`)!;
  byLabel(other, "Resume").click();
  expect(posts).toContainEqual({ type: "automationAction", id: "aut_2", op: "resume" });
  const del = tools(modal.querySelector<HTMLElement>('.auto-item[data-id="aut_2"]')!).at(-1)!;
  del.click();
  expect(posts).not.toContainEqual({ type: "automationAction", id: "aut_2", op: "delete" });
  modal.querySelector<HTMLButtonElement>(".auto-delete-confirm")!.click();
  expect(posts).toContainEqual({ type: "automationAction", id: "aut_2", op: "delete" });
  // Open the other chat.
  posts.length = 0;
  const open = byLabel(
    modal.querySelector<HTMLElement>('.auto-item[data-id="aut_2"]')!,
    "Open chat"
  );
  open.click();
  expect(posts).toContainEqual({ type: "switchSession", sessionID: "ses_other" });
  expect(document.querySelector(".auto-modal")).toBeNull();

  // Send menu "Schedule…" opens the form prefilled with the composer text.
  const input = document.querySelector<HTMLTextAreaElement>(".chat-input")!;
  input.value = "Run the test suite every morning";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  document.querySelector<HTMLButtonElement>('.send-menu-item[data-delivery="schedule"]')!.click();
  const form = document.querySelector<HTMLFormElement>(".auto-modal .auto-form")!;
  expect(form).not.toBeNull();
  expect(form.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(
    "Run the test suite every morning"
  );
  const nameInput = form.querySelector<HTMLInputElement>(".auto-field input.cm-input")!;
  expect(nameInput.value).toBe("Run the test suite every morning");
  // Subagent targets come from the list message.
  const target = form.querySelector<HTMLSelectElement>(".auto-agent-select")!;
  expect(Array.from(target.options).map((o) => o.value)).toEqual(["", "explore"]);

  // When: repeat every 2 hours.
  const whenSeg = form.querySelectorAll<HTMLElement>(".auto-when-box .cm-seg-btn");
  whenSeg[1]!.click();
  const n = form.querySelector<HTMLInputElement>(".auto-number")!;
  n.value = "2";
  n.dispatchEvent(new Event("input"));
  expect(form.querySelector(".auto-summary")?.classList.contains("muted")).toBe(false);
  posts.length = 0;
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  const created = posts.find((p) => (p as { type: string }).type === "createAutomation") as {
    draft: Record<string, unknown>;
  };
  expect(created.draft).toMatchObject({
    name: "Run the test suite every morning",
    trigger: { type: "every", every: "2 hours" },
    action: { type: "prompt", prompt: "Run the test suite every morning" }
  });
  expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);

  // Server error: shown in the form, button usable again.
  send({ type: "automationCreated", ok: false, error: "every must be at least 1 minute" });
  expect(form.querySelector(".auto-form-error")?.textContent).toBe(
    "every must be at least 1 minute"
  );
  expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);

  // Success: back to the list, composer consumed.
  send({ type: "automationCreated", ok: true });
  expect(document.querySelector(".auto-modal .auto-form")).toBeNull();
  expect(document.querySelector(".auto-modal .auto-list")).not.toBeNull();
  expect(input.value).toBe("");

  // A one-shot in the past is refused in the form (nothing posted).
  document.querySelector<HTMLButtonElement>(".auto-head-actions .cm-btn.primary")!.click();
  const form2 = document.querySelector<HTMLFormElement>(".auto-modal .auto-form")!;
  const ta = form2.querySelector<HTMLTextAreaElement>("textarea")!;
  ta.value = "Remind me";
  ta.dispatchEvent(new Event("input"));
  const at = form2.querySelector<HTMLInputElement>(".auto-datetime")!;
  at.value = "2020-01-01T09:00";
  at.dispatchEvent(new Event("input"));
  posts.length = 0;
  form2.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(posts.some((p) => (p as { type: string }).type === "createAutomation")).toBe(false);
  expect(form2.querySelector<HTMLElement>(".auto-form-error")!.hidden).toBe(false);

  // Esc closes.
  form2.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  document
    .querySelector(".auto-modal")
    ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.querySelector(".auto-modal")).toBeNull();
});

it("automation tool card: create shows when/what, other ops a row, Manage opens the modal", async () => {
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const tool = (id: string, status: string, automation: unknown) => ({
    id,
    kind: "tool",
    toolName: "automation_create",
    toolStatus: status,
    automation
  });
  send({
    type: "chatState",
    sessionID: "ses_ac",
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask",
    messages: [
      {
        id: "a1",
        sessionID: "ses_ac",
        role: "assistant",
        timestamp: 1,
        parts: [
          tool("t1", "success", {
            op: "create",
            name: "Daily tests",
            trigger: { type: "cron", cron: "0 9 * * 1-5" },
            action: { type: "prompt", prompt: "Run the tests" },
            expires: "in 7 days"
          }),
          tool("t2", "error", { op: "pause", id: "aut_9" })
        ]
      }
    ]
  });
  await new Promise((r) => setTimeout(r, 10));
  const card = document.querySelector<HTMLElement>(".auto-call")!;
  expect(card).not.toBeNull();
  expect(card.textContent).toContain("Daily tests");
  expect(card.querySelector(".auto-when")!.textContent).toContain("Weekdays at 09:00");
  expect(card.querySelector(".auto-what")!.textContent).toContain("Run the tests");
  const row = document.querySelector<HTMLElement>(".auto-call-row")!;
  expect(row.querySelector(".auto-call-id")!.textContent).toBe("aut_9");
  card.querySelector<HTMLButtonElement>("button")!.click();
  await new Promise((r) => setTimeout(r, 10));
  expect(document.querySelector(".auto-modal")).not.toBeNull();
  document
    .querySelector(".auto-modal")
    ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
});

it("scheduled prompts: run now, edit (prefilled, save = update), insert output, warnings, badge", async () => {
  const send = (data: unknown): void => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  };
  send({
    type: "chatState",
    sessionID: "ses_ed",
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask",
    messages: [
      {
        id: "msg_aut_1_3",
        sessionID: "ses_ed",
        role: "user",
        timestamp: 1,
        text: "Run the tests",
        scheduled: { id: "aut_1", name: "Daily tests", run: 3, late: true }
      }
    ]
  });
  await new Promise((r) => setTimeout(r, 10));
  const badge = document.querySelector<HTMLElement>(".msg-scheduled")!;
  expect(badge.textContent).toContain("Daily tests");
  expect(badge.classList.contains("late")).toBe(true);
  expect(badge.title).toContain("run 3");

  const items = [
    {
      id: "aut_1",
      name: "Daily tests",
      projectID: "p",
      sessionID: "ses_ed",
      directory: "/w",
      trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Berlin" },
      tz: "Europe/Berlin",
      action: { type: "prompt", prompt: "Run the tests", subagent: "explore" },
      status: "active",
      expires: Date.now() + 3 * 86_400_000,
      runCount: 3,
      created: 2
    },
    {
      id: "aut_2",
      name: "Lint",
      projectID: "p",
      sessionID: "ses_ed",
      directory: "/w",
      trigger: { type: "every", every: "2 hours" },
      tz: "Europe/Berlin",
      action: { type: "shell", command: "npm run lint" },
      status: "active",
      runCount: 1,
      lastOutcome: "failed",
      lastOutput: "error: x is unused\n",
      created: 1
    }
  ];
  // The badge opens the list.
  badge.click();
  send({ type: "automations", items, agents: ["explore"], serverLifetime: "window" });
  const modal = document.querySelector<HTMLElement>(".auto-modal")!;
  expect(modal.querySelector(".auto-banner.warn")?.textContent).toContain("stops with it");
  const row = (id: string) => modal.querySelector<HTMLElement>(`.auto-item[data-id="${id}"]`)!;
  const btn = (id: string, label: string) =>
    row(id).querySelector<HTMLButtonElement>(`.auto-tools button[aria-label="${label}"]`)!;

  // Insert the failed command's output into the composer.
  row("aut_2").querySelector<HTMLButtonElement>(".auto-insert")!.click();
  expect(document.querySelector(".auto-modal")).toBeNull();
  const input = document.querySelector<HTMLTextAreaElement>(".chat-input")!;
  expect(input.value).toContain("Output of the scheduled command “Lint” (failed):");
  expect(input.value).toContain("```\nerror: x is unused\n```");

  // Run now: posts and closes.
  badge.click();
  send({ type: "automations", items, agents: ["explore"] });
  posts.length = 0;
  btn("aut_2", "Run now").click();
  expect(posts).toContainEqual({ type: "automationAction", id: "aut_2", op: "run" });
  expect(document.querySelector(".auto-modal")).toBeNull();

  // Edit: the form comes prefilled; saving sends updateAutomation.
  badge.click();
  send({ type: "automations", items, agents: ["explore"] });
  btn("aut_1", "Edit").click();
  const form = document.querySelector<HTMLFormElement>(".auto-modal .auto-form")!;
  expect(document.querySelector(".auto-modal .auto-title")?.textContent).toContain(
    "Edit scheduled prompt"
  );
  expect(form.querySelector<HTMLInputElement>(".auto-field input.cm-input")!.value).toBe(
    "Daily tests"
  );
  expect(form.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Run the tests");
  expect(form.querySelector<HTMLSelectElement>(".auto-agent-select")!.value).toBe("explore");
  expect(form.querySelector<HTMLInputElement>(".auto-mono")!.value).toBe("0 9 * * 1-5");
  expect(form.querySelector<HTMLSelectElement>(".auto-tz-select")!.value).toBe("Europe/Berlin");
  const selects = form.querySelectorAll<HTMLSelectElement>(".auto-when-box select");
  const ends = selects[selects.length - 1]!;
  expect(ends.value).toBe("keep");
  expect(form.textContent).toContain("run count starts again at 0");
  expect(form.querySelector<HTMLElement>(".auto-warn")!.hidden).toBe(true);
  // Every 5 minutes: cost warning.
  const cron = form.querySelector<HTMLInputElement>(".auto-mono")!;
  cron.value = "*/5 * * * *";
  cron.dispatchEvent(new Event("input"));
  expect(form.querySelector<HTMLElement>(".auto-warn")!.hidden).toBe(false);
  expect(form.querySelector(".auto-warn")!.textContent).toContain("every 5 min");
  posts.length = 0;
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  const upd = posts.find((p) => (p as { type: string }).type === "updateAutomation") as {
    id: string;
    draft: { trigger: { cron: string; tz: string }; expires?: string; action: unknown };
  };
  expect(upd.id).toBe("aut_1");
  expect(upd.draft.trigger).toEqual({ type: "cron", cron: "*/5 * * * *", tz: "Europe/Berlin" });
  expect(upd.draft.expires).toMatch(/^in \d+ hours$/);
  expect(upd.draft.action).toEqual({
    type: "prompt",
    prompt: "Run the tests",
    subagent: "explore"
  });
  expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')!.textContent).toBe(
    "Saving…"
  );
  send({ type: "automationCreated", ok: true });
  expect(document.querySelector(".auto-modal .auto-list")).not.toBeNull();
  document
    .querySelector(".auto-modal")
    ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
});
