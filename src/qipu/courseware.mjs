// qipu/courseware.mjs — 局面讲解课件：从增量传入的棋谱里抠出指定谱线，
// 在关键手处设答题关卡（题面 + 轮到哪方 + 可点击候选），答对才放行被遮住的后续片段。
// 纯 ESM，Node 与浏览器共用；不引入任何 node: 模块（基准并行见 courseware-bench.mjs）。

import {
  BLACK,
  WHITE,
  EMPTY,
  FeedParser,
  PathError,
  QipuSyntaxError,
  coordOf,
  decodeCode,
  encodeMove,
} from './core.mjs';

export const COURSEWARE_FORMAT = 'qipu-courseware-1';

// 演示谱：主线 + 两层变例，评语内刻意混入 \{ \} \\ 转义与多字节字符，
// 供断点枚举验收与网页端「演示课件」使用。
export const COURSEWARE_DEMO_RECORD = `{ 课件演示谱：主线加两层变例，评语含 \\{ \\} \\\\ 转义 }
@board 8
1. Bd4 { 黑方占中 \\{要点\\}：落子前先看两侧 \\} 与 \\\\ 写法 } We4
2. Bc3 Wd5 { 白方应手 }
( 3. Bf4 { 变例一：侧翼展开 } We6
  ( 4. Bg2 { 变例二：再分一层 } Wh3 )
  4. Be3 Wc6 { 变例一收尾 }
)
3. Bf3 Wc5
4. Bg6 Wh7 { 终局 }
`;

// ---------- 确定性散列与随机数（与 Python 镜像同算法，跨运行时一致） ----------

export function fnv1a(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function fnv1aHex(text) {
  return fnv1a(text).toString(16).padStart(8, '0');
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 课件装配 ----------

function sideLetter(side) {
  return side === BLACK ? 'B' : 'W';
}

// 谱线选择：line 直接给线号；path 给线上任意手的可验证祖先序列。
function resolveLineId(tree, spec) {
  if (spec.path !== undefined && spec.path !== null) {
    const id = tree.resolvePath(spec.path); // 非法序列抛 PathError
    if (id === 0) throw new PathError('路径指向虚拟根，未落在任何谱线手上', spec.path);
    return tree.lineAt(id);
  }
  return spec.line === undefined ? 0 : spec.line;
}

function collectNotes(events) {
  const noteByNode = new Map();
  for (const e of events) {
    if (e.type !== 'comment') continue;
    const text = e.text.trim();
    if (!text) continue;
    noteByNode.set(e.at, noteByNode.has(e.at) ? `${noteByNode.get(e.at)}\n${text}` : text);
  }
  return noteByNode;
}

function moveRef(m) {
  return { index: m.index, text: m.text, side: m.side, note: m.note };
}

// 候选手：同父节点的真实备选（其他变例）优先；不足 3 个时用题面上的空点补齐，
// 最后以题目 id 为种子洗牌——同一题目在任何断包重放下候选顺序完全一致。
function buildCandidates(tree, board, parentId, correctId, sideToMove, qid, size) {
  const siblings = tree.childIds(parentId).map((cid) => tree.node(cid));
  const taken = new Set(siblings.map((n) => n.code));
  const candidates = siblings.map((n) => ({
    text: n.text, x: n.x, y: n.y, code: n.code, correct: n.id === correctId,
  }));
  const rand = mulberry32(fnv1a(qid));
  const side = sideToMove === 'B' ? BLACK : WHITE;
  const empties = [];
  for (let i = 0; i < board.cells.length; i += 1) {
    if (board.cells[i] !== EMPTY) continue;
    const x = i % size;
    const y = Math.floor(i / size);
    const code = encodeMove(side, x, y, size);
    if (!taken.has(code)) empties.push({ text: coordOf(side, x, y), x, y, code, correct: false });
  }
  for (let i = empties.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [empties[i], empties[j]] = [empties[j], empties[i]];
  }
  while (candidates.length < 3 && empties.length) candidates.push(empties.pop());
  for (let i = candidates.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  return candidates;
}

export function assembleCourseware(tree, events, spec = {}) {
  const lineId = resolveLineId(tree, spec);
  const line = tree.lines[lineId];
  if (!line) throw new QipuSyntaxError(`课件谱线不存在: L${lineId}`);
  if (!line.nodes.length) throw new QipuSyntaxError(`谱线 L${lineId} 没有手，无法制作课件`);

  const noteByNode = collectNotes(events || []);
  const moves = line.nodes.map((id, index) => {
    const n = tree.node(id);
    return {
      index,
      id,
      path: tree.pathOf(id),
      text: n.text,
      side: sideLetter(n.side),
      x: n.x,
      y: n.y,
      code: n.code,
      note: noteByNode.get(id) || '',
    };
  });

  const stops = [...new Set(spec.stops || [])].sort((a, b) => a - b);
  for (const s of stops) {
    if (!Number.isInteger(s) || s < 0 || s >= moves.length) {
      throw new QipuSyntaxError(`关键手序号越界: ${s}（谱线 L${lineId} 共 ${moves.length} 手）`);
    }
  }

  // 课件 id 只依赖谱树内容与评语（不依赖断包方式），重放一致则 id 一致。
  const dump = tree.dump();
  const hashSource = [
    tree.size,
    dump.code.join(','),
    dump.parent.join(','),
    (events || []).filter((e) => e.type === 'comment').map((e) => `${e.at}:${e.text}`).join('|'),
    `L${lineId}`,
    stops.join('.'),
  ].join('#');
  const id = `cw-${fnv1aHex(hashSource)}-L${lineId}`;

  const questions = stops.map((moveIndex, j) => {
    const move = moves[moveIndex];
    const parentId = moveIndex === 0 ? line.forkNode : line.nodes[moveIndex - 1];
    const parentPath = parentId === 0 ? [] : tree.pathOf(parentId);
    const board = tree.boardAtNode(parentId);
    const qid = `${id}-q${j}`;
    return {
      id: qid,
      moveIndex,
      path: parentPath, // 题面定位：可验证祖先序列
      diagram: board.diagram(), // 题面盘面（关键下一手之前）
      plies: board.plies,
      sideToMove: move.side, // 当前轮到哪方走 = 被挡住那手的执子方
      candidates: buildCandidates(tree, board, parentId, move.id, move.side, qid, tree.size),
      answer: { text: move.text, x: move.x, y: move.y, code: move.code },
      masked: moves.slice(moveIndex).map(moveRef), // 遮住的后续：答对才放行
    };
  });

  const segments = [];
  let cursor = 0;
  stops.forEach((s, j) => {
    if (s > cursor) {
      segments.push({
        index: segments.length,
        moves: moves.slice(cursor, s).map(moveRef),
        lockedBy: j === 0 ? null : questions[j - 1].id,
      });
    }
    cursor = s;
  });
  if (cursor < moves.length) {
    segments.push({
      index: segments.length,
      moves: moves.slice(cursor).map(moveRef),
      lockedBy: stops.length ? questions[questions.length - 1].id : null,
    });
  }

  return {
    format: COURSEWARE_FORMAT,
    id,
    boardSize: tree.size,
    lineId,
    lineDepth: line.depth,
    forkPath: line.forkNode === 0 ? [] : tree.pathOf(line.forkNode),
    moves,
    segments,
    questions,
  };
}

// 增量课件构建器：任意断包喂入谱文，end() 产出与整盘一次读完分毫不差的课件。
export class CoursewareBuilder {
  constructor(spec = {}) {
    this.spec = spec;
    this.parser = new FeedParser({ recordEvents: true, size: spec.size || 8 });
  }

  feed(chunk) {
    this.parser.feed(chunk);
    return this;
  }

  end() {
    this.parser.end();
    return assembleCourseware(this.parser.tree, this.parser.events, this.spec);
  }
}

export function buildCourseware(text, spec = {}) {
  const builder = new CoursewareBuilder(spec);
  builder.feed(text);
  return builder.end();
}

// ---------- 判分：一律按题目 id 取钥匙，同貌异手的局面绝不串答案 ----------

export function normalizeAttemptCode(attempt, question) {
  const size = question.boardSize || 8;
  if (typeof attempt === 'number' && Number.isInteger(attempt)) return attempt;
  if (typeof attempt === 'string') {
    const m = /^([BW])([a-z])(\d)$/.exec(attempt.trim());
    if (!m) throw new QipuSyntaxError(`无法识别的作答手: ${attempt}`);
    return encodeMove(m[1] === 'B' ? BLACK : WHITE, m[2].charCodeAt(0) - 97, Number(m[3]) - 1, size);
  }
  if (attempt && typeof attempt === 'object') {
    if (Number.isInteger(attempt.code)) return attempt.code;
    if (Number.isInteger(attempt.x) && Number.isInteger(attempt.y)) {
      const side = question.sideToMove === 'B' ? BLACK : WHITE;
      return encodeMove(side, attempt.x, attempt.y, size);
    }
  }
  throw new QipuSyntaxError('作答必须是手坐标 {x,y}、手文本（如 Bd4）或手编码');
}

export function scoreAttempt(question, attempt) {
  const code = normalizeAttemptCode(attempt, question);
  return {
    questionId: question.id,
    correct: code === question.answer.code,
    expected: question.answer.text,
    sideToMove: question.sideToMove,
  };
}

// 题目指纹 = 轮到哪方 + 盘面；同貌异手的两题指纹必然不同。
export function questionFingerprint(question) {
  return `${question.sideToMove}|${question.diagram.join('/')}`;
}

export class QuestionBank {
  constructor(questions) {
    this.questions = new Map();
    for (const q of questions) {
      if (this.questions.has(q.id)) throw new QipuSyntaxError(`题库题目 id 重复: ${q.id}`);
      this.questions.set(q.id, q);
    }
  }

  get size() {
    return this.questions.size;
  }

  get(id) {
    const q = this.questions.get(id);
    if (!q) throw new QipuSyntaxError(`题库中不存在题目: ${id}`);
    return q;
  }

  score(questionId, attempt) {
    return scoreAttempt(this.get(questionId), attempt);
  }

  // 盘面相同（外观一致）的题目分组，用于核验「同貌异手」陷阱题互不串答案。
  collisionGroups() {
    const byDiagram = new Map();
    for (const q of this.questions.values()) {
      const key = q.diagram.join('/');
      if (!byDiagram.has(key)) byDiagram.set(key, []);
      byDiagram.get(key).push(q);
    }
    return [...byDiagram.values()].filter((group) => group.length > 1);
  }
}

// ---------- 题库：20 组「外观相同、轮到不同方走」的局面，共 40 题 ----------
//
// 每个基数局面取四个互异空点 A/B/C/D：
//   α 线  B@A W@B | B@C W@D   —— 第二手后轮到黑方，关键手 B@C
//   β 线  W@B B@A | W@C B@D   —— 同样的两子盘面，但轮到白方，关键手 W@C
// 两条线终盘前两子的盘面逐格相同，轮到哪方与答案编码都不同。
export function generateQuestionBank({ seed = 20261212, pairs = 20 } = {}) {
  const rand = mulberry32(seed);
  const used = new Set();
  const usedAnswerCells = new Set();
  const lines = [];
  for (let i = 0; i < pairs; i += 1) {
    let cells = null;
    let key = '';
    do {
      const picked = new Set();
      while (picked.size < 4) picked.add(Math.floor(rand() * 64));
      cells = [...picked];
      key = `${cells[0]},${cells[1]}`;
      // 题面（A,B）不得跨局面重复；答案格 C 也不得重复，保证 40 个答案编码互异。
    } while (used.has(key) || usedAnswerCells.has(cells[2]));
    used.add(key);
    usedAnswerCells.add(cells[2]);
    const atom = (side, cell) => `${side}${String.fromCharCode(97 + (cell % 8))}${Math.floor(cell / 8) + 1}`;
    const [A, B, C, D] = cells;
    lines.push(`( 1. ${atom('B', A)} ${atom('W', B)} 2. ${atom('B', C)} ${atom('W', D)} { 局面${i}·黑手关键 } )`);
    lines.push(`( 1. ${atom('W', B)} ${atom('B', A)} 2. ${atom('W', C)} ${atom('B', D)} { 局面${i}·白手关键 } )`);
  }
  const record = `{ 课件题库：${pairs} 组同貌异手局面，共 ${pairs * 2} 题 }\n@board 8\n${lines.join('\n')}\n`;

  const questions = [];
  for (let lineId = 1; lineId <= pairs * 2; lineId += 1) {
    const cw = buildCourseware(record, { line: lineId, stops: [2] });
    const q = cw.questions[0];
    q.id = `bank-q${String(lineId - 1).padStart(2, '0')}`;
    questions.push(q);
  }

  // 生成即自检：题数、同貌对数、答案编码互异、指纹互异，任何一条不满足直接失败。
  const bank = new QuestionBank(questions);
  const groups = bank.collisionGroups();
  if (questions.length !== pairs * 2) throw new Error(`题数应为 ${pairs * 2}，实际 ${questions.length}`);
  if (groups.length !== pairs || groups.some((g) => g.length !== 2)) {
    throw new Error(`同貌对数应为 ${pairs}，实际 ${groups.length}`);
  }
  for (const g of groups) {
    if (g[0].sideToMove === g[1].sideToMove) throw new Error('同貌两题轮到同一方，陷阱构造失败');
  }
  if (new Set(questions.map((q) => q.answer.code)).size !== questions.length) {
    throw new Error('40 题答案编码应互不相同');
  }
  if (new Set(questions.map(questionFingerprint)).size !== questions.length) {
    throw new Error('40 题指纹（轮到哪方+盘面）应互不相同');
  }
  return {
    record,
    questions,
    bank,
    collisionPairs: groups.map((g) => g.map((q) => q.id)),
  };
}

// ---------- 基准用课件规格生成 ----------

// 一套课件规格：24 手主线 + 两条 4 手变例（不同分叉点），关键手 [1, 3]。
export function generateCoursewareSpec(seed) {
  const rand = mulberry32(seed);
  const cells = Array.from({ length: 64 }, (_, i) => i);
  for (let i = cells.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  const atom = (side, cell) => `${side}${String.fromCharCode(97 + (cell % 8))}${Math.floor(cell / 8) + 1}`;
  const mainCells = cells.slice(0, 24);
  const branch1 = cells.slice(24, 28);
  const branch2 = cells.slice(28, 32);
  const mainMoves = mainCells.map((c, i) => atom(i % 2 === 0 ? 'B' : 'W', c));
  const numbered = (list, fromPly) => list
    .map((m, k) => ((fromPly + k) % 2 === 0 ? `${(fromPly + k) / 2 + 1}. ${m}` : m))
    .join(' ');
  const branchMoves = (list) => list.map((cell, k) => atom(k % 2 === 0 ? 'B' : 'W', cell));
  const text = [
    `@board 8`,
    `{ 课件基准谱 #${seed} }`,
    numbered(mainMoves.slice(0, 8), 0),
    `( ${numbered(branchMoves(branch1), 8)} { 变例一讲解 } )`,
    numbered(mainMoves.slice(8, 10), 8),
    `( ${numbered(branchMoves(branch2), 10)} { 变例二讲解 } )`,
    numbered(mainMoves.slice(10), 10),
    `{ 终局评语 }`,
  ].join('\n');
  return { text, line: 1 + (seed % 2), stops: [1, 3] };
}
