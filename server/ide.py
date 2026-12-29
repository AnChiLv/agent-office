"""Open a user-selected public reply in the current Antigravity SSH window."""
from __future__ import annotations

from datetime import datetime
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import time

from .library import atomic_write

STATES = {"running": "进行中", "waiting": "待确认", "done": "已回复",
          "paused": "已暂停", "unknown": "状态未知", "error": "出错"}
KEY = re.compile(r"(?:codex|gemini)-[0-9a-f]{24}\Z")


def _active_sockets() -> dict[str, Path]:
    """Ignore stale IPC files left behind when an SSH session disconnects."""
    uid = os.getuid()
    parent = Path(f"/run/user/{uid}")
    found = {}
    try:
        with open("/proc/net/unix", encoding="utf-8", errors="replace") as table:
            for line in table:
                fields = line.split(maxsplit=7)
                if len(fields) != 8 or fields[3:6] != ["00010000", "0001", "01"]:
                    continue
                path = Path(fields[7].strip())
                if path.parent not in (parent, Path("/tmp")) or not path.match("vscode-ipc-*.sock"):
                    continue
                try:
                    st = path.lstat()
                    if stat.S_ISSOCK(st.st_mode) and st.st_uid == uid:
                        found[f"socket:[{fields[6]}]"] = path
                except OSError:
                    continue
    except OSError:
        pass
    return found


def remote_cli(home: Path, preferred_socket: str = "") -> tuple[Path, Path] | None:
    """Pair an active socket with the CLI from the *same* Antigravity installation.

    Never pick a socket from a different VS Code based editor. Do not read
    environment variables or command line arguments of other processes.
    """
    server = home / ".antigravity-ide-server" / "bin"
    sockets = _active_sockets()
    if not sockets or not server.is_dir():
        return None
    candidates = []
    preferred_socket = preferred_socket or os.environ.get("VSCODE_IPC_HOOK_CLI", "")
    uid = os.getuid()
    for p in Path("/proc").glob("[0-9]*"):
        try:
            if p.stat().st_uid != uid:
                continue
            executable = Path(os.readlink(p / "exe"))
            if executable.name != "node" or executable.parent.parent != server:
                continue
            cli = executable.parent / "bin" / "remote-cli" / "antigravity-ide"
            if not cli.is_file() or not os.access(cli, os.X_OK):
                continue
            for fd in (p / "fd").iterdir():
                try:
                    socket = sockets.get(os.readlink(fd))
                    if socket:
                        preferred = str(socket) == preferred_socket
                        candidates.append((preferred, socket.stat().st_mtime_ns, cli, socket))
                except OSError:
                    pass
        except OSError:
            pass
    if not candidates:
        return None
    preferred = [c for c in candidates if c[0]]
    if preferred:
        return max(preferred)[2:]
    # Do not open a private reply in the wrong remote project window.
    if len({c[3] for c in candidates}) == 1:
        return candidates[0][2:]
    return None


def bind_window(home: Path, state: Path) -> bool:
    """Remember a specific terminal's verified editor socket when several are open."""
    current = os.environ.get("VSCODE_IPC_HOOK_CLI", "")
    target = remote_cli(home, current) if current else None
    if target and str(target[1]) == current:
        atomic_write(state / "ide.window", current + "\n")
        return True
    return False


def render_report(task: dict, reply: str) -> str:
    updated = datetime.fromtimestamp(min(task.get("updatedAt", 0), 253402214400)).astimezone()
    updated_text = updated.strftime("%Y-%m-%d %H:%M %Z") if task.get("updatedAt") else "未记录"
    tokens = f"{task['tokens']:,}" if task["tokens"] is not None else "未记录"
    body = reply or task.get("summary") or "还没有可读的回复。"
    brief = ["## 结果摘要", "", task["summary"], ""] if (
        reply and task.get("summary") and task["summary"] != reply) else []
    # Markdown source is opened in the text editor. No webview, commands or
    # executable deep links are constructed from assistant-authored content.
    return "\n".join([
        f"# {task['title']}", "",
        f"- 项目　{task['project']}", f"- 来源　{task['source']}　{task['model']}",
        f"- 状态　{STATES.get(task['status'], '未知')}　{updated_text}",
        f"- 会话　`{task['id']}`", f"- 工作目录　`{task['cwd'] or '未记录'}`",
        f"- 会话累计 Token　{tokens}", "", *brief, "## 最近回复", "", body, "",
    ])


def open_report(home: Path, state: Path, task: dict, reply: str) -> dict:
    key = task["key"]
    if not KEY.fullmatch(key):
        raise ValueError("任务编号有误")
    directory = state / "reports"
    report = directory / f"{key}.md"
    atomic_write(report, render_report(task, reply))
    # Keep a small, private working set. No logs or IDE source files are modified.
    for old in directory.glob("*.md"):
        if KEY.fullmatch(old.stem) and old != report:
            try:
                if old.lstat().st_mtime < time.time() - 7 * 86400:
                    old.unlink()
            except OSError:
                pass
    try:
        # This is a preference among validated live Antigravity sockets, never
        # an arbitrary IPC endpoint supplied by the web client.
        preferred = (state / "ide.window").read_text("utf-8").strip()
    except (OSError, UnicodeError):
        preferred = ""
    target = remote_cli(home, preferred)
    ok = False
    if target:
        cli, socket = target
        try:
            result = subprocess.run([str(cli), "--reuse-window", str(report)],
                                    shell=False, timeout=5, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    env={"HOME": str(home), "PATH": "/usr/local/bin:/usr/bin:/bin",
                                         "LANG": "C.UTF-8", "VSCODE_IPC_HOOK_CLI": str(socket)})
            ok = result.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            pass
    return {"opened": ok, "path": str(report),
            "command": shlex.join(["antigravity-ide", "--reuse-window", str(report)])}
