"""qipu.acceptance —— 任务描述的端到端验收（与 src/qipu/acceptance.mjs 同场景）。"""
from __future__ import annotations

import json
import random
import time
from typing import Any, Callable

from .core import (
    FeedParser,
    cut_around_brackets,
    parse_record,
    replay_byte_by_byte,
    replay_chunks,
)
from .courseware import (
    COURSEWARE_DEMO_RECORD,
    CoursewareBuilder,
    build_courseware,
    generate_question_bank,
    question_fingerprint,
)
from .desk import ReviewDesk, path_key, run_jump_choreography
from .sample import HAND_DIAGRAMS, SAMPLE_FIXTURE, SAMPLE_RECORD


def _diagram_map(tree) -> dict[str, list[str]]:
    return {path_key(leaf["path"]): leaf["diagram"] for leaf in tree.leaf_diagrams()}


def assert_hand_diagrams(tree) -> None:
    got = _diagram_map(tree)
    if len(got) != len(SAMPLE_FIXTURE["leaves"]):
        raise AssertionError(f"叶节点数 {len(got)}，手摆图 {len(SAMPLE_FIXTURE['leaves'])}")
    for fx in SAMPLE_FIXTURE["leaves"]:
        key = path_key(fx["path"])
        diag = got.get(key)
        if diag is None:
            raise AssertionError(f"缺少叶节点路径 {key}（{fx['name']}）")
        if diag != fx["diagram"]:
            raise AssertionError(
                f"叶 {key} 盘面与手摆图不一致\n得到:\n" + "\n".join(diag)
                + "\n应为:\n" + "\n".join(fx["diagram"])
            )


def scripted_isolation() -> dict:
    tree = parse_record(SAMPLE_RECORD)
    desk = ReviewDesk(tree, main_index=3)
    if path_key(desk.main_path) != "0/0/0/0":
        raise AssertionError("初始主谱游标应为 Wd5 [0,0,0,0]")

    desk.open_branch_line(1)
    desk.line_step(1)
    desk.line_step(1)
    desk.line_step(1)
    g1_pos = list(desk.view_path)
    if path_key(g1_pos) != "0/0/0/0/0/0/1/0":
        raise AssertionError(f"G1 位置错误: {g1_pos}")

    desk.open_branch_line(2)
    desk.line_step(1)
    g2_pos = list(desk.view_path)
    if path_key(g2_pos) != "0/0/0/0/0/0/0/0":
        raise AssertionError(f"G2 位置错误: {g2_pos}")

    desk.open_branch_line(3)
    desk.line_step(1)
    g3_pos = list(desk.view_path)
    if path_key(g3_pos) != "0/0/0/0/0/0/0/0/0/0":
        raise AssertionError(f"G3 位置错误: {g3_pos}")

    desk.return_to_fork()
    desk.open_branch_line(3)
    if path_key(desk.view_path) != path_key(g3_pos):
        raise AssertionError("重复访问 G3 未恢复签出位置")

    desk.open_branch_line(2)
    if path_key(desk.view_path) != path_key(g2_pos):
        raise AssertionError("重复访问 G2 未恢复签出位置")

    desk.open_branch_line(3)
    if path_key(desk.view_path) != path_key(g3_pos):
        raise AssertionError("再次访问 G3 位置被覆盖")

    if path_key(desk.main_path) != "0/0/0/0":
        raise AssertionError("旁支访问覆盖了主谱读谱状态")

    desk.main_step(1)
    if path_key(desk.main_path) != "0/0/0/0/1":
        raise AssertionError("主谱步进位置错误")

    desk.open_branch_line(1)
    if path_key(desk.view_path) != path_key(g1_pos):
        raise AssertionError("主谱移动后 G1 签出位置丢失/被覆盖")
    if path_key(desk.main_path) != "0/0/0/0/1":
        raise AssertionError("打开旁支改变了主谱游标")

    state = desk.to_json()
    restored = ReviewDesk.restore(tree, json.loads(json.dumps(state)))
    if json.dumps(restored.snapshot(), sort_keys=True) != json.dumps(state, sort_keys=True):
        raise AssertionError("会话快照序列化/恢复不一致")
    return {"g1Pos": g1_pos, "g2Pos": g2_pos, "g3Pos": g3_pos, "mainPath": list(desk.main_path)}


def random_walk_invariants(iterations: int = 1500, seed: int = 20261212) -> dict:
    tree = parse_record(SAMPLE_RECORD)
    desk = ReviewDesk(tree, main_index=-1)
    rng = random.Random(seed)
    all_paths = [tree.path_of(i) for i in range(1, tree.node_count)]
    main_index_model = -1
    main_total = len(tree.lines[0]["nodes"])

    for i in range(iterations):
        op = rng.randrange(8)
        if op == 0:
            desk.main_step(1)
            main_index_model = min(main_total - 1, main_index_model + 1)
        elif op == 1:
            desk.main_step(-1)
            main_index_model = max(-1, main_index_model - 1)
        elif op == 2:
            desk.main_go_to(rng.randrange(main_total))
            main_index_model = desk.main_index
        elif op == 3:
            desk.open_branch_line(1 + rng.randrange(3))
        elif op == 4:
            on_main = desk.view_line_id == 0
            delta = 1 if rng.random() < 0.5 else -1
            desk.line_step(delta)
            if on_main:
                main_index_model = max(-1, min(main_total - 1, main_index_model + delta))
        elif op == 5:
            desk.return_to_fork()
        elif op == 6:
            desk.show_main()
        else:
            desk.jump_to(rng.choice(all_paths))

        tree.resolve_path(desk.view_path)
        if desk.main_index != main_index_model:
            raise AssertionError(
                f"随机游走第 {i} 步后 mainIndex 被意外改变: {desk.main_index} != {main_index_model}"
            )
        if path_key(desk.main_path) != path_key(desk._main_path()):
            raise AssertionError("mainPath 与 mainIndex 不一致")
        for c in desk.snapshot()["checkouts"]:
            node_id = tree.resolve_path(c["path"])
            if c["index"] >= 0 and tree.line_at(node_id) != c["lineId"]:
                raise AssertionError(f"签出 {c['key']} 的节点不属于线 {c['lineId']}")
        back = ReviewDesk.restore(tree, desk.to_json())
        if json.dumps(back.snapshot(), sort_keys=True) != json.dumps(desk.snapshot(), sort_keys=True):
            raise AssertionError(f"随机游走第 {i} 步快照往返不一致")

    probes = []
    for line_id in (1, 2, 3, 2, 1, 3):
        desk.open_branch_line(line_id)
        probes.append({"lineId": line_id, "path": list(desk.view_path)})
    return {"iterations": iterations, "probes": probes, "checkouts": len(desk.snapshot()["checkouts"])}


def _check(name: str, fn: Callable[[], Any]) -> dict:
    started = time.perf_counter()
    try:
        detail = fn()
        return {"name": name, "ok": True, "ms": round((time.perf_counter() - started) * 1000, 3),
                "detail": detail if detail is not None else None, "error": None}
    except Exception as exc:  # noqa: BLE001 - 验收报告需要收集所有失败
        return {"name": name, "ok": False, "ms": round((time.perf_counter() - started) * 1000, 3),
                "detail": None, "error": f"{type(exc).__name__}: {exc}"}


def run_acceptance() -> dict:
    checks: list[dict] = []
    reference = parse_record(SAMPLE_RECORD)

    def c_layers():
        depths = [line["depth"] for line in reference.lines]
        if len(reference.lines) != 4 or max(depths) != 3:
            raise AssertionError(f"lines={len(reference.lines)} depths={depths}")
        return {"lines": len(reference.lines), "depths": depths}

    def c_whole():
        assert_hand_diagrams(reference)

    def c_cut():
        chunks = cut_around_brackets(SAMPLE_RECORD)
        tree = replay_chunks(chunks)
        if tree.dump() != reference.dump():
            raise AssertionError("切分重播树结构与整谱解析不一致")
        assert_hand_diagrams(tree)
        return {"chunks": len(chunks)}

    def c_char():
        tree = replay_byte_by_byte(SAMPLE_RECORD)
        if tree.dump() != reference.dump():
            raise AssertionError("逐字符重播树结构不一致")
        assert_hand_diagrams(tree)
        return {"chars": len(SAMPLE_RECORD)}

    def c_utf8():
        data = SAMPLE_RECORD.encode("utf-8")
        parser = FeedParser()
        for b in data:
            parser.feed(b)
        tree = parser.end()
        if tree.dump() != reference.dump():
            raise AssertionError("逐 UTF-8 字节重播树结构不一致")
        assert_hand_diagrams(tree)
        return {"bytes": len(data)}

    def c_random():
        for seed in (1, 2, 3, 7, 11, 42, 100, 2024, 2026, 31337, 88888, 120820):
            rng = random.Random(seed)
            chunks = []
            i = 0
            while i < len(SAMPLE_RECORD):
                n = 1 + rng.randrange(9)
                chunks.append(SAMPLE_RECORD[i:i + n])
                i += n
            tree = replay_chunks(chunks)
            if tree.dump() != reference.dump():
                raise AssertionError(f"种子 {seed} 的随机分块重播不一致")
        return {"seeds": 12}

    def c_pending():
        p = FeedParser()
        p.feed("1. Bd")
        if p.pending_atom != "Bd":
            raise AssertionError(f"pendingAtom={p.pending_atom}")
        p.feed("4 We4")
        tree = p.end()
        if tree.move_count != 2 or tree.node(1)["text"] != "Bd4" or tree.node(2)["text"] != "We4":
            raise AssertionError("跨片段手原子提交失败")
        return {"pending": "Bd"}

    def c_jump():
        r = run_jump_choreography(reference, SAMPLE_RECORD)
        failures = []
        if not r["isoBeforeResolve"]:
            failures.append("同形旁支访问未发生在跳转落实之前")
        if not r["isoVisitedCorrectly"]:
            failures.append(f"同形旁支路径错误: {r['navOrder']}")
        if not r["finalPathMatchesTarget"]:
            failures.append(f"最终路径 {r['desk'].view_path} != 目标 {r['mainBf3Path']}")
        if not r["mainCursorPreserved"]:
            failures.append(f"主谱游标被覆盖: {r['desk'].main_path}")
        if not r["boardMatchesReference"]:
            failures.append("活树重放棋盘与参考树不一致")
        if path_key(r["checkoutIsoPath"] or []) != path_key(r["isoRootPath"]):
            failures.append("同形旁支签出位置未记录")
        if r["openDepthAtInjection"] != 3:
            failures.append(f"注入时应有 3 个未闭合分支，实际 {r['openDepthAtInjection']}")
        if failures:
            raise AssertionError("；".join(failures))
        return {
            "navOrder": r["navOrder"],
            "isoPath": r["isoRootPath"],
            "targetPath": r["mainBf3Path"],
            "openDepthAtInjection": r["openDepthAtInjection"],
        }

    checks.append(_check("样例含恰好三层括号变化（4 条线，最大深度 3）", c_layers))
    checks.append(_check("整谱解析：4 个叶节点盘面与手摆图逐格一致", c_whole))
    checks.append(_check("括号前后切分后分段重播：树结构与叶图一致", c_cut))
    checks.append(_check("逐字符（字节）重播：树结构与叶图一致", c_char))
    checks.append(_check("逐 UTF-8 字节喂入（含中文注释）：结果一致", c_utf8))
    checks.append(_check("多种随机切分（1..9 字符块，12 个种子）：结果稳定", c_random))
    checks.append(_check("半截手原子可跨 feed 保持（Bd | 4 → Bd4）", c_pending))
    checks.append(_check("跳转时序：先访问同形旁支，补内层尾符，再落实主谱目标", c_jump))
    checks.append(_check("手工谱表验收：重复访问中主谱游标与旁支签出互不覆盖", scripted_isolation))
    checks.append(_check("随机操作 1500 步：路径可验证、状态不串、快照可往返", random_walk_invariants))

    def c_bad_path():
        try:
            reference.resolve_path([0, 0, 9])
        except Exception as exc:  # noqa: BLE001
            if type(exc).__name__ == "PathError":
                return {"rejected": [0, 0, 9]}
            raise
        raise AssertionError("越界路径未抛出 PathError")

    checks.append(_check("非法祖先序列被拒绝（PathError）", c_bad_path))

    def c_courseware_splits():
        spec = {"line": 1, "stops": [1, 3]}
        reference = json.dumps(build_courseware(COURSEWARE_DEMO_RECORD, spec),
                               sort_keys=True, ensure_ascii=False)
        text = COURSEWARE_DEMO_RECORD
        # 演示谱必须真的含有括号与转义序列，否则下方枚举覆盖不到这些断点类型。
        parens = sum(1 for ch in text if ch in "()")
        escapes = sum(1 for i in range(len(text) - 1)
                      if text[i] == "\\" and text[i + 1] in "{}\\")
        if parens == 0 or escapes == 0:
            raise AssertionError("演示谱缺少括号或转义序列，断点枚举失去意义")
        for i in range(1, len(text)):
            builder = CoursewareBuilder(spec)
            builder.feed(text[:i])
            builder.feed(text[i:])
            got = json.dumps(builder.end(), sort_keys=True, ensure_ascii=False)
            if got != reference:
                raise AssertionError(f"断点 {i}/{len(text)} 处课件与整读不一致")
        byte_builder = CoursewareBuilder(spec)
        for b in text.encode("utf-8"):
            byte_builder.feed(b)
        if json.dumps(byte_builder.end(), sort_keys=True, ensure_ascii=False) != reference:
            raise AssertionError("逐字节喂入的课件与整读不一致")
        return {"splits": len(text) - 1, "parens": parens, "escapes": escapes,
                "bytes": len(text.encode('utf-8'))}

    checks.append(_check("课件断点枚举：括号与转义评语内每个断点重播，题面/轮走方/遮住后续与整读分毫不差",
                         c_courseware_splits))

    def c_question_bank():
        r = generate_question_bank()
        bank, questions, pairs = r["bank"], r["questions"], r["collisionPairs"]
        if len(bank) != 40:
            raise AssertionError(f"题库应为 40 题，实际 {len(bank)}")
        if len(pairs) != 20:
            raise AssertionError(f"同貌对应为 20，实际 {len(pairs)}")
        for a, b in pairs:
            qa, qb = bank.get(a), bank.get(b)
            if qa["diagram"] != qb["diagram"]:
                raise AssertionError(f"{a}/{b} 盘面不同")
            if qa["sideToMove"] == qb["sideToMove"]:
                raise AssertionError(f"{a}/{b} 轮到同一方")
            if question_fingerprint(qa) == question_fingerprint(qb):
                raise AssertionError(f"{a}/{b} 指纹相同")
        own = sum(1 for q in questions if bank.score(q["id"], q["answer"]["text"])["correct"])
        cross = sum(
            1 for q in questions for o in questions
            if o["id"] != q["id"] and bank.score(o["id"], q["answer"]["text"])["correct"]
        )
        if own != 40:
            raise AssertionError(f"自答对题数 {own}/40")
        if cross != 0:
            raise AssertionError(f"交叉判分出现 {cross} 次串题")
        return {"questions": len(bank), "collisionPairs": len(pairs), "own": own, "cross": cross}

    checks.append(_check("题库 40 题：外观相同但轮到不同方走的局面判分不串", c_question_bank))

    passed = sum(1 for c in checks if c["ok"])
    return {"ok": passed == len(checks), "total": len(checks), "passed": passed, "checks": checks}
