"""qipu Python 镜像测试：与 tests/*.test.mjs 覆盖同一批契约。

运行（仓库根目录）：
    python3 -m unittest discover -s python_tests -t . -v
"""
from __future__ import annotations

import json
import random
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from qipu import (  # noqa: E402
    BLACK,
    WHITE,
    Board,
    FeedParser,
    PathError,
    ReviewDesk,
    SAMPLE_FIXTURE,
    SAMPLE_RECORD,
    cut_around_brackets,
    parse_record,
    replay_byte_by_byte,
    replay_chunks,
)
from qipu.acceptance import random_walk_invariants, run_acceptance, scripted_isolation  # noqa: E402
from qipu.desk import path_key, run_jump_choreography  # noqa: E402
from qipu.bench import generate_bench_record, run_benchmark  # noqa: E402

SAMPLE_FILE = REPO_ROOT / "sample" / "sample.qipu"
LEAVES_FILE = REPO_ROOT / "sample" / "leaves.json"


class ReplayContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.reference = parse_record(SAMPLE_RECORD)

    def test_sample_file_matches_embedded_constant_and_fixture(self):
        self.assertEqual(SAMPLE_FILE.read_text(encoding="utf-8"), SAMPLE_RECORD)
        on_disk = json.loads(LEAVES_FILE.read_text(encoding="utf-8"))
        self.assertEqual(on_disk, SAMPLE_FIXTURE)
        self.assertEqual(len(SAMPLE_FIXTURE["leaves"]), 4)

    def test_three_layers_of_variations(self):
        self.assertEqual(len(self.reference.lines), 4)
        self.assertEqual([l["depth"] for l in self.reference.lines], [0, 1, 2, 3])
        self.assertEqual(self.reference.move_count, 18)

    def test_whole_parse_leaf_diagrams_match_hand_set(self):
        got = {path_key(leaf["path"]): leaf["diagram"] for leaf in self.reference.leaf_diagrams()}
        self.assertEqual(len(got), 4)
        for fx in SAMPLE_FIXTURE["leaves"]:
            self.assertEqual(got[path_key(fx["path"])], fx["diagram"], msg=fx["name"])

    def test_bracket_cuts_isolate_each_bracket_and_replay_equal(self):
        chunks = cut_around_brackets(SAMPLE_RECORD)
        bracket_chunks = [c for c in chunks if c in "()"]
        self.assertEqual(bracket_chunks, ["(", "(", "(", ")", ")", ")"])
        self.assertEqual(len(chunks), 13)
        tree = replay_chunks(chunks)
        self.assertEqual(tree.dump(), self.reference.dump())

    def test_char_by_char_replay_equal(self):
        tree = replay_byte_by_byte(SAMPLE_RECORD)
        self.assertEqual(tree.dump(), self.reference.dump())

    def test_utf8_byte_by_byte_replay_equal(self):
        parser = FeedParser()
        for b in SAMPLE_RECORD.encode("utf-8"):
            parser.feed(b)
        tree = parser.end()
        self.assertEqual(tree.dump(), self.reference.dump())

    def test_thirty_seeded_random_chunkings(self):
        for seed in range(30):
            rng = random.Random(1000 + seed)
            chunks, i = [], 0
            while i < len(SAMPLE_RECORD):
                n = 1 + rng.randrange(12)
                chunks.append(SAMPLE_RECORD[i:i + n])
                i += n
            tree = replay_chunks(chunks)
            self.assertEqual(tree.dump(), self.reference.dump(), msg=f"seed {seed}")

    def test_split_move_atom_survives_feeds(self):
        parser = FeedParser()
        parser.feed("1. Bd")
        self.assertEqual(parser.pending_atom, "Bd")
        parser.feed("4 We4")
        tree = parser.end()
        self.assertEqual(tree.move_count, 2)
        self.assertEqual(tree.node(1)["text"], "Bd4")
        self.assertEqual(tree.node(2)["text"], "We4")

    def test_board_placement_diagram_and_errors(self):
        board = Board(8)
        board.place(BLACK, 3, 3)
        board.place(WHITE, 4, 3)
        self.assertEqual(board.diagram()[3], "...BW...")
        self.assertEqual(board.at(3, 3), BLACK)
        with self.assertRaises(Exception):
            board.place(BLACK, 3, 3)  # 重复落点
        with self.assertRaises(Exception):
            board.place(BLACK, 9, 0)  # 越界


class DeskBehaviorTests(unittest.TestCase):
    def test_jump_choreography_ordering(self):
        tree = parse_record(SAMPLE_RECORD)
        r = run_jump_choreography(tree, SAMPLE_RECORD)
        self.assertEqual(r["openDepthAtInjection"], 3)
        self.assertTrue(r["isoBeforeResolve"])
        self.assertTrue(r["isoVisitedCorrectly"])
        self.assertTrue(r["finalPathMatchesTarget"])
        self.assertTrue(r["mainCursorPreserved"])
        self.assertTrue(r["boardMatchesReference"])
        self.assertEqual(path_key(r["checkoutIsoPath"] or []), path_key(r["isoRootPath"]))
        self.assertLess(
            r["navOrder"].index("isomorphic-visit"),
            max(i for i, k in enumerate(r["navOrder"]) if k == "jump-resolved"),
        )

    def test_scripted_isolation_positions(self):
        r = scripted_isolation()
        self.assertEqual(path_key(r["mainPath"]), "0/0/0/0/1")
        self.assertEqual(path_key(r["g1Pos"]), "0/0/0/0/0/0/1/0")
        self.assertEqual(path_key(r["g2Pos"]), "0/0/0/0/0/0/0/0")
        self.assertEqual(path_key(r["g3Pos"]), "0/0/0/0/0/0/0/0/0/0")

    def test_random_walk_invariants(self):
        r = random_walk_invariants(1500, 20261212)
        self.assertEqual(r["iterations"], 1500)
        self.assertGreaterEqual(r["checkouts"], 1)

    def test_main_step_independent_of_branch_views(self):
        tree = parse_record(SAMPLE_RECORD)
        desk = ReviewDesk(tree)
        self.assertEqual(desk.main_path, [])
        desk.main_step(1)
        self.assertEqual(path_key(desk.main_path), "0")
        desk.main_step(3)
        self.assertEqual(desk.main_index, 3)
        self.assertEqual(path_key(desk.main_path), "0/0/0/0")
        desk.open_branch_line(1)
        self.assertEqual(path_key(desk.main_path), "0/0/0/0")
        desk.jump_to([0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
        self.assertEqual(path_key(desk.main_path), "0/0/0/0")
        desk.return_to_fork()
        desk.show_main()
        self.assertEqual(path_key(desk.view_path), "0/0/0/0")

    def test_invalid_path_deferred_and_strict_rejection(self):
        tree = parse_record(SAMPLE_RECORD)
        desk = ReviewDesk(tree)
        with self.assertRaises(PathError):
            tree.resolve_path([0, 0, 9])
        result = desk.jump_to([0, 0, 9])
        self.assertEqual(result["jump"]["status"], "deferred")
        self.assertIsNone(result["jump"]["isoPath"])
        self.assertEqual(desk.view_path, [])

    def test_snapshot_roundtrip(self):
        tree = parse_record(SAMPLE_RECORD)
        desk = ReviewDesk(tree, main_index=2)
        desk.open_branch_line(1)
        desk.line_step(2)
        state = json.loads(json.dumps(desk.to_json()))
        restored = ReviewDesk.restore(tree, state)
        self.assertEqual(restored.snapshot(), desk.snapshot())
        self.assertEqual(restored.current_board().diagram(), desk.current_board().diagram())

    def test_fork_position_checkout_restored_without_crash(self):
        tree = parse_record(SAMPLE_RECORD)
        fork_line2 = [0, 0, 0, 0, 0, 0]
        fork_line3 = [0, 0, 0, 0, 0, 0, 0, 0]
        desk = ReviewDesk(tree, main_index=3)

        desk.open_branch_line(2)
        self.assertEqual(desk.view_index, 0)
        desk.line_step(-1)
        self.assertEqual(desk.view_index, -1)
        self.assertEqual(desk.view_path, fork_line2)
        self.assertEqual(desk.view_line_id, 2)
        self.assertEqual(desk.current_board().diagram(), tree.board_at_path(fork_line2).diagram())

        desk.open_branch_line(2)
        self.assertEqual((desk.view_line_id, desk.view_index), (2, -1))
        self.assertEqual(desk.view_path, fork_line2)

        desk.open_branch_line(3)
        desk.line_step(-1)
        self.assertEqual(desk.view_path, fork_line3)
        desk.open_branch_line(3)
        self.assertEqual((desk.view_line_id, desk.view_index), (3, -1))
        self.assertEqual(desk.view_path, fork_line3)

        desk.line_step(1)
        self.assertEqual(path_key(desk.view_path), "0/0/0/0/0/0/0/0/0")
        self.assertEqual(desk.view_line_id, 3)
        self.assertEqual(path_key(desk.main_path), "0/0/0/0")

    def test_choice_kinds_classify_branch_root_main_and_same_line(self):
        tree = parse_record(SAMPLE_RECORD)
        desk = ReviewDesk(tree)

        def kinds_at(path):
            desk.jump_to(path)
            return [(c["node"]["text"], c["kind"], c["lineId"]) for c in desk.current_choices()]

        self.assertEqual(kinds_at([]), [("Bd4", "main-continuation", 0)])
        self.assertEqual(kinds_at([0, 0, 0, 0]), [
            ("Bf4", "branch-root", 1),
            ("Bf3", "main-continuation", 0),
        ])
        self.assertEqual(kinds_at([0, 0, 0, 0, 0]), [("We6", "same-line", 1)])
        self.assertEqual(kinds_at([0, 0, 0, 0, 0, 0]), [
            ("Bg2", "branch-root", 2),
            ("Be3", "same-line", 1),
        ])
        self.assertEqual(kinds_at([0, 0, 0, 0, 0, 0, 0, 0]), [
            ("Ba3", "branch-root", 3),
            ("Bb5", "same-line", 2),
        ])


class AcceptanceAndBenchTests(unittest.TestCase):
    def test_full_acceptance_all_checks_pass(self):
        report = run_acceptance()
        failed = [c for c in report["checks"] if not c["ok"]]
        self.assertEqual(failed, [], msg="\n".join(f"{c['name']}: {c['error']}" for c in failed))
        self.assertTrue(report["ok"])
        self.assertEqual(report["passed"], report["total"])

    def test_bench_record_generator_and_measurement_shape(self):
        text = generate_bench_record(1000)
        tree = parse_record(text)
        self.assertEqual(tree.move_count, 1000)
        r = run_benchmark(moves=20_000, runs=1)
        self.assertEqual(r["moves"], 20_000)
        self.assertEqual(r["treeMoveCount"], 20_000)
        self.assertIn("bestMovesPerSec", r)
        self.assertGreater(r["bestMovesPerSec"], 0)
        self.assertLessEqual(r["rssDeltaMiB"], 60)


if __name__ == "__main__":
    unittest.main(verbosity=2)
