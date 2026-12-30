"""Read local activity without changing the source clients' session files."""
from __future__ import annotations

from contextlib import contextmanager
import fcntl
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import tempfile
import threading
import time
from typing import Any, Callable

from .brief import refine
from .public_text import clean_text

STATUS = frozenset(("running", "waiting", "done", "paused", "error", "unknown"))
MAX_REPLY = 128 * 1024
log = logging.getLogger("agent-office")


def plain(value: Any, limit: int = 200, *, multiline: bool = False) -> str:
    if not isinstance(value, str):
        return ""
    text = clean_text(value[:max(6000, limit + 2048)])
    if not multiline:
        text = " ".join(text.split())
    return text if len(text) <= limit else text[:limit - 1].rstrip() + "…"


def atomic_write(target: Path, data: str) -> None:
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, name = tempfile.mkstemp(prefix=".tmp-", dir=target.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            out.write(data)
        os.replace(name, target)
    finally:
        Path(name).unlink(missing_ok=True)


def safe_number(n: Any) -> int | None:
    return int(n) if type(n) in (int, float) and 0 <= n < 2**53 else None


def canonical_project(name: str) -> str:
    """Coalesce only whitespace, case, and simple path separator variants."""
    return re.sub(r"[\s_-]+", "", name).casefold() or name


def make_key(provider: str, session_id: str) -> str:
    return provider + "-" + hashlib.sha256(session_id.encode()).hexdigest()[:24]


def _normalize(row: dict, provider: str, home: Path) -> tuple[dict, str]:
    uid = plain(row.get("id"), 200)
    if not uid:
        raise ValueError("missing id")
    parent_id = plain(row.get("parentId"), 200)
    parent = make_key(provider, parent_id) if parent_id and parent_id != uid else None
    # Preserve a known branch type even if the corresponding parent is absent.
    # Only an adapter's explicit side-question marker can select that kind.
    kind = "agent" if parent_id or row.get("branchKind") == "agent" else "main"
    if parent_id and row.get("branchKind") == "question":
        kind = "question"
    current = row.get("inCurrentTurn")
    started = safe_number(row.get("turnStartedAt"))
    project = plain(row.get("project"), 75)
    cwd = plain(row.get("cwd"), 1000)
    reason = plain(row.get("projectReason"))
    if not project and cwd.startswith("/") and Path(cwd) != home:
        directory = Path(cwd)
        if directory.is_relative_to(home):
            project = directory.relative_to(home).parts[0]
        else:
            project = directory.name
        reason = "根据工作目录归类"
    if cwd == str(home) and project in (home.name, str(home), "~", "home"):
        project = ""
    if not project:
        project = "未分类"
        reason = "没有明确项目，可手动指定"
    raw_usage = row.get("usage") or {}
    usage = {k: safe_number(raw_usage.get(k)) for k in ("input", "output", "cached", "reasoning")}
    tokens = safe_number(row.get("tokens"))
    summary = plain(row.get("summary"), 280)
    reply = plain(row.get("lastMessage"), MAX_REPLY, multiline=True)
    updated = safe_number(row.get("updatedAt")) or safe_number(row.get("createdAt")) or 0
    title = plain(row.get("title"), 124) or plain(row.get("agentName")) or "未命名任务"
    status = row.get("status", "unknown")
    summary = refine(summary, reply, status)
    task = {
        "key": make_key(provider, uid), "id": uid,
        "parent": parent, "branchKind": kind,
        "inCurrentTurn": current if parent and type(current) is bool else None,
        "turnStartedAt": started if started and started <= 253402300799 else None,
        "provider": provider, "source": plain(row.get("source"), 48) or provider.capitalize(),
        "project": project, "projectReason": reason or "根据工作目录归类", "cwd": cwd,
        "model": plain(row.get("model"), 80), "title": title,
        "effort": plain(row.get("effort"), 20), "speed": plain(row.get("speed"), 20),
        "status": status if status in STATUS else "unknown",
        "statusReason": plain(row.get("statusReason"), 210),
        "agentName": plain(row.get("agentName"), 64), "archived": bool(row.get("archived")),
        "updatedAt": updated, "createdAt": safe_number(row.get("createdAt")),
        "tokens": tokens, "usage": usage, "tokenNote": plain(row.get("tokenNote"), 240),
        "summary": summary, "hasReply": bool(reply),
    }
    return task, reply


class Library:
    """Per-provider failure isolation, a short refresh cache, and private metadata."""

    def __init__(self, home: Path, state_dir: Path, sources: dict[str, Callable],
                 ttl: float = 4.0):
        self.home, self.state_dir, self.sources, self.ttl = home, state_dir, sources, ttl
        self.lock = threading.RLock()
        self._cache: dict[str, list] = {}
        self._current: dict | None = None
        self._index: dict[str, tuple[dict, str]] = {}
        self._checked_at = float("-inf")
        self.labels_file = self.state_dir / "labels.json"
        self._labels_version = None
        self._labels = {}
        self._labels_ok = True
        self._origins = {}
        self._origins_file = state_dir / "origins.json"
        self._origins_ok = True
        self._origins_version = None
        self._questions_file = state_dir / "questions.json"
        self._read_origins()

    def _read_questions(self):
        """Only the opaque keys of intentionally created read-only forks."""
        try:
            data = json.loads(self._questions_file.read_text("utf8"))
        except FileNotFoundError:
            return {}
        if not isinstance(data, dict) or not all(
                isinstance(v, str) and k != v and re.fullmatch("codex-[a-f0-9]{24}", k)
                and re.fullmatch("codex-[a-f0-9]{24}", v) for k, v in data.items()):
            raise ValueError("追问记录不可用")
        return data

    def remember_question(self, key, parent):
        with self.lock, self._metadata_edit():
            links = self._read_questions()
            if key == parent or key in links or parent in links:
                raise ValueError("无法确认这条追问的原会话")
            links[key] = parent
            atomic_write(self._questions_file, json.dumps(links))
            self.invalidate()

    @contextmanager
    def _metadata_edit(self):
        """Serialize read-modify-write across this account's local server instances."""
        self.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(self.state_dir, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)

    def _read_origins(self):
        try:
            info = self._origins_file.stat()
            version = (info.st_ino, info.st_mtime_ns, info.st_size)
            if version == self._origins_version:
                return
            stored = json.loads(self._origins_file.read_text("utf8"))
            if not isinstance(stored, dict):
                raise ValueError
            self._origins = {k: plain(v, 75) for k, v in stored.items() if plain(v, 75)}
            self._origins_version = version
            self._origins_ok = True
        except FileNotFoundError:
            self._origins_version = None
            self._origins_ok = True
        except (OSError, ValueError, UnicodeError):
            self._origins_ok = False

    def invalidate(self):
        with self.lock:
            self._checked_at = float("-inf")

    def remember_project(self, key, project):
        """A new directory may have a different display name. Edits still win."""
        with self.lock:
            self.invalidate()
            try:
                with self._metadata_edit():
                    self._read_origins()
                    self._origins[key] = project
                    if self._origins_ok:
                        atomic_write(self._origins_file, json.dumps(self._origins, ensure_ascii=False))
            except OSError:
                self._origins[key] = project
                log.warning("Could not persist a web project association")

    def _read_labels(self) -> None:
        try:
            st = self.labels_file.stat()
            version = (st.st_ino, st.st_mtime_ns, st.st_size)
            if version != self._labels_version:
                values = json.loads(self.labels_file.read_text("utf-8"))
                if not isinstance(values, dict) or not all(isinstance(x, dict) for x in values.values()):
                    raise ValueError("invalid label file")
                self._labels, self._labels_version = values, version
            self._labels_ok = True
        except FileNotFoundError:
            self._labels, self._labels_version, self._labels_ok = {}, None, True
        except (OSError, ValueError, UnicodeError):
            self._labels_ok = False

    def snapshot(self, force: bool = False) -> dict:
        with self.lock:
            elapsed = time.monotonic() - self._checked_at
            if self._current is not None and elapsed < (min(1.0, self.ttl) if force else self.ttl):
                return self._current
            self._read_labels()
            self._read_origins()
            health = {}
            for provider, collector in self.sources.items():
                try:
                    normalized = []
                    skipped = 0
                    for record in collector(self.home):
                        try:
                            normalized.append(_normalize(record, provider, self.home))
                        except (AttributeError, ValueError, TypeError):
                            skipped += 1
                    self._cache[provider] = normalized
                    health[provider] = {"ok": True, "count": len(normalized), "skipped": skipped}
                except Exception as exc:  # A failing data source must not hide the other.
                    log.warning("%s collection failed (%s)", provider, type(exc).__name__)
                    health[provider] = {"ok": False, "count": len(self._cache.get(provider, [])),
                                        "message": "读取失败，保留上次成功的记录"}
            self._assemble(health)
            self._checked_at = time.monotonic()
            return self._current

    def _assemble(self, health: dict) -> None:
        index = {}
        names = {}
        for pairs in self._cache.values():
            for raw, reply in pairs:
                key = raw["key"]
                task = raw.copy()
                if key in self._origins:
                    task.update(project=self._origins[key], projectReason="在网页中指定的工作区")
                label = self._labels.get(key, {})
                if label.get("title"):
                    task["originalTitle"] = task["title"]
                    task["title"] = plain(label["title"], 124)
                if label.get("project"):
                    task["originalProject"] = task["project"]
                    task["project"] = plain(label["project"], 75)
                    task["projectReason"] = "手动设置"
                if label.get("description"):
                    task["description"] = plain(label["description"], 2000, multiline=True)
                if label.get("brief") and label.get("asOf") == task["updatedAt"]:
                    task["summary"] = plain(label["brief"], 280)
                    task["customBrief"] = True
                project = task["project"]
                if "originalProject" not in task:
                    project = names.setdefault(canonical_project(project), project)
                task["project"] = project
                index[key] = (task, reply)
        try:
            links = self._read_questions()
        except (ValueError, OSError, RecursionError):
            links = {}
            log.warning("Question history links unavailable")
        for key, parent in links.items():
            if key in index:
                child = index[key][0]
                if not child["parent"] and child["branchKind"] == "main":
                    child.update(branchKind="question", parent=parent, webQuestion=True)
        # Resolve the entire ancestor chain, including missing parents and malformed cycles.
        for key, (task, _) in index.items():
            seen = {key}
            root = task
            while root["parent"] in index and root["parent"] not in seen:
                seen.add(root["parent"])
                root = index[root["parent"]][0]
            if root["parent"] in seen:
                task["parent"] = None
                root = task
            if task["parent"] not in index:
                task["parent"] = None
            task["root"] = root["key"]
            if root is task or root["branchKind"] != "main":
                # Orphaned or cyclic branches have no reliable comparison.
                task["inCurrentTurn"] = None
            if root is not task:
                task["project"] = root["project"]
                task["projectReason"] = "跟随主任务"
                task["archived"] = bool(root["archived"] or task["archived"])
            # The browser only needs this opaque identifier to remember a
            # pinned room, without persisting a private project name locally.
            task["roomKey"] = make_key("room", task["project"])
        self._index = index
        tasks = sorted((v[0] for v in index.values()), key=lambda t: (-t["updatedAt"], t["key"]))
        self._current = {"updatedAt": int(time.time()), "sources": health,
                         "labelsOK": self._labels_ok, "tasks": tasks}

    def detail(self, key: str) -> tuple[dict, str]:
        with self.lock:
            self.snapshot()
            if key not in self._index:
                raise KeyError(key)
            return self._index[key]

    def edit(self, key: str, values: dict) -> dict:
        as_of = None
        if "asOf" in values:
            if "brief" not in values or type(values["asOf"]) is not int:
                raise ValueError("请检查简报对应的更新时间")
            values = values.copy()
            as_of = values.pop("asOf")
        if not values or not set(values).issubset({"project", "title", "brief", "description"}):
            raise ValueError("请检查修改内容")
        with self.lock, self._metadata_edit():
            # Edits can span multiple live updates. Never attach a brief to
            # a turn that was not displayed when the user started editing.
            if as_of is not None:
                self.snapshot(force=True)
            task, _ = self.detail(key)
            if as_of is not None and task["updatedAt"] != as_of:
                raise ValueError("任务已有新进展，请刷新后再填写本轮简报")
            self._read_labels()
            if not self._labels_ok:
                raise ValueError("本地标签文件无法读取，请检查 labels.json")
            if task["parent"] and "project" in values:
                raise ValueError("请在主任务中修改项目")
            label = self._labels.get(key, {}).copy()
            for field, limit in (("project", 60), ("title", 100), ("brief", 240), ("description", 2000)):
                if field not in values:
                    continue
                v = values[field]
                if not isinstance(v, str) or len(v) > limit:
                    raise ValueError("内容过长或格式无效")
                v = plain(v, limit, multiline=field == "description")
                if v:
                    label[field] = v
                else:
                    label.pop(field, None)
                if field == "brief":
                    if v:
                        label["asOf"] = task["updatedAt"]
                    else:
                        label.pop("asOf", None)
            merged = self._labels.copy()
            if label:
                merged[key] = label
            else:
                merged.pop(key, None)
            atomic_write(self.labels_file, json.dumps(merged, ensure_ascii=False, indent=2) + "\n")
            self._labels, self._labels_version = merged, None
            self._assemble(self._current["sources"])
            return self._current
