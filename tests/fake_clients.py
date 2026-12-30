#!/usr/bin/env python3
"""Offline fixtures for both CLI protocols. Use only in a disposable home."""
import json
import os
from pathlib import Path
import shutil
import sys
import time
import uuid


def install(home):
    assert home != Path.home() and not (home / ".codex").exists()
    (home / ".office-test").touch()
    for relative in (".local/bin/codex", ".gemini/bin/agy"):
        exe = home / relative
        exe.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(__file__, exe)
        exe.chmod(0o700)
    (home / ".codex").mkdir()
    models = [
        dict(slug="sample-pro", display_name="Sample Pro", input_modalities=["text","image"],
             default_reasoning_level="medium",
             supported_reasoning_levels=[{"effort": v} for v in ("low", "medium", "high")],
             service_tiers=[{"id": "priority"}]),
        dict(slug="sample-mini", display_name="Sample Mini", default_reasoning_level="low",
             supported_reasoning_levels=[{"effort": "low"}]),
        dict(slug="sample-not-listed", visibility="hide"), dict(slug="--oops")]
    (home / ".codex/models_cache.json").write_text(json.dumps({"models": models}))


def emit(**data):
    print(json.dumps(data, ensure_ascii=False), flush=True)


def write(path, **data):
    with path.open("a") as f:
        print(json.dumps(data, ensure_ascii=False), file=f)


def live(home, args):
    """A minimal app-server fixture with pause points controlled by test inputs."""
    assert "features.default_mode_request_user_input=true" in args
    sid = tid = path = settings = prompt = None

    def event(typ, **data):
        write(path, timestamp=int(time.time()), type="event_msg", payload=dict(type=typ, **data))

    def notice(method, **data):
        emit(method=method, params=dict(threadId=sid, turnId=tid, **data))

    def item(kind, **data):
        notice("item/completed", item=dict(type=kind, **data))

    def finish(status="completed"):
        text = "已完成本轮核对。\n\n" + chr(96)*3 + "py\nprint(42)\n" + chr(96)*3
        if status == "completed":
            item("agentMessage", phase="final_answer", id="msg", text=text)
            event("agent_message", message=text, phase="final_answer")
            event("task_complete", turn_id=tid, last_agent_message=text)
        else:
            event("turn_aborted", turn_id=tid)
        notice("turn/completed", turn=dict(id=tid, status=status))

    for line in sys.stdin:
        req = json.loads(line)
        rid = req.get("id")
        op = req.get("method")
        data = req.get("params") or {}

        def reply(**result):
            emit(id=rid, result=result)

        if op == "initialize":
            reply(userAgent="office-test")
        elif op == "config/read":
            assert data["cwd"] == str(Path.cwd())
            reply(config={"mcp_servers":{"test-server":{"enabled":True,"command":"PRIVATE"}}})
        elif op == "thread/queue/list":
            assert data["limit"] == 1
            reply(data=[{"id": "external"}] if (home / "native-queue").exists() else [], nextCursor=None)
        elif op == "thread/turns/list":
            assert data == dict(threadId=sid, limit=1, itemsView="notLoaded")
            events = [json.loads(row)["payload"] for row in path.read_text().splitlines()]
            last = next(e["turn_id"] for e in reversed(events) if e.get("type") == "task_started")
            reply(data=[dict(id="another" if (home / "changed-turn").exists() else last, status="completed")])
        elif op in ("thread/resume", "thread/start", "thread/fork"):
            settings = data
            assert data["cwd"] == str(Path.cwd()) and data["approvalPolicy"] == "never"
            assert data["runtimeWorkspaceRoots"] == [data["cwd"]]
            assert data["config"]["sandbox_workspace_write"]["network_access"] is False
            assert data["config"]["mcp_servers"] == {"test-server":{"enabled":False}}
            fork = op == "thread/fork"
            if fork:
                assert data.get("threadId") and data["sandbox"] == "read-only"
                assert not data.get("attachToSource")
            sid = str(uuid.uuid4()) if fork else data.get("threadId") or str(uuid.uuid4())
            tid = str(uuid.uuid4())
            path = home / ".codex/sessions" / f"rollout-{sid}.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            if not path.exists():
                write(path, timestamp=int(time.time()), type="session_meta", payload=dict(id=sid, cwd=data["cwd"]))
            sandbox = dict(type="workspaceWrite" if data["sandbox"] == "workspace-write" else "readOnly",
                           writableRoots=[], networkAccess=False, excludeSlashTmp=True, excludeTmpdirEnvVar=True)
            if (home / "unsafe").exists():
                sandbox["networkAccess"] = True
            thread = dict(id=sid, status={"type":"idle"})
            if fork:
                thread["forkedFromId"] = "wrong" if (home / "wrong-parent").exists() else data["threadId"]
            reply(thread=thread, model=data["model"], cwd=data["cwd"], approvalPolicy="never",
                  runtimeWorkspaceRoots=[data["cwd"]], sandbox=sandbox)
        elif op == "turn/start":
            prompt = data["input"][0]["text"]
            assert prompt not in str(args) and data["threadId"] == sid
            write(home / "observed.jsonl", args=args, sid=sid, turn=tid, prompt=prompt, settings=settings,
                  effort=data["effort"], speed=data.get("serviceTierForTurn"))
            now = int(time.time())
            write(path, timestamp=now, type="turn_context", payload=dict(model=data["model"], effort=data["effort"]))
            event("task_started", turn_id=tid)
            event("user_message", message=prompt)
            if prompt.startswith("LOST_RECEIPT"):
                return
            if prompt.startswith("SLOW_RECEIPT"):
                time.sleep(20)
            reply(turn=dict(id=tid, status="inProgress"))
            notice("turn/plan/updated", plan=[dict(step="核对文件范围", status="completed"),
                                             dict(step="整理变更清单", status="inProgress")])
            notice("thread/tokenUsage/updated", tokenUsage=dict(total=dict(totalTokens=51)))
            item("agentMessage", id="hide", phase="analysis", text="PRIVATE")
            item("reasoning", text="PRIVATE")
            item("commandExecution", aggregatedOutput="PRIVATE")
            item("fileChange", status="completed", changes=[
                dict(path=str(Path.cwd() / "docs/说明.md"), kind=dict(type="update"),
                     diff="@@ -1 +1 @@\n-旧说明\n+新说明\n+password=PRIVATE\n+<button id='untrusted'>"),
                dict(path="/outside/PRIVATE"), dict(path="../PRIVATE")])
            emit(method="item/completed", params=dict(threadId=sid, turnId="other",
                 item=dict(type="agentMessage", phase="final_answer", text="PRIVATE")))
            text = "正在核对第二项。"
            event("agent_message", message=text, phase="commentary")
            item("agentMessage", id="progress", phase="commentary", text=text)
            notice("item/started", item=dict(type="agentMessage", id="msg", phase="final_answer"))
            notice("item/agentMessage/delta", itemId="msg", delta="正在整理…")
            if prompt.startswith("<instructions>"):
                event("task_complete", turn_id=tid)
                notice("turn/completed", turn=dict(id=tid, status="completed"))
            elif prompt.startswith("ASK"):
                emit(id=31, method="item/tool/requestUserInput", params=dict(threadId=sid, turnId=tid,
                     questions=[dict(id="format", header="确认格式", question="使用哪种格式？",
                     options=[dict(label="简报", description="只留结论"), dict(label="详细报告")])]))
            elif prompt.startswith("DENY"):
                emit(id=32, method="item/commandExecution/requestApproval", params=dict(threadId=sid, turnId=tid,
                     command="PRIVATE"))
            elif not prompt.startswith(("WAIT", "整理星图校验报告")):
                finish()
        elif op == "turn/steer":
            assert data["expectedTurnId"] == tid and data["threadId"] == sid
            text = data["input"][0]["text"]
            if text == "REJECT":
                emit(id=rid, error={"message": "PRIVATE"})
                continue
            event("user_message", message=text)
            write(home / "steered.jsonl", sid=sid, tid=tid, text=text, client=data["clientUserMessageId"])
            if text == "DISCONNECT":
                return 1
            reply(turnId=tid)
            if text == "DONE":
                finish()
            elif text == "FAIL":
                finish("failed")
        elif op == "turn/interrupt":
            assert data["turnId"] == tid and data["threadId"] == sid
            reply()
            finish("interrupted")
        elif rid in (31, 32):
            if rid == 31:
                answer = req["result"]["answers"]["format"]["answers"][0]
                event("user_message", message=answer)
            else:
                assert req["result"]["decision"] == "decline"
            finish()
    return 0


def main():
    home = Path.home()
    if not (home / ".office-test").is_file() or not Path(__file__).resolve().is_relative_to(home):
        raise SystemExit("Only for temporary test homes")
    args = sys.argv[1:]
    codex = Path(sys.argv[0]).name == "codex"
    if args == (["login", "status"] if codex else ["login", "--status"]):
        return int((home / ("offline-" + Path(sys.argv[0]).name)).exists())
    if codex and args == ["--version"]:
        print("codex-cli 0.179.0" if (home / "live-client").exists() else "codex-cli 0.178.0")
        return 0
    if args == ["--no-server", "models"]:
        print("gemini-sample-high    Gemini Sample (High)")
        print("gemini-sample-low     Gemini Sample (Low)")
        print("gemini-mini           Gemini Mini")
        print("unsupported           Ignored")
        return 0
    if Path.cwd().name.startswith("office-side-"):
        raw = sys.stdin.read()
        prompt = raw if codex else json.loads(raw)["message"]["content"]
        assert prompt and prompt not in args
        assert os.environ["CUDA_VISIBLE_DEVICES"] == ""
        assert os.environ["NVIDIA_VISIBLE_DEVICES"] == "void"
        if codex:
            assert "--ephemeral" in args and "--ignore-user-config" in args
            assert args[args.index("--sandbox")+1] == "read-only" and "resume" not in args
        else:
            assert "--conversation" not in args and args[args.index("--mode")+1] == "plan"
        write(home / "side-observed.jsonl", prompt=prompt, args=args, cwd=str(Path.cwd()))
        if "WAIT-SIDE" in prompt:
            time.sleep(50)
        if "FAIL-SIDE" in prompt:
            print("PRIVATE diagnostic", file=sys.stderr)
            return 1
        answer = ("桌面端响应时间缩短了。手机端尚未验证。\n\n"
                  "| 版本 | 耗时（ms） |\n| --- | ---: |\n| 初版 | 186 |\n| 当前版 | 58 |")
        if codex:
            emit(type="thread.started", thread_id=str(uuid.uuid4()))
            emit(type="item.completed", item=dict(type="reasoning", text="PRIVATE"))
            emit(type="item.completed", item=dict(type="command_execution", aggregated_output="PRIVATE"))
            emit(type="item.completed", item=dict(type="agent_message", phase="final_answer", text=answer))
            emit(type="turn.completed", usage=dict(input_tokens=86, output_tokens=39))
        else:
            emit(event="step_update", step_update=dict(step_type="tool_call", text_delta="PRIVATE"))
            emit(event="result", result=dict(status="SUCCESS", response=answer, usage=dict(total_tokens=43)))
        return 0
    assert Path.cwd().is_relative_to(home)
    assert "TEST_PRIVATE_VARIABLE" not in os.environ
    if codex and args[:2] == ["app-server", "--stdio"]:
        return live(home, args)
    raw = sys.stdin.read()
    prompt = raw if codex else json.loads(raw)["message"]["content"]
    assert prompt not in args
    flag = "resume" if codex else "--conversation"
    sid = args[args.index(flag)+1] if flag in args else str(uuid.uuid4())
    write(home / "observed.jsonl", args=args, cwd=str(Path.cwd()), sid=sid, prompt=prompt)
    now = int(time.time())
    answer = "已完成离线核对。\n\n- 第一项通过\n- 第二项通过\n\n<img id=\"untrusted\" src=none> 是纯文本。"
    if prompt.startswith("FAIL"):
        print("401 unauthorized. PRIVATE details", file=sys.stderr)
        return 1
    if codex:
        path = home / ".codex/sessions" / f"rollout-{sid}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)

        def event(typ, **data):
            write(path, timestamp=now, type="event_msg", payload=dict(type=typ, **data))

        if not path.exists():
            write(path, timestamp=now, type="session_meta", payload=dict(id=sid, cwd=str(Path.cwd())))
        model = args[args.index("-m")+1] if "-m" in args else "sample-mini"
        config = dict(args[i+1].split("=", 1) for i, arg in enumerate(args) if arg == "-c")
        if "service_tier" in config:
            speed = "priority" if config["service_tier"] == '"fast"' else None
            event("thread_settings_applied", thread_settings={"service_tier": speed})
        write(path, timestamp=now, type="turn_context",
              payload={"model": model, "effort": json.loads(config.get("model_reasoning_effort", '""'))})
        event("task_started", turn_id="sample")
        event("user_message", message=prompt)
        event("agent_message", message="正在核对第二项。", phase="commentary")
        emit(type="thread.started", thread_id=sid)
        emit(type="item.completed", item=dict(type="reasoning", text="PRIVATE"))
        emit(type="item.completed", item=dict(type="agent_message", channel="analysis", text="PRIVATE"))
        emit(type="item.completed", item=dict(type="command_execution", aggregated_output="PRIVATE"))
        emit(type="item.completed", item=dict(type="agent_message", text="正在核对第二项。"))
        if prompt.startswith("ORPHAN"):
            # Keep the pipes open after the group leader has gone.
            if os.fork():
                return 0
            import signal
            signal.signal(signal.SIGINT, signal.SIG_IGN)
            (home / "waiting-child").touch()
            time.sleep(30)
            return 1
        try:
            time.sleep(50 if prompt.startswith("WAIT") else .15)
        except KeyboardInterrupt:
            event("turn_aborted", turn_id="sample")
            return 130
        event("agent_message", message=answer, phase="final_answer")
        event("task_complete", turn_id="sample", last_agent_message=answer)
        emit(type="item.completed", item=dict(type="agent_message", text=answer))
        emit(type="turn.completed", usage=dict(input_tokens=42, cached_input_tokens=20, output_tokens=8))
    else:
        path = (home / ".gemini/antigravity/brain" / sid /
                ".system_generated/logs/transcript_full.jsonl")
        path.parent.mkdir(parents=True, exist_ok=True)
        write(path, type="USER_INPUT", source="USER_EXPLICIT", content=prompt, created_at=now)
        write(path, type="PLANNER_RESPONSE", source="MODEL", created_at=now, content=answer,
              input_tokens=10, output_tokens=2, model=args[args.index("--model")+1], status="DONE")
        emit(event="init", conversation_id=sid)
        if prompt.startswith("WAIT"):
            for _ in range(500):
                if (home / "continue").exists():
                    break
                time.sleep(.04)
        emit(event="step_update", step_update=dict(step_type="tool_call", text_delta="PRIVATE"))
        for i, part in enumerate([answer[:5], answer[5:]]):
            emit(event="step_update", step_update=dict(step_index=1, step_type="agent_response",
                                                      text_delta=part, state="DONE" if i else "RUNNING"))
        emit(event="result", result=dict(response=answer, status="SUCCESS", usage=dict(total_tokens=12)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
