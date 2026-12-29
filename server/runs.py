"""One user's finite set of web-launched processes, separate from external tasks."""
from __future__ import annotations

from dataclasses import asdict
import hmac
import logging
import os
import re
import secrets
import signal
import subprocess
import tempfile
import threading
import time

from . import engines, workspaces
from .events import Transcript, lines, error_detail
from .library import plain

LOG = logging.getLogger("agent-office")
RUN_ID = re.compile(r"[a-f0-9]{32}\Z")
CHOICES = ("provider", "project", "model", "effort", "speed", "access")
MAX_JOBS = 3
STOP_SIGNALS = ((4, signal.SIGTERM), (9, signal.SIGKILL))


class Conflict(ValueError):
    pass


class Job:
    def __init__(self, run_id, options, key, prompt):
        self.id = run_id
        self.options = options
        self.start = int(time.time())
        self.end = None
        self.key = key
        self.transcript = Transcript(options["provider"], key, prompt)
        self.title = plain(prompt, 56)
        self.status = "running"
        self.error = ""
        self.process = None
        self.worker = None
        self.stopping = False
        self.revision = 1
        self.lock = threading.RLock()

    def info(self, revision=None):
        with self.lock:
            t = self.transcript
            result = dict(id=self.id, **self.options, key=t.task, parentKey=self.key, title=self.title,
                          startedAt=self.start, endedAt=self.end, status=self.status, stopping=self.stopping,
                          tokens=t.tokens, error=self.error, notice=t.notice, revision=self.revision,
                          partial=t.partial)
            if revision is not None and revision != self.revision:
                result["messages"] = t.export()
            return result

    def signal_group(self, sig):
        # Only the group leader we created. No client-controlled PIDs.
        with self.lock:
            child = self.process
            # Do not reap here. A grandchild may still hold the pipes after
            # its leader exits. The worker owns all waits and clears this
            # reference under the same lock before the PID can be reused.
            if child and child.returncode is None:
                try:
                    os.killpg(child.pid, sig)
                except ProcessLookupError:
                    pass

    def stop(self):
        with self.lock:
            if self.status != "running" or self.stopping:
                return
            self.stopping = True
            self.revision += 1
            self.signal_group(signal.SIGINT)
            for delay, sig in STOP_SIGNALS:
                action = threading.Timer(delay, self.signal_group, (sig,))
                action.daemon = True
                action.start()


class RunHub:
    def __init__(self, library):
        self.library = library
        self.catalog = engines.Catalog(library.home)
        self.nonce = secrets.token_urlsafe(32)
        self.lock = threading.RLock()
        self.jobs = {}
        self.closed = False
        self.bad_config = False
        try:
            self.spaces = workspaces.load(library.state_dir)
        except (TypeError, ValueError, KeyError, OSError):
            self.bad_config = True
            self.spaces = {}
            LOG.warning("Invalid workspace configuration; task input is disabled.")

    def snapshot(self, snapshot):
        with self.lock:
            jobs = [job.info() for job in reversed(self.jobs.values())]
        return {**snapshot, "canCompose": bool(self.spaces), "badWorkspaceConfig": self.bad_config,
                "layout": workspaces.layout(self.spaces), "runs": jobs}

    def capabilities(self, refresh=False):
        engine_list = self.catalog.get(refresh)
        spaces = []
        for w in self.spaces.values():
            error = ""
            try:
                w.directory()
            except ValueError as exc:
                error = str(exc)
            spaces.append(dict(**asdict(w), error=error))
        return {"account": workspaces.account(), "nonce": self.nonce, "engines": engine_list,
                "workspaces": spaces, "limit": MAX_JOBS}

    def _resume(self, key, options, directory):
        if not key:
            return ""
        self.library.invalidate()
        snapshot = self.library.snapshot(force=True)
        t = next((t for t in snapshot["tasks"] if t["key"] == key), None)
        provider = options["provider"]
        if (not t or t["branchKind"] != "main" or t["parent"] or t["archived"]
                or t["project"] != options["project"] or t["provider"] != provider
                or t["source"] != engines.SOURCES[provider] or not engines.UUID.fullmatch(t["id"])):
            raise ValueError("只能继续同一项目、同一客户端的未归档主会话")
        if t.get("cwd") not in ("", str(self.library.home), str(directory)):
            raise ValueError("会话原始工作目录与登记目录不符，请核对后新建任务")
        if provider == "gemini" and options["access"] == "workspace-write" and t.get("cwd") != str(directory):
            raise ValueError("无法确认原会话目录，请使用规划模式或在登记目录中新建任务")
        if not snapshot["sources"].get(provider, {}).get("ok"):
            raise Conflict("暂时无法核实会话状态")
        if t["status"] not in ("done", "paused", "error"):
            raise Conflict("原会话进行中、等待确认或状态未知，请在原客户端处理")
        return t["id"]

    def submit(self, body):
        required = {"id", "nonce", "key", "prompt", *CHOICES}
        if set(body) != required or not all(type(v) is str for v in body.values()):
            raise ValueError("提交内容不完整或包含未知参数")
        self.check(body["nonce"])
        run_id = body["id"]
        if not RUN_ID.fullmatch(run_id):
            raise ValueError("无效的请求编号")
        with self.lock:
            if self.closed:
                raise Conflict("服务准备停止，请重新打开网页")
            if run_id in self.jobs:
                return self.jobs[run_id].info(0)
        prompt = body["prompt"]
        if not prompt.strip() or len(prompt) > 32000 or "\x00" in prompt:
            raise ValueError("请输入 1 到 32,000 字的任务")
        try:
            prompt.encode("utf8")
        except UnicodeError:
            raise ValueError("输入包含无效字符") from None
        options = {k: body[k] for k in CHOICES}
        workspace = self.spaces.get(options["project"])
        if not workspace:
            raise ValueError("项目尚未在当前账户登记")
        if options["access"] == "workspace-write" and not workspace.writable:
            raise ValueError("此工作区未允许文件编辑")
        directory = workspace.directory()
        engine = self.catalog.get().get(options["provider"])
        if not engine:
            raise ValueError("请选择可用的客户端")
        key = body["key"]
        resume = self._resume(key, options, directory)
        cmd, data = engines.command(self.library.home, directory, engine, options, prompt, resume)
        with self.lock:
            if self.closed:
                raise Conflict("服务准备停止，请重新打开网页")
            if run_id in self.jobs:
                return self.jobs[run_id].info(0)
            current = [r.info() for r in self.jobs.values() if r.status == "running"]
            if len(current) >= MAX_JOBS:
                raise Conflict("当前网页已有多项任务运行，请稍后再试")
            if key and any(r["key"] == key for r in current):
                raise Conflict("这条会话正在运行，请等待回复")
            if any(r["project"] == workspace.project and r["access"] == options["access"] == "workspace-write"
                   for r in current):
                raise Conflict("此项目已有网页任务正在编辑文件，请等它结束或使用只读模式")
            while len(self.jobs) >= 20:
                old = next(k for k, j in self.jobs.items() if j.status != "running")
                self.jobs.pop(old)
            job = Job(run_id, options, key, prompt)
            self.jobs[run_id] = job
            job.worker = threading.Thread(target=self._worker, args=(job, workspace, cmd, data), daemon=True)
            job.worker.start()
            return job.info(0)

    def close(self):
        """Stop this service's own web processes on exit, including foreground mode."""
        with self.lock:
            self.closed = True
            jobs = list(self.jobs.values())
        for job in jobs:
            job.stop()
        end = time.monotonic() + STOP_SIGNALS[-1][0] + 2
        for job in jobs:
            job.worker.join(timeout=max(0, end - time.monotonic()))

    def check(self, nonce):
        if not (self.spaces and isinstance(nonce, str) and nonce.isascii()
                and hmac.compare_digest(nonce, self.nonce)):
            raise PermissionError

    def get(self, run_id, revision=0, *, stop=False):
        if not isinstance(run_id, str) or type(revision) is not int or not RUN_ID.fullmatch(run_id):
            raise ValueError("无效的任务请求")
        with self.lock:
            job = self.jobs[run_id]
        if stop:
            job.stop()
        return job.info(revision)

    def _worker(self, job, workspace, cmd, data):
        errors = bytearray()
        code = None
        t = job.transcript
        try:
            # Unlinked private input file avoids a pipe deadlock for long prompts.
            # The program inherits it only as stdin. No prompt in argv or logs.
            with tempfile.TemporaryFile(dir=self.library.state_dir) as source, job.lock:
                if job.stopping:
                    return
                source.write(data)
                source.seek(0)
                del data
                child = subprocess.Popen(cmd, cwd=workspace.directory(), env=engines.environment(self.library.home),
                                         stdin=source, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                         start_new_session=True, shell=False, close_fds=True, umask=0o077)
                job.process = child

            def drain():
                with child.stderr as stream:
                    while chunk := stream.read(8192):
                        if len(errors) < 16384:
                            errors.extend(chunk)

            reader = threading.Thread(target=drain, daemon=True)
            reader.start()
            with child.stdout as stream:
                for event in lines(stream):
                    with job.lock:
                        previous = t.task
                        t.consume(event)
                        job.revision += 1
                    if not previous and t.task:
                        self.library.remember_project(t.task, workspace.project)
            while True:
                with job.lock:
                    code = child.poll()
                    if code is not None:
                        job.process = None
                        break
                time.sleep(.05)
            reader.join(timeout=1)
        except Exception as exc:
            LOG.warning("Task failed (%s)", type(exc).__name__)
            job.signal_group(signal.SIGKILL)
            if job.process:
                with job.lock:
                    job.process.wait()
                    job.process = None
        finally:
            with job.lock:
                job.process = None
                if job.stopping:
                    job.status = "paused"
                elif code == 0 and t.finished and not t.failed:
                    job.status = "done" if t.answered() else "unknown"
                    if not t.answered():
                        job.error = "客户端已结束，但没有记录到最终答复。请核对完整对话。"
                else:
                    job.status = "error"
                    job.error = (t.problem or error_detail(errors.decode(errors="replace")) or
                                 "客户端没有返回完成信号，请检查登录、工作目录与本机 CLI。")
                job.end = int(time.time())
                job.revision += 1
            self.library.invalidate()
