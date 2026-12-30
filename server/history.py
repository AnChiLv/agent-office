"""Read a single thread's public text for the authenticated history viewer.

Only the caller's normalized Library task selects a source. No client-supplied
filename, query fragment, raw event, or tool arguments are returned.
"""
from __future__ import annotations

from collections import deque
from contextlib import closing, suppress
import json
import os
from pathlib import Path
import re
import sqlite3
import stat

from . import codex, gemini
from .public_text import body as _body, clean_text, redact as _redact, visible as _visible

_MAX_LINE = 16 * 1024**2
_MAX_DOCUMENT = 64 * 1024**2
_PAGE_CHARS = 1024**2
_SESSION = re.compile(r"[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,199}\Z")
_INDEX_CURSOR = re.compile(r"p([0-9]{1,19})\.([0-9]{1,19})\Z")
_MAX_INT = 2**63 - 1


def _file(home, path, *, directory=False):
    """Reject links (including parents), devices and files owned by another account."""
    with suppress(OSError, ValueError, RuntimeError):
        if path.is_relative_to(home) and path.resolve(strict=True) == path:
            info = path.stat(follow_symlinks=False)
            match = stat.S_ISDIR if directory else stat.S_ISREG
            if match(info.st_mode) and info.st_uid == os.geteuid():
                return info
    return None


def _open_log(path):
    # A file can be replaced between enumeration and opening. Verify the open
    # descriptor, including its owner, before consuming any bytes.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not (stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                and path.resolve(strict=True) == path and os.path.samestat(info, path.stat())):
            raise OSError("日志文件已变更")
        return os.fdopen(fd, "rb")
    except BaseException:
        os.close(fd)
        raise


def _json_lines(stream, page):
    """Read bounded records. Never reinterpret the end of a huge line as a record."""
    while raw := stream.readline(_MAX_LINE + 1):
        if len(raw) > _MAX_LINE:
            page.partial = True
            while raw and not raw.endswith(b"\n"):
                raw = stream.readline(65536)
            yield {}
            continue
        row = codex._object(raw)
        if not row and raw.strip():
            page.partial = True
        yield row


def _text(row):
    content = row.get("content")
    if isinstance(content, dict):
        if not _visible(content):
            return ""
        content = content.get("parts")
    if isinstance(content, list):
        return "\n".join(
            part["text"] for part in content if isinstance(part, dict)
            and part.get("type") in (None, "text", "Text", "input_text", "output_text")
            and not any(k in part for k in ("functionCall", "functionResponse", "inlineData", "fileData"))
            and isinstance(part.get("text"), str) and _visible(part)
        )
    for value in (content, row.get("text"), row.get("message")):
        if isinstance(value, str) and value:
            return value
    return ""


class _Page:
    """Walk a complete Codex index backwards, or stream other sources forward.

    Both cursors survive new turns appended while reading. Retain only a
    bounded window. Return a very long message whole on its own page.
    """
    def __init__(self, end, limit, anchor=None):
        self.end, self.limit = end, limit
        self.anchor, self.more = anchor, None
        self.count = self.chars = 0
        self.rows = deque()
        self.partial = False
        self.previous = None

    @property
    def full(self):
        return self.more is not None or self.end is not None and self.count >= self.end

    def add(self, kind, text, timestamp=None, mirror="", position=None):
        if self.full or not isinstance(text, str) or not text:
            return
        user = kind == "prompt"
        text = _body(text, user)
        if not text:
            return
        # A single Codex answer can occur as an event, response_item and
        # task_complete. Preserve repeated text from distinct turns.
        if mirror and self.previous:
            origin, prior_user, prior_text = self.previous
            if origin != mirror and prior_user == user and prior_text == text:
                return
        self.previous = (mirror, user, text)
        if position and self.rows and (self.count >= self.limit or self.chars + len(text) > _PAGE_CHARS):
            self.more = f"p{position[0]}.{position[1]}"
            return
        self.count += 1
        append = self.rows.appendleft if position else self.rows.append
        append(dict(role="user" if user else "assistant", kind=kind, text=text, at=gemini._time(timestamp)))
        self.chars += len(text)
        while len(self.rows) > 1 and (len(self.rows) > self.limit or self.chars > _PAGE_CHARS):
            self.drop_oldest()

    def drop_oldest(self):
        self.chars -= len(self.rows.popleft()["text"])

    def result(self):
        if (self.end is not None and not self.full) or (self.anchor and not self.rows):
            return {"messages": [], "cursor": None, "partial": True}
        start = self.count - len(self.rows)
        rows = [dict(row, text=_redact(row["text"])) for row in self.rows]
        return {"messages": rows, "cursor": self.more or (str(start) if start else None),
                "partial": self.partial}


class _BriefPage(_Page):
    """Keep the objective and latest instructions even after many progress events."""
    def __init__(self):
        super().__init__(None, 80)
        self.first = None
        self.recent = deque(maxlen=5)

    def remember(self, row):
        if row["role"] != "user":
            return
        text = _redact(row["text"])
        if len(text) > 6000:
            text = text[:4000] + "…［略］…" + text[-1995:]
        kept = dict(row, text=text)
        if self.first is None:
            self.first = kept
        else:
            self.recent.append(kept)

    def drop_oldest(self):
        self.remember(self.rows[0])
        super().drop_oldest()

    def result(self):
        page = super().result()
        if self.first:
            page["messages"] = [self.first, *self.recent, *page["messages"]]
            page["partial"] = True
        return page

    def earlier_prompts(self, db, sid, cutoff, stamp, boundary):
        # The main viewer reads a complete SQLite index backwards. Look up
        # only older user items in that same read snapshot and fork boundary.
        prompts = {}
        for direction, limit in (("ASC", 1), ("DESC", self.recent.maxlen)):
            query = (
                f"SELECT rollout_ordinal, rowid, {stamp}, "
                "CASE WHEN length(CAST(item_json AS BLOB))<=? THEN item_json END "
                "FROM thread_items WHERE thread_id=? AND item_type='userMessage' "
                "AND rollout_ordinal >= ? AND (rollout_ordinal,rowid) <= (?,?) "
                f"ORDER BY rollout_ordinal {direction}, rowid {direction} LIMIT 48")
            seen = 0
            for ordinal, rid, at, raw in db.execute(query, (_MAX_LINE, sid, cutoff, *boundary)):
                item = codex._object(raw)
                if type(ordinal) is not int or type(rid) is not int or item.get("type") not in (None, "userMessage"):
                    continue
                one = _Page(None, 1)
                _codex_item(one, item, "user", at, "projection")
                if one.rows:
                    prompts[ordinal, rid] = one.rows[0]
                    seen += 1
                    if seen == limit:
                        break
        for pos in sorted(prompts):
            self.remember(prompts[pos])


def _codex_item(page, item, who, at, mirror, position=None):
    if not _visible(item):
        return
    role = item.get("role")
    if role is not None and role != who:
        return
    progress = item.get("phase") == "commentary" or item.get("channel") == "commentary"
    kind = "prompt" if who == "user" else "progress" if progress else "answer"
    page.add(kind, _text(item), at, mirror, position)


def _rollout(home, root, sid):
    """Choose by exact session ID and confirm the header when one exists."""
    candidates = []
    for folder in (root / "sessions", root / "archived_sessions"):
        if not _file(home, folder, directory=True):
            continue
        for path in folder.rglob("*.jsonl"):
            suffix = codex._UUID.search(path.name)
            exact = path.stem == sid or bool(suffix and suffix[1] == sid)
            if not exact and suffix:
                continue
            st = _file(home, path)
            if st:
                candidates.append((exact, st.st_mtime_ns, path))
    for exact, _, path in sorted(candidates, reverse=True):
        with _open_log(path) as stream:
            header = codex._object(stream.readline(_MAX_LINE))
        meta = codex._object(header.get("payload")) if header.get("type") == "session_meta" else {}
        uid = meta.get("id") or meta.get("session_id")
        if uid == sid or (not uid and exact):
            return path, codex._number(meta.get("subagent_history_start_ordinal")) or 0
    return None, 0


def _projection(home, root, sid, cutoff, page, log_size):
    """Prefer the public item index over parsing large raw Codex rollouts."""
    databases = [p for p in root.glob("thread_history_*.sqlite") if p.stem.split("_")[-1].isdigit()]
    for db_path in sorted(databases, key=lambda p: int(p.stem.split("_")[-1]), reverse=True):
        if not _file(home, db_path):
            continue
        wal, shm = [db_path.with_name(db_path.name + suffix) for suffix in ("-wal", "-shm")]
        uri = db_path.as_uri() + "?mode=ro"
        if not (_file(home, wal) and _file(home, shm)):
            uri += "&immutable=1"
        with suppress(sqlite3.Error), closing(sqlite3.connect(uri, uri=True, timeout=.15)) as db:
            db.execute("PRAGMA query_only=ON")
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("BEGIN")
            if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_items'").fetchone():
                continue
            columns = {r[1] for r in db.execute("PRAGMA table_info(thread_items)")}
            stamp = "created_at_ms" if "created_at_ms" in columns else "NULL"
            offset = None
            with suppress(sqlite3.Error):
                state = db.execute("SELECT next_rollout_byte_offset FROM thread_history_projection_state "
                                   "WHERE thread_id=?", (sid,)).fetchone()
                if state:
                    offset = codex._number(state[0])
            # Most chat logs are fully projected. Seek directly to the first
            # older item and stop after one page. If the writer is behind,
            # stream its prefix once and append only the unindexed log tail.
            reverse = page.anchor is not None or (
                page.end is None and (log_size is None or offset in (None, log_size)))
            direction = "DESC" if reverse else "ASC"
            query = (
                f"SELECT rollout_ordinal, rowid, item_type, {stamp}, "
                "CASE WHEN length(CAST(item_json AS BLOB))<=? THEN item_json END "
                "FROM thread_items WHERE thread_id=? AND item_type IN ('userMessage','agentMessage') "
                "AND rollout_ordinal >= ? AND (rollout_ordinal,rowid) <= (?,?) "
                f"ORDER BY rollout_ordinal {direction}, rowid {direction}")
            anchor = page.anchor or (_MAX_INT, _MAX_INT)
            for ordinal, rid, item_type, at, raw in db.execute(query, (_MAX_LINE, sid, cutoff, *anchor)):
                item = codex._object(raw)
                if not item or type(ordinal) is not int or type(rid) is not int:
                    page.partial = True
                    continue
                if item.get("type") not in (None, item_type):
                    continue
                who = "user" if item_type == "userMessage" else "assistant"
                _codex_item(page, item, who, at, "projection", (ordinal, rid) if reverse else None)
                if page.full:
                    break
            if reverse and page.more and isinstance(page, _BriefPage):
                page.earlier_prompts(db, sid, cutoff, stamp, (ordinal, rid))
            return offset
    return None


def _codex_log(stream, page, cutoff, sid):
    for index, row in enumerate(_json_lines(stream, page)):
        if page.full:
            return
        ordinal = codex._number(row.get("ordinal"))
        if (index if ordinal is None else ordinal) < cutoff:
            continue
        channel = row.get("type")
        if channel not in ("event_msg", "response_item") or not _visible(row):
            continue
        payload = codex._object(row.get("payload"))
        if not _visible(payload) or payload.get("thread_id") not in (None, "", sid):
            continue
        kind = payload.get("type")
        at = row.get("timestamp") or payload.get("completed_at_ms")
        if channel == "response_item":
            role = payload.get("role")
            if kind == "message" and role in ("user", "assistant"):
                _codex_item(page, payload, role, at, "response")
        elif kind in ("task_started", "turn_started"):
            page.previous = None
        elif kind in ("task_complete", "turn_complete"):
            page.add("answer", payload.get("last_agent_message"), at or payload.get("completed_at"), "complete")
        else:
            mirror = "item" if kind == "item_completed" else "event"
            item = codex._object(payload.get("item")) if kind == "item_completed" else payload
            typ = item.get("type")
            if typ in ("UserMessage", "userMessage", "user_message"):
                _codex_item(page, item, "user", at, mirror)
            elif typ in ("AgentMessage", "agentMessage", "agent_message"):
                _codex_item(page, item, "assistant", at, mirror)


def _codex(home, sid, page):
    root = home / ".codex"
    if not _file(home, root, directory=True):
        return
    log, cutoff = _rollout(home, root, sid)
    offset = _projection(home, root, sid, cutoff, page, log.stat().st_size if log else None)
    if not log or page.full or page.anchor:
        return
    # An older projection might have no byte cursor at all. Do not mix a
    # complete projection with a second, duplicated copy of the same log.
    if page.count and offset is None:
        return
    with _open_log(log) as stream:
        if offset and page.count:
            stream.seek(offset - 1)
            if stream.read(1) != b"\n":
                page.partial = True
                return
            cutoff = 0  # The indexed prefix has already passed the fork boundary.
        _codex_log(stream, page, cutoff, sid)


def _emit(page, items):
    # Some records lack timestamps. Retain source order in that case.
    rows = list(items.values())
    if all(r[2] for r in rows):
        rows.sort(key=lambda r: r[2])
    for row in rows:
        page.add(*row)
        if page.full:
            break


def _antigravity(home, sid, page):
    logs = home / ".gemini" / "antigravity" / "brain" / sid / ".system_generated" / "logs"
    for name in ("transcript_full.jsonl", "transcript.jsonl"):
        path = logs / name
        if not _file(home, path):
            continue
        items = {}
        with _open_log(path) as stream:
            for line, row in enumerate(_json_lines(stream, page)):
                typ = row.get("type")
                if typ not in ("USER_INPUT", "PLANNER_RESPONSE"):
                    continue
                user = typ == "USER_INPUT"
                source = str(row.get("source") or "").upper()
                sources = ("", "USER", "USER_EXPLICIT") if user else ("", "MODEL", "ASSISTANT")
                index = gemini._count(row.get("step_index"))
                when = row.get("created_at")
                at = gemini._time(when)
                key = (typ, index, str(when)) if index is not None and at else line
                if source not in sources or not _visible(row):
                    items.pop(key, None)
                    continue
                progress = bool(row.get("tool_calls")) or row.get("phase") == "commentary"
                body = _text({"content": row.get("content")})
                if body:
                    items[key] = ("prompt" if user else "progress" if progress else "answer", body, at)
        _emit(page, items)
        if name == "transcript.jsonl":
            page.partial = True
        return


def _cli_record(path, sid, page):
    """Merge Gemini CLI snapshots by message ID. Do not retain raw tool fields."""
    items = {}
    with _open_log(path) as stream:
        if path.suffix == ".json":
            if os.fstat(stream.fileno()).st_size > _MAX_DOCUMENT:
                page.partial = True
                return None
            records = [codex._object(stream.read(_MAX_DOCUMENT))]
        else:
            records = _json_lines(stream, page)
        identity = ""
        for line, record in enumerate(records):
            if record.get("type") not in (None, "session", "message", "messages", "user", "gemini", "assistant"):
                continue
            if record.get("sessionId"):
                identity = str(record["sessionId"]).strip()
                if identity != sid:
                    return None
            messages = gemini._list(record.get("messages")) or [record.get("message", record)]
            for index, row in enumerate(messages):
                if not isinstance(row, dict):
                    continue
                key = gemini._str(row.get("id")) or (line, index)
                typ = row.get("type")
                if not _visible(row) or not _visible(record):
                    items.pop(key, None)
                    continue
                if typ not in ("user", "gemini", "assistant"):
                    continue
                prior = items.get(key, (None, "", None))
                at = gemini._time(row.get("timestamp")) or prior[2]
                if "content" not in row and prior[0]:
                    items[key] = (prior[0], prior[1], at)
                    continue
                progress = bool(row.get("toolCalls")) or row.get("phase") == "commentary"
                kind = "prompt" if typ == "user" else "progress" if progress else "answer"
                items[key] = (kind, _text({"content": row.get("content")}), at)
    if (identity or path.stem) != sid:
        return None
    return items


def _cli(home, sid, page):
    folder = home / ".gemini" / "tmp"
    if not _file(home, folder, directory=True):
        return
    choices = []
    # The filename may contain only a short ID. Reuse the collector's
    # mtime-keyed metadata to identify a session, then verify it when opened.
    for project in gemini._files(folder, "*"):
        chats = project / "chats"
        if not _file(home, chats, directory=True):
            continue
        for path in gemini._files(chats, "session-*.json*"):
            st = _file(home, path)
            if not st or path.suffix not in (".json", ".jsonl"):
                continue
            info = gemini._read_events(path, True)
            identity = gemini._str(info.get("meta", {}).get("sessionId")) or path.stem
            if identity == sid:
                choices.append((info.get("updated") or int(st.st_mtime), st.st_mtime_ns, path))
    for _, _, path in sorted(choices, reverse=True):
        if items := _cli_record(path, sid, page):
            _emit(page, items)
            return


def history(home: Path, task: dict, cursor=None, limit=30) -> dict:
    """Return one chronologically ordered page, newest first across requests."""
    if type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError("每页可读取 1 到 100 条消息")
    end = anchor = None
    if cursor is not None:
        if isinstance(cursor, str) and re.fullmatch(r"[1-9][0-9]{0,11}", cursor):
            end = int(cursor)
        elif (task.get("provider") == "codex" and isinstance(cursor, str)
              and (match := _INDEX_CURSOR.fullmatch(cursor)) and max(map(int, match.groups())) <= _MAX_INT):
            anchor = tuple(map(int, match.groups()))
        else:
            raise ValueError("历史记录页码无效，请重新打开会话")
    return _read(home, task, _Page(end, limit, anchor))


def briefing_history(home: Path, task: dict) -> dict:
    """Side requests only. Never used for the viewer's page or export API."""
    return _read(home, task, _BriefPage())


def _read(home, task, page):
    sid = task.get("id")
    if not isinstance(sid, str) or not _SESSION.fullmatch(sid):
        return page.result()
    home = Path(home).absolute()
    try:
        if task.get("provider") == "codex":
            _codex(home, sid, page)
        elif task.get("provider") == "gemini":
            if task.get("source") == "Gemini CLI":
                _cli(home, sid, page)
            elif task.get("source") == "Antigravity":
                _antigravity(home, sid, page)
    except (OSError, sqlite3.Error, ValueError, OverflowError, RecursionError):
        page.partial = True
    return page.result()
