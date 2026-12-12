import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FeedParser, parseRecord } from '../src/qipu/core.mjs';
import {
  COURSEWARE_DEMO_RECORD,
  CoursewareBuilder,
  QuestionBank,
  buildCourseware,
  generateCoursewareSpec,
  generateQuestionBank,
  questionFingerprint,
  scoreAttempt,
} from '../src/qipu/courseware.mjs';
import { runCoursewareBenchmark } from '../src/qipu/courseware-bench.mjs';

const DEMO_SPEC = { line: 1, stops: [1, 3] };

test('评语转义：\{ \} \\ 不提前闭合，断包落在反斜杠后也正确', () => {
  const text = '1. Bd4 { 要点 \\} 与 \\\\ 与 \\{ 全 } We4';
  const parser = new FeedParser({ recordEvents: true });
  parser.feed(text);
  parser.end();
  const comments = parser.events.filter((e) => e.type === 'comment');
  assert.equal(comments.length, 1);
  assert.equal(comments[0].text, ' 要点 } 与 \\ 与 { 全 ');
  assert.equal(comments[0].at, 1); // 评语归属于 Bd4 节点
  assert.equal(parser.tree.moveCount, 2);

  // 逐字符喂入（断点遍布转义序列内部）结果一致
  const p2 = new FeedParser({ recordEvents: true });
  for (const ch of text) p2.feed(ch);
  p2.end();
  assert.deepEqual(
    p2.events.filter((e) => e.type === 'comment'),
    comments,
  );
});

test('评语事件携带归属节点与谱线；未闭合评语不产生事件', () => {
  const parser = new FeedParser({ recordEvents: true });
  parser.feed('1. Bd4 { 主线 } We4 ( 2. Bc3 { 变例 } Wd5 ) 2. Bf3 { 未闭合');
  const tree = parser.end();
  const comments = parser.events.filter((e) => e.type === 'comment');
  assert.equal(comments.length, 2);
  assert.equal(comments[0].text, ' 主线 ');
  assert.equal(comments[0].at, tree.lines[0].nodes[0]);
  assert.equal(comments[0].line, 0);
  assert.equal(comments[1].text, ' 变例 ');
  assert.equal(comments[1].line, 1);
});

test('课件装配：题面盘面、轮到哪方、遮住的后续与树重放一致', () => {
  const tree = parseRecord(COURSEWARE_DEMO_RECORD);
  const cw = buildCourseware(COURSEWARE_DEMO_RECORD, DEMO_SPEC);
  assert.equal(cw.format, 'qipu-courseware-1');
  assert.equal(cw.lineId, 1);
  assert.deepEqual(cw.moves.map((m) => m.text), ['Bf4', 'We6', 'Be3', 'Wc6']);
  assert.equal(cw.moves[0].note, '变例一：侧翼展开');
  assert.equal(cw.moves[3].note, '变例一收尾');

  assert.equal(cw.questions.length, 2);
  const [q0, q1] = cw.questions;
  // 题面 = 关键手之前的盘面，与整树按祖先序列重放一致
  assert.deepEqual(q0.diagram, tree.boardAtPath(q0.path).diagram());
  assert.deepEqual(q1.diagram, tree.boardAtPath(q1.path).diagram());
  assert.equal(q0.sideToMove, 'W'); // 挡住的是 We6
  assert.equal(q1.sideToMove, 'W'); // 挡住的是 Wc6
  assert.equal(q0.answer.text, 'We6');
  assert.equal(q1.answer.text, 'Wc6');
  assert.deepEqual(q0.masked.map((m) => m.text), ['We6', 'Be3', 'Wc6']);
  assert.deepEqual(q1.masked.map((m) => m.text), ['Wc6']);
  // 候选可点击：恰好一个正确项，坐标互不重复
  for (const q of cw.questions) {
    assert.ok(q.candidates.length >= 3);
    assert.equal(q.candidates.filter((c) => c.correct).length, 1);
    assert.equal(new Set(q.candidates.map((c) => c.code)).size, q.candidates.length);
  }
  // 播放分段：关卡串联
  assert.deepEqual(
    cw.segments.map((s) => ({ moves: s.moves.map((m) => m.text), lockedBy: s.lockedBy })),
    [
      { moves: ['Bf4'], lockedBy: null },
      { moves: ['We6', 'Be3'], lockedBy: cw.questions[0].id },
      { moves: ['Wc6'], lockedBy: cw.questions[1].id },
    ],
  );
});

test('谱线可以按线上任意手的祖先序列指定；非法规格被拒绝', () => {
  const byPath = buildCourseware(COURSEWARE_DEMO_RECORD, { path: [0, 0, 0, 0, 0], stops: [0] });
  assert.equal(byPath.lineId, 1);
  assert.equal(byPath.questions[0].answer.text, 'Bf4');
  assert.equal(byPath.questions[0].sideToMove, 'B');

  assert.throws(() => buildCourseware(COURSEWARE_DEMO_RECORD, { line: 99 }), /谱线不存在/);
  assert.throws(() => buildCourseware(COURSEWARE_DEMO_RECORD, { line: 1, stops: [4] }), /越界/);
  assert.throws(() => buildCourseware(COURSEWARE_DEMO_RECORD, { path: [0, 0, 9] }), /PathError|祖先序列/);
});

test('断点枚举：每个字符边界与逐字节喂入的课件均与整读分毫不差', () => {
  const reference = JSON.stringify(buildCourseware(COURSEWARE_DEMO_RECORD, DEMO_SPEC));
  const text = COURSEWARE_DEMO_RECORD;
  for (let i = 1; i < text.length; i += 1) {
    const builder = new CoursewareBuilder(DEMO_SPEC);
    builder.feed(text.slice(0, i));
    builder.feed(text.slice(i));
    assert.equal(JSON.stringify(builder.end()), reference, `断点 ${i}`);
  }
  const byteBuilder = new CoursewareBuilder(DEMO_SPEC);
  for (const b of new TextEncoder().encode(text)) byteBuilder.feed(b);
  assert.equal(JSON.stringify(byteBuilder.end()), reference);
});

test('判分：坐标/手文本/编码三种作答形式等价，错误作答不得分', () => {
  const cw = buildCourseware(COURSEWARE_DEMO_RECORD, DEMO_SPEC);
  const q = cw.questions[0]; // 答案 We6
  assert.equal(scoreAttempt(q, 'We6').correct, true);
  assert.equal(scoreAttempt(q, { x: 4, y: 5 }).correct, true); // e6
  assert.equal(scoreAttempt(q, q.answer.code).correct, true);
  assert.equal(scoreAttempt(q, { code: q.answer.code }).correct, true);
  assert.equal(scoreAttempt(q, 'Be6').correct, false); // 颜色错
  assert.equal(scoreAttempt(q, { x: 5, y: 5 }).correct, false); // f6 错
  assert.equal(scoreAttempt(q, 'Wc6').correct, false); // 下一题答案串到本题不得分
  assert.throws(() => scoreAttempt(q, null), /作答/);
});

test('题库 40 题：同貌异手局面成对，判分按题 id 不串答案', () => {
  const { bank, questions, collisionPairs } = generateQuestionBank();
  assert.equal(bank.size, 40);
  assert.equal(collisionPairs.length, 20);
  for (const [a, b] of collisionPairs) {
    const qa = bank.get(a);
    const qb = bank.get(b);
    assert.deepEqual(qa.diagram, qb.diagram); // 外观相同
    assert.notEqual(qa.sideToMove, qb.sideToMove); // 轮到不同方
    assert.notEqual(questionFingerprint(qa), questionFingerprint(qb));
    // 把α题答案交到β题：不得分
    assert.equal(bank.score(qb.id, qa.answer.text).correct, false);
    assert.equal(bank.score(qa.id, qb.answer.text).correct, false);
  }
  // 全交叉：任何题的答案交到其他题都不得分
  for (const q of questions) {
    assert.equal(bank.score(q.id, q.answer.text).correct, true);
    for (const other of questions) {
      if (other.id !== q.id) assert.equal(bank.score(other.id, q.answer.text).correct, false);
    }
  }
  assert.equal(new Set(questions.map(questionFingerprint)).size, 40);
  assert.throws(() => bank.get('bank-q99'), /不存在/);
  assert.throws(() => new QuestionBank([questions[0], questions[0]]), /重复/);
});

test('基准规格生成器确定性：同种子同谱文，课件可构建', () => {
  const a = generateCoursewareSpec(7);
  const b = generateCoursewareSpec(7);
  assert.equal(a.text, b.text);
  const cw = buildCourseware(a.text, a);
  assert.equal(cw.questions.length, 2);
  assert.ok(cw.moves.length >= 4);
});

test('双核基准：500 套可点击课件产出低于 1.4 秒', async () => {
  const r = await runCoursewareBenchmark({ sets: 500, workers: 2 });
  assert.equal(r.built, 500);
  assert.equal(r.workers, 2);
  assert.ok(r.ms < 1400, `耗时 ${r.ms}ms 应低于 1400ms`);
  assert.equal(r.pass, true);
});
