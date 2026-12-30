"""Two local Codex clients, with no credentials, external calls or user files."""
from concurrent.futures import ThreadPoolExecutor
import os
import secrets
import time
import unittest
from unittest.mock import patch
import uuid

import fake_clients
import test_runs
from server import controls, deferred, runs, workspaces
from server.library import make_key, Library


def uid():
    return secrets.token_hex(16)


@unittest.skipIf(os.getuid() == 0, "task input requires a regular account")
class DeferredTests(unittest.TestCase):
    def setUp(self):
        for k, v in (("POLL", .04), ("SETTLE", .04), ("LOCK_GRACE", .35)):
            m = patch.object(deferred, k, v)
            m.start()
            self.addCleanup(m.stop)
        fixture = test_runs.TaskTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.hub, self.home, self.lib = fixture.hub, fixture.home, fixture.library
        self.done, self.read = fixture.completed, fixture.read
        (self.home / "live-client").touch()
        self.sid, self.tid = str(uuid.uuid4()), str(uuid.uuid4())
        self.key = make_key("codex", self.sid)
        self.file = self.home / ".codex/sessions" / ("rollout-" + self.sid + ".jsonl")
        self.file.parent.mkdir(parents=True)
        fake_clients.write(self.file, type="session_meta",
                           payload=dict(id=self.sid, source="exec", cwd=str(fixture.project)))
        self.file.chmod(0o600)
        self.event("task_started")
        self.event("user_message", message="Original")
        self.lib.remember_project(self.key, "Demo")
        self.control = self.hub.attach(self.key)
        self.assertEqual(self.control["origin"], "deferred")
        self.assertFalse(self.control["canSteer"])
        self.assertTrue(self.control["canQueue"] and self.control["canAsk"])

    def event(self, kind, **fields):
        data = dict(type=kind, turn_id=self.tid)
        data.update(fields)
        fake_clients.write(self.file, timestamp=int(time.time()), type="event_msg", payload=data)

    def end(self):
        self.event("task_complete", last_agent_message="Completed")

    def body(self, mode="defer", **fields):
        body = test_runs.message(key=self.key, mode=mode, nonce=self.hub.nonce, turn=self.control["turn"],
                                 prompt="Supplement", speed="default" if mode == "ask" else "inherit")
        body.update(fields)
        return body

    def action(self, run, action, **fields):
        c = self.hub.get(run["id"])["control"]
        body = dict(id=uid(), action=action, nonce=self.hub.nonce, turn=c["turn"], subject=run["id"])
        if action == "enqueue":
            body.update(model="sample-pro", effort="medium", speed="inherit", access="read-only")
        else:
            body.update({k: c["pending"][0][k] for k in ("ref", "version")})
        return self.hub.interact({**body, **fields})

    def untouched(self):
        self.assertFalse((self.home / "observed.jsonl").exists())
        self.assertFalse((self.home / "steered.jsonl").exists())

    def test_no_duplicate_no_early_send_and_continue_same_thread(self):
        body = self.body(access="workspace-write")
        with ThreadPoolExecutor(max_workers=3) as pool:
            answers = list(pool.map(self.hub.submit, [body] * 3))
        self.assertEqual({r["id"] for r in answers}, {body["id"]})
        run = answers[0]
        self.assertTrue(run["deferred"])
        self.assertEqual(run["key"], self.key)
        self.assertFalse(run["messages"])
        self.assertEqual(run["pendingCount"], 1)
        self.assertEqual(run["control"]["turn"], body["turn"])
        self.assertTrue(run["control"]["canAsk"])
        self.assertFalse(run["control"]["canSteer"])
        self.assertFalse(run["control"]["canGuide"])
        with self.assertRaises(controls.Conflict):
            self.hub.submit(self.body())
        with self.assertRaises(controls.Conflict):
            self.action(run, "guide")
        self.action(run, "enqueue", prompt="Second")
        self.action(run, "replace", prompt="Edited")
        self.untouched()
        self.end()
        result = self.done(run["id"])
        self.assertEqual((result["status"], result["pendingCount"], result["round"]), ("done", 0, 2))
        self.assertEqual([r["sid"] for r in self.read()], [self.sid, self.sid])
        self.assertEqual([r["prompt"] for r in self.read()], ["Edited", "Second"])
        self.assertEqual([r["settings"]["sandbox"] for r in self.read()], ["workspace-write", "read-only"])

    def test_ask_does_not_block_followup_and_parent_is_unchanged(self):
        run = self.hub.submit(self.body())
        before = self.file.read_bytes()
        q = self.hub.submit(self.body("ask", prompt="First question", turn=run["control"]["turn"]))
        first = self.done(q["id"])
        self.assertEqual(first["status"], "done")
        self.assertNotEqual(first["key"], self.key)
        self.assertEqual(first["questionFor"], self.key)
        self.assertFalse(first["control"]["canQueue"])
        self.assertEqual(self.read()[0]["settings"]["threadId"], self.sid)
        self.assertEqual(self.read()[0]["settings"]["sandbox"], "read-only")
        lib2 = Library(self.home, self.lib.state_dir, self.lib.sources)
        task = lib2.detail(first["key"])[0]
        self.assertEqual((task["branchKind"], task["parent"], task["webQuestion"]), ("question", self.key, True))
        links = self.lib.state_dir / "questions.json"
        self.assertEqual(links.stat().st_mode & 0o777, 0o600)
        self.assertNotIn("question", links.read_text())
        second = test_runs.message(nonce=self.hub.nonce, prompt="Next question", key=task["key"])
        with self.assertRaises(ValueError):
            self.hub.submit(dict(second, access="workspace-write"))
        result = self.done(self.hub.submit(second)["id"])
        self.assertEqual(result["key"], first["key"])
        self.assertEqual(result["questionFor"], self.key)
        self.assertEqual(self.file.read_bytes(), before)
        self.assertEqual(self.hub.get(run["id"])["pendingCount"], 1)
        self.end()
        self.assertEqual(self.done(run["id"])["status"], "done")
        self.assertEqual([r["sid"] for r in self.read()], [task["id"], task["id"], self.sid])

    def test_reject_changed_session_project_permissions_and_extra_arguments(self):
        for extra in (dict(turn=uid()), dict(key=make_key("codex", "other")), dict(project="Other"),
                      dict(provider="gemini"), dict(access="workspace-write"), dict(threadId=self.sid),
                      dict(turn=""), dict(path="/"), dict(mode="unknown"), dict(approvalPolicy="always")):
            with self.assertRaises(ValueError):
                self.hub.submit({**self.body("ask"), **extra})
        with self.assertRaises(PermissionError):
            self.hub.submit(self.body(nonce="no"))
        self.end()
        for mode in ("ask", "defer"):
            with self.assertRaises(controls.Conflict):
                self.hub.submit(self.body(mode))
        self.untouched()

    def test_one_queue_per_session_across_servers(self):
        self.hub.submit(self.body())
        other = runs.RunHub(self.lib)
        self.addCleanup(other.close)
        with self.assertRaises(controls.Conflict):
            other.submit(self.body(nonce=other.nonce))
        self.untouched()

    def test_remove_last_or_cancel_does_not_stop_source(self):
        original = self.file.read_bytes()
        for via_stop in (False, True):
            run = self.hub.submit(self.body())
            if via_stop:
                self.hub.get(run["id"], stop=True, turn=run["control"]["turn"])
            else:
                self.action(run, "remove")
            final = self.done(run["id"])
            self.assertEqual((final["status"], final["pendingCount"]), ("paused", 0))
            self.assertEqual(self.file.read_bytes(), original)
        self.untouched()

    def check_paused(self, run):
        result = self.done(run["id"])
        self.assertEqual((result["status"], result["pendingCount"]), ("paused", 1))
        self.assertEqual(result["control"]["pending"][0]["text"], "Supplement")
        self.assertFalse(result["messages"])
        self.untouched()

    def test_other_turn_started(self):
        run = self.hub.submit(self.body())
        self.end()
        self.event("task_started", turn_id=str(uuid.uuid4()))
        self.check_paused(run)

    def test_cancel_confirmation_cannot_stop_the_resumed_turn(self):
        run = self.hub.submit(self.body(prompt="WAIT real continuation"))
        old = run["control"]["turn"]
        self.end()
        test_runs.wait_for(lambda: self.hub.get(run["id"])["control"]["canSteer"])
        for turn in (None, old):
            with self.assertRaises(controls.Conflict):
                self.hub.get(run["id"], stop=True, turn=turn)
        self.assertFalse(self.hub.get(run["id"])["stopping"])

    def test_original_aborted(self):
        run = self.hub.submit(self.body())
        self.event("turn_aborted")
        self.check_paused(run)

    def test_cannot_confirm_success(self):
        run = self.hub.submit(self.body())
        self.event("task_complete")
        self.check_paused(run)

    def test_existing_native_queue(self):
        run = self.hub.submit(self.body())
        (self.home / "native-queue").touch()
        self.end()
        self.check_paused(run)

    def test_revoking_project_edit_permission_while_waiting_pauses_the_queue(self):
        run = self.hub.submit(self.body(access="workspace-write"))
        workspaces.register(self.lib.state_dir, "Demo", self.hub.spaces["Demo"].directory(), writable=False)
        self.end()
        self.check_paused(run)

    def test_resume_reports_newer_turn(self):
        run = self.hub.submit(self.body())
        (self.home / "changed-turn").touch()
        self.end()
        self.check_paused(run)

    def test_wrong_fork_source_never_receives_question(self):
        (self.home / "wrong-parent").touch()
        run = self.hub.submit(self.body("ask"))
        self.assertEqual(self.done(run["id"])["status"], "error")
        self.untouched()
