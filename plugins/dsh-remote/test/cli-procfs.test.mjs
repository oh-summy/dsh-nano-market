// dsh-web CLI 的 Linux 内核身份链（issue #36）与子进程误杀防线（issue #92）——进程级覆盖。
//
// 全部走注入：deps.procfs 是**内存虚拟 /proc 树**（files/links/uid 三张表），deps.statUid 读虚拟属主。
// 不打真机、不起真进程、不 kill 任何真实进程、不读真实 /proc。
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createDeps, isOwnedHelperArgv, parseProcCmdline, parseProcStat, runCommand } from "../bin/dsh-web.mjs";

const HOME = "/h";
const PATCH_FILE = join(HOME, ".dsh", "profiles", "web", "cordis.patch.yml");
const PLUGIN_DIR = join(HOME, ".dsh", "profiles", "web", "node_modules", "@oh-summy", "dsh-remote");
const RUN_DIR = join(HOME, ".remote-control", "run-plugin");
const TRUSTED_DSH = "/usr/local/bin/dsh";
const UID = typeof process.getuid === "function" ? process.getuid() : 0;

const PATCH_ENABLED = [
  "- id: dsh-remote",
  '  name: "@oh-summy/dsh-remote"',
  "  config:",
  "    enabled: true",
].join("\n");

// ---------- 内存虚拟 /proc 树 ----------

function enoent(p) {
  const e = new Error("ENOENT " + p);
  e.code = "ENOENT";
  return e;
}

// files: 普通文件内容；links: readlink 结果；uid: /proc/<pid> 目录属主
function makeProcTree(initial) {
  const files = new Map(Object.entries(initial.files || {}));
  const links = new Map(Object.entries(initial.links || {}));
  const uid = new Map(Object.entries(initial.uid || {}).map(([k, v]) => [k, Number(v)]));
  const procfs = {
    available: () => true,
    readDir: (p) => {
      const prefix = p.endsWith("/") ? p : p + "/";
      const names = new Set();
      for (const k of [...files.keys(), ...links.keys(), ...uid.keys()]) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (rest) names.add(rest.split("/")[0]);
      }
      if (names.size === 0) throw enoent(p);
      return [...names];
    },
    readText: (p) => {
      if (!files.has(p)) throw enoent(p);
      return files.get(p);
    },
    readLink: (p) => {
      if (!links.has(p)) throw enoent(p);
      return links.get(p);
    },
  };
  return { files, links, uid, procfs };
}

// /proc/<pid>/stat：comm 之后的字段必须与真实内核对齐，
// starttime 是字段 22 = ")" 之后剩余 token 的下标 19。
function statText(pid, comm, state, starttime) {
  const rest = [
    state,          // 0  = 字段 3  state
    "1",            // 1  = 字段 4  ppid
    String(pid),    // 2  = 字段 5  pgrp
    String(pid),    // 3  = 字段 6  session
    "0",            // 4  = 字段 7  tty_nr
    "-1",           // 5  = 字段 8  tpgid
    "4194304",      // 6  = 字段 9  flags
    "100",          // 7  = 字段 10 minflt
    "0",            // 8  = 字段 11 cminflt
    "0",            // 9  = 字段 12 majflt
    "0",            // 10 = 字段 13 cmajflt
    "0",            // 11 = 字段 14 utime
    "0",            // 12 = 字段 15 stime
    "0",            // 13 = 字段 16 cutime
    "0",            // 14 = 字段 17 cstime
    "20",           // 15 = 字段 18 priority
    "0",            // 16 = 字段 19 nice
    "1",            // 17 = 字段 20 num_threads
    "0",            // 18 = 字段 21 itrealvalue
    String(starttime), // 19 = 字段 22 starttime ← 解析器取的就是这个下标
    "0", "0",
  ];
  return pid + " (" + comm + ") " + rest.join(" ") + "\n";
}

const TCP_HEADER = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";

function tcpListen(port, inode, uid) {
  const hex = port.toString(16).toUpperCase().padStart(4, "0");
  return "   0: 0100007F:" + hex + " 00000000:0000 0A 00000000:00000000 00:00000000 00000000 "
    + String(uid).padStart(5) + "        0 " + inode + " 1 0000000000000000 100 0 0 10 0\n";
}

// ---------- 测试世界（全注入） ----------

function makeWorld(opts = {}) {
  const files = new Map(Object.entries(opts.files || {}));
  const dirs = new Set(opts.dirs === undefined ? [PLUGIN_DIR] : opts.dirs);
  const log = { spawn: [], spawnSync: [], fetch: [], kills: [], opens: [], writes: [], renames: [], rms: [], chmods: [], mkdirs: [] };
  const outLines = [], errLines = [];
  const clock = { now: 0 };
  const deps = createDeps({
    homedir: () => HOME,
    env: {},
    existsSync: (p) => files.has(p) || dirs.has(p),
    readFileSync: (p) => {
      if (!files.has(p)) throw enoent(p);
      return files.get(p);
    },
    realpathSync: (p) => p,
    mkdirSync: (p, o) => { log.mkdirs.push({ p, o }); },
    openSync: (p, f, m) => { log.opens.push({ p, f, m }); return 11; },
    closeSync: () => {},
    writeFileSync: (p, data, o) => {
      log.writes.push({ p, data, o });
      if (typeof p === "string") files.set(p, String(data));
    },
    renameSync: (a, b) => { log.renames.push({ a, b }); if (files.has(a)) { files.set(b, files.get(a)); files.delete(a); } },
    rmSync: (p) => { log.rms.push(p); files.delete(p); },
    chmodSync: (p, m) => { log.chmods.push({ p, m }); },
    statUid: opts.statUid ?? (() => { throw enoent("/proc/<pid>"); }),
    procfs: opts.procfs,
    fetch: async (url, o) => {
      log.fetch.push({ url, method: (o && o.method) || "GET" });
      if (!opts.fetch) throw new Error("ECONNREFUSED");
      return opts.fetch(url, o || {}, log.fetch.length);
    },
    spawn: (cmd, args, o) => { log.spawn.push({ cmd, args, o }); return { unref() {}, on() {} }; },
    spawnSync: (cmd, args) => {
      log.spawnSync.push({ cmd, args });
      return opts.spawnSync ? opts.spawnSync(cmd, args, log.spawnSync.length) : { status: 1, stdout: "" };
    },
    kill: (pid, sig) => { log.kills.push({ pid, sig }); if (opts.onKill) opts.onKill(pid, sig); },
    probeUrl: async () => false,
    statMTimeMs: (p) => files.get("mtime:" + p) ?? 0,
    localEntryWaitMs: 0,
    openBrowser: false,
    netProbe: opts.netProbe ?? (async () => false),
    sleep: async (ms) => { clock.now += ms; },
    pollTimeoutMs: 60,
    apiTimeoutMs: 60,
    stateTimeoutMs: 60,
    toggleTimeoutMs: 60,
    wallNow: () => clock.now,
    now: () => clock.now,
    out: (s) => outLines.push(s),
    err: (s) => errLines.push(s),
  });
  return { deps, log, outLines, errLines, clock, files };
}

// lsof 不存在 + which 可信 + launchd 不在管（id -u 失败）
function baseSpawnSync(extra) {
  return (cmd, args) => {
    if (cmd === "lsof") return { error: new Error("spawnSync lsof ENOENT"), status: null, stdout: "" };
    if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
    if (extra) { const r = extra(cmd, args); if (r) return r; }
    return { status: 1, stdout: "" };
  };
}

// ---------- 解析器（fixtures） ----------

test("#36：parseProcStat 用最后一个 ) 定位 comm——comm 含空格/括号时 starttime 不错位", () => {
  const stat = statText(4242, "cloudflared (x)", "S", 777001);
  const p = parseProcStat(stat);
  assert.equal(p.pid, 4242);
  assert.equal(p.comm, "cloudflared (x)", "comm 必须完整保留（含括号）");
  assert.equal(p.state, "S");
  assert.equal(p.starttime, 777001, "starttime 必须取字段 22（) 之后下标 19）");
  // 字段不足 / 无括号 → null（不当成合法进程）
  assert.equal(parseProcStat("1 (x) S 1"), null);
  assert.equal(parseProcStat("no parens here"), null);
  assert.equal(parseProcStat(""), null);
});

test("#36：parseProcCmdline 按 NUL 切分——含空格的路径不被拆散", () => {
  assert.deepEqual(
    parseProcCmdline("/Applications/My App/bin/dsh\0--profile\0web\0--no-open\0"),
    ["/Applications/My App/bin/dsh", "--profile", "web", "--no-open"],
  );
  assert.deepEqual(parseProcCmdline(""), []);
  assert.deepEqual(parseProcCmdline("\0\0"), []);
});

// ---------- #92：助手进程身份（纯函数） ----------

test("#92：isOwnedHelperArgv 只认本插件 RUN_DIR 的参数形状，同名进程一律不认", () => {
  const caddyfile = join(RUN_DIR, "Caddyfile");
  assert.equal(isOwnedHelperArgv(RUN_DIR, "caddy", ["caddy", "run", "--config", caddyfile]), true);
  assert.equal(isOwnedHelperArgv(RUN_DIR, "caddy", ["/usr/bin/caddy", "run", "--config=" + caddyfile]), true);
  assert.equal(isOwnedHelperArgv(RUN_DIR, "caddy", ["/usr/bin/caddy", "run", "--config", "/home/otheruser/site/Caddyfile"]), false, "别的项目的 Caddyfile");
  assert.equal(isOwnedHelperArgv(RUN_DIR, "caddy", ["caddy", "run"]), false, "没有 --config 不认");
  assert.equal(isOwnedHelperArgv(RUN_DIR, "caddy", ["caddy", "run", "--config"]), false, "--config 缺值不认");
  assert.equal(isOwnedHelperArgv(RUN_DIR, "caddy", []), false, "读不到 argv 不认");
  assert.equal(isOwnedHelperArgv(RUN_DIR, "caddy", ["cloudflared", "run", "--config", caddyfile]), false, "二进制名必须是 caddy");
  assert.equal(
    isOwnedHelperArgv(RUN_DIR, "cloudflared", ["cloudflared", "tunnel", "--url", "http://127.0.0.1:4080", "--no-autoupdate", "--protocol", "http2"]),
    true, "quick 模式按 --url 认",
  );
  assert.equal(
    isOwnedHelperArgv(RUN_DIR, "cloudflared", ["cloudflared", "tunnel", "--config", join(RUN_DIR, "cloudflared-named.yml"), "--no-autoupdate", "run", "t"]),
    true, "named 模式按 RUN_DIR 内的 --config 认",
  );
  assert.equal(
    isOwnedHelperArgv(RUN_DIR, "cloudflared", ["cloudflared", "tunnel", "--config", "/home/u/.cloudflared/config.yml", "run", "other"]),
    false, "用户自己的 tunnel 配置不认",
  );
  assert.equal(isOwnedHelperArgv(RUN_DIR, "cloudflared", ["cloudflared", "tunnel", "login"]), false, "没有 run/--url/--config 不认");
});

// ---------- #36：/proc 端口属主 + 无 lsof 停止 ----------

test("#36：无 lsof 时走 /proc 身份链，成功停止 --profile web 形态的 DSH", async () => {
  const tree = makeProcTree({
    files: {
      "/proc/net/tcp": TCP_HEADER + tcpListen(3080, "900001", UID),
      "/proc/net/tcp6": TCP_HEADER,
      "/proc/4242/stat": statText(4242, "node", "S", 777001),
      "/proc/4242/cmdline": "node\0" + TRUSTED_DSH + "\0--profile\0web\0--no-open\0",
    },
    links: { "/proc/4242/fd/7": "socket:[900001]" },
    uid: { "/proc/4242": UID },
  });
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    procfs: tree.procfs,
    statUid: (p) => { if (!tree.uid.has(p)) throw enoent(p); return tree.uid.get(p); },
    spawnSync: baseSpawnSync(),
    // SIGTERM 后进程真的退出：LISTEN 消失 + /proc/<pid>/stat 消失
    onKill: (pid, sig) => {
      if (sig === "SIGTERM" && pid === 4242) {
        tree.files.set("/proc/net/tcp", TCP_HEADER);
        tree.files.delete("/proc/4242/stat");
      }
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 0, w.errLines.join("\n"));
  assert.deepEqual(w.log.kills.map((k) => ({ pid: k.pid, sig: k.sig })), [{ pid: 4242, sig: "SIGTERM" }], "只对 procfs 认定的属主发 SIGTERM");
  assert.ok(w.outLines.join("\n").includes("DSH 已停止（pid 4242）"));
  assert.equal(w.log.kills.some((k) => k.sig === "SIGKILL"), false, "正常退出不升级 SIGKILL");
});

test("#36：/proc 可用但 uid 不同（别的用户）→ 不认属主、不杀，退出非零", async () => {
  const tree = makeProcTree({
    files: {
      "/proc/net/tcp": TCP_HEADER + tcpListen(3080, "900001", UID + 1),
      "/proc/net/tcp6": TCP_HEADER,
      "/proc/4242/stat": statText(4242, "node", "S", 777001),
      "/proc/4242/cmdline": "node\0" + TRUSTED_DSH + "\0web\0",
    },
    links: { "/proc/4242/fd/7": "socket:[900001]" },
    uid: { "/proc/4242": UID + 1 },
  });
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    procfs: tree.procfs,
    statUid: (p) => { if (!tree.uid.has(p)) throw enoent(p); return tree.uid.get(p); },
    spawnSync: baseSpawnSync(),
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 1, "无法唯一确认属主 = 侦察失败，绝不报成功");
  assert.equal(w.log.kills.length, 0, "别的用户的进程一个都不杀");
});

test("#36：lsof 与 /proc 都不可用 → 仍 fail closed 拒绝终止", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    procfs: { available: () => false, readDir: () => [], readText: () => { throw enoent("/proc"); }, readLink: () => { throw enoent("/proc"); } },
    spawnSync: baseSpawnSync(),
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 1);
  assert.ok(w.errLines.join("\n").includes("无法确认端口"));
  assert.equal(w.log.kills.length, 0);
});

// ---------- #36：启动记录 dsh.json 兜底 ----------

test("#36：端口属主不唯一（/proc 判 error）时，按 dsh.json 启动记录复核后精确停止", async () => {
  const tree = makeProcTree({
    files: {
      // 两个进程都 LISTEN 3080（SO_REUSEPORT 场景）→ 端口属主不唯一
      "/proc/net/tcp": TCP_HEADER + tcpListen(3080, "900001", UID) + tcpListen(3080, "900002", UID),
      "/proc/net/tcp6": TCP_HEADER,
      "/proc/4242/stat": statText(4242, "node", "S", 777001),
      "/proc/4242/cmdline": "node\0" + TRUSTED_DSH + "\0web\0--no-open\0",
      "/proc/5151/stat": statText(5151, "node", "S", 777002),
      "/proc/5151/cmdline": "node\0" + TRUSTED_DSH + "\0web\0--no-open\0",
    },
    links: { "/proc/4242/fd/7": "socket:[900001]", "/proc/5151/fd/3": "socket:[900002]" },
    uid: { "/proc/4242": UID, "/proc/5151": UID },
  });
  const w = makeWorld({
    files: {
      [PATCH_FILE]: PATCH_ENABLED,
      // CLI 自己拉起 DSH 时写的启动记录（tmp+rename 的原子产物）
      [join(RUN_DIR, "dsh.json")]: JSON.stringify({ version: 1, pid: 4242, startedAt: 1, dshBin: TRUSTED_DSH, argv: [TRUSTED_DSH, "web", "--no-open"], starttime: 777001 }),
    },
    procfs: tree.procfs,
    statUid: (p) => { if (!tree.uid.has(p)) throw enoent(p); return tree.uid.get(p); },
    spawnSync: baseSpawnSync(),
    onKill: (pid, sig) => {
      if (sig === "SIGTERM" && pid === 4242) {
        tree.files.set("/proc/net/tcp", TCP_HEADER + tcpListen(3080, "900002", UID));
        tree.files.delete("/proc/4242/stat");
        tree.links.delete("/proc/4242/fd/7");
      }
    },
  });
  const code = await runCommand(["stop"], w.deps);
  // 另一个监听者（pid 5151）不是我们拉起的，绝不动它；端口仍被占 → 终验如实报不干净
  assert.equal(code, 1);
  assert.deepEqual(w.log.kills.map((k) => ({ pid: k.pid, sig: k.sig })), [{ pid: 4242, sig: "SIGTERM" }], "按记录只停自己拉起的那个");
  assert.ok(w.outLines.join("\n").includes("按启动记录"), "应说明走了启动记录身份链");
  assert.ok(w.errLines.join("\n").includes("pid 5151"), "另一个监听者被如实点名，而不是被误杀");
});

test("#36：启动记录指向的 pid 已易主（argv 不再是 dsh）→ 拒绝终止", async () => {
  const tree = makeProcTree({
    files: {
      "/proc/net/tcp": TCP_HEADER + tcpListen(3080, "900001", UID) + tcpListen(3080, "900002", UID),
      "/proc/net/tcp6": TCP_HEADER,
      "/proc/4242/stat": statText(4242, "evil", "S", 999001),
      "/proc/4242/cmdline": "evil-proc\0--took-over\0",
      "/proc/5151/stat": statText(5151, "node", "S", 777002),
      "/proc/5151/cmdline": "node\0" + TRUSTED_DSH + "\0web\0",
    },
    links: { "/proc/4242/fd/7": "socket:[900001]", "/proc/5151/fd/3": "socket:[900002]" },
    uid: { "/proc/4242": UID, "/proc/5151": UID },
  });
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED, [join(RUN_DIR, "dsh.json")]: JSON.stringify({ version: 1, pid: 4242, argv: [TRUSTED_DSH, "web"] }) },
    procfs: tree.procfs,
    statUid: (p) => { if (!tree.uid.has(p)) throw enoent(p); return tree.uid.get(p); },
    spawnSync: baseSpawnSync(),
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 1);
  assert.equal(w.log.kills.length, 0, "记录不可信 → 一个都不杀");
  assert.ok(w.errLines.join("\n").includes("无法确认端口"));
});

// ---------- #36：PID 复用（starttime 变化）→ 不升级 SIGKILL ----------

test("#36：SIGTERM 后 starttime 变化（PID 复用）→ 不发 SIGKILL", async () => {
  const tree = makeProcTree({
    files: {
      "/proc/net/tcp": TCP_HEADER + tcpListen(3080, "900001", UID),
      "/proc/net/tcp6": TCP_HEADER,
      "/proc/4242/stat": statText(4242, "node", "S", 777001),
      "/proc/4242/cmdline": "node\0" + TRUSTED_DSH + "\0web\0--no-open\0",
    },
    links: { "/proc/4242/fd/7": "socket:[900001]" },
    uid: { "/proc/4242": UID },
  });
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    procfs: tree.procfs,
    statUid: (p) => { if (!tree.uid.has(p)) throw enoent(p); return tree.uid.get(p); },
    spawnSync: baseSpawnSync(),
    // 进程没死（还活着），但 starttime 变了 = PID 已被复用
    onKill: (pid, sig) => {
      if (sig === "SIGTERM" && pid === 4242) tree.files.set("/proc/4242/stat", statText(4242, "node", "S", 888002));
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 1, "没停干净就不报成功");
  assert.deepEqual(w.log.kills.map((k) => k.sig), ["SIGTERM"], "PID 复用后绝不升级 SIGKILL");
  assert.ok(w.errLines.join("\n").includes("易主"));
});

test("#36：zombie（state=Z）不算存活 → 不重复发信号，按已停止处理", async () => {
  const tree = makeProcTree({
    files: {
      "/proc/net/tcp": TCP_HEADER,
      "/proc/net/tcp6": TCP_HEADER,
      "/proc/4242/stat": statText(4242, "node", "Z", 777001),
      "/proc/4242/cmdline": "node\0" + TRUSTED_DSH + "\0web\0",
    },
    uid: { "/proc/4242": UID },
  });
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED },
    procfs: tree.procfs,
    statUid: (p) => { if (!tree.uid.has(p)) throw enoent(p); return tree.uid.get(p); },
    spawnSync: baseSpawnSync(),
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 0, "zombie 等回收，端口无监听即算停干净");
  assert.equal(w.log.kills.length, 0);
});

// ---------- #92：reapChildren 不凭 comm 名误杀 ----------

const CADDY_PID_FILE = join(RUN_DIR, "caddy.pid");

function caddyWorld(tree, { pidFile = CADDY_PID_FILE } = {}) {
  return makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED, [pidFile]: "77\n" },
    procfs: tree.procfs,
    statUid: (p) => { if (!tree.uid.has(p)) throw enoent(p); return tree.uid.get(p); },
    spawnSync: baseSpawnSync((cmd) => (cmd === "ps" ? { status: 0, stdout: "  PID TTY\n   77 ?\n" } : null)),
  });
}

test("#92：同名 caddy 但 --config 指向别的项目 → 一个 kill 都不发", async () => {
  const tree = makeProcTree({
    files: {
      "/proc/net/tcp": TCP_HEADER,
      "/proc/net/tcp6": TCP_HEADER,
      "/proc/77/stat": statText(77, "caddy", "S", 555001),
      "/proc/77/cmdline": "/usr/bin/caddy\0run\0--config\0/home/otheruser/site/Caddyfile\0",
    },
    uid: { "/proc/77": UID },
  });
  const w = caddyWorld(tree);
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 0, w.errLines.join("\n"));
  assert.equal(w.log.kills.length, 0, "PID 复用给同名但不同 --config 的 caddy：绝不杀");
});

test("#92：本插件的 caddy（--config = RUN_DIR/Caddyfile）→ 照常兜底回收", async () => {
  const tree = makeProcTree({
    files: {
      "/proc/net/tcp": TCP_HEADER,
      "/proc/net/tcp6": TCP_HEADER,
      "/proc/77/stat": statText(77, "caddy", "S", 555001),
      "/proc/77/cmdline": "/usr/bin/caddy\0run\0--config\0" + join(RUN_DIR, "Caddyfile") + "\0",
    },
    uid: { "/proc/77": UID },
  });
  const w = caddyWorld(tree);
  const code = await runCommand(["stop"], w.deps);
  assert.deepEqual(w.log.kills.map((k) => ({ pid: k.pid, sig: k.sig })), [{ pid: 77, sig: "SIGTERM" }]);
  assert.equal(code, 1, "打不死（procAlive 仍为真）→ 终验不报成功");
  assert.ok(w.errLines.join("\n").includes("未清理干净"));
});

test("#92：caddy 属主是别的 uid → 不杀", async () => {
  const tree = makeProcTree({
    files: {
      "/proc/net/tcp": TCP_HEADER,
      "/proc/net/tcp6": TCP_HEADER,
      "/proc/77/stat": statText(77, "caddy", "S", 555001),
      "/proc/77/cmdline": "/usr/bin/caddy\0run\0--config\0" + join(RUN_DIR, "Caddyfile") + "\0",
    },
    uid: { "/proc/77": UID + 1 },
  });
  const w = caddyWorld(tree);
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 0);
  assert.equal(w.log.kills.length, 0, "uid 不同 → 绝不动");
});

test("#92：读不到 argv（ps 与 /proc 都没有）→ fail closed 不杀", async () => {
  const w = makeWorld({
    files: { [PATCH_FILE]: PATCH_ENABLED, [CADDY_PID_FILE]: "77\n" },
    procfs: { available: () => false, readDir: () => [], readText: () => { throw enoent("/proc"); }, readLink: () => { throw enoent("/proc"); } },
    spawnSync: (cmd, args) => {
      if (cmd === "lsof") return { status: 1, stdout: "" }; // 端口明确无监听（隔离变量：只测 argv 不可读）
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      if (cmd === "ps" && args.includes("args=")) return { status: 1, stdout: "" }; // argv 读不到
      if (cmd === "ps") return { status: 0, stdout: "  PID TTY\n   77 ?\n" };
      return { status: 1, stdout: "" };
    },
  });
  const code = await runCommand(["stop"], w.deps);
  assert.equal(code, 0);
  assert.equal(w.log.kills.length, 0, "argv 不可读 = 身份不明 = 不杀");
});
