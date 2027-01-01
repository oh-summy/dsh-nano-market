import { ICON_LIBRARY } from "./icons.js";
import { COLOR_PALETTE, hasColorId } from "./palette.js";

const ICON_ID_SET = new Set(ICON_LIBRARY.map((x) => x.id));

export function resolveCardIcon(rawIcon, fallbackIdx = 0) {
  const id = String(rawIcon || "").trim();
  if (id && ICON_ID_SET.has(id)) return id;
  return ICON_LIBRARY[Math.abs(Number(fallbackIdx) || 0) % ICON_LIBRARY.length].id;
}

/** 解析胶囊颜色 id：非法或缺省时从浅色家族里轮换（跳过纯白/原生/亚麻灰以突出浅彩色） */
export function resolveCardColor(rawColor, fallbackIdx = 0) {
  const id = String(rawColor || "").trim();
  if (id && hasColorId(id)) return id;
  const pastelIds = ["sky", "mint", "amber", "violet", "pink", "rose", "orange", "teal", "blue", "sage", "lemon"];
  return pastelIds[Math.abs(Number(fallbackIdx) || 0) % pastelIds.length];
}

export function getCardIconEntry(id) {
  return ICON_LIBRARY.find((x) => x.id === id) || ICON_LIBRARY[0];
}

export function getCardColorEntry(id) {
  return COLOR_PALETTE.find((x) => x.id === id) || COLOR_PALETTE[0];
}
