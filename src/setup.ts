/**
 * Ersteinrichtung und Selbstheilung der Server-Verbindung (VS-Code-Seite).
 *
 * Ohne explizite Server-Adresse nutzt die Extension den offiziellen
 * OpenCode-Hintergrund-Dienst (`opencode service`, wie die Desktop-App):
 * eine Instanz pro Benutzer und Umgebung, unabhängig von VS-Code-Fenstern
 * und Reloads – keine verwaisten Server-Prozesse mehr pro Fenster, kein
 * Passwort-Abgleich (die Discovery liest es aus `service.json`).
 *
 * Fehlt etwas, meldet der Ablauf einen SetupIssue an Chat-Banner und
 * Statusleiste, jeweils mit der passenden Aktion: installieren (im
 * Terminal, offizieller Installer), CLI-Datei wählen, aktualisieren,
 * Provider verbinden, Log zeigen. Nach einer Installation wartet der
 * Ablauf auf die CLI und startet den Dienst dann von selbst.
 */
import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import {
  type CliEnv,
  type CliRunner,
  checkCli,
  defaultCliEnv,
  DOWNLOAD_URL,
  installPlan,
  locateCli,
  runCli,
  serviceCommand,
  terminalCommand
} from "./opencodeCli";
import { t, type Locale } from "./i18n";
import type { SetupAction, SetupIssue } from "./protocol";

export interface SetupDeps {
  locale: Locale;
  /** Zeile ins Server-Log ("OpenCode Server"). */
  log: (line: string) => void;
  showLog: () => void;
  /** Aktueller Wert von opencodeChat.serverCommand. */
  configuredCommand: () => Promise<string>;
  getIssue: () => SetupIssue | null;
  setIssue: (issue: SetupIssue | null) => void;
  reconnect: () => void | Promise<void>;
}

/** Anzeigename der Umgebung für Meldungen. */
export function environmentLabel(remoteName: string | undefined, platform: string): string {
  if (remoteName === "wsl") return "WSL";
  if (remoteName) return `Remote: ${remoteName}`;
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  return "Linux";
}

/** Wie lange nach einer Installation auf die CLI gewartet wird. */
const WATCH_TIMEOUT_MS = 20 * 60 * 1000;
const WATCH_INTERVAL_MS = 3000;

export class SetupFlow implements vscode.Disposable {
  private running: Promise<void> | null = null;
  private watchTimer: NodeJS.Timeout | undefined;
  private readonly terminals = new Map<vscode.Terminal, "install" | "login">();
  private readonly disposables: vscode.Disposable[] = [];
  /** Benachrichtigung (zusätzlich zum Banner) nur einmal pro Fenster. */
  private notified = false;

  constructor(
    private readonly deps: SetupDeps,
    private readonly run: CliRunner = runCli,
    private readonly cliEnv: () => CliEnv = defaultCliEnv
  ) {
    this.disposables.push(
      vscode.window.onDidCloseTerminal((term) => {
        const kind = this.terminals.get(term);
        if (kind === undefined) return;
        this.terminals.delete(term);
        // Login beendet → Modelle neu laden; Installation → sofort prüfen.
        if (kind === "login") void this.deps.reconnect();
        else void this.checkInstalled();
      })
    );
  }

  private get env(): string {
    return environmentLabel(vscode.env.remoteName, process.platform);
  }

  /**
   * Stellt sicher, dass der Hintergrund-Dienst läuft (CLI finden, Version
   * prüfen, `service start`). Parallele Aufrufe teilen sich einen Lauf.
   */
  ensureService(reason: "auto" | "manual"): Promise<void> {
    if (this.running) return this.running;
    this.running = this.doEnsure(reason).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async doEnsure(reason: "auto" | "manual"): Promise<void> {
    const check = await checkCli(await this.deps.configuredCommand(), this.cliEnv(), this.run);
    switch (check.kind) {
      case "missing": {
        const installCommand = installPlan(this.cliEnv())?.commandLine;
        this.deps.log(`[Einrichtung] Keine OpenCode-CLI gefunden (${this.env}).`);
        this.deps.setIssue({ kind: "cli-missing", env: this.env, installCommand });
        if (reason === "auto")
          this.notifyOnce(t(this.deps.locale, "setupCliMissing", { env: this.env }), "install");
        return;
      }
      case "outdated":
        this.deps.log(`[Einrichtung] ${check.command}: Version ${check.version} ist zu alt.`);
        this.deps.setIssue({ kind: "cli-outdated", version: check.version });
        if (reason === "auto") {
          this.notifyOnce(
            t(this.deps.locale, "setupCliOutdated", { version: check.version }),
            "upgrade"
          );
        }
        return;
      case "broken":
        this.deps.log(`[Einrichtung] ${check.command} --version: ${check.message}`);
        this.deps.setIssue({ kind: "start-failed", message: check.message });
        return;
      case "ok":
        break;
    }
    this.deps.log(
      `[Dienst] OpenCode ${check.version} (${check.command}, Quelle: ${check.source}) – service start …`
    );
    this.deps.setIssue({ kind: "starting" });
    const res = await serviceCommand(check.command, "start", this.run);
    if (!res.ok) {
      this.deps.log(`[Dienst] Start fehlgeschlagen: ${res.message}`);
      this.deps.setIssue({ kind: "start-failed", message: res.message });
      return;
    }
    this.deps.log(`[Dienst] läuft${res.url ? `: ${res.url}` : ""}.`);
    this.deps.setIssue(null);
    await this.deps.reconnect();
  }

  /** Gefundene CLI (für Terminal-Befehle), null = keine. */
  async cliCommand(): Promise<string | null> {
    return locateCli(await this.deps.configuredCommand(), this.cliEnv())?.command ?? null;
  }

  /** `opencode service restart|stop`; true = erfolgreich. */
  async service(verb: "restart" | "stop"): Promise<boolean> {
    const cli = await this.cliCommand();
    if (!cli) {
      await this.ensureService("manual");
      return false;
    }
    if (verb === "restart") {
      void vscode.window.showInformationMessage(t(this.deps.locale, "setupServiceRestarting"));
    }
    this.deps.log(`[Dienst] service ${verb} …`);
    const res = await serviceCommand(cli, verb, this.run);
    if (!res.ok) {
      this.deps.log(`[Dienst] service ${verb} fehlgeschlagen: ${res.message}`);
      void vscode.window.showErrorMessage(
        t(this.deps.locale, "setupServiceFailed", { message: res.message })
      );
      return false;
    }
    this.deps.log(`[Dienst] service ${verb}: ok${res.url ? ` (${res.url})` : ""}.`);
    if (verb === "stop") {
      void vscode.window.showInformationMessage(t(this.deps.locale, "setupServiceStopped"));
    }
    await this.deps.reconnect();
    return true;
  }

  /** Aktion aus Banner, Benachrichtigung oder Befehl. */
  async runAction(action: SetupAction): Promise<void> {
    switch (action) {
      case "install": {
        const plan = installPlan(this.cliEnv());
        if (!plan) {
          await vscode.env.openExternal(vscode.Uri.parse(DOWNLOAD_URL));
          return;
        }
        if (plan.script) {
          await fs.writeFile(plan.script.path, plan.script.content, "utf8");
        }
        this.openTerminal("install", plan.commandLine);
        return;
      }
      case "upgrade": {
        const cli = await this.cliCommand();
        if (!cli) return this.runAction("install");
        // OpenCode 1 → 2: `upgrade --major` (Hinweis des offiziellen Installers).
        this.openTerminal(
          "install",
          terminalCommand(cli, ["upgrade", "--major"], process.platform)
        );
        return;
      }
      case "login": {
        const cli = await this.cliCommand();
        if (!cli) return this.ensureService("manual");
        this.openTerminal("login", terminalCommand(cli, ["auth", "login"], process.platform));
        return;
      }
      case "locateCli":
        await this.locateCli();
        return;
      case "download":
        await vscode.env.openExternal(vscode.Uri.parse(DOWNLOAD_URL));
        return;
      case "showLog":
        this.deps.showLog();
        return;
      case "retry":
        if (this.deps.getIssue()?.kind === "no-models") {
          await this.deps.reconnect();
          return;
        }
        this.stopWatching();
        await this.ensureService("manual");
        return;
    }
  }

  /** Dateiauswahl für die CLI; übernimmt sie als serverCommand (global). */
  private async locateCli(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      canSelectFolders: false,
      title: t(this.deps.locale, "setupLocateTitle"),
      openLabel: t(this.deps.locale, "setupLocateAction").replace(/…$/, ""),
      filters: process.platform === "win32" ? { Programs: ["exe", "cmd", "bat"] } : undefined
    });
    const file = picked?.[0]?.fsPath;
    if (!file) return;
    const check = await checkCli(file, this.cliEnv(), this.run);
    if (check.kind !== "ok") {
      const detail =
        check.kind === "outdated" ? check.version : check.kind === "broken" ? check.message : file;
      void vscode.window.showErrorMessage(t(this.deps.locale, "setupLocateInvalid", { detail }));
      return;
    }
    await vscode.workspace
      .getConfiguration("opencodeChat")
      .update("serverCommand", file, vscode.ConfigurationTarget.Global);
    this.deps.log(`[Einrichtung] serverCommand = ${file} (${check.version}).`);
    await this.ensureService("manual");
  }

  private openTerminal(kind: "install" | "login", commandLine: string): void {
    const term = vscode.window.createTerminal({
      name: kind === "install" ? "OpenCode Setup" : "OpenCode Login",
      // Windows: PowerShell fest, damit terminalCommand() passend quotet.
      ...(process.platform === "win32" && !vscode.env.remoteName
        ? { shellPath: "powershell.exe" }
        : {})
    });
    this.terminals.set(term, kind);
    term.show();
    term.sendText(commandLine);
    this.deps.log(`[Einrichtung] Terminal: ${commandLine}`);
    if (kind === "install") {
      this.deps.setIssue({ kind: "installing" });
      this.watchForCli();
    }
  }

  /** Nach einer Installation regelmäßig prüfen, bis die CLI (v2) da ist. */
  private watchForCli(): void {
    this.stopWatching();
    const deadline = Date.now() + WATCH_TIMEOUT_MS;
    this.watchTimer = setInterval(() => {
      if (Date.now() > deadline) {
        this.stopWatching();
        void this.ensureService("manual");
        return;
      }
      void this.checkInstalled();
    }, WATCH_INTERVAL_MS);
    this.watchTimer.unref?.();
  }

  private stopWatching(): void {
    if (this.watchTimer !== undefined) clearInterval(this.watchTimer);
    this.watchTimer = undefined;
  }

  /** Prüft (billig per Dateisuche, dann Version), ob die Installation fertig ist. */
  private async checkInstalled(): Promise<void> {
    if (this.running) return;
    const configured = await this.deps.configuredCommand();
    const installTerminalOpen = [...this.terminals.values()].includes("install");
    const ready =
      locateCli(configured, this.cliEnv()) !== null &&
      (await checkCli(configured, this.cliEnv(), this.run)).kind === "ok";
    // Fertig → Dienst starten. Terminal geschlossen, aber (noch) keine
    // brauchbare CLI → ensureService zeigt wieder den passenden Fehler.
    if (ready || !installTerminalOpen) {
      this.stopWatching();
      await this.ensureService("manual");
    }
  }

  private notifyOnce(text: string, primary: "install" | "upgrade"): void {
    if (this.notified) return;
    this.notified = true;
    const locale = this.deps.locale;
    const primaryLabel = t(
      locale,
      primary === "install" ? "setupInstallAction" : "setupUpgradeAction"
    );
    const locateLabel = t(locale, "setupLocateAction");
    void vscode.window
      .showWarningMessage(`OpenCode Chat: ${text}`, primaryLabel, locateLabel)
      .then((choice) => {
        if (choice === primaryLabel) void this.runAction(primary);
        else if (choice === locateLabel) void this.runAction("locateCli");
      });
  }

  dispose(): void {
    this.stopWatching();
    for (const d of this.disposables) d.dispose();
  }
}
