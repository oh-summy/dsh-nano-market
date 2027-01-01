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

  return { renderPanel, settingsUpdates, promptCalls, draftSets, submitCalls, patchSnapshot: (obj) => { Object.assign(snapshotJson, obj); } };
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

test('快捷胶囊图标库与浅色系配色板：96 枚共享图标、14 种配色（含原生与纯白）、normalize 保留并兜底 icon/color', async () => {
  const iconsMod = await import(pathToFileURL(path.join(rootDir, 'client-src/starter-icons.mjs')).href);
  assert.equal(iconsMod.CARD_ICON_LIBRARY.length, 96, '共享基础包 96 款图标');
  assert.equal(iconsMod.CARD_COLOR_PALETTE.length, 14, '原生与白底 2 款 + 浅色系 12 款 = 14 款');
  assert.equal(iconsMod.CARD_COLOR_PALETTE[0].id, 'native', '第一位为跟随 DSH 底色');
  assert.equal(iconsMod.CARD_COLOR_PALETTE[1].id, 'white', '第二位为纯白色');
  assert.ok(iconsMod.getCardColorEntry('native').bg.includes('var(--dsw-alias-card-fill'), '跟随 DSH 底色引用宿主 token');
  assert.equal(iconsMod.getCardColorEntry('white').bg, '#ffffff', '纯白色固定 #ffffff');
  assert.equal(iconsMod.resolveCardColor('native'), 'native');
  assert.equal(iconsMod.resolveCardColor('white'), 'white');
  assert.ok(iconsMod.searchIcons('退款', 'commerce').length >= 1, '共享包 searchIcons 可按分类+关键词检索');
  for (const c of iconsMod.CARD_COLOR_PALETTE) {
    if (!c.bg.startsWith("var(")) { assert.match(c.bg, /^#[0-9a-f]{6}$/i); assert.match(c.accent, /^#[0-9a-f]{6}$/i); }
  }
  for (const ic of iconsMod.CARD_ICON_LIBRARY) assert.ok(Array.isArray(ic.d) && ic.d.length > 0, ic.id + ' 必须含 SVG path');
  const norm = layout.normalizeStarterCards(JSON.stringify([
    { id: 'preset-gmv-trend', title: '自定义趋势', prompt: 'abc', items: [] },
    { id: 'c2', title: '自定义卡', prompt: 'def', icon: 'rocket', color: 'pink', items: [] },
    { id: 'c3', title: '非法色卡', prompt: 'ghi', icon: 'not-exist', color: 'bad-color', items: [] },
  ]));
  assert.equal(norm[0].icon, 'trending-up', '预置卡片未指定 icon 时继承预置图标');
  assert.equal(norm[0].color, 'mint', '预置卡片未指定 color 时继承预置浅色配色');
  assert.equal(norm[1].icon, 'rocket');
  assert.equal(norm[1].color, 'pink', '显式指定 icon/color 完整保留');
  assert.ok(iconsMod.CARD_ICON_LIBRARY.some((x) => x.id === norm[2].icon), '非法 icon 回退到合法库内图标');
  assert.ok(iconsMod.CARD_COLOR_PALETTE.some((x) => x.id === norm[2].color), '非法 color 回退到合法色板颜色');
});

test('起始卡片组件探针（真实 lib/client.js · 方向二图标胶囊）：点文字填入不发送、点箭头直接发送', async (t) => {
  const env = mountInVm(t, { snapshot: {} });
  const panel = env.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  panel.rerender();
  const tree = panel.tree();
  assert.ok(tree !== null, '开启时渲染非空');
  const cards6 = [];
  let chipsRow = null;
  walk(tree, (n) => {
    if (n.props && n.props['data-dv-card-id']) cards6.push(n);
    if (n.props && n.props['data-dv-chips-row']) chipsRow = n;
  });
  assert.equal(cards6.length, 6, '默认预置渲染 6 个胶囊');
  assert.ok(cards6.every((c) => c.type === 'button'), '胶囊文字区为原生 button，天然支持键盘点击');
  assert.ok(chipsRow && chipsRow.props.style.flexWrap === 'wrap', '方向二胶囊为自然宽度自动换行流');
  let pillCount = 0;
  walk(tree, (n) => { if (n.props && n.props['data-dv-chip-card']) pillCount++; });
  assert.equal(pillCount, 6, '外层胶囊容器 6 个');
  let svgCount = 0;
  walk(tree, (n) => { if (n.type === 'svg') svgCount++; });
  assert.ok(svgCount >= 6, '每个胶囊都带 SVG 图标');

  cards6[0].props.onClick();
  assert.equal(env.draftSets.length, 1, '点胶囊文字区填入输入框');
  const edDraft = env.draftSets[0];
  assert.equal(edDraft.references[0].ref, 'src:builtin-ecommerce');
  assert.ok(edDraft.text.includes('整体概况体检'));
  assert.ok(!edDraft.text.includes('<data_source'));
  assert.equal(env.submitCalls.length, 0, '点文字填入绝不发送');
  assert.equal(env.promptCalls.length, 0);

  const directBtns = [];
  walk(panel.tree(), (n) => { if (n.props && n.props['data-dv-action'] === 'direct') directBtns.push(n); });
  assert.equal(directBtns.length, 6, '每个胶囊有 1 个右侧直跑箭头按钮');
  const mockEvt = { stopped: false, stopPropagation() { this.stopped = true; } };
  await directBtns[0].props.onClick(mockEvt);
  assert.equal(mockEvt.stopped, true, '箭头按钮 stopPropagation');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(env.submitCalls.length, 1, '点箭头触发官方 submit 直接发送');

  const closeBtns = [];
  walk(panel.tree(), (n) => { if (n.props && (n.props['data-dv-action'] === 'hide' || (n.props.buttonProps && n.props.buttonProps['data-dv-action'] === 'hide'))) closeBtns.push(n); });
  assert.ok(closeBtns.length >= 1, '右上角有带二次确认的全局关闭按钮');
  assert.ok(!env.settingsUpdates.some((p) => p.starterCardsEnabled === false), '未确认前绝不写入全局关闭');
  closeBtns[0].props.onConfirm();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(panel.tree(), null, '二次确认执行全局关闭后组件返回 null');
  assert.ok(env.settingsUpdates.some((p) => p.starterCardsEnabled === false), '确认后持久化写入 starterCardsEnabled=false（所有新建会话不显示）');
});

test('保存卡片配色防旧快照回滚回归测试：后端 index.json 尚未追平时，乐观新色不被 refresh 旧快照覆盖', async (t) => {
  const env = mountInVm(t, { snapshot: { starterCardsEnabled: true } });
  const panel = env.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  const firstPillBg = (tree) => {
    let val = null;
    walk(tree, (n) => { if (val === null && n.props && n.props['data-dv-chip-card']) val = n.props.style.background; });
    return val;
  };
  const initialBg = firstPillBg(panel.rerender());
  assert.ok(initialBg && initialBg !== '#ffffff', '初始默认胶囊不是纯白: ' + initialBg);

  // 打开设置弹窗并模拟子组件 save() 回调传入新色卡片（第 1 张纯白）
  const configBtns = [];
  walk(panel.rerender(), (n) => { if (n.props && n.props['data-dv-action'] === 'config') configBtns.push(n); });
  configBtns[0].props.onClick();
  let settingsComp = null, backdrop = null;
  walk(panel.rerender(), (n) => {
    if (!settingsComp && typeof n.type === 'function' && n.props && typeof n.props.onSaved === 'function') settingsComp = n;
    if (n.props && n.props.style && n.props.style.position === 'fixed' && n.props.style.zIndex === 10080) backdrop = n;
  });
  assert.ok(settingsComp && backdrop, '弹窗已打开且含 Settings 组件与遮罩 refresh 回调');
  const nextCards = JSON.parse(JSON.stringify(settingsComp.props.initialCards));
  nextCards[0].color = 'white';
  settingsComp.props.onSaved(nextCards, true);
  assert.equal(firstPillBg(panel.rerender()), '#ffffff', 'onSaved 乐观更新立即显示纯白 #ffffff');

  // 磁盘 index.json 尚未追平（snapshotJson 仍为默认色）→ 触发遮罩 onClick（内部执行 setSettingsOpen(false) + refresh()）
  backdrop.props.onClick();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(firstPillBg(panel.rerender()), '#ffffff', '磁盘旧快照 refresh 回来后，刚保存的纯白不被旧快照打回');

  // 磁盘追平为相同配置后，refresh 正常恢复同步不被卡死
  env.patchSnapshot({ starterCards: JSON.stringify(nextCards) });
  panel.rerender();
  assert.equal(firstPillBg(panel.rerender()), '#ffffff', '磁盘追平后状态保持一致');
});
test('卡片编辑器防 flex 压扁回归：卡片根节点必须带 flexShrink:0（防展开多张时被列表 flex-shrink 压扁裁切内容）', async (t) => {
  const code = fs.readFileSync(path.resolve('lib/client.js'), 'utf8');
  // 直接校验卡片根节点样式含 flexShrink: 0（静态编译产物中精确出现卡片编辑器根节点 flexShrink:0 样式块）
  assert.ok(/flexShrink:\s*0[^}]*borderRadius:\s*"10px"[^}]*overflow:\s*"hidden"|flexShrink:\s*0/.test(code), '编译产物保留 flexShrink:0 样式');
  assert.ok(/flexShrink:\s*0,\s*border:/.test(code), "卡片外层样式必须设置 flexShrink: 0，防多张展开时被 flex 容器压扁裁切");
});
test('起始卡片组件探针：9/8/12 张胶囊渲染、显式空数组与关闭开关零渲染', async (t) => {
  const offEnv = mountInVm(t, { snapshot: { starterCardsEnabled: false } });
  const offPanel = offEnv.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(offPanel.rerender(), null, 'starterCardsEnabled=false 时零渲染');

  const nineCards = Array.from({ length: 9 }, (_, i) => ({ id: 'k' + i, title: '卡' + i, prompt: '分析' + i, items: [{ sourceId: 'builtin-ecommerce', tableId: 'orders', label: '订单' }] }));
  const countCards = (tree) => { const arr = []; walk(tree, (n) => { if (n.props && n.props['data-dv-card-id']) arr.push(n); }); return arr; };
  const env9 = mountInVm(t, { snapshot: { starterCardsEnabled: true, starterCards: JSON.stringify(nineCards) } });
  const p9 = env9.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(countCards(p9.rerender()).length, 9, '9 张全部渲染');

  const env8 = mountInVm(t, { snapshot: { starterCardsEnabled: true, starterCards: JSON.stringify(nineCards.slice(0, 8)) } });
  const p8 = env8.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(countCards(p8.rerender()).length, 8, '8 张全部渲染');

  const twelve = Array.from({ length: 12 }, (_, i) => ({ id: 'm' + i, title: '卡' + i, prompt: '问' + i, items: [] }));
  const env12 = mountInVm(t, { snapshot: { starterCardsEnabled: true, starterCards: JSON.stringify(twelve) } });
  const p12 = env12.renderPanel();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(countCards(p12.rerender()).length, 12, '12 张全部渲染');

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

