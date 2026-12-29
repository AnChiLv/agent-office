"""Private per-account list of projects which can receive web submissions."""
from __future__ import annotations

import argparse
from dataclasses import dataclass, asdict
import json
import os
from pathlib import Path
import pwd
import stat

from .library import atomic_write, plain

FILENAME = "workspaces.json"


def account():
    return pwd.getpwuid(os.geteuid()).pw_name


@dataclass(frozen=True)
class Workspace:
    project: str
    path: str
    label: str
    primary: bool = False
    writable: bool = False

    def directory(self) -> Path:
        """Revalidate the selected real directory immediately before every launch."""
        p = Path(self.path)
        try:
            real = p.resolve(strict=True)
            info = real.stat()
        except (OSError, ValueError, RuntimeError):
            raise ValueError("项目目录已移动或不可访问") from None
        home = Path(pwd.getpwuid(os.geteuid()).pw_dir).resolve()
        if (not p.is_absolute() or p != real or real == home or real in home.parents
                or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid()
                or info.st_mode & stat.S_IWOTH or not os.access(p, os.R_OK | os.X_OK)):
            raise ValueError("请选择当前账户拥有的独立项目目录")
        return real


def load(state: Path) -> dict[str, Workspace]:
    path = state / FILENAME
    if not path.exists() and not path.is_symlink():
        return {}
    for p in (state, path):
        st = p.lstat()
        if st.st_uid != os.geteuid() or stat.S_ISLNK(st.st_mode) or st.st_mode & 0o077:
            raise ValueError("配置必须由当前账户私有")
    if not stat.S_ISREG(st.st_mode) or st.st_size > 256 * 1024:
        raise ValueError("无效的工作区配置")
    data = json.loads(path.read_text(encoding="utf8"))
    if (not isinstance(data, dict) or os.getuid() != os.geteuid() or os.geteuid() == 0
            or data.get("account") != account() or data.get("uid") != os.geteuid()):
        raise ValueError("工作区配置不属于当前账户")
    result = {}
    for entry in data["workspaces"]:
        w = Workspace(**entry)
        if (not w.project or plain(w.project, 75) != w.project or not w.label
                or plain(w.label, 75) != w.label or not isinstance(w.path, str)
                or type(w.primary) is not bool or type(w.writable) is not bool
                or w.project in result):
            raise ValueError("工作区配置包含无效项目")
        result[w.project] = w
    return result


def register(state: Path, project: str, path: Path, label="", primary=False, writable=False):
    items = load(state)
    if os.geteuid() == 0 or os.geteuid() != os.getuid():
        raise ValueError("请用自己的普通账户配置工作区")
    if (not project or plain(project, 75) != project or plain(label, 75) != label):
        raise ValueError("请使用简短的项目名")
    entry = Workspace(project, str(path.expanduser().resolve(strict=True)), label or project, primary, writable)
    entry.directory()
    items[project] = entry
    data = dict(account=account(), uid=os.geteuid(), workspaces=[asdict(w) for w in items.values()])
    atomic_write(state / FILENAME, json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def layout(items):
    return {"primary": [{"project": w.project, "label": w.label} for w in items.values() if w.primary],
            "other": "其他"}


def main():
    from .app import state_folder
    arg = argparse.ArgumentParser(description="登记当前用户允许通过网页运行任务的工作目录")
    arg.add_argument("project", help="原始项目名")
    arg.add_argument("path", type=Path)
    arg.add_argument("--label", default="", help="显示名")
    arg.add_argument("--primary", action="store_true", help="显示在办公室首页")
    arg.add_argument("--writable", action="store_true", help="允许手动选择项目内编辑，默认仍为只读")
    a = arg.parse_args()
    try:
        register(state_folder(Path.home()), a.project, a.path, a.label, a.primary, a.writable)
    except (OSError, TypeError, ValueError, KeyError, RuntimeError) as e:
        raise SystemExit("登记失败：" + str(e)) from None
    print("已登记。运行 ./office restart 加载工作区。")


if __name__ == "__main__":
    main()
