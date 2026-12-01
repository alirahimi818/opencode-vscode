/**
 * Extension-Aktivierung: verdrahtet ConfigService, LocalTitleStore und die
 * ChatController an VS Code – Statusleiste, Befehle, Sidebar-Webview und
 * Editor-Panel. Sämtliche Chat-Logik lebt in der vscode-freien ChatController;
 * hier nur Adapter (Clipboard, Editoren, Dialoge, Workspace).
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
  // UI-Sprache folgt der VS-Code-Anzeigesprache (Basis-Sprache); Default Englisch.
  const locale: Locale = resolveLocale(vscode.env.language);

  // Editor-Tabs pro Session: Webview -> Panel sowie Titel-Cache für die
  // Tab-Überschriften (aus onSessionsChanged gepflegt). Die Tabs sind
  // Custom Editors (siehe ChatEditorProvider) – im Gegensatz zu
  // WebviewPanels sind sie Teil des Editor-Group-State und überleben
  // daher einen Window-Reload.
  const editorPanels = new Map<vscode.Webview, vscode.WebviewPanel>();
  const sessionTitles = new Map<string, string>();

  /**
   * Öffnet (oder fokussiert) den Editor-Tab für eine Session. `initial`:
   * undefined = globale aktive Session, null = leerer Chat, string = genau
   * diese Session. Gleiche Session = gleiche URI → ein bereits offener Tab
   * wird fokussiert statt doppelt angelegt.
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
   * Öffnet einen neuen, LEEREN Chat-Tab (+-Button): Jeder Klick erhält eine
   * eigene URI (Nonce), damit VS Code nicht den bereits offenen leeren Tab
   * fokussiert – gleiche URI bedeutet gleicher Tab.
   */
  function openNewChatTab(): void {
    void vscode.commands.executeCommand(
      "vscode.openWith",
      chatTabUri(null, randomBytes(4).toString("hex")),
      ChatEditorProvider.viewType
    );
  }

  // Die Closures greifen auf später definierte Helfer zurück – sie werden
  // erst bei Benutzeraufruf ausgeführt, wenn alles initialisiert ist.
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
    // Suchleiste offen → Esc schließt die Suche statt die Antwort zu stoppen.
    (open) => void vscode.commands.executeCommand("setContext", "opencodeChat.searchOpen", open)
  );

  /** Abhängigkeiten des Verwaltungs-Modals (Skills / MCP, src/catalogUi.ts). */
  function catalogDeps(): CatalogDeps {
    return {
      controller,
      locale,
      // Gefundene CLI (auch außerhalb des PATH), sonst die Einstellung.
      serverCommand: async () => {
        const cli = await setup.cliCommand();
        return cli && !/\s/.test(cli) ? cli : (await config.get()).serverCommand;
      }
    };
  }

  /** Befehlspalette: Seitenleiste zeigen und dort das Modal öffnen. */
  function showCatalog(what: CatalogTab): void {
    void vscode.commands.executeCommand("workbench.view.extension.opencodeChat");
    controller.showCatalog(what);
  }
  // Privates tmp-Verzeichnis der Anhänge beim Deaktivieren entfernen.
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

  // VS Code patcht globalThis.fetch im Extension-Host (proxy-agent). Wir
  // protokollieren, ob das Patch aktiv ist – bei Verbindungsproblemen ist das
  // oft der relevante Umgebungsunterschied gegenüber einem normalen Node.
  const patchedFetch = (globalThis as { __vscodeOriginalFetch?: unknown }).__vscodeOriginalFetch;
  diag.log(
    `Aktivierung: node=${process.version}, Extension=${context.extension?.packageJSON?.version ?? "?"}, ` +
      `VS-Code-Fetch-Patch aktiv=${patchedFetch ? "ja" : "nein"}`
  );

  /**
   * Selbstprobe: rohes fetch mit Auth-Header gegen den Session-Endpunkt,
   * unabhängig vom SDK. Zeigt, ob der Extension-Host HTTP-Traffic zum Ziel
   * zustande bringt und wie der Server antwortet (Status/Latenz/Fehler+cause).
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

  // Auto-Start-Zustand: pro "Episode" (Übergang in unreachable) maximal ein
  // automatischer Start-Versuch; nach manuellem Stop kein sofortiger Neustart.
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

  // Ersteinrichtung / Hintergrund-Dienst (src/setup.ts). Die Closures greifen
  // erst nach der Initialisierung des Controllers auf ihn zu.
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
   * Dienst-Modus: keine explizite Server-Adresse und kein Befehl für eine
   * andere Umgebung (`wsl.exe -e …`) → der offizielle Hintergrund-Dienst
   * (`opencode service`) statt eines eigenen Server-Prozesses pro Fenster.
   */
  const serviceMode = (cfg: ServerConfig): boolean =>
    explicitServerUrl() === null && !isCommandLine(cfg.serverCommand, existsSync);

  const controller = new ChatController({
    config,
    titles,
    workspaceState: context.workspaceState,
    actions,
    locale,
    getWorkspace: () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      // Laufwerksbuchstabe groß wie bei OpenCode selbst (Windows, s. paths.ts).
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
        // Verbunden: Einrichtungs-Hinweise (außer "kein Modell") sind erledigt.
        const issue = controller.getSetupIssue();
        if (issue && issue.kind !== "no-models") controller.setSetupIssue(null);
      } else if (status === "unreachable" && previous !== "unreachable") {
        diag.log(`Server nicht erreichbar (Detail: ${detail ?? "n/a"}) – Fetch-Selbstprobe…`);
        void runFetchProbe("unreachable");
        if (!autoStartTried) void tryAutoStart(false);
      } else if (status === "auth-error" && previous !== "auth-error" && !autoStartTried) {
        // Dienst-Modus: Ein fremder/verwaister Server auf dem Default-Port
        // (falsches Passwort) wird nicht repariert, sondern umgangen – der
        // Hintergrund-Dienst übernimmt.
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
  // Warnung bei Klartext-Passwort an entfernte Hosts – je URL einmal pro Fenster.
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
        // Läuft ein von der Extension gestarteter Server mit einem anderen
        // Passwort als dem aktuellen? OpenCode lässt sich nicht zur
        // Laufzeit umauthentifizieren – der Server wird neu gestartet.
        // Nur, wenn das konfigurierte Ziel genau dieser (verwaltete) Server
        // ist – ein anderes Ziel (z. B. ein erkannter externer Service)
        // wird nicht durch Neustart "repariert". managedPassword darf hier
        // auch undefined sein (z. B. wenn das generierte Passwort der
        // Server-Zeile nicht lesbar war): undefiniert ≠ neues Passwort ist
        // ebenfalls ein Wechsel.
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
            // Prozess war bereits beendet: sofort neu starten. Läuft nach dem
            // Stop bereits ein Prozess, hat onExit den Neustart übernommen.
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

  // Passwort, das der laufende Erweiterungs-Server tatsächlich nutzt
  // (entweder das gespeicherte oder vom Server generierte und übernommene).
  let managedPassword: string | undefined;
  // Port des verwalteten Servers (nur gesetzt, solange er läuft); für die
  // Passwort-Neustart-Prüfung im Config-Change-Handler.
  let managedPort: number | undefined;
  // Neustart nach Passwortwechsel, solange der alte Prozess noch läuft:
  // null = ohne Passwort (Server generiert ein neues), undefined = nichts anstehend.
  let pendingRestart: string | null | undefined;

  /**
   * Startet den Serverprozess. `reason`: "auto" = Auto-Start (nur
   * localhost, Einstellung aktiv), "manual" = vom Benutzer ausgelöst,
   * "restart" = Neustart nach Passwortwechsel. Ohne Passwort generiert der
   * Server eines; es wird aus der Server-Ausgabe gelesen und im
   * SecretStorage übernommen – eine manuelle Eingabe ist nicht nötig.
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
            // Vor setPassword setzen: der onDidChange-Vergleich sieht
            // Gleichheit und löst keinen zweiten Neustart aus.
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
      // Der Server braucht einen Moment für den Hochlauf; bis die Verbindung
      // steht (oder der Server stoppt), regelmäßig erneut versuchen – ein
      // langsamer Kaltstart darf den Status nicht auf "unreachable" stehen
      // lassen.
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
      // Erkannter externer Service (z. B. OpenCode-Desktop-App): dessen Port
      // ist zufällig und gehört der App – keinen zweiten Server starten.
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
      // Auto-Start darf die Chat-Logik nie stören.
    }
  };

  /**
   * Manuelles Starten. Ohne gespeichertes Passwort generiert der Server
   * eines; die Extension liest es aus der Server-Ausgabe aus und speichert
   * es im SecretStorage – eine Passworteingabe ist nicht nötig.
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
    // Läuft bereits außerhalb der Erweiterung? Dann nicht doppelt starten.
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
   * Manueller Server-Neustart: der verwaltete Prozess wird beendet und per
   * onExit-Callback sofort wieder gestartet – damit lädt er die aktuelle
   * opencode-Konfiguration (z. B. nach einem API-Key-Wechsel in
   * ~/.config/opencode/opencode.json). Ein von außen gestarteter Server auf
   * dem Port wird nicht angefasst.
   */
  const restartServerCommand = async (): Promise<void> => {
    const cfg = await config.get();
    if (serviceMode(cfg) && !server.isRunning()) {
      // Hintergrund-Dienst: `opencode service restart` (lädt die Konfiguration neu).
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
      // Gleicher Mechanismus wie der Neustart nach Passwortwechsel: onExit
      // startet den Server mit demselben Passwort neu.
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

  /** Passwort-Eingabefeld (maskiert); undefined = vom Benutzer abgebrochen. */
  const promptForPassword = (): Thenable<string | undefined> =>
    vscode.window.showInputBox({
      password: true,
      prompt: t(locale, "passwordInputPrompt"),
      placeHolder: "OPENCODE_SERVER_PASSWORD"
    });

  /**
   * Setzt das Server-Passwort im SecretStorage (Befehl und
   * Webview-Aktion "setPassword"). Bei einem laufenden Server löst die
   * Config-Änderung den automatischen Neustart aus.
   */
  const setServerPasswordCommand = async (): Promise<void> => {
    const pw = await promptForPassword();
    if (pw === undefined) return;
    await config.setPassword(pw);
    // Eine nicht-leere Einstellung schattiert das Secret – darauf
    // hinweisen, ohne irgendein Passwort anzuzeigen.
    const setting = vscode.workspace.getConfiguration("opencodeChat").get<string>("password", "");
    if (setting !== "" && setting !== pw) {
      void vscode.window.showWarningMessage(t(locale, "passwordSettingShadows"));
    }
  };

  /** Workspace-Ordner (wie getWorkspace), für Projekt-Konfigurationen. */
  const workspaceFolder = (): string | undefined => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    return folder ? normalizeWorkspacePath(folder.uri.fsPath) : undefined;
  };

  /** Zustand der Aufgabenliste aus opencode.json lesen und melden. */
  const refreshTodoSetting = async (): Promise<void> => {
    try {
      controller.setTodoEnabled((await readTodoSetting(workspaceFolder())).enabled);
    } catch (err) {
      diag.log(`experimental.todo nicht lesbar: ${err instanceof Error ? err.message : err}`);
    }
  };

  /**
   * Aufgabenliste (`experimental.todo`, Tool `todowrite`) umschalten: schreibt
   * in die Datei, die den Wert festlegt, sonst in die globale Konfiguration.
   * Der Server lädt sie nach wenigen Sekunden selbst neu.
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
   * Server-Adresse manuell setzen (Befehl und Webview-Aktion "setServerUrl").
   * Ein leerer Input entfernt die Einstellung – die automatische
   * Service-Erkennung (Desktop-App) greift wieder. Die Config-Änderung löst
   * den Reconnect automatisch aus.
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
      // Nur eine explizit gesetzte Adresse vorbelegen: Die erkannte Dienst-
      // Adresse hat einen zufälligen Port – mit Enter übernommen, würde sie
      // die Erkennung dauerhaft abschalten. Sie steht als Platzhalter da.
      value: explicitServerUrl() ?? "",
      validateInput: (v) => {
        const value = v.trim();
        if (value === "") return null; // leer = zurück zur Erkennung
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
    // Im selben Scope aktualisieren, in dem der Benutzer den Wert gesetzt
    // hat (Workspace-Wert hätte sonst Vorrang vor dem Global-Schreiben).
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

  // Reparatur defekter Tabs aus der Zeit vor der Custom-Editor-Registrierung:
  // „Chat im Editor öffnen" fiel damals auf den Text-Editor zurück, weil der
  // Custom Editor noch kein Selector hatte. Diese Tabs sind im Fensterzustand
  // persistiert, werfen bei jedem Reload „Unable to resolve resource" und
  // lassen sich vom Text-Editor nicht öffnen. Sobald ein solcher Tab sichtbar
  // ist, wird für ihn der korrekte Chat-Tab (mit der Session aus der URI)
  // geöffnet und der defekte Tab geschlossen. Gesunde Chat-Tabs sind Custom
  // Editor Tabs (TabInputCustom), keine Text-Tabs, und bleiben unberührt.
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
      // Icon in der Editor-Titelzeile: öffnet den Chat im rechten Panel
      // (Auxiliary Bar) bzw. fokussiert ihn. Verwendet das automatisch
      // registrierte Open-Command des View-Containers
      // (workbench.view.extension.<Container-ID>): Auxiliary Bar zu oder
      // unfokussiert → öffnen + fokussieren; bereits fokussiert → Fokus
      // in die aktive Editor-Gruppe (Standard-Toggle von VS Code).
      void vscode.commands.executeCommand("workbench.view.extension.opencodeChat");
      controller.requestFocusInput();
    }),
    vscode.commands.registerCommand("opencodeChat.openEditor", () => {
      // Bestehenden Tab für die aktive Session fokussieren (gleiche URI),
      // sonst einen neuen anlegen.
      openChatInEditor();
      controller.requestFocusInput();
    }),
    vscode.commands.registerCommand("opencodeChat.newChat", () => {
      // Neuer Tab im rechten Panel (Auxiliary Bar), nicht im Editor-Tab-Strip.
      void vscode.commands.executeCommand("workbench.view.extension.opencodeChat");
      controller.createPanelTab(null);
      controller.focusPanelInput();
    }),
    vscode.commands.registerCommand("opencodeChat.findInChat", () => {
      // Aktiver Chat-Tab im Editor, sonst die Seitenleiste.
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
          autoStartTried = true; // nicht sofort wieder automatisch starten
          await setup.service("stop");
          return;
        }
        void vscode.window.showInformationMessage(t(locale, "noManagedServer"));
        return;
      }
      autoStartTried = true; // direkt nach manuellem Stop nicht auto-neu starten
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
        // SDK-Check: Session-Liste über den gleichen Pfad wie der Ping.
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
        // SSE-Test: erstes Event innerhalb von 5 s.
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

  // Ziel-Konfiguration in die Diagnose-Logs (auch nach Config-Änderungen
  // wird sie vom Controller erneut geloggt, siehe Verbindungsversuch).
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

  // Auto-Anhänge: aktive Datei + Auswahl des Editors werden zu
  // Composer-Chips (pro Session im Controller; × verwirft sie für die
  // Session). Auswahl-Events feuern beim Ziehen der Markierung ständig –
  // daher entprellt; Kontextwechsel sind sparsamer (50 ms).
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

  // Selbstprobe mit Verzögerung: unabhängig vom Controller zeigt sie, ob der
  // Extension-Host überhaupt HTTP-Traffic zum Ziel zustande bringt.
  const probeTimer = setTimeout(() => void runFetchProbe("aktiviert"), 7000);
  probeTimer.unref?.();
}

export function deactivate(): void {
  // Subscriptionen und Controller werden über context.subscriptions.dispose() geräumt.
}

// ---------------------------------------------------------------------------
// Statusleiste
// ---------------------------------------------------------------------------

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
  // Einrichtung nötig (CLI fehlt/zu alt, Dienst-Start gescheitert): das ist
  // die eigentliche Ursache – Klick zeigt Banner und Aktionen im Chat.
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

// ---------------------------------------------------------------------------
// Webviews
// ---------------------------------------------------------------------------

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

    // Erste Anzeige: Eingabefeld fokussieren. Das Webview fokussiert es beim
    // Laden selbst; das (einmalige) Flag deckt ab, dass der Panel-Fokus
    // noch nicht angekommen ist, wenn der Snapshot verschickt wird.
    this.controller.requestFocusInput();

    // Das Webview überlebt die Ausblendung – beim erneuten Anzeigen wird
    // resolveWebviewView NICHT erneut aufgerufen. Sichtbarkeitswechsel
    // behandeln wir daher selbst: In VS Code 1.90 trägt
    // onDidChangeVisibility KEIN Argument (Emitter<void>), es feuert aber
    // genau einmal pro Wechsel. resolveWebviewView wird nur aufgerufen,
    // wenn die Ansicht gerade sichtbar ist – das ist der Anker; ab da
    // wechseln sich Sichtbar/Zugeklappt strikt ab.
    let visible = true;
    webviewView.onDidChangeVisibility(
      () => {
        visible = !visible;
        // Erneute Anzeige: Auto-Anhänge neu erkennen (verworfene ×-Chips
        // zurückgesetzt) und das Eingabefeld fokussieren.
        if (visible) this.controller.onWebviewShown(webviewView.webview);
      },
      undefined,
      this.context.subscriptions
    );
  }
}

// ---------------------------------------------------------------------------
// Custom Editor: Chat-Tabs im Editor, die einen Window-Reload überleben
// ---------------------------------------------------------------------------

const CHAT_TAB_SCHEME = "opencodechat";

/**
 * Tab-URI für eine Session (null = leerer Chat). VS Code stellt offene
 * Custom Editors beim Window-Reload über genau diese URIs wieder her –
 * die Session steckt deshalb als Pfad-Segment in der URI, nicht im
 * Webview. Der Pfad muss ein "/" enthalten: So kann der Editor in
 * package.json mit dem Pfad-Pattern `opencodechat:chat/*` registriert
 * werden, das ausschließlich diese URIs trifft (ein Pattern ohne "/"
 * würde per Basename auch echte Dateien namens „chat" hijacken).
 * `emptyNonce` erzeugt pro Aufruf eine eindeutige URI für leere Chats
 * (+-Button: immer ein neuer Tab statt Fokussieren des bestehenden).
 */
function chatTabUri(sessionID: string | null, emptyNonce?: string): vscode.Uri {
  const segment =
    sessionID === null ? (emptyNonce ? `new/${emptyNonce}` : "new") : encodeURIComponent(sessionID);
  return vscode.Uri.parse(`${CHAT_TAB_SCHEME}:chat/${segment}`);
}

/**
 * Session aus einer Tab-URI (null = leerer Chat). Nur Segmente, die mit
 * "ses_" beginnen, gelten als Session-ID; "new" bzw. "new/<nonce>" (aus dem
 * +-Button) sind leere Chats. Der Query-Fallback deckt alte, persistierte
 * Tabs ab, die noch das frühere URI-Format (Query-Parameter) nutzen.
 */
function sessionFromChatTab(uri: vscode.Uri): string | null {
  const parts = uri.path.split("/").filter((part) => part.length > 0);
  const segment = parts[parts.length - 1] ?? "";
  if (segment.startsWith("ses_")) return segment;
  const legacy = new URLSearchParams(uri.query).get("session");
  return legacy !== null && legacy.startsWith("ses_") ? legacy : null;
}

/**
 * State-loses Dokument für einen Chat-Tab: Der Chat-Zustand lebt im
 * OpenCode-Server, in der URI steckt nur die Session-ID. Das Dokument
 * wird nie schmutzig, es gibt nichts zu speichern oder zu sichern.
 */
class ChatCustomDocument implements vscode.CustomDocument {
  constructor(readonly uri: vscode.Uri) {}

  public dispose(): void {
    // Nichts zu räumen.
  }
}

/**
 * Provider für die Chat-Tabs (Webview Custom Editor). `resolveCustomEditor`
 * wird auch beim Restore nach einem Window-Reload erneut aufgerufen –
 * dann wird der Webview frisch angelegt und über die Session aus der
 * Tab-URI an die ChatController gebunden; die Historie lädt die
 * Controller mit dem ersten erfolgreichen Reconnect nach (alle an
 * Webviews gebundenen Sessions).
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
    // Farbiges Logo als Tab-Icon (Editor-Tabs zeigen Bilder unverändert).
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
    // Tab wieder angezeigt (z. B. auf einen anderen Editor umgeschaltet):
    // Auto-Anhänge neu erkennen (verworfene ×-Chips zurückgesetzt).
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
    // Das Dokument ist nie schmutzig – ein Backup ist leer.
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
  // Farbiges Logo für den Startbildschirm des Chats (img-src erlaubt cspSource).
  const logoUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "icon.png"));
  const csp =
    "default-src 'none'; " +
    `img-src ${webview.cspSource} data:; ` +
    `style-src 'unsafe-inline' ${webview.cspSource}; ` +
    `font-src ${webview.cspSource} data:; ` +
    `script-src 'nonce-${nonce}';`;
  // UI-Richtung: eine explizite Einstellung setzt dir direkt. Im
  // "auto"-Modus entscheidet die Webview – sie sieht zusätzlich die
  // Browsersprachen des Clients; die VS-Code-UI-Sprache übergibt sie
  // hier als data-Attribut.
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

// ---------------------------------------------------------------------------
// VS Code-Adapter (Aktionen der ChatController)
// ---------------------------------------------------------------------------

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
    // Patch einer beim Zurückspulen wiederhergestellten Datei (farbiges Diff).
    openPatch: async (file, patch, options) => {
      // Voll-Kontext-Patch (Server-Default) → echter Diff-Editor mit ganzer
      // Datei; kurzer Kontext (edit-Tool) → Diff-Editor mit den geänderten
      // Bereichen; unlesbar → Patch als Text.
      // Tool-Patches haben immer kurzen Kontext – auch wenn ein Hunk bei
      // Zeile 1 beginnt, wäre „ganze Datei“ dort falsch.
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
      // Änderungen des Chats: rechts die echte Datei (editierbar), solange
      // es sie gibt; sonst (gelöscht, anderer Rechner) der Stand aus dem Patch.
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
    openCatalog: catalog?.open,
    catalogAction: catalog?.action,
    setupAction,
    setTodoEnabled,
    setSearchOpen
  };
}

// ---------------------------------------------------------------------------
// Diff-Editor: Datei-Stände aus Server-Patches (nur im Speicher)
// ---------------------------------------------------------------------------

const DIFF_SCHEME = "opencodechat-diff";

/**
 * Liefert rekonstruierte Datei-Stände für `vscode.diff`. Der Dateiname
 * bleibt am Ende des URI-Pfads, damit VS Code die Sprache erkennt; ältere
 * Einträge werden verworfen (begrenzter Speicher).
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
 * Modaler Warnhinweis vor dem Bypass-Modus. "Nicht mehr fragen" wird
 * global (fensterübergreifend) gemerkt.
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

/** Laufende Nummern für eindeutige tmp-Dateinamen und -Chips (pro Host). */
let localFileSeq = 0;
let localImageSeq = 0;

/**
 * Privates Anhang-Verzeichnis dieses Extension-Hosts (mkdtemp → Modus 0700,
 * zufälliger Name), lazy angelegt. Ein fester, geteilter Pfad unter /tmp
 * wäre für andere Nutzer lesbar bzw. vorab anlegbar.
 */
let attachmentDir: Promise<string> | null = null;
/** Aufgelöster Pfad, damit das Aufräumen synchron laufen kann. */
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
        // Fehlgeschlagenes Anlegen nicht cachen – nächster Versuch legt neu an.
        if (attachmentDir === created) attachmentDir = null;
      }
    );
  }
  return attachmentDir;
}

/**
 * Entfernt das Anhang-Verzeichnis samt Inhalt (beim Deaktivieren).
 * Synchron, weil der Extension-Host beim Schließen des Fensters nicht
 * auf ausstehende Promises wartet.
 */
function removeAttachmentDir(): void {
  const dir = attachmentDirPath;
  attachmentDir = null;
  attachmentDirPath = undefined;
  if (dir === undefined) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // bereits entfernt bzw. nicht löschbar – /tmp wird ohnehin geleert.
  }
}

/**
 * Aus dem System-Dateidialog des Webviews übergebene Dateien (als data-URLs)
 * auf dem Extension-Host anhängen. Bilder bleiben inline (data-URL-Chips);
 * alle anderen Dateien werden als temporäre Datei im tmp-Verzeichnis des
 * Hosts abgelegt, damit der OpenCode-Server sie als file://-URI von der
 * Platte lesen kann. Ablage im privaten Verzeichnis (ensureAttachmentDir,
 * Dateien 0600), das beim Deaktivieren der Erweiterung entfernt wird.
 */
async function saveLocalFiles(
  files: FilePayload[],
  locale: Locale
): Promise<AttachmentRef[] | null> {
  const out: AttachmentRef[] = [];
  for (const f of files) {
    // data-URL in MIME-Präfix und Base64-Körper zerlegen.
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(f.dataUrl);
    if (!match || match[2] !== ";base64") continue; // Ungültige data-URL überspringen.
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
    // Nicht-Bild: Name für den Dateinamen absichern und tmp-Datei schreiben.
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

/** Gibt einen einzelnen umschlossenen Codeblock wieder (Sprache + Code). */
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
