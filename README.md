# OpenCode Local Chat

Chat with your local [OpenCode](https://opencode.ai) agent right inside VS Code –
streaming answers, sessions, skills, MCP tools, subagents and rewind.

> **Deutsch:** [README.de.md](README.de.md)

![Chat in the VS Code sidebar](media/screenshots/chat.png)

## Install

1. **Install OpenCode** (once) and sign in to a provider. On Linux, macOS
   and WSL:
   ```bash
   curl -fsSL https://opencode.ai/install | bash
   opencode auth login
   ```
   On Windows, follow the [OpenCode install guide](https://opencode.ai/docs).
   `opencode --version` must show **2.x** (the npm package `opencode-ai` is
   still 1.x).
2. **Install the extension:** search for **OpenCode Local Chat** in the
   Extensions view, or run `ext install twos.vscode-opencode-chat`.

That's it. Open the chat with the icon in the editor title bar or
`Ctrl+Alt+C` (`Cmd+Alt+C`). The extension starts `opencode serve` for you
(bound to `127.0.0.1`) and handles the server password automatically.

> Works on **Windows, Linux and WSL**. With WSL, open your folder via the
> WSL extension – the chat then runs where OpenCode is installed. Windows
> folder but OpenCode only in WSL? Set `opencodeChat.serverCommand` to
> `wsl.exe -e ~/.opencode/bin/opencode` (absolute path inside WSL).

## What you get

- **Chat** in the sidebar or as an editor tab – Markdown, highlighted code
  with copy / insert / open, stop, regenerate, edit and resend.
- **Context** – the active file and selection are attached automatically;
  add any file with the paperclip. A ring shows how full the model's
  context is, with one-click **compact session**.
- **Sessions** – the same sessions as OpenCode itself: search, rename,
  delete; filtered to the current project or all projects.
- **Permissions & questions** – approve tool use once / always / never,
  or let _Auto_ approve file edits.
- **Rewind** – roll files back to any earlier message and continue from
  there. Undo or confirm with one click.
- **Subagents & tasks** – live cards for subagents (open or stop them) and
  the agent's to-do list as a checklist.
- **Skills** – every skill OpenCode knows (including `~/.claude/skills`)
  sits in the `/` menu; create your own from a template or let the agent
  write it.
- **Agents** – switch the primary agent, `@`-mention subagents, create
  custom agents.
- **MCP servers** – add Playwright, Context7 or any server, see its live
  status, connect, disable or remove it. Saved to `opencode.json`.
- **Comfort** – English and German UI, first-class right-to-left layout,
  full keyboard control, your VS Code theme.

| Subagents                                                       | Rewind                                      |
| --------------------------------------------------------------- | ------------------------------------------- |
| ![Subagent cards](media/screenshots/subagents.png)              | ![Rewind bar](media/screenshots/rewind.png) |
| **Skills in the `/` menu**                                      | **Agents & MCP** (settings menu ⚙)          |
| ![Skills in the slash menu](media/screenshots/slash-skills.png) | ![Agents tab](media/screenshots/agents.png) |

## Settings

Most people need none of these.

| Setting                         | Default                 | What it does                                                                            |
| ------------------------------- | ----------------------- | --------------------------------------------------------------------------------------- |
| `opencodeChat.serverUrl`        | `http://127.0.0.1:4096` | Address of the OpenCode server                                                          |
| `opencodeChat.autoStartServer`  | `true`                  | Start a local server automatically when none is running                                 |
| `opencodeChat.serverCommand`    | `opencode`              | Command used to start it – name, absolute path or a command line such as `wsl.exe -e …` |
| `opencodeChat.defaultModel`     | _(empty)_               | Default model as `providerID/modelID`; empty = server default                           |
| `opencodeChat.requestTimeout`   | `30000`                 | Timeout (ms) for non-streaming requests                                                 |
| `opencodeChat.includeWorkspace` | `false`                 | Also send the workspace folder name and path                                            |
| `opencodeChat.direction`        | `auto`                  | Text direction: `auto`, `ltr` or `rtl`                                                  |
| `opencodeChat.password`         | _(empty)_               | Fixed server password – prefer the **Set server password** command (stored encrypted)   |

**Own server?** Start it yourself with `OPENCODE_SERVER_PASSWORD=… opencode serve --port 4096`
and enter the same password via **OpenCode Chat: Set server password**.

## Commands

`Ctrl+Alt+C` open chat · `Ctrl+Alt+N` new chat · `Esc` stop the answer.
Everything else is in the Command Palette under **OpenCode Chat:** – open in
editor, start / restart / stop server, set password, rebuild connection,
print diagnostics, manage skills, manage MCP servers.

## Troubleshooting

| Problem                                  | Fix                                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| "Server not reachable"                   | Run **Start local server**; check `opencodeChat.serverUrl`.                                                     |
| "Could not start the OpenCode server"    | `opencode` is not on the PATH of VS Code – set `opencodeChat.serverCommand` to e.g. `~/.opencode/bin/opencode`. |
| "Wrong server password"                  | Use **Set server password** (the local server restarts by itself).                                              |
| Changed `opencode.json`, nothing happens | **Restart local server** (gear menu in the chat).                                                               |
| Anything else                            | **Print diagnostics** and check the _OpenCode Chat_ output channel.                                             |

Deleting and renaming sessions need OpenCode server 2.3.2 or newer.

## Development

```bash
npm install
npm run build      # dist/extension.js + dist/webview.js
npm test           # unit + integration tests (mock server, no provider calls)
npm run lint && npm run typecheck
npm run package    # build the .vsix and install it locally
```

## License

MIT · Not affiliated with the OpenCode project. The OpenCode logo in the
icon belongs to its owners.
