// DataAdapter 契约 + local/demo 适配器（Plan 1 Task 3）：四格式入清单、TXT 不入、
// 类型推断（int/float/bool/date/string，脏值降级 string）、JSONL 键并集、sampleRows 行数上限、demo 三表开箱。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getAdapter, DataVoiceError } from "../lib/index.mjs";

function cfg(id, kind, params) {
  return { id, kind, name: id, visibility: "personal", owner: "rocky", params: params ?? {}, createdAt: new Date().toISOString() };
}

test("local: listTables 四格式入清单、TXT 不入（§15 非结构化不作为数据源）", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-voice-local-"));
  try {
    writeFileSync(path.join(d, "a.csv"), "id,name\n1,x\n2,y\n");
    writeFileSync(path.join(d, "b.tsv"), "k\tv\n1\t2\n");
    writeFileSync(path.join(d, "c.json"), '[{"p":1,"q":"x"},{"p":2.5,"q":"y"}]\n');
    writeFileSync(path.join(d, "d.jsonl"), '{"e":1}\n{"e":2,"f":true}\n');
    writeFileSync(path.join(d, "notes.txt"), "hello（非结构化，不作为数据源）");
    const refs = await getAdapter("local").listTables(cfg("loc1", "local", { rootPath: d }));
    assert.deepEqual(refs.map((r) => r.tableId).sort(), ["a", "b", "c", "d"]);
    for (const r of refs) {
      assert.equal(r.sourceId, "loc1");
      assert.ok(Array.isArray(r.tags) && r.tags.length === 0);
      assert.equal(typeof r.displayName, "string");
    }
    const a = refs.find((r) => r.tableId === "a");
    assert.equal(a.displayName, "a");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("local: 单文件 rootPath 列一张表；根路径缺失 → DataVoiceError bad-path", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-voice-single-"));
  try {
    writeFileSync(path.join(d, "only.csv"), "x\n1\n");
    const refs = await getAdapter("local").listTables(cfg("loc1", "local", { rootPath: path.join(d, "only.csv") }));
    assert.deepEqual(refs.map((r) => r.tableId), ["only"]);
    await assert.rejects(
      getAdapter("local").listTables(cfg("loc1", "local", { rootPath: path.join(d, "nope.csv") })),
      (e) => e instanceof DataVoiceError && e.code === "bad-path",
    );
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("local: describeSchema CSV 表头 + 前 20 行类型推断（脏值降级 string）", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-voice-schema-"));
  try {
    let csv = "id,amount,active,created_at,label\n";
    for (let i = 1; i <= 14; i++) csv += i + "," + i + ".5," + (i % 2 ? "true" : "false") + ",2026-01-0" + (i % 9 + 1) + "," + (i === 14 ? "1" : "脏" + i) + "\n";
    csv += "15,99,false,2026-02-01,OK\n16,100,false,2026-02-02,OK\n17,101,true,2026-02-03,OK\n18,102,true,2026-02-04,OK\n19,103,false,2026-02-05,OK\n20,104,false,2026-02-06,OK\n";
    writeFileSync(path.join(d, "t.csv"), csv);
    const schema = await getAdapter("local").describeSchema(cfg("loc1", "local", { rootPath: d }), "t");
    assert.deepEqual(schema.columns.map((c) => c.name), ["id", "amount", "active", "created_at", "label"]);
    const t = Object.fromEntries(schema.columns.map((c) => [c.name, c]));
    assert.equal(t.id.type, "int");
    assert.equal(t.id.nullable, false);
    assert.equal(t.amount.type, "float");
    assert.equal(t.active.type, "bool");
    assert.equal(t.created_at.type, "date");
    assert.equal(t.label.type, "string");
    assert.equal(typeof schema.probedAt, "string");
    assert.equal(t.id.sample, "1");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("local: describeSchema 空值 → nullable=true；全空列 → string", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-voice-null-"));
  try {
    writeFileSync(path.join(d, "n.csv"), "a,b\n1,\n2,x\n3,\n");
    const schema = await getAdapter("local").describeSchema(cfg("loc1", "local", { rootPath: d }), "n");
    const t = Object.fromEntries(schema.columns.map((c) => [c.name, c]));
    assert.equal(t.a.nullable, false);
    assert.equal(t.b.nullable, true);
    assert.equal(t.b.type, "string");
    assert.equal(t.b.sample, "x");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("local: describeSchema JSONL 键并集 + 缺键 nullable", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-voice-jsonl-"));
  try {
    writeFileSync(path.join(d, "j.jsonl"), '{"e":1}\n{"e":2,"f":true}\n{"e":3,"f":false,"g":"x"}\n');
    const schema = await getAdapter("local").describeSchema(cfg("loc1", "local", { rootPath: d }), "j");
    assert.deepEqual(schema.columns.map((c) => c.name), ["e", "f", "g"]);
    const t = Object.fromEntries(schema.columns.map((c) => [c.name, c]));
    assert.equal(t.e.type, "int");
    assert.equal(t.f.type, "bool");
    assert.equal(t.f.nullable, true);
    assert.equal(t.g.nullable, true);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("local: sampleRows 行数上限（n 截断；超过行数给全量；n<=0 空）", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-voice-sample-"));
  try {
    let csv = "i\n";
    for (let i = 1; i <= 30; i++) csv += i + "\n";
    writeFileSync(path.join(d, "s.csv"), csv);
    const local = getAdapter("local");
    const c = cfg("loc1", "local", { rootPath: d });
    assert.equal((await local.sampleRows(c, "s", 5)).length, 5);
    assert.equal((await local.sampleRows(c, "s", 500)).length, 30);
    assert.deepEqual(await local.sampleRows(c, "s", 0), []);
    assert.equal((await local.sampleRows(c, "s", 2)).length, 2);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("demo: 内置三表开箱可用（orders/customers/refunds，脏数据考验推断）", async () => {
  const demo = getAdapter("demo");
  assert.equal(demo.kind, "demo");
  assert.equal(demo.auth, "none");
  assert.deepEqual(demo.prerequisites, []);
  const refs = await demo.listTables(cfg("demo", "demo", {}));
  assert.deepEqual(refs.map((r) => r.tableId).sort(), ["customers", "orders", "refunds"]);
  const schema = await demo.describeSchema(cfg("demo", "demo", {}), "orders");
  const t = Object.fromEntries(schema.columns.map((c) => [c.name, c]));
  assert.equal(t.id.type, "int");
  assert.equal(t.amount.type, "float");
  assert.equal(t.created_at.type, "date");
  const rows = await demo.sampleRows(cfg("demo", "demo", {}), "refunds", 5);
  assert.equal(rows.length, 5);
});

test("getAdapter: 一期零依赖类可取；云源抛 not-supported（Plan 2）", () => {
  for (const kind of ["demo", "local"]) {
    const a = getAdapter(kind);
    assert.equal(a.kind, kind);
    assert.deepEqual(a.prerequisites, []);
  }
  assert.throws(() => getAdapter("bq"), (e) => e instanceof DataVoiceError && e.code === "not-supported");
});
