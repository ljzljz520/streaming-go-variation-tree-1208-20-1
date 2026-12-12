"""qipu.courseware —— 局面讲解课件（与 src/qipu/courseware.mjs 同语义）。

从增量传入的棋谱里抠出指定谱线，在关键手处设答题关卡（题面 + 轮到哪方 +
可点击候选），答对才放行被遮住的后续片段。判分一律按题目 id 取钥匙，
同貌异手的局面绝不串答案。
"""
from __future__ import annotations

import math
import time
from typing import Any, Iterable, Optional

from .core import (
    BLACK,
    EMPTY,
    WHITE,
    FeedParser,
    PathError,
    QipuSyntaxError,
    coord_of,
    encode_move,
)

COURSEWARE_FORMAT = "qipu-courseware-1"

# 演示谱：主线 + 两层变例，评语内刻意混入 \{ \} \\ 转义与多字节字符。
COURSEWARE_DEMO_RECORD = (
    "{ 课件演示谱：主线加两层变例，评语含 \\{ \\} \\\\ 转义 }\n"
    "@board 8\n"
    "1. Bd4 { 黑方占中 \\{要点\\}：落子前先看两侧 \\} 与 \\\\ 写法 } We4\n"
    "2. Bc3 Wd5 { 白方应手 }\n"
    "( 3. Bf4 { 变例一：侧翼展开 } We6\n"
    "  ( 4. Bg2 { 变例二：再分一层 } Wh3 )\n"
    "  4. Be3 Wc6 { 变例一收尾 }\n"
    ")\n"
    "3. Bf3 Wc5\n"
    "4. Bg6 Wh7 { 终局 }\n"
)


# ---------- 确定性散列与随机数（与 JS 镜像同算法，跨运行时一致） ----------

def fnv1a(text: Any) -> int:
    h = 0x811C9DC5
    for ch in str(text):
        h ^= ord(ch)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def fnv1a_hex(text: Any) -> str:
    return f"{fnv1a(text):08x}"


def mulberry32(seed: int):
    state = {"a": seed & 0xFFFFFFFF}

    def rand() -> float:
        a = (state["a"] + 0x6D2B79F5) & 0xFFFFFFFF
        state["a"] = a
        t = ((a ^ (a >> 15)) * (a | 1)) & 0xFFFFFFFF
        t = ((t + ((t ^ (t >> 7)) * (t | 61) & 0xFFFFFFFF)) & 0xFFFFFFFF) ^ t
        t = (t ^ (t >> 14)) & 0xFFFFFFFF
        return t / 4294967296

    return rand


# ---------- 课件装配 ----------

def _side_letter(side: int) -> str:
    return "B" if side == BLACK else "W"


def _resolve_line_id(tree, spec: dict) -> int:
    path = spec.get("path")
    if path is not None:
        node_id = tree.resolve_path(path)  # 非法序列抛 PathError
        if node_id == 0:
            raise PathError("路径指向虚拟根，未落在任何谱线手上", list(path))
        return tree.line_at(node_id)
    return spec.get("line", 0)


def _collect_notes(events: Optional[list]) -> dict[int, str]:
    note_by_node: dict[int, str] = {}
    for e in events or []:
        if e.get("type") != "comment":
            continue
        text = e["text"].strip()
        if not text:
            continue
        at = e["at"]
        note_by_node[at] = f"{note_by_node[at]}\n{text}" if at in note_by_node else text
    return note_by_node


def _move_ref(m: dict) -> dict:
    return {"index": m["index"], "text": m["text"], "side": m["side"], "note": m["note"]}


def _build_candidates(tree, board, parent_id: int, correct_id: int,
                      side_to_move: str, qid: str, size: int) -> list[dict]:
    siblings = [tree.node(cid) for cid in tree.child_ids(parent_id)]
    taken = {n["code"] for n in siblings}
    candidates = [
        {"text": n["text"], "x": n["x"], "y": n["y"], "code": n["code"],
         "correct": n["id"] == correct_id}
        for n in siblings
    ]
    rand = mulberry32(fnv1a(qid))
    side = BLACK if side_to_move == "B" else WHITE
    empties = []
    for i, v in enumerate(board.cells):
        if v != EMPTY:
            continue
        x, y = i % size, i // size
        code = encode_move(side, x, y, size)
        if code not in taken:
            empties.append({"text": coord_of(side, x, y), "x": x, "y": y,
                            "code": code, "correct": False})
    for i in range(len(empties) - 1, 0, -1):
        j = math.floor(rand() * (i + 1))
        empties[i], empties[j] = empties[j], empties[i]
    while len(candidates) < 3 and empties:
        candidates.append(empties.pop())
    for i in range(len(candidates) - 1, 0, -1):
        j = math.floor(rand() * (i + 1))
        candidates[i], candidates[j] = candidates[j], candidates[i]
    return candidates


def assemble_courseware(tree, events: Optional[list], spec: Optional[dict] = None) -> dict:
    spec = spec or {}
    line_id = _resolve_line_id(tree, spec)
    if line_id < 0 or line_id >= len(tree.lines):
        raise QipuSyntaxError(f"课件谱线不存在: L{line_id}")
    line = tree.lines[line_id]
    if not line["nodes"]:
        raise QipuSyntaxError(f"谱线 L{line_id} 没有手，无法制作课件")

    note_by_node = _collect_notes(events)
    moves = []
    for index, nid in enumerate(line["nodes"]):
        n = tree.node(nid)
        moves.append({
            "index": index,
            "id": nid,
            "path": tree.path_of(nid),
            "text": n["text"],
            "side": _side_letter(n["side"]),
            "x": n["x"],
            "y": n["y"],
            "code": n["code"],
            "note": note_by_node.get(nid, ""),
        })

    stops = sorted({s for s in spec.get("stops", [])})
    for s in stops:
        if not isinstance(s, int) or isinstance(s, bool) or s < 0 or s >= len(moves):
            raise QipuSyntaxError(f"关键手序号越界: {s}（谱线 L{line_id} 共 {len(moves)} 手）")

    # 课件 id 只依赖谱树内容与评语（不依赖断包方式），重放一致则 id 一致。
    dump = tree.dump()
    hash_source = "#".join([
        str(tree.size),
        ",".join(map(str, dump["code"])),
        ",".join(map(str, dump["parent"])),
        "|".join(f"{e['at']}:{e['text']}" for e in (events or []) if e.get("type") == "comment"),
        f"L{line_id}",
        ".".join(map(str, stops)),
    ])
    cw_id = f"cw-{fnv1a_hex(hash_source)}-L{line_id}"

    questions = []
    for j, move_index in enumerate(stops):
        move = moves[move_index]
        parent_id = line["forkNode"] if move_index == 0 else line["nodes"][move_index - 1]
        parent_path = [] if parent_id == 0 else tree.path_of(parent_id)
        board = tree.board_at_node(parent_id)
        qid = f"{cw_id}-q{j}"
        questions.append({
            "id": qid,
            "moveIndex": move_index,
            "path": parent_path,  # 题面定位：可验证祖先序列
            "diagram": board.diagram(),  # 题面盘面（关键下一手之前）
            "plies": board.plies,
            "sideToMove": move["side"],  # 当前轮到哪方走 = 被挡住那手的执子方
            "candidates": _build_candidates(tree, board, parent_id, move["id"],
                                            move["side"], qid, tree.size),
            "answer": {"text": move["text"], "x": move["x"], "y": move["y"], "code": move["code"]},
            "masked": [_move_ref(m) for m in moves[move_index:]],  # 遮住的后续：答对才放行
        })

    segments: list[dict] = []
    cursor = 0
    for j, s in enumerate(stops):
        if s > cursor:
            segments.append({
                "index": len(segments),
                "moves": [_move_ref(m) for m in moves[cursor:s]],
                "lockedBy": None if j == 0 else questions[j - 1]["id"],
            })
        cursor = s
    if cursor < len(moves):
        segments.append({
            "index": len(segments),
            "moves": [_move_ref(m) for m in moves[cursor:]],
            "lockedBy": questions[-1]["id"] if stops else None,
        })

    return {
        "format": COURSEWARE_FORMAT,
        "id": cw_id,
        "boardSize": tree.size,
        "lineId": line_id,
        "lineDepth": line["depth"],
        "forkPath": [] if line["forkNode"] == 0 else tree.path_of(line["forkNode"]),
        "moves": moves,
        "segments": segments,
        "questions": questions,
    }


class CoursewareBuilder:
    """增量课件构建器：任意断包喂入谱文，end() 产出与整盘一次读完分毫不差的课件。"""

    def __init__(self, spec: Optional[dict] = None, size: int = 8):
        self.spec = spec or {}
        self.parser = FeedParser(size=self.spec.get("size", size), record_events=True)

    def feed(self, chunk: Any) -> "CoursewareBuilder":
        self.parser.feed(chunk)
        return self

    def end(self) -> dict:
        self.parser.end()
        return assemble_courseware(self.parser.tree, self.parser.events, self.spec)


def build_courseware(text: str, spec: Optional[dict] = None) -> dict:
    builder = CoursewareBuilder(spec)
    builder.feed(text)
    return builder.end()


# ---------- 判分 ----------

def normalize_attempt_code(attempt: Any, question: dict) -> int:
    size = question.get("boardSize", 8)
    if isinstance(attempt, bool):
        raise QipuSyntaxError("作答必须是手坐标 {x,y}、手文本（如 Bd4）或手编码")
    if isinstance(attempt, int):
        return attempt
    if isinstance(attempt, str):
        token = attempt.strip()
        if len(token) == 3 and token[0] in "BW" and token[1].islower() and token[2].isdigit():
            side = BLACK if token[0] == "B" else WHITE
            return encode_move(side, ord(token[1]) - 97, int(token[2]) - 1, size)
        raise QipuSyntaxError(f"无法识别的作答手: {attempt}")
    if isinstance(attempt, dict):
        if isinstance(attempt.get("code"), int):
            return attempt["code"]
        x, y = attempt.get("x"), attempt.get("y")
        if isinstance(x, int) and isinstance(y, int):
            side = BLACK if question["sideToMove"] == "B" else WHITE
            return encode_move(side, x, y, size)
    raise QipuSyntaxError("作答必须是手坐标 {x,y}、手文本（如 Bd4）或手编码")


def score_attempt(question: dict, attempt: Any) -> dict:
    code = normalize_attempt_code(attempt, question)
    return {
        "questionId": question["id"],
        "correct": code == question["answer"]["code"],
        "expected": question["answer"]["text"],
        "sideToMove": question["sideToMove"],
    }


def question_fingerprint(question: dict) -> str:
    """题目指纹 = 轮到哪方 + 盘面；同貌异手的两题指纹必然不同。"""
    return f"{question['sideToMove']}|{'/'.join(question['diagram'])}"


class QuestionBank:
    def __init__(self, questions: Iterable[dict]):
        self.questions: dict[str, dict] = {}
        for q in questions:
            if q["id"] in self.questions:
                raise QipuSyntaxError(f"题库题目 id 重复: {q['id']}")
            self.questions[q["id"]] = q

    def __len__(self) -> int:
        return len(self.questions)

    def get(self, qid: str) -> dict:
        if qid not in self.questions:
            raise QipuSyntaxError(f"题库中不存在题目: {qid}")
        return self.questions[qid]

    def score(self, question_id: str, attempt: Any) -> dict:
        return score_attempt(self.get(question_id), attempt)

    def collision_groups(self) -> list[list[dict]]:
        """盘面相同（外观一致）的题目分组，用于核验「同貌异手」陷阱题互不串答案。"""
        by_diagram: dict[str, list[dict]] = {}
        for q in self.questions.values():
            by_diagram.setdefault("/".join(q["diagram"]), []).append(q)
        return [g for g in by_diagram.values() if len(g) > 1]


# ---------- 题库：20 组「外观相同、轮到不同方走」的局面，共 40 题 ----------

def generate_question_bank(seed: int = 20261212, pairs: int = 20) -> dict:
    rand = mulberry32(seed)
    used: set[str] = set()
    used_answer_cells: set[int] = set()
    lines = []
    for i in range(pairs):
        while True:
            picked: set[int] = set()
            while len(picked) < 4:
                picked.add(math.floor(rand() * 64))
            cells = list(picked)
            # 题面（A,B）不得跨局面重复；答案格 C 也不得重复，保证 40 个答案编码互异。
            key = f"{cells[0]},{cells[1]}"
            if key not in used and cells[2] not in used_answer_cells:
                break
        used.add(key)
        used_answer_cells.add(cells[2])

        def atom(side: str, cell: int) -> str:
            return f"{side}{chr(97 + cell % 8)}{cell // 8 + 1}"

        A, B, C, D = cells
        lines.append(f"( 1. {atom('B', A)} {atom('W', B)} 2. {atom('B', C)} {atom('W', D)} "
                     f"{{ 局面{i}·黑手关键 }} )")
        lines.append(f"( 1. {atom('W', B)} {atom('B', A)} 2. {atom('W', C)} {atom('B', D)} "
                     f"{{ 局面{i}·白手关键 }} )")
    record = (f"{{ 课件题库：{pairs} 组同貌异手局面，共 {pairs * 2} 题 }}\n"
              f"@board 8\n" + "\n".join(lines) + "\n")

    questions = []
    for line_id in range(1, pairs * 2 + 1):
        cw = build_courseware(record, {"line": line_id, "stops": [2]})
        q = cw["questions"][0]
        q["id"] = f"bank-q{line_id - 1:02d}"
        questions.append(q)

    # 生成即自检：题数、同貌对数、答案编码互异、指纹互异，任何一条不满足直接失败。
    bank = QuestionBank(questions)
    groups = bank.collision_groups()
    if len(questions) != pairs * 2:
        raise AssertionError(f"题数应为 {pairs * 2}，实际 {len(questions)}")
    if len(groups) != pairs or any(len(g) != 2 for g in groups):
        raise AssertionError(f"同貌对数应为 {pairs}，实际 {len(groups)}")
    for g in groups:
        if g[0]["sideToMove"] == g[1]["sideToMove"]:
            raise AssertionError("同貌两题轮到同一方，陷阱构造失败")
    if len({q["answer"]["code"] for q in questions}) != len(questions):
        raise AssertionError("40 题答案编码应互不相同")
    if len({question_fingerprint(q) for q in questions}) != len(questions):
        raise AssertionError("40 题指纹（轮到哪方+盘面）应互不相同")
    return {
        "record": record,
        "questions": questions,
        "bank": bank,
        "collisionPairs": [[q["id"] for q in g] for g in groups],
    }


# ---------- 基准用课件规格生成 ----------

def generate_courseware_spec(seed: int) -> dict:
    rand = mulberry32(seed)
    cells = list(range(64))
    for i in range(len(cells) - 1, 0, -1):
        j = math.floor(rand() * (i + 1))
        cells[i], cells[j] = cells[j], cells[i]

    def atom(side: str, cell: int) -> str:
        return f"{side}{chr(97 + cell % 8)}{cell // 8 + 1}"

    main_cells, branch1, branch2 = cells[:24], cells[24:28], cells[28:32]
    main_moves = [atom("B" if i % 2 == 0 else "W", c) for i, c in enumerate(main_cells)]

    def numbered(lst: list[str], from_ply: int) -> str:
        out = []
        for k, m in enumerate(lst):
            ply = from_ply + k
            out.append(f"{ply // 2 + 1}. {m}" if ply % 2 == 0 else m)
        return " ".join(out)

    def branch_moves(lst: list[int]) -> list[str]:
        return [atom("B" if k % 2 == 0 else "W", c) for k, c in enumerate(lst)]

    text = "\n".join([
        "@board 8",
        f"{{ 课件基准谱 #{seed} }}",
        numbered(main_moves[:8], 0),
        f"( {numbered(branch_moves(branch1), 8)} {{ 变例一讲解 }} )",
        numbered(main_moves[8:10], 8),
        f"( {numbered(branch_moves(branch2), 10)} {{ 变例二讲解 }} )",
        numbered(main_moves[10:], 10),
        "{ 终局评语 }",
    ])
    return {"text": text, "line": 1 + (seed % 2), "stops": [1, 3]}


# ---------- 双核基准：workers 个进程并行产出课件，墙钟计时 ----------

def _build_batch(specs: list[dict]) -> tuple[int, int]:
    acc = 0
    built = 0
    for spec in specs:
        cw = build_courseware(spec["text"], spec)
        acc = (acc + fnv1a(cw["id"])) & 0xFFFFFFFF
        built += 1
    return built, acc


def run_courseware_benchmark(sets: int = 500, workers: int = 2) -> dict:
    specs = [generate_courseware_spec(1000 + i) for i in range(sets)]
    chunks = [specs[k::workers] for k in range(workers)]

    started = time.perf_counter()
    if workers > 1:
        from multiprocessing import Pool

        with Pool(workers) as pool:
            results = pool.map(_build_batch, chunks)
    else:
        results = [_build_batch(chunk) for chunk in chunks]
    ms = (time.perf_counter() - started) * 1000

    built = sum(r[0] for r in results)
    checksum = 0
    for r in results:
        checksum ^= r[1]
    return {
        "runtime": "python",
        "sets": sets,
        "workers": workers,
        "built": built,
        "ms": round(ms, 1),
        "setsPerSec": round(sets / (ms / 1000)) if ms > 0 else 0,
        "checksum": checksum,
        "thresholdMs": 1400,
        "pass": built == sets and ms < 1400,
    }
