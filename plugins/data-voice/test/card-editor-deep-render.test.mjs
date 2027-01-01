// 卡片编辑器与共享 IconColorPanel 的深度真实渲染单测（整棵子树函数组件与 Hook 真实执行）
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
function findOne(tree, pred) { let hit = null; walk(tree, (n) => { if (!hit && pred(n)) hit = n; }); return hit; }
function findAll(tree, pred) { const out = []; walk(tree, (n) => { if (pred(n)) out.push(n); }); return out; }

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
  assert.equal(typeof Editor, "function");

  function Harness(props) {
    const [card, setCard] = renderer.ReactShim.useState(props.initialCard);
    const [expanded, setExpanded] = renderer.ReactShim.useState(props.initialExpanded === true);
    return renderer.ReactShim.createElement(Editor, {
      card,
      index: { sources: props.sources || [{ id: "src1", name: "示例源" }], tables: props.tables || [] },
      idxLabel: "#1", first: true, last: true,
      expanded, onToggleExpand: () => setExpanded(!expanded),
      onChange: (nc) => setCard(nc),
      onUp: () => {}, onDown: () => {}, onDelete: () => {},
    });
  }
  return { renderer, Harness };
}

test("深度渲染 1：第一行点击边界明确（标题右侧空白热区点击可折叠/展开、标题输入不冒泡）；配色行在 Logo 宫格上方且无完成按钮", () => {
  const { renderer, Harness } = mountCardEditorForTest();
  const initialCard = { id: "c1", title: "数据源概况体检", prompt: "请体检", items: [], icon: "activity", color: "sky" };
  const props = { initialCard, initialExpanded: false };
  let tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));

  // 标题右侧空白热区存在并位于标题输入框之后
  const spacer = findOne(tree, (n) => n.props && n.props["data-dv-fold-spacer"] === "c1");
  assert.ok(spacer, "存在标题右侧空白折叠热区");
  assert.equal(spacer.props.style.flex, 1, "空白热区 flex:1 占满标题右侧空白");
  assert.equal(spacer.props.style.cursor, "pointer", "空白热区鼠标为手型指针");

  // 初始折叠无提示词 textarea，点击空白热区 -> 展开；再点 -> 收起
  assert.equal(findAll(tree, (n) => n.type === "textarea").length, 0);
  spacer.props.onClick();
  tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));
  assert.equal(findAll(tree, (n) => n.type === "textarea").length, 1, "点标题右侧空白区展开卡片");

  // 点击标题 input 的 onClick（有 stopPropagation），不会收起卡片
  findOne(tree, (n) => n.props && n.props.className === "dvsc-title-inline").props.onClick({ stopPropagation: () => {} });
  tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));
  assert.equal(findAll(tree, (n) => n.type === "textarea").length, 1, "点击标题输入框不会触发折叠");

  // 打开 Logo 面板检查配色行在宫格上方
  findOne(tree, (n) => n.props && n.props["data-dv-logo-btn"]).props.onClick();
  tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));
  const panelRoot = findOne(tree, (n) => n.props && n.props["data-dv-shared-icon-color-panel"]);
  assert.ok(panelRoot, "共享面板渲染成功");
  const rows = panelRoot.props.children;
  assert.equal(rows[0].props["data-dv-picker-swatch-row"], "1", "配色行在 Logo 宫格上方（第 1 行）");
  assert.equal(rows[2].props["data-dv-picker-icon-grid"], "1", "Logo 宫格在第 3 行");
  assert.ok(!JSON.stringify(rows).includes("完成"), "没有完成按钮");
});

test("深度渲染 2：实时预览模式——连续换图标与换色都不自动收起面板，可即时看 Logo 变化；点外部关闭后再开最近第一位是最新图标", () => {
  const { renderer, Harness } = mountCardEditorForTest();
  const initialCard = { id: "c1", title: "成交趋势", prompt: "看趋势", items: [], icon: "activity", color: "sky" };
  const props = { initialCard, initialExpanded: false };
  let tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));
  const renderAgain = () => renderer.render(() => renderer.ReactShim.createElement(Harness, props));

  findOne(tree, (n) => n.props && n.props["data-dv-logo-btn"]).props.onClick();
  tree = renderAgain();
  findOne(tree, (n) => n.props && n.props["data-dv-icon-tab"] === "all").props.onClick();
  tree = renderAgain();

  // 连选 2 个图标（rocket 再 crown），模拟用户挑选预览，面板始终保持打开！
  findOne(tree, (n) => n.props && n.props["data-dv-icon-pick"] === "rocket").props.onClick();
  tree = renderAgain();
  assert.ok(findOne(tree, (n) => n.props && n.props["data-dv-shared-icon-color-panel"]), "选第一个图标后面板保持打开供继续挑选");
  findOne(tree, (n) => n.props && n.props["data-dv-icon-pick"] === "crown").props.onClick();
  tree = renderAgain();
  assert.ok(findOne(tree, (n) => n.props && n.props["data-dv-shared-icon-color-panel"]), "选第二个图标后面板依然保持打开");
  const logoAfterCrowns = findOne(tree, (n) => n.props && n.props["data-dv-logo-btn"]);
  assert.ok(logoAfterCrowns.props["aria-label"].includes("皇冠会员"), "Logo 实时预览为最新选的皇冠图标");

  // 再点色板换色，面板也保持打开
  findOne(tree, (n) => n.props && n.props["data-dv-color-swatch"] === "pink").props.onClick();
  tree = renderAgain();
  assert.equal(findOne(tree, (n) => n.props && n.props["data-dv-logo-btn"]).props.style.background, "#fdf2f8", "Logo 底色实时变为粉色");
  assert.ok(findOne(tree, (n) => n.props && n.props["data-dv-shared-icon-color-panel"]), "换色后面板依旧保持打开");

  // 再点 Logo 触发按钮（相当于外部切换关闭）收起面板，重开后「最近」第一位为最后选的 crown
  findOne(tree, (n) => n.props && n.props["data-dv-logo-btn"]).props.onClick();
  tree = renderAgain();
  assert.equal(findOne(tree, (n) => n.props && n.props["data-dv-shared-icon-color-panel"]), null, "面板成功收起");
  findOne(tree, (n) => n.props && n.props["data-dv-logo-btn"]).props.onClick();
  tree = renderAgain();
  const recentPicks = findAll(findOne(tree, (n) => n.props && n.props["data-dv-shared-icon-color-panel"]), (n) => n.props && n.props["data-dv-icon-pick"]);
  assert.equal(recentPicks[0].props["data-dv-icon-pick"], "crown", "重开后「最近」第一格是最后选择的 crown");
});

test("深度渲染 3：精美自定义数据源选择面板（无原生 select 下拉框、图标行可选、搜索过滤、范围胶囊选择单表并添加）", () => {
  const { renderer, Harness } = mountCardEditorForTest();
  const sources = [{ id: "srcA", name: "电商零售源", kind: "local" }, { id: "srcB", name: "会员 CRM 源", kind: "sqlite" }];
  const tables = [{ sourceId: "srcA", tableId: "orders", displayName: "订单表" }, { sourceId: "srcA", tableId: "refunds", displayName: "退款表" }];
  const initialCard = { id: "c1", title: "测试源选择", prompt: "分析", items: [], icon: "activity", color: "sky" };
  const props = { initialCard, initialExpanded: true, sources, tables };
  let tree = renderer.render(() => renderer.ReactShim.createElement(Harness, props));
  const renderAgain = () => renderer.render(() => renderer.ReactShim.createElement(Harness, props));

  findOne(tree, (n) => n.props && n.props["data-dv-source-trigger"]).props.onClick();
  tree = renderAgain();
  const panel = findOne(tree, (n) => n.props && n.props["data-dv-source-panel"]);
  assert.ok(panel, "数据源自定义面板展开");
  assert.equal(findAll(panel, (n) => n.type === "select").length, 0, "面板中不再使用原生 select 下拉框");
  assert.equal(findAll(panel, (n) => n.props && n.props["data-dv-source-option"]).length, 2, "展示两个可选数据源行");
  assert.ok(findOne(panel, (n) => n.props && n.props["aria-label"] === "搜索数据源"), "顶部有搜索输入框");

  // 点选 srcA -> 出现引用范围胶囊（整张数据源 + 订单表 + 退款表）
  findOne(panel, (n) => n.props && n.props["data-dv-source-option"] === "srcA").props.onClick();
  tree = renderAgain();
  const panel2 = findOne(tree, (n) => n.props && n.props["data-dv-source-panel"]);
  const chips = findAll(panel2, (n) => n.props && n.props["data-dv-scope-chip"]);
  assert.equal(chips.length, 3, "出现整张数据源 + 2 张表的胶囊选项");
  // 选 orders 胶囊并点添加引用
  findOne(panel2, (n) => n.props && n.props["data-dv-scope-chip"] === "orders").props.onClick();
  tree = renderAgain();
  findOne(tree, (n) => n.props && n.props["data-dv-source-add-confirm"]).props.onClick();
  tree = renderAgain();
  assert.equal(findOne(tree, (n) => n.props && n.props["data-dv-source-panel"]), null, "添加后数据源面板自动收起");
  assert.ok(JSON.stringify(tree).includes("订单表"), "卡片数据源行已出现刚绑定的「订单表」标签");
});


test('深度渲染 4：所有删除均有二次确认（卡片删除按钮两次点击才删；引用小标签移除也需两次点击）', () => {
  const renderer = createDeepRenderer();
  const code = fs.readFileSync(path.resolve(__dirname, '../lib/client.js'), 'utf8')
    .replace('function DataVoiceStarterCardEditor(props) {', 'globalThis.__testEditor = DataVoiceStarterCardEditor; function DataVoiceStarterCardEditor(props) {');
  let factory = null;
  const sandbox = {
    console, URL, AbortController, Promise, Object, Array, Math, JSON, String, Number, Boolean, Set, Map, Date, Error, RegExp, Symbol,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    document: { baseURI: 'http://127.0.0.1:3080/', addEventListener: () => {}, removeEventListener: () => {}, querySelectorAll: () => [] },
    window: { location: { href: 'http://127.0.0.1:3080/' }, addEventListener: () => {}, removeEventListener: () => {} },
    __ModuleLoader__: { load(def) { factory = () => def.factory((m) => m === 'react' ? renderer.ReactShim : {}); } },
  };
  sandbox.window.__ModuleLoader__ = sandbox.__ModuleLoader__;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'lib/client.js' });
  factory();
  const Editor = sandbox.__testEditor;

  let deletedCount = 0;
  function H(props) {
    const [card, setCard] = renderer.ReactShim.useState(props.card);
    return renderer.ReactShim.createElement(Editor, {
      card, index: { sources: [{ id: 's1', name: '源A' }], tables: [] },
      idxLabel: '#1', first: true, last: true, expanded: true,
      onToggleExpand: () => {}, onChange: (nc) => setCard(nc),
      onUp: () => {}, onDown: () => {}, onDelete: () => { deletedCount++; },
    });
  }
  const props = { card: { id: 'c1', title: '卡一', prompt: 'p', items: [{ sourceId: 's1', label: '源A' }], icon: 'activity', color: 'sky' } };
  const renderIt = () => renderer.render(() => renderer.ReactShim.createElement(H, props));

  // 卡片删除：点第一次 -> deletedCount 仍为 0，按钮进入 confirming 态
  let delBtn = findOne(renderIt(), (n) => n.type === 'button' && n.props['data-dv-card-delete']);
  assert.ok(delBtn, '渲染出真实卡片删除 <button>');
  assert.equal(delBtn.props['data-confirm-state'], 'idle');
  delBtn.props.onClick({ stopPropagation: () => {} });
  let tree = renderIt();
  delBtn = findOne(tree, (n) => n.type === 'button' && n.props['data-dv-card-delete']);
  assert.equal(deletedCount, 0, '第一次点击卡片删除不执行');
  assert.equal(delBtn.props['data-confirm-state'], 'confirming', '进入确认态');
  assert.ok(JSON.stringify(delBtn.props.children).includes('确认?'), '显示确认?提示');
  delBtn.props.onClick({ stopPropagation: () => {} });
  assert.equal(deletedCount, 1, '第二次点击才真正执行 onDelete');

  // 引用移除小按钮：点第一次引用仍在，点第二次才移除
  let rmBtn = findOne(renderIt(), (n) => n.type === 'button' && n.props['data-dv-remove-ref'] !== undefined);
  assert.ok(rmBtn, '引用标签上有二次确认移除按钮');
  rmBtn.props.onClick({ stopPropagation: () => {} });
  tree = renderIt();
  assert.ok(findOne(tree, (n) => n.props && n.props.title && String(n.props.title).startsWith('发送时自动携带 @')), '第一次点击移除引用不移除');
  rmBtn = findOne(tree, (n) => n.type === 'button' && n.props['data-dv-remove-ref'] !== undefined);
  rmBtn.props.onClick({ stopPropagation: () => {} });
  tree = renderIt();
  assert.equal(findOne(tree, (n) => n.props && n.props.title && String(n.props.title).startsWith('发送时自动携带 @')), null, '第二次点击移除引用成功');
});

test('深度渲染 5：起始页三按钮语义——折叠仅当前会话生效（其他会话展开），叉关闭需二次确认且全局持久化隐藏所有新会话', async () => {
  const renderer = createDeepRenderer();
  const code = fs.readFileSync(path.resolve(__dirname, '../lib/client.js'), 'utf8')
    .replace('function DataVoiceStarterPanel(props) {', 'globalThis.__testStarterPanel = DataVoiceStarterPanel; function DataVoiceStarterPanel(props) {');
  let factory = null;
  const snap = { sources: [], tables: [], starterCardsEnabled: true };
  const savedFlags = [];
  const sandbox = {
    console, URL, AbortController, Promise, Object, Array, Math, JSON, String, Number, Boolean, Set, Map, Date, Error, RegExp, Symbol,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 10, 20)), clearTimeout, setInterval: () => 0, clearInterval: () => {},
    fetch: async () => ({ ok: true, status: 200, json: async () => snap }),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    document: { baseURI: 'http://127.0.0.1:3080/', head: { appendChild: () => {} }, createElement: () => ({ style: {}, setAttribute: () => {} }), addEventListener: () => {}, removeEventListener: () => {}, querySelectorAll: () => [], hidden: true },
    window: { location: { href: 'http://127.0.0.1:3080/' }, innerWidth: 1440, addEventListener: () => {}, removeEventListener: () => {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    __ModuleLoader__: { load(def) { factory = () => def.factory((m) => m === 'react' ? renderer.ReactShim : {}); } },
  };
  sandbox.window.__ModuleLoader__ = sandbox.__ModuleLoader__;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'lib/client.js' });
  factory();
  const Panel = sandbox.__testStarterPanel;

  function H(props) {
    return renderer.ReactShim.createElement(Panel, Object.assign({}, props, {
      writer: { saveStarterCardsEnabled: async (v) => { savedFlags.push(v); } },
      inputActions: { setDraft: () => {}, submit: () => {} },
    }));
  }
  let currentSid = 'session-A';
  const propsFor = (sid) => ({ session: { blank: true, sessionId: sid } }); // 模拟真实宿主 zone 只传 session 对象（含 sessionId），不传顶层 props.sessionId
  const renderSid = (sid) => { currentSid = sid; return renderer.render(() => renderer.ReactShim.createElement(H, propsFor(currentSid))); };

  // 等待初始 loadIndex 拉取快照
  renderSid('session-A');
  await new Promise((r) => setTimeout(r, 30));
  let tree = renderSid('session-A');
  const chipsCount = (t) => findAll(t, (n) => n.props && n.props['data-dv-chip-card']).length;
  assert.ok(chipsCount(tree) >= 6, 'session-A 初始展示卡片胶囊');

  // 1. 折叠按钮：当前 session-A 折叠，切到 session-B 不受影响，切回 session-A 仍保持折叠
  findOne(tree, (n) => n.props && n.props['data-dv-action'] === 'collapse-session').props.onClick();
  tree = renderSid('session-A');
  assert.equal(chipsCount(tree), 0, '当前会话折叠后不渲染胶囊');
  assert.ok(JSON.stringify(tree).includes('已折叠 · 仅本次会话'), '显示仅本次会话折叠提示');
  tree = renderSid('session-B');
  assert.ok(chipsCount(tree) >= 6, '其他会话 session-B 仍然默认展开显示卡片（不受 session-A 折叠影响）');
  assert.ok(findOne(tree, (n) => n.props && n.props['data-dv-action'] === 'config'), 'session-B 右上角设置按钮正常存在');
  tree = renderSid('session-A');
  assert.equal(chipsCount(tree), 0, '切回 session-A 保持该会话的折叠偏好');
  findOne(tree, (n) => n.props && n.props['data-dv-action'] === 'collapse-session').props.onClick();
  tree = renderSid('session-A');
  assert.ok(chipsCount(tree) >= 6, '再次点击折叠按钮恢复当前会话展开');

  // 2. 叉关闭：第一次点击进入确认态但绝不写入全局关闭、也不隐藏；第二次点击才全局持久化关闭
  const findHideBtn = (t) => findOne(t, (n) => n.type === 'button' && n.props['data-dv-action'] === 'hide');
  findHideBtn(tree).props.onClick({ stopPropagation: () => {} });
  await new Promise((r) => setTimeout(r, 10));
  tree = renderSid('session-A');
  assert.equal(savedFlags.length, 0, '叉第一次点击（未二次确认）不触发全局关闭写入');
  assert.ok(chipsCount(tree) >= 6, '第一次点击后当前会话卡片依然可见');
  assert.equal(findHideBtn(tree).props['data-confirm-state'], 'confirming', '叉按钮进入确认态');

  findHideBtn(tree).props.onClick({ stopPropagation: () => {} });
  await new Promise((r) => setTimeout(r, 20));
  tree = renderSid('session-A');
  assert.deepEqual(savedFlags, [false], '叉第二次点击确认后写入 starterCardsEnabled=false（全局所有新会话关闭）');
  assert.equal(tree, null, '关闭后起始页面板返回 null 不渲染任何卡片');

  // 切换到 session-C（其他新建会话）也应同样为 null（全局关闭生效）
  tree = renderSid('session-C');
  assert.equal(tree, null, '全局关闭后其他新建会话同样不显示卡片');
});

test("深度渲染 6：全局关闭后外部改回 starterCardsEnabled=true 时，面板能通过快照刷新恢复显示（不被历史 enabledLocal 永久锁死）", async () => {
  const renderer = createDeepRenderer();
  const code = fs.readFileSync(path.resolve(__dirname, "../lib/client.js"), "utf8")
    .replace("function DataVoiceStarterPanel(props) {", "globalThis.__testStarterPanel2 = DataVoiceStarterPanel; function DataVoiceStarterPanel(props) {");
  let factory = null;
  const snap = { sources: [], tables: [], starterCardsEnabled: true };
  const focusHandlers = [];
  const RealDate = Date;
  let clockOffsetMs = 0;
  class VmDate extends RealDate { static now() { return RealDate.now() + clockOffsetMs; } }
  const sandbox = {
    console, URL, AbortController, Promise, Object, Array, Math, JSON, String, Number, Boolean, Set, Map, Date: VmDate, Error, RegExp, Symbol,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 10, 15)), clearTimeout, setInterval: () => 0, clearInterval: () => {},
    fetch: async () => ({ ok: true, status: 200, json: async () => Object.assign({}, snap) }),
    localStorage: { getItem: () => null, setItem: () => {} }, sessionStorage: { getItem: () => null, setItem: () => {} },
    document: { baseURI: "http://127.0.0.1:3080/", head: { appendChild: () => {} }, createElement: () => ({ style: {} }), addEventListener: () => {}, removeEventListener: () => {}, querySelectorAll: () => [], hidden: true },
    window: { location: { href: "http://127.0.0.1:3080/" }, addEventListener: (type, fn) => { if (type === "focus") focusHandlers.push(fn); }, removeEventListener: () => {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    __ModuleLoader__: { load(def) { factory = () => def.factory((m) => m === "react" ? renderer.ReactShim : {}); } },
  };
  sandbox.window.__ModuleLoader__ = sandbox.__ModuleLoader__;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "lib/client.js" });
  factory();
  const Panel = sandbox.__testStarterPanel2;
  const writer = { saveStarterCardsEnabled: async (v) => { snap.starterCardsEnabled = v; } };
  const p = { session: { blank: true, sessionId: "sx" }, writer, inputActions: { setDraft: () => {} } };
  const r = () => renderer.render(() => renderer.ReactShim.createElement(Panel, p));
  r();
  await new Promise((res) => setTimeout(res, 30));
  assert.ok(findAll(r(), (n) => n.props && n.props["data-dv-chip-card"]).length >= 1, "初始有卡片");
  // 两次点击确认全局关闭
  let hideBtn = findOne(r(), (n) => n.type === "button" && n.props["data-dv-action"] === "hide");
  hideBtn.props.onClick({ stopPropagation: () => {} });
  hideBtn = findOne(r(), (n) => n.type === "button" && n.props["data-dv-action"] === "hide");
  hideBtn.props.onClick({ stopPropagation: () => {} });
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(r(), null, "二次确认后全局关闭返回 null");
  // 外部在保护窗之后改回 true（时钟推进 5s 越过 3.5s 防回滚保护窗），触发 focus 刷新拉取新快照
  clockOffsetMs = 5000;
  snap.starterCardsEnabled = true;
  for (const f of focusHandlers) f();
  await new Promise((res) => setTimeout(res, 30));
  assert.ok(findAll(r(), (n) => n.props && n.props["data-dv-chip-card"]).length >= 1, "外部恢复 true 并刷新快照后卡片重新显示，不被旧 enabledLocal=false 锁死");
});
