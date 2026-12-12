// 本文件由 scripts/gen-sample-module.mjs 生成，请勿手改。
export const SAMPLE_RECORD = "{ 复盘桌内置样例：一盘短局，括号嵌套出三层变化 }\n@board 8\n\n1. Bd4 We4\n2. Bc3 Wd5\n( 3. Bf4 We6\n  ( 4. Bg2 Wh3\n    ( 5. Ba3 Wb6 )\n    5. Bb5 Wa5\n  )\n  4. Be3 Wc6\n)\n5. Bf3 Wc5\n6. Bg6 Wh7\n";
export const SAMPLE_FIXTURE = {
  "format": "qipu-1",
  "boardSize": 8,
  "convention": "坐标为 列(a-h, 左到右) + 行(1-8, 图中从上到下)；每行 8 格，'.' 空点，'B' 黑子，'W' 白子；diagram 按第 1 行到第 8 行排列。path 为从虚拟根出发、每一步取父节点 children 中的创建序号（可验证祖先序列）。leaves 顺序与解析器 DFS 叶枚举一致。",
  "leaves": [
    {
      "name": "第三层旁支终局：Ba3 Wb6",
      "path": [
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0
      ],
      "diagram": [
        "........",
        "......B.",
        "B.B....W",
        "...BWB..",
        "...W....",
        ".W..W...",
        "........",
        "........"
      ]
    },
    {
      "name": "第二层旁支续线终局：Bb5 Wa5",
      "path": [
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        1,
        0
      ],
      "diagram": [
        "........",
        "......B.",
        "..B....W",
        "...BWB..",
        "WB.W....",
        "....W...",
        "........",
        "........"
      ]
    },
    {
      "name": "第一层旁支续线终局：Be3 Wc6",
      "path": [
        0,
        0,
        0,
        0,
        0,
        0,
        1,
        0
      ],
      "diagram": [
        "........",
        "........",
        "..B.B...",
        "...BWB..",
        "...W....",
        "..W.W...",
        "........",
        "........"
      ]
    },
    {
      "name": "主谱终局：Bf3 Wc5 Bg6 Wh7",
      "path": [
        0,
        0,
        0,
        0,
        1,
        0,
        0,
        0
      ],
      "diagram": [
        "........",
        "........",
        "..B..B..",
        "...BW...",
        "..WW....",
        "......B.",
        ".......W",
        "........"
      ]
    }
  ]
};
export const HAND_DIAGRAMS = SAMPLE_FIXTURE.leaves;
