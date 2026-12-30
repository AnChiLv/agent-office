"""Account-local homepage preferences. No project permissions live here."""
from __future__ import annotations

import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import stat

from .controls import Conflict
from .library import atomic_write

FILENAME = "home-layout.json"
ROOM = re.compile(r"room-[\da-f]{24}\Z", re.ASCII)
TASK = re.compile(r"(?:codex|gemini)-[\da-f]{24}\Z", re.ASCII)
REVISION = re.compile(r"[\da-f]{32}\Z", re.ASCII)
DEFAULT = "0" * 32


def _validate(data):
    if (not isinstance(data, dict) or set(data) != {"rooms", "tasks", "revision"}
            or not isinstance(data["revision"], str) or not REVISION.fullmatch(data["revision"])):
        raise ValueError("首页设置格式有误，请重新打开。")
    for field, pattern in (("rooms", ROOM), ("tasks", TASK)):
        keys = data[field]
        if field == "rooms" and keys is None:
            continue  # Keep the administrator's initial room layout.
        if (not isinstance(keys, list) or len(keys) > 3
                or any(not isinstance(k, str) or not pattern.fullmatch(k) for k in keys)
                or len(set(keys)) != len(keys)):
            raise ValueError("首页项目和常用任务各可选择最多三个，不能重复。")


def _read(state: Path):
    try:
        fd = os.open(state / FILENAME, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return dict(rooms=None, tasks=[], revision=DEFAULT)
    with os.fdopen(fd, "rb") as stream:
        attrs = os.fstat(fd)
        if (not stat.S_ISREG(attrs.st_mode) or attrs.st_uid != os.geteuid()
                or attrs.st_mode & 0o077 or attrs.st_size > 2048):
            raise ValueError("首页设置文件权限或内容有误。")
        data = json.loads(stream.read(2049))
    _validate(data)
    return data


def snapshot(state: Path):
    try:
        return _read(state)
    except (OSError, ValueError, RecursionError):
        # Do not replace an unreadable preferences file on the next drag.
        return dict(rooms=None, tasks=[], error=True)


def save(library, body):
    _validate(body)
    library.invalidate()
    rows = [t for t in library.snapshot()["tasks"] if not t.get("archived")]
    rooms = {t["roomKey"] for t in rows}
    tasks = {t["key"] for t in rows if not t.get("parent") and t.get("branchKind") == "main"}
    state = library.state_dir
    # Two processes can share one account during an upgrade. Serialize only
    # this short compare-and-swap, never a history scan or a model request.
    try:
        fd = os.open(state, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            current = _read(state)
            if current["revision"] != body["revision"]:
                raise Conflict("首页在其他页面有更新。请重新打开「布置首页」后再试。")
            if not (set(body["rooms"] or []) <= rooms and set(body["tasks"]) <= tasks):
                raise Conflict("所选项目或主任务已归档或移除，请重新选择。")
            updated = dict(rooms=body["rooms"], tasks=body["tasks"], revision=secrets.token_hex(16))
            atomic_write(state / FILENAME, json.dumps(updated) + "\n")
            return updated
        finally:
            os.close(fd)
    except Conflict:
        raise
    except (OSError, ValueError, RecursionError):
        raise Conflict("无法安全保存首页设置，请检查本机状态目录。") from None
