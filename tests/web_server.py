"""Self-contained browser fixture. Never touch the caller's real accounts or IDE."""
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import time
import signal

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import app
from server.library import Library

now = int(time.time())
projects = ['示例工作室', '一间很长很长名称的测试办公室 / Alpha', '分析组', '对比实验', '创意工坊', '流体模拟', '移动实验室', '封存项目']


def example(i, provider, project, status, parent=""):
    return {
        "provider": provider, "id": f"ticket-{i}", "parentId": parent,
        "source": "Codex" if provider == "codex" else "Antigravity",
        "model": "local-model", "cwd": "/workspace/test",
        "title": f"测试任务 {i}" if i != 6 else 'HTML 测试 <div id="xss-test">文本</div>',
        "project": project, "createdAt": now-i*460, "updatedAt": now-i*60,
        "status": status, "statusReason": "测试的本地状态",
        "summary": "准确率变化 -3.5%。尚未达到统计显著。" if i != 1 else "校验随机种子。未通过初次测试。",
        "tokens": None if i == 6 else 10000+i, "usage": {"input": 9800, "cached": 1200, "output": 200+i},
        "lastMessage": f"演示完整回复 {i}。末行有 <img src=no alt=x>，应显示为普通文本。",
        "archived": i == 29,
    }


def rows(provider):
    records=[
        example(0, "codex", projects[0], "done"),
        example(1, "codex", projects[0], "running", "ticket-0"),
        example(2, "gemini", projects[0], "waiting"),
        example(3, "gemini", projects[0], "error", "ticket-2"),
        example(4, "gemini", projects[1], "running"),
        example(5, "codex", projects[1], "unknown"),
        example(6, "gemini", projects[2], "paused"),
    ]
    records.extend(example(i, "codex" if i%2 else "gemini", projects[2+i%5], "done") for i in range(7,29))
    records.append(example(29,"codex",projects[-1],"done"))
    return [r for r in records if r["provider"]==provider]


if __name__ == "__main__":
    with TemporaryDirectory() as folder:
        root = Path(folder)
        sources={p: (lambda _home, k=p: rows(k)) for p in ("codex","gemini")}
        db=Library(root,root / "state",sources,ttl=.5)
        with app.OfficeServer(0,db,"office-test-only") as httpd:
            print(f"http://127.0.0.1:{httpd.server_port}/",flush=True)
            try:
                httpd.serve_forever()
            except KeyboardInterrupt:
                pass
