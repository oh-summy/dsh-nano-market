// 卡片编辑器与共享 IconColorPanel 的深度真实渲染单测：
// 不同于只检查 vnode 外壳的浅层测试，这里真实执行每一层函数组件与 Hook（能拦截 ReferenceError / 子组件崩溃这类真浏览器级问题）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createDeepRenderer() {
  const cacheByPath = new Map();
  let visitedPaths = new Set();
  let curSlots = null;
  let hookIdx = 0;

  const ReactShim = {
    Fragment: "fragment",
    createElement: (type, props, ...children) => ({
      type,
      props: Object.assign({}, props || {}, { children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) }),
    }),
    useState: (init) => {
      const i = hookIdx++;
      if (!(i in curSlots)) curSlots[i] = { value: typeof init === "function" ? init() : init };
      const slot = curSlots[i];
      const set = (next) => { slot.value = typeof next === "function" ? next(slot.value) : next; };
      return [slot.value, set];
    },
    useRef: (init) => {
      const i = hookIdx++;
      if (!(i in curSlots)) curSlots[i] = { current: init };
      return curSlots[i];
    },
    useMemo: (fn) => { hookIdx++; return fn(); },
    useCallback: (fn) => { hookIdx++; return fn; },
    useEffect: (fn, deps) => {
      const i = hookIdx++;
      const prev = curSlots[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
      if (changed) {
        if (prev && typeof prev.cleanup === "function") { try { prev.cleanup(); } catch {} }
        let cleanup;
        try { const c = fn(); if (typeof c === "function") cleanup = c; } catch {}
        curSlots[i] = { deps, cleanup };
      }
    },
  };

  function renderNode(node, path) {
    if (node === null || node === undefined || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((c, i) => renderNode(c, path + "/" + i));
    if (typeof node.type === "function") {
      visitedPaths.add(path);
      let slots = cacheByPath.get(path);
      if (!slots) { slots = []; cacheByPath.set(path, slots); }
      const prevSlots = curSlots, prevIdx = hookIdx;
      curSlots = slots; hookIdx = 0;
      let out;
      try { out = node.type(node.props || {}); } finally { curSlots = prevSlots; hookIdx = prevIdx; }
      return renderNode(out, path + ":r");
    }
    const kids = node.props && Array.isArray(node.props.children) ? node.props.children.map((c, i) => renderNode(c, path + "/" + i)) : [];
    return Object.assign({}, node, { props: Object.assign({}, node.props, { children: kids }) });
  }

  return {
    ReactShim,
    render: (fn) => { visitedPaths = new Set(); const out = renderNode(fn(), "root"); for (const k of Array.from(cacheByPath.keys())) { if (!visitedPaths.has(k)) cacheByPath.delete(k); } return out; },
  };
}

function walk(tree, visit) {
  if (tree === null || tree === undefined || typeof tree !== "object") return;
  if (Array.isArray(tree)) { for (const x of tree) walk(x, visit); return; }
  visit(tree);
  if (tree.props && Array.isArray(tree.props.children)) for (const c of tree.props.children) walk(c, visit);
}

function mountCardEditorForTest() {
  const renderer = createDeepRenderer();
  const code = fs.readFileSync(path.resolve(__dirname, "../lib/client.js"), "utf8")
    .replace("function DataVoiceStarterCardEditor(props) {", "globalThis.__testEditor = DataVoiceStarterCardEditor; function DataVoiceStarterCardEditor(props) {");
  let factory = null;
  const localStorageMap = new Map();
  const sandbox = {
    console, URL, AbortController, Promise, Object, Array, Math, JSON, String, Number, Boolean, Set, Map, Date, Error, RegExp, Symbol,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    localStorage: { getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null), setItem: (k, v) => localStorageMap.set(k, String(v)), removeItem: (k) => localStorageMap.delete(k) },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: { baseURI: "http://127.0.0.1:3080/", head: { appendChild: () => {} }, createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {} }), addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [], hidden: true },
    window: { location: { href: "http://127.0.0.1:3080/", origin: "http://127.0.0.1:3080" }, innerWidth: 1440, addEventListener: () => {}, removeEventListener: () => {} },
    __ModuleLoader__: {
      load(def) {
        factory = () => def.factory((mod) => {
          if (mod === "react") return renderer.ReactShim;
          if (mod === "@deepseek-ai/dsh-client-ui-primitives") return new Proxy({}, { get: () => (p) => renderer.ReactShim.createElement("div", p) });
          return {};
        });
      },
    },
  };
  sandbox.window.__ModuleLoader__ = sandbox.__ModuleLoader__;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "lib/client.js" });
  factory();
  const Editor = sandbox.__testEditor;
  assert.equal(typeof Editor, "function", "拿到真实的 DataVoiceStarterCardEditor 组件函数");

  function Harness(props) {
    const [card, setCard] = renderer.ReactShim.useState(props.initialCard);
    const [expanded, setExpanded] = renderer.ReactShim.useState(props.initialExpanded === true);
    return renderer.ReactShim.createElement(Editor, {
      card, index: { sources: [{ id: "src1", name: "示例源" }], tables: [] },
      idxLabel: "#1", first: true, last: true,
      expanded, onToggleExpand: () => setExpanded(!expanded),
      onChange: (nc) => setCard(nc),
      onUp: () => {}, onDown: () => {}, onDelete: () => {},
    });
  }
  return { renderer, Harness };
}

test("深度渲染 1：点 Logo 展开共享 IconColorPanel 全链路无异常（无标题旁蓝点、无下拉框、无预览胶囊、无完成按钮、30px 正方形宫格）", () => {
  const { renderer, Harness } = mountCardEditorForTest();
  const initialCard = { id: "c1", title: "数据源概况体检", prompt: "请体检", items: [], icon: "activity", color: "sky" };
  const tree1 = renderer.render(() => renderer.ReactShim.createElement(Harness, { initialCard, initialExpanded: false }));

  // 第一行结构检查：标题 input 后紧跟右侧操作组 div（没有多余蓝色圆点按钮）
  let titleInput = null;
  walk(tree1, (n) => { if (!titleInput && n.props && n.props.className === "dvsc-title-inline") titleInput = n; });
  assert.ok(titleInput, "第一行直接就是标题输入框");
  const seqBtns = []; walk(tree1, (n) => { if (n.props && n.props["data-dv-seq-toggle"]) seqBtns.push(n); });
  const logoBtns = []; walk(tree1, (n) => { if (n.props && n.props["data-dv-logo-btn"]) logoBtns.push(n); });
  assert.equal(seqBtns.length, 1, "第一行有序号折叠按钮");
  assert.equal(logoBtns.length, 1, "第一行有 Logo 按钮");

  // 点击序号按钮：展开卡片编辑区（数据源 + 提示词），展开区不含名称行
  seqBtns[0].props.onClick();
  const treeExpanded = renderer.render(() => renderer.ReactShim.createElement(Harness, { initialCard, initialExpanded: false }));
  const textareas = []; walk(treeExpanded, (n) => { if (n.type === "textarea") textareas.push(n); });
  assert.equal(textareas.length, 1, "点击序号展开后显示提示词输入框");

  // 点击 Logo 按钮：展开共享选择器面板（真实执行 IconColorPanel 函数体）
  logoBtns[0].props.onClick();
  const treeOpen = renderer.render(() => renderer.ReactShim.createElement(Harness, { initialCard, initialExpanded: false }));
  let panelRoot = null;
  walk(treeOpen, (n) => { if (!panelRoot && n.props && n.props["data-dv-shared-icon-color-panel"]) panelRoot = n; });
  assert.ok(panelRoot, "点击 Logo 成功渲染出共享 IconColorPanel（无 ReferenceError）");

  const tabs = []; walk(panelRoot, (n) => { if (n.props && n.props["data-dv-icon-tab"]) tabs.push(n); });
  assert.ok(tabs.length >= 9, "顶部有最近+全部+各业务分类标签");
  assert.equal(tabs[0].props["data-dv-icon-tab"], "recent", "第一个标签是「最近」");

  const allText = JSON.stringify(panelRoot.props.children);
  assert.ok(!allText.includes("完成"), "面板里没有「完成」按钮文字");
  assert.ok(!allText.includes("起始页胶囊实时预览"), "面板里没有重复的标题预览胶囊");
  let hasSelect = false; walk(panelRoot, (n) => { if (n.type === "select") hasSelect = true; });
  assert.equal(hasSelect, false, "面板里不再有下拉框");

  const icons = []; walk(panelRoot, (n) => { if (n.props && n.props["data-dv-icon-pick"]) icons.push(n); });
  assert.ok(icons.length > 5, "「最近」默认展示常用图标集合");
  for (const b of icons) { assert.equal(b.props.style.width, "30px"); assert.equal(b.props.style.height, "30px"); }
});

test("深度渲染 2：点选图标立即生效并自动收起选择面板；再打开点色板立即换色并可在最近标签看到新选图标", () => {
  const { renderer, Harness } = mountCardEditorForTest();
  const initialCard = { id: "c1", title: "成交趋势", prompt: "看趋势", items: [], icon: "activity", color: "sky" };
  const props = { initialCard, initialExpanded: false };
  let tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));

  // 打开 Logo 面板，切到「全部」标签
  walk(tree, (n) => { if (n.props && n.props["data-dv-logo-btn"]) n.props.onClick(); });
  tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));
  walk(tree, (n) => { if (n.props && n.props["data-dv-icon-tab"] === "all") n.props.onClick(); });
  tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));

  // 点击 rocket 图标
  const rocketBtns = []; walk(tree, (n) => { if (n.props && n.props["data-dv-icon-pick"] === "rocket") rocketBtns.push(n); });
  assert.ok(rocketBtns.length === 1);
  rocketBtns[0].props.onClick();
  tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));

  let panelAfter = null; walk(tree, (n) => { if (!panelAfter && n.props && n.props["data-dv-shared-icon-color-panel"]) panelAfter = n; });
  assert.equal(panelAfter, null, "选中图标后选择面板自动关闭");
  const logoBtns = []; walk(tree, (n) => { if (n.props && n.props["data-dv-logo-btn"]) logoBtns.push(n); });
  assert.ok(JSON.stringify(logoBtns[0]).includes("rocket") || logoBtns[0].props["aria-label"].includes("增长起飞"), "Logo 已变为刚选的 rocket 图标");

  // 重新打开 Logo 面板，默认「最近」第一个应是 rocket
  logoBtns[0].props.onClick();
  tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));
  const recentPicks = [];
  let panelRoot = null; walk(tree, (n) => { if (!panelRoot && n.props && n.props["data-dv-shared-icon-color-panel"]) panelRoot = n; });
  walk(panelRoot, (n) => { if (n.props && n.props["data-dv-icon-pick"]) recentPicks.push(n); });
  assert.equal(recentPicks[0].props["data-dv-icon-pick"], "rocket", "「最近」标签第一个就是刚选过的 rocket");

  // 点色板换色：立即更新 Logo 背景色且面板保持打开
  walk(tree, (n) => { if (n.props && n.props["data-dv-color-swatch"] === "pink") n.props.onClick(); });
  tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));
  logoBtns.length = 0; walk(tree, (n) => { if (n.props && n.props["data-dv-logo-btn"]) logoBtns.push(n); });
  assert.equal(logoBtns[0].props.style.background, "#fdf2f8", "点粉色板后 Logo 按钮底色立即变成樱花粉");
  panelAfter = null; walk(tree, (n) => { if (!panelAfter && n.props && n.props["data-dv-shared-icon-color-panel"]) panelAfter = n; });
  assert.ok(panelAfter, "点色板后面板保持打开方便继续试色（外部点击关闭）");
});
