"""Verify the name-only project picker with synthetic directory entries."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from server import references, workspaces


class ReferenceTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name).resolve()
        self.root = base / "project"
        self.root.mkdir()
        self.spaces = {"Sample": workspaces.Workspace("Sample", str(self.root), "Sample")}
        self.docs = self.root / "说明"
        self.docs.mkdir()
        (self.docs / "Case Study.md").write_text("PRIVATE-CONTENT")
        (self.root / "photo.jpg").write_bytes(b"PRIVATE-IMAGE")
        (self.root / ".env").touch()
        (self.root / "credentials.json").touch()
        (self.root / "private.pem").touch()
        (self.root / "password=PRIVATE").touch()
        (self.root / "alias").symlink_to(self.docs)
        (self.root / "link.jpg").symlink_to(self.root / "photo.jpg")
        other = base / "outside"
        other.mkdir()
        (other / "PRIVATE").touch()
        (self.docs / "exit").symlink_to(other)
        os.mkfifo(self.root / "fifo")
        public = self.root / "shared"
        public.mkdir()
        public.chmod(0o777)

    def listing(self, **overrides):
        args = dict(nonce="example", project="Sample", folder="", query="")
        return references.list_names(self.spaces, {**args, **overrides})

    def test_names_only_one_directory_no_follow(self):
        with patch.object(Path, "read_bytes", side_effect=AssertionError), patch.object(
                Path, "read_text", side_effect=AssertionError):
            items = self.listing()
            self.assertEqual(items["items"], [{"name": "说明", "folder": True}, {"name": "photo.jpg", "folder": False}])
            self.assertNotIn("PRIVATE", str(items))
            row = self.listing(folder="说明", query="study")
            self.assertEqual(row["items"], [{"name": "Case Study.md", "folder": False}])
            self.assertEqual(self.listing(query="Case")["items"], [])
            self.assertNotIn(str(self.root), str(row))

    def test_require_registered_owner_and_relative_components(self):
        for folder in (".", "..", ".git", "/etc", "a//b", "说明/..", "说明/exit", "alias", "shared", "photo.jpg",
                       "photo.jpg\x00", "bad\\name", "a/" * 25 + "b"):
            with self.subTest(folder=folder), self.assertRaises(ValueError):
                self.listing(folder=folder)
        for args in ({"query": "../x"}, {"folder": []}, {"project": "Missing"}, {"path": "photo.jpg"}):
            with self.assertRaises(ValueError):
                self.listing(**args)
        with patch.object(os, "geteuid", return_value=os.geteuid() + 1), self.assertRaises(ValueError):
            self.listing()

    def test_limits_and_exact_match_in_large_folder(self):
        with patch.object(references, "LIST_LIMIT", 1):
            self.assertTrue(self.listing()["more"])
        with patch.object(references, "SCAN_LIMIT", 0):
            self.assertEqual(self.listing()["items"], [])
            self.assertEqual(self.listing(query="photo.jpg")["items"][0]["name"], "photo.jpg")
