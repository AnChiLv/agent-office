"""One private Codex app-server stdio client per web turn.

This process only manages the requested thread. No server socket is exposed.
A successful turn/steer response is the delivery receipt for a supplement.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import secrets
import select
import threading
import time

from .controls import Conflict, Uncertain, input_block, client_id
from .engines import UUID
from .events import error_detail, LIVE_CHARS, lines
from .library import plain, safe_number
from .public_text import clean_text, visible

CLIENT = {"clientInfo": {"name": "agent_office", "title": "Agent Office", "version": "2.5.1"},
          "capabilities": {"experimentalApi": True}}

STAGES = {
    "commandExecution": "正在执行命令", "fileChange": "正在修改文件", "plan": "正在制定计划",
    "webSearch": "正在检索资料", "imageView": "正在查看图片", "mcpToolCall": "正在使用工具",
    "collabAgentToolCall": "正在协调子代理", "subAgentActivity": "子代理正在工作",
    "contextCompaction": "正在整理上下文", "agentMessage": "正在回复",
    "dynamicToolCall": "正在使用工具",
}


def prepare(exe, directory, options, prompt, resume, images=()):
    edit = options["access"] == "workspace-write"
    fixed = {"network_access": False, "exclude_slash_tmp": True, "exclude_tmpdir_env_var": True}
    config = {"sandbox_workspace_write": fixed, "approval_policy": "never",
              "sandbox_mode": options["access"], "mcp_servers": {}, "notify": []}
    argv = [exe, "app-server", "--stdio", "-c", "analytics.enabled=false", "-c", "notify=[]",
            "-c", "mcp_servers={}", "-c", 'approval_policy="never"',
            "-c", "features.default_mode_request_user_input=true",
            "-c", "sandbox_mode=" + json.dumps(options["access"]),
            "--disable", "hooks", "--disable", "plugins", "--disable", "apps"]
    for key, value in fixed.items():
        argv += ["-c", "sandbox_workspace_write." + key + "=" + json.dumps(value)]
    base = dict(cwd=str(directory), runtimeWorkspaceRoots=[str(directory)], approvalPolicy="never")
    if options["model"]:
        base["model"] = options["model"]
    setup = dict(**base, sandbox=options["access"], config=config)
    policy = dict(type="readOnly", networkAccess=False)
    if edit:
        policy.update(type="workspaceWrite", writableRoots=[], excludeSlashTmp=True, excludeTmpdirEnvVar=True)
    turn = dict(**base, input=input_block(prompt, images), sandboxPolicy=policy)
    if resume:
        setup.update(threadId=resume, excludeTurns=True)
    if options["effort"]:
        turn["effort"] = options["effort"]
    speed = options["speed"]
    if speed != "inherit":
        tier = "priority" if speed == "fast" else speed
        if not resume:
            setup["serviceTier"] = tier
        turn["serviceTierForTurn"] = tier
    return argv, (setup, turn)


def approved(reply, setup):
    # Verify effective settings before placing the first prompt on stdin.
    roots = reply.get("runtimeWorkspaceRoots") or [reply.get("cwd")]
    if (reply.get("cwd") != setup["cwd"] or reply.get("approvalPolicy") != "never"
            or roots != [setup["cwd"]]):
        return False
    sandbox = reply.get("sandbox") or {}
    if sandbox.get("networkAccess"):
        return False
    if setup["sandbox"] == "read-only":
        return sandbox.get("type") == "readOnly"
    return (sandbox.get("type") == "workspaceWrite"
            and sandbox.get("excludeTmpdirEnvVar") is True and sandbox.get("excludeSlashTmp") is True
            and all(root == setup["cwd"] for root in sandbox.get("writableRoots", [])))


class LiveClient:
    def __init__(self, job, child, launch, library=None):
        self.job = job
        self.library = library
        self.t = job.transcript
        self.child = child
        self.setup, self.turn = launch
        self.thread_id = ""
        self.turn_id = ""
        self.terminal = False
        self.waiters = {}
        self.stream_id = None
        self.question = None
        self.write_lock = threading.Lock()
        os.set_blocking(child.stdin.fileno(), False)

    @property
    def ready(self):
        return bool(self.turn_id and not self.terminal and not self.job.stopping)

    def _write(self, data):
        raw = memoryview((json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
        end = time.monotonic() + 3
        with self.write_lock:
            stream = self.child.stdin
            while raw:
                wait = max(0, end - time.monotonic())
                if not wait or not select.select([], [stream], [], wait)[1]:
                    raise TimeoutError
                try:
                    raw = raw[os.write(stream.fileno(), raw):]
                except BlockingIOError:
                    continue

    def send(self, method, params, request=None):
        data = {"method": method, "params": params}
        if request is not None:
            data["id"] = request
        self._write(data)

    def interrupt(self):
        if self.ready:
            try:
                self.send("turn/interrupt", dict(threadId=self.thread_id, turnId=self.turn_id), "interrupt")
                return True
            except (ValueError, OSError):
                pass
        return False

    def steer(self, body):
        ident = "supplement-" + body["id"]
        done = threading.Event()
        ack = {}
        with self.job.lock:
            if not self.ready or self.job.client is not self or self.job.turn != body["turn"]:
                raise Conflict("已切换轮次，未发送这条补充。请核对当前进展。")
            if self.question:
                raise Conflict("请先处理当前任务提出的问题")
            images = body.get("images", [])
            self.waiters[ident] = (done, ack, body["prompt"], len(images))
            try:
                self.send("turn/steer", dict(threadId=self.thread_id, expectedTurnId=self.turn_id,
                          clientUserMessageId=client_id(body["id"]), input=input_block(body["prompt"], images)), ident)
            except (ValueError, OSError):
                self.waiters.pop(ident, None)
                raise Uncertain("连接已中断，请先在完整对话中确认这条补充是否已送达。") from None
        if not done.wait(8) or ack.get("ok") is None:
            raise Uncertain("没有收到确认，请先核对当前对话，避免重复发送。")
        if not ack["ok"]:
            raise Conflict("当前轮次已结束或客户端拒绝补充，未转为下一轮。")
        return {"id": body["id"], "action": "steer"}

    def answer(self, body):
        with self.job.lock:
            if (not self.ready or self.job.client is not self or self.job.turn != body["turn"]
                    or not self.question or self.question[1] != body["ref"]):
                raise Conflict("这个问题已经关闭")
            req_id, _, keys = self.question
            if len(keys) != len(body["answers"]):
                raise ValueError("请回答每个问题")
            answers = {key: {"answers": [text]} for key, text in zip(keys, body["answers"])}
            try:
                self._write({"id": req_id, "result": {"answers": answers}})
            except (ValueError, OSError):
                raise Uncertain("客户端已断开，请先核对对话中的答复。") from None
            self.question = self.job.question = None
            self.t.add("prompt", "\n".join(body["answers"]))
            self.job.phase = "已答复，继续处理"
            self.job.revision += 1
        return {"id": body["id"], "action": "answer"}

    def _response(self, event):
        rid = event["id"]
        if rid in self.waiters:
            done, ack, prompt, image_count = self.waiters.pop(rid)
            # A missing or mismatched turn ID is not proof of non-delivery.
            result = event.get("result")
            if event.get("error") and "result" not in event:
                ack["ok"] = False
            elif (not event.get("error") and not self.terminal and isinstance(result, dict)
                  and result.get("turnId") == self.turn_id):
                ack["ok"] = True
            else:
                ack["ok"] = None
            if ack["ok"]:
                self.t.add("prompt", prompt, image_count)
                self.job.phase = "已收到补充，继续处理"
            done.set()
            return
        if rid not in ("hello", "profile", "thread", "turn", "before_resume", "latest", "queue"):
            return
        if "error" in event:
            if rid == "turn":
                self.job.delivery_unknown = False
            desc = str(event["error"])
            self.t.problem = error_detail(desc) or ("会话正由其他客户端使用，请回到原窗口。"
                                                    if "lock" in desc.lower() or "already" in desc.lower() else
                                                    "Codex 未接受会话设置，请核对客户端版本、模型和目录。")
            self.t.failed = self.terminal = True
            return
        result = event.get("result") or {}
        if rid == "hello":
            self.send("initialized", {})
            # Codex merges nested config maps. An empty map alone would
            # leave configured MCP servers enabled. Only consume the names
            # here and never put config values in the transcript or logs.
            self.send("config/read", dict(cwd=self.setup["cwd"], includeLayers=False), "profile")
        elif rid == "profile":
            config = result.get("config")
            servers = (config.get("mcp_servers") or {}) if isinstance(config, dict) else None
            if not isinstance(servers, dict):
                self.t.problem = "无法核对客户端配置，已在发送前终止。"
                self.t.failed = self.terminal = True
                return
            self.setup["config"]["mcp_servers"] = {name: {"enabled": False} for name in servers}
            if self.job.fork_from:
                if self.setup["sandbox"] != "read-only":
                    raise ValueError("a question must be read-only")
                self.setup.update(threadId=self.job.fork_from, excludeTurns=True,
                                  developerInstructions="这是独立的只读追问。原任务由另一进程执行，请仅回答用户当前问题，"
                                                        "不要接手原任务、改动文件或启动后台工作。用通俗中文先说结论。")
                self.send("thread/fork", self.setup, "thread")
            elif self.job.anchor:
                self.send("thread/queue/list", dict(threadId=self.setup["threadId"], limit=1), "before_resume")
            else:
                self.send("thread/resume" if self.setup.get("threadId") else "thread/start", self.setup, "thread")
        elif rid in ("before_resume", "queue"):
            if result.get("data") != [] or result.get("nextCursor") is not None:
                self.t.problem = "原客户端已有待发送的消息，请先核对队列。"
                self.t.failed = self.terminal = True
                return
            if rid == "before_resume":
                self.send("thread/resume", self.setup, "thread")
            else:
                self.job.anchor = ""
                self._start()
        elif rid == "thread":
            thread = result.get("thread") or {}
            sid = thread.get("id")
            if not isinstance(sid, str) or not UUID.fullmatch(sid) or not approved(result, self.setup):
                self.t.problem = "客户端返回的工作区或权限与选择不一致，已在发送任务前终止。"
                self.t.failed = self.terminal = True
                return
            if self.setup.get("model") and result.get("model") != self.setup["model"]:
                self.t.problem = "所选模型不可用，没有自动切换模型。"
                self.t.failed = self.terminal = True
                return
            if self.job.fork_from:
                if sid == self.job.fork_from or thread.get("forkedFromId") != self.job.fork_from:
                    self.t.problem = "未能确认追问的来源，问题尚未发送。"
                    self.t.failed = self.terminal = True
                    return
                self.t.identify(sid)
                self.library.remember_question(self.t.task, self.job.question_for)
            else:
                self.t.identify(sid)
            self.thread_id = sid
            if self.job.anchor:
                if (thread.get("status") or {}).get("type") != "idle":
                    self.t.problem = "原会话仍在使用，已暂停排队。"
                    self.t.failed = self.terminal = True
                    return
                self.send("thread/turns/list", dict(threadId=sid, limit=1, itemsView="notLoaded"), "latest")
            else:
                self._start()
        elif rid == "latest":
            turns = result.get("data")
            if (not turns or turns[0].get("id") != self.job.anchor
                    or turns[0].get("status") != "completed" or turns[0].get("error")):
                self.t.problem = "原对话已有变化，补充尚未发送。"
                self.t.failed = self.terminal = True
                return
            self.send("thread/queue/list", dict(threadId=self.thread_id, limit=1), "queue")
        else:
            turn = result.get("turn") or {}
            tid = turn.get("id")
            if not isinstance(tid, str) or not tid:
                raise ValueError("missing turn")
            self.turn_id = tid
            self.job.confirm_dispatch()
            self.job.phase = "正在处理"

    def _start(self):
        self.job.phase = "正在启动本轮"
        if self.job.dispatch is not None:
            self.job.delivery_unknown = True
        self.send("turn/start", dict(**self.turn, threadId=self.thread_id,
                  clientUserMessageId=client_id(self.job.turn)), "turn")
        self.turn = {}

    def _request(self, item, method, params):
        rid = item["id"]
        if (method == "item/tool/requestUserInput" and self._ours(params) and self.ready and not self.question
                and visible(item) and visible(params)):
            questions = params.get("questions")
            if (isinstance(questions, list) and 1 <= len(questions) <= 12
                    and all(isinstance(v, dict) and not v.get("isSecret") and visible(v)
                            and isinstance(v.get("id"), str) and v["id"] and v.get("question") for v in questions)):
                ref = secrets.token_hex(16)
                public = []
                for question in questions:
                    opts = question.get("options") or []
                    public.append(dict(title=plain(question.get("header"), 80),
                                       text=plain(question["question"], 1200),
                                       options=[dict(label=plain(o.get("label"), 250),
                                                     description=plain(o.get("description"), 450))
                                                for o in opts[:12] if isinstance(o, dict) and visible(o)]))
                self.question = (rid, ref, [v["id"] for v in questions])
                self.job.question = {"ref": ref, "questions": public}
                self.job.phase = "等你答复"
                return
        # Never approve tools, disclose credentials or escalate privileges on a
        # browser's behalf. These replies do not depend on any user input.
        if method in ("item/commandExecution/requestApproval", "item/fileChange/requestApproval"):
            self._write({"id": rid, "result": {"decision": "decline"}})
        elif method == "item/tool/requestUserInput":
            self._write({"id": rid, "result": {"answers": {}}})
        else:
            self._write({"id": rid, "error": {"code": -32601, "message": "Not available in Agent Office"}})

    def _ours(self, params):
        return (self.thread_id and params.get("threadId") == self.thread_id
                and self.turn_id and params.get("turnId") == self.turn_id)

    def _file_summary(self, changes):
        root = Path(self.setup["cwd"])
        for change in changes[:100]:
            if not isinstance(change, dict) or not visible(change):
                continue
            name = change.get("path")
            if not isinstance(name, str) or not name:
                continue
            path = Path(name)
            if path.is_absolute():
                if not path.is_relative_to(root):
                    continue
                path = path.relative_to(root)
            if not path.parts or ".." in path.parts or len(self.job.files) >= 80:
                continue
            display = plain(str(path), 240)
            self.job.files.add(display)
            # Keep bounded, redacted patch previews only from completed client
            # edits. Never read a path, run git or forward tool command output.
            if self.setup["sandbox"] != "workspace-write" or len(self.job.changes) >= 60:
                continue
            if (any(p.startswith(".") for p in path.parts) or
                    path.name.lower().endswith((".pem", ".key", ".p12", ".pfx", ".jks", ".kdbx", ".sqlite")) or
                    path.name.lower() in ("auth.json", "credentials.json", "id_rsa", "id_ed25519")):
                continue
            kind = change.get("kind")
            diff = change.get("diff")
            if (not isinstance(kind, dict) or kind.get("type") not in ("update", "add", "delete")
                    or not isinstance(diff, str) or not diff):
                continue
            limit = min(64000, 180000 - self.job.change_chars)
            if limit <= 0:
                continue
            text = clean_text(diff[:limit])
            if text:
                self.job.changes.append(dict(file=display, type=kind["type"], text=text, partial=len(diff) > limit))
                self.job.change_chars += len(text)

    def _item(self, method, params):
        item = params.get("item", {})
        if not isinstance(item, dict):
            return
        kind = item.get("type")
        started = method == "item/started"
        public = visible(item)
        if public and started and kind in STAGES:
            self.job.phase = STAGES[kind]
        if kind == "agentMessage":
            if started:
                self.stream_id = item.get("id") if public else None
                self.t._delta = ""
                self.t._delta_kind = "progress" if item.get("phase") == "commentary" else "answer"
            else:
                fallback = self.t._delta if self.stream_id == item.get("id") else ""
                self.stream_id, self.t._delta = None, ""
                if public:
                    if item.get("phase") == "commentary":
                        self.t.add("progress", item.get("text") or fallback)
                        self.job.phase = "正在处理"
                    else:
                        self.t.add("answer", item.get("text") or fallback)
        elif public and kind == "fileChange" and not started and item.get("status") == "completed":
            self._file_summary(item.get("changes") or [])
        elif public and kind == "plan" and not started:
            self.t.add("progress", item.get("text"))
        elif public and kind in STAGES and not started and not self.question:
            self.job.phase = "正在处理"

    def _event(self, event):
        if event is None:
            self.t.partial = True
            return
        method = event.get("method")
        params = event.get("params") or {}
        if "id" in event:
            if method:
                self._request(event, method, params)
            else:
                self._response(event)
            return
        if method == "serverRequest/resolved" and self.question and params.get("requestId") == self.question[0]:
            self.question = self.job.question = None
            self.job.phase = "正在处理"
            return
        if method == "turn/completed":
            turn = params.get("turn") or {}
            if not self._ours(dict(threadId=params.get("threadId"), turnId=turn.get("id"))):
                return False
            self.terminal = True
            self.t.finished = turn.get("status") == "completed"
            self.t.failed = not self.t.finished
            if self.t.failed:
                self.t.problem = error_detail(turn.get("error")) or "Codex 本轮执行未完成。"
            return
        if not self._ours(params) or not visible(event) or not visible(params):
            return False
        if method in ("item/completed", "item/started"):
            self._item(method, params)
        elif method == "item/agentMessage/delta" and self.stream_id and params.get("itemId") == self.stream_id:
            delta = params.get("delta")
            if isinstance(delta, str):
                if len(self.t._delta) + len(delta) <= LIVE_CHARS:
                    self.t._delta += delta
                else:
                    self.t.partial = True
        elif method == "turn/plan/updated":
            self.job.plan = [dict(step=plain(v["step"], 360), status=v["status"])
                             for v in (params.get("plan") or [])[:40]
                             if isinstance(v, dict) and visible(v) and isinstance(v.get("step"), str)
                             and v.get("status") in ("completed", "inProgress", "pending")]
        elif method == "thread/tokenUsage/updated":
            total = (params.get("tokenUsage") or {}).get("total") or {}
            amount = safe_number(total.get("totalTokens"))
            if amount is not None:
                self.t.tokens = amount
        elif method == "error" and not params.get("willRetry"):
            self.t.problem = error_detail(params.get("error"))
        else:
            return False

    def run(self, remember):
        job = self.job

        def deadline():
            with job.lock:
                if job.client is self and not self.turn_id and not self.terminal:
                    self.t.problem = "Codex 启动超时，请检查本机客户端。"
                    job.terminate(self.child)

        timer = threading.Timer(40, deadline)
        timer.daemon = True
        timer.start()
        try:
            self.send("initialize", CLIENT, "hello")
            for event in lines(self.child.stdout):
                with job.lock:
                    before = self.t.task
                    if not self.terminal and not (job.stopping and not self.turn_id):
                        if self._event(event) is not False:
                            job.revision += 1
                    if self.terminal:
                        break
                if not before and self.t.task:
                    remember(self.t.task)
        finally:
            timer.cancel()
            with job.lock:
                self.terminal = True
                job.question = None
                for done, _, _, _ in self.waiters.values():
                    done.set()
                self.waiters.clear()
                self.child.stdin.close()
