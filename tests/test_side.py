"""Only disposable users, temporary conversation logs and fake model executables."""
from contextlib import closing
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import secrets
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import fake_clients
from server import app, codex, gemini, runs, side, workspaces
from server.library import Library
from test_runs import message, wait_for


class SideTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.state = app.state_folder(self.home)
        fake_clients.install(self.home)
        self.folder = self.home / "demo"
        self.folder.mkdir()
        workspaces.register(self.state, "Demo", self.folder, primary=True, writable=True)
        self.sources = [
            dict(id="abc", project="Demo", status="running", source="Codex",
                 title="优化缩放", lastMessage="内存峰值下降。", updatedAt=100),
            dict(id="def", project="Demo", status="waiting", source="Codex", title="检查南天"),
            dict(id="ghi", project="Other", status="running", source="Codex", title="CROSS_PROJECT"),
        ]
        self.gem = dict(id="xyz", project="Demo", source="Antigravity", title="遥感观测", status="done")
        self.lib = Library(self.home, self.state,
                           dict(codex=lambda path: self.sources + codex.collect(path),
                                gemini=lambda path: [self.gem] + gemini.collect(path)), ttl=.03)
        self.hub = runs.RunHub(self.lib)
        self.addCleanup(self.hub.close)
        self.room = self.hub.side
        self.keys = {t["id"]: t["key"] for t in self.lib.snapshot()["tasks"]}
        self.key = self.keys["abc"]

    def call(self, action="start", subject=None, **values):
        return self.room.request({"action": action, "subject": subject or self.key,
                                  "nonce": self.hub.nonce, **values})

    def ask(self, **changes):
        args = dict(id=secrets.token_hex(16), project="Demo", kind="btw", parent="", provider="codex",
                    model="sample-pro", effort="low", speed="default", question="现在影响了哪些设备？")
        args.update(changes)
        return self.call(**args)["entries"][-1]

    def finished(self, entry, subject=None):
        def done():
            return next((r for r in self.call("list", subject)["entries"]
                         if r["id"] == entry["id"] and r["status"] != "running"), None)
        return wait_for(done)

    def observed(self):
        path = self.home / "side-observed.jsonl"
        return [json.loads(row) for row in path.read_text().splitlines()] if path.exists() else []

    def test_read_only_one_shot_and_connected_follow_up(self):
        rid = secrets.token_hex(16)
        entry = self.ask(id=rid)
        self.assertEqual(entry["status"], "running")
        self.ask(id=rid)
        with self.assertRaises(runs.Conflict):
            self.ask(id=rid, question="changed")
        completed = self.finished(entry)
        self.assertEqual(completed["status"], "done", completed)
        self.assertEqual(completed["tokens"], 125)
        self.assertIn("内存峰值下降", str(completed["evidence"]))
        self.assertNotIn("CROSS_PROJECT", str(completed["evidence"]))
        self.assertNotIn("PRIVATE", str(completed))
        self.assertEqual(self.ask(id=rid), completed)
        self.assertEqual(len(self.observed()), 1)
        request = self.observed()[0]
        self.assertNotIn("resume", request["args"])
        self.assertNotIn("app-server", request["args"])
        self.assertIn("features.shell_tool=false", request["args"])
        self.assertNotEqual(request["cwd"], str(self.folder))
        self.assertFalse(Path(request["cwd"]).exists())
        self.assertIn("内存峰值下降", request["prompt"])
        self.assertNotIn("检查南天", request["prompt"])
        self.assertNotIn("CROSS_PROJECT", request["prompt"])
        self.assertNotIn("现在影响了", json.dumps(self.room.activity(), ensure_ascii=False))
        child = self.finished(self.ask(parent=rid, question="有什么证据？"))
        self.assertEqual(child["status"], "done")
        self.assertIn("手机端尚未验证", self.observed()[1]["prompt"])
        self.assertIn("有什么证据", self.observed()[1]["prompt"])
        self.assertEqual(self.call("list", self.keys["def"])["entries"], [])
        with self.assertRaises(runs.Conflict):
            self.ask(subject=self.keys["def"], parent=rid)
        with self.assertRaises(runs.Conflict):
            self.ask(parent=rid, provider="gemini", model="gemini-sample")
        self.assertEqual(self.hub.jobs, {})
        self.assertFalse(list(self.folder.iterdir()))

    def test_project_scope_and_multiple_providers(self):
        report = self.finished(self.ask(kind="project", question=""))
        self.assertEqual(report["status"], "done")
        self.assertEqual(report["evidence"][0]["label"], "项目统计")
        self.assertIn("检查南天", self.observed()[0]["prompt"])
        self.assertNotIn("CROSS_PROJECT", self.observed()[0]["prompt"])
        gem = self.keys["xyz"]
        answer = self.finished(self.ask(subject=gem, provider="gemini", model="gemini-sample", kind="task"), gem)
        self.assertEqual(answer["tokens"], 43)
        self.assertIn("遥感观测", self.observed()[-1]["prompt"])
        self.assertIn("gemini-sample-low", self.observed()[-1]["args"])
        self.assertNotIn("--conversation", self.observed()[-1]["args"])
        self.assertNotIn("PRIVATE", str(answer))
        alternate = self.finished(self.ask(subject=gem, provider="codex"), gem)
        self.assertEqual(alternate["status"], "done")
        self.assertEqual(len(self.call("list", gem)["entries"]), 2)

    def test_archived_or_unregistered_history_can_be_read_without_resuming(self):
        self.sources[-1].update(archived=True, title="旧档案")
        self.lib.invalidate()
        key = self.keys["ghi"]
        result = self.finished(self.ask(subject=key, project="Other"), key)
        self.assertEqual(result["status"], "done")
        self.assertIn("旧档案", self.observed()[0]["prompt"])
        self.assertNotIn("优化缩放", self.observed()[0]["prompt"])

    def test_stop_and_time_limit_cannot_signal_main_or_touch_its_queue(self):
        with patch.object(runs, "MAX_JOBS", 1):
            main = self.hub.submit(message(nonce=self.hub.nonce, prompt="WAIT main", access="workspace-write"))
            job = self.hub.jobs[main["id"]]
            # Wait for the fixture's first progress event as well as its ID.
            # Its real main turn can still publish that message during a side run.
            wait_for(lambda: job.info()["key"] and job.process and
                     any(m["kind"] == "progress" for m in job.info(0)["messages"]))
            with job.lock:
                job.outbox.apply(dict(action="enqueue", id=secrets.token_hex(16), prompt="NEVER_SEND"),
                                 job.options)
            before = job.info(0)
            try:
                q = self.ask(subject=job.id, question="WAIT-SIDE")
                wait_for(lambda: self.observed())
                self.assertIn("WAIT main", self.observed()[0]["prompt"])
                self.assertNotIn("NEVER_SEND", self.observed()[0]["prompt"])
                self.assertEqual(self.call("list", before["key"])["entries"][0]["id"], q["id"])
                with self.assertRaises(runs.Conflict):
                    self.ask(subject=before["key"])
                with self.assertRaises(runs.Conflict):
                    self.call("stop", self.keys["def"], id=q["id"])
                with self.assertRaises(runs.Conflict):
                    self.call("stop", job.id, id=job.id)
                self.call("stop", job.id, id=q["id"])
                self.assertEqual(self.finished(q, job.id)["status"], "paused")
                with patch.object(side, "TIMEOUT", .25):
                    expired = self.finished(self.ask(subject=job.id, question="WAIT-SIDE"), job.id)
                    self.assertIn("超时", expired["error"])
                normal = self.finished(self.ask(subject=job.id, kind="task", question=""), job.id)
                self.assertEqual(normal["status"], "done")
                after = job.info(0)
                self.assertEqual(after["status"], "running")
                self.assertEqual(before["control"]["pending"], after["control"]["pending"])
                self.assertEqual(before["messages"], after["messages"])
                self.assertIsNone(job.process.poll())
            finally:
                job.stop()

    def test_validation_cannot_smuggle_commands_paths_or_earlier_turns(self):
        for args in (dict(access="workspace-write"), dict(messages=[]), dict(attach="/tmp/xx"),
                     dict(prompt="invented"), dict(phase="override"), dict(threadId="invalid"),
                     dict(action="other"), dict(parent="abc"), dict(question=""), dict(id="X"),
                     dict(project="Other"), dict(question="x"*4001), dict(subject="not-an-id"),
                     dict(model="--profile"), dict(speed="inherit"), dict(effort="unknown"),
                     dict(subject="codex-"+"f"*24), dict(kind="write"), dict(provider="unknown")):
            with self.subTest(args=list(args)), self.assertRaises(ValueError):
                self.ask(**args)
        with self.assertRaises(PermissionError):
            self.call("list", nonce="invalid")
        self.assertFalse(self.observed())
        self.assertFalse(self.hub.jobs)

    def test_failures_do_not_retry_or_leak_diagnostics(self):
        entry = self.finished(self.ask(question="FAIL-SIDE"))
        self.assertEqual(entry["status"], "error")
        self.assertNotIn("PRIVATE", str(entry))
        self.assertEqual(len(self.observed()), 1)
        self.assertFalse(self.hub.jobs)

    def test_office_restricts_side_calls_to_current_user_origin_and_nonce(self):
        with app.OfficeServer(0, self.lib, "demo") as server:
            url = f"http://127.0.0.1:{server.server_port}"
            thread = threading.Thread(target=server.serve_forever, args=(.02,), daemon=True)
            thread.start()
            def call(body, origin=url):
                headers = {"Content-Type":"application/json", "X-Agent-Office":"1", "Authorization":"Bearer demo"}
                if origin:
                    headers["Origin"] = origin
                with closing(HTTPConnection("127.0.0.1", server.server_port, timeout=5)) as client:
                    client.request("POST", "/api/side", json.dumps(body), headers)
                    response = client.getresponse()
                    return response.status, json.loads(response.read())
            try:
                base = dict(nonce=server.hub.nonce, subject=self.key, action="list")
                for origin in ("", "http://other.invalid"):
                    self.assertEqual(call(base, origin)[0], 403)
                with patch.object(app, "same_user", return_value=False):
                    self.assertEqual(call(base)[0], 403)
                self.assertEqual(call(dict(base, nonce="bad"))[0], 403)
                self.assertEqual(call(base)[0], 200)
                start = dict(base, action="start", id=secrets.token_hex(16), project="Demo",
                             parent="", kind="task", question="汇报", provider="codex",
                             model="sample-pro", speed="default", effort="low")
                code, answer = call(start)
                self.assertEqual(code, 202, answer)
                wait_for(lambda: call(base)[1]["entries"][-1]["status"] == "done")
                self.assertNotIn("PRIVATE", str(call(base)))
            finally:
                server.shutdown()
                thread.join()
