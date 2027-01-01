import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { DataVoiceStore, createDataVoiceTools, buildOfflineMissingRules, getSessionRuleLedger, ruleKeySource, ruleKeyTable } from "../lib/internal.mjs";
import { useTempDir } from "./helpers.mjs";

function makeDb(dir) {
  const dbPath = path.join(dir, "shop.db");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE orders (order_id INTEGER PRIMARY KEY, status TEXT, pay REAL, ym TEXT)");
  db.exec("INSERT INTO orders (status, pay, ym) VALUES ('已完成', 100, '2026-10'), ('已完成', 200, '2026-10'), ('已完成', 260, '2026-11'), ('待付款', 50, '2026-11')");
  db.exec("CREATE TABLE customers (cid INTEGER PRIMARY KEY, level TEXT)");
  db.exec("INSERT INTO customers (level) VALUES ('VIP'), ('普通')");
  db.close();
  return dbPath;
}

async function setupStore(t) {
  const dir = useTempDir(t);
  const dbPath = makeDb(dir);
  const store = new DataVoiceStore(dir);
  const sourceId = "ptcshop";
  await store.addSource({ id: sourceId, kind: "sqlite", name: "PTC测试库", visibility: "personal", owner: "u", params: { dbPath }, createdAt: "" });
  const schema = { columns: [{ name: "a", type: "TEXT" }], fetchedAt: new Date().toISOString() };
  for (const [tid, content] of [["orders", "订单暗号【ORDER-111】"], ["customers", "客户暗号【CUST-222】"]]) {
    await store.upsertSchemaSnapshot("default", { sourceId, tableId: tid, sourceKind: "sqlite", schema });
    await store.approveRule("default", { sourceId, tableId: tid, sourceKind: "sqlite", direct: { action: "add_rule", kind: "业务规则", rules_name: tid + "规则", content, rationale: "测试写入用于验证 PTC 规则补注与会话去重机制", category_check: "must_write" } });
  }
  await store.approveRule("default", { sourceId, sourceKind: "sqlite", direct: { action: "add_rule", kind: "业务规则", rules_name: "源级规则", content: "源级暗号【SRC-999】", rationale: "测试写入源级正式规则用于验证增量下发不重复", category_check: "must_write" } });
  const query = createDataVoiceTools({ store, tenant: "default" }).find((x) => x.name === "datavoice_query");
  return { store, sourceId, query };
}

function ptcCtx(sessionId, sink) {
  return {
    parent: { token: "outer-run-code-token" },
    agent: { session: { id: sessionId } },
    deferContext(msg) { sink.push(msg); },
  };
}

test("datavoice_query 结果项同时含 name 与 label，且批量 queries 的 name 原样回传（修复 r.name 打出 undefined）", async (t) => {
  const { sourceId, query } = await setupStore(t);
  const r = await query.execute({ sourceId, queries: [
    { name: "oct_gmv", sql: "SELECT SUM(pay) gmv FROM orders WHERE ym='2026-10'" },
    { name: "cust_cnt", sql: "SELECT COUNT(*) c FROM customers" },
  ] });
  assert.equal(r.results.length, 2);
  assert.equal(r.results[0].name, "oct_gmv");
  assert.equal(r.results[0].label, "oct_gmv");
  assert.equal(r.results[1].name, "cust_cnt");
});

test("PTC 模式 rulesContext 黑洞修复：deferContext 自动把规则补到 run_code 结果，且同表/源规则全会话只下发一次、预读过的不重发", async (t) => {
  const { store, sourceId, query } = await setupStore(t);
  const sid = "sess-ptc-bridge-1";
  const sink = [];
  const ctx = ptcCtx(sid, sink);

  // 第 1 次 PTC 查询 orders（未预读）：应补注 orders + 源级规则，不含 customers
  const r1 = await query.execute({ sourceId, sql: "SELECT COUNT(*) c FROM orders" }, ctx);
  assert.equal(sink.length, 1, "第一次 PTC 查询应触发一次 deferContext 规则补注");
  assert.equal(sink[0].role, "user");
  assert.equal(sink[0].source.kind, "plugin:data-voice");
  const txt1 = sink[0].content.map((b) => b.text).join("");
  assert.ok(txt1.includes("【ORDER-111】") && txt1.includes("【SRC-999】"), "补注含 orders 与源级规则: " + txt1);
  assert.ok(!txt1.includes("【CUST-222】"), "未查询 customers 不带 customers 规则");
  assert.equal(r1.rulesContext, undefined, "PTC 模式不再往返回对象冗余挂载全量 rulesContext（规则已由 deferContext 送达，防 inspect(r) 二次重复）");
  const rDirect = await query.execute({ sourceId, sql: "SELECT COUNT(*) c FROM orders" });
  assert.ok(rDirect.rulesContext && rDirect.rulesContext.includes("【ORDER-111】"), "非 PTC 直调 rulesContext 正常附带");

  // 第 2 次 PTC 查询同一张表：0 重复补注（省 token）
  await query.execute({ sourceId, sql: "SELECT SUM(pay) s FROM orders" }, ctx);
  assert.equal(sink.length, 1, "同会话再次查询 orders 绝不重复下发已补规则");

  // 第 3 次 PTC 查询 customers：只增量补 customers 规则，不重发 orders 与源级规则
  await query.execute({ sourceId, sql: "SELECT COUNT(*) c FROM customers" }, ctx);
  assert.equal(sink.length, 2, "新查询 customers 增量补注一次");
  const txt3 = sink[1].content.map((b) => b.text).join("");
  assert.ok(txt3.includes("【CUST-222】"));
  assert.ok(!txt3.includes("【ORDER-111】") && !txt3.includes("【SRC-999】"), "已下发过的 orders 与源规则绝不重复: " + txt3);

  // 并行 Promise.all 同表查询也只下发一次（锁保护）
  const sid2 = "sess-ptc-parallel-2";
  const sink2 = [];
  const ctx2 = ptcCtx(sid2, sink2);
  await Promise.all([
    query.execute({ sourceId, sql: "SELECT COUNT(*) FROM orders" }, ctx2),
    query.execute({ sourceId, sql: "SELECT SUM(pay) FROM orders" }, ctx2),
    query.execute({ sourceId, sql: "SELECT MAX(pay) FROM orders" }, ctx2),
  ]);
  assert.equal(sink2.length, 1, "并行 3 条同表 PTC 查询通过会话锁只补注 1 次规则");

  // 非 PTC 直接调用（无 parent）：不调用 deferContext（避免和 render 文本重复）
  const sink3 = [];
  await query.execute({ sourceId, sql: "SELECT COUNT(*) FROM orders" }, { deferContext(m) { sink3.push(m); }, agent: { session: { id: "sess-native" } } });
  assert.equal(sink3.length, 0, "非 PTC 直接工具调用已在工具文本附带规则，绝不 deferContext 重复下发");

  // 预读已展开（账本已有 tbl:sourceId:orders）：即使无规则账本键手工种子也不重复补 orders
  const sid4 = "sess-prefetch-ledger-4";
  const ledger4 = getSessionRuleLedger(sid4);
  ledger4.add(ruleKeySource(sourceId));
  ledger4.add(ruleKeyTable(sourceId, "orders"));
  const miss4 = await buildOfflineMissingRules(store, "default", (await store.listSources())[0], { sql: "SELECT * FROM orders" }, ledger4);
  assert.equal(miss4.text, "", "预读已下发源级与 orders 规则后 buildOfflineMissingRules 返回空字符串零注入");
});

test("批量 read_profile 列定义路径兼容：tables[i].columns 与 schemaSnapshot.columns 同时可用且不返回误导性空 profile", async (t) => {
  const { store, sourceId } = await setupStore(t);
  const rp = createDataVoiceTools({ store, tenant: "default" }).find((x) => x.name === "datavoice_read_profile");
  const b = await rp.execute({ sourceId, tableIds: ["orders", "customers"] });
  assert.equal(b.scope, "tables-batch");
  assert.equal(b.profile, undefined, "批量模式不再返回误导性的空 profile: {}");
  assert.equal(b.tables.length, 2);
  for (const item of b.tables) {
    assert.ok(Array.isArray(item.columns) && item.columns.length > 0, "tables[i].columns 为列定义数组");
    assert.deepEqual(item.schemaSnapshot.columns, item.columns, "tables[i].schemaSnapshot.columns 与 columns 同值兼容单表路径");
  }
  const single = await rp.execute({ sourceId, tableId: "orders" });
  assert.ok(Array.isArray(single.profile.schemaSnapshot.columns), "单表模式 profile.schemaSnapshot.columns 保持不变");
});

test("跨源同名表命名空间隔离：demo.orders 与 builtin.orders 各自只补一次、互不抑制，块头带 sourceId", async (t) => {
  const dir = useTempDir(t);
  const store = new DataVoiceStore(dir);
  const schema = { columns: [{ name: "id", type: "INTEGER" }], fetchedAt: new Date().toISOString() };
  for (const sid of ["srcA", "srcB"]) {
    await store.addSource({ id: sid, kind: "sqlite", name: sid, visibility: "personal", owner: "u", params: { dbPath: path.join(dir, sid + ".db") }, createdAt: "" });
    await store.upsertSchemaSnapshot("default", { sourceId: sid, tableId: "orders", sourceKind: "sqlite", schema });
    await store.approveRule("default", { sourceId: sid, tableId: "orders", sourceKind: "sqlite", direct: { action: "add_rule", kind: "业务规则", rules_name: "口径", content: "规则来自 " + sid + "-UNIQUE-MARK", rationale: "测试跨源同名表规则隔离与去重机制", category_check: "must_write" } });
  }
  // 两个源的 dbPath 文件需真实存在才能查询成功
  for (const sid of ["srcA", "srcB"]) {
    const db = new DatabaseSync(path.join(dir, sid + ".db"));
    db.exec("CREATE TABLE orders (id INTEGER)");
    db.exec("INSERT INTO orders VALUES (1)");
    db.close();
  }
  const query = createDataVoiceTools({ store, tenant: "default" }).find((x) => x.name === "datavoice_query");
  const sink = [];
  const ctx = { parent: { token: "t" }, agent: { session: { id: "cross-src-sess" } }, deferContext(m) { sink.push(m); } };
  await query.execute({ sourceId: "srcA", sql: "SELECT * FROM orders" }, ctx);
  await query.execute({ sourceId: "srcB", sql: "SELECT * FROM orders" }, ctx);
  await query.execute({ sourceId: "srcA", sql: "SELECT * FROM orders" }, ctx);
  assert.equal(sink.length, 2, "两个不同源的同名表各补发一次，同源第二次不重复");
  assert.ok(sink[0].content[0].text.includes("【表 orders 正式规则】（sourceId=srcA）") && sink[0].content[0].text.includes("srcA-UNIQUE-MARK"));
  assert.ok(sink[1].content[0].text.includes("【表 orders 正式规则】（sourceId=srcB）") && sink[1].content[0].text.includes("srcB-UNIQUE-MARK"));
});

test("非 SQL 源内存库跨表并集载入：指定 tableId 查主表、queries 里跨表引用子表也能全部成功，且普通列名错误不乱加误导提示", async (t) => {
  const dir = useTempDir(t);
  const csvDir = path.join(dir, "csvs");
  fs.mkdirSync(csvDir, { recursive: true });
  fs.writeFileSync(path.join(csvDir, "orders.csv"), "order_id,pay\n1,100\n2,200\n", "utf8");
  fs.writeFileSync(path.join(csvDir, "refunds.csv"), "refund_id,order_id,amt\nr1,1,30\n", "utf8");
  const store = new DataVoiceStore(dir);
  const sourceId = "csv_union_src";
  await store.addSource({ id: sourceId, kind: "local", name: "CSV并集测试", visibility: "personal", owner: "u", params: { rootPath: csvDir }, createdAt: "" });
  const query = createDataVoiceTools({ store, tenant: "default" }).find((x) => x.name === "datavoice_query");

  const r = await query.execute({
    sourceId,
    tableId: "orders",
    queries: [
      { name: "join_all", sql: "SELECT COUNT(*) AS cnt FROM orders o LEFT JOIN refunds r ON o.order_id = r.order_id" },
      { name: "bad_col", sql: "SELECT non_existent_col FROM orders" },
      { name: "bad_tbl", sql: "SELECT * FROM missing_table_xyz" },
    ],
  });
  const byName = Object.fromEntries(r.results.map((x) => [x.name, x]));
  assert.equal(byName.join_all.error, undefined, "跨表 JOIN 不应报 no such table（已自动并集载入）: " + byName.join_all.error);
  assert.equal(byName.join_all.rows[0].cnt, 2);
  assert.ok(byName.bad_col.error && !byName.bad_col.error.includes("仅载入了部分表") && !byName.bad_col.error.includes("已载入表"), "普通列名拼写错误不附带误导性表载入后缀: " + byName.bad_col.error);
  assert.ok(byName.bad_tbl.error && /已载入表|源内可用 tableId/.test(byName.bad_tbl.error) && byName.bad_tbl.error.includes("orders"), "真正的表未找到错误应清晰列出可用表名: " + byName.bad_tbl.error);
});

test("Skill 脚本支持 --input - 直接读 stdin JSON 数组（与 --help 承诺一致，无需写临时 CSV）", () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const metricScript = path.join(root, "skills/datavoice-analysis/scripts/metric_calc.mjs");
  const rows = [{ ym: "2026-10", gmv: 200 }, { ym: "2026-11", gmv: 260 }];
  const r1 = spawnSync(process.execPath, [metricScript, "--mode", "compare", "--input", "-", "--period", "ym", "--value", "gmv"], { input: JSON.stringify(rows), encoding: "utf8" });
  assert.equal(r1.status, 0, "metric_calc stdin 运行退出码 0: " + r1.stderr);
  const j1 = JSON.parse(r1.stdout);
  assert.ok(j1 && typeof j1 === "object", "stdin 输出合法 JSON");
  // --cur 指定最近完整月（跳过未走完的 12 月）：应对比 10 月与 11 月，而非 11 与 12 月
  const rows3 = [{ ym: "2026-10", gmv: 100 }, { ym: "2026-11", gmv: 120 }, { ym: "2026-12", gmv: 30 }];
  const rCur = spawnSync(process.execPath, [metricScript, "--mode", "compare", "--input", "-", "--period", "ym", "--value", "gmv", "--cur", "2026-11"], { input: JSON.stringify(rows3), encoding: "utf8" });
  assert.equal(rCur.status, 0, rCur.stderr);
  const jCur = JSON.parse(rCur.stdout);
  assert.equal(jCur.previousPeriod, "2026-10");
  assert.equal(jCur.currentPeriod, "2026-11");
  assert.equal(jCur.total.changePct, 0.2);

  const profScript = path.join(root, "skills/datavoice-processing/scripts/profile_table.mjs");
  const r2 = spawnSync(process.execPath, [profScript, "--input", "-"], { input: JSON.stringify([{ a: 1 }, { a: 2 }]), encoding: "utf8" });
  assert.equal(r2.status, 0, "profile_table stdin 运行退出码 0");
  assert.ok(JSON.parse(r2.stdout));
});
