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

Sign in to Codex CLI or Antigravity CLI directly on the server. Sending uses your existing model account and may incur charges. Codex offers the speed and effort levels advertised in its local cache. Interactive Codex runs can inherit or override the speed for the next turn. Older clients inherit the existing tier. The Gemini role uses Antigravity's advertised Gemini models. Legacy Gemini CLI sessions are read-only in this app.

## Find your way around

| UI | Action |
| --- | --- |
| 办公室 | Click characters for task details, room signs for team members, and the mailbox for issues |
| 布置首页 | Drag up to three projects and three separate main-task shortcuts into place. Use 保存首页 to keep them for this account. Remaining projects stay in 其他 |
| 全部任务 | Search and filter the task list |
| 用量统计 | View cumulative token usage by client and project |
| 新任务 | Choose a workspace, client, model, speed, effort and access mode |
| 完整对话与继续任务 | Read or export the public conversation and resume eligible main threads |
| 旁问 | Send `/btw What is the biggest risk?` for a separate read-only answer. Choose 接着问 to follow up. Closing the panel leaves both jobs running |
| AI 汇报 | Send `/report` or `/report project` for a model briefing. Both reports and side questions use your account quota. 核对依据 shows excerpts supplied to the model |
| 本地汇报 | Summarize the current turn locally without using a model. Pick a metric, compare values, open the original text or switch to 整个项目 for project status |
| 最近网页任务 | Reopen a web run after closing the window or reloading the browser |
| 引导当前轮 | Add context to the current Codex turn. Compatible web runs accept pasted images. A loaded IDE turn keeps its existing permissions |
| 现在引导 | Send one queued text message to the active Codex turn after checking its current access settings. A matching receipt removes that entry from the queue |
| 排到下一轮 | Queue a text follow-up for a web task. Reorder, edit or withdraw messages in 待发送. Stopping or failure pauses delivery |
| 补到原对话 | If the original Codex turn has no input connection, queue a continuation in that same conversation once the verified turn succeeds |
| 现在提问 | Ask a question immediately in a separate read-only fork of the saved context. 返回原对话 takes you back without interrupting the original task |
| 展开最近回复 | Read the latest reply and enlarge local project images referenced by the assistant. External links remain text |
| 任务备注 | Save a searchable local note without sending it to a model |
| 回答问题 | Answer a non-secret request from a web Codex task |
| 停止本轮 | Interrupt the selected web run after confirmation |

Project editing must be enabled at registration and explicitly selected each turn. Voice dictation is for Mandarin and only fills the current draft. Browser support varies. The app requests separate consent before using a potentially networked speech service.

The [side panel](side.png) works in existing conversations when a workspace is registered. Opening it uses no model quota. Sending uses the chosen provider and a limited snapshot of public progress. Project reports include other tasks in the same project. Switching providers shares that context with the selected service. Pending messages, local drafts and notes stay out of these requests. The service keeps up to 64 requests in memory and shows up to 16 per conversation. Copy important answers before restarting.

The local report uses visible replies, approved project images and comparable values in Markdown tables or explicit before/after statements. Detailed instructions without a shortcut use the selected main send mode. Use 本地汇报 to reopen the local card. The [sample report](report.png) uses fictional data.

Queued messages live in service memory until sent, removed or evicted with the recent job. A restart clears the queue. Drafts and unsent pictures live only in the open browser page. See [live input](tasks.md) for client support and limits.

Keep the port private. Restarting or stopping the service interrupts its own web runs. Do not share session screenshots, login output or the private files under `~/.local/state/agent-office/`. The repository includes only synthetic examples. See [security notes](../SECURITY.md) and the [main guide](../README.md).
