"""Fixture-only checks. Never access a real user profile from this suite."""

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from server.gemini import collect


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    if not isinstance(value, str):
        value = json.dumps(value, ensure_ascii=False)
    path.write_text(value, encoding="utf-8")
    return path


def lines(*events):
    return "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in events)


def model(index, at, body="已整理并保存报告。", **kw):
    return dict(step_index=index, type="PLANNER_RESPONSE", source="MODEL", created_at=at,
                content=body, model="gemini-test", status="DONE", **kw)


class GeminiTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.root = self.home / ".gemini"
        self.ag = self.root / "antigravity"
        self.ag.mkdir(parents=True)
        self.index = self.ag / "conversation_summaries.db"
        self.db = sqlite3.connect(self.index)
        self.addCleanup(self.db.close)
        self.db.executescript("""
            CREATE TABLE conversation_summaries(
                conversation_id text, title text, workspace_uris text, status text,
                last_modified_time datetime, killed numeric, project_id text,
                agent_name text, parent_conversation_id text);
            CREATE TABLE conversation_parents(conversation_id text, parent_id text);
            CREATE TABLE conversations_fts(conversation_id text, chunk_index int, archived int);
        """)

    def add(self, sid, folder=None, state="IDLE", updated=100, parent="", killed=0, title="专题讨论"):
        uris = [folder.as_uri()] if folder else []
        self.db.execute("INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?,?,?,?)",
                        (sid, title, json.dumps(uris), "CASCADE_RUN_STATUS_" + state,
                         updated, killed, "", "worker" if parent else "", parent))
        self.db.commit()

    def log(self, sid, *events, truncated=False):
        name = "transcript.jsonl" if truncated else "transcript_full.jsonl"
        return write(self.ag / "brain" / sid / ".system_generated" / "logs" / name, lines(*events))

    def tasks(self):
        result = collect(self.home)
        self.assertEqual(len(result), len({t["id"] for t in result}))
        return {t["id"]: t for t in result}

    def test_antigravity_public_fields_usage_and_jsonl_precedence(self):
        project = self.home / "微型 项目"
        self.add("main", project, updated="2026-01-01 00:00:00.123456789+00:00")
        self.db.execute("INSERT INTO conversations_fts VALUES('main', -1, 1)")
        self.db.commit()
        self.log("main", model(1, 50, "缩略日志", input_tokens=333, output_tokens=50), truncated=True)
        self.log("main",
                 dict(type="USER_INPUT", created_at="2025-01-01T00:00:00.7Z",
                      content="<USER_REQUEST>检查脚本</USER_REQUEST><ADDITIONAL_METADATA>PRIVATE</ADDITIONAL_METADATA>"),
                 model(1, "2025-01-01T00:02:00.12Z", "正在执行", thinking="PRIVATE", input_tokens=9,
                       cache_read_tokens=25, output_tokens=6, tool_calls=[{"name": "read_file", "args": "PRIVATE"}]),
                 dict(type="GENERIC", content="PRIVATE", created_at="2025-01-01T00:03:00Z"),
                 model(3, "2025-01-01T00:04:00Z", "只测了两个样本，**没有**发现回归。\n\n```\ncode\n```",
                       input_tokens=10, cache_read_tokens=5, output_tokens=7))
        report = write(self.ag / "brain" / "main" / "walkthrough.md", "example")
        original = {p: p.stat().st_mtime_ns for p in self.root.rglob("*")}
        task = self.tasks()["main"]
        self.assertEqual(task["source"], "Antigravity")
        self.assertEqual(task["provider"], "gemini")
        self.assertEqual(task["project"], "微型 项目")
        self.assertEqual(task["cwd"], str(project))
        self.assertEqual(task["status"], "done")
        self.assertEqual(task["updatedAt"], 1767225600)
        self.assertEqual(task["createdAt"], 1735689600)
        self.assertEqual(task["turnStartedAt"], 1735689600)
        self.assertEqual(task["branchKind"], "main")
        self.assertIsNone(task["inCurrentTurn"])
        self.assertEqual(task["tokens"], 62)
        self.assertEqual(task["usage"], dict(input=49, cached=30, output=13))
        self.assertIn("没有", task["summary"])
        self.assertNotIn("*", task["summary"])
        self.assertIn("code", task["lastMessage"])
        self.assertEqual(task["artifact"], str(report))
        self.assertTrue(task["archived"])
        self.assertNotIn("PRIVATE", json.dumps(task))
        self.assertEqual(original, {p: p.stat().st_mtime_ns for p in self.root.rglob("*")})

    def test_rewind_and_late_tool_cancellation_do_not_overwrite_final(self):
        first = model(5, "2025-01-02T00:00:01Z", "先尝试", input_tokens=3, output_tokens=2)
        retry = model(5, "2025-01-02T00:00:02Z", "已完成。", input_tokens=4, output_tokens=3)
        self.log("a", first, retry, retry, dict(type="GENERIC", status="CANCELED", created_at="2025-01-02T00:00:01Z"))
        task = self.tasks()["a"]
        self.assertEqual((task["tokens"], task["summary"], task["status"]), (12, "已完成。", "done"))

    @patch("server.gemini.time.time", return_value=2000)
    def test_current_status_and_missing_usage(self, clock):
        self.add("live", state="RUNNING", updated=1999)
        self.add("stale", state="RUNNING", updated=100)
        self.add("empty")
        self.add("stopped", state="RUNNING", updated=1999, killed=1)
        self.log("wait", model(1, 1950, "", tool_calls=[{"name": "ask_question", "args": {
            "questions": [{"question": "要继续验证吗？", "options": ["PRIVATE"]}]}}]))
        self.log("error", dict(type="ERROR_MESSAGE", status="DONE", error="PRIVATE", created_at=1999))
        self.log("new", model(1, 200, "旧结果"), dict(type="USER_INPUT", created_at=201, content="新任务"))
        self.log("canceled", dict(type="GENERIC", status="CANCELED", created_at=1500))
        row = self.tasks()
        self.assertEqual({k: t["status"] for k, t in row.items()}, {
            "live": "running", "stale": "unknown", "empty": "paused", "stopped": "paused",
            "wait": "waiting", "error": "error", "new": "unknown", "canceled": "paused"})
        self.assertEqual(row["wait"]["summary"], "要继续验证吗？")
        self.assertNotIn("PRIVATE", json.dumps(row))
        self.assertNotIn("旧结果", row["new"]["summary"])
        self.assertEqual(row["new"]["lastMessage"], "")
        self.assertTrue(all(t["tokens"] is None for t in row.values()))

    def test_followup_never_exports_an_old_answer_but_retains_usage(self):
        self.log("failed", model(1, 100, "旧结论。", input_tokens=4, output_tokens=5),
                 dict(type="USER_INPUT", created_at=200, content="再跑一次"),
                 model(2, 150, "晚到的旧结论。", input_tokens=1, output_tokens=1),
                 dict(type="ERROR_MESSAGE", created_at=201, status="ERROR"))
        self.log("ready", model(1, 100, "旧结论。"),
                 dict(type="USER_INPUT", created_at=200, content="复验"),
                 model(3, 205, "复验中。", tool_calls=[{"name":"run"}]),
                 model(5, 210, "复验未通过。"),
                 dict(type="USER_INPUT", created_at=198, content="早先的复验"))
        write(self.root / "tmp/demo/chats/session-followup.json", dict(
            sessionId="followup", status="COMPLETED", messages=[
                dict(type="user", content="首次提问"),
                dict(type="gemini", content="旧结论。", tokens={"total": 17}),
                dict(type="user", content="现在重试")]))
        row = self.tasks()
        self.assertEqual(row["failed"]["status"], "error")
        self.assertEqual(row["failed"]["tokens"], 11)
        self.assertEqual(row["ready"]["lastMessage"], "复验未通过。")
        self.assertEqual(row["ready"]["turnStartedAt"], 200)
        self.assertEqual(row["failed"]["turnStartedAt"], 200)
        self.assertEqual(row["followup"]["status"], "unknown")
        self.assertIsNone(row["followup"]["turnStartedAt"])
        self.assertEqual(row["followup"]["title"], "首次提问")
        self.assertEqual(row["followup"]["tokens"], 17)
        for sid in ("followup", "failed"):
            self.assertEqual(row[sid]["lastMessage"], "")
            self.assertNotIn("旧结论", row[sid]["summary"])

    def test_subagents_can_inherit_project_even_when_index_is_incomplete(self):
        self.add("root", self.home)
        project = self.home / "Work"
        write(self.root / "config/projects/id.json", {
            "name": "机器人", "id": "id", "projectResources": {"resources": [{"folderUri": project.as_uri()}]}})
        self.log("root", model(1, 200, "已保存至 " + (project / "report.md").as_uri()))
        self.db.execute("INSERT INTO conversation_parents VALUES('child', 'root')")
        self.db.commit()
        self.log("child", model(1, 190))
        write(self.ag / "brain/child/.system_generated/subagents/sub.json",
              dict(conversationId="sub", subagentDescriptor={"typeName": "reviewer"}, state="SUBAGENT_STATE_KILLED"))
        tasks = self.tasks()
        self.assertEqual(tasks["root"]["cwd"], str(self.home))
        self.assertIn("推断", tasks["root"]["projectReason"])
        self.assertEqual(tasks["child"]["parentId"], "root")
        self.assertEqual(tasks["sub"]["parentId"], "child")
        self.assertEqual(tasks["sub"]["agentName"], "reviewer")
        self.assertEqual(tasks["sub"]["status"], "paused")
        self.assertEqual(tasks["sub"]["branchKind"], "agent")
        self.assertEqual(tasks["child"]["branchKind"], "agent")
        self.assertIsNone(tasks["sub"]["turnStartedAt"])
        self.assertTrue(all(t["inCurrentTurn"] is None for t in tasks.values()))
        self.assertTrue(all(t["project"] == "机器人" for t in tasks.values()))

    def test_unavailable_index_and_partial_write(self):
        self.db.close()
        self.index.write_bytes(b"not a sqlite database")
        write(self.ag / "conversations/legacy.pb", "PRIVATE")
        f = self.log("a", dict(type="USER_INPUT", content="<USER_REQUEST>检查</USER_REQUEST>PRIVATE"), truncated=True)
        with f.open("a") as out:
            out.write('{"type":"PLANNER')
        tasks = self.tasks()
        self.assertEqual(tasks["a"]["title"], "检查")
        self.assertEqual(tasks["legacy"]["status"], "unknown")
        self.assertNotIn("PRIVATE", json.dumps(tasks))
        with f.open("a") as out:
            out.write('\n' + lines(model(1, 500, "已处理", input_tokens=0, output_tokens=0)))
        self.assertEqual(self.tasks()["a"]["tokens"], 0)
        self.assertEqual(self.tasks()["a"]["status"], "done")

    def test_uncheckpointed_wal_is_visible_without_changing_source(self):
        self.assertEqual(self.db.execute("PRAGMA journal_mode=WAL").fetchone()[0].lower(), "wal")
        self.add("new", folder=self.home / "实时项目")
        paths = (self.index, Path(str(self.index) + "-wal"))
        before = [p.read_bytes() for p in paths]
        self.assertEqual(self.tasks()["new"]["project"], "实时项目")
        self.assertEqual(before, [p.read_bytes() for p in paths])

    def test_side_question_titles_and_parent_from_annotations(self):
        write(self.ag / "annotations/root.pbtxt",
              'title:"主标题"  last_user_view_time:{seconds:123}  '
              'side_question_titles:{key:"child"  value:"追问的标题"}  '
              'side_question_titles:{key:"removed"  value:"旧会话"}')
        self.log("root", model(1, 100))
        self.log("child", model(1, 200))
        records = self.tasks()
        self.assertEqual(records["root"]["title"], "主标题")
        self.assertEqual(records["child"]["title"], "追问的标题")
        self.assertEqual(records["child"]["parentId"], "root")
        self.assertEqual(records["child"]["branchKind"], "question")
        self.assertIsNone(records["child"]["inCurrentTurn"])
        self.assertNotIn("removed", records)

    def test_require_explicit_side_question_and_respect_agent_descriptors(self):
        self.add("root")
        self.add("other")
        self.add("agent", parent="root")
        self.add("different", parent="other")
        self.add("question", parent="root")
        self.add("orphan", parent="removed")
        self.add("ambiguous", parent="root", title="这是个问题？")
        write(self.ag / "annotations/root.pbtxt",
              'side_question_titles:{key:"question" value:"追问"} '
              'side_question_titles:{key:"different" value:"错误关联"} '
              'side_question_titles:{key:"agent" value:"冲突关联"}')
        write(self.ag / "annotations/removed.pbtxt", 'side_question_titles:{key:"orphan" value:"已知的追问"}')
        write(self.ag / "brain/root/.system_generated/subagents/agent.json",
              dict(conversationId="agent", subagentDescriptor={"typeName":"coder"}, state="SUBAGENT_STATE_ALIVE"))
        write(self.ag / "brain/root/.system_generated/subagents/new.json",
              dict(conversationId="new", spawnStepIndex=30, subagentDescriptor={"typeName":"writer"},
                   state="SUBAGENT_STATE_ALIVE"))
        rows = self.tasks()
        self.assertNotIn("removed", rows)
        self.assertEqual({key for key,t in rows.items() if t["branchKind"] == "question"}, {"question", "orphan"})
        self.assertEqual(rows["different"]["parentId"], "other")
        self.assertEqual(rows["new"]["parentId"], "root")
        self.assertEqual(rows["new"]["branchKind"], "agent")
        self.assertEqual(rows["new"]["status"], "unknown")
        self.assertIsNone(rows["new"]["turnStartedAt"])
        self.assertTrue(all(t["inCurrentTurn"] is None for t in rows.values()))

    def test_only_visible_user_input_establishes_latest_antigravity_turn_start(self):
        self.log("main", dict(type="USER_INPUT", created_at=100, content="首次"),
                 dict(type="USER_INPUT", created_at=200, content="追问"),
                 model(7, 240, "公开结果"), dict(type="USER_INPUT", created_at=250, content="PRIVATE", hidden=True))
        self.log("unknown", dict(type="USER_INPUT", created_at=100, content="首次"),
                 dict(type="USER_INPUT", content="新问题"))
        self.log("only-model", model(2, 300))
        rows = self.tasks()
        self.assertEqual(rows["main"]["createdAt"], 100)
        self.assertEqual(rows["main"]["turnStartedAt"], 200)
        self.assertEqual(rows["main"]["summary"], "公开结果")
        self.assertIsNone(rows["unknown"]["turnStartedAt"])
        self.assertIsNone(rows["only-model"]["turnStartedAt"])
        self.assertNotIn("PRIVATE", json.dumps(rows))

    @patch("server.gemini.time.time", return_value=2000)
    def test_transcript_can_be_more_recent_than_a_stale_index(self, clock):
        self.add("a", state="IDLE", updated=500)
        self.log("a", dict(type="GENERIC", status="RUNNING", created_at=1900))
        self.add("b", state="RUNNING", updated=500)
        self.log("b", model(1, 1900, "3.5% 的变化，计算量为 4*8*16。"))
        self.add("c", state="RUNNING", updated=500)
        self.log("c", dict(type="GENERIC", status="RUNNING", created_at=1000))
        tasks = self.tasks()
        self.assertEqual(tasks["a"]["status"], "running")
        self.assertEqual(tasks["b"]["status"], "done")
        self.assertIn("4*8*16", tasks["b"]["summary"])
        self.assertEqual(tasks["c"]["status"], "unknown")

    def test_symbolic_links_are_not_followed(self):
        f = write(self.home / "elsewhere", lines(model(1, 10, "PRIVATE")))
        log = self.log("a")
        log.unlink()
        log.symlink_to(f)
        directory = self.ag / "brain/a"
        (directory / "report.md").symlink_to(f)
        self.add("a")
        (self.root / "tmp").symlink_to(self.home)
        task = self.tasks()["a"]
        self.assertFalse(task["artifact"])
        self.assertNotIn("PRIVATE", json.dumps(task))

    def test_cli_json_and_jsonl_updates_do_not_double_count(self):
        project = self.root / "tmp/demo"
        write(project / ".project_root", str(self.home / "Gemini CLI 示例") + "\n")
        write(project / "chats/session-a.json", dict(
            sessionId="cli-a", startTime="2026-01-01T00:00:00.000Z", messages=[
                dict(type="user", content=[dict(text="查看结果")]),
                dict(type="gemini", model="test-version", timestamp="2026-01-01T00:03:20Z",
                     thoughts=["PRIVATE"], content=[dict(thought=True, text="PRIVATE"), dict(text="结果已写入。")],
                     tokens=dict(input=90, output=6, cached=60, thoughts=4, total=100))]))
        write(project / "chats/session-b.jsonl", lines(
            dict(sessionId="cli-b", parentSessionId="cli-a"),
            dict(type="user", content="提问"),
            dict(type="message", message=dict(id="m", type="gemini", model="test", content="片段", tokens=dict(total=5))),
            dict(id="m", type="gemini", content="最后回复", tokens=dict(total=11))))
        write(project / "chats/session-copy.json", dict(sessionId="cli-a", lastUpdated=200, title="旧备份"))
        tasks = self.tasks()
        self.assertEqual(len(tasks), 2)
        a, b = tasks["cli-a"], tasks["cli-b"]
        self.assertEqual(a["title"], "查看结果")
        self.assertEqual(a["source"], "Gemini CLI")
        self.assertEqual(a["project"], "Gemini CLI 示例")
        self.assertEqual(a["summary"], "结果已写入。")
        self.assertEqual(a["usage"], dict(input=90, output=6, reasoning=4, cached=60))
        self.assertEqual(a["tokens"], 100)
        self.assertEqual(a["updatedAt"] - a["createdAt"], 200)
        self.assertEqual(b["summary"], "最后回复")
        self.assertEqual(b["tokens"], 11)
        self.assertEqual(b["parentId"], "cli-a")
        self.assertEqual(b["branchKind"], "agent")
        self.assertIsNone(a["turnStartedAt"])
        self.assertIsNone(b["inCurrentTurn"])
        self.assertNotIn("PRIVATE", json.dumps(tasks))

    def test_cli_turn_start_uses_latest_user_timestamp_not_session_start(self):
        write(self.root / "tmp/demo/chats/session-a.json", dict(
            sessionId="cli", startTime=60, lastUpdated=260, messages=[
                dict(type="user", timestamp=80, content="第一次"),
                dict(type="user", timestamp=2400000000000, content="第二次"),
                dict(type="gemini", timestamp=2400000001, content="进展")]))
        task = self.tasks()["cli"]
        self.assertEqual(task["createdAt"], 60)
        self.assertEqual(task["turnStartedAt"], 2400000000)
        self.assertEqual(task["updatedAt"], 2400000001)
        self.assertIsNone(task["inCurrentTurn"])

    def test_cli_project_registry_and_missing_totals(self):
        write(self.root / "projects.json", {"projects": {str(self.home / "文档"): "slug"}})
        write(self.root / "tmp/slug/chats/session-a.json",
              dict(sessionId="a", messages=[dict(type="gemini", content="等待",
                   tokens={"output": 3}, toolCalls=[{"status": "awaiting_approval"}])]))
        t = self.tasks()["a"]
        self.assertEqual(t["project"], "文档")
        self.assertEqual(t["status"], "waiting")
        self.assertIsNone(t["tokens"])
        self.assertEqual(t["usage"], {"output": 3})

    def test_brief_preserves_numbers_and_omits_private_text(self):
        self.log("a", model(1, 200, "-3.5% 的变化未达目标，后续还需复测。\n<think>PRIVATE</think>\npassword=PRIVATE"))
        self.log("b", model(1, 200, "对比图已更新：\n\n---\n### 1. 高秩 vs. 低秩实验\n\n内容"))
        tasks = self.tasks()
        self.assertEqual(tasks["a"]["summary"], "-3.5% 的变化未达目标，后续还需复测。")
        self.assertIn("低秩", tasks["b"]["summary"])
        self.assertNotIn("PRIVATE", json.dumps(tasks))

    def test_hidden_content_cannot_replace_public_reply(self):
        self.log("a", model(1, 200, "可读答案", input_tokens=4, output_tokens=1),
                 model(2, 201, "PRIVATE", channel="analysis", input_tokens=3, output_tokens=1))
        write(self.root / "tmp/demo/chats/session-cli.json",
              dict(sessionId="cli", messages=[dict(type="gemini", content="公开答案"),
                                               dict(type="gemini", content="PRIVATE", hidden=True, tokens={"total": 13})]))
        tasks = self.tasks()
        self.assertEqual(tasks["a"]["tokens"], 9)
        self.assertEqual(tasks["a"]["lastMessage"], "可读答案")
        self.assertEqual(tasks["cli"]["tokens"], 13)
        self.assertEqual(tasks["cli"]["lastMessage"], "公开答案")
        self.assertNotIn("PRIVATE", json.dumps(tasks))


if __name__ == "__main__":
    unittest.main()
