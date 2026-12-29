"""Read-only Codex session adapter. No RPC, shell, model calls or log writes."""

from __future__ import annotations

import json
import re
import sqlite3
import time
from collections import Counter
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from datetime import datetime
from functools import lru_cache
from pathlib import Path

from .public_text import redact as _redact, visible as _visible


_UUID = re.compile(r"([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})\.jsonl$")
_TAIL = 128 * 1024
_HEAD = 256 * 1024
_STALE = 30 * 60
_STATE_FIELDS = (
    "id", "rollout_path", "created_at", "updated_at", "created_at_ms", "updated_at_ms", "source", "cwd", "title",
    "name", "tokens_used", "archived", "first_user_message", "agent_nickname",
    "agent_path", "model", "project_id", "attached_thread_parent_id", "reasoning_effort",
)


def _text(value):
    return value.strip() if isinstance(value, str) else ""


def _number(value):
    if isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value < 2**63:
        return int(value)
    return None


def _stamp(value):
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
        except (OverflowError, ValueError, OSError):
            return 0
    value = _number(value) or 0
    return value // 1000 if value > 100_000_000_000 else value


def _object(value):
    if isinstance(value, (str, bytes)):
        with suppress(ValueError, RecursionError):
            value = json.loads(value)
    return value if isinstance(value, dict) else {}


def _signature(path):
    """Do not follow file symlinks from session indexes or log directories."""
    if not path or path.is_symlink() or not path.is_file():
        return None
    stat = path.stat()
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns


@contextmanager
def _database(root, stem, table):
    # SQLite must see the live WAL. Only immutable idle DBs can skip the WAL.
    db = None
    paths = [p for p in root.glob(stem + "_*.sqlite") if p.stem.split("_")[-1].isdigit()]
    for path in sorted(paths, key=lambda p: int(p.stem.split("_")[-1]), reverse=True):
        if path.is_symlink():
            continue
        try:
            uri = path.as_uri() + "?mode=ro"
            if not path.with_name(path.name + "-wal").exists():
                uri += "&immutable=1"
            db = sqlite3.connect(uri, uri=True, timeout=0.15)
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA query_only=ON")
            db.execute("PRAGMA trusted_schema=OFF")
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
                break
        except sqlite3.Error:
            pass
        if db:
            db.close()
            db = None
    try:
        yield db
    finally:
        if db:
            db.close()


def _state(root):
    threads, projects, parents = {}, {}, {}
    with _database(root, "state", "threads") as db:
        if db:
            with suppress(sqlite3.Error):
                available = {r[1] for r in db.execute("PRAGMA table_info(threads)")}
                fields = ", ".join(k for k in _STATE_FIELDS if k in available)
                if "id" in available:
                    for row in db.execute(f"SELECT {fields} FROM threads"):
                        if _text(row["id"]):
                            threads[row["id"]] = dict(row)
            with suppress(sqlite3.Error):
                projects.update(db.execute("SELECT id, name FROM projects"))
            with suppress(sqlite3.Error):
                parents.update(db.execute("SELECT child_thread_id, parent_thread_id FROM thread_spawn_edges"))
    return threads, projects, parents


@lru_cache(maxsize=4)
def _index(path, signature):
    names = {}
    with path.open("rb") as f:
        for line in f:
            row = _object(line)
            if _text(row.get("id")) and _text(row.get("thread_name")):
                names[row["id"]] = row["thread_name"]
    return names


def _history(db, thread_id):
    """Only the latest turn and its last user-visible assistant message."""
    if not db:
        return {}, {}
    try:
        # Older Codex projections do not have root_turn_id. Keep their own
        # status and timestamps, without guessing which parent turn they served.
        allowed = {"turn_id", "root_turn_id", "status", "started_at", "completed_at", "rollout_ordinal"}
        fields = ", ".join(col[1] for col in db.execute("PRAGMA table_info(thread_turns)") if col[1] in allowed)
        turn = db.execute(
            f"SELECT {fields} FROM thread_turns "
            "WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1", (thread_id,)
        ).fetchone()
        if not turn:
            return {}, {}
        turn = dict(turn)
        message = {}
        with suppress(sqlite3.Error):
            row = db.execute(
                "SELECT item_json FROM thread_items WHERE thread_id=? AND turn_id=? "
                "AND item_type='agentMessage' ORDER BY rollout_ordinal DESC LIMIT 1",
                (thread_id, turn.get("turn_id")),
            ).fetchone()
            if row:
                message = _object(row[0])
        return turn, message
    except sqlite3.Error:
        return {}, {}


@lru_cache(maxsize=1024)
def _project_cache(home, thread_id):
    # Retain only the latest directory vote for each project, keyed by the
    # reader's home and Codex thread. No command text is cached.
    return {}


def _workspace(db, thread_id, home):
    """Infer a project from local directories, never command or patch text."""
    votes = Counter()
    version = None
    cache = _project_cache(home, thread_id)
    if db:
        with suppress(sqlite3.Error):
            row = db.execute(
                "SELECT items_revision, next_rollout_ordinal FROM thread_history_projection_state "
                "WHERE thread_id=?", (thread_id,),
            ).fetchone()
            if row:
                version = tuple(row)
                previous = cache.get("entry")
                if previous and previous[0] == version:
                    return previous[1]
        # An early file edit can be followed by many status commands from ~.
        for kind, literal, limit in (("commandExecution", "$.cwd", 24), ("fileChange", "$.changes[0].path", 8)):
            with suppress(sqlite3.Error):
                for (path,) in db.execute(
                    "SELECT json_extract(item_json, ?) FROM thread_items "
                    "WHERE thread_id=? AND item_type=? ORDER BY rollout_ordinal DESC LIMIT ?",
                    (literal, thread_id, kind, limit),
                ):
                    name = _under_home(path, home, file=kind == "fileChange")
                    if name:
                        votes[name] += 3 if kind == "fileChange" else 1
    result = ""
    if votes:
        name, count = votes.most_common(1)[0]
        if count >= 2 and count * 3 >= sum(votes.values()) * 2:
            result = name
    if version:
        cache["entry"] = (version, result)
    return result


def _under_home(path, home, *, file=False):
    if not _text(path):
        return ""
    path = Path(path)
    for root in (home, Path("/data") / home.name):
        if path.is_relative_to(root):
            parts = path.relative_to(root).parts
            if (len(parts) > int(file) and ".." not in parts and not parts[0].startswith(".")
                    and parts[0] not in {"bin", "snap", "tmp", "Downloads"}):
                return parts[0]
    return ""


def _project(home, row, cwd, db, name, title, message, local_dirs):
    if name:
        return name, "Codex 项目"
    if cwd and Path(cwd) != home:
        return _under_home(cwd, home) or Path(cwd).name, "会话工作目录"
    if row.get("id"):
        workspace = _workspace(db, row["id"], home)
        if workspace:
            return workspace, "根据近期操作目录推断"
    # Only unambiguous matches to existing, visible project directories.
    content = title + "\n" + _text(row.get("first_user_message"))[:3000] + "\n" + message
    paths = {d for d in local_dirs if str(home / d) + "/" in content or "~/" + d + "/" in content}
    if len(paths) == 1:
        return paths.pop(), "根据会话中的文件路径推断"
    matches = {d for d in local_dirs if len(d) >= 3 and re.search(
        r"(?<![a-z0-9_-])" + re.escape(d) + r"(?![a-z0-9_-])", title, re.I
    )}
    if len(matches) == 1:
        return matches.pop(), "根据标题与本机目录推断"
    return "", ""


def _content(item):
    if _text(item.get("text")):
        return _text(item["text"])
    content = item.get("content")
    if not isinstance(content, list):
        return _text(content)
    return "\n".join(_text(part.get("text")) for part in content if isinstance(part, dict)
                     and _visible(part) and part.get("type") in ("Text", "text", "input_text", "output_text")).strip()


@dataclass
class _Log:
    meta: dict = field(default_factory=dict)
    first: str = ""
    model: str = ""
    effort: str = ""
    speed: str = ""
    turn: str = ""
    root_turn: str = ""
    turn_started: int = 0
    turn_ordinal: int | None = None
    status: str = ""
    status_time: int = 0
    last: int = 0
    reply: str = ""
    question: bool = False
    totals: dict = field(default_factory=dict)
    record: dict = field(default_factory=dict)
    has_turn: bool = False

    def accept(self, entry, ordinal):
        kind = entry.get("type")
        item = _object(entry.get("payload"))
        if kind in ("event_msg", "response_item") and (not _visible(entry) or not _visible(item)):
            return
        event = item.get("type")
        stamp = _stamp(entry.get("timestamp"))
        if kind == "session_meta":
            self.meta = {k: item.get(k) for k in ("id", "session_id", "cwd", "timestamp", "source",
                         "parent_thread_id", "agent_path", "agent_nickname", "subagent_history_start_ordinal")}
            return
        cutoff = _number(self.meta.get("subagent_history_start_ordinal")) or 0
        if (_number(entry.get("ordinal")) or ordinal) < cutoff:
            return  # A fork can contain the parent's earlier turns and usage.
        if event == "thread_settings_applied":
            settings = _object(item.get("thread_settings"))
            if "service_tier" in settings:
                tier = _text(settings["service_tier"])
                self.speed = {"priority": "fast", "fast": "fast", "ultrafast": "ultrafast",
                              "": "default", "default": "default"}.get(tier, "")
            self.effort = _text(settings.get("reasoning_effort")) or self.effort
            return
        self.last = stamp or self.last
        if kind == "turn_context":
            self.model = _text(item.get("model")) or self.model
            self.effort = _text(item.get("effort")) or self.effort
        elif kind == "token_usage_record":
            self.record = _object(item.get("thread_token_usage"))
            self.model = _text(item.get("model")) or self.model
        elif kind == "event_msg" and event == "token_count":
            total = _object(_object(item.get("info")).get("total_token_usage"))
            if _number(total.get("total_tokens")) is not None:
                self.totals = total
        elif kind == "event_msg" and event in ("task_started", "turn_started", "task_complete",
                                               "turn_complete", "turn_aborted", "turn_failed", "error"):
            self.has_turn = True
            turn = _text(item.get("turn_id"))
            started = event.endswith("_started")
            if started or (turn and self.turn and turn != self.turn):
                self.reply, self.question = "", False
            if started or not turn or turn != self.turn:
                self.turn_started, self.root_turn = 0, ""
            self.root_turn = _text(item.get("root_turn_id")) or self.root_turn
            self.turn_started = _stamp(item.get("started_at")) or (stamp if started else self.turn_started)
            self.turn_ordinal = _number(entry.get("ordinal"))
            self.turn = turn
            self.status_time = _stamp(item.get("completed_at")) or stamp
            if started:
                self.status = "inProgress"
            elif event == "turn_aborted":
                self.status = "interrupted"
            elif event in ("turn_failed", "error") or item.get("error"):
                self.status = "failed"
            else:
                self.status = "completed"
                self.reply = _text(item.get("last_agent_message")) or self.reply
        elif kind == "event_msg" and event in ("request_user_input", "exec_approval_request",
                                               "apply_patch_approval_request", "elicitation_request"):
            self.question = True
        elif kind == "event_msg" and event in ("user_input", "approval_response", "elicitation_response"):
            self.question = False
        elif kind in ("event_msg", "response_item"):
            if event == "item_completed":
                item = _object(item.get("item"))
                if not _visible(item):
                    return
                event = item.get("type")
            if event in ("UserMessage", "user_message") or (event == "message" and item.get("role") == "user"):
                prompt = _text(item.get("message")) or _content(item)
                if not prompt or prompt.startswith(("# AGENTS.md instructions", "<environment_context>",
                                                    "<INSTRUCTIONS>", "<external_codex_", "<user_instructions>")):
                    return
                if not self.first:
                    self.first = prompt[:4096]
                self.reply, self.question = "", False
            elif (event in ("AgentMessage", "agent_message") and kind == "event_msg"
                  or event == "message" and item.get("role") == "assistant") and _visible(item):
                new_reply = _content(item) or _text(item.get("message")) or self.reply
                if new_reply != self.reply or "questions" in item:
                    self.question = bool(item.get("questions"))
                self.reply = new_reply


@lru_cache(maxsize=512)
def _rollout(path, signature, header):
    """Bound reads even for a multi-GB transcript. Ignore partial last lines."""
    log = _Log()
    size = signature[2]
    with path.open("rb") as f:
        if header and size > _TAIL:
            if size <= _HEAD + _TAIL:
                data = f.read(size)
            else:
                for n, line in enumerate(f.read(_HEAD).splitlines()):
                    if (item := _object(line)):
                        log.accept(item, n)
                # Never splice an old answer from the header into a later turn.
                log = _Log(meta=log.meta, first=log.first, model=log.model)
                f.seek(size - _TAIL)
                data = f.read(_TAIL).partition(b"\n")[2]
        elif size > _TAIL:
            f.seek(size - _TAIL)
            data = f.read(_TAIL).partition(b"\n")[2]
        else:
            data = f.read(size)
        for n, line in enumerate(data.splitlines()):
            if (item := _object(line)):
                log.accept(item, n)
    return log


def _logs(root, threads):
    """Discover moved, archived and not-yet-indexed sessions as well as live ones."""
    files = {}
    indexed = {row.get("rollout_path"): key for key, row in threads.items()}
    for directory in (root / "sessions", root / "archived_sessions"):
        if not directory.is_dir() or directory.is_symlink():
            continue
        for path in directory.rglob("*.jsonl"):
            try:
                signature = _signature(path)
                if not signature:
                    continue
                match = _UUID.search(path.name)
                key = indexed.get(str(path)) or (match.group(1) if match else "")
                row = threads.get(key, {})
                log = _rollout(path, signature, not row or bool(row.get("agent_path")))
                key = key or _text(log.meta.get("id")) or _text(log.meta.get("session_id"))
                if not key or (key in files and files[key][1] >= signature[-1]):
                    continue
                files[key] = log, signature[-1], directory.name == "archived_sessions"
            except (OSError, ValueError, TypeError, RecursionError):
                continue
    return files


def _usage(row, log):
    # token_count is a *cumulative* snapshot. Cached inputs and reasoning
    # outputs are subsets, and adding successive snapshots double-counts.
    total = _number(row.get("tokens_used"))
    usage = log.totals or (log.record if not total or log.record.get("total_tokens") == total else {})
    if usage and _number(usage.get("total_tokens")) is not None:
        total = _number(usage["total_tokens"])
    fields = {"input": "input_tokens", "output": "output_tokens", "cached": "cached_input_tokens",
              "reasoning": "reasoning_output_tokens"}
    if total is None:
        note = "此会话未记录 Token 用量。"
    elif usage:
        note = "会话累计用量，输入包含缓存命中，输出包含推理。"
    else:
        note = "Codex 会话索引仅记录总量，暂无可核对的明细。"
    return total, {k: v for k, col in fields.items() if (v := _number(usage.get(col))) is not None}, note


def _status(raw, question, updated, now):
    if raw in ("failed", "error"):
        return "error", "最近一轮运行失败"
    if raw in ("interrupted", "aborted", "cancelled", "paused"):
        return "paused", "最近一轮被中断"
    if question or raw == "waiting":
        return "waiting", "有待答复的问题或审批"
    if raw in ("completed", "done"):
        return "done", "最近一轮已结束"
    if raw in ("inProgress", "in_progress", "running"):
        if not updated or now - updated > _STALE:
            return "unknown", "超过 30 分钟无新活动，未找到结束记录"
        return "running", "最近一轮仍在进行"
    return "unknown", "未找到明确的轮次状态"


def _plain(text):
    text = re.sub(r"\x60{3}.*?(?:\x60{3}|\Z)", " ", text, flags=re.S)
    text = re.sub(r"!?\[([^\]\n]{1,250})\]\([^\n)]*\)", r"\1", text)
    text = re.sub(r"https?://[^\s，。；]+", " ", text)
    text = re.sub(r"(?m)^\s*(?:#{1,6}\s*|[-+*>]\s+|\d+(?:[)、]\s*|\.\s+))", "", text)
    text = re.sub(r"(\*\*|__|\x60|~~)", "", text)
    return "\n".join(s.strip() for s in text.splitlines() if s.strip() and not s.startswith("|"))


def _clip(text, limit):
    if len(text) <= limit:
        return text
    cut = max((text.rfind(ch, limit // 2, limit) for ch in "。！？，；、,;!?\n "), default=-1)
    if cut < 0:
        cut = limit - 1
    return text[:cut].rstrip(".,，、： ") + "…"


def _title(raw, agent):
    raw = re.sub(r"https?://(?:www\.)?github\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)[^\s\u4e00-\u9fff]*",
                 r"\1 ", raw[:4096])
    lines = _plain(_redact(raw[:4096])).splitlines()
    for line in lines:
        if line.strip(" ：:") not in {"实验目标", "任务目标", "目标", "任务", "背景", "需求", "说明", "任务描述", "大任务"}:
            return _clip(re.split(r"[。；！？]|[，,]\s*(?:因为|请|要求|需要|我想)|\s+(?:因为|我想要)", line)[0] or line, 44)
    return _clip(agent, 44) if agent else "未命名会话"


def _summary(text, status):
    plain = _plain(text[:8192])
    match = re.search(r"(?:^|\n)(?:实验结果|本次结果|核心结论|结论|最新进展|当前进展|结果)[\s：:]+", plain)
    if match and plain[match.end():].strip() and plain[match.end():].lstrip()[0] not in "—–-·":
        plain = plain[match.end():]
    plain = re.split(r"\n(?:分析和见解|分析与见解|证据|下一步|详细报告)[\s：:]", plain)[0]
    plain = re.sub(r"^(?:大任务|任务目标|任务概述)[\s：:]+", "", plain)
    plain = " ".join(plain.split())
    prefix = {"error": "本轮出错。", "paused": "本轮中断。"}.get(status, "")
    if plain:
        for stop in re.finditer(r"[。！？]|[.!?](?=\s|$)", plain[:96]):
            if stop.end() >= 18:
                return prefix + plain[:stop.end()]
        return prefix + _clip(plain, 90)
    if text:
        rows = [s.strip() for s in text.splitlines() if s.strip().startswith("|")]
        if len(rows) >= 3 and re.fullmatch(r"[-:| ]+", rows[1]):
            columns = "、".join(c.strip(" *\x60") for c in rows[0].strip("|").split("|")[:4])
            return prefix + _clip(f"整理了 {len(rows) - 2} 行数据，包含{columns}等。", 80)
        return prefix + "本轮返回了代码、文本块或附件，详见完整答复。"
    return {"error": "本轮运行失败，未收到最终答复。", "paused": "本轮已中断，未收到最终答复。",
            "running": "正在运行，等待新的进展。", "waiting": "正在等待答复或审批。",
            "done": "本轮已结束，未记录文字答复。"}.get(status, "暂无可读的进展记录。")


def _task(home, db, key, row, log_info, names, projects, parents, local_dirs, now):
    log, mtime, archived = log_info
    meta = log.meta
    turn, msg = _history(db, key)
    source = _object(row.get("source")) or _object(meta.get("source"))
    spawn = _object(_object(source.get("subagent")).get("thread_spawn"))
    parent = _text(parents.get(key) or row.get("attached_thread_parent_id")
                   or meta.get("parent_thread_id") or spawn.get("parent_thread_id"))
    agent_path = _text(row.get("agent_path") or meta.get("agent_path") or spawn.get("agent_path"))
    agent = agent_path.split("/")[-1]
    is_agent = bool(parent or source.get("subagent") or agent_path.startswith("/root/"))
    nickname = _text(row.get("agent_nickname") or meta.get("agent_nickname") or spawn.get("agent_nickname"))
    raw = _text(row.get("name") or names.get(key) or row.get("title") or row.get("first_user_message"))
    if db and raw.casefold() in {"respond to hello", "respond to greeting", "clarify task", "new chat"}:
        with suppress(sqlite3.Error):
            prompt = db.execute(
                "SELECT substr(json_extract(item_json,'$.content[0].text'),1,500) FROM thread_items "
                "WHERE thread_id=? AND item_type='userMessage' ORDER BY rollout_ordinal DESC LIMIT 1", (key,),
            ).fetchone()
            if prompt and _text(prompt[0]):
                raw = _text(prompt[0])
    if not raw and not is_agent:
        raw = log.first
    tokens, usage, note = _usage(row, log)
    if not (raw or is_agent or turn or log.has_turn or log.reply or tokens):
        return None  # The client also records empty, never-used editor tabs.

    # Trust the projection unless a newer turn or terminal event has arrived
    # in the rollout while the SQLite writer is catching up.
    ended, started = _stamp(turn.get("completed_at")), _stamp(turn.get("started_at"))
    newer = bool(log.status and (not turn or log.status_time > max(ended, started)
                                 or (not ended and log.status != "inProgress" and log.turn == turn.get("turn_id"))))
    different = bool(log.turn and turn and log.turn != turn.get("turn_id"))
    db_ordinal = _number(turn.get("rollout_ordinal"))
    if different and db_ordinal is not None and log.turn_ordinal is not None:
        # A quick follow-up can begin in the exact second the last turn ended.
        newer = log.turn_ordinal > db_ordinal
    same = bool(log.turn and log.turn == turn.get("turn_id"))
    db_root = _text(turn.get("root_turn_id"))
    if newer or not turn:
        root_turn = log.root_turn or (db_root if same else "")
        turn_started = log.turn_started or (started if same else 0)
    else:
        root_turn = db_root or (log.root_turn if same else "")
        turn_started = started or (log.turn_started if same else 0)
    if same and db_root and log.root_turn and db_root != log.root_turn:
        root_turn = ""  # Contradictory snapshots cannot prove turn membership.
    if newer and (different or log.status == "inProgress" and turn.get("status") != "inProgress"):
        msg = {}
    state = log.status if newer else _text(turn.get("status")) or log.status
    finished = state in {"failed", "error", "completed", "done", "aborted", "interrupted", "cancelled"}
    updated = (log.status_time if newer else ended) if finished else 0
    updated = updated or max(started, log.last, _stamp(row.get("updated_at") or row.get("updated_at_ms"))) or mtime // 10**9
    created = _stamp(row.get("created_at") or row.get("created_at_ms") or meta.get("timestamp")) or None
    # An older on-disk answer must never be attributed to a newer database
    # turn (e.g. a failed rerun, before its final log lines have been flushed).
    use_log = newer or not turn or (not different and log.last >= started)
    reply = (log.reply if use_log else "") or (_content(msg) if _visible(msg) else "")
    truncated = len(reply) > 128 * 1024
    reply = _redact(reply[:128 * 1024 - 64] if truncated else reply)
    if truncated:
        reply += "\n\n［回复过长，其余内容请在原会话中查看。］"
    question = (use_log and log.question) or bool(msg.get("questions"))
    status, reason = _status(state, question, updated, now)
    title = _title(raw, agent or nickname)
    cwd = _text(row.get("cwd") or meta.get("cwd"))
    project, project_reason = _project(home, row, cwd, db, _text(projects.get(row.get("project_id"))),
                                       title, reply, local_dirs)
    return {
        "id": key, "provider": "codex", "source": "Codex", "title": title,
        "cwd": cwd, "project": project, "projectReason": project_reason,
        "status": status, "statusReason": reason, "createdAt": created, "updatedAt": updated,
        "tokens": tokens, "usage": usage, "tokenNote": note, "summary": _summary(reply, status),
        "model": _text(row.get("model")) or log.model, "artifact": "",
        "effort": _text(row.get("reasoning_effort")) or log.effort, "speed": log.speed,
        "archived": bool(row.get("archived")) or archived, "parentId": parent,
        "branchKind": "agent" if is_agent else "main", "inCurrentTurn": None,
        "turnStartedAt": turn_started or None,
        "lastMessage": reply, "agentName": nickname,
    }, root_turn


def _match_turns(tasks, roots):
    """Compare the latest child turn with the ultimate parent, even after reuse.

    The IDs are kept outside the task objects and never leave the collector.
    Active status is independent of whether this particular turn is current.
    """
    for key, task in tasks.items():
        if not task["parentId"] or not roots[key]:
            continue
        root = task
        seen = {key}
        while parent := root["parentId"]:
            if parent in seen or parent not in tasks:
                break
            seen.add(parent)
            root = tasks[parent]
        else:
            if root["branchKind"] == "main" and roots[root["id"]]:
                task["inCurrentTurn"] = roots[key] == roots[root["id"]]


def collect(home: Path) -> list[dict]:
    """Return one record per meaningful Codex thread, including archives."""
    home = Path(home).absolute()
    root = home / ".codex"
    if not root.is_dir():
        return []
    threads, projects, parents = _state(root)
    files = _logs(root, threads)
    names, local_dirs = {}, []
    with suppress(OSError):
        index = root / "session_index.jsonl"
        if (signature := _signature(index)):
            names = _index(index, signature)
    with suppress(OSError):
        local_dirs = [p.name for p in home.iterdir() if not p.name.startswith(".")
                      and p.name not in {"bin", "snap", "tmp", "Downloads"} and p.is_dir()]
    tasks, roots = {}, {}
    now = int(time.time())
    with _database(root, "thread_history", "thread_turns") as db:
        for key in threads.keys() | files.keys():
            try:
                record = _task(home, db, key, threads.get(key, {}), files.get(key, (_Log(), 0, False)),
                               names, projects, parents, local_dirs, now)
                if record:
                    tasks[key], roots[key] = record
            except (OSError, sqlite3.Error, ValueError, TypeError, RecursionError):
                continue  # One damaged session should not hide all other tasks.
    _match_turns(tasks, roots)
    return sorted(tasks.values(), key=lambda task: (-task["updatedAt"], task["id"]))
