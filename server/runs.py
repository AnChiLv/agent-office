"""One user's finite set of web-launched processes, separate from external tasks."""
from __future__ import annotations

from dataclasses import asdict
import fcntl
import hmac
import logging
import os
import secrets
import signal
import subprocess
import tempfile
import threading
import time

from . import deferred, engines, home_layout, workspaces
from .controls import (RUN_ID, Conflict, Uncertain, Outbox, Receipts, check_action, check_images, prompt_text, stamp,
                       CHOICES as TURN_OPTIONS)
from .events import Transcript, lines, error_detail
from .figures import Figures
from .library import plain
from .side import SideRoom

LOG = logging.getLogger("agent-office")
CHOICES = ("provider", "project", "model", "effort", "speed", "access")
MAX_JOBS = 3
MAX_RECENT = 20
STOP_SIGNALS = ((4, signal.SIGTERM), (9, signal.SIGKILL))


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
        self.round = 1
        self.turn = secrets.token_hex(16)
        self.client = self.question = None
        self.phase = "正在连接"
        self.plan = []
        self.files = set()
        self.changes = []
        self.change_chars = 0
        self.receipts = Receipts()
        self.outbox = Outbox()
        # A turn can finish immediately after a steer acknowledgement. Do not
        # let the worker start the queued entry before that receipt is applied.
        self.guidance = threading.Lock()
        self.submission = None
        self.supports_images = False
        self.writer = None
        self.dispatch = None
        self.delivery_unknown = False
        self.deferred = self.was_deferred = False
        self.wake = threading.Event()
        self.anchor = self.fork_from = self.question_for = ""
        self.session_lock = None

    def release_locks(self):
        self.release_idle_writer()
        if self.session_lock is not None:
            os.close(self.session_lock)
            self.session_lock = None

    def begin_dispatch(self, entry):
        """Keep the queue head in place until the client accepts this turn."""
        self.dispatch = entry
        self.delivery_unknown = False
        entry["delivery"] = "starting"
        self.outbox.clock += 1
        self.transcript.advance(None)

    def confirm_dispatch(self):
        # Called under job.lock. A starting entry cannot be moved or removed.
        if self.dispatch is not None:
            self.transcript.add("prompt", self.dispatch["prompt"])
            self.outbox.pop()
            self.dispatch = None
            self.delivery_unknown = False

    def pause_dispatch(self):
        if self.delivery_unknown:
            self.dispatch["delivery"] = "verify"
            note = "没有收到下一轮的确认。消息已保留，请核对完整对话，避免重复发送。"
        else:
            self.dispatch["delivery"] = ""
            note = "下一轮尚未发送，消息已保留在队首。"
        self.error = note + self.error
        self.outbox.clock += 1
        self.dispatch = None
        self.delivery_unknown = False

    def reclaimable(self):
        with self.lock:
            return self.status != "running" and not self.outbox.entries

    def release_idle_writer(self):
        if self.writer is None:
            return
        if self.status == "running" and (self.options["access"] == "workspace-write"
                                         or any(r["options"]["access"] == "workspace-write" for r in self.outbox.entries)):
            return
        os.close(self.writer)
        self.writer = None

    def accepting(self):
        if self.deferred:
            return self.status == "running" and not self.stopping and bool(self.outbox.entries)
        return (self.status == "running" and self.dispatch is None and self.process is not None
                and not self.stopping and not self.transcript.failed
                and not self.transcript.finished and not (self.client and self.client.terminal))

    def info(self, revision=None):
        with self.lock:
            t = self.transcript
            result = dict(id=self.id, **self.options, key=t.task, parentKey=self.key, title=self.title,
                          startedAt=self.start, endedAt=self.end, status=self.status, stopping=self.stopping,
                          tokens=t.tokens, error=self.error, notice=t.notice, revision=self.revision,
                          partial=t.partial, pendingCount=len(self.outbox.entries), round=self.round,
                          heldCount=sum(bool(v.get("held")) for v in self.outbox.entries),
                          checkDelivery=any(v.get("delivery") == "verify" for v in self.outbox.entries),
                          phase=self.phase, needsInput=bool(self.question),
                          deferred=self.deferred, questionFor=self.question_for)
            if revision is not None and revision != self.revision:
                result["messages"] = t.export()
                ready = self.accepting() and (not self.client or self.client.ready)
                result["control"] = dict(
                    subject=self.id, turn=self.turn, origin="web",
                    canSteer=bool(ready and self.client and not self.question),
                    canQueue=bool(ready and t.session_id and not self.question_for),
                    canAsk=bool(ready and self.deferred),
                    canGuide=bool(ready and self.client and t.session_id and not self.question and not self.question_for
                                  and not any(r.get("delivery") == "guiding" for r in self.outbox.entries)),
                    pending=self.outbox.public(), images=self.supports_images,
                    question=self.question, plan=self.plan, files=sorted(self.files), changeCount=len(self.changes))
            return result

    def terminate(self, child):
        with self.lock:
            if self.process is child:
                self.signal_group(signal.SIGKILL)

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
            if self.deferred:
                self.stopping = True
                self.wake.set()
                self.revision += 1
                return
            sent = self.client and self.client.interrupt()
            self.stopping = True
            self.phase = "正在停止"
            self.revision += 1
            signals = STOP_SIGNALS
            if sent:
                signals = ((1.5, signal.SIGINT), *signals)
            else:
                self.signal_group(signal.SIGINT)
            for delay, sig in signals:
                action = threading.Timer(delay, self.signal_group, (sig,))
                action.daemon = True
                action.start()


class RunHub:
    def __init__(self, library):
        self.library = library
        self.catalog = engines.Catalog(library.home)
        self.nonce = secrets.token_urlsafe(32)
        self.ide_receipts = Receipts()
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
        self.figures = Figures(library, self.spaces)
        self.side = SideRoom(self)

    def snapshot(self, snapshot):
        with self.lock:
            jobs = [job.info() for job in reversed(self.jobs.values())]
        return {**snapshot, "canCompose": bool(self.spaces), "badWorkspaceConfig": self.bad_config,
                "turnTools": True, "canReference": bool(self.spaces),
                "sideTools": bool(self.spaces), "sideRuns": self.side.activity(),
                "layout": workspaces.layout(self.spaces), "homeLayout": home_layout.snapshot(self.library.state_dir),
                "runs": jobs}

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
        question = bool(t and t.get("webQuestion") and t["parent"] and provider == "codex"
                        and t["branchKind"] == "question" and options["access"] == "read-only")
        if (not t or (not question and (t["branchKind"] != "main" or t["parent"])) or t["archived"]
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
        mode = body.get("mode")
        if mode in ("defer", "ask"):
            required.update(("mode", "turn"))
        if set(body) - {"images"} != required or not all(type(v) is str for k, v in body.items() if k != "images"):
            raise ValueError("提交内容不完整或包含未知参数")
        self.check(body["nonce"])
        images = check_images(body.get("images", []))
        if mode and images:
            raise ValueError("补到原对话和单独提问暂时只支持文字")
        signature = stamp(body)
        run_id = body["id"]
        if not RUN_ID.fullmatch(run_id):
            raise ValueError("无效的请求编号")
        with self.lock:
            if self.closed:
                raise Conflict("服务准备停止，请重新打开网页")
            if run_id in self.jobs:
                if self.jobs[run_id].submission != signature:
                    raise Conflict("请求编号已用于其他内容，请核对最近任务")
                return self.jobs[run_id].info(0)
        prompt = prompt_text(body["prompt"])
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
        question_for = ""
        if mode:
            source, proof = deferred.target(self, body, directory, engine)
            if mode == "ask":
                question_for, key, resume = key, "", ""
            else:
                resume = source["id"]
        else:
            resume = self._resume(key, options, directory)
            if resume:
                original = self.library.detail(key)[0]
                if original.get("webQuestion"):
                    if not engine.get("interactive") or options["access"] != "read-only":
                        raise ValueError("请以只读方式继续提问")
                    question_for = original["parent"]
        cmd, data = engines.command(self.library.home, directory, engine, options, prompt, resume, images)
        with self.lock:
            if self.closed:
                raise Conflict("服务准备停止，请重新打开网页")
            if run_id in self.jobs:
                if self.jobs[run_id].submission != signature:
                    raise Conflict("请求编号已用于其他内容，请核对最近任务")
                return self.jobs[run_id].info(0)
            current = [r.info() for r in self.jobs.values() if r.status == "running"]
            if len(current) >= MAX_JOBS:
                raise Conflict("当前网页已有多项任务运行，请稍后再试")
            if key and any(r["key"] == key for r in current):
                raise Conflict("这条会话正在运行，请等待回复")
            old = None
            if len(self.jobs) >= MAX_RECENT:
                old = next((k for k, j in self.jobs.items() if j.reclaimable()), None)
                if old is None:
                    raise Conflict("最近网页任务已满，请先处理暂停的待发送消息。")
            job = Job(run_id, options, key, None if mode == "defer" else prompt)
            job.question_for = question_for
            job.submission = signature
            job.supports_images = self._images(engine, options)
            if images and job.transcript.messages:
                job.transcript.messages[-1]["imageCount"] = len(images)
            job.transcript.session_id = resume
            if mode == "defer":
                job.title = "待补充 · " + plain(source["title"], 48)
                job.deferred = job.was_deferred = True
                job.phase = "等待原对话本轮结束"
                job.turn = proof.token
                job.outbox.apply(dict(action="enqueue", id=run_id, prompt=prompt), options)
                job.worker = threading.Thread(target=deferred.wait, args=(self, job, workspace, source, proof),
                                              daemon=True)
            else:
                if mode == "ask":
                    job.fork_from = source["id"]
                job.worker = threading.Thread(target=self._worker, args=(job, workspace, cmd, data), daemon=True)
            if resume and options["provider"] == "codex":
                deferred.reserve(self, job)
            self.jobs[run_id] = job
            try:
                if not job.deferred:
                    self._reserve_writer(job, options)
                job.worker.start()
            except (RuntimeError, Conflict):
                self.jobs.pop(run_id)
                job.status = "error"
                job.release_locks()
                raise
            if old:
                self.jobs.pop(old)
            return job.info(0)

    def close(self):
        """Stop this service's own web processes on exit, including foreground mode."""
        with self.lock:
            self.closed = True
            jobs = list(self.jobs.values())
        self.side.close()
        for job in jobs:
            job.stop()
        end = time.monotonic() + STOP_SIGNALS[-1][0] + 2
        for job in jobs:
            job.worker.join(timeout=max(0, end - time.monotonic()))

    def check(self, nonce):
        if not (self.spaces and isinstance(nonce, str) and nonce.isascii()
                and hmac.compare_digest(nonce, self.nonce)):
            raise PermissionError

    def get(self, run_id, revision=0, *, stop=False, turn=None):
        if not isinstance(run_id, str) or type(revision) is not int or not RUN_ID.fullmatch(run_id):
            raise ValueError("无效的任务请求")
        with self.lock:
            job = self.jobs[run_id]
        if stop:
            with job.lock:
                if (turn is not None or job.round > 1 or job.was_deferred) and turn != job.turn:
                    raise Conflict("轮次已变化，未停止。请核对最新回复。")
                job.stop()
        return job.info(revision)

    def attach(self, key):
        from . import ide_live
        return ide_live.interact(self, key)

    def changes(self, run_id, turn):
        if not isinstance(run_id, str) or not RUN_ID.fullmatch(run_id):
            raise ValueError("无效的任务请求")
        with self.lock:
            job = self.jobs[run_id]
        with job.lock:
            if job.turn != turn:
                raise Conflict("轮次已更改，请重新打开文件变更")
            return {"turn": turn, "items": job.changes.copy()}

    def _ide_interact(self, body):
        from . import ide_live
        return self.ide_receipts.once(body, lambda: ide_live.interact(self, body["subject"], body))

    def _reserve_writer(self, job, options):
        # A queued edit reserves the same slot as a live one. Use the registered
        # real path so aliases and other local instances also share this lock.
        if options["access"] != "workspace-write" or job.writer is not None:
            return
        path = self.spaces[options["project"]].path
        lock = self.library.state_dir / ("writer-" + stamp(path) + ".lock")
        try:
            fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                os.close(fd)
                raise
        except BlockingIOError:
            raise Conflict("此目录已有网页任务正在编辑或等待编辑，请等它结束或使用只读模式") from None
        except OSError:
            raise Conflict("无法核对项目的编辑状态，请先使用只读模式") from None
        job.writer = fd

    @staticmethod
    def _images(engine, options):
        return bool(engine.get("interactive") and any(
            m["id"] == options["model"] and m.get("images") for m in engine["models"]))

    def _prepare_next(self, options, prompt, sid):
        workspace = self.spaces[options["project"]]
        if not sid or (options["access"] == "workspace-write" and not workspace.writable):
            raise ValueError("无法确认当前会话或项目权限")
        engine = self.catalog.get().get(options["provider"])
        if not engine:
            raise ValueError("原客户端不可用")
        return engines.command(self.library.home, workspace.directory(), engine, options, prompt, sid)

    def interact(self, body):
        self.check(body.get("nonce"))
        check_action(body)
        if not RUN_ID.fullmatch(body["subject"]):
            return self._ide_interact(body)
        with self.lock:
            job = self.jobs[body["subject"]]
        return job.receipts.once(body, lambda: self._change(job, body))

    def _change(self, job, body):
        action = body["action"]

        def validate():
            if self.closed or job.turn != body["turn"]:
                raise Conflict("轮次已更改，未发送。请核对最新对话。")
            if job.question_for and action not in ("steer", "answer"):
                raise Conflict("追问仅支持只读对话。")
            paused_edit = action == "replace" and job.status != "running" and job.outbox.held(body["ref"])
            if action != "remove" and not paused_edit and not job.accepting():
                raise Conflict("本轮已结束或正在停止，内容未发送。")

        if action == "guide":
            with job.guidance:
                with job.lock:
                    validate()
                    client = job.client
                    if (not client or not client.ready or job.question or not job.transcript.session_id
                            or job.options["provider"] != "codex"):
                        raise Conflict("当前任务暂时无法接收引导，请核对本轮状态。")
                    entry = job.outbox.begin_guide(body)
                    job.revision += 1
                # The stdio reader needs job.lock to process a receipt.
                outcome = "unknown"
                try:
                    ack = client.steer(dict(action="steer", id=body["id"], turn=body["turn"],
                                            prompt=entry["prompt"]))
                    if not isinstance(ack, dict) or ack.get("id") != body["id"] or ack.get("action") != "steer":
                        raise Uncertain("未收到对应的引导回执，请先核对对话。")
                    outcome = "accepted"
                except Uncertain:
                    raise
                except Conflict:
                    outcome = "rejected"
                    raise Conflict("本轮未接收引导，消息仍保留在原队列。") from None
                except Exception:
                    raise Uncertain("引导是否送达尚未确认，请先核对完整对话。") from None
                finally:
                    with job.lock:
                        job.outbox.finish_guide(entry, outcome)
                        job.release_idle_writer()
                        job.revision += 1
                return dict(id=body["id"], action="guide", ref=entry["ref"], turn=body["turn"],
                            count=len(job.outbox.entries))

        with job.lock:
            validate()
            client = job.client
            sid = job.transcript.session_id
            opts = job.options.copy()
        if action in ("steer", "answer"):
            if not client:
                raise Conflict("本轮客户端暂时无法接收补充")
            if body.get("images") and not job.supports_images:
                raise ValueError("本轮模型不支持附图")
            return client.steer(body) if action == "steer" else client.answer(body)
        if action == "enqueue":
            opts.update({k: body[k] for k in TURN_OPTIONS})
            # Validate all settings here and again when the queued entry starts.
            self._prepare_next(opts, body["prompt"], sid)
        with self.lock, job.lock:
            validate()
            if action == "enqueue" and not job.deferred:
                self._reserve_writer(job, opts)
            try:
                result = job.outbox.apply(body, opts)
            finally:
                job.release_idle_writer()
            if job.deferred and not job.outbox.entries:
                job.wake.set()
            job.revision += 1
            return result

    def _execute(self, job, workspace, cmd, data):
        errors = bytearray()
        code = None
        t = job.transcript
        interactive = isinstance(data, tuple)

        def remember(key):
            self.library.remember_project(key, workspace.project)

        try:
            with tempfile.TemporaryFile(dir=self.library.state_dir) as source, job.lock:
                if job.stopping:
                    return None, ""
                if not interactive:
                    # Private, unlinked stdin. Never put prompt text on the command line.
                    source.write(data)
                    source.seek(0)
                child = subprocess.Popen(cmd, cwd=workspace.directory(), env=engines.environment(self.library.home),
                                         stdin=subprocess.PIPE if interactive else source,
                                         stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                         start_new_session=True, shell=False, close_fds=True, umask=0o077)
                job.process = child
                if interactive:
                    from .codex_live import LiveClient
                    job.client = LiveClient(job, child, data, self.library)
                elif job.dispatch is not None:
                    # A noninteractive process has stdin now. Only a matching
                    # client session event acknowledges that it started.
                    job.delivery_unknown = True
                    t.on_session = job.confirm_dispatch
                job.phase = "正在连接" if interactive else "正在处理"
                job.revision += 1

            def drain():
                with child.stderr as stream:
                    while chunk := stream.read(8192):
                        if len(errors) < 16384:
                            errors.extend(chunk)

            reader = threading.Thread(target=drain, daemon=True)
            reader.start()
            with child.stdout as stream:
                if interactive:
                    job.client.run(remember)
                else:
                    for event in lines(stream):
                        with job.lock:
                            previous = t.task
                            t.consume(event)
                            job.revision += 1
                        if not previous and t.task:
                            remember(t.task)
            deadline = time.monotonic() + 5
            while True:
                with job.lock:
                    code = child.poll()
                    if code is not None:
                        job.process = None
                        break
                    if interactive and time.monotonic() > deadline:
                        job.terminate(child)
                time.sleep(.05)
            reader.join(timeout=1)
        except Exception as exc:
            if not job.stopping:
                LOG.warning("Task failed (%s)", type(exc).__name__)
            job.signal_group(signal.SIGKILL)
            with job.lock:
                if job.process:
                    job.process.wait()
                    for stream in (job.process.stdin, job.process.stdout, job.process.stderr):
                        if stream and not stream.closed:
                            stream.close()
                    job.process = None
        finally:
            with job.lock:
                t.on_session = None
                job.client = job.question = None
                job.revision += 1
            self.library.invalidate()
        return code, error_detail(errors.decode(errors="replace"))

    def _worker(self, job, workspace, cmd, data):
        t = job.transcript
        while True:
            code, detail = self._execute(job, workspace, cmd, data)
            with job.guidance, job.lock:
                success = code == 0 and t.finished and not t.failed
                if job.stopping:
                    status = "paused"
                elif success:
                    status = "done" if t.answered() else "unknown"
                    if not t.answered():
                        job.error = "客户端已结束，但没有记录到最终答复。请核对完整对话。"
                else:
                    status = "error"
                    job.error = (t.problem or detail or "客户端没有返回完成信号，请检查登录、工作目录与本机 CLI。")
                if job.dispatch is not None:
                    job.pause_dispatch()
                    status = "paused"
                if status == "done" and any(r.get("delivery") for r in job.outbox.entries):
                    status = "paused"
                    job.error = "引导送达状态待核对，队列已暂停。请先查看完整对话。"
                pending = status == "done" and bool(job.outbox.entries)
                if pending:
                    job.phase = "正在核对下一轮"
                    job.revision += 1

            if pending:
                try:
                    # The only allowed concurrent queue change between turns is removal.
                    while True:
                        with job.lock:
                            if job.stopping or not job.outbox.entries:
                                break
                            entry = job.outbox.entries[0]
                            if entry.get("held") or entry.get("delivery"):
                                raise Conflict("队首消息暂停编辑中，未自动发送。")
                        # The queued entry can request different permissions.
                        # Recheck its exact settings before every resume.
                        sid = self._resume(t.task, entry["options"], workspace.directory())
                        if not sid or sid != t.session_id:
                            raise Conflict("暂时无法核对原会话")
                        cmd, data = self._prepare_next(entry["options"], entry["prompt"], sid)
                        engine = self.catalog.get()[entry["options"]["provider"]]
                        with self.lock, job.lock:
                            if self.closed or job.stopping or not job.outbox.entries:
                                break
                            if job.outbox.entries[0] is not entry:
                                continue
                            self._reserve_writer(job, entry["options"])
                            job.begin_dispatch(entry)
                            job.turn = secrets.token_hex(16)
                            job.round += 1
                            job.options = entry["options"]
                            job.release_idle_writer()
                            job.supports_images = self._images(engine, job.options)
                            job.phase, job.plan, job.files = "正在连接", [], set()
                            job.changes, job.change_chars = [], 0
                            job.revision += 1
                            status = "running"
                            break
                except Exception as exc:
                    status = "paused"
                    with job.lock:
                        why = str(exc) if isinstance(exc, ValueError) else "暂时无法核对客户端"
                        job.error = "队列已暂停，待发送内容仍在。" + why
                if status == "running":
                    continue
            with job.lock:
                job.status = "paused" if job.stopping else status
                job.release_locks()
                job.phase = ""
                job.end = int(time.time())
                job.revision += 1
            return
