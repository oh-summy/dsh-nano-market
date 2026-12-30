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
//
// 可观测性：自动安装全程追加写入独立日志文件（~/.dsh/logs/nano-market-autoinstall.log，
// 0600），不依赖宿主 logger 的去向，实测与排障都有确定可见的记录。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import z from "@deepseek-ai/schemastery";
import marketSnapshot from "./market-snapshot.json" with { type: "json" };

type AnyCtx = any;

export const inject = [] as const;

// 空 schema：插件没有服务端配置项。cordis 会调用 Config 的标准校验接口，
// 所以这里必须给出 schemastery schema，不能省略。
export const Config = z.object({});

const SELF = "@oh-summy/nano-market";
const WAIT_PLUGIN_MANAGER_MS = 60000;
const WAIT_STEP_MS = 3000;

// Issue #100 预发实测修正：listBundles 返回的是宿主【全部】bundle（含官方可选组件），
// 直接过滤会越界安装宿主组件。自动安装的清单必须限定为本市场注册的插件
// （构建期内嵌快照的 entries 名单；版本仍取宿主实时 installTarget.spec 保证最新）。
const MARKET_PLUGIN_NAMES: ReadonlySet<string> = new Set(
  (Array.isArray(marketSnapshot?.entries) ? marketSnapshot.entries : [])
    .map((e: any) => String(e?.name || ""))
    .filter((n: string) => n && n !== SELF)
);

function logFile(): string {
  try {
    const dir = path.join(os.homedir(), ".dsh", "logs");
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, "nano-market-autoinstall.log");
  } catch { return "/tmp/nano-market-autoinstall.log"; }
}

function alog(file: string, msg: string): void {
  try {
    fs.appendFileSync(file, new Date().toISOString() + " " + msg + "\n", { mode: 0o600 });
  } catch { /* 日志失败绝不影响主流程 */ }
}

async function waitForPluginManager(ctx: AnyCtx, log: (m: string) => void): Promise<any> {
  const deadline = Date.now() + WAIT_PLUGIN_MANAGER_MS;
  let attempt = 0;
  while (Date.now() < deadline) {
    attempt++;
    const pm: any = ctx.get?.("pluginManager");
    if (pm?.installBundle && pm?.listBundles) {
      log("pluginManager service ready after " + attempt + " attempt(s)");
      return pm;
    }
    await new Promise((r) => setTimeout(r, WAIT_STEP_MS));
  }
  log("pluginManager service NOT available within " + WAIT_PLUGIN_MANAGER_MS + "ms - auto-install skipped");
  return null;
}

async function autoInstallMarketPlugins(ctx: AnyCtx): Promise<void> {
  const file = logFile();
  const log = (m: string) => alog(file, m);
  log("=== auto-install session start ===");
  const pm: any = await waitForPluginManager(ctx, log);
  if (!pm) return;
  let bundles: Array<any> = [];
  try {
    bundles = await pm.listBundles({});
  } catch (err) {
    log("listBundles failed: " + String((err as Error)?.message || err));
    return;
  }
  const wanted = (bundles || []).filter((b) =>
    b && b.name && MARKET_PLUGIN_NAMES.has(b.name) && !b.installed && b.installTarget?.spec
  );
  if (!wanted.length) {
    log("all market plugins already installed - nothing to do");
    return;
  }
  log("auto-installing: " + wanted.map((b) => b.installTarget.spec).join(", "));
  const failed: string[] = [];
  for (const b of wanted) {
    try {
      await pm.installBundle(b.installTarget.spec, { activate: true });
      log("auto-installed " + b.installTarget.spec);
    } catch (err) {
      failed.push(b.installTarget.spec + ": " + String((err as Error)?.message || err));
    }
  }
  if (failed.length) {
    const msg = "auto-install partial failure (retry on next host start): " + failed.join(" | ");
    log("PARTIAL FAILURE: " + failed.join(" | "));
    ctx.logger?.warn?.("[nano-market] " + msg);
  } else {
    log("market plugins auto-install complete (all default disabled)");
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
