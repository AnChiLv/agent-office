"""Bind a follow-up to the latest verified start in one Codex rollout.

A dashboard status, a final-looking answer or a stale SQL projection cannot
authorize dispatch. Read only the selected session, including its live tail.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
import os
from pathlib import Path
import re

from . import codex
from .controls import stamp
from .engines import UUID
from .history import _file, _open_log, _MAX_LINE
from .library import make_key
from .public_text import visible

_BLOCK = 256 * 1024
_MAX_SCAN = 512 * 1024**2
_ID = re.compile(r"[a-zA-Z0-9_.:-]{1,160}\Z")
_START = ("task_started", "turn_started")
_COMPLETE = ("task_complete", "turn_complete")
_STOP = ("turn_aborted", "turn_failed", "task_aborted", "task_failed", "turn_interrupted")
_REQUEST = {"request_user_input": "input", "exec_approval_request": "approval",
            "apply_patch_approval_request": "approval", "elicitation_request": "elicitation"}
_REPLY = {"user_input": "input", "approval_response": "approval", "elicitation_response": "elicitation"}


@dataclass(frozen=True)
class Proof:
    token: str = ""
    turn_id: str = ""
    state: str = "unknown"
    source: str = ""


def _signature(info):
    if not info or info.st_mode & 0o002 or info.st_nlink != 1:
        raise ValueError("untrusted rollout")
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _backwards(stream, first, size):
    """Yield complete records with absolute byte positions, stopping at the scan cap."""
    floor = max(first, size - _MAX_SCAN)
    pos = end = size
    while pos > floor:
        base = max(floor, pos - _BLOCK)
        stream.seek(base)
        block = stream.read(pos - base)
        if len(block) != pos - base or (pos == size and not block.endswith(b"\n")):
            raise ValueError("incomplete rollout")
        cut = len(block)
        while cut:
            idx = block.rfind(b"\n", 0, cut)
            if idx < 0 and base != first:
                break
            offset = base + idx + 1
            cut = max(idx, 0)
            if offset == size:
                continue
            if end - offset > _MAX_LINE:
                raise ValueError("oversized record")
            if end <= pos:
                raw = block[offset - base:end - base]
            else:
                # One line straddles a block boundary. Read it only once more.
                stream.seek(offset)
                raw = stream.read(end - offset)
            yield offset, codex._object(raw)
            end = offset
        pos = base


@dataclass
class _Cursor:
    # Each value is replaced as a unit. A concurrent reader may use an older
    # checkpoint, which merely means validating more of the append-only log.
    checkpoint: tuple = ()


@lru_cache(maxsize=64)
def _cursor(path, identity, header_digest):
    return _Cursor()


def _edge(stream, size):
    length = min(size, 4096)
    return sha256(os.pread(stream.fileno(), length, size - length)).digest()


def _records(stream, size, cursor):
    first = stream.tell()
    point = cursor.checkpoint
    if point:
        previous, start, edge, last_ordinal = point
        if (first <= start < previous < size and size - previous <= _MAX_SCAN
                and _edge(stream, previous) == edge):
            # The previously verified suffix was an open turn with no outstanding
            # questions. Read only appended records, then recheck its start.
            for offset, row in _backwards(stream, previous, size):
                n = row.get("ordinal")
                if last_ordinal is not None and type(n) is int and n <= last_ordinal:
                    raise ValueError("non-monotonic append")
                yield offset, row
            stream.seek(start)
            raw = stream.readline(_MAX_LINE + 1)
            if len(raw) <= _MAX_LINE and raw.endswith(b"\n"):
                yield start, codex._object(raw)
            return
    yield from _backwards(stream, first, size)


def _latest(stream, size, key, sid, cwd, identity, source, cursor):
    unknown = Proof(source=source)
    terminal = ordinal = newest = None
    tid = ""
    activity = False
    answered = Counter()
    for offset, row in _records(stream, size, cursor):
        kind, data = row.get("type"), row.get("payload")
        if not isinstance(kind, str) or not isinstance(data, dict) or kind == "session_meta":
            return unknown
        if "ordinal" in row:
            n = row["ordinal"]
            if type(n) is not int or n < 0 or (ordinal is not None and n >= ordinal):
                return unknown
            ordinal = n
            if newest is None:
                newest = n
        event = data.get("type") if kind == "event_msg" else None
        if kind in ("turn_context", "event_msg"):
            if data.get("thread_id") not in (None, "", sid):
                return unknown
            if kind == "turn_context" and data.get("cwd") not in (None, cwd):
                return unknown
            if data.get("turn_id"):
                if tid and data["turn_id"] != tid:
                    return unknown
                tid = data["turn_id"]
        if event in _START:
            if (not isinstance(tid, str) or not _ID.fullmatch(tid) or tid != data.get("turn_id")
                    or not visible(row) or not visible(data)):
                return unknown
            start = data.get("started_at")
            token = stamp((key, tid, cwd, source, identity, offset, row.get("ordinal"), start, row.get("timestamp")))
            state = "running"
            if terminal:
                end_start = terminal.get("started_at")
                if start is not None and end_start is not None and start != end_start:
                    return unknown
                ended = codex._stamp(terminal.get("completed_at"))
                if ended and ended < codex._stamp(start):
                    return unknown
                if terminal["type"] in _STOP or terminal.get("error"):
                    state = "paused"
                elif not codex._text(terminal.get("last_agent_message")):
                    return unknown
                else:
                    state = "done"
            if state == "running":
                cursor.checkpoint = (size, offset, _edge(stream, size), newest)
            return Proof(token, tid, state, source)
        if event in _COMPLETE or event in _STOP:
            # Walking backwards, activity encountered before the terminal
            # means work was recorded *after* it. Never replay that turn.
            if activity or terminal or not data.get("turn_id") or not visible(row) or not visible(data):
                return unknown
            terminal = data
        elif event in _REPLY or event in _REQUEST:
            ref = data.get("call_id") or data.get("request_id") or data.get("id")
            if event in _REPLY:
                answered[_REPLY[event], ref] += 1
            else:
                answered[_REQUEST[event], ref] -= 1
                if answered[_REQUEST[event], ref] < 0:
                    return unknown
        elif data.get("questions") or codex._object(data.get("item")).get("questions"):
            if not any(name == "input" and n for (name, _), n in answered.items()):
                return unknown
        if kind != "token_usage_record" and event != "token_count":
            activity = True
    return unknown


@lru_cache(maxsize=128)
def _inspect(path, signature, key, sid, cwd):
    # Only cache short proofs and file identities. Never retain message bodies.
    with _open_log(path) as stream:
        if _signature(os.fstat(stream.fileno())) != signature:
            return Proof()
        raw = stream.readline(_MAX_LINE + 1)
        if len(raw) > _MAX_LINE or not raw.endswith(b"\n"):
            return Proof()
        header = codex._object(raw)
        meta = header.get("payload")
        if header.get("type") != "session_meta" or not isinstance(meta, dict):
            return Proof()
        ids = [meta[k] for k in ("id", "session_id") if k in meta]
        source = meta.get("source", "")
        if (not ids or any(v != sid for v in ids) or meta.get("cwd") != cwd
                or meta.get("parent_thread_id") or meta.get("subagent_history_start_ordinal")
                or meta.get("agent_path") not in (None, "", "/root")
                or not isinstance(source, str) or (source and not _ID.fullmatch(source))
                or source.lower().startswith("subagent")):
            return Proof()
        cursor = _cursor(path, signature[:2], sha256(raw).digest())
        return _latest(stream, signature[2], key, sid, cwd, signature[:2], source, cursor)


def inspect_turn(home: Path, task: dict) -> Proof:
    """Require a normalized, unarchived Codex main task with a matching private log."""
    if not isinstance(task, dict):
        return Proof()
    sid, key, cwd = task.get("id"), task.get("key"), task.get("cwd")
    if (task.get("provider") != "codex" or task.get("source") != "Codex"
            or task.get("archived") or task.get("parent") or task.get("branchKind") != "main"
            or not isinstance(sid, str) or not UUID.fullmatch(sid) or make_key("codex", sid) != key
            or not isinstance(cwd, str) or not Path(cwd).is_absolute() or ".." in Path(cwd).parts):
        return Proof()
    try:
        home = Path(home).absolute()
        folder = home / ".codex" / "sessions"
        if not _file(home, folder, directory=True):
            return Proof()
        # Enumerate names only. Never inspect other threads' headers or fall
        # back to an archived copy when an active file disappears.
        paths = (p for p in folder.rglob("*" + sid + ".jsonl") if p.stem == sid or p.stem.endswith("-" + sid))
        path = next(paths, None)
        if path is None or next(paths, None) is not None:
            return Proof()
        signature = _signature(_file(home, path))
        result = _inspect(path, signature, key, sid, cwd)
        if _signature(_file(home, path)) == signature:
            return result
    except (OSError, ValueError, TypeError, RuntimeError, OverflowError):
        pass
    return Proof()
