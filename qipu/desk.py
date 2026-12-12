"""qipu.desk —— 复盘桌会话状态机（与 src/qipu/desk.mjs 同语义）。

主谱读谱游标 main_index/main_path 与各分支签出位置 checkouts 分离；
所有定位都通过 ScoreTree.resolve_path 验证祖先序列。
"""
from __future__ import annotations

from typing import Any, Optional

from .core import FeedParser, PathError, ScoreTree


def path_key(path: list[int]) -> str:
    return "/".join(str(x) for x in path) if path else ""


def find_isomorphic_branch(tree: ScoreTree, target_path: list[int]) -> Optional[dict]:
    resolved_len = 0
    while resolved_len < len(target_path) and tree.try_resolve_path(
        target_path[: resolved_len + 1]
    ) is not None:
        resolved_len += 1
    for length in range(resolved_len, 0, -1):
        fork_path = target_path[:length]
        fork_id = tree.try_resolve_path(fork_path)
        if fork_id is None:
            continue
        target_ordinal = target_path[length] if length < len(target_path) else None
        kids = tree.child_ids(fork_id)
        for ordinal, candidate_id in enumerate(kids):
            if ordinal == target_ordinal:
                continue
            if not tree.node(candidate_id)["main"]:
                return {
                    "path": fork_path + [ordinal],
                    "forkPath": list(fork_path),
                    "ordinal": ordinal,
                    "nodeId": candidate_id,
                }
    return None


class ReviewDesk:
    def __init__(self, tree: ScoreTree, main_index: int = -1):
        self.tree = tree
        main_nodes = tree.lines[0]["nodes"]
        self.main_index = max(-1, min(main_index, len(main_nodes) - 1))
        self.main_path = self._main_path()
        self.view_path = list(self.main_path)
        self.view_line_id = 0
        self.view_index = self.main_index
        # branch_root_key -> {"lineId", "path", "index"}
        self.checkouts: dict[str, dict] = {}
        self.nav_log: list[dict] = []
        self.pending_jump: Optional[dict] = None
        self.history: list[dict] = []
        self._log("init", {"path": list(self.view_path)})

    # ---------- 内部工具 ----------

    def _log(self, kind: str, detail: dict) -> dict:
        entry = {"seq": len(self.nav_log), "kind": kind, "order": len(self.nav_log), **detail}
        self.nav_log.append(entry)
        return entry

    def _main_path(self) -> list[int]:
        if self.main_index < 0:
            return []
        return self.tree.path_of(self.tree.lines[0]["nodes"][self.main_index])

    def _branch_root_key(self, line_id: int) -> str:
        line = self.tree.lines[line_id]
        root_id = line["rootNode"] if line["rootNode"] is not None else line["nodes"][0]
        return path_key(self.tree.path_of(root_id))

    def _remember_checkout(self) -> Optional[dict]:
        line_id = self.view_line_id
        if line_id <= 0:
            return None
        key = self._branch_root_key(line_id)
        record = {"lineId": line_id, "path": list(self.view_path), "index": self.view_index}
        self.checkouts[key] = record
        return {"key": key, **record}

    # ---------- 主谱读谱状态 ----------

    def main_step(self, delta: int) -> dict:
        n = len(self.tree.lines[0]["nodes"])
        self.main_index = max(-1, min(n - 1, self.main_index + delta))
        self.main_path = self._main_path()
        self.view_path = list(self.main_path)
        self.view_line_id = 0
        self.view_index = self.main_index
        self._log("main-step", {"delta": delta, "mainIndex": self.main_index, "path": list(self.view_path)})
        return self.snapshot()

    def main_go_to(self, index: int) -> dict:
        n = len(self.tree.lines[0]["nodes"])
        self.main_index = max(-1, min(n - 1, index))
        self.main_path = self._main_path()
        self.view_path = list(self.main_path)
        self.view_line_id = 0
        self.view_index = self.main_index
        self._log("main-goto", {"index": self.main_index, "path": list(self.view_path)})
        return self.snapshot()

    def show_main(self) -> dict:
        self.view_path = list(self.main_path)
        self.view_line_id = 0
        self.view_index = self.main_index
        self._log("show-main", {"path": list(self.view_path)})
        return self.snapshot()

    def main_position(self) -> dict:
        return {"index": self.main_index, "total": len(self.tree.lines[0]["nodes"]),
                "path": list(self.main_path)}

    # ---------- 祖先序列跳转 ----------

    def jump_to(self, path: list[int], reason: str = "jump") -> dict:
        if self.tree.try_resolve_path(path) is None:
            return self._defer_jump(path, reason)
        self._set_view(path, reason=reason)
        self._remember_checkout()
        if self.pending_jump and path_key(self.pending_jump["targetPath"]) == path_key(path):
            self.pending_jump = None
            self._log("jump-resolved", {"path": list(path), "reason": reason})
        return self.snapshot()

    def _defer_jump(self, target_path: list[int], reason: str) -> dict:
        iso = find_isomorphic_branch(self.tree, target_path)
        record = {
            "targetPath": list(target_path),
            "isoPath": list(iso["path"]) if iso else None,
            "status": "deferred",
        }
        self.pending_jump = record
        self._log("jump-request-deferred", {"targetPath": list(target_path), "reason": reason})
        if iso:
            self._set_view(iso["path"], reason="isomorphic-visit")
            self._remember_checkout()
            record["status"] = "visiting-isomorphic"
            self._log("isomorphic-visit", {
                "path": list(iso["path"]),
                "forkPath": list(iso["forkPath"]),
                "targetPath": list(target_path),
            })
        snap = self.snapshot()
        snap["jump"] = record
        return snap

    def flush_pending_jump(self) -> Optional[dict]:
        if not self.pending_jump:
            return None
        target = self.pending_jump["targetPath"]
        if self.tree.try_resolve_path(target) is None:
            return {"status": "waiting", "pending": self.pending_jump}
        self.pending_jump = None
        self._set_view(target, reason="jump-flush")
        self._remember_checkout()
        self._log("jump-resolved", {"path": list(target)})
        return {"status": "resolved", "path": list(target), "snapshot": self.snapshot()}

    # ---------- 旁支签出 / 退回 ----------

    def open_branch_line(self, line_id: int) -> dict:
        line = self.tree.lines[line_id] if 0 <= line_id < len(self.tree.lines) else None
        if line is None:
            raise PathError(f"分支线不存在: {line_id}", [])
        key = self._branch_root_key(line_id)
        saved = self.checkouts.get(key)
        if saved is not None and saved.get("index", -1) >= 0:
            target_path = list(saved["path"])
            self._set_view(target_path, reason="open-branch", line_id=line_id)
        elif saved is not None:
            # 签出停在分歧点（lineStep 回退到 -1 的钳制表示）：
            # 分叉节点属于父线，但此处保持“本分支线上的分叉位”语义，
            # 不能强制用 line_id 去父线节点表里 index。
            fork_id = line["forkNode"]
            self.view_path = [] if fork_id == 0 else self.tree.path_of(fork_id)
            self.view_line_id = line_id
            self.view_index = -1
            self.history.append({"path": list(self.view_path), "reason": "open-branch-fork"})
            self._log("view", {"path": list(self.view_path), "reason": "open-branch-fork",
                               "lineId": line_id})
        else:
            root_id = line["rootNode"] if line["rootNode"] is not None else line["nodes"][0]
            target_path = self.tree.path_of(root_id)
            self._set_view(target_path, reason="open-branch", line_id=line_id)
        self._remember_checkout()
        self._log("checkout", {"lineId": line_id, "key": key, "restored": bool(saved),
                               "path": list(self.view_path), "index": self.view_index})
        return self.snapshot()

    def line_step(self, delta: int) -> dict:
        line = self.tree.lines[self.view_line_id]
        if not line:
            return self.snapshot()
        if line["id"] == 0:
            return self.main_step(delta)
        next_index = max(-1, min(len(line["nodes"]) - 1, self.view_index + delta))
        self.view_index = next_index
        if next_index < 0:
            self.view_path = [] if line["forkNode"] == 0 else self.tree.path_of(line["forkNode"])
        else:
            self.view_path = self.tree.path_of(line["nodes"][next_index])
        self._log("line-step", {"lineId": line["id"], "delta": delta, "index": next_index,
                                "path": list(self.view_path)})
        self._remember_checkout()
        return self.snapshot()

    def return_to_fork(self) -> dict:
        line = self.tree.lines[self.view_line_id]
        if not line or line["id"] == 0:
            return self.show_main()
        fork_path = [] if line["forkNode"] == 0 else self.tree.path_of(line["forkNode"])
        self.view_path = list(fork_path)
        self.view_line_id = self.tree.line_at(line["forkNode"])
        self.view_index = -1
        self._log("return-to-fork", {"lineId": line["id"], "forkPath": list(fork_path)})
        return self.snapshot()

    def _set_view(self, path: list[int], reason: str = "view", line_id: Optional[int] = None) -> int:
        node_id = self.tree.resolve_path(path)
        self.view_path = list(path)
        lid = line_id if line_id is not None else (0 if node_id == 0 else self.tree.line_at(node_id))
        self.view_line_id = lid
        line = self.tree.lines[lid]
        try:
            self.view_index = line["nodes"].index(node_id)
        except ValueError:
            self.view_index = -1  # 虚拟根 0 不属于任何线的节点表，等价于线首之前
        self.history.append({"path": list(path), "reason": reason})
        if len(self.history) > 200:
            self.history.pop(0)
        self._log("view", {"path": list(path), "reason": reason, "lineId": lid})
        return node_id

    def current_board(self):
        return self.tree.board_at_path(self.view_path)

    def current_node(self) -> dict:
        return self.tree.node(self.tree.resolve_path(self.view_path))

    def current_choices(self) -> list[dict]:
        node_id = self.tree.resolve_path(self.view_path)
        current_line_id = self.tree.line_at(node_id)
        choices = []
        for ordinal, child_id in enumerate(self.tree.child_ids(node_id)):
            line_id = self.tree.line_at(child_id)
            line = self.tree.lines[line_id]
            kind = "same-line"
            if line.get("rootNode") == child_id and line.get("forkNode") == node_id:
                kind = "branch-root"
            elif self.tree.main_at(child_id) == 1:
                kind = "main-continuation"
            elif line_id != current_line_id:
                kind = "other-line"
            choices.append({
                "ordinal": ordinal,
                "path": self.tree.path_of(child_id),
                "node": self.tree.node(child_id),
                "lineId": line_id,
                "isMain": self.tree.main_at(child_id) == 1,
                "kind": kind,
            })
        return choices

    def snapshot(self) -> dict:
        return {
            "mainIndex": self.main_index,
            "mainPath": list(self.main_path),
            "viewPath": list(self.view_path),
            "viewLineId": self.view_line_id,
            "viewIndex": self.view_index,
            "checkouts": [
                {"key": key, "lineId": v["lineId"], "path": list(v["path"]), "index": v["index"]}
                for key, v in self.checkouts.items()
            ],
            "pendingJump": (
                {
                    "targetPath": list(self.pending_jump["targetPath"]),
                    "isoPath": list(self.pending_jump["isoPath"]) if self.pending_jump["isoPath"] else None,
                    "status": self.pending_jump["status"],
                }
                if self.pending_jump
                else None
            ),
        }

    def to_json(self) -> dict:
        return self.snapshot()

    @classmethod
    def restore(cls, tree: ScoreTree, state: dict) -> "ReviewDesk":
        desk = cls(tree, main_index=state["mainIndex"])
        desk.main_path = list(state["mainPath"])
        desk.view_path = list(state["viewPath"])
        desk.view_line_id = state["viewLineId"]
        desk.view_index = state["viewIndex"]
        desk.checkouts = {
            c["key"]: {"lineId": c["lineId"], "path": list(c["path"]), "index": c["index"]}
            for c in state.get("checkouts", [])
        }
        desk.pending_jump = dict(state["pendingJump"]) if state.get("pendingJump") else None
        return desk


def run_jump_choreography(tree: ScoreTree, record_text: str) -> dict:
    main_bf3_path = tree.path_of(tree.lines[0]["nodes"][4])
    iso_line = tree.lines[1]
    iso_root_id = iso_line["rootNode"] if iso_line["rootNode"] is not None else iso_line["nodes"][0]
    iso_root_path = tree.path_of(iso_root_id)

    marker = "Ba3 Wb6"
    marker_at = record_text.index(marker)
    close_at = record_text.index(")", marker_at + len(marker))

    parser = FeedParser()
    live_tree = parser.tree
    stages = []
    fed = 0

    def feed_range(end: int) -> None:
        nonlocal fed
        for i in range(fed, end):
            parser.feed(record_text[i])
        fed = end

    feed_range(close_at)
    pending_at_injection = parser.pending_atom
    open_depth_injection = parser.open_branch_count
    desk = ReviewDesk(live_tree, main_index=3)
    jump_result = desk.jump_to(list(main_bf3_path))
    stages.append({
        "stage": "jump-request",
        "pendingAtom": pending_at_injection,
        "openDepth": open_depth_injection,
        "jumpStatus": jump_result.get("jump", {}).get("status", "resolved") if "jump" in jump_result else "resolved",
    })
    stages.append({
        "stage": "after-iso-visit",
        "viewPath": list(desk.view_path),
        "expectedIsoPath": list(iso_root_path),
        "mainPath": list(desk.main_path),
        "mainCursorExpected": [0, 0, 0, 0],
    })

    parser.feed(record_text[close_at])
    fed = close_at + 1
    desk.flush_pending_jump()
    feed_range(len(record_text))
    parser.end()
    flush = desk.flush_pending_jump()
    stages.append({
        "stage": "tail-and-rest",
        "tail": ")",
        "flushStatus": flush.get("status") if flush else None,
        "finalPath": list(desk.view_path),
    })

    order = [e["kind"] for e in desk.nav_log]
    iso_index = order.index("isomorphic-visit") if "isomorphic-visit" in order else -1
    resolved_index = max(i for i, k in enumerate(order) if k == "jump-resolved") if "jump-resolved" in order else -1
    live_board = desk.current_board().diagram()
    ref_board = tree.board_at_path(main_bf3_path).diagram()
    checkout_key = desk._branch_root_key(1)
    iso_log_entry = next((e for e in desk.nav_log if e["kind"] == "isomorphic-visit"), None)

    return {
        "mainBf3Path": list(main_bf3_path),
        "isoRootPath": list(iso_root_path),
        "stages": stages,
        "navOrder": order,
        "isoBeforeResolve": iso_index >= 0 and resolved_index >= 0 and iso_index < resolved_index,
        "isoVisitedCorrectly": path_key(iso_log_entry["path"] if iso_log_entry else []) == path_key(iso_root_path),
        "finalPathMatchesTarget": path_key(desk.view_path) == path_key(main_bf3_path),
        "mainCursorPreserved": path_key(desk.main_path) == path_key([0, 0, 0, 0]),
        "boardMatchesReference": live_board == ref_board,
        "checkoutIsoPath": (desk.checkouts.get(checkout_key) or {}).get("path"),
        "pendingAtomAtInjection": pending_at_injection,
        "openDepthAtInjection": open_depth_injection,
        "desk": desk,
    }
