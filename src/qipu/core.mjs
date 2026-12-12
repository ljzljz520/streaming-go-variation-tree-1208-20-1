// qipu/core.mjs — 棋谱分段解析核心（零依赖，Node 与浏览器共用）
//
// QPF-1 谱式：
//   @board N                 棋盘边长（默认 8，坐标列 a.. 行 1..N，N<=9）
//   { 注释 }                  可跨行注释，UTF-8；\{ \} \\ 为转义（评语可含花括号与反斜杠）
//   1. Bd4 We4                手：颜色 B/W + 列字母 + 行数字（固定 3 字符原子）
//   数字与点组成的着法序号（1. / 2...）按注解跳过
//   ( ... )                   括号开/合一个变例分支；可嵌套，三层以上同理
//
// 树模型：每个手节点以 parent 链接到“沿当前谱线的上一手”；
// 括号组在分叉点（当前游标所在手）挂出新的子节点，组闭合后游标回到分叉点，
// 因此括号后继续写出的主线手成为分叉点的另一个子节点。子节点按创建顺序
// 持有序号，节点只用从根出发的可验证祖先序列（number[]）定位。

export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;
export const MOVE_BASE = 1024; // code = side * 1024 + cell(y*size+x)

export class QipuSyntaxError extends Error {
  constructor(message, at) {
    super(message);
    this.name = 'QipuSyntaxError';
    this.at = at;
  }
}

export class PathError extends Error {
  constructor(message, path) {
    super(message);
    this.name = 'PathError';
    this.path = path;
  }
}

export function encodeMove(side, x, y, size) {
  return side * MOVE_BASE + (y * size + x);
}

export function decodeCode(code, size) {
  const side = Math.floor(code / MOVE_BASE);
  const cell = code % MOVE_BASE;
  return { side, x: cell % size, y: Math.floor(cell / size) };
}

export function coordOf(side, x, y) {
  return `${side === BLACK ? 'B' : 'W'}${String.fromCharCode(97 + x)}${y + 1}`;
}

export class Board {
  constructor(size = 8) {
    this.size = size;
    this.cells = new Uint8Array(size * size);
    this.plies = 0;
  }

  inBounds(x, y) {
    return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < this.size && y < this.size;
  }

  place(side, x, y) {
    if (!this.inBounds(x, y)) throw new QipuSyntaxError(`坐标越界: ${x},${y}`);
    const i = y * this.size + x;
    if (this.cells[i] !== EMPTY) {
      throw new QipuSyntaxError(`落点已存在棋子: ${coordOf(side, x, y)}`);
    }
    this.cells[i] = side;
    this.plies += 1;
    return this;
  }

  at(x, y) {
    return this.cells[y * this.size + x];
  }

  clone() {
    const b = new Board(this.size);
    b.cells.set(this.cells);
    b.plies = this.plies;
    return b;
  }

  equals(other) {
    if (!(other instanceof Board) || other.size !== this.size) return false;
    for (let i = 0; i < this.cells.length; i += 1) {
      if (this.cells[i] !== other.cells[i]) return false;
    }
    return true;
  }

  diagram({ empty = '.', black = 'B', white = 'W' } = {}) {
    const rows = [];
    for (let y = 0; y < this.size; y += 1) {
      let row = '';
      for (let x = 0; x < this.size; x += 1) {
        const v = this.cells[y * this.size + x];
        row += v === BLACK ? black : v === WHITE ? white : empty;
      }
      rows.push(row);
    }
    return rows;
  }

  static replay(size, codes) {
    const board = new Board(size);
    for (const code of codes) {
      if (code === 0) continue;
      const { side, x, y } = decodeCode(code, size);
      board.place(side, x, y);
    }
    return board;
  }
}

// 可增长定长整数列：比普通 JS 数字数组紧凑数倍，适合数十万手的高频读谱。
class IntColumn {
  constructor(initialCapacity = 1024) {
    this.a = new Int32Array(initialCapacity);
    this.n = 0;
  }

  push(value) {
    if (this.n === this.a.length) {
      const grown = new Int32Array(this.a.length * 2);
      grown.set(this.a);
      this.a = grown;
    }
    this.a[this.n] = value;
    const id = this.n;
    this.n += 1;
    return id;
  }

  get(i) {
    return this.a[i];
  }

  set(i, value) {
    this.a[i] = value;
  }

  slice() {
    return this.a.slice(0, this.n);
  }

  get length() {
    return this.n;
  }
}

// 紧凑变异树：平行类型数组存储，避免大量对象开销，满足高频读谱与低内存指标。
export class ScoreTree {
  constructor(size = 8) {
    this.size = size;
    this.pParent = new IntColumn();
    this.pCode = new IntColumn();
    this.pFirst = new IntColumn();
    this.pNext = new IntColumn();
    this.pMain = new IntColumn();
    this.pLine = new IntColumn();
    // 节点 0 为虚拟根
    this.pParent.push(-1);
    this.pCode.push(0);
    this.pFirst.push(-1);
    this.pNext.push(-1);
    this.pMain.push(0);
    this.pLine.push(-1);
    this.nodeCount = 1;
    // lines[i] = { id, depth, forkNode, rootNode, nodes:[nodeId...] }
    this.lines = [{ id: 0, depth: 0, forkNode: 0, rootNode: 0, nodes: [] }];
    this.moveCount = 0;
  }

  parentAt(id) {
    return this.pParent.get(id);
  }

  codeAt(id) {
    return this.pCode.get(id);
  }

  mainAt(id) {
    return this.pMain.get(id);
  }

  lineAt(id) {
    return this.pLine.get(id);
  }

  addNode({ parent, code, main, line }) {
    const id = this.nodeCount;
    this.nodeCount += 1;
    this.pParent.push(parent);
    this.pCode.push(code);
    this.pFirst.push(-1);
    this.pNext.push(-1);
    this.pMain.push(main ? 1 : 0);
    this.pLine.push(line);
    if (this.pFirst.get(parent) === -1) {
      this.pFirst.set(parent, id);
    } else {
      let c = this.pFirst.get(parent);
      while (this.pNext.get(c) !== -1) c = this.pNext.get(c);
      this.pNext.set(c, id);
    }
    this.moveCount += 1;
    return id;
  }

  childIds(id) {
    const out = [];
    for (let c = this.pFirst.get(id); c !== -1; c = this.pNext.get(c)) out.push(c);
    return out;
  }

  childAt(id, ordinal) {
    let c = this.pFirst.get(id);
    for (let k = 0; c !== -1 && k < ordinal; k += 1) c = this.pNext.get(c);
    return c;
  }

  ordinalOf(parent, child) {
    let k = 0;
    for (let c = this.pFirst.get(parent); c !== -1; c = this.pNext.get(c), k += 1) {
      if (c === child) return k;
    }
    return -1;
  }

  node(id) {
    if (id < 0 || id >= this.nodeCount) throw new PathError(`节点不存在: ${id}`, []);
    if (id === 0) return { id: 0, parent: -1, code: 0, side: EMPTY, x: -1, y: -1, main: false, line: -1 };
    const { side, x, y } = decodeCode(this.pCode.get(id), this.size);
    return {
      id,
      parent: this.pParent.get(id),
      code: this.pCode.get(id),
      side,
      x,
      y,
      text: coordOf(side, x, y),
      main: this.pMain.get(id) === 1,
      line: this.pLine.get(id),
    };
  }

  // 沿可验证祖先序列定位；任一步越界/序号不存在即抛 PathError。
  resolvePath(path) {
    if (!Array.isArray(path)) throw new PathError('路径必须是数组', path);
    let id = 0;
    for (const ordinal of path) {
      if (!Number.isInteger(ordinal) || ordinal < 0) throw new PathError(`非法路径序号: ${ordinal}`, path);
      const next = this.childAt(id, ordinal);
      if (next === -1) throw new PathError(`祖先序列无法验证: ${path.join('.')}`, path);
      id = next;
    }
    return id;
  }

  tryResolvePath(path) {
    try {
      return this.resolvePath(path);
    } catch (err) {
      if (err instanceof PathError) return null;
      throw err;
    }
  }

  pathOf(id) {
    const path = [];
    let cur = id;
    let guard = 0;
    while (cur !== 0) {
      if ((guard += 1) > this.nodeCount + 2) throw new PathError('祖先链成环', []);
      const p = this.pParent.get(cur);
      const ord = this.ordinalOf(p, cur);
      if (ord < 0) throw new PathError(`节点 ${cur} 不在父节点子链中`, []);
      path.unshift(ord);
      cur = p;
    }
    return path;
  }

  ancestorCodes(id) {
    const codes = [];
    let cur = id;
    while (cur !== 0) {
      codes.push(this.pCode.get(cur));
      cur = this.pParent.get(cur);
    }
    codes.reverse();
    return codes;
  }

  boardAtNode(id) {
    return Board.replay(this.size, this.ancestorCodes(id));
  }

  boardAtPath(path) {
    return this.boardAtNode(this.resolvePath(path));
  }

  mainLineNodes() {
    return this.lines[0].nodes.slice();
  }

  // DFS（子节点按创建顺序）枚举所有叶节点。
  enumerateLeaves() {
    const leaves = [];
    const stack = [{ id: 0, path: [] }];
    while (stack.length) {
      const { id, path } = stack.pop();
      const kids = this.childIds(id);
      if (kids.length === 0) {
        if (id !== 0 || this.moveCount === 0) leaves.push({ id, path: path.slice() });
        continue;
      }
      for (let k = kids.length - 1; k >= 0; k -= 1) {
        stack.push({ id: kids[k], path: [...path, k] });
      }
    }
    return leaves;
  }

  leafDiagrams() {
    return this.enumerateLeaves().map(({ id, path }) => ({
      id,
      path,
      diagram: this.boardAtNode(id).diagram(),
    }));
  }

  dump() {
    return {
      size: this.size,
      nodeCount: this.nodeCount,
      parent: this.pParent.slice(),
      code: this.pCode.slice(),
      firstChild: this.pFirst.slice(),
      nextSibling: this.pNext.slice(),
      isMain: this.pMain.slice(),
      lineId: this.pLine.slice(),
      lines: this.lines.map((l) => ({ ...l, nodes: l.nodes.slice() })),
    };
  }
}

const STATE = {
  WS: 'ws',
  COMMENT: 'comment',
  COMMENT_ESC: 'commentEsc',
  NUM: 'num',
  MOVE: 'move',
  HDR_KEY: 'hdrKey',
  HDR_BOARD: 'hdrBoard',
  HDR_SKIP: 'hdrSkip',
};

// 评语转义符：\{ \} \\ 分别产出字面 { } \；反斜杠后接其他字符时反斜杠按字面保留。
const COMMENT_ESCAPABLE = new Set(['{', '}', '\\']);

// 增量谱式读取器：任意切分（含逐字节）都可重播；未收完的手原子保留在实例上。
export class FeedParser {
  constructor(treeOrOptions = {}) {
    const options = treeOrOptions instanceof ScoreTree ? { tree: treeOrOptions } : treeOrOptions;
    this.tree = options.tree || new ScoreTree(options.size || 8);
    this.state = STATE.WS;
    this.moveChars = '';
    this.numChars = '';
    this.hdrKey = '';
    this.hdrNum = '';
    this.cur = 0;
    this.depth = 0;
    this.frames = []; // { fork, lineId }
    this.lineStack = [0];
    this.decoder = new TextDecoder('utf-8');
    this.bytesFed = 0;
    this.charsFed = 0;
    this.events = options.recordEvents ? [] : null; // 高频读谱路径默认不记录事件对象
    this.recordEvents = Boolean(options.recordEvents);
    this.commentChars = null; // recordEvents 时缓存当前评语字符（闭合时随事件发出）
    this.closed = false;
  }

  get currentLineId() {
    return this.lineStack[this.lineStack.length - 1];
  }

  get pendingAtom() {
    return this.state === STATE.MOVE ? this.moveChars : null;
  }

  get openBranchCount() {
    return this.frames.length;
  }

  feed(chunk) {
    if (this.closed) throw new QipuSyntaxError('解析器已 end，不能再 feed');
    let text;
    if (typeof chunk === 'string') {
      text = chunk;
      this.charsFed += text.length;
    } else if (typeof chunk === 'number') {
      text = this.decoder.decode(Uint8Array.of(chunk), { stream: true });
      this.bytesFed += 1;
    } else if (chunk instanceof Uint8Array || (typeof ArrayBuffer !== 'undefined' && chunk instanceof ArrayBuffer) || (typeof Buffer !== 'undefined' && chunk instanceof Buffer)) {
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      text = this.decoder.decode(bytes, { stream: true });
      this.bytesFed += bytes.length;
    } else {
      throw new TypeError('feed 只接受 string / Uint8Array / byte number');
    }
    for (const ch of text) this._char(ch);
    return this;
  }

  end() {
    if (this.closed) return this.tree;
    const tail = this.decoder.decode();
    if (tail) for (const ch of tail) this._char(ch);
    if (this.state === STATE.MOVE) {
      throw new QipuSyntaxError(`最后一手尚未闭合: "${this.moveChars}"`);
    }
    if (this.state === STATE.HDR_BOARD && this.hdrNum) this._applyBoardHeader();
    if (this.frames.length !== 0) {
      throw new QipuSyntaxError(`括号未闭合，仍有 ${this.frames.length} 个内层分支`);
    }
    this.closed = true;
    return this.tree;
  }

  _emit(event) {
    if (this.recordEvents) this.events.push(event);
    return event;
  }

  _applyBoardHeader() {
    const n = Number.parseInt(this.hdrNum || '8', 10);
    if (!Number.isInteger(n) || n < 2 || n > 9) throw new QipuSyntaxError(`@board 只支持 2..9，收到 ${this.hdrNum}`);
    this.tree.size = n;
    this._emit({ type: 'header', key: 'board', value: n });
    this.hdrNum = '';
  }

  _char(ch) {
    switch (this.state) {
      case STATE.COMMENT:
        if (ch === '\\') {
          this.state = STATE.COMMENT_ESC;
          return;
        }
        if (ch === '}') {
          this._closeComment();
          return;
        }
        if (this.commentChars) this.commentChars.push(ch);
        return;
      case STATE.COMMENT_ESC:
        // 转义状态随实例保持，断包落在反斜杠与转义字符之间也能正确续接。
        if (COMMENT_ESCAPABLE.has(ch)) {
          if (this.commentChars) this.commentChars.push(ch);
        } else if (this.commentChars) {
          this.commentChars.push('\\', ch);
        }
        this.state = STATE.COMMENT;
        return;
      case STATE.WS:
        this._wsChar(ch);
        return;
      case STATE.NUM:
        if ((ch >= '0' && ch <= '9') || ch === '.') {
          this.numChars += ch;
          return;
        }
        this.numChars = '';
        this.state = STATE.WS;
        this._wsChar(ch);
        return;
      case STATE.MOVE:
        this.moveChars += ch;
        if (this.moveChars.length === 3) this._commitMove();
        return;
      case STATE.HDR_KEY:
        if (/[A-Za-z]/.test(ch)) {
          this.hdrKey += ch;
        } else if (/\s/.test(ch)) {
          this.state = this.hdrKey === 'board' ? STATE.HDR_BOARD : STATE.HDR_SKIP;
          this.hdrNum = '';
        } else {
          this.state = STATE.WS;
          this._wsChar(ch);
        }
        return;
      case STATE.HDR_BOARD:
        if (ch >= '0' && ch <= '9') {
          this.hdrNum += ch;
        } else {
          if (this.hdrNum) this._applyBoardHeader();
          this.state = STATE.WS;
          this._wsChar(ch);
        }
        return;
      case STATE.HDR_SKIP:
        if (ch === '\n' || ch === '\r') this.state = STATE.WS;
        return;
      default:
        this.state = STATE.WS;
        this._wsChar(ch);
    }
  }

  _wsChar(ch) {
    if (/\s/.test(ch)) return;
    if (ch === '{') {
      if (this.recordEvents) this.commentChars = [];
      this.state = STATE.COMMENT;
      return;
    }
    if (ch === '@') {
      this.hdrKey = '';
      this.state = STATE.HDR_KEY;
      return;
    }
    if (ch === '(') {
      this._openBranch();
      return;
    }
    if (ch === ')') {
      this._closeBranch();
      return;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      this.numChars = ch;
      this.state = STATE.NUM;
      return;
    }
    if (ch === 'B' || ch === 'W') {
      this.moveChars = ch;
      this.state = STATE.MOVE;
      return;
    }
    throw new QipuSyntaxError(`无法识别的谱符 "${ch}"（U+${ch.codePointAt(0).toString(16)}）`);
  }

  _closeComment() {
    // 评语归属于闭合时游标所在节点（其后的第一手尚未出现），用于课件讲解段落。
    if (this.recordEvents) {
      this._emit({
        type: 'comment',
        text: this.commentChars ? this.commentChars.join('') : '',
        at: this.cur,
        line: this.currentLineId,
        depth: this.depth,
      });
      this.commentChars = null;
    }
    this.state = STATE.WS;
  }

  _commitMove() {
    const atom = this.moveChars;
    const sideChar = atom[0];
    const colChar = atom[1];
    const rowChar = atom[2];
    this.moveChars = '';
    this.state = STATE.WS;
    const size = this.tree.size;
    if (colChar < 'a' || colChar > String.fromCharCode(96 + size)) {
      throw new QipuSyntaxError(`列坐标越界: ${atom}`);
    }
    if (rowChar < '1' || rowChar > String.fromCharCode(48 + size)) {
      throw new QipuSyntaxError(`行坐标越界: ${atom}（board=${size}，单数字行号）`);
    }
    const side = sideChar === 'B' ? BLACK : WHITE;
    const x = colChar.charCodeAt(0) - 97;
    const y = rowChar.charCodeAt(0) - 49;
    const code = encodeMove(side, x, y, size);
    const lineId = this.currentLineId;
    const id = this.tree.addNode({ parent: this.cur, code, main: this.depth === 0, line: lineId });
    this.tree.lines[lineId].nodes.push(id);
    this.cur = id;
    this._emit({ type: 'move', id, text: atom, side, x, y, depth: this.depth, line: lineId });
  }

  _openBranch() {
    const fork = this.cur;
    const id = this.tree.lines.length;
    this.tree.lines.push({ id, depth: this.depth + 1, forkNode: fork, rootNode: null, nodes: [] });
    this.frames.push({ fork, lineId: id });
    this.lineStack.push(id);
    this.depth += 1;
    this._emit({ type: 'open', line: id, forkNode: fork, depth: this.depth });
  }

  _closeBranch() {
    const frame = this.frames.pop();
    if (!frame) throw new QipuSyntaxError('多余的 ")"：没有未闭合的分支');
    this.lineStack.pop();
    this.depth -= 1;
    this.cur = frame.fork;
    const line = this.tree.lines[frame.lineId];
    if (line.rootNode === null && line.nodes.length > 0) line.rootNode = line.nodes[0];
    this._emit({ type: 'close', line: frame.lineId, forkNode: frame.fork, depth: this.depth });
  }
}

export function parseRecord(text, options = {}) {
  const parser = new FeedParser(options);
  parser.feed(text);
  parser.end();
  return parser.tree;
}

export function replayByteByByte(text, options = {}) {
  const parser = new FeedParser(options);
  for (const ch of text) parser.feed(ch);
  parser.end();
  return parser.tree;
}

// 把谱文按“每个括号前后切开”：每个括号成为独立片段，其余为相邻切片。
export function cutAroundBrackets(text) {
  const cuts = new Set([0, text.length]);
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(' || text[i] === ')') {
      cuts.add(i); // 括号前
      cuts.add(i + 1); // 括号后
    }
  }
  const pos = [...cuts].sort((a, b) => a - b);
  const chunks = [];
  for (let k = 0; k < pos.length - 1; k += 1) chunks.push(text.slice(pos[k], pos[k + 1]));
  return chunks;
}

export function replayChunks(chunks, options = {}) {
  const parser = new FeedParser(options);
  for (const chunk of chunks) parser.feed(chunk);
  parser.end();
  return parser.tree;
}

// 兼容性别名
export const QipuParser = FeedParser;
export const parseQipu = parseRecord;
export const QipuTree = ScoreTree;
