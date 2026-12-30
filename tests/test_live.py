"""End-to-end runner checks with a private home and a disposable JSON-RPC fixture."""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
import json
import os
import secrets
import threading
import unittest
from unittest.mock import patch

import test_runs
from server import app, controls, ide_live
from server.library import make_key
from server.history import history


def uid():
    return secrets.token_hex(16)


@unittest.skipIf(os.getuid() == 0, "web input is unavailable to root")
class LiveTests(unittest.TestCase):
    def setUp(self):
        fixture = test_runs.TaskTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.hub, self.home, self.lib = fixture.hub, fixture.home, fixture.library
        self.submit, self.done, self.read = fixture.submit, fixture.completed, fixture.read
        (self.home / "live-client").touch()

    def start(self, prompt="WAIT live", **kw):
        job, _ = self.submit(prompt=prompt, **kw)
        self.key = job["id"]
        test_runs.wait_for(lambda: self.get()["tokens"] or self.get()["status"] != "running")
        self.assertTrue(self.get()["control"]["canSteer"])
        self.assertNotIn("PRIVATE", str(self.get()))

    def get(self):
        return self.hub.get(self.key)

    def body(self, action, **kw):
        d = dict(subject=self.key, id=uid(), nonce=self.hub.nonce,
                 action=action, turn=self.get()["control"]["turn"])
        d.update(kw)
        return d

    def steer(self, text):
        return self.hub.interact(self.body("steer", prompt=text))

    def enqueue(self, text, **kw):
        opts = dict(model="sample-pro", speed="inherit", effort="medium", access="read-only")
        opts.update(kw)
        return self.hub.interact(self.body("enqueue", prompt=text, **opts))

    def entry(self, index=0):
        return {k: self.get()["control"]["pending"][index][k] for k in ("ref", "version")}

    def test_active_steering_stream_privacy_and_repeat_receipt(self):
        self.start()
        j = self.get()
        self.assertEqual(j["tokens"], 51)
        self.assertTrue(j["messages"][-1]["streaming"])
        self.assertEqual(j["control"]["files"], ["docs/说明.md"])
        self.assertEqual(j["control"]["plan"][0]["status"], "completed")
        self.assertNotIn("control", self.hub.get(self.key, j["revision"]))
        d = self.body("steer", prompt="保持同一轮")
        with ThreadPoolExecutor(max_workers=6) as ex:
            acks = list(ex.map(self.hub.interact, [d] * 6))
        self.assertEqual(len(set(ack["id"] for ack in acks)), 1)
        self.assertEqual(len((self.home / "steered.jsonl").read_text().splitlines()), 1)
        with self.assertRaises(controls.Conflict):
            self.hub.interact(dict(d, prompt="相同编号不能替换消息"))
        for change in ({"turn": uid()}, {"access": "workspace-write"}, {"prompt": ""}, {"prompt": "x" * 32001},
                       {"prompt": "\ud800"}, {"method": "thread/start"}, {"action": "interrupt"}, {"id": "abc"}):
            with self.assertRaises(ValueError):
                self.hub.interact({**d, "id": uid(), **change})
        with self.assertRaises(PermissionError):
            self.hub.interact({**d, "nonce": ""})
        with self.assertRaises(controls.Conflict):
            self.steer("REJECT")
        self.steer("DONE")
        done = self.done(self.key)
        self.assertEqual(done["round"], 1)
        self.assertEqual(done["status"], "done")
        self.assertNotIn("REJECT", str(done))
        self.assertNotIn("PRIVATE", str(done))
        self.assertEqual(self.hub.interact(d), acks[0])
        with self.assertRaises(controls.Conflict):
            self.steer("too late")
        self.assertNotIn("保持同一轮", str(self.hub.snapshot({})))
        self.assertNotIn("保持同一轮", str(self.read()[0]["args"]))

    def test_queue_cas_edit_remove_reorder_and_persisted_history(self):
        self.start(access="workspace-write")
        self.enqueue("first")
        stale = self.entry()
        self.enqueue("second", model="sample-mini", effort="low", speed="default")
        self.enqueue("discard")
        with self.assertRaises(controls.Conflict):
            self.hub.interact(self.body("remove", **stale))
        self.hub.interact(self.body("replace", prompt="updated", **self.entry()))
        self.hub.interact(self.body("up", **self.entry(1)))
        self.hub.interact(self.body("remove", **self.entry(2)))
        self.assertEqual([r["text"] for r in self.get()["control"]["pending"]], ["second", "updated"])
        self.assertNotIn("updated", str(self.hub.snapshot({})))
        self.steer("DONE")
        row = self.done(self.key)
        self.assertEqual((row["status"], row["round"], row["pendingCount"]), ("done", 3, 0))
        seen = self.read()
        self.assertEqual(len(set(r["sid"] for r in seen)), 1)
        self.assertEqual([r["prompt"] for r in seen], ["WAIT live", "second", "updated"])
        self.assertEqual([r["settings"]["sandbox"] for r in seen], ["workspace-write", "read-only", "read-only"])
        self.assertEqual((seen[1]["speed"], seen[1]["effort"]), ("default", "low"))
        self.assertIsNone(seen[2]["speed"])
        task = self.lib.detail(row["key"])[0]
        messages = history(self.home, task)["messages"]
        self.assertEqual([m["text"] for m in messages if m["role"] == "user"],
                         ["WAIT live", "DONE", "second", "updated"])

    def test_stop_and_steer_reject_wrong_turn_and_queue_pauses(self):
        self.start()
        self.enqueue("WAIT two")
        self.enqueue("not sent")
        stale = self.body("steer", prompt="not sent")
        self.steer("DONE")
        test_runs.wait_for(lambda: self.get()["round"] == 2 and self.get()["tokens"])
        with self.assertRaises(controls.Conflict):
            self.hub.interact(stale)
        for key in (None, self.key):
            with self.assertRaises(controls.Conflict):
                self.hub.get(self.key, stop=True, turn=key)
        self.hub.get(self.key, stop=True, turn=self.get()["control"]["turn"])
        row = self.done(self.key)
        self.assertEqual((row["status"], row["pendingCount"]), ("paused", 1))
        self.assertFalse(row["control"]["canQueue"])
        self.assertEqual(len(self.read()), 2)
        self.hub.interact(self.body("remove", **self.entry()))
        self.assertEqual(self.get()["pendingCount"], 0)

    def test_failure_stops_queue_and_writer_is_reserved(self):
        self.start()
        self.enqueue("unsent", access="workspace-write", speed="fast")
        with self.assertRaises(controls.Conflict):
            self.submit(access="workspace-write")
        self.steer("FAIL")
        row = self.done(self.key)
        self.assertEqual(row["status"], "error")
        self.assertEqual(row["pendingCount"], 1)
        self.assertEqual(len(self.read()), 1)

    def test_edit_holds_original_through_completion_and_can_save_without_replay(self):
        self.start()
        self.enqueue("original")
        old = self.entry()
        hold = self.hub.interact(self.body("hold", **old))
        self.assertTrue(self.get()["control"]["pending"][0]["held"])
        self.assertEqual(hold["version"], self.entry()["version"])
        self.assertEqual(self.hub.snapshot({})["runs"][0]["heldCount"], 1)
        with self.assertRaises(controls.Conflict):
            self.hub.interact(self.body("replace", prompt="old view", **old))
        self.steer("DONE")
        result = self.done(self.key)
        self.assertEqual(result["status"], "paused")
        self.assertEqual(result["pendingCount"], 1)
        self.hub.interact(self.body("replace", prompt="saved after pause", **self.entry()))
        self.assertEqual(self.get()["control"]["pending"][0]["text"], "saved after pause")
        self.assertEqual(len(self.read()), 1)

    def test_editing_second_item_preserves_hold_while_first_is_answered(self):
        self.start()
        self.enqueue("ordinary reply")
        self.enqueue("editing")
        self.hub.interact(self.body("hold", **self.entry(1)))
        protected = self.entry(1)
        with self.assertRaises(controls.Conflict):
            self.hub.interact(self.body("up", **protected))
        self.steer("DONE")
        row = self.done(self.key)
        self.assertEqual((row["round"], row["pendingCount"], row["status"]), (2, 1, "paused"))
        self.assertEqual(protected, self.entry())
        self.hub.interact(self.body("replace", prompt="updated", **protected))
        self.assertEqual(len(self.read()), 2)

    def test_failed_queued_handshake_keeps_unsent_entry(self):
        self.start()
        self.enqueue("must be retained")
        self.enqueue("later")
        (self.home / "unsafe").touch()
        self.steer("DONE")
        result = self.done(self.key)
        self.assertEqual((result["status"], result["pendingCount"]), ("paused", 2))
        self.assertIn("尚未发送", result["error"])
        self.assertFalse(result["checkDelivery"])
        self.assertEqual(result["control"]["pending"][0]["delivery"], "")
        self.assertNotIn("must be retained", str(result["messages"]))
        self.assertEqual(len(self.read()), 1)

    def test_unacknowledged_dispatch_requires_manual_verification(self):
        self.start()
        self.enqueue("LOST_RECEIPT example")
        self.enqueue("then")
        self.steer("DONE")
        result = self.done(self.key)
        self.assertEqual((result["status"], result["pendingCount"]), ("paused", 2))
        self.assertEqual(result["control"]["pending"][0]["delivery"], "verify")
        self.assertTrue(self.hub.snapshot({})["runs"][0]["checkDelivery"])
        self.assertNotIn("LOST_RECEIPT", str(result["messages"]))
        self.assertEqual(len(self.read()), 2)
        self.hub.interact(self.body("remove", **self.entry()))
        self.assertEqual(self.get()["pendingCount"], 1)
        self.assertFalse(self.get()["checkDelivery"])

    def test_no_removal_while_waiting_for_receipt_and_stop_retains_entry(self):
        self.start()
        self.enqueue("SLOW_RECEIPT example")
        self.steer("DONE")
        test_runs.wait_for(lambda: len(self.read()) == 2)
        self.assertEqual(self.get()["control"]["pending"][0]["delivery"], "starting")
        with self.assertRaisesRegex(controls.Conflict, "正在接收"):
            self.hub.interact(self.body("remove", **self.entry()))
        self.hub.get(self.key, stop=True, turn=self.get()["control"]["turn"])
        result = self.done(self.key)
        self.assertEqual(result["status"], "paused")
        self.assertEqual(result["control"]["pending"][0]["delivery"], "verify")

    def test_previous_answer_cannot_unlock_queue_after_hidden_prompt(self):
        self.start()
        self.enqueue("<instructions>internal test</instructions>")
        self.enqueue("must wait")
        self.steer("DONE")
        result = self.done(self.key)
        self.assertEqual(result["status"], "unknown")
        self.assertEqual((result["round"], result["pendingCount"]), (2, 1))
        self.assertEqual(len(self.read()), 2)
        self.assertNotIn("internal test", str(result))

    def test_two_instances_protect_same_directory_and_release_on_withdraw(self):
        from server import workspaces
        workspaces.register(self.lib.state_dir, "Alias", self.home / "demo-project", writable=True)
        peer = app.RunHub(self.lib)
        self.addCleanup(peer.close)
        self.start()
        self.enqueue("pending edit", access="workspace-write")
        task = test_runs.message(nonce=peer.nonce, project="Alias", access="workspace-write", prompt="WAIT peer")
        with self.assertRaisesRegex(controls.Conflict, "编辑"):
            peer.submit(task)
        self.hub.interact(self.body("remove", **self.entry()))
        other = peer.submit(task)
        with self.assertRaisesRegex(controls.Conflict, "编辑"):
            self.enqueue("would clash", access="workspace-write")
        peer.get(other["id"], stop=True)
        test_runs.wait_for(lambda: peer.get(other["id"])["status"] != "running")
        self.enqueue("safe", access="workspace-write")
        self.assertEqual(self.get()["pendingCount"], 1)

    @patch("server.runs.MAX_RECENT", 2)
    def test_pending_queue_survives_recent_list_overflow(self):
        self.start()
        self.enqueue("hold this draft")
        self.steer("FAIL")
        self.done(self.key)
        second, _ = self.submit()
        self.done(second["id"])
        third, _ = self.submit(prompt="WAIT 3")
        self.assertEqual(set(self.hub.jobs), {self.key, third["id"]})
        with self.assertRaisesRegex(controls.Conflict, "待发送"):
            self.submit()
        self.assertEqual(self.get()["control"]["pending"][0]["text"], "hold this draft")
        self.hub.interact(self.body("remove", **self.entry()))
        self.submit()
        self.assertNotIn(self.key, self.hub.jobs)

    def test_queue_limits_redaction_and_permission_guards(self):
        self.start(project="Other")
        with self.assertRaises(ValueError):
            self.enqueue("x", access="workspace-write")
        with self.assertRaises(ValueError):
            self.enqueue("x", model="off-list")
        self.enqueue("password=PRIVATE")
        self.assertNotIn("PRIVATE", str(self.get()))
        self.assertFalse(self.get()["control"]["pending"][0]["editable"])
        with self.assertRaises(controls.Conflict):
            self.hub.interact(self.body("replace", prompt="removed", **self.entry()))
        for i in range(controls.MAX_QUEUE - 1):
            self.enqueue("item " + str(i))
        with self.assertRaises(controls.Conflict):
            self.enqueue("overflow")

    def test_queue_rechecks_the_session_before_launch(self):
        self.start()
        self.enqueue("never sent")
        with patch.object(self.hub, "_resume", return_value="00000000-0000-0000-0000-000000000009"):
            self.steer("DONE")
            row = self.done(self.key)
        self.assertEqual(row["status"], "paused")
        self.assertIn("队列已暂停", row["error"])
        self.assertEqual(len(self.read()), 1)

    def test_client_rejected_before_prompt_on_permission_mismatch(self):
        (self.home / "unsafe").touch()
        j, _ = self.submit(prompt="never sent")
        self.assertEqual(self.done(j["id"])["status"], "error")
        self.assertFalse((self.home / "observed.jsonl").exists())

    def test_question_user_reply_and_no_implicit_approval(self):
        j, _ = self.submit(prompt="ASK first")
        self.key = j["id"]
        test_runs.wait_for(lambda: self.get()["needsInput"])
        q = self.get()["control"]["question"]
        self.assertFalse(self.get()["control"]["canSteer"])
        self.assertEqual(q["questions"][0]["options"][0]["label"], "简报")
        for change in (dict(ref=uid(), answers=["no"]), dict(ref=q["ref"], answers=["one", "extra"]),
                       dict(ref=q["ref"], answers=[])):
            with self.assertRaises(ValueError):
                self.hub.interact(self.body("answer", **change))
        self.hub.interact(self.body("answer", ref=q["ref"], answers=["简报"]))
        result = self.done(j["id"])
        self.assertIn("简报", str(result["messages"]))
        self.assertFalse(result["needsInput"])
        j, _ = self.submit(prompt="DENY tool")
        result = self.done(j["id"])
        self.assertEqual(result["status"], "done")
        self.assertNotIn("PRIVATE", str(result))

    def test_disconnect_does_not_silently_retry(self):
        self.start()
        body = self.body("steer", prompt="DISCONNECT")
        for _ in range(2):
            with self.assertRaises(controls.Uncertain):
                self.hub.interact(body)
        self.assertEqual(self.done(self.key)["status"], "error")
        self.assertEqual(len((self.home / "steered.jsonl").read_text().splitlines()), 1)

    def test_gemini_only_queues_and_resumes_same_conversation(self):
        j, _ = self.submit(provider="gemini", prompt="WAIT Gemini", model="gemini-sample", effort="high", speed="default")
        self.key = j["id"]
        test_runs.wait_for(lambda: self.get()["control"]["canQueue"])
        with self.assertRaises(controls.Conflict):
            self.steer("not supported")
        self.enqueue("next", model="gemini-sample", effort="low", speed="default")
        (self.home / "continue").touch()
        row = self.done(self.key)
        self.assertEqual((row["status"], row["round"]), ("done", 2))
        a, b = self.read()
        self.assertEqual(a["sid"], b["sid"])
        self.assertIn("gemini-sample-low", b["args"])

    def test_gemini_queue_checks_new_permission_against_actual_directory(self):
        j, _ = self.submit(provider="gemini", prompt="WAIT Gemini", model="gemini-sample",
                           effort="high", speed="default")
        self.key = j["id"]
        test_runs.wait_for(lambda: self.get()["control"]["canQueue"])
        sid = self.read()[0]["sid"]
        self.lib.sources["gemini"] = lambda _: [
            dict(id=sid, source="Antigravity", project="Demo", cwd="", status="done")]
        self.enqueue("unsent", model="gemini-sample", effort="low", speed="default", access="workspace-write")
        (self.home / "continue").touch()
        final = self.done(self.key)
        self.assertEqual(final["status"], "paused")
        self.assertIn("无法确认原会话目录", final["error"])
        self.assertEqual(len(self.read()), 1)
        self.assertEqual(final["pendingCount"], 1)

    def test_description_survives_new_turn_and_redacts_secrets(self):
        self.start()
        key = self.get()["key"]
        self.lib.snapshot(force=True)
        self.lib.edit(key, dict(description="只做检查\npassword=PRIVATE"))
        with self.assertRaises(ValueError):
            self.lib.edit(key, dict(description="x" * 2001))
        self.steer("DONE")
        self.done(self.key)
        note = self.lib.snapshot(force=True)["tasks"][0]["description"]
        self.assertEqual(note, "只做检查\n[已隐藏]")
        self.assertNotIn("只做检查", str(self.get()["messages"]))
        self.assertNotIn("PRIVATE", self.lib.labels_file.read_text())
        self.lib.edit(key, dict(description=""))
        self.assertNotIn("description", self.lib.detail(key)[0])

    def test_live_endpoints_require_same_user_nonce_and_origin(self):
        httpd = app.OfficeServer(0, self.lib, "fixture")
        worker = threading.Thread(target=httpd.serve_forever, daemon=True)
        worker.start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        origin = "http://127.0.0.1:" + str(httpd.server_port)

        def request(op, data, *, source=origin, owner=True):
            h = HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)
            headers = {"Content-Type": "application/json", "X-Agent-Office": "1", "Authorization": "Bearer fixture"}
            if source:
                headers["Origin"] = source
            with patch.object(app, "same_user", return_value=owner):
                try:
                    h.request("POST", "/api/" + op, json.dumps(data), headers)
                    res = h.getresponse()
                    res.read()
                    return res.status
                finally:
                    h.close()
        for name in ("interact", "attach", "changes", "references"):
            ok = dict(nonce=httpd.hub.nonce)
            self.assertEqual(request(name, ok, owner=False), 403)
            self.assertEqual(request(name, ok, source=None), 403)
            self.assertEqual(request(name, ok, source="https://unrelated.invalid"), 403)
            self.assertEqual(request(name, {"nonce": "random"}), 403)
            self.assertEqual(request(name, dict(ok, path="/outside")), 400)
        self.assertEqual(request("attach", dict(ok, key="codex-" + "1" * 24)), 409)
        self.assertEqual(request("references", dict(ok, project="Demo", folder="", query="")), 200)
        ticket = {"id": uid()}
        self.assertEqual(request("figure", ticket, owner=False), 403)
        self.assertEqual(request("figure", ticket, source=None), 403)
        self.assertEqual(request("figure", ticket, source="https://unrelated.invalid"), 403)
        self.assertEqual(request("figure", {**ticket, "path": "image.png"}), 400)
        self.assertEqual(request("figure", ticket), 404)

    def test_inline_images_only_on_supported_models_never_returned_in_json(self):
        import base64
        from pathlib import Path
        data = base64.b64encode((Path(__file__).parents[1] / "docs/office.png").read_bytes()).decode()
        image = "data:image/png;base64," + data
        for invalid in [["http://example.invalid/x"], ["/tmp/x"], [image] * 4, None, [{}], ["data:image/png;base64,xxx"],
                        [image.replace("image/png", "image/jpeg")], ["data:image/png;base64," + "A" * 4300000]]:
            with self.assertRaises(ValueError):
                self.submit(images=invalid)
        with self.assertRaises(ValueError):
            self.submit(model="sample-mini", effort="low", speed="default", images=[image])
        with self.assertRaises(ValueError):
            self.submit(provider="gemini", model="gemini-sample", effort="low", speed="default", images=[image])
        self.start(images=[image])
        self.assertTrue(self.get()["control"]["images"])
        self.assertEqual(self.get()["messages"][0]["imageCount"], 1)
        self.hub.interact(self.body("steer", prompt="second", images=[image, image]))
        self.assertIn(2, [m.get("imageCount") for m in self.get()["messages"]])
        self.assertNotIn("base64", str(self.get()))
        self.assertNotIn("base64", str(self.read()))
        with self.assertRaises(ValueError):
            self.enqueue("not allowed", images=[image])
        self.steer("DONE")
        self.done(self.key)

    def test_external_ide_can_only_receive_an_exact_active_turn(self):
        sid = "00000000-0000-0000-0000-000000000001"
        self.key = key = make_key("codex", sid)
        cwd = str(self.hub.spaces["Demo"].directory())
        sample = dict(id=sid, source="Codex", title="external", status="running", cwd=cwd, project="Demo")
        self.lib.sources = {"codex": lambda home: [sample]}
        self.lib.invalidate()
        sent = []
        tid = "original"
        loaded = True

        class Rpc:
            def __init__(self, home):
                self.home = home

            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def call(self, method, args, rid):
                if method == "thread/loaded/list":
                    return dict(data=[sid] if loaded else [])
                if method == "thread/read":
                    assert args == dict(threadId=sid, includeTurns=False)
                    return dict(thread=dict(id=sid, cwd=cwd, status={"type": "active"}, canAcceptDirectInput=True))
                if method == "thread/turns/list":
                    assert args == dict(threadId=sid, limit=1, itemsView="notLoaded")
                    return dict(data=[dict(id=tid, status="inProgress")])
                assert method == "turn/steer"
                sent.append(args)
                return dict(turnId=tid)
        with patch.object(ide_live, "Connection", Rpc):
            info = self.hub.attach(key)
            self.assertFalse(info["canQueue"])
            self.assertEqual(info["origin"], "ide")
            self.assertEqual(sent, [])
            base = dict(id=uid(), nonce=self.hub.nonce, subject=key, action="steer", turn=info["turn"], prompt="test")
            self.hub.interact(base)
            self.hub.interact(base)
            self.assertEqual(sent, [dict(threadId=sid, expectedTurnId=tid, clientUserMessageId=controls.client_id(base["id"]),
                                         input=controls.input_block("test"))])
            for change in (dict(action="enqueue"), dict(access="workspace-write"), dict(method="stop"),
                           dict(threadId=sid), dict(turn=uid())):
                with self.assertRaises(ValueError):
                    self.hub.interact({**base, "id": uid(), **change})
            tid = "another-turn"
            with self.assertRaises(controls.Conflict):
                self.hub.interact(dict(base, id=uid()))
            loaded = False
            with self.assertRaises(controls.Conflict):
                self.hub.attach(key)
            loaded = True
            original = sample.copy()
            for change in (dict(status="done"), dict(parentId=uid()), dict(archived=True), dict(project="Other"),
                           dict(cwd="/"), dict(source="Other")):
                sample.update(change)
                self.lib.invalidate()
                with self.assertRaises(controls.Conflict):
                    self.hub.attach(key)
                sample.clear()
                sample.update(original)
            self.assertEqual(len(sent), 1)

    def test_unix_control_socket_rejects_files_and_wrong_peer(self):
        import socket
        import struct
        from unittest.mock import MagicMock
        path = self.home / ".codex/app-server-control/app-server-control.sock"
        path.parent.mkdir()
        path.touch(mode=0o600)
        with self.assertRaises(OSError):
            with ide_live.Connection(self.home):
                pass
        path.unlink()
        with socket.socket(socket.AF_UNIX) as listener:
            listener.bind(str(path))
            path.chmod(0o666)
            with self.assertRaises(OSError):
                with ide_live.Connection(self.home):
                    pass
            path.chmod(0o600)
            s = MagicMock()
            s.getsockopt.return_value = struct.pack("3i", 1, os.getuid() + 1, 0)
            with patch.object(ide_live.socket, "socket", return_value=s), self.assertRaises(OSError):
                with ide_live.Connection(self.home):
                    pass
            s.sendall.assert_not_called()

    def test_patch_preview_is_scoped_separate_and_redacted(self):
        self.start(access="workspace-write")
        j = self.get()
        self.assertNotIn("新说明", str(j))
        self.assertEqual(j["control"]["changeCount"], 1)
        with self.assertRaises(controls.Conflict):
            self.hub.changes(j["id"], uid())
        preview = self.hub.changes(j["id"], j["control"]["turn"])
        self.assertNotIn("PRIVATE", str(preview))
        self.assertIn("新说明", str(preview))
        client = self.hub.jobs[self.key].client
        with client.job.lock:
            client._file_summary([dict(path=name, kind={"type": "add"}, diff="PRIVATE") for name in
                                  (".env", ".git/info", "key.pem", "/tmp/file", "../sibling", "auth.json")])
            self.assertEqual(len(client.job.changes), 1)
