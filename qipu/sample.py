"""内置样例与手摆叶图夹具的路径与加载。"""
from __future__ import annotations

import json
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SAMPLE_DIR = REPO_ROOT / "sample"
SAMPLE_RECORD_PATH = SAMPLE_DIR / "sample.qipu"
LEAVES_FIXTURE_PATH = SAMPLE_DIR / "leaves.json"

SAMPLE_RECORD = SAMPLE_RECORD_PATH.read_text(encoding="utf-8")
SAMPLE_FIXTURE = json.loads(LEAVES_FIXTURE_PATH.read_text(encoding="utf-8"))
HAND_DIAGRAMS = SAMPLE_FIXTURE["leaves"]
BOARD_SIZE = SAMPLE_FIXTURE.get("boardSize", 8)
