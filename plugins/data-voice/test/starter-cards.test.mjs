import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const layout = await import(pathToFileURL(path.join(rootDir, 'client-src/starter-layout.mjs')).href);

test('快捷卡片布局纯函数：0~12 张在宽屏按用户规则均衡分行，窄屏自动降列', () => {
  const expected = {
    0: [], 1: [1], 2: [2], 3: [3], 4: [4], 5: [3, 2], 6: [3, 3], 7: [4, 3],
    8: [4, 4], 9: [3, 3, 3], 10: [4, 3, 3], 11: [4, 4, 3], 12: [4, 4, 4],
  };
  for (let n = 0; n <= 12; n++) {
    const got = layout.layoutStarterRowSizes(n, 4);
    assert.deepEqual(got, expected[n], n + ' 张布局不符合预期');
    assert.ok(got.length <= 3, n + ' 张在宽屏下最多 3 行');
    assert.ok(got.every((x) => x <= 4), n + ' 张每行最多 4 张');
  }
  // 窄屏降级
  assert.deepEqual(layout.layoutStarterRowSizes(9, 3), [3, 3, 3]);
  assert.deepEqual(layout.layoutStarterRowSizes(8, 3), [3, 3, 2]);
  for (let n = 1; n <= 12; n++) {
    for (const m of [2, 3]) {
      const sizes = layout.layoutStarterRowSizes(n, m);
      assert.equal(sizes.reduce((a, b) => a + b, 0), n, '张数守恒');
      assert.ok(sizes.every((x) => x <= m && x >= 1), '每行不超过 maxPerRow 且无空行');
      assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, '每行数量尽量均衡');
    }
  }
  assert.equal(layout.resolveMaxPerRow(1400), 4);
  assert.equal(layout.resolveMaxPerRow(806), 4, 'DSH 会话列实际宽度约 806px 时必须支持每行 4 列');
  assert.equal(layout.resolveMaxPerRow(580), 3);
  assert.equal(layout.resolveMaxPerRow(420), 2);
});


test('formatCardSummary：预置卡给完整短摘要，自定义长文案省略绝不带逗号尾巴', () => {
  for (const p of layout.DEFAULT_STARTER_CARDS) {
    const s = layout.formatCardSummary(p);
    assert.ok(s.length >= 8 && s.length <= 18 && !s.includes('…'), p.id + ' 摘要应为完整短句: ' + s);
  }
  const custom = layout.formatCardSummary({ prompt: '请按会员等级与城市层级分析客户分布与贡献，识别高价值客户群体特征并给出详细的运营建议方案' });
  assert.ok(custom.endsWith('…') && !custom.includes('，…') && !/[，、：；,;:]…$/.test(custom), '省略号前不得残留标点: ' + custom);
});

test('持久化契约防回归：前端经 settings.update 修改的卡片开关与 Skill 自动同步开关必须声明 .volatile()', () => {
  const src = fs.readFileSync(path.join(rootDir, 'src/index.ts'), 'utf8');
  assert.match(src, /starterCardsEnabled:\s*z\.boolean\(\)\.default\(true\)\.volatile\(\)/, 'starterCardsEnabled 必须为 .volatile() 才能通过 settings.update 持久化（真机实测教训）');
  assert.match(src, /skillAutoSync:\s*z\.boolean\(\)\.default\(true\)\.volatile\(\)/, 'skillAutoSync 必须为 .volatile() 才能通过 settings.update 持久化');
});

test('快捷卡片数据规范化与引用标签拼装（转义、已删除源过滤、空串与空数组语义区分）', () => {
  assert.equal(layout.normalizeStarterCards(''), null, '未配置空串返回 null → 使用预置卡片');
  assert.deepEqual(layout.normalizeStarterCards('[]'), [], '显式配置空数组返回 [] → 不显示卡片');
  const many = Array.from({ length: 20 }, (_, i) => ({ id: 'c' + i, title: '卡片' + i, prompt: '查询 ' + i, items: [] }));
  assert.equal(layout.normalizeStarterCards(many).length, 12, '超过 12 张自动截断到 12 张上限');

  const text = layout.buildCardPromptText(
    { prompt: '请查询该表近期表现', items: [{ sourceId: 'srcA', tableId: 't"1', label: 'A&B<表>' }, { sourceId: 'deleted_src', tableId: 'x', label: '旧表' }] },
    ['srcA'],
  );
  assert.ok(text.startsWith('请查询该表近期表现\n\n数据表引用：<data_source sourceId="srcA"'), '格式与数说标准引用格式一致');
  assert.ok(text.includes('tableId="t&quot;1"') && text.includes('label="A&amp;B&lt;表&gt;"'), '特殊字符正确 XML 转义: ' + text);
  assert.ok(!text.includes('deleted_src'), '已删除的数据源不出现在引用标签里');
});

// ---- 极简 React Hooks 沙箱模拟器：加载真实 lib/client.js 测试已注册组件 ----
function mountInVm(t, { snapshot }) {
  const code = fs.readFileSync(path.join(rootDir, 'lib/client.js'), 'utf8');
  let factoryFn = null;
  const registry = []; // { fn, deps, cleanup }

  function createReact() {
    const hookSlots = [];
    let hookIdx = 0;
    let currentRender = null;
    let effectsToRun = [];
    let rendering = false;
    let needsRerender = false;
    const depsChanged = (prevDeps, nextDeps) => !prevDeps || !nextDeps || prevDeps.length !== nextDeps.length || nextDeps.some((d, k) => !Object.is(d, prevDeps[k]));
    const scheduleRender = () => {
      if (!currentRender) return;
      if (rendering) { needsRerender = true; return; }
      currentRender();
    };
    const api = {
      createElement: (type, props, ...children) => ({ type, props: Object.assign({}, props || {}, { children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) }) }),
      useState: (init) => {
        const i = hookIdx++;
        if (!(i in hookSlots)) hookSlots[i] = { kind: 'state', value: typeof init === 'function' ? init() : init };
        const slot = hookSlots[i];
        const setter = (next) => {
          const v = typeof next === 'function' ? next(slot.value) : next;
          if (Object.is(v, slot.value)) return;
          slot.value = v;
          scheduleRender();
        };
        return [slot.value, setter];
      },
      useRef: (init) => {
        const i = hookIdx++;
        if (!(i in hookSlots)) hookSlots[i] = { kind: 'ref', value: { current: init } };
        return hookSlots[i].value;
      },
      useMemo: (fn, deps) => {
        const i = hookIdx++;
        if (!(i in hookSlots) || depsChanged(hookSlots[i].deps, deps)) hookSlots[i] = { kind: 'memo', deps: deps ? deps.slice() : null, value: fn() };
        return hookSlots[i].value;
      },
      useCallback: (fn, deps) => {
        const i = hookIdx++;
        if (!(i in hookSlots) || depsChanged(hookSlots[i].deps, deps)) hookSlots[i] = { kind: 'cb', deps: deps ? deps.slice() : null, value: fn };
        return hookSlots[i].value;
      },
      useEffect: (fn, deps) => {
        const i = hookIdx++;
        const prev = hookSlots[i];
        if (!prev || depsChanged(prev.deps, deps)) {
          hookSlots[i] = { kind: 'effect', deps: deps ? deps.slice() : null, cleanup: prev ? prev.cleanup : undefined };
          effectsToRun.push({ i, fn });
        }
      },
      Fragment: 'fragment',
    };
    api.__runWith = (renderFn) => {
      currentRender = null;
      const runOnce = () => {
        if (rendering) { needsRerender = true; return api.__lastTree; }
        rendering = true;
        let guard = 0;
        try {
          do {
            needsRerender = false;
            hookIdx = 0;
            effectsToRun = [];
            const tree = renderFn();
            api.__lastTree = tree;
            const toRun = effectsToRun.slice();
            effectsToRun = [];
            for (const e of toRun) {
              try { const clean = e.fn(); if (typeof clean === 'function') hookSlots[e.i].cleanup = clean; } catch {}
            }
            guard++;
          } while (needsRerender && guard < 15);
        } finally { rendering = false; }
        return api.__lastTree;
      };
      api.__runOnce = runOnce;
      currentRender = runOnce;
      return runOnce();
    };
    return api;
  }

  const reactMock = createReact();
  const settingsUpdates = [];
  const promptCalls = [];
  const draftSets = [];
  const submitCalls = [];
  const slotRegs = new Map();

  const snapshotJson = Object.assign({ sources: [{ id: 'builtin-ecommerce', name: '示例电商' }], tables: [] }, snapshot || {});
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes('index.json')) return { ok: true, status: 200, json: async () => snapshotJson };
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const fakeStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const sandbox = {
    console,
    URL,
    AbortController,
    Promise,
    Object, Array, Math, JSON, String, Number, Boolean, Set, Map, Date, Error, RegExp, Symbol,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(Number(ms) || 0, 50)),
    clearTimeout: (t) => clearTimeout(t),
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: fakeFetch,
    localStorage: fakeStorage(),
    sessionStorage: fakeStorage(),
    document: {
      baseURI: 'http://127.0.0.1:3080/',
      head: { appendChild: () => {} },
      createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {} }),
      addEventListener: () => {},
      removeEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      hidden: true,
    },
    window: {
      location: { href: 'http://127.0.0.1:3080/', origin: 'http://127.0.0.1:3080' },
      innerWidth: 1440,
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: () => 0,
      clearTimeout: () => {},
    },
    __ModuleLoader__: {
      load(def) {
        const fakeRequire = (mod) => {
          if (mod === 'react') return reactMock;
          if (mod === '@deepseek-ai/dsh-client-ui-primitives') return new Proxy({}, { get: () => (props) => reactMock.createElement('div', props) });
          return {};
        };
        factoryFn = () => def.factory(fakeRequire);
      },
    },
  };
  sandbox.window.__ModuleLoader__ = sandbox.__ModuleLoader__;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'lib/client.js' });
  assert.ok(factoryFn, 'lib/client.js 调用了 window.__ModuleLoader__.load');
  const modExports = factoryFn();

  const mockCtx = {
    get: (name) => {
      if (name === 'sessions') {
        return {
          using: async (sid, opts, fn) => fn({ binding: { session: { prompt: async (content) => { promptCalls.push({ sid, content }); return { ok: true }; } } } }),
          create: async () => 'new-session-id',
        };
      }
      if (name === 'uiWorkspace') return { openSession: () => {} };
      if (name === 'workspaces') return { list: async () => ({ value: { items: [{ workspaceId: 'ws1' }] } }), initializeDefault: async () => ({ ok: true, value: { workspaceId: 'ws1' } }) };
      if (name === 'configForms') return { get: () => null };
      if (name === 'remote.settings') return { update: async (ns, patch) => { settingsUpdates.push(patch); return { ok: true }; } };
      if (name === 'remote') return { settings: { update: async (ns, patch) => { settingsUpdates.push(patch); return { ok: true }; } } };
      return null;
    },
    inject: (_deps, cb) => cb(mockCtx),
    effect: (fn) => { try { const d = fn(); return d; } catch { return undefined; } },
    slots: {
      inject: (slotName, cb) => { try { return cb(); } catch { return undefined; } },
      register: (reg, comp) => { slotRegs.set(reg.name, { reg, comp }); return () => {}; },
    },
    locale: { bind: () => () => '数说' },
  };
  modExports.apply(mockCtx);

  const registered = slotRegs.get('conversation.input.dock');
  assert.ok(registered, 'apply 成功注册了 conversation.input.dock 插槽');

  t.after(() => {});

  const renderPanel = (extraProps) => {
    let latestProps = Object.assign({
      sessionId: 'sess-test-123',
      session: { blank: true },
      inputActions: { setDraft: (d) => draftSets.push(d), submit: () => submitCalls.push(true) },
    }, extraProps || {});
    reactMock.__runWith(() => registered.comp(latestProps));
    return {
      tree: () => reactMock.__lastTree,
      rerender: (p) => { if (p) latestProps = Object.assign({}, latestProps, p); return reactMock.__runOnce(); },
    };
  };

  return { renderPanel, settingsUpdates, promptCalls, draftSets, submitCalls };
}

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const n of node) walk(n, visit); return; }
  visit(node);
  if (node.props && Array.isArray(node.props.children)) for (const c of node.props.children) walk(c, visit);
}

function nodeText(n) { if (n === null || n === undefined) return ""; if (typeof n === "string" || typeof n === "number") return String(n); if (Array.isArray(n)) return n.map(nodeText).join(""); if (typeof n === "object" && n.props) return nodeText(n.props.children); return ""; }
function findButtonsByText(node, label) {
  const out = [];
  walk(node, (n) => { if (n.type === 'button' && nodeText(n).includes(label)) out.push(n); });
  return out;
}

test('起始卡片组件探针（真实 lib/client.js · 方案 A）：点卡片主体填入不发送、点「运行」直接发送、6张满宽不缩中间', async (t) => {
  const env = mountInVm(t, { snapshot: {} });
  const panel = env.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  panel.rerender();
  const tree = panel.tree();
  assert.ok(tree !== null, '开启时渲染非空');
  const cards6 = [];
  const rowEls = [];
  walk(tree, (n) => {
    if (n.props && n.props['data-dv-card-id']) cards6.push(n);
    if (n.props && n.props['data-dv-row-size']) rowEls.push(n);
  });
  assert.equal(cards6.length, 6, '默认预置渲染 6 张卡片');
  assert.deepEqual(rowEls.map((r) => Number(r.props['data-dv-row-size'])), [3, 3], '6 张卡片排成 3+3 两行');
  for (const c of cards6) {
    assert.ok(String(c.props.style.maxWidth).startsWith('calc(33.3333%'), '每行 3 张卡宽应按 1/3 计算占满整行，而非按 25% 缩中间: ' + c.props.style.maxWidth);
  }
  assert.equal(rowEls[0].props.style.justifyContent, 'flex-start', '卡片行左对齐保证左右边缘与标题和输入框对齐');
  // 不再出现霓虹装饰类名与 4 处装饰按钮
  assert.ok(!findButtonsByText(tree, '编辑').length, '不再渲染独立小胶囊「编辑」按钮（编辑由点卡片主体承担）');

  // 点第一张卡片主体任意位置：填入结构化 @ 草稿到输入框供修改，绝不发送
  cards6[0].props.onClick();
  assert.equal(env.draftSets.length, 1, '点卡片主体调用 inputActions.setDraft 填入修改');
  const edDraft = env.draftSets[0];
  assert.equal(typeof edDraft, 'object');
  assert.ok(Array.isArray(edDraft.references) && edDraft.references.length === 1);
  assert.equal(edDraft.references[0].source, 'dataVoice');
  assert.equal(edDraft.references[0].ref, 'src:builtin-ecommerce');
  assert.ok(edDraft.text.includes('整体概况体检'), 'text 中包含预制提示词供用户修改');
  assert.ok(!edDraft.text.includes('<data_source'), '填入输入框的文本绝不包含裸 XML');
  assert.equal(env.submitCalls.length, 0, '点卡片主体填入绝不触发 submit');
  assert.equal(env.promptCalls.length, 0, '点卡片主体绝不直接调会话 prompt');

  // 键盘可访问性：聚焦卡片按 Enter 同样填入修改
  const tk = {};
  cards6[1].props.onKeyDown({ key: 'Enter', target: tk, currentTarget: tk, preventDefault() {} });
  assert.equal(env.draftSets.length, 2, '键盘 Enter 在卡片上也可填入修改');
  assert.equal(env.submitCalls.length, 0);

  // 点第一张卡片右下角「运行」：阻止冒泡，填入原生草稿后调用官方 submit 发送
  const directBtns = [];
  walk(panel.tree(), (n) => { if (n.props && n.props['data-dv-action'] === 'direct') directBtns.push(n); });
  assert.equal(directBtns.length, 6, '每张卡片有 1 颗常驻的运行按钮');
  const mockEvt = { stopped: false, stopPropagation() { this.stopped = true; } };
  await directBtns[0].props.onClick(mockEvt);
  assert.equal(mockEvt.stopped, true, '运行按钮必须调用 stopPropagation 避免冒泡重复触发卡片填入');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(env.submitCalls.length, 1, '点「运行」触发官方 inputActions.submit 发送');
  assert.ok(env.draftSets.some((d) => d && d.references && d.references[0].ref === 'src:builtin-ecommerce'));

  // 点「关闭卡片 ×」：立即零渲染 + 持久化 settings.update(starterCardsEnabled:false)
  const closeBtns = [];
  walk(panel.tree(), (n) => { if (n.props && n.props['data-dv-action'] === 'hide') closeBtns.push(n); });
  assert.ok(closeBtns.length >= 1, '新 UI 顶部提供关闭图标按钮');
  await closeBtns[0].props.onClick();
  assert.equal(panel.tree(), null, '关闭后组件返回 null（0 个 DOM 节点）');
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(env.settingsUpdates.some((p) => p.starterCardsEnabled === false), '关闭动作持久化到后端 settings');
});

test('起始卡片组件探针：8/9/12 张布局、显式空数组与关闭开关零渲染、窄屏降列', async (t) => {
  // 后端快照直接返回 enabled=false → 零渲染
  const offEnv = mountInVm(t, { snapshot: { starterCardsEnabled: false } });
  const offPanel = offEnv.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(offPanel.rerender(), null, 'starterCardsEnabled=false 时渲染结果严格为 null');

  // 配置 9 张卡片 → 渲染 9 张卡片、3 行（每行 3 张）
  const nineCards = Array.from({ length: 9 }, (_, i) => ({ id: 'k' + i, title: '卡' + i, prompt: '分析' + i, items: [{ sourceId: 'builtin-ecommerce', tableId: 'orders', label: '订单' }] }));
  const env9 = mountInVm(t, { snapshot: { starterCardsEnabled: true, starterCards: JSON.stringify(nineCards) } });
  const p9 = env9.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  const tree9 = p9.rerender();
  const rowDivs = [];
  walk(tree9, (n) => { if (n.props && n.props['data-dv-row-size']) rowDivs.push(Number(n.props['data-dv-row-size'])); });
  assert.deepEqual(rowDivs, [3, 3, 3], '9 张卡片在宽屏渲染成 3 行×3 列: ' + JSON.stringify(rowDivs));

  // 8 张 → 两行 [4,4]
  const env8 = mountInVm(t, { snapshot: { starterCardsEnabled: true, starterCards: JSON.stringify(nineCards.slice(0, 8)) } });
  const p8 = env8.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  const row8 = [];
  walk(p8.rerender(), (n) => { if (n.props && n.props['data-dv-row-size']) row8.push(Number(n.props['data-dv-row-size'])); });
  assert.deepEqual(row8, [4, 4], '8 张卡片在宽屏渲染成 2 行×4 列');

  // 12 张 → 三行 [4,4,4]
  const twelve = Array.from({ length: 12 }, (_, i) => ({ id: 'm' + i, title: '卡' + i, prompt: '问' + i, items: [] }));
  const env12 = mountInVm(t, { snapshot: { starterCardsEnabled: true, starterCards: JSON.stringify(twelve) } });
  const p12 = env12.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  const row12 = [];
  walk(p12.rerender(), (n) => { if (n.props && n.props['data-dv-row-size']) row12.push(Number(n.props['data-dv-row-size'])); });
  assert.deepEqual(row12, [4, 4, 4], '12 张卡片在宽屏渲染成 3 行×4 列');

  // 显式空数组 [] → 不显示卡片
  const envEmpty = mountInVm(t, { snapshot: { starterCardsEnabled: true, starterCards: '[]' } });
  const pEmpty = envEmpty.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pEmpty.rerender(), null, '用户把卡片全部删空（[]）后起始页不显示任何卡片');
});


test('用户反馈防回归：在已经有历史消息的会话（session.blank=false）里绝不显示卡片（0 节点）', async (t) => {
  const env = mountInVm(t, { snapshot: { starterCardsEnabled: true } });
  // 1) props.session.blank === false
  const p1 = env.renderPanel({ session: { blank: false } });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(p1.rerender(), null, '老会话 session.blank=false 时组件返回 null');

  // 2) useSession hook 返回 blank=false
  const p2 = env.renderPanel({ session: { blank: false }, useSession: (sel) => sel({ blank: false }) });
  assert.equal(p2.rerender(), null, 'useSession(s=>s.blank)=false 时同样返回 null');

  // 3) 空白会话（blank=true）显示，发出消息后变成 blank=false 立即隐藏
  const p3 = env.renderPanel({ session: { blank: true } });
  await new Promise((r) => setTimeout(r, 10));
  assert.notEqual(p3.rerender(), null, '新建空白会话正常显示卡片');
  assert.equal(p3.rerender({ session: { blank: false } }), null, '会话产生消息后（blank 变 false）立即隐藏卡片');
});

test('buildCardDraftInput：多个数据源/表胶囊按顺序排在一行、下方换行接提示词、区间不重叠且参数合法', async () => {
  const draft = layout.buildCardDraftInput(
    { prompt: '帮我看看这两个表的核心指标', items: [{ sourceId: 's1', label: '源一' }, { sourceId: 's1', tableId: 'orders', label: '订单' }] },
    { validSourceIds: ['s1'], sourceNames: { s1: '源一' } },
  );
  assert.equal(draft.references.length, 2);
  assert.equal(draft.references[0].ref, 'src:s1');
  assert.equal(draft.references[0].appearance, 'folder');
  assert.equal(draft.references[1].ref, 'tbl:s1:orders');
  assert.equal(draft.references[1].appearance, 'file');
  let cursor = 0;
  for (const r of draft.references) {
    assert.ok(Number.isInteger(r.offset) && r.offset >= cursor, 'offset 有序不重叠');
    assert.ok(Number.isInteger(r.length) && r.length >= 1, 'length 为正整数');
    cursor = r.offset + r.length;
  }
  assert.ok(draft.text.includes('\n\n帮我看看这两个表的核心指标'), '提示词换行位于胶囊下方');
  assert.ok(!draft.text.includes('<data_source'), '不包含裸 XML');
});

