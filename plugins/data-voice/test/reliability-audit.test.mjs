import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DataVoiceStore, createDataVoiceTools, registerDataVoiceTools, expandDataSourceInMessages,
  parseTextIntoProfileProposals, writeIndexSnapshots, qualifyBareTablesInSql, wrapSqlWithLimit,
} from '../lib/internal.mjs';
import * as pluginMod from '../lib/index.mjs';

function useIsolatedHome(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-audit-home-'));
  const prevHome = process.env.HOME;
  process.env.HOME = tmp;
  t.after(() => { if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome; fs.rmSync(tmp, { recursive: true, force: true }); });
  return tmp;
}

function bqCfg(dataset = 'sales') {
  return { id: 'bq1', kind: 'bq', name: 'bq1', visibility: 'personal', owner: 't', params: { dataset }, createdAt: '' };
}

test('审查修复 1：qualifyBareTablesInSql 只改真实表名，绝不改写字符串字面量与注释内容', () => {
  const sql = "SELECT * FROM orders WHERE note = 'shipped from warehouse 7' -- join secret_tab\nJOIN \"ref_tbl\" ON orders.id = ref_tbl.id AND raw = 'from hidden_t'";
  const out = qualifyBareTablesInSql(sql, bqCfg('sales'), {});
  assert.ok(out.includes("'shipped from warehouse 7'"), '字符串字面量内容必须原封不动');
  assert.ok(out.includes('-- join secret_tab'), '注释内容必须原封不动');
  assert.ok(out.includes("'from hidden_t'"), '第二处字符串字面量必须原封不动');
  const bt = String.fromCharCode(96);
  assert.ok(out.includes('FROM ' + bt + 'sales.orders' + bt), '真实 FROM 裸表名正常补全');
  // BQ/MySQL 标准方言中双引号是字符串而非标识符，双引号表名补全仅在 ClickHouse 中生效（见 security-hardening 测试）
  const chOut = qualifyBareTablesInSql('SELECT * FROM orders JOIN "ref_tbl" ON orders.id = ref_tbl.id', { ...bqCfg('sales'), kind: 'clickhouse', params: { database: 'sales' } }, {});
  assert.ok(chOut.includes('JOIN ' + bt + 'sales' + bt + '.' + bt + 'ref_tbl' + bt), 'ClickHouse 双引号表名正常补全');
  const already = 'SELECT * FROM ' + bt + 'proj.other.t1' + bt + ' a JOIN other_ds.t2 b ON a.id=b.id';
  assert.equal(qualifyBareTablesInSql(already, bqCfg('sales'), {}), already, '已带前缀的表名不重复加前缀');
});

test('审查修复 2：wrapSqlWithLimit 对 CTE(WITH) 不包派生表、已有 LIMIT 不重复追加', () => {
  const cte = 'WITH c AS (SELECT 1 AS x) SELECT * FROM c';
  assert.equal(wrapSqlWithLimit(cte, 10), cte + ' LIMIT 10');
  const cteLim = 'WITH c AS (SELECT 1 AS x) SELECT * FROM c LIMIT 5';
  assert.equal(wrapSqlWithLimit(cteLim, 50), cteLim);
  assert.equal(wrapSqlWithLimit('SELECT * FROM t;', 20), 'SELECT * FROM (SELECT * FROM t) AS _dv_sub LIMIT 20');
});

test('审查修复 3：@ 引用预读多 step 幂等不膨胀，不重复打远端；新用户消息仍正常展开', async (t) => {
  useIsolatedHome(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-ref-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new DataVoiceStore(dir);
  await store.addSource({ id: 'demo', kind: 'demo', name: '内置示例', visibility: 'personal', owner: 't', params: {} });
  const m1 = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '<data_source sourceId="demo" tableId="orders" label="orders"/> 看看订单' }] };
  const s1 = await expandDataSourceInMessages([m1], store, 'default');
  assert.equal(s1.length, 2);
  assert.equal(s1[1].source.kind, 'plugin:data-voice');
  // 第 2、3 个 step 把上一轮消息列表回传：应返回原数组引用、条数不变
  const s2 = await expandDataSourceInMessages(s1, store, 'default');
  assert.equal(s2, s1, '已展开过的消息再次进入 expand 必须幂等返回原引用');
  assert.equal(s2.length, 2);
  // 用户新发第二条引用消息：前面历史仍不重复展开，仅新消息正常展开
  const m2 = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '再看 @demo 的 customers 表' }] };
  const s3 = await expandDataSourceInMessages([...s2, { role: 'assistant', content: [{ type: 'text', text: '好' }] }, m2], store, 'default');
  assert.equal(s3.filter((m) => m.source && m.source.kind === 'plugin:data-voice').length, 2, '两条不同的引用消息各展开一次，不多不少');
});

test('审查修复 4：writeIndexSnapshots 只写数据目录不写工作区，且业务未变时忽略 generatedAt 不重写', async (t) => {
  const home = useIsolatedHome(t);
  const dataDir = path.join(home, 'custom-data-dir');
  const wsRoot = path.join(home, 'user-repo');
  fs.mkdirSync(wsRoot, { recursive: true });
  const store = new DataVoiceStore(dataDir);
  await store.addSource({ id: 'demo', kind: 'demo', name: 'demo', visibility: 'personal', owner: 't', params: {} });
  await writeIndexSnapshots(store, 'default', [wsRoot]);
  const snapFile = path.join(dataDir, 'index.json');
  assert.ok(fs.existsSync(snapFile), '数据目录快照已写入');
  assert.equal(fs.existsSync(path.join(wsRoot, '.datavoice')), false, '绝不在工作区目录创建 .datavoice');
  const gen1 = JSON.parse(fs.readFileSync(snapFile, 'utf8')).generatedAt;
  await new Promise((r) => setTimeout(r, 30));
  await writeIndexSnapshots(store, 'default', [wsRoot]);
  const gen2 = JSON.parse(fs.readFileSync(snapFile, 'utf8')).generatedAt;
  assert.equal(gen2, gen1, '业务内容未变化时不得因 generatedAt 改变而重写文件');
});

test('审查修复 5：宿主未提供 llm 服务时，AI 解析给出清晰中文报错而非 without inject 崩溃，且插件 apply 照常启动', async (t) => {
  useIsolatedHome(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-nollm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new DataVoiceStore(dir);
  const strictCtx = { get: () => undefined };
  Object.defineProperty(strictCtx, 'llm', { get() { throw new Error('cannot get property "llm" without inject'); } });
  Object.defineProperty(strictCtx, 'agentDefaultModel', { get() { throw new Error('cannot get property "agentDefaultModel" without inject'); } });
  await assert.rejects(
    parseTextIntoProfileProposals(strictCtx, store, { tenant: 'default', sourceId: 'demo', tableId: 'orders', sourceKind: 'demo', existingProfile: null, rawText: '订单状态分为已完成与待付款两种' }),
    (e) => String(e.message).includes('当前宿主未提供可用的模型服务') && !String(e.message).includes('without inject'),
  );

  // 模拟 Cordis 严格代理：未 inject 的 llm 访问即抛错，验证插件核心 apply 仍能完整加载并注册全部 10 个工具
  const cfg = { enabled: true, dataDir: dir, activeTenant: 'default', sources: [{ id: 'demo', kind: 'demo', name: '内置示例', visibility: 'personal', owner: 't', params: {}, createdAt: '' }] };
  const registered = [];
  const ctx = {
    tools: { register(d) { registered.push(d); return () => {}; } },
    logger: { warn() {}, error() {} },
    on() { return () => {}; },
    effect(fn) { if (typeof fn === 'function') fn(); },
    workspaceRegistry: { list: () => [] },
    get(k) { if (k === 'tools') return this.tools; return undefined; },
    fiber: { effectiveConfig: cfg },
  };
  Object.defineProperty(ctx, 'llm', { get() { throw new Error('cannot get property "llm" without inject'); } });
  Object.defineProperty(ctx, 'agentDefaultModel', { get() { throw new Error('cannot get property "agentDefaultModel" without inject'); } });
  const disp = await pluginMod.apply(ctx, cfg);
  try {
    assert.equal(registered.length, 10, '无 llm 服务时仍完整注册 10 个数据档案与查数工具');
  } finally {
    if (typeof disp === 'function') await disp();
  }
});

test('审查修复 6：经 registerDataVoiceTools 包装后的全部工具返回 100% lossless JSON（无 undefined 属性值）', async (t) => {
  useIsolatedHome(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-lossless-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new DataVoiceStore(dir);
  await store.addSource({ id: 'demo', kind: 'demo', name: 'demo', visibility: 'personal', owner: 't', params: {} });
  const defs = [];
  registerDataVoiceTools({ tools: { register(d) { defs.push(d); return () => {}; } } }, { store, tenant: 'default' });
  assert.equal(defs.length, 10);
  const hasUndefVal = (o, seen = new Set()) => {
    if (o === undefined) return true;
    if (!o || typeof o !== 'object' || seen.has(o)) return false;
    seen.add(o);
    if (Array.isArray(o)) return o.some((x) => hasUndefVal(x, seen));
    return Object.values(o).some((v) => hasUndefVal(v, seen));
  };
  const byName = Object.fromEntries(defs.map((d) => [d.name, d]));
  const results = [
    await byName.datavoice_read_profile.execute({ sourceId: 'demo', tableId: 'orders' }),
    await byName.datavoice_read_profile.execute({ sourceId: 'demo' }),
    await byName.datavoice_read_profile.execute({ sourceId: 'demo', tableIds: ['orders', 'customers'] }),
    await byName.datavoice_list_sources.execute({}),
    await byName.datavoice_profile_overviews.execute({}),
  ];
  for (const r of results) assert.equal(hasUndefVal(r), false, '工具返回值不得包含 undefined 属性值');
});

test('非 SQL 源全量载入未截断返回 scope=full（不再假标 sample 逼模型翻文件）；触发 maxRows 截断才标 sample 并附警告；SQLite 下推为 full', async (t) => {
  useIsolatedHome(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-q-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new DataVoiceStore(dir);
  await store.addSource({ id: 'demo', kind: 'demo', name: 'demo', visibility: 'personal', owner: 't', params: {} });
  const tools = createDataVoiceTools({ store, tenant: 'default' });
  const qt = tools.find((d) => d.name === 'datavoice_query');
  const rFullLocal = await qt.execute({ sourceId: 'demo', tableId: 'orders', sql: 'SELECT COUNT(*) AS cnt FROM orders' });
  assert.equal(rFullLocal.results[0].scope, 'full', '全量载入未截断的非 SQL 源必须返回 scope=full');
  assert.equal(rFullLocal.results[0].scopeNote, undefined, 'scope=full 不得附带样本警告误导模型');
  assert.ok(Number(rFullLocal.results[0].rows[0].cnt) > 0);
  const csvDir = path.join(dir, 'csv300');
  fs.mkdirSync(csvDir, { recursive: true });
  const lines = ['id,val'];
  for (let i = 1; i <= 300; i++) lines.push(i + ',' + (i * 10));
  fs.writeFileSync(path.join(csvDir, 'big.csv'), lines.join('\n'), 'utf8');
  await store.addSource({ id: 'csvbig', kind: 'local', name: 'csvbig', visibility: 'personal', owner: 't', params: { rootPath: csvDir } });
  const rSample = await qt.execute({ sourceId: 'csvbig', tableId: 'big', sql: 'SELECT COUNT(*) AS cnt FROM big', maxRows: 200 });
  assert.equal(rSample.results[0].scope, 'sample', '触发 maxRows 截断时必须返回 scope=sample');
  assert.ok(typeof rSample.results[0].scopeNote === 'string' && rSample.results[0].scopeNote.includes('样本') && rSample.results[0].scopeNote.includes('截断'), 'sample 结果必须带醒目的截断样本口径警告: ' + JSON.stringify(rSample.results[0])); assert.equal(Number(rSample.results[0].rows[0].cnt), 200, '截断到 200 行时 COUNT 只能是 200（非全表 300）');

  // SQLite 原生库走原生只读 SQL 下推，返回 scope=full（含 CTE 查询兼容验证）
  const { DatabaseSync } = await import('node:sqlite');
  const dbFile = path.join(dir, 'local.db');
  const db = new DatabaseSync(dbFile);
  db.exec('CREATE TABLE items (id INTEGER, amt REAL); INSERT INTO items VALUES (1, 10), (2, 20), (3, 30)');
  db.close();
  await store.addSource({ id: 'sq1', kind: 'sqlite', name: 'sq1', visibility: 'personal', owner: 't', params: { dbPath: dbFile } });
  const rFull = await qt.execute({ sourceId: 'sq1', sql: 'WITH base AS (SELECT amt FROM items WHERE amt >= 20) SELECT COUNT(*) AS n, SUM(amt) AS total FROM base' });
  assert.equal(rFull.results[0].scope, 'full');
  assert.equal(rFull.results[0].error, undefined, 'CTE SQL 原生下推不得报错');
  assert.equal(Number(rFull.results[0].rows[0].n), 2);
  assert.equal(Number(rFull.results[0].rows[0].total), 50);
});


test("Skill 路由职责防回归：datavoice-table-matching 仅用于未指定表找表，预读明确指向三个方法论 Skill 且预置枚举含全额退款", async () => {
  const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const profSkills = fs.readFileSync(path.join(rootDir, "src/profile-skills.ts"), "utf8");
  assert.ok(profSkills.includes("仅在用户未指定具体数据源/表、不知道查哪张表时使用"));
  assert.ok(profSkills.includes("绝对不要加载本 Skill"));
  const refCtx = fs.readFileSync(path.join(rootDir, "src/ref-context.ts"), "utf8");
  assert.ok(refCtx.includes("【方法路由") && refCtx.includes("datavoice-processing") && refCtx.includes("datavoice-analysis") && refCtx.includes("datavoice-insight"));
  const builtin = fs.readFileSync(path.join(rootDir, "src/builtin-samples.ts"), "utf8");
  assert.ok(builtin.includes("values: ['待付款', '已取消', '全额退款']"));
});
