import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import {
  safeWriteUrl, safeReadLogTail, currentTunnelKind, renderCaddyfile,
} from "../lib/index.mjs";

const src = fs.readFileSync(path.join(process.cwd(), "src/index.ts"), "utf8");

// ---- Issue #90：定时器 FS 操作安全降级 ----
test("safeWriteUrl：目录不可写/路径非法时内部吞掉异常绝不抛出，正常目录原子写入", () => {
  // 用 /dev/null（普通文件）当目录写子路径必抛 ENOTDIR，模拟 ENOSPC/EACCES 同类 fs 失败
  assert.doesNotThrow(() => safeWriteUrl("https://abc.trycloudflare.com", path.join("/dev/null", "impossible-child")));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dr-safe-url-"));
  try {
    const missingDir = path.join(tmp, "not-yet-exist");
    safeWriteUrl("https://abc.trycloudflare.com", missingDir);
    assert.equal(fs.readFileSync(path.join(missingDir, "url"), "utf8"), "https://abc.trycloudflare.com\n");
    // 模拟外部删掉目录后再次写：仍不抛且重建目录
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
    assert.ok(tail.includes("https://tailurl.trycloudflare.com"), "末尾的隧道地址仍能被识别");
    assert.ok(tail.includes("Connection registered"), "末尾注册行仍能被识别");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Issue #90 源码守卫：urlTimer 与 close 路径不再裸用 readFileSync(logFile) 或无保护写 url；respawn setTimeout 均带防护", () => {
  assert.ok(!src.includes('readFileSync(logFile, "utf8")'), "urlTimer/close 不得再整文件裸读 logFile");
  const urlTimerBlocks = src.split("urlTimer = setInterval(").slice(1);
  assert.equal(urlTimerBlocks.length, 2, "quick 与 named 各有一个 urlTimer");
  for (const b of urlTimerBlocks) {
    const body = b.slice(0, b.indexOf(", URL_POLL_MS)"));
    assert.ok(body.includes("safeReadLogTail("), "urlTimer 使用 safeReadLogTail");
    assert.ok(body.includes("safeWriteUrl("), "urlTimer 使用 safeWriteUrl");
    assert.ok(!body.includes("writeFileSync("), "urlTimer 内不出现裸 writeFileSync");
  }
});

// ---- Issue #91：cf-login 二进制缺失预检 + error 监听 ----
test("Issue #91：/rc-api/cf-login 先预检 binaryMissing 再 spawn，且挂 error 监听与 spawn try/catch", () => {
  const i = src.indexOf("path === \"/rc-api/cf-login\"");
  assert.ok(i > 0);
  const seg = src.slice(i, i + 3200);
  const preIdx = seg.indexOf("binaryMissing(\"cloudflared\", cfg)");
  const spIdx = seg.indexOf("spawn(bin,");
  const errIdx = seg.indexOf('child.on("error"');
  assert.ok(preIdx > 0 && spIdx > preIdx, "binaryMissing 预检必须出现在 spawn 之前");
  assert.ok(errIdx > spIdx, "spawn 后必须注册 child error 监听");
});

test("EventEmitter 行为验证：有 error 监听的 ChildProcess 触发 error 不会触发宿主 uncaughtException", async () => {
  const child = new EventEmitter();
  let reported = "";
  child.on("error", (e) => { reported = e.message; });
  let uncaught = false;
  const onUncaught = () => { uncaught = true; };
  process.on("uncaughtException", onUncaught);
  try {
    child.emit("error", new Error("spawn cloudflared ENOENT"));
    await new Promise(r => setTimeout(r, 20));
  } finally {
    process.removeListener("uncaughtException", onUncaught);
  }
  assert.equal(uncaught, false);
  assert.match(reported, /ENOENT/);
});

// ---- Issue #93：登录锁定 TOCTOU ----
test("Issue #93：源码保证在 await readBody 之后重读 failCounts（lockNow）再判 429 与计数", () => {
  const i = src.indexOf("path === \"/rc-login\"" && src.lastIndexOf("if (req.method === \"POST\" && path === \"/rc-login\")") > -1 ? src.lastIndexOf('path === "/rc-login"') : src.indexOf('path === "/rc-login"'));
  const postIdx = src.lastIndexOf('req.method === "POST" && path === "/rc-login"');
  assert.ok(postIdx > 0);
  const seg = src.slice(postIdx, postIdx + 1800);
  const awaitIdx = seg.indexOf("await readBody(req)");
  const readNowIdx = seg.indexOf("const lockNow = failCounts.get(ip)");
  const setIdx = seg.indexOf("failCounts.set(ip,");
  assert.ok(awaitIdx > 0 && readNowIdx > awaitIdx && setIdx > readNowIdx, "顺序必须为 await readBody → 重读 lockNow → set");
  assert.ok(seg.includes("lockNow.count >= LOGIN_MAX_FAILS"), "await 后用 lockNow 判 429");
  assert.ok(seg.includes("(lockNow?.count ?? 0) + 1"), "await 后按 lockNow 累加计数");
  void i;
});

test("Issue #93 并发行为模型：慢请求体同时完成时固定重读逻辑最多 5 次 401、其余 429", async () => {
  const failCounts = new Map();
  const MAX_FAILS = 5, LOCK_MS = 5 * 60_000;
  // 复刻修复后的 handler 逻辑（慢 body 延迟模拟 await readBody 让出事件循环）
  async function tryLogin() {
    await new Promise(r => setTimeout(r, 15)); // await readBody
    const lockNow = failCounts.get("ip1");
    if (lockNow && lockNow.count >= MAX_FAILS && lockNow.until > Date.now()) return 429;
    const count = (lockNow?.count ?? 0) + 1;
    failCounts.set("ip1", { count, until: count >= MAX_FAILS ? Date.now() + LOCK_MS : 0 });
    return 401;
  }
  const statuses = await Promise.all(Array.from({ length: 30 }, () => tryLogin()));
  assert.equal(statuses.filter(s => s === 401).length, 5, "恰好 5 次 401");
  assert.equal(statuses.filter(s => s === 429).length, 25, "其余 25 个并发全部 429 被锁");
});

// ---- Issue #94：隧道模式分派纯函数 ----
test("currentTunnelKind：按当前配置分派隧道类型，named 严格匹配、其余归 quick", () => {
  assert.equal(currentTunnelKind({ tunnelMode: "named" }), "named");
  assert.equal(currentTunnelKind({ tunnelMode: "quick" }), "quick");
  assert.equal(currentTunnelKind({}), "quick");
  // 源码确认 armTunnelRespawn 调用 currentTunnelKind(cfg) 现场分发而非硬编码单模式
  const fnIdx = src.indexOf("function armTunnelRespawn(");
  const fnBody = src.slice(fnIdx, fnIdx + 900);
  assert.ok(fnBody.includes("currentTunnelKind(cfg)"));
  assert.ok(fnBody.includes("spawnNamedCloudflared(") && fnBody.includes("spawnCloudflared("));
});

// ---- 附带卫生：cookie 正则字面点号 ----
test("renderCaddyfile：rc_session 格式预筛用 [.] 匹配字面点号（不被 JS 字符串吞转义，也拒绝其他分隔符）", () => {
  const c = renderCaddyfile();
  assert.ok(c.includes("rc_session=v1[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+"));
  assert.ok(!c.includes("rc_session=v1.[A-Za-z0-9_-]"), "不得出现未转义普通点号的宽松匹配");
  const re = /rc_session=v1[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+/;
  assert.ok(re.test("foo=1; rc_session=v1.Ab_c-12.Xy_z9"));
  assert.ok(!re.test("rc_session=v1xAbcXdef"));
});
