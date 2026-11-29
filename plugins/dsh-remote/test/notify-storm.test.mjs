// 通知风暴回归测试（事故 2026-11-28 + 复审 P1-1）：
// 复刻现场——cloudflared 请求隧道时被本机代理重置、进程立刻退出——
// 断言插件只推一条「已断开」，而不是每 5 秒一条；
// 并且绝不能把 api.trycloudflare.com（API 端点）当成隧道地址推给主人。
//
// 隔离（复审 P1-1：原版端口没隔离，本机 DSH 在跑时测试直接红，还会互杀进程）：
// harness 用**改过端口的插件副本**（GATE/LOGIN/TUNNEL 全部换成测试端口），
// HOME 指向临时目录 → 与真机插件零交集（端口、运行态、进程识别标记全不同）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const HARNESS = join(here, "fixtures", "storm-harness.mjs");
// 事件驱动：攒够 2 次重拉事件就断言（不等固定窗口 → 慢机器也不会假红，复审 P2-6）
const MIN_EVENTS = 2;
const MAX_MS = 30_000;

test("通知风暴：隧道连续失败时只推一条，且绝不把 API 端点当隧道地址", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-storm-"));
  try {
    const out = JSON.parse(runHarness(home));
    const cards = out.titles || [];

    // ① 只推一条（旧实现同一窗口推 3-4 条：每 5 秒一张「已断开」）
    assert.equal(out.notifications, 1, "持续故障只应推一条通知，实际 " + out.notifications + " 条：" + JSON.stringify(cards));

    // ② 这一条必须是「已断开」，不能是「已开启」
    assert.match(cards[0] || "", /远程访问已断开/, "首次失败应推「已断开」：" + (cards[0] || ""));

    // ③ 绝不出现 API 端点当隧道地址（旧实现会推「已开启 · 访问地址 https://api.trycloudflare.com」）。
    //    注意：失败原因里提到 api.trycloudflare.com 是**正确的诊断信息**，只禁「访问地址」槽位。
    for (const c of cards) {
      assert.doesNotMatch(c, /访问地址[^\n]*api\.trycloudflare\.com/, "不得把 API 端点当隧道地址推送：" + c);
    }

    // ④ 退避生效且逐级放大：5s → 10s → 20s …（不是固定 5s）
    //    事件是倒序存的（最新在前），这里翻回时间顺序再断言
    const events = readEvents(home);
    const delays = [...events].reverse()
      .map((e) => /cloudflared 退出，(\d+)s 后自动重拉/.exec(e.detail))
      .filter(Boolean)
      .map((m) => Number(m[1]));
    assert.ok(delays.length >= 2, "窗口内应至少重拉两次，实际 " + JSON.stringify(delays));
    assert.equal(delays[0], 5, "首次退避 5s，实际 " + JSON.stringify(delays));
    assert.ok(delays[1] > delays[0], "第二次退避应更长（指数退避），实际 " + JSON.stringify(delays));
    assert.ok(delays.every((d) => d <= 60), "退避不得超过 60s 封顶，实际 " + JSON.stringify(delays));

    // ⑤ 失败原因要带出来（主人得知道是代理/VPN 的问题，不是插件坏了）
    assert.match(events.map((e) => e.detail).join(" "), /连接被重置/);
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("通知风暴：密码门反复退出同样只推一条", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-gate-"));
  try {
    const out = JSON.parse(runHarness(home, "gate"));
    assert.equal(out.notifications, 1, "密码门持续故障只应推一条通知，实际 " + out.notifications + " 条：" + JSON.stringify(out.titles));
    assert.match(out.titles[0] || "", /远程访问已断开/, "应推「已断开」：" + (out.titles[0] || ""));
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("事件关闭后：新故障必须能再推一条（P0-2 回归——巡检器不跑就永不再建）", () => {
  // 复审 P0-2 的本质：事件巡检器不跑 → 事件永不关闭 → incident.notified 一直是 true
  // → 之后的故障一条都不推，主人彻底失聪。
  // 场景：隧道交替「失败 / 成功活 4s 再死」→ 故障→健康→故障，第二次故障必须再推一条。
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-watchdog-"));
  try {
    const out = JSON.parse(runHarness(home, "watchdog"));
    const downs = out.titles.filter((t) => /远程访问已断开/.test(t));
    assert.ok(downs.length >= 2, "事件关闭后的新故障应再推一条「已断开」，实际 " + JSON.stringify(out.titles));
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("抖动：隧道起来又死，不得推「已恢复」，也不得留下死链（P1-1 回归）", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-flap-"));
  try {
    // MIN_EVENTS=3：跑够 3 次重拉（≈25s），保证稳定窗口「有机会」触发 ——
    // 否则这条断言是空的（复审 C 用变异测试发现的）
    const out = JSON.parse(runHarness(home, "flap", { STORM_MIN_EVENTS: "3" }));
    for (const t of out.titles) {
      assert.doesNotMatch(t, /已恢复/, "隧道只活了 2s（比稳定窗口短），不该报恢复：" + t);
    }
    assert.ok(!out.urlFile.includes("flap-test-tunnel"), "隧道已死，url 文件不该留着死链：" + out.urlFile);
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("恢复通知必须带最新地址与访问密码（卖点 d）", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-recover-"));
  try {
    const out = JSON.parse(runHarness(home, "recover", { STORM_EXPECT: "已恢复" }));
    const recovered = out.titles.find((t) => /已恢复/.test(t));
    assert.ok(recovered, "应推一条「已恢复」：" + JSON.stringify(out.titles));
    assert.match(recovered, /访问地址/, "恢复卡片要带地址");
    assert.match(recovered, /https:\/\/[a-z0-9-]+\.trycloudflare\.com/, "恢复卡片要带真隧道地址");
    assert.match(recovered, /访问密码/, "恢复卡片要带密码（主人只能靠它拿到入口）");
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("断开通知必须带失败原因（卖点 d）", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-reason-"));
  try {
    const out = JSON.parse(runHarness(home, "tunnel"));
    const down = out.titles.find((t) => /已断开/.test(t));
    assert.ok(down, "应推一条「已断开」");
    assert.match(down, /原因/, "断开卡片要带「原因」段");
    assert.match(down, /连接被重置/, "原因要说人话（连接被重置）");
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("/rc-auth：上游未就绪时明确 503，不把用户弹回登录页（卖点：死循环修复）", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-auth-"));
  try {
    const out = JSON.parse(runHarness(home, "auth"));
    assert.equal(out.loginStatus, 302, "登录应成功");
    assert.ok(out.cookie, "应拿到会话 cookie");
    assert.equal(out.statusUp, 200, "上游在时 /rc-auth 应放行");
    assert.equal(out.statusDown, 503, "上游挂时 /rc-auth 应明确 503（而不是 302 弹回登录页）");
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("孤儿进程：密码门忽略 SIGTERM 时，disposer 仍要把它收掉（卖点 c）", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-orphan-"));
  try {
    const out = JSON.parse(runHarness(home, "orphan"));
    assert.ok(out.caddyPid, "应记录到密码门 pid");
    assert.equal(out.aliveBefore, true, "密码门应已在运行");
    assert.equal(out.aliveAfter, false, "disposer 必须收掉它（SIGTERM 无效 → 升级 SIGKILL）");
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("投递重试：前几次投递失败后，链接仍要送达（卖点：抖动不该让主人收不到）", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-retry-"));
  try {
    // 前 2 次投递抛错 → 重试链必须把卡片送到
    // EXPECT：等到卡片真的送到才收工（投递重试要 10s，不能被「重拉事件够了」提前收工）
    const out = JSON.parse(runHarness(home, "tunnel", { STORM_FAIL_FIRST: "2", STORM_EXPECT: "已断开" }));
    assert.ok(out.notifications >= 1, "重试后应至少送达一条，实际 " + out.notifications);
    assert.match(out.titles[0] || "", /已断开/, "送达的应是「已断开」：" + (out.titles[0] || ""));
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("45s 拿不到地址：必须报「已断开 + 原因」，且不能说成「进程已退出」（复审 A-P1-3）", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-nourl-"));
  try {
    const out = JSON.parse(runHarness(home, "nourl"));
    const down = out.titles.find((t) => /已断开/.test(t));
    assert.ok(down, "应推一条「已断开」：" + JSON.stringify(out.titles));
    assert.doesNotMatch(down, /进程已退出/, "进程还活着，不能说成「进程已退出」：" + down);
    assert.match(down, /一直没拿到访问地址|正在等待/, "应说清是「没拿到地址」：" + down);
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("代际隔离：上一代的 disposer 不得杀掉新一代的子进程与管理面（复审 B-P0-1/P0-2）", () => {
  // 条目重载（HMR / patchReload live）时「新 apply」可能先于「旧 disposer」执行。
  // 若句柄是模块级的，旧 disposer 会杀掉**新一代**的 caddy/cloudflared 并关掉新一代的
  // 9091 管理面，而它自己那代的子进程变成孤儿占着 4080 → 插件彻底哑火、每次重载泄漏一个 listener。
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-reload-"));
  try {
    const out = JSON.parse(runHarness(home, "reload"));
    assert.ok(out.gen2 && out.gen2.caddy && out.gen2.tunnel, "第二代应有自己的子进程：" + JSON.stringify(out));
    assert.equal(out.gen2CaddyAlive, true, "旧 disposer 不得杀掉新一代的密码门");
    assert.equal(out.gen2TunnelAlive, true, "旧 disposer 不得杀掉新一代的隧道");
    assert.equal(out.listenerAlive, true, "旧 disposer 不得关掉新一代的 9091 管理面");
    assert.equal(out.gen1CaddyAlive, false, "旧代自己的子进程应被自己的 disposer 收掉");
    assert.equal(out.gen1TunnelAlive, false, "旧代自己的隧道应被自己的 disposer 收掉");
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("手动 stop 再 start：后来的故障必须还能再推一条（P0-2 回归）", () => {
  // 复审 P0-2：stopTunnel 清了巡检器却没清句柄 → 事件永不关闭 →
  // 事件永不关闭 → 「已恢复」后的节流状态一直保持 → 之后的故障一条都不推，主人彻底听不到消息
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-restart-"));
  try {
    const out = JSON.parse(runHarness(home, "stopstart"));
    assert.ok(out.notifications >= 2, "stop→start 之后的故障应再推一条，实际 " + out.notifications + " 条：" + JSON.stringify(out.titles));
    const downs = out.titles.filter((t) => /远程访问已断开/.test(t));
    assert.equal(downs.length, 2, "应推两条「已断开」（stop 前后各一条），实际 " + JSON.stringify(out.titles));
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

function runHarness(home, mode = "tunnel", extra = {}) {
  const res = spawnSync(process.execPath, [HARNESS], {
    encoding: "utf8",
    timeout: MAX_MS + 30_000,
    env: {
      ...process.env,
      HOME: home,
      STORM_HOME: home,
      STORM_MODE: mode,
      STORM_MIN_EVENTS: String(MIN_EVENTS),
      STORM_MAX_MS: String(MAX_MS),
      ...extra,
    },
  });
  assert.equal(res.status, 0, "harness 应正常退出：" + (res.stderr || "").slice(0, 400));
  const line = (res.stdout || "").trim().split("\n").filter(Boolean).pop();
  assert.ok(line && line.startsWith("{"), "harness 输出应是 JSON：" + String(line).slice(0, 200));
  return line;
}

// 收尾：万一 harness 被超时 SIGKILL，它的假二进制可能留下来（占着测试端口，
// 让下一个用例起不来）。这里按「命令行里含本次临时 HOME」精确回收，不碰别人的进程。
function killLeftovers(home) {
  // crash 场景的假二进制是 `exec sleep 600`——命令行不含 home，按 argv 过滤收不到；
  // crash-pids.json 里记着它们的 pid，按文件兜底收（复审 P2-4）
  try {
    const crashPids = JSON.parse(readFileSync(join(home, ".remote-control", "run-plugin", "crash-pids.json"), "utf8"));
    for (const pid of [crashPids.caddy, crashPids.cloudflared, crashPids.watchdog]) {
      if (pid) { try { process.kill(Number(pid), "SIGKILL"); } catch { /* gone */ } }
    }
  } catch { /* 没有 crash 场景 */ }
  try {
    const ps = spawnSync("ps", ["-eo", "pid=,command="], { encoding: "utf8" }).stdout || "";
    for (const line of ps.split("\n")) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!m) continue;
      if (!m[2].includes(home)) continue;
      try { process.kill(Number(m[1]), "SIGKILL"); } catch { /* gone */ }
    }
  } catch { /* best effort */ }
}

function readEvents(home) {
  const eventsPath = join(home, ".remote-control", "run-plugin", "events.json");
  assert.ok(existsSync(eventsPath), "应写出事件日志");
  return JSON.parse(readFileSync(eventsPath, "utf8"));
}

test("宿主暴毙：SIGKILL DSH 后，看门狗 5s 内收掉隧道/密码门并自尽（不占进程）", () => {
  // 需求（2026-11-29）：DSH 崩溃时插件（caddy/cloudflared）必须跟着死。
  // 宿主被 SIGKILL → disposer 不跑 → 唯一解法是独立看门狗（sh，~1MB）按 pid 文件收尾。
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-crash-"));
  try {
    // 先把 harness 子进程跑起来（crash 模式自己会 SIGKILL 自己）
    const res = spawnSync(process.execPath, [HARNESS], {
      encoding: "utf8",
      timeout: 40_000,
      env: { ...process.env, HOME: home, STORM_HOME: home, STORM_MODE: "crash", STORM_MAX_MS: "30000" },
    });
    // SIGKILL 退出：spawnSync.status 为 null、signal SIGKILL —— 不是断言失败
    const pidsFile = join(home, ".remote-control", "run-plugin", "crash-pids.json");
    assert.ok(existsSync(pidsFile), "crash 前应写出 pids 文件");
    const pids = JSON.parse(readFileSync(pidsFile, "utf8"));
    assert.ok(pids.caddy && pids.cloudflared && pids.watchdog, "三进程都应在跑：" + JSON.stringify(pids));
    const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
    assert.equal(alive(pids.host), false, "宿主应已被 SIGKILL");
    // 看门狗 5s 内收掉两个子进程并自尽
    const t0 = Date.now();
    const remaining = () => [pids.caddy, pids.cloudflared, pids.watchdog].filter((pid) => alive(pid));
    while (Date.now() - t0 < 5000 && remaining().length > 0) {
      spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 300)"]); // ~300ms 粒度等待
    }
    assert.equal(remaining().length, 0, "宿主暴毙后 5s 内 caddy/cloudflared/看门狗应全部退出，仍存活：" + JSON.stringify(remaining()));
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("DSH 停止：CLI 路径（shutdown-notify → disposer）恰好一条灰卡，无链接无密码", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-shutdown-"));
  try {
    const out = JSON.parse(runHarness(home, "shutdown"));
    assert.equal(out.apiStatus, 200, "CLI 路径必须真走到 API（harness boot 竞态会让 POST 输给 disposer 兜底，复审 P1-2）");
    // 真实停机序列：蓝卡（DSH 启动）→ 灰卡（CLI 停止）→ disposer 被去重。
    // 不变量 = 灰卡恰好一条（去重生效）；总条数随机器快慢可能多一条红卡，不做断言。
    const greyCards = out.titles.filter((t) => /DSH 本体已停止/.test(t));
    assert.equal(greyCards.length, 1, "灰卡恰好一条（去重生效），实际 " + JSON.stringify(out.titles));
    const grey = greyCards[0] || "";
    assert.doesNotMatch(grey, /访问密码/, "DSH 停了链接必然失效，不发密码：" + grey);
    assert.doesNotMatch(grey, /访问地址/, "不发已失效的地址：" + grey);
    assert.match(grey, /自动开启并推送新链接/, "要说明下次启动会自动回来");
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("DSH 停止：非 CLI 路径（直接 disposer 兜底）同样恰好一条", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-shutdown2-"));
  try {
    const out = JSON.parse(runHarness(home, "shutdown-disposer"));
    // 不变量是「灰卡恰好一条」：慢机器上隧道可能先失败 → 额外一条红卡（那是正常的故障通知）
    const greyCards = out.titles.filter((t) => /DSH 本体已停止/.test(t));
    assert.equal(greyCards.length, 1, "disposer 兜底应恰好 1 条灰卡，实际灰卡 " + greyCards.length + " / 全部 " + JSON.stringify(out.titles));
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});

test("DSH 启动：跟随宿主启动的首次推送是「DSH 已启动」（蓝色宿主级标题，带链接密码）", () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-remote-bootok-"));
  try {
    const out = JSON.parse(runHarness(home, "booted-ok", { STORM_EXPECT: "DSH 已启动" }));
    assert.ok(out.notifications >= 1, "应推送：" + JSON.stringify(out.titles));
    const card = out.titles.find((t) => /DSH 已启动/.test(t));
    assert.ok(card, "标题应是宿主级「DSH 已启动 · 远程访问已开启」：" + JSON.stringify(out.titles));
    assert.match(card, /访问地址/, "带地址");
    assert.match(card, /访问密码/, "带密码");
  } finally {
    killLeftovers(home);
    rmSync(home, { recursive: true, force: true });
  }
});
