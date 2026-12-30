// market-logic 行为级测试：归一化保留宿主更新资格 → updateTarget 选择规则 →
// 更新载荷构造（PluginTabUpdate）。直接 import 源文件（纯逻辑，无 React/宿主依赖）——
// 构建（build-client.mjs）把同一份实现拼进客户端包体，两条消费路径、一份实现。
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeEntry, normalizeEntries, SELF_PACKAGE, updateTarget, updatePayloadOf, presentedVersion, parseEntriesCache, parseBundlesCache, STATE_CACHE_TTL, switchLockedOut, bundleStatusOf } from "../client-src/market-logic.js";

// 宿主实时数据形态：版本对象由宿主 listing 计算 update 资格（布尔），
// install.spec 是「pin 到完整 commit 的 git spec」（git 源）。
const hostVersion = (over = {}) => ({
  version: "0.4.0",
  engines: { dsh: ">=0.2.1-rc.4" },
  install: { spec: "git+https://github.com/oh-summy/dsh-nano-market.git#43f45eff17577fa4208d96c0a424c2042c85d781" },
  update: true,
  ...over,
});
const hostEntry = (versions, over = {}) => ({
  name: "@oh-summy/dsh-remote",
  title: { en: "dsh-remote" },
  description: { en: "remote access" },
  defaultVersion: versions[0]?.version,
  versions,
  installation: { status: "update-available" },
  ...over,
});

test("normalizeEntries：过滤市场自身条目（管理页不重复列出 Nano Market）", () => {
  const raws = [
    hostEntry([hostVersion()], { name: "@oh-summy/dsh-remote" }),
    hostEntry([hostVersion()], { name: "@oh-summy/nano-market" }),
    hostEntry([hostVersion()], { name: "@oh-summy/connect-lark" }),
    null,
  ];
  const entries = normalizeEntries(raws);
  assert.deepEqual(entries.map((e) => e.name), ["@oh-summy/dsh-remote", "@oh-summy/connect-lark"],
    "市场自身（@oh-summy/nano-market）必须被过滤；其它条目与 null 容错不受影响");
  assert.equal(SELF_PACKAGE, "@oh-summy/nano-market", "SELF_PACKAGE 常量是本修复的锚点");
});

test("normalizeEntry：保留宿主的 update 资格布尔与 install 规格（P0-1 回归）", () => {
  const raw = hostEntry([hostVersion()]);
  const entry = normalizeEntry(raw);
  assert.equal(entry.versions[0].update, true, "update 资格必须存活（此前被归一化丢弃=按钮永不可达）");
  assert.equal(entry.versions[0].install.spec, raw.versions[0].install.spec);
  assert.equal(entry.installation.status, "update-available");
  assert.equal(normalizeEntries([raw])[0].versions[0].update, true);
});

test("updateTarget：presented 可更新时优先返回", () => {
  const entry = hostEntry([hostVersion({ version: "0.4.0" })]);
  const target = updateTarget(entry);
  assert.equal(target.version, "0.4.0");
});

test("updateTarget：presented 不可更新时找第一个稳定可更新版本，跳过预发布", () => {
  const entry = hostEntry([
    hostVersion({ version: "0.5.0-rc.1", update: false }),
    hostVersion({ version: "0.4.0", update: true }),
  ]);
  const target = updateTarget(entry);
  assert.equal(target.version, "0.4.0", "预发布与不可更新版本被跳过");
});

test("updateTarget：兼容性不满足的版本不可更新", () => {
  const entry = hostEntry([
    hostVersion({ version: "0.4.0", compatibility: { compatible: false } }),
  ]);
  assert.equal(updateTarget(entry), undefined);
});

test("updateTarget：update 资格缺失（如 npm 源）→ undefined（不渲染按钮）", () => {
  const npmEntry = hostEntry([{ version: "1.2.0", install: { spec: "some-plugin@1.2.0", registry: "https://registry.npmjs.org" } }]);
  delete npmEntry.versions[0].update;
  assert.equal(updateTarget(npmEntry), undefined, "npm 源不该进入 openGitUpdate");
});

test("updatePayloadOf：严格构造 PluginTabUpdate（spec 取 install.spec，官方同款）", () => {
  const entry = normalizeEntry(hostEntry([hostVersion()]));
  assert.deepEqual(updatePayloadOf(entry), {
    packageName: "@oh-summy/dsh-remote",
    version: "0.4.0",
    spec: "git+https://github.com/oh-summy/dsh-nano-market.git#43f45eff17577fa4208d96c0a424c2042c85d781",
  });
});

test("updatePayloadOf：无资格 / 无 install 规格 → null（不渲染按钮）", () => {
  assert.equal(updatePayloadOf(normalizeEntry(hostEntry([hostVersion({ update: false })]))), null);
  const noInstall = hostEntry([hostVersion()]);
  delete noInstall.versions[0].install;
  assert.equal(updatePayloadOf(normalizeEntry(noInstall)), null, "没有可执行规格就没有载荷");
});

test("updatePayloadOf：update 为对象（错误的旧数据形状）→ 仍拒绝（spec 取 install.spec，不读 update.spec）", () => {
  const entry = normalizeEntry(hostEntry([hostVersion({ update: { spec: "should-not-be-read" } })]));
  const payload = updatePayloadOf(entry);
  assert.equal(payload.spec, "git+https://github.com/oh-summy/dsh-nano-market.git#43f45eff17577fa4208d96c0a424c2042c85d781");
});
// ---------- 首屏状态缓存校验（审查 P1-3 回归） ----------
const validCache = () => ({
  entries: [{ name: "@oh-summy/dsh-remote", versions: [{ version: "0.4.0" }] }],
  bundles: { "@oh-summy/dsh-remote": { installed: true, enabled: true } },
  savedAt: Date.now() - 1000,
});

test("parseEntriesCache：结构完整且在 TTL 内才有效", () => {
  const now = Date.now();
  const valid = { entries: [{ name: "@oh-summy/dsh-remote", versions: [{ version: "0.4.0" }] }], savedAt: now - 1000 };
  assert.deepEqual(parseEntriesCache(valid, now), { entries: valid.entries });
  assert.equal(parseEntriesCache(null, now), null);
  assert.equal(parseEntriesCache([], now), null);
  assert.equal(parseEntriesCache({ entries: [] }, now), null);                                       // 空条目
  assert.equal(parseEntriesCache({ ...valid, savedAt: now - STATE_CACHE_TTL - 1 }, now), null);      // 过期
  assert.equal(parseEntriesCache({ ...valid, savedAt: now + 120_000 }, now), null);                  // 未来时钟
  assert.equal(parseEntriesCache({ ...valid, savedAt: "x" }, now), null);                            // 非数值
});

test("parseBundlesCache：结构与 TTL 同规则（与 entries 互不续期，审查二轮 P1-4）", () => {
  const now = Date.now();
  const valid = { bundles: { "@oh-summy/dsh-remote": { installed: true, enabled: true } }, savedAt: now - 1000 };
  assert.deepEqual(parseBundlesCache(valid, now), { bundles: valid.bundles });
  assert.equal(parseBundlesCache({ bundles: [] }, now), null);
  assert.equal(parseBundlesCache({ ...valid, savedAt: now - STATE_CACHE_TTL - 1 }, now), null);
  // 关键不变量：bundles 写入不能给过期 entries 续期（分字段 savedAt 的存在意义）
  const staleEntries = { entries: valid.entries, savedAt: now - STATE_CACHE_TTL - 1 };
  assert.equal(parseEntriesCache(staleEntries, now), null);
  assert.deepEqual(parseBundlesCache({ bundles: valid.bundles, savedAt: now - 1000 }, now), { bundles: valid.bundles });
});

// ---------- 开关锁定条件（四态单一事实源：#37） ----------
test("switchLockedOut：只有 ready 才可能解锁；未装入/宿主内置/只读/忙碌 → 禁用", () => {
  assert.equal(switchLockedOut({ working: false, locked: false, status: "enabled", state: "ready" }), false);
  assert.equal(switchLockedOut({ working: false, locked: false, status: "installed-off", state: "ready" }), false);
  assert.equal(switchLockedOut({ working: false, locked: false, status: "not-installed", state: "ready" }), true);
  assert.equal(switchLockedOut({ working: false, locked: false, status: "provided", state: "ready" }), true);
  assert.equal(switchLockedOut({ working: true, locked: false, status: "enabled", state: "ready" }), true);
  assert.equal(switchLockedOut({ working: false, locked: true, status: "enabled", state: "ready" }), true);
});

test("switchLockedOut：loading / stale / unknown 一律禁用（缓存只负责视觉，不能冒充 ready）", () => {
  for (const state of ["loading", "stale", "unknown"]) {
    for (const status of ["enabled", "installed-off", "unknown", "loading", "not-installed", "provided"]) {
      assert.equal(switchLockedOut({ working: false, locked: false, status, state }), true);
    }
  }
});

test("bundleStatusOf：loading / unknown 绝不推成 not-installed；ready/stale 才按快照推导", () => {
  const enabled = { installed: true, enabled: true };
  assert.equal(bundleStatusOf("loading", undefined), "loading");
  assert.equal(bundleStatusOf("unknown", undefined), "unknown");
  assert.equal(bundleStatusOf("loading", enabled), "loading", "加载中即便有旧 bundle 参数也不冒充 ready");
  assert.equal(bundleStatusOf("unknown", enabled), "unknown");
  assert.equal(bundleStatusOf("ready", enabled), "enabled");
  assert.equal(bundleStatusOf("ready", { ...enabled, enabled: false }), "installed-off");
  assert.equal(bundleStatusOf("ready", undefined), "not-installed");
  assert.equal(bundleStatusOf("stale", enabled), "enabled", "stale 保留上次已知启停状态");
  assert.equal(bundleStatusOf("stale", { ...enabled, enabled: false }), "installed-off");
  assert.equal(bundleStatusOf("stale", undefined), "not-installed", "stale 只展示上次已知的未安装");
  assert.equal(bundleStatusOf("ready", { availability: "installation" }), "provided");
});

test("0.2.2 indexToSnapshotEntries / specForVersion：直读 Format-1 换算 install 规格与 scripts/install-target.mjs 完全一致且过滤自身", async () => {
  const { indexToSnapshotEntries, specForVersion } = await import("../client-src/market-logic.js");
  const { installTarget } = await import("../scripts/install-target.mjs");
  const { marketInstallTarget } = await import("@deepseek-ai/dsh-plugin-market-index");
  const json = { plugins: [
    { name: "@oh-summy/nano-market", versions: [{ version: "0.2.1", source: { type: "npm" } }] },
    { name: "@oh-summy/data-voice", versions: [
      { version: "0.3.0", source: { type: "npm" } },
      { version: "0.3.1", source: { type: "npm", registry: "https://registry.npmjs.org" }, engines: { dsh: ">=0.2.1-rc.4" } },
    ] },
    { name: "@oh-summy/git-pkg", versions: [{ version: "0.1.0", source: { type: "git", url: "https://github.com/a/b", commit: "a".repeat(40), path: "plugins/b" } }] },
  ] };
  const out = indexToSnapshotEntries(json);
  assert.equal(out.length, 2, "直读转换同样不收录市场自身");
  assert.equal(out[0].name, "@oh-summy/data-voice");
  assert.equal(out[0].defaultVersion, "0.3.1");
  assert.equal(out[0].versions[0].install.spec, "@oh-summy/data-voice@0.3.0");
  assert.equal(out[0].versions[1].install.registry, "https://registry.npmjs.org");
  assert.equal(out[0].versions[1].engines.dsh, ">=0.2.1-rc.4");
  for (const [i, raw] of json.plugins[1].versions.entries()) {
    assert.deepEqual(out[0].versions[i].install, specForVersion("@oh-summy/data-voice", raw));
    assert.deepEqual(out[0].versions[i].install, installTarget("@oh-summy/data-voice", raw));
    assert.equal(out[0].versions[i].install.spec, marketInstallTarget("@oh-summy/data-voice", raw).spec);
  }
  assert.deepEqual(out[1].versions[0].install, installTarget("@oh-summy/git-pkg", json.plugins[2].versions[0]));
});

test("0.2.2 canRegistryUpdate / isNewerVersion / detail 键：只在索引新鲜+registry 更新方式+严格更高版本时放行", async () => {
  const { canRegistryUpdate, isNewerVersion, detailPageKey, detailNameFromPage } = await import("../client-src/market-logic.js");
  const entry = { name: "@oh-summy/data-voice", versions: [{ version: "0.3.1", install: { spec: "@oh-summy/data-voice@0.3.1" } }], defaultVersion: "0.3.1" };
  const regBundle = { installed: true, enabled: true, version: "0.3.0", update: "registry" };
  assert.deepEqual(canRegistryUpdate(entry, regBundle, true), { version: "0.3.1" });
  assert.equal(canRegistryUpdate(entry, regBundle, false), null, "索引未实时确认时绝不给更新入口");
  assert.equal(canRegistryUpdate(entry, { ...regBundle, version: "0.3.1" }, true), null, "已是最新版不给更新按钮");
  assert.equal(canRegistryUpdate(entry, { ...regBundle, update: undefined }, true), null, "link: 本地链接包不给更新按钮");
  assert.equal(canRegistryUpdate(entry, { ...regBundle, update: "git" }, true), null, "git 安装方式不走 registry 更新");
  assert.equal(isNewerVersion("0.3.9", "0.3.10"), true, "按数字段比较 semver 而非字符串");
  assert.equal(isNewerVersion("0.3.0", "0.3.0"), false);
  const k = detailPageKey("@oh-summy/data-voice");
  assert.equal(detailNameFromPage(k), "@oh-summy/data-voice");
  assert.equal(detailNameFromPage("tab:other"), null);
  assert.equal(detailNameFromPage(undefined), null);
  assert.equal(detailNameFromPage("pkg:%E0%A4%A"), null, "非法 URI 编码容错返回 null 不抛错");
});
