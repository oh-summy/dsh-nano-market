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

test("P1-1 僵尸临界区防护：迟到的慢任务在超时后绝不 deferContext 也不写账本，后续查询干净补发一次", async () => {
  const { runWithSessionRuleLock: withLock, getSessionRuleLedger: getL, ruleKeyTable: keyT } = await import("../lib/internal.mjs");
  const sid = "zombie-critical-section-test";
  const ledger = getL(sid);
  const sink = [];
  const fakeDefer = (key) => { sink.push(key); ledger.add(key); };
  // 模拟 AGNES P1-1 最小复现：任务 A 的 I/O 耗时 350ms 但锁超时只有 100ms
  const runInjectWithSlowIo = (ioDelayMs, lockTimeoutMs) => withLock(sid, async (guard) => {
    await new Promise((r) => setTimeout(r, ioDelayMs));
    if (guard.isExpired()) return; // 超时令牌检查：迟到任务放弃副作用
    fakeDefer("tbl:S:T");
  }, { timeoutMs: lockTimeoutMs });

  await assert.rejects(runInjectWithSlowIo(350, 100), /timeout/);
  // 模拟 B 在锁超时释放后立即查询（此时 A 的 350ms 慢 I/O 还未完成）
  await runInjectWithSlowIo(5, 500);
  // 等过 A 原本的 350ms 完成点，验证迟到的 A 没有重复 defer 也没有污染账本
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(sink.length, 1, "迟到的 A 绝不在超时后补执行 deferContext（只应有一次有效下发），实际 " + sink.length);
  assert.ok(ledger.has(keyT("S", "T")));
});


test("匿名空 sessionId 返回互相隔离的独立账本（绝不共享全局匿名桶）", () => {
  const a = getSessionRuleLedger("");
  const b = getSessionRuleLedger("   ");
  a.add("tbl:x:y");
  assert.equal(b.has("tbl:x:y"), false, "两次空 sessionId 的账本必须相互隔离");
});

test("统一 sessionId trim 归一化：带空白的 id 与净 id 共用同一把锁与同一账本", async () => {
  const s1 = getSessionRuleLedger("  trim-sess-abc  ");
  const s2 = getSessionRuleLedger("trim-sess-abc");
  assert.equal(s1, s2, "trim 后相同 sessionId 返回同一 Set 实例");
  let running = 0, maxConcurrent = 0;
  await Promise.all([
    runWithSessionRuleLock("  trim-sess-abc ", async () => { running++; maxConcurrent = Math.max(maxConcurrent, running); await new Promise((r) => setTimeout(r, 20)); running--; }),
    runWithSessionRuleLock("trim-sess-abc", async () => { running++; maxConcurrent = Math.max(maxConcurrent, running); await new Promise((r) => setTimeout(r, 20)); running--; }),
  ]);
  assert.equal(maxConcurrent, 1, "trim 归一化后同一会话两把写法不会并发穿透锁");
});

test("真 LRU 淘汰：被 touch 的活跃老会话不被淘汰，最久未用会话先淘汰", () => {
  const sidActive = "lru-active-session-0";
  getSessionRuleLedger(sidActive).add("k0");
  for (let i = 1; i < 255; i++) getSessionRuleLedger("lru-fill-" + i).add("k" + i);
  getSessionRuleLedger(sidActive).add("k-active-2");
  getSessionRuleLedger("lru-new-256").add("kn");
  getSessionRuleLedger("lru-new-257").add("kn");
  assert.ok(getSessionRuleLedger(sidActive).has("k-active-2"), "被 touch 过的活跃老会话仍在账本内");
  assert.equal(getSessionRuleLedger("lru-fill-1").has("k1"), false, "最久未使用的会话应被 LRU 淘汰");
});

test("锁临界区超时自愈：前一次 fn 异常挂起超时释放后，同一会话后续锁调用正常执行", async () => {
  const sid = "lock-timeout-recovery-sess";
  await assert.rejects(runWithSessionRuleLock(sid, () => new Promise((resolve) => { const t = setTimeout(resolve, 8000); if (t.unref) t.unref(); }), { timeoutMs: 120 }), /timeout/);
  const t0 = Date.now();
  const v = await runWithSessionRuleLock(sid, async () => 42);
  assert.equal(v, 42, "超时释放后新任务正常拿到返回值");
  assert.ok(Date.now() - t0 < 500, "后续任务在 500ms 内完成，没有永久排队");
});

test("预读快照幂等与异常保护：listSources 抛错时仍写兜底 marker 且零误记账，二次展开不重复打 store", async (t) => {
  const dir = useTempDir(t);
  const store = new DataVoiceStore(dir);
  let listCalls = 0;
  store.listSources = async () => { listCalls++; throw new Error("simulated registry read failure"); };
  const { expandDataSourceInMessages } = await import("../lib/internal.mjs");
  const deliveredSets = [];
  const msgs = [{ id: "m1", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "<data_source sourceId=\"s1\" tableId=\"t1\" label=\"t1\"/> 帮我看看" }] }];
  const out1 = await expandDataSourceInMessages(msgs, store, "default", (keys) => deliveredSets.push(keys));
  assert.ok(out1.length === 2 && out1[1].source.kind === "plugin:data-voice", "异常时仍追加带 marker 的插件快照消息保证幂等");
  assert.ok(out1[1].content[0].text.includes("用户引用的数据源内容与数据档案快照"), "兜底 marker 含快照标题");
  assert.equal(deliveredSets.length, 0, "预读失败时绝不触发已下发规则记账");
  const out2 = await expandDataSourceInMessages([out1[0], { id: "sr", role: "user", source: { kind: "plugin:system-reminder" }, content: [{ type: "text", text: "reminder" }] }, out1[1]], store, "default", (keys) => deliveredSets.push(keys));
  assert.equal(deliveredSets.length, 0, "二次展开仍零记账（幂等守卫识别已展开快照）");
  assert.equal(listCalls, 1, "二次展开没有重复调用 listSources");
});

test("普适不变量所见即所记：预读交付账本包含的表键，其正文与 cases 枚举值全部真实在快照文本中", async (t) => {
  const dir = useTempDir(t);
  const dbPath = path.join(dir, "enum.db");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE members (id INTEGER, tier TEXT)");
  db.exec("INSERT INTO members VALUES (1, '黑钻会员')");
  db.close();
  const store = new DataVoiceStore(dir);
  const sourceId = "enum_src";
  await store.addSource({ id: sourceId, kind: "sqlite", name: "枚举源", visibility: "personal", owner: "u", params: { dbPath }, createdAt: "" });
  await store.upsertSchemaSnapshot("default", { sourceId, tableId: "members", sourceKind: "sqlite", schema: { columns: [{ name: "tier", type: "TEXT" }], fetchedAt: new Date().toISOString() } });
  await store.approveRule("default", { sourceId, tableId: "members", sourceKind: "sqlite", direct: { action: "add_rule", kind: "枚举场景", rules_name: "会员等级枚举", content: "tier 取值含义见对照", cases: [{ scene: "顶级", values: ["黑钻会员-CASE-ONLY-TOKEN"] }], rationale: "测试验证预读快照渲染 cases 枚举对照避免账本误记漏发", category_check: "must_write" } });
  const { expandDataSourceInMessages, buildOfflineMissingRules } = await import("../lib/internal.mjs");
  let delivered = new Set();
  const xmlTag = '<data_source sourceId="enum_src" tableId="members" label="members"/>';
  const msgs = [{ id: "u1", role: "user", source: { kind: "user" }, content: [{ type: "text", text: xmlTag + " 查等级" }] }];
  const out = await expandDataSourceInMessages(msgs, store, "default", (keys) => { delivered = new Set(keys); });
  const allText = out.map((m) => (m.content || []).map((b) => b.text || "").join("\n")).join("\n");
  assert.ok(delivered.has(ruleKeyTable("enum_src", "members")), "预读应把 members 规则键记入 deliveredKeys");
  assert.ok(allText.includes("黑钻会员-CASE-ONLY-TOKEN"), "预读快照文本必须包含 cases 里的枚举值：" + allText);
  const cfg = (await store.listSources())[0];
  const missingIfNotPreloaded = await buildOfflineMissingRules(store, "default", cfg, { sql: "SELECT * FROM members" }, new Set());
  assert.ok(missingIfNotPreloaded.text.includes("黑钻会员-CASE-ONLY-TOKEN"), "未预读时 offline 补注也包含 cases 枚举值");
  const missingIfPreloaded = await buildOfflineMissingRules(store, "default", cfg, { sql: "SELECT * FROM members" }, delivered);
  assert.equal(missingIfPreloaded.text, "", "已预读且已交付完整规则时不重复补注");
});
