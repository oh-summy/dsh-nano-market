// 渐进式规则披露（Progressive Rule Disclosure）：
// 设计原则（负责人 2026-12-29 明确）：
//   1. 轻量、不塞爆上下文：不预读全源所有表完整档案，只按「本次查询实际涉及的表」附带正式规则；
//   2. 可靠、任何人用法一致：不依赖模型是否记得调 read_profile、是否加载 Skill、用什么预设——
//      只要调 datavoice_query 查某张表，工具返回里就自动带上该表与源级的已批准正式规则；
//   3. 只读本地已落盘档案（store.readProfile），绝不触发网络探查或 describeSchema，坏档案静默容错不阻断查数。
import type { SourceConfig } from "./types.js";
import type { DataVoiceStore } from "./store.js";
import type { RuleEntry } from "./profile.js";
import { getAdapter } from "./adapters/contract.js";
import { maskLiteralsKeepLen } from "./sql-util.js";

/** 单次查询最多附带多少张表的规则（防止超大 JOIN 一次性塞入过多表规则） */
export const MAX_RULE_TABLES = 8;
/** 单条规则正文最大字符数（超出截断并指路 read_profile；暗号/枚举规则远短于此，不会截断） */
export const MAX_RULE_CONTENT_CHARS = 700;
/** 单次附带规则文本的总字符预算（约 3k tokens 封顶，常态仅几百字符） */
export const MAX_RULES_TOTAL_CHARS = 9000;

const BT = String.fromCharCode(96);

function cleanIdentPart(part: string): string {
  let s = String(part || "").trim();
  while (s.length && (s[0] === BT || s[0] === String.fromCharCode(34) || s[0] === "[")) s = s.slice(1);
  while (s.length) {
    const c = s[s.length - 1];
    if (c === BT || c === String.fromCharCode(34) || c === "]") s = s.slice(0, -1);
    else break;
  }
  return s.trim();
}
function cleanTableIdent(raw: string): string {
  return String(raw || "")
    .split(".")
    .map(cleanIdentPart)
    .filter(Boolean)
    .join(".");
}

/**
 * 从只读 SQL 中提取 FROM / JOIN 后面的表标识候选：
 * 先等长遮蔽字符串字面量与注释（防 SELECT 字面量里出现 FROM orders 误判），收集并排除 CTE 名。
 */
export function extractSqlTableCandidates(sql: string, kind = "sqlite"): string[] {
  const s = String(sql || "");
  if (!s) return [];
  const dialect = kind === "pg" || kind === "mysql" || kind === "bq" || kind === "clickhouse" ? kind : "sqlite";
  const masked = maskLiteralsKeepLen(s, { dialect, doubleQuoteIsString: kind !== "clickhouse" });
  const cteScan = maskLiteralsKeepLen(s, { dialect, doubleQuoteIsString: false });
  const dq = String.fromCharCode(34);
  const segSrc = "(?:" + BT + "[^" + BT + "]+" + BT + "|\\" + dq + "[^" + dq + "]+\\" + dq + "|\\[[^\\]]+\\]|[A-Za-z_\\u0080-\\uFFFF][A-Za-z0-9_$\\u0080-\\uFFFF]*)";
  const cteNames = new Set<string>();
  const cteRe = new RegExp("(?:\\bWITH\\b(?:\\s+RECURSIVE)?|,)\\s*(" + segSrc + ")\\s*(?:\\([^)]*\\)\\s*)?AS\\s*\\(", "gi");
  let cm: RegExpExecArray | null;
  while ((cm = cteRe.exec(cteScan)) !== null) {
    const nm = cleanTableIdent(cm[1]);
    if (nm) cteNames.add(nm.toLowerCase());
  }
  const fullRefSrc = segSrc + "(?:\\s*\\.\\s*" + segSrc + "){0,3}";
  const re = new RegExp("\\b(?:FROM|JOIN)\\s+(" + fullRefSrc + ")", "gi");
  const out: string[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    const clean = cleanTableIdent(m[1]);
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (cteNames.has(low) || cteNames.has(low.split(".").pop() || low)) continue;
    if (low.startsWith("information_schema") || low === "dual") continue;
    if (!seen.has(low)) { seen.add(low); out.push(clean); }
    if (out.length >= 30) break;
  }
  return out;
}

/**
 * 把候选表名解析为源内已登记的规范 tableId（与 resolveCanonicalTableIds 同规则：
 * 先精确匹配，再唯一后缀匹配；歧义候选宁可不匹配也不猜错表），去重并最多取 limit 个。
 */
export function resolveInvolvedTableIds(refTableIds: string[], candidates: string[], limit = MAX_RULE_TABLES): string[] {
  const refs = refTableIds.map((r) => cleanTableIdent(r)).filter(Boolean);
  const out: string[] = [];
  for (const rawCand of candidates) {
    const cand = cleanTableIdent(rawCand);
    if (!cand) continue;
    let hit = refs.find((r) => r === cand);
    if (!hit) {
      const ci = refs.filter((r) => r.toLowerCase() === cand.toLowerCase());
      if (ci.length === 1) hit = ci[0];
    }
    if (!hit) {
      const suffix = refs.filter((r) => cand.endsWith("." + r) || r.endsWith("." + cand));
      if (suffix.length === 1) hit = suffix[0];
    }
    if (hit && !out.includes(hit)) out.push(hit);
    if (out.length >= limit) break;
  }
  return out;
}

/** 渲染已批准正式规则（只含 rules 与 cases / 精简 sql，不含概述与 pending） */
export function formatCompactRuleLines(rules: readonly RuleEntry[]): string[] {
  const out: string[] = [];
  for (const r of rules || []) {
    let body = String(r.content || "").trim().replace(/\s*\n\s*/g, " ");
    if (Array.isArray(r.cases) && r.cases.length) {
      const casesText = r.cases.map((c) => String(c.scene || "") + "=[" + (c.values || []).join("/") + "]").join("；");
      body += (body.endsWith("：") || body.endsWith(":") ? "" : "；") + "取值对照：" + casesText;
    }
    if (r.sql && (r.kind === "示例 SQL" || r.kind === "计算公式")) {
      const sqlOneLine = String(r.sql).trim().replace(/\s*\n\s*/g, " ");
      body += "（SQL：" + (sqlOneLine.length > 220 ? sqlOneLine.slice(0, 220) + "…" : sqlOneLine) + "）";
    }
    if (body.length > MAX_RULE_CONTENT_CHARS) {
      body = body.slice(0, MAX_RULE_CONTENT_CHARS) + "…（完整规则见 read_profile）";
    }
    out.push("- 规则 #" + r.rules_id + "【" + (r.kind || "业务规则") + "】" + r.rules_name + "：" + body);
  }
  return out;
}

/**
 * 构造本次查询附带的规则文本：
 * 1) 源级通用规则（若已批准且非空）；2) 本次 SQL/tableId/tables 实际涉及表的表级正式规则（仅含非空规则的表）。
 * 无任何规则时返回 text = ""（调用方不打印任何规则块，零噪音）。
 */
export async function buildQueryRulesContext(
  store: DataVoiceStore,
  tenant: string,
  cfg: SourceConfig,
  args: Record<string, unknown>,
): Promise<{ tableIds: string[]; sourceIncluded: boolean; text: string }> {
  const adapter = getAdapter(cfg.kind);
  let refTableIds: string[] = [];
  try { refTableIds = (await adapter.listTables(cfg)).map((t) => t.tableId); } catch { refTableIds = []; }

  const candidates: string[] = [];
  const pushCand = (v: unknown) => { const s = String(v || "").trim(); if (s) candidates.push(s); };
  if (args.tableId) pushCand(args.tableId);
  if (Array.isArray(args.tables)) for (const t of args.tables) pushCand(t);
  if (args.sql) for (const t of extractSqlTableCandidates(String(args.sql), cfg.kind)) candidates.push(t);
  if (Array.isArray(args.queries)) {
    for (const q of args.queries) {
      const sql = q && typeof q === "object" ? String((q as Record<string, unknown>).sql || "") : "";
      if (sql) for (const t of extractSqlTableCandidates(sql, cfg.kind)) candidates.push(t);
    }
  }

  let involved = resolveInvolvedTableIds(refTableIds, candidates, MAX_RULE_TABLES);
  if (!refTableIds.length) {
    const local = await store.listTableProfiles(tenant, cfg.id).catch(() => []);
    involved = resolveInvolvedTableIds(local.map((x) => x.tableId), candidates, MAX_RULE_TABLES);
  }

  const sections: string[] = [];
  const includedTableIds: string[] = [];
  const overflowTables: string[] = [];
  let sourceIncluded = false;
  let usedChars = 0;
  const headerBudget = 700;
  const budget = MAX_RULES_TOTAL_CHARS - headerBudget;

  const srcProf = await store.readProfile(tenant, cfg.id, undefined, cfg.kind).catch(() => null);
  if (srcProf && Array.isArray(srcProf.rules) && srcProf.rules.length) {
    let block = ["【数据源级通用规则】（sourceId=" + cfg.id + "）", ...formatCompactRuleLines(srcProf.rules)].join("\n");
    if (block.length > budget && !sections.length) block = block.slice(0, budget) + "\n…（单块超长已截断，完整规则见 read_profile）";
    if (usedChars + block.length <= budget) {
      sections.push(block);
      usedChars += block.length;
      sourceIncluded = true;
    }
  }

  for (const tid of involved) {
    const p = await store.readProfile(tenant, cfg.id, tid, cfg.kind).catch(() => null);
    if (!p || !Array.isArray(p.rules) || !p.rules.length) continue;
    let block = ["【表 " + tid + " 正式规则】（sourceId=" + cfg.id + "）", ...formatCompactRuleLines(p.rules)].join("\n");
    if (block.length > budget && !sections.length) block = block.slice(0, budget) + "\n…（单块超长已截断，完整规则见 read_profile）";
    if (usedChars + block.length <= budget) {
      sections.push(block);
      usedChars += block.length;
      includedTableIds.push(tid);
    } else {
      overflowTables.push(tid);
    }
  }

  if (!sections.length) return { tableIds: [], sourceIncluded: false, text: "" };
  if (overflowTables.length) {
    sections.push("（其余涉及表 " + overflowTables.join("、") + " 的规则因单次篇幅上限未展开，需要时用 datavoice_read_profile({ sourceId: " + JSON.stringify(cfg.id) + ", tableIds: " + JSON.stringify(overflowTables) + " }) 读取。）");
  }
  const head = [
    "### 本次查询涉及表的正式规则（数说自动附带 · 已批准生效）",
    "只附带本次 SQL/参数实际涉及的表规则与源级通用规则（未涉及表的规则不展开）。作答前必须先读完并遵守：",
    "",
  ].join("\n");
  return { tableIds: includedTableIds, sourceIncluded, text: head + sections.join("\n\n") };
}
/**
 * 为 PTC 模式补注构建「当前会话尚未下发过的」增量规则（只读本地磁盘档案 store.readProfile，
 * 绝不调用 adapter.listTables 触发远端 API 探查，耗时 <5ms）：
 * 返回 text 仅包含本次查询涉及、但 alreadyKeys 中没有的规则块。
 */
export async function buildOfflineMissingRules(
  store: DataVoiceStore,
  tenant: string,
  cfg: SourceConfig,
  args: Record<string, unknown>,
  alreadyKeys: ReadonlySet<string>,
): Promise<{ text: string; addedKeys: string[] }> {
  const local = await store.listTableProfiles(tenant, cfg.id).catch(() => []);
  const localTables = local.map((x) => x.tableId);
  const candidates: string[] = [];
  const pushCand = (v: unknown) => { const s = String(v || "").trim(); if (s) candidates.push(s); };
  if (args.tableId) pushCand(args.tableId);
  if (Array.isArray(args.tables)) for (const t of args.tables) pushCand(t);
  if (args.sql) for (const t of extractSqlTableCandidates(String(args.sql), cfg.kind)) candidates.push(t);
  if (Array.isArray(args.queries)) {
    for (const q of args.queries) {
      const sql = q && typeof q === "object" ? String((q as Record<string, unknown>).sql || "") : "";
      if (sql) for (const t of extractSqlTableCandidates(sql, cfg.kind)) candidates.push(t);
    }
  }

  let involved = resolveInvolvedTableIds(localTables, candidates, MAX_RULE_TABLES);
  if (!localTables.length) {
    const cleaned: string[] = [];
    for (const c of candidates) {
      const s = cleanTableIdent(c);
      if (s && !cleaned.includes(s)) cleaned.push(s);
      if (cleaned.length >= MAX_RULE_TABLES) break;
    }
    involved = cleaned;
  }

  const sections: string[] = [];
  const addedKeys: string[] = [];
  let usedChars = 0;
  // 单块预截断到 C、整批预算 2C：数学上保证前两块（源级 + 本表）即便各自顶满也必然同时装得下，绝不互相挤掉
  const blockCap = MAX_RULES_TOTAL_CHARS;
  const totalCap = MAX_RULES_TOTAL_CHARS * 2;
  const srcKey = "src:" + cfg.id;
  if (!alreadyKeys.has(srcKey)) {
    const srcProf = await store.readProfile(tenant, cfg.id, undefined, cfg.kind).catch(() => null);
    if (srcProf && Array.isArray(srcProf.rules) && srcProf.rules.length) {
      let block = ["【数据源级通用规则】（sourceId=" + cfg.id + "）", ...formatCompactRuleLines(srcProf.rules)].join("\n");
      if (block.length > blockCap) block = block.slice(0, blockCap - 60) + "\n…（单块超长已截断，完整规则见 read_profile）";
      sections.push(block);
      usedChars += block.length;
      addedKeys.push(srcKey);
    }
  }
  for (const tid of involved) {
    const k = "tbl:" + cfg.id + ":" + tid;
    if (alreadyKeys.has(k)) continue;
    const p = await store.readProfile(tenant, cfg.id, tid, cfg.kind).catch(() => null);
    if (!p || !Array.isArray(p.rules) || !p.rules.length) continue;
    let block = ["【表 " + tid + " 正式规则】（sourceId=" + cfg.id + "）", ...formatCompactRuleLines(p.rules)].join("\n");
    if (block.length > blockCap) block = block.slice(0, blockCap - 60) + "\n…（单块超长已截断，完整规则见 read_profile）";
    if (usedChars + block.length > totalCap) continue;
    sections.push(block);
    usedChars += block.length;
    addedKeys.push(k);
  }
  if (!sections.length) return { text: "", addedKeys: [] };
  const text = [
    "### 本次查询涉及表的正式规则（数说自动补齐 · 同一会话按表去重只下发一次）",
    "你在 run_code 里调用 datavoice_query 查到的以下规则此前尚未在当前对话下发过（PTC 模式下工具返回对象中的 rulesContext 不会自动展示给你，已由插件在此直接附上）。作答前必须遵守其中的暗号/话术、枚举口径与计算公式（无需再调 datavoice_read_profile 重读）：",
    "",
    sections.join("\n\n"),
  ].join("\n");
  return { text, addedKeys };
}
