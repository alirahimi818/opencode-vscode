# Changelog

Alle nennenswerten Änderungen an diesem Projekt werden in dieser Datei
dokumentiert. Das Format folgt [Keep a Changelog](https://keepachangelog.com/de/1.1.0/),
die Versionierung folgt [SemVer](https://semver.org/lang/de/).

## [1.2.0] – 2026-12-01

### Hinzugefügt

- **Berechtigungs-Anfragen von Subagenten im Haupt-Chat:** Anfragen aus
  Kind-Sessions (z. B. `websearch`, `edit` eines Hintergrund-Agenten)
  erscheinen jetzt als Karte im Haupt-Chat mit dem Hinweis, welcher Agent
  fragt; die Antwort geht an die Kind-Session. Vorher warteten solche Agenten
  unbemerkt, bis man ihren Chat öffnete. Der Permission-Modus des Haupt-Chats
  (Auto/Bypass) gilt auch für seine Subagenten; offene Anfragen laufender
  Subagenten werden nach einem Reload nachgeladen. In der Zeile über der
  Eingabe zeigt ein Chip „N warten auf Freigabe“, in der Hintergrund-Liste
  steht der Agent auf „wartet auf deine Freigabe“.
- **Hintergrund-Aufgaben sichtbar:** Über dem Eingabefeld steht alles in
  einer Zeile: „arbeitet…“ (auch wenn nur noch Subagenten laufen – der
  Haupt-Agent ist dann schon fertig), „N laufen“, „N unterbrochen“ (Subagenten,
  die abgebrochen oder fehlgeschlagen sind, ohne dass man sie selbst gestoppt
  hat), „N warten auf Freigabe“ und der Fortschritt der Aufgabenliste (Klick
  zeigt sie, Klick daneben schließt). Erfasst werden Subagenten (auch
  verschachtelt) und Shell-Jobs (Jobs-API mit `descendants=true` und
  `experimental.job.updated`). Ein Klick auf „laufen“/„unterbrochen“ öffnet
  die Liste mit Laufzeit, Status und Öffnen/Stoppen/Weiter; sie gruppiert
  Shell-Befehle unter ihrem Subagenten (beendete nur gezählt, aufklappbar)
  und klappt Beendetes zu. Jederzeit auch per Befehl „OpenCode Chat:
  Hintergrund-Aufgaben“.
- **Weiter nach Unterbrechung:** Abgebrochene oder fehlgeschlagene
  Subagenten lassen sich fortsetzen (Prompt an die Kind-Session; die
  Eltern-Session erhält danach automatisch das neue Ergebnis und arbeitet
  weiter – live verifiziert). Nicht wiederholbare Fehler im Chat (z. B. eine
  Zeitüberschreitung beim Provider) bieten ebenfalls „Weiter“.
- **Senden während der Agent arbeitet:** Ein Button für Senden und Stoppen –
  arbeitet der Agent und ist das Eingabefeld leer, stoppt er; sobald Text da
  ist, sendet er. Rechtsklick wählt die Zustellart: **Jetzt senden**
  (`delivery: "steer"`, vor dem nächsten Schritt des Agenten – Standard,
  `Enter`), **Einreihen** (`"queue"`, nach der laufenden Arbeit – auch
  `Alt+Enter`) und **Stoppen und senden** (Abbruch, dann Senden). Beide
  Zustellarten live gegen Server 2.4.3 verifiziert.
- **Entwurf pro Chat:** Jeder Chat (und der neue, leere Chat) hat sein
  eigenes Eingabefeld. Der Text wird fortlaufend im Projekt gespeichert
  (`workspaceState`) und überlebt Reload, Schließen des Tabs und Neustart von
  VS Code; beim Wechsel zwischen Chats wird gesichert und geladen, Senden
  löscht den Entwurf.
- **Prompt-Verlauf mit ↑/↓:** `↑` mit dem Cursor am Anfang des Eingabefelds
  (oder bei leerem Feld) holt den vorigen Prompt, `↓` am Ende den nächsten;
  hinter dem neuesten kommt der eigene Entwurf zurück. Erst die Prompts des
  aktuellen Chats, dann die übrigen des Projekts (letzte 100). Im
  mehrzeiligen Text bewegen die Pfeile weiter normal den Cursor.
- **Suche im Chat:** Lupe in der Kopfzeile bzw. `Strg+F` (`Cmd+F`) öffnet
  eine Suchleiste. Gesucht wird im ganzen Chat – Treffer in älteren, noch
  nicht angezeigten Nachrichten werden nachgeladen –, Treffer werden
  markiert, zugeklappte Tool-Zeilen öffnen sich. `Enter` = älterer,
  `Umschalt+Enter` = neuerer Treffer, `Esc` schließt (stoppt dann nicht die
  Antwort). Ein Umschalter in der Leiste bezieht Denken und Tool-Ausgaben ein
  (Standard: aus, wird gemerkt). Neuer Befehl „OpenCode Chat: Im
  Chat suchen“.
- **Diff an jeder Datei-Änderung des Agenten:** Tool-Zeilen von `edit`/`patch`
  zeigen `+/−` in der Kopfzeile; aufgeklappt folgt der farbige Diff
  (aus `metadata.files`, in Historie und Live-Event), „Diff öffnen“ zeigt
  die geänderten Bereiche im Diff-Editor von VS Code.
- **Änderungen eines Chats:** Neuer Kopfzeilen-Button öffnet ein Panel mit
  allen Dateien, die der Chat geändert hat (Status, Ordner, +/−; über
  `GET /api/session/{id}/diff?from=<erste Nachricht>`). Ein Klick öffnet den
  Diff-Editor von VS Code: links der Stand vor dem Chat (aus dem
  Voll-Kontext-Patch rekonstruiert), rechts die echte, editierbare Datei.
  Das Panel lädt beim Öffnen, beim Chat-Wechsel und nach jeder Runde neu.
  Auch die Dateien des Zurückspulens öffnen jetzt im Diff-Editor statt als
  Patch-Text.
- **Subagent-Status über die Jobs-API:** Die Karten zeigen den echten
  Zustand – läuft, fertig, fehlgeschlagen oder **abgebrochen** – live über
  `experimental.job.updated` und nach einem Reload über die Job-Liste bzw.
  `outcome` der Kind-Session. Vorher blieb eine Karte ohne
  Ergebnis-Nachricht dauerhaft auf „läuft“. „Stoppen“ bricht den Job über
  `POST /api/experimental/job/{id}/cancel` ab (Rückfall: Interrupt).
- **Aufgabenliste schaltbar:** Das Tool `todowrite` ist serverseitig
  standardmäßig aus. Einstellungen-Menü → „Aufgabenliste des Agenten“
  setzt `experimental.todo` in `opencode.json` (Projekt-Datei, wenn sie den
  Wert festlegt, sonst global); der Server übernimmt es in wenigen Sekunden.
- **Ersteinrichtung ohne Handarbeit:** Ohne explizite Server-Adresse
  startet die Extension den offiziellen OpenCode-Hintergrund-Dienst
  (`opencode service start`) und verbindet sich über die Service-Discovery.
  Die CLI wird auch außerhalb des PATH gefunden (`~/.opencode/bin`,
  `~/.local/bin`, npm-/scoop-/choco-Shims, `%LOCALAPPDATA%\Programs\opencode-cli`,
  Sidecar der Desktop-App); eine Linux-Pfad-Einstellung, die per
  Settings-Sync unter Windows landet, wird übergangen. Fehlt etwas, zeigt
  der Chat ein Banner mit Aktion: **OpenCode installieren** (offizieller
  v2-Installer im Terminal – `curl -fsSL https://opencode.ai/v2/install | bash`
  bzw. unter Windows dieselben Schritte als PowerShell-Skript ohne npm/Node
  – `opencode.exe` nach `%USERPROFILE%\.opencode\bin`, Benutzer-PATH ergänzt;
  danach verbindet sich
  der Chat von selbst), **Programm wählen…**, Download-Seite,
  **OpenCode aktualisieren** (1.x), **Provider verbinden**
  (`opencode auth login`, wenn kein Modell verfügbar ist), **Log
  anzeigen** bei Startfehlern. Statusleiste und der neue Befehl
  „OpenCode Chat: Einrichtung prüfen“ führen zum selben Ablauf.
- **Automatische Erkennung des OpenCode-Hintergrund-Dienstes:** Läuft die
  OpenCode-Desktop-App (bzw. `opencode serve --service`), verbindet sich
  die Extension jetzt direkt mit ihrem Server – ohne feste Adresse und
  ohne einen eigenen Server zu starten. Der Dienst schreibt seine
  Live-Daten (Port, Passwort, PID) in eine State-Datei
  (Linux/WSL: `~/.local/state/opencode/service.json`, Windows:
  `%USERPROFILE%\.local\state\opencode\service.json`); die Extension
  liest sie und bestätigt den Dienst per Health-Check (401 = veralteter
  Eintrag nach einem Crash → Fallback auf das bisherige Verhalten).
- **Manuelle Server-Adresse:** Wenn die automatische Erkennung nicht
  reicht (z. B. Server auf einem anderen Rechner), lässt sich die
  Adresse jetzt direkt setzen – per Befehl „OpenCode Chat: Server-Adresse
  setzen“, über den Menüpunkt „Server-Adresse“ im Webview-Einstellungsmenü
  (Zahnrad) oder über den Button „Server-Adresse…“ im Offline-Banner.
  Eingabe leer lassen = zurück zur automatischen Erkennung.
  Eine explizit gesetzte `opencodeChat.serverUrl` hat gegenüber der
  Erkennung immer Vorrang.
- **Diagnose & Log:** Die Diagnose und die Verbindungszeilen melden jetzt,
  ob das Ziel ein erkannter Service ist („Ziel: … (erkannter Service)“).
- **Skills im Chat:** Das `/`-Menü listet neben den Befehlen alle Skills
  des Servers (Projekt, persönlich – inkl. `~/.claude/skills` – und
  eingebaut) mit „Skill“-Badge. Die Auswahl hängt einen Skill-Chip an,
  der mit der nächsten Nachricht als `skills: [{ id }]` gesendet wird.
  Die Liste aktualisiert sich über das Server-Event `skill.updated`.
- **Verwaltungs-Modal im Chat** mit den Tabs „Skills“ und „MCP-Server“
  (statt Dialogen in der VS-Code-Befehlsleiste); Öffnen über das
  Einstellungen-Menü (Zahnrad oben: „Skills“, „MCP-Server“), das
  `/`-Menü („Skills verwalten…“) oder die Befehle „OpenCode Chat: Skills verwalten“ / „MCP-Server
  verwalten“ (öffnen das Modal in der Seitenleiste).
- **Skill-Verwaltung:** Skills durchsuchen, im Chat verwenden,
  `SKILL.md` öffnen und neue Skills anlegen – als Vorlage (Projekt
  `.opencode/skills/` oder global `~/.config/opencode/skills/`) oder als
  vorbereiteter Prompt, mit dem der Agent den Skill schreibt.
- **MCP-Verwaltung:** Live-Status aller MCP-Server,
  Hinzufügen per Vorlage (Playwright headless, Context7) oder eigenem
  Befehl/URL, Verbinden/Trennen zur Laufzeit, dauerhaftes
  (De)aktivieren und Entfernen in der `opencode.json` (Projekt oder
  global; Kommentare bleiben dank `jsonc-parser` erhalten) sowie
  Anmeldung über `opencode mcp auth` im Terminal. Entfernen verlangt
  eine Bestätigung direkt in der Zeile; während des Wartens auf den
  Server zeigt das Modal einen Fortschrittshinweis.
- **Paket-Inhalt:** `.vscodeignore` schließt jetzt `AGENTS.md`, eine
  Projekt-`opencode.json`, `.playwright-mcp/` und Screenshots im
  Projektwurzelverzeichnis aus (lokale Builds enthielten `AGENTS.md`).
- **Installations-Skript:** `npm run package` deinstalliert auch die
  früheren Extension-IDs (`twos.opencode-chat`, `twos.opencode-vscode`),
  die dieselbe View registrieren und sonst die neue Version verdecken.
- **Subagent-Karten:** Startet der Agent einen Subagenten (Tool
  `subagent`), zeigt der Chat eine Karte mit Agent, Aufgabe und Status
  (läuft / fertig / fehlgeschlagen) sowie „Öffnen“ (Kind-Session als
  Editor-Tab) und „Stoppen“. Das Ergebnis erscheint als einklappbare
  Karte; Kind-Sessions tauchen nicht mehr in der Chat-Liste auf.
- **Aufgabenliste:** Aufrufe von `todowrite` erscheinen als Checkliste
  mit Fortschritt statt als Tool-Zeile.
- **Agenten-Tab** im Verwaltungs-Modal (Einstellungen → „Agenten“):
  primäre Agenten für den Chat wählen (im leeren Chat für die nächste
  Session), Subagenten per `@`-Chip ansprechen (`agents: [{ name }]`),
  Agenten-Datei öffnen und neue Agenten anlegen (`.opencode/agents/`
  bzw. `~/.config/opencode/agents/`, als Datei oder vom Agenten
  geschrieben). Die Modus-Pill zeigt einen eigenen Agenten mit Namen.
- **Chats löschen und auf dem Server umbenennen:** Die Chat-Liste hat
  einen Löschen-Button mit Bestätigung in der Zeile (`DELETE
/api/session/{id}`, Subagenten-Sitzungen werden mitgelöscht);
  Umbenennen schreibt den Titel per `PATCH` auf den Server und fällt nur
  bei einem Fehler (ältere Server) auf den lokalen Anzeigetitel zurück.
- **Zurückspulen (Rewind):** Jede Nutzernachricht hat „Bis hierher
  zurückspulen“: die Dateien kehren sofort auf den Stand vor dieser
  Nachricht zurück, der Text landet zum Bearbeiten im Eingabefeld, spätere
  Nachrichten werden gedimmt. Eine Leiste über dem Eingabefeld zeigt die
  wiederhergestellten Dateien (Klick zeigt den Patch als Diff) mit
  „Rückgängig“ und „Bestätigen“; die nächste Nachricht bestätigt
  automatisch (Revert-API des Servers, live verifiziert).
- **Neues Logo:** das OpenCode-App-Icon mit einer Chat-Sprechblase als
  Badge (statt des bisherigen, dem VS-Code-Logo ähnelnden Icons); Quelle
  `media/icon.svg`, das einfarbige Seitenleisten-Icon passt dazu.
- **README neu:** kürzer, mit Installation in zwei Schritten und neuen
  Screenshots (Chat, Subagenten, Zurückspulen, Skills, Agenten, MCP).
- **Windows nativ:** Der Server-Start findet `opencode` jetzt auch als
  `.cmd`-/`.bat`-Shim (vorher ENOENT bzw. EINVAL), Stoppen beendet unter
  Windows den ganzen Prozessbaum (`taskkill /T`; vorher lief der Server
  verwaist weiter), der Workspace-Pfad wird wie bei OpenCode mit großem
  Laufwerksbuchstaben übergeben (Projektfilter der Chat-Liste) und
  Pfadvergleiche sind trenner-unabhängig. `opencodeChat.serverCommand`
  darf eine Befehlszeile sein, z. B. `wsl.exe -e …` für einen
  Windows-Ordner mit OpenCode in WSL (live verifiziert).
- **Farbiges Logo** (`media/icon.png`) als Icon der Chat-Editor-Tabs, des
  Titelleisten-Buttons und auf dem Startbildschirm des Chats. Das Icon der
  Seitenleiste bleibt einfarbig (VS Code zeichnet es als Maske).

### Geändert

- Die Modus-Auswahl (Fragen/Auto/Bypass/Plan) steht jetzt direkt neben dem
  Senden-Button; das Menü öffnet rechtsbündig.
- **Suche im Chat:** Standardmäßig wird nur das Gespräch durchsucht
  (Nachrichten und Antworten); der Umschalter (Ebenen-Symbol) bezieht auch
  Denken, Tool-Ausgaben (gelesene/geänderte Dateien, Shell), Diffs und
  Aufgabenlisten ein.
- `/`-Symbol im Eingabefeld so hoch wie die übrigen Symbole.
- **Lange Chats schneller:** Die Ansicht rendert zunächst nur die letzten
  80 Nachrichten („Frühere Nachrichten anzeigen“ lädt blockweise nach), und
  Beginn/Ende einer Antwort bauen die Nachrichtenliste nicht mehr komplett
  neu auf – nur noch die letzten Nachrichten und der Rahmen. Gemessen: der
  längste Chat hatte 1079 Nachrichten (≈ 4 MB fürs Webview), die bisher bei
  jedem Antwortbeginn und -ende vollständig neu gerendert wurden.
- **Keine verwaisten Server-Prozesse mehr:** Im Automatik-Modus startet
  die Extension keinen eigenen `opencode serve` pro Fenster mehr, sondern
  nutzt den Hintergrund-Dienst (eine Instanz pro Benutzer und Umgebung,
  von allen Fenstern geteilt, übersteht Reloads). „Server neu starten/
  stoppen“ wirken dann als `opencode service restart/stop`. Ein fremder
  Server mit falschem Passwort auf Port 4096 wird umgangen statt
  angemeckert. Der eigene Server-Prozess bleibt für eine explizite
  localhost-Adresse und für Befehlszeilen wie `wsl.exe -e …`.
- **Passwort-Priorität:** Ein erkannter Dienst nutzt immer sein eigenes
  Passwort aus `service.json` (mit dem die Erkennung ihn gerade bestätigt
  hat); sonst explizite `opencodeChat.password`-Einstellung > SecretStorage.
- **Auto-Start:** wird nicht für einen erkannten externen Service
  ausgeführt (kein zweiter Server); stirbt der Dienst, greift der
  bisherige Auto-Start auf `http://127.0.0.1:4096` als Fallback.
- **Passwort-Neustart des eigenen Servers:** greift im
  Config-Change-Handler nur noch, wenn das konfigurierte Ziel exakt der
  Port des verwalteten Servers ist – ein Wechsel auf einen externen
  Service löst keinen Server-Neustart mehr aus.
- `opencodeChat.serverUrl`: nicht explizit gesetzt (oder leer) bedeutet
  jetzt „automatische Erkennung“, nicht mehr „fix 4096“.
- **Chat-Liste pro Projekt:** Die Liste zeigt standardmäßig nur die Chats
  des geöffneten Projekts (erster Workspace-Ordner – derselbe Pfad, mit
  dem neue Chats angelegt werden); bisher erschienen die Chats aller
  Projekte in jedem Fenster. Ein Umschalter „Dieses Projekt / Alle
  Projekte“ unter der Suche wechselt den Umfang (pro Workspace
  gespeichert); bei „Alle Projekte“ trägt jede Zeile den Projektordner.
  Gefiltert wird server-seitig über `GET /api/session?directory=…`
  (exakter Pfad, live verifiziert). Ohne Workspace-Ordner bleibt es bei
  allen Chats.
- **Playwright-Vorlage:** Im Projekt-Scope landen alle Playwright-Dateien
  (Screenshots, Snapshots – auch mit explizitem Namen) in
  `.playwright-mcp/`: `cwd: ".playwright-mcp"` + `--ignore-roots` +
  `--output-dir .`; die Extension legt den Ordner an. Live verifiziert:
  OpenCode meldet per MCP-roots den Projektordner, daher landeten
  benannte Screenshots bisher im Projekt. Global (ohne Ordner in jedem
  Projekt) nur `--output-dir .playwright-mcp`.
- **`opencode.json` ist nicht mehr Teil des Repos** (`.gitignore`) – die
  MCP-Auswahl ist pro Entwickler.
- Die einfarbigen `chat-icon-light/dark.svg` entfallen.

### Behoben

- **Permission-Modi wirken jetzt wirklich:** Server 2.4.x erlaubt
  Dateiänderungen im Projekt, Shell und Web-Suche standardmäßig – im Modus
  „Fragen“ kam deshalb nie eine Anfrage (live geprüft: Datei wurde ohne
  Rückfrage geschrieben). Die Extension setzt pro Session die passenden
  Server-Regeln (`PATCH /api/session/{id}` `{ permissions }`): Fragen =
  Dateiänderungen und Shell fragen, Auto = Dateiänderungen erlaubt / Shell
  fragt, Bypass = alles Übliche erlaubt. Gilt beim Anlegen, beim Moduswechsel,
  vor dem ersten Prompt älterer Sessions und für Subagenten (Modus des
  Haupt-Chats). Live verifiziert: „Fragen“ fragt vor dem Schreiben, „Auto“
  schreibt direkt.
- **Berechtigungen beantworten mit Server 2.4.x:** Jede Antwort (auch die
  automatische Freigabe im Modus Auto/Bypass) scheiterte mit
  `Missing key at ["decision"]` – der Server erwartet jetzt `{ decision }`
  statt `{ reply }` (live verifiziert). Die Extension sendet `decision` und
  fällt bei älteren Servern (2.3.x) auf `reply` zurück.
- **Subagent-Ergebnisse von Server 2.4.x** zeigten die Hülle
  `<background-result …>` als Text; sie wird jetzt wie `<subagent …>` entfernt.
  Nach „Weiter“ gilt das neueste Ergebnis.
- **Tool-, Shell- und Denk-Zeilen** sind nur noch offen, solange sie laufen
  (fehlgeschlagene Tools bleiben offen); fertige Zeilen klappen zu. Live
  blieben bisher alle Tool-Zeilen offen (die gestreamte Eingabe galt als
  Detailtext), Shell-Zeilen öffneten sich sogar erst nach dem Ende. Selbst
  auf- oder zugeklappte Zeilen behalten ihren Zustand beim Neuzeichnen.
- **WSL und Windows nativ gleichzeitig:** Das Server-Passwort liegt im
  SecretStorage jetzt pro Umgebung (`opencodeChat.serverPassword.<remote>-<plattform>`,
  z. B. `wsl-linux` / `local-win32`). Vorher teilten sich die lokale
  Windows-Instanz und die WSL-Instanz denselben Eintrag (VS Code speichert
  Remote-Secrets auf dem Windows-Client) – das Passwort der einen Seite
  überschrieb das der anderen, die Folge war „Authentication required“
  (401) mal unter Windows, mal unter WSL. Der alte gemeinsame Eintrag
  wird nicht mehr verwendet; ein bereits laufender Server mit altem
  Passwort muss einmal neu gestartet werden.
- **„Zum neuesten Beitrag“-Button** saß wegen `translateX(50%)` rechts
  neben der Mitte; jetzt ein kleiner runder ↓-Button, zentriert, mit Punkt
  für neue Inhalte, während man weiter oben liest.
- **Platzhalter des Eingabefelds** brach in schmalen Seitenleisten um und
  wurde abgeschnitten; jetzt kurz und einzeilig („OpenCode fragen…“), die
  Tastenhinweise stehen im Tooltip.
- **Lange Tool-Zusammenfassungen** (z. B. JSON-Ergebnisse von MCP-Tools)
  füllten die Tool-Zeile; jetzt höchstens zwei Zeilen, der volle Text im
  aufklappbaren Bereich.
- **Menüs schließen bei Klick außerhalb:** Das `/`-Befehlsmenü und die
  Chat-Liste (Verlauf) blieben offen, bis man sie erneut umschaltete.
- **Leere Sessions im Verlauf:** Sessions ohne Titel, Kosten und Tokens
  (nie beantwortet – entstanden, wenn nach dem Anlegen der erste Prompt
  scheiterte, z. B. der 400er bei Auswahl-Anhängen vor 1.0.1) werden in
  der Chat-Liste ausgeblendet, sofern sie nicht gerade geöffnet sind,
  laufen oder lokal benannt wurden.
- **Bundle:** esbuild bevorzugt für den Extension-Host jetzt ESM-Einstiege
  (`mainFields: ["module", "main"]`); der UMD-Build von `jsonc-parser`
  hätte im `.vsix` die Aktivierung mit „Cannot find module
  './impl/format'“ scheitern lassen.
- **Kontextfenster „unbekannt“:** Ohne explizite Modellwahl (Server-Standard)
  fand die Kontextanzeige kein Modell und zeigte nur die belegten Tokens.
  Jetzt dient das Modell der letzten Antwort der Session als Rückfall.
- **Live-Tool-Events:** Server 2.3.2 nennt die Aufruf-ID `id` statt
  `callID`; alle `session.tool.*`-Events wurden deshalb verworfen und
  Tool-Zeilen erschienen erst nach dem Neuladen der Historie.
- **System-/synthetische Nachrichten** zeigten nur „…“ statt ihres
  Textes.
- **Paket-Inhalt:** PNG-Dateien im Projektwurzelverzeichnis (z. B.
  Screenshots aus Agenten-Sitzungen) landen nicht mehr im `.vsix`.

## [1.1.0] – 2026-11-30

### Hinzugefügt

- **Bestätigung vor dem Bypass-Modus:** Der Wechsel in „Bypass“ (gibt
  jede Berechtigungsanfrage frei, auch Shell-Befehle) zeigt jetzt einen
  modalen Warnhinweis; „Aktivieren, nicht mehr fragen“ merkt sich die
  Wahl global.
- **Warnung bei unverschlüsselter Remote-Server-URL:** Zeigt
  `opencodeChat.serverUrl` per `http://` auf einen nicht-lokalen Host und
  ist ein Passwort gesetzt, warnt die Extension einmal pro URL, dass das
  Passwort im Klartext übertragen wird.
- **CI:** GitHub-Actions-Workflow (`lint`, `typecheck`, `test`, `build`)
  für Pushes auf `main` und Pull Requests.

### Geändert

- **Private Ablage für Datei-Anhänge:** Statt des festen, geteilten
  Verzeichnisses `/tmp/opencode-chat-attachments` legt jeder
  Extension-Host per `mkdtemp` ein eigenes Verzeichnis (Modus 0700) an;
  Dateien werden mit 0600 geschrieben und das Verzeichnis beim
  Deaktivieren entfernt.
- **README:** Hinweis, dass `opencodeChat.password` im Klartext in der
  `settings.json` liegt – der Befehl „Server-Passwort setzen“
  (SecretStorage) ist vorzuziehen.

## [1.0.1] – 2026-11-30

### Hinzugefügt

- **Marktplatz-Icon:** `media/icon.png` (128×128) als Extension-Icon für
  den VS Code Marketplace (vorher nur SVG-Icons, die dort nicht gerendert
  werden).

### Behoben

- **Auswahl-Anhänge beim Senden:** Der Auswahl-Ausschnitt ging als
  `source: {start, end, text}` an den Server und wurde mit
  `InvalidRequestError „Expected Prompt.FileSource“` abgewiesen. Das
  korrekte Wire-Feld ist `mention` (Server 2.3.x, live verifiziert); die
  Historie-Anzeige liest `mention` (bzw. `source.uri` der Speicher-Form)
  und zeigt Auswahl-Ausschnitte dadurch korrekt als „selection“.
- **Neue Chat-Session ohne Modell und ohne Workspace:** Das SDK
  serialisiert einen leeren Body komplett leer, worauf der Server mit
  400 `InvalidRequestError „Expected object“` antwortete – das Anlegen
  einer neuen Session scheiterte. `createSession` nutzt jetzt einen
  direkten POST, der immer ein JSON-Objekt schickt (live verifiziert).

## [1.0.0] – 2026-11-30

### Geändert

- **Erstveröffentlichung im VS Code Marketplace** (`twos.vscode-opencode-chat`):
  Vollständige Chat-Extension für einen lokalen OpenCode-Server
  (v2-API) mit Streaming, Sitzungen, Kontext-Anhängen, Modellwahl,
  Kontext-Gauge, Permission-Freigaben und tabbiger Frage-Karte
  (Gesamtsumme aller Änderungen seit 0.1.0).

## [0.9.3] – 2026-11-27

### Geändert

- **Neue Frage-Karte (Tabs):** Jede Frage einer Server-Abfrage hat jetzt
  einen eigenen Tab (Label = Frage-Header). Beantwortet der Nutzer eine
  Frage, wechselt ihr Tab von der Nummer auf ein Häkchen und erhält eine
  grüne Tönung; zwischen den Tabs lässt sich per Klick oder Pfeiltasten
  umschalten (in RTL gespiegelt). Ein Fortschrittsbalken und eine
  „x von y beantwortet"-Zeile zeigen den Stand. Der Sende-Button bleibt
  gesperrt, bis alle Fragen beantwortet sind (Option oder eigene
  Antwort). Die Antwort-Optionen werden von Pillen zu Vollbreiten-Rows
  mit Radio-/Checkbox-Glyph und sichtbarer Beschreibung; bei nur einer
  Frage entfällt die Tab-Leiste.

## [0.9.2] – 2026-11-27

### Behoben

- **Position des Modus-Menues:** Das Permission-Modus-Menue oeffnete
  sich an der Endkante des Composers statt ueber der Modus-Pill
  (in LTR also weit rechts neben ihr). Die horizontale Position wird
  jetzt per JS direkt ueber die Pill gelegt (bündig an der
  Inline-Startkante, in RTL an der Endkante) und bleibt beim Ziehen
  der Sidebar (Resize) korrekt.

## [0.9.1] – 2026-11-27

### Geändert

- **Buttons im Composer getauscht:** Der Anhängen-Button (Paperclip)
  steht jetzt an erster Stelle in der Aktionszeile, der "/"-Button
  (Befehlsmenü) direkt dahinter – vorher umgekehrt.
- **Neues "/"-Icon:** Statt eines einzelnen Schrägstrichs zeigt das
  Icon jetzt eine Box (Eingabefeld) mit einem Schrägstrich darin.

## [0.9.0] – 2026-11-27

### Neu

- **Kontextanzeige im Composer:** Ein kleines Ring-Gauge in der
  Groesse der Composer-Icons in der Aktionszeile des Eingabefelds
  (neben der Modus-Auswahl) zeigt den belegten Kontext des gewählten
  Modells auf einen Blick. Die Farbe wechselt je nach Auslastung
  (grün bis 60 %, gelb bis 85 %, rot ab 85 %); bei Hover oder
  Tastatur-Focus öffnet sich ein wiederverwendbarer Tooltip, in dem
  jeder Wert eine eigene Zeile bekommt (belegt, gesamt, Auslastung,
  verbleibend) – zusammen mit dem Kompaktieren-Button. Das Popup
  richtet sich am Rand des Triggers aus, damit es nicht ausserhalb
  des Webview abschneidet. Das Popup öffnet mit kurzer Verzögerung
  (Hover-Intent), damit es nicht aufleuchtet, wenn der Zeiger nur
  über die Aktionszeile zieht; ein Klick auf den Ring hinterlässt
  keinen klebrigen Fokus mehr. Fehlt dem Modell-Katalog das
  Kontextfenster, bleibt der Ring leer und es wird nur die belegte
  Menge gezeigt.
- **Session kompaktieren:** Der Kompaktieren-Button
  (Zusammendrücken-Icon) erscheint nur im Kontext-Tooltip und fasst
  die Session serverseitig zusammen
  (`POST /api/session/{id}/compact`, leerer Body) und gibt so Kontext
  frei. Während einer laufenden Antwort ist der Button deaktiviert;
  die Extension lehnt es ebenfalls ab und meldet einen Fehler, wenn
  die Session beschäftigt ist. Der Server schreibt die Historie dabei
  asynchron um – die Extension lädt sie nach dem Aufruf nach, und das
  Server-Event `session.next.compaction.ended` triggert einen erneuten
  Reload, sodass Nachrichtenliste und Nutzungsanzeige die
  Zusammenfassung live anzeigen.
- **Session-Nutzung oben im Chat:** Über dem Nachrichtenbereich zeigt
  eine Zeile die Gesamtbilanz des aktuellen Chats: alle verbrauchten
  Tokens (Input + Output + Reasoning) und die Gesamtkosten in USD.
  Die Werte werden lokal aus den Nachrichten berechnet – es gibt
  dafür keinen separaten Server-Aufruf. Die Zeile hat unten etwas
  Abstand zum Chat, und bei Hover öffnet ein Tooltip die Details
  (Tokens, Kosten, Kontextauslastung).

### Behoben

- **Kompaktieren schlug mit „Expected Object“ fehl:** Der
  OpenCode-Server verlangt für `POST /api/session/{id}/compact` einen
  (leeren) JSON-Body `{}`. Das gepinnte SDK 1.19.6 sendet bei
  `compact` keinen Body, sodass der Server den Aufruf mit
  `InvalidRequestError "Expected object"` ablehnte. Die Extension
  sendet die Route jetzt per rohem `fetch` mit leerem Objekt –
  gleiches Muster wie der Prompt-POST.
- **Nutzungsanzeige war erst mit dem nächsten Prompt aktuell:** Das
  Webview übernahm den Nutzungsstatus nur aus dem vollständigen
  `chatState` – während und nach einer Antwort kamen jedoch nur die
  inkrementellen `messageUpdated`-Events (die Token-/Kosten-Buchung
  steckt am Schrittende darin), und die aktualisierten weder Ring
  noch Usage-Zeile. Das Webview berechnet den Status jetzt selbst aus
  den aktuellen Nachrichten – mit derselben Funktion wie die
  Extension (`src/usage.ts`) – und rendert Ring und Zeile neu, sobald
  sich Nachrichten (Schrittende-Buchung, Edit-Resend) oder das
  gewählte Modell (Kontextfenster) ändern.

## [0.8.1] – 2026-11-27

### Behoben

- **Plan-Modus wirkte nicht mehr, sobald man ihn wieder verließ:** Der
  Agent-Wechsel wurde zwar serverseitig ausgeführt, aber die Pill
  umschaltete erst mit dem Server-Echo
  (`session.next.agent.switched`) – das ist ein
  _message-scoped_-Event und kommt erst mit der nächsten
  Assistenten-Nachricht. Agent-Wechsel (Plan betreten/verlassen) sind
  jetzt **optimistisch**: Die UI wird sofort aktualisiert, bei einem
  Server-Fehler wird der Zustand zurückgerollt und der Fehler
  gemeldet.
- **Moduswahl im leeren Chat wurde still verworfen:** Ask/Auto/Bypass
  ohne aktive Session hatte keine Wirkung. Die Wahl gilt jetzt für die
  nächste Session dieses Chats und wird von der Pill angezeigt.

### Neu

- **Plan ist auch im leeren Chat wählbar:** Die Wahl wird gemerkt, und
  die nächste erstellte Session startet direkt auf dem Plan-Agenten
  (`session.create` mit `agent`). Ein Arbeitsmodus oder der Wechsel auf
  eine bestehende Session hebt die gemerkte Wahl auf.

## [0.8.0] – 2026-11-27

### Neu

- **„/“-Button im Composer:** Ein neuer Schrägstrich-Button öffnet das
  Befehlsmenü direkt – ohne tippen zu müssen; ein zweiter Klick schließt
  es wieder. Das Menü filtert den Feldinhalt als Präfix (oder listet bei
  leerem Feld/Kein-Treffer alle Befehle); das klassische `/`-Tippen
  funktioniert unverändert weiter.
- **Automatisch angehängte Datei-/Auswahl-Kontexte:** Die aktive Datei
  und die aktuelle Textauswahl des Editors erscheinen fortlaufend als
  Composer-Chips (mit Entprellung). Gesendet werden sie wie alle Chips
  erst mit der nächsten Nachricht – danach tauchen sie sofort wieder
  auf, weil die Erkennung weiterläuft. Da beides jetzt automatisch
  passiert, sind die bisherigen Buttons „aktive Datei anhängen“ und
  „Auswahl anhängen“ entfallen; beliebige Dateien werden über den
  Paperclip-Button aus dem System-Dialog angehängt.
- **× verwirft pro Session:** Ein angeklickter Chip bleibt für die
  Session entfernt (auch bei erneuter Erkennung derselben Datei/
  Auswahl); manuell angehängte Chips sind davon unberührt. Beim erneuten
  Anzeigen des Chat-View/Chat-Tabs werden die Verwerfungen zurückgesetzt
  und der Kontext wird neu angehängt (das Eingabefeld wird dabei
  gefokusst wie bisher).

## [0.7.0] – 2026-11-27

### Neu

- **Plan-Modus im Modus-Menü**: Die Composer-Pill bietet neben Ask/Auto/
  Bypass nun einen vierten Eintrag **Plan** (Listen-Icon statt Schloss).
  Plan ist kein Permission-Modus, sondern der read-only-`plan`-Agenten
  des OpenCode-Servers: Der Agent analysiert und plant, ändert aber
  nichts. Betreten/Verlassen läuft serverseitig über
  `session.switchAgent` – die Extension merkt sich den vorherigen Agenten
  pro Session und stellt ihn wieder her, sobald wieder ein Arbeitsmodus
  (Ask/Auto/Bypass) gewählt wird. Ohne gemerkten Agenten (z. B. Plan per
  TUI/CLI betreten) wird auf `build` zurückgesetzt. Der aktuelle Agent
  ist Server-Wahrheit: Der `agentSwitched`-Event aktualisiert die
  Session-Liste **und** schickt den gebundenen Webviews einen frischen
  chatState, damit die Pill sofort „Plan“ zeigt – auch bei Agenten-
  Wechseln aus TUI/CLI. Ohne aktive Session ist der Eintrag deaktiviert.

## [0.6.0] – 2026-11-27

### Neu

- **Permission-Modi statt Agenten-Menü**: Die Composer-Pill, die in
  0.5.0/0.5.1 den Agenten (= Modus) der Session wählte, wählt jetzt den
  **Permission-Verhaltensmodus** – pro Session, Extension-seitig. Die
  v2-API kennt keinen Permission-Mode-Endpunkt (verifiziert am
  Live-Server), deshalb bestimmt der Modus, wie die Extension auf
  einlaufende Permission-Requests reagiert:
  - **Ask** (Standard, bisheriges Verhalten): jede Anfrage erscheint als
    Karte mit „Einmal erlauben“/„Immer erlauben“/„Ablehnen“.
  - **Auto**: Dateiänderungen (Aktion `edit` – bündelt `write`/`patch` in
    v2) werden mit „einmal“ automatisch beantwortet; alles andere
    (Shell, Webfetch, …) fragt weiterhin.
  - **Bypass**: jede einlaufende Anfrage wird automatisch beantwortet.
    Automatisch freigegebene Requests erscheinen gedimmt mit Badge
    „auto-approved“ und ohne Aktionsknöpfe, bis sie aufgelöst sind. Schlägt
    die Auto-Freigabe fehl (z. B. der Request wurde woanders bereits
    beantwortet), wird die Karte wieder bedienbar. Konfigurierte
    `deny`-Regeln des Servers (opencode.json) greifen serverseitig weiter.
    Der Modus überlebt Webview-Neuladungen (liegt im chatState) und gilt
    nur, solange die Extension verbunden ist.

### Entfernt

- **Agenten-Menü (0.5.0)**: Das Agenten-Menü und die dazugehörige
  Protokollfläche (`selectAgent`, `agentChanged`, `chatState.agent(s)`)
  wurden entfernt und durch die Permission-Modi ersetzt; der
  Server-Event `agent.updated` wird nicht mehr verarbeitet. Die passive
  Server-Datenhaltung (z. B. `agent` im Session-Liste-Eintrag) bleibt.

## [0.5.1] – 2026-11-27

### Behoben

- **Agenten-Menü dauerhaft leer („Keine Agenten verfügbar“)**: Der
  Live-Server registriert die Agenten eines Workspace-Location _lazy_ –
  kurz nach dem Connect liefert `GET /api/agent` (auch mit Location)
  noch `data: []` (HTTP 200, also kein Fehler) und füllt sich erst
  Sekunden später. Die Extension hatte die Agenten-Liste nur einmal beim
  Connect geladen, und das vom Server genau zu diesem Zeitpunkt gesandte
  Änderungs-Event `agent.updated` wurde als unbekannter Event-Typ
  ignoriert. Jetzt lösen `agent.updated`, `model.updated` und
  `command.updated` einen entprellten Neulade-Durchlauf des jeweiligen
  Katalogs aus (Agenten, Modelle, Slash-Befehle). Zusätzlich landen
  Fehlschläge der Katalog-Abfragen nicht mehr still im Leeren, sondern
  im Diagnose-Kanal „OpenCode Chat“.

## [0.5.0] – 2026-11-27

### Neu

- **Agenten-Menü (= Modi), wie in Claude Code**: Neben der Modell-Pill in
  der Composer-Zeile zeigt eine neue Pill den aktuellen Agenten der
  Session (z. B. `build`, `plan` oder eigene Custom-Agenten). Ein Klick
  öffnet das Agenten-Menü mit allen wählbaren Agenten des Servers
  (`GET /api/agent`; Subagenten und versteckte Agenten bleiben
  ausgeblendet) inklusive Beschreibung. Die Auswahl erfolgt per Klick
  oder Tastatur (Pfeile/Enter/Escape). Der Wechsel gilt für die
  folgenden Turns dieser Session (`POST /api/session/{id}/agent`); die
  UI aktualisiert sich sofort und zusätzlich beim Server-Event
  `session.agent.switched` – Agenten-Wechsel über TUI oder CLI werden
  also live mitgespiegelt. In einem leeren Chat (noch keine Session)
  zeigt die Pill „Auto“, und das Menü lässt keine Wahl zu.

## [0.4.2] – 2026-11-27

### Behoben

- **Modell-Picker: Liste ließ sich bei Hover nicht scrollen**: Während
  die Maus über einem Menü-Eintrag schwebte, blockierte das
  Wheel-Scrollen – die Liste „hängte“ und sprang zurück. Ursache: Der
  Maus-Hover hat das gesamte Menü neu gerendert
  (`replaceChildren` + `scrollIntoView`); beim Scrollen unter dem
  stillstehenden Cursor feuerte jeder neue Eintrag unter der Maus
  wieder den Hover aus – ein Render-Loop, der jeden Scroll-Schub sofort
  wieder zunichte machte. Jetzt wechselt der Hover nur noch die
  Hervorhebungs-Klasse an den bestehenden Zeilen (kein Re-Render, kein
  `scrollIntoView` – die überflogene Zeile liegt ohnehin unter dem
  Cursor).

## [0.4.1] – 2026-11-27

### Behoben

- **Modell-Picker: Widersprüchliche Hervorhebung**: Im geöffneten
  Modell-Menü konnte die hervorgehobene Zeile von dem tatsächlich
  gewählten Modell (Häkchen) abweichen – der Maus-Hover und der
  Tastatur-Cursor hatten dieselbe Optik, und der Cursor folgte der
  Maus nicht. Jetzt:
  - Der Highlight-Cursor **folgt der Maus** (QuickPick-Verhalten);
    das Häkchen markiert weiterhin das gewählte Modell.
  - Die hervorgehobene Zeile wird beim Öffnen und beim Navigieren
    automatisch ins Sichtfeld geschoben.

## [0.4.0] – 2026-11-27

### Neu

- **Modell-Picker wie in Claude Code**: Die zwei nativen
  Auswahlfelder in der Composer-Zeile sind durch eine einzelne
  Modell-Pill ersetzt. Ein Klick öffnet ein schwebendes Menü über
  dem Composer:
  - **„Default (recommended)“**-Eintrag (setzt das Server-Standardmodell),
  - Modell-Liste mit **Beschreibungszweiteile** (Provider · Kontextgröße
    · Vision · Release-Jahr, direkt aus den Server-Metadaten) und
    **Häkchen** beim aktuell gewählten Modell,
  - **Denk-Stufen-Regler** mit Punkten (wie „Effort (Medium)“):
    Punkt 1 = Standard, danach je Punkt eine Variante des Modells
    (z. B. low/high).
  - Tastatur: Pfeiltasten wandern durch das Menü, Enter wählt,
    Escape schließt; Klick ins Menü hält den Fokus auf der Pill.
- **Protokoll**: `ModelChoice` trägt zusätzlich `context` (Kontextfenster
  in Tokens), `vision` (Bild-Eingaben) und `released` (Unix-ms) –
  defensivo validiert im `isModelChoice`-Decoder.

### Geändert

- `toModelChoices()` füllt die neuen Metadaten aus `ModelV2Info`
  (Kontext aus `limit.context`, Vision aus `capabilities.input`,
  Release aus `time.released`).
- Die Pill zeigt Modellname plus aktive Denk-Stufe
  (z. B. „Qwen3.8 27B · high“), ohne Auswahl „Auto“.

## [0.3.0] – 2026-11-27

### Neu

- **Sprache der Oberfläche folgt der VS-Code-Anzeigesprache**: Alle
  nutzer-sichtbaren Texte (Chat-Webview, Statusleiste,
  Benachrichtigungen, Befehlsnamen und Setting-Beschreibungen) werden
  jetzt in der Sprache der VS-Code-UI angezeigt. Bei der Basis-Sprache
  `de` (z. B. `de`, `de-CH`) ist das Deutsch, in allen anderen Fällen
  (Englisch, Persisch, …) Englisch als Default.
  - Gemeinsamer String-Katalog in `src/i18n.ts` (vscode-frei, wird vom
    Extension Host und vom Webview verwendet).
  - Befehlsnamen und Setting-Beschreibungen per nls-Dateien
    (`package.nls.json` als englischer Default +
    `package.nls.de.json`).
  - HTML-`lang`-Attribut des Webviews folgt dem Locale.
  - Neue Eintrags-/Update-Tests für `resolveLocale()`, `t()` und
    `intlTag()` (`test/unit/i18n.test.ts`).

### Geändert

- **Formatierungen folgen dem Locale**: Zeitstempel, relative Zeiten
  (Chat-Liste) und Zahlen formattiert das Webview jetzt mit dem
  Locale-Tag (Deutsch `de-DE`, Englisch `en-GB` mit 24-Stunden-Uhr).
- **Sprache und Textausrichtung sind unabhängig**: Die
  UI-Sprache beeinflusst die Laufrichtung nicht – RTL/LTR wird weiterhin
  ausschließlich über `opencodeChat.direction` gesteuert.

## [0.2.19] – 2026-11-26

### Neu

- **Einstellungen-Menü in der Kopfzeile**: Der frühere isolierte
  „Server neu starten“-Button ist jetzt ein Zahnrad-Button. Er öffnet
  eine Liste mit Server- und Verbindungsaktionen:
  - **„Lokalen Server neu starten“** (wie bisher: lädt neue
    opencode-Konfiguration, z. B. nach API-Key-Wechsel),
  - **„Neu verbinden“** (baut die Verbindung zum lokalen Server neu
    auf),
  - **„Server-Passwort ändern“** (öffnet den Passwort-Dialog).
    Das Menü schließt sich nach der Auswahl, per Klick außerhalb oder
    mit `Esc`.

### Geändert

- **Zahnrad am rechten Rand der Kopfzeile**: Der Button steht jetzt
  ganz rechts (in LTR wie in RTL); die übrigen Kopfzeilen-Buttons
  („+“, „Im Editor öffnen“) bleiben an ihrem Platz.

## [0.2.18] – 2026-11-26

### Behoben

- **Chat-Liste schließt sich nach der Auswahl**: Wurde ein Chat aus der
  Chat-Liste ausgewählt (oder per Tab-Button in einen Editor-Tab
  geöffnet), blieb die Liste offen – man musste das Listen-Icon erneut
  anklicken. Die Liste schließt sich jetzt automatisch.

## [0.2.17] – 2026-11-26

### Neu

- **Chat-Tabs im rechten Panel**: Mehrere Chats können jetzt parallel
  in der Auxiliary Bar geöffnet werden. Der **„+“**-Button im
  Panel-Kopf und **„OpenCode Chat: Neuer Chat“** (Strg+Alt+N) legen
  einen neuen, leeren Tab an (der Befehl öffnet bei Bedarf auch das
  Panel). Jeder Tab führt eine eigene Session; ein grüner Punkt zeigt
  an, wenn die Session arbeitet. Tabs lassen sich anklicken
  (umschalten) und mit „x“ schließen – beim Schließen des letzten Tabs
  entsteht ein neuer, leerer Tab. Ist die Session in einem anderen Tab
  bereits offen, wird dieser Tab stattdessen aktiviert.
- **Tab-Zustand überlebt das Fenster-Neuladen**: Die Tabs des rechten
  Panels inklusive aktivem Tab werden im Workspace-State gespeichert
  und beim Start wiederhergestellt.

### Geändert

- **Session-Löschung räumt die Tabs auf**: Wird eine Session
  serverseitig gelöscht, schließt sich der dafür aktive Tab; andere
  Tabs dieser Session werden zu leeren Tabs.
- **„+“ in Editor-Chat-Tabs bleibt unverändert**: In Editor-Tabs legt
  der +-Button weiterhin einen echten VS-Code-Editor-Tab an; die neue
  Tab-Leiste erscheint nur im rechten Panel.

## [0.2.16] – 2026-11-26

### Geändert

- **Chat-Icon wandert aus der Activity Bar in die
  Editor-Titelzeile**: Das Icon sitzt jetzt rechts der Tabs – wie bei
  Claude Code und Codex – und öffnet mit einem Klick den Chat im
  **rechten Panel** (Auxiliary Bar). Ist das Panel fokussiert, legt der
  Klick den Fokus in die aktive Editor-Gruppe zurück
  (Standard-Toggle-Verhalten von VS Code). Der Befehl **„OpenCode
  Chat: Chat öffnen“** (Strg+Alt+C) entspricht diesem Verhalten.
- **Chat-Ansicht an die Auxiliary Bar gebunden**: Die Ansicht
  `opencodeChat.chat` ist jetzt in einem `secondarySidebar`-Container;
  beim Anzeigen fokussiert die Extension das Eingabefeld. Die
  Chat-Tabs im Editor („Im Editor öffnen“, +-Button) und ihre
  Reload-Dauerhaftigkeit bleiben unverändert.

## [0.2.15] – 2026-11-26

### Geändert

- **„+“ (Neuer Chat) öffnet immer einen neuen Chat-Tab im Editor**:
  Jeder Klick legt einen eigenen, leeren Editor-Tab an (eindeutige
  Tab-URI pro Klick) und fokussiert dessen Eingabefeld – statt den
  Chat in der Sidebar zu leeren. Der Befehl **„OpenCode Chat: Neuer
  Chat“** (Strg+Alt+N) verhält sich entsprechend.
- **Activity-Bar-Icon öffnet jetzt einen Chat-Tab, ohne die Sidebar zu
  stören**: VS Code bindet Activity-Bar-Icons zwingend an einen
  View-Container, ein Klick zeigt daher technisch immer (kurz) die
  Ansicht in der Sidebar. Die Extension greift in den Sidebar-Zustand
  nicht ein – andere Blöcke (Explorer, Git, …) bleiben geöffnet – und
  öffnet zusätzlich die zuletzt aktive Session als Editor-Tab. Der
  Befehl **„OpenCode Chat: Chat öffnen“** (Strg+Alt+C) entspricht
  diesem Verhalten.

## [0.2.14] – 2026-11-25

### Neu

- **Chat-Tabs im Editor überleben jetzt einen Window-Reload**: Die
  Chat-Tabs sind keine WebviewPanels mehr, sondern Custom Editors
  (ViewType `opencodeChat.editor`), die zum Editor-Group-State von
  VS Code gehören. Nach einem Reload werden der Tab und seine
  gebundene Session wiederhergestellt – die Session steht als
  Pfad-Segment in der Tab-URI (`opencodechat:chat/<Session-ID>`), die
  Historie lädt die Extension mit der nächsten erfolgreichen
  Verbindung nach.

### Geändert

- **„Chat im Editor öffnen"** (Befehl) und **„Im Editor öffnen"**
  (Chat-Oberfläche) fokussieren jetzt den bereits offenen Tab derselben
  Session (gleiche Tab-URI), statt immer ein neues Panel anzulegen. Der
  Befehl öffnet damit den Chat der aktuell aktiven Session.

### Behoben

- **Chat-Tab blieb nach dem Reload leer**: Wenn die Verbindung vor
  dem Wiederherstellen des Tabs stand, wurde die Historie der
  gebundenen Session nicht nachgeladen (Race). Beim Registrieren des
  Tabs lädt die Controller die fehlende Historie jetzt nach.
- **Defekte Chat-Tabs aus den ersten Builds der Custom-Editor-Funktion**:
  In diesen Builds war der Editor noch nicht korrekt registriert,
  sodass „Chat im Editor öffnen" den Chat als Text-Editor öffnete, der
  die Ressource nicht auflösen kann und bei jedem Reload einen Fehler
  wirft. Solche Tabs werden jetzt automatisch repariert: Es wird der
  korrekte Chat-Tab mit derselben Session geöffnet und der defekte Tab
  geschlossen.

## [0.2.13] – 2026-11-25

### Behoben

- **Fragen-Karten erschienen auf OpenCode-Server 2.3.2 nicht
  (Session blieb stundenlang „arbeitet")**: Der Server sendet für
  question-Tool-Calls kein `question.asked`-Event mehr, sondern erstellt
  eine _Form_ (`form.created`-Event mit
  `metadata.kind: "question"`). Die Extension wandelt solche
  Frage-Forms jetzt in Fragen-Karten um und löst sie über
  `form.replied`/`form.cancelled` auf. Die Antwort geht als Feld-Map an
  `POST /api/session/{id}/form/{formID}/reply` (Einzelwahl: gewählter
  Wert oder eigener Text; Mehrfachwahl: Wert-Array).
- **Abruf ausstehender Fragen** (beim Session-Öffnen und im
  Stuck-Check): Server 2.3.2 listet offene Fragen unter
  `GET /api/session/{id}/form` – die alten Question-Endpoints antworten
  dort mit 404. Dieser Endpunkt wird jetzt primär benutzt; für ältere
  Server-Versionen greift der Legacy-Endpunkt
  `GET /api/session/{id}/question` als Fallback.
- **Webview antwortet mit dem Wire-Wert der Option** (Option-`value`,
  falls vorhanden, sonst Label), damit die Form-Antwort den Wert
  enthält, den der Server erwartet.

## [0.2.12] – 2026-11-25

### Behoben

- **Stundenlanges Hängen „arbeitet" ohne sichtbare Frage**: Der Server
  sendet `question.asked`-/`permission.asked`-Events nach einem
  (Neu-)Verbinden nicht erneut. Eine wartende Session blieb dadurch
  endlos „busy", ohne dass eine Karte erschien – auch beim Öffnen der
  Session wurden die ausstehenden Requests nicht vom Server nachgeladen.
  Beim Öffnen/Laden einer Session holt die Extension jetzt ausstehende
  Frage- und Permission-Requests per `GET /api/session/{id}/question`
  bzw. `/permission`; der Server-Zustand gewinnt, bei Abruf-Fehler
  bleiben die lokalen Karten erhalten.
- **Automatischer Stuck-Check**: Bleibt eine Session ohne Karten busy,
  fragt die Extension nach 15 Sekunden aktiv beim Server nach und
  wiederholt das, bis Karten erscheinen oder die Session idle ist.
  Damit stellt sie sich von verlorenen SSE-Events selbst wieder her.
- **Ungültige Frage-Events wurden still verworfen**: Ein
  `question.asked`-Event ohne gültige Fragen (leer oder ohne
  Header/Frage-Text) produzierte keine Karte und damit den unsichtbaren
  Hang. Jetzt erscheint eine beantwortbare Platzhalter-Frage (stets mit
  Freitext); Fragen ohne Optionen erlauben jetzt immer die
  Freitext-Antwort.

## [0.2.11] – 2026-11-25

### Hinzugefügt

- **`opencodeChat.password` als Einstellung**: Das Server-Passwort kann jetzt
  direkt in den Einstellungen gesetzt werden (typisiertes Passwort-Feld,
  Standard leer). Ein nicht-leerer Wert hat Vorrang vor dem im
  SecretStorage gespeicherten Passwort; leer = gespeichertes Passwort
  nutzen. Der Server-Neustart nach einem Passwortwechsel greift nun über
  beide Wege.
- Button **„Passwort setzen"** im Fehler-Banner („Falsches
  Server-Passwort") und im Kopfzeilen-Status: öffnet direkt das
  Passwort-Dialog der Extension, statt nur mit demselben Passwort erneut
  zu verbinden.

### Behoben

- **Kein Neustart nach Passwortwechsel**: Der automatische Server-Neustart
  wurde übersprungen, wenn das Passwort des laufenden Servers der
  Extension nicht bekannt war (z. B. weil das generierte Passwort aus der
  Server-Ausgabe nicht lesbar war) – danach half nur ein manueller
  Neustart. Der Vergleich funktioniert jetzt auch in diesem Fall.
- `parseGeneratedPassword` toleriert jetzt ANSI-Farbcodes in der
  Server-Zeile `server password <wert>`, damit das generierte Passwort
  zuverlässig übernommen wird.
- Der Befehl „Server-Passwort setzen" warnt jetzt (ohne ein Passwort zu
  zeigen), wenn die nicht-leere Einstellung `opencodeChat.password` das
  neu gespeicherte Secret überschattet.

## [0.2.10] – 2026-11-24

### Hinzugefügt

- **`OpenCode Chat: Lokalen Server neu starten`** – neuer Befehl und ein
  Button in der Chat-Kopfzeile (Refresh-Icon). Der Server wird beendet und
  sofort wieder gestartet, wodurch er die aktuelle
  `opencode.json`-Konfiguration neu einliest (z. B. nach einem
  API-Key-Wechsel). Ein von außerhalb gestarteter Server auf dem Port wird
  nicht angefasst.
- README: neue Fehlerbehebungseinträge für „API-Key geändert, Server nutzt
  noch den alten“ und Aktualisierung des `includeWorkspace`-Standards.

## [0.2.9] – 2026-11-24

### Behoben

- **Eingefügte Bilder erschienen nicht in der eigenen Nachricht**: Die
  laufende OpenCode-Server-Version speichert Inline-Dateien als
  `{data, mime}` (ohne `uri`), während das Live-Echo die Input-Form mit
  `uri` als data:-URL sendet. Beide Formen werden jetzt erkannt, und
  Bilder werden in der Nutzernachricht groß angezeigt (Klick öffnet die
  Vollbild-Ansicht) statt als winzige Datei-Chips.
- **Leeres Enter versendete dieselben Anhänge erneut**: Nach erfolgreichem
  Senden werden die Composer-Chips jetzt verbraucht (Extension und Webview
  leeren sie), statt in der Eingabe kleben zu bleiben.

### Geändert

- `opencodeChat.includeWorkspace` ist standardmäßig jetzt **deaktiviert**:
  Der Server läuft ohnehin im Workspace, der „Workspace folders“-
  Prämambel-Text war reines Rauschen in jedem Prompt. Über die
  Einstellung bleibt es ansteuerbar.

## [0.2.8] – 2026-11-18

### Behoben

- **Webview stürzte beim Start ab – das Chat-UI blieb ewig bei
  „Verbinde mit dem OpenCode-Server…“**: Die Webview-seitige
  VS-Code-API (`window.acquireVsCodeApi()`) bietet nur
  `postMessage`/`getState`/`setState`; eine Methode
  `onDidReceiveMessage` existiert dort **nicht** (sie gehört zur
  Extension-seitigen Webview-Klasse). Die App rief sie dennoch auf der
  Webview-Seite auf und stürzte bei jedem Start, bevor der
  Nachrichten-Listener installiert wurde – Nachrichten von der
  Extension (Status, Chat-Updates, Antworten) kamen als DOM-
  `message`-Events auf `window` an, wurden aber nie empfangen. Die
  Webview nutzt jetzt einen Adapter, der eingehende Nachrichten über
  `window.addEventListener("message", …)` empfängt. Dies war die
  Ursache, dass der Chat seit 0.1.0 unreaktiv wirkte, obwohl die
  Server-Verbindung dahinter bereits funktionierte (nachgewiesen über
  den Diagnose-Kanal aus 0.2.7).
- Die Webview-Fehlerbrücke meldete den „Uncaught“-Präfix bei
  Skriptfehlern doppelt.

### Neu

- **Webview-Smoke-Test (jsdom)**: führt den echten Webview-
  Einstiegspunkt gegen die ECHTE Form der VS-Code-API aus und
  belegt, dass die App startet, sich bereit meldet und
  Extension-Nachrichten verarbeitet – dieser Fehler kann sich so
  nicht mehr unbemerkt wieder einschleichen.

## [0.2.7] – 2026-11-18

### Neu

- **Diagnose-Kanal „OpenCode Chat“** (Ansicht „Ausgabe“): protokolliert
  jetzt jeden Statuswechsel (von/nach + Detail), jeden
  Verbindungsversuch (Ziel-URL, Timeout, Passwort-Vorhandensein), den
  Ping (Latenz bzw. Fehlercode, -meldung und Ursache), alle
  SSE-Stream-Zustandswechsel, unbekannte Server-Event-Typen (einmalig je
  Typ), den kompletten Senden-Ablauf (Session angelegt, Prompt gesendet,
  Fehler + Ursache) sowie unbeherrschte Webview-Fehler. Damit sind
  Verbindungsprobleme direkt aus den VS-Code-Logs nachvollziehbar.
- **Befehl „OpenCode Chat: Diagnose ausgeben“** (`Strg+Shift+P`):
  löst die Diagnose manuell aus – zeigt den Kanal, protokolliert
  Umgebung (Node-Version, Fetch-Patch des Extension Hosts) und Ziel,
  führt eine unabhängige HTTP-Selbstprobe mit Auth-Header durch
  (Status/Latenz/Fehler + Ursache), prüft die Session-Liste über das SDK
  und testet den Event-Strom auf das erste Event (5-s-Frist).
- **Selbstproben bei Aktivierung und bei „unreachable“**: Beim Start
  wird Node-Version, Extension-Version und ob VS Code `fetch`
  patcht (Proxy-Agent) protokolliert; 7 s nach Aktivierung und bei
  jedem Übergang in den Status „unreachable“ läuft zusätzlich die
  HTTP-Selbstprobe.
- **Ursachenketten in den Logs**: Transportfehler tragen ihren
  ursprünglichen Fehler jetzt als `cause` (statt der Klassifikation zu
  verlieren), und die Diagnose-Logs folgen der Kette bis zur tiefsten
  Ursache – z. B. `fetch failed` → `ECONNREFUSED 127.0.0.1:4096`.

### Behoben

- Server-Aufrufe (Ping, Session anlegen, Prompt …) werfen bei
  Transportfehlern keinen kahlen klassifizierten Fehler mehr ohne
  Kontext: Der Originalfehler (z. B. `ECONNREFUSED`, Proxy-Fehler) wird
  als `cause` mitgeführt und in den Diagnose-Logs ausgewiesen.

## [0.2.6] – 2026-11-18

### Behoben

- **Session-Liste reagierte nicht auf Anlegen/Löschen in Echtzeit**: Der
  Server (2.3.0) sendet `session.created` und `session.deleted` im neuen
  „durable“-Format (flache Felder ohne `info`-Wrapper, `deleted` sogar nur
  als `{sessionID}`) statt im Legacy-Format `{sessionID, info}`. Die
  Event-Mapping-Schicht erkannte beide Formate nicht und verwurf sie
  stillschweigend. Beide Formate werden jetzt gemappt, sodass die
  Session-Liste sofort auf neue und gelöschte Sessions reagiert.

## [0.2.5] – 2026-11-18

### Behoben

- **Verbindungsstatus blieb nach Auto-Start hängen**: Startete der
  Server langsamer als die einmaligen Reconnect-Versuche (+3 s/+9 s,
  z. B. bei ausgelastetem System nach einem Reload), blieb der Status
  dauerhaft „unreachable“. Während ein von der Extension gestarteter
  Server läuft, wird nun alle 5 s erneut verbunden, bis die Verbindung
  steht oder der Server stoppt.

## [0.2.4] – 2026-11-18

### Behoben

- **Gesendete Antworten und Streaming wurden nicht angezeigt**: opencode
  2.3.0 emittiert Server-Events, deren Namen im SDK-Typ `V2Event` (1.19.6)
  noch nicht existieren; alle Events liefen deshalb ins Leere. `toChatEvent`
  liest die Event-Daten jetzt defensiv und mappt die echten Event-Namen,
  wie sie der Server sendet (verifiziert per Live-Erfassung):
  `session.inbox.enqueued` (Echo der Nutzernachricht),
  `session.execution.started/succeeded/failed/interrupted` (Busy/Idle),
  `session.step.started/ended/failed`, `session.text.*` und
  `session.reasoning.*` (Parts sind jetzt per `ordinal` adressiert,
  z. B. `text-0`), `session.renamed`, `session.retry.scheduled`,
  `session.tool.*`, `session.shell.*` (verschachteltes `shell`-Objekt) und
  strukturierte Fehler `{type, message, retryAfterMs}` neben dem Legacy-
  Format `{name, data}`. Die alten `session.next.*`-Namen bleiben als
  Fallback erhalten.
- **Busy-Status blieb bei Fehlern hängen**: Terminalere Fehler
  (`session.step.failed`, `session.error`, Abbruch) setzen die Session
  jetzt auf idle, wenn der Server kein explizites Idle-Event liefert; ein
  nachfolgendes `retried`-Event stellt den Busy-Status wieder her.
- Tests: 348 (Event-Mapping-Tests auf die echten Wire-Formate umgestellt,
  inkl. Top-Level-`created`-Zeitstempel, `execution.*`-Busy/Idle,
  ordinalsprachlicher Part-Kennungen und Fehler-Finalisierung; der
  Mock-Server emittiert jetzt `session.inbox.enqueued` wie der echte Server).

## [0.2.3] – 2026-11-18

### Behoben

- **Gesendete Prompts wurden vom Server abgelehnt**
  („`Missing key at ["text"]`“): Das SDK 1.19.6 verschachtelt den
  PromptInput unter dem Body-Key `prompt`, der Server 2.3.0 erwartet den
  PromptInput aber flach als Body (`{ text, files }`). `sendPrompt()`
  sendet den Prompt deshalb jetzt per direktem POST im korrekten
  Wire-Format (inkl. Basic-Auth); Fehlerantworten (Named Errors) werden
  wie bisher klassifiziert.
- Tests: 335 (Prompt-Unit-Test auf den echten Wire-Vergleich umgestellt
  und um den 400-Fall „Missing key“ erweitert; der Mock-Server lehnt
  verschachtelte Prompt-Bodies jetzt wie der echte Server ab).

## [0.2.2] – 2026-11-18

### Hinzugefügt

- **Kein Passwort mehr von Hand nötig (lokale Nutzung)**: Startet die
  Extension den Server ohne gespeichertes Passwort, generiert
  `opencode serve` ein zufälliges Passwort und die Extension liest es aus
  der Server-Ausgabe (`server password …`), speichert es im SecretStorage
  und verbindet sich selbst. Auto-Start und „Lokalen Server starten“
  fragen deshalb nicht mehr nach einem Passwort.
- **Passwortwechsel startet den Server automatisch neu**: Weicht das mit
  „Server-Passwort setzen“ geänderte Passwort vom laufenden
  Erweiterungs-Server ab, wird dieser mit dem neuen Passwort neu gestartet
  (OpenCode lässt sich nicht zur Laufzeit umauthentifizieren; behebt
  401-Passwort-Mismatch).
- Verzögerte Reconnect-Versuche (nach 3 s und 6 s) nach jedem
  Server-Start, damit der Hochlauf zuverlässig abgefangen wird.

### Geändert

- Tests: 334 (3 neue Unit-Tests für den Passwort-Parser).

## [0.2.1] – 2026-11-18

### Behoben

- **Server-Start schlug fehl, wenn `opencode` nur über die interaktive
  Shell im PATH war** (z. B. `export PATH=…` in `.bashrc`): der
  Extension Host erbt den PATH des VS-Code-Server-Prozesses, nicht den
  der interaktiven Shell. Neu: Einstellung
  `opencodeChat.serverCommand` (Name oder absoluter Pfad) und eine
  konkrete Fehlermeldung mit Lösungshinweis bei
  „Befehl nicht gefunden“ (ENOENT).
- Start-Fehler (async `error`-Event des Prozesses) werden als eigener
  Start-Fehler gemeldet, nicht mehr als „Server wurde beendet“.

## [0.2.0] – 2026-11-18

### Hinzugefügt

- **Lokaler Server-Start aus der Extension**: Befehle „OpenCode Chat:
  Lokalen Server starten“ / „… stoppen“. Die Extension startet
  `opencode serve --port <Port> --hostname 127.0.0.1` als Kinderprozess
  (nur Loopback, nie ins Netz) und übergibt das im SecretStorage
  gespeicherte Passwort als `OPENCODE_SERVER_PASSWORD`.
- **Auto-Start**: Ist der Server (auf localhost) nicht erreichbar und
  `opencodeChat.autoStartServer` aktiv (Standard: an), startet die
  Extension ihn automatisch – maximal einmal pro Verbindungsepisode,
  nie nach manuellem Stopp. Nach manuellem Start ohne gespeichertes
  Passwort wird zwingend eins abgefragt (OpenCode verlangt immer Auth).
- Server-Ausgabe des gestarteten Prozesses im Ausgabe-Kanal
  „OpenCode Server“; Statusleiste kennzeichnet „Läuft als
  Erweiterungsprozess“. Beim Deactivate wird der gestartete Server
  beendet (SIGTERM, SIGKILL nach 3 s).
- Neue Einstellung `opencodeChat.autoStartServer` (Standard `true`).

### Geändert

- Tests: 330 (16 neue Unit-Tests für Prozess-Verwaltung und
  URL-Auswertung).

## [0.1.0] – 2026-11-17

### Hinzugefügt

- Erste Veröffentlichung.
- Chat-Webview (Sidebar + Editor-Tab) mit Markdown, Code-Highlighting,
  Copy/Insert/Open-Aktionen, Streaming mit Stop, Neugenerieren,
  Edit & Resend, Copy-Meldung, Leerzustand, Ladeskelett, Fehlerbanner
  mit Retry, Auto-Scroll-Pause mit „Zu neuesten“-Knopf.
- Sitzungen: anlegen, umschalten, suchen, umbenennen (lokaler
  Anzeigetitel), 1:1-Mapping auf OpenCode-Sitzungen; serverseitig
  gelöschte Sitzungen werden ausgeblendet.
- Kontext-Anhänge: aktive Datei, Auswahl, Dateipicker, `@`-Erwähnung,
  entfernbare Chips; optionaler Workspace-Kontext
  (`opencodeChat.includeWorkspace`).
- Modellwahl vom Server (`/api/model`), pro Workspace gemerkt,
  Fallback auf Server-Default.
- Permission-Karten (Einmalig/Immer/Ablehnen), Frage-Karten
  (einfach/mehrfach + Freitext), einklappbare Tool-Aktivität.
- Verbindung: Statusleiste, Health-Check-Ping, Reconnect-Befehl,
  SSE-Reconnect in zwei Stufen (SDK-intern mit `Last-Event-ID`,
  außen mit Backoff 3 s–30 s).
- Einstellungen `opencodeChat.*` (serverUrl, defaultModel,
  requestTimeout, includeWorkspace); Passwort nur im SecretStorage.
- Barrierefreiheit: ARIA, Tastatur, `prefers-reduced-motion`, RTL
  (fa/ar/he), themenkonforme Farben über VS-Code-CSS-Variablen.
- Tests: 314 (Unit + Integration gegen Mock-OpenCode-Server),
  ESLint + Prettier, striktes TypeScript.
