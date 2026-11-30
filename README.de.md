# OpenCode Local Chat

Chatte mit deinem lokalen [OpenCode](https://opencode.ai)-Agenten direkt in
VS Code – Streaming-Antworten, Sitzungen, Skills, MCP-Werkzeuge, Subagenten
und Zurückspulen.

> **English:** [README.md](README.md)

![Chat in der VS-Code-Seitenleiste](media/screenshots/chat.png)

## Installation

1. **OpenCode installieren** (einmalig) und bei einem Anbieter anmelden.
   Unter Linux, macOS und WSL:
   ```bash
   curl -fsSL https://opencode.ai/install | bash
   opencode auth login
   ```
   Unter Windows der [Installationsanleitung von OpenCode](https://opencode.ai/docs)
   folgen. `opencode --version` muss **2.x** zeigen (das npm-Paket
   `opencode-ai` ist noch 1.x).
2. **Erweiterung installieren:** in der Erweiterungsansicht nach
   **OpenCode Local Chat** suchen oder `ext install twos.vscode-opencode-chat`
   ausführen.

Fertig. Den Chat öffnest du über das Symbol in der Titelleiste des Editors
oder mit `Strg+Alt+C` (`Cmd+Alt+C`). Die Erweiterung startet `opencode serve`
selbst (nur auf `127.0.0.1`) und kümmert sich automatisch um das
Server-Passwort.

> Läuft unter **Windows, Linux und WSL**. Unter WSL den Ordner über die
> WSL-Erweiterung öffnen – der Chat läuft dann dort, wo OpenCode installiert
> ist. Windows-Ordner, aber OpenCode nur in WSL? `opencodeChat.serverCommand`
> auf `wsl.exe -e ~/.opencode/bin/opencode` setzen (absoluter Pfad in WSL).

## Was du bekommst

- **Chat** in der Seitenleiste oder als Editor-Tab – Markdown, hervorgehobener
  Code mit Kopieren / Einfügen / Öffnen, Stoppen, Neu generieren,
  Bearbeiten und erneut senden.
- **Kontext** – aktive Datei und Auswahl werden automatisch angehängt,
  weitere Dateien per Büroklammer. Ein Ring zeigt die Auslastung des
  Kontextfensters, mit **Sitzung kompaktieren** per Klick.
- **Sitzungen** – dieselben Sitzungen wie in OpenCode selbst: suchen,
  umbenennen, löschen; gefiltert auf das aktuelle Projekt oder alle.
- **Berechtigungen & Fragen** – Werkzeugnutzung einmal / immer / nie
  erlauben oder Dateiänderungen per _Auto_ freigeben.
- **Zurückspulen** – Dateien auf den Stand einer früheren Nachricht
  zurücksetzen und von dort weitermachen; mit einem Klick rückgängig oder
  bestätigt.
- **Subagenten & Aufgaben** – Live-Karten für Subagenten (öffnen oder
  stoppen) und die Aufgabenliste des Agenten als Checkliste.
- **Skills** – alle Skills, die OpenCode kennt (auch `~/.claude/skills`),
  im `/`-Menü; eigene aus einer Vorlage anlegen oder vom Agenten schreiben
  lassen.
- **Agenten** – primären Agenten wechseln, Subagenten per `@` ansprechen,
  eigene Agenten anlegen.
- **MCP-Server** – Playwright, Context7 oder beliebige Server hinzufügen,
  Live-Status sehen, verbinden, deaktivieren oder entfernen. Gespeichert in
  `opencode.json`.
- **Komfort** – Oberfläche auf Deutsch und Englisch, vollwertiges
  Rechts-nach-links-Layout, komplette Tastaturbedienung, dein VS-Code-Theme.

| Subagenten                                                  | Zurückspulen                                              |
| ----------------------------------------------------------- | --------------------------------------------------------- |
| ![Subagenten-Karten](media/screenshots/subagents.png)       | ![Leiste beim Zurückspulen](media/screenshots/rewind.png) |
| **Skills im `/`-Menü**                                      | **Agenten & MCP** (Einstellungen ⚙)                       |
| ![Skills im Slash-Menü](media/screenshots/slash-skills.png) | ![Agenten-Tab](media/screenshots/agents.png)              |

## Einstellungen

Die meisten brauchen keine davon.

| Einstellung                     | Standard                | Wirkung                                                                                                  |
| ------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------- |
| `opencodeChat.serverUrl`        | `http://127.0.0.1:4096` | Adresse des OpenCode-Servers                                                                             |
| `opencodeChat.autoStartServer`  | `true`                  | Lokalen Server automatisch starten, wenn keiner läuft                                                    |
| `opencodeChat.serverCommand`    | `opencode`              | Befehl zum Starten – Name, absoluter Pfad oder eine Befehlszeile wie `wsl.exe -e …`                      |
| `opencodeChat.defaultModel`     | _(leer)_                | Standardmodell als `providerID/modelID`; leer = Server-Standard                                          |
| `opencodeChat.requestTimeout`   | `30000`                 | Timeout (ms) für Anfragen ohne Streaming                                                                 |
| `opencodeChat.includeWorkspace` | `false`                 | Zusätzlich Name und Pfad des Workspace-Ordners mitsenden                                                 |
| `opencodeChat.direction`        | `auto`                  | Textrichtung: `auto`, `ltr` oder `rtl`                                                                   |
| `opencodeChat.password`         | _(leer)_                | Festes Server-Passwort – besser den Befehl **Server-Passwort setzen** nutzen (verschlüsselt gespeichert) |

**Eigener Server?** Selbst starten mit `OPENCODE_SERVER_PASSWORD=… opencode serve --port 4096`
und dasselbe Passwort über **OpenCode Chat: Server-Passwort setzen** eintragen.

## Befehle

`Strg+Alt+C` Chat öffnen · `Strg+Alt+N` neuer Chat · `Esc` Antwort stoppen.
Alles Weitere steht in der Befehlspalette unter **OpenCode Chat:** – im Editor
öffnen, Server starten / neu starten / stoppen, Passwort setzen, Verbindung neu
aufbauen, Diagnose ausgeben, Skills verwalten, MCP-Server verwalten.

## Fehlerbehebung

| Problem                                         | Lösung                                                                                                                 |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| „Server nicht erreichbar"                       | **Lokalen Server starten** ausführen; `opencodeChat.serverUrl` prüfen.                                                 |
| „OpenCode-Server konnte nicht gestartet werden" | `opencode` liegt nicht im PATH von VS Code – `opencodeChat.serverCommand` z. B. auf `~/.opencode/bin/opencode` setzen. |
| „Falsches Server-Passwort"                      | **Server-Passwort setzen** nutzen (der lokale Server startet von selbst neu).                                          |
| `opencode.json` geändert, nichts passiert       | **Lokalen Server neu starten** (Zahnrad-Menü im Chat).                                                                 |
| Alles andere                                    | **Diagnose ausgeben** und den Ausgabekanal _OpenCode Chat_ prüfen.                                                     |

Löschen und Umbenennen von Sitzungen brauchen OpenCode-Server 2.3.2 oder neuer.

## Entwicklung

```bash
npm install
npm run build      # dist/extension.js + dist/webview.js
npm test           # Unit- und Integrationstests (Mock-Server, keine Anbieter-Aufrufe)
npm run lint && npm run typecheck
npm run package    # .vsix bauen und lokal installieren
```

## Lizenz

MIT · Kein offizielles Projekt von OpenCode. Das OpenCode-Logo im Icon gehört
seinen Inhabern.
