import { UI_TOKENS } from "./tokens-ui.js";
import { ICON_LIBRARY, ICON_CATEGORIES, searchIcons } from "./icons.js";
import { CARD_COLOR_PALETTE } from "./palette.js";
import { resolveCardIcon, resolveCardColor, getCardIconEntry, getCardColorEntry } from "./resolver.js";
import { RECENT_ICON_STORAGE_KEY, recordRecentIconId, getRecentIconEntries } from "./recent.js";

// 顶部紧凑分类胶囊标签（短中文名，保证一行排下不拥挤）
export const PICKER_TAB_DEFS = [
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
export function bindPopoverOutsideDismiss(doc, isInsideTarget, onDismiss) {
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
export function createIconColorPicker(React) {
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
