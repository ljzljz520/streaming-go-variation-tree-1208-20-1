// qipu/courseware.worker.mjs — 课件基准 worker：构建分到的课件规格并回传校验和。
import { parentPort, workerData } from 'node:worker_threads';
import { buildCourseware, fnv1a } from './courseware.mjs';

const { specs } = workerData;

// 预热：让 JIT 稳定，不计入主结果校验。
for (let i = 0; i < 3 && i < specs.length; i += 1) {
  buildCourseware(specs[i].text, specs[i]);
}

let checksum = 0;
let built = 0;
for (const spec of specs) {
  const cw = buildCourseware(spec.text, spec);
  checksum = (checksum + fnv1a(cw.id)) >>> 0;
  built += 1;
}
parentPort.postMessage({ built, checksum });
