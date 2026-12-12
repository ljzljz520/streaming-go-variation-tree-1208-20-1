// qipu/courseware-bench.mjs — 双核课件产出基准（Node 专用，worker_threads 并行）。
// 浏览器/打包流程不引用本文件；纯课件逻辑见 courseware.mjs。
import { Worker } from 'node:worker_threads';
import { generateCoursewareSpec } from './courseware.mjs';

export const COURSEWARE_BENCH_THRESHOLD_MS = 1400;

function runWorker(specs) {
  return new Promise((resolvePromise, rejectPromise) => {
    const worker = new Worker(new URL('./courseware.worker.mjs', import.meta.url), {
      workerData: { specs },
    });
    worker.once('message', resolvePromise);
    worker.once('error', rejectPromise);
    worker.once('exit', (code) => {
      if (code !== 0) rejectPromise(new Error(`课件基准 worker 退出码 ${code}`));
    });
  });
}

// 产出 sets 套可点击课件：规格在主线程生成（输入准备），
// 构建（解析 + 抠线 + 出题）按 workers 份切分并行，墙钟计时。
export async function runCoursewareBenchmark({ sets = 500, workers = 2 } = {}) {
  const specList = Array.from({ length: sets }, (_, i) => generateCoursewareSpec(1000 + i));
  const chunks = Array.from({ length: workers }, (_, k) => specList.filter((_, i) => i % workers === k));

  const started = performance.now();
  const results = await Promise.all(chunks.map((chunk) => runWorker(chunk)));
  const ms = performance.now() - started;

  const built = results.reduce((acc, r) => acc + r.built, 0);
  const checksum = results.reduce((acc, r) => (acc ^ r.checksum) >>> 0, 0);
  return {
    runtime: 'node',
    sets,
    workers,
    built,
    ms: Math.round(ms * 10) / 10,
    setsPerSec: ms > 0 ? Math.round(sets / (ms / 1000)) : 0,
    checksum,
    thresholdMs: COURSEWARE_BENCH_THRESHOLD_MS,
    pass: built === sets && ms < COURSEWARE_BENCH_THRESHOLD_MS,
  };
}
