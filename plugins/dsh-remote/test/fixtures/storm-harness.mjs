// 故障场景隔离验证（子进程）：用假的 cloudflared / caddy 复刻事故场景，
// 统计插件往飞书推了几条消息、卡片长什么样。
// 由 test/notify-storm.test.mjs 以子进程方式拉起。
//
// 隔离要点（复审 P1-1：原版会跟真机插件抢端口、还互杀进程）：
//   ① 端口改掉——把插件副本里的 GATE_PORT / LOGIN_PORT / TUNNEL_ENTRY 换成测试专用端口，
//      免得跟本机正在跑的 DSH 抢 4080/9091；
//   ② TUNNEL_ENTRY 也一起换——假二进制的命令行里带的是测试端口；
//      另外假二进制是 shell 脚本（argv[0] 是 /bin/sh，不是 caddy/cloudflared），
//      真机插件的「按 argv 形状认孤儿」本来也认不出它们 —— 双重保险，互不影响；
//   ③ HOME 指向临时目录——运行态（settings/events/logs）全在临时目录里。
//   ④ 稳定窗口缩短（STABILITY_MS）——抖动场景不必等 30s。
//
// 模式（STORM_MODE）：
//   tunnel     隧道请求被代理重置 → 进程立刻退出（事故原样）
//   gate       密码门反复退出
//   flap       隧道先「起来」再死（抖动，活 2s < 稳定窗口）——验「不推假恢复、不显示死链」
//   watchdog   交替「失败 / 成功活 4s 再死」——验「事件关闭后新故障还能再推」（无 cycle 模式）
//   stopstart  失败 → stop → start → 再失败——验「stop 之后还能再推一条」
//   recover    失败 → 成功并保持 → 验「已恢复」带最新地址与密码
//   nourl      进程活着但 45s 拿不到地址——验超时文案
//   reload     同一宿主 apply 两次——验代际隔离（旧 disposer 不杀新一代）
//   booted-ok  启动即成功常驻——验「DSH 已启动」蓝卡
//   shutdown / shutdown-disposer——验宿主级灰卡（CLI 路径去重 / disposer 兜底）
//   crash      隧道起来后 SIGKILL 自己——验宿主看门狗收尾（配 crash-pids.json）
//   auth       验 /rc-auth：上游在 → 200；上游挂 → 503（不跳登录页）
//   orphan     密码门忽略 SIGTERM → disposer 必须 SIGKILL 收掉（不留占端口的孤儿）
// 另外 STORM_EXPECT（正则）：命中某张卡片就收工——比死等事件更快更稳
import { mkdirSync, writeFileSync, chmodSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, "..", "..");
const HOME = process.env.STORM_HOME;
const PLUGIN_SRC = join(pkgDir, "lib", "index.mjs");
const MAX_MS = Number(process.env.STORM_MAX_MS || 30000); // 兜底超时
const MIN_EVENTS = Number(process.env.STORM_MIN_EVENTS || 2); // 攒够几条「重拉」事件就收工
const MODE = process.env.STORM_MODE || "tunnel";

// 测试专用端口（与真机 4080/9091 错开）
const TEST_GATE_PORT = 14081;
const TEST_LOGIN_PORT = 19091;
const TEST_STABILITY_MS = 3000; // 稳定窗口缩短，抖动场景不用等 30s
const TEST_FEISHU_PORT = 24100; // 假飞书端口（插件副本的 FEISHU_BASE 会指向它）
const TEST_UPSTREAM_PORT = 23081; // 假上游端口（不能让用例去戳真机的 3080）

const RUN_DIR = join(HOME, ".remote-control", "run-plugin");
const BIN_DIR = join(HOME, ".remote-control", "bin");
mkdirSync(BIN_DIR, { recursive: true });
mkdirSync(RUN_DIR, { recursive: true });

// ---- 插件副本：改端口与稳定窗口，确保与真机完全隔离 ----
const source = readFileSync(PLUGIN_SRC, "utf8");
// 用正则而不是字面量：构建产物里数字字面量会被压成 3e4 这种写法（字面量匹配太脆）
// 注意：TUNNEL_ENTRY 现在由 GATE_PORT 派生，所以只改 GATE_PORT 就够；
// UPSTREAM（DSH web 的 3080）也必须改掉 —— 否则用例一旦碰 /rc-auth 或 /rc-api/state，
// 就会去戳真机上正在跑的 DSH，测试结果随「真机在不在跑」漂移（复审 C-2.2）。
// 每项给「候选正则」列表：产物写法变了（字面量 ↔ 模板）也能命中；
// 全部候选都不命中才 abort —— 不能因为某一种写法不存在就卡死。
const patches = [
  [[/const FEISHU_BASE = "[^"]*";/g], `const FEISHU_BASE = "http://127.0.0.1:${TEST_FEISHU_PORT}";`],
  [[/const GATE_PORT = [^;]+;/g], `const GATE_PORT = ${TEST_GATE_PORT};`],
  [[/const LOGIN_PORT = [^;]+;/g], `const LOGIN_PORT = ${TEST_LOGIN_PORT};`],
  [[/const UPSTREAM_HOST = "[^"]*";/g], `const UPSTREAM_HOST = "127.0.0.1:${TEST_UPSTREAM_PORT}";`],
  [[/const UPSTREAM = "[^"]*";/g], `const UPSTREAM = "http://127.0.0.1:${TEST_UPSTREAM_PORT}";`],
  [[/\$\{GATE_PORT\} \{/g, /^:\d+ \{/gm], `:${TEST_GATE_PORT} {`],
  [[/const STABILITY_MS = [^;]+;/g], `const STABILITY_MS = ${TEST_STABILITY_MS};`],
];
// cycle 模式要验证「事件关闭后新故障还能再推」——默认 10 分钟的关闭窗口等不起，
// 只在这个模式下缩短它（其余模式保持生产值，否则会改变被测语义）
if (MODE === "nourl") {
  // 45s 超时太长，测试里缩短
  patches.push([[/const URL_TIMEOUT_MS = [^;]+;/], "const URL_TIMEOUT_MS = 3_000;"]);
}
if (MODE === "watchdog") {
  patches.push([[/const INCIDENT_CLOSE_MS = [^;]+;/], "const INCIDENT_CLOSE_MS = 2_000;"]);
  patches.push([[/const INCIDENT_WATCHDOG_MS = [^;]+;/], "const INCIDENT_WATCHDOG_MS = 300;"]);
}
let patched = source;
for (const [res, to] of patches) {
  let hit = false;
  for (const re of res) {
    if (!re.test(patched)) continue;
    patched = patched.replace(re, to);
    hit = true;
    break;
  }
  if (!hit) {
    console.error("HARNESS_ABORT: 构建产物里找不到待替换片段：" + res.join(" 或 "));
    process.exit(2);
  }
}
// 替换后逐个核对关键常量（数字子串会误伤，所以精确匹配声明）
const expected = [
  [`const FEISHU_BASE = "http://127.0.0.1:${TEST_FEISHU_PORT}";`, "FEISHU_BASE"],
  [`const GATE_PORT = ${TEST_GATE_PORT};`, "GATE_PORT"],
  [`const LOGIN_PORT = ${TEST_LOGIN_PORT};`, "LOGIN_PORT"],
  [`const UPSTREAM_HOST = "127.0.0.1:${TEST_UPSTREAM_PORT}";`, "UPSTREAM_HOST"],
];
for (const [needle, name] of expected) {
  if (!patched.includes(needle)) {
    console.error(`HARNESS_ABORT: ${name} 没被换成测试值（产物里找不到 ${needle}）`);
    process.exit(2);
  }
}
const PLUGIN_COPY = join(RUN_DIR, "plugin-under-test.mjs");
writeFileSync(PLUGIN_COPY, patched);
// 插件副本放在临时 HOME 里 → node 解析不到 zod / dsh-credentials。
// 把插件自己的 node_modules 软链过去即可（临时目录随测试一起删）。
try { symlinkSync(join(pkgDir, "node_modules"), join(RUN_DIR, "node_modules"), "dir"); } catch { /* 已存在 */ }

// ---- 假二进制 ----
const FAKE_TUNNEL_URL = "https://flap-test-tunnel.trycloudflare.com";
const cloudflaredScript = {
  // 事故原样：请求隧道被代理重置 → 立刻退出
  tunnel: `#!/bin/sh
echo "2026-11-28T15:12:49Z INF Requesting new quick Tunnel on trycloudflare.com..." >&2
echo 'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": read tcp 198.18.0.1:64427->198.18.0.130:443: read: connection reset by peer' >&2
exit 1
`,
  // 抖动：先「建好隧道」（带一个合法地址），2s 后死 —— 比稳定窗口短
  flap: `#!/bin/sh
echo "2026-11-28T15:12:52Z INF | Your quick Tunnel has been created! Visit it at: |" >&2
echo "2026-11-28T15:12:52Z INF |  ${FAKE_TUNNEL_URL}  |" >&2
sleep 2
exit 1
`,
  gate: "#!/bin/sh\nexec sleep 600\n",
  // booted-ok：DSH 启动后隧道一次成功且常驻（验「DSH 已启动」蓝色卡片）
  "booted-ok": `#!/bin/sh
echo "2026-11-28T15:12:52Z INF | Your quick Tunnel has been created! Visit it at: |" >&2
echo "2026-11-28T15:12:52Z INF |  ${FAKE_TUNNEL_URL}  |" >&2
exec sleep 600
`,
  reload: "#!/bin/sh\nexec sleep 600\n",
  // nourl：进程活着但永远不打印地址（cloudflared 挂住的形态）→ 45s 超时路径
  nourl: "#!/bin/sh\nexec sleep 600\n",
  // recover：第一次失败，之后建好隧道并保持（验「已恢复 + 地址 + 密码」）
  recover: `#!/bin/sh
C="$HOME/.fake-count"
n=$(cat "$C" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$C"
if [ "$n" -eq 1 ]; then
  echo 'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": connection reset by peer' >&2
  exit 1
fi
echo "2026-11-28T15:12:52Z INF | Your quick Tunnel has been created! Visit it at: |" >&2
echo "2026-11-28T15:12:52Z INF |  ${FAKE_TUNNEL_URL}  |" >&2
exec sleep 600
`,
  // crash：隧道起来后把 pids 写盘，然后 SIGKILL 自己——宿主暴毙，看门狗应收掉两个子进程。
  // （本 harness 进程自行 process.kill(process.pid, "SIGKILL")；集成测试读 crash-pids.json 断言收尾）
  crash: `#!/bin/sh
echo "2026-11-28T15:12:52Z INF | Your quick Tunnel has been created! Visit it at: |" >&2
echo "2026-11-28T15:12:52Z INF |  ${FAKE_TUNNEL_URL}  |" >&2
exec sleep 600
`,
  // watchdog：交替「失败 / 成功活 4s 再死」——造出 故障→健康→故障 的序列。
  // 事件巡检器（incident watchdog）必须在跑，否则事件永不关闭 →
  // 第二次故障会被当成「同一事件里的又一次失败」而静默（复审 P0-2 的本质）。
  watchdog: `#!/bin/sh
C="$HOME/.fake-count"
n=$(cat "$C" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$C"
if [ $((n % 2)) -eq 1 ]; then
  echo 'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": connection reset by peer' >&2
  exit 1
fi
echo "2026-11-28T15:12:52Z INF | Your quick Tunnel has been created! Visit it at: |" >&2
echo "2026-11-28T15:12:52Z INF |  https://watchdog-tunnel-$n.trycloudflare.com  |" >&2
sleep 4
exit 1
`,
};
writeFileSync(join(BIN_DIR, "cloudflared"), cloudflaredScript[MODE] || cloudflaredScript.tunnel);
chmodSync(join(BIN_DIR, "cloudflared"), 0o755);

// orphan 模式：假密码门**忽略 SIGTERM** —— 只有升级到 SIGKILL 才收得掉
// Issue #33：正常模式下的假密码门真实监听 TEST_GATE_PORT（就绪检查点 waitForGateListening 据此判定就绪），
// 同时保持 shell 包装 pid 稳定并在收到 TERM 时连带收掉监听子进程。
const LISTEN_GATE_SH = "#!/bin/sh\nnode -e 'require(\"node:http\").createServer((q,r)=>{r.writeHead(200);r.end(\"ok\")}).listen(" + TEST_GATE_PORT + ",\"127.0.0.1\")' &\nCPID=$!\ntrap 'kill $CPID 2>/dev/null; exit 0' TERM INT\nwait $CPID\n";
const caddyScript = {
  gate: "#!/bin/sh\nexit 1\n",
  orphan: "#!/bin/sh\ntrap '' TERM\nexec sleep 600\n",
  default: LISTEN_GATE_SH,
};
writeFileSync(join(BIN_DIR, "caddy"), caddyScript[MODE] || caddyScript.default);
chmodSync(join(BIN_DIR, "caddy"), 0o755);

// ---- 运行时设置：与真机一致（autoStart=true 才会自动拉隧道） ----
// shutdown* 模式例外：autoStart=false（只验宿主级消息，不掺隧道事件）
writeFileSync(join(RUN_DIR, "settings.json"), JSON.stringify({
  enabled: true, autoStart: true, autoRestart: true,
  notifyChannel: "dm", notifyAppId: "cli_test", notifyOpenId: "ou_test",
  notifyChatId: "", notifyChatName: "", sessionDays: 7, alias: "测试机",
}, null, 2));

// ---- 假飞书：本地 HTTP 服务器 ----
// 插件出网走直连（node:http/https, agent:false），不经过 global fetch —— 拦截方式改为
// 把插件副本里的 FEISHU_BASE 打补丁指向本地假服务器（端口隔离机制与 GATE/LOGIN 一致）。
// 假服务器随 harness 进程退出自动关闭（所有路径都 process.exit）。
const httpMod = await import("node:http");
// 毒化 fetch：直连改造后的插件应当完全不碰 globalThis.fetch（DSH 宿主的进程级 dispatcher
// 正是从这里劫持的）。谁回归 fetch，谁在 harness 下立刻全红（复审 P2-5）。
const harnessFetch = globalThis.fetch;
delete globalThis.fetch;
let sent = 0;
const titles = [];
const failFirst = Number(process.env.STORM_FAIL_FIRST || 0);
const fakeFeishu = httpMod.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    if (req.url.includes("tenant_access_token")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ tenant_access_token: "t", code: 0 }));
      return;
    }
    if (req.url.includes("/im/v1/messages")) {
      sent++;
      if (failFirst > 0 && sent <= failFirst) {
        // 模拟网络层失败：直接断开连接（走直连路径的 error 分支）
        res.destroy();
        return;
      }
      try {
        const card = JSON.parse(JSON.parse(body).content);
        const lines = (card.elements || []).map((e) => e.text && e.text.content).filter(Boolean);
        titles.push(card.header.title.content + " || " + lines.join(" / "));
      } catch { titles.push("?"); }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0 }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ code: 0, data: { items: [] } }));
  });
});
await new Promise((r) => fakeFeishu.listen(TEST_FEISHU_PORT, "127.0.0.1", r));

const { apply } = await import(PLUGIN_COPY);
const secrets = new Map([["DSH_REMOTE_APP_SECRET", "secret"]]);
let disposer = null;
const disposers = []; // 每一代 fiber 的 disposer（reload 模式要分别调用）
const ctx = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  credentials: {
    resolve: async (ref) => (secrets.has(ref) ? { value: secrets.get(ref) } : null),
    set: async (ref, value) => { secrets.set(ref, value); },
  },
  effect: (fn) => { disposer = fn(); disposers.push(disposer); },
};

apply(ctx, {});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isAlive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
const readEvents = () => {
  try { return JSON.parse(readFileSync(join(RUN_DIR, "events.json"), "utf8")); } catch { return []; }
};
const countRetries = () => readEvents().filter((e) => /退出，\d+s 后自动重拉/.test(e.detail)).length;
const toggle = async () => {
  try {
    const r = await harnessFetch(`http://127.0.0.1:${TEST_LOGIN_PORT}/rc-api/toggle`, { method: "POST" });
    return r.status;
  } catch { return 0; }
};

let finished = false;
function finish(extra = {}) {
  if (finished) return;
  finished = true;
  clearInterval(poll);
  clearTimeout(hardStop);
  let urlFile = "";
  try { urlFile = readFileSync(join(RUN_DIR, "url"), "utf8").trim(); } catch { /* 没有 */ }
  const pids = {};
  for (const f of ["caddy.pid", "cloudflared.pid"]) {
    try { pids[f] = readFileSync(join(RUN_DIR, f), "utf8").trim(); } catch { pids[f] = ""; }
  }
  console.log(JSON.stringify({ notifications: sent, titles, urlFile, events: readEvents(), pids, ...extra }));
  try { if (disposer) disposer(); } catch { /* ignore */ }
  // 给子进程一点时间收尾（disposer 里 killChild 会同步等一会儿）
  setTimeout(() => { try { rmSync(PLUGIN_COPY, { force: true }); } catch { /* ignore */ } process.exit(0); }, 300);
}

// 事件驱动：攒够 N 条「N s 后自动重拉」就收工（比死等固定窗口稳，慢机器也不会假红）；
// STORM_EXPECT 指定的卡片出现时也收工（比等事件更精确）
const EXPECT = process.env.STORM_EXPECT ? new RegExp(process.env.STORM_EXPECT)
  : (MODE === "nourl" ? /已断开/ : null);
let manual = false; // 手动收工的模式（auth/orphan/reload）自己管生命周期
const poll = setInterval(() => {
  if (manual) return;
  // 给了 EXPECT 就只等 EXPECT：投递重试要十几秒，不能被「重拉事件够了」提前收工
  if (EXPECT) { if (titles.some((t) => EXPECT.test(t))) finish(); return; }
  if (countRetries() >= MIN_EVENTS) finish();
}, 250);
const hardStop = setTimeout(finish, MAX_MS);

// shutdown 模式：验「DSH 本体已停止」消息矩阵（灰色、无链接无密码、CLI/disposer 去重）
if (MODE === "shutdown" || MODE === "shutdown-disposer") {
  manual = true;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  if (MODE === "shutdown") {
    // CLI 路径（完整还原真实停机序列）：remote 在跑（蓝卡已发）→ POST shutdown-notify（灰卡）
    // → disposer 必须被去重（否则会再发一条灰卡）。去重逻辑在这里被真实行使（复审 P1-2）。
    await sleep(1200); // 等管理面 listen（否则 POST 输给 boot 竞态）
    const t0 = Date.now();
    while (Date.now() - t0 < 10000) {
      try { if (readFileSync(join(RUN_DIR, "url"), "utf8").includes("trycloudflare")) break; } catch { /* 未捕获 */ }
      await sleep(300);
    }
    await sleep(1500); // 等蓝卡落进假飞书
    const r = await harnessFetch(`http://127.0.0.1:${TEST_LOGIN_PORT}/rc-api/shutdown-notify`, { method: "POST" }).catch((e) => ({ status: -1, msg: String(e.message) }));
    await sleep(1200); // 等直连请求落进假飞书
    try { if (disposer) disposer(); } catch { /* ignore */ }
    await sleep(1200);
    console.log(JSON.stringify({ notifications: sent, titles, apiStatus: r.status }));
  } else {
    // 非 CLI 路径（Ctrl-C / launchctl bootout）：remote 在跑时直接 disposer 兜底 —— 恰好 1 条灰卡。
    // remote 从未在跑时不发（口径：重载/没开过没有「关闭」可言，复审 P1-1/P2-5），
    // 所以这里先等 caddy 起来（在 URL 轮询首次捕获之前 disposer，蓝卡不会出现）。
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      try { if (readFileSync(join(RUN_DIR, "caddy.pid"), "utf8").trim()) break; } catch { /* 未起 */ }
      await sleep(200);
    }
    try { if (disposer) disposer(); } catch { /* ignore */ }
    await sleep(1500);
    console.log(JSON.stringify({ notifications: sent, titles }));
  }
  try { fakeFeishu.close(); } catch { /* ignore */ }
  process.exit(0);
}

// crash 模式：等隧道起来 → 写 pids 文件 → SIGKILL 自己（宿主暴毙，无 disposer）
if (MODE === "crash") {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  let caddyPid = "", cfPid = "", watchdogPid = "";
  while (Date.now() - t0 < 10000) {
    try { caddyPid = readFileSync(join(RUN_DIR, "caddy.pid"), "utf8").trim(); } catch { caddyPid = ""; }
    try { cfPid = readFileSync(join(RUN_DIR, "cloudflared.pid"), "utf8").trim(); } catch { cfPid = ""; }
    try { watchdogPid = readFileSync(join(RUN_DIR, "watchdog.pid"), "utf8").trim(); } catch { watchdogPid = ""; }
    if (caddyPid && cfPid && watchdogPid) break;
    await sleep(200);
  }
  writeFileSync(join(RUN_DIR, "crash-pids.json"), JSON.stringify({
    host: process.pid, caddy: caddyPid, cloudflared: cfPid, watchdog: watchdogPid,
    caddyScript: join(BIN_DIR, "caddy"), cloudflaredScript: join(BIN_DIR, "cloudflared"),
  }));
  process.kill(process.pid, "SIGKILL");
}

// auth 模式：验 /rc-auth 的上游探活（上游在 → 200；上游挂 → 503，不跳登录页）
if (MODE === "auth") {
  manual = true;
  const http = await import("node:http");
  const upstream = http.createServer((_req, res) => { res.writeHead(200); res.end("ok"); });
  await new Promise((r) => upstream.listen(TEST_UPSTREAM_PORT, "127.0.0.1", r));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitUntil = async (pred, timeout) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { if (pred()) return true; await sleep(200); }
    return false;
  };
  // 等插件把密码写进凭据缝
  await waitUntil(() => secrets.has("DSH_REMOTE_PASSWORD"), 8000);
  const pw = secrets.get("DSH_REMOTE_PASSWORD") || "";
  // 登录换会话
  let cookie = "";
  await waitUntil(async () => true, 1);
  // redirect:"manual" —— 登录成功会 302 到 /，fetch 默认会跟过去（/ 不是路由 → 404），
  // 那样就看不到 302 与 Set-Cookie 了
  const login = await harnessFetch(`http://127.0.0.1:${TEST_LOGIN_PORT}/rc-login`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "password=" + encodeURIComponent(pw),
  });
  cookie = (login.headers.get("set-cookie") || "").split(";")[0] || "";
  const loginBody = await login.text().catch(() => "(no body)");
  const probe = async () => {
    try {
      const r = await harnessFetch(`http://127.0.0.1:${TEST_LOGIN_PORT}/rc-auth`, { headers: { Cookie: cookie } });
      return r.status;
    } catch { return 0; }
  };
  const statusUp = await probe();
  await new Promise((r) => upstream.close(r));
  await sleep(2000); // 等过 1.5s 的探活缓存
  const statusDown = await probe();
  console.log(JSON.stringify({ notifications: sent, titles, statusUp, statusDown, cookie: !!cookie, loginStatus: login.status, pwLen: pw.length, loginBody: loginBody.slice(0, 120) }));
  try { if (disposer) disposer(); } catch { /* ignore */ }
  process.exit(0);
}

// orphan 模式：假密码门忽略 SIGTERM → disposer 必须升级 SIGKILL 收掉它（不留占端口的孤儿）
if (MODE === "orphan") {
  manual = true;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let caddyPid = "";
  const t0 = Date.now();
  while (Date.now() - t0 < 8000) {
    try { caddyPid = readFileSync(join(RUN_DIR, "caddy.pid"), "utf8").trim(); } catch { caddyPid = ""; }
    if (caddyPid) break;
    await sleep(200);
  }
  const aliveBefore = caddyPid ? isAlive(caddyPid) : false;
  // 等假密码门站稳：它的 `trap '' TERM` 要执行完才生效，
  // 否则 SIGTERM 落在启动窗口里 → 默认动作杀死它 → 测不到 SIGKILL 升级
  await sleep(700);
  try { if (disposer) disposer(); } catch { /* ignore */ }
  await sleep(1200); // killChild：SIGTERM → 300ms → SIGKILL
  const aliveAfter = caddyPid ? isAlive(caddyPid) : false;
  console.log(JSON.stringify({ notifications: sent, titles, caddyPid, aliveBefore, aliveAfter }));
  process.exit(0);
}

// reload 模式：apply 两次（不先 dispose），再调第一代的 disposer：
// 断言「上一代的 disposer 不会杀掉新一代的子进程、也不会关掉新一代的管理面」。
// 这是复审 B-P0-1/B-P0-2 的核心回归。
if (MODE === "reload") {
  manual = true;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pidsOf = () => {
    const out = {};
    for (const f of ["caddy.pid", "cloudflared.pid"]) {
      try { out[f] = readFileSync(join(RUN_DIR, f), "utf8").trim(); } catch { out[f] = ""; }
    }
    return out;
  };
  const waitPid = async (f, timeout, prev = "") => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const p = pidsOf()[f];
      // 必须等 pid **变化**：两代共用同一个 pid 文件，不排除旧值会读到上一代的 pid
      if (p && p !== prev) return p;
      await sleep(200);
    }
    return "";
  };
  const gen1 = { caddy: await waitPid("caddy.pid", 8000), tunnel: await waitPid("cloudflared.pid", 8000) };
  // 第二代：再 apply 一次（不 dispose 第一代）
  const { apply: apply2 } = await import(PLUGIN_COPY);
  apply2(ctx, {});
  await sleep(1500);
  const gen2 = {
    caddy: await waitPid("caddy.pid", 10000, gen1.caddy),
    tunnel: await waitPid("cloudflared.pid", 10000, gen1.tunnel),
  };
  // 现在调用第一代的 disposer（复现「新 apply 先于旧 dispose」的时序）
  try { if (disposers[0]) disposers[0](); } catch { /* ignore */ }
  await sleep(800);
  const alive = (pid) => (pid ? isAlive(pid) : false);
  const listeners = (await import("node:http")).createServer(); // 占位，下面用 net 探端口
  let listenerAlive = false;
  try {
    const net = await import("node:net");
    listenerAlive = await new Promise((resolve) => {
      const sock = net.createConnection({ port: TEST_LOGIN_PORT, host: "127.0.0.1" });
      sock.once("connect", () => { sock.destroy(); resolve(true); });
      sock.once("error", () => resolve(false));
    });
  } catch { listenerAlive = false; }
  console.log(JSON.stringify({
    notifications: sent, titles,
    gen1, gen2,
    gen2CaddyAlive: alive(gen2.caddy), gen2TunnelAlive: alive(gen2.tunnel),
    gen1CaddyAlive: alive(gen1.caddy), gen1TunnelAlive: alive(gen1.tunnel),
    listenerAlive,
  }));
  try { if (disposer) disposer(); } catch { /* ignore */ }
  process.exit(0);
}

// stopstart 模式：第一次失败 → stop → start → 再失败（应再推一条「已断开」）
if (MODE === "stopstart") {
  const waitUntil = async (pred, timeout) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (pred()) return true;
      await sleep(200);
    }
    return false;
  };
  // 预算放宽到 25s：投递本身带 0/2s/8s/20s 重试，机器负载高时首投可能失败重试，
  // 窗口太紧会假红（复审抓到的 CI 红就是这类脆弱）
  await waitUntil(() => sent >= 1, 25_000); // 等第一次「已断开」
  await toggle(); // stop：清掉隧道与事件状态
  await sleep(800);
  await toggle(); // start：再来一次失败
  await waitUntil(() => sent >= 2, 25_000); // 应当又推了一条
  finish();
}
