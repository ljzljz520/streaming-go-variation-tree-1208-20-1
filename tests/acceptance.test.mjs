import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAcceptance } from '../src/qipu/acceptance.mjs';

test('任务描述的全部验收场景通过（切分重播/叶图/跳转时序/状态隔离/随机游走）', () => {
  const report = runAcceptance();
  for (const c of report.checks) {
    if (!c.ok) {
      assert.fail(`验收项失败: ${c.name}\n${c.error}`);
    }
  }
  assert.equal(report.ok, true);
  assert.equal(report.passed, report.total);
});
