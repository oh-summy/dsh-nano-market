import z from "@deepseek-ai/schemastery";
// src/index.ts
const inject = [];
const Config = z.object({});
const SELF = "@oh-summy/nano-market";
async function autoInstallMarketPlugins(ctx) {
	const pm = ctx.get?.("pluginManager");
	if (!pm?.installBundle || !pm?.listBundles) {
		ctx.logger?.warn?.("[nano-market] pluginManager service unavailable - auto-install skipped");
		return;
	}
	const wanted = (await pm.listBundles({}) || []).filter((b) => b && b.name && b.name !== SELF && !b.installed && b.installTarget?.spec);
	if (!wanted.length) return;
	ctx.logger?.info?.("[nano-market] auto-installing market plugins (default disabled): " + wanted.map((b) => b.installTarget.spec).join(", "));
	const failed = [];
	for (const b of wanted) try {
		await pm.installBundle(b.installTarget.spec, { activate: true });
		ctx.logger?.info?.("[nano-market] auto-installed " + b.installTarget.spec);
	} catch (err) {
		failed.push(b.installTarget.spec + ": " + err.message);
	}
	if (failed.length) ctx.logger?.warn?.("[nano-market] auto-install partial failure (retry on next host start): " + failed.join("; "));
	else ctx.logger?.info?.("[nano-market] market plugins auto-install complete (all default disabled)");
}
function apply(ctx) {
	ctx.logger?.info?.("[nano-market] market page ready (browser module)");
	autoInstallMarketPlugins(ctx).catch((err) => {
		ctx.logger?.warn?.("[nano-market] auto-install crashed: " + String(err && err.stack || err));
	});
}
export { Config, apply, inject };
