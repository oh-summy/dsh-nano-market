import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, "..");

test("package exposes a web client module for the market tab", () => {
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  assert.equal(pkg.name, "@oh-summy/nano-market");
  assert.equal(pkg.dsh.client?.platform, "web");
  assert.equal(pkg.exports["./client"], "./lib/client.js");
  assert.ok(pkg.keywords.includes("dsh"));
  assert.ok(pkg.keywords.includes("dsh-plugin"));
  assert.match(pkg.scripts.build, /build-client.mjs/);
});

test("client registers the Nano Market tab with the host-provided props", () => {
  const source = readFileSync(join(pkgDir, "client-src/client.js"), "utf8");
  assert.match(source, /ctx\.slots\.inject\("plugins\.tab"/);
  assert.match(source, /id: "nano-market"/);
  assert.match(source, /label: \(\) => t\("title"\)/);
  // host props: update + openPackage（安装入口已按负责人模型移除：装 Nano Market = 全部插件就位）
  assert.match(source, /props\.update\(/);
  assert.match(source, /props\.openPackage\(/);
  assert.match(source, /props\.openPage\(detailPageKey\(/, "支持 openPage 的宿主必须在 Nano Market 页签内打开详情而不是直接跳「我的」");
  assert.match(source, /props\.update\(hostGitTarget\)|props\.update\(/);
  assert.match(source, /pluginManager\.updateBundle\(/, "npm registry 更新走宿主官方 updateBundle RPC");
  assert.doesNotMatch(source, /props\.install\(/, "不得再有安装入口");
  // lifecycle actions go through the host pluginManager
  assert.match(source, /pluginManager\.setBundleEnabled/);
  assert.match(source, /pluginManager\.setBundleEnabled/);
  // the market index is this market's own published index
  assert.match(source, /oh-summy\.github\.io\/dsh-nano-market\/index\.json/);
});

test("listBundles goes through the cross-host signature compat helper (负责人 2026-12-18：兼容 DSH 升级最新版)", () => {
  const source = readFileSync(join(pkgDir, "client-src/client.js"), "utf8");
  // 新宿主（0.3.0-rc.3+ gateway 参数个数硬校验）必须传 1 个实参；旧宿主（0.2.x，0 参声明）靠回退。
  assert.match(source, /async function listBundlesCompat\(remote\)/);
  assert.match(source, /listBundles\(\{\}\)/);
  assert.match(source, /argument\(s\)/);
  // 调用点一律走兼容函数，不得再有裸调用
  assert.doesNotMatch(source, /await ctx\.remote\.pluginManager\.listBundles\(\)/);
});

test("the tab paints from a bundled market snapshot, so the first paint needs no network", () => {
  const snapshot = JSON.parse(readFileSync(join(pkgDir, "src/market-snapshot.json"), "utf8"));
  assert.ok(Array.isArray(snapshot.entries));
  assert.ok(snapshot.entries.length > 0, "the snapshot must carry this market's entries");
  for (const entry of snapshot.entries) {
    assert.ok(entry.name, "every entry needs its package name");
    assert.ok(entry.title, "every entry needs a title");
    assert.ok(entry.versions.length > 0, "every entry needs at least one version");
    // 安装规格必须是钉死的 commit（git 源）或 registry 精确版本（npm 源 @scope/name@X.Y.Z），不能是浮动 tag
    const spec = entry.versions[0].install.spec;
    assert.ok(
      /^git\+https:\/\/[^#]+#[0-9a-f]{40}(\&path:\/.+)?$/.test(spec) || /^@[^/]+\/[^@]+@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(spec),
      `unexpected install spec: ${spec}`,
    );
  }
  // the built client inlines it
  const built = readFileSync(join(pkgDir, "lib/client.js"), "utf8");
  assert.match(built, /const MARKET_SNAPSHOT = /);
  assert.ok(built.includes(snapshot.entries[0].name), "the built client must carry the snapshot entries");
});

test("the snapshot's install specs match the official market derivation", async () => {
  // 比的是快照文件里已经存下的规格（而不是当场算一遍就算数）——
  // 快照被改坏时这条必须红。
  const { installTarget } = await import("../scripts/install-target.mjs");
  const { marketInstallTarget } = await import("@deepseek-ai/dsh-plugin-market-index");
  const snapshot = JSON.parse(readFileSync(join(pkgDir, "src/market-snapshot.json"), "utf8"));
  const index = JSON.parse(readFileSync(join(pkgDir, "../../dist/index.json"), "utf8"));
  // 1) 快照里已存下的条目与版本，规格必须与官方推导完全一致（快照被改坏时这条必红）。
  //    注意：离线快照按发版周期刷新，npm 刚发的新版本允许尚未进离线快照（在线首刷会补齐），
  //    因此绝不要求实时 index 里的每个新版本都存在于旧快照（否则每次发版后 publish.yml 必卡红）。
  for (const entry of snapshot.entries) {
    const livePlugin = index.plugins.find((plugin) => plugin.name === entry.name);
    for (const mine of entry.versions) {
      assert.equal(mine.update, undefined, "快照不该携带 update 字段（实时路径才有时序正确的资格）");
      const liveVersion = livePlugin && (livePlugin.versions || []).find((item) => item.version === mine.version);
      if (!liveVersion) continue; // npm 后续废弃/移除的历史版本不影响离线快照首屏兼容
      const expected = marketInstallTarget(entry.name, liveVersion);
      assert.equal(mine.install.spec, expected.spec, "快照存下的 install.spec 与官方推导不一致");
      assert.equal(mine.install.registry, expected.registry);
      assert.equal(installTarget(entry.name, liveVersion).spec, expected.spec);
    }
  }
  // 2) 用实时 index（含刚发布的新版本）校验 installTarget 换算器本身与官方 marketInstallTarget 100% 一致。
  for (const plugin of index.plugins) {
    for (const version of plugin.versions) {
      const expected = marketInstallTarget(plugin.name, version);
      assert.equal(installTarget(plugin.name, version).spec, expected.spec);
      assert.equal(installTarget(plugin.name, version).registry, expected.registry);
    }
  }
});

test("the tab uses the host's own components and tokens, not a look of its own", () => {
  const source = readFileSync(join(pkgDir, "client-src/client.js"), "utf8");
  // host primitives: the same switch, tag, button and default artwork the
  // host's own plugin list uses
  assert.match(source, /P\.Switch/);
  assert.match(source, /P\.Tag/);
  assert.match(source, /P\.Button/);
  assert.match(source, /P\.PluginArtworkDefault/);
  // host design tokens, not hard-coded colours
  assert.match(source, /--dsw-alias-label-primary/);
  assert.match(source, /--dsw-radius-xl/);
  // children live in props.children (this runtime ignores a third array argument)
  assert.doesNotMatch(source, /jsx[s]?\([^)]*\},\s*\[/);
});

test("the four bundle-read states never fake an OFF switch or an uninstalled plugin, and offer a retry", () => {
  const source = readFileSync(join(pkgDir, "client-src/client.js"), "utf8");
  // 四态单一事实源：bundlesState ∈ loading/ready/stale/unknown；缓存只给 stale 视觉水合。
  assert.match(source, /const \[bundlesState, setBundlesState\] = useState/);
  assert.match(source, /const bundlesFresh = bundlesState === "ready"/);
  assert.doesNotMatch(source, /bundlesLoaded|setBundlesFresh/);
  assert.doesNotMatch(source, /stateKnown:/, "旧 stateKnown 布尔已删除（不能用 entries 缓存冒充 bundles 已知）");
  // loading / unknown / stale 走中性占位 (stateControl)，只有 ready 才渲染 Switch。
  assert.match(source, /const switchEl = ready\s*\n\s*\? jsx\(P\.Switch/);
  assert.match(source, /stateControl\(\{ t, bundlesState, status, pending: bundlesPending, retrying: refreshing, onRetry \}\)/);
  assert.match(source, /data-bundles-state/);
  assert.match(source, /t\("stateLoading"\)/);
  assert.match(source, /t\("stateUnknown"\)/);
  assert.match(source, /t\("stateStale"\)/);
  assert.match(source, /t\("stateStaleHint"\)/);
  // 长解释只在横幅里出现一次（读取失败时不再闪「未安装」）
  assert.match(source, /t\("unknownState"\)/);
  // 旧契约「任何状态都渲染同一个 Switch，unknown 时 disabled 变灰」已按 #37 验收标准删除：
  // checked:false 的禁用开关会被读成 OFF；改为不渲染 Switch（见上）/ 不渲染「未安装」。
  assert.doesNotMatch(source, /status === "unknown"\s*\n\s*\? jsx\(P\.Switch/);
  assert.doesNotMatch(source, /status === "unknown"\s*\n\s*\? jsx\(P\.Switch[\s\S]*disabled: switchLockedOut/);
  // 锁定条件单一实现（market-logic 的 switchLockedOut）：只有 ready 才可能解锁（state !== ready 一律锁）。
  assert.match(source, /switchLockedOut\(\{ working, locked, status, state: bundlesState \}\)/);
  assert.doesNotMatch(source, /readFailed/);
  // 列表与详情的更新门控：本轮市场索引 + 本机清单都 ready 才放行。
  assert.match(source, /disabled: working \|\| !marketFresh \|\| !ready/);
  assert.match(source, /disabled: working \|\| busy !== "" \|\| bundlesPending \|\| !marketFresh \|\| !ready/);
  assert.match(source, /disabled: working \|\| busy !== "" \|\| !ready/);
  // 横幅带重试入口，且重试有进行中文案
  assert.match(source, /nmk-retry/);
  assert.match(source, /t\("retrying"\)/);
  // 图标加载失败回退宿主默认图形，不留碎图
  assert.match(source, /onError: \(\) => setFailed\(true\)/);
});

test("zh and en dictionaries expose the exact same key set (including the four-state copy)", () => {
  const source = readFileSync(join(pkgDir, "client-src/client.js"), "utf8");
  const keys = (name) => {
    const block = source.match(new RegExp("const " + name + " = \\{([\\s\\S]*?)\\n\\};"))[1];
    return [...block.matchAll(/^\s{2}([A-Za-z0-9_]+):/gm)].map((m) => m[1]).sort();
  };
  const zhKeys = keys("zh");
  const enKeys = keys("en");
  assert.deepEqual(zhKeys, enKeys);
  for (const key of ["stateLoading", "stateUnknown", "stateStale", "stateStaleHint", "stateStaleEnabled", "stateStaleOff", "stateStaleNotInstalled"]) {
    assert.ok(zhKeys.includes(key), "missing dictionary key: " + key);
  }
});

test("bundle patch inserts the plugin without a second enable switch", () => {
  const patch = readFileSync(join(pkgDir, "cordis.patch.yml"), "utf8");
  assert.match(patch, /name: "@oh-summy\/nano-market"/);
  assert.doesNotMatch(patch, /enabled:/);
});
