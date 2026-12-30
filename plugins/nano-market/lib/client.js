window.__ModuleLoader__.load({
	id: "@oh-summy/nano-market",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const React = require("react");
		const MARKET_SNAPSHOT = {"entries":[{"name":"@oh-summy/dsh-remote","title":{"en":"dsh-remote","zh":"dsh-remote 远程访问"},"description":{"en":"Secure remote access to local DSH via a Cloudflare quick tunnel or a fixed-domain named tunnel, behind a password gate; URL and state changes are pushed to Feishu (group/DM), with permission checks, env self-checks, and one-click component install.","zh":"通过 Cloudflare 临时隧道或固定域名隧道 + 密码门远程访问本机 DSH；地址与状态变化自动推送到飞书（群聊/私聊），内置权限体检、环境自检与缺失组件一键安装。"},"icon":"https://oh-summy.github.io/dsh-nano-market/icons/dsh-remote.svg","versions":[{"version":"0.7.0","engines":{"dsh":">=0.2.1-rc.4 || >=0.2.2-0"},"install":{"spec":"@oh-summy/dsh-remote@0.7.0"}},{"version":"0.7.1","engines":{"dsh":">=0.2.1-rc.4 || >=0.2.2-0"},"install":{"spec":"@oh-summy/dsh-remote@0.7.1"}}],"defaultVersion":"0.7.1"},{"name":"@oh-summy/connect-lark","title":{"en":"connect-lark","zh":"connect-lark 飞书桥接"},"description":{"en":"Feishu/Lark long-connection bridge for DSH: forwards messages to local DSH agents with streaming rich cards, image support, and workspace-aware replies.","zh":"飞书/Lark 长连接桥接 DSH：把飞书消息接到本地 DSH agent，流式富卡片回复，支持图片和工作区。"},"icon":"https://oh-summy.github.io/dsh-nano-market/icons/connect-lark.svg","versions":[{"version":"0.3.0","engines":{"dsh":">=0.2.1-rc.4 || >=0.2.2-0"},"install":{"spec":"@oh-summy/connect-lark@0.3.0"}},{"version":"0.3.1","engines":{"dsh":">=0.2.1-rc.4 || >=0.2.2-0"},"install":{"spec":"@oh-summy/connect-lark@0.3.1"}}],"defaultVersion":"0.3.1"},{"name":"@oh-summy/data-voice","title":{"en":"DataVoice 数说","zh":"DataVoice 数说"},"description":{"zh":"数说 · 数据分析工作台：多源接入 + 数据档案（Data Profile）沉淀业务口径与规则，AI 渐进式找表、样本反查与按需反问，使用经验经审批持续进化。","en":"DataVoice — data-analysis workspace with Data Profiles (business rules & usage guides), progressive table matching, sample verification and approved experience feedback."},"icon":"https://oh-summy.github.io/dsh-nano-market/icons/data-voice.svg","versions":[{"version":"0.1.0","engines":{"dsh":">=0.2.1-rc.4 || >=0.2.2-0"},"install":{"spec":"@oh-summy/data-voice@0.1.0"}},{"version":"0.2.0","engines":{"dsh":">=0.2.1-rc.4 || >=0.2.2-0"},"install":{"spec":"@oh-summy/data-voice@0.2.0"}},{"version":"0.3.0","engines":{"dsh":">=0.2.1-rc.4 || >=0.2.2-0"},"install":{"spec":"@oh-summy/data-voice@0.3.0"}},{"version":"0.3.1","engines":{"dsh":">=0.2.1-rc.4 || >=0.2.2-0"},"install":{"spec":"@oh-summy/data-voice@0.3.1"}}],"defaultVersion":"0.3.1"}]};
		// Nano Market 标签页的纯逻辑（无 React / 无宿主依赖）——
// 单独成文件让测试可以 import 后行为级验证（归一化 → 更新目标选择 → 更新载荷），
// 构建时 build-client.mjs 会剥掉 export 关键字、拼接进客户端包体（client.js 在工厂作用域内直接可见）。

// 快照与宿主搜索结果归一成同一形状：名字、描述、图标、版本与安装规格。
// versions[].compatibility 必须保留——宿主用它说明该版本与运行中的 DSH 是否兼容。
// versions[].update 必须保留——宿主对已安装插件算好的更新资格（布尔）：
//   只有「同仓库同目录、目标版本更高、bundle.update === git」的版本才会是 true；
//   「更新」按钮的资格判定完全以它为准，npm 源与跨仓库版本天然不会出现。
function normalizeEntry(raw) {
  const versions = (raw?.versions || []).map((version) => ({
    version: version.version,
    engines: version.engines,
    install: version.install,
    update: version.update,
    compatibility: version.compatibility,
  }));
  return {
    name: raw?.name,
    title: raw?.title,
    description: raw?.description,
    icon: raw?.icon,
    versions,
    // 宿主的 defaultVersion 缺席 = 没有任何兼容版本；回退 versions[0] 只为把
    // 该版本（连同它的 compatibility=false）摆上台面，安装按钮会被门控禁用。
    defaultVersion: raw?.defaultVersion || versions[0]?.version,
    // 宿主算好的安装状态（权威）：有它就用它，没有（快照路径）才自己按本机清单推。
    installation: raw?.installation,
  };
}

// 市场自身的包名：管理页列出的是「可安装的其它插件」，把市场自己列进去是重复入口——
// 它已经在顶部页签（Plugins → Nano Market）里了。
// 构建期守卫：scripts/build-client.mjs 会比对 package.json 的 name 与本常量，
// 不一致直接构建失败，避免改名后这里悄悄失效。
const SELF_PACKAGE = "@oh-summy/nano-market";

function normalizeEntries(raws) {
  return (raws || []).filter((raw) => raw && raw.name !== SELF_PACKAGE).map(normalizeEntry);
}

// 官方 Discover 的 installable() 同规则：兼容，或该精确组合已被豁免。
// 快照路径没有 compatibility 字段（构建期无法判定），交给宿主安装弹窗把关。
function installable(compatibility) {
  return compatibility === undefined || compatibility.compatible === true || compatibility.exempted === true;
}

function presentedVersion(entry) {
  return entry.versions?.find((item) => item.version === entry.defaultVersion) || entry.versions?.[0];
}

function prerelease(version) {
  return version.split("+")[0]?.includes("-") === true;
}

// 官方 plugin-market 的 updateTarget 同规则：对外展示的版本优先，
// 它不可更新（或未装本机清单没得比）时找第一个非预发布的可更新版本。
function updateTarget(entry) {
  const updatable = (version) => version.update && installable(version.compatibility);
  const presented = presentedVersion(entry);
  return updatable(presented) ? presented : entry.versions?.find((version) => updatable(version) && !prerelease(version.version));
}

// 「更新」按钮的载荷 = PluginTabUpdate（slot 契约）：
//   spec 用目标版本的 install.spec（官方 DiscoverSection 同一取法），
//   update 只是宿主算好的资格布尔，不带 spec。
// 无合格目标 / 无 install 规格 / 非本市场更新的形态 → null（调用方不渲染按钮）。
function updatePayloadOf(entry) {
  const target = updateTarget(entry);
  if (!target?.update || !target.install?.spec) return null;
  return { packageName: entry.name, version: target.version, spec: target.install.spec };
}

// ---------- 首屏状态缓存（localStorage）分字段校验 ----------
// 缓存只负责「看得对」（视觉水合）；操作资格由本轮实时数据决定（bundlesFresh/marketFresh 门控）。
// 每个字段独立 savedAt：一类过期/损坏只丢自己，绝不被另一字段的写入「续期复活」（审查二轮 P1-4）。
const STATE_CACHE_TTL = 30 * 60 * 1000;
function validSavedAt(raw, now, ttlMs) {
  return Number.isFinite(raw.savedAt) && now - raw.savedAt <= ttlMs && raw.savedAt <= now + 60_000;
}
function parseEntriesCache(raw, now = Date.now(), ttlMs = STATE_CACHE_TTL) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (!Array.isArray(raw.entries) || raw.entries.length === 0) return null;
  if (!validSavedAt(raw, now, ttlMs)) return null;
  return { entries: raw.entries };
}
function parseBundlesCache(raw, now = Date.now(), ttlMs = STATE_CACHE_TTL) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (!raw.bundles || typeof raw.bundles !== "object" || Array.isArray(raw.bundles)) return null;
  if (!validSavedAt(raw, now, ttlMs)) return null;
  return { bundles: raw.bundles };
}
// ---------- 本机安装清单四态（单一事实源） ----------
// loading：从未成功读过清单，请求在途；
// ready：本轮成功且新鲜（只有它允许启停/更新写操作）；
// stale：有上次成功快照但本轮失败/未确认（保留展示，禁止写操作）；
// unknown：本轮失败且没有任何快照。
// 缓存水合只负责视觉：它是 stale（尚未本轮确认），不能冒充 ready。
function bundleStatusOf(bundlesState, bundle) {
  if (bundlesState === "loading") return "loading";
  if (bundlesState === "unknown") return "unknown";
  if (bundle?.installed) return bundle.enabled ? "enabled" : "installed-off";
  if (bundle?.availability === "installation") return "provided";
  return "not-installed";
}

// 开关锁定条件单一实现：忙、只读、宿主内置、未装入，或清单不是 ready（loading/stale/unknown）一律不得操作。
// 非 ready 时 UI 不渲染 Switch（另见 client.js 的中性占位分支），这里只是第二道闸。
function switchLockedOut({ working, locked, status, state }) {
  return Boolean(working || locked || state !== "ready" || status === "provided" || status === "not-installed");
}

// ---------- Format-1 索引直读转换与更新能力判定（纯函数，无宿主依赖） ----------

// 与 scripts/install-target.mjs 同规则：npm 源 -> name@version（带 registry）；git 源 -> git+<url>.git#<commit>[&path:/...]
function specForVersion(name, version) {
  const from = version?.source || {};
  if (from.type === "npm") {
    return {
      spec: `${name}@${version.version}`,
      ...(from.registry === undefined ? {} : { registry: from.registry }),
    };
  }
  const url = String(from.url || "");
  const path = from.path === undefined ? "" : `&path:/${from.path}`;
  return { spec: `git+${url.endsWith(".git") ? url : url + ".git"}#${from.commit || ""}${path}` };
}

function semverTuple(version) {
  const [core, ...pre] = String(version).split("-");
  const nums = core.split(".").map((part) => (Number.isFinite(+part) ? +part : 0));
  return { nums, pre: pre.join("-") };
}
function compareVersions(a, b) {
  const x = semverTuple(a);
  const y = semverTuple(b);
  for (let i = 0; i < 3; i++) {
    if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
  }
  if (!x.pre && y.pre) return 1;
  if (x.pre && !y.pre) return -1;
  return (x.pre > y.pre) - (x.pre < y.pre);
}
function highestOf(names) {
  return names.reduce((best, name) => (best === undefined || compareVersions(name, best) > 0 ? name : best), undefined);
}
function defaultVersionOf(versions) {
  const names = (versions || []).map((item) => item.version);
  const stable = names.filter((name) => !/-/.test(name));
  return highestOf(stable.length ? stable : names);
}

// 把公网 Format-1 index.json 直接转成快照同构的条目（过滤市场自身；规格换算与快照脚本完全一致）。
function indexToSnapshotEntries(indexJson) {
  const plugins = Array.isArray(indexJson?.plugins) ? indexJson.plugins : [];
  return plugins
    .filter((plugin) => plugin && plugin.name && plugin.name !== SELF_PACKAGE)
    .map((plugin) => ({
      name: plugin.name,
      title: plugin.title,
      description: plugin.description,
      icon: plugin.icon,
      versions: (plugin.versions || []).map((version) => ({
        version: version.version,
        engines: version.engines,
        install: specForVersion(plugin.name, version),
      })),
      defaultVersion: defaultVersionOf(plugin.versions || []),
    }));
}

function isNewerVersion(installed, candidate) {
  if (!installed || !candidate) return false;
  return compareVersions(String(candidate), String(installed)) > 0;
}

function isRegistrySpec(spec) {
  return /^(?:@[^/\s]+\/)?[^@\s/]+@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(spec || ""));
}

function isPinnedGitSpec(spec) {
  return /^git\+https:\/\/[^#]+#[0-9a-f]{40}(?:&path:\/.+)?$/.test(String(spec || ""));
}

// npm/registry 更新资格判定：只有本轮市场索引已确认（marketFresh）、本机清单确认已安装、
// 宿主声明该包为 registry 更新方式（bundle.update === "registry"，排除 link:/readOnly/跨源安装）
// 且市场目标版本严格高于本机版本时才开放——绝不拿陈旧快照触发更新。
function canRegistryUpdate(entry, bundle, marketFresh) {
  if (!marketFresh || !bundle || !bundle.installed) return null;
  if (bundle.update !== "registry") return null;
  if (bundle.readOnlyReason !== undefined) return null;
  const target = presentedVersion(entry);
  if (!target || !target.version || !isNewerVersion(bundle.version, target.version)) return null;
  if (!target.install || !isRegistrySpec(target.install.spec)) return null;
  return { version: target.version, ...(target.install.registry !== undefined ? { registry: target.install.registry } : {}) };
}

// 页签内详情页 key（宿主 props.openPage / props.page 受控契约）
function detailPageKey(name) {
  return "pkg:" + encodeURIComponent(String(name || ""));
}
function detailNameFromPage(page) {
  if (typeof page !== "string" || !page.startsWith("pkg:")) return null;
  try {
    const name = decodeURIComponent(page.slice(4));
    return name || null;
  } catch {
    return null;
  }
}

// 刷新失败或不在线时的市场索引拉取结果判定（纯函数便于测试）
function fetchMarketJson(fetchImpl, url, timeoutMs = 12000) {
  const fn = typeof fetchImpl === "function" ? fetchImpl : globalThis.fetch;
  if (typeof fn !== "function") return Promise.reject(new Error("fetch unavailable"));
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (ctrl) { try { ctrl.abort(); } catch {} }
      reject(new Error("market index fetch timeout"));
    }, timeoutMs);
    Promise.resolve()
      .then(() => fn(url, { cache: "no-store", ...(ctrl ? { signal: ctrl.signal } : {}) }))
      .then(async (resp) => {
        if (!resp || resp.ok === false || typeof resp.json !== "function") throw new Error("HTTP " + (resp ? (resp.status ?? "error") : "error"));
        return await resp.json();
      })
      .then((json) => { clearTimeout(timer); resolve(json); }, (err) => { clearTimeout(timer); reject(err); });
  });
}

// Nano Market — Plugins 页的专属页签（plugins.tab，与官方 Discover 同机制）。
//
// 生命周期模型（负责人 2026-11-23 拍板）：安装 Nano Market = 本市场全部插件随即就位；
// 每个插件只有两种操作——打开（启用开关）与更新（有新版本时行内按钮，走宿主更新对话框）。
// 不提供单独的安装/卸载入口：卸载 Nano Market 后软链悬空、命令自然失效，无需在这里重复管理。
// 整卡点击交给宿主（openPackage）打开官方插件详情页——那里由宿主渲染配置表单与 detail 区段。
//
// 视觉：这一页用宿主的原语（Switch / Tag / Button /
// PluginArtworkDefault）和宿主的设计令牌（--dsw-*），版式照着宿主「已安装」页签的
// 卡片抄，所以两页看起来是同一套东西。
//
// 首屏：条目来自构建期打进包里的市场快照（scripts/gen-snapshot.mjs），零网络；
// 宿主那边配置了本市场的索引源时，后台再搜索刷新（装不了时以快照为准）。
const { createElement: h, useState, useEffect, useCallback, useRef } = React;
// 多子元素必须写进 props.children（该运行时忽略第三个数组参数）——用官方的 jsx 运行时。
const { jsx, jsxs } = require("react/jsx-runtime");
const P = require("@deepseek-ai/dsh-client-ui-primitives");

const NS = "nanoMarket";

// 本市场自己的索引。市场条目由 catalog/entries.jsonl 生成，install spec 已由宿主算好。
const MARKET_INDEX = "https://oh-summy.github.io/dsh-nano-market/index.json";

// 构建期内联的市场快照；源码形态下没有它（空列表，等宿主搜索）。
const SNAPSHOT = typeof MARKET_SNAPSHOT !== "undefined" ? MARKET_SNAPSHOT : { entries: [] };

const zh = {
  title: "Nano Market",
  groupTitle: "本市场",
  switchAria: "{name} 的启用状态",
  stateInstalledOff: "未启用",
  stateUpdate: "可更新",
  update: "更新",
  updateTitle: "更新 {name} {version}",
  empty: "这个市场还没有注册任何插件。",
  unknownState: "读取已安装清单失败，暂不显示启用状态。",
  stateLoading: "读取中…",
  stateUnknown: "状态未知",
  stateStale: "状态可能过期",
  stateRefreshing: "正在刷新…",
  stateCachedHint: "正在刷新上次已知的本机插件清单，确认前暂不能操作。",
  stateStaleHint: "读取本机插件清单失败，显示的是上次已知状态（可能已过期）；启停与更新已暂时禁用。",
  stateStaleEnabled: "上次已知：已启用",
  stateStaleOff: "上次已知：已停用",
  stateStaleNotInstalled: "上次已知：未安装",
  stateStaleProvided: "上次已知：宿主提供",
  retry: "重试",
  retrying: "重试中…",
  marketRefreshFailed: "市场索引暂时读不到：",
  cancelled: "操作已取消。",
  restartRequired: "已保存，重启 DSH 后生效。",
  errorUnknown: "操作没有完成，请到「已安装」页查看详情。",
  done: "完成",
  enableFailed: "启用失败",
  disableFailed: "停用失败",
  readOnlyManagement: "这个插件由宿主管理，不能从这里启停。",
  readOnlyUnaddressable: "这个插件读取不到，不能从这里启停。",
  overridden: "变更已保存；运行中的实例由其他机制接管，重启 DSH 后按配置生效。",
  updating: "更新中…",
  updateFailed: "更新失败",
  detailBack: "返回市场列表",
  detailMissing: "该插件不在当前市场条目列表中。",
  installedVersionLabel: "本机已安装",
  marketVersionLabel: "市场最新版本",
  dshEngineLabel: "DSH 版本要求",
  specLabel: "安装规格",
  goHostManage: "前往「我的」页管理详情（配置 / 卸载）",
  manageOnlyHint: "该插件的更新或详细配置请前往「我的」页处理。",
  reasonManagementRequired: "这个插件由宿主管理，不能这样启停。",
  reasonUnaddressable: "读不到这个插件，无法启停。",
  reasonUnknownPlugin: "DSH 不认识这个插件，它可能已被卸载。",
  reasonInvalidSpec: "安装规格无效。",
  reasonAlreadyInstalled: "这个插件已经安装过了。",
  reasonAmbiguousInstall: "这个规格对应的插件不止一个，无法确定装哪个。",
  reasonNotBundle: "这个包不声明 dsh.bundle，不能作为插件安装。",
  reasonNotRemovable: "这个插件由 DSH 安装自带，不能移除。",
  reasonStopProfile: "先停止正在运行的会话或任务，再试一次。",
  reasonBundleInUse: "这个插件正在被使用，暂时不能这样操作。",
  reasonStaleApproval: "构建脚本授权已过期，请重新授权后重试。",
  reasonIncompatibleVersion: "运行中的 DSH 版本不满足这个插件的版本要求。",
  reasonOperationError: "操作没有完成。",
};
const en = {
  title: "Nano Market",
  groupTitle: "This market",
  switchAria: "{name} enable state",
  stateInstalledOff: "Not enabled",
  stateUpdate: "Update available",
  update: "Update",
  updateTitle: "Update {name} {version}",
  empty: "This market has no plugins yet.",
  unknownState: "The installed list could not be read, so the enable state is hidden.",
  stateLoading: "Reading…",
  stateUnknown: "State unknown",
  stateStale: "May be out of date",
  stateRefreshing: "Refreshing…",
  stateCachedHint: "Refreshing the last known plugin list; actions stay disabled until it is confirmed.",
  stateStaleHint: "Could not read the installed plugin list; showing the last known state (may be out of date). Toggling and updating are disabled.",
  stateStaleEnabled: "Last known: enabled",
  stateStaleOff: "Last known: not enabled",
  stateStaleNotInstalled: "Last known: not installed",
  stateStaleProvided: "Last known: provided by host",
  retry: "Retry",
  retrying: "Retrying…",
  marketRefreshFailed: "The market index could not be read: ",
  cancelled: "Cancelled.",
  restartRequired: "Saved. It takes effect after DSH restarts.",
  errorUnknown: "The operation did not finish. See the Installed page for details.",
  done: "Done",
  enableFailed: "Could not enable",
  disableFailed: "Could not disable",
  readOnlyManagement: "The Host manages this plugin; it cannot be toggled here.",
  readOnlyUnaddressable: "This plugin cannot be read, so it cannot be toggled here.",
  overridden: "Saved. The running instance is managed elsewhere; it takes effect after DSH restarts.",
  updating: "Updating…",
  updateFailed: "Update failed",
  detailBack: "Back to market list",
  detailMissing: "This plugin is not in the current market entries.",
  installedVersionLabel: "Installed version",
  marketVersionLabel: "Latest in market",
  dshEngineLabel: "Required DSH",
  specLabel: "Install spec",
  goHostManage: "Manage in Installed page (config / uninstall)",
  manageOnlyHint: "For updates or detailed settings, please open it in the Installed page.",
  reasonManagementRequired: "The Host manages this plugin; it cannot be toggled here.",
  reasonUnaddressable: "This plugin cannot be read, so it cannot be toggled.",
  reasonUnknownPlugin: "DSH does not know this plugin; it may have been uninstalled.",
  reasonInvalidSpec: "The install spec is invalid.",
  reasonAlreadyInstalled: "This plugin is already installed.",
  reasonAmbiguousInstall: "The spec matches more than one plugin; none was chosen.",
  reasonNotBundle: "The package declares no dsh.bundle, so it cannot install as a plugin.",
  reasonNotRemovable: "This plugin ships with the DSH installation and cannot be removed.",
  reasonStopProfile: "Stop the running sessions or tasks first, then try again.",
  reasonBundleInUse: "This plugin is in use right now; try again later.",
  reasonStaleApproval: "The build-script approval is stale; approve the scripts again and retry.",
  reasonIncompatibleVersion: "The running DSH version does not satisfy this plugin's requirement.",
  reasonOperationError: "The operation did not finish.",
};

// 版式与宿主「已安装」页签的卡片一致：扁平列表、48px 图标、标题一行、描述一行、右侧开关。
const CSS = `
.nmk-panel{display:flex;flex-direction:column;gap:24px}
.nmk-group{display:flex;flex-direction:column;gap:8px}
.nmk-groupHead{display:flex;align-items:center;gap:8px}
.nmk-groupTitle{flex:1;margin:0;font-size:14px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary)}
.nmk-cards{display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none}
.nmk-card{border-radius:var(--dsw-radius-xl);min-width:0;margin:0 -8px}
.nmk-cardLink{position:relative}
.nmk-cardLink:hover{background:var(--dsw-alias-interactive-bg-hover)}
.nmk-cardHead{display:flex;align-items:center;gap:14px;padding:8px}
.nmk-cardIcon{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);width:48px;height:48px;color:var(--dsw-alias-label-secondary);flex:none;display:inline-flex;align-items:center;justify-content:center}
.nmk-packageImage{object-fit:contain}
.nmk-cardMain{display:flex;flex-direction:column;flex:1;gap:4px;min-width:0}
.nmk-titleRow{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.nmk-cardTitle{font-size:14px;font-weight:500;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nmk-cardOpen{max-width:100%;color:inherit;font:inherit;text-align:left;cursor:pointer;background:0 0;border:0;padding:0;font-size:14px;font-weight:500;line-height:20px}
.nmk-cardOpen:after{content:"";border-radius:var(--dsw-radius-xl);position:absolute;inset:0}
.nmk-cardOpen:focus-visible{outline:none}
.nmk-cardOpen:focus-visible:after{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.nmk-cardDesc{color:var(--dsw-alias-label-tertiary);-webkit-line-clamp:1;-webkit-box-orient:vertical;font-size:13px;line-height:18px;display:-webkit-box;overflow:hidden;margin:0}
.nmk-cardEnd{z-index:1;flex:none;display:inline-flex;align-items:center;gap:8px;position:relative}

.nmk-versionTag{font-variant-numeric:tabular-nums;flex:none;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.nmk-statusTag{height:18px;padding:0 7px;font-size:10px;line-height:1;flex:none}
.nmk-stateCtl{display:inline-flex;align-items:center;gap:8px;flex:none}
.nmk-staleText{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.nmk-msg{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;margin:0}
.nmk-msg.err{color:var(--dsw-alias-state-error-primary)}
.nmk-notice{display:flex;align-items:center;gap:10px;margin:0;padding:9px 12px;border-radius:var(--dsw-radius-md);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 10%,transparent);color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:1.6}
.nmk-notice>span{flex:1;min-width:0}
.nmk-retry{flex:none;border:0;background:transparent;color:var(--dsw-alias-state-business-primary);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;padding:2px 6px;border-radius:var(--dsw-radius-xs)}
.nmk-retry:disabled{opacity:.5;cursor:default}
.nmk-retry:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.nmk-empty{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;padding:12px 0}
.nmk-detail{display:flex;flex-direction:column;gap:16px}
.nmk-detailBar{display:flex;align-items:center;gap:10px}
.nmk-detailCard{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xl);padding:20px;display:flex;flex-direction:column;gap:16px}
.nmk-detailHero{display:flex;align-items:flex-start;gap:14px}
.nmk-detailTitle{font-size:18px;font-weight:600;line-height:26px;color:var(--dsw-alias-label-primary);margin:0}
.nmk-detailDesc{font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);margin:0}
.nmk-kv{display:flex;flex-direction:column;gap:8px;border-top:.5px solid var(--dsw-alias-border-l3);padding-top:14px}
.nmk-kvRow{display:flex;gap:12px;font-size:12.5px;line-height:20px}
.nmk-kvKey{width:104px;flex:none;color:var(--dsw-alias-label-tertiary)}
.nmk-kvVal{flex:1;min-width:0;color:var(--dsw-alias-label-primary);word-break:break-all}
.nmk-actions{display:flex;flex-wrap:wrap;align-items:center;gap:12px;border-top:.5px solid var(--dsw-alias-border-l3);padding-top:14px}
.nmk-linkBtn{background:none;border:0;padding:2px 0;color:var(--dsw-alias-state-business-primary);font:inherit;font-size:13px;cursor:pointer}
`;

// 市场条目的标题/描述是双语的：优先用宿主的本地化解析，退回自己按语言取。
function localized(text, lang) {
  if (typeof text === "string") return text;
  if (!text) return "";
  return text[lang] || text.zh || text.en || "";
}

// 宿主的 readOnlyReason 是机器码，转成人话。
function readOnlyText(code, t) {
  if (code === "management-required") return t("readOnlyManagement");
  if (code === "unaddressable") return t("readOnlyUnaddressable");
  return t("errorUnknown");
}

// ChangeResult.error.code（ManagementError）的全集，逐码给一句人话；
// 与宿主 managementText 同一判定次序：operation-error 优先说宿主的 diagnostic。
const ERROR_CODE_KEYS = {
  "management-required": "reasonManagementRequired",
  "unaddressable": "reasonUnaddressable",
  "unknown-plugin": "reasonUnknownPlugin",
  "invalid-spec": "reasonInvalidSpec",
  "already-installed": "reasonAlreadyInstalled",
  "ambiguous-install": "reasonAmbiguousInstall",
  "not-bundle": "reasonNotBundle",
  "not-removable": "reasonNotRemovable",
  "stop-profile": "reasonStopProfile",
  "bundle-in-use": "reasonBundleInUse",
  "stale-approval": "reasonStaleApproval",
  "incompatible-version": "reasonIncompatibleVersion",
  "operation-error": "reasonOperationError",
};

function managementText(error, t) {
  const code = error?.code;
  if (code === "operation-error") return error.diagnostic || t("reasonOperationError");
  const key = ERROR_CODE_KEYS[code];
  if (key === undefined) return error?.diagnostic || t("errorUnknown");
  return t(key);
}

function staleStatusText(status, t) {
  if (status === "enabled") return t("stateStaleEnabled");
  if (status === "installed-off") return t("stateStaleOff");
  if (status === "provided") return t("stateStaleProvided");
  return t("stateStaleNotInstalled");
}

// 非 ready 时占住原开关的位置：不渲染 ON/OFF Switch（checked:false 会被读成 OFF），
// 只给中性占位 + 重试；stale 另外展示上次已知状态与「状态可能过期」徽标。
function stateControl({ t, bundlesState, status, pending, retrying, onRetry }) {
  const retry = jsx("button", {
    type: "button",
    className: "nmk-retry",
    disabled: Boolean(retrying),
    onClick: onRetry,
    children: retrying ? t("retrying") : t("retry"),
  });
  if (bundlesState === "stale") {
    return jsxs("span", { className: "nmk-stateCtl", "data-bundles-state": "stale", children: [
      jsx("span", { className: "nmk-staleText", children: staleStatusText(status, t) }),
      jsx(P.Tag, { tone: "warning", className: "nmk-statusTag", children: t("stateStale") }),
      pending ? jsx("span", { className: "nmk-versionTag", children: t("stateRefreshing") }) : null,
      retry,
    ] });
  }
  const label = bundlesState === "loading" ? t("stateLoading") : t("stateUnknown");
  return jsxs("span", { className: "nmk-stateCtl", "data-bundles-state": bundlesState, children: [
    jsx(P.Tag, { tone: "neutral", className: "nmk-statusTag", children: label }),
    retry,
  ] });
}

// 图标加载失败时回退到宿主默认插件图形，不留碎图或空框（远端 icons 偶发不可达）。
function CardIcon({ src }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return jsx(P.PluginArtworkDefault, { size: 48 });
  return jsx("img", { className: "nmk-packageImage", src, alt: "", width: 48, height: 48, onError: () => setFailed(true) });
}

/** 一张市场卡片：与宿主「已安装」页签的卡片同构。 */
function MarketCard({ entry, bundle, t, resolve, busy, bundlesState, bundlesPending, marketFresh, refreshing, onToggle, onOpen, onUpdateNpm, update, onRetry }) {
  const working = busy === entry.name;
  const title = resolve(entry.title) || entry.name || "";
  const version = entry.versions?.find((item) => item.version === entry.defaultVersion) || entry.versions?.[0];
  // 启停状态只看本机安装清单四态（宿主 installation.status 只说装没装，不分启用/停用）。
  // loading/unknown 用占位 status，绝不能拿空 bundles 推成「未安装」。
  const status = bundleStatusOf(bundlesState, bundle);
  const ready = bundlesState === "ready";
  const canUpdate = entry.installation?.status === "update-available";
  const installed = status === "enabled" || status === "installed-off";
  const locked = bundle?.readOnlyReason !== undefined || (bundle?.error !== undefined && status !== "enabled");
  // 更新资格单一事实源：updatePayload 非空 ⇔ 徽章出现 ⇔ 按钮可渲染（审查 P2：不再两处各判一遍）。
  const updateTargetPayload = canUpdate && installed ? updatePayloadOf(entry) : null;
  const npmPlan = canRegistryUpdate(entry, bundle, marketFresh);
  const updateBadge = (updateTargetPayload || npmPlan) ? jsx(P.Tag, { tone: "info", className: "nmk-statusTag", children: t("stateUpdate") }) : null;
  // 图标优先用本机已安装插件的 manifest 图标（宿主读出来的 data:URL），
  // 其次用市场条目里的图标，都没有（或加载失败）就用宿主的默认插件图形。
  const iconSource = bundle?.meta?.icon || entry.icon;
  const artwork = jsx(CardIcon, { src: iconSource });
  const titleRow = jsxs("div", { className: "nmk-titleRow", children: [
    jsx("button", { type: "button", className: "nmk-cardOpen nmk-cardTitle", onClick: onOpen, children: title }),
    (bundle?.version || version?.version) ? jsx("span", { className: "nmk-versionTag", children: bundle?.version || version?.version }) : null,
    // 唯一的状态徽章：「未启用」——解释开关为什么不起作用。只有实时 ready 才显示；
    // stale 的上次已知状态由 stateControl 的「上次已知：…」标签表达。
    ready && status === "installed-off" ? jsx(P.Tag, { tone: "warning", className: "nmk-statusTag", children: t("stateInstalledOff") }) : null,
    updateBadge,
  ] });
  const main = jsx("div", { className: "nmk-cardMain", children: [
    titleRow,
    jsx("p", { className: "nmk-cardDesc", children: resolve(entry.description) }),
  ] });
  // 四态契约：只有 ready 才渲染 ON/OFF Switch；loading/unknown/stale 用中性占位替位，
  // 避免 checked:false 的禁用开关被读成「OFF」。stale 仍展示上次已知状态，但所有写操作禁用。
  const switchEl = ready
    ? jsx(P.Switch, {
        checked: status === "enabled",
        label: t("switchAria", { name: title }),
        // 未装入的个别插件（罕见形态：跟随 nano-market 更新时装入）开关禁用；
        // 忙/只读同样锁定（switchLockedOut 单一实现；非 ready 分支根本不进来）。
        disabled: switchLockedOut({ working: working || bundlesPending, locked, status, state: bundlesState }),
        ...(bundle?.readOnlyReason === undefined ? {} : { title: readOnlyText(bundle.readOnlyReason, t) }),
        onChange: onToggle,
      })
    : stateControl({ t, bundlesState, status, pending: bundlesPending, retrying: refreshing, onRetry });
  // 已安装且有更新：宿主 slot 契约给了 update 执行器（走页面自带的更新对话框）就上按钮；
  // 没给（老版宿主）则维持现状——只有「可更新」徽章，不渲染点不动的假按钮。
  // 载荷 = PluginTabUpdate（slot 契约）；spec 用目标版本的 install.spec（官方 DiscoverSection 同一取法）。
  // update 执行器缺失（老版宿主）→ null，按钮不渲染，退化为「可更新」徽章。
  const updateButton = updateTargetPayload && typeof update === "function"
    ? jsx(P.Button, {
        variant: "outline",
        size: "sm",
        disabled: working || bundlesPending || !marketFresh || !ready, // 更新等本轮实时索引 + 本机清单确认（缓存/过期只管视觉）
        "aria-label": t("updateTitle", { name: title, version: updateTargetPayload.version }),
        onClick: () => update(updateTargetPayload),
        children: t("update"),
      })
    : npmPlan
      ? jsx(P.Button, {
          variant: "outline",
          size: "sm",
          disabled: working || busy !== "" || bundlesPending || !marketFresh || !ready,
          "aria-label": t("updateTitle", { name: title, version: npmPlan.version }),
          onClick: () => onUpdateNpm(entry),
          children: working ? t("updating") : t("update"),
        })
      : null;
  // 更新按钮在开关左侧同一行（负责人指定的版式）。
  const end = updateButton ? [updateButton, switchEl] : switchEl;
  const head = jsx("div", { className: "nmk-cardHead", children: [
    jsx("span", { className: "nmk-cardIcon", children: artwork }),
    main,
    jsx("div", { className: "nmk-cardEnd", children: end }),
  ] });
  return jsxs("li", {
    className: "nmk-card nmk-cardLink",
    key: entry.name,
    "data-plugin-package": entry.name,
    "data-plugin-status": status,
    "data-bundles-state": bundlesState,
    children: head,
  });
}

/** 渲染失败时给一句人话，而不是一片空白。 */
class TabBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return h("div", { className: "nmk-notice", children: String((this.state.error && this.state.error.message) || this.state.error) });
    }
    return this.props.children;
  }
}

// 上次实时状态的 localStorage 读写（跨宿主重启/页面刷新消除首帧闪动；失败静默退化）。
// 缓存按字段拆键（审查二轮 P1-4/P1-5）：entries 与 bundles 互不污染，
// 任一字段过期/损坏只丢自己；跨标签并发最坏情形 = 单字段被旧值覆盖（有 TTL 兜底）。
const ENTRIES_CACHE_KEY = "nmk-entries-cache";
const BUNDLES_CACHE_KEY = "nmk-bundles-cache";
function readCacheField(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || "null");
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch { return null; }
}
function writeCacheField(key, value) {
  try { localStorage.setItem(key, JSON.stringify({ ...value, savedAt: Date.now() })); } catch { /* private mode 等 */ }
}
function clearCacheField(key) {
  try { localStorage.removeItem(key); } catch { /* 无缓存时忽略 */ }
}
function writeEntriesCache(entries) { writeCacheField(ENTRIES_CACHE_KEY, { entries }); }
function writeBundlesCache(bundles) { writeCacheField(BUNDLES_CACHE_KEY, { bundles }); }
function clearEntriesCache() { clearCacheField(ENTRIES_CACHE_KEY); }
// parseEntriesCache/parseBundlesCache/switchLockedOut 在 market-logic.js（构建时并入），测试直接覆盖纯函数。

// pluginManager/listBundles 的签名跨宿主版本兼容（2026-12-18 负责人：要兼容 DSH 升级最新版）：
// DSH 0.3.0-rc.3 起 gateway 客户端按声明参数个数硬校验——该方法声明 1 个可选参数 options，
// 必须传 1 个实参（值可为 {}）；0.2.x 时代声明 0 参，多传会报 expected 0 argument(s), got 1。
// 策略：先按新宿主传 {}，命中「参数个数」校验错误再回退旧式无参调用；其他错误原样抛出。
async function listBundlesCompat(remote) {
  try {
    return await remote.pluginManager.listBundles({});
  } catch (error) {
    if (!/argument\(s\)/.test(String((error && error.message) || error))) throw error;
    return await remote.pluginManager.listBundles();
  }
}

function NanoMarketTab(props) {
  const t = props.t;
  const ctx = props.ctx;
  // 宿主把本地化解析交给每个槽位；没有就按当前语言自己取。
  const lang = ctx?.locale?.getSnapshot?.()?.active === "en" ? "en" : "zh";
  const resolve = useCallback((text) => ctx?.locale?.resolveText?.(text) || localized(text, lang), [ctx, lang]);

  // 首屏水合：entries 与 bundles 分字段判定（互不冒充）。bundlesState 是本机安装清单的唯一事实源：
  // 有缓存只先展示 stale 的「上次已知」，绝不冒充 ready；没有缓存就是 loading（不是「未安装」）。
  const cachedEntries = parseEntriesCache(readCacheField(ENTRIES_CACHE_KEY));
  const cachedBundles = parseBundlesCache(readCacheField(BUNDLES_CACHE_KEY));
  const [entries, setEntries] = useState(() => normalizeEntries(cachedEntries?.entries ?? SNAPSHOT.entries));
  const [bundles, setBundles] = useState(() => cachedBundles?.bundles ?? {});
  // 四态单一事实源：loading / ready / stale / unknown。
  const [bundlesState, setBundlesState] = useState(() => (cachedBundles ? "stale" : "loading"));
  const bundlesStateRef = useRef(bundlesState); // 同步镜像，供 refreshBundles 判断当前是否已是 ready（防在途闪回 stale）
  const updateBundlesState = (next) => { bundlesStateRef.current = next; setBundlesState(next); };
  const [bundlesPending, setBundlesPending] = useState(true); // 本轮 listBundles 在途（只用于「正在刷新…」文案）
  const [marketFresh, setMarketFresh] = useState(false); // 本轮 search 确认后更新按钮才可操作（审查 P1-3）
  const [bundleError, setBundleError] = useState("");
  const [marketError, setMarketError] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState(null);
  const bundlesGen = useRef(0); // 请求代次：只采纳最新一次请求的结果（审查 P1-4；二轮 P0-1 定版：两刷新独立计数）
  const marketGen = useRef(0); // 市场搜索独立代次（二轮 P0-2：绝不共用计数器）
  const mountedRef = useRef(true);
  const hasBundleSnapshot = useRef(Boolean(cachedBundles)); // 仅「成功读过或有效缓存」才算有上次成功快照
  const bundlesFresh = bundlesState === "ready"; // 派生（保留旧命名；单一事实源是 bundlesState）
  useEffect(() => () => { mountedRef.current = false; }, []);

  // 状态提示是瞬时的：过几秒自己消失，不长期占着版面。
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(null), 2600);
    return () => clearTimeout(timer);
  }, [message]);

  // 本机已安装清单（本地 IPC，毫秒级）。
  const refreshBundles = useCallback(async () => {
    const gen = ++bundlesGen.current;
    setBundlesPending(true);
    // Issue #37 复审：已处于 ready 时正常刷新途中保持 ready（开关不闪没、不冒充「过期」），只用 bundlesPending 暂禁写操作；
    // 只有本次刷新真的失败才落入 stale/unknown。非 ready（首屏/缓存水合）才展示 loading/stale 占位。
    if (bundlesStateRef.current !== "ready") updateBundlesState(hasBundleSnapshot.current ? "stale" : "loading");
    try {
      const answer = await listBundlesCompat(ctx.remote); // 签名兼容：新旧宿主都能读到清单
      if (gen !== bundlesGen.current || !mountedRef.current) return; // 过期响应/已卸载：不覆盖新状态
      // ok:false / 非数组（如 HTML 响应）都交给下面同一 catch：进 stale/unknown，绝不清空快照。
      if (!answer || answer.ok === false) throw new Error(answer?.error?.message || "listBundles failed");
      const list = answer.value;
      if (!Array.isArray(list)) throw new Error("listBundles returned an invalid bundle list");
      const byName = {};
      for (const bundle of list) {
        if (!bundle || typeof bundle !== "object" || typeof bundle.name !== "string") {
          throw new Error("listBundles returned an invalid bundle entry");
        }
        byName[bundle.name] = bundle;
      }
      hasBundleSnapshot.current = true;
      setBundles(byName);
      setBundleError("");
      updateBundlesState("ready");
      setBundlesPending(false);
      writeBundlesCache(byName);
    } catch (error) {
      if (gen !== bundlesGen.current || !mountedRef.current) return;
      // 有上次成功快照 → stale（继续展示、禁止写操作）；没有 → unknown。两者都不清空 bundles。
      setBundleError(error?.message || String(error));
      updateBundlesState(hasBundleSnapshot.current ? "stale" : "unknown");
      setBundlesPending(false);
    }
  }, [ctx]);

  // 市场索引（网络）：优先直读本市场公开的 GitHub Pages index.json（CORS 开放、无需用户在宿主里预先手工配置索引源，
  // 根治「服务器没配 pluginMarket 索引源 → 永远停在旧离线快照 → 缺新上架插件」）；
  // 直读失败（断网/CSP）再回退宿主 pluginMarket.search（若已配置索引源），仍失败则用构建期离线快照兜底。
  const refreshMarket = useCallback(async () => {
    const gen = ++marketGen.current;
    setMarketFresh(false); // 每轮开始先清：等待/失败期间更新按钮不按缓存操作（审查三轮 P1-1）
    const applyLive = (rawList) => {
      if (gen !== marketGen.current || !mountedRef.current) return false;
      const fresh = normalizeEntries(rawList);
      if (!fresh.length) return false;
      setEntries(fresh);
      setMarketFresh(true);
      writeEntriesCache(fresh);
      setMarketError("");
      return true;
    };
    try {
      const json = await fetchMarketJson(typeof fetch === "function" ? fetch : undefined, MARKET_INDEX, 12000);
      if (applyLive(indexToSnapshotEntries(json))) return true;
      throw new Error("market index contains no other plugins");
    } catch (directError) {
      try {
        const indexes = await ctx.remote.pluginMarket.listIndexes();
        const sources = indexes?.value ?? [];
        const configured = Array.isArray(sources) && sources.some((item) => item?.url === MARKET_INDEX);
        if (configured) {
          const answer = await ctx.remote.pluginMarket.search(MARKET_INDEX, { sort: { kind: "index" }, offset: 0, limit: 100 });
          if (gen !== marketGen.current || !mountedRef.current) return null;
          if (answer && answer.ok !== false && Array.isArray(answer.value?.entries)) {
            const list = answer.value.entries;
            if (applyLive(list)) return list;
            if (gen !== marketGen.current || !mountedRef.current) return null;
            setEntries(normalizeEntries(SNAPSHOT.entries));
            setMarketFresh(false);
            clearEntriesCache();
            setMarketError("");
            return list;
          }
        }
      } catch { /* 回退离线快照 */ }
      if (gen !== marketGen.current || !mountedRef.current) return null;
      setMarketFresh(false); // 失败：更新按钮不可用（审查三轮 P1-1）
      setMarketError(t("marketRefreshFailed") + String(directError?.message || directError || ""));
      return null;
    }
  }, [ctx]);
  useEffect(() => {
    void refreshBundles();
    void refreshMarket();
  }, [refreshBundles, refreshMarket]);

  // 两条横幅共用一个重试入口：清单与索引一起补读，进行中两个按钮同时禁用。
  const [refreshing, setRefreshing] = useState(false);
  const retryReads = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshBundles();
      await refreshMarket();
    } finally {
      setRefreshing(false);
    }
  }, [refreshBundles, refreshMarket]);

  // 让卡片不停在旧状态的整组事件：装完/启停完（plugin-manager/changed）、
  // 索引源配置变了（plugin-market/changed，官方 Discover 也订它）、
  // 连接重置后本机清单可能过期（connection/reset，与官方已安装页同款）。
  useEffect(() => {
    const disposers = [
      ctx.remote.$on("plugin-manager/changed", () => {
        void refreshBundles();
        void refreshMarket();
      }),
      ctx.remote.$on("plugin-market/changed", () => {
        void refreshMarket();
      }),
      typeof ctx.on === "function"
        ? ctx.on("connection/reset", () => {
            void refreshBundles();
          })
        : undefined,
    ];
    return () => {
      for (const dispose of disposers) if (typeof dispose === "function") dispose();
    };
  }, [ctx, refreshBundles, refreshMarket]);

  async function run(name, task, failKey) {
    setBusy(name);
    setMessage(null);
    try {
      const result = await task();
      // 宿主契约：传输层失败是 {ok:false,error}；业务结局看 value.application。
      if (!result || result.ok === false) {
        const reason = result?.error?.message || t("errorUnknown");
        setMessage({ text: t(failKey) + "：" + reason, tone: "error" });
        return;
      }
      const outcome = result.value?.application;
      if (outcome === "failed") {
        setMessage({ text: t(failKey) + "：" + managementText(result.value?.error, t), tone: "error" });
        return;
      }
      if (outcome === "cancelled") setMessage({ text: t("cancelled"), tone: "info" });
      else if (outcome === "overridden") setMessage({ text: t("overridden"), tone: "info" });
      else if (outcome === "restart-required") setMessage({ text: t("restartRequired"), tone: "info" });
      else setMessage({ text: t("done"), tone: "info" });
    } catch (error) {
      setMessage({ text: t(failKey) + "：" + (error?.message || t("errorUnknown")), tone: "error" });
    } finally {
      setBusy("");
      // 只刷新本机清单：市场索引刚取过，不必为一次开关再走一趟网络。
      await refreshBundles();
    }
  }

  const toggle = (entry, next) => {
    // 只有本轮 listBundles 成功确认（ready）才允许写；stale/unknown/loading 一律拒绝。
    if (bundlesState !== "ready") return;
    void run(entry.name, () => ctx.remote.pluginManager.setBundleEnabled(entry.name, next), next ? "enableFailed" : "disableFailed");
  };

  // npm（registry 源）更新：走宿主官方 pluginManager.updateBundle RPC（先查 engines.dsh 兼容性、失败自动回滚装回），
  // 仅当本轮实时索引确认（marketFresh）且本机 bundle.update === "registry" 且市场版本更高时执行。
  async function runNpmUpdate(entry) {
    const plan = canRegistryUpdate(entry, bundles[entry.name], marketFresh);
    if (!plan || bundlesState !== "ready") return;
    setBusy(entry.name);
    setMessage(null);
    try {
      const opts = plan.registry !== undefined ? { registry: plan.registry } : {};
      const res = await ctx.remote.pluginManager.updateBundle(entry.name, plan.version, opts);
      if (!res || res.ok === false) {
        setMessage({ text: t("updateFailed") + "：" + (res?.error?.message || t("errorUnknown")), tone: "error" });
        return;
      }
      const val = res.value !== undefined ? res.value : res;
      const outcome = val?.result?.application;
      const errObj = val?.result?.error;
      if (outcome === "failed") {
        setMessage({ text: t("updateFailed") + "：" + (errObj ? managementText(errObj, t) : t("errorUnknown")), tone: "error" });
      } else if (outcome === "restart-required") {
        setMessage({ text: t("restartRequired"), tone: "info" });
      } else if (outcome === "overridden") {
        setMessage({ text: t("overridden"), tone: "info" });
      } else if (outcome === "cancelled") {
        setMessage({ text: t("cancelled"), tone: "info" });
      } else {
        setMessage({ text: t("done"), tone: "info" });
      }
    } catch (error) {
      setMessage({ text: t("updateFailed") + "：" + (error?.message || String(error)), tone: "error" });
    } finally {
      setBusy("");
      await refreshBundles();
      await refreshMarket();
    }
  }

  // 页签内详情导航：宿主提供 openPage/page/closePage（DSH 0.3.0+）时走受控 page，
  // 宿主顶部自动显示「‹ Nano Market」面包屑留在本页签，不跳到「我的」页签；老宿主无 openPage 时回退 openPackage。
  const openDetail = (entryName) => {
    if (typeof props.openPage === "function") props.openPage(detailPageKey(entryName));
    else if (typeof props.openPackage === "function") props.openPackage(entryName);
  };
  const detailName = typeof props.openPage === "function" ? detailNameFromPage(props.page) : null;

  // 错误统一进四态横幅：unknown=无快照，stale=有上次成功快照（提示「可能已过期」）。
  const bundleNoticeText = bundlesState === "unknown"
    ? t("unknownState")
    : bundlesState === "stale"
      ? (bundleError ? t("stateStaleHint") : t("stateCachedHint"))
      : null;
  const statusBlocks = [
    bundleNoticeText !== null ? jsx("div", { key: "bErr", className: "nmk-notice", children: [
      jsx("span", { children: bundleNoticeText + (bundleError ? "（" + bundleError + "）" : "") }),
      jsx("button", { type: "button", className: "nmk-retry", disabled: refreshing, onClick: () => void retryReads(), children: refreshing ? t("retrying") : t("retry") }),
    ] }) : null,
    marketError ? jsx("div", { key: "mErr", className: "nmk-notice", children: [
      jsx("span", { children: marketError }),
      jsx("button", { type: "button", className: "nmk-retry", disabled: refreshing, onClick: () => void retryReads(), children: refreshing ? t("retrying") : t("retry") }),
    ] }) : null,
    message ? jsx("div", { key: "msg", className: "nmk-msg" + (message.tone === "error" ? " err" : ""), children: message.text }) : null,
  ];

  if (detailName !== null) {
    const entry = entries.find((item) => item.name === detailName);
    const closeDetail = () => {
      if (typeof props.closePage === "function") props.closePage();
    };
    const kvRow = (label, value) => jsxs("div", { key: label, className: "nmk-kvRow", children: [
      jsx("span", { className: "nmk-kvKey", children: label }),
      jsx("span", { className: "nmk-kvVal", children: value || "-" }),
    ] });

    if (!entry) {
      return jsxs("div", { className: "nmk-panel", children: [
        jsx("style", { children: CSS }),
        jsx("button", { type: "button", className: "nmk-linkBtn", onClick: closeDetail, children: "‹ " + t("detailBack") }),
        jsx("div", { className: "nmk-notice", children: t("detailMissing") }),
      ] });
    }

    const bundle = bundles[entry.name];
    const working = busy === entry.name;
    const title = resolve(entry.title) || entry.name;
    const version = presentedVersion(entry);
    const status = bundleStatusOf(bundlesState, bundle);
    const ready = bundlesFresh;
    const installed = status === "enabled" || status === "installed-off";
    const locked = bundle?.readOnlyReason !== undefined || (bundle?.error !== undefined && status !== "enabled");
    const npmPlan = canRegistryUpdate(entry, bundle, marketFresh);
    const gitPayload = installed && entry.installation?.status === "update-available" ? updatePayloadOf(entry) : null;
    const gitTarget = !gitPayload && installed && bundle?.update === "git" && isPinnedGitSpec(version?.install?.spec) ? { packageName: entry.name, version: version.version, spec: version.install.spec } : null;
    const hostGitTarget = gitPayload || gitTarget;
    const switchEl = ready
      ? jsx(P.Switch, {
          checked: status === "enabled",
          label: t("switchAria", { name: title }),
          disabled: switchLockedOut({ working: working || bundlesPending, locked, status, state: bundlesState }),
          onChange: (next) => toggle(entry, next),
        })
      : stateControl({ t, bundlesState, status, pending: bundlesPending, retrying: refreshing, onRetry: () => void retryReads() });
    const detailUpdateBtn = (npmPlan
      ? jsx(P.Button, { variant: "primary", size: "sm", disabled: working || busy !== "" || !ready, onClick: () => void runNpmUpdate(entry), children: working ? t("updating") : (t("update") + " " + npmPlan.version) })
      : null);
    const hostGitBtn = (!npmPlan && typeof props.update === "function" && hostGitTarget)
      ? jsx(P.Button, { variant: "outline", size: "sm", disabled: working || !marketFresh || !ready, onClick: () => props.update(hostGitTarget), children: t("update") })
      : null;

    return jsxs("div", { className: "nmk-panel", children: [
      jsx("style", { children: CSS }),
      jsxs("div", { className: "nmk-detailBar", children: [
        jsx("button", { type: "button", className: "nmk-linkBtn", onClick: closeDetail, children: "‹ " + t("detailBack") }),
        jsx("span", { className: "nmk-versionTag", children: t("title") }),
      ] }),
      jsxs("section", { className: "nmk-detailCard", "data-plugin-package": entry.name, "data-detail-view": "1", "data-bundles-state": bundlesState, children: [
        jsxs("div", { className: "nmk-detailHero", children: [
          jsx("span", { className: "nmk-cardIcon", children: jsx(CardIcon, { src: bundle?.meta?.icon || entry.icon }) }),
          jsxs("div", { className: "nmk-cardMain", children: [
            jsxs("div", { className: "nmk-titleRow", children: [
              jsx("h3", { className: "nmk-detailTitle", children: title }),
              (bundle?.version || version?.version) ? jsx("span", { className: "nmk-versionTag", children: bundle?.version || version?.version }) : null,
              ready && status === "installed-off" ? jsx(P.Tag, { tone: "warning", className: "nmk-statusTag", children: t("stateInstalledOff") }) : null,
              (npmPlan || hostGitTarget) ? jsx(P.Tag, { tone: "info", className: "nmk-statusTag", children: t("stateUpdate") }) : null,
            ] }),
            jsx("p", { className: "nmk-detailDesc", children: resolve(entry.description) }),
          ] }),
        ] }),
        jsxs("div", { className: "nmk-kv", children: [
          kvRow(t("installedVersionLabel"), bundle?.installed ? (bundle.version || "-") : "-"),
          kvRow(t("marketVersionLabel"), version?.version || "-"),
          kvRow(t("dshEngineLabel"), version?.engines?.dsh || "-"),
          kvRow(t("specLabel"), version?.install?.spec || "-"),
        ] }),
        jsxs("div", { className: "nmk-actions", children: [
          switchEl,
          detailUpdateBtn,
          hostGitBtn,
          (!detailUpdateBtn && !hostGitBtn && installed && !switchLockedOut({ working, locked, status, state: bundlesState }) && version?.version)
            ? jsx("span", { className: "nmk-versionTag", children: bundle?.version && isNewerVersion(bundle.version, version.version) === false ? "✓ " + bundle.version : "" })
            : null,
        ] }),
        jsx("div", { className: "nmk-kv", children: [
          typeof props.openPackage === "function"
            ? jsx("button", { type: "button", className: "nmk-linkBtn", onClick: () => props.openPackage(entry.name), children: t("goHostManage") })
            : jsx("span", { className: "nmk-versionTag", children: t("manageOnlyHint") }),
        ] }),
      ] }),
      ...statusBlocks,
    ] });
  }

  return jsxs("div", { className: "nmk-panel", children: [
    jsx("style", { children: CSS }),
    jsxs("section", { className: "nmk-group", children: [
      jsxs("div", { className: "nmk-groupHead", children: [
        jsx("h4", { className: "nmk-groupTitle", children: t("groupTitle") }),
      ] }),
      entries.length === 0
        ? jsx("div", { className: "nmk-empty", children: t("empty") })
        : jsx("ul", { className: "nmk-cards", children: entries.map((entry) => jsx(MarketCard, {
            entry,
            bundle: bundles[entry.name],
            t,
            resolve,
            busy,
            bundlesState,
            bundlesPending,
            marketFresh,
            refreshing,
            key: entry.name,
            onToggle: (next) => toggle(entry, next),
            onOpen: () => openDetail(entry.name),
            onUpdateNpm: (targetEntry) => void runNpmUpdate(targetEntry),
            update: typeof props.update === "function" ? (target) => props.update(target) : undefined,
            onRetry: () => void retryReads(),
          })) }),
    ] }),
    ...statusBlocks,
  ] });
}
const inject = ["slots", "locale", "remote", "remote.pluginMarket", "remote.pluginManager"];

function apply(ctx) {
  if (!ctx.slots) return;
  const t = ctx.locale.bind(NS);
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), "nano-market: dictionaries");
  ctx.slots.inject("plugins.tab", () => ctx.slots.register({
    name: "plugins.tab",
    id: "nano-market",
    order: -1,
    label: () => t("title"),
    // 声明字典命名空间，宿主才会把绑定好的翻译函数注进 props。
    locale: NS,
  }, function NanoMarketTabEntry(props) {
    // 页签的宿主 props 有 install / update / openPackage（slot 契约 PluginTabProps）；ctx 由我们显式带进去，
    // 翻译函数优先用宿主注入的那份（它会随语言切换刷新）。
    return h(TabBoundary, { children: h(NanoMarketTab, { ...props, t: props.t ?? t, ctx }) });
  }));
}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
