"""qipu.bench —— 读谱吞吐与额外内存基准（Python 标准库，与 src/qipu/bench.mjs 同口径）。

指标口径与 JS 版一致：
  * 预热 4000 手后计时解析 N 手；
  * 速度 = N / 解析秒数（取多次运行最佳），门槛 80000 手/秒；
  * 内存 = 大谱解析前后进程 VmRSS 增量（MiB），门槛 60 MiB。
"""
from __future__ import annotations

import gc
import os
import time
from typing import Any

from .core import parse_record

SPEED_THRESHOLD = 80_000
MEMORY_THRESHOLD_MIB = 60.0


def generate_bench_record(moves: int, size: int = 8, with_numbers: bool = True) -> str:
    cols = "abcdefghijklmnopqrstuvwxyz"[:size]
    out = [f"@board {size}"]
    line: list[str] = []

    def flush() -> None:
        if line:
            out.append(" ".join(line))
            line.clear()

    for i in range(moves):
        side = "B" if i % 2 == 0 else "W"
        x = (i * 7 + (i >> 3)) % size
        y = (i * 3 + (i >> 5)) % size
        atom = f"{side}{cols[x]}{y + 1}"
        if with_numbers and i % 2 == 0:
            line.append(f"{i // 2 + 1}.")
        line.append(atom)
        if len(line) >= 12:
            flush()
    flush()
    return "\n".join(out)


def rss_kib() -> int:
    try:
        with open("/proc/self/status", "r", encoding="ascii") as fh:
            for row in fh:
                if row.startswith("VmRSS:"):
                    return int(row.split()[1])
    except OSError:
        return 0
    return 0


def mib(kib: int) -> float:
    return round(kib / 1024 * 100) / 100


def run_benchmark(moves: int = 200_000, runs: int = 1) -> dict[str, Any]:
    text = generate_bench_record(moves)
    data = text.encode("utf-8")
    nbytes = len(data)

    parse_record(generate_bench_record(4000))  # 预热
    gc.collect()

    rss0 = rss_kib()
    samples: list[dict] = []
    tree = None
    for _ in range(runs):
        t0 = time.perf_counter()
        tree = parse_record(text)
        t1 = time.perf_counter()
        seconds = t1 - t0
        samples.append({
            "ms": round(seconds * 1000, 3),
            "movesPerSec": round(moves / seconds),
        })
    rss1 = rss_kib()

    best = max(samples, key=lambda s: s["movesPerSec"])
    rss_delta_mib = mib(rss1 - rss0)
    result = {
        "runtime": "python",
        "python": __import__("sys").version.split()[0],
        "moves": moves,
        "bytes": nbytes,
        "samples": samples,
        "bestMovesPerSec": best["movesPerSec"],
        "bestMs": best["ms"],
        "rssBeforeMiB": mib(rss0),
        "rssAfterMiB": mib(rss1),
        "rssDeltaMiB": rss_delta_mib,
        "treeMoveCount": tree.move_count if tree is not None else 0,
        "thresholdMovesPerSec": SPEED_THRESHOLD,
        "thresholdExtraMemoryMiB": MEMORY_THRESHOLD_MIB,
    }
    result["speedPass"] = result["bestMovesPerSec"] >= SPEED_THRESHOLD
    result["memoryPass"] = rss_delta_mib <= MEMORY_THRESHOLD_MIB
    result["pass"] = result["speedPass"] and result["memoryPass"]
    return result


def format_report(r: dict[str, Any]) -> str:
    lines = [
        f"QIPU Python 基准（Python {r['python']}，单核）",
        f"谱例: {r['moves']:,} 手 / {r['bytes']:,} 字节，解析出 {r['treeMoveCount']:,} 个手节点",
        f"吞吐: {r['bestMovesPerSec']:,} 手/秒（最佳 {r['bestMs']} ms）"
        f"  门槛 {r['thresholdMovesPerSec']:,}  →  {'PASS' if r['speedPass'] else 'FAIL'}",
        f"RSS: {r['rssBeforeMiB']} → {r['rssAfterMiB']} MiB，增量 {r['rssDeltaMiB']} MiB"
        f"  门槛 ≤ {r['thresholdExtraMemoryMiB']} MiB  →  {'PASS' if r['memoryPass'] else 'FAIL'}",
        f"结论: {'指标达标' if r['pass'] else '指标未达标'}",
    ]
    return "\n".join(lines)
