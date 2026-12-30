"""Checks shared by the web runner and the optional local IDE connection."""
from __future__ import annotations

import base64
import hashlib
import json
import re
import threading
import uuid
from collections import OrderedDict

from .public_text import clean_text

RUN_ID = re.compile(r"[a-f0-9]{32}\Z")
SESSION_KEY = re.compile(r"codex-[a-f0-9]{24}\Z")
MAX_QUEUE = 8
MAX_IMAGE_BYTES = 3 * 1024 * 1024
MAX_REQUEST = 4 * MAX_IMAGE_BYTES // 3 + 300000
CHOICES = ("model", "effort", "speed", "access")


class Conflict(ValueError):
    """An expected turn, queue item or client state has changed."""


class Uncertain(Conflict):
    """The client may have received the instruction. Do not silently retry it."""


def prompt_text(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 32000 or "\x00" in value:
        raise ValueError("请输入 1 到 32,000 字的任务")
    try:
        value.encode("utf8")
    except UnicodeError:
        raise ValueError("输入包含无效字符") from None
    return value


def check_images(value):
    """Accept small inline raster attachments, never a remote URL or a file path."""
    if not isinstance(value, list) or len(value) > 3:
        raise ValueError("每条消息最多可附 3 张图片")
    total = 0
    for item in value:
        if not isinstance(item, str):
            raise ValueError("只接受直接选择或粘贴的图片")
        prefix, _, content = item.partition(",")
        if prefix not in ("data:image/png;base64", "data:image/jpeg;base64", "data:image/webp;base64"):
            raise ValueError("请选择 PNG、JPEG 或 WebP 图片")
        if len(content) > MAX_IMAGE_BYTES * 4 // 3:
            raise ValueError("图片合计请控制在 3 MiB 内")
        try:
            raw = base64.b64decode(content, validate=True)
        except ValueError:
            raise ValueError("无法读取图片，请重新选择") from None
        total += len(raw)
        if total > MAX_IMAGE_BYTES:
            raise ValueError("图片合计请控制在 3 MiB 内")
        ok = {"data:image/png;base64": raw.startswith(b"\x89PNG\r\n\x1a\n") and raw[12:16] == b"IHDR",
              "data:image/jpeg;base64": raw.startswith(b"\xff\xd8\xff") and raw.endswith(b"\xff\xd9"),
              "data:image/webp;base64": raw.startswith(b"RIFF") and raw[8:12] == b"WEBP"}
        if not ok[prefix]:
            raise ValueError("图片格式与文件内容不符")
    return value


def check_action(body):
    if not isinstance(body, dict):
        raise ValueError("无效的操作")
    base = {"nonce", "subject", "turn", "action", "id"}
    action = body.get("action")
    options = {"steer": {"prompt"}, "enqueue": {"prompt"}, "replace": {"ref", "version", "prompt"},
               "remove": {"ref", "version"}, "up": {"ref", "version"}, "down": {"ref", "version"},
               "hold": {"ref", "version"}, "guide": {"ref", "version"},
               "answer": {"ref", "answers"}}
    if not isinstance(action, str) or action not in options:
        raise ValueError("无效的操作")
    extra = options[action]
    images = action == "steer" and "images" in body
    if images:
        check_images(body["images"])
        extra = extra.union({"images"})
    if action == "enqueue" and RUN_ID.fullmatch(str(body.get("subject", ""))):
        extra = extra.union(CHOICES)
    if set(body) != base | extra or not all(isinstance(v, str) for k, v in body.items() if k not in ("answers", "images")):
        raise ValueError("提交包含未知参数或缺少必要字段")
    if (not RUN_ID.fullmatch(body["id"]) or not RUN_ID.fullmatch(body["turn"])
            or not (RUN_ID.fullmatch(body["subject"]) or SESSION_KEY.fullmatch(body["subject"]))):
        raise ValueError("无效的会话或操作编号")
    for key in ("ref", "version"):
        if key in body and not RUN_ID.fullmatch(body[key]):
            raise ValueError("无效的消息编号")
    if "prompt" in body:
        prompt_text(body["prompt"])
    if action == "answer":
        replies = body["answers"]
        if (not isinstance(replies, list) or not 1 <= len(replies) <= 12
                or any(not isinstance(t, str) or len(t) > 4000 for t in replies)):
            raise ValueError("答复内容无效")
        for text in replies:
            prompt_text(text)


def input_block(text, images=()):
    return [{"type": "text", "text": text, "text_elements": []},
            *({"type": "image", "url": url} for url in images)]


def client_id(hex_id):
    return str(uuid.UUID(hex=hex_id))


def stamp(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:32]


def public_entry(ref, text, version, options=None):
    shown = clean_text(text, user=True)
    return dict(ref=ref, text=shown or "［已隐藏］", version=version,
                editable=bool(shown and shown == text.strip() and "[已隐藏]" not in shown),
                options={k: options[k] for k in CHOICES} if options else {})


class Receipts:
    """Serialize a repeat request without blocking output polling or other sessions."""

    def __init__(self):
        self._entries = OrderedDict()
        self._lock = threading.Lock()

    def once(self, body, perform):
        key = body["id"]
        mark = stamp(body)
        with self._lock:
            if key in self._entries:
                before, ack = self._entries[key]
                if before != mark:
                    raise Conflict("操作编号已用于其他内容，请重试")
                if isinstance(ack, str):
                    raise Uncertain(ack)
                return ack
            try:
                result = perform()
            except Uncertain as exc:
                self._store(key, mark, str(exc))
                raise
            self._store(key, mark, result)
            return result

    def _store(self, key, mark, ack):
        self._entries[key] = (mark, ack)
        if len(self._entries) > 256:
            self._entries.popitem(last=False)


class Outbox:
    """Per web-run FIFO. Only the worker may commit an entry as the next turn."""

    def __init__(self):
        self.entries = []
        self.clock = 0

    def version(self, item):
        # Entries ahead may finish while a user is typing into a held item.
        # Only a change to that hold should invalidate its edit buffer.
        return item.get("hold_version") or stamp((item["ref"], self.clock))

    def public(self):
        return [dict(public_entry(r["ref"], r["prompt"], self.version(r), r["options"]),
                     held=r.get("held", False), delivery=r.get("delivery", "")) for r in self.entries]

    def held(self, ref):
        return any(entry["ref"] == ref and entry.get("held") for entry in self.entries)

    def _locate(self, body):
        for pos, item in enumerate(self.entries):
            if item["ref"] == body["ref"] and self.version(item) == body["version"]:
                return pos, item
        raise Conflict("队列已更新，请核对后再操作")

    def begin_guide(self, body):
        _, item = self._locate(body)
        if item.get("held") or item.get("delivery"):
            raise Conflict("这条消息正在编辑或等待确认，请先核对。")
        if not public_entry(item["ref"], item["prompt"], body["version"])["editable"]:
            raise Conflict("无法核对完整内容，请重新输入引导。")
        item["delivery"] = "guiding"
        self.clock += 1
        return item

    def finish_guide(self, item, outcome):
        if outcome == "accepted":
            self.entries.remove(item)
        else:
            item["delivery"] = "verify" if outcome == "unknown" else ""
        self.clock += 1

    def apply(self, body, options=None):
        action = body["action"]
        if action == "enqueue":
            if len(self.entries) >= MAX_QUEUE:
                raise Conflict(f"最多可以排队 {MAX_QUEUE} 条，先处理已有内容")
            self.entries.append(dict(ref=body["id"], prompt=body["prompt"], options=options))
        else:
            pos, item = self._locate(body)
            if item.get("delivery") in ("starting", "guiding"):
                raise Conflict("客户端正在接收这条消息，无法更改。请先确认送达情况。")
            if item.get("delivery") == "verify" and action != "remove":
                raise Conflict("送达状态不明，请先核对完整对话。")
            if action in ("hold", "replace"):
                if not public_entry(item["ref"], item["prompt"], body["version"])["editable"]:
                    raise Conflict("该条内容已遮盖，只能移除后重新添加")
                item["held"] = action == "hold"
                if action == "hold":
                    item["hold_version"] = stamp((item["ref"], self.clock, "hold"))
                else:
                    item.pop("hold_version", None)
                    item["prompt"] = body["prompt"]
            elif action == "remove":
                self.entries.pop(pos)
            elif action in ("up", "down"):
                dst = pos + (-1 if action == "up" else 1)
                if not 0 <= dst < len(self.entries):
                    raise Conflict("已经到达队列边缘")
                if item.get("held") or self.entries[dst].get("held") or self.entries[dst].get("delivery"):
                    raise Conflict("请先处理正在编辑或等待确认的消息")
                self.entries.insert(dst, self.entries.pop(pos))
            else:
                raise ValueError("不支持此队列操作")
        self.clock += 1
        result = {"action": action, "id": body["id"], "count": len(self.entries)}
        if action == "hold":
            result.update(ref=item["ref"], version=self.version(item))
        return result

    def pop(self):
        self.clock += 1
        return self.entries.pop(0)
