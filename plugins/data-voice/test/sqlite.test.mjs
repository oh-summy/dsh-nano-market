// SQLite 只读适配器（Plan 1 Task 4）：node:sqlite DatabaseSync 只读打开；
// listTables = sqlite_master；describeSchema = PRAGMA table_info；sampleRows = 参数化 LIMIT；
// 标识符白名单 [\w.-]+（禁 ..）+ 双引号转义，注入表名一律 DataVoiceError(bad-table)。
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getAdapter, DataVoiceError } from "../lib/index.mjs";

// 内存库建两表 → VACUUM INTO 落文件（适配器按契约只读打开文件）
function makeDbFile(dir) {
  const file = path.join(dir, "t.sqlite");
  const mem = new DatabaseSync(":memory:");
  mem.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, age INTEGER)");
  mem.exec("CREATE TABLE orders (id INTEGER, user_id INTEGER, amount REAL, created_at TEXT)");
  for (let i = 1; i <= 5; i++) mem.exec("INSERT INTO users VALUES (" + i + ", 'u" + i + "', " + (20 + i) + ")");
  for (let i = 1; i <= 8; i++) {
    mem.exec("INSERT INTO orders VALUES (" + i + ", " + (i % 5 + 1) + ", " + (i * 10.5) + ", '2026-12-0" + (i % 9 + 1) + "')");
  }
  mem.exec("VACUUM INTO '" + file.replace(/'/g, "''") + "'");
  mem.close();
  return file;
}

function cfg(dbPath) {
  return { id: "sql1", kind: "sqlite", name: "本地库", visibility: "personal", owner: "rocky", params: { dbPath }, createdAt: new Date().toISOString() };
}

test("sqlite: 契约面——kind/auth/prerequisites/缺参", async () => {
  const a = getAdapter("sqlite");
  assert.equal(a.kind, "sqlite");
  assert.equal(a.auth, "connection-params");
  assert.deepEqual(a.prerequisites, []);
  await assert.rejects(
    a.listTables({ id: "sql1", kind: "sqlite", name: "x", visibility: "personal", owner: "r", params: {}, createdAt: "t" }),
    (e) => e instanceof DataVoiceError && e.code === "missing-param",
  );
});

test("sqlite: listTables 两表（sqlite_% 内部表不入清单）", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-voice-sqlite-"));
  try {
    const refs = await getAdapter("sqlite").listTables(cfg(makeDbFile(d)));
    assert.deepEqual(refs.map((r) => r.tableId).sort(), ["orders", "users"]);
    for (const r of refs) { assert.equal(r.sourceId, "sql1"); assert.deepEqual(r.tags, []); }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("sqlite: describeSchema 走 PRAGMA table_info（列名/类型/nullable/sample）", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-voice-sqlite-schema-"));
  try {
    const schema = await getAdapter("sqlite").describeSchema(cfg(makeDbFile(d)), "users");
    assert.deepEqual(schema.columns.map((c) => c.name), ["id", "name", "age"]);
    const t = Object.fromEntries(schema.columns.map((c) => [c.name, c]));
    assert.equal(t.id.type, "INTEGER");
    assert.equal(t.name.type, "TEXT");
    assert.equal(t.name.nullable, false);
    assert.equal(t.age.nullable, true);
    assert.equal(t.id.sample, "1");
    assert.equal(typeof schema.probedAt, "string");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("sqlite: sampleRows 参数化 LIMIT（n 截断；全量给全量；n<=0 空）", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-voice-sqlite-rows-"));
  try {
    const a = getAdapter("sqlite");
    const c = cfg(makeDbFile(d));
    const r3 = await a.sampleRows(c, "orders", 3);
    assert.equal(r3.length, 3);
    assert.equal(r3[0].id, 1);
    assert.equal(r3[0].amount, 10.5);
    assert.equal((await a.sampleRows(c, "orders", 500)).length, 8);
    assert.deepEqual(await a.sampleRows(c, "orders", 0), []);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("sqlite: 注入——tableId 含双引号 → DataVoiceError('bad-table')（describeSchema 与 sampleRows 同门禁）", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-voice-sqlite-inject-"));
  try {
    const a = getAdapter("sqlite");
    const c = cfg(makeDbFile(d));
    const evil = "users\" ; DROP TABLE users --";
    await assert.rejects(a.describeSchema(c, evil), (e) => e instanceof DataVoiceError && e.code === "bad-table");
    await assert.rejects(a.sampleRows(c, evil, 5), (e) => e instanceof DataVoiceError && e.code === "bad-table");
    await assert.rejects(a.describeSchema(c, ".."), (e) => e instanceof DataVoiceError && e.code === "bad-table");
    await assert.rejects(a.sampleRows(c, "a b", 5), (e) => e instanceof DataVoiceError && e.code === "bad-table");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("sqlite: 库文件缺失 → DataVoiceError('bad-path')（只读打开不建库）", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "data-voice-sqlite-nofile-"));
  try {
    await assert.rejects(
      getAdapter("sqlite").listTables(cfg(path.join(d, "nope.sqlite"))),
      (e) => e instanceof DataVoiceError && e.code === "bad-path",
    );
  } finally { rmSync(d, { recursive: true, force: true }); }
});
