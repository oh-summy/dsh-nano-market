// @oh-summy/ui-essentials — 浅色系视觉统一 token 尺度（圆角、边框粗细、浅色系边框与线条色）。
// 所有共享组件与接入插件统一引用这套尺度，避免 1px/1.5px/2px 边框与 6/7/8/9/12px 圆角混杂。

export const UI_TOKENS = {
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

