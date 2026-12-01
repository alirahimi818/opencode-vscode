import * as vscode from "vscode";
import { discoverService } from "./serviceDiscovery";

/**
 * Früherer, umgebungsübergreifender SecretStorage-Schlüssel. Wird weder
 * gelesen noch geschrieben – siehe passwordSecretKey().
 */
export const LEGACY_PASSWORD_SECRET_KEY = "opencodeChat.serverPassword";

/**
 * SecretStorage-Schlüssel für das Server-Passwort, getrennt pro Umgebung.
 *
 * Hintergrund: VS Code legt die Secrets einer Remote-Extension (WSL, SSH,
 * Container) auf dem lokalen Client ab – mit demselben Schlüssel wie die
 * lokale Instanz derselben Extension. Ein gemeinsamer Schlüssel bedeutet:
 * Das Passwort des WSL-Servers und das des Windows-Servers überschreiben
 * sich gegenseitig, und die jeweils andere Seite bekommt 401. Deshalb
 * enthält der Schlüssel die Remote-Art (`vscode.env.remoteName`, lokal
 * "local") und die Plattform des Extension Hosts.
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
  /** Kommando für "opencode" – Name aus dem PATH oder absoluter Pfad. */
  serverCommand: string;
  /**
   * true: Das Ziel kam aus der Service-Discovery (OpenCode-Desktop-App,
   * `opencode serve --service`). Die Extension darf für dieses Ziel
   * keinen eigenen Server starten.
   */
  discoveredService?: boolean;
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

/**
 * Gibt die von der Benutzerin explizit gesetzte opencodeChat.serverUrl
 * zurück (oder null). Der in package.json deklarierte Default zählt NICHT
 * als explizit – get() liefert ihn immer, deshalb inspect() (die
 * global/workspace-Werte sind nur gesetzt, wenn der Benutzer es getan hat).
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

  /** Umgebungsspezifischer Secret-Schlüssel (WSL ≠ Windows nativ). */
  readonly secretKey: string;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.secretKey = passwordSecretKey(vscode.env.remoteName);
  }

  async get(): Promise<ServerConfig> {
    const cfg = readConfig();
    const secret = (await this.context.secrets.get(this.secretKey)) || undefined;
    cfg.password = resolvePassword(cfg.password, secret);

    // Service-Discovery: nur, wenn serverUrl nicht explizit gesetzt ist.
    // Priorität: explizite serverUrl > erkannter Dienst > Default 4096.
    // Ein erkannter Dienst ersetzt Basis-URL und Passwort (das Passwort aus
    // service.json, mit dem die Probe gerade erfolgreich war); bei Fehlern
    // bleibt das bisherige Verhalten bestehen.
    if (explicitServerUrl() === null) {
      try {
        const service = await discoverService();
        if (service) {
          cfg.baseUrl = service.baseUrl;
          cfg.discoveredService = true;
          // Immer das Passwort des Dienstes: Die Probe hat genau damit
          // bestätigt; eine (alte) Passwort-Einstellung gehört zu einem
          // anderen Server und führte hier sonst dauerhaft zu 401.
          cfg.password = service.password;
        }
      } catch {
        // Discovery-Fehler (z. B. fetch nicht verfügbar) → Default-Ziel.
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

  /** Beobachtet Einstellungen + Secret; startet einmalig den Secret-Listener. */
  startWatching(): void {
    if (this.configListener === undefined) {
      this.configListener = vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("opencodeChat")) this.notify();
      });
    }
    if (this.secretListener === undefined) {
      // Nur der eigene Schlüssel – Änderungen der anderen Umgebung (z. B.
      // Windows-Instanz neben WSL) betreffen diesen Server nicht.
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
