// 故障策略单测（事故 2026-11-28 + 复审 P0/P1 回归）：
//   ① 隧道地址解析——失败日志里的 api.trycloudflare.com 不是隧道（打不开的根因）；
//   ② 失败原因翻译——遇 ERR 行不许抛（P0-1：抛错会打断重拉并带崩宿主）；
//   ③ 重拉退避 + 故障事件状态机——别再每 5 秒刷一条飞书（P0-3）；
//   ④ 孤儿进程识别——只按 argv 形状认，绝不误杀无关进程（P0-2）。
// 直接 import 构建产物 lib/index.mjs——与运行时同一份实现。
import test from "node:test";
import assert from "node:assert/strict";
import {
  extractTunnelUrl,
  isTunnelLabel,
  describeTunnelFailure,
  respawnDelayMs,
  findOwnedPids,
  incidentOnFailure,
  incidentOnRecovery,
  incidentOnHealthy,
  newIncidentState,
} from "../lib/index.mjs";

// ---------- ① 隧道地址解析 ----------

test("extractTunnelUrl：事故日志里的 api.trycloudflare.com 不是隧道地址", () => {
  // 事故原文（2026-11-28 23:12）：旧正则把它当成隧道地址推给了飞书
  const log = [
    "2026-11-28T15:12:49Z INF Thank you for trying Cloudflare Tunnel.",
    "2026-11-28T15:12:49Z INF Requesting new quick Tunnel on trycloudflare.com...",
    'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": read tcp 198.18.0.1:64427->198.18.0.130:443: read: connection reset by peer',
  ].join("\n");
  assert.equal(extractTunnelUrl(log), "");
});

test("extractTunnelUrl：真正的隧道地址照常抓得到（cloudflared 2026.8.2 真实格式）", () => {
  const log = [
    "2026-11-28T15:12:49Z INF Thank you for trying Cloudflare Tunnel.",
    "2026-11-28T15:12:52Z INF +-----------------------------------------------------------------+",
    "2026-11-28T15:12:52Z INF | Your quick Tunnel has been created! Visit it at (it may take some time to be reachable): |",
    "2026-11-28T15:12:52Z INF |  https://annual-motherboard-blogs-mortgage.trycloudflare.com      |",
    "2026-11-28T15:12:52Z INF +-----------------------------------------------------------------+",
  ].join("\n");
  assert.equal(extractTunnelUrl(log), "https://annual-motherboard-blogs-mortgage.trycloudflare.com");
});

test("extractTunnelUrl：失败行与成功行混在一起时只认成功行", () => {
  const log = [
    'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": connection reset by peer',
    "2026-11-28T15:12:52Z INF |  https://gifted-lemons-happen.trycloudflare.com  |",
  ].join("\n");
  assert.equal(extractTunnelUrl(log), "https://gifted-lemons-happen.trycloudflare.com");
});

test("extractTunnelUrl：地址行里带 error 字样也不能被整行丢掉（P1-5）", () => {
  // 旧实现按「这行含不含 error」整行跳过 → cloudflared 改文案就会永远抓不到地址
  const log = "2026-11-28T15:12:52Z INF error-free banner https://witty-frost-rice.trycloudflare.com";
  assert.equal(extractTunnelUrl(log), "https://witty-frost-rice.trycloudflare.com");
});

test("extractTunnelUrl：空日志 → 空串（不得回退到 api 端点）", () => {
  assert.equal(extractTunnelUrl(""), "");
  assert.equal(extractTunnelUrl("   \n  \n"), "");
});

test("isTunnelLabel：API 端点与普通词都不算隧道 ID", () => {
  assert.equal(isTunnelLabel("api"), false);
  assert.equal(isTunnelLabel("api-2"), false); // P2-10：api 前缀一律排除
  assert.equal(isTunnelLabel("www"), false);
  assert.equal(isTunnelLabel(""), false);
  assert.equal(isTunnelLabel("abc-def"), true);
  assert.equal(isTunnelLabel("abc123"), true);
});

// ---------- ② 失败原因翻译 ----------

test("describeTunnelFailure：连接被重置要能看出来（代理劫持的典型症状）", () => {
  const log = 'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": read tcp 198.18.0.1:64427->198.18.0.130:443: read: connection reset by peer';
  const reason = describeTunnelFailure(log);
  assert.match(reason, /连接被重置/);
  assert.match(reason, /connection reset by peer/);
});

test("describeTunnelFailure：遇 ERR 行不许抛（P0-1 回归）", () => {
  // cloudflared 被 SIGTERM 必写这两行；旧实现的正则分支没有捕获组 → m[1] undefined → .trim() 抛 TypeError
  const log = [
    "2026-11-28T16:03:41Z ERR Connection terminated connIndex=0",
    "2026-11-28T16:03:41Z ERR no more connections active and exiting",
  ].join("\n");
  assert.doesNotThrow(() => describeTunnelFailure(log));
  const reason = describeTunnelFailure(log);
  assert.equal(typeof reason, "string");
  assert.match(reason, /Connection terminated/);
});

test("describeTunnelFailure：任何输入都不许抛（诊断绝不能影响主链路）", () => {
  for (const input of ["", "   ", "ERR", "error", "failed to request quick Tunnel:", "\n\n", "\u0000"]) {
    assert.doesNotThrow(() => describeTunnelFailure(input));
  }
});

test("describeTunnelFailure：DNS 失败 / 超时 / 拒绝分别归类", () => {
  assert.match(describeTunnelFailure('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: lookup api.trycloudflare.com: no such host'), /DNS 解析失败/);
  assert.match(describeTunnelFailure("failed to request quick Tunnel: i/o timeout"), /连接超时/);
  assert.match(describeTunnelFailure("failed to request quick Tunnel: dial tcp 127.0.0.1:7897: connect: connection refused"), /连接被拒绝/);
});

test("describeTunnelFailure：日志里没有报错 → 空串（不编原因）", () => {
  assert.equal(describeTunnelFailure("INF Starting tunnel"), "");
  assert.equal(describeTunnelFailure(""), "");
});

// ---------- ③ 重拉退避 + 故障事件状态机 ----------

test("respawnDelayMs：指数退避并封顶 60s", () => {
  assert.equal(respawnDelayMs(0), 5_000);
  assert.equal(respawnDelayMs(1), 10_000);
  assert.equal(respawnDelayMs(2), 20_000);
  assert.equal(respawnDelayMs(3), 40_000);
  assert.equal(respawnDelayMs(4), 60_000);
  assert.equal(respawnDelayMs(20), 60_000);
  assert.equal(respawnDelayMs(-1), 5_000);
});

test("故障事件：同一次事件只推一条「已断开」", () => {
  const t0 = 1_000_000;
  const first = incidentOnFailure({ open: false, notified: false, recovered: false, lastFailureAt: 0 }, t0);
  assert.equal(first.notify, true, "第一次失败必须推");
  assert.equal(first.state.open, true);
  const second = incidentOnFailure(first.state, t0 + 5_000);
  assert.equal(second.notify, false, "同一事件内不再推");
  const third = incidentOnFailure(second.state, t0 + 10_000);
  assert.equal(third.notify, false);
});

test("故障事件：同一次持续故障只推一条「已断开」（节流，不是成对刷屏）", () => {
  const t0 = 1_000_000;
  const first = incidentOnFailure(newIncidentState(), t0);
  assert.equal(first.notify, true, "第一次失败必须推");
  const second = incidentOnFailure(first.state, t0 + 5_000);
  assert.equal(second.notify, false, "同一事件内持续故障不重复推");
  const third = incidentOnFailure(second.state, t0 + 20_000);
  assert.equal(third.notify, false, "节流期内不重复推");
  // 超过节流窗口后允许再提醒一次（主人需要知道「还没好」）
  const later = incidentOnFailure(third.state, t0 + 11 * 60_000);
  assert.equal(later.notify, true, "超过 10 分钟应再提醒一次");
});

test("故障事件：已报过「已恢复」之后又坏了，必须再推「已断开」（复审 A-P1-1）", () => {
  // 主人最后收到的卡片是「已恢复 + 链接」→ 若这时隧道又死却静默，
  // 主人的认知就停在「一切正常」，实际入口已经打不开。
  const t0 = 1_000_000;
  let st = incidentOnFailure(newIncidentState(), t0).state;
  const rec = incidentOnRecovery(st, t0 + 30_000);
  assert.equal(rec.notify, true, "第一次恢复要推");
  st = rec.state;
  const brokenAgain = incidentOnFailure(st, t0 + 40_000);
  assert.equal(brokenAgain.notify, true, "恢复之后又坏了，必须通知主人");
  // 但随后同一波抖动不再成对刷屏（节流窗口内）
  const again = incidentOnFailure(brokenAgain.state, t0 + 50_000);
  assert.equal(again.notify, false, "抖动不成对刷屏");
  const rec2 = incidentOnRecovery(again.state, t0 + 80_000);
  assert.equal(rec2.notify, false, "节流窗口内不重复报恢复");
});

test("故障事件：连续健康够久才关闭，关闭后闸门复位", () => {
  const t0 = 1_000_000;
  let s = incidentOnFailure(newIncidentState(), t0).state;
  const notYet = incidentOnHealthy(s, t0 + 9 * 60_000);
  assert.equal(notYet.closed, false, "健康不足 10 分钟不算关闭");
  assert.equal(notYet.state.open, true);
  const closed = incidentOnHealthy(s, t0 + 11 * 60_000);
  assert.equal(closed.closed, true);
  assert.equal(closed.state.open, false);
  assert.equal(closed.state.notified, false);
  // 关闭后新的失败又要能推
  const after = incidentOnFailure(closed.state, t0 + 11 * 60_000 + 1_000);
  assert.equal(after.notify, true, "新事件应能再推一条");
});

test("故障事件：没开过事件时健康检查不关闭任何东西", () => {
  const r = incidentOnHealthy(newIncidentState(), 9_999_999);
  assert.equal(r.closed, false);
});

// ---------- ④ 孤儿进程识别（严格 argv 形状） ----------

const OWNED = {
  caddyConfigPath: "/Users/rocky/.remote-control/run-plugin/Caddyfile",
  tunnelEntry: "http://127.0.0.1:4080",
};

test("findOwnedPids：认得本插件自己的 caddy 与 cloudflared", () => {
  const ps = [
    "  456 /Users/rocky/.remote-control/bin/caddy run --config /Users/rocky/.remote-control/run-plugin/Caddyfile",
    "  789 /Users/rocky/.remote-control/bin/cloudflared tunnel --url http://127.0.0.1:4080 --no-autoupdate --protocol http2",
    "  123 /usr/local/bin/node /Users/rocky/.npm-global/bin/dsh web",
    "  999 /usr/bin/some-other-daemon",
  ].join("\n");
  assert.deepEqual(findOwnedPids(ps, OWNED), [456, 789]);
});

test("findOwnedPids：命令行里带同一串 URL 的无关进程不得被选中（P0-2 回归）", () => {
  const ps = [
    "  998 /usr/bin/curl -s http://127.0.0.1:4080/rc-login",
    "  997 /bin/zsh -c grep http://127.0.0.1:4080 README.md",
    "  996 /usr/local/bin/node -e fetch('http://127.0.0.1:4080/state')",
  ].join("\n");
  assert.deepEqual(findOwnedPids(ps, OWNED), [], "绝不能误杀用户的 curl/grep/node");
});

test("findOwnedPids：路径相近但不相等 / tunnel 目标不同 → 不选", () => {
  const ps = [
    "  111 /usr/local/bin/caddy run --config /Users/rocky/.remote-control/run-plugin/Caddyfile.bak",
    "  222 /usr/local/bin/cloudflared tunnel --url http://127.0.0.1:14080 --no-autoupdate --protocol http2",
    "  333 /usr/local/bin/cloudflared tunnel --url http://127.0.0.1:4080 --protocol http2",
  ].join("\n");
  assert.deepEqual(findOwnedPids(ps, OWNED), [], "只认精确相等的 argv");
});

test("findOwnedPids：空输入 → 空数组", () => {
  assert.deepEqual(findOwnedPids("", OWNED), []);
  assert.deepEqual(findOwnedPids("garbage line without pid", OWNED), []);
});
