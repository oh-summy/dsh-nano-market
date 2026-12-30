// 隔离子进程行为测试 harness：真实 HTTP + 真实子进程 + 真实故障注入，打的是编译产物 lib/index.mjs。
// 只被 test/runtime-guards.test.mjs 以子进程拉起（RT_MODE 指定场景），本身不是测试文件。
// 安全护栏（吸取终审脚本未改 HOME 误杀线上进程的教训，全部硬校验，违规立即 exit 99）：
//   1. RT_HOME 必须位于 os.tmpdir() 下、绝不包含 .remote-control、绝不等于真实 homedir；
//   2. 改写 HOME 后强制断言 os.homedir() 已切换；
//   3. 端口必须在 20000~60000 且绝不等于 3080/4080/9091/9092；
//   4. 不 kill 任何非本临时目录内假脚本自报 pid 的进程。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MODE = String(process.env.RT_MODE || "");
const home = path.resolve(String(process.env.RT_HOME || ""));
const GATE_PORT = Number(process.env.RT_GATE_PORT);
const LOGIN_PORT = Number(process.env.RT_LOGIN_PORT);
const FEISHU_PORT = Number(process.env.RT_FEISHU_PORT);
const REAL_TMP = path.resolve(os.tmpdir());
const REAL_HOME = os.homedir();
if (!home.startsWith(REAL_TMP + path.sep) || home === REAL_HOME || home.includes(".remote-control") || !MODE) {
  console.error("UNSAFE_HOME_GUARD_ABORT " + home);
  process.exit(99);
}
process.env.HOME = home;
process.env.USERPROFILE = home;
if (os.homedir() !== home) { console.error("HOMEDIR_NOT_ISOLATED_ABORT " + os.homedir()); process.exit(99); }
for (const p of [GATE_PORT, LOGIN_PORT, FEISHU_PORT]) {
  if (!Number.isInteger(p) || p < 20000 || p > 60000 || [3080, 4080, 9091, 9092].includes(p)) {
    console.error("UNSAFE_PORT_GUARD_ABORT " + p);
    process.exit(99);
  }
}

const RUN_DIR = path.join(home, ".remote-control", "run-plugin");
const BIN_DIR = path.join(home, ".remote-control", "bin");
if (!RUN_DIR.startsWith(home + path.sep)) process.exit(99);
fs.mkdirSync(RUN_DIR, { recursive: true });
fs.mkdirSync(BIN_DIR, { recursive: true });

const crashes = [];
const rejections = [];
process.on("uncaughtException", (e) => { crashes.push(String((e && e.stack) || e)); });
process.on("unhandledRejection", (e) => { rejections.push(String((e && e.stack) || e)); });
setTimeout(() => { console.error("RT_HARNESS_TIMEOUT mode=" + MODE + " crashes=" + crashes.length); process.exit(3); }, 55000).unref();

const fakeFeishu = http.createServer((_q, r) => { r.writeHead(200, { "Content-Type": "application/json" }); r.end(JSON.stringify({ code: 0 })); });
await new Promise((r) => fakeFeishu.listen(FEISHU_PORT, "127.0.0.1", r));

const pkgDir = path.resolve(here, "..", "..");
try { fs.symlinkSync(path.join(pkgDir, "node_modules"), path.join(RUN_DIR, "node_modules"), "dir"); } catch { /* 已存在 */ }

function writeScript(name, body) {
  const file = path.join(BIN_DIR, name);
  fs.writeFileSync(file, "#!" + process.execPath + "\n" + body);
  fs.chmodSync(file, 0o755);
}

const CF_URL_LINE = "2026-12-30T00:00:00Z INF |  https://rt-behavior-" + MODE + ".trycloudflare.com  |";
writeScript("caddy",
  'process.on("uncaughtException", (e) => { try { require("node:fs").appendFileSync(process.env.HOME + "/caddy-crash.log", String((e && e.stack) || e)); } catch {} process.exit(1); });\n' +
  '// CommonJS：无扩展名脚本按 CJS 解析（无 package.json type=module）\n' +
  'const http = require("node:http");\n' +
  'const fs = require("node:fs");\n' +
  'fs.appendFileSync(process.env.HOME + "/caddy-spawns.log", process.pid + "\\n");\n' +
  'http.createServer((q, r) => { r.writeHead(200); r.end("ok"); }).listen(' + GATE_PORT + ', "127.0.0.1");\n' +
  'setInterval(() => {}, 5000);\n');

const CF_STAY =
  'const fs = require("node:fs");\n' +
  'fs.appendFileSync(process.env.HOME + "/cf-spawns.log", process.pid + " " + process.argv.slice(2).join(" ") + "\\n");\n' +
  'process.stderr.write(' + JSON.stringify(CF_URL_LINE) + ' + "\\n");\n' +
  'setInterval(() => {}, 5000);\n';
const CF_DIE =
  'const fs = require("node:fs");\n' +
  'fs.appendFileSync(process.env.HOME + "/cf-spawns.log", process.pid + " " + process.argv.slice(2).join(" ") + "\\n");\n' +
  'process.stderr.write("failed to request quick Tunnel: connection reset by peer\\n");\n' +
  'process.exit(1);\n';

// 端口隔离的插件副本：只替换常量声明（与 storm-harness 同机制），不改任何业务逻辑
const pluginLib = process.env.RT_LIB ? path.resolve(process.env.RT_LIB) : path.join(pkgDir, "lib", "index.mjs");
let codeText = fs.readFileSync(pluginLib, "utf8");
function repConst(regexes, value, label) {
  for (const re of regexes) {
    if (re.test(codeText)) { codeText = codeText.replace(re, value); return; }
  }
  throw new Error("PATCH_MISS " + label);
}
repConst([/const GATE_PORT = [^;]+;/g], "const GATE_PORT = " + GATE_PORT + ";", "GATE_PORT");
repConst([/const LOGIN_PORT = [^;]+;/g], "const LOGIN_PORT = " + LOGIN_PORT + ";", "LOGIN_PORT");
repConst([/const UPSTREAM_HOST = "[^"]*";/g, /const UPSTREAM_HOST = '[^']*';/g], 'const UPSTREAM_HOST = "127.0.0.1:1";', "UPSTREAM_HOST");
repConst([/const UPSTREAM = "[^"]*";/g, /const UPSTREAM = '[^']*';/g], 'const UPSTREAM = "http://127.0.0.1:1";', "UPSTREAM");
repConst([/const FEISHU_BASE = "[^"]*";/g, /const FEISHU_BASE = '[^']*';/g], 'const FEISHU_BASE = "http://127.0.0.1:' + FEISHU_PORT + '";', "FEISHU_BASE");
if (MODE === "guards") repConst([/const URL_POLL_MS = [^;]+;/g], "const URL_POLL_MS = 200;", "URL_POLL_MS");

const PLUGIN_COPY = path.join(RUN_DIR, "plugin-under-test.mjs");
fs.writeFileSync(PLUGIN_COPY, codeText);

const settings = {
  enabled: false, autoStart: false, autoRestart: true, tunnelMode: "quick",
  tunnelHostname: "", tunnelName: "rt-test", notifyChannel: "off",
  notifyAppId: "", notifyOpenId: "", notifyChatId: "", notifyChatName: "", sessionDays: 7, alias: "rt",
};
if (MODE === "mode-switch" || MODE === "self-reap") settings.enabled = true;
fs.writeFileSync(path.join(RUN_DIR, "settings.json"), JSON.stringify(settings, null, 2));

const secrets = new Map();
let disposer = null;
const ctx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  credentials: {
    resolve: async (ref) => (secrets.has(ref) ? { value: secrets.get(ref) } : null),
    set: async (ref, value) => { secrets.set(ref, value); },
  },
  effect: (fn) => { disposer = fn(); return disposer; },
};

function request(method, pathname, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? "" : JSON.stringify(body);
    const r = http.request({
      host: "127.0.0.1", port: LOGIN_PORT, path: pathname, method, agent: false,
      headers: {
        "Content-Type": "application/json",
        ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
      },
      timeout: 35000,
    }, (res) => {
      let text = "";
      res.on("data", (c) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode || 0, text }));
    });
    r.on("timeout", () => r.destroy(new Error("req timeout")));
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitPortOpen(port, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const ok = await new Promise((resolve) => {
      const s = net.createConnection({ host: "127.0.0.1", port });
      s.once("connect", () => { s.destroy(); resolve(true); });
      s.once("error", () => { s.destroy(); resolve(false); });
      s.setTimeout(400, () => { s.destroy(); resolve(false); });
    });
    if (ok) return true;
    await sleep(100);
  }
  return false;
}
function readLines(file) {
  try { return fs.readFileSync(file, "utf8").split("\n").filter(Boolean); } catch { return []; }
}
function readEvents() {
  try { return JSON.parse(fs.readFileSync(path.join(RUN_DIR, "events.json"), "utf8")); } catch { return []; }
}
function isAlive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

// 慢请求体并发登录（复刻 #93 攻击面）：先发 headers + 前半 body，统一停顿后同时补完后半
function slowLoginBatch(n, bodyStr) {
  return new Promise((resolve) => {
    const buf = Buffer.from(bodyStr, "utf8");
    const half = Math.floor(buf.length / 2);
    const results = new Array(n).fill(0);
    let done = 0;
    const sockets = [];
    for (let i = 0; i < n; i++) {
      const s = net.createConnection({ host: "127.0.0.1", port: LOGIN_PORT });
      sockets.push(s);
      let resp = "";
      const finish = (status) => {
        if (results[i] !== 0) return;
        results[i] = status;
        try { s.destroy(); } catch {}
        done++;
        if (done === n) resolve(results);
      };
      s.on("connect", () => {
        s.write("POST /rc-login HTTP/1.1\r\nHost: 127.0.0.1:" + LOGIN_PORT + "\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: " + buf.length + "\r\nConnection: close\r\n\r\n");
        s.write(buf.subarray(0, half));
      });
      s.on("data", (chunk) => {
        resp += chunk.toString("latin1");
        const m = /^HTTP\/1\.[01] (\d{3})/.exec(resp);
        if (m) finish(Number(m[1]));
      });
      s.on("error", () => finish(-1));
      s.on("close", () => finish(-1));
    }
    setTimeout(() => { for (const s of sockets) { try { s.write(buf.subarray(half)); } catch {} } }, 700);
    setTimeout(() => { for (const s of sockets) { try { s.destroy(); } catch {} } }, 8000).unref();
  });
}

let summary = { mode: MODE };
try {
  const { apply } = await import(pathToFileURL(PLUGIN_COPY).href);
  apply(ctx, {});
  if (!(await waitPortOpen(LOGIN_PORT, 10000))) throw new Error("login server did not listen");
  await sleep(300);

  if (MODE === "guards") {
    // Phase 1（#91）：环境里没有任何 cloudflared → /rc-api/cf-login 必须 400 且宿主不崩
    process.env.PATH = BIN_DIR;
    const cf = await request("POST", "/rc-api/cf-login", {});
    summary.cfLoginStatus = cf.status;
    await sleep(1200);
    summary.aliveAfterCfLogin = isAlive(process.pid);
    // Phase 2（#90）：url 写入目标预置为目录 → 每次轮询写盘必抛 EISDIR；进程必须扛住
    writeScript("cloudflared", CF_STAY);
    fs.mkdirSync(path.join(RUN_DIR, "url"), { recursive: true });
    const tg = await request("POST", "/rc-api/toggle", { enabled: true });
    summary.toggleStatus = tg.status;
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      const st = await request("GET", "/rc-api/state");
      if (st.status === 200 && (JSON.parse(st.text || "{}").url || "").includes("trycloudflare")) break;
      await sleep(150);
    }
    await sleep(900); // 再经历多个 200ms 轮询周期（多次 EISDIR 写入尝试）
    const st = await request("GET", "/rc-api/state");
    summary.stateStatus = st.status;
    const parsed = JSON.parse(st.text || "{}");
    summary.stateRunning = parsed.running === true;
    summary.urlCaptured = Boolean(parsed.url);
    summary.aliveAfterUrlFail = isAlive(process.pid);
  } else if (MODE === "slow-login") {
    const results = await slowLoginBatch(30, "password=wrong&");
    summary.c401 = results.filter((s) => s === 401).length;
    summary.c429 = results.filter((s) => s === 429).length;
  } else if (MODE === "mode-switch") {
    process.env.PATH = BIN_DIR;
    writeScript("cloudflared", CF_DIE);
    const tg = await request("POST", "/rc-api/toggle", { enabled: true });
    summary.toggleStatus = tg.status;
    const armDeadline = Date.now() + 8000;
    while (Date.now() < armDeadline) {
      if (JSON.stringify(readEvents()).includes("后自动重拉")) break;
      await sleep(100);
    }
    await sleep(400); // 仍在 5s 退避窗口内切换模式
    const cfgResp = await request("POST", "/rc-api/config", { tunnelMode: "named" });
    summary.configStatus = cfgResp.status;
    const settleDeadline = Date.now() + 7000; // 越过原 5s 退避到期点
    while (Date.now() < settleDeadline) await sleep(200);
    summary.cfSpawns = readLines(path.join(home, "cf-spawns.log")).length;
    const st = await request("GET", "/rc-api/state");
    summary.tunnelModeApi = (() => { try { return JSON.parse(st.text || "{}").tunnelMode; } catch { return "?"; } })();
    summary.settingsTunnelMode = JSON.parse(fs.readFileSync(path.join(RUN_DIR, "settings.json"), "utf8")).tunnelMode;
    summary.events = readEvents().map((e) => String((e.type || "") + ":" + (e.detail || "")).slice(0, 80));
  } else if (MODE === "self-reap") {
    process.env.PATH = BIN_DIR;
    writeScript("cloudflared", CF_STAY);
    const tg = await request("POST", "/rc-api/toggle", { enabled: true });
    summary.toggleStatus = tg.status;
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (fs.existsSync(path.join(RUN_DIR, "url"))) break;
      await sleep(150);
    }
    summary.urlFileWritten = fs.existsSync(path.join(RUN_DIR, "url"));
    const cfPid = Number(fs.readFileSync(path.join(RUN_DIR, "cloudflared.pid"), "utf8").trim());
    summary.cfPidFromFile = cfPid;
    process.kill(cfPid, "SIGKILL"); // 模拟隧道网络抖动死亡
    await sleep(250);
    const tg2 = await request("POST", "/rc-api/toggle", { enabled: true }); // 幂等重启；旧代码在此误回收本代 caddy
    summary.toggle2Status = tg2.status;
    await sleep(6500); // 越过 5s 重拉窗口，断言无重复拉起
    summary.caddySpawns = readLines(path.join(home, "caddy-spawns.log")).length;
    summary.cfSpawns = readLines(path.join(home, "cf-spawns.log")).length;
    const evText = JSON.stringify(readEvents());
    summary.reapedOwnCaddy = evText.includes("reaped orphan caddy");
    summary.caddyDownEvent = evText.includes("密码门（caddy）退出");
    const st = await request("GET", "/rc-api/state");
    const parsed = JSON.parse(st.text || "{}");
    summary.stateRunning = parsed.running === true;
    summary.statePhase = parsed.phase;
    summary.url = parsed.url || "";
  }
} catch (e) {
  summary.error = String((e && e.stack) || e);
}
summary.crashes = crashes;
summary.rejections = rejections;
summary.alive = isAlive(process.pid);
try { if (disposer) disposer(); } catch { /* best effort */ }
console.log("RT_RESULT:" + JSON.stringify(summary));
process.exit(0);
