"""Exercise Codex adapters against isolated, generated fixtures only."""

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from server import codex


NOW = 1_780_000_000
ID = "12345678-1234-4321-8765-123456789012"
CHILD = "12345678-1234-4321-8765-123456789013"


def line(kind, payload, seconds=0, **fields):
    return (json.dumps({"type": kind, "payload": payload, "timestamp": NOW + seconds, **fields},
                       ensure_ascii=False) + "\n").encode()


def event(kind, seconds=0, **fields):
    return line("event_msg", {"type": kind, **fields}, seconds)


def token(total, incoming, cached, reasoning):
    return event("token_count", info={"total_token_usage": {
        "total_tokens": total, "input_tokens": incoming, "output_tokens": total - incoming,
        "cached_input_tokens": cached, "reasoning_output_tokens": reasoning,
    }})


class CodexTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.root = self.home / ".codex"
        self.sessions = self.root / "sessions" / "2026" / "01" / "01"
        self.sessions.mkdir(parents=True)
        self.path = self.sessions / f"rollout-2026-01-01T00-00-00-{ID}.jsonl"

    def collect(self, offset=1):
        with patch.object(codex.time, "time", return_value=NOW + offset):
            return codex.collect(self.home)

    def meta(self, **options):
        return line("session_meta", {"id": ID, "timestamp": NOW - 123, "cwd": str(self.home / "Example"), **options})

    def state(self, *, cwd=None, title="任务", parent=None, tokens=123, archived=0):
        db = sqlite3.connect(self.root / "state_37.sqlite")
        with db:
            db.execute("CREATE TABLE threads(id PRIMARY KEY, title, cwd, tokens_used, archived, created_at_ms, updated_at_ms)")
            db.execute("INSERT INTO threads VALUES (?,?,?,?,?,?,?)",
                       (ID, title, str(cwd or self.home), tokens, archived, (NOW - 600) * 1000, NOW * 1000))
            db.execute("CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id)")
            if parent:
                db.execute("INSERT INTO thread_spawn_edges VALUES (?,?)", (parent, ID))
        db.close()

    def history(self, status="completed"):
        db = sqlite3.connect(self.root / "thread_history_3.sqlite")
        self.addCleanup(db.close)
        with db:
            db.execute("CREATE TABLE thread_turns(thread_id, turn_id, status, started_at, completed_at, rollout_ordinal)")
            db.execute("CREATE TABLE thread_items(thread_id,turn_id,item_json,item_type,rollout_ordinal)")
            db.execute("CREATE TABLE thread_history_projection_state(thread_id,items_revision,next_rollout_ordinal)")
            db.execute("INSERT INTO thread_history_projection_state VALUES (?,1,2)", (ID,))
            db.execute("INSERT INTO thread_turns VALUES (?, 'old', 'completed', ?,?,1)", (ID, NOW - 300, NOW - 290))
            db.execute("INSERT INTO thread_turns VALUES (?, 'latest', ?,?,?,2)",
                       (ID, status, NOW - 20, None if status == "inProgress" else NOW - 10))
            self.insert(db, "agentMessage", {"text": "旧结论，不应显示。"}, turn="old", ordinal=1)
        return db

    def insert(self, db, kind, data, *, turn="latest", ordinal=2):
        db.execute("INSERT INTO thread_items VALUES (?,?,?,?,?)",
                   (ID, turn, json.dumps(data, ensure_ascii=False), kind, ordinal))

    def test_missing_and_empty_tabs(self):
        self.assertEqual(codex.collect(self.home / "missing"), [])
        self.path.write_bytes(self.meta() + event("thread_settings_applied"))
        self.state(title="", tokens=0)
        self.assertEqual(self.collect(), [])

    def test_archived_rollout_recovers_without_database(self):
        path = self.root / "archived_sessions" / self.path.name
        path.parent.mkdir()
        path.write_bytes(
            self.meta() + event("task_started", turn_id="abc") +
            line("response_item", {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "<external_codex_apps_open>"}]}) +
            event("user_message", message="# AGENTS.md instructions\n不要当成任务") +
            event("user_message", message="### 实验目标\n\n评估模型在新环境的效果") +
            line("turn_context", {"model": "example-model"}) +
            token(20, 12, 2, 1) + token(125, 100, 80, 5) +
            line("token_usage_record", {"thread_token_usage": {"total_tokens": 999}}) +
            event("task_complete", 15, turn_id="abc", last_agent_message="**大任务** 复现。\n**实验结果** 新环境准确率 71%。\n**证据** 报告。") +
            event("thread_settings_applied", 100))
        task, = self.collect()
        self.assertEqual(task["title"], "评估模型在新环境的效果")
        self.assertEqual(task["project"], "Example")
        self.assertEqual(task["model"], "example-model")
        self.assertTrue(task["archived"])
        self.assertEqual(task["status"], "done")
        self.assertEqual(task["createdAt"], NOW - 123)
        self.assertEqual(task["updatedAt"], NOW + 15)
        self.assertEqual(task["tokens"], 125)
        self.assertEqual(task["usage"], {"input": 100, "output": 25, "cached": 80, "reasoning": 5})
        self.assertEqual(task["summary"], "新环境准确率 71%。")
        self.assertIn("**大任务**", task["lastMessage"])
        self.assertEqual(task["artifact"], "")

    def test_index_rename_and_partial_writes_invalidate_cache(self):
        self.path.write_bytes(self.meta() + event("user_message", message="原始提问") + event("task_started") + b"{")
        index = self.root / "session_index.jsonl"
        index.write_bytes(b"bad\n" + json.dumps({"id": ID, "thread_name": "短标题"}).encode() + b"\n")
        first, = self.collect()
        self.assertEqual(first["title"], "短标题")
        self.assertEqual(first["status"], "running")
        self.assertIsNone(first["tokens"])
        with patch.object(Path, "open", side_effect=AssertionError("unchanged logs should be cached")):
            self.assertEqual(self.collect(), [first])
        with self.path.open("ab") as f:
            f.write(event("task_complete", 9, last_agent_message="确认结果。")[1:])
        with index.open("ab") as f:
            f.write(json.dumps({"id": ID, "thread_name": "最终短标题"}).encode() + b"\n")
        task, = self.collect(10)
        self.assertEqual((task["title"], task["status"], task["summary"]), ("最终短标题", "done", "确认结果。"))

    def test_public_messages_only_and_redaction(self):
        self.path.write_bytes(
            self.meta() + event("task_started") +
            event("item_completed", item={"type":"AgentMessage", "phase":"commentary",
                                          "content":[{"type":"Text", "text":"进度 80%，password=fixture-secret"}]}) +
            line("response_item", {"type":"message", "role":"assistant", "channel":"analysis",
                                    "content":[{"type":"output_text","text":"DO_NOT_DISPLAY"}]}) +
            line("response_item", {"type":"agent_message", "content":"DO_NOT_DISPLAY"}) +
            line("response_item", {"type":"custom_tool_call_output", "output":"DO_NOT_DISPLAY"}) +
            event("item_completed", item={"type":"Reasoning", "raw_content":"DO_NOT_DISPLAY"}))
        task, = self.collect()
        self.assertIn("进度 80%", task["summary"])
        self.assertNotIn("fixture-secret", str(task))
        self.assertNotIn("DO_NOT_DISPLAY", str(task))

    def test_new_turn_resets_old_answer_and_goes_stale(self):
        self.state()
        self.history()
        self.path.write_bytes(self.meta() + event("task_complete", -10, turn_id="latest", last_agent_message="过时") +
                              event("task_started", 0, turn_id="new"))
        task, = self.collect()
        self.assertEqual(task["status"], "running")
        self.assertEqual(task["lastMessage"], "")
        self.assertNotIn("过时", task["summary"])
        stale, = self.collect(2000)
        self.assertEqual(stale["status"], "unknown")
        self.assertIn("30 分钟", stale["statusReason"])

    def test_stopped_and_failed_turns_do_not_reuse_earlier_answer(self):
        self.state(tokens=0)
        db = self.history("interrupted")
        task, = self.collect()
        self.assertEqual(task["status"], "paused")
        self.assertEqual(task["tokens"], 0)
        self.assertEqual(task["lastMessage"], "")
        with db:
            db.execute("UPDATE thread_turns SET status='failed' WHERE turn_id='latest'")
        task, = self.collect()
        self.assertEqual(task["status"], "error")
        self.assertEqual(task["updatedAt"], NOW - 10)
        self.assertEqual(task["createdAt"], NOW - 600)

    def test_sqlite_can_be_newer_than_the_log(self):
        self.state()
        self.history("failed")
        self.path.write_bytes(self.meta() + event("task_complete", -290, turn_id="old",
                                                 last_agent_message="旧轮次的成功答复"))
        task, = self.collect()
        self.assertEqual(task["status"], "error")
        self.assertFalse(task["lastMessage"])
        self.assertEqual(task["updatedAt"], NOW - 10)

    def test_structured_question_survives_the_duplicate_response_item(self):
        self.path.write_bytes(
            self.meta() + event("task_started") +
            event("item_completed", item={"type":"AgentMessage", "phase":"final_answer",
                                          "content":[{"type":"Text","text":"请选择。"}], "questions":[{"id":1}]}) +
            line("response_item", {"type":"message", "role":"assistant", "phase":"final_answer",
                                   "content":[{"type":"output_text","text":"请选择。"}]}) +
            event("task_complete", 3, last_agent_message="请选择。"))
        self.assertEqual(self.collect()[0]["status"], "waiting")

    def test_error_in_task_complete_and_approval(self):
        self.path.write_bytes(self.meta() + event("task_started") + event("exec_approval_request", 3))
        self.assertEqual(self.collect()[0]["status"], "waiting")
        with self.path.open("ab") as f:
            f.write(event("approval_response", 4))
        self.assertEqual(self.collect()[0]["status"], "running")
        with self.path.open("ab") as f:
            f.write(event("task_complete", 9, error={"message":"DO_NOT_DISPLAY"}))
        task, = self.collect()
        self.assertEqual(task["status"], "error")
        self.assertNotIn("DO_NOT_DISPLAY", str(task))

    def test_structured_question_without_inferring_from_punctuation(self):
        self.state()
        db = self.history()
        with db:
            self.insert(db, "agentMessage", {"text":"请选择输出目录。", "phase": "final_answer", "questions":[{"field":"folder"}]})
        task, = self.collect()
        self.assertEqual(task["status"], "waiting")
        with db:
            self.insert(db, "agentMessage", {"text":"还需要查看详情吗？", "phase":"final_answer"}, ordinal=5)
        task, = self.collect()
        self.assertEqual(task["status"], "done")

    def test_only_workspace_paths_influence_project_and_cache_refreshes(self):
        self.state(parent="root", archived=1)
        db = self.history()
        with db:
            self.insert(db, "fileChange", {"changes":[{"path":str(self.home / 'Research A' / 'report.md')}]})
            for i in range(40):
                self.insert(db, "commandExecution", {"cwd":str(self.home), "command":"DO_NOT_DISPLAY"}, ordinal=i + 10)
        task, = self.collect()
        self.assertEqual(task["parentId"], "root")
        self.assertEqual(task["cwd"], str(self.home))
        self.assertEqual(task["project"], "Research A")
        self.assertTrue(task["archived"])
        self.assertNotIn("DO_NOT_DISPLAY", str(task))
        with db:
            db.execute("UPDATE thread_history_projection_state SET items_revision=2")
            db.execute("DELETE FROM thread_items WHERE item_type='fileChange'")
            for i in range(6):
                self.insert(db, "commandExecution", {"cwd":str(self.home / "Project B" / "src")}, ordinal=i+100)
        self.assertEqual(self.collect()[0]["project"], "Project B")

    def test_ambiguous_home_paths_stay_unclassified(self):
        self.state()
        db = self.history()
        with db:
            for name in ("A", "B", ".private"):
                self.insert(db, "fileChange", {"changes":[{"path":str(self.home / name / "plan.md")}]})
        task, = self.collect()
        self.assertEqual(task["project"], "")

    def test_fork_does_not_inherit_parent_reply_or_token_total(self):
        self.path.write_bytes(
            self.meta(parent_thread_id=CHILD, agent_path="/root/reviewer", agent_nickname="River",
                      subagent_history_start_ordinal=4) +
            event("user_message", message="原始主任务") + token(200, 180, 50, 10) +
            event("task_complete", last_agent_message="来自父任务的结论") + event("task_started", turn_id="new"))
        task, = self.collect()
        self.assertEqual(task["parentId"], CHILD)
        self.assertEqual(task["title"], "reviewer")
        self.assertEqual(task["agentName"], "River")
        self.assertEqual(task["status"], "running")
        self.assertEqual(task["lastMessage"], "")
        self.assertIsNone(task["tokens"])

    def test_reused_agent_is_compared_by_root_turn_and_keeps_its_status(self):
        self.state()
        db = self.history("inProgress")
        with sqlite3.connect(self.root / "state_37.sqlite") as state:
            state.execute("INSERT INTO threads VALUES (?,?,?,?,?,?,?)",
                          (CHILD, "复用成员", str(self.home), 234, 0, (NOW - 900) * 1000, NOW * 1000))
            state.execute("INSERT INTO thread_spawn_edges VALUES (?,?)", (ID, CHILD))
        state.close()
        with db:
            db.execute("ALTER TABLE thread_turns ADD COLUMN root_turn_id")
            db.execute("UPDATE thread_turns SET root_turn_id='private-A' WHERE turn_id='latest'")
            db.execute("INSERT INTO thread_turns VALUES (?,?,?,?,?,?,?)",
                       (CHILD, "own-1", "waiting", NOW - 850, None, 10, "private-B"))
        first = {t["id"]: t for t in self.collect()}
        self.assertIsNone(first[ID]["inCurrentTurn"])
        self.assertEqual(first[ID]["branchKind"], "main")
        self.assertIs(first[CHILD]["inCurrentTurn"], False)
        self.assertEqual(first[CHILD]["status"], "waiting")
        self.assertEqual(first[CHILD]["branchKind"], "agent")
        self.assertEqual(first[CHILD]["turnStartedAt"], NOW - 850)
        with db:
            db.execute("INSERT INTO thread_turns VALUES (?,?,?,?,?,?,?)",
                       (CHILD, "own-2", "inProgress", NOW - 2, None, 18, "private-A"))
        current = {t["id"]: t for t in self.collect()}
        self.assertIs(current[CHILD]["inCurrentTurn"], True)
        self.assertEqual(current[CHILD]["turnStartedAt"], NOW - 2)
        self.assertEqual(current[CHILD]["createdAt"], NOW - 900)
        self.assertEqual(current[CHILD]["tokens"], 234)
        self.assertNotIn("private-A", json.dumps(current))
        self.assertNotIn("own-2", json.dumps(current))
        with db:
            db.execute("INSERT INTO thread_turns VALUES (?,?,?,?,?,?,?)",
                       (ID, "next", "inProgress", NOW, None, 30, "private-C"))
        previous = {t["id"]: t for t in self.collect()}[CHILD]
        self.assertIs(previous["inCurrentTurn"], False)
        self.assertEqual(previous["status"], "running")

    def test_latest_root_matters_even_for_nested_or_orphaned_branches(self):
        def session(sid, parent, root_turn, extra=b""):
            path = self.sessions / f"{sid}.jsonl"
            path.write_bytes(self.meta(id=sid, parent_thread_id=parent) +
                             event("task_started", -4, turn_id="local", root_turn_id=root_turn) + extra)

        session("root", "", "shared")
        session("parent", "root", "past", event("turn_aborted", -3, turn_id="local"))
        session("nested", "parent", "shared")
        session("orphan", "missing", "shared")
        session("below-orphan", "orphan", "shared")
        session("cycle-a", "cycle-b", "shared")
        session("cycle-b", "cycle-a", "shared")
        session("missing-evidence", "root", None)
        rows = {t["id"]: t for t in self.collect()}
        self.assertEqual(rows["parent"]["status"], "paused")
        self.assertIs(rows["parent"]["inCurrentTurn"], False)
        self.assertIs(rows["nested"]["inCurrentTurn"], True)
        self.assertEqual(rows["nested"]["parentId"], "parent")
        self.assertEqual(rows["nested"]["turnStartedAt"], NOW - 4)
        for name in ("orphan", "below-orphan", "cycle-a", "cycle-b", "missing-evidence"):
            with self.subTest(name):
                self.assertIsNone(rows[name]["inCurrentTurn"])
                self.assertEqual(rows[name]["branchKind"], "agent")

    def test_projection_without_root_id_and_new_spawn_stay_unknown(self):
        self.state()
        self.history()
        path = self.sessions / "member.jsonl"
        path.write_bytes(self.meta(id="member", parent_thread_id=ID, agent_path="/root/reviewer"))
        rows = {t["id"]: t for t in self.collect()}
        self.assertEqual(rows[ID]["turnStartedAt"], NOW - 20)
        self.assertEqual(rows["member"]["branchKind"], "agent")
        self.assertEqual(rows["member"]["status"], "unknown")
        self.assertIsNone(rows["member"]["turnStartedAt"])
        self.assertIsNone(rows["member"]["inCurrentTurn"])
        with path.open("ab") as f:
            f.write(event("task_complete", -3, turn_id="child", root_turn_id="latest", started_at=NOW - 5))
        rows = {t["id"]: t for t in self.collect()}
        self.assertEqual(rows["member"]["turnStartedAt"], NOW - 5)
        self.assertIsNone(rows["member"]["inCurrentTurn"])

    def test_incomplete_spawn_index_can_use_explicit_log_parent(self):
        self.state(title="", tokens=0)
        with sqlite3.connect(self.root / "state_37.sqlite") as state:
            state.execute("ALTER TABLE threads ADD COLUMN source")
            state.execute("UPDATE threads SET source='vscode'")
        state.close()
        self.path.write_bytes(self.meta(source={"subagent": {"thread_spawn": {
            "parent_thread_id": CHILD, "agent_path": "/root/checker"}}}))
        row, = self.collect()
        self.assertEqual(row["parentId"], CHILD)
        self.assertEqual(row["branchKind"], "agent")
        self.assertIsNone(row["turnStartedAt"])
        self.assertIsNone(row["inCurrentTurn"])

    def test_same_second_rollout_wins_without_reusing_a_stale_root(self):
        self.state()
        db = self.history()
        with db:
            db.execute("ALTER TABLE thread_turns ADD COLUMN root_turn_id")
            db.execute("UPDATE thread_turns SET root_turn_id='past' WHERE turn_id='latest'")
        self.path.write_bytes(self.meta() + line("event_msg", {
            "type": "task_started", "turn_id": "new", "root_turn_id": "shared"}, -10, ordinal=3))
        member = self.sessions / "new-member.jsonl"
        member.write_bytes(self.meta(id="member", parent_thread_id=ID) +
                           event("task_started", -9, turn_id="own", root_turn_id="shared"))
        rows = {t["id"]: t for t in self.collect()}
        self.assertEqual(rows[ID]["status"], "running")
        self.assertEqual(rows[ID]["turnStartedAt"], NOW - 10)
        self.assertIs(rows["member"]["inCurrentTurn"], True)
        with member.open("ab") as f:
            f.write(event("task_complete", -1, turn_id="other"))
        row = {t["id"]: t for t in self.collect()}["member"]
        self.assertIsNone(row["inCurrentTurn"])
        self.assertIsNone(row["turnStartedAt"])

    def test_large_rollout_uses_bounded_windows_and_malformed_rows_are_isolated(self):
        self.path.write_bytes(self.meta() + event("user_message", message="分析长日志") +
                              line("response_item", {"type":"custom_tool_call_output", "output":"X" * (2**22)}) +
                              b"malformed\n" + token(230, 200, 120, 10) + event("task_complete", 12, last_agent_message="已核对。"))
        (self.sessions / "other.jsonl").write_bytes(b'\\x00\\x00\\x01')
        original = Path.open
        reads = []

        class Tracked:
            def __init__(self, file):
                self.file = file

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                self.file.close()

            def read(self, size=-1):
                data = self.file.read(size)
                reads.append(len(data))
                return data

            def seek(self, n):
                self.file.seek(n)

        with patch.object(Path, "open", lambda p, *args: Tracked(original(p, *args))):
            task, = self.collect()
        self.assertEqual((task["title"], task["status"], task["tokens"]), ("分析长日志", "done", 230))
        self.assertLess(sum(reads), 512 * 1024)

    def test_does_not_follow_symlinks_or_database_rollout_redirects(self):
        outside = self.home / "not-a-log"
        outside.write_bytes(self.meta() + event("task_complete", last_agent_message="DO_NOT_DISPLAY"))
        self.path.symlink_to(outside)
        self.assertEqual(self.collect(), [])
        self.state()
        db = sqlite3.connect(self.root / "state_37.sqlite")
        with db:
            db.execute("ALTER TABLE threads ADD COLUMN rollout_path")
            db.execute("UPDATE threads SET rollout_path=?", (str(outside),))
        db.close()
        task, = self.collect()
        self.assertEqual(task["lastMessage"], "")
        self.assertEqual(task["tokens"], 123)

    def test_project_table_and_concurrent_wal_updates(self):
        self.state(title="初始")
        db = sqlite3.connect(self.root / "state_37.sqlite")
        self.addCleanup(db.close)
        db.execute("PRAGMA journal_mode=WAL")
        with db:
            db.execute("CREATE TABLE projects(id, name)")
            db.execute("INSERT INTO projects VALUES (7,'正式项目')")
            db.execute("ALTER TABLE threads ADD COLUMN project_id")
            db.execute("UPDATE threads SET project_id=7, title='更新标题'")
        task, = self.collect()
        self.assertEqual((task["title"], task["project"]), ("更新标题", "正式项目"))
        with db:
            db.execute("UPDATE threads SET tokens_used=890")
        self.assertEqual(self.collect()[0]["tokens"], 890)

    def test_no_files_created_or_modified(self):
        self.state()
        self.history()
        self.path.write_bytes(self.meta() + token(300, 220, 35, 15) + event("task_complete", 3))

        def snapshot():
            return {p: (p.stat().st_mtime_ns, p.read_bytes()) for p in self.root.rglob("*") if p.is_file()}

        before = snapshot()
        task, = self.collect()
        self.assertEqual(task["tokens"], 300)
        self.assertEqual(snapshot(), before)

    def test_table_and_code_only_answers_have_honest_summaries(self):
        table = "| 方法 | 成绩 |\n|---|---|\n| A | 1 |\n| B | 2 |"
        summary = codex._summary(table, "done")
        self.assertIn("2 行", summary)
        self.assertIn("方法、成绩", summary)
        self.assertIn("代码", codex._summary("\x60\x60\x60py\npass\n\x60\x60\x60", "done"))

    def test_urls_are_scrubbed_without_losing_token_metrics(self):
        public = codex._redact("Token: 12345，参考 https://user:fixture@example.test/report?token=fixture")
        self.assertIn("Token: 12345", public)
        self.assertNotIn("fixture", public)


if __name__ == "__main__":
    unittest.main()
