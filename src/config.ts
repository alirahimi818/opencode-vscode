import * as vscode from "vscode";

export const PASSWORD_SECRET_KEY = "opencodeChat.serverPassword";

export interface ServerConfig {
  baseUrl: string;
  password: string | undefined;
  timeoutMs: number;
  defaultModel: string;
  includeWorkspace: boolean;
  autoStartServer: boolean;
  /** Kommando für "opencode" – Name aus dem PATH oder absoluter Pfad. */
  serverCommand: string;
}

/**
 * Effektives Passwort: ein nicht-leerer Einstellungswert hat Vorrang,
 * sonst der Wert aus dem SecretStorage, sonst undefined (kein Passwort).
 */
export function resolvePassword(
  settingsValue: string | undefined,
  secret: string | undefined
): string | undefined {
  return typeof settingsValue === "string" && settingsValue !== "" ? settingsValue : secret;
}

function readConfig(): ServerConfig {
  const cfg = vscode.workspace.getConfiguration("opencodeChat");
  const baseUrl = cfg.get<string>("serverUrl", "http://127.0.0.1:4096").replace(/\/+$/, "");
  const timeoutMs = Math.max(1000, cfg.get<number>("requestTimeout", 30000));
  const defaultModel = cfg.get<string>("defaultModel", "");
  // Standard deaktiviert: der Server laeuft ohnehin im Workspace, der
  // Praeambul-Text waere reiner Rueckstoep im Prompt.
  const includeWorkspace = cfg.get<boolean>("includeWorkspace", false);
  const autoStartServer = cfg.get<boolean>("autoStartServer", true);
  const serverCommand = cfg.get<string>("serverCommand", "opencode");
  // Rohwert der Einstellung; get() ersetzt ihn durch das effektive Passwort.
  const password = cfg.get<string>("password", "");
  return {
    baseUrl,
    password,
    timeoutMs,
    defaultModel,
    includeWorkspace,
    autoStartServer,
    serverCommand
  };
}

/**
 * Zugriff auf Einstellungen (opencodeChat.*) und das im SecretStorage
 * gehaltene Server-Passwort.
 */
export class ConfigService {
  private secretListener?: vscode.Disposable;
  private configListener?: vscode.Disposable;
  private changeListeners = new Set<() => void>();

  constructor(private readonly context: vscode.ExtensionContext) {}

  async get(): Promise<ServerConfig> {
    const cfg = readConfig();
    const secret = (await this.context.secrets.get(PASSWORD_SECRET_KEY)) || undefined;
    cfg.password = resolvePassword(cfg.password, secret);
    return cfg;
  }

  async setPassword(password: string): Promise<void> {
    if (password.length === 0) {
      await this.context.secrets.delete(PASSWORD_SECRET_KEY);
    } else {
      await this.context.secrets.store(PASSWORD_SECRET_KEY, password);
    }
    this.notify();
  }

  async hasPassword(): Promise<boolean> {
    return (await this.get()).password !== undefined;
  }

  onDidChange(cb: () => void): vscode.Disposable {
    this.changeListeners.add(cb);
    return { dispose: () => this.changeListeners.delete(cb) };
  }

  /** Beobachtet Einstellungen + Secret; startet einmalig den Secret-Listener. */
  startWatching(): void {
    if (this.configListener === undefined) {
      this.configListener = vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("opencodeChat")) this.notify();
      });
    }
    if (this.secretListener === undefined) {
      this.secretListener = this.context.secrets.onDidChange(() => this.notify());
    }
  }

  dispose(): void {
    this.secretListener?.dispose();
    this.configListener?.dispose();
    this.changeListeners.clear();
  }

  private notify(): void {
    for (const cb of this.changeListeners) cb();
  }
}
