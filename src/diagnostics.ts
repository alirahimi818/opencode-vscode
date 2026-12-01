/**
 * Diagnostic channel "OpenCode Chat": logs connection status, ping errors,
 * stream state, sends, self-probes and webview errors, so connection
 * problems can be diagnosed from the VS Code logs (OUTPUT → "OpenCode Chat").
 */
import * as vscode from "vscode";

export const DIAGNOSTIC_CHANNEL_NAME = "OpenCode Chat";

export class DiagnosticLog {
  private readonly channel: vscode.OutputChannel;

  constructor() {
    this.channel = vscode.window.createOutputChannel(DIAGNOSTIC_CHANNEL_NAME);
  }

  /** Logs a line with an ISO timestamp; logging never throws. */
  log(msg: string): void {
    try {
      this.channel.appendLine(`${new Date().toISOString()} ${msg}`);
    } catch {
      // Logging must never disturb the chat logic.
    }
  }

  reveal(): void {
    this.channel.show(true);
  }

  dispose(): void {
    this.channel.dispose();
  }
}
