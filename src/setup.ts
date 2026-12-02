/**
 * Initial setup and self-healing of the server connection (VS Code side).
 *
 * Without an explicit server address the extension uses the official
 * OpenCode background service (`opencode service`, like the desktop app):
 * one instance per user and environment, independent of VS Code windows
 * and reloads – no orphaned server processes per window anymore, no
 * password reconciliation (the discovery reads it from `service.json`).
 *
 * If something is missing, the flow reports a SetupIssue to the chat
 * banner and the status bar, each with the matching action: install (in
 * the terminal, official installer), pick the CLI file, upgrade,
 * connect a provider, show the log. After an install the flow waits for
 * the CLI and then starts the service on its own.
 */
import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import * as net from "node:net";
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
  serviceSetPort,
  terminalCommand
} from "./opencodeCli";
import { t, type Locale } from "./i18n";
import type { SetupAction, SetupIssue } from "./protocol";

type TerminalKind = "install" | "login" | "update";

const TERMINAL_NAMES: Record<TerminalKind, string> = {
  install: "OpenCode Setup",
  login: "OpenCode Login",
  update: "OpenCode Update"
};

export interface SetupDeps {
  locale: Locale;
  /** Line to the server log ("OpenCode Server"). */
  log: (line: string) => void;
  showLog: () => void;
  /** Current value of opencodeChat.serverCommand. */
  configuredCommand: () => Promise<string>;
  getIssue: () => SetupIssue | null;
  setIssue: (issue: SetupIssue | null) => void;
  reconnect: () => void | Promise<void>;
}

/** Display name of the environment for messages. */
export function environmentLabel(remoteName: string | undefined, platform: string): string {
  if (remoteName === "wsl") return "WSL";
  if (remoteName) return `Remote: ${remoteName}`;
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  return "Linux";
}

/** How long to wait for the CLI after an installation. */
const WATCH_TIMEOUT_MS = 20 * 60 * 1000;
const WATCH_INTERVAL_MS = 3000;

export class SetupFlow implements vscode.Disposable {
  private running: Promise<void> | null = null;
  /** CLI accepted by the last successful check (reused for terminal/service commands). */
  private okCli: string | null = null;
  private watchTimer: NodeJS.Timeout | undefined;
  private readonly terminals = new Map<vscode.Terminal, TerminalKind>();
  /** Runs once the update terminal is closed (restart the service). */
  private afterUpdate: (() => void | Promise<void>) | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  /** Notification (in addition to the banner) only once per window. */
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
        // Login finished → reload models; install → check right away.
        if (kind === "login") void this.deps.reconnect();
        else if (kind === "update") {
          const after = this.afterUpdate;
          this.afterUpdate = undefined;
          void after?.();
        } else void this.checkInstalled();
      })
    );
  }

  private get env(): string {
    return environmentLabel(vscode.env.remoteName, process.platform);
  }

  /**
   * Makes sure the background service is running (find the CLI, check the
   * version, `service start`). Concurrent calls share one run.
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
    this.okCli = null;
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
    this.okCli = check.command;
    if (check.shadowed) {
      this.deps.log(
        `[Einrichtung] ${check.shadowed.command} (Version ${check.shadowed.version}) ist veraltet und steht im PATH vor ${check.command} – verwendet wird ${check.command}.`
      );
    }
    this.deps.log(
      `[Dienst] OpenCode ${check.version} (${check.command}, Quelle: ${check.source}) – service start …`
    );
    this.deps.setIssue({ kind: "starting" });
    const res = await serviceCommand(check.command, "start", this.run);
    if (!res.ok) {
      this.deps.log(`[Dienst] Start fehlgeschlagen:\n${indent(res.detail)}`);
      this.deps.setIssue({
        kind: "start-failed",
        message: res.message,
        ...(res.portInUse !== undefined ? { portInUse: res.portInUse } : {})
      });
      return;
    }
    this.deps.log(`[Dienst] läuft${res.url ? `: ${res.url}` : ""}.`);
    this.deps.setIssue(null);
    await this.deps.reconnect();
  }

  /** Found CLI (for terminal commands), null = none. */
  async cliCommand(): Promise<string | null> {
    // Prefer the CLI the last check accepted (may be a v2 binary behind an
    // old 1.x one on the PATH).
    if (this.okCli && this.cliEnv().exists(this.okCli)) return this.okCli;
    return locateCli(await this.deps.configuredCommand(), this.cliEnv())?.command ?? null;
  }

  /** `opencode service restart|stop`; true = successful. */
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
      this.deps.log(`[Dienst] service ${verb} fehlgeschlagen:\n${indent(res.detail)}`);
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

  /** Action from banner, notification, or command. */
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
        // OpenCode 1 → 2: `upgrade --major` (note from the official installer).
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
      case "changePort":
        await this.changePort();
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

  /** File picker for the CLI; adopts it as serverCommand (global). */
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

  /**
   * Update OpenCode in a terminal (`opencode upgrade`); `after` runs once the
   * terminal is closed (e.g. restart the background service).
   */
  async runUpdate(after: () => void | Promise<void>): Promise<boolean> {
    const cli = await this.cliCommand();
    if (!cli) return false;
    this.afterUpdate = after;
    this.openTerminal("update", terminalCommand(cli, ["upgrade"], process.platform));
    return true;
  }

  private openTerminal(kind: TerminalKind, commandLine: string): void {
    const term = vscode.window.createTerminal({
      name: TERMINAL_NAMES[kind],
      // Windows: fixed to PowerShell so terminalCommand() quotes accordingly.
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

  /** After an install, check regularly until the CLI (v2) is there. */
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

  /** Checks (cheap via file lookup, then version) whether the install is done. */
  private async checkInstalled(): Promise<void> {
    if (this.running) return;
    const configured = await this.deps.configuredCommand();
    const installTerminalOpen = [...this.terminals.values()].includes("install");
    const ready =
      locateCli(configured, this.cliEnv()) !== null &&
      (await checkCli(configured, this.cliEnv(), this.run)).kind === "ok";
    // Done → start the service. Terminal closed, but (still) no
    // usable CLI → ensureService shows the matching error again.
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

  /**
   * The service port is taken by another program (e.g. under WSL with
   * mirrored networking by a Windows process): pick a free port, store it
   * via `opencode service set port` and start the service again.
   */
  private async changePort(): Promise<void> {
    const cli = await this.cliCommand();
    if (!cli) return this.ensureService("manual");
    const port = await findFreePort();
    if (port === null) {
      this.deps.log("[Dienst] Kein freier Port gefunden.");
      return this.ensureService("manual");
    }
    this.deps.log(`[Dienst] service set port ${port} …`);
    this.deps.setIssue({ kind: "starting" });
    const res = await serviceSetPort(cli, port, this.run);
    if (!res.ok) {
      this.deps.log(`[Dienst] service set port fehlgeschlagen: ${res.message}`);
      this.deps.setIssue({ kind: "start-failed", message: res.message });
      return;
    }
    await this.ensureService("manual");
  }

  dispose(): void {
    this.stopWatching();
    for (const d of this.disposables) d.dispose();
  }
}

/** Indents multi-line CLI output for the log. */
function indent(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => "    " + l)
    .join("\n");
}

/**
 * A port that is free on 127.0.0.1 right now (asked from the OS), outside
 * the default service port; null if none could be bound.
 */
function findFreePort(): Promise<number | null> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(null));
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : null;
      srv.close(() => resolve(port));
    });
  });
}
