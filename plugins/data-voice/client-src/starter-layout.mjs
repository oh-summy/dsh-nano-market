// 新建会话「数说快捷数据卡片」纯逻辑（无 DOM / 无宿主依赖）——独立单测，构建时内联进 lib/client.js。
import { resolveCardIcon, resolveCardColor } from "./starter-icons.mjs";
export const MAX_STARTER_CARDS = 12;

export const DEFAULT_STARTER_CARDS = [
  { id: "preset-overview", title: "数据源概况体检", icon: "activity", color: "sky", prompt: "请对引用的数据源做一次整体概况体检：说明有哪些核心表、每张表大致数据规模与时间范围、业务上能回答什么问题，并给出整体观察结论。", items: [{ sourceId: "builtin-ecommerce", label: "示例 · 电商零售全链路" }] },
  { id: "preset-gmv-trend", title: "成交趋势与环比", icon: "trending-up", color: "mint", prompt: "请分析该数据源近 6 个月的成交额与订单量趋势，计算最近完整月份对比上一完整月份的环比变化，并说明主要变化点。", items: [{ sourceId: "builtin-ecommerce", tableId: "orders", label: "orders" }] },
  { id: "preset-channel", title: "渠道业绩拆解", icon: "bar-chart", color: "amber", prompt: "请按渠道拆解有效成交额与订单量，找出贡献最高的 Top 3 渠道与下滑最明显的渠道，简要分析结构占比变化。", items: [{ sourceId: "builtin-ecommerce", tableId: "orders", label: "orders" }] },
  { id: "preset-customer-tier", title: "客户分层盘点", icon: "users", color: "violet", prompt: "请按会员等级与城市层级分析客户分布与贡献，识别高价值客户群体特征，并给出分层运营建议。", items: [{ sourceId: "builtin-ecommerce", tableId: "customers", label: "customers" }] },
  { id: "preset-repurchase", title: "复购与会员洞察", icon: "repeat", color: "pink", prompt: "请结合订单表和客户表分析整体复购表现与不同会员等级的复购差异，找出复购提升的切入点。", items: [{ sourceId: "builtin-ecommerce", tableId: "orders", label: "orders" }, { sourceId: "builtin-ecommerce", tableId: "customers", label: "customers" }] },
  { id: "preset-refund-risk", title: "退款原因与风险", icon: "rotate-ccw", color: "rose", prompt: "请分析退款原因分布、金额退款率与主要退款集中点，找出需要优先改进的 3 个业务问题。", items: [{ sourceId: "builtin-ecommerce", tableId: "refunds", label: "refunds" }] },
];

export const DEFAULT_CARD_SUMMARIES = {
  "preset-overview": "看核心表、数据范围与整体质量",
  "preset-gmv-trend": "近 6 个月走势与完整月环比",
  "preset-channel": "渠道贡献排行与结构变化",
  "preset-customer-tier": "会员分布与高价值客群特征",
  "preset-repurchase": "整体复购与会员等级差异",
  "preset-refund-risk": "退款原因排行与金额退款率",
};

/** 卡片一句话短摘要：预置卡给精炼完整短句；自定义提示词最多 34 字并去掉句尾标点再省略，绝不出现「，…」半截话 */
export function formatCardSummary(card) {
  const c = card || {};
  const prompt = String(c.prompt || "").replace(/\s+/g, " ").trim();
  const preset = DEFAULT_STARTER_CARDS.find((p) => p.id === c.id);
  if (preset && prompt === preset.prompt) return DEFAULT_CARD_SUMMARIES[preset.id] || preset.title;
  if (prompt.length <= 34) return prompt || String(c.title || "自定义分析");
  const cut = prompt.slice(0, 34).replace(/[，、：；,;:.·\s]+$/, "");
  return (cut || prompt.slice(0, 32)) + "…";
}

export function resolveMaxPerRow(containerWidth) {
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
export function layoutStarterRowSizes(count, maxPerRow = 4) {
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

export function sliceCardsIntoRows(cards, maxPerRow = 4) {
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
export function normalizeStarterCards(raw) {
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
export function buildCardRefTags(items, validSourceIds) {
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
export function buildCardPromptText(card, validSourceIds) {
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
export function buildCardDraftInput(card, options) {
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
