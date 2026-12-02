# Changelog

All notable changes to this project are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project adheres to [Semantic Versioning](https://semver.org/).

## [1.2.0] – 2026-12-01

### Added

- **Zero-touch setup:** Connects to the OpenCode background service (desktop
  app or `opencode service`) automatically and starts it if needed. The CLI is
  found outside the PATH too; if something is missing, a banner offers the
  fix (install OpenCode 2, choose program, update, connect provider, show
  log). New commands "Check Setup" and "Set Server Address".
- **Native Windows** support (`.cmd` shims, process-tree stop, drive-letter
  paths) and `wsl.exe -e …` as server command.
- **Subagents:** Cards with status, "Open" and "Stop", collapsible results,
  "Continue" after an interruption. Their permission requests appear in the
  main chat, and the main chat's permission mode applies to them.
- **Background tasks:** One row above the input shows "is working…",
  running/interrupted/waiting agents and shell jobs, and the task list
  progress; clicking opens a list with Open/Stop/Continue.
- **Send while working:** One button for send and stop; right-click chooses
  Send now, Queue (`Alt+Enter`) or Stop and send.
- **Pinned prompt:** The latest prompt scrolled out of view stays pinned above
  the chat (collapsed, "Show more" scrolls inside); clicking it jumps to the
  message.
- **Rewind:** "Rewind to here" on every prompt restores files, puts the text
  back into the input and offers Undo/Confirm.
- **Diffs:** `+/−` and a colored diff on every file change, "Open diff" in
  VS Code's diff editor, and a "Changes in this chat" panel.
- **Find in chat** (`Ctrl+F`), optionally including thinking and tool output.
- **Draft per chat** (survives reloads) and **prompt history** with ↑/↓.
- **Skills, MCP servers and agents** managed in a modal inside the chat:
  browse, use (`/` menu, `@` mentions), create, connect, enable/disable.
- **Chat list:** per project by default, delete and rename on the server.
- **Agent task list** toggle in the settings menu; `todowrite` renders as a
  checklist.
- New colored logo and a shorter README with screenshots.

### Changed

- Display name is now **OpenCode Chat for VS Code**; README and CHANGELOG
  are in English (German README in `README.de.md`).
- In automatic mode a single shared background service replaces one
  `opencode serve` per window – no more orphaned server processes. An unset
  `opencodeChat.serverUrl` means auto-detection.
- Long chats render only the last 80 messages ("Show earlier messages" loads
  more), and responses no longer rebuild the whole list.
- Mode picker sits next to the send button.
- Playwright MCP files land in `.playwright-mcp/`.

### Fixed

- Permission modes take effect on server 2.4.x ("Ask" really asks), and
  permission replies work there (`decision` instead of `reply`).
- Large permission requests no longer cover the chat and the input.
- WSL and native Windows no longer overwrite each other's server password.
- Tool, shell and thinking rows are open only while running; live tool events
  from server 2.3.2 are no longer dropped.
- Subagent results from server 2.4.x no longer show the raw wrapper tag.
- Context window shown without an explicit model choice.
- Menus close on outside click; empty never-answered sessions are hidden.
- Narrow-sidebar fixes: input placeholder, long tool summaries, centered ↓
  button.
- `.vsix` no longer contains screenshots or `AGENTS.md`; activation no longer
  fails on the `jsonc-parser` UMD build.

## [1.1.0] – 2026-11-30

### Added

- **Confirmation before bypass mode:** Switching to "Bypass" (approves every
  permission request, including shell commands) now shows a modal warning;
  "Enable, don't ask again" remembers the choice globally.
- **Warning for an unencrypted remote server URL:** If `opencodeChat.serverUrl`
  points via `http://` to a non-local host and a password is set, the
  extension warns once per URL that the password is sent in clear text.
- **CI:** GitHub Actions workflow (`lint`, `typecheck`, `test`, `build`) for
  pushes to `main` and pull requests.

### Changed

- **Private storage for file attachments:** Instead of the fixed, shared
  directory `/tmp/opencode-chat-attachments`, each extension host creates its
  own directory via `mkdtemp` (mode 0700); files are written with 0600 and the
  directory is removed on deactivation.
- **README:** note that `opencodeChat.password` is stored in clear text in
  `settings.json` – the "Set Server Password" command (SecretStorage) is
  preferable.

## [1.0.1] – 2026-11-30

### Added

- **Marketplace icon:** `media/icon.png` (128×128) as the extension icon for
  the VS Code Marketplace (previously only SVG icons, which it does not
  render).

### Fixed

- **Selection attachments on send:** The selection excerpt was sent to the
  server as `source: {start, end, text}` and rejected with
  `InvalidRequestError "Expected Prompt.FileSource"`. The correct wire field
  is `mention` (server 2.3.x, verified live); the history view reads `mention`
  (or `source.uri` of the stored form) and thus correctly shows selection
  excerpts as "selection".
- **New chat session without model and without workspace:** The SDK
  serializes an empty body as completely empty, to which the server replied
  with 400 `InvalidRequestError "Expected object"` – creating a new session
  failed. `createSession` now uses a direct POST that always sends a JSON
  object (verified live).

## [1.0.0] – 2026-11-30

### Changed

- **First release on the VS Code Marketplace** (`twos.vscode-opencode-chat`):
  full chat extension for a local OpenCode server (v2 API) with streaming,
  sessions, context attachments, model selection, context gauge, permission
  approvals and a tabbed question card (sum of all changes since 0.1.0).

## [0.9.3] – 2026-11-27

### Changed

- **New question card (tabs):** Each question of a server query now has its
  own tab (label = question header). When the user answers a question, its tab
  switches from the number to a check mark and gets a green tint; tabs can be
  switched by click or arrow keys (mirrored in RTL). A progress bar and an
  "Answered x of y" line show the state. The send button stays disabled until
  all questions are answered (option or own answer). Answer options change
  from pills to full-width rows with a radio/checkbox glyph and a visible
  description; with only one question the tab bar is omitted.

## [0.9.2] – 2026-11-27

### Fixed

- **Position of the mode menu:** The permission mode menu opened at the end
  edge of the composer instead of above the mode pill (in LTR far to the right
  of it). The horizontal position is now placed directly above the pill via JS
  (aligned to the inline start edge, in RTL to the end edge) and stays correct
  when resizing the sidebar.

## [0.9.1] – 2026-11-27

### Changed

- **Composer buttons swapped:** The attach button (paperclip) now comes first
  in the action row, the "/" button (command menu) right after it – previously
  the other way round.
- **New "/" icon:** Instead of a single slash, the icon now shows a box (input
  field) with a slash inside.

## [0.9.0] – 2026-11-27

### Added

- **Context display in the composer:** A small ring gauge the size of the
  composer icons in the input's action row (next to the mode picker) shows the
  used context of the selected model at a glance. The color changes with load
  (green up to 60 %, yellow up to 85 %, red above 85 %); on hover or keyboard
  focus a reusable tooltip opens with one line per value (used, total, load,
  remaining) – together with the compact button. The popup aligns to the
  trigger's edge so it is not clipped outside the webview. It opens with a
  short delay (hover intent) so it does not flash when the pointer merely
  passes over the action row; clicking the ring no longer leaves a sticky
  focus. If the model catalog lacks the context window, the ring stays empty
  and only the used amount is shown.
- **Compact session:** The compact button (compress icon) appears only in the
  context tooltip and summarizes the session on the server
  (`POST /api/session/{id}/compact`, empty body), freeing context. It is
  disabled during a running response; the extension also refuses and reports
  an error when the session is busy. The server rewrites the history
  asynchronously – the extension reloads it after the call, and the server
  event `session.next.compaction.ended` triggers another reload, so the
  message list and usage display show the summary live.
- **Session usage at the top of the chat:** Above the message area a line
  shows the totals of the current chat: all tokens used (input + output +
  reasoning) and the total cost in USD. The values are computed locally from
  the messages – there is no separate server call for this. The line has some
  spacing below it, and on hover a tooltip opens the details (tokens, cost,
  context load).

### Fixed

- **Compacting failed with "Expected Object":** The OpenCode server requires
  an (empty) JSON body `{}` for `POST /api/session/{id}/compact`. The pinned
  SDK 1.19.6 sends no body for `compact`, so the server rejected the call with
  `InvalidRequestError "Expected object"`. The extension now sends the route
  via raw `fetch` with an empty object – the same pattern as the prompt POST.
- **Usage display only updated with the next prompt:** The webview took the
  usage state only from the full `chatState` – but during and after a response
  only incremental `messageUpdated` events arrived (which carry the
  token/cost booking at step end), and these updated neither the ring nor the
  usage line. The webview now computes the state itself from the current
  messages – with the same function as the extension (`src/usage.ts`) – and
  re-renders ring and line as soon as messages (step-end booking, edit resend)
  or the selected model (context window) change.

## [0.8.1] – 2026-11-27

### Fixed

- **Plan mode stopped working once you left it:** The agent switch was
  executed on the server, but the pill only switched on the server echo
  (`session.next.agent.switched`) – a _message-scoped_ event that only arrives
  with the next assistant message. Agent switches (enter/leave Plan) are now
  **optimistic**: the UI updates immediately; on a server error the state is
  rolled back and the error reported.
- **Mode choice in an empty chat was silently discarded:** Ask/Auto/Bypass
  without an active session had no effect. The choice now applies to the next
  session of this chat and is shown by the pill.

### Added

- **Plan is selectable in an empty chat too:** The choice is remembered, and
  the next created session starts directly on the plan agent
  (`session.create` with `agent`). Choosing a working mode or switching to an
  existing session clears the remembered choice.

## [0.8.0] – 2026-11-27

### Added

- **"/" button in the composer:** A new slash button opens the command menu
  directly – no typing needed; a second click closes it. The menu filters by
  the field content as a prefix (or lists all commands for an empty field / no
  match); typing `/` works as before.
- **Automatically attached file/selection context:** The active file and the
  current editor selection continuously appear as composer chips (debounced).
  Like all chips they are only sent with the next message – afterwards they
  reappear immediately because detection keeps running. Since both now happen
  automatically, the former "attach active file" and "attach selection"
  buttons were removed; arbitrary files are attached via the paperclip button
  from the system dialog.
- **× dismisses per session:** A dismissed chip stays removed for the session
  (even when the same file/selection is detected again); manually attached
  chips are unaffected. When the chat view/chat tab is shown again, dismissals
  are reset and the context is reattached (the input is focused as before).

## [0.7.0] – 2026-11-27

### Added

- **Plan mode in the mode menu:** Besides Ask/Auto/Bypass the composer pill
  now offers a fourth entry **Plan** (list icon instead of a lock). Plan is
  not a permission mode but the OpenCode server's read-only `plan` agent: the
  agent analyzes and plans but changes nothing. Entering/leaving happens on
  the server via `session.switchAgent` – the extension remembers the previous
  agent per session and restores it as soon as a working mode (Ask/Auto/Bypass)
  is chosen again. Without a remembered agent (e.g. Plan entered via TUI/CLI)
  it resets to `build`. The current agent is server truth: the
  `agentSwitched` event updates the session list **and** sends the bound
  webviews a fresh chatState so the pill shows "Plan" immediately – also for
  agent switches from TUI/CLI. Without an active session the entry is
  disabled.

## [0.6.0] – 2026-11-27

### Added

- **Permission modes instead of the agent menu:** The composer pill, which in
  0.5.0/0.5.1 chose the session's agent (= mode), now chooses the **permission
  behavior mode** – per session, on the extension side. The v2 API has no
  permission mode endpoint (verified on the live server), so the mode
  determines how the extension reacts to incoming permission requests:
  - **Ask** (default, previous behavior): every request appears as a card with
    "Allow (once)"/"Always allow"/"Deny".
  - **Auto**: file changes (action `edit` – bundles `write`/`patch` in v2) are
    answered automatically with "once"; everything else (shell, webfetch, …)
    still asks.
  - **Bypass**: every incoming request is answered automatically.
    Auto-approved requests appear dimmed with an "auto-approved" badge and
    without action buttons until resolved. If auto-approval fails (e.g. the
    request was already answered elsewhere), the card becomes usable again.
    Configured server `deny` rules (opencode.json) still apply on the server.
    The mode survives webview reloads (stored in chatState) and only applies
    while the extension is connected.

### Removed

- **Agent menu (0.5.0):** The agent menu and its protocol surface
  (`selectAgent`, `agentChanged`, `chatState.agent(s)`) were removed and
  replaced by the permission modes; the server event `agent.updated` is no
  longer processed. Passive server data (e.g. `agent` in the session list
  entry) remains.

## [0.5.1] – 2026-11-27

### Fixed

- **Agent menu permanently empty ("No agents available"):** The live server
  registers a workspace location's agents _lazily_ – shortly after connecting,
  `GET /api/agent` (even with location) still returns `data: []` (HTTP 200, so
  no error) and only fills up seconds later. The extension loaded the agent
  list only once on connect, and the `agent.updated` change event the server
  sent at exactly that moment was ignored as an unknown event type. Now
  `agent.updated`, `model.updated` and `command.updated` trigger a debounced
  reload of the respective catalog (agents, models, slash commands). In
  addition, failures of the catalog queries no longer vanish silently but go
  to the "OpenCode Chat" diagnostics channel.

## [0.5.0] – 2026-11-27

### Added

- **Agent menu (= modes), like in Claude Code:** Next to the model pill in the
  composer row a new pill shows the session's current agent (e.g. `build`,
  `plan` or custom agents). A click opens the agent menu with all selectable
  agents of the server (`GET /api/agent`; subagents and hidden agents stay
  hidden) including descriptions. Selection by click or keyboard
  (arrows/Enter/Escape). The switch applies to the following turns of this
  session (`POST /api/session/{id}/agent`); the UI updates immediately and
  additionally on the server event `session.agent.switched` – agent switches
  via TUI or CLI are mirrored live. In an empty chat (no session yet) the pill
  shows "Auto" and the menu allows no choice.

## [0.4.2] – 2026-11-27

### Fixed

- **Model picker: list could not be scrolled while hovering:** While the mouse
  hovered over a menu entry, wheel scrolling was blocked – the list "stuck" and
  jumped back. Cause: mouse hover re-rendered the whole menu
  (`replaceChildren` + `scrollIntoView`); when scrolling under the stationary
  cursor, each new entry under the mouse fired hover again – a render loop
  that immediately undid every scroll step. Now hover only toggles the
  highlight class on the existing rows (no re-render, no `scrollIntoView` –
  the hovered row is under the cursor anyway).

## [0.4.1] – 2026-11-27

### Fixed

- **Model picker: contradictory highlighting:** In the open model menu the
  highlighted row could differ from the actually selected model (check mark) –
  mouse hover and keyboard cursor looked the same, and the cursor did not
  follow the mouse. Now:
  - The highlight cursor **follows the mouse** (QuickPick behavior); the check
    mark still marks the selected model.
  - The highlighted row is scrolled into view automatically on open and while
    navigating.

## [0.4.0] – 2026-11-27

### Added

- **Model picker like in Claude Code:** The two native select boxes in the
  composer row are replaced by a single model pill. A click opens a floating
  menu above the composer:
  - **"Default (recommended)"** entry (sets the server default model),
  - model list with a **two-part description** (provider · context size ·
    vision · release year, straight from the server metadata) and a **check
    mark** at the currently selected model,
  - **thinking level slider** with dots (like "Effort (Medium)"): dot 1 =
    default, then one model variant per dot (e.g. low/high).
  - Keyboard: arrow keys move through the menu, Enter selects, Escape closes;
    clicking into the menu keeps focus on the pill.
- **Protocol:** `ModelChoice` additionally carries `context` (context window
  in tokens), `vision` (image input) and `released` (Unix ms) – validated
  defensively in the `isModelChoice` decoder.

### Changed

- `toModelChoices()` fills the new metadata from `ModelV2Info` (context from
  `limit.context`, vision from `capabilities.input`, release from
  `time.released`).
- The pill shows the model name plus the active thinking level (e.g.
  "Qwen3.8 27B · high"), "Auto" without a selection.

## [0.3.0] – 2026-11-27

### Added

- **UI language follows the VS Code display language:** All user-visible texts
  (chat webview, status bar, notifications, command names and setting
  descriptions) are now shown in the VS Code UI language. For base language
  `de` (e.g. `de`, `de-CH`) that is German, in all other cases (English,
  Persian, …) English as the default.
  - Shared string catalog in `src/i18n.ts` (vscode-free, used by the extension
    host and the webview).
  - Command names and setting descriptions via nls files (`package.nls.json`
    as the English default + `package.nls.de.json`).
  - The webview's HTML `lang` attribute follows the locale.
  - New tests for `resolveLocale()`, `t()` and `intlTag()`
    (`test/unit/i18n.test.ts`).

### Changed

- **Formatting follows the locale:** The webview now formats timestamps,
  relative times (chat list) and numbers with the locale tag (German `de-DE`,
  English `en-GB` with a 24-hour clock).
- **Language and text direction are independent:** The UI language does not
  affect the direction – RTL/LTR is still controlled exclusively via
  `opencodeChat.direction`.

## [0.2.19] – 2026-11-26

### Added

- **Settings menu in the header:** The former standalone "Restart server"
  button is now a gear button. It opens a list of server and connection
  actions:
  - **"Restart local server"** (as before: loads a new opencode configuration,
    e.g. after an API key change),
  - **"Reconnect"** (rebuilds the connection to the local server),
  - **"Change server password"** (opens the password dialog). The menu closes
    after a selection, on an outside click or with `Esc`.

### Changed

- **Gear at the right edge of the header:** The button now sits at the far
  right (in LTR as in RTL); the other header buttons ("+", "Open in editor
  tab") stay in place.

## [0.2.18] – 2026-11-26

### Fixed

- **Chat list closes after a selection:** When a chat was selected from the
  chat list (or opened in an editor tab via the tab button), the list stayed
  open – you had to click the list icon again. The list now closes
  automatically.

## [0.2.17] – 2026-11-26

### Added

- **Chat tabs in the right panel:** Several chats can now be open side by
  side in the auxiliary bar. The **"+"** button in the panel header and
  **"OpenCode Chat: New Chat"** (Ctrl+Alt+N) create a new, empty tab (the
  command also opens the panel if needed). Each tab has its own session; a
  green dot shows when the session is working. Tabs can be clicked (switch)
  and closed with "x" – closing the last tab creates a new, empty one. If the
  session is already open in another tab, that tab is activated instead.
- **Tab state survives a window reload:** The right panel's tabs including
  the active tab are stored in the workspace state and restored on startup.

### Changed

- **Deleting a session cleans up the tabs:** When a session is deleted on the
  server, the tab active for it closes; other tabs of this session become
  empty tabs.
- **"+" in editor chat tabs unchanged:** In editor tabs the + button still
  creates a real VS Code editor tab; the new tab bar only appears in the right
  panel.

## [0.2.16] – 2026-11-26

### Changed

- **Chat icon moves from the activity bar to the editor title bar:** The icon
  now sits to the right of the tabs – like Claude Code and Codex – and opens
  the chat in the **right panel** (auxiliary bar) with one click. If the panel
  is focused, the click returns focus to the active editor group (VS Code's
  standard toggle behavior). The command **"OpenCode Chat: Open Chat"**
  (Ctrl+Alt+C) behaves the same.
- **Chat view bound to the auxiliary bar:** The `opencodeChat.chat` view now
  lives in a `secondarySidebar` container; when shown, the extension focuses
  the input. The editor chat tabs ("Open in editor tab", + button) and their
  persistence across reloads are unchanged.

## [0.2.15] – 2026-11-26

### Changed

- **"+" (New Chat) always opens a new chat tab in the editor:** Every click
  creates its own, empty editor tab (unique tab URI per click) and focuses its
  input – instead of clearing the chat in the sidebar. The command
  **"OpenCode Chat: New Chat"** (Ctrl+Alt+N) behaves accordingly.
- **Activity bar icon now opens a chat tab without disturbing the sidebar:**
  VS Code always binds activity bar icons to a view container, so a click
  technically always (briefly) shows the view in the sidebar. The extension
  does not interfere with the sidebar state – other sections (Explorer,
  Git, …) stay open – and additionally opens the last active session as an
  editor tab. The command **"OpenCode Chat: Open Chat"** (Ctrl+Alt+C) behaves
  the same.

## [0.2.14] – 2026-11-25

### Added

- **Editor chat tabs now survive a window reload:** Chat tabs are no longer
  WebviewPanels but custom editors (view type `opencodeChat.editor`) that
  belong to VS Code's editor group state. After a reload the tab and its bound
  session are restored – the session is a path segment of the tab URI
  (`opencodechat:chat/<session ID>`), and the extension loads the history with
  the next successful connection.

### Changed

- **"Open Chat in Editor"** (command) and **"Open in editor tab"** (chat UI)
  now focus the already open tab of the same session (same tab URI) instead of
  always creating a new panel. The command thus opens the chat of the
  currently active session.

### Fixed

- **Chat tab stayed empty after reload:** If the connection was established
  before the tab was restored, the bound session's history was not loaded
  (race). When the tab registers, the controller now loads the missing
  history.
- **Broken chat tabs from the first builds of the custom editor feature:** In
  those builds the editor was not yet registered correctly, so "Open Chat in
  Editor" opened the chat as a text editor that cannot resolve the resource
  and throws an error on every reload. Such tabs are now repaired
  automatically: the correct chat tab with the same session is opened and the
  broken tab is closed.

## [0.2.13] – 2026-11-25

### Fixed

- **Question cards did not appear on OpenCode server 2.3.2 (session stayed
  "working" for hours):** For question tool calls the server no longer sends a
  `question.asked` event but creates a _form_ (`form.created` event with
  `metadata.kind: "question"`). The extension now turns such question forms
  into question cards and resolves them via `form.replied`/`form.cancelled`.
  The answer goes as a field map to
  `POST /api/session/{id}/form/{formID}/reply` (single choice: selected value
  or own text; multiple choice: value array).
- **Fetching pending questions** (when opening a session and in the stuck
  check): Server 2.3.2 lists open questions under
  `GET /api/session/{id}/form` – the old question endpoints answer 404 there.
  This endpoint is now used primarily; for older server versions the legacy
  endpoint `GET /api/session/{id}/question` serves as a fallback.
- **The webview answers with the option's wire value** (option `value` if
  present, otherwise the label), so the form answer contains the value the
  server expects.

## [0.2.12] – 2026-11-25

### Fixed

- **Hanging "working" for hours without a visible question:** The server does
  not resend `question.asked`/`permission.asked` events after a (re)connect. A
  waiting session therefore stayed "busy" forever without a card appearing –
  even opening the session did not load the pending requests from the server.
  When opening/loading a session the extension now fetches pending question
  and permission requests via `GET /api/session/{id}/question` and
  `/permission`; the server state wins, and on a fetch error the local cards
  are kept.
- **Automatic stuck check:** If a session stays busy without cards, the
  extension actively asks the server after 15 seconds and repeats until cards
  appear or the session is idle. It thus recovers from lost SSE events by
  itself.
- **Invalid question events were silently dropped:** A `question.asked` event
  without valid questions (empty or without header/question text) produced no
  card and thus the invisible hang. Now an answerable placeholder question
  appears (always with free text); questions without options now always allow
  a free-text answer.

## [0.2.11] – 2026-11-25

### Added

- **`opencodeChat.password` as a setting:** The server password can now be set
  directly in the settings (typed password field, empty by default). A
  non-empty value takes precedence over the password stored in SecretStorage;
  empty = use the stored password. The server restart after a password change
  now works via both paths.
- **"Set password"** button in the error banner ("Wrong server password") and
  in the header status: opens the extension's password dialog directly instead
  of only reconnecting with the same password.

### Fixed

- **No restart after a password change:** The automatic server restart was
  skipped when the extension did not know the running server's password (e.g.
  because the generated password could not be read from the server output) –
  afterwards only a manual restart helped. The comparison now works in this
  case too.
- `parseGeneratedPassword` now tolerates ANSI color codes in the server line
  `server password <value>`, so the generated password is picked up reliably.
- The "Set Server Password" command now warns (without showing a password)
  when the non-empty `opencodeChat.password` setting shadows the newly stored
  secret.

## [0.2.10] – 2026-11-24

### Added

- **`OpenCode Chat: Restart Local Server`** – new command and a button in the
  chat header (refresh icon). The server is stopped and immediately restarted,
  which makes it re-read the current `opencode.json` configuration (e.g. after
  an API key change). A server started outside the extension on the port is
  left alone.
- README: new troubleshooting entries for "API key changed, server still uses
  the old one" and an update of the `includeWorkspace` default.

## [0.2.9] – 2026-11-24

### Fixed

- **Pasted images did not appear in your own message:** The running OpenCode
  server version stores inline files as `{data, mime}` (without `uri`), while
  the live echo sends the input form with `uri` as a data: URL. Both forms are
  now recognized, and images are shown large in the user message (click opens
  the full-screen view) instead of as tiny file chips.
- **An empty Enter re-sent the same attachments:** After a successful send the
  composer chips are now consumed (extension and webview clear them) instead
  of sticking in the input.

### Changed

- `opencodeChat.includeWorkspace` is now **disabled** by default: the server
  runs in the workspace anyway, and the "Workspace folders" preamble was pure
  noise in every prompt. It remains available via the setting.

## [0.2.8] – 2026-11-18

### Fixed

- **Webview crashed on startup – the chat UI stayed forever at "Connecting to
  the OpenCode server…":** The webview-side VS Code API
  (`window.acquireVsCodeApi()`) only offers `postMessage`/`getState`/
  `setState`; an `onDidReceiveMessage` method does **not** exist there (it
  belongs to the extension-side webview class). The app still called it on
  the webview side and crashed on every start before the message listener was
  installed – messages from the extension (status, chat updates, responses)
  arrived as DOM `message` events on `window` but were never received. The
  webview now uses an adapter that receives incoming messages via
  `window.addEventListener("message", …)`. This was why the chat seemed
  unresponsive since 0.1.0 although the server connection behind it already
  worked (proven via the diagnostics channel from 0.2.7).
- The webview error bridge reported the "Uncaught" prefix twice for script
  errors.

### Added

- **Webview smoke test (jsdom):** runs the real webview entry point against
  the REAL shape of the VS Code API and proves that the app starts, reports
  ready and processes extension messages – so this bug cannot creep back in
  unnoticed.

## [0.2.7] – 2026-11-18

### Added

- **Diagnostics channel "OpenCode Chat"** ("Output" view): now logs every
  status change (from/to + detail), every connection attempt (target URL,
  timeout, password presence), the ping (latency or error code, message and
  cause), all SSE stream state changes, unknown server event types (once per
  type), the complete send flow (session created, prompt sent, error + cause)
  and unhandled webview errors. Connection problems can thus be traced
  directly from the VS Code logs.
- **Command "OpenCode Chat: Output Diagnostics"** (`Ctrl+Shift+P`): triggers
  diagnostics manually – shows the channel, logs environment (Node version,
  the extension host's fetch patch) and target, runs an independent HTTP
  self-probe with an auth header (status/latency/error + cause), checks the
  session list via the SDK and tests the event stream for the first event
  (5 s deadline).
- **Self-probes on activation and on "unreachable":** On startup the Node
  version, extension version and whether VS Code patches `fetch` (proxy agent)
  are logged; 7 s after activation and on every transition to the
  "unreachable" status the HTTP self-probe runs as well.
- **Cause chains in the logs:** Transport errors now carry their original
  error as `cause` (instead of losing the classification), and the diagnostics
  logs follow the chain to the deepest cause – e.g. `fetch failed` →
  `ECONNREFUSED 127.0.0.1:4096`.

### Fixed

- Server calls (ping, create session, prompt …) no longer throw a bare
  classified error without context on transport errors: the original error
  (e.g. `ECONNREFUSED`, proxy errors) is carried as `cause` and shown in the
  diagnostics logs.

## [0.2.6] – 2026-11-18

### Fixed

- **Session list did not react to creation/deletion in real time:** The server
  (2.3.0) sends `session.created` and `session.deleted` in the new "durable"
  format (flat fields without an `info` wrapper, `deleted` even only as
  `{sessionID}`) instead of the legacy format `{sessionID, info}`. The event
  mapping layer recognized neither and silently dropped them. Both formats are
  now mapped, so the session list reacts immediately to new and deleted
  sessions.

## [0.2.5] – 2026-11-18

### Fixed

- **Connection status stuck after auto-start:** If the server started more
  slowly than the one-off reconnect attempts (+3 s/+9 s, e.g. on a busy system
  after a reload), the status stayed "unreachable" permanently. While a server
  started by the extension is running, it now reconnects every 5 s until the
  connection is up or the server stops.

## [0.2.4] – 2026-11-18

### Fixed

- **Sent replies and streaming were not displayed:** opencode 2.3.0 emits
  server events whose names do not yet exist in the SDK type `V2Event`
  (1.19.6); all events were therefore lost. `toChatEvent` now reads event data
  defensively and maps the real event names as the server sends them (verified
  by live capture): `session.inbox.enqueued` (echo of the user message),
  `session.execution.started/succeeded/failed/interrupted` (busy/idle),
  `session.step.started/ended/failed`, `session.text.*` and
  `session.reasoning.*` (parts are now addressed by `ordinal`, e.g. `text-0`),
  `session.renamed`, `session.retry.scheduled`, `session.tool.*`,
  `session.shell.*` (nested `shell` object) and structured errors
  `{type, message, retryAfterMs}` alongside the legacy format `{name, data}`.
  The old `session.next.*` names remain as a fallback.
- **Busy status stuck on errors:** Terminal errors (`session.step.failed`,
  `session.error`, abort) now set the session to idle when the server sends no
  explicit idle event; a subsequent `retried` event restores the busy status.
- Tests: 348 (event mapping tests switched to the real wire formats, including
  the top-level `created` timestamp, `execution.*` busy/idle, ordinal-based
  part IDs and error finalization; the mock server now emits
  `session.inbox.enqueued` like the real server).

## [0.2.3] – 2026-11-18

### Fixed

- **Sent prompts were rejected by the server** ("`Missing key at ["text"]`"):
  SDK 1.19.6 nests the PromptInput under the body key `prompt`, but server
  2.3.0 expects the PromptInput flat as the body (`{ text, files }`).
  `sendPrompt()` therefore now sends the prompt via a direct POST in the
  correct wire format (including Basic auth); error responses (named errors)
  are classified as before.
- Tests: 335 (prompt unit test switched to the real wire comparison and
  extended with the 400 "Missing key" case; the mock server now rejects nested
  prompt bodies like the real server).

## [0.2.2] – 2026-11-18

### Added

- **No manual password needed anymore (local use):** If the extension starts
  the server without a stored password, `opencode serve` generates a random
  password; the extension reads it from the server output
  (`server password …`), stores it in SecretStorage and connects by itself.
  Auto-start and "Start Local Server" therefore no longer ask for a password.
- **A password change restarts the server automatically:** If the password
  changed via "Set Server Password" differs from the running extension server,
  the server is restarted with the new password (OpenCode cannot be
  re-authenticated at runtime; fixes 401 password mismatch).
- Delayed reconnect attempts (after 3 s and 6 s) after every server start, so
  the startup is reliably caught.

### Changed

- Tests: 334 (3 new unit tests for the password parser).

## [0.2.1] – 2026-11-18

### Fixed

- **Server start failed when `opencode` was only on the PATH of the
  interactive shell** (e.g. `export PATH=…` in `.bashrc`): the extension host
  inherits the PATH of the VS Code server process, not that of the interactive
  shell. New: setting `opencodeChat.serverCommand` (name or absolute path) and
  a specific error message with a hint on "command not found" (ENOENT).
- Start errors (async `error` event of the process) are reported as a
  separate start error, no longer as "server exited".

## [0.2.0] – 2026-11-18

### Added

- **Local server start from the extension:** commands "OpenCode Chat: Start
  Local Server" / "… Stop Local Server". The extension starts
  `opencode serve --port <port> --hostname 127.0.0.1` as a child process
  (loopback only, never exposed to the network) and passes the password stored
  in SecretStorage as `OPENCODE_SERVER_PASSWORD`.
- **Auto-start:** If the server (on localhost) is unreachable and
  `opencodeChat.autoStartServer` is enabled (default: on), the extension starts
  it automatically – at most once per connection episode, never after a manual
  stop. After a manual start without a stored password, one is always
  requested (OpenCode always requires auth).
- Server output of the started process in the "OpenCode Server" output
  channel; the status bar indicates "Running as an extension process". On
  deactivate the started server is stopped (SIGTERM, SIGKILL after 3 s).
- New setting `opencodeChat.autoStartServer` (default `true`).

### Changed

- Tests: 330 (16 new unit tests for process management and URL parsing).

## [0.1.0] – 2026-11-17

### Added

- Initial release.
- Chat webview (sidebar + editor tab) with Markdown, code highlighting,
  copy/insert/open actions, streaming with stop, regenerate, edit & resend,
  copy message, empty state, loading skeleton, error banner with retry,
  auto-scroll pause with a "jump to latest" button.
- Sessions: create, switch, search, rename (local display title), 1:1 mapping
  to OpenCode sessions; sessions deleted on the server are hidden.
- Context attachments: active file, selection, file picker, `@` mention,
  removable chips; optional workspace context (`opencodeChat.includeWorkspace`).
- Model selection from the server (`/api/model`), remembered per workspace,
  fallback to the server default.
- Permission cards (once/always/deny), question cards (single/multiple + free
  text), collapsible tool activity.
- Connection: status bar, health-check ping, reconnect command, two-stage SSE
  reconnect (SDK-internal with `Last-Event-ID`, outer with 3 s–30 s backoff).
- Settings `opencodeChat.*` (serverUrl, defaultModel, requestTimeout,
  includeWorkspace); password only in SecretStorage.
- Accessibility: ARIA, keyboard, `prefers-reduced-motion`, RTL (fa/ar/he),
  theme-aware colors via VS Code CSS variables.
- Tests: 314 (unit + integration against a mock OpenCode server), ESLint +
  Prettier, strict TypeScript.
