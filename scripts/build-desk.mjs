#!/usr/bin/env node
// scripts/build-desk.mjs —— 把 src/web 的开发页与 qipu ESM 模块图打成
// 单个自包含 dist/review-desk.html（CSS 内联、JS 合并为一个内联 module 脚本）。
// 不依赖任何第三方包；产物可直接 file:// 打开，也可由 bin/qipu.mjs serve 提供。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webDir = resolve(root, 'src/web');
const distDir = resolve(root, 'dist');

function read(path) {
  return readFileSync(path, 'utf8');
}

const IMPORT_RE = /import\s+(?:[\s\S]*?)\s+from\s+['"]([^'"]+)['"];?/g;

function collectGraph(entryAbs) {
  const order = [];
  const seen = new Set();
  const visiting = new Set();

  function visit(abs) {
    if (seen.has(abs)) return;
    if (visiting.has(abs)) throw new Error(`模块图存在循环: ${abs}`);
    visiting.add(abs);
    seen.add(abs);
    const src = read(abs);
    const deps = [...src.matchAll(IMPORT_RE)].map((m) => resolve(dirname(abs), m[1]));
    for (const dep of deps) {
      if (!dep.startsWith(root)) {
        throw new Error(`打包脚本只支持仓库内相对导入: ${abs} -> ${dep}`);
      }
      visit(dep);
    }
    visiting.delete(abs);
    order.push(abs);
  }

  visit(entryAbs);
  return order;
}

function stripModule(src) {
  return src
    .replace(IMPORT_RE, '/* bundled import removed */')
    .replace(/^export\s+/gm, '');
}

const DECL_RE = /^(?:export\s+)?(?:const|let|var|function|class|async\s+function)\s+([A-Za-z_$][\w$]*)/gm;

const entry = resolve(webDir, 'app.mjs');
const modules = collectGraph(entry);
const seenNames = new Map();
const pieces = [];

for (const abs of modules) {
  const raw = read(abs);
  for (const m of raw.matchAll(DECL_RE)) {
    const name = m[1];
    if (seenNames.has(name)) {
      throw new Error(`合并作用域顶层标识符重名: ${name}（${relative(root, seenNames.get(name))} 与 ${relative(root, abs)}）`);
    }
    seenNames.set(name, abs);
  }
  pieces.push(`/* ===== ${relative(root, abs)} ===== */\n${stripModule(raw)}`);
}

const bundle = pieces.join('\n\n');
mkdirSync(distDir, { recursive: true });
writeFileSync(resolve(distDir, 'app.bundle.mjs'), bundle, 'utf8');

const css = read(resolve(webDir, 'styles.css'));
let html = read(resolve(webDir, 'index.html'));

if (!html.includes('href="styles.css"')) throw new Error('index.html 中找不到 styles.css 引用');
if (!html.includes('src="app.mjs"')) throw new Error('index.html 中找不到 app.mjs 引用');

html = html.replace(
  /<link\s+rel="stylesheet"\s+href="styles\.css"\s*\/?>/,
  `<style>\n${css}\n</style>`,
);
html = html.replace(
  /<script\s+type="module"\s+src="app\.mjs"\s*><\/script>/,
  `<script type="module">\n${bundle}\n</script>`,
);

const out = resolve(distDir, 'review-desk.html');
writeFileSync(out, html, 'utf8');

const kiB = (n) => `${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KiB`;
console.log(`已打包 ${relative(root, out)}（${kiB(html)}）`);
console.log(`合并模块 ${modules.length} 个：`);
for (const m of modules) console.log(`  - ${relative(root, m)}`);
console.log(`调试用 bundle: dist/app.bundle.mjs`);
