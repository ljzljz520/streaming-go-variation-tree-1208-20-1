"""`python3 -m qipu` —— 复盘桌命令行（与 bin/qipu.mjs 同命令集）。"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Optional

from .acceptance import run_acceptance
from .bench import run_benchmark
from .core import parse_record
from .courseware import (
    build_courseware,
    generate_question_bank,
    question_fingerprint,
    run_courseware_benchmark,
)
from .sample import LEAVES_FIXTURE_PATH, REPO_ROOT, SAMPLE_RECORD

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".qipu": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
}


def _load_record(args: argparse.Namespace) -> tuple[str, Path]:
    file_arg = getattr(args, "file", None)
    if file_arg:
        path = Path(file_arg).expanduser().resolve()
        return path.read_text(encoding="utf-8"), path
    return SAMPLE_RECORD, (REPO_ROOT / "sample" / "sample.qipu")


def cmd_accept(_args: argparse.Namespace) -> int:
    report = run_acceptance()
    for c in report["checks"]:
        print(f"{'PASS' if c['ok'] else 'FAIL'}  {c['name']}  ({c['ms']}ms)")
        if not c["ok"]:
            print(f"       {c['error']}")
        elif c.get("detail") is not None:
            summary = json.dumps(c["detail"], ensure_ascii=False)
            if len(summary) <= 220:
                print(f"       {summary}")
    print(f"\n{report['passed']}/{report['total']} 项验收通过 — "
          f"{'全部符合' if report['ok'] else '存在失败'}")
    return 0 if report["ok"] else 1


def cmd_leaves(args: argparse.Namespace) -> int:
    text, path = _load_record(args)
    tree = parse_record(text)
    expect_file: Optional[Path] = None
    if args.expect:
        expect_file = Path(args.expect).expanduser().resolve()
    elif path.name == "sample.qipu":
        expect_file = LEAVES_FIXTURE_PATH
    expected = json.loads(expect_file.read_text(encoding="utf-8")) if expect_file and expect_file.exists() else None

    print(f"谱文件: {path}")
    print(f"棋盘: {tree.size}x{tree.size}  手数: {tree.move_count}  谱线: {len(tree.lines)}\n")
    failures = 0
    for leaf in tree.leaf_diagrams():
        print(f"叶节点 path=[{','.join(map(str, leaf['path']))}]")
        print("\n".join(leaf["diagram"]))
        if expected is not None:
            fx = next((f for f in expected["leaves"] if f["path"] == leaf["path"]), None)
            if fx is None:
                print("  [WARN] 夹具中无此路径\n")
            elif fx["diagram"] == leaf["diagram"]:
                print(f"  [MATCH] {fx['name']}\n")
            else:
                failures += 1
                print(f"  [MISMATCH] {fx['name']}\n期望:\n" + "\n".join(fx["diagram"]) + "\n")
        else:
            print()
    if expected is not None:
        if failures == 0:
            print("所有叶节点盘面与手摆图一致。")
            return 0
        print(f"{failures} 个叶节点不一致。")
        return 1
    return 0


def cmd_parse(args: argparse.Namespace) -> int:
    text, path = _load_record(args)
    tree = parse_record(text)
    print(f"文件: {path}")
    print(f"棋盘: {tree.size}x{tree.size}  手数: {tree.move_count}")
    for line in tree.lines:
        moves = " ".join(tree.node(nid)["text"] for nid in line["nodes"])
        if line["id"] == 0:
            fork = "根"
        else:
            fork = f"分叉点 node#{line['forkNode']}({tree.node(line['forkNode'])['text']})"
        print(f"线 L{line['id']} 深度{line['depth']} 挂于 {fork}: {moves}")
    print("\n叶节点祖先序列:")
    for leaf in tree.enumerate_leaves():
        print(f"  [{','.join(map(str, leaf['path']))}]")
    return 0


def cmd_bench(args: argparse.Namespace) -> int:
    r = run_benchmark(moves=args.moves, runs=args.runs)
    print("棋谱读谱基准（Python 标准库，单核）")
    print(f"  运行时        : Python {r['python']}")
    print(f"  手数          : {r['moves']:,}")
    print(f"  谱文大小      : {r['bytes'] / 1024:.1f} KiB")
    for s in r["samples"]:
        print(f"  解析耗时      : {s['ms']} ms -> {s['movesPerSec']:,} 手/秒")
    print(f"  最佳吞吐      : {r['bestMovesPerSec']:,} 手/秒（门槛 "
          f"{r['thresholdMovesPerSec']:,}） {'PASS' if r['speedPass'] else 'FAIL'}")
    print(f"  RSS 增量      : {r['rssDeltaMiB']} MiB（门槛 "
          f"{r['thresholdExtraMemoryMiB']} MiB） {'PASS' if r['memoryPass'] else 'FAIL'}")
    print(f"  结论          : {'指标达标' if r['pass'] else '指标未达标'}")
    return 0 if r["pass"] else 1


def cmd_courseware(args: argparse.Namespace) -> int:
    text, path = _load_record(args)
    spec: dict = {"line": args.line}
    if args.stops:
        spec["stops"] = [int(s) for s in args.stops.split(",") if s.strip()]
    cw = build_courseware(text, spec)
    print(f"课件: {cw['id']}（谱文件 {path}）")
    print(f"谱线 L{cw['lineId']}（深度 {cw['lineDepth']}）· {len(cw['moves'])} 手 · "
          f"{len(cw['segments'])} 个播放分段 · {len(cw['questions'])} 道关键手题")
    for seg in cw["segments"]:
        lock = f"（答对 {seg['lockedBy']} 后解锁）" if seg["lockedBy"] else "（开篇即播）"
        print(f"  分段{seg['index']} {lock}: {' '.join(m['text'] for m in seg['moves'])}")
    for q in cw["questions"]:
        side = "黑方" if q["sideToMove"] == "B" else "白方"
        print(f"\n题 {q['id']}：第 {q['moveIndex'] + 1} 手被挡住，轮到 {side} 走")
        print("\n".join(q["diagram"]))
        print(f"  可点击候选: {' / '.join(c['text'] for c in q['candidates'])}")
        print(f"  答案: {q['answer']['text']} · 遮住的后续 {len(q['masked'])} 手: "
              f"{' '.join(m['text'] for m in q['masked'])}")
    return 0


def cmd_cwbench(args: argparse.Namespace) -> int:
    r = run_courseware_benchmark(sets=args.sets, workers=args.workers)
    print("课件产出基准（双核并行，可点击课件）")
    print(f"  课件套数        : {r['sets']}（实际产出 {r['built']}）")
    print(f"  并行进程        : {r['workers']}")
    print(f"  总耗时          : {r['ms']} ms -> {r['setsPerSec']:,} 套/秒")
    print(f"  校验和          : {r['checksum']}")
    print(f"  结论            : 门槛 < {r['thresholdMs']} ms，{'PASS' if r['pass'] else 'FAIL'}")
    return 0 if r["pass"] else 1


def cmd_cwbank(_args: argparse.Namespace) -> int:
    r = generate_question_bank()
    bank, questions, pairs = r["bank"], r["questions"], r["collisionPairs"]
    print(f"题库: {len(bank)} 题 · 同貌异手对 {len(pairs)} 组")
    own = sum(1 for q in questions if bank.score(q["id"], q["answer"]["text"])["correct"])
    cross = sum(
        1 for q in questions for o in questions
        if o["id"] != q["id"] and bank.score(o["id"], q["answer"]["text"])["correct"]
    )
    fingerprints = {question_fingerprint(q) for q in questions}
    print(f"  自答正确        : {own}/{len(bank)}")
    print(f"  交叉误判        : {cross}（任何一题的答案拿去判其他题均不得分）")
    print(f"  指纹互异        : {len(fingerprints)}/{len(bank)}（轮到哪方+盘面）")
    a, b = pairs[0]
    qa, qb = bank.get(a), bank.get(b)
    print(f"  样例同貌对      : {a}（{qa['sideToMove']} 走，答 {qa['answer']['text']}） vs "
          f"{b}（{qb['sideToMove']} 走，答 {qb['answer']['text']}）")
    ok = own == len(bank) and cross == 0 and len(fingerprints) == len(bank)
    print(f"  结论            : {'判分不串，PASS' if ok else '存在串题，FAIL'}")
    return 0 if ok else 1


def cmd_serve(args: argparse.Namespace) -> int:
    import functools
    from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

    root = REPO_ROOT
    index = root / "dist" / "review-desk.html"
    if not index.exists():
        index = root / "src" / "web" / "index.html"

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *hargs, **hkwargs):
            super().__init__(*hargs, directory=str(root), **hkwargs)

        def do_GET(self):  # noqa: N802
            if self.path in ("/", "/index.html"):
                self.path = "/" + index.relative_to(root).as_posix()
            return super().do_GET()

        def guess_type(self, path):  # noqa: D401
            suffix = Path(path).suffix.lower()
            return MIME.get(suffix, super().guess_type(path))

        def log_message(self, fmt, *fargs):
            sys.stderr.write(f"[qipu-serve] {self.address_string()} {fmt % fargs}\n")

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    url_index = "/dist/review-desk.html" if (root / "dist" / "review-desk.html").exists() else "/src/web/index.html"
    print(f"复盘桌已启动: http://{args.host}:{args.port}/ （入口 {url_index}）")
    print("Ctrl+C 停止")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m qipu", description="棋谱复盘桌 QIPU 工具链")
    sub = parser.add_subparsers(dest="command")

    p_leaves = sub.add_parser("leaves", help="输出叶节点盘面并与手摆图比对")
    p_leaves.add_argument("file", nargs="?", default=None)
    p_leaves.add_argument("--expect", default=None)
    p_leaves.set_defaults(func=cmd_leaves)

    p_parse = sub.add_parser("parse", help="打印谱线结构与叶路径")
    p_parse.add_argument("file", nargs="?", default=None)
    p_parse.set_defaults(func=cmd_parse)

    p_bench = sub.add_parser("bench", help="吞吐与内存基准")
    p_bench.add_argument("--moves", type=int, default=200_000)
    p_bench.add_argument("--runs", type=int, default=1)
    p_bench.set_defaults(func=cmd_bench)

    p_cw = sub.add_parser("courseware", help="抠出谱线生成讲解课件（关键手答题关卡）")
    p_cw.add_argument("file", nargs="?", default=None)
    p_cw.add_argument("--line", type=int, default=0)
    p_cw.add_argument("--stops", default="")
    p_cw.set_defaults(func=cmd_courseware)

    p_cwbench = sub.add_parser("cwbench", help="双核课件产出基准（< 1.4 秒）")
    p_cwbench.add_argument("--sets", type=int, default=500)
    p_cwbench.add_argument("--workers", type=int, default=2)
    p_cwbench.set_defaults(func=cmd_cwbench)

    p_cwbank = sub.add_parser("cwbank", help="核验 40 题题库：同貌异手判分不串")
    p_cwbank.set_defaults(func=cmd_cwbank)

    p_serve = sub.add_parser("serve", help="启动静态复盘桌服务器")
    p_serve.add_argument("--port", type=int, default=8123)
    p_serve.add_argument("--host", default="127.0.0.1")
    p_serve.set_defaults(func=cmd_serve)

    p_accept = sub.add_parser("accept", help="运行全套验收")
    p_accept.set_defaults(func=cmd_accept)
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "func", None):
        parser.print_help()
        return 0 if args.command is None else 2
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
