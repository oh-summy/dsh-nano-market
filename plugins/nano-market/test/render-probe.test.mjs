// 渲染探针（审查三轮 P0/P1-3 要求）：执行真实客户端源码 + 微 hooks shim + 非空快照。
// 一轮审查的 P0（freshConfirmed ReferenceError）只有这类测试能抓到——纯函数/正则测试全绿是假象。
// 覆盖：① 非空 SNAPSHOT 首渲染不抛错；② 水合窗口开关禁用（fail-closed）；
// ③ 本轮实时数据到达后开关/更新按钮解锁；④ 清单读取失败重新禁用。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "../lib/client.js"), "utf8");

// ---------- 最小 React/hooks shim（只为让组件函数体真实执行） ----------
function makeRuntime() {
  const effects = [];
  const slots = [];
  let hookList = [];
  let cursor = 0;
  const node = (type, props) => ({ type, props: props || {}, children: undefined });
  const normalize = (kids) => (kids === undefined || kids === null ? [] : (Array.isArray(kids) ? kids : [kids]).flat(9).filter((k) => k !== null && k !== undefined && k !== false && k !== true));
  const ReactShim = {
    createElement: (type, props, ...kids) => ({ type, props: props || {}, children: normalize(kids) }),
    Component: class { constructor(props) { this.props = props || {}; this.state = {}; } setState(p) { Object.assign(this.state, typeof p === "function" ? p(this.state) : p); } },
    useState(initial) {
      const i = cursor++;
      if (!(i in hookList)) hookList[i] = { v: typeof initial === "function" ? initial() : initial };
      const slot = hookList[i];
      return [slot.v, (v) => { slot.v = typeof v === "function" ? v(slot.v) : v; }];
    },
    useRef(initial) { const i = cursor++; if (!(i in hookList)) hookList[i] = { current: initial }; return hookList[i]; },
    useEffect(fn) { effects.push(fn); const r = fn(); if (r && typeof r === "function") { /* cleanup 略 */ } }, // 诊断版：立即执行
    useCallback(fn) { return fn; },
  };
  const jsx = (type, props) => ({ type, props: { ...props, children: normalize(props && props.children) } });
  const jsxs = jsx;
  const prim = (name) => { const f = (props) => ({ __prim: name, props: props || {} }); f.__primName = name; return f; };
  const primitives = new Proxy({}, { get: (_, name) => (typeof name === "string" ? prim(name) : undefined) });
  return { ReactShim, jsx, jsxs, primitives, effects, hookList, resetCursor: () => { cursor = 0; } };
}

// ---------- localStorage shim（默认空 → 走构建期快照路径） ----------
const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
};

// ---------- fetch 公网索引直读 mock（默认走 format-1 结构，测试全程零真实外网请求） ----------
let fetchMode = "ok";
let customIndex = null;
const fetchedUrls = [];
const toFormat1 = (list) => ({
  plugins: list.map((e) => ({
    name: e.name, title: e.title, description: e.description, icon: e.icon,
    versions: (e.versions || []).map((v) => ({
      version: v.version,
      ...(v.source ? { source: v.source } : { source: { type: "npm" } }),
      ...(v.engines ? { engines: v.engines } : {}),
    })),
  })),
});
globalThis.fetch = async (url) => {
  fetchedUrls.push(String(url));
  if (fetchMode === "fail") throw new Error("simulated offline");
  const body = fetchMode === "custom" && customIndex ? customIndex : toFormat1(entries);
  return { ok: true, status: 200, json: async () => body };
};

// ---------- 加载真实客户端源码（stub __ModuleLoader__ 捕获工厂） ----------
let factory = null;
globalThis.window = { __ModuleLoader__: { load: (def) => { factory = def.factory; } } };
(0, eval)(source);
if (!factory) throw new Error("client factory not captured");

// ---------- mock ctx / RPC ----------
const MARKET_URL = "https://oh-summy.github.io/dsh-nano-market/index.json";
const entries = [
  { name: "@oh-summy/dsh-remote", title: { zh: "dsh-remote 远程访问" }, description: { zh: "..." },
    versions: [{ version: "0.4.0", update: true, source: { type: "npm" }, install: { spec: "git+https://github.com/oh-summy/dsh-nano-market.git#43f45eff17577fa4208d96c0a424c2042c85d781" } }],
    installation: { status: "update-available" } },
  { name: "@oh-summy/connect-lark", title: { zh: "connect-lark 飞书桥接" }, description: { zh: "..." },
    versions: [{ version: "0.3.0", update: false, install: { spec: "git+https://github.com/oh-summy/dsh-nano-market.git#8abfd8bc60a8a18c21f6335cdc0e973123576830" } }],
    installation: { status: "installed" } },
  { name: "@oh-summy/nano-market", title: { zh: "Nano Market" }, description: { zh: "..." },
    versions: [{ version: "0.2.0", update: false, install: { spec: "git+https://github.com/oh-summy/dsh-nano-market.git#2cb06f1cb440544585e9bee82ddb65b19f8c7eac" } }],
    installation: { status: "not-installed" } },
];
let listBundlesMode = "ok";
let listIndexesEmpty = false;
const updateBundleCalls = [];
let effectCount = 0;
function makeCtx() {
  const registered = [];
  const ctx = {
    slots: { inject: (id, get) => { get(); }, register: (def, component) => { registered.push({ def, component }); return component; } }, // 宿主语义：注入即求值 register: (def, component) => { registered.push({ def, component }); return component; } },
    effect: () => {},
    locale: { bind: () => (k) => k, register: () => {} },
    remote: {
      // 宿主签名严格模拟（listBundlesCompat 的行为级验证）：
      // "ok"          = DSH 0.3.0-rc.3+（声明 1 参 options，0 参调用被 gateway 拒绝）
      // "legacy-host" = DSH 0.2.x（声明 0 参，多传 1 个实参被拒绝）
      // "fail"        = 真实读取失败
      pluginManager: { listBundles: async function () {
        if (listBundlesMode === "fail") throw new Error("listBundlesboom");
        if (listBundlesMode === "legacy-host" && arguments.length !== 0) throw new Error("client api: pluginManager/listBundles expected 0 argument(s), got 1");
        if (listBundlesMode !== "legacy-host" && arguments.length === 0) throw new Error("client api: pluginManager/listBundles expected 1 argument(s), got 0");
        return { ok: true, value: [
          { name: "@oh-summy/dsh-remote", installed: true, enabled: true, version: "0.3.0", update: "registry" },
          { name: "@oh-summy/connect-lark", installed: true, enabled: true, version: "0.3.0", update: "registry" },
        ] };
      },
      updateBundle: async (name, version, options) => {
        updateBundleCalls.push({ name, version, options });
        return { ok: true, value: { from: "0.3.0", to: version, step: "install", result: { changed: true, application: "applied" } } };
      } },
      $on: () => () => {},
      pluginMarket: {
        listIndexes: async () => ({ ok: true, value: listIndexesEmpty ? [] : [{ url: MARKET_URL }] }),
        search: async () => ({ ok: true, value: { entries } }),
      },
    },
  };
  ctx.registered = registered;
  return ctx;
}

// ---------- 渲染工具 ----------
const runtime = makeRuntime();
const requireMock = (name) => {
  if (name === "react") return runtime.ReactShim;
  if (name === "react/jsx-runtime") return { jsx: runtime.jsx, jsxs: runtime.jsxs };
  if (name === "@deepseek-ai/dsh-client-ui-primitives") return runtime.primitives;
  throw new Error("unexpected require: " + name);
};
const mod = factory(requireMock);
const ctx = makeCtx();
mod.apply(ctx);
if (ctx.registered.length !== 1) throw new Error("plugins.tab slot not registered");
const TabEntry = ctx.registered[0].component;
const props = { update: () => {}, openPackage: () => {}, install: () => {} };
const ticks = async (n = 6) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

function collect(tree, within = null, acc = { rows: {}, texts: [] }) {
  if (typeof tree === "string") { acc.texts.push(tree); return acc; }
  if (!tree || typeof tree !== "object") return acc;
  acc.texts ||= [];
  const props = tree.props || {};
  // 函数组件：真实调用（渲染探针的核心——组件体内的 ReferenceError 只有调用才会暴露）
  if (typeof tree.type === "function" && !tree.type.__primName) {
    if (tree.type.name && /NanoMarket|Boundary/.test(tree.type.name)) console.log("DIAG 调用组件:", tree.type.name, "| effects:", runtime ? runtime.effects.length : "?");
    const isClass = /^class[\s{]/.test(String(tree.type));
    const out = isClass ? new tree.type(props).render() : tree.type({ ...props });
    return collect(out, within, acc);
  }
  const pkg = props["data-plugin-package"] || within;
  // loading/stale 时卡片没有 Switch/Button —— 遇到 data-plugin-package 就登记一行，
  // 否则「没有开关」这件事在探针里看不见（旧断言正是这么漏掉假 OFF 的）。
  if (pkg) {
    const row = (acc.rows[pkg] ||= { switches: [], buttons: [] });
    if (props["data-plugin-status"] !== undefined) row.status = props["data-plugin-status"];
    if (props["data-bundles-state"] !== undefined) row.state = props["data-bundles-state"];
  }
  if (tree.type && tree.type.__primName === "Switch") {
    (acc.rows[pkg] ||= { switches: [], buttons: [] }).switches.push({ checked: Boolean(props.checked), disabled: Boolean(props.disabled) });
  }
  if (tree.type && tree.type.__primName === "Button") {
    (acc.rows[pkg] ||= { switches: [], buttons: [] }).buttons.push({ label: String(props.children), disabled: Boolean(props.disabled) });
  }
  const kids = props.children;
  if (Array.isArray(kids)) { for (const kid of kids) collect(kid, pkg, acc); }
  else if (kids && typeof kids === "object") { collect(kids, pkg, acc); }
  else if (typeof kids === "string") acc.texts.push(kids);
  return acc;
}
function render(override) {
  runtime.effects.length = 0;
  runtime.resetCursor();
  return TabEntry({ ...props, ...(override || {}) });
}

test("渲染探针：loading 首屏不抛错、无安装按钮、不渲染 checked:false 的假 OFF 开关", async () => {
  storage.clear();
  const tree = render(); // 旧代码在此处抛 freshConfirmed ReferenceError（一轮 P0）
  const acc = collect(tree);
  // 自我列出修复后市场行不含 nano-market 自己；期望行集合动态对齐构建期内联快照中的所有非自身插件
  const snapshot = JSON.parse(readFileSync(join(here, "../src/market-snapshot.json"), "utf8"));
  const expectedNonSelf = (snapshot.entries || []).map((e) => e.name).filter((n) => n !== "@oh-summy/nano-market").sort();
  assert.ok(expectedNonSelf.includes("@oh-summy/dsh-remote") && expectedNonSelf.includes("@oh-summy/connect-lark"));
  assert.deepEqual(Object.keys(acc.rows).sort(), expectedNonSelf);
  assert.ok(acc.rows["@oh-summy/dsh-remote"]);
  assert.equal(acc.rows["@oh-summy/nano-market"], undefined);
  for (const row of Object.values(acc.rows)) {
    assert.equal(row.buttons.filter((b) => b.label === "install").length, 0, "不得再有安装按钮");
    assert.equal(row.status, "loading", "从未成功读过清单 = loading，不得当成 not-installed");
    assert.equal(row.state, "loading");
    assert.equal(row.switches.length, 0, "loading 不渲染 Switch（checked:false 会被读成 OFF）");
  }
  const hasText = (needle) => acc.texts.some((text) => String(text).includes(needle));
  assert.ok(hasText("stateLoading"), "显示中性「读取中…」占位");
  assert.ok(!hasText("stateStaleNotInstalled"), "loading 绝不能显示「未安装」");
  assert.ok(acc.texts.includes("retry"), "卡片内有重试入口");
});

test("渲染探针：实时数据到达后开关解锁、可更新行出现可用更新按钮", async () => {
  const tree1 = render();
  collect(tree1); // 组件在此处真实执行（effects 入队）
  for (const fn of runtime.effects) await fn(); // 执行挂载 effects（refreshBundles + refreshMarket）
  await ticks();
  runtime.effects.length = 0;
  const tree2 = render(); // 状态已更新：bundlesFresh/marketFresh = true
  const acc = collect(tree2);
  const remote = acc.rows["@oh-summy/dsh-remote"];
  const lark = acc.rows["@oh-summy/connect-lark"];
  assert.ok(remote && lark, "实时数据后其它插件行渲染");
  assert.equal(acc.rows["@oh-summy/nano-market"], undefined, "市场自身行已被过滤（自我列出修复）");
  for (const sw of remote.switches) assert.equal(sw.disabled, false, "bundlesFresh 后开关解锁");
  for (const sw of lark.switches) assert.equal(sw.disabled, false);
  const updates = remote.buttons.filter((b) => b.label === "update");
  assert.equal(updates.length, 1, "可更新行应有更新按钮");
  for (const b of updates) assert.equal(b.disabled, false, "marketFresh 后更新按钮解锁");
  assert.equal(lark.buttons.filter((b) => b.label === "update").length, 0, "已最新行不得有更新按钮");
});

test("渲染探针：0.2.x 旧宿主（0 参签名）经回退路径也能读到清单并解锁开关", async () => {
  listBundlesMode = "legacy-host";
  const tree1 = render();
  collect(tree1);
  for (const fn of runtime.effects) await fn();
  await ticks();
  runtime.effects.length = 0;
  const tree2 = render();
  const acc = collect(tree2);
  const remote = acc.rows["@oh-summy/dsh-remote"];
  assert.ok(remote, "旧宿主回退成功后插件行正常渲染");
  for (const sw of remote.switches) assert.equal(sw.disabled, false, "旧宿主回退成功后开关解锁");
  listBundlesMode = "ok";
});

test("渲染探针：清单读取失败但有上次成功快照 → stale 保留上次已知、无 Switch、可重试", async () => {
  listBundlesMode = "fail";
  const tree1 = render();
  collect(tree1);
  for (const fn of runtime.effects) await fn();
  await ticks();
  runtime.effects.length = 0;
  const tree2 = render();
  const acc = collect(tree2);
  assert.ok(Object.keys(acc.rows).length >= 1, "读取失败路径也必须渲染出插件行（不得被边界吞成空树）");
  for (const row of Object.values(acc.rows)) {
    assert.equal(row.state, "stale", "有上次成功快照 + 本次失败 = stale");
    assert.equal(row.switches.length, 0, "stale 不渲染实时 Switch（不按过期状态操作）");
  }
  const hasText = (needle) => acc.texts.some((text) => String(text).includes(needle));
  assert.ok(hasText("stateStale"), "显示「状态可能过期」徽标");
  assert.ok(hasText("stateStaleHint"), "横幅说明上次已知状态可能过期");
  assert.ok(hasText("stateStaleEnabled"), "上次成功快照里的启用状态仍在");
  assert.ok(acc.texts.includes("retry"), "重试入口仍在");
  listBundlesMode = "ok";
});

// 遍历整棵树收集匹配节点（会展开函数组件推进 hook 游标，因此每次调用都必须搭配新的 render()）
function findNodes(tree, pred, out = []) {
  if (!tree || typeof tree !== "object") return out;
  if (Array.isArray(tree)) { for (const k of tree) findNodes(k, pred, out); return out; }
  if (typeof tree.type === "function" && !tree.type.__primName) {
    const isClass = /^class[\s{]/.test(String(tree.type));
    const rendered = isClass ? new tree.type(tree.props || {}).render() : tree.type({ ...(tree.props || {}) });
    return findNodes(rendered, pred, out);
  }
  if (pred(tree)) out.push(tree);
  if (tree.props && tree.props.children) findNodes(tree.props.children, pred, out);
  return out;
}
const inspectNodes = (override, pred) => findNodes(render(override), pred);

test("0.2.2：服务器未配置 pluginMarket 索引源时也能直读公网 index.json 拿到数说，且不列出 Nano Market 自身", async () => {
  storage.clear();
  fetchMode = "custom";
  listIndexesEmpty = true;
  customIndex = { plugins: [
    { name: "@oh-summy/dsh-remote", title: { zh: "dsh-remote" }, description: { zh: "r" }, versions: [{ version: "0.7.1", source: { type: "npm" } }] },
    { name: "@oh-summy/nano-market", title: { zh: "Nano Market" }, description: { zh: "self" }, versions: [{ version: "0.2.1", source: { type: "npm" } }] },
    { name: "@oh-summy/connect-lark", title: { zh: "connect-lark" }, description: { zh: "l" }, versions: [{ version: "0.3.0", source: { type: "npm" } }] },
    { name: "@oh-summy/data-voice", title: { zh: "DataVoice 数说" }, description: { zh: "数说" }, versions: [{ version: "0.3.1", source: { type: "npm" } }] },
  ] };
  render(); // 重置游标后启动挂载 effects
  runtime.effects.length = 0;
  const mountTree = render(); collect(mountTree);
  for (const fn of runtime.effects) await fn();
  await ticks(20);
  runtime.effects.length = 0;
  const acc = collect(render());
  assert.ok(fetchedUrls.some((u) => u === MARKET_URL), "应当请求公网市场 index.json");
  assert.deepEqual(Object.keys(acc.rows).sort(), ["@oh-summy/connect-lark", "@oh-summy/data-voice", "@oh-summy/dsh-remote"], "含数说且不含 Nano Market 自身");
  fetchMode = "ok"; listIndexesEmpty = false; customIndex = null; storage.clear();
});

test("0.2.2：点击列表卡片调用 openPage 在 Nano Market 页签内打开详情，不跳「我的」（openPackage 仅在显式点击管理链接时调用）", async () => {
  storage.clear();
  const openedPages = [];
  const openedPackages = [];
  let hostPage;
  const closePage = () => { hostPage = undefined; };
  const openPage = (k) => { openedPages.push(k); hostPage = k; };
  const openPackage = (n) => { openedPackages.push(n); };
  const propsModern = () => ({ openPage, closePage, openPackage, page: hostPage });
  render(propsModern());
  const mountTree = render(propsModern()); collect(mountTree);
  for (const fn of runtime.effects) await fn();
  await ticks(20);
  runtime.effects.length = 0;

  const openBtns = inspectNodes(propsModern(), (n) => n.props && n.props.className === "nmk-cardOpen nmk-cardTitle");
  assert.ok(openBtns.length >= 2, "卡片标题按钮存在");
  openBtns[0].props.onClick();
  assert.equal(openedPages.length, 1, "点击卡片调用 openPage 打开页签内详情");
  assert.deepEqual(openedPackages, [], "点击卡片绝不调用 openPackage 跳到「我的」页签");

  const detailNodes = inspectNodes(propsModern(), (n) => n.props && n.props["data-detail-view"] === "1");
  assert.equal(detailNodes.length, 1, "当前渲染 Nano Market 自己的详情视图");
  assert.equal(detailNodes[0].props["data-plugin-package"], "@oh-summy/dsh-remote");
  assert.equal(inspectNodes(propsModern(), (n) => n.props && n.props.className === "nmk-cards").length, 0, "详情视图下不再并列渲染市场列表");

  const manageBtns = inspectNodes(propsModern(), (n) => n.props && n.props.className === "nmk-linkBtn" && String(n.props.children) === "goHostManage");
  assert.equal(manageBtns.length, 1);
  manageBtns[0].props.onClick();
  assert.deepEqual(openedPackages, ["@oh-summy/dsh-remote"], "只有用户显式点管理链接才打开宿主「我的」详情");

  const backBtns = inspectNodes(propsModern(), (n) => n.props && n.props.className === "nmk-linkBtn" && String(n.props.children).startsWith("‹ "));
  assert.ok(backBtns.length >= 1, "详情页有返回按钮");
  backBtns[0].props.onClick();
  assert.equal(hostPage, undefined, "closePage 后 hostPage 清空");
  assert.equal(inspectNodes(propsModern(), (n) => n.props && n.props["data-detail-view"] === "1").length, 0);
  assert.equal(inspectNodes(propsModern(), (n) => n.props && n.props.className === "nmk-cards").length, 1);
});

test("0.2.2：npm（registry）插件更新走宿主官方 updateBundle RPC（精确版本与 registry 参数）", async () => {
  storage.clear();
  fetchMode = "ok";
  render();
  const mountTree = render(); collect(mountTree);
  for (const fn of runtime.effects) await fn();
  await ticks(20);
  runtime.effects.length = 0;
  updateBundleCalls.length = 0;
  const btns = inspectNodes(undefined, (n) => n.type && n.type.__primName === "Button" && n.props && String(n.props.children) === "update");
  assert.ok(btns.length >= 1, "有 npm 可更新按钮");
  btns[0].props.onClick();
  await ticks(30);
  assert.equal(updateBundleCalls.length, 1, "调用一次 updateBundle");
  assert.equal(updateBundleCalls[0].name, "@oh-summy/dsh-remote");
  assert.equal(updateBundleCalls[0].version, "0.4.0");
});
