import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  parseRecord,
  replayByteByByte,
  replayChunks,
  cutAroundBrackets,
  FeedParser,
  Board,
} from '../src/qipu/core.mjs';
import { SAMPLE_RECORD, SAMPLE_FIXTURE } from '../src/qipu/sample.generated.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureFile = JSON.parse(readFileSync(resolve(root, 'sample/leaves.json'), 'utf8'));

function leafMap(tree) {
  const m = new Map();
  for (const leaf of tree.leafDiagrams()) m.set(JSON.stringify(leaf.path), leaf.diagram);
  return m;
}

function assertHandDiagrams(tree) {
  const got = leafMap(tree);
  assert.equal(got.size, SAMPLE_FIXTURE.leaves.length);
  for (const fx of SAMPLE_FIXTURE.leaves) {
    const diag = got.get(JSON.stringify(fx.path));
    assert.ok(diag, `缺少叶路径 ${JSON.stringify(fx.path)}（${fx.name}）`);
    assert.deepEqual(diag, fx.diagram, `叶 ${JSON.stringify(fx.path)} 与手摆图不符`);
  }
}

test('内置样例与 sample/leaves.json 夹具同源', () => {
  assert.equal(SAMPLE_RECORD, readFileSync(resolve(root, 'sample/sample.qipu'), 'utf8'));
  assert.deepEqual(SAMPLE_FIXTURE, fixtureFile);
});

test('整谱解析后每个叶节点盘面与手摆图完全一致', () => {
  const tree = parseRecord(SAMPLE_RECORD);
  assert.equal(tree.moveCount, 18);
  assert.equal(tree.lines.length, 4);
  assert.equal(Math.max(...tree.lines.map((l) => l.depth)), 3);
  assertHandDiagrams(tree);
});

test('把每个括号前后切开：切片段重播得到相同树与叶图', () => {
  const reference = parseRecord(SAMPLE_RECORD);
  const chunks = cutAroundBrackets(SAMPLE_RECORD);
  // 每个括号都应被切成独立片段
  const bracketChunks = chunks.filter((c) => c === '(' || c === ')');
  assert.equal(bracketChunks.length, 6);
  const tree = replayChunks(chunks);
  assert.deepEqual(tree.dump(), reference.dump());
  assertHandDiagrams(tree);
});

test('一个字节一个字节重播：树与叶图一致', () => {
  const reference = parseRecord(SAMPLE_RECORD);
  const tree = replayByteByByte(SAMPLE_RECORD);
  assert.deepEqual(tree.dump(), reference.dump());
  assertHandDiagrams(tree);
});

test('逐 UTF-8 字节喂入（中文注释跨字节）结果一致', () => {
  const reference = parseRecord(SAMPLE_RECORD);
  const bytes = new TextEncoder().encode(SAMPLE_RECORD);
  const parser = new FeedParser();
  for (const b of bytes) parser.feed(b);
  const tree = parser.end();
  assert.deepEqual(tree.dump(), reference.dump());
  assertHandDiagrams(tree);
});

test('任意随机切分（多种块长与种子）重播稳定', () => {
  const reference = parseRecord(SAMPLE_RECORD);
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let trial = 0; trial < 30; trial += 1) {
    const chunks = [];
    let i = 0;
    while (i < SAMPLE_RECORD.length) {
      const n = 1 + Math.floor(rand() * 13);
      chunks.push(SAMPLE_RECORD.slice(i, i + n));
      i += n;
    }
    const tree = replayChunks(chunks);
    assert.deepEqual(tree.dump(), reference.dump(), `trial ${trial}`);
  }
});

test('手原子可以在任意片段边界保持未闭合状态', () => {
  const p = new FeedParser();
  p.feed('2. B');
  assert.equal(p.pendingAtom, 'B');
  p.feed('d');
  assert.equal(p.pendingAtom, 'Bd');
  p.feed('4 We4');
  const tree = p.end();
  assert.equal(tree.node(1).text, 'Bd4');
  assert.equal(tree.node(2).text, 'We4');
});

test('Board 落子、坐标与图示', () => {
  const b = new Board(8);
  b.place(1, 3, 3); // Bd4
  b.place(2, 4, 3); // We4
  assert.equal(b.diagram()[3], '...BW...');
  assert.throws(() => b.place(1, 3, 3), /已存在/);
  assert.throws(() => b.place(1, 9, 0), /越界/);
});
