// qipu/desk.mjs — 复盘桌会话：主谱读谱游标与旁支签出位置相互独立，
// 所有定位都走 ScoreTree 的可验证祖先序列；流式解析中的跳转按
// “先访问同形旁支，再补尾符闭合内层分支，最后落实跳转”的顺序处理。

import { PathError, FeedParser } from './core.mjs';

export function pathKey(path) {
  return Array.isArray(path) ? path.join('/') : String(path);
}

// 取跳转目标在活树中“最长可验证祖先前缀”之后、同一分叉点上的已存在侧支：
// 它与请求方向共享祖先序列（同形），但取不同的子序号且标记为旁支。
export function findIsomorphicBranch(tree, targetPath) {
  let resolvedLen = 0;
  while (resolvedLen < targetPath.length
    && tree.tryResolvePath(targetPath.slice(0, resolvedLen + 1)) !== null) {
    resolvedLen += 1;
  }
  for (let len = resolvedLen; len >= 1; len -= 1) {
    const forkPath = targetPath.slice(0, len);
    const forkId = tree.tryResolvePath(forkPath);
    if (forkId === null) continue;
    const targetOrdinal = targetPath[len];
    const kids = tree.childIds(forkId);
    for (let ord = 0; ord < kids.length; ord += 1) {
      if (ord === targetOrdinal) continue;
      const candidateId = kids[ord];
      if (tree.node(candidateId).main === false) {
        return { path: [...forkPath, ord], forkPath: forkPath.slice(), ordinal: ord, nodeId: candidateId };
      }
    }
  }
  return null;
}

export class ReviewDesk {
  constructor(tree, { mainIndex = -1 } = {}) {
    this.tree = tree;
    const mainNodes = tree.lines[0].nodes;
    this.mainIndex = Math.max(-1, Math.min(mainIndex, mainNodes.length - 1));
    this.mainPath = this._mainPath();
    // 当前棋盘视图（始终是一条可验证路径；[] 为虚拟根空盘）
    this.viewPath = this.mainPath.slice();
    this.viewLineId = 0;
    this.viewIndex = this.mainIndex; // -1 表示线首之前（根/分叉点盘面）
    // 已签出的旁支位置：branchRootKey -> { lineId, path, index }
    // 每个分支线一条记录，在线内重复访问时只更新该条，绝不触碰 mainPath。
    this.checkouts = new Map();
    this.navLog = [];
    this.pendingJump = null;
    this.history = [];
    this._log('init', { path: this.viewPath.slice() });
  }

  _log(kind, detail) {
    const entry = { seq: this.navLog.length, kind, order: this.navLog.length, ...detail };
    this.navLog.push(entry);
    return entry;
  }

  _mainPath() {
    if (this.mainIndex < 0) return [];
    return this.tree.pathOf(this.tree.lines[0].nodes[this.mainIndex]);
  }

  _branchRootKey(lineId) {
    const line = this.tree.lines[lineId];
    const rootId = line.rootNode ?? line.nodes[0];
    return pathKey(this.tree.pathOf(rootId));
  }

  // 把当前视图位置记为其所在分支线的签出位置（主线不签出）。
  _rememberCheckout() {
    const lineId = this.viewLineId;
    if (lineId <= 0) return null;
    const key = this._branchRootKey(lineId);
    const record = { lineId, path: this.viewPath.slice(), index: this.viewIndex };
    this.checkouts.set(key, record);
    return { key, ...record };
  }

  // ---------- 主谱读谱状态（独立于旁支签出） ----------

  mainStep(delta) {
    const n = this.tree.lines[0].nodes.length;
    this.mainIndex = Math.max(-1, Math.min(n - 1, this.mainIndex + delta));
    this.mainPath = this._mainPath();
    this.viewPath = this.mainPath.slice();
    this.viewLineId = 0;
    this.viewIndex = this.mainIndex;
    this._log('main-step', { delta, mainIndex: this.mainIndex, path: this.viewPath.slice() });
    return this.snapshot();
  }

  showMain() {
    this.viewPath = this.mainPath.slice();
    this.viewLineId = 0;
    this.viewIndex = this.mainIndex;
    this._log('show-main', { path: this.viewPath.slice() });
    return this.snapshot();
  }

  mainPosition() {
    return { index: this.mainIndex, total: this.tree.lines[0].nodes.length, path: this.mainPath.slice() };
  }

  mainGoTo(index) {
    const n = this.tree.lines[0].nodes.length;
    this.mainIndex = Math.max(-1, Math.min(n - 1, index));
    this.mainPath = this._mainPath();
    this.viewPath = this.mainPath.slice();
    this.viewLineId = 0;
    this.viewIndex = this.mainIndex;
    this._log('main-goto', { index: this.mainIndex, path: this.viewPath.slice() });
    return this.snapshot();
  }

  // ---------- 任意祖先序列跳转 ----------

  jumpTo(path, { reason = 'jump' } = {}) {
    const id = this.tree.tryResolvePath(path);
    if (id === null) return this._deferJump(path, reason);
    this._setView(path, { reason });
    this._rememberCheckout();
    if (this.pendingJump && pathKey(this.pendingJump.targetPath) === pathKey(path)) {
      this.pendingJump = null;
      this._log('jump-resolved', { path: path.slice(), reason });
    }
    return this.snapshot();
  }

  _deferJump(targetPath, reason) {
    const iso = findIsomorphicBranch(this.tree, targetPath);
    const record = { targetPath: targetPath.slice(), isoPath: iso ? iso.path.slice() : null, status: 'deferred' };
    this.pendingJump = record;
    this._log('jump-request-deferred', { targetPath: targetPath.slice(), reason });
    if (iso) {
      // 规则：跳转请求先访问同形旁支（只改视图与该旁支签出，不动主谱游标）。
      this._setView(iso.path, { reason: 'isomorphic-visit' });
      this._rememberCheckout();
      record.status = 'visiting-isomorphic';
      this._log('isomorphic-visit', {
        path: iso.path.slice(),
        forkPath: iso.forkPath.slice(),
        targetPath: targetPath.slice(),
      });
    }
    return { ...this.snapshot(), jump: record };
  }

  // 流式重播每喂完一段后调用：目标路径一旦可验证，就落实挂起的跳转。
  flushPendingJump() {
    if (!this.pendingJump) return null;
    const target = this.pendingJump.targetPath;
    if (this.tree.tryResolvePath(target) === null) return { status: 'waiting', pending: this.pendingJump };
    this.pendingJump = null;
    this._setView(target, { reason: 'jump-flush' });
    this._rememberCheckout();
    this._log('jump-resolved', { path: target.slice() });
    return { status: 'resolved', path: target.slice(), snapshot: this.snapshot() };
  }

  // ---------- 旁支签出 / 退回分歧点 ----------

  // 展开（签出）一条分支线；若此前在该旁支读过，恢复其签出位置。
  openBranchLine(lineId) {
    const line = this.tree.lines[lineId];
    if (!line) throw new PathError(`分支线不存在: ${lineId}`, []);
    const key = this._branchRootKey(lineId);
    const saved = this.checkouts.get(key);
    if (saved && saved.index >= 0) {
      this._setView(saved.path.slice(), { reason: 'open-branch', lineId });
    } else if (saved) {
      // 签出停在分歧点（lineStep 回退到 -1 的钳制表示）：分叉节点属于父线，
      // 这里保持“本分支线上的分叉位”，不能强制按 lineId 在本线节点表中查找。
      this.viewPath = line.forkNode === 0 ? [] : this.tree.pathOf(line.forkNode);
      this.viewLineId = lineId;
      this.viewIndex = -1;
      this.history.push({ path: this.viewPath.slice(), reason: 'open-branch-fork' });
      if (this.history.length > 200) this.history.shift();
      this._log('view', { path: this.viewPath.slice(), reason: 'open-branch-fork', lineId });
    } else {
      const rootId = line.rootNode ?? line.nodes[0];
      this._setView(this.tree.pathOf(rootId), { reason: 'open-branch', lineId });
    }
    this._rememberCheckout();
    this._log('checkout', { lineId, key, restored: Boolean(saved), path: this.viewPath.slice(), index: this.viewIndex });
    return this.snapshot();
  }

  // 在当前所在谱线内前进/后退一手；index=-1 表示线首之前的分叉点盘面。
  lineStep(delta) {
    const line = this.tree.lines[this.viewLineId];
    if (!line) return this.snapshot();
    if (line.id === 0) return this.mainStep(delta);
    const next = Math.max(-1, Math.min(line.nodes.length - 1, this.viewIndex + delta));
    this.viewIndex = next;
    if (next < 0) {
      this.viewPath = line.forkNode === 0 ? [] : this.tree.pathOf(line.forkNode);
    } else {
      this.viewPath = this.tree.pathOf(line.nodes[next]);
    }
    this._log('line-step', { lineId: line.id, delta, index: next, path: this.viewPath.slice() });
    this._rememberCheckout();
    return this.snapshot();
  }

  // 退回当前旁支的分歧点（签出记录保留，主谱游标不变）。
  returnToFork() {
    const line = this.tree.lines[this.viewLineId];
    if (!line || line.id === 0) {
      this.showMain();
      return this.snapshot();
    }
    const forkPath = line.forkNode === 0 ? [] : this.tree.pathOf(line.forkNode);
    this.viewPath = forkPath.slice();
    this.viewLineId = this.tree.lineAt(line.forkNode) ?? 0;
    this.viewIndex = -1;
    this._log('return-to-fork', { lineId: line.id, forkPath: forkPath.slice() });
    return this.snapshot();
  }

  _setView(path, { reason = 'view', lineId = null } = {}) {
    const id = this.tree.resolvePath(path); // 严格验证祖先序列
    this.viewPath = path.slice();
    const lid = lineId ?? (id === 0 ? 0 : this.tree.lineAt(id)); // 虚拟根归属主谱 L0
    this.viewLineId = lid;
    const line = this.tree.lines[lid];
    this.viewIndex = line.nodes.indexOf(id);
    this.history.push({ path: path.slice(), reason });
    if (this.history.length > 200) this.history.shift();
    this._log('view', { path: path.slice(), reason, lineId: lid });
    return id;
  }

  currentBoard() {
    return this.tree.boardAtPath(this.viewPath);
  }

  currentNode() {
    return this.tree.node(this.tree.resolvePath(this.viewPath));
  }

  currentChoices() {
    const id = this.tree.resolvePath(this.viewPath);
    const currentLineId = this.tree.lineAt(id);
    return this.tree.childIds(id).map((childId, ordinal) => {
      const lineId = this.tree.lineAt(childId);
      const line = this.tree.lines[lineId];
      let kind = 'same-line';
      if (line && line.rootNode === childId && line.forkNode === id) {
        kind = 'branch-root';
      } else if (this.tree.mainAt(childId) === 1) {
        kind = 'main-continuation';
      } else if (lineId !== currentLineId) {
        kind = 'other-line';
      }
      return {
        ordinal,
        path: this.tree.pathOf(childId),
        node: this.tree.node(childId),
        lineId,
        isMain: this.tree.mainAt(childId) === 1,
        kind,
      };
    });
  }

  snapshot() {
    return {
      mainIndex: this.mainIndex,
      mainPath: this.mainPath.slice(),
      viewPath: this.viewPath.slice(),
      viewLineId: this.viewLineId,
      viewIndex: this.viewIndex,
      checkouts: [...this.checkouts.entries()].map(([key, v]) => ({ key, ...v, path: v.path.slice() })),
      pendingJump: this.pendingJump
        ? {
            ...this.pendingJump,
            targetPath: this.pendingJump.targetPath.slice(),
            isoPath: this.pendingJump.isoPath?.slice() ?? null,
          }
        : null,
    };
  }

  toJSON() {
    return this.snapshot();
  }

  static restore(tree, state) {
    const desk = new ReviewDesk(tree, { mainIndex: state.mainIndex });
    desk.mainPath = state.mainPath.slice();
    desk.viewPath = state.viewPath.slice();
    desk.viewLineId = state.viewLineId;
    desk.viewIndex = state.viewIndex;
    desk.checkouts = new Map((state.checkouts || []).map((c) => [c.key, { ...c, path: c.path.slice() }]));
    desk.pendingJump = state.pendingJump ? { ...state.pendingJump } : null;
    return desk;
  }
}

// “分段重播 + 跳转时序”验收脚本：在样例第三层最末手 Wb6 之后、
// 最内层闭括号之前注入跳转请求，验证先访问同形旁支、再补尾符、最后落实。
export function runJumpChoreography(tree, recordText) {
  const mainBf3Path = tree.pathOf(tree.lines[0].nodes[4]); // 主谱第 5 手 Bf3
  const isoLine = tree.lines[1];
  const isoRootPath = tree.pathOf(isoLine.rootNode ?? isoLine.nodes[0]);

  const text = recordText;
  const marker = 'Ba3 Wb6';
  const markerAt = text.indexOf(marker);
  if (markerAt < 0) throw new Error('样例中找不到跳转注入标记 Ba3 Wb6');
  const closeAt = text.indexOf(')', markerAt + marker.length);
  if (closeAt < 0) throw new Error('找不到最内层分支尾符 )');

  const parser = new FeedParser();
  const liveTree = parser.tree;
  const stages = [];
  let fed = 0;
  const feedRange = (end) => {
    for (let i = fed; i < end; i += 1) {
      parser.feed(text[i]);
      fed = i + 1;
    }
  };

  feedRange(closeAt); // 喂到最内层 ')' 之前：主谱下一手 Bf3 尚未进入活树
  const pendingAtomAtInjection = parser.pendingAtom;
  const openDepthAtInjection = parser.openBranchCount;
  // 前缀已含主谱前 4 手（Bd4..Wd5），主谱读谱游标停在 Wd5。
  const desk = new ReviewDesk(liveTree, { mainIndex: 3 });
  const jumpResult = desk.jumpTo(mainBf3Path.slice()); // 目标在活树中尚不存在
  stages.push({
    stage: 'jump-request',
    pendingAtom: pendingAtomAtInjection,
    openDepth: openDepthAtInjection,
    jumpStatus: jumpResult.jump?.status ?? 'resolved',
  });
  stages.push({
    stage: 'after-iso-visit',
    viewPath: desk.viewPath.slice(),
    expectedIsoPath: isoRootPath.slice(),
    mainPath: desk.mainPath.slice(),
    mainCursorExpected: [0, 0, 0, 0],
  });

  parser.feed(text[closeAt]); // 补入结束最内层分支的尾符 ')'
  fed = closeAt + 1;
  desk.flushPendingJump();
  feedRange(text.length); // 剩余谱文继续逐字节重播
  parser.end();
  const flush = desk.flushPendingJump();
  stages.push({ stage: 'tail-and-rest', tail: ')', flushStatus: flush?.status ?? null, finalPath: desk.viewPath.slice() });

  const order = desk.navLog.map((e) => e.kind);
  const isoIndex = order.indexOf('isomorphic-visit');
  const resolvedIndex = order.lastIndexOf('jump-resolved');
  const liveBoard = desk.currentBoard().diagram();
  const refBoard = tree.boardAtPath(mainBf3Path).diagram();
  const checkoutKey = desk._branchRootKey(1);

  return {
    mainBf3Path: mainBf3Path.slice(),
    isoRootPath: isoRootPath.slice(),
    stages,
    navOrder: order,
    isoBeforeResolve: isoIndex >= 0 && resolvedIndex >= 0 && isoIndex < resolvedIndex,
    isoVisitedCorrectly: pathKey(desk.navLog.find((e) => e.kind === 'isomorphic-visit')?.path ?? []) === pathKey(isoRootPath),
    finalPathMatchesTarget: pathKey(desk.viewPath) === pathKey(mainBf3Path),
    mainCursorPreserved: pathKey(desk.mainPath) === pathKey([0, 0, 0, 0]),
    boardMatchesReference: JSON.stringify(liveBoard) === JSON.stringify(refBoard),
    checkoutIsoPath: desk.checkouts.get(checkoutKey)?.path.slice() ?? null,
    pendingAtomAtInjection,
    openDepthAtInjection,
    desk,
  };
}
