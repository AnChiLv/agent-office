"""Allowlist public text events. Tool payloads and reasoning never reach the UI."""
from __future__ import annotations

import json
import time
from .engines import UUID
from .public_text import clean_text, visible
from .library import make_key, safe_number

LINE_LIMIT = 16 * 1024 * 1024
LIVE_CHARS = 4 * 1024 * 1024


def lines(stream):
    while raw := stream.readline(LINE_LIMIT + 1):
        if len(raw) > LINE_LIMIT:
            while raw and not raw.endswith(b"\n"):
                raw = stream.readline(65536)
            yield None
            continue
        try:
            row = json.loads(raw)
            if isinstance(row, dict):
                yield row
        except (ValueError, UnicodeError, RecursionError):
            continue


def error_detail(text):
    """Never forward raw stderr (it can contain auth prompts or request bodies)."""
    s = str(text).lower()
    if any(word in s for word in ("authenticat", "sign in", "login", "unauthorized", "not logged", "401")):
        return "客户端需要重新登录。请在服务器终端完成登录后重新检测。"
    if any(word in s for word in ("rate limit", "usage limit", "quota", "429")):
        return "已达到模型用量或速率限制，请稍后再试。"
    if any(word in s for word in ("invalid model", "unknown model", "unsupported model", "effort", "service tier")):
        return "模型或推理选项不可用，请刷新模型列表后重试。"
    if any(word in s for word in ("sandbox", "bwrap", "permission denied", "not permitted")):
        return "客户端受到权限限制，请在原终端中核对项目权限。"
    if any(word in s for word in ("connection", "connect", "timed out", "network", "dns", "timeout")):
        return "模型连接中断，请检查服务器网络和客户端登录状态。"
    return ""


class Transcript:
    """One in-memory, bounded mirror of the public output of a web turn."""
    def __init__(self, provider, key, prompt):
        self.provider = provider
        self.task = key
        self.session_id = ""
        self.on_session = None
        self.tokens = None
        self.notice = ""
        self.problem = ""
        self.finished = False
        self.failed = False
        self.messages = []
        self.partial = False
        self._size = 0
        self._step = None
        self._delta = ""
        self._delta_kind = "progress"
        self.add("prompt", prompt)

    def advance(self, prompt):
        self.finished = self.failed = False
        self.tokens = self._step = None
        self._delta = self.notice = self.problem = ""
        self._delta_kind = "progress"
        self.add("prompt", prompt)

    def add(self, kind, text, images=0):
        if kind == "prompt":
            # The visible transcript can omit a private or metadata-only
            # prompt. Never infer this turn's outcome from an older reply.
            self._answered = self._infer_last = False
            self._last_assistant = None
        if not isinstance(text, str) or not text.strip():
            return False
        body = clean_text(text, user=kind == "prompt")
        if not body:
            return False
        if kind == "answer":
            self._answered = True
            if self._last_assistant and self._last_assistant["text"] == body:
                self._last_assistant["kind"] = "answer"
                return True
        row = dict(role="user" if kind == "prompt" else "assistant",
                   text=body, at=int(time.time()), kind=kind)
        if images:
            row["imageCount"] = images
        self.messages.append(row)
        if kind != "prompt":
            self._last_assistant = row
        self._size += len(body)
        while (self._size > LIVE_CHARS or len(self.messages) > 512) and len(self.messages) > 1:
            self.partial = True
            self._size -= len(self.messages.pop(0)["text"])
        return True

    def identify(self, sid):
        if not isinstance(sid, str) or not UUID.fullmatch(sid):
            return
        key = make_key(self.provider, sid)
        if self.task and self.task != key:
            self.failed, self.task = True, ""
            self.problem = "客户端返回了不同的会话编号，已中止本轮。请核对原会话。"
            raise ValueError("session mismatch")
        self.task = key
        self.session_id = sid
        if self.on_session:
            confirm, self.on_session = self.on_session, None
            confirm()

    def answered(self):
        return self._answered

    def consume(self, event):
        if event is None:
            self.partial = True
        elif not visible(event):
            return
        elif self.provider == "codex":
            self._codex(event)
        else:
            self._gemini(event)

    def _codex(self, event):
        typ = event.get("type")
        item = event.get("item") or {}
        if typ == "thread.started":
            self.identify(event.get("thread_id"))
        elif typ == "item.completed" and isinstance(item, dict) and visible(item):
            if item.get("type") == "agent_message":
                phase = item.get("phase") or item.get("channel") or event.get("phase") or event.get("channel")
                shown = self.add("answer" if phase in ("final", "final_answer") else "progress", item.get("text"))
                self._infer_last = not phase and shown
            elif item.get("type") == "error":
                msg = item.get("message")
                if item.get("severity") == "warning":
                    self.notice = error_detail(msg) or "客户端有运行提示。可在本机客户端核对。"
                else:
                    self.problem = error_detail(msg)
        elif typ == "turn.completed":
            self.finished = True
            u = event.get("usage") or {}
            if isinstance(u, dict):
                values = [safe_number(u.get(k)) for k in ("input_tokens", "output_tokens")]
                if None not in values:
                    self.tokens = sum(values)
            if self._infer_last and self._last_assistant:
                self._last_assistant["kind"] = "answer"
                self._answered = True
        elif typ == "turn.failed":
            self.failed = True
            self.problem = error_detail(event.get("error")) or self.problem
        elif typ == "error":
            # Some stream reconnects are recoverable; wait for the terminal event.
            self.problem = error_detail(event.get("message")) or self.problem

    def _gemini(self, event):
        typ = event.get("event")
        if typ == "init":
            self.identify(event.get("conversation_id"))
        elif typ == "step_update":
            step = event.get("step_update")
            if not isinstance(step, dict) or step.get("step_type") != "agent_response" or not visible(step):
                return
            self.identify(step.get("conversation_id"))
            if self._step != step.get("step_index"):
                self._flush()
                self._step = step.get("step_index")
            token = step.get("text_delta")
            if isinstance(token, str):
                if len(self._delta)+len(token) <= LIVE_CHARS:
                    self._delta += token
                else:
                    self.partial = True
            if step.get("state") == "DONE":
                self._flush()
        elif typ == "result" and isinstance(event.get("result"), dict):
            result = event["result"]
            if not visible(result):
                return
            self.identify(result.get("conversation_id"))
            self.finished = result.get("status") == "SUCCESS"
            self.failed = not self.finished
            self.problem = error_detail(result.get("error")) if self.failed else ""
            self._flush()
            self.add("answer", result.get("response"))
            usage = result.get("usage")
            if isinstance(usage, dict):
                self.tokens = safe_number(usage.get("total_tokens"))

    def _flush(self):
        self.add("progress", self._delta)
        self._delta = ""

    def export(self):
        rows = [dict(m) for m in self.messages]
        if self._delta:
            text = clean_text(self._delta)
            if text:
                rows.append(dict(role="assistant", kind=self._delta_kind, text=text, at=None, streaming=True))
        return rows
