"""Test every dispatch with disposable local CLIs. No network or paid models."""
from contextlib import closing
from http.client import HTTPConnection
import io
import json
import os
from pathlib import Path
import secrets
import tempfile
import threading
import time
from unittest import TestCase, skipIf
from unittest.mock import patch

import fake_clients
from server import app, codex, engines, events, gemini, runs, workspaces
from server.library import Library, make_key
from server.history import history


def wait_for(expression, timeout=6):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        if result := expression():
            return result
        time.sleep(.025)
    raise AssertionError("timed out waiting for fixture")


def message(**values):
    body = dict(id=secrets.token_hex(16), project="Demo", provider="codex", model="sample-pro",
                access="read-only", speed="fast", effort="high", prompt="请核对变更。", key="")
    body.update(values)
    return body


class EventTests(TestCase):
    def test_explicit_public_phases_and_consistent_cleaning(self):
        j = runs.Job("a"*32, {"provider":"codex"}, "", "代办 密码：PRIVATE")
        t = j.transcript
        for key, value in (("private", True), ("recipient", "tool"), ("channel", "analysis"),
                           ("role", "developer"), ("source", "SYSTEM")):
            item = dict(type="agent_message", text="PRIVATE")
            t.consume({"type":"item.completed", "item":item, key:value})
            t.consume({"type":"item.completed", "item":{**item, key:value}})
        t.consume(dict(type="item.completed", item=dict(type="agent_message", phase="commentary", text="进展")))
        t.consume(dict(type="turn.completed"))
        self.assertEqual(t.messages[-1]["kind"], "progress")
        self.assertFalse(t.answered())
        self.assertNotIn("PRIVATE", str(j.info(0)))
        t = events.Transcript("gemini", "", "你好")
        t.consume(dict(event="result", result=dict(hidden=True, response="PRIVATE")))
        self.assertNotIn("PRIVATE", str(t.export()))

    def test_client_cannot_switch_the_target_mid_conversation(self):
        sid = "00000000-0000-0000-0000-000000000001"
        for provider in ("codex", "gemini"):
            t = events.Transcript(provider, make_key(provider, sid), "follow-up")
            t.identify(sid)
            with self.assertRaises(ValueError):
                t.identify(sid[:-1]+"2")
            self.assertTrue(t.failed)
            self.assertFalse(t.task)

    def test_unknown_lines_hidden_payloads_warnings_and_running_text(self):
        t = events.Transcript("gemini", "", "你好")
        t.consume({"event": "step_update", "step_update": dict(step_type="agent_response", text_delta="第一")})
        self.assertEqual(t.export()[-1]["text"], "第一")
        t.consume({"event": "step_update", "step_update": dict(step_type="agent_response", text_delta="句。")})
        t.consume({"event": "result", "result": dict(status="SUCCESS", response="第一句。")})
        self.assertEqual(len(t.export()), 2)
        self.assertEqual(t.export()[-1]["kind"], "answer")
        c = events.Transcript("codex", "", "测试")
        c.consume(dict(type="item.completed", item=dict(type="error", severity="warning", message="PRIVATE")))
        self.assertNotIn("PRIVATE", c.notice)
        raw = b'unknown\n123\n[]\n' + b'x'*75 + b'{"type":"hidden"}\n{"type":"turn.completed"}\n'
        with patch.object(events, "LINE_LIMIT", 32):
            for event in events.lines(io.BytesIO(raw)):
                c.consume(event)
        self.assertTrue(c.partial)
        self.assertTrue(c.finished)
        self.assertIsNone(c.tokens)

    def test_model_variants_and_speed_capabilities(self):
        data = engines.agy_models("gemini-pro-low    Pro (Low)\ngemini-pro-high    Pro (High)\n"
                                 "gemini-fast       Fast\nunrelated    No\n--bad  Invalid\n")
        self.assertEqual([m["id"] for m in data], ["gemini-pro", "gemini-fast"])
        self.assertEqual(data[0]["variants"]["high"], "gemini-pro-high")
        self.assertEqual(data[1]["speeds"], ["default"])


@skipIf(os.getuid() == 0, "task dispatch is unavailable to root")
class TaskTests(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.state = app.state_folder(self.home)
        fake_clients.install(self.home)
        self.project = self.home / "demo-project"
        self.project.mkdir()
        self.other = self.home / "other"
        self.other.mkdir()
        workspaces.register(self.state, "Demo", self.project, primary=True, writable=True)
        workspaces.register(self.state, "Other", self.other, "次要")
        self.library = Library(self.home, self.state, dict(codex=codex.collect, gemini=gemini.collect), ttl=.01)
        self.hub = runs.RunHub(self.library)
        self.addCleanup(self.shutdown)

    def shutdown(self):
        for job in self.hub.jobs.values():
            job.stop()
            wait_for(lambda: job.status != "running")

    def read(self):
        return [json.loads(line) for line in (self.home / "observed.jsonl").read_text().splitlines()]

    def submit(self, **kw):
        body = message(nonce=self.hub.nonce, **kw)
        return self.hub.submit(body), body

    def completed(self, key):
        wait_for(lambda: self.hub.get(key)["status"] != "running")
        return self.hub.get(key)

    def test_private_registration_disallows_wrong_accounts_and_links(self):
        config = self.state / workspaces.FILENAME
        self.assertEqual(config.stat().st_mode & 0o777, 0o600)
        self.assertEqual(len(self.hub.spaces), 2)
        self.assertEqual(self.hub.snapshot({})["layout"]["primary"], [dict(project="Demo", label="Demo")])
        with patch.object(workspaces, "account", return_value="someone-else"):
            with self.assertRaises(ValueError):
                workspaces.load(self.state)
        config.chmod(0o644)
        with self.assertLogs("agent-office", level="WARNING"):
            hub = runs.RunHub(self.library)
        self.assertTrue(hub.bad_config)
        self.assertFalse(hub.snapshot({})["canCompose"])
        with self.assertRaises(PermissionError):
            hub.check(hub.nonce)
        config.chmod(0o600)
        self.project.rename(self.home / "old")
        self.project.symlink_to(self.other)
        with self.assertRaises(ValueError):
            self.submit()
        with self.assertRaises(ValueError):
            workspaces.Workspace("Root", "/", "Root").directory()
        self.other.chmod(0o777)
        with self.assertRaises(ValueError):
            self.submit(project="Other")

    def test_login_model_and_option_guards(self):
        offline = self.home / "offline-agy"
        offline.touch()
        caps = self.hub.capabilities()
        self.assertEqual(caps["account"], workspaces.account())
        self.assertFalse(caps["engines"]["gemini"]["ready"])
        self.assertEqual(caps["engines"]["gemini"]["login"], "~/.gemini/bin/agy login --no-browser")
        self.assertTrue(caps["engines"]["codex"]["ready"])
        self.assertEqual(len(caps["engines"]["codex"]["models"]), 2)
        self.assertNotIn("sample-not-listed", str(caps))
        with self.assertRaisesRegex(ValueError, "登录|login"):
            self.submit(provider="gemini")
        for overrides in (dict(project="../"), dict(model="--bad"), dict(prompt=" \n"), dict(prompt="x"*32001),
                          dict(prompt="x\0"), dict(prompt="\ud800"), dict(effort="bad"), dict(speed="inherit"),
                          dict(id="123"), dict(prompt=54), dict(extra=1), dict(access="anything"),
                          dict(project="Other", access="workspace-write"), dict(provider="other"),
                          dict(key="no-such-task"), dict(model="sample-mini", effort="low", speed="fast")):
            with self.subTest(overrides=list(overrides)), self.assertRaises(ValueError):
                self.submit(**overrides)
        with self.assertRaises(PermissionError):
            self.hub.submit(message(nonce="invalid"))
        self.assertFalse((self.home/"observed.jsonl").exists())

    def test_round_trip_cli_resume_permissions_and_public_history(self):
        prompt = "测试 $(touch bad) ' --model another\n第二行"
        with patch.dict(os.environ, {"TEST_PRIVATE_VARIABLE": "PRIVATE"}):
            started, body = self.submit(prompt=prompt, access="workspace-write")
            self.hub.submit(body)
            result = self.completed(started["id"])
        self.assertEqual(result["status"], "done", result)
        self.assertNotIn("PRIVATE", str(result))
        self.assertEqual(result["tokens"], 50)
        self.assertEqual([m["kind"] for m in result["messages"]], ["prompt", "progress", "answer"])
        self.assertNotIn("messages", self.hub.get(started["id"], result["revision"]))
        self.assertNotIn("messages", self.hub.snapshot({})["runs"][0])
        record, = self.read()
        self.assertEqual(record["prompt"], prompt)
        self.assertEqual(record["cwd"], str(self.project))
        self.assertNotIn(prompt, str(record["args"]))
        self.assertFalse((self.project / "bad").exists())
        for flag in ("workspace-write", "approval_policy=\"never\"", 'service_tier="fast"',
                     'model_reasoning_effort="high"', "--ignore-user-config"):
            self.assertIn(flag, record["args"])
        task, = self.library.snapshot()["tasks"]
        self.assertEqual(task["project"], "Demo")
        self.assertEqual(task["speed"], "fast")
        self.assertEqual(task["effort"], "high")
        self.assertEqual(task["key"], result["key"])
        self.assertEqual(task["status"], "done")
        self.assertEqual(len(history(self.home, task)["messages"]), 3)
        self.assertTrue((self.state / "origins.json").exists())
        with self.assertRaises(ValueError):
            self.submit(key=result["key"], speed="fast")
        again, _ = self.submit(key=result["key"], prompt="继续", speed="inherit", effort="medium")
        resumed = self.completed(again["id"])
        self.assertEqual(resumed["status"], "done")
        record, second = self.read()
        self.assertIn("resume", second["args"])
        self.assertIn("read-only", second["args"])
        self.assertIn('model_reasoning_effort="medium"', second["args"])
        self.assertNotIn("service_tier", str(second["args"]))
        self.assertEqual(record["sid"], second["sid"])
        self.assertEqual(len(history(self.home, task)["messages"]), 6)
        self.assertEqual(len(self.library.snapshot()["tasks"]), 1)

    def test_gemini_stream_and_follow_up(self):
        request = dict(provider="gemini", model="gemini-sample", speed="default", effort="high",
                       project="Other", prompt="概括当前情况。\n请精简。")
        started, _ = self.submit(**request)
        result = self.completed(started["id"])
        self.assertEqual(result["status"], "done", result)
        self.assertNotIn("PRIVATE", str(result))
        self.assertEqual(result["tokens"], 12)
        self.assertEqual(len(result["messages"]), 2)
        task, = self.library.snapshot()["tasks"]
        self.assertEqual(task["project"], "Other")
        self.assertEqual(result["key"], task["key"])
        self.assertEqual(task["status"], "done")
        self.assertEqual(len(history(self.home, task)["messages"]), 2)
        again, _ = self.submit(key=result["key"], **request)
        self.assertEqual(self.completed(again["id"])["status"], "done")
        first, second = self.read()
        self.assertEqual(first["prompt"], request["prompt"])
        self.assertEqual(first["sid"], second["sid"])
        for flag in ("--sandbox", "--no-server", "--disable-slash-commands", "plan", "gemini-sample-high",
                     "--conversation", "--input-format", "stream-json", "--effort", "high"):
            self.assertIn(flag, second["args"])
        self.assertNotIn("--dangerously-skip-permissions", second["args"])

    def test_reject_wrong_session_and_concurrent_runs(self):
        sid = "12345678-1111-2222-3333-1234567890ab"
        key = make_key("codex", sid)
        base = dict(id=sid, title="sample", project="Demo", source="Codex", status="done")
        for change in (dict(status="waiting"), dict(status="running"), dict(status="unknown"),
                       dict(archived=True), dict(branchKind="agent"), dict(project="Other"),
                       dict(source="Antigravity"), dict(cwd=str(self.other))):
            self.library.sources["codex"] = lambda _: [{**base, **change}]
            self.library.invalidate()
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.submit(key=key, speed="inherit")
        self.library.sources["codex"] = lambda _: [base]
        self.library.invalidate()
        a, _ = self.submit(key=key, prompt="WAIT 1", access="workspace-write", speed="inherit")
        with self.assertRaisesRegex(runs.Conflict, "会话"):
            self.submit(key=key, speed="inherit")
        with self.assertRaisesRegex(runs.Conflict, "编辑"):
            self.submit(access="workspace-write")
        b, _ = self.submit(prompt="WAIT 2")
        c, _ = self.submit(prompt="WAIT 3")
        with self.assertRaises(runs.Conflict):
            self.submit()
        wait_for(lambda: len(self.hub.get(a["id"])["messages"]) == 2)
        self.hub.get(a["id"], stop=True)
        self.assertEqual(self.completed(a["id"])["status"], "paused")
        for other in (b, c):
            self.assertEqual(self.hub.get(other["id"])["status"], "running")
        with self.assertRaises(ValueError):
            self.hub.get("1234", stop=True)
        with self.assertRaises(KeyError):
            self.hub.get(secrets.token_hex(16), stop=True)

    def test_safe_client_failure(self):
        first, _ = self.submit(prompt="FAIL")
        result = self.completed(first["id"])
        self.assertEqual(result["status"], "error")
        self.assertIn("登录", result["error"])
        self.assertNotIn("PRIVATE", str(result))

    def test_close_reaps_process_group_when_leader_exited(self):
        with patch.object(runs, "STOP_SIGNALS", ((.15, runs.signal.SIGTERM), (.35, runs.signal.SIGKILL))):
            started, _ = self.submit(prompt="ORPHAN")
            wait_for(lambda: (self.home / "waiting-child").is_file())
            time.sleep(.1)
            self.hub.close()
            self.assertEqual(self.hub.get(started["id"])["status"], "paused")
            self.assertFalse(self.hub.jobs[started["id"]].worker.is_alive())
            with self.assertRaises(runs.Conflict):
                self.submit()

    def test_same_account_required_even_with_a_correct_bearer(self):
        with app.OfficeServer(0, self.library, "test-only") as server:
            thread = threading.Thread(target=server.serve_forever, args=(.01,), daemon=True)
            thread.start()
            base = f"http://127.0.0.1:{server.server_port}"

            def request(path, data=None, origin=base, **headers):
                opts = {"X-Agent-Office": "1", "Content-Type": "application/json", **headers}
                if origin:
                    opts["Origin"] = origin
                with closing(HTTPConnection("127.0.0.1", server.server_port, timeout=4)) as c:
                    c.request("POST" if data is not None else "GET", path,
                              json.dumps(data) if data is not None else None, opts)
                    r = c.getresponse()
                    return r.status, json.loads(r.read())

            try:
                code, caps = request("/api/composer")
                self.assertEqual(code, 200)
                body = message(nonce=caps["nonce"])
                with patch.object(app, "same_user", return_value=False):
                    for path in ("/", "/api/office", "/api/composer", "/api/history", "/api/open",
                                 "/api/edit", "/api/send", "/api/output", "/api/stop"):
                        self.assertEqual(request(path, None if path == "/" else body,
                                                 Authorization="Bearer test-only")[0], 403)
                for origin in (None, "http://other.invalid", "http://localhost:81"):
                    self.assertEqual(request("/api/send", body, origin=origin)[0], 403)
                self.assertEqual(request("/api/send", {**body, "nonce": "no"})[0], 403)
                self.assertFalse((self.home/"observed.jsonl").exists())
                status, run = request("/api/send", body)
                self.assertEqual(status, 202)
                wait_for(lambda: server.hub.get(run["id"])["status"] != "running")
                item = {"id": run["id"], "nonce": caps["nonce"]}
                self.assertEqual(request("/api/output", item)[1]["status"], "done")
                self.assertEqual(request("/api/stop", {**item, "pid": 1})[0], 400)
                self.assertEqual(request("/api/stop", item)[1]["status"], "done")
            finally:
                server.shutdown()
                thread.join()
