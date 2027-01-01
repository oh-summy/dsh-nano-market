// @oh-summy/ui-essentials — 共享色系与色板 token 库（4 大家族）。
// 每个颜色 token 包含一组协调搭配、可直接写进 CSS style 的值：
//   bg（背景色）、border（描边色）、accent（图标/强调色）、text（文字色）、hoverBg（悬停背景色）。
// 值可以是十六进制（如 "#f0f7ff"），也可以是宿主 CSS 变量（如 "var(--dsw-alias-card-fill, #fff)"）——
// 使用 CSS 变量的 native 家族会自动适配 DSH 浅色/深色模式，保证文字与底色对比度始终协调。

export const COLOR_FAMILIES = [
  { id: "native", label: "原生与白底", description: "跟随 DSH 主题底色或固定纯白，适合极简原生风" },
  { id: "pastel", label: "浅色系", description: "柔和浅底色胶囊与标签配色，低饱和不刺眼" },
  { id: "accent", label: "主色强调", description: "用于图标强调、图表主色或品牌色块" },
  { id: "semantic", label: "语义状态", description: "成功、警告、危险、信息等固定语义反馈色" },
];

// 用于快捷胶囊/标签挑选器的色板子集（native 2 项 + pastel 12 项 = 14 色）
export const CARD_COLOR_PALETTE = [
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

export const COLOR_PALETTE = [...CARD_COLOR_PALETTE, ...ACCENT_COLORS, ...SEMANTIC_COLORS];

export function getColorsByFamily(family = "all") {
  const f = String(family || "all");
  return f === "all" ? COLOR_PALETTE.slice() : COLOR_PALETTE.filter((c) => c.family === f);
}

const PALETTE_COLOR_ID_SET = new Set(COLOR_PALETTE.map((x) => x.id));
export function hasColorId(id) { return PALETTE_COLOR_ID_SET.has(String(id || "")); }
