/**
 * Webview rendering helpers: Markdown (marked + DOMPurify), code blocks with syntax highlighting,
 * DOM builder. No vscode import – runs only in the webview.
 */
import { Marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import type { WebviewToExtension } from "../protocol";
import { intlTag, t, type Locale } from "../i18n";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("sh", bash);
hljs.registerLanguage("shell", bash);
hljs.registerLanguage("c", c);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("c++", cpp);
hljs.registerLanguage("csharp", csharp);
hljs.registerLanguage("cs", csharp);
hljs.registerLanguage("css", css);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("go", go);
hljs.registerLanguage("java", java);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("js", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("md", markdown);
hljs.registerLanguage("php", php);
hljs.registerLanguage("python", python);
hljs.registerLanguage("py", python);
hljs.registerLanguage("ruby", ruby);
hljs.registerLanguage("rb", ruby);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("rs", rust);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("ts", typescript);
hljs.registerLanguage("tsx", typescript);
hljs.registerLanguage("jsx", javascript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("yml", yaml);

const md = new Marked({ gfm: true, breaks: false });

export type PostFn = (message: WebviewToExtension) => void;

export type IconName =
  | "branch"
  | "chat"
  | "plus"
  | "list"
  | "paperclip"
  | "type"
  | "slash"
  | "folder"
  | "send"
  | "stop"
  | "copy"
  | "cursor"
  | "file"
  | "x"
  | "pencil"
  | "refresh"
  | "check"
  | "alert"
  | "tool"
  | "terminal"
  | "edit"
  | "image"
  | "tab"
  | "gear"
  | "link"
  | "lock"
  | "compress"
  | "sparkle"
  | "plug"
  | "trash"
  | "undo"
  | "diff"
  | "search"
  | "layers"
  | "layers-plus"
  | "agents"
  | "chevron-up"
  | "chevron-down"
  | "archive"
  | "unarchive"
  | "fork"
  | "shield"
  | "chart"
  | "download"
  | "expand"
  | "reply"
  | "clock"
  | "pause"
  | "play"
  | "chevron-left";

const ICON_PATHS: Record<IconName, string[]> = {
  chat: [
    "M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.2 3.4a.6.6 0 0 1-.98-.46L4.6 16H5.5A1.5 1.5 0 0 1 4 14.5z",
    "M8 9h8M8 12h5"
  ],
  plus: ["M12 5v14", "M5 12h14"],
  list: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
  paperclip: [
    "M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"
  ],
  type: ["M4 7V4h16v3", "M9 20h6", "M12 4v16"],
  // Box with slash: opens the command menu (same height as the other composer icons).
  slash: ["M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M15 7l-6 10"],
  folder: ["M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"],
  send: ["M22 2L11 13", "M22 2l-7 20-4-9-9-4 20-7z"],
  stop: ["M6 6h12v12H6z"],
  copy: [
    "M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2z",
    "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"
  ],
  cursor: ["M12 20h9", "M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"],
  file: ["M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z", "M13 2v7h7"],
  x: ["M18 6L6 18", "M6 6l12 12"],
  pencil: ["M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"],
  refresh: ["M23 4v6h-6", "M20.49 15a9 9 0 1 1-2.12-9.36L23 10"],
  check: ["M20 6L9 17l-5-5"],
  alert: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 8v4", "M12 16h.01"],
  tool: [
    "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"
  ],
  terminal: ["M4 17l6-6-6-6", "M12 19h8"],
  edit: ["M12 20h9", "M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"],
  image: [
    "M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z",
    "M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z",
    "M21 15l-3.086-3.086a2 2 0 0 0-2.828 0L6 21"
  ],
  tab: ["M19 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z", "M4 9h16"],
  gear: [
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"
  ],
  link: [
    "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
    "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
  ],
  lock: [
    "M19 11H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2z",
    "M7 11V7a5 5 0 0 1 10 0v4"
  ],
  // Inward arrows: "compress" (compact session).
  compress: ["M4 14h6v6", "M20 10h-6V4", "M14 10l7-7", "M3 21l7-7"],
  // Outward arrows: "expand" (table full screen).
  expand: ["M15 3h6v6", "M9 21H3v-6", "M21 3l-7 7", "M3 21l7-7"],
  // Sparkle: skill.
  sparkle: [
    "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z",
    "M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"
  ],
  // Back arrow: rewind.
  undo: ["M9 14L4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
  // Trash can: delete chat.
  trash: ["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14H6L5 6", "M10 11v6", "M14 11v6"],
  // Plug: MCP server.
  plug: ["M9 2v6", "M15 2v6", "M6 8h12v4a6 6 0 0 1-12 0z", "M12 18v4"],
  // Two circles with arrows (compare/changes)
  diff: [
    "M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M13 6h3a2 2 0 0 1 2 2v7",
    "M11 18H8a2 2 0 0 1-2-2V9"
  ],
  search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z", "M21 21l-4.35-4.35"],
  "chevron-up": ["M18 15l-6-6-6 6"],
  // Robot (background agents)
  agents: [
    "M12 8V4H8",
    "M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z",
    "M2 14h2",
    "M20 14h2",
    "M15 13v2",
    "M9 13v2"
  ],
  // Git branch
  branch: [
    "M6 3v12",
    "M15 6a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
    "M3 18a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
    "M18 9a9 9 0 0 1-9 9"
  ],
  // Layers (search also in thinking/tools/diffs)
  layers: ["M12 2l10 5-10 5L2 7z", "M2 17l10 5 10-5", "M2 12l10 5 10-5"],
  // Plus over a layer stack: new chat in a worktree (a new layer of the
  // project). Big strokes on purpose – this renders at 16 px in the header.
  "layers-plus": ["M12 2.5v9", "M7.5 7h9", "M3 14l9 4.5 9-4.5", "M3 18l9 4.5 9-4.5"],
  "chevron-down": ["M6 9l6 6 6-6"],
  "chevron-left": ["M15 6l-6 6 6 6"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7v5l3 2"],
  pause: ["M9 5v14", "M15 5v14"],
  play: ["M7 5l12 7-12 7z"],
  archive: ["M3 4h18v4H3z", "M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8", "M10 12h4"],
  unarchive: [
    "M3 4h18v4H3z",
    "M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8",
    "M12 17v-6",
    "M9.5 13.5 12 11l2.5 2.5"
  ],
  shield: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"],
  chart: ["M3 3v18h18", "M8 17v-6", "M13 17V7", "M18 17v-3"],
  download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M7 10l5 5 5-5", "M12 15V3"],
  fork: [
    "M6 3v12",
    "M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M18 9a9 9 0 0 1-9 9"
  ],
  reply: ["M9 14L4 9l5-5", "M4 9h15"]
};

const SVG_NS = "http://www.w3.org/2000/svg";

export function icon(name: IconName, size = 16): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ICON_PATHS[name]) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

/** Produces sanitized HTML from Markdown source. */
export function renderMarkdown(text: string): string {
  // No pre-processing: a code block is exactly what the Markdown standard
  // defines (a fenced or 4-space-indented block in the agent's reply). The
  // parser decides, so prose – in any language – is never reflowed into a
  // code block, and real blocks (including code with non-Latin comments)
  // render and highlight as usual.
  const html = md.parse(text, { async: false }) as string;
  return DOMPurify.sanitize(html);
}

/**
 * Markdown blocks whose base direction should follow their own text.
 * `pre` is deliberately excluded: code always stays left-to-right (the
 * `.codeblock` / `.tool-diff-pre` CSS rules already force `direction: ltr`).
 */
const AUTO_DIRECTION_BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, blockquote, th, td, figcaption";

/**
 * Automatic per-paragraph text direction: sets `dir="auto"` on every
 * content block so the browser derives the block's base direction from
 * its first strong character. Any right-to-left script (Persian, Arabic,
 * Hebrew, …) aligns to the right on its own; everything else stays
 * left – no per-language detection needed. The surrounding chrome keeps
 * the configured UI direction.
 */
export function applyAutoDirection(root: HTMLElement): void {
  for (const block of Array.from(root.querySelectorAll<HTMLElement>(AUTO_DIRECTION_BLOCKS))) {
    block.setAttribute("dir", "auto");
  }
}

/** Renders Markdown into target and applies the automatic block directions. */
export function setMarkdown(target: HTMLElement, text: string): void {
  target.innerHTML = renderMarkdown(text);
  applyAutoDirection(target);
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** DOM builder: el("div", "a b", ...children) – text children are escaped. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string | undefined,
  ...children: Array<string | Element>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const child of children) {
    if (typeof child === "string") node.appendChild(document.createTextNode(child));
    else node.appendChild(child);
  }
  return node;
}

export function iconButton(
  name: IconName,
  title: string,
  onClick: () => void,
  extraClass = ""
): HTMLButtonElement {
  const btn = el("button", "icon-btn " + extraClass);
  btn.type = "button";
  btn.title = title;
  btn.setAttribute("aria-label", title);
  btn.appendChild(icon(name));
  btn.addEventListener("click", onClick);
  return btn;
}

/** How long a copy button shows its check mark after a click. */
export const COPY_FEEDBACK_MS = 1500;

/**
 * Icon button for copy actions: runs onCopy, then shows a check mark (class `copied`) for
 * COPY_FEEDBACK_MS before the original icon returns – visible confirmation of the click.
 */
export function copyButton(
  name: IconName,
  title: string,
  onCopy: () => void,
  extraClass = ""
): HTMLButtonElement {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const btn = iconButton(
    name,
    title,
    () => {
      onCopy();
      btn.replaceChildren(icon("check"));
      btn.classList.add("copied");
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        btn.replaceChildren(icon(name));
        btn.classList.remove("copied");
      }, COPY_FEEDBACK_MS);
    },
    extraClass
  );
  return btn;
}

/**
 * Reusable hover/focus tooltip around a trigger and popup content. The popup shows via CSS class
 * `tip-open`: on hover intent with ~250 ms delay (no flashing when the mouse passes over), immediately
 * via `:focus-within` (keyboard; clickable content stays reachable). `direction`: "up" (default) or "down".
 */
export function tooltipWrap(
  trigger: HTMLElement,
  content: HTMLElement,
  direction: "up" | "down" = "up"
): HTMLElement {
  const wrap = el("div", direction === "down" ? "tooltip tooltip-down" : "tooltip");
  const pop = el("div", "tooltip-pop");
  pop.appendChild(content);
  let timer: number | undefined;
  wrap.addEventListener("mouseenter", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => wrap.classList.add("tip-open"), 250);
  });
  wrap.addEventListener("mouseleave", () => {
    window.clearTimeout(timer);
    wrap.classList.remove("tip-open");
  });
  wrap.append(trigger, pop);
  return wrap;
}

const GAUGE_RADIUS = 10;

/** Ring gauge circumference (base for stroke-dasharray/-offset). */
export const GAUGE_CIRCUMFERENCE = 2 * Math.PI * GAUGE_RADIUS;

/**
 * SVG ring gauge (composer icon size): track and progress circle, starting at 12 o'clock (rotated via
 * CSS). Fill via `progress.style.strokeDashoffset` (0 = full, GAUGE_CIRCUMFERENCE = empty); the caller
 * sets the ok/warn/err color classes on the parent button.
 */
export function ringGauge(): { svg: SVGSVGElement; progress: SVGCircleElement } {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "context-gauge");
  svg.setAttribute("aria-hidden", "true");
  const track = document.createElementNS(SVG_NS, "circle");
  track.setAttribute("class", "gauge-track");
  track.setAttribute("cx", "12");
  track.setAttribute("cy", "12");
  track.setAttribute("r", String(GAUGE_RADIUS));
  const progress = document.createElementNS(SVG_NS, "circle");
  progress.setAttribute("class", "gauge-progress");
  progress.setAttribute("cx", "12");
  progress.setAttribute("cy", "12");
  progress.setAttribute("r", String(GAUGE_RADIUS));
  progress.style.strokeDasharray = String(GAUGE_CIRCUMFERENCE);
  progress.style.strokeDashoffset = String(GAUGE_CIRCUMFERENCE);
  svg.append(track, progress);
  return { svg, progress };
}

/**
 * Turns all `pre > code` blocks in root into code blocks with a header (language) and actions:
 * copy, insert at cursor, open in new file – via post() with the protocol messages.
 */
export function decorateCodeBlocks(root: HTMLElement, post: PostFn, locale: Locale = "de"): void {
  const pres = Array.from(root.querySelectorAll("pre"));
  for (const pre of pres) {
    const code = pre.querySelector("code");
    if (!code || code.closest(".codeblock")) continue;
    // marked leaves a trailing newline inside <code> – it is not part of the source.
    const source = (code.textContent ?? "").replace(/\n$/, "");
    const langClass = Array.from(code.classList).find((c) => c.startsWith("language-"));
    const language = langClass ? langClass.slice("language-".length) : "";

    let highlighted = escapeHtml(source);
    if (language && hljs.getLanguage(language)) {
      try {
        highlighted = hljs.highlight(source, { language, ignoreIllegals: true }).value;
      } catch {
        highlighted = escapeHtml(source);
      }
    }
    code.innerHTML = highlighted;
    code.classList.add("hljs");

    const header = el("div", "codeblock-header");
    header.appendChild(
      el("span", "codeblock-lang", language.length > 0 ? language : t(locale, "codeLanguage"))
    );
    const actions = el("div", "codeblock-actions");
    actions.appendChild(
      copyButton("copy", t(locale, "copyCode"), () => post({ type: "copyText", text: source }))
    );
    actions.appendChild(
      iconButton("cursor", t(locale, "insertCode"), () =>
        post({
          type: "insertAtCursor",
          text: source,
          language: language.length > 0 ? language : undefined
        })
      )
    );
    actions.appendChild(
      iconButton("file", t(locale, "openCodeFile"), () =>
        post({
          type: "openCodeFile",
          code: source,
          language: language.length > 0 ? language : "plaintext"
        })
      )
    );
    header.appendChild(actions);

    const wrap = el("div", "codeblock");
    pre.replaceWith(wrap);
    wrap.appendChild(header);
    wrap.appendChild(pre);
  }

  // Inline code spans stay in the text (no re-flowing) but get a small copy
  // button that appears on hover.
  for (const code of Array.from(root.querySelectorAll<HTMLElement>(".md code"))) {
    if (code.classList.contains("hljs") || code.closest("pre")) continue; // block code
    const text = code.textContent ?? "";
    if (text.trim() === "") continue;
    const wrap = el("span", "inline-code");
    code.replaceWith(wrap);
    wrap.appendChild(code);
    wrap.appendChild(
      copyButton(
        "copy",
        t(locale, "copyCode"),
        () => post({ type: "copyText", text }),
        "inline-copy"
      )
    );
  }
}

/** Serializes one rendered cell back to Markdown (code, bold, links, …). */
function cellToMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent ?? "").trim().replace(/\|/g, "\\|");
  }
  const element = node as HTMLElement;
  const inner = Array.from(element.childNodes).map(cellToMarkdown).join("").trim();
  switch (element.tagName) {
    case "CODE":
      return "`" + inner + "`";
    case "STRONG":
    case "B":
      return "**" + inner + "**";
    case "EM":
    case "I":
      return "*" + inner + "*";
    case "A":
      return "[" + inner + "](" + (element.getAttribute("href") ?? "") + ")";
    case "BR":
      return " ";
    default:
      return inner;
  }
}

/** Rebuilds the Markdown source of a rendered table (for the copy action). */
export function tableToMarkdown(table: HTMLTableElement): string {
  const rows = Array.from(table.rows);
  if (rows.length === 0) return "";
  const out: string[] = [];
  rows.forEach((row, index) => {
    const cells = Array.from(row.cells).map((cell) => {
      const text = cellToMarkdown(cell);
      return text === "" ? " " : text;
    });
    out.push("| " + cells.join(" | ") + " |");
    if (index === 0) out.push("|" + cells.map(() => " --- ").join("|") + "|");
  });
  return out.join("\n");
}

/**
 * Full-screen modal around a (cloned) table: dark overlay, centered widget,
 * close via × button, background click or Esc. Returns the overlay; the modal
 * removes itself when closed.
 */
let activeTableModal: (() => void) | null = null;

export function openTableModal(
  table: HTMLTableElement,
  host: HTMLElement,
  locale: Locale = "de"
): HTMLElement {
  activeTableModal?.(); // one modal at a time
  const overlay = el("div", "table-modal");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", t(locale, "tableLabel"));

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") close();
  };
  const close = (): void => {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
    if (activeTableModal === close) activeTableModal = null;
  };
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close();
  });
  overlay.addEventListener("keydown", onKey);
  activeTableModal = close;

  const box = el("div", "table-modal-box");
  const head = el("div", "table-modal-head");
  head.appendChild(el("span", "table-modal-title", t(locale, "tableLabel")));
  const closeBtn = iconButton("x", t(locale, "close"), close);
  head.appendChild(closeBtn);
  // `md` so the table keeps its borders, cell padding and header background –
  // those styles are scoped to `.md`, and the clone lives outside it.
  const body = el("div", "table-modal-body md");
  body.appendChild(table.cloneNode(true) as HTMLElement);
  box.append(head, body);
  overlay.appendChild(box);
  host.appendChild(overlay);
  closeBtn.focus();
  return overlay;
}

/**
 * Gives every rendered Markdown table a hover toolbar (copy as Markdown,
 * open full screen) and makes the table itself clickable to open the
 * full-screen modal.
 */
export function decorateTables(
  root: HTMLElement,
  post: PostFn,
  locale: Locale = "de",
  host?: HTMLElement
): void {
  const tables = Array.from(root.querySelectorAll(".md table")) as HTMLTableElement[];
  for (const table of tables) {
    if (table.closest(".tableblock")) continue;
    // Floating corner buttons, revealed on hover – the table itself stays clean.
    const actions = el("div", "tableblock-actions");
    actions.appendChild(
      copyButton("copy", t(locale, "copyTable"), () =>
        post({ type: "copyText", text: tableToMarkdown(table) })
      )
    );
    actions.appendChild(
      iconButton("expand", t(locale, "tableFullscreen"), () =>
        openTableModal(table, host ?? root, locale)
      )
    );
    table.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("a")) return; // let links work
      openTableModal(table, host ?? root, locale);
    });
    const wrap = el("div", "tableblock");
    table.replaceWith(wrap);
    wrap.append(table, actions);
  }
}

/** HH:MM (Intl, per locale), plus the date for other days. */
export function formatTimestamp(ts: number, locale: Locale = "de"): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString(intlTag(locale), { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return time;
  return (
    d.toLocaleDateString(intlTag(locale), { day: "2-digit", month: "2-digit", year: "2-digit" }) +
    " " +
    time
  );
}

/** Relative timestamp for the chat list (e.g. "5 min ago"). */
export function formatRelative(ts: number, locale: Locale = "de"): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const diff = Date.now() - ts;
  const min = Math.round(diff / 60000);
  if (min < 1) return t(locale, "relativeJustNow");
  if (min < 60) return t(locale, "relativeMinutes", { n: min });
  const h = Math.round(min / 60);
  if (h < 24) return t(locale, "relativeHours", { n: h });
  const d = Math.round(h / 24);
  if (d < 7) return t(locale, "relativeDays", { n: d });
  return new Date(ts).toLocaleDateString(intlTag(locale), { day: "2-digit", month: "2-digit" });
}

/** Token/cost line – empty when there is no data. */
export function formatUsage(
  cost: number | undefined,
  tokens: { input: number; output: number } | undefined,
  locale: Locale = "de"
): string {
  const parts: string[] = [];
  if (tokens) {
    parts.push(formatCount(tokens.input, locale) + " in");
    parts.push(formatCount(tokens.output, locale) + " out");
  }
  if (cost !== undefined && cost > 0) parts.push(cost.toFixed(4) + " $");
  return parts.join(" · ");
}

/** Compact token count ("k" from 10k), otherwise locale thousands separators. */
export function formatCount(n: number, locale: Locale): string {
  if (n >= 10000) return Math.round(n / 1000) + "k";
  return n.toLocaleString(intlTag(locale));
}

/** Cost in USD (4 decimals, "$" prefix). */
export function formatCost(cost: number): string {
  return "$" + cost.toFixed(4);
}
