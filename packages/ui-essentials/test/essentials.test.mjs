import test from "node:test";
import assert from "node:assert/strict";
import {
  ICON_CATEGORIES, ICON_LIBRARY, CARD_ICON_LIBRARY, searchIcons,
  COLOR_FAMILIES, CARD_COLOR_PALETTE, COLOR_PALETTE, getColorsByFamily,
  resolveCardIcon, resolveCardColor, getCardIconEntry, getCardColorEntry,
} from "../src/index.js";

function luminance(hex) {
  const h = hex.replace("#", "");
  const ch = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
function contrast(a, b) {
  const l1 = luminance(a), l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test("图标库：96 枚唯一 ID、原数说 48 个 ID 全兼容、分类合法且非空", () => {
  assert.equal(ICON_LIBRARY.length, 96, "图标总数为 96 枚");
  assert.equal(CARD_ICON_LIBRARY, ICON_LIBRARY);
  const ids = new Set();
  const catIds = new Set(ICON_CATEGORIES.map((c) => c.id));
  for (const ic of ICON_LIBRARY) {
    assert.ok(!ids.has(ic.id), "ID 唯一: " + ic.id); ids.add(ic.id);
    assert.ok(ic.label && ic.label.length >= 2, ic.id + " 有中文标签");
    assert.ok(Array.isArray(ic.categories) && ic.categories.length >= 1, ic.id + " 有分类");
    for (const c of ic.categories) assert.ok(catIds.has(c), ic.id + " 分类必须在 ICON_CATEGORIES 中: " + c);
    assert.ok(Array.isArray(ic.d) && ic.d.length >= 1 && ic.d.every((s) => typeof s === "string" && s.length > 2), ic.id + " SVG path 合法");
  }
  const presetOldIds = ["activity","trending-up","trending-down","bar-chart","line-chart","pie-chart","gauge","layers","funnel","users","user","star","crown","heart","repeat","refresh","shopping-bag","shopping-cart","package","truck","store","globe","wallet","dollar","credit-card","receipt","rotate-ccw","shield","shield-check","alert","zap","flame","target","clock","calendar","database","table","search","sparkles","rocket","award","check","tag","compass","briefcase","mail","percent","grid"];
  for (const id of presetOldIds) assert.ok(ids.has(id), "老 48 图标 ID 不丢失: " + id);
});

test("图标分类检索 searchIcons：按业务分类过滤与中英文关键词命中", () => {
  assert.equal(searchIcons("", "all").length, 96);
  const commerceOnly = searchIcons("", "commerce");
  assert.ok(commerceOnly.length >= 10 && commerceOnly.every((x) => x.categories.includes("commerce")));
  const byZh = searchIcons("退款");
  assert.ok(byZh.some((x) => x.id === "rotate-ccw"), "中文关键词退款能搜到 rotate-ccw");
  const byEn = searchIcons("refund", "commerce");
  assert.ok(byEn.some((x) => x.id === "rotate-ccw"));
  assert.equal(searchIcons("绝对不存在的关键词xyz123").length, 0);
});

test("色板库：原生自适应 DSH 底色与纯白色位于最前，浅色系对比度满足图标可读标准(>=3:1)", () => {
  assert.deepEqual(COLOR_PALETTE.slice(0, 2).map((c) => c.id), ["native", "white"]);
  assert.equal(CARD_COLOR_PALETTE.length, 14, "胶囊可选色板为 14 色（原生 2 + 浅色 12）");
  const nat = getCardColorEntry("native");
  assert.ok(nat.bg.includes("var(--dsw-alias-card-fill"), "native 底色引用 DSH 卡片底色变量");
  assert.ok(nat.text.includes("var(--dsw-alias-label-primary"), "native 文字色跟随主题变量保证深色模式可读");
  assert.ok(nat.accent.includes("var(--dsw-alias-label-primary"), "native 图标色跟随主题变量");
  const white = getCardColorEntry("white");
  assert.equal(white.bg, "#ffffff", "纯白为 #ffffff");
  assert.equal(contrast(white.accent, white.bg) >= 3, true, "纯白上图标色对比度足够");
  for (const c of COLOR_PALETTE) {
    for (const k of ["bg", "border", "accent", "text", "hoverBg"]) assert.ok(typeof c[k] === "string" && c[k].length > 3, c.id + "." + k);
    assert.ok(COLOR_FAMILIES.some((f) => f.id === c.family), c.id + " 家族合法");
    if (c.bg.startsWith("#")) assert.ok(contrast(c.accent, c.bg) >= 3, c.id + " accent 与 bg 对比度应 >=3，实测 " + contrast(c.accent, c.bg).toFixed(2));
  }
});

test("解析函数：显式 icon/color 保留、非法回退、按家族筛选色板", () => {
  assert.equal(resolveCardIcon("rocket"), "rocket");
  assert.ok(ICON_LIBRARY.some((i) => i.id === resolveCardIcon("non-exist-xyz", 5)));
  assert.equal(resolveCardColor("native"), "native");
  assert.equal(resolveCardColor("white"), "white");
  assert.equal(resolveCardColor("pink"), "pink");
  assert.notEqual(resolveCardColor("not-a-color"), "not-a-color");
  assert.ok(getColorsByFamily("semantic").every((c) => c.family === "semantic"));
  assert.ok(getColorsByFamily("native").length >= 2);
});

import {
  RECENT_ICON_STORAGE_KEY, DEFAULT_RECENT_ICON_IDS,
  loadRecentIconIds, recordRecentIconId, getRecentIconEntries,
  PICKER_TAB_DEFS, createIconColorPicker, bindPopoverOutsideDismiss,
} from "../src/index.js";

test("最近使用图标：空存储回退默认常用、选中后去重置顶并持久化、截断与非法 ID 防御", () => {
  const mem = new Map();
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  const key = "test:recent-icons";
  const init = loadRecentIconIds(key, storage);
  assert.deepEqual(init, DEFAULT_RECENT_ICON_IDS, "无历史记录时返回内置常用兜底");
  recordRecentIconId("rocket", key, storage);
  recordRecentIconId("shield-check", key, storage);
  recordRecentIconId("rocket", key, storage);
  const after = loadRecentIconIds(key, storage);
  assert.equal(after[0], "rocket", "最近选中的 rocket 排第一位");
  assert.equal(after.filter((x) => x === "rocket").length, 1, "不重复");
  assert.equal(after[1], "shield-check", "上上次选中的排第二");
  recordRecentIconId("not-exist-icon-xyz", key, storage);
  assert.ok(!loadRecentIconIds(key, storage).includes("not-exist-icon-xyz"), "非法图标 ID 不写入最近记录");
  for (const ic of ICON_LIBRARY) recordRecentIconId(ic.id, key, storage);
  assert.equal(loadRecentIconIds(key, storage).length, 24, "默认最多保留 24 个最近图标");
  const entries = getRecentIconEntries(key, 10, storage);
  assert.equal(entries.length, 10);
  assert.ok(!RECENT_ICON_STORAGE_KEY.includes("test:"));
});

test("共享 IconColorPanel：顶部紧凑分类+最近标签、正方形 30px 宫格、无预览胶囊无完成按钮、选图标自动回调 onClose 并记最近", () => {
  const nodes = [];
  const hooks = [];
  let hookIdx = 0;
  const ReactMock = {
    createElement: (type, props, ...children) => { const n = { type, props: Object.assign({}, props || {}, { children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) }) }; nodes.push(n); return n; },
    useState: (init) => { const i = hookIdx++; if (!(i in hooks)) hooks[i] = typeof init === "function" ? init() : init; const set = (v) => { hooks[i] = typeof v === "function" ? v(hooks[i]) : v; }; return [hooks[i], set]; },
  };
  const { IconColorPanel } = createIconColorPicker(ReactMock);
  assert.equal(PICKER_TAB_DEFS[0].id, "recent");
  assert.ok(PICKER_TAB_DEFS.some((t) => t.id === "commerce"));
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => mem.get(k) || null, setItem: (k, v) => mem.set(k, String(v)) };
  try {
    let picked = null, closedCount = 0;
    hookIdx = 0; nodes.length = 0;
    IconColorPanel({ icon: "activity", color: "sky", onChange: (p) => { picked = p; }, onClose: () => { closedCount++; } });
    const tabs = nodes.filter((n) => n.props && n.props["data-dv-icon-tab"]);
    assert.ok(tabs.length >= 9 && tabs[0].props["data-dv-icon-tab"] === "recent", "顶部第一格为最近标签");
    assert.ok(!nodes.some((n) => n.type === "select"), "不再使用下拉框选分类");
    const allText = JSON.stringify(nodes.map((n) => n.props.children));
    assert.ok(!allText.includes("完成"), "面板中不存在完成按钮");
    assert.ok(!allText.includes("起始页胶囊实时预览"), "面板中不存在重复标题预览胶囊");
    const picks = nodes.filter((n) => n.props && n.props["data-dv-icon-pick"]);
    assert.ok(picks.length > 5);
    for (const b of picks) { assert.equal(b.props.style.width, "30px"); assert.equal(b.props.style.height, "30px"); }
    // 点击某个图标：触发 onChange + onClose，且写入 localStorage 最近记录
    picks[2].props.onClick();
    assert.ok(picked && picked.icon === picks[2].props["data-dv-icon-pick"]);
    assert.equal(closedCount, 1, "选中图标后触发 onClose 自动收起选择器");
    assert.ok(mem.get("@oh-summy/ui-essentials:recent-icons").includes(picked.icon), "选中图标已记入最近使用 localStorage");
    // 点击色板：默认不触发 onClose（方便连试颜色），但立即回调 color
    picked = null;
    const sw = nodes.find((n) => n.props && n.props["data-dv-color-swatch"] === "mint");
    sw.props.onClick();
    assert.deepEqual(picked, { color: "mint" });
    assert.equal(closedCount, 1, "点色板保持面板打开方便试色，由点击外部关闭");
  } finally { delete globalThis.localStorage; }
});

test("bindPopoverOutsideDismiss：点击内部不关闭，点击外部触发 onDismiss 且不拦截事件，清理函数解绑", () => {
  const listeners = {};
  const fakeDoc = { addEventListener: (t, fn) => { listeners[t] = fn; }, removeEventListener: (t) => { delete listeners[t]; } };
  let closed = 0;
  const off = bindPopoverOutsideDismiss(fakeDoc, (t) => t && t.inside === true, () => { closed++; });
  listeners.mousedown({ target: { inside: true } });
  assert.equal(closed, 0);
  listeners.mousedown({ target: { inside: false } });
  assert.equal(closed, 1);
  off();
  assert.equal(listeners.mousedown, undefined);
});
