# Agent Office in five minutes

Agent Office is a local dashboard for a single Linux user. It reads existing Codex, Antigravity and Gemini CLI sessions, displays a pixel-art room per project, and shows activity, public conversation text and recorded token usage. The browser interface is in Simplified Chinese. The app includes its own art, icons and fonts.

## Run

Use a regular Linux account and Python 3.10 or newer. No npm install is needed to run the server.

```bash
git clone https://github.com/AnChiLv/agent-office.git
cd agent-office
./office
```

Open [the office](http://127.0.0.1:8787/#office). On a remote server, forward port 8787 over SSH using the same account. Run this locally, with your own SSH host in place of `my-server`.

```bash
ssh -N -L 127.0.0.1:8787:127.0.0.1:8787 my-server
```

The launcher uses a transient systemd user service when available. Use `./office status` or `./office stop` to manage it. For foreground use on another local port, run `./office serve --port 8877`.

## Enable task input

Sending is off by default. Register existing directories that you own and trust. Use the original project name shown in the task list. Replace these examples with your own names and paths.

```bash
./office workspace Atlas "$HOME/projects/star-map" --primary --writable
./office workspace Album "$HOME/projects/album" --primary
./office workspace Guide "$HOME/projects/guide"
./office restart
```

Registered primary projects with sessions appear on the first floor. Other projects are grouped under `其他`. Without matching primary projects, rooms are displayed side by side. Newly registered empty folders can receive tasks via `新任务` at the top.

Sign in to Codex CLI or Antigravity CLI directly on the server. Sending uses your existing model account and may incur charges. Codex offers the speed and effort levels advertised in its local cache. Resumed Codex threads retain their service tier. The Gemini role uses Antigravity's advertised Gemini models. Legacy Gemini CLI sessions are read-only in this app.

## Find your way around

| UI | Action |
| --- | --- |
| 办公室 | Click characters for task details, room signs for team members, and the mailbox for issues |
| 全部任务 | Search and filter the task list |
| 用量统计 | View cumulative token usage by client and project |
| 新任务 | Choose a workspace, client, model, speed, effort and access mode |
| 完整对话与继续任务 | Read or export the public conversation and resume eligible main threads |
| 最近网页任务 | Reopen a web run after closing the window or reloading the browser |
| 停止本轮 | Interrupt the selected web run after confirmation |

Project editing must be enabled at registration and explicitly selected each turn. Voice dictation is for Mandarin and only fills the current draft. Browser support varies. The app requests separate consent before using a potentially networked speech service.

Keep the port private. Restarting or stopping the service interrupts its own web runs. Do not share session screenshots, login output or the private files under `~/.local/state/agent-office/`. The repository includes only synthetic examples. See [security notes](../SECURITY.md) and the [main guide](../README.md).
