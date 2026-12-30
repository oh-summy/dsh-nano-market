// @oh-summy/dsh-remote — M2+M3: quick tunnel + Caddy cookie gate + login page + notify + client page.
// Lean by design: node builtins + two host deps (zod, dsh-credentials). See docs/dsh-plugin-design.md.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import { chmodSync, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname, homedir, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { credentialRef } from "@deepseek-ai/dsh-credentials";

// ---------- constants ----------

const RUN_DIR = join(homedir(), ".remote-control", "run-plugin");

const UPSTREAM_HOST = "127.0.0.1:3080"; // DSH web 的 authority（Host 头必须是裸 host:port，不能带 scheme）
const UPSTREAM = "http://" + UPSTREAM_HOST; // Caddy 的上游
const GATE_PORT = 4080; // 密码门端口（Caddy 站点 + cloudflared 目标都从它派生，别再各写一份）
const TUNNEL_ENTRY = `http://127.0.0.1:${GATE_PORT}`; // cloudflared 的 --url 指向 Caddy 门（绝不直连 DSH）
const LOGIN_PORT = 9091;
const URL_TIMEOUT_MS = 45_000;
const RESPAWN_DELAY_MS = 5_000;
// 重拉退避上限（事故 2026-11-28：隧道起不来时固定 5s 死循环，纯烧网络 + 刷飞书）
const RESPAWN_MAX_DELAY_MS = 60_000;
// 同一次持续故障的 down 通知闸门：最多 10 分钟一条（原来每 5 秒一条 → 飞书刷屏）
const DOWN_NOTIFY_INTERVAL_MS = 10 * 60_000;
// 停机通知的专用短时限：退出路径上不做长等待（复审 P2-3）
const SHUTDOWN_NOTIFY_TIMEOUT_MS = 3_500;
// 隧道地址轮询间隔
const URL_POLL_MS = 2_000;
// 稳定窗口：隧道连续存活这么久才算「已恢复」（抖动场景永远走不到 → 不会刷「已恢复」）
const STABILITY_MS = 30_000;
// 故障事件（incident）收尾窗口：连续健康这么久，事件才关闭、闸门才复位。
// 事件未关闭前「已断开」「已恢复」各只推一条 —— 抖动风暴下最多两条，绝不成对刷屏。
const INCIDENT_CLOSE_MS = 10 * 60_000;
// 事件收尾巡检间隔
const INCIDENT_WATCHDOG_MS = 15_000;
// 上游存活探测缓存时长（/rc-auth 用，避免每次远端请求都去连一次 3080）
const UPSTREAM_CHECK_TTL_MS = 1_500;
const LOGIN_LOCK_MS = 300_000;
const LOGIN_MAX_FAILS = 5;
const REVEAL_FREQ_MS = 60_000;
const BODY_LIMIT = 64 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
// 登录页/管理 API 的合法 Host（防 DNS rebinding）：本机直连 9091、或经 4080 门进来（Caddy 保留原 Host）。
// 远端经 Caddy 转发的 Host 是隧道域名，走会话校验，不做 Host 检查。
const LOCAL_HOSTS = new Set([
  `127.0.0.1:${LOGIN_PORT}`, `localhost:${LOGIN_PORT}`, `[::1]:${LOGIN_PORT}`,
  `127.0.0.1:${GATE_PORT}`, `localhost:${GATE_PORT}`, `[::1]:${GATE_PORT}`,
]);
// CORS 白名单：只有本机 DSH 页面（3080）需要跨端口访问 4080 的 /rc-api；远端页面同源，不需要 CORS
const CORS_ORIGINS = new Set(["http://127.0.0.1:3080", "http://localhost:3080", "http://[::1]:3080"]);
// 飞书开放平台根地址：唯一出网域名（国内服务，直连即正解）。
// 独立成常量是为了测试可注入（storm harness 打补丁指向本地假服务器）。
const FEISHU_BASE = "https://open.feishu.cn";
const PASSWORD_REF = credentialRef("DSH_REMOTE_PASSWORD");
const SESSION_REF = credentialRef("DSH_REMOTE_SESSION_SECRET");
const WEBHOOK_REF = credentialRef("DSH_REMOTE_WEBHOOK_URL");
const APP_SECRET_REF = credentialRef("DSH_REMOTE_APP_SECRET");

export interface Config {
  enabled?: boolean;
  autoStart?: boolean;
  cloudflaredPath?: string;
  caddyPath?: string;
  tunnelMode?: "quick" | "named";
  tunnelHostname?: string;
  tunnelName?: string;
  autoRestart?: boolean;
  notifyChannel?: "off" | "group" | "dm";
  notifyAppId?: string;
  notifyOpenId?: string;
  notifyChatId?: string;
  notifyChatName?: string;
  sessionDays?: number;
  alias?: string;
}

/**
 * 把飞书发消息错误转成「可执行下一步」的可读说明，同时原样保留 code / msg / log_id 供排查（Issue #40）。
 * - 已知错误给精确建议：99992361=跨应用 open_id 混用；230002=机器人不在目标群；
 *   230013=用户不可达（可用范围/权限停用/离职停用等）；230018=发言受限（群限制/禁言/被移出等多种可能，不武断归因单一原因）。
 * - 未知错误码不翻译硬猜，只保留原始 code/msg/log_id。
 */
export function explainFeishuError(code: unknown, message = "", logId = ""): string {
  const hints: Record<string, string> = {
    "99992361": "open_id 不属于当前通知应用（notifyAppId），请用同一应用重新获取 open_id",
    "230002": "通知机器人不在目标群，请先把机器人加入该群",
    "230018": "机器人发言受限：可能群设置限制发言、机器人被禁言或已被移出群，请检查群成员与发言设置",
    "230013": "目标用户不可达：可能不在当前应用可用范围内、相关权限已停用或用户已离职/停用，请检查应用可用范围与用户状态",
  };
  const raw = String(message || "unknown");
  const hint = hints[String(code)];
  const base = "发送失败 code " + String(code) + "：" + raw;
  const withHint = hint ? base + "（建议：" + hint + "）" : base;
  return logId ? withHint + "（log_id: " + logId + "）" : withHint;
}

/** 飞书 log_id 优先读官方嵌套结构 error.log_id，兼容顶层 log_id 兜底（review 修正点 1）。 */
export function extractFeishuLogId(payload: unknown): string {
  const p = (payload && typeof payload === "object") ? payload as Record<string, unknown> : {};
  const inner = (p.error && typeof p.error === "object") ? p.error as Record<string, unknown> : {};
  return String(inner.log_id || p.log_id || "");
}

export interface FeishuSendError extends Error { permanent?: boolean; feishuCode?: number; logId?: string }

/**
 * 校验发消息接口返回体：code===0 正常返回；非 0 抛带 permanent 标记的可读错误。
 * 权限/参数/接收者路由类错误是永久错误，上层不得再空转 4 次重试拖 30 秒。
 */
export function assertFeishuSendOk(sendJson: unknown): void {
  const j = (sendJson && typeof sendJson === "object") ? sendJson as Record<string, unknown> : {};
  const code = Number(j.code ?? -1);
  if (code === 0) return;
  const msg = String(j.msg || "unknown");
  const logId = extractFeishuLogId(j);
  const permanent = code === 99991672 || code === 99991661 || code === 99992361 || code === 230002 || code === 230013 || code === 230018
    || /scope|权限|permission|not found|invalid receive_id/i.test(msg);
  const suffix = !permanent ? "（若为权限问题，请确认应用已开通 im:message 发消息权限；凭据有效不代表接收人可达）" : "";
  const err = new Error(explainFeishuError(code, msg, logId) + suffix) as FeishuSendError;
  err.permanent = permanent;
  err.feishuCode = code;
  if (logId) err.logId = logId;
  throw err;
}

export type NotifyTargetResolution =
  | { kind: "app"; receiveId: string; receiveIdType: "chat_id" | "open_id" | "union_id" }
  | { kind: "webhook" }
  | { kind: "error"; error: string };

/**
 * 按「当前通知通道」严格解析唯一接收者（Issue #38，纯函数，所有自动事件与手动测试通知共用）：
 * - group：有 notifyChatId 才走应用身份发群；没有 chatId 时只看 webhook，绝不回退到私聊 openId；
 * - dm：只用 notifyOpenId（ou_ → open_id，on_ → union_id），绝不再因为残留 notifyChatId 把私聊通知发进旧群！
 */
export function resolveNotifyTarget(input: {
  channel?: string; notifyChatId?: string; notifyOpenId?: string; hasWebhook?: boolean;
}): NotifyTargetResolution {
  const channel = input.channel || "off";
  if (channel === "off") return { kind: "error", error: "通知未开启" };
  if (channel === "group") {
    const cid = String(input.notifyChatId || "").trim();
    if (cid) return { kind: "app", receiveId: cid, receiveIdType: "chat_id" };
    if (input.hasWebhook) return { kind: "webhook" };
    return { kind: "error", error: "群聊未配置：点「拉取群列表」选群（走应用），或填群机器人 webhook 地址" };
  }
  if (channel === "dm") {
    const oid = String(input.notifyOpenId || "").trim();
    if (!oid) return { kind: "error", error: "私聊需要 open_id（开放平台消息日志里可查）——不会回退使用群里残留的 chat_id" };
    return { kind: "app", receiveId: oid, receiveIdType: oid.startsWith("on_") ? "union_id" : "open_id" };
  }
  return { kind: "error", error: "未知通知通道：" + String(channel) };
}

// cordis 服务注入声明：凭据缝必须显式声明，否则 ctx.credentials 访问被拒
// ("cannot get property 'credentials' without inject"，M2 实测，事实 18)。
export const inject = ["credentials"];

// settings form（Plugins 页自动表单）。Config = zod（官方先例 dsh-plugin-market/dsh-agent-loop）。
// 运行时设置不再写 profile 用户层（写 = HMR 条目重启 = 9091 窗口 + 隧道换址）：
// 改存本插件自己的 settings.json，立即生效不重启；profile 只承载静态安装配置（路径类）。
export const Config = z.object({
  enabled: z.boolean().default(false).describe("启用远程访问（关闭即回收隧道；开启产生新的临时链接）"),
  autoStart: z.boolean().default(false).describe("跟随 DSH 启动：每次宿主启动时自动拉起隧道并经飞书推送新链接（关闭则只能手动启动）"),
  cloudflaredPath: z.string().default("").describe("cloudflared 路径（留空自动探测）"),
  caddyPath: z.string().default("").describe("caddy 路径（留空自动探测）"),
  // 兼容旧值（webhook/app 按传输方式）→ 新模型（group/dm 按收件人）：profile 遗留键不至于炸掉条目
  notifyChannel: z.preprocess((v) => (v === "webhook" || v === "app" ? "group" : v), z.enum(["off", "group", "dm"]).default("off")).describe("飞书通知：群聊或私聊"),
  notifyAppId: z.string().default("").describe("飞书 App ID（app 通道）"),
  notifyOpenId: z.string().default("").describe("私聊通知接收者 open_id（群通知不需要，页面可拉群列表自动选）"),
  notifyChatId: z.string().default("").describe("群通知 chat_id（页面「拉取群列表」自动填）"),
  notifyChatName: z.string().default("").describe("群通知显示名（随 chat_id 保存）"),
  autoRestart: z.boolean().default(true).describe("隧道进程意外退出时自动重拉（默认开）"),
  // 固定域名（Cloudflare 命名隧道）：地址恒定，需要一次 `cloudflared tunnel login` 授权 + 已托管在
  // Cloudflare 的自有域名。quick 模式零配置零账号的行为完全不变（默认）。
  tunnelMode: z.enum(["quick", "named"]).default("quick").describe("隧道模式：quick=临时隧道（免账号，地址随重启变化）；named=固定域名（自有域名恒定地址，需 Cloudflare 授权）"),
  tunnelHostname: z.string().default("").describe("固定隧道的接入域名（如 pc.example.com，需已托管在 Cloudflare；quick 模式留空）"),
  tunnelName: z.string().default("dsh-remote").describe("Cloudflare 命名隧道的隧道名（named 模式用，同名隧道不存在时自动创建）"),
  sessionDays: z.number().int().min(1).max(30).default(7).describe("远程会话有效天数（1-30，不可永久）"),
  alias: z.string().max(64).default("").describe("机器别名：飞书推送卡片与登录页显示的简称（留空只显示主机名 · IP）"),
});

// ---------- dsh-web 命令物化（issue #29：装插件即有命令；卸载后软链悬空自动失效） ----------

// 运行时真实路径：lib/index.mjs → ../bin/dsh-web.mjs（开发期 src/ 下同样成立），不写死仓库路径
function cliBinPath(): string {
  return fileURLToPath(new URL("../bin/dsh-web.mjs", import.meta.url));
}
const DSH_BIN_DIR = join(homedir(), ".dsh", "bin");
const CLI_LINK = join(DSH_BIN_DIR, "dsh-web"); // 第一级软链 → 插件已安装副本内的 bin
const NPM_BIN = join(homedir(), ".npm-global", "bin", "dsh-web"); // 第二级软链（PATH 已含 ~/.npm-global/bin）
// 退役独立网关（dsh-remote-control 时代）的命令所在目录：指向它的遗留软链在物化时定向升级（README「退役」节）
const LEGACY_GATEWAY_BIN_DIR = join(homedir(), ".remote-control", "app", "bin");

// 只创建、绝不覆盖：路径不存在才建软链；已存在且指向精确自有目标 → ok；
// 悬空且目标含 ownStaleMarker（本插件旧安装残留：宿主被杀没跑 disposer 的合法悬空链）→ 接管重建；
// 其余（外来软链/普通文件/目录）→ 告警并跳过，绝不动用户文件。
function ensureLink(ctx: AnyCtx, linkPath: string, target: string, ownStaleMarker = "", legacyTakeoverMarker = ""): "created" | "ok" | "blocked" {
  let st = null;
  try { st = lstatSync(linkPath); } catch { /* absent */ }
  if (!st) { symlinkSync(target, linkPath); return "created"; }
  if (st.isSymbolicLink() && readlinkSync(linkPath) === target) return "ok";
  if (ownStaleMarker && st.isSymbolicLink()) {
    let stale = "";
    try { stale = String(readlinkSync(linkPath)); } catch { stale = ""; }
    // S3-m2：本插件自有软链（目标串含 marker）若悬空或 realpath 指向旧版本目录（pnpm store 旧目录仍在），升级到新目标；外来软链不动
    if (stale.includes(ownStaleMarker)) {
      let sr = stale, tr = target;
      try { sr = realpathSync(stale); } catch {}
      try { tr = realpathSync(target); } catch {}
      const dangling = !existsSync(stale);
      if (dangling || sr !== tr) {
        unlinkSync(linkPath);
        symlinkSync(target, linkPath);
        say(ctx, "info", dangling
          ? `[dsh-remote] 接管旧安装残留的悬空链 ${linkPath}（原指向 ${stale}）`
          : `[dsh-remote] 更新插件命令链接到新版本目标 ${linkPath}（原指向 ${stale}）`);
        return "created";
      }
    }
  }
  if (legacyTakeoverMarker && st.isSymbolicLink()) {
    // 退役独立网关（~/.remote-control/app/bin，README「退役」节明文）的遗留指针是**存活软链**——
    // 不满足 ownStaleMarker 的悬空条件，但它不是用户自建文件，而是旧安装形态的残留：
    // 不升级就会永远抢占 PATH（2026-12-20 sami 服务器实测：dsh-web start 拉起旧 app 链与插件链打架）。
    let legacy = "";
    try { legacy = String(readlinkSync(linkPath)); } catch { legacy = ""; }
    if (legacy.includes(legacyTakeoverMarker)) {
      unlinkSync(linkPath);
      symlinkSync(target, linkPath);
      say(ctx, "info", "[dsh-remote] 升级退役网关的遗留命令链接 " + linkPath + "（原指向 " + legacy + "）——旧独立网关已退役");
      return "created";
    }
  }
  let curDesc = "";
  try { curDesc = String(readlinkSync(linkPath)); } catch { curDesc = "（非软链）"; }
  say(ctx, "warn", `[dsh-remote] ${linkPath} 已存在且不指向本插件（${curDesc}）——不动用户文件，跳过`);
  return "blocked";
}
// 装载时物化：必须是软链，绝不拷贝。每次装载（含宿主重启、entry 重启）都确保链接存在。
// 设计决策（2026-11-21 实测拍板）：disposer **不删除**软链——
//   宿主每次正常关闭（stop/Ctrl-C）都会触发 disposer，无法与「插件卸载」区分；
//   曾按 spec 原文在 disposer 删除，导致 stop 后 dsh-web 命令自我删除、无法再启动（两次实测事故）。
//   生命周期改为：卸载 → 软链悬空 → 目标消失 → CLI 闸门报「插件未安装」并给安装指引
//   （issue #29 验收明确接受悬空软链）；停用 → 链接仍在但被闸门拦住（报「插件未打开」）。
export function materializeCli(ctx: AnyCtx): void {
  try {
    const bin = cliBinPath();
    if (!existsSync(bin)) { say(ctx, "warn", `[dsh-remote] CLI 缺失，跳过物化：${bin}`); return; }
    chmodSync(bin, 0o755);
    mkdirSync(DSH_BIN_DIR, { recursive: true });
    if (ensureLink(ctx, CLI_LINK, bin, "@oh-summy/dsh-remote") === "blocked") return; // 一级被外来占用 → 不再建二级，不报就绪
    try { mkdirSync(dirname(NPM_BIN), { recursive: true }); } catch { /* exists */ }
    const npmLink = ensureLink(ctx, NPM_BIN, CLI_LINK, "", LEGACY_GATEWAY_BIN_DIR);
    if (npmLink === "ok" || npmLink === "created") {
      say(ctx, "info", "[dsh-remote] 命令已就绪：dsh-web（dsh-web help 看全部命令）");
    }
  } catch (e) {
    say(ctx, "warn", "[dsh-remote] dsh-web 命令物化失败：" + (e as Error).message);
  }
}
// ---------- small utils ----------

type AnyCtx = any;

function say(ctx: AnyCtx, method: "info" | "warn" | "error", msg: string) {
  const logger = ctx.logger;
  if (logger && typeof logger[method] === "function") logger[method](msg);
  else if (method === "info") console.log(msg);
  else console.error(msg);
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function findBinary(config: Config, name: "cloudflared" | "caddy"): string {
  const custom = name === "cloudflared" ? config.cloudflaredPath : config.caddyPath;
  const candidates = [custom, join(homedir(), ".remote-control", "bin", name)];
  for (const p of candidates) if (p && existsSync(p)) return p;
  return name;
}

// ---------- 首次配置装齐组件（负责人 2026-12-16 要求：必要的组件/库/包首次配置时一起装好，别人也能装能用） ----------
// cloudflared / caddy 官方静态二进制直下到插件探测目录（~/.remote-control/bin，findBinary 第一优先），
// 不依赖 brew、不需要 root；下载二进制安全 + 跟随重定向（GitHub release 会 302）。
const CF_RELEASE_BASE = "https://github.com/cloudflare/cloudflared/releases/latest/download";
const DEPS_BIN_DIR = join(homedir(), ".remote-control", "bin");
const DEPS_SIZE_LIMIT = 300 * 1024 * 1024;

// 平台 → cloudflared 官方资产（darwin 发 tgz 包，linux 发裸二进制；名字以官方 release 页为准）
export function cloudflaredAsset(platform: string, arch: string): { url: string; extract: "tgz" | "raw" } | null {
  const a = arch === "arm64" ? "arm64" : arch === "x64" ? "amd64" : "";
  if (!a) return null;
  if (platform === "darwin") return { url: `${CF_RELEASE_BASE}/cloudflared-darwin-${a}.tgz`, extract: "tgz" };
  if (platform === "linux") return { url: `${CF_RELEASE_BASE}/cloudflared-linux-${a}`, extract: "raw" };
  return null;
}

// 平台 → caddy 官方下载 API（返回裸二进制，os/arch 直接参数化）
export function caddyDownloadUrl(platform: string, arch: string): string | null {
  const a = arch === "arm64" ? "arm64" : arch === "x64" ? "amd64" : "";
  if (!a) return null;
  if (platform === "darwin" || platform === "linux") return `https://caddyserver.com/api/download?os=${platform}&arch=${a}`;
  return null;
}

// 组件缺失判定（与 envcheck 同语义：findBinary 找不到再 which 兜底）
export function binaryMissing(name: "cloudflared" | "caddy", config: Config): boolean {
  const p = findBinary(config, name);
  if (p !== name && existsSync(p)) return false;
  const w = spawnSync("which", [name], { encoding: "utf8", timeout: 5000 });
  return !(w.status === 0 && (w.stdout || "").trim());
}

// 二进制安全下载（Buffer 聚合；直连 agent:false，与通知/自检同一套网络策略）
function downloadBuffer(urlStr: string, timeoutMs = 300_000, redirects = 0): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (redirects > 5) { reject(new Error("重定向过多：" + urlStr.slice(0, 80))); return; }
    let u: URL;
    try { u = new URL(urlStr); } catch { reject(new Error("非法下载地址：" + urlStr.slice(0, 80))); return; }
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.get({
      hostname: u.hostname.replace(/^\[|\]$/g, ""),
      port: u.port || (u.protocol === "https:" ? 443 : 80),
      path: u.pathname + u.search,
      headers: { "User-Agent": "dsh-remote-deps" },
      agent: false,
    }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        downloadBuffer(new URL(res.headers.location, u).toString(), timeoutMs, redirects + 1).then(resolve, reject);
        return;
      }
      if (status !== 200) { res.resume(); reject(new Error("下载失败 HTTP " + status + "：" + urlStr.slice(0, 90))); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      const timer = setTimeout(() => req.destroy(new Error("下载超时（" + Math.round(timeoutMs / 1000) + "s）")), timeoutMs);
      res.on("data", (c: Buffer) => {
        chunks.push(c); size += c.length;
        if (size > DEPS_SIZE_LIMIT) req.destroy(new Error("下载体积异常（>300MB）"));
      });
      res.on("end", () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
      res.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
    });
    req.on("error", (e: Error) => reject(e));
  });
}

interface DepsInstallState {
  running: boolean;
  targets: string[];
  startedAt: number;
  log: string[];
  error: string;
}
let depsInstallState: DepsInstallState = { running: false, targets: [], startedAt: 0, log: [], error: "" };

// 安装单个二进制：下载 → （tgz 解包）→ 0o755 落盘 → --version 自检（失败不留半残产物）
async function installOneBinary(name: "cloudflared" | "caddy"): Promise<void> {
  const plat = process.platform;
  const asset = name === "cloudflared" ? cloudflaredAsset(plat, process.arch) : caddyDownloadUrl(plat, process.arch);
  if (!asset) throw new Error("不支持的平台：" + plat + "/" + process.arch);
  const url = typeof asset === "string" ? asset : asset.url;
  const extract = typeof asset === "string" ? "raw" : asset.extract;
  depsInstallState.log.push(`[${name}] 下载 ${url.slice(0, 110)} …`);
  const buf = await downloadBuffer(url);
  depsInstallState.log.push(`[${name}] 下载完成（${Math.round(buf.length / 1024 / 1024)}MB）`);
  mkdirSync(DEPS_BIN_DIR, { recursive: true });
  const dest = join(DEPS_BIN_DIR, name);
  const tmp = dest + ".download";
  if (extract === "tgz") {
    const tgz = tmp + ".tgz";
    const stage = tmp + ".stage";
    try {
      writeFileSync(tgz, buf);
      mkdirSync(stage, { recursive: true });
      const r = spawnSync("tar", ["-xzf", tgz, "-C", stage], { encoding: "utf8", timeout: 60_000 });
      if (r.status !== 0) throw new Error("解压失败（tar）：" + ((r.stderr || r.stdout || "").slice(0, 120)));
      const extracted = join(stage, name);
      if (!existsSync(extracted)) throw new Error("压缩包内未找到 " + name);
      renameSync(extracted, tmp);
    } finally {
      try { rmSync(tgz, { force: true }); } catch { /* absent */ }
      try { rmSync(stage, { recursive: true, force: true }); } catch { /* absent */ }
    }
  } else {
    writeFileSync(tmp, buf);
  }
  chmodSync(tmp, 0o755);
  const v = spawnSync(tmp, ["--version"], { encoding: "utf8", timeout: 15_000 });
  if (v.status !== 0) {
    try { rmSync(tmp, { force: true }); } catch { /* absent */ }
    throw new Error(name + " 安装后自检失败（--version 异常）：" + ((v.stderr || v.stdout || "").slice(0, 120)));
  }
  renameSync(tmp, dest); // POSIX rename 原子替换：旧版本进程不受影响，新启动即用新版
  depsInstallState.log.push(`[${name}] 安装完成：` + String(v.stdout || "").trim().slice(0, 60));
}

// 后台安装（立即返回，进度经 /rc-api/state 轮询）：brew 不需要、root 不需要，装到插件自有目录
async function runDepsInstall(ctx: AnyCtx, targets: Array<"cloudflared" | "caddy">): Promise<void> {
  depsInstallState = { running: true, targets: [...targets], startedAt: Date.now(), log: [], error: "" };
  void (async () => {
    try {
      for (const t of targets) await installOneBinary(t);
      pushEvent("init", "组件安装完成：" + targets.join("、") + "（用时 " + Math.round((Date.now() - depsInstallState.startedAt) / 1000) + "s）");
    } catch (e) {
      depsInstallState.error = (e as Error).message;
      pushEvent("down", "组件安装失败：" + depsInstallState.error);
    }
    depsInstallState.running = false;
  })();
}

function hex(bytes: number): string {
  return crypto.randomBytes(bytes).toString("hex");
}

function timingSafeEq(a: string, b: string): boolean {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function htmlEsc(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function readBody(req: http.IncomingMessage, limit = BODY_LIMIT): Promise<string> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new Error("body too large");
  }
  return body;
}

// ---------- events (module-level：跨条目重启保留最近事件) ----------

const events: Array<{ time: string; type: string; detail: string }> = [];

// 读回上一段进程留下的事件（重启不该把排查线索清零——复审 A-P2-4 / B-P2-5）
function loadEvents(): void {
  try {
    const prev = JSON.parse(readFileSync(join(RUN_DIR, "events.json"), "utf8"));
    if (!Array.isArray(prev)) return;
    for (const e of prev.slice(0, 20)) {
      if (e && typeof e.time === "string" && typeof e.detail === "string") {
        events.push({ time: e.time, type: String(e.type || ""), detail: e.detail });
      }
    }
  } catch { /* 没有或坏了 → 从空开始 */ }
}

function pushEvent(type: string, detail: string) {
  events.unshift({ time: new Date().toISOString().replace("T", " ").slice(0, 19), type, detail });
  if (events.length > 20) events.pop();
  // 原子写（复审 P2-12）：直写会在崩溃时留下半截 JSON，管理页与测试都 JSON.parse 失败
  try {
    const tmp = join(RUN_DIR, "events.json.tmp");
    writeFileSync(tmp, JSON.stringify(events, null, 2));
    renameSync(tmp, join(RUN_DIR, "events.json"));
  } catch { /* best effort */ }
}

// ---------- module state ----------

let cfg: Config = {};
let currentUrl = "";
let lastAnnouncedUrl = ""; // 已推送过的 URL（跨 spawn 去重，不随 spawn 重置）
let sessionSecret = ""; // 本插件会话 HMAC 密钥：签发/校验 rc_session 的带过期令牌（审查 #47）
let toggleBusy = false; // 启停串行化（审查 #48）：并发 toggle 立即 409，不叠 spawn
let stopInProgress = false; // 显式停止进行中（区别于 legacy stopping 旗标在停止完成后仍保持 true 的内部约定）
let lifecycleChain: Promise<unknown> = Promise.resolve(); // Issue #33：boot(autoStart) 与 toggle 共享同一条 Promise 串行队列，防并发双拉
function withLifecycleLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = lifecycleChain.then(fn, fn);
  lifecycleChain = next.then(() => undefined, () => undefined);
  return next;
}
// named 模式授权流：`cloudflared tunnel login` 的子进程句柄与已捕获的授权链接。
// 登录子进程只在「发起授权」时拉起（远端用户拿到链接去任意设备授权），cert.pem 落地后自动收掉。
let cfLoginChild: ChildProcess | null = null;
let cfLoginUrl = "";
// ---------- 会话令牌：HMAC(exp) 签名 + 服务端过期校验（审查 #47） ----------
// 旧设计：rc_session = 静态 32-hex（服务端永久有效）。新设计：v1.<expB64url>.<hmac>，
// 服务端校验签名与 exp > now；泄露的令牌在 exp 后自动失效。重置密码轮换 sessionSecret → 旧令牌全部失效。
export function signSession(exp: number, secret: string): string {
  const payload = Buffer.from(String(exp)).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `v1.${payload}.${sig}`;
}
export function verifySession(token: string, secret: string, now = Date.now()): boolean {
  const m = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token);
  if (!m) return false;
  const sig = crypto.createHmac("sha256", secret).update(m[1]).digest("base64url");
  if (!timingSafeEq(m[2], sig)) return false;
  const exp = Number(Buffer.from(m[1], "base64url").toString("utf8"));
  return Number.isFinite(exp) && exp > now;
}
let dshSessionSecret = ""; // DSH 的 browser-session secret（签 dsh-auth-* cookie，读自凭据缝文件）
let password = "";
// ---------- 代（generation）隔离 ----------
// 复审 B-P0-1/P0-2：句柄原先是模块级变量，条目重载（HMR/patchReload live）时
// 「上一代的 disposer」会杀掉**新一代**的子进程并关掉新一代的管理面，
// 而上一代的子进程反而变成孤儿占着 4080 → 插件彻底哑火、且每次重载泄漏一个 9091 listener。
// 现在每个 fiber 代持有自己的句柄：disposer 只收自己那一代；新一代启动时先把上一代收干净。
interface GenState {
  dead: boolean;
  caddy: ChildProcess | null;
  tunnel: ChildProcess | null;
  server: http.Server | null;
  watchdog: ChildProcess | null;
}
let gen: GenState = { dead: false, caddy: null, tunnel: null, server: null, watchdog: null };
let urlTimer: NodeJS.Timeout | null = null;
let tunnelRespawnTimer: NodeJS.Timeout | null = null; // 隧道退避重拉专用句柄（模式切换/停止时精准清理，Issue #94）
let stopping = false; // 命令式停止中：子进程 exit 回调不得当作崩溃重拉
let fiberAlive: (() => boolean) | null = null; // 当前 fiber 的生命旗标（spawn 系函数经它判定是否续命）
const timers = new Set<NodeJS.Timeout>(); // respawn 定时器登记：disposer 统一清理（第 2 轮自审 P0-1）
const failCounts = new Map<string, { count: number; until: number }>();
const revealAt = new Map<string, number>();
let failStreak = 0; // 连续失败次数（退避用；事件关闭后清零）
let stabilityTimer: NodeJS.Timeout | null = null; // 稳定窗口定时器（确认恢复用）
let gateFailStreak = 0; // 密码门（caddy）侧连续失败次数——与隧道侧各算各的
let caddyStartedAt = 0; // 密码门本次启动时刻（判断「稳定跑过一分钟」）
let cloudflaredStartedAt = 0; // 隧道本次启动时刻（稳定窗口要「同一个进程连续存活够久」）
let lastFailReason = ""; // 最近一次失败原因（管理面展示 + 通知正文）
let lastNotifyError = ""; // 最近一次飞书投递失败原因——「为什么我没收到消息」要能在页面上看到
// 故障事件（incident）状态机：从第一次失败起，到连续健康 INCIDENT_CLOSE_MS 为止算一次事件。
// 事件内「已断开」「已恢复」各只推一条 —— 抖动风暴（隧道起来就死）不会成对刷屏。
// 事故 2026-11-28 的旧实现把闸门绑在「上次通知时间」上，恢复时清零 → 抖动时闸门等于没有。
let incident = newIncidentState();
let shutdownNotified = false; // 「DSH 本体已停止」已发过：CLI 停机路径经 /rc-api/shutdown-notify 发，disposer 去重
let incidentTimer: NodeJS.Timeout | null = null; // 事件收尾巡检定时器
let upstreamReady = true; // DSH 上游 3080 是否可达（/rc-auth 探测）
let upstreamCheckedAt = 0; // 上次探测时间戳

function notifyText(): string {
  return password; // 换址通知必带完整密码（自救需要，用户拍板不做档位）
}

// ---------- notify ----------

// 卡片结构为「复制友好」设计：标签行 / 内容行各自独立 div 区块，区块间天然留白；
// "---" 渲染为分隔线。链接在正文里本身可点可复制，不再放「打开 DSH」按钮（主人拍板：冗余）。
const MARKET_URL = "https://github.com/oh-summy/dsh-nano-market";

// ---------- 机器身份（别名 + 主机名 + 内网 IP） ----------
// 多台机器都开远程访问时，推送/登录页据此区分是哪一台。
// IP 取第一个非内部 IPv4（内网地址；公网出口 IP 会随网络变，不取）。
function primaryLanIp(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === "IPv4" && !net.internal) return net.address;
    }
  }
  return "";
}
const MACHINE_HOST = hostname();
const MACHINE_IP = primaryLanIp();
// URL 捕获规则纯函数（审查三轮 P1-1 用例）：每次捕获都恢复 currentUrl；通知去重单独判。
export function applyCapturedUrl(url: string, lastAnnouncedUrl: string): { currentUrl: string; changed: boolean; announce: boolean } {
  const announce = url !== lastAnnouncedUrl;
  const changed = lastAnnouncedUrl !== "" && announce; // 有已推送旧值且 URL 变化 = changed；首捕获 = started
  return { currentUrl: url, changed, announce };
}

// ---------- 隧道地址解析（事故 2026-11-28 的致命项） ----------
// cloudflared 建隧道成功时打印 https://<隧道ID>.trycloudflare.com；
// 但它「请求隧道失败」时打印的是请求地址 https://api.trycloudflare.com/tunnel。
// 旧正则 /https:\/\/[a-z0-9-]+\.trycloudflare\.com/ 分不清这两者，后果有两条：
//   ① 推给飞书的「访问地址」变成 api.trycloudflare.com——打不开，密码还跟着发出去；
//   ② 隧道根本没起来，却对外宣称「远程访问已开启」。
// 现在只认真正的隧道地址：子域名必须是 cloudflared 分配的隧道 ID（多词连字符形状），
// 且排除 Cloudflare 的 API 端点（api / api-2 …）。
// 注意：不再按「这行含不含 error」来跳过——cloudflared 2026.8.2 的地址行与
// 「Your quick Tunnel has been created!」是**两行**，且日后文案可能变；靠形状校验更稳。
const RESERVED_TUNNEL_HOSTS = new Set(["api", "www", "blog", "docs", "help"]);

export function isTunnelLabel(label: string): boolean {
  const l = String(label || "").toLowerCase();
  if (!l) return false;
  if (RESERVED_TUNNEL_HOSTS.has(l)) return false;
  if (l.startsWith("api")) return false; // api / api-2：Cloudflare 的 API 端点，不是隧道
  return l.includes("-") || /\d/.test(l);
}

export function extractTunnelUrl(logText: string): string {
  for (const line of String(logText || "").split("\n")) {
    const m = /https:\/\/([a-z0-9-]+)\.trycloudflare\.com/i.exec(line);
    if (!m) continue;
    if (!isTunnelLabel(m[1])) continue;
    return "https://" + m[1].toLowerCase() + ".trycloudflare.com";
  }
  return "";
}

// ---------- 固定域名（Cloudflare 命名隧道）----------
// quick 模式的全部行为保持不变；named 模式复用同一套密码门/通知/看门狗，
// 只有「隧道进程怎么拉、地址从哪来」两处不同（评审要求：做成通用配置，别人也能用）。

// cloudflared 的授权凭据（tunnel login 产出）与插件自有 config 的固定路径
export function cfCertPath(): string {
  return join(homedir(), ".cloudflared", "cert.pem");
}
export function namedConfigFile(): string {
  return join(RUN_DIR, "cloudflared-named.yml");
}

// 接入域名（named 模式）：合法 DNS 主机名，至少两个 label，拒绝路径/端口/协议前缀
export function isValidHostname(input: string): boolean {
  const s = String(input || "").trim().toLowerCase();
  if (!s || s.length > 253) return false;
  const labels = s.split(".");
  if (labels.length < 2) return false;
  return labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
}

// 隧道名（named 模式）：只留 cloudflared 允许的字符，防注入进 spawn argv / config 文件
export function sanitizeTunnelName(input: string): string {
  return String(input || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
}

// `cloudflared tunnel list --output json` 的 stdout → [{id,name}]；
// 版本升级提示等 WRN 走 stderr，stdout 应为纯 JSON——但绝不因坏输出抛错（配置失败不许打断主链路）
export function parseTunnelList(stdout: string): Array<{ id: string; name: string }> {
  try {
    const j = JSON.parse(String(stdout || "[]"));
    if (!Array.isArray(j)) return [];
    return j
      .filter((x: any) => x && typeof x.id === "string" && typeof x.name === "string")
      .map((x: any) => ({ id: x.id, name: x.name }));
  } catch {
    return [];
  }
}

// `cloudflared tunnel login` 的 stdout → 授权链接（远端用户要在任意设备的浏览器打开它）
export function extractLoginUrl(logText: string): string {
  const m = /https:\/\/dash\.cloudflare\.com\/argotunnel\?[^\s"']+/i.exec(String(logText || ""));
  return m ? m[0] : "";
}

// named 模式的「地址已就绪」判据：日志出现 Registered tunnel connection（quick 模式看 trycloudflare 域名）
export function logHasRegisteredConnection(logText: string): boolean {
  return /Registered tunnel connection/i.test(String(logText || ""));
}

// 插件自有 config 文件内容：绝不写 ~/.cloudflared/config.yml（那是用户手动配隧道的地盘，可能挂着别的隧道）
export function renderNamedConfig(tunnelId: string, credentialsFile: string, tunnelHostname: string): string {
  return `tunnel: ${tunnelId}
credentials-file: ${credentialsFile}
ingress:
  - hostname: ${tunnelHostname}
    service: http://127.0.0.1:${GATE_PORT}
  - service: http_status:404
`;
}

// named 模式的 spawn argv：与 quick 同样的 no-autoupdate/http2 语义；argv 形状同时是孤儿识别的依据
export function namedTunnelArgs(configPath: string, tunnelName: string): string[] {
  return ["tunnel", "--config", configPath, "--no-autoupdate", "--protocol", "http2", "run", tunnelName];
}

// 失败原因翻译（可诊断）：cloudflared 的报错行 → 一句人话 + 原始尾巴。
// 尾巴保留是有意的：fake-ip（198.18.0.x）这类代理劫持线索就在里面。
// 绝不抛异常：诊断代码一旦抛错就会打断「重拉 + 通知」这条主链路（事故复审 P0-1）。
export function describeTunnelFailure(logText: string): string {
  try {
    const text = String(logText || "");
    // 每个分支都必须带捕获组，否则 m[1] 是 undefined（复审 P0-1 的原始 bug）
    const m = /failed to request quick Tunnel:?\s*([^\n]*)/i.exec(text)
      || /\b(?:ERR|FATAL|ERROR)\b[:\s]+([^\n]*)/i.exec(text)
      || /\berror:\s*([^\n]*)/i.exec(text);
    const raw = String((m && m[1]) || "").trim().replace(/["']+$/, "");
    if (!raw) return "";
    let reason = "";
    if (/connection reset by peer/i.test(raw)) reason = "连接被重置";
    else if (/no such host/i.test(raw)) reason = "DNS 解析失败";
    else if (/timeout|timed out/i.test(raw)) reason = "连接超时";
    else if (/connection refused/i.test(raw)) reason = "连接被拒绝";
    else if (/forbidden|unauthorized/i.test(raw)) reason = "被拒绝";
    else if (/certificate|tls|ssl/i.test(raw)) reason = "TLS 握手失败";
    const tail = raw.length > 140 ? raw.slice(0, 140) + "…" : raw;
    return reason ? reason + "：" + tail : tail;
  } catch {
    return ""; // 诊断失败不许影响主链路
  }
}

// 重拉退避（纯函数，可测）：5s → 10s → 20s → 40s → 60s（封顶）。
// 事故 2026-11-28：固定 5s 重试在「网络起不来」时等于每 5 秒烧一次 + 推一条飞书。
export function respawnDelayMs(attempt: number): number {
  const n = Math.max(0, Math.floor(Number(attempt) || 0));
  return Math.min(RESPAWN_DELAY_MS * Math.pow(2, n), RESPAWN_MAX_DELAY_MS);
}

// ---------- 故障事件状态机（纯函数，可测） ----------
// 一次「事件」= 从第一次失败开始，到连续健康 INCIDENT_CLOSE_MS 为止。
// 两条推送通道，各自节流：
//   「已断开」：主人刚被告知「已恢复」之后又坏了 → **必须**送达（否则主人的认知停在「已正常」）；
//              否则按 DOWN_NOTIFY_INTERVAL_MS 节流（同一次持续故障不刷屏）。
//   「已恢复」：按 DOWN_NOTIFY_INTERVAL_MS 节流（抖动时不成对刷屏）。
// 事件关闭时若地址换过，补推一条最新地址（保证主人手里的链接是最新的）。
export interface IncidentState {
  open: boolean; // 故障事件进行中
  lastFailureAt: number; // 最近一次失败时刻（事件关闭的计时基准）
  lastDownAt: number; // 上次「已断开」推送时刻（节流）
  lastRecoveredAt: number; // 上次「已恢复」推送时刻（节流）
  lastWasRecovered: boolean; // 上一条推送是不是「已恢复」——= 主人以为一切正常
}

export function newIncidentState(): IncidentState {
  return { open: false, lastFailureAt: 0, lastDownAt: 0, lastRecoveredAt: 0, lastWasRecovered: false };
}

// 发生失败：新事件必推「已断开」；老事件里「刚恢复过又坏了」也必推；其余按节流静默
export function incidentOnFailure(s: IncidentState, now: number, intervalMs = DOWN_NOTIFY_INTERVAL_MS): { state: IncidentState; notify: boolean } {
  if (!s.open) {
    return {
      state: { open: true, lastFailureAt: now, lastDownAt: now, lastRecoveredAt: s.lastRecoveredAt, lastWasRecovered: false },
      notify: true,
    };
  }
  const notify = s.lastWasRecovered || (now - s.lastDownAt >= intervalMs);
  return {
    state: { ...s, lastFailureAt: now, lastDownAt: notify ? now : s.lastDownAt, lastWasRecovered: false },
    notify,
  };
}

// 确认恢复（稳定窗口到了）：按节流推「已恢复」（带最新地址 + 密码）
export function incidentOnRecovery(s: IncidentState, now: number, intervalMs = DOWN_NOTIFY_INTERVAL_MS): { state: IncidentState; notify: boolean } {
  const notify = s.open && (now - s.lastRecoveredAt >= intervalMs);
  return {
    state: { ...s, lastRecoveredAt: notify ? now : s.lastRecoveredAt, lastWasRecovered: notify },
    notify,
  };
}

// 连续健康够久：关闭事件（下次故障可以重新推；节流时间戳保留）
export function incidentOnHealthy(s: IncidentState, now: number, closeMs = INCIDENT_CLOSE_MS): { state: IncidentState; closed: boolean } {
  if (!s.open) return { state: s, closed: false };
  if (now - s.lastFailureAt < closeMs) return { state: s, closed: false };
  return { state: { ...newIncidentState(), lastDownAt: s.lastDownAt, lastRecoveredAt: s.lastRecoveredAt }, closed: true };
}

// ---------- 孤儿进程识别（纯函数，可测） ----------
// 严格按 argv 形状认进程，绝不用子串匹配：
// 事故复审 P0-2：子串匹配 "http://127.0.0.1:4080" 会连用户的
// `curl http://127.0.0.1:4080/...`、`grep 127.0.0.1:4080` 一起杀掉。
export interface OwnedPidOptions {
  caddyConfigPath: string; // 本插件 Caddyfile 的绝对路径（精确相等）
  tunnelEntry: string; // 本插件的 tunnel 目标（精确相等）
  tunnelConfigPath?: string; // named 模式：插件自有 config 的绝对路径（精确相等）
  tunnelName?: string; // named 模式：隧道名（精确相等）
}

/** 精确形状匹配单个进程的 argv token 数组（同时供 ps 扫描与 pid 文件身份复核使用，Issue #33/#92）。 */
export function matchesOwnedKind(kind: "caddy" | "cloudflared", argvTokens: string[], opts: OwnedPidOptions): boolean {
  if (!Array.isArray(argvTokens) || argvTokens.length === 0) return false;
  const bin = (argvTokens[0] || "").split("/").pop() || "";
  if (bin !== kind) return false;
  const argv = argvTokens;
  if (kind === "caddy") {
    // caddy run --config <本插件的 Caddyfile>（要求 run 子命令 + 精确 config 路径）
    const i = argv.indexOf("--config");
    return argv[1] === "run" && i >= 0 && argv[i + 1] === opts.caddyConfigPath;
  }
  const args = argv.slice(1);
  if (opts.tunnelConfigPath && opts.tunnelName) {
    const expectNamed = namedTunnelArgs(opts.tunnelConfigPath, opts.tunnelName);
    if (args.length === expectNamed.length && args.every((a, i) => a === expectNamed[i])) return true;
  }
  const expect = ["tunnel", "--url", opts.tunnelEntry, "--no-autoupdate", "--protocol", "http2"];
  return args.length === expect.length && args.every((a, i) => a === expect[i]);
}

export function findOwnedPids(psOutput: string, opts: OwnedPidOptions): number[] {
  const found: number[] = [];
  for (const line of String(psOutput || "").split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    if (!pid || pid === process.pid) continue;
    const argv = m[2].trim().split(/\s+/);
    if (matchesOwnedKind("caddy", argv, opts) || matchesOwnedKind("cloudflared", argv, opts)) found.push(pid);
  }
  return found;
}

// ---------- Linux /proc 进程身份读取（无 ps/lsof 依赖）与 owner 记录（Issue #33） ----------

/** 解析 /proc/<pid>/stat：以最后一个 ")" 分隔 comm（comm 里可能有空格和括号），取 state 与 starttime（第 22 字段）。 */
export function parseProcStat(text: string): { state: string; starttime: string } | null {
  const s = String(text || "");
  const closeParen = s.lastIndexOf(")");
  if (closeParen < 0) return null;
  const rest = s.slice(closeParen + 1).trim().split(/\s+/);
  if (rest.length < 20) return null;
  const state = rest[0] || "";
  const starttime = rest[19] || "";
  if (!state || !starttime) return null;
  return { state, starttime };
}

/** 解析 pid 文件或 .owner.json：兼容旧版纯数字文本与新版 JSON 对象，非法返回 null。 */
export function parsePidRecord(text: string): { pid: number; executable?: string; args?: string[]; startToken?: string; generation?: number } | null {
  const t = String(text || "").trim();
  if (!t) return null;
  if (/^\d+$/.test(t)) {
    const pid = Number(t);
    return pid > 0 ? { pid } : null;
  }
  try {
    const o = JSON.parse(t);
    if (!o || typeof o !== "object" || !(Number(o.pid) > 0)) return null;
    return {
      pid: Number(o.pid),
      ...(typeof o.executable === "string" ? { executable: o.executable } : {}),
      ...(Array.isArray(o.args) ? { args: o.args.map(String) } : {}),
      ...(typeof o.startToken === "string" ? { startToken: o.startToken } : {}),
      ...(typeof o.generation === "number" ? { generation: o.generation } : {}),
    };
  } catch { return null; }
}

/** 纯函数复核 pid 文件候选身份（Issue #33）：必须精确 argv 形状匹配；若有 owner 记录 startToken 或当前 startToken 可得则必须一致；startToken 不符绝不杀。 */
export function verifyCandidateIdentity(input: {
  kind: "caddy" | "cloudflared";
  recordPid: number;
  currentPid: number;
  recordStartToken?: string;
  currentStartToken?: string;
  currentArgv: string[] | null;
  opts: OwnedPidOptions;
  hasOwnedLogFd?: boolean | null;
  pidCwdMatches?: boolean | null;
}): boolean {
  const { kind, recordPid, currentPid, recordStartToken, currentStartToken, currentArgv, opts } = input;
  if (!recordPid || recordPid !== currentPid || currentPid === process.pid) return false;
  // startToken 两侧都有值时必须相等（防 PID 复用）；任一侧不可得时不单独据此杀，还须完整 argv/FD 证据
  if (recordStartToken && currentStartToken && recordStartToken !== currentStartToken) return false;
  if (!currentArgv || !matchesOwnedKind(kind, currentArgv, opts)) return false;
  // 对没有 owner 记录（无 startToken 绑定）的遗留 cloudflared 进程，通用 --url 参数不足以证明归属：还需 fd 日志归属证据
  if (kind === "cloudflared" && !(recordStartToken && currentStartToken) && input.hasOwnedLogFd !== true) return false;
  if (kind === "caddy" && input.pidCwdMatches === false) return false;
  return true;
}

function readProcStatInfo(pid: number): { state: string; starttime: string } | null {
  try { return parseProcStat(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return null; }
}

function procStartTokenOf(pid: number): string {
  const st = readProcStatInfo(pid);
  if (!st || st.state === "Z") return "";
  return st.starttime;
}

/** 读取精确 argv 数组：Linux 优先 /proc/<pid>/cmdline（NUL 分隔，不靠 ps），macOS/其它用 ps -o args=。读不到返回 null。 */
function procArgvTokens(pid: number): string[] | null {
  try {
    const raw = readFileSync(`/proc/${pid}/cmdline`, "utf8");
    const arr = raw.split("\0").filter(Boolean);
    if (arr.length) return arr;
  } catch { /* 非 Linux /proc 不可读 → 走 ps */ }
  try {
    const r = spawnSync("ps", ["-p", String(pid), "-o", "args="], { encoding: "utf8" });
    if (r.error || r.status !== 0) return null;
    const t = String(r.stdout || "").trim();
    if (!t) return null;
    return t.split(/\s+/);
  } catch { return null; }
}

/** 无 ps 环境下枚举 /proc 全部进程的 pid+argv，拼成 findOwnedPids 兼容的文本。 */
function procfsProcessTable(): string {
  const lines: string[] = [];
  try {
    for (const ent of readdirSync("/proc")) {
      if (!/^\d+$/.test(ent)) continue;
      const pid = Number(ent);
      if (pid === process.pid) continue;
      try {
        const raw = readFileSync(`/proc/${pid}/cmdline`, "utf8");
        const arr = raw.split("\0").filter(Boolean);
        if (arr.length) lines.push(`${pid} ${arr.join(" ")}`);
      } catch { /* 进程已退出或无权限 */ }
    }
  } catch { /* 非 Linux */ }
  return lines.join("\n");
}

/** 强归属证据：子进程 stdout/stderr 的 fd 指向本插件的 cloudflared.log（本插件 spawn 时就是这样重定向的）。 */
function realpathOrSelf(p: string): string {
  try { return realpathSync(p); } catch { return p; }
}

function hasOwnedLogFd(pid: number, logName = "cloudflared.log"): boolean {
  const wantRaw = join(RUN_DIR, logName);
  const want = realpathOrSelf(wantRaw);
  let readableFds = 0;
  for (const fd of ["1", "2"]) {
    try {
      const target = readlinkSync(`/proc/${pid}/fd/${fd}`);
      readableFds++; // 只有真的读到链接才计数（复审 B1：原先在 readlink 前计数导致 macOS 直接 return false 走不到 lsof）
      if (target === wantRaw || realpathOrSelf(target) === want) return true;
    } catch { /* 非 Linux /proc 或 fd 不可读 */ }
  }
  if (readableFds > 0) return false; // /proc 可读但未指向本插件日志：明确不符
  // macOS / 无 /proc 环境：用 lsof -Fn 精确比对 n<绝对路径>（双侧 realpath 归一化）
  try {
    const r = spawnSync("lsof", ["-p", String(pid), "-Fn"], { encoding: "utf8" });
    if (r.error || r.status !== 0) return false;
    for (const line of String(r.stdout || "").split("\n")) {
      if (!line.startsWith("n")) continue;
      const p = line.slice(1).trim();
      if (p === wantRaw || p === want || realpathOrSelf(p) === want) return true;
    }
    return false;
  } catch { return false; }
}

/** 若可读 /proc/<pid>/cwd 则核对 cwd 是否为本插件 RUN_DIR（返回 null 表示平台无 /proc 该字段未知）。 */
function procCwdMatches(pid: number): boolean | null {
  try { return readlinkSync(`/proc/${pid}/cwd`) === RUN_DIR; } catch { return null; }
}

let ownerGeneration = 0;
/** 原子写身份记录 <name>.owner.json（保留纯数字 <name>.pid 供 shell 看门狗与旧 CLI 读取）。 */
function writeOwnerRecord(name: "caddy" | "cloudflared", pid: number | undefined, execPath: string, args: string[]): void {
  if (!pid) return;
  const body = JSON.stringify({
    pid,
    executable: execPath,
    args: [execPath, ...args],
    startToken: procStartTokenOf(pid),
    generation: ++ownerGeneration,
  }, null, 2);
  try {
    const target = join(RUN_DIR, name + ".owner.json");
    const tmp = target + ".tmp";
    writeFileSync(tmp, body);
    renameSync(tmp, target);
  } catch { /* 记录写失败仅降低回收凭据，不影响运行 */ }
}

function removeOwnerRecordIfMatch(name: "caddy" | "cloudflared", pid: number | undefined): void {
  try {
    if (!pid) return;
    const rec = parsePidRecord(readFileSync(join(RUN_DIR, name + ".owner.json"), "utf8"));
    if (rec?.pid === pid) rmSync(join(RUN_DIR, name + ".owner.json"), { force: true });
  } catch { /* absent */ }
}

/** Caddy 监听就绪检查点（Issue #33）：等 GATE_PORT 监听成功或进程退出/超时，避免密码门没起来就拉隧道。 */
export async function waitForGateListening(opts: {
  checkBusy: (port: number) => Promise<boolean>;
  isAlive: () => boolean;
  port: number;
  timeoutMs?: number;
  stepMs?: number;
}): Promise<boolean> {
  const deadline = Date.now() + (opts.timeoutMs ?? 8000);
  const step = opts.stepMs ?? 150;
  while (Date.now() < deadline) {
    if (!opts.isAlive()) return false;
    if (await opts.checkBusy(opts.port)) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return opts.isAlive() && (await opts.checkBusy(opts.port));
}

/** 计算对外状态阶段（Issue #33）：期望 enabled、瞬时 phase 与实际 running 分离。 */
export function computeRuntimePhase(input: {
  stopping?: boolean;
  enabled: boolean;
  caddyAlive: boolean;
  tunnelAlive: boolean;
  hasUrl: boolean;
  failReason?: string;
}): "stopped" | "starting" | "running" | "error" | "stopping" {
  if (input.stopping) return "stopping";
  if (input.caddyAlive && input.tunnelAlive && input.hasUrl) return "running";
  // Issue #33 验收：URL 超时等故障未拿到地址时进入 error
  if (input.failReason && !input.hasUrl && input.enabled) return "error";
  if (input.caddyAlive || input.tunnelAlive) return "starting";
  return "stopped";
}

function computePhaseSnapshot(): string {
  return computeRuntimePhase({
    stopping: stopInProgress,
    enabled: cfg.enabled === true,
    caddyAlive: Boolean(gen.caddy?.pid && pidAlive(gen.caddy.pid)),
    tunnelAlive: Boolean(gen.tunnel?.pid && pidAlive(gen.tunnel.pid)),
    hasUrl: Boolean(currentUrl),
    failReason: lastFailReason,
  });
}

/**
 * 解析 toggle 目标态（Issue #33）：
 * - 带 body `{enabled}` 时永远按请求值执行（幂等启动 {enabled:true} 在隧道已死、even persistedEnabled=true 时也会走 startTunnel 真正拉起，不会「点启动变成停」）；
 * - 无 body 的旧调用方（如旧版 harness/脚本）按标准开关翻转 `!persistedEnabled` 语义处理，保留「手动 toggle 停掉重拉」语义。
 */
export function resolveToggleTarget(requestedEnabled: boolean | null, persistedEnabled: boolean): boolean {
  if (requestedEnabled !== null) return requestedEnabled;
  return !persistedEnabled;
}

// 展示层 IP 掩码：只留前两段（足以区分机器，不暴露完整内网地址）。
export function maskIp(ip: string): string {
  const parts = ip.split(".");
  return parts.length === 4 ? parts.slice(0, 2).join(".") + ".***.***" : ip;
}
// 纯格式化（可测）：别名 · 主机名 · IP掩码——卡片标题/登录页/state/CLI 的唯一机器行实现。
export function formatMachineLine(alias: string | undefined, host: string, ip: string): string {
  return [alias?.trim(), host, ip ? maskIp(ip) : ""].filter(Boolean).join(" · ");
}
// 别名在配置表单（alias）填写；留空则机器行只显示主机名 · IP（掩码后）。
function machineLine(alias?: string): string {
  return formatMachineLine(alias, MACHINE_HOST, MACHINE_IP);
}

function cardFor(title: string, color: string, lines: string[], note: string) {
  const elements: any[] = [];
  for (const line of lines) {
    if (line === "---") elements.push({ tag: "hr" });
    else elements.push({ tag: "div", text: { tag: "lark_md", content: line } });
  }
  elements.push({ tag: "action", actions: [
    { tag: "button", text: { tag: "plain_text", content: "dsh-nano-market" }, url: MARKET_URL, type: "default" },
  ] });
  elements.push({ tag: "note", elements: [{ tag: "plain_text", content: note }] });
  return { header: { title: { tag: "plain_text", content: title }, template: color }, elements };
}

/**
 * 校验群自定义机器人 webhook 响应（纯函数，便于单测）。
 * 飞书 webhook 业务失败也常返回 HTTP 200，真实结果在 JSON body（新版 {code,msg} / 旧版 {StatusCode,StatusMessage}）——
 * 只查 HTTP status 会把「token 无效 / 签名校验失败 / IP 白名单拦截」误判成发送成功！
 * - 永久错误（token/签名/IP 白名单/非 JSON 响应）标记 permanent=true，不再空转 30s 重试；
 * - 频控（190223 / 11232）与 5xx 视为瞬时错误，允许有限重试。
 */
export function assertWebhookOk(r: { status: number; text: string }): void {
  const mk = (msg: string, permanent: boolean) => {
    const err = new Error(msg) as FeishuSendError;
    err.permanent = permanent;
    throw err;
  };
  if (r.status < 200 || r.status >= 300) {
    const perm = r.status >= 400 && r.status < 500 && r.status !== 429;
    return mk("webhook HTTP " + r.status + (perm ? "（webhook 地址无效或已被禁用）" : "（稍后重试）"), perm);
  }
  let j: Record<string, unknown>;
  try { j = JSON.parse(r.text || "{}") as Record<string, unknown>; }
  catch { return mk("webhook 返回非 JSON 内容（HTTP 200）：" + String(r.text || "").slice(0, 80) + "——请检查地址是否为飞书群机器人 webhook", true); }
  const code = j.code !== undefined ? Number(j.code) : (j.StatusCode !== undefined ? Number(j.StatusCode) : NaN);
  if (code === 0) return;
  const msg = String(j.msg ?? j.StatusMessage ?? "unknown");
  const codeText = Number.isFinite(code) ? String(code) : "unknown";
  const hint = code === 190221 ? "签名校验失败，请检查签名密钥或关闭签名校验"
    : (code === 190224 || code === 190225) ? "出口 IP 不在机器人白名单内，请配置公网 IP 白名单或关闭 IP 限制"
    : (code === 190211 || code === 190213) ? "webhook token 无效或机器人已被移除，请重新添加自定义机器人并复制新地址"
    : (code === 190223 || code === 11232) ? "触发频率限制，稍后重试" : "";
  // 已知频控码（190223 / 11232）优先判瞬时，绝不因 msg 里偶然出现 token/sign 等词被误判永久；
  // msg 正则兜底只处理未知码且不含频控提示的情形。
  const isRateLimit = code === 190223 || code === 11232 || /rate\s*limit|too many|频率/i.test(msg);
  const perm = !isRateLimit && (code === 190211 || code === 190213 || code === 190221 || code === 190224 || code === 190225 || code === 190244
    || !Number.isFinite(code) || /token|signature|permission/i.test(msg));
  return mk("webhook 投递失败 code " + codeText + "：" + msg + (hint ? "（建议：" + hint + "）" : ""), perm);
}

async function sendWebhook(card: any, timeoutMs = FETCH_TIMEOUT_MS): Promise<void> {
  const hook = await getSecret(WEBHOOK_REF);
  if (!hook) throw new Error("还没有填 webhook 地址——在下方通知设置里粘贴");
  const r = await directRequest(hook, {
    method: "POST",
    body: JSON.stringify({ msg_type: "interactive", card }),
    timeoutMs,
  });
  assertWebhookOk(r);
}

// tenant_access_token 有效期 2h —— 缓存起来，重试时不必每次重新取（少一半请求、少一半延迟）
let tenantToken = "";
let tenantTokenAt = 0;
const TENANT_TOKEN_TTL_MS = 90 * 60_000;

async function getTenantToken(timeoutMs = FETCH_TIMEOUT_MS): Promise<string> {
  if (tenantToken && Date.now() - tenantTokenAt < TENANT_TOKEN_TTL_MS) return tenantToken;
  const appId = cfg.notifyAppId || "";
  const appSecret = await getSecret(APP_SECRET_REF);
  if (!appId || !appSecret) {
    const err = new Error("App ID / App Secret 未配置（先在通知设置里填好）") as FeishuSendError;
    err.permanent = true;
    throw err;
  }
  const tokenJson = await postJson(FEISHU_BASE + "/open-apis/auth/v3/tenant_access_token/internal", {
    app_id: appId,
    app_secret: appSecret,
  }, {}, timeoutMs) as any;
  if (!tokenJson.tenant_access_token) {
    const code = Number(tokenJson.code ?? -1);
    const msg = String(tokenJson.msg || "unknown");
    const perm = code === 10003 || code === 10012 || code === 10013 || code === 10014 || /invalid.*app_?(id|secret)|app_(id|secret).*invalid/i.test(msg);
    const err = new Error("获取飞书 token 失败 code " + code + "：" + msg) as FeishuSendError;
    err.permanent = perm;
    err.feishuCode = code;
    throw err;
  }
  tenantToken = tokenJson.tenant_access_token as string;
  tenantTokenAt = Date.now();
  return tenantToken;
}

async function sendApp(card: any, target: { receiveId: string; receiveIdType: string }, timeoutMs = FETCH_TIMEOUT_MS): Promise<void> {
  // 接收者由调用方 resolveNotifyTarget 按当前通道显式给定，这里绝不回头读全局 cfg 猜 chatId 优先——
  // 杜绝「切到私聊后残留 notifyChatId 导致密码卡发进旧群」（Issue #38）。
  if (!target.receiveId) throw new Error("接收者未配置：请按当前通道补齐 chat_id 或 open_id");
  const token = await getTenantToken(timeoutMs);
  const sendJson = await postJson(
    `${FEISHU_BASE}/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(target.receiveIdType)}`,
    { receive_id: target.receiveId, msg_type: "interactive", content: JSON.stringify(card) },
    { Authorization: "Bearer " + token },
    timeoutMs,
  ) as unknown;
  assertFeishuSendOk(sendJson);
}

// ---------- 直连 HTTP（与代理彻底解耦） ----------
// 为什么不用 fetch：DSH 宿主会按环境变量安装**进程级** dispatcher（setGlobalDispatcher），
// fetch 一律被劫持去走代理——代理死了（Clash 关了但 shell 变量还在）插件通知就瘫。
// node:http/https 的 request 不经过 undici dispatcher、也不读环境代理变量，
// agent:false 每次新建即毁的连接（通知是低频请求，无连接池负担、无泄漏面）。
// Clash TUN 模式在网络层自动分流（国内直连/国外代理），Clash 关了就是纯直连——
// 两种状态对这里的「直连」都成立（飞书是国内服务，Cloudflare 边缘实测可直连）。
function directRequest(urlStr: string, opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }): Promise<{ status: number; text: string }> {
  const u = new URL(urlStr);
  const mod = u.protocol === "https:" ? https : http;
  const timeoutMs = opts.timeoutMs ?? FETCH_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    let settled = false;
    let body = "";
    const finish = (err: Error | null, status = 0, text = "") => {
      if (settled) return;
      settled = true;
      if (err) reject(err); else resolve({ status, text });
    };
    const req = mod.request({
      // IPv6 字面量：http.request 的 hostname 要裸 ::1，不能带方括号（getaddrinfo ENOTFOUND [::1]）
      hostname: u.hostname.replace(/^\[|\]$/g, ""),
      port: u.port || (u.protocol === "https:" ? 443 : 80),
      path: u.pathname + u.search,
      method: opts.method || "GET",
      headers: opts.headers,
      agent: false, // 用完即毁，绝不复用死代理时代的连接
    }, (res) => {
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        body += c;
        if (body.length > BODY_LIMIT) req.destroy(new Error("响应体超过上限"));
      });
      res.on("end", () => finish(null, res.statusCode || 0, body));
      res.on("error", (e: Error) => finish(e));
    });
    // 双定时器：socket 空闲超时（对端停发字节）+ 总时限（慢滴流/连接黑洞兜底）。
    // req.setTimeout 只是空闲超时——对端每 timeoutMs 内滴一个字节就能永远挂住（复审 P2-2）。
    const total = setTimeout(() => req.destroy(new Error("请求总超时（" + Math.round(timeoutMs / 1000) + "s）")), timeoutMs);
    total.unref?.(); // 不吊住宿主事件循环
    req.setTimeout(timeoutMs, () => req.destroy(new Error("请求超时（" + Math.round(timeoutMs / 1000) + "s）")));
    req.on("close", () => clearTimeout(total));
    req.on("error", (e: Error) => finish(e));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

// POST JSON 并解析响应（飞书 API 的统一形态）；解析失败按错误处理，绝不静默
async function postJson(url: string, payload: unknown, headers: Record<string, string> = {}, timeoutMs = FETCH_TIMEOUT_MS): Promise<Record<string, unknown>> {
  const r = await directRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(payload),
    timeoutMs,
  });
  try { return JSON.parse(r.text || "{}") as Record<string, unknown>; }
  catch { throw new Error("响应不是合法 JSON（HTTP " + r.status + "）：" + r.text.slice(0, 80)); }
}

// 错误文本（可诊断）：undici 的 "fetch failed" 本身没有信息量，真正的原因在 cause 里
// （最常见：ECONNREFUSED 127.0.0.1:7897 —— 本机代理端口没人监听）。
function errText(e: unknown): string {
  const err = e as { message?: string; cause?: { code?: string; message?: string } };
  const msg = String(err?.message || e);
  const cause = err?.cause;
  const detail = cause ? String(cause.code || cause.message || "") : "";
  if (!detail) return msg;
  if (/ECONNREFUSED/.test(detail)) return msg + "（本机代理端口拒绝连接——代理是不是没开？）";
  return msg + "（" + detail + "）";
}

// 通知重试：飞书投递是本插件的命门——链接和密码只能靠它送到手机。
// 一次网络抖动（代理刚重启 / 网络切换）不该让主人收不到链接。4 次尝试，约 30s 收敛。
const NOTIFY_RETRY_DELAYS_MS = [0, 2_000, 8_000, 20_000];

// 可中断的等待：登记进 timers（disposer 统一清理）+ unref（不吊住事件循环，复审 B-P1-1）
function sleepManaged(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(() => { timers.delete(t); resolve(); }, ms);
    timers.add(t);
    if (typeof t.unref === "function") t.unref();
  });
}

// 宿主还活着吗：disposer 会把 fiberAlive 置空 → 重试链要能自己停下，
// 否则用户 stop 之后还会收到一条迟到的「已断开」（复审 P2-7）。
function hostAlive(): boolean {
  return fiberAlive ? fiberAlive() : false;
}

async function sendNotifyWithRetry(ctx: AnyCtx, event: string, url: string | null, extra?: NotifyExtra): Promise<boolean> {
  if ((cfg.notifyChannel || "off") === "off") return false; // 没开通知就别空转 30s（复审 P2-5）
  let lastError = "";
  let attempts = 0;
  for (let i = 0; i < NOTIFY_RETRY_DELAYS_MS.length; i++) {
    // 等待要可被 disposer 打断：登记进 timers（disposer 会清）并 unref（别吊住宿主事件循环）
    if (NOTIFY_RETRY_DELAYS_MS[i] > 0) await sleepManaged(NOTIFY_RETRY_DELAYS_MS[i]);
    if (stopping || !hostAlive()) return false; // 已停止/宿主在关停：不再投递迟到消息
    // 中间几次失败不写事件日志（否则多次重试刷多条），最后一次才落账
    attempts = i + 1;
    const r = await sendNotify(ctx, event, url, extra, i < NOTIFY_RETRY_DELAYS_MS.length - 1);
    if (r.ok) return true;
    lastError = r.error || "";
    if (r.permanent) break; // 权限/参数/凭据类永久错误：重试没有意义，别拖 30 秒
  }
  pushEvent("notify", `投递失败（尝试 ${attempts} 次）：${lastError}`);
  say(ctx, "warn", `[dsh-remote] 通知投递失败（实际尝试 ${attempts} 次）：${event}`);
  return false;
}

export interface NotifyExtra {
  reason?: string;
  streak?: number;
  what?: string; // "tunnel" | "gate"
  kind?: "exited" | "no-url"; // 进程退出 / 进程还活着但没拿到地址
  autoRestart?: boolean; // 是否会自动重拉
}

async function sendNotify(ctx: AnyCtx, event: string, url: string | null, extra?: NotifyExtra, quiet = false, timeoutMs = FETCH_TIMEOUT_MS): Promise<{ ok: boolean; error?: string; permanent?: boolean }> {
  const channel = cfg.notifyChannel || "off";
  if (channel === "off") return { ok: false, error: "通知未开启" };
  const meta: Record<string, [string, string]> = {
    started: ["远程访问已开启", "green"], changed: ["访问地址已变化", "blue"],
    down: ["远程访问已断开", "red"], recovered: ["远程访问已恢复", "green"], test: ["测试通知", "grey"],
    enabled: ["通知已开启", "green"], password: ["访问密码已重置", "orange"],
    // 固定隧道的授权卡：只发链接、不发密码——授权动作本身不需要凭据，少一分暴露
    cflogin: ["Cloudflare 需要授权", "orange"],
    // 宿主级事件（与 remote 自身故障区分：内容/格式/颜色都不同）：
    dshStarted: ["DSH 已启动 · 远程访问已开启", "blue"],
    dshStopped: ["DSH 本体已停止 · 远程访问已关闭", "grey"],
  };
  const [baseTitle, color] = meta[event] ?? ["远程访问", "grey"];
  // 机器身份进标题（负责人 2026-11-23 定版）：推送标题即带 别名 · 主机名 · IP 前两段。
  const title = baseTitle + " · " + machineLine(cfg.alias);
  const tier = notifyText(); // 换址必带完整密码：能自救（用户拍板，不做档位）
  // 独立区块 + 分隔线：机器身份在标题（卡片头一行即可分辨机器），地址和密码各自前后留白。
  let lines: string[];
  if (event === "recovered") {
    // 恢复 = 新地址 + 密码直接送达（主人要的「链接和密码」闭环）
    lines = url ? ["**访问地址**", url, "---", "**访问密码**", tier] : ["隧道已恢复，但暂时没拿到新地址。"];
  } else if (event === "down") {
    // 断开通知带原因与连续失败次数（事故 2026-11-28：原来只有一句「正在自动恢复」，
    // 用户完全看不出是本机代理/VPN 把 Cloudflare 域名劫持了）。
    // 区分「隧道」与「密码门」：密码门挂了隧道其实还活着，说成「隧道进程已退出」是错的。
    // 也区分「进程退出」与「进程活着但没拿到地址」——后者不能说成「已退出」（复审 A-P1-3）。
    const what = extra?.what === "gate" ? "密码门" : "隧道";
    const willRecover = extra?.autoRestart !== false;
    if (extra?.kind === "no-url") {
      lines = [`${what}进程仍在运行，但一直没拿到访问地址，正在等待…`];
    } else if (willRecover) {
      lines = [`${what}进程已退出，正在自动恢复。`];
    } else {
      lines = [`${what}进程已退出，自动重启已关闭——远程访问当前不可用。`];
    }
    if (extra?.reason) lines.push("**原因**", extra.reason);
    if (extra?.streak) {
      lines.push(willRecover
        ? `已连续失败 ${extra.streak} 次，重试间隔会自动拉长（最长 60s）。`
        : `已连续失败 ${extra.streak} 次。`);
    }
  } else if (event === "dshStopped") {
    // 宿主级消息与 remote 故障（红色卡片）刻意不同：无原因、无地址、无密码——
    // DSH 停了链接必然失效，发链接密码只会误导；说明「下次启动会自动回来」。
    lines = [
      "DSH 本体已停止，远程访问随之关闭，隧道链接已失效。",
      "无需操作：下次 DSH 启动后，远程访问将自动开启并推送新链接。",
    ];
  } else if (event === "cflogin") {
    // 授权卡（固定隧道）：链接可从任意设备打开（尤其远端场景——主人此刻就在手机上）。
    // 只发链接不发密码；密码门还没授权成功，发了也进不去。
    lines = [
      "固定隧道需要 Cloudflare 授权：在**任意设备**打开下面的链接，选择域名所在 zone 并授权。",
      url || "",
      "---",
      "授权完成后回到管理页点「启动远程访问」，地址和密码会随后送达。",
    ].filter(Boolean);
  } else {
    lines = url ? ["**访问地址**", url, "---", "**访问密码**", tier] : ["（隧道未运行，暂无访问地址）", "**访问密码**", tier];
  }
  const card = cardFor(title, color, lines, "dsh-remote · by @oh-summy · " + new Date().toLocaleString("zh-CN"));
  try {
    // 路由统一收口到 resolveNotifyTarget：手动 test、started/changed/down/recovered/enabled/password/dsh* 全部走这里。
    // 切换通道不删除其它通道草稿配置，但任何一次发送只使用当前通道的接收者（Issue #38）。
    const hasWebhook = channel === "group" ? Boolean(await getSecret(WEBHOOK_REF)) : false;
    const target = resolveNotifyTarget({ channel, notifyChatId: cfg.notifyChatId, notifyOpenId: cfg.notifyOpenId, hasWebhook });
    if (target.kind === "error") {
      const err = new Error(target.error) as FeishuSendError;
      err.permanent = true; // 本通道未配置属于配置缺项，空重试 30 秒无意义，立即反馈
      throw err;
    }
    if (target.kind === "webhook") await sendWebhook(card, timeoutMs);
    else await sendApp(card, { receiveId: target.receiveId, receiveIdType: target.receiveIdType }, timeoutMs);
    pushEvent(event, "通知已发送");
    lastNotifyError = "";
    return { ok: true };
  } catch (e) {
    const m = errText(e);
    lastNotifyError = m;
    if (!quiet) pushEvent(event, "通知失败：" + m);
    say(ctx, "warn", "[dsh-remote] notify failed: " + m);
    return { ok: false, error: m, permanent: (e as { permanent?: boolean })?.permanent === true };
  }
}

// ---------- secrets (dsh-credentials seam, fallback local 0600 file) ----------

function fallbackSecrets(): Record<string, string> {
  try { return JSON.parse(readFileSync(join(RUN_DIR, "secrets.json"), "utf8")); }
  catch { return {}; }
}

// 凭据缝 resolve 可能在宿主启动早期挂起（2026-11-21 launchd boot 实测）：
// 管理面接口一律带超时兜底——宁可短暂显示「未配置」，也不能把接口挂死（CLI 轮询/页面都会卡）。
function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  // 注意：Promise.race 不会取消落败方 → 定时器必须自己清，否则每次请求都留一个悬空 timer
  let timer: NodeJS.Timeout | undefined;
  const guard = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([p, guard]).finally(() => { if (timer) clearTimeout(timer); });
}
async function getSecret(ref: string): Promise<string | null> {
  const ctx = (globalThis as any).__dshRemoteCtx;
  if (ctx?.credentials) {
    const hit = await ctx.credentials.resolve(ref);
    return hit?.value ?? null;
  }
  return fallbackSecrets()[ref] ?? null;
}

async function setSecret(ctx: AnyCtx, ref: string, value: string): Promise<void> {
  if (ctx.credentials) { await ctx.credentials.set(ref, value); return; }
  const all = fallbackSecrets();
  all[ref] = value;
  writeFileSync(join(RUN_DIR, "secrets.json"), JSON.stringify(all, null, 2), { mode: 0o600 });
  try { chmodSync(join(RUN_DIR, "secrets.json"), 0o600); } catch { /* just created with mode */ }
}

async function ensureSecrets(ctx: AnyCtx): Promise<void> {
  // DSH 的 browser-session secret：签 dsh-auth-* cookie 用（读凭据缝文件，Q1 spike 已验证全链路）
  try {
    const yaml = readFileSync(join(homedir(), ".dsh", ".credentials.yaml"), "utf8");
    const m = yaml.match(/client-connection\/browser-session:[\s\S]{0,500}?secret:\s*["']?([A-Za-z0-9_+/=-]+)/);
    if (m) dshSessionSecret = m[1];
    else say(ctx, "warn", "[dsh-remote] 未找到 DSH browser-session secret——远程登录后将只发 rc_session，用户需自行通过 DSH fence");
  } catch {
    say(ctx, "warn", "[dsh-remote] 读取 .credentials.yaml 失败——同上");
  }
  password = (await getSecret(PASSWORD_REF)) ?? "";
  if (!password) { password = hex(16); await setSecret(ctx, PASSWORD_REF, password); pushEvent("init", "访问密码已生成"); }
  sessionSecret = (await getSecret(SESSION_REF)) ?? "";
  if (!sessionSecret) { sessionSecret = hex(32); await setSecret(ctx, SESSION_REF, sessionSecret); }
}

// ---------- DSH signed cookie (port of auth-server.py, fact 16) ----------

function dshCookieParts(authority: string): { name: string; value: string } | null {
  if (!dshSessionSecret) return null; // 无 DSH secret 时只发 rc_session（fence 需用户另行通过）
  const b64url = (buf: Buffer) => buf.toString("base64url");
  const name = "dsh-auth-" + b64url(crypto.createHash("sha256").update(authority).digest());
  const secretBytes = Buffer.from(dshSessionSecret, "base64url");
  const now = Date.now();
  const days = Math.min(Math.max(Number(cfg.sessionDays) || 7, 1), 30);
  const body = b64url(Buffer.from(JSON.stringify({ version: 1, authority, issuedAt: now, expiresAt: now + days * 86400 * 1000 })));
  const sig = b64url(crypto.createHmac("sha256", secretBytes).update(body).digest());
  return { name, value: "v1." + body + "." + sig };
}

// ---------- login page + management API (127.0.0.1:9091) ----------

function classify(req: http.IncomingMessage): { isLocal: boolean; ip: string } {
  const cfIp = String(req.headers["cf-connecting-ip"] || "");
  const xff = String(req.headers["x-forwarded-for"] || "");
  const socketAddr = String(req.socket.remoteAddress || "");
  // 本机豁免收紧（审查三轮 P1-3 fail-open → fail-closed）：仅限 socket 精确 loopback
  // 且完全无代理头。经 Caddy 的请求恒带 x-forwarded-for（Caddy 自己追加）→ 一律按远端处理。
  const isLocal = !cfIp && !xff && (socketAddr === "127.0.0.1" || socketAddr === "::1");
  return { isLocal, ip: cfIp || xff || socketAddr };
}

function startLoginServer(ctx: AnyCtx): http.Server {
  const server = http.createServer(async (req, res) => {
    try {
      const origin = String(req.headers.origin || "");
      const { isLocal, ip } = classify(req);
      // DNS rebinding 防护：本机直连的请求 Host 必须是 9091 的合法形态
      if (isLocal && !LOCAL_HOSTS.has(String(req.headers.host || ""))) { res.writeHead(403); res.end(); return; }
      // CORS 白名单：本机 DSH 页面（3080）跨端口走 CORS；远端页面与隧道域同源（Origin == 自身 Host），
      // 浏览器表单/fetch 自带的这个 Origin 必须放行——否则远程登录 POST 一律 403（用户实撞的 bug）。
      // 恶意网站跨站写的 Origin ≠ 本站 Host，仍然 403（防 drive-by）。
      const host0 = String(req.headers.host || "");
      const selfOrigin = origin === "https://" + host0 || origin === "http://" + host0;
      if (origin && !selfOrigin) {
        if (CORS_ORIGINS.has(origin)) {
          res.setHeader("Access-Control-Allow-Origin", origin);
          res.setHeader("Access-Control-Allow-Credentials", "true");
          res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
          res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        } else if (req.method !== "GET") { res.writeHead(403); res.end(); return; }
      }
      if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const path = url.pathname;

      if (req.method === "GET" && path === "/rc-login") {
        const lock = failCounts.get(ip);
        const lockLeft = lock && lock.count >= LOGIN_MAX_FAILS ? Math.ceil((lock.until - Date.now()) / 1000) : 0;
        const tunnelHost = String(req.headers.host || "").replace(/:\d+$/, "");
        const lockMsg = lockLeft > 0
          ? `<div class="chip err">尝试次数过多，${lockLeft}s 后可重试</div>`
          : "";
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DSH 远程访问</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: linear-gradient(165deg, #0b1220 0%, #16233b 55%, #1b2c49 100%); color: #e6edf7;
    font-family: system-ui,-apple-system,sans-serif; padding: 24px; }
  .card { width: 100%; max-width: 380px; background: rgba(255,255,255,.045); border: 1px solid rgba(255,255,255,.09);
    border-radius: 16px; padding: 30px 28px 24px; backdrop-filter: blur(8px); }
  .mark { font-size: 12px; letter-spacing: .14em; color: #8aa0bf; text-transform: uppercase; }
  h1 { font-size: 21px; margin: 10px 0 4px; font-weight: 650; }
  .sub { color: #8aa0bf; font-size: 13px; margin: 0 0 20px; line-height: 1.6; }
  .host { display: inline-block; font-family: ui-monospace,monospace; font-size: 11.5px; color: #9fd0a8;
    background: rgba(157,208,168,.09); border: 1px solid rgba(157,208,168,.25); border-radius: 999px;
    padding: 3px 10px; margin-bottom: 18px; word-break: break-all; }
  .tunnel { display: flex; align-items: center; gap: 8px; margin: 0 0 20px; color: #5b7292; font-size: 11px; }
  .tunnel .line { flex: 1; height: 1px; background: linear-gradient(90deg, rgba(143,163,191,.55), rgba(143,163,191,.15)); position: relative; }
  .tunnel .line i { position: absolute; top: -2.5px; width: 6px; height: 6px; border-radius: 99px; background: #4f8cff; }
  .tunnel .line i.a { left: 0; } .tunnel .line i.b { right: 0; animation: pulse 2.2s ease-in-out infinite; }
  @keyframes pulse { 0%,100% { opacity: .35 } 50% { opacity: 1 } }
  @media (prefers-reduced-motion: reduce) { .tunnel .line i.b { animation: none } }
  input[type=password] { width: 100%; padding: 13px 14px; font-size: 16px; background: rgba(255,255,255,.06);
    border: 1px solid rgba(255,255,255,.14); border-radius: 10px; color: #e6edf7; outline: none; }
  input[type=password]:focus { border-color: #4f8cff; box-shadow: 0 0 0 3px rgba(79,140,255,.22); }
  button { width: 100%; padding: 13px; margin-top: 14px; font-size: 15px; font-weight: 600; cursor: pointer;
    background: #4f8cff; border: none; border-radius: 10px; color: #fff; }
  button:focus-visible, input:focus-visible { outline: 2px solid #9cc2ff; outline-offset: 2px; }
  .chip { border-radius: 10px; padding: 10px 12px; font-size: 13px; margin: 0 0 14px; line-height: 1.5; }
  .chip.err { background: rgba(220,38,38,.12); border: 1px solid rgba(220,38,38,.35); color: #fca5a5; }
  .foot { color: #5b7292; font-size: 12px; margin: 18px 0 0; line-height: 1.6; }
  .machine{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;letter-spacing:.02em;color:#9fb6d9;margin:-6px 0 14px}
</style></head>
<body><div class="card">
  <div class="mark">deepseek harness · 远程访问</div>
  <h1>本机 DSH 的安全门</h1>
  <p class="machine">${htmlEsc(machineLine(cfg.alias))}</p>
  <p class="sub">输入访问密码即可使用这台机器上的 DSH。会话 7 天内有效。</p>
  <span class="host">${htmlEsc(tunnelHost)}</span>
  <div class="tunnel"><span>你</span><span class="line"><i class="a"></i><i class="b"></i></span><span>Cloudflare</span><span class="line"><i class="a"></i><i class="b"></i></span><span>本机 DSH</span></div>
  ${lockMsg}
  <form method="post" action="/rc-login">
    <input type="password" name="password" placeholder="访问密码" autofocus autocomplete="current-password" required>
    <button type="submit">进入 DSH</button>
  </form>
  <p class="foot">密码由本机 DSH 的「远程访问」插件生成，可在插件页面查看或重置。连续失败 5 次将锁定 5 分钟。</p>
</div></body></html>`);
        return;
      }

      if (req.method === "POST" && path === "/rc-login") {
        const lock = failCounts.get(ip);
        if (lock && lock.count >= LOGIN_MAX_FAILS && lock.until > Date.now()) { res.writeHead(429); res.end("locked"); return; }
        const supplied = String(new URLSearchParams(await readBody(req)).get("password") || "");
        // Issue #93：慢请求体并发时，各 handler 都在 await 前读了同一旧快照 → 并发写回同一计数绕过 5 次锁定。
        // 在 await 之后同步重读最新计数再判 429 与累加（JS 单线程内读-判-写原子完成）。
        const lockNow = failCounts.get(ip);
        if (lockNow && lockNow.count >= LOGIN_MAX_FAILS && lockNow.until > Date.now()) { res.writeHead(429); res.end("locked"); return; }
        if (timingSafeEq(supplied, password)) {
          failCounts.delete(ip);
          // rc_session = 带过期时间的签名令牌：服务端校验签名与 exp（审查 #47）
          const dsh = dshCookieParts(UPSTREAM_HOST);
          const days = Math.min(Math.max(Number(cfg.sessionDays) || 7, 1), 30);
          // Secure：入口恒为 https 隧道；本机管理走 127.0.0.1:9091 直连 API，不依赖该 Cookie（审查二轮 P2-1）
          const cookies = [`rc_session=${signSession(Date.now() + days * 86400000, sessionSecret)}; HttpOnly; Path=/; Max-Age=${days * 86400}; SameSite=Strict; Secure`];
          if (dsh) cookies.push(`${dsh.name}=${dsh.value}; HttpOnly; Path=/; Max-Age=${days * 86400}; SameSite=Strict; Secure`);
          res.writeHead(302, { Location: "/", "Set-Cookie": cookies });
          res.end();
          return;
        }
        const count = (lockNow?.count ?? 0) + 1;
        failCounts.set(ip, { count, until: count >= LOGIN_MAX_FAILS ? Date.now() + LOGIN_LOCK_MS : 0 });
        if (failCounts.size > 200) for (const [k, v] of failCounts) if (v.until < Date.now()) failCounts.delete(k); // 防慢泄漏
        pushEvent("auth", "登录失败（" + (count >= LOGIN_MAX_FAILS ? "已锁 5 分钟" : count + "/5") + "）");
        res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<meta charset='utf-8'>密码错误，<a href='/rc-login'>重试</a>");
        return;
      }

      // /rc-auth — Caddy forward_auth 的校验端点：只认有效签名会话，无任何豁免（审查三轮 P1-1/P1-3）。
      if (req.method === "GET" && path === "/rc-auth") {
        const cv = /rc_session=([^;]+)/.exec(String(req.headers.cookie || ""))?.[1] ?? "";
        const ok = Boolean(cv) && verifySession(cv, sessionSecret);
        if (!ok) {
          res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        // 会话有效但上游没起来 → 明确 503，而不是把用户弹回登录页（死循环）。
        // 事故 2026-11-28 次生症状「无法进去输入密码」：Caddy 的 handle_errors 把上游
        // 502 也重定向到 /rc-login → 输密码 → 再弹回 → 永远进不去。
        // forward_auth 会把非 2xx 原样透给浏览器（已实测），用户一眼看到原因。
        if (!(await upstreamAlive())) {
          res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(`DSH 上游未就绪（${UPSTREAM_HOST} 无响应）：稍等几秒刷新；若持续如此，请在本机确认 dsh web 已启动。`);
          return;
        }
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("ok");
        return;
      }

      // /rc-api/* — 本机直连（loopback 且无代理头）或持有门令牌的会话
      if (path.startsWith("/rc-api/")) {
        const cookieValue = /rc_session=([^;]+)/.exec(String(req.headers.cookie || ""))?.[1] ?? "";
        const authed = isLocal || (cookieValue && verifySession(cookieValue, sessionSecret));
        if (!authed) { res.writeHead(401); res.end("unauthorized"); return; }

        if (req.method === "GET" && path === "/rc-api/state") {
          const appSecret = await withTimeout(getSecret(APP_SECRET_REF), 2500, null);
          // 掩码只到前几位：页面能看出"已配置"，但完整身份串不出管理面
          const mask = (v: unknown, n: number) => (v ? String(v).slice(0, n) + "••••••" : "");
          void upstreamAlive(); // 后台刷新上游可达性（不阻塞本响应）
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            running: !!(gen.tunnel?.pid && pidAlive(gen.tunnel.pid) && gen.caddy?.pid && pidAlive(gen.caddy.pid) && currentUrl), // Issue #33：双进程存活且已捕获 URL 才 true
            enabled: cfg.enabled === true,
            phase: computePhaseSnapshot(),
            url: currentUrl,
            // 固定隧道（named）状态面：模式/域名/授权凭据/授权流程进行中
            tunnelMode: (cfg.tunnelMode || "quick") === "named" ? "named" : "quick",
            tunnelHostname: cfg.tunnelHostname || "",
            cfCertExists: existsSync(cfCertPath()),
            cfLoginPending: !!(cfLoginChild?.pid && pidAlive(cfLoginChild.pid)),
            cfLoginUrl,
            // 组件安装进度（首次配置一键装齐）：立即返回 + 轮询查看
            depsInstall: {
              running: depsInstallState.running,
              targets: depsInstallState.targets,
              error: depsInstallState.error,
              log: depsInstallState.log.slice(-10),
            },
            passwordMask: password.slice(0, 4) + "••••••••",
            autoStart: cfg.autoStart === true,
            autoRestart: cfg.autoRestart !== false,
            sessionDays: Number(cfg.sessionDays) || 7,
            channel: cfg.notifyChannel || "off",
            alias: cfg.alias || "",
            machineHost: MACHINE_HOST,
            machineIp: MACHINE_IP,
            machineLine: machineLine(cfg.alias),
            hasWebhook: !!(await withTimeout(getSecret(WEBHOOK_REF), 2500, null)),
            hasAppSecret: !!appSecret,
            appIdMask: mask(cfg.notifyAppId, 6),
            openIdMask: mask(cfg.notifyOpenId, 6),
            appSecretMask: mask(appSecret, 4),
            chatId: cfg.notifyChatId || "",
            chatName: cfg.notifyChatName || "",
            // 故障面（事故 2026-11-28 后新增）：原因 + 连续失败次数 + 上游可达性
            lastError: lastFailReason,
            notifyError: lastNotifyError,
            upstreamReady, // 缓存值立即返回；后台刷新（不拖慢管理页，复审 B-P2-1）
            events,
          }));
          return;
        }
        if (req.method === "GET" && path === "/rc-api/appcheck") {
          // 配置体检：token 有效性 + im:message（发消息，私聊/群聊都要）+ im:chat（拉群列表，群聊要）。
          // im:message 用全零 receive_id 探测：有权限 → 返回「receive_id 无效」类业务错误；无权限 → 权限错误码。不实际投递。
          const out: Record<string, unknown> = { token: false, imMessage: null, imChat: null, error: "" };
          try {
            const token = await getTenantToken();
            out.token = true;
            try {
              const r = await directRequest(FEISHU_BASE + "/open-apis/im/v1/chats?page_size=1", { headers: { Authorization: "Bearer " + token } });
              out.imChat = (JSON.parse(r.text || "{}") as any).code === 0;
            } catch { /* 网络问题保持 null */ }
            try {
              const j = await postJson(
                FEISHU_BASE + "/open-apis/im/v1/messages?receive_id_type=open_id",
                { receive_id: "ou_0000000000000000000000000000", msg_type: "text", content: JSON.stringify({ text: "x" }) },
                { Authorization: "Bearer " + token },
              ) as any;
              const denied = j.code === 99991672 || j.code === 99991661 || /scope|权限/.test(String(j.msg || ""));
              out.imMessage = !denied;
            } catch { /* 保持 null */ }
          } catch (e) { out.error = (e as Error).message; }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(out));
          return;
        }
        if (req.method === "POST" && path === "/rc-api/reveal") {
          // 限频只对远端有意义（已登录的共享设备）；本机页面（3080→9091）是主人自己，豁免——
          // 否则自动化测试/连续操作会吃掉主人的配额，眼睛和复制全部误报「操作过于频繁」
          const last = revealAt.get(ip) ?? 0;
          if (!isLocal && Date.now() - last < REVEAL_FREQ_MS) { res.writeHead(429, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "操作过于频繁，60s 一次" })); return; }
          // 淘汰过期项：本 Map 只服务 60s 限频，过期即无意义——
          // 不清理会随远端 IP（cf-connecting-ip）轮换无界慢涨。
          const now = Date.now();
          for (const [k, v] of revealAt) if (now - v >= REVEAL_FREQ_MS) revealAt.delete(k);
          revealAt.set(ip, now);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ password }));
          return;
        }
        if (req.method === "POST" && path === "/rc-api/reset") {
          password = hex(16);
          await setSecret(ctx, PASSWORD_REF, password);
          sessionSecret = hex(32);
          await setSecret(ctx, SESSION_REF, sessionSecret);
          // RC_TOKEN 已移出 Caddyfile：重置无需重启 Caddy（审查三轮 P1-4 更优修复）。
          // 旧 rc_session 因 sessionSecret 轮换全部失效；dsh-auth 单独放行路径已删除 → 远程访问彻底失效。
          pushEvent("password", "密码已重置（所有远程会话已失效；请用新密码重新通过门禁）");
          // 新密码必须送达：重置会让所有远程会话立刻失效，若不推，主人（尤其是远端自己重置的）
          // 就此既进不去、也永远收不到新密码（复审 A-P1-4）——本插件的立命之本就是靠飞书送达。
          void sendNotifyWithRetry(ctx, "password", currentUrl || null);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.method === "POST" && path === "/rc-api/shutdown-notify") {
          if (!isLocal) { res.writeHead(403, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "仅本机 CLI 可调用" })); return; }
          // CLI（dsh-web stop）在 bootout DSH **之前**调用：此刻插件还活着、隧道刚停，
          // 由活着的插件发「DSH 本体已停止」（灰色宿主级卡片，无链接无密码）——100% 可达。
          // CLI 停机路径之外（Ctrl-C / launchctl / 崩溃）由 disposer 兜底发，本标记去重。
          pushEvent("dsh-stopped", "DSH 本体即将停止（CLI 发起）");
          const r = await sendNotify(ctx, "dshStopped", null);
          // 发送成功才去重；失败（凭据缺失/网络断）留给 disposer 补发（复审 P2-2）
          if (r.ok) shutdownNotified = true;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: r.ok, error: r.error }));
          return;
        }
        if (req.method === "POST" && path === "/rc-api/notify-secret") {
          const json = JSON.parse(await readBody(req) || "{}") as any;
          if (json.webhookUrl) await setSecret(ctx, WEBHOOK_REF, String(json.webhookUrl));
          if (json.appSecret) await setSecret(ctx, APP_SECRET_REF, String(json.appSecret));
          pushEvent("notify", "通知凭据已更新");
          // 凭据补齐使配置变完整的瞬间：立即推一条带链接+密码的通知（App Secret 常常是最后一块拼图）
          if (currentUrl) {
            const ch = cfg.notifyChannel || "off";
            const ready = ch === "dm" ? !!cfg.notifyOpenId
              : ch === "group" ? (!!cfg.notifyChatId || !!(await getSecret(WEBHOOK_REF)))
              : false;
            if (ready) void sendNotifyWithRetry(ctx, "enabled", currentUrl);
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.method === "POST" && path === "/rc-api/toggle") {
          // 命令式启停：不写 profile（写 = HMR 条目重启 = 9091 窗口 + 无谓换链接）。
          // 管理面全程在线；stopped 时子进程 exit 回调按 stopping 旗标跳过重拉。
          // 串行化（审查 #48）：并发 toggle 立即 409，不叠 spawn。
          if (toggleBusy) { res.writeHead(409, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "启停操作进行中，请稍候" })); return; }
          toggleBusy = true;
          try {
            let want: boolean | null = null;
            try {
              const parsed = JSON.parse((await readBody(req)) || "{}") as { enabled?: unknown };
              if (typeof parsed.enabled === "boolean") want = parsed.enabled;
            } catch { /* 没有 body 或不是 JSON → 按翻转 */ }
            // Issue #33：toggle 与 boot(autoStart) 走同一条 Promise 串行队列，消除 autoStart↔toggle 并发双拉窗口。
            await withLifecycleLock(async () => {
              const target = resolveToggleTarget(want, cfg.enabled === true);
              if (target) await startTunnel(ctx);
              else stopTunnel(ctx);
              if (target && (!gen.tunnel?.pid || !pidAlive(gen.tunnel.pid))) throw new Error("隧道启动后进程退出——请查看 cloudflared 日志"); // await 后重查（审查 #48）
              cfg = { ...cfg, enabled: target } as Config;
              if (!saveSettings()) throw new Error("settings persist failed"); // 进程已实际切换：cfg 与之对齐，仅上报持久化失败
            });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, enabled: cfg.enabled === true, phase: computePhaseSnapshot() }));
          } catch (e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: (e as Error).message }));
          } finally {
            toggleBusy = false;
          }
          return;
        }
        if (req.method === "GET" && path === "/rc-api/chats") {
          // 拉取机器人所在群列表（im/v1/chats）：「通知到群」可自动选择，绕开 open_id 不可自动获取的限制
          try {
            const token = await getTenantToken();
            const chatsJson = await directRequest(FEISHU_BASE + "/open-apis/im/v1/chats?page_size=50", {
              headers: { Authorization: "Bearer " + token },
            }).then((r) => JSON.parse(r.text || "{}") as any);
            if (chatsJson.code !== 0) throw new Error("拉取失败 code " + chatsJson.code + "：" + (chatsJson.msg || "") + "（应用需要 im:chat 群组权限，且机器人要已被拉进群）");
            const chats = (chatsJson.data?.items || []).map((c: any) => ({ chatId: c.chat_id, name: c.name }));
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ chats }));
          } catch (e) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: (e as Error).message }));
          }
          return;
        }
        if (req.method === "POST" && path === "/rc-api/config") {
          // 页面设置：存本插件 settings.json + 内存即时生效——不写 profile、不重启条目、不换链接
          const json = JSON.parse(await readBody(req) || "{}") as Record<string, unknown>;
          const fields: Record<string, unknown> = {};
          if (json.notifyChannel !== undefined) {
            const ch = String(json.notifyChannel);
            if (!["off", "group", "dm"].includes(ch)) { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "通道取值非法" })); return; }
            fields.notifyChannel = ch;
          }
          if (json.notifyAppId !== undefined) fields.notifyAppId = String(json.notifyAppId);
          if (json.notifyOpenId !== undefined) fields.notifyOpenId = String(json.notifyOpenId);
          if (json.notifyChatId !== undefined) fields.notifyChatId = String(json.notifyChatId);
          if (json.notifyChatName !== undefined) fields.notifyChatName = String(json.notifyChatName);
          if (json.autoRestart !== undefined) fields.autoRestart = !!json.autoRestart;
          if (json.autoStart !== undefined) fields.autoStart = !!json.autoStart;
          if (json.tunnelMode !== undefined) {
            const m = String(json.tunnelMode);
            if (!["quick", "named"].includes(m)) { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "隧道模式取值非法" })); return; }
            fields.tunnelMode = m;
          }
          if (json.tunnelHostname !== undefined) {
            const h = String(json.tunnelHostname).trim().toLowerCase();
            if (h && !isValidHostname(h)) { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "域名格式非法（应为如 pc.example.com 的 DNS 主机名）" })); return; }
            fields.tunnelHostname = h;
          }
          if (json.tunnelName !== undefined) {
            const n = sanitizeTunnelName(String(json.tunnelName).trim());
            if (String(json.tunnelName).trim() && !n) { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "隧道名只能含字母/数字/-/_" })); return; }
            fields.tunnelName = n || "dsh-remote";
          }
          if (json.alias !== undefined) {
            const rawAlias = typeof json.alias === "string" ? json.alias : "";
            fields.alias = Array.from(rawAlias.replace(/[\u0000-\u001f\u007f]/g, "").trim()).slice(0, 64).join("");
          }
          if (json.sessionDays !== undefined) fields.sessionDays = Math.min(Math.max(parseInt(String(json.sessionDays), 10) || 7, 1), 30);
          const prevCfg = cfg;
          cfg = { ...cfg, ...fields } as Config;
          if (!saveSettings()) {
            cfg = prevCfg; // 持久化失败：回滚内存态，不谎报成功、不发通知（审查二轮 P1）
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "settings persist failed" }));
            return;
          }
          pushEvent("config", "设置已保存（立即生效）");
          // 通知配置一旦齐备：立即推一条带链接+密码的消息（闭环确认 + 把当前入口送达）
          const becameReady =
            (fields.notifyChannel && fields.notifyChannel !== "off") ||
            fields.notifyChatId ||
            fields.notifyOpenId;
          if (becameReady && (cfg.notifyChannel || "off") !== "off" && currentUrl) void sendNotifyWithRetry(ctx, "enabled", currentUrl);
          // 隧道模式切换 = 互斥切换（负责人 2026-12-16 硬要求：两种形态永不并存）：
          // 远程在跑时立刻把旧模式的隧道子进程换成新模式；Caddy 门与 9091 管理面不动。
          // 旧子进程的 close 由 g.tunnel !== child 代际守卫挡住——不按崩溃处理（不重拉、不通知）。
          const newMode = (cfg.tunnelMode || "quick") === "named" ? "named" : "quick";
          const prevMode = (prevCfg.tunnelMode || "quick") === "named" ? "named" : "quick";
          if (fields.tunnelMode !== undefined && newMode !== prevMode) {
            // Issue #94：切换模式无条件清旧模式残留的退避重拉定时器与 URL 轮询，
            // 否则隧道处于崩溃退避（已死）时切模式，旧定时器到期会按闭包硬编码模式静默拉起旧隧道。
            clearTunnelRespawnTimer();
            if (urlTimer) { clearInterval(urlTimer); urlTimer = null; }
            const wasAlive = Boolean(gen.tunnel?.pid && pidAlive(gen.tunnel.pid));
            stopping = true; // 旧子进程 close 期间不得当作崩溃
            try {
              if (wasAlive) {
                killChild(gen.tunnel);
                gen.tunnel = null;
              }
              currentUrl = ""; // 旧地址随旧模式作废
              try { rmSync(join(RUN_DIR, "url"), { force: true }); } catch { /* absent */ }
              // 期望开启（cfg.enabled）时按新模式立即拉起；原本就是关断态则保持关断不擅自开启。
              if (cfg.enabled === true) {
                if (newMode === "named") void spawnNamedCloudflared(ctx, gen, { surface: false }).catch(() => {});
                else spawnCloudflared(ctx, gen);
              }
            } catch (spawnErr) {
              pushEvent("down", "按新隧道模式切换异常：" + (spawnErr as Error).message);
            } finally {
              stopping = false; // 复审 M1：无条件复位（否则 wasAlive 且 enabled=false 会让 stopping 永久卡 true）
            }
            pushEvent("config", `隧道模式已切换（${prevMode} → ${newMode}）：${wasAlive || cfg.enabled === true ? "已按新模式处理" : "隧道保持关断，旧退避重拉已清除"}`);
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.method === "GET" && path === "/rc-api/envcheck") {
          const out: Record<string, unknown> = {};
          for (const name of ["cloudflared", "caddy"] as const) {
            const p = findBinary(cfg, name);
            const absolute = p !== name;
            let found = absolute && existsSync(p);
            let version = "";
            if (found) {
              const r = spawnSync(p, ["--version"], { encoding: "utf8", timeout: 4000 });
              version = (r.stdout || "").split("\n")[0].slice(0, 60);
            } else {
              const w = spawnSync("which", [name], { encoding: "utf8" });
              found = w.status === 0;
            }
            out[name] = { found, path: p, version };
          }
          out.dshSecret = !!dshSessionSecret;
          // quick 免账号；named 需要授权凭据（cert.pem，cloudflared tunnel login 产出）
          out.cfCert = existsSync(cfCertPath());
          out.tunnelMode = (cfg.tunnelMode || "quick") === "named" ? "named" : "quick";
          // 隧道链路自检：运行中时从公网侧把当前链接拉一遍，登录页可达 = 全链路通
          if (currentUrl) {
            try {
              // redirect 语义：http.request 不跟随重定向，302 原样返回（与 fetch manual 相同）
              const r = await directRequest(currentUrl, { timeoutMs: 8000 });
              out.tunnelLink = { ok: r.status > 0 && r.status < 500, status: r.status };
            } catch (e) { out.tunnelLink = { ok: false, status: String((e as Error).message).slice(0, 60) }; }
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(out));
          return;
        }
        if (req.method === "POST" && path === "/rc-api/test") {
          const channel = cfg.notifyChannel || "off";
          if (channel === "off") { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "通知未开启" })); return; }
          const r = await sendNotify(ctx, "test", currentUrl || null);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(r && r.ok ? { ok: true, detail: "测试消息已发送，请看飞书" } : { ok: false, error: r && r.error }));
          return;
        }
        if (req.method === "POST" && path === "/rc-api/cf-login") {
          // 固定隧道的授权入口：拉起 `cloudflared tunnel login`，捕获授权链接返回。
          // 链接在**任意设备**打开都行（远端场景：主人此刻就在手机上），cert.pem 落地后监视器自动收尾。
          if (existsSync(cfCertPath())) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, alreadyAuthorized: true }));
            return;
          }
          if (cfLoginChild?.pid && pidAlive(cfLoginChild.pid)) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, pending: true, loginUrl: cfLoginUrl || null }));
            return;
          }
          // Issue #91：cloudflared 缺失时 spawn 会异步 emit 无人监听的 error → uncaughtException 打挂宿主；先预检明确拒绝。
          if (binaryMissing("cloudflared", cfg)) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "未找到 cloudflared 组件——请在环境检查处先点「安装缺失组件」装好 cloudflared 后再发起授权" }));
            return;
          }
          const bin = findBinary(cfg, "cloudflared");
          const loginLog = join(RUN_DIR, "cloudflared-login.log");
          try { writeFileSync(loginLog, ""); } catch { /* 清空失败则落追加 */ }
          let lout = -1;
          try { lout = openSync(loginLog, "a"); } catch { lout = -1; }
          cfLoginUrl = "";
          try {
            cfLoginChild = spawn(bin, ["tunnel", "login"], { stdio: ["ignore", lout >= 0 ? lout : "ignore", lout >= 0 ? lout : "ignore"] });
          } catch (spawnErr) {
            if (lout >= 0) { try { closeSync(lout); } catch { /* closed */ } }
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "启动 cloudflared 授权失败：" + (spawnErr as Error).message }));
            return;
          }
          try { writeFileSync(join(RUN_DIR, "cf-login.pid"), String(cfLoginChild.pid)); } catch { /* 兜底能力丢失 */ }
          say(ctx, "info", `[dsh-remote] cloudflared tunnel login spawning (pid ${cfLoginChild.pid})`);
          const child = cfLoginChild;
          // Issue #91：必须监听 error（ENOENT/权限/二进制损坏），防止 EventEmitter 无监听 error 抛出 uncaughtException。
          child.on("error", (err) => {
            pushEvent("down", "cloudflared 授权进程异常：" + err.message);
            say(ctx, "error", "[dsh-remote] cf-login child error: " + err.message);
          });
          child.on("close", () => { if (lout >= 0) { try { closeSync(lout); } catch { /* closed */ } lout = -1; } });
          // 长驻等待授权（人在浏览器里操作）：unref 不吊住宿主事件循环
          child.unref?.();
          // 授权完成监视器：cert.pem 落地 → 收掉 login 进程 + 事件留痕。
          // 2s 轮询只在「发起授权后」存在，授权完成即清——不是常驻定时器
          const certWatch = setInterval(() => {
            if (!child.pid || !pidAlive(child.pid)) {
              clearInterval(certWatch);
              if (cfLoginChild === child) cfLoginChild = null;
              try { rmSync(join(RUN_DIR, "cf-login.pid"), { force: true }); } catch { /* absent */ }
              return; // login 进程退出但没拿到 cert：等主人下次发起（事件里已有线索）
            }
            if (!existsSync(cfCertPath())) return;
            clearInterval(certWatch);
            if (cfLoginChild === child) { killChild(child); cfLoginChild = null; }
            try { rmSync(join(RUN_DIR, "cf-login.pid"), { force: true }); } catch { /* absent */ }
            pushEvent("init", "Cloudflare 授权完成（cert.pem 已写入），可以启动固定隧道");
            say(ctx, "info", "[dsh-remote] cloudflared cert obtained — fixed tunnel can start now");
          }, 2_000);
          // 最多等 8s 抓链接（cloudflared 通常 1-2s 内打印）；没抓到返回 pending，页面从 state 轮询拿
          let loginUrl = "";
          for (let i = 0; i < 8 && child.pid && pidAlive(child.pid); i++) {
            await new Promise((r) => setTimeout(r, 1000));
            loginUrl = extractLoginUrl(tailFile(loginLog, 64 * 1024));
            if (loginUrl) break;
          }
          cfLoginUrl = loginUrl;
          if (loginUrl) {
            pushEvent("init", "Cloudflare 授权已发起（链接已捕获，等待浏览器侧完成）");
            // 授权卡推飞书（只发链接，不发密码）：远端管理页弹窗可能被拦，留一条自救通道
            void sendNotifyWithRetry(ctx, "cflogin", loginUrl);
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, pending: !loginUrl, loginUrl: loginUrl || null }));
          return;
        }
        if (req.method === "POST" && path === "/rc-api/deps-install") {
          // 首次配置装齐组件（负责人 2026-12-16 要求）：缺失的 cloudflared/caddy 官方静态二进制
          // 直下到插件探测目录（无需 brew/root）。安装需数分钟 → 立即返回，进度经 state 轮询。
          if (depsInstallState.running) { res.writeHead(409, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "组件安装进行中，请等待完成" })); return; }
          let targets: Array<"cloudflared" | "caddy"> = [];
          try {
            const parsed = JSON.parse((await readBody(req)) || "{}") as { targets?: unknown };
            if (Array.isArray(parsed.targets)) {
              for (const t of parsed.targets) {
                const n = String(t);
                if (n === "cloudflared" || n === "caddy") targets.push(n);
              }
            }
          } catch { /* 无 body 或坏 JSON → 自动探测缺失项 */ }
          if (targets.length === 0) {
            for (const n of ["cloudflared", "caddy"] as const) if (binaryMissing(n, cfg)) targets.push(n);
          }
          if (targets.length === 0) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, detail: "组件齐备，无需安装" }));
            return;
          }
          void runDepsInstall(ctx, targets);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, detail: "开始安装：" + targets.join("、") + "（数分钟，进度见环境检查）" }));
          return;
        }
      }

      res.writeHead(404); res.end();
    } catch (e) {
      say(ctx, "error", "[dsh-remote] api error: " + (e as Error).message);
      try { res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: (e as Error).message })); } catch { /* headed */ }
    }
  });
  return server;
}

// ---------- process management ----------

function portBusy(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createConnection({ port, host: "127.0.0.1" });
    s.once("connect", () => { s.destroy(); resolve(true); });
    s.once("error", () => { s.destroy(); resolve(false); });
  });
}

// 上游存活探测（HTTP 层）：只探 TCP 端口不够——DSH 进程在、web 还没起来时端口已经在
// listen，用户会撞上「弹回登录页 → 输密码 → 再弹回」的死循环（复审 P0-3 附注 / 事故复盘）。
// 这里发一个真 HTTP 请求：拿到任何响应（含 401/403/404）都算「上游已就绪」。
// agent:false —— 明确不走代理：本机上游走代理只会把请求送到代理端口去。
function upstreamHttpOk(timeoutMs = 1_500): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => { if (done) return; done = true; resolve(ok); };
    let req: http.ClientRequest;
    try {
      req = http.request({
        host: "127.0.0.1",
        port: Number(UPSTREAM_HOST.split(":")[1]) || 3080,
        path: "/",
        method: "GET",
        agent: false,
        timeout: timeoutMs,
        headers: { "User-Agent": "dsh-remote-upstream-probe" },
      }, (res) => {
        res.resume(); // 读掉并丢弃，别让 keep-alive 挂着
        finish(true);
      });
    } catch {
      finish(false);
      return;
    }
    req.on("timeout", () => { req.destroy(); finish(false); });
    req.on("error", () => finish(false));
    req.end();
  });
}

// 上游存活探测（带 TTL + 单飞）：多个并发请求共用一次探测。
let upstreamProbe: Promise<boolean> | null = null;
async function upstreamAlive(): Promise<boolean> {
  const now = Date.now();
  if (now - upstreamCheckedAt < UPSTREAM_CHECK_TTL_MS) return upstreamReady;
  if (!upstreamProbe) {
    upstreamProbe = upstreamHttpOk().finally(() => { upstreamProbe = null; });
  }
  upstreamReady = await upstreamProbe;
  upstreamCheckedAt = Date.now(); // TTL 从探测完成起算（复审 P0-3 附注：原实现负缓存几乎不生效）
  return upstreamReady;
}

// 读文件尾部若干字节（从日志里找原因；避免把 16MB 的 caddy.log 整个读进内存）
function tailFile(path: string, bytes: number): string {
  try {
    const fd = openSync(path, "r");
    try {
      const size = fstatSync(fd).size;
      const len = Math.min(bytes, size);
      const buf = Buffer.alloc(len);
      // 注意用实际读到的字节数：文件在 fstat 与 read 之间被截断时，
      // 剩下的缓冲区是 NUL 填充 → 原因会变成几千个 \u0000（复审 P2-3）
      const read = readSync(fd, buf, 0, len, size - len);
      return buf.subarray(0, read).toString("utf8").trim();
    } finally {
      closeSync(fd);
    }
  } catch { return ""; }
}

/** 安全读取 cloudflared 日志尾部（Issue #90）：全程 try/catch 且最多读末尾 256KB，绝不整文件灌入内存或抛异常打挂宿主。 */
export function safeReadLogTail(logPath: string): string {
  return tailFile(logPath, 256 * 1024);
}

/** 安全原子写隧道 URL（Issue #90）：磁盘满/目录不可写等异常只在内部降级吞掉，绝不逃进 setInterval 导致宿主 exit(1)。 */
export function safeWriteUrl(urlValue: string, dir: string = RUN_DIR): void {
  try {
    mkdirSync(dir, { recursive: true });
    const target = join(dir, "url");
    const tmp = target + ".tmp";
    writeFileSync(tmp, urlValue + "\n");
    renameSync(tmp, target);
  } catch { /* 写 url 失败仅丢断线兜底能力，下个 2s 周期会重试 */ }
}

/** 当前应启动的隧道模式（纯函数，供 respawn 定时器到期时按现场 cfg 分发，Issue #94）。 */
export function currentTunnelKind(c: { tunnelMode?: string }): "quick" | "named" {
  return c.tunnelMode === "named" ? "named" : "quick";
}

function clearTunnelRespawnTimer(): void {
  if (tunnelRespawnTimer) {
    clearTimeout(tunnelRespawnTimer);
    timers.delete(tunnelRespawnTimer);
    tunnelRespawnTimer = null;
  }
}

/** 统一调度隧道退避重拉：到期按现场 cfg.tunnelMode 分发，且回调体全部包 try/catch（Issue #90 / #94）。 */
function armTunnelRespawn(ctx: AnyCtx, g: GenState, delay: number): void {
  clearTunnelRespawnTimer();
  const t = setTimeout(() => {
    timers.delete(t);
    if (tunnelRespawnTimer === t) tunnelRespawnTimer = null;
    try {
      if (!(fiberAlive?.() ?? false) || cfg.autoRestart === false || g.dead || stopping) return;
      if (currentTunnelKind(cfg) === "named") {
        void spawnNamedCloudflared(ctx, g, { surface: false }).catch(() => {});
      } else {
        spawnCloudflared(ctx, g);
      }
    } catch (err) {
      pushEvent("down", "隧道重拉调度异常已拦截（未影响宿主）：" + (err as Error).message);
    }
  }, delay);
  tunnelRespawnTimer = t;
  timers.add(t);
}


// caddy 的错误行是结构化 JSON：{"level":"error","logger":"http.log.error","msg":"..."}。
// 注意：access log 写在**另一个文件**（RUN_DIR/access.log），caddy.log 里没有请求内容，
// 所以远端无法伪造 error 行（复审 B-P2-8 核实过）。这里只认 http 日志器的 error/fatal。
function caddyErrorReason(path: string): string {
  const lines = tailFile(path, 8000).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/"level":"(?:error|fatal)"/i.test(lines[i])) continue;
    if (!/"logger":"http\.log/i.test(lines[i])) continue;
    const m = /"msg":"((?:[^"\\]|\\.)*)"/.exec(lines[i]);
    if (m && m[1]) return m[1].slice(0, 140);
  }
  return "";
}

function waitPortFree(port: number, tries = 10): Promise<boolean> {
  return new Promise((resolve) => {
    const tick = (left: number) => {
      portBusy(port).then((busy) => {
        if (!busy) return resolve(true);
        if (left <= 0) return resolve(false);
        setTimeout(() => tick(left - 1), 300);
      });
    };
    tick(tries);
  });
}


function readPid(name: string): number {
  try { return Number(readFileSync(join(RUN_DIR, name + ".pid"), "utf8").trim()); } catch { return 0; }
}

// 子进程回收：SIGTERM → 等 300ms → 还活着就 SIGKILL。
// 事故 2026-11-28：DSH 退出后 caddy 仍占着 4080（孤儿进程），下一次启动直接撞端口失败。
function killChild(child: ChildProcess | null): void {
  const pid = child?.pid;
  if (!pid) return;
  try { process.kill(pid, "SIGTERM"); } catch { return; } // 已经没了
  sleepSync(300);
  if (!pidAlive(pid)) return;
  try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  // Issue #33 验收：SIGKILL 后有界等待真实退出（最多再等 500ms），调用方随后删记录时已退出
  for (let i = 0; i < 10 && pidAlive(pid); i++) sleepSync(50);
}

// 同步小睡（仅关停路径用）：Atomics.wait 会**阻塞事件循环**（复审 P2-8：旧注释写错了）。
// 只在关停/回收这类「马上就退出」的路径上用，阻塞几百毫秒可以接受。
function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch { /* 环境不支持就跳过 */ }
}

// 运行时设置存本插件自己的文件（RUN_DIR/settings.json）：写 profile 用户层会触发
// HMR 条目重启（9091 窗口 + 隧道无谓换址），改自己的文件则立即生效零扰动。
// profile patch 只承载静态安装配置；首次启动把旧 profile 块的值一次性迁移进来。
const PROFILE_PATCH = join(homedir(), ".dsh", "profiles", "web", "cordis.patch.yml");
const SETTINGS_FILE = join(RUN_DIR, "settings.json");

function readUserBlock(): { text: string } | null {
  try {
    const s = readFileSync(PROFILE_PATCH, "utf8");
    const lines = s.split("\n");
    let start = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim() === "- id: dsh-remote") { start = i; break; }
    }
    if (start < 0) return null;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^- /.test(lines[i])) { end = i; break; }
    }
    return { text: lines.slice(start, end).join("\n") };
  } catch { return null; }
}

function blockValue(blockText: string, key: string): string | null {
  const m = new RegExp("^\\s+" + key + ":\\s*(.+)$", "m").exec(blockText);
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : null;
}

function loadSettings(): Config {
  const migrateChannel = (c: unknown): string => {
    // 旧模型（webhook/app 按传输方式）→ 新模型（group/dm 按收件人）
    if (c === "webhook") return "group";
    if (c === "app") return "group";
    if (c === "dm" || c === "group" || c === "off") return c;
    return "off";
  };
  const raw: Record<string, unknown> = (() => {
    // 三段分离（审查三轮 P1-2）：read（ENOENT=首次启动迁移；其他 I/O 向上抛）
    // → parse（JSON 损坏=留档）→ schema（非对象=留档）；留档失败即停，不继续迁移/写盘。
    let text: string;
    try { text = readFileSync(SETTINGS_FILE, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        // 首次启动：profile 用户层的运行时键一次性搬进 settings.json
        const cur = readUserBlock();
        const migrated: Record<string, unknown> = {};
        if (cur) {
          for (const k of ["enabled", "autoRestart", "notifyChannel", "notifyAppId", "notifyOpenId", "sessionDays"] as const) {
            const v = blockValue(cur.text, k);
            if (v !== null) migrated[k] = v === "true" ? true : v === "false" ? false : (k === "sessionDays" ? Number(v) : v);
          }
        }
        return migrated;
      }
      throw error; // EACCES/EIO 等：明确上抛，由插件装载层上报，绝不按首次启动清盘
    }
    let parsed: unknown;
    try { parsed = JSON.parse(text); }
    catch { parsed = undefined; } // JSON 损坏 → 走留档
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      // 非对象/null 也是损坏：留档（含 JSON.parse 失败的原文——重命名保留的是原文件本身）
      renameSync(SETTINGS_FILE, SETTINGS_FILE + ".corrupt-" + Date.now());
      const dir = dirname(SETTINGS_FILE);
      const olds = readdirSync(dir).filter((f: string) => f.startsWith("settings.json.corrupt-")).sort();
      for (const f of olds.slice(0, Math.max(0, olds.length - 5))) rmSync(join(dir, f), { force: true });
      // 首次启动迁移同上（用户层的运行时键仍在）
      const cur = readUserBlock();
      const migrated: Record<string, unknown> = {};
      if (cur) {
        for (const k of ["enabled", "autoRestart", "notifyChannel", "notifyAppId", "notifyOpenId", "sessionDays"] as const) {
          const v = blockValue(cur.text, k);
          if (v !== null) migrated[k] = v === "true" ? true : v === "false" ? false : (k === "sessionDays" ? Number(v) : v);
        }
      }
      return migrated;
    }
    return parsed as Record<string, unknown>;
  })();
  const s = raw as Config;
  // 只在**真的有来源**时才写这两个键：否则默认值（off/false）会盖掉宿主传入的配置
  // （复审 A-P2-3：首启且 profile 没写这两项时，宿主配置被无声吃掉）
  if (raw.notifyChannel !== undefined) s.notifyChannel = migrateChannel(raw.notifyChannel) as Config["notifyChannel"];
  // autoStart 未设置的老用户：沿用旧行为（enabled=true 本来就是「每次启动自动拉起」）
  if (s.autoStart === undefined && raw.enabled !== undefined) s.autoStart = raw.enabled === true;
  if (!s.notifyChatId && s.notifyChannel === "group" && s.notifyOpenId) {
    // app+open_id 且没选过群 → 语义上更像私聊
    s.notifyChannel = "dm";
  }
  return s;
}

// 原子写（审查 P1-5）：临时文件 + rename，崩溃不留半文件；失败返回 false 由调用方上报。
function saveSettings(): boolean {
  const s = {
    enabled: cfg.enabled === true,
    autoStart: cfg.autoStart === true,
    autoRestart: cfg.autoRestart !== false,
    tunnelMode: (cfg.tunnelMode || "quick") === "named" ? "named" : "quick",
    tunnelHostname: cfg.tunnelHostname || "",
    tunnelName: sanitizeTunnelName(cfg.tunnelName || "") || "dsh-remote",
    notifyChannel: cfg.notifyChannel || "off",
    notifyAppId: cfg.notifyAppId || "",
    notifyOpenId: cfg.notifyOpenId || "",
    notifyChatId: cfg.notifyChatId || "",
    notifyChatName: cfg.notifyChatName || "",
    sessionDays: Number(cfg.sessionDays) || 7,
    alias: cfg.alias || "",
  };
  const tmp = SETTINGS_FILE + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(s, null, 2));
    renameSync(tmp, SETTINGS_FILE);
    return true;
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* 清理失败忽略 */ }
    return false;
  }
}

function ownedPidOptions(): OwnedPidOptions {
  return {
    caddyConfigPath: join(RUN_DIR, "Caddyfile"),
    tunnelEntry: TUNNEL_ENTRY,
    tunnelConfigPath: namedConfigFile(),
    tunnelName: sanitizeTunnelName(cfg.tunnelName || "dsh-remote") || "dsh-remote",
  };
}

/** 有界等待进程退出后按当前身份重新核验再决定是否 SIGKILL（Issue #33）。 */
async function terminateOwnedVerified(pid: number, kind: "caddy" | "cloudflared", ctx: AnyCtx, reason: string, recStartToken = ""): Promise<boolean> {
  if (!pidAlive(pid)) return true;
  try { process.kill(pid, "SIGTERM"); say(ctx, "info", `[dsh-remote] reaped orphan ${kind} (pid ${pid}): ${reason}`); } catch { /* gone */ }
  for (let i = 0; i < 20 && pidAlive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  if (!pidAlive(pid)) return true;
  // SIGKILL 前重新核验身份（防等待期间 PID 复用误杀无关进程）
  const stillOk = verifyCandidateIdentity({
    kind,
    recordPid: pid,
    currentPid: pid,
    recordStartToken: recStartToken,
    currentStartToken: procStartTokenOf(pid),
    currentArgv: procArgvTokens(pid),
    opts: ownedPidOptions(),
    hasOwnedLogFd: kind === "cloudflared" ? hasOwnedLogFd(pid) : undefined,
    pidCwdMatches: kind === "caddy" ? procCwdMatches(pid) : null,
  });
  if (stillOk) {
    try { process.kill(pid, "SIGKILL"); say(ctx, "warn", `[dsh-remote] orphan (pid ${pid}) ignored SIGTERM → SIGKILL`); } catch { /* gone */ }
    for (let i = 0; i < 10 && pidAlive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  }
  return !pidAlive(pid);
}

async function reapOrphans(ctx: AnyCtx): Promise<void> {
  const opts = ownedPidOptions();
  // ① 有 pid 文件 / owner 记录的路径：精确 argv 形状 + startToken 核验（无 ps 时 procArgvTokens 走 /proc）
  for (const name of ["caddy", "cloudflared"] as const) {
    const pid = readPid(name);
    let rec: ReturnType<typeof parsePidRecord> = null;
    try { rec = parsePidRecord(readFileSync(join(RUN_DIR, name + ".owner.json"), "utf8")); } catch { /* absent */ }
    if (pid > 0 && pidAlive(pid) && rec?.pid !== pid) rec = null; // owner 文件属于别的 pid（如记录滞后），仅当辅助不盲信
    if (pid > 0 && pidAlive(pid)) {
      if (pid === gen.caddy?.pid || pid === gen.tunnel?.pid) continue; // S3-B1：本代正在使用的进程绝不是孤儿，绝不回收自己
      const ok = verifyCandidateIdentity({
        kind: name,
        recordPid: pid,
        currentPid: pid,
        recordStartToken: rec?.startToken || "",
        currentStartToken: procStartTokenOf(pid),
        currentArgv: procArgvTokens(pid),
        opts,
        hasOwnedLogFd: name === "cloudflared" ? hasOwnedLogFd(pid) : undefined,
        pidCwdMatches: name === "caddy" ? procCwdMatches(pid) : null,
      });
      if (ok) {
        const gone = await terminateOwnedVerified(pid, name, ctx, "pid 记录身份匹配", rec?.startToken || "");
        // Issue #33：只有确认进程真的退出后才删除身份记录（防止没杀成反而丢掉回收凭据）
        if (gone) {
          try { rmSync(join(RUN_DIR, name + ".pid"), { force: true }); } catch { /* absent */ }
          removeOwnerRecordIfMatch(name, pid);
        } else {
          pushEvent("down", `孤儿 ${name} (pid ${pid}) 未能终止——保留身份记录供下次重试`);
        }
      } else {
        // 身份不符绝不杀：清掉已过期指向其它进程的 pid 文件以免误导，并留事件说明
        try { if (readPid(name) === pid) { rmSync(join(RUN_DIR, name + ".pid"), { force: true }); removeOwnerRecordIfMatch(name, pid); } } catch { /* absent */ }
        pushEvent("config", `跳过孤儿回收：pid ${pid} 身份未通过本插件核验（不杀）`);
      }
    }
  }
  // ② 无 pid 文件兜底：优先 ps 枚举，ps 不可用时自动用 /proc 全表枚举（Debian slim 无 procps 环境），
  //    形状匹配沿用 findOwnedPids（子串误杀 curl/grep 已在测试锁死）；cloudflared 额外要求本插件日志 fd 归属证据。
  let psOut = "";
  try {
    const r = spawnSync("ps", ["-eo", "pid=,command="], { encoding: "utf8" });
    if (!r.error && r.status === 0) psOut = String(r.stdout || "");
  } catch { /* ps 不可用 */ }
  const procTable = procfsProcessTable();
  const combined = psOut && procTable ? psOut + "\n" + procTable : (psOut || procTable);
  const owned = [...new Set(findOwnedPids(combined, opts))];
  let reapedCount = 0;
  for (const pid of owned) {
    if (pid === gen.caddy?.pid || pid === gen.tunnel?.pid) continue; // 自己刚起的那个
    const av = procArgvTokens(pid);
    const kindGuess = av && av[0] ? (av[0].includes("cloudflared") ? "cloudflared" : av[0].includes("caddy") ? "caddy" : null) : null;
    if (!kindGuess) { pushEvent("config", `候选进程 (pid ${pid}) 无法读取完整 argv——不杀`); continue; }
    const isCf = kindGuess === "cloudflared";
    // cloudflared 命令行参数是通用形状时必须有本插件日志 fd 证据；caddy 已精确锁定本插件 Caddyfile + cwd（/proc 可读时）
    const strongEnough = isCf ? hasOwnedLogFd(pid) : (procCwdMatches(pid) !== false);
    if (!strongEnough) {
      pushEvent("config", `无 pid 记录的候选进程 (pid ${pid}) 归属证据不足——不杀，请人工确认`);
      continue;
    }
    const ok = await terminateOwnedVerified(pid, isCf ? "cloudflared" : "caddy", ctx, "argv/fd 强归属匹配");
    if (ok) reapedCount++;
  }
  if (reapedCount > 0) await waitPortFree(GATE_PORT, 15);
  // S3-B1 配套：端口被本代自己的密码门监听不是「外来占用」（自愈重启路径），仅 foreign 占用才 fail loud
  if ((await portBusy(GATE_PORT)) && !(gen.caddy?.pid && pidAlive(gen.caddy.pid))) {
    throw new Error(`端口 ${GATE_PORT} 被非本插件进程占用（可能 v0.3.x 网关或未知进程在跑：请人工确认占用者后处理）— fail loud，不抢端口`);
  }
  if (!gen.server) await waitPortFree(LOGIN_PORT);
}

// ---------- 宿主看门狗 ----------
// 需求（2026-11-29）：DSH 崩溃（SIGKILL/断电等 disposer 不跑的场景）时，插件的
// 隧道/密码门进程必须跟着死，不许孤儿占端口。插件进程与宿主同生共死，自己救不了自己——
// 唯一解法是生一个独立看门狗：轮询宿主 pid（1s 一次），宿主没了就按 pid 文件杀掉
// caddy/cloudflared（pid 文件随 respawn 更新，看门狗杀到的永远是当前实例），然后自尽。
// 成本：一个 /bin/sh（~1MB，纯 sleep 轮询）；正常停止/条目重载时被显式杀掉，不残留。
// 局限（均已接受，写明不靠默契）：
//   ① 宿主 pid 被系统复用（1-2s 窗口内恰好分给别的进程）→ 看门狗漏判——概率极低；
//   ② 按 pid 文件盲杀、不校验进程名——宿主死时子进程必活（死过的已被 exit 回调删文件），
//      唯一险态是死 pid 在 1-2s 内被复用，macOS 递增分配下概率趋近零。
function spawnHostWatchdog(ctx: AnyCtx, g: GenState): void {
  killWatchdog(g); // 同代重复启动（toggle start 时旧子进程已死）：先收旧看门狗，防泄漏（复审 P1-1）
  const script = [
    `while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done`,
    `kill "$(cat ${JSON.stringify(join(RUN_DIR, "caddy.pid"))} 2>/dev/null)" 2>/dev/null`,
    `kill "$(cat ${JSON.stringify(join(RUN_DIR, "cloudflared.pid"))} 2>/dev/null)" 2>/dev/null`,
    `sleep 1`,
    `kill -9 "$(cat ${JSON.stringify(join(RUN_DIR, "caddy.pid"))} 2>/dev/null)" 2>/dev/null`,
    `kill -9 "$(cat ${JSON.stringify(join(RUN_DIR, "cloudflared.pid"))} 2>/dev/null)" 2>/dev/null`,
    `rm -f ${JSON.stringify(join(RUN_DIR, "caddy.pid"))} ${JSON.stringify(join(RUN_DIR, "cloudflared.pid"))} ${JSON.stringify(join(RUN_DIR, "watchdog.pid"))} ${JSON.stringify(join(RUN_DIR, "url"))}`,
  ].join("\n");
  try {
    g.watchdog = spawn("/bin/sh", ["-c", script], { detached: true, stdio: "ignore" });
    g.watchdog.on?.("error", () => {}); // ENOENT 等：看门狗缺位只是失去兜底，不该崩宿主
    g.watchdog.unref?.();
    writeFileSync(join(RUN_DIR, "watchdog.pid"), String(g.watchdog.pid));
    say(ctx, "info", `[dsh-remote] 宿主看门狗已就位（pid ${g.watchdog.pid}）`);
  } catch { /* 看门狗失败不阻断启动 */ }
}

function killWatchdog(g: GenState): void {
  if (g.watchdog?.pid) {
    try { process.kill(g.watchdog.pid, "SIGKILL"); } catch { /* gone */ }
  }
  try { rmSync(join(RUN_DIR, "watchdog.pid"), { force: true }); } catch { /* absent */ }
  g.watchdog = null;
}

// cf-login 子进程收尾：停止/关停/条目重载都不得留下等授权的孤儿
function killCfLogin(): void {
  if (cfLoginChild?.pid) { try { killChild(cfLoginChild); } catch { /* gone */ } }
  cfLoginChild = null;
  cfLoginUrl = "";
  try { rmSync(join(RUN_DIR, "cf-login.pid"), { force: true }); } catch { /* absent */ }
}

function spawnCaddy(ctx: AnyCtx, g: GenState): void {
  const alive = () => fiberAlive?.() ?? false;
  if (g.caddy?.pid && pidAlive(g.caddy.pid)) return; // 幂等（S3-B1/M2 根治）：本代密码门已存活绝不重复拉起
  const caddyfile = join(RUN_DIR, "Caddyfile");
  caddyStartedAt = Date.now();
  // 原子写：宿主在写一半时被杀 → 截断的 Caddyfile 会让下次启动用坏配置（复审 B-P2-10）
  try {
    mkdirSync(RUN_DIR, { recursive: true });
    const tmp = caddyfile + ".tmp";
    writeFileSync(tmp, renderCaddyfile());
    renameSync(tmp, caddyfile);
  } catch (firstErr) {
    // 兜底直写同样必须 try/catch：respawn 定时器调用本函数时，二次裸抛会成 uncaughtException 打挂宿主（Issue #90）
    try {
      mkdirSync(RUN_DIR, { recursive: true });
      writeFileSync(caddyfile, renderCaddyfile()); // 兜底直写
    } catch (secondErr) {
      throw new Error("Caddyfile 写入失败：" + (secondErr as Error).message + "（初次错误：" + (firstErr as Error).message + "）");
    }
  }
  g.caddy = spawn(findBinary(cfg, "caddy"), ["run", "--config", caddyfile], {
    cwd: RUN_DIR,
    env: { ...process.env, RC_UPSTREAM: UPSTREAM, RC_LOG_DIR: RUN_DIR },
    stdio: ["ignore", "ignore", "ignore"],
  });
  try { writeFileSync(join(RUN_DIR, "caddy.pid"), String(g.caddy.pid)); } catch { /* 写失败只丢兜底能力（复审 P2-1） */ }
  writeOwnerRecord("caddy", g.caddy.pid, findBinary(cfg, "caddy"), ["run", "--config", caddyfile]);
  g.caddy.on("error", (e) => { pushEvent("down", "caddy 启动失败：" + e.message); say(ctx, "error", "[dsh-remote] caddy error: " + e.message); });
  const child = g.caddy; // 身份校验用（复审 P2-7）
  // 用 close 而不是 exit：spawn 失败（二进制缺失 ENOENT）只触发 error+close，
  // 不触发 exit——挂在 exit 上会让「二进制缺失」静默死、永不重拉（精益审计 B1）
  child.on("close", () => {
    // 只删「还属于自己」的 pid 文件：两代共用同一个文件，
    // 旧代的 exit 若无条件删，会把新一代刚写的 pid 抹掉（复审三轮：代际隔离用例不稳定）
    try { if (readPid("caddy") === child.pid) { rmSync(join(RUN_DIR, "caddy.pid"), { force: true }); removeOwnerRecordIfMatch("caddy", child.pid); } } catch { /* absent */ }
    if (stopping) return; // 命令式停止：不是崩溃，不重拉
    if (!alive()) return; // fiber 已死（宿主关停中）：不重拉不通知
    if (g.caddy !== child) return; // 已经换了一代进程
    if (g.dead) return; // 本代已销毁：不重拉（否则会把进程写进新一代）
    if (Date.now() - caddyStartedAt > 60_000) gateFailStreak = 0; // 稳定跑过 1 分钟 = 上次故障已自愈
    gateFailStreak += 1;
    // 又死了：稳定窗口重新开始算
    if (stabilityTimer) { clearTimeout(stabilityTimer); timers.delete(stabilityTimer); stabilityTimer = null; }
    // caddy 的真实死因在它自己的日志里（stdio 丢弃，日志走 RUN_DIR/caddy.log）。
    // 只取结构化 error 行的 msg —— access log 也在同一个文件里，
    // 直接捞尾巴会把请求头碎片当原因推给主人（复审 P1-2）。
    const reason = caddyErrorReason(join(RUN_DIR, "caddy.log")) || "密码门进程（caddy）已退出";
    lastFailReason = reason; // 页面红色横幅要显示它（复审 C-D3）
    if (cfg.autoRestart === false) {
      if (urlTimer) { clearInterval(urlTimer); urlTimer = null; } // 不重拉就别再轮询已死进程的地址（审查 P2）
      pushEvent("down", "caddy 退出（自动重启已关闭）");
      openIncident(ctx, reason, gateFailStreak, "密码门");
      return;
    }
    const delay = respawnDelayMs(gateFailStreak - 1);
    pushEvent("down", `密码门（caddy）退出，${Math.round(delay / 1000)}s 后自动重拉（连续第 ${gateFailStreak} 次）`);
    openIncident(ctx, reason, gateFailStreak, "密码门");
    const t = setTimeout(() => { timers.delete(t); try { if (alive() && cfg.autoRestart !== false && !g.dead) spawnCaddy(ctx, g); } catch (e) { pushEvent("down", "密码门重拉异常已拦截：" + (e as Error).message); } }, delay);
    timers.add(t);
  });
}

function spawnCloudflared(ctx: AnyCtx, g: GenState, opts: { boot?: boolean } = {}): void {
  const alive = () => fiberAlive?.() ?? false;
  if (g.tunnel?.pid && pidAlive(g.tunnel.pid)) return; // 幂等（S3-B1/M2 根治）：本代隧道已存活绝不重复拉起
  let bootAnnounce = opts.boot === true; // DSH 本体启动带起的第一次推送：标题用「DSH 已启动」（蓝色），与手动开启区分
  if (urlTimer) { clearInterval(urlTimer); urlTimer = null; }
  const logFile = join(RUN_DIR, "cloudflared.log");
  try { writeFileSync(logFile, ""); } catch { /* fresh log 失败不阻断启动（复审 P2-1） */ }
  let out = -1;
  try { out = openSync(logFile, "a"); } catch { out = -1; }
  // 上一轮的地址随进程一起失效了：先删掉，别让页面/CLI 继续显示死链
  try { rmSync(join(RUN_DIR, "url"), { force: true }); } catch { /* absent */ }
  const quickArgs = ["tunnel", "--url", TUNNEL_ENTRY, "--no-autoupdate", "--protocol", "http2"];
  g.tunnel = spawn(findBinary(cfg, "cloudflared"),
    quickArgs,
    { stdio: ["ignore", out >= 0 ? out : "ignore", out >= 0 ? out : "ignore"] });
  try { writeFileSync(join(RUN_DIR, "cloudflared.pid"), String(g.tunnel.pid)); } catch { /* 写失败只丢兜底能力 */ }
  writeOwnerRecord("cloudflared", g.tunnel.pid, findBinary(cfg, "cloudflared"), quickArgs);
  say(ctx, "info", `[dsh-remote] cloudflared spawning (pid ${g.tunnel.pid})`);

  const startedAt = Date.now();
  cloudflaredStartedAt = startedAt; // 稳定窗口要用「连续存活时长」（复审 P1-1）
  let announced = ""; // 每次 spawn 独立捕获（审查二轮 P2-3：无新 URL 时 45s 超时语义正确）
  let urlTimeoutFired = false; // 45s 超时只报一次
  currentUrl = ""; // spawn 时清空；捕获到合法 URL（无论新旧）立即恢复（审查三轮 P1-1 回归修复）
  urlTimer = setInterval(() => {
    // 进程已死就别再从上一轮的旧日志里捞地址：否则 currentUrl 会被填成死链，
    // 稳定窗口也会在「隧道已死」的时刻被武装 → 推出一条假的「已恢复」（复审 P1-1）
    if (!child.pid || !pidAlive(child.pid)) return;
    const text = safeReadLogTail(logFile); // Issue #90：安全尾读，绝不裸 readFileSync
    // 只认真隧道地址：失败日志里的 api.trycloudflare.com 是 API 端点（事故 2026-11-28）
    const found = extractTunnelUrl(text);
    if (found) {
      const captured = applyCapturedUrl(found, lastAnnouncedUrl);
      if (announced) bootAnnounce = false; // 首次捕获已消费：之后地址变化走 changed
      announced = captured.currentUrl;
      currentUrl = captured.currentUrl;
      safeWriteUrl(captured.currentUrl); // Issue #90：写失败内部降级不抛出
      lastFailReason = "";
      if (incident.open) {
        // 故障事件进行中：等稳定窗口（30s 不断）再报「已恢复」——抖动一次刷一条。
        // 只在没武装时武装：URL 每 2s 轮询命中一次，反复重置会让窗口永远不结束。
        if (!stabilityTimer) armStabilityTimer(ctx, g);
      } else if (captured.announce) {
        lastAnnouncedUrl = captured.currentUrl;
        const event = bootAnnounce && !captured.changed ? "dshStarted" : (captured.changed ? "changed" : "started");
        say(ctx, "info", `[dsh-remote] tunnel ${event}: ${captured.currentUrl}`);
        pushEvent(event, captured.currentUrl);
        void sendNotifyWithRetry(ctx, event, captured.currentUrl);
        // 不 clear：changed 检测需要持续监听（watchdog 语义）；disposer 统一清理
      }
    } else if (!announced && !urlTimeoutFired && Date.now() - startedAt > URL_TIMEOUT_MS) {
      // 45s 没拿到地址：报一次（此前只写事件、不通知、不写原因——主人完全看不到）。
      // 不停轮询：隧道可能只是慢，晚到的地址照样要抓（否则页面永远显示无链接）。
      urlTimeoutFired = true;
      const reason = describeTunnelFailure(text) || "45s 内未拿到隧道地址（cloudflared 没能建立隧道）";
      lastFailReason = reason;
      say(ctx, "warn", `[dsh-remote] no URL within 45s — see ${logFile}`);
      pushEvent("down", "45s 内未捕获到隧道地址：" + reason);
      openIncident(ctx, reason, failStreak, "隧道", "no-url");
    }
  }, URL_POLL_MS);

  g.tunnel.on("error", (e) => { pushEvent("down", "cloudflared 启动失败：" + e.message); say(ctx, "error", "[dsh-remote] cloudflared error: " + e.message); });
  const child = g.tunnel; // 身份校验用：stop→start 竞态下旧进程的 exit 不该排重拉（复审 P2-7）
  // 用 close 而不是 exit（同 caddy）：spawn 失败也走同一条收尾/重拉路径；
  // log fd 的收尾也随迁——否则二进制缺失时 fd 永不 close（精益审计 B1）
  child.on("close", () => {
    if (out >= 0) { try { closeSync(out); } catch { /* closed */ } out = -1; }
    // 同上：pid 文件是共用的，只删自己那份
    try { if (readPid("cloudflared") === child.pid) { rmSync(join(RUN_DIR, "cloudflared.pid"), { force: true }); removeOwnerRecordIfMatch("cloudflared", child.pid); } } catch { /* absent */ }
    if (stopping) return; // 命令式停止：不是崩溃，不重拉不通知
    if (!alive()) return; // fiber 已死（宿主关停中）：不重拉不通知
    if (g.tunnel !== child) return; // 已经换了一代进程 —— 不是这一代的崩溃
    if (g.dead) return; // 本代已销毁：不重拉、不通知（否则会写进新一代）
    // 进程没了，地址就失效了：立刻下架，别让页面/CLI 显示死链（复审 P1-1）
    currentUrl = "";
    try { rmSync(join(RUN_DIR, "url"), { force: true }); } catch { /* absent */ }
    failStreak += 1;
    // 又死了：稳定窗口重新开始算
    if (stabilityTimer) { clearTimeout(stabilityTimer); timers.delete(stabilityTimer); stabilityTimer = null; }
    const reason = describeTunnelFailure(safeReadLogTail(logFile));
    lastFailReason = reason;
    if (cfg.autoRestart === false) {
      if (urlTimer) { clearInterval(urlTimer); urlTimer = null; } // 不重拉就别再轮询已死进程的地址（审查 P2）
      clearTunnelRespawnTimer();
      pushEvent("down", "cloudflared 退出（自动重启已关闭）" + (reason ? "：" + reason : ""));
      say(ctx, "warn", "[dsh-remote] cloudflared exited, auto-restart off");
      openIncident(ctx, reason, failStreak, "隧道");
      return;
    }
    // 退避重拉：5s → 10s → 20s → 40s → 60s（封顶）。固定 5s 在「网络起不来」时
    // 等于每 5 秒烧一次隧道请求 + 推一条飞书（事故 2026-11-28 的刷屏根因之一）。
    const delay = respawnDelayMs(failStreak - 1);
    pushEvent("down", `cloudflared 退出，${Math.round(delay / 1000)}s 后自动重拉（连续第 ${failStreak} 次）` + (reason ? "：" + reason : ""));
    openIncident(ctx, reason, failStreak, "隧道");
    armTunnelRespawn(ctx, g, delay);
  });
}

// ---------- 固定域名隧道（named 模式） ----------
// 与 quick 模式共用：Caddy 密码门、pid/url 文件约定、宿主看门狗、退避重拉、
// 故障事件状态机、通知卡片形态（地址 + 密码）。只有两处不同：
//   ① 拉起前有一段预检（授权凭据 → 隧道存在 → DNS 路由 → 插件自有 config）；
//   ② 地址不需要从日志里抓——固定域名，等日志出现 Registered tunnel connection 即宣告。
// 预检失败（未授权/域名未配置/cloudflared 报错）不是「进程崩溃」：只在页面与事件里呈现，
// 不进 incident、不推飞书——授权是主人主动的一次性动作，循环通知只会变成噪音。

interface NamedPreflight {
  tunnelId: string;
  configFile: string;
}

// 预检（同步 spawnSync 链，全部带超时）：任何一步失败都带一句人话向上抛
export function ensureNamedTunnelReady(cfgNow: Config, bin: string): NamedPreflight {
  const tunnelName = sanitizeTunnelName(cfgNow.tunnelName || "dsh-remote") || "dsh-remote";
  if (!isValidHostname(cfgNow.tunnelHostname || "")) {
    throw new Error("固定隧道未配置域名：先在管理页填写接入域名（如 pc.example.com）");
  }
  if (!existsSync(cfCertPath())) {
    throw new Error("Cloudflare 未授权：先在管理页「发起授权」（cloudflared tunnel login），授权完成后启动");
  }
  const list = spawnSync(bin, ["tunnel", "list", "--output", "json"], { encoding: "utf8", timeout: 20_000 });
  if (list.status !== 0 || !(list.stdout || "").trim()) {
    throw new Error("cloudflared tunnel list 失败：" + ((list.stderr || list.stdout || "无输出").trim().slice(0, 160)));
  }
  let entry = parseTunnelList(list.stdout).find((t) => t.name === tunnelName);
  if (!entry) {
    // 同名隧道不存在 → 自动创建（通用配置：别人装好插件填域名即可，不必预建隧道）
    const created = spawnSync(bin, ["tunnel", "create", tunnelName], { encoding: "utf8", timeout: 30_000 });
    if (created.status !== 0) {
      throw new Error("创建 Cloudflare 隧道失败：" + ((created.stderr || created.stdout || "无输出").trim().slice(0, 160)));
    }
    const again = spawnSync(bin, ["tunnel", "list", "--output", "json"], { encoding: "utf8", timeout: 20_000 });
    entry = parseTunnelList(again.stdout || "").find((t) => t.name === tunnelName);
    if (!entry) throw new Error("隧道已创建但列表中未找到：" + tunnelName);
    pushEvent("init", "Cloudflare 隧道已创建：" + tunnelName);
  }
  // DNS 路由（幂等）：CNAME 已存在不算错——重复启动 / 之前配过的正常路径
  const routed = spawnSync(bin, ["tunnel", "route", "dns", tunnelName, String(cfgNow.tunnelHostname).toLowerCase()], { encoding: "utf8", timeout: 30_000 });
  if (routed.status !== 0 && !/already exists/i.test((routed.stderr || "") + (routed.stdout || ""))) {
    throw new Error("绑定 DNS（route dns）失败：" + ((routed.stderr || routed.stdout || "无输出").trim().slice(0, 160)));
  }
  // 插件自有 config：绝不写 ~/.cloudflared/config.yml（可能挂着用户别的隧道）；原子写防半截文件
  const configFile = namedConfigFile();
  const body = renderNamedConfig(entry.id, join(homedir(), ".cloudflared", entry.id + ".json"), String(cfgNow.tunnelHostname).toLowerCase());
  try {
    const tmp = configFile + ".tmp";
    writeFileSync(tmp, body);
    renameSync(tmp, configFile);
  } catch {
    writeFileSync(configFile, body); // 兜底直写（与 Caddyfile 同策略）
  }
  return { tunnelId: entry.id, configFile };
}

async function spawnNamedCloudflared(ctx: AnyCtx, g: GenState, opts: { boot?: boolean; throwOnError?: boolean; surface?: boolean } = {}): Promise<void> {
  const alive = () => fiberAlive?.() ?? false;
  if (g.tunnel?.pid && pidAlive(g.tunnel.pid)) return; // 幂等（S3-B1/M2 根治）：本代隧道已存活绝不重复拉起
  let bootAnnounce = opts.boot === true;
  const tunnelName = sanitizeTunnelName(cfg.tunnelName || "dsh-remote") || "dsh-remote";
  const fixedUrl = "https://" + String(cfg.tunnelHostname || "").trim().toLowerCase();
  if (urlTimer) { clearInterval(urlTimer); urlTimer = null; }
  const logFile = join(RUN_DIR, "cloudflared.log");
  let out = -1;

  // 预检失败：页面呈现（lastFailReason → 故障横幅）+ 事件留痕；不进 incident、不推飞书、不循环重试
  let args: string[];
  try {
    const pre = ensureNamedTunnelReady(cfg, findBinary(cfg, "cloudflared"));
    args = namedTunnelArgs(pre.configFile, tunnelName);
  } catch (e) {
    const reason = (e as Error).message;
    lastFailReason = reason;
    pushEvent("down", "固定隧道未能启动：" + reason);
    say(ctx, "warn", "[dsh-remote] named tunnel preflight failed: " + reason);
    if (opts.throwOnError) throw e;
    if (opts.surface !== false) openIncident(ctx, reason, failStreak, "隧道", "no-url");
    return;
  }

  try { writeFileSync(logFile, ""); } catch { /* fresh log 失败不阻断启动 */ }
  try { out = openSync(logFile, "a"); } catch { out = -1; }
  // 上一轮的地址随进程一起失效了：先删掉，别让页面/CLI 继续显示死链（语义与 quick 一致）
  try { rmSync(join(RUN_DIR, "url"), { force: true }); } catch { /* absent */ }
  g.tunnel = spawn(findBinary(cfg, "cloudflared"), args,
    { stdio: ["ignore", out >= 0 ? out : "ignore", out >= 0 ? out : "ignore"] });
  try { writeFileSync(join(RUN_DIR, "cloudflared.pid"), String(g.tunnel.pid)); } catch { /* 写失败只丢兜底能力 */ }
  writeOwnerRecord("cloudflared", g.tunnel.pid, findBinary(cfg, "cloudflared"), args);
  say(ctx, "info", `[dsh-remote] cloudflared (named) spawning (pid ${g.tunnel.pid}, tunnel ${tunnelName})`);

  const startedAt = Date.now();
  cloudflaredStartedAt = startedAt;
  let announced = "";
  let urlTimeoutFired = false;
  currentUrl = "";
  urlTimer = setInterval(() => {
    if (!child.pid || !pidAlive(child.pid)) return;
    const text = safeReadLogTail(logFile); // Issue #90
    // 地址是固定的，判据换成「隧道已注册」：注册成功才对外宣告（半注册状态不发死链）
    if (logHasRegisteredConnection(text)) {
      const captured = applyCapturedUrl(fixedUrl, lastAnnouncedUrl);
      if (announced) bootAnnounce = false;
      announced = captured.currentUrl;
      currentUrl = captured.currentUrl;
      safeWriteUrl(captured.currentUrl); // Issue #90
      lastFailReason = "";
      if (incident.open) {
        if (!stabilityTimer) armStabilityTimer(ctx, g);
      } else if (captured.announce) {
        lastAnnouncedUrl = captured.currentUrl;
        const event = bootAnnounce && !captured.changed ? "dshStarted" : (captured.changed ? "changed" : "started");
        say(ctx, "info", `[dsh-remote] tunnel ${event}: ${captured.currentUrl}`);
        pushEvent(event, captured.currentUrl);
        void sendNotifyWithRetry(ctx, event, captured.currentUrl);
      }
    } else if (!announced && !urlTimeoutFired && Date.now() - startedAt > URL_TIMEOUT_MS) {
      urlTimeoutFired = true;
      const reason = describeTunnelFailure(text) || "45s 内隧道未完成注册（凭据无效 / 网络不通 / config 有误）";
      lastFailReason = reason;
      say(ctx, "warn", `[dsh-remote] named tunnel not registered within 45s — see ${logFile}`);
      pushEvent("down", "45s 内未完成隧道注册：" + reason);
      openIncident(ctx, reason, failStreak, "隧道", "no-url");
    }
  }, URL_POLL_MS);

  g.tunnel.on("error", (e) => { pushEvent("down", "cloudflared 启动失败：" + e.message); say(ctx, "error", "[dsh-remote] cloudflared error: " + e.message); });
  const child = g.tunnel;
  child.on("close", () => {
    if (out >= 0) { try { closeSync(out); } catch { /* closed */ } out = -1; }
    try { if (readPid("cloudflared") === child.pid) { rmSync(join(RUN_DIR, "cloudflared.pid"), { force: true }); removeOwnerRecordIfMatch("cloudflared", child.pid); } } catch { /* absent */ }
    if (stopping) return;
    if (!alive()) return;
    if (g.tunnel !== child) return;
    if (g.dead) return;
    currentUrl = "";
    try { rmSync(join(RUN_DIR, "url"), { force: true }); } catch { /* absent */ }
    failStreak += 1;
    if (stabilityTimer) { clearTimeout(stabilityTimer); timers.delete(stabilityTimer); stabilityTimer = null; }
    const reason = describeTunnelFailure(safeReadLogTail(logFile));
    lastFailReason = reason;
    if (cfg.autoRestart === false) {
      if (urlTimer) { clearInterval(urlTimer); urlTimer = null; }
      clearTunnelRespawnTimer();
      pushEvent("down", "cloudflared 退出（自动重启已关闭）" + (reason ? "：" + reason : ""));
      say(ctx, "warn", "[dsh-remote] cloudflared exited, auto-restart off");
      openIncident(ctx, reason, failStreak, "隧道");
      return;
    }
    const delay = respawnDelayMs(failStreak - 1);
    pushEvent("down", `cloudflared 退出，${Math.round(delay / 1000)}s 后自动重拉（连续第 ${failStreak} 次）` + (reason ? "：" + reason : ""));
    openIncident(ctx, reason, failStreak, "隧道");
    armTunnelRespawn(ctx, g, delay);
  });
}

// ---------- 故障事件（incident）----------
// 一次事件 = 从第一次失败到连续健康 INCIDENT_CLOSE_MS。
// 事件内「已断开」「已恢复」各只推一条 → 抖动风暴下最多两条消息（复审 P0-3）。
function openIncident(ctx: AnyCtx, reason: string, streak: number, what: "隧道" | "密码门", kind: "exited" | "no-url" = "exited"): void {
  const r = incidentOnFailure(incident, Date.now());
  incident = r.state;
  ensureIncidentWatchdog(ctx); // 事件要有人收尾：连续健康够久才关闭（闸门复位）
  if (!r.notify) {
    pushEvent("down", "持续故障中：本次不再重复通知（同一事件只推一条）");
    return;
  }
  // 原因不许为空：被 SIGKILL / 系统回收时日志里没有错误行，也得给主人一句人话（复审 A-P2-1）
  const why = reason || (what === "密码门"
    ? "密码门进程退出，日志里没有更多信息（可能被系统回收）"
    : "隧道进程退出，日志里没有更多信息（可能被系统回收）");
  pushEvent("down", `${what}故障：${why}`);
  void sendNotifyWithRetry(ctx, "down", null, {
    reason: why, streak, what: what === "密码门" ? "gate" : "tunnel",
    autoRestart: cfg.autoRestart !== false, kind,
  });
}

// 事件收尾巡检：连续健康够久就关闭事件（闸门复位），若期间地址换过则补推最新地址。
function ensureIncidentWatchdog(ctx: AnyCtx): void {
  // 句柄可能已被别处清掉（stopTunnel 会清 timers 里的定时器）→ 宁可重建，别留陈旧句柄
  if (incidentTimer) { clearInterval(incidentTimer); timers.delete(incidentTimer); incidentTimer = null; }
  const t = setInterval(() => {
    const r = incidentOnHealthy(incident, Date.now());
    if (!r.closed) return;
    incident = r.state;
    failStreak = 0; // 事件关闭：退避重置
    gateFailStreak = 0;
    // 事件已关闭：巡检使命完成，停掉定时器（空闲不空转；下次故障由 openIncident 重建）
    if (incidentTimer) { clearInterval(incidentTimer); timers.delete(incidentTimer); incidentTimer = null; }
    // 期间地址换过（抖动时每次重拉都是新地址）→ 补推一条，保证主人手里的链接是最新的
    if (currentUrl && currentUrl !== lastAnnouncedUrl) {
      lastAnnouncedUrl = currentUrl;
      say(ctx, "info", `[dsh-remote] tunnel changed after incident: ${currentUrl}`);
      pushEvent("changed", currentUrl);
      void sendNotifyWithRetry(ctx, "changed", currentUrl);
    }
  }, INCIDENT_WATCHDOG_MS);
  incidentTimer = t;
  timers.add(t);
}

// 稳定窗口：隧道与密码门都连续存活 STABILITY_MS 才算「已恢复」。
// 抖动场景（起来就死）永远走不到这里 → 不会刷「已恢复」卡片。
function armStabilityTimer(ctx: AnyCtx, g: GenState): void {
  const child = g.tunnel;
  if (!child?.pid) return;
  const pid = child.pid;
  const t = setTimeout(() => {
    timers.delete(t);
    stabilityTimer = null;
    if (!incident.open) return;
    if (!pidAlive(pid)) return; // 那个进程死了：等下一次
    if (g.tunnel !== child) return; // 已经换人了：等下一次
    // 进程已退出但 exit 事件还没派发时，kill(pid,0) 仍返回成功（僵尸窗口）——
    // 用 ChildProcess 自己的状态判断才准（复审 A-P2-2）
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (Date.now() - cloudflaredStartedAt < STABILITY_MS) return; // 同一个进程连续存活不够久
    if (!g.caddy?.pid || !pidAlive(g.caddy.pid)) return; // 密码门还挂着：不算恢复
    const url = currentUrl;
    if (!url) return; // 没有地址就别把「已恢复」记成已推送（复审 C）
    const r = incidentOnRecovery(incident, Date.now());
    incident = r.state;
    if (!r.notify) return; // 节流期内，不重复报恢复
    lastAnnouncedUrl = url;
    say(ctx, "info", `[dsh-remote] tunnel recovered: ${url}`);
    pushEvent("recovered", url);
    void sendNotifyWithRetry(ctx, "recovered", url);
  }, STABILITY_MS);
  stabilityTimer = t;
  timers.add(t);
}

// ---------- 命令式启停（toggle 用；不动 profile = 不触发条目重启） ----------

async function startTunnel(ctx: AnyCtx): Promise<void> {
  if (gen.tunnel?.pid && pidAlive(gen.tunnel.pid) && gen.caddy?.pid && pidAlive(gen.caddy.pid)) return; // 门与隧道都活着才早退（S3-m1）
  stopping = false;
  stopInProgress = false;
  // 组件缺失 = 明确报错引导安装（负责人 2026-12-16 要求：首次配置时一起装好），而不是 spawn ENOENT 的天书
  const missing = (["cloudflared", "caddy"] as const).filter((n) => binaryMissing(n, cfg));
  if (missing.length) throw new Error("组件未安装：" + missing.join("、") + "——在管理页环境检查处「安装缺失组件」一键装好后再启动");
  await reapOrphans(ctx);
  // await 期间宿主可能已经关停：这时再 spawn 出来的子进程没人持有句柄 → 永远不会被回收，
  // 还会占着 4080（复审 B-P0-3）
  if (!hostAlive()) throw new Error("宿主正在关停，未启动隧道");
  lastFailReason = ""; // 新一次手动启动清掉上次失败原因，避免新启动误显成 error
  spawnCaddy(ctx, gen);
  spawnHostWatchdog(ctx, gen); // 宿主崩溃时收掉隧道/密码门（先于隧道拉起：pid 文件是它运行时才读的）
  // Issue #33：先等 Caddy 监听就绪或确认退出，再起 cloudflared 指向门（避免门没起来隧道空转）
  const gateUp = await waitForGateListening({
    checkBusy: portBusy,
    isAlive: () => !!gen.caddy?.pid && pidAlive(gen.caddy.pid) && gen.caddy.exitCode === null && hostAlive(),
    port: GATE_PORT,
    timeoutMs: 4000, // 真实 Caddy 本地监听毫秒级；4s 足够且不拖垮上层超时预算（S3-M1）
  });
  if (!gateUp) {
    // 只收自己这一代尚未就绪的 Caddy，绝不调 stopTunnel 置全局 stopping（否则会压掉 Caddy close 回调的故障通知）
    killChild(gen.caddy);
    gen.caddy = null;
    stopping = false;
    throw new Error(`密码门（caddy）在超时内未能监听 ${GATE_PORT}——已取消隧道拉起，请查看 caddy 日志`);
  }
  if (gen.tunnel?.pid && pidAlive(gen.tunnel.pid)) return; // 修门后隧道原本活着：不重拉第二个隧道
  // 模式分发：quick = 原样；named = 先预检（授权/域名/建隧道/DNS/config）再拉起，
  // 预检失败向上抛——toggle 的 500 会把人话错误带回管理页
  if ((cfg.tunnelMode || "quick") === "named") {
    await spawnNamedCloudflared(ctx, gen, { throwOnError: true });
  } else {
    spawnCloudflared(ctx, gen);
  }
}

function stopTunnel(ctx: AnyCtx): void {
  stopInProgress = true;
  killCfLogin(); // 等授权的 login 进程也一并收掉（隧道没在跑时点停止同样成立）
  clearTunnelRespawnTimer();
  if (urlTimer) { clearInterval(urlTimer); urlTimer = null; }
  if (!gen.tunnel && !gen.caddy) { currentUrl = ""; stopInProgress = false; return; }
  stopping = true;
  if (urlTimer) { clearInterval(urlTimer); urlTimer = null; }
  if (stabilityTimer) { clearTimeout(stabilityTimer); timers.delete(stabilityTimer); stabilityTimer = null; }
  for (const t of timers) clearTimeout(t);
  timers.clear();
  // 巡检器也在 timers 里，被一起清掉了 → 句柄必须置空，
  // 否则 ensureIncidentWatchdog 看到「非空」就不再重建 → 事件永不关闭 → 之后故障全静默（复审 P0-2）
  if (incidentTimer) { clearInterval(incidentTimer); incidentTimer = null; }
  killWatchdog(gen); // 正常停止：看门狗先走，不留进程
  killChild(gen.caddy);
  killChild(gen.tunnel);
  gen.caddy = null; gen.tunnel = null; currentUrl = "";
  // 事件状态一并复位：手动 stop→start 之后若又失败，必须能再推一条「已断开」（复审 P1-2）
  incident = newIncidentState();
  failStreak = 0; gateFailStreak = 0;
  for (const f of ["caddy.pid", "cloudflared.pid", "caddy.owner.json", "cloudflared.owner.json", "url"]) { try { rmSync(join(RUN_DIR, f)); } catch { /* absent */ } }
  stopInProgress = false; // 停止完成后 phase 回 stopped
  pushEvent("down", "远程访问已停止（链接已失效）");
  say(ctx, "info", "[dsh-remote] tunnel + gate stopped by owner");
}

export function renderCaddyfile(): string {
  // Issue #35：API/RPC 路径（/rc-api/*、/api、/api/*）未认证或会话失效一律返回 JSON，绝不 302 HTML 登录页；普通浏览器页面导航才 302 跳 /rc-login。
  // 语义照抄 v0.3.x etc/Caddyfile（:4080 而非 127.0.0.1:4080；Cookie 正则门；Host/Origin 重写；
  // {$VAR} 适配期替换）。新增：/rc-api/* 直达插件 listener（远端须过门，本机 loopback 直过）。
  return `{
	admin off
	auto_https off
	log {
		output file ${JSON.stringify(join(RUN_DIR, "caddy.log"))} {
			roll_size 1MiB
			roll_keep 2
		}
		level WARN
	}
}

:${GATE_PORT} {
	bind 127.0.0.1
	# 访问日志：定位"远程 403"到底有没有到我们的门（没到 = 网络路径被拦）
	log {
		output file ${JSON.stringify(join(RUN_DIR, "access.log"))} {
			roll_size 1MiB
			roll_keep 2
		}
		level INFO
	}
	# rc_session = 签名会话令牌（v1.<exp>.<sig>）：门只做格式匹配，签名与过期在插件侧 /rc-api 校验（审查 #47）
	# rc_session 存在才走门（无 cookie → 登录页）；门内先 forward_auth 到插件做真实校验
	# （签名 + 过期），伪造/过期/重置前令牌一律 401（审查三轮 P1-1：格式匹配 ≠ 授权）。
	@authed header_regexp Cookie rc_session=v1[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+
	@login path /rc-login
	@api path /rc-api/*
	@localapi remote_ip 127.0.0.1

	handle @login {
		reverse_proxy 127.0.0.1:${LOGIN_PORT}
	}

	handle @api {
		# 远端 /rc-api 的授权在插件侧 classify（cf-connecting-ip 存在=远端 → rc_session 校验）；
		# cloudflared→Caddy 的 remote_ip 恒为 127.0.0.1，@localapi 恒先命中——内层不再分支。
		handle @localapi {
			reverse_proxy 127.0.0.1:${LOGIN_PORT}
		}
		handle {
			header Content-Type "application/json; charset=utf-8"
			respond "{\\"error\\":\\"unauthorized\\"}" 401
		}
	}

	handle @authed {
		# 真实会话校验（审查三轮 P1-1）：Caddy 先把原始头（含 Cookie）转发给插件 /rc-auth，
		# verifySession 通过才放行到 DSH；删除 dsh-auth 单独放行路径（重置密码语义，审查三轮 P1-2）。
		forward_auth 127.0.0.1:${LOGIN_PORT} {
			uri /rc-auth
		}
		reverse_proxy ${UPSTREAM} {
			# 过期/无效的 dsh-auth cookie：DSH 回 401/403 → 错误页按原始状态码上抛（Caddy error 语法是 error <message> <status>，切勿写反）
			@fence401 status 401
			handle_response @fence401 {
				error "fence" 401
			}
			@fence403 status 403
			handle_response @fence403 {
				error "fence" 403
			}
			header_up Host ${UPSTREAM_HOST}
			header_up Origin http://${UPSTREAM_HOST}
		}
	}

	# API/RPC 无 Cookie 或 Cookie 格式不符：直接 JSON 401，不进 HTML 登录页（Issue #35）
	@rcRpcNoAuth {
		path /api /api/*
		not header_regexp Cookie rc_session=v1[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+
	}
	handle @rcRpcNoAuth {
		header Content-Type "application/json; charset=utf-8"
		respond "{\\"error\\":\\"unauthorized\\"}" 401
	}

	handle {
		header Location /rc-login
		respond 302
	}

	handle_errors {
		# API/RPC 路径上的 401（会话无效/上游 fence 拦截）/503 等错误一律按原状态码返回机器可读响应，绝不 302
		@errRpc path /rc-api/* /api /api/*
		handle @errRpc {
			header Content-Type "application/json; charset=utf-8"
			respond "{\\"error\\":\\"request_failed\\",\\"status\\":{http.error.status_code}}" {http.error.status_code}
		}
		handle {
			header Location /rc-login
			respond 302
		}
	}
}
`;
}

// ---------- apply ----------

export function apply(ctx: AnyCtx, config: Config = {}) {
  (globalThis as any).__dshRemoteCtx = ctx; // secrets helpers need ctx without threading it everywhere
  // loadSettings 的 I/O 错误（EACCES/EIO）向上抛到这里：插件降级为默认配置并明确上报，不静默清盘（审查三轮 P1-2）
  try {
    cfg = { ...config, ...loadSettings() } as Config;
  } catch (error) {
    cfg = { ...config } as Config;
    say(ctx, "error", "[dsh-remote] settings.json 读取失败，已用默认配置启动：" + (error as Error).message);
  }
  mkdirSync(RUN_DIR, { recursive: true });
  loadEvents(); // 读回历史事件（重启不丢排查线索）

  // 生命周期整体挂 ctx.effect（事实 14）：setup 现在跑，disposer 在 fiber 销毁时跑。
  // dead/isAlive 是本条 fiber 的生命旗标——所有异步路径（boot 的 await 间隙、respawn 定时器、
  // 命令式启停）都必须检查，否则 fiber 销毁后仍会拉起进程（第 1 轮自审 P1-2 的根因）。
  // 管理 listener（登录页 + /rc-api）常驻：不随隧道启停——否则停止后连"启动按钮"都没有。
  ctx.effect(() => {
    materializeCli(ctx); // dsh-web 命令物化（软链；幂等；disposer 不删——见上方设计决策）
    // 本代私有状态：disposer 只收自己这一代，绝不碰新一代（复审 B-P0-1）
    const myGen: GenState = { dead: false, caddy: null, tunnel: null, server: null, watchdog: null };
    const isAlive = () => !myGen.dead;
    const prevGen = gen;
    gen = myGen; // 新一代接管模块级引用
    fiberAlive = isAlive;
    // 上一代还没收干净（重载时序：新 apply 先于旧 disposer 执行）→ 先把它收掉，
    // 否则两代并存：端口冲突 + 互相误杀 + 9091 listener 泄漏（复审 B-P0-1/P0-2）
    if (prevGen && !prevGen.dead) {
      prevGen.dead = true;
      killWatchdog(prevGen);
      killChild(prevGen.caddy);
      killChild(prevGen.tunnel);
      try { prevGen.server?.close(); } catch { /* closed */ }
    }

    const boot = async () => {
      await ensureSecrets(ctx);
      if (!isAlive()) return;
      myGen.server = startLoginServer(ctx);
      // 启动期 entry 重启竞态：上一代 fiber 的 listener 释放有延迟，重试而不是失败
      for (let attempt = 0; ; attempt++) {
        try {
          await new Promise<void>((resolve, reject) => {
            myGen.server!.once("error", reject);
            myGen.server!.listen(LOGIN_PORT, "127.0.0.1", () => resolve());
          });
          break;
        } catch (e) {
          if (attempt >= 5 || !isAlive() || String((e as Error).message).indexOf("EADDRINUSE") < 0) throw e;
          say(ctx, "warn", "[dsh-remote] 9091 暂被上一代 fiber 占用，500ms 后重试");
          await new Promise((r) => setTimeout(r, 500));
        }
      }
      if (!isAlive()) { try { myGen.server!.close(); } catch { /* not listening */ } myGen.server = null; return; }
      say(ctx, "info", `[dsh-remote] login/api listening on 127.0.0.1:${LOGIN_PORT}`);
      // 跟随启动模式：每次宿主启动自动拉起隧道（URL 捕获后会经飞书推送 started 通知）；
      // 手动模式：隧道保持停止，等用户在管理面点「启动」。
      if (cfg.autoStart !== true) return; // idle：管理面在，隧道不在
      // Issue #33：autoStart 与手动 toggle 共享串行队列；且启动验证通过后才把 enabled=true 落盘。
      await withLifecycleLock(async () => {
        if (!isAlive()) return;
        await reapOrphans(ctx);
        if (!isAlive()) return;
        stopping = false; // 新一代不是「手动停止」状态：退出回调要能重拉、要能通知（复审 B-P2-3）
        spawnCaddy(ctx, myGen);
        spawnHostWatchdog(ctx, myGen); // 宿主崩溃时由看门狗收掉隧道/密码门（不占进程）
        const gateUp = await waitForGateListening({
          checkBusy: portBusy,
          isAlive: () => !myGen.dead && !!myGen.caddy?.pid && pidAlive(myGen.caddy.pid) && myGen.caddy.exitCode === null,
          port: GATE_PORT,
          timeoutMs: 6000,
        });
        if (!gateUp || !isAlive()) {
          // 不调 stopTunnel 不设全局 stopping：Caddy 若已崩溃退出，其自身 close 回调负责推 1 条「已断开」与退避重拉；
          // 本分支只确保「门未就绪绝不拉起 cloudflared」。若后来手动点启动，startTunnel 会重新走完整就绪链。
          if (!isAlive()) return;
          killChild(myGen.caddy);
          myGen.caddy = null;
          pushEvent("down", "开机拉起：密码门（caddy）未在超时内监听就绪，未拉起 cloudflared");
          return;
        }
        // 模式分发（与 startTunnel 同构）：named 预检失败只留事件与页面横幅——
        // 授权是主人的一次性主动动作，开机循环推飞书只会变成噪音
        if ((cfg.tunnelMode || "quick") === "named") {
          await spawnNamedCloudflared(ctx, myGen, { boot: true, surface: false });
        } else {
          spawnCloudflared(ctx, myGen, { boot: true }); // DSH 本体启动：首推「DSH 已启动」（蓝）
        }
        if (myGen.tunnel?.pid && pidAlive(myGen.tunnel.pid)) {
          cfg = { ...cfg, enabled: true } as Config; // autoStart 实际拉起成功才同步 enabled（审查 #48 / Issue #33）
          saveSettings();
        } else {
          pushEvent("down", "开机拉起隧道进程未存活——保留 enabled=false 如实反映未运行");
        }
      });
    };
    boot().catch((e) => {
      say(ctx, "error", "[dsh-remote] 启动失败：" + (e as Error).message);
      pushEvent("down", "启动失败：" + (e as Error).message);
    });

    return () => { // disposer —— 只收本代
      myGen.dead = true;
      if (fiberAlive === isAlive) fiberAlive = null; // 只清自己的旗标，别把新一代的置空
      // DSH 停止的兜底通知：CLI 停机已发过（shutdownNotified）则跳过；
      // Ctrl-C / launchctl bootout 走到这里。**只在 remote 真的在跑时发**——
      // 插件重载（patchReload）/条目停用也会跑 disposer，但 DSH 本体活着，发灰卡是假消息（复审 P1-1）；
      // remote 从未开启时也无所谓「关闭」（复审 P2-5）。
      const wasRunning = !!(myGen.tunnel?.pid || myGen.caddy?.pid);
      if (!shutdownNotified && wasRunning) {
        // 尽力发一条：直连短时限（复审 P2-3，不在退出路径挂满 10s）；发不出就算了，不抛错。
        void sendNotify(ctx, "dshStopped", null, undefined, false, SHUTDOWN_NOTIFY_TIMEOUT_MS).catch(() => {});
      }
      shutdownNotified = false; // 新一代（HMR / 重启）重新武装
      if (urlTimer) { clearInterval(urlTimer); urlTimer = null; }
      clearTunnelRespawnTimer();
      if (stabilityTimer) { clearTimeout(stabilityTimer); timers.delete(stabilityTimer); stabilityTimer = null; }
      for (const t of timers) clearTimeout(t);
      timers.clear();
      // SIGTERM → SIGKILL 兜底：宿主退出后不留占端口的孤儿（事故 2026-11-28）
      killWatchdog(myGen); // 优雅退出不需要看门狗了（它只服务「宿主暴毙」场景）
      killCfLogin(); // 等授权的 login 进程不留孤儿
      killChild(myGen.caddy);
      killChild(myGen.tunnel);
      try { myGen.server?.close(); } catch { /* closed */ }
      myGen.caddy = null; myGen.tunnel = null; myGen.server = null;
      if (gen === myGen) { gen.caddy = null; gen.tunnel = null; gen.server = null; currentUrl = ""; }
      if (incidentTimer) { clearInterval(incidentTimer); timers.delete(incidentTimer); incidentTimer = null; }
      incident = newIncidentState();
      failStreak = 0; gateFailStreak = 0;
      for (const f of ["caddy.pid", "cloudflared.pid", "caddy.owner.json", "cloudflared.owner.json", "url"]) { try { rmSync(join(RUN_DIR, f)); } catch { /* absent */ } }
      say(ctx, "info", "[dsh-remote] tunnel + gate + login server stopped, state cleaned");
    };
  });
}
