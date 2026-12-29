"""Names for explicit project references. No file contents or recursive indexing."""
from __future__ import annotations

import os
import stat

from .public_text import clean_text

LIST_LIMIT = 80
SCAN_LIMIT = 8192
MAX_DEPTH = 24
EXCLUDED = frozenset(("node_modules", "__pycache__", "auth.json", "credentials.json", "credentials",
                      "secrets", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa", "token.json", "tokens.json",
                      "kubeconfig", "keyring", "netrc", "venv"))
PRIVATE_SUFFIX = (".pem", ".p12", ".key", ".pfx", ".jks", ".kdbx", ".keystore", ".env", ".sqlite", ".sqlite3")
FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_NONBLOCK


def usable(name):
    if (not name or name.startswith(".") or name != name.strip() or any(c in name for c in "/\\\x60\n\r\t")
            or name.casefold() in EXCLUDED or name.casefold().endswith(PRIVATE_SUFFIX)):
        return False
    return clean_text(name) == name


def owned_directory(fd):
    st = os.fstat(fd)
    return (stat.S_ISDIR(st.st_mode) and st.st_uid == os.geteuid()
            and not st.st_mode & stat.S_IWOTH and os.access(".", os.R_OK | os.X_OK, dir_fd=fd))


def item(fd, name, depth):
    if not usable(name):
        return None
    try:
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
        if info.st_uid != os.geteuid():
            return None
        directory = stat.S_ISDIR(info.st_mode)
        if directory:
            if depth >= MAX_DEPTH or info.st_mode & stat.S_IWOTH:
                return None
        elif not stat.S_ISREG(info.st_mode):
            return None
        if not os.access(name, os.R_OK | (os.X_OK if directory else 0), dir_fd=fd, follow_symlinks=False):
            return None
        return dict(name=name, folder=directory)
    except OSError:
        return None


def list_names(spaces, request):
    if (set(request) != {"nonce", "project", "folder", "query"}
            or not all(isinstance(v, str) for v in request.values())):
        raise ValueError("只接受项目、相对目录和文件名")
    workspace = spaces.get(request["project"])
    if not workspace:
        raise ValueError("请选择已登记的项目")
    folder, query = request["folder"], request["query"]
    parts = folder.split("/") if folder else []
    if (len(parts) > MAX_DEPTH or len(folder) > 1024 or len(query) > 255 or "/" in query
            or "\\" in query or "\x00" in query or not all(usable(p) for p in parts)):
        raise ValueError("请使用项目内的普通目录和文件名")
    rows = []
    more = False
    search = query.casefold()
    fd = None
    try:
        # Pin each directory while descending. No shell, glob or git process.
        fd = os.open(workspace.directory(), FLAGS)
        if not owned_directory(fd):
            raise ValueError("当前目录无法读取")
        for part in parts:
            parent, fd = fd, os.open(part, FLAGS, dir_fd=fd)
            os.close(parent)
            if not owned_directory(fd):
                raise ValueError("只允许浏览本人拥有的项目目录")
        # Exact lookups also work in directories with many photos.
        exact = item(fd, query, len(parts))
        if exact:
            rows.append(exact)
        with os.scandir(fd) as stream:
            for index, entry in enumerate(stream):
                if index >= SCAN_LIMIT:
                    more = True
                    break
                if entry.name == query or search not in entry.name.casefold():
                    continue
                row = item(fd, entry.name, len(parts))
                if not row:
                    continue
                if len(rows) == LIST_LIMIT:
                    more = True
                    break
                rows.append(row)
    except (OSError, UnicodeError):
        raise ValueError("目录不可用，请返回上一级，或检查项目权限。") from None
    finally:
        if fd is not None:
            os.close(fd)
    rows.sort(key=lambda r: (r["name"] != query, not r["folder"], r["name"].casefold(), r["name"]))
    return {"folder": folder, "items": rows, "more": more}
