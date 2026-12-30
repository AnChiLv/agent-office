"""Display only local project illustrations referenced by public assistant text.

The browser can exchange a short-lived, server-issued reference for a raster.
It cannot supply a path or URL. File contents are never added to snapshots,
model inputs, the browser's saved preferences or the server's metadata.
"""
from __future__ import annotations

import base64
from collections import OrderedDict
import hashlib
import itertools
import os
from pathlib import Path
import re
import secrets
import stat
import threading

_IMAGE = re.compile(r"!\[[^\]\n]{0,150}\]\(([^)\n]{1,1400})\)")
_TYPES = {".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp"}
MAX_BYTES = 4 * 1024 * 1024
MAX_PIXELS = 16_000_000
MAX_REFS = 512
UNAVAILABLE = "图片暂时无法预览，请重新打开最新回复。"


def _dimensions(data, fmt):
    """Bound the advertised raster size before the browser decodes it."""
    def n(at, size, endian="big"):
        return int.from_bytes(data[at:at + size], endian)

    if fmt == "png" and data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"):
        if data.endswith(b"\x00\x00\x00\x00IEND\xae\x42\x60\x82") and b"acTL" not in data[:1024]:
            return n(16, 4), n(20, 4)
    elif fmt == "webp" and data[:4] == b"RIFF" and data[8:12] == b"WEBP" and n(4, 4, "little") == len(data)-8:
        if data[12:16] == b"VP8X" and not data[20] & 2:
            return 1 + n(24, 3, "little"), 1 + n(27, 3, "little")
        if data[12:16] == b"VP8 " and data[23:26] == b"\x9d\x01\x2a":
            return n(26, 2, "little") & 16383, n(28, 2, "little") & 16383
        if data[12:16] == b"VP8L" and data[20] == 47:
            bits = n(21, 4, "little")
            return 1 + (bits & 16383), 1 + ((bits >> 14) & 16383)
    elif fmt == "jpeg" and data.startswith(b"\xff\xd8") and data.endswith(b"\xff\xd9"):
        i = 2
        while i + 9 < len(data) and data[i] == 255:
            tag = data[i + 1]
            if tag == 255:
                i += 1
                continue
            length = n(i + 2, 2)
            if length < 2 or i + 2 + length > len(data) or tag in (0xDA, 0xD9):
                break
            if tag in (0xC0, 0xC1, 0xC2) and length >= 8:
                return n(i + 7, 2), n(i + 5, 2)
            i += length + 2
    raise ValueError(UNAVAILABLE)


def _identity(info):
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1
            or info.st_mode & 0o002 or not 30 <= info.st_size <= MAX_BYTES):
        raise ValueError(UNAVAILABLE)
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _local(root, source, expected=None):
    if (source != source.strip() or any(x in source for x in ("\\", ":", "//", "#", "?", "%", "<", ">", "("))
            or any(ord(c) < 32 for c in source)):
        raise ValueError(UNAVAILABLE)
    path = Path(source)
    if path.is_absolute():
        path = path.relative_to(root)
    fmt = _TYPES.get(path.suffix.lower())
    if not fmt or len(path.parts) > 32 or any(p.startswith(".") or p.endswith("~") for p in path.parts):
        raise ValueError(UNAVAILABLE)
    flags = os.O_NOFOLLOW | os.O_RDONLY | os.O_NONBLOCK
    parent = os.open(root, flags | os.O_DIRECTORY)
    try:
        for part in path.parts[:-1]:
            child = os.open(part, flags | os.O_DIRECTORY, dir_fd=parent)
            os.close(parent)
            parent = child
            info = os.fstat(parent)
            if info.st_uid != os.geteuid() or info.st_mode & 0o002:
                raise ValueError(UNAVAILABLE)
        identity = _identity(os.stat(path.name, dir_fd=parent, follow_symlinks=False))
        if expected is None:
            return identity
        if identity != expected:
            raise ValueError(UNAVAILABLE)
        with os.fdopen(os.open(path.name, flags, dir_fd=parent), "rb") as stream:
            if _identity(os.fstat(stream.fileno())) != identity:
                raise ValueError(UNAVAILABLE)
            data = stream.read(identity[2] + 1)
            if len(data) != identity[2] or _identity(os.fstat(stream.fileno())) != identity:
                raise ValueError(UNAVAILABLE)
    finally:
        os.close(parent)
    w, h = _dimensions(data, fmt)
    if not 1 <= w <= 16384 or not 1 <= h <= 16384 or w * h > MAX_PIXELS:
        raise ValueError(UNAVAILABLE)
    return {"data": "data:image/" + fmt + ";base64," + base64.b64encode(data).decode("ascii")}


class Figures:
    def __init__(self, library, spaces):
        self.library, self.spaces = library, spaces
        self.refs = OrderedDict()
        self.lock = threading.Lock()
        self.secret = secrets.token_bytes(32)

    def _root(self, key):
        task, _ = self.library.detail(key)
        root = self.spaces[task["project"]].directory()
        if task.get("cwd") not in (str(root), str(self.library.home)):
            raise ValueError(UNAVAILABLE)
        return root

    def describe(self, key, text):
        if not self.spaces or not key or not text or "![" not in text or len(text) > 160000:
            return []
        try:
            root = self._root(key)
        except (KeyError, ValueError, OSError):
            return []
        found = {}
        for match in itertools.islice(_IMAGE.finditer(text), 20):
            source = match[1]
            if source in found:
                continue
            try:
                record = (key, root, source, _local(root, source))
            except (ValueError, OSError, OverflowError):
                continue
            ref = hashlib.blake2s(repr(record).encode(), key=self.secret, digest_size=16).hexdigest()
            with self.lock:
                self.refs[ref] = record
                self.refs.move_to_end(ref)
                if len(self.refs) > MAX_REFS:
                    self.refs.popitem(last=False)
            found[source] = {"id": ref, "source": source}
            if len(found) == 4:
                break
        return list(found.values())

    def annotate(self, result, key=None):
        # Only message copies freshly produced by history() or Transcript.export().
        left = 8
        for row in reversed(result.get("messages", [])):
            if row.get("role") == "assistant" and not row.get("streaming") and "![" in row.get("text", ""):
                figures = self.describe(key or result.get("key"), row["text"])[:left]
                if figures:
                    row["figures"] = figures
                    left -= len(figures)
                if not left:
                    break
        return result

    def read(self, ref):
        try:
            if isinstance(ref, str) and re.fullmatch("[0-9a-f]{32}", ref):
                with self.lock:
                    key, root, source, identity = self.refs[ref]
                if self._root(key) == root:
                    return _local(root, source, identity)
        except (KeyError, ValueError, OSError, OverflowError):
            pass
        raise ValueError(UNAVAILABLE)
