#!/usr/bin/env node
// qipu 复盘桌命令行：accept 跑任务描述的全套验收；leaves 输出叶节点手摆图比对；
// parse 打印谱树摘要；bench 测读谱吞吐与额外内存；serve 打开网页复盘桌；
// courseware 从谱中抠线生成讲解课件；cwbench 双核课件产出基准；cwbank 题库核验。
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, dirname, normalize, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { parseRecord } from '../src/qipu/core.mjs';
import { runAcceptance } from '../src/qipu/acceptance.mjs';
import { runBenchmark } from '../src/qipu/bench.mjs';
import {
  buildCourseware,
  generateQuestionBank,
  questionFingerprint,
} from '../src/qipu/courseware.mjs';
import { runCoursewareBenchmark } from '../src/qipu/courseware-bench.mjs';
import { SAMPLE_RECORD } from '../src/qipu/sample.generated.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { command, flags, positional };
}

function loadRecord(positional, flags) {
  const file = positional[0] || flags.file;
  if (file) {
    const path = resolve(process.cwd(), file);
    return { text: readFileSync(path, 'utf8'), path };
  }
  return { text: SAMPLE_RECORD, path: resolve(root, 'sample/sample.qipu') };
}

function cmdAccept() {
  const report = runAcceptance();
  for (const c of report.checks) {
    process.stdout.write(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  (${c.ms}ms)\n`);
    if (!c.ok) process.stdout.write(`       ${c.error}\n`);
    else if (c.detail && typeof c.detail === 'object') {
      const summary = JSON.stringify(c.detail);
      if (summary.length <= 220) process.stdout.write(`       ${summary}\n`);
    }
  }
  process.stdout.write(`\n${report.passed}/${report.total} 项验收通过 — ${report.ok ? '全部符合' : '存在失败'}\n`);
  return report.ok ? 0 : 1;
}

function cmdLeaves(positional, flags) {
  const { text, path } = loadRecord(positional, flags);
  const tree = parseRecord(text);
  const expectFile = flags.expect ? resolve(process.cwd(), flags.expect) : (path.endsWith('sample.qipu') ? resolve(root, 'sample/leaves.json') : null);
  let expected = null;
  if (expectFile && existsSync(expectFile)) expected = JSON.parse(readFileSync(expectFile, 'utf8'));
  let failures = 0;
  process.stdout.write(`谱文件: ${path}\n棋盘: ${tree.size}x${tree.size}  手数: ${tree.moveCount}  谱线: ${tree.lines.length}\n\n`);
  for (const leaf of tree.leafDiagrams()) {
    process.stdout.write(`叶节点 path=[${leaf.path.join(',')}]\n`);
    process.stdout.write(`${leaf.diagram.join('\n')}\n`);
    if (expected) {
      const fx = expected.leaves.find((f) => JSON.stringify(f.path) === JSON.stringify(leaf.path));
      if (!fx) {
        process.stdout.write('  [WARN] 夹具中无此路径\n');
      } else if (JSON.stringify(fx.diagram) === JSON.stringify(leaf.diagram)) {
        process.stdout.write(`  [MATCH] ${fx.name}\n\n`);
      } else {
        failures += 1;
        process.stdout.write(`  [MISMATCH] ${fx.name}\n期望:\n${fx.diagram.join('\n')}\n\n`);
      }
    } else {
      process.stdout.write('\n');
    }
  }
  if (expected) {
    process.stdout.write(failures === 0 ? '所有叶节点盘面与手摆图一致。\n' : `${failures} 个叶节点不一致。\n`);
    return failures === 0 ? 0 : 1;
  }
  return 0;
}

function cmdParse(positional, flags) {
  const { text, path } = loadRecord(positional, flags);
  const tree = parseRecord(text);
  process.stdout.write(`文件: ${path}\n棋盘: ${tree.size}x${tree.size}  手数: ${tree.moveCount}\n`);
  for (const line of tree.lines) {
    const moves = line.nodes.map((id) => tree.node(id).text).join(' ');
    const fork = line.id === 0 ? '根' : `分叉点 node#${line.forkNode}(${tree.node(line.forkNode).text})`;
    process.stdout.write(`线 L${line.id} 深度${line.depth} 挂于 ${fork}: ${moves}\n`);
  }
  process.stdout.write('\n叶节点祖先序列:\n');
  for (const leaf of tree.enumerateLeaves()) process.stdout.write(`  [${leaf.path.join(',')}]\n`);
  return 0;
}

function cmdBench(flags) {
  const moves = Number(flags.moves || 200000);
  const runs = Number(flags.runs || 1);
  const r = runBenchmark({ moves, runs });
  process.stdout.write('棋谱读谱基准（单核，零依赖）\n');
  process.stdout.write(`  手数            : ${r.moves}\n`);
  process.stdout.write(`  谱文大小        : ${(r.bytes / 1024).toFixed(1)} KiB\n`);
  for (const s of r.samples) process.stdout.write(`  解析耗时        : ${s.ms} ms -> ${s.movesPerSec.toLocaleString('en-US')} 手/秒\n`);
  process.stdout.write(`  最佳吞吐        : ${r.bestMovesPerSec.toLocaleString('en-US')} 手/秒（门槛 ${r.thresholdMovesPerSec.toLocaleString('en-US')}） ${r.speedPass ? 'PASS' : 'FAIL'}\n`);
  process.stdout.write(`  RSS 增量        : ${r.rssDeltaMiB} MiB（门槛 ${r.thresholdExtraMemoryMiB} MiB） ${r.memoryPass ? 'PASS' : 'FAIL'}\n`);
  process.stdout.write(`  heapUsed 增量   : ${r.heapUsedDeltaMiB} MiB；external 增量: ${r.externalDeltaMiB} MiB\n`);
  process.stdout.write(`  结论            : ${r.pass ? '指标达标' : '指标未达标'}\n`);
  return r.pass ? 0 : 1;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.qipu': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

function cmdCourseware(positional, flags) {
  const { text, path } = loadRecord(positional, flags);
  const spec = { line: flags.line !== undefined ? Number(flags.line) : 0 };
  if (flags.stops !== undefined && flags.stops !== true) {
    spec.stops = String(flags.stops).split(',').filter(Boolean).map(Number);
  }
  const cw = buildCourseware(text, spec);
  process.stdout.write(`课件: ${cw.id}（谱文件 ${path}）\n`);
  process.stdout.write(`谱线 L${cw.lineId}（深度 ${cw.lineDepth}）· ${cw.moves.length} 手 · ${cw.segments.length} 个播放分段 · ${cw.questions.length} 道关键手题\n`);
  for (const seg of cw.segments) {
    const lock = seg.lockedBy ? `（答对 ${seg.lockedBy} 后解锁）` : '（开篇即播）';
    process.stdout.write(`  分段${seg.index} ${lock}: ${seg.moves.map((m) => m.text).join(' ')}\n`);
  }
  for (const q of cw.questions) {
    process.stdout.write(`\n题 ${q.id}：第 ${q.moveIndex + 1} 手被挡住，轮到 ${q.sideToMove === 'B' ? '黑方' : '白方'} 走\n`);
    process.stdout.write(`${q.diagram.join('\n')}\n`);
    process.stdout.write(`  可点击候选: ${q.candidates.map((c) => c.text).join(' / ')}\n`);
    process.stdout.write(`  答案: ${q.answer.text} · 遮住的后续 ${q.masked.length} 手: ${q.masked.map((m) => m.text).join(' ')}\n`);
  }
  return 0;
}

async function cmdCwBench(flags) {
  const sets = Number(flags.sets || 500);
  const workers = Number(flags.workers || 2);
  const r = await runCoursewareBenchmark({ sets, workers });
  process.stdout.write('课件产出基准（双核并行，可点击课件）\n');
  process.stdout.write(`  课件套数        : ${r.sets}（实际产出 ${r.built}）\n`);
  process.stdout.write(`  并行 worker     : ${r.workers}\n`);
  process.stdout.write(`  总耗时          : ${r.ms} ms -> ${r.setsPerSec.toLocaleString('en-US')} 套/秒\n`);
  process.stdout.write(`  校验和          : ${r.checksum}\n`);
  process.stdout.write(`  结论            : 门槛 < ${r.thresholdMs} ms，${r.pass ? 'PASS' : 'FAIL'}\n`);
  return r.pass ? 0 : 1;
}

function cmdCwBank() {
  const { bank, questions, collisionPairs } = generateQuestionBank();
  process.stdout.write(`题库: ${bank.size} 题 · 同貌异手对 ${collisionPairs.length} 组\n`);
  let own = 0;
  let cross = 0;
  for (const q of questions) {
    if (bank.score(q.id, q.answer.text).correct) own += 1;
    for (const other of questions) {
      if (other.id !== q.id && bank.score(other.id, q.answer.text).correct) cross += 1;
    }
  }
  const fingerprints = new Set(questions.map(questionFingerprint));
  process.stdout.write(`  自答正确        : ${own}/${bank.size}\n`);
  process.stdout.write(`  交叉误判        : ${cross}（任何一题的答案拿去判其他题均不得分）\n`);
  process.stdout.write(`  指纹互异        : ${fingerprints.size}/${bank.size}（轮到哪方+盘面）\n`);
  const [a, b] = collisionPairs[0];
  const qa = bank.get(a);
  const qb = bank.get(b);
  process.stdout.write(`  样例同貌对      : ${a}（${qa.sideToMove} 走，答 ${qa.answer.text}） vs ${b}（${qb.sideToMove} 走，答 ${qb.answer.text}）\n`);
  const ok = own === bank.size && cross === 0 && fingerprints.size === bank.size;
  process.stdout.write(`  结论            : ${ok ? '判分不串，PASS' : '存在串题，FAIL'}\n`);
  return ok ? 0 : 1;
}


function cmdServe(flags) {
  const port = Number(flags.port || 8123);
  const host = flags.host || '127.0.0.1';
  const server = createServer((req, res) => {
    try {
      let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (urlPath === '/') urlPath = existsSync(resolve(root, 'dist/review-desk.html')) ? '/dist/review-desk.html' : '/src/web/index.html';
      const filePath = normalize(resolve(root, urlPath.slice(1)));
      if (!filePath.startsWith(root) || !existsSync(filePath) || !statSync(filePath).isFile()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' });
      res.end(readFileSync(filePath));
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
  });
  server.listen(port, host, () => {
    process.stdout.write(`复盘桌已启动: http://${host}:${port}/\n（自包含页面 dist/review-desk.html；开发页 /src/web/index.html）\nCtrl+C 停止\n`);
  });
  return 0;
}

function cmdHelp() {
  process.stdout.write(`棋谱复盘桌 qipu-review\n\n用法: node bin/qipu.mjs <命令> [参数]\n\n`);
  process.stdout.write(`  accept                 运行任务描述的全套验收（切分/逐字节重播、叶图、跳转时序、状态隔离、课件断点与题库）\n`);
  process.stdout.write(`  leaves [谱文件]        列出每个叶节点盘面并与 sample/leaves.json 手摆图比对\n`);
  process.stdout.write(`  parse [谱文件]         打印谱线结构与叶节点祖先序列\n`);
  process.stdout.write(`  courseware [谱文件] [--line N] [--stops a,b,c]   抠出谱线生成讲解课件（关键手答题关卡）\n`);
  process.stdout.write(`  cwbench [--sets 500] [--workers 2]               双核课件产出基准（< 1.4 秒）\n`);
  process.stdout.write(`  cwbank                 核验 40 题题库：同貌异手局面判分不串\n`);
  process.stdout.write(`  bench [--moves N]      读谱吞吐(>=80000 手/秒)与额外内存(<=60 MiB)基准\n`);
  process.stdout.write(`  serve [--port P]       启动本地静态服务器打开网页复盘桌\n`);
  process.stdout.write(`  help                   显示本帮助\n\n不带谱文件时使用内置三层变例样例。\n`);
  return 0;
}

const { command, flags, positional } = parseArgs(process.argv.slice(2));
if (command === 'serve') {
  // cmdServe 内的 listening socket 会保持事件循环；不能再走到末尾 process.exit。
  cmdServe(flags);
} else {
  (async () => {
    let code = 0;
    switch (command) {
      case 'accept': code = cmdAccept(); break;
      case 'leaves': code = cmdLeaves(positional, flags); break;
      case 'parse': code = cmdParse(positional, flags); break;
      case 'courseware': code = cmdCourseware(positional, flags); break;
      case 'cwbench': code = await cmdCwBench(flags); break;
      case 'cwbank': code = cmdCwBank(); break;
      case 'bench': code = cmdBench(flags); break;
      case 'help':
      case '--help':
      case '-h': code = cmdHelp(); break;
      default:
        process.stderr.write(`未知命令: ${command}\n\n`);
        cmdHelp();
        code = 2;
    }
    process.exit(code);
  })().catch((err) => {
    process.stderr.write(`${err && err.message ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
