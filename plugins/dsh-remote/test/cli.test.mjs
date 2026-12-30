// dsh-web CLI tests — 三态探测 / detached 契约 / 速查表 / 闸门无副作用 / stop 清理可靠性 /
// DSH 身份判定（可信入口 realpath）/ deadline 语义。
// 全部走注入 deps（memfs + 假 fetch/spawn/时钟），不打真机、不起真进程。
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { COMMANDS, browserOpener, createDeps, detectState, extractLocalEntry, isDshArgv, readPatchEntry, renderCheatsheet, runCommand } from "../bin/dsh-web.mjs";

const HOME = "/h";
const PATCH_FILE = join(HOME, ".dsh", "profiles", "web", "cordis.patch.yml");
const PLUGIN_DIR = join(HOME, ".dsh", "profiles", "web", "node_modules", "@oh-summy", "dsh-remote");
const RUN_DIR = join(HOME, ".remote-control", "run-plugin");

const PATCH_ENABLED = [
  "- id: dsh-remote",
  '  name: "@oh-summy/dsh-remote"',
  "  config:",
  "    enabled: true",
  "- id: connect-lark",
  '  name: "@oh-summy/connect-lark"',
  "  config:",
  "    appId: cli_xxx",
].join("\n");

const PATCH_DISABLED = [
  "- id: dsh-remote",
  '  name: "@oh-summy/dsh-remote"',
  "  config:",
  "    enabled: false",
].join("\n");

const URL = "https://demo-try.trycloudflare.com";
const STATE = (over = {}) => ({ running: true, url: URL, channel: "dm", ...over });

// 可信 DSH 入口（which dsh 的返回值）；测试内 realpath 为恒等映射
const TRUSTED_DSH = "/usr/local/bin/dsh";
// 真 DSH 的 ps args 形态（本机实测）：解释器在第一位，入口是第二个 token
const DSH_ARGS = "node " + TRUSTED_DSH + " web";

// 造一个全注入的世界：文件在 Map 里、fetch/spawn/spawnSync/时钟全是记录器。
// unref 计数必须在 fake 的 unref() 里加——否则删掉实现里的 child.unref() 测试照样绿（假阳性）。
function makeWorld(opts = {}) {
  const files = new Map(Object.entries(opts.files || {}));
  const dirs = new Set(opts.dirs === undefined ? [PLUGIN_DIR] : opts.dirs);
  const log = { spawn: [], unref: 0, spawnSync: [], fetch: [], kills: [], mkdirs: [], opens: [], writes: [], renames: [], rms: [], chmods: [] };
  const outLines = [], errLines = [];
  const clock = { now: 0 };

  const deps = createDeps({
    homedir: () => HOME,
    env: {},
    existsSync: (p) => files.has(p) || dirs.has(p),
    readFileSync: (p) => {
      if (!files.has(p)) { const e = new Error("ENOENT " + p); e.code = "ENOENT"; throw e; }
      return files.get(p);
    },
    realpathSync: (p) => p, // memfs 恒等映射：可信入口 = /usr/local/bin/dsh 本身
    mkdirSync: (p, o) => { log.mkdirs.push({ p, o }); },
    openSync: (p, f, m) => {
      log.opens.push({ p, f, m });
      if (opts.openSync) return opts.openSync(p, f, m); // 可注入 EEXIST 等
      return 11;
    },
    closeSync: () => {},
    writeFileSync: (p, data, o) => {
      log.writes.push({ p, data, o });
      if (typeof p === "string") files.set(p, String(data)); // fd 写入（锁文件）不落 memfs
    },
    renameSync: (a, b) => { log.renames.push({ a, b }); if (files.has(a)) { files.set(b, files.get(a)); files.delete(a); } },
    rmSync: (p) => { log.rms.push(p); files.delete(p); },
    chmodSync: (p, m) => { log.chmods.push({ p, m }); },
    statUid: opts.statUid ?? (() => process.getuid()),
    // Linux /proc 身份链：默认**不可用**，让现有测试显式表达「lsof 与 procfs 均不可用」
    //（CI runner 是 Linux 也不能因此读到真 /proc 改变行为——不是放宽红线）
    procfs: opts.procfs ?? {
      available: () => false,
      readDir: () => [],
      readText: () => { const e = new Error("ENOENT /proc"); e.code = "ENOENT"; throw e; },
      readLink: () => { const e = new Error("ENOENT /proc"); e.code = "ENOENT"; throw e; },
    },
    fetch: async (url, o) => {
      log.fetch.push({ url, method: (o && o.method) || "GET", body: o && o.body });
      if (!opts.fetch) throw new Error("ECONNREFUSED"); // 默认 = 插件 API 不通
      const res = await opts.fetch(url, o || {}, log.fetch.length);
      if (opts.afterFetch) opts.afterFetch(log.fetch.length, url);
      return res;
    },
    spawn: (cmd, args, o) => {
      const rec = { cmd, args, o, errorHandlers: 0 };
      log.spawn.push(rec);
      return {
        pid: 4242, // 供 dsh.json 启动记录断言（真实 spawn 的 child.pid）
        unref() { log.unref++; },
        on(ev) { if (ev === "error") rec.errorHandlers++; },
      };
    },
    spawnSync: (cmd, args) => {
      log.spawnSync.push({ cmd, args });
      if (opts.spawnSync) return opts.spawnSync(cmd, args, log.spawnSync.length);
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" };
    },
    kill: (pid, sig) => log.kills.push({ pid, sig, afterFetch: log.fetch.length }),
    // 本机入口相关：测试里全部注入（probeUrl 默认失败 = 不开浏览器；mtime 从 files 里取 "mtime:<path>"）
    probeUrl: opts.probeUrl ?? (async () => false),
    statMTimeMs: opts.statMTimeMs ?? ((p) => files.get("mtime:" + p) ?? 0),
    localEntryWaitMs: opts.localEntryWaitMs ?? 0,
    openBrowser: opts.openBrowser,
    netProbe: opts.netProbe ?? (async () => false),
    sleep: async (ms) => { clock.now += ms; }, // 注入时钟随 sleep 前进：deadline 语义真实可测
    pollTimeoutMs: opts.pollTimeoutMs,
    apiTimeoutMs: opts.apiTimeoutMs,
    // 测试世界保持轻快：没显式给 stateTimeoutMs 时沿用更短的注入超时
    stateTimeoutMs: opts.stateTimeoutMs ?? opts.apiTimeoutMs ?? opts.pollTimeoutMs,
    toggleTimeoutMs: opts.toggleTimeoutMs,
    wallNow: () => clock.now,
    now: () => clock.now,
    out: (s) => outLines.push(s),
    err: (s) => errLines.push(s),
  });
  return { deps, log, outLines, errLines, clock, files };
}

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status });

test("cheatsheet 列出全部 8 条命令", () => {
  const sheet = renderCheatsheet();
  assert.equal(COMMANDS.length, 8);
  for (const c of COMMANDS) assert.ok(sheet.includes(c.cmd), "缺命令：" + c.cmd);
});

test("help 只打印速查表，不访问 API", async () => {
  const w = makeWorld();
  const code = await runCommand(["help"], w.deps);
  assert.equal(code, 0);
  const text = w.outLines.join("\n");
  for (const c of COMMANDS) assert.ok(text.includes(c.cmd));
  assert.equal(w.log.fetch.length, 0);
});

test("三态①未安装：全部受保护命令报错 + 指引 + 零副作用（无进程/无请求/无文件）", async () => {
  for (const argv of [[], ["stop"], ["restart"], ["url"], ["password"], ["logs"]]) {
    const w = makeWorld({ dirs: [] }); // 插件包不存在
    const code = await runCommand(argv, w.deps);
    assert.equal(code, 1, "argv=" + JSON.stringify(argv));
    assert.ok(w.errLines.join("\n").includes("插件未安装"), "argv=" + JSON.stringify(argv));
    assert.ok(w.errLines.join("\n").includes("dsh plugin --profile web add @oh-summy/dsh-remote"));
    assert.ok(w.outLines.join("\n").includes("命令速查表"), "错误也附速查表");
    assert.equal(w.log.spawn.length, 0, "不得拉起任何进程");
    assert.equal(w.log.spawnSync.length, 0);
    assert.equal(w.log.fetch.length, 0, "不得访问 API");
    assert.equal(w.log.mkdirs.length, 0, "不得写文件系统");
    assert.equal(w.log.opens.length, 0);
    assert.equal(w.log.kills.length, 0);
  }
});

test("三态②未打开（entry enabled=false）：全部受保护命令报错 + 零副作用", async () => {
  for (const argv of [[], ["stop"], ["restart"], ["url"], ["password"], ["logs"]]) {
    const w = makeWorld({ files: { [PATCH_FILE]: PATCH_DISABLED } });
    const code = await runCommand(argv, w.deps);
    assert.equal(code, 1, "argv=" + JSON.stringify(argv));
    const text = w.errLines.join("\n");
    assert.ok(text.includes("插件未打开"), "argv=" + JSON.stringify(argv));
    assert.ok(text.includes("enabled"));
    assert.ok(text.includes("Plugins → Nano Market → dsh-remote"));
    assert.equal(w.log.spawn.length, 0);
    assert.equal(w.log.spawnSync.length, 0);
    assert.equal(w.log.fetch.length, 0);
    assert.equal(w.log.mkdirs.length, 0);
    assert.equal(w.log.opens.length, 0);
    assert.equal(w.log.kills.length, 0);
  }
});

test("三态②补：patch 文件缺失也按「未打开」处理", async () => {
  const w = makeWorld({ files: {} });
  const code = await runCommand([], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("插件未打开"));
  assert.equal(w.log.spawn.length, 0);
});

test("三态③已打开 + DSH 没跑：detached 后台拉起 + URL + 密码 + 速查表", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) return n === 1 ? Promise.reject(new Error("ECONNREFUSED")) : jsonResponse(STATE()); // 第 1 次=探测（不通），拉起后的轮询通
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  assert.equal(w.log.spawn.length, 1, "恰好拉起一个 DSH 实例");
  const s = w.log.spawn[0];
  assert.equal(s.cmd, TRUSTED_DSH);
  assert.deepEqual(s.args, ["web", "--no-open"]);
  assert.equal(s.o.detached, true, "必须 detached（终端可关）");
  assert.equal(s.o.stdio[0], "ignore");
  assert.equal(w.log.unref, 1, "必须 unref（计数在 fake 的 unref() 内）");
  const text = w.outLines.join("\n");
  assert.ok(text.includes(URL));
  assert.ok(text.includes("pw-demo"));
  assert.ok(text.includes("命令速查表"));
});

test("start 幂等：DSH 已在跑 → 不再拉起第二个实例，只打印 URL + 密码", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  assert.equal(w.log.spawn.length, 0, "幂等：不得重复拉起");
  const text = w.outLines.join("\n");
  assert.ok(text.includes(URL));
  assert.ok(text.includes("pw-demo"));
});

test("P0-1 回归：running=true 但 URL 未捕获 → 继续等待，拿到 URL 才算成功", async () => {
  let stateCalls = 0;
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) {
        stateCalls++;
        if (n === 1) throw new Error("ECONNREFUSED"); // 第 1 次 = 探测（不通）
        if (stateCalls <= 3) return jsonResponse(STATE({ url: "" })); // running 但 URL 还没从日志捕获
        return jsonResponse(STATE());
      }
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  assert.equal(w.log.spawn.length, 1);
  assert.equal(w.log.fetch.filter((f) => f.url.endsWith("/rc-api/toggle")).length, 0, "隧道已在跑，不 toggle");
  assert.ok(w.outLines.join("\n").includes(URL), "必须打印非空 URL");
});

test("P0-1 回归：running=true 且 URL 始终未出现 → 超时报错，退出非零，不打印空入口", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) return n === 1 ? Promise.reject(new Error("ECONNREFUSED")) : jsonResponse(STATE({ url: "" }));
      throw new Error("unexpected " + url); // reveal 不应被调用
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("没拿到隧道 URL"));
  assert.ok(!w.outLines.join("\n").includes("🌐 公网入口："), "不得打印空 URL 成功输出");
  assert.equal(w.log.fetch.filter((f) => f.url.endsWith("/rc-api/reveal")).length, 0);
});

test("P2 回归：命中但已越过 deadline 的晚到结果不算成功", async () => {
  let w;
  w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) {
        if (n === 1) throw new Error("ECONNREFUSED"); // 探测不通 → dsh-down
        return jsonResponse(STATE()); // 就绪探针本应成功……
      }
      throw new Error("unexpected " + url);
    },
    afterFetch: (n) => { if (n === 2) w.clock.now += 181_000; }, // 请求返回的瞬间把时钟推过 180s deadline（模拟请求耗时吞掉预算）
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 1, "晚到命中 = 失败");
  assert.ok(w.errLines.join("\n").includes("等待 DSH 就绪超时"));
});

test("start：隧道没开 → 经 API toggle 打开（两个开关不混）", async () => {
  let toggles = 0;
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o) => {
      if (url.endsWith("/rc-api/state")) {
        const afterToggle = toggles > 0;
        return jsonResponse(STATE(afterToggle ? {} : { running: false, url: "" }));
      }
      if (url.endsWith("/rc-api/toggle")) { toggles++; return jsonResponse({ ok: true, enabled: true }); }
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  assert.equal(toggles, 1, "恰好 toggle 一次");
  assert.equal(w.log.spawn.length, 0);
  assert.ok(w.outLines.join("\n").includes(URL));
});

test("start：toggle 失败 → 报错 + 下一步指引，退出非零", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) return n === 1 ? Promise.reject(new Error("ECONNREFUSED")) : jsonResponse(STATE({ running: false, url: "" }));
      if (url.endsWith("/rc-api/toggle")) return jsonResponse({ error: "boom" }, 500);
      throw new Error("unexpected " + url);
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("打开隧道失败"));
});

test("P1-3 回归：reveal 失败 → start 返回非零（URL+密码齐才算成功）", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({}, 500);
      throw new Error("unexpected " + url);
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("密码获取失败"));
});

test("start：DSH 一直起不来 → 超时报错 + 指引，退出非零", async () => {
  const w = makeWorld({ files: { [PATCH_FILE]: PATCH_ENABLED } }); // fetch 默认一直拒绝
  const code = await runCommand([], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("等待 DSH 就绪超时"));
});

// ---------- stop ----------

// lsof mock：按端口分流；portsFor = { "tcp:3080": "42", ... }（值 undefined = 无匹配）
function lsofMock(portsFor) {
  return (cmd, args) => {
    if (cmd !== "lsof") return null;
    const port = args.find((a) => a.startsWith("tcp:"));
    if (!(port in portsFor)) return { status: 1, stdout: "" }; // 无匹配
    const v = portsFor[port];
    if (v === "ERROR") return { status: 2, stdout: "", stderr: "lsof: permission denied" };
    return { status: 0, stdout: v + "\n" };
  };
}

test("P0-2 回归：任意路径下名为 dsh 的脚本不是 DSH → 拒绝终止", async () => {
  for (const args of ["python /tmp/dsh web", "bash /tmp/dsh web", "node /tmp/dsh web", "node /usr/local/bin/dsh --flag web", "python worker.py dsh --port 3080"]) {
    const w = makeWorld({
      files: { [PATCH_FILE]: PATCH_ENABLED },
      fetch: async (url) => {
        if (url.endsWith("/rc-api/state")) return jsonResponse(STATE({ running: false }));
        throw new Error("unexpected " + url);
      },
      spawnSync: (cmd, a) => {
        const ls = lsofMock({ "tcp:3080": "999" })(cmd, a);
        if (ls) return ls;
        if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
        if (cmd === "ps" && a.includes("args=")) return { status: 0, stdout: args + "\n" };
        return { status: 1, stdout: "" };
      },
    });
    const code = await runCommand(["stop"], w.deps);
    assert.equal(code, 1, "args=" + args);
    assert.ok(w.errLines.join("\n").includes("拒绝终止"), "args=" + args);
    assert.equal(w.log.kills.length, 0, "不得误杀：" + args);
  }
});

test("stop：3080 属主是 DSH（node 入口形态）→ 先停隧道再 SIGTERM，三端口终验通过", async () => {
  let toggles = 0;
  let lsof3080 = 0;
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      if (url.endsWith("/rc-api/toggle")) { toggles++; return jsonResponse({ ok: true, enabled: false }); }
      if (url.endsWith("/rc-api/shutdown-notify")) return jsonResponse({ ok: true });
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      if (cmd === "lsof" && a.includes("tcp:3080")) { lsof3080++; return lsof3080 === 1 ? { status: 0, stdout: "42\n" } : { status: 1, stdout: "" }; }
      const ls = lsofMock({ "tcp:4080": undefined, "tcp:9091": undefined })(cmd, a);
      if (ls) return ls;
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      if (cmd === "ps" && a.includes("args=")) return { status: 0, stdout: DSH_ARGS + "\n" };
      return { status: 1, stdout: "" }; // 进程已不在
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 0);
  assert.equal(toggles, 1, "先经 API 停隧道");
  assert.deepEqual(w.log.kills.map((k) => ({ pid: k.pid, sig: k.sig })), [{ pid: 42, sig: "SIGTERM" }]);
  // 「DSH 本体已停止」通知：必须在终止 DSH 之前请还活着的插件发（顺序 = 可达性）。
  // fetch 日志顺序：state → toggle → shutdown-notify；DSH 的 SIGTERM 由 deps.kill 记录，
  // 在 stop 流程里位于 shutdown-notify 之后（cmdStop 先通知再 bootout/kill）。
  const notifyAt = w.log.fetch.findIndex((f) => f.url.endsWith("/rc-api/shutdown-notify"));
  const toggleAt = w.log.fetch.findIndex((f) => f.url.endsWith("/rc-api/toggle"));
  assert.ok(toggleAt >= 0 && notifyAt > toggleAt, "先停隧道，再发停止通知（" + JSON.stringify(w.log.fetch.map((f) => f.url)) + "）");
  assert.ok(w.log.kills.length > 0, "本路径应 SIGTERM 终止 DSH");
  // 顺序 = 可达性：SIGTERM 杀掉 DSH（插件随之消失）之后就没法发消息了（复审 P1-3）
  assert.ok(w.log.kills[0].afterFetch > notifyAt, "SIGTERM 必须在 shutdown-notify 之后");
});

// #92：兜底回收的 caddy 必须带**本插件 RUN_DIR 的 --config** 才算属主（旧夹具只有 "caddy run"，
// 新身份判定会因 argv 不匹配而跳过——夹具补成真实 spawn 形状，断言强度不降）。
test("P1-1 回归：DSH 无监听但兜底回收的 caddy 打不死 → 不报成功", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED, [join(RUN_DIR, "caddy.pid")]: "77\n" },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE({ running: false }));
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      const ls = lsofMock({})(cmd, a); // 三端口全部无监听
      if (ls) return ls;
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      if (cmd === "ps" && a.includes("comm=")) return { status: 0, stdout: "caddy\n" };
      if (cmd === "ps" && a.includes("args=")) return { status: 0, stdout: "caddy run --config " + join(RUN_DIR, "Caddyfile") + "\n" };
      return { status: 0, stdout: "  PID TTY\n   77 ?\n" }; // caddy 一直活着
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("未清理干净"));
  assert.deepEqual(w.log.kills.map((k) => ({ pid: k.pid, sig: k.sig })), [{ pid: 77, sig: "SIGTERM" }]);
});

test("P1-1 回归：终验时 4080 仍有监听 → 报未清理干净，退出非零", async () => {
  let lsof3080 = 0;
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE({ running: false }));
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      if (cmd === "lsof" && a.includes("tcp:3080")) { lsof3080++; return lsof3080 === 1 ? { status: 0, stdout: "42\n" } : { status: 1, stdout: "" }; }
      const ls = lsofMock({ "tcp:4080": "77", "tcp:9091": undefined })(cmd, a);
      if (ls) return ls;
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      if (cmd === "ps" && a.includes("args=")) return { status: 0, stdout: DSH_ARGS + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("端口 4080 仍有监听"));
});

test("P1-1 回归：终验时 lsof 失败 = 无法确认 → 不报成功", async () => {
  let lsof3080 = 0;
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE({ running: false }));
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      if (cmd === "lsof" && a.includes("tcp:3080")) { lsof3080++; return lsof3080 === 1 ? { status: 0, stdout: "42\n" } : { status: "ERROR", stderr: "boom" }; }
      const ls = lsofMock({ "tcp:4080": undefined, "tcp:9091": undefined })(cmd, a);
      if (ls) return ls;
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      if (cmd === "ps" && a.includes("args=")) return { status: 0, stdout: DSH_ARGS + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("状态无法确认"));
});

test("P1-1 回归：lsof 侦察失败（ENOENT / 退出码 2）→ 不终止 DSH，退出非零", async () => {
  for (const fail of ["ENOENT", "STATUS2"]) {
    const w = makeWorld({
      files: { [PATCH_FILE]: PATCH_ENABLED },
      fetch: async (url) => {
        if (url.endsWith("/rc-api/state")) return jsonResponse(STATE({ running: false }));
        throw new Error("unexpected " + url);
      },
      spawnSync: (cmd, a) => {
        if (cmd === "lsof") return fail === "ENOENT"
          ? { error: new Error("ENOENT"), status: null, stdout: "" }
          : { status: 2, stdout: "", stderr: "lsof: permission denied" };
        if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
        return { status: 1, stdout: "" };
      },
    });
    const code = await runCommand(["stop"], w.deps);
    assert.equal(code, 1, "fail=" + fail);
    assert.ok(w.errLines.join("\n").includes("无法确认端口"), "fail=" + fail);
    assert.equal(w.log.kills.filter((k) => k.pid === 42).length, 0, "不终止 DSH");
  }
});

test("P0-2 回归：找不到可信 dsh 入口 → 拒绝终止任何进程", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE({ running: false }));
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      const ls = lsofMock({ "tcp:3080": "42" })(cmd, a);
      if (ls) return ls;
      if (cmd === "which") return { status: 1, stdout: "" }; // which 失败
      return { status: 1, stdout: "" }; // fallback 不存在（memfs 无该文件）
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("无法核实 DSH 身份"));
  assert.equal(w.log.kills.length, 0);
});

test("P0-2 回归：SIGKILL 升级前 PID 复用 → 不升级，不误杀", async () => {
  let argsCalls = 0;
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE({ running: false }));
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      const ls = lsofMock({ "tcp:3080": "42", "tcp:4080": undefined, "tcp:9091": undefined })(cmd, a);
      if (ls) return ls;
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      if (cmd === "ps" && a.includes("args=")) {
        argsCalls++;
        return argsCalls === 1 ? { status: 0, stdout: DSH_ARGS + "\n" } : { status: 0, stdout: "evil-proc --took-over\n" };
      }
      return { status: 0, stdout: "  PID TTY\n   42 ?\n" }; // 一直活着
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 1);
  assert.deepEqual(w.log.kills.map((k) => ({ pid: k.pid, sig: k.sig })), [{ pid: 42, sig: "SIGTERM" }], "只 SIGTERM，不升级 SIGKILL");
  assert.ok(w.errLines.join("\n").includes("易主"));
});

test("P1-1 回归：SIGKILL 后仍未退出 → 不报告成功，退出非零", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE({ running: false }));
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      const ls = lsofMock({ "tcp:3080": "42" })(cmd, a); // 终验时 3080 仍由 42 监听
      if (ls) return ls;
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      if (cmd === "ps" && a.includes("args=")) return { status: 0, stdout: DSH_ARGS + "\n" };
      return { status: 0, stdout: "  PID TTY\n   42 ?\n" }; // 打不死
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("仍未退出"));
  assert.deepEqual(w.log.kills.map((k) => ({ pid: k.pid, sig: k.sig })), [{ pid: 42, sig: "SIGTERM" }, { pid: 42, sig: "SIGKILL" }]);
});

test("stop：DSH 本来就没在跑且端口干净 → 成功", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE({ running: false }));
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      const ls = lsofMock({})(cmd, a); // 三端口全部无监听
      if (ls) return ls;
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 0);
  assert.equal(w.log.kills.length, 0);
  assert.ok(w.outLines.join("\n").includes("DSH 未在运行"));
});

test("status：DSH 在跑（node 入口形态）→ 识别为 DSH；非 DSH 占用 → 明确标注", async () => {
  const { runCommand: rc } = await import("../bin/dsh-web.mjs");
  // ① 真 DSH 形态
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      const ls = lsofMock({ "tcp:3080": "42", "tcp:4080": undefined, "tcp:9091": undefined })(cmd, a);
      if (ls) return ls;
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      if (cmd === "ps" && a.includes("args=")) return { status: 0, stdout: DSH_ARGS + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await rc(["status"], w.deps);
  assert.equal(code, 0);
  const text = w.outLines.join("\n");
  assert.ok(text.includes("✅ DSH 进程在跑：pid 42"), text);
  assert.ok(text.includes("命令速查表"));
  // ② 非 DSH 占用 → 标注为被占用，不冒认
  const w2 = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      const ls = lsofMock({ "tcp:3080": "999", "tcp:4080": undefined, "tcp:9091": undefined })(cmd, a);
      if (ls) return ls;
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      if (cmd === "ps" && a.includes("args=")) return { status: 0, stdout: "python worker.py dsh --port 3080\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code2 = await rc(["status"], w2.deps);
  assert.equal(code2, 0);
  assert.ok(w2.outLines.join("\n").includes("被非 DSH 进程占用"));
});

test("P2 回归：launchd 在管 DSH → start 不另起实例，只等待其就绪", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) return n === 1 ? Promise.reject(new Error("ECONNREFUSED")) : jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      if (cmd === "id") return { status: 0, stdout: "501\n" };
      if (cmd === "launchctl") return { status: 0, stdout: "state = running\npid = 42401\n" };
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  assert.equal(w.log.spawn.length, 0, "launchd 在管时绝不 spawn 第二个实例");
  const text = w.outLines.join("\n");
  assert.ok(text.includes("不另起实例"));
  assert.ok(text.includes(URL) && text.includes("pw-demo"));
});

test("P2 回归：launchd 等待期间有进度输出（不再 90s 静默）", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) {
        if (n <= 6) throw new Error("ECONNREFUSED"); // 探测 + 前 5 次轮询失败（模拟冷启动）
        return jsonResponse(STATE());
      }
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd) => {
      if (cmd === "id") return { status: 0, stdout: "501\n" };
      if (cmd === "launchctl") return { status: 0, stdout: "state = running\npid = 42401\n" };
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  assert.ok(w.outLines.join("\n").includes("⏳ 等待 DSH 就绪"), "应有进度行");
});

test("P2 回归：launchd 在管时超时报错给出 launchd 指引", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async () => { throw new Error("ECONNREFUSED"); }, // 一直不通
    spawnSync: (cmd) => {
      if (cmd === "id") return { status: 0, stdout: "501\n" };
      if (cmd === "launchctl") return { status: 0, stdout: "state = running\npid = 42401\n" };
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 1);
  const text = w.errLines.join("\n");
  assert.ok(text.includes("等待 DSH 就绪超时"));
  assert.ok(text.includes("launchctl kickstart"), "launchd 场景给 launchd 指引");
});

test("stop：launchd 在管 → 停隧道后 bootout 卸载 agent（KeepAlive 不复活）", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      if (url.endsWith("/rc-api/toggle")) return jsonResponse({ ok: true, enabled: false });
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      if (cmd === "id") return { status: 0, stdout: "501\n" };
      if (cmd === "launchctl" && a[0] === "print") return { status: 0, stdout: "state = running\npid = 44135\n" };
      if (cmd === "launchctl" && a[0] === "bootout") return { status: 0, stdout: "" };
      const ls = lsofMock({})(cmd, a); // bootout 后三端口全清
      if (ls) return ls;
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 0);
  assert.ok(w.log.spawnSync.some((s) => s.cmd === "launchctl" && s.args[0] === "bootout"), "必须 bootout 卸载 agent");
  assert.equal(w.log.kills.length, 0, "bootout 成功则无需手动 kill");
  assert.ok(w.outLines.join("\n").includes("KeepAlive 不会复活"));
});

test("start：agent 已装未装载 → bootstrap 重新装载，不自行 spawn", async () => {
  const PLIST = join(HOME, "Library", "LaunchAgents", "com.deepseek.dsh-web.plist");
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED, [PLIST]: "plist" },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) return n === 1 ? Promise.reject(new Error("ECONNREFUSED")) : jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      if (cmd === "id") return { status: 0, stdout: "501\n" };
      if (cmd === "launchctl" && a[0] === "print") {
        // 第一次 print（探测）= 未装载；bootstrap 后复查 = 已装载运行（正常路径）
        printCalls++;
        return printCalls === 1 ? { status: 1, stdout: "" } : { status: 0, stdout: "state = running\npid = 48000\n" };
      }
      if (cmd === "launchctl" && a[0] === "bootstrap") return { status: 0, stdout: "" };
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  let printCalls = 0;
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  assert.equal(w.log.spawn.length, 0, "有 agent 就交还 launchd，不自行 spawn");
  assert.ok(w.log.spawnSync.some((s) => s.cmd === "launchctl" && s.args[0] === "bootstrap"), "必须 bootstrap");
  assert.ok(w.outLines.join("\n").includes("bootstrap 重新装载"));
  assert.ok(w.outLines.join("\n").includes(URL));
});

// #97：9091 已在监听但 state 接口挂起 = DSH 正在启动中 → **不裸 spawn**（旧断言 spawn=1 已过期：
// 那正是「活着的 DSH 因 state 超时被误判 dsh-down 再拉一个」的根因），转入等待就绪。
test("#97 回归：9091 已在监听但 state 挂起 → 不裸 spawn，等待就绪 + URL 走 url 文件 + reveal 密码", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED, [join(HOME, ".remote-control", "run-plugin", "url")]: URL + "\n" },
    fetch: async (url, o) => {
      if (url.endsWith("/rc-api/state")) {
        // 模拟凭据缝挂起：state 请求永不返回，直到信号中止（AbortSignal.timeout 会触发 abort）
        return new Promise((resolve, reject) => {
          if (o && o.signal) o.signal.addEventListener("abort", () => reject(new Error("AbortError")));
        });
      }
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" }); // reveal 不碰缝
      throw new Error("unexpected " + url);
    },
    netProbe: async (port) => port === 9091, // 登录服务已监听
    pollTimeoutMs: 60,
    apiTimeoutMs: 60,
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0, "缝挂起不应导致启动失败");
  assert.equal(w.log.spawn.length, 0, "#97：端口已在监听 = 正在启动中，绝不裸 spawn 第二个实例");
  assert.ok(w.outLines.join("\n").includes("不另起实例"), "应说明「不另起实例，等待就绪」");
  const text = w.outLines.join("\n");
  assert.ok(text.includes(URL), "URL 从 url 文件兜底获得");
  assert.ok(text.includes("pw-demo"), "密码走 reveal（不碰缝）");
  assert.ok(text.includes("命令速查表"));
});

test("凭据缝挂起且 9091 未监听 → 按 deadline 超时并给出诊断", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o) => {
      if (url.endsWith("/rc-api/state")) {
        return new Promise((resolve, reject) => {
          if (o && o.signal) o.signal.addEventListener("abort", () => reject(new Error("AbortError")));
        });
      }
      throw new Error("unexpected " + url);
    },
    netProbe: async () => false, // 9091 也一直不监听
    pollTimeoutMs: 60,
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("等待 DSH 就绪超时"));
});

test("toggle 请求超时但服务端完成 → 复查确认后成功，不误报失败", async () => {
  let toggled = false;
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o) => {
      if (url.endsWith("/rc-api/state")) {
        // toggle「挂起」期间 running=false；服务端完成后（abort 触发）state 变为 running+url
        return toggled ? jsonResponse(STATE()) : jsonResponse(STATE({ running: false, url: "" }));
      }
      if (url.endsWith("/rc-api/toggle")) {
        toggled = true; // 服务端其实已完成
        return new Promise((resolve, reject) => {
          if (o && o.signal) o.signal.addEventListener("abort", () => reject(new Error("AbortError")));
        });
      }
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd) => {
      if (cmd === "id") return { status: 0, stdout: "501\n" };
      if (cmd === "launchctl") return { status: 0, stdout: "state = running\npid = 48000\n" };
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" };
    },
    pollTimeoutMs: 60,
    toggleTimeoutMs: 60,
    netProbe: async (port) => port === 9091, // state 正常响应（running 由 mock 控制）
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0, "客户端超时不应误报失败——服务端已完成");
  const text = w.outLines.join("\n");
  assert.ok(text.includes("复查确认"), "应有复查确认输出");
  assert.ok(text.includes(URL) && text.includes("pw-demo"));
});

test("readPatchEntry：entry 级 enabled 优先于 config 级；config 级兜底；缺失=false", () => {
  const mk = (text) => createDeps({
    readFileSync: (p) => {
      if (p !== PATCH_FILE || text === null) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
      return text;
    },
    existsSync: () => false, homedir: () => HOME, env: {},
  });
  assert.equal(readPatchEntry(mk(null), PATCH_FILE).enabled, false, "文件不存在 = 未打开");
  assert.equal(readPatchEntry(mk(PATCH_ENABLED), PATCH_FILE).enabled, true, "config 级兜底");
  const entryLevel = readPatchEntry(mk("- id: dsh-remote\n  enabled: true\n  config:\n    enabled: false\n"), PATCH_FILE);
  assert.equal(entryLevel.enabled, true, "entry 级优先");
  assert.equal(readPatchEntry(mk("- id: dsh-remote\n  name: x\n"), PATCH_FILE).enabled, false, "enabled 键缺失 = 未打开");
});

test("detectState：三态返回值与探测顺序（包 → enabled → API）", async () => {
  const off = makeWorld({ dirs: [] });
  assert.equal((await detectState(off.deps)).state, "not-installed");
  const dis = makeWorld({ files: { [PATCH_FILE]: PATCH_DISABLED } });
  assert.equal((await detectState(dis.deps)).state, "disabled");
  const down = makeWorld({ files: { [PATCH_FILE]: PATCH_ENABLED } }); // fetch 默认拒绝 = API 不通
  assert.equal((await detectState(down.deps)).state, "dsh-down");
  const up = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url) => jsonResponse(STATE()),
  });
  const st = await detectState(up.deps);
  assert.equal(st.state, "ready");
  assert.equal(st.apiState.url, URL);
});

// ---------- 本机入口（v0.5.2 新增）：token 提取 / 探测 / 自动开浏览器 ----------

const CLI_LOG = join(HOME, ".dsh", "logs", "dsh-web.cli.out.log");
const LAUNCHD_LOG = join(HOME, ".dsh", "logs", "dsh-web.launchd.out.log");
const LOCAL_URL = "http://127.0.0.1:3080/?token=j155ltVesdHo0jOy7RV2F07GQ2WT4q6aNAVB2FX3cfc";
const LOCAL_URL_NEW = "http://127.0.0.1:3080/?token=eXm9XDbkcvPYYcBjwUYakhwxoUOEe0zFctsQA3kPtkw";

test("extractLocalEntry：多条 token 行取最后一条（最新启动）", () => {
  const log = [
    "dsh web: http://127.0.0.1:3080/?token=oldAAA",
    "其他无关行",
    "dsh web: " + LOCAL_URL,
  ].join("\n");
  assert.equal(extractLocalEntry(log), LOCAL_URL);
});

test("extractLocalEntry：没有 token 行 → null；只认 3080 端口", () => {
  assert.equal(extractLocalEntry("毫无关系"), null);
  assert.equal(extractLocalEntry(""), null);
  assert.equal(extractLocalEntry("http://127.0.0.1:4080/?token=abc"), null, "4080 是密码门，不是 DSH 入口");
});

test("extractLocalEntry：token 字符集边界（下划线/连字符算 token，空格截断）", () => {
  const url = extractLocalEntry("dsh web: http://127.0.0.1:3080/?token=aBc_X-y9 trailing");
  assert.equal(url, "http://127.0.0.1:3080/?token=aBc_X-y9");
});

test("start：日志里有活 token → 打印本机入口 + 自动开浏览器（open 命令带 URL）", async () => {
  const w = makeWorld({
    files: {
      [PATCH_FILE]: PATCH_ENABLED,
      [CLI_LOG]: "dsh web: " + LOCAL_URL + "\n",
    },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
    probeUrl: async (u) => u === LOCAL_URL,
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  const text = w.outLines.join("\n");
  assert.ok(text.includes("🌐 本机入口：" + LOCAL_URL), "输出含本机入口：" + text);
  assert.ok(text.includes("已在浏览器打开"));
  const opener = browserOpener(process.platform);
  const openCall = w.log.spawn.find((c) => c.cmd === opener);
  assert.ok(openCall, "应调用 " + opener + " 打开浏览器（实际 spawn：" + JSON.stringify(w.log.spawn.map((c) => c.cmd)) + "）");
  assert.deepEqual(openCall.args, [LOCAL_URL]);
  assert.ok(openCall.errorHandlers >= 1, "open 的 child 必须挂 error 监听（ENOENT 异步事件无人接 = uncaughtException，复审 P1-2）");
});

test("start：日志里只有旧 token，本实例 token 稍后才出现 → 预算内轮询探测到（复审 P1-1）", async () => {
  const files = {
    [PATCH_FILE]: PATCH_ENABLED,
    [CLI_LOG]: "dsh web: http://127.0.0.1:3080/?token=staleOLD\n",
    ["mtime:" + CLI_LOG]: 100,
  };
  // 第一次探测失败后，让新 token 行出现（模拟 DSH 稍后落盘 + mtime 更新）。
  // 在 probe 首次调用时同步变异：makeWorld 的 sleep 是注入时钟（零真实耗时），
  // setTimeout 这种真实宏任务赶在 runCommand 结束前触发不了。
  // 注意必须改 w.files（makeWorld 内部的 Map）——传入的普通对象只是初始化副本。
  let probed = false;
  let w;
  const probeUrl = async (u) => {
    if (!probed) {
      probed = true;
      w.files.set(CLI_LOG, w.files.get(CLI_LOG) + "dsh web: " + LOCAL_URL_NEW + "\n");
      w.files.set("mtime:" + CLI_LOG, 200);
    }
    return u === LOCAL_URL_NEW;
  };
  w = makeWorld({
    files,
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
    // 只认新 token（旧 token 探测失败 → 轮询等本实例的 token 行落盘）
    probeUrl,
    statMTimeMs: (p) => w.files.get("mtime:" + p) ?? 0,
    localEntryWaitMs: 3000,
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  const text = w.outLines.join("\n");
  assert.ok(text.includes("本机入口：" + LOCAL_URL_NEW), "预算内应轮询到新 token：" + text);
  assert.ok(!text.includes("staleOLD"), "不得打印旧 token");
});

test("start：token 探测失败（旧 token 已失效）→ 不开浏览器、不打印假入口", async () => {
  const w = makeWorld({
    files: {
      [PATCH_FILE]: PATCH_ENABLED,
      [CLI_LOG]: "dsh web: http://127.0.0.1:3080/?token=staleAAA\n",
    },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
    probeUrl: async () => false, // 全部候选都探测失败
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0, "本机入口只是附加项：探测失败不得让 start 失败");
  const text = w.outLines.join("\n");
  assert.ok(!text.includes("staleAAA"), "绝不打印探测失败的 token：" + text);
  assert.ok(text.includes("未能从启动日志确认"));
  assert.ok(!w.log.spawn.some((c) => c.cmd === browserOpener(process.platform)), "不得打开浏览器");
});

test("start：launchd 日志 mtime 更新 → 优先采用 launchd 的 token（当前实例由 launchd 管理）", async () => {
  const w = makeWorld({
    files: {
      [PATCH_FILE]: PATCH_ENABLED,
      [CLI_LOG]: "dsh web: " + LOCAL_URL + "\n", // 旧 CLI 实例
      [LAUNCHD_LOG]: "dsh web: " + LOCAL_URL_NEW + "\n", // 当前 launchd 实例
      ["mtime:" + CLI_LOG]: 100,
      ["mtime:" + LAUNCHD_LOG]: 200,
    },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
    probeUrl: async (u) => u === LOCAL_URL_NEW,
  });
  await runCommand([], w.deps);
  const text = w.outLines.join("\n");
  assert.ok(text.includes(LOCAL_URL_NEW), "应采用 mtime 更新的 launchd 日志 token");
  assert.ok(!text.includes(LOCAL_URL + "\n") || !text.includes("本机入口：" + LOCAL_URL), "不得打印旧实例 token");
});

test("start：openBrowser 关闭（无 GUI 环境）→ 打印本机入口但不调 open", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED, [CLI_LOG]: "dsh web: " + LOCAL_URL + "\n" },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
    probeUrl: async () => true,
    openBrowser: false,
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  const text = w.outLines.join("\n");
  assert.ok(text.includes("🌐 本机入口：" + LOCAL_URL));
  assert.ok(!text.includes("已在浏览器打开"));
  assert.ok(!w.log.spawn.some((c) => c.cmd === browserOpener(process.platform)));
});

test("dsh-web url：同时打印本机入口与公网入口", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED, [CLI_LOG]: "dsh web: " + LOCAL_URL + "\n" },
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      throw new Error("unexpected " + url);
    },
    probeUrl: async () => true,
  });
  const code = await runCommand(["url"], w.deps);
  assert.equal(code, 0);
  const text = w.outLines.join("\n");
  assert.ok(text.includes("🌐 本机入口：" + LOCAL_URL));
  assert.ok(text.includes(URL), "公网入口仍在：" + text);
});

// ---------- #97：start 不重复拉 DSH（launchd job / 互斥锁 / 端口预检） ----------

test("#97 回归：launchd job 存在但未运行 → kickstart 交给 launchd，绝不裸 spawn", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) return n === 1 ? Promise.reject(new Error("ECONNREFUSED")) : jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd, a) => {
      if (cmd === "id") return { status: 0, stdout: "501\n" };
      if (cmd === "launchctl" && a[0] === "print") return { status: 0, stdout: "state = not running\n" };
      if (cmd === "launchctl" && a[0] === "kickstart") return { status: 0, stdout: "" };
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  assert.equal(w.log.spawn.length, 0, "#97：job 存在时绝不裸 spawn（否则与 KeepAlive 双实例抢端口）");
  assert.ok(w.log.spawnSync.some((s) => s.cmd === "launchctl" && s.args[0] === "kickstart"), "必须 kickstart 让 launchd 拉起");
  assert.ok(w.outLines.join("\n").includes("kickstart"), "应说明交给 launchd");
});

test("#97 回归：kickstart 失败 → 如实报错退出非零，仍不裸 spawn", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    spawnSync: (cmd, a) => {
      if (cmd === "id") return { status: 0, stdout: "501\n" };
      if (cmd === "launchctl" && a[0] === "print") return { status: 0, stdout: "state = not running\n" };
      if (cmd === "launchctl" && a[0] === "kickstart") return { status: 1, stdout: "", stderr: "Could not find service" };
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 1);
  assert.equal(w.log.spawn.length, 0, "kickstart 失败也不裸拉第二个实例");
  assert.ok(w.errLines.join("\n").includes("kickstart 失败"));
  assert.ok(w.errLines.join("\n").includes("Could not find service"), "要带 launchctl 诊断");
});

test("#97 回归：另一个 start 持有锁且持有者存活 → 不重复拉起，转入等待就绪", async () => {
  const LOCK = join(RUN_DIR, "dsh-start.lock");
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED, [LOCK]: JSON.stringify({ pid: 4242, createdAt: 1 }) },
    openSync: (p) => {
      if (p === LOCK) { const e = new Error("EEXIST " + p); e.code = "EEXIST"; throw e; }
      return 11;
    },
    spawnSync: (cmd) => {
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      if (cmd === "ps") return { status: 0, stdout: "  PID TTY\n   4242 ?\n" }; // 锁持有者还活着
      return { status: 1, stdout: "" };
    },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) return n === 1 ? Promise.reject(new Error("ECONNREFUSED")) : jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  assert.equal(w.log.spawn.length, 0, "并发 start：绝不各拉一个 DSH");
  assert.ok(w.outLines.join("\n").includes("另一个 dsh-web start 正在进行"));
  assert.ok(!w.log.rms.includes(LOCK), "不是自己创建的锁不能删");
});

test("#97 回归：陈旧锁（持有者已死）→ 清掉重试获取，正常拉起一个实例", async () => {
  const LOCK = join(RUN_DIR, "dsh-start.lock");
  let w;
  w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED, [LOCK]: JSON.stringify({ pid: 99999, createdAt: 1 }) },
    openSync: (p) => {
      if (p === LOCK && w.files.has(LOCK)) { const e = new Error("EEXIST " + p); e.code = "EEXIST"; throw e; }
      return 11;
    },
    spawnSync: (cmd) => {
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" }; // ps：持有者 99999 已死
    },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) return n === 1 ? Promise.reject(new Error("ECONNREFUSED")) : jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  assert.ok(w.log.rms.includes(LOCK), "死锁必须清掉再重试");
  assert.equal(w.log.spawn.length, 1, "清锁后正常拉起一个实例");
});

// ---------- #97：幂等 toggle ----------

test("#97 回归：隧道 running=false 但 enabled=true → 发幂等 {enabled:true}，绝不翻转", async () => {
  const bodies = [];
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o) => {
      if (url.endsWith("/rc-api/state")) {
        // 第一次 = 探测：持久化 enabled=true 但隧道在崩溃退避窗里（running=false）
        return bodies.length > 0 ? jsonResponse(STATE()) : jsonResponse(STATE({ running: false, url: "", enabled: true }));
      }
      if (url.endsWith("/rc-api/toggle")) { bodies.push(o && o.body); return jsonResponse({ ok: true, enabled: true }); }
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  assert.equal(bodies.length, 1, "恰好发一次");
  assert.deepEqual(JSON.parse(bodies[0]), { enabled: true }, "必须是幂等 body——无 body 的翻转语义会把 enabled 翻成 false 停掉隧道");
});

test("#97 回归：stop 停隧道发幂等 {enabled:false}", async () => {
  let toggleBody = null;
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o) => {
      if (url.endsWith("/rc-api/state")) return jsonResponse(STATE());
      if (url.endsWith("/rc-api/toggle")) { toggleBody = o && o.body; return jsonResponse({ ok: true, enabled: false }); }
      if (url.endsWith("/rc-api/shutdown-notify")) return jsonResponse({ ok: true });
      throw new Error("unexpected " + url);
    },
    spawnSync: (cmd) => {
      if (cmd === "lsof") return { status: 1, stdout: "" }; // 三端口无监听
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(toggleBody), { enabled: false }, "必须是幂等 body");
});

// ---------- #97：日志权限 + 启动记录 ----------

test("#97 回归：日志目录 0700 / 日志文件 0600，并原子写 dsh.json 启动记录", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    fetch: async (url, o, n) => {
      if (url.endsWith("/rc-api/state")) return n === 1 ? Promise.reject(new Error("ECONNREFUSED")) : jsonResponse(STATE());
      if (url.endsWith("/rc-api/reveal")) return jsonResponse({ password: "pw-demo" });
      throw new Error("unexpected " + url);
    },
  });
  const code = await runCommand([], w.deps);
  assert.equal(code, 0);
  const logDir = join(HOME, ".dsh", "logs");
  const mkdir = w.log.mkdirs.find((m) => m.p === logDir);
  assert.ok(mkdir, "必须建日志目录");
  assert.equal(mkdir.o.mode, 0o700, "日志目录 0700（日志里有 ?token= 免登录入口）");
  const outOpen = w.log.opens.find((o) => String(o.p).endsWith("dsh-web.cli.out.log"));
  assert.equal(outOpen.m, 0o600, "日志文件必须 0600 打开");
  assert.ok(w.log.chmods.some((c) => String(c.p).endsWith("dsh-web.cli.out.log") && c.m === 0o600), "已有日志也要 chmod 收紧");
  // dsh.json：tmp（0600）→ rename 原子生效 → chmod 0600
  const recPath = join(RUN_DIR, "dsh.json");
  assert.ok(w.log.writes.some((x) => x.p === recPath + ".tmp" && x.o.mode === 0o600), "必须先写 .tmp 且 0600");
  assert.ok(w.log.renames.some((r) => r.a === recPath + ".tmp" && r.b === recPath), "再 rename（读者看不到半截 JSON）");
  const rec = JSON.parse(w.files.get(recPath));
  assert.equal(rec.version, 1);
  assert.equal(rec.pid, 4242);
  assert.equal(rec.dshBin, TRUSTED_DSH);
  assert.deepEqual(rec.argv, [TRUSTED_DSH, "web", "--no-open"]);
  assert.ok(w.log.chmods.some((c) => c.p === recPath && c.m === 0o600), "启动记录 0600");
});

// ---------- #36：DSH 身份判定（--profile web 官方形态） ----------

test("#36：isDshArgv 认官方 --profile web 形态与 node launcher flags，且不放宽任意路径", () => {
  const deps = createDeps({
    homedir: () => HOME,
    env: {},
    existsSync: () => false,
    realpathSync: (p) => p,
    spawnSync: (cmd) => (cmd === "which" ? { status: 0, stdout: TRUSTED_DSH + "\n" } : { status: 1, stdout: "" }),
  });
  // 认：web / --profile web / --profile=web / 无参
  assert.equal(isDshArgv(deps, ["node", TRUSTED_DSH, "web", "--no-open"]), true);
  assert.equal(isDshArgv(deps, ["node", TRUSTED_DSH, "--profile", "web", "--no-open"]), true, "报告里的真实形态");
  assert.equal(isDshArgv(deps, ["node", TRUSTED_DSH, "--profile=web"]), true);
  assert.equal(isDshArgv(deps, ["node", TRUSTED_DSH]), true, "无参默认 profile 仍是 DSH");
  // 认：解释器自己的 CLI flags 在入口脚本之前（不是入口，必须跳过）
  assert.equal(isDshArgv(deps, ["node", "--max-old-space-size=512", TRUSTED_DSH, "--profile", "web"]), true);
  assert.equal(isDshArgv(deps, ["node", "-r", "/tmp/preload.js", TRUSTED_DSH, "web"]), true);
  assert.equal(isDshArgv(deps, [TRUSTED_DSH, "web", "--no-open"]), true, "直接执行 dsh 入口");
  // 不认：任意路径同名脚本 / flag 当子命令 / 别的子命令 / 空
  assert.equal(isDshArgv(deps, ["node", "/tmp/dsh", "web"]), false, "任意路径 dsh 不算");
  assert.equal(isDshArgv(deps, ["python", "/tmp/dsh", "web"]), false);
  assert.equal(isDshArgv(deps, ["bash", "/tmp/dsh", "web"]), false);
  assert.equal(isDshArgv(deps, ["python", "worker.py", "dsh", "--port", "3080"]), false);
  assert.equal(isDshArgv(deps, ["node", TRUSTED_DSH, "--flag", "web"]), false, "--flag 不是子命令位");
  assert.equal(isDshArgv(deps, ["node", TRUSTED_DSH, "help"]), false, "别的子命令不算");
  assert.equal(isDshArgv(deps, ["node", TRUSTED_DSH, "--profile", "other"]), false, "别的 profile 不算");
  assert.equal(isDshArgv(deps, []), false);
});

