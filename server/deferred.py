"""A user-requested follow-up to a running thread not owned by this server.

A read-only question uses a separate Codex fork. A continuation remains in
this server's outbox until the exact observed turn has finished successfully.
Neither path sends a signal to the existing process or writes its history.
"""
from __future__ import annotations

import fcntl
import os
import secrets
import time

from . import workspaces
from .controls import Conflict, RUN_ID, SESSION_KEY
from .engines import UUID

POLL = 3.0
SETTLE = 1.5
LOCK_GRACE = 65.0


def _proof(hub, task):
    from .turn_proof import inspect_turn
    return inspect_turn(hub.library.home, task)


def attach(hub, task):
    engine = hub.catalog.get().get("codex") or {}
    if not engine.get("interactive"):
        raise Conflict("本机 Codex 版本不支持接续正在运行的会话。")
    proof = _proof(hub, task)
    if not proof.token or proof.state != "running":
        raise Conflict("正在核对原对话，确认当前轮次后即可补充。")
    return dict(subject=task["key"], turn=proof.token, origin="deferred", canQueue=True,
                canAsk=True, canSteer=False, pending=[], plan=[], files=[], question=None)


def target(hub, body, directory, engine):
    """Re-resolve the source on send. No paths or CLI thread IDs from the browser."""
    key = body["key"]
    if (not SESSION_KEY.fullmatch(key) or not RUN_ID.fullmatch(body["turn"])
            or body["provider"] != "codex" or not engine.get("interactive")):
        raise ValueError("请选择支持追问的 Codex 主会话")
    if body["mode"] == "ask" and body["access"] != "read-only":
        raise ValueError("单独提问只能使用只读模式")
    hub.library.invalidate()
    snap = hub.library.snapshot(force=True)
    task = next((t for t in snap["tasks"] if t["key"] == key), None)
    if (not snap["sources"].get("codex", {}).get("ok") or not task
            or task["project"] != body["project"] or task["provider"] != "codex"
            or task["source"] != "Codex" or not UUID.fullmatch(task["id"])
            or task["branchKind"] != "main" or task["parent"] or task["archived"]
            or task["status"] != "running" or task["cwd"] not in (str(directory), str(hub.library.home))):
        raise Conflict("原对话已经变化，内容未发送。请查看最新进展。")
    proof = _proof(hub, task)
    if proof.token != body["turn"] or proof.state != "running":
        raise Conflict("原对话已切换轮次，内容未发送。请核对后重试。")
    return task, proof


def reserve(hub, job):
    """Only one server may take responsibility for this thread's next turn."""
    path = hub.library.state_dir / ("next-" + job.key + ".lock")
    try:
        fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            raise
        job.session_lock = fd
    except BlockingIOError:
        raise Conflict("原会话已经在另一处排队或继续，请先查看那里的进展。") from None
    except OSError:
        raise Conflict("暂时无法确认原会话的排队状态。") from None


def _ready(hub, job, workspace, task, proof):
    """Wait without reserving the existing editor or running a second model."""
    settled = uncertain = None
    while not job.wake.wait(POLL if settled is None else SETTLE):
        with job.lock:
            if hub.closed or job.stopping or not job.outbox.entries:
                return
            entry = job.outbox.entries[0]
            version = job.outbox.clock
        current = _proof(hub, task)
        now = time.monotonic()
        if current.state == "unknown":
            uncertain = uncertain or now
            if now - uncertain > LOCK_GRACE:
                raise Conflict("无法确认本轮是否成功，已暂停排队。")
            settled = None
            continue
        uncertain = None
        if current.token != proof.token or current.turn_id != proof.turn_id:
            raise Conflict("原对话已进入其他轮次，已暂停排队。")
        if current.state == "running":
            settled = None
            continue
        if current.state != "done":
            raise Conflict("原对话没有正常完成，已暂停排队。")
        if settled is None:
            # Wait for the writer to flush and the local index to catch up.
            settled = now
            continue
        if entry.get("held") or entry.get("delivery"):
            raise Conflict("队首消息正在编辑或等待核对，已暂停排队。")
        opts = entry["options"]
        registered = workspaces.load(hub.library.state_dir).get(workspace.project)
        if (not registered or registered.directory() != workspace.directory()
                or (opts["access"] == "workspace-write" and not registered.writable)):
            raise Conflict("项目目录或编辑权限已变化，已暂停排队。")
        try:
            sid = hub._resume(task["key"], opts, workspace.directory())
        except Conflict:
            if now - settled < LOCK_GRACE:
                continue
            raise
        if sid != task["id"]:
            raise Conflict("原会话已变化，已暂停排队。")
        cmd, data = hub._prepare_next(opts, entry["prompt"], sid)
        if not isinstance(data, tuple):
            raise Conflict("客户端已变化，无法核对原对话。")
        engine = hub.catalog.get()["codex"]
        with hub.lock, job.lock:
            if hub.closed or job.stopping or not job.outbox.entries:
                return
            if job.outbox.clock != version or job.outbox.entries[0] is not entry or entry.get("held"):
                continue
            try:
                hub._reserve_writer(job, opts)
            except Conflict:
                if now - settled < LOCK_GRACE:
                    continue
                raise
            job.begin_dispatch(entry)
            job.options = opts
            job.title = task["title"]
            job.supports_images = hub._images(engine, opts)
            job.deferred = False
            job.anchor = proof.turn_id
            job.turn = secrets.token_hex(16)
            job.phase = "正在核对原对话"
            job.revision += 1
            return cmd, data


def wait(hub, job, workspace, task, proof):
    message = ""
    try:
        next_turn = _ready(hub, job, workspace, task, proof)
    except (OSError, KeyError, RuntimeError, ValueError) as exc:
        message = str(exc) if isinstance(exc, ValueError) else "原对话暂时无法核实。"
        next_turn = None
    if next_turn:
        return hub._worker(job, workspace, *next_turn)
    with job.lock:
        if job.stopping:
            job.outbox.entries.clear()
        job.deferred = False
        job.status = "paused"
        job.phase = ""
        job.error = ((message + " 补充仍在队列里，尚未发送。") if job.outbox.entries
                     else "已取消排队，原任务不受影响。")
        job.end = int(time.time())
        job.revision += 1
        job.release_locks()
