import * as vscode from "vscode";
import { discoverService } from "./serviceDiscovery";

/**
 * Former cross-environment SecretStorage key. Neither read nor written –
 * see passwordSecretKey().
 */
export const LEGACY_PASSWORD_SECRET_KEY = "opencodeChat.serverPassword";

/**
 * SecretStorage key for the server password, separate per environment.
 * VS Code stores a remote extension's (WSL, SSH, container) secrets on the
 * local client – a shared key would let the WSL and Windows passwords
 * overwrite each other (401 on the other side). Hence the key contains the
 * remote kind (`vscode.env.remoteName`, "local" when local) and the
 * extension host's platform.
 */
export function passwordSecretKey(
  remoteName: string | undefined,
  platform: string = process.platform
): string {
  return `${LEGACY_PASSWORD_SECRET_KEY}.${remoteName || "local"}-${platform}`;
}

export interface ServerConfig {
  baseUrl: string;
  password: string | undefined;
  timeoutMs: number;
  defaultModel: string;
  includeWorkspace: boolean;
  autoStartServer: boolean;
  /** Command for "opencode" – name on the PATH or absolute path. */
  serverCommand: string;
  /** Suggested follow-up prompt after the agent's final reply (off by default). */
  followUpSuggestions: boolean;
  /** Model override for follow-up suggestions ("" = session model). */
  followUpSuggestionsModel: string;
  /** Notification when a scheduled prompt ran (absent = on). */
  scheduleNotifications?: boolean;
  /**
   * true: the target came from service discovery (OpenCode desktop app,
   * `opencode serve --service`). The extension must not start its own
   * server for this target.
   */
  discoveredService?: boolean;
}

/**
 * Effective password: a non-empty setting wins, otherwise the SecretStorage
 * value, otherwise undefined (no password).
 */
export function resolvePassword(
  settingsValue: string | undefined,
  secret: string | undefined
): string | undefined {
  return typeof settingsValue === "string" && settingsValue !== "" ? settingsValue : secret;
}

/**
 * Returns the opencodeChat.serverUrl explicitly set by the user (or null).
 * The default declared in package.json does NOT count as explicit – get()
 * always returns it, hence inspect() (global/workspace values are only set
 * when the user set them).
 */
export function explicitServerUrl(): string | null {
  const inspect = vscode.workspace.getConfiguration("opencodeChat").inspect<string>("serverUrl");
  const value = inspect?.workspaceFolderValue ?? inspect?.workspaceValue ?? inspect?.globalValue;
  return typeof value === "string" && value !== "" ? value.replace(/\/+$/, "") : null;
}

function readConfig(): ServerConfig {
  const cfg = vscode.workspace.getConfiguration("opencodeChat");
  const baseUrl = cfg.get<string>("serverUrl", "http://127.0.0.1:4096").replace(/\/+$/, "");
  const timeoutMs = Math.max(1000, cfg.get<number>("requestTimeout", 30000));
  const defaultModel = cfg.get<string>("defaultModel", "");
  // Off by default: the server already runs in the workspace, the preamble
  // would just be noise in the prompt.
  const includeWorkspace = cfg.get<boolean>("includeWorkspace", false);
  const autoStartServer = cfg.get<boolean>("autoStartServer", true);
  const serverCommand = cfg.get<string>("serverCommand", "opencode");
  // Off by default: one extra model call per finished turn (cost + latency).
  const followUpSuggestions = cfg.get<boolean>("followUpSuggestions", true);
  // "" = follow the session model (or the defaultModel setting).
  const followUpSuggestionsModel = cfg.get<string>("followUpSuggestionsModel", "");
  const scheduleNotifications = cfg.get<boolean>("scheduleNotifications", true);
  // Raw setting value; get() replaces it with the effective password.
  const password = cfg.get<string>("password", "");
  return {
    baseUrl,
    password,
    timeoutMs,
    defaultModel,
    includeWorkspace,
    autoStartServer,
    serverCommand,
    followUpSuggestions,
    followUpSuggestionsModel,
    scheduleNotifications
  };
}

/**
 * Access to the settings (opencodeChat.*) and the server password held in
 * SecretStorage.
 */
export class ConfigService {
  private secretListener?: vscode.Disposable;
  private configListener?: vscode.Disposable;
  private changeListeners = new Set<() => void>();

  /** Environment-specific secret key (WSL ≠ native Windows). */
  readonly secretKey: string;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.secretKey = passwordSecretKey(vscode.env.remoteName);
  }

  async get(): Promise<ServerConfig> {
    const cfg = readConfig();
    const secret = (await this.context.secrets.get(this.secretKey)) || undefined;
    cfg.password = resolvePassword(cfg.password, secret);

    // Service discovery: only when serverUrl is not set explicitly.
    // Priority: explicit serverUrl > discovered service > default 4096.
    // A discovered service replaces base URL and password (the service.json
    // password the probe just succeeded with); on errors the previous
    // behavior stays.
    if (explicitServerUrl() === null) {
      try {
        const service = await discoverService();
        if (service) {
          cfg.baseUrl = service.baseUrl;
          cfg.discoveredService = true;
          // Always the service's password: the probe confirmed exactly that
          // one; an (old) password setting belongs to another server and
          // would otherwise cause a permanent 401 here.
          cfg.password = service.password;
        }
      } catch {
        // Discovery error (e.g. fetch unavailable) → default target.
      }
    }
    return cfg;
  }

  async setPassword(password: string): Promise<void> {
    if (password.length === 0) {
      await this.context.secrets.delete(this.secretKey);
    } else {
      await this.context.secrets.store(this.secretKey, password);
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

  /** Watches settings + secret; starts the secret listener once. */
  startWatching(): void {
    if (this.configListener === undefined) {
      this.configListener = vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("opencodeChat")) this.notify();
      });
    }
    if (this.secretListener === undefined) {
      // Only our own key – changes from the other environment (e.g. a
      // Windows instance next to WSL) do not affect this server.
      this.secretListener = this.context.secrets.onDidChange((e) => {
        if (e.key === this.secretKey) this.notify();
      });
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
