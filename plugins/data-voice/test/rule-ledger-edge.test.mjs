import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import {
  DataVoiceStore, createDataVoiceTools, buildQueryRulesContext, MAX_RULES_TOTAL_CHARS,
  __ruleLedgerInternalsForTest, getSessionRuleLedger, ruleKeyTable, runWithSessionRuleLock,
} from "../lib/internal.mjs";
import { useTempDir } from "./helpers.mjs";

async function makeStore(t, bigRuleChars = 0) {
  const dir = useTempDir(t);
  const dbPath = path.join(dir, "s.db");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE t1 (id INTEGER, v REAL)");
  db.exec("INSERT INTO t1 VALUES (1, 10)");
  db.exec("CREATE TABLE t2 (id INTEGER, v REAL)");
  db.exec("INSERT INTO t2 VALUES (1, 20)");
  db.close();
  const store = new DataVoiceStore(dir);
  const sourceId = "edge_src";
  await store.addSource({ id: sourceId, kind: "sqlite", name: "边界测试源", visibility: "personal", owner: "u", params: { dbPath }, createdAt: "" });
  const schema = { columns: [{ name: "id", type: "INTEGER" }], fetchedAt: new Date().toISOString() };
  for (const tid of ["t1", "t2"]) {
    await store.upsertSchemaSnapshot("default", { sourceId, tableId: tid, sourceKind: "sqlite", schema });
    const nRules = (bigRuleChars && tid === "t2") ? 16 : 1;
    for (let i = 0; i < nRules; i++) {
      const pad = nRules > 1 ? "X".repeat(760) : "";
      await store.approveRule("default", { sourceId, tableId: tid, sourceKind: "sqlite", direct: { action: "add_rule", kind: "业务规则", rules_name: tid + "规则" + i, content: "T-" + tid + "-CODE-" + i + " " + pad, rationale: "边界测试：验证超预算规则键不提前记账与截断补发", category_check: "must_write" } });
    }
  }
  await store.approveRule("default", { sourceId, sourceKind: "sqlite", direct: { action: "add_rule", kind: "业务规则", rules_name: "源规则", content: "SRC-EDGE-CODE", rationale: "边界测试：验证源级规则记账准确性", category_check: "must_write" } });
  const cfg = (await store.listSources()).find((s) => s.id === sourceId);
  const query = createDataVoiceTools({ store, tenant: "default" }).find((x) => x.name === "datavoice_query");
  return { store, sourceId, cfg, query };
}

test("锁 Map 自清理：并发 20 个不同会话锁执行完毕后 locks 键数归零（不泄漏内存）", async () => {
  await Promise.all(Array.from({ length: 20 }, (_, i) =>
    runWithSessionRuleLock("leak-check-sess-" + i, async () => { await new Promise((r) => setTimeout(r, 5)); })
  ));
  await new Promise((r) => setTimeout(r, 20));
  const state = __ruleLedgerInternalsForTest();
  assert.equal(state.locks, 0, "所有锁执行完毕后 locks Map 必须清空，当前剩余 " + state.locks);
});

test("deferContext 抛异常时不记账、下次自动重试补发（绝不永久丢规则）", async (t) => {
  const { sourceId, query } = await makeStore(t);
  const sid = "defer-throw-retry-session";
  let calls = 0;
  const ctx = {
    parent: { token: "x" },
    agent: { session: { id: sid } },
    deferContext() {
      calls++;
      if (calls === 1) throw new Error("simulated deferContext failure");
    },
  };
  await query.execute({ sourceId, sql: "SELECT * FROM t1" }, ctx);
  assert.equal(getSessionRuleLedger(sid).has(ruleKeyTable(sourceId, "t1")), false, "deferContext 失败后绝不记账");
  await query.execute({ sourceId, sql: "SELECT * FROM t1" }, ctx);
  assert.equal(calls, 2, "第二次触发重试补发");
  assert.equal(getSessionRuleLedger(sid).has(ruleKeyTable(sourceId, "t1")), true, "第二次成功后记账");
});

test("非 PTC 超预算溢出的表不被误记账；超大单块规则在 PTC 兜底截断发送不饿死", async (t) => {
  const { store, sourceId, cfg, query } = await makeStore(t, MAX_RULES_TOTAL_CHARS);
  const rc = await buildQueryRulesContext(store, "default", cfg, { sql: "SELECT * FROM t1 JOIN t2 ON t1.id = t2.id" });
  assert.ok(rc.tableIds.length < 2, "超预算时溢出表不得出现在 tableIds 里: " + JSON.stringify(rc.tableIds));

  const sid = "native-overflow-session";
  await query.execute({ sourceId, sql: "SELECT * FROM t1 JOIN t2 ON t1.id = t2.id" }, { agent: { session: { id: sid } } });
  const ledger = getSessionRuleLedger(sid);
  for (const tid of (rc.tableIds || [])) assert.ok(ledger.has(ruleKeyTable(sourceId, tid)), "实际下发的表应记账");
  if (!rc.tableIds.includes("t2")) assert.equal(ledger.has(ruleKeyTable(sourceId, "t2")), false, "溢出的 t2 不得被误记账");

  const sink = [];
  const ptcSid = "ptc-starve-guard-session";
  await query.execute({ sourceId, sql: "SELECT * FROM t2" }, {
    parent: { token: "x" }, agent: { session: { id: ptcSid } }, deferContext(m) { sink.push(m); },
  });
  assert.equal(sink.length, 1, "超大规则表单块查询时兜底下发一次");
  assert.ok(sink[0].content[0].text.includes("T-t2-CODE-0"), "截断后仍含规则头与核心口径");
  assert.ok(sink[0].content[0].text.length <= MAX_RULES_TOTAL_CHARS * 2 + 500, "补注文本总长度受 2C 预算约束: " + sink[0].content[0].text.length);
  assert.ok(sink[0].content[0].text.includes("SRC-EDGE-CODE"), "同批源级规则也不被大表规则挤掉");
  assert.ok(getSessionRuleLedger(ptcSid).has(ruleKeyTable(sourceId, "t2")));
});
