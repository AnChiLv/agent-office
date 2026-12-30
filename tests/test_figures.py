"""Only display explicit image references in the conversation's own workspace."""
import base64
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from server.figures import Figures
from server.library import Library, make_key
from server.workspaces import Workspace


SAMPLE = Path(__file__).resolve().parents[1] / "docs" / "home.png"


class FigureTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name).resolve()
        self.root, self.other = home / "demo", home / "demo-other"
        self.folder = self.root / "输出"
        self.folder.mkdir(parents=True, mode=0o700)
        self.other.mkdir(mode=0o700)
        self.picture = self.copy(self.folder / "图一.png")
        self.relative = str(self.picture.relative_to(self.root))
        self.other_picture = self.copy(self.other / "other.png")
        self.spaces = {name: Workspace(name, str(path), name) for name, path in
                       (("Sample", self.root), ("Other", self.other))}
        rows = [dict(id="a", project="Sample", cwd=str(self.root)),
                dict(id="b", project="Other", cwd=str(self.other)),
                dict(id="c", project="Missing", cwd=str(self.root))]
        self.library = Library(home, home / "state", {"codex": lambda _: rows}, ttl=0)
        self.key = make_key("codex", "a")
        self.figures = Figures(self.library, self.spaces)

    def copy(self, target):
        shutil.copyfile(SAMPLE, target)
        target.chmod(0o600)
        return target

    def describe(self, path):
        return self.figures.describe(self.key, f"![说明]({path})")

    def issue(self):
        item, = self.describe(self.relative)
        self.assertRegex(item["id"], r"^[a-f0-9]{32}$")
        return item["id"]

    def test_relative_absolute_and_duplicate_references(self):
        absolute = self.copy(self.root / "second.png")
        text = f"![第一张]({self.relative})\n![第二张]({absolute})\n![重复]({self.relative})"
        items = self.figures.describe(self.key, text)
        self.assertEqual([v["source"] for v in items], [self.relative, str(absolute)])
        self.assertEqual(len({v["id"] for v in items}), 2)
        for item in items:
            self.assertEqual(set(item), {"id", "source"})
            self.assertRegex(item["id"], r"^[a-f0-9]{32}$")
            result = self.figures.read(item["id"])
            self.assertEqual(set(result), {"data"})
            prefix, content = result["data"].split(",", 1)
            self.assertEqual(prefix, "data:image/png;base64")
            self.assertEqual(base64.b64decode(content, validate=True), SAMPLE.read_bytes())

    def test_plain_links_urls_and_missing_files_are_ignored(self):
        text = f"{self.relative}\n[普通链接]({self.relative})\n<img src='{self.relative}'>"
        self.assertEqual(self.figures.describe(self.key, text), [])
        for source in ("https://example.invalid/a.png", "http://example.invalid/a.png",
                       "//example.invalid/a.png", self.picture.as_uri(), "data:image/png;base64,AAAA",
                       "missing.png", self.relative + "?download=1"):
            with self.subTest(source=source):
                self.assertEqual(self.describe(source), [])

    def test_unregistered_or_another_project_is_inaccessible(self):
        text = f"![说明]({self.picture})"
        self.assertEqual(Figures(self.library, {}).describe(self.key, text), [])
        self.assertEqual(self.figures.describe(make_key("codex", "c"), text), [])
        self.assertEqual(self.figures.describe(make_key("codex", "b"), text), [])
        self.assertEqual(self.describe(self.other_picture), [])
        self.assertEqual(len(self.figures.describe(make_key("codex", "b"), "![图](other.png)")), 1)

    def test_hidden_entries_and_parent_components_are_rejected(self):
        self.copy(self.root / ".private.png")
        (self.root / ".private").mkdir()
        self.copy(self.root / ".private" / "chart.png")
        for source in (".private.png", ".private/chart.png", self.root / ".private.png",
                       "输出/../输出/图一.png", "../demo-other/other.png",
                       str(self.root) + "/../demo-other/other.png"):
            with self.subTest(source=source):
                self.assertEqual(self.describe(source), [])

    def test_links_and_nonregular_files_are_rejected(self):
        (self.root / "link.png").symlink_to(self.picture)
        (self.root / "alias").symlink_to(self.folder, target_is_directory=True)
        (self.root / "external.png").symlink_to(self.other_picture)
        os.link(self.other_picture, self.root / "hard.png")
        (self.root / "directory.png").mkdir()
        os.mkfifo(self.root / "pipe.png", 0o600)
        for source in ("link.png", "alias/图一.png", "external.png", "hard.png", "directory.png", "pipe.png"):
            with self.subTest(source=source):
                self.assertEqual(self.describe(source), [])
        with patch.object(os, "geteuid", return_value=os.geteuid() + 1):
            self.assertEqual(self.describe(self.relative), [])

    def test_text_disguised_as_an_image_is_never_served(self):
        for content in (b"<html>not an image</html>" * 8, b"\x89PNG\r\n\x1a\n" + b"not an image" * 8, b""):
            with self.subTest(content=content):
                self.picture.write_bytes(content)
                for item in self.describe(self.relative):
                    with self.assertRaises(ValueError):
                        self.figures.read(item["id"])

    def test_reject_unreasonable_png_dimensions_without_decoding_the_pixels(self):
        # The small on-disk size alone does not bound the decoded pixel count.
        with self.picture.open("r+b") as stream:
            stream.seek(16)
            stream.write((9000).to_bytes(4, "big") * 2)
        with self.assertRaises(ValueError):
            self.figures.read(self.issue())

    def test_oversized_file_cannot_receive_an_id(self):
        with self.picture.open("r+b") as out:
            out.truncate(128 * 1024**2)  # Sparse file with a valid image header.
        self.assertEqual(self.describe(self.relative), [])

    def test_replacement_with_matching_size_and_mtime_invalidates_id(self):
        ticket = self.issue()
        before = self.picture.stat()
        replacement = self.copy(self.root / "new.png")
        os.utime(replacement, ns=(before.st_atime_ns, before.st_mtime_ns))
        replacement.replace(self.picture)
        self.assertNotEqual(before.st_ino, self.picture.stat().st_ino)
        with self.assertRaises(ValueError):
            self.figures.read(ticket)

    def test_swapping_a_parent_for_a_link_to_the_same_inode_invalidates_id(self):
        ticket = self.issue()
        renamed = self.folder.rename(self.root / "moved")
        self.folder.symlink_to(renamed, target_is_directory=True)
        with self.assertRaises(ValueError):
            self.figures.read(ticket)

    def test_adding_a_second_hard_link_after_issue_invalidates_id(self):
        ticket = self.issue()
        os.link(self.picture, self.other / "copy.png")
        with self.assertRaises(ValueError):
            self.figures.read(ticket)

    def test_ticket_rechecks_the_registered_project_on_read(self):
        ticket = self.issue()
        self.library.edit(self.key, {"project": "Other"})
        with self.assertRaises(ValueError):
            self.figures.read(ticket)
        self.assertEqual(self.describe(self.other_picture), [])  # Original cwd still points elsewhere.

    def test_only_finished_assistant_messages_receive_preview_ids(self):
        text = f"![说明]({self.relative})"
        rows = [dict(role="user", text=text), dict(role="assistant", text=text, streaming=True),
                dict(role="assistant", text=text)]
        result = self.figures.annotate(dict(key=self.key, messages=rows))
        user, streaming, response = result["messages"]
        self.assertNotIn("figures", user)
        self.assertNotIn("figures", streaming)
        self.assertEqual(response["figures"][0]["source"], self.relative)
        self.assertNotIn("base64", str(result))

    def test_only_a_known_opaque_id_can_be_read(self):
        ticket = self.issue()
        with self.assertRaises(ValueError):
            Figures(self.library, self.spaces).read(ticket)
        for value in (None, False, 123, {}, [], "", "0" * 32, "X" * 32, ticket + "\n", str(self.picture)):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.figures.read(value)
