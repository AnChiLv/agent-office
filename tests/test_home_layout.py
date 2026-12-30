"""Exercise homepage preferences against a disposable account and real Library rows."""
from contextlib import closing
from http.client import HTTPConnection
import json
import multiprocessing
import os
from pathlib import Path
import socket
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from server import app, home_layout, workspaces
from server.controls import Conflict
from server.library import Library, make_key


def _library(home):
    def row(uid, project, **fields):
        return dict(id=uid, title="Synthetic " + uid, project=project, status="done",
                    cwd=str(home / project), updatedAt=1700000000, **fields)

    codex = [row("a", "Examples"), row("c", "Notes"), row("archived", "Old", archived=True),
             row("child", "Other", parentId="a"), row("side", "Other", parentId="a", branchKind="question"),
             row("orphan", "Notes", parentId="missing"), row("inherited", "Notes", parentId="archived")]
    gemini = [row("b", "Images", source="Antigravity"), row("d", "Design", source="Gemini CLI")]
    return Library(home, app.state_folder(home), {"codex": lambda _: codex, "gemini": lambda _: gemini}, ttl=0)


def _race(home, payload, gate, results):
    """Use a fresh interpreter and separate file descriptors for each writer."""
    library = _library(home)
    gate.wait(timeout=15)
    try:
        results.put(("saved", home_layout.save(library, payload)))
    except Conflict:
        results.put(("conflict", None))


class HomeLayoutTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name).resolve()
        self.restart()
        self.state = self.server.library.state_dir
        self.path = self.state / home_layout.FILENAME
        self.rows = {row["id"]: row for row in self.server.library.snapshot()["tasks"]}
        self.rooms = [self.rows[k]["roomKey"] for k in "abcd"]
        self.tasks = [self.rows[k]["key"] for k in "abcd"]
        self.default = dict(rooms=None, tasks=[], revision=home_layout.DEFAULT)
        self.selection = dict(self.default, rooms=self.rooms[2::-1], tasks=self.tasks[1:])

    def restart(self):
        lib = _library(self.home)
        self.server = SimpleNamespace(library=lib, hub=app.RunHub(lib), key="local-test", server_port=80)
        self.addCleanup(self.server.hub.close)

    def request(self, body=None, *, owner=True, headers=None):
        # Run the actual HTTP handler over a socket pair, without opening a port.
        client, peer = socket.socketpair()
        default = {"X-Agent-Office": "1", "Origin": "http://127.0.0.1",
                   "Content-Type": "application/json", "Connection": "close"}
        fields = {k: v for k, v in {**default, **(headers or {})}.items() if v is not None}
        with peer, closing(HTTPConnection("127.0.0.1")) as connection:
            connection.sock = client
            client.settimeout(3)
            if body is None:
                connection.request("GET", "/api/office", headers=fields)
            else:
                connection.request("POST", "/api/home-layout", json.dumps(body), fields)
            with patch.object(app, "same_user", return_value=owner):
                app.Handler(peer, ("127.0.0.1", 10000), self.server)
            with connection.getresponse() as response:
                return response.status, json.loads(response.read())

    def office(self):
        status, data = self.request()
        self.assertEqual(status, 200)
        return data

    def save(self, body):
        status, result = self.request(body)
        self.assertEqual(status, 200, result)
        self.assertEqual(result["rooms"], body["rooms"])
        self.assertEqual(result["tasks"], body["tasks"])
        self.assertRegex(result["revision"], home_layout.REVISION)
        self.assertNotEqual(result["revision"], body["revision"])
        self.assertEqual(self.office()["homeLayout"], result)
        return result

    def test_order_and_opaque_ids_persist_across_restart_without_workspaces(self):
        before = self.office()
        self.assertFalse(before["canCompose"])
        self.assertEqual(before["homeLayout"], self.default)
        self.assertFalse(self.path.exists())
        saved = self.save(self.selection)
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(self.path.read_text()), saved)
        self.assertEqual(set(saved), set(self.default))
        self.restart()
        after = self.office()
        self.assertEqual(after["homeLayout"], saved)
        self.assertEqual(before["tasks"], after["tasks"])
        self.assertEqual(self.request(self.selection)[0], 409)
        self.assertEqual(self.office()["homeLayout"], saved)

    @unittest.skipIf(os.getuid() == 0, "workspace registration is unavailable to root")
    def test_empty_selection_and_default_reset_never_modify_workspace_permissions(self):
        for name, allowed in (("Examples", True), ("Images", False)):
            project = self.home / name
            project.mkdir()
            workspaces.register(self.state, name, project, primary=allowed, writable=allowed)
        config = self.state / workspaces.FILENAME
        original = config.read_bytes()
        self.restart()
        layout = self.office()["layout"]
        self.assertEqual([v["project"] for v in layout["primary"]], ["Examples"])
        saved = self.save(dict(self.selection, rooms=self.rooms[1:]))
        empty = self.save(dict(saved, rooms=[], tasks=[]))
        self.restart()
        self.assertEqual(self.office()["homeLayout"], empty)
        restored = self.save(dict(empty, rooms=None, tasks=self.tasks[:1]))
        self.assertNotEqual(restored["revision"], self.default["revision"])
        self.restart()
        after = self.office()
        self.assertEqual(after["homeLayout"], restored)
        self.assertEqual(after["layout"], layout)
        self.assertEqual(config.read_bytes(), original)
        self.assertEqual({k: v.writable for k, v in self.server.hub.spaces.items()},
                         {"Examples": True, "Images": False})

    def test_only_local_same_origin_requests_can_change_layout(self):
        for owner, headers, code in (
                (False, {"Authorization": "Bearer local-test"}, 403),
                (False, {}, 401), (True, {"Authorization": "Bearer wrong"}, 401),
                (True, {"Origin": None}, 403), (True, {"Origin": "https://other.invalid"}, 403),
                (True, {"Origin": "http://127.0.0.1:9999"}, 403),
                (True, {"X-Agent-Office": None}, 401), (True, {"Sec-Fetch-Site": "cross-site"}, 401),
                (True, {"Content-Type": "text/plain"}, 415)):
            with self.subTest(headers=headers):
                self.assertEqual(self.request(self.selection, owner=owner, headers=headers)[0], code)
        self.assertFalse(self.path.exists())

    def test_branches_archives_and_unknown_keys_are_rejected_even_with_a_fresh_revision(self):
        self.assertEqual(self.rows["child"]["roomKey"], self.rooms[0])
        self.assertIsNone(self.rows["orphan"]["parent"])
        self.assertEqual(self.rows["orphan"]["branchKind"], "agent")
        self.assertTrue(self.rows["inherited"]["archived"])
        saved = self.save(self.selection)
        invalid = [dict(tasks=[self.rows[name]["key"]]) for name in
                   ("child", "side", "orphan", "archived", "inherited")]
        invalid.extend([dict(tasks=[make_key("codex", "gone")]), dict(rooms=[make_key("room", "gone")]),
                        dict(rooms=[self.rows["archived"]["roomKey"]])])
        for change in invalid:
            with self.subTest(change=change):
                self.assertEqual(self.request({**saved, **change})[0], 409)
        self.assertEqual(self.office()["homeLayout"], saved)

    def test_save_rechecks_a_task_archived_while_the_office_list_is_cached(self):
        lib = self.server.library
        lib.ttl = 60  # Keep an old view alive regardless of test timing.
        rows = lib.sources["codex"](self.home)
        next(row for row in rows if row["id"] == "a")["archived"] = True
        cached = next(row for row in self.office()["tasks"] if row["id"] == "a")
        self.assertFalse(cached["archived"])
        self.assertEqual(self.request(dict(self.default, tasks=[cached["key"]]))[0], 409)
        self.assertEqual(self.request(dict(self.default, rooms=[cached["roomKey"]]))[0], 409)
        self.assertFalse(self.path.exists())

    def test_invalid_shape_duplicates_and_fourth_selection_cannot_write(self):
        cases = [[], {}, dict(self.default, revision=None), dict(self.default, revision="broken"),
                 dict(self.default, writable=True), dict(self.default, project="Examples"),
                 dict(self.default, tasks=None), dict(self.default, rooms="Examples"),
                 dict(self.default, rooms=[self.tasks[0]]), dict(self.default, tasks=[self.rooms[0]])]
        for field, values in (("rooms", self.rooms), ("tasks", self.tasks)):
            for invalid in (values, [values[0]] * 2, [{}], [True], ["../outside"]):
                cases.append({**self.default, field: invalid})
        for body in cases:
            with self.subTest(body=body):
                self.assertEqual(self.request(body)[0], 400)
        self.assertFalse(self.path.exists())

    def assert_blocked(self):
        self.assertEqual(self.office()["homeLayout"], dict(rooms=None, tasks=[], error=True))
        self.assertEqual(self.request(self.selection)[0], 409)

    def test_malformed_oversized_shared_and_wrong_owner_files_are_preserved(self):
        valid = json.dumps(self.default).encode()
        for content, mode in ((b"{", 0o600), (b"{}", 0o600), (valid + b" " * 2049, 0o600),
                              (valid, 0o640), (valid, 0o604)):
            with self.subTest(size=len(content), mode=mode):
                self.path.write_bytes(content)
                self.path.chmod(mode)
                self.assert_blocked()
                self.assertEqual(self.path.read_bytes(), content)
        self.path.chmod(0o600)
        with patch.object(home_layout.os, "geteuid", return_value=os.geteuid() + 1):
            self.assert_blocked()
        self.assertEqual(self.path.read_bytes(), valid)

    def test_links_and_nonregular_files_are_neither_followed_nor_replaced(self):
        target = self.home / "target.json"
        self.path.symlink_to(target)
        self.assert_blocked()
        self.assertFalse(target.exists())
        target.write_text(json.dumps(self.default))
        target.chmod(0o600)
        self.assert_blocked()
        self.assertTrue(self.path.is_symlink())
        self.assertEqual(json.loads(target.read_text()), self.default)
        self.path.unlink()
        os.mkfifo(self.path, 0o600)
        self.assert_blocked()
        self.assertTrue(self.path.is_fifo())

    def test_two_processes_saving_the_same_revision_have_one_winner(self):
        saved = self.save(self.selection)
        versions = [dict(saved, rooms=[self.rooms[i]], tasks=[self.tasks[i]]) for i in (0, 1)]
        ctx = multiprocessing.get_context("spawn")
        gate = ctx.Barrier(2)
        results = ctx.Queue()
        self.addCleanup(results.close)
        children = [ctx.Process(target=_race, args=(self.home, payload, gate, results)) for payload in versions]
        try:
            for child in children:
                child.start()
            for child in children:
                child.join(timeout=20)
                self.assertEqual(child.exitcode, 0)
            outcomes = dict(results.get(timeout=3) for _ in children)
        finally:
            for child in children:
                if child.is_alive():
                    child.terminate()
                    child.join(timeout=5)
        self.assertEqual(set(outcomes), {"conflict", "saved"})
        winner = outcomes["saved"]
        self.assertNotEqual(winner["revision"], saved["revision"])
        self.assertIn(dict(winner, revision=saved["revision"]), versions)
        self.assertEqual(self.office()["homeLayout"], winner)
        self.assertEqual(self.request(saved)[0], 409)
