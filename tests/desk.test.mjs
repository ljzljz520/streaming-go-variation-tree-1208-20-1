import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRecord } from '../src/qipu/core.mjs';
import { ReviewDesk, runJumpChoreography, pathKey } from '../src/qipu/desk.mjs';
import { scriptedIsolation, randomWalkInvariants } from '../src/qipu/acceptance.mjs';
import { SAMPLE_RECORD } from '../src/qipu/sample.generated.mjs';

test('跳转时序：请求未落地目标时先访问同形旁支，补内层尾符后落实', () => {
  const tree = parseRecord(SAMPLE_RECORD);
  const r = runJumpChoreography(tree, SAMPLE_RECORD);
  assert.equal(r.openDepthAtInjection, 3);
  assert.ok(r.isoBeforeResolve, '同形旁支访问必须早于跳转落实');
  assert.ok(r.isoVisitedCorrectly);
  assert.ok(r.finalPathMatchesTarget);
  assert.ok(r.mainCursorPreserved);
  assert.ok(r.boardMatchesReference);
  assert.equal(pathKey(r.checkoutIsoPath), pathKey(r.isoRootPath));
  const isoIdx = r.navOrder.indexOf('isomorphic-visit');
  const resolvedIdx = r.navOrder.lastIndexOf('jump-resolved');
  assert.ok(isoIdx >= 0 && resolvedIdx > isoIdx);
});

test('手工谱表：重复访问三条旁支后，主谱游标与签出位置互不覆盖', () => {
  const result = scriptedIsolation();
  assert.equal(pathKey(result.mainPath), '0/0/0/0/1');
  assert.deepEqual(result.g1Pos, [0, 0, 0, 0, 0, 0, 1, 0]);
  assert.deepEqual(result.g2Pos, [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(result.g3Pos, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test('1500 步随机操作下状态不变量与快照往返成立', () => {
  const r = randomWalkInvariants(1500, 20261212);
  assert.equal(r.iterations, 1500);
  assert.ok(r.checkouts >= 1);
});

test('主谱步进只改主谱游标；展开旁支与跳转不改 mainPath', () => {
  const tree = parseRecord(SAMPLE_RECORD);
  const desk = new ReviewDesk(tree);
  assert.deepEqual(desk.mainPath, []);
  desk.mainStep(1);
  assert.equal(pathKey(desk.mainPath), '0'); // Bd4（index 0）
  desk.mainStep(3); // 再前进 3 手到 Wd5（index 3）
  assert.equal(desk.mainIndex, 3);
  assert.equal(pathKey(desk.mainPath), '0/0/0/0');
  desk.openBranchLine(1);
  assert.equal(pathKey(desk.mainPath), '0/0/0/0');
  desk.jumpTo([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // G3 终局 Wb6
  assert.equal(pathKey(desk.mainPath), '0/0/0/0');
  desk.returnToFork();
  desk.showMain();
  assert.equal(pathKey(desk.viewPath), '0/0/0/0');
});

test('非法祖先序列被严格拒绝；不可解析的跳转进入挂起而不产生错误盘面', () => {
  const tree = parseRecord(SAMPLE_RECORD);
  const desk = new ReviewDesk(tree);
  assert.throws(() => tree.resolvePath([0, 0, 9]), /祖先序列无法验证/);
  const result = desk.jumpTo([0, 0, 9]);
  assert.equal(result.jump.status, 'deferred');
  assert.equal(result.jump.isoPath, null);
  assert.deepEqual(desk.viewPath, []); // 没有同形旁支可访问时视图保持原位
});

test('会话快照可序列化并恢复到同一状态', () => {
  const tree = parseRecord(SAMPLE_RECORD);
  const desk = new ReviewDesk(tree, { mainIndex: 2 });
  desk.openBranchLine(1);
  desk.lineStep(2);
  const json = JSON.stringify(desk.toJSON());
  const restored = ReviewDesk.restore(tree, JSON.parse(json));
  assert.deepEqual(restored.snapshot(), desk.snapshot());
  assert.deepEqual(restored.currentBoard().diagram(), desk.currentBoard().diagram());
});

test('签出停在分歧点（线首再后退）时重复打开该线不崩溃且恢复分叉位', () => {
  const tree = parseRecord(SAMPLE_RECORD);
  const forkOfLine2 = [0, 0, 0, 0, 0, 0]; // We6，line2 的分叉节点（属于 line1）
  const forkOfLine3 = [0, 0, 0, 0, 0, 0, 0, 0]; // Wh3，line3 的分叉节点（属于 line2）

  const desk = new ReviewDesk(tree, { mainIndex: 3 });
  desk.openBranchLine(2); // 落在 line2 根 Bg2 [..0,0,0,0]
  assert.equal(desk.viewIndex, 0);
  desk.lineStep(-1); // 从线首退到分歧点
  assert.equal(desk.viewIndex, -1);
  assert.deepEqual(desk.viewPath, forkOfLine2);
  assert.equal(desk.viewLineId, 2);
  assert.deepEqual(desk.currentBoard().diagram(), tree.boardAtPath(forkOfLine2).diagram());

  desk.openBranchLine(2); // 重复访问：恢复签出的分叉位，不得按 lineId 强查父线节点表
  assert.equal(desk.viewLineId, 2);
  assert.equal(desk.viewIndex, -1);
  assert.deepEqual(desk.viewPath, forkOfLine2);
  assert.deepEqual(desk.currentBoard().diagram(), tree.boardAtPath(forkOfLine2).diagram());

  desk.openBranchLine(3);
  desk.lineStep(-1); // line3 根 Ba3 退到 Wh3 分叉
  assert.deepEqual(desk.viewPath, forkOfLine3);
  desk.openBranchLine(3);
  assert.equal(desk.viewIndex, -1);
  assert.deepEqual(desk.viewPath, forkOfLine3);

  // 分叉位再前进应回到该线根，而不是跳到父线续线
  desk.lineStep(1);
  assert.equal(pathKey(desk.viewPath), '0/0/0/0/0/0/0/0/0'); // Ba3（line3 根）
  assert.equal(desk.viewLineId, 3);

  // 主谱游标始终未被旁支后退/重开覆盖
  assert.equal(pathKey(desk.mainPath), '0/0/0/0');
});

test('currentChoices 按可验证结构区分分支根、主谱延续与本线续手', () => {
  const tree = parseRecord(SAMPLE_RECORD);
  const desk = new ReviewDesk(tree);
  const kindsAt = (path) => {
    desk.jumpTo(path);
    return desk.currentChoices().map((c) => ({ move: c.node.text, kind: c.kind, lineId: c.lineId }));
  };

  assert.deepEqual(kindsAt([]), [{ move: 'Bd4', kind: 'main-continuation', lineId: 0 }]);
  assert.deepEqual(kindsAt([0, 0, 0, 0]), [
    { move: 'Bf4', kind: 'branch-root', lineId: 1 },
    { move: 'Bf3', kind: 'main-continuation', lineId: 0 },
  ]);
  assert.deepEqual(kindsAt([0, 0, 0, 0, 0]), [
    { move: 'We6', kind: 'same-line', lineId: 1 },
  ]);
  assert.deepEqual(kindsAt([0, 0, 0, 0, 0, 0]), [
    { move: 'Bg2', kind: 'branch-root', lineId: 2 },
    { move: 'Be3', kind: 'same-line', lineId: 1 },
  ]);
  assert.deepEqual(kindsAt([0, 0, 0, 0, 0, 0, 0, 0]), [
    { move: 'Ba3', kind: 'branch-root', lineId: 3 },
    { move: 'Bb5', kind: 'same-line', lineId: 2 },
  ]);
});
