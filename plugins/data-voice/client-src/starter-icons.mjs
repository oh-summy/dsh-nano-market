// 兼容转发层：真实数据源已迁移到 monorepo 共享基础包 packages/ui-essentials（@oh-summy/ui-essentials）。
// lib/client.js 构建时由 scripts/build-client.mjs 直接内联共享包源码，运行时对共享包零外部依赖。
export {
  ICON_CATEGORIES, ICON_LIBRARY, CARD_ICON_LIBRARY, searchIcons,
  COLOR_FAMILIES, CARD_COLOR_PALETTE, COLOR_PALETTE, getColorsByFamily,
  resolveCardIcon, resolveCardColor, getCardIconEntry, getCardColorEntry,
} from "../../../packages/ui-essentials/src/index.js";
