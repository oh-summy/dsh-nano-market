// 快捷胶囊可选图标库（48 枚单色线性 SVG 图标）与浅色系配色板（12 色）。
// 纯数据模块：构建时内联进 lib/client.js，前端渲染 <svg><path/></svg> 与色板样式。

export const CARD_ICON_LIBRARY = [
  { id: "activity", label: "脉冲体检", d: ["M22 12h-4l-3 9L9 3l-3 9H2"] },
  { id: "trending-up", label: "上升趋势", d: ["M22 7l-8.5 8.5-5-5L2 17", "M16 7h6v6"] },
  { id: "trending-down", label: "下降趋势", d: ["M22 17l-8.5-8.5-5 5L2 7", "M16 17h6v-6"] },
  { id: "bar-chart", label: "柱状排行", d: ["M3 3v18h18", "M8 17v-6", "M13 17V7", "M18 17v-9"] },
  { id: "line-chart", label: "折线走势", d: ["M3 3v18h18", "M7 15l4-4 3 3 5-6"] },
  { id: "pie-chart", label: "占比饼图", d: ["M21.2 15.9A10 10 0 1 1 8 2.8", "M22 12A10 10 0 0 0 12 2v10z"] },
  { id: "gauge", label: "速度仪表", d: ["M12 14l4-4", "M3.34 19a10 10 0 1 1 17.32 0"] },
  { id: "layers", label: "层级分层", d: ["M12 2 2 7l10 5 10-5-10-5z", "M2 17l10 5 10-5", "M2 12l10 5 10-5"] },
  { id: "funnel", label: "转化漏斗", d: ["M22 3H2l8 9.46V19l4 2v-8.54L22 3z"] },
  { id: "users", label: "客户群体", d: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"] },
  { id: "user", label: "单个用户", d: ["M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2", "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0"] },
  { id: "star", label: "星标优选", d: ["M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"] },
  { id: "crown", label: "皇冠会员", d: ["M2 18h20", "M4 16l-1-9 5.5 4L12 4l3.5 7L21 7l-1 9H4z"] },
  { id: "heart", label: "喜爱留存", d: ["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"] },
  { id: "repeat", label: "复购循环", d: ["m17 2 4 4-4 4", "M3 11V9a4 4 0 0 1 4-4h14", "M7 22l-4-4 4-4", "M21 13v2a4 4 0 0 1-4 4H3"] },
  { id: "refresh", label: "刷新回流", d: ["M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16", "M16 16h5v5"] },
  { id: "shopping-bag", label: "购物袋", d: ["M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z", "M3 6h18", "M16 10a4 4 0 0 1-8 0"] },
  { id: "shopping-cart", label: "购物车", d: ["M2 3h2.5l2.6 12.4a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 2-1.6L21.5 7H6", "M9 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4z", "M19 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"] },
  { id: "package", label: "包裹商品", d: ["M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z", "M3.27 6.96 12 12.01l8.73-5.05", "M12 22.08V12"] },
  { id: "truck", label: "物流发货", d: ["M14 17h-8V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v12z", "M14 17h-3", "M6 17H4a2 2 0 0 1-2-2v-4", "M19 17h2a1 1 0 0 0 1-1v-4l-3-4h-5v8", "M10 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z", "M17.5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"] },
  { id: "store", label: "门店渠道", d: ["M4 10v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9", "M2 7l2-4h16l2 4a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z", "M9 21v-6h6v6"] },
  { id: "globe", label: "全球渠道", d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M2 12h20", "M12 2a14.5 14.5 0 0 1 4 10 14.5 14.5 0 0 1-4 10 14.5 14.5 0 0 1-4-10 14.5 14.5 0 0 1 4-10z"] },
  { id: "wallet", label: "钱包余额", d: ["M21 12V7H5a2 2 0 0 1 0-4h14v4", "M3 5v14a2 2 0 0 0 2 2h16v-5", "M18 12a2 2 0 0 0 0 4h4v-4Z"] },
  { id: "dollar", label: "成交金额", d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M15 9.5c-.6-1-1.7-1.5-3-1.5-1.8 0-3 1-3 2.5s1.2 2 3 2.5 3 1 3 2.5-1.2 2.5-3 2.5c-1.3 0-2.4-.5-3-1.5", "M12 6v12"] },
  { id: "credit-card", label: "支付银行卡", d: ["M3 5h18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z", "M1 10h22", "M6 15h4"] },
  { id: "receipt", label: "订单账单", d: ["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1z", "M8 7h8", "M8 11h8", "M8 15h5"] },
  { id: "rotate-ccw", label: "退款回转", d: ["M3 2v6h6", "M3.5 13a9 9 0 1 0 2.1-7.7L3 8"] },
  { id: "shield", label: "安全盾牌", d: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"] },
  { id: "shield-check", label: "风控合规", d: ["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1 1 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z", "M9 12l2 2 4-4"] },
  { id: "alert", label: "风险预警", d: ["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3z", "M12 9v4", "M12 17h.01"] },
  { id: "zap", label: "闪电提效", d: ["M13 2 3 14h9l-1 8 10-12h-9l1-8z"] },
  { id: "flame", label: "热销爆款", d: ["M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"] },
  { id: "target", label: "目标达成", d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z", "M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"] },
  { id: "clock", label: "时效周期", d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 6v6l4 2"] },
  { id: "calendar", label: "月度日历", d: ["M8 2v4", "M16 2v4", "M3 8h18", "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"] },
  { id: "database", label: "数据库源", d: ["M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3z", "M21 12c0 1.66-4 3-9 3s-9-1.34-9-3", "M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"] },
  { id: "table", label: "数据表格", d: ["M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-4", "M3 9h18", "M9 21V9"] },
  { id: "search", label: "检索诊断", d: ["M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0z", "m21 21-6-6"] },
  { id: "sparkles", label: "灵感洞察", d: ["m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3z"] },
  { id: "rocket", label: "增长起飞", d: ["M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z", "M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z", "M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0", "M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"] },
  { id: "award", label: "优质勋章", d: ["M12 15a7 7 0 1 0 0-14 7 7 0 0 0 0 14z", "M8.21 13.89 7 23l5-3 5 3-1.21-9.12"] },
  { id: "check", label: "完成达成", d: ["M22 11.08V12a10 10 0 1 1-5.93-9.14", "M22 4 12 14.01l-3-3"] },
  { id: "tag", label: "标签分类", d: ["M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z", "M7.5 7.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0"] },
  { id: "compass", label: "方向罗盘", d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M16.24 7.76l-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12z"] },
  { id: "briefcase", label: "商业经营", d: ["M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16", "M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z"] },
  { id: "mail", label: "消息触达", d: ["M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z", "m22 6-10 7L2 6"] },
  { id: "percent", label: "比率折扣", d: ["M19 5 5 19", "M6.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z", "M17.5 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z"] },
  { id: "grid", label: "矩阵总览", d: ["M3 3h7v7H3z", "M14 3h7v7h-7z", "M14 14h7v7h-7z", "M3 14h7v7H3z"] },
];

export const CARD_COLOR_PALETTE = [
  { id: "sky", label: "晴空蓝", bg: "#f0f7ff", border: "#d8ebff", accent: "#0284c7", hoverBg: "#e4f1ff" },
  { id: "blue", label: "静谧蓝", bg: "#eef3ff", border: "#dce6ff", accent: "#4f46e5", hoverBg: "#e2eaff" },
  { id: "violet", label: "薰衣草紫", bg: "#f5f1ff", border: "#e9dfff", accent: "#7c3aed", hoverBg: "#ede6ff" },
  { id: "pink", label: "樱花粉", bg: "#fdf2f8", border: "#fbe0ef", accent: "#db2777", hoverBg: "#fce7f3" },
  { id: "rose", label: "珊瑚红", bg: "#fff2f2", border: "#ffe0e0", accent: "#e11d48", hoverBg: "#ffe5e5" },
  { id: "orange", label: "暖杏橙", bg: "#fff6ed", border: "#ffe7d1", accent: "#ea580c", hoverBg: "#ffeddb" },
  { id: "amber", label: "奶油琥珀", bg: "#fffbeb", border: "#f7e6b8", accent: "#c27803", hoverBg: "#fff3d1" },
  { id: "mint", label: "薄荷绿", bg: "#effbf5", border: "#d2f3e3", accent: "#0d9488", hoverBg: "#dff7ec" },
  { id: "teal", label: "青瓷青", bg: "#effafb", border: "#d3f1f3", accent: "#0891b2", hoverBg: "#e0f5f6" },
  { id: "sage", label: "鼠尾草绿", bg: "#f3f8f1", border: "#e1edd9", accent: "#4d7c0f", hoverBg: "#e8f2e3" },
  { id: "lemon", label: "柠檬奶油", bg: "#fdfdf0", border: "#f1f0cb", accent: "#a16207", hoverBg: "#f9f8df" },
  { id: "neutral", label: "浅亚麻灰", bg: "#f5f6f8", border: "#e7e9ee", accent: "#4b5563", hoverBg: "#eceef2" },
];

const ICON_ID_SET = new Set(CARD_ICON_LIBRARY.map((x) => x.id));
const COLOR_ID_SET = new Set(CARD_COLOR_PALETTE.map((x) => x.id));

export function resolveCardIcon(rawIcon, fallbackIdx = 0) {
  const id = String(rawIcon || "").trim();
  if (id && ICON_ID_SET.has(id)) return id;
  return CARD_ICON_LIBRARY[Math.abs(Number(fallbackIdx) || 0) % CARD_ICON_LIBRARY.length].id;
}

export function resolveCardColor(rawColor, fallbackIdx = 0) {
  const id = String(rawColor || "").trim();
  if (id && COLOR_ID_SET.has(id)) return id;
  // 未指定颜色时按卡片序号轮换浅彩色（最后一个是中性灰，默认优先用前 11 个浅色）
  const n = CARD_COLOR_PALETTE.length - 1;
  return CARD_COLOR_PALETTE[Math.abs(Number(fallbackIdx) || 0) % n].id;
}

export function getCardIconEntry(id) {
  return CARD_ICON_LIBRARY.find((x) => x.id === id) || CARD_ICON_LIBRARY[0];
}

export function getCardColorEntry(id) {
  return CARD_COLOR_PALETTE.find((x) => x.id === id) || CARD_COLOR_PALETTE[CARD_COLOR_PALETTE.length - 1];
}
