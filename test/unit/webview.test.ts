// @vitest-environment jsdom
/**
 * Webview-Smoke-Test: führt den echten Einstiegspunkt (webview.ts) gegen
 * einen Mock der ECHTEN VS-Code-Webview-API aus – bewusst nur mit
 * postMessage/getState/setState, denn genau das liefert
 * window.acquireVsCodeApi(). Nachrichten von der Extension kommen als
 * DOM-`message`-Events auf window.
 *
 * Der Test hätte den 0.2.x-Bug gefangen, bei dem die App beim Start
 * abstürzte (api.onDidReceiveMessage existiert nicht auf der
 * Webview-Seite) und das UI ewig beim Platzhalter „Verbinde mit dem
 * OpenCode-Server…“ hängen blieb.
 */
import { expect, it, vi } from "vitest";
import { GAUGE_CIRCUMFERENCE } from "../../src/webview/render";

const posts: unknown[] = [];

/** Echte Form von acquireVsCodeApi(): KEIN onDidReceiveMessage. */
function installVsCodeApi(): void {
  (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
    postMessage: (m: unknown) => posts.push(m),
    getState: () => null,
    setState: () => undefined
  });
}

it("Webview-App startet mit der echten VS-Code-API und verarbeitet Nachrichten", async () => {
  installVsCodeApi();
  document.body.innerHTML = '<div id="root"></div>';

  // Szenario: persisches System (Browsersprache fa-IR) mit linksläufigem
  // VS Code (kein data-ui-language) → die Oberfläche bleibt LTR.
  vi.stubGlobal("navigator", {
    ...navigator,
    language: "fa-IR",
    languages: ["fa-IR"]
  });

  // Szenario: deutschsprachiges VS Code – die Extension setzt
  // data-locale="de" im HTML (Basis-Sprache de → Deutsch, sonst en).
  document.documentElement.setAttribute("data-locale", "de");

  // main() läuft beim Import; stimmt die API-Form nicht (alter Bug:
  // onDidReceiveMessage is not a function), wird der Import abgelehnt.
  await import("../../src/webview/webview");
  vi.unstubAllGlobals();

  // Die App hat sich bereit gemeldet und zeigt im Ausgangszustand
  // („connecting“) den Verbindungs-Platzhalter.
  expect(posts.some((p) => (p as { type?: string })?.type === "ready")).toBe(true);
  expect(document.body.textContent).toContain("Verbinde mit dem OpenCode-Server…");

  // Fallback ohne dir-Attribut: LTR – trotz fa-IR-Browsersprache,
  // weil das (linksläufige) VS Code das dir-Entscheidende ist.
  expect(document.documentElement.getAttribute("dir")).toBe("ltr");
  expect(document.documentElement.getAttribute("lang")).toBe("de");

  // Die Extension meldet den verbundenen Status als DOM-Message-Event.
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "connection", status: "connected" } })
  );
  await new Promise((r) => setTimeout(r, 10));

  // Der Platzhalter muss verschwinden, sobald der Status aktualisiert ist.
  expect(document.body.textContent).not.toContain("Verbinde mit dem OpenCode-Server…");
});

it("ein vom Extension-Host gesetztes dir-Attribut wird beibehalten (z. B. RTL)", async () => {
  // Der Extension-Host legt dir im HTML an; die App darf es nicht
  // überschreiben, selbst wenn die Browsersprache linksläufig ist.
  vi.resetModules();
  document.documentElement.setAttribute("dir", "rtl");
  await import("../../src/webview/webview");
  expect(document.documentElement.getAttribute("dir")).toBe("rtl");
});

it("auto: eine rechtsläufige VS-Code-Sprache (data-Attribut) führt zu RTL", async () => {
  // Ohne dir-Attribut (auto-Modus), aber mit VS-Code-Sprache "fa"
  // übergibt die Extension data-ui-language → die Webview wählt RTL.
  vi.resetModules();
  document.documentElement.removeAttribute("dir");
  document.documentElement.setAttribute("data-ui-language", "fa");
  await import("../../src/webview/webview");
  expect(document.documentElement.getAttribute("dir")).toBe("rtl");
});

it("Chat-Tab schließt mit der Mitteltaste (auxclick)", async () => {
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

it("Auswahl eines Chats in der Chat-Liste schließt die Liste wieder", async () => {
  vi.resetModules();
  // Alle früheren App-Instanzen aus dem DOM entfernen – der Test spricht
  // nur mit der aktuellen Instanz.
  document.getElementById("root")?.replaceChildren();
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app");
  expect(app).not.toBeNull();
  const panel = app!.querySelector(".session-panel") as HTMLElement;
  const toggle = app!.querySelector(
    'button[aria-label="Chat-Liste anzeigen/ausblenden"]'
  ) as HTMLElement;

  // Chat-Liste mit zwei Sessions befüllen.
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

  // Liste öffnen und einen anderen Chat auswählen.
  toggle.click();
  expect(panel.hidden).toBe(false);
  const before = posts.length;
  const row = Array.from(app!.querySelectorAll(".session-row")).find(
    (r) => r.querySelector(".session-title")?.textContent === "Chat B"
  ) as HTMLElement;
  row.click();

  // Die Liste muss sich von selbst geschlossen haben …
  expect(panel.hidden).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  // …und die gewählte Session an die Extension gemeldet worden sein.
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

it("Einstellungen-Menü: Zahnrad öffnet, Eintrag schickt die Nachricht", async () => {
  vi.resetModules();
  // Alle früheren App-Instanzen aus dem DOM entfernen – der Test spricht
  // nur mit der aktuellen Instanz.
  document.getElementById("root")?.replaceChildren();
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app");
  expect(app).not.toBeNull();
  const gear = app!.querySelector('button[aria-label="Einstellungen"]') as HTMLElement;
  const menu = app!.querySelector(".settings-menu") as HTMLElement;
  expect(gear).toBeTruthy();
  expect(menu).toBeTruthy();
  expect(menu.hidden).toBe(true);

  // Das Menü ist im Ausgangszustand geschlossen.
  gear.click();
  expect(menu.hidden).toBe(false);
  expect(gear.getAttribute("aria-expanded")).toBe("true");

  // Escape schließt das Menü wieder (Fokus liegt auf dem Zahnrad).
  gear.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(menu.hidden).toBe(true);
  expect(gear.getAttribute("aria-expanded")).toBe("false");

  // Er öffnen und den ersten Eintrag wählen ("Lokalen Server neu starten"
  // = der frühere Reload-Button): das Menü schließt und die Nachricht
  // wandert an die Extension.
  gear.click();
  const before = posts.length;
  const items = Array.from(menu.querySelectorAll<HTMLElement>(".settings-item"));
  // Skills, Agenten, MCP-Server, Aufgabenliste, dann die Server-Einträge.
  expect(items.length).toBe(8);
  // Aufgabenliste bleibt verborgen, bis die Extension ihren Zustand meldet.
  expect(items[3]!.hidden).toBe(true);
  items[4]!.click();
  expect(menu.hidden).toBe(true);
  expect(posts.slice(before).some((p) => (p as { type?: string })?.type === "restartServer")).toBe(
    true
  );

  // Zustand „aus“ → sichtbar, nicht angehakt; Klick schaltet ein.
  window.dispatchEvent(new MessageEvent("message", { data: { type: "features", todo: false } }));
  await new Promise((r) => setTimeout(r, 10));
  expect(items[3]!.hidden).toBe(false);
  expect(items[3]!.getAttribute("aria-checked")).toBe("false");
  gear.click();
  items[3]!.click();
  expect(posts).toContainEqual({ type: "setTodo", enabled: true });
});

it("Modell-Pill: Menü mit Beschreibung, Häkchen und Denk-Stufen-Punkten", async () => {
  vi.resetModules();
  // jsdom kennt kein scrollIntoView – die App schiebt die hervorgehobene
  // Zeile des Modell-Menüs damit ins Sichtfeld.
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

  // Die Extension meldet zwei Modelle mit Metadaten und eine Auswahl.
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

  // Menü öffnen: Standard-Eintrag plus beide Modelle mit Beschreibung.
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
  // GPT ist gewählt → Häkchen; der Standard-Eintrag nicht.
  expect(gpt.querySelector("svg")).toBeTruthy();
  expect(items[0]!.querySelector("svg")).toBeNull();

  // Der Highlight-Cursor folgt der Maus (QuickPick-Verhalten), das Häkchen
  // bleibt beim gewählten Modell – die beiden Konzepte müssen nicht
  // zusammenfallen, dürfen aber nie widersprüchlich aussehen.
  gpt.dispatchEvent(new MouseEvent("mouseenter"));
  expect(
    menu.querySelector(".model-item.active")?.querySelector(".model-item-name")?.textContent
  ).toBe("GPT");
  items[0]!.dispatchEvent(new MouseEvent("mouseenter"));
  expect(
    menu.querySelector(".model-item.active")?.querySelector(".model-item-name")?.textContent
  ).toBe("Default (recommended)");
  expect(items[1]!.querySelector("svg")).toBeTruthy();

  // Regression (0.4.2): der Hover-Update darf NICHT neu rendern – dieselben
  // DOM-Knoten müssen bleiben, sonst lösen replaceChildren() + scrollIntoView
  // unter stillstehendem Cursor endlose Enter/Render-Zyklen beim Wheel-Scrollen
  // aus (die Liste lässt sich nicht scrollen, "hängt").
  const nodesAfterHover = Array.from(menu.querySelectorAll<HTMLElement>(".model-item"));
  nodesAfterHover.forEach((n, i) => expect(n).toBe(items[i]));

  // Qwen per mousedown wählen (Fokus bleibt auf der Pill) → selectModel.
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

  // Die Extension bestätigt die Auswahl → Menü mit Punkt-Regler:
  // ohne Variante ist nur der Standard-Punkt gefüllt.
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

  // Variante "fast" per Punkt wählen → selectModel mit variant.
  const beforeDot = posts.length;
  dots[1]!.click();
  const variantPost = posts
    .slice(beforeDot)
    .map((p) => p as { type?: string; model?: { id?: string; variant?: string } })
    .find((p) => p.type === "selectModel");
  expect(variantPost?.model?.id).toBe("qwen");
  expect(variantPost?.model?.variant).toBe("fast");

  // Rückmeldung mit Variante → beide Punkte gefüllt, Pill zeigt die Stufe.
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

  // Zurück auf Standard (erster Punkt) → selectModel ohne variant.
  const beforeReset = posts.length;
  dots[0]!.click();
  const resetPost = posts
    .slice(beforeReset)
    .map((p) => p as { type?: string; model?: { id?: string; variant?: string } })
    .find((p) => p.type === "selectModel");
  expect(resetPost?.model?.id).toBe("qwen");
  expect(resetPost?.model?.variant).toBeUndefined();
});

it("Modus-Pill: Menü mit drei Modi plus Plan, Beschreibung und Häkchen", async () => {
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
  // Default-Modus ist "Ask".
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

  // Menü öffnen: die drei Modi plus Plan als vierter Eintrag.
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
  // "Auto" ist gewählt → Häkchen; "Ask" und "Plan" nicht.
  expect(items[1]!.querySelector("svg")).toBeTruthy();
  expect(items[0]!.querySelector("svg")).toBeNull();
  expect(items[3]!.querySelector("svg")).toBeNull();

  // Hover: Highlight-Cursor folgt der Maus …
  items[0]!.dispatchEvent(new MouseEvent("mouseenter"));
  expect(
    menu.querySelector(".mode-item.active")?.querySelector(".mode-item-name")?.textContent
  ).toBe("Ask");
  // … und das Häkchen bleibt beim gewählten Modus.
  expect(items[1]!.querySelector("svg")).toBeTruthy();

  // Regression (0.4.2): der Hover-Update darf NICHT neu rendern – dieselben
  // DOM-Knoten müssen bestehen bleiben (sonst hängt das Wheel-Scrollen).
  const nodesAfterHover = Array.from(menu.querySelectorAll<HTMLElement>(".mode-item"));
  nodesAfterHover.forEach((n, i) => expect(n).toBe(items[i]));

  // "Bypass" per mousedown wählen → setPermissionMode an die Extension.
  const before = posts.length;
  items[2]!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(true);
  const post = posts
    .slice(before)
    .map((p) => p as { type?: string; mode?: string })
    .find((p) => p.type === "setPermissionMode");
  expect(post?.mode).toBe("bypass");

  // Bestätigung der Extension (voller chatState) → Pill zeigt den neuen Modus.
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

  // Plan per mousedown wählen → enterPlan an die Extension.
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

  // Ohne Session (leerer Chat) ist Plan ebenfalls wählbar – die Wahl gilt
  // für die nächste Session (enterPlan, nicht deaktiviert).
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

it('"/"-Button öffnet das Befehlsmenü ohne getipptes /', async () => {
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
          { name: "init", description: "Initialisiert das Projekt." },
          { name: "review" },
          { name: "status" }
        ]
      }
    })
  );
  await new Promise((r) => setTimeout(r, 10));

  const names = (): string[] =>
    Array.from(menu.querySelectorAll(".slash-name")).map((n) => n.textContent ?? "");

  // Der Button öffnet das Menü bei leerem Feld – alle Befehle werden
  // gelistet (gezwungener Modus, kein "/" nötig).
  const btn = app!.querySelector('button[aria-label="Open command menu"]');
  expect(btn).toBeTruthy();
  btn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(false);
  expect(names()).toEqual(["/init", "/review", "/status", "Manage skills…"]);

  // Zweiter Klick schließt das Menü (Toggle) – und dritter öffnet es
  // wieder.
  btn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(true);
  btn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(false);
  expect(names()).toEqual(["/init", "/review", "/status", "Manage skills…"]);

  // Tippen filtert den Inhalt ohne führendes "/" als Präfix …
  input!.value = "re";
  input!.dispatchEvent(new Event("input", { bubbles: true }));
  expect(menu.hidden).toBe(false);
  expect(names()).toEqual(["/review"]);

  // … und mousedown wählt: "/review " im Feld, Menü zu.
  menu
    .querySelector(".slash-item")!
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(menu.hidden).toBe(true);
  expect(input!.value).toBe("/review ");

  // Klassisches Verhalten bleibt: ein getipptes "/" am Feldanfang öffnet
  // das Menü weiterhin (Präfixfilter wie zuvor).
  input!.value = "/in";
  input!.dispatchEvent(new Event("input", { bubbles: true }));
  expect(menu.hidden).toBe(false);
  expect(names()).toEqual(["/init"]);
});

it("Skills im /-Menü: Auswahl hängt Skill-Chip an, Verwaltung öffnet den Katalog", async () => {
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

  // Präfix "rev" trifft Befehl und Skill; der Skill trägt ein Badge.
  input.value = "/rev";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(names()).toEqual(["/review", "/review-pr"]);
  expect(menu.querySelector(".slash-skill .slash-badge")?.textContent).toBe("skill");

  // Auswahl des Skills: Chip-Anfrage an die Extension, getippter Filter weg.
  posts.length = 0;
  menu
    .querySelector(".slash-skill")!
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(posts).toContainEqual({ type: "attachSkill", skillID: "review-pr" });
  expect(input.value).toBe("");
  expect(menu.hidden).toBe(true);

  // "/" allein: Verwaltungs-Eintrag ganz unten → openCatalog.
  input.value = "/";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  posts.length = 0;
  menu
    .querySelector(".slash-manageSkills")!
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(posts).toContainEqual({ type: "openCatalog", what: "skills" });
  // Modal wieder schließen (Esc).
  document
    .querySelector(".cm-dialog")!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect((document.querySelector(".cm-overlay") as HTMLElement).hidden).toBe(true);
  // Der frühere Stecker-Button in der Aktionszeile ist entfallen.
  expect(app!.querySelector('button[aria-label^="MCP servers"]')).toBeNull();
});

it("Klick außerhalb schließt /-Menü und Chat-Liste", async () => {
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
  // Klick ins Eingabefeld lässt das Menü offen …
  down(input);
  expect(menu.hidden).toBe(false);
  // … ein Klick in den Nachrichtenbereich schließt es.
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

it("Verwaltungs-Modal: MCP-Tab mit Status, Aktionen und Hinzufügen", async () => {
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

  // Einstellungen → "MCP servers" öffnet das Modal im MCP-Tab und fordert Daten an.
  posts.length = 0;
  click(app.querySelector(".settings-wrap > button"));
  click(Array.from(app.querySelectorAll(".settings-item"))[2]);
  expect(overlay.hidden).toBe(false);
  expect(posts).toContainEqual({ type: "openCatalog", what: "mcp" });
  expect(overlay.querySelector(".cm-banner")?.textContent).toContain("Loading");

  send({
    what: "mcp",
    hasWorkspace: true,
    presets: ["playwright", "context7"],
    mcp: [
      { name: "playwright", status: "connected", scope: "project", disabled: false },
      { name: "broken", status: "failed", error: "exit 1" }
    ]
  });
  await new Promise((r) => setTimeout(r, 0));
  const rows = Array.from(overlay.querySelectorAll(".cm-row"));
  expect(rows.map((r) => r.querySelector(".cm-name")?.textContent)).toEqual([
    "playwright",
    "broken"
  ]);
  expect(rows[1]!.querySelector(".cm-err-text")?.textContent).toBe("exit 1");

  // Trennen → catalogAction; Entfernen erst nach Bestätigung.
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

  // Hinzufügen: Vorlage Playwright ist vorausgewählt (Name vorbelegt).
  click(byText(overlay, "Add server"));
  const nameInput = overlay.querySelector<HTMLInputElement>('[data-cm="mcp-name"]')!;
  expect(nameInput.value).toBe("playwright");
  // Eigener Befehl ohne Eingabe → Validierungsfehler, nichts gesendet.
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

  // Fortschritt: busy-Banner, Aktions-Buttons gesperrt.
  send({
    what: "mcp",
    hasWorkspace: true,
    busy: "Waiting for fs…",
    mcp: [{ name: "fs", status: "pending", scope: "project" }]
  });
  expect(overlay.querySelector(".cm-banner.busy")?.textContent).toBe("Waiting for fs…");
  expect(buttons(overlay.querySelector(".cm-row")!).every((b) => b.disabled)).toBe(true);

  // Esc schließt.
  overlay
    .querySelector(".cm-dialog")!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(overlay.hidden).toBe(true);
});

it("Verwaltungs-Modal: Skills-Tab – suchen, verwenden, anlegen", async () => {
  const overlay = document.querySelector(".cm-overlay") as HTMLElement;
  const click = (node: Element | null | undefined): void => {
    node!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  };
  const byText = (text: string): HTMLButtonElement | undefined =>
    Array.from(overlay.querySelectorAll<HTMLButtonElement>("button.cm-btn")).find(
      (b) => b.textContent === text
    );

  // Öffnen aus der Befehlspalette (showCatalog).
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
          ]
        }
      }
    })
  );
  const names = (): string[] =>
    Array.from(overlay.querySelectorAll(".cm-row .cm-name")).map((n) => n.textContent ?? "");
  expect(names()).toEqual(["pdf", "OpenCode"]);
  // Eingebaute Skills haben keinen "Datei öffnen"-Button.
  expect(overlay.querySelectorAll('.cm-row button[aria-label="Open SKILL.md"]').length).toBe(1);

  const search = overlay.querySelector<HTMLInputElement>('[data-cm="skill-search"]')!;
  search.value = "pdfs";
  search.dispatchEvent(new Event("input"));
  expect(names()).toEqual(["pdf"]);

  // Verwenden → Skill-Chip anfordern, Modal schließt.
  posts.length = 0;
  click(byText("Use"));
  expect(posts).toContainEqual({ type: "attachSkill", skillID: "pdf" });
  expect(overlay.hidden).toBe(true);

  // Neu anlegen (ohne Workspace: nur "Global" wählbar) – vom Agenten schreiben lassen.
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

it("Subagent-Karte, Ergebnis-Karte, Aufgabenliste und System-Text", async () => {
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
                subagent: { agent: "explore", description: "Logs prüfen", sessionID: CHILD }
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
  expect(card.querySelector(".subagent-desc")?.textContent).toBe("Logs prüfen");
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
  // Aufgabenliste
  const todo = app.querySelector(".todo-card")!;
  expect(todo.querySelector(".todo-count")?.textContent).toBe("1/2");
  expect(todo.querySelectorAll(".todo-item.completed").length).toBe(1);
  // System-Nachricht zeigt ihren Text (früher nur "…").
  expect(app.querySelector('[data-id="y0"] .md')?.textContent).toContain("Hinweis-Text");

  // Ergebnis trifft ein → Karte "fertig", ohne Stop; Ergebnis-Karte erscheint.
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

it("Verwaltungs-Modal: Agenten-Tab – verwenden, ansprechen, anlegen", async () => {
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
          ]
        }
      }
    })
  );
  await new Promise((r) => setTimeout(r, 0));
  const rows = Array.from(overlay.querySelectorAll(".cm-row"));
  expect(rows.map((r) => r.querySelector(".cm-name")?.textContent)).toEqual([
    "build",
    "reviewer",
    "explore"
  ]);
  // Aktiver Agent: Badge, kein "Use"; eigene Datei: Öffnen-Button.
  expect(rows[0]!.querySelector(".cm-badge-active")).not.toBeNull();
  expect(byText(rows[0]!, "Use")).toBeUndefined();
  expect(rows[1]!.querySelector('button[aria-label="Open agent file"]')).not.toBeNull();
  // Subagent ansprechen → @-Chip, Modal zu.
  posts.length = 0;
  click(byText(rows[2]!, "@ Mention"));
  expect(posts).toContainEqual({ type: "attachAgent", name: "explore" });
  expect(overlay.hidden).toBe(true);
  // Primären Agenten verwenden.
  click(app.querySelector(".settings-wrap > button"));
  click(Array.from(app.querySelectorAll(".settings-item"))[1]);
  posts.length = 0;
  click(byText(overlay.querySelectorAll(".cm-row")[1]!, "Use"));
  expect(posts).toContainEqual({
    type: "catalogAction",
    action: { kind: "useAgent", id: "reviewer" }
  });
  // Anlegen (Datei).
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

it("Startbildschirm zeigt das farbige Logo (data-logo), sonst das Chat-Symbol", async () => {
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

it("Chat-Liste: Löschen mit Bestätigung in der Zeile", async () => {
  const app = document.querySelector(".chat-app")!;
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "sessionList",
        sessions: [{ id: "ses_x", title: "Alter Chat", updatedAt: 1 }],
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
  // Erst Bestätigung, noch nichts gesendet; die Zeile öffnet den Chat nicht.
  expect(posts).toEqual([]);
  expect(row.querySelector(".session-confirm-text")?.textContent).toBe(
    "Delete “Alter Chat” permanently?"
  );
  row.click();
  expect(posts).toEqual([]);
  const yes = Array.from(row.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.textContent === "Delete"
  )!;
  yes.click();
  expect(posts).toEqual([{ type: "deleteSession", sessionID: "ses_x" }]);
});

it("Chat-Liste: Umschalter Projekt/Alle und Ordner-Kennzeichen", async () => {
  const app = document.querySelector(".chat-app")!;
  const bar = app.querySelector<HTMLElement>(".session-scope")!;
  const list = (scope: "project" | "all", projectAvailable: boolean): void => {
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
  const [projBtn, allBtn] = Array.from(bar.querySelectorAll<HTMLButtonElement>("button")) as [
    HTMLButtonElement,
    HTMLButtonElement
  ];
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

  // Ohne Workspace-Ordner kein Umschalter.
  list("all", false);
  await new Promise((r) => setTimeout(r, 10));
  expect(bar.hidden).toBe(true);
});

it("Zurückspulen: Button an Nutzernachrichten, Leiste, gedimmte Nachrichten", async () => {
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
  // Ab dem Punkt gedimmt, davor nicht; im gedimmten Bereich kein Rewind-Button.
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

it("ungültige Nachrichten von der Extension werden ignoriert (kein Absturz)", async () => {
  window.dispatchEvent(new MessageEvent("message", { data: { type: "ready" } }));
  window.dispatchEvent(new MessageEvent("message", { data: "quatsch" }));
  window.dispatchEvent(new MessageEvent("message", { data: null }));
  await new Promise((r) => setTimeout(r, 10));
  // Die App läuft weiter und bleibt funktionsfähig: ein gültiges
  // connection-Event aktualisiert den Status weiterhin.
  window.dispatchEvent(
    new MessageEvent("message", { data: { type: "connection", status: "connected" } })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(document.body.textContent).not.toContain("Verbinde mit dem OpenCode-Server…");
});

it("Nutzung: Kontextzeile und Session-Usage-Zeile aus dem chatState", async () => {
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
  // Das Ring-Gauge lebt in der Composer-Aktionszeile (neben den Pills).
  const contextTip = app!.querySelector(".composer-actions .tooltip") as HTMLElement;
  expect(usageRow).not.toBeNull();
  expect(contextTip).not.toBeNull();
  expect(contextTip.parentElement!.classList.contains("composer-actions")).toBe(true);
  // Ohne Session sind beide Anzeigen verborgen.
  expect(usageRow.hidden).toBe(true);
  expect(contextTip.hidden).toBe(true);

  // Kein `usage`-Feld im chatState: das Webview berechnet den
  // Nutzungsstatus selbst aus Nachrichten + Modell-Katalog (src/usage.ts),
  // damit er live mit jedem Schritt aktuell wird.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "chatState",
        sessionID: "ses_1",
        messages: [
          { id: "m1", sessionID: "ses_1", role: "user", timestamp: 5, text: "Hallo", parts: [] },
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
  // Session-Zeile: Token-Summe (kompakt) + Kosten in USD.
  expect(usageRow.textContent).toContain("250k");
  expect(usageRow.textContent).toContain("$1.2345");
  // Usage-Tooltip (Hover): Titel + je Wert eine eigene Zeile.
  const usageTip = usageRow.querySelector(".tooltip-pop .tooltip-content") as HTMLElement;
  expect(usageTip).not.toBeNull();
  expect(usageTip.textContent).toContain("Session usage");
  expect(usageTip.textContent).toContain("Tokens: 250k");
  expect(usageTip.textContent).toContain("Cost: $1.2345");
  expect(usageTip.textContent).toContain("150k of 200k tokens (75%)");

  // Ring-Gauge: bei 75 % → Warn-Farbe, Bogen zu 75 % voll.
  const ring = contextTip.querySelector(".context-ring") as HTMLButtonElement;
  const progress = contextTip.querySelector(".gauge-progress") as SVGCircleElement;
  expect(ring.classList.contains("warn")).toBe(true);
  expect(ring.getAttribute("role")).toBe("meter");
  // (jsdom normalisiert numerische CSS-Werte – Toleranz 1e-3.)
  expect(parseFloat(progress.style.strokeDashoffset)).toBeCloseTo(GAUGE_CIRCUMFERENCE * 0.25, 3);
  // Kontext-Tooltip (Hover): je Wert eine Zeile + Kompaktieren-Button.
  const ctxTip = contextTip.querySelector(".tooltip-pop .tooltip-content") as HTMLElement;
  expect(ctxTip).not.toBeNull();
  expect(ctxTip.textContent).toContain("Context window");
  expect(ctxTip.textContent).toContain("Used: 150k tokens");
  expect(ctxTip.textContent).toContain("Total: 200k tokens");
  expect(ctxTip.textContent).toContain("Load: 75%");
  expect(ctxTip.textContent).toContain("Remaining: 50k tokens");
  // Hover-Intent: das Popup öffnet erst nach ~250 ms Pause des
  // Zeigers (kein Aufleuchten beim Drüberziehen) und schließt
  // sofort beim Verlassen.
  contextTip.dispatchEvent(new MouseEvent("mouseenter"));
  await new Promise((r) => setTimeout(r, 100));
  expect(contextTip.classList.contains("tip-open")).toBe(false);
  await new Promise((r) => setTimeout(r, 300));
  expect(contextTip.classList.contains("tip-open")).toBe(true);
  contextTip.dispatchEvent(new MouseEvent("mouseleave"));
  expect(contextTip.classList.contains("tip-open")).toBe(false);

  // Der Kompaktieren-Button lebt nur im Tooltip und schickt
  // die compactSession-Nachricht.
  const compactBtn = ctxTip.querySelector(".compact-btn") as HTMLButtonElement;
  expect(compactBtn).not.toBeNull();
  expect(contextTip.querySelector(".tooltip-pop")!.contains(compactBtn)).toBe(true);
  posts.length = 0;
  compactBtn.click();
  expect(posts.some((p) => (p as { type?: string })?.type === "compactSession")).toBe(true);

  // Regression (gemeldet: "zeigt erst beim nächsten Prompt"): Nach jedem
  // Schritt erreicht das Webview ein messageUpdated mit neuen
  // Tokens/Kosten – Ring und Usage-Zeile müssen sich OHNE neues
  // chatState aktualisieren.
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
  // Session-Zeile und -Tooltip zeigen die neuen Summen (180k + 100k).
  expect(usageRow.textContent).toContain("280k");
  expect(usageRow.textContent).toContain("$1.5678");
  expect(usageTip.textContent).toContain("Cost: $1.5678");
  // Ring: 180k/200k = 90 % → err-Farbe, Bogen zu 90 % voll.
  expect(ring.classList.contains("err")).toBe(true);
  expect(parseFloat(progress.style.strokeDashoffset)).toBeCloseTo(GAUGE_CIRCUMFERENCE * 0.1, 3);
  // Kontext-Tooltip zeigt den neuen Verbrauch.
  expect(ctxTip.textContent).toContain("Used: 180k tokens");
});

it("Frage-Karte: Tab pro Frage, beantwortete Tabs markiert, senden erst wenn alle beantwortet", async () => {
  vi.resetModules();
  document.documentElement.setAttribute("data-locale", "en");
  document.getElementById("root")?.replaceChildren();
  posts.length = 0;
  await import("../../src/webview/webview");

  const app = document.querySelector(".chat-app")!;
  expect(app).not.toBeNull();

  // Aktive Session setzen, damit questionRequested (Session-Gate) durchgeht.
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

  // Zwei Tabs (Label = Header), Tab 1 aktiv, Antworten-Nummern sichtbar.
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
  // Noch keine Antwort → Sende-Button gesperrt, Fortschritt 0 von 2.
  expect(submit.disabled).toBe(true);
  expect(card.querySelector(".question-progress-text")?.textContent).toBe("Answered 0 of 2");

  // Frage 1 (Single-Select) beantworten: Wire-Wert "r" wird gesammelt.
  const rot = Array.from(panels[0]!.querySelectorAll<HTMLElement>(".option-row")).find(
    (r) => r.querySelector(".qopt-label")?.textContent === "Rot"
  )!;
  rot.click();
  expect(rot.classList.contains("selected")).toBe(true);
  // Tab 1 ist jetzt "beantwortet": Häkchen statt Nummer, Fortschritt 1 von 2.
  expect(tabs[0]!.classList.contains("qtab-done")).toBe(true);
  expect(tabs[0]!.querySelector(".qtab-ind svg")).not.toBeNull();
  expect(submit.disabled).toBe(true);
  expect(card.querySelector(".question-progress-text")?.textContent).toBe("Answered 1 of 2");

  // Zu Tab 2 wechseln: nur Panel 2 sichtbar.
  tabs[1]!.click();
  expect(panels[0]!.hidden).toBe(true);
  expect(panels[1]!.hidden).toBe(false);
  expect(tabs[1]!.classList.contains("qtab-active")).toBe(true);

  // Frage 2 (Mehrfachauswahl): M wählen, wieder abwählen (Tab wieder offen),
  // dann M und L auswählen.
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
  // Alle beantwortet → Sende-Button wird freigegeben.
  expect(submit.disabled).toBe(false);
  expect(card.querySelector(".question-progress-text")?.textContent).toBe("Answered 2 of 2");

  // Senden: Antworten in Fragen-Reihenfolge, Wire-Werte + Option-Labels.
  const before = posts.length;
  submit.click();
  const post = posts
    .slice(before)
    .map((p) => p as { type?: string; requestID?: string; answers?: string[][] })
    .find((p) => p.type === "answerQuestion");
  expect(post?.requestID).toBe("q_1");
  expect(post?.answers).toEqual([["r"], ["M", "L"]]);
  // Die Karte zeigt "Antwort gesendet", bis der Request aufgelöst ist.
  expect(card.querySelector(".card-done")?.textContent).toBe("Response sent");

  // questionResolved entfernt die Karte.
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "questionResolved", sessionID: "ses_q", requestID: "q_1" }
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(app.querySelector(".card.question")).toBeNull();
});

it("Frage-Karte: nur eine Frage → ohne Tab-Leiste, eigene Antwort zählt", async () => {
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
              question: "Wie soll der Chat heißen?",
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
  // Eine einzige Frage: die Tab-Leiste entfällt.
  expect(card.querySelector(".qtabs")).toBeNull();
  const submit = card.querySelector<HTMLButtonElement>(".question-submit")!;
  expect(submit.disabled).toBe(true);

  // Eigene Antwort tippen → die Frage gilt als beantwortet.
  const ci = card.querySelector<HTMLInputElement>(".custom-answer")!;
  ci.value = "Mein Chat";
  ci.dispatchEvent(new Event("input", { bubbles: true }));
  expect(submit.disabled).toBe(false);

  const before = posts.length;
  submit.click();
  const post = posts
    .slice(before)
    .map((p) => p as { type?: string; answers?: string[][] })
    .find((p) => p.type === "answerQuestion");
  expect(post?.answers).toEqual([["Mein Chat"]]);
});

it("Einrichtungs-Banner: fehlende CLI mit Aktionen, Klick schickt setupAction", async () => {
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

  // Verbunden ohne Modelle → Provider-Hinweis statt Verbindungsbanner.
  send({ type: "connection", status: "connected" });
  send({ type: "setupIssue", issue: { kind: "no-models" } });
  await new Promise((r) => setTimeout(r, 10));
  const b2 = document.querySelector(".banner:not([hidden])");
  expect(b2?.textContent).toContain("No AI model available");
  (b2?.querySelector("button") as HTMLButtonElement).click();
  expect(posts).toContainEqual({ type: "setupAction", action: "login" });
});

it("Änderungs-Panel: lädt beim Öffnen, listet Dateien, Klick öffnet den Diff; Subagent abgebrochen", async () => {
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
            subagent: { agent: "general", description: "zählen", sessionID: "ses_kind" }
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

  // Subagent ohne Ergebnis: zunächst „läuft“, nach Server-Status „abgebrochen“.
  const card = (): HTMLElement | null => document.querySelector(".subagent-card");
  expect(card()?.classList.contains("running")).toBe(true);
  send({ type: "subagentStatus", statuses: { ses_kind: "cancelled" } });
  await tick();
  expect(card()?.classList.contains("cancelled")).toBe(true);
  expect(card()?.textContent).toContain("stopped");
  // Kein Stopp mehr, stattdessen „Weiter“ (Kind-Session fortsetzen).
  const ghost = Array.from(card()?.querySelectorAll("button.ghost") ?? []).map(
    (b) => b.textContent
  );
  expect(ghost).toEqual(["Continue"]);

  // Panel öffnen → loadChanges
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

  // Runde endet (busy → idle) bei offenem Panel → erneut laden.
  const before = posts.filter((p) => (p as { type?: string }).type === "loadChanges").length;
  send({ type: "busyChanged", sessionID: "ses_1", busy: true });
  send({ type: "busyChanged", sessionID: "ses_1", busy: false });
  await tick();
  expect(posts.filter((p) => (p as { type?: string }).type === "loadChanges").length).toBe(
    before + 1
  );
});

it("Tool-Zeile einer Änderung: +/− in der Kopfzeile, farbiger Diff, „Diff öffnen“", async () => {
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

it("Lange Chats: nur die letzten 80 Nachrichten im DOM, „Frühere“ lädt nach, busy baut nichts neu", async () => {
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
    text: `Nachricht ${i}`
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

  // Busy-Wechsel: dieselben DOM-Knoten (kein Neuaufbau), „Neu erzeugen“
  // verschwindet an der letzten Antwort und kommt danach zurück.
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

it("Suche im Chat: Strg+F/Icon, Treffer markieren, Enter springt, alte Nachrichten werden nachgeladen", async () => {
  vi.resetModules();
  installVsCodeApi();
  posts.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.setAttribute("data-locale", "en");
  await import("../../src/webview/webview");
  // 200 Nachrichten; „Zebra“ steht in Nr. 4 (außerhalb des 80er-Fensters) und in Nr. 190 zweimal.
  const messages = Array.from({ length: 200 }, (_, i) => ({
    id: `m${i}`,
    sessionID: "ses_s",
    role: i % 2 === 0 ? "user" : "assistant",
    timestamp: i,
    text: i === 4 ? "ein Zebra im Zoo" : i === 190 ? "Zebra und noch ein zebra" : `Text ${i}`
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

  // Strg+F öffnet die Leiste und meldet den Zustand (Esc-Kontext).
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  expect(bar.hidden).toBe(false);
  expect(posts).toContainEqual({ type: "searchState", open: true });

  const input = bar.querySelector<HTMLInputElement>(".search-input")!;
  input.value = "zebra";
  input.dispatchEvent(new Event("input"));
  await wait();
  // Nachricht 4 wurde nachgerendert; 3 Treffer, der neueste ist aktuell.
  expect(document.querySelector('.msg[data-id="m4"]')).not.toBeNull();
  const hits = document.querySelectorAll("mark.search-hit");
  expect(hits.length).toBe(3);
  expect(bar.querySelector(".search-count")?.textContent).toBe("3 of 3");
  expect(hits[2]!.classList.contains("current")).toBe(true);

  // Enter = älterer Treffer, Umschalt+Enter = neuerer (mit Umlauf).
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(bar.querySelector(".search-count")?.textContent).toBe("2 of 3");
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true })
  );
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true })
  );
  expect(bar.querySelector(".search-count")?.textContent).toBe("1 of 3");

  input.value = "nichtvorhanden";
  input.dispatchEvent(new Event("input"));
  await wait();
  expect(bar.querySelector(".search-count")?.textContent).toBe("No results");
  expect(document.querySelectorAll("mark.search-hit").length).toBe(0);

  // Esc schließt, Markierungen weg, Zustand gemeldet; Icon öffnet wieder.
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(bar.hidden).toBe(true);
  expect(posts).toContainEqual({ type: "searchState", open: false });
  document.querySelector<HTMLButtonElement>('button[aria-label="Find in chat (Ctrl+F)"]')!.click();
  expect(bar.hidden).toBe(false);
  // Befehl aus VS Code (Tastenkürzel) öffnet ebenfalls.
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  send({ type: "openSearch" });
  await wait(20);
  expect(bar.hidden).toBe(false);
});

it("Suche: Denken nur mit Umschalter (Glühbirne), Einstellung bleibt gemerkt", async () => {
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
              { id: "r1", kind: "reasoning", text: "Ich denke über Kolibris nach" },
              { id: "x1", kind: "text", text: "Antwort ohne das Wort" }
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
  input.value = "kolibri";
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
  expect(reasoning.querySelector("mark.search-hit.current")?.textContent).toBe("Kolibri");
  expect(window.localStorage.getItem("opencodeChat.searchThinking")).toBe("1");
  toggle.click();
  expect(document.querySelectorAll("mark.search-hit").length).toBe(0);
});

it("Entwurf pro Chat + Verlauf mit ↑/↓", async () => {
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
  send({ type: "promptHistory", items: ["aus anderem Chat"] });
  send(chatState("ses_a", "mein Entwurf A", [userMsg("u1", "alt 1"), userMsg("u2", "alt 2")]));
  await wait();
  const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
  expect(input.value).toBe("mein Entwurf A");

  // Tippen → entprellt gespeichert (mit Chat-ID).
  input.value = "mein Entwurf A!";
  input.dispatchEvent(new Event("input"));
  await wait(450);
  expect(posts).toContainEqual({ type: "saveDraft", sessionID: "ses_a", text: "mein Entwurf A!" });

  // ↑ nur am Anfang: Cursor am Ende → normale Bewegung.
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
  expect(input.value).toBe("aus anderem Chat");
  key("ArrowUp"); // ältester erreicht – bleibt
  expect(input.value).toBe("aus anderem Chat");
  // ↓ am Ende zurück bis zum eigenen Entwurf.
  input.setSelectionRange(input.value.length, input.value.length);
  key("ArrowDown");
  key("ArrowDown");
  key("ArrowDown");
  expect(input.value).toBe("mein Entwurf A!");
  expect(key("ArrowDown").defaultPrevented).toBe(false);

  // Chat-Wechsel: alter Entwurf wird gesichert, neuer geladen.
  posts.length = 0;
  send(chatState("ses_b", "Entwurf B"));
  await wait();
  expect(posts).toContainEqual({ type: "saveDraft", sessionID: "ses_a", text: "mein Entwurf A!" });
  expect(input.value).toBe("Entwurf B");

  // Senden leert den Entwurf dieses Chats.
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(posts).toContainEqual({ type: "saveDraft", sessionID: "ses_b", text: "" });
  expect(input.value).toBe("");
});

it("Review-Fixes: Zurückspulen-Buttons folgen busy, fremde Änderungen verworfen, Verlauf öffnet kein /-Menü, Diff behält „-- “-Zeilen", async () => {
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
                patch: "--- a.sql\n+++ a.sql\n@@ -1,1 +1,1 @@\n--- alte Notiz\n+select 1;\n"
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

  // Diff: die gelöschte Zeile „-- alte Notiz“ (im Patch „--- alte Notiz“) bleibt sichtbar.
  const pre = document.querySelector(".tool-diff-pre")!;
  expect(Array.from(pre.children).map((c) => c.textContent)).toEqual([
    "@@ -1,1 +1,1 @@\n",
    "--- alte Notiz\n",
    "+select 1;\n"
  ]);

  // Verspätete Änderungen eines anderen Chats werden ignoriert.
  document.querySelector<HTMLButtonElement>('button[aria-label="Changes in this chat"]')!.click();
  send({
    type: "sessionChanges",
    sessionID: "ses_ANDERS",
    files: [{ file: "x.ts", status: "modified", additions: 1, deletions: 0 }]
  });
  await wait();
  expect(document.querySelector(".changes-panel")!.textContent).not.toContain("x.ts");

  // Verlauf mit „/review“: kein Befehlsmenü, ↑ blättert weiter.
  const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
  input.value = "";
  input.setSelectionRange(0, 0);
  const up = (): void => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })
    );
  };
  up(); // zweite
  up(); // erste
  up(); // /review
  expect(input.value).toBe("/review");
  expect(document.querySelector<HTMLElement>(".slash-menu")!.hidden).toBe(true);
});

it("Senden/Stoppen in einem Button, Rechtsklick-Menü und Alt+Enter; Suche ohne Tool-Zeilen", async () => {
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
          { id: "x1", kind: "text", text: "Ich lese die Datei." },
          {
            id: "t1",
            kind: "tool",
            toolName: "read",
            toolStatus: "success",
            toolSummary: "Inhalt mit Pinguin"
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
  // busy + leer → Stopp
  expect(btn.classList.contains("stop-mode")).toBe(true);
  expect(btn.disabled).toBe(false);
  btn.click();
  expect(posts).toContainEqual({ type: "stop" });
  expect(document.querySelector(".stop-btn")).toBeNull(); // kein zweiter Button mehr

  // Text tippen → wieder Senden
  input.value = "noch etwas";
  input.dispatchEvent(new Event("input"));
  expect(btn.classList.contains("stop-mode")).toBe(false);

  // Rechtsklick → Menü mit drei Zustellarten; „Einreihen“ sendet mit delivery queue.
  btn.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const menu = document.querySelector<HTMLElement>(".send-menu")!;
  expect(menu.hidden).toBe(false);
  const items = Array.from(menu.querySelectorAll<HTMLButtonElement>(".send-menu-item"));
  expect(items.map((i) => i.dataset.delivery)).toEqual(["steer", "queue", "interrupt"]);
  items[1]!.click();
  expect(posts).toContainEqual({
    type: "send",
    text: "noch etwas",
    attachments: [],
    delivery: "queue"
  });
  expect(menu.hidden).toBe(true);

  // Alt+Enter = einreihen, Enter = jetzt (ohne delivery = Server-Standard steer)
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

  // Suche: Tool-Ausgabe nur mit „alles durchsuchen“
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  const bar = document.querySelector<HTMLElement>(".search-bar")!;
  const sInput = bar.querySelector<HTMLInputElement>(".search-input")!;
  sInput.value = "pinguin";
  sInput.dispatchEvent(new Event("input"));
  await wait(200);
  expect(bar.querySelector(".search-count")?.textContent).toBe("No results");
  bar.querySelector<HTMLButtonElement>(".search-thinking")!.click();
  expect(bar.querySelector(".search-count")?.textContent).toBe("1 of 1");
});

it("Tool-/Shell-Zeilen: offen solange sie laufen, danach zu; eigene Wahl bleibt beim Neuzeichnen", async () => {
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
  expect(row().open).toBe(true); // läuft

  // Live fertig – die Eingabe bleibt als Detail erhalten, die Zeile klappt trotzdem zu.
  const done = tool({ toolStatus: "success", toolSummary: "ok", toolDetail: "{ path: a.ts }" });
  send({ type: "partUpdated", sessionID: "ses_o", messageID: "a1", part: done });
  send({ type: "messageUpdated", sessionID: "ses_o", message: msg([done]) });
  await wait();
  expect(row().open).toBe(false);

  // Nutzer klappt auf → bleibt auch nach erneutem Zeichnen offen.
  row()
    .querySelector("summary")!
    .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  row().open = true; // jsdom schaltet details nicht selbst um
  send({ type: "messageUpdated", sessionID: "ses_o", message: msg([done]) });
  await wait();
  expect(row().open).toBe(true);

  // Shell: offen während er läuft, danach zu (früher umgekehrt).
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

it("Hintergrund: grüner Punkt, schwebende Leiste, Modal mit Stoppen/Weiter; Aufgaben-Chip", async () => {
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
  // Ein laufender Subagent des Chats, ein abgebrochener in einer Unter-Session,
  // ein Job eines fremden Chats (darf nicht zählen).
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
  // Kein Kopfzeilen-Symbol mehr – alles steht in der Zeile über der Eingabe.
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
  // Laufendes oben, Beendetes zugeklappt.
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

  // Esc schließt; alles fertig → Punkt und Leiste weg (Aufgabenliste bleibt).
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

it("Aufgaben-Chip: nur per Klick auf/zu, Klick außerhalb schließt, kein Neuzeichnen bei Updates", async () => {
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
  // Streaming-Update mit gleicher Aufgabenliste: Chip bleibt dasselbe Element, Liste bleibt offen.
  send({ type: "messageUpdated", sessionID: "ses_t", message: msg("eins zwei") });
  await wait();
  expect(document.querySelector(".todo-chip")).toBe(chip);
  expect(wrap().classList.contains("open")).toBe(true);

  // Klick außerhalb schließt.
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  expect(wrap().classList.contains("open")).toBe(false);
  // Chip öffnet und schließt wieder.
  chip.click();
  expect(wrap().classList.contains("open")).toBe(true);
  chip.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  chip.click();
  expect(wrap().classList.contains("open")).toBe(false);
});

it("Hintergrund-Liste wächst nicht mit jedem Befehl: Befehle unter ihrem Subagenten, beendete nur gezählt", async () => {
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
  // Agent + sein laufender Befehl (eingerückt); 11 beendete nur als Zahl.
  expect(rowNames()).toEqual(["General · Review cleanup", "$ git diff 0"]);
  expect(modal.querySelector(".jobs-row.nested")).not.toBeNull();
  const sub = modal.querySelector<HTMLButtonElement>(".jobs-sub-toggle")!;
  expect(sub.textContent).toBe("11 commands finished");
  expect(modal.querySelector(".jobs-section")).toBeNull(); // nichts Beendetes auf oberster Ebene
  sub.click();
  expect(rowNames().length).toBe(2 + 11);
  modal.querySelector<HTMLButtonElement>(".jobs-sub-toggle")!.click();
  expect(rowNames().length).toBe(2);
});

it("Eine Zeile: „arbeitet…“ zuerst – auch wenn nur Subagenten laufen –, dann Hintergrund und Aufgaben", async () => {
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
  // Haupt-Agent fertig, nichts im Hintergrund → nur die Aufgaben
  expect(kinds()).toEqual(["float-todo"]);
  // Nur Subagent läuft → „arbeitet…“ erscheint trotzdem, zuerst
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
  expect(document.querySelector(".working-row")).toBeNull(); // keine eigene Zeile mehr
  // Subagent fertig, Haupt-Agent arbeitet → nur „arbeitet…“ + Aufgaben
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

it("Anfrage eines Hintergrund-Agenten: Hinweis auf der Karte, Chip „wartet auf Freigabe“, Status in der Liste", async () => {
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
  // Antwort geht an die Kind-Session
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

it("Modus-Pill steht direkt vor dem Senden-Button", async () => {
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

it("„N unterbrochen“: nur nicht selbst gestoppte/fehlgeschlagene Subagenten; Klick zeigt Beendetes", async () => {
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
  // Beendetes direkt aufgeklappt
  expect(modal.querySelectorAll(".jobs-row").length).toBe(4);
  // Selbst gestoppt + fertig → kein Chip mehr
  send({ type: "jobs", jobs: [job("ses_c", "cancelled", true), job("ses_d", "completed")] });
  await wait();
  expect(document.querySelector(".stopped-chip")).toBeNull();
});
