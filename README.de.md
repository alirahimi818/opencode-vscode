# OpenCode Agent Chat

Ein VS-Code-Chat für [OpenCode](https://opencode.ai): Chat mit
Streaming-Antworten, Subagenten, die im Hintergrund arbeiten, MCP-Werkzeuge und
Skills, jede Änderung als Diff und Zurückspulen bei Bedarf. Funktioniert mit
jedem Modell, das OpenCode unterstützt (Claude, GPT, lokale LLMs über Ollama
oder LiteLLM, …) – unter Windows, WSL, Linux und macOS.

Ein unabhängiges Projekt, nicht vom OpenCode-Team. Ich baue es, weil ich
OpenCode täglich nutze und dafür einen richtigen Chat in VS Code haben wollte.

> **English:** [README.md](README.md)

![Chat in der VS-Code-Seitenleiste](media/screenshots/chat.png)

## Installation

1. **Erweiterung installieren:** in der Erweiterungsansicht nach
   **OpenCode Agent Chat** suchen oder `ext install twos.vscode-opencode-chat`
   ausführen.
2. **Chat öffnen** über das Symbol in der Titelleiste des Editors oder mit
   `Strg+Alt+C` (`Cmd+Alt+C`).

Fertig – die Erweiterung richtet sich in der Umgebung ein, in der sie läuft
(Windows, Linux, macOS oder WSL):

- **OpenCode gefunden** (auch außerhalb des PATH, z. B. `~/.opencode/bin` oder
  die Desktop-App): Die Erweiterung startet den offiziellen
  OpenCode-Hintergrund-Dienst (`opencode service start`) und verbindet sich.
  Ein bereits laufender Dienst (z. B. der Desktop-App) wird direkt genutzt.
  Der Dienst wird von allen VS-Code-Fenstern geteilt und übersteht
  Fenster-Reloads – keine verwaisten Server-Prozesse, kein Passwort-Abgleich.
- **OpenCode fehlt:** Der Chat bietet **OpenCode installieren** (offizieller
  Installer im Terminal, danach verbindet er sich von selbst), **Programm
  wählen…** und die Download-Seite an.
- **OpenCode 1.x:** **OpenCode aktualisieren**. **Kein KI-Modell verfügbar:**
  **Provider verbinden** (`opencode auth login` im Terminal).

OpenCode lieber selbst installieren? Linux, macOS, WSL:
`curl -fsSL https://opencode.ai/v2/install | bash` · Windows:
`npm install -g @opencode/cli` oder die [Desktop-App](https://opencode.ai/download)
(der Button **OpenCode installieren** braucht unter Windows weder npm noch
Node – er lädt `opencode.exe` nach `%USERPROFILE%\.opencode\bin`).
`opencode --version` muss **2.x** zeigen – `opencode.ai/install` und das
npm-Paket `opencode-ai` installieren noch 1.x.

> Läuft unter **Windows, Linux und WSL**. Unter WSL den Ordner über die
> WSL-Erweiterung öffnen – der Chat läuft dann dort, wo OpenCode installiert
> ist. Windows-Ordner, aber OpenCode nur in WSL? `opencodeChat.serverCommand`
> auf `wsl.exe -e ~/.opencode/bin/opencode` setzen (absoluter Pfad in WSL).

## Was du bekommst

- **Chat** in der Seitenleiste oder als Editor-Tab – Markdown, hervorgehobener
  Code mit Kopieren / Einfügen / Öffnen, jede Nachricht als Markdown oder
  reiner Text kopieren, Stoppen, Neu generieren,
  Bearbeiten und erneut senden.
- **Kontext** – aktive Datei und Auswahl werden automatisch angehängt,
  weitere Dateien per Büroklammer. Ein Ring zeigt die Auslastung des
  Kontextfensters, mit **Sitzung kompaktieren** per Klick.
- **Sitzungen** – dieselben Sitzungen wie in OpenCode selbst: suchen,
  umbenennen, archivieren, exportieren (vollständiges JSON-Protokoll
  oder Markdown), löschen; gefiltert auf das aktuelle Projekt, alle
  oder das Archiv. Einen Chat ab jeder Nachricht **abzweigen**, um eine andere
  Richtung auszuprobieren.
- **Worktrees** – einen Chat in einem eigenen Git-Worktree des Projekts
  starten (optional auf einem bestehenden Branch), damit parallele Agenten
  sich nicht gegenseitig Dateien überschreiben; den Worktree-Ordner aus der
  Chat-Liste öffnen oder entfernen. Der aktuelle Git-Branch steht neben dem
  Eingabefeld.
- **Chat-Regeln** – Anweisungen nur für einen Chat („nur Tests schreiben“,
  „Migrationen nicht anfassen“), im Einstellungsmenü gesetzt, ohne
  `AGENTS.md` zu ändern.
- **Berechtigungen & Fragen** – _Fragen_ (Dateiänderungen und
  Shell-Befehle brauchen dein OK), _Auto_ (Dateiänderungen erlaubt) oder
  _Bypass_ – als Regeln des OpenCode-Servers gesetzt, auch für Subagenten.
  Anfragen von Hintergrund-Agenten erscheinen im Haupt-Chat.
  **Berechtigungen** im Einstellungsmenü zeigt alles, was du in diesem Projekt
  mit _Immer_ erlaubt hast – entfernst du eine Regel, fragt OpenCode wieder.
- **Statistik** – Chats, Prompts, Tokens, Kosten, Aktivität pro Tag,
  Zuverlässigkeit der Werkzeuge und Modelle über 7 Tage, 30 Tage oder gesamt.
- **Anbieter** – im Einstellungsmenü bei Modell-Anbietern anmelden:
  API-Schlüssel einfügen oder im Browser anmelden; zwischen mehreren
  Schlüsseln wechseln oder sie entfernen. Mit einem OpenCode-Konto zeigt die
  **Statistik** auch die Plan-Limits. Meldet der Server eine neuere OpenCode-Version, aktualisiert ein
  Klick sie.
- **Senden, während er arbeitet** – tippe, während der Agent beschäftigt ist:
  _Jetzt senden_ steuert die laufende Arbeit, _Einreihen_ (`Alt+Enter`)
  wartet, bis sie fertig ist, _Stoppen und senden_ bricht vorher ab
  (Rechtsklick auf Senden). Derselbe Button stoppt die Antwort, wenn das
  Eingabefeld leer ist. Eine Nachricht, die noch nicht beim Agenten ist,
  zeigt _Wartet_ / _In der Warteschlange_ – das × nimmt sie zurück.
- **Zurückspulen** – Dateien auf den Stand einer früheren Nachricht
  zurücksetzen und von dort weitermachen; mit einem Klick rückgängig oder
  bestätigt.
- **Änderungen** – alle Dateien, die ein Chat geändert hat, mit +/−; ein
  Klick öffnet den Diff-Editor von VS Code (vor diesem Chat ↔ jetzt). Jede
  Änderung im Chat zeigt zusätzlich ihren eigenen farbigen Diff.
- **Hintergrund** – die Zeile über der Eingabe zeigt, was noch im Hintergrund
  läuft (Subagenten, auch verschachtelt, und Shell-Jobs – auch nach dem Ende
  der Hauptantwort), unterbrochene Agenten, Anfragen, die auf deine Freigabe
  warten, und den Fortschritt der Aufgabenliste. Klick öffnet die Liste; dort
  stoppen oder fortsetzen (auch per **OpenCode Chat: Hintergrund-Aufgaben**).
  Ein langer Shell-Befehl lässt sich während er läuft **in den Hintergrund**
  schicken – der Agent macht sofort weiter.
- **Subagenten & Aufgaben** – Live-Karten für Subagenten mit echtem Status
  (läuft, fertig, fehlgeschlagen, abgebrochen – auch nach einem Reload);
  öffnen oder stoppen. Die Aufgabenliste des Agenten erscheint als
  Checkliste; im Einstellungen-Menü (⚙ → _Aufgabenliste des Agenten_) ein-
  und ausschaltbar.
- **Skills** – alle Skills, die OpenCode kennt (auch `~/.claude/skills`),
  im `/`-Menü. Fertige Skills mit einem Klick installieren (Code-Review,
  Tests, Debugging, Kommentar-Disziplin, Commit-Messages, PR-Beschreibungen,
  Refactoring, Codebase-Tour, Security- und Barrierefreiheits-Review,
  Performance, Doku, Dependency-Updates), eigene aus einer Vorlage anlegen oder vom
  Agenten schreiben lassen.
- **Agenten** – primären Agenten wechseln, Subagenten per `@` ansprechen,
  eigene Agenten anlegen oder fertige installieren (Reviewer, Security-Auditor
  und Architekt – alle nur lesend –, Test-Writer, Debugger, Refactorer,
  Doku-Writer).
- **MCP-Server** – empfohlene Server mit einem Klick hinzufügen (Playwright,
  Chrome DevTools, Context7, DeepWiki, GitHub-Code-Suche, Microsoft Learn,
  Sequential Thinking; mit Anmeldung: Sentry, Linear, Atlassian, Notion,
  Stripe, Vercel) oder beliebige andere, Live-Status sehen,
  verbinden, deaktivieren oder entfernen. Browser-Server laufen ohne Fenster;
  **Browser anzeigen** schaltet um. Gespeichert in `opencode.json`.
- **Komfort** – der Prompt, an dem gerade gearbeitet wird, bleibt beim Scrollen
  oben angeheftet (Klick springt zurück), im Chat suchen (`Strg+F`), nicht gesendete Entwürfe pro Chat,
  `↑`/`↓`-Prompt-Verlauf, schnell auch bei sehr langen Chats, Oberfläche auf
  Deutsch und Englisch, vollwertiges Rechts-nach-links-Layout, dein
  VS-Code-Theme.

| Subagenten                                                  | Zurückspulen                                              |
| ----------------------------------------------------------- | --------------------------------------------------------- |
| ![Subagenten-Karten](media/screenshots/subagents.png)       | ![Leiste beim Zurückspulen](media/screenshots/rewind.png) |
| **Skills im `/`-Menü**                                      | **Empfohlene Skills** (Einstellungen ⚙)                   |
| ![Skills im Slash-Menü](media/screenshots/slash-skills.png) | ![Skills-Tab](media/screenshots/skills.png)               |
| **Empfohlene MCP-Server**                                   | **Agenten**                                               |
| ![MCP-Server](media/screenshots/mcp.png)                    | ![Agenten-Tab](media/screenshots/agents.png)              |
| **Änderungen in diesem Chat**                               | **Diff jeder Änderung**                                   |
| ![Änderungs-Panel](media/screenshots/changes.png)           | ![Diff einer Änderung](media/screenshots/tool-diff.png)   |
| **Im Chat suchen** (`Strg+F`)                               | **Ersteinrichtung**                                       |
| ![Suchleiste](media/screenshots/search.png)                 | ![Einrichtungs-Banner](media/screenshots/setup.png)       |
| **Hintergrund-Aufgaben**                                    |                                                           |
| ![Hintergrund-Aufgaben](media/screenshots/background.png)   |                                                           |

## Einstellungen

Die meisten brauchen keine davon.

| Einstellung                     | Standard          | Wirkung                                                                                                                                                                                                     |
| ------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `opencodeChat.serverUrl`        | _(nicht gesetzt)_ | Adresse des OpenCode-Servers. Nicht gesetzt = automatisch (OpenCode-Hintergrund-Dienst erkennen bzw. starten); ein explizit gesetzter Wert hat immer Vorrang                                                |
| `opencodeChat.autoStartServer`  | `true`            | OpenCode automatisch starten, wenn es nicht erreichbar ist (Hintergrund-Dienst bzw. lokaler Server bei expliziter localhost-Adresse)                                                                        |
| `opencodeChat.serverCommand`    | `opencode`        | OpenCode-Programm – wird automatisch gefunden; oder absoluter Pfad bzw. Befehlszeile wie `wsl.exe -e …`                                                                                                     |
| `opencodeChat.defaultModel`     | _(leer)_          | Standardmodell als `providerID/modelID`; leer = Server-Standard                                                                                                                                             |
| `opencodeChat.requestTimeout`   | `30000`           | Timeout (ms) für Anfragen ohne Streaming                                                                                                                                                                    |
| `opencodeChat.includeWorkspace` | `false`           | Zusätzlich Name und Pfad des Workspace-Ordners mitsenden                                                                                                                                                    |
| `opencodeChat.direction`        | `auto`            | Textrichtung: `auto`, `ltr` oder `rtl`                                                                                                                                                                      |
| `opencodeChat.password`         | _(leer)_          | Festes Server-Passwort für einen eigenen Server (schlägt das gespeicherte; ein erkannter Dienst nutzt immer sein eigenes) – besser den Befehl **Server-Passwort setzen** nutzen (verschlüsselt gespeichert) |

**Eigener Server?** Selbst starten mit `OPENCODE_SERVER_PASSWORD=… opencode serve --port 4096`
und dasselbe Passwort über **OpenCode Chat: Server-Passwort setzen** eintragen.

## Befehle

`Strg+Alt+C` Chat öffnen · `Strg+Alt+N` neuer Chat · `Strg+F` im Chat
suchen · `↑`/`↓` (Cursor am Anfang/Ende der Eingabe) frühere Prompts · `Alt+Enter`
Nachricht einreihen, während der Agent arbeitet (Rechtsklick auf Senden für
alle Optionen) · `Esc` Antwort stoppen. Nicht gesendeter Text bleibt pro Chat erhalten, auch über
Reloads hinweg.
Alles Weitere steht in der Befehlspalette unter **OpenCode Chat:** – im Editor
öffnen, im Chat suchen, Hintergrund-Aufgaben, Einrichtung prüfen, Server
starten / neu starten / stoppen, Passwort setzen,
Server-Adresse setzen, Verbindung neu aufbauen, Diagnose ausgeben, Skills
verwalten, MCP-Server verwalten.

## Fehlerbehebung

| Problem                                   | Lösung                                                                                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| „Server nicht erreichbar"                 | **Einrichtung prüfen** – findet OpenCode, startet den Hintergrund-Dienst oder sagt, was fehlt (mit Button zum Beheben). Entfernter Server? **Server-Adresse setzen** (auch im Offline-Banner). |
| „OpenCode ist nicht installiert"          | **OpenCode installieren** im Banner, oder **Programm wählen…**, wenn es an einem ungewöhnlichen Ort liegt.                                                                                     |
| „OpenCode ist zu alt" nach dem Upgrade    | Seit 1.2.1 behoben: OpenCode 2 in `~/.opencode/bin` wird genutzt, auch wenn eine alte 1.x-Datei im PATH davor steht. Nach dem Upgrade das Fenster neu laden.                                   |
| „Port … wird bereits verwendet"           | Im Banner **Anderen Port verwenden** klicken – wählt einen freien Port (`opencode service set port`) und startet den Dienst neu.                                                               |
| „Falsches Server-Passwort"                | **Server-Passwort setzen** nutzen (der lokale Server startet von selbst neu).                                                                                                                  |
| `opencode.json` geändert, nichts passiert | **Lokalen Server neu starten** (Zahnrad-Menü im Chat).                                                                                                                                         |
| Alles andere                              | **Diagnose ausgeben** und den Ausgabekanal _OpenCode Chat_ prüfen.                                                                                                                             |

Löschen und Umbenennen von Sitzungen brauchen OpenCode-Server 2.3.2 oder neuer.

## Entwicklung

```bash
npm install
npm run build      # dist/extension.js + dist/webview.js
npm test           # Unit- und Integrationstests (Mock-Server, keine Anbieter-Aufrufe)
npm run lint && npm run typecheck
npm run package    # .vsix bauen und lokal installieren
```

Die Screenshots im README entstehen in `scripts/screenshots/`: das echte
Webview-Bundle mit Beispieldaten, gerendert mit Playwright (siehe Kommentare
in `scenes.js` und `capture.js`).

## Lizenz

MIT · Kein offizielles Projekt von OpenCode. Das OpenCode-Logo im Icon gehört
seinen Inhabern.
