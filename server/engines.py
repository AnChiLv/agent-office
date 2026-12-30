"""Translate a fixed set of choices into per-invocation CLI arguments.

No shell, untrusted environment, general-purpose argument list or user-supplied
path. Prompts go through a private stdin descriptor, never on the command line.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
import time

from .library import plain
from .workspaces import account

SLUG = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}\Z")
UUID = re.compile(r"[\da-fA-F]{8}(?:-[\da-fA-F]{4}){3}-[\da-fA-F]{12}\Z", re.ASCII)
LEVELS = ("none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent")
SOURCES = {"codex": "Codex", "gemini": "Antigravity"}


def environment(home):
    allowed = {"http_proxy", "https_proxy", "no_proxy", "all_proxy", "ssl_cert_file",
               "ssl_cert_dir", "requests_ca_bundle", "xdg_runtime_dir", "dbus_session_bus_address"}
    env = {k: v for k, v in os.environ.items() if k.lower() in allowed}
    paths = [home / ".local/bin", home / ".gemini/bin", "/usr/local/bin", "/usr/bin", "/bin", "/snap/bin"]
    env.update(HOME=str(home), USER=account(), LOGNAME=account(),
               PATH=os.pathsep.join(map(str, paths)), LANG="C.UTF-8",
               CI="1", NO_COLOR="1", TERM="dumb", GIT_TERMINAL_PROMPT="0",
               CUDA_VISIBLE_DEVICES="", NVIDIA_VISIBLE_DEVICES="void")
    return env


def local_binary(home, provider):
    path = shutil.which("codex" if provider == "codex" else "agy", path=environment(home)["PATH"])
    if path:
        p = Path(path).resolve()
        st = p.stat()
        if st.st_uid in (0, os.getuid()) and not st.st_mode & 0o002 and p.is_file():
            return path
    return None


def codex_models(home):
    """Only export public model labels and capabilities, never the cache itself."""
    path = home / ".codex/models_cache.json"
    items = []
    try:
        if (not path.is_file() or path.resolve() != path or path.stat().st_uid != os.getuid()
                or path.stat().st_size > 32 * 1024 * 1024):
            return items
        for row in json.loads(path.read_text("utf8"))["models"]:
            slug = row.get("slug")
            if row.get("visibility", "list") != "list" or not SLUG.fullmatch(slug or ""):
                continue
            levels = [e["effort"] for e in row.get("supported_reasoning_levels", [])
                      if isinstance(e, dict) and e.get("effort") in LEVELS]
            default = row.get("default_reasoning_level")
            tiers = {x.get("id") for x in row.get("service_tiers", []) if isinstance(x, dict)}
            tiers.update(row.get("additional_speed_tiers", []))
            speeds = ["default"]
            if tiers.intersection(("fast", "priority")):
                speeds.append("fast")
            if "ultrafast" in tiers:
                speeds.append("ultrafast")
            items.append(dict(id=slug, name=plain(row.get("display_name"), 80) or slug,
                              images="image" in (row.get("input_modalities") or []),
                              efforts=levels, defaultEffort=default if default in levels else "",
                              speeds=speeds))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError):
        pass
    return items


def agy_models(lines):
    # The CLI lists separate slugs per effort. Expose one family and map back
    # to the exact advertised slug at dispatch.
    families = {}
    for row in lines.splitlines():
        fields = row.strip().split(maxsplit=1)
        if len(fields) != 2 or not SLUG.fullmatch(fields[0]) or not fields[0].startswith("gemini-"):
            continue
        slug, name = fields
        stem, _, effort = slug.rpartition("-")
        adjustable = effort in LEVELS[:7]
        key = stem if adjustable else slug
        name = re.sub(r"\s*\((?:none|low|medium|high|xhigh|max)\)\s*$", "", name, flags=re.I)
        entry = families.setdefault(key, dict(id=key, name=plain(name, 80) or key, efforts=[],
                                               defaultEffort="", speeds=["default"], variants={}))
        if adjustable and effort not in entry["efforts"]:
            entry["efforts"].append(effort)
            entry["variants"][effort] = slug
    for entry in families.values():
        levels = entry["efforts"]
        levels.sort(key=LEVELS.index)
        if levels:
            entry["defaultEffort"] = "medium" if "medium" in levels else levels[0]
    return list(families.values())


class Catalog:
    def __init__(self, home):
        self.home = home
        self.lock = threading.Lock()
        self.items = {}
        self.checked = 0.0

    def _probe(self, argv):
        return subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, timeout=5,
                              env=environment(self.home), cwd=self.home, close_fds=True,
                              text=True, encoding="utf8", errors="replace", shell=False)

    def _engine(self, provider):
        codex = provider == "codex"
        models = codex_models(self.home) if codex else []
        result = dict(provider=provider, name="Codex" if codex else "Gemini · Antigravity", interactive=False,
                      models=models, ready=False, reason="", login="")
        executable = local_binary(self.home, provider)
        if not executable:
            result["reason"] = "未安装 Codex CLI" if codex else "未安装 Antigravity CLI"
        else:
            try:
                check = self._probe([executable, "login", "status" if codex else "--status"])
                if check.returncode:
                    command = "codex login" if codex else "agy login --no-browser"
                    if not codex and Path(executable) == self.home / ".gemini/bin/agy":
                        command = "~/.gemini/bin/" + command
                    result.update(reason="请在服务器终端运行 " + command, login=command)
                else:
                    result["ready"] = True
                    if codex:
                        # Older exec clients still work in next-turn mode. Never
                        # retry a failed live launch as a second model request.
                        version = self._probe([executable, "--version"]).stdout
                        found = re.search(r"codex-cli (\d+)\.(\d+)\.", version)
                        result["interactive"] = bool(found and tuple(map(int, found.groups())) >= (0, 179))
                    else:
                        models.extend(agy_models(self._probe([executable, "--no-server", "models"]).stdout))
            except (OSError, subprocess.TimeoutExpired):
                if not result["ready"]:
                    result["reason"] = "命令行暂未响应，请稍后重新检测"
        if not models:
            models.append(dict(id="", name="CLI 默认模型", efforts=[] if codex else ["", "low", "medium", "high"],
                               defaultEffort="", speeds=["default"]))
        return result

    def get(self, force=False):
        with self.lock:
            if not self.items or time.monotonic() - self.checked > (2 if force else 45):
                self.items = {name: self._engine(name) for name in SOURCES}
                self.checked = time.monotonic()
            return self.items


def command(home, directory, engine, options, prompt, resume="", images=()):
    p = engine["provider"]
    if not engine["ready"]:
        raise ValueError(engine["reason"] or "请先登录客户端")
    exe = local_binary(home, p)
    if not exe:
        raise ValueError("本机未找到已配置的客户端")
    model = next((m for m in engine["models"] if m["id"] == options["model"]), None)
    effort, speed, access = (options[k] for k in ("effort", "speed", "access"))
    # Only the app-server supports overriding speed on resumed threads.
    inherited = bool(resume and p == "codex")
    live = p == "codex" and engine.get("interactive") is True
    if images and not (live and model and model.get("images")):
        raise ValueError("当前模型或客户端不支持网页附图，请移除图片或改用支持看图的 Codex 模型")
    tiers = (["inherit"] if inherited else []) + (model["speeds"] if model and (live or not inherited) else [])
    if (not model or effort not in (model["efforts"] or [""])
            or speed not in tiers
            or access not in ("read-only", "workspace-write")):
        raise ValueError("所选模型、推理强度、速度或权限不可用，请重新选择")
    if resume and not UUID.fullmatch(resume):
        raise ValueError("当前会话不支持在网页中继续")
    if live:
        from .codex_live import prepare
        return prepare(exe, directory, options, prompt, resume, images)
    if p == "codex":
        argv = [exe, "exec", "--json", "--ignore-user-config", "--skip-git-repo-check",
                "--sandbox", access, "-C", str(directory),
                "-c", 'approval_policy="never"', "-c", "analytics.enabled=false",
                "-c", "sandbox_workspace_write.exclude_slash_tmp=true",
                "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true",
                "-c", "sandbox_workspace_write.network_access=false"]
        if not inherited:
            argv += ["-c", "service_tier="+json.dumps(speed)]
        if model["id"]:
            argv += ["-m", model["id"]]
        if effort:
            argv += ["-c", "model_reasoning_effort="+json.dumps(effort)]
        if resume:
            argv += ["resume", resume]
        return [*argv, "-"], prompt.encode()
    if p != "gemini":
        raise ValueError("请选择可用客户端")
    deny = ["command(*)", "mcp(*)", "execute_url(*)"]
    if access == "read-only":
        deny.append("write_file(*)")
    argv = [exe, "--no-server", "--sandbox", "--disable-slash-commands",
            "--settings", json.dumps({"permissions": {"deny": deny}}),
            "--mode", "accept-edits" if access == "workspace-write" else "plan",
            "--input-format", "stream-json", "--output-format", "stream-json"]
    if model["id"]:
        argv += ["--model", model.get("variants", {}).get(effort, model["id"])]
    if effort:
        argv += ["--effort", effort]
    if resume:
        argv += ["--conversation", resume]
    line = json.dumps({"event": "user", "message": {"content": prompt}}, ensure_ascii=False)
    return argv, (line + "\n").encode()
