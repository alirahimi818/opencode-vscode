/**
 * Webview-Einstiegspunkt: sichert die Dokument-Sprache und -Textlaufrichtung
 * ab (Fallback: RTL, wenn die Browsersprache rechtsläufig ist – im Normalfall
 * setzt der Extension-Host dir bereits im HTML) und startet die Chat-App.
 */
import "./webview.css";
import type { WebviewToExtension } from "../protocol";
import { resolveUiDirection } from "../uiDirection";
import type { Locale } from "../i18n";
import { ChatApp, type WebviewApi } from "./app";

/**
 * Die Webview-seitige VS-Code-API (acquireVsCodeApi) bietet NUR
 * postMessage/getState/setState. Nachrichten VON der Extension kommen
 * als DOM-`message`-Events auf window – es gibt kein onDidReceiveMessage
 * auf dieser Seite (dieses gehört zur Extension-seitigen Webview-Klasse).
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

/** Baut die für die App benötigte WebviewApi auf der VS-Code-API auf. */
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
  // UI-Richtung: Eine explizite Einstellung setzt dir bereits im HTML.
  // Im auto-Modus folgt die Oberfläche AUSSCHLIESSLICH der VS-Code-UI-
  // Sprache (data-Attribut) – die Browsersprache des Clients darf die
  // Oberfläche NICHT umklappen (deutsches VS Code auf einem persischen
  // System bleibt LTR). Das Eingabefeld passt sich beim Tippen selbst an
  // die geschriebene Sprache an (updateComposerDirection in app.ts).
  const doc = document.documentElement;
  if (doc.getAttribute("dir") !== "ltr" && doc.getAttribute("dir") !== "rtl") {
    doc.setAttribute("dir", resolveUiDirection(undefined, doc.getAttribute("data-ui-language")));
  }
  // UI-Sprache: setzt die Extension im data-Attribut (VS-Code-Anzeigesprache);
  // Fallback Englisch. Die Sprachachse ist unabhängig von der Textrichtung.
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
