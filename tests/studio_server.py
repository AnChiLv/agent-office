"""Browser test and screenshot fixture. All tasks, clients and logs are local samples."""
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import time
import uuid

import fake_clients

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import app, codex, gemini, workspaces
from server.library import Library


def fixture(home):
    state = app.state_folder(home)
    fake_clients.install(home)
    if "--live" in sys.argv:
        (home / "live-client").touch()
    for project, path, label in (("Atlas", "star-map", "星图实验室"), ("Album", "album", "拾光相册"),
                                 ("旅行手册", "guide", "旅行手册")):
        folder = home / path
        folder.mkdir()
        if project == "Atlas":
            examples = folder / "报告"
            examples.mkdir()
            (examples / "星图说明 01.md").write_text("fixture body only")
            (folder / "index.py").touch()
            (folder / ".hidden").touch()
            (folder / "private.key").touch()
        workspaces.register(state, project, folder, label, primary=project != "旅行手册", writable=project == "Atlas")
    now = int(time.time())
    samples = {"codex": [], "gemini": []}

    def task(provider, project, title, summary, status, minutes, tokens, parent=""):
        sid = str(uuid.uuid4())
        model = "sample-pro" if provider == "codex" else "gemini-sample-high"
        row = dict(id=sid, source="Codex" if provider == "codex" else "Antigravity",
                   title=title, summary=summary, status=status, project=project, tokens=tokens, parentId=parent,
                   inCurrentTurn=bool(parent), model=model, speed="default", effort="medium", cwd="",
                   createdAt=now-5400-minutes*60, updatedAt=now-minutes*60)
        samples[provider].append(row)
        return sid

    task("codex", "Atlas", "优化星图渲染", "缩放时已不再掉帧，正在检查低分辨率屏幕上的标注。", "running", 0, 42800)
    main = samples["codex"][0]["id"]
    task("codex", "Atlas", "检查星座标签", "正在校对星座名称。", "running", 1, 1800, main)
    task("codex", "Atlas", "测试缩放交互", "完成了四档缩放的检查。", "done", 3, 1250, main)
    task("gemini", "Atlas", "夜间主题配色", "深蓝底色和暖白标注已经通过可读性检查。", "done", 12, 24800)
    task("gemini", "Album", "制作春日影集", "已按日期排好 36 张照片，正在给每个章节选择封面。", "running", 2, 31800)
    task("gemini", "Album", "整理照片", "已完成分组。", "done", 4, 3400, samples["gemini"][-1]["id"])
    historical = task("codex", "Album", "校对照片说明", "发现 3 条缺少拍摄地点的说明，已列出清单。", "done", 18, 6200)
    for i, project in enumerate(("旅行手册", "日志看板", "花园设计", "周末电台", "播客转写", "晨间通讯", "活动日历", "日记", "天气", "团队周报")):
        status = ["waiting", "running", "error", "done", "done"][i % 5] if i < 5 else "done"
        task("gemini" if i%2 else "codex", project, "整理文档", "已整理文档。", status, i+30, 2500)
    log = home / ".codex/sessions" / f"rollout-{historical}.jsonl"
    log.parent.mkdir(parents=True)
    fake_clients.write(log, type="session_meta", payload=dict(id=historical, cwd=str(home / "album")))
    for i in range(22):
        stamp = now-3600+i*100
        text = "已检查第 %d 组照片。" % (i+1) if i != 21 else "发现 3 条缺少拍摄地点的说明，已列出清单。"
        for kind, message in (("user_message", "请核对第 %d 组照片。" % (i+1)), ("agent_message", text)):
            fake_clients.write(log, timestamp=stamp, type="event_msg", payload=dict(type=kind, message=message))

    figure_id = None
    if "--figures" in sys.argv:
        project = home / "star-map"
        (project / "报告/首页 01.png").write_bytes((Path(__file__).resolve().parents[1] / "docs/home.png").read_bytes())
        figure_id = str(uuid.uuid4())
        report = log.with_name(f"rollout-{figure_id}.jsonl")
        fake_clients.write(report, type="session_meta", payload=dict(id=figure_id, cwd=str(project)))
        fake_clients.write(report, type="turn_context", payload=dict(model="sample-pro", effort="medium"))
        for path, prompt, reply in (
            (report, "怎样把「旅行手册」加到首页，又不改变前两个项目的顺序？",
             "打开「布置首页」，把「旅行手册」拖到 **03**，再点「保存首页」。前两个项目会留在原位。\n\n"
             "![首页项目 · 第三个位置可用](报告/首页 01.png)"),
            (log, "检查相册项目以外的图片。", "![外部参考](https://images.invalid/example.png)\n\n"
             "![其他项目](../star-map/报告/首页 01.png)\n\n![本项目未找到](报告/首页 01.png)"),
        ):
            fake_clients.write(path, timestamp=now-66, type="event_msg", payload=dict(type="user_message", message=prompt))
            fake_clients.write(path, timestamp=now-60, type="event_msg", payload=dict(type="agent_message", message=reply))
            fake_clients.write(path, timestamp=now-60, type="event_msg", payload=dict(type="task_complete"))

    report_titles = {}
    if "--reports" in sys.argv:
        results = ("缩放响应时间从 186 ms 降至 58 ms，缩短约 69%。内存占用减少了 76 MB。"
                   "本次只测了桌面端，手机端尚未验证。\n\n"
                   "| 版本 | 响应时间（ms） | 内存占用（MB） |\n"
                   "| --- | ---: | ---: |\n"
                   "| 初版 | 186 | 248 |\n"
                   "| 第一轮 | 124 | 216 |\n"
                   "| 第二轮 | 83 | 195 |\n"
                   "| 当前版 | 58 | 172 |")
        for title, prompt, reply, tokens in (
            ("星图缩放性能测试", "用四轮测试结果汇报一下缩放优化效果。", results, 4260),
            ("校对亮星名称", "请统一图例中的亮星名称。", "亮星图例已统一使用中文名，英文名保留在详情里。南天星区还需复核。", 850),
        ):
            sid = str(uuid.uuid4())
            report_titles[sid] = title
            path = log.with_name(f"rollout-{sid}.jsonl")
            fake_clients.write(path, type="session_meta", payload=dict(id=sid, cwd=str(home / "star-map"), timestamp=now-300))
            fake_clients.write(path, type="turn_context", payload=dict(model="sample-pro", effort="medium"))
            fake_clients.write(path, timestamp=now-120, type="event_msg", payload=dict(type="user_message", message=prompt))
            fake_clients.write(path, timestamp=now-60, type="event_msg", payload=dict(type="agent_message", message=reply))
            fake_clients.write(path, timestamp=now-60, type="event_msg",
                               payload=dict(type="token_count", info=dict(total_token_usage=dict(total_tokens=tokens))))
            fake_clients.write(path, timestamp=now-60, type="event_msg", payload=dict(type="task_complete"))

    def records(engine, collector):
        actual = collector(home)
        present = {r["id"] for r in actual}
        if engine == "codex":
            for r in actual:
                if r["id"] in report_titles:
                    r.update(project="Atlas", title=report_titles[r["id"]])
                if r["id"] == figure_id:
                    r.update(project="Atlas", title="调整首页房间顺序")
                if r["id"] == historical:
                    if r["status"] == "unknown":
                        r.update(next(v for v in samples["codex"] if v["id"] == historical))
                    else:
                        r.update(project="Album", title="校对照片说明")
        return [r for r in samples[engine] if r["id"] not in present] + actual

    sources = {"codex": lambda _: records("codex", codex.collect),
               "gemini": lambda _: records("gemini", gemini.collect)}
    return Library(home, state, sources, ttl=.03)


if __name__ == "__main__":
    if os.getuid() == 0:
        raise SystemExit("Please run the browser fixture as a regular Linux user.")
    with TemporaryDirectory() as folder:
        with app.OfficeServer(0, fixture(Path(folder).resolve()), "fixture-only") as httpd:
            print(f"http://127.0.0.1:{httpd.server_port}/", flush=True)
            try:
                httpd.serve_forever()
            except KeyboardInterrupt:
                pass
            finally:
                for job in httpd.hub.jobs.values():
                    job.stop()
