"""Synthetic, account-local log fixtures. No clients or network."""
from dataclasses import FrozenInstanceError
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from server import turn_proof as proof
from server.library import Library, make_key


SID = "12345678-1111-2222-3333-123456789012"
OTHER = "12345678-1111-2222-3333-123456789013"
NOW = 1700000000


def record(kind, fields, ordinal=None):
    row = dict(type=kind, timestamp=NOW, payload=fields)
    if ordinal is not None:
        row["ordinal"] = ordinal
    return (json.dumps(row, ensure_ascii=False) + "\n").encode()


def event(kind, turn="one", ordinal=None, **fields):
    if turn is not None:
        fields["turn_id"] = turn
    return record("event_msg", dict(type=kind, **fields), ordinal)


def started(turn="one", ordinal=None):
    return event("task_started", turn, ordinal, started_at=NOW)


def done(turn="one", ordinal=None, **fields):
    payload = dict(started_at=NOW, completed_at=NOW + 1, last_agent_message="已完成。")
    return event("task_complete", turn, ordinal, **{**payload, **fields})


class TurnProofTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name).resolve()
        self.folder = self.home / ".codex/sessions/2025/01/01"
        self.folder.mkdir(parents=True)
        self.file = self.folder / ("rollout-2025-01-01T00-00-00-" + SID + ".jsonl")
        self.cwd = str(self.home / "Example")
        rows = [dict(id=SID, source="Codex", status="running", cwd=self.cwd)]
        library = Library(self.home, self.home / "state", {"codex": lambda _: rows})
        self.task, = library.snapshot()["tasks"]

    def meta(self, **fields):
        data = dict(id=SID, session_id=SID, source="exec", cwd=self.cwd)
        return record("session_meta", {**data, **fields}, 0)

    def check(self, state, **changes):
        result = proof.inspect_turn(self.home, {**self.task, **changes})
        self.assertEqual(result.state, state)
        if state == "unknown":
            self.assertFalse(result.token)
        else:
            self.assertRegex(result.token, r"^[a-f0-9]{32}$")
        return result

    def append(self, data):
        with self.file.open("ab") as out:
            out.write(data)

    def test_running_and_matching_complete_share_token_without_trusting_dashboard_status(self):
        self.file.write_bytes(self.meta() + started(ordinal=1) +
                              record("turn_context", dict(turn_id="one", cwd=self.cwd), 2))
        first = self.check("running", status="done")
        self.assertEqual((first.turn_id, first.source), ("one", "exec"))
        with self.assertRaises(FrozenInstanceError):
            first.state = "done"
        self.append(event("error", ordinal=3) + event("agent_message", ordinal=4, phase="final_answer",
                                                      message="PRIVATE"))
        self.assertEqual(self.check("running"), first)
        self.append(done(ordinal=5) + record("token_usage_record", {}, 6))
        result = self.check("done", status="running")
        self.assertEqual(first.token, result.token)
        self.assertNotIn("PRIVATE", repr(result))

    def test_same_second_and_reused_id_start_a_distinct_turn_without_ordinals(self):
        self.file.write_bytes(self.meta(source="vscode") + started() + done())
        old = self.check("done")
        self.append(started("two"))
        newer = self.check("running", status="done")
        self.assertNotEqual(old.token, newer.token)
        self.assertEqual(newer.source, "vscode")
        self.append(done("two") + started("two"))
        reused = self.check("running")
        self.assertNotEqual(reused.token, newer.token)
        self.append(done("two"))
        self.assertEqual(self.check("done").token, reused.token)

    def test_interrupt_failure_and_explicit_stop_never_mean_success(self):
        for stop in (event("turn_aborted"), event("turn_failed"), done(error={"message": "PRIVATE"})):
            with self.subTest(stop=stop):
                self.file.write_bytes(self.meta() + started())
                marker = self.check("running")
                self.append(stop)
                self.assertEqual(self.check("paused").token, marker.token)

    def test_incomplete_or_contradictory_records_fail_closed(self):
        for suffix in (done("older"), done(None), done(started_at=NOW - 5), done(completed_at=NOW - 2),
                       done(last_agent_message=" "), done(hidden=True), done(thread_id=OTHER),
                       done() + event("user_message"), done() + event("turn_aborted"),
                       done() + b'{"type":"event_msg"', b"malformed\n" + done(),
                       record("turn_context", dict(turn_id="two", cwd=self.cwd)) + done(),
                       record("turn_context", dict(turn_id="one", cwd="/other")) + done(),
                       started("two") + done("one"), event("task_started", None) + done()):
            with self.subTest(suffix=suffix[:140]):
                self.file.write_bytes(self.meta() + started() + suffix)
                self.check("unknown")
        self.file.write_bytes(self.meta() + done())
        self.check("unknown")

    def test_an_append_cannot_rewind_an_already_verified_ordinal(self):
        self.file.write_bytes(self.meta() + started(ordinal=1) + event("agent_message", ordinal=8))
        self.check("running")
        self.append(done(ordinal=7))
        self.check("unknown")

    def test_partial_write_is_rechecked_after_flush(self):
        self.file.write_bytes(self.meta() + started())
        live = self.check("running")
        self.append(done()[:-1])
        self.check("unknown")
        self.append(b"\n")
        self.assertEqual(self.check("done").token, live.token)

    def test_question_requires_an_answer_and_approval_uses_a_separate_channel(self):
        self.file.write_bytes(self.meta() + started())
        prior = self.check("running")
        self.append(event("exec_approval_request") + event("user_input"))
        self.check("unknown")
        self.append(event("approval_response") + done())
        self.assertEqual(self.check("done").token, prior.token)
        self.append(started() + event("request_user_input") + done())
        self.check("unknown")

    def test_an_unrelated_approval_does_not_release_the_queue(self):
        self.file.write_bytes(self.meta() + started() + event("exec_approval_request", call_id="first") +
                              event("approval_response", call_id="unrelated") + done())
        self.check("unknown")

    def test_archives_branches_and_disagreeing_headers_are_not_candidates(self):
        self.file.write_bytes(self.meta() + started() + done())
        for change in (dict(provider="gemini"), dict(source="Antigravity"), dict(archived=True),
                       dict(branchKind="agent"), dict(parent="other"), dict(id="../x"),
                       dict(key=make_key("codex", OTHER)), dict(cwd="/different")):
            with self.subTest(change=change):
                self.check("unknown", **change)
        for change in (dict(id=OTHER), dict(session_id=OTHER), dict(cwd="/different"),
                       dict(parent_thread_id=OTHER), dict(source={"subagent": {}})):
            with self.subTest(change=change):
                self.file.write_bytes(self.meta(**change) + started() + done())
                self.check("unknown")
        self.file.write_bytes(self.meta() + started() + done())
        archived = self.home / ".codex/archived_sessions"
        archived.mkdir()
        self.file.rename(archived / self.file.name)
        self.check("unknown")

    def test_never_opens_unrelated_sessions_or_follow_links(self):
        (self.folder / (OTHER + ".jsonl")).write_bytes(b"PRIVATE\n")
        (self.folder / "unknown.jsonl").write_bytes(b"PRIVATE\n")
        self.file.write_bytes(self.meta() + started())
        with patch.object(proof, "_open_log", wraps=proof._open_log) as opened:
            self.check("running")
            opened.assert_called_once_with(self.file)
        self.file.chmod(0o666)
        self.check("unknown")
        self.file.chmod(0o600)
        with patch.object(os, "geteuid", return_value=os.geteuid() + 1):
            self.check("unknown")
        other = self.home / "outside"
        self.file.rename(other)
        self.file.symlink_to(other)
        self.check("unknown")
        self.file.unlink()
        os.mkfifo(self.file)
        self.check("unknown")

    def test_rollout_replaced_or_ambiguous_never_matches_old_binding(self):
        self.file.write_bytes(self.meta() + started())
        first = self.check("running")
        duplicate = self.folder / (SID + ".jsonl")
        duplicate.write_bytes(self.meta() + started() + done())
        self.check("unknown")
        duplicate.replace(self.file)
        self.assertNotEqual(first.token, self.check("done").token)

    def test_large_older_turn_is_skipped_and_open_turn_uses_incremental_reads(self):
        blob = record("response_item", dict(type="function_call_output", output="x" * (128 * 1024)))
        self.file.write_bytes(self.meta() + started("past") + blob * 32 + done("past") + started() + blob * 4)
        with patch.object(proof, "_BLOCK", 4096), patch.object(proof.codex, "_object",
                                                               wraps=proof.codex._object) as decoded:
            live = self.check("running")
            self.assertLess(decoded.call_count, 16)
            decoded.reset_mock()
            self.assertEqual(self.check("running"), live)
            self.assertFalse(decoded.called)
            self.append(done())
            self.assertEqual(self.check("done").token, live.token)
            self.assertLess(decoded.call_count, 8)
