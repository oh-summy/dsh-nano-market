// DataVoiceStore 落盘层契约（Plan 1 Task 2）：注册表 sources.json + 表档案 profile.md（YAML 头 + 「## 标签」正文）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DataVoiceStore, DataVoiceError } from "../lib/index.mjs";

function tmpDir() {
  return mkdtempSync(path.join(tmpdir(), "data-voice-store-"));
}

function cleanup(d) { rmSync(d, { recursive: true, force: true }); }

const TS = "2026-12-25T12:00:00.000Z";

function sampleDoc() {
  return {
    source: "demo",
    table: "orders",
    updatedAt: TS,
    schemaSnapshot: {
      columns: [
        { name: "id", type: "int", nullable: false, sample: "1" },
        { name: "amount", type: "float", nullable: true, sample: "12.5" },
        { name: "note", type: "string", nullable: true },
      ],
      probedAt: TS,
    },
    tags: ["订单", "财务"],
    access: "adapter:demo（内置示例 CSV）",
    freshness: TS,
    rules: [],
  };
}

test("addSource: 两条注册表条目落盘 sources.json", async () => {
  const d = tmpDir();
  try {
    const s = new DataVoiceStore(d);
    const a = await s.addSource({ id: "demo", kind: "demo", name: "示例数据", visibility: "shared", owner: "rocky", params: {} });
    assert.equal(typeof a.createdAt, "string");
    assert.ok(a.createdAt.length > 0);
    await s.addSource({ id: "local-a", kind: "local", name: "本地目录", visibility: "personal", owner: "rocky", params: { rootPath: "/tmp/x" } });
    const list = await s.listSources();
    assert.deepEqual(list.map((x) => x.id), ["demo", "local-a"]);
    assert.equal(list[0].kind, "demo");
    assert.equal(list[1].visibility, "personal");
    assert.equal(list[1].params.rootPath, "/tmp/x");
    // 注册表文件真实落盘（宿主数据，重启仍在）
    const raw = JSON.parse(readFileSync(path.join(d, "sources.json"), "utf8"));
    assert.equal(raw.schema, 1);
    assert.equal(raw.sources.length, 2);
    assert.equal(raw.sources[0].id, "demo");
  } finally { cleanup(d); }
});

test("addSource: id 冲突抛 DataVoiceError('dup-id')", async () => {
  const d = tmpDir();
  try {
    const s = new DataVoiceStore(d);
    await s.addSource({ id: "demo", kind: "demo", name: "示例数据", visibility: "shared", owner: "rocky", params: {} });
    await assert.rejects(
      s.addSource({ id: "demo", kind: "demo", name: "again", visibility: "personal", owner: "rocky", params: {} }),
      (e) => e instanceof DataVoiceError && e.code === "dup-id",
    );
    // 冲突不产生半截写入：注册表仍只有一条
    assert.equal((await s.listSources()).length, 1);
  } finally { cleanup(d); }
});

test("addSource: 越权 id（.. 逃逸 / 斜杠）拒收", async () => {
  const d = tmpDir();
  try {
    const s = new DataVoiceStore(d);
    await assert.rejects(
      s.addSource({ id: "../../evil", kind: "local", name: "x", visibility: "personal", owner: "r", params: {} }),
      (e) => e instanceof DataVoiceError && e.code === "bad-id",
    );
    await assert.rejects(
      s.addSource({ id: "a/b", kind: "local", name: "x", visibility: "personal", owner: "r", params: {} }),
      (e) => e instanceof DataVoiceError && e.code === "bad-id",
    );
  } finally { cleanup(d); }
});

test("writeProfile/readProfile: 完整档案往返（schemaSnapshot/标签/空规则表）", async () => {
  const d = tmpDir();
  try {
    const s = new DataVoiceStore(d);
    const doc = sampleDoc();
    await s.writeProfile("default", doc);
    const file = path.join(d, "workspaces", "default", "sources", "demo", "tables", "orders", "profile.md");
    assert.ok(readFileSync(file, "utf8").includes("## 标签"), "档案正文含「## 标签」小节");
    const got = await s.readProfile("default", "demo", "orders");
    assert.deepEqual(got, doc);
  } finally { cleanup(d); }
});

test("readProfile: 档案不存在 → null；缺省租户目录隔离", async () => {
  const d = tmpDir();
  try {
    const s = new DataVoiceStore(d);
    assert.equal(await s.readProfile("default", "demo", "orders"), null);
    const doc = sampleDoc();
    await s.writeProfile("default", doc);
    // 档案落在 default 工作区；其他租户读不到（目录层级保留，一期不切换）
    assert.equal(await s.readProfile("other", "demo", "orders"), null);
  } finally { cleanup(d); }
});

test("readProfile: tenant/sourceId/tableId 白名单（[\\w.-]+，禁 ..）", async () => {
  const d = tmpDir();
  try {
    const s = new DataVoiceStore(d);
    await assert.rejects(s.readProfile("../default", "demo", "orders"), (e) => e instanceof DataVoiceError && e.code === "bad-id");
    await assert.rejects(s.readProfile("default", "a/b", "orders"), (e) => e instanceof DataVoiceError && e.code === "bad-id");
    await assert.rejects(s.readProfile("default", "demo", "..%2F.."), (e) => e instanceof DataVoiceError && e.code === "bad-id");
  } finally { cleanup(d); }
});

test("removeSource: 注册表行删除（幂等）", async () => {
  const d = tmpDir();
  try {
    const s = new DataVoiceStore(d);
    await s.addSource({ id: "demo", kind: "demo", name: "示例数据", visibility: "shared", owner: "rocky", params: {} });
    await s.addSource({ id: "local-a", kind: "local", name: "本地目录", visibility: "personal", owner: "rocky", params: {} });
    await s.removeSource("demo");
    assert.deepEqual((await s.listSources()).map((x) => x.id), ["local-a"]);
    await s.removeSource("nope"); // 幂等：不存在的 id 不报错
    assert.deepEqual((await s.listSources()).map((x) => x.id), ["local-a"]);
  } finally { cleanup(d); }
});