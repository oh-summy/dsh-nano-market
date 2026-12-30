// Nano Market 标签页的纯逻辑（无 React / 无宿主依赖）——
// 单独成文件让测试可以 import 后行为级验证（归一化 → 更新目标选择 → 更新载荷），
// 构建时 build-client.mjs 会剥掉 export 关键字、拼接进客户端包体（client.js 在工厂作用域内直接可见）。

// 快照与宿主搜索结果归一成同一形状：名字、描述、图标、版本与安装规格。
// versions[].compatibility 必须保留——宿主用它说明该版本与运行中的 DSH 是否兼容。
// versions[].update 必须保留——宿主对已安装插件算好的更新资格（布尔）：
//   只有「同仓库同目录、目标版本更高、bundle.update === git」的版本才会是 true；
//   「更新」按钮的资格判定完全以它为准，npm 源与跨仓库版本天然不会出现。
export function normalizeEntry(raw) {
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
export const SELF_PACKAGE = "@oh-summy/nano-market";

export function normalizeEntries(raws) {
  return (raws || []).filter((raw) => raw && raw.name !== SELF_PACKAGE).map(normalizeEntry);
}

// 官方 Discover 的 installable() 同规则：兼容，或该精确组合已被豁免。
// 快照路径没有 compatibility 字段（构建期无法判定），交给宿主安装弹窗把关。
export function installable(compatibility) {
  return compatibility === undefined || compatibility.compatible === true || compatibility.exempted === true;
}

export function presentedVersion(entry) {
  return entry.versions?.find((item) => item.version === entry.defaultVersion) || entry.versions?.[0];
}

export function prerelease(version) {
  return version.split("+")[0]?.includes("-") === true;
}

// 官方 plugin-market 的 updateTarget 同规则：对外展示的版本优先，
// 它不可更新（或未装本机清单没得比）时找第一个非预发布的可更新版本。
export function updateTarget(entry) {
  const updatable = (version) => version.update && installable(version.compatibility);
  const presented = presentedVersion(entry);
  return updatable(presented) ? presented : entry.versions?.find((version) => updatable(version) && !prerelease(version.version));
}

// 「更新」按钮的载荷 = PluginTabUpdate（slot 契约）：
//   spec 用目标版本的 install.spec（官方 DiscoverSection 同一取法），
//   update 只是宿主算好的资格布尔，不带 spec。
// 无合格目标 / 无 install 规格 / 非本市场更新的形态 → null（调用方不渲染按钮）。
export function updatePayloadOf(entry) {
  const target = updateTarget(entry);
  if (!target?.update || !target.install?.spec) return null;
  return { packageName: entry.name, version: target.version, spec: target.install.spec };
}

// ---------- 首屏状态缓存（localStorage）分字段校验 ----------
// 缓存只负责「看得对」（视觉水合）；操作资格由本轮实时数据决定（bundlesFresh/marketFresh 门控）。
// 每个字段独立 savedAt：一类过期/损坏只丢自己，绝不被另一字段的写入「续期复活」（审查二轮 P1-4）。
export const STATE_CACHE_TTL = 30 * 60 * 1000;
function validSavedAt(raw, now, ttlMs) {
  return Number.isFinite(raw.savedAt) && now - raw.savedAt <= ttlMs && raw.savedAt <= now + 60_000;
}
export function parseEntriesCache(raw, now = Date.now(), ttlMs = STATE_CACHE_TTL) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (!Array.isArray(raw.entries) || raw.entries.length === 0) return null;
  if (!validSavedAt(raw, now, ttlMs)) return null;
  return { entries: raw.entries };
}
export function parseBundlesCache(raw, now = Date.now(), ttlMs = STATE_CACHE_TTL) {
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
export function bundleStatusOf(bundlesState, bundle) {
  if (bundlesState === "loading") return "loading";
  if (bundlesState === "unknown") return "unknown";
  if (bundle?.installed) return bundle.enabled ? "enabled" : "installed-off";
  if (bundle?.availability === "installation") return "provided";
  return "not-installed";
}

// 开关锁定条件单一实现：忙、只读、宿主内置、未装入，或清单不是 ready（loading/stale/unknown）一律不得操作。
// 非 ready 时 UI 不渲染 Switch（另见 client.js 的中性占位分支），这里只是第二道闸。
export function switchLockedOut({ working, locked, status, state }) {
  return Boolean(working || locked || state !== "ready" || status === "provided" || status === "not-installed");
}

// ---------- Format-1 索引直读转换与更新能力判定（纯函数，无宿主依赖） ----------

// 与 scripts/install-target.mjs 同规则：npm 源 -> name@version（带 registry）；git 源 -> git+<url>.git#<commit>[&path:/...]
export function specForVersion(name, version) {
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
export function compareVersions(a, b) {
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
export function defaultVersionOf(versions) {
  const names = (versions || []).map((item) => item.version);
  const stable = names.filter((name) => !/-/.test(name));
  return highestOf(stable.length ? stable : names);
}

// 把公网 Format-1 index.json 直接转成快照同构的条目（过滤市场自身；规格换算与快照脚本完全一致）。
export function indexToSnapshotEntries(indexJson) {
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

export function isNewerVersion(installed, candidate) {
  if (!installed || !candidate) return false;
  return compareVersions(String(candidate), String(installed)) > 0;
}

export function isRegistrySpec(spec) {
  return /^(?:@[^/\s]+\/)?[^@\s/]+@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(spec || ""));
}

export function isPinnedGitSpec(spec) {
  return /^git\+https:\/\/[^#]+#[0-9a-f]{40}(?:&path:\/.+)?$/.test(String(spec || ""));
}

// npm/registry 更新资格判定：只有本轮市场索引已确认（marketFresh）、本机清单确认已安装、
// 宿主声明该包为 registry 更新方式（bundle.update === "registry"，排除 link:/readOnly/跨源安装）
// 且市场目标版本严格高于本机版本时才开放——绝不拿陈旧快照触发更新。
export function canRegistryUpdate(entry, bundle, marketFresh) {
  if (!marketFresh || !bundle || !bundle.installed) return null;
  if (bundle.update !== "registry") return null;
  if (bundle.readOnlyReason !== undefined) return null;
  const target = presentedVersion(entry);
  if (!target || !target.version || !isNewerVersion(bundle.version, target.version)) return null;
  if (!target.install || !isRegistrySpec(target.install.spec)) return null;
  return { version: target.version, ...(target.install.registry !== undefined ? { registry: target.install.registry } : {}) };
}

// 页签内详情页 key（宿主 props.openPage / props.page 受控契约）
export function detailPageKey(name) {
  return "pkg:" + encodeURIComponent(String(name || ""));
}
export function detailNameFromPage(page) {
  if (typeof page !== "string" || !page.startsWith("pkg:")) return null;
  try {
    const name = decodeURIComponent(page.slice(4));
    return name || null;
  } catch {
    return null;
  }
}

// 刷新失败或不在线时的市场索引拉取结果判定（纯函数便于测试）
export function fetchMarketJson(fetchImpl, url, timeoutMs = 12000) {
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
