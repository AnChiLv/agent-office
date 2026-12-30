"""Supplement an already loaded Codex IDE turn via its private control socket.

Never launch or resume an IDE thread. No request can supply a socket path, RPC
name, working directory, thread ID, model, permissions or a raw protocol body.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import socket
import stat
import struct
import time

from .codex_live import CLIENT
from .controls import Conflict, Uncertain, SESSION_KEY, input_block, client_id, stamp
from .engines import UUID

GUID = b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_FRAME = 4 * 1024 * 1024


class Detached(Conflict):
    """This RPC endpoint is not hosting the requested active turn."""


class Connection:
    """Small, bounded RFC 6455 text client for the account's Unix socket only."""

    def __init__(self, home):
        self.path = home / ".codex/app-server-control/app-server-control.sock"
        self.sock = self.stream = None
        self.expires = time.monotonic() + 5

    def __enter__(self):
        st = self.path.stat()
        if (not stat.S_ISSOCK(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077
                or not hasattr(socket, "SO_PEERCRED")):
            raise OSError
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            self._timeout()
            self.sock.connect(os.fspath(self.path))
            peer = self.sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
            if struct.unpack("3i", peer)[1] != os.geteuid():
                raise OSError
            self.stream = self.sock.makefile("rb")
            self._handshake()
            self.call("initialize", CLIENT, 1)
            self.call("initialized", {})
            return self
        except Exception:
            self.close()
            raise

    def close(self):
        if self.stream:
            self.stream.close()
        if self.sock:
            self.sock.close()

    def __exit__(self, *args):
        try:
            self._send(b"", 8)
        except OSError:
            pass
        self.close()

    def _timeout(self):
        duration = self.expires - time.monotonic()
        if duration <= 0:
            raise TimeoutError
        self.sock.settimeout(duration)

    def _handshake(self):
        key = base64.b64encode(secrets.token_bytes(16))
        self.sock.sendall(b"GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                          b"Sec-WebSocket-Key: " + key + b"\r\nSec-WebSocket-Version: 13\r\n\r\n")
        if self.stream.readline(512).split()[:2] != [b"HTTP/1.1", b"101"]:
            raise OSError
        headers = {}
        for _ in range(48):
            self._timeout()
            line = self.stream.readline(4096)
            if line == b"\r\n":
                break
            if not line.endswith(b"\r\n") or b":" not in line:
                raise OSError
            name, value = line.split(b":", 1)
            headers[name.lower()] = value.strip()
        else:
            raise OSError
        if (headers.get(b"upgrade", b"").lower() != b"websocket"
                or headers.get(b"sec-websocket-accept") != base64.b64encode(hashlib.sha1(key + GUID).digest())):
            raise OSError

    def _send(self, data, opcode=1):
        self._timeout()
        mask = secrets.token_bytes(4)
        n = len(data)
        length = bytes([128 | n]) if n < 126 else (b"\xfe" + struct.pack(">H", n) if n < 65536
                                                   else b"\xff" + struct.pack(">Q", n))
        self.sock.sendall(bytes([128 | opcode]) + length + mask + bytes(v ^ mask[i % 4] for i, v in enumerate(data)))

    def _read(self, n):
        self._timeout()
        data = self.stream.read(n)
        if len(data) != n:
            raise OSError
        return data

    def _message(self):
        parts = bytearray()
        first = True
        while True:
            head, size = self._read(2)
            if size & 128 or head & 112:
                raise OSError
            if size == 126:
                size = struct.unpack(">H", self._read(2))[0]
            elif size == 127:
                size = struct.unpack(">Q", self._read(8))[0]
            if size > MAX_FRAME - len(parts) or (head & 8 and size > 125):
                raise OSError
            data = self._read(size)
            if head == 137:
                self._send(data, 10)
                continue
            if head == 138:
                continue
            if head & 15 != (1 if first else 0):
                raise OSError
            parts.extend(data)
            first = False
            if head & 128:
                return json.loads(parts)

    def call(self, method, params, rid=None):
        doc = {"method": method, "params": params}
        if rid is not None:
            doc["id"] = rid
        self._send(json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode())
        if rid is None:
            return
        for _ in range(256):
            msg = self._message()
            if not isinstance(msg, dict) or "method" in msg or msg.get("id") != rid:
                continue
            if "error" in msg:
                raise Conflict("原客户端未接受此操作，请核对最新轮次或回到 IDE。")
            result = msg.get("result")
            if not isinstance(result, dict):
                raise OSError
            return result
        raise OSError


def _active(conn, task):
    sid = task["id"]
    params = {"limit": 500}
    for page in range(16):
        result = conn.call("thread/loaded/list", params, 2 if not page else 10 + page)
        if sid in result.get("data", []):
            break
        cursor = result.get("nextCursor")
        if not cursor or cursor == params.get("cursor"):
            raise Detached("当前连接无法直接引导这一轮。")
        params["cursor"] = cursor
    else:
        raise Detached("暂时无法确认本轮连接。")
    thread = conn.call("thread/read", dict(threadId=sid, includeTurns=False), 3).get("thread") or {}
    state = thread.get("status") or {}
    if (thread.get("id") != sid or thread.get("cwd") != task["cwd"]
            or state.get("type") != "active" or state.get("activeFlags")
            or thread.get("canAcceptDirectInput") is not True):
        raise Conflict("原窗口正等待操作或本轮已结束，请先核对。")
    turns = conn.call("thread/turns/list", dict(threadId=sid, limit=1, itemsView="notLoaded"), 4).get("data")
    if (not turns or turns[0].get("status") != "inProgress"
            or not isinstance(turns[0].get("id"), str) or not turns[0]["id"]):
        raise Conflict("未找到可接收补充的运行轮次。")
    return turns[0]["id"]


def interact(hub, key, body=None):
    if not isinstance(key, str) or not SESSION_KEY.fullmatch(key):
        raise ValueError("请选择 Codex 主会话")
    if body is not None and body["action"] != "steer":
        raise ValueError("外部会话只支持本轮补充")
    if body and body.get("images"):
        raise ValueError("外部 IDE 会话请在原窗口附图")
    snap = hub.library.snapshot(force=body is not None)
    task = next((t for t in snap["tasks"] if t["key"] == key), None)
    if (not task or not snap["sources"].get("codex", {}).get("ok") or task["status"] != "running"
            or task["branchKind"] != "main" or task["parent"] or task["archived"]
            or task["provider"] != "codex" or task["source"] != "Codex" or not UUID.fullmatch(task["id"])):
        raise Conflict("这里只能补充仍在运行的 Codex 主会话。")
    workspace = hub.spaces.get(task["project"])
    if not workspace or task["cwd"] not in (str(workspace.directory()), str(hub.library.home)):
        raise Conflict("请在原窗口处理工作目录不匹配的会话。")
    with hub.lock:
        if hub.closed or any(j.status == "running" and j.info()["key"] == key for j in hub.jobs.values()):
            raise Conflict("该会话状态已变化，请重新打开。")
    dispatched = False
    try:
        with Connection(hub.library.home) as conn:
            tid = _active(conn, task)
            turn = stamp((key, tid))
            if body is None:
                # The native IDE queue lacks expectedTurnId. Keep automatic
                # follow-ups limited to turns owned by our own worker.
                return dict(subject=key, turn=turn, origin="ide", canSteer=True, canQueue=False,
                            pending=[], plan=[], files=[], question=None)
            if turn != body["turn"]:
                raise Conflict("原窗口已切换轮次，未发送。")
            dispatched = True
            ack = conn.call("turn/steer", dict(threadId=task["id"], expectedTurnId=tid,
                            clientUserMessageId=client_id(body["id"]), input=input_block(body["prompt"])), 5)
            if ack.get("turnId") != tid:
                raise OSError
    except Detached:
        if body is None:
            from .deferred import attach
            return attach(hub, task)
        raise Conflict("当前连接已变化，未发送引导。请重新核对发送方式。") from None
    except Conflict:
        raise
    except (OSError, TypeError, ValueError, AttributeError, KeyError, RecursionError):
        if dispatched:
            raise Uncertain("未收到原窗口的确认。请先核对对话，避免重复发送。") from None
        if body is None:
            from .deferred import attach
            return attach(hub, task)
        raise Conflict("当前连接已断开，未发送引导。请重新核对发送方式。") from None
    hub.library.invalidate()
    return dict(id=body["id"], action="steer")
