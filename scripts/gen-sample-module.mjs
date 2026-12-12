// 从 sample/sample.qipu 与 sample/leaves.json 生成浏览器/Node 共用的数据模块。
// 用法: node scripts/gen-sample-module.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const record = readFileSync(resolve(root, 'sample/sample.qipu'), 'utf8');
const fixtures = JSON.parse(readFileSync(resolve(root, 'sample/leaves.json'), 'utf8'));

const out = `// 本文件由 scripts/gen-sample-module.mjs 生成，请勿手改。
export const SAMPLE_RECORD = ${JSON.stringify(record)};
export const SAMPLE_FIXTURE = ${JSON.stringify(fixtures, null, 2)};
export const HAND_DIAGRAMS = SAMPLE_FIXTURE.leaves;
`;

mkdirSync(resolve(root, 'src/qipu'), { recursive: true });
writeFileSync(resolve(root, 'src/qipu/sample.generated.mjs'), out);
console.log('generated src/qipu/sample.generated.mjs');
