"""Questions and briefings over a snapshot of an existing public conversation.

A side request gets its own temporary working directory, process group, timeout,
and capacity. It never resumes a thread or acquires a main job's writer or queue.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import threading
import time

from . import engines
from .controls import Conflict, RUN_ID, stamp
from .events import Transcript, lines
from .history import briefing_history
from .public_text import clean_text

TASK = re.compile(r"(codex|gemini)-[a-f0-9]{24}\Z")
MAX_RUNNING = 3
RETAIN = 64
TIMEOUT = 300
BASE = {"nonce", "action", "subject"}
START = BASE | {"id", "kind", "question", "parent", "provider", "model", "effort", "speed", "project"}


def _command(home, directory, engine, options, prompt):
    # The normal exec adapter validates all model choices. Do not route a side
    # question into app-server, even when a writable web turn is available.
    argv, data = engines.command(home, directory, {**engine, "interactive": False},
                                {**options, "access": "read-only"}, prompt)
    if options["provider"] == "codex":
        flags = ["--ephemeral", "-c", 'web_search="disabled"', "-c", "mcp_servers={}",
                 "-c", "notify=[]", "-c", "project_doc_max_bytes=0"]
        for name in ("hooks", "apps", "plugins", "shell_tool", "unified_exec",
                     "image_generation", "multi_agent", "multi_agent_v2", "memories"):
            flags += ["-c", f"features.{name}=false"]
        argv[-1:-1] = flags
    else:
        i = argv.index("--settings") + 1
        settings = json.loads(argv[i])
        settings["permissions"]["deny"].extend(["read_file(*)", "list_directory(*)", "search(*)"])
        argv[i] = json.dumps(settings)
    return argv, data


@dataclass
class Entry:
    result: dict
    signature: str
    aliases: set
    project: str
    process: object = None
    worker: object = None
    reason: str = ""
    # Serialize signals and reaping. Only the worker reaps its private child.
    gate: object = field(default_factory=threading.Lock)

    def interrupt(self, reason):
        with self.gate:
            if not self.reason:
                self.reason = reason
            if self.process and self.process.returncode is None:
                try:
                    os.killpg(self.process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass


class SideRoom:
    def __init__(self, hub):
        self.hub = hub
        self.lock = threading.RLock()
        self.entries = {}
        self.closed = False

    def activity(self):
        """Return badges only. The dashboard never contains side answers."""
        with self.lock:
            return [dict(id=e.result["id"], subjects=sorted(e.aliases),
                         status=e.result["status"], endedAt=e.result["endedAt"])
                    for e in self.entries.values()]

    def _resolve(self, subject, content):
        # A new web run may have no indexed session yet. Its private run ID and
        # its later session key must point at the same side discussion.
        if not (TASK.fullmatch(subject) or RUN_ID.fullmatch(subject)):
            raise ValueError("请选择已有对话")
        aliases = {subject}
        current = None
        with self.hub.lock:
            jobs = list(self.hub.jobs.values())
            direct = self.hub.jobs.get(subject)
            if direct:
                linked = direct.info()["key"]
                if linked:
                    aliases.add(linked)
            for job in reversed(jobs):
                if job is direct or job.info()["key"] in aliases:
                    aliases.add(job.id)
                    if content and (job is direct or not direct and job.status == "running"):
                        current = job.info(0)
        if not content:
            return aliases, None, None
        snap = self.hub.library.snapshot(force=True)
        task = next((t for t in snap["tasks"] if t["key"] in aliases), None)
        if not task and not current:
            raise Conflict("原对话已不可用，请重新打开。")
        if current and task and task["provider"] != current["provider"]:
            raise Conflict("原对话已经变化，请重新打开。")
        return aliases, (task, current), snap

    def _visible(self, aliases):
        return [e for e in self.entries.values() if aliases.intersection(e.aliases)]

    def _response(self, subject, aliases):
        rows = self._visible(aliases)
        for e in rows:
            e.aliases.update(aliases)
        return dict(subject=subject, entries=[e.result.copy() for e in rows[-16:]])

    def _context(self, body, source, snap, prior):
        from .side_context import build_prompt
        task, current = source
        page = briefing_history(self.hub.library.home, task) if task else {}
        messages = list(page.get("messages", []))
        partial = bool(page.get("partial") or page.get("cursor"))
        if task:
            task = task.copy()
        else:
            task = {k: current.get(k) for k in ("key", "project", "title", "provider", "status", "model")}
            task.update(parent=current.get("questionFor") or None, updatedAt=current.get("startedAt"),
                        branchKind="question" if current.get("questionFor") else "main")
        phase, plan = "", []
        if current and not current.get("deferred"):
            live = current.get("messages") or []
            if live and (current["status"] == "running" or not messages):
                # A resumed web run echoes its user prompt and messages in the
                # local history. Replace only that suffix, never the prior turn.
                first = live[0]
                start = current["startedAt"]
                split = next((i for i, m in enumerate(messages) if m["role"] == first["role"]
                              and m["text"] == first["text"] and (m.get("at") or 0) >= start - 1), None)
                if split is not None:
                    messages = messages[:split]
                messages.extend(live)
            task["status"] = current["status"]
            phase = current.get("phase", "")
            plan = (current.get("control") or {}).get("plan", [])
            partial |= bool(current.get("partial"))
        if not messages and task.get("hasReply"):
            try:
                _, reply = self.hub.library.detail(task["key"])
                if reply:
                    messages.append(dict(role="assistant", kind="answer", text=reply))
            except KeyError:
                pass
            partial = True
        tasks = snap["tasks"]
        if current and task["key"]:
            tasks = [t for t in tasks if t["key"] != task["key"]] + [task]
        partial |= any(not s.get("ok") for p, s in snap.get("sources", {}).items()
                       if p == task["provider"] or body["kind"] == "project")
        evidence = {}
        prompt = build_prompt(kind=body["kind"], question=body["question"], task=task,
                              messages=messages, tasks=tasks, prior=prior, phase=phase, plan=plan,
                              partial=partial, evidence=evidence)
        return prompt, evidence

    def _prior(self, parent, aliases, project, provider):
        prior = []
        for _ in range(4):
            if not parent:
                break
            e = self.entries.get(parent)
            if not e and prior:
                break
            if (not e or not aliases.intersection(e.aliases) or e.project != project
                    or e.result["provider"] != provider or e.result["status"] != "done"):
                raise Conflict("这条回答已失效或模型角色已切换，请开始新话题。")
            prior.append({key: e.result[key] for key in ("kind", "question", "answer")})
            parent = e.result["parent"]
        return prior[::-1]

    def request(self, body):
        self.hub.check(body.get("nonce"))
        if not all(type(v) is str for v in body.values()):
            raise ValueError("请检查旁问参数")
        action = body.get("action")
        required = {"start": START, "list": BASE, "stop": BASE | {"id"}}.get(action)
        if set(body) != required:
            raise ValueError("旁问参数不完整或包含未知选项")
        subject = body["subject"]
        rid = body.get("id", "")
        if action != "list" and not RUN_ID.fullmatch(rid):
            raise ValueError("无效的请求编号")
        if action != "start":
            aliases, _, _ = self._resolve(subject, False)
            with self.lock:
                if action == "stop":
                    entry = self.entries.get(rid)
                    if not entry or not aliases.intersection(entry.aliases):
                        raise Conflict("没有找到这条旁问")
                    if entry.result["status"] == "running":
                        entry.interrupt("cancel")
                return self._response(subject, aliases)

        kind = body["kind"]
        if kind not in ("btw", "task", "project"):
            raise ValueError("请选择旁问或汇报范围")
        question = clean_text(body["question"], user=True).strip()
        if (len(body["question"]) > 4000 or (not question and kind == "btw")
                or body["parent"] and not RUN_ID.fullmatch(body["parent"])):
            raise ValueError("请输入不超过 4000 字的问题")
        if any(len(v) > 150 for k, v in body.items() if k != "question"):
            raise ValueError("选项过长")
        body = {**body, "question": question}
        signature = stamp(body)
        aliases, source, snap = self._resolve(subject, True)
        project = (source[0] or source[1])["project"]
        if body["project"] != project:
            raise Conflict("原对话的项目已变化，请重新打开再提问。")
        options = {key: body[key] for key in ("provider", "model", "effort", "speed")}
        engine = self.hub.catalog.get().get(options["provider"])
        if not engine:
            raise ValueError("请选择可用的模型角色")
        # Validate using the same catalogue the main composer uses. This
        # constructs arguments only and never starts a client.
        _command(self.hub.library.home, Path("/"), engine, options, "")
        with self.lock:
            if self.closed:
                raise Conflict("服务正在关闭")
            prior = self._prior(body["parent"], aliases, project, options["provider"])
            known = self.entries.get(rid)
            if known:
                if known.signature != signature:
                    raise Conflict("这次请求已经提交，请核对旁问记录。")
                return self._response(subject, aliases)
            running = [e for e in self.entries.values() if e.result["status"] == "running"]
            if any(aliases.intersection(e.aliases) for e in running):
                raise Conflict("这条对话的旁问仍在回答，请等它答完或只停止旁问。")
            if len(running) >= MAX_RUNNING:
                raise Conflict("已有多条旁问在回答，请稍后再试。")
            row = dict(id=rid, kind=kind, question=question, parent=body["parent"], **options,
                       status="running", answer="", error="", tokens=None,
                       startedAt=int(time.time()), endedAt=None, partial=False)
            entry = Entry(row, signature, aliases.copy(), project)
            entry.worker = threading.Thread(target=self._worker,
                                            args=(entry, body, source, snap, prior, engine, options), daemon=True)
            self.entries[rid] = entry
            try:
                entry.worker.start()
            except RuntimeError:
                del self.entries[rid]
                raise Conflict("暂时无法开始旁问，请稍后重试。") from None
            if len(self.entries) > RETAIN:
                old = next(k for k, e in self.entries.items() if e.result["status"] != "running")
                del self.entries[old]
            return self._response(subject, aliases)

    def _worker(self, entry, body, source, snap, prior, engine, options):
        result = dict(status="error", error="旁问暂时无法完成。可重新检测客户端或查看本地汇报。")
        timer = threading.Timer(TIMEOUT, entry.interrupt, args=("timeout",))
        timer.daemon = True
        timer.start()
        try:
            prompt, evidence = self._context(body, source, snap, prior)
            with self.lock:
                entry.result.update(partial=evidence["partial"], evidence=evidence["items"],
                                    counts=evidence.get("counts"))
            output = self._execute(entry, engine, options, prompt)
            if output:
                result = output
        except (ValueError, OSError, RuntimeError, UnicodeError, KeyError, TypeError):
            # Never forward raw diagnostics, arguments, context or credentials.
            pass
        finally:
            timer.cancel()
            with self.lock:
                if entry.reason == "cancel":
                    result = dict(status="paused", error="已停止这条旁问，主任务不受影响。")
                elif entry.reason == "timeout":
                    result = dict(status="error", error="旁问等待超时，主任务仍按原计划进行。")
                entry.result.update(result, endedAt=int(time.time()))

    def _execute(self, entry, engine, options, prompt):
        home = self.hub.library.home
        transcript = Transcript(options["provider"], "", None)
        with tempfile.TemporaryDirectory(prefix="office-side-") as tmp, tempfile.TemporaryFile() as stdin:
            argv, data = _command(home, Path(tmp), engine, options, prompt)
            stdin.write(data)
            stdin.seek(0)
            with entry.gate:
                if entry.reason:
                    return
                process = entry.process = subprocess.Popen(
                    argv, env=engines.environment(home), cwd=tmp, stdin=stdin, stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True, shell=False, umask=0o077)
            try:
                for event in lines(process.stdout):
                    transcript.consume(event)
                    if transcript.partial:
                        break
                while True:
                    with entry.gate:
                        if transcript.partial and process.returncode is None:
                            process.kill()
                        code = process.poll()
                    if code is not None:
                        break
                    time.sleep(0.04)
            finally:
                process.stdout.close()
                with entry.gate:
                    if process.poll() is None:
                        process.kill()
                    process.wait()
                    entry.process = None
        if not code and transcript.finished and transcript.answered() and not transcript.failed:
            answer = next((m["text"] for m in reversed(transcript.messages) if m["kind"] == "answer"), "")
            if answer and len(answer) <= 64000:
                return dict(status="done", error="", answer=answer, tokens=transcript.tokens)
        if transcript.problem:
            return dict(status="error", error=transcript.problem)

    def close(self):
        with self.lock:
            self.closed = True
            running = [e for e in self.entries.values() if e.result["status"] == "running"]
            for e in running:
                e.interrupt("cancel")
        for e in running:
            e.worker.join(timeout=2)
