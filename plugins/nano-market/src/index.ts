// @oh-summy/nano-market — 市场插件管理页。
//
// 页面本身完全在浏览器端（client-src/client.js）：Plugins 页的「Nano Market」页签
// 列出本市场注册的插件，并提供安装 / 启用 / 停用 / 卸载。
//
// 服务端（本文件）只做一件事：**装 Nano Market 时自动把本市场全部插件装进宿主**
// （Issue #100）。各插件 bundle 层默认 enabled:false——装好即关闭，用户在 DSH 标准
// 「已安装」页自行启用（宿主原生开关，与 Nano Market 页签开关同一套 RPC）。
// 版本用宿主实时算好的 installTarget.spec（永远最新可装版本，不依赖内嵌快照）。
// 幂等：只装未安装的；单个失败不影响其余，失败留待下次宿主启动重试。
type AnyCtx = any;

export const inject = [] as const;

import z from "@deepseek-ai/schemastery";

// 空 schema：插件没有服务端配置项。cordis 会调用 Config 的标准校验接口，
// 所以这里必须给出 schemastery schema，不能省略。
export const Config = z.object({});

const SELF = "@oh-summy/nano-market";

async function autoInstallMarketPlugins(ctx: AnyCtx): Promise<void> {
  const pm: any = ctx.get?.("pluginManager");
  if (!pm?.installBundle || !pm?.listBundles) {
    ctx.logger?.warn?.("[nano-market] pluginManager service unavailable - auto-install skipped");
    return;
  }
  const bundles: Array<any> = await pm.listBundles({});
  const wanted = (bundles || []).filter((b) =>
    b && b.name && b.name !== SELF && !b.installed && b.installTarget?.spec
  );
  if (!wanted.length) return;
  ctx.logger?.info?.(
    "[nano-market] auto-installing market plugins (default disabled): "
    + wanted.map((b) => b.installTarget.spec).join(", ")
  );
  const failed: string[] = [];
  for (const b of wanted) {
    try {
      await pm.installBundle(b.installTarget.spec, { activate: true });
      ctx.logger?.info?.("[nano-market] auto-installed " + b.installTarget.spec);
    } catch (err) {
      failed.push(b.installTarget.spec + ": " + (err as Error).message);
    }
  }
  if (failed.length) {
    ctx.logger?.warn?.("[nano-market] auto-install partial failure (retry on next host start): " + failed.join("; "));
  } else {
    ctx.logger?.info?.("[nano-market] market plugins auto-install complete (all default disabled)");
  }
}

export function apply(ctx: AnyCtx): void {
  ctx.logger?.info?.("[nano-market] market page ready (browser module)");
  // Issue #100：装 Nano Market = 自动装入本市场全部插件（bundle 层默认关闭）。
  // 后台执行，绝不阻塞插件装载；失败留待下次宿主启动重试。
  void autoInstallMarketPlugins(ctx).catch((err) => {
    ctx.logger?.warn?.("[nano-market] auto-install crashed: " + String((err && err.stack) || err));
  });
}
