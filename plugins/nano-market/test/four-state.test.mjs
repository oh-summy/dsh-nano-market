// Issue #37：本机安装清单四态（loading / ready / stale / unknown）组件行为测试。
// 用 deferred Promise 驱动真实的 lib/client.js（含构建期内联快照），逐帧断言
// 「不渲染假 OFF 开关、不显示假未安装、stale 保留上次已知但禁用写操作」。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "../lib/client.js"), "utf8");
const snapshotJson = JSON.parse(readFileSync(join(here, "../src/market-snapshot.json"), "utf8"));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function readDictionary(name) {
  const at = source.indexOf("const " + name + " = {");
  if (at < 0) throw new Error("dictionary not found: " + name);
  const open = source.indexOf("{", at);
  const end = source.indexOf("\n};", at);
  return new Function("return " + source.slice(open, end + 2))();
}
const zh = readDictionary("zh");
const en = readDictionary("en");

function translate(key, vars) {
  let text = zh[key] ?? key;
  if (vars) {
    for (const name of Object.keys(vars)) text = text.split("{" + name + "}").join(String(vars[name]));
  }
  return text;
}

const MARKET_URL = "https://oh-summy.github.io/dsh-nano-market/index.json";
const MARKET_PLUGINS = [
  {
    name: "@oh-summy/dsh-remote",
    title: { zh: "dsh-remote 远程访问", en: "dsh-remote" },
    description: { zh: "远程访问", en: "remote" },
    versions: [{ version: "0.4.0", engines: { dsh: ">=0.2.1-rc.4" }, source: { type: "npm" } }],
  },
  {
    name: "@oh-summy/connect-lark",
    title: { zh: "connect-lark 飞书桥接", en: "connect-lark" },
    description: { zh: "飞书桥接", en: "bridge" },
    versions: [{ version: "0.3.1", source: { type: "npm" } }],
  },
];

function toFormat1(plugins) {
  return {
    plugins: plugins.map((entry) => ({
      name: entry.name,
      title: entry.title,
      description: entry.description,
      icon: entry.icon,
      versions: entry.versions.map((version) => ({
        version: version.version,
        ...(version.engines ? { engines: version.engines } : {}),
        ...(version.source ? { source: version.source } : { source: { type: "npm" } }),
      })),
    })),
  };
}

function bundleList(enabled = true) {
  return [
    { name: "@oh-summy/dsh-remote", installed: true, enabled, version: "0.3.0", update: "registry" },
    { name: "@oh-summy/connect-lark", installed: true, enabled: true, version: "0.3.1", update: "registry" },
  ];
}

// ---------------------------------------------------------------------------
// 最小但组件感知的 hooks 运行时：
// - 只有 NanoMarketTab 使用 hooks（CardIcon 跳过执行，避免共享 slot 串位）；
// - useEffect 按 deps 只跑一次（不像 render-probe 那样每次 render 重跑）；
// - setState 标记 dirty，settle() 自动重渲染直到没有新的同步状态变化。
// ---------------------------------------------------------------------------
function createHarness(options = {}) {
  const store = new Map(Object.entries(options.storage || {}));
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };

  const fetched = [];
  let fetchImpl = options.fetch ?? (async () => ({ ok: true, status: 200, json: async () => toFormat1(options.plugins ?? MARKET_PLUGINS) }));
  globalThis.fetch = async (url, init) => { fetched.push(String(url)); return fetchImpl(url, init); };

  let listIndexesImpl = options.listIndexes ?? (async () => ({ ok: true, value: [] }));
  let searchImpl = options.search ?? (async () => ({ ok: true, value: { entries: [] } }));
  let listBundlesImpl = options.listBundles ?? (() => Promise.resolve({ ok: true, value: bundleList(true) }));

  const calls = { listBundles: 0, listBundlesArgs: [], setEnabled: [], updateBundle: [] };
  const listeners = new Map();
  const registered = [];

  const ctx = {
    slots: {
      inject: (id, get) => { get(); },
      register: (def, component) => { registered.push({ def, component }); return component; },
    },
    effect: () => {},
    locale: { bind: () => (key) => key, register: () => {}, getSnapshot: () => ({ active: "zh" }) },
    remote: {
      pluginManager: {
        listBundles: function (...args) {
          calls.listBundles += 1;
          calls.listBundlesArgs.push(args.length);
          return listBundlesImpl(...args);
        },
        setBundleEnabled: async (name, next) => { calls.setEnabled.push({ name, next }); return { ok: true, value: { application: "applied" } }; },
        updateBundle: async (...args) => { calls.updateBundle.push(args); return { ok: true, value: { result: { application: "applied" } } }; },
      },
      pluginMarket: {
        listIndexes: async (...args) => listIndexesImpl(...args),
        search: async (...args) => searchImpl(...args),
      },
      $on: (name, cb) => {
        if (!listeners.has(name)) listeners.set(name, []);
        listeners.get(name).push(cb);
        return () => { const list = listeners.get(name) || []; const at = list.indexOf(cb); if (at >= 0) list.splice(at, 1); };
      },
    },
  };

  const hookData = [];
  let hookCursor = 0;
  let dirty = false;
  const pendingEffects = [];
  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const useSlot = (create) => { const i = hookCursor++; if (hookData[i] === undefined) hookData[i] = create(); return hookData[i]; };

  const ReactShim = {
    Component: class {
      constructor(props) { this.props = props || {}; this.state = {}; }
      setState(next) { this.state = { ...this.state, ...(typeof next === "function" ? next(this.state) : next) }; }
    },
    createElement: (type, props, ...kids) => ({ type, props: { ...(props || {}), ...(kids.length ? { children: kids.length === 1 ? kids[0] : kids } : {}) } }),
    useState(initial) {
      const box = useSlot(() => ({ v: typeof initial === "function" ? initial() : initial }));
      return [box.v, (next) => {
        const value = typeof next === "function" ? next(box.v) : next;
        if (!Object.is(value, box.v)) { box.v = value; dirty = true; }
      }];
    },
    useRef(initial) { return useSlot(() => ({ current: initial })); },
    useCallback(fn, deps) {
      const slot = useSlot(() => ({ fn, deps }));
      if (!sameDeps(slot.deps, deps)) { slot.fn = fn; slot.deps = deps; }
      return slot.fn;
    },
    useEffect(fn, deps) {
      const slot = useSlot(() => ({ fn, deps, mounted: false, cleanup: null }));
      if (!slot.mounted || !sameDeps(slot.deps, deps)) { slot.fn = fn; slot.deps = deps; slot.mounted = true; pendingEffects.push(slot); }
    },
  };

  const prim = (name) => { const f = (props) => ({ __prim: name, props: props || {} }); f.__primName = name; return f; };
  const primitives = new Proxy({}, { get: (_, name) => (typeof name === "string" ? prim(name) : undefined) });

  function expand(node) {
    if (node === null || node === undefined || typeof node === "boolean") return null;
    if (typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map(expand);
    const props = node.props || {};
    if (typeof node.type === "function") {
      if (node.type.__primName) return { ...node, props: { ...props, children: expand(props.children) } };
      if (node.type.name === "CardIcon") return node; // 不执行：它自己的 useState 会占用共享 slot
      if (node.type.prototype && typeof node.type.prototype.render === "function") {
        const instance = new node.type(props);
        return expand(instance.render());
      }
      return expand(node.type(props));
    }
    if (props.children !== undefined) return { ...node, props: { ...props, children: expand(props.children) } };
    return node;
  }

  let factory = null;
  globalThis.window = { __ModuleLoader__: { load: (def) => { factory = def.factory; } } };
  (0, eval)(source);
  const mod = factory((name) => {
    if (name === "react") return ReactShim;
    if (name === "react/jsx-runtime") return { jsx: (t, p) => ({ type: t, props: p || {} }), jsxs: (t, p) => ({ type: t, props: p || {} }) };
    if (name === "@deepseek-ai/dsh-client-ui-primitives") return primitives;
    throw new Error("unexpected require: " + name);
  });
  mod.apply(ctx);
  if (registered.length !== 1) throw new Error("plugins.tab slot not registered");
  const TabEntry = registered[0].component;

  let currentProps = { update: options.update ?? (() => {}), openPackage: options.openPackage ?? (() => {}), openPage: options.openPage ?? (() => {}), t: translate, ...(options.props || {}) };
  let tree = null;

  function renderNow() { hookCursor = 0; return expand(TabEntry({ ...currentProps })); }

  function runEffects() {
    const list = pendingEffects.splice(0);
    for (const slot of list) {
      if (typeof slot.cleanup === "function") { try { slot.cleanup(); } catch { /* cleanup 失败不影响测试 */ } }
      const out = slot.fn();
      slot.cleanup = typeof out === "function" ? out : null;
    }
  }

  async function settle() {
    for (let i = 0; i < 80; i++) {
      if (pendingEffects.length) { runEffects(); continue; }
      if (dirty) { dirty = false; tree = renderNow(); continue; }
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (pendingEffects.length || dirty) continue;
      break;
    }
    return tree;
  }

  async function mount(extra) {
    if (extra) currentProps = { ...currentProps, ...extra };
    tree = renderNow();
    return settle();
  }

  function emit(name) {
    for (const cb of [...(listeners.get(name) || [])]) cb();
  }

  return {
    ctx, store, calls, fetched, listeners,
    mount, settle, emit, snapshot: () => tree, renderNow,
    setListBundles: (fn) => { listBundlesImpl = fn; },
    setFetch: (fn) => { fetchImpl = fn; },
    setListIndexes: (fn) => { listIndexesImpl = fn; },
    setSearch: (fn) => { searchImpl = fn; },
  };
}

// ---------------------------------------------------------------------------
// 展开后树的查询工具（expand 已把函数组件展开成宿主元素 / primitives）
// ---------------------------------------------------------------------------
function allNodes(node, pred, out = []) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) { for (const kid of node) allNodes(kid, pred, out); return out; }
  if (pred(node)) out.push(node);
  if (node.props) allNodes(node.props.children, pred, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node) + " ";
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "object") return textOf(node.props && node.props.children);
  return "";
}

const switches = (tree) => allNodes(tree, (n) => n.type && n.type.__primName === "Switch");
const buttons = (tree) => allNodes(tree, (n) => n.type && n.type.__primName === "Button");
const cards = (tree) => allNodes(tree, (n) => n.type === "li" && n.props && n.props["data-plugin-package"] && n.props["data-bundles-state"] !== undefined);
const cardOf = (tree, name) => cards(tree).find((c) => c.props["data-plugin-package"] === name);
const switchOf = (tree, name) => { const card = cardOf(tree, name); return card ? allNodes(card, (n) => n.type && n.type.__primName === "Switch")[0] : undefined; };
const updateButtonOf = (tree, name) => {
  const card = cardOf(tree, name);
  if (!card) return undefined;
  return allNodes(card, (n) => n.type && n.type.__primName === "Button" && textOf(n).trim() === zh.update)[0];
};
const retryButtons = (tree) => allNodes(tree, (n) => n.type === "button" && n.props && String(n.props.className || "").split(" ").includes("nmk-retry"));
const detailSection = (tree) => allNodes(tree, (n) => n.props && n.props["data-detail-view"] === "1")[0];

// ---------------------------------------------------------------------------
// 1) 首次 pending（loading）
// ---------------------------------------------------------------------------
test("#37 loading：首次 pending 不渲染 Switch、不显示未安装，显示读取中占位与重试", async () => {
  const pending = deferred();
  const h = createHarness();
  h.setListBundles(() => pending.promise);
  const tree = await h.mount();

  assert.equal(h.calls.listBundles, 1);
  assert.equal(switches(tree).length, 0, "loading 不得渲染任何 Switch（checked:false 会被读成 OFF）");
  const list = cards(tree);
  assert.equal(list.length, 2);
  for (const card of list) {
    assert.equal(card.props["data-bundles-state"], "loading");
    assert.equal(card.props["data-plugin-status"], "loading");
  }
  const text = textOf(tree);
  assert.ok(text.includes(zh.stateLoading), "显示「读取中…」占位");
  assert.ok(!text.includes("未安装"), "loading 不得出现未安装");
  assert.ok(text.includes(zh.retry), "提供重试入口");
  assert.ok(retryButtons(tree).length >= 2, "卡片内各有明确重试按钮");
});

// ---------------------------------------------------------------------------
// 2) 首次 reject（unknown）
// ---------------------------------------------------------------------------
test("#37 unknown：首次 reject 无 OFF Switch，显示状态未知与重试，重试可重新读取", async () => {
  const first = deferred();
  const h = createHarness();
  h.setListBundles(() => first.promise);
  await h.mount();
  first.reject(new Error("listBundles boom"));
  let tree = await h.settle();

  assert.equal(switches(tree).length, 0, "unknown 不渲染任何 Switch");
  for (const card of cards(tree)) {
    assert.equal(card.props["data-bundles-state"], "unknown");
    assert.equal(card.props["data-plugin-status"], "unknown");
  }
  const text = textOf(tree);
  assert.ok(text.includes(zh.stateUnknown), "显示「状态未知」占位");
  assert.ok(text.includes(zh.unknownState), "横幅说明读取失败");
  assert.ok(text.includes("listBundles boom"), "带出错误原因");
  assert.ok(text.includes(zh.retry), "显示重试入口");

  const retries = retryButtons(tree);
  assert.ok(retries.length >= 1);
  assert.equal(retries[0].props.disabled, false, "unknown 的重试可用");
  assert.equal(buttons(tree).filter((b) => textOf(b).trim() === zh.update).length, 0, "unknown 下没有更新写操作");

  h.setListBundles(() => Promise.resolve({ ok: true, value: bundleList(true) }));
  retries[0].props.onClick();
  tree = await h.settle();
  assert.equal(h.calls.listBundles, 2, "重试重新走 ctx.remote.pluginManager.listBundles");
  assert.ok(switches(tree).length >= 2, "重试成功后恢复 ON/OFF Switch");
  assert.ok(!cards(tree).some((c) => c.props["data-bundles-state"] === "unknown"));
});

// ---------------------------------------------------------------------------
// 3) enabled=true 成功 → reject → stale → retry 成功 → 再失败
// ---------------------------------------------------------------------------
test("#37 stale：ready(enabled) 后失败显示上次已知已启用/可能过期、无 Switch、写操作禁用；重试恢复，再失败快照不丢", async () => {
  const h = createHarness();
  const first = deferred();
  h.setListBundles(() => first.promise);
  await h.mount();

  first.resolve({ ok: true, value: bundleList(true) });
  let tree = await h.settle();
  const sw = switchOf(tree, "@oh-summy/dsh-remote");
  assert.ok(sw, "ready 后渲染 Switch");
  assert.equal(sw.props.checked, true, "enabled=true → Switch checked");
  assert.equal(sw.props.disabled, false, "ready 后开关可操作");
  const update = updateButtonOf(tree, "@oh-summy/dsh-remote");
  assert.ok(update, "ready + marketFresh 有更新按钮");
  assert.equal(update.props.disabled, false, "ready + marketFresh 更新按钮可操作");

  // Issue #37 复审：已 ready 后正常刷新在途保持 ready（开关不闪没、不冒充过期），写操作在途暂禁；真正失败才进 stale
  const second = deferred();
  h.setListBundles(() => second.promise);
  h.emit("plugin-manager/changed");
  tree = await h.settle();
  assert.ok(switches(tree).length >= 1, "已确认 ready 后后台刷新在途保持实时 Switch，不闪回「状态可能过期」");
  assert.equal(switchOf(tree, "@oh-summy/dsh-remote").props.disabled, true, "刷新在途开关暂时禁点防重入");

  second.reject(new Error("listBundles boom #2"));
  tree = await h.settle();
  assert.equal(switches(tree).length, 0, "stale 绝不渲染实时开关");
  const staleCard = cardOf(tree, "@oh-summy/dsh-remote");
  assert.equal(staleCard.props["data-bundles-state"], "stale");
  assert.equal(staleCard.props["data-plugin-status"], "enabled", "上次快照里的 enabled 保留");
  const staleText = textOf(tree);
  assert.ok(staleText.includes(zh.stateStaleEnabled), "显示「上次已知：已启用」");
  assert.ok(staleText.includes(zh.stateStale), "显示「状态可能过期」");
  assert.ok(staleText.includes("listBundles boom #2"), "带出失败原因");
  assert.ok(staleText.includes(zh.retry));
  const staleUpdate = updateButtonOf(tree, "@oh-summy/dsh-remote");
  assert.ok(staleUpdate, "stale 仍渲染更新入口（明确禁用而不是消失）");
  assert.equal(staleUpdate.props.disabled, true, "stale 禁用更新写操作");

  // retry → 成功：清错误并恢复 ready
  const third = deferred();
  h.setListBundles(() => third.promise);
  const retry = retryButtons(tree)[0];
  assert.equal(retry.props.disabled, false, "stale 时重试可用");
  retry.props.onClick();
  tree = await h.settle();
  third.resolve({ ok: true, value: bundleList(true) });
  tree = await h.settle();
  assert.ok(switchOf(tree, "@oh-summy/dsh-remote"), "重试成功后恢复 ready Switch");
  assert.equal(cardOf(tree, "@oh-summy/dsh-remote").props["data-bundles-state"], "ready");
  assert.ok(!textOf(tree).includes(zh.stateStaleHint), "成功后过期提示消失");
  assert.ok(!textOf(tree).includes("listBundles boom #2"), "成功后错误信息消失");
  assert.equal(switchOf(tree, "@oh-summy/dsh-remote").props.checked, true);

  // 再失败：快照不丢
  const fourth = deferred();
  h.setListBundles(() => fourth.promise);
  h.emit("plugin-manager/changed");
  await h.settle();
  fourth.reject(new Error("listBundles boom #3"));
  tree = await h.settle();
  assert.equal(switches(tree).length, 0);
  assert.ok(textOf(tree).includes(zh.stateStaleEnabled), "再次失败仍显示上次已知已启用");
  assert.equal(cardOf(tree, "@oh-summy/dsh-remote").props["data-plugin-status"], "enabled");
  assert.equal(cardOf(tree, "@oh-summy/dsh-remote").props["data-bundles-state"], "stale");
});

// ---------------------------------------------------------------------------
// 4) { ok:false } 与 HTML / 非法载荷解析失败 → 同一模型
// ---------------------------------------------------------------------------
test("#37 错误统一模型：{ok:false} 与 HTML/非法载荷都走同一入口（无快照 unknown / 有快照 stale）", async () => {
  const h = createHarness();
  h.setListBundles(() => Promise.resolve({ ok: false, error: { message: "rpc said no" } }));
  let tree = await h.mount();

  assert.equal(switches(tree).length, 0);
  for (const card of cards(tree)) assert.equal(card.props["data-bundles-state"], "unknown");
  assert.equal(cardOf(tree, "@oh-summy/dsh-remote").props["data-plugin-status"], "unknown");
  assert.ok(textOf(tree).includes("rpc said no"), "ok:false 也进入 unknown 错误横幅");

  // 重试返回 HTML（解析失败）→ 仍 unknown，绝不清空/伪装
  let htmlCalls = 0;
  h.setListBundles(() => { htmlCalls += 1; return Promise.resolve("<!doctype html><html><body>oops</body></html>"); });
  retryButtons(tree)[0].props.onClick();
  tree = await h.settle();
  assert.equal(htmlCalls, 1);
  for (const card of cards(tree)) {
    assert.equal(card.props["data-bundles-state"], "unknown", "HTML 载荷 → unknown（无快照）");
    assert.equal(card.props["data-plugin-status"], "unknown");
  }
  assert.equal(switches(tree).length, 0);

  // 成功：建立快照 → ready
  h.setListBundles(() => Promise.resolve({ ok: true, value: bundleList(true) }));
  retryButtons(tree)[0].props.onClick();
  tree = await h.settle();
  assert.equal(cardOf(tree, "@oh-summy/dsh-remote").props["data-bundles-state"], "ready");
  assert.ok(switches(tree).length > 0);

  // 有快照后 ok:false → stale（快照仍在）
  h.setListBundles(() => Promise.resolve({ ok: false, error: { message: "ok false again" } }));
  h.emit("plugin-manager/changed");
  tree = await h.settle();
  assert.equal(cardOf(tree, "@oh-summy/dsh-remote").props["data-bundles-state"], "stale");
  assert.equal(cardOf(tree, "@oh-summy/dsh-remote").props["data-plugin-status"], "enabled");
  assert.equal(switches(tree).length, 0);
  assert.ok(textOf(tree).includes("ok false again"));

  // 有快照后 HTML → stale（快照仍在）
  h.setListBundles(() => Promise.resolve("<!doctype html>"));
  h.emit("plugin-manager/changed");
  tree = await h.settle();
  assert.equal(cardOf(tree, "@oh-summy/dsh-remote").props["data-bundles-state"], "stale");
  assert.equal(cardOf(tree, "@oh-summy/dsh-remote").props["data-plugin-status"], "enabled", "HTML 解析失败也不清空快照");
  assert.equal(switches(tree).length, 0);
});

// ---------------------------------------------------------------------------
// 5) cachedEntries 存在但无 cachedBundles
// ---------------------------------------------------------------------------
test("#37 首屏缓存：只有 cachedEntries 没有 cachedBundles → loading，绝不把所有卡片冒充未安装", async () => {
  const entriesCache = { entries: snapshotJson.entries, savedAt: Date.now() };
  const h = createHarness({ storage: { "nmk-entries-cache": JSON.stringify(entriesCache) } });
  const pending = deferred();
  h.setListBundles(() => pending.promise);
  const tree = await h.mount();

  const list = cards(tree);
  assert.ok(list.length >= 2, "entries 缓存仍可先渲染卡片");
  for (const card of list) {
    assert.equal(card.props["data-bundles-state"], "loading");
    assert.equal(card.props["data-plugin-status"], "loading");
    assert.notEqual(card.props["data-plugin-status"], "not-installed", "cachedEntries 绝不能冒充 bundles 已加载");
  }
  assert.equal(switches(tree).length, 0);
  const text = textOf(tree);
  assert.ok(text.includes(zh.stateLoading));
  assert.ok(!text.includes("未安装"));
  assert.ok(!text.includes(zh.stateStaleNotInstalled));

  pending.resolve({ ok: true, value: bundleList(true) });
  const readyTree = await h.settle();
  assert.equal(cardOf(readyTree, "@oh-summy/dsh-remote").props["data-bundles-state"], "ready");
  assert.equal(cardOf(readyTree, "@oh-summy/dsh-remote").props["data-plugin-status"], "enabled");
});

// ---------------------------------------------------------------------------
// 6) cachedBundles 存在：先 stale（上次已知 + 正在刷新），本轮成功后才 ready
// ---------------------------------------------------------------------------
test("#37 首屏缓存：cachedBundles 先展示上次已知（stale/正在刷新）不出 Switch；本轮成功才 ready", async () => {
  const bundlesCache = {
    bundles: { "@oh-summy/dsh-remote": { installed: true, enabled: true, version: "0.3.0", update: "registry" } },
    savedAt: Date.now(),
  };
  const h = createHarness({ storage: { "nmk-bundles-cache": JSON.stringify(bundlesCache) } });
  const pending = deferred();
  h.setListBundles(() => pending.promise);
  const tree = await h.mount();

  const cachedCard = cardOf(tree, "@oh-summy/dsh-remote");
  assert.equal(cachedCard.props["data-bundles-state"], "stale", "缓存未本轮确认 = stale，不是 ready");
  assert.equal(cachedCard.props["data-plugin-status"], "enabled", "展示上次已知状态");
  assert.equal(switches(tree).length, 0, "缓存快照未确认前不渲染实时 Switch");
  const text = textOf(tree);
  assert.ok(text.includes(zh.stateStaleEnabled));
  assert.ok(text.includes(zh.stateStale));
  assert.ok(text.includes(zh.stateRefreshing), "标出正在刷新");
  assert.ok(text.includes(zh.stateCachedHint), "横幅说明正在刷新上次已知清单");

  pending.resolve({ ok: true, value: bundleList(true) });
  const readyTree = await h.settle();
  assert.equal(cardOf(readyTree, "@oh-summy/dsh-remote").props["data-bundles-state"], "ready");
  assert.equal(switchOf(readyTree, "@oh-summy/dsh-remote").props.checked, true);
  assert.ok(switches(readyTree).length >= 2);
  assert.ok(!textOf(readyTree).includes(zh.stateCachedHint), "本轮成功后缓存提示消失");
});

// ---------------------------------------------------------------------------
// 7) 详情页：hostGitBtn 同样按 marketFresh + 清单 ready 门控；stale 无 Switch
// ---------------------------------------------------------------------------
const GIT_SPEC = "git+https://github.com/example/git-plugin.git#" + "a".repeat(40);
const GIT_ENTRY = {
  name: "@oh-summy/git-plugin",
  title: { zh: "git-plugin 示例" },
  description: { zh: "git 更新示例" },
  versions: [{ version: "2.0.0", update: true, install: { spec: GIT_SPEC }, engines: { dsh: ">=0.2.1-rc.4" } }],
  defaultVersion: "2.0.0",
  installation: { status: "update-available" },
};
const GIT_BUNDLE = { name: "@oh-summy/git-plugin", installed: true, enabled: true, version: "1.0.0", update: "git" };

test("#37 详情页：hostGitBtn 按 marketFresh + 清单 ready 门控；stale 无 Switch、上次已知仍显示", async () => {
  const h = createHarness({
    fetch: async () => { throw new Error("direct index offline"); },
    listIndexes: async () => ({ ok: true, value: [{ url: MARKET_URL }] }),
    search: async () => ({ ok: true, value: { entries: [GIT_ENTRY] } }),
  });
  const first = deferred();
  h.setListBundles(() => first.promise);
  await h.mount();
  first.resolve({ ok: true, value: [GIT_BUNDLE] });
  let tree = await h.settle();

  // 进入页签内详情（openPage/page 契约）
  tree = await h.mount({ page: "pkg:" + encodeURIComponent(GIT_ENTRY.name) });
  const section = detailSection(tree);
  assert.ok(section, "渲染详情页");
  assert.equal(section.props["data-bundles-state"], "ready");
  assert.equal(allNodes(section, (n) => n.type && n.type.__primName === "Switch").length, 1);
  let hostGit = allNodes(section, (n) => n.type && n.type.__primName === "Button" && textOf(n).trim() === zh.update);
  assert.equal(hostGit.length, 1, "详情页有 hostGitBtn");
  assert.equal(hostGit[0].props.disabled, false, "ready + marketFresh → hostGitBtn 可用");

  // marketFresh 变 false（市场索引本轮确认失败）→ hostGitBtn 必须禁用（与列表一致）
  h.setListIndexes(async () => ({ ok: true, value: [] }));
  h.emit("plugin-market/changed");
  tree = await h.settle();
  hostGit = allNodes(detailSection(tree), (n) => n.type && n.type.__primName === "Button" && textOf(n).trim() === zh.update);
  assert.equal(hostGit[0].props.disabled, true, "marketFresh=false → hostGitBtn 禁用");

  // 恢复市场新鲜度
  h.setListIndexes(async () => ({ ok: true, value: [{ url: MARKET_URL }] }));
  h.setSearch(async () => ({ ok: true, value: { entries: [GIT_ENTRY] } }));
  h.emit("plugin-market/changed");
  tree = await h.settle();
  hostGit = allNodes(detailSection(tree), (n) => n.type && n.type.__primName === "Button" && textOf(n).trim() === zh.update);
  assert.equal(hostGit[0].props.disabled, false, "marketFresh 恢复且 ready → hostGitBtn 可用");

  // 清单读取失败（有快照）→ 详情 stale：无 Switch、上次已知、hostGitBtn 禁用
  h.setListBundles(() => Promise.reject(new Error("detail boom")));
  h.emit("plugin-manager/changed");
  tree = await h.settle();
  const staleSection = detailSection(tree);
  assert.equal(staleSection.props["data-bundles-state"], "stale");
  assert.equal(allNodes(staleSection, (n) => n.type && n.type.__primName === "Switch").length, 0, "stale 详情不渲染 Switch");
  const staleText = textOf(staleSection);
  assert.ok(staleText.includes(zh.stateStaleEnabled), "详情保留上次已知已启用");
  assert.ok(staleText.includes(zh.stateStale), "详情显示状态可能过期");
  hostGit = allNodes(staleSection, (n) => n.type && n.type.__primName === "Button" && textOf(n).trim() === zh.update);
  assert.equal(hostGit[0].props.disabled, true, "stale → hostGitBtn 禁用");
});
