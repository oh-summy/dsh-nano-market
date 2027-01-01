// datavoice_query：精简、单一返回结构的只读补充查询工具。
// 定位（对齐 DSH 原生引用机制）：
//   - 初始数据认知由 agent/pre-step 直接预读并注入上下文（AI 无需调工具即可回答「这是啥数据」）；
//   - 本工具只负责后续「按需取更多行 / 跑只读 SQL 统计」，结构统一为 results（不再有多套键名让模型猜）。
//   - SQL 优先原生下推到真实数据库（SQLite readOnly 原库 / PG READ ONLY 会话 / MySQL READ ONLY 会话，全量精确、不采样截断）；
//     非 SQL 源（Excel/CSV/飞书/Google 表格等）才放入隔离内存库计算并明确标注样本范围。
//   - 所有返回值经 toLossless 深度清洗，100% 满足 DSH lossless JSON 跨进程桥接要求（绝不出现 undefined/BigInt/NaN）。
import { DatabaseSync } from "node:sqlite";
import { DataVoiceError } from "./types.js";
import type { SourceConfig } from "./types.js";
import type { DataVoiceStore } from "./store.js";
import { getAdapter } from "./adapters/contract.js";
import { runSqliteReadOnlyQuery } from "./adapters/sqlite.js";
import { runMysqlReadOnlyQuery } from "./adapters/mysql.js";
import { runPsql, pgConnOf, parseCsv } from "./adapters/pg.js";
import { runBqReadOnlyQuery } from "./adapters/bq.js";
import { runClickhouseReadOnlyQuery } from "./adapters/clickhouse.js";
import { assertReadOnlySql, toLossless, quoteIdent, renderMarkdownTable, clampLimit, maskLiteralsKeepLen, wrapSqlWithLimit } from "./sql-util.js";
import { buildQueryRulesContext } from "./rule-context.js";
import { buildOfflineMissingRules } from "./rule-context.js";
import { extractSqlTableCandidates } from "./rule-context.js";
import { getSessionRuleLedger, ruleKeySource, ruleKeyTable, runWithSessionRuleLock, buildRuleDeferMessage, sessionIdOfAgent } from "./session-rule-ledger.js";

export { assertReadOnlySql, toLossless };

export interface QueryDeps { store: DataVoiceStore; tenant?: string }

function toSqlValue(v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "bigint") return Number(v);
  const s = String(v);
  if (/^-?\d+(\.\d+)?$/.test(s) && s.length < 18) { const n = Number(s); if (Number.isFinite(n)) return n; }
  return s;
}

async function resolveSource(store: DataVoiceStore, sourceId: string): Promise<SourceConfig> {
  const all = await store.listSources();
  const found = all.find((s) => s.id === sourceId) || all.find((s) => s.name === sourceId);
  if (!found) throw new DataVoiceError("not-found", "未找到数据源 '" + sourceId + "'，可用 datavoice_list_sources 查看当前可用源");
  return found;
}
export interface ResultSetItem {
  label: string;
  /** 与 label 相同的别名：对齐入参 queries[].name，避免 PTC 下模型写 r.name 打出 undefined */
  name?: string;
  table?: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  scope: "full" | "sample";
  /** 当 scope === "sample" 时的显式中文警告：聚合数字仅为样本统计，不等于全表结果 */
  scopeNote?: string;
  error?: string;
}

export interface UnifiedQueryResult {
  sourceId: string;
  sourceName: string;
  kind: string;
  results: ResultSetItem[];
  /** 本次查询涉及表与源级的已批准正式规则精简文本（渐进披露：未涉及表的规则不带入） */
  rulesContext?: string;
  /** 本次 SQL/参数解析出的涉及表规范 tableId 列表 */
  rulesTableIds?: string[];
}

function makeSampleScopeNote(tid: string, maxScan: number): string { return "注意：本次 SQL 引用的表「" + tid + "」载入行数已达 maxRows=" + maxScan + " 截断上限（scope=sample），COUNT/SUM/GROUP BY 等聚合数字仅为已载入样本统计，不可当作全表精确结果汇报！"; }
function sqlReferencesTable(sqlText: string, tableName: string): boolean {
  const lower = sqlText.toLowerCase(), t = tableName.toLowerCase();
  const isWord = (c: string | undefined) => Boolean(c && /[a-z0-9_]/.test(c));
  let from = 0;
  while (true) {
    const idx = lower.indexOf(t, from);
    if (idx < 0) return false;
    if (!isWord(lower[idx - 1]) && !isWord(lower[idx + t.length])) return true;
    from = idx + 1;
  }
}

export function isNativeSqlKind(kind: string): boolean {
  return kind === "sqlite" || kind === "pg" || kind === "mysql" || kind === "bq" || kind === "clickhouse";
}

/** 把用户传入的 tableId（可能是裸表名 orders、dataset.table 或带反引号的 project.dataset.table）解析为源内已登记的规范 tableId */
/**
 * 原生 SQL 下推前自动补全 FROM/JOIN 后的裸表名前缀（针对 bq/mysql/clickhouse）：
 * 若 SQL 里只写了表名（如 FROM all_subreddit_type）而源配置了 dataset/database（或由 tableId 参数可推出 dataset），
 * 自动补成带引号前缀的完整表名，避免源库报 table not found；已带前缀的表名原样保留。
 */
export function qualifyBareTablesInSql(sql: string, cfg: SourceConfig, args?: Record<string, unknown>): string {
  const kind = cfg.kind;
  if (kind !== "bq" && kind !== "mysql" && kind !== "clickhouse") return sql;
  const p = (cfg.params || {}) as Record<string, unknown>;
  let qualifier = kind === "bq" ? String(p.dataset || "").trim() : String(p.database || "").trim();
  if (!qualifier && args) {
    const cand = args.tableId || (Array.isArray(args.tables) ? args.tables[0] : "");
    const first = String(cand || "").replace(/[^A-Za-z0-9_.$]/g, "").split(",")[0].trim();
    const parts = first.split(".");
    if (kind === "bq" && parts.length >= 2) qualifier = parts[parts.length - 2].trim();
  }
  if (!qualifier) return sql;
  const q = String.fromCharCode(96);
  const dq = String.fromCharCode(34);
  const bs = String.fromCharCode(92);
  const quoted = (delim: string) => bs + delim + "[^" + delim + "]+" + bs + delim;
  const idSrc = "(?:" + quoted(q) + "|" + quoted(dq) + "|[A-Za-z_][A-Za-z0-9_$-]*)";
  const masked = maskLiteralsKeepLen(sql, { dialect: kind, doubleQuoteIsString: kind !== "clickhouse" });
  // 收集 CTE 名称（支持反引号/双引号包名与 name(col) 列清单），绝不把 CTE 引用改写成物理表
  const cteNames = new Set<string>();
  const nameAlt = "(?:" + quoted(q) + "|" + quoted(dq) + "|[A-Za-z_][A-Za-z0-9_$]*)";
  const wRe = new RegExp("(?:\\bWITH\\b(?:\\s+RECURSIVE)?|,)\\s*(" + nameAlt + ")\\s*(?:\\([^)]*\\)\\s*)?AS\\s*\\(", "gi");
  let cm: RegExpExecArray | null = null;
  // 在保留标识符引号内容、但遮蔽单引号字符串与注释的等长副本上收集 CTE 名（防注释/字符串里的 WITH x AS ( 误收）
  const cteScanText = maskLiteralsKeepLen(sql, { dialect: kind, doubleQuoteIsString: false });
  while ((cm = wRe.exec(cteScanText)) !== null) {
    const nm = String(cm[1] || "").split(q).join("").split(dq).join("").trim().toLowerCase();
    if (nm) cteNames.add(nm);
  }
  const stripQ = (s: string) => s.split(q).join("").split(dq).join("").trim();
  const qualifyBare = (rawIdent: string): string | null => {
    const bare = stripQ(rawIdent);
    if (!bare || bare.includes(".") || cteNames.has(bare.toLowerCase()) || bare.toLowerCase().startsWith("information_schema")) return null;
    return kind === "bq" ? q + qualifier + "." + bare + q : q + qualifier + q + "." + q + bare + q;
  };
  // 只处理 FROM / JOIN 后紧跟的单表标识符（不处理逗号分隔列表，杜绝把标量子查询后的 SELECT 列误改成表名）
  const re = new RegExp("\\b(FROM|JOIN)\\s+(" + idSrc + ")((?:\\s*\\.\\s*)" + idSrc + ")*", "gi");
  let out = "", cursor = 0, m: RegExpExecArray | null = null;
  while ((m = re.exec(masked)) !== null) {
    const full = sql.slice(m.index, m.index + m[0].length);
    const kw = m[1], seg = m[2], more = m[3];
    let replacement = full;
    const mEnd = m.index + m[0].length;
    const afterIsParen = new RegExp("^" + bs + "s*" + bs + "(").test(masked.slice(mEnd));
    if (!afterIsParen && !more) { const qual = qualifyBare(seg); if (qual) replacement = kw + " " + qual; }
    out += sql.slice(cursor, m.index) + replacement;
    cursor = mEnd;
    if (m[0].length === 0) re.lastIndex++;
  }
  return out + sql.slice(cursor);
}

export async function resolveCanonicalTableIds(adapter: ReturnType<typeof getAdapter>, cfg: SourceConfig, requested: string[]): Promise<{ canonical: string[]; errors: Map<string, string>; refTableIds: string[] }> {
  const errors = new Map<string, string>();
  const cleanReqs = requested.map((x) => String(x || "").trim()).filter(Boolean);
  let refs: Array<{ tableId: string }> = [];
  try { refs = await adapter.listTables(cfg); } catch { refs = []; }
  const stripQ = (s: string) => s.replace(/[`"]/g, "").trim();
  const canonical: string[] = [];
  const pushUnique = (id: string) => { if (!canonical.includes(id)) canonical.push(id); };
  for (const tid of cleanReqs) {
    const nt = stripQ(tid);
    if (!refs.length) { pushUnique(tid); continue; }
    const exact = refs.filter((r) => stripQ(r.tableId) === nt);
    if (exact.length) { pushUnique(exact[0].tableId); continue; }
    const suffix = refs.filter((r) => nt.endsWith("." + stripQ(r.tableId)) || stripQ(r.tableId).endsWith("." + nt));
    if (suffix.length === 1) { pushUnique(suffix[0].tableId); continue; }
    if (suffix.length > 1) {
      errors.set(tid, "表名「" + tid + "」匹配到多张表（" + suffix.slice(0, 8).map((r) => r.tableId).join("、") + "），请传入完整 tableId 消歧");
      continue;
    }
    const sampleList = refs.slice(0, 12).map((r) => r.tableId).join(", ");
    errors.set(tid, "在该数据源未找到表「" + tid + "」。源内可用 tableId 示例（共 " + refs.length + " 张）：" + sampleList + (refs.length > 12 ? " 等" : ""));
  }
  return { canonical, errors, refTableIds: refs.map((r) => r.tableId) };
}

async function execNativeReadOnlySql(cfg: SourceConfig, sql: string, limit: number): Promise<{ rows: Array<Record<string, unknown>>; scope: "full" }> {
  const clean = assertReadOnlySql(sql, cfg.kind);
  const wrapped = wrapSqlWithLimit(clean, limit, cfg.kind);
  if (cfg.kind === "sqlite") {
    return { rows: runSqliteReadOnlyQuery(cfg, wrapped, limit + 1).slice(0, limit), scope: "full" };
  }
  if (cfg.kind === "mysql") {
    const rows = await runMysqlReadOnlyQuery(cfg, wrapped, limit + 1);
    return { rows: rows.slice(0, limit), scope: "full" };
  }
  if (cfg.kind === "pg") {
    const csv = await runPsql(pgConnOf(cfg), wrapSqlWithLimit(clean, limit, cfg.kind), true, 30000);
    const parsed = parseCsv(csv);
    return { rows: parsed.slice(0, limit).map((r) => toLossless(r) as Record<string, unknown>), scope: "full" };
  }
  if (cfg.kind === "bq") {
    const rows = await runBqReadOnlyQuery(cfg, clean, limit);
    return { rows: rows.map((r) => toLossless(r) as Record<string, unknown>), scope: "full" };
  }
  if (cfg.kind === "clickhouse") {
    const rows = await runClickhouseReadOnlyQuery(cfg, clean, limit);
    return { rows: rows.map((r) => toLossless(r) as Record<string, unknown>), scope: "full" };
  }
  throw new Error("kind " + cfg.kind + " 不支持原生 SQL 下推");
}

export async function querySourceData(deps: { store: DataVoiceStore; tenant?: string }, args: Record<string, unknown>): Promise<UnifiedQueryResult> {
  const sourceId = String(args?.sourceId || "").trim();
  if (!sourceId) throw new DataVoiceError("bad-params", "sourceId 必填（取自 @ 引用标签的 sourceId 属性）");
  const cfg = await resolveSource(deps.store, sourceId);
  const adapter = getAdapter(cfg.kind);
  const limit = Math.min(500, clampLimit(args?.limit, 50, 500) || 50);

  // 统一收集需要执行的 SQL 列表（queries 数组优先于 sql）
  const sqlTasks: Array<{ label: string; sql: string }> = [];
  if (Array.isArray(args?.queries) && args.queries.length) {
    (args.queries as Array<Record<string, unknown>>).slice(0, 20).forEach((q, i) => {
      sqlTasks.push({ label: String((q && (q.name || q.title)) || ("查询" + (i + 1))), sql: String((q && q.sql) || "") });
    });
  } else if (args?.sql && String(args.sql).trim()) {
    sqlTasks.push({ label: "查询结果", sql: String(args.sql) });
  }

  // 模式 B：只拉样本/数据行（不传 sql/queries）
  if (!sqlTasks.length) {
    let targetIds: string[] = [];
    if (Array.isArray(args?.tables) && args.tables.length) targetIds = args.tables.map(String).map((s) => s.trim()).filter(Boolean);
    else if (args?.tableId && String(args.tableId).trim()) targetIds = [String(args.tableId).trim()];
    if (!targetIds.length) {
      const refs = await adapter.listTables(cfg);
      targetIds = refs.slice(0, 8).map((r) => r.tableId);
    }
    const resolvedIds = await resolveCanonicalTableIds(adapter, cfg, targetIds);
    const results: ResultSetItem[] = [];
    for (const rawTid of targetIds.slice(0, 10)) {
      if (resolvedIds.errors.has(rawTid)) {
        results.push({ label: rawTid, name: rawTid, table: rawTid, columns: [], rows: [], rowCount: 0, scope: "sample", error: resolvedIds.errors.get(rawTid)! });
        continue;
      }
      const cid = resolvedIds.canonical.find((c) => c === rawTid || c.endsWith("." + String(rawTid).replace(/[`"]/g, "").trim())) || rawTid;
      try {
        const rs = await adapter.sampleRows(cfg, cid, limit);
        const cleanRows = rs.map((r) => toLossless(r)) as Array<Record<string, unknown>>;
        const cols = Array.from(new Set(cleanRows.flatMap((r) => Object.keys(r)))).slice(0, 30);
        results.push({ label: rawTid, name: rawTid, table: cid, columns: cols, rows: cleanRows, rowCount: cleanRows.length, scope: cleanRows.length >= limit ? "sample" : "full", ...(cleanRows.length >= limit ? { scopeNote: "仅展示前 " + cleanRows.length + " 行（已达返回上限），如需统计全量请用只读 SQL 走原生下推或指定 maxRows" } : {}) });
      } catch (e) {
        results.push({ label: rawTid, name: rawTid, table: cid, columns: [], rows: [], rowCount: 0, scope: "sample", error: String((e as Error)?.message || e).slice(0, 200) });
      }
    }
    return toLossless({ sourceId: cfg.id, sourceName: cfg.name, kind: cfg.kind, results }) as UnifiedQueryResult;
  }

  // 原生 SQL 下推优先（sqlite / pg / mysql）：直接在全量源库只读会话执行，结果精确
  if (isNativeSqlKind(cfg.kind)) {
    const results: ResultSetItem[] = [];
    for (const t of sqlTasks) {
      try {
        const sqlToRun = qualifyBareTablesInSql(t.sql, cfg, args as Record<string, unknown>);
        const { rows } = await execNativeReadOnlySql(cfg, sqlToRun, limit);
        const cleanRows = rows.map((r) => toLossless(r)) as Array<Record<string, unknown>>;
        results.push({
          label: t.label, name: t.label, columns: cleanRows.length ? Object.keys(cleanRows[0]).slice(0, 30) : [], rows: cleanRows, rowCount: cleanRows.length, scope: "full",
          ...(cleanRows.length >= limit ? { scopeNote: "SQL 已在源库全量执行（scope=full，聚合结果为全表精确值）；明细行仅返回前 " + limit + " 行展示（如需更多明细可增大 limit）。" } : {}),
        });
      } catch (e) {
        results.push({ label: t.label, name: t.label, columns: [], rows: [], rowCount: 0, scope: "full", error: String((e as Error)?.message || e).slice(0, 240) });
      }
    }
    return toLossless({ sourceId: cfg.id, sourceName: cfg.name, kind: cfg.kind, results }) as UnifiedQueryResult;
  }

  // 非 SQL 源：载入隔离内存库执行（跨表 JOIN / GROUP BY 支持）
  const db = new DatabaseSync(":memory:");
  try {
    let targetIds: string[] = [];
    if (Array.isArray(args?.tables) && args.tables.length) targetIds = args.tables.map(String);
    else if (args?.tableId && String(args.tableId).trim()) targetIds = [String(args.tableId).trim()];
    let allRefs: Array<{ tableId: string }> | null = null;
    try { allRefs = await adapter.listTables(cfg); } catch { allRefs = null; }
    // 显式传了 tableId/tables 时，SQL/queries 里跨表引用的表也一并并集载入内存库（避免跨表 SQL 报假 no such table）
    const sqlCands: string[] = [];
    if (args?.sql) for (const t of extractSqlTableCandidates(String(args.sql), cfg.kind)) sqlCands.push(t);
    if (Array.isArray(args?.queries)) {
      for (const q of args.queries) {
        const sql = q && typeof q === "object" ? String((q as Record<string, unknown>).sql || "") : "";
        if (sql) for (const t of extractSqlTableCandidates(sql, cfg.kind)) sqlCands.push(t);
      }
    }
    if (!targetIds.length && allRefs) targetIds = allRefs.slice(0, 12).map((r) => r.tableId);
    for (const c of sqlCands) { if (!targetIds.includes(c)) targetIds.push(c); }
    targetIds = targetIds.slice(0, 30);
    const resolved = await resolveCanonicalTableIds(adapter, cfg, targetIds);
    // 安全：绝不回退使用未通过解析的原始 targetIds（防路径穿越或任意文件读取）；未匹配的表名已在 loadErrors 给出明确原因
    let canonicalTargets = Array.from(new Set(resolved.canonical));
    let truncatedTables = false;
    if (canonicalTargets.length > 20) { canonicalTargets = canonicalTargets.slice(0, 20); truncatedTables = true; }
    const maxScan = Math.max(200, Math.min(20000, Math.trunc(Number(args?.maxRows) || 2000)));
    const truncatedTableNames = new Set<string>();
    const used = new Set<string>();
    const loadErrors: string[] = [];
    if (truncatedTables) loadErrors.push("指定表数量超过单次上限，本次仅载入前 20 张表");
    for (const errMsg of resolved.errors.values()) loadErrors.push(errMsg);
    for (const tid of canonicalTargets) {
      try {
        const rs = await adapter.sampleRows(cfg, tid, maxScan);
        const cols = Array.from(new Set(rs.flatMap((r) => Object.keys(r || {})))).slice(0, 40);
        const shortName = tid.includes(".") ? tid.split(".").pop()! : tid;
        const pName = !used.has(shortName) ? shortName : (!used.has(tid) ? tid : "t_" + used.size);
        db.exec("CREATE TABLE " + quoteIdent(pName) + " (" + (cols.length ? cols.map((c) => quoteIdent(c)).join(", ") : "__empty TEXT") + ")");
        used.add(pName);
        if (rs.length >= maxScan) { truncatedTableNames.add(tid); truncatedTableNames.add(pName); truncatedTableNames.add(shortName); }
        if (cols.length) {
          const stmt = db.prepare("INSERT INTO " + quoteIdent(pName) + " VALUES (" + cols.map(() => "?").join(",") + ")");
          for (const r of rs) stmt.run(...cols.map((c) => toSqlValue(r[c])));
        }
        // 同时把完整 tableId 注册为视图（SQLite 支持双引号/反引号包裹带点的视图名），用户 SQL 写哪种都能命中
        if (tid !== pName && !used.has(tid)) {
          try { db.exec("CREATE VIEW " + quoteIdent(tid) + " AS SELECT * FROM " + quoteIdent(pName)); used.add(tid); } catch { }
        }
      } catch (e) {
        loadErrors.push("表 " + tid + " 载入样本失败: " + String((e as Error)?.message || e).slice(0, 120));
      }
    }
    const results: ResultSetItem[] = [];
    const loadedLabel = canonicalTargets.map((x) => x.split(".").pop()).join("、");
    const makeScopeHint = (errText: string) => (/no such table/i.test(errText) ? ("（本次内存库已载入表：" + loadedLabel + "；如需跨更多表查询请在 tables 参数中显式指定）") : "");
    for (const t of sqlTasks) {
      try {
        const clean = assertReadOnlySql(t.sql, "sqlite");
        const rawRows = db.prepare("SELECT * FROM (" + clean + ") LIMIT " + limit).all() as Array<Record<string, unknown>>;
        const cleanRows = rawRows.map((r) => toLossless(r)) as Array<Record<string, unknown>>;
        const hitTrunc = Array.from(truncatedTableNames).find((tn) => sqlReferencesTable(clean, tn));
        const isSample = Boolean(hitTrunc) || truncatedTables;
        results.push({
          label: t.label, name: t.label, columns: cleanRows.length ? Object.keys(cleanRows[0]).slice(0, 30) : [], rows: cleanRows, rowCount: cleanRows.length,
          scope: isSample ? "sample" : "full",
          ...(isSample ? { scopeNote: hitTrunc ? makeSampleScopeNote(hitTrunc, maxScan) : "本次载入表数量超过单次上限（仅部分表载入内存），统计并非全表精确结果。" } : {}),
        });
      } catch (e) {
        const baseMsg = String((e as Error)?.message || e).slice(0, 180);
        const extraHint = loadErrors.length ? "；载入表警告: " + loadErrors.slice(0, 3).join(" | ") : makeScopeHint(baseMsg);
        results.push({ label: t.label, name: t.label, columns: [], rows: [], rowCount: 0, scope: "sample", error: String((e as Error)?.message || e).slice(0, 180) + extraHint });
      }
    }
    return toLossless({ sourceId: cfg.id, sourceName: cfg.name, kind: cfg.kind, results }) as UnifiedQueryResult;
  } finally {
    try { db.close(); } catch { }
  }
}

export function makeQueryTool(deps: { store: DataVoiceStore; tenant: string }) {
  return {
    name: "datavoice_query",
    description: "按需读取 data-voice 数据源的真实数据行或执行只读 SQL 统计。优先用 queries: [{ name, sql }] 一次批量传 5~15 条只读 SQL 合并取数，减少工具往返轮次。返回对象含 results 数组，每项字段为 { name, label（与 name 同值）, table?, columns, rows, rowCount, scope, scopeNote?, error? }——PTC（run_code）模式下只 inspect 你要看的数据行即可（推荐 for (const r of q.results) r.error ? inspect(r.name, r.error) : inspect(r.name, r.rows)），无需也不要去 inspect rulesContext：PTC 返回对象不重复挂全量 rulesContext，本次涉及且当前会话尚未下发过的正式规则由插件通过官方 deferContext 自动附在 run_code 结果之后补齐给你（同表规则全会话只下发一次，已 @ 预读过的不重复），看到补充规则块直接遵守其中的暗号/话术、枚举口径与公式即可，无需再调 read_profile 重读。PTC 下建议把结果存到 globalThis.__dvData（按业务名存 q.results.find(x => x.name === '...')?.rows），跨步复用不串变量。非 PTC 直接调用时规则（rulesContext）附在工具结果文本上方，同样只需下发一次的规则请直接复用上下文已有规则。SQL 模式（sqlite/pg/mysql/bq/clickhouse）原生下推返回 scope=full 全量精确值；非 SQL 源（CSV/Excel/飞书等）内存计算未触发 maxRows 截断时同样返回 scope=full（可直接当全量精确值汇报），仅触发截断时返回 scope=sample 并附 scopeNote。严禁用 bash/read 去翻底层原始 CSV 文件数行数。",
    parameters: {
      type: "object",
      properties: {
        sourceId: { type: "string", description: "数据源 id（取自 @ 引用标签的 sourceId 属性）" },
        tableId: { type: "string", description: "可选：指定单张表拉取数据行或辅助 SQL 定位（支持完整 tableId 或唯一短表名，不传则拉该源多张表的行）" },
        tables: { type: "array", items: { type: "string" }, description: "可选：指定多张表的 tableId 列表" },
        sql: { type: "string", description: "可选：单条只读 SELECT/WITH SQL" },
        queries: {
          type: "array",
          items: { type: "object", properties: { name: { type: "string" }, sql: { type: "string" } }, required: ["sql"], additionalProperties: false },
          description: "可选：批量只读 SELECT 列表（最多 20 条），一次调用返回全部统计结果到 results 数组",
        },
        limit: { type: "number", description: "可选：每个结果集返回的最大行数，默认 50，最大 500" },
        maxRows: { type: "number", description: "可选：非 SQL 源在内存计算时每表载入的最大行数（默认 2000，最大 20000；表行数小于该值即全量载入并返回 scope=full）" },
      },
      required: ["sourceId"],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: "object",
        properties: {
          sourceId: { type: "string" }, sourceName: { type: "string" }, kind: { type: "string" },
          results: { type: "array", description: "结果数组，每项含 name / label（同值）、columns、rows、rowCount、scope、error" },
          rulesContext: { type: "string" },
          rulesTableIds: { type: "array", items: { type: "string" } },
        },
        required: ["sourceId", "sourceName", "kind", "results"],
      },
      render: (_args: unknown, value: unknown) => {
        const v = value as UnifiedQueryResult;
        const lines: string[] = ["数据源: " + v.sourceName + "（id=" + v.sourceId + "，类型=" + v.kind + "）"];
        const list = Array.isArray(v.results) ? v.results : [];
        lines.push("共 " + list.length + " 个结果块（结构：results[] 数组，每项含 name / label / columns / rows / rowCount / error）：");
        if (v.rulesContext) {
          lines.push("", v.rulesContext);
        }
        for (const item of list) {
          lines.push("");
          lines.push("### " + item.label + (item.error ? "（执行失败: " + item.error + "）" : "（返回 " + item.rowCount + " 行 · " + (item.scope === "full" ? "scope=full 全量精确结果" : "scope=sample 截断样本结果") + "）"));
          if (item.scopeNote && !item.error) lines.push("> " + item.scopeNote);
          if (!item.error) lines.push(renderMarkdownTable(item.rows || [], item.columns));
        }
        if (v.rulesContext) {
          lines.push("", "【作答前规则核对】上方已附本次涉及表的已批准正式规则与源级通用规则（优先级高于直觉）：① 凡规则约定暗号/固定话术（源级或表级），本次回答实际用到了哪张表的数据，对应暗号/话术就要逐一写进回复告知用户（不能只报源暗号）；② 若某个结果块返回 0 行或数值异常小，先对照上方枚举值与过滤口径检查本次 SQL 条件（上面已附规则，无需仅为拿规则再调 read_profile），修正后重查；③ 反问规则仅在其触发条件被严格满足（用户问题缺少关键统计口径导致无法唯一确定计算对象）时才先确认；若用户问题已明确给出指标、时间范围或分析维度，直接按默认口径给出结论并在末尾一行注明口径假设即可，不要抛问卷打断输出。");
        }
        return [{ type: "text" as const, text: lines.join("\n") }];
      },
    },
    async execute(args: any, execCtx?: any) {
      const safeArgs = (args || {}) as Record<string, unknown>;
      const r = await querySourceData({ store: deps.store, tenant: deps.tenant }, safeArgs);
      try {
        const hasParent = Boolean(execCtx && execCtx.parent);
        const canDefer = hasParent && typeof execCtx.deferContext === "function";
        const sessionId = sessionIdOfAgent(execCtx && execCtx.agent);
        if (canDefer) {
          // PTC 嵌套调用：模型只看 inspect 输出，看不到工具 render 文本。
          // ① 只走本地离线增量规则构建（零 adapter.listTables 远端网络开销、毫秒级完成）；
          // ② 用官方 exec.deferContext 把本次新增、尚未下发过的规则随外层 run_code 结果一起送达模型（不多跑一轮 LLM）；
          // ③ 不再往返回对象塞全量 r.rulesContext，避免模型 inspect(r) 时把已下发过的全量规则二次倒回上下文。
          const runRuleInject = async (guard: { isExpired: () => boolean } = { isExpired: () => false }) => {
            const cfg = await resolveSource(deps.store, String(safeArgs.sourceId || ""));
            const ledger = sessionId ? getSessionRuleLedger(sessionId) : new Set<string>();
            const missing = await buildOfflineMissingRules(deps.store, deps.tenant, cfg, safeArgs, ledger);
            // 超时后迟到的任务（僵尸临界区）直接放弃，不 deferContext 也不记账，确保后续查询自愈补发
            if (!missing.text || guard.isExpired()) return;
            await execCtx.deferContext(buildRuleDeferMessage(missing.text));
            if (guard.isExpired()) return;
            for (const k of (missing.addedKeys || [])) ledger.add(k);
            r.rulesTableIds = (missing.addedKeys || []).filter((k) => k.startsWith("tbl:")).map((k) => k.slice(k.indexOf(":", 4) + 1));
          };
          if (sessionId) await runWithSessionRuleLock(sessionId, runRuleInject);
          else await runRuleInject();
        } else if (!hasParent) {
          const cfg = await resolveSource(deps.store, String(safeArgs.sourceId || ""));
          const rc = await buildQueryRulesContext(deps.store, deps.tenant, cfg, safeArgs);
          if (rc.text) {
            r.rulesContext = rc.text;
            r.rulesTableIds = rc.tableIds;
            if (sessionId) {
              await runWithSessionRuleLock(sessionId, async () => {
                const ledger = getSessionRuleLedger(sessionId);
                if (rc.sourceIncluded) ledger.add(ruleKeySource(cfg.id));
                for (const tid of (rc.tableIds || [])) ledger.add(ruleKeyTable(cfg.id, tid));
              });
            }
          }
        }
      } catch { /* 规则附带失败绝不阻断已查到的数据结果 */ }
      return toLossless(r) as UnifiedQueryResult;
    },
  };
}
