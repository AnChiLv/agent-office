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
        dict(slug="sample-pro", display_name="Sample Pro", default_reasoning_level="medium",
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


def main():
    home = Path.home()
    if not (home / ".office-test").is_file() or not Path(__file__).resolve().is_relative_to(home):
        raise SystemExit("Only for temporary test homes")
    args = sys.argv[1:]
    codex = Path(sys.argv[0]).name == "codex"
    if args == (["login", "status"] if codex else ["login", "--status"]):
        return int((home / ("offline-" + Path(sys.argv[0]).name)).exists())
    if args == ["--no-server", "models"]:
        print("gemini-sample-high    Gemini Sample (High)")
        print("gemini-sample-low     Gemini Sample (Low)")
        print("gemini-mini           Gemini Mini")
        print("unsupported           Ignored")
        return 0
    assert Path.cwd().is_relative_to(home)
    assert "TEST_PRIVATE_VARIABLE" not in os.environ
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
        emit(event="step_update", step_update=dict(step_type="tool_call", text_delta="PRIVATE"))
        for i, part in enumerate([answer[:5], answer[5:]]):
            emit(event="step_update", step_update=dict(step_index=1, step_type="agent_response",
                                                      text_delta=part, state="DONE" if i else "RUNNING"))
        emit(event="result", result=dict(response=answer, status="SUCCESS", usage=dict(total_tokens=12)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
