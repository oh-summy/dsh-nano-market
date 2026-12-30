import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import z from "@deepseek-ai/schemastery";
// src/index.ts
const inject = [];
const Config = z.object({});
const SELF = "@oh-summy/nano-market";
const WAIT_PLUGIN_MANAGER_MS = 6e4;
const WAIT_STEP_MS = 3e3;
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
	const wanted = (bundles || []).filter((b) => b && b.name && b.name !== SELF && !b.installed && b.installTarget?.spec);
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
