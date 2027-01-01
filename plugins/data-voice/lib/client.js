window.__ModuleLoader__.load({
	id: "@oh-summy/data-voice",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const React = require("react");
		// data-voice client v2：左侧栏入口 + 数据源面板 + @ 引用浮层。
// 数据通道（DESIGN.md「client 通道实测」）：
//   host 只在宿主数据目录写单一 <dataDir>/index.json（默认 ~/.datavoice/index.json），绝不写用户工作区目录；
//   client 经 ctx.remote.session.list() 找会话 → 其 cwd → ctx.remote.workspaceFiles.read(
//   sessionId, 宿主绝对路径) 读取。remote.session/workspaceFiles 软读（ctx.get），老宿主缺失时降级。
// 写操作（登记/删除/刷新）走 agent 工具（datavoice_add_source 等）——面板只做浏览与引导。
const P = require("@deepseek-ai/dsh-client-ui-primitives");
const inject = ["slots", "locale", "remote", "remote.directoryPicker", "configForms"];

const NS = "data-voice.panel";
const PANEL_ID = "dataVoice";

const zh = {
  panel: "数据源",
  saveFail: "保存失败：",
};

const en = {
  panel: "Data sources",
  saveFail: "Save failed: ",
};

// 模块级快照与位置缓存（绑定快照来源绝对路径，切换 dataDir 后绝不混用旧目录缓存）
let __dvLastIndexLoc = null;
let __dvLastSnapshot = null;
let __dvLastSnapshotAbs = "";
let __dvSavedGen = null;
try {
  const rawL = window.sessionStorage.getItem("datavoice:loc:v1");
  if (rawL) { const l = JSON.parse(rawL); if (l && l.sessionId && l.abs) __dvLastIndexLoc = l; }
  const rawS = window.sessionStorage.getItem("datavoice:snap:v1");
  if (rawS) { const s = JSON.parse(rawS); if (s && s.data && Array.isArray(s.data.sources) && s.abs) { __dvLastSnapshot = s.data; __dvLastSnapshotAbs = s.abs; } }
} catch { }
function saveIndexCache() {
  try {
    if (__dvLastIndexLoc) window.sessionStorage.setItem("datavoice:loc:v1", JSON.stringify(__dvLastIndexLoc));
    const gen = __dvLastSnapshot ? String(__dvLastSnapshot.generatedAt || "") : "";
    if (__dvLastSnapshot && gen !== __dvSavedGen) { window.sessionStorage.setItem("datavoice:snap:v1", JSON.stringify({ abs: __dvLastSnapshotAbs, data: __dvLastSnapshot })); __dvSavedGen = gen; }
  } catch { }
}

async function loadIndex(ctx) {
  let primaryAbs = "~/.datavoice/index.json";
  try {
    // 从 configForms 同步读取 dataDir 配置（若用户自定义了数据目录则读对应目录，否则读默认 ~/.datavoice）
    let dataDir = "";
    try {
      const cf = typeof ctx.get === "function" ? ctx.get("configForms") : null;
      const form = cf && typeof cf.get === "function" ? cf.get("data-voice") : null;
      const snap = form && typeof form.getSnapshot === "function" ? form.getSnapshot() : null;
      if (snap && snap.value && typeof snap.value.dataDir === "string") dataDir = snap.value.dataDir.trim().replace(/\/+$/, "");
    } catch { }
    primaryAbs = dataDir ? (dataDir + "/index.json") : "~/.datavoice/index.json";
    const cachedForCurrent = () => (__dvLastSnapshot && (__dvLastSnapshotAbs === primaryAbs || __dvLastSnapshotAbs === "__http__") ? __dvLastSnapshot : null);
    // 优先经后端同源 HTTP 路由直读 index.json（无需 session.list/wf.read，不受 workspaceFiles roots 与版本签名限制）
    if (typeof fetch === "function" && typeof document !== "undefined") {
      try {
        const u = new URL("plugins/data-voice/index.json", document.baseURI || window.location.href);
        const ac = new AbortController();
        const tm = setTimeout(() => { try { ac.abort(); } catch { } }, 8000);
        try {
          const r = await fetch(u.href, { credentials: "include", cache: "no-cache", signal: ac.signal });
          if (r && r.status === 304) {
            const cached = cachedForCurrent();
            if (cached) return cached;
          } else if (r && r.ok) {
            const j = await r.json();
            if (j && Array.isArray(j.sources)) {
              __dvLastSnapshot = j;
              __dvLastSnapshotAbs = "__http__";
              saveIndexCache();
              return j;
            }
          }
        } finally { clearTimeout(tm); }
      } catch { /* HTTP 通道不可用时回退 wf.read */ }
    }
    const sess = typeof ctx.get === "function" ? ctx.get("remote.session") : (ctx.remote && ctx.remote.session);
    const wf = typeof ctx.get === "function" ? ctx.get("remote.workspaceFiles") : (ctx.remote && ctx.remote.workspaceFiles);
    if (!wf || typeof wf.read !== "function") return cachedForCurrent();
    const parseOk = (res) => {
      if (res && res.ok && res.value && res.value.eof !== false && typeof res.value.text === "string" && res.value.text.trim()) {
        try {
          const j = JSON.parse(res.value.text);
          if (j && Array.isArray(j.sources)) return j;
        } catch { }
      }
      return null;
    };
    // 单请求直读主数据目录快照（不再扫描工作区目录，也不回退到无关工作区的快照冒充当前目录数据）
    const tryReadAbs = async (sid, abs) => {
      try {
        let res = null;
        try { res = await wf.read(sid, abs, {}); } catch { }
        let hit = parseOk(res);
        if (!hit) {
          try { hit = parseOk(await wf.read(sid, { path: abs }, {})); } catch { }
        }
        if (hit) {
          __dvLastIndexLoc = { sessionId: sid, abs };
          __dvLastSnapshot = hit;
          __dvLastSnapshotAbs = abs;
          saveIndexCache();
          return hit;
        }
      } catch { }
      return null;
    };
    if (__dvLastIndexLoc && __dvLastIndexLoc.abs === primaryAbs) {
      const hit = await tryReadAbs(__dvLastIndexLoc.sessionId, primaryAbs);
      if (hit) return hit;
    }
    if (!sess || typeof sess.list !== "function") return cachedForCurrent();
    const listed = await sess.list({});
    if (!listed || !listed.ok || !Array.isArray(listed.value && listed.value.items)) return cachedForCurrent();
    const items = listed.value.items.filter((s) => s && s.sessionId);
    if (items.length === 0) return cachedForCurrent();
    items.sort((a, b) => ((b.agentAvailable ? 1 : 0) - (a.agentAvailable ? 1 : 0)) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
    for (const s of items.slice(0, 4)) {
      const hit = await tryReadAbs(s.sessionId, primaryAbs);
      if (hit) return hit;
    }
    return cachedForCurrent();
  } catch { return __dvLastSnapshot && __dvLastSnapshotAbs === primaryAbs ? __dvLastSnapshot : null; }
}
// ---- 侧边栏入口图标（logo 迷你版：三递进条 + 琥珀火花）----
function DataVoiceIcon(props) {
  const size = props && props.size ? props.size : 18;
  const active = !!(props && props.active);
  const main = active ? "#3b82f6" : "currentColor";
  return React.createElement("svg", { width: size, height: size, viewBox: "0 0 48 48", "aria-hidden": true },
    React.createElement("rect", { x: 11, y: 27, width: 6, height: 10, rx: 2.5, fill: main, opacity: 0.7 }),
    React.createElement("rect", { x: 21, y: 21, width: 6, height: 16, rx: 2.5, fill: main, opacity: 0.85 }),
    React.createElement("rect", { x: 31, y: 14, width: 6, height: 23, rx: 2.5, fill: main }),
    React.createElement("circle", { cx: 34, cy: 9.5, r: 3.5, fill: "#fbbf24" }),
  );
}

// ---- 数据源面板（main 面板，key = PANEL_ID；浏览 + agent 引导，写操作走工具）----
const KIND_LABEL = { demo: "示例", local: "本地文件", sqlite: "SQLite", pg: "PostgreSQL", mysql: "MySQL", clickhouse: "ClickHouse", bq: "BigQuery", "lark-base": "飞书多维表格", "lark-sheet": "飞书电子表格", "gws-sheet": "Google 表格" };

// @oh-summy/ui-essentials — 共享线性图标库（96 款，统一 24x24 线性描边风格）。
// 每条结构：{ id, label, categories: string[], keywords: string[], d: string[] }（d 为 SVG <path> 的 d 属性数组，便于按需构建任意框架或纯 DOM 图标）。

const ICON_CATEGORIES = [
  { id: "all", label: "全部" },
  { id: "data-analytics", label: "数据与分析" },
  { id: "commerce", label: "电商交易" },
  { id: "finance", label: "财务支付" },
  { id: "customer", label: "客户会员" },
  { id: "logistics", label: "仓储物流" },
  { id: "risk-quality", label: "质量风控" },
  { id: "workflow", label: "流程效率" },
  { id: "general", label: "通用标记" },
];

const ICON_LIBRARY = [
  // ===== data-analytics 数据与分析（16） =====
  { id: "activity", label: "脉冲体检", categories: ["data-analytics", "risk-quality"], keywords: ["体检", "健康", "波动", "activity", "pulse", "monitor"], d: ["M22 12h-4l-3 9L9 3l-3 9H2"] },
  { id: "trending-up", label: "上升趋势", categories: ["data-analytics"], keywords: ["增长", "上升", "环比涨", "trend", "up", "growth"], d: ["M22 7l-8.5 8.5-5-5L2 17", "M16 7h6v6"] },
  { id: "trending-down", label: "下降趋势", categories: ["data-analytics"], keywords: ["下滑", "下跌", "下降", "trend", "down"], d: ["M22 17l-8.5-8.5-5 5L2 7", "M16 17h6v-6"] },
  { id: "bar-chart", label: "柱状排行", categories: ["data-analytics"], keywords: ["柱状图", "排行", "渠道", "bar", "chart"], d: ["M3 3v18h18", "M8 17v-6", "M13 17V7", "M18 17v-9"] },
  { id: "line-chart", label: "折线走势", categories: ["data-analytics"], keywords: ["折线", "曲线", "走势", "line", "chart"], d: ["M3 3v18h18", "M7 15l4-4 3 3 5-6"] },
  { id: "pie-chart", label: "占比饼图", categories: ["data-analytics"], keywords: ["饼图", "占比", "份额", "pie", "share"], d: ["M21.2 15.9A10 10 0 1 1 8 2.8", "M22 12A10 10 0 0 0 12 2v10z"] },
  { id: "gauge", label: "速度仪表", categories: ["data-analytics"], keywords: ["仪表盘", "达成率", "kpi", "gauge", "speed"], d: ["M12 14l4-4", "M3.34 19a10 10 0 1 1 17.32 0"] },
  { id: "layers", label: "层级分层", categories: ["data-analytics"], keywords: ["分层", "金字塔", "层级", "layers"], d: ["M12 2 2 7l10 5 10-5-10-5z", "M2 17l10 5 10-5", "M2 12l10 5 10-5"] },
  { id: "funnel", label: "转化漏斗", categories: ["data-analytics"], keywords: ["漏斗", "转化率", "留存", "funnel", "conversion"], d: ["M22 3H2l8 9.46V19l4 2v-8.54L22 3z"] },
  { id: "grid", label: "矩阵总览", categories: ["data-analytics", "general"], keywords: ["矩阵", "宫格", "四象限", "grid", "matrix"], d: ["M3 3h7v7H3z", "M14 3h7v7h-7z", "M14 14h7v7h-7z", "M3 14h7v7H3z"] },
  { id: "database", label: "数据库源", categories: ["data-analytics"], keywords: ["数据库", "数据源", "sql", "database", "db"], d: ["M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3z", "M21 12c0 1.66-4 3-9 3s-9-1.34-9-3", "M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"] },
  { id: "table", label: "数据表格", categories: ["data-analytics"], keywords: ["表格", "字段", "明细", "table"], d: ["M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-4", "M3 9h18", "M9 21V9"] },
  { id: "sigma", label: "汇总求和", categories: ["data-analytics"], keywords: ["求和", "汇总", "聚合", "sum", "sigma", "sum"], d: ["M18 7V5H6l6 7-6 7h12v-2"] },
  { id: "calculator", label: "指标计算", categories: ["data-analytics", "finance"], keywords: ["计算器", "计算", "指标", "calc", "calculator"], d: ["M5 2h14a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z", "M7 6h10", "M7 11h.01M12 11h.01M17 11h.01M7 15h.01M12 15h.01M17 15h.01M7 19h.01M12 19h.01M17 19h.01"] },
  { id: "scatter", label: "散点分布", categories: ["data-analytics"], keywords: ["散点图", "分布", "相关性", "scatter", "correlation"], d: ["M3 3v18h18", "M8 16a1.5 1.5 0 1 0 0-.01", "M12 11a1.5 1.5 0 1 0 0-.01", "M17 14a1.5 1.5 0 1 0 0-.01", "M15 7a1.5 1.5 0 1 0 0-.01"] },
  { id: "histogram", label: "频次直方", categories: ["data-analytics"], keywords: ["直方图", "分布", "区间", "histogram"], d: ["M3 21h18", "M5 21v-6h4v6", "M10 21V5h4v16", "M15 21v-11h4v11"] },

  // ===== commerce 电商交易（12） =====
  { id: "shopping-bag", label: "购物袋", categories: ["commerce"], keywords: ["订单", "购买", "成交", "bag", "shop"], d: ["M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z", "M3 6h18", "M16 10a4 4 0 0 1-8 0"] },
  { id: "shopping-cart", label: "购物车", categories: ["commerce"], keywords: ["购物车", "加购", "cart"], d: ["M2 3h2.5l2.6 12.4a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 2-1.6L21.5 7H6", "M9 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4z", "M19 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"] },
  { id: "package", label: "包裹商品", categories: ["commerce", "logistics"], keywords: ["包裹", "商品", "sku", "sku商品", "package"], d: ["M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z", "M3.27 6.96 12 12.01l8.73-5.05", "M12 22.08V12"] },
  { id: "tag", label: "价格标签", categories: ["commerce", "general"], keywords: ["标签", "定价", "类目", "tag", "price"], d: ["M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z", "M7.5 7.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0"] },
  { id: "percent", label: "比率折扣", categories: ["commerce", "data-analytics"], keywords: ["折扣", "优惠", "百分比", "转化率", "percent"], d: ["M19 5 5 19", "M6.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z", "M17.5 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z"] },
  { id: "rotate-ccw", label: "退款回转", categories: ["commerce", "workflow"], keywords: ["退款", "退货", "售后", "回转", "refund", "return"], d: ["M3 2v6h6", "M3.5 13a9 9 0 1 0 2.1-7.7L3 8"] },
  { id: "gift", label: "活动赠品", categories: ["commerce", "customer"], keywords: ["礼品", "大促", "活动", "赠品", "gift"], d: ["M20 12v10H4V12", "M2 7h20v5H2z", "M12 22V7", "M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z", "M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"] },
  { id: "store", label: "门店渠道", categories: ["commerce", "logistics"], keywords: ["门店", "店铺", "渠道", "store"], d: ["M4 10v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9", "M2 7l2-4h16l2 4a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z", "M9 21v-6h6v6"] },
  { id: "coupon", label: "优惠券票", categories: ["commerce"], keywords: ["券", "优惠券", "促销", "coupon"], d: ["M3 9V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4z", "M13 5v2M13 17v2M13 11v2"] },
  { id: "barcode", label: "条码SKU", categories: ["commerce", "logistics"], keywords: ["条码", "sku", "编码", "barcode"], d: ["M3 5v14M7 5v14M11 5v14M14 5v14M18 5v14M21 5v14"] },
  { id: "flame", label: "热销爆款", categories: ["commerce", "workflow"], keywords: ["爆款", "热销", "火爆", "hot", "fire"], d: ["M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"] },
  { id: "boxes", label: "多品组合", categories: ["commerce", "logistics"], keywords: ["组合", "捆绑", "多品", "boxes"], d: ["M2.97 12.92A2 2 0 0 0 2 14.63v3.24a2 2 0 0 0 .97 1.71l3 1.8a2 2 0 0 0 2.06 0L12 19v-5.5l-5-3-4.03 2.42zM7 16.5l-4.74-2.85M7 16.5l5-3M7 16.5v5.17M12 13.5V19l3.97 2.38a2 2 0 0 0 2.06 0l3-1.8a2 2 0 0 0 .97-1.71v-3.24a2 2 0 0 0-.97-1.71L17 10.5l-5 3zM17 16.5l-5-3M17 16.5l4.74-2.85M17 16.5v5.17M7.97 4.42A2 2 0 0 0 7 6.13v4.37l5 3 5-3V6.13a2 2 0 0 0-.97-1.71l-3-1.8a2 2 0 0 0-2.06 0l-3 1.8zM12 8 7.26 5.15M12 8l4.74-2.85M12 13.5V8"] },

  // ===== finance 财务支付（12） =====
  { id: "wallet", label: "钱包余额", categories: ["finance"], keywords: ["钱包", "余额", "账户", "wallet"], d: ["M21 12V7H5a2 2 0 0 1 0-4h14v4", "M3 5v14a2 2 0 0 0 2 2h16v-5", "M18 12a2 2 0 0 0 0 4h4v-4Z"] },
  { id: "dollar", label: "成交金额", categories: ["finance", "commerce"], keywords: ["金额", "gmv", "收入", "营收", "钱", "dollar", "money"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M15 9.5c-.6-1-1.7-1.5-3-1.5-1.8 0-3 1-3 2.5s1.2 2 3 2.5 3 1 3 2.5-1.2 2.5-3 2.5c-1.3 0-2.4-.5-3-1.5", "M12 6v12"] },
  { id: "credit-card", label: "支付银行卡", categories: ["finance"], keywords: ["支付", "银行卡", "刷卡", "card", "payment"], d: ["M3 5h18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z", "M1 10h22", "M6 15h4"] },
  { id: "receipt", label: "订单账单", categories: ["finance", "commerce"], keywords: ["账单", "小票", "发票", "流水", "receipt", "bill"], d: ["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1z", "M8 7h8", "M8 11h8", "M8 15h5"] },
  { id: "coins", label: "成本费用", categories: ["finance"], keywords: ["成本", "费用", "佣金", "利润", "coins", "cost"], d: ["M8 14a6 6 0 1 0 0-12 6 6 0 0 0 0 12z", "M18.09 10.37A6 6 0 1 1 10.34 18", "M7 6h1v4", "m16.71 13.88.7.71-2.82 2.82"] },
  { id: "banknote", label: "现金回款", categories: ["finance"], keywords: ["现金", "回款", "现金流入", "cash", "banknote"], d: ["M2 6h20v12H2z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M6 12h.01M18 12h.01"] },
  { id: "landmark", label: "银行机构", categories: ["finance"], keywords: ["银行", "金融机构", "对公", "bank"], d: ["M3 21h18", "M3 10h18", "M5 6l7-4 7 4", "M5 10v11M9 10v11M15 10v11M19 10v11"] },
  { id: "trend-coins", label: "毛利利润", categories: ["finance", "data-analytics"], keywords: ["利润", "毛利", "利润率", "margin", "profit"], d: ["M16 7h6v6", "m22 7-8.5 8.5-5-5L2 17", "M3 21h18"] },
  { id: "scale", label: "盈亏平衡", categories: ["finance", "risk-quality"], keywords: ["平衡", "盈亏", "权重", "天平", "balance", "scale"], d: ["m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1z", "m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1z", "M7 21h10", "M12 3a6 6 0 0 0 9 4 6 6 0 0 0-9-4 6 6 0 0 0-9 4 6 6 0 0 0 9-4", "M12 3v18"] },
  { id: "hand-coins", label: "补贴佣金", categories: ["finance"], keywords: ["佣金", "补贴", "返点", "commission"], d: ["M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17", "m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9", "M2 16h5"] },
  { id: "piggy-bank", label: "储蓄预算", categories: ["finance"], keywords: ["预算", "储蓄", "省钱", "budget", "saving"], d: ["M19 5c-1.5 0-2.8 1.4-3 0-3.5-1.5-11-.3-11 5 0 1.8 0 3 2 4.5V20h4v-2h3v2h4v-4c1-.5 1.7-1 2-2h2v-4h-2c0-1-.5-1.5-1-2h0V5z", "M2 9v3c0 1 .4 1.8 1 2.5"] },
  { id: "receipt-euro", label: "结算对账", categories: ["finance"], keywords: ["结算", "对账", "核对", "settlement"], d: ["M4 3h16v18l-2-1-2 1-2-1-2 1-2-1-2 1-2-1-2 1z", "M9 13h6M15 10H11.5a3.5 3.5 0 0 0 0 7H15"] },

  // ===== customer 客户会员（12） =====
  { id: "users", label: "客户群体", categories: ["customer"], keywords: ["客户", "人群", "用户群", "会员数", "users", "segment"], d: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"] },
  { id: "user", label: "单个用户", categories: ["customer"], keywords: ["用户", "单人", "会员", "user"], d: ["M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2", "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0"] },
  { id: "crown", label: "皇冠会员", categories: ["customer", "commerce"], keywords: ["vip", "高级会员", "黑金", "会员等级", "crown", "vip"], d: ["M2 18h20", "M4 16l-1-9 5.5 4L12 4l3.5 7L21 7l-1 9H4z"] },
  { id: "star", label: "星标优选", categories: ["customer", "general"], keywords: ["星标", "评分", "满意", "收藏", "star"], d: ["M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"] },
  { id: "heart", label: "喜爱留存", categories: ["customer"], keywords: ["留存", "喜欢", "忠诚", "复购", "heart", "loyalty"], d: ["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"] },
  { id: "repeat", label: "复购循环", categories: ["customer", "workflow"], keywords: ["复购", "回购", "循环", "repeat", "repurchase"], d: ["m17 2 4 4-4 4", "M3 11V9a4 4 0 0 1 4-4h14", "M7 22l-4-4 4-4", "M21 13v2a4 4 0 0 1-4 4H3"] },
  { id: "user-check", label: "新客转化", categories: ["customer"], keywords: ["新客", "转化", "拉新", "user-check"], d: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0", "m16 11 2 2 4-4"] },
  { id: "user-plus", label: "拉新增量", categories: ["customer"], keywords: ["新增用户", "拉新", "增长", "user-plus"], d: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0", "M19 8v6M22 11h-6"] },
  { id: "message-circle", label: "客诉反馈", categories: ["customer"], keywords: ["反馈", "工单", "评价", "客服", "feedback", "ticket"], d: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"] },
  { id: "award", label: "优质勋章", categories: ["customer", "general"], keywords: ["勋章", "优质", "榜单", "荣誉", "award"], d: ["M12 15a7 7 0 1 0 0-14 7 7 0 0 0 0 14z", "M8.21 13.89 7 23l5-3 5 3-1.21-9.12"] },
  { id: "map-pin", label: "地域分布", categories: ["customer", "logistics"], keywords: ["地域", "城市", "区域", "地区", "地图", "location", "map"], d: ["M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z", "M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"] },
  { id: "smile", label: "满意度", categories: ["customer"], keywords: ["满意", "好评", "体验", "satisfaction", "csat"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M8 14s1.5 2 4 2 4-2 4-2", "M9 9h.01M15 9h.01"] },

  // ===== logistics 仓储物流（8） =====
  { id: "truck", label: "物流发货", categories: ["logistics"], keywords: ["物流", "配送", "快递", "发货", "shipping", "truck"], d: ["M14 17h-8V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v12z", "M14 17h-3", "M6 17H4a2 2 0 0 1-2-2v-4", "M19 17h2a1 1 0 0 0 1-1v-4l-3-4h-5v8", "M10 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z", "M17.5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"] },
  { id: "globe", label: "全球渠道", categories: ["logistics", "general"], keywords: ["全球", "跨境", "国际", "globe", "world"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M2 12h20", "M12 2a14.5 14.5 0 0 1 4 10 14.5 14.5 0 0 1-4 10 14.5 14.5 0 0 1-4-10 14.5 14.5 0 0 1 4-10z"] },
  { id: "warehouse", label: "仓储库存", categories: ["logistics"], keywords: ["仓库", "库存", "仓储", "库存水位", "warehouse", "stock"], d: ["M3 21V8l9-5 9 5v13", "M7 21v-8h10v8", "M7 17h10", "M3 21h18"] },
  { id: "package-check", label: "签收完成", categories: ["logistics"], keywords: ["签收", "送达", "妥投", "履约", "delivered"], d: ["M16 16h6", "M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14", "m7.5 4.27 9 5.15", "M3.29 7 12 12l8.71-5", "M12 22V12", "m17 13 2 2 3-3"] },
  { id: "route", label: "履约路径", categories: ["logistics"], keywords: ["路径", "线路", "路由", "时效", "route"], d: ["M6 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M12 19h4.5a3.5 3.5 0 0 0 0-7h-9a3.5 3.5 0 0 1 0-7H12"] },
  { id: "boxes-stack", label: "库存周转", categories: ["logistics"], keywords: ["周转", "库存", "堆叠", "turnover"], d: ["M12 3 3 7.5v9L12 21l9-4.5v-9L12 3z", "M3 12l9 4.5 9-4.5", "M12 21v-4.5", "M12 12V3"] },
  { id: "compass", label: "方向罗盘", categories: ["logistics", "general"], keywords: ["罗盘", "方向", "导航", "compass"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M16.24 7.76l-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12z"] },
  { id: "send", label: "触达发送", categories: ["logistics", "workflow"], keywords: ["发送", "推送", "触达", "send"], d: ["m22 2-7 20-4-9-9-4Z", "M22 2 11 13"] },

  // ===== risk-quality 质量与风控（10） =====
  { id: "shield", label: "安全盾牌", categories: ["risk-quality"], keywords: ["安全", "防护", "风险", "shield"], d: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"] },
  { id: "shield-check", label: "风控合规", categories: ["risk-quality"], keywords: ["合规", "风控", "审核通过", "shield", "compliance"], d: ["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1 1 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z", "M9 12l2 2 4-4"] },
  { id: "alert", label: "风险预警", categories: ["risk-quality"], keywords: ["预警", "告警", "异常", "风险", "alert", "warning"], d: ["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3z", "M12 9v4", "M12 17h.01"] },
  { id: "search", label: "检索诊断", categories: ["risk-quality", "general"], keywords: ["搜索", "诊断", "排查", "search"], d: ["M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0z", "m21 21-6-6"] },
  { id: "filter", label: "筛选清洗", categories: ["risk-quality", "data-analytics"], keywords: ["筛选", "清洗", "过滤", "filter"], d: ["M22 3H2l8 9.46V19l4 2v-8.54L22 3z", "M14 5h5"] },
  { id: "scan-check", label: "完整性核验", categories: ["risk-quality"], keywords: ["核验", "检查", "质量检查", "校验", "check"], d: ["M3 7V5a2 2 0 0 1 2-2h2", "M17 3h2a2 2 0 0 1 2 2v2", "M21 17v2a2 2 0 0 1-2 2h-2", "M7 21H5a2 2 0 0 1-2-2v-2", "m9 12 2 2 4-4"] },
  { id: "unlink", label: "断链孤儿", categories: ["risk-quality"], keywords: ["孤儿行", "断链", "关联缺失", "orphan", "unlink"], d: ["m18.84 12.25 1.72-1.71a5.003 5.003 0 0 0-7.07-7.07l-1.72 1.71", "m5.17 11.75-1.72 1.71a5.004 5.004 0 0 0 7.07 7.07l1.71-1.71", "M8 2v3M2 8h3M16 19v3M19 16h3"] },
  { id: "scale-balance", label: "口径一致", categories: ["risk-quality"], keywords: ["一致性", "口径", "对比", "consistency"], d: ["M12 3v18", "M5 7h14", "M5 7l-3 7h6L5 7z", "M19 7l-3 7h6l-3-7z"] },
  { id: "eye", label: "可视监控", categories: ["risk-quality", "general"], keywords: ["监控", "观察", "查看", "监控看板", "eye"], d: ["M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"] },
  { id: "bug", label: "异常缺陷", categories: ["risk-quality"], keywords: ["缺陷", "bug", "脏数据", "异常", "bug"], d: ["m8 2 1.88 1.88M14.12 3.88 16 2M9 7.13v-1a3.003 3.003 0 1 1 6 0v1", "M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6z", "M12 20v-9M6.53 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4"] },

  // ===== workflow 流程与效率（10） =====
  { id: "zap", label: "闪电提效", categories: ["workflow"], keywords: ["提效", "快速", "自动", "zap", "fast"], d: ["M13 2 3 14h9l-1 8 10-12h-9l1-8z"] },
  { id: "refresh", label: "刷新回流", categories: ["workflow"], keywords: ["刷新", "更新", "同步", "refresh", "sync"], d: ["M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16", "M16 16h5v5"] },
  { id: "clock", label: "时效周期", categories: ["workflow"], keywords: ["时间", "周期", "时效", "耗时", "clock", "time"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 6v6l4 2"] },
  { id: "calendar", label: "月度日历", categories: ["workflow", "data-analytics"], keywords: ["日历", "月份", "周期", "同比", "calendar"], d: ["M8 2v4", "M16 2v4", "M3 8h18", "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"] },
  { id: "target", label: "目标达成", categories: ["workflow", "data-analytics"], keywords: ["目标", "kpi", "达成", "靶心", "target"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z", "M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"] },
  { id: "rocket", label: "增长起飞", categories: ["workflow"], keywords: ["增长", "起飞", "突破", "增长策略", "rocket"], d: ["M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z", "M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z", "M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0", "M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"] },
  { id: "git-branch", label: "流程分支", categories: ["workflow"], keywords: ["分支", "流程", "实验", "ab测试", "branch", "flow"], d: ["M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 9v6M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 9a9 9 0 0 1-9 9"] },
  { id: "play", label: "立即执行", categories: ["workflow"], keywords: ["运行", "执行", "启动", "run", "play"], d: ["m6 3 14 9-14 9V3z"] },
  { id: "workflow", label: "流程编排", categories: ["workflow"], keywords: ["工作流", "编排", "自动化", "workflow"], d: ["M3 3h6v6H3zM15 15h6v6h-6zM15 3h6v6h-6zM3 15h6v6H3z", "M6 9v6M18 9v6M9 6h6M9 18h6"] },
  { id: "settings", label: "参数配置", categories: ["workflow", "general"], keywords: ["设置", "配置", "参数", "齿轮", "settings"], d: ["M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"] },

  // ===== general 通用标记（8） =====
  { id: "sparkles", label: "灵感洞察", categories: ["general"], keywords: ["洞察", "灵感", "ai", "亮点", "sparkles", "insight"], d: ["m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3z"] },
  { id: "check", label: "完成达成", categories: ["general"], keywords: ["完成", "通过", "达成", "check"], d: ["M22 11.08V12a10 10 0 1 1-5.93-9.14", "M22 4 12 14.01l-3-3"] },
  { id: "briefcase", label: "商业经营", categories: ["general"], keywords: ["经营", "业务", "商业", "生意", "business"], d: ["M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16", "M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z"] },
  { id: "mail", label: "消息触达", categories: ["general", "customer"], keywords: ["消息", "邮件", "通知", "mail", "message"], d: ["M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z", "m22 6-10 7L2 6"] },
  { id: "file-text", label: "报告文档", categories: ["general"], keywords: ["报告", "文档", "总结", "report", "doc"], d: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4", "M10 9H8M16 13H8M16 17H8"] },
  { id: "bookmark", label: "收藏常备", categories: ["general"], keywords: ["收藏", "常备", "书签", "bookmark"], d: ["M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"] },
  { id: "link", label: "关联合并", categories: ["general", "data-analytics"], keywords: ["关联", "连表", "合并", "join", "link"], d: ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"] },
  { id: "info", label: "说明信息", categories: ["general"], keywords: ["信息", "说明", "提示", "info"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 16v-4M12 8h.01"] },
  { id: "headphones", label: "客服坐席", categories: ["customer"], keywords: ["客服", "坐席", "服务", "support", "service"], d: ["M3 11a9 9 0 0 1 18 0", "M21 17a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2h3v4z", "M3 17a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-2a2 2 0 0 0-2-2H3v4z"] },
  { id: "bell", label: "消息提醒", categories: ["general", "risk-quality"], keywords: ["提醒", "通知", "铃铛", "alert", "bell"], d: ["M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9", "M10.3 21a1.94 1.94 0 0 0 3.4 0"] },
  { id: "calendar-days", label: "排期计划", categories: ["workflow"], keywords: ["排期", "计划", "排班", "schedule"], d: ["M8 2v4M16 2v4", "M3 8h18", "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", "M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01"] },
  { id: "lightbulb", label: "建议点子", categories: ["general"], keywords: ["建议", "点子", "想法", "idea", "tip"], d: ["M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5", "M9 18h6", "M10 22h4"] },
  { id: "anchor", label: "基准锚点", categories: ["data-analytics"], keywords: ["基准", "基期", "对照", "锚点", "baseline"], d: ["M12 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M12 22V8", "M5 12H2a10 10 0 0 0 20 0h-3"] },
  { id: "blocks", label: "模块组件", categories: ["general"], keywords: ["模块", "组件", "积木", "模块组合", "blocks"], d: ["M10 22v-6.57", "M12 11.66V2", "m21.25 10.62-8.05-4.64a2.14 2.14 0 0 0-2.4 0L2.75 10.62a2.15 2.15 0 0 0-1 1.81v7.04a2.15 2.15 0 0 0 1 1.81l7.8 4.5a2.15 2.15 0 0 0 2.3 0l7.8-4.5a2.15 2.15 0 0 0 1-1.81v-7.04a2.15 2.15 0 0 0-1-1.81z"] },
  { id: "swap", label: "AB 对比", categories: ["data-analytics"], keywords: ["对比", "ab测试", "比较", "compare", "swap"], d: ["M8 3 4 7l4 4", "M4 7h16", "m16 21 4-4-4-4", "M20 17H4"] },
  { id: "history", label: "历史回溯", categories: ["workflow", "data-analytics"], keywords: ["历史", "回溯", "复盘", "history"], d: ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2"] },
];

// 去重防御性自检（模块加载时幂等检查一次 ID 唯一性，重复则抛错防止打包进错误数据）
(function ensureUniqueIds() {
  const seen = new Set();
  for (const it of ICON_LIBRARY) {
    if (seen.has(it.id)) throw new Error("Duplicate icon id in ui-essentials: " + it.id);
    seen.add(it.id);
  }
})();

// 兼容别名：快捷卡片历史代码引用的名称
const CARD_ICON_LIBRARY = ICON_LIBRARY;

function searchIcons(query = "", category = "all") {
  const q = String(query || "").trim().toLowerCase();
  const cat = String(category || "all");
  return ICON_LIBRARY.filter((it) => {
    if (cat !== "all" && !it.categories.includes(cat)) return false;
    if (!q) return true;
    if (it.id.toLowerCase().includes(q) || it.label.toLowerCase().includes(q)) return true;
    return (it.keywords || []).some((k) => String(k).toLowerCase().includes(q));
  });
}


// @oh-summy/ui-essentials — 共享色系与色板 token 库（4 大家族）。
// 每个颜色 token 包含一组协调搭配、可直接写进 CSS style 的值：
//   bg（背景色）、border（描边色）、accent（图标/强调色）、text（文字色）、hoverBg（悬停背景色）。
// 值可以是十六进制（如 "#f0f7ff"），也可以是宿主 CSS 变量（如 "var(--dsw-alias-card-fill, #fff)"）——
// 使用 CSS 变量的 native 家族会自动适配 DSH 浅色/深色模式，保证文字与底色对比度始终协调。

const COLOR_FAMILIES = [
  { id: "native", label: "原生与白底", description: "跟随 DSH 主题底色或固定纯白，适合极简原生风" },
  { id: "pastel", label: "浅色系", description: "柔和浅底色胶囊与标签配色，低饱和不刺眼" },
  { id: "accent", label: "主色强调", description: "用于图标强调、图表主色或品牌色块" },
  { id: "semantic", label: "语义状态", description: "成功、警告、危险、信息等固定语义反馈色" },
];

// 用于快捷胶囊/标签挑选器的色板子集（native 2 项 + pastel 12 项 = 14 色）
const CARD_COLOR_PALETTE = [
  { id: "native", label: "跟随 DSH 底色", family: "native", bg: "var(--dsw-alias-card-fill, #ffffff)", border: "var(--dsw-alias-border-l2, #e5e7eb)", accent: "var(--dsw-alias-label-primary, #334155)", text: "var(--dsw-alias-label-primary, #1f2328)", hoverBg: "var(--dsw-alias-card-fill-hover, #f3f4f6)" },
  { id: "white", label: "纯白色", family: "native", bg: "#ffffff", border: "#e3e6eb", accent: "#4b5563", text: "#1f2328", hoverBg: "#f4f6f8" },
  { id: "sky", label: "晴空蓝", family: "pastel", bg: "#f0f7ff", border: "#d8ebff", accent: "#0284c7", text: "#1e293b", hoverBg: "#e4f1ff" },
  { id: "blue", label: "静谧蓝", family: "pastel", bg: "#eef3ff", border: "#dce6ff", accent: "#4f46e5", text: "#1e293b", hoverBg: "#e2eaff" },
  { id: "violet", label: "薰衣草紫", family: "pastel", bg: "#f5f1ff", border: "#e9dfff", accent: "#7c3aed", text: "#1e293b", hoverBg: "#ede6ff" },
  { id: "pink", label: "樱花粉", family: "pastel", bg: "#fdf2f8", border: "#fbe0ef", accent: "#db2777", text: "#1e293b", hoverBg: "#fce7f3" },
  { id: "rose", label: "珊瑚红", family: "pastel", bg: "#fff2f2", border: "#ffe0e0", accent: "#e11d48", text: "#1e293b", hoverBg: "#ffe5e5" },
  { id: "orange", label: "暖杏橙", family: "pastel", bg: "#fff6ed", border: "#ffe7d1", accent: "#ea580c", text: "#1e293b", hoverBg: "#ffeddb" },
  { id: "amber", label: "奶油琥珀", family: "pastel", bg: "#fffbeb", border: "#f7e6b8", accent: "#c27803", text: "#1e293b", hoverBg: "#fff3d1" },
  { id: "mint", label: "薄荷绿", family: "pastel", bg: "#effbf5", border: "#d2f3e3", accent: "#0d9488", text: "#1e293b", hoverBg: "#dff7ec" },
  { id: "teal", label: "青瓷青", family: "pastel", bg: "#effafb", border: "#d3f1f3", accent: "#0891b2", text: "#1e293b", hoverBg: "#e0f5f6" },
  { id: "sage", label: "鼠尾草绿", family: "pastel", bg: "#f3f8f1", border: "#e1edd9", accent: "#4d7c0f", text: "#1e293b", hoverBg: "#e8f2e3" },
  { id: "lemon", label: "柠檬奶油", family: "pastel", bg: "#fdfdf0", border: "#f1f0cb", accent: "#a16207", text: "#1e293b", hoverBg: "#f9f8df" },
  { id: "neutral", label: "浅亚麻灰", family: "pastel", bg: "#f5f6f8", border: "#e7e9ee", accent: "#4b5563", text: "#1f2328", hoverBg: "#eceef2" },
];

const ACCENT_COLORS = [
  { id: "accent-blue", label: "主色蓝", family: "accent", bg: "#e8f1fe", border: "#c5dcfd", accent: "#2563eb", text: "#1e3a8a", hoverBg: "#dbe9fd" },
  { id: "accent-indigo", label: "主色靛蓝", family: "accent", bg: "#eef0fe", border: "#d7dafd", accent: "#4f46e5", text: "#312e81", hoverBg: "#e1e4fe" },
  { id: "accent-violet", label: "主色紫", family: "accent", bg: "#f3e8ff", border: "#e5d0fd", accent: "#9333ea", text: "#581c87", hoverBg: "#ead7fe" },
  { id: "accent-teal", label: "主色青", family: "accent", bg: "#e6f7f7", border: "#c5eded", accent: "#0d9488", text: "#134e4a", hoverBg: "#d4f1f0" },
  { id: "accent-green", label: "主色绿", family: "accent", bg: "#eaf8ef", border: "#c8edd6", accent: "#16a34a", text: "#14532d", hoverBg: "#daf2e3" },
  { id: "accent-amber", label: "主色琥珀", family: "accent", bg: "#fef3c7", border: "#fbe0a0", accent: "#b45309", text: "#78350f", hoverBg: "#fde7a6" },
  { id: "accent-orange", label: "主色橙", family: "accent", bg: "#ffedd5", border: "#fed7aa", accent: "#ea580c", text: "#7c2d12", hoverBg: "#fed7aa" },
  { id: "accent-rose", label: "主色玫红", family: "accent", bg: "#ffe4e6", border: "#fecdd3", accent: "#e11d48", text: "#881337", hoverBg: "#fecdd3" },
];

const SEMANTIC_COLORS = [
  { id: "success", label: "成功", family: "semantic", bg: "#ecfdf3", border: "#bbf7d0", accent: "#16a34a", text: "#166534", hoverBg: "#dcfce7" },
  { id: "warning", label: "警告", family: "semantic", bg: "#fffbeb", border: "#fde68a", accent: "#d97706", text: "#92400e", hoverBg: "#fef3c7" },
  { id: "danger", label: "危险", family: "semantic", bg: "#fef2f2", border: "#fecaca", accent: "#dc2626", text: "#991b1b", hoverBg: "#fee2e2" },
  { id: "info", label: "信息", family: "semantic", bg: "#eff6ff", border: "#bfdbfe", accent: "#2563eb", text: "#1e40af", hoverBg: "#dbeafe" },
  { id: "neutral-status", label: "中性状态", family: "semantic", bg: "#f8fafc", border: "#e2e8f0", accent: "#475569", text: "#334155", hoverBg: "#f1f5f9" },
];

const COLOR_PALETTE = [...CARD_COLOR_PALETTE, ...ACCENT_COLORS, ...SEMANTIC_COLORS];

function getColorsByFamily(family = "all") {
  const f = String(family || "all");
  return f === "all" ? COLOR_PALETTE.slice() : COLOR_PALETTE.filter((c) => c.family === f);
}

const PALETTE_COLOR_ID_SET = new Set(COLOR_PALETTE.map((x) => x.id));
function hasColorId(id) { return PALETTE_COLOR_ID_SET.has(String(id || "")); }




const ICON_ID_SET = new Set(ICON_LIBRARY.map((x) => x.id));

function resolveCardIcon(rawIcon, fallbackIdx = 0) {
  const id = String(rawIcon || "").trim();
  if (id && ICON_ID_SET.has(id)) return id;
  return ICON_LIBRARY[Math.abs(Number(fallbackIdx) || 0) % ICON_LIBRARY.length].id;
}

/** 解析胶囊颜色 id：非法或缺省时从浅色家族里轮换（跳过纯白/原生/亚麻灰以突出浅彩色） */
function resolveCardColor(rawColor, fallbackIdx = 0) {
  const id = String(rawColor || "").trim();
  if (id && hasColorId(id)) return id;
  const pastelIds = ["sky", "mint", "amber", "violet", "pink", "rose", "orange", "teal", "blue", "sage", "lemon"];
  return pastelIds[Math.abs(Number(fallbackIdx) || 0) % pastelIds.length];
}

function getCardIconEntry(id) {
  return ICON_LIBRARY.find((x) => x.id === id) || ICON_LIBRARY[0];
}

function getCardColorEntry(id) {
  return COLOR_PALETTE.find((x) => x.id === id) || COLOR_PALETTE[0];
}



const RECENT_ICON_STORAGE_KEY = "@oh-summy/ui-essentials:recent-icons";

// 首次使用（无历史记录）时的「最近/常用」兜底集合，保证最近栏不空
const DEFAULT_RECENT_ICON_IDS = [
  "activity", "trending-up", "bar-chart", "pie-chart", "users", "shopping-bag", "wallet",
  "repeat", "rotate-ccw", "shield-check", "zap", "rocket", "sparkles", "star", "target", "search",
];

const VALID_ICON_SET = new Set(ICON_LIBRARY.map((x) => x.id));

function resolveStorage(storage) {
  if (storage) return storage;
  try { return (typeof globalThis !== "undefined" && globalThis.localStorage) ? globalThis.localStorage : null; } catch { return null; }
}

function loadRecentIconIds(storageKey = RECENT_ICON_STORAGE_KEY, storage) {
  const key = String(storageKey || RECENT_ICON_STORAGE_KEY);
  const st = resolveStorage(storage);
  if (st) {
    try {
      const raw = st.getItem(key);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          const clean = [];
          for (const id of arr) {
            if (typeof id === "string" && VALID_ICON_SET.has(id) && !clean.includes(id)) clean.push(id);
          }
          if (clean.length) return clean;
        }
      }
    } catch {}
  }
  return DEFAULT_RECENT_ICON_IDS.slice();
}

function recordRecentIconId(iconId, storageKey = RECENT_ICON_STORAGE_KEY, storage, maxItems = 24) {
  const id = String(iconId || "").trim();
  const prev = loadRecentIconIds(storageKey, storage).filter((x) => x !== id);
  const next = (VALID_ICON_SET.has(id) ? [id, ...prev] : prev).slice(0, Math.max(1, Number(maxItems) || 24));
  const st = resolveStorage(storage);
  if (st) { try { st.setItem(String(storageKey || RECENT_ICON_STORAGE_KEY), JSON.stringify(next)); } catch {} }
  return next;
}

function getRecentIconEntries(storageKey = RECENT_ICON_STORAGE_KEY, limit = 16, storage) {
  const ids = loadRecentIconIds(storageKey, storage).slice(0, Math.max(1, Number(limit) || 16));
  return ids.map((id) => ICON_LIBRARY.find((x) => x.id === id)).filter(Boolean);
}



// @oh-summy/ui-essentials — 浅色系视觉统一 token 尺度（圆角、边框粗细、浅色系边框与线条色）。
// 所有共享组件与接入插件统一引用这套尺度，避免 1px/1.5px/2px 边框与 6/7/8/9/12px 圆角混杂。

const UI_TOKENS = {
  borderWidth: "1px",
  radius: {
    xs: "6px",     // 小色块、小徽章
    sm: "8px",     // 按钮、输入框、图标格、列表选项（默认控件圆角）
    md: "10px",    // 卡片外框、选择面板、托盘容器
    lg: "16px",    // 大弹窗
    pill: "999px", // 胶囊、标签 chip、分类胶囊
  },
  color: {
    borderSoft: "rgba(15,23,42,0.07)",    // 分隔线、卡片/面板浅外框
    borderBase: "rgba(15,23,42,0.12)",    // 按钮、输入框浅灰边框
    borderMuted: "rgba(15,23,42,0.05)",   // 宫格小格未选中浅边框
    surface: "#ffffff",
    bgCanvas: "#f8fafc",
    bgTray: "#f1f5f9",
    textMain: "#1f2328",
    textMuted: "#64748b",
    textSubtle: "#94a3b8",
    brand: "#2563eb",
    brandRing: "rgba(37,99,235,0.14)",
    brandSoftBg: "#eff6ff",               // 浅蓝选中底（浅色系选中态）
    brandSoftBorder: "#bfdbfe",           // 浅蓝选中边框
    brandSoftText: "#1d4ed8",             // 浅蓝选中文字
    dangerText: "#dc2626",
    dangerBg: "#fef2f2",                  // 二次确认浅红底
    dangerBorder: "#fca5a5",              // 二次确认浅红边框
  },
};








// 顶部紧凑分类胶囊标签（短中文名，保证一行排下不拥挤）
const PICKER_TAB_DEFS = [
  { id: "recent", label: "最近", title: "最近使用 / 常用图标" },
  { id: "all", label: "全部", title: "全部 96 款图标" },
  { id: "data-analytics", label: "数据", title: "数据与分析" },
  { id: "commerce", label: "电商", title: "电商交易" },
  { id: "finance", label: "财务", title: "财务支付" },
  { id: "customer", label: "客户", title: "客户会员" },
  { id: "logistics", label: "物流", title: "仓储物流" },
  { id: "risk-quality", label: "风控", title: "质量与风控" },
  { id: "workflow", label: "效率", title: "流程与效率" },
  { id: "general", label: "通用", title: "通用标记" },
];

// 绑定「点击弹层外部空白处自动关闭」行为：不拦截、不阻止冒泡（用户点击的其他按钮/输入框照常响应，也不会折叠底下的卡片）。
// 返回清理函数供 React useEffect cleanup 或手动销毁使用。
function bindPopoverOutsideDismiss(doc, isInsideTarget, onDismiss) {
  if (!doc || typeof doc.addEventListener !== "function") return () => {};
  const handler = (e) => {
    const t = e && e.target;
    if (t && typeof isInsideTarget === "function" && isInsideTarget(t)) return;
    if (typeof onDismiss === "function") onDismiss();
  };
  doc.addEventListener("mousedown", handler);
  return () => { try { doc.removeEventListener("mousedown", handler); } catch {} };
}

// 工厂模式注入 React（兼容 DSH 插件沙箱内 require("react") 或宿主导入 React，打包内联后零外部依赖）
function createIconColorPicker(React) {
  const h = React.createElement;
  function miniSvg(entry, size, color) {
    return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: color, strokeWidth: 1.85, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
      (entry.d || []).map((d, i) => h("path", { key: i, d }))
    );
  }

  // IconColorPanel：可独立嵌入任何弹层/侧栏的图标与配色选择面板（无预览胶囊、无完成按钮、外部点击由外层 bindPopoverOutsideDismiss 控制关闭）
  function IconColorPanel(props) {
    const [tab, setTab] = React.useState("recent");
    const [query, setQuery] = React.useState("");
    const [recentRev, setRecentRev] = React.useState(0);
    const iconId = resolveCardIcon(props.icon, 0);
    const colorId = resolveCardColor(props.color, 0);
    const pal = getCardColorEntry(colorId);
    const accentRing = (colorId === "native" || colorId === "white") ? "#2563eb" : pal.accent;
    const selIconBg = (colorId === "white" || colorId === "native") ? "#eff6ff" : pal.bg;
    const selIconAccent = (colorId === "white" || colorId === "native") ? "#2563eb" : pal.accent;
    const swatches = Array.isArray(props.swatches) && props.swatches.length ? props.swatches : CARD_COLOR_PALETTE;
    const recentLimit = Number(props.recentLimit) || 16;
    const storageKey = props.storageKey || RECENT_ICON_STORAGE_KEY;
    // 默认「实时预览模式」：点图标与点色板都只更新预览，不自动收起面板；只有点外部空白处（或再点触发器）才关闭
    const closeOnSelectIcon = props.closeOnSelectIcon === true;
    const closeOnSelectColor = props.closeOnSelectColor === true;

    const q = String(query || "").trim();
    let list;
    if (q) {
      list = searchIcons(q, "all");
    } else if (tab === "recent") {
      list = getRecentIconEntries(storageKey, recentLimit);
    } else {
      list = searchIcons("", tab);
    }
    void recentRev;

    const pickIcon = (id) => {
      recordRecentIconId(id, storageKey, undefined, 24);
      setRecentRev((n) => n + 1);
      if (typeof props.onChange === "function") props.onChange({ icon: id });
      if (closeOnSelectIcon && typeof props.onClose === "function") props.onClose();
    };
    const pickColor = (id) => {
      if (typeof props.onChange === "function") props.onChange({ color: id });
      if (closeOnSelectColor && typeof props.onClose === "function") props.onClose();
    };

    const swatchRowNode = h("div", { "data-dv-picker-swatch-row": "1", style: { display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: "6px", rowGap: "6px" } },
      h("span", { style: { fontSize: "11px", fontWeight: 600, color: "#64748b", marginRight: "2px", flex: "none" } }, "配色"),
      swatches.map((c) => {
        const selected = c.id === colorId;
        const bgVal = c.id === "native" ? "linear-gradient(135deg, #ffffff 0%, #ffffff 47%, #cbd5e1 50%, #e2e8f0 100%)" : c.bg;
        const bdVal = selected ? "1px solid transparent" : ("1px solid " + (c.id === "native" ? "rgba(100,116,139,0.4)" : (c.id === "white" ? "#cbd5e1" : c.border)));
        return h("button", {
          key: c.id, type: "button", title: c.label, "aria-label": "配色：" + c.label, "data-dv-color-swatch": c.id,
          onClick: () => pickColor(c.id),
          style: { width: "20px", height: "20px", borderRadius: UI_TOKENS.radius.xs, cursor: "pointer", background: bgVal, border: bdVal, boxShadow: selected ? ("0 0 0 1.5px #f8fafc, 0 0 0 3.5px #2563eb") : "none", boxSizing: "border-box", padding: 0, flex: "none" },
        });
      }),
      h("span", { style: { fontSize: "11px", color: "#64748b", marginLeft: "3px", flex: "none" } }, pal.label),
      h("span", { style: { marginLeft: "auto", fontSize: "11px", color: "#94a3b8", flex: "none" } }, closeOnSelectIcon ? "选图标即关闭 · 点外部关闭" : "实时预览 · 点外部空白处关闭")
    );

    const tabsRowNode = h("div", { style: { display: "flex", alignItems: "center", gap: "6px" } },
      h("div", { style: { flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: "4px", overflowX: "auto", padding: "1px 0", flexWrap: "nowrap" } },
        PICKER_TAB_DEFS.map((t) => {
          const active = !q && tab === t.id;
          return h("button", {
            key: t.id, type: "button", title: t.title, "data-dv-icon-tab": t.id, "aria-label": "图标分类：" + t.title,
            onClick: () => { setTab(t.id); setQuery(""); },
            style: { height: "24px", padding: "0 9px", borderRadius: UI_TOKENS.radius.pill, border: UI_TOKENS.borderWidth + " solid " + (active ? UI_TOKENS.color.brandSoftBorder : UI_TOKENS.color.borderSoft), background: active ? UI_TOKENS.color.brandSoftBg : UI_TOKENS.color.surface, color: active ? UI_TOKENS.color.brandSoftText : UI_TOKENS.color.textMuted, fontSize: "11.5px", fontWeight: active ? 600 : 500, cursor: "pointer", whiteSpace: "nowrap", flex: "none", fontFamily: "inherit", boxSizing: "border-box" },
          }, t.label);
        })
      ),
      h("input", {
        value: query,
        onChange: (e) => setQuery(e.target.value),
        placeholder: "搜索图标…",
        "aria-label": "搜索图标",
        style: { width: "122px", flex: "none", height: "25px", padding: "0 8px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, background: "#fff", color: UI_TOKENS.color.textMain, fontSize: "11.5px", fontFamily: "inherit", outline: "none", boxSizing: "border-box" },
      })
    );

    const gridNode = h("div", { "data-dv-picker-icon-grid": "1", style: { maxHeight: "176px", overflowY: "auto", display: "grid", gridTemplateColumns: "repeat(auto-fill, 30px)", gap: "4px", alignContent: "start", padding: "5px", borderRadius: UI_TOKENS.radius.sm, background: "#fff", border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderSoft } },
      list.length ? list.map((ic) => {
        const sel = ic.id === iconId;
        return h("button", {
          key: ic.id, type: "button", title: ic.label, "aria-label": "图标：" + ic.label, "data-dv-icon-pick": ic.id,
          onClick: () => pickIcon(ic.id),
          style: { width: "30px", height: "30px", boxSizing: "border-box", borderRadius: UI_TOKENS.radius.sm, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", padding: 0, background: sel ? selIconBg : "#fff", border: UI_TOKENS.borderWidth + " solid " + (sel ? accentRing : UI_TOKENS.color.borderMuted), boxShadow: sel ? ("0 0 0 2px " + UI_TOKENS.color.brandRing) : "none" },
        }, miniSvg(ic, 16, sel ? selIconAccent : "#475569"));
      }) : h("div", { style: { gridColumn: "1 / -1", fontSize: "12px", color: "#94a3b8", padding: "10px 6px" } }, "没有匹配的图标，换个关键词试试")
    );

    return h("div", { "data-dv-shared-icon-color-panel": "1", style: { display: "flex", flexDirection: "column", gap: "8px" } },
      // 顺序：配色行放在最上面（Logo 宫格之上） -> 分类标签+搜索（紧贴宫格） -> Logo 宫格
      swatchRowNode,
      tabsRowNode,
      gridNode
    );
  }
  return { IconColorPanel, PICKER_TAB_DEFS };
}




// 原地抖动动画 CSS：首次点击删除时触发，搭配二次确认图标/文案提示，无需笨重的模态框
const CONFIRM_DELETE_CSS = [
  "@keyframes dvscConfirmShake{0%,100%{transform:translateX(0)}18%{transform:translateX(-3px)}36%{transform:translateX(3px)}54%{transform:translateX(-2px)}72%{transform:translateX(2px)}}",
  ".dvsc-shake-run{animation:dvscConfirmShake .36s ease-in-out}"
].join(String.fromCharCode(10));

// 通用二次确认删除/关闭按钮工厂：
// 第一次点击 -> 原地抖动 + 变成浅红确认态（问号或自定义确认文案），超时（默认 3s）自动复原或点击外部自动取消确认；
// 第二次点击 -> 才真正执行 onConfirm。
// 资源安全：所有 setTimeout 定时器与外部点击 mousedown 监听都在组件卸载或状态变化时严格清理，零内存/监听器泄漏。
function createConfirmDeleteButton(React) {
  const h = React.createElement;
  function ConfirmDeleteButton(props) {
    const [confirming, setConfirming] = React.useState(false);
    const [shakeSeq, setShakeSeq] = React.useState(0);
    const timerRef = React.useRef(null);
    const btnRef = React.useRef(null);

    const clearTimer = () => { if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; } };
    const timeoutMs = Number(props.timeoutMs) > 0 ? Number(props.timeoutMs) : 3000;

    // 组件卸载时清理定时器，防内存泄漏
    React.useEffect(() => { return () => { clearTimer(); }; }, []);

    // 确认态下点击按钮外部自动取消确认（复原为普通删除图标，不执行删除）
    React.useEffect(() => {
      if (!confirming || typeof document === "undefined") return undefined;
      return bindPopoverOutsideDismiss(document, (target) => Boolean(btnRef.current && btnRef.current.contains(target)), () => {
        clearTimer();
        setConfirming(false);
      });
    }, [confirming]);

    const size = Number(props.size) > 0 ? Number(props.size) : 28;
    const compact = props.compact === true;
    const radius = props.radius || UI_TOKENS.radius.sm;
    const tc = UI_TOKENS.color;

    const handleClick = (e) => {
      if (e && typeof e.stopPropagation === "function") e.stopPropagation();
      if (!confirming) {
        clearTimer();
        setConfirming(true);
        setShakeSeq((n) => n + 1);
        timerRef.current = setTimeout(() => { timerRef.current = null; setConfirming(false); }, timeoutMs);
        return;
      }
      clearTimer();
      setConfirming(false);
      if (typeof props.onConfirm === "function") props.onConfirm(e);
    };

    const baseIdle = Object.assign({
      height: size + "px",
      minWidth: size + "px",
      width: compact ? size + "px" : (props.fixedWidth ? size + "px" : "auto"),
      padding: compact || props.fixedWidth ? "0" : "0 7px",
      borderRadius: radius,
      border: UI_TOKENS.borderWidth + " solid " + tc.borderBase,
      background: UI_TOKENS.color.surface,
      color: tc.dangerText,
      cursor: "pointer",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      gap: "3px",
      fontSize: "11.5px",
      fontWeight: 600,
      lineHeight: 1,
      fontFamily: "inherit",
      boxSizing: "border-box",
      flex: "none",
      transition: "background-color .14s ease,border-color .14s ease,color .14s ease",
    }, props.idleStyle || {});

    const activeStyle = {
      background: tc.dangerBg,
      border: UI_TOKENS.borderWidth + " solid " + tc.dangerBorder,
      color: tc.dangerText,
      boxShadow: "0 0 0 2px rgba(220,38,38,0.08)",
    };

    const passThrough = props.buttonProps || {};
    const defaultTrash = h("svg", { width: compact ? 11 : 13, height: compact ? 11 : 13, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.85, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
      h("path", { d: "M3 6h18" }),
      h("path", { d: "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" }),
      h("path", { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" }),
      h("path", { d: "M10 11v6M14 11v6" })
    );

    return h("button", Object.assign({
      type: "button",
      ref: btnRef,
      title: confirming ? (props.confirmTitle || "再次点击确认，点空白处取消") : (props.title || props.label || "删除"),
      "aria-label": confirming ? "确认执行" + (props.label || "删除") : (props.label || "删除"),
      "data-confirm-state": confirming ? "confirming" : "idle",
      onClick: handleClick,
      style: Object.assign({}, baseIdle, confirming ? activeStyle : {}),
    }, passThrough),
      h("span", {
        key: confirming ? ("shake_" + shakeSeq) : "idle",
        className: confirming ? "dvsc-shake-run" : undefined,
        style: { display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "3px", pointerEvents: "none" },
      },
        confirming
          ? (props.confirmContent || (compact ? "?" : "确认?"))
          : (props.icon || defaultTrash)
      )
    );
  }
  return { ConfirmDeleteButton, CONFIRM_DELETE_CSS };
}


// 新建会话「数说快捷数据卡片」纯逻辑（无 DOM / 无宿主依赖）——独立单测，构建时内联进 lib/client.js。

const MAX_STARTER_CARDS = 12;

const DEFAULT_STARTER_CARDS = [
  { id: "preset-overview", title: "数据源概况体检", icon: "activity", color: "sky", prompt: "请对引用的数据源做一次整体概况体检：说明有哪些核心表、每张表大致数据规模与时间范围、业务上能回答什么问题，并给出整体观察结论。", items: [{ sourceId: "builtin-ecommerce", label: "示例 · 电商零售全链路" }] },
  { id: "preset-gmv-trend", title: "成交趋势与环比", icon: "trending-up", color: "mint", prompt: "请分析该数据源近 6 个月的成交额与订单量趋势，计算最近完整月份对比上一完整月份的环比变化，并说明主要变化点。", items: [{ sourceId: "builtin-ecommerce", tableId: "orders", label: "orders" }] },
  { id: "preset-channel", title: "渠道业绩拆解", icon: "bar-chart", color: "amber", prompt: "请按渠道拆解有效成交额与订单量，找出贡献最高的 Top 3 渠道与下滑最明显的渠道，简要分析结构占比变化。", items: [{ sourceId: "builtin-ecommerce", tableId: "orders", label: "orders" }] },
  { id: "preset-customer-tier", title: "客户分层盘点", icon: "users", color: "violet", prompt: "请按会员等级与城市层级分析客户分布与贡献，识别高价值客户群体特征，并给出分层运营建议。", items: [{ sourceId: "builtin-ecommerce", tableId: "customers", label: "customers" }] },
  { id: "preset-repurchase", title: "复购与会员洞察", icon: "repeat", color: "pink", prompt: "请结合订单表和客户表分析整体复购表现与不同会员等级的复购差异，找出复购提升的切入点。", items: [{ sourceId: "builtin-ecommerce", tableId: "orders", label: "orders" }, { sourceId: "builtin-ecommerce", tableId: "customers", label: "customers" }] },
  { id: "preset-refund-risk", title: "退款原因与风险", icon: "rotate-ccw", color: "rose", prompt: "请分析退款原因分布、金额退款率与主要退款集中点，找出需要优先改进的 3 个业务问题。", items: [{ sourceId: "builtin-ecommerce", tableId: "refunds", label: "refunds" }] },
];

const DEFAULT_CARD_SUMMARIES = {
  "preset-overview": "看核心表、数据范围与整体质量",
  "preset-gmv-trend": "近 6 个月走势与完整月环比",
  "preset-channel": "渠道贡献排行与结构变化",
  "preset-customer-tier": "会员分布与高价值客群特征",
  "preset-repurchase": "整体复购与会员等级差异",
  "preset-refund-risk": "退款原因排行与金额退款率",
};

/** 卡片一句话短摘要：预置卡给精炼完整短句；自定义提示词最多 34 字并去掉句尾标点再省略，绝不出现「，…」半截话 */
function formatCardSummary(card) {
  const c = card || {};
  const prompt = String(c.prompt || "").replace(/\s+/g, " ").trim();
  const preset = DEFAULT_STARTER_CARDS.find((p) => p.id === c.id);
  if (preset && prompt === preset.prompt) return DEFAULT_CARD_SUMMARIES[preset.id] || preset.title;
  if (prompt.length <= 34) return prompt || String(c.title || "自定义分析");
  const cut = prompt.slice(0, 34).replace(/[，、：；,;:.·\s]+$/, "");
  return (cut || prompt.slice(0, 32)) + "…";
}

function resolveMaxPerRow(containerWidth) {
  // 注意：DSH 会话内容列本身居中限宽约 800px（1440 窗口下约 806px），因此以卡片可读最小宽度定断点而非窗口宽度：
  // 容器 >=640px 时每行最多 4 张（每张约 150~195px，宽屏笔记本与显示器均可一行 4 个）；
  // 480~639px（窄分屏）每行最多 3 张；<480px（超窄窗口/手机）每行最多 2 张。
  const w = Number(containerWidth) || 1200;
  if (w < 480) return 2;
  if (w < 640) return 3;
  return 4;
}

/**
 * 自适应均衡分行（用户定稿规则）：
 * 宽屏每行最多 4 张、最多 3 行；按行数最少优先并均衡分配到各行（首行略多）。
 * 自然产出：3→[3]、4→[4]、6→[3,3]、8→[4,4]、9→[3,3,3]、10→[4,3,3]、12→[4,4,4]。
 */
function layoutStarterRowSizes(count, maxPerRow = 4) {
  const n = Math.max(0, Math.min(MAX_STARTER_CARDS, Math.floor(Number(count) || 0)));
  if (n <= 0) return [];
  const m = Math.max(1, Math.min(4, Math.floor(Number(maxPerRow) || 4)));
  const rows = Math.ceil(n / m);
  const base = Math.floor(n / rows);
  const rem = n % rows;
  const out = [];
  for (let i = 0; i < rows; i++) out.push(base + (i < rem ? 1 : 0));
  return out;
}

function sliceCardsIntoRows(cards, maxPerRow = 4) {
  const list = Array.isArray(cards) ? cards.slice(0, MAX_STARTER_CARDS) : [];
  const sizes = layoutStarterRowSizes(list.length, maxPerRow);
  const rows = [];
  let pos = 0;
  for (const sz of sizes) { rows.push(list.slice(pos, pos + sz)); pos += sz; }
  return rows;
}

function makeCardId(rawId, idx, title) {
  const s = String(rawId || "").trim();
  if (s) return s.slice(0, 80);
  const base = String(title || "card").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30);
  return "c_" + (base || "item") + "_" + idx;
}

/**
 * 归一化卡片配置：
 * 入参为空字符串/undefined/null → 返回 null（调用方使用默认预置卡片）；
 * 入参为数组（含显式空数组 []）或 JSON 数组字符串 → 返回清洗后的卡片数组（最多 12 张）。
 */
function normalizeStarterCards(raw) {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) return null;
  let arr = raw;
  if (typeof raw === "string") {
    try { arr = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const item of arr.slice(0, MAX_STARTER_CARDS * 2)) {
    if (!item || typeof item !== "object") continue;
    const title = String(item.title || "").trim().slice(0, 60);
    const prompt = String(item.prompt || item.text || "").trim().slice(0, 4000);
    if (!title && !prompt) continue;
    const rawItems = Array.isArray(item.items) ? item.items : (Array.isArray(item.tables) ? item.tables : []);
    const seen = new Set();
    const items = [];
    for (const it of rawItems) {
      if (!it || typeof it !== "object") continue;
      const sourceId = String(it.sourceId || "").trim();
      if (!sourceId) continue;
      const tableId = it.tableId !== undefined && String(it.tableId).trim() !== "" ? String(it.tableId).trim() : undefined;
      const key = sourceId + "::" + (tableId || "");
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(Object.assign({ sourceId }, tableId ? { tableId } : {}, { label: String(it.label || tableId || sourceId).slice(0, 80) }));
      if (items.length >= 20) break;
    }
    const presetDef = DEFAULT_STARTER_CARDS.find((p) => p.id === item.id);
    const idx = out.length;
    const icon = resolveCardIcon(item.icon || (presetDef && presetDef.icon), idx);
    const color = resolveCardColor(item.color || (presetDef && presetDef.color), idx);
    out.push({ id: makeCardId(item.id, out.length, title || prompt.slice(0, 16)), title: title || prompt.slice(0, 18) || "未命名卡片", prompt, items, icon, color });
    if (out.length >= MAX_STARTER_CARDS) break;
  }
  return out;
}

function escapeAttr(s) {
  return String(s || "").split("&").join("&amp;").split("<").join("&lt;").split(">").join("&gt;").split(String.fromCharCode(34)).join("&quot;");
}

/** 构造卡片引用标签字符串：自动过滤当前已不存在的源（传入 validSourceIds 时） */
function buildCardRefTags(items, validSourceIds) {
  const validSet = validSourceIds ? new Set(validSourceIds.map(String)) : null;
  const seen = new Set();
  const tags = [];
  for (const it of items || []) {
    if (!it || !it.sourceId) continue;
    if (validSet && !validSet.has(String(it.sourceId))) continue;
    const key = String(it.sourceId) + "::" + (it.tableId ? String(it.tableId) : "");
    if (seen.has(key)) continue;
    seen.add(key);
    const q = String.fromCharCode(34);
    const tag = "<data_source sourceId=" + q + escapeAttr(it.sourceId) + q + (it.tableId ? " tableId=" + q + escapeAttr(it.tableId) + q : "") + " label=" + q + escapeAttr(it.label || it.tableId || it.sourceId) + q + " />";
    tags.push(tag);
  }
  return tags;
}

/** 拼出完整可发送给 DSH 的提示词文本（兜底路径：「数据表引用：<data_source .../>」格式） */
function buildCardPromptText(card, validSourceIds) {
  const text = String((card && card.prompt) || "").trim();
  const tags = buildCardRefTags((card && card.items) || [], validSourceIds);
  if (!tags.length) return text;
  return (text ? text + "\n\n" : "") + "数据表引用：" + tags.join(" ");
}

/**
 * 构造 DSH 原生草稿输入（DraftInput）：上面一行是与手动输入 @ 完全一致的 ReferenceChipNode 胶囊
 * （source="dataVoice"、ref="src:<id>" 或 "tbl:<sid>:<tid>"），换行后在下方放预制提示词正文供用户直接修改。
 * 底层通过 inputActions.setDraft(draftInput) -> restoreDraft 还原为原生 Lexical 胶囊节点，绝不显示裸 XML。
 */
function buildCardDraftInput(card, options) {
  const opt = options || {};
  const validSet = Array.isArray(opt.validSourceIds) ? new Set(opt.validSourceIds.map(String)) : null;
  const sourceNames = opt.sourceNames || {};
  const prompt = String((card && card.prompt) || "").trim();
  const rawItems = (card && Array.isArray(card.items)) ? card.items : [];
  const seen = new Set();
  const picked = [];
  for (const it of rawItems) {
    if (!it || !it.sourceId) continue;
    const sid = String(it.sourceId).trim();
    if (!sid || (validSet && !validSet.has(sid))) continue;
    const tid = it.tableId !== undefined && String(it.tableId).trim() !== "" ? String(it.tableId).trim() : "";
    const key = sid + "::" + tid;
    if (seen.has(key)) continue;
    seen.add(key);
    if (tid) {
      picked.push({ source: "dataVoice", ref: "tbl:" + sid + ":" + tid, label: sid + "." + tid, appearance: "file", clipboardText: "@" + sid + "." + tid });
    } else {
      const sname = sourceNames[sid] || String(it.label || sid);
      picked.push({ source: "dataVoice", ref: "src:" + sid, label: String(sname).replace(/（整个数据源）$/, ""), appearance: "folder", clipboardText: "@" + sid });
    }
    if (picked.length >= 20) break;
  }
  if (picked.length === 0) return { text: prompt, references: [] };
  let text = "";
  const references = [];
  for (let i = 0; i < picked.length; i++) {
    if (i > 0) text += " ";
    const offset = text.length;
    text += " ";
    const item = picked[i];
    references.push({
      source: item.source, ref: item.ref, offset, length: 1,
      label: item.label, appearance: item.appearance, clipboardText: item.clipboardText,
    });
  }
  if (prompt) text += "\n\n" + prompt;
  return { text, references };
}



// 面板写通道：configForms get(ENTRY) → SettingsFormModel → edit+save（connect-lark 设置页同型）
function createSourcesWriter(ctx) {
  // 写通道 v2：ctx.remote.settings.update（官方 remote，无 configForms writable 栅栏）。
  // settings.update(ns, patch, expectedRevision) 把 patch 合并进 data-voice 的用户配置节。
  const getSettings = () => {
    try {
      const s = typeof ctx.get === "function" ? ctx.get("remote.settings") : (ctx.remote && ctx.remote.settings);
      return s && typeof s.update === "function" ? s : null;
    } catch { return null; }
  };
  const settings = getSettings();
  if (!settings) return null;
  let lastNotifyNeedAt = 0;
  // 单调递增 nonce：避免同毫秒两次操作生成相同 nonce 被后端判为未变化而丢弃
  let lastNonce = 0;
  const nextNonce = () => { lastNonce = Math.max(Date.now(), lastNonce + 1); return lastNonce; };
  const mustOk = (res, fallbackMsg) => { if (res && res.ok === false) throw new Error((res.error && res.error.message) || fallbackMsg); return res; };
  return {
    async notifyNeed() {
      const now = Date.now();
      if (now - lastNotifyNeedAt < 25000) return;
      lastNotifyNeedAt = now;
      lastNonce = Math.max(lastNonce + 1, now);
      try { await settings.update("data-voice", { uiNeedNonce: lastNonce }, undefined); } catch { }
    },
    async saveTagPresets(arr) {
      const clean = Array.from(new Set((Array.isArray(arr) ? arr : []).map((x) => String(x).trim()).filter(Boolean).map((x) => x.slice(0, 20)))).slice(0, 60);
      const res = await settings.update("data-voice", { tagPresets: JSON.stringify(clean) }, undefined);
      if (res && res.ok === false) throw new Error((res.error && res.error.message) || "保存预设标签失败");
      return clean;
    },
    async sourceConfigAction(payload) {
      const nonce = nextNonce();
      const res = await settings.update("data-voice", { sourceConfigAction: JSON.stringify(payload || {}), sourceConfigNonce: nonce }, undefined);
      if (res && res.ok === false) throw new Error((res.error && res.error.message) || "源配置保存失败");
      return nonce;
    },
    async scan() {
      mustOk(await settings.update("data-voice", { scanNonce: nextNonce() }, undefined), "扫描请求发送失败");
    },
    async saveQueryTemplate(jsonStr) {
      const res = await settings.update("data-voice", { queryTemplate: String(jsonStr || "") }, undefined);
      if (res && res.ok === false) throw new Error((res.error && res.error.message) || "保存提问模板配置失败");
      return res;
    },
    async saveStarterCardsEnabled(v) {
      mustOk(await settings.update("data-voice", { starterCardsEnabled: Boolean(v) }, undefined), "保存快捷卡片开关失败");
    },
    async saveStarterConfig(cards, enabled) {
      const arr = (Array.isArray(cards) ? cards : []).slice(0, 12);
      mustOk(await settings.update("data-voice", { starterCards: JSON.stringify(arr), starterCardsEnabled: enabled !== false }, undefined), "保存快捷卡片配置失败");
    },
    async saveSkillAutoSync(v) {
      mustOk(await settings.update("data-voice", { skillAutoSync: Boolean(v) }, undefined), "保存 Skill 自动同步开关失败");
    },
    async skillAction(payload) {
      mustOk(await settings.update("data-voice", { skillAction: JSON.stringify(payload || {}), skillNonce: nextNonce() }, undefined), "Skill 操作指令发送失败");
    },
    async profileAction(payload) {
      mustOk(await settings.update("data-voice", { profileAction: JSON.stringify(payload), profileNonce: nextNonce() }, undefined), "档案操作指令发送失败");
    },
    async probeTest(sourceId) {
      mustOk(await settings.update("data-voice", { probeSourceId: sourceId, probeTableKey: "probe-test", probeNonce: nextNonce() }, undefined), "测试连接指令发送失败");
    },
    async refreshTable(sourceId, tableId) {
      mustOk(await settings.update("data-voice", { probeSourceId: sourceId, probeTableKey: sourceId + "||" + tableId, probeNonce: nextNonce() }, undefined), "刷新表指令发送失败");
    },
    async fsAction(action, param, nonceOverride) {
      const nonce = nonceOverride || nextNonce();
      const patch = { fsAction: action, fsParam: param || '', fsNonce: nonce };
      mustOk(await settings.update('data-voice', patch, undefined), "文件操作指令发送失败");
      return nonce;
    },
    async credAction(payload) {
      const nonce = nextNonce();
      const res = await settings.update("data-voice", { credAction: JSON.stringify(payload || {}), credNonce: nonce }, undefined);
      if (res && res.ok === false) throw new Error((res.error && res.error.message) || "凭据设置请求失败");
      return nonce;
    },
    async previewCandidate(kind, params, tableId) {
      const spec = { kind, params };
      if (tableId) spec.tableId = String(tableId);
      const res = await settings.update("data-voice", { previewCandidate: JSON.stringify(spec), previewNonce: nextNonce() }, undefined);
      if (res && res.ok === false) throw new Error((res.error && res.error.message) || "preview settings.update 失败");
    },
    async resolveLink(url) {
      const nonce = nextNonce();
      mustOk(await settings.update("data-voice", { resolveUrl: url, resolveNonce: nonce }, undefined), "链接识别请求发送失败");
      return nonce;
    },
  };
}

function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

// 轻量目录浏览弹窗：调宿主 remote.directoryPicker.list（复用 DSH 本身的能力，不自造文件树 API）
// 轻巧线条图标（stroke SVG，贴合浅色/深色主题）
function dvKindIcon(kind, size) {
  const props = { width: size || 16, height: size || 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' };
  if (kind === 'local') return React.createElement('svg', props, React.createElement('path', { d: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z' }));
  if (kind === 'sqlite' || kind === 'pg') return React.createElement('svg', props,
    React.createElement('ellipse', { cx: 12, cy: 5.5, rx: 7.5, ry: 2.8 }),
    React.createElement('path', { d: 'M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13' }),
    React.createElement('path', { d: 'M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8' }));
  if (kind === 'demo') return React.createElement('svg', props, React.createElement('path', { d: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z' }));
  return React.createElement('svg', props, React.createElement('rect', { x: 3.5, y: 4, width: 17, height: 16, rx: 2.5 }), React.createElement('path', { d: 'M3.5 9.5h17M9.5 4v16' }));
}

function dvKindTint(kind) {
  if (kind === 'local') return { background: 'rgba(59,130,246,0.10)', color: '#3b82f6' };
  if (kind === 'sqlite') return { background: 'rgba(16,185,129,0.12)', color: '#10b981' };
  if (kind === 'pg') return { background: 'rgba(139,92,246,0.12)', color: '#8b5cf6' };
  if (kind === 'mysql') return { background: 'rgba(14,165,233,0.12)', color: '#0284c7' };
  if (kind === 'clickhouse') return { background: 'rgba(234,179,8,0.14)', color: '#a16207' };
  if (kind === 'demo') return { background: 'rgba(245,158,11,0.14)', color: '#d97706' };
  if (kind === 'lark-base' || kind === 'lark-sheet') return { background: 'rgba(14,165,233,0.12)', color: '#0284c7' };
  if (kind === 'gws-sheet') return { background: 'rgba(34,197,94,0.12)', color: '#16a34a' };
  return { background: 'rgba(100,116,139,0.12)', color: '#64748b' };
}

function BqSelect(props) {
  const [open, setOpen] = React.useState(false);
  const [kw, setKw] = React.useState("");
  const ref = React.useRef(null);
  const opts = Array.isArray(props.options) ? props.options : [];
  const val = String(props.value || "");
  React.useEffect(() => {
    if (!open) return undefined;
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) { setOpen(false); if (kw.trim() && props.onChange) props.onChange(kw.trim()); setKw(""); } };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open, kw]);
  const hit = opts.find((o) => String(o.value) === val);
  const disp = hit ? hit.label : (val || "");
  const list = kw.trim() ? opts.filter((o) => String(o.label + " " + o.value).toLowerCase().includes(kw.trim().toLowerCase())) : opts;
  return React.createElement("div", { ref, style: { position: "relative", width: "100%", marginBottom: props.mb || "8px" } },
    React.createElement("div", { style: { position: "relative", display: "flex", alignItems: "center" } },
      React.createElement("input", {
        className: "dv-in",
        value: open ? kw : disp,
        placeholder: open ? (disp || props.placeholder || "请选择或输入…") : (props.placeholder || "请选择或输入…"),
        style: { fontSize: "12px", height: "33px", paddingRight: "28px", boxSizing: "border-box" },
        onFocus: () => { setKw(""); setOpen(true); },
        onClick: () => { if (!open) { setKw(""); setOpen(true); } },
        onChange: (e) => { const v = e.target.value; setKw(v); if (props.onType) props.onType(v); },
        onKeyDown: (e) => { if (e.key === "Enter") { e.preventDefault(); const v = kw.trim(); if (v) props.onChange(v); setOpen(false); setKw(""); } },
      }),
      React.createElement("button", {
        type: "button", title: "展开下拉列表",
        onMouseDown: (e) => e.preventDefault(),
        onClick: (e) => { e.stopPropagation(); setKw(""); setOpen((o) => !o); },
        style: { position: "absolute", right: "4px", top: "4px", width: "25px", height: "25px", border: 0, background: "transparent", color: "var(--dsw-alias-label-tertiary, #64748b)", fontSize: "12px", cursor: "pointer", borderRadius: "5px" },
      }, open ? "▴" : "▾"),
    ),
    open ? React.createElement("div", { style: { position: "absolute", top: "36px", left: 0, right: 0, maxHeight: "220px", overflowY: "auto", background: "var(--dsw-alias-bg-base, #fff)", border: "1px solid rgba(15,23,42,0.14)", borderRadius: "10px", boxShadow: "0 10px 28px rgba(15,23,42,0.16)", zIndex: 300, padding: "4px" } },
      list.length ? list.slice(0, 200).map((o) => React.createElement("div", {
        key: String(o.value),
        onMouseDown: (e) => e.preventDefault(),
        onClick: () => { props.onChange(o.value); setOpen(false); setKw(""); },
        className: "dv-bq-opt" + (String(o.value) === val ? " dv-bq-opt-on" : ""),
        style: { padding: "7px 10px", borderRadius: "7px", fontSize: "12px", cursor: "pointer", color: "var(--dsw-alias-label-primary, #0f172a)", lineHeight: 1.4, wordBreak: "break-all" },
      }, o.label)) : React.createElement("div", { style: { padding: "10px", fontSize: "12px", color: "var(--dsw-alias-label-tertiary)" } }, props.emptyHint || "暂无匹配项，可直接输入"),
    ) : null,
  );
}

function dpKindStyle(kind) {
  const map = {
    "业务规则": { bg: "#eff6ff", fg: "#1d4ed8", bd: "#dbeafe" },
    "计算公式": { bg: "#f5f3ff", fg: "#6d28d9", bd: "#ede9fe" },
    "枚举场景": { bg: "#ecfeff", fg: "#0e7490", bd: "#cffafe" },
    "反问规则": { bg: "#fffbeb", fg: "#b45309", bd: "#fef3c7" },
    "连表规则": { bg: "#f0fdf4", fg: "#15803d", bd: "#dcfce7" },
    "示例 SQL": { bg: "#f1f5f9", fg: "#334155", bd: "#e2e8f0" },
  };
  if (map[kind]) return map[kind];
  const extra = [
    { bg: "#fdf4ff", fg: "#a21caf", bd: "#fae8ff" },
    { bg: "#eef2ff", fg: "#4338ca", bd: "#e0e7ff" },
    { bg: "#f0fdfa", fg: "#0f766e", bd: "#ccfbf1" },
  ];
  let hcode = 0;
  const s = String(kind || "");
  for (let i = 0; i < s.length; i++) hcode = (hcode * 31 + s.charCodeAt(i)) >>> 0;
  return extra[hcode % extra.length];
}

function dpKindTag(kind) {
  const ks = String(kind || "业务规则");
  const c = dpKindStyle(ks);
  return React.createElement("span", { style: { display: "inline-flex", alignItems: "center", height: "22px", padding: "0 8px", borderRadius: "6px", fontSize: "11.5px", fontWeight: 500, background: c.bg, color: c.fg, border: "1px solid " + c.bd, flexShrink: 0, whiteSpace: "nowrap" } }, ks);
}

function dpSparkleIcon(size) {
  return React.createElement("svg", { width: size || 16, height: size || 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
    React.createElement("path", { d: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z" }),
    React.createElement("path", { d: "M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z" }));
}

function proposalTargetText(p) {
  if (!p) return "";
  const k = p.kind || (p.bucket ? ({ ask_users: "反问规则", business_rules: "业务规则", metrics: "计算公式", enum_scenarios: "枚举场景", join_rules: "连表规则", example_sql: "示例 SQL" }[p.bucket] || p.bucket) : "业务规则");
  if (p.action === "update_overview") return "生效位置：更新上方「概述」（保存后即对找表判断生效）";
  if (p.action === "update_rule") return "生效位置：更新已有规则 #" + p.target_id + "（保留原编号不变）";
  return "生效位置：追加为一条正式规则 · 类型「" + k + "」（批准后分配正式编号）";
}

const PRESET_KIND_LIST = ["业务规则", "计算公式", "枚举场景", "反问规则", "连表规则", "示例 SQL"];

function KindSelect(props) {
  const h = React.createElement;
  const [open, setOpen] = React.useState(false);
  const [customMode, setCustomMode] = React.useState(false);
  const isCustom = props.value && !PRESET_KIND_LIST.includes(props.value);
  return h("div", { style: { position: "relative", width: "100%", boxSizing: "border-box" } },
    props.label ? h("span", { style: { fontSize: "12px", fontWeight: 500, color: "var(--dsw-alias-label-secondary, #475569)", marginBottom: "5px", display: "block" } }, props.label) : null,
    (customMode || isCustom)
      ? h("div", { style: { display: "flex", gap: "6px" } },
          h("input", {
            autoFocus: customMode, value: props.value, placeholder: "输入自定义类型，如 A 规则",
            style: { flex: 1, minWidth: 0, boxSizing: "border-box", border: "1px solid rgba(15,23,42,0.14)", borderRadius: "8px", padding: "6px 10px", fontSize: "12.5px", background: "#fff", outline: "none", height: "32px" },
            onChange: (e) => props.onChange(e.target.value),
            onKeyDown: (e) => { if (e.key === "Enter") { e.preventDefault(); setCustomMode(false); } },
          }),
          h("button", { type: "button", title: "从预设类型选择", style: { width: "32px", flexShrink: 0, border: "1px solid rgba(15,23,42,0.14)", borderRadius: "8px", background: "#fff", cursor: "pointer", color: "#475569", fontSize: "12px" }, onClick: () => { setCustomMode(false); setOpen(!open); } }, "▾"),
        )
      : h("button", {
          type: "button", className: "dv-kind-select-btn",
          style: { width: "100%", height: "32px", padding: "0 10px", display: "flex", alignItems: "center", justifyContent: "space-between", border: "1px solid " + (open ? "rgba(59,130,246,0.6)" : "rgba(15,23,42,0.14)"), borderRadius: "8px", background: "#fff", fontSize: "12.5px", color: "var(--dsw-alias-label-primary, #0f172a)", cursor: "pointer" },
          onClick: () => setOpen(!open),
        },
          h("span", null, props.value || "业务规则"),
          h("svg", { width: "12", height: "12", viewBox: "0 0 24 24", fill: "none", stroke: "#64748b", strokeWidth: "2.2", strokeLinecap: "round", strokeLinejoin: "round", style: { transform: open ? "rotate(180deg)" : "none" } }, h("path", { d: "M6 9l6 6 6-6" })),
        ),
    open ? [
      h("div", { key: "mask", style: { position: "fixed", inset: 0, zIndex: 9998, background: "transparent" }, onClick: () => setOpen(false) }),
      h("div", { key: "menu", style: { position: "absolute", top: "calc(100% + 5px)", left: 0, right: 0, width: "100%", minWidth: 0, maxWidth: "100%", boxSizing: "border-box", zIndex: 9999, background: "#fff", border: "1px solid rgba(15,23,42,0.1)", borderRadius: "10px", boxShadow: "0 10px 28px rgba(15,23,42,0.15)", padding: "5px", maxHeight: "225px", overflowY: "auto", overflowX: "hidden" } },
        PRESET_KIND_LIST.map((k) => {
          const active = props.value === k;
          return h("button", { type: "button", key: k, className: "dv-kind-opt", style: { width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 9px", border: 0, borderRadius: "6px", background: active ? "#eff6ff" : "#fff", color: active ? "#2563eb" : "#1e293b", fontSize: "12px", fontWeight: active ? 500 : 400, cursor: "pointer", textAlign: "left" }, onClick: (e) => { e.stopPropagation(); props.onChange(k); setCustomMode(false); setOpen(false); } },
            h("span", null, k), active ? h("span", null, "✓") : null);
        }),
        h("div", { key: "sep", style: { height: "1px", background: "rgba(15,23,42,0.08)", margin: "4px 3px" } }),
        h("button", { type: "button", className: "dv-kind-opt", style: { width: "100%", padding: "6px 9px", border: 0, borderRadius: "6px", background: "#fff", color: "#475569", fontSize: "12px", cursor: "pointer", textAlign: "left" }, onClick: (e) => { e.stopPropagation(); setCustomMode(true); setOpen(false); } }, "+ 自定义类型…"),
      ),
    ] : null,
  );
}

function ConfirmDeleteBtn(props) {
  const h = React.createElement;
  const [open, setOpen] = React.useState(false);
  return h("span", { style: { position: "relative", display: "inline-flex" } },
    h("button", {
      type: "button", onClick: (e) => { e.stopPropagation(); setOpen(!open); },
      style: { border: "1px solid transparent", borderRadius: "6px", background: open ? "rgba(239,68,68,0.08)" : "transparent", color: open ? "#dc2626" : "#94a3b8", fontSize: "11.5px", padding: "2px 7px", cursor: "pointer", lineHeight: 1.4 },
    }, props.label || "删除"),
    open ? [
      h("div", { key: "m", style: { position: "fixed", inset: 0, zIndex: 9998 }, onClick: (e) => { e.stopPropagation(); setOpen(false); } }),
      h("div", {
        key: "c",
        style: { position: "absolute", right: 0, top: "calc(100% + 6px)", width: "212px", zIndex: 9999, background: "#fff", border: "1px solid rgba(15,23,42,0.1)", borderRadius: "10px", boxShadow: "0 10px 28px rgba(15,23,42,0.16)", padding: "11px 12px", textAlign: "left" },
        onClick: (e) => e.stopPropagation(),
      },
        h("div", { style: { fontSize: "12px", fontWeight: 500, color: "#1e293b", lineHeight: 1.45 } }, props.title || "确认删除这条规则？"),
        h("div", { style: { fontSize: "11px", color: "#94a3b8", marginTop: "3px" } }, props.sub || "删除后将从档案中移除（其他规则编号不变）"),
        h("div", { style: { display: "flex", justifyContent: "flex-end", gap: "6px", marginTop: "10px" } },
          h("button", { type: "button", style: { height: "24px", padding: "0 10px", borderRadius: "6px", border: "1px solid #e2e8f0", background: "#fff", color: "#475569", fontSize: "11.5px", cursor: "pointer" }, onClick: () => setOpen(false) }, "取消"),
          h("button", { type: "button", style: { height: "24px", padding: "0 10px", borderRadius: "6px", border: 0, background: "#ef4444", color: "#fff", fontSize: "11.5px", fontWeight: 500, cursor: "pointer" }, onClick: () => { setOpen(false); props.onConfirm(); } }, props.confirmLabel || "确认删除"),
        ),
      ),
    ] : null,
  );
}

const DEFAULT_QTEMPLATE = {
  fields: [
    { key: "背景", label: "背景" },
    { key: "目标", label: "目标" },
    { key: "要求", label: "要求" },
    { key: "输出", label: "输出" },
  ],
  templates: [
    {
      name: "数据概况与质量",
      values: {
        "背景": "{source} 中的 {table} 表。",
        "目标": "全面了解这张表的数据概况、核心指标分布与数据质量。",
        "要求": "先读取这张表的数据档案规则并严格按口径执行；检查重复记录、空值和异常值；列出 3 个值得关注的业务发现。",
        "输出": "Markdown 表格 + 简要结论",
      },
    },
    {
      name: "指标维度拆解",
      values: {
        "背景": "基于 {table} 表做业务经营分析。",
        "目标": "按主要维度拆解核心指标表现，找出差异点和驱动因素。",
        "要求": "严格遵守数据档案中的计算公式、过滤条件与连表规则；指标口径不明确时先向我确认。",
        "输出": "Markdown 表格 + 要点总结",
      },
    },
    {
      name: "异常口径核查",
      values: {
        "背景": "分析 {table} 表前先做数据口径核查。",
        "目标": "排查数据异常、口径歧义与潜在统计陷阱。",
        "要求": "结合数据档案中的反问规则与业务规则，列出必须先确认的口径问题并先向我提问，确认后再计算。",
        "输出": "",
      },
    },
  ],
};

function resolveQueryTemplate(raw) {
  const def = JSON.parse(JSON.stringify(DEFAULT_QTEMPLATE));
  try {
    const j = typeof raw === "string" && raw.trim() ? JSON.parse(raw) : (raw && typeof raw === "object" ? raw : null);
    if (!j || typeof j !== "object") return def;
    const fields = Array.isArray(j.fields) ? j.fields.filter((f) => f && String(f.label || f.key || "").trim()).map((f) => ({ key: String(f.label || f.key).trim(), label: String(f.label || f.key).trim() })) : def.fields;
    const templates = Array.isArray(j.templates) ? j.templates.filter((t) => t && String(t.name || "").trim()).map((t) => ({ name: String(t.name).trim(), values: t.values && typeof t.values === "object" ? t.values : {} })) : def.templates;
    return { fields: fields.length ? fields : [], templates };
  } catch { return def; }
}

function fmtRelTime(ts) {
  if (!ts) return "";
  const diff = Math.max(0, Date.now() - Number(ts));
  if (diff < 60 * 1000) return "刚刚";
  if (diff < 3600 * 1000) return Math.floor(diff / 60000) + " 分钟前";
  const d = new Date(Number(ts));
  const p = (n) => (n < 10 ? "0" + n : "" + n);
  if (diff < 86400 * 1000) return p(d.getHours()) + ":" + p(d.getMinutes());
  return p(d.getMonth() + 1) + "-" + p(d.getDate());
}

function QueryTemplateSettingsModal(props) {
  const h = React.createElement;
  const [draft, setDraft] = React.useState(null);
  const [saving, setSaving] = React.useState(false);
  const [err, setErr] = React.useState("");
  const [savedOk, setSavedOk] = React.useState(false);

  React.useEffect(() => {
    if (!props.open) return;
    setDraft(JSON.parse(JSON.stringify(props.initialConfig || DEFAULT_QTEMPLATE)));
    setErr("");
    setSaving(false);
    setSavedOk(false);
  }, [props.open]);

  if (!props.open || !draft) return null;

  const setFieldLabel = (idx, val) => {
    const fields = draft.fields.slice();
    fields[idx] = { key: val, label: val };
    setDraft(Object.assign({}, draft, { fields }));
  };
  const moveField = (idx, delta) => {
    const to = idx + delta;
    if (to < 0 || to >= draft.fields.length) return;
    const fields = draft.fields.slice();
    const tmp = fields[idx]; fields[idx] = fields[to]; fields[to] = tmp;
    setDraft(Object.assign({}, draft, { fields }));
  };
  const delField = (idx) => {
    const removedLabel = draft.fields[idx] ? String(draft.fields[idx].label || "").trim() : "";
    const fields = draft.fields.filter((_, i) => i !== idx);
    const templates = draft.templates.map((t) => {
      const values = Object.assign({}, t.values);
      if (removedLabel && Object.prototype.hasOwnProperty.call(values, removedLabel)) delete values[removedLabel];
      return { name: t.name, values };
    });
    setDraft(Object.assign({}, draft, { fields, templates }));
  };
  const addField = () => setDraft(Object.assign({}, draft, { fields: draft.fields.concat([{ key: "", label: "" }]) }));

  const save = async () => {
    setErr("");
    const cleanFields = draft.fields.map((f) => ({ key: String(f.label || "").trim(), label: String(f.label || "").trim() })).filter((f) => f.label);
    const seen = new Set();
    for (const f of cleanFields) {
      if (seen.has(f.label)) { setErr("字段名「" + f.label + "」重复了，请改成不同的名字"); return; }
      seen.add(f.label);
    }
    const cleanTpls = draft.templates.map((t) => {
      const vals = {};
      for (const f of cleanFields) vals[f.label] = (t.values && t.values[f.label] !== undefined) ? String(t.values[f.label]) : "";
      return { name: String(t.name || "").trim(), values: vals };
    }).filter((t) => t.name);
    setSaving(true);
    try {
      await props.onSave(JSON.stringify({ fields: cleanFields, templates: cleanTpls }), { fields: cleanFields, templates: cleanTpls });
      setSaving(false);
      setSavedOk(true);
    } catch (e) {
      setErr("保存失败：" + String((e && e.message) || e));
      setSaving(false);
    }
  };

  const inp = { boxSizing: "border-box", border: "1px solid rgba(15,23,42,0.14)", borderRadius: "8px", padding: "7px 10px", fontSize: "12.5px", background: "#fff", outline: "none", width: "100%" };

  const formContent = h("div", null,
    h("div", { style: { fontSize: "12px", color: "#64748b", marginBottom: "14px", lineHeight: 1.6, background: "#f8fafc", padding: "9px 12px", borderRadius: "8px" } },
      "配置「用这张表查数据」弹窗里的默认字段和模板按钮（保存在宿主配置中，重启不丢）。字段名可改成「维度指标」等你习惯的叫法；提问时留空或删除的字段不会写进提示词。可用 {table} / {source} 代表表名和源名。"),
    h("div", { style: { fontSize: "13.5px", fontWeight: 600, color: "#0f172a", marginBottom: "8px" } }, "1. 输入字段列表（字段名可修改，可调顺序）"),
    h("div", { style: { display: "flex", flexDirection: "column", gap: "8px", marginBottom: "10px" } },
      draft.fields.map((f, idx) => h("div", { key: idx, style: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 10px", background: "#f8fafc", borderRadius: "9px", border: "1px solid rgba(15,23,42,0.07)" } },
        h("span", { style: { fontSize: "11.5px", color: "#94a3b8", width: "22px" } }, "#" + (idx + 1)),
        h("input", { value: f.label, placeholder: "输入字段名，如：背景 / 维度指标", onChange: (e) => setFieldLabel(idx, e.target.value), style: Object.assign({}, inp, { maxWidth: "260px", fontWeight: 500 }) }),
        h("div", { style: { marginLeft: "auto", display: "flex", gap: "4px" } },
          h("button", { type: "button", title: "上移", onClick: () => moveField(idx, -1), style: { width: "26px", height: "26px", borderRadius: "6px", border: "1px solid #e2e8f0", background: "#fff", cursor: "pointer", color: "#475569" } }, "↑"),
          h("button", { type: "button", title: "下移", onClick: () => moveField(idx, 1), style: { width: "26px", height: "26px", borderRadius: "6px", border: "1px solid #e2e8f0", background: "#fff", cursor: "pointer", color: "#475569" } }, "↓"),
          h("button", { type: "button", onClick: () => delField(idx), style: { height: "26px", padding: "0 9px", borderRadius: "6px", border: "1px solid rgba(239,68,68,0.2)", background: "#fff", color: "#ef4444", fontSize: "11.5px", cursor: "pointer" } }, "删除"),
        ),
      )),
    ),
    h("button", { type: "button", onClick: addField, style: { height: "30px", padding: "0 12px", borderRadius: "8px", border: "1px dashed rgba(59,130,246,0.35)", background: "#f8fbff", color: "#2563eb", fontSize: "12px", cursor: "pointer" } }, "+ 新增一个字段"),

    h("div", { style: { fontSize: "13.5px", fontWeight: 600, color: "#0f172a", marginTop: "20px", marginBottom: "10px" } }, "2. 快捷模板按钮（点击后自动填入各字段，用户可再改）"),
    h("div", { style: { display: "flex", flexDirection: "column", gap: "12px" } },
      draft.templates.map((t, ti) => h("div", { key: ti, style: { border: "1px solid rgba(15,23,42,0.1)", borderRadius: "10px", padding: "12px 14px" } },
        h("div", { style: { display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" } },
          h("span", { style: { fontSize: "12px", color: "#475569", fontWeight: 500, flexShrink: 0 } }, "按钮名称"),
          h("input", { value: t.name, onChange: (e) => { const arr = draft.templates.slice(); arr[ti] = Object.assign({}, t, { name: e.target.value }); setDraft(Object.assign({}, draft, { templates: arr })); }, style: Object.assign({}, inp, { maxWidth: "240px", fontWeight: 500 }) }),
          h("button", { type: "button", onClick: () => setDraft(Object.assign({}, draft, { templates: draft.templates.filter((_, i) => i !== ti) })), style: { marginLeft: "auto", height: "26px", padding: "0 9px", borderRadius: "6px", border: "1px solid rgba(239,68,68,0.2)", background: "#fff", color: "#ef4444", fontSize: "11.5px", cursor: "pointer" } }, "删除模板"),
        ),
        draft.fields.filter((f) => String(f.label || "").trim()).map((f, fi) => {
          const fname = String(f.label).trim();
          return h("div", { key: fi + "_" + fname, style: { display: "grid", gridTemplateColumns: "100px 1fr", alignItems: "center", gap: "8px", marginTop: "6px" } },
            h("span", { style: { fontSize: "12px", color: "#475569", fontWeight: 500 } }, fname),
            h("input", { value: (t.values && t.values[fname] !== undefined) ? t.values[fname] : "", placeholder: "自动填入内容（可留空）", onChange: (e) => { const arr = draft.templates.slice(); const vals = Object.assign({}, t.values); vals[fname] = e.target.value; arr[ti] = Object.assign({}, t, { values: vals }); setDraft(Object.assign({}, draft, { templates: arr })); }, style: Object.assign({}, inp, { fontSize: "12px", padding: "6px 9px" }) }),
          );
        }),
      )),
    ),
    h("button", { type: "button", onClick: () => setDraft(Object.assign({}, draft, { templates: draft.templates.concat([{ name: "新模板", values: {} }]) })), style: { marginTop: "10px", height: "30px", padding: "0 12px", borderRadius: "8px", border: "1px dashed rgba(59,130,246,0.35)", background: "#f8fbff", color: "#2563eb", fontSize: "12px", cursor: "pointer" } }, "+ 新增模板按钮"),
  );

  const actionBar = h("div", { style: { display: "flex", alignItems: "center", gap: "10px", marginTop: "18px", borderTop: "1px solid rgba(15,23,42,0.07)", paddingTop: "14px" } },
    h("button", { type: "button", onClick: () => setDraft(JSON.parse(JSON.stringify(DEFAULT_QTEMPLATE))), style: { height: "32px", padding: "0 12px", borderRadius: "8px", border: "1px solid #e2e8f0", background: "#fff", color: "#64748b", fontSize: "12px", cursor: "pointer" } }, "恢复默认"),
    h("div", { style: { marginLeft: "auto", display: "flex", alignItems: "center", gap: "10px" } },
      savedOk ? h("span", { style: { fontSize: "12px", color: "#16a34a" } }, "✓ 已保存生效") : null,
      err ? h("span", { style: { fontSize: "12px", color: "#dc2626", maxWidth: "320px" } }, err) : null,
      h("button", { type: "button", disabled: saving, onClick: save, className: "dv-primary-btn", style: { height: "34px", padding: "0 18px", fontSize: "12.5px" } }, saving ? "保存中…" : "保存配置"),
    ),
  );

  if (props.inline) {
    return h("div", { style: { padding: "16px 22px 20px" } }, formContent, actionBar);
  }
  return h("div", { style: { position: "fixed", inset: 0, zIndex: 10050, background: "rgba(15,23,42,0.36)", display: "flex", alignItems: "center", justifyContent: "center" }, onClick: props.onClose },
    h("div", { style: { width: "680px", maxWidth: "94vw", maxHeight: "88vh", overflowY: "auto", background: "#fff", borderRadius: "16px", boxShadow: "0 24px 64px rgba(15,23,42,0.24)" }, onClick: (e) => e.stopPropagation() },
      h("div", { style: { padding: "18px 22px 14px", borderBottom: "1px solid rgba(15,23,42,0.06)", display: "flex", alignItems: "center" } },
        h("span", { style: { fontSize: "16px", fontWeight: 600, color: "#0f172a" } }, "提问字段与快捷模板配置"),
        h("button", { type: "button", onClick: props.onClose, style: { marginLeft: "auto", border: 0, background: "transparent", fontSize: "22px", color: "#94a3b8", cursor: "pointer" } }, "×"),
      ),
      h("div", { style: { padding: "16px 22px 20px" } }, formContent, actionBar),
    ),
  );
}

function QuerySessionModal(props) {
  const h = React.createElement;
  const tpl = props.tplConfig || DEFAULT_QTEMPLATE;
  const [wsItems, setWsItems] = React.useState([]);
  const [sessItems, setSessItems] = React.useState([]);
  const [wsChoice, setWsChoice] = React.useState("default");
  const [newWsOpen, setNewWsOpen] = React.useState(false);
  const [dirPath, setDirPath] = React.useState("");
  const [sessionChoice, setSessionChoice] = React.useState("new");
  const [fieldRows, setFieldRows] = React.useState([]);
  const [plainMode, setPlainMode] = React.useState(true);
  const [plainText, setPlainText] = React.useState("");
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [activeTplName, setActiveTplName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [errMsg, setErrMsg] = React.useState("");
  const [sessTitleMap, setSessTitleMap] = React.useState({});

  const refreshSessions = async () => {
    try {
      const sStore = props.ctx.get("sessions");
      if (!sStore || !sStore.list) return;
      if (sStore.refresh) await sStore.refresh().catch(() => {});
      const snap = sStore.list.getSnapshot();
      if (snap && snap.byId) {
        const rows = Object.keys(snap.byId).map((k) => snap.byId[k]).filter(Boolean).map((r) => Object.assign({}, r, { sessionId: r.sessionId || r.id }));
        setSessItems(rows);
      }
    } catch { }
  };

  React.useEffect(() => {
    if (!props.open) return;
    let arr = [];
    try {
      const ws = props.ctx.get("workspaces");
      const snap = ws && ws.list && ws.list.getSnapshot ? ws.list.getSnapshot() : null;
      arr = snap && Array.isArray(snap.items) ? snap.items.slice() : [];
      arr.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      setWsItems(arr);
    } catch { }
    void refreshSessions();
    setFieldRows((tpl.fields || []).map((f, i) => ({ uid: "f" + i + "_" + Date.now(), label: f.label, value: "" })));
    setPlainMode(true);
    setPlainText("");
    // 默认选中最近使用的一个工作区（wsItems 按 updatedAt 最新排第一个）
    setWsChoice(arr.length ? arr[0].workspaceId : "default");
    setSessionChoice("new");
    setNewWsOpen(false);
    setDirPath("");
    setActiveTplName("");
    setPreviewOpen(false);
    setErrMsg("");
    setBusy(false);
  }, [props.open, props.tableInfo && props.tableInfo.tableId]);

  // 订阅客户端会话列表更新，确保新建会话/标题生成后实时刷新
  React.useEffect(() => {
    if (!props.open) return undefined;
    let unsub = null;
    let timer = null;
    try {
      const sStore = props.ctx.get("sessions");
      if (sStore && sStore.list && sStore.list.subscribe) {
        unsub = sStore.list.subscribe(() => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => { refreshSessions(); }, 500);
        });
      }
    } catch (e) { }
    return () => { if (timer) clearTimeout(timer); if (typeof unsub === "function") unsub(); };
  }, [props.open]);

  // 批量为当前工作区下的候选会话拉取标题投影（refreshProjections 从服务器拉真实 title），过滤空会话与内部子会话
  React.useEffect(() => {
    if (!props.open) return;
    let cancelled = false;
    const loadTitles = async () => {
      try {
        const sStore = props.ctx.get("sessions");
        if (!sStore || !sStore.refreshProjections) return;
        const curPath = wsChoice === "default" ? ((wsItems[0] && wsItems[0].path) || "") : ((wsItems.find((w) => w.workspaceId === wsChoice) || {}).path || "");
        if (!curPath) return;
        const normP = (x) => String(x || "").replace(/\/+$/, "");
        const cand = sessItems.filter((s) => s && s.id && !s.blank && !s.parentId && s.origin !== "subagent" && normP(s.cwd) === normP(curPath))
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 20);
        await Promise.all(cand.map((s) => sStore.refreshProjections(s.id).catch(() => {})));
        if (cancelled) return;
        const snap = sStore.list.getSnapshot();
        const byId = (snap && snap.byId) || {};
        const map = {};
        for (const s of cand) { if (byId[s.id] && byId[s.id].title) map[s.id] = byId[s.id].title; }
        setSessTitleMap(map);
        setSessItems(Object.keys(byId).map((k) => byId[k]).filter(Boolean).map((r) => Object.assign({}, r, { sessionId: r.sessionId || r.id })));
      } catch (e) { }
    };
    void loadTitles();
    return () => { cancelled = true; };
  }, [props.open, wsChoice, sessItems.length]);

  if (!props.open || !props.tableInfo) return null;
  const tinfo = props.tableInfo;
  const unwrap = (r) => (r && typeof r === "object" && r.value !== undefined) ? r.value : r;

  const currentTargetWsPath = (() => {
    if (wsChoice === "new") return "";
    if (wsChoice === "default") return (wsItems[0] && wsItems[0].path) || "";
    const w = wsItems.find((x) => x.workspaceId === wsChoice);
    return w ? w.path : "";
  })();

  const normPath = (p) => String(p || "").replace(/\/+$/, "");
  const wsSessions = sessItems
    .filter((s) => {
      if (!s || !s.id || s.blank || s.parentId || s.origin === "subagent") return false;
      if (!currentTargetWsPath || normPath(s.cwd) !== normPath(currentTargetWsPath)) return false;
      const t = String(sessTitleMap[s.id] || s.title || "").trim();
      return !!t && !t.startsWith("You are a third-person note-taker") && t !== currentTargetWsPath.split("/").pop();
    })
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 12);
  const sessionTitleOf = (s) => sessTitleMap[s.id] || s.title || "会话";

  // 动态最近工作区（每次打开实时按 updatedAt 最新排前 3 个；用户最近用的是 A、B 就显示 A、B，变成 C、D 就显示 C、D）
  const recentChips = wsItems.slice(0, 3);

  const applyTemplate = (t) => {
    const sub = (str) => String(str || "").replace(/\{table\}/g, String(tinfo.label || tinfo.tableId)).replace(/\{source\}/g, String(tinfo.sourceName || tinfo.sourceId));
    setActiveTplName(t.name);
    // 纯文本模式：把模板字段按「字段：内容」拼成纯文本填入大输入框，方便用户直接手改
    if (plainMode) {
      const lines = [];
      for (const f of (tpl.fields || [])) {
        const k = String(f.label || "").trim();
        if (t.values && t.values[k] && String(t.values[k]).trim()) lines.push(k + "：" + sub(t.values[k]).trim());
      }
      setPlainText(lines.join("\n"));
      return;
    }
    setFieldRows((prev) => prev.map((row) => {
      const key = String(row.label || "").trim();
      return (t.values && Object.prototype.hasOwnProperty.call(t.values, key)) ? Object.assign({}, row, { value: sub(t.values[key]) }) : row;
    }));
  };

  const toggleOutputFormat = (fmt) => {
    setFieldRows((prev) => prev.map((row) => {
      if (String(row.label).trim() !== "输出") return row;
      const cur = String(row.value || "").trim();
      if (!cur) return Object.assign({}, row, { value: fmt });
      const parts = cur.split(/[,，、]/).map((x) => x.trim()).filter(Boolean);
      const next = parts.includes(fmt) ? parts.filter((x) => x !== fmt) : parts.concat([fmt]);
      return Object.assign({}, row, { value: next.join("、") });
    }));
  };

  const placeholderForLabel = (lbl) => {
    const k = String(lbl || "").trim();
    if (k === "背景") return "在这里输入你想要查询这个数据的背景（例如：这是某电商平台的订单与客户数据）";
    if (k === "目标") return "输入你想查询这个数据做什么、想达成什么目标（例如：了解各渠道成交额表现）";
    if (k === "要求") return "输入具体要求、口径限制或注意事项（可留空，留空则不写入提示词）";
    if (k === "输出") return "输入希望交付的输出格式（可不指定，留空则不写入提示词）";
    return "输入「" + (k || "该字段") + "」的内容（可留空，留空则不写入提示词）";
  };

  const buildPromptBody = () => {
    if (plainMode) return String(plainText || "").trim();
    const lines = [];
    for (const r of fieldRows) {
      const v = String(r.value || "").trim();
      if (!v) continue;
      const k = String(r.label || "").trim();
      lines.push(k ? (k + "：" + v) : v);
    }
    if (!lines.length && String(plainText || "").trim()) return String(plainText).trim();
    return lines.join("\n");
  };

  const escAttr = (s) => String(s || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const refTag = '<data_source sourceId="' + escAttr(tinfo.sourceId) + '"' + (tinfo.tableId ? (' tableId="' + escAttr(tinfo.tableId) + '"') : '') + ' label="' + escAttr(tinfo.label || tinfo.tableId || tinfo.sourceName) + '" />';
  const fullPreviewText = (() => {
    const body = buildPromptBody();
    return (body ? body + "\n\n" : "") + "数据表引用：" + refTag;
  })();

  const launch = async () => {
    if (busy) return;
    setErrMsg("");
    if (newWsOpen) { setErrMsg("请先在上方文件夹选择器里点击「使用此文件夹作为工作区」，或点右上角取消新建"); return; }
    setBusy(true);
    try {
      const ctx = props.ctx;
      const sessionsSvc = ctx.get("sessions");
      const uw = ctx.get("uiWorkspace");
      const content = [{ type: "text", text: fullPreviewText }];
      let sid = "";

      if (sessionChoice !== "new" && !newWsOpen) {
        sid = sessionChoice;
      } else {
        const wsSvc = ctx.get("workspaces");
        let targetWsId = wsChoice;
        if (targetWsId === "default") {
          let did = "";
          try { const d = unwrap(await wsSvc.initializeDefault()); did = d && (d.workspaceId || (d.workspace && d.workspace.workspaceId)) || ""; } catch (e) { }
          targetWsId = did || (wsItems[0] && wsItems[0].workspaceId) || "";
        }
        if (!targetWsId) throw new Error("请先选择目标工作区");

        // 关键修复：使用客户端会话管理器 sessions.create（内部同步写入 placeholder 到本地列表并返回 sessionId），
        // 不再直接用 remote.session.create（后者会让本地 sessions.retain 找不到刚建的会话而报 unknown session）。
        sid = await sessionsSvc.create({ workspaceId: targetWsId });
      }
      if (!sid) throw new Error("未能获取会话 ID");

      // 通过官方 sessions.using 等待会话在 Agent 侧打开就绪（reference.ready）后发送首条提示词，确保 100% 送达并触发标题生成
      const pres = await sessionsSvc.using(sid, { source: "dataVoiceQuery", facets: { conversation: true } }, (reference) => reference.binding.session.prompt(content, "queue"));
      if (pres && pres.ok === false) throw new Error("发送提问失败：" + ((pres.error && pres.error.message) || "未知错误"));

      // 切换主界面到该会话查看 AI 回答（若客户端列表尚未同步，refresh 后重试一次）
      if (uw && typeof uw.openSession === "function") {
        try { uw.openSession(sid); }
        catch (e1) {
          try { if (sessionsSvc.refresh) await sessionsSvc.refresh(); } catch (e2) { }
          uw.openSession(sid);
        }
      } else {
        try { ctx.get("layout").selectPanel(null); } catch (e) { }
      }
      props.onClose();
    } catch (e) {
      setErrMsg("提问失败：" + String((e && e.message) || e));
    } finally {
      setBusy(false);
    }
  };

  const overlay = { position: "fixed", inset: 0, zIndex: 10000, background: "rgba(15,23,42,0.34)", display: "flex", alignItems: "center", justifyContent: "center", backdropFilter: "blur(2px)", padding: "12px", boxSizing: "border-box" };
  const modal = { width: "880px", maxWidth: "96vw", maxHeight: "calc(100vh - 24px)", display: "flex", flexDirection: "column", overflow: "hidden", background: "#fff", borderRadius: "18px", boxShadow: "0 28px 80px rgba(15,23,42,0.26)", border: "1px solid rgba(15,23,42,0.08)" };
  const secLbl = { fontSize: "12.5px", fontWeight: 600, color: "#1e293b", marginBottom: "6px", display: "block" };
  const chipStyle = (on) => ({ height: "27px", padding: "0 11px", borderRadius: "7px", border: "1px solid " + (on ? "rgba(59,130,246,0.5)" : "rgba(15,23,42,0.12)"), background: on ? "#eff6ff" : "#f8fafc", color: on ? "#2563eb" : "#334155", fontSize: "12px", fontWeight: on ? 500 : 400, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "5px", maxWidth: "200px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" });

  const safeClose = () => { if (!busy) props.onClose(); };
  return h("div", { style: overlay, onClick: safeClose },
    h("div", { style: modal, onClick: (e) => e.stopPropagation() },
      // 弹窗标题
      h("div", { style: { padding: "12px 22px 11px", borderBottom: "1px solid rgba(15,23,42,0.06)", display: "flex", alignItems: "center", gap: "8px", flexShrink: 0, minWidth: 0 } },
        h("span", { style: { color: "#2563eb", display: "inline-flex", flexShrink: 0 } }, dpSparkleIcon(18)),
        h("span", { style: { fontSize: "15.5px", fontWeight: 600, color: "#0f172a", whiteSpace: "nowrap", flexShrink: 0 } }, (tinfo.tableId ? "用这张表查询分析" : "用这个数据源查询分析")),
        h("span", { style: { fontSize: "11.5px", padding: "2px 9px", borderRadius: "6px", background: "#eff6ff", color: "#2563eb", fontWeight: 500, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: tinfo.tableId ? (tinfo.label || tinfo.tableId) : (tinfo.sourceName || tinfo.sourceId) }, tinfo.tableId ? (tinfo.label || tinfo.tableId) : ((tinfo.sourceName || tinfo.sourceId) + "（整个数据源）")),
        h("button", { type: "button", title: "自定义字段与模板", onClick: props.onOpenSettings, style: { marginLeft: "auto", height: "26px", padding: "0 9px", borderRadius: "7px", border: "1px solid #e2e8f0", background: "#fff", color: "#475569", fontSize: "11px", cursor: "pointer", whiteSpace: "nowrap", flexShrink: 0 } }, "⚙ 自定义字段/模板"),
        h("button", { type: "button", onClick: safeClose, title: "关闭", style: { border: 0, background: "transparent", fontSize: "20px", color: "#94a3b8", cursor: "pointer", lineHeight: 1, flexShrink: 0 } }, "×"),
      ),

      h("div", { className: "dv-pv-scroll-x", style: { flex: 1, minHeight: 0, overflowY: "auto", overflowX: "hidden", padding: "12px 22px 10px" } },
        // 顶部：最近使用的工作区（动态展示最近 2~3 个）
        h("div", { style: { display: "flex", alignItems: "center", marginBottom: "6px", gap: "8px" } },
          h("label", { style: { ...secLbl, marginBottom: 0 } }, "最近使用的工作区"),
          h("span", { style: { fontSize: "11.5px", color: "#94a3b8" } }, "（随最近使用动态变化）"),
          h("button", { type: "button", onClick: () => { setWsChoice("default"); setNewWsOpen(false); setSessionChoice("new"); }, style: { marginLeft: "auto", height: "24px", padding: "0 8px", borderRadius: "6px", border: 0, background: "transparent", color: wsChoice === "default" && !newWsOpen ? "#2563eb" : "#64748b", fontSize: "11.5px", fontWeight: wsChoice === "default" && !newWsOpen ? 600 : 400, cursor: "pointer" } }, "默认工作区"),
        ),
        h("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "10px" } },
          recentChips.map((w) => {
            const on = !newWsOpen && wsChoice === w.workspaceId;
            return h("button", { type: "button", key: w.workspaceId, title: w.path || "", onClick: () => { setWsChoice(w.workspaceId); setNewWsOpen(false); setSessionChoice("new"); }, style: chipStyle(on) },
              h("span", { style: { width: "6px", height: "6px", borderRadius: "50%", background: on ? "#3b82f6" : "#cbd5e1", flexShrink: 0 } }),
              h("span", { className: "dv-ellipsis" }, w.title || w.workspaceId));
          }),
          h("button", { type: "button", onClick: () => {
            const next = !newWsOpen;
            setNewWsOpen(next); setSessionChoice("new");
            if (next && props.writer) {
              props.writer.profileAction({ action: "list_workspace_dirs", path: "~" });
            }
          }, style: chipStyle(newWsOpen) }, newWsOpen ? "× 取消新建" : "+ 选择文件夹新建工作区"),
        ),

        // 中部：新建文件夹选择器 或 左右并列选择工作区与对话
        newWsOpen ? h("div", { style: { border: "1px solid rgba(59,130,246,0.3)", borderRadius: "12px", background: "#fff", marginBottom: "12px", overflow: "hidden" } },
          h("div", { style: { padding: "12px 16px", background: "#f8fbff", borderBottom: "1px solid rgba(15,23,42,0.07)", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", gap: "8px" } },
            h("span", { style: { fontSize: "13px", fontWeight: 600, color: "#1e3a8a" } }, "选择文件夹作为工作区"),
            h("span", { style: { fontSize: "11.5px", color: "#64748b" } }, "（选择一个本地文件夹作为工作区）"),
            props.dirBrowse && props.dirBrowse.shortcuts ? props.dirBrowse.shortcuts.map((sc) => h("button", {
              type: "button", key: sc.path,
              onClick: () => { if (props.writer) props.writer.profileAction({ action: "list_workspace_dirs", path: sc.path }); },
              style: { height: "24px", padding: "0 8px", borderRadius: "6px", border: "1px solid rgba(15,23,42,0.12)", background: "#fff", color: "#475569", fontSize: "11px", cursor: "pointer" },
            }, sc.label)) : null,
          ),
          h("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "10px 16px", borderBottom: "1px solid rgba(15,23,42,0.06)", fontSize: "12px" } },
            h("button", { type: "button", onClick: () => { if (props.dirBrowse && props.writer) props.writer.profileAction({ action: "list_workspace_dirs", path: props.dirBrowse.parent }); }, style: { height: "26px", padding: "0 10px", borderRadius: "6px", border: "1px solid rgba(15,23,42,0.14)", background: "#fff", color: "#334155", fontSize: "11.5px", cursor: "pointer" } }, "↑ 上级目录"),
            h("span", { style: { fontFamily: "ui-monospace, Menlo, monospace", color: "#1e293b", fontSize: "12px" } }, props.dirBrowse ? props.dirBrowse.path : "读取文件夹中…"),
          ),
          h("div", { style: { maxHeight: "128px", overflowY: "auto", padding: "5px" } },
            (props.dirBrowse && props.dirBrowse.dirs || []).map((d) => {
              const isPicked = dirPath === d.path;
              return h("div", { key: d.path, style: { display: "flex", alignItems: "center", gap: "8px", padding: "7px 10px", borderRadius: "7px", background: isPicked ? "#eff6ff" : "#fff", marginBottom: "2px" } },
                h("input", { type: "radio", checked: isPicked, onChange: () => setDirPath(d.path), style: { margin: 0 } }),
                h("span", { style: { display: "flex", alignItems: "center", gap: "7px", fontSize: "12.5px", color: isPicked ? "#1d4ed8" : "#1e293b", fontWeight: isPicked ? 600 : 400, cursor: "pointer", flex: 1, minWidth: 0 }, onClick: () => setDirPath(d.path) },
                  React.createElement("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: isPicked ? "#2563eb" : "#64748b", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", style: { flexShrink: 0 } }, React.createElement("path", { d: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" })),
                  h("span", { className: "dv-ellipsis" }, d.name),
                ),
                h("button", { type: "button", onClick: () => { setDirPath(d.path); if (props.writer) props.writer.profileAction({ action: "list_workspace_dirs", path: d.path }); }, style: { marginLeft: "auto", height: "23px", padding: "0 8px", borderRadius: "5px", border: "1px solid rgba(15,23,42,0.12)", background: "#fff", color: "#475569", fontSize: "11px", cursor: "pointer" } }, "打开"),
              );
            }),
            !props.dirBrowse || !(props.dirBrowse.dirs && props.dirBrowse.dirs.length) ? h("div", { style: { padding: "18px", textAlign: "center", fontSize: "12px", color: "#94a3b8" } }, "该文件夹下没有子文件夹（也可直接用当前文件夹作为工作区）") : null,
          ),
          h("div", { style: { padding: "10px 16px", borderTop: "1px solid rgba(15,23,42,0.06)", background: "#fafafa", display: "flex", alignItems: "center", gap: "10px" } },
            h("span", { style: { fontSize: "11.5px", color: "#475569", flex: 1 } }, "将使用文件夹：", h("strong", { style: { color: "#0f172a" } }, dirPath || (props.dirBrowse ? props.dirBrowse.path : "…"))),
            h("button", { type: "button", disabled: busy || !(dirPath || (props.dirBrowse && props.dirBrowse.path)), onClick: async () => {
              const targetDir = dirPath || (props.dirBrowse && props.dirBrowse.path);
              if (!targetDir) return;
              setErrMsg("");
              setBusy(true);
              try {
                const wsSvc = props.ctx.get("workspaces");
                const res = await wsSvc.create({ path: targetDir });
                const wObj = res && (res.workspace || res);
                const wid = wObj && (wObj.workspaceId || wObj.id);
                if (!wid) throw new Error("未能添加该文件夹为工作区");
                try { const snap = wsSvc.list.getSnapshot(); if (snap && Array.isArray(snap.items)) setWsItems(snap.items.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))); } catch (e) { }
                setNewWsOpen(false);
                setWsChoice(wid);
                setSessionChoice("new");
              } catch (e) { setErrMsg("添加工作区失败：" + String((e && e.message) || e)); }
              finally { setBusy(false); }
            }, className: "dv-primary-btn", style: { height: "30px", fontSize: "12px", padding: "0 14px" } }, "使用此文件夹作为工作区"),
          ),
        ) : h("div", { style: { display: "grid", gridTemplateColumns: "1fr 1.15fr", gap: "12px", marginBottom: "12px" } },
          h("div", { style: { border: "1px solid rgba(15,23,42,0.1)", borderRadius: "10px", overflow: "hidden", display: "flex", flexDirection: "column", height: "166px" } },
            h("div", { style: { padding: "7px 12px", background: "#f8fafc", borderBottom: "1px solid rgba(15,23,42,0.07)", fontSize: "12px", fontWeight: 600, color: "#475569", flexShrink: 0 } }, "选择工作区"),
            h("div", { className: "dv-pv-scroll-x", style: { flex: 1, minHeight: 0, overflowY: "auto", padding: "4px" } },
              wsItems.map((w) => {
                const on = wsChoice === w.workspaceId;
                return h("button", {
                  type: "button", key: w.workspaceId, title: w.path || "",
                  onClick: () => { setWsChoice(w.workspaceId); setSessionChoice("new"); },
                  style: { width: "100%", textAlign: "left", padding: "6px 9px", border: 0, borderRadius: "7px", background: on ? "#eff6ff" : "transparent", cursor: "pointer", display: "flex", alignItems: "center", gap: "8px", marginBottom: "1px" },
                },
                  h("span", { style: { width: "14px", height: "14px", borderRadius: "50%", border: "1.5px solid " + (on ? "#3b82f6" : "#cbd5e1"), background: on ? "#3b82f6" : "transparent", boxShadow: on ? "inset 0 0 0 2.5px #fff" : "none", flexShrink: 0 } }),
                  h("div", { style: { minWidth: 0, flex: 1 } },
                    h("div", { className: "dv-ellipsis", style: { fontSize: "12.5px", fontWeight: on ? 600 : 500, color: on ? "#1d4ed8" : "#1e293b" } }, w.title || w.workspaceId),
                    h("div", { className: "dv-ellipsis", style: { fontSize: "10.5px", color: "#94a3b8", marginTop: "1px" } }, w.path || ""),
                  ),
                );
              }),
            ),
          ),
          h("div", { style: { border: "1px solid rgba(15,23,42,0.1)", borderRadius: "10px", overflow: "hidden", display: "flex", flexDirection: "column", height: "166px" } },
            h("div", { style: { padding: "7px 12px", background: "#f8fafc", borderBottom: "1px solid rgba(15,23,42,0.07)", fontSize: "12px", fontWeight: 600, color: "#475569", flexShrink: 0 } },
              "选择对话 ", h("span", { style: { fontWeight: 400, color: "#94a3b8", fontSize: "11px" } }, "（默认新建，或选已有对话继续探索）")),
            h("div", { className: "dv-pv-scroll-x", style: { flex: 1, minHeight: 0, overflowY: "auto", padding: "4px" } },
              h("button", {
                type: "button", onClick: () => setSessionChoice("new"),
                style: { width: "100%", textAlign: "left", padding: "6px 9px", border: 0, borderRadius: "7px", background: sessionChoice === "new" ? "#eff6ff" : "transparent", cursor: "pointer", display: "flex", alignItems: "center", gap: "8px", marginBottom: "1px" },
              },
                h("span", { style: { width: "14px", height: "14px", borderRadius: "50%", border: "1.5px solid " + (sessionChoice === "new" ? "#3b82f6" : "#cbd5e1"), background: sessionChoice === "new" ? "#3b82f6" : "transparent", boxShadow: sessionChoice === "new" ? "inset 0 0 0 2.5px #fff" : "none", flexShrink: 0 } }),
                h("span", { style: { fontSize: "12.5px", fontWeight: 600, color: sessionChoice === "new" ? "#1d4ed8" : "#334155", flex: 1 } }, "+ 新建对话"),
                h("span", { style: { fontSize: "11px", color: "#94a3b8" } }, "默认"),
              ),
              wsSessions.map((s) => {
                const sid = s.sessionId || s.id;
                const on = sessionChoice !== "new" && sessionChoice === sid;
                return h("button", {
                  type: "button", key: sid, onClick: () => setSessionChoice(sid),
                  style: { width: "100%", textAlign: "left", padding: "6px 9px", border: 0, borderRadius: "7px", background: on ? "#eff6ff" : "transparent", cursor: "pointer", display: "flex", alignItems: "center", gap: "8px", marginBottom: "1px" },
                },
                  h("span", { style: { width: "14px", height: "14px", borderRadius: "50%", border: "1.5px solid " + (on ? "#3b82f6" : "#cbd5e1"), background: on ? "#3b82f6" : "transparent", boxShadow: on ? "inset 0 0 0 2.5px #fff" : "none", flexShrink: 0 } }),
                  h("span", { className: "dv-ellipsis", style: { flex: 1, minWidth: 0, fontSize: "12.5px", color: on ? "#1d4ed8" : "#334155", fontWeight: on ? 500 : 400 } }, sessionTitleOf(s)),
                  h("span", { style: { fontSize: "11px", color: "#94a3b8", flexShrink: 0 } }, fmtRelTime(s.updatedAt)),
                );
              }),
            ),
          ),
        ),

        // 提问内容（默认纯文本大输入框；也可切换为字段模板或点击预制模板快速填入）
        h("div", { style: { display: "flex", alignItems: "center", marginBottom: "7px", gap: "6px", flexWrap: "wrap" } },
          h("label", { style: { ...secLbl, marginBottom: 0 } }, "提问内容"),
          (tpl.templates || []).map((t) => h("button", {
            type: "button", key: t.name, title: "点击将预制模板填入输入框（填入后可随意修改）",
            onClick: () => applyTemplate(t),
            style: { fontSize: "12px", padding: "4px 11px", borderRadius: "14px", border: "1px solid " + (activeTplName === t.name ? "rgba(59,130,246,0.45)" : "rgba(15,23,42,0.14)"), background: activeTplName === t.name ? "#eff6ff" : "#f8fafc", color: "#2563eb", cursor: "pointer", fontWeight: 500, lineHeight: "20px", display: "inline-flex", alignItems: "center" },
          }, t.name)),
          // 纯文本 / 字段模板 切换开关（小胶囊右对齐）
          h("div", { style: { marginLeft: "auto", display: "inline-flex", background: "#f1f5f9", borderRadius: "8px", padding: "2px", gap: "2px" } },
            [["纯文本", true], ["字段模板", false]].map(([lblTxt, isPlain]) => h("button", {
              type: "button", key: lblTxt,
              onClick: () => {
                if (isPlain === plainMode) return;
                if (isPlain) {
                  // 切回纯文本：把当前非空字段行拼成纯文本
                  const lines = [];
                  for (const r of fieldRows) { if (String(r.value || "").trim()) lines.push(String(r.label || "").trim() + "：" + String(r.value).trim()); }
                  if (lines.length) setPlainText(lines.join("\n"));
                  setPlainMode(true);
                } else {
                  // 切到字段模板：按字段名把纯文本行简单回填（不强行拆分，保留现有值）
                  setPlainMode(false);
                }
              },
              style: { height: "24px", padding: "0 10px", borderRadius: "6px", border: 0, background: plainMode === isPlain ? "#fff" : "transparent", color: plainMode === isPlain ? "#2563eb" : "#64748b", fontSize: "11.5px", fontWeight: plainMode === isPlain ? 600 : 400, cursor: "pointer", display: "inline-flex", alignItems: "center" },
            }, lblTxt)),
          ),
        ),

        plainMode
          ? h("div", { className: "dv-prompt-box", style: { border: "1.5px solid rgba(15,23,42,0.14)", borderRadius: "12px", background: "#fff", padding: "4px 6px", transition: "border-color .15s, box-shadow .15s" } },
              h("textarea", {
                rows: 3, value: plainText, placeholder: "直接输入你的查询需求或分析目标…（也可以直接点击上方预制模板自动填入）",
                onChange: (e) => { setPlainText(e.target.value); setActiveTplName(""); },
                onKeyDown: (e) => { const ne = e.nativeEvent || e; if (ne.isComposing || ne.keyCode === 229) return; if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); if (!busy) void launch(); } },
                style: { width: "100%", boxSizing: "border-box", border: 0, outline: "none", background: "transparent", fontSize: "13px", lineHeight: 1.55, color: "#0f172a", padding: "8px 11px", height: "84px", minHeight: "64px", resize: "vertical", fontFamily: "inherit", display: "block" },
              }),
            )
          : h("div", {
              className: "dv-prompt-box",
              style: { border: "1.5px solid rgba(15,23,42,0.14)", borderRadius: "12px", background: "#fff", padding: "2px 12px", maxHeight: "132px", overflowY: "auto", transition: "border-color .15s" },
            },
              fieldRows.map((row, idx) => {
                const lbl = String(row.label || "").trim() || "字段";
                return h("div", {
                  key: row.uid, className: "dv-sub-input-row",
                  style: { display: "flex", alignItems: "center", gap: "4px", padding: "3px 0", borderBottom: idx < fieldRows.length - 1 ? "1px solid rgba(15,23,42,0.06)" : "none" },
                },
                  h("div", { style: { display: "flex", alignItems: "center", flexShrink: 0, width: "84px" } },
                    h("input", {
                      value: row.label, title: "字段名（可直接修改）",
                      onChange: (e) => setFieldRows((prev) => prev.map((x) => (x.uid === row.uid ? Object.assign({}, x, { label: e.target.value }) : x))),
                      style: { width: Math.max(34, Array.from(lbl).length * 14 + 2) + "px", border: 0, background: "transparent", fontSize: "13px", fontWeight: 600, color: "#1e293b", padding: "6px 0", outline: "none", fontFamily: "inherit" },
                    }),
                    h("span", { style: { fontSize: "13px", fontWeight: 600, color: "#1e293b" } }, "："),
                  ),
                  h("input", {
                    type: "text", value: row.value, placeholder: placeholderForLabel(lbl),
                    onChange: (e) => setFieldRows((prev) => prev.map((x) => (x.uid === row.uid ? Object.assign({}, x, { value: e.target.value }) : x))),
                    style: { flex: 1, minWidth: 0, border: 0, outline: "none", background: "transparent", fontSize: "13px", lineHeight: 1.5, color: "#0f172a", padding: "7px 4px", fontFamily: "inherit", boxShadow: "none" },
                  }),
                  h("button", {
                    type: "button", title: "删除这一行（不写入提示词）", className: "dv-row-del-btn",
                    onClick: () => setFieldRows((prev) => prev.filter((x) => x.uid !== row.uid)),
                    style: { border: 0, background: "transparent", color: "#cbd5e1", fontSize: "14px", cursor: "pointer", padding: "4px 2px", flexShrink: 0 },
                  }, "×"),
                );
              }),
              fieldRows.some((r) => String(r.label).trim() === "输出") ? h("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px", padding: "6px 0 8px", borderTop: "1px dashed rgba(15,23,42,0.07)" } },
                h("span", { style: { fontSize: "11px", color: "#94a3b8", marginRight: "2px" } }, "格式参考（可不选）："),
                ["HTML", "Markdown", "CSV", "飞书云文档", "Google Docs", "Google Sheet", "PPT"].map((fmt) => {
                  const outRow = fieldRows.find((r) => String(r.label).trim() === "输出");
                  const on = outRow && String(outRow.value || "").indexOf(fmt) >= 0;
                  return h("button", { type: "button", key: fmt, onClick: () => toggleOutputFormat(fmt), style: { fontSize: "11px", padding: "1px 7px", borderRadius: "5px", border: "1px solid " + (on ? "rgba(59,130,246,0.45)" : "rgba(15,23,42,0.1)"), background: on ? "#eff6ff" : "#f8fafc", color: on ? "#2563eb" : "#475569", cursor: "pointer" } }, fmt);
                }),
              ) : null,
            ),

        h("div", { style: { display: "flex", alignItems: "center", marginTop: "5px", minHeight: "24px" } },
          !plainMode ? h("button", { type: "button", onClick: () => setFieldRows((prev) => prev.concat([{ uid: "f_new_" + Date.now() + Math.random(), label: "维度指标", value: "" }])), style: { height: "28px", padding: "0 10px", borderRadius: "7px", border: "1px dashed rgba(59,130,246,0.35)", background: "#fff", color: "#2563eb", fontSize: "12px", cursor: "pointer", display: "inline-flex", alignItems: "center" } }, "+ 添加字段行") : null,
          h("button", { type: "button", onClick: () => setPreviewOpen(!previewOpen), style: { marginLeft: "auto", border: 0, background: "transparent", color: "#64748b", fontSize: "12px", cursor: "pointer", display: "inline-flex", alignItems: "center" } }, previewOpen ? "收起提示词预览 ▴" : "预览最终发出的提示词 ▾"),
        ),
        previewOpen ? h("pre", { style: { marginTop: "8px", padding: "12px 14px", borderRadius: "9px", background: "#0f172a", color: "#e2e8f0", fontSize: "12px", lineHeight: 1.65, fontFamily: "ui-monospace, Menlo, monospace", whiteSpace: "pre-wrap", maxHeight: "128px", overflowY: "auto" } }, fullPreviewText) : null,

      ),
      errMsg ? h("div", { style: { margin: "0 22px 8px", padding: "7px 11px", borderRadius: "8px", background: "rgba(239,68,68,0.08)", color: "#dc2626", fontSize: "12px", flexShrink: 0 } }, errMsg) : null,
      // 底部操作栏固定吸底：无论上方如何展开，取消/开始提问始终在屏幕内可见可点
      h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", padding: "10px 22px", borderTop: "1px solid rgba(15,23,42,0.07)", background: "#fafbfc", flexShrink: 0 } },
        h("span", { style: { fontSize: "11px", color: "#94a3b8" } }, "提示：在输入框按 Ctrl/⌘ + Enter 也可快速开始提问"),
        h("div", { style: { display: "flex", alignItems: "center", gap: "10px", flexShrink: 0 } },
          h("button", { type: "button", disabled: busy, onClick: props.onClose, style: { height: "33px", padding: "0 16px", borderRadius: "8px", border: "1px solid #e2e8f0", background: "#fff", color: "#475569", fontSize: "12.5px", cursor: "pointer" } }, "取消"),
          h("button", {
            type: "button", className: "dv-primary-btn", disabled: busy, onClick: () => launch(),
            title: (sessionChoice === "new" || newWsOpen) ? "在所选工作区新建一个对话，并连同数据档案引用发送上方提问" : "在你选中的已有对话中追加发送上方提问，继续探索",
            style: { height: "33px", padding: "0 18px", fontSize: "12.5px", fontWeight: 600, borderRadius: "8px" },
          }, busy ? "正在创建并发送…" : ((sessionChoice === "new" || newWsOpen) ? "开始提问（新建对话）" : "在此对话中继续提问")),
        )
      ),
    ),
  );
}
function PreviewSampleTable(props) {
  const initW = props.initialWidths && typeof props.initialWidths === "object" ? props.initialWidths : {};
  const [widths, setWidths] = React.useState(function () { return Object.assign({}, initW); });
  const [wrapAll, setWrapAll] = React.useState(false);
  const [hoverCol, setHoverCol] = React.useState("");
  const cols = props.columns || [];
  const rows = props.sampleRows || [];
  const hdrs = [];
  for (const k of cols) if (hdrs.indexOf(k) < 0) hdrs.push(k);
  for (const r of rows) for (const k of Object.keys(r || {})) if (hdrs.indexOf(k) < 0) hdrs.push(k);
  const sizedKeys = Object.keys(widths).filter((k) => hdrs.indexOf(k) >= 0);
  const pstCleanupRef = React.useRef(null);
  React.useEffect(() => () => { if (pstCleanupRef.current) pstCleanupRef.current(); }, []);
  // 默认自适应宽度：按表头与样本内容长度估算，夹在 [92, 240] px 区间（保证默认不超过最大宽度）
  const defaultColWidth = (h) => {
    let maxUnits = String(h).length * 0.65;
    for (const r of rows) {
      const raw = r && r[h] !== undefined && r[h] !== null ? String(r[h]) : "";
      const sample = raw.slice(0, 60);
      let units = 0;
      for (let i = 0; i < sample.length; i++) units += sample.charCodeAt(i) > 255 ? 1 : 0.58;
      if (units > maxUnits) maxUnits = units;
    }
    return Math.min(240, Math.max(92, Math.ceil(maxUnits * 12 + 38)));
  };
  const colWidthOf = (h) => (typeof widths[h] === "number" ? widths[h] : defaultColWidth(h));
  const totalW = hdrs.reduce((acc, h) => acc + colWidthOf(h), 0);
  const commit = (next) => { setWidths(next); if (props.onPersist) props.onPersist(next); };
  const handleWidthChange = (col, w) => {
    const next = Object.assign({}, widths);
    if (typeof w === "number") next[col] = w; else delete next[col];
    commit(next);
  };
  const resetWidths = () => commit({});
  const onHandleDown = (col) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    const th = e.currentTarget && e.currentTarget.parentElement;
    if (pstCleanupRef.current) pstCleanupRef.current();
    const startW = th ? th.getBoundingClientRect().width : colWidthOf(col);
    const startX = e.clientX;
    let draft = Object.assign({}, widths);
    let rafId = 0;
    const commitFrame = () => {
      rafId = 0;
      setWidths(draft);
    };
    const move = (ev) => {
      const nextW = Math.min(900, Math.max(64, Math.round(startW + (ev.clientX - startX))));
      draft = Object.assign({}, draft, { [col]: nextW });
      if (typeof requestAnimationFrame === "function") {
        if (!rafId) rafId = requestAnimationFrame(commitFrame);
      } else setWidths(draft);
    };
    const cleanup = () => {
      pstCleanupRef.current = null;
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      try { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); } catch { }
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
    const up = () => {
      cleanup();
      setWidths(draft);
      setHoverCol("");
      if (props.onPersist) props.onPersist(draft);
    };
    pstCleanupRef.current = cleanup;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    setHoverCol(col);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const cellStyle = (col, isHead) => {
    const w = colWidthOf(col);
    const wrap = wrapAll || typeof widths[col] === "number";
    if (wrap) {
      return { width: w + "px", maxWidth: w + "px", whiteSpace: "pre-wrap", wordBreak: "break-word", overflowWrap: "anywhere", overflow: "visible", textOverflow: "clip", verticalAlign: isHead ? "middle" : "top" };
    }
    return { width: w + "px", maxWidth: w + "px", whiteSpace: "nowrap", wordBreak: "normal", overflow: "hidden", textOverflow: "ellipsis", verticalAlign: "middle" };
  };
  const thNodes = [];
  for (const h of hdrs) {
    const thStyle = Object.assign({}, cellStyle(h, true), { position: "sticky", top: 0, zIndex: 2, paddingRight: "14px", background: "var(--dsw-alias-bg-layer-2, #f8fafc)" });
    const thTitle = h + (typeof widths[h] === "number" ? "（已调宽 " + widths[h] + "px，双击分隔线恢复）" : "") + " · 右缘可拖拽调宽";
    const bar = React.createElement("span", { style: { width: hoverCol === h ? "3px" : "1px", background: hoverCol === h ? "#3b82f6" : "rgba(148,163,184,0.35)", margin: "6px 0", borderRadius: "2px", pointerEvents: "none" } });
    const handle = React.createElement("span", {
      title: "左右拖动调整列宽；双击恢复该列自适应",
      onPointerDown: onHandleDown(h),
      onDoubleClick: (e) => { e.preventDefault(); e.stopPropagation(); handleWidthChange(h, null); },
      onClick: (e) => e.stopPropagation(),
      onMouseEnter: () => setHoverCol(h),
      onMouseLeave: () => setHoverCol(""),
      style: { position: "absolute", right: 0, top: 0, bottom: 0, width: "10px", cursor: "col-resize", zIndex: 4, display: "flex", justifyContent: "center", alignItems: "stretch" },
    }, bar);
    thNodes.push(React.createElement("th", { key: h, title: thTitle, style: thStyle }, React.createElement("span", { style: { pointerEvents: "none" } }, h), handle));
  }
  let bodyNode;
  if (rows.length === 0) {
    bodyNode = React.createElement("tbody", null, React.createElement("tr", null, React.createElement("td", { colSpan: Math.max(1, hdrs.length), style: { color: "#64748b" } }, "该表暂无样本行")));
  } else {
    const trNodes = [];
    rows.forEach((row, ri) => {
      const tds = [];
      for (const h of hdrs) {
        const v = row ? row[h] : undefined;
        const isEmpty = v === undefined || v === null || v === "";
        const txt = isEmpty ? "" : String(v);
        tds.push(React.createElement("td", { key: h, title: txt, style: cellStyle(h, false) }, isEmpty ? React.createElement("span", { style: { color: "#94a3b8" } }, "NULL") : txt));
      }
      trNodes.push(React.createElement("tr", { key: ri }, tds));
    });
    bodyNode = React.createElement("tbody", null, trNodes);
  }
  return React.createElement("div", { style: { minWidth: 0 } },
    React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", marginBottom: "6px", fontSize: "11px", color: "var(--dsw-alias-label-tertiary, #64748b)" } },
      React.createElement("span", null, "拖动列头分隔线调列宽（双击恢复自适应） · 表内可左右滑动"),
      React.createElement("span", { style: { marginLeft: "auto", display: "inline-flex", gap: "10px" } },
        React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px", padding: 0 }, onClick: () => setWrapAll((v) => !v) }, wrapAll ? "切回紧凑单行" : "自动换行"),
        sizedKeys.length > 0 ? React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px", padding: 0 }, onClick: resetWidths }, "重置列宽(" + sizedKeys.length + ")") : null
      )
    ),
    React.createElement("div", { className: "dv-preview-scroll dv-pv-scroll-x", style: { overflowX: "auto", overflowY: "auto", maxHeight: "300px", width: "100%", borderRadius: "8px", border: "1px solid var(--dsw-alias-border-l1, rgba(15,23,42,0.07))" } },
      React.createElement("table", { className: "dv-preview-table", style: { tableLayout: "fixed", width: totalW + "px", minWidth: "100%" } },
        React.createElement("colgroup", null, hdrs.map((h) => React.createElement("col", { key: h, style: { width: colWidthOf(h) + "px" } }))),
        React.createElement("thead", null, React.createElement("tr", null, thNodes)),
        bodyNode
      )
    )
  );
}
function ColResizer(props) {
  const h = React.createElement;
  const [hover, setHover] = React.useState(false);
  const cleanupRef = React.useRef(null);
  React.useEffect(() => () => { if (cleanupRef.current) cleanupRef.current(); }, []);
  const onDown = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (cleanupRef.current) cleanupRef.current();
    const startX = e.clientX;
    const startW = props.currentWidth;
    let rafId = 0, pendingW = null, lastW = null;
    const flush = () => {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (pendingW !== null) { const v = pendingW; pendingW = null; lastW = v; props.onChange(v); }
    };
    const move = (ev) => {
      const next = Math.min(props.max, Math.max(props.min, Math.round(startW + (ev.clientX - startX))));
      if (next === lastW || next === pendingW) return;
      pendingW = next;
      if (!rafId && typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(() => { rafId = 0; if (pendingW !== null) { lastW = pendingW; props.onChange(pendingW); pendingW = null; } });
      } else if (!rafId) {
        props.onChange(next); lastW = next; pendingW = null;
      }
    };
    const up = () => {
      flush();
      cleanup();
    };
    const cleanup = () => {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      cleanupRef.current = null;
      try {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
      } catch { }
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
    cleanupRef.current = cleanup;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  return h("div", {
    role: "separator", "aria-orientation": "vertical", title: "左右拖拽调整列宽（双击恢复默认宽度）",
    onPointerDown: onDown, onDoubleClick: () => props.onChange(props.defaultWidth),
    onMouseEnter: () => setHover(true), onMouseLeave: () => setHover(false),
    style: { width: "13px", flexShrink: 0, alignSelf: "stretch", cursor: "col-resize", display: "flex", justifyContent: "center", touchAction: "none" },
  },
    h("div", { style: { width: hover ? "3px" : "1px", height: "100%", borderRadius: "2px", background: hover ? "rgba(59,130,246,0.55)" : "rgba(15,23,42,0.07)", transition: "background .12s" } }),
  );
}

function DataProfileView(props) {
  const h = React.createElement;
  const profile = props.profile;
  const isTable = props.scope === "table";
  const [editOv, setEditOv] = React.useState(false);
  const [aiOvOpen, setAiOvOpen] = React.useState(false);
  const [helpOpen, setHelpOpen] = React.useState(false);
  const [aiBoxOpen, setAiBoxOpen] = React.useState(false);
  const [aiOvText, setAiOvText] = React.useState("");
  const [ovForm, setOvForm] = React.useState({ summary: "", when_to_use: "", when_not_to_use: "", grain: "", keywordsText: "" });
  const [showManual, setShowManual] = React.useState(false);
  const [ruleForm, setRuleForm] = React.useState({ kind: "业务规则", rules_name: "", content: "", sql: "", origin: "business" });
  const [kindFilter, setKindFilter] = React.useState("");
  const [editingRule, setEditingRule] = React.useState(null);
  React.useEffect(() => { setEditingRule(null); }, [props.sourceId, props.tableId]);
  const [rawText, setRawText] = React.useState("");
  const [instruction, setInstruction] = React.useState("");
  const taRef = React.useRef(null);

  const aiBusy = !!props.aiBusy;
  const notice = props.notice;
  const noticeMatches = notice && String(notice.sourceId || "") === String(props.sourceId || "") && String(notice.tableId || "") === String(props.tableId || "");

  const fillOvForm = () => {
    const ov = (profile && profile.overview) || {};
    setOvForm({
      summary: ov.summary || "", when_to_use: ov.when_to_use || "", when_not_to_use: ov.when_not_to_use || "",
      grain: ov.grain || "", keywordsText: Array.isArray(ov.keywords) ? ov.keywords.join(", ") : "",
    });
  };
  React.useEffect(() => { setKindFilter(""); setEditOv(false); setAiOvOpen(false); setAiOvText(""); }, [props.sourceId, props.tableId]);

  const cardBase = { background: "var(--dsw-alias-bg-layer-1, #ffffff)", border: "1px solid rgba(15,23,42,0.08)", borderRadius: "12px", marginBottom: "14px" };
  const inpStyle = { width: "100%", boxSizing: "border-box", border: "1px solid rgba(15,23,42,0.14)", borderRadius: "8px", padding: "8px 11px", fontSize: "12.5px", lineHeight: 1.5, background: "var(--dsw-alias-bg-layer-1, #fff)", color: "var(--dsw-alias-label-primary, #0f172a)", outline: "none", fontFamily: "inherit" };
  const lblStyle = { fontSize: "12px", fontWeight: 500, color: "var(--dsw-alias-label-secondary, #475569)", marginBottom: "5px", display: "block" };

  if (!profile) {
    return h("div", { style: { ...cardBase, padding: "28px 24px", textAlign: "center" } },
      h("div", { style: { fontSize: "14px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, isTable ? "这张表还没有生成数据档案" : "这个数据源还没有生成数据源档案"),
      h("div", { style: { fontSize: "12.5px", color: "var(--dsw-alias-label-secondary)", marginTop: "6px" } }, "生成后会自动根据表结构建立草稿，之后可以让 AI 根据资料或表结构帮你补全规则。"),
      h("div", { style: { marginTop: "14px" } },
        h("button", { type: "button", className: "dv-primary-btn", disabled: aiBusy || props.busy, onClick: () => props.onAction({ action: "ai_parse", text: "请为 " + (isTable ? ("表 " + props.tableId) : ("数据源 " + props.sourceId)) + " 生成基础数据档案概述" , useSchema: isTable }) }, isTable ? "生成数据档案草稿" : "生成数据源档案草稿")),
    );
  }

  const rules = Array.isArray(profile.rules) ? profile.rules.slice().sort((a, b) => (a.rules_id || 0) - (b.rules_id || 0)) : [];
  const pending = Array.isArray(profile.pending) ? profile.pending : [];
  const kinds = [];
  for (const r of rules) { const k = String(r.kind || "业务规则"); if (!kinds.includes(k)) kinds.push(k); }
  const visibleRules = kindFilter ? rules.filter((r) => String(r.kind || "业务规则") === kindFilter) : rules;
  const ov = profile.overview || {};
  const ready = profile.overview_status === "ready";
  const hasOvContent = Boolean(String(ov.summary || "").trim()) && ready;
  const ovAiBusy = aiBusy && props.aiTag === "overview_optimize";
  const topAiBusy = aiBusy && props.aiTag !== "overview_optimize";
  // 尚未建档（草稿且无规则）默认展开引导首次建档；已有档案默认收起不占屏；解析中/刚出结果时强制保持展开可见反馈
  const recentNotice = noticeMatches && notice && Date.now() - new Date(notice.at || 0).getTime() < 10000;
  const aiBoxVisible = aiBoxOpen || (!hasOvContent && rules.length === 0) || topAiBusy || !!recentNotice;

  const submitAiParse = (opts) => {
    if (aiBusy) return;
    const text = opts && opts.text !== undefined ? opts.text : rawText;
    const inst = opts && opts.instruction !== undefined ? opts.instruction : instruction;
    const useSchema = Boolean(opts && opts.useSchema);
    if (!useSchema && String(text || "").trim().length < 5) {
      if (taRef.current) taRef.current.focus();
      return;
    }
    props.onAction({ action: "ai_parse", text: String(text || ""), instruction: String(inst || ""), useSchema });
  };

  return h("div", { style: { minWidth: 0 } },

    h("div", { style: { marginBottom: "12px", fontSize: "12px", lineHeight: 1.65, color: "var(--dsw-alias-label-secondary, #475569)" } },
      h("button", {
        type: "button", onClick: () => setHelpOpen((v) => !v),
        style: { border: 0, background: "transparent", padding: "2px 0", cursor: "pointer", color: "#64748b", fontSize: "11.5px", display: "inline-flex", alignItems: "center", gap: "5px" },
      }, h("span", { style: { color: "#3b82f6" } }, helpOpen ? "▾" : "▸"), helpOpen ? "收起「数据档案如何被 AI 使用」说明" : "数据档案如何被 AI 使用？（查看说明）"),
      helpOpen ? h("div", { style: { marginTop: "8px", padding: "10px 13px", borderRadius: "10px", background: "rgba(59,130,246,0.05)", border: "1px solid rgba(59,130,246,0.14)" } },
        isTable
          ? h("div", null,
              h("div", null, h("strong", { style: { color: "var(--dsw-alias-label-primary)" } }, "1. 选表时："), "AI 读下方「概述」判断这张表适不适合你的问题（适用 / 不适用场景、关键词在这里起作用）。"),
              h("div", null, h("strong", { style: { color: "var(--dsw-alias-label-primary)" } }, "2. 查数时："), "AI 选定这张表后读下方全部「正式规则」来写查询，并会自动连同所属「数据源档案」的源级规则一起遵守。只有批准生效的规则和概述才会生效。"),
            )
          : h("div", null,
              h("div", null, "数据源档案挂在整个数据源上：AI 找表时先读它的「概述」决定去哪个源找数据；查这个源里的任何一张表时，这里的「正式规则」都会自动附加给 AI 一起执行。"),
            ),
      ) : null,
    ),

    h("div", { style: { ...cardBase, overflow: "hidden", borderColor: "rgba(59,130,246,0.22)" } },
      h("button", {
        type: "button", onClick: () => setAiBoxOpen((v) => !v),
        style: { width: "100%", textAlign: "left", border: 0, borderBottom: aiBoxVisible ? "1px solid rgba(59,130,246,0.12)" : "0", background: "linear-gradient(90deg, rgba(59,130,246,0.08), rgba(139,92,246,0.05))", padding: aiBoxVisible ? "12px 16px" : "10px 16px", display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" },
      },
        h("span", { style: { color: "#3b82f6", display: "inline-flex" } }, dpSparkleIcon(16)),
        h("span", { style: { fontSize: "13px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, "让 AI 帮你写档案"),
        h("span", { style: { fontSize: "11.5px", color: "var(--dsw-alias-label-tertiary)", marginLeft: "2px" } }, "粘贴资料或大白话即可"),
        h("span", { style: { marginLeft: "auto", fontSize: "11.5px", color: "#2563eb" } }, aiBoxVisible ? "收起 ▾" : "展开 ▸"),
      ),
      aiBoxVisible ? h("div", { style: { padding: "14px 16px 15px" } },
        h("textarea", {
          ref: taRef, rows: 4, value: rawText,
          placeholder: (() => {
            const rawTn = String(props.displayName || (profile && profile.display_name) || (profile && profile.table_name) || props.tableId || "当前表");
            const tn = /^\d+$/.test(rawTn) && props.displayName ? String(props.displayName) : rawTn;
            const cols = Array.isArray(props.sampleColumns) && props.sampleColumns.length ? props.sampleColumns.slice(0, 3).join("、") : "金额、状态、时间";
            if (!isTable) {
              return "直接在这里粘贴或输入内容，AI 会自动解析整理成概述和规则。例如：\n「这个库所有时间字段都是 UTC，展示时要转北京时间；库里的测试数据统一排除 customer_id 带 test_ 的记录；帮我整理成业务规则类型。」";
            }
            return "直接在这里粘贴或输入关于「" + tn + "」的任何内容（字段举例：" + cols + "），AI 会自动解析整理。例如：\n「" + tn + " 是业务主表，统计时剔除测试数据；金额字段单位是元。请把测试数据剔除设为业务规则，时间口径那条归为「A 规则」类型。」";
          })(),
          onChange: (e) => { setRawText(e.target.value); setInstruction(""); },
          style: { ...inpStyle, resize: "vertical", minHeight: "104px", fontFamily: "inherit", lineHeight: 1.65 },
        }),
        noticeMatches ? h("div", {
          style: { marginTop: "10px", padding: "8px 11px", borderRadius: "8px", fontSize: "12px", lineHeight: 1.55, background: notice.ok ? "rgba(34,197,94,0.08)" : "rgba(239,68,68,0.08)", color: notice.ok ? "#15803d" : "#dc2626", border: "1px solid " + (notice.ok ? "rgba(34,197,94,0.2)" : "rgba(239,68,68,0.2)") },
        }, notice.message) : null,
        h("div", { style: { display: "flex", alignItems: "center", marginTop: "10px", gap: "10px" } },
          h("span", { style: { fontSize: "11.5px", color: "var(--dsw-alias-label-tertiary)" } }, "把规则要求或说明资料写进上面输入框，AI 解析后先给你确认"),
          h("button", {
            type: "button", className: "dv-primary-btn", disabled: aiBusy || String(rawText || "").trim().length < 5,
            style: { marginLeft: "auto", minWidth: "126px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px", opacity: String(rawText || "").trim().length < 5 ? 0.55 : 1 },
            onClick: () => submitAiParse(),
          }, topAiBusy ? "AI 解析中…" : "AI 解析"),
        ),
      ) : null,
    ),

    pending.length > 0 ? h("div", { style: { ...cardBase, borderColor: "rgba(245,158,11,0.35)", background: "rgba(255,251,235,0.35)" } },
      h("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "12px 16px", borderBottom: "1px solid rgba(245,158,11,0.2)" } },
        h("span", { style: { width: "8px", height: "8px", borderRadius: "50%", background: "#f59e0b", flexShrink: 0 } }),
        h("span", { style: { fontSize: "13.5px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, "待确认提案"),
        h("span", { style: { fontSize: "11.5px", fontWeight: 600, padding: "1px 7px", borderRadius: "10px", background: "#fef3c7", color: "#b45309" } }, String(pending.length)),
        h("span", { style: { fontSize: "11.5px", color: "var(--dsw-alias-label-tertiary)", marginLeft: "2px" } }, "你批准后才正式生效并分配编号"),
        pending.length > 1 ? h("button", { type: "button", disabled: props.busy || aiBusy, className: "dv-sub-btn", style: { marginLeft: "auto", height: "28px", fontSize: "12px", fontWeight: 500, background: "#fff", color: "#2563eb", borderColor: "rgba(59,130,246,0.3)", display: "inline-flex", alignItems: "center", lineHeight: 1 }, onClick: () => props.onAction({ action: "approve_all" }) }, "一键全部批准") : null,
      ),
      h("div", { style: { padding: "10px 12px 4px" } },
        pending.map((p) => {
          const isOv = p.action === "update_overview";
          const kind = p.kind || (p.bucket ? ({ ask_users: "反问规则", business_rules: "业务规则", metrics: "计算公式", enum_scenarios: "枚举场景", join_rules: "连表规则", example_sql: "示例 SQL" }[p.bucket] || p.bucket) : "业务规则");
          return h("div", { key: p.pending_id, style: { background: "#fff", border: "1px solid rgba(15,23,42,0.08)", borderRadius: "10px", padding: "12px 14px", marginBottom: "8px", boxShadow: "0 1px 2px rgba(15,23,42,0.03)" } },
            h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
              isOv ? dpKindTag("概述更新") : dpKindTag(kind),
              h("strong", { style: { fontSize: "13px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, isOv ? "优化概述说明" : p.rules_name),
              
            ),
            isOv
              ? h("div", { style: { marginTop: "8px", fontSize: "12.5px", lineHeight: 1.6, color: "var(--dsw-alias-label-secondary)" } },
                  p.overview && p.overview.summary ? h("div", null, h("strong", { style: { color: "var(--dsw-alias-label-primary)" } }, "一句话："), p.overview.summary) : null,
                  p.overview && p.overview.when_to_use ? h("div", null, h("strong", { style: { color: "var(--dsw-alias-label-primary)" } }, "何时使用："), p.overview.when_to_use) : null,
                  p.overview && p.overview.keywords && p.overview.keywords.length ? h("div", { style: { fontSize: "11.5px", marginTop: "2px" } }, "关键词：" + p.overview.keywords.join("、")) : null,
                )
              : h("div", { style: { marginTop: "6px", fontSize: "12.5px", lineHeight: 1.65, color: "var(--dsw-alias-label-primary)" } }, p.content),
            !isOv && p.sql ? h("pre", { style: { margin: "8px 0 0", padding: "8px 10px", borderRadius: "6px", background: "#f8fafc", border: "1px solid rgba(15,23,42,0.06)", fontSize: "11.5px", lineHeight: 1.5, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", whiteSpace: "pre-wrap", overflowX: "auto", color: "#334155" } }, p.sql) : null,
            !isOv && Array.isArray(p.cases) && p.cases.length ? h("div", { style: { marginTop: "6px", display: "flex", flexDirection: "column", gap: "4px" } },
              p.cases.map((c, i) => h("div", { key: i, style: { fontSize: "12px", color: "var(--dsw-alias-label-secondary)" } },
                h("span", { style: { fontWeight: 500, color: "var(--dsw-alias-label-primary)" } }, "· " + c.scene + "："), (c.values || []).join("、"))),
            ) : null,
            h("div", { style: { marginTop: "10px", paddingTop: "9px", borderTop: "1px dashed rgba(15,23,42,0.08)", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
              h("span", { style: { fontSize: "11.5px", color: "var(--dsw-alias-label-tertiary)", flex: 1, minWidth: "200px" }, title: p.rationale || "" },
                proposalTargetText(p) + (p.rationale ? "  ·  理由：" + p.rationale : "")),
              h("button", { type: "button", className: "dv-sub-btn", disabled: props.busy || aiBusy, style: { height: "28px", padding: "0 12px", fontSize: "12px" }, onClick: () => props.onAction({ action: "reject", pendingId: p.pending_id }) }, "驳回"),
              h("button", { type: "button", className: "dv-primary-btn", disabled: props.busy || aiBusy, style: { height: "28px", padding: "0 14px", fontSize: "12px", fontWeight: 500 }, onClick: () => props.onAction({ action: "approve", pendingId: p.pending_id }) }, "批准写入"),
            ),
          );
        }),
      ),
    ) : null,

    h("div", { style: cardBase },
      h("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "12px 16px", borderBottom: (editOv || aiOvOpen) ? "1px solid rgba(15,23,42,0.06)" : "none", flexWrap: "wrap" } },
        h("span", { style: { fontSize: "13.5px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, isTable ? "表概述" : "数据源概述"),
        h("span", { style: { display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "11px", padding: "2px 8px", borderRadius: "10px", background: ready ? "rgba(34,197,94,0.1)" : "rgba(148,163,184,0.15)", color: ready ? "#15803d" : "#64748b", fontWeight: 500 } },
          h("span", { style: { width: "5px", height: "5px", borderRadius: "50%", background: ready ? "#22c55e" : "#94a3b8" } }), ready ? "已生效" : "草稿待完善"),
        h("div", { style: { marginLeft: "auto", display: "flex", gap: "8px" } },
          h("button", {
            type: "button", disabled: aiBusy, className: "dv-sub-btn dv-inline-btn",
            style: { height: "28px", padding: "0 12px", fontSize: "12px", fontWeight: 500, lineHeight: 1, borderColor: aiOvOpen ? "rgba(59,130,246,0.4)" : undefined, background: aiOvOpen ? "#eff6ff" : undefined, color: aiOvOpen || ovAiBusy ? "#2563eb" : undefined },
            title: hasOvContent ? "粘贴一段说明资料或要求，让 AI 结合现有概述帮你优化（先出提案，确认后才生效）" : "粘贴一段说明资料或要求，让 AI 帮你总结成概述",
            onClick: () => { setEditOv(false); setAiOvOpen(!aiOvOpen); },
          }, ovAiBusy ? "AI 整理中…" : (hasOvContent ? "✦ 让 AI 优化" : "✦ AI 生成概述")),
          h("button", {
            type: "button", className: "dv-sub-btn dv-inline-btn",
            style: { height: "28px", padding: "0 12px", fontSize: "12px", lineHeight: 1 },
            onClick: () => { setAiOvOpen(false); if (!editOv) fillOvForm(); setEditOv(!editOv); },
          }, editOv ? "取消编辑" : (hasOvContent ? "手动微调" : "手动填写")),
        ),
      ),

      aiOvOpen ? h("div", { style: { padding: "14px 16px 15px", background: "#f8fbff", borderBottom: "1px solid rgba(15,23,42,0.06)" } },
        h("div", { style: { fontSize: "12.5px", fontWeight: 600, color: "#1e3a8a", marginBottom: "8px", display: "flex", alignItems: "center", gap: "8px" } },
          h("span", null, hasOvContent ? ("粘贴说明或要求，让 AI 帮你优化" + (isTable ? "这张表的" : "这个数据源的") + "概述") : "粘贴一段资料，让 AI 帮你总结概述"),
          h("button", { type: "button", onClick: () => setAiOvOpen(false), style: { marginLeft: "auto", border: 0, background: "transparent", color: "#94a3b8", fontSize: "16px", cursor: "pointer", lineHeight: 1 } }, "×"),
        ),
        h("textarea", {
          rows: 5, value: aiOvText, disabled: ovAiBusy,
          placeholder: hasOvContent
            ? ("直接把说明文档、业务背景、聊天记录或你的要求粘贴到这里，例如：「" + (isTable ? "这张表是给渠道运营看的，重点看大促成交和退款；统计成交时要排除内部测试店铺" : "这个库主要给财务和销售团队看，日常经营分析优先看这几个主题，测试数据仅用于演示") + "」——AI 会结合现有概述和这段内容重新提炼，只改概述、不动规则")
            : "直接粘贴一大段说明文档、字段笔记或你的要求，AI 会帮你提炼成：一句话概述、适用场景、不适用场景和检索关键词…",
          onChange: (e) => setAiOvText(e.target.value),
          style: { width: "100%", boxSizing: "border-box", border: "1px solid rgba(59,130,246,0.24)", borderRadius: "9px", padding: "10px 12px", fontSize: "12.5px", lineHeight: 1.65, background: "#fff", color: "#0f172a", outline: "none", resize: "vertical", fontFamily: "inherit" },
        }),
        h("div", { style: { display: "flex", alignItems: "center", marginTop: "10px", gap: "8px", flexWrap: "wrap" } },
          h("span", { style: { fontSize: "11.5px", color: "#64748b", flex: 1, minWidth: "180px" } }, "生成后放入下方「待确认提案」，你点「批准写入」后才覆盖生效"),
          (isTable && aiOvText.trim().length < 2) ? h("button", {
            type: "button", disabled: aiBusy,
            onClick: () => props.onAction({ action: "ai_parse", aiTag: "overview_optimize", overviewOnly: true, useSchema: true, text: "", instruction: "用户要求仅参考当前字段结构生成概述（只输出概述，不生成规则）" }),
            style: { border: 0, background: "transparent", color: "#2563eb", fontSize: "11.5px", cursor: "pointer", padding: "4px 4px" },
            title: "没材料粘贴时，也可让 AI 仅参考字段结构生成概述",
          }, "或参考字段结构生成") : null,
          h("button", {
            type: "button", className: "dv-primary-btn", disabled: aiBusy || aiOvText.trim().length < 2,
            style: { height: "30px", padding: "0 14px", fontSize: "12px", fontWeight: 600, borderRadius: "8px" },
            onClick: () => props.onAction({
              action: "ai_parse", aiTag: "overview_optimize", overviewOnly: true, useSchema: false,
              text: aiOvText.trim(),
              instruction: hasOvContent
                ? "用户明确要求基于粘贴的资料/提示词优化更新当前概述（保留原有仍准确的内容并融合新材料）"
                : "用户明确要求基于粘贴的资料/提示词生成完整概述",
            }),
          }, ovAiBusy ? "AI 正在总结…" : "AI 总结成概述"),
        ),
      ) : null,
      editOv
        ? h("div", { style: { padding: "14px 16px 16px" } },
            h("div", { style: { display: "grid", gridTemplateColumns: isTable ? "1fr 1fr" : "1fr", gap: "10px" } },
              h("div", null, h("span", { style: lblStyle }, "一句话说明"), h("input", { style: inpStyle, value: ovForm.summary, placeholder: isTable ? "例：线上零售订单主表，记录每笔订单的金额与状态" : "例：零售业务生产库，包含订单、客户、退款核心表", onChange: (e) => setOvForm(Object.assign({}, ovForm, { summary: e.target.value })) })),
              isTable ? h("div", null, h("span", { style: lblStyle }, "数据粒度（可选）"), h("input", { style: inpStyle, value: ovForm.grain, placeholder: "例：一行 = 一笔订单", onChange: (e) => setOvForm(Object.assign({}, ovForm, { grain: e.target.value })) })) : null,
            ),
            h("div", { style: { marginTop: "10px" } }, h("span", { style: lblStyle }, "适用场景（什么时候用）"), h("textarea", { rows: 2, style: { ...inpStyle, resize: "vertical" }, value: ovForm.when_to_use, onChange: (e) => setOvForm(Object.assign({}, ovForm, { when_to_use: e.target.value })) })),
            h("div", { style: { marginTop: "10px" } }, h("span", { style: lblStyle }, "不适用场景（什么时候不用，可选）"), h("input", { style: inpStyle, value: ovForm.when_not_to_use, placeholder: isTable ? "例如：查退款明细时不要只用本表" : "例如：正式对外经营汇报不要使用本演示库", onChange: (e) => setOvForm(Object.assign({}, ovForm, { when_not_to_use: e.target.value })) })),
            h("div", { style: { marginTop: "10px" } }, h("span", { style: lblStyle }, "检索关键词（逗号分隔，帮 AI 更快找到它）"), h("input", { style: inpStyle, value: ovForm.keywordsText, placeholder: isTable ? "订单, 成交额, 客单价" : "零售, 销售, 经营分析", onChange: (e) => setOvForm(Object.assign({}, ovForm, { keywordsText: e.target.value })) })),
            h("div", { style: { marginTop: "12px", textAlign: "right" } },
              h("button", {
                type: "button", className: "dv-primary-btn", style: { height: "30px", fontSize: "12.5px" }, disabled: props.busy,
                onClick: () => {
                  const payload = { summary: ovForm.summary, when_to_use: ovForm.when_to_use, keywords: ovForm.keywordsText.split(/[,，、]/).map((x) => x.trim()).filter(Boolean) };
                  if (ovForm.when_not_to_use.trim()) payload.when_not_to_use = ovForm.when_not_to_use.trim();
                  if (isTable && ovForm.grain.trim()) payload.grain = ovForm.grain.trim();
                  props.onAction({ action: "save_overview", overview: payload });
                  setEditOv(false);
                },
              }, "保存并立即生效"),
            ),
          )
        : h("div", { style: { padding: "0 16px 15px" } },
            h("div", { style: { fontSize: "14px", fontWeight: 600, color: "var(--dsw-alias-label-primary)", lineHeight: 1.5 } }, ov.summary || "—"),
            h("div", { style: { marginTop: "7px", fontSize: "12.5px", color: "var(--dsw-alias-label-secondary)", lineHeight: 1.6 } },
              h("span", { style: { color: "var(--dsw-alias-label-tertiary)", marginRight: "6px" } }, "适用场景"), ov.when_to_use || "—"),
            ov.when_not_to_use ? h("div", { style: { marginTop: "4px", fontSize: "12.5px", color: "#b45309", lineHeight: 1.6 } },
              h("span", { style: { color: "#d97706", marginRight: "6px" } }, "不适用"), ov.when_not_to_use) : null,
            ov.grain ? h("div", { style: { marginTop: "4px", fontSize: "12px", color: "var(--dsw-alias-label-tertiary)" } }, "粒度：" + ov.grain) : null,
            Array.isArray(ov.keywords) && ov.keywords.length
              ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "10px" } }, ov.keywords.map((k) => h("span", { key: k, style: { fontSize: "11px", padding: "2px 8px", borderRadius: "6px", background: "rgba(148,163,184,0.13)", color: "#475569" } }, k)))
              : null,
          ),
    ),

    props.overviewExtra || null,

    h("div", { style: cardBase },
      h("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "12px 16px", borderBottom: "1px solid rgba(15,23,42,0.06)", flexWrap: "wrap" } },
        h("span", { style: { fontSize: "13.5px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, "生效规则"),
        h("span", { style: { fontSize: "12px", color: "var(--dsw-alias-label-tertiary)" } }, rules.length + " 条"),
        h("button", { type: "button", className: "dv-sub-btn", style: { marginLeft: "auto", height: "28px", fontSize: "12px", fontWeight: 500, display: "inline-flex", alignItems: "center", lineHeight: 1 }, onClick: () => { setShowManual(!showManual); } }, showManual ? "收起" : "+ 新增规则"),
      ),

      showManual ? h("div", { style: { margin: "12px 16px 6px", padding: "14px 16px", borderRadius: "12px", background: "#f8fafc", border: "1px solid rgba(15,23,42,0.08)" } },
        h("div", { style: { display: "grid", gridTemplateColumns: "210px minmax(0, 1fr)", gap: "12px", alignItems: "start" } },
          h(KindSelect, { label: "规则类型", value: ruleForm.kind, onChange: (k) => setRuleForm(Object.assign({}, ruleForm, { kind: k })) }),
          h("div", null,
            h("span", { style: lblStyle }, "规则名称"),
            h("input", { style: Object.assign({}, inpStyle, { height: "32px", padding: "6px 10px", background: "#fff" }), placeholder: "例如：剔除测试订单 / 暗号使用约定", value: ruleForm.rules_name, onChange: (e) => setRuleForm(Object.assign({}, ruleForm, { rules_name: e.target.value })) }),
          ),
        ),
        h("div", { style: { marginTop: "10px" } },
          h("span", { style: lblStyle }, "规则内容（AI 执行时会严格遵守）"),
          h("textarea", { rows: 3, style: Object.assign({}, inpStyle, { background: "#fff", resize: "vertical", lineHeight: 1.6 }), placeholder: "写清楚什么条件下、必须做什么或不能做什么", value: ruleForm.content, onChange: (e) => setRuleForm(Object.assign({}, ruleForm, { content: e.target.value })) }),
        ),
        (ruleForm.kind === "示例 SQL" || ruleForm.sql) ? h("div", { style: { marginTop: "10px" } },
          h("span", { style: lblStyle }, "SQL 代码" + (ruleForm.kind === "示例 SQL" ? "（示例 SQL 类型必填）" : "（可选）")),
          h("textarea", { rows: 3, style: Object.assign({}, inpStyle, { background: "#0f172a", color: "#e2e8f0", fontFamily: "ui-monospace, Menlo, monospace", fontSize: "12px", lineHeight: 1.6, resize: "vertical" }), placeholder: "SELECT ... FROM ... WHERE ...", value: ruleForm.sql, onChange: (e) => setRuleForm(Object.assign({}, ruleForm, { sql: e.target.value })) }),
        ) : h("div", { style: { marginTop: "6px" } },
          h("button", { type: "button", onClick: () => setRuleForm(Object.assign({}, ruleForm, { sql: " " })), style: { border: 0, background: "transparent", color: "#2563eb", fontSize: "11.5px", cursor: "pointer", padding: "2px 0", display: "inline-flex", alignItems: "center" } }, "+ 附带 SQL 代码（可选）"),
        ),
        h("div", { style: { display: "flex", alignItems: "center", marginTop: "12px", gap: "8px" } },
          h("span", { style: { fontSize: "11.5px", color: "var(--dsw-alias-label-tertiary)" } }, "规则类型默认「业务规则」，也可自定义命名"),
          h("div", { style: { marginLeft: "auto", display: "flex", gap: "8px" } },
            h("button", { type: "button", className: "dv-sub-btn", style: { height: "30px", padding: "0 12px", fontSize: "12px" }, onClick: () => setShowManual(false) }, "取消"),
            h("button", {
              type: "button", className: "dv-primary-btn", disabled: props.busy || !ruleForm.rules_name.trim() || !ruleForm.content.trim(), style: { height: "30px", padding: "0 14px", fontSize: "12px" },
              onClick: () => {
                const cmd = { action: "add_rule", kind: ruleForm.kind.trim() || "业务规则", rules_name: ruleForm.rules_name.trim(), content: ruleForm.content.trim(), origin: ruleForm.origin };
                if (ruleForm.sql.trim()) cmd.sql = ruleForm.sql.trim();
                props.onAction(cmd);
                setRuleForm({ kind: ruleForm.kind.trim() || "业务规则", rules_name: "", content: "", sql: "", origin: "business" });
                setShowManual(false);
              },
            }, "保存立即生效"),
          ),
        ),
      ) : null,

      kinds.length > 1 ? h("div", { style: { display: "flex", alignItems: "center", gap: "6px", padding: "10px 16px 2px", flexWrap: "wrap" } },
        h("button", { type: "button", onClick: () => setKindFilter(""), style: { height: "24px", padding: "0 9px", borderRadius: "12px", border: "1px solid " + (kindFilter === "" ? "rgba(59,130,246,0.4)" : "rgba(15,23,42,0.1)"), background: kindFilter === "" ? "#eff6ff" : "#fff", color: kindFilter === "" ? "#2563eb" : "#64748b", fontSize: "11.5px", cursor: "pointer" } }, "全部 " + rules.length),
        kinds.map((k) => h("button", { type: "button", key: k, onClick: () => setKindFilter(kindFilter === k ? "" : k), style: { height: "24px", padding: "0 9px", borderRadius: "12px", border: "1px solid " + (kindFilter === k ? "rgba(59,130,246,0.4)" : "rgba(15,23,42,0.1)"), background: kindFilter === k ? "#eff6ff" : "#fff", color: kindFilter === k ? "#2563eb" : "#64748b", fontSize: "11.5px", cursor: "pointer" } }, k + " " + rules.filter((r) => String(r.kind || "业务规则") === k).length)),
      ) : null,

      h("div", { style: { padding: "6px 16px 10px" } },
        rules.length === 0
          ? h("div", { style: { padding: "16px 4px 12px", fontSize: "12.5px", color: "var(--dsw-alias-label-tertiary)", textAlign: "center", lineHeight: 1.7 } },
              "还没有正式规则。推荐直接在上方粘贴业务说明点「AI 解析」，或点右上角「+ 新增规则」。")
          : visibleRules.map((r) => {
              const rid = r.rules_id;
              const isEditing = !!(editingRule && editingRule.id === rid);
              if (isEditing) {
                return h("div", { key: rid, style: { margin: "10px 0", padding: "13px 14px", borderRadius: "11px", background: "#f8fbff", border: "1.5px solid rgba(59,130,246,0.42)", boxShadow: "0 2px 8px rgba(59,130,246,0.06)" } },
                  h("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" } },
                    h("span", { style: { fontSize: "11.5px", fontWeight: 600, color: "#fff", background: "#3b82f6", borderRadius: "5px", padding: "1px 7px" } }, "编辑 #" + rid),
                    h("span", { style: { fontSize: "11.5px", color: "#2563eb" } }, "修改后保留原编号，保存即刻对所有新会话生效"),
                  ),
                  h("div", { style: { display: "grid", gridTemplateColumns: "170px 1fr", gap: "10px" } },
                    h(KindSelect, { label: "规则类型", value: editingRule.kind, onChange: (k) => setEditingRule(Object.assign({}, editingRule, { kind: k })) }),
                    h("div", null,
                      h("span", { style: lblStyle }, "规则名称"),
                      h("input", { style: Object.assign({}, inpStyle, { background: "#fff", height: "32px", padding: "5px 10px" }), value: editingRule.rules_name, onChange: (e) => setEditingRule(Object.assign({}, editingRule, { rules_name: e.target.value })) }),
                    ),
                  ),
                  h("div", { style: { marginTop: "9px" } },
                    h("span", { style: lblStyle }, "规则内容"),
                    h("textarea", { rows: 2, style: Object.assign({}, inpStyle, { background: "#fff", resize: "vertical", lineHeight: 1.6 }), value: editingRule.content, onChange: (e) => setEditingRule(Object.assign({}, editingRule, { content: e.target.value })) }),
                  ),
                  editingRule.hasSqlField ? h("div", { style: { marginTop: "10px" } },
                    h("div", { style: { display: "flex", alignItems: "center", marginBottom: "5px" } },
                      h("span", { style: { fontSize: "11.5px", fontWeight: 600, fontFamily: "ui-monospace, Menlo, monospace", color: "#334155", background: "#e2e8f0", borderRadius: "4px", padding: "1px 6px" } }, "SQL"),
                      h("span", { style: { fontSize: "11px", color: "#64748b", marginLeft: "7px" } }, "可直接编辑 SQL 代码（只读 SELECT 查询）"),
                      editingRule.kind !== "示例 SQL" ? h("button", { type: "button", style: { marginLeft: "auto", border: 0, background: "transparent", fontSize: "11px", color: "#64748b", cursor: "pointer" }, onClick: () => setEditingRule(Object.assign({}, editingRule, { sql: "", hasSqlField: false })) }, "移除 SQL") : null,
                    ),
                    h("textarea", {
                      rows: 4, value: editingRule.sql, spellCheck: false, className: "dv-sql-editor",
                      placeholder: "SELECT ... FROM ... WHERE ...",
                      onChange: (e) => setEditingRule(Object.assign({}, editingRule, { sql: e.target.value })),
                      style: { width: "100%", boxSizing: "border-box", background: "#0f172a", color: "#e2e8f0", border: "1px solid #1e293b", borderRadius: "8px", padding: "10px 12px", fontSize: "12.5px", lineHeight: 1.65, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", resize: "vertical", outline: "none" },
                    }),
                  ) : h("div", { style: { marginTop: "6px" } },
                    h("button", { type: "button", style: { border: 0, background: "transparent", color: "#2563eb", fontSize: "11.5px", cursor: "pointer", padding: "2px 0" }, onClick: () => setEditingRule(Object.assign({}, editingRule, { hasSqlField: true })) }, "+ 给这条规则添加 SQL 代码模板"),
                  ),
                  h("div", { style: { display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "12px" } },
                    h("button", { type: "button", className: "dv-sub-btn", style: { height: "30px", padding: "0 12px", fontSize: "12px", background: "#fff" }, onClick: () => setEditingRule(null) }, "取消"),
                    h("button", {
                      type: "button", className: "dv-primary-btn", style: { height: "30px", padding: "0 15px", fontSize: "12px" },
                      disabled: props.busy || !editingRule.rules_name.trim() || !editingRule.content.trim() || (editingRule.kind === "示例 SQL" && !editingRule.sql.trim()),
                      onClick: () => {
                        props.onAction({ action: "update_rule", targetId: rid, kind: editingRule.kind.trim() || "业务规则", rules_name: editingRule.rules_name.trim(), content: editingRule.content.trim(), origin: editingRule.origin || "business", sql: editingRule.hasSqlField ? editingRule.sql.trim() : "" });
                        setEditingRule(null);
                      },
                    }, "保存修改"),
                  ),
                );
              }
              return h("div", { key: rid, className: "dv-rule-item", style: { padding: "11px 2px", borderBottom: "1px solid rgba(15,23,42,0.055)" } },
                h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
                  h("span", { style: { fontSize: "11.5px", fontWeight: 600, fontFamily: "ui-monospace, Menlo, monospace", color: "#64748b", background: "#f1f5f9", borderRadius: "5px", padding: "1px 6px" } }, "#" + rid),
                  dpKindTag(r.kind || "业务规则"),
                  h("span", { style: { fontSize: "13px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, r.rules_name),
                  
                  h("div", { style: { marginLeft: "auto", display: "flex", alignItems: "center", gap: "4px" } },
                    h("button", { type: "button", title: "编辑这条规则", onClick: () => setEditingRule({ id: rid, kind: r.kind || "业务规则", rules_name: r.rules_name || "", content: r.content || "", sql: r.sql || "", origin: r.origin || "business", hasSqlField: !!r.sql || r.kind === "示例 SQL" }), style: { border: 0, borderRadius: "6px", background: "transparent", color: "#2563eb", fontSize: "11.5px", padding: "2px 7px", cursor: "pointer" } }, "编辑"),
                    h(ConfirmDeleteBtn, { onConfirm: () => props.onAction({ action: "delete_rule", rulesId: rid }) }),
                  ),
                ),
                h("div", { style: { marginTop: "6px", fontSize: "12.5px", lineHeight: 1.65, color: "var(--dsw-alias-label-secondary, #334155)", whiteSpace: "pre-wrap" } }, r.content),
                r.sql ? h("pre", { style: { margin: "7px 0 0", padding: "8px 10px", borderRadius: "7px", background: "#f8fafc", border: "1px solid rgba(15,23,42,0.06)", fontSize: "11.5px", lineHeight: 1.55, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", whiteSpace: "pre-wrap", overflowX: "auto", color: "#334155" } }, r.sql) : null,
                Array.isArray(r.cases) && r.cases.length ? h("div", { style: { marginTop: "6px", display: "flex", flexDirection: "column", gap: "3px" } },
                  r.cases.map((c, i) => h("div", { key: i, style: { fontSize: "12px", color: "var(--dsw-alias-label-secondary)" } },
                    h("span", { style: { fontWeight: 500, color: "var(--dsw-alias-label-primary)" } }, "· " + c.scene + "："), (c.values || []).join("、"))),
                ) : null,
              );
            }),
      ),
    ),
  );
}

const DEFAULT_PRESET_TAGS = ["订单", "客户", "财务", "商品", "营销", "供应链", "运营", "用户", "人力", "风控"];
function cleanTagTokens(text) {
  return String(text || "").split(/[,，]+/).map((s) => s.trim()).filter(Boolean).map((s) => s.slice(0, 20));
}
/* PURE_FACET_UTILS_START */
const FACET_TAG_GROUPS = [
  { key: "num", label: "数字开头" },
  { key: "alpha", label: "字母开头" },
  { key: "cjk", label: "汉字开头" },
  { key: "other", label: "其它" },
];
function classifyTagGroupKey(label) {
  const s = String(label || "").trim();
  if (!s) return "other";
  const code = s.charCodeAt(0);
  if ((code >= 48 && code <= 57) || (code >= 0xff10 && code <= 0xff19)) return "num";
  if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 0xff21 && code <= 0xff3a) || (code >= 0xff41 && code <= 0xff5a)) return "alpha";
  if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) return "cjk";
  return "other";
}
function sortFacetItems(arr, sortCfg) {
  const list = Array.isArray(arr) ? arr.slice() : [];
  const by = sortCfg && sortCfg.by === "count" ? "count" : "name";
  const dir = sortCfg && sortCfg.dir === "desc" ? "desc" : "asc";
  list.sort((a, b) => {
    const tie = String(a.label).localeCompare(String(b.label), "zh-CN", { numeric: true, sensitivity: "base" });
    if (by === "count") {
      const ca = Number(a.count) || 0, cb = Number(b.count) || 0;
      if (ca !== cb) return dir === "desc" ? cb - ca : ca - cb;
      return tie;
    }
    return dir === "desc" ? -tie : tie;
  });
  return list;
}
const BROWSE_RESIZER_W = 13;
const BROWSE_MIN_DETAIL_W = 380;
function computeBrowseLayout(panelW, pref) {
  const w = Math.max(0, Number(panelW) || 1000);
  const p = pref || {};
  const clamp = (v, lo, hi, dflt) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, n)) : dflt; };
  const showFacet = w >= 1060;
  const minF = 128, minS = 196, minT = 180;
  const resizers = showFacet ? BROWSE_RESIZER_W * 3 : BROWSE_RESIZER_W * 2;
  const budgetLeft = w - BROWSE_MIN_DETAIL_W - resizers;
  const dF = showFacet ? clamp(p.facet, minF, 230, 164) : 0;
  const dS = clamp(p.src, minS, 360, 252);
  const dT = clamp(p.tbl, minT, 330, 220);
  const sumD = dF + dS + dT;
  const minSum = (showFacet ? minF : 0) + minS + minT;
  let f = dF, s = dS, t = dT, tooNarrow = false;
  if (sumD > budgetLeft) {
    if (budgetLeft >= minSum) {
      // 精确扣减多余像素：只在各列可缩余量（不低于最小宽度）内轮流扣减，绝不重复扣减或扣破下限
      let toCut = Math.max(0, sumD - budgetLeft);
      while (toCut > 0.001) {
        let cutAny = false;
        if (t > minT) { const d = Math.min(1, t - minT, toCut); t = Math.round((t - d) * 10) / 10; toCut -= d; cutAny = true; if (toCut <= 0.001) break; }
        if (s > minS) { const d = Math.min(1, s - minS, toCut); s = Math.round((s - d) * 10) / 10; toCut -= d; cutAny = true; if (toCut <= 0.001) break; }
        if (showFacet && f > minF) { const d = Math.min(1, f - minF, toCut); f = Math.round((f - d) * 10) / 10; toCut -= d; cutAny = true; }
        if (!cutAny) break;
      }
    } else {
      f = showFacet ? minF : 0; s = minS; t = minT;
      tooNarrow = true;
    }
  }
  const leftSum = f + s + t;
  const detailW = Math.max(BROWSE_MIN_DETAIL_W, w - resizers - leftSum);
  const slackMax = Math.max(0, budgetLeft - leftSum);
  return {
    showFacet, facet: f, src: s, tbl: t, detailW, minDetailW: BROWSE_MIN_DETAIL_W,
    resizersW: resizers, tooNarrow,
    maxes: {
      facet: showFacet ? Math.min(230, f + slackMax) : minF,
      src: Math.min(360, s + slackMax),
      tbl: Math.min(330, t + slackMax),
    },
  };
}
/* PURE_FACET_UTILS_END */

function DataVoicePanel(ctx, writer, renderFactorySlot) {
  const t = ctx.locale.bind(NS);
  const Btn = (props) => React.createElement("button", { type: "button", className: props.variant === "primary" ? "dv-primary-btn" : ("dv-sub-btn" + (props.size === "sm" ? " dv-sub-sm" : "")), onClick: props.onClick, disabled: props.disabled, style: props.style, title: props.title }, props.children);
  const TagC = (typeof P !== "undefined" && P && typeof P.Tag === "function") ? P.Tag : ((props) => React.createElement("span", { className: "dv-pill" }, props.children));
  const PillC = (props) => React.createElement("button", { type: "button", className: "dv-cap" + (props.active ? " dv-cap-on" : ""), onClick: props.onClick }, props.children);

  const blankDraft = () => ({
    mode: "local", kind: "local", name: "", autoName: "", visibility: "personal", owner: "current-user",
    rootPath: "", dbSubKind: "sqlite", dbPath: "", pgHost: "127.0.0.1", pgPort: "5432", pgUser: "", pgDatabase: "",
    selectedDbId: "", dbSource: "auto", srvKind: "pg", pgPassword: "", url: "", bqProject: "", bqDataset: "", tags: [],
  });

  const [index, setIndex] = React.useState(() => __dvLastSnapshot || null);
  const [loaded, setLoaded] = React.useState(() => __dvLastSnapshot !== null);
  const [src, setSrc] = React.useState(null);
  const [tbl, setTbl] = React.useState(null);
  const [showForm, setShowForm] = React.useState(false);
  const [showSettings, setShowSettings] = React.useState(false);
  const [credBusy, setCredBusy] = React.useState(false);
  const [cf, setCf] = React.useState({
    fLabel: "", fAppId: "", fAppSecret: "", fBrand: "feishu", showFManual: false,
    gKind: "access-token", gToken: "", gKey: "", gCid: "", gSecret: "", gRefresh: "", showGToken: false,
    impOpen: false, impPlatform: "google", impPath: "", impMode: "import", impLabel: "", showKm: false, kmA: "", kmB: "", kmC: "", kmD: "",
    oCid: "", oSecret: "", showOClient: false,
  });
  const updCf = (patch) => setCf((prev) => Object.assign({}, prev, patch));
  const cs = index && index.credentials ? index.credentials : null;
  const settingsTriedRef = React.useRef(false);
  const pollTimersRef = React.useRef(new Set());
  React.useEffect(() => {
    const timers = pollTimersRef.current;
    return () => { for (const t of timers) clearTimeout(t); timers.clear(); if (linkTimerRef.current) clearTimeout(linkTimerRef.current); };
  }, []);
  // 延迟执行器：组件卸载时统一清理，杜绝卸载后 setState
  const uiLater = (fn, ms) => {
    const t = setTimeout(() => { pollTimersRef.current.delete(t); fn(); }, ms);
    pollTimersRef.current.add(t);
    return t;
  };
  // 统一的快照轮询刷新：在指定延迟点读取 index.json 并更新 UI，组件卸载时统一清理（消除 8 处散落的裸 setTimeout 与硬编码数组）
  const refreshSlotsRef = React.useRef(new Map());
  React.useEffect(() => {
    const slots = refreshSlotsRef.current;
    return () => { for (const t of slots.values()) clearTimeout(t); slots.clear(); };
  }, []);
  const scheduleIndexRefresh = (delays = [900, 2200, 4500, 8000]) => {
    for (const ms of delays) {
      if (refreshSlotsRef.current.has(ms)) continue; // 同槽位已有待执行刷新则合并，杜绝计时器与磁盘读取风暴
      const t = setTimeout(() => {
        refreshSlotsRef.current.delete(ms);
        pollTimersRef.current.delete(t);
        loadIndex(ctx).then((idx) => { if (idx) setIndex((prev) => (prev && prev.generatedAt === idx.generatedAt ? prev : idx)); }).catch(() => {});
      }, ms);
      refreshSlotsRef.current.set(ms, t);
      pollTimersRef.current.add(t);
    }
  };
  const [bqPickedTables, setBqPickedTables] = React.useState(null);
  const [dsCache, setDsCache] = React.useState({});
  React.useEffect(() => {
    const dp = cs && cs.bq && cs.bq.defaultProject ? cs.bq.defaultProject : "";
    if (dp) setDraft((prev) => (prev.bqProject ? prev : Object.assign({}, prev, { bqProject: dp })));
  }, [cs && cs.bq && cs.bq.defaultProject]);
  // bqDefaultPrefill 标记
  React.useEffect(() => {
    if (!cs || !cs.oauthFlow || cs.oauthFlow.status !== "authorizing") return undefined;
    const t = setInterval(() => { loadIndex(ctx).then((idx) => { if (idx) setIndex(idx); }); }, 1200);
    return () => clearInterval(t);
  }, [cs && cs.oauthFlow && cs.oauthFlow.status, ctx]);
  const [formErr, setFormErr] = React.useState("");
  const [saveState, setSaveState] = React.useState("idle");
  const [confirmId, setConfirmId] = React.useState(null);
  const [refreshingTbl, setRefreshingTbl] = React.useState(false);
  const [draft, setDraft] = React.useState(blankDraft);
  const [pickOpen, setPickOpen] = React.useState(false);
  const [scanning, setScanning] = React.useState(false);
  const [linkMeta, setLinkMeta] = React.useState(null);
  const [linkResolving, setLinkResolving] = React.useState(false);
  const [groupMode, setGroupMode] = React.useState("kind");
  const [tableQ, setTableQ] = React.useState("");
  const [viewSrcExtraOpen, setViewSrcExtraOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const lastLinkKeyRef = React.useRef("");
  const linkTimerRef = React.useRef(null);

  const presetTags = (() => {
    const raw = index && typeof index.tagPresets === "string" ? index.tagPresets.trim() : "";
    if (!raw) return DEFAULT_PRESET_TAGS;
    try { const a = JSON.parse(raw); if (Array.isArray(a)) return Array.from(new Set(a.map((x) => String(x).trim()).filter(Boolean).map((x) => x.slice(0, 20)))).slice(0, 60); } catch { }
    return DEFAULT_PRESET_TAGS;
  })();
  const selectedTags = Array.isArray(draft.tags) ? draft.tags : [];
  const allTagChips = presetTags.concat(selectedTags.filter((x) => !presetTags.includes(x)));
  const [tagInputOpen, setTagInputOpen] = React.useState(false);
  const [tagInputText, setTagInputText] = React.useState("");
  const [presetInput, setPresetInput] = React.useState("");
  const [tagRenameFrom, setTagRenameFrom] = React.useState("");
  const [tagRenameTo, setTagRenameTo] = React.useState("");
  const [srcTagAddInputs, setSrcTagAddInputs] = React.useState({});
  const [tagSettingsNotice, setTagSettingsNotice] = React.useState(null);
  const [tagEditBusy, setTagEditBusy] = React.useState(false);
  React.useEffect(() => {
    if (!tagSettingsNotice) return undefined;
    const t = setTimeout(() => setTagSettingsNotice(null), 3600);
    return () => clearTimeout(t);
  }, [tagSettingsNotice]);


  const mountedRef = React.useRef(true);
  const submitSeqRef = React.useRef(0);
  const deleteSeqRef = React.useRef(0);
  React.useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  React.useEffect(() => {
    let alive = true;
    let pulling = false;
    const pull = () => {
      if (pulling || (typeof document !== "undefined" && document.hidden)) return;
      pulling = true;
      loadIndex(ctx).then((idx) => {
        if (!alive) return;
        if (idx) setIndex((prev) => (prev && prev.generatedAt && prev.generatedAt === idx.generatedAt ? prev : idx));
        setLoaded(true);
      }).catch(() => {}).finally(() => { pulling = false; });
    };
    pull();
    const timer = setInterval(pull, 4000);
    return () => { alive = false; clearInterval(timer); };
  }, [ctx]);

  React.useEffect(() => {
    const res = index && index.linkResolution;
    if (!res || !res.url) return;
    const k = res.nonce + ":" + res.url + ":" + (res.ok ? "1" : "0");
    if (lastLinkKeyRef.current === k) return;
    if (draft.mode !== "link" || draft.url.trim() !== res.url.trim()) return;
    lastLinkKeyRef.current = k;
    setLinkResolving(false);
    setLinkMeta(res);
    if (res.ok) setDraft((prev) => ({ ...prev, kind: res.kind || prev.kind, ...fillName(res.title || prev.name || "数据源", prev) }));
  }, [index && index.linkResolution, draft.mode, draft.url]);

  const fs = index && index.feishuSetup ? index.feishuSetup : null;
  React.useEffect(() => {
    if (!fs || fs.status !== "authorizing") return undefined;
    const timer = setInterval(() => { loadIndex(ctx).then((idx) => { if (idx) setIndex(idx); }); }, 1400);
    return () => clearInterval(timer);
  }, [fs && fs.status, ctx]);

  const sources = index && Array.isArray(index.sources) ? index.sources : [];
  const tables = index && Array.isArray(index.tables) ? index.tables : [];
  const tablesBySource = React.useMemo(() => {
    const m = {};
    for (const t of tables) { const k = t.sourceId; if (!m[k]) m[k] = []; m[k].push(t); }
    return m;
  }, [tables]);
  const dbCandidates = index && Array.isArray(index.dbCandidates) ? index.dbCandidates : [];
  const activeSrc = src ? sources.find((s) => s.id === src) || null : null;
  const q = query.trim().toLowerCase();

  const basename = (p) => { let s = String(p || ""); while (s.endsWith("/")) s = s.slice(0, -1); return s.split("/").pop() || s; };
  const homePrefix = (() => {
    for (const s of sources) {
      const p = s.params || {};
      const v = String(p.rootPath || p.dbPath || "");
      if (v.indexOf("/Users/") === 0 || v.indexOf("/home/") === 0) { const parts = v.split("/"); return "/" + parts[1] + "/" + parts[2]; }
    }
    return "~";
  })();
  const normPath = (p) => {
    let s = String(p || "").trim();
    if (s.indexOf("~/") === 0) s = homePrefix + "/" + s.slice(2);
    while (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
    return s;
  };
  const shortenPath = (p) => {
    const s0 = String(p || "");
    const m = s0.indexOf("/Users/") === 0 && s0.split("/").length > 3 ? ("/Users/" + s0.split("/")[2] + "/") : "";
    const s = m ? ("~/" + s0.slice(m.length)) : s0;
    return s.length > 34 ? s.slice(0, 14) + "…" + s.slice(-18) : s;
  };
  const metaSub = (s) => {
    const p = s.params || {};
    if (s.kind === "demo") return "内置演示数据集";
    if (s.kind === "local") return shortenPath(p.rootPath || "");
    if (s.kind === "sqlite") return "SQLite · " + basename(p.dbPath || "");
    if (s.kind === "pg") return "PostgreSQL · " + String(p.host || "127.0.0.1") + ":" + String(p.port || "5432") + (p.database ? " · " + p.database : "");
    if (s.kind === "mysql") return "MySQL/MariaDB · " + String(p.host || "127.0.0.1") + ":" + String(p.port || "3306") + (p.database ? " · " + p.database : "");
    if (s.kind === "clickhouse") return "ClickHouse · " + String(p.host || "127.0.0.1") + ":" + String(p.port || "8123") + (p.database ? " · " + p.database : "");
    if (s.kind === "gws-sheet") return "Google 表格";
    if (s.kind === "bq") return "BigQuery · " + (p.projectId || "");
    if (s.kind === "lark-base") return "飞书多维表格";
    if (s.kind === "lark-sheet") return "飞书电子表格";
    return s.kind;
  };

  const isDigits = (s) => {
    if (!s) return false;
    for (let i = 0; i < s.length; i++) { const code = s.charCodeAt(i); if (code < 48 || code > 57) return false; }
    return true;
  };
  // 防御性过滤已存档案中的空占位列（表头空且没有示例值的 列N）
  const cleanCols = (cols) => (Array.isArray(cols) ? cols : []).filter((c) => {
    const nm = String(c.name || "");
    if (nm.startsWith("列") && isDigits(nm.slice(1)) && (c.sample === undefined || c.sample === null || c.sample === "")) return false;
    return true;
  });

  // 重复接入检测（Requirement 5）
  const findDupLocal = (rootPath) => {
    const rp = normPath(rootPath);
    if (!rp) return null;
    return sources.find((s) => s.kind === "local" && normPath((s.params || {}).rootPath) === rp) || null;
  };
  const defPortOf = (k) => (k === "pg" ? "5432" : (k === "mysql" ? "3306" : (k === "clickhouse" ? "8123" : "")));
  const findDupServer = (kind, host, port, database) => sources.find((s) => {
    if (s.kind !== kind) return false;
    const p = s.params || {};
    return String(p.host || "127.0.0.1") === String(host || "127.0.0.1") && String(p.port || defPortOf(kind)) === String(port || defPortOf(kind)) && String(p.database || "") === String(database || "");
  }) || null;
  const findDupPg = (host, port, database) => findDupServer("pg", host, port, database);
  const findDupSqlite = (dbPath) => {
    const dp = normPath(dbPath);
    if (!dp) return null;
    return sources.find((s) => s.kind === "sqlite" && normPath((s.params || {}).dbPath) === dp) || null;
  };
  const dupForCandidate = (c) => {
    if (c.kind === "pg" || c.kind === "mysql" || c.kind === "clickhouse") return findDupServer(c.kind, c.params && c.params.host, c.params && c.params.port, c.params && c.params.database);
    return findDupSqlite(c.params && c.params.dbPath);
  };
  const draftDbDup = () => {
    if (draft.dbSource === "server") {
      const sk = draft.srvKind || "pg";
      if (sk === "pg" && !(draft.pgDatabase || "").trim()) return null;
      return findDupServer(sk, draft.pgHost, draft.pgPort || defPortOf(sk), draft.pgDatabase);
    }
    if (draft.dbSubKind === "pg") return findDupPg(draft.pgHost, draft.pgPort, draft.pgDatabase);
    return findDupSqlite(draft.dbPath);
  };
  const draftUrlDup = () => {
    const u = draft.url.trim();
    if (!u) return null;
    return sources.find((s) => String((s.params || {}).url || "").trim() === u) || null;
  };
  const draftDupSource = () => {
    if (draft.mode === "local") return findDupLocal(draft.rootPath);
    if (draft.mode === "db") return draftDbDup();
    if (draft.mode === "link") return draftUrlDup();
    return null;
  };

  const fillName = (base, cur) => ({ name: (!cur.name || cur.name === cur.autoName) ? base : cur.name, autoName: base });
  const pickDbCandidate = (c) => {
    if (dupForCandidate(c)) return; // 已接入的数据库不可重复选
    setFormErr("");
    if (c.kind === "pg" || c.kind === "mysql" || c.kind === "clickhouse") {
      const sk = c.kind;
      setDraft((prev) => ({ ...prev, ...fillName(c.name.replace(" (MySQL)", "").replace(" (ClickHouse)", ""), prev), mode: "db", dbSource: "auto", dbSubKind: sk, kind: sk, pgHost: c.params.host || "127.0.0.1", pgPort: String(c.params.port || defPortOf(sk)), pgUser: c.params.user || "", pgDatabase: c.params.database || "", dbPath: "", selectedDbId: c.id }));
    } else {
      setDraft((prev) => ({ ...prev, ...fillName(c.name, prev), mode: "db", dbSource: "auto", dbSubKind: "sqlite", kind: "sqlite", dbPath: c.params.dbPath || "", pgDatabase: "", selectedDbId: c.id }));
    }
  };
  const runDbScan = async () => {
    if (!writer || scanning) return;
    setScanning(true);
    try { if (writer.scan) await writer.scan(); } catch (e) { setScanning(false); return; }
    scheduleIndexRefresh([1500, 3500, 6500, 10000]);
    uiLater(() => setScanning(false), 10000);
  };
  const [testingSrc, setTestingSrc] = React.useState("");
  const testConnSeqRef = React.useRef(0);
  const testConnectionNow = (sourceId) => {
    if (!writer || testingSrc || !writer.probeTest) return;
    const seq = ++testConnSeqRef.current;
    setTestingSrc(sourceId);
    setFormErr("");
    writer.probeTest(sourceId).then(() => scheduleIndexRefresh([800, 1800, 3500, 6000])).catch((e) => {
      if (seq !== testConnSeqRef.current) return;
      setFormErr("连接测试指令发送失败：" + String((e && e.message) || e));
      setTestingSrc("");
    });
    uiLater(() => { if (seq === testConnSeqRef.current) setTestingSrc(""); }, 4500);
  };
  const [detailTab, setDetailTab] = React.useState("data");
  const [viewSrcArchive, setViewSrcArchive] = React.useState(false);
  const [queryModalInfo, setQueryModalInfo] = React.useState(null);
  const [tplSettingsOpen, setTplSettingsOpen] = React.useState(false);
  const [settingsTab, setSettingsTab] = React.useState("cred");
  const [tplOverride, setTplOverride] = React.useState(null);
  const activeTplConfig = tplOverride || resolveQueryTemplate(index && index.queryTemplate);
  const saveTplConfig = async (jsonStr, parsed) => {
    if (!writer || typeof writer.saveQueryTemplate !== "function") throw new Error("配置写入通道不可用");
    await writer.saveQueryTemplate(jsonStr);
    setTplOverride(parsed);
    scheduleIndexRefresh([800, 2000]);
  };
  const [rmTblConfirmId, setRmTblConfirmId] = React.useState(null);
  const [colW, setColW] = React.useState(() => {
    const def = { facet: 164, src: 252, tbl: 220 };
    try { const raw = localStorage.getItem("datavoice:colw:v1"); if (raw) { const j = JSON.parse(raw); return { facet: Math.min(230, Math.max(130, Number(j.facet) || def.facet)), src: Math.min(360, Math.max(205, Number(j.src) || def.src)), tbl: Math.min(330, Math.max(175, Number(j.tbl) || def.tbl)) }; } } catch { }
    return def;
  });
  const [panelW, setPanelW] = React.useState(() => (typeof window !== `undefined` ? Math.max(640, window.innerWidth - 300) : 1100));
  const browseGridRef = React.useRef(null);
  React.useEffect(() => {
    try { localStorage.setItem("datavoice:colw:v1", JSON.stringify(colW)); } catch { }
  }, [colW]);
  React.useEffect(() => {
    const measure = () => { const el = browseGridRef.current; const w = el && el.clientWidth ? el.clientWidth : (window.innerWidth || 1200); setPanelW(Math.round(w)); };
    measure();
    let ro = null;
    try { if (typeof ResizeObserver === `function`) { ro = new ResizeObserver(measure); if (browseGridRef.current) ro.observe(browseGridRef.current); } } catch { }
    window.addEventListener("resize", measure);
    const t = setTimeout(measure, 400);
    return () => { clearTimeout(t); window.removeEventListener("resize", measure); if (ro) ro.disconnect(); };
  }, [sources.length > 0, showForm]);
  const setColWField = (key, val) => setColW((prev) => Object.assign({}, prev, { [key]: val }));
  const [addTblOpen, setAddTblOpen] = React.useState(false);
  const [addTblNames, setAddTblNames] = React.useState("");
  const [addTblPicked, setAddTblPicked] = React.useState([]);
  const [addTblQ, setAddTblQ] = React.useState("");
  const [addTblBusy, setAddTblBusy] = React.useState(false);
  const runDiscoverTables = (sourceId, force) => {
    if (!writer || !writer.profileAction) return;
    setAddTblBusy(true);
    writer.profileAction({ action: "discover_source_tables", sourceId, force: !!force })
      .then(() => scheduleIndexRefresh([800, 2200, 4500, 7000]))
      .catch(() => scheduleIndexRefresh([800]))
      .finally(() => uiLater(() => setAddTblBusy(false), 5000));
  };
  const runAddSelectedTables = (sourceId) => {
    if (!writer || !writer.profileAction || !addTblPicked.length) return;
    setAddTblBusy(true);
    writer.profileAction({ action: "add_selected_tables", sourceId, tableIds: addTblPicked })
      .then(() => { setAddTblPicked([]); setAddTblOpen(false); scheduleIndexRefresh([1000, 2500, 4500]); })
      .catch(() => scheduleIndexRefresh([800]))
      .finally(() => uiLater(() => setAddTblBusy(false), 5000));
  };
  const runAddByNames = (sourceId) => {
    if (!writer || !writer.profileAction || !addTblNames.trim()) return;
    setAddTblBusy(true);
    writer.profileAction({ action: "add_tables_by_name", sourceId, namesText: addTblNames })
      .then(() => { setAddTblNames(""); scheduleIndexRefresh([1200, 3000, 5500]); })
      .catch(() => scheduleIndexRefresh([800]))
      .finally(() => uiLater(() => setAddTblBusy(false), 5000));
  };
  const openSourceQuery = (srcObj) => {
    if (!srcObj) return;
    setQueryModalInfo({ sourceId: srcObj.id, tableId: "", sourceName: srcObj.name || srcObj.id, label: srcObj.name || srcObj.id });
  };
  const runRemoveTable = (tableId) => {
    if (!writer || !writer.profileAction || !viewSrc) return;
    setRmTblConfirmId(null);
    writer.profileAction({ action: "remove_table", sourceId: viewSrc.id, tableId })
      .then(() => { if (wsTable && wsTable.tableId === tableId) setTbl(null); scheduleIndexRefresh([600, 1400, 2600]); })
      .catch((e) => setFormErr("移除表失败：" + String((e && e.message) || e)));
  };
  const [profileUiBusy, setProfileUiBusy] = React.useState(false);
  const [profileAiBusy, setProfileAiBusy] = React.useState(false);
  const [profileAiTag, setProfileAiTag] = React.useState("");
  const lastNoticeAtRef = React.useRef("");
  const profileUiSeqRef = React.useRef(0);
  const profileAiSeqRef = React.useRef(0);
  const profileUiTargetRef = React.useRef(null);
  const profileAiTargetRef = React.useRef(null);
  React.useEffect(() => {
    const n = index && index.profileNotice;
    if (!n || !n.at) return;
    const key = String(n.at) + "|" + String(n.sourceId || "") + "|" + String(n.tableId || "") + "|" + (n.ok ? "1" : "0") + "|" + String(n.message || "");
    if (key === lastNoticeAtRef.current) return;
    lastNoticeAtRef.current = key;
    loadIndex(ctx).then((idx) => { if (idx) setIndex((prev) => (prev && prev.generatedAt === idx.generatedAt ? prev : idx)); }).catch(() => {});
    const targetMatches = (tg) => {
      if (!tg) return true;
      return String(n.sourceId || "") === String(tg.sourceId || "") && String(n.tableId || "") === String(tg.tableId || "");
    };
    if (targetMatches(profileAiTargetRef.current)) { profileAiTargetRef.current = null; setProfileAiBusy(false); setProfileAiTag(""); }
    if (targetMatches(profileUiTargetRef.current)) { profileUiTargetRef.current = null; setProfileUiBusy(false); }
    scheduleIndexRefresh([200, 900, 1800]);
  }, [index && index.profileNotice && (index.profileNotice.at + "|" + (index.profileNotice.sourceId || "") + "|" + (index.profileNotice.tableId || "") + "|" + (index.profileNotice.ok ? "1" : "0") + "|" + (index.profileNotice.message || ""))]);
  const runProfileUiAction = (cmd) => {
    const isAi = cmd && cmd.action === "ai_parse";
    if (!writer || !writer.profileAction) return;
    const seqRef = isAi ? profileAiSeqRef : profileUiSeqRef;
    const targetRef = isAi ? profileAiTargetRef : profileUiTargetRef;
    if (isAi) { if (profileAiBusy) return; setProfileAiBusy(true); setProfileAiTag(cmd.aiTag || "top_parse"); }
    else { if (profileUiBusy) return; setProfileUiBusy(true); }
    const seq = ++seqRef.current;
    targetRef.current = { sourceId: cmd.sourceId || "", tableId: cmd.tableId || "" };
    writer.profileAction(cmd)
      .then(() => scheduleIndexRefresh(isAi ? [2000] : [700, 1600, 3000]))
      .catch((e) => {
        if (seq !== seqRef.current) return;
        setFormErr("档案操作失败：" + String((e && e.message) || e));
        targetRef.current = null;
        if (isAi) { setProfileAiBusy(false); setProfileAiTag(""); }
        else setProfileUiBusy(false);
      })
      .finally(() => uiLater(() => { if (!isAi && seq === seqRef.current) setProfileUiBusy(false); }, 2000));
    if (isAi) uiLater(() => { if (seq === seqRef.current) { targetRef.current = null; setProfileAiBusy(false); setProfileAiTag(""); } }, 120000);
  };
  const refreshOneTable = (sourceId, tableId, silent) => {
    if (!writer || !writer.refreshTable) return;
    if (!silent && refreshingTbl) return;
    if (!silent) setRefreshingTbl(true);
    return writer.refreshTable(sourceId, tableId).then(() => {
      scheduleIndexRefresh([1200, 3000]);
    }).catch((e) => { if (!silent) setFormErr("刷新字段失败：" + String((e && e.message) || e)); }).finally(() => {
      if (!silent) uiLater(() => setRefreshingTbl(false), 2000);
    });
  };

  const triggerLinkResolve = async (u) => {
    const url = String(u || "").trim();
    if (!writer || url.indexOf("http") !== 0) return;
    setLinkResolving(true);
    uiLater(() => { setLinkResolving(false); }, 30000);
    try {
      await writer.resolveLink(url);
      scheduleIndexRefresh([1800, 4000, 7000]);
    } catch (e) { setLinkResolving(false); }
  };
  const onLinkUrlChange = (v) => {
    setDraft((prev) => ({ ...prev, mode: v.trim() ? "link" : prev.mode, url: v }));
    setLinkMeta(null);
    if (linkTimerRef.current) clearTimeout(linkTimerRef.current);
    if (v.trim().indexOf("http") === 0) linkTimerRef.current = uiLater(() => { triggerLinkResolve(v); }, 450);
    else setLinkResolving(false);
  };

  const runFs = async (action, param) => {
    if (!writer || !writer.fsAction) return;
    try {
      await writer.fsAction(action, param || "");
      if (action === "auth" && param) { setLinkMeta(null); }
      scheduleIndexRefresh([1200, 3000, 6000]);
    } catch { /* 飞书授权状态由 index 快照回读刷新 */ }
  };

  const commitDraftTagTokens = (text) => {
    const tokens = cleanTagTokens(text);
    if (!tokens.length) return;
    const cur = Array.isArray(draft.tags) ? draft.tags.slice() : [];
    const nextCur = cur.slice();
    const newForPreset = [];
    let overflow = false;
    for (const t of tokens) {
      if (nextCur.indexOf(t) < 0) {
        if (nextCur.length >= 20) { overflow = true; continue; }
        nextCur.push(t);
      }
      if (presetTags.indexOf(t) < 0 && newForPreset.indexOf(t) < 0) newForPreset.push(t);
    }
    setDraft((prev) => ({ ...prev, tags: nextCur }));
    if (overflow) setFormErr("单个数据源最多挂 20 个标签，已保留前 20 个"); else setFormErr("");
    // 自定义新标签同时追加进全局预设，下次添加源可直接点击
    if (newForPreset.length && writer && writer.saveTagPresets) {
      const nextPreset = presetTags.slice();
      for (const t of newForPreset) if (nextPreset.indexOf(t) < 0 && nextPreset.length < 60) nextPreset.push(t);
      writer.saveTagPresets(nextPreset).then(() => scheduleIndexRefresh([200, 600, 1400])).catch(() => {});
    }
  };

  const submitSource = async () => {
    if (!writer) return;
    const cand = buildDraftCandidate();
    if (!cand) { setFormErr("请先在三栏中选择或填写一项数据源"); return; }
    const dup = draftDupSource();
    if (dup) { setFormErr("该数据源已接入为「" + (dup.name || dup.id) + "」，无需重复添加"); return; }
    const id = "src-" + Date.now().toString(36);
    const params = Object.assign({}, cand.params);
    const kind = cand.kind;
    if (kind === "bq" && Array.isArray(bqPickedTables)) {
      if (!bqPickedTables.length) { setFormErr("请至少勾选一张要同步的表"); return; }
      params.tables = JSON.stringify(bqPickedTables);
    }
    const autoName = params.database || params.projectId || basename(params.dbPath || params.rootPath || "") || (linkMeta && linkMeta.title) || id;
    const entry = {
      id, kind, name: draft.name.trim() || autoName,
      visibility: draft.visibility, owner: draft.owner.trim() || "current-user", params,
      tags: selectedTags.slice(), createdAt: new Date().toISOString(),
    };
    setSaveState("saving"); setFormErr("");
    const opSeq = ++submitSeqRef.current;
    const prevNoticeAt = (index && index.sourceActionNotice && index.sourceActionNotice.at) || "";
    try {
      const reqNonce = await writer.sourceConfigAction({ action: "add_source", source: entry });
      let found = false;
      for (let i = 0; i < 25; i++) {
        await new Promise((r) => setTimeout(r, 350));
        if (!mountedRef.current || opSeq !== submitSeqRef.current) return;
        const idx = await loadIndex(ctx).catch(() => null);
        if (idx) {
          if (!mountedRef.current || opSeq !== submitSeqRef.current) return;
          setIndex((prev) => (prev && prev.generatedAt === idx.generatedAt ? prev : idx));
          if (Array.isArray(idx.sources) && idx.sources.some((x) => x.id === entry.id)) { found = true; break; }
          
          const n = idx.sourceActionNotice;
          if (n && n.action === "add_source" && n.ok === false && (n.nonce ? n.nonce === reqNonce : (reqNonce === undefined && n.at !== prevNoticeAt))) throw new Error(n.message || "保存数据源失败");
        }
      }
      if (!found) throw new Error("保存超时（后台未确认写入），请重试");
      if (!mountedRef.current || opSeq !== submitSeqRef.current) { if (mountedRef.current) scheduleIndexRefresh([800]); return; }
      setSaveState("saved"); setShowForm(false);
      setSrc(entry.id); setTbl(null); setFacet("all");
      setDraft(blankDraft());
      setLinkMeta(null);
      setBqPickedTables(null);
      setTagInputOpen(false); setTagInputText("");
      scheduleIndexRefresh([800, 2000, 4000, 7000, 11000]);
      uiLater(() => setSaveState("idle"), 3500);
    } catch (error) {
      if (!mountedRef.current || opSeq !== submitSeqRef.current) return;
      setSaveState("idle");
      setFormErr(t("saveFail") + ((error && error.message) ? error.message : String(error)));
    }
  };
  const deleteSource = async (id) => {
    if (!writer) return;
    if (confirmId !== id) { setConfirmId(id); uiLater(() => setConfirmId((c) => (c === id ? null : c)), 3500); return; }
    setConfirmId(null);
    const opSeq = ++deleteSeqRef.current;
    try {
      const reqNonce = await writer.sourceConfigAction({ action: "delete_source", sourceId: id });
      for (let i = 0; i < 25; i++) {
        await new Promise((r) => setTimeout(r, 350));
        if (!mountedRef.current || opSeq !== deleteSeqRef.current) return;
        const idx = await loadIndex(ctx).catch(() => null);
        if (idx) {
          if (!mountedRef.current || opSeq !== deleteSeqRef.current) return;
          setIndex((prev) => (prev && prev.generatedAt === idx.generatedAt ? prev : idx));
          if (!Array.isArray(idx.sources) || !idx.sources.some((x) => x.id === id)) {
            if (src === id) { setSrc(null); setTbl(null); }
            scheduleIndexRefresh([800, 2000, 4000]);
            return;
          }
          const n = idx.sourceActionNotice;
          if (n && n.action === "delete_source" && n.ok === false && n.nonce && n.nonce === reqNonce) throw new Error(n.message || "删除失败");
        }
      }
      if (mountedRef.current && opSeq === deleteSeqRef.current) setFormErr("移除超时，请稍后刷新查看");
    } catch (error) { if (mountedRef.current && opSeq === deleteSeqRef.current) setFormErr(t("saveFail") + ((error && error.message) ? error.message : String(error))); }
  };

  const small = { fontSize: "12px", color: "var(--dsw-alias-label-tertiary, #94a3b8)" };
  // 过滤与多维度分组（归属 / 类型 / 标签）
  const [facet, setFacet] = React.useState("all");
  const [facetQ, setFacetQ] = React.useState('');
  const [facetSort, setFacetSort] = React.useState(() => {
    try { const raw = localStorage.getItem('datavoice:facetSort:v1'); if (raw) { const j = JSON.parse(raw); if (j && (j.by === 'name' || j.by === 'count') && (j.dir === 'asc' || j.dir === 'desc')) return j; } } catch { }
    return { by: 'name', dir: 'asc' };
  });
  const [tagGroupCollapsed, setTagGroupCollapsed] = React.useState(() => {
    try { const raw = localStorage.getItem('datavoice:tagGroupsCollapsed:v1'); if (raw) { const j = JSON.parse(raw); if (j && typeof j === 'object' && !Array.isArray(j)) return j; } } catch { }
    return {};
  });
  const changeFacetSort = (by) => {
    setFacetSort((prev) => {
      const next = prev.by === by ? { by, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { by, dir: by === 'count' ? 'desc' : 'asc' };
      try { localStorage.setItem('datavoice:facetSort:v1', JSON.stringify(next)); } catch { }
      return next;
    });
  };
  const toggleTagGroupCollapsed = (gk) => {
    setTagGroupCollapsed((prev) => {
      const next = Object.assign({}, prev, { [gk]: !prev[gk] });
      try { localStorage.setItem('datavoice:tagGroupsCollapsed:v1', JSON.stringify(next)); } catch { }
      return next;
    });
  };
  const [pvKey, setPvKey] = React.useState("");
  const [pvBusy, setPvBusy] = React.useState(false);
  const pvReqSeqRef = React.useRef(0);
  const [pvSelTableId, setPvSelTableId] = React.useState("");
  const [pvSearch, setPvSearch] = React.useState("");
  const [pvNameWrap, setPvNameWrap] = React.useState(false);
  const pvColWidthsRef = React.useRef({});
  const [pvLoadingTable, setPvLoadingTable] = React.useState("");
  const [pvTableErrs, setPvTableErrs] = React.useState({});
  const pvReqGuardRef = React.useRef({});
  const previewAskedRef = React.useRef(new Map());
  const autoSampleBusyRef = React.useRef(false);
  const [sampleFetchVer, setSampleFetchVer] = React.useState(0);

  const buildFacets = () => {
    const mk = (key, label, match) => ({ key, label, match, count: sources.filter(match).length });
    if (groupMode === "kind") {
      return [
        { key: "all", label: "全部类型", match: () => true, count: sources.length },
        mk("local", "本地文件 / 目录", (s) => s.kind === "local"),
        mk("sqlite", "SQLite", (s) => s.kind === "sqlite"),
        mk("pg", "PostgreSQL", (s) => s.kind === "pg"),
        mk("mysql", "MySQL", (s) => s.kind === "mysql"),
        mk("clickhouse", "ClickHouse", (s) => s.kind === "clickhouse"),
        mk("lark", "飞书表格", (s) => s.kind === "lark-sheet" || s.kind === "lark-base"),
        mk("gws-sheet", "Google 表格", (s) => s.kind === "gws-sheet"),
        mk("demo", "示例数据", (s) => s.kind === "demo"),
      ].filter((d) => d.key === "all" || d.count > 0);
    }
    if (groupMode === "tag") {
      const tags = [];
      for (const s of sources) for (const tg of (s.tags || [])) if (!tags.includes(tg)) tags.push(tg);
      tags.sort();
      const out = [{ key: "all", label: "全部标签", match: () => true, count: sources.length }];
      for (const tg of tags) out.push(mk("tag:" + tg, tg, (s) => (s.tags || []).includes(tg)));
      out.push(mk("__none", "未打标签", (s) => !(s.tags && s.tags.length)));
      return out.filter((d) => d.key === "all" || d.count > 0);
    }
    return [
      { key: "all", label: "全部归属", match: () => true, count: sources.length },
      mk("personal", "个人", (s) => s.visibility !== "shared"),
      mk("shared", "公共", (s) => s.visibility === "shared"),
    ];
  };
  const facetDefs = buildFacets();
  const fq = facetQ.trim().toLowerCase();
  const pinnedFacet = facetDefs.find((d) => d.key === 'all') || null;
  const facetPanelView = (() => {
    const matchQ = (d) => !fq || String(d.label).toLowerCase().includes(fq) || String(d.key || '').toLowerCase().includes(fq);
    if (groupMode !== 'tag') {
      const items = sortFacetItems(facetDefs.filter((d) => d.key !== 'all' && matchQ(d)), facetSort);
      return { mode: 'flat', items };
    }
    const nonTag = (k) => k === 'all' || k === '__none';
    const baseTags = facetDefs.filter((d) => !nonTag(d.key));
    const matched = sortFacetItems(baseTags.filter(matchQ), facetSort);
    const groups = [];
    for (const g of FACET_TAG_GROUPS) {
      const items = [];
      for (const d of matched) if (classifyTagGroupKey(d.label) === g.key) items.push(d);
      if (items.length > 0) groups.push({ key: g.key, label: g.label, items, collapsed: !fq && Boolean(tagGroupCollapsed[g.key]) });
    }
    const tailDef = facetDefs.find((d) => d.key === '__none' && d.count > 0);
    const tailItem = tailDef && matchQ(tailDef) ? tailDef : null;
    return { mode: 'groups', groups, tailItem };
  })();
  const browseLayout = computeBrowseLayout(panelW, colW);
  const activeFacet = facetDefs.find((d) => d.key === facet) || facetDefs[0];

  const filteredSources = sources.filter(activeFacet.match).filter((s) => {
    if (!q) return true;
    if (String(s.name || "").toLowerCase().includes(q)) return true;
    if (metaSub(s).toLowerCase().includes(q)) return true;
    if ((s.tags || []).some((tg) => String(tg).toLowerCase().includes(q))) return true;
    return (tablesBySource[s.id] || []).some((x) => (String(x.displayName || "").toLowerCase().includes(q) || String(x.tableId || "").toLowerCase().includes(q)));
  });

  const viewSrc = (activeSrc && filteredSources.some((s) => s.id === activeSrc.id)) ? activeSrc : (filteredSources[0] || null);
  const wsTables = viewSrc ? tables.filter((x) => x.sourceId === viewSrc.id) : [];
  const wsTable = viewSrc ? (wsTables.find((x) => x.tableId === tbl) || wsTables[0] || null) : null;

  // 未同步表在表列表首次出现时自动建档一次（60 秒窗口内去重）
  const ensureTableSyncedOnce = (sourceId, tableId, isSynced) => {
    if (isSynced || !writer || !writer.refreshTable) return;
    const key = sourceId + "::" + tableId;
    const lastAt = previewAskedRef.current.get(key) || 0;
    if (Date.now() - lastAt < 60000) return;
    previewAskedRef.current.set(key, Date.now());
    writer.refreshTable(sourceId, tableId).then(() => {
      scheduleIndexRefresh([1200, 2600]);
    }).catch(() => { previewAskedRef.current.delete(key); });
  };

  // 已同步表若内存预览缓存为空（如插件重启/热重载后），自动按需静默拉一次 5 行样本（单飞 + 60s 节流，绝不无限重试）
  React.useEffect(() => {
    if (!wsTable || viewSrcArchive || detailTab !== "data" || !writer || !writer.refreshTable) return undefined;
    const hasPv = Array.isArray(wsTable.previewRows) && wsTable.previewRows.length > 0;
    if (hasPv) return undefined;
    const key = wsTable.sourceId + "::" + wsTable.tableId;
    const lastAt = previewAskedRef.current.get(key) || 0;
    if (Date.now() - lastAt < 60000 || autoSampleBusyRef.current) return undefined;
    previewAskedRef.current.set(key, Date.now());
    autoSampleBusyRef.current = true;
    refreshOneTable(wsTable.sourceId, wsTable.tableId, true).finally(() => {
      autoSampleBusyRef.current = false;
      setSampleFetchVer((v) => v + 1);
    });
    return undefined;
  }, [wsTable && (wsTable.sourceId + "::" + wsTable.tableId), Array.isArray(wsTable && wsTable.previewRows) ? wsTable.previewRows.length : -1, viewSrcArchive, detailTab, writer, sampleFetchVer]);
  React.useEffect(() => {
    if (!addTblOpen) return undefined;
    const onDown = (e) => {
      const t = e.target;
      if (t && t.closest && (t.closest(".dv-pull-panel") || t.closest(".dv-add-entry-btn"))) return;
      setAddTblOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [addTblOpen]);
  // 只有「当前源还没有任何已同步表」时才自动静默拉一次表清单（60s 去重）；
  // 已有表的源不在每次点击切换时自动打远端全量拉表 API，避免切源产生大量云端查询与磁盘写入（用户可点「+ 拉取更多表」手动刷新）
  const autoDiscoverRef = React.useRef(new Map());
  React.useEffect(() => {
    if (!viewSrc || !viewSrc.id || (tablesBySource[viewSrc.id] || []).length > 0 || !writer || !writer.profileAction) return;
    const lastAt = autoDiscoverRef.current.get(viewSrc.id) || 0;
    if (Date.now() - lastAt < 60000) return;
    autoDiscoverRef.current.set(viewSrc.id, Date.now());
    writer.profileAction({ action: "discover_source_tables", sourceId: viewSrc.id, silent: true })
      .then(() => scheduleIndexRefresh([1000, 2500]))
      .catch(() => {});
  }, [viewSrc && viewSrc.id, Object.keys(tablesBySource).length]);

  const matchedTablesAcross = q ? tables.filter((x) => {
    return String(x.displayName || "").toLowerCase().includes(q) || String(x.tableId || "").toLowerCase().includes(q)
      || String(x.sourceName || "").toLowerCase().includes(q) || (x.tags || []).some((tg) => String(tg).toLowerCase().includes(q));
  }) : [];

  // 添加页候选预览：计算当前草稿对应的 { kind, params }
  const candKeyOf = (kind, params) => {
    const clean = {};
    for (const k of Object.keys(params || {})) {
      if (/password|passwd|pwd|secret|token|private_key|credential|api_key|apikey/i.test(k)) continue;
      clean[k] = String(params[k]);
    }
    const keys = Object.keys(clean).sort();
    const sorted = {};
    for (const k of keys) sorted[k] = clean[k];
    return JSON.stringify({ kind, params: sorted });
  };
  const buildDraftCandidate = () => {
    if (draft.mode === "local") {
      const rp = draft.rootPath.trim();
      return rp ? { kind: "local", params: { rootPath: rp } } : null;
    }
    if (draft.mode === "db") {
      if (draft.dbSource === "server") {
        const sk = draft.srvKind || "pg";
        const dbn = (draft.pgDatabase || "").trim();
        if (sk === "pg" && !dbn) return null;
        const p = { host: (draft.pgHost || "127.0.0.1").trim(), port: String(draft.pgPort || defPortOf(sk)).trim() };
        if (dbn) p.database = dbn;
        if (draft.pgUser && draft.pgUser.trim()) p.user = draft.pgUser.trim();
        if (draft.pgPassword) p.password = String(draft.pgPassword);
        return { kind: sk, params: p };
      }
      if (draft.dbSubKind === "pg") {
        if (!draft.pgDatabase.trim()) return null;
        const p = { host: (draft.pgHost || "127.0.0.1").trim(), port: String(draft.pgPort || "5432").trim(), database: draft.pgDatabase.trim() };
        if (draft.pgUser && draft.pgUser.trim()) p.user = draft.pgUser.trim();
        return { kind: "pg", params: p };
      }
      return draft.dbPath.trim() ? { kind: "sqlite", params: { dbPath: draft.dbPath.trim() } } : null;
    }
    if (draft.mode === "bq") {
      const pj = (draft.bqProject || "").trim();
      const dsF = (draft.bqDataset || "").trim();
      const bqOptId = (draft.bqOptionId || (cs && cs.bq && cs.bq.activeOptionId) || "").trim();
      return pj ? { kind: "bq", params: Object.assign({ projectId: pj, googleOptionId: bqOptId || "gcloud-adc:default" }, dsF ? { dataset: dsF } : {}) } : null;
    }
    if (draft.mode === "link") {
      const u = draft.url.trim();
      if (!u) return null;
      const known = linkMeta && linkMeta.ok && linkMeta.url === u;
      const kind = known ? (linkMeta.kind || "lark-base") : (u.toLowerCase().includes("google") ? "gws-sheet" : "lark-sheet");
      const p = { url: u };
      if (known && linkMeta.spreadsheetToken) p.spreadsheetToken = linkMeta.spreadsheetToken;
      if (known && linkMeta.appToken) p.appToken = linkMeta.appToken;
      return { kind, params: p };
    }
    return null;
  };
  const curCand = buildDraftCandidate();
  const curCandKey = curCand ? candKeyOf(curCand.kind, curCand.params) : "";
  const candSummaryText = () => {
    if (!curCand) return "尚未选择预览对象";
    if (curCand.kind === "local") return "本地文件 · " + shortenPath(curCand.params.rootPath);
    if (curCand.kind === "sqlite") return "SQLite · " + basename(curCand.params.dbPath);
    if (curCand.kind === "mysql") return "MySQL · " + curCand.params.host + ":" + curCand.params.port + (curCand.params.database ? " · " + curCand.params.database : "");
    if (curCand.kind === "clickhouse") return "ClickHouse · " + curCand.params.host + ":" + curCand.params.port + (curCand.params.database ? " · " + curCand.params.database : "");
    if (curCand.kind === "bq") return "BigQuery · " + curCand.params.projectId;
    if (curCand.kind === "pg") return "PostgreSQL · " + curCand.params.database;
    return (curCand.kind === "gws-sheet" ? "Google 表格 · " : "飞书 · ") + draft.name.trim();
  };

  const lastPvObjRef = React.useRef(index && index.candidatePreview);
  React.useEffect(() => {
    const cp = index && index.candidatePreview;
    if (cp !== lastPvObjRef.current) {
      lastPvObjRef.current = cp;
      if (cp && cp.key === pvKey) setPvBusy(false);
    }
  }, [index && index.candidatePreview, pvKey]);

  // 候选源指纹变化（换项目/换库/换路径）时重置勾选与搜索，杜绝上一个候选的已选表串进新源
  React.useEffect(() => {
    setBqPickedTables(null);
    setPvSearch("");
    setPvSelTableId("");
    setPvLoadingTable("");
    setPvTableErrs({});
    pvColWidthsRef.current = {};
  }, [curCandKey]);

  const requestTableSample = (c, tableId, force) => {
    if (!writer || !writer.previewCandidate || !c || !tableId) return;
    const gKey = candKeyOf(c.kind, c.params) + "|" + tableId;
    const now = Date.now();
    if (!force && pvReqGuardRef.current[gKey] && now - pvReqGuardRef.current[gKey] < 25000) return;
    pvReqGuardRef.current[gKey] = now;
    setPvLoadingTable(tableId);
    setPvTableErrs((prev) => { if (!prev[tableId]) return prev; const n = Object.assign({}, prev); delete n[tableId]; return n; });
    Promise.resolve(writer.previewCandidate(c.kind, c.params, tableId)).then(() => {
      scheduleIndexRefresh([500, 1000, 1800, 3000, 5000, 8000]);
    }).catch(() => {
      setPvLoadingTable((cur) => (cur === tableId ? "" : cur));
    });
    uiLater(() => { setPvLoadingTable((cur) => (cur === tableId ? "" : cur)); }, 25000);
  };

  // 后端按需单表样本返回后：清除 loading 态并记录/清除该表错误信息
  const pvLastLoadedKey = (() => {
    const c0 = index && index.candidatePreview && index.candidatePreview.key === curCandKey ? index.candidatePreview : null;
    const l = c0 && c0.lastLoadedTable;
    return l ? String(c0.updatedAt || "") + "|" + String(l.tableId || "") : "";
  })();
  React.useEffect(() => {
    if (!pvLastLoadedKey) return;
    const c0 = index && index.candidatePreview;
    const l = c0 && c0.lastLoadedTable;
    if (!l || !l.tableId) return;
    setPvLoadingTable((cur) => (cur === l.tableId ? "" : cur));
    if (l.error) setPvTableErrs((prev) => Object.assign({}, prev, { [l.tableId]: String(l.error) }));
    else setPvTableErrs((prev) => { if (!prev[l.tableId]) return prev; const n = Object.assign({}, prev); delete n[l.tableId]; return n; });
  }, [pvLastLoadedKey]);

  // 选中的表若不在首屏已带样本的表里，自动按需只拉这一张表的字段与样本
  React.useEffect(() => {
    if (!showForm || !curCand || !index || !index.candidatePreview) return undefined;
    const c0 = index.candidatePreview;
    if (!c0.ok || c0.key !== curCandKey) return undefined;
    const all = Array.isArray(c0.allTables) && c0.allTables.length ? c0.allTables : (c0.tables || []).map((t) => ({ tableId: t.tableId, displayName: t.displayName }));
    if (!all.length) return undefined;
    const selId = pvSelTableId && all.some((x) => x.tableId === pvSelTableId) ? pvSelTableId : all[0].tableId;
    const loaded = (c0.tables || []).some((t) => t.tableId === selId);
    if (!loaded && pvLoadingTable !== selId && !pvTableErrs[selId]) {
      const timer = setTimeout(() => { requestTableSample(curCand, selId, false); }, 80);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [curCandKey, pvSelTableId, index && index.candidatePreview, pvLoadingTable, showForm]);

  const autoPrevRef = React.useRef({ key: "" });
  const runCandidatePreview = async (candArg, force) => {
    if (!writer || !writer.previewCandidate) return;
    const c = candArg || curCand;
    if (!c) return;
    if (draftDupSource() && !force) return;
    if (!candArg) setFormErr("");
    const k = candKeyOf(c.kind, c.params);
    setPvKey(k); setPvSelTableId(""); setPvTableErrs({}); setPvBusy(true);
    try {
      const seq = ++pvReqSeqRef.current;
      await writer.previewCandidate(c.kind, c.params);
      scheduleIndexRefresh([1200, 2500, 4200, 6500, 9500]);
      uiLater(() => { if (seq === pvReqSeqRef.current) setPvBusy(false); }, 16000);
    } catch (e) { setPvBusy(false); if (!candArg) setFormErr(String((e && e.message) || e)); }
  };

  // 选中/填写后自动预览（无需点按钮）：参数指纹变化后防抖 350ms 自动拉取；链接模式等标题识别成功后自动拉预览
  React.useEffect(() => {
    if (!showForm) return undefined;
    if (!curCand || !curCandKey || draftDupSource()) return undefined;
    if (draft.mode === "link" && !(linkMeta && linkMeta.ok && linkMeta.url === draft.url.trim())) return undefined;
    if (autoPrevRef.current.key === curCandKey) return undefined;
    const timer = setTimeout(() => { autoPrevRef.current.key = curCandKey; void runCandidatePreview(curCand, false); }, 350);
    return () => clearTimeout(timer);
  }, [curCandKey, showForm, draft.mode, linkMeta && linkMeta.ok, linkMeta && linkMeta.url]);
  React.useEffect(() => {
    if (!showForm || draft.mode !== "bq") return undefined;
    const pj = (draft.bqProject || "").trim();
    if (!pj || !/^[A-Za-z0-9:-]+$/.test(pj)) return undefined;
    if (dsCache[pj]) return undefined;
    const timer = uiLater(() => { void runCred({ action: "bq-list-datasets", projectId: pj }); }, 450);
    return () => clearTimeout(timer);
  }, [showForm, draft.mode, draft.bqProject, Object.keys(dsCache).length]);
  React.useEffect(() => {
    const bd = cs && cs.bqDatasets;
    if (!bd || !bd.projectId) return;
    setDsCache((prev) => (prev[bd.projectId] && prev[bd.projectId].join("|") === (bd.datasets || []).join("|")) ? prev : Object.assign({}, prev, { [bd.projectId]: bd.datasets || [] }));
  }, [cs && cs.bqDatasets && cs.bqDatasets.updatedAt]);
  const SourceRow = (s) => {
    const count = (tablesBySource[s.id] || []).length;
    const on = viewSrc && viewSrc.id === s.id;
    return React.createElement("div", {
      key: s.id,
      className: "dv-src-row" + (on ? " dv-src-row-on" : ""),
      title: (s.name || s.id) + ((s.tags && s.tags.length) ? " · " + s.tags.join(" / ") : ""),
      onClick: () => { setSrc(s.id); setTbl(null); setConfirmId(null); setFormErr(""); setViewSrcArchive(true); setAddTblOpen(false); setAddTblPicked([]); setTableQ(""); setViewSrcExtraOpen(false); },
    },
      (() => {
        const pErr = (index && index.probeErrors && index.probeErrors[s.id]) || null;
        const hasProbeInfo = !pErr && s.probeOk !== undefined;
        const color = pErr ? "#ef4444" : (hasProbeInfo || count > 0 ? "#22c55e" : "#94a3b8");
        return React.createElement("span", { title: pErr ? ("连接异常：" + String(pErr.message || "").slice(0, 80)) : (hasProbeInfo ? "连接正常" : "可用"), style: { width: "6px", height: "6px", borderRadius: "50%", background: color, flexShrink: 0 } });
      })(),
      React.createElement("div", { className: "dv-icon-tile", style: { width: "30px", height: "30px", borderRadius: "8px", ...dvKindTint(s.kind) } }, dvKindIcon(s.kind, 15)),
      React.createElement("div", { style: { flex: 1, minWidth: 0 } },
        React.createElement("div", { className: "dv-ellipsis", style: { fontSize: "13px", fontWeight: 600, color: "var(--dsw-alias-label-primary, #0f172a)" } }, s.name || s.id),
        React.createElement("div", { className: "dv-ellipsis", style: { ...small, fontSize: "11px", marginTop: "2px" } }, metaSub(s)),
      ),
      confirmId !== s.id ? React.createElement("button", {
        key: "qry", type: "button", title: "直接对这个数据源提问查数（新建会话）",
        className: "dv-src-qry-btn",
        onClick: (e) => { e.stopPropagation(); openSourceQuery(s); },
        style: { height: "22px", padding: "0 7px", borderRadius: "6px", border: "1px solid rgba(59,130,246,0.25)", background: "#eff6ff", color: "#2563eb", fontSize: "10.5px", fontWeight: 500, cursor: "pointer", flexShrink: 0 },
      }, "查数") : null,
      React.createElement("span", { style: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary, #94a3b8)", flexShrink: 0 } }, count + " 表"),
      React.createElement("div", { className: "dv-del-wrap", onClick: (e) => e.stopPropagation(), style: { display: "flex", alignItems: "center", gap: "3px", flexShrink: 0 } },
        confirmId === s.id
          ? [
              React.createElement("div", { key: "mask", style: { position: "fixed", inset: 0, zIndex: 500, background: "transparent" }, onClick: (e) => { e.stopPropagation(); setConfirmId(null); } }),
              React.createElement("button", { key: "ok", title: "点击确认移除；点空白处取消", style: { position: "relative", zIndex: 501, height: "20px", padding: "0 8px", borderRadius: "5px", border: "1px solid #fecaca", background: "#fee2e2", color: "#dc2626", fontSize: "10.5px", fontWeight: 500, cursor: "pointer", whiteSpace: "nowrap" }, onClick: (e) => { e.stopPropagation(); deleteSource(s.id); } }, "确认"),
            ]
          : React.createElement("button", { className: "dv-icon-btn dv-src-del-btn", title: "移除数据源", onClick: () => deleteSource(s.id) }, "×"),
      ),
    );
  };

  const submitReady = () => !!buildDraftCandidate() && !draftDupSource() && !(draft.mode === "bq" && Array.isArray(bqPickedTables) && bqPickedTables.length === 0);
  const dupNotice = (dup) => dup ? React.createElement("div", { style: { marginTop: "6px", fontSize: "12px", color: "#0284c7", background: "rgba(14,165,233,0.08)", padding: "5px 9px", borderRadius: "7px", fontSize: "11.5px" } },
    "已接入为「" + (dup.name || dup.id) + "」，无需重复添加") : null;
  const renderQr = (dataUrl) => dataUrl ? React.createElement("img", { src: dataUrl, alt: "飞书授权二维码", style: { width: 112, height: 112, borderRadius: 8, border: "1px solid var(--dsw-alias-border-l1)", flexShrink: 0 } }) : null;
  const primaryLink = (href, label) => React.createElement("a", { className: "dv-primary-btn", href, target: "_blank", rel: "noreferrer", style: { display: "inline-block", textDecoration: "none", fontSize: "12px", padding: "5px 10px" } }, label);
  const scopeApplyUrl = (fs && fs.scopeApplyUrl) || "";

  const uLower = draft.url.trim().toLowerCase();
  const isFeishuLink = uLower.indexOf("feishu") >= 0 || uLower.indexOf("larksuite") >= 0;
  const isGoogleLink = uLower.indexOf("docs.google.com") >= 0;
  const feishuLinkFailed = !!(isFeishuLink && linkMeta && linkMeta.url === draft.url.trim() && !linkMeta.ok);
  const fsAuthorizing = !!(fs && fs.status === "authorizing");
  const fsInstalling = !!(fs && fs.status === "installing-cli");
  const showFsCard = isFeishuLink && (feishuLinkFailed || fsAuthorizing || fsInstalling);

  const linkStatusView = draft.url.trim() ? (
    linkResolving && !linkMeta
      ? React.createElement("div", { style: { marginTop: "8px", fontSize: "12px", color: "#3b82f6" } }, "正在识别链接标题…")
      : linkMeta && linkMeta.ok
        ? React.createElement("div", { style: { marginTop: "8px", padding: "8px 10px", borderRadius: "9px", background: "rgba(34,197,94,0.08)", fontSize: "11.5px", lineHeight: 1.5 } },
            React.createElement("div", { style: { fontWeight: 600, color: "#16a34a" } }, "✓ " + (linkMeta.typeLabel || "") + " · " + (linkMeta.title || "")),
            linkMeta.tableCount !== undefined ? React.createElement("div", { style: { color: "var(--dsw-alias-label-secondary)", marginTop: "2px" } }, "共 " + linkMeta.tableCount + " 张表") : null)
        : linkMeta && !linkMeta.ok && isGoogleLink
          ? null
          : null
  ) : null;

  const feishuCard = showFsCard ? React.createElement("div", { style: { marginTop: "8px", padding: "10px 12px", background: "var(--dsw-alias-bg-layer-2, #f8fafc)", borderRadius: "10px", fontSize: "12px" } },
    fsAuthorizing
      ? React.createElement("div", { style: { display: "flex", gap: "10px", alignItems: "center" } },
          renderQr(fs.qrDataUrl),
          React.createElement("div", null,
            React.createElement("div", { style: { fontWeight: 600 } }, fs.qrDataUrl ? "扫码或浏览器授权后自动拉表" : "生成二维码中…"),
            fs.verificationUrl ? React.createElement("div", { style: { marginTop: "6px" } }, primaryLink(fs.verificationUrl, "在浏览器授权")) : null))
      : fsInstalling
        ? React.createElement("div", { style: { color: "#3b82f6" } }, "正在安装 lark-cli…")
        : React.createElement("div", null,
            React.createElement("div", { style: { color: "var(--dsw-alias-label-secondary)" } }, "缺飞书表格权限，授权后自动拉取所有 sheet"),
            React.createElement("div", { style: { marginTop: "8px" } }, React.createElement(Btn, { variant: "primary", size: "sm", onClick: () => runFs("auth", draft.url.trim()) }, "一键授权飞书"))
          )
  ) : null;

  // 并列三栏中的卡片头（点标题/圆点也可切换当前要添加的类型）
  const addCardHead = (mode, iconKind, title, rightNode) => React.createElement("div", {
    style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px", cursor: "pointer" },
    onClick: () => { setDraft((prev) => ({ ...prev, mode })); setFormErr(""); },
  },
    React.createElement("span", { className: "dv-radio-dot" + (draft.mode === mode ? " dv-radio-on" : "") }),
    React.createElement("span", { style: { fontSize: "13.5px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, title),
    rightNode ? React.createElement("div", { style: { marginLeft: "auto" }, onClick: (e) => e.stopPropagation() }, rightNode) : null,
  );

  const addColLocal = React.createElement("div", { className: "dv-clean-card dv-add-card" + (draft.mode === "local" ? " dv-add-card-on" : "") },
    addCardHead("local", "local", "本地文件夹 / 文件", null),
    React.createElement("div", { style: { ...small, fontSize: "11.5px", marginBottom: "5px" } }, "选择目录或单个数据文件（CSV / Excel / TSV / JSON）"),
    React.createElement("div", { style: { display: "flex", gap: "6px" } },
      React.createElement("input", {
        className: "dv-in", value: draft.rootPath, placeholder: "路径或点击右侧选择…", style: { fontSize: "12px", height: "34px" },
        onChange: (e) => { const v = e.target.value; setDraft((prev) => ({ ...prev, mode: "local", rootPath: v, ...fillName(basename(v), prev) })); setFormErr(""); },
      }),
      React.createElement(Btn, { variant: "outline", style: { height: "34px", padding: "0 11px", flexShrink: 0, fontSize: "12px" }, onClick: () => { setDraft((p) => ({ ...p, mode: "local" })); setPickOpen(true); } }, "选择…"),
    ),
    draft.rootPath ? React.createElement("div", { style: { ...small, fontSize: "11px", marginTop: "6px" } }, "已选：" + shortenPath(draft.rootPath)) : React.createElement("div", { style: { ...small, fontSize: "11px", marginTop: "6px" } }, "选好文件夹后，下方会自动显示里面的表与样本"),
    dupNotice(findDupLocal(draft.rootPath)),
  );

  const srvKinds = [["pg", "PostgreSQL"], ["mysql", "MySQL / MariaDB"], ["clickhouse", "ClickHouse"]];
  const srvLabelOf = (k) => k === "pg" ? "PostgreSQL" : (k === "mysql" ? "MySQL" : (k === "clickhouse" ? "ClickHouse" : "SQLite"));
  const setSrvKind = (sk) => setDraft((prev) => Object.assign({}, prev, { mode: "db", dbSource: "server", srvKind: sk, pgPort: (!prev.pgPort || ["5432", "3306", "8123"].includes(String(prev.pgPort))) ? defPortOf(sk) : prev.pgPort, selectedDbId: "" }));
  const updSrv = (patch) => setDraft((p) => Object.assign({}, p, { mode: "db", dbSource: "server" }, patch));
  const srvHostRow = React.createElement("div", { style: { display: "flex", gap: "6px", marginBottom: "6px" } },
    React.createElement("input", { className: "dv-in", value: draft.pgHost || "", placeholder: "服务器地址（IP 或域名）", style: { fontSize: "11.5px", height: "31px", flex: 2, minWidth: 0 }, onChange: (e) => updSrv({ pgHost: e.target.value }) }),
    React.createElement("input", { className: "dv-in", value: draft.pgPort || "", placeholder: "端口", style: { fontSize: "11.5px", height: "31px", flex: 1, minWidth: 0 }, onChange: (e) => updSrv({ pgPort: String(e.target.value || "").replace(/[^0-9]/g, "") }) })
  );
  const srvAuthRow = React.createElement("div", { style: { display: "flex", gap: "6px", marginBottom: "6px" } },
    React.createElement("input", { className: "dv-in", value: draft.pgUser || "", placeholder: draft.srvKind === "clickhouse" ? "用户名（默认 default）" : "用户名（默认 root）", style: { fontSize: "11.5px", height: "31px", flex: 1, minWidth: 0 }, onChange: (e) => updSrv({ pgUser: e.target.value }) }),
    React.createElement("input", { type: "password", className: "dv-in", value: draft.pgPassword || "", placeholder: "密码（留空则无密码）", style: { fontSize: "11.5px", height: "31px", flex: 1.3, minWidth: 0 }, onChange: (e) => updSrv({ pgPassword: e.target.value }) })
  );
  const srvDbInput = React.createElement("input", {
    className: "dv-in", value: draft.pgDatabase || "",
    placeholder: draft.srvKind === "pg" ? "数据库名（PostgreSQL 必填）" : "数据库名（可选，留空自动列出非系统库）",
    style: { fontSize: "11.5px", height: "31px", width: "100%", boxSizing: "border-box", marginBottom: "6px" },
    onChange: (e) => { const v = e.target.value; updSrv(Object.assign({ pgDatabase: v }, fillName(v.trim(), draft))); },
  });
  const srvTabs = srvKinds.map(([k, label]) => React.createElement("button", { key: k, type: "button", className: "dv-cap" + ((draft.srvKind || "pg") === k ? " dv-cap-on" : ""), style: { fontSize: "11.5px", padding: "3px 9px" }, onClick: () => setSrvKind(k) }, label));
  const srvDbFields = React.createElement("div", { style: { marginTop: "8px" } },
    React.createElement("div", { style: { ...small, fontSize: "11px", marginBottom: "6px" } }, "服务器类型（支持 PostgreSQL / MySQL / MariaDB / ClickHouse）"),
    React.createElement("div", { style: { display: "flex", gap: "5px", flexWrap: "wrap", marginBottom: "8px" } }, srvTabs),
    srvHostRow,
    srvAuthRow,
    srvDbInput,
    React.createElement("div", { style: { ...small, fontSize: "10.5px", lineHeight: 1.5 } }, "只读连接（服务端强制只读），密码只存宿主配置、不写入快照；填好后下方自动预览表与样本"),
    dupNotice(draftDbDup())
  );
  const dbModeTabs = React.createElement("div", { style: { display: "flex", gap: "4px", padding: "2px", borderRadius: "8px", background: "var(--dsw-alias-bg-layer-2, #f1f5f9)", marginBottom: "8px" } }, [["auto", "本机自动发现"], ["server", "连接服务器库"]].map(([k, label]) => { const on = (draft.dbSource || "auto") === k; return React.createElement("button", { key: k, type: "button", style: { flex: 1, height: "25px", border: 0, borderRadius: "6px", font: "inherit", fontSize: "11.5px", cursor: "pointer", background: on ? "#fff" : "transparent", color: on ? "#2563eb" : "var(--dsw-alias-label-secondary)", fontWeight: on ? 600 : 400 }, onClick: () => { updSrv({ dbSource: k, pgHost: draft.pgHost || "127.0.0.1", pgPort: draft.pgPort || defPortOf(draft.srvKind || "pg") }); setFormErr(""); } }, label); })); 
  const autoDbList = React.createElement("div", { style: { maxHeight: "196px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "5px" } }, dbCandidates.length > 0 ? dbCandidates.map((c) => { const isAdded = !!dupForCandidate(c); const on = !isAdded && draft.mode === "db" && (draft.dbSource || "auto") === "auto" && draft.selectedDbId === c.id; const ck = (c.kind === "pg" || c.kind === "mysql" || c.kind === "clickhouse") ? c.kind : "sqlite"; return React.createElement("div", { key: c.id, className: "dv-db-opt" + (on ? " dv-db-opt-on" : "") + (isAdded ? " dv-db-opt-added" : ""), style: { padding: "7px 9px" }, onClick: () => { if (!isAdded) pickDbCandidate(c); } }, React.createElement("div", { className: "dv-icon-tile", style: { width: "26px", height: "26px", borderRadius: "7px", ...dvKindTint(ck) } }, dvKindIcon(ck, 13)), React.createElement("div", { style: { flex: 1, minWidth: 0 } }, React.createElement("div", { className: "dv-ellipsis", style: { fontSize: "12px", fontWeight: 600 } }, c.name), React.createElement("div", { className: "dv-ellipsis", style: { ...small, fontSize: "10.5px" } }, ck === "sqlite" ? shortenPath(c.sub || "") : (srvLabelOf(ck) + " · " + (c.params && c.params.port)))), isAdded ? React.createElement(TagC, { tone: "quiet" }, "已接入") : (on ? React.createElement("span", { style: { color: "#3b82f6", fontWeight: 700, fontSize: "13px" } }, "✓") : null)); }) : React.createElement("div", { style: { ...small, padding: "12px", textAlign: "center", fontSize: "11.5px" } }, scanning ? "扫描中…" : "暂未发现本机库，切「连接服务器库」填写服务器地址")); 
  const autoDbView = React.createElement("div", null, React.createElement("div", { style: { ...small, fontSize: "11px", marginBottom: "6px" } }, "本机检测到 " + dbCandidates.length + " 个库（SQLite / PG / MySQL / ClickHouse）"), autoDbList); 
  const addColDb = React.createElement("div", { className: "dv-clean-card dv-add-card" + (draft.mode === "db" ? " dv-add-card-on" : "") },
    addCardHead("db", "sqlite", "数据库（本地 / 服务器）", (draft.dbSource || "auto") === "auto" ? React.createElement("button", { type: "button", className: "dv-link-btn", disabled: scanning, onClick: runDbScan, style: { fontSize: "11.5px" } }, scanning ? "扫描中…" : "重新扫描") : null),
    dbModeTabs,
    (draft.dbSource || "auto") === "server" ? srvDbFields : autoDbView); 

  const gsAuthorizing = !!(cs && cs.oauthFlow && cs.oauthFlow.status === "authorizing" && cs.oauthFlow.verificationUrl && cs.oauthFlow.purpose !== "bigquery");
  const googleLinkFailed = !!(isGoogleLink && linkMeta && linkMeta.url === draft.url.trim() && !linkMeta.ok);
  const noGoogleOAuthClient = !!(cs && cs.google && cs.google.hasClientForOAuth === false);
  const oauthRedirectUri = (() => {
    if (!gsAuthorizing) return "http://127.0.0.1:19876/oauth2callback";
    try { return new URL(cs.oauthFlow.verificationUrl).searchParams.get("redirect_uri") || "http://127.0.0.1:19876/oauth2callback"; } catch { return "http://127.0.0.1:19876/oauth2callback"; }
  })();
  async function startInlineGoogleAuth(urlForLink) {
    setLinkMeta(null); setFormErr("");
    await runCred({ action: "start-google-oauth", purpose: "sheets", urlToResolve: String(urlForLink || "").trim() || undefined });
  }
  const extLink = (href, label) => React.createElement("a", { href, target: "_blank", rel: "noreferrer", style: { color: "#2563eb", textDecoration: "none", borderBottom: "1px solid rgba(37,99,235,0.35)" } }, label);

  const googleWizardBlock = React.createElement("div", { style: { marginTop: "10px", padding: "11px 12px", borderRadius: "9px", background: "var(--dsw-alias-bg-base, #fff)", border: "1px solid var(--dsw-alias-border-l1, rgba(15,23,42,0.08))", fontSize: "12px" } },
    React.createElement("div", { style: { fontWeight: 600, marginBottom: "6px", color: "var(--dsw-alias-label-primary)" } }, "没有现成 OAuth 客户端？按下面 3 步创建一个（约 1 分钟）"),
    React.createElement("div", { style: { lineHeight: 1.75, color: "var(--dsw-alias-label-secondary)", fontSize: "11.5px" } },
      React.createElement("div", null, "1. ", extLink("https://console.cloud.google.com/apis/library/sheets.googleapis.com", "去启用 Google Sheets API ↗"), "（先在页面顶部选中或新建一个项目）"),
      React.createElement("div", null, "2. ", extLink("https://console.cloud.google.com/auth/overview", "去配置 OAuth 同意屏幕 ↗"), "（选外部/External；测试模式下把自己的 Google 邮箱加入「测试用户」）"),
      React.createElement("div", null, "3. ", extLink("https://console.cloud.google.com/apis/credentials", "去创建 OAuth 客户端 ID ↗"), "（创建凭据 → OAuth 客户端 ID → 应用类型选「桌面应用 Desktop app」→ 下载 JSON）"),
    ),
    React.createElement("div", { style: { display: "flex", gap: "6px", marginTop: "9px" } },
      React.createElement("input", {
        className: "dv-in", value: cf.gWizardPath || "", placeholder: "粘贴刚下载的 client_secret_…json 文件路径（也可拖入）",
        style: { fontSize: "11.5px", height: "31px" },
        onChange: (e) => updCf({ gWizardPath: e.target.value }),
        onDrop: (e) => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) updCf({ gWizardPath: f.path || f.name || "" }); },
        onDragOver: (e) => e.preventDefault(),
      }),
      React.createElement(Btn, { variant: "primary", size: "sm", style: { flexShrink: 0, height: "31px", fontSize: "11.5px" }, disabled: !(cf.gWizardPath || "").trim(), onClick: () => {
        runCred({ action: "import-file", platform: "google", filePath: cf.gWizardPath, mode: "import", label: "自建 OAuth 客户端", urlToResolve: draft.url.trim() });
        updCf({ gWizardPath: "" });
      } }, "导入 JSON 并授权"),
    ),
    React.createElement("div", { style: { ...small, fontSize: "11px", marginTop: "7px" } }, "导入后自动打开浏览器完成授权，凭据只保存在插件隐藏目录。若控制台要求填回调地址，可用：http://127.0.0.1:19876/oauth2callback"),
    React.createElement("div", { style: { marginTop: "7px", display: "flex", gap: "6px", flexWrap: "wrap" } },
      React.createElement("input", { className: "dv-in", value: cf.oCid, placeholder: "或手填 client_id", style: { fontSize: "11px", height: "29px", flex: 1, minWidth: "120px" }, onChange: (e) => updCf({ oCid: e.target.value }) }),
      React.createElement("input", { type: "password", className: "dv-in", value: cf.oSecret, placeholder: "client_secret", style: { fontSize: "11px", height: "29px", flex: 1, minWidth: "110px" }, onChange: (e) => updCf({ oSecret: e.target.value }) }),
      React.createElement(Btn, { variant: "outline", size: "sm", style: { height: "29px", fontSize: "11px" }, disabled: !cf.oCid.trim() || !cf.oSecret.trim(), onClick: () => {
        runCred({ action: "start-google-oauth", clientId: cf.oCid.trim(), clientSecret: cf.oSecret.trim(), urlToResolve: draft.url.trim() });
      } }, "用此客户端授权"),
    ),
  );

  const googleSaBlock = React.createElement("div", { style: { marginTop: "8px", padding: "10px 12px", borderRadius: "9px", background: "var(--dsw-alias-bg-base, #fff)", border: "1px solid var(--dsw-alias-border-l1, rgba(15,23,42,0.08))", fontSize: "11.5px" } },
    React.createElement("div", { style: { ...small, fontSize: "11px", marginBottom: "6px" } }, "适合公司/服务账号方式：导入 service_account.json 后，把目标表格的「共享」权限开给服务账号邮箱即可。"),
    React.createElement("div", { style: { display: "flex", gap: "6px" } },
      React.createElement("input", { className: "dv-in", value: cf.saPath || "", placeholder: "service_account.json 路径", style: { fontSize: "11.5px", height: "30px" }, onChange: (e) => updCf({ saPath: e.target.value }) }),
      React.createElement(Btn, { variant: "outline", size: "sm", style: { height: "30px", fontSize: "11.5px", flexShrink: 0 }, disabled: !(cf.saPath || "").trim(), onClick: () => {
        runCred({ action: "import-file", platform: "google", filePath: cf.saPath, mode: "import", label: "服务账号", urlToResolve: draft.url.trim() });
        updCf({ saPath: "" });
      } }, "导入服务账号"),
    ),
  );

  const googleAuthInline = isGoogleLink && (googleLinkFailed || gsAuthorizing) ? React.createElement("div", { className: "dv-clean-card", style: { marginTop: "10px", padding: "12px 13px", background: "var(--dsw-alias-bg-layer-2, #f8fafc)", borderRadius: "10px", border: "1px solid rgba(59,130,246,0.2)" } },
    gsAuthorizing
      ? React.createElement("div", null,
          React.createElement("div", { style: { display: "flex", gap: "12px", alignItems: "center" } },
            renderQr(cs.oauthFlow.qrDataUrl),
            React.createElement("div", { style: { minWidth: 0 } },
              React.createElement("div", { style: { fontSize: "12.5px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, "请在刚打开的 Google 页面里登录授权"),
              React.createElement("div", { style: { marginTop: "8px" } },
                React.createElement("a", { className: "dv-primary-btn", href: cs.oauthFlow.verificationUrl, target: "_blank", rel: "noreferrer", style: { display: "inline-block", textDecoration: "none", fontSize: "12px", padding: "6px 12px" } }, "在浏览器中授权 Google Sheets")),
              React.createElement("div", { style: { ...small, fontSize: "11px", marginTop: "6px" } }, "也可扫码；授权成功后这里自动填入标题"))
          ),
          React.createElement("div", { style: { marginTop: "8px", fontSize: "10.5px", color: "var(--dsw-alias-label-tertiary)", display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" } },
            React.createElement("span", null, "回调地址：" + oauthRedirectUri),
            React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "10.5px", padding: "1px 4px" }, onClick: () => { try { navigator.clipboard.writeText(oauthRedirectUri); } catch { } } }, "复制"))
        )
      : React.createElement("div", null,
          React.createElement("div", { style: { fontSize: "12.5px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, "这个 Google 表格需要账号授权才能读取"),
          React.createElement("div", { style: { ...small, fontSize: "11.5px", marginTop: "4px" } }, "点一下自动打开 Google 登录页，授权后这里自动拉出所有 sheet"),
          React.createElement("div", { style: { display: "flex", gap: "8px", alignItems: "center", marginTop: "10px", flexWrap: "wrap" } },
            React.createElement(Btn, { variant: "primary", size: "sm", onClick: () => startInlineGoogleAuth(draft.url) }, "一键授权 Google Sheets"),
            React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary)" }, onClick: () => setShowSettings(true) }, "手动粘贴 Token")),
          React.createElement("div", { style: { display: "flex", gap: "12px", marginTop: "6px", flexWrap: "wrap" } },
            React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11.5px", padding: "1px 0", color: noGoogleOAuthClient ? "#2563eb" : undefined, fontWeight: noGoogleOAuthClient ? 600 : 400 }, onClick: () => updCf({ gWizardOpen: !(cf.gWizardOpen !== undefined ? cf.gWizardOpen : noGoogleOAuthClient) }) },
              ((cf.gWizardOpen !== undefined ? cf.gWizardOpen : noGoogleOAuthClient) ? "收起客户端创建指引 ▲" : (noGoogleOAuthClient ? "当前环境无 OAuth 客户端？查看 3 步创建指引 ▼" : "没有 OAuth 客户端？查看 3 步创建指引 ▼"))),
            React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11.5px", padding: "1px 0", color: "var(--dsw-alias-label-secondary)" }, onClick: () => updCf({ saOpen: !cf.saOpen }) }, "服务账号 JSON？")),
          (cf.gWizardOpen !== undefined ? cf.gWizardOpen : noGoogleOAuthClient) ? googleWizardBlock : null,
          cf.saOpen ? googleSaBlock : null,
          cs && cs.oauthFlow && cs.oauthFlow.status === "error" && cs.oauthFlow.message ? React.createElement("div", { style: { marginTop: "6px", fontSize: "11.5px", color: "#d97706" } }, cs.oauthFlow.message) : null
        )
  ) : null;



  const addColLink = React.createElement("div", { className: "dv-clean-card dv-add-card" + (draft.mode === "link" ? " dv-add-card-on" : "") },
    addCardHead("link", "sheet", "在线表格链接", null),
    React.createElement("div", { style: { ...small, fontSize: "11.5px", marginBottom: "5px" } }, "粘贴飞书 wiki / base / sheets 或 Google Sheets 链接"),
    React.createElement("input", {
      className: "dv-in", value: draft.url, placeholder: "https://…", style: { fontSize: "12px", height: "34px" },
      onChange: (e) => { onLinkUrlChange(e.target.value); setFormErr(""); },
      onFocus: () => { if (draft.url.trim()) setDraft((p) => ({ ...p, mode: "link" })); },
    }),
    linkStatusView,
    googleAuthInline,
    feishuCard,
    !linkStatusView && !feishuCard && !googleAuthInline ? React.createElement("div", { style: { ...small, fontSize: "11px", marginTop: "6px" } }, "粘贴后自动识别标题，并自动拉取表数据预览") : null,
    dupNotice(draftUrlDup()),
  );

  // 可选重型组件按需提示与一键安装（仅在用户首次用到该类型且未安装时出现，经点击确认后安装到数说 optional-deps 目录）
  const [optDepInstalling, setOptDepInstalling] = React.useState("");
  const OPT_DEP_LABELS = { xlsx: { name: "Excel 支持（.xlsx / .xls）", btn: "安装 Excel 支持", size: "约 7 MB" }, mysql2: { name: "MySQL 数据库连接器", btn: "安装 MySQL 连接器", size: "约 2 MB" }, hyparquet: { name: "Parquet 文件支持（.parquet）", btn: "安装 Parquet 支持", size: "约 0.3 MB" } };
  const installOptionalAndRetry = (key, retryFn) => {
    if (optDepInstalling || !writer || !writer.profileAction) return;
    setOptDepInstalling(key);
    setFormErr("");
    const startedAt = Date.now();
    let cancelled = false;
    writer.profileAction({ action: "install_optional_dep", packageKey: key }).catch((e) => { setFormErr("安装指令发送失败：" + String((e && e.message) || e)); });
    const poll = async () => {
      for (let i = 0; i < 80; i++) {
        await new Promise((r) => setTimeout(r, 500));
        if (cancelled || !mountedRef.current) return;
        const idx = await loadIndex(ctx).catch(() => null);
        const n = idx && idx.profileNotice;
        const msg = n && n.message ? String(n.message) : "";
        if (n && n.at && new Date(n.at).getTime() >= startedAt - 2000 && (msg.indexOf("已安装（") >= 0 || msg.indexOf("安装「") >= 0 && msg.indexOf("未完成") >= 0)) {
          if (!mountedRef.current) return;
          setOptDepInstalling("");
          if (idx) setIndex((prev) => (prev && prev.generatedAt === idx.generatedAt ? prev : idx));
          if (n.ok && typeof retryFn === "function") retryFn();
          return;
        }
      }
      if (!cancelled && mountedRef.current) { setOptDepInstalling(""); setFormErr("安装耗时较长仍未确认完成，请稍后在面板中查看或重试"); }
    };
    void poll();
    return () => { cancelled = true; };
  };
  const renderOptionalDepCard = (errText, retryFn) => {
    const m = String(errText || "").match(/\[可选组件未安装:(xlsx|mysql2|hyparquet)\]/);
    if (!m) return null;
    const info = OPT_DEP_LABELS[m[1]];
    if (!info) return null;
    const busyThis = optDepInstalling === m[1];
    return React.createElement("div", { key: "opt-dep-card", style: { marginTop: "10px", padding: "11px 14px", borderRadius: "10px", background: "#eff6ff", border: "1px solid rgba(59,130,246,0.25)", display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } },
      React.createElement("div", { style: { flex: 1, minWidth: "200px" } },
        React.createElement("div", { style: { fontSize: "12.5px", fontWeight: 600, color: "#1e3a8a" } }, "首次使用该功能需要安装「" + info.name + "」组件（" + info.size + "）"),
        React.createElement("div", { style: { fontSize: "11.5px", color: "#475569", marginTop: "3px" } }, "只在用到时安装一次，存放在数说数据目录 optional-deps 中，不影响其它数据源；不用的格式无需安装。")
      ),
      React.createElement("button", { type: "button", className: "dv-primary-btn", disabled: !!optDepInstalling, onClick: () => installOptionalAndRetry(m[1], retryFn), style: { height: "30px", padding: "0 14px", borderRadius: "8px", fontSize: "12.5px", cursor: "pointer", whiteSpace: "nowrap" } }, busyThis ? "安装中（约10~30秒）…" : info.btn)
    );
  };

  // BigQuery 授权反馈与服务账号输入状态
  const [bqOauthCbUrl, setBqOauthCbUrl] = React.useState("");
  const [bqSaOpen, setBqSaOpen] = React.useState(false);
  const [bqSaJson, setBqSaJson] = React.useState("");

  // 底部预览区结果
  const cp = (index && index.candidatePreview && curCand && index.candidatePreview.key === curCandKey) ? index.candidatePreview : null;
  const previewBody = pvBusy
    ? React.createElement("div", { style: { padding: "22px 10px", textAlign: "center", color: "#3b82f6", fontSize: "12.5px" } }, "正在连接数据源，读取表清单与样本数据…")
    : cp && !cp.ok
      ? React.createElement("div", { style: { padding: "12px 14px", borderRadius: "10px", background: "rgba(245,158,11,0.08)", fontSize: "12px", lineHeight: 1.6, color: "var(--dsw-alias-label-primary)" } },
          React.createElement("div", { style: { fontWeight: 600 } }, "暂时读不到预览内容"),
          React.createElement("div", { style: { color: "var(--dsw-alias-label-secondary)", marginTop: "3px", wordBreak: "break-word" } }, cp.error || "请检查路径、权限或链接分享设置"),
          renderOptionalDepCard(cp.error, () => { void runCandidatePreview(curCand, true); }),
          isFeishuLink ? React.createElement("div", { style: { marginTop: "8px" } }, React.createElement(Btn, { variant: "primary", size: "sm", onClick: () => runFs("auth", draft.url.trim()) }, "一键授权飞书")) : null,
        )
      : cp && cp.ok
        ? (() => {
            const rawAll = Array.isArray(cp.allTables) && cp.allTables.length ? cp.allTables : (cp.tables || []).map((t) => ({ tableId: t.tableId, displayName: t.displayName }));
            const seenIds = {};
            const allList = [];
            for (const x of rawAll) { if (x && x.tableId && !seenIds[x.tableId]) { seenIds[x.tableId] = true; allList.push(x); } }
            const q = pvSearch.trim().toLowerCase();
            const filtered = q ? allList.filter((x) => String(x.tableId).toLowerCase().indexOf(q) >= 0 || String(x.displayName || "").toLowerCase().indexOf(q) >= 0) : allList;
            const selectedId = pvSelTableId && allList.some((x) => x.tableId === pvSelTableId) ? pvSelTableId : (allList[0] ? allList[0].tableId : "");
            const loadedMap = {};
            for (const t of (cp.tables || [])) loadedMap[t.tableId] = t;
            const pt = selectedId ? loadedMap[selectedId] : null;
            const selectedRef = allList.find((x) => x.tableId === selectedId) || (pt ? { tableId: pt.tableId, displayName: pt.displayName } : null);
            const isLoadingSel = Boolean(selectedId && pvLoadingTable === selectedId);
            const selErr = selectedId && pvTableErrs[selectedId] ? pvTableErrs[selectedId] : "";
            const isBq = draft.mode === "bq";
            const isPickedFn = (tid) => !Array.isArray(bqPickedTables) || bqPickedTables.indexOf(tid) >= 0;
            const pickedCount = Array.isArray(bqPickedTables) ? bqPickedTables.filter((id) => seenIds[id]).length : allList.length;
            return React.createElement("div", null,
              React.createElement("div", { style: { fontSize: "12px", color: "#16a34a", fontWeight: 500, marginBottom: "10px" } },
                cp.allTablesTruncated ? ("⚠ 共找到 " + cp.totalTables + " 张表，当前仅列出前 " + allList.length + " 张（搜索与勾选仅覆盖已列出表，其余请填写具体数据集后预览） · " + cp.typeLabel) : ("✓ 共找到 " + cp.totalTables + " 张表（全部 " + allList.length + " 个表名已列出，可滚动、搜索与勾选） · " + cp.typeLabel)
              ),
              allList.length > 0 ? React.createElement("div", { className: "dv-ws-split dv-cand-grid", style: { gridTemplateColumns: "330px minmax(0,1fr)", alignItems: "start" } },
                React.createElement("div", { className: "dv-ws-tables", style: { padding: 0, overflow: "hidden" } },
                  React.createElement("div", { style: { padding: "8px 10px", borderBottom: "1px solid rgba(100,116,139,0.16)", background: "var(--dsw-alias-bg-layer-1,#fff)" } },
                    isBq ? React.createElement("div", { style: { marginBottom: "7px" } },
                      React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "10px", fontSize: "11.5px", flexWrap: "wrap" } },
                        React.createElement("span", { style: { fontWeight: 600 } }, Array.isArray(bqPickedTables) ? ("只同步已选 " + pickedCount + " / " + allList.length + " 张") : ("默认同步全部 " + allList.length + " 张表")),
                        React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px", padding: 0 }, onClick: () => setBqPickedTables(null) }, "全选"),
                        React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px", padding: 0 }, onClick: () => setBqPickedTables([]) }, "清空"),
                        React.createElement("button", { type: "button", className: "dv-link-btn", title: "切换表名显示方式：横向滑动查看完整表名 / 自动换行完整显示", style: { fontSize: "11px", padding: 0, marginLeft: "auto", color: pvNameWrap ? "#2563eb" : "#64748b" }, onClick: () => setPvNameWrap((v) => !v) }, pvNameWrap ? "横向查看" : "换行显示")
                      ),
                      React.createElement("div", { style: { ...small, fontSize: "10.5px", marginTop: "3px" } }, "默认接入全部表；取消勾选后只同步勾选的表")
                    ) : React.createElement("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "6px" } }, React.createElement("span", { style: { fontSize: "11.5px", fontWeight: 600 } }, "表清单（共 " + allList.length + " 张）"), React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px", padding: 0, fontWeight: 400 }, onClick: () => setPvNameWrap((v) => !v) }, pvNameWrap ? "横向查看" : "换行显示")),
                    React.createElement("div", { style: { display: "flex", alignItems: "center", position: "relative" } },
                      React.createElement("input", {
                        type: "text", value: pvSearch, placeholder: "搜索表名，输入即筛选…",
                        onChange: (e) => setPvSearch(e.target.value),
                        style: { width: "100%", height: "28px", boxSizing: "border-box", padding: "0 26px 0 9px", borderRadius: "6px", border: "1px solid var(--dsw-alias-border-l1, rgba(15,23,42,0.14))", fontSize: "12px", outline: "none", background: "var(--dsw-alias-bg-layer-2,#f8fafc)" },
                      }),
                      pvSearch ? React.createElement("button", { type: "button", title: "清空搜索", onClick: () => setPvSearch(""), style: { position: "absolute", right: "5px", border: "none", background: "transparent", color: "#94a3b8", cursor: "pointer", fontSize: "14px", padding: "0 4px", lineHeight: "28px" } }, "×") : null
                    ),
                    (isBq && q && filtered.length) ? React.createElement("div", { style: { marginTop: "6px", display: "flex", alignItems: "center", gap: "10px", fontSize: "11px", flexWrap: "wrap" } },
                      React.createElement("span", { style: small }, "筛出 " + filtered.length + " 张："),
                      React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px", padding: 0 }, onClick: () => setBqPickedTables(filtered.map((x) => x.tableId)) }, "仅同步筛出的"),
                      React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px", padding: 0 }, onClick: () => setBqPickedTables((prev) => { const cur = Array.isArray(prev) ? prev.slice() : allList.map((x) => x.tableId); const add = filtered.map((x) => x.tableId).filter((id) => cur.indexOf(id) < 0); return cur.concat(add); }) }, "加选筛出的")
                    ) : null
                  ),
                  React.createElement("div", { className: "dv-pv-scroll-x", style: { maxHeight: "300px", overflowX: "auto", overflowY: "auto", padding: "6px" } },
                    filtered.length === 0 ? React.createElement("div", { style: { ...small, padding: "12px 6px", textAlign: "center" } }, "没有匹配「" + pvSearch.trim() + "」的表名") : null,
                    filtered.map((t) => {
                      const isPicked = isPickedFn(t.tableId);
                      const on = t.tableId === selectedId;
                      const lt = loadedMap[t.tableId];
                      const rowLoading = pvLoadingTable === t.tableId && !lt;
                      return React.createElement("div", {
                        key: t.tableId, className: "dv-ws-tbl-row" + (on ? " dv-ws-tbl-row-on" : ""),
                        title: t.tableId + ((t.displayName && t.displayName !== t.tableId) ? "（" + t.displayName + "）" : "") + " · 点击预览此表",
                        onClick: () => { setPvSelTableId(t.tableId); if (pvTableErrs[t.tableId] || !lt) requestTableSample(curCand, t.tableId, Boolean(pvTableErrs[t.tableId])); },
                        style: { width: pvNameWrap ? "auto" : "max-content", minWidth: "100%", whiteSpace: pvNameWrap ? "normal" : "nowrap" },
                      },
                        isBq ? React.createElement("input", {
                          type: "checkbox", checked: isPicked, style: { flexShrink: 0, margin: 0 },
                          onClick: (e) => e.stopPropagation(),
                          onChange: () => {
                            setBqPickedTables((prev) => {
                              const cur = Array.isArray(prev) ? prev.slice() : allList.map((x) => x.tableId);
                              return cur.indexOf(t.tableId) >= 0 ? cur.filter((id) => id !== t.tableId) : cur.concat([t.tableId]);
                            });
                          },
                        }) : null,
                        React.createElement("span", { style: { flex: pvNameWrap ? 1 : "0 0 auto", minWidth: 0, opacity: isPicked ? 1 : 0.5, fontSize: "12.5px", whiteSpace: pvNameWrap ? "normal" : "nowrap", wordBreak: pvNameWrap ? "break-all" : "normal", overflowWrap: pvNameWrap ? "anywhere" : "normal" } }, t.displayName || t.tableId),
                        rowLoading ? React.createElement("span", { style: { fontSize: "11px", color: "#3b82f6", flexShrink: 0, marginLeft: "auto", paddingLeft: "8px" } }, "读取中…") : (lt && lt.columns && lt.columns.length ? React.createElement("span", { style: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary)", flexShrink: 0, marginLeft: "auto", paddingLeft: "8px" } }, lt.columns.length + " 列") : null)
                      );
                    })
                  )
                ),
                React.createElement("div", { style: { minWidth: 0 } },
                  selectedRef ? React.createElement("div", { style: { fontSize: "12.5px", fontWeight: 600, marginBottom: "6px", wordBreak: "break-all" } },
                    selectedRef.displayName || selectedRef.tableId,
                    pt && pt.columns ? React.createElement("span", { style: { ...small, fontWeight: 400, marginLeft: "8px" } }, pt.columns.length + " 个字段") : null
                  ) : null,
                  isLoadingSel ? React.createElement("div", { style: { padding: "9px 12px", marginBottom: "8px", borderRadius: "8px", background: "rgba(59,130,246,0.07)", color: "#2563eb", fontSize: "12px" } }, "正在读取「" + selectedId + "」的字段与样本数据（云端首次查询约需 5~30 秒），请稍候…") : null,
                  selErr ? React.createElement("div", { style: { padding: "10px 12px", marginBottom: "8px", borderRadius: "8px", background: "rgba(245,158,11,0.09)", color: "#92400e", fontSize: "12px", lineHeight: 1.6 } },
                    React.createElement("div", null, "该表样本拉取失败：" + selErr),
                    renderOptionalDepCard(selErr, () => { if (curCand && selectedId) requestTableSample(curCand, selectedId, true); }),
                    React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11.5px", marginTop: "4px", padding: 0 }, onClick: () => requestTableSample(curCand, selectedId, true) }, "重试拉取样本")
                  ) : null,
                  pt && pt.columns && pt.columns.length > 0 ? React.createElement("div", { style: { display: "flex", flexWrap: "wrap", gap: "4px", marginBottom: "8px" } },
                    pt.columns.slice(0, 20).map((cn) => React.createElement(TagC, { key: cn, tone: "neutral" }, cn)),
                    pt.columns.length > 20 ? React.createElement("span", { style: small }, "+" + (pt.columns.length - 20)) : null) : null,
                  pt && ((pt.columns && pt.columns.length > 0) || (pt.sampleRows && pt.sampleRows.length > 0))
                    ? React.createElement(PreviewSampleTable, {
                        key: selectedId,
                        tableId: selectedId,
                        columns: pt.columns || [],
                        sampleRows: pt.sampleRows || [],
                        initialWidths: pvColWidthsRef.current[selectedId] || {},
                        onPersist: (nextMap) => { pvColWidthsRef.current[selectedId] = nextMap; },
                      })
                    : (!isLoadingSel && !selErr && pt ? React.createElement("div", { style: small }, "该表暂无字段与样本") : (!pt && !isLoadingSel ? React.createElement("div", { style: small }, "点击左侧任意表名即可预览该表的字段与样本") : null))
                )
              ) : React.createElement("div", { style: small }, "该源内暂未发现表格")
            );
          })()
        : React.createElement("div", { style: { padding: "18px 12px", textAlign: "center", fontSize: "12px", color: "var(--dsw-alias-label-tertiary)" } },
            pvBusy ? ("正在为「" + candSummaryText() + "」自动拉取预览，稍候…") : (draft.mode === "link" && linkMeta && linkMeta.url === draft.url.trim() && !linkMeta.ok ? "链接读取需要权限或未能识别（按上方提示处理，识别通过后会自动显示预览）" : (curCand ? ("点击上方「刷新预览」或重新选择，立即拉取「" + candSummaryText() + "」的表与样本") : "在上方任选一栏选择文件、数据库或粘贴链接，预览会自动出现在这里")));

  const nativeDirDialog = (() => {
    try {
      if (typeof renderFactorySlot !== "function") return null;
      return renderFactorySlot("directory.browser.web", {
        open: pickOpen,
        busy: false,
        onPicked: (p) => { setDraft((prev) => ({ ...prev, mode: "local", rootPath: p, ...fillName(basename(p), prev) })); setPickOpen(false); setFormErr(""); },
        onCancel: () => setPickOpen(false),
        onError: (msg) => { setPickOpen(false); setFormErr("目录选择失败：" + (msg || "")); },
      });
    } catch { return null; }
  })();

  // 新建数据源视图：三种类型并列 + 公共设置带 + 底部预览与操作栏
  const runCred = async (payload) => {
    if (!writer || !writer.credAction) { setFormErr("凭据通道未就绪，请刷新页面"); return false; }
    setFormErr("");
    setCredBusy(true);
    try {
      await writer.credAction(payload);
      scheduleIndexRefresh([700, 1600, 3000, 5200, 8500]);
      uiLater(() => setCredBusy(false), 6000);
    } catch (e) {
      setCredBusy(false);
      setFormErr("操作失败：" + String((e && e.message) || e));
      uiLater(() => setFormErr(""), 5000);
    }
  };

  React.useEffect(() => {
    if (!showSettings) return undefined;
    if (!cs && !settingsTriedRef.current) { settingsTriedRef.current = true; runCred({ action: "refresh" }); }
    const timer = setInterval(() => { loadIndex(ctx).then((idx) => { if (idx) setIndex(idx); }); }, cs && cs.oauthFlow && cs.oauthFlow.status === "authorizing" ? 1400 : 4000);
    return () => clearInterval(timer);
  }, [showSettings, !!cs, cs && cs.oauthFlow && cs.oauthFlow.status]);

  const buildKeyMap = () => {
    const isF = cf.impPlatform === "feishu";
    const km = {};
    if (cf.kmA.trim()) km[isF ? "appId" : "clientId"] = cf.kmA.trim();
    if (cf.kmB.trim()) km[isF ? "appSecret" : "clientSecret"] = cf.kmB.trim();
    if (!isF && cf.kmC.trim()) km.refreshToken = cf.kmC.trim();
    if (!isF && cf.kmD.trim()) km.accessToken = cf.kmD.trim();
    return Object.keys(km).length ? km : undefined;
  };

  const credOptionRow = (platform, o, activeId) => {
    const on = o.id === activeId;
    const t = o.test;
    return React.createElement("div", {
      key: o.id, className: "dv-cred-row" + (on ? " dv-cred-row-on" : ""),
      onClick: () => { if (!on) runCred({ action: "select", platform, optionId: o.id }); },
    },
      React.createElement("span", { className: "dv-radio-dot" + (on ? " dv-radio-on" : ""), style: { marginTop: "3px" } }),
      React.createElement("div", { style: { flex: 1, minWidth: 0 } },
        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" } },
          React.createElement("span", { style: { fontSize: "13px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, o.label),
          React.createElement(TagC, { tone: "quiet" }, o.categoryLabel),
          platform === "google" && o.hasSheetsScope === true ? React.createElement(TagC, { tone: "success" }, "含表格权限") : null,
          platform === "google" && o.hasSheetsScope === false ? React.createElement(TagC, { tone: "warning" }, "缺表格权限") : null,
        ),
        o.maskedAppId ? React.createElement("div", { style: { ...small, fontSize: "11.5px", marginTop: "3px" } }, "AppID：" + o.maskedAppId + (o.sourceDetail ? "  ·  " + o.sourceDetail : "")) : React.createElement("div", { className: "dv-ellipsis", style: { ...small, fontSize: "11.5px", marginTop: "3px" } }, o.sourceDetail || ""),
        t ? React.createElement("div", { style: { fontSize: "11.5px", marginTop: "4px", lineHeight: 1.5, color: t.ok ? "#16a34a" : "#d97706" } }, t.message) : null,
        platform === "google" && o.clientEmail ? React.createElement("div", { style: { fontSize: "11.5px", marginTop: "4px", color: "var(--dsw-alias-label-secondary)" } }, "服务账号邮箱：" + o.clientEmail,
          React.createElement("button", { type: "button", className: "dv-link-btn", style: { marginLeft: "4px", fontSize: "11px" }, onClick: (e) => { e.stopPropagation(); try { navigator.clipboard.writeText(o.clientEmail); } catch { } } }, "复制邮箱")) : null,
      ),
      React.createElement("div", { style: { display: "flex", gap: "4px", flexShrink: 0, alignItems: "center" }, onClick: (e) => e.stopPropagation() },
        React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11.5px" }, onClick: () => runCred({ action: "test", platform, optionId: o.id }) }, "测试"),
        on ? React.createElement("span", { style: { fontSize: "11.5px", color: "#2563eb", fontWeight: 600, padding: "3px 6px" } }, "生效中 ✓") : React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11.5px" }, onClick: () => runCred({ action: "select", platform, optionId: o.id }) }, "选用"),
      ),
    );
  };

  const formErrNotice = formErr ? React.createElement("div", { style: { marginBottom: "10px", padding: "8px 12px", borderRadius: "8px", fontSize: "12px", background: "rgba(239,68,68,0.08)", color: "#dc2626", display: "flex", alignItems: "center", gap: "8px" } }, React.createElement("span", { style: { flex: 1 } }, formErr), React.createElement("button", { type: "button", onClick: () => setFormErr(""), style: { border: 0, background: "transparent", color: "#dc2626", cursor: "pointer", fontSize: "14px" } }, "×")) : null;
  const settingsView = React.createElement("div", { className: "dv-panel-root", style: { padding: "22px 28px", width: "100%", maxWidth: "none", flex: "1 1 0%", minWidth: 0, height: "100%", overflowY: "auto", boxSizing: "border-box" } },
    React.createElement("div", { style: { maxWidth: "1060px", margin: "0 auto" } },
      React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "12px", marginBottom: "6px" } },
        React.createElement("button", { type: "button", className: "dv-back-btn", style: { marginLeft: "-10px" }, onClick: () => { setShowSettings(false); setTplSettingsOpen(false); setFormErr(""); } }, "← 返回数据源"),
        React.createElement("span", { style: { fontSize: "18px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, "凭据与授权设置"),
        credBusy ? React.createElement("span", { style: { fontSize: "12px", color: "#3b82f6" } }, "⟳ 处理中…") : null,
        React.createElement("div", { style: { marginLeft: "auto", display: "flex", gap: "8px" } },
          React.createElement(Btn, { variant: "outline", size: "sm", onClick: () => runCred({ action: "refresh" }) }, "重新扫描环境凭据"),
          React.createElement(Btn, { variant: "outline", size: "sm", onClick: () => runCred({ action: "test-all" }) }, "测试当前选中凭据"),
        ),
      ),
      formErrNotice,
      React.createElement("div", { style: { ...small, fontSize: "12px", marginBottom: "14px" } }, "管理飞书 AppID / App Secret 与 Google 表格读取凭据；自动识别环境中已有的配置供一键选用，也可手动保存或指定文件。"),

      // 读取链路说明卡
      React.createElement("div", { className: "dv-clean-card", style: { padding: "13px 16px", marginBottom: "14px", background: "rgba(59,130,246,0.04)", borderColor: "rgba(59,130,246,0.16)" } },
        React.createElement("div", { style: { fontSize: "12.5px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, "凭据读取链路（按优先级自动读取，你不用逐项手填）"),
        React.createElement("div", { style: { fontSize: "12px", color: "var(--dsw-alias-label-secondary)", marginTop: "5px", lineHeight: 1.7 } },
          "① 插件隐藏目录（手动保存 / 导入 / 一键授权写入，权限 0700·0600）  →  ② 你指定引用的外部文件（可指定键名提取）  →  ③ 工具已有配置（lark-cli profile / gws 授权文件）  →  ④ 环境变量与 ~/.zshrc、~/.bashrc（纯文本解析 export，不执行脚本）"),
        cs ? React.createElement("div", { style: { fontSize: "11.5px", marginTop: "6px", color: "var(--dsw-alias-label-secondary)", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
          React.createElement("span", null, "隐藏目录：" + cs.hiddenDir),
          React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px" }, onClick: () => { try { navigator.clipboard.writeText(cs.hiddenDir); } catch { } } }, "复制路径")) : null,
      ),

      // 飞书凭据区
      React.createElement("div", { className: "dv-clean-card", style: { padding: "16px 18px", marginBottom: "14px" } },
        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px", flexWrap: "wrap" } },
          React.createElement("span", { style: { fontSize: "14.5px", fontWeight: 600 } }, "飞书凭据"),
          React.createElement("span", { style: small }, cs ? ("候选 " + cs.feishu.options.length + " 个 · 点选即切换当前生效 AppID") : "正在扫描…"),
          React.createElement("div", { style: { marginLeft: "auto", display: "flex", gap: "8px", flexWrap: "wrap" } },
            React.createElement(Btn, { variant: "outline", size: "sm", onClick: () => updCf({ showFManual: !cf.showFManual }) }, cf.showFManual ? "收起手动填写" : "+ 手动填 AppID / Secret"),
            React.createElement(Btn, { variant: "outline", size: "sm", onClick: () => updCf({ impOpen: true, impPlatform: "feishu" }) }, "从文件导入 / 引用"),
          ),
        ),
        cs && cs.feishu.options.length > 0
          ? React.createElement("div", { style: { display: "flex", flexDirection: "column", gap: "7px" } },
              cs.feishu.options.map((o) => credOptionRow("feishu", o, cs.feishu.activeOptionId)))
          : React.createElement("div", { style: small }, "正在发现环境中的飞书配置…"),
        cf.showFManual ? React.createElement("div", { style: { marginTop: "12px", padding: "12px 14px", borderRadius: "10px", background: "var(--dsw-alias-bg-layer-2, #f8fafc)" } },
          React.createElement("div", { style: { display: "grid", gridTemplateColumns: "1fr 1.2fr 1.4fr 0.8fr", gap: "8px" } },
            React.createElement("input", { className: "dv-in", value: cf.fLabel, placeholder: "备注名（可选）", style: { fontSize: "12px", height: "32px" }, onChange: (e) => updCf({ fLabel: e.target.value }) }),
            React.createElement("input", { className: "dv-in", value: cf.fAppId, placeholder: "AppID（cli_…）", style: { fontSize: "12px", height: "32px" }, onChange: (e) => updCf({ fAppId: e.target.value }) }),
            React.createElement("input", { type: "password", className: "dv-in", value: cf.fAppSecret, placeholder: "App Secret（输入不可见）", style: { fontSize: "12px", height: "32px" }, onChange: (e) => updCf({ fAppSecret: e.target.value }) }),
            React.createElement("select", { className: "dv-in", value: cf.fBrand, style: { fontSize: "12px", height: "32px" }, onChange: (e) => updCf({ fBrand: e.target.value }) },
              React.createElement("option", { value: "feishu" }, "飞书"),
              React.createElement("option", { value: "lark" }, "Lark 海外")),
          ),
          React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "10px", marginTop: "10px" } },
            React.createElement(Btn, { variant: "primary", size: "sm", disabled: !cf.fAppId.trim() || !cf.fAppSecret.trim(), onClick: () => { runCred({ action: "save-feishu-app", label: cf.fLabel, appId: cf.fAppId, appSecret: cf.fAppSecret, brand: cf.fBrand }); updCf({ fAppSecret: "", showFManual: false }); } }, "保存到隐藏目录并使用"),
            React.createElement("span", { style: small }, "保存后用该 AppID 直连飞书 API（不依赖 lark-cli，也不改你全局 lark-cli 配置）"),
          ),
        ) : null,
      ),

      // Google 凭据区
      React.createElement("div", { className: "dv-clean-card", style: { padding: "16px 18px", marginBottom: "14px" } },
        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px", flexWrap: "wrap" } },
          React.createElement("span", { style: { fontSize: "14.5px", fontWeight: 600 } }, "Google 表格凭据"),
          React.createElement("span", { style: small }, cs ? ("候选 " + cs.google.options.length + " 个") : "正在扫描…"),
          React.createElement("div", { style: { marginLeft: "auto", display: "flex", gap: "8px", flexWrap: "wrap" } },
            React.createElement(Btn, { variant: "primary", size: "sm", onClick: () => runCred({ action: "start-google-oauth", clientId: cf.oCid || undefined, clientSecret: cf.oSecret || undefined }) }, "一键授权 Google Sheets"),
            React.createElement(Btn, { variant: "outline", size: "sm", onClick: () => updCf({ showGToken: !cf.showGToken }) }, "粘贴 Token / Key"),
            React.createElement(Btn, { variant: "outline", size: "sm", onClick: () => updCf({ impOpen: true, impPlatform: "google" }) }, "导入 / 引用凭据文件"),
          ),
        ),
        React.createElement("div", { style: { fontSize: "11.5px", color: "var(--dsw-alias-label-secondary)", marginBottom: "10px", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
          React.createElement("span", null, "授权使用的 OAuth 客户端：" + (cs ? cs.google.oauthClientInfo : "")),
          React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px" }, onClick: () => updCf({ showOClient: !cf.showOClient }) }, cf.showOClient ? "收起自定义" : "指定其他 client_id/secret"),
        ),
        cf.showOClient ? React.createElement("div", { style: { display: "flex", gap: "8px", marginBottom: "10px" } },
          React.createElement("input", { className: "dv-in", value: cf.oCid, placeholder: "OAuth client_id（留空自动发现）", style: { fontSize: "12px", height: "30px" }, onChange: (e) => updCf({ oCid: e.target.value }) }),
          React.createElement("input", { type: "password", className: "dv-in", value: cf.oSecret, placeholder: "OAuth client_secret", style: { fontSize: "12px", height: "30px" }, onChange: (e) => updCf({ oSecret: e.target.value }) }),
        ) : null,

        cs && cs.oauthFlow && cs.oauthFlow.status !== "idle" ? React.createElement("div", { style: { marginBottom: "12px", padding: "12px 14px", borderRadius: "10px", background: cs.oauthFlow.status === "success" ? "rgba(34,197,94,0.08)" : (cs.oauthFlow.status === "authorizing" ? "rgba(59,130,246,0.07)" : "rgba(245,158,11,0.09)"), borderRadius: "10px" } },
          cs.oauthFlow.status === "authorizing"
            ? React.createElement("div", { style: { display: "flex", gap: "14px", alignItems: "center" } },
                renderQr(cs.oauthFlow.qrDataUrl),
                React.createElement("div", null,
                  React.createElement("div", { style: { fontSize: "12.5px", fontWeight: 600 } }, cs.oauthFlow.message),
                  cs.oauthFlow.verificationUrl ? React.createElement("div", { style: { marginTop: "8px" } }, primaryLink(cs.oauthFlow.verificationUrl, "打开 Google 授权页（浏览器登录）")) : null,
                  React.createElement("div", { style: { ...small, fontSize: "11px", marginTop: "6px" } }, "完成后 token 自动写入插件隐藏目录并选中，本页会自动刷新"))
              )
            : React.createElement("div", { style: { fontSize: "12.5px", fontWeight: 500, color: cs.oauthFlow.status === "success" ? "#16a34a" : "#d97706" } }, cs.oauthFlow.message),
        ) : null,

        cs && cs.google.options.length > 0
          ? React.createElement("div", { style: { display: "flex", flexDirection: "column", gap: "7px" } },
              cs.google.options.map((o) => credOptionRow("google", o, cs.google.activeOptionId)))
          : React.createElement("div", { style: small }, "暂未发现现成 Google token 文件——点击上方「一键授权 Google Sheets」即可自动获取并保存"),

        cf.showGToken ? React.createElement("div", { style: { marginTop: "12px", padding: "12px 14px", borderRadius: "10px", background: "var(--dsw-alias-bg-layer-2, #f8fafc)" } },
          React.createElement("div", { style: { display: "flex", gap: "6px", marginBottom: "8px" } },
            [["access-token", "Access Token（临时）"], ["api-key", "API Key"], ["oauth", "Refresh Token 组合"]].map(([k, label]) => React.createElement(PillC, { key: k, active: cf.gKind === k, onClick: () => updCf({ gKind: k }) }, label))),
          cf.gKind === "access-token" ? React.createElement("input", { type: "password", className: "dv-in", value: cf.gToken, placeholder: "粘贴 ya29.… 开头的 Access Token（有效期约 1 小时）", style: { fontSize: "12px", height: "32px" }, onChange: (e) => updCf({ gToken: e.target.value }) }) : null,
          cf.gKind === "api-key" ? React.createElement("input", { type: "password", className: "dv-in", value: cf.gKey, placeholder: "粘贴 Google API Key（需所在项目已启用 Google Sheets API）", style: { fontSize: "12px", height: "32px" }, onChange: (e) => updCf({ gKey: e.target.value }) }) : null,
          cf.gKind === "oauth" ? React.createElement("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } },
            React.createElement("input", { className: "dv-in", value: cf.gCid, placeholder: "client_id", style: { fontSize: "12px", height: "30px" }, onChange: (e) => updCf({ gCid: e.target.value }) }),
            React.createElement("input", { type: "password", className: "dv-in", value: cf.gSecret, placeholder: "client_secret", style: { fontSize: "12px", height: "30px" }, onChange: (e) => updCf({ gSecret: e.target.value }) }),
            React.createElement("input", { type: "password", className: "dv-in", value: cf.gRefresh, placeholder: "refresh_token", style: { fontSize: "12px", height: "30px" }, onChange: (e) => updCf({ gRefresh: e.target.value }) }),
          ) : null,
          React.createElement("div", { style: { marginTop: "8px" } },
            React.createElement(Btn, { variant: "primary", size: "sm", onClick: () => {
              const payload = { action: "save-google-token", kind: cf.gKind };
              if (cf.gKind === "access-token") payload.accessToken = cf.gToken;
              else if (cf.gKind === "api-key") payload.apiKey = cf.gKey;
              else { payload.clientId = cf.gCid; payload.clientSecret = cf.gSecret; payload.refreshToken = cf.gRefresh; }
              runCred(payload); updCf({ gToken: "", gKey: "", gRefresh: "", showGToken: false });
            } }, "保存到隐藏目录并使用")),
        ) : null,
      ),

      // 从指定文件导入或引用（支持键名提取）
      cf.impOpen ? React.createElement("div", { className: "dv-clean-card", style: { padding: "16px 18px", marginBottom: "14px" } },
        React.createElement("div", { style: { display: "flex", alignItems: "center", marginBottom: "10px" } },
          React.createElement("span", { style: { fontSize: "14px", fontWeight: 600 } }, "从指定凭据文件导入 / 引用"),
          React.createElement("button", { type: "button", className: "dv-link-btn", style: { marginLeft: "auto" }, onClick: () => updCf({ impOpen: false }) }, "收起"),
        ),
        React.createElement("div", { style: { display: "flex", gap: "6px", marginBottom: "10px", flexWrap: "wrap" } },
          React.createElement(PillC, { active: cf.impPlatform === "feishu", onClick: () => updCf({ impPlatform: "feishu" }) }, "飞书凭据文件"),
          React.createElement(PillC, { active: cf.impPlatform === "google", onClick: () => updCf({ impPlatform: "google" }) }, "Google 凭据文件")),
        React.createElement("input", {
          className: "dv-in", value: cf.impPath, placeholder: "输入或拖入文件绝对路径（支持 JSON、service_account.json、credentials.json、client_secret.json 或 .env 文件）",
          style: { fontSize: "12px", height: "34px", marginBottom: "8px" },
          onChange: (e) => updCf({ impPath: e.target.value }),
          onDrop: (e) => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f && f.path) updCf({ impPath: f.path }); else if (f && f.name) updCf({ impPath: f.name }); },
          onDragOver: (e) => e.preventDefault(),
        }),
        React.createElement("div", { style: { display: "flex", gap: "14px", alignItems: "center", marginBottom: "10px", flexWrap: "wrap" } },
          React.createElement("label", { style: { fontSize: "12px", cursor: "pointer" } }, React.createElement("input", { type: "radio", checked: cf.impMode === "import", onChange: () => updCf({ impMode: "import" }) }), " 导入副本到隐藏目录（推荐）"),
          React.createElement("label", { style: { fontSize: "12px", cursor: "pointer" } }, React.createElement("input", { type: "radio", checked: cf.impMode === "reference", onChange: () => updCf({ impMode: "reference" }) }), " 直接引用原文件（每次实时读取，外部更新自动生效）")),
        React.createElement("div", { style: { marginBottom: "8px" } },
          React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11.5px", paddingLeft: 0 }, onClick: () => updCf({ showKm: !cf.showKm }) }, cf.showKm ? "收起键名映射 ▲" : "指定键名提取（文件结构非标准时展开填写）▼")),
        cf.showKm ? React.createElement("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", marginBottom: "10px" } },
          React.createElement("input", { className: "dv-in", value: cf.kmA, placeholder: cf.impPlatform === "feishu" ? "AppID 键路径（如 auth.app_id）" : "client_id 键路径", style: { fontSize: "12px", height: "30px" }, onChange: (e) => updCf({ kmA: e.target.value }) }),
          React.createElement("input", { className: "dv-in", value: cf.kmB, placeholder: cf.impPlatform === "feishu" ? "AppSecret 键路径（如 auth.app_secret）" : "client_secret 键路径", style: { fontSize: "12px", height: "30px" }, onChange: (e) => updCf({ kmB: e.target.value }) }),
          cf.impPlatform === "google" ? React.createElement("input", { className: "dv-in", value: cf.kmC, placeholder: "refresh_token 键路径（可选）", style: { fontSize: "12px", height: "30px" }, onChange: (e) => updCf({ kmC: e.target.value }) }) : null,
          cf.impPlatform === "google" ? React.createElement("input", { className: "dv-in", value: cf.kmD, placeholder: "access_token 键路径（可选）", style: { fontSize: "12px", height: "30px" }, onChange: (e) => updCf({ kmD: e.target.value }) }) : null,
        ) : null,
        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "10px" } },
          React.createElement(Btn, { variant: "primary", size: "sm", disabled: !cf.impPath.trim(), onClick: () => { runCred({ action: "import-file", platform: cf.impPlatform, filePath: cf.impPath, mode: cf.impMode, label: cf.impLabel || undefined, keyMap: buildKeyMap() }); updCf({ impOpen: false, impPath: "", kmA: "", kmB: "", kmC: "", kmD: "" }); } }, cf.impMode === "import" ? "导入到隐藏目录并使用" : "引用该文件并使用"),
          React.createElement("span", { style: small }, "原文永不写入 index.json 快照，只下发脱敏摘要"),
        ),
      ) : React.createElement("div", { style: { textAlign: "center" } },
        React.createElement("button", { type: "button", className: "dv-link-btn", onClick: () => updCf({ impOpen: true }) }, "+ 或从你的固定文件路径导入 / 引用凭据文件（支持指定键名提取）")),
    ),
  );

  const runPresetSave = async (nextArr, msg) => {
    if (tagEditBusy || !writer || !writer.saveTagPresets) return false;
    setTagEditBusy(true);
    try {
      await writer.saveTagPresets(nextArr);
      scheduleIndexRefresh([200, 700, 1500]);
      setTagSettingsNotice({ ok: true, text: msg || "预设标签已保存" });
      return true;
    } catch (e) {
      setTagSettingsNotice({ ok: false, text: String((e && e.message) || e) });
      return false;
    } finally { setTagEditBusy(false); }
  };
  const runTagConfigCmd = async (cmd, doneMsg) => {
    if (tagEditBusy || !writer || !writer.sourceConfigAction) return false;
    setTagEditBusy(true);
    try {
      const reqNonce = await writer.sourceConfigAction(cmd);
      const startAt = Date.now() - 100;
      for (let i = 0; i < 25; i++) {
        await new Promise((r) => setTimeout(r, 300));
        const idx = await loadIndex(ctx).catch(() => null);
        if (idx) {
          setIndex((prev) => (prev && prev.generatedAt === idx.generatedAt ? prev : idx));
          const n = idx.sourceActionNotice;
          if (n && n.action === cmd.action && (n.nonce ? n.nonce === reqNonce : Date.parse(n.at || "") >= startAt)) {
            setTagSettingsNotice(n.ok ? { ok: true, text: n.message || doneMsg || "已保存" } : { ok: false, text: n.message || "操作失败" });
            scheduleIndexRefresh([400, 1200]);
            return !!n.ok;
          }
        }
      }
      setTagSettingsNotice({ ok: true, text: doneMsg || "已提交保存" });
      scheduleIndexRefresh([500, 1500]);
      return false;
    } catch (e) {
      setTagSettingsNotice({ ok: false, text: String((e && e.message) || e) });
      return false;
    } finally { setTagEditBusy(false); }
  };
  const tagSettingsCardStyle = { background: "#fff", border: "1px solid rgba(15,23,42,0.09)", borderRadius: "12px", padding: "16px 18px", marginBottom: "14px" };
  const tagPillInputStyle = { height: "30px", padding: "0 10px", borderRadius: "8px", border: "1px solid rgba(15,23,42,0.16)", fontSize: "12.5px", outline: "none", boxSizing: "border-box" };
  const tagSettingsView = React.createElement("div", { style: { padding: "16px 22px 24px" } },
    React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "10px", marginBottom: "14px", minHeight: "24px" } },
      React.createElement("span", { style: { fontSize: "13px", color: "var(--dsw-alias-label-secondary, #64748b)" } }, "在这里修改预设候选标签，以及每个已接入数据源身上的标签。"),
      tagEditBusy ? React.createElement("span", { style: { fontSize: "12px", color: "#3b82f6" } }, "保存中…") : null,
      tagSettingsNotice ? React.createElement("span", { style: { fontSize: "12.5px", fontWeight: 500, color: tagSettingsNotice.ok ? "#16a34a" : "#dc2626" } }, (tagSettingsNotice.ok ? "✓ " : "✕ ") + tagSettingsNotice.text) : null
    ),
    // 卡片 1：预设标签库
    React.createElement("div", { style: tagSettingsCardStyle },
      React.createElement("div", { style: { fontSize: "14px", fontWeight: 600, color: "#0f172a", marginBottom: "6px" } }, "预设标签库（添加数据源时的快捷标签）"),
      React.createElement("div", { style: { ...small, fontSize: "11.5px", marginBottom: "12px" } }, "只改变添加页的候选胶囊选项，不会自动改动已保存数据源身上的标签。点击标签右侧 × 可从预设中删除。"),
      React.createElement("div", { style: { display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center", marginBottom: "14px" } },
        presetTags.length === 0 ? React.createElement("span", { style: small }, "当前预设为空，可在下方添加或恢复默认标签") : null,
        presetTags.map((tg) => React.createElement("span", { key: tg, className: "dv-cap", style: { display: "inline-flex", alignItems: "center", gap: "5px", padding: "4px 8px 4px 12px" } },
          React.createElement("span", null, tg),
          React.createElement("button", {
            type: "button", title: "从预设中删除「" + tg + "」", disabled: tagEditBusy,
            onClick: () => { void runPresetSave(presetTags.filter((x) => x !== tg), "已从预设移除「" + tg + "」"); },
            style: { border: "none", background: "transparent", color: "#94a3b8", cursor: "pointer", fontSize: "13px", padding: "0 2px", lineHeight: "16px" },
          }, "×")
        ))
      ),
      React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
        React.createElement("input", {
          type: "text", value: presetInput, placeholder: "新增预设标签（多个用逗号分隔），回车添加",
          onChange: (e) => setPresetInput(e.target.value),
          onKeyDown: (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (tagEditBusy) return;
              const toks = cleanTagTokens(presetInput);
              if (!toks.length) return;
              const next = presetTags.slice();
              for (const t of toks) if (next.indexOf(t) < 0 && next.length < 60) next.push(t);
              setPresetInput("");
              void runPresetSave(next, "已添加预设标签");
            }
          },
          style: { ...tagPillInputStyle, width: "280px" },
        }),
        React.createElement(Btn, {
          variant: "primary", size: "sm", disabled: tagEditBusy || !presetInput.trim(),
          onClick: () => {
            if (tagEditBusy) return;
            const toks = cleanTagTokens(presetInput);
            if (!toks.length) return;
            const next = presetTags.slice();
            for (const t of toks) if (next.indexOf(t) < 0 && next.length < 60) next.push(t);
            setPresetInput("");
            void runPresetSave(next, "已添加预设标签");
          },
        }, "添加"),
        React.createElement(Btn, { variant: "outline", size: "sm", disabled: tagEditBusy, onClick: () => { setPresetInput(""); void runPresetSave(DEFAULT_PRESET_TAGS, "已恢复默认预设标签"); } }, "恢复默认标签")
      )
    ),
    // 卡片 2：已接入数据源标签修改
    React.createElement("div", { style: tagSettingsCardStyle },
      React.createElement("div", { style: { fontSize: "14px", fontWeight: 600, color: "#0f172a", marginBottom: "6px" } }, "修改已接入数据源的标签"),
      React.createElement("div", { style: { ...small, fontSize: "11.5px", marginBottom: "12px" } }, "直接增删每个数据源当前身上的标签（即时保存生效，不影响数据源连接与密码配置）。点击标签上的 × 删除，点 + 输入回车添加。"),
      React.createElement("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } },
        (Array.isArray(sources) ? sources : []).map((s) => {
          const curTags = Array.isArray(s.tags) ? s.tags : [];
          const inputOpen = Object.prototype.hasOwnProperty.call(srcTagAddInputs, s.id);
          const val = inputOpen ? srcTagAddInputs[s.id] : "";
          const setVal = (v) => setSrcTagAddInputs((prev) => Object.assign({}, prev, { [s.id]: v }));
          const closeInput = () => setSrcTagAddInputs((prev) => { const n = Object.assign({}, prev); delete n[s.id]; return n; });
          const addTokens = (raw) => {
            const toks = cleanTagTokens(raw);
            if (toks.length) {
              const next = curTags.slice();
              for (const t of toks) if (next.indexOf(t) < 0 && next.length < 20) next.push(t);
              void runTagConfigCmd({ action: "update_source_tags", sourceId: s.id, tags: next }, "已给「" + (s.name || s.id) + "」添加标签");
            }
          };
          return React.createElement("div", { key: s.id, style: { display: "flex", alignItems: "center", gap: "12px", padding: "8px 10px", borderRadius: "8px", background: "#f8fafc", flexWrap: "wrap" } },
            React.createElement("div", { style: { width: "220px", minWidth: "160px", flexShrink: 0 } },
              React.createElement("div", { className: "dv-ellipsis", style: { fontSize: "12.5px", fontWeight: 600, color: "#1e293b" }, title: s.name || s.id }, s.name || s.id),
              React.createElement("div", { style: { ...small, fontSize: "11px" } }, s.kind + " · 当前 " + curTags.length + " 个标签")
            ),
            React.createElement("div", { style: { flex: 1, minWidth: 200, display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" } },
              curTags.length === 0 ? React.createElement("span", { style: { ...small, fontSize: "11.5px" } }, "暂无标签") : null,
              curTags.map((tg) => React.createElement("span", { key: tg, className: "dv-cap dv-cap-on", style: { display: "inline-flex", alignItems: "center", gap: "4px", padding: "3px 7px 3px 10px", fontSize: "11.5px" } },
                React.createElement("span", null, tg),
                React.createElement("button", {
                  type: "button", title: "从该数据源移除标签「" + tg + "」", disabled: tagEditBusy,
                  onClick: () => { void runTagConfigCmd({ action: "update_source_tags", sourceId: s.id, tags: curTags.filter((x) => x !== tg) }, "已移除标签「" + tg + "」"); },
                  style: { border: "none", background: "transparent", color: "#64748b", cursor: "pointer", fontSize: "12px", padding: "0 2px", lineHeight: "14px" },
                }, "×")
              )),
              !inputOpen
                ? React.createElement("button", { type: "button", disabled: tagEditBusy, title: "给该数据源添加标签", onClick: () => setVal(""), style: { padding: "3px 9px", borderRadius: "999px", border: "1px dashed #93c5fd", background: "#fff", color: "#2563eb", fontSize: "11.5px", cursor: "pointer" } }, "+")
                : React.createElement("input", {
                    autoFocus: true, type: "text", value: val, placeholder: "输入标签回车",
                    onChange: (e) => setVal(e.target.value),
                    onKeyDown: (e) => {
                      if (e.key === "Enter") { e.preventDefault(); if (tagEditBusy) return; addTokens(val); setVal(""); }
                      else if (e.key === "Escape") { e.preventDefault(); closeInput(); }
                    },
                    onBlur: () => { if (tagEditBusy) return; if (val.trim()) addTokens(val); closeInput(); },
                    style: { ...tagPillInputStyle, width: "130px", height: "26px", borderRadius: "999px", fontSize: "11.5px" },
                  })
            )
          );
        })
      )
    ),
    // 卡片 3：批量重命名标签
    React.createElement("div", { style: tagSettingsCardStyle },
      React.createElement("div", { style: { fontSize: "14px", fontWeight: 600, color: "#0f172a", marginBottom: "6px" } }, "批量重命名标签（应用于所有已接入数据源）"),
      React.createElement("div", { style: { ...small, fontSize: "11.5px", marginBottom: "10px" } }, "例如把旧标签「零售」统一改名为「电商零售」。「新标签」留空则表示从所有数据源上移除这个旧标签。"),
      React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
        React.createElement("input", { type: "text", value: tagRenameFrom, placeholder: "原标签名称", onChange: (e) => setTagRenameFrom(e.target.value), style: { ...tagPillInputStyle, width: "180px" } }),
        React.createElement("span", { style: { color: "#64748b" } }, "→"),
        React.createElement("input", { type: "text", value: tagRenameTo, placeholder: "新标签（留空=移除）", onChange: (e) => setTagRenameTo(e.target.value), style: { ...tagPillInputStyle, width: "200px" } }),
        React.createElement(Btn, {
          variant: "primary", size: "sm", disabled: tagEditBusy || !tagRenameFrom.trim(),
          onClick: () => {
            const f = tagRenameFrom.trim();
            const t = tagRenameTo.trim();
            if (!f || f === t || tagEditBusy) return;
            if (!t && typeof window !== "undefined" && !window.confirm("未填写新标签名：将从所有使用「" + f + "」的数据源上批量移除此标签，确认继续吗？")) return;
            const p = runTagConfigCmd({ action: "rename_source_tag", from: f, to: t }, "已批量更新标签");
            if (p && typeof p.then === "function") p.then((ok) => { if (ok) { setTagRenameFrom(""); setTagRenameTo(""); } }).catch(() => {});
          },
        }, "应用到所有数据源")
      )
    )
  );

  if (showSettings) return settingsView;

  // 第 4 张并列卡片：BigQuery（账号选择/新增 + 项目下拉 + 数据集下拉 + 表勾选）
  const bqAuthorizing = !!(cs && cs.oauthFlow && cs.oauthFlow.status === "authorizing" && cs.oauthFlow.purpose === "bigquery");
  const bqInfo = cs && cs.bq ? cs.bq : null;
  const curBqOpt = draft.bqOptionId || (bqInfo && bqInfo.activeOptionId) || "gcloud-adc:default";
  const bqAccounts = bqInfo && Array.isArray(bqInfo.accounts) ? bqInfo.accounts : [];
  const bqAccOptions = bqAccounts.map((a) => ({ value: a.id, label: a.label }));
  if (curBqOpt && !bqAccOptions.some((o) => o.value === curBqOpt)) bqAccOptions.push({ value: curBqOpt, label: curBqOpt === "gcloud-adc:default" ? "本机 gcloud 登录态" : curBqOpt });
  const bqProjects = bqInfo && Array.isArray(bqInfo.projects) ? bqInfo.projects : [];
  const bqProjOptions = bqProjects.map((p) => {
    if (typeof p === "string") return { value: p, label: p };
    const pid = String(p.projectId || ""); const nm = String(p.name || "");
    return { value: pid, label: nm && nm !== pid ? (nm + "（" + pid + "）") : pid };
  }).filter((o) => o.value);
  const dsList = (draft.bqProject && dsCache[draft.bqProject]) ? dsCache[draft.bqProject] : [];
  const bqDsOptions = [{ value: "", label: "全部数据集（项目下所有表）" }].concat(dsList.map((d) => ({ value: d, label: d })));
  const curAccBqReady = !!(bqInfo && bqInfo.readyNow && (bqInfo.activeOptionId === curBqOpt || curBqOpt === "gcloud-adc:default"));
  const pickBqOpt = (val) => {
    void runCred({ action: "bq-select-account", optionId: val });
    setBqPickedTables(null);
    autoPrevRef.current.key = "";
    setDraft((prev) => Object.assign({}, prev, { mode: "bq", bqOptionId: val, bqDataset: "" }));
  };
  const pickBqProj = (val) => {
    const v = String(val || "").trim();
    setBqPickedTables(null);
    setDraft((prev) => Object.assign({}, prev, { mode: "bq", bqProject: v, bqDataset: "", ...fillName(v ? ("BQ-" + v) : "", prev) }));
  };
  const pickBqDs = (val) => {
    const v = String(val || "").trim();
    setBqPickedTables(null);
    setDraft((prev) => Object.assign({}, prev, { mode: "bq", bqDataset: v }));
  };
  const addBqAccount = () => { setFormErr(""); void runCred({ action: "start-google-oauth", purpose: "bigquery", newAccount: true }); };

  // 服务账号验证成功后自动清空输入框并收起折叠区（失败保留原文方便修正）
  React.useEffect(() => {
    if (cs && cs.oauthFlow && cs.oauthFlow.status === "success" && cs.oauthFlow.purpose === "bigquery" && bqSaJson) {
      setBqSaJson(""); setBqSaOpen(false);
    }
  }, [cs && cs.oauthFlow && cs.oauthFlow.status, cs && cs.oauthFlow && cs.oauthFlow.purpose]);

  // BQ 账号就绪且尚未填项目时自动填入默认项目/首个可用项目（触发既有自动预览链路）
  React.useEffect(() => {
    if (!showForm || draft.mode !== "bq") return;
    if ((draft.bqProject || "").trim() || !curAccBqReady) return;
    const ids = bqProjects.map((x) => String((typeof x === "string" ? x : (x && x.projectId)) || "")).filter(Boolean);
    const dp = String((bqInfo && bqInfo.defaultProject) || "").trim();
    const autoP = (dp && (ids.includes(dp) || ids.length === 0)) ? dp : String(ids[0] || "");
    if (!autoP || !/^[A-Za-z0-9:-]+$/.test(autoP)) return;
    setDraft((prev) => (prev.mode === "bq" && !(prev.bqProject || "").trim() ? Object.assign({}, prev, { bqProject: autoP, ...fillName("BQ-" + autoP, prev) }) : prev));
  }, [showForm, draft.mode, draft.bqProject, curAccBqReady, bqInfo && bqInfo.defaultProject, bqProjects.length]);

  const bqOauthFlow = cs && cs.oauthFlow ? cs.oauthFlow : null;
  const bqShowFlowBanner = !!(bqOauthFlow && bqOauthFlow.status !== "idle" && bqOauthFlow.purpose === "bigquery");
  const bqSubmitCallbackUrl = () => {
    const u = bqOauthCbUrl.trim();
    if (!u || credBusy) return;
    setBqOauthCbUrl("");
    void runCred({ action: "complete-google-oauth", callbackUrl: u });
  };
  const bqCallbackInputRow = React.createElement("div", { style: { marginTop: "8px", display: "flex", gap: "6px", alignItems: "stretch", flexWrap: "wrap" } },
    React.createElement("input", {
      type: "text", value: bqOauthCbUrl, onChange: (e) => setBqOauthCbUrl(e.target.value),
      placeholder: "粘贴浏览器跳转后的完整网址（http://127.0.0.1:...?code=...）",
      onKeyDown: (e) => { if (e.key === "Enter") { e.preventDefault(); bqSubmitCallbackUrl(); } },
      style: { flex: 1, minWidth: "200px", boxSizing: "border-box", border: "1px solid rgba(15,23,42,0.16)", borderRadius: "6px", padding: "6px 8px", fontSize: "11px", background: "#fff" },
    }),
    React.createElement(Btn, { variant: "primary", size: "sm", disabled: !bqOauthCbUrl.trim() || credBusy, onClick: bqSubmitCallbackUrl }, "提交并完成授权")
  );

  let bqFlowBanner = null;
  if (bqShowFlowBanner && bqOauthFlow) {
    if (bqOauthFlow.status === "error") {
      bqFlowBanner = React.createElement(
        "div",
        { style: { marginBottom: "8px", padding: "10px 12px", borderRadius: "9px", background: "rgba(239,68,68,0.07)", border: "1px solid rgba(239,68,68,0.22)", fontSize: "11.5px", color: "#b91c1c", lineHeight: 1.55 } },
        React.createElement("div", { style: { fontWeight: 600, wordBreak: "break-word" } }, "授权提示：" + (bqOauthFlow.message || "操作未完成")),
        bqCallbackInputRow,
        React.createElement("button", { type: "button", className: "dv-link-btn", style: { marginTop: "6px", fontSize: "11px", color: "#dc2626" }, onClick: () => { setBqOauthCbUrl(""); void runCred({ action: "clear-oauth-state" }); } }, "清除此提示")
      );
    } else if (bqOauthFlow.status === "authorizing") {
      bqFlowBanner = React.createElement(
        "div",
        { style: { marginBottom: "8px", padding: "10px 12px", borderRadius: "9px", background: "rgba(59,130,246,0.06)", border: "1px solid rgba(59,130,246,0.2)", fontSize: "11.5px", color: "#1e3a8a", lineHeight: 1.55 } },
        React.createElement("div", { style: { fontWeight: 600 } }, bqOauthFlow.message || "等待 Google 授权…"),
        bqOauthFlow.verificationUrl ? React.createElement("div", { style: { marginTop: "6px", fontSize: "11.5px" } }, primaryLink(bqOauthFlow.verificationUrl, "点击打开 Google 授权页（新窗口）↗")) : null,
        bqOauthFlow.qrDataUrl ? React.createElement("div", { style: { marginTop: "6px" } }, renderQr(bqOauthFlow.qrDataUrl)) : null,
        React.createElement("div", { style: { ...small, fontSize: "10.5px", marginTop: "6px" } }, "提示：在本机电脑浏览器打开授权页可直接自动完成；若通过域名远程访问服务器，授权后页面停在 127.0.0.1 打不开，复制地址栏完整网址粘贴到下方即可。"),
        bqCallbackInputRow,
        React.createElement("button", { type: "button", className: "dv-link-btn", style: { marginTop: "6px", fontSize: "11px", color: "#64748b" }, onClick: () => { setBqOauthCbUrl(""); void runCred({ action: "clear-oauth-state" }); } }, "取消本次授权")
      );
    } else {
      bqFlowBanner = React.createElement(
        "div",
        { style: { marginBottom: "8px", padding: "9px 11px", borderRadius: "9px", background: "rgba(34,197,94,0.08)", border: "1px solid rgba(34,197,94,0.2)", fontSize: "11.5px", color: "#15803d", lineHeight: 1.5, display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" } },
        React.createElement("span", { style: { flex: 1, minWidth: "180px" } }, bqOauthFlow.message || "授权已完成"),
        React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px", color: "#15803d" }, onClick: () => void runCred({ action: "clear-oauth-state" }) }, "知道了")
      );
    }
  }

  const bqBaseStatusView = curAccBqReady
    ? React.createElement("div", { style: { marginBottom: "8px", padding: "8px 10px", borderRadius: "8px", background: "rgba(34,197,94,0.07)", fontSize: "11px", color: "#15803d", lineHeight: 1.45 } },
        "✓ 当前账号即可读取 BigQuery（免重复认证）",
        bqInfo && bqInfo.authModeLabel ? React.createElement("div", { style: { color: "#475569", fontSize: "10.5px", marginTop: "2px" } }, bqInfo.authModeLabel) : null,
        bqInfo && bqInfo.projects && bqInfo.projects.length ? React.createElement("div", { style: { color: "var(--dsw-alias-label-secondary)", fontSize: "10.5px" } }, "已自动发现 " + bqInfo.projects.length + " 个可访问项目" + (draft.bqProject ? "（当前项目 " + draft.bqProject + "）" : "")) : null)
    : React.createElement("div", { style: { marginBottom: "8px", padding: "9px 10px", borderRadius: "9px", background: "rgba(245,158,11,0.08)", fontSize: "11px", lineHeight: 1.5 } },
        React.createElement("div", { style: { fontWeight: 600 } }, "当前所选账号还缺 BigQuery 读取权限"),
        bqInfo && bqInfo.authModeLabel ? React.createElement("div", { style: { ...small, fontSize: "10.5px", marginTop: "2px", color: "#92400e" } }, bqInfo.authModeLabel) : null,
        React.createElement("div", { style: { ...small, fontSize: "10.5px", margin: "3px 0 6px" } }, "有 OAuth 客户端可点下方一键授权；服务器/无 OAuth 客户端推荐直接粘贴服务账号密钥 JSON 免浏览器直连"),
        React.createElement("div", { style: { display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" } },
          React.createElement(Btn, { variant: "primary", size: "sm", disabled: bqAuthorizing || credBusy, onClick: () => void runCred({ action: "start-google-oauth", purpose: "bigquery", keepExistingScopes: true }) }, bqAuthorizing ? "等待授权中…" : "一键授权 BigQuery"),
          React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px", fontWeight: 600, color: "#2563eb" }, onClick: () => setBqSaOpen((v) => !v) }, bqSaOpen ? "收起服务账号直连 ▲" : "使用服务账号 JSON 直连（免浏览器）▾")),
        bqSaOpen ? React.createElement("div", { style: { marginTop: "8px", padding: "8px", borderRadius: "8px", background: "#fff", border: "1px solid rgba(37,99,235,0.2)" } },
          React.createElement("div", { style: { ...small, fontSize: "10.5px", marginBottom: "5px" } }, "粘贴 Google Cloud 服务账号密钥 JSON（含 client_email、private_key）。将自动用 BigQuery 只读权限验证连通后再保存启用："),
          React.createElement("textarea", { value: bqSaJson, onChange: (e) => setBqSaJson(e.target.value), rows: 4, placeholder: '{"type":"service_account","project_id":"...","private_key":"...","client_email":"..."}', style: { width: "100%", boxSizing: "border-box", fontSize: "10.5px", fontFamily: "monospace", padding: "6px 8px", borderRadius: "6px", border: "1px solid rgba(15,23,42,0.16)", resize: "vertical" } }),
          React.createElement("div", { style: { marginTop: "6px", display: "flex", alignItems: "center", gap: "8px" } },
            React.createElement(Btn, { variant: "primary", size: "sm", disabled: !bqSaJson.trim() || credBusy, onClick: () => {
              autoPrevRef.current.key = ""; setBqPickedTables(null);
              setDraft((prev) => Object.assign({}, prev, { mode: "bq", bqOptionId: "", bqDataset: "" }));
              void runCred({ action: "save-google-service-account", json: bqSaJson });
            } }, "验证并启用服务账号"),
            React.createElement("span", { style: { ...small, fontSize: "10px" } }, "只申请 BigQuery 只读权限")))
        : null);

  const bqStatusView = React.createElement("div", null, bqFlowBanner, bqBaseStatusView);

  const addColBq = React.createElement("div", { className: "dv-clean-card dv-add-card" + (draft.mode === "bq" ? " dv-add-card-on" : "") },
    React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px", cursor: "pointer" }, onClick: () => { setDraft((prev) => ({ ...prev, mode: "bq" })); setFormErr(""); } },
      React.createElement("span", { className: "dv-radio-dot" + (draft.mode === "bq" ? " dv-radio-on" : "") }),
      React.createElement("span", { style: { fontSize: "13.5px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, "BigQuery"),
      React.createElement(TagC, { tone: "quiet" }, "数据仓库"),
    ),
    React.createElement("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "3px" } },
      React.createElement("span", { style: { ...small, fontSize: "11px" } }, "BQ 账号（Google 身份）"),
      React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11px", padding: 0 }, onClick: addBqAccount }, "+ 新增 BQ 账号")),
    React.createElement(BqSelect, { value: curBqOpt, placeholder: "选择 BQ 账号", options: bqAccOptions, mb: "2px", onChange: (v) => pickBqOpt(v) }),
    bqStatusView,
    React.createElement("div", { style: { ...small, fontSize: "11px", marginBottom: "3px" } }, "项目（点 ▼ 选择，也可手输项目 ID）"),
    React.createElement(BqSelect, {
      value: draft.bqProject || "", placeholder: "选择或输入 GCP 项目", options: bqProjOptions, emptyHint: "项目列表加载中…（也可直接输入项目 ID）",
      onType: (txt) => { setBqPickedTables(null); setDraft((p) => Object.assign({}, p, { mode: "bq", bqProject: txt })); },
      onChange: (v) => pickBqProj(v),
    }),
    React.createElement("div", { style: { ...small, fontSize: "11px", marginBottom: "3px" } }, "数据集（默认全部，也可只选某一个）"),
    React.createElement(BqSelect, {
      value: draft.bqDataset || "", placeholder: "全部数据集（不限制）", options: bqDsOptions, emptyHint: dsList.length ? "无匹配" : "正在读取数据集列表…（也可手输）",
      onType: (txt) => { setBqPickedTables(null); setDraft((p) => Object.assign({}, p, { mode: "bq", bqDataset: txt })); },
      onChange: (v) => pickBqDs(v),
    }),
    React.createElement("div", { style: { ...small, fontSize: "10.5px", lineHeight: 1.5, color: "var(--dsw-alias-label-tertiary)" } }, "选好项目和数据集后自动预览表；在下方预览列表可勾选只同步其中部分表。"),
  );
  const settingsModalNode = tplSettingsOpen ? React.createElement("div", { style: { position: "fixed", inset: 0, zIndex: 10040, background: "rgba(15,23,42,0.36)", display: "flex", alignItems: "center", justifyContent: "center" }, onClick: () => setTplSettingsOpen(false) },
            React.createElement("div", { style: { width: "880px", maxWidth: "95vw", height: "84vh", maxHeight: "88vh", background: "#fff", borderRadius: "16px", boxShadow: "0 24px 64px rgba(15,23,42,0.24)", display: "flex", flexDirection: "column", overflow: "hidden" }, onClick: (e) => e.stopPropagation() },
              React.createElement("div", { style: { padding: "16px 24px 0", borderBottom: "1px solid rgba(15,23,42,0.08)", display: "flex", alignItems: "center", gap: "20px" } },
                React.createElement("span", { style: { fontSize: "16px", fontWeight: 600, color: "#0f172a", marginRight: "10px" } }, "设置"),
                [["cred", "凭据设置"], ["tpl", "提问模板"], ["cards", "快捷卡片"], ["skills", "分析 Skill"], ["tags", "业务标签"]].map(([k, label]) => React.createElement("button", {
                  key: k, type: "button", onClick: () => setSettingsTab(k),
                  style: { height: "38px", padding: "0 8px", border: 0, borderBottom: "2px solid " + (settingsTab === k ? "#2563eb" : "transparent"), background: "transparent", color: settingsTab === k ? "#2563eb" : "#64748b", fontSize: "13px", fontWeight: settingsTab === k ? 600 : 500, cursor: "pointer" },
                }, label)),
                React.createElement("button", { type: "button", onClick: () => setTplSettingsOpen(false), style: { marginLeft: "auto", border: 0, background: "transparent", fontSize: "22px", color: "#94a3b8", cursor: "pointer" } }, "×"),
              ),
              React.createElement("div", { style: { flex: 1, overflowY: "auto", minHeight: 0 } },
                settingsTab === "cred"
                  ? React.createElement("div", { style: { padding: "4px 6px" } }, settingsView)
                  : settingsTab === "tpl"
                    ? React.createElement(QueryTemplateSettingsModal, { inline: true, open: settingsTab === "tpl" && tplSettingsOpen, initialConfig: activeTplConfig, onClose: () => setTplSettingsOpen(false), onSave: saveTplConfig })
                    : settingsTab === "cards"
                      ? React.createElement(DataVoiceStarterSettings, { ctx, writer, index, initialCards: normalizeStarterCards(index && index.starterCards) || DEFAULT_STARTER_CARDS, initialEnabled: index ? index.starterCardsEnabled !== false : true, inline: true, onSaved: () => { scheduleIndexRefresh([600, 1600]); } })
                      : settingsTab === "skills"
                        ? React.createElement(DataVoiceSkillSettings, { ctx, writer, index, inline: true, onRefresh: (delays) => scheduleIndexRefresh(delays) })
                        : tagSettingsView,
              ),
            ),
          ) : null;
  if (showForm) {
    return React.createElement("div", { className: "dv-panel-root", style: { padding: "20px 26px", width: "100%", maxWidth: "none", flex: "1 1 0%", minWidth: 0, height: "100%", overflowY: "auto", boxSizing: "border-box" } },
      nativeDirDialog,
      React.createElement("div", { style: { maxWidth: "1420px", margin: "0 auto" } },
        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "12px", marginBottom: "14px" } },
          React.createElement("button", { type: "button", className: "dv-back-btn", style: { marginLeft: "-10px" }, onClick: () => { submitSeqRef.current++; setSaveState("idle"); setShowForm(false); setFormErr(""); } }, "← 返回数据源"),
          React.createElement("span", { style: { fontSize: "17px", fontWeight: 600, color: "var(--dsw-alias-label-primary, #0f172a)" } }, "添加数据源"),
          React.createElement("span", { style: { ...small, fontSize: "12px" } }, "任选一种方式填写，下方自动预览"),
        ),
        React.createElement("div", { className: "dv-add-cols" }, addColLocal, addColDb, addColLink, addColBq),
        // 公共设置横排带
        React.createElement("div", { className: "dv-clean-card", style: { marginTop: "14px", padding: "13px 16px" } },
          React.createElement("div", { className: "dv-form-band" },
            React.createElement("div", null,
              React.createElement("div", { style: { ...small, fontSize: "11.5px", marginBottom: "5px" } }, "显示名"),
              React.createElement("input", { className: "dv-in", value: draft.name, placeholder: "自动使用名称，可修改", style: { height: "32px", fontSize: "12.5px" }, onChange: (e) => setDraft((prev) => ({ ...prev, name: e.target.value })) }),
            ),
            React.createElement("div", null,
              React.createElement("div", { style: { ...small, fontSize: "11.5px", marginBottom: "5px" } }, "归属"),
              React.createElement("div", { style: { display: "flex", gap: "6px", height: "32px", alignItems: "center" } },
                [["personal", "个人（仅自己）"], ["shared", "公共（共享）"]].map(([v, label]) => React.createElement(PillC, { key: v, active: draft.visibility === v, onClick: () => setDraft((prev) => ({ ...prev, visibility: v })) }, label))),
            ),
            React.createElement("div", null,
              React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "5px" } },
                React.createElement("span", { style: { ...small, fontSize: "11.5px" } }, "业务标签（可选）"),
                React.createElement("button", { type: "button", className: "dv-link-btn", title: "修改预设标签、管理各数据源标签", onClick: () => { setSettingsTab("tags"); setTplSettingsOpen(true); }, style: { fontSize: "11px", padding: 0 } }, "管理标签")
              ),
              React.createElement("div", { style: { display: "flex", gap: "5px", flexWrap: "wrap", alignItems: "center" } },
                allTagChips.map((tag) => React.createElement(PillC, {
                  key: tag, active: selectedTags.includes(tag),
                  onClick: () => setDraft((prev) => { const cur = Array.isArray(prev.tags) ? prev.tags : []; return { ...prev, tags: cur.includes(tag) ? cur.filter((x) => x !== tag) : cur.concat([tag]) }; }),
                }, tag)),
                !tagInputOpen
                  ? React.createElement("button", { type: "button", title: "添加自定义标签（点击输入，回车确认；新增标签也会自动加入预设）", onClick: () => { setTagInputOpen(true); setTagInputText(""); }, style: { padding: "4px 11px", borderRadius: "999px", border: "1px dashed #93c5fd", background: "#fff", color: "#2563eb", fontSize: "12px", lineHeight: "18px", cursor: "pointer" } }, "+")
                  : React.createElement("span", { style: { display: "inline-flex", alignItems: "center", gap: "3px" } },
                      React.createElement("input", {
                        autoFocus: true, type: "text", value: tagInputText,
                        placeholder: "输入标签，回车确认",
                        onChange: (e) => setTagInputText(e.target.value),
                        onKeyDown: (e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitDraftTagTokens(tagInputText);
                            setTagInputText(""); setTagInputOpen(false);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            setTagInputText(""); setTagInputOpen(false);
                          }
                        },
                        onBlur: () => {
                          if (tagInputText.trim()) commitDraftTagTokens(tagInputText);
                          setTagInputText(""); setTagInputOpen(false);
                        },
                        style: { width: "150px", height: "28px", padding: "0 8px", borderRadius: "999px", border: "1px solid #93c5fd", fontSize: "12px", outline: "none", boxSizing: "border-box" },
                      }),
                      React.createElement("button", { type: "button", title: "完成", onMouseDown: (e) => e.preventDefault(), onClick: () => { if (tagInputText.trim()) commitDraftTagTokens(tagInputText); setTagInputText(""); setTagInputOpen(false); }, style: { border: "none", background: "transparent", color: "#64748b", cursor: "pointer", fontSize: "13px", padding: "0 2px" } }, "×")
                    )
              )
            ),
          ),
        ),
        // 预览区（操作按钮固定在最上方，位置不随下方表行数变化）
        React.createElement("div", { className: "dv-clean-card", style: { marginTop: "14px", padding: "14px 18px 16px" } },
          React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap", paddingBottom: "12px", borderBottom: "1px solid var(--dsw-alias-border-l1, rgba(15,23,42,0.08))" } },
            React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0 } },
              React.createElement("span", { style: { fontSize: "13.5px", fontWeight: 600 } }, "预览"),
              React.createElement("span", { style: { ...small, fontSize: "12px" } }, "当前对象：" + candSummaryText()),
            ),
            React.createElement("div", { style: { marginLeft: "auto", display: "flex", gap: "10px", alignItems: "center" } },
              curCand && !draftDupSource() ? React.createElement("button", { type: "button", className: "dv-link-btn", disabled: pvBusy, onClick: () => runCandidatePreview(curCand, true), style: { fontSize: "12px", padding: "4px 6px" } }, pvBusy ? "拉取中…" : "刷新预览") : null,
              React.createElement(Btn, { variant: "primary", onClick: submitSource, disabled: saveState === "saving" || !submitReady() }, saveState === "saving" ? "正在保存…" : (draftDupSource() ? "已保存" : "保存数据源")),
            ),
          ),
          React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 0 10px", flexWrap: "wrap" } },
            formErr
              ? React.createElement("span", { style: { fontSize: "12px", color: "#ef4444" } }, formErr)
              : React.createElement("span", { style: small }, draftDupSource() ? "该源已接入，无需重复保存" : pvBusy ? "正在自动拉取表结构与样本预览…" : (submitReady() ? "预览确认无误后，点右上角「保存数据源」" : "在上方任选一栏选择或输入，预览会自动出现在这里")),
            React.createElement("span", { style: { ...small, fontSize: "11px", marginLeft: "auto" } }, "只读拉取表结构与样本，不会写入或修改源数据"),
          ),
          previewBody,
        ),
      ),
      settingsModalNode,
    );
  }

  const probeErr = viewSrc ? (index && index.probeErrors && index.probeErrors[viewSrc.id]) : null;
  const errIsLark = probeErr && (probeErr.code === "lark-permission" || probeErr.code === "lark-auth" || probeErr.code === "lark-missing" || (viewSrc && (viewSrc.kind === "lark-base" || viewSrc.kind === "lark-sheet")));
  const probeErrCard = probeErr && !q ? React.createElement("div", { className: "dv-clean-card", style: { padding: "16px 18px", borderRadius: "12px", border: "1px solid rgba(245,158,11,0.3)", background: "rgba(245,158,11,0.04)" } },
    React.createElement("div", { style: { fontSize: "13.5px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } },
      errIsLark ? ("已读到《" + (viewSrc.name || "") + "》的标题，还差读取表格内容的权限") : "暂时没能拉取到表"),
    React.createElement("div", { style: { fontSize: "12.5px", color: "var(--dsw-alias-label-secondary)", marginTop: "5px", lineHeight: 1.6 } },
      errIsLark ? "授权飞书个人身份（或给应用勾选表格权限）后，会把里面的所有 sheet / 数据表自动全部拉回来。" : probeErr.message),
    probeErr && renderOptionalDepCard(probeErr.message, () => { if (writer && viewSrc) writer.profileAction({ action: "discover_source_tables", sourceId: viewSrc.id, silent: true }).then(() => scheduleIndexRefresh([1000, 2500])).catch(() => {}); }),
    gsAuthorizing && viewSrc && viewSrc.kind === "gws-sheet" ? React.createElement("div", { key: "gwsQrBlockProbe", style: { display: "flex", gap: "12px", alignItems: "center", marginTop: "12px", padding: "10px", borderRadius: "10px", background: "#fff" } }, renderQr(cs.oauthFlow.qrDataUrl), React.createElement("a", { className: "dv-primary-btn", href: cs.oauthFlow.verificationUrl, target: "_blank", rel: "noreferrer", style: { display: "inline-block", textDecoration: "none", fontSize: "12px", padding: "6px 12px" } }, "在浏览器中授权 Google Sheets")) : null,
    React.createElement("div", { style: { display: "flex", gap: "10px", alignItems: "center", marginTop: "12px", flexWrap: "wrap" } },
      viewSrc && viewSrc.kind === "gws-sheet" ? (!gsAuthorizing ? React.createElement(Btn, { variant: "primary", size: "sm", onClick: () => startInlineGoogleAuth("") }, "一键授权 Google Sheets") : React.createElement("span", { style: { fontSize: "12px", color: "#3b82f6" } }, "正在等待 Google 授权完成…（二维码/链接见上方或已打开的浏览器页）")) : (!fsAuthorizing ? React.createElement(Btn, { variant: "primary", size: "sm", onClick: () => runFs("auth", (viewSrc.params && viewSrc.params.url) ? viewSrc.params.url : "") }, "一键授权飞书并自动拉表") : null),
      errIsLark && scopeApplyUrl ? React.createElement("a", { className: "dv-sub-btn", href: scopeApplyUrl, target: "_blank", rel: "noreferrer", style: { textDecoration: "none", display: "inline-block", fontSize: "12.5px" } }, "去飞书后台勾选表格权限 ↗") : null
    )
  ) : null;

  const makeQueryBtn = (label, onClickFn, titleTxt) => React.createElement("button", {
    key: "qry-btn", type: "button", onClick: onClickFn, title: titleTxt || label,
    style: { height: "30px", padding: "0 14px", borderRadius: "8px", border: "1px solid rgba(37,99,235,0.28)", background: "#eff6ff", color: "#1d4ed8", fontSize: "12.5px", fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap", flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center" },
  }, label);
  const makeOutlineToolBtn = (label, onClickFn, disabledFlag, titleTxt) => React.createElement("button", {
    type: "button", onClick: onClickFn, disabled: !!disabledFlag, title: titleTxt || label,
    style: { height: "30px", padding: "0 12px", borderRadius: "8px", border: "1px solid rgba(15,23,42,0.14)", background: "var(--dsw-alias-bg-layer-1, #fff)", color: "var(--dsw-alias-label-primary, #1e293b)", fontSize: "12.5px", fontWeight: 500, cursor: disabledFlag ? "default" : "pointer", opacity: disabledFlag ? 0.65 : 1, whiteSpace: "nowrap", flexShrink: 0 },
  }, label);
  const connTestNoticeNode = (testingSrc && viewSrc && testingSrc === viewSrc.id) ? null : (viewSrc && index && index.probeChecks && index.probeChecks[viewSrc.id] && (Date.now() - new Date(index.probeChecks[viewSrc.id].checkedAt || 0).getTime() < 20000))
    ? React.createElement("div", { style: { marginBottom: "10px", padding: "8px 12px", borderRadius: "8px", fontSize: "12px", background: index.probeChecks[viewSrc.id].ok ? "rgba(34,197,94,0.08)" : "rgba(239,68,68,0.08)", color: "var(--dsw-alias-label-primary)" } },
        (index.probeChecks[viewSrc.id].ok ? "✓ 测试连接通过：" : "✗ 测试连接未通过：") + index.probeChecks[viewSrc.id].detail,
        (index.probeChecks[viewSrc.id].prereqs || []).filter((p) => !p.installed).map((p) => React.createElement("div", { key: p.name, style: { fontSize: "11px", marginTop: "3px", color: "var(--dsw-alias-label-secondary)" } }, "CLI 依赖 " + p.name + (p.installed ? "" : "（可选，未安装不影响直连使用）") + p.guide))
      )
    : null;
  const makeTableRefreshBtn = (tableObj) => makeOutlineToolBtn(refreshingTbl ? "刷新中…" : "刷新字段", () => { if (tableObj) refreshOneTable(tableObj.sourceId, tableObj.tableId); }, refreshingTbl || !tableObj, "只刷新当前这张表「" + (tableObj ? (tableObj.displayName || tableObj.tableId) : "") + "」的字段结构与样本，不影响已生效的概述与规则");
  const makeTableQueryBtn = (tableObj) => makeQueryBtn("查询数据", () => { if (tableObj) setQueryModalInfo({ sourceId: tableObj.sourceId, tableId: tableObj.tableId, sourceName: viewSrc ? (viewSrc.name || viewSrc.id) : tableObj.sourceId, label: tableObj.displayName || tableObj.tableId }); }, "打开查询弹窗（选择工作区与对话流程）");
  const detailPane = (() => {
    if (!wsTable) return null;
    const cols = cleanCols(wsTable.columns);
    const pv = Array.isArray(wsTable.previewRows) ? wsTable.previewRows : [];
    const pvHeaders = (() => {
      const keys = [];
      if (cols.length) for (const c of cols) if (pv.some((r) => r && Object.prototype.hasOwnProperty.call(r, c.name))) keys.push(c.name);
      for (const r of pv) if (r) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k);
      return keys;
    })();
    const pendN = (wsTable.profile && Array.isArray(wsTable.profile.pending)) ? wsTable.profile.pending.length : 0;
    // 固定在同一位置渲染 Tab 头：切换「数据预览 / 数据档案」时两个按钮坐标完全不变
    const tabBar = React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "4px", height: "38px", borderBottom: "1px solid rgba(15,23,42,0.08)", marginBottom: "14px", flexShrink: 0 } },
      [["data", "数据预览"], ["profile", "数据档案" + (pendN ? "（待批 " + pendN + "）" : "")]].map((pair) => {
        const key = pair[0], label = pair[1];
        const on = detailTab === key;
        return React.createElement("button", {
          key, type: "button", onClick: () => setDetailTab(key),
          style: { height: "38px", padding: "0 14px", border: 0, borderBottom: "2px solid " + (on ? "#2563eb" : "transparent"), marginBottom: "-1px", background: "transparent", color: on ? "#2563eb" : "var(--dsw-alias-label-secondary, #64748b)", fontSize: "13px", fontWeight: on ? 600 : 500, cursor: "pointer", whiteSpace: "nowrap", flexShrink: 0 },
        }, label);
      }),
    );
    if (detailTab === "profile") {
      return React.createElement("div", { style: { minWidth: 0 } },
        tabBar,
        React.createElement("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginBottom: "10px", flexWrap: "wrap" } },
          React.createElement("span", { style: { fontSize: "12px", color: "var(--dsw-alias-label-secondary, #64748b)" } }, "表档案 · " + (wsTable.displayName || wsTable.tableId)),
          React.createElement("div", { style: { display: "inline-flex", alignItems: "center", gap: "8px", flexShrink: 0 } }, makeTableRefreshBtn(wsTable), makeTableQueryBtn(wsTable))
        ),
        React.createElement(DataProfileView, { profile: wsTable.profile || null, scope: "table", sourceId: wsTable.sourceId, tableId: wsTable.tableId, displayName: wsTable.displayName || wsTable.tableId, sourceName: viewSrc ? viewSrc.name : "", sampleColumns: cols.map((c) => c.name), busy: profileUiBusy, aiBusy: profileAiBusy, aiTag: profileAiTag, notice: index ? index.profileNotice : null, onAction: (cmd) => runProfileUiAction(Object.assign({}, cmd, { sourceId: wsTable.sourceId, tableId: wsTable.tableId })) }),
      );
    }
    const schemaTrs = [];
    for (const c of cols) {
      const sampleTxt = (c.sample !== undefined && c.sample !== null) ? String(c.sample) : "";
      schemaTrs.push(React.createElement("tr", { key: c.name },
        React.createElement("td", { className: "dv-ellipsis", title: c.name, style: { fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis" } }, c.name),
        React.createElement("td", { style: { overflow: "hidden", whiteSpace: "nowrap" } }, React.createElement(TagC, { tone: "neutral" }, c.type)),
        React.createElement("td", { title: c.nullable ? "可空" : "非空", style: { textAlign: "center", paddingLeft: "4px", paddingRight: "4px", color: c.nullable ? "#16a34a" : "#94a3b8" } }, c.nullable ? "✓" : "—"),
        React.createElement("td", { className: "dv-ellipsis", title: sampleTxt, style: { overflow: "hidden", textOverflow: "ellipsis", color: sampleTxt ? "var(--dsw-alias-label-secondary, #475569)" : "#cbd5e1" } }, sampleTxt || "—")
      ));
    }
    const sampleThs = pvHeaders.map((h) => React.createElement("th", { key: h, title: h }, h));
    const sampleTrs = [];
    for (let ri = 0; ri < pv.length; ri++) {
      const row = pv[ri];
      const tds = [];
      for (const h of pvHeaders) {
        const v = row ? row[h] : undefined;
        const isEmpty = v === undefined || v === null || v === "";
        const txt = isEmpty ? "" : String(v);
        tds.push(React.createElement("td", { key: h, title: txt, style: { maxWidth: "240px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, isEmpty ? React.createElement("span", { style: { color: "#94a3b8" } }, v === "" ? "∅" : "NULL") : txt));
      }
      sampleTrs.push(React.createElement("tr", { key: ri }, tds));
    }
    return React.createElement("div", { style: { minWidth: 0 } },
      tabBar,
      React.createElement("div", { className: "dv-clean-card", style: { padding: "14px 18px 12px", minWidth: 0 } },
        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px", flexWrap: "wrap" } },
          React.createElement("span", { className: "dv-ellipsis", title: wsTable.displayName || wsTable.tableId, style: { fontSize: "14px", fontWeight: 600, color: "var(--dsw-alias-label-primary, #0f172a)", minWidth: 0, flex: "0 1 auto" } }, wsTable.displayName || wsTable.tableId),
          (wsTable.displayName && wsTable.displayName !== wsTable.tableId) ? React.createElement("span", { className: "dv-ellipsis", title: "真实表标识：" + wsTable.tableId, style: { fontSize: "11.5px", color: "var(--dsw-alias-label-tertiary, #94a3b8)", fontFamily: "ui-monospace, Menlo, monospace", flexShrink: 1, minWidth: 0 } }, wsTable.tableId) : null,
          React.createElement("span", { style: Object.assign({}, small, { flexShrink: 0, whiteSpace: "nowrap" }) }, cols.length + " 个字段"),
          (wsTable.tags || []).map((tg) => React.createElement(TagC, { key: tg, tone: "quiet" }, tg)),
          React.createElement("div", { style: { marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: "8px", flexShrink: 0 } }, makeTableRefreshBtn(wsTable), makeTableQueryBtn(wsTable))
        ),
        cols.length > 0
          ? React.createElement("div", { style: { overflowX: "auto", overflowY: "visible", width: "100%", maxWidth: "100%" } },
              React.createElement("table", { className: "dv-schema-table dv-detail-schema", style: { tableLayout: "fixed", width: "100%", minWidth: "380px" } },
                React.createElement("colgroup", null,
                  React.createElement("col", { style: { width: "30%" } }),
                  React.createElement("col", { style: { width: "20%" } }),
                  React.createElement("col", { style: { width: "10%" } }),
                  React.createElement("col", { style: { width: "40%" } })),
                React.createElement("thead", null, React.createElement("tr", null,
                  React.createElement("th", { key: "c0" }, "列名"),
                  React.createElement("th", { key: "c1", style: { paddingLeft: "6px", paddingRight: "6px" } }, "类型"),
                  React.createElement("th", { key: "c2", style: { textAlign: "center", paddingLeft: "2px", paddingRight: "2px" } }, "可空"),
                  React.createElement("th", { key: "c3" }, "示例"))),
                React.createElement("tbody", null, schemaTrs)))
          : React.createElement("div", { style: Object.assign({}, small, { padding: "8px 0" }) }, "暂无字段信息，点右上角「刷新字段」获取")
      ),
      React.createElement("div", { className: "dv-clean-card", style: { marginTop: "14px", padding: "14px 18px 14px", minWidth: 0 } },
        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px", flexWrap: "wrap" } },
          React.createElement("span", { style: { fontSize: "13px", fontWeight: 600, color: "var(--dsw-alias-label-primary, #0f172a)", whiteSpace: "nowrap", flexShrink: 0 } }, "样本数据"),
          React.createElement("span", { style: Object.assign({}, small, { fontSize: "11.5px", whiteSpace: "nowrap", flexShrink: 0 }) }, pv.length ? ("前 " + pv.length + " 行真实样本") : (autoSampleBusyRef.current || (previewAskedRef.current.get(wsTable.sourceId + "::" + wsTable.tableId) > Date.now() - 8000) ? "加载中…" : "暂无样本")),
          React.createElement("span", { style: Object.assign({}, small, { fontSize: "11px", marginLeft: "auto", whiteSpace: "nowrap", flexShrink: 0, color: "var(--dsw-alias-label-tertiary, #94a3b8)" }) }, "最后探查：" + fmtTime(wsTable.probedAt))
        ),
        pv.length > 0 && pvHeaders.length > 0
          ? React.createElement("div", { style: { overflowX: "auto", overflowY: "auto", maxHeight: "320px", borderRadius: "8px", border: "1px solid var(--dsw-alias-border-l1, rgba(15,23,42,0.07))" } },
              React.createElement("table", { className: "dv-preview-table", style: { width: "max-content", minWidth: "100%" } },
                React.createElement("thead", null, React.createElement("tr", null, sampleThs)),
                React.createElement("tbody", null, sampleTrs)))
          : (() => {
              const pvKeyT = wsTable.sourceId + "::" + wsTable.tableId;
              const triedAt = previewAskedRef.current.get(pvKeyT) || 0;
              const isPulling = autoSampleBusyRef.current || (triedAt > 0 && Date.now() - triedAt < 8000);
              if (isPulling) return React.createElement("div", { style: Object.assign({}, small, { fontSize: "11.5px", padding: "6px 0 2px", color: "var(--dsw-alias-label-tertiary, #94a3b8)" }) }, "正在从数据源读取前 5 行真实样本…");
              return React.createElement("div", { style: Object.assign({}, small, { fontSize: "11.5px", padding: "4px 0 2px", color: "var(--dsw-alias-label-tertiary, #94a3b8)", display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }) },
                React.createElement("span", null, triedAt > 0 ? "未读取到样本行（该表可能为空表，或数据源暂时不可达）" : "暂无样本预览"),
                React.createElement("button", { type: "button", className: "dv-link-btn", style: { fontSize: "11.5px", color: "#2563eb", background: "transparent", border: 0, cursor: "pointer", padding: 0 }, disabled: refreshingTbl, onClick: () => { if (refreshingTbl) return; previewAskedRef.current.set(pvKeyT, Date.now()); setSampleFetchVer((v) => v + 1); void refreshOneTable(wsTable.sourceId, wsTable.tableId, false); } }, "重新拉取样本")
              );
            })()
      ),
    );
  })();

  const skeletonView = React.createElement("div", { className: "dv-browse-grid", style: { border: 0 } },
    React.createElement("div", { className: "dv-skel", style: { height: "220px", border: 0 } }),
    React.createElement("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } },
      [1, 2, 3, 4].map((n) => React.createElement("div", { key: n, className: "dv-skel", style: { height: "50px", borderRadius: "11px", border: 0 } }))),
    React.createElement("div", { className: "dv-skel", style: { height: "280px", borderRadius: "14px", border: 0 } }),
  );

  return React.createElement("div", { className: "dv-panel-root", style: { padding: "22px 26px", width: "100%", maxWidth: "none", flex: "1 1 0%", minWidth: 0, height: "100%", overflowY: "auto", boxSizing: "border-box" } },
    React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "12px" } },
      React.createElement("div", null,
        React.createElement("div", { style: { fontSize: "20px", fontWeight: 600, color: "var(--dsw-alias-label-primary, #0f172a)", letterSpacing: "-0.01em" } }, "数据源"),
        React.createElement("div", { style: { fontSize: "12.5px", color: "var(--dsw-alias-label-tertiary, #94a3b8)", marginTop: "3px" } }, "接入本地与在线数据，在输入框用 @ 引用分析"),
      ),
      React.createElement("div", { style: { marginLeft: "auto", display: "flex", alignItems: "center", gap: "10px" } },
        saveState === "saved" ? React.createElement(TagC, { tone: "success" }, "已保存 ✓") : null,
        React.createElement(Btn, { variant: "outline", size: "sm", onClick: () => { if (writer && writer.notifyNeed) writer.notifyNeed(); setSettingsTab("cred"); setTplSettingsOpen(true); }, title: "设置（凭据设置 / 提问模板 / 业务标签）", style: { display: "inline-flex", alignItems: "center", gap: "6px" } },
          React.createElement("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.9", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
            React.createElement("circle", { cx: "12", cy: "12", r: "3" }),
            React.createElement("path", { d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" }),
          ),
          "设置",
        ),
      ),
    ),

    !loaded && sources.length === 0
      ? skeletonView
      : sources.length === 0
        ? React.createElement("div", { className: "dv-clean-card", style: { marginTop: "20px", padding: "24px 20px", borderRadius: "14px" } },
            React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "16px", justifyContent: "space-between", flexWrap: "wrap" } },
              React.createElement("div", null,
                React.createElement("div", { style: { fontSize: "14px", fontWeight: 500, color: "var(--dsw-alias-label-primary)" } }, loaded ? "还没有数据源，从下面任意一种方式添加第一个" : "正在读取数据源…"),
                React.createElement("div", { style: { ...small, marginTop: "5px" } }, "选择本地文件、数据库、表格链接或 BigQuery，自动预览后保存"),
              ),
              React.createElement(Btn, { variant: "primary", onClick: () => { if (writer && writer.notifyNeed) writer.notifyNeed(); setShowForm(true); setFormErr(""); } }, "+ 添加数据源"),
            ),
          )
        : React.createElement("div", { ref: browseGridRef, className: "dv-browse-grid", style: { display: "flex", alignItems: "stretch", gap: 0, minWidth: 0, overflowX: browseLayout.tooNarrow ? "auto" : "visible" } },
            browseLayout.showFacet ? React.createElement("div", { className: "dv-facet-col", style: { width: browseLayout.facet, flexShrink: 0, minWidth: 0 } },
              React.createElement("div", { style: { ...small, fontSize: "11.5px", marginBottom: "7px", paddingLeft: "2px" } }, "分组方式"),
              React.createElement("div", { className: "dv-track", style: { display: "flex", width: "100%" } },
                [["vis", "归属"], ["kind", "类型"], ["tag", "标签"]].map(([k, label]) => React.createElement("button", {
                  key: k, type: "button", className: "dv-track-btn" + (groupMode === k ? " dv-track-on" : ""),
                  style: { flex: 1, padding: "4px 4px", fontSize: "12px" },
                  onClick: () => { setGroupMode(k); setFacet("all"); setFacetQ(""); },
                }, label))),
                            React.createElement('div', { style: { ...small, fontSize: '11.5px', marginTop: '12px', marginBottom: '5px', paddingLeft: '2px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
                React.createElement('span', null, '分类筛选'),
                (groupMode !== 'vis' && (facetQ || facetSort.by !== 'name' || facetSort.dir !== 'asc')) ? React.createElement('button', { type: 'button', className: 'dv-link-btn', style: { fontSize: '10.5px', padding: 0 }, onClick: () => { setFacetQ(''); setFacetSort({ by: 'name', dir: 'asc' }); try { localStorage.setItem('datavoice:facetSort:v1', JSON.stringify({ by: 'name', dir: 'asc' })); } catch { } } }, '重置') : null
              ),
              (groupMode === 'kind' || groupMode === 'tag') ? React.createElement('div', { style: { marginBottom: '7px' } },
                React.createElement('div', { style: { display: 'flex', gap: '5px', marginBottom: '5px' } },
                  React.createElement('button', { type: 'button', title: facetSort.by === 'name' ? (facetSort.dir === 'asc' ? '当前按名称顺序（升序），点击切换倒序' : '当前按名称倒序（降序），点击切换顺序') : '按名称排序（点击选择名称顺序）', onClick: () => changeFacetSort('name'), style: { flex: 1, height: '25px', borderRadius: '6px', fontSize: '11px', cursor: 'pointer', border: facetSort.by === 'name' ? '1px solid #93c5fd' : '1px solid rgba(15,23,42,0.12)', background: facetSort.by === 'name' ? '#eff6ff' : '#fff', color: facetSort.by === 'name' ? '#2563eb' : '#64748b', fontWeight: facetSort.by === 'name' ? 600 : 400, padding: '0 4px' } }, facetSort.by === 'name' ? (facetSort.dir === 'asc' ? '名称 ↑' : '名称 ↓') : '名称'),
                  React.createElement('button', { type: 'button', title: facetSort.by === 'count' ? (facetSort.dir === 'desc' ? '当前按数据量从多到少，点击切换从少到多' : '当前按数据量从少到多，点击切换从多到少') : '按数据量排序（点击切换升降序）', onClick: () => changeFacetSort('count'), style: { flex: 1, height: '25px', borderRadius: '6px', fontSize: '11px', cursor: 'pointer', border: facetSort.by === 'count' ? '1px solid #93c5fd' : '1px solid rgba(15,23,42,0.12)', background: facetSort.by === 'count' ? '#eff6ff' : '#fff', color: facetSort.by === 'count' ? '#2563eb' : '#64748b', fontWeight: facetSort.by === 'count' ? 600 : 400, padding: '0 4px' } }, facetSort.by === 'count' ? (facetSort.dir === 'desc' ? '数量 ↓' : '数量 ↑') : '数量')
                ),
                React.createElement('div', { style: { position: 'relative' } },
                  React.createElement('input', { type: 'text', value: facetQ, placeholder: groupMode === 'tag' ? '搜索标签…' : '搜索类型…', onChange: (e) => setFacetQ(e.target.value), style: { width: '100%', height: '26px', boxSizing: 'border-box', padding: '0 20px 0 8px', borderRadius: '6px', border: '1px solid rgba(15,23,42,0.12)', fontSize: '11.5px', outline: 'none', background: 'var(--dsw-alias-bg-base, #fff)', color: 'var(--dsw-alias-label-primary)' } }),
                  facetQ ? React.createElement('button', { type: 'button', title: '清空分类搜索', onClick: () => setFacetQ(''), style: { position: 'absolute', right: '4px', top: '3px', width: '18px', height: '20px', border: 0, background: 'transparent', color: '#94a3b8', cursor: 'pointer', fontSize: '12px', lineHeight: '20px', padding: 0 } }, '×') : null
                )
              ) : null,
              React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                pinnedFacet ? React.createElement('button', { key: pinnedFacet.key, type: 'button', className: 'dv-facet-item' + (activeFacet.key === pinnedFacet.key ? ' dv-facet-item-on' : ''), onClick: () => { setFacet(pinnedFacet.key); setTbl(null); } }, React.createElement('span', { className: 'dv-ellipsis', title: pinnedFacet.label }, pinnedFacet.label), React.createElement('span', { className: 'dv-facet-count' }, pinnedFacet.count)) : null,
                (function () {
                  const itemBtn = (d) => React.createElement('button', { key: d.key, type: 'button', className: 'dv-facet-item' + (activeFacet.key === d.key ? ' dv-facet-item-on' : ''), onClick: () => { setFacet(d.key); setTbl(null); } }, React.createElement('span', { className: 'dv-ellipsis', title: d.label }, d.label), React.createElement('span', { className: 'dv-facet-count' }, d.count));
                  if (facetPanelView.mode === 'flat') return facetPanelView.items.length > 0 ? facetPanelView.items.map(itemBtn) : React.createElement('div', { style: { ...small, fontSize: '11.5px', padding: '8px 6px' } }, '没有匹配的类型');
                  const out = [];
                  for (const g of facetPanelView.groups) {
                    const head = React.createElement('button', { key: 'h-' + g.key, type: 'button', onClick: () => toggleTagGroupCollapsed(g.key), title: (g.collapsed ? '展开分组「' : '折叠分组「') + g.label + '」', style: { display: 'flex', alignItems: 'center', gap: '3px', width: '100%', border: 0, background: 'transparent', padding: '6px 4px 3px', fontSize: '11.5px', fontWeight: 600, color: '#475569', cursor: 'pointer', textAlign: 'left' } }, React.createElement('span', { style: { fontSize: '10px', width: '12px', color: '#64748b', flexShrink: 0 } }, g.collapsed ? '▸' : '▾'), React.createElement('span', null, g.label), (g.collapsed && g.items.some((d) => d.key === activeFacet.key)) ? React.createElement('span', { title: '当前选中的标签在该折叠分组内', style: { width: '5px', height: '5px', borderRadius: '50%', background: '#3b82f6', marginLeft: '3px' } }) : null, React.createElement('span', { className: 'dv-facet-count', style: { marginLeft: 'auto' } }, g.items.length));
                    const kids = g.collapsed ? [] : g.items.map(itemBtn);
                    out.push(React.createElement('div', { key: g.key, style: { marginTop: '1px' } }, head, kids));
                  }
                  if (out.length === 0 && !facetPanelView.tailItem) out.push(React.createElement('div', { key: 'empty', style: { ...small, fontSize: '11.5px', padding: '8px 6px' } }, '没有匹配的标签'));
                  if (facetPanelView.tailItem) out.push(itemBtn(facetPanelView.tailItem));
                  return out;
                })(),
              ),
            ) : null,
            browseLayout.showFacet ? React.createElement(ColResizer, { currentWidth: browseLayout.facet, min: 128, max: browseLayout.maxes.facet, defaultWidth: 164, onChange: (v) => setColWField("facet", v) }) : null,
            // 第 2 栏：源列表（宽度受 colW.src 控制，min 205 / max 360）
            React.createElement("div", { style: { width: browseLayout.src, flexShrink: 0, minWidth: 0 } },
              React.createElement("button", { type: "button", className: "dv-add-entry-btn", disabled: !writer, onClick: () => { if (writer && writer.notifyNeed) writer.notifyNeed(); setShowForm(true); setFormErr(""); if (dbCandidates.length === 0) uiLater(runDbScan, 150); } }, "+ 添加数据源"),
              React.createElement("div", { style: { position: "relative", marginTop: "8px", marginBottom: "8px" } },
                React.createElement("input", {
                  className: "dv-in dv-search-in", value: query, placeholder: "搜索源 / 标签 / 表名…",
                  onChange: (e) => setQuery(e.target.value),
                }),
                query ? React.createElement("button", { type: "button", onClick: () => setQuery(""), style: { position: "absolute", right: "7px", top: "6px", width: "20px", height: "20px", border: 0, borderRadius: "50%", background: "rgba(100,116,139,0.15)", color: "var(--dsw-alias-label-secondary)", cursor: "pointer", fontSize: "12px", lineHeight: "20px", padding: 0 } }, "×") : null,
              ),
              React.createElement("div", { className: "dv-facet-select-wrap", style: { display: browseLayout.showFacet ? "none" : "flex" } },
                React.createElement("select", { className: "dv-facet-select", value: groupMode, onChange: (e) => { setGroupMode(e.target.value); setFacet("all"); } },
                  React.createElement("option", { value: "vis" }, "按归属"),
                  React.createElement("option", { value: "kind" }, "按类型"),
                  React.createElement("option", { value: "tag" }, "按标签")),
                React.createElement("select", { className: "dv-facet-select", value: activeFacet.key, onChange: (e) => setFacet(e.target.value) },
                  facetDefs.map((d) => React.createElement("option", { key: d.key, value: d.key }, d.label + "（" + d.count + "）"))),
              ),
              filteredSources.length > 0
                ? React.createElement("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } }, filteredSources.map(SourceRow))
                : React.createElement("div", { style: { ...small, padding: "14px 4px" } }, "没有匹配的源"),
            ),
            React.createElement(ColResizer, { currentWidth: browseLayout.src, min: 196, max: browseLayout.maxes.src, defaultWidth: 252, onChange: (v) => setColWField("src", v) }),
            React.createElement("div", { style: { flex: 1, minWidth: 0 } },
              q ? React.createElement("div", null,
                  React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" } },
                    React.createElement("span", { style: { fontSize: "14px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, "搜索「" + query + "」"),
                    React.createElement(TagC, { tone: "neutral" }, "匹配 " + matchedTablesAcross.length + " 张表"),
                    React.createElement("button", { type: "button", className: "dv-link-btn", style: { marginLeft: "auto" }, onClick: () => setQuery("") }, "清除搜索"),
                  ),
                  matchedTablesAcross.length > 0
                    ? React.createElement("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } },
                        matchedTablesAcross.slice(0, 30).map((x) => React.createElement("div", {
                          key: x.sourceId + ":" + x.tableId, className: "dv-tbl-item",
                          onClick: () => { setFacet("all"); setSrc(x.sourceId); setTbl(x.tableId); setViewSrcArchive(false); setDetailTab("data"); setQuery(""); },
                        },
                          React.createElement("span", { className: "dv-ellipsis", style: { flex: 1, fontSize: "13px", fontWeight: 500 } }, x.displayName || x.tableId),
                          React.createElement(TagC, { tone: "quiet" }, x.sourceName || x.sourceId),
                          React.createElement("span", { style: small }, (x.columns ? x.columns.length : 0) + " 列 ›"),
                        )))
                    : React.createElement("div", { className: "dv-clean-card", style: { padding: "20px", textAlign: "center", fontSize: "12.5px", color: "var(--dsw-alias-label-tertiary)" } }, "没有找到匹配表名、源名或标签的表"),
                )
                : viewSrc ? React.createElement("div", { style: { minWidth: 0 } },
                                         React.createElement("div", { className: "dv-ws-split", style: { display: "flex", alignItems: "stretch", gap: 0, minWidth: 0 } },
                            (() => {
                              const disc = (index && index.discoveredTables && index.discoveredTables[viewSrc.id]) || null;
                              const exclRaw = (viewSrc.params && viewSrc.params.excludedTables) ? String(viewSrc.params.excludedTables) : "";
                              let exclSet = new Set();
                              try { const j = JSON.parse(exclRaw); if (Array.isArray(j)) exclSet = new Set(j.map(String)); } catch { }
                              const localMap = new Map(wsTables.map((x) => [x.tableId, x]));
                              const remoteRefs = (disc && Array.isArray(disc.tables)) ? disc.tables : [];
                              // 主列表显示「当前已收录的表」（wsTables 中未排除的）+ 远端已发现的表，默认优先展示本地已收录表保持位置稳定
                              const orderedIds = [];
                              const seenId = new Set();
                              for (const x of wsTables) { if (!exclSet.has(x.tableId) && !seenId.has(x.tableId)) { seenId.add(x.tableId); orderedIds.push(x.tableId); } }
                              const srcTotal = remoteRefs.length;
                              const mergedRows = orderedIds.map((tid) => {
                                const local = localMap.get(tid);
                                return {
                                  tableId: tid,
                                  displayName: (local && local.displayName) || tid.split(".").pop(),
                                  columns: local ? local.columns : undefined,
                                  profile: local ? local.profile : null,
                                  synced: !!(local && Array.isArray(local.columns) && local.columns.length > 0),
                                };
                              });
                              const syncedCount = mergedRows.filter((r) => r.synced).length;
                              const spPending = (viewSrc.profile && Array.isArray(viewSrc.profile.pending)) ? viewSrc.profile.pending.length : 0;
                              const spReady = viewSrc.profile && viewSrc.profile.overview_status === "ready";
                              const errNotice = (index && index.profileNotice && index.profileNotice.ok === false && String(index.profileNotice.sourceId) === String(viewSrc.id)) ? index.profileNotice.message : "";

                              // 新增表下拉面板内容（放在现有表最下方展开，绝不顶推现有表）
                              const renderAddPanel = () => {
                                const qStr = addTblQ.trim().toLowerCase();
                                const allRefs = remoteRefs.filter((r) => !exclSet.has(r.tableId));
                                const filtered = allRefs.filter((r) => !qStr || String(r.tableId).toLowerCase().includes(qStr) || String(r.displayName || "").toLowerCase().includes(qStr));
                                const togglePick = (tid) => setAddTblPicked((prev) => prev.includes(tid) ? prev.filter((x) => x !== tid) : [...prev, tid]);
                                return React.createElement("div", {
                                  className: "dv-pull-panel",
                                  style: { position: "absolute", top: "44px", left: 0, right: 0, zIndex: 90, padding: "11px 12px", borderRadius: "11px", border: "1px solid rgba(15,23,42,0.1)", background: "#fff", boxShadow: "0 12px 32px rgba(15,23,42,0.16)" },
                                },
                                  React.createElement("div", { style: { fontSize: "11.5px", fontWeight: 600, color: "#1e3a8a", marginBottom: "8px", display: "flex", alignItems: "center" } },
                                    "拉取更多已有的表",
                                    React.createElement("button", { type: "button", onClick: () => setAddTblOpen(false), style: { marginLeft: "auto", border: 0, background: "transparent", color: "#94a3b8", fontSize: "13px", cursor: "pointer", padding: "0 2px" } }, "×"),
                                  ),
                                  // 方式 1：直接输入表名添加（最快最可靠）
                                  React.createElement("input", {
                                    type: "text", value: addTblNames, placeholder: "输入源里已有的表名（如 posts_raw_data），逗号分隔",
                                    onChange: (e) => setAddTblNames(e.target.value),
                                    style: { width: "100%", boxSizing: "border-box", height: "28px", border: "1px solid rgba(15,23,42,0.14)", borderRadius: "6px", padding: "0 8px", fontSize: "11px", background: "#fff", outline: "none", marginBottom: "6px" },
                                  }),
                                  React.createElement("button", {
                                    type: "button", disabled: !addTblNames.trim() || addTblBusy, onClick: () => runAddByNames(viewSrc.id),
                                    style: { width: "100%", height: "27px", borderRadius: "6px", border: 0, background: addTblNames.trim() ? "#3b82f6" : "#cbd5e1", color: "#fff", fontSize: "11.5px", fontWeight: 500, cursor: addTblNames.trim() ? "pointer" : "default", marginBottom: "10px" },
                                  }, "拉取并同步到列表"),
                                  // 方式 2：扫描源内表勾选
                                  React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px", borderTop: "1px dashed rgba(15,23,42,0.1)", paddingTop: "8px" } },
                                    React.createElement("span", { style: { fontSize: "11px", color: "#475569", flex: 1 } }, srcTotal ? ("源内共有 " + srcTotal + " 张表") : "拉取源内表清单"),
                                    React.createElement("button", { type: "button", onClick: () => runDiscoverTables(viewSrc.id, true), style: { height: "22px", padding: "0 7px", borderRadius: "5px", border: "1px solid rgba(59,130,246,0.25)", background: "#fff", color: "#2563eb", fontSize: "10.5px", cursor: "pointer" } }, addTblBusy ? "扫描中…" : (srcTotal ? "重扫" : "扫描")),
                                  ),
                                  allRefs.length > 0 ? React.createElement("input", { type: "text", placeholder: "搜索表名…", value: addTblQ, onChange: (e) => setAddTblQ(e.target.value), style: { width: "100%", boxSizing: "border-box", height: "26px", border: "1px solid rgba(15,23,42,0.12)", borderRadius: "6px", padding: "0 7px", fontSize: "11px", background: "#fff", marginBottom: "5px", outline: "none" } }) : null,
                                  allRefs.length > 0 ? React.createElement("div", { style: { maxHeight: "150px", overflowY: "auto", background: "#fff", borderRadius: "6px", border: "1px solid rgba(15,23,42,0.07)" } },
                                    filtered.slice(0, 80).map((r) => {
                                      const added = localMap.has(r.tableId) && !exclSet.has(r.tableId);
                                      const picked = addTblPicked.includes(r.tableId);
                                      return React.createElement("div", {
                                        key: r.tableId, onClick: () => { if (!added) togglePick(r.tableId); },
                                        style: { display: "flex", alignItems: "center", gap: "5px", padding: "5px 7px", fontSize: "11px", cursor: added ? "default" : "pointer", background: picked ? "#eff6ff" : "#fff", borderBottom: "1px solid rgba(15,23,42,0.04)" },
                                      },
                                        React.createElement("input", { type: "checkbox", checked: added || picked, disabled: added, onChange: () => togglePick(r.tableId), onClick: (e) => e.stopPropagation(), style: { margin: 0, flexShrink: 0 } }),
                                        React.createElement("span", { className: "dv-ellipsis", style: { flex: 1, color: added ? "#94a3b8" : "#1e293b" }, title: r.tableId }, r.displayName || r.tableId),
                                        added ? React.createElement("span", { style: { fontSize: "10px", color: "#16a34a" } }, "已添加") : null,
                                      );
                                    }),
                                  ) : null,
                                  errNotice ? React.createElement("div", { style: { fontSize: "10.5px", color: "#dc2626", lineHeight: 1.4, marginTop: "5px" } }, errNotice) : null,
                                  allRefs.length > 0 ? React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "6px", marginTop: "6px" } },
                                    
                                    React.createElement("button", {
                                      type: "button", disabled: !addTblPicked.length || addTblBusy, onClick: () => runAddSelectedTables(viewSrc.id),
                                      style: { marginLeft: "auto", height: "24px", padding: "0 9px", borderRadius: "6px", border: 0, background: addTblPicked.length ? "#3b82f6" : "#cbd5e1", color: "#fff", fontSize: "11px", cursor: "pointer" },
                                    }, addTblPicked.length ? ("添加所选 (" + addTblPicked.length + ")") : "添加所选"),
                                  ) : null,
                                );
                              };

                              // 外层包成 flex 列：置顶「数据源档案」卡 + 表列表卡，但保持宽度占 colW.tbl
                              return React.createElement("div", { style: { width: browseLayout.tbl, boxSizing: "border-box", flexShrink: 0, display: "flex", flexDirection: "column", maxHeight: "calc(100vh - 220px)" } },
                                // 数据源档案置顶入口（放在 3 张表的上方，点击右侧看源档案）
                                React.createElement("div", {
                                  onClick: () => { setViewSrcArchive(true); },
                                  className: "dv-ws-src-prof-row" + (viewSrcArchive ? " dv-ws-tbl-row-on" : ""),
                                  style: { display: "flex", alignItems: "center", gap: "7px", padding: "8px 10px", borderRadius: "9px", border: viewSrcArchive ? "1px solid #4f8cff" : "1px solid rgba(59,130,246,0.22)", background: viewSrcArchive ? "rgba(79,140,255,0.11)" : "rgba(59,130,246,0.05)", cursor: "pointer", marginBottom: "8px", flexShrink: 0 },
                                },
                                  React.createElement("span", { style: { color: "#3b82f6", display: "inline-flex", flexShrink: 0 } },
                                    React.createElement("svg", { width: "15", height: "15", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round" },
                                      React.createElement("path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }),
                                      React.createElement("polyline", { points: "14 2 14 8 20 8" }),
                                      React.createElement("line", { x1: "16", y1: "13", x2: "8", y2: "13" }),
                                      React.createElement("line", { x1: "16", y1: "17", x2: "8", y2: "17" }),
                                    )),
                                  React.createElement("span", { style: { flex: 1, minWidth: 0, fontSize: "12.5px", fontWeight: 600, color: "#1e3a8a", whiteSpace: "nowrap" } }, "数据源档案"),
                                  spPending ? React.createElement("span", { style: { fontSize: "10px", color: "#b45309", background: "rgba(245,158,11,0.15)", borderRadius: "5px", padding: "1px 5px", whiteSpace: "nowrap", flexShrink: 0 } }, "待批" + spPending) : null,
                                  React.createElement("span", { style: { fontSize: "10px", color: spReady ? "#16a34a" : "#94a3b8", whiteSpace: "nowrap", flexShrink: 0 } }, spReady ? "已生效" : "草稿"),
                                ),
                                // 表列表卡片（现有表位置固定）
                                React.createElement("div", { style: { position: "relative", flexShrink: 0 } },
                                  React.createElement("button", {
                                    type: "button",
                                    className: "dv-add-entry-btn",
                                    onClick: () => { const next = !addTblOpen; setAddTblOpen(next); setAddTblPicked([]); setAddTblQ(""); if (next) runDiscoverTables(viewSrc.id, false); },
                                    title: viewSrc.kind === "local" ? "把文件夹中更多的文件信息拉取到列表（不在磁盘新建文件）" : "从数据源里把其他已有的表拉取到列表（不在数据库新建表）",
                                    style: { marginBottom: "0" },
                                  }, viewSrc.kind === "local" ? "+ 拉取更多文件" : "+ 拉取更多表"),
                                  React.createElement("div", { style: { position: "relative", marginTop: "8px", marginBottom: "8px" } },
                                    React.createElement("input", {
                                      className: "dv-in dv-search-in", value: tableQ, placeholder: viewSrc.kind === "local" ? "搜索表名 / 文件名…" : "搜索表名…",
                                      onChange: (e) => setTableQ(e.target.value),
                                    }),
                                    tableQ ? React.createElement("button", { type: "button", onClick: () => setTableQ(""), style: { position: "absolute", right: "7px", top: "6px", width: "20px", height: "20px", border: 0, borderRadius: "50%", background: "rgba(100,116,139,0.15)", color: "var(--dsw-alias-label-secondary)", cursor: "pointer", fontSize: "12px", lineHeight: "20px", padding: 0 } }, "×") : null,
                                  ),
                                  addTblOpen ? renderAddPanel() : null,
                                ),
                                React.createElement("div", { className: "dv-ws-tables", style: { maxHeight: "calc(100vh - 330px)", overflowY: "auto", flexShrink: 1 } },
                                  React.createElement("div", { style: { padding: "4px 8px 8px", fontSize: "11.5px", color: "var(--dsw-alias-label-secondary, #64748b)", display: "flex", alignItems: "center", justifyContent: "space-between" } },
                                    React.createElement("span", null, srcTotal > mergedRows.length ? ("已收录 " + mergedRows.length + " / 源内共 " + srcTotal + " 张") : ("共 " + mergedRows.length + " 张表")),
                                    React.createElement("span", { style: { fontSize: "11px", color: "#16a34a" } }, "已同步 " + syncedCount),
                                  ),
                                  mergedRows.filter((x) => { const tq = tableQ.trim().toLowerCase(); return !tq || String(x.displayName).toLowerCase().includes(tq) || String(x.tableId).toLowerCase().includes(tq); }).map((x) => {
                                    const on = !viewSrcArchive && wsTable && wsTable.tableId === x.tableId;
                                    const colN = x.synced ? x.columns.length : 0;
                                    const pendN = (x.profile && Array.isArray(x.profile.pending)) ? x.profile.pending.length : 0;
                                    return React.createElement("div", {
                                      key: x.tableId, className: "dv-ws-tbl-row" + (on ? " dv-ws-tbl-row-on" : ""),
                                      title: x.tableId + (x.synced ? "（已同步，点击直接查看）" : "（未同步，点击同步这张表字段信息）"),
                                      onClick: () => {
                                        setTbl(x.tableId); setViewSrcArchive(false); setDetailTab("data");
                                        if (!x.synced) ensureTableSyncedOnce(viewSrc.id, x.tableId, false);
                                      },
                                    },
                                      React.createElement("span", { style: { color: "var(--dsw-alias-label-tertiary, #94a3b8)", display: "inline-flex", flexShrink: 0 } }, dvKindIcon("sheet", 14)),
                                      React.createElement("span", { className: "dv-ellipsis", style: { flex: 1, minWidth: 0 } }, x.displayName),
                                      pendN ? React.createElement("span", { style: { fontSize: "10px", color: "#b45309", background: "rgba(245,158,11,0.14)", borderRadius: "6px", padding: "1px 5px", marginRight: "4px", flexShrink: 0 } }, "待批" + pendN) : null,
                                      rmTblConfirmId === x.tableId
                                        ? [
                                            React.createElement("div", { key: "m", style: { position: "fixed", inset: 0, zIndex: 500, background: "transparent" }, onClick: (e) => { e.stopPropagation(); setRmTblConfirmId(null); } }),
                                            React.createElement("button", { key: "b", title: "点击确认从列表移除；点空白处取消", style: { position: "relative", zIndex: 501, height: "20px", padding: "0 6px", borderRadius: "5px", border: "1px solid #fecaca", background: "#fee2e2", color: "#dc2626", fontSize: "10.5px", fontWeight: 500, cursor: "pointer", whiteSpace: "nowrap", flexShrink: 0 }, onClick: (e) => { e.stopPropagation(); runRemoveTable(x.tableId); } }, "移除"),
                                          ]
                                        : x.synced
                                          ? React.createElement("span", { style: { fontSize: "10.5px", color: "#16a34a", flexShrink: 0, whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: "3px" } },
                                              React.createElement("span", { style: { width: "5px", height: "5px", borderRadius: "50%", background: "#22c55e" } }),
                                              (colN ? colN + "列 · " : "") + "已同步")
                                          : React.createElement("span", { style: { fontSize: "10.5px", color: "#94a3b8", flexShrink: 0, whiteSpace: "nowrap" } }, "未同步"),
                                    );
                                  }),
                                  mergedRows.length === 0 ? React.createElement("div", { style: { padding: "14px 8px", fontSize: "11.5px", color: "#94a3b8", textAlign: "center" } }, "当前还没有已添加的表") : null,

                                ),
                              );
                            })(),
                            React.createElement(ColResizer, { currentWidth: browseLayout.tbl, min: 180, max: browseLayout.maxes.tbl, defaultWidth: 220, onChange: (v) => setColWField("tbl", v) }),
                            React.createElement("div", { style: { flex: 1, minWidth: 0 } },
                              formErrNotice,
                              probeErrCard || null,
                              viewSrcArchive
                                ? (() => {
                                    const srcTbls = ((index && index.tables) || []).filter((t) => t.sourceId === viewSrc.id);
                                    const srcProf = (viewSrc && viewSrc.profile) || null;
                                    const srcRulesN = srcProf && Array.isArray(srcProf.rules) ? srcProf.rules.length : 0;
                                    // 单表数据源：源档案直接共用唯一那张表的数据档案，不重复维护第二套概述（源级已有补充可折叠展开管理，不丢历史数据）
                                    if (srcTbls.length === 1) {
                                      const one = srcTbls[0];
                                      return React.createElement("div", null,
                                        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px", flexWrap: "wrap" } },
                                          React.createElement("span", { style: { fontSize: "14px", fontWeight: 600, color: "#1e293b" } }, "数据源档案 · " + (viewSrc.name || viewSrc.id)),
                                          React.createElement("span", { style: { fontSize: "11px", color: "#15803d", background: "rgba(34,197,94,0.1)", padding: "2px 8px", borderRadius: "10px", fontWeight: 500, whiteSpace: "nowrap" } }, "仅 1 张表 · 共用表档案"),
                                          React.createElement("div", { style: { marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: "8px", flexShrink: 0 } }, makeOutlineToolBtn(testingSrc === viewSrc.id ? "测试中…" : "测试连接", () => testConnectionNow(viewSrc.id), testingSrc === viewSrc.id, "对整个数据源生效：测试连接账号与权限是否可用（不改动字段或规则）"), makeQueryBtn("查询数据", () => openSourceQuery(viewSrc), "打开查询弹窗（选择工作区与对话流程）"))),
                                        connTestNoticeNode,
                                        React.createElement("div", { style: { marginBottom: "14px", padding: "11px 14px", borderRadius: "10px", background: "#f0f9ff", border: "1px solid rgba(14,165,233,0.18)", fontSize: "12px", color: "#334155", lineHeight: 1.65, display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } },
                                          React.createElement("span", { style: { flex: 1, minWidth: "200px" } },
                                            "本数据源当前仅有 1 张表（", React.createElement("strong", null, one.displayName || one.tableId), "），「这个源是什么、怎么用」与「这张表是什么、怎么用」完全等同。为避免重复维护，下面直接展示这张表的数据档案，查这个源时 AI 也会自动使用这份规则。",
                                            srcRulesN > 0 ? React.createElement("span", { style: { color: "#0369a1", marginLeft: "4px" } }, "（另有源级补充规则 " + srcRulesN + " 条同时生效）") : null,
                                          ),
                                          srcProf || srcRulesN > 0 ? React.createElement("button", {
                                            type: "button", onClick: () => setViewSrcExtraOpen(!viewSrcExtraOpen),
                                            style: { border: 0, background: "transparent", color: "#2563eb", fontSize: "11.5px", cursor: "pointer", whiteSpace: "nowrap", fontWeight: 500 },
                                          }, viewSrcExtraOpen ? "收起源级补充" : "源级补充说明") : null,
                                        ),
                                        viewSrcExtraOpen ? React.createElement("div", { style: { marginBottom: "16px", padding: "12px", borderRadius: "10px", background: "#f8fafc", border: "1px dashed rgba(15,23,42,0.12)" } },
                                          React.createElement("div", { style: { fontSize: "11.5px", color: "#64748b", marginBottom: "8px" } }, "源级补充（可选）：只有当这 1 张表所在的库还有跨表通用要求时才需要在这里单独写；平时留空即可。"),
                                          React.createElement(DataProfileView, { profile: srcProf, scope: "source", sourceId: viewSrc.id, tableId: undefined, sourceName: viewSrc.name, busy: profileUiBusy, aiBusy: profileAiBusy, aiTag: profileAiTag, notice: index ? index.profileNotice : null, onAction: (cmd) => runProfileUiAction(Object.assign({}, cmd, { sourceId: viewSrc.id, tableId: undefined })) }),
                                        ) : null,
                                        React.createElement(DataProfileView, { profile: one.profile || null, scope: "table", sourceId: viewSrc.id, tableId: one.tableId, displayName: one.displayName || one.tableId, sourceName: viewSrc.name, sampleColumns: (one.columns || []).map((c) => c.name || c), busy: profileUiBusy, aiBusy: profileAiBusy, aiTag: profileAiTag, notice: index ? index.profileNotice : null, onAction: (cmd) => runProfileUiAction(Object.assign({}, cmd, { sourceId: viewSrc.id, tableId: one.tableId })) }),
                                      );
                                    }
                                    // 多表数据源：源档案只管库级定位与跨表规则；下方自动汇总各表一句话用途供找表导航（实时读表概述，绝不手抄第二份）
                                    const navCard = React.createElement("details", { style: { background: "#fff", border: "1px solid rgba(15,23,42,0.08)", borderRadius: "12px", marginBottom: "14px", overflow: "hidden" } },
                                      React.createElement("summary", { style: { padding: "10px 16px", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", background: "#fafcff", cursor: "pointer", listStyle: "none", userSelect: "none" } },
                                        React.createElement("span", { style: { fontSize: "12.5px", fontWeight: 600, color: "#1e293b" } }, "库内各表用途速览（" + srcTbls.length + " 张表，点击展开）"),
                                        React.createElement("span", { style: { fontSize: "11px", color: "#94a3b8", marginLeft: "auto" } }, "点表名直达表档案 ›"),
                                      ),
                                      React.createElement("div", { style: { padding: "6px 10px" } },
                                        srcTbls.map((t) => {
                                          const sum = (t.profile && t.profile.overview && t.profile.overview.summary) || "";
                                          return React.createElement("button", {
                                            type: "button", key: t.tableId,
                                            onClick: () => { setTbl(t.tableId); setViewSrcArchive(false); setDetailTab("profile"); },
                                            title: "点击进入「" + (t.displayName || t.tableId) + "」的数据档案",
                                            style: { width: "100%", textAlign: "left", border: 0, background: "transparent", padding: "8px 8px", borderRadius: "8px", cursor: "pointer", display: "flex", alignItems: "flex-start", gap: "9px" },
                                          },
                                            React.createElement("span", { style: { marginTop: "2px", color: "#64748b", display: "inline-flex", flexShrink: 0 } }, dvKindIcon("sheet", 14)),
                                            React.createElement("span", { style: { fontSize: "12.5px", fontWeight: 600, color: "#1d4ed8", minWidth: "110px", maxWidth: "180px", flexShrink: 0 }, className: "dv-ellipsis" }, t.displayName || t.tableId),
                                            React.createElement("span", { style: { fontSize: "12px", color: sum ? "#475569" : "#94a3b8", flex: 1, lineHeight: 1.55 } }, sum || "尚未填写一句话用途（点击去补充）"),
                                            React.createElement("span", { style: { color: "#cbd5e1", fontSize: "14px", lineHeight: 1.2 } }, "›"),
                                          );
                                        }),
                                        srcTbls.length === 0 ? React.createElement("div", { style: { padding: "12px", fontSize: "12px", color: "#94a3b8", textAlign: "center" } }, "当前还没有已添加的表") : null,
                                      ),
                                    );
                                    return React.createElement("div", null,
                                      React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "14px", flexWrap: "wrap" } },
                                        React.createElement("span", { style: { fontSize: "14px", fontWeight: 600, color: "#1e293b" } }, "数据源档案 · " + (viewSrc.name || viewSrc.id)),
                                        React.createElement("div", { style: { marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: "8px", flexShrink: 0 } }, makeOutlineToolBtn(testingSrc === viewSrc.id ? "测试中…" : "测试连接", () => testConnectionNow(viewSrc.id), testingSrc === viewSrc.id, "对整个数据源生效：测试连接账号与权限是否可用（不改动字段或规则）"), makeQueryBtn("查询数据", () => openSourceQuery(viewSrc), "打开查询弹窗（选择工作区与对话流程）"))),
                                      connTestNoticeNode,
                                      React.createElement(DataProfileView, { profile: srcProf, scope: "source", sourceId: viewSrc.id, tableId: undefined, sourceName: viewSrc.name, busy: profileUiBusy, aiBusy: profileAiBusy, aiTag: profileAiTag, notice: index ? index.profileNotice : null, overviewExtra: navCard, onAction: (cmd) => runProfileUiAction(Object.assign({}, cmd, { sourceId: viewSrc.id, tableId: undefined })) }),
                                    );
                                  })()
                                : detailPane,
                            ),
                          ),
                  )
                  : null,
            ),
          ),
          React.createElement(QuerySessionModal, { open: !!queryModalInfo, tableInfo: queryModalInfo, ctx, writer, dirBrowse: index ? index.workspaceDirBrowse : null, tplConfig: activeTplConfig, onOpenSettings: () => { setSettingsTab("tpl"); setTplSettingsOpen(true); }, onClose: () => setQueryModalInfo(null) }),
          settingsModalNode,
  );
}
// ---- 原生 @ 引用源（宿主 ctx.inputTriggers.registerSource；复用 DSH 菜单与 chip 渲染）----
function dvRefToClip(ref) {
  if (typeof ref !== 'string') return String(ref || '');
  if (ref.startsWith('src:')) return '@' + ref.slice(4);
  if (ref.startsWith('tbl:')) { const r = ref.slice(4); const i = r.indexOf(':'); return i > 0 ? '@' + r.slice(0, i) + '.' + r.slice(i + 1) : '@' + r; }
  return ref;
}
function createDataVoiceSource(ctx) {
  let cached = null;
  let cachedAt = 0;
  let inflight = null;
  const getIndex = () => {
    if (cached && Date.now() - cachedAt < 2000) return Promise.resolve(cached);
    if (inflight) return inflight;
    inflight = Promise.resolve(loadIndex(ctx)).then((idx) => {
      inflight = null;
      if (idx && Array.isArray(idx.sources)) { cached = idx; cachedAt = Date.now(); return idx; }
      return cached || { sources: [], tables: [] };
    }).catch(() => { inflight = null; return cached || { sources: [], tables: [] }; });
    return inflight;
  };
  try { if (ctx.remote && typeof ctx.remote.$on === 'function') ctx.remote.$on('settings/document-updated', () => { cachedAt = 0; }); } catch { }
  const kindLabel = (k) => KIND_LABEL[k] || k || '';
  return {
    trigger: '@',
    name: 'dataVoice', // 必须与 onPick insert.source 一致（controller.serializeReference 按 s.name === source 查 codec）
    order: 3,
    showGroupTitle: false,
    async candidates(_session, req) {
      const idx = await getIndex();
      if (req.signal && req.signal.aborted) return [];
      const sources = Array.isArray(idx.sources) ? idx.sources : [];
      const tables = Array.isArray(idx.tables) ? idx.tables : [];
      const query = String((req && req.query) || '');
      const q = query.toLowerCase();
      // 下钻态：@<源id>/<过滤词> → 显示该源所有表 + 整个源选项
      const drillSrc = sources.find((s) => query === s.id + '/' || query.startsWith(s.id + '/'));
      if (drillSrc) {
        const sub = query.slice(drillSrc.id.length + 1).toLowerCase();
        const rows = [];
        if (!sub) rows.push({
          name: drillSrc.id, label: drillSrc.name + '（整个数据源）',
          description: '引用该源全部表，由 agent 按需选表', section: drillSrc.name,
          value: 'src:' + drillSrc.id,
        });
        for (const t of tables) {
          if (t.sourceId !== drillSrc.id) continue;
          const hay = (String(t.tableId) + ' ' + String(t.displayName || '') + ' ' + (t.tags || []).join(' ')).toLowerCase();
          if (sub && !hay.includes(sub)) continue;
          rows.push({
            name: t.sourceId + '.' + t.tableId,
            label: t.displayName && t.displayName !== t.tableId ? (t.displayName + ' · ' + t.tableId) : t.tableId,
            description: kindLabel(t.kind) + ' · ' + drillSrc.name, section: drillSrc.name + ' / 表',
            value: 'tbl:' + t.sourceId + ':' + t.tableId,
          });
        }
        return rows.slice(0, 60);
      }
      // 根态：按关键字搜数据源（可 Tab/点击下钻）与数据表（可直接引用）
      const rows = [];
      for (const s of sources) {
        const tCount = tables.filter((x) => x.sourceId === s.id).length;
        const hay = (String(s.id) + ' ' + String(s.name || '')).toLowerCase();
        if (q && !hay.includes(q)) continue;
        rows.push({
          name: s.id, label: s.name || s.id,
          description: kindLabel(s.kind) + ' · ' + tCount + ' 张表' + (s.visibility === 'shared' ? ' · 公共' : ''),
          section: '数据源', drill: true, value: 'src:' + s.id,
        });
      }
      if (q) {
        let n = 0;
        for (const t of tables) {
          if (n >= 15) break;
          const hay = (String(t.tableId) + ' ' + String(t.displayName || '') + ' ' + String(t.sourceName || '') + ' ' + (t.tags || []).join(' ')).toLowerCase();
          if (!hay.includes(q)) continue;
          rows.push({
            name: t.sourceId + '.' + t.tableId,
            label: t.displayName && t.displayName !== t.tableId ? (t.displayName + '（' + t.sourceId + '.' + t.tableId + '）') : (t.sourceId + '.' + t.tableId),
            description: kindLabel(t.kind) + ' · ' + (t.sourceName || t.sourceId), section: '数据表',
            value: 'tbl:' + t.sourceId + ':' + t.tableId,
          });
          n++;
        }
      }
      return rows;
    },
    onPick(pick) {
      const c = pick && pick.candidate;
      const v = c && c.value;
      if (typeof v !== 'string') return undefined;
      if (v.startsWith('src:')) {
        const srcId = v.slice(4);
        if (pick.action === 'drill') return { text: srcId + '/', continue: true };
        return { insert: { source: 'dataVoice', ref: v, label: (c.label || srcId).replace(/（整个数据源）$/, ''), appearance: 'folder', clipboardText: '@' + srcId } };
      }
      if (v.startsWith('tbl:')) {
        const rest = v.slice(4);
        const colon = rest.indexOf(':');
        if (colon < 0) return undefined;
        const srcId = rest.slice(0, colon);
        const tableId = rest.slice(colon + 1);
        return { insert: { source: 'dataVoice', ref: v, label: srcId + '.' + tableId, appearance: 'file', clipboardText: '@' + srcId + '.' + tableId } };
      }
      return undefined;
    },
    codec: {
      clipboardText(ref) {
        return dvRefToClip(ref);
      },
      async serialize(ref) {
        const idx = await getIndex().catch(() => ({ sources: [] }));
        const sources = Array.isArray(idx.sources) ? idx.sources : [];
        const esc = (s) => String(s == null ? "" : s).split("&").join("&amp;").split(String.fromCharCode(34)).join("&quot;");
        if (typeof ref === "string" && ref.startsWith("tbl:")) {
          const r = ref.slice(4); const i = r.indexOf(":");
          const src = i > 0 ? r.slice(0, i) : r; const tbl = i > 0 ? r.slice(i + 1) : "";
          const s = sources.find((x) => x.id === src);
          const label = src + "." + tbl;
          return "<data_source ref=\"src:" + esc(src) + "\" kind=\"" + esc((s && s.kind) || "") + "\" label=\"" + esc(label) + "\" appearance=\"file\" sourceId=\"" + esc(src) + "\" tableId=\"" + esc(tbl) + "\"/>";
        }
        if (typeof ref === "string" && ref.startsWith("src:")) {
          const src = ref.slice(4);
          const s = sources.find((x) => x.id === src);
          const label = (s && (s.name || s.id)) || src;
          return "<data_source ref=\"src:" + esc(src) + "\" kind=\"" + esc((s && s.kind) || "") + "\" label=\"" + esc(label) + "\" appearance=\"folder\" sourceId=\"" + esc(src) + "\"/>";
        }
        return String(ref || "");
      },
    },
    openReference() { return false; },
  };
}

function apply(ctx) {
  try {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), "data-voice: dictionaries");

  // 面板写通道（configForms）+ 组件样式（hover/按钮/输入框；主题继承 currentColor）
  const writer = createSourcesWriter(ctx);
  if (!writer) {
    try { ctx.logger && ctx.logger.warn && ctx.logger.warn("[data-voice] configForms 不可用——面板添加降级为只读"); } catch { }
  }
  ctx.effect(() => {
    const style = document.createElement("style");
    style.textContent = [
      '.dv-panel-root{font-family:var(--dsw-font-family-text, inherit)}',
      '.dv-panel-root textarea:focus,.dv-panel-root input:focus{border-color:rgba(59,130,246,0.6)!important;box-shadow:0 0 0 3px rgba(59,130,246,0.12)!important}',
      '.dv-prompt-box:focus-within{border-color:rgba(59,130,246,0.5)!important;box-shadow:0 0 0 3px rgba(59,130,246,0.08)!important}',
      '.dv-panel-root .dv-primary-btn,.dv-panel-root .dv-sub-btn{display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-sizing:border-box}',
      '.dv-inline-btn{display:inline-flex!important;align-items:center!important;justify-content:center!important;line-height:1.2!important;box-sizing:border-box}',
      '.dv-kind-select-btn{width:100%!important;box-sizing:border-box!important;display:flex!important;align-items:center!important;justify-content:space-between!important;line-height:1.2!important}',

      '.dv-prompt-box textarea{box-shadow:none!important}',
      '.dv-row-del-btn{opacity:0;transition:opacity .12s}',
      '.dv-sub-input-row:hover .dv-row-del-btn{opacity:1}',
      '.dv-src-qry-btn{display:none}',
      '.dv-src-row:hover .dv-src-qry-btn{display:inline-block}',
      '.dv-kind-opt:hover{background:#f1f5f9!important}',
      '.dv-kind-opt:hover span{color:inherit}',
      '.dv-clean-card{background:var(--dsw-alias-bg-layer-1,#ffffff);border:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,0.07));border-radius:14px;box-shadow:0 1px 2px rgba(15,23,42,0.02)}',
      '.dv-icon-tile{width:34px;height:34px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}',
      '.dv-ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dv-icon-btn{width:22px;height:22px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,#94a3b8);font-size:16px;line-height:20px;cursor:pointer;opacity:0;transition:opacity .15s,background .15s,color .15s}',
      '.dv-icon-btn:hover{opacity:1!important;background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,0.06));color:var(--dsw-alias-label-error,#ef4444)}',
      '.dv-tbl-item{display:flex;align-items:center;gap:9px;padding:9px 13px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,0.06));background:var(--dsw-alias-bg-layer-1,#ffffff);cursor:pointer;transition:background .14s,border-color .14s}',
      '.dv-tbl-item:hover{background:var(--dsw-alias-bg-layer-2,#f8fafc)}',
      '.dv-schema-table{width:100%;border-collapse:collapse;font-size:12.5px}',
      '.dv-schema-table th{text-align:left;font-weight:500;font-size:12px;color:var(--dsw-alias-label-tertiary,#94a3b8);padding:7px 10px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,0.08));background:var(--dsw-alias-bg-layer-2,rgba(15,23,42,0.025))}',
      '.dv-schema-table td{padding:7px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,0.05));color:var(--dsw-alias-label-primary,#1e293b)}',
      '.dv-in{width:100%;box-sizing:border-box;padding:8px 11px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,0.12));background:var(--dsw-alias-bg-base,#ffffff);color:var(--dsw-alias-label-primary,#0f172a);font:inherit;font-size:13px;transition:border-color .15s,box-shadow .15s}',
      '.dv-in::placeholder{color:var(--dsw-alias-label-tertiary,#94a3b8)}',
      '.dv-in:focus{outline:none;border-color:#4f8cff;box-shadow:0 0 0 3px rgba(59,130,246,0.12)}',
      '.dv-track{display:inline-flex;gap:2px;padding:3px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,#f1f5f9)}',
      '.dv-track-btn{padding:6px 15px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#64748b);font:inherit;font-size:13px;cursor:pointer;transition:background .15s,color .15s}',
      '.dv-track-btn:hover{color:var(--dsw-alias-label-primary,#0f172a)}',
      '.dv-track-on{background:var(--dsw-alias-bg-base,#ffffff)!important;color:var(--dsw-alias-label-primary,#0f172a)!important;font-weight:600;box-shadow:0 1px 3px rgba(15,23,42,0.08)}',
      '.dv-db-opt{display:flex;align-items:center;gap:10px;padding:8px 11px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,0.07));background:var(--dsw-alias-bg-base,#ffffff);cursor:pointer}',
      '.dv-db-opt:hover{background:var(--dsw-alias-bg-layer-2,#f8fafc)}',
      '.dv-db-opt-on,.dv-db-opt-on:hover{border-color:#4f8cff;background:rgba(79,140,255,0.06)}',
      '.dv-link-btn{padding:3px 8px;border:0;border-radius:6px;background:transparent;color:#3b82f6;font:inherit;font-size:12px;cursor:pointer}',
      '.dv-link-btn:hover{background:rgba(59,130,246,0.08)}',
      '.dv-db-opt-added,.dv-db-opt-added:hover{cursor:default;background:var(--dsw-alias-bg-layer-2,#f8fafc);border-color:var(--dsw-alias-border-l1,rgba(15,23,42,0.05));opacity:0.68}',
      '.dv-back-btn{padding:5px 10px;border:0;border-radius:8px;background:transparent;color:#3b82f6;font:inherit;font-size:13px;cursor:pointer;white-space:nowrap}',
      '.dv-back-btn:hover{background:rgba(59,130,246,0.08)}',
      '.dv-search-in{height:32px!important;padding:5px 28px 5px 12px!important;font-size:12.5px!important;border-radius:8px!important}',
      '@keyframes dvSkel{0%,100%{opacity:.55}50%{opacity:1}}',
      '.dv-skel{background:var(--dsw-alias-bg-layer-2,#f1f5f9)!important;border:0!important;animation:dvSkel 1.4s ease-in-out infinite}',
      '.dv-browse-grid{display:grid;grid-template-columns:164px 252px minmax(0,1fr);gap:18px;margin-top:18px;align-items:start}',
      '.dv-facet-item{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 9px;border-radius:8px;font-family:inherit;font-size:12.5px;line-height:18px;color:var(--dsw-alias-label-secondary,#64748b);cursor:pointer;border:0;background:transparent;width:100%;text-align:left;transition:background .14s,color .14s}',
      '.dv-facet-item:hover{background:var(--dsw-alias-bg-layer-2,#f8fafc)}',
      '.dv-facet-item-on,.dv-facet-item-on:hover{background:rgba(79,140,255,0.10);color:#2563eb;font-weight:600}',
      '.dv-facet-count{font-size:11px;color:var(--dsw-alias-label-tertiary,#94a3b8);font-weight:400;flex-shrink:0}',
      '.dv-facet-item-on .dv-facet-count{color:#2563eb}',
      '.dv-src-row{display:flex;align-items:center;gap:10px;padding:9px 11px;border-radius:11px;border:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,0.07));background:var(--dsw-alias-bg-layer-1,#ffffff);cursor:pointer;position:relative;transition:background .14s,border-color .14s,box-shadow .14s}',
      '.dv-src-row:hover{background:var(--dsw-alias-bg-layer-2,#f8fafc)}',
      '.dv-src-row-on,.dv-src-row-on:hover{border-color:#4f8cff;background:rgba(79,140,255,0.06);box-shadow:0 0 0 2px rgba(79,140,255,0.08)}',
      '.dv-src-del-btn{position:absolute;right:8px;top:50%;transform:translateY(-50%);background:var(--dsw-alias-bg-layer-1,#fff)!important;border:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,0.1))!important;border-radius:6px;box-shadow:0 1px 3px rgba(15,23,42,0.08)}',
      '.dv-src-row:hover .dv-src-del-btn{opacity:0.85}',
      '.dv-facet-select-wrap{display:none;flex-direction:column;gap:6px;margin-bottom:8px}',
      '.dv-facet-select{height:30px;padding:3px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,0.12));background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}',
      '.dv-ws-split{display:grid;grid-template-columns:220px minmax(0,1fr);gap:16px;align-items:start}',
      '.dv-ws-tables{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,0.07));border-radius:12px;padding:7px}',
      '.dv-ws-tbl-row{display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:8px;cursor:pointer;font-size:13px;color:var(--dsw-alias-label-primary,#1e293b);transition:background .14s,color .14s}',
      '.dv-ws-tbl-row:hover{background:var(--dsw-alias-bg-layer-2,#f8fafc)}',
      '.dv-ws-tbl-row-on,.dv-ws-tbl-row-on:hover{background:rgba(79,140,255,0.11);color:#2563eb;font-weight:600}',
      '.dv-preview-table{border-collapse:collapse;font-size:12px;min-width:100%}',
      '.dv-preview-table th{text-align:left;font-weight:500;font-size:11.5px;color:var(--dsw-alias-label-secondary,#64748b);padding:6px 10px;background:var(--dsw-alias-bg-layer-2,#f8fafc);border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,0.08));white-space:nowrap}',
      '.dv-preview-table td{padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,0.05));color:var(--dsw-alias-label-primary,#1e293b);white-space:nowrap;max-width:240px;overflow:hidden;text-overflow:ellipsis}',
      '.dv-detail-schema th{white-space:nowrap;padding:6px 8px}',
      '.dv-detail-schema td{padding:6px 8px}',
      '@media (max-width:1580px){.dv-browse-grid{grid-template-columns:148px 238px minmax(0,1fr)}.dv-ws-split{grid-template-columns:200px minmax(0,1fr)}}',
      '@media (max-width:1180px){.dv-browse-grid{grid-template-columns:244px minmax(0,1fr)}.dv-facet-col{display:none}.dv-facet-select-wrap{display:flex}}',
      '@media (max-width:960px){.dv-ws-split{grid-template-columns:1fr}.dv-ws-tables{max-height:210px!important}}',
      '.dv-add-cols{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;align-items:stretch}',
      '.dv-add-card{padding:15px 16px;border:1.5px solid var(--dsw-alias-border-l1,rgba(15,23,42,0.08));transition:border-color .15s,box-shadow .15s}',
      '.dv-add-card-on{border-color:#4f8cff!important;box-shadow:0 0 0 3px rgba(79,140,255,0.10)}',
      '.dv-radio-dot{width:14px;height:14px;border-radius:50%;border:1.5px solid #cbd5e1;background:#fff;flex-shrink:0;box-sizing:border-box}',
      '.dv-radio-on{border-color:#3b82f6!important;background:#3b82f6;box-shadow:inset 0 0 0 3px #fff}',
      '.dv-add-entry-btn{width:100%;height:33px;border-radius:9px;border:1px solid rgba(59,130,246,0.28);background:rgba(59,130,246,0.06);color:#2563eb;font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;transition:background .14s,border-color .14s}',
      '.dv-add-entry-btn:hover{background:rgba(59,130,246,0.12);border-color:rgba(59,130,246,0.45)}',
      '.dv-form-band{display:grid;grid-template-columns:minmax(180px,1.05fr) minmax(180px,0.85fr) minmax(280px,1.7fr);gap:16px;align-items:start}',
      '@media (max-width:1600px){.dv-add-cols{grid-template-columns:repeat(2,minmax(0,1fr))}}',
      '@media (max-width:960px){.dv-add-cols{grid-template-columns:1fr}.dv-form-band{grid-template-columns:1fr}}',
      '.dv-preview-scroll thead th{position:sticky;top:0;z-index:1;box-shadow:0 1px 0 rgba(15,23,42,0.06)}',
      '.dv-pv-scroll-x{scrollbar-width:thin;scrollbar-color:rgba(100,116,139,0.4) rgba(148,163,184,0.1)}',
      '.dv-pv-scroll-x::-webkit-scrollbar{height:8px;width:8px}',
      '.dv-pv-scroll-x::-webkit-scrollbar-thumb{background:rgba(100,116,139,0.38);border-radius:4px}',
      '.dv-pv-scroll-x::-webkit-scrollbar-thumb:hover{background:rgba(100,116,139,0.6)}',
      '.dv-pv-scroll-x::-webkit-scrollbar-track{background:rgba(148,163,184,0.1)}',
      '.dv-cred-row{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,rgba(15,23,42,0.08));background:var(--dsw-alias-bg-base,#fff);cursor:pointer;transition:border-color .14s,background .14s}',
      '.dv-cred-row:hover{background:var(--dsw-alias-bg-layer-2,#f8fafc)}',
      '.dv-cred-row-on,.dv-cred-row-on:hover{border-color:#4f8cff;background:rgba(79,140,255,0.05)}',
      '.dv-bq-opt:hover{background:rgba(59,130,246,0.09)!important}',
      '.dv-bq-opt-on{background:rgba(59,130,246,0.07)}',
      '@media (max-width: 1180px){.dv-cand-grid{grid-template-columns:1fr!important}}',
      '.dv-primary-btn{padding:7px 16px;border-radius:9px;border:0;background:#3b82f6;color:#ffffff;font:inherit;font-size:13px;font-weight:500;cursor:pointer;box-shadow:0 1px 2px rgba(59,130,246,0.25);transition:background .15s,opacity .15s;white-space:nowrap}',
      '.dv-primary-btn:hover{background:#2563eb}',
      '.dv-primary-btn:disabled{opacity:0.55;cursor:default}',
      '.dv-sub-btn{padding:7px 14px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,0.10));background:var(--dsw-alias-bg-layer-1,#ffffff);color:var(--dsw-alias-label-primary,#334155);font:inherit;font-size:13px;cursor:pointer;white-space:nowrap;transition:background .14s,border-color .14s}',
      '.dv-sub-btn:hover{background:var(--dsw-alias-bg-layer-2,#f8fafc)}',
      '.dv-sub-btn:disabled{opacity:0.55;cursor:default}',
      '.dv-sub-sm{padding:4px 11px;font-size:12px;border-radius:8px}',
      '.dv-cap{padding:4px 12px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,0.10));background:var(--dsw-alias-bg-base,#ffffff);color:var(--dsw-alias-label-secondary,#64748b);font:inherit;font-size:12px;line-height:18px;cursor:pointer;transition:all .14s;white-space:nowrap}',
      '.dv-cap:hover{border-color:#93c5fd;color:#2563eb;background:rgba(59,130,246,0.04)}',
      '.dv-cap-on,.dv-cap-on:hover{border-color:#93c5fd;background:#eff6ff;color:#2563eb;font-weight:500}',
      '.dv-pill{font-size:11px;padding:1px 7px;border-radius:999px;background:rgba(100,116,139,0.1);color:var(--dsw-alias-label-secondary,#64748b)}',
    ].join("\n");

    document.head.appendChild(style);
    return () => style.remove();
  }, "data-voice: panel styles");

  // slots 注册统一带错误捕获：重复注册若抛错会静默回滚全部 slots（真机踩坑）。
  const safeSlots = (slotName, makeReg, component) => ctx.effect(() => {
    try {
      return ctx.slots.inject(slotName, () => ctx.slots.register(makeReg(), component));
    } catch (error) {
      try { window.__DV_SLOT_ERR__ = (window.__DV_SLOT_ERR__ || []).concat(slotName + ": " + (error && error.message)); } catch { }
    }
  }, slotName);

  // 左侧栏入口（sidebar.panellist：id + order + label → 图标组件）
  safeSlots("sidebar.panellist", () => ({
    name: "sidebar.panellist", id: PANEL_ID, order: 100, label: () => { try { const v = ctx.locale && typeof ctx.locale.bind === "function" ? ctx.locale.bind(NS)("panel") : ""; return v || "数据源"; } catch { return "数据源"; } }, locale: NS,
  }), DataVoiceIcon);

  // 面板内容（main 槽 keyed = PANEL_ID；无 Session 绑定）
  safeSlots("main", () => ({
    name: "main", key: PANEL_ID, locale: NS,
  }), (props) => DataVoicePanel(ctx, writer, props && props.renderFactorySlot));

  // 新建会话输入框上方快捷数据卡片（conversation.input.dock；关闭时组件直接返回 null 零渲染）
  safeSlots("conversation.input.dock", () => ({
    name: "conversation.input.dock", id: "datavoice-starter-cards", order: 30,
  }), (props) => DataVoiceStarterPanel(Object.assign({ ctx, writer }, props || {})));

  // @ 引用：接入宿主原生 inputTriggers（菜单/键盘导航/chip 插入全部由 DSH 原生渲染）
  try {
    ctx.effect(() => {
      try {
        return ctx.inject(["inputTriggers"], (scope) => {
          try { scope.effect(() => scope.inputTriggers.registerSource(createDataVoiceSource(ctx)), "data-voice: @ source"); } catch (e) { try { window.__DV_AT_ERR__ = String(e && e.stack || e); } catch { } }
        });
      } catch (e) { try { window.__DV_AT_ERR__ = String(e && e.message || e); } catch { } }
    }, "data-voice: inputTriggers inject");
  } catch (e) { try { window.__DV_AT_ERR__ = String(e && e.message || e); } catch { } }

  // 已发送消息中的 <data_source ...>…</data_source> 渲染成原生 Tag 胶囊（不暴露 XML 原文）
  try {
    ctx.effect(() => {
      try {
        return ctx.inject(["uiConversation", "slots"], (scope) => {
          try {
            scope.effect(() => scope.uiConversation.userText.register({
              id: "dataSource", order: 20,
              match(text, from) {
                if (typeof text !== "string") return undefined;
                const idx = text.indexOf("<data_source ", from);
                if (idx < 0) return undefined;
                const gt = text.indexOf(">", idx);
                if (gt < 0) return undefined;
                let end = gt + 1;
                if (text[gt - 1] !== "/") {
                  const ci = text.indexOf("</data_source>", gt);
                  if (ci < 0) return undefined;
                  end = ci + "</data_source>".length;
                }
                const head = text.slice(idx, gt);
                const attr = (k) => {
                  const m = head.match(new RegExp(k + '="([^"]*)"'));
                  return m ? m[1].split("&quot;").join('"').split("&amp;").join("&") : "";
                };
                const refVal = attr("ref") || attr("sourceId");
                const label = attr("label") || refVal || "@数据源";
                let appearance = attr("appearance");
                if (appearance !== "file" && appearance !== "folder") appearance = attr("tableId") ? "file" : "folder";
                return { id: "dataSource", start: idx, end, data: { label, appearance } };
              },
            }), "data-voice: userText rule");
            scope.effect(() => scope.slots.inject("conversation.user.text.node", () => scope.slots.register({
              name: "conversation.user.text.node", key: "dataSource", priority: 100,
            }, (props) => {
              const nd = (props && props.node && props.node.data) || {};
              const label = nd.label || "@数据源";
              const appearance = (nd.appearance === "file" || nd.appearance === "folder") ? nd.appearance : "folder";
              if (typeof P.ReferenceChip === "function") {
                return React.createElement(P.ReferenceChip, { appearance, label, title: label });
              }
              return React.createElement("span", { style: { color: "#3b82f6", fontWeight: 500 } }, label);
            })), "data-voice: transcript chip slot");
          } catch (e) { try { window.__DV_TAG_ERR__ = String(e && e.message || e); } catch { } }
        });
      } catch { return () => {}; }
    }, "data-voice: transcript chip");
  } catch { }
  } catch (error) {
    try { window.__DV_APPLY_ERR__ = (error && error.stack || String(error)); } catch { }
    try { ctx?.logger?.warn?.("[data-voice] client apply 失败: " + (error && error.message)); } catch { }
  }
}


// 新建会话快捷卡片面板 + 卡片/Skill 设置视图（拼接在 client.js 同一模块工厂作用域中执行）。
// 可依赖 client.js 顶层已定义的：React、P、createSourcesWriter、loadIndex，以及 starter-layout.mjs 内联的纯函数。

function dvscBtnStyle(variant, extra) {
  const base = { height: "28px", padding: "0 11px", borderRadius: UI_TOKENS.radius.sm, fontSize: "12px", fontWeight: 500, cursor: "pointer", border: UI_TOKENS.borderWidth + " solid transparent", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "4px", whiteSpace: "nowrap", transition: "background-color .14s ease,border-color .14s ease,color .14s ease" };
  const v = variant === "primary"
    ? { background: "#2563eb", color: "#fff", borderColor: "#2563eb" }
    : variant === "ghost"
      ? { background: "transparent", color: "#64748b", borderColor: "transparent" }
      : { background: "var(--dsw-alias-bg-base, #fff)", color: "var(--dsw-alias-label-primary, #334155)", borderColor: UI_TOKENS.color.borderBase };
  return Object.assign(base, v, extra || {});
}

async function dvscSendDirect(ctx, sessionId, text) {
  const sessionsSvc = ctx.get ? ctx.get("sessions") : null;
  const content = [{ type: "text", text }];
  if (sessionsSvc && typeof sessionsSvc.using === "function" && sessionId) {
    const pres = await sessionsSvc.using(sessionId, { source: "dataVoiceStarter", facets: { conversation: true } }, (reference) => reference.binding.session.prompt(content, "queue"));
    if (pres && pres.ok === false) throw new Error((pres.error && pres.error.message) || "发送失败");
    return sessionId;
  }
  if (!sessionsSvc || typeof sessionsSvc.create !== "function") throw new Error("当前宿主会话服务不可用，请改用「编辑」填入输入框");
  let targetWsId = "default";
  const wsSvc = ctx.get ? ctx.get("workspaces") : null;
  let wsItems = [];
  try { if (wsSvc && typeof wsSvc.list === "function") { const l = await wsSvc.list({}); wsItems = (l && l.value && l.value.items) || (Array.isArray(l) ? l : []); if (wsItems[0] && wsItems[0].workspaceId) targetWsId = wsItems[0].workspaceId; } } catch {}
  if (targetWsId === "default" && wsSvc && typeof wsSvc.initializeDefault === "function") {
    try { const d = await wsSvc.initializeDefault(); const dd = (d && (d.value || d)) || {}; targetWsId = dd.workspaceId || (dd.workspace && dd.workspace.workspaceId) || targetWsId; } catch {}
  }
  if (targetWsId === "default" && wsItems[0] && wsItems[0].workspaceId) targetWsId = wsItems[0].workspaceId;
  const sid = await sessionsSvc.create({ workspaceId: targetWsId });
  if (!sid) throw new Error("创建会话失败");
  const pres2 = await sessionsSvc.using(sid, { source: "dataVoiceStarter", facets: { conversation: true } }, (reference) => reference.binding.session.prompt(content, "queue"));
  if (pres2 && pres2.ok === false) throw new Error((pres2.error && pres2.error.message) || "发送失败");
  const uw = ctx.get ? ctx.get("uiWorkspace") : null;
  if (uw && typeof uw.openSession === "function") { try { uw.openSession(sid); } catch { try { if (sessionsSvc.refresh) await sessionsSvc.refresh(); } catch {} try { uw.openSession(sid); } catch {} } }
  return sid;
}

// ---------- 卡片编辑表单（可折叠卡片：折叠头一行目录 + 展开态严格两列标签表单网格） ----------
function dvscMiniSvg(entry, size, color, strokeWidth) {
  const h = React.createElement;
  return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: color, strokeWidth: strokeWidth || 1.85, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
    (entry.d || []).map((d, i) => h("path", { key: i, d }))
  );
}

const DvSharedIconColorPanel = createIconColorPicker(React).IconColorPanel;
const DvConfirmDeleteButton = createConfirmDeleteButton(React).ConfirmDeleteButton;
function DataVoiceStarterCardEditor(props) {
  const h = React.createElement;
  const card = props.card;
  const expanded = props.expanded !== undefined ? Boolean(props.expanded) : true;
  const toggleExpand = () => { if (typeof props.onToggleExpand === "function") props.onToggleExpand(); };
  const stop = (fn) => (e) => { if (e && typeof e.stopPropagation === "function") e.stopPropagation(); if (fn) fn(); };
  const [srcPick, setSrcPick] = React.useState("");
  const [tblPick, setTblPick] = React.useState("");
  const [srcQuery, setSrcQuery] = React.useState("");
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [styleOpen, setStyleOpen] = React.useState(false);
  const logoBtnRef = React.useRef(null);
  const stylePanelRef = React.useRef(null);
  const srcTriggerRef = React.useRef(null);
  const srcPanelRef = React.useRef(null);
  React.useEffect(() => {
    if (!styleOpen || typeof document === "undefined") return undefined;
    return bindPopoverOutsideDismiss(document, (target) => Boolean((logoBtnRef.current && logoBtnRef.current.contains(target)) || (stylePanelRef.current && stylePanelRef.current.contains(target))), () => setStyleOpen(false));
  }, [styleOpen]);
  React.useEffect(() => {
    if (!pickerOpen || typeof document === "undefined") return undefined;
    return bindPopoverOutsideDismiss(document, (target) => Boolean((srcTriggerRef.current && srcTriggerRef.current.contains(target)) || (srcPanelRef.current && srcPanelRef.current.contains(target))), () => { setPickerOpen(false); setSrcQuery(""); });
  }, [pickerOpen]);
  const index = props.index;
  const sources = (index && Array.isArray(index.sources)) ? index.sources : [];
  const tables = (index && Array.isArray(index.tables)) ? index.tables : [];
  const srcTables = srcPick ? tables.filter((t) => t.sourceId === srcPick) : [];
  const change = (patch) => props.onChange(Object.assign({}, card, patch));
  const resetSrcPicker = () => { setSrcPick(""); setTblPick(""); setSrcQuery(""); setPickerOpen(false); };
  const addItem = (sid, tid, label) => {
    if (!sid) return;
    const key = sid + "::" + (tid || "");
    if ((card.items || []).some((it) => (it.sourceId + "::" + (it.tableId || "")) === key)) { resetSrcPicker(); return; }
    if ((card.items || []).length >= 20) return;
    change({ items: (card.items || []).concat([Object.assign({ sourceId: sid }, tid ? { tableId: tid } : {}, { label: label || tid || sid })]) });
    resetSrcPicker();
  };
  const srcNameOf = (sid) => { const s = sources.find((x) => x.id === sid); return s ? s.name : sid; };
  const iconId = resolveCardIcon(card.icon, 0);
  const colorId = resolveCardColor(card.color, 0);
  const icEntry = getCardIconEntry(iconId);
  const pal = getCardColorEntry(colorId);

  const miniBtn = (disabled) => ({
    width: "28px", height: "28px", flex: "none", padding: 0, borderRadius: UI_TOKENS.radius.sm,
    border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, background: "#fff", cursor: disabled ? "default" : "pointer",
    display: "inline-flex", alignItems: "center", justifyContent: "center",
    color: UI_TOKENS.color.textMuted, opacity: disabled ? 0.32 : 1, fontSize: "12.5px", lineHeight: 1, boxSizing: "border-box",
  });
  const labelStyle = (topAlign) => ({ fontSize: "12px", color: "#64748b", textAlign: "right", whiteSpace: "nowrap", alignSelf: topAlign ? "flex-start" : "center", paddingTop: topAlign ? "8px" : 0 });
  const titleChars = Array.from(card.title || "").length;
  const dbIconEntry = { d: ["M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3z", "M21 12c0 1.66-4 3-9 3s-9-1.34-9-3", "M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"] };
  const searchIconEntry = { d: ["M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0z", "m21 21-6-6"] };
  const checkIconEntry = { d: ["M20 6 9 17l-5-5"] };

  const qq = String(srcQuery || "").trim().toLowerCase();
  const filteredSources = sources.filter((src) => !qq || String(src.name || "").toLowerCase().includes(qq) || String(src.id || "").toLowerCase().includes(qq));

  return h("div", { style: { flexShrink: 0, border: UI_TOKENS.borderWidth + " solid " + (expanded || styleOpen ? UI_TOKENS.color.brandSoftBorder : UI_TOKENS.color.borderBase), borderRadius: UI_TOKENS.radius.md, background: "#fff", overflow: "hidden", boxShadow: expanded ? "0 1px 3px rgba(15,23,42,0.04)" : "none" } },

    // 第一行：序号（点击折叠/展开） + Logo（点击开关图标颜色面板） + 标题输入框（点击直接改字） + 空白热区（点击折叠/展开） + 右侧按钮组
    h("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 12px", minHeight: "46px", boxSizing: "border-box", background: (expanded || styleOpen) ? "#fbfdff" : "#fff", userSelect: "none" } },

      h("button", {
        type: "button",
        "data-dv-seq-toggle": card.id,
        "aria-label": (expanded ? "收起卡片序号 " : "展开卡片序号 ") + props.idxLabel,
        title: expanded ? "点击序号收起卡片" : "点击序号展开卡片（编辑数据源和提示词）",
        onClick: toggleExpand,
        style: { display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "3px", height: "28px", minWidth: "42px", padding: "0 6px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + (expanded ? UI_TOKENS.color.brandSoftBorder : UI_TOKENS.color.borderSoft), background: expanded ? "#eff6ff" : "#f8fafc", color: expanded ? "#2563eb" : "#64748b", fontSize: "11.5px", fontWeight: 600, cursor: "pointer", flex: "none", fontFamily: "inherit", boxSizing: "border-box" },
      },
        h("span", { style: { fontSize: "9px", lineHeight: 1, width: "8px" } }, expanded ? "▾" : "▸"),
        h("span", null, props.idxLabel)
      ),

      h("button", {
        type: "button",
        "data-dv-logo-btn": card.id,
        ref: logoBtnRef,
        title: "点击切换 Logo 图标和配色（预览模式，点外部空白处收起）",
        "aria-label": "更换图标和配色：" + icEntry.label,
        onClick: () => setStyleOpen(!styleOpen),
        style: { width: "30px", height: "30px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + (styleOpen ? "#2563eb" : (colorId === "white" || colorId === "native" ? "rgba(100,116,139,0.32)" : pal.border)), background: pal.bg, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", padding: 0, flex: "none", boxSizing: "border-box" }
      }, dvscMiniSvg(icEntry, 17, pal.accent)),

      h("input", {
        value: card.title,
        placeholder: "点击输入卡片名称",
        className: "dvsc-title-inline",
        title: "点击修改卡片名称",
        "aria-label": "卡片名称（点击直接修改）",
        onClick: stop(),
        onChange: (e) => change({ title: e.target.value }),
        onKeyDown: (e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); try { e.currentTarget.blur(); } catch {} } },
        style: { width: (Math.min(380, Math.max(92, Math.round(titleChars * 13 + 20)))) + "px", flex: "none" },
      }),

      // 标题右侧空白弹性区：专门用于点击展开/折叠
      h("div", {
        "data-dv-fold-spacer": card.id,
        title: expanded ? "点击空白处收起卡片" : "点击空白处展开卡片",
        "aria-label": (expanded ? "空白热区收起卡片 " : "空白热区展开卡片 ") + (card.title || ""),
        onClick: toggleExpand,
        style: { flex: 1, alignSelf: "stretch", minWidth: "24px", cursor: "pointer", borderRadius: UI_TOKENS.radius.sm },
      }),

      h("div", { style: { display: "flex", alignItems: "center", gap: "5px", flex: "none" } },
        h("button", { type: "button", title: "上移", "aria-label": "上移卡片", disabled: props.first, onClick: stop(props.onUp), style: miniBtn(props.first) }, "↑"),
        h("button", { type: "button", title: "下移", "aria-label": "下移卡片", disabled: props.last, onClick: stop(props.onDown), style: miniBtn(props.last) }, "↓"),
        h(DvConfirmDeleteButton, {
          size: 28, radius: UI_TOKENS.radius.sm, timeoutMs: 3000,
          label: "删除卡片", title: "删除这张卡片（第一次点击确认，再点一次执行）",
          onConfirm: () => { if (typeof props.onDelete === "function") props.onDelete(); },
          buttonProps: { "data-dv-card-delete": card.id },
        }),
        h("button", {
          type: "button",
          "data-dv-toggle-card": card.id,
          onClick: stop(toggleExpand),
          style: { height: "28px", marginLeft: "4px", padding: "0 8px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, background: expanded ? "#eff6ff" : "#fff", color: expanded ? "#2563eb" : "#64748b", fontSize: "11.5px", cursor: "pointer", fontFamily: "inherit", minWidth: "46px" }
        }, expanded ? "收起" : "展开")
      )
    ),

    // Logo 与配色面板（共享包 IconColorPanel：配色置顶、默认实时预览不自动收起，点外部空白或再点 Logo 收起）
    styleOpen ? h("div", { ref: stylePanelRef, style: { margin: "0 12px 10px", padding: "9px 10px", borderRadius: UI_TOKENS.radius.md, border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, background: UI_TOKENS.color.bgCanvas } },
      h(DvSharedIconColorPanel, {
        icon: iconId,
        color: colorId,
        onChange: (patch) => change(patch),
        onClose: () => setStyleOpen(false),
        closeOnSelectIcon: false,
        closeOnSelectColor: false,
      })
    ) : null,

    // 展开编辑区：仅 数据源 + 提示词 两行
    expanded ? h("div", { style: { padding: "11px 14px 13px", borderTop: "1px solid rgba(15,23,42,0.07)", display: "grid", gridTemplateColumns: "54px minmax(0, 1fr)", columnGap: "12px", rowGap: "10px", alignItems: "center", background: "#fff" } },
      h("span", { style: labelStyle(false) }, "数据源"),
      h("div", { style: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 } },
        h("div", { style: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "6px", minHeight: "24px" } },
          (card.items || []).map((it, i) => h("span", {
            key: it.sourceId + "::" + (it.tableId || ""),
            title: "发送时自动携带 @" + (it.tableId ? (it.label || it.tableId) : srcNameOf(it.sourceId)),
            style: { display: "inline-flex", alignItems: "center", gap: "4px", height: "24px", boxSizing: "border-box", background: "#eff6ff", color: UI_TOKENS.color.brandSoftText, border: UI_TOKENS.borderWidth + " solid rgba(29,78,216,0.16)", borderRadius: UI_TOKENS.radius.sm, padding: "0 3px 0 8px", fontSize: "11.5px", maxWidth: "250px" }
          },
            h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, (it.tableId ? it.label : srcNameOf(it.sourceId))),
            h(DvConfirmDeleteButton, {
              compact: true, size: 18, radius: UI_TOKENS.radius.pill, timeoutMs: 3000,
              label: "移除该引用", title: "移除该引用（点两次确认，点外部取消）",
              icon: h("span", { style: { fontSize: "13px", lineHeight: 1, color: "#60a5fa" } }, "×"),
              onConfirm: () => change({ items: (card.items || []).filter((_, k) => k !== i) }),
              idleStyle: { background: "transparent", border: "1px solid transparent", color: "#60a5fa", boxShadow: "none" },
              buttonProps: { "data-dv-remove-ref": i },
            })
          )),
          h("button", {
            type: "button",
            ref: srcTriggerRef,
            "data-dv-source-trigger": card.id,
            onClick: () => setPickerOpen(!pickerOpen),
            style: { height: "24px", padding: "0 8px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + (pickerOpen ? UI_TOKENS.color.brandSoftBorder : UI_TOKENS.color.borderBase), background: pickerOpen ? UI_TOKENS.color.brandSoftBg : "#fff", color: pickerOpen ? "#1d4ed8" : UI_TOKENS.color.textMuted, fontSize: "11.5px", cursor: "pointer", fontFamily: "inherit", boxSizing: "border-box" }
          }, pickerOpen ? "收起引用" : "+ 引用数据源"),
          h("span", { style: { fontSize: "11px", color: "#94a3b8", marginLeft: "2px" } }, (card.items || []).length ? "运行时自动携带 @ 引用" : "未绑定（仅发送提示词文本）")
        ),

        // 精美自定义数据源选择下拉面板（替代原生 select：搜索条 + 图标数据源列表 + 范围胶囊组 + 底部状态与按钮）
        pickerOpen ? h("div", {
          ref: srcPanelRef,
          "data-dv-source-panel": card.id,
          style: { border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, borderRadius: UI_TOKENS.radius.md, background: "#fff", boxShadow: "0 8px 28px rgba(15,23,42,0.09)", overflow: "hidden", display: "flex", flexDirection: "column" },
        },
          h("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 12px", borderBottom: "1px solid rgba(15,23,42,0.07)", background: "#fafbfc" } },
            dvscMiniSvg(searchIconEntry, 14, "#94a3b8"),
            h("input", {
              value: srcQuery,
              onChange: (e) => setSrcQuery(e.target.value),
              placeholder: "搜索数据源名称…",
              "aria-label": "搜索数据源",
              style: { flex: 1, minWidth: 0, border: 0, outline: "none", background: "transparent", fontSize: "12.5px", color: "#0f172a", fontFamily: "inherit", padding: 0 },
            }),
            h("button", { type: "button", title: "关闭选择", "aria-label": "关闭数据源选择", onClick: resetSrcPicker, style: { border: 0, background: "transparent", color: "#94a3b8", cursor: "pointer", fontSize: "16px", lineHeight: 1, padding: "0 2px" } }, "×")
          ),
          h("div", { style: { maxHeight: "164px", overflowY: "auto", padding: "6px", display: "flex", flexDirection: "column", gap: "2px" } },
            filteredSources.length ? filteredSources.map((src) => {
              const selected = srcPick === src.id;
              const tCount = tables.filter((t) => t.sourceId === src.id).length;
              const kindText = tCount ? (tCount + " 张表") : (src.kind ? String(src.kind) : "数据源");
              return h("button", {
                key: src.id, type: "button", "data-dv-source-option": src.id,
                onClick: () => { setSrcPick(src.id); setTblPick(""); },
                style: { display: "flex", alignItems: "center", gap: "10px", width: "100%", padding: "6px 8px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + (selected ? UI_TOKENS.color.brandSoftBorder : "transparent"), background: selected ? "#eff6ff" : "transparent", cursor: "pointer", textAlign: "left", fontFamily: "inherit", boxSizing: "border-box" },
              },
                h("span", { style: { width: "30px", height: "30px", borderRadius: "8px", background: selected ? "#dbeafe" : "#f1f5f9", display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none", boxSizing: "border-box" } },
                  dvscMiniSvg(dbIconEntry, 15, selected ? "#2563eb" : "#64748b")
                ),
                h("span", { style: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, flex: 1 } },
                  h("span", { style: { fontSize: "12.5px", fontWeight: 500, color: selected ? "#1d4ed8" : "#1f2328", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, src.name || src.id),
                  h("span", { style: { fontSize: "11px", color: selected ? "#3b82f6" : "#94a3b8" } }, kindText)
                ),
                selected ? dvscMiniSvg(checkIconEntry, 15, "#2563eb", 2.2) : null
              );
            }) : h("div", { style: { padding: "18px 10px", textAlign: "center", fontSize: "12px", color: "#94a3b8" } }, sources.length ? "没有匹配的数据源，换个关键词试试" : "当前还没有登记数据源")
          ),
          srcPick ? h("div", { style: { padding: "9px 12px 10px", borderTop: "1px solid rgba(15,23,42,0.07)", background: "#fcfdff" } },
            h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "7px" } },
              h("span", { style: { fontSize: "11px", fontWeight: 600, color: "#64748b" } }, "引用范围"),
              h("span", { style: { fontSize: "11px", color: "#94a3b8" } }, "可选整张数据源或指定单表")
            ),
            h("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px", maxHeight: "78px", overflowY: "auto" } },
              [{ id: "", label: "整张数据源" }].concat(srcTables.map((t) => ({ id: t.tableId, label: t.displayName || t.tableId }))).map((op) => {
                const on = tblPick === op.id;
                return h("button", {
                  key: op.id || "__all__", type: "button", "data-dv-scope-chip": op.id || "all",
                  onClick: () => setTblPick(op.id),
                  style: { height: "24px", padding: "0 10px", borderRadius: UI_TOKENS.radius.pill, border: UI_TOKENS.borderWidth + " solid " + (on ? UI_TOKENS.color.brandSoftBorder : UI_TOKENS.color.borderBase), background: on ? UI_TOKENS.color.brandSoftBg : "#fff", color: on ? UI_TOKENS.color.brandSoftText : UI_TOKENS.color.textMuted, fontSize: "11.5px", fontWeight: on ? 600 : 400, cursor: "pointer", fontFamily: "inherit", boxSizing: "border-box" },
                }, op.label);
              })
            )
          ) : null,
          h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", padding: "9px 12px", borderTop: "1px solid rgba(15,23,42,0.07)", background: "#fff" } },
            h("span", { style: { fontSize: "11.5px", color: srcPick ? "#334155" : "#94a3b8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 } },
              srcPick ? ("将引用 @" + srcNameOf(srcPick) + (tblPick ? " · 指定数据表" : " · 整张数据源")) : "点击上方选择一个数据源"
            ),
            h("div", { style: { display: "flex", alignItems: "center", gap: "6px", flex: "none" } },
              h("button", { type: "button", onClick: resetSrcPicker, style: dvscBtnStyle("ghost", { height: "28px", fontSize: "12px" }) }, "取消"),
              h("button", { type: "button", disabled: !srcPick, "data-dv-source-add-confirm": card.id, onClick: () => { const t = srcTables.find((x) => x.tableId === tblPick); addItem(srcPick, tblPick || undefined, t ? (t.displayName || t.tableId) : undefined); }, style: dvscBtnStyle("primary", { height: "28px", fontSize: "12px", opacity: srcPick ? 1 : 0.42 }) }, "添加引用")
            )
          )
        ) : null
      ),

      h("span", { style: labelStyle(true) }, "提示词"),
      h("textarea", {
        value: card.prompt,
        rows: 2,
        placeholder: "输入点击胶囊后填入输入框的提示词…",
        "aria-label": "预制提示词",
        onChange: (e) => change({ prompt: e.target.value }),
        style: { width: "100%", boxSizing: "border-box", padding: "6px 10px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, background: "#fff", color: UI_TOKENS.color.textMain, fontSize: "12.5px", lineHeight: 1.5, fontFamily: "inherit", outline: "none", resize: "vertical", minHeight: "54px" }
      })
    ) : null
  );
}
// ---------- 快捷卡片设置视图（可折叠卡片列表 + 全部展开/收起 + 固定头与吸底保存栏） ----------
function DataVoiceStarterSettings(props) {
  const h = React.createElement;
  const normalized = props.initialCards && props.initialCards.length ? props.initialCards : DEFAULT_STARTER_CARDS;
  const [cards, setCards] = React.useState(() => JSON.parse(JSON.stringify(normalized)).slice(0, MAX_STARTER_CARDS));
  // 展开状态映射：默认只展开第 1 张，其余收起，一眼看全列表又方便立即编辑
  const [openMap, setOpenMap] = React.useState(() => {
    const m = {};
    const list = JSON.parse(JSON.stringify(normalized)).slice(0, MAX_STARTER_CARDS);
    if (list[0]) m[list[0].id || "idx_0"] = true;
    return m;
  });
  const isOpen = (c, i) => Boolean(openMap[c.id || ("idx_" + i)]);
  const toggleCardOpen = (i) => setOpenMap((prev) => {
    const c = cards[i];
    if (!c) return prev;
    const k = c.id || ("idx_" + i);
    return Object.assign({}, prev, { [k]: !prev[k] });
  });
  const setAllOpen = (open) => {
    const m = {};
    if (open) cards.forEach((c, i) => { m[c.id || ("idx_" + i)] = true; });
    setOpenMap(m);
  };

  const [enabled, setEnabled] = React.useState(props.initialEnabled !== false);
  const [saving, setSaving] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  const [dirty, setDirty] = React.useState(false);
  const enabledProp = props.index ? props.index.starterCardsEnabled : undefined;
  React.useEffect(() => { if (typeof enabledProp === "boolean") setEnabled(enabledProp); }, [enabledProp]);

  const updateCards = (updater) => {
    setCards((prev) => (typeof updater === "function" ? updater(prev) : updater));
    setDirty(true);
    setMsg("");
  };

  const save = async (nextCards, nextEnabled) => {
    if (saving) return;
    setSaving(true); setMsg("");
    try {
      const w = props.writer || createSourcesWriter(props.ctx);
      const cleaned = (nextCards || cards).slice(0, MAX_STARTER_CARDS);
      const enVal = nextEnabled === undefined ? enabled : nextEnabled;
      if (w && w.saveStarterConfig) await w.saveStarterConfig(cleaned, enVal);
      setMsg("已保存");
      setDirty(false);
      if (props.onSaved) props.onSaved(cleaned, enVal);
    } catch (e) { setMsg("保存失败：" + (e && e.message ? e.message : String(e))); }
    finally { setSaving(false); }
  };

  const addCard = () => {
    if (cards.length >= MAX_STARTER_CARDS) return;
    const newId = "card_" + Date.now().toString(36);
    setOpenMap((prev) => Object.assign({}, prev, { [newId]: true }));
    updateCards((prev) => prev.concat([{
      id: newId, title: "新分析卡片", prompt: "", items: [],
      icon: resolveCardIcon("", prev.length), color: resolveCardColor("", prev.length),
    }]));
  };
  const restoreDefaults = () => {
    const def = JSON.parse(JSON.stringify(DEFAULT_STARTER_CARDS));
    const m = {}; if (def[0]) m[def[0].id || "idx_0"] = true;
    setOpenMap(m);
    updateCards(def);
  };
  const autoColors = () => updateCards((prev) => prev.map((c, i) => Object.assign({}, c, { color: resolveCardColor("", i) })));

  const toggleNode = h("label", { title: "关闭后新建会话页完全不显示快捷卡片", style: { display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#334155", cursor: "pointer", whiteSpace: "nowrap", userSelect: "none" } },
    h("input", { type: "checkbox", checked: enabled, onChange: (e) => { const v = e.target.checked; setEnabled(v); setDirty(true); void save(cards, v); } }),
    "在新对话页显示"
  );

  const toolbarBtns = [
    h("button", { key: "add", type: "button", disabled: cards.length >= MAX_STARTER_CARDS, onClick: addCard, title: cards.length >= MAX_STARTER_CARDS ? "最多 12 张卡片" : "新增一张快捷卡片", style: dvscBtnStyle("outline", { height: "28px", fontSize: "12px", color: "#2563eb", borderColor: "rgba(37,99,235,0.3)", background: "#eff6ff", opacity: cards.length >= MAX_STARTER_CARDS ? 0.45 : 1 }) }, "+ 添加卡片"),
    h("button", { key: "auto", type: "button", onClick: autoColors, title: "按色板顺序为每张卡片轮换不同的浅色系颜色", style: dvscBtnStyle("outline", { height: "28px", fontSize: "12px" }) }, "一键配色"),
    h("button", { key: "reset", type: "button", onClick: restoreDefaults, title: "恢复内置的 6 张默认卡片（点保存后生效）", style: dvscBtnStyle("outline", { height: "28px", fontSize: "12px" }) }, "恢复默认 6 张"),
    h("span", { key: "sep", style: { width: "1px", height: "16px", background: "rgba(15,23,42,0.1)", margin: "0 3px" } }),
    h("button", { key: "openAll", type: "button", "data-dv-open-all": "1", onClick: () => setAllOpen(true), style: dvscBtnStyle("ghost", { height: "28px", fontSize: "12px", color: "#475569", padding: "0 6px" }) }, "全部展开"),
    h("button", { key: "closeAll", type: "button", "data-dv-collapse-all": "1", onClick: () => setAllOpen(false), style: dvscBtnStyle("ghost", { height: "28px", fontSize: "12px", color: "#475569", padding: "0 6px" }) }, "全部收起"),
  ];

  const cardsList = cards.map((c, i) => h(DataVoiceStarterCardEditor, {
    key: c.id || ("idx_" + i),
    card: c, index: props.index, idxLabel: "#" + (i + 1), first: i === 0, last: i === cards.length - 1,
    expanded: isOpen(c, i),
    onToggleExpand: () => toggleCardOpen(i),
    onChange: (nc) => updateCards((prev) => prev.map((x, k) => (k === i ? nc : x))),
    onUp: () => { if (i === 0) return; updateCards((prev) => { const arr = prev.slice(); const t = arr[i - 1]; arr[i - 1] = arr[i]; arr[i] = t; return arr; }); },
    onDown: () => { if (i >= cards.length - 1) return; updateCards((prev) => { const arr = prev.slice(); const t = arr[i + 1]; arr[i + 1] = arr[i]; arr[i] = t; return arr; }); },
    onDelete: () => updateCards((prev) => prev.filter((_, k) => k !== i)),
  }));

  const statusNode = msg
    ? h("span", { style: { fontSize: "12px", color: msg.indexOf("失败") >= 0 ? "#dc2626" : "#16a34a" } }, msg.indexOf("失败") >= 0 ? msg : "✓ " + msg)
    : dirty
      ? h("span", { style: { fontSize: "12px", color: "#b45309", display: "inline-flex", alignItems: "center", gap: "5px" } },
          h("span", { style: { width: "6px", height: "6px", borderRadius: "50%", background: "#f59e0b" } }),
          "有未保存的修改")
      : h("span", { style: { fontSize: "12px", color: "#94a3b8" } }, "点击卡片行展开编辑 · 最多 " + MAX_STARTER_CARDS + " 张");

  if (props.inline) {
    return h("div", { style: { padding: "12px 4px 4px", display: "flex", flexDirection: "column", gap: "10px" } },
      h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" } },
        h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
          toggleNode,
          h("span", { style: { fontSize: "11.5px", color: "#94a3b8" } }, "点卡片行展开编辑")
        ),
        h("div", { style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" } }, toolbarBtns)
      ),
      h("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } }, cardsList),
      h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "10px 2px 2px", borderTop: "1px solid rgba(15,23,42,0.08)" } },
        statusNode,
        h("button", { type: "button", disabled: saving, onClick: () => void save(), style: dvscBtnStyle("primary", { height: "30px", padding: "0 14px", opacity: saving ? 0.6 : 1 }) }, saving ? "保存中…" : "保存卡片配置")
      )
    );
  }

  return h("div", { style: { display: "flex", flexDirection: "column", flex: 1, minHeight: 0, background: "#f8fafc" } },
    h("div", { style: { flexShrink: 0, padding: "16px 22px 13px", background: "#fff", borderBottom: "1px solid rgba(15,23,42,0.07)", display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "16px" } },
      h("div", null,
        h("div", { style: { fontSize: "15px", fontWeight: 600, color: "#0f172a", letterSpacing: "0.2px" } }, "快捷卡片设置"),
        h("div", { style: { fontSize: "12px", color: "#64748b", marginTop: "4px" } }, "显示在新建会话输入框上方 · 点胶囊文字填入提示词，点右侧 ↗ 直接发送")
      ),
      h("div", { style: { display: "flex", alignItems: "center", gap: "12px", flex: "none" } },
        toggleNode,
        props.onClose ? h("button", { type: "button", "aria-label": "关闭卡片设置", onClick: props.onClose, style: { width: "28px", height: "28px", border: 0, borderRadius: UI_TOKENS.radius.sm, background: "transparent", color: UI_TOKENS.color.textMuted, fontSize: "20px", lineHeight: 1, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center" } }, "×") : null
      )
    ),

    h("div", { style: { flexShrink: 0, padding: "11px 22px 10px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" } },
      h("span", { style: { display: "inline-flex", alignItems: "center", height: "22px", padding: "0 9px", borderRadius: UI_TOKENS.radius.pill, background: UI_TOKENS.color.bgTray, color: UI_TOKENS.color.textMuted, fontSize: "11.5px", fontWeight: 500 } }, "共 " + cards.length + " / " + MAX_STARTER_CARDS + " 张"),
      h("div", { style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" } }, toolbarBtns)
    ),

    h("div", { style: { flex: 1, minHeight: 0, overflowY: "auto", padding: "0 22px 16px", display: "flex", flexDirection: "column", gap: "8px" } },
      cards.length ? cardsList : h("div", { style: { padding: "36px 0", textAlign: "center", fontSize: "12.5px", color: "#94a3b8" } }, "还没有卡片，点击上方「+ 添加卡片」创建一张吧")
    ),

    h("div", { style: { flexShrink: 0, padding: "12px 22px", background: "#fff", borderTop: "1px solid rgba(15,23,42,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" } },
      statusNode,
      h("div", { style: { display: "flex", alignItems: "center", gap: "8px" } },
        props.onClose ? h("button", { type: "button", onClick: props.onClose, style: dvscBtnStyle("outline", { height: "32px", padding: "0 14px", fontSize: "12.5px" }) }, "取消") : null,
        h("button", { type: "button", disabled: saving, onClick: () => void save(), style: dvscBtnStyle("primary", { height: "32px", padding: "0 18px", fontSize: "12.5px", opacity: saving ? 0.6 : 1 }) }, saving ? "保存中…" : "保存卡片配置")
      )
    )
  );
}
// ---------- AI 合并冲突预览弹窗 ----------
function DataVoiceMergePreviewModal(props) {
  const h = React.createElement;
  const [data, setData] = React.createElement ? React.useState(null) : [null, () => {}];
  const [err, setErr] = React.useState("");
  const [activeIdx, setActiveIdx] = React.useState(0);
  const [accepted, setAccepted] = React.useState({});
  const [busy, setBusy] = React.useState(false);
  const meta = props.meta;
  React.useEffect(() => {
    let dead = false;
    setData(null); setErr(""); setActiveIdx(0);
    (async () => {
      try {
        const u = new URL("plugins/data-voice/skill-merge-preview.json", document.baseURI || window.location.href);
        const r = await fetch(u.href, { credentials: "include", cache: "no-store" });
        if (!r.ok) throw new Error("读取预览文件失败 HTTP " + r.status);
        const j = await r.json();
        if (!j || !j.previewId || !Array.isArray(j.files)) throw new Error("预览内容格式无效，请重新生成预览");
        if (dead) return;
        const acc = {}; for (const f of j.files) acc[f.relPath] = true;
        setData(j); setAccepted(acc);
      } catch (e) { if (!dead) setErr(e && e.message ? e.message : String(e)); }
    })();
    return () => { dead = true; };
  }, [meta && meta.previewId]);

  const cur = data && data.files[activeIdx];
  const chosenCount = Object.keys(accepted || {}).filter((k) => accepted[k]).length;
  const applyMerge = async () => {
    if (busy) return;
    setBusy(true); setErr("");
    try {
      const w = props.writer || createSourcesWriter(props.ctx);
      const paths = Object.keys(accepted).filter((k) => accepted[k]);
      await w.skillAction({ action: "apply-ai-merge", previewId: data.previewId, acceptPaths: paths });
      props.onClose();
    } catch (e) { setErr("写入失败：" + (e && e.message ? e.message : String(e))); setBusy(false); }
  };

  return h("div", { style: { position: "fixed", inset: 0, zIndex: 10100, background: "rgba(15,23,42,0.42)", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }, onClick: props.onClose },
    h("div", { style: { width: "1080px", maxWidth: "96vw", height: "84vh", maxHeight: "88vh", background: "#fff", borderRadius: "14px", boxShadow: "0 24px 64px rgba(15,23,42,0.3)", display: "flex", flexDirection: "column", overflow: "hidden" }, onClick: (e) => e.stopPropagation() },
      h("div", { style: { padding: "14px 20px", borderBottom: "1px solid rgba(15,23,42,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between" } },
        h("div", { style: { fontSize: "15px", fontWeight: 600, color: "#0f172a" } }, "AI 合并冲突预览（尚未写入任何文件）" + (meta && meta.skillName ? " · " + meta.skillName : "")),
        h("button", { type: "button", onClick: props.onClose, style: dvscBtnStyle("ghost", { fontSize: "20px" }) }, "×"),
      ),
      h("div", { style: { flex: 1, overflowY: "auto", padding: "14px 20px", display: "flex", flexDirection: "column", gap: "12px" } },
        err ? h("div", { style: { color: "#dc2626", fontSize: "13px", padding: "8px 12px", background: "#fef2f2", borderRadius: "8px" } }, err) : null,
        !data && !err ? h("div", { style: { color: "#64748b", fontSize: "13px" } }, "正在读取 AI 合并预览…") : null,
        data ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: "8px" } }, data.files.map((f, i) => h("button", {
          key: f.relPath, type: "button", onClick: () => setActiveIdx(i),
          style: { padding: "6px 11px", borderRadius: "8px", border: "1px solid " + (activeIdx === i ? "#2563eb" : "rgba(15,23,42,0.12)"), background: activeIdx === i ? "#eff6ff" : "#fff", color: activeIdx === i ? "#1d4ed8" : "#334155", fontSize: "12px", cursor: "pointer" },
        }, f.relPath))) : null,
        cur ? h("div", { style: { display: "flex", flexDirection: "column", gap: "10px" } },
          h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" } },
            h("label", { style: { display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "13px", cursor: "pointer", fontWeight: 600 } },
              h("input", { type: "checkbox", checked: Boolean(accepted[cur.relPath]), onChange: (e) => setAccepted(Object.assign({}, accepted, { [cur.relPath]: e.target.checked })) }),
              "写入这个文件：", cur.relPath,
            ),
            h("div", { style: { fontSize: "12px", color: "#64748b", flex: 1, minWidth: "200px" } }, "AI 说明：", cur.rationale || "（无）"),
          ),
          h("div", { style: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "12px" } },
            h("div", { style: { display: "flex", flexDirection: "column", border: "1px solid rgba(15,23,42,0.1)", borderRadius: "10px", overflow: "hidden" } },
              h("div", { style: { padding: "7px 12px", background: "#f8fafc", fontSize: "12px", fontWeight: 600, color: "#475569", borderBottom: "1px solid rgba(15,23,42,0.08)" } }, "我的本地版本"),
              h("textarea", { readOnly: true, value: cur.localContent, style: { minHeight: "330px", border: 0, padding: "10px", fontFamily: "ui-monospace, monospace", fontSize: "12px", lineHeight: 1.5, background: "#fafafa", resize: "none", outline: "none" } }),
            ),
            h("div", { style: { display: "flex", flexDirection: "column", border: "1px solid rgba(37,99,235,0.25)", borderRadius: "10px", overflow: "hidden" } },
              h("div", { style: { padding: "7px 12px", background: "#eff6ff", fontSize: "12px", fontWeight: 600, color: "#1d4ed8", borderBottom: "1px solid rgba(37,99,235,0.15)" } }, "AI 融合建议版（官方 + 本地）"),
              h("textarea", { readOnly: true, value: cur.mergedContent, style: { minHeight: "330px", border: 0, padding: "10px", fontFamily: "ui-monospace, monospace", fontSize: "12px", lineHeight: 1.5, background: "#fff", resize: "none", outline: "none" } }),
            ),
          ),
        ) : null,
      ),
      h("div", { style: { padding: "12px 20px", borderTop: "1px solid rgba(15,23,42,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" } },
        h("span", { style: { fontSize: "12px", color: "#64748b" } }, "写入前自动备份原文件；若预览后本地文件又被修改会自动中止保护。"),
        h("div", { style: { display: "flex", gap: "8px" } },
          h("button", { type: "button", onClick: props.onClose, style: dvscBtnStyle("outline") }, "取消（不写入）"),
          h("button", { type: "button", disabled: busy || !data || chosenCount === 0, onClick: () => void applyMerge(), style: dvscBtnStyle("primary", { opacity: (busy || !data || chosenCount === 0) ? 0.55 : 1 }) }, busy ? "提交中…" : "确认写入勾选文件（" + chosenCount + "）"),
        ),
      ),
    ),
  );
}

// ---------- 分析 Skill 设置与冲突解决视图 ----------
function DataVoiceSkillSettings(props) {
  const h = React.createElement;
  const index = props.index || {};
  const [autoSync, setAutoSync] = React.useState(index.skillAutoSync !== false);
  const [busy, setBusy] = React.useState(false);
  const busyTimerRef = React.useRef(null);
  React.useEffect(() => () => { if (busyTimerRef.current) { clearTimeout(busyTimerRef.current); busyTimerRef.current = null; } }, []);
  const [previewMeta, setPreviewMeta] = React.useState(null);
  React.useEffect(() => { setAutoSync(index.skillAutoSync !== false); }, [index.skillAutoSync]);
  const metaProp = index.skillMergePreviewMeta;
  const noticeProp = index.skillNotice;
  React.useEffect(() => {
    if (metaProp && metaProp.previewId) setPreviewMeta(metaProp);
  }, [metaProp && metaProp.previewId]);
  // 在 Skill 设置页打开期间定时轻量刷新快照（ETag 304 缓存），确保异步 AI 合并完成后立即弹出预览框
  const hasRefresh = typeof props.onRefresh === "function";
  React.useEffect(() => {
    if (!hasRefresh) return;
    props.onRefresh([300]);
    const t = setInterval(() => { try { props.onRefresh([0]); } catch {} }, 3000);
    return () => clearInterval(t);
  }, [hasRefresh]);

  const runAction = async (payload) => {
    setBusy(true);
    try {
      const w = props.writer || createSourcesWriter(props.ctx);
      await w.skillAction(payload);
      if (props.onRefresh) props.onRefresh([300, 900, 2000, 4000, 8000, 14000, 22000, 32000, 45000, 60000]);
    }
    catch (e) { window.alert("操作发送失败：" + (e && e.message ? e.message : String(e))); }
    finally { if (busyTimerRef.current) clearTimeout(busyTimerRef.current); busyTimerRef.current = setTimeout(() => { busyTimerRef.current = null; setBusy(false); }, 1500); }
  };

  const st = index.skillStatus || {};
  const list = Array.isArray(st.skills) ? st.skills : [];
  const stateLabel = (s) => {
    if (s.unmanaged) return ["同名非托管目录（已保护）", "#b45309"];
    if (s.action === "conflict") return ["有 " + s.conflicts.length + " 处冲突待处理", "#dc2626"];
    if (!s.installed || s.action === "install") return ["待安装", "#2563eb"];
    if (s.action === "update") return ["有官方更新可同步", "#2563eb"];
    return ["已同步到本地", "#16a34a"];
  };
  const notice = index.skillNotice;

  return h("div", { style: { padding: props.inline ? "14px 18px" : "16px 20px", display: "flex", flexDirection: "column", gap: "12px" } },
    h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" } },
      h("div", { style: { fontSize: "14px", fontWeight: 600, color: "#0f172a" } }, "独立分析 Skill（落盘于用户级 skills 目录，可脱离插件独立使用）"),
      h("label", { style: { display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "13px", cursor: "pointer" } },
        h("input", { type: "checkbox", checked: autoSync, onChange: async (e) => { const v = e.target.checked; setAutoSync(v); try { const w = props.writer || createSourcesWriter(props.ctx); if (w.saveSkillAutoSync) await w.saveSkillAutoSync(v); } catch {} } }),
        "随插件自动同步更新（默认开启）",
      ),
    ),
    h("div", { style: { fontSize: "12px", color: "#64748b", lineHeight: 1.6 } },
      "目标目录：", h("code", { style: { background: "#f1f5f9", padding: "1px 5px", borderRadius: "4px" } }, st.targetSkillsDir || "~/.agents/skills"),
      "。遵循标准 Agent Skills 规范，DSH 自动发现并热重载，无需重启。",
    ),
    h("div", { style: { background: "#f8fafc", border: "1px solid rgba(15,23,42,0.08)", borderRadius: "10px", padding: "10px 12px", fontSize: "12px", color: "#334155", lineHeight: 1.7 } },
      h("div", { style: { fontWeight: 600, marginBottom: "3px" } }, "不装插件一键安装 / 一键更新（终端执行）："),
      h("code", { style: { display: "block", wordBreak: "break-all", color: "#0f172a" } }, "curl -fsSL https://raw.githubusercontent.com/oh-summy/dsh-nano-market/main/plugins/data-voice/scripts/datavoice-skills.mjs | node"),
      h("span", { style: { color: "#64748b" } }, "指定版本加 --version X.Y.Z ｜ 仅检查加 --check ｜ 卸载托管文件加 --uninstall（保留手改）"),
    ),
    h("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" } },
      h("button", { type: "button", disabled: busy, onClick: () => void runAction({ action: "sync" }), style: dvscBtnStyle("primary", { opacity: busy ? 0.6 : 1 }) }, "立即同步"),
      h("button", { type: "button", disabled: busy, onClick: () => { if (window.confirm("确认卸载由数说托管的 Skill 文件？你修改过或自建的文件会保留。")) void runAction({ action: "uninstall" }); }, style: dvscBtnStyle("outline") }, "卸载托管 Skill"),
      notice ? h("span", { style: { fontSize: "12px", color: notice.ok ? "#16a34a" : "#dc2626" } }, notice.message) : null,
    ),
    list.map((s) => {
      const pair = stateLabel(s);
      const hasConflict = s.action === "conflict" && s.conflicts && s.conflicts.length > 0;
      return h("div", { key: s.name, style: { border: "1px solid rgba(15,23,42,0.1)", borderRadius: "10px", padding: "12px 14px", display: "flex", flexDirection: "column", gap: "8px" } },
        h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" } },
          h("div", { style: { fontWeight: 600, fontSize: "13.5px", color: "#0f172a" } }, s.name),
          h("span", { style: { fontSize: "12px", fontWeight: 500, color: pair[1] } }, pair[0]),
        ),
        s.unmanaged ? h("div", { style: { fontSize: "12px", color: "#92400e", lineHeight: 1.6 } },
          "检测到目标目录已存在但不是数说托管，已默认保护未做任何修改。",
          h("div", { style: { marginTop: "6px" } }, h("button", { type: "button", disabled: busy, onClick: () => { if (window.confirm("接管前会自动完整备份现有目录到 skill-backups，确认接管？")) void runAction({ action: "sync", forceTakeover: true }); }, style: dvscBtnStyle("outline") }, "备份并接管为官方版本")),
        ) : null,
        hasConflict ? h("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } },
          h("div", { style: { fontSize: "12px", color: "#475569" } }, "冲突文件（您和官方都改过）：", s.conflicts.map((c) => c.relPath).join("、")),
          h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "8px" } },
            h("div", { style: { border: "1px solid rgba(37,99,235,0.3)", borderRadius: "8px", padding: "9px 10px", background: "#f8fbff", display: "flex", flexDirection: "column", gap: "6px" } },
              h("div", { style: { fontWeight: 600, fontSize: "12.5px", color: "#1d4ed8" } }, "AI 智能合并（需确认）"),
              h("div", { style: { fontSize: "11.5px", color: "#64748b", lineHeight: 1.5 } }, "融合官方更新与您的修改，预览确认后才写入"),
              h("button", { type: "button", disabled: busy, onClick: () => { setPreviewMeta(null); void runAction({ action: "preview-ai-merge", skillName: s.name }); }, style: dvscBtnStyle("primary") }, "生成 AI 合并预览"),
            ),
            h("div", { style: { border: "1px solid rgba(15,23,42,0.1)", borderRadius: "8px", padding: "9px 10px", display: "flex", flexDirection: "column", gap: "6px" } },
              h("div", { style: { fontWeight: 600, fontSize: "12.5px" } }, "仅更新官方版本"),
              h("div", { style: { fontSize: "11.5px", color: "#64748b", lineHeight: 1.5 } }, "放弃本地手改，覆盖为官方新版（自动备份）"),
              h("button", { type: "button", disabled: busy, onClick: () => { if (window.confirm("将放弃冲突文件的本地修改（自动备份），覆盖为官方版本。确认？")) void runAction({ action: "apply-policy", policy: "overwrite", skillNames: [s.name] }); }, style: dvscBtnStyle("outline") }, "覆盖为官方版本"),
            ),
            h("div", { style: { border: "1px solid rgba(15,23,42,0.1)", borderRadius: "8px", padding: "9px 10px", display: "flex", flexDirection: "column", gap: "6px" } },
              h("div", { style: { fontWeight: 600, fontSize: "12.5px" } }, "不更新，以本地为准"),
              h("div", { style: { fontSize: "11.5px", color: "#64748b", lineHeight: 1.5 } }, "保留本地内容，官方下次更新此文件前不再提醒"),
              h("button", { type: "button", disabled: busy, onClick: () => void runAction({ action: "apply-policy", policy: "pin-local", skillNames: [s.name] }), style: dvscBtnStyle("outline") }, "固定使用本地版本"),
            ),
          ),
        ) : null,
      );
    }),
    previewMeta ? h(DataVoiceMergePreviewModal, { ctx: props.ctx, writer: props.writer, meta: previewMeta, onClose: () => setPreviewMeta(null) }) : null,
  );
}

// ---------- 新建会话起始卡片面板（conversation.input.dock 插槽） ----------
function DataVoiceStarterPanel(props) {
  const h = React.createElement;
  const ctx = props.ctx;
  const [index, setIndex] = React.useState(null);
  const [enabledLocal, setEnabledLocal] = React.useState(null);
  const [busyId, setBusyId] = React.useState("");
  const [toast, setToast] = React.useState("");
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [collapsedFor, setCollapsedFor] = React.useState(null);
  const uiTimersRef = React.useRef(new Set());
  const later = React.useCallback((fn, ms) => { const id = setTimeout(() => { uiTimersRef.current.delete(id); fn(); }, ms); uiTimersRef.current.add(id); return id; }, []);
  React.useEffect(() => { const bag = uiTimersRef.current; return () => { for (const id of bag) clearTimeout(id); bag.clear(); }; }, []);
  const showToast = React.useCallback((text, ms = 2600) => { setToast(text || ""); if (text) later(() => setToast(""), ms); }, [later]);
  const refreshSeqRef = React.useRef(0);
  const localSaveGuardRef = React.useRef(null);
  const cardSig = (raw) => {
    try {
      const arr = typeof raw === "string" ? JSON.parse(raw || "[]") : (Array.isArray(raw) ? raw : []);
      return arr.map((c) => [c && c.id, (c && c.color) || "", (c && c.icon) || "", (c && c.title) || "", (c && c.prompt) || ""].join(":")).join("|");
    } catch { return ""; }
  };
  const refresh = React.useCallback(async () => {
    const seq = ++refreshSeqRef.current;
    try {
      if (typeof loadIndex === "function") {
        const j = await loadIndex(ctx);
        if (j) {
          if (seq !== refreshSeqRef.current) return;
          const guard = localSaveGuardRef.current;
          if (guard) {
            const cardsMatch = cardSig(j.starterCards) === guard.sig;
            const enabledMatch = guard.enabled === undefined || j.starterCardsEnabled === guard.enabled;
            if ((cardsMatch && enabledMatch) || Date.now() - guard.at > 3500) {
              localSaveGuardRef.current = null;
            } else {
              // 保存保护窗内且磁盘快照还没追平刚保存的配置：绝不拿旧快照回滚本地状态
              return;
            }
          }
          setIndex(j);
        }
      }
    } catch {}
  }, [ctx]);
  React.useEffect(() => {
    let alive = true;
    refresh().then(() => { if (!alive) return; });
    const t = setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => { alive = false; clearInterval(t); window.removeEventListener("focus", onFocus); };
  }, [refresh]);
  const [dockBox, setDockBox] = React.useState(null);
  const boxRef = React.useRef(null);
  const measureDock = React.useCallback(() => {
    const selfEl = boxRef.current;
    if (!selfEl || typeof document === "undefined") return;
    try {
      const selfR = selfEl.getBoundingClientRect();
      if (!selfR.width) return;
      const eds = Array.from(document.querySelectorAll('[contenteditable="true"], textarea')).filter((e) => e.offsetParent !== null);
      let comp = null;
      if (eds.length) {
        const below = eds.filter((e) => e.getBoundingClientRect().top >= selfR.top - 40);
        let el = (below.length ? below : eds)[0];
        while (el && el !== document.body) {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          if (parseFloat(cs.borderTopLeftRadius) >= 16 && r.width > 320) { comp = el; break; }
          el = el.parentElement;
        }
      }
      if (!comp) return;
      const cr = comp.getBoundingClientRect();
      const curMl = parseFloat(getComputedStyle(selfEl).marginLeft) || 0;
      const targetW = Math.min(cr.width, selfR.width || cr.width);
      const targetMl = curMl + (cr.left - selfR.left);
      setDockBox((prev) => {
        if (prev && Math.abs(prev.width - targetW) < 0.4 && Math.abs(prev.marginLeft - targetMl) < 0.4) return prev;
        return { width: Math.round(targetW * 100) / 100, marginLeft: Math.round(targetMl * 100) / 100 };
      });
    } catch {}
  }, []);
  React.useEffect(() => {
    measureDock();
    const t1 = setTimeout(measureDock, 200);
    const t2 = setTimeout(measureDock, 800);
    window.addEventListener("resize", measureDock);
    let ro = null;
    try { if (typeof ResizeObserver === "function") { ro = new ResizeObserver(measureDock); if (boxRef.current) ro.observe(boxRef.current); } } catch {}
    const iv = setInterval(() => { if (!document.hidden) measureDock(); }, 1500);
    return () => { clearTimeout(t1); clearTimeout(t2); clearInterval(iv); window.removeEventListener("resize", measureDock); try { if (ro) ro.disconnect(); } catch {} };
  }, [measureDock, settingsOpen]);

  // 只在空白的新建会话页显示：已进入对话（session.blank === false）一律不显示任何卡片
  const hasUseSession = typeof props.useSession === "function";
  const blankFromHook = hasUseSession ? props.useSession((s) => Boolean(s && s.blank)) : undefined;
  const blankFromProp = props.session && typeof props.session.blank === "boolean" ? Boolean(props.session.blank) : undefined;
  const isBlankSession = blankFromHook !== undefined ? blankFromHook : (blankFromProp !== undefined ? blankFromProp : true);
  const sessionHookId = hasUseSession ? props.useSession((s) => s && (s.sessionId || s.id)) : undefined;
  const currentSessionKey = String((props.session && (props.session.sessionId || props.session.id)) || props.sessionId || sessionHookId || "__blank_session__");
  const isSessionCollapsed = collapsedFor !== null && collapsedFor === currentSessionKey;

  // 以服务器 index.starterCardsEnabled 为唯一真源（外部/其他入口改回 true 时能自动恢复显示）；enabledLocal 仅在快照未载入时兜底
  const enabled = index && typeof index.starterCardsEnabled === "boolean" ? index.starterCardsEnabled : (enabledLocal !== null ? enabledLocal : true);
  const cardsRaw = index ? index.starterCards : "";
  const cards = React.useMemo(() => {
    const norm = normalizeStarterCards(cardsRaw);
    return (norm === null ? DEFAULT_STARTER_CARDS : norm).slice(0, MAX_STARTER_CARDS);
  }, [cardsRaw]);

  // 用户铁律：非空白会话或关闭卡片后，完全不渲染任何卡片（连容器节点都不渲染）
  if (!isBlankSession) return null;
  if (!enabled) return null;
  if (cards.length === 0 && !settingsOpen) return null;

  const validSourceIds = index && Array.isArray(index.sources) ? index.sources.map((s) => String(s.id)) : undefined;
  const getWriter = () => props.writer || createSourcesWriter(ctx);

  const hideAll = async () => {
    try {
      const w = getWriter();
      if (!w || typeof w.saveStarterCardsEnabled !== "function") throw new Error("配置写入通道不可用");
      localSaveGuardRef.current = { at: Date.now(), sig: cardSig(cardsRaw), enabled: false };
      refreshSeqRef.current += 1;
      setEnabledLocal(false);
      setIndex((prev) => Object.assign({}, prev || {}, { starterCardsEnabled: false }));
      await w.saveStarterCardsEnabled(false);
    } catch (e) {
      showToast("关闭保存失败：" + (e && e.message ? e.message : String(e)), 4000);
    }
  };

  const getSourceNames = () => {
    const map = {};
    if (index && Array.isArray(index.sources)) for (const s of index.sources) if (s && s.id) map[String(s.id)] = String(s.name || s.id);
    return map;
  };

  const doEdit = (card) => {
    const draftInput = buildCardDraftInput(card, { validSourceIds, sourceNames: getSourceNames() });
    if (props.inputActions && typeof props.inputActions.setDraft === "function") {
      // 传入结构化草稿：上面是原生 @ 胶囊（ReferenceChipNode），换行后是可直接修改的提示词文本，绝不出现裸 XML
      props.inputActions.setDraft(draftInput);
    }
    try {
      later(() => {
        const els = document.querySelectorAll('[contenteditable="true"], textarea');
        for (const el of els) { if (el.offsetParent !== null && typeof el.focus === "function") { el.focus(); break; } }
      }, 60);
    } catch {}
    showToast("已填入输入框，可直接修改后发送", 2400);
  };

  const doDirect = async (card) => {
    if (busyId) return;
    setBusyId(card.id);
    try {
      const draftInput = buildCardDraftInput(card, { validSourceIds, sourceNames: getSourceNames() });
      if (props.inputActions && typeof props.inputActions.setDraft === "function" && typeof props.inputActions.submit === "function") {
        // 原生 @ 胶囊 + 提示词填入后走官方 submit 发送（与手动敲 @ 选源再回车 100% 一致，发送后 session.blank 变 false 卡片自动隐藏）
        props.inputActions.setDraft(draftInput);
        showToast("已开始查询", 2200);
        later(() => { try { props.inputActions.submit(); } catch {} }, 80);
        setBusyId("");
        return;
      }
      const text = buildCardPromptText(card, validSourceIds);
      await dvscSendDirect(ctx, props.sessionId, text);
      showToast("已开始查询", 2200);
    } catch (e) {
      showToast("发送失败：" + (e && e.message ? e.message : String(e)), 3500);
    } finally { setBusyId(""); }
  };

  const runArrowIcon = h("svg", { width: 12, height: 12, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
    h("path", { d: "M7 17 17 7M8 7h9v9" })
  );
  const gearIcon = h("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
    h("circle", { cx: "12", cy: "12", r: "3" }),
    h("path", { d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" })
  );
  const foldIcon = (isCol) => h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } }, isCol ? h("path", { d: "m6 9 6 6 6-6" }) : h("path", { d: "m18 15-6-6-6 6" }));
  const closeIcon = h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", style: { flex: "none", display: "block" } },
    h("path", { d: "M18 6 6 18M6 6l12 12" })
  );

  const hudCss = [
    ".dvsc-pill{display:inline-flex;align-items:center;overflow:hidden;flex:none;max-width:100%;transition:background-color .14s ease,border-color .14s ease}",
    ".dvsc-pill:hover{background:var(--dvsc-hover-bg,#eceef2)}",
    ".dvsc-pill-main{display:inline-flex;align-items:center;gap:7px;height:33px;padding:0 5px 0 12px;border:0;background:transparent;cursor:pointer;font-family:inherit;color:var(--dsw-alias-label-primary,#2c313a);font-size:12.5px;font-weight:500;min-width:0;transition:opacity .14s ease}",
    ".dvsc-pill-main:hover{opacity:.85}",
    ".dvsc-pill-main:focus-visible{outline:2px solid #2563eb;outline-offset:-2px;border-radius:999px}",
    ".dvsc-pill-run{display:inline-flex;align-items:center;justify-content:center;width:29px;height:33px;margin-right:2px;padding:0;border:0;background:transparent;cursor:pointer;border-radius:0 999px 999px 0;transition:background-color .14s ease}",
    ".dvsc-pill-run:hover{background:rgba(255,255,255,0.72)}",
    ".dvsc-pill-run:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:-2px}",
    ".dvsc-pill-run:disabled{opacity:.5;cursor:default}",
    ".dvsc-icon-btn{width:28px;height:28px;border-radius:8px;border:1px solid transparent;background:transparent;cursor:pointer;padding:0;color:#64748b;display:inline-flex;align-items:center;justify-content:center;font-family:inherit;box-sizing:border-box;transition:background-color .14s ease,color .14s ease,border-color .14s ease}",
    ".dvsc-icon-btn:hover{background:rgba(15,23,42,0.05);color:#334155}",
    ".dvsc-icon-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:1px}",
    ".dvsc-title-inline{border:1px solid transparent;background:transparent;border-radius:8px;height:28px;padding:0 7px;font-family:inherit;font-size:13px;font-weight:600;color:#0f172a;outline:none;box-sizing:border-box;cursor:text;transition:background .12s,border-color .12s,box-shadow .12s}",
    ".dvsc-title-inline:hover{background:#f1f5f9;border-color:rgba(15,23,42,0.1)}",
    ".dvsc-title-inline:focus{background:#fff;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,0.12)}"
  ].join(String.fromCharCode(10)) + String.fromCharCode(10) + CONFIRM_DELETE_CSS;

  const panelWidthStyle = dockBox
    ? { width: (dockBox.width + "px"), maxWidth: "100%", marginLeft: (dockBox.marginLeft + "px"), alignSelf: "flex-start", flex: "none" }
    : { width: "100%", maxWidth: "100%", alignSelf: "stretch", flex: "none" };
  const NL_T = String.fromCharCode(10);

  return h("div", { ref: boxRef, "data-dv-starter-cards": "1", "data-dv-layout": "chips", style: Object.assign({ boxSizing: "border-box", position: "relative", display: "flex", flexDirection: "column", gap: "9px", marginBottom: "11px", fontFamily: "inherit" }, panelWidthStyle) },
    h("style", null, hudCss),
    h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", height: "22px", padding: "0 2px" } },
      h("div", { style: { display: "flex", alignItems: "center", gap: "10px", minWidth: 0 } },
        h("span", { style: { fontSize: "11.5px", fontWeight: 500, color: "var(--dsw-alias-label-tertiary, #9aa0aa)" } }, "快捷分析"),
        isSessionCollapsed ? h("span", { style: { fontSize: "11px", color: "#94a3b8" } }, "已折叠 · 仅本次会话") : null,
        toast ? h("span", { style: { fontSize: "11.5px", color: "var(--dsw-alias-label-secondary, #64748b)" } }, toast) : null
      ),
      h("div", { style: { display: "flex", alignItems: "center", gap: "4px", flex: "none" } },
        h("button", { type: "button", "data-dv-action": "collapse-session", onClick: () => setCollapsedFor(isSessionCollapsed ? null : currentSessionKey), title: isSessionCollapsed ? "展开卡片（仅当前会话）" : "折叠卡片（仅当前会话生效，不影响其他新建会话）", "aria-label": isSessionCollapsed ? "展开当前会话卡片" : "折叠当前会话卡片", className: "dvsc-icon-btn" }, foldIcon(isSessionCollapsed)),
        h("button", { type: "button", "data-dv-action": "config", onClick: () => setSettingsOpen(true), title: "设置快捷卡片（名称、图标、配色、提示词）", "aria-label": "设置快捷卡片", className: "dvsc-icon-btn" }, gearIcon),
        h(DvConfirmDeleteButton, {
          fixedWidth: true, size: 28, radius: UI_TOKENS.radius.sm, timeoutMs: 3500,
          label: "关闭卡片显示", title: "关闭显示（所有新建会话都不再显示；点两次确认，可在左侧数说面板「卡片」设置中重新开启）",
          icon: closeIcon, confirmContent: "?",
          onConfirm: () => { void hideAll(); },
          idleStyle: { background: "transparent", border: "1px solid transparent", color: "#64748b", boxShadow: "none" },
          buttonProps: { "data-dv-action": "hide", "aria-label": "关闭卡片" },
        })
      )
    ),
    !isSessionCollapsed ? h("div", { "data-dv-chips-row": "1", title: "点胶囊文字填入输入框修改，点右侧箭头一键直接运行", style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "9px" } },
      cards.map((card, cIdx) => {
        const icEntry = getCardIconEntry(resolveCardIcon(card.icon, cIdx));
        const pal = getCardColorEntry(resolveCardColor(card.color, cIdx));
        const iconSvg = h("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: pal.accent, strokeWidth: 1.85, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
          (icEntry.d || []).map((d, i) => h("path", { key: i, d }))
        );
        return h("div", {
          key: card.id, "data-dv-chip-card": card.id, className: "dvsc-pill",
          style: { "--dvsc-hover-bg": pal.hoverBg, height: "35px", borderRadius: UI_TOKENS.radius.pill, background: pal.bg, border: (UI_TOKENS.borderWidth + " solid " + pal.border) }
        },
          h("button", {
            type: "button", "data-dv-card-id": card.id, "data-dv-action": "fill", className: "dvsc-pill-main",
            "aria-label": card.title + "，点击填入输入框修改",
            title: "点击填入输入框修改" + (card.prompt ? (NL_T + NL_T + card.prompt) : ""),
            style: { color: pal.text },
            onClick: () => doEdit(card)
          }, iconSvg, h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "220px" } }, card.title)),
          h("button", {
            type: "button", "data-dv-action": "direct", disabled: Boolean(busyId), className: "dvsc-pill-run",
            "aria-label": "直接运行：" + card.title, title: "不修改，直接运行：" + card.title,
            style: { borderLeft: "1px solid " + pal.border, color: pal.accent },
            onClick: (e) => { if (e && typeof e.stopPropagation === "function") e.stopPropagation(); void doDirect(card); }
          }, busyId === card.id ? h("span", { style: { fontSize: "12px" } }, "…") : runArrowIcon)
        );
      })
    ) : null,
    settingsOpen ? h("div", { style: { position: "fixed", inset: 0, zIndex: 10080, background: "rgba(15,23,42,0.38)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px" }, onClick: () => { setSettingsOpen(false); void refresh(); } },
      h("div", { style: { width: "880px", maxWidth: "96vw", height: "min(86vh, 820px)", maxHeight: "88vh", display: "flex", flexDirection: "column", overflow: "hidden", background: "#f8fafc", color: "var(--dsw-alias-label-primary, #0f172a)", border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, borderRadius: UI_TOKENS.radius.lg, boxShadow: "0 24px 64px rgba(15,23,42,0.24)" }, onClick: (e) => e.stopPropagation() },
h(DataVoiceStarterSettings, { ctx, writer: props.writer, index, initialCards: cards, initialEnabled: enabled, inline: false, onClose: () => { setSettingsOpen(false); void refresh(); }, onSaved: (savedCards, savedEnabled) => { const nextCards = savedCards || cards; const enVal = savedEnabled !== false; localSaveGuardRef.current = { at: Date.now(), sig: cardSig(nextCards), enabled: enVal }; refreshSeqRef.current += 1; setEnabledLocal(enVal); setIndex((prev) => Object.assign({}, prev || {}, { starterCardsEnabled: enVal, starterCards: JSON.stringify(nextCards) })); } }),
      ),
    ) : null,
  );
}


		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
