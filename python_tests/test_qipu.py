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
from qipu.courseware import (  # noqa: E402
    COURSEWARE_DEMO_RECORD,
    CoursewareBuilder,
    QuestionBank,
    build_courseware,
    generate_courseware_spec,
    generate_question_bank,
    question_fingerprint,
    run_courseware_benchmark,
    score_attempt,
)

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


DEMO_SPEC = {"line": 1, "stops": [1, 3]}


class CoursewareTests(unittest.TestCase):
    def test_comment_escapes_do_not_close_early_and_survive_splits(self):
        text = "1. Bd4 { 要点 \\} 与 \\\\ 与 \\{ 全 } We4"
        parser = FeedParser(record_events=True)
        parser.feed(text)
        parser.end()
        comments = [e for e in parser.events if e["type"] == "comment"]
        self.assertEqual(len(comments), 1)
        self.assertEqual(comments[0]["text"], " 要点 } 与 \\ 与 { 全 ")
        self.assertEqual(comments[0]["at"], 1)
        self.assertEqual(parser.tree.move_count, 2)

        p2 = FeedParser(record_events=True)
        for ch in text:
            p2.feed(ch)
        p2.end()
        self.assertEqual([e for e in p2.events if e["type"] == "comment"], comments)

    def test_comment_events_carry_owner_node_and_line(self):
        parser = FeedParser(record_events=True)
        parser.feed("1. Bd4 { 主线 } We4 ( 2. Bc3 { 变例 } Wd5 ) 2. Bf3 { 未闭合")
        tree = parser.end()
        comments = [e for e in parser.events if e["type"] == "comment"]
        self.assertEqual(len(comments), 2)
        self.assertEqual(comments[0]["at"], tree.lines[0]["nodes"][0])
        self.assertEqual(comments[0]["line"], 0)
        self.assertEqual(comments[1]["line"], 1)

    def test_courseware_question_side_to_move_and_masked_continuation(self):
        tree = parse_record(COURSEWARE_DEMO_RECORD)
        cw = build_courseware(COURSEWARE_DEMO_RECORD, DEMO_SPEC)
        self.assertEqual(cw["format"], "qipu-courseware-1")
        self.assertEqual([m["text"] for m in cw["moves"]], ["Bf4", "We6", "Be3", "Wc6"])
        self.assertEqual(cw["moves"][0]["note"], "变例一：侧翼展开")
        q0, q1 = cw["questions"]
        self.assertEqual(q0["diagram"], tree.board_at_path(q0["path"]).diagram())
        self.assertEqual(q1["diagram"], tree.board_at_path(q1["path"]).diagram())
        self.assertEqual(q0["sideToMove"], "W")
        self.assertEqual(q0["answer"]["text"], "We6")
        self.assertEqual([m["text"] for m in q0["masked"]], ["We6", "Be3", "Wc6"])
        self.assertEqual([m["text"] for m in q1["masked"]], ["Wc6"])
        for q in cw["questions"]:
            self.assertGreaterEqual(len(q["candidates"]), 3)
            self.assertEqual(sum(1 for c in q["candidates"] if c["correct"]), 1)
            self.assertEqual(len({c["code"] for c in q["candidates"]}), len(q["candidates"]))
        locks = [s["lockedBy"] for s in cw["segments"]]
        self.assertEqual(locks, [None, q0["id"], q1["id"]])

    def test_line_selection_by_path_and_spec_validation(self):
        by_path = build_courseware(COURSEWARE_DEMO_RECORD, {"path": [0, 0, 0, 0, 0], "stops": [0]})
        self.assertEqual(by_path["lineId"], 1)
        self.assertEqual(by_path["questions"][0]["answer"]["text"], "Bf4")
        with self.assertRaises(Exception):
            build_courseware(COURSEWARE_DEMO_RECORD, {"line": 99})
        with self.assertRaises(Exception):
            build_courseware(COURSEWARE_DEMO_RECORD, {"line": 1, "stops": [4]})
        with self.assertRaises(PathError):
            build_courseware(COURSEWARE_DEMO_RECORD, {"path": [0, 0, 9]})

    def test_every_split_and_byte_feed_match_whole_read(self):
        reference = json.dumps(build_courseware(COURSEWARE_DEMO_RECORD, DEMO_SPEC),
                               sort_keys=True, ensure_ascii=False)
        text = COURSEWARE_DEMO_RECORD
        for i in range(1, len(text)):
            builder = CoursewareBuilder(DEMO_SPEC)
            builder.feed(text[:i])
            builder.feed(text[i:])
            self.assertEqual(
                json.dumps(builder.end(), sort_keys=True, ensure_ascii=False),
                reference,
                msg=f"断点 {i}",
            )
        byte_builder = CoursewareBuilder(DEMO_SPEC)
        for b in text.encode("utf-8"):
            byte_builder.feed(b)
        self.assertEqual(json.dumps(byte_builder.end(), sort_keys=True, ensure_ascii=False), reference)

    def test_scoring_attempt_forms_and_rejection(self):
        cw = build_courseware(COURSEWARE_DEMO_RECORD, DEMO_SPEC)
        q = cw["questions"][0]
        self.assertTrue(score_attempt(q, "We6")["correct"])
        self.assertTrue(score_attempt(q, {"x": 4, "y": 5})["correct"])
        self.assertTrue(score_attempt(q, q["answer"]["code"])["correct"])
        self.assertFalse(score_attempt(q, "Be6")["correct"])
        self.assertFalse(score_attempt(q, {"x": 5, "y": 5})["correct"])
        self.assertFalse(score_attempt(q, "Wc6")["correct"])

    def test_question_bank_never_mixes_lookalike_answers(self):
        r = generate_question_bank()
        bank, questions, pairs = r["bank"], r["questions"], r["collisionPairs"]
        self.assertEqual(len(bank), 40)
        self.assertEqual(len(pairs), 20)
        for a, b in pairs:
            qa, qb = bank.get(a), bank.get(b)
            self.assertEqual(qa["diagram"], qb["diagram"])
            self.assertNotEqual(qa["sideToMove"], qb["sideToMove"])
            self.assertNotEqual(question_fingerprint(qa), question_fingerprint(qb))
            self.assertFalse(bank.score(qb["id"], qa["answer"]["text"])["correct"])
            self.assertFalse(bank.score(qa["id"], qb["answer"]["text"])["correct"])
        for q in questions:
            self.assertTrue(bank.score(q["id"], q["answer"]["text"])["correct"])
            for other in questions:
                if other["id"] != q["id"]:
                    self.assertFalse(bank.score(other["id"], q["answer"]["text"])["correct"])
        self.assertEqual(len({question_fingerprint(q) for q in questions}), 40)
        with self.assertRaises(Exception):
            QuestionBank([questions[0], questions[0]])

    def test_courseware_spec_generator_deterministic(self):
        a = generate_courseware_spec(7)
        self.assertEqual(a["text"], generate_courseware_spec(7)["text"])
        cw = build_courseware(a["text"], a)
        self.assertEqual(len(cw["questions"]), 2)

    def test_dual_core_bench_500_sets_under_1_4s(self):
        r = run_courseware_benchmark(sets=500, workers=2)
        self.assertEqual(r["built"], 500)
        self.assertEqual(r["workers"], 2)
        self.assertLess(r["ms"], 1400, msg=f"耗时 {r['ms']}ms 应低于 1400ms")
        self.assertTrue(r["pass"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
