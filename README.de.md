# OpenCode Chat für VS Code

> **English:** [README.md](README.md)

![OpenCode Chat in VS Code](media/screenshots/chat-editor.png)

Chat-Interface für einen lokalen [OpenCode](https://opencode.ai)-Server
(`opencode serve`) direkt in VS Code: Token-Streaming, Sitzungen,
Kontext-Anhänge, Modellwahl und Freigabe von Tool-Permissionen.

- Läuft im Extension Host gegen den echten OpenCode-Server (v2-API,
  `@opencode-ai/sdk` 1.19.6); das Webview ist nur die Oberfläche.
- WSL/Linux (der Server läuft typischerweise unter WSL, VS Code über den
  WSL-Client oder Remote Tunnel).

## Funktionen

- **Chat** im rechten Panel (Auxiliary Bar) oder als eigener Editor-Tab
  - Markdown mit syntax-hervorgehobenen Codeblöcken (Copy /
    An-Cursor-einfügen / In neuer Datei öffnen)
  - Token-Streaming mit Abbruch (Stop), Neugenerieren,
    letzte Nutzernachricht bearbeiten & neu senden, Nachricht kopieren
  - `Enter` sendet, `Shift+Enter` neue Zeile; Eingabe während der
    Ausführung gesperrt
  - Auto-Scroll pausiert beim Hochscrollen („Zu neuesten“-Knopf),
    Ladeskelett, Leerzustand mit Beispiel-Prompts, Fehlerbanner mit Retry
- **Sitzungen** – 1:1 mit OpenCode-Sitzungen: neu anlegen, umschalten,
  auf dem Server umbenennen und löschen (mit Bestätigung; Subagenten-
  Sitzungen des Chats werden mitgelöscht), durchsuchbare Liste – standardmäßig
  nur die Chats des geöffneten Projekts, umschaltbar auf alle Projekte
- **Kontext** – aktive Datei, Auswahl oder beliebige Dateien anhängen
  (Picker oder `@`-Erwähnung), entfernbar als Chips; optional
  Workspace-Ordner (Name + Pfad) mit im Prompt
- **Modellwahl** – Modelle vom Server, Auswahl pro Workspace gemerkt,
  Fallback auf das Server-Default-Modell
- **Kontext-Nutzung** – kleines Ring-Gauge in der Aktionszeile des
  Composers (neben der Modus-Auswahl) zeigt den belegten Kontext des
  Modells (Farbe nach Auslastung) und aktualisiert sich live nach
  jedem Schritt der Antwort; bei Hover/Focus öffnet sich ein
  Tooltip mit den Details (belegt, gesamt, Auslastung, verbleibend –
  je Wert eine Zeile) und dem Button zum **Kompaktieren** der Session
  (serverseitige Zusammenfassung, gibt Kontext frei). Oben im Chat die
  Gesamtbilanz des Chats (alle Tokens + Kosten in USD), ebenfalls mit
  Hover-Tooltip
- **Berechtigung & Fragen** – Permission-Anfragen im Chat mit
  Einmalig/Immer/ablehnen; Tool-Aktivität einklappbar; Frage-Karten
  (einfach/mehrfach + Freitext) direkt beantworten
- **Skills** – alle Skills des Servers (Projekt: `.opencode/skills`,
  `.claude/skills`, `.agents/skills`; persönlich:
  `~/.config/opencode/skills`, `~/.claude/skills`; eingebaut) erscheinen
  im `/`-Menü mit „Skill“-Badge; die Auswahl hängt den Skill an die
  nächste Nachricht an. **Skills verwalten…** (unten im `/`-Menü) öffnet
  einen Verwaltungs-Dialog direkt im Chat: Skills durchsuchen, ihre
  `SKILL.md` öffnen oder neue anlegen – aus einer Vorlage oder als
  vorbereiteter Prompt, mit dem der Agent den Skill selbst schreibt
- **MCP-Server** – das Einstellungen-Menü (Zahnrad oben rechts) öffnet
  denselben Dialog im MCP-Tab (bzw. im Skills-Tab) und zeigt alle MCP-Server
  mit Live-Status (verbunden / fehlgeschlagen / Anmeldung nötig /
  deaktiviert): hinzufügen (Vorlagen **Playwright** und **Context7** oder
  beliebiger lokaler Befehl / Remote-URL), verbinden / trennen, dauerhaft
  (de)aktivieren, entfernen oder anmelden (`opencode mcp auth`).
  Änderungen landen in der `opencode.json` (Projekt oder global,
  Kommentare bleiben erhalten); der Server übernimmt sie in Sekunden
- **Zurückspulen** – jede eigene Nachricht hat „Bis hierher
  zurückspulen“: die Dateien kehren auf den Stand davor zurück, der Text
  landet zum Bearbeiten im Eingabefeld, spätere Nachrichten werden
  gedimmt. Eine Leiste zeigt die wiederhergestellten Dateien (Klick zeigt
  den Patch) mit „Rückgängig“ und „Bestätigen“; Weiterschreiben setzt dort
  fort
- **Agenten & Subagenten** – startet der Agent einen Subagenten,
  zeigt der Chat eine Karte mit Aufgabe und Live-Status (Kind-Session
  als Tab öffnen oder stoppen); sein Bericht erscheint als einklappbare
  Karte. Aufgabenlisten (`todowrite`) erscheinen als Checkliste. Der Tab
  **Agenten** (Einstellungen-Menü) wechselt den primären Agenten,
  spricht Subagenten per `@`-Chip an und legt neue Agenten an
  (`.opencode/agents/` bzw. `~/.config/opencode/agents/`)
- **Verbindung** – Statusleiste (verbunden / verbindet / getrennt /
  Auth-Fehler), Health-Check per Ping, „Verbindung neu aufbauen“,
  automatische SSE-Reconnects (intern im SDK + außen im Extension Host)
- **Barrierefreiheit & Layout** – ARIA-Rollen, Tastaturbedienung,
  `prefers-reduced-motion`, RTL (Persisch/Arabic erkannt per
  `navigator.language`), themenkonforme VS-Code-Farben

## Voraussetzungen

- VS Code ≥ 1.90
- OpenCode-CLI (`opencode`) installiert und angemeldet
- WSL/Linux-Umgebung für den Server

## Server starten

Die Extension kann den Server selbst starten (empfohlen) – **ohne
Passworteingabe**:

1. Chat öffnen (oder **„OpenCode Chat: Lokalen Server starten“**): ist der
   Server (auf localhost) nicht erreichbar, startet die Extension
   `opencode serve` automatisch (einmal pro Verbindungsepisode,
   ausblendbar über `opencodeChat.autoStartServer`).
2. Der Server verlangt immer ein Passwort. Ohne gespeichertes Passwort
   generiert er ein zufälliges – die Extension liest es aus der
   Server-Ausgabe aus und speichert es selbst im SecretStorage. Danach
   läuft alles ohne Zutun.
3. **„OpenCode Chat: Lokalen Server stoppen“** beendet den Server wieder;
   beim Schließen der Erweiterung wird ein gestarteter Server mit beendet.

Ein eigenes Passwort lässt sich jederzeit mit **„OpenCode Chat:
Server-Passwort setzen“** (Befehle, `Strg+Shift+P`) oder über die
Einstellung `opencodeChat.password` ändern; läuft die Extension bereits
mit einem Server, wird dieser automatisch mit dem neuen Passwort neu
gestartet. Das Passwort liegt im SecretStorage bzw. (optional) in der
Einstellung – ein nicht-leerer Einstellungswert hat Vorrang vor dem
SecretStorage-Wert.

> **Besser den Befehl als die Einstellung verwenden.** Ein Wert in
> `opencodeChat.password` steht im Klartext in der `settings.json` und
> wird ggf. per Settings Sync auf andere Rechner übertragen. „Server-Passwort
> setzen“ legt ihn stattdessen im verschlüsselten SecretStorage ab.

Der gestartete Server bindet immer nur `127.0.0.1`, und seine
Server-Ausgabe landet im Ausgabe-Kanal **„OpenCode Server“**.

Alternativ manuell im Terminal:

```bash
# Beispiel: festes Passwort
export OPENCODE_SERVER_PASSWORD="ein-sicheres-passwort"
opencode serve --port 4096
```

Dann muss das Passwort mit „Server-Passwort setzen“ exakt denselben Wert
haben (die Extension verbindet sich nur, wenn beides übereinstimmt – bei
einem von ihr gestarteten Server übernimmt sie das generierte Passwort
automatisch). Die Base-URL lautet `http://127.0.0.1:4096` (anderer Port →
`opencodeChat.serverUrl` anpassen).

## Installation

### Aus dem Quellbaum (Entwicklung)

```bash
git clone https://github.com/alirahimi818/opencode-vscode.git && cd opencode-vscode
npm install
npm run build
npm run package            # erzeugt vscode-opencode-chat-<version>.vsix
code --install-extension vscode-opencode-chat-<version>.vsix
```

Danach VS Code neu starten (oder „Developer: Reload Window“).

## Erste Schritte

1. Chat öffnen: OpenCode-Icon in der Editor-Titelzeile (rechts der
   Tabs) oder `Strg+Alt+C` (`cmd+alt+c`) – öffnet den Chat im rechten
   Panel; der lokale Server startet dabei automatisch (siehe
   „Server starten“), kein Passwort nötig.
2. Bei Verbindungsproblemen: **„OpenCode Chat: Verbindung neu
   aufbauen“**.
3. Optional Standardmodell setzen:
   `opencodeChat.defaultModel` im Format `providerID/modelID`.

## Einstellungen

| Einstellung                     | Standard                | Bedeutung                                                                                                                          |
| ------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `opencodeChat.serverUrl`        | `http://127.0.0.1:4096` | Base-URL des OpenCode-Servers                                                                                                      |
| `opencodeChat.password`         | _(leer)_                | Server-Passwort, direkt als Einstellung setzbar; nicht-leer = Vorrang vor dem SecretStorage-Wert (Befehl „Server-Passwort setzen“) |
| `opencodeChat.defaultModel`     | _(leer)_                | Standard-Modell `providerID/modelID`; leer = Server-Default                                                                        |
| `opencodeChat.requestTimeout`   | `30000`                 | Timeout (ms) für nicht-streamende Aufrufe                                                                                          |
| `opencodeChat.includeWorkspace` | `false`                 | Workspace-Ordner (Name + Pfad) als Kontext anhängen (Standard aus, der Server läuft ohnehin im Workspace)                          |
| `opencodeChat.autoStartServer`  | `true`                  | Lokal unerreichenbaren Server (localhost) automatisch starten                                                                      |
| `opencodeChat.serverCommand`    | `opencode`              | Kommando für den Start: Name aus dem PATH oder absoluter Pfad                                                                      |

## Befehle & Tastatur

| Befehl                       | Shortcut                   |
| ---------------------------- | -------------------------- |
| Chat öffnen                  | `Strg+Alt+C` / `cmd+alt+C` |
| Neuer Chat                   | `Strg+Alt+N` / `cmd+alt+N` |
| Antwort stoppen              | `Esc` (Chat fokussiert)    |
| Chat im Editor öffnen        | –                          |
| Verbindung neu aufbauen      | –                          |
| Diagnose ausgeben            | –                          |
| Server-Passwort setzen       | –                          |
| Lokalen Server starten       | –                          |
| Lokalen Server neu starten   | –                          |
| Lokalen Server stoppen       | –                          |
| Auswahl als Kontext anhängen | –                          |
| Nachricht kopieren           | –                          |
| Code an Cursor einfügen      | –                          |
| Code in neuer Datei öffnen   | –                          |
| Skills verwalten             | –                          |
| MCP-Server verwalten         | –                          |

## Fehlerbehandlung

| Anzeige                                                          | Ursache / Lösung                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| „OpenCode-Server nicht erreichbar unter …“                       | Server läuft nicht oder falscher Port/URL. „Lokalen Server starten“ (oder Auto-Start, wenn `opencodeChat.autoStartServer` aktiv), `opencodeChat.serverUrl` prüfen.                                                                                                                                                                        |
| „OpenCode-Server konnte nicht gestartet werden …“                | `opencode`-CLI nicht im `PATH` des Extension Hosts (z. B. nur über `.bashrc` ergänzt). Lösung: `opencodeChat.serverCommand` auf den absoluten Pfad setzen (in WSL typisch `~/.opencode/bin/opencode`). Server-Ausgabe: Kanal „OpenCode Server“.                                                                                           |
| „Falsches Server-Passwort …“                                     | Passwort über den Banner-/Status-Button „Passwort setzen“, den Befehl „Server-Passwort setzen“ oder die Einstellung `opencodeChat.password` korrigieren – läuft der Server über die Extension, wird er automatisch mit dem neuen Passwort neu gestartet. Bei einem manuell gestarteten Server: dort `OPENCODE_SERVER_PASSWORD` verwenden. |
| API-Key in `opencode.json` geändert, Server nutzt noch den alten | Die Konfiguration wird nur beim Start eingelesen → „Lokalen Server neu starten“ (Menü unter dem Zahnrad-Button in der Chat-Kopfzeile oder Command-Palette).                                                                                                                                                                               |
| „Der Server unterstützt diese API-Version nicht“                 | OpenCode-Server zu alt → `opencode update`.                                                                                                                                                                                                                                                                                               |
| Antwort bricht ab (Zeitüberschreitung)                           | Nicht-streamende Aufrufe dauern zu lang → `opencodeChat.requestTimeout` erhöhen.                                                                                                                                                                                                                                                          |
| Statusleiste „verbinde …“ bleibt hängen                          | SSE-Strom hat Probleme → „Verbindung neu aufbauen“.                                                                                                                                                                                                                                                                                       |
| Verbindungsstatus „unreachable“ bleibt hängen                    | Befehl „OpenCode Chat: Diagnose ausgeben“ (F1): protokolliert Ziel, Fetch-Selbstprobe, SDK-Aufruf und Event-Strom in den Ausgabe-Kanal „OpenCode Chat“ (OUTPUT → Kanal „OpenCode Chat“).                                                                                                                                                  |

## Bekannte Einschränkungen

- **Löschen/Umbenennen brauchen OpenCode-Server 2.3.2 oder neuer** –
  auf älteren Servern bleibt Umbenennen ein lokaler Anzeigetitel (pro
  Workspace gemerkt).
- Das Webview zeigt Tool-Aktivität zusammengefasst; einzelne
  Tool-Ergebnisse werden nicht im Volltext ausgeklappt.

## Entwicklung

```bash
npm run build        # esbuild: dist/extension.js + dist/webview.js
npm test             # vitest: 335 Tests (Unit + Integration gegen Mock-Server)
npm run typecheck    # tsc --noEmit (strict)
npm run lint         # eslint + prettier
npm run package      # .vsix (vsce)
```

Die Integrationstests laufen gegen einen Mock-OpenCode-Server
(`test/integration/mockOpencode.ts`), der die verifizierten v2-Routen
(HTTP Basic Auth, Location-Envelope, Named Errors, SSE mit
`Last-Event-ID`) nachspricht – es wird dabei kein echter Provider
aufgerufen.

## Lizenz

MIT
