# Agent Office · 本地像素办公室

A local pixel office for **Codex** and **Gemini / Antigravity** on Linux. Watch projects, follow subagents, read conversations, steer running Codex turns and queue follow-ups from your browser. The server uses the Python standard library. The interface is in Simplified Chinese.

![两个主项目和一个次级项目入口，画面为虚构任务](docs/office.png)

每个项目一间房。薄荷绿猫耳代表 Codex，紫发星饰代表 Gemini，桌前的小机器人代表子代理。点小人看结果，点房牌看分工，点信箱找待处理。可以把常用项目留在首页，其他项目收进「其他」。

[动画示例](docs/office-demo.gif) · [English quick start](docs/quickstart.md) · [运行中补充](docs/tasks.md) · [完整对话](docs/history.md) · [普通话听写](docs/voice.md) · [隐私与权限](SECURITY.md)

## 三步打开

需要 Linux 普通账户、Python 3.10 及以上版本。运行网页无需 npm、数据库服务或额外的 Python 包。全部界面资源随仓库提供。

```bash
git clone https://github.com/AnChiLv/agent-office.git
cd agent-office
./office
```

在本机打开 [办公室](http://127.0.0.1:8787/#office)、[全部任务](http://127.0.0.1:8787/#tasks) 或 [用量统计](http://127.0.0.1:8787/#usage)。默认读取当前用户已有的 CLI 记录。首次安装还没有本地会话时，列表为空。

在远程服务器运行时，可以在 Antigravity 的「端口」面板转发 `8787`，然后用本机浏览器打开分配到的地址。也可以在自己的电脑运行以下命令，替换其中的 SSH 别名，保持终端打开。

```bash
ssh -N -L 127.0.0.1:8787:127.0.0.1:8787 my-server
```

## 开启新任务和分层办公室

任务发送默认关闭。用**当前用户**在终端登记允许操作的项目。第一个参数是任务表里的原始项目名，第二个是已存在且归本人所有的独立项目目录。以下均为示例，替换成自己的项目。

```bash
./office workspace Atlas "$HOME/projects/star-map" --label 星图实验室 --primary --writable
./office workspace Album "$HOME/projects/album" --label 拾光相册 --primary
./office workspace 旅行手册 "$HOME/projects/guide"
./office restart
```

- `--primary` 将有会话的项目放在首页，其余项目归入「其他」。尚未有会话的目录可从顶部「新任务」中选择。没有匹配的主项目时展示平铺办公室。
- `--label` 设置显示名，保留原项目与路径。`--writable` 允许手动选择项目内编辑，每次发送后仍默认回到只读或规划模式。
- 重复登记同名项目会替换这条设置。去掉 `--writable` 再登记即可收回编辑选项。要完全停用输入，可以把私有目录里的 `workspaces.json` 改名后重启。操作前请先确认网页任务已结束。
- 标题、分组、个人目录和账户信息都保留在本机。代码仓库中的项目名与截图使用虚构样例。

## 发出任务

请先在同一 Linux 账户登录需要使用的客户端。无需向网页提供模型密钥。**点击发送会通过本机 CLI 调用相应模型服务，使用该账户额度。** 浏览已有对话和生成简报不调用模型。

| 角色 | 发送与续写 | 可选设置 |
| --- | --- | --- |
| Codex | 支持交互的版本使用 [App Server](https://developers.openai.com/codex/app-server/)，旧版尝试非交互命令 | 按本机模型缓存提供模型、推理强度和[速度](https://developers.openai.com/codex/speed/)。交互版支持续写时单独选择本轮速度 |
| Gemini | 登录 Antigravity CLI 后使用 [无头模式](https://antigravity.google/docs/cli/headless/) | 按 `agy models` 列出的 Gemini 型号提供模型与[推理强度](https://antigravity.google/docs/cli/commands/effort/)，速度随所选模型 |
| 旧版 Gemini CLI 记录 | 浏览历史与导出 | 在原客户端继续 |

1. 在房间下方点「新任务」，或点右上角「新任务」选择工作区。核对显示的路径、角色、模型和权限。页面只提供本机能识别的选项。若客户端刚登录，请点「重新检测」。
2. 输入文字或点麦克风听写。语音只写入草稿，联网识别需单独同意。按 `Ctrl / ⌘ + Enter` 或点发送。切换项目时暂存在当前页面的草稿随项目切换，刷新页面会清除未发草稿。
3. 关闭窗口不会停止任务。点顶栏历史按钮查看本次服务启动后最近 20 项网页任务。最多同时运行 3 项，同一项目只允许一个网页编辑任务。仅能停止当前服务发起的任务，停止不会撤销已写入的文件。
4. 点任务详情中的「完整对话」看用户输入、公开进展和完整答复。可以加载更早的记录、逐条复制或导出文本。在符合条件的主会话里继续。等待审批、无法确认状态、未登记、已归档的任务和子代理只供查看。
5. 登录异常时，分别在服务器终端使用 `codex login` 或 `agy login --no-browser`。请使用客户端自己的登录流程，不要把授权码粘到任务里。可用性及权限细节见[运行说明](docs/tasks.md)。

## 进行中怎样追加要求

点小人打开正在运行的主任务，再点「查看对话与补充要求」。右上角的历史按钮可找回网页启动的任务。输入框会按客户端能力提供操作。

- **本轮补充** 直接把更正发给当前 Codex 轮次，沿用正在使用的设置。支持看图的网页任务可粘贴或拖入图片。外部 IDE 需要已加载当前会话并允许直接输入，补充沿用原窗口权限。
- **排到下一轮** 在当前网页任务成功后继续同一会话。可编辑、撤回或调序，每条单独选择模型、速度、推理强度和权限。点击编辑会先暂停该条，避免旧文字被发送。Gemini 网页任务采用排队方式。停止或异常时暂停队列。
- **任务备注** 跨轮保留，仅自己可见。可记录背景和验收要求，不会自动发送给模型。

网页 Codex 任务还可回答普通问题、查看计划、文件变更和修改预览。详见[支持范围与使用示例](docs/tasks.md)。

点对话右上角的斜箭头，可以在新标签页单独跟进任务。点输入框旁的 `@` 引用项目文件或目录，或选中某几行变更再点「引用所选片段」。这些操作只更新草稿，确认后再发送。

![网页 Codex 任务中的文字与附图补充，使用虚构示例](docs/live.png)

## 管理多项工作

| 目的 | 操作 |
| --- | --- |
| 找一个任务 | 按 `/` 搜索项目、标题、模型、备注或简报。点「进行中」或「有协作」过滤房间。「其他」内搜索只覆盖次级项目 |
| 看分工 | 点房牌、机器人或 `+N` 查看所有成员。名单缩进表示真实上级。点头像可将成员调到前排 |
| 跟进结果 | 点星星关注。首次打开以后收到的回复标记为未读。点红信箱查看待确认和错误，点「标为已看」可收起本次错误 |
| 调整顺序 | 点房间或详情中的图钉在同一层级内置顶。桌面用方向键、手机用左右滑动翻页。日夜与暂停动画可单独切换 |
| 批量查看 | 「全部任务」支持角色、状态、项目、子代理和归档过滤。按 Token 或更新时间排序。点击项目用量条进入该项目的任务表 |
| 修正结果 | 详情中可编辑标题、归类和简报。子任务跟随主任务。手动简报只对应当时的进度，收到新消息后恢复自动摘录 |
| 在 IDE 看 | 点详情的打开按钮生成最近回复的 Markdown 并尝试交给 Antigravity。多个窗口时，在目标远端终端执行 `./office ide` 指定窗口，无法确定时可复制文件路径 |

**状态以最近一轮会话为准。** 「已回复」表示有一轮对话结束，后台训练等进程可能仍在运行。页面可见时每 10 秒同步一次，网页新任务单独更新。动画仅示意角色状态。Token 按每个会话的累计记录求和，不重复加上缓存或推理子项。没有用量记录时显示 `—`。不同客户端的统计口径有差别，这些数字不能直接换算为费用。

## 管理服务

```bash
./office status
./office restart
./office stop
./office serve --port 8877
```

默认用当前用户的临时 systemd 服务运行，不添加开机启动。没有 systemd 用户会话时使用前台模式。重启前会检查进行中的网页任务和待发送消息，发现未完成内容时保留现有服务。直接停止服务会中断它发起的网页任务并清空队列，请先让需要保留的任务完成。外部客户端的任务不会被停止。

服务只监听 `127.0.0.1`。启用工作区后，必须能核实连接和服务属于相同的 Linux 账户。未启用工作区的看板在无法识别连接时，可运行 `./office key` 获取本机访问码。不要公开转发端口。私有文件及权限说明见 [SECURITY.md](SECURITY.md)。

## 开发和验证

```bash
npm ci
npx playwright install chromium --only-shell
npm test
npm run check:ui
python3 tests/ide_cli.py
```

开发环境使用 Node.js 24、Playwright 和 axe-core。自动测试用临时用户目录与模拟客户端，不发出付费推理请求。浏览器测试请使用 Linux 普通用户。执行 `python3 tests/studio_server.py` 可临时预览模拟数据。加上 `--live` 启用模拟交互客户端，发送以 `WAIT` 开头的测试任务，再在「本轮补充」发送 `DONE` 来结束它。终端会打印随机端口。关闭时按 `Ctrl+C`。

[Codex 采集规则](docs/codex.md) · [Antigravity 与 Gemini 采集规则](docs/gemini.md) · [对话格式与限制](docs/history.md)

## 许可与致谢

代码与原创像素画采用 [MIT 许可](LICENSE)。[Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents) 和 [Star Office UI](https://github.com/ringhyacinth/Star-Office-UI) 提供了工位和状态可视化的设计参考。图标来自 Lucide，英文字体使用 DM Sans 与 JetBrains Mono。第三方素材保留[原许可](docs/licenses)。
