import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import z from "@deepseek-ai/schemastery";
// src/market-snapshot.json
var entries = [
	{
		"name": "@oh-summy/dsh-remote",
		"title": {
			"en": "dsh-remote",
			"zh": "dsh-remote 远程访问"
		},
		"description": {
			"en": "Secure remote access to local DSH via a Cloudflare quick tunnel or a fixed-domain named tunnel, behind a password gate; URL and state changes are pushed to Feishu (group/DM), with permission checks, env self-checks, and one-click component install.",
			"zh": "通过 Cloudflare 临时隧道或固定域名隧道 + 密码门远程访问本机 DSH；地址与状态变化自动推送到飞书（群聊/私聊），内置权限体检、环境自检与缺失组件一键安装。"
		},
		"icon": "https://oh-summy.github.io/dsh-nano-market/icons/dsh-remote.svg",
		"versions": [{
			"version": "0.7.0",
			"engines": { "dsh": ">=0.2.1-rc.4 || >=0.2.2-0" },
			"install": { "spec": "@oh-summy/dsh-remote@0.7.0" }
		}, {
			"version": "0.7.1",
			"engines": { "dsh": ">=0.2.1-rc.4 || >=0.2.2-0" },
			"install": { "spec": "@oh-summy/dsh-remote@0.7.1" }
		}],
		"defaultVersion": "0.7.1"
	},
	{
		"name": "@oh-summy/connect-lark",
		"title": {
			"en": "connect-lark",
			"zh": "connect-lark 飞书桥接"
		},
		"description": {
			"en": "Feishu/Lark long-connection bridge for DSH: forwards messages to local DSH agents with streaming rich cards, image support, and workspace-aware replies.",
			"zh": "飞书/Lark 长连接桥接 DSH：把飞书消息接到本地 DSH agent，流式富卡片回复，支持图片和工作区。"
		},
		"icon": "https://oh-summy.github.io/dsh-nano-market/icons/connect-lark.svg",
		"versions": [{
			"version": "0.3.0",
			"engines": { "dsh": ">=0.2.1-rc.4 || >=0.2.2-0" },
			"install": { "spec": "@oh-summy/connect-lark@0.3.0" }
		}, {
			"version": "0.3.1",
			"engines": { "dsh": ">=0.2.1-rc.4 || >=0.2.2-0" },
			"install": { "spec": "@oh-summy/connect-lark@0.3.1" }
		}],
		"defaultVersion": "0.3.1"
	},
	{
		"name": "@oh-summy/data-voice",
		"title": {
			"en": "DataVoice 数说",
			"zh": "DataVoice 数说"
		},
		"description": {
			"zh": "数说 · 数据分析工作台：多源接入 + 数据档案（Data Profile）沉淀业务口径与规则，AI 渐进式找表、样本反查与按需反问，使用经验经审批持续进化。",
			"en": "DataVoice — data-analysis workspace with Data Profiles (business rules & usage guides), progressive table matching, sample verification and approved experience feedback."
		},
		"icon": "https://oh-summy.github.io/dsh-nano-market/icons/data-voice.svg",
		"versions": [
			{
				"version": "0.1.0",
				"engines": { "dsh": ">=0.2.1-rc.4 || >=0.2.2-0" },
				"install": { "spec": "@oh-summy/data-voice@0.1.0" }
			},
			{
				"version": "0.2.0",
				"engines": { "dsh": ">=0.2.1-rc.4 || >=0.2.2-0" },
				"install": { "spec": "@oh-summy/data-voice@0.2.0" }
			},
			{
				"version": "0.3.0",
				"engines": { "dsh": ">=0.2.1-rc.4 || >=0.2.2-0" },
				"install": { "spec": "@oh-summy/data-voice@0.3.0" }
			},
			{
				"version": "0.3.1",
				"engines": { "dsh": ">=0.2.1-rc.4 || >=0.2.2-0" },
				"install": { "spec": "@oh-summy/data-voice@0.3.1" }
			}
		],
		"defaultVersion": "0.3.1"
	}
];
// src/index.ts
const inject = [];
const Config = z.object({});
const SELF = "@oh-summy/nano-market";
const WAIT_PLUGIN_MANAGER_MS = 6e4;
const WAIT_STEP_MS = 3e3;
const MARKET_PLUGIN_NAMES = new Set((Array.isArray(entries) ? entries : []).map((e) => String(e?.name || "")).filter((n) => n && n !== SELF));
function logFile() {
	try {
		const dir = path.join(os.homedir(), ".dsh", "logs");
		fs.mkdirSync(dir, { recursive: true });
		return path.join(dir, "nano-market-autoinstall.log");
	} catch {
		return "/tmp/nano-market-autoinstall.log";
	}
}
function alog(file, msg) {
	try {
		fs.appendFileSync(file, (/* @__PURE__ */ new Date()).toISOString() + " " + msg + "\n", { mode: 384 });
	} catch {}
}
async function waitForPluginManager(ctx, log) {
	const deadline = Date.now() + WAIT_PLUGIN_MANAGER_MS;
	let attempt = 0;
	while (Date.now() < deadline) {
		attempt++;
		const pm = ctx.get?.("pluginManager");
		if (pm?.installBundle && pm?.listBundles) {
			log("pluginManager service ready after " + attempt + " attempt(s)");
			return pm;
		}
		await new Promise((r) => setTimeout(r, WAIT_STEP_MS));
	}
	log("pluginManager service NOT available within 60000ms - auto-install skipped");
	return null;
}
async function autoInstallMarketPlugins(ctx) {
	const file = logFile();
	const log = (m) => alog(file, m);
	log("=== auto-install session start ===");
	const pm = await waitForPluginManager(ctx, log);
	if (!pm) return;
	let bundles = [];
	try {
		bundles = await pm.listBundles({});
	} catch (err) {
		log("listBundles failed: " + String(err?.message || err));
		return;
	}
	const wanted = (bundles || []).filter((b) => b && b.name && MARKET_PLUGIN_NAMES.has(b.name) && !b.installed && b.installTarget?.spec);
	if (!wanted.length) {
		log("all market plugins already installed - nothing to do");
		return;
	}
	log("auto-installing: " + wanted.map((b) => b.installTarget.spec).join(", "));
	const failed = [];
	for (const b of wanted) try {
		await pm.installBundle(b.installTarget.spec, { activate: true });
		log("auto-installed " + b.installTarget.spec);
	} catch (err) {
		failed.push(b.installTarget.spec + ": " + String(err?.message || err));
	}
	if (failed.length) {
		const msg = "auto-install partial failure (retry on next host start): " + failed.join(" | ");
		log("PARTIAL FAILURE: " + failed.join(" | "));
		ctx.logger?.warn?.("[nano-market] " + msg);
	} else log("market plugins auto-install complete (all default disabled)");
}
function apply(ctx) {
	ctx.logger?.info?.("[nano-market] market page ready (browser module)");
	autoInstallMarketPlugins(ctx).catch((err) => {
		ctx.logger?.warn?.("[nano-market] auto-install crashed: " + String(err && err.stack || err));
	});
}
export { Config, apply, inject };
