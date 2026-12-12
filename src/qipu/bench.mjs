// qipu/bench.mjs — 读谱吞吐与额外内存基准（单核、零依赖）。
import { parseRecord } from './core.mjs';

export function generateBenchRecord(moves, { size = 8, withNumbers = true } = {}) {
  const cols = 'abcdefghijklmnopqrstuvwxyz'.slice(0, size);
  const out = [`@board ${size}`];
  let line = [];
  const flush = () => {
    if (line.length) {
      out.push(line.join(' '));
      line = [];
    }
  };
  for (let i = 0; i < moves; i += 1) {
    const side = i % 2 === 0 ? 'B' : 'W';
    const x = (i * 7 + (i >> 3)) % size; // 确定性遍历，避免连续重复感
    const y = (i * 3 + (i >> 5)) % size;
    const atom = `${side}${cols[x]}${y + 1}`;
    if (withNumbers && i % 2 === 0) line.push(`${i / 2 + 1}.`);
    line.push(atom);
    if (line.length >= 12) flush();
  }
  flush();
  return out.join('\n');
}

function mib(bytes) {
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

export function runBenchmark({ moves = 200000, runs = 1 } = {}) {
  const text = generateBenchRecord(moves);
  const bytes = Buffer.byteLength(text, 'utf8');

  // 预热：让 JIT 与解析器路径稳定，不计入指标。
  parseRecord(generateBenchRecord(4000));

  const mem0 = process.memoryUsage();
  const rss0 = process.memoryUsage().rss;
  const samples = [];
  let tree = null;
  for (let r = 0; r < runs; r += 1) {
    const t0 = performance.now();
    tree = parseRecord(text);
    const t1 = performance.now();
    samples.push({ ms: Math.round((t1 - t0) * 1000) / 1000, movesPerSec: Math.round(moves / ((t1 - t0) / 1000)) });
  }
  const mem1 = process.memoryUsage();
  const rss1 = process.memoryUsage().rss;

  const best = samples.reduce((a, b) => (a.movesPerSec >= b.movesPerSec ? a : b));
  const result = {
    moves,
    bytes,
    samples,
    bestMovesPerSec: best.movesPerSec,
    bestMs: best.ms,
    rssBeforeMiB: mib(rss0),
    rssAfterMiB: mib(rss1),
    rssDeltaMiB: mib(rss1 - rss0),
    heapUsedDeltaMiB: mib(mem1.heapUsed - mem0.heapUsed),
    externalDeltaMiB: mib(mem1.external - mem0.external),
    treeMoveCount: tree.moveCount,
    thresholdMovesPerSec: 80000,
    thresholdExtraMemoryMiB: 60,
  };
  result.speedPass = result.bestMovesPerSec >= 80000;
  result.memoryPass = result.rssDeltaMiB <= 60;
  result.pass = result.speedPass && result.memoryPass;
  return result;
}
