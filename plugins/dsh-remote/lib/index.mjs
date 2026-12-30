import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import { chmodSync, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
// src/index.ts
const RUN_DIR = join(homedir(), ".remote-control", "run-plugin");
const UPSTREAM_HOST = "127.0.0.1:3080";
const UPSTREAM = "http://127.0.0.1:3080";
const GATE_PORT = 4080;
const TUNNEL_ENTRY = `http://127.0.0.1:${GATE_PORT}`;
const LOGIN_PORT = 9091;
const URL_TIMEOUT_MS = 45e3;
const RESPAWN_DELAY_MS = 5e3;
const RESPAWN_MAX_DELAY_MS = 6e4;
const DOWN_NOTIFY_INTERVAL_MS = 6e5;
const SHUTDOWN_NOTIFY_TIMEOUT_MS = 3500;
const URL_POLL_MS = 2e3;
const STABILITY_MS = 3e4;
const INCIDENT_CLOSE_MS = 6e5;
const INCIDENT_WATCHDOG_MS = 15e3;
const UPSTREAM_CHECK_TTL_MS = 1500;
const LOGIN_LOCK_MS = 3e5;
const LOGIN_MAX_FAILS = 5;
const REVEAL_FREQ_MS = 6e4;
const BODY_LIMIT = 65536;
const FETCH_TIMEOUT_MS = 1e4;
const LOCAL_HOSTS = /* @__PURE__ */ new Set([
	`127.0.0.1:${LOGIN_PORT}`,
	`localhost:${LOGIN_PORT}`,
	`[::1]:${LOGIN_PORT}`,
	`127.0.0.1:${GATE_PORT}`,
	`localhost:${GATE_PORT}`,
	`[::1]:${GATE_PORT}`
]);
const CORS_ORIGINS = /* @__PURE__ */ new Set([
	"http://127.0.0.1:3080",
	"http://localhost:3080",
	"http://[::1]:3080"
]);
const FEISHU_BASE = "https://open.feishu.cn";
const PASSWORD_REF = credentialRef("DSH_REMOTE_PASSWORD");
const SESSION_REF = credentialRef("DSH_REMOTE_SESSION_SECRET");
const WEBHOOK_REF = credentialRef("DSH_REMOTE_WEBHOOK_URL");
const APP_SECRET_REF = credentialRef("DSH_REMOTE_APP_SECRET");
/**
* 把飞书发消息错误转成「可执行下一步」的可读说明，同时原样保留 code / msg / log_id 供排查（Issue #40）。
* - 已知错误给精确建议：99992361=跨应用 open_id 混用；230002=机器人不在目标群；
*   230013=用户不可达（可用范围/权限停用/离职停用等）；230018=发言受限（群限制/禁言/被移出等多种可能，不武断归因单一原因）。
* - 未知错误码不翻译硬猜，只保留原始 code/msg/log_id。
*/
function explainFeishuError(code, message = "", logId = "") {
	const hints = {
		"99992361": "open_id 不属于当前通知应用（notifyAppId），请用同一应用重新获取 open_id",
		"230002": "通知机器人不在目标群，请先把机器人加入该群",
		"230018": "机器人发言受限：可能群设置限制发言、机器人被禁言或已被移出群，请检查群成员与发言设置",
		"230013": "目标用户不可达：可能不在当前应用可用范围内、相关权限已停用或用户已离职/停用，请检查应用可用范围与用户状态"
	};
	const raw = String(message || "unknown");
	const hint = hints[String(code)];
	const base = "发送失败 code " + String(code) + "：" + raw;
	const withHint = hint ? base + "（建议：" + hint + "）" : base;
	return logId ? withHint + "（log_id: " + logId + "）" : withHint;
}
/** 飞书 log_id 优先读官方嵌套结构 error.log_id，兼容顶层 log_id 兜底（review 修正点 1）。 */
function extractFeishuLogId(payload) {
	const p = payload && typeof payload === "object" ? payload : {};
	const inner = p.error && typeof p.error === "object" ? p.error : {};
	return String(inner.log_id || p.log_id || "");
}
/**
* 校验发消息接口返回体：code===0 正常返回；非 0 抛带 permanent 标记的可读错误。
* 权限/参数/接收者路由类错误是永久错误，上层不得再空转 4 次重试拖 30 秒。
*/
function assertFeishuSendOk(sendJson) {
	const j = sendJson && typeof sendJson === "object" ? sendJson : {};
	const code = Number(j.code ?? -1);
	if (code === 0) return;
	const msg = String(j.msg || "unknown");
	const logId = extractFeishuLogId(j);
	const permanent = code === 99991672 || code === 99991661 || code === 99992361 || code === 230002 || code === 230013 || code === 230018 || /scope|权限|permission|not found|invalid receive_id/i.test(msg);
	const suffix = !permanent ? "（若为权限问题，请确认应用已开通 im:message 发消息权限；凭据有效不代表接收人可达）" : "";
	const err = new Error(explainFeishuError(code, msg, logId) + suffix);
	err.permanent = permanent;
	err.feishuCode = code;
	if (logId) err.logId = logId;
	throw err;
}
/**
* 按「当前通知通道」严格解析唯一接收者（Issue #38，纯函数，所有自动事件与手动测试通知共用）：
* - group：有 notifyChatId 才走应用身份发群；没有 chatId 时只看 webhook，绝不回退到私聊 openId；
* - dm：只用 notifyOpenId（ou_ → open_id，on_ → union_id），绝不再因为残留 notifyChatId 把私聊通知发进旧群！
*/
function resolveNotifyTarget(input) {
	const channel = input.channel || "off";
	if (channel === "off") return {
		kind: "error",
		error: "通知未开启"
	};
	if (channel === "group") {
		const cid = String(input.notifyChatId || "").trim();
		if (cid) return {
			kind: "app",
			receiveId: cid,
			receiveIdType: "chat_id"
		};
		if (input.hasWebhook) return { kind: "webhook" };
		return {
			kind: "error",
			error: "群聊未配置：点「拉取群列表」选群（走应用），或填群机器人 webhook 地址"
		};
	}
	if (channel === "dm") {
		const oid = String(input.notifyOpenId || "").trim();
		if (!oid) return {
			kind: "error",
			error: "私聊需要 open_id（开放平台消息日志里可查）——不会回退使用群里残留的 chat_id"
		};
		return {
			kind: "app",
			receiveId: oid,
			receiveIdType: oid.startsWith("on_") ? "union_id" : "open_id"
		};
	}
	return {
		kind: "error",
		error: "未知通知通道：" + String(channel)
	};
}
const inject = ["credentials"];
const Config = z.object({
	enabled: z.boolean().default(false).describe("启用远程访问（关闭即回收隧道；开启产生新的临时链接）"),
	autoStart: z.boolean().default(false).describe("跟随 DSH 启动：每次宿主启动时自动拉起隧道并经飞书推送新链接（关闭则只能手动启动）"),
	cloudflaredPath: z.string().default("").describe("cloudflared 路径（留空自动探测）"),
	caddyPath: z.string().default("").describe("caddy 路径（留空自动探测）"),
	notifyChannel: z.preprocess((v) => v === "webhook" || v === "app" ? "group" : v, z.enum([
		"off",
		"group",
		"dm"
	]).default("off")).describe("飞书通知：群聊或私聊"),
	notifyAppId: z.string().default("").describe("飞书 App ID（app 通道）"),
	notifyOpenId: z.string().default("").describe("私聊通知接收者 open_id（群通知不需要，页面可拉群列表自动选）"),
	notifyChatId: z.string().default("").describe("群通知 chat_id（页面「拉取群列表」自动填）"),
	notifyChatName: z.string().default("").describe("群通知显示名（随 chat_id 保存）"),
	autoRestart: z.boolean().default(true).describe("隧道进程意外退出时自动重拉（默认开）"),
	tunnelMode: z.enum(["quick", "named"]).default("quick").describe("隧道模式：quick=临时隧道（免账号，地址随重启变化）；named=固定域名（自有域名恒定地址，需 Cloudflare 授权）"),
	tunnelHostname: z.string().default("").describe("固定隧道的接入域名（如 pc.example.com，需已托管在 Cloudflare；quick 模式留空）"),
	tunnelName: z.string().default("dsh-remote").describe("Cloudflare 命名隧道的隧道名（named 模式用，同名隧道不存在时自动创建）"),
	sessionDays: z.number().int().min(1).max(30).default(7).describe("远程会话有效天数（1-30，不可永久）"),
	alias: z.string().max(64).default("").describe("机器别名：飞书推送卡片与登录页显示的简称（留空只显示主机名 · IP）")
});
function cliBinPath() {
	return fileURLToPath(new URL("../bin/dsh-web.mjs", import.meta.url));
}
const DSH_BIN_DIR = join(homedir(), ".dsh", "bin");
const CLI_LINK = join(DSH_BIN_DIR, "dsh-web");
const NPM_BIN = join(homedir(), ".npm-global", "bin", "dsh-web");
const LEGACY_GATEWAY_BIN_DIR = join(homedir(), ".remote-control", "app", "bin");
function ensureLink(ctx, linkPath, target, ownStaleMarker = "", legacyTakeoverMarker = "") {
	let st = null;
	try {
		st = lstatSync(linkPath);
	} catch {}
	if (!st) {
		symlinkSync(target, linkPath);
		return "created";
	}
	if (st.isSymbolicLink() && readlinkSync(linkPath) === target) return "ok";
	if (ownStaleMarker && st.isSymbolicLink()) {
		let stale = "";
		try {
			stale = String(readlinkSync(linkPath));
		} catch {
			stale = "";
		}
		if (stale.includes(ownStaleMarker)) {
			let sr = stale, tr = target;
			try {
				sr = realpathSync(stale);
			} catch {}
			try {
				tr = realpathSync(target);
			} catch {}
			const dangling = !existsSync(stale);
			if (dangling || sr !== tr) {
				unlinkSync(linkPath);
				symlinkSync(target, linkPath);
				say(ctx, "info", dangling ? `[dsh-remote] 接管旧安装残留的悬空链 ${linkPath}（原指向 ${stale}）` : `[dsh-remote] 更新插件命令链接到新版本目标 ${linkPath}（原指向 ${stale}）`);
				return "created";
			}
		}
	}
	if (legacyTakeoverMarker && st.isSymbolicLink()) {
		let legacy = "";
		try {
			legacy = String(readlinkSync(linkPath));
		} catch {
			legacy = "";
		}
		if (legacy.includes(legacyTakeoverMarker)) {
			unlinkSync(linkPath);
			symlinkSync(target, linkPath);
			say(ctx, "info", "[dsh-remote] 升级退役网关的遗留命令链接 " + linkPath + "（原指向 " + legacy + "）——旧独立网关已退役");
			return "created";
		}
	}
	let curDesc = "";
	try {
		curDesc = String(readlinkSync(linkPath));
	} catch {
		curDesc = "（非软链）";
	}
	say(ctx, "warn", `[dsh-remote] ${linkPath} 已存在且不指向本插件（${curDesc}）——不动用户文件，跳过`);
	return "blocked";
}
function materializeCli(ctx) {
	try {
		const bin = cliBinPath();
		if (!existsSync(bin)) {
			say(ctx, "warn", `[dsh-remote] CLI 缺失，跳过物化：${bin}`);
			return;
		}
		chmodSync(bin, 493);
		mkdirSync(DSH_BIN_DIR, { recursive: true });
		if (ensureLink(ctx, CLI_LINK, bin, "@oh-summy/dsh-remote") === "blocked") return;
		try {
			mkdirSync(dirname(NPM_BIN), { recursive: true });
		} catch {}
		const npmLink = ensureLink(ctx, NPM_BIN, CLI_LINK, "", LEGACY_GATEWAY_BIN_DIR);
		if (npmLink === "ok" || npmLink === "created") say(ctx, "info", "[dsh-remote] 命令已就绪：dsh-web（dsh-web help 看全部命令）");
	} catch (e) {
		say(ctx, "warn", "[dsh-remote] dsh-web 命令物化失败：" + e.message);
	}
}
function say(ctx, method, msg) {
	const logger = ctx.logger;
	if (logger && typeof logger[method] === "function") logger[method](msg);
	else if (method === "info") console.log(msg);
	else console.error(msg);
}
function pidAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
function findBinary(config, name) {
	const candidates = [name === "cloudflared" ? config.cloudflaredPath : config.caddyPath, join(homedir(), ".remote-control", "bin", name)];
	for (const p of candidates) if (p && existsSync(p)) return p;
	return name;
}
const CF_RELEASE_BASE = "https://github.com/cloudflare/cloudflared/releases/latest/download";
const DEPS_BIN_DIR = join(homedir(), ".remote-control", "bin");
const DEPS_SIZE_LIMIT = 314572800;
function cloudflaredAsset(platform, arch) {
	const a = arch === "arm64" ? "arm64" : arch === "x64" ? "amd64" : "";
	if (!a) return null;
	if (platform === "darwin") return {
		url: `${CF_RELEASE_BASE}/cloudflared-darwin-${a}.tgz`,
		extract: "tgz"
	};
	if (platform === "linux") return {
		url: `${CF_RELEASE_BASE}/cloudflared-linux-${a}`,
		extract: "raw"
	};
	return null;
}
function caddyDownloadUrl(platform, arch) {
	const a = arch === "arm64" ? "arm64" : arch === "x64" ? "amd64" : "";
	if (!a) return null;
	if (platform === "darwin" || platform === "linux") return `https://caddyserver.com/api/download?os=${platform}&arch=${a}`;
	return null;
}
function binaryMissing(name, config) {
	const p = findBinary(config, name);
	if (p !== name && existsSync(p)) return false;
	const w = spawnSync("which", [name], {
		encoding: "utf8",
		timeout: 5e3
	});
	return !(w.status === 0 && (w.stdout || "").trim());
}
function downloadBuffer(urlStr, timeoutMs = 3e5, redirects = 0) {
	return new Promise((resolve, reject) => {
		if (redirects > 5) {
			reject(/* @__PURE__ */ new Error("重定向过多：" + urlStr.slice(0, 80)));
			return;
		}
		let u;
		try {
			u = new URL(urlStr);
		} catch {
			reject(/* @__PURE__ */ new Error("非法下载地址：" + urlStr.slice(0, 80)));
			return;
		}
		const req = (u.protocol === "https:" ? https : http).get({
			hostname: u.hostname.replace(/^\[|\]$/g, ""),
			port: u.port || (u.protocol === "https:" ? 443 : 80),
			path: u.pathname + u.search,
			headers: { "User-Agent": "dsh-remote-deps" },
			agent: false
		}, (res) => {
			const status = res.statusCode || 0;
			if (status >= 300 && status < 400 && res.headers.location) {
				res.resume();
				downloadBuffer(new URL(res.headers.location, u).toString(), timeoutMs, redirects + 1).then(resolve, reject);
				return;
			}
			if (status !== 200) {
				res.resume();
				reject(/* @__PURE__ */ new Error("下载失败 HTTP " + status + "：" + urlStr.slice(0, 90)));
				return;
			}
			const chunks = [];
			let size = 0;
			const timer = setTimeout(() => req.destroy(/* @__PURE__ */ new Error("下载超时（" + Math.round(timeoutMs / 1e3) + "s）")), timeoutMs);
			res.on("data", (c) => {
				chunks.push(c);
				size += c.length;
				if (size > DEPS_SIZE_LIMIT) req.destroy(/* @__PURE__ */ new Error("下载体积异常（>300MB）"));
			});
			res.on("end", () => {
				clearTimeout(timer);
				resolve(Buffer.concat(chunks));
			});
			res.on("error", (e) => {
				clearTimeout(timer);
				reject(e);
			});
		});
		req.on("error", (e) => reject(e));
	});
}
let depsInstallState = {
	running: false,
	targets: [],
	startedAt: 0,
	log: [],
	error: ""
};
async function installOneBinary(name) {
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
			const r = spawnSync("tar", [
				"-xzf",
				tgz,
				"-C",
				stage
			], {
				encoding: "utf8",
				timeout: 6e4
			});
			if (r.status !== 0) throw new Error("解压失败（tar）：" + (r.stderr || r.stdout || "").slice(0, 120));
			const extracted = join(stage, name);
			if (!existsSync(extracted)) throw new Error("压缩包内未找到 " + name);
			renameSync(extracted, tmp);
		} finally {
			try {
				rmSync(tgz, { force: true });
			} catch {}
			try {
				rmSync(stage, {
					recursive: true,
					force: true
				});
			} catch {}
		}
	} else writeFileSync(tmp, buf);
	chmodSync(tmp, 493);
	const v = spawnSync(tmp, ["--version"], {
		encoding: "utf8",
		timeout: 15e3
	});
	if (v.status !== 0) {
		try {
			rmSync(tmp, { force: true });
		} catch {}
		throw new Error(name + " 安装后自检失败（--version 异常）：" + (v.stderr || v.stdout || "").slice(0, 120));
	}
	renameSync(tmp, dest);
	depsInstallState.log.push(`[${name}] 安装完成：` + String(v.stdout || "").trim().slice(0, 60));
}
async function runDepsInstall(ctx, targets) {
	depsInstallState = {
		running: true,
		targets: [...targets],
		startedAt: Date.now(),
		log: [],
		error: ""
	};
	(async () => {
		try {
			for (const t of targets) await installOneBinary(t);
			pushEvent("init", "组件安装完成：" + targets.join("、") + "（用时 " + Math.round((Date.now() - depsInstallState.startedAt) / 1e3) + "s）");
		} catch (e) {
			depsInstallState.error = e.message;
			pushEvent("down", "组件安装失败：" + depsInstallState.error);
		}
		depsInstallState.running = false;
	})();
}
function hex(bytes) {
	return crypto.randomBytes(bytes).toString("hex");
}
function timingSafeEq(a, b) {
	const ab = Buffer.from(a), bb = Buffer.from(b);
	return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
function htmlEsc(s) {
	return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
async function readBody(req, limit = BODY_LIMIT) {
	let body = "";
	for await (const chunk of req) {
		body += chunk;
		if (body.length > limit) throw new Error("body too large");
	}
	return body;
}
const events = [];
function loadEvents() {
	try {
		const prev = JSON.parse(readFileSync(join(RUN_DIR, "events.json"), "utf8"));
		if (!Array.isArray(prev)) return;
		for (const e of prev.slice(0, 20)) if (e && typeof e.time === "string" && typeof e.detail === "string") events.push({
			time: e.time,
			type: String(e.type || ""),
			detail: e.detail
		});
	} catch {}
}
function pushEvent(type, detail) {
	events.unshift({
		time: (/* @__PURE__ */ new Date()).toISOString().replace("T", " ").slice(0, 19),
		type,
		detail
	});
	if (events.length > 20) events.pop();
	try {
		const tmp = join(RUN_DIR, "events.json.tmp");
		writeFileSync(tmp, JSON.stringify(events, null, 2));
		renameSync(tmp, join(RUN_DIR, "events.json"));
	} catch {}
}
let cfg = {};
let currentUrl = "";
let lastAnnouncedUrl = "";
let sessionSecret = "";
let toggleBusy = false;
let stopInProgress = false;
let lifecycleChain = Promise.resolve();
function withLifecycleLock(fn) {
	const next = lifecycleChain.then(fn, fn);
	lifecycleChain = next.then(() => void 0, () => void 0);
	return next;
}
let cfLoginChild = null;
let cfLoginUrl = "";
function signSession(exp, secret) {
	const payload = Buffer.from(String(exp)).toString("base64url");
	return `v1.${payload}.${crypto.createHmac("sha256", secret).update(payload).digest("base64url")}`;
}
function verifySession(token, secret, now = Date.now()) {
	const m = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token);
	if (!m) return false;
	const sig = crypto.createHmac("sha256", secret).update(m[1]).digest("base64url");
	if (!timingSafeEq(m[2], sig)) return false;
	const exp = Number(Buffer.from(m[1], "base64url").toString("utf8"));
	return Number.isFinite(exp) && exp > now;
}
let dshSessionSecret = "";
let password = "";
let gen = {
	dead: false,
	caddy: null,
	tunnel: null,
	server: null,
	watchdog: null
};
let urlTimer = null;
let tunnelRespawnTimer = null;
let stopping = false;
let fiberAlive = null;
const timers = /* @__PURE__ */ new Set();
const failCounts = /* @__PURE__ */ new Map();
const revealAt = /* @__PURE__ */ new Map();
let failStreak = 0;
let stabilityTimer = null;
let gateFailStreak = 0;
let caddyStartedAt = 0;
let cloudflaredStartedAt = 0;
let lastFailReason = "";
let lastNotifyError = "";
let incident = newIncidentState();
let shutdownNotified = false;
let incidentTimer = null;
let upstreamReady = true;
let upstreamCheckedAt = 0;
function notifyText() {
	return password;
}
const MARKET_URL = "https://github.com/oh-summy/dsh-nano-market";
function primaryLanIp() {
	for (const list of Object.values(networkInterfaces())) for (const net of list ?? []) if (net.family === "IPv4" && !net.internal) return net.address;
	return "";
}
const MACHINE_HOST = hostname();
const MACHINE_IP = primaryLanIp();
function applyCapturedUrl(url, lastAnnouncedUrl) {
	const announce = url !== lastAnnouncedUrl;
	return {
		currentUrl: url,
		changed: lastAnnouncedUrl !== "" && announce,
		announce
	};
}
const RESERVED_TUNNEL_HOSTS = /* @__PURE__ */ new Set([
	"api",
	"www",
	"blog",
	"docs",
	"help"
]);
function isTunnelLabel(label) {
	const l = String(label || "").toLowerCase();
	if (!l) return false;
	if (RESERVED_TUNNEL_HOSTS.has(l)) return false;
	if (l.startsWith("api")) return false;
	return l.includes("-") || /\d/.test(l);
}
function extractTunnelUrl(logText) {
	for (const line of String(logText || "").split("\n")) {
		const m = /https:\/\/([a-z0-9-]+)\.trycloudflare\.com/i.exec(line);
		if (!m) continue;
		if (!isTunnelLabel(m[1])) continue;
		return "https://" + m[1].toLowerCase() + ".trycloudflare.com";
	}
	return "";
}
function cfCertPath() {
	return join(homedir(), ".cloudflared", "cert.pem");
}
function namedConfigFile() {
	return join(RUN_DIR, "cloudflared-named.yml");
}
function isValidHostname(input) {
	const s = String(input || "").trim().toLowerCase();
	if (!s || s.length > 253) return false;
	const labels = s.split(".");
	if (labels.length < 2) return false;
	return labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
}
function sanitizeTunnelName(input) {
	return String(input || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
}
function parseTunnelList(stdout) {
	try {
		const j = JSON.parse(String(stdout || "[]"));
		if (!Array.isArray(j)) return [];
		return j.filter((x) => x && typeof x.id === "string" && typeof x.name === "string").map((x) => ({
			id: x.id,
			name: x.name
		}));
	} catch {
		return [];
	}
}
function extractLoginUrl(logText) {
	const m = /https:\/\/dash\.cloudflare\.com\/argotunnel\?[^\s"']+/i.exec(String(logText || ""));
	return m ? m[0] : "";
}
function logHasRegisteredConnection(logText) {
	return /Registered tunnel connection/i.test(String(logText || ""));
}
function renderNamedConfig(tunnelId, credentialsFile, tunnelHostname) {
	return `tunnel: ${tunnelId}
credentials-file: ${credentialsFile}
ingress:
  - hostname: ${tunnelHostname}
    service: http://127.0.0.1:${GATE_PORT}
  - service: http_status:404
`;
}
function namedTunnelArgs(configPath, tunnelName) {
	return [
		"tunnel",
		"--config",
		configPath,
		"--no-autoupdate",
		"--protocol",
		"http2",
		"run",
		tunnelName
	];
}
function describeTunnelFailure(logText) {
	try {
		const text = String(logText || "");
		const m = /failed to request quick Tunnel:?\s*([^\n]*)/i.exec(text) || /\b(?:ERR|FATAL|ERROR)\b[:\s]+([^\n]*)/i.exec(text) || /\berror:\s*([^\n]*)/i.exec(text);
		const raw = String(m && m[1] || "").trim().replace(/["']+$/, "");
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
		return "";
	}
}
function respawnDelayMs(attempt) {
	const n = Math.max(0, Math.floor(Number(attempt) || 0));
	return Math.min(RESPAWN_DELAY_MS * Math.pow(2, n), RESPAWN_MAX_DELAY_MS);
}
function newIncidentState() {
	return {
		open: false,
		lastFailureAt: 0,
		lastDownAt: 0,
		lastRecoveredAt: 0,
		lastWasRecovered: false
	};
}
function incidentOnFailure(s, now, intervalMs = DOWN_NOTIFY_INTERVAL_MS) {
	if (!s.open) return {
		state: {
			open: true,
			lastFailureAt: now,
			lastDownAt: now,
			lastRecoveredAt: s.lastRecoveredAt,
			lastWasRecovered: false
		},
		notify: true
	};
	const notify = s.lastWasRecovered || now - s.lastDownAt >= intervalMs;
	return {
		state: {
			...s,
			lastFailureAt: now,
			lastDownAt: notify ? now : s.lastDownAt,
			lastWasRecovered: false
		},
		notify
	};
}
function incidentOnRecovery(s, now, intervalMs = DOWN_NOTIFY_INTERVAL_MS) {
	const notify = s.open && now - s.lastRecoveredAt >= intervalMs;
	return {
		state: {
			...s,
			lastRecoveredAt: notify ? now : s.lastRecoveredAt,
			lastWasRecovered: notify
		},
		notify
	};
}
function incidentOnHealthy(s, now, closeMs = INCIDENT_CLOSE_MS) {
	if (!s.open) return {
		state: s,
		closed: false
	};
	if (now - s.lastFailureAt < closeMs) return {
		state: s,
		closed: false
	};
	return {
		state: {
			...newIncidentState(),
			lastDownAt: s.lastDownAt,
			lastRecoveredAt: s.lastRecoveredAt
		},
		closed: true
	};
}
/** 精确形状匹配单个进程的 argv token 数组（同时供 ps 扫描与 pid 文件身份复核使用，Issue #33/#92）。 */
function matchesOwnedKind(kind, argvTokens, opts) {
	if (!Array.isArray(argvTokens) || argvTokens.length === 0) return false;
	if (((argvTokens[0] || "").split("/").pop() || "") !== kind) return false;
	const argv = argvTokens;
	if (kind === "caddy") {
		const i = argv.indexOf("--config");
		return argv[1] === "run" && i >= 0 && argv[i + 1] === opts.caddyConfigPath;
	}
	const args = argv.slice(1);
	if (opts.tunnelConfigPath && opts.tunnelName) {
		const expectNamed = namedTunnelArgs(opts.tunnelConfigPath, opts.tunnelName);
		if (args.length === expectNamed.length && args.every((a, i) => a === expectNamed[i])) return true;
	}
	const expect = [
		"tunnel",
		"--url",
		opts.tunnelEntry,
		"--no-autoupdate",
		"--protocol",
		"http2"
	];
	return args.length === expect.length && args.every((a, i) => a === expect[i]);
}
function findOwnedPids(psOutput, opts) {
	const found = [];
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
/** 解析 /proc/<pid>/stat：以最后一个 ")" 分隔 comm（comm 里可能有空格和括号），取 state 与 starttime（第 22 字段）。 */
function parseProcStat(text) {
	const s = String(text || "");
	const closeParen = s.lastIndexOf(")");
	if (closeParen < 0) return null;
	const rest = s.slice(closeParen + 1).trim().split(/\s+/);
	if (rest.length < 20) return null;
	const state = rest[0] || "";
	const starttime = rest[19] || "";
	if (!state || !starttime) return null;
	return {
		state,
		starttime
	};
}
/** 解析 pid 文件或 .owner.json：兼容旧版纯数字文本与新版 JSON 对象，非法返回 null。 */
function parsePidRecord(text) {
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
			...typeof o.executable === "string" ? { executable: o.executable } : {},
			...Array.isArray(o.args) ? { args: o.args.map(String) } : {},
			...typeof o.startToken === "string" ? { startToken: o.startToken } : {},
			...typeof o.generation === "number" ? { generation: o.generation } : {}
		};
	} catch {
		return null;
	}
}
/** 纯函数复核 pid 文件候选身份（Issue #33）：必须精确 argv 形状匹配；若有 owner 记录 startToken 或当前 startToken 可得则必须一致；startToken 不符绝不杀。 */
function verifyCandidateIdentity(input) {
	const { kind, recordPid, currentPid, recordStartToken, currentStartToken, currentArgv, opts } = input;
	if (!recordPid || recordPid !== currentPid || currentPid === process.pid) return false;
	if (recordStartToken && currentStartToken && recordStartToken !== currentStartToken) return false;
	if (!currentArgv || !matchesOwnedKind(kind, currentArgv, opts)) return false;
	if (kind === "cloudflared" && !(recordStartToken && currentStartToken) && input.hasOwnedLogFd !== true) return false;
	if (kind === "caddy" && input.pidCwdMatches === false) return false;
	return true;
}
function readProcStatInfo(pid) {
	try {
		return parseProcStat(readFileSync(`/proc/${pid}/stat`, "utf8"));
	} catch {
		return null;
	}
}
function procStartTokenOf(pid) {
	const st = readProcStatInfo(pid);
	if (!st || st.state === "Z") return "";
	return st.starttime;
}
/** 读取精确 argv 数组：Linux 优先 /proc/<pid>/cmdline（NUL 分隔，不靠 ps），macOS/其它用 ps -o args=。读不到返回 null。 */
function procArgvTokens(pid) {
	try {
		const arr = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
		if (arr.length) return arr;
	} catch {}
	try {
		const r = spawnSync("ps", [
			"-p",
			String(pid),
			"-o",
			"args="
		], { encoding: "utf8" });
		if (r.error || r.status !== 0) return null;
		const t = String(r.stdout || "").trim();
		if (!t) return null;
		return t.split(/\s+/);
	} catch {
		return null;
	}
}
/** 无 ps 环境下枚举 /proc 全部进程的 pid+argv，拼成 findOwnedPids 兼容的文本。 */
function procfsProcessTable() {
	const lines = [];
	try {
		for (const ent of readdirSync("/proc")) {
			if (!/^\d+$/.test(ent)) continue;
			const pid = Number(ent);
			if (pid === process.pid) continue;
			try {
				const arr = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
				if (arr.length) lines.push(`${pid} ${arr.join(" ")}`);
			} catch {}
		}
	} catch {}
	return lines.join("\n");
}
/** 强归属证据：子进程 stdout/stderr 的 fd 指向本插件的 cloudflared.log（本插件 spawn 时就是这样重定向的）。 */
function realpathOrSelf(p) {
	try {
		return realpathSync(p);
	} catch {
		return p;
	}
}
function hasOwnedLogFd(pid, logName = "cloudflared.log") {
	const wantRaw = join(RUN_DIR, logName);
	const want = realpathOrSelf(wantRaw);
	let readableFds = 0;
	for (const fd of ["1", "2"]) try {
		const target = readlinkSync(`/proc/${pid}/fd/${fd}`);
		readableFds++;
		if (target === wantRaw || realpathOrSelf(target) === want) return true;
	} catch {}
	if (readableFds > 0) return false;
	try {
		const r = spawnSync("lsof", [
			"-p",
			String(pid),
			"-Fn"
		], { encoding: "utf8" });
		if (r.error || r.status !== 0) return false;
		for (const line of String(r.stdout || "").split("\n")) {
			if (!line.startsWith("n")) continue;
			const p = line.slice(1).trim();
			if (p === wantRaw || p === want || realpathOrSelf(p) === want) return true;
		}
		return false;
	} catch {
		return false;
	}
}
/** 若可读 /proc/<pid>/cwd 则核对 cwd 是否为本插件 RUN_DIR（返回 null 表示平台无 /proc 该字段未知）。 */
function procCwdMatches(pid) {
	try {
		return readlinkSync(`/proc/${pid}/cwd`) === RUN_DIR;
	} catch {
		return null;
	}
}
let ownerGeneration = 0;
/** 原子写身份记录 <name>.owner.json（保留纯数字 <name>.pid 供 shell 看门狗与旧 CLI 读取）。 */
function writeOwnerRecord(name, pid, execPath, args) {
	if (!pid) return;
	const body = JSON.stringify({
		pid,
		executable: execPath,
		args: [execPath, ...args],
		startToken: procStartTokenOf(pid),
		generation: ++ownerGeneration
	}, null, 2);
	try {
		const target = join(RUN_DIR, name + ".owner.json");
		const tmp = target + ".tmp";
		writeFileSync(tmp, body);
		renameSync(tmp, target);
	} catch {}
}
function removeOwnerRecordIfMatch(name, pid) {
	try {
		if (!pid) return;
		if (parsePidRecord(readFileSync(join(RUN_DIR, name + ".owner.json"), "utf8"))?.pid === pid) rmSync(join(RUN_DIR, name + ".owner.json"), { force: true });
	} catch {}
}
/** Caddy 监听就绪检查点（Issue #33）：等 GATE_PORT 监听成功或进程退出/超时，避免密码门没起来就拉隧道。 */
async function waitForGateListening(opts) {
	const deadline = Date.now() + (opts.timeoutMs ?? 8e3);
	const step = opts.stepMs ?? 150;
	while (Date.now() < deadline) {
		if (!opts.isAlive()) return false;
		if (await opts.checkBusy(opts.port)) return true;
		await new Promise((r) => setTimeout(r, step));
	}
	return opts.isAlive() && await opts.checkBusy(opts.port);
}
/** 计算对外状态阶段（Issue #33）：期望 enabled、瞬时 phase 与实际 running 分离。 */
function computeRuntimePhase(input) {
	if (input.stopping) return "stopping";
	if (input.caddyAlive && input.tunnelAlive && input.hasUrl) return "running";
	if (input.failReason && !input.hasUrl && input.enabled) return "error";
	if (input.caddyAlive || input.tunnelAlive) return "starting";
	return "stopped";
}
function computePhaseSnapshot() {
	return computeRuntimePhase({
		stopping: stopInProgress,
		enabled: cfg.enabled === true,
		caddyAlive: Boolean(gen.caddy?.pid && pidAlive(gen.caddy.pid)),
		tunnelAlive: Boolean(gen.tunnel?.pid && pidAlive(gen.tunnel.pid)),
		hasUrl: Boolean(currentUrl),
		failReason: lastFailReason
	});
}
/**
* 解析 toggle 目标态（Issue #33）：
* - 带 body `{enabled}` 时永远按请求值执行（幂等启动 {enabled:true} 在隧道已死、even persistedEnabled=true 时也会走 startTunnel 真正拉起，不会「点启动变成停」）；
* - 无 body 的旧调用方（如旧版 harness/脚本）按标准开关翻转 `!persistedEnabled` 语义处理，保留「手动 toggle 停掉重拉」语义。
*/
function resolveToggleTarget(requestedEnabled, persistedEnabled) {
	if (requestedEnabled !== null) return requestedEnabled;
	return !persistedEnabled;
}
function maskIp(ip) {
	const parts = ip.split(".");
	return parts.length === 4 ? parts.slice(0, 2).join(".") + ".***.***" : ip;
}
function formatMachineLine(alias, host, ip) {
	return [
		alias?.trim(),
		host,
		ip ? maskIp(ip) : ""
	].filter(Boolean).join(" · ");
}
function machineLine(alias) {
	return formatMachineLine(alias, MACHINE_HOST, MACHINE_IP);
}
function cardFor(title, color, lines, note) {
	const elements = [];
	for (const line of lines) if (line === "---") elements.push({ tag: "hr" });
	else elements.push({
		tag: "div",
		text: {
			tag: "lark_md",
			content: line
		}
	});
	elements.push({
		tag: "action",
		actions: [{
			tag: "button",
			text: {
				tag: "plain_text",
				content: "dsh-nano-market"
			},
			url: MARKET_URL,
			type: "default"
		}]
	});
	elements.push({
		tag: "note",
		elements: [{
			tag: "plain_text",
			content: note
		}]
	});
	return {
		header: {
			title: {
				tag: "plain_text",
				content: title
			},
			template: color
		},
		elements
	};
}
/**
* 校验群自定义机器人 webhook 响应（纯函数，便于单测）。
* 飞书 webhook 业务失败也常返回 HTTP 200，真实结果在 JSON body（新版 {code,msg} / 旧版 {StatusCode,StatusMessage}）——
* 只查 HTTP status 会把「token 无效 / 签名校验失败 / IP 白名单拦截」误判成发送成功！
* - 永久错误（token/签名/IP 白名单/非 JSON 响应）标记 permanent=true，不再空转 30s 重试；
* - 频控（190223 / 11232）与 5xx 视为瞬时错误，允许有限重试。
*/
function assertWebhookOk(r) {
	const mk = (msg, permanent) => {
		const err = new Error(msg);
		err.permanent = permanent;
		throw err;
	};
	if (r.status < 200 || r.status >= 300) {
		const perm = r.status >= 400 && r.status < 500 && r.status !== 429;
		return mk("webhook HTTP " + r.status + (perm ? "（webhook 地址无效或已被禁用）" : "（稍后重试）"), perm);
	}
	let j;
	try {
		j = JSON.parse(r.text || "{}");
	} catch {
		return mk("webhook 返回非 JSON 内容（HTTP 200）：" + String(r.text || "").slice(0, 80) + "——请检查地址是否为飞书群机器人 webhook", true);
	}
	const code = j.code !== void 0 ? Number(j.code) : j.StatusCode !== void 0 ? Number(j.StatusCode) : NaN;
	if (code === 0) return;
	const msg = String(j.msg ?? j.StatusMessage ?? "unknown");
	const codeText = Number.isFinite(code) ? String(code) : "unknown";
	const hint = code === 190221 ? "签名校验失败，请检查签名密钥或关闭签名校验" : code === 190224 || code === 190225 ? "出口 IP 不在机器人白名单内，请配置公网 IP 白名单或关闭 IP 限制" : code === 190211 || code === 190213 ? "webhook token 无效或机器人已被移除，请重新添加自定义机器人并复制新地址" : code === 190223 || code === 11232 ? "触发频率限制，稍后重试" : "";
	const perm = !(code === 190223 || code === 11232 || /rate\s*limit|too many|频率/i.test(msg)) && (code === 190211 || code === 190213 || code === 190221 || code === 190224 || code === 190225 || code === 190244 || !Number.isFinite(code) || /token|signature|permission/i.test(msg));
	return mk("webhook 投递失败 code " + codeText + "：" + msg + (hint ? "（建议：" + hint + "）" : ""), perm);
}
async function sendWebhook(card, timeoutMs = FETCH_TIMEOUT_MS) {
	const hook = await getSecret(WEBHOOK_REF);
	if (!hook) throw new Error("还没有填 webhook 地址——在下方通知设置里粘贴");
	assertWebhookOk(await directRequest(hook, {
		method: "POST",
		body: JSON.stringify({
			msg_type: "interactive",
			card
		}),
		timeoutMs
	}));
}
let tenantToken = "";
let tenantTokenAt = 0;
const TENANT_TOKEN_TTL_MS = 54e5;
async function getTenantToken(timeoutMs = FETCH_TIMEOUT_MS) {
	if (tenantToken && Date.now() - tenantTokenAt < TENANT_TOKEN_TTL_MS) return tenantToken;
	const appId = cfg.notifyAppId || "";
	const appSecret = await getSecret(APP_SECRET_REF);
	if (!appId || !appSecret) {
		const err = /* @__PURE__ */ new Error("App ID / App Secret 未配置（先在通知设置里填好）");
		err.permanent = true;
		throw err;
	}
	const tokenJson = await postJson(FEISHU_BASE + "/open-apis/auth/v3/tenant_access_token/internal", {
		app_id: appId,
		app_secret: appSecret
	}, {}, timeoutMs);
	if (!tokenJson.tenant_access_token) {
		const code = Number(tokenJson.code ?? -1);
		const msg = String(tokenJson.msg || "unknown");
		const perm = code === 10003 || code === 10012 || code === 10013 || code === 10014 || /invalid.*app_?(id|secret)|app_(id|secret).*invalid/i.test(msg);
		const err = /* @__PURE__ */ new Error("获取飞书 token 失败 code " + code + "：" + msg);
		err.permanent = perm;
		err.feishuCode = code;
		throw err;
	}
	tenantToken = tokenJson.tenant_access_token;
	tenantTokenAt = Date.now();
	return tenantToken;
}
async function sendApp(card, target, timeoutMs = FETCH_TIMEOUT_MS) {
	if (!target.receiveId) throw new Error("接收者未配置：请按当前通道补齐 chat_id 或 open_id");
	const token = await getTenantToken(timeoutMs);
	assertFeishuSendOk(await postJson(`${FEISHU_BASE}/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(target.receiveIdType)}`, {
		receive_id: target.receiveId,
		msg_type: "interactive",
		content: JSON.stringify(card)
	}, { Authorization: "Bearer " + token }, timeoutMs));
}
function directRequest(urlStr, opts) {
	const u = new URL(urlStr);
	const mod = u.protocol === "https:" ? https : http;
	const timeoutMs = opts.timeoutMs ?? FETCH_TIMEOUT_MS;
	return new Promise((resolve, reject) => {
		let settled = false;
		let body = "";
		const finish = (err, status = 0, text = "") => {
			if (settled) return;
			settled = true;
			if (err) reject(err);
			else resolve({
				status,
				text
			});
		};
		const req = mod.request({
			hostname: u.hostname.replace(/^\[|\]$/g, ""),
			port: u.port || (u.protocol === "https:" ? 443 : 80),
			path: u.pathname + u.search,
			method: opts.method || "GET",
			headers: opts.headers,
			agent: false
		}, (res) => {
			res.setEncoding("utf8");
			res.on("data", (c) => {
				body += c;
				if (body.length > BODY_LIMIT) req.destroy(/* @__PURE__ */ new Error("响应体超过上限"));
			});
			res.on("end", () => finish(null, res.statusCode || 0, body));
			res.on("error", (e) => finish(e));
		});
		const total = setTimeout(() => req.destroy(/* @__PURE__ */ new Error("请求总超时（" + Math.round(timeoutMs / 1e3) + "s）")), timeoutMs);
		total.unref?.();
		req.setTimeout(timeoutMs, () => req.destroy(/* @__PURE__ */ new Error("请求超时（" + Math.round(timeoutMs / 1e3) + "s）")));
		req.on("close", () => clearTimeout(total));
		req.on("error", (e) => finish(e));
		if (opts.body) req.write(opts.body);
		req.end();
	});
}
async function postJson(url, payload, headers = {}, timeoutMs = FETCH_TIMEOUT_MS) {
	const r = await directRequest(url, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			...headers
		},
		body: JSON.stringify(payload),
		timeoutMs
	});
	try {
		return JSON.parse(r.text || "{}");
	} catch {
		throw new Error("响应不是合法 JSON（HTTP " + r.status + "）：" + r.text.slice(0, 80));
	}
}
function errText(e) {
	const err = e;
	const msg = String(err?.message || e);
	const cause = err?.cause;
	const detail = cause ? String(cause.code || cause.message || "") : "";
	if (!detail) return msg;
	if (/ECONNREFUSED/.test(detail)) return msg + "（本机代理端口拒绝连接——代理是不是没开？）";
	return msg + "（" + detail + "）";
}
const NOTIFY_RETRY_DELAYS_MS = [
	0,
	2e3,
	8e3,
	2e4
];
function sleepManaged(ms) {
	return new Promise((resolve) => {
		const t = setTimeout(() => {
			timers.delete(t);
			resolve();
		}, ms);
		timers.add(t);
		if (typeof t.unref === "function") t.unref();
	});
}
function hostAlive() {
	return fiberAlive ? fiberAlive() : false;
}
async function sendNotifyWithRetry(ctx, event, url, extra) {
	if ((cfg.notifyChannel || "off") === "off") return false;
	let lastError = "";
	let attempts = 0;
	for (let i = 0; i < NOTIFY_RETRY_DELAYS_MS.length; i++) {
		if (NOTIFY_RETRY_DELAYS_MS[i] > 0) await sleepManaged(NOTIFY_RETRY_DELAYS_MS[i]);
		if (stopping || !hostAlive()) return false;
		attempts = i + 1;
		const r = await sendNotify(ctx, event, url, extra, i < NOTIFY_RETRY_DELAYS_MS.length - 1);
		if (r.ok) return true;
		lastError = r.error || "";
		if (r.permanent) break;
	}
	pushEvent("notify", `投递失败（尝试 ${attempts} 次）：${lastError}`);
	say(ctx, "warn", `[dsh-remote] 通知投递失败（实际尝试 ${attempts} 次）：${event}`);
	return false;
}
async function sendNotify(ctx, event, url, extra, quiet = false, timeoutMs = FETCH_TIMEOUT_MS) {
	const channel = cfg.notifyChannel || "off";
	if (channel === "off") return {
		ok: false,
		error: "通知未开启"
	};
	const [baseTitle, color] = {
		started: ["远程访问已开启", "green"],
		changed: ["访问地址已变化", "blue"],
		down: ["远程访问已断开", "red"],
		recovered: ["远程访问已恢复", "green"],
		test: ["测试通知", "grey"],
		enabled: ["通知已开启", "green"],
		password: ["访问密码已重置", "orange"],
		cflogin: ["Cloudflare 需要授权", "orange"],
		dshStarted: ["DSH 已启动 · 远程访问已开启", "blue"],
		dshStopped: ["DSH 本体已停止 · 远程访问已关闭", "grey"]
	}[event] ?? ["远程访问", "grey"];
	const title = baseTitle + " · " + machineLine(cfg.alias);
	const tier = notifyText();
	let lines;
	if (event === "recovered") lines = url ? [
		"**访问地址**",
		url,
		"---",
		"**访问密码**",
		tier
	] : ["隧道已恢复，但暂时没拿到新地址。"];
	else if (event === "down") {
		const what = extra?.what === "gate" ? "密码门" : "隧道";
		const willRecover = extra?.autoRestart !== false;
		if (extra?.kind === "no-url") lines = [`${what}进程仍在运行，但一直没拿到访问地址，正在等待…`];
		else if (willRecover) lines = [`${what}进程已退出，正在自动恢复。`];
		else lines = [`${what}进程已退出，自动重启已关闭——远程访问当前不可用。`];
		if (extra?.reason) lines.push("**原因**", extra.reason);
		if (extra?.streak) lines.push(willRecover ? `已连续失败 ${extra.streak} 次，重试间隔会自动拉长（最长 60s）。` : `已连续失败 ${extra.streak} 次。`);
	} else if (event === "dshStopped") lines = ["DSH 本体已停止，远程访问随之关闭，隧道链接已失效。", "无需操作：下次 DSH 启动后，远程访问将自动开启并推送新链接。"];
	else if (event === "cflogin") lines = [
		"固定隧道需要 Cloudflare 授权：在**任意设备**打开下面的链接，选择域名所在 zone 并授权。",
		url || "",
		"---",
		"授权完成后回到管理页点「启动远程访问」，地址和密码会随后送达。"
	].filter(Boolean);
	else lines = url ? [
		"**访问地址**",
		url,
		"---",
		"**访问密码**",
		tier
	] : [
		"（隧道未运行，暂无访问地址）",
		"**访问密码**",
		tier
	];
	const card = cardFor(title, color, lines, "dsh-remote · by @oh-summy · " + (/* @__PURE__ */ new Date()).toLocaleString("zh-CN"));
	try {
		const hasWebhook = channel === "group" ? Boolean(await getSecret(WEBHOOK_REF)) : false;
		const target = resolveNotifyTarget({
			channel,
			notifyChatId: cfg.notifyChatId,
			notifyOpenId: cfg.notifyOpenId,
			hasWebhook
		});
		if (target.kind === "error") {
			const err = new Error(target.error);
			err.permanent = true;
			throw err;
		}
		if (target.kind === "webhook") await sendWebhook(card, timeoutMs);
		else await sendApp(card, {
			receiveId: target.receiveId,
			receiveIdType: target.receiveIdType
		}, timeoutMs);
		pushEvent(event, "通知已发送");
		lastNotifyError = "";
		return { ok: true };
	} catch (e) {
		const m = errText(e);
		lastNotifyError = m;
		if (!quiet) pushEvent(event, "通知失败：" + m);
		say(ctx, "warn", "[dsh-remote] notify failed: " + m);
		return {
			ok: false,
			error: m,
			permanent: e?.permanent === true
		};
	}
}
function fallbackSecrets() {
	try {
		return JSON.parse(readFileSync(join(RUN_DIR, "secrets.json"), "utf8"));
	} catch {
		return {};
	}
}
function withTimeout(p, ms, fallback) {
	let timer;
	const guard = new Promise((resolve) => {
		timer = setTimeout(() => resolve(fallback), ms);
	});
	return Promise.race([p, guard]).finally(() => {
		if (timer) clearTimeout(timer);
	});
}
async function getSecret(ref) {
	const ctx = globalThis.__dshRemoteCtx;
	if (ctx?.credentials) return (await ctx.credentials.resolve(ref))?.value ?? null;
	return fallbackSecrets()[ref] ?? null;
}
async function setSecret(ctx, ref, value) {
	if (ctx.credentials) {
		await ctx.credentials.set(ref, value);
		return;
	}
	const all = fallbackSecrets();
	all[ref] = value;
	writeFileSync(join(RUN_DIR, "secrets.json"), JSON.stringify(all, null, 2), { mode: 384 });
	try {
		chmodSync(join(RUN_DIR, "secrets.json"), 384);
	} catch {}
}
async function ensureSecrets(ctx) {
	try {
		const m = readFileSync(join(homedir(), ".dsh", ".credentials.yaml"), "utf8").match(/client-connection\/browser-session:[\s\S]{0,500}?secret:\s*["']?([A-Za-z0-9_+/=-]+)/);
		if (m) dshSessionSecret = m[1];
		else say(ctx, "warn", "[dsh-remote] 未找到 DSH browser-session secret——远程登录后将只发 rc_session，用户需自行通过 DSH fence");
	} catch {
		say(ctx, "warn", "[dsh-remote] 读取 .credentials.yaml 失败——同上");
	}
	password = await getSecret(PASSWORD_REF) ?? "";
	if (!password) {
		password = hex(16);
		await setSecret(ctx, PASSWORD_REF, password);
		pushEvent("init", "访问密码已生成");
	}
	sessionSecret = await getSecret(SESSION_REF) ?? "";
	if (!sessionSecret) {
		sessionSecret = hex(32);
		await setSecret(ctx, SESSION_REF, sessionSecret);
	}
}
function dshCookieParts(authority) {
	if (!dshSessionSecret) return null;
	const b64url = (buf) => buf.toString("base64url");
	const name = "dsh-auth-" + b64url(crypto.createHash("sha256").update(authority).digest());
	const secretBytes = Buffer.from(dshSessionSecret, "base64url");
	const now = Date.now();
	const days = Math.min(Math.max(Number(cfg.sessionDays) || 7, 1), 30);
	const body = b64url(Buffer.from(JSON.stringify({
		version: 1,
		authority,
		issuedAt: now,
		expiresAt: now + days * 86400 * 1e3
	})));
	const sig = b64url(crypto.createHmac("sha256", secretBytes).update(body).digest());
	return {
		name,
		value: "v1." + body + "." + sig
	};
}
function classify(req) {
	const cfIp = String(req.headers["cf-connecting-ip"] || "");
	const xff = String(req.headers["x-forwarded-for"] || "");
	const socketAddr = String(req.socket.remoteAddress || "");
	return {
		isLocal: !cfIp && !xff && (socketAddr === "127.0.0.1" || socketAddr === "::1"),
		ip: cfIp || xff || socketAddr
	};
}
function startLoginServer(ctx) {
	return http.createServer(async (req, res) => {
		try {
			const origin = String(req.headers.origin || "");
			const { isLocal, ip } = classify(req);
			if (isLocal && !LOCAL_HOSTS.has(String(req.headers.host || ""))) {
				res.writeHead(403);
				res.end();
				return;
			}
			const host0 = String(req.headers.host || "");
			const selfOrigin = origin === "https://" + host0 || origin === "http://" + host0;
			if (origin && !selfOrigin) {
				if (CORS_ORIGINS.has(origin)) {
					res.setHeader("Access-Control-Allow-Origin", origin);
					res.setHeader("Access-Control-Allow-Credentials", "true");
					res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
					res.setHeader("Access-Control-Allow-Headers", "Content-Type");
				} else if (req.method !== "GET") {
					res.writeHead(403);
					res.end();
					return;
				}
			}
			if (req.method === "OPTIONS") {
				res.writeHead(204);
				res.end();
				return;
			}
			const path = new URL(req.url || "/", "http://127.0.0.1").pathname;
			if (req.method === "GET" && path === "/rc-login") {
				const lock = failCounts.get(ip);
				const lockLeft = lock && lock.count >= LOGIN_MAX_FAILS ? Math.ceil((lock.until - Date.now()) / 1e3) : 0;
				const tunnelHost = String(req.headers.host || "").replace(/:\d+$/, "");
				const lockMsg = lockLeft > 0 ? `<div class="chip err">尝试次数过多，${lockLeft}s 后可重试</div>` : "";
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
				if (lock && lock.count >= LOGIN_MAX_FAILS && lock.until > Date.now()) {
					res.writeHead(429);
					res.end("locked");
					return;
				}
				const supplied = String(new URLSearchParams(await readBody(req)).get("password") || "");
				const lockNow = failCounts.get(ip);
				if (lockNow && lockNow.count >= LOGIN_MAX_FAILS && lockNow.until > Date.now()) {
					res.writeHead(429);
					res.end("locked");
					return;
				}
				if (timingSafeEq(supplied, password)) {
					failCounts.delete(ip);
					const dsh = dshCookieParts(UPSTREAM_HOST);
					const days = Math.min(Math.max(Number(cfg.sessionDays) || 7, 1), 30);
					const cookies = [`rc_session=${signSession(Date.now() + days * 864e5, sessionSecret)}; HttpOnly; Path=/; Max-Age=${days * 86400}; SameSite=Strict; Secure`];
					if (dsh) cookies.push(`${dsh.name}=${dsh.value}; HttpOnly; Path=/; Max-Age=${days * 86400}; SameSite=Strict; Secure`);
					res.writeHead(302, {
						Location: "/",
						"Set-Cookie": cookies
					});
					res.end();
					return;
				}
				const count = (lockNow?.count ?? 0) + 1;
				failCounts.set(ip, {
					count,
					until: count >= LOGIN_MAX_FAILS ? Date.now() + LOGIN_LOCK_MS : 0
				});
				if (failCounts.size > 200) {
					for (const [k, v] of failCounts) if (v.until < Date.now()) failCounts.delete(k);
				}
				pushEvent("auth", "登录失败（" + (count >= LOGIN_MAX_FAILS ? "已锁 5 分钟" : count + "/5") + "）");
				res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
				res.end("<meta charset='utf-8'>密码错误，<a href='/rc-login'>重试</a>");
				return;
			}
			if (req.method === "GET" && path === "/rc-auth") {
				const cv = /rc_session=([^;]+)/.exec(String(req.headers.cookie || ""))?.[1] ?? "";
				if (!(Boolean(cv) && verifySession(cv, sessionSecret))) {
					res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
					res.end(JSON.stringify({ error: "unauthorized" }));
					return;
				}
				if (!await upstreamAlive()) {
					res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
					res.end(`DSH 上游未就绪（${UPSTREAM_HOST} 无响应）：稍等几秒刷新；若持续如此，请在本机确认 dsh web 已启动。`);
					return;
				}
				res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
				res.end("ok");
				return;
			}
			if (path.startsWith("/rc-api/")) {
				const cookieValue = /rc_session=([^;]+)/.exec(String(req.headers.cookie || ""))?.[1] ?? "";
				if (!(isLocal || cookieValue && verifySession(cookieValue, sessionSecret))) {
					res.writeHead(401);
					res.end("unauthorized");
					return;
				}
				if (req.method === "GET" && path === "/rc-api/state") {
					const appSecret = await withTimeout(getSecret(APP_SECRET_REF), 2500, null);
					const mask = (v, n) => v ? String(v).slice(0, n) + "••••••" : "";
					upstreamAlive();
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({
						running: !!(gen.tunnel?.pid && pidAlive(gen.tunnel.pid) && gen.caddy?.pid && pidAlive(gen.caddy.pid) && currentUrl),
						enabled: cfg.enabled === true,
						phase: computePhaseSnapshot(),
						url: currentUrl,
						tunnelMode: (cfg.tunnelMode || "quick") === "named" ? "named" : "quick",
						tunnelHostname: cfg.tunnelHostname || "",
						cfCertExists: existsSync(cfCertPath()),
						cfLoginPending: !!(cfLoginChild?.pid && pidAlive(cfLoginChild.pid)),
						cfLoginUrl,
						depsInstall: {
							running: depsInstallState.running,
							targets: depsInstallState.targets,
							error: depsInstallState.error,
							log: depsInstallState.log.slice(-10)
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
						hasWebhook: !!await withTimeout(getSecret(WEBHOOK_REF), 2500, null),
						hasAppSecret: !!appSecret,
						appIdMask: mask(cfg.notifyAppId, 6),
						openIdMask: mask(cfg.notifyOpenId, 6),
						appSecretMask: mask(appSecret, 4),
						chatId: cfg.notifyChatId || "",
						chatName: cfg.notifyChatName || "",
						lastError: lastFailReason,
						notifyError: lastNotifyError,
						upstreamReady,
						events
					}));
					return;
				}
				if (req.method === "GET" && path === "/rc-api/appcheck") {
					const out = {
						token: false,
						imMessage: null,
						imChat: null,
						error: ""
					};
					try {
						const token = await getTenantToken();
						out.token = true;
						try {
							const r = await directRequest(FEISHU_BASE + "/open-apis/im/v1/chats?page_size=1", { headers: { Authorization: "Bearer " + token } });
							out.imChat = JSON.parse(r.text || "{}").code === 0;
						} catch {}
						try {
							const j = await postJson(FEISHU_BASE + "/open-apis/im/v1/messages?receive_id_type=open_id", {
								receive_id: "ou_0000000000000000000000000000",
								msg_type: "text",
								content: JSON.stringify({ text: "x" })
							}, { Authorization: "Bearer " + token });
							out.imMessage = !(j.code === 99991672 || j.code === 99991661 || /scope|权限/.test(String(j.msg || "")));
						} catch {}
					} catch (e) {
						out.error = e.message;
					}
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify(out));
					return;
				}
				if (req.method === "POST" && path === "/rc-api/reveal") {
					const last = revealAt.get(ip) ?? 0;
					if (!isLocal && Date.now() - last < REVEAL_FREQ_MS) {
						res.writeHead(429, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ error: "操作过于频繁，60s 一次" }));
						return;
					}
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
					pushEvent("password", "密码已重置（所有远程会话已失效；请用新密码重新通过门禁）");
					sendNotifyWithRetry(ctx, "password", currentUrl || null);
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ ok: true }));
					return;
				}
				if (req.method === "POST" && path === "/rc-api/shutdown-notify") {
					if (!isLocal) {
						res.writeHead(403, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ error: "仅本机 CLI 可调用" }));
						return;
					}
					pushEvent("dsh-stopped", "DSH 本体即将停止（CLI 发起）");
					const r = await sendNotify(ctx, "dshStopped", null);
					if (r.ok) shutdownNotified = true;
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({
						ok: r.ok,
						error: r.error
					}));
					return;
				}
				if (req.method === "POST" && path === "/rc-api/notify-secret") {
					const json = JSON.parse(await readBody(req) || "{}");
					if (json.webhookUrl) await setSecret(ctx, WEBHOOK_REF, String(json.webhookUrl));
					if (json.appSecret) await setSecret(ctx, APP_SECRET_REF, String(json.appSecret));
					pushEvent("notify", "通知凭据已更新");
					if (currentUrl) {
						const ch = cfg.notifyChannel || "off";
						if (ch === "dm" ? !!cfg.notifyOpenId : ch === "group" ? !!cfg.notifyChatId || !!await getSecret(WEBHOOK_REF) : false) sendNotifyWithRetry(ctx, "enabled", currentUrl);
					}
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ ok: true }));
					return;
				}
				if (req.method === "POST" && path === "/rc-api/toggle") {
					if (toggleBusy) {
						res.writeHead(409, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ error: "启停操作进行中，请稍候" }));
						return;
					}
					toggleBusy = true;
					try {
						let want = null;
						try {
							const parsed = JSON.parse(await readBody(req) || "{}");
							if (typeof parsed.enabled === "boolean") want = parsed.enabled;
						} catch {}
						await withLifecycleLock(async () => {
							const target = resolveToggleTarget(want, cfg.enabled === true);
							if (target) await startTunnel(ctx);
							else stopTunnel(ctx);
							if (target && (!gen.tunnel?.pid || !pidAlive(gen.tunnel.pid))) throw new Error("隧道启动后进程退出——请查看 cloudflared 日志");
							cfg = {
								...cfg,
								enabled: target
							};
							if (!saveSettings()) throw new Error("settings persist failed");
						});
						res.writeHead(200, { "Content-Type": "application/json" });
						res.end(JSON.stringify({
							ok: true,
							enabled: cfg.enabled === true,
							phase: computePhaseSnapshot()
						}));
					} catch (e) {
						res.writeHead(500, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ error: e.message }));
					} finally {
						toggleBusy = false;
					}
					return;
				}
				if (req.method === "GET" && path === "/rc-api/chats") {
					try {
						const token = await getTenantToken();
						const chatsJson = await directRequest(FEISHU_BASE + "/open-apis/im/v1/chats?page_size=50", { headers: { Authorization: "Bearer " + token } }).then((r) => JSON.parse(r.text || "{}"));
						if (chatsJson.code !== 0) throw new Error("拉取失败 code " + chatsJson.code + "：" + (chatsJson.msg || "") + "（应用需要 im:chat 群组权限，且机器人要已被拉进群）");
						const chats = (chatsJson.data?.items || []).map((c) => ({
							chatId: c.chat_id,
							name: c.name
						}));
						res.writeHead(200, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ chats }));
					} catch (e) {
						res.writeHead(400, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ error: e.message }));
					}
					return;
				}
				if (req.method === "POST" && path === "/rc-api/config") {
					const json = JSON.parse(await readBody(req) || "{}");
					const fields = {};
					if (json.notifyChannel !== void 0) {
						const ch = String(json.notifyChannel);
						if (![
							"off",
							"group",
							"dm"
						].includes(ch)) {
							res.writeHead(400, { "Content-Type": "application/json" });
							res.end(JSON.stringify({ error: "通道取值非法" }));
							return;
						}
						fields.notifyChannel = ch;
					}
					if (json.notifyAppId !== void 0) fields.notifyAppId = String(json.notifyAppId);
					if (json.notifyOpenId !== void 0) fields.notifyOpenId = String(json.notifyOpenId);
					if (json.notifyChatId !== void 0) fields.notifyChatId = String(json.notifyChatId);
					if (json.notifyChatName !== void 0) fields.notifyChatName = String(json.notifyChatName);
					if (json.autoRestart !== void 0) fields.autoRestart = !!json.autoRestart;
					if (json.autoStart !== void 0) fields.autoStart = !!json.autoStart;
					if (json.tunnelMode !== void 0) {
						const m = String(json.tunnelMode);
						if (!["quick", "named"].includes(m)) {
							res.writeHead(400, { "Content-Type": "application/json" });
							res.end(JSON.stringify({ error: "隧道模式取值非法" }));
							return;
						}
						fields.tunnelMode = m;
					}
					if (json.tunnelHostname !== void 0) {
						const h = String(json.tunnelHostname).trim().toLowerCase();
						if (h && !isValidHostname(h)) {
							res.writeHead(400, { "Content-Type": "application/json" });
							res.end(JSON.stringify({ error: "域名格式非法（应为如 pc.example.com 的 DNS 主机名）" }));
							return;
						}
						fields.tunnelHostname = h;
					}
					if (json.tunnelName !== void 0) {
						const n = sanitizeTunnelName(String(json.tunnelName).trim());
						if (String(json.tunnelName).trim() && !n) {
							res.writeHead(400, { "Content-Type": "application/json" });
							res.end(JSON.stringify({ error: "隧道名只能含字母/数字/-/_" }));
							return;
						}
						fields.tunnelName = n || "dsh-remote";
					}
					if (json.alias !== void 0) {
						const rawAlias = typeof json.alias === "string" ? json.alias : "";
						fields.alias = Array.from(rawAlias.replace(/[\u0000-\u001f\u007f]/g, "").trim()).slice(0, 64).join("");
					}
					if (json.sessionDays !== void 0) fields.sessionDays = Math.min(Math.max(parseInt(String(json.sessionDays), 10) || 7, 1), 30);
					const prevCfg = cfg;
					cfg = {
						...cfg,
						...fields
					};
					if (!saveSettings()) {
						cfg = prevCfg;
						res.writeHead(500, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ error: "settings persist failed" }));
						return;
					}
					pushEvent("config", "设置已保存（立即生效）");
					if ((fields.notifyChannel && fields.notifyChannel !== "off" || fields.notifyChatId || fields.notifyOpenId) && (cfg.notifyChannel || "off") !== "off" && currentUrl) sendNotifyWithRetry(ctx, "enabled", currentUrl);
					const newMode = (cfg.tunnelMode || "quick") === "named" ? "named" : "quick";
					const prevMode = (prevCfg.tunnelMode || "quick") === "named" ? "named" : "quick";
					if (fields.tunnelMode !== void 0 && newMode !== prevMode) {
						clearTunnelRespawnTimer();
						if (urlTimer) {
							clearInterval(urlTimer);
							urlTimer = null;
						}
						const wasAlive = Boolean(gen.tunnel?.pid && pidAlive(gen.tunnel.pid));
						stopping = true;
						try {
							if (wasAlive) {
								killChild(gen.tunnel);
								gen.tunnel = null;
							}
							currentUrl = "";
							try {
								rmSync(join(RUN_DIR, "url"), { force: true });
							} catch {}
							if (cfg.enabled === true) {
								if (newMode === "named") spawnNamedCloudflared(ctx, gen, { surface: false }).catch(() => {});
								else spawnCloudflared(ctx, gen);
							}
						} catch (spawnErr) {
							pushEvent("down", "按新隧道模式切换异常：" + spawnErr.message);
						} finally {
							stopping = false;
						}
						pushEvent("config", `隧道模式已切换（${prevMode} → ${newMode}）：${wasAlive || cfg.enabled === true ? "已按新模式处理" : "隧道保持关断，旧退避重拉已清除"}`);
					}
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ ok: true }));
					return;
				}
				if (req.method === "GET" && path === "/rc-api/envcheck") {
					const out = {};
					for (const name of ["cloudflared", "caddy"]) {
						const p = findBinary(cfg, name);
						let found = p !== name && existsSync(p);
						let version = "";
						if (found) version = (spawnSync(p, ["--version"], {
							encoding: "utf8",
							timeout: 4e3
						}).stdout || "").split("\n")[0].slice(0, 60);
						else found = spawnSync("which", [name], { encoding: "utf8" }).status === 0;
						out[name] = {
							found,
							path: p,
							version
						};
					}
					out.dshSecret = !!dshSessionSecret;
					out.cfCert = existsSync(cfCertPath());
					out.tunnelMode = (cfg.tunnelMode || "quick") === "named" ? "named" : "quick";
					if (currentUrl) try {
						const r = await directRequest(currentUrl, { timeoutMs: 8e3 });
						out.tunnelLink = {
							ok: r.status > 0 && r.status < 500,
							status: r.status
						};
					} catch (e) {
						out.tunnelLink = {
							ok: false,
							status: String(e.message).slice(0, 60)
						};
					}
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify(out));
					return;
				}
				if (req.method === "POST" && path === "/rc-api/test") {
					if ((cfg.notifyChannel || "off") === "off") {
						res.writeHead(400, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ error: "通知未开启" }));
						return;
					}
					const r = await sendNotify(ctx, "test", currentUrl || null);
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify(r && r.ok ? {
						ok: true,
						detail: "测试消息已发送，请看飞书"
					} : {
						ok: false,
						error: r && r.error
					}));
					return;
				}
				if (req.method === "POST" && path === "/rc-api/cf-login") {
					if (existsSync(cfCertPath())) {
						res.writeHead(200, { "Content-Type": "application/json" });
						res.end(JSON.stringify({
							ok: true,
							alreadyAuthorized: true
						}));
						return;
					}
					if (cfLoginChild?.pid && pidAlive(cfLoginChild.pid)) {
						res.writeHead(200, { "Content-Type": "application/json" });
						res.end(JSON.stringify({
							ok: true,
							pending: true,
							loginUrl: cfLoginUrl || null
						}));
						return;
					}
					if (binaryMissing("cloudflared", cfg)) {
						res.writeHead(400, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ error: "未找到 cloudflared 组件——请在环境检查处先点「安装缺失组件」装好 cloudflared 后再发起授权" }));
						return;
					}
					const bin = findBinary(cfg, "cloudflared");
					const loginLog = join(RUN_DIR, "cloudflared-login.log");
					try {
						writeFileSync(loginLog, "");
					} catch {}
					let lout = -1;
					try {
						lout = openSync(loginLog, "a");
					} catch {
						lout = -1;
					}
					cfLoginUrl = "";
					try {
						cfLoginChild = spawn(bin, ["tunnel", "login"], { stdio: [
							"ignore",
							lout >= 0 ? lout : "ignore",
							lout >= 0 ? lout : "ignore"
						] });
					} catch (spawnErr) {
						if (lout >= 0) try {
							closeSync(lout);
						} catch {}
						res.writeHead(500, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ error: "启动 cloudflared 授权失败：" + spawnErr.message }));
						return;
					}
					try {
						writeFileSync(join(RUN_DIR, "cf-login.pid"), String(cfLoginChild.pid));
					} catch {}
					say(ctx, "info", `[dsh-remote] cloudflared tunnel login spawning (pid ${cfLoginChild.pid})`);
					const child = cfLoginChild;
					child.on("error", (err) => {
						pushEvent("down", "cloudflared 授权进程异常：" + err.message);
						say(ctx, "error", "[dsh-remote] cf-login child error: " + err.message);
					});
					child.on("close", () => {
						if (lout >= 0) {
							try {
								closeSync(lout);
							} catch {}
							lout = -1;
						}
					});
					child.unref?.();
					const certWatch = setInterval(() => {
						if (!child.pid || !pidAlive(child.pid)) {
							clearInterval(certWatch);
							if (cfLoginChild === child) cfLoginChild = null;
							try {
								rmSync(join(RUN_DIR, "cf-login.pid"), { force: true });
							} catch {}
							return;
						}
						if (!existsSync(cfCertPath())) return;
						clearInterval(certWatch);
						if (cfLoginChild === child) {
							killChild(child);
							cfLoginChild = null;
						}
						try {
							rmSync(join(RUN_DIR, "cf-login.pid"), { force: true });
						} catch {}
						pushEvent("init", "Cloudflare 授权完成（cert.pem 已写入），可以启动固定隧道");
						say(ctx, "info", "[dsh-remote] cloudflared cert obtained — fixed tunnel can start now");
					}, 2e3);
					let loginUrl = "";
					for (let i = 0; i < 8 && child.pid && pidAlive(child.pid); i++) {
						await new Promise((r) => setTimeout(r, 1e3));
						loginUrl = extractLoginUrl(tailFile(loginLog, 65536));
						if (loginUrl) break;
					}
					cfLoginUrl = loginUrl;
					if (loginUrl) {
						pushEvent("init", "Cloudflare 授权已发起（链接已捕获，等待浏览器侧完成）");
						sendNotifyWithRetry(ctx, "cflogin", loginUrl);
					}
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({
						ok: true,
						pending: !loginUrl,
						loginUrl: loginUrl || null
					}));
					return;
				}
				if (req.method === "POST" && path === "/rc-api/deps-install") {
					if (depsInstallState.running) {
						res.writeHead(409, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ error: "组件安装进行中，请等待完成" }));
						return;
					}
					let targets = [];
					try {
						const parsed = JSON.parse(await readBody(req) || "{}");
						if (Array.isArray(parsed.targets)) for (const t of parsed.targets) {
							const n = String(t);
							if (n === "cloudflared" || n === "caddy") targets.push(n);
						}
					} catch {}
					if (targets.length === 0) {
						for (const n of ["cloudflared", "caddy"]) if (binaryMissing(n, cfg)) targets.push(n);
					}
					if (targets.length === 0) {
						res.writeHead(200, { "Content-Type": "application/json" });
						res.end(JSON.stringify({
							ok: true,
							detail: "组件齐备，无需安装"
						}));
						return;
					}
					runDepsInstall(ctx, targets);
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({
						ok: true,
						detail: "开始安装：" + targets.join("、") + "（数分钟，进度见环境检查）"
					}));
					return;
				}
			}
			res.writeHead(404);
			res.end();
		} catch (e) {
			say(ctx, "error", "[dsh-remote] api error: " + e.message);
			try {
				res.writeHead(500, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: e.message }));
			} catch {}
		}
	});
}
function portBusy(port) {
	return new Promise((resolve) => {
		const s = net.createConnection({
			port,
			host: "127.0.0.1"
		});
		s.once("connect", () => {
			s.destroy();
			resolve(true);
		});
		s.once("error", () => {
			s.destroy();
			resolve(false);
		});
	});
}
function upstreamHttpOk(timeoutMs = 1500) {
	return new Promise((resolve) => {
		let done = false;
		const finish = (ok) => {
			if (done) return;
			done = true;
			resolve(ok);
		};
		let req;
		try {
			req = http.request({
				host: "127.0.0.1",
				port: Number(UPSTREAM_HOST.split(":")[1]) || 3080,
				path: "/",
				method: "GET",
				agent: false,
				timeout: timeoutMs,
				headers: { "User-Agent": "dsh-remote-upstream-probe" }
			}, (res) => {
				res.resume();
				finish(true);
			});
		} catch {
			finish(false);
			return;
		}
		req.on("timeout", () => {
			req.destroy();
			finish(false);
		});
		req.on("error", () => finish(false));
		req.end();
	});
}
let upstreamProbe = null;
async function upstreamAlive() {
	if (Date.now() - upstreamCheckedAt < UPSTREAM_CHECK_TTL_MS) return upstreamReady;
	if (!upstreamProbe) upstreamProbe = upstreamHttpOk().finally(() => {
		upstreamProbe = null;
	});
	upstreamReady = await upstreamProbe;
	upstreamCheckedAt = Date.now();
	return upstreamReady;
}
function tailFile(path, bytes) {
	try {
		const fd = openSync(path, "r");
		try {
			const size = fstatSync(fd).size;
			const len = Math.min(bytes, size);
			const buf = Buffer.alloc(len);
			const read = readSync(fd, buf, 0, len, size - len);
			return buf.subarray(0, read).toString("utf8").trim();
		} finally {
			closeSync(fd);
		}
	} catch {
		return "";
	}
}
/** 安全读取 cloudflared 日志尾部（Issue #90）：全程 try/catch 且最多读末尾 256KB，绝不整文件灌入内存或抛异常打挂宿主。 */
function safeReadLogTail(logPath) {
	return tailFile(logPath, 262144);
}
/** 安全原子写隧道 URL（Issue #90）：磁盘满/目录不可写等异常只在内部降级吞掉，绝不逃进 setInterval 导致宿主 exit(1)。 */
function safeWriteUrl(urlValue, dir = RUN_DIR) {
	try {
		mkdirSync(dir, { recursive: true });
		const target = join(dir, "url");
		const tmp = target + ".tmp";
		writeFileSync(tmp, urlValue + "\n");
		renameSync(tmp, target);
	} catch {}
}
/** 当前应启动的隧道模式（纯函数，供 respawn 定时器到期时按现场 cfg 分发，Issue #94）。 */
function currentTunnelKind(c) {
	return c.tunnelMode === "named" ? "named" : "quick";
}
function clearTunnelRespawnTimer() {
	if (tunnelRespawnTimer) {
		clearTimeout(tunnelRespawnTimer);
		timers.delete(tunnelRespawnTimer);
		tunnelRespawnTimer = null;
	}
}
/** 统一调度隧道退避重拉：到期按现场 cfg.tunnelMode 分发，且回调体全部包 try/catch（Issue #90 / #94）。 */
function armTunnelRespawn(ctx, g, delay) {
	clearTunnelRespawnTimer();
	const t = setTimeout(() => {
		timers.delete(t);
		if (tunnelRespawnTimer === t) tunnelRespawnTimer = null;
		try {
			if (!(fiberAlive?.() ?? false) || cfg.autoRestart === false || g.dead || stopping) return;
			if (currentTunnelKind(cfg) === "named") spawnNamedCloudflared(ctx, g, { surface: false }).catch(() => {});
			else spawnCloudflared(ctx, g);
		} catch (err) {
			pushEvent("down", "隧道重拉调度异常已拦截（未影响宿主）：" + err.message);
		}
	}, delay);
	tunnelRespawnTimer = t;
	timers.add(t);
}
function caddyErrorReason(path) {
	const lines = tailFile(path, 8e3).split("\n");
	for (let i = lines.length - 1; i >= 0; i--) {
		if (!/"level":"(?:error|fatal)"/i.test(lines[i])) continue;
		if (!/"logger":"http\.log/i.test(lines[i])) continue;
		const m = /"msg":"((?:[^"\\]|\\.)*)"/.exec(lines[i]);
		if (m && m[1]) return m[1].slice(0, 140);
	}
	return "";
}
function waitPortFree(port, tries = 10) {
	return new Promise((resolve) => {
		const tick = (left) => {
			portBusy(port).then((busy) => {
				if (!busy) return resolve(true);
				if (left <= 0) return resolve(false);
				setTimeout(() => tick(left - 1), 300);
			});
		};
		tick(tries);
	});
}
function readPid(name) {
	try {
		return Number(readFileSync(join(RUN_DIR, name + ".pid"), "utf8").trim());
	} catch {
		return 0;
	}
}
function killChild(child) {
	const pid = child?.pid;
	if (!pid) return;
	try {
		process.kill(pid, "SIGTERM");
	} catch {
		return;
	}
	sleepSync(300);
	if (!pidAlive(pid)) return;
	try {
		process.kill(pid, "SIGKILL");
	} catch {}
	for (let i = 0; i < 10 && pidAlive(pid); i++) sleepSync(50);
}
function sleepSync(ms) {
	try {
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
	} catch {}
}
const PROFILE_PATCH = join(homedir(), ".dsh", "profiles", "web", "cordis.patch.yml");
const SETTINGS_FILE = join(RUN_DIR, "settings.json");
function readUserBlock() {
	try {
		const lines = readFileSync(PROFILE_PATCH, "utf8").split("\n");
		let start = -1;
		for (let i = 0; i < lines.length; i++) if (lines[i].trim() === "- id: dsh-remote") {
			start = i;
			break;
		}
		if (start < 0) return null;
		let end = lines.length;
		for (let i = start + 1; i < lines.length; i++) if (/^- /.test(lines[i])) {
			end = i;
			break;
		}
		return { text: lines.slice(start, end).join("\n") };
	} catch {
		return null;
	}
}
function blockValue(blockText, key) {
	const m = new RegExp("^\\s+" + key + ":\\s*(.+)$", "m").exec(blockText);
	return m ? m[1].trim().replace(/^["']|["']$/g, "") : null;
}
function loadSettings() {
	const migrateChannel = (c) => {
		if (c === "webhook") return "group";
		if (c === "app") return "group";
		if (c === "dm" || c === "group" || c === "off") return c;
		return "off";
	};
	const raw = (() => {
		let text;
		try {
			text = readFileSync(SETTINGS_FILE, "utf8");
		} catch (error) {
			if (error.code === "ENOENT") {
				const cur = readUserBlock();
				const migrated = {};
				if (cur) for (const k of [
					"enabled",
					"autoRestart",
					"notifyChannel",
					"notifyAppId",
					"notifyOpenId",
					"sessionDays"
				]) {
					const v = blockValue(cur.text, k);
					if (v !== null) migrated[k] = v === "true" ? true : v === "false" ? false : k === "sessionDays" ? Number(v) : v;
				}
				return migrated;
			}
			throw error;
		}
		let parsed;
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = void 0;
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			renameSync(SETTINGS_FILE, SETTINGS_FILE + ".corrupt-" + Date.now());
			const dir = dirname(SETTINGS_FILE);
			const olds = readdirSync(dir).filter((f) => f.startsWith("settings.json.corrupt-")).sort();
			for (const f of olds.slice(0, Math.max(0, olds.length - 5))) rmSync(join(dir, f), { force: true });
			const cur = readUserBlock();
			const migrated = {};
			if (cur) for (const k of [
				"enabled",
				"autoRestart",
				"notifyChannel",
				"notifyAppId",
				"notifyOpenId",
				"sessionDays"
			]) {
				const v = blockValue(cur.text, k);
				if (v !== null) migrated[k] = v === "true" ? true : v === "false" ? false : k === "sessionDays" ? Number(v) : v;
			}
			return migrated;
		}
		return parsed;
	})();
	const s = raw;
	if (raw.notifyChannel !== void 0) s.notifyChannel = migrateChannel(raw.notifyChannel);
	if (s.autoStart === void 0 && raw.enabled !== void 0) s.autoStart = raw.enabled === true;
	if (!s.notifyChatId && s.notifyChannel === "group" && s.notifyOpenId) s.notifyChannel = "dm";
	return s;
}
function saveSettings() {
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
		alias: cfg.alias || ""
	};
	const tmp = SETTINGS_FILE + ".tmp";
	try {
		writeFileSync(tmp, JSON.stringify(s, null, 2));
		renameSync(tmp, SETTINGS_FILE);
		return true;
	} catch {
		try {
			rmSync(tmp, { force: true });
		} catch {}
		return false;
	}
}
function ownedPidOptions() {
	return {
		caddyConfigPath: join(RUN_DIR, "Caddyfile"),
		tunnelEntry: TUNNEL_ENTRY,
		tunnelConfigPath: namedConfigFile(),
		tunnelName: sanitizeTunnelName(cfg.tunnelName || "dsh-remote") || "dsh-remote"
	};
}
/** 有界等待进程退出后按当前身份重新核验再决定是否 SIGKILL（Issue #33）。 */
async function terminateOwnedVerified(pid, kind, ctx, reason, recStartToken = "") {
	if (!pidAlive(pid)) return true;
	try {
		process.kill(pid, "SIGTERM");
		say(ctx, "info", `[dsh-remote] reaped orphan ${kind} (pid ${pid}): ${reason}`);
	} catch {}
	for (let i = 0; i < 20 && pidAlive(pid); i++) await new Promise((r) => setTimeout(r, 100));
	if (!pidAlive(pid)) return true;
	if (verifyCandidateIdentity({
		kind,
		recordPid: pid,
		currentPid: pid,
		recordStartToken: recStartToken,
		currentStartToken: procStartTokenOf(pid),
		currentArgv: procArgvTokens(pid),
		opts: ownedPidOptions(),
		hasOwnedLogFd: kind === "cloudflared" ? hasOwnedLogFd(pid) : void 0,
		pidCwdMatches: kind === "caddy" ? procCwdMatches(pid) : null
	})) {
		try {
			process.kill(pid, "SIGKILL");
			say(ctx, "warn", `[dsh-remote] orphan (pid ${pid}) ignored SIGTERM → SIGKILL`);
		} catch {}
		for (let i = 0; i < 10 && pidAlive(pid); i++) await new Promise((r) => setTimeout(r, 100));
	}
	return !pidAlive(pid);
}
async function reapOrphans(ctx) {
	const opts = ownedPidOptions();
	for (const name of ["caddy", "cloudflared"]) {
		const pid = readPid(name);
		let rec = null;
		try {
			rec = parsePidRecord(readFileSync(join(RUN_DIR, name + ".owner.json"), "utf8"));
		} catch {}
		if (pid > 0 && pidAlive(pid) && rec?.pid !== pid) rec = null;
		if (pid > 0 && pidAlive(pid)) {
			if (pid === gen.caddy?.pid || pid === gen.tunnel?.pid) continue;
			if (verifyCandidateIdentity({
				kind: name,
				recordPid: pid,
				currentPid: pid,
				recordStartToken: rec?.startToken || "",
				currentStartToken: procStartTokenOf(pid),
				currentArgv: procArgvTokens(pid),
				opts,
				hasOwnedLogFd: name === "cloudflared" ? hasOwnedLogFd(pid) : void 0,
				pidCwdMatches: name === "caddy" ? procCwdMatches(pid) : null
			})) {
				if (await terminateOwnedVerified(pid, name, ctx, "pid 记录身份匹配", rec?.startToken || "")) {
					try {
						rmSync(join(RUN_DIR, name + ".pid"), { force: true });
					} catch {}
					removeOwnerRecordIfMatch(name, pid);
				} else pushEvent("down", `孤儿 ${name} (pid ${pid}) 未能终止——保留身份记录供下次重试`);
			} else {
				try {
					if (readPid(name) === pid) {
						rmSync(join(RUN_DIR, name + ".pid"), { force: true });
						removeOwnerRecordIfMatch(name, pid);
					}
				} catch {}
				pushEvent("config", `跳过孤儿回收：pid ${pid} 身份未通过本插件核验（不杀）`);
			}
		}
	}
	let psOut = "";
	try {
		const r = spawnSync("ps", ["-eo", "pid=,command="], { encoding: "utf8" });
		if (!r.error && r.status === 0) psOut = String(r.stdout || "");
	} catch {}
	const procTable = procfsProcessTable();
	const combined = psOut && procTable ? psOut + "\n" + procTable : psOut || procTable;
	const owned = [...new Set(findOwnedPids(combined, opts))];
	let reapedCount = 0;
	for (const pid of owned) {
		if (pid === gen.caddy?.pid || pid === gen.tunnel?.pid) continue;
		const av = procArgvTokens(pid);
		const kindGuess = av && av[0] ? av[0].includes("cloudflared") ? "cloudflared" : av[0].includes("caddy") ? "caddy" : null : null;
		if (!kindGuess) {
			pushEvent("config", `候选进程 (pid ${pid}) 无法读取完整 argv——不杀`);
			continue;
		}
		const isCf = kindGuess === "cloudflared";
		if (!(isCf ? hasOwnedLogFd(pid) : procCwdMatches(pid) !== false)) {
			pushEvent("config", `无 pid 记录的候选进程 (pid ${pid}) 归属证据不足——不杀，请人工确认`);
			continue;
		}
		if (await terminateOwnedVerified(pid, isCf ? "cloudflared" : "caddy", ctx, "argv/fd 强归属匹配")) reapedCount++;
	}
	if (reapedCount > 0) await waitPortFree(GATE_PORT, 15);
	if (await portBusy(GATE_PORT) && !(gen.caddy?.pid && pidAlive(gen.caddy.pid))) throw new Error(`端口 ${GATE_PORT} 被非本插件进程占用（可能 v0.3.x 网关或未知进程在跑：请人工确认占用者后处理）— fail loud，不抢端口`);
	if (!gen.server) await waitPortFree(LOGIN_PORT);
}
function spawnHostWatchdog(ctx, g) {
	killWatchdog(g);
	const script = [
		`while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done`,
		`kill "$(cat ${JSON.stringify(join(RUN_DIR, "caddy.pid"))} 2>/dev/null)" 2>/dev/null`,
		`kill "$(cat ${JSON.stringify(join(RUN_DIR, "cloudflared.pid"))} 2>/dev/null)" 2>/dev/null`,
		`sleep 1`,
		`kill -9 "$(cat ${JSON.stringify(join(RUN_DIR, "caddy.pid"))} 2>/dev/null)" 2>/dev/null`,
		`kill -9 "$(cat ${JSON.stringify(join(RUN_DIR, "cloudflared.pid"))} 2>/dev/null)" 2>/dev/null`,
		`rm -f ${JSON.stringify(join(RUN_DIR, "caddy.pid"))} ${JSON.stringify(join(RUN_DIR, "cloudflared.pid"))} ${JSON.stringify(join(RUN_DIR, "watchdog.pid"))} ${JSON.stringify(join(RUN_DIR, "url"))}`
	].join("\n");
	try {
		g.watchdog = spawn("/bin/sh", ["-c", script], {
			detached: true,
			stdio: "ignore"
		});
		g.watchdog.on?.("error", () => {});
		g.watchdog.unref?.();
		writeFileSync(join(RUN_DIR, "watchdog.pid"), String(g.watchdog.pid));
		say(ctx, "info", `[dsh-remote] 宿主看门狗已就位（pid ${g.watchdog.pid}）`);
	} catch {}
}
function killWatchdog(g) {
	if (g.watchdog?.pid) try {
		process.kill(g.watchdog.pid, "SIGKILL");
	} catch {}
	try {
		rmSync(join(RUN_DIR, "watchdog.pid"), { force: true });
	} catch {}
	g.watchdog = null;
}
function killCfLogin() {
	if (cfLoginChild?.pid) try {
		killChild(cfLoginChild);
	} catch {}
	cfLoginChild = null;
	cfLoginUrl = "";
	try {
		rmSync(join(RUN_DIR, "cf-login.pid"), { force: true });
	} catch {}
}
function spawnCaddy(ctx, g) {
	const alive = () => fiberAlive?.() ?? false;
	if (g.caddy?.pid && pidAlive(g.caddy.pid)) return;
	const caddyfile = join(RUN_DIR, "Caddyfile");
	caddyStartedAt = Date.now();
	try {
		mkdirSync(RUN_DIR, { recursive: true });
		const tmp = caddyfile + ".tmp";
		writeFileSync(tmp, renderCaddyfile());
		renameSync(tmp, caddyfile);
	} catch (firstErr) {
		try {
			mkdirSync(RUN_DIR, { recursive: true });
			writeFileSync(caddyfile, renderCaddyfile());
		} catch (secondErr) {
			throw new Error("Caddyfile 写入失败：" + secondErr.message + "（初次错误：" + firstErr.message + "）");
		}
	}
	g.caddy = spawn(findBinary(cfg, "caddy"), [
		"run",
		"--config",
		caddyfile
	], {
		cwd: RUN_DIR,
		env: {
			...process.env,
			RC_UPSTREAM: UPSTREAM,
			RC_LOG_DIR: RUN_DIR
		},
		stdio: [
			"ignore",
			"ignore",
			"ignore"
		]
	});
	try {
		writeFileSync(join(RUN_DIR, "caddy.pid"), String(g.caddy.pid));
	} catch {}
	writeOwnerRecord("caddy", g.caddy.pid, findBinary(cfg, "caddy"), [
		"run",
		"--config",
		caddyfile
	]);
	g.caddy.on("error", (e) => {
		pushEvent("down", "caddy 启动失败：" + e.message);
		say(ctx, "error", "[dsh-remote] caddy error: " + e.message);
	});
	const child = g.caddy;
	child.on("close", () => {
		try {
			if (readPid("caddy") === child.pid) {
				rmSync(join(RUN_DIR, "caddy.pid"), { force: true });
				removeOwnerRecordIfMatch("caddy", child.pid);
			}
		} catch {}
		if (stopping) return;
		if (!alive()) return;
		if (g.caddy !== child) return;
		if (g.dead) return;
		if (Date.now() - caddyStartedAt > 6e4) gateFailStreak = 0;
		gateFailStreak += 1;
		if (stabilityTimer) {
			clearTimeout(stabilityTimer);
			timers.delete(stabilityTimer);
			stabilityTimer = null;
		}
		const reason = caddyErrorReason(join(RUN_DIR, "caddy.log")) || "密码门进程（caddy）已退出";
		lastFailReason = reason;
		if (cfg.autoRestart === false) {
			if (urlTimer) {
				clearInterval(urlTimer);
				urlTimer = null;
			}
			pushEvent("down", "caddy 退出（自动重启已关闭）");
			openIncident(ctx, reason, gateFailStreak, "密码门");
			return;
		}
		const delay = respawnDelayMs(gateFailStreak - 1);
		pushEvent("down", `密码门（caddy）退出，${Math.round(delay / 1e3)}s 后自动重拉（连续第 ${gateFailStreak} 次）`);
		openIncident(ctx, reason, gateFailStreak, "密码门");
		const t = setTimeout(() => {
			timers.delete(t);
			try {
				if (alive() && cfg.autoRestart !== false && !g.dead) spawnCaddy(ctx, g);
			} catch (e) {
				pushEvent("down", "密码门重拉异常已拦截：" + e.message);
			}
		}, delay);
		timers.add(t);
	});
}
function spawnCloudflared(ctx, g, opts = {}) {
	const alive = () => fiberAlive?.() ?? false;
	if (g.tunnel?.pid && pidAlive(g.tunnel.pid)) return;
	let bootAnnounce = opts.boot === true;
	if (urlTimer) {
		clearInterval(urlTimer);
		urlTimer = null;
	}
	const logFile = join(RUN_DIR, "cloudflared.log");
	try {
		writeFileSync(logFile, "");
	} catch {}
	let out = -1;
	try {
		out = openSync(logFile, "a");
	} catch {
		out = -1;
	}
	try {
		rmSync(join(RUN_DIR, "url"), { force: true });
	} catch {}
	const quickArgs = [
		"tunnel",
		"--url",
		TUNNEL_ENTRY,
		"--no-autoupdate",
		"--protocol",
		"http2"
	];
	g.tunnel = spawn(findBinary(cfg, "cloudflared"), quickArgs, { stdio: [
		"ignore",
		out >= 0 ? out : "ignore",
		out >= 0 ? out : "ignore"
	] });
	try {
		writeFileSync(join(RUN_DIR, "cloudflared.pid"), String(g.tunnel.pid));
	} catch {}
	writeOwnerRecord("cloudflared", g.tunnel.pid, findBinary(cfg, "cloudflared"), quickArgs);
	say(ctx, "info", `[dsh-remote] cloudflared spawning (pid ${g.tunnel.pid})`);
	const startedAt = Date.now();
	cloudflaredStartedAt = startedAt;
	let announced = "";
	let urlTimeoutFired = false;
	currentUrl = "";
	urlTimer = setInterval(() => {
		if (!child.pid || !pidAlive(child.pid)) return;
		const text = safeReadLogTail(logFile);
		const found = extractTunnelUrl(text);
		if (found) {
			const captured = applyCapturedUrl(found, lastAnnouncedUrl);
			if (announced) bootAnnounce = false;
			announced = captured.currentUrl;
			currentUrl = captured.currentUrl;
			safeWriteUrl(captured.currentUrl);
			lastFailReason = "";
			if (incident.open) {
				if (!stabilityTimer) armStabilityTimer(ctx, g);
			} else if (captured.announce) {
				lastAnnouncedUrl = captured.currentUrl;
				const event = bootAnnounce && !captured.changed ? "dshStarted" : captured.changed ? "changed" : "started";
				say(ctx, "info", `[dsh-remote] tunnel ${event}: ${captured.currentUrl}`);
				pushEvent(event, captured.currentUrl);
				sendNotifyWithRetry(ctx, event, captured.currentUrl);
			}
		} else if (!announced && !urlTimeoutFired && Date.now() - startedAt > URL_TIMEOUT_MS) {
			urlTimeoutFired = true;
			const reason = describeTunnelFailure(text) || "45s 内未拿到隧道地址（cloudflared 没能建立隧道）";
			lastFailReason = reason;
			say(ctx, "warn", `[dsh-remote] no URL within 45s — see ${logFile}`);
			pushEvent("down", "45s 内未捕获到隧道地址：" + reason);
			openIncident(ctx, reason, failStreak, "隧道", "no-url");
		}
	}, URL_POLL_MS);
	g.tunnel.on("error", (e) => {
		pushEvent("down", "cloudflared 启动失败：" + e.message);
		say(ctx, "error", "[dsh-remote] cloudflared error: " + e.message);
	});
	const child = g.tunnel;
	child.on("close", () => {
		if (out >= 0) {
			try {
				closeSync(out);
			} catch {}
			out = -1;
		}
		try {
			if (readPid("cloudflared") === child.pid) {
				rmSync(join(RUN_DIR, "cloudflared.pid"), { force: true });
				removeOwnerRecordIfMatch("cloudflared", child.pid);
			}
		} catch {}
		if (stopping) return;
		if (!alive()) return;
		if (g.tunnel !== child) return;
		if (g.dead) return;
		currentUrl = "";
		try {
			rmSync(join(RUN_DIR, "url"), { force: true });
		} catch {}
		failStreak += 1;
		if (stabilityTimer) {
			clearTimeout(stabilityTimer);
			timers.delete(stabilityTimer);
			stabilityTimer = null;
		}
		const reason = describeTunnelFailure(safeReadLogTail(logFile));
		lastFailReason = reason;
		if (cfg.autoRestart === false) {
			if (urlTimer) {
				clearInterval(urlTimer);
				urlTimer = null;
			}
			clearTunnelRespawnTimer();
			pushEvent("down", "cloudflared 退出（自动重启已关闭）" + (reason ? "：" + reason : ""));
			say(ctx, "warn", "[dsh-remote] cloudflared exited, auto-restart off");
			openIncident(ctx, reason, failStreak, "隧道");
			return;
		}
		const delay = respawnDelayMs(failStreak - 1);
		pushEvent("down", `cloudflared 退出，${Math.round(delay / 1e3)}s 后自动重拉（连续第 ${failStreak} 次）` + (reason ? "：" + reason : ""));
		openIncident(ctx, reason, failStreak, "隧道");
		armTunnelRespawn(ctx, g, delay);
	});
}
function ensureNamedTunnelReady(cfgNow, bin) {
	const tunnelName = sanitizeTunnelName(cfgNow.tunnelName || "dsh-remote") || "dsh-remote";
	if (!isValidHostname(cfgNow.tunnelHostname || "")) throw new Error("固定隧道未配置域名：先在管理页填写接入域名（如 pc.example.com）");
	if (!existsSync(cfCertPath())) throw new Error("Cloudflare 未授权：先在管理页「发起授权」（cloudflared tunnel login），授权完成后启动");
	const list = spawnSync(bin, [
		"tunnel",
		"list",
		"--output",
		"json"
	], {
		encoding: "utf8",
		timeout: 2e4
	});
	if (list.status !== 0 || !(list.stdout || "").trim()) throw new Error("cloudflared tunnel list 失败：" + (list.stderr || list.stdout || "无输出").trim().slice(0, 160));
	let entry = parseTunnelList(list.stdout).find((t) => t.name === tunnelName);
	if (!entry) {
		const created = spawnSync(bin, [
			"tunnel",
			"create",
			tunnelName
		], {
			encoding: "utf8",
			timeout: 3e4
		});
		if (created.status !== 0) throw new Error("创建 Cloudflare 隧道失败：" + (created.stderr || created.stdout || "无输出").trim().slice(0, 160));
		entry = parseTunnelList(spawnSync(bin, [
			"tunnel",
			"list",
			"--output",
			"json"
		], {
			encoding: "utf8",
			timeout: 2e4
		}).stdout || "").find((t) => t.name === tunnelName);
		if (!entry) throw new Error("隧道已创建但列表中未找到：" + tunnelName);
		pushEvent("init", "Cloudflare 隧道已创建：" + tunnelName);
	}
	const routed = spawnSync(bin, [
		"tunnel",
		"route",
		"dns",
		tunnelName,
		String(cfgNow.tunnelHostname).toLowerCase()
	], {
		encoding: "utf8",
		timeout: 3e4
	});
	if (routed.status !== 0 && !/already exists/i.test((routed.stderr || "") + (routed.stdout || ""))) throw new Error("绑定 DNS（route dns）失败：" + (routed.stderr || routed.stdout || "无输出").trim().slice(0, 160));
	const configFile = namedConfigFile();
	const body = renderNamedConfig(entry.id, join(homedir(), ".cloudflared", entry.id + ".json"), String(cfgNow.tunnelHostname).toLowerCase());
	try {
		const tmp = configFile + ".tmp";
		writeFileSync(tmp, body);
		renameSync(tmp, configFile);
	} catch {
		writeFileSync(configFile, body);
	}
	return {
		tunnelId: entry.id,
		configFile
	};
}
async function spawnNamedCloudflared(ctx, g, opts = {}) {
	const alive = () => fiberAlive?.() ?? false;
	if (g.tunnel?.pid && pidAlive(g.tunnel.pid)) return;
	let bootAnnounce = opts.boot === true;
	const tunnelName = sanitizeTunnelName(cfg.tunnelName || "dsh-remote") || "dsh-remote";
	const fixedUrl = "https://" + String(cfg.tunnelHostname || "").trim().toLowerCase();
	if (urlTimer) {
		clearInterval(urlTimer);
		urlTimer = null;
	}
	const logFile = join(RUN_DIR, "cloudflared.log");
	let out = -1;
	let args;
	try {
		args = namedTunnelArgs(ensureNamedTunnelReady(cfg, findBinary(cfg, "cloudflared")).configFile, tunnelName);
	} catch (e) {
		const reason = e.message;
		lastFailReason = reason;
		pushEvent("down", "固定隧道未能启动：" + reason);
		say(ctx, "warn", "[dsh-remote] named tunnel preflight failed: " + reason);
		if (opts.throwOnError) throw e;
		if (opts.surface !== false) openIncident(ctx, reason, failStreak, "隧道", "no-url");
		return;
	}
	try {
		writeFileSync(logFile, "");
	} catch {}
	try {
		out = openSync(logFile, "a");
	} catch {
		out = -1;
	}
	try {
		rmSync(join(RUN_DIR, "url"), { force: true });
	} catch {}
	g.tunnel = spawn(findBinary(cfg, "cloudflared"), args, { stdio: [
		"ignore",
		out >= 0 ? out : "ignore",
		out >= 0 ? out : "ignore"
	] });
	try {
		writeFileSync(join(RUN_DIR, "cloudflared.pid"), String(g.tunnel.pid));
	} catch {}
	writeOwnerRecord("cloudflared", g.tunnel.pid, findBinary(cfg, "cloudflared"), args);
	say(ctx, "info", `[dsh-remote] cloudflared (named) spawning (pid ${g.tunnel.pid}, tunnel ${tunnelName})`);
	const startedAt = Date.now();
	cloudflaredStartedAt = startedAt;
	let announced = "";
	let urlTimeoutFired = false;
	currentUrl = "";
	urlTimer = setInterval(() => {
		if (!child.pid || !pidAlive(child.pid)) return;
		const text = safeReadLogTail(logFile);
		if (logHasRegisteredConnection(text)) {
			const captured = applyCapturedUrl(fixedUrl, lastAnnouncedUrl);
			if (announced) bootAnnounce = false;
			announced = captured.currentUrl;
			currentUrl = captured.currentUrl;
			safeWriteUrl(captured.currentUrl);
			lastFailReason = "";
			if (incident.open) {
				if (!stabilityTimer) armStabilityTimer(ctx, g);
			} else if (captured.announce) {
				lastAnnouncedUrl = captured.currentUrl;
				const event = bootAnnounce && !captured.changed ? "dshStarted" : captured.changed ? "changed" : "started";
				say(ctx, "info", `[dsh-remote] tunnel ${event}: ${captured.currentUrl}`);
				pushEvent(event, captured.currentUrl);
				sendNotifyWithRetry(ctx, event, captured.currentUrl);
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
	g.tunnel.on("error", (e) => {
		pushEvent("down", "cloudflared 启动失败：" + e.message);
		say(ctx, "error", "[dsh-remote] cloudflared error: " + e.message);
	});
	const child = g.tunnel;
	child.on("close", () => {
		if (out >= 0) {
			try {
				closeSync(out);
			} catch {}
			out = -1;
		}
		try {
			if (readPid("cloudflared") === child.pid) {
				rmSync(join(RUN_DIR, "cloudflared.pid"), { force: true });
				removeOwnerRecordIfMatch("cloudflared", child.pid);
			}
		} catch {}
		if (stopping) return;
		if (!alive()) return;
		if (g.tunnel !== child) return;
		if (g.dead) return;
		currentUrl = "";
		try {
			rmSync(join(RUN_DIR, "url"), { force: true });
		} catch {}
		failStreak += 1;
		if (stabilityTimer) {
			clearTimeout(stabilityTimer);
			timers.delete(stabilityTimer);
			stabilityTimer = null;
		}
		const reason = describeTunnelFailure(safeReadLogTail(logFile));
		lastFailReason = reason;
		if (cfg.autoRestart === false) {
			if (urlTimer) {
				clearInterval(urlTimer);
				urlTimer = null;
			}
			clearTunnelRespawnTimer();
			pushEvent("down", "cloudflared 退出（自动重启已关闭）" + (reason ? "：" + reason : ""));
			say(ctx, "warn", "[dsh-remote] cloudflared exited, auto-restart off");
			openIncident(ctx, reason, failStreak, "隧道");
			return;
		}
		const delay = respawnDelayMs(failStreak - 1);
		pushEvent("down", `cloudflared 退出，${Math.round(delay / 1e3)}s 后自动重拉（连续第 ${failStreak} 次）` + (reason ? "：" + reason : ""));
		openIncident(ctx, reason, failStreak, "隧道");
		armTunnelRespawn(ctx, g, delay);
	});
}
function openIncident(ctx, reason, streak, what, kind = "exited") {
	const r = incidentOnFailure(incident, Date.now());
	incident = r.state;
	ensureIncidentWatchdog(ctx);
	if (!r.notify) {
		pushEvent("down", "持续故障中：本次不再重复通知（同一事件只推一条）");
		return;
	}
	const why = reason || (what === "密码门" ? "密码门进程退出，日志里没有更多信息（可能被系统回收）" : "隧道进程退出，日志里没有更多信息（可能被系统回收）");
	pushEvent("down", `${what}故障：${why}`);
	sendNotifyWithRetry(ctx, "down", null, {
		reason: why,
		streak,
		what: what === "密码门" ? "gate" : "tunnel",
		autoRestart: cfg.autoRestart !== false,
		kind
	});
}
function ensureIncidentWatchdog(ctx) {
	if (incidentTimer) {
		clearInterval(incidentTimer);
		timers.delete(incidentTimer);
		incidentTimer = null;
	}
	const t = setInterval(() => {
		const r = incidentOnHealthy(incident, Date.now());
		if (!r.closed) return;
		incident = r.state;
		failStreak = 0;
		gateFailStreak = 0;
		if (incidentTimer) {
			clearInterval(incidentTimer);
			timers.delete(incidentTimer);
			incidentTimer = null;
		}
		if (currentUrl && currentUrl !== lastAnnouncedUrl) {
			lastAnnouncedUrl = currentUrl;
			say(ctx, "info", `[dsh-remote] tunnel changed after incident: ${currentUrl}`);
			pushEvent("changed", currentUrl);
			sendNotifyWithRetry(ctx, "changed", currentUrl);
		}
	}, INCIDENT_WATCHDOG_MS);
	incidentTimer = t;
	timers.add(t);
}
function armStabilityTimer(ctx, g) {
	const child = g.tunnel;
	if (!child?.pid) return;
	const pid = child.pid;
	const t = setTimeout(() => {
		timers.delete(t);
		stabilityTimer = null;
		if (!incident.open) return;
		if (!pidAlive(pid)) return;
		if (g.tunnel !== child) return;
		if (child.exitCode !== null || child.signalCode !== null) return;
		if (Date.now() - cloudflaredStartedAt < STABILITY_MS) return;
		if (!g.caddy?.pid || !pidAlive(g.caddy.pid)) return;
		const url = currentUrl;
		if (!url) return;
		const r = incidentOnRecovery(incident, Date.now());
		incident = r.state;
		if (!r.notify) return;
		lastAnnouncedUrl = url;
		say(ctx, "info", `[dsh-remote] tunnel recovered: ${url}`);
		pushEvent("recovered", url);
		sendNotifyWithRetry(ctx, "recovered", url);
	}, STABILITY_MS);
	stabilityTimer = t;
	timers.add(t);
}
async function startTunnel(ctx) {
	if (gen.tunnel?.pid && pidAlive(gen.tunnel.pid) && gen.caddy?.pid && pidAlive(gen.caddy.pid)) return;
	stopping = false;
	stopInProgress = false;
	const missing = ["cloudflared", "caddy"].filter((n) => binaryMissing(n, cfg));
	if (missing.length) throw new Error("组件未安装：" + missing.join("、") + "——在管理页环境检查处「安装缺失组件」一键装好后再启动");
	await reapOrphans(ctx);
	if (!hostAlive()) throw new Error("宿主正在关停，未启动隧道");
	lastFailReason = "";
	spawnCaddy(ctx, gen);
	spawnHostWatchdog(ctx, gen);
	if (!await waitForGateListening({
		checkBusy: portBusy,
		isAlive: () => !!gen.caddy?.pid && pidAlive(gen.caddy.pid) && gen.caddy.exitCode === null && hostAlive(),
		port: GATE_PORT,
		timeoutMs: 4e3
	})) {
		killChild(gen.caddy);
		gen.caddy = null;
		stopping = false;
		throw new Error(`密码门（caddy）在超时内未能监听 ${GATE_PORT}——已取消隧道拉起，请查看 caddy 日志`);
	}
	if (gen.tunnel?.pid && pidAlive(gen.tunnel.pid)) return;
	if ((cfg.tunnelMode || "quick") === "named") await spawnNamedCloudflared(ctx, gen, { throwOnError: true });
	else spawnCloudflared(ctx, gen);
}
function stopTunnel(ctx) {
	stopInProgress = true;
	killCfLogin();
	clearTunnelRespawnTimer();
	if (urlTimer) {
		clearInterval(urlTimer);
		urlTimer = null;
	}
	if (!gen.tunnel && !gen.caddy) {
		currentUrl = "";
		stopInProgress = false;
		return;
	}
	stopping = true;
	if (urlTimer) {
		clearInterval(urlTimer);
		urlTimer = null;
	}
	if (stabilityTimer) {
		clearTimeout(stabilityTimer);
		timers.delete(stabilityTimer);
		stabilityTimer = null;
	}
	for (const t of timers) clearTimeout(t);
	timers.clear();
	if (incidentTimer) {
		clearInterval(incidentTimer);
		incidentTimer = null;
	}
	killWatchdog(gen);
	killChild(gen.caddy);
	killChild(gen.tunnel);
	gen.caddy = null;
	gen.tunnel = null;
	currentUrl = "";
	incident = newIncidentState();
	failStreak = 0;
	gateFailStreak = 0;
	for (const f of [
		"caddy.pid",
		"cloudflared.pid",
		"caddy.owner.json",
		"cloudflared.owner.json",
		"url"
	]) try {
		rmSync(join(RUN_DIR, f));
	} catch {}
	stopInProgress = false;
	pushEvent("down", "远程访问已停止（链接已失效）");
	say(ctx, "info", "[dsh-remote] tunnel + gate stopped by owner");
}
function renderCaddyfile() {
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
function apply(ctx, config = {}) {
	globalThis.__dshRemoteCtx = ctx;
	try {
		cfg = {
			...config,
			...loadSettings()
		};
	} catch (error) {
		cfg = { ...config };
		say(ctx, "error", "[dsh-remote] settings.json 读取失败，已用默认配置启动：" + error.message);
	}
	mkdirSync(RUN_DIR, { recursive: true });
	loadEvents();
	ctx.effect(() => {
		materializeCli(ctx);
		const myGen = {
			dead: false,
			caddy: null,
			tunnel: null,
			server: null,
			watchdog: null
		};
		const isAlive = () => !myGen.dead;
		const prevGen = gen;
		gen = myGen;
		fiberAlive = isAlive;
		if (prevGen && !prevGen.dead) {
			prevGen.dead = true;
			killWatchdog(prevGen);
			killChild(prevGen.caddy);
			killChild(prevGen.tunnel);
			try {
				prevGen.server?.close();
			} catch {}
		}
		const boot = async () => {
			await ensureSecrets(ctx);
			if (!isAlive()) return;
			myGen.server = startLoginServer(ctx);
			for (let attempt = 0;; attempt++) try {
				await new Promise((resolve, reject) => {
					myGen.server.once("error", reject);
					myGen.server.listen(LOGIN_PORT, "127.0.0.1", () => resolve());
				});
				break;
			} catch (e) {
				if (attempt >= 5 || !isAlive() || String(e.message).indexOf("EADDRINUSE") < 0) throw e;
				say(ctx, "warn", "[dsh-remote] 9091 暂被上一代 fiber 占用，500ms 后重试");
				await new Promise((r) => setTimeout(r, 500));
			}
			if (!isAlive()) {
				try {
					myGen.server.close();
				} catch {}
				myGen.server = null;
				return;
			}
			say(ctx, "info", `[dsh-remote] login/api listening on 127.0.0.1:${LOGIN_PORT}`);
			if (cfg.autoStart !== true) return;
			await withLifecycleLock(async () => {
				if (!isAlive()) return;
				await reapOrphans(ctx);
				if (!isAlive()) return;
				stopping = false;
				spawnCaddy(ctx, myGen);
				spawnHostWatchdog(ctx, myGen);
				if (!await waitForGateListening({
					checkBusy: portBusy,
					isAlive: () => !myGen.dead && !!myGen.caddy?.pid && pidAlive(myGen.caddy.pid) && myGen.caddy.exitCode === null,
					port: GATE_PORT,
					timeoutMs: 6e3
				}) || !isAlive()) {
					if (!isAlive()) return;
					killChild(myGen.caddy);
					myGen.caddy = null;
					pushEvent("down", "开机拉起：密码门（caddy）未在超时内监听就绪，未拉起 cloudflared");
					return;
				}
				if ((cfg.tunnelMode || "quick") === "named") await spawnNamedCloudflared(ctx, myGen, {
					boot: true,
					surface: false
				});
				else spawnCloudflared(ctx, myGen, { boot: true });
				if (myGen.tunnel?.pid && pidAlive(myGen.tunnel.pid)) {
					cfg = {
						...cfg,
						enabled: true
					};
					saveSettings();
				} else pushEvent("down", "开机拉起隧道进程未存活——保留 enabled=false 如实反映未运行");
			});
		};
		boot().catch((e) => {
			say(ctx, "error", "[dsh-remote] 启动失败：" + e.message);
			pushEvent("down", "启动失败：" + e.message);
		});
		return () => {
			myGen.dead = true;
			if (fiberAlive === isAlive) fiberAlive = null;
			const wasRunning = !!(myGen.tunnel?.pid || myGen.caddy?.pid);
			if (!shutdownNotified && wasRunning) sendNotify(ctx, "dshStopped", null, void 0, false, SHUTDOWN_NOTIFY_TIMEOUT_MS).catch(() => {});
			shutdownNotified = false;
			if (urlTimer) {
				clearInterval(urlTimer);
				urlTimer = null;
			}
			clearTunnelRespawnTimer();
			if (stabilityTimer) {
				clearTimeout(stabilityTimer);
				timers.delete(stabilityTimer);
				stabilityTimer = null;
			}
			for (const t of timers) clearTimeout(t);
			timers.clear();
			killWatchdog(myGen);
			killCfLogin();
			killChild(myGen.caddy);
			killChild(myGen.tunnel);
			try {
				myGen.server?.close();
			} catch {}
			myGen.caddy = null;
			myGen.tunnel = null;
			myGen.server = null;
			if (gen === myGen) {
				gen.caddy = null;
				gen.tunnel = null;
				gen.server = null;
				currentUrl = "";
			}
			if (incidentTimer) {
				clearInterval(incidentTimer);
				timers.delete(incidentTimer);
				incidentTimer = null;
			}
			incident = newIncidentState();
			failStreak = 0;
			gateFailStreak = 0;
			for (const f of [
				"caddy.pid",
				"cloudflared.pid",
				"caddy.owner.json",
				"cloudflared.owner.json",
				"url"
			]) try {
				rmSync(join(RUN_DIR, f));
			} catch {}
			say(ctx, "info", "[dsh-remote] tunnel + gate + login server stopped, state cleaned");
		};
	});
}
export { Config, apply, applyCapturedUrl, assertFeishuSendOk, assertWebhookOk, binaryMissing, caddyDownloadUrl, cfCertPath, cloudflaredAsset, computeRuntimePhase, currentTunnelKind, describeTunnelFailure, ensureNamedTunnelReady, explainFeishuError, extractFeishuLogId, extractLoginUrl, extractTunnelUrl, findOwnedPids, formatMachineLine, incidentOnFailure, incidentOnHealthy, incidentOnRecovery, inject, isTunnelLabel, isValidHostname, logHasRegisteredConnection, maskIp, matchesOwnedKind, materializeCli, namedConfigFile, namedTunnelArgs, newIncidentState, parsePidRecord, parseProcStat, parseTunnelList, renderCaddyfile, renderNamedConfig, resolveNotifyTarget, resolveToggleTarget, respawnDelayMs, safeReadLogTail, safeWriteUrl, sanitizeTunnelName, signSession, verifyCandidateIdentity, verifySession, waitForGateListening };
