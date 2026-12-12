"""qipu —— 棋谱复盘桌核心包（Python 标准库）。

公开 API 与前端 JS 核心 src/qipu/core.mjs、src/qipu/desk.mjs 同语义：

    from qipu import parse_record, cut_around_brackets, replay_chunks
    from qipu.desk import ReviewDesk, run_jump_choreography
    from qipu.acceptance import run_acceptance
"""
from .core import (
    BLACK,
    WHITE,
    EMPTY,
    Board,
    FeedParser,
    PathError,
    QipuSyntaxError,
    ScoreTree,
    QipuParser,
    parse_record,
    parse_qipu,
    replay_byte_by_byte,
    cut_around_brackets,
    replay_chunks,
)
from .courseware import (
    COURSEWARE_DEMO_RECORD,
    CoursewareBuilder,
    QuestionBank,
    build_courseware,
    generate_question_bank,
    question_fingerprint,
    score_attempt,
)
from .desk import ReviewDesk, find_isomorphic_branch, run_jump_choreography, path_key
from .sample import SAMPLE_RECORD, SAMPLE_FIXTURE, HAND_DIAGRAMS

__all__ = [
    "BLACK", "WHITE", "EMPTY", "Board", "FeedParser", "PathError",
    "QipuSyntaxError", "ScoreTree", "QipuParser", "parse_record", "parse_qipu",
    "replay_byte_by_byte", "cut_around_brackets", "replay_chunks",
    "ReviewDesk", "find_isomorphic_branch", "run_jump_choreography", "path_key",
    "SAMPLE_RECORD", "SAMPLE_FIXTURE", "HAND_DIAGRAMS",
    "COURSEWARE_DEMO_RECORD", "CoursewareBuilder", "QuestionBank",
    "build_courseware", "generate_question_bank", "question_fingerprint",
    "score_attempt",
]

__version__ = "1.0.0"
