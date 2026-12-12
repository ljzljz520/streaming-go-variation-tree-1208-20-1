"""qipu —— 分段吃进棋谱的复盘桌核心（Python 标准库实现，与 src/qipu/core.mjs 同语义）。

QPF-1 谱式见同目录上层 sample/sample.qipu：
  @board N        棋盘边长（默认 8，坐标列 a.. 行 1..N，N<=9）
  { 注释 }         可跨行 UTF-8 注释；\{ \} \\ 为转义（评语可含花括号与反斜杠）
  1. Bd4 We4      手 = B/W + 列字母 + 行数字（3 字符原子）；数字序号按注解跳过
  ( ... )         括号开合变例分支，可嵌套
"""
from __future__ import annotations

import codecs
from array import array
from dataclasses import dataclass
from typing import Any, Iterable, Optional

EMPTY = 0
BLACK = 1
WHITE = 2
MOVE_BASE = 1024


class QipuSyntaxError(Exception):
    def __init__(self, message: str, at: Optional[int] = None):
        super().__init__(message)
        self.name = "QipuSyntaxError"
        self.at = at


class PathError(Exception):
    def __init__(self, message: str, path: Optional[list] = None):
        super().__init__(message)
        self.name = "PathError"
        self.path = path or []


def encode_move(side: int, x: int, y: int, size: int = 8) -> int:
    return side * MOVE_BASE + y * size + x


def decode_code(code: int, size: int = 8) -> dict:
    side = code // MOVE_BASE
    cell = code % MOVE_BASE
    return {"side": side, "x": cell % size, "y": cell // size}


def coord_of(side: int, x: int, y: int) -> str:
    return f"{'B' if side == BLACK else 'W'}{chr(97 + x)}{y + 1}"


class Board:
    def __init__(self, size: int = 8):
        self.size = size
        self.cells = bytearray(size * size)
        self.plies = 0

    def in_bounds(self, x: int, y: int) -> bool:
        return (
            isinstance(x, int)
            and isinstance(y, int)
            and 0 <= x < self.size
            and 0 <= y < self.size
        )

    def place(self, side: int, x: int, y: int) -> "Board":
        if not self.in_bounds(x, y):
            raise QipuSyntaxError(f"坐标越界: {x},{y}")
        i = y * self.size + x
        if self.cells[i] != EMPTY:
            raise QipuSyntaxError(f"落点已存在棋子: {coord_of(side, x, y)}")
        self.cells[i] = side
        self.plies += 1
        return self

    def at(self, x: int, y: int) -> int:
        return self.cells[y * self.size + x]

    def clone(self) -> "Board":
        b = Board(self.size)
        b.cells = bytearray(self.cells)
        b.plies = self.plies
        return b

    def equals(self, other: object) -> bool:
        return (
            isinstance(other, Board)
            and other.size == self.size
            and bytes(self.cells) == bytes(other.cells)
        )

    def diagram(self, empty: str = ".", black: str = "B", white: str = "W") -> list[str]:
        rows = []
        for y in range(self.size):
            row = []
            for x in range(self.size):
                v = self.cells[y * self.size + x]
                row.append(black if v == BLACK else white if v == WHITE else empty)
            rows.append("".join(row))
        return rows

    @staticmethod
    def replay(size: int, codes: Iterable[int]) -> "Board":
        board = Board(size)
        for code in codes:
            if code == 0:
                continue
            info = decode_code(code, size)
            board.place(info["side"], info["x"], info["y"])
        return board


class ScoreTree:
    """紧凑变异树：六列 array('i') + 每条谱线的节点 id 列表。"""

    def __init__(self, size: int = 8):
        self.size = size
        self.p_parent = array("i", [-1])
        self.p_code = array("i", [0])
        self.p_first = array("i", [-1])
        self.p_next = array("i", [-1])
        self.p_main = array("i", [0])
        self.p_line = array("i", [-1])
        self.node_count = 1
        # line: {"id", "depth", "forkNode", "rootNode", "nodes": [ids]}
        self.lines: list[dict] = [
            {"id": 0, "depth": 0, "forkNode": 0, "rootNode": 0, "nodes": []}
        ]
        self.move_count = 0

    def parent_at(self, node_id: int) -> int:
        return self.p_parent[node_id]

    def code_at(self, node_id: int) -> int:
        return self.p_code[node_id]

    def main_at(self, node_id: int) -> int:
        return self.p_main[node_id]

    def line_at(self, node_id: int) -> int:
        return self.p_line[node_id]

    def add_node(self, parent: int, code: int, main: bool, line: int) -> int:
        node_id = self.node_count
        self.node_count += 1
        self.p_parent.append(parent)
        self.p_code.append(code)
        self.p_first.append(-1)
        self.p_next.append(-1)
        self.p_main.append(1 if main else 0)
        self.p_line.append(line)
        if self.p_first[parent] == -1:
            self.p_first[parent] = node_id
        else:
            c = self.p_first[parent]
            while self.p_next[c] != -1:
                c = self.p_next[c]
            self.p_next[c] = node_id
        self.move_count += 1
        return node_id

    def child_ids(self, node_id: int) -> list[int]:
        out = []
        c = self.p_first[node_id]
        while c != -1:
            out.append(c)
            c = self.p_next[c]
        return out

    def child_at(self, node_id: int, ordinal: int) -> int:
        c = self.p_first[node_id]
        k = 0
        while c != -1 and k < ordinal:
            c = self.p_next[c]
            k += 1
        return c

    def ordinal_of(self, parent: int, child: int) -> int:
        k = 0
        c = self.p_first[parent]
        while c != -1:
            if c == child:
                return k
            c = self.p_next[c]
            k += 1
        return -1

    def node(self, node_id: int) -> dict:
        if node_id < 0 or node_id >= self.node_count:
            raise PathError(f"节点不存在: {node_id}", [])
        if node_id == 0:
            return {
                "id": 0, "parent": -1, "code": 0, "side": EMPTY, "x": -1, "y": -1,
                "main": False, "line": -1, "text": "",
            }
        info = decode_code(self.p_code[node_id], self.size)
        return {
            "id": node_id,
            "parent": self.p_parent[node_id],
            "code": self.p_code[node_id],
            "side": info["side"],
            "x": info["x"],
            "y": info["y"],
            "text": coord_of(info["side"], info["x"], info["y"]),
            "main": self.p_main[node_id] == 1,
            "line": self.p_line[node_id],
        }

    def resolve_path(self, path: list[int]) -> int:
        if not isinstance(path, (list, tuple)):
            raise PathError("路径必须是数组", list(path) if isinstance(path, str) else [])
        node_id = 0
        for ordinal in path:
            if not isinstance(ordinal, int) or isinstance(ordinal, bool) or ordinal < 0:
                raise PathError(f"非法路径序号: {ordinal}", list(path))
            nxt = self.child_at(node_id, ordinal)
            if nxt == -1:
                raise PathError(f"祖先序列无法验证: {'.'.join(map(str, path))}", list(path))
            node_id = nxt
        return node_id

    def try_resolve_path(self, path: list[int]) -> Optional[int]:
        try:
            return self.resolve_path(path)
        except PathError:
            return None

    def path_of(self, node_id: int) -> list[int]:
        path: list[int] = []
        cur = node_id
        guard = 0
        while cur != 0:
            guard += 1
            if guard > self.node_count + 2:
                raise PathError("祖先链成环", [])
            p = self.p_parent[cur]
            ordinal = self.ordinal_of(p, cur)
            if ordinal < 0:
                raise PathError(f"节点 {cur} 不在父节点子链中", [])
            path.insert(0, ordinal)
            cur = p
        return path

    def ancestor_codes(self, node_id: int) -> list[int]:
        codes = []
        cur = node_id
        while cur != 0:
            codes.append(self.p_code[cur])
            cur = self.p_parent[cur]
        codes.reverse()
        return codes

    def board_at_node(self, node_id: int) -> Board:
        return Board.replay(self.size, self.ancestor_codes(node_id))

    def board_at_path(self, path: list[int]) -> Board:
        return self.board_at_node(self.resolve_path(path))

    def main_line_nodes(self) -> list[int]:
        return list(self.lines[0]["nodes"])

    def enumerate_leaves(self) -> list[dict]:
        leaves = []
        stack = [(0, [])]
        while stack:
            node_id, path = stack.pop()
            kids = self.child_ids(node_id)
            if not kids:
                if node_id != 0 or self.move_count == 0:
                    leaves.append({"id": node_id, "path": list(path)})
                continue
            for k in range(len(kids) - 1, -1, -1):
                stack.append((kids[k], path + [k]))
        return leaves

    def leaf_diagrams(self) -> list[dict]:
        return [
            {"id": leaf["id"], "path": leaf["path"], "diagram": self.board_at_node(leaf["id"]).diagram()}
            for leaf in self.enumerate_leaves()
        ]

    def dump(self) -> dict:
        return {
            "size": self.size,
            "nodeCount": self.node_count,
            "parent": list(self.p_parent),
            "code": list(self.p_code),
            "firstChild": list(self.p_first),
            "nextSibling": list(self.p_next),
            "isMain": list(self.p_main),
            "lineId": list(self.p_line),
            "lines": [{"id": l["id"], "depth": l["depth"], "forkNode": l["forkNode"],
                       "rootNode": l["rootNode"], "nodes": list(l["nodes"])} for l in self.lines],
        }


WS, COMMENT, COMMENT_ESC, NUM, MOVE, HDR_KEY, HDR_BOARD, HDR_SKIP = (
    "ws", "comment", "commentEsc", "num", "move", "hdrKey", "hdrBoard", "hdrSkip",
)

# 评语转义符：\{ \} \\ 分别产出字面 { } \；反斜杠后接其他字符时反斜杠按字面保留。
COMMENT_ESCAPABLE = frozenset("{}\\")


class FeedParser:
    """增量谱式读取器：任意切分（含逐字节）都可重播。"""

    def __init__(self, tree: Optional[ScoreTree] = None, size: int = 8, record_events: bool = False):
        self.tree = tree or ScoreTree(size)
        self.state = WS
        self.move_chars = ""
        self.num_chars = ""
        self.hdr_key = ""
        self.hdr_num = ""
        self.cur = 0
        self.depth = 0
        self.frames: list[dict] = []
        self.line_stack = [0]
        self._decoder = codecs.getincrementaldecoder("utf-8")(errors="strict")
        self.bytes_fed = 0
        self.chars_fed = 0
        self.record_events = record_events
        self.events: Optional[list] = [] if record_events else None
        self.comment_chars: Optional[list] = None  # record_events 时缓存当前评语字符
        self.closed = False

    @property
    def current_line_id(self) -> int:
        return self.line_stack[-1]

    @property
    def pending_atom(self) -> Optional[str]:
        return self.move_chars if self.state == MOVE else None

    @property
    def open_branch_count(self) -> int:
        return len(self.frames)

    def feed(self, chunk: Any) -> "FeedParser":
        if self.closed:
            raise QipuSyntaxError("解析器已 end，不能再 feed")
        if isinstance(chunk, str):
            text = chunk
            self.chars_fed += len(text)
        elif isinstance(chunk, int):
            text = self._decoder.decode(bytes([chunk]))
            self.bytes_fed += 1
        elif isinstance(chunk, (bytes, bytearray, memoryview)):
            data = bytes(chunk)
            text = self._decoder.decode(data)
            self.bytes_fed += len(data)
        else:
            raise TypeError("feed 只接受 str / bytes / byte int")
        for ch in text:
            self._char(ch)
        return self

    def end(self) -> ScoreTree:
        if self.closed:
            return self.tree
        tail = self._decoder.decode(b"", final=True)
        if tail:
            for ch in tail:
                self._char(ch)
        if self.state == MOVE:
            raise QipuSyntaxError(f'最后一手尚未闭合: "{self.move_chars}"')
        if self.state == HDR_BOARD and self.hdr_num:
            self._apply_board_header()
        if self.frames:
            raise QipuSyntaxError(f"括号未闭合，仍有 {len(self.frames)} 个内层分支")
        self.closed = True
        return self.tree

    def _emit(self, event: dict) -> None:
        if self.record_events:
            self.events.append(event)

    def _apply_board_header(self) -> None:
        n = int(self.hdr_num or "8")
        if not (isinstance(n, int) and 2 <= n <= 9):
            raise QipuSyntaxError(f"@board 只支持 2..9，收到 {self.hdr_num}")
        self.tree.size = n
        self._emit({"type": "header", "key": "board", "value": n})
        self.hdr_num = ""

    def _char(self, ch: str) -> None:
        state = self.state
        if state == COMMENT:
            if ch == "\\":
                self.state = COMMENT_ESC
                return
            if ch == "}":
                self._close_comment()
                return
            if self.comment_chars is not None:
                self.comment_chars.append(ch)
            return
        if state == COMMENT_ESC:
            # 转义状态随实例保持，断包落在反斜杠与转义字符之间也能正确续接。
            if ch in COMMENT_ESCAPABLE:
                if self.comment_chars is not None:
                    self.comment_chars.append(ch)
            elif self.comment_chars is not None:
                self.comment_chars.append("\\")
                self.comment_chars.append(ch)
            self.state = COMMENT
            return
        if state == WS:
            self._ws_char(ch)
            return
        if state == NUM:
            if ch.isdigit() or ch == ".":
                self.num_chars += ch
                return
            self.num_chars = ""
            self.state = WS
            self._ws_char(ch)
            return
        if state == MOVE:
            self.move_chars += ch
            if len(self.move_chars) == 3:
                self._commit_move()
            return
        if state == HDR_KEY:
            if ch.isalpha() and ch.isascii():
                self.hdr_key += ch
            elif ch.isspace():
                self.state = HDR_BOARD if self.hdr_key == "board" else HDR_SKIP
                self.hdr_num = ""
            else:
                self.state = WS
                self._ws_char(ch)
            return
        if state == HDR_BOARD:
            if ch.isdigit():
                self.hdr_num += ch
            else:
                if self.hdr_num:
                    self._apply_board_header()
                self.state = WS
                self._ws_char(ch)
            return
        if state == HDR_SKIP:
            if ch in "\r\n":
                self.state = WS
            return
        self.state = WS
        self._ws_char(ch)

    def _ws_char(self, ch: str) -> None:
        if ch.isspace():
            return
        if ch == "{":
            if self.record_events:
                self.comment_chars = []
            self.state = COMMENT
            return
        if ch == "@":
            self.hdr_key = ""
            self.state = HDR_KEY
            return
        if ch == "(":
            self._open_branch()
            return
        if ch == ")":
            self._close_branch()
            return
        if ch.isdigit() or ch == ".":
            self.num_chars = ch
            self.state = NUM
            return
        if ch in ("B", "W"):
            self.move_chars = ch
            self.state = MOVE
            return
        raise QipuSyntaxError(f"无法识别的谱符 {ch!r}（U+{ord(ch):04x}）")

    def _close_comment(self) -> None:
        # 评语归属于闭合时游标所在节点（其后的第一手尚未出现），用于课件讲解段落。
        if self.record_events:
            self._emit({
                "type": "comment",
                "text": "".join(self.comment_chars) if self.comment_chars is not None else "",
                "at": self.cur,
                "line": self.current_line_id,
                "depth": self.depth,
            })
            self.comment_chars = None
        self.state = WS

    def _commit_move(self) -> None:
        atom = self.move_chars
        side_char, col_char, row_char = atom[0], atom[1], atom[2]
        self.move_chars = ""
        self.state = WS
        size = self.tree.size
        if not ("a" <= col_char <= chr(96 + size)):
            raise QipuSyntaxError(f"列坐标越界: {atom}")
        if not ("1" <= row_char <= chr(48 + size)):
            raise QipuSyntaxError(f"行坐标越界: {atom}（board={size}，单数字行号）")
        side = BLACK if side_char == "B" else WHITE
        x = ord(col_char) - 97
        y = ord(row_char) - 49
        code = side * MOVE_BASE + y * size + x
        line_id = self.current_line_id
        node_id = self.tree.add_node(parent=self.cur, code=code, main=self.depth == 0, line=line_id)
        self.tree.lines[line_id]["nodes"].append(node_id)
        self.cur = node_id
        self._emit({"type": "move", "id": node_id, "text": atom, "side": side, "x": x, "y": y,
                    "depth": self.depth, "line": line_id})

    def _open_branch(self) -> None:
        fork = self.cur
        line_id = len(self.tree.lines)
        self.tree.lines.append({"id": line_id, "depth": self.depth + 1, "forkNode": fork,
                                "rootNode": None, "nodes": []})
        self.frames.append({"fork": fork, "lineId": line_id})
        self.line_stack.append(line_id)
        self.depth += 1
        self._emit({"type": "open", "line": line_id, "forkNode": fork, "depth": self.depth})

    def _close_branch(self) -> None:
        if not self.frames:
            raise QipuSyntaxError('多余的 ")"：没有未闭合的分支')
        frame = self.frames.pop()
        self.line_stack.pop()
        self.depth -= 1
        self.cur = frame["fork"]
        line = self.tree.lines[frame["lineId"]]
        if line["rootNode"] is None and line["nodes"]:
            line["rootNode"] = line["nodes"][0]
        self._emit({"type": "close", "line": frame["lineId"], "forkNode": frame["fork"], "depth": self.depth})


def parse_record(text: str, size: int = 8) -> ScoreTree:
    parser = FeedParser(size=size)
    parser.feed(text)
    return parser.end()


def replay_byte_by_byte(text: str, size: int = 8) -> ScoreTree:
    parser = FeedParser(size=size)
    for ch in text:
        parser.feed(ch)
    return parser.end()


def cut_around_brackets(text: str) -> list[str]:
    cuts = {0, len(text)}
    for i, ch in enumerate(text):
        if ch in "()":
            cuts.add(i)
            cuts.add(i + 1)
    pos = sorted(cuts)
    return [text[pos[k]:pos[k + 1]] for k in range(len(pos) - 1)]


def replay_chunks(chunks: Iterable[str], size: int = 8) -> ScoreTree:
    parser = FeedParser(size=size)
    for chunk in chunks:
        parser.feed(chunk)
    return parser.end()


QipuParser = FeedParser
parse_qipu = parse_record
QipuTree = ScoreTree
