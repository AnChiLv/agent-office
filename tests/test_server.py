import contextlib
from http.client import HTTPConnection
import json
import gzip
import os
from pathlib import Path
import stat
import tempfile
import threading
import unittest
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor

from server import app, codex, ide, library
from server.brief import refine


def task(uid="sample", parent="", **kwargs):
    return dict({"id": uid, "parentId": parent, "title": "任务 " + uid,
                 "source": "Codex", "cwd": "/workspace/lab", "project": "Lab-A",
                 "status": "done", "statusReason": "本轮已回复", "usage": {"output": 4},
                 "updatedAt": 1720000100, "createdAt": 1720000000, "tokens": 99,
                 "lastMessage": "这是只在详情里返回的长回复。", "summary": "本轮已回复。",
                 "artifact": "/ignored/other/path", "hidden": "NEVER SEND THIS"}, **kwargs)


class StorageTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.state = app.state_folder(self.home)
        self.data = [task(), task("child", "sample", project="Other"),
                     task("grandchild", "child", project="Foo")]
        self.db = library.Library(self.home, self.state, {"codex": lambda _: self.data}, ttl=0)

    def test_two_local_views_keep_project_links_and_separate_note_fields(self):
        other = library.Library(self.home, self.state, {"codex": lambda _: self.data}, ttl=0)
        key = library.make_key("codex", "sample")
        self.db.snapshot()
        other.snapshot()
        self.db.remember_project(key, "First")
        other.remember_project(library.make_key("codex", "other"), "Other")
        saved = json.loads((self.state / "origins.json").read_text())
        self.assertEqual(set(saved.values()), {"First", "Other"})
        self.db.edit(key, {"description": "跨轮备注"})
        other.edit(key, {"title": "交接"})
        self.db.snapshot()
        task = self.db.detail(key)[0]
        self.assertEqual((task["description"], task["title"]), ("跨轮备注", "交接"))

    def test_allowlisted_fields_and_provider_keys(self):
        snap = self.db.snapshot()
        self.assertEqual(len(snap["tasks"]), 3)
        for t in snap["tasks"]:
            self.assertTrue(ide.KEY.fullmatch(t["key"]))
            self.assertEqual(t["project"], "Lab-A")
            self.assertEqual(t["root"], library.make_key("codex", "sample"))
            self.assertNotIn("hidden", t)
            self.assertNotIn("artifact", t)
            self.assertNotIn("lastMessage", t)
            self.assertIsNone(t["usage"]["input"])
            self.assertTrue(t["hasReply"])
            self.assertEqual(self.db.detail(t["key"])[1], task()["lastMessage"])
        self.assertNotEqual(library.make_key("codex", "a"), library.make_key("gemini", "a"))

    def test_turn_metadata_survives_chained_grouping_and_local_edits(self):
        self.data[0].update(turnStartedAt=1720000040, inCurrentTurn=True, root_turn_id="PRIVATE-TURN")
        self.data[1].update(turnStartedAt=1720000010, inCurrentTurn=False, status="running")
        self.data[2].update(turnStartedAt=1720000080, inCurrentTurn=True, status="waiting",
                            turnId="PRIVATE-TURN", rootTurnId="PRIVATE-TURN")
        parent = library.make_key("codex", "sample")
        edited = self.db.edit(parent, {"project": "新项目", "title": "主任务"})
        rows = {t["id"]: t for t in edited["tasks"]}
        self.assertNotIn("PRIVATE-TURN", json.dumps(edited))
        self.assertTrue(all(t["project"] == "新项目" and t["root"] == parent for t in rows.values()))
        self.assertEqual(rows["sample"]["branchKind"], "main")
        self.assertIsNone(rows["sample"]["inCurrentTurn"])
        self.assertEqual(rows["child"]["branchKind"], "agent")
        self.assertIs(rows["child"]["inCurrentTurn"], False)
        self.assertEqual(rows["child"]["status"], "running")
        self.assertIs(rows["grandchild"]["inCurrentTurn"], True)
        self.assertEqual(rows["grandchild"]["parent"], rows["child"]["key"])
        self.assertEqual(rows["grandchild"]["turnStartedAt"], 1720000080)
        self.assertEqual(rows["grandchild"]["status"], "waiting")
        self.assertNotIn("PRIVATE-TURN", str(self.db.detail(rows["grandchild"]["key"])))

    def test_incomplete_chains_do_not_invent_turn_membership(self):
        self.data[:] = [
            task("orphan", "missing", inCurrentTurn=True, status="paused"),
            task("descendant", "orphan", inCurrentTurn=False),
            task("cyclic-a", "cyclic-b", inCurrentTurn=True),
            task("cyclic-b", "cyclic-a", inCurrentTurn=True),
            task("self", "self", inCurrentTurn=False),
            task("fallback", branchKind="agent", inCurrentTurn=True),
        ]
        self.db.sources["gemini"] = lambda _: [
            task("side", "gone", branchKind="question", inCurrentTurn=True),
            task("missing", source="Antigravity"),
        ]
        rows = {t["id"]:t for t in self.db.snapshot()["tasks"]}
        self.assertTrue(all(t["inCurrentTurn"] is None for t in rows.values()))
        self.assertIsNone(rows["orphan"]["parent"])
        self.assertEqual(rows["orphan"]["status"], "paused")
        self.assertEqual(rows["orphan"]["branchKind"], "agent")
        self.assertEqual(rows["descendant"]["root"], rows["orphan"]["key"])
        self.assertEqual(rows["fallback"]["branchKind"], "agent")
        self.assertIsNone(rows["side"]["parent"])
        self.assertEqual(rows["side"]["branchKind"], "question")
        self.assertEqual(rows["side"]["root"], rows["side"]["key"])

    def test_missing_or_malformed_turn_fields_are_unknown(self):
        self.data[1].update(branchKind="invalid", inCurrentTurn="false", turnStartedAt=1720000000000)
        self.data[2].update(branchKind="main", inCurrentTurn=1, turnStartedAt=-15)
        rows = self.db.snapshot()["tasks"]
        self.assertTrue(all(t["inCurrentTurn"] is None and t["turnStartedAt"] is None for t in rows))
        self.assertTrue(all(t["branchKind"] == ("agent" if t["parent"] else "main") for t in rows))

    def test_labels_inherit_reset_and_expire(self):
        key = library.make_key("codex", "sample")
        edited = self.db.edit(key, dict(project="模拟器", title="仿真数据", brief="已对齐，不确定能否复现。"))
        self.assertTrue(all(t["project"] == "模拟器" for t in edited["tasks"]))
        self.assertEqual(self.db.detail(key)[0]["summary"], "已对齐，不确定能否复现。")
        self.assertEqual(self.data[0]["project"], "Lab-A")
        self.assertEqual(self.db.labels_file.stat().st_mode & 0o777, 0o600)
        self.data[0].update(updatedAt=1720000999, summary="新数据已到达。")
        new = self.db.detail(key)[0]
        self.assertNotIn("customBrief", new)
        self.assertEqual(new["summary"], "新数据已到达。")
        self.assertEqual(new["title"], "仿真数据")
        off = self.db.edit(key, dict(title="", project="", brief=""))
        self.assertTrue(all(t["project"] == "Lab-A" for t in off["tasks"]))
        self.assertNotIn("originalTitle", self.db.detail(key)[0])
        with self.assertRaises(ValueError):
            self.db.edit(library.make_key("codex", "child"), {"project": "Other"})
        for fields in ({}, {"id": "new"}, {"brief": []}, {"project": "x"*61}):
            with self.assertRaises(ValueError):
                self.db.edit(key, fields)
        with self.assertRaises(KeyError):
            self.db.edit("../sample", {"project": "test"})

    def test_brief_edit_does_not_override_a_newer_turn(self):
        key = library.make_key("codex", "sample")
        original, _ = self.db.detail(key)
        self.data[0].update(updatedAt=original["updatedAt"] + 1, summary="本次未通过。")
        with self.assertRaisesRegex(ValueError, "新进展"):
            self.db.edit(key, {"brief": "上次通过。", "asOf": original["updatedAt"]})
        self.assertFalse(self.db.labels_file.exists())
        self.assertEqual(self.db.detail(key)[0]["summary"], "本次未通过。")
        self.db.edit(key, {"brief": "复验失败。", "asOf": original["updatedAt"] + 1})
        self.assertEqual(self.db.detail(key)[0]["summary"], "复验失败。")
        for values in ({"title": "修改", "asOf": 1}, {"brief": "旧的", "asOf": None}):
            with self.assertRaises(ValueError):
                self.db.edit(key, values)

    def test_concurrent_edits_retain_all_fields(self):
        keys = [t["key"] for t in self.db.snapshot()["tasks"]]
        with ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(lambda k: self.db.edit(k, {"title": "标题 " + k}), keys))
        after = self.db.snapshot()["tasks"]
        self.assertTrue(all(t["title"] == "标题 " + t["key"] for t in after))
        self.assertEqual(len(json.loads(self.db.labels_file.read_text())), 3)

    def test_damaged_labels_are_not_overwritten(self):
        self.db.labels_file.write_text("{oops")
        self.assertFalse(self.db.snapshot()["labelsOK"])
        with self.assertRaises(ValueError):
            self.db.edit(library.make_key("codex", "sample"), {"title": "test"})
        self.assertEqual(self.db.labels_file.read_text(), "{oops")

    def test_status_source_failure_uses_previous_result_and_recovers(self):
        self.db.snapshot()
        def fails(_):
            raise RuntimeError("sensitive")
        self.db.sources.update(codex=fails, gemini=lambda _: [task("g"), task("")])
        with self.assertLogs("agent-office", "WARNING") as logged:
            next_snapshot = self.db.snapshot()
        self.assertNotIn("sensitive", str(logged.output))
        self.assertEqual(len(next_snapshot["tasks"]), 4)
        self.assertFalse(next_snapshot["sources"]["codex"]["ok"])
        self.assertEqual(next_snapshot["sources"]["gemini"]["skipped"], 1)
        self.db.sources["codex"] = lambda _: []
        self.assertEqual(len(self.db.snapshot()["tasks"]), 1)

    def test_private_fields_redacted_and_missing_counts_differ_from_zero(self):
        secret = "sk-" + "abcdef" * 9
        self.data[:] = [task(title=secret, tokens=None, summary="Bearer " + "z"*20,
                               lastMessage="private_key=never-echo\n-----BEGIN PRIVATE KEY-----\ntest-key\n-----END PRIVATE KEY-----"),
                        task("z", status="new-status", tokens=0)]
        s = self.db.snapshot()
        self.assertNotIn(secret, str(s))
        self.assertNotIn("z"*20, str(s))
        self.assertNotIn("never-echo", str(self.db.detail(library.make_key("codex", "sample"))))
        self.assertNotIn("test-key", str(self.db.detail(library.make_key("codex", "sample"))))
        self.assertEqual({t["tokens"] for t in s["tasks"]}, {None, 0})
        self.assertEqual({t["status"] for t in s["tasks"]}, {"done", "unknown"})

    def test_answer_extraction_keeps_limits_and_signs(self):
        for v in ("-3.5% 的变化未达目标。", "3.36 倍，需额外 19.2 秒。", "−2.0% 未达到预期。"):
            self.assertEqual(codex._summary(v, "done"), v)
        target = "误差下降 2.5%。但还没有通过统计检验。"
        answer = "# 大任务\n降低误差。\n**实验结果**\n" + target + "\n# 分析\n更多说明。"
        self.assertEqual(refine("未命名", answer, "done"), target)
        self.assertEqual(refine("已中断", answer, "paused"), "已中断")
        self.assertEqual(refine("没有结果", "", "done"), "没有结果")
        self.assertNotIn("discard", refine("fallback", "~~~\n\x60\x60\x60\n实验结果：discard\n\x60\x60\x60", "done"))

    def test_private_access_file_and_explicit_key(self):
        k = app.access_key(self.state)
        self.assertEqual(k, app.access_key(self.state))
        self.assertGreaterEqual(len(k), 40)
        self.assertEqual(self.state.stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.state / "access.key").stat().st_mode & 0o777, 0o600)

    def test_only_verified_matching_window_can_be_selected(self):
        with patch.dict(os.environ, {"VSCODE_IPC_HOOK_CLI": "/mock/my.sock"}):
            with patch.object(ide, "remote_cli",return_value=(Path("/cli"),Path("/mock/other.sock"))):
                self.assertFalse(ide.bind_window(self.home,self.state))
                self.assertFalse((self.state/"ide.window").exists())
            with patch.object(ide, "remote_cli",return_value=(Path("/cli"),Path("/mock/my.sock"))):
                self.assertTrue(ide.bind_window(self.home,self.state))
                self.assertEqual((self.state/"ide.window").read_text().strip(),"/mock/my.sock")

    def test_report_opens_only_the_selected_record(self):
        t, answer = self.db.detail(library.make_key("codex", "sample"))
        with patch.object(ide, "remote_cli", return_value=None):
            result = ide.open_report(self.home, self.state, t, answer)
        path = Path(result["path"])
        self.assertFalse(result["opened"])
        self.assertEqual(path.parent, self.state / "reports")
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        body = path.read_text()
        self.assertIn(answer, body)
        self.assertNotIn("NEVER SEND", body)
        self.assertNotIn("ignored/other", body)
        with self.assertRaises(ValueError):
            ide.open_report(self.home, self.state, {**t,"key":"../bad"}, answer)
        with patch.object(ide, "remote_cli", return_value=(Path("/editor/cli"), Path("/editor/pipe"))), \
                patch.object(ide.subprocess, "run") as run:
            run.return_value.returncode = 0
            result = ide.open_report(self.home, self.state, t, answer)
            self.assertTrue(result["opened"])
            self.assertEqual(run.call_args.args[0], ["/editor/cli", "--reuse-window", str(path)])
            self.assertFalse(run.call_args.kwargs["shell"])
            self.assertEqual(run.call_args.kwargs["env"]["VSCODE_IPC_HOOK_CLI"], "/editor/pipe")


class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        home = Path(cls.tmp.name)
        cls.lib = library.Library(home, app.state_folder(home), {"codex": lambda _: [task()]})
        cls.server = app.OfficeServer(0, cls.lib, "mock-key")
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.uid = library.make_key("codex", "sample")

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()
        cls.tmp.cleanup()

    def get(self, path, headers=None, body=None):
        headers = {"X-Agent-Office":"1", **(headers or {})}
        if body is not None:
            headers.setdefault("Content-Type","application/json")
            body = json.dumps(body).encode()
        with contextlib.closing(HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)) as c:
            c.request("POST" if body is not None else "GET", path, body, headers)
            response = c.getresponse()
            result = response.read().decode("utf-8", errors="replace")
            return response.status, response.headers, result

    def test_loopback_guard_and_same_origin(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")
        code, headers, body = self.get("/api/office")
        self.assertEqual(code, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIn("frame-ancestors 'none'",headers["Content-Security-Policy"])
        self.assertNotIn(task()["lastMessage"],body)
        self.assertNotIn("mock-key",body)
        row, = json.loads(body)["tasks"]
        self.assertEqual(row["branchKind"], "main")
        self.assertIsNone(row["inCurrentTurn"])
        self.assertIsNone(row["turnStartedAt"])
        for h, expected in [({"Host":"other.example"},403), ({"Origin":"http://other.example"},403),
                            ({"Sec-Fetch-Site":"cross-site"},401), ({"X-Agent-Office":"0"},401)]:
            self.assertEqual(self.get("/api/office",h)[0],expected)
        with patch.object(app,"same_user",return_value=False):
            self.assertEqual(self.get("/api/office")[0],401)
            self.assertEqual(self.get("/api/office",{"Authorization":"Bearer fake"})[0],401)
            self.assertEqual(self.get("/api/office",{"Authorization":"Bearer mock-key"})[0],200)

    def test_optional_compression_preserves_original_bytes(self):
        for accept, expected in (("gzip, deflate, br", "gzip"), ("gzip;q=0", None)):
            with contextlib.closing(HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)) as c:
                c.request("GET", "/app.js", headers={"Accept-Encoding": accept})
                response = c.getresponse()
                self.assertEqual(response.getheader("Content-Encoding"), expected)
                raw = response.read()
                if expected:
                    raw = gzip.decompress(raw)
                self.assertEqual(raw, (app.STATIC / "app.js").read_bytes())

    def test_only_public_assets(self):
        self.assertIn("Agent Office", self.get("/")[2])
        for file in ("/app.js","/view.js","/scenery.js","/style.css","/icons.svg","/office.svg","/fonts/dm-sans.woff2"):
            self.assertEqual(self.get(file)[0],200)
        for path in ("/server/app.py","/../server/app.py","/%2e%2e/server/app.py","/../.git/config","/../.local/labels.json"):
            self.assertEqual(self.get(path)[0],404)

    def test_detail_open_edit(self):
        uid = self.uid
        self.assertEqual(self.get("/api/detail",body={"key":"nonexistent"})[0],404)
        self.assertEqual(self.get("/api/edit",body={"key":uid,"status":"done"})[0],400)
        self.assertEqual(self.get("/api/edit",{"Content-Type":"text/plain"},body={"key":uid,"title":"ok"})[0],415)
        self.assertEqual(self.get("/api/edit",body={"key":uid,"title":"新标题"})[0],200)
        c,h,s=self.get("/api/detail",body={"key":uid})
        self.assertEqual(c,200)
        self.assertEqual(json.loads(s)["task"]["title"],"新标题")
        self.assertIn(task()["lastMessage"],s)
        with patch.object(ide, "remote_cli",return_value=None):
            c,h,s=self.get("/api/open",body={"key":uid, "path":"/bad/path"})
            self.assertEqual(c,200)
            self.assertNotIn("/bad/path",s)
        self.assertEqual(self.get("/api/open")[0],404)
        self.assertEqual(self.get("/api/edit",body={"key":uid,"title":"z"*9999})[0],413)
        self.assertEqual(self.get("/api/edit",body=42)[0],400)


if __name__ == "__main__":
    unittest.main()
