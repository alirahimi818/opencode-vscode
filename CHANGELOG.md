# Changelog

All notable changes to this project are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project adheres to [Semantic Versioning](https://semver.org/).

## [1.8.2] – 2026-12-10

### Added

- **The permission mode (Ask/Auto/Bypass) now remembers the last
  explicit choice.** Previously every new chat started on "Ask" again:
  the mode was stored per session only. The mode you last picked – in
  any chat – becomes the default for all new sessions and is persisted
  per workspace, so it also survives window and extension-host
  restarts. Selecting "Ask" again in any chat resets the default. The
  bypass confirmation still applies to explicit switches.

## [1.8.1] – 2026-12-10

### Removed

- **Automatic detection of bare (unfenced) code runs** (1.5.0). The
  heuristic that promoted bare lines to code blocks was a non-standard
  way of "detecting code": a sentence that merely contained a code-like
  token (an arrow, a `"key":` pair, a line starting with `git`/`class`
  …) became a whole-line code block – in Persian chat replies whole
  sentences were rendered as code. There is no reliable standard
  detector for unfenced text (highlight.js auto-detection was verified
  and mislabels short snippets in both directions), so the feature is
  removed.

### Fixed

- **Code blocks now follow the Markdown standard.** What renders as a
  code block is exactly what the agent's Markdown defines: fenced
  blocks (``` / ~~~) and 4-space-indented blocks, parsed by marked
  (CommonMark + GFM). Prose with embedded `inline code` is never
  reflowed into a block anymore, while real code blocks – including
  code with non-Latin (e.g. Persian) comments – render and highlight as
  before.

## [1.8.0] – 2026-12-09

### Added

- **Scheduled prompts.** Let the agent work later or on a schedule,
  built on OpenCode's experimental automations (server 2.4.x):
  - **Modal behind the clock in the header** (also
    `OpenCode Chat: Scheduled Prompts`): every schedule of the project
    with its status, a readable schedule ("Weekdays at 09:00", "Every
    2 hours", "Once · Tue 5 Jan, 09:30"), the prompt or command, next
    and last run with its outcome, the run count, the end date and the
    last output. Pause, resume, delete (with a second confirming press)
    and open the chat a schedule belongs to. Filter "This chat" /
    "Project".
  - **Run now:** a prompt goes to its chat the way a scheduled run
    sends it (to a subagent as an agent mention), a shell command runs
    in the chat's folder with its output in the chat; the view switches
    to that chat.
  - **Edit:** the form opens with the schedule's values; saving
    replaces it (the server cannot change one), in the same chat,
    paused if it was paused, with the old end kept if wanted. The run
    count starts again.
  - **Last output → message:** a command's output goes into the
    composer as a code block, to hand it to the agent ("fix this").
  - **Form:** a prompt (to this chat or to a subagent) or a shell
    command; once (date and time, quick picks), repeating (every N
    minutes/hours/days) or cron (presets for weekdays, daily, hourly,
    Mondays); optional end after 1/7/30 days; a time zone for one-shots
    and cron (the computer's by default). A live summary shows when and
    where it runs; server errors appear in the form. Prompts that run
    every 15 minutes or more often get a warning (every run is a model
    call: cost, rate limits). A note says that triggers on events (e.g.
    of an MCP server) can only be set up by the agent.
  - **Schedule…** in the send menu schedules the composer text.
  - **When the agent schedules something itself** (its
    `automation_create` tool), the chat shows a card with the name,
    when it runs, how long, and the prompt or command, plus a button
    to open the list; pausing, resuming and deleting by the agent show
    as a short row. The header and the list update right away.
  - **Notifications:** the extension looks for runs every minute and
    tells when one happened – with "Open chat" for a prompt, "Show
    output" for a command; quiet for a prompt whose chat is open here,
    failures always; a run that came late says so. Setting
    `opencodeChat.scheduleNotifications` (on by default).
  - **Badge on scheduled messages:** a message a schedule sent shows
    "Scheduled · name" (run number in the tooltip, yellow when it ran
    late); a click opens the list.
  - **Server started by VS Code:** the list and the form say that it
    stops with the window and that anything due meanwhile runs late at
    the next start.
  - The header clock counts this chat's active schedules (a dot when
    only other chats of the project have some).
  - Every schedule belongs to a chat (server rule); scheduling in an
    empty chat creates one, named after the schedule.
  - The list refreshes while the modal is open (the server sends no
    automation events) and is narrowed to the workspace's project (the
    server's directory filter does not filter).

## [1.7.2] – 2026-12-09

### Changed

- **Questions in the chat show what was asked and answered.** A
  `question` tool call used to appear as a collapsed tool row with the
  raw JSON input and the server's "User has answered your questions…"
  text. It is now an always-open card: each question with its header,
  all options (with descriptions) and the picked answer highlighted; a
  typed answer appears as "Your answer". The card shows whether the
  question is still waiting, answered or was not answered. Works live
  and for loaded history, right-to-left text included.

## [1.7.1] – 2026-12-09

### Fixed

- **Follow-up suggestions no longer loop between VS Code windows.**
  Several windows share one OpenCode server, and each saw the other
  windows' hidden suggestion sessions finish and answered them with a
  suggestion session of its own – an endless loop of model requests
  (hundreds per minute) that exhausted the provider's parallel-request
  limit even after the user stopped their chat. Suggestions now start
  only for a chat that a webview of the same window shows.

## [1.7.0] – 2026-12-07

### Added

- **Worktree chats on their own branch:** A worktree chat without an
  explicit branch now starts on a new branch with the worktree's name
  (created in the main checkout from the current commit; the server
  only accepts existing branches). Name == branch, so merging is a
  plain `git merge <name>`; the branch chip shows it from the first
  message. If git fails (no git, no repository, colliding name) the
  worktree starts detached as before.
- **Branch in the chat list:** The worktree badge on a session row now
  shows the branch the chat currently works on (`name · branch`),
  updated live when the agent switches branches.
- **Worktree modal:** "New chat in worktree" is now a small modal
  instead of an inline form in the chat list. It opens from a
  layers-plus icon in the header (next to the regular "new chat"
  button, only with a project), from the chat list, or from the
  command palette `OpenCode Chat: New Chat in Worktree` (active
  editor chat tab, otherwise the sidebar). Esc or a backdrop click
  closes it. The name field is prefilled with a generated name
  (`wt-YYYYMMDD-HHMM`, select-all on focus) – Create works with one
  Enter. Choosing a branch in the second field takes over the name
  while it still holds the default (`feature/x` → `feature-x`).

## [1.6.0] – 2026-12-07

### Added

- **Suggested next prompt:** After the agent's final answer, a short
  suggested follow-up is generated in a hidden scratch session (using the
  light-weight `title` agent) and shown as a styled placeholder in the
  composer – "↹ Run the test suite". Press **Tab** to fill the input as a
  draft, **Esc** or simply typing to dismiss it. The scratch session is
  deleted immediately and never appears in the session list.
  `opencodeChat.followUpSuggestionsModel` (`providerID/modelID`) optionally
  overrides the model; by default the session's own model is used. It can be
  switched off with `opencodeChat.followUpSuggestions: false`.

## [1.5.0] – 2026-12-04

### Added

- **Automatic code block detection:** Multi-line code sent without
  Markdown backticks is now detected and rendered as a real code block
  with its header, syntax highlighting and the copy / insert /
  open-in-file buttons. The language is guessed automatically (Python,
  JavaScript/TypeScript, JSON, Bash, SQL, …) and existing fenced
  blocks keep working exactly as before. Inline code snippets stay in
  the text and get a small copy button that appears on hover.
- **Reply / quote:** Every message gains a reply button, and selecting any
  part of the chat text shows a small floating reply button over the
  selection. Either way the quoted message (or the selected excerpt) is
  shown in a bar above the input and prepended to the next prompt as a
  Markdown blockquote, so the agent knows exactly which part you are
  talking about. The quote is cancelled with × or automatically cleared
  after sending.
- **Large pasted text as attachment:** Pasting text longer than 2000
  characters into the chat input no longer floods the box – it is
  attached as a text file (blob) instead, like pasted images or picked
  files. The agent receives the content via the temp file. Short text
  is still pasted into the input as before.
- **Markdown table toolbar:** Rendered tables now show two floating
  buttons in the corner on hover – copy the table as Markdown source
  and open it in a full-screen modal. Clicking anywhere on the table
  (except links) also opens the full-screen view, which closes via the
  × button, an Esc key press or clicking outside.
- **Automatic paragraph direction:** Chat content now aligns to the
  language of each paragraph itself. Persian, Arabic, Hebrew – and any
  other right-to-left language – render right-aligned; everything else
  stays left-aligned. Applies to messages, thinking blocks, lists,
  tables, task-list items, tool summaries, question cards and chat
  titles. Code blocks always remain left-to-right. The
  `opencodeChat.direction` setting still controls the interface chrome.

## [1.4.1] – 2026-12-03

### Changed

- The README and Marketplace page show every feature with fresh screenshots:
  worktrees, chat rules, providers, statistics, saved permissions and queued
  messages are new.
- The git branch now sits to the right of the context ring. In a worktree
  whose branch has the same name, only the worktree chip is shown, and in a
  narrow sidebar the branch name no longer shrinks down to its icon.

## [1.4.0] – 2026-12-03

### Added

- **Fork a chat:** On your message, **Fork from here** opens a new chat with
  the history before it and puts the message into the input – try a
  different wording without losing the original. On an answer, **Fork after
  this answer** continues in a new chat from that point.
- **Archive:** Chats can be archived from the chat list; the new
  **Archived** filter shows them and restores them.
- **Saved permissions:** Settings → **Permissions** lists the rules you
  allowed with "Always" in this project (grouped by shell, edit, …); remove
  one and OpenCode asks again.
- **Statistics:** Settings → **Statistics** shows chats, prompts, model
  steps, tokens, cost, active days, daily activity, tool calls with failures
  and models – for 7 days, 30 days or all time.
- **Export a chat:** The download button in the chat list saves a chat as
  the complete JSON transcript (default) or as readable Markdown.
- **Copy as plain text:** Every message – yours and the agent's – has two
  copy buttons: **Copy as Markdown** (the source, as before) and **Copy as
  plain text** (Markdown syntax removed; lists keep their bullets, tables
  become tab-separated, code stays verbatim).
- **Providers:** Settings → **Providers** signs in to model providers right
  in the chat: paste an API key, or sign in in the browser (OAuth – with a
  code field where the provider shows one); flows with extra questions open
  `opencode auth login` in a terminal. Stored sign-ins can be removed, and
  providers whose models are already available are marked. The model list
  refreshes on its own afterwards. Several keys per provider (e.g. work and
  private) get a name; **Use** switches between them.
- **Plan limits:** With an OpenCode account (Zen/Go), **Statistics** shows
  the short-term, weekly and monthly usage limits and spending budgets with
  their reset times.
- **Take back a waiting message:** A message sent while the agent is
  working shows **Waiting** / **Queued** until OpenCode picks it up; the ×
  next to it takes it back. Waiting messages survive a window reload.
- **Move a command to the background:** A running shell command shows
  **To background** – it keeps running as a background job and the agent
  continues right away.
- **Update notice:** When the server reports a newer OpenCode, a
  notification offers **Update** (runs `opencode upgrade` in a terminal and
  restarts the server once it is closed).
- **Chat rules:** Settings → **Chat rules** adds instructions that apply
  only to the open chat (e.g. "only write tests" or "don't touch the
  migrations") – without editing `AGENTS.md`. The agent follows them from
  its next step; edit or remove them at any time.
- **Chats in a git worktree:** **New chat in worktree** in the chat list
  creates a separate git worktree of the project (optionally on an existing
  branch) and starts a chat in it, so parallel agents don't overwrite each
  other's files. Such chats show a worktree badge in the list and a chip
  next to the input that opens the folder in a new window; the worktree can
  be removed from the list (with a second confirmation if it has
  uncommitted changes). The branch field suggests the repository's
  branches.
- **Git branch:** The current branch of the chat's folder shows next to the
  input and follows branch switches live.

### Changed

- Message actions (copy, rewind, edit, regenerate) moved from the header to
  the end of each message.
- Copy buttons (messages and code blocks) briefly show a check mark after a
  click.
- Session usage (tokens, cost) follows the server's running totals, so it
  also counts title generation and compaction.
- The MCP and Providers tabs refresh by themselves when a server connects,
  fails or a sign-in changes.

### Fixed

- The background agents window no longer rebuilds itself every second and on
  every shell or agent event: buttons stay clickable, focus no longer jumps
  to the close button, and loading spinners no longer restart. Management
  tabs skip background refreshes that bring nothing new.
- With OpenCode 2.4.x, the chat did not reload after compacting (the server
  renamed the event), and agent switches from other clients were not
  confirmed. Both event spellings are understood now; a failed compaction
  shows a hint.
- The chat list also showed chats archived elsewhere (e.g. in the desktop
  app).
- **Compacting is visible in the chat:** a "Compacting context…" divider with
  the summary streaming in, afterwards "Context compacted" with the
  collapsible summary – or the reason it failed (e.g. "Nothing to compact
  yet"). Before, the chat only showed "working" and nothing changed.

## [1.3.0] – 2026-12-02

### Added

- **Recommended MCP servers:** The MCP tab lists ready-to-add servers with a
  description and one-click **Add** (project or global): Playwright, Chrome
  DevTools, Context7, DeepWiki, Grep (GitHub code search), Microsoft Learn,
  Sequential Thinking, and with sign-in Sentry, Linear, Atlassian, Notion,
  Stripe and Vercel.
- **Show browser:** Browser servers (Playwright, Chrome DevTools) start
  without a window; **Show browser** / **Hide browser** in their row switches
  `--headless` in `opencode.json` and restarts the server.
- **Recommended skills:** The skills tab offers skills that ship with the
  extension – code-review, write-tests, debug, comment-discipline,
  commit-message, pr-description, refactor, explain-codebase,
  security-review, accessibility-review, performance, write-docs and
  dependency-update – installed with one click into the project or globally.
- **Recommended agents:** The agents tab offers ready-made subagents –
  reviewer, security-auditor and architect (read-only: `edit: deny`),
  test-writer, debugger, refactorer and docs-writer.

## [1.2.3] – 2026-12-02

### Changed

- README: all screenshots retaken from the current UI (the "Background
  tasks" image was missing), MCP servers shown, pinned prompt and the new
  troubleshooting steps documented. The screenshots can now be regenerated
  from `scripts/screenshots/`.

## [1.2.2] – 2026-12-02

### Added

- "Use another port" in the banner when the background service's port is
  taken by another program (e.g. under WSL by a Windows process): picks a
  free port, stores it with `opencode service set port` and starts the
  service again.

### Fixed

- When the background service fails to start, the error now shows the
  actual cause from the server's output instead of only "Server process
  exited with code 1" (full output in the "OpenCode Chat" log).

## [1.2.1] – 2026-12-02

### Fixed

- "OpenCode is too old" after upgrading: `opencode upgrade --major` and the v2
  installer put OpenCode 2 into `~/.opencode/bin` but leave the old 1.x
  binary (e.g. in `~/.local/bin`), which comes first on the PATH. The
  automatic search now checks all found CLIs and uses OpenCode 2; the log
  names the outdated one.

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

- Display name is now **OpenCode Agent Chat**; README and CHANGELOG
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

- Warning before enabling Bypass mode ("don't ask again" remembered).
- Warning when a password would be sent over unencrypted `http://` to a
  remote host.
- CI workflow (lint, typecheck, test, build).

### Changed

- File attachments are stored in a private temp directory per extension host
  and removed on deactivation.
- README notes that `opencodeChat.password` is stored in clear text.

## [1.0.1] – 2026-11-30

### Added

- PNG Marketplace icon.

### Fixed

- Selection attachments were rejected by the server on send.
- Creating a session without model and workspace failed with 400.

## [1.0.0] – 2026-11-30

### Changed

- First release on the VS Code Marketplace (`twos.vscode-opencode-chat`).

## [0.9.3] – 2026-11-27

### Changed

- Question card with one tab per question, progress, and sending only once
  everything is answered.

## [0.9.2] – 2026-11-27

### Fixed

- Mode menu opens directly above the mode pill.

## [0.9.1] – 2026-11-27

### Changed

- Attach button comes before the "/" button, which has a new icon.

## [0.9.0] – 2026-11-27

### Added

- Context ring gauge in the composer with a details tooltip.
- Compact session (summarize on the server) from the context tooltip.
- Session tokens and cost at the top of the chat.

### Fixed

- Compacting failed with "Expected object".
- Usage display only updated with the next prompt.

## [0.8.1] – 2026-11-27

### Added

- Plan mode can be chosen in an empty chat and applies to the next session.

### Fixed

- Leaving Plan mode did not update the UI until the next answer.
- Mode choice in an empty chat was discarded.

## [0.8.0] – 2026-11-27

### Added

- "/" button opens the command menu without typing.
- Active file and selection are attached automatically as chips; × dismisses
  them for the session.

## [0.7.0] – 2026-11-27

### Added

- Plan mode (read-only `plan` agent) in the mode menu.

## [0.6.0] – 2026-11-27

### Added

- Permission modes Ask, Auto (file edits approved) and Bypass (everything
  approved) per session.

### Removed

- The agent menu from 0.5.0.

## [0.5.1] – 2026-11-27

### Fixed

- Agent, model and command lists now reload when the server updates them.

## [0.5.0] – 2026-11-27

### Added

- Agent menu in the composer.

## [0.4.2] – 2026-11-27

### Fixed

- Model menu could not be scrolled while hovering.

## [0.4.1] – 2026-11-27

### Fixed

- Model menu highlight follows the mouse and stays in view.

## [0.4.0] – 2026-11-27

### Added

- Model picker with descriptions, server default entry and a thinking-level
  slider.

## [0.3.0] – 2026-11-27

### Added

- UI in English or German, following the VS Code display language.

### Changed

- Dates and numbers follow the UI language; text direction stays independent.

## [0.2.19] – 2026-11-26

### Added

- Settings menu (gear) with restart server, reconnect and change password.

## [0.2.18] – 2026-11-26

### Fixed

- Chat list closes after selecting a chat.

## [0.2.17] – 2026-11-26

### Added

- Chat tabs in the side panel, restored after a window reload.

## [0.2.16] – 2026-11-26

### Changed

- Chat icon moves to the editor title bar and opens the chat in the
  secondary side bar.

## [0.2.15] – 2026-11-26

### Changed

- "+" opens a new chat in its own editor tab.

## [0.2.14] – 2026-11-25

### Added

- Editor chat tabs survive a window reload.

### Fixed

- Restored chat tabs stayed empty or broken.

## [0.2.13] – 2026-11-25

### Fixed

- Question cards on server 2.3.2 (forms API), which left sessions "working"
  for hours.

## [0.2.12] – 2026-11-25

### Fixed

- Pending questions and permissions are reloaded when opening a session and
  when a session stays busy without a card.
- Invalid question events no longer drop the card.

## [0.2.11] – 2026-11-25

### Added

- `opencodeChat.password` setting and "Set password" buttons.

### Fixed

- Server did not restart after a password change.

## [0.2.10] – 2026-11-24

### Added

- "Restart Local Server" command and header button.

## [0.2.9] – 2026-11-24

### Fixed

- Pasted images appear in your own message.
- Attachments were re-sent with an empty Enter.

### Changed

- `opencodeChat.includeWorkspace` is off by default.

## [0.2.8] – 2026-11-18

### Fixed

- Webview crashed on startup and stayed at "Connecting…".

## [0.2.7] – 2026-11-18

### Added

- "OpenCode Chat" diagnostics channel and "Output Diagnostics" command.

## [0.2.6] – 2026-11-18

### Fixed

- Chat list updates live when sessions are created or deleted.

## [0.2.5] – 2026-11-18

### Fixed

- Reconnects until a slowly starting server is up.

## [0.2.4] – 2026-11-18

### Fixed

- Replies and streaming were not shown with opencode 2.3.0.
- Busy status stuck after errors.

## [0.2.3] – 2026-11-18

### Fixed

- Prompts were rejected by the server ("Missing key text").

## [0.2.2] – 2026-11-18

### Added

- No manual password needed: the server's generated password is picked up.
- Changing the password restarts the server.

## [0.2.1] – 2026-11-18

### Fixed

- Server start when `opencode` is only on the shell's PATH; new setting
  `opencodeChat.serverCommand`.

## [0.2.0] – 2026-11-18

### Added

- Start and stop a local server from the extension, with auto-start.

## [0.1.0] – 2026-11-17

### Added

- Initial release: chat in the sidebar and editor tabs with Markdown and
  streaming, sessions, context attachments, model selection, permission and
  question cards, tool activity, reconnecting event stream, RTL support.
