/**
 * Webview entry point: ensures document language and text direction (normally the extension host
 * already sets dir in the HTML) and starts the chat app.
 */
import "./webview.css";
import type { WebviewToExtension } from "../protocol";
import { resolveUiDirection } from "../uiDirection";
import type { Locale } from "../i18n";
import { ChatApp, type WebviewApi } from "./app";

/**
 * Webview-side VS Code API: ONLY postMessage/getState/setState. Messages FROM the extension arrive as
 * DOM `message` events on window – there is no onDidReceiveMessage on this side (that belongs to the
 * extension-side Webview class).
 */
interface VsCodeApi {
  postMessage(message: WebviewToExtension): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare global {
  interface Window {
    acquireVsCodeApi: () => VsCodeApi;
  }
}

function createApi(): WebviewApi {
  const vscode = window.acquireVsCodeApi();
  return {
    postMessage: (message) => vscode.postMessage(message),
    onDidReceiveMessage: (listener) => {
      const handler = (event: MessageEvent) => listener(event.data);
      window.addEventListener("message", handler);
      return { dispose: () => window.removeEventListener("message", handler) };
    }
  };
}

function main(): void {
  // UI direction: an explicit setting already sets dir in the HTML. In auto mode the UI follows ONLY the
  // VS Code UI language (data attribute) – the client's browser language must NOT flip it (German VS Code
  // on a Persian system stays LTR); the composer adapts itself while typing (updateComposerDirection).
  const doc = document.documentElement;
  if (doc.getAttribute("dir") !== "ltr" && doc.getAttribute("dir") !== "rtl") {
    doc.setAttribute("dir", resolveUiDirection(undefined, doc.getAttribute("data-ui-language")));
  }
  // UI language: set by the extension in a data attribute (VS Code display language), fallback English.
  // Language is independent of text direction.
  const locale: Locale = doc.getAttribute("data-locale") === "de" ? "de" : "en";
  if (!doc.getAttribute("lang")) {
    doc.setAttribute("lang", locale === "de" ? "de" : "en");
  }

  const root = document.getElementById("root");
  if (!root) return;
  const api: WebviewApi = createApi();
  const app = new ChatApp(api, locale);
  window.addEventListener("pagehide", () => app.dispose());
  app.start(root);
}

main();
