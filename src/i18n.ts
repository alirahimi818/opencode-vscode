/**
 * Internationalisierung der Extension (Extension Host + Webview).
 *
 * Die UI-Sprache folgt der VS-Code-Anzeigesprache (Basis-Sprache vor dem
 * Bindestrich): Englisch ist der Default, Deutsch wird nur für die
 * Basis-Sprache "de" verwendet (z. B. "fa" → Englisch). Richtung (LTR/RTL)
 * und Sprache sind unabhängige Achsen – RTL bleibt über opencodeChat.direction
 * unverändert.
 *
 * Dieses Modul ist bewusst vscode-frei und wird sowohl vom Extension Host
 * als auch vom Webview-Bundle importiert.
 */
import { baseLanguage } from "./uiDirection";

export type Locale = "en" | "de";

/**
 * Leitet das Locale aus einem BCP-47-Tag (z. B. "de-CH", "en-gb", "fa-IR")
 * ab. Nur die Basis-Sprache "de" ergibt Deutsch, alles andere Englisch.
 * Ein leeres/fehlendes Tag ergibt den Default "en".
 */
export function resolveLocale(vscodeLanguage?: string | null): Locale {
  return baseLanguage(vscodeLanguage) === "de" ? "de" : "en";
}

/**
 * BCP-47-Tag für Intl-Formatierungen (Daten, Zahlen, Zeitstempel).
 * en-GB statt en-US, damit Englisch die 24-Stunden-Uhr verwendet.
 */
export function intlTag(locale: Locale): string {
  return locale === "de" ? "de-DE" : "en-GB";
}

/**
 * Der vollständige String-Katalog. Englisch ist die Referenz (as const),
 * Deutsch muss exakt dieselben Keys abdecken. Platzhalter sind {name}.
 */
const EN = {
  // --- chatEvent.ts ------------------------------------------------------
  filePart: "[File: {name}]",
  errOutputLength: "Response was aborted due to the length limit.",
  errContextOverflow: "Model context limit reached.",
  errUnknownServer: "Unknown server error.",
  questionDefaultHeader: "Question",
  stepFailed: "Step failed",
  toolError: "Tool error",

  // --- chatState.ts ------------------------------------------------------
  attachmentImage: "Image",
  attachmentFile: "File",
  retryBanner: "Server is retrying (attempt {attempt}): {message}",

  // --- errors.ts ---------------------------------------------------------
  errAuth: "Wrong server password – fix it with the 'OpenCode Chat: Set Server Password' command.",
  errUnreachable:
    "OpenCode server unreachable at {url} – is 'opencode serve' running on the correct port?",
  errNotFound: "Resource not found",
  errBadRequest: "Bad request",
  errConflict: "Conflict (session in use?)",
  errHttp: "Server error (HTTP {status})",
  errServerVersionUpdate:
    "The server does not support this API version – please update the OpenCode server (opencode update).",
  errServerVersion:
    "The server does not support this API version – please update the OpenCode server.",
  errTimeout: "Timed out connecting to {url}",

  // --- sessions.ts -------------------------------------------------------
  errNoAdmittedPrompt: "Unexpected response from the prompt endpoint (no admitted input).",

  // --- chatController.ts -------------------------------------------------
  notifyAuth:
    "No connection: wrong server password – run the 'OpenCode Chat: Set Server Password' command.",
  notifyNoConnection: "No connection to the server – run the 'OpenCode Chat: Reconnect' command.",
  streamReconnectDetail: "Connection interrupted, reconnecting…",
  notifyRetryNoMessage: "No user message to retry.",
  notifyCompactBusy: "Session is busy – compacting is not possible right now.",
  notifyCompactStarted: "Session is being compacted…",

  // --- extension.ts: Statusleiste ---------------------------------------
  statusConnecting: "$(loading~spin) OpenCode: Connecting…",
  statusConnectedTooltip: "Connected to the OpenCode server.",
  statusAuthText: "$(shield) OpenCode Chat: Password",
  statusAuthDefaultDetail: "Wrong server password.",
  statusAuthClick: "Click to set password",
  statusOfflineDetail: "Server unreachable.",
  statusOfflineClick: "Click to reconnect",
  statusDisconnectedDetail: "Connection interrupted, reconnecting…",
  statusManagedTooltip: "Running as an extension process.",

  // --- extension.ts: Server-Verwaltung -----------------------------------
  serverStartError: "Could not start the OpenCode server: {message}",
  serverEnoentHint:
    'Command not found. If "opencode" is not on the extension host PATH, set the opencodeChat.serverCommand setting to the absolute path (e.g. ~/.opencode/bin/opencode).',
  serverExited: "The {label} OpenCode server exited (code={code}).",
  serverExitedDetailsSuffix: 'Details: output channel "OpenCode Server".',
  serverExitedAutoLabel: "automatically started",
  serverExitedManualLabel: "local",
  serverStartedAuto: "OpenCode server started locally, connecting…",
  serverStartedManual: "OpenCode server starting on port {port}, connecting…",
  serverUrlInvalid: "Invalid serverUrl: {url}",
  serverAlreadyRunning: "The local server is already running.",
  portInUse: "A server is already running on this port.",
  serverRestarting: "Restarting the local OpenCode server…",
  externalServerNotRestartable:
    "A server that the extension did not start is running on this port – it cannot be restarted from here.",
  passwordInputPrompt: "Leave empty to remove the stored password.",
  passwordSettingShadows:
    "The opencodeChat.password setting is not empty and takes precedence over the password stored in SecretStorage.",
  noManagedServer: "No server started by OpenCode Chat is running.",
  serverStopped: "Stopping the local OpenCode server.",
  diagInfo: "OpenCode Chat: diagnostics in output channel 'OpenCode Chat'.",
  noAnswerToCopy: "No response available to copy.",
  noAnswerToInsert: "No response available to insert.",
  noAnswer: "No response available.",
  fileLabelDefault: "File",
  fileSaveError: 'Could not save file "{label}".',
  bypassConfirm:
    "Bypass mode auto-approves EVERY permission request of this session – including shell commands and web requests. Only deny rules in opencode.json still apply. Enable it?",
  bypassEnable: "Enable bypass",
  bypassEnableAlways: "Enable, don't ask again",
  insecureServerUrl:
    "The server URL {url} points to a remote host over unencrypted HTTP – the server password is sent in clear text. Use https:// or an SSH tunnel to 127.0.0.1.",
  newChatTabTitle: "OpenCode Chat – new",

  // --- webview/app.ts: Status & Vorschläge --------------------------------
  webStatusConnected: "Connected",
  webStatusConnecting: "Connecting…",
  webStatusDisconnected: "Connection interrupted",
  webStatusAuthError: "Wrong password",
  webStatusUnreachable: "Server offline",
  suggestionExplain: "Explain the project in this workspace in a few sentences.",
  suggestionImprove: "What errors or improvements do you see in my recently opened code?",
  suggestionTest: "Write me a fitting test for my current code.",

  // --- webview/app.ts: UI ------------------------------------------------
  chatListToggle: "Show/hide chat list",
  newChatTab: "Open new chat tab",
  openEditorTab: "Open in editor tab",
  chatTabsLabel: "Chat tabs",
  chatListLabel: "Chat list",
  searchPlaceholder: "Search chats…",
  chatsLabel: "Chats",
  jumpToLatest: "Jump to latest message",
  working: "is working…",
  selectModel: "Select model",
  selectThinkLevel: "Select think level",
  modelMenuTitle: "Select a model",
  modelDefaultItem: "Default (recommended)",
  modelDefaultDesc: "Use the server's default model",
  modelAuto: "Auto",
  selectMode: "Select permission mode",
  modeMenuTitle: "Select a permission mode",
  modeAsk: "Ask",
  modeAuto: "Auto",
  modeBypass: "Bypass",
  modeAskDesc: "Ask before every change",
  modeAutoDesc: "Auto-approve file changes",
  modeBypassDesc: "Auto-approve everything",
  modePlan: "Plan",
  modePlanDesc: "Agent plans without changing anything",
  autoApproved: "auto-approved",
  thinkingLevel: "Thinking",
  modelContextDesc: "{n}k context",
  modelVisionDesc: "Vision",
  modelReleasedDesc: "Released {n}",
  inputPlaceholder: "Message… ( / = command, Enter = send, Shift+Enter = newline)",
  inputAriaLabel: "Message",
  commandsLabel: "Commands",
  openCommands: "Open command menu",
  send: "Send",
  stopResponse: "Stop response",
  attachFiles: "Select files…",
  settingsLabel: "Settings",
  settingsRestartTitle: "Restart local server",
  settingsRestartDesc: "Load a new opencode configuration, e.g. after changing the API key",
  settingsReconnectTitle: "Reconnect",
  settingsReconnectDesc: "Rebuild the connection to the local server",
  settingsPasswordTitle: "Change server password",
  settingsPasswordDesc: "Set a new password for the local server",
  imageTooBig: 'Image "{name}" is larger than 8 MB.',
  imageReadError: "Could not read the image.",
  localFileTooBig: 'File "{name}" is larger than 20 MB.',
  localFileReadError: 'Could not read file "{name}".',
  searchLabel: "Search chats",
  chatFallback: "Chat",
  editCancel: "Cancel editing",
  newChatTitle: "New Chat",
  tabClose: "Close tab",
  defaultModel: "Default model (server)",
  standard: "Default",
  noChatsFound: "No chats found.",
  runningSuffix: " · running",
  renameTitle: "Rename",
  newTitlePlaceholder: "New title",
  roleYou: "You",
  roleSystem: "System",
  copyMessage: "Copy message",
  editResend: "Edit and resend message",
  regenerate: "Regenerate",
  retryButton: "Retry",
  thinkingLabel: "Thoughts",
  toolLabel: "Tool",
  emptyHint: "Ask a question or start a new chat.",
  permissionAllowPrefix: "Allow access: ",
  responseSent: "Response sent",
  permAllowOnce: "Allow (once)",
  permAllowAlways: "Always allow",
  permDeny: "Deny",
  questionServerTitle: "Question from the server",
  ownAnswerPlaceholder: "Own answer…",
  ownAnswerLabel: "Own answer",
  /** Fortschritt-Zeile der Frage-Karte ({answered}/{total} beantwortet). */
  questionProgress: "Answered {answered} of {total}",
  questionSend: "Send answers",
  bannerAuthText: "Wrong server password.",
  bannerAuthAction: "Set password",
  headerStatusAuthClick: "Click to set password",
  headerStatusReconnectClick: "Click to reconnect",
  bannerOfflineText: "Server unreachable",
  bannerOfflineAction: "Reconnect",
  bannerDisconnectedText: "Connection to the server interrupted – reconnecting…",
  bannerConnectingText: "Connecting to the OpenCode server…",
  attachmentRemovePrefix: "Remove attachment: ",
  sendQueued: "Send (will be queued when the server is ready)",
  noConnection: "No connection",
  editResendMode: "Editing message – Enter resends the changed version.",
  compactSession: "Compact session",
  compactSessionDesc: "Summarize the conversation to free up context",
  contextTooltipTitle: "Context window",
  contextUsedLine: "Used: {used} {tokens}",
  contextTotalLine: "Total: {total} {tokens}",
  contextPctLine: "Load: {percent}%",
  contextRemainingLine: "Remaining: {remaining} {tokens}",
  contextNoTotalLine: "Used: {used} {tokens} (window unknown)",
  sessionUsageLabel: "Session: {tokens} tokens · {cost}",
  usageTooltipTitle: "Session usage",
  usageTokensLine: "Tokens: {tokens}",
  usageCostLine: "Cost: {cost}",
  usageContextLine: "Context: {used} of {total} tokens ({percent}%)",
  usageContextNoTotalLine: "Context: {used} tokens in use",
  tokensUnit: "tokens",

  // --- webview/render.ts -------------------------------------------------
  codeLanguage: "Code",
  copyCode: "Copy code",
  insertCode: "Insert code at cursor",
  openCodeFile: "Open code in new file",
  relativeJustNow: "just now",
  relativeMinutes: "{n} min ago",
  relativeHours: "{n} h ago",
  relativeDays: "{n} d ago"
} as const;

/** Deutsch muss exakt dieselben Keys abdecken. */
const DE: Record<keyof typeof EN, string> = {
  filePart: "[Datei: {name}]",
  errOutputLength: "Antwort wurde wegen des Längenlimits abgebrochen.",
  errContextOverflow: "Kontextlimit des Modells erreicht.",
  errUnknownServer: "Unbekannter Serverfehler.",
  questionDefaultHeader: "Frage",
  stepFailed: "Schritt fehlgeschlagen",
  toolError: "Werkzeugfehler",

  attachmentImage: "Bild",
  attachmentFile: "Datei",
  retryBanner: "Server wiederholt den Versuch (Nr. {attempt}): {message}",

  errAuth: "Falsches Server-Passwort – mit 'OpenCode Chat: Server-Passwort setzen' korrigieren.",
  errUnreachable:
    "OpenCode-Server nicht erreichbar unter {url} – läuft 'opencode serve' mit dem richtigen Port?",
  errNotFound: "Ressource nicht gefunden",
  errBadRequest: "Ungültige Anfrage",
  errConflict: "Konflikt (Session in Verwendung?)",
  errHttp: "Serverfehler (HTTP {status})",
  errServerVersionUpdate:
    "Der Server unterstützt diese API-Version nicht – bitte OpenCode-Server aktualisieren (opencode update).",
  errServerVersion:
    "Der Server unterstützt diese API-Version nicht – bitte OpenCode-Server aktualisieren.",
  errTimeout: "Zeitüberschreitung bei Verbindung zu {url}",

  errNoAdmittedPrompt: "Unerwartete Antwort des Prompt-Endpunkts (ohne admitted Eingabe).",

  notifyAuth:
    "Keine Verbindung: falsches Server-Passwort – Befehl 'OpenCode Chat: Server-Passwort setzen'.",
  notifyNoConnection:
    "Keine Verbindung zum Server – Befehl 'OpenCode Chat: Verbindung neu aufbauen'.",
  streamReconnectDetail: "Verbindung unterbrochen, verbinde neu…",
  notifyRetryNoMessage: "Keine Nutzernachricht zum Wiederholen vorhanden.",
  notifyCompactBusy: "Session ist beschäftigt – Kompaktieren ist gerade nicht möglich.",
  notifyCompactStarted: "Session wird kompaktiert…",

  statusConnecting: "$(loading~spin) OpenCode: Verbindung…",
  statusConnectedTooltip: "OpenCode-Server verbunden.",
  statusAuthText: "$(shield) OpenCode Chat: Passwort",
  statusAuthDefaultDetail: "Falsches Server-Passwort.",
  statusAuthClick: "Klicken: Passwort setzen",
  statusOfflineDetail: "Server nicht erreichbar.",
  statusOfflineClick: "Klicken: neu verbinden",
  statusDisconnectedDetail: "Verbindung unterbrochen, verbinde neu…",
  statusManagedTooltip: "Läuft als Erweiterungsprozess.",

  serverStartError: "OpenCode-Server konnte nicht gestartet werden: {message}",
  serverEnoentHint:
    'Befehl nicht gefunden. Falls "opencode" nicht im PATH des Extension Hosts liegt, die Einstellung opencodeChat.serverCommand auf den absoluten Pfad setzen (z. B. ~/.opencode/bin/opencode).',
  serverExited: "Der {label} OpenCode-Server wurde beendet (code={code}).",
  serverExitedDetailsSuffix: 'Details: Ausgabe-Kanal "OpenCode Server".',
  serverExitedAutoLabel: "automatisch gestartete",
  serverExitedManualLabel: "lokale",
  serverStartedAuto: "OpenCode-Server wurde lokal gestartet, verbinde…",
  serverStartedManual: "OpenCode-Server startet auf Port {port}, verbinde…",
  serverUrlInvalid: "Ungültige serverUrl: {url}",
  serverAlreadyRunning: "Der lokale Server läuft bereits.",
  portInUse: "Auf diesem Port läuft bereits ein Server.",
  serverRestarting: "Lokaler OpenCode-Server wird neu gestartet…",
  externalServerNotRestartable:
    "Auf diesem Port läuft ein Server, den die Erweiterung nicht gestartet hat – er kann von hier aus nicht neu gestartet werden.",
  passwordInputPrompt: "Leer lassen, um das gespeicherte Passwort zu entfernen.",
  passwordSettingShadows:
    "Die Einstellung opencodeChat.password ist nicht leer und hat Vorrang vor dem im SecretStorage gespeicherten Passwort.",
  noManagedServer: "Es läuft kein vom OpenCode-Chat gestarteter Server.",
  serverStopped: "Lokaler OpenCode-Server wird beendet.",
  diagInfo: "OpenCode Chat: Diagnose im Ausgabe-Kanal 'OpenCode Chat'.",
  noAnswerToCopy: "Keine Antwort zum Kopieren vorhanden.",
  noAnswerToInsert: "Keine Antwort zum Einfügen vorhanden.",
  noAnswer: "Keine Antwort vorhanden.",
  fileLabelDefault: "Datei",
  fileSaveError: 'Datei "{label}" konnte nicht gespeichert werden.',
  bypassConfirm:
    "Der Bypass-Modus gibt JEDE Berechtigungsanfrage dieser Session automatisch frei – auch Shell-Befehle und Web-Zugriffe. Es greifen nur noch deny-Regeln aus opencode.json. Aktivieren?",
  bypassEnable: "Bypass aktivieren",
  bypassEnableAlways: "Aktivieren, nicht mehr fragen",
  insecureServerUrl:
    "Die Server-URL {url} zeigt per unverschlüsseltem HTTP auf einen entfernten Host – das Server-Passwort wird im Klartext übertragen. Besser https:// oder einen SSH-Tunnel auf 127.0.0.1 verwenden.",
  newChatTabTitle: "OpenCode Chat – neu",

  webStatusConnected: "Verbunden",
  webStatusConnecting: "Verbinde…",
  webStatusDisconnected: "Verbindung unterbrochen",
  webStatusAuthError: "Passwort fehlerhaft",
  webStatusUnreachable: "Server offline",
  suggestionExplain: "Erkläre mir das Projekt in diesem Workspace in wenigen Sätzen.",
  suggestionImprove:
    "Welche Fehler oder Verbesserungen siehst du in meinem zuletzt geöffneten Code?",
  suggestionTest: "Schreibe mir einen passenden Test für meinen aktuellen Code.",

  chatListToggle: "Chat-Liste anzeigen/ausblenden",
  newChatTab: "Neuen Chat-Tab öffnen",
  openEditorTab: "In Editor-Tab öffnen",
  chatTabsLabel: "Chat-Tabs",
  chatListLabel: "Chat-Liste",
  searchPlaceholder: "Chats suchen…",
  chatsLabel: "Chats",
  jumpToLatest: "Zum neuesten Nachricht",
  working: "arbeitet …",
  selectModel: "Modell auswählen",
  selectThinkLevel: "Denk-Stufe auswählen",
  modelMenuTitle: "Modell auswählen",
  modelDefaultItem: "Standard (empfohlen)",
  modelDefaultDesc: "Standardmodell des Servers verwenden",
  modelAuto: "Auto",
  selectMode: "Permission-Modus auswählen",
  modeMenuTitle: "Permission-Modus auswählen",
  modeAsk: "Fragen",
  modeAuto: "Auto",
  modeBypass: "Bypass",
  modeAskDesc: "Vor jeder Änderung fragen",
  modeAutoDesc: "Dateiänderungen automatisch freigeben",
  modeBypassDesc: "Alles automatisch freigeben",
  modePlan: "Plan",
  modePlanDesc: "Plant, ohne etwas zu ändern",
  autoApproved: "automatisch freigegeben",
  thinkingLevel: "Denk-Stufe",
  modelContextDesc: "{n}k Kontext",
  modelVisionDesc: "Vision",
  modelReleasedDesc: "Erschienen {n}",
  inputPlaceholder: "Nachricht… ( / = Befehl, Enter = senden, Shift+Enter = Zeile)",
  inputAriaLabel: "Nachricht",
  commandsLabel: "Befehle",
  openCommands: "Befehlsmenü öffnen",
  send: "Senden",
  stopResponse: "Antwort stoppen",
  attachFiles: "Dateien auswählen…",
  settingsLabel: "Einstellungen",
  settingsRestartTitle: "Lokalen Server neu starten",
  settingsRestartDesc: "Neue opencode-Konfiguration laden, z. B. nach API-Key-Wechsel",
  settingsReconnectTitle: "Neu verbinden",
  settingsReconnectDesc: "Verbindung zum lokalen Server neu aufbauen",
  settingsPasswordTitle: "Server-Passwort ändern",
  settingsPasswordDesc: "Neues Passwort für den lokalen Server setzen",
  imageTooBig: "Bild „{name}“ ist größer als 8 MB.",
  imageReadError: "Bild konnte nicht gelesen werden.",
  localFileTooBig: "Datei „{name}“ ist größer als 20 MB.",
  localFileReadError: "Datei „{name}“ konnte nicht gelesen werden.",
  searchLabel: "Chats suchen",
  chatFallback: "Chat",
  editCancel: "Bearbeitung abbrechen",
  newChatTitle: "Neuer Chat",
  tabClose: "Tab schließen",
  defaultModel: "Standardmodell (Server)",
  standard: "Standard",
  noChatsFound: "Keine Chats gefunden.",
  runningSuffix: " · läuft",
  renameTitle: "Umbenennen",
  newTitlePlaceholder: "Neuer Titel",
  roleYou: "Du",
  roleSystem: "System",
  copyMessage: "Nachricht kopieren",
  editResend: "Nachricht bearbeiten und neu senden",
  regenerate: "Erneut generieren",
  retryButton: "Wiederholen",
  thinkingLabel: "Überlegungen",
  toolLabel: "Werkzeug",
  emptyHint: "Stelle eine Frage oder starte einen neuen Chat.",
  permissionAllowPrefix: "Zugriff freigeben: ",
  responseSent: "Antwort gesendet",
  permAllowOnce: "Zulassen (einmal)",
  permAllowAlways: "Immer zulassen",
  permDeny: "Ablehnen",
  questionServerTitle: "Frage vom Server",
  ownAnswerPlaceholder: "Eigene Antwort…",
  ownAnswerLabel: "Eigene Antwort",
  questionProgress: "{answered} von {total} beantwortet",
  questionSend: "Antworten senden",
  bannerAuthText: "Falsches Server-Passwort.",
  bannerAuthAction: "Passwort setzen",
  headerStatusAuthClick: "Klicken: Passwort setzen",
  headerStatusReconnectClick: "Klicken: neu verbinden",
  bannerOfflineText: "Server nicht erreichbar",
  bannerOfflineAction: "Neu verbinden",
  bannerDisconnectedText: "Verbindung zum Server unterbrochen – verbinde neu…",
  bannerConnectingText: "Verbinde mit dem OpenCode-Server…",
  attachmentRemovePrefix: "Anhang entfernen: ",
  sendQueued: "Senden (wird eingereiht, wenn der Server bereit ist)",
  noConnection: "Keine Verbindung",
  editResendMode: "Nachricht bearbeiten – Enter sendet die geänderte Version neu.",
  compactSession: "Session kompaktieren",
  compactSessionDesc: "Unterhaltungsverlauf zusammenfassen, um Kontext freizugeben",
  contextTooltipTitle: "Kontextfenster",
  contextUsedLine: "Belegt: {used} {tokens}",
  contextTotalLine: "Gesamt: {total} {tokens}",
  contextPctLine: "Auslastung: {percent} %",
  contextRemainingLine: "Verbleibend: {remaining} {tokens}",
  contextNoTotalLine: "Belegt: {used} {tokens} (Fenster unbekannt)",
  sessionUsageLabel: "Session: {tokens} Tokens · {cost}",
  usageTooltipTitle: "Session-Nutzung",
  usageTokensLine: "Tokens: {tokens}",
  usageCostLine: "Kosten: {cost}",
  usageContextLine: "Kontext: {used} von {total} Tokens ({percent} %)",
  usageContextNoTotalLine: "Kontext: {used} Tokens in Gebrauch",
  tokensUnit: "Tokens",

  codeLanguage: "Code",
  copyCode: "Code kopieren",
  insertCode: "Code am Cursor einfuegen",
  openCodeFile: "Code in neuer Datei oeffnen",
  relativeJustNow: "gerade eben",
  relativeMinutes: "vor {n} Min.",
  relativeHours: "vor {n} Std.",
  relativeDays: "vor {n} Tg."
};

const CATALOGS: Record<Locale, Record<keyof typeof EN, string>> = { en: EN, de: DE };

export type CatalogKey = keyof typeof EN;

/**
 * Übersetzt einen Katalog-Key ins gegebene Locale und ersetzt dabei
 * {param}-Platzhalter durch die Werte aus params.
 */
export function t(
  locale: Locale,
  key: CatalogKey,
  params?: Record<string, string | number>
): string {
  let text = CATALOGS[locale][key];
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${name}\\}`, "g"), String(value));
    }
  }
  return text;
}
