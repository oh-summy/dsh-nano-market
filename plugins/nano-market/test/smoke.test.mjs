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
  for (const plugin of index.plugins) {
    const ours = snapshot.entries.find((entry) => entry.name === plugin.name);
    assert.ok(ours, `${plugin.name} must be in the snapshot`);
    for (const version of plugin.versions) {
      const expected = marketInstallTarget(plugin.name, version);
      const mine = ours.versions.find((item) => item.version === version.version);
      assert.ok(mine, `${plugin.name}@${version.version} must be in the snapshot`);
      assert.equal(mine.install.spec, expected.spec);
      assert.equal(mine.install.registry, expected.registry);
      // 我们的换算与官方一致（两个方向都比，避免只有快照对、换算错）
      assert.equal(installTarget(plugin.name, version).spec, expected.spec);
      // 官方数据模型：update 资格是宿主对「已安装」算出的布尔，由实时数据携带；
      // 快照（首屏、无 installation）不携带 update——双事实源已按审查意见移除。
      assert.equal(mine.update, undefined, "快照不该携带 update 字段（实时路径才有时序正确的资格）");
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

test("the read-failure state keeps controls in place, says it once, and offers a retry", () => {
  const source = readFileSync(join(pkgDir, "client-src/client.js"), "utf8");
  // 长解释只在横幅里出现一次（读取失败时不再闪「未安装」，开关保持原位）
  assert.match(source, /t\("unknownState"\)/);
  // 开关单一渲染，无「状态未知」占位分支（负责人 2026-11-23：进页即插件+开关，不留占位）
  assert.doesNotMatch(source, /status === "unknown"\s*\n\s*\? jsx\(P\.Switch/);
  // 锁定条件单一实现（market-logic 的 switchLockedOut）：读取失败/未装入/宿主内置/只读/忙碌都不得操作
  assert.match(source, /switchLockedOut\(\{ working, locked, status, readFailed, fresh: bundlesFresh \}\)/);
  assert.match(source, /disabled: working \|\| !marketFresh/);
  // 横幅带重试入口，且重试有进行中文案
  assert.match(source, /nmk-retry/);
  assert.match(source, /t\("retrying"\)/);
  // 图标加载失败回退宿主默认图形，不留碎图
  assert.match(source, /onError: \(\) => setFailed\(true\)/);
});

test("bundle patch inserts the plugin without a second enable switch", () => {
  const patch = readFileSync(join(pkgDir, "cordis.patch.yml"), "utf8");
  assert.match(patch, /name: "@oh-summy\/nano-market"/);
  assert.doesNotMatch(patch, /enabled:/);
});
