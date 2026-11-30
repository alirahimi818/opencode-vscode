/**
 * Diagnose-Kanal "OpenCode Chat": protokolliert Verbindungsstatus,
 * Ping-Fehler, Stream-Zustand, Senden, Selbstproben und Webview-Fehler.
 * Damit ist die Ursache von Verbindungsproblemen direkt aus den VS Code
 * Logs lesbar (Ansicht: OUTPUT → Kanal "OpenCode Chat").
 */
import * as vscode from "vscode";

export const DIAGNOSTIC_CHANNEL_NAME = "OpenCode Chat";

export class DiagnosticLog {
  private readonly channel: vscode.OutputChannel;

  constructor() {
    this.channel = vscode.window.createOutputChannel(DIAGNOSTIC_CHANNEL_NAME);
  }

  /** Protokolliert eine Zeile mit ISO-Zeitstempel; Logging wirft nie. */
  log(msg: string): void {
    try {
      this.channel.appendLine(`${new Date().toISOString()} ${msg}`);
    } catch {
      // Logging darf die Chat-Logik nie stören.
    }
  }

  /** Zeigt den Kanal im OUTPUT-Tab an. */
  reveal(): void {
    this.channel.show(true);
  }

  dispose(): void {
    this.channel.dispose();
  }
}
