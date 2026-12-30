"""Promote one queued message into the current turn using disposable clients."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
import threading
import unittest
from unittest.mock import patch

import test_live
from test_runs import wait_for
from server import controls, ide_live
from server.history import history


@unittest.skipIf(os.getuid() == 0, "web input is unavailable to root")
class GuideTests(unittest.TestCase):
    def setUp(self):
        self.live = test_live.LiveTests()
        self.addCleanup(self.live.doCleanups)
        self.live.setUp()
        self.hub = self.live.hub

    def guide(self, index=0):
        return self.live.body("guide", **self.live.entry(index))

    def received(self):
        path = self.live.home / "steered.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def test_non_head_uses_current_settings_and_preserves_fifo_and_history(self):
        f = self.live
        f.start()
        f.enqueue("first")
        prompt = "请先检查第二项。\n保留已有文件。"
        queued = f.enqueue(prompt, model="sample-mini", speed="default", effort="low", access="workspace-write")
        f.enqueue("last")
        before = f.get()
        self.assertTrue(before["control"]["canGuide"])
        request = self.guide(1)
        self.assertEqual(request["ref"], queued["id"])
        with ThreadPoolExecutor(max_workers=4) as pool:
            replies = list(pool.map(self.hub.interact, [request] * 4))
        for reply in replies:
            for key in ("id", "action", "ref", "turn"):
                self.assertEqual(reply[key], request[key])
            self.assertEqual(reply["count"], 2)
            self.assertNotIn(prompt, str(reply))
        now = f.get()
        for key in ("key", "round", "model", "effort", "speed", "access"):
            self.assertEqual(now[key], before[key])
        self.assertGreater(now["revision"], before["revision"])
        self.assertEqual([v["text"] for v in now["control"]["pending"]], ["first", "last"])
        self.assertEqual([m["text"] for m in now["messages"] if m["kind"] == "prompt"], ["WAIT live", prompt])
        self.assertIsNone(self.hub.jobs[f.key].writer)
        first, = f.read()
        self.assertEqual(self.received(), [dict(sid=first["sid"], tid=first["turn"], text=prompt,
                                                client=controls.client_id(request["id"]))])
        with self.assertRaises(controls.Conflict):
            self.hub.interact({**request, **f.entry()})  # Do not reuse an id to promote a different entry.
        f.steer("DONE")
        result = f.done(f.key)
        self.assertEqual((result["status"], result["round"], result["pendingCount"]), ("done", 3, 0))
        self.assertEqual([r["prompt"] for r in f.read()], ["WAIT live", "first", "last"])
        task = f.lib.detail(result["key"])[0]
        messages = history(f.home, task)["messages"]
        self.assertEqual([m["text"] for m in messages if m["kind"] == "prompt"],
                         ["WAIT live", prompt, "DONE", "first", "last"])
        self.assertEqual(self.hub.interact(request), replies[0])

    def test_distinct_requests_cannot_guide_the_same_entry_twice(self):
        f = self.live
        f.start()
        f.enqueue("once")
        requests = [self.guide(), self.guide()]
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(self.hub.interact, req) for req in requests]
            errors = [future.exception(timeout=10) for future in futures]
        self.assertEqual(errors.count(None), 1)
        self.assertIsInstance(next(e for e in errors if e), controls.Conflict)
        self.assertEqual([r["text"] for r in self.received()], ["once"])
        self.assertEqual(f.get()["pendingCount"], 0)

    def test_only_current_server_owned_text_can_be_selected(self):
        f = self.live
        f.start()
        f.enqueue("original")
        old = self.guide()
        self.hub.interact(f.body("replace", prompt="edited", **f.entry()))
        current = self.guide()
        with self.assertRaises(PermissionError):
            self.hub.interact(dict(current, nonce="invalid"))
        for extra in (dict(prompt="substitute"), dict(model="sample-pro"), dict(access="workspace-write"),
                      dict(images=[]), dict(answers=[]), dict(ref="bad"), dict(version="bad")):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                self.hub.interact({**current, **extra})
        for key in ("ref", "version"):
            with self.assertRaises(ValueError):
                self.hub.interact({k: v for k, v in current.items() if k != key})
        for invalid in (old, dict(current, turn=test_live.uid()), dict(current, ref=test_live.uid())):
            with self.assertRaises(controls.Conflict):
                self.hub.interact(invalid)
        with patch.object(ide_live, "Connection") as connection, self.assertRaises(ValueError):
            self.hub.interact(dict(current, subject=f.get()["key"]))
        connection.assert_not_called()
        self.assertEqual(self.received(), [])
        self.hub.interact(current)
        self.assertEqual([r["text"] for r in self.received()], ["edited"])

    def test_held_and_redacted_entries_are_not_guidable(self):
        f = self.live
        f.start()
        f.enqueue("being edited")
        f.enqueue("password=PRIVATE")
        self.hub.interact(f.body("hold", **f.entry()))
        for index in (0, 1):
            with self.subTest(index=index), self.assertRaises(controls.Conflict):
                self.hub.interact(self.guide(index))
        self.assertNotIn("PRIVATE", str(f.get()))
        self.assertEqual((f.get()["heldCount"], f.get()["pendingCount"]), (1, 2))
        self.assertEqual(self.received(), [])

    def test_question_and_queue_only_clients_never_receive_a_guide(self):
        f = self.live
        job, _ = f.submit(prompt="ASK format")
        f.key = job["id"]
        wait_for(lambda: f.get()["needsInput"])
        f.enqueue("blocked by question")
        self.assertFalse(f.get()["control"]["canGuide"])
        with self.assertRaises(controls.Conflict):
            self.hub.interact(self.guide())
        self.assertEqual(f.get()["pendingCount"], 1)
        options = dict(model="gemini-sample", effort="low", speed="default")
        job, _ = f.submit(provider="gemini", prompt="WAIT Gemini", **options)
        f.key = job["id"]
        wait_for(lambda: f.get()["control"]["canQueue"])
        f.enqueue("queue only", **options)
        self.assertFalse(f.get()["control"]["canGuide"])
        with self.assertRaises(controls.Conflict):
            self.hub.interact(self.guide())
        self.assertEqual(f.get()["pendingCount"], 1)
        self.assertEqual(self.received(), [])

    def test_explicit_rejection_keeps_original_for_its_scheduled_turn(self):
        f = self.live
        f.start()
        f.enqueue("REJECT")
        entry = f.entry()
        with self.assertRaises(controls.Conflict) as failure:
            self.hub.interact(self.guide())
        self.assertNotIsInstance(failure.exception, controls.Uncertain)
        pending, = f.get()["control"]["pending"]
        self.assertEqual((pending["ref"], pending["text"], pending["delivery"]), (entry["ref"], "REJECT", ""))
        self.assertNotIn("REJECT", str(f.get()["messages"]))
        self.assertEqual(self.received(), [])
        f.steer("DONE")
        self.assertEqual(f.done(f.key)["round"], 2)
        self.assertEqual([r["prompt"] for r in f.read()], ["WAIT live", "REJECT"])

    def test_disconnect_keeps_uncertain_receipt_across_retries(self):
        f = self.live
        f.start()
        f.enqueue("DISCONNECT")
        f.enqueue("later")
        request = self.guide()
        for _ in range(2):
            with self.assertRaises(controls.Uncertain):
                self.hub.interact(request)
        row = f.done(f.key)
        self.assertTrue(row["checkDelivery"])
        self.assertEqual(row["control"]["pending"][0]["delivery"], "verify")
        self.assertEqual((row["round"], row["pendingCount"]), (1, 2))
        self.assertEqual([r["text"] for r in self.received()], ["DISCONNECT"])
        self.assertNotIn("DISCONNECT", str(row["messages"]))

    def test_wrong_turn_receipt_freezes_entry_even_after_normal_completion(self):
        f = self.live
        f.start()
        f.enqueue("first")
        f.enqueue("verify me")
        client = self.hub.jobs[f.key].client
        respond = client._response

        def mismatched(event):
            respond({**event, "result": {"turnId": "another-turn"}})

        with patch.object(client, "_response", mismatched), self.assertRaises(controls.Uncertain):
            self.hub.interact(self.guide(1))
        self.assertTrue(f.get()["checkDelivery"])
        for action in ("guide", "hold", "up"):
            with self.subTest(action=action), self.assertRaises(controls.Conflict):
                self.hub.interact(f.body(action, **f.entry(1)))
        f.steer("DONE")
        row = f.done(f.key)
        self.assertEqual((row["round"], row["pendingCount"]), (1, 2))
        self.assertEqual(row["control"]["pending"][1]["delivery"], "verify")
        self.assertEqual([r["text"] for r in self.received()], ["verify me", "DONE"])
        self.assertEqual(len(f.read()), 1)
        self.hub.interact(f.body("remove", **f.entry(1)))
        self.assertFalse(f.get()["checkDelivery"])

    def test_turn_can_finish_before_guide_handler_commits_receipt(self):
        f = self.live
        f.start()
        f.enqueue("DONE")
        f.enqueue("remaining")
        request = self.guide()
        job = self.hub.jobs[f.key]
        client = job.client
        steer = client.steer
        accepted, release = threading.Event(), threading.Event()

        def delay_return(*args, **kwargs):
            result = steer(*args, **kwargs)
            accepted.set()
            self.assertTrue(release.wait(6))
            return result

        with patch.object(client, "steer", delay_return), ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(self.hub.interact, request)
            try:
                self.assertTrue(accepted.wait(4))
                wait_for(lambda: job.process is None or job.round != 1, timeout=4)
                row = f.get()
                self.assertEqual((row["round"], row["pendingCount"]), (1, 2))
                self.assertEqual(row["control"]["pending"][0]["delivery"], "guiding")
                self.assertEqual(len(f.read()), 1)
            finally:
                release.set()
            self.assertEqual(future.result(timeout=4)["ref"], request["ref"])
        row = f.done(f.key)
        self.assertEqual((row["status"], row["round"], row["pendingCount"]), ("done", 2, 0))
        self.assertEqual([r["prompt"] for r in f.read()], ["WAIT live", "remaining"])
        self.assertEqual([r["text"] for r in self.received()], ["DONE"])

    def test_stop_before_client_write_restores_unsent_entry(self):
        f = self.live
        f.start()
        f.enqueue("unsent")
        request = self.guide()
        client = self.hub.jobs[f.key].client
        steer = client.steer
        selected, release = threading.Event(), threading.Event()

        def delay_write(*args, **kwargs):
            selected.set()
            self.assertTrue(release.wait(6))
            return steer(*args, **kwargs)

        with patch.object(client, "steer", delay_write), ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(self.hub.interact, request)
            try:
                self.assertTrue(selected.wait(4))
                row = f.get()
                self.assertEqual(row["control"]["pending"][0]["delivery"], "guiding")
                self.assertFalse(row["control"]["canGuide"])
                self.assertNotIn("unsent", str(row["messages"]))
                self.hub.get(f.key, stop=True, turn=request["turn"])
            finally:
                release.set()
            self.assertIsInstance(future.exception(timeout=4), controls.Conflict)
        row = f.done(f.key)
        self.assertEqual((row["status"], row["pendingCount"]), ("paused", 1))
        self.assertFalse(row["checkDelivery"])
        self.assertEqual(row["control"]["pending"][0]["delivery"], "")
        self.assertEqual(self.received(), [])
        with self.assertRaises(controls.Conflict):
            self.hub.interact(self.guide())

    def test_reference_cannot_cross_jobs_or_turns(self):
        f = self.live
        f.start(prompt="WAIT first job")
        f.enqueue("private to first job")
        foreign = f.entry()
        f.start(prompt="WAIT second job")
        f.enqueue("WAIT next turn")
        f.enqueue("kept for second job")
        with self.assertRaises(controls.Conflict):
            self.hub.interact(f.body("guide", **foreign))
        old_turn = f.get()["control"]["turn"]
        f.steer("DONE")
        wait_for(lambda: f.get()["round"] == 2 and f.get()["control"]["canGuide"])
        with self.assertRaises(controls.Conflict):
            self.hub.interact(dict(self.guide(), turn=old_turn))
        self.hub.interact(self.guide())
        self.assertEqual([r["text"] for r in self.received()], ["DONE", "kept for second job"])
        self.assertEqual(self.received()[-1]["tid"], f.read()[-1]["turn"])
