import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createDeps, runCommand } from "../bin/dsh-web.mjs";

const HOME = "/lh";
const RUN_DIR = join(HOME, ".remote-control", "run-plugin");
const LOCK = join(RUN_DIR, "dsh-start.lock");
const TRUSTED_DSH = "/usr/local/bin/dsh";
const PLUGIN_DIR = join(HOME, ".dsh", "profiles", "web", "node_modules", "@oh-summy", "dsh-remote");
const PATCH_FILE = join(HOME, ".dsh", "profiles", "web", "cordis.patch.yml");

function makeLockWorld(opts = {}) {
  const files = new Map([[PATCH_FILE, "- id: dsh-remote\n  name: \"@oh-summy/dsh-remote\"\n  config:\n    enabled: true\n"], ...(opts.initialFiles || [])]);
  const fdMap = new Map();
  let nextFd = 10;
  const log = { spawn: [], rms: [], writes: [], opens: [] };
  const outLines = [];
  const clock = { now: 1000 };
  let readHook = opts.readFileSyncHook || null;
  const deps = createDeps({
    homedir: () => HOME,
    env: {},
    existsSync: (p) => files.has(p) || p === PLUGIN_DIR,
    readFileSync: (p) => {
      if (readHook) { const r = readHook(p); if (r !== undefined) return r; }
      if (!files.has(p)) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
      return files.get(p);
    },
    realpathSync: (p) => p,
    mkdirSync: () => {},
    openSync: (p, f) => {
      log.opens.push({ p, f });
      if (f === "wx" && files.has(p)) { const e = new Error("EEXIST"); e.code = "EEXIST"; throw e; }
      const fd = nextFd++; fdMap.set(fd, p);
      if (f === "wx") files.set(p, "");
      return fd;
    },
    closeSync: (fd) => { fdMap.delete(fd); },
    writeFileSync: (p, data) => {
      log.writes.push({ p, data: String(data) });
      const target = typeof p === "number" ? fdMap.get(p) : p;
      if (target) files.set(target, String(data));
    },
    renameSync: (a, b) => { if (files.has(a)) { files.set(b, files.get(a)); files.delete(a); } },
    rmSync: (p) => { log.rms.push(p); files.delete(p); },
    chmodSync: () => {},
    statMTimeMs: () => clock.now,
    wallNow: () => clock.now,
    now: () => clock.now,
    sleep: async (ms) => { clock.now += ms; },
    procfs: opts.procfs ?? { available: () => false, readDir: () => [], readText: () => "", readLink: () => "" },
    statUid: () => (typeof process.getuid === "function" ? process.getuid() : 0),
    spawn: (cmd, args) => { log.spawn.push({ cmd, args }); return { pid: 4321, unref() {}, on() {} }; },
    spawnSync: (cmd, args) => {
      if (cmd === "which") return { status: 0, stdout: TRUSTED_DSH + "\n" };
      if (cmd === "ps" && String(args || "").includes(String(process.pid))) return { status: 0, stdout: "node\n" };
      return { status: 1, stdout: "" };
    },
    kill: () => {},
    probeUrl: async () => false,
    netProbe: async () => false,
    localEntryWaitMs: 0,
    openBrowser: false,
    startWaitMs: 400,
    startPollStepMs: 20,
    urlWaitMs: 100,
    pollTimeoutMs: 20,
    apiTimeoutMs: 20,
    stateTimeoutMs: 20,
    fetch: async (url) => {
      if (url.endsWith("/rc-api/state")) {
        const ready = files.get("flag:ready") === "1";
        if (!ready) return new Response("no", { status: 503 });
        return new Response(JSON.stringify({ ok: true, running: true, enabled: true, url: "https://ok.trycloudflare.com" }), { status: 200 });
      }
      if (url.endsWith("/rc-api/reveal")) return new Response(JSON.stringify({ password: "pw1234" }), { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    out: (s) => outLines.push(s),
    err: () => {},
  });
  return { deps, files, log, outLines, clock };
}

test("锁 PID 复用：holder 记录的 starttime 与当前进程不符 → 视为死锁并接管（不死等 180s）", async () => {
  const staleLock = JSON.stringify({ pid: 777, token: "dead-tok", createdAt: 1, starttime: "111" }) + "\n";
  const w = makeLockWorld({
    initialFiles: [[LOCK, staleLock], [join(HOME, ".remote-control", "run-plugin", "Caddyfile"), ""]],
    procfs: {
      available: () => true,
      readDir: () => [],
      readText: (p) => {
        if (p === "/proc/777/stat") return "777 (other) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 999999 " + "1 ".repeat(30);
        throw new Error("ENOENT");
      },
      readLink: () => { throw new Error("ENOENT"); },
    },
  });
  w.files.set("flag:ready", "1");
  const code = await runCommand(["start"], w.deps);
  assert.equal(code, 0, "应当接管陈旧锁并完成启动而非死等");
  assert.ok(!w.outLines.join("\n").includes("另一个 dsh-web start 正在进行"), "不得把复用了 PID 的无关进程当作活着的锁持有者");
});

test("释放锁只删自己 token 的锁：持锁期间被其它持有者替换时不删别人的锁", async () => {
  const otherLock = JSON.stringify({ pid: 555, token: "other-owner-token", createdAt: 999 });
  const w = makeLockWorld({
    // 当检测到 reveal 请求被发出（说明马上结束）时，模拟外部进程替换了锁文件
  });
  w.files.set("flag:ready", "1");
  const origFetch = w.deps.fetch;
  w.deps.fetch = async (url, o) => {
    if (String(url).endsWith("/rc-api/reveal")) { w.files.set(LOCK, otherLock); }
    return origFetch(url, o);
  };
  const code = await runCommand(["start"], w.deps);
  assert.equal(code, 0);
  assert.equal(w.files.get(LOCK), otherLock, "属于其它 token 的锁文件必须原样保留");
});

test("偷锁 TOCTOU：判断陈旧后、删除前锁内容已变成新的活锁时不执行 rm，直接转入 waitOnly 等待", async () => {
  const staleRaw = JSON.stringify({ pid: 99999, token: "dead", createdAt: 1 }) + "\n";
  const liveRaw = JSON.stringify({ pid: process.pid, token: "live-other", createdAt: 1001 }) + "\n";
  let lockReads = 0;
  const w = makeLockWorld({
    initialFiles: [[LOCK, staleRaw]],
    readFileSyncHook: (p) => {
      if (p !== LOCK) return undefined;
      lockReads++;
      return lockReads === 1 ? staleRaw : liveRaw; // 第一次返回陈旧内容，第二次起返回别的进程刚写入的活锁
    },
  });
  const code = await runCommand(["start"], w.deps);
  assert.equal(w.log.rms.includes(LOCK), false, "绝不 rm 已经被替换的新锁文件");
  assert.equal(w.log.spawn.length, 0, "发现别人已持有活锁后转为等待，绝不拉起第二个 DSH");
  void code;
});
