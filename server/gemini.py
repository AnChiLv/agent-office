"""Read local Antigravity and Gemini CLI records. No subprocesses, RPCs or model calls."""

from __future__ import annotations

import json
import re
import sqlite3
import time
from contextlib import closing, suppress
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from urllib.parse import unquote, urlsplit

from .public_text import visible as _visible


def _str(value):
    return value.strip() if isinstance(value, str) else ""


def _dict(value):
    return value if isinstance(value, dict) else {}


def _list(value):
    return value if isinstance(value, list) else []


def _count(value):
    return value if type(value) is int and 0 <= value < 2**53 else None


def _time(value):
    """Accept ISO timestamps with Go-style nanoseconds and Unix s/ms/us/ns."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if not 0 < value < 10**21:
            return None
        while value > 10**11:
            value /= 1000
        return int(value)
    value = _str(value)
    if value.isdecimal() and len(value) <= 21:
        return _time(int(value))
    with suppress(ValueError, OverflowError, OSError):
        value = re.sub(r"(?<=:\d\d)\.\d+", "", value).replace("Z", "+00:00")
        date = datetime.fromisoformat(value)
        stamp = (date if date.tzinfo else date.replace(tzinfo=timezone.utc)).timestamp()
        if stamp > 0:
            return int(stamp)
    return None


def _path(value):
    value = _str(value)
    if value.startswith("file:"):
        try:
            uri = urlsplit(value)
        except ValueError:
            return ""
        if uri.netloc not in ("", "localhost"):
            return ""
        value = unquote(uri.path)
    return value if value.startswith("/") and not re.search(r"[\x00-\x1f\ud800-\udfff]", value) else ""


def _json(text):
    with suppress(ValueError, UnicodeError, RecursionError):
        return json.loads(text)
    return None


def _read(path, limit=256 * 1024):
    with suppress(OSError):
        if not path.is_symlink() and path.is_file() and path.stat().st_size <= limit:
            return path.read_text(encoding="utf-8", errors="replace")
    return ""


def _files(path, pattern):
    if path.is_dir() and not path.is_symlink():
        with suppress(OSError):
            for f in path.glob(pattern):
                if not f.is_symlink():
                    yield f


def _json_lines(path):
    # Avoid retaining complete transcripts (tool output can be very large).
    with path.open("rb") as f:
        limit = 8 * 1024**2
        while line := f.readline(limit):
            if len(line) == limit:
                while line and not line.endswith(b"\n"):
                    line = f.readline(limit)
                continue
            event = _json(line)
            if isinstance(event, dict):
                yield event


def _clean(value):
    # Keep credentials and tool metadata out of rendered text, even when quoted.
    value = re.sub(r"(?si)<(?:thinking|think|analysis|additional_metadata|system_message)\b[^>]*>.*?(?:</(?:thinking|think|analysis|additional_metadata|system_message)>|\Z)", "", _str(value))
    value = re.sub(r"(?i)\b(?:sk-[\w-]{12,}|AIza[\w-]{20,}|gh[pousr]_[\w-]{16,}|ya29\.[\w.-]{12,}|Bearer\s+[\w.-]{8,})", "[已隐藏]", value)
    value = re.sub(r"""(?i)((?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|secret|密钥|密码)["']?\s*[:=]\s*["']?)[^\s"'，。；]+""", r"\1[已隐藏]", value)
    return re.sub(r"[\x00-\x08\x0b-\x1f\x7f\ud800-\udfff]", "", value).strip()


def _limit_reply(value):
    body = _clean(value[:102400])
    if len(value) > 102400:
        body += "\n\n［回复过长，其余内容请在原会话中查看。］"
    return body


def _brief(value, limit=96):
    """Extract one short visible result, preserving qualifications and negative results."""
    value = re.sub(r"(?s)```.*?(?:```|\Z)", " ", _clean(value[:32768]))
    value = re.sub(r"!?\[([^\]]{1,200})\]\([^)]*\)", r"\1", value)
    value = re.sub(r"(?m)^[ \t]*(?:#+[ \t]+|>+[ \t]+)?(?:(?:[-+*]|\d+\.)[ \t]+)?", "", value)
    value = re.sub(r"(?m)^[-|: ]{2,}$", "", value)
    value = re.sub(r"\*\*([^*\n]{1,300})\*\*", r"\1", value.replace("`", ""))
    value = re.sub(r"(?<!\w)\*([^*\n]{1,300})\*(?!\w)", r"\1", value)
    value = re.sub(r"(?m)^\s*[👉📄✅]+\s*", "", value)
    value = re.sub(r"（[^（）\n]{0,60}(?:对应|路径|位置)[^（）\n]{0,60}/(?:home|data)/[^（）\n]{0,160}）", "", value)
    lines = [line.strip() for line in value.splitlines() if line.strip()]
    if not lines:
        return ""
    if len(lines) >= 2 and re.search(r"[至到在][：:]$", lines[0]):
        value = lines[0] + lines[1]
    elif len(lines[0]) >= 24:
        value = lines[0]
    elif len(lines) >= 2 and lines[0].endswith(("：", ":")):
        value = lines[0] + lines[1]
    else:
        value = " ".join(lines[:3])
    value = re.sub(r"\s+", " ", value).strip(" ：:")
    for stop in re.finditer(r"(?i)[。！？]|(?<!vs)(?<!e\.g)(?<!i\.e)[.!?](?=\s|$)", value):
        if 15 <= stop.end() <= limit:
            return value[:stop.end()]
    if len(value) > limit:
        value = re.sub(r"(?<![\w/])/(?:home|data|mnt|Users)/[^\s/]+/", "…/", value)
    if len(value) <= limit:
        return value
    cut = max((m.start() for m in re.finditer(r"[，、；：, ]", value[:limit - 1])), default=0)
    return value[:cut if cut >= limit * .62 else limit - 1].rstrip(" /") + "…"


def _user(value):
    value = _str(value)
    request = re.search(r"(?is)<USER_REQUEST>(.*?)</USER_REQUEST>", value)
    if request:
        return _clean(request.group(1))
    return _clean(value.split("<ADDITIONAL_METADATA>")[0])


def _index(directory):
    """Read just the public index columns. Do not read opaque conversation payloads."""
    rows = {}
    db = directory / "conversation_summaries.db"
    if db.is_symlink() or not db.is_file():
        return rows
    # An existing WAL and shared index can be queried read-only. Otherwise
    # immutable mode prevents SQLite from creating side files in the profile.
    wal = db.with_name(db.name + "-wal")
    shm = db.with_name(db.name + "-shm")
    uri = db.absolute().as_uri() + "?mode=ro"
    if not all(p.is_file() and not p.is_symlink() for p in (wal, shm)):
        uri += "&immutable=1"
    with suppress(sqlite3.Error, OSError), closing(sqlite3.connect(uri, uri=True, timeout=0.1)) as con:
        con.execute("PRAGMA query_only=ON")
        con.execute("PRAGMA trusted_schema=OFF")
        with suppress(sqlite3.Error):
            allowed = ("conversation_id", "title", "preview", "last_modified_time",
                       "workspace_uris", "status", "project_id", "agent_name",
                       "parent_conversation_id", "killed", "archived", "created_at")
            names = {r[1] for r in con.execute("PRAGMA table_info(conversation_summaries)")}
            columns = [name for name in allowed if name in names]
            for row in con.execute(f"SELECT {','.join(columns)} FROM conversation_summaries"):
                item = dict(zip(columns, row))
                rows[_str(item.get("conversation_id"))] = item
        with suppress(sqlite3.Error):
            for sid, parent in con.execute("SELECT conversation_id, parent_id FROM conversation_parents"):
                row = rows.setdefault(sid, {})
                if not row.get("parent_conversation_id"):
                    row["parent_conversation_id"] = parent
        with suppress(sqlite3.Error):
            for sid, archived in con.execute("SELECT conversation_id, archived FROM conversations_fts WHERE chunk_index = -1"):
                rows.setdefault(sid, {}).setdefault("archived", archived)
    return rows


def _projects(root):
    mapping = {}
    if (root / "config").is_symlink():
        return mapping
    for f in _files(root / "config" / "projects", "*.json"):
        data = _dict(_json(_read(f)))
        for entry in _list(_dict(data.get("projectResources")).get("resources")):
            folder = _path(_dict(entry).get("folderUri"))
            if folder:
                mapping[_str(data.get("id")) or f.stem] = (folder, _clean(data.get("name")))
                break
    return mapping


def _annotations(directory, rows, session_ids):
    """Recover user-visible titles of side questions, often missing in the index."""
    quoted = r'"(?:[^"\\]|\\.)*"'
    parents = {_str(row.get("parent_conversation_id")) for row in rows.values()}
    for file in _files(directory / "annotations", "*.pbtxt"):
        if file.stem not in session_ids and file.stem not in parents:
            continue
        source = _read(file)
        title = re.match(r"\s*title:\s*(" + quoted + ")", source)
        row = rows.setdefault(file.stem, {}) if file.stem in session_ids else {}
        if title and file.stem in session_ids and not row.get("title"):
            row["title"] = _str(_json(title[1]))
        field = r"side_question_titles:\s*\{\s*key:\s*(" + quoted + r")\s+value:\s*(" + quoted + r")\s*\}"
        for pair in re.finditer(field, source):
            sid = _str(_json(pair[1]))
            if sid not in session_ids or sid == file.stem:
                continue
            child = rows.setdefault(sid, {})
            # A parent link alone does not distinguish an agent from a
            # side question. Require an explicit, matching annotation.
            if child.get("_agent_descriptor") or child.get("parent_conversation_id") not in (None, "", file.stem):
                continue
            if not child.get("title"):
                child["title"] = _str(_json(pair[2]))
            child["parent_conversation_id"] = file.stem
            child["_side_question"] = True


def _usage(events, cli=False):
    if not events:
        return None, {}, ""
    result = {}
    for key in ("input", "output", "cached", "reasoning"):
        series = [entry[key] for entry in events if entry.get(key) is not None]
        if series:
            result[key] = sum(series)
    totals = [v["total"] for v in events if v.get("total") is not None]
    total = sum(totals) if totals else None
    note = ("按 Gemini CLI 记录的各次总量相加，缓存已包含在输入中。" if cli
            else "按日志累计输入、缓存读取和输出。此处输入已包含缓存读取。")
    if not totals:
        note = "日志没有提供完整的 Token 总量。"
    elif len(totals) < len(events):
        note += "部分调用缺少总量，只统计已知部分。"
    return total, result, note


def _antigravity_events(path):
    events = {}
    last = {}
    model = request = text = ""
    first = updated = last_time = text_time = model_time = 0
    turn_started = None
    for event in _json_lines(path):
        ts = _time(event.get("created_at")) or 0
        if ts:
            first = min(first or ts, ts)
            updated = max(updated, ts)
        kind = event.get("type")
        if kind == "SYSTEM_MESSAGE" or not isinstance(kind, str):
            continue
        calls = _list(event.get("tool_calls"))
        body = ""
        if kind == "USER_INPUT":
            if not _visible(event):
                continue
            if not ts or ts >= (turn_started or 0):
                turn_started = ts or None
            if not request:
                request = _user(event.get("content"))[:4096]
            # User follow-ups start a fresh turn. A failed retry must not
            # display or export the previous turn's conclusion. Keep the
            # timestamp so a delayed event cannot revive the old reply.
            if not ts or ts >= text_time:
                text = ""
                text_time = ts
        if kind == "PLANNER_RESPONSE":
            # Step indices can be reused after a rewind. Retain distinct calls but
            # count a repeated snapshot of the same step at the same instant once.
            i, c, o = (_count(event.get(k)) for k in ("input_tokens", "cache_read_tokens", "output_tokens"))
            if i is not None or c is not None or o is not None:
                key = (_count(event.get("step_index")), _str(event.get("created_at")), _str(event.get("model")))
                if key[0] is None or not key[1]:
                    key = len(events)
                events[key] = dict(input=i + (c or 0) if i is not None else None, cached=c, output=o,
                                   total=i + (c or 0) + o if i is not None and o is not None else None)
            elif event.get("model"):
                events[len(events)] = {}
            if not _visible(event) or _str(event.get("source")).upper() in ("SYSTEM", "TOOL"):
                continue
            if not ts or ts >= model_time:
                model = _clean(event.get("model")) or model
                model_time = ts
            if not ts or ts >= text_time:
                body = _limit_reply(_str(event.get("content")))
                if body:
                    text = body
                    text_time = ts
        if ts and ts < last_time:
            continue
        last_time = ts
        question = next((_dict(call) for call in calls if _dict(call).get("name") in
                         ("ask_question", "request_user_input")), {})
        prompts = _list(_dict(question.get("args")).get("questions"))
        prompt = _clean(_dict(prompts[0]).get("question")) if prompts else ""
        last = dict(kind=kind, state=_str(event.get("status")).upper(), ask=bool(question), prompt=prompt,
                    reply=bool(body and not calls), failed=bool(event.get("error")))
    return dict(created=first or None, updated=updated, turn_started=turn_started, last=last, model=model, request=request,
                text=text, usage=_usage(list(events.values())))


def _cli_body(value):
    if isinstance(value, str):
        return value
    parts = value if isinstance(value, list) else _list(_dict(value).get("parts"))
    return "\n".join(_str(_dict(v).get("text")) for v in parts if _visible(_dict(v)))


def _cli_events(path):
    meta = {}
    messages = {}
    if path.suffix == ".json":
        data = _dict(_json(_read(path, 64 * 1024**2)))
        records = [data] if data else []
    else:
        records = _json_lines(path)
    for record in records:
        if not _visible(record):
            continue
        for key in ("sessionId", "startTime", "lastUpdated", "cwd", "projectHash",
                    "summary", "title", "archived", "status", "parentSessionId"):
            if key in record and (key != "status" or "sessionId" in record):
                meta[key] = record[key]
        batch = _list(record.get("messages")) or [record.get("message", record)]
        for item in batch:
            msg = _dict(item)
            if msg.get("type") in ("user", "gemini", "assistant", "error"):
                key = _str(msg.get("id")) or len(messages)
                messages[key] = {**messages.get(key, {}), **msg}
    events = []
    created = _time(meta.get("startTime"))
    updated = _time(meta.get("lastUpdated")) or 0
    request = model = text = ""
    turn_started = None
    last = {}
    for msg in messages.values():
        kind = msg.get("type")
        ts = _time(msg.get("timestamp"))
        if ts:
            created = min(created or ts, ts)
            updated = max(ts, updated)
        if kind in ("gemini", "assistant"):
            tok = _dict(msg.get("tokens"))
            if tok or msg.get("model"):
                events.append(dict(input=_count(tok.get("input")), cached=_count(tok.get("cached")),
                                   output=_count(tok.get("output")), reasoning=_count(tok.get("thoughts")),
                                   total=_count(tok.get("total"))))
        if not _visible(msg):
            continue
        last = dict(kind=kind, state=_str(msg.get("status")).upper(), failed=kind == "error")
        if kind == "user":
            turn_started = ts
            text = ""
            if not request:
                request = _user(_cli_body(msg.get("content")))[:4096]
        if kind in ("gemini", "assistant"):
            model = _clean(msg.get("model")) or model
            body = _limit_reply(_cli_body(msg.get("content")))
            text = body or text
            calls = [_dict(c) for c in _list(msg.get("toolCalls"))]
            last["reply"] = bool(body and not calls)
            last["ask"] = any(c.get("status") in ("awaiting_approval", "waiting_for_confirmation") for c in calls)
    return dict(created=created, updated=updated, turn_started=turn_started, text=text, last=last, request=request,
                model=model, usage=_usage(events, cli=True), meta=meta)


@lru_cache(maxsize=256)
def _parsed(path, signature, cli):
    return _cli_events(path) if cli else _antigravity_events(path)


def _read_events(path, cli=False):
    with suppress(OSError):
        if path and not path.is_symlink() and path.is_file():
            stat = path.stat()
            signature = (stat.st_dev, stat.st_ino, stat.st_mtime_ns, stat.st_size)
            return _parsed(path, signature, cli)
    return {}


def _status(data, row, updated, now):
    last = data.get("last", {})
    state = _str(row.get("status")).upper().removeprefix("CASCADE_RUN_STATUS_")
    step = last.get("state", "")
    if row.get("killed") in (1, "1", "true"):
        return "paused", "Antigravity 已停止此子任务"
    indexed = _time(row.get("last_modified_time"))
    if indexed and data.get("updated", 0) > indexed + 1:
        # A new transcript can precede the checkpointed SQLite index.
        state = ""
    if state in ("WAITING_FOR_USER", "WAITING_FOR_INPUT", "WAITING_FOR_APPROVAL", "WAITING"):
        return "waiting", "会话正在等待输入或确认"
    if state in ("RUNNING", "IN_PROGRESS", "STREAMING", "BUSY"):
        if now - updated < 15 * 60:
            return "running", "会话标记为运行中，近 15 分钟有记录"
        return "unknown", "运行标记已超过 15 分钟未更新"
    if state in ("FAILED", "ERROR") or step in ("FAILED", "ERROR") or last.get("kind") == "ERROR_MESSAGE" or last.get("failed"):
        return "error", "最后一条记录为错误"
    if state in ("CANCELED", "CANCELLED", "STOPPED", "PAUSED") or step in ("CANCELED", "CANCELLED"):
        return "paused", "最后一次操作已取消或暂停"
    if last.get("ask") or step in ("WAITING_FOR_USER", "WAITING_FOR_APPROVAL"):
        return "waiting", "最后一步请求用户确认"
    if step in ("RUNNING", "IN_PROGRESS", "STREAMING"):
        if now - updated < 300 and state != "IDLE":
            return "running", "近 5 分钟有执行中的步骤"
        return "unknown", "最后一步没有新的执行记录"
    if last.get("kind") in ("USER_INPUT", "user") and state in ("DONE", "COMPLETED", "FINISHED"):
        return "unknown", "新请求尚未记录回复"
    if last.get("reply") or state in ("DONE", "COMPLETED", "FINISHED"):
        return "done", "本轮已回复，未独立验证执行结果"
    if state == "IDLE":
        return "paused", "会话空闲，未见本轮最终回复"
    return "unknown", "没有可靠的运行状态记录"


def _task(sid, cli, data, row, fallback, now):
    updated = max(_time(row.get("last_modified_time")) or 0, data.get("updated", 0)) or fallback
    status, reason = _status(data, row, updated, now)
    total, usage, note = data.get("usage", (None, {}, ""))
    reply = data.get("text", "")
    summary = _brief(reply)
    if status == "error":
        summary = "最近一次执行报错，尚无新的结果。"
    elif status == "waiting":
        summary = _brief(data.get("last", {}).get("prompt", "")) or "等待你的输入或确认。"
    elif data.get("last", {}).get("kind") in ("USER_INPUT", "user"):
        summary = "已收到新请求，尚未记录回复。"
    elif status == "running" and reply:
        summary = _brief("最近回复 · " + reply)
    elif status == "paused" and not reply:
        summary = "执行已暂停，尚未记录最终回复。"
    name = _clean(row.get("agent_name"))
    title = (_clean(row.get("title")) or _clean(row.get("preview")) or
             _brief(data.get("request", ""), 48) or name or "未命名会话")
    parent = _str(row.get("parent_conversation_id"))
    kind = "question" if row.get("_side_question") else "agent" if parent else "main"
    return dict(id=sid, provider="gemini", source="Gemini CLI" if cli else "Antigravity",
                title=title[:120], cwd="", project="", projectReason="",
                parentId=parent, agentName=name, branchKind=kind,
                inCurrentTurn=None, turnStartedAt=data.get("turn_started"),
                status=status, statusReason=reason, createdAt=data.get("created") or _time(row.get("created_at")),
                updatedAt=updated, tokens=total, usage=dict(usage), tokenNote=note,
                summary=summary, lastMessage=reply, model=data.get("model", ""),
                artifact="", archived=row.get("archived") in (1, "1", "true"))


def _workspace(task, folder, home, label="", source="工作区目录"):
    task["cwd"] = folder
    if folder and Path(folder) not in (home, Path("/")):
        task["project"] = label or Path(folder).name
        task["projectReason"] = source


def _antigravity(home, root, now):
    directory = root / "antigravity"
    if not directory.is_dir() or directory.is_symlink():
        return []
    mapping = _projects(root)
    rows = _index(directory)
    brain = directory / "brain"
    logs, files, artifacts = {}, {}, {}
    for f in _files(directory / "conversations", "*"):
        if f.suffix in (".db", ".pb") and f.is_file():
            files[f.stem] = f
    for session in _files(brain, "*"):
        if not session.is_dir():
            continue
        sid = session.name
        system = session / ".system_generated"
        if system.is_symlink():
            continue
        log = system / "logs"
        if not log.is_symlink():
            for name in ("transcript_full.jsonl", "transcript.jsonl"):
                candidate = log / name
                if candidate.is_file() and not candidate.is_symlink():
                    logs[sid] = candidate
                    break
        for f in _files(system / "subagents", "*.json"):
            child = _dict(_json(_read(f)))
            if not child or child.get("conversationId") != f.stem:
                continue
            item = rows.setdefault(f.stem, {})
            if not item.get("parent_conversation_id"):
                item["parent_conversation_id"] = sid
            if item["parent_conversation_id"] == sid:
                item["_agent_descriptor"] = True
            if not item.get("agent_name"):
                item["agent_name"] = _dict(child.get("subagentDescriptor")).get("typeName")
            if not item.get("workspace_uris"):
                item["workspace_uris"] = child.get("workspaceUris")
            if item.get("killed") is None:
                item["killed"] = child.get("state") == "SUBAGENT_STATE_KILLED"
        for name in ("walkthrough.md", "result.md", "report.md", "implementation_plan.md", "task.md"):
            artifact = session / name
            if artifact.is_file() and not artifact.is_symlink():
                artifacts[sid] = str(artifact)
                break
    result = {}
    session_ids = {s for s in set(rows) | set(files) | set(logs) if _str(s)}
    _annotations(directory, rows, session_ids)
    for sid in sorted(session_ids):
        row = rows.get(sid, {})
        data = _read_events(logs.get(sid))
        fallback = 0
        file = logs.get(sid) or files.get(sid)
        if file:
            with suppress(OSError):
                fallback = int(file.stat().st_mtime)
        task = _task(sid, False, data, row, fallback, now)
        task["artifact"] = artifacts.get(sid, "")
        uris = row.get("workspace_uris")
        if isinstance(uris, str):
            uris = _json(uris) or [uris]
        folder = next((p for u in _list(uris) if (p := _path(u))), "")
        path, label = mapping.get(_str(row.get("project_id")), ("", ""))
        _workspace(task, folder or path, home, label if not folder or folder == path else "")
        if not task["project"] and not task["parentId"]:
            # A session opened at $HOME can still name an unambiguous project.
            for text in (task["lastMessage"], data.get("request", "")):
                hits = {p: label for p, label in mapping.values() if p != str(home) and p + "/" in unquote(text)}
                if len(hits) == 1:
                    p, label = next(iter(hits.items()))
                    task.update(project=label or Path(p).name, projectReason="根据对话中的项目路径推断")
                    break
        result[sid] = task
    for task in result.values():
        parent = result.get(task["parentId"])
        seen = {task["id"]}
        while parent and parent["id"] not in seen:
            seen.add(parent["id"])
            if not task["cwd"]:
                task["cwd"] = parent["cwd"]
            if not task["project"] and parent["project"]:
                task.update(project=parent["project"], projectReason="沿用主任务项目")
                break
            parent = result.get(parent["parentId"])
    return list(result.values())


def _cli(home, root, now):
    registry = _dict(_json(_read(root / "projects.json")))
    by_key = {_str(key): _path(path) for path, key in _dict(registry.get("projects", registry)).items()
              if _str(key) and _path(path)}
    result = {}
    for project in _files(root / "tmp", "*"):
        if not project.is_dir():
            continue
        folder = _path(_read(project / ".project_root")) or by_key.get(project.name, "")
        for f in _files(project / "chats", "session-*.json*"):
            if f.suffix not in (".json", ".jsonl"):
                continue
            data = _read_events(f, True)
            info = data.get("meta", {})
            sid = _str(info.get("sessionId"))
            if not sid and not data.get("last"):
                continue
            sid = sid or f.stem
            row = dict(info, title=info.get("title") or info.get("summary"), parent_conversation_id=info.get("parentSessionId"))
            with suppress(OSError):
                task = _task(sid, True, data, row, int(f.stat().st_mtime), now)
                path = _path(info.get("cwd")) or folder or by_key.get(_str(info.get("projectHash")), "")
                _workspace(task, path, home, source="Gemini CLI 项目目录")
                if sid not in result or task["updatedAt"] >= result[sid]["updatedAt"]:
                    result[sid] = task
    return list(result.values())


def collect(home: Path) -> list[dict]:
    """Collect visible conversations and subagents, keeping missing usage unknown."""
    home = Path(home).absolute()
    root = home / ".gemini"
    if root.is_symlink() or not root.is_dir():
        return []
    now = time.time()
    result = _antigravity(home, root, now) + _cli(home, root, now)
    return sorted(result, key=lambda task: (-task["updatedAt"], task["id"]))
