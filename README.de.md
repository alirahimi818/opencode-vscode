# OpenCode Agent Chat

Ein VS-Code-Chat für [OpenCode](https://opencode.ai): Streaming-Antworten,
Subagenten und Hintergrund-Arbeit, parallele Chats in eigenen Git-Worktrees,
MCP-Werkzeuge und Skills, jede Änderung als Diff – und Zurückspulen bei Bedarf.
Melde dich direkt im Chat bei jedem Anbieter an, den OpenCode unterstützt
(Claude, GPT, Gemini, lokale Modelle über Ollama oder LiteLLM, …). Richtet
OpenCode für dich ein – unter Windows, WSL, Linux und macOS.

Ein unabhängiges Projekt, nicht vom OpenCode-Team. Ich baue es, weil ich
OpenCode täglich nutze und dafür einen richtigen Chat in VS Code haben wollte.

> **English:** [README.md](README.md)

<img src="media/screenshots/chat.png" alt="Chat in der VS-Code-Seitenleiste" width="460">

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

### Ein Chat, der zeigt, was er tut

Streaming-Antworten mit Markdown und hervorgehobenem Code (kopieren, an der
Cursor-Position einfügen, als Datei öffnen). Jeder Werkzeugaufruf ist eine
Zeile zum Aufklappen – jede Änderung zeigt ihren eigenen farbigen Diff. Die
Aufgabenliste des Agenten erscheint als Checkliste, und die Zeile über dem
Eingabefeld zeigt, was noch läuft.

- **Aktive Datei und Auswahl** werden automatisch angehängt, weitere Dateien per
  Büroklammer. Ein Ring zeigt die Auslastung des Kontextfensters, mit
  **Session kompaktieren** per Klick.
- Jede Nachricht als Markdown oder reinen Text **kopieren**, eine Antwort **neu
  generieren**, deinen Prompt **bearbeiten und erneut senden** oder den Chat ab
  jeder Nachricht **abzweigen**, um eine andere Richtung auszuprobieren.
- Dein **Git-Branch** steht neben dem Kontext-Ring und folgt Branch-Wechseln
  live.

<img src="media/screenshots/tool-diff.png" alt="Diff einer Änderung direkt im Chat" width="460">

### Parallel arbeiten

- **Subagenten** bekommen Live-Karten mit ihrem echten Status – läuft, fertig,
  fehlgeschlagen oder gestoppt, auch nach einem Neuladen. Ihren Chat öffnen
  oder sie stoppen.
- **Hintergrund-Arbeit** – Subagenten (auch verschachtelt) und Shell-Jobs laufen
  nach der Hauptantwort weiter; die Liste zeigt sie mit Laufzeit, stoppt oder
  setzt sie fort, und ein langer Shell-Befehl lässt sich während der Ausführung
  **in den Hintergrund** schicken.
- **Git-Worktrees** – einen Chat in einer eigenen Kopie des Projekts starten –
  jeder Chat auf seinem eigenen Branch (neu mit dem Namen des Worktrees oder
  ein bestehender). Mehrere Agenten arbeiten gleichzeitig, ohne sich
  gegenseitig Dateien zu überschreiben; der Worktree-Chip öffnet den Ordner in
  einem neuen Fenster.
- **Geplante Prompts** – den Agenten später oder regelmäßig arbeiten lassen:
  einmal zu einem Zeitpunkt, alle N Minuten/Stunden/Tage oder per Cron
  (werktags um 9:00, …), im aktuellen Chat oder als Subagent; auch ein
  Shell-Befehl geht. Die Uhr im Kopf listet alle Zeitpläne des Projekts mit
  nächstem und letztem Lauf, Ergebnis und Ausgabe und pausiert, setzt fort
  oder löscht sie. **Planen…** im Senden-Menü plant den gerade getippten
  Text. **Jetzt ausführen** probiert einen aus, **Bearbeiten** ändert ihn, und
  nach einem Lauf gibt es eine Benachrichtigung (von ihm gesendete Nachrichten
  tragen ein „Geplant“-Abzeichen). Bitte den Agenten darum („werktags um 9 die Tests laufen lassen“), und
  er plant es selbst – der Chat zeigt eine Karte mit Wann und Was. (Nutzt die
  experimentellen Automations von OpenCode.)

| Subagenten                                                        | Hintergrund-Aufgaben                                      |
| ----------------------------------------------------------------- | --------------------------------------------------------- |
| ![Subagenten-Karten](media/screenshots/subagents.png)             | ![Hintergrund-Aufgaben](media/screenshots/background.png) |
| **Neuer Chat im Worktree**                                        | **Ein Chat in seinem Worktree**                           |
| ![Worktree-Chats](media/screenshots/sessions.png)                 | ![Worktree-Chip](media/screenshots/worktree.png)          |
| **Geplante Prompts**                                              | **Planen aus dem Senden-Menü**                            |
| ![Geplante Prompts](media/screenshots/schedules.png)              | ![Planungsformular](media/screenshots/schedule-form.png)  |
| **Der Agent plant selbst**                                        |                                                           |
| ![Agent plant einen Prompt](media/screenshots/schedule-agent.png) |                                                           |

### Steuern, während er arbeitet

Tippe, während der Agent beschäftigt ist: **Jetzt senden** steuert die laufende
Arbeit, **Einreihen** (`Alt+Enter`) wartet, bis sie fertig ist, **Stoppen und
senden** bricht vorher ab (Rechtsklick auf Senden). Eine Nachricht, die den
Agenten noch nicht erreicht hat, zeigt _In der Warteschlange_ – das × holt sie
zurück. Derselbe Button stoppt die Antwort, wenn das Eingabefeld leer ist.

<img src="media/screenshots/queue.png" alt="Eingereihte Nachricht und Sendeoptionen" width="460">

### Prüfen und rückgängig machen

- **Änderungen** – jede Datei, die der Chat geändert hat, mit +/−-Zählern; ein
  Klick öffnet den Diff-Editor von VS Code (vor diesem Chat ↔ jetzt).
- **Zurückspulen** – Dateien auf jede frühere Nachricht zurücksetzen und von
  dort weitermachen. Rückgängig machen oder bestätigen per Klick.
- **Berechtigungen** – _Fragen_ (Dateiänderungen und Shell-Befehle brauchen dein
  OK), _Auto_ (Dateiänderungen erlaubt) oder _Bypass_, als Regeln des
  OpenCode-Servers gesetzt, auch für Subagenten. Anfragen von
  Hintergrund-Agenten erscheinen im Haupt-Chat.

| Änderungen in diesem Chat                         | Zurückspulen                                       |
| ------------------------------------------------- | -------------------------------------------------- |
| ![Änderungs-Panel](media/screenshots/changes.png) | ![Zurückspul-Leiste](media/screenshots/rewind.png) |

### Nach deinem Geschmack

All das steckt im Einstellungsmenü (⚙) des Chats.

- **Skills** – jeder Skill, den OpenCode kennt (auch `~/.claude/skills`), steht
  im `/`-Menü. Fertige Skills per Klick installieren (Code-Review, Tests,
  Debugging, Commit-Nachrichten, PR-Beschreibungen, Refactoring, Sicherheits-
  und Barrierefreiheits-Review, Performance, Doku, …), eigene aus einer Vorlage
  anlegen oder vom Agenten schreiben lassen.
- **Agenten** – den Haupt-Agenten wechseln, Subagenten per `@` erwähnen, eigene
  Agenten anlegen oder fertige installieren (Reviewer, Sicherheits-Auditor und
  Architekt – alle nur lesend –, Test-Schreiber, Debugger, Refactorer,
  Doku-Schreiber).
- **MCP-Server** – empfohlene Server per Klick hinzufügen (Playwright, Chrome
  DevTools, Context7, DeepWiki, GitHub-Codesuche, Microsoft Learn, Sequential
  Thinking; mit Anmeldung: Sentry, Linear, Atlassian, Notion, Stripe, Vercel)
  oder jeden anderen. Live-Status sehen, verbinden, deaktivieren oder entfernen;
  Browser-Server laufen ohne Fenster, bis du auf **Browser anzeigen** klickst.
- **Chat-Regeln** – Anweisungen nur für einen Chat („erst einen fehlschlagenden
  Test schreiben“, „Migrationen nicht anfassen“), ohne `AGENTS.md` zu ändern.
  Der Agent befolgt sie ab seinem nächsten Schritt.

| Skills im `/`-Menü                                          | Empfohlene Skills                           |
| ----------------------------------------------------------- | ------------------------------------------- |
| ![Skills im Slash-Menü](media/screenshots/slash-skills.png) | ![Skills-Tab](media/screenshots/skills.png) |
| **Agenten**                                                 | **MCP-Server**                              |
| ![Agenten-Tab](media/screenshots/agents.png)                | ![MCP-Server](media/screenshots/mcp.png)    |
| **Chat-Regeln**                                             |                                             |
| ![Chat-Regeln](media/screenshots/rules.png)                 |                                             |

### Modelle, Anmeldung und Verbrauch

- **Anbieter** – direkt im Chat bei Modell-Anbietern anmelden: API-Schlüssel
  einfügen oder im Browser anmelden (Claude Pro/Max, ChatGPT Plus/Pro, …).
  Mehrere Schlüssel pro Anbieter (z. B. Arbeit und privat) behalten und mit
  **Verwenden** wechseln.
- **Statistik** – Chats, Prompts, Tokens, Kosten, Aktivität pro Tag,
  Zuverlässigkeit der Werkzeuge und Modelle über 7 Tage, 30 Tage oder gesamt.
  Mit einem OpenCode-Konto auch deine Plan-Limits und wann sie zurückgesetzt
  werden.
- **Gespeicherte Berechtigungen** – alles, was du in diesem Projekt mit _Immer_
  erlaubt hast; entfernst du eine Regel, fragt OpenCode wieder.
- Funktioniert mit jedem Modell, das OpenCode unterstützt – Claude, GPT, Gemini,
  Qwen, lokale Modelle über Ollama oder LiteLLM. Meldet der Server eine neuere
  OpenCode-Version, aktualisiert ein Klick sie.

| Anbieter                                                          | Statistik und Plan-Limits                 |
| ----------------------------------------------------------------- | ----------------------------------------- |
| ![Anbieter-Tab](media/screenshots/providers.png)                  | ![Statistik](media/screenshots/stats.png) |
| **Gespeicherte Berechtigungen**                                   |                                           |
| ![Gespeicherte Berechtigungen](media/screenshots/permissions.png) |                                           |

### Sessions und Komfort

- **Dieselben Sessions wie OpenCode selbst**: suchen, umbenennen, archivieren,
  exportieren (vollständiges JSON-Transkript oder Markdown), löschen; gefiltert
  auf dieses Projekt, alle Projekte oder das Archiv.
- Der Prompt, an dem gearbeitet wird, bleibt beim Scrollen oben **angeheftet**;
  **Suche im Chat** (`Ctrl+F`); nicht gesendete Entwürfe pro Chat; `↑`/`↓`
  Prompt-Verlauf; schnell auch bei sehr langen Chats.
- **Vorschlag für den nächsten Prompt** – nach der finalen Antwort erscheint
  ein Vorschlag als Platzhalter im Eingabefeld; **Tab** füllt ihn als Entwurf
  ein, **Esc** oder Tippen lehnt ihn ab (per `opencodeChat.followUpSuggestions`
  abschaltbar).
- Deutsche und englische Oberfläche, erstklassiges **Rechts-nach-links**-Layout
  (Persisch, Arabisch), dein VS-Code-Theme.
- **Ersteinrichtung** – OpenCode fehlt, ist zu alt oder hat kein Modell? Der Chat
  sagt es und behebt es per Klick.

| Suche im Chat (`Ctrl+F`)                    | Ersteinrichtung                                     |
| ------------------------------------------- | --------------------------------------------------- |
| ![Suchleiste](media/screenshots/search.png) | ![Einrichtungs-Banner](media/screenshots/setup.png) |

## Einstellungen

Die meisten brauchen keine davon.

| Einstellung                             | Standard          | Wirkung                                                                                                                                                                                                     |
| --------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `opencodeChat.serverUrl`                | _(nicht gesetzt)_ | Adresse des OpenCode-Servers. Nicht gesetzt = automatisch (OpenCode-Hintergrund-Dienst erkennen bzw. starten); ein explizit gesetzter Wert hat immer Vorrang                                                |
| `opencodeChat.autoStartServer`          | `true`            | OpenCode automatisch starten, wenn es nicht erreichbar ist (Hintergrund-Dienst bzw. lokaler Server bei expliziter localhost-Adresse)                                                                        |
| `opencodeChat.serverCommand`            | `opencode`        | OpenCode-Programm – wird automatisch gefunden; oder absoluter Pfad bzw. Befehlszeile wie `wsl.exe -e …`                                                                                                     |
| `opencodeChat.defaultModel`             | _(leer)_          | Standardmodell als `providerID/modelID`; leer = Server-Standard                                                                                                                                             |
| `opencodeChat.requestTimeout`           | `30000`           | Timeout (ms) für Anfragen ohne Streaming                                                                                                                                                                    |
| `opencodeChat.includeWorkspace`         | `false`           | Zusätzlich Name und Pfad des Workspace-Ordners mitsenden                                                                                                                                                    |
| `opencodeChat.direction`                | `auto`            | Textrichtung: `auto`, `ltr` oder `rtl`                                                                                                                                                                      |
| `opencodeChat.password`                 | _(leer)_          | Festes Server-Passwort für einen eigenen Server (schlägt das gespeicherte; ein erkannter Dienst nutzt immer sein eigenes) – besser den Befehl **Server-Passwort setzen** nutzen (verschlüsselt gespeichert) |
| `opencodeChat.followUpSuggestions`      | `true`            | Nach der finalen Antwort einen nächsten Prompt vorschlagen (Platzhalter im Eingabefeld, **Tab** füllt ihn als Entwurf ein)                                                                                  |
| `opencodeChat.followUpSuggestionsModel` | _(leer)_          | Modell für den Vorschlag als `providerID/modelID`; leer = das Modell der Session                                                                                                                            |
| `opencodeChat.scheduleNotifications`    | `true`            | Benachrichtigen, wenn ein geplanter Prompt oder Befehl gelaufen ist (Fehler immer; still bei einem Prompt, dessen Chat offen ist)                                                                           |

**Eigener Server?** Selbst starten mit `OPENCODE_SERVER_PASSWORD=… opencode serve --port 4096`
und dasselbe Passwort über **OpenCode Chat: Server-Passwort setzen** eintragen.

## Befehle

`Strg+Alt+C` Chat öffnen · `Strg+Alt+N` neuer Chat · `Strg+F` im Chat
suchen · `↑`/`↓` (Cursor am Anfang/Ende der Eingabe) frühere Prompts · `Alt+Enter`
Nachricht einreihen, während der Agent arbeitet (Rechtsklick auf Senden für
alle Optionen) · `Esc` Antwort stoppen. Nicht gesendeter Text bleibt pro Chat erhalten, auch über
Reloads hinweg.
Alles Weitere steht in der Befehlspalette unter **OpenCode Chat:** – im Editor
öffnen, im Chat suchen, Hintergrund-Aufgaben, geplante Prompts, Einrichtung prüfen, Server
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
