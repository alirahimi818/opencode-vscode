# OpenCode Agent Chat

A VS Code chat for [OpenCode](https://opencode.ai): streaming answers,
subagents and background work, parallel chats in their own git worktrees, MCP
tools and skills, every change as a diff – and rewind when needed. Sign in to
any provider OpenCode supports (Claude, GPT, Gemini, local models via Ollama or
LiteLLM, …) right in the chat. Sets OpenCode up for you on Windows, WSL, Linux
and macOS.

This is an independent project, not made by the OpenCode team. I build it
because I use OpenCode every day and wanted a proper chat for it in VS Code.

> **Deutsch:** [README.de.md](README.de.md)

<img src="media/screenshots/chat.png" alt="Chat in the VS Code sidebar" width="460">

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

### Chat that shows its work

Streaming answers with Markdown and highlighted code (copy, insert at the
cursor, open as a file). Every tool call is a row you can open – each edit
shows its own coloured diff. The agent's to-do list appears as a checklist,
and the line above the input tells you what is still running.

- The **active file and selection** are attached automatically; add more files
  with the paperclip. A ring shows how full the model's context is, with
  one-click **compact session**.
- **Copy** any message as Markdown or plain text, **regenerate** an answer,
  **edit and resend** your prompt, or **fork** the chat from any message to try
  another direction.
- Your **git branch** sits next to the context ring and follows branch
  switches live.

<img src="media/screenshots/tool-diff.png" alt="Diff of an edit, right in the chat" width="460">

### Work in parallel

- **Subagents** get live cards with their real status – running, finished,
  failed or stopped, also after a reload. Open their chat or stop them.
- **Background work** – subagents (also nested) and shell jobs keep running
  after the main answer; the list shows them with their runtime, lets you stop
  or continue them, and a long shell command can be sent **to background**
  while it runs.
- **Git worktrees** – start a chat in its own copy of the project on its own
  branch (a new branch with the worktree's name, or an existing one). Several
  agents can work at the same time without overwriting each other's files; the
  worktree chip opens the folder in a new window.
- **Scheduled prompts** – let the agent work later or on a schedule: once at a
  time, every N minutes/hours/days, or on a cron (weekdays at 9:00, …), in the
  current chat or as a subagent; a shell command works too. The clock in the
  header lists every schedule of the project with its next and last run, the
  outcome and output, and pauses, resumes or deletes it. **Schedule…** in the
  send menu schedules what you just typed. **Run now** tries one out,
  **Edit** changes it, and you get a notification when one has run (messages a
  schedule sent carry a "Scheduled" badge). Ask the agent ("every weekday at 9,
  run the tests") and it schedules it itself – the chat shows a card with when
  and what. (Uses OpenCode's experimental automations.)

| Subagents                                                         | Background tasks                                      |
| ----------------------------------------------------------------- | ----------------------------------------------------- |
| ![Subagent cards](media/screenshots/subagents.png)                | ![Background tasks](media/screenshots/background.png) |
| **New chat in a worktree**                                        | **A chat working in its worktree**                    |
| ![Worktree chats](media/screenshots/sessions.png)                 | ![Worktree chip](media/screenshots/worktree.png)      |
| **Scheduled prompts**                                             | **Schedule from the send menu**                       |
| ![Scheduled prompts](media/screenshots/schedules.png)             | ![Schedule form](media/screenshots/schedule-form.png) |
| **The agent schedules it itself**                                 |                                                       |
| ![Agent schedules a prompt](media/screenshots/schedule-agent.png) |                                                       |

### Steer it while it works

Type while the agent is busy: **Send now** steers the running work, **Queue**
(`Alt+Enter`) waits until it is done, **Stop and send** interrupts first
(right-click the Send button). A message that has not reached the agent yet
shows _Queued_ – the × takes it back. The same button stops the answer when the
input is empty.

<img src="media/screenshots/queue.png" alt="Queued message and send options" width="460">

### Review and undo

- **Changes** – every file the chat has changed, with +/− counts; one click
  opens VS Code's diff editor (before this chat ↔ now).
- **Rewind** – roll files back to any earlier message and continue from there.
  Undo or confirm with one click.
- **Permissions** – _Ask_ (file changes and shell commands need your OK),
  _Auto_ (file changes allowed) or _Bypass_, applied as OpenCode server rules,
  also to subagents. Requests from background agents show up in the main chat.

| Changes in this chat                            | Rewind                                      |
| ----------------------------------------------- | ------------------------------------------- |
| ![Changes panel](media/screenshots/changes.png) | ![Rewind bar](media/screenshots/rewind.png) |

### Make it yours

All of this lives in the settings menu (⚙) of the chat.

- **Skills** – every skill OpenCode knows (including `~/.claude/skills`) sits in
  the `/` menu. Install ready-made ones with one click (code review, tests,
  debugging, commit messages, PR descriptions, refactoring, security and
  accessibility review, performance, docs, …), create your own from a template
  or let the agent write it.
- **Agents** – switch the primary agent, `@`-mention subagents, create custom
  agents or install ready-made ones (reviewer, security auditor and architect –
  all read-only –, test writer, debugger, refactorer, docs writer).
- **MCP servers** – add recommended servers with one click (Playwright, Chrome
  DevTools, Context7, DeepWiki, GitHub code search, Microsoft Learn, Sequential
  Thinking; with sign-in: Sentry, Linear, Atlassian, Notion, Stripe, Vercel) or
  any other. See their live status, connect, disable or remove them; browser
  servers run without a window until you click **Show browser**.
- **Chat rules** – instructions for one chat only ("write a failing test first",
  "don't touch the migrations") without editing `AGENTS.md`. The agent follows
  them from its next step.

| Skills in the `/` menu                                          | Recommended skills                          |
| --------------------------------------------------------------- | ------------------------------------------- |
| ![Skills in the slash menu](media/screenshots/slash-skills.png) | ![Skills tab](media/screenshots/skills.png) |
| **Agents**                                                      | **MCP servers**                             |
| ![Agents tab](media/screenshots/agents.png)                     | ![MCP servers](media/screenshots/mcp.png)   |
| **Chat rules**                                                  |                                             |
| ![Chat rules](media/screenshots/rules.png)                      |                                             |

### Models, sign-in and usage

- **Providers** – sign in to model providers right in the chat: paste an API
  key or sign in in the browser (Claude Pro/Max, ChatGPT Plus/Pro, …). Keep
  several keys per provider (e.g. work and private) and switch with **Use**.
- **Statistics** – chats, prompts, tokens, cost, daily activity, tool
  reliability and models over 7 days, 30 days or all time. With an OpenCode
  account, also your plan limits and when they reset.
- **Saved permissions** – everything you allowed with _Always_ in this project;
  remove a rule and OpenCode asks again.
- Works with any model OpenCode supports – Claude, GPT, Gemini, Qwen, local
  models via Ollama or LiteLLM. When the server reports a newer OpenCode, one
  click updates it.

| Providers                                               | Statistics and plan limits                 |
| ------------------------------------------------------- | ------------------------------------------ |
| ![Providers tab](media/screenshots/providers.png)       | ![Statistics](media/screenshots/stats.png) |
| **Saved permissions**                                   |                                            |
| ![Saved permissions](media/screenshots/permissions.png) |                                            |

### Sessions and comfort

- The **same sessions as OpenCode itself**: search, rename, archive, export
  (complete JSON transcript or Markdown), delete; filtered to this project, all
  projects or the archive.
- The prompt being worked on stays **pinned** at the top while you scroll;
  **find in chat** (`Ctrl+F`); unsent drafts kept per chat; `↑`/`↓` prompt
  history; fast even with very long chats.
- **Suggested next prompt** – after the final answer a suggested follow-up
  appears as a placeholder in the composer; **Tab** fills it in as a draft,
  **Esc** or typing dismisses it (can be switched off via
  `opencodeChat.followUpSuggestions`).
- English and German UI, first-class **right-to-left** layout (Persian,
  Arabic), your VS Code theme.
- **First-run setup** – OpenCode missing, too old or without a model? The chat
  says so and fixes it with one click.

| Find in chat (`Ctrl+F`)                     | First-run setup                              |
| ------------------------------------------- | -------------------------------------------- |
| ![Search bar](media/screenshots/search.png) | ![Setup banner](media/screenshots/setup.png) |

## Settings

Most people need none of these.

| Setting                                 | Default    | What it does                                                                                                                                                             |
| --------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `opencodeChat.serverUrl`                | _(unset)_  | Address of the OpenCode server. Unset = automatic (detect or start the OpenCode background service); an explicitly set value always wins                                 |
| `opencodeChat.autoStartServer`          | `true`     | Start OpenCode automatically when it is not reachable (background service, or a local server for an explicit localhost address)                                          |
| `opencodeChat.serverCommand`            | `opencode` | OpenCode program – found automatically; or an absolute path or a command line such as `wsl.exe -e …`                                                                     |
| `opencodeChat.defaultModel`             | _(empty)_  | Default model as `providerID/modelID`; empty = server default                                                                                                            |
| `opencodeChat.requestTimeout`           | `30000`    | Timeout (ms) for non-streaming requests                                                                                                                                  |
| `opencodeChat.includeWorkspace`         | `false`    | Also send the workspace folder name and path                                                                                                                             |
| `opencodeChat.direction`                | `auto`     | Text direction: `auto`, `ltr` or `rtl`                                                                                                                                   |
| `opencodeChat.password`                 | _(empty)_  | Fixed server password for your own server (beats the stored one; a detected service always uses its own) – prefer the **Set server password** command (stored encrypted) |
| `opencodeChat.followUpSuggestions`      | `true`     | Suggest a next prompt after the final answer (composer placeholder, **Tab** fills it in as a draft)                                                                      |
| `opencodeChat.followUpSuggestionsModel` | _(empty)_  | Model for the suggestion as `providerID/modelID`; empty = the session's model                                                                                            |
| `opencodeChat.scheduleNotifications`    | `true`     | Notify when a scheduled prompt or command has run (failures always; quiet for a prompt whose chat is open)                                                               |

**Own server?** Start it yourself with `OPENCODE_SERVER_PASSWORD=… opencode serve --port 4096`
and enter the same password via **OpenCode Chat: Set server password**.

## Commands

`Ctrl+Alt+C` open chat · `Ctrl+Alt+N` new chat · `Ctrl+F` find in chat ·
`↑`/`↓` (cursor at the start/end of the input) earlier prompts · `Alt+Enter`
queue a message while the agent works (right-click Send for all options) ·
`Esc` stop the answer. Unsent text is kept per chat, also across reloads.
Everything else is in the Command Palette under **OpenCode Chat:** – open in
editor, find in chat, background tasks, scheduled prompts, check setup, start / restart / stop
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
