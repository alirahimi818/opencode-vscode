# OpenCode Agent Chat

A VS Code chat for [OpenCode](https://opencode.ai): chat with streaming
answers, let subagents work in the background, use MCP tools and skills, review
every change as a diff and rewind when needed. Works with any model OpenCode
supports (Claude, GPT, local LLMs via Ollama or LiteLLM, …) – on Windows, WSL,
Linux and macOS.

This is an independent project, not made by the OpenCode team. I build it
because I use OpenCode every day and wanted a proper chat for it in VS Code.

> **Deutsch:** [README.de.md](README.de.md)

![Chat in the VS Code sidebar](media/screenshots/chat.png)

## Install

1. **Install the extension:** search for **OpenCode Agent Chat** in the
   Extensions view, or run `ext install twos.vscode-opencode-chat`.
2. **Open the chat** with the icon in the editor title bar or `Ctrl+Alt+C`
   (`Cmd+Alt+C`).

That's it – the extension sets itself up in the environment it runs in
(Windows, Linux, macOS or WSL):

- **OpenCode found** (also outside the PATH, e.g. `~/.opencode/bin` or the
  desktop app): the extension starts the official OpenCode background service
  (`opencode service start`) and connects. An already running service (e.g.
  from the desktop app) is used directly. The service is shared by all VS Code
  windows and survives window reloads – no stray server processes, no password
  to manage.
- **OpenCode missing:** the chat shows **Install OpenCode** (runs the official
  installer in a terminal and connects as soon as it is done), **Choose
  program…** and the download page.
- **OpenCode 1.x:** **Update OpenCode**. **No AI model available:** **Connect
  provider** (runs `opencode auth login` in a terminal).

Prefer to install OpenCode yourself? Linux, macOS, WSL:
`curl -fsSL https://opencode.ai/v2/install | bash` · Windows:
`npm install -g @opencode/cli` or the [desktop app](https://opencode.ai/download)
(the **Install OpenCode** button on Windows needs neither npm nor Node – it
downloads `opencode.exe` to `%USERPROFILE%\.opencode\bin`).
`opencode --version` must show **2.x** – `opencode.ai/install` and the npm
package `opencode-ai` still install 1.x.

> Works on **Windows, Linux and WSL**. With WSL, open your folder via the
> WSL extension – the chat then runs where OpenCode is installed. Windows
> folder but OpenCode only in WSL? Set `opencodeChat.serverCommand` to
> `wsl.exe -e ~/.opencode/bin/opencode` (absolute path inside WSL).

## What you get

- **Chat** in the sidebar or as an editor tab – Markdown, highlighted code
  with copy / insert / open, copy any message as Markdown or plain text,
  stop, regenerate, edit and resend.
- **Context** – the active file and selection are attached automatically;
  add any file with the paperclip. A ring shows how full the model's
  context is, with one-click **compact session**.
- **Sessions** – the same sessions as OpenCode itself: search, rename,
  archive, export (complete JSON transcript or Markdown), delete; filtered
  to the current project, all projects or the archive. **Fork** a chat from any
  message to try another direction.
- **Worktrees** – start a chat in its own git worktree of the project
  (optionally on an existing branch), so parallel agents don't overwrite
  each other's files; open the worktree folder or remove it from the chat
  list. The current git branch shows next to the input.
- **Chat rules** – instructions for one chat only ("only write tests",
  "don't touch the migrations"), set in the settings menu, without editing
  `AGENTS.md`.
- **Permissions & questions** – _Ask_ (file changes and shell commands need
  your OK), _Auto_ (file changes allowed) or _Bypass_ – applied as OpenCode
  server rules, also to subagents. Requests from background agents show up in
  the main chat. **Permissions** in the settings menu lists everything you
  allowed with _Always_ in this project – remove a rule and OpenCode asks
  again.
- **Statistics** – chats, prompts, tokens, cost, daily activity, tool
  reliability and models over 7 days, 30 days or all time.
- **Providers** – sign in to model providers from the settings menu: paste
  an API key or sign in in the browser; switch between several keys or
  remove them. With an OpenCode account, **Statistics** also shows the plan
  limits. When the
  server reports a newer OpenCode, one click updates it.
- **Send while it works** – type while the agent is busy: _Send now_ steers
  the running work, _Queue_ (`Alt+Enter`) waits until it is done, _Stop and
  send_ interrupts first (right-click the Send button). The same button stops
  the answer when the input is empty. A message that has not reached the
  agent yet shows _Waiting_ / _Queued_ – the × takes it back.
- **Changes** – every file a chat has changed, with +/− counts; one click
  opens VS Code's diff editor (before this chat ↔ now). Each edit in the chat
  shows its own coloured diff too.
- **Rewind** – roll files back to any earlier message and continue from
  there. Undo or confirm with one click.
- **Background work** – the line above the input shows what is still
  running in the background (subagents, also nested, and shell jobs – also
  after the main answer ended), interrupted agents, requests waiting for your
  approval and the task progress. Click to open the list; stop or continue
  agents from there (also via **OpenCode Chat: Background Tasks**). A long
  shell command can be sent **to background** while it runs – the agent
  continues right away.
- **Subagents & tasks** – live cards for subagents with their real status
  (running, finished, failed, stopped – also after a reload); open or stop
  them. The agent's to-do list shows as a checklist; turn it on or off in the
  settings menu (⚙ → _Agent task list_).
- **Skills** – every skill OpenCode knows (including `~/.claude/skills`)
  sits in the `/` menu. Install ready-made ones with one click (code review, tests, debugging,
  comment discipline, commit messages, PR descriptions, refactoring, codebase
  tour, security and accessibility review, performance, docs, dependency
  updates), create your own from a template or let the agent
  write it.
- **Agents** – switch the primary agent, `@`-mention subagents, create
  custom agents or install ready-made ones (reviewer, security auditor and
  architect – all read-only –, test writer, debugger, refactorer, docs writer).
- **MCP servers** – add recommended servers with one click (Playwright,
  Chrome DevTools, Context7, DeepWiki, GitHub code search, Microsoft Learn,
  Sequential Thinking; with sign-in: Sentry, Linear, Atlassian, Notion,
  Stripe, Vercel) or any other, see their live status, connect,
  disable or remove them. Browser servers run without a window; **Show
  browser** switches. Saved to `opencode.json`.
- **Comfort** – the prompt being worked on stays pinned at the top while you
  scroll (click it to jump back), find in chat (`Ctrl+F`), unsent drafts kept per chat,
  `↑`/`↓` prompt history, fast even with very long chats, English and German
  UI, first-class right-to-left layout, your VS Code theme.

| Subagents                                                       | Rewind                                        |
| --------------------------------------------------------------- | --------------------------------------------- |
| ![Subagent cards](media/screenshots/subagents.png)              | ![Rewind bar](media/screenshots/rewind.png)   |
| **Skills in the `/` menu**                                      | **Recommended skills** (settings menu ⚙)      |
| ![Skills in the slash menu](media/screenshots/slash-skills.png) | ![Skills tab](media/screenshots/skills.png)   |
| **Recommended MCP servers**                                     | **Agents**                                    |
| ![MCP servers](media/screenshots/mcp.png)                       | ![Agents tab](media/screenshots/agents.png)   |
| **Changes in this chat**                                        | **Diff of each edit**                         |
| ![Changes panel](media/screenshots/changes.png)                 | ![Edit diff](media/screenshots/tool-diff.png) |
| **Find in chat** (`Ctrl+F`)                                     | **First-run setup**                           |
| ![Search bar](media/screenshots/search.png)                     | ![Setup banner](media/screenshots/setup.png)  |
| **Background tasks**                                            |                                               |
| ![Background tasks](media/screenshots/background.png)           |                                               |

## Settings

Most people need none of these.

| Setting                         | Default    | What it does                                                                                                                                                             |
| ------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `opencodeChat.serverUrl`        | _(unset)_  | Address of the OpenCode server. Unset = automatic (detect or start the OpenCode background service); an explicitly set value always wins                                 |
| `opencodeChat.autoStartServer`  | `true`     | Start OpenCode automatically when it is not reachable (background service, or a local server for an explicit localhost address)                                          |
| `opencodeChat.serverCommand`    | `opencode` | OpenCode program – found automatically; or an absolute path or a command line such as `wsl.exe -e …`                                                                     |
| `opencodeChat.defaultModel`     | _(empty)_  | Default model as `providerID/modelID`; empty = server default                                                                                                            |
| `opencodeChat.requestTimeout`   | `30000`    | Timeout (ms) for non-streaming requests                                                                                                                                  |
| `opencodeChat.includeWorkspace` | `false`    | Also send the workspace folder name and path                                                                                                                             |
| `opencodeChat.direction`        | `auto`     | Text direction: `auto`, `ltr` or `rtl`                                                                                                                                   |
| `opencodeChat.password`         | _(empty)_  | Fixed server password for your own server (beats the stored one; a detected service always uses its own) – prefer the **Set server password** command (stored encrypted) |

**Own server?** Start it yourself with `OPENCODE_SERVER_PASSWORD=… opencode serve --port 4096`
and enter the same password via **OpenCode Chat: Set server password**.

## Commands

`Ctrl+Alt+C` open chat · `Ctrl+Alt+N` new chat · `Ctrl+F` find in chat ·
`↑`/`↓` (cursor at the start/end of the input) earlier prompts · `Alt+Enter`
queue a message while the agent works (right-click Send for all options) ·
`Esc` stop the answer. Unsent text is kept per chat, also across reloads.
Everything else is in the Command Palette under **OpenCode Chat:** – open in
editor, find in chat, background tasks, check setup, start / restart / stop
server, set password, set server address, rebuild connection, print
diagnostics, manage skills, manage MCP servers.

## Troubleshooting

| Problem                                     | Fix                                                                                                                                                                                                |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Server not reachable"                      | Run **Check setup** – it finds OpenCode, starts the background service or tells you what is missing (with a button to fix it). Remote server? **Set server address** (also in the offline banner). |
| "OpenCode is not installed"                 | **Install OpenCode** in the banner, or **Choose program…** if it lives somewhere unusual.                                                                                                          |
| "OpenCode is too old" after upgrading       | Fixed in 1.2.1: OpenCode 2 in `~/.opencode/bin` is used even if an old 1.x binary comes first on the PATH. Reload the window after upgrading.                                                      |
| "Port … is already used by another program" | Click **Use another port** in the banner – it picks a free port (`opencode service set port`) and starts the service again.                                                                        |
| "Wrong server password"                     | Use **Set server password** (the local server restarts by itself).                                                                                                                                 |
| Changed `opencode.json`, nothing happens    | **Restart local server** (gear menu in the chat).                                                                                                                                                  |
| Anything else                               | **Print diagnostics** and check the _OpenCode Chat_ output channel.                                                                                                                                |

Deleting and renaming sessions need OpenCode server 2.3.2 or newer.

## Development

```bash
npm install
npm run build      # dist/extension.js + dist/webview.js
npm test           # unit + integration tests (mock server, no provider calls)
npm run lint && npm run typecheck
npm run package    # build the .vsix and install it locally
```

The README screenshots come from `scripts/screenshots/`: the real webview
bundle with sample data, rendered by Playwright (see the comments in
`scenes.js` and `capture.js`).

## License

MIT · Not affiliated with the OpenCode project. The OpenCode logo in the
icon belongs to its owners.
