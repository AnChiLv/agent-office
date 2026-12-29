"""Optional local compatibility test of an installed IDE CLI.

Uses a terminal-owned disposable Unix socket and an invented task. No editor,
project, model, or existing IPC connection participates in the test.
"""
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import shutil
from socketserver import UnixStreamServer
import sys
import tempfile
import threading
import urllib.parse
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import ide


class FakeEditor(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.headers.get('Transfer-Encoding')=='chunked':
            chunks=[]
            while size:=int(self.rfile.readline().strip().split(b';')[0],16):
                chunks.append(self.rfile.read(size))
                self.rfile.read(2)
            self.rfile.readline()
            raw=b''.join(chunks)
        else:
            raw=self.rfile.read(int(self.headers.get('Content-Length','0')))
        self.server.requests.append(json.loads(raw))
        response = b'null'
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(response)))
        self.end_headers()
        self.wfile.write(response)

    def log_message(self, *args):
        pass


def run():
    exe = shutil.which("antigravity-ide")
    if not exe:
        print("SKIP · Antigravity IDE remote CLI unavailable")
        return
    exe = Path(exe).resolve()
    if not exe.is_relative_to(Path.home()/".antigravity-ide-server/bin") or exe.parent.name != "remote-cli":
        print("SKIP · Not a known remote CLI installation")
        return
    with tempfile.TemporaryDirectory() as directory:
        home=Path(directory)
        sock=home/'office-simulator.sock'
        observed=[]
        with UnixStreamServer(str(sock),FakeEditor) as local_editor:
            local_editor.requests=observed
            thread=threading.Thread(target=local_editor.serve_forever,daemon=True)
            thread.start()
            try:
                with patch.object(ide, "remote_cli", return_value=(exe,sock)):
                    task={"key":"gemini-"+"f"*24,"title":"演示","status":"done","project":"Office Tests",
                          "source":"Gemini CLI","model":"fixture","tokens":123,"id":"test","cwd":str(home)}
                    result=ide.open_report(home,home/"测试 路径",task,"此文件为隔离验证样例。")
                assert result["opened"],"CLI did not return success"
                assert len(observed)==1
                event=observed[0]
                assert event.get("type")=="open"
                files=event.get("fileURIs") or []
                assert len(files)==1
                parsed=urllib.parse.urlparse(files[0])
                assert parsed.scheme=="file"
                assert urllib.parse.unquote(parsed.path)==result["path"], "URI differs from selected report"
                assert event.get("forceReuseWindow") is True
                print("✓ The installed Antigravity remote CLI requested exactly the expected report file, with window reuse.")
            finally:
                local_editor.shutdown()
                thread.join()


if __name__ == "__main__":
    run()
