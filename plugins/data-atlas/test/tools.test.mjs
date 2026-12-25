// 探针 + 4 个 agent 工具 + 服务装配（Plan 1 Task 5）：
// 工具名与参数逐字（atlas_list_sources / atlas_list_tables / atlas_read_profile / atlas_refresh_schema）；
// 假 ctx 注册 → list_sources 返回 demo 源 → list_tables 懒建档（档案文件出现）→
// read_profile 含 schemaSnapshot 键 → refresh_schema 更新 freshness。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AtlasStore,
  AtlasError,
  createAtlasTools,
  registerAtlasTools,
  probeSource,
} from "../lib/index.mjs";

function cfg(id, kind, params) {
  return { id, kind, name: id, visibility: "shared", owner: "rocky", params: params ?? {}, createdAt: new Date().toISOString() };
}

test("tools: 假 ctx 注册 6 工具（名称逐字）+ 全链路", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-atlas-tools-"));
  try {
    const store = new AtlasStore(d);
    await store.addSource(cfg("demo", "demo", {}));
    const registered = [];
    const ctx = {
      tools: { register(def) { registered.push(def); return () => {}; } },
      logger: { info() {}, warn() {} },
    };
    const disposer = registerAtlasTools(ctx, { store, tenant: "default" });
    assert.deepEqual(
      registered.map((t) => t.name),
      ["atlas_list_sources", "atlas_list_tables", "atlas_read_profile", "atlas_refresh_schema", "atlas_add_source", "atlas_remove_source"],
    );
    const byName = Object.fromEntries(registered.map((t) => [t.name, t]));

    // ① atlas_list_sources → SourceConfig[]（含 visibility/owner）
    const sources = await byName.atlas_list_sources.execute({}, {});
    assert.ok(Array.isArray(sources));
    assert.equal(sources.length, 1);
    assert.equal(sources[0].id, "demo");
    assert.equal(sources[0].visibility, "shared");
    assert.equal(sources[0].owner, "rocky");

    // ② atlas_list_tables 触发懒建档：档案文件出现，YAML 头含 schemaSnapshot
    const tables = await byName.atlas_list_tables.execute({ sourceId: "demo" }, {});
    assert.equal(tables.length, 3);
    assert.deepEqual(tables.map((t) => t.tableId).sort(), ["customers", "orders", "refunds"]);
    const profFile = path.join(d, "workspaces", "default", "sources", "demo", "tables", "orders", "profile.md");
    assert.ok(existsSync(profFile), "懒建档：orders 档案已生成");
    assert.ok(readFileSync(profFile, "utf8").includes("schemaSnapshot"));

    // ③ atlas_read_profile → 档案全文（YAML 头键值行 + 正文「## 标签」）
    const text = await byName.atlas_read_profile.execute({ sourceId: "demo", tableId: "orders" }, {});
    assert.equal(typeof text, "string");
    assert.ok(text.includes("schemaSnapshot"), "全文含 schemaSnapshot 键");
    assert.ok(text.includes("## 标签"), "全文含正文小节");
    assert.ok(text.includes("orders"));

    // ④ atlas_refresh_schema 更新 freshness
    const fresh = await byName.atlas_refresh_schema.execute({ sourceId: "demo", tableId: "orders" }, {});
    assert.equal(typeof fresh, "object");
    assert.equal(fresh.sourceId, "demo");
    assert.ok(fresh.freshness);
    const after = await byName.atlas_read_profile.execute({ sourceId: "demo", tableId: "orders" }, {});
    assert.ok(after.includes(fresh.freshness), "刷新后 freshness 已进档案");

    // 未注册源 → 工具级失败信息（模型可读，非静默空结果）
    await assert.rejects(byName.atlas_list_tables.execute({ sourceId: "nope" }, {}), /nope/);

    // 参数规则放参数上：required 声明逐字
    assert.deepEqual(byName.atlas_list_tables.parameters.required, ["sourceId"]);
    assert.deepEqual(byName.atlas_read_profile.parameters.required, ["sourceId", "tableId"]);
    disposer();
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("createAtlasTools: 导出 6 定义且 output.schema 齐备", () => {
  const defs = createAtlasTools({ store: new AtlasStore(path.join(tmpdir(), "da-noop-")), tenant: "default" });
  assert.equal(defs.length, 6);
  for (const t of defs) {
    assert.equal(typeof t.description, "string");
    assert.ok(t.output?.schema, t.name + " 缺 output.schema");
    assert.equal(typeof t.output.render, "function");
  }
});

test("probes: demo/local/sqlite 探针（存在可读 → ok；缺失 → !ok + detail）", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-atlas-probe-"));
  try {
    // demo：内置目录开箱 ok
    const p1 = await probeSource(cfg("demo", "demo", {}));
    assert.equal(p1.ok, true);
    // local：真实目录 ok；缺失不 ok
    assert.equal((await probeSource(cfg("loc", "local", { rootPath: d }))).ok, true);
    const p2 = await probeSource(cfg("loc", "local", { rootPath: path.join(d, "nope") }));
    assert.equal(p2.ok, false);
    assert.ok(p2.detail.length > 0);
    // sqlite：可开只读连接 ok；缺失不 ok
    const dbFile = path.join(d, "p.sqlite");
    const mem = new DatabaseSync(dbFile);
    mem.exec("CREATE TABLE t (a INT)");
    mem.close();
    const p3 = await probeSource(cfg("sql", "sqlite", { dbPath: dbFile }));
    assert.equal(p3.ok, true);
    const p4 = await probeSource(cfg("sql", "sqlite", { dbPath: path.join(d, "gone.sqlite") }));
    assert.equal(p4.ok, false);
    // 云源一期未实现
    const p5 = await probeSource(cfg("bq", "bq", {}));
    assert.equal(p5.ok, false);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("apply(): 假 ctx 装配（ctx.dataAtlas 服务 + 6 工具注册 + disposer 清理）", async () => {
  const mod = await import("../lib/index.mjs");
  const d = mkdtempSync(path.join(tmpdir(), "data-atlas-apply-"));
  try {
    const registered = [];
    const ctx = {
      tools: { register(def) { registered.push(def.name); return () => {}; } },
      logger: { info() {}, warn() {} },
    };
    const disposer = mod.apply(ctx, { enabled: true, dataDir: d, activeTenant: "default" });
    assert.ok(ctx.dataAtlas, "服务已挂 ctx.dataAtlas");
    assert.equal(ctx.dataAtlas.store, undefined || ctx.dataAtlas.store, "store 在场");
    assert.ok(ctx.dataAtlas.store instanceof mod.AtlasStore);
    assert.equal(typeof ctx.dataAtlas.probeSource, "function");
    assert.deepEqual(registered, ["atlas_list_sources", "atlas_list_tables", "atlas_read_profile", "atlas_refresh_schema", "atlas_add_source", "atlas_remove_source"]);
    // enabled: false → 不装配
    const ctx2 = { tools: { register(def) { registered.push(def.name + "-off"); return () => {}; } }, logger: { warn() {} } };
    const noop = mod.apply(ctx2, { enabled: false, dataDir: d, activeTenant: "default" });
    assert.ok(typeof noop === "function");
    assert.equal(registered.length, 6, "disabled 不注册");
    await Promise.resolve(disposer());
  } finally { rmSync(d, { recursive: true, force: true }); }
});
