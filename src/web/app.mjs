// src/web/app.mjs —— 复盘桌前端：棋盘渲染、主谱步进、旁支签出、祖先序列跳转、
// 分段重播与验收面板，以及局面讲解课件（关键手答题关卡）播放器。
import {
  parseRecord,
  cutAroundBrackets,
  replayByteByByte,
  replayChunks,
  FeedParser,
} from '../qipu/core.mjs';
import { ReviewDesk, pathKey, runJumpChoreography } from '../qipu/desk.mjs';
import { runAcceptance } from '../qipu/acceptance.mjs';
import {
  COURSEWARE_DEMO_RECORD,
  buildCourseware,
  scoreAttempt,
} from '../qipu/courseware.mjs';
import { SAMPLE_RECORD, SAMPLE_FIXTURE } from '../qipu/sample.generated.mjs';

const $ = (id) => document.getElementById(id);

const els = {
  boardFrame: $('boardFrame'),
  colLabels: $('colLabels'),
  rowLabels: $('rowLabels'),
  board: $('board'),
  boardCaption: $('boardCaption'),
  contextLine: $('contextLine'),
  btnStepBack: $('btnStepBack'),
  btnStepForward: $('btnStepForward'),
  pathChips: $('pathChips'),
  pathVerify: $('pathVerify'),
  currentMove: $('currentMove'),
  choices: $('choices'),
  mainBadge: $('mainBadge'),
  mainPathText: $('mainPathText'),
  btnMainStart: $('btnMainStart'),
  btnMainBack: $('btnMainBack'),
  btnMainForward: $('btnMainForward'),
  btnMainEnd: $('btnMainEnd'),
  btnShowMain: $('btnShowMain'),
  lineTree: $('lineTree'),
  lineCountBadge: $('lineCountBadge'),
  btnFork: $('btnFork'),
  checkouts: $('checkouts'),
  checkoutCount: $('checkoutCount'),
  btnAccept: $('btnAccept'),
  btnCutReplay: $('btnCutReplay'),
  btnByteReplay: $('btnByteReplay'),
  btnJumpDemo: $('btnJumpDemo'),
  labLog: $('labLog'),
  acceptReport: $('acceptReport'),
  leafGallery: $('leafGallery'),
  btnOpenFile: $('btnOpenFile'),
  fileInput: $('fileInput'),
  btnPaste: $('btnPaste'),
  btnResetSample: $('btnResetSample'),
  pasteModal: $('pasteModal'),
  pasteText: $('pasteText'),
  pasteCancel: $('pasteCancel'),
  pasteLoad: $('pasteLoad'),
  toast: $('toast'),
  cwBadge: $('cwBadge'),
  cwLine: $('cwLine'),
  cwStops: $('cwStops'),
  btnCwBuild: $('btnCwBuild'),
  btnCwDemo: $('btnCwDemo'),
  cwPlayer: $('cwPlayer'),
};

let recordText = SAMPLE_RECORD;
let recordName = 'sample/sample.qipu（内置三层样例）';
let tree = parseRecord(recordText);
let desk = new ReviewDesk(tree, { mainIndex: -1 });
const labEntries = [];
let toastTimer = null;

// 课件播放器状态：courseware 为当前课件；solved 记录已答对的题 id。
let courseware = null;
let cwSolved = new Set();
let cwAttempts = 0;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

function toast(message, kind = '') {
  els.toast.textContent = message;
  els.toast.className = `toast${kind ? ` ${kind}` : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 3600);
}

function lineLabel(lineId) {
  const line = tree.lines[lineId];
  if (!line) return `L${lineId}`;
  return line.id === 0 ? '主谱 L0' : `旁支 L${line.id} · 第 ${line.depth} 层`;
}

function diagramHtml(rows) {
  const inner = rows.map((row) => [...row].map((ch) => {
    if (ch === 'B') return '<span class="d-B">B</span>';
    if (ch === 'W') return '<span class="d-W">W</span>';
    return '<span class="d-dot">.</span>';
  }).join('')).join('\n');
  return `<pre class="diagram">${inner}</pre>`;
}

// ---------- 棋盘 ----------

function renderBoard() {
  const size = tree.size;
  els.boardFrame.style.setProperty('--n', String(size));
  const cols = 'abcdefghijklmnopqrstuvwxyz'.slice(0, size).split('');
  els.colLabels.innerHTML = cols.map((c) => `<span>${c}</span>`).join('');
  els.rowLabels.innerHTML = Array.from({ length: size }, (_, i) => `<span>${i + 1}</span>`).join('');

  const board = desk.currentBoard();
  const path = desk.viewPath;
  const curNode = path.length ? desk.currentNode() : null;
  const lastIndex = curNode && curNode.x >= 0 ? curNode.y * size + curNode.x : -1;
  const cells = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      const v = board.cells[i];
      const classes = ['cell'];
      if ((x + y) % 2 === 1) classes.push('alt');
      if (i === lastIndex) classes.push('last');
      const stone = v === 1 ? '<span class="stone B"></span>' : v === 2 ? '<span class="stone W"></span>' : '';
      const coord = `${String.fromCharCode(97 + x)}${y + 1}`;
      cells.push(`<div class="${classes.join(' ')}" title="${coord}">${stone}</div>`);
    }
  }
  els.board.innerHTML = cells.join('');
  els.board.setAttribute('aria-label', `当前盘面 ${size}×${size}，已落 ${board.plies} 手`);

  if (!path.length) {
    els.boardCaption.innerHTML = '<strong>开局空盘</strong> · 沿主谱点击「下一手」开始落子';
  } else {
    const sideClass = curNode.side === 1 ? 'B' : 'W';
    const owner = curNode.main ? '主谱手' : `${lineLabel(curNode.line)}手`;
    els.boardCaption.innerHTML =
      `<strong>${curNode.text}</strong>（${owner}）· 盘面共 ${board.plies} 子 · 坐标按 ${size}×${size} 重放祖先序列得到`;
  }
}

// ---------- 祖先序列路径 ----------

function renderPath() {
  const path = desk.viewPath;
  if (!path.length) {
    els.pathChips.innerHTML = '<span class="choice-empty">[] 根节点 · 空盘（点击下方分支开始）</span>';
  } else {
    const chips = [];
    path.forEach((ordinal, i) => {
      const prefix = path.slice(0, i + 1);
      if (i > 0) chips.push('<span class="path-sep">›</span>');
      if (i === path.length - 1) {
        chips.push(`<span class="path-chip final" title="当前节点（已严格验证）">${ordinal}</span>`);
      } else {
        chips.push(`<button class="path-chip" data-prefix="${i}" title="回到祖先序列 ${prefix.join(',')}">${ordinal}</button>`);
      }
    });
    els.pathChips.innerHTML = chips.join('');
    els.pathChips.querySelectorAll('button[data-prefix]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const end = Number(btn.dataset.prefix) + 1;
        navigate(path.slice(0, end));
      });
    });
  }
  els.pathVerify.textContent = desk.pendingJump ? '跳转挂起 · 等待尾符' : '祖先序列已验证';

  if (!path.length) {
    els.currentMove.innerHTML = '尚未落子。';
  } else {
    const node = desk.currentNode();
    const cls = node.side === 1 ? 'B' : 'W';
    const line = tree.lines[node.line];
    const within = line ? line.nodes.indexOf(node.id) + 1 : -1;
    els.currentMove.innerHTML =
      `当前手 <span class="atom ${cls}">${node.text}</span> ` +
      `节点 #${node.id} · ${lineLabel(node.line)}${within > 0 ? ` 第 ${within} 手` : ''} · ` +
      `父节点 #${node.parent}。棋盘不使用快照，而是逐手重放该路径上的全部祖先落子。`;
  }
}

// ---------- 分歧选择 ----------

function renderChoices() {
  const choices = desk.currentChoices();
  if (!choices.length) {
    els.choices.innerHTML = '<span class="choice-empty">此节点没有后续分支（叶节点）。可用谱线卡片跳到任意手，或退回分歧点。</span>';
    return;
  }
  els.choices.innerHTML = choices.map((c) => {
    let tag;
    if (c.kind === 'branch-root') {
      tag = `<span class="tag tag-branch">展开 ${lineLabel(c.lineId)}</span>`;
    } else if (c.kind === 'main-continuation') {
      tag = '<span class="tag tag-main">主谱延续</span>';
    } else {
      tag = '<span class="tag tag-same">本线续手</span>';
    }
    return `<button class="choice-btn" data-path="${c.path.join(',')}">
      <span class="mv">${escapeHtml(c.node.text)}</span>${tag}
      <span class="choice-empty">序号 ${c.ordinal}</span>
    </button>`;
  }).join('');
  els.choices.querySelectorAll('button[data-path]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.path.split(',').map(Number)));
  });
}

// ---------- 步进按钮状态 ----------

function renderStepperState() {
  const line = tree.lines[desk.viewLineId];
  els.contextLine.textContent = `当前视图：${line ? lineLabel(line.id) : '未知线'}`;
  if (!line) {
    els.btnStepBack.disabled = true;
    els.btnStepForward.disabled = true;
    return;
  }
  if (line.id === 0) {
    const n = line.nodes.length;
    els.btnStepBack.disabled = desk.mainIndex <= -1;
    els.btnStepForward.disabled = desk.mainIndex >= n - 1;
  } else {
    els.btnStepBack.disabled = desk.viewIndex <= -1;
    els.btnStepForward.disabled = desk.viewIndex >= line.nodes.length - 1;
  }
  els.btnFork.disabled = desk.viewLineId === 0 && desk.mainPath.length === 0 && desk.viewPath.length === 0;
}

function stepCurrent(delta) {
  desk.lineStep(delta);
  renderAll();
}

function navigate(path) {
  const result = desk.jumpTo(path);
  if (result.jump && result.jump.status === 'deferred') {
    toast('目标路径在当前活树中尚不可验证：已按规则先访问同形旁支。可在「跳转时序演示」中补尾符落实。', '');
  }
  renderAll();
}

// ---------- 主谱游标卡片 ----------

function renderMainCard() {
  const total = tree.lines[0].nodes.length;
  els.mainBadge.textContent = `${Math.max(0, desk.mainIndex + 1)} / ${total}`;
  els.btnMainStart.disabled = desk.mainIndex <= -1;
  els.btnMainBack.disabled = desk.mainIndex <= -1;
  els.btnMainForward.disabled = desk.mainIndex >= total - 1;
  els.btnMainEnd.disabled = desk.mainIndex >= total - 1;
  if (desk.mainPath.length) {
    const lastId = tree.lines[0].nodes[desk.mainIndex];
    els.mainPathText.textContent =
      `mainPath = [${desk.mainPath.join(', ')}]  ·  当前主谱手 ${tree.node(lastId).text}`;
  } else {
    els.mainPathText.textContent = 'mainPath = []（主谱读谱游标停在开局，独立于所有旁支签出）';
  }
}

// ---------- 谱线树 ----------

function renderLineTree() {
  els.lineCountBadge.textContent = `${tree.lines.length} 条线 · 最大深度 ${Math.max(...tree.lines.map((l) => l.depth))}`;
  const checkoutByLine = new Map(desk.snapshot().checkouts.map((c) => [c.lineId, c]));
  els.lineTree.innerHTML = tree.lines.map((line) => {
    const isMain = line.id === 0;
    const co = checkoutByLine.get(line.id);
    const head = isMain
      ? `<div class="line-name">主谱 L0 <span class="badge badge-main">主脊柱</span></div>`
      : `<div>
           <div class="line-name">旁支 L${line.id} · 第 ${line.depth} 层变化</div>
           <div class="line-fork">分歧点：${tree.node(line.forkNode).text}（node#${line.forkNode}）</div>
         </div>`;
    const openLabel = isMain ? '回到主谱' : co ? '恢复签出' : '展开旁支';
    const chips = line.nodes.map((nid) => {
      const node = tree.node(nid);
      const p = tree.pathOf(nid);
      const key = pathKey(p);
      const active = key === pathKey(desk.viewPath);
      const checked = co && pathKey(co.path) === key;
      return `<button class="move-chip${active ? ' active' : ''}${checked ? ' checked' : ''}"
        data-path="${p.join(',')}" title="路径 [${p.join(',')}]">${escapeHtml(node.text)}</button>`;
    }).join('');
    return `<div class="line-card l${line.id}">
      <div class="line-head">${head}
        <button class="btn line-open" data-line="${line.id}">${openLabel}</button>
      </div>
      <div class="move-chips">${chips}</div>
    </div>`;
  }).join('');

  els.lineTree.querySelectorAll('button.move-chip').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.path.split(',').map(Number)));
  });
  els.lineTree.querySelectorAll('button.line-open').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lineId = Number(btn.dataset.line);
      if (lineId === 0) desk.showMain();
      else desk.openBranchLine(lineId);
      renderAll();
    });
  });
}

// ---------- 签出列表 ----------

function renderCheckouts() {
  const list = desk.snapshot().checkouts;
  els.checkoutCount.textContent = String(list.length);
  if (!list.length) {
    els.checkouts.innerHTML = '<div class="checkout-empty">还没有签出的旁支。在谱线卡片点「展开旁支」，或在棋盘下方选择一个旁支分支。</div>';
    return;
  }
  const currentKey = pathKey(desk.viewPath);
  els.checkouts.innerHTML = list.map((c) => {
    const resolved = tree.tryResolvePath(c.path);
    const posText = c.index >= 0 && resolved !== null
      ? `线内第 ${c.index + 1} 手 · ${tree.node(resolved).text}`
      : '停在分歧点（线首之前）';
    const current = c.lineId === desk.viewLineId && pathKey(c.path) === currentKey;
    return `<div class="checkout-item${current ? ' current' : ''}">
      <div class="checkout-info">
        <div class="checkout-title">${lineLabel(c.lineId)}${current ? ' · 正在查看' : ''}</div>
        <div>${posText}</div>
        <div class="checkout-path">key=${escapeHtml(c.key)} · path=[${c.path.join(',')}]</div>
      </div>
      <button class="btn checkout-restore" data-line="${c.lineId}">恢复</button>
    </div>`;
  }).join('');
  els.checkouts.querySelectorAll('button.checkout-restore').forEach((btn) => {
    btn.addEventListener('click', () => {
      desk.openBranchLine(Number(btn.dataset.line));
      renderAll();
      toast(`已恢复 ${lineLabel(Number(btn.dataset.line))} 的签出位置，主谱游标保持 ${desk.mainIndex + 1} 手`, 'ok');
    });
  });
}

// ---------- 叶图画廊 ----------

function renderLeaves() {
  const leaves = tree.leafDiagrams();
  const isSample = recordText === SAMPLE_RECORD;
  const fixtureByKey = new Map((SAMPLE_FIXTURE.leaves || []).map((f) => [pathKey(f.path), f]));
  els.leafGallery.innerHTML = leaves.map((leaf) => {
    const key = pathKey(leaf.path);
    const fx = isSample ? fixtureByKey.get(key) : null;
    const match = fx ? (JSON.stringify(fx.diagram) === JSON.stringify(leaf.diagram)) : null;
    const badge = match === true
      ? '<div class="leaf-match match">✓ 与手摆图完全一致</div>'
      : match === false
        ? '<div class="leaf-match mismatch">✗ 与手摆图不一致</div>'
        : '<div class="leaf-match" style="color:#948c78">自定义谱 · 重放图</div>';
    return `<div class="leaf-card">
      <div class="leaf-name">${fx ? escapeHtml(fx.name) : `叶节点 #${leaf.id}`}</div>
      <div class="leaf-path">[${leaf.path.join(',')}]</div>
      ${badge}
      ${diagramHtml(leaf.diagram)}
    </div>`;
  }).join('');
}

// ---------- 局面讲解课件 ----------

function renderCwLineOptions() {
  els.cwLine.innerHTML = tree.lines.map((line) => {
    const label = line.id === 0
      ? `主谱 L0（${line.nodes.length} 手）`
      : `旁支 L${line.id} · 第 ${line.depth} 层（${line.nodes.length} 手）`;
    return `<option value="${line.id}">${label}</option>`;
  }).join('');
}

function resetCourseware() {
  courseware = null;
  cwSolved = new Set();
  cwAttempts = 0;
  els.cwBadge.textContent = '未生成';
  els.cwPlayer.innerHTML = '<div class="checkout-empty">选择谱线与关键手后点「生成课件」；或点「演示课件」加载带转义评语的示例谱。</div>';
}

function renderQuestionCard(q) {
  const idx = courseware.questions.indexOf(q) + 1;
  const cands = q.candidates.map((c, i) =>
    `<button class="btn cw-cand" data-qid="${q.id}" data-cand="${i}">${escapeHtml(c.text)}</button>`,
  ).join('');
  return `<div class="cw-question">
    <div class="cw-q-head">第 ${idx} 题 · 关键下一手被挡住 · 轮到 <strong>${q.sideToMove === 'B' ? '黑方 B' : '白方 W'}</strong> 走</div>
    ${diagramHtml(q.diagram)}
    <div class="cw-cands">${cands}</div>
  </div>`;
}

function renderCourseware() {
  if (!courseware) return;
  const cw = courseware;
  const total = cw.questions.length;
  const solvedCount = cw.questions.filter((q) => cwSolved.has(q.id)).length;
  els.cwBadge.textContent = total ? `已解锁 ${solvedCount}/${total} 题` : `${cw.moves.length} 手 · 无关卡`;
  const active = cw.questions.find((q) => !cwSolved.has(q.id)) || null;

  const parts = [];
  for (const seg of cw.segments) {
    const locked = seg.lockedBy && !cwSolved.has(seg.lockedBy);
    if (locked) {
      if (active && seg.lockedBy === active.id) {
        parts.push(renderQuestionCard(active));
        parts.push(`<div class="cw-seg locked">🔒 后续 ${seg.moves.length} 手已被遮住，答对后放行</div>`);
      } else {
        parts.push(`<div class="cw-seg locked">🔒 ${seg.moves.length} 手仍被遮住（先答对前面的题）</div>`);
      }
    } else {
      const chips = seg.moves.map((m) => {
        const note = m.note ? `<span class="cw-note">${escapeHtml(m.note)}</span>` : '';
        return `<span class="move-chip cw-chip ${m.side}">${escapeHtml(m.text)}</span>${note}`;
      }).join('');
      parts.push(`<div class="cw-seg">${chips}</div>`);
    }
  }
  if (!active && total) {
    parts.push(`<div class="cw-done">全部 ${total} 题已答对，课件片段全部放行 ✓（累计误答 ${cwAttempts} 次）</div>`);
  }
  els.cwPlayer.innerHTML = parts.join('');

  els.cwPlayer.querySelectorAll('button[data-cand]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const q = courseware.questions.find((x) => x.id === btn.dataset.qid);
      const cand = q.candidates[Number(btn.dataset.cand)];
      if (scoreAttempt(q, { code: cand.code }).correct) {
        cwSolved.add(q.id);
        toast(`回答正确：${q.answer.text}，被遮住的后续片段已放行`, 'ok');
        renderCourseware();
      } else {
        cwAttempts += 1;
        btn.classList.add('wrong');
        btn.disabled = true;
        toast(`不是这一手（找 ${q.sideToMove === 'B' ? '黑' : '白'}方关键手），再想想`, 'err');
      }
    });
  });
}

function buildCw(spec) {
  try {
    courseware = buildCourseware(recordText, spec);
    cwSolved = new Set();
    cwAttempts = 0;
    renderCourseware();
    labLog(`课件已生成：${courseware.id} · 谱线 L${courseware.lineId} 共 ${courseware.moves.length} 手、${courseware.questions.length} 道关键手题。`, 'ok');
  } catch (err) {
    toast(`课件生成失败：${err.message}`, 'err');
  }
}

// ---------- 实验室日志与验收 ----------

function renderLabLog() {
  els.labLog.innerHTML = labEntries.map((entry) => {
    if (entry.kind === 'nav') {
      const steps = entry.order.map((k, i) => {
        const cls = k === 'isomorphic-visit' ? 'nav-step iso'
          : k === 'jump-resolved' ? 'nav-step resolve' : 'nav-step';
        const label = NAV_LABELS[k] || k;
        return `<span class="${cls}">${i + 1}. ${escapeHtml(label)}</span>${i < entry.order.length - 1 ? '<span class="nav-arrow">→</span>' : ''}`;
      }).join('');
      return `<div class="log-line">${escapeHtml(entry.text)}</div><div class="nav-order">${steps}</div>`;
    }
    return `<div class="log-line log-${entry.level || ''}">${escapeHtml(entry.text)}</div>`;
  }).join('');
}

function labLog(text, level = '') {
  labEntries.push({ kind: 'line', text, level });
  if (labEntries.length > 40) labEntries.shift();
  renderLabLog();
}

const NAV_LABELS = {
  init: '开桌',
  'jump-request-deferred': '跳转请求（目标未闭合）',
  view: '按序列落位',
  'isomorphic-visit': '先访问同形旁支',
  'jump-resolved': '补尾符后跳转落实',
  'main-step': '主谱步进',
  'line-step': '谱线步进',
  checkout: '签出旁支',
  'return-to-fork': '退回分歧点',
  'show-main': '回到主谱',
};

function renderAcceptance(report) {
  const rows = report.checks.map((c) => {
    const detail = c.ok && c.detail !== null && c.detail !== undefined
      ? `<div class="check-detail">${escapeHtml(JSON.stringify(c.detail))}</div>`
      : '';
    const error = c.ok ? '' : `<div class="check-error">${escapeHtml(c.error || '失败')}</div>`;
    return `<div class="check-row ${c.ok ? 'pass' : 'fail'}">
      <span class="check-icon">${c.ok ? '✓' : '✗'}</span>
      <span>${escapeHtml(c.name)}</span>
      <span class="check-ms">${c.ms}ms</span>
      ${detail}${error}
    </div>`;
  }).join('');
  els.acceptReport.innerHTML =
    rows +
    `<div class="report-banner ${report.ok ? 'ok' : 'bad'}">${report.passed}/${report.total} 项验收通过 — ${report.ok ? '全部符合' : '存在失败'}</div>`;
}

async function runAcceptancePanel() {
  els.btnAccept.disabled = true;
  try {
    const report = runAcceptance();
    renderAcceptance(report);
    labLog(`全套验收：${report.passed}/${report.total} 通过。`, report.ok ? 'ok' : 'err');
  } catch (err) {
    labLog(`验收运行异常：${err.message}`, 'err');
  } finally {
    els.btnAccept.disabled = false;
  }
}

function runCutReplay() {
  try {
    const chunks = cutAroundBrackets(recordText);
    const bracketOnly = chunks.filter((c) => c.length === 1 && (c === '(' || c === ')')).length;
    const replayTree = replayChunks(chunks);
    const equal = JSON.stringify(replayTree.dump()) === JSON.stringify(tree.dump());
    labLog(`括号前后切分：共 ${chunks.length} 段，其中 ${bracketOnly} 个括号被单独切开；分段重播树${equal ? '与整谱解析逐列一致 ✓' : '不一致 ✗'}`, equal ? 'ok' : 'err');
  } catch (err) {
    labLog(`括号切分重播失败：${err.message}`, 'err');
  }
}

function runByteReplay() {
  try {
    const charTree = replayByteByByte(recordText);
    const charEqual = JSON.stringify(charTree.dump()) === JSON.stringify(tree.dump());
    const parser = new FeedParser();
    const bytes = new TextEncoder().encode(recordText);
    for (const b of bytes) parser.feed(b);
    const byteTree = parser.end();
    const byteEqual = JSON.stringify(byteTree.dump()) === JSON.stringify(tree.dump());
    labLog(`逐字符重播${charEqual ? '一致 ✓' : '不一致 ✗'}；逐 UTF-8 字节（${bytes.length} 字节，含中文注释）重播${byteEqual ? '一致 ✓' : '不一致 ✗'}`, charEqual && byteEqual ? 'ok' : 'err');
  } catch (err) {
    labLog(`逐字节重播失败：${err.message}`, 'err');
  }
}

function runJumpDemo() {
  try {
    const r = runJumpChoreography(tree, recordText);
    const flags = [
      ['同形旁支先于落实', r.isoBeforeResolve],
      ['同形路径正确', r.isoVisitedCorrectly],
      ['最终到达主谱 Bf3', r.finalPathMatchesTarget],
      ['主谱游标保持 Wd5', r.mainCursorPreserved],
      ['活树重放棋盘一致', r.boardMatchesReference],
    ];
    const bad = flags.filter(([, ok]) => !ok).map(([name]) => name);
    labEntries.push({
      kind: 'nav',
      order: r.navOrder,
      text: `跳转时序演示：注入时未闭合内层分支数=${r.openDepthAtInjection}，同形旁支路径=[${r.isoRootPath.join(',')}]，目标=[${r.mainBf3Path.join(',')}]。${bad.length ? `未通过：${bad.join('、')}` : '时序与盘面全部符合 ✓'}`,
      level: bad.length ? 'err' : 'ok',
    });
    if (labEntries.length > 40) labEntries.shift();
    renderLabLog();
  } catch (err) {
    labLog(`跳转时序演示仅适用于内置样例谱（需含 Ba3 Wb6 与内层括号）：${err.message}`, 'err');
  }
}

// ---------- 载入新谱 ----------

function loadRecord(text, name) {
  try {
    const next = parseRecord(text);
    recordText = text;
    recordName = name;
    tree = next;
    desk = new ReviewDesk(tree, { mainIndex: -1 });
    labEntries.length = 0;
    renderAll();
    renderLeaves();
    renderCwLineOptions();
    resetCourseware();
    labLog(`已载入《${name}》：${next.moveCount} 手、${next.lines.length} 条谱线、${next.size}×${next.size} 棋盘。`, 'ok');
    toast(`已载入《${name}》`, 'ok');
    return true;
  } catch (err) {
    toast(`谱文解析失败：${err.message}`, 'err');
    return false;
  }
}

function renderAll() {
  renderBoard();
  renderPath();
  renderChoices();
  renderStepperState();
  renderMainCard();
  renderLineTree();
  renderCheckouts();
}

// ---------- 事件绑定 ----------

els.btnStepBack.addEventListener('click', () => stepCurrent(-1));
els.btnStepForward.addEventListener('click', () => stepCurrent(1));
els.btnMainStart.addEventListener('click', () => { desk.mainGoTo(-1); renderAll(); });
els.btnMainBack.addEventListener('click', () => { desk.mainStep(-1); renderAll(); });
els.btnMainForward.addEventListener('click', () => { desk.mainStep(1); renderAll(); });
els.btnMainEnd.addEventListener('click', () => { desk.mainGoTo(tree.lines[0].nodes.length - 1); renderAll(); });
els.btnShowMain.addEventListener('click', () => { desk.showMain(); renderAll(); });
els.btnFork.addEventListener('click', () => { desk.returnToFork(); renderAll(); });

els.btnAccept.addEventListener('click', runAcceptancePanel);
els.btnCutReplay.addEventListener('click', runCutReplay);
els.btnByteReplay.addEventListener('click', runByteReplay);
els.btnJumpDemo.addEventListener('click', runJumpDemo);
els.btnResetSample.addEventListener('click', () => loadRecord(SAMPLE_RECORD, 'sample/sample.qipu（内置三层样例）'));

els.btnCwBuild.addEventListener('click', () => {
  const line = Number(els.cwLine.value);
  const stops = els.cwStops.value.split(',').map((s) => s.trim()).filter(Boolean)
    .map(Number).filter((n) => Number.isInteger(n) && n >= 0);
  buildCw({ line, stops });
});
els.btnCwDemo.addEventListener('click', () => {
  if (loadRecord(COURSEWARE_DEMO_RECORD, '课件演示谱（含转义评语）')) {
    els.cwLine.value = '1';
    els.cwStops.value = '1,3';
    buildCw({ line: 1, stops: [1, 3] });
  }
});

els.btnOpenFile.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', async () => {
  const file = els.fileInput.files && els.fileInput.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    loadRecord(text, file.name);
  } catch (err) {
    toast(`读取文件失败：${err.message}`, 'err');
  } finally {
    els.fileInput.value = '';
  }
});

els.btnPaste.addEventListener('click', () => {
  els.pasteText.value = recordText === SAMPLE_RECORD ? '' : recordText;
  els.pasteModal.classList.remove('hidden');
  els.pasteText.focus();
});
els.pasteCancel.addEventListener('click', () => els.pasteModal.classList.add('hidden'));
els.pasteLoad.addEventListener('click', () => {
  const text = els.pasteText.value;
  if (!text.trim()) { toast('请先粘贴谱文', 'err'); return; }
  if (loadRecord(text, '粘贴谱文')) els.pasteModal.classList.add('hidden');
});
els.pasteModal.addEventListener('click', (e) => {
  if (e.target === els.pasteModal) els.pasteModal.classList.add('hidden');
});

window.addEventListener('keydown', (e) => {
  if (!els.pasteModal.classList.contains('hidden')) {
    if (e.key === 'Escape') els.pasteModal.classList.add('hidden');
    return;
  }
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'TEXTAREA' || tag === 'INPUT') return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); stepCurrent(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); stepCurrent(1); }
  else if (e.key === 'Escape' && desk.viewLineId > 0) { desk.returnToFork(); renderAll(); }
});

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!file) return;
  const text = await file.text();
  loadRecord(text, file.name);
});

// 供自动化冒烟/外部检查读取当前桌状态（只读快照与关键动作）。
window.__qipuDesk = {
  get recordName() { return recordName; },
  get tree() { return tree; },
  get desk() { return desk; },
  get courseware() { return courseware; },
  loadRecord,
  buildCourseware: (spec) => buildCourseware(recordText, spec),
  runAcceptance: () => runAcceptance(),
  runCutReplay,
  runByteReplay,
  runJumpDemo,
  renderAll,
};

// ---------- 首屏：渲染样例并自动跑一遍验收，让打开即见绿色结论 ----------
renderAll();
renderLeaves();
renderCwLineOptions();
resetCourseware();
renderLabLog();
runAcceptancePanel();
labLog('内置样例已开桌：三层括号变化、4 个叶节点。可用 ← / → 沿主谱落子，在 Wd5 分歧点选择旁支。');
