/**
 * Extension activation: wires ConfigService, LocalTitleStore and the
 * ChatController into VS Code – status bar, commands, sidebar webview and
 * editor panel. All chat logic lives in the vscode-free ChatController;
 * here only adapters (clipboard, editors, dialogs, workspace).
 */
import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import { existsSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ConfigService, explicitServerUrl, type ServerConfig } from "./config";
import { isCommandLine } from "./opencodeCli";
import { SetupFlow } from "./setup";
import { excerptFromPatch, reconstructFromPatch } from "./chat/patch";
import { normalizeWorkspacePath } from "./chat/paths";
import { LocalTitleStore } from "./chat/sessions";
import { exportFileName } from "./chat/insights";
import { resolveLocale, t, type Locale } from "./i18n";
import { ChatController, type ChatControllerActions, type WebviewLike } from "./chatController";
import {
  readTodoSetting,
  runCatalogAction,
  sendCatalog,
  writeTodoSetting,
  type CatalogDeps
} from "./catalogUi";
import type { CatalogAction, CatalogTab, SetupAction, SetupIssue } from "./protocol";
import { DiagnosticLog } from "./diagnostics";
import { buildAuthHeader, buildClient } from "./server/client";
import {
  LOCAL_HOSTS,
  ServerProcess,
  isInsecureRemoteUrl,
  parseGeneratedPassword,
  parseServerTarget
} from "./serverProcess";
import type { AttachmentRef, ConnectionStatus, FilePayload } from "./protocol";

export function activate(context: vscode.ExtensionContext): void {
  const config = new ConfigService(context);
  const titles = new LocalTitleStore(context.workspaceState);
  // UI language follows the VS Code display language (base language); default English.
  const locale: Locale = resolveLocale(vscode.env.language);

  // Editor tabs per session: webview -> panel plus a title cache for the
  // tab headings (maintained from onSessionsChanged). The tabs are custom
  // editors (see ChatEditorProvider) – unlike WebviewPanels they are part
  // of the editor group state and therefore survive a window reload.
  const editorPanels = new Map<vscode.Webview, vscode.WebviewPanel>();
  const sessionTitles = new Map<string, string>();

  /**
   * Opens (or focuses) the editor tab for a session. `initial`:
   * undefined = globally active session, null = empty chat, string =
   * exactly this session. Same session = same URI → an already open tab
   * is focused instead of being created twice.
   */
  function openChatInEditor(initial?: string | null): void {
    const sessionID = initial === undefined ? controller.getActiveSessionID() : initial;
    void vscode.commands.executeCommand(
      "vscode.openWith",
      chatTabUri(sessionID),
      ChatEditorProvider.viewType
    );
  }

  /**
   * Opens a new, EMPTY chat tab (+ button): every click gets its own URI
   * (nonce) so VS Code does not focus the already open empty tab – same
   * URI means same tab.
   */
  function openNewChatTab(): void {
    void vscode.commands.executeCommand(
      "vscode.openWith",
      chatTabUri(null, randomBytes(4).toString("hex")),
      ChatEditorProvider.viewType
    );
  }

  // The closures reach back to helpers defined later – they only run on
  // user invocation, by which point everything is initialized.
  const actions = createActions(
    (initial) => openChatInEditor(initial),
    () => openNewChatTab(),
    () => void restartServerCommand(),
    locale,
    () => void setServerPasswordCommand(),
    () => void setServerUrlCommand(),
    context.globalState,
    {
      open: (what, target) => sendCatalog(catalogDeps(), what, target),
      action: (a, t) => runCatalogAction(catalogDeps(), a, t)
    },
    (a) => setup.runAction(a),
    (enabled) => setTodoCommand(enabled),
    // Search bar open → Esc closes the search instead of stopping the answer.
    (open) => void vscode.commands.executeCommand("setContext", "opencodeChat.searchOpen", open)
  );
  // Worktree of a chat: open its folder in a new window. The workspace URI
  // keeps scheme/authority (WSL/remote), only the path changes.
  actions.openFolder = async (directory) => {
    const base = vscode.workspace.workspaceFolders?.[0]?.uri;
    const uri = base
      ? base.with({ path: vscode.Uri.file(directory).path })
      : vscode.Uri.file(directory);
    await vscode.commands.executeCommand("vscode.openFolder", uri, { forceNewWindow: true });
  };
  // Server reports a newer OpenCode: offer `opencode upgrade` in a terminal,
  // the server restarts once the terminal is closed.
  actions.offerUpdate = async (version) => {
    const choice = await vscode.window.showInformationMessage(
      t(locale, "updateAvailable", { version }),
      t(locale, "updateNow")
    );
    if (choice !== t(locale, "updateNow")) return;
    if (await setup.runUpdate(() => restartServerCommand())) {
      void vscode.window.showInformationMessage(t(locale, "updateStarted"));
    }
  };

  /** Dependencies of the management modal (skills / MCP, src/catalogUi.ts). */
  function catalogDeps(): CatalogDeps {
    return {
      controller,
      locale,
      // Found CLI (also outside PATH), otherwise the setting.
      serverCommand: async () => {
        const cli = await setup.cliCommand();
        return cli && !/\s/.test(cli) ? cli : (await config.get()).serverCommand;
      },
      login: () => setup.runAction("login"),
      openUrl: async (url) => {
        await vscode.env.openExternal(vscode.Uri.parse(url));
      }
    };
  }

  /** Command palette: show the sidebar and open the modal there. */
  function showCatalog(what: CatalogTab): void {
    void vscode.commands.executeCommand("workbench.view.extension.opencodeChat");
    controller.showCatalog(what);
  }
  // Remove the private tmp directory of the attachments on deactivation.
  context.subscriptions.push({ dispose: () => removeAttachmentDir() });

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, diffDocuments)
  );

  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  context.subscriptions.push(statusItem);

  const serverLog = vscode.window.createOutputChannel("OpenCode Server");
  context.subscriptions.push(serverLog);
  const diag = new DiagnosticLog();
  context.subscriptions.push(diag);
  const server = new ServerProcess();
  context.subscriptions.push({ dispose: () => server.dispose() });

  // VS Code patches globalThis.fetch in the extension host (proxy-agent).
  // We log whether the patch is active – for connection problems that is
  // often the relevant environment difference compared to a plain Node.
  const patchedFetch = (globalThis as { __vscodeOriginalFetch?: unknown }).__vscodeOriginalFetch;
  diag.log(
    `Aktivierung: node=${process.version}, Extension=${context.extension?.packageJSON?.version ?? "?"}, ` +
      `VS-Code-Fetch-Patch aktiv=${patchedFetch ? "ja" : "nein"}`
  );

  /**
   * Self-probe: raw fetch with auth header against the session endpoint,
   * independent of the SDK. Shows whether the extension host can get HTTP
   * traffic to the target at all and how the server responds
   * (status/latency/error+cause).
   */
  const runFetchProbe = async (reason: string): Promise<void> => {
    let cfg;
    try {
      cfg = await config.get();
    } catch {
      diag.log(`[Probe/${reason}] Konfiguration nicht lesbar.`);
      return;
    }
    const url = `${cfg.baseUrl.replace(/\/+$/, "")}/api/session?limit=1`;
    const headers: Record<string, string> = {};
    if (cfg.password) headers.Authorization = buildAuthHeader(cfg.password);
    diag.log(`[Probe/${reason}] GET ${url} …`);
    const t0 = Date.now();
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
      const latency = Date.now() - t0;
      if (res.ok) {
        await res.arrayBuffer().catch(() => undefined);
        diag.log(`[Probe/${reason}] OK: HTTP ${res.status} in ${latency} ms`);
      } else {
        const body = (await res.text().catch(() => "")).slice(0, 200);
        diag.log(`[Probe/${reason}] HTTP ${res.status} in ${latency} ms: ${body}`);
      }
    } catch (err) {
      const cause = (err as { cause?: unknown } | null)?.cause;
      const causeTxt = cause
        ? cause instanceof Error
          ? ` | cause: ${cause.name}: ${cause.message}`
          : ` | cause: ${String(cause)}`
        : "";
      diag.log(
        `[Probe/${reason}] Fehlschlag nach ${Date.now() - t0} ms: ` +
          `${err instanceof Error ? err.name + ": " + err.message : String(err)}` +
          causeTxt
      );
    }
  };

  // Auto-start state: at most one automatic start attempt per "episode"
  // (transition to unreachable); no immediate restart after a manual stop.
  let lastStatus: ConnectionStatus | undefined;
  let lastDetail: string | undefined;
  let lastBusy = false;
  let autoStartTried = false;

  const refreshStatusBar = (): void => {
    if (lastStatus === undefined) return;
    updateStatusBar(
      statusItem,
      lastStatus,
      lastDetail,
      lastBusy,
      server.isRunning(),
      locale,
      controller.getSetupIssue()
    );
  };

  // Initial setup / background service (src/setup.ts). The closures only
  // reach the controller after it has been initialized.
  const setup = new SetupFlow({
    locale,
    log: (line) => serverLog.appendLine(line),
    showLog: () => serverLog.show(true),
    configuredCommand: async () => (await config.get()).serverCommand,
    getIssue: () => controller.getSetupIssue(),
    setIssue: (issue) => {
      controller.setSetupIssue(issue);
      refreshStatusBar();
    },
    reconnect: () => controller.reconnect()
  });
  context.subscriptions.push(setup);

  /**
   * Service mode: no explicit server address and no command for another
   * environment (`wsl.exe -e …`) → the official background service
   * (`opencode service`) instead of a private server process per window.
   */
  const serviceMode = (cfg: ServerConfig): boolean =>
    explicitServerUrl() === null && !isCommandLine(cfg.serverCommand, existsSync);

  const controller = new ChatController({
    config,
    titles,
    // A server this window started stops with it: scheduled prompts then run late.
    serverLifetime: () => (server.isRunning() ? "window" : undefined),
    workspaceState: context.workspaceState,
    actions,
    locale,
    getWorkspace: () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      // Drive letter upper-case, as in OpenCode itself (Windows, see paths.ts).
      return folder ? { name: folder.name, path: normalizeWorkspacePath(folder.uri.fsPath) } : null;
    },
    onStatus: (status, detail, busy) => {
      const previous = lastStatus;
      lastStatus = status;
      lastDetail = detail;
      lastBusy = busy;
      if (status === "connected") {
        autoStartTried = false;
        if (previous !== "connected") void refreshTodoSetting();
        // Connected: setup hints (except "no models") are done.
        const issue = controller.getSetupIssue();
        if (issue && issue.kind !== "no-models") controller.setSetupIssue(null);
      } else if (status === "unreachable" && previous !== "unreachable") {
        diag.log(`Server nicht erreichbar (Detail: ${detail ?? "n/a"}) – Fetch-Selbstprobe…`);
        void runFetchProbe("unreachable");
        if (!autoStartTried) void tryAutoStart(false);
      } else if (status === "auth-error" && previous !== "auth-error" && !autoStartTried) {
        // Service mode: a foreign/stray server on the default port
        // (wrong password) is not repaired but worked around – the
        // background service takes over.
        void tryAutoStart(true);
      }
      refreshStatusBar();
    },
    onSessionsChanged: (sessions) => {
      for (const s of sessions) sessionTitles.set(s.id, s.localTitle ?? s.title);
    },
    onWebviewSessionChanged: (webview, sessionID) => {
      const panel = editorPanels.get(webview as vscode.Webview);
      if (!panel) return;
      panel.title =
        sessionID === null
          ? t(locale, "newChatTabTitle")
          : (sessionTitles.get(sessionID) ?? "OpenCode Chat");
    },
    notify: (text, kind) => {
      if (kind === "error") void vscode.window.showErrorMessage(text);
      else void vscode.window.showInformationMessage(text);
    },
    log: (message) => diag.log(message)
  });

  context.subscriptions.push({ dispose: () => controller.dispose() });
  context.subscriptions.push(config);
  config.startWatching();
  // Warning for a cleartext password to a remote host – once per URL per window.
  const warnedInsecureUrls = new Set<string>();
  const warnIfInsecure = (baseUrl: string, password: string | undefined): void => {
    if (!password || warnedInsecureUrls.has(baseUrl) || !isInsecureRemoteUrl(baseUrl)) return;
    warnedInsecureUrls.add(baseUrl);
    void vscode.window.showWarningMessage(t(locale, "insecureServerUrl", { url: baseUrl }));
  };
  void config.get().then((cfg) => warnIfInsecure(cfg.baseUrl, cfg.password));
  context.subscriptions.push(
    config.onDidChange(() => {
      void (async () => {
        const cfg = await config.get();
        warnIfInsecure(cfg.baseUrl, cfg.password);
        const target = parseServerTarget(cfg.baseUrl);
        // Is an extension-started server running with a different password
        // than the current one? OpenCode cannot re-authenticate at runtime
        // – the server is restarted. Only if the configured target is
        // exactly this (managed) server – another target (e.g. a detected
        // external service) is not "repaired" by a restart.
        // `managedPassword` may also be undefined here (e.g. if the
        // generated password of the server line was not readable):
        // undefined ≠ new password is a change as well.
        if (
          server.isRunning() &&
          target !== null &&
          target.port === managedPort &&
          cfg.password !== managedPassword
        ) {
          serverLog.appendLine(
            "[Passwort] Gespeichertes Passwort weicht vom laufenden Server ab – Neustart…"
          );
          pendingRestart = cfg.password ?? null;
          server.stop();
          if (!server.isRunning()) {
            // Process already exited: restart immediately. If a process is
            // already running after the stop, onExit took over the restart.
            const restartPassword = pendingRestart;
            pendingRestart = undefined;
            launchServer(cfg, target, restartPassword ?? undefined, "restart");
          }
          return;
        }
        void controller.reconnect();
      })();
    })
  );

  // Password the running extension server actually uses (either the
  // stored one or a server-generated one that was adopted).
  let managedPassword: string | undefined;
  // Port of the managed server (only set while it runs); for the
  // password restart check in the config-change handler.
  let managedPort: number | undefined;
  // Restart after a password change while the old process still runs:
  // null = without password (server generates a new one),
  // undefined = nothing pending.
  let pendingRestart: string | null | undefined;

  /**
   * Starts the server process. `reason`: "auto" = auto-start (localhost
   * only, setting enabled), "manual" = triggered by the user, "restart" =
   * restart after a password change. Without a password the server
   * generates one; it is read from the server output and stored in the
   * SecretStorage – no manual entry is needed.
   */
  const launchServer = (
    cfg: Awaited<ReturnType<ConfigService["get"]>>,
    target: { port: number },
    password: string | undefined,
    reason: "auto" | "manual" | "restart"
  ): void => {
    autoStartTried = true;
    const commandName = cfg.serverCommand || "opencode";
    const reasonLabel =
      reason === "auto" ? "Auto-Start" : reason === "manual" ? "Manueller Start" : "Neustart";
    managedPassword = password;
    managedPort = target.port;
    let capturedGenerated = false;
    const result = server.start({
      port: target.port,
      password,
      command: commandName,
      onOutput: (line) => {
        serverLog.appendLine(line);
        if (password === undefined && !capturedGenerated) {
          const generated = parseGeneratedPassword(line);
          if (generated !== undefined) {
            capturedGenerated = true;
            // Set before setPassword: the onDidChange comparison sees
            // equality and does not trigger a second restart.
            managedPassword = generated;
            serverLog.appendLine(
              "[Passwort] Vom Server generiertes Passwort übernommen und gespeichert."
            );
            void (async () => {
              await config.setPassword(generated);
              if (controller.getStatus() !== "connected") {
                void controller.reconnect();
              }
            })();
          }
        }
      },
      onError: (message) => {
        managedPassword = undefined;
        managedPort = undefined;
        const hint = /ENOENT/i.test(message) ? `\n${t(locale, "serverEnoentHint")}` : "";
        void vscode.window.showErrorMessage(t(locale, "serverStartError", { message }) + hint);
      },
      onExit: (code, signal) => {
        serverLog.appendLine(
          `[Server beendet: code=${code ?? "null"}, signal=${signal ?? "null"}]`
        );
        managedPassword = undefined;
        managedPort = undefined;
        const restartPassword = pendingRestart;
        pendingRestart = undefined;
        if (restartPassword !== undefined) {
          serverLog.appendLine("[Neustart] Server wird mit dem neuen Passwort neu gestartet…");
          void (async () => {
            const freshCfg = await config.get();
            const freshTarget = parseServerTarget(freshCfg.baseUrl) ?? target;
            launchServer(freshCfg, freshTarget, restartPassword ?? undefined, "restart");
          })();
          return;
        }
        const label = t(
          locale,
          reason === "auto" ? "serverExitedAutoLabel" : "serverExitedManualLabel"
        );
        const notify =
          reason === "auto" ? vscode.window.showErrorMessage : vscode.window.showWarningMessage;
        void notify(
          t(locale, "serverExited", { label, code: code ?? "null" }) +
            (reason === "auto" ? ` ${t(locale, "serverExitedDetailsSuffix")}` : "")
        );
      }
    });
    if (result.started) {
      serverLog.appendLine(
        `[${reasonLabel}] ${commandName} serve --port ${target.port} gestartet.`
      );
      void vscode.window.showInformationMessage(
        reason === "auto"
          ? t(locale, "serverStartedAuto")
          : t(locale, "serverStartedManual", { port: target.port })
      );
      void controller.reconnect();
      // The server needs a moment to boot; until the connection is up
      // (or the server stops), retry regularly – a slow cold start must
      // not leave the status as "unreachable".
      const retry = setInterval(() => {
        if (!server.isRunning() || controller.getStatus() === "connected") {
          clearInterval(retry);
          return;
        }
        void controller.reconnect();
      }, 5000);
      retry.unref?.();
    } else if (result.reason === "spawn-error") {
      void vscode.window.showErrorMessage(t(locale, "serverStartError", { message: result.error }));
    }
  };

  const tryAutoStart = async (authError: boolean): Promise<void> => {
    try {
      const cfg = await config.get();
      if (!cfg.autoStartServer) return;
      // Detected external service (e.g. the OpenCode desktop app): its
      // port is random and belongs to the app – do not start a second
      // server.
      if (cfg.discoveredService) return;
      if (serviceMode(cfg)) {
        autoStartTried = true;
        await setup.ensureService("auto");
        return;
      }
      if (authError) return;
      const target = parseServerTarget(cfg.baseUrl);
      if (!target || !LOCAL_HOSTS.has(target.host)) return;
      launchServer(cfg, target, cfg.password, "auto");
    } catch {
      // Auto-start must never disturb the chat logic.
    }
  };

  /**
   * Manual start. Without a stored password the server generates one;
   * the extension reads it from the server output and stores it in the
   * SecretStorage – no password entry is needed.
   */
  const startServerCommand = async (): Promise<void> => {
    const cfg = await config.get();
    if (serviceMode(cfg) && !server.isRunning()) {
      await setup.ensureService("manual");
      return;
    }
    const target = parseServerTarget(cfg.baseUrl);
    if (!target) {
      void vscode.window.showErrorMessage(t(locale, "serverUrlInvalid", { url: cfg.baseUrl }));
      return;
    }
    if (server.isRunning()) {
      void vscode.window.showInformationMessage(t(locale, "serverAlreadyRunning"));
      void controller.reconnect();
      return;
    }
    // Already running outside the extension? Then do not start a second one.
    const probe = await fetch(cfg.baseUrl, {
      method: "GET",
      signal: AbortSignal.timeout(1500)
    }).catch(() => null);
    if (probe !== null) {
      void vscode.window.showInformationMessage(t(locale, "portInUse"));
      void controller.reconnect();
      return;
    }
    launchServer(cfg, target, cfg.password, "manual");
  };

  /**
   * Manual server restart: the managed process is terminated and started
   * again immediately via the onExit callback – this way it picks up the
   * current opencode configuration (e.g. after an API key change in
   * ~/.config/opencode/opencode.json). A server started from outside on
   * the port is left untouched.
   */
  const restartServerCommand = async (): Promise<void> => {
    const cfg = await config.get();
    if (serviceMode(cfg) && !server.isRunning()) {
      // Background service: `opencode service restart` (reloads the configuration).
      if (cfg.discoveredService) await setup.service("restart");
      else await setup.ensureService("manual");
      return;
    }
    const target = parseServerTarget(cfg.baseUrl);
    if (!target) {
      void vscode.window.showErrorMessage(t(locale, "serverUrlInvalid", { url: cfg.baseUrl }));
      return;
    }
    if (server.isRunning()) {
      // Same mechanism as the restart after a password change: onExit
      // restarts the server with the same password.
      pendingRestart = managedPassword ?? null;
      serverLog.appendLine("[Neustart] Manueller Neustart angefordert.");
      void vscode.window.showInformationMessage(t(locale, "serverRestarting"));
      server.stop();
      return;
    }
    const probe = await fetch(cfg.baseUrl, {
      method: "GET",
      signal: AbortSignal.timeout(1500)
    }).catch(() => null);
    if (probe !== null) {
      void vscode.window.showWarningMessage(t(locale, "externalServerNotRestartable"));
      return;
    }
    launchServer(cfg, target, cfg.password, "manual");
  };

  /** Password input box (masked); undefined = aborted by the user. */
  const promptForPassword = (): Thenable<string | undefined> =>
    vscode.window.showInputBox({
      password: true,
      prompt: t(locale, "passwordInputPrompt"),
      placeHolder: "OPENCODE_SERVER_PASSWORD"
    });

  /**
   * Sets the server password in SecretStorage (command and webview
   * action "setPassword"). With a running server the config change
   * triggers the automatic restart.
   */
  const setServerPasswordCommand = async (): Promise<void> => {
    const pw = await promptForPassword();
    if (pw === undefined) return;
    await config.setPassword(pw);
    // A non-empty setting shadows the secret – point that out without
    // displaying any password.
    const setting = vscode.workspace.getConfiguration("opencodeChat").get<string>("password", "");
    if (setting !== "" && setting !== pw) {
      void vscode.window.showWarningMessage(t(locale, "passwordSettingShadows"));
    }
  };

  /** Workspace folder (like getWorkspace), for project configurations. */
  const workspaceFolder = (): string | undefined => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    return folder ? normalizeWorkspacePath(folder.uri.fsPath) : undefined;
  };

  /** Reads and reports the todo list state from opencode.json. */
  const refreshTodoSetting = async (): Promise<void> => {
    try {
      controller.setTodoEnabled((await readTodoSetting(workspaceFolder())).enabled);
    } catch (err) {
      diag.log(`experimental.todo nicht lesbar: ${err instanceof Error ? err.message : err}`);
    }
  };

  /**
   * Toggle the todo list (`experimental.todo`, tool `todowrite`): writes
   * to the file that sets the value, otherwise to the global
   * configuration. The server reloads it itself after a few seconds.
   */
  const setTodoCommand = async (enabled: boolean): Promise<void> => {
    try {
      const res = await writeTodoSetting(workspaceFolder(), enabled);
      controller.setTodoEnabled(res.enabled);
      const files = res.files.join(", ");
      serverLog.appendLine(`[Konfiguration] experimental.todo = ${enabled} (${files})`);
      void vscode.window.showInformationMessage(
        t(locale, enabled ? "todoEnabledInfo" : "todoDisabledInfo", { file: files })
      );
    } catch (err) {
      void vscode.window.showErrorMessage(
        t(locale, "todoWriteError", { message: err instanceof Error ? err.message : String(err) })
      );
    }
  };

  /**
   * Sets the server address manually (command and webview action
   * "setServerUrl"). An empty input removes the setting – automatic
   * service detection (desktop app) kicks in again. The config change
   * triggers the reconnect automatically.
   */
  const setServerUrlCommand = async (): Promise<void> => {
    const current = await config
      .get()
      .then((c) => c.baseUrl)
      .catch(() => "");
    const cfg = vscode.workspace.getConfiguration("opencodeChat");
    const input = await vscode.window.showInputBox({
      prompt: t(locale, "serverUrlInputPrompt"),
      placeHolder: current || "http://127.0.0.1:4096",
      // Only prefill an explicitly set address: the detected service
      // address has a random port – accepting it with Enter would
      // permanently disable detection. It is shown as a placeholder.
      value: explicitServerUrl() ?? "",
      validateInput: (v) => {
        const value = v.trim();
        if (value === "") return null; // empty = back to detection
        try {
          const u = new URL(value);
          return u.protocol === "http:" || u.protocol === "https:"
            ? null
            : t(locale, "serverUrlHttpOnly");
        } catch {
          return t(locale, "serverUrlInputInvalid");
        }
      }
    });
    if (input === undefined) return;
    const value = input.trim();
    // Update in the same scope the user set the value in (a workspace
    // value would otherwise take precedence over the global write).
    const inspect = cfg.inspect<string>("serverUrl");
    const target =
      inspect?.workspaceFolderValue !== undefined
        ? vscode.ConfigurationTarget.WorkspaceFolder
        : inspect?.workspaceValue !== undefined
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global;
    if (value === "") {
      await cfg.update("serverUrl", undefined, target);
      void vscode.window.showInformationMessage(t(locale, "serverUrlCleared"));
    } else {
      await cfg.update("serverUrl", value, target);
      void vscode.window.showInformationMessage(t(locale, "serverUrlSaved"));
    }
  };

  const viewProvider = new ChatViewProvider(context, controller, locale);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, viewProvider)
  );

  const editorProvider = new ChatEditorProvider(
    context,
    controller,
    sessionTitles,
    editorPanels,
    locale
  );
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(ChatEditorProvider.viewType, editorProvider, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );

  // Repair of broken tabs from before the Custom Editor registration:
  // "open chat in editor" fell back to the text editor back then because
  // the custom editor had no selector yet. These tabs are persisted in
  // the window state, throw "Unable to resolve resource" on every reload
  // and cannot be opened from the text editor. As soon as such a tab is
  // visible, the correct chat tab (with the session from the URI) is
  // opened for it and the broken tab is closed. Healthy chat tabs are
  // custom editor tabs (`TabInputCustom`), not text tabs, and stay untouched.
  const repairBrokenChatTabs = (): void => {
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const input = tab.input;
        if (!(input instanceof vscode.TabInputText)) continue;
        if (input.uri.scheme !== CHAT_TAB_SCHEME) continue;
        openChatInEditor(sessionFromChatTab(input.uri));
        void vscode.window.tabGroups.close(tab);
      }
    }
  };
  repairBrokenChatTabs();
  context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(repairBrokenChatTabs));

  context.subscriptions.push(
    vscode.commands.registerCommand("opencodeChat.open", () => {
      // Icon in the editor title bar: opens the chat in the right panel
      // (auxiliary bar) or focuses it. Uses the automatically registered
      // open command of the view container
      // (workbench.view.extension.<container ID>): auxiliary bar closed
      // or unfocused → open + focus; already focused → focus into the
      // active editor group (VS Code's default toggle).
      void vscode.commands.executeCommand("workbench.view.extension.opencodeChat");
      controller.requestFocusInput();
    }),
    vscode.commands.registerCommand("opencodeChat.openEditor", () => {
      // Focus the existing tab for the active session (same URI),
      // otherwise create a new one.
      openChatInEditor();
      controller.requestFocusInput();
    }),
    vscode.commands.registerCommand("opencodeChat.newChat", () => {
      // New tab in the right panel (auxiliary bar), not in the editor tab strip.
      void vscode.commands.executeCommand("workbench.view.extension.opencodeChat");
      controller.createPanelTab(null);
      controller.focusPanelInput();
    }),
    vscode.commands.registerCommand("opencodeChat.newWorktreeChat", async () => {
      // The form lives in the chat list: the active editor chat tab,
      // otherwise the sidebar.
      const active = [...editorPanels.values()].find((p) => p.active);
      if (!active) await vscode.commands.executeCommand("workbench.view.extension.opencodeChat");
      controller.openWorktreeModal(active?.webview);
    }),
    vscode.commands.registerCommand("opencodeChat.scheduledPrompts", async () => {
      const active = [...editorPanels.values()].find((p) => p.active);
      if (!active) await vscode.commands.executeCommand("workbench.view.extension.opencodeChat");
      controller.openAutomations(active?.webview);
    }),
    vscode.commands.registerCommand("opencodeChat.backgroundTasks", async () => {
      const active = [...editorPanels.values()].find((p) => p.active);
      if (!active) await vscode.commands.executeCommand("workbench.view.extension.opencodeChat");
      controller.openJobs(active?.webview);
    }),
    vscode.commands.registerCommand("opencodeChat.findInChat", () => {
      // Active chat tab in the editor, otherwise the sidebar.
      const active = [...editorPanels.values()].find((p) => p.active);
      controller.openSearch(active?.webview);
    }),
    vscode.commands.registerCommand("opencodeChat.stop", () => {
      void controller.stop();
    }),
    vscode.commands.registerCommand("opencodeChat.reconnect", () => {
      void controller.reconnect();
    }),
    vscode.commands.registerCommand(
      "opencodeChat.setServerPassword",
      () => void setServerPasswordCommand()
    ),
    vscode.commands.registerCommand("opencodeChat.setServerUrl", () => void setServerUrlCommand()),
    vscode.commands.registerCommand("opencodeChat.checkSetup", async () => {
      await vscode.commands.executeCommand("workbench.view.extension.opencodeChat");
      const cfg = await config.get();
      if (cfg.discoveredService || !serviceMode(cfg)) {
        await controller.reconnect();
        return;
      }
      await setup.ensureService("manual");
    }),
    vscode.commands.registerCommand("opencodeChat.startServer", () => startServerCommand()),
    vscode.commands.registerCommand(
      "opencodeChat.restartServer",
      () => void restartServerCommand()
    ),
    vscode.commands.registerCommand("opencodeChat.stopServer", async () => {
      if (!server.isRunning()) {
        const cfg = await config.get();
        if (serviceMode(cfg) && cfg.discoveredService) {
          autoStartTried = true; // do not auto-start again immediately
          await setup.service("stop");
          return;
        }
        void vscode.window.showInformationMessage(t(locale, "noManagedServer"));
        return;
      }
      autoStartTried = true; // no auto-restart right after a manual stop
      managedPassword = undefined;
      managedPort = undefined;
      pendingRestart = undefined;
      serverLog.appendLine("[Manueller Stop] Server wird beendet.");
      server.stop();
      void vscode.window.showInformationMessage(t(locale, "serverStopped"));
    }),
    vscode.commands.registerCommand("opencodeChat.diagnose", () => {
      void (async () => {
        diag.reveal();
        diag.log("=== Diagnose manuell angestoßen ===");
        let cfg;
        try {
          cfg = await config.get();
        } catch {
          cfg = undefined;
        }
        diag.log(
          `node=${process.version}, VS-Code-Fetch-Patch aktiv=${patchedFetch ? "ja" : "nein"}, ` +
            `Ziel=${cfg?.baseUrl ?? "?"}, ` +
            `Passwort=${cfg?.password ? "vorhanden" : "keins"}, ` +
            `Server-Prozess=${server.isRunning() ? "läuft" : "läuft nicht"}, ` +
            `Controller-Status=${controller.getStatus()}`
        );
        await runFetchProbe("manuell");
        // SDK check: session list over the same path as the ping.
        try {
          const client = buildClient({ baseUrl: cfg?.baseUrl ?? "", password: cfg?.password });
          const t0 = Date.now();
          const res = await client.v2.session.list({ order: "desc", limit: 1 });
          if (res.error !== undefined || res.data === undefined) {
            diag.log(
              `[SDK] session.list Fehlschlag: ${JSON.stringify(res.error ?? res).slice(0, 300)}`
            );
          } else {
            const payload = res.data as { data?: unknown[] };
            const count = Array.isArray(payload.data) ? payload.data.length : -1;
            diag.log(`[SDK] session.list OK in ${Date.now() - t0} ms (${count} Einträge)`);
          }
        } catch (err) {
          diag.log(
            `[SDK] session.list Fehlschlag: ` +
              `${err instanceof Error ? err.message : String(err)}`
          );
        }
        // SSE test: first event within 5 s.
        try {
          const client = buildClient({ baseUrl: cfg?.baseUrl ?? "", password: cfg?.password });
          const t0 = Date.now();
          const sub = await client.v2.event.subscribe({ signal: AbortSignal.timeout(5000) });
          let firstType: string | null = null;
          for await (const ev of sub.stream) {
            firstType = typeof ev.type === "string" ? ev.type : null;
            break;
          }
          diag.log(`[SSE] erstes Event: ${firstType ?? "kein"} in ${Date.now() - t0} ms`);
        } catch (err) {
          diag.log(`[SSE] Fehlschlag: ${err instanceof Error ? err.message : String(err)}`);
        }
        diag.log("=== Diagnose abgeschlossen ===");
        void vscode.window.showInformationMessage(t(locale, "diagInfo"));
      })();
    }),
    vscode.commands.registerCommand("opencodeChat.attachSelection", () => {
      void controller.attachSelection();
    }),
    vscode.commands.registerCommand("opencodeChat.manageSkills", () => showCatalog("skills")),
    vscode.commands.registerCommand("opencodeChat.manageMcp", () => showCatalog("mcp")),
    vscode.commands.registerCommand("opencodeChat.copyMessage", async () => {
      const text = controller.getLastAssistantText();
      if (!text) {
        void vscode.window.showInformationMessage(t(locale, "noAnswerToCopy"));
        return;
      }
      await vscode.env.clipboard.writeText(text);
    }),
    vscode.commands.registerCommand("opencodeChat.insertAtCursor", async () => {
      const text = controller.getLastAssistantText();
      if (!text) {
        void vscode.window.showInformationMessage(t(locale, "noAnswerToInsert"));
        return;
      }
      await actions.insertAtCursor(text);
    }),
    vscode.commands.registerCommand("opencodeChat.openCodeFile", async () => {
      const text = controller.getLastAssistantText();
      if (!text) {
        void vscode.window.showInformationMessage(t(locale, "noAnswer"));
        return;
      }
      const { code, language } = singleCodeBlock(text);
      await actions.openCodeFile(code, language);
    })
  );

  // Target configuration into the diagnostic logs (after config changes
  // the controller logs it again as well, see connection attempt).
  void (async () => {
    try {
      const cfg = await config.get();
      diag.log(
        `Ziel: ${cfg.baseUrl}` +
          (cfg.discoveredService ? " (erkannter Service)" : "") +
          ` (Timeout ${cfg.timeoutMs} ms, ` +
          `Passwort: ${cfg.password ? "vorhanden" : "keins"}, ` +
          `Auto-Start: ${cfg.autoStartServer ? "an" : "aus"}, ` +
          `serverCommand: ${cfg.serverCommand})`
      );
    } catch {
      diag.log("Ziel-Konfiguration konnte nicht gelesen werden.");
    }
  })();

  // Auto-attachments: the active file + the editor selection become
  // composer chips (per session in the controller; × discards them for
  // the session). Selection events fire constantly while dragging the
  // selection – hence debounced; context changes are sparser (50 ms).
  let editorContextTimer: ReturnType<typeof setTimeout> | undefined;
  const pushEditorContext = (): void => {
    void (async () => {
      const [file, selection] = await Promise.all([attachActiveFile(), attachSelectionAction()]);
      controller.setEditorContext(file?.[0] ?? null, selection?.[0] ?? null);
    })();
  };
  const scheduleEditorContext = (delayMs: number): void => {
    if (editorContextTimer) clearTimeout(editorContextTimer);
    editorContextTimer = setTimeout(() => {
      editorContextTimer = undefined;
      pushEditorContext();
    }, delayMs);
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => scheduleEditorContext(50)),
    vscode.window.onDidChangeTextEditorSelection(() => scheduleEditorContext(150)),
    {
      dispose: () => {
        if (editorContextTimer) clearTimeout(editorContextTimer);
      }
    }
  );
  pushEditorContext();

  void controller.reconnect();

  // Self-probe with delay: independent of the controller, it shows whether
  // the extension host can get HTTP traffic to the target at all.
  const probeTimer = setTimeout(() => void runFetchProbe("aktiviert"), 7000);
  probeTimer.unref?.();
}

export function deactivate(): void {
  // Subscriptions and the controller are disposed via context.subscriptions.dispose().
}

function updateStatusBar(
  item: vscode.StatusBarItem,
  status: ConnectionStatus,
  detail: string | undefined,
  busy: boolean,
  managedServer: boolean,
  locale: Locale,
  setupIssue: SetupIssue | null = null
): void {
  let text: string;
  let tooltip: string | undefined;
  let command: string | undefined;
  switch (status) {
    case "connecting":
      text = t(locale, "statusConnecting");
      break;
    case "connected":
      text = busy ? "$(sync~spin) OpenCode Chat" : "$(check) OpenCode Chat";
      tooltip = t(locale, "statusConnectedTooltip");
      break;
    case "auth-error":
      text = t(locale, "statusAuthText");
      tooltip =
        (detail ?? t(locale, "statusAuthDefaultDetail")) + "\n" + t(locale, "statusAuthClick");
      command = "opencodeChat.setServerPassword";
      break;
    case "unreachable":
      text = "$(x) OpenCode Chat: offline";
      tooltip =
        (detail ?? t(locale, "statusOfflineDetail")) + "\n" + t(locale, "statusOfflineClick");
      command = "opencodeChat.reconnect";
      break;
    case "disconnected":
      text = "$(circle-slash) OpenCode Chat";
      tooltip =
        (detail ?? t(locale, "statusDisconnectedDetail")) + "\n" + t(locale, "statusOfflineClick");
      command = "opencodeChat.reconnect";
      break;
  }
  // Setup needed (CLI missing/too old, service start failed): that is the
  // actual cause – the click shows the banner and actions in the chat.
  if (
    status !== "connected" &&
    setupIssue !== null &&
    (setupIssue.kind === "cli-missing" ||
      setupIssue.kind === "cli-outdated" ||
      setupIssue.kind === "start-failed")
  ) {
    text = t(locale, "statusSetupText");
    tooltip = t(locale, "statusSetupTooltip");
    command = "opencodeChat.checkSetup";
  }
  if (managedServer) tooltip = (tooltip ? tooltip + "\n" : "") + t(locale, "statusManagedTooltip");
  item.text = text;
  item.tooltip = tooltip;
  item.command = command;
  item.show();
}

class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "opencodeChat.chat";

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly controller: ChatController,
    private readonly locale: Locale
  ) {}

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "dist"),
        vscode.Uri.joinPath(this.context.extensionUri, "media")
      ]
    };
    webviewView.webview.html = webviewHtml(
      webviewView.webview,
      this.context.extensionUri,
      this.locale
    );
    const reg = this.controller.registerWebview(webviewView.webview, undefined, "panel");
    webviewView.onDidDispose(() => reg.dispose(), undefined, this.context.subscriptions);

    // First display: focus the input field. The webview focuses it itself
    // on load; the (one-time) flag covers the panel focus not having
    // arrived yet when the snapshot is sent.
    this.controller.requestFocusInput();

    // The webview survives being hidden – resolveWebviewView is NOT
    // called again when it is shown again. We therefore handle visibility
    // changes ourselves: in VS Code 1.90 onDidChangeVisibility has NO
    // argument (Emitter<void>), but it fires exactly once per change.
    // resolveWebviewView is only called while the view is currently
    // visible – that is the anchor; from then on visible/collapsed
    // strictly alternate.
    let visible = true;
    webviewView.onDidChangeVisibility(
      () => {
        visible = !visible;
        // Shown again: re-detect auto-attachments (discarded × chips
        // reset) and focus the input field.
        if (visible) this.controller.onWebviewShown(webviewView.webview);
      },
      undefined,
      this.context.subscriptions
    );
  }
}

const CHAT_TAB_SCHEME = "opencodechat";

/**
 * Tab URI for a session (null = empty chat). VS Code restores open
 * custom editors across a window reload via exactly these URIs – the
 * session is therefore stored as a path segment in the URI, not in the
 * webview. The path must contain a "/": that way the editor in
 * package.json can be registered with the path pattern
 * `opencodechat:chat/*`, which only matches these URIs (a pattern
 * without "/" would hijack real files named "chat" by basename too).
 * `emptyNonce` produces a unique URI per call for empty chats
 * (+ button: always a new tab instead of focusing the existing one).
 */
function chatTabUri(sessionID: string | null, emptyNonce?: string): vscode.Uri {
  const segment =
    sessionID === null ? (emptyNonce ? `new/${emptyNonce}` : "new") : encodeURIComponent(sessionID);
  return vscode.Uri.parse(`${CHAT_TAB_SCHEME}:chat/${segment}`);
}

/**
 * Session from a tab URI (null = empty chat). Only segments starting
 * with "ses_" count as session IDs; "new" or "new/<nonce>" (from the
 * + button) are empty chats. The query fallback covers old, persisted
 * tabs that still use the earlier URI format (query parameter).
 */
function sessionFromChatTab(uri: vscode.Uri): string | null {
  const parts = uri.path.split("/").filter((part) => part.length > 0);
  const segment = parts[parts.length - 1] ?? "";
  if (segment.startsWith("ses_")) return segment;
  const legacy = new URLSearchParams(uri.query).get("session");
  return legacy !== null && legacy.startsWith("ses_") ? legacy : null;
}

/**
 * Stateless document for a chat tab: the chat state lives in the
 * OpenCode server, the URI only carries the session ID. The document
 * is never dirty, there is nothing to save or back up.
 */
class ChatCustomDocument implements vscode.CustomDocument {
  constructor(readonly uri: vscode.Uri) {}

  public dispose(): void {
    // Nothing to clean up.
  }
}

/**
 * Provider for the chat tabs (webview custom editor).
 * `resolveCustomEditor` is also called again on restore after a window
 * reload – the webview is then created fresh and bound to the
 * ChatController via the session from the tab URI; the history is
 * loaded by the controller with the first successful reconnect (all
 * sessions bound to webviews).
 */
class ChatEditorProvider implements vscode.CustomEditorProvider {
  public static readonly viewType = "opencodeChat.editor";

  private readonly _onDidChangeCustomDocument = new vscode.EventEmitter<
    vscode.CustomDocumentEditEvent<ChatCustomDocument>
  >();
  public readonly onDidChangeCustomDocument = this._onDidChangeCustomDocument.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly controller: ChatController,
    private readonly sessionTitles: Map<string, string>,
    private readonly editorPanels: Map<vscode.Webview, vscode.WebviewPanel>,
    private readonly locale: Locale
  ) {}

  public openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return new ChatCustomDocument(uri);
  }

  public resolveCustomEditor(document: ChatCustomDocument, panel: vscode.WebviewPanel): void {
    const sessionID = sessionFromChatTab(document.uri);
    // Colorful logo as tab icon (editor tabs show images unmodified).
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, "media", "icon.png");
    panel.title =
      sessionID === null
        ? t(this.locale, "newChatTabTitle")
        : (this.sessionTitles.get(sessionID) ?? "OpenCode Chat");
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "dist"),
        vscode.Uri.joinPath(this.context.extensionUri, "media")
      ]
    };
    panel.webview.html = webviewHtml(panel.webview, this.context.extensionUri, this.locale);
    this.editorPanels.set(panel.webview, panel);
    const reg = this.controller.registerWebview(panel.webview, sessionID, "editor");
    // Tab shown again (e.g. switched to another editor): re-detect
    // auto-attachments (discarded × chips reset).
    panel.onDidChangeViewState(
      (e) => {
        if (e.webviewPanel.visible) this.controller.onWebviewShown(e.webviewPanel.webview);
      },
      null,
      this.context.subscriptions
    );
    panel.onDidDispose(
      () => {
        reg.dispose();
        this.editorPanels.delete(panel.webview);
      },
      null,
      this.context.subscriptions
    );
  }

  public saveCustomDocument(): Thenable<void> {
    return Promise.resolve();
  }

  public saveCustomDocumentAs(): Thenable<void> {
    return Promise.resolve();
  }

  public revertCustomDocument(): Thenable<void> {
    return Promise.resolve();
  }

  public backupCustomDocument(): Thenable<vscode.CustomDocumentBackup> {
    // The document is never dirty – a backup is empty.
    return Promise.resolve({ id: "opencode-chat", delete: () => undefined });
  }

  public dispose(): void {
    this._onDidChangeCustomDocument.dispose();
  }
}

function webviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri, locale: Locale): string {
  const nonce = randomBytes(16).toString("hex");
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "webview.js"));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "webview.css"));
  // Colorful logo for the chat start screen (img-src allows cspSource).
  const logoUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "icon.png"));
  const csp =
    "default-src 'none'; " +
    `img-src ${webview.cspSource} data:; ` +
    `style-src 'unsafe-inline' ${webview.cspSource}; ` +
    `font-src ${webview.cspSource} data:; ` +
    `script-src 'nonce-${nonce}';`;
  // UI direction: an explicit setting decides directly. In "auto" mode
  // the webview decides – it additionally sees the browser languages of
  // the client; the VS Code UI language is passed here as a data
  // attribute.
  const configured = vscode.workspace
    .getConfiguration("opencodeChat")
    .get<string>("direction", "auto");
  const uiLanguage = vscode.env.language || "en";
  const dirAttribute = configured === "ltr" || configured === "rtl" ? ` dir="${configured}"` : "";
  return `<!DOCTYPE html>
<html lang="${locale === "de" ? "de" : "en"}" data-locale="${locale}" data-ui-language="${uiLanguage}" data-logo="${logoUri}"${dirAttribute}>
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${styleUri}" />
  <title>OpenCode Chat</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function createActions(
  openEditorPanel: (initial?: string | null) => void,
  openNewChatTab: () => void,
  restartServer: () => void | Promise<void>,
  locale: Locale,
  requestPasswordChange?: () => void | Promise<void>,
  requestServerUrlChange?: () => void | Promise<void>,
  globalState?: vscode.Memento,
  catalog?: {
    open: (what: CatalogTab, target?: WebviewLike) => Promise<void>;
    action: (action: CatalogAction, target?: WebviewLike) => Promise<void>;
  },
  setupAction?: (action: SetupAction) => void | Promise<void>,
  setTodoEnabled?: (enabled: boolean) => void | Promise<void>,
  setSearchOpen?: (open: boolean) => void
): ChatControllerActions {
  return {
    copyText: async (text) => {
      await vscode.env.clipboard.writeText(text);
    },
    insertAtCursor: (text, language) => insertAtCursor(text, language),
    openCodeFile: (code, language) => openCodeFile(code, language),
    // Patch of a file restored during revert (colored diff).
    openPatch: async (file, patch, options) => {
      // Full-context patch (server default) → real diff editor with the
      // whole file; short context (edit tool) → diff editor with the
      // changed regions; unreadable → patch as text.
      // Tool patches always have short context – even if a hunk starts
      // at line 1, "whole file" would be wrong there.
      const files = options?.kind === "tool" ? null : reconstructFromPatch(patch);
      const excerpt = files ? null : excerptFromPatch(patch);
      if (excerpt) {
        const title = t(
          locale,
          options?.kind === "revert"
            ? "diffTitleRevert"
            : options?.kind === "session"
              ? "diffTitleSession"
              : "diffTitleTool",
          { file: path.basename(file) }
        );
        await vscode.commands.executeCommand(
          "vscode.diff",
          diffDocuments.put(file, "before", excerpt.before),
          diffDocuments.put(file, "after", excerpt.after),
          title,
          { preview: true }
        );
        return;
      }
      if (!files) {
        const doc = await vscode.workspace.openTextDocument({
          content: `# ${file}\n${patch}`,
          language: "diff"
        });
        await vscode.window.showTextDocument(doc, { preview: true });
        return;
      }
      const left = diffDocuments.put(file, "before", files.before);
      // Chat changes: on the right the real file (editable) while it
      // exists; otherwise (deleted, different machine) the state from the patch.
      const abs = options?.directory ? path.resolve(options.directory, file) : undefined;
      const right =
        options?.kind === "session" && abs && existsSync(abs)
          ? vscode.Uri.file(abs)
          : diffDocuments.put(file, "after", files.after);
      const title = t(locale, options?.kind === "revert" ? "diffTitleRevert" : "diffTitleSession", {
        file: path.basename(file)
      });
      await vscode.commands.executeCommand("vscode.diff", left, right, title, { preview: true });
    },
    attachActiveFile: () => attachActiveFile(),
    attachSelection: () => attachSelectionAction(),
    saveLocalFiles: (files) => saveLocalFiles(files, locale),
    openEditorPanel,
    openNewChatTab,
    restartServer,
    requestPasswordChange,
    setServerUrl: requestServerUrlChange,
    confirmBypassMode: () => confirmBypassMode(locale, globalState),
    saveExport: (file) => saveExport(locale, file),
    openCatalog: catalog?.open,
    catalogAction: catalog?.action,
    setupAction,
    setTodoEnabled,
    setSearchOpen,
    notifyAction: async (text, kind, label) => {
      const show =
        kind === "error" ? vscode.window.showErrorMessage : vscode.window.showInformationMessage;
      return (await show(text, label)) === label;
    }
  };
}

/**
 * Save dialog for an exported chat: the chosen extension decides the
 * format (.md = readable Markdown, otherwise the complete JSON transcript –
 * the default).
 */
async function saveExport(
  locale: Locale,
  file: { title: string; markdown: string; json: string }
): Promise<string | undefined> {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
  const name = exportFileName(file.title || t(locale, "exportUntitled"), "json");
  const uri = await vscode.window.showSaveDialog({
    title: t(locale, "exportChat"),
    defaultUri: folder ? vscode.Uri.joinPath(folder, name) : undefined,
    filters: {
      [t(locale, "exportFilterJson")]: ["json"],
      [t(locale, "exportFilterMarkdown")]: ["md"]
    }
  });
  if (!uri) return undefined;
  const lower = uri.path.toLowerCase();
  const text = lower.endsWith(".md") || lower.endsWith(".markdown") ? file.markdown : file.json;
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
  return uri.scheme === "file" ? uri.fsPath : uri.toString();
}

const DIFF_SCHEME = "opencodechat-diff";

/**
 * Provides reconstructed file states for `vscode.diff` – in memory only,
 * survives no window reload. The file name stays at the end of the URI
 * path so VS Code recognizes the language; older entries are discarded
 * (bounded memory).
 */
class DiffDocuments implements vscode.TextDocumentContentProvider {
  private readonly docs = new Map<string, string>();
  private counter = 0;

  put(file: string, side: "before" | "after", content: string): vscode.Uri {
    const key = `/${side}/${++this.counter}/${file.replace(/\\/g, "/").replace(/^\/+/, "")}`;
    this.docs.set(key, content);
    while (this.docs.size > 40) {
      const oldest = this.docs.keys().next().value;
      if (oldest === undefined) break;
      this.docs.delete(oldest);
    }
    return vscode.Uri.from({ scheme: DIFF_SCHEME, path: key });
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.path) ?? "";
  }
}

const diffDocuments = new DiffDocuments();

const BYPASS_CONFIRMED_KEY = "opencodeChat.bypassConfirmed";

/**
 * Modal warning before bypass mode. "Do not ask again" is remembered
 * globally (across windows).
 */
async function confirmBypassMode(locale: Locale, state?: vscode.Memento): Promise<boolean> {
  if (state?.get<boolean>(BYPASS_CONFIRMED_KEY) === true) return true;
  const enable = t(locale, "bypassEnable");
  const always = t(locale, "bypassEnableAlways");
  const choice = await vscode.window.showWarningMessage(
    t(locale, "bypassConfirm"),
    { modal: true },
    enable,
    always
  );
  if (choice === always) await state?.update(BYPASS_CONFIRMED_KEY, true);
  return choice === enable || choice === always;
}

/** Running counters for unique tmp file names and chips (per host). */
let localFileSeq = 0;
let localImageSeq = 0;

/**
 * Private attachment directory of this extension host (mkdtemp → mode
 * 0700, random name), created lazily. A fixed, shared path under /tmp
 * would be readable by other users or pre-creatable by them.
 */
let attachmentDir: Promise<string> | null = null;
/** Resolved path so the cleanup can run synchronously. */
let attachmentDirPath: string | undefined;

function ensureAttachmentDir(): Promise<string> {
  if (attachmentDir === null) {
    const created = fs.mkdtemp(path.join(os.tmpdir(), "opencode-chat-"));
    attachmentDir = created;
    created.then(
      (dir) => {
        attachmentDirPath = dir;
      },
      () => {
        // Do not cache a failed creation – the next attempt creates fresh.
        if (attachmentDir === created) attachmentDir = null;
      }
    );
  }
  return attachmentDir;
}

/**
 * Removes the attachment directory including its content (on
 * deactivation). Synchronous, because the extension host does not wait
 * for pending promises when the window closes.
 */
function removeAttachmentDir(): void {
  const dir = attachmentDirPath;
  attachmentDir = null;
  attachmentDirPath = undefined;
  if (dir === undefined) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // already removed or not deletable – /tmp is cleared anyway.
  }
}

/**
 * Attaches files handed over from the webview's system file dialog (as
 * data URLs) on the extension host. Images stay inline (data URL chips);
 * all other files are written as temporary files into the host's tmp
 * directory so the OpenCode server can read them from disk as file://
 * URIs. Stored in the private directory (ensureAttachmentDir, files
 * 0600), which is removed when the extension deactivates.
 */
async function saveLocalFiles(
  files: FilePayload[],
  locale: Locale
): Promise<AttachmentRef[] | null> {
  const out: AttachmentRef[] = [];
  for (const f of files) {
    // Split the data URL into MIME prefix and Base64 body.
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(f.dataUrl);
    if (!match || match[2] !== ";base64") continue; // Skip invalid data URLs.
    const mime = match[1] ?? "application/octet-stream";
    const bytes = Buffer.from(match[3] ?? "", "base64");
    const label = f.name || t(locale, "fileLabelDefault");
    if (mime.startsWith("image/")) {
      out.push({
        id: `img:local:${localImageSeq++}`,
        kind: "image",
        label,
        dataUrl: f.dataUrl
      });
      continue;
    }
    // Non-image: sanitize the name for the file name and write the tmp file.
    const safeName = path.basename(f.name).replace(/[^\w.-]+/g, "_") || "datei";
    let p: string;
    try {
      const dir = await ensureAttachmentDir();
      p = path.join(dir, `${Date.now()}-${localFileSeq++}-${safeName}`);
      await fs.writeFile(p, bytes, { mode: 0o600 });
    } catch {
      void vscode.window.showErrorMessage(t(locale, "fileSaveError", { label }));
      continue;
    }
    out.push({
      id: `file:local:${p}`,
      kind: "file",
      label,
      uri: vscode.Uri.file(p).toString()
    });
  }
  return out.length > 0 ? out : null;
}

function relativeToWorkspace(uri: vscode.Uri): string | undefined {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  return folder ? vscode.workspace.asRelativePath(uri, false) : undefined;
}

function toFileAttachment(uri: vscode.Uri): AttachmentRef {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  return {
    id: "file:" + uri.toString(),
    kind: "file",
    label: folder ? vscode.workspace.asRelativePath(uri) : uri.fsPath,
    uri: uri.toString(),
    relativePath: relativeToWorkspace(uri)
  };
}

async function attachActiveFile(): Promise<AttachmentRef[] | null> {
  const uri = vscode.window.activeTextEditor?.document.uri;
  if (!uri || uri.scheme !== "file") return null;
  return [toFileAttachment(uri)];
}

async function attachSelectionAction(): Promise<AttachmentRef[] | null> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selection.isEmpty) return null;
  const uri = editor.document.uri;
  if (uri.scheme !== "file") return null;
  const start = editor.document.offsetAt(editor.selection.start);
  const end = editor.document.offsetAt(editor.selection.end);
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  const label =
    (folder ? vscode.workspace.asRelativePath(uri) : uri.fsPath) +
    `:${editor.selection.start.line + 1}-${editor.selection.end.line + 1}`;
  return [
    {
      id: `sel:${uri.toString()}:${start}:${end}`,
      kind: "selection",
      label,
      uri: uri.toString(),
      relativePath: relativeToWorkspace(uri),
      start,
      end,
      text: editor.document.getText(editor.selection)
    }
  ];
}

async function insertAtCursor(text: string, language?: string): Promise<void> {
  const payload = language ? "```" + language + "\n" + text + "\n```\n" : text;
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    const doc = await vscode.workspace.openTextDocument({
      content: payload,
      language: language ?? undefined
    });
    await vscode.window.showTextDocument(doc);
    return;
  }
  await editor.edit((editBuilder) => {
    for (const sel of editor.selections) editBuilder.insert(sel.active, payload);
  });
}

async function openCodeFile(code: string, language: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument({ content: code, language });
  await vscode.window.showTextDocument(doc, { preview: false });
}

/** Returns a single fenced code block (language + code). */
function singleCodeBlock(text: string): { code: string; language: string } {
  const m = text.match(/^\s*```([^\n`]*)\n([\s\S]*?)\n```\s*$/);
  if (m) {
    const lang = (m[1] ?? "").trim();
    return {
      code: (m[2] ?? "").replace(/\n$/, ""),
      language: lang.length > 0 ? lang : "plaintext"
    };
  }
  return { code: text, language: "plaintext" };
}
