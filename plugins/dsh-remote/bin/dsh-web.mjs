#!/usr/bin/env node
// @oh-summy/dsh-remote — dsh-web CLI（瘦客户端，只用 node 内置，无第三方依赖）
//
// 语义（issue #29 + 补充评论 2026-11-20）：
//   裸 dsh-web = start：后台拉起 DSH（detached，终端可关）→ 起隧道 → 打印 URL + 密码 + 速查表。
//   插件是唯一入口——三态探测（顺序不可调换）：
//     1) 插件包在不在（profile node_modules/@oh-summy/dsh-remote）
//     2) 插件 entry 是否 enabled（profile cordis.patch.yml 的 - id: dsh-remote 块）
//     3) 本机 API 通不通（127.0.0.1:9091/rc-api/state）
//   两个开关不要混：装载开关（entry enabled）决定命令是否存在；
//   隧道运行时开关（插件 settings.json 的 enabled）决定隧道在不在——start 里经 /rc-api/toggle 打开。
// 测试性：fs/fetch/spawn/时钟全部经 deps 注入（createDeps 的 overrides），单测不打真机。

import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import nodeNet from "node:net";
import nodeHttp from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const API_ORIGIN = "http://127.0.0.1:9091";
const DSH_PORT = 3080; // 硬约束：插件 Caddy 上游写死 127.0.0.1:3080，不得改端口
const GATE_PORT = 4080;  // stop 终验对象：caddy 门
const LOGIN_PORT = 9091; // stop 终验对象：登录页/管理 API（随 DSH 进程消失）

// ---------- 命令速查表（每条命令执行完都追加；help 只打印它） ----------

export const COMMANDS = [
  { cmd: "dsh-web", desc: "启动：后台拉起 DSH（终端可关）+ 开隧道，打印本机/公网入口与密码，自动打开浏览器（幂等）" },
  { cmd: "dsh-web help", desc: "只看这张命令速查表" },
  { cmd: "dsh-web stop", desc: "停隧道（本机 API）+ 停 DSH（launchd 在管时卸载 agent，防止 KeepAlive 复活）" },
  { cmd: "dsh-web restart", desc: "重启：stop → start" },
  { cmd: "dsh-web status", desc: "DSH 进程 / 插件装载 / 隧道 / 本机入口 / 通知通道 / 开机自启 agent" },
  { cmd: "dsh-web url", desc: "当前公网入口 URL（附本机入口）" },
  { cmd: "dsh-web password", desc: "访问密码明文（仅本机打印）" },
  { cmd: "dsh-web logs [caddy|cloudflared|access|dsh]", desc: "尾部日志（默认 cloudflared）" },
];

export function renderCheatsheet() {
  const rows = COMMANDS.map((c) => "  " + c.cmd.padEnd(46) + c.desc).join("\n");
  return "\n命令速查表（dsh-web）\n" + rows;
}

// ---------- 可注入依赖 ----------

export function createDeps(overrides = {}) {
  const out = overrides.out ?? ((s) => process.stdout.write(s + "\n"));
  const deps = {
    homedir: overrides.homedir ?? (() => os.homedir()),
    env: overrides.env ?? process.env,
    existsSync: overrides.existsSync ?? ((p) => fs.existsSync(p)),
    readFileSync: overrides.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc)),
    realpathSync: overrides.realpathSync ?? ((p) => fs.realpathSync(p)),
    mkdirSync: overrides.mkdirSync ?? ((p, o) => fs.mkdirSync(p, o)),
    openSync: overrides.openSync ?? ((p, f, m) => fs.openSync(p, f, m)), // mode 透传：日志/锁 0600（#97）
    closeSync: overrides.closeSync ?? ((fd) => fs.closeSync(fd)),
    writeFileSync: overrides.writeFileSync ?? ((p, data, o) => fs.writeFileSync(p, data, o)),
    renameSync: overrides.renameSync ?? ((a, b) => fs.renameSync(a, b)),
    rmSync: overrides.rmSync ?? ((p, o) => fs.rmSync(p, o)),
    chmodSync: overrides.chmodSync ?? ((p, m) => fs.chmodSync(p, m)),
    // /proc/<pid> 目录属主（默认读目录 uid）；注入虚拟 /proc 树时同步注入
    statUid: overrides.statUid ?? ((p) => fs.statSync(p).uid),
    // 墙钟（epoch ms）：启动记录/锁文件的 createdAt 用；与 now()（单调时钟）分开
    wallNow: overrides.wallNow ?? (() => Date.now()),
    // Linux 内核身份链（issue #36）：默认真读 /proc，测试注入内存虚拟树
    procfs: overrides.procfs ?? defaultProcfs(),
    fetch: overrides.fetch ?? fetch,
    spawn: overrides.spawn ?? nodeSpawn, // spawn 原语可注入：单测据此验证 detached 契约
    spawnSync: overrides.spawnSync ?? nodeSpawnSync,
    kill: overrides.kill ?? ((pid, sig) => process.kill(pid, sig)),
    // 本机入口探测：GET 一次。真机实测（2026-11-29）：当前实例 token → 303（有效），
    // 旧/伪造 token → 401（无效）。所以只认 2xx/3xx——401 恰好用来排除历史旧 token。
    probeUrl: overrides.probeUrl ?? ((url) => new Promise((resolve) => {
      const u = new URL(url);
      const req = nodeHttp.request({
        hostname: u.hostname.replace(/^\[|\]$/g, ""), // IPv6 字面量：http.request 要裸 ::1，不能带方括号
        port: u.port || 80,
        path: u.pathname + u.search,
        method: "GET",
        agent: false,
      }, (res) => {
        res.resume();
        const code = res.statusCode || 0;
        resolve(code >= 200 && code < 400);
      });
      const total = setTimeout(() => req.destroy(), 1500); // 总时限（inactivity timeout 不够：慢滴流会挂住）
      req.on("close", () => clearTimeout(total));
      req.on("error", () => resolve(false));
      req.end();
    })),
    statMTimeMs: overrides.statMTimeMs ?? ((p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } }),
    localEntryWaitMs: overrides.localEntryWaitMs ?? 8_000, // 等 token 行出现的预算（DSH 打印 token 早于监听 3080）
    openBrowser: overrides.openBrowser !== undefined ? overrides.openBrowser : true, // start 时自动打开本机入口
    netProbe: overrides.netProbe ?? ((port) => new Promise((resolve) => {
      const s = nodeNet.connect({ port, host: "127.0.0.1" });
      s.once("connect", () => { s.destroy(); resolve(true); });
      s.once("error", () => { s.destroy(); resolve(false); });
      s.setTimeout(1000, () => { s.destroy(); resolve(false); });
    })),
    pollTimeoutMs: overrides.pollTimeoutMs ?? 3000, // 单次状态轮询上限：凭据缝挂起时不吃掉整个等待预算
    toggleTimeoutMs: overrides.toggleTimeoutMs ?? 45_000, // toggle 是命令不是轮询：reapOrphans 等端口+spawn 属合法耗时（实测 >4s）
    sleep: overrides.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    now: overrides.now ?? (() => performance.now()), // 单调时钟：Date.now 会受系统回拨影响
    out,
    err: overrides.err ?? ((s) => process.stderr.write(s + "\n")),
    apiTimeoutMs: overrides.apiTimeoutMs ?? 4000,
    // #97：插件 /rc-api/state 内部串行两次 2500ms 凭据超时（最坏 5s），
    // CLI 的 state 探测预算必须大于它，否则活着的 DSH 会被误判 dsh-down 再拉一个。
    stateTimeoutMs: overrides.stateTimeoutMs ?? 8000,
    startWaitMs: overrides.startWaitMs ?? 180_000, // DSH 冷启动就绪超时（launchd 拉起窗口实测可超 90s）
    startPollStepMs: overrides.startPollStepMs ?? 1000,
    urlWaitMs: overrides.urlWaitMs ?? 50_000, // 等 URL（插件侧 URL_TIMEOUT_MS=45s）
    tailLines: overrides.tailLines ?? 40,
  };
  return deps;
}

// detached + unref：父终端关闭后 DSH 仍存活；stdin ignore，stdout/stderr 落盘。
// spawn 同步异常由调用方（cmdStart）兜底；异步 error（ENOENT/EACCES）在此落地为带指引的错误。
function defaultSpawnDsh(deps, { dshBin, logDir, runDir }) {
  // #97 日志权限加固：dsh-web.cli.out.log 里含 ?token= 免登录入口，
  // 目录 0700 + 文件 0600（已有文件也 chmod 收紧——自定义 DSH_HOME 时不再靠 ~/.dsh 的 0700 兜底）。
  deps.mkdirSync(logDir, { recursive: true, mode: 0o700 });
  try { deps.chmodSync(logDir, 0o700); } catch { /* 已存在目录权限收紧失败不阻断 */ }
  const outLog = path.join(logDir, "dsh-web.cli.out.log");
  const errLog = path.join(logDir, "dsh-web.cli.err.log");
  let outFd = -1, errFd = -1;
  try {
    outFd = deps.openSync(outLog, "a", 0o600);
    errFd = deps.openSync(errLog, "a", 0o600);
    // 已有文件（旧版本 0644 建的）也要收紧：best-effort，chmod 失败绝不连带 start 失败
    for (const f of [outLog, errLog]) { try { deps.chmodSync(f, 0o600); } catch { /* 权限收紧失败不阻断 */ } }
    const argv = [dshBin, "web", "--no-open"];
    const child = deps.spawn(dshBin, argv.slice(1), {
      detached: true,
      stdio: ["ignore", outFd, errFd],
    });
    child.on("error", (e) => {
      deps.err("✗ DSH 后台进程异常退出：" + e.message + "\n" +
        "  下一步：看 " + path.join(logDir, "dsh-web.cli.err.log") + "；或前台跑 dsh web 看真实报错");
    });
    child.unref();
    // #36：CLI 自拉起 DSH 的启动记录（dsh.json）。记录**不是** kill 授权：
    // stop 用它定位候选 pid，仍要逐项复核存活 + 可信 argv（+ starttime）。
    if (runDir) {
      writeDshRecord(deps, { runDir }, {
        version: 1,
        pid: child.pid,
        startedAt: deps.wallNow(),
        dshBin,
        argv,
        starttime: procfsOn(deps) ? procStarttime(deps, child.pid) : null,
      });
    }
    return child;
  } finally {
    if (outFd >= 0) deps.closeSync(outFd); // 子进程已继承 fd，父进程即时关闭无碍
    if (errFd >= 0) deps.closeSync(errFd);
  }
}

// ---------- 本机入口（DSH 带 token 的免登录直连地址） ----------
// DSH web 启动时把入口打在 stdout：`dsh web: http://127.0.0.1:3080/?token=...`。
// CLI 拉起时 stdout 落在 dsh-web.cli.out.log；launchd 管理时落在 dsh-web.launchd.out.log。
// token 每次启动都换 → 必须取**最新**的一条，并探测它真的有响应（历史旧 token 一律不采纳）。
export function extractLocalEntry(logText) {
  const re = new RegExp("http://(?:127\\.0\\.0\\.1|localhost|\\[::1\\]):" + DSH_PORT + "/\\?token=[A-Za-z0-9_-]+", "g");
  let last = null;
  for (const m of String(logText || "").matchAll(re)) last = m[0];
  return last;
}

// 候选排序：mtime 新的日志文件优先（其中最后一条 token 对应当前这次启动）
// memo：mtime 未变直接复用上次读到的内容——日志 append-only 只增不减，轮询不能每次全量读。
function localEntryCandidates(deps, st, memo) {
  const files = [
    path.join(st.dshLogDir, "dsh-web.cli.out.log"),
    path.join(st.dshLogDir, "dsh-web.launchd.out.log"),
  ];
  return files
    .map((f) => {
      const mtime = deps.statMTimeMs(f);
      let text = "";
      if (deps.existsSync(f)) {
        const hit = memo.get(f);
        if (hit && hit.mtime === mtime) text = hit.text;
        else {
          try { text = String(deps.readFileSync(f, "utf8")); } catch { text = ""; } // 读的间隙被删：按空处理
          memo.set(f, { mtime, text });
        }
      }
      return { file: f, mtime, text };
    })
    .sort((a, b) => b.mtime - a.mtime)
    .map((f) => extractLocalEntry(f.text))
    .filter((v, i, arr) => v && arr.indexOf(v) === i);
}

// 解析 + 探测 + （可选）打开浏览器。
// 轮询把「没拿到候选」与「候选探测失败」都算未就绪：DSH 打印 token 行早于监听 3080，
// 日志里已有的旧 token 会探测失败（401），必须等本实例的 token 行出现并探测通过。
// 读文件按 mtime 记忆化：日志 append-only 可达几十 MB，mtime 未变不重读（轮询不烧 CPU/内存）。
export async function resolveLocalEntry(deps, st, { open = deps.openBrowser, waitMs } = {}) {
  const deadline = waitMs ?? deps.localEntryWaitMs;
  const t0 = deps.now();
  const memo = new Map(); // path -> { mtime, text }
  const candidates = () => localEntryCandidates(deps, st, memo);
  for (;;) {
    for (const url of candidates()) {
      if (await deps.probeUrl(url)) {
        if (open) {
          const cmd = browserOpener(process.platform);
          try {
            const child = deps.spawn(cmd, [url], { detached: true, stdio: "ignore" });
            // ENOENT（Linux 无 xdg-open 等）是异步 error 事件：必须有人接，
            // 否则 uncaughtException 把整条 start 半途崩掉（复审 P1-2）
            child.on?.("error", () => {});
            child.unref?.();
          } catch { /* 无 GUI 环境等：不打断 start，本机入口照样打印 */ }
          return { url, opened: true };
        }
        return { url, opened: false };
      }
    }
    if (deps.now() - t0 >= deadline) return null;
    await deps.sleep(500);
  }
}

// 打开浏览器的命令：macOS 用 open，Linux/BSD 用 xdg-open。
// 抽成纯函数：测试不该把平台差异写死（CI 在 ubuntu 上跑，本地是 darwin）。
export function browserOpener(platform) {
  return platform === "darwin" ? "open" : "xdg-open";
}

// ---------- 路径（DSH_HOME 优先，缺省 ~/.dsh） ----------

function paths(deps) {
  const home = deps.homedir();
  const dshHome = deps.env.DSH_HOME || path.join(home, ".dsh");
  const profileDir = path.join(dshHome, "profiles", "web");
  return {
    home,
    dshHome,
    profileDir,
    pluginDir: path.join(profileDir, "node_modules", "@oh-summy", "dsh-remote"),
    patchFile: path.join(profileDir, "cordis.patch.yml"),
    runDir: path.join(home, ".remote-control", "run-plugin"),
    dshLogDir: path.join(dshHome, "logs"),
  };
}

// ---------- 三态探测（顺序不可调换：包 → entry enabled → API） ----------

export function readPatchEntry(deps, patchFile) {
  let text;
  try { text = deps.readFileSync(patchFile, "utf8"); }
  catch { return { found: false, enabled: false, raw: null, reason: "cordis.patch.yml 不存在" }; }
  const lines = text.split("\n");
  let start = -1;
  for (let i = 0; i < lines.length; i++) if (lines[i].trim() === "- id: dsh-remote") { start = i; break; }
  if (start < 0) return { found: false, enabled: false, raw: null, reason: "dsh-remote 块缺失" };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^(\s*)- /.test(lines[i])) { end = i; break; }
  const blockText = lines.slice(start, end).join("\n");
  const grab = (re) => { const m = re.exec(blockText); return m ? m[1].trim() : null; };
  // entry 级 enabled（2 空格缩进）优先；否则认 config 块内的 enabled（≥4 空格缩进）
  const raw = grab(/^[ ]{2}enabled:[ \t]*(\S+)/m) ?? grab(/^[ ]{4,}enabled:[ \t]*(\S+)/m);
  return { found: true, enabled: raw === "true", raw, reason: raw === null ? "enabled 键缺失" : undefined };
}

async function apiCall(deps, pathname, opts = {}) {
  const res = await deps.fetch(API_ORIGIN + pathname, {
    method: opts.method ?? "GET",
    headers: opts.body ? { "Content-Type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(opts.timeoutMs ?? deps.apiTimeoutMs),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

export async function detectState(deps) {
  const p = paths(deps);
  if (!deps.existsSync(p.pluginDir)) return { ...p, state: "not-installed", entry: null, apiState: null };
  const entry = readPatchEntry(deps, p.patchFile);
  if (!entry.enabled) return { ...p, state: "disabled", entry, apiState: null };
  let apiState = null;
  // #97：state 探测预算对齐服务端内部最坏耗时（两次 2500ms 串行），否则慢 state 被误判 dsh-down
  try { apiState = await apiCall(deps, "/rc-api/state", { timeoutMs: deps.stateTimeoutMs }); }
  catch { return { ...p, state: "dsh-down", entry, apiState: null }; }
  return { ...p, state: "ready", entry, apiState };
}

function gateMessages(st) {
  return {
    "not-installed":
      "✗ 插件未安装：找不到 " + st.pluginDir + "\n" +
      "  下一步：dsh plugin --profile web add @oh-summy/dsh-remote（装好后命令随插件物化）",
    "disabled":
      "✗ 插件未打开（entry enabled=false，命令不应存在）\n" +
      "  下一步：Plugins → Nano Market → dsh-remote → 配置 → 打开 enabled，然后重启宿主（dsh-web restart）",
  };
}

// ---------- 进程侦察（stop/status 用） ----------

// ---------- Linux 内核身份链（issue #36） ----------
//
// 为什么需要：无 lsof / 无 procps 的精简容器里两条旧路径全废，只能「无法确认属主 → 拒绝终止」。
// 这里用内核 /proc 作为**可移植**身份链（全程只读）：
//   /proc/net/tcp{,6}（st=0A LISTEN + inode）→ /proc/<pid>/fd（socket:[inode]）→ 属主 pid
//   /proc/<pid>/cmdline（NUL 切分：路径含空格也不失真，不依赖 ps 的空白分词）
//   /proc/<pid>/stat（最后一个 ")" 之后第 22 字段 = starttime，作 PID 复用 token）
// 安全边界（一条都不放宽）：只认同一 uid；zombie(Z) 不算存活；候选 pid 不唯一 → fail closed；
// 任何一环读不到（权限/未挂载）→ 返回 error，绝不当作「没在跑」。
// 注入：deps.procfs（默认走 node:fs 真读 /proc）；deps.statUid（默认 fs.statSync(p).uid）。

function defaultProcfs() {
  return {
    available: () => process.platform !== "darwin" && fs.existsSync("/proc/self/stat"),
    readDir: (p) => fs.readdirSync(p),
    readText: (p) => fs.readFileSync(p, "utf8"),
    readLink: (p) => fs.readlinkSync(p),
  };
}

function procfsOn(deps) {
  try { return !!deps.procfs && deps.procfs.available() === true; } catch { return false; }
}

// cmdline 是 NUL 分隔的 argv（末尾还有一个 NUL）：按 \0 切分并丢空串。
export function parseProcCmdline(text) {
  return String(text || "").split("\0").filter((s) => s.length > 0);
}

// stat 的 comm 字段自带括号且可能含空格/括号本身（如 "(cloudflared (x))"），
// 所以必须用**最后一个 ")"** 定位 comm 结束；其后按空白切分。
// 字段号 → ")" 之后剩余 token 下标：3=state(0) … 22=starttime(19)。
// 逐个对齐：state3 ppid4 pgrp5 session6 tty_nr7 tpgid8 flags9 minflt10 cminflt11
// majflt12 cmajflt13 utime14 stime15 cutime16 cstime17 priority18 nice19
// num_threads20 itrealvalue21 starttime22 → 下标 19。
export function parseProcStat(text) {
  const s = String(text || "");
  const open = s.indexOf("(");
  const close = s.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const pid = parseInt(s.slice(0, open).trim(), 10);
  const comm = s.slice(open + 1, close);
  const rest = s.slice(close + 1).trim().split(/\s+/);
  if (!Number.isFinite(pid) || pid <= 0 || rest.length < 20) return null;
  const starttime = parseInt(rest[19], 10);
  if (!Number.isFinite(starttime)) return null;
  return { pid, comm, state: rest[0], starttime };
}

function procStat(deps, pid) {
  try { return parseProcStat(String(deps.procfs.readText("/proc/" + pid + "/stat"))); } catch { return null; }
}

function procStarttime(deps, pid) {
  const s = procStat(deps, pid);
  return s ? s.starttime : null;
}

function currentUid() {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

// 属主 uid：先读 /proc/<pid> 目录属主，读不到再看 status 的 Uid: 行；都读不到 → null
function procUid(deps, pid) {
  try {
    const u = Number(deps.statUid("/proc/" + pid));
    if (Number.isFinite(u)) return u;
  } catch { /* 继续用 status */ }
  try {
    const m = /^Uid:\s+(\d+)/m.exec(String(deps.procfs.readText("/proc/" + pid + "/status")));
    return m ? parseInt(m[1], 10) : null;
  } catch { return null; }
}

function procPids(deps) {
  let names;
  try { names = deps.procfs.readDir("/proc"); } catch { return []; }
  return names.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n > 0);
}

// 属主核对：能读到 uid 就必须等于当前 uid；读不到 → 视为不可信（fail closed）
function procOwnedByMe(deps, pid) {
  const uid = procUid(deps, pid);
  const me = currentUid();
  return uid !== null && me !== null && uid === me;
}

// 该 pid 持有的 socket inode 集合（/proc/<pid>/fd/* 的 readlink）
function procSocketInodes(deps, pid) {
  const out = new Set();
  let fds;
  try { fds = deps.procfs.readDir("/proc/" + pid + "/fd"); } catch { return out; } // 权限不足：当作没有
  for (const fd of fds) {
    let link;
    try { link = deps.procfs.readLink("/proc/" + pid + "/fd/" + fd); } catch { continue; }
    const m = /^socket:\[(\d+)\]$/.exec(String(link).trim());
    if (m) out.add(m[1]);
  }
  return out;
}

// 端口 LISTEN 的 socket inode 集合；ok=false = 无法确认（procfs 未挂载/权限不足）
function listenInodes(deps, port) {
  const hex = port.toString(16).toUpperCase().padStart(4, "0");
  const inodes = new Set();
  let readable = 0, failed = false;
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let text;
    try { text = String(deps.procfs.readText(file)); readable++; }
    catch (e) {
      // IPv6 关闭时 tcp6 可能真的不存在：跳过该文件；其余错误（EACCES/EPERM）按侦察失败
      if (e && e.code === "ENOENT") continue;
      failed = true;
      continue;
    }
    for (const line of text.split("\n")) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 10 || !/^\d+:$/.test(cols[0] || "")) continue; // 跳过表头与异常行
      const localPort = (cols[1] || "").split(":")[1];
      if (localPort !== hex) continue;
      if (cols[3] !== "0A") continue; // 0A = TCP_LISTEN
      if (!/^\d+$/.test(cols[9] || "") || cols[9] === "0") continue;
      inodes.add(cols[9]);
    }
  }
  if (failed || readable === 0) return { ok: false, inodes };
  return { ok: true, inodes };
}

// 端口监听属主（/proc 降级链）：唯一候选才认，0 个或多个一律 error
function portOwnerProcfs(deps, port) {
  const listen = listenInodes(deps, port);
  if (!listen.ok) return { state: "error", pid: 0 };
  if (listen.inodes.size === 0) return { state: "none", pid: 0 };
  const owners = [];
  for (const pid of procPids(deps)) {
    if (!procOwnedByMe(deps, pid)) continue;
    const mine = procSocketInodes(deps, pid);
    for (const ino of mine) if (listen.inodes.has(ino)) { owners.push(pid); break; }
  }
  if (owners.length !== 1) return { state: "error", pid: 0 }; // 无法唯一确认 = 侦察失败
  return { state: "found", pid: owners[0] };
}

// 指定 pid 是否真的在监听该端口（启动记录定位候选 pid 后的复核）
function procListensOn(deps, pid, port) {
  if (!procfsOn(deps)) return false;
  const listen = listenInodes(deps, port);
  if (!listen.ok || listen.inodes.size === 0) return false;
  const mine = procSocketInodes(deps, pid);
  for (const ino of mine) if (listen.inodes.has(ino)) return true;
  return false;
}

// 返回 { state: "none" | "found" | "error", pid }：区分「无监听」和「侦察失败」——
// 侦察失败绝不当成「没在跑」（否则 stop 会静默放过真 DSH）。
// 降级链：lsof →（lsof 不可用）Linux /proc；两者都不可用 = error。
function portOwner(deps, port) {
  const r = deps.spawnSync("lsof", ["-nP", "-ti", "tcp:" + port, "-sTCP:LISTEN"], { encoding: "utf8" });
  if (!r.error) {
    if (r.status === 0) {
      const line = (r.stdout || "").split("\n").map((s) => s.trim()).filter(Boolean)[0];
      const pid = line ? parseInt(line, 10) : 0;
      return { state: Number.isFinite(pid) && pid > 0 ? "found" : "none", pid };
    }
    if (r.status === 1) return { state: "none", pid: 0 }; // 明确的「无匹配」（lsof -t 无命中退出码 1）
  }
  // lsof 不可用（ENOENT / 权限 / 其它退出码）→ Linux 内核链降级
  if (procfsOn(deps)) return portOwnerProcfs(deps, port);
  return { state: "error", pid: 0 }; // 两条链都不可用 = 侦察失败，绝不当作无监听
}

// 精确 argv：优先 /proc/<pid>/cmdline（NUL 切分，路径含空格也不失真），
// 退回受控 ps 输出（ps 按空白分词，是次优路径）。
function procArgv(deps, pid) {
  if (procfsOn(deps)) {
    try {
      const argv = parseProcCmdline(deps.procfs.readText("/proc/" + pid + "/cmdline"));
      if (argv.length > 0) return argv;
    } catch { /* 读不到（权限/进程已退出）→ 走 ps */ }
  }
  const r = deps.spawnSync("ps", ["-p", String(pid), "-o", "args="], { encoding: "utf8" });
  return String(r.stdout || "").trim().split(/\s+/).filter(Boolean);
}

function procArgs(deps, pid) {
  return procArgv(deps, pid).join(" ");
}

function procAlive(deps, pid) {
  if (procfsOn(deps)) {
    let stat = null;
    try { stat = parseProcStat(String(deps.procfs.readText("/proc/" + pid + "/stat"))); }
    catch (e) { if (e && e.code === "ENOENT") return false; /* 其它错误（权限）→ 走 ps */ }
    if (stat) return stat.state !== "Z"; // zombie = 已经死了（等回收），不算存活
  }
  const r = deps.spawnSync("ps", ["-p", String(pid)], { encoding: "utf8" });
  return r.status === 0 && (r.stdout || "").split("\n").length > 1;
}

// DSH 身份判定（收紧版）：不搜整行命令行，核对真实可执行入口——
// 解释器（node 等）后面那个 token 才是入口；入口必须是 dsh 可执行文件
// （basename === "dsh"，或路径在 @deepseek-ai/dsh 包内），且带 web 子命令（或不带任何参数）。
// 反例 "python worker.py dsh --port 3080" 的入口是 worker.py → 不判为 DSH。
const INTERPRETERS = new Set(["node", "nodejs", "deno", "bun", "python", "python3", "bash", "sh"]);

// 可信 DSH 入口集合：which dsh 与 ~/.npm-global/bin/dsh 的 realpath。
// 身份判定只认「与可信入口 realpath 相等」的进程——任意路径下 basename 叫 dsh 的脚本不算。
function trustedDshPaths(deps) {
  const trusted = new Set();
  const r = deps.spawnSync("which", ["dsh"], { encoding: "utf8" });
  if (r.status === 0) {
    const p = (r.stdout || "").trim();
    if (p) { try { trusted.add(deps.realpathSync(p)); } catch { trusted.add(p); } }
  }
  const fallback = path.join(deps.homedir(), ".npm-global", "bin", "dsh");
  if (deps.existsSync(fallback)) {
    try { trusted.add(deps.realpathSync(fallback)); } catch { trusted.add(fallback); }
  }
  return trusted;
}

// 解释器在入口脚本**之前**还可能带自己的 CLI flags（--max-old-space-size=512、-r x 等）；
// 这些不是入口，必须跳过，带值 flags 连值一起跳过（否则 flag 的值会被当成入口脚本）。
const INTERPRETER_VALUE_FLAGS = new Set([
  "-r", "--require", "--loader", "--experimental-loader", "--import",
  "--conditions", "-C", "--env-file", "--title",
]);

function isInterpreter(token) {
  return INTERPRETERS.has(String(token).split("/").pop().toLowerCase());
}

// DSH 身份判定：入口（解释器之后的第一个非 flag token）realpath 必须命中可信 DSH 入口集合；
// 入口之后的子命令只接受官方三种形态：无参 / web / --profile web（含 --profile=web）。
// 反例（全部拒绝）：python /tmp/dsh web、bash /tmp/dsh web、node /tmp/dsh web、
// python worker.py dsh --port 3080、node /usr/local/bin/dsh --flag web（--flag 不是子命令位）。
export function isDshArgv(deps, argv, trusted = trustedDshPaths(deps)) {
  const parts = (Array.isArray(argv) ? argv : String(argv || "").trim().split(/\s+/)).filter(Boolean);
  if (parts.length === 0) return false;
  let i = 0;
  if (isInterpreter(parts[0])) {
    i = 1;
    while (i < parts.length && String(parts[i]).startsWith("-")) {
      const bare = String(parts[i]).split("=")[0];
      i += INTERPRETER_VALUE_FLAGS.has(bare) && !String(parts[i]).includes("=") ? 2 : 1;
    }
  }
  const entry = parts[i];
  if (!entry) return false;
  let real;
  try { real = deps.realpathSync(entry); } catch { return false; } // 入口不存在（进程正退出）→ 不判定为 DSH
  if (!trusted.has(real)) return false;
  const rest = parts.slice(i + 1);
  if (rest.length === 0) return true;
  if (rest[0] === "web") return true; // dsh web [--no-open]
  if (rest[0] === "--profile" && rest[1] === "web") return true; // dsh --profile web --no-open（官方展开形态）
  if (rest[0].startsWith("--profile=") && rest[0].slice("--profile=".length) === "web") return true;
  return false;
}

function isDshProcess(deps, args, trusted) {
  return isDshArgv(deps, args, trusted);
}

// ---------- 插件子进程兜底回收（issue #92：绝不凭进程名杀） ----------
//
// 插件的 <name>.pid 固定写纯数字 pid（供 shell 看门狗用）；下方 JSON 分支仅为向前兼容防御（当前无生产者，
// starttime 为 null 时身份核验依赖 uid + 实时完整 argv，核验不过绝不杀）。
function readPidRecord(deps, file) {
  let text;
  try { text = String(deps.readFileSync(file, "utf8")).trim(); } catch { return null; }
  if (!text) return null;
  if (text.startsWith("{")) {
    try {
      const o = JSON.parse(text);
      const pid = parseInt(String(o.pid), 10);
      if (!Number.isFinite(pid) || pid <= 0) return null;
      const st = parseInt(String(o.starttime), 10);
      return { pid, starttime: Number.isFinite(st) ? st : null };
    } catch { return null; }
  }
  const pid = parseInt(text, 10);
  return Number.isFinite(pid) && pid > 0 ? { pid, starttime: null } : null;
}

// 纯函数（可测）：argv 是否**正是本插件 spawn 的那个** caddy / cloudflared。
// 只认完整参数形状，绝不用子串匹配（否则 grep Caddyfile 之类会被一起杀）：
//   caddy       ：argv[0] 是 caddy，且 --config（或 --config=）解析后 == <RUN_DIR>/Caddyfile
//   cloudflared ：argv 含 tunnel，且 --config 指向 RUN_DIR 内（named），
//                 或 --url 是本插件的密码门入口（quick：http://127.0.0.1:4080）
export function isOwnedHelperArgv(runDir, kind, argv) {
  const parts = (Array.isArray(argv) ? argv : []).filter(Boolean);
  if (parts.length === 0) return false;
  if (String(parts[0]).split("/").pop() !== kind) return false; // 二进制本体必须就是它
  const args = parts.slice(1);
  const eq = args.find((a) => String(a).startsWith("--config="));
  const i = args.indexOf("--config");
  const configPath = i >= 0 ? args[i + 1] : (eq ? String(eq).slice("--config=".length) : null);
  if (kind === "caddy") {
    if (!configPath) return false;
    return path.resolve(String(configPath)) === path.resolve(runDir, "Caddyfile");
  }
  if (kind === "cloudflared") {
    if (!args.includes("tunnel")) return false;
    if (configPath) {
      const abs = path.resolve(String(configPath));
      const dir = path.resolve(runDir);
      if (abs === dir || abs.startsWith(dir + path.sep)) return true;
    }
    const u = args.indexOf("--url");
    if (u >= 0 && args[u + 1] === "http://127.0.0.1:" + GATE_PORT) return true;
  }
  return false;
}

// 身份判定（fail closed）：存活 →（procfs 可用时）同 uid + starttime 未变 → 完整 argv 命中本插件。
// argv 读不到 = 不匹配：宁可少回收一个，也绝不凭 comm 名字杀。
function isOwnedHelperProcess(deps, st, record, kind) {
  if (!record || !(record.pid > 0)) return false;
  if (!procAlive(deps, record.pid)) return false;
  if (procfsOn(deps)) {
    if (!procOwnedByMe(deps, record.pid)) return false; // uid 不同或读不到 → 绝不动
    const stt = procStarttime(deps, record.pid);
    if (stt === null) return false;
    if (record.starttime !== null && record.starttime !== stt) return false; // PID 复用
  }
  return isOwnedHelperArgv(st.runDir, kind, procArgv(deps, record.pid));
}

// API 不可达时插件回收不了自己的子进程：按 RUN_DIR 的 pid 文件兜底（完整身份核对，绝不误杀）
function reapChildren(deps, st) {
  const reaped = [];
  for (const kind of ["caddy", "cloudflared"]) {
    const rec = readPidRecord(deps, path.join(st.runDir, kind + ".pid"));
    if (!isOwnedHelperProcess(deps, st, rec, kind)) continue; // 身份不明 → 一个都不杀
    try { deps.kill(rec.pid, "SIGTERM"); reaped.push(kind + "（pid " + rec.pid + "）"); } catch { /* gone */ }
  }
  return reaped;
}

// stop 终验：3080/4080/9091 全部明确无监听 + 兜底回收的子进程确实不在。
// 任何 found / error 都算未清理干净——不干净就不报成功。
function verifyStopClean(deps, st) {
  const leftovers = [];
  for (const port of [DSH_PORT, GATE_PORT, LOGIN_PORT]) {
    const own = portOwner(deps, port);
    if (own.state === "found") leftovers.push("端口 " + port + " 仍有监听（pid " + own.pid + " → " + procArgs(deps, own.pid) + "）");
    else if (own.state === "error") leftovers.push("端口 " + port + " 状态无法确认（lsof 与 /proc 均不可用）");
  }
  leftovers.push(...survivingChildren(deps, st).map((s) => s + " 仍在运行"));
  return leftovers;
}

async function waitChildrenGone(deps, st, budgetMs = 3000) {
  const deadline = deps.now() + budgetMs;
  for (;;) {
    if (survivingChildren(deps, st).length === 0) return true;
    if (deps.now() >= deadline) return false;
    await deps.sleep(200);
  }
}

// 所有清理路径共用一个出口：终验决定退出码，不允许任何分支提前报成功
async function finishStop(deps, st, opts) {
  const leftovers = verifyStopClean(deps, st);
  if (leftovers.length > 0) {
    deps.err("✗ stop 未清理干净：" + leftovers.join("；") + "\n" +
      "  下一步：按上面的 pid 逐个确认（可能是 PID 复用或外部拉起），处理后再 dsh-web status 复核");
    if (opts.sheet !== false) deps.out(renderCheatsheet());
    return 1;
  }
  if (opts.sheet !== false) deps.out(renderCheatsheet());
  return 0;
}

// 兜底回收后仍存活的插件子进程（终验用）
function survivingChildren(deps, st) {
  const alive = [];
  for (const kind of ["caddy", "cloudflared"]) {
    const rec = readPidRecord(deps, path.join(st.runDir, kind + ".pid"));
    if (isOwnedHelperProcess(deps, st, rec, kind)) alive.push(kind + "（pid " + rec.pid + "）");
  }
  return alive;
}

// launchd agent（开机自启）探测：job 存在 = DSH 的启停归 launchd 管——
// start 在 dsh-down 时只等待、不 spawn，避免与 launchd 的 KeepAlive 重拉赛跑出双实例
//（实测事故：重启窗口期裸 dsh-web 与 launchd 各起一个实例，抢 3080/9091，CLI 90s 误报超时）。
function launchdDshJob(deps) {
  const uidR = deps.spawnSync("id", ["-u"], { encoding: "utf8" });
  const uid = uidR.status === 0 ? uidR.stdout.trim() : "";
  if (!uid) return { exists: false, running: false, pid: 0, uid: "" };
  const r = deps.spawnSync("launchctl", ["print", "gui/" + uid + "/com.deepseek.dsh-web"], { encoding: "utf8" });
  if (r.status !== 0) return { exists: false, running: false, pid: 0, uid };
  const text = (r.stdout || "") + (r.stderr || "");
  const pidM = /^[ \t]*pid = (\d+)/m.exec(text);
  const stateM = /^[ \t]*state = (\S+)/m.exec(text);
  return { exists: true, running: stateM ? stateM[1] === "running" : false, pid: pidM ? parseInt(pidM[1], 10) : 0, uid };
}

// agent plist 路径（install-autostart.sh 安装的那个）
function agentPlist(deps) {
  return path.join(deps.homedir(), "Library", "LaunchAgents", "com.deepseek.dsh-web.plist");
}

function findDshBin(deps) {
  const r = deps.spawnSync("which", ["dsh"], { encoding: "utf8" });
  if (r.status === 0) { const p = (r.stdout || "").trim(); if (p) return p; }
  const fallback = path.join(deps.homedir(), ".npm-global", "bin", "dsh");
  if (deps.existsSync(fallback)) return fallback;
  return null;
}

// ---------- CLI 自拉起 DSH 的启动记录（dsh.json，issue #36） ----------
//
// CLI detached 拉起 DSH 后原本没有任何身份记录，stop 只能靠端口属主反查。
// 记录只用来**定位候选 pid**：拿到 pid 后仍要复核存活 + 可信 argv（+ starttime），
// 所以写坏/写旧都不会导致误杀，只会少一条兜底身份链。
function dshRecordPath(st) {
  return path.join(st.runDir, "dsh.json");
}

function readDshRecord(deps, st) {
  let text;
  try { text = String(deps.readFileSync(dshRecordPath(st), "utf8")); } catch { return null; }
  try {
    const o = JSON.parse(text);
    const pid = parseInt(String(o.pid), 10);
    if (!Number.isFinite(pid) || pid <= 0) return null;
    const stt = parseInt(String(o.starttime), 10);
    return {
      pid,
      starttime: Number.isFinite(stt) ? stt : null,
      dshBin: typeof o.dshBin === "string" ? o.dshBin : null,
      argv: Array.isArray(o.argv) ? o.argv : null,
    };
  } catch { return null; }
}

// 原子写：先写 .tmp（0600）再 rename，读者永远看不到半截 JSON
function writeDshRecord(deps, st, rec) {
  const file = dshRecordPath(st);
  const tmp = file + ".tmp";
  try {
    deps.mkdirSync(st.runDir, { recursive: true, mode: 0o700 });
    deps.writeFileSync(tmp, JSON.stringify(rec, null, 2) + "\n", { mode: 0o600 });
    deps.renameSync(tmp, file);
    deps.chmodSync(file, 0o600);
  } catch { /* 记录写失败不阻断 start：只是少一条兜底身份链 */ }
}

// ---------- start 跨进程互斥锁（issue #97） ----------
//
// 两个并发 dsh-web start 会各自 detectState 得到 dsh-down 然后各拉一个 DSH（抢 3080/9091）。
// 锁 = RUN_DIR/dsh-start.lock，O_CREAT|O_EXCL 创建、内容 {pid, createdAt}：
//   持有者还活着 → 本次不 spawn，转入等待就绪；持有者已死（或锁坏到足够旧）→ 清掉重试一次。
// 锁只包住 start：help/status/stop 不加锁。
const LOCK_STALE_MS = 10 * 60 * 1000;

function startLockPath(st) {
  return path.join(st.runDir, "dsh-start.lock");
}

function readLockHolder(deps, file) {
  let text = null;
  try { text = String(deps.readFileSync(file, "utf8")); } catch { /* 读不到：按下面的旧锁规则处理 */ }
  const mtime = deps.statMTimeMs(file);
  const now = deps.wallNow();
  const oldByMtime = mtime > 0 && now - mtime > LOCK_STALE_MS;
  let parsed = null;
  if (text !== null) { try { parsed = JSON.parse(text); } catch { parsed = null; } }
  const pid = parsed ? parseInt(String(parsed.pid), 10) : 0;
  if (Number.isFinite(pid) && pid > 0) {
    let alive = procAlive(deps, pid);
    // 防 PID 复用（复审 Major-1）：锁里记录的 starttime（Linux /proc）可比对时，当前进程 starttime 必须一致
    if (alive && parsed && parsed.starttime !== null && parsed.starttime !== undefined && procfsOn(deps)) {
      const curStt = procStarttime(deps, pid);
      if (curStt !== null && String(curStt) !== String(parsed.starttime)) alive = false;
    }
    // macOS 无 /proc 时按锁的年龄兜底：一次 dsh-web start 最长数分钟，超过 10 分钟的锁即便 pid 被复用也不可信
    if (alive && parsed && typeof parsed.createdAt === "number" && now - parsed.createdAt > LOCK_STALE_MS) alive = false;
    return { alive, stale: !alive || oldByMtime, raw: text };
  }
  return { alive: false, stale: oldByMtime, raw: text };
}

// 返回 { acquired, waitOnly, path, token }
function acquireStartLock(deps, st) {
  const file = startLockPath(st);
  const myToken = process.pid + "-" + randomUUID();
  // RUN_DIR 可能还不存在（插件从未起过隧道）：建不了目录时锁不可用，但不阻断 start
  try { deps.mkdirSync(st.runDir, { recursive: true, mode: 0o700 }); } catch { /* 无锁降级：不阻断 */ }
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd = -1;
    try {
      fd = deps.openSync(file, "wx", 0o600);
    } catch (e) {
      if (!e || e.code !== "EEXIST") return { acquired: false, waitOnly: false, path: file, token: myToken };
      const holder = readLockHolder(deps, file);
      if (holder.alive || !holder.stale) return { acquired: false, waitOnly: true, path: file, token: myToken };
      // 防跨进程偷锁 TOCTOU（复审 Major-2）：删除前重读，只有磁盘内容与我们判断为陈旧的那份完全相同才删，
      // 若已被别的进程替换成新锁则绝不删它，直接下一轮重试 O_EXCL。
      let currentRaw = null;
      try { currentRaw = String(deps.readFileSync(file, "utf8")); } catch { currentRaw = null; }
      if (holder.raw !== null && currentRaw === holder.raw) {
        try { deps.rmSync(file, { force: true }); } catch { /* 别人已清 */ }
      }
      continue;
    }
    const body = JSON.stringify({ pid: process.pid, token: myToken, createdAt: deps.wallNow(), starttime: procfsOn(deps) ? procStarttime(deps, process.pid) : null }) + "\n";
    try { deps.writeFileSync(fd, body); }
    catch { /* 文件已 O_EXCL 创建：写失败也持有锁 */ }
    finally { try { deps.closeSync(fd); } catch { /* noop */ } }
    return { acquired: true, waitOnly: false, path: file, token: myToken };
  }
  return { acquired: false, waitOnly: true, path: file, token: myToken };
}

function releaseStartLock(deps, file, token) {
  // 只删自己 token 对应的锁（复审 Major-2：finally 绝不盲删已被替换/属于其它进程的锁）
  try {
    const cur = JSON.parse(String(deps.readFileSync(file, "utf8")));
    if (cur && cur.token && cur.token === token) deps.rmSync(file, { force: true });
  } catch { /* 不存在或非本次锁：不动 */ }
}

// ---------- 各命令 ----------

// deadline 式轮询：按注入时钟算真实剩余预算，单次请求的 abort 不超过剩余时间——
// 避免「累计 sleep 名义 90s、实际含请求耗时拖到 450s」的失真。
async function pollUntil(deps, budgetMs, tryOnce, onTick) {
  const deadline = deps.now() + budgetMs;
  const startedAt = deps.now();
  let lastTick = -Infinity;
  for (;;) {
    const left = deadline - deps.now();
    if (left <= 0) return false;
    await deps.sleep(Math.min(deps.startPollStepMs, left));
    const left2 = deadline - deps.now();
    if (left2 <= 0) return false; // 耗尽即停：不发越界请求
    if (onTick) {
      const elapsed = deps.now() - startedAt;
      if (elapsed - lastTick >= 5000) { lastTick = elapsed; onTick(elapsed); }
    }
    try {
      const hit = await tryOnce(left2);
      if (hit) return deps.now() <= deadline; // 命中但已越过 deadline 的晚到结果 = 失败
    } catch { /* 瞬断重试 */ }
  }
}

// 薄包装：start 的跨进程互斥锁只包住 start（help/status/stop 不加锁）；
// finally 只删自己创建的锁——并发 start 的锁留给持有者释放。
async function cmdStart(deps, st, opts = {}) {
  const lock = acquireStartLock(deps, st);
  try {
    return await cmdStartLocked(deps, st, opts, lock);
  } finally {
    if (lock.acquired) releaseStartLock(deps, lock.path, lock.token);
  }
}

async function cmdStartLocked(deps, st, opts = {}, lock = { acquired: false, waitOnly: false, path: "" }) {
  const out = deps.out, err = deps.err;
  const sheet = () => { if (opts.sheet !== false) out(renderCheatsheet()); };
  if (lock.waitOnly) out("ℹ 另一个 dsh-web start 正在进行——不重复拉起，转入等待就绪");
  let apiState = st.state === "ready" ? st.apiState : null;
  if (st.state === "dsh-down") {
    const job = launchdDshJob(deps);
    const plist = agentPlist(deps);
    if (lock.waitOnly) {
      // 锁在别人手里：一个实例都不拉，直接进下面的就绪轮询
    } else if (job.exists && job.running) {
      // launchd 在管：绝不另起实例（双实例抢 3080/9091），只等 launchd 拉起的那个就绪
      out("ℹ 检测到 launchd 正在管理 DSH（com.deepseek.dsh-web，pid " + job.pid + "）——等待它就绪，不另起实例");
    } else if (job.exists) {
      // #97：job 已装载但 state != running（崩溃后 KeepAlive 节流窗 / launchctl stop）。
      // 旧实现落进 else 裸拉第二个 DSH，与 KeepAlive 抢端口；这里只让 launchd 自己拉起。
      out("ℹ launchd agent 已装载但未运行——kickstart 交给 launchd 拉起（绝不裸 spawn，避免双实例）");
      const ks = deps.spawnSync("launchctl", ["kickstart", "-k", "gui/" + job.uid + "/com.deepseek.dsh-web"], { encoding: "utf8" });
      if (ks.status !== 0) {
        err("✗ launchctl kickstart 失败：" + ((ks.stderr || "").trim() || (ks.error && ks.error.message) || "exit " + ks.status) + "\n" +
          "  下一步：launchctl print gui/$(id -u)/com.deepseek.dsh-web 看 job 状态；或手动 kickstart 后重跑 dsh-web");
        sheet();
        return 1;
      }
    } else if (deps.existsSync(plist)) {
      // agent 已安装但未装载（上次 stop bootout 卸载了它）：bootstrap 重新装载，仍由 launchd 拉起
      out("ℹ 检测到 launchd agent 已安装未装载——bootstrap 重新装载，由 launchd 拉起 DSH");
      const bs = deps.spawnSync("launchctl", ["bootstrap", "gui/" + job.uid, plist], { encoding: "utf8" });
      if (bs.status !== 0) {
        err("✗ launchctl bootstrap 失败：" + ((bs.stderr || "").trim() || (bs.error && bs.error.message) || "exit " + bs.status) + "\n" +
          "  下一步：手动 launchctl bootstrap gui/$(id -u) " + plist + "；或前台跑 dsh web");
        sheet();
        return 1;
      }
      // 实测（2026-11-21）：bootstrap 偶发 exit 0 但 job 并未装载——必须复查，未装载就回退自行拉起
      const recheck = launchdDshJob(deps);
      if (!recheck.exists) {
        err("⚠ launchctl bootstrap 返回成功但 agent 未装载（macOS 偶发）——回退为 detached 自行拉起");
        const dshBin = findDshBin(deps);
        if (!dshBin) {
          err("✗ 找不到 dsh 命令——先安装 DeepSeek Harness（npm i -g @deepseek-ai/dsh）");
          sheet();
          return 1;
        }
        try {
          defaultSpawnDsh(deps, { dshBin, logDir: st.dshLogDir, runDir: st.runDir });
        } catch (e) {
          err("✗ 后台拉起 DSH 失败：" + e.message + "\n  下一步：前台跑 dsh web 看真实报错");
          sheet();
          return 1;
        }
        out("🚀 DSH 未在运行——已在后台拉起（detached，终端可以直接关闭）");
      }
    } else {
      // #97 spawn 前端口预检：3080/9091 已在监听 = DSH 正在启动中（state 接口可能只是慢/超时），
      // 此时裸 spawn 会起出第二个实例抢端口。
      const portBusy = (await deps.netProbe(DSH_PORT)) || (await deps.netProbe(LOGIN_PORT));
      if (portBusy) {
        out("ℹ 端口 " + DSH_PORT + " / " + LOGIN_PORT + " 已在监听——DSH 正在启动中（state 接口尚未就绪），不另起实例，等待就绪");
      } else {
        const dshBin = findDshBin(deps);
        if (!dshBin) {
          err("✗ 找不到 dsh 命令——先安装 DeepSeek Harness（npm i -g @deepseek-ai/dsh），再跑 dsh-web");
          sheet();
          return 1;
        }
        try {
          defaultSpawnDsh(deps, { dshBin, logDir: st.dshLogDir, runDir: st.runDir });
        } catch (e) {
          err("✗ 后台拉起 DSH 失败：" + e.message + "\n  下一步：前台跑 dsh web 看真实报错");
          sheet();
          return 1;
        }
        out("🚀 DSH 未在运行——已在后台拉起（detached，终端可以直接关闭；日志：" + st.dshLogDir + "/dsh-web.cli.*.log）");
      }
    }
    // 就绪探测：state 接口单次短超时（凭据缝在 boot 早期可能挂起——2026-11-21 实测）；
    // 9091 端口已监听 = 登录服务就绪，同样算就绪（URL 走 url 文件兜底，密码走 reveal——两者不碰缝）
    const ok = await pollUntil(deps, deps.startWaitMs, async (left) => {
      try {
        apiState = await apiCall(deps, "/rc-api/state", { timeoutMs: Math.min(deps.pollTimeoutMs, left) });
        return true;
      } catch {
        if (await deps.netProbe(9091)) return true;
        return false; // 未就绪，继续轮询
      }
    }, (s) => out("⏳ 等待 DSH 就绪…" + Math.round(s / 1000) + "s"));
    if (!ok) {
      const jobNow = launchdDshJob(deps);
      const launchdErr = path.join(st.dshLogDir, "dsh-web.launchd.err.log");
      let tail = "";
      try { tail = String(deps.readFileSync(launchdErr, "utf8")).split("\n").filter((l) => l.length > 0).slice(-5).join("\n  "); } catch { /* absent */ }
      err("✗ 等待 DSH 就绪超时（" + deps.startWaitMs / 1000 + "s）——插件 API（127.0.0.1:9091）没有应答\n" +
        (job.exists
          ? "  诊断：launchd job 现状=" + (jobNow.exists ? (jobNow.running ? "running(pid " + jobNow.pid + ")" : "已装载未运行（DSH 启动中失败或被 watchdog 关闭）") : "已被 launchd 移除") + "\n" +
            (tail ? "  launchd 日志尾部：\n    " + tail + "\n" : "") +
            "  下一步：launchctl kickstart -k gui/$(id -u)/com.deepseek.dsh-web 重试；或前台跑 dsh web 看真实报错"
          : "  下一步：dsh-web logs dsh 看启动日志；或前台跑 dsh web 看真实报错"));
      sheet();
      return 1;
    }
    out(apiState
      ? "✅ DSH 就绪，插件已装载"
      : "✅ DSH 就绪（登录服务已监听；状态接口仍在初始化，URL/密码走兜底通道）");
  } else {
    out("✅ DSH 已在运行（幂等：不重复拉起第二个实例）");
  }
  // 本机入口：token 行随 DSH 启动落在日志里，就绪即可解析 + 探测 + 打开浏览器。
  // 提前到隧道等待之前——用户在等公网地址的几十秒里就能直接用上 DSH。
  let localEntry = null;
  try { localEntry = await resolveLocalEntry(deps, st, { open: lock?.waitOnly ? false : deps.openBrowser }); } catch { /* 探测失败不算 start 失败 */ }
  if (localEntry) {
    out(localEntry.opened
      ? "🌐 本机入口：" + localEntry.url + "（已在浏览器打开）"
      : "🌐 本机入口：" + localEntry.url);
  } else {
    out("ℹ 本机入口：未能从启动日志确认（不阻断；稍后可用 dsh-web url 查看）");
  }
  // apiState=null（state 接口挂起）时跳过 toggle：隧道状态未知，贸然 toggle 可能把已开的隧道关掉；
  // URL 阶段会轮询 state / url 文件兜底，缝恢复后自然拿到 URL
  const readUrlFile = () => {
    try { return String(deps.readFileSync(path.join(st.runDir, "url"), "utf8")).trim() || null; } catch { return null; }
  };
  // #97：开隧道一律发**幂等** body {enabled:true}——绝不发无 body 的翻转 toggle。
  // 判据用「确实需要打开」：running=false（崩溃退避窗里持久化 enabled 可能已是 true）
  // 或 enabled===false（明确关着）。发送幂等 true 永远安全，并发 start 重复发也不会把已开的关掉。
  const wantEnable = !!apiState && (apiState.running === false || apiState.enabled === false);
  if (wantEnable) {
    out("🔌 隧道未开启——正在通过本机 API 打开（运行时开关，与插件装载开关是两回事）…");
    let toggleOk = true;
    try { await apiCall(deps, "/rc-api/toggle", { method: "POST", body: { enabled: true }, timeoutMs: deps.toggleTimeoutMs }); }
    catch (e) {
      // 实测（2026-11-21）：4s 客户端超时误报——服务端 reapOrphans 等端口+spawn 属合法耗时，
      // 且客户端超时并不取消服务端执行。以状态复查为准，不急于报错。
      toggleOk = false;
      err("⚠ 打开隧道请求超时/失败：" + e.message + "——服务端可能仍在执行，以状态复查为准…");
    }
    if (!toggleOk) {
      const reOk = await pollUntil(deps, 10_000, async (left) => {
        try {
          apiState = await apiCall(deps, "/rc-api/state", { timeoutMs: Math.min(deps.pollTimeoutMs, left) });
          if (apiState.running || apiState.url) return true;
        } catch { /* 瞬断 */ }
        try { if (readUrlFile()) return true; } catch { /* absent */ }
        return false;
      }, (s) => out("⏳ 复查隧道状态…" + Math.round(s / 1000) + "s"));
      if (!reOk) {
        err("✗ 打开隧道失败（复查也未完成）\n" +
          "  下一步：DSH → Plugins → Nano Market → dsh-remote → 配置 → 点「启动」；或 dsh-web logs cloudflared");
        sheet();
        return 1;
      }
      out("ℹ 复查确认：隧道实际上已打开（刚才的请求超时是客户端侧误报）");
    }
  }
  // 统一等 URL——无论隧道是刚 toggle 的、autoStart 已在跑但还没捕获到 URL（running=true,url=""），
  // 最终必须拿到非空 URL 才算成功，绝不打印空入口。
  let url = apiState?.url || null;
  const waited = await pollUntil(deps, deps.urlWaitMs, async (left) => {
    try {
      apiState = await apiCall(deps, "/rc-api/state", { timeoutMs: Math.min(deps.pollTimeoutMs, left) });
    } catch { /* state 挂起/瞬断：走 url 文件兜底 */ }
    url = apiState?.url || readUrlFile();
    return !!url;
  }, (s) => out("⏳ 等待隧道 URL…" + Math.round(s / 1000) + "s"));
  if (!url) {
    err("✗ " + deps.urlWaitMs / 1000 + "s 内没拿到隧道 URL（隧道进程可能没起来或 quick tunnel 暂慢）\n" +
      "  下一步：dsh-web logs cloudflared 看隧道日志；稍后再跑 dsh-web url");
    sheet();
    return 1;
  }
  let password = null;
  try { password = (await apiCall(deps, "/rc-api/reveal", { method: "POST", timeoutMs: deps.pollTimeoutMs })).password; }
  catch (e) {
    err("✗ 密码获取失败：" + e.message + "\n" +
      "  下一步：确认 DSH 在跑（dsh-web status）；或在插件详情页查看密码（Plugins → Nano Market → dsh-remote → 配置）");
    sheet();
    return 1; // start 成功的定义 = URL + 密码都拿到；缺密码不算成功
  }
  out("\n🌐 公网入口：" + url);
  out("🔑 访问密码：" + password);
  sheet();
  return 0;
}

async function cmdStop(deps, st, opts = {}) {
  const out = deps.out, err = deps.err;
  let tunnelConfirmed = false;
  if (st.state === "ready") {
    if (st.apiState.running) {
      try {
        // #97：幂等 body {enabled:false}（与 cmdStart 对齐，且补上 toggleTimeoutMs）
        await apiCall(deps, "/rc-api/toggle", { method: "POST", body: { enabled: false }, timeoutMs: deps.toggleTimeoutMs });
        out("🔌 隧道已停止（API toggle，caddy/cloudflared 由插件回收）");
        tunnelConfirmed = true;
      } catch (e) {
        err("⚠ 停隧道失败：" + e.message + "（继续停 DSH；收尾按 pid 文件兜底回收子进程）");
      }
    } else {
      out("🔌 隧道本来就没在跑");
      tunnelConfirmed = true;
    }
  } else {
    out("ℹ 插件 API 不可达（DSH 未运行或未装载）——停 DSH 后按 pid 文件兜底回收子进程");
  }
  // 「DSH 本体已停止」通知（用户要求与 remote 故障消息区分）：趁插件还活着（9091 管理面
  // 常驻）请它自己发——CLI 不实现飞书协议；发送成功插件才去重，失败由 disposer 补发。
  // 口径（复审 P2-5）：remote 本来就没在跑时不发——「远程访问已关闭」无从谈起。
  if (st.state === "ready" && st.apiState?.running) {
    try {
      const r = await apiCall(deps, "/rc-api/shutdown-notify", { method: "POST", timeoutMs: 8000 });
      out(r && r.ok ? "📨 已通知：DSH 本体已停止（飞书）" : "ℹ 插件侧发送失败：" + (r && r.error || "未知原因"));
    } catch (e) {
      out("ℹ 停止通知未送达（" + e.message + "）——不影响停机");
    }
  }
  const job = launchdDshJob(deps);
  if (job.exists) {
    // 实测事故（2026-11-21）：直接 kill 会被 KeepAlive 立即复活并抢占 3080，导致「已停止」是假的、
    // 手动 dsh web 撞 EADDRINUSE。正确停法 = 停隧道后 bootout 卸载 agent，让 DSH 真正停下。
    out("ℹ DSH 由 launchd 管理（com.deepseek.dsh-web）——卸载 agent（bootout），防止 KeepAlive 复活");
    const bo = deps.spawnSync("launchctl", ["bootout", "gui/" + job.uid + "/com.deepseek.dsh-web"], { encoding: "utf8" });
    if (bo.status === 0) {
      const freed = await pollUntil(deps, 15_000, async () => portOwner(deps, DSH_PORT).state === "none");
      if (freed) {
        out("✅ DSH 已停止（agent 已卸载，KeepAlive 不会复活；下次跑 dsh-web 会自动重新装载）");
        reapChildren(deps, st);
        await waitChildrenGone(deps, st);
        return finishStop(deps, st, opts);
      }
      err("⚠ bootout 后 3080 仍未释放——回退为按属主核对终止");
    } else {
      err("⚠ launchctl bootout 失败：" + ((bo.stderr || "").trim() || (bo.error && bo.error.message) || "exit " + bo.status) + "（回退为按属主核对终止）");
    }
  }
  const own = portOwner(deps, DSH_PORT);
  let pid = own.pid;
  if (own.state === "error") {
    // #36：端口侦察（lsof 与 /proc）都不可用时的最后一条身份链——CLI 自己拉起 DSH 时写的
    // 启动记录 dsh.json。记录只用来**定位候选 pid**，三条复核全过才继续，否则照旧拒绝：
    //   ① 记录里的 pid 还活着 ② 它的 argv 是可信的 dsh web/--profile web ③ 它确实在监听 3080
    const rec = readDshRecord(deps, st);
    const trusted0 = trustedDshPaths(deps);
    const recStartMatches = !!(rec && (!procfsOn(deps) || rec.starttime === null || String(procStarttime(deps, rec.pid)) === String(rec.starttime)));
    const okRec = !!rec && recStartMatches && trusted0.size > 0 && procAlive(deps, rec.pid) &&
      isDshArgv(deps, procArgv(deps, rec.pid), trusted0) && procListensOn(deps, rec.pid, DSH_PORT);
    if (!okRec) {
      err("✗ 无法确认端口 " + DSH_PORT + " 的属主（lsof 与 /proc 均不可用，且没有可复核的启动记录）——为避免误杀，本次不终止 DSH；插件子进程仍按 pid 文件兜底回收");
      reapChildren(deps, st);
      await waitChildrenGone(deps, st);
      return finishStop(deps, st, opts); // 终验决定退出码：子进程没死透也不算成功
    }
    out("ℹ 端口侦察不可用，按启动记录（dsh.json）定位到 pid " + rec.pid + "——继续逐项复核身份");
    pid = rec.pid;
  }
  if (own.state === "none") {
    out("✅ 端口 " + DSH_PORT + " 无监听——DSH 未在运行");
    reapChildren(deps, st);
    if (!tunnelConfirmed) err("⚠ 隧道停用请求失败——caddy/cloudflared 可能残留，以下终验为准");
    await waitChildrenGone(deps, st); // 有界等待兜底回收生效，而不是发完 SIGTERM 就报成功
    return finishStop(deps, st, opts);
  }
  const trusted = trustedDshPaths(deps);
  if (trusted.size === 0) {
    err("✗ 无法核实 DSH 身份（找不到可信的 dsh 入口）——拒绝终止任何进程\n" +
      "  下一步：确认 DeepSeek Harness 安装正常（which dsh）；处理后再跑 dsh-web stop");
    reapChildren(deps, st);
    await waitChildrenGone(deps, st);
    return finishStop(deps, st, opts);
  }
  const argv0 = procArgv(deps, pid);
  const args = argv0.join(" ");
  if (!isDshProcess(deps, args, trusted)) {
    err("✗ 端口 " + DSH_PORT + " 的属主不是 DSH，拒绝终止：pid " + pid + " → " + (args || "（未知命令行）") + "\n" +
      "  下一步：确认该进程是什么；若确属 DSH 残留，手动处理后再跑 dsh-web stop");
    if (opts.sheet !== false) out(renderCheatsheet());
    return 1;
  }
  // PID 复用 token：SIGTERM 前记下 starttime（procfs 可用时），SIGKILL 前必须一致
  const startedBefore = procfsOn(deps) ? procStarttime(deps, pid) : null;
  try { deps.kill(pid, "SIGTERM"); } catch { /* gone */ }
  let gone = false;
  for (const deadline = deps.now() + 5000; deps.now() < deadline;) {
    await deps.sleep(200);
    if (!procAlive(deps, pid)) { gone = true; break; }
  }
  if (!gone) {
    // SIGKILL 前重核身份：等待期间 PID 可能被复用给别人
    const args2 = procArgv(deps, pid).join(" ");
    if (!isDshProcess(deps, args2, trusted)) {
      err("✗ pid " + pid + " 在等待退出期间易主（现为：" + (args2 || "?") + "）——不升级 SIGKILL\n" +
        "  下一步：人工确认 pid " + pid + " 现属谁；DSH 若换 pid 重现，再跑 dsh-web stop");
      reapChildren(deps, st);
      await waitChildrenGone(deps, st);
      return finishStop(deps, st, opts);
    }
    if (startedBefore !== null) {
      const startedNow = procStarttime(deps, pid);
      if (startedNow === null || startedNow !== startedBefore) {
        err("✗ pid " + pid + " 在等待退出期间易主（启动时间 " + startedBefore + " → " + (startedNow === null ? "不可读" : startedNow) + "）——不升级 SIGKILL\n" +
          "  下一步：人工确认 pid " + pid + " 现属谁；DSH 若换 pid 重现，再跑 dsh-web stop");
        reapChildren(deps, st);
        await waitChildrenGone(deps, st);
        return finishStop(deps, st, opts);
      }
    }
    try { deps.kill(pid, "SIGKILL"); } catch { /* gone */ }
    out("（5s 未退出，已升级 SIGKILL）");
    for (const deadline2 = deps.now() + 3000; deps.now() < deadline2;) {
      await deps.sleep(200);
      if (!procAlive(deps, pid)) { gone = true; break; }
    }
    if (!gone) {
      err("✗ SIGKILL 后 pid " + pid + " 仍未退出——不报告成功\n" +
        "  下一步：人工处理（kill -9 " + pid + " / 检查 zombie），随后 dsh-web status 复核");
      await finishStop(deps, st, { ...opts, sheet: false }); // 附终验信息，不重复附表
      if (opts.sheet !== false) out(renderCheatsheet());
      return 1;
    }
  }
  out("✅ DSH 已停止（pid " + pid + "）");
  reapChildren(deps, st);
  await waitChildrenGone(deps, st);
  return finishStop(deps, st, opts);
}
async function cmdRestart(deps, st) {
  // 内部步骤不各自附表，外层统一附一次
  const code = await cmdStop(deps, st, { sheet: false });
  if (code !== 0) { deps.out(renderCheatsheet()); return code; }
  deps.out("↻ 重新启动…");
  const st2 = await detectState(deps);
  const code2 = await cmdStart(deps, st2, { sheet: false });
  deps.out(renderCheatsheet());
  return code2;
}

async function cmdStatus(deps, st) {
  const out = deps.out;
  const lines = ["dsh-web status", ""];
  if (st.state === "not-installed") {
    lines.push("✗ 插件未安装 → " + gateMessages(st)["not-installed"].split("\n").slice(1).join(" ").trim());
  } else {
    lines.push("✅ 插件已安装：" + st.pluginDir);
    lines.push(st.entry?.enabled
      ? "✅ 插件 entry enabled（装载开，命令应可用）"
      : "✗ 插件 entry enabled=false（未打开）→ " + gateMessages(st).disabled.split("\n").slice(1).join(" ").trim());
  }
  const own = portOwner(deps, DSH_PORT);
  if (own.state === "error") {
    lines.push("⚠ 无法确认端口 " + DSH_PORT + " 的属主（lsof 与 /proc 均不可用）");
  } else if (own.state === "found") {
    const args = procArgs(deps, own.pid);
    lines.push(isDshProcess(deps, args)
      ? "✅ DSH 进程在跑：pid " + own.pid + "（端口 " + DSH_PORT + "）"
      : "⚠ 端口 " + DSH_PORT + " 被非 DSH 进程占用：pid " + own.pid + " → " + (args || "（未知命令行）"));
  } else {
    lines.push("✗ DSH 未运行（端口 " + DSH_PORT + " 无监听）→ 跑 dsh-web 后台拉起");
  }
  if (st.apiState) {
    lines.push(st.apiState.running
      ? "✅ 隧道运行中：" + st.apiState.url
      : "✗ 隧道未开启 → dsh-web start（或在插件页点启动）");
    // 故障面（2026-11-28 事故复审）：隧道挂着但坏着时，不能只显示「运行中」
    if (st.apiState.lastError) lines.push("⚠ 最近故障：" + st.apiState.lastError);
    if (st.apiState.notifyError) lines.push("⚠ 通知投递失败：" + st.apiState.notifyError);
    if (st.apiState.upstreamReady === false) lines.push("⚠ DSH 上游未就绪（127.0.0.1:3080 无响应）——远端访问会被挡住");
    if (st.apiState.machineLine) lines.push("🖥 机器：" + st.apiState.machineLine);
    try {
      const local = await resolveLocalEntry(deps, st, { open: false, waitMs: 1500 });
      if (local && local.url) lines.push("🌐 本机入口：" + local.url + "（免密码，仅本机）");
    } catch { /* 只读辅助，不阻断 status */ }
    lines.push("📨 通知通道：" + (st.apiState.channel || "off"));
  } else {
    lines.push("ℹ 插件 API（127.0.0.1:9091）不可达——DSH 未运行或插件未装载");
  }
  const job2 = launchdDshJob(deps);
  const plist = agentPlist(deps);
  lines.push(job2.exists && job2.running
    ? "✅ 开机自启 agent：已装载并在运行（com.deepseek.dsh-web）"
    : job2.exists
      ? "⚠ 开机自启 agent：已装载但未运行"
      : deps.existsSync(plist)
        ? "ℹ 开机自启 agent：已安装未装载（上次 dsh-web stop 卸载；跑 dsh-web 会自动重新装载）"
        : "ℹ 开机自启 agent：未安装（可选，不影响手动 dsh-web）");
  out(lines.join("\n") + renderCheatsheet());
  return 0;
}

async function cmdUrl(deps, st) {
  try {
    const local = await resolveLocalEntry(deps, st, { open: false, waitMs: 1500 });
    if (local) deps.out("🌐 本机入口：" + local.url);
  } catch { /* 只读辅助，不阻断 */ }
  if (st.state === "dsh-down") {
    deps.err("✗ DSH 没在跑，拿不到 URL\n  下一步：跑 dsh-web 后台拉起，稍后再看 dsh-web url");
    deps.out(renderCheatsheet());
    return 1;
  }
  if (!st.apiState?.url) {
    deps.err("✗ 隧道还没拿到 URL（可能没开或还在建立）\n  下一步：跑 dsh-web start；若持续拿不到 → dsh-web logs cloudflared");
    deps.out(renderCheatsheet());
    return 1;
  }
  deps.out(st.apiState.url + renderCheatsheet());
  return 0;
}

async function cmdPassword(deps, st) {
  try {
    const { password } = await apiCall(deps, "/rc-api/reveal", { method: "POST", timeoutMs: deps.pollTimeoutMs });
    deps.out("🔑 访问密码：" + password + renderCheatsheet());
    return 0;
  } catch (e) {
    deps.err("✗ 密码获取失败：" + e.message + "\n" +
      "  下一步：在插件详情页查看（Plugins → Nano Market → dsh-remote → 配置）；或确认 DSH 在跑（dsh-web status）");
    deps.out(renderCheatsheet());
    return 1;
  }
}

async function cmdLogs(deps, st, which) {
  const target = which || "cloudflared";
  const files = [];
  if (target === "dsh") {
    files.push(path.join(st.dshLogDir, "dsh-web.cli.out.log"), path.join(st.dshLogDir, "dsh-web.cli.err.log"));
  } else if (target === "cloudflared" || target === "caddy" || target === "access") {
    files.push(path.join(st.runDir, target + ".log"));
  } else {
    deps.err("✗ logs 参数只支持 caddy | cloudflared | access | dsh（缺省 cloudflared）");
    deps.out(renderCheatsheet());
    return 1;
  }
  for (const f of files) {
    deps.out("──── " + f + "（尾部 " + deps.tailLines + " 行）");
    let text = "";
    try { text = String(deps.readFileSync(f, "utf8")); } catch { deps.out("（日志文件不存在）"); continue; }
    const lines = text.split("\n").filter((l) => l.length > 0);
    for (const l of lines.slice(-deps.tailLines)) deps.out(l);
  }
  deps.out(renderCheatsheet());
  return 0;
}

// ---------- 入口 ----------

export async function runCommand(argv, deps = createDeps()) {
  const cmd = String(argv[0] ?? "start").toLowerCase();
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    deps.out(renderCheatsheet());
    return 0;
  }
  if (!["start", "stop", "restart", "status", "url", "password", "logs"].includes(cmd)) {
    deps.err("✗ 未知命令：dsh-web " + cmd + "（裸 dsh-web 即启动）");
    deps.out(renderCheatsheet());
    return 1;
  }
  const st = await detectState(deps);
  if (cmd === "status") return cmdStatus(deps, st); // status 不被闸门打断：报告现状本身
  if (st.state === "not-installed" || st.state === "disabled") {
    deps.err(gateMessages(st)[st.state]);
    deps.out(renderCheatsheet());
    return 1; // 闸门拒绝：不产生任何副作用进程
  }
  switch (cmd) {
    case "start": return cmdStart(deps, st);
    case "stop": return cmdStop(deps, st);
    case "restart": return cmdRestart(deps, st);
    case "url": return cmdUrl(deps, st);
    case "password": return cmdPassword(deps, st);
    case "logs": return cmdLogs(deps, st, argv[1]);
    default: return 1;
  }
}

function invokedDirectly() {
  try {
    const arg1 = process.argv[1];
    if (!arg1) return false;
    if (pathToFileURL(arg1).href === import.meta.url) return true;
    return fs.realpathSync(arg1) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch { return false; }
}

export async function main() {
  const deps = createDeps();
  process.exitCode = await runCommand(process.argv.slice(2), deps);
}

if (invokedDirectly()) await main();
