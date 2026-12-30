"""A loopback-only dashboard. Run with python3 -m server.app."""
from __future__ import annotations

import argparse
import gzip
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import mimetypes
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import urllib.parse

from . import home_layout, ide, references
from .controls import MAX_REQUEST
from .history import history
from .runs import RunHub, Conflict
from .library import Library, atomic_write

PORT = 8787
STATIC = Path(__file__).resolve().parents[1] / "public"
ALLOWED_FILES = {".js", ".html", ".css", ".svg", ".woff2", ".ico", ".png"}
HOST = re.compile(r"(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?\Z", re.IGNORECASE)
LOG = logging.getLogger("agent-office")


def state_folder(home: Path) -> Path:
    state = home / ".local" / "state" / "agent-office"
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    if state.is_symlink() or state.stat().st_uid != os.getuid():
        raise RuntimeError("状态目录所有者不匹配")
    state.chmod(0o700)
    return state


def access_key(state: Path) -> str:
    path = state / "access.key"
    if path.exists():
        if path.is_symlink() or path.stat().st_uid != os.getuid():
            raise RuntimeError("访问文件所有者不匹配")
        key = path.read_text().strip()
        if re.fullmatch(r"[A-Za-z0-9_-]{40,80}", key):
            return key
    key = secrets.token_urlsafe(32)
    atomic_write(path, key + "\n")
    return key


def same_user(client_port: int, server_port: int) -> bool:
    """On Linux, a local browser or ordinary SSH tunnel has the user's UID.

    Match the client end of this *established* loopback connection. If the kernel
    hides ownership information, require the private access key instead.
    """
    uid = str(os.getuid())
    for file, address in (("/proc/net/tcp", "0100007F"),
                          ("/proc/net/tcp6", "0000000000000000FFFF00000100007F")):
        client = f"{address}:{client_port:04X}"
        server = f"{address}:{server_port:04X}"
        try:
            with open(file, "rb") as table:
                for row in table:
                    fields = row.split()
                    if (len(fields) >= 8 and fields[1] == client.encode() and
                            fields[2] == server.encode() and fields[3] == b"01"):
                        return fields[7] == uid.encode()
        except OSError:
            continue
    return False


class OfficeServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, port: int, library: Library, key: str):
        self.library = library
        self.key = key
        self.hub = RunHub(library)
        super().__init__(("127.0.0.1", port), Handler)

    def server_close(self):
        super().server_close()
        self.hub.close()


class Handler(BaseHTTPRequestHandler):
    server_version = "AgentOffice"
    sys_version = ""
    protocol_version = "HTTP/1.1"
    server: OfficeServer
    timeout = 10

    def log_message(self, *args):
        pass  # Never put request URLs, session IDs or details into a journal.

    def _write(self, status: int, data: bytes, content_type: str):
        accepted = [v.strip().lower() for v in self.headers.get("Accept-Encoding", "").split(",")]
        compressible = content_type.startswith(("application/json", "text/", "image/svg"))
        encoded = len(data) > 2048 and compressible and "gzip" in accepted
        if encoded:
            data = gzip.compress(data, compresslevel=3)
        self.send_response(status)
        if compressible:
            self.send_header("Vary", "Accept-Encoding")
        if encoded:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store" if content_type.startswith("application/json") else "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "microphone=(self), camera=(), geolocation=()")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; base-uri 'none'; script-src 'self'; "
                         "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                         "connect-src 'self'; frame-ancestors 'none'; form-action 'self'; object-src 'none'")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def _json(self, status: int, data: dict):
        self._write(status, json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8", errors="replace"),
                    "application/json; charset=utf-8")

    def _error(self, code: int, message: str):
        self.close_connection = True
        self._json(code, {"error": message})

    def _authorized(self) -> bool:
        if self.headers.get("X-Agent-Office") != "1" or self.headers.get("Sec-Fetch-Site", "same-origin") not in ("same-origin", "none"):
            return False
        auth = self.headers.get("Authorization", "")
        if auth:
            return secrets.compare_digest(auth.encode(), ("Bearer " + self.server.key).encode())
        return self._local_account()

    def _local_account(self):
        if not hasattr(self, "_same_account"):
            self._same_account = same_user(self.client_address[1], self.server.server_port)
        return self._same_account

    def _handle(self):
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        if not HOST.fullmatch(host) or (origin and origin != "http://" + host):
            return self._error(403, "请通过本机地址访问")
        path = urllib.parse.urlsplit(self.path).path
        hub = self.server.hub
        if (hub.spaces or hub.bad_config) and not self._local_account():
            return self._error(403, "此办公室只允许同一 Linux 账户的本机连接或 SSH 转发")
        if not path.startswith("/api/"):
            if self.command not in ("GET", "HEAD"):
                return self._error(405, "不支持此请求")
            file = (STATIC / ("index.html" if path == "/" else path.lstrip("/"))).resolve()
            if not file.is_relative_to(STATIC) or not file.is_file() or file.suffix not in ALLOWED_FILES:
                return self._error(404, "找不到该页面")
            mime = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
            if file.suffix == ".js":
                mime = "text/javascript"
            if mime.startswith("text/"):
                mime += "; charset=utf-8"
            return self._write(200, file.read_bytes(), mime)
        if not self._authorized():
            return self._error(401, "请在服务器终端运行 ~/agent-office/office key 获取本机访问码")
        library = self.server.library
        if self.command == "GET" and path == "/api/office":
            return self._json(200, hub.snapshot(library.snapshot("refresh=1" in self.path)))
        if self.command == "GET" and path == "/api/composer" and hub.spaces:
            return self._json(200, hub.capabilities("refresh=1" in self.path))
        actions = ("/api/send", "/api/output", "/api/stop", "/api/interact", "/api/attach", "/api/changes",
                   "/api/references", "/api/side")
        if self.command != "POST" or path not in ("/api/detail", "/api/open", "/api/edit", "/api/history",
                                                  "/api/home-layout", "/api/figure", *actions):
            return self._error(404, "找不到此接口")
        if path == "/api/home-layout" and (not origin or not self._local_account()):
            return self._error(403, "只允许本机当前账户布置首页")
        if path == "/api/figure" and (not hub.spaces or not origin or not self._local_account()):
            return self._error(403, "仅当前账户可查看项目配图")
        if path in actions and (not hub.spaces or not origin or not self._local_account()):
            return self._error(403, "请在当前账户的本机网页中操作")
        if self.headers.get_content_type() != "application/json" or self.headers.get("Transfer-Encoding"):
            return self._error(415, "只接受 JSON")
        n = int(self.headers.get("Content-Length", "0"))
        if n < 2 or n > (MAX_REQUEST if path in ("/api/send", "/api/interact") else 65536 if path == "/api/side" else 8192):
            return self._error(413, "请求长度有误")
        body = json.loads(self.rfile.read(n))
        if path == "/api/figure":
            if not isinstance(body, dict) or set(body) != {"id"}:
                return self._error(400, "只接受当前回复的图片编号")
            try:
                return self._json(200, hub.figures.read(body["id"]))
            except ValueError:
                return self._error(404, "图片已变化或无法预览")
        if path == "/api/home-layout":
            try:
                return self._json(200, home_layout.save(library, body))
            except Conflict as exc:
                return self._error(409, str(exc))
            except ValueError as exc:
                return self._error(400, str(exc))
        if path in actions:
            if not isinstance(body, dict):
                return self._error(400, "无效的请求")
            try:
                hub.check(body.get("nonce"))
                if path == "/api/side":
                    return self._json(202 if body.get("action") == "start" else 200, hub.side.request(body))
                if path == "/api/references":
                    return self._json(200, references.list_names(hub.spaces, body))
                if path == "/api/send":
                    return self._json(202, hub.submit(body))
                if path == "/api/interact":
                    return self._json(200, hub.interact(body))
                if path == "/api/attach":
                    if set(body) != {"nonce", "key"}:
                        return self._error(400, "只接受当前会话")
                    return self._json(200, hub.attach(body["key"]))
                if path == "/api/changes":
                    if set(body) != {"id", "turn", "nonce"}:
                        return self._error(400, "只接受当前网页任务和轮次")
                    return self._json(200, hub.changes(body["id"], body["turn"]))
                if not set(body) <= ({"id", "nonce", "revision", "turn"} if path == "/api/stop"
                                     else {"id", "nonce", "revision"}):
                    return self._error(400, "包含未知参数")
                output = hub.get(body.get("id"), body.get("revision", 0),
                                 stop=path == "/api/stop", turn=body.get("turn"))
                return self._json(200, hub.figures.annotate(output))
            except PermissionError:
                return self._error(403, "页面已失效，请重新打开任务窗口")
            except Conflict as exc:
                return self._error(409, str(exc))
            except ValueError as exc:
                return self._error(400, str(exc))
        if not isinstance(body, dict) or not isinstance(body.get("key"), str):
            return self._error(400, "请选择任务")
        key = body.pop("key")
        if path == "/api/edit":
            try:
                result = library.edit(key, body)
            except ValueError as exc:
                return self._error(400, str(exc))
        else:
            task, reply = library.detail(key)
            if path == "/api/history":
                if not set(body) <= {"cursor", "limit"}:
                    return self._error(400, "只接受会话编号和分页位置")
                result = hub.figures.annotate(history(library.home, task, **body), key)
            elif path == "/api/detail":
                result = {"task": task, "reply": reply}
                if figures := hub.figures.describe(key, reply):
                    result["figures"] = figures
            else:
                result = ide.open_report(library.home, library.state_dir, task, reply)
        self._json(200, hub.snapshot(result) if path == "/api/edit" else result)

    def do_GET(self):
        try:
            self._handle()
        except KeyError:
            self._error(404, "没有找到此任务，请刷新后重试")
        except (ValueError, TypeError, UnicodeError):
            self._error(400, "请求格式有误")
        except (BrokenPipeError, ConnectionResetError, socket.timeout):
            self.close_connection = True
        except Exception as exc:
            LOG.error("Request failed (%s)", type(exc).__name__)
            self._error(500, "处理失败，请检查本地服务")

    do_POST = do_HEAD = do_GET


def main():
    parser = argparse.ArgumentParser(description="Codex 与 Gemini 本地办公室")
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--key", action="store_true", help="在当前终端显示本地访问码")
    parser.add_argument("--bind-ide", action="store_true", help="选择此终端的 Antigravity 窗口")
    args = parser.parse_args()
    os.umask(0o077)
    state = state_folder(Path.home())
    key = access_key(state)
    if args.key:
        print(key)
        return
    if args.bind_ide:
        if not ide.bind_window(Path.home(), state):
            raise SystemExit("找不到此终端对应的 Antigravity 窗口。请在已连接该服务器的 IDE 终端内执行。")
        print("已选中当前 Antigravity 窗口。")
        return
    from . import codex, gemini
    library = Library(Path.home(), state, {"codex": codex.collect, "gemini": gemini.collect})
    logging.basicConfig(format="%(levelname)s %(message)s", level=logging.INFO)
    with OfficeServer(args.port, library, key) as httpd:
        signal.signal(signal.SIGTERM, signal.default_int_handler)
        LOG.info("Agent Office on http://127.0.0.1:%d", httpd.server_port)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
