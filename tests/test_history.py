"""Offline history checks. All logs, databases, and messages are synthetic."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import threading
from unittest import TestCase
from unittest.mock import patch

from server import app
from server.history import briefing_history, clean_text, history
from server.library import Library


def jsonl(*records):
    return b"".join(json.dumps(r, ensure_ascii=False).encode() + b"\n" for r in records)


def log_event(kind, **data):
    return {"timestamp": 1_750_000_000, "type": "event_msg", "payload": dict(type=kind, **data)}


def snapshot(kind, text, **fields):
    return log_event("item_completed", item={
        "type": kind, "content": [{"type": "Text", "text": text}], **fields})


def response(role, content, **keys):
    return {"type": "response_item",
            "payload": {"type": "message", "role": role, "content": content, **keys}}


def user(text, **fields):
    return dict(type="USER_INPUT", source="USER_EXPLICIT", content=text, **fields)


def model(text, **fields):
    return dict(type="PLANNER_RESPONSE", source="MODEL", content=text, **fields)


class HistoryTests(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.sid = "12345678-1234-4321-8765-123456789012"
        self.root = self.home / ".codex"
        self.codex = dict(id=self.sid, provider="codex", source="Codex")
        self.agy = dict(id="workspace-test", provider="gemini", source="Antigravity")
        self.cli = dict(id="cli-example", provider="gemini", source="Gemini CLI")
        self.path = self.root / "sessions" / "2026" / "01" / ("rollout-" + self.sid + ".jsonl")
        self.log = (self.home / ".gemini/antigravity/brain" / self.agy["id"] /
                    ".system_generated/logs/transcript_full.jsonl")
        self.chats = self.home / ".gemini/tmp/demo/chats"
        self.meta = {"type": "session_meta", "payload": {"id": self.sid}}
        for path in (self.path.parent, self.log.parent, self.chats):
            path.mkdir(parents=True, exist_ok=True)

    def database(self, *rows, offset=None):
        path = self.root / "thread_history_7.sqlite"
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE thread_items(thread_id, rollout_ordinal, item_type, item_json, created_at_ms)")
            db.execute("CREATE TABLE thread_history_projection_state(thread_id, next_rollout_byte_offset)")
            db.execute("INSERT INTO thread_history_projection_state VALUES (?, ?)", (self.sid, offset))
            for n, (uid, kind, body) in enumerate(rows):
                db.execute("INSERT INTO thread_items VALUES (?,?,?,?,?)",
                           (uid, n, kind, json.dumps(body), 1_750_000_000_000 + n*1000))
        db.close()
        return path

    def texts(self, task=None, **options):
        result = history(self.home, task or self.codex, **options)
        self.assertNotIn("PRIVATE", json.dumps(result, ensure_ascii=False))
        self.assertTrue(all(set(r) == {"role", "kind", "text", "at"} for r in result["messages"]))
        return [r["text"] for r in result["messages"]]

    def test_missing_sources_and_invalid_page(self):
        for task in (self.codex, self.agy, self.cli, {}, {**self.agy, "id": "../workspace-test"}):
            self.assertEqual(history(self.home, task)["messages"], [])
        for cursor in ("0", "-1", "abc", "1 OR 1", "../1", "9"*15, "p"+"9"*19+".1", 2, True, {}):
            with self.assertRaises(ValueError):
                history(self.home, self.codex, cursor)
        for limit in (0, -2, True, 101, "4", None):
            with self.assertRaises(ValueError):
                history(self.home, self.codex, limit=limit)

    def test_brief_includes_first_and_latest_requests_before_long_progress(self):
        self.path.write_bytes(jsonl({"type": "session_meta", "payload": {
            "id": self.sid, "subagent_history_start_ordinal": 1}}))
        rows = [(self.sid, "userMessage", dict(text="PRIVATE-parent")),
                ("other", "userMessage", dict(text="PRIVATE-unrelated")),
                (self.sid, "userMessage", dict(text="PRIVATE-hidden", hidden=True)),
                (self.sid, "userMessage", dict(text="目标是保留细节")),
                (self.sid, "agentMessage", dict(text="PRIVATE-previous-turn"))]
        rows += [(self.sid, "userMessage", dict(text=f"要求{i}")) for i in range(10)]
        rows += [(self.sid, "userMessage", dict(text="PRIVATE-role", role="assistant")),
                 (self.sid, "userMessage", dict(text="<environment_context>PRIVATE</environment_context>"))]
        rows += [(self.sid, "agentMessage", dict(text=f"进展{i}", phase="commentary")) for i in range(170)]
        self.database(*rows)
        page = history(self.home, self.codex, limit=80)
        self.assertEqual(len(page["messages"]), 80)
        self.assertTrue(all(row["kind"] == "progress" for row in page["messages"]))
        brief = briefing_history(self.home, self.codex)
        self.assertTrue(brief["partial"])
        self.assertNotIn("PRIVATE", str(brief))
        self.assertEqual([r["text"] for r in brief["messages"][:-80]],
                         ["目标是保留细节", "要求5", "要求6", "要求7", "要求8", "要求9"])
        self.assertEqual(brief["messages"][-80:], page["messages"])
        self.assertEqual(page, history(self.home, self.codex, limit=80))

    def test_long_raw_histories_keep_goals_without_retaining_older_replies(self):
        self.log.write_bytes(jsonl(user("最初要求"), model("PRIVATE-earlier"),
                                   user("只读模式"), user("PRIVATE-draft", hidden=True),
                                   *(model(f"第{i}条", phase="commentary") for i in range(120))))
        rows = [self.meta, snapshot("UserMessage", "最初要求"), snapshot("AgentMessage", "PRIVATE-earlier"),
                snapshot("UserMessage", "只读模式"), snapshot("UserMessage", "PRIVATE-draft", hidden=True)]
        rows += [snapshot("AgentMessage", f"第{i}条", phase="commentary") for i in range(120)]
        self.path.write_bytes(jsonl(*rows))
        for task in (self.codex, self.agy):
            with self.subTest(source=task["source"]):
                result = briefing_history(self.home, task)
                self.assertNotIn("PRIVATE", str(result))
                self.assertEqual([r["text"] for r in result["messages"][:3]], ["最初要求", "只读模式", "第40条"])
                self.assertEqual(result["messages"][-1]["text"], "第119条")
                self.assertEqual(len(result["messages"]), 82)
                self.assertEqual(len(history(self.home, task, limit=80)["messages"]), 80)

    def test_projected_newest_prompt_at_page_boundary_is_included_once(self):
        rows = [(self.sid, "userMessage", dict(text="最初要求")),
                (self.sid, "userMessage", dict(text="password=PRIVATE-secret"))]
        rows += [(self.sid, "agentMessage", dict(text=str(i))) for i in range(80)]
        self.database(*rows)
        result = briefing_history(self.home, self.codex)
        self.assertNotIn("PRIVATE", str(result))
        self.assertEqual(len(result["messages"]), 82)
        self.assertEqual(result["messages"][0]["text"], "最初要求")
        self.assertEqual(result["messages"][1]["kind"], "prompt")

    def test_api_resolves_only_owned_registered_tasks(self):
        self.log.write_bytes(jsonl(user("输入"), model("公开结果", thinking="PRIVATE")))
        library = Library(self.home, self.home / ".state", {"gemini": lambda _: [self.agy]})
        task, = library.snapshot()["tasks"]
        with app.OfficeServer(0, library, "test-only") as server:
            worker = threading.Thread(target=server.serve_forever, args=(.01,), daemon=True)
            worker.start()

            def post(**data):
                with closing(HTTPConnection("127.0.0.1", server.server_port, timeout=3)) as conn:
                    conn.request("POST", "/api/history", json.dumps(data),
                                 {"X-Agent-Office": "1", "Content-Type": "application/json",
                                  "Authorization": "Bearer test-only"})
                    response = conn.getresponse()
                    self.assertEqual(response.getheader("Cache-Control"), "no-store")
                    return response.status, json.loads(response.read())

            try:
                key = task["key"]
                status, result = post(key=key, limit=1)
                self.assertEqual(status, 200)
                self.assertEqual(result["messages"][0]["text"], "公开结果")
                self.assertNotIn("PRIVATE", json.dumps(result))
                self.assertEqual(post(key=key, cursor=result["cursor"])[1]["messages"][0]["text"], "输入")
                self.assertEqual(post(key=key, path="private-path")[0], 400)
                self.assertEqual(post(key=key, limit=True)[0], 400)
                self.assertEqual(post(key=key, cursor="../x")[0], 400)
                self.assertEqual(post(key="not-registered")[0], 404)
                with patch.object(app, "same_user", return_value=False), patch.object(server.hub, "spaces", {"demo":None}):
                    self.assertEqual(post(key=key)[0], 403)
            finally:
                server.shutdown()
                worker.join(2)

    def test_sqlite_projection_is_scoped_and_read_only(self):
        self.database(
            (self.sid, "userMessage", {"content": [{"type": "text", "text": "写出步骤"},
                                                   {"type": "image", "url": "PRIVATE"}]}),
            ("other", "agentMessage", {"text": "PRIVATE"}),
            (self.sid, "reasoning", {"text": "PRIVATE"}),
            (self.sid, "agentMessage", {"text": "PRIVATE", "phase": "analysis"}),
            (self.sid, "agentMessage", {"text": "PRIVATE", "hidden": True}),
            (self.sid, "agentMessage", {"text": "PRIVATE", "type": "reasoning"}),
            (self.sid, "agentMessage", {"text": "正在核对…", "phase": "commentary", "metadata": "PRIVATE"}),
            (self.sid, "agentMessage", {"text": "**第一步**\n\n~~~py\n  code\n~~~", "phase": "final_answer"}),
        )
        before = [(p, p.stat().st_mtime_ns) for p in self.root.rglob("*")]
        rows = history(self.home, self.codex)["messages"]
        self.assertEqual([r["kind"] for r in rows], ["prompt", "progress", "answer"])
        self.assertEqual([r["role"] for r in rows], ["user", "assistant", "assistant"])
        self.assertEqual(rows[-1]["at"], 1_750_000_007)
        self.assertEqual(self.texts(), ["写出步骤", "正在核对…", "**第一步**\n\n~~~py\n  code\n~~~"])
        self.assertEqual(before, [(p, p.stat().st_mtime_ns) for p in self.root.rglob("*")])

    def test_projected_prefix_and_unindexed_tail_have_no_duplicates(self):
        prefix = jsonl(self.meta, snapshot("UserMessage", "第一条"), snapshot("AgentMessage", "已回复"))
        self.path.write_bytes(prefix + jsonl(response("assistant", "已回复"),
            log_event("task_complete", last_agent_message="已回复"), log_event("task_started"),
            snapshot("UserMessage", "第二条"), snapshot("AgentMessage", "新进展", phase="commentary")))
        self.database((self.sid, "userMessage", {"text": "第一条"}),
                      (self.sid, "agentMessage", {"text": "已回复"}), offset=len(prefix))
        self.assertEqual(self.texts(), ["第一条", "已回复", "第二条", "新进展"])

    def test_sqlite_cursor_survives_ties_hidden_messages_and_new_arrivals(self):
        rows = [(self.sid, "agentMessage", dict(text=str(i), hidden=i in (0, 6))) for i in range(10)]
        path = self.database(*rows)
        with sqlite3.connect(path) as db:
            db.execute("UPDATE thread_items SET rollout_ordinal = rollout_ordinal / 3")
        db.close()
        first = history(self.home, self.codex, limit=2)
        self.assertEqual([m["text"] for m in first["messages"]], ["8", "9"])
        with sqlite3.connect(path) as db:
            db.execute("INSERT INTO thread_items VALUES (?,?,?,?,?)",
                       (self.sid, 5, "agentMessage", json.dumps(dict(text="新到达")), 1750000000))
        db.close()
        cursor, pages = first["cursor"], []
        while cursor and len(pages) < 5:
            result = history(self.home, self.codex, cursor, 2)
            self.assertFalse(result["partial"])
            pages.append([m["text"] for m in result["messages"]])
            cursor = result["cursor"]
        self.assertIsNone(cursor)
        self.assertEqual(pages, [["5", "7"], ["3", "4"], ["1", "2"]])

    def test_stale_cursor_after_truncation_does_not_repeat_old_messages(self):
        self.log.write_bytes(jsonl(user("保留一条")))
        result = history(self.home, self.agy, cursor="3")
        self.assertTrue(result["partial"])
        self.assertIsNone(result["cursor"])
        self.assertEqual(result["messages"], [])

    def test_rollout_fallback_visibility_and_mirrors(self):
        self.path.write_bytes(jsonl(self.meta,
            response("developer", "PRIVATE"), response("system", "PRIVATE"),
            response("user", "# AGENTS.md instructions\nPRIVATE"),
            response("user", "<environment_context>PRIVATE</environment_context>"),
            response("user", "<external_codex_tools>PRIVATE"),
            log_event("user_message", message="结果如何？"), snapshot("UserMessage", "结果如何？"),
            response("user", [{"type": "input_text", "text": "结果如何？"}]),
            snapshot("Reasoning", "PRIVATE"),
            log_event("agent_message", channel="analysis", message="PRIVATE"),
            response("assistant", "PRIVATE", phase="analysis"),
            response("assistant", "PRIVATE", recipient="tool"),
            {"type": "response_item", "payload": {"type": "agent_message", "content": "PRIVATE"}},
            {"type": "response_item", "payload": {"type": "function_call_output", "output": "PRIVATE"}},
            snapshot("AgentMessage", "进行中", phase="commentary"),
            response("assistant", [{"type": "output_text", "text": "进行中"}], phase="commentary"),
            snapshot("AgentMessage", "已回复", phase="final_answer"),
            response("assistant", "已回复", phase="final_answer"),
            log_event("task_complete", last_agent_message="已回复"),
            log_event("task_started"), log_event("user_message", message="结果如何？"),
            log_event("task_complete", last_agent_message="已回复")))
        self.assertEqual(self.texts(), ["结果如何？", "进行中", "已回复", "结果如何？", "已回复"])

    def test_subagent_drops_inherited_prefix_and_archive_is_reachable(self):
        self.meta["payload"]["subagent_history_start_ordinal"] = 3
        path = self.root / "archived_sessions" / "old-name.jsonl"
        path.parent.mkdir()
        path.write_bytes(jsonl(self.meta, log_event("user_message", message="PRIVATE"),
                               log_event("task_complete", last_agent_message="PRIVATE"),
                               snapshot("AgentMessage", "子任务答复")))
        self.assertEqual(self.texts(), ["子任务答复"])

    def test_log_header_must_agree_with_task(self):
        self.path.write_bytes(jsonl({"type":"session_meta", "payload":{"id":"other"}},
                                    log_event("agent_message", message="PRIVATE")))
        self.assertEqual(self.texts(), [])

    def test_pages_after_append_keep_order_and_boundary(self):
        self.path.write_bytes(jsonl(self.meta, *(log_event("agent_message", message=str(i)) for i in range(67))))
        result = history(self.home, self.codex)
        self.assertEqual(result["cursor"], "37")
        self.assertFalse(result["partial"])
        self.assertEqual(self.texts(), [str(i) for i in range(37, 67)])
        with self.path.open("ab") as out:
            out.write(jsonl(log_event("agent_message", message="刚到的进度")))
        previous = history(self.home, self.codex, result["cursor"])
        self.assertEqual(previous["cursor"], "7")
        self.assertEqual([r["text"] for r in previous["messages"]], [str(i) for i in range(7, 37)])
        end = history(self.home, self.codex, previous["cursor"])
        self.assertIsNone(end["cursor"])
        self.assertEqual([r["text"] for r in end["messages"]], [str(i) for i in range(7)])

    def test_full_output_does_not_use_the_summary_limit(self):
        message = "内容完整。\n" * 28000 + "最后一行"
        self.log.write_bytes(jsonl(user("完整记录"), model(message)))
        data = Library(self.home, self.home / ".state", {"gemini": lambda _: [self.agy]})
        task, = data.snapshot()["tasks"]
        task, _ = data.detail(task["key"])
        self.assertEqual(self.texts(task), ["完整记录", message])
        with patch("server.history._PAGE_CHARS", 500):
            result = history(self.home, task)
            self.assertEqual(result["messages"][-1]["text"], message)
            self.assertEqual(result["cursor"], "1")
            self.assertEqual(self.texts(task, cursor=result["cursor"]), ["完整记录"])

    def test_large_ignored_record_and_partial_write_do_not_hide_other_messages(self):
        self.path.write_bytes(jsonl(self.meta, snapshot("UserMessage", "开始"),
            response("tool", "PRIVATE" * 2000), snapshot("AgentMessage", "结束")) + b'{"type":"event_msg"')
        with patch("server.history._MAX_LINE", 400):
            self.assertEqual(self.texts(), ["开始", "结束"])
            self.assertTrue(history(self.home, self.codex)["partial"])

    def test_antigravity_revisions_public_messages_and_timestamps(self):
        self.log.write_bytes(jsonl(
            user("<USER_REQUEST>测试</USER_REQUEST><ADDITIONAL_METADATA>PRIVATE</ADDITIONAL_METADATA>",
                 created_at="2025-01-01T00:00:00Z", media="PRIVATE"),
            dict(type="SYSTEM_MESSAGE", content="PRIVATE"),
            dict(type="GENERIC", content="PRIVATE"),
            dict(type="PLANNER_RESPONSE", source="TOOL", content="PRIVATE"),
            model("PRIVATE", step_index=1, hidden=True),
            model("进度", step_index=2, created_at="2025-01-01T00:00:01.123456789Z", thinking="PRIVATE",
                  tool_calls=[{"name":"test", "args":{"text":"PRIVATE"}}]),
            model("旧文本", step_index=3, created_at="2025-01-01T00:00:03Z"),
            model("最后的回复", step_index=3, created_at="2025-01-01T00:00:03Z", thinking="PRIVATE"),
            model("前一步", step_index=3, created_at="2025-01-01T00:00:02Z")))
        self.log.with_name("transcript.jsonl").write_bytes(jsonl(model("PRIVATE")))
        self.assertEqual(self.texts(self.agy), ["测试", "进度", "前一步", "最后的回复"])
        messages = history(self.home, self.agy)["messages"]
        self.assertEqual(messages[1]["kind"], "progress")
        self.assertEqual(messages[-1]["at"], 1735689603)

    def test_credentials_and_private_markup_are_filtered(self):
        self.log.write_bytes(jsonl(user("password='PRIVATE words'\n密码：PRIVATE"),
            model("公开内容<thinking>PRIVATE</thinking>\n<analysis>PRIVATE</analysis>"
                  "\n<developer_instructions>PRIVATE</developer_instructions>\n"
                  "-----BEGIN PRIVATE KEY-----\nPRIVATE\n-----END PRIVATE KEY-----\n"
                  "Authorization: Bearer PRIVATE-SYNTHETIC-EXAMPLE\n"
                  "https://demo:PRIVATE@example.net/?token=PRIVATE\nhttps://PRIVATE@example.net/\n"
                  "Cookie: sample=PRIVATE; another=PRIVATE\nGH_TOKEN=PRIVATE\n"
                  "data:image/png;base64,PRIVATE\n尾部")))
        rows = self.texts(self.agy)
        self.assertIn("[已隐藏]", rows[0])
        self.assertTrue(rows[1].endswith("尾部"))
        self.assertIn("公开内容", rows[1])

    def test_live_message_sanitizer_keeps_visible_text_only(self):
        self.assertEqual(clean_text(None), "")
        self.assertEqual(clean_text("# AGENTS.md instructions\nPRIVATE", user=True), "")
        self.assertEqual(clean_text("# Context from my IDE:\nPRIVATE\n## My request for Codex:\n你好", True),
                         "你好")
        self.assertEqual(clean_text("<analysis>PRIVATE</analysis>收到"), "收到")
        self.assertNotIn("PRIVATE", clean_text("密钥：PRIVATE"))

    def test_cli_visibility_merge_and_session_scope(self):
        (self.chats / "session-old.json").write_text(json.dumps(dict(
            sessionId="cli-example", lastUpdated=100, messages=[dict(type="gemini", content="PRIVATE")])))
        (self.chats / "session-other.json").write_text(json.dumps(dict(
            sessionId="someone-else", lastUpdated=999, messages=[dict(type="gemini", content="PRIVATE")])))
        (self.chats / "session-updates.jsonl").write_bytes(jsonl(
            dict(sessionId="cli-example", lastUpdated=300),
            dict(id="a", type="user", content=[dict(text="提问"), dict(type="audio", text="PRIVATE")]),
            dict(type="message", message=dict(id="b", type="gemini", content="未写完")),
            dict(id="b", type="gemini", content=dict(parts=[dict(text="PRIVATE", thought=True),
                 dict(text="公开回答")]), thoughts=["PRIVATE"]),
            dict(type="gemini", id="b", tokens={"output": 1}),
            dict(type="system", content="PRIVATE"), dict(type="tool", content="PRIVATE"),
            dict(type="tool", message=dict(type="assistant", content="PRIVATE")),
            dict(type="gemini", visibility="internal", content="PRIVATE")))
        self.assertEqual(self.texts(self.cli), ["提问", "公开回答"])

    def test_cli_document_format(self):
        (self.chats / "session-example.json").write_text(json.dumps(dict(
            sessionId="cli-example", messages=[
                dict(type="user", content="测试"),
                dict(type="gemini", content="验证中", toolCalls=[{"output":"PRIVATE"}]),
                dict(type="assistant", content="结果")]), ensure_ascii=False))
        self.assertEqual(self.texts(self.cli), ["测试", "验证中", "结果"])
        self.assertEqual(history(self.home, self.cli)["messages"][1]["kind"], "progress")

    def test_reject_symlink_files_and_intermediate_directories(self):
        other = self.home / "external"
        other.mkdir()
        (other / self.path.name).write_bytes(jsonl(self.meta, snapshot("AgentMessage", "PRIVATE")))
        self.path.symlink_to(other / self.path.name)
        self.assertEqual(self.texts(), [])
        self.log.parent.rmdir()
        self.log.parent.symlink_to(other, target_is_directory=True)
        (other / self.log.name).write_bytes(jsonl(model("PRIVATE")))
        self.assertEqual(self.texts(self.agy), [])

    def test_history_rejects_other_account_and_nonregular_files(self):
        self.log.write_bytes(jsonl(model("PRIVATE")))
        with patch("server.history.os.geteuid", return_value=-1):
            self.assertEqual(self.texts(self.agy), [])
        self.log.unlink()
        self.log.mkdir()
        self.assertEqual(self.texts(self.agy), [])
