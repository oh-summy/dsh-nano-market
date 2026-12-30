import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { safeWriteUrl, safeReadLogTail, currentTunnelKind, renderCaddyfile } from "../lib/index.mjs";

test("safeWriteUrl：目录不可写/路径非法时内部吞掉异常绝不抛出，正常目录原子写入", () => {
  assert.doesNotThrow(() => safeWriteUrl("https://abc.trycloudflare.com", path.join("/dev/null", "impossible-child")));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dr-safe-url-"));
  try {
    const missingDir = path.join(tmp, "not-yet-exist");
    safeWriteUrl("https://abc.trycloudflare.com", missingDir);
    assert.equal(fs.readFileSync(path.join(missingDir, "url"), "utf8"), "https://abc.trycloudflare.com\n");
    fs.rmSync(missingDir, { recursive: true, force: true });
    assert.doesNotThrow(() => safeWriteUrl("https://def.trycloudflare.com", missingDir));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("safeReadLogTail：文件不存在/读取失败返回空串；超大日志只读尾部且仍能提取末尾隧道 URL", () => {
  assert.equal(safeReadLogTail("/nonexistent-dir-no-such-file/cloudflared.log"), "");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dr-safe-tail-"));
  try {
    const f = path.join(tmp, "cloudflared.log");
    const filler = "x".repeat(512 * 1024) + "\n";
    fs.writeFileSync(f, filler + "INF Connection registered connIndex=0\nINF | https://tailurl.trycloudflare.com |\n");
    const tail = safeReadLogTail(f);
    assert.ok(tail.length < 300 * 1024, "只读尾部有界而非整文件灌入内存");
    assert.ok(tail.includes("https://tailurl.trycloudflare.com"));
    assert.ok(tail.includes("Connection registered"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("currentTunnelKind：按当前配置分派隧道类型，named 严格匹配、其余归 quick", () => {
  assert.equal(currentTunnelKind({ tunnelMode: "named" }), "named");
  assert.equal(currentTunnelKind({ tunnelMode: "quick" }), "quick");
  assert.equal(currentTunnelKind({}), "quick");
});

test("renderCaddyfile：rc_session 格式预筛用 [.] 匹配字面点号（不被 JS 字符串吞转义，也拒绝其他分隔符）", () => {
  const c = renderCaddyfile();
  assert.ok(c.includes("rc_session=v1[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+"));
  assert.ok(!c.includes("rc_session=v1.[A-Za-z0-9_-]"));
  const re = /rc_session=v1[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+/;
  assert.ok(re.test("foo=1; rc_session=v1.Ab_c-12.Xy_z9"));
  assert.ok(!re.test("rc_session=v1xAbcXdef"));
});
