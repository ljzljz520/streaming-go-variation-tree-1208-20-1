// qipu/acceptance.mjs — 按任务描述编排的端到端验收，CLI 与 node:test 共用。
import {
  parseRecord,
  replayByteByByte,
  replayChunks,
  cutAroundBrackets,
  FeedParser,
} from './core.mjs';
import { ReviewDesk, runJumpChoreography, pathKey } from './desk.mjs';
import {
  COURSEWARE_DEMO_RECORD,
  CoursewareBuilder,
  buildCourseware,
  generateQuestionBank,
  mulberry32,
  questionFingerprint,
} from './courseware.mjs';
import { SAMPLE_RECORD, SAMPLE_FIXTURE } from './sample.generated.mjs';

export { mulberry32 };

function diagramMap(tree) {
  const map = new Map();
  for (const leaf of tree.leafDiagrams()) map.set(pathKey(leaf.path), leaf.diagram);
  return map;
}

function assertLeafFixtures(tree) {
  const got = diagramMap(tree);
  if (got.size !== SAMPLE_FIXTURE.leaves.length) {
    throw new Error(`叶节点数 ${got.size}，手摆图 ${SAMPLE_FIXTURE.leaves.length}`);
  }
  for (const fx of SAMPLE_FIXTURE.leaves) {
    const key = pathKey(fx.path);
    const diag = got.get(key);
    if (!diag) throw new Error(`缺少叶节点路径 ${key}（${fx.name}）`);
    if (JSON.stringify(diag) !== JSON.stringify(fx.diagram)) {
      throw new Error(`叶 ${key} 盘面与手摆图不一致\n得到:\n${diag.join('\n')}\n应为:\n${fx.diagram.join('\n')}`);
    }
  }
}

export function scriptedIsolation() {
  const tree = parseRecord(SAMPLE_RECORD);
  const desk = new ReviewDesk(tree, { mainIndex: 3 });
  if (pathKey(desk.mainPath) !== '0/0/0/0') throw new Error('初始主谱游标应为 Wd5 [0,0,0,0]');

  desk.openBranchLine(1);
  desk.lineStep(1); // We6（index 1）
  desk.lineStep(1); // Be3（index 2）
  desk.lineStep(1); // Wc6（index 3，G1 线终局）
  const g1Pos = desk.viewPath.slice();
  if (pathKey(g1Pos) !== '0/0/0/0/0/0/1/0') throw new Error(`G1 位置错误: ${g1Pos}`);

  desk.openBranchLine(2);
  desk.lineStep(1); // Wh3
  const g2Pos = desk.viewPath.slice();
  if (pathKey(g2Pos) !== '0/0/0/0/0/0/0/0') throw new Error(`G2 位置错误: ${g2Pos}`);

  desk.openBranchLine(3);
  desk.lineStep(1); // Wb6
  const g3Pos = desk.viewPath.slice();
  if (pathKey(g3Pos) !== '0/0/0/0/0/0/0/0/0/0') throw new Error(`G3 位置错误: ${g3Pos}`);

  desk.returnToFork();
  desk.openBranchLine(3);
  if (pathKey(desk.viewPath) !== pathKey(g3Pos)) throw new Error('重复访问 G3 未恢复签出位置');

  desk.openBranchLine(2);
  if (pathKey(desk.viewPath) !== pathKey(g2Pos)) throw new Error('重复访问 G2 未恢复签出位置');

  desk.openBranchLine(3);
  if (pathKey(desk.viewPath) !== pathKey(g3Pos)) throw new Error('再次访问 G3 位置被覆盖');

  if (pathKey(desk.mainPath) !== '0/0/0/0') throw new Error('旁支访问覆盖了主谱读谱状态');

  desk.mainStep(1); // 主谱前进到 Bf3
  if (pathKey(desk.mainPath) !== '0/0/0/0/1') throw new Error('主谱步进位置错误');

  desk.openBranchLine(1);
  if (pathKey(desk.viewPath) !== pathKey(g1Pos)) throw new Error('主谱移动后 G1 签出位置丢失/被覆盖');
  if (pathKey(desk.mainPath) !== '0/0/0/0/1') throw new Error('打开旁支改变了主谱游标');

  const state = desk.toJSON();
  const restored = ReviewDesk.restore(tree, state);
  if (JSON.stringify(restored.snapshot()) !== JSON.stringify(state)) {
    throw new Error('会话快照序列化/恢复不一致');
  }
  return { g1Pos, g2Pos, g3Pos, mainPath: desk.mainPath.slice() };
}

export function randomWalkInvariants(iterations = 1500, seed = 20261212) {
  const tree = parseRecord(SAMPLE_RECORD);
  const desk = new ReviewDesk(tree, { mainIndex: -1 });
  const rand = mulberry32(seed);
  const allPaths = [];
  for (let id = 0; id < tree.nodeCount; id += 1) {
    if (id !== 0) allPaths.push(tree.pathOf(id));
  }
  let mainIndexModel = -1;
  for (let i = 0; i < iterations; i += 1) {
    const op = Math.floor(rand() * 8);
    switch (op) {
      case 0:
        desk.mainStep(1);
        mainIndexModel = Math.min(tree.lines[0].nodes.length - 1, mainIndexModel + 1);
        break;
      case 1:
        desk.mainStep(-1);
        mainIndexModel = Math.max(-1, mainIndexModel - 1);
        break;
      case 2:
        desk.mainGoTo(Math.floor(rand() * tree.lines[0].nodes.length));
        mainIndexModel = desk.mainIndex;
        break;
      case 3:
        desk.openBranchLine(1 + Math.floor(rand() * 3));
        break;
      case 4: {
        const onMain = desk.viewLineId === 0;
        const d = rand() < 0.5 ? 1 : -1;
        desk.lineStep(d);
        // lineStep 在主线上委托 mainStep，会推进主谱读谱游标。
        if (onMain) mainIndexModel = Math.max(-1, Math.min(tree.lines[0].nodes.length - 1, mainIndexModel + d));
        break;
      }
      case 5:
        desk.returnToFork();
        break;
      case 6:
        desk.showMain();
        break;
      case 7:
        desk.jumpTo(allPaths[Math.floor(rand() * allPaths.length)]);
        break;
      default:
        break;
    }
    // 不变量 1：当前视图路径必须可验证。
    tree.resolvePath(desk.viewPath);
    // 不变量 2：主谱游标只由主谱操作（含主线上的 lineStep）改变。
    if (desk.mainIndex !== mainIndexModel) {
      throw new Error(`随机游走第 ${i} 步后 mainIndex 被意外改变: ${desk.mainIndex} != ${mainIndexModel}`);
    }
    if (pathKey(desk.mainPath) !== pathKey(desk._mainPath())) {
      throw new Error('mainPath 与 mainIndex 不一致');
    }
    // 不变量 3：每条签出记录的路径都可验证；线内位置（index>=0）必须属于登记分支线。
    for (const c of desk.snapshot().checkouts) {
      const id = tree.resolvePath(c.path);
      if (c.index >= 0 && tree.lineAt(id) !== c.lineId) {
        throw new Error(`签出 ${c.key} 的节点不属于线 ${c.lineId}`);
      }
    }
    // 不变量 4：快照可往返。
    const back = ReviewDesk.restore(tree, desk.toJSON());
    if (JSON.stringify(back.snapshot()) !== JSON.stringify(desk.snapshot())) {
      throw new Error(`随机游走第 ${i} 步快照往返不一致`);
    }
  }
  // 反复访问三条旁支，签出位置各自保留。
  const probes = [];
  for (const lineId of [1, 2, 3, 2, 1, 3]) {
    desk.openBranchLine(lineId);
    probes.push({ lineId, path: desk.viewPath.slice() });
  }
  return { iterations, probes, checkouts: desk.snapshot().checkouts.length };
}

export function runAcceptance() {
  const checks = [];
  const check = (name, fn) => {
    const started = performance.now();
    try {
      const detail = fn();
      checks.push({ name, ok: true, ms: Math.round((performance.now() - started) * 1000) / 1000, detail: detail ?? null });
    } catch (err) {
      checks.push({
        name,
        ok: false,
        ms: Math.round((performance.now() - started) * 1000) / 1000,
        error: err && err.message ? err.message : String(err),
      });
    }
  };

  const referenceTree = parseRecord(SAMPLE_RECORD);

  check('样例含恰好三层括号变化（4 条线，最大深度 3）', () => {
    const depths = referenceTree.lines.map((l) => l.depth);
    if (referenceTree.lines.length !== 4 || Math.max(...depths) !== 3) {
      throw new Error(`lines=${referenceTree.lines.length} depths=${JSON.stringify(depths)}`);
    }
    return { lines: referenceTree.lines.length, depths };
  });

  check('整谱解析：4 个叶节点盘面与手摆图逐格一致', () => assertLeafFixtures(referenceTree));

  check('括号前后切分后分段重播：树结构与叶图一致', () => {
    const chunks = cutAroundBrackets(SAMPLE_RECORD);
    const tree = replayChunks(chunks);
    if (JSON.stringify(tree.dump()) !== JSON.stringify(referenceTree.dump())) {
      throw new Error('切分重播树结构与整谱解析不一致');
    }
    assertLeafFixtures(tree);
    return { chunks: chunks.length };
  });

  check('逐字符（字节）重播：树结构与叶图一致', () => {
    const tree = replayByteByByte(SAMPLE_RECORD);
    if (JSON.stringify(tree.dump()) !== JSON.stringify(referenceTree.dump())) {
      throw new Error('逐字符重播树结构不一致');
    }
    assertLeafFixtures(tree);
    return { chars: [...SAMPLE_RECORD].length };
  });

  check('逐 UTF-8 字节喂入（含中文注释）：结果一致', () => {
    const bytes = new TextEncoder().encode(SAMPLE_RECORD);
    const parser = new FeedParser();
    for (const b of bytes) parser.feed(b);
    const tree = parser.end();
    if (JSON.stringify(tree.dump()) !== JSON.stringify(referenceTree.dump())) {
      throw new Error('逐字节 UTF-8 重播树结构不一致');
    }
    assertLeafFixtures(tree);
    return { bytes: bytes.length };
  });

  check('多种随机切分（1..9 字符块，12 个种子）：结果稳定', () => {
    for (const seed of [1, 2, 3, 7, 11, 42, 100, 2024, 2026, 31337, 88888, 120820]) {
      const rand = mulberry32(seed);
      const chunks = [];
      let i = 0;
      while (i < SAMPLE_RECORD.length) {
        const n = 1 + Math.floor(rand() * 9);
        chunks.push(SAMPLE_RECORD.slice(i, i + n));
        i += n;
      }
      const tree = replayChunks(chunks);
      if (JSON.stringify(tree.dump()) !== JSON.stringify(referenceTree.dump())) {
        throw new Error(`种子 ${seed} 的随机分块重播不一致`);
      }
    }
    return { seeds: 12 };
  });

  check('半截手原子可跨 feed 保持（Bd | 4 → Bd4）', () => {
    const p = new FeedParser();
    p.feed('1. Bd');
    if (p.pendingAtom !== 'Bd') throw new Error(`pendingAtom=${p.pendingAtom}`);
    p.feed('4 We4');
    const tree = p.end();
    if (tree.moveCount !== 2 || tree.node(1).text !== 'Bd4' || tree.node(2).text !== 'We4') {
      throw new Error('跨片段手原子提交失败');
    }
    return { pending: 'Bd' };
  });

  check('跳转时序：先访问同形旁支，补内层尾符，再落实主谱目标', () => {
    const r = runJumpChoreography(referenceTree, SAMPLE_RECORD);
    const failures = [];
    if (!r.isoBeforeResolve) failures.push('同形旁支访问未发生在跳转落实之前');
    if (!r.isoVisitedCorrectly) failures.push(`同形旁支路径错误: ${JSON.stringify(r.navOrder)}`);
    if (!r.finalPathMatchesTarget) failures.push(`最终路径 ${r.desk.viewPath} != 目标 ${r.mainBf3Path}`);
    if (!r.mainCursorPreserved) failures.push(`主谱游标被覆盖: ${r.desk.mainPath}`);
    if (!r.boardMatchesReference) failures.push('活树重放棋盘与参考树不一致');
    if (pathKey(r.checkoutIsoPath ?? []) !== pathKey(r.isoRootPath)) failures.push('同形旁支签出位置未记录');
    if (r.openDepthAtInjection !== 3) failures.push(`注入时应有 3 个未闭合分支，实际 ${r.openDepthAtInjection}`);
    if (failures.length) throw new Error(failures.join('；'));
    return {
      navOrder: r.navOrder,
      isoPath: r.isoRootPath,
      targetPath: r.mainBf3Path,
      openDepthAtInjection: r.openDepthAtInjection,
    };
  });

  check('手工谱表验收：重复访问中主谱游标与旁支签出互不覆盖', () => scriptedIsolation());

  check('随机操作 1500 步：路径可验证、状态不串、快照可往返', () => randomWalkInvariants());

  check('非法祖先序列被拒绝（PathError）', () => {
    let threw = false;
    try {
      referenceTree.resolvePath([0, 0, 9]);
    } catch (err) {
      threw = err.name === 'PathError';
    }
    if (!threw) throw new Error('越界路径未抛出 PathError');
    return { rejected: [0, 0, 9] };
  });

  check('课件断点枚举：括号与转义评语内每个断点重播，题面/轮走方/遮住后续与整读分毫不差', () => {
    const spec = { line: 1, stops: [1, 3] };
    const reference = JSON.stringify(buildCourseware(COURSEWARE_DEMO_RECORD, spec));
    const text = COURSEWARE_DEMO_RECORD;
    // 演示谱必须真的含有括号与转义序列，否则下方枚举覆盖不到这些断点类型。
    const parens = (text.match(/[()]/g) || []).length;
    const escapes = (text.match(/\\[{}\\]/g) || []).length;
    if (parens === 0 || escapes === 0) throw new Error('演示谱缺少括号或转义序列，断点枚举失去意义');
    for (let i = 1; i < text.length; i += 1) {
      const builder = new CoursewareBuilder(spec);
      builder.feed(text.slice(0, i));
      builder.feed(text.slice(i));
      if (JSON.stringify(builder.end()) !== reference) {
        throw new Error(`断点 ${i}/${text.length} 处课件与整读不一致`);
      }
    }
    // 逐 UTF-8 字节喂入同样必须一致（评语含多字节字符与转义符）。
    const byteBuilder = new CoursewareBuilder(spec);
    for (const b of new TextEncoder().encode(text)) byteBuilder.feed(b);
    if (JSON.stringify(byteBuilder.end()) !== reference) {
      throw new Error('逐字节喂入的课件与整读不一致');
    }
    return { splits: text.length - 1, parens, escapes, bytes: new TextEncoder().encode(text).length };
  });

  check('题库 40 题：外观相同但轮到不同方走的局面判分不串', () => {
    const { bank, questions, collisionPairs } = generateQuestionBank();
    if (bank.size !== 40) throw new Error(`题库应为 40 题，实际 ${bank.size}`);
    if (collisionPairs.length !== 20) throw new Error(`同貌对应为 20，实际 ${collisionPairs.length}`);
    for (const [a, b] of collisionPairs) {
      const qa = bank.get(a);
      const qb = bank.get(b);
      if (JSON.stringify(qa.diagram) !== JSON.stringify(qb.diagram)) throw new Error(`${a}/${b} 盘面不同`);
      if (qa.sideToMove === qb.sideToMove) throw new Error(`${a}/${b} 轮到同一方`);
      if (questionFingerprint(qa) === questionFingerprint(qb)) throw new Error(`${a}/${b} 指纹相同`);
    }
    let own = 0;
    let cross = 0;
    for (const q of questions) {
      if (bank.score(q.id, q.answer.text).correct) own += 1;
      for (const other of questions) {
        if (other.id !== q.id && bank.score(other.id, q.answer.text).correct) cross += 1;
      }
    }
    if (own !== 40) throw new Error(`自答对题数 ${own}/40`);
    if (cross !== 0) throw new Error(`交叉判分出现 ${cross} 次串题`);
    return { questions: bank.size, collisionPairs: collisionPairs.length, own, cross };
  });

  const ok = checks.every((c) => c.ok);
  return { ok, total: checks.length, passed: checks.filter((c) => c.ok).length, checks };
}
