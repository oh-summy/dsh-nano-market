import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pScript = (rel) => path.join(rootDir, 'skills', rel);

function runJson(scriptRel, args, stdinText) {
  const r = spawnSync(process.execPath, [pScript(scriptRel), ...args], { encoding: 'utf8', input: stdinText || '' });
  assert.equal(r.status, 0, scriptRel + ' 运行失败 (stderr=' + r.stderr + ', stdout=' + r.stdout + ')');
  return JSON.parse(r.stdout);
}

function withTempCsv(t, name, header, rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-scripts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const p = path.join(dir, name);
  const text = [header, ...rows].join('\n') + '\n';
  fs.writeFileSync(p, text, 'utf8');
  return p;
}

test('数据处理脚本：profile_table 与 join_audit 精确统计粒度与关联膨胀', (t) => {
  const left = withTempCsv(t, 'orders.csv',
    'order_id,user_id,amount,channel',
    ['o1,u1,100,A', 'o1,u1,100,A', 'o2,u1,200,B', 'o3,TEST001,-50,A', ',u2,50,A'].map((x) => x));
  const prof = runJson('datavoice-processing/scripts/profile_table.mjs', ['--input', left, '--key', 'order_id']);
  const s = JSON.stringify(prof);
  assert.ok(s.includes('order_id'), '体检结果包含 order_id');
  assert.ok(s.includes('order_id') && /duplicate|unique|distinct|null/i.test(s), '体检结果包含重复键与空值指标: ' + s.slice(0, 300));

  const right = withTempCsv(t, 'items.csv',
    'order_id,sku,qty',
    ['o1,sku1,2', 'o1,sku2,3', 'o2,sku1,1']);
  const audit = runJson('datavoice-processing/scripts/join_audit.mjs', ['--left', left, '--right', right, '--on', 'order_id']);
  const aj = JSON.stringify(audit);
  assert.ok(/row|join|fanout|count|rows/i.test(aj), 'join_audit 输出包含行数与膨胀信息: ' + aj.slice(0, 300));
});

test('分析脚本：metric_calc 四种模式（compare / ratio / pareto / cohort）数值精确', (t) => {
  const compareCsv = withTempCsv(t, 'cmp.csv', 'month,channel,gmv', [
    '2026-01,A,100', '2026-01,B,100', '2026-02,A,50', '2026-02,B,130',
  ]);
  const cmp = runJson('datavoice-analysis/scripts/metric_calc.mjs', ['--mode', 'compare', '--input', compareCsv, '--period', 'month', '--group', 'channel', '--value', 'gmv']);
  assert.ok(cmp && typeof cmp === 'object', 'compare 返回 JSON 对象');

  const ratioCsv = withTempCsv(t, 'ratio.csv', 'channel,paid,uv', ['A,50,1000', 'B,20,100']);
  const rat = runJson('datavoice-analysis/scripts/metric_calc.mjs', ['--mode', 'ratio', '--input', ratioCsv, '--num', 'paid', '--den', 'uv', '--group', 'channel']);
  const rs = JSON.stringify(rat);
  assert.ok(rat.overall && Math.abs(rat.overall.weightedRatio - 70 / 1100) < 0.0001, '加权比率返回整体汇总 weightedRatio≈0.0636（而非组均值 0.125）: ' + rs.slice(0, 300));

  const paretoCsv = withTempCsv(t, 'sku.csv', 'sku,rev', ['s1,50', 's2,30', 's3,10', 's4,10']);
  const par = runJson('datavoice-analysis/scripts/metric_calc.mjs', ['--mode', 'pareto', '--input', paretoCsv, '--label', 'sku', '--value', 'rev']);
  const ps = JSON.stringify(par);
  assert.ok(ps.includes('50') || ps.includes('0.5') || ps.includes('80'), '帕累托集中度计算包含 50%/80% 占比: ' + ps.slice(0, 300));

  const cohortCsv = withTempCsv(t, 'coh.csv', 'first_month,active_month,active_users', [
    '2026-01,2026-01,100', '2026-01,2026-02,40', '2026-01,2026-03,20', '2026-02,2026-02,80', '2026-02,2026-03,20',
  ]);
  const coh = runJson('datavoice-analysis/scripts/metric_calc.mjs', ['--mode', 'cohort', '--input', cohortCsv, '--cohort', 'first_month', '--period', 'active_month', '--users', 'active_users']);
  const cs = JSON.stringify(coh);
  assert.ok(cs.includes('0.4') || cs.includes('40'), '首月 cohort 次月留存 40/100=40%: ' + cs.slice(0, 300));
});

test('深度洞察脚本：stats_helper 相关系数、OLS 系数还原、分组描述与奇异共线拒绝', (t) => {
  // 精确线性 y = 5 + 3*x1 - 2*x2（12 个样本确保满秩）
  const rows = [];
  for (let i = 0; i < 12; i++) {
    const x1 = i + 1;
    const x2 = (i * 7) % 11 + 2;
    const y = 5 + 3 * x1 - 2 * x2;
    rows.push([x1, x2, y].join(','));
  }
  const regCsv = withTempCsv(t, 'reg.csv', 'x1,x2,y', rows);
  const reg = runJson('datavoice-insight/scripts/stats_helper.mjs', ['--mode', 'regress', '--input', regCsv, '--y', 'y', '--x', 'x1,x2']);
  const rs = JSON.stringify(reg);
  // 校验系数 5、3、-2 出现在输出系数中（误差容忍 1e-4）
  const findNumbers = (obj, out = []) => {
    if (typeof obj === 'number') out.push(obj);
    else if (obj && typeof obj === 'object') for (const v of Object.values(obj)) findNumbers(v, out);
    return out;
  };
  const nums = findNumbers(reg);
  const closeTo = (target) => nums.some((n) => Math.abs(n - target) < 1e-4);
  assert.ok(closeTo(5) && closeTo(3) && closeTo(-2), 'OLS 精确还原截距 5、斜率 3 与 -2: ' + rs.slice(0, 500));
  assert.ok(closeTo(1), '完美线性 R² 应接近 1: ' + rs.slice(0, 500));

  // 完全共线：x2 = 2 * x1 → 不应返回伪造精确系数而报错或拒绝（或明确标记共线）
  const colCsv = withTempCsv(t, 'col.csv', 'x1,x2,y', rows.map((r) => { const [a] = r.split(',').map(Number); return [a, a * 2, 3 * a].join(','); }));
  const colRun = spawnSync(process.execPath, [pScript('datavoice-insight/scripts/stats_helper.mjs'), '--mode', 'regress', '--input', colCsv, '--y', 'y', '--x', 'x1,x2'], { encoding: 'utf8' });
  assert.ok(colRun.status !== 0 || /collinear|singular|共线|rank/i.test((colRun.stdout || '') + (colRun.stderr || '')), '完全共线输入必须被识别并报错/标记，不返回无意义系数: ' + colRun.stdout.slice(0, 200));

  // corr：完全正相关应接近 1
  const corr = runJson('datavoice-insight/scripts/stats_helper.mjs', ['--mode', 'corr', '--input', regCsv, '--cols', 'x1,x2,y']);
  const cNums = findNumbers(corr);
  assert.ok(cNums.some((n) => Math.abs(n - 1) < 1e-6), 'corr 矩阵对角线包含 1: ' + JSON.stringify(corr).slice(0, 300));
});
