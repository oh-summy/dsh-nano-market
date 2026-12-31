#!/usr/bin/env node
// profile_table.mjs — 输入 CSV/JSON/JSONL 表文件（或 stdin），输出确定性的表结构、缺失、重复与分布体检 JSON。
// 纯 Node 内置模块零依赖。用法见 --help。
import fs from "node:fs";

function parseCsv(text) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], field = "", inQ = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQ) {
      if (ch === "\"") { if (src[i + 1] === "\"") { field += "\""; i++; } else inQ = false; }
      else field += ch;
    } else if (ch === "\"" && field === "") { inQ = true; }
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (ch === "\r") { /* 忽略 CR */ }
    else field += ch;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter(r => r.some(c => String(c).trim() !== ""));
  if (!nonEmpty.length) return [];
  const headers = nonEmpty[0].map(h => String(h).trim());
  return nonEmpty.slice(1).map(r => {
    const o = {};
    headers.forEach((h, idx) => { o[h] = r[idx] !== undefined ? r[idx] : ""; });
    return o;
  });
}

function parseRows(text, fmt) {
  const t = String(text || "").trim();
  if (!t) return [];
  const isJson = fmt === "json" || (fmt !== "csv" && (t.startsWith("[") || t.split("\n")[0].trim().startsWith("{")));
  if (isJson) {
    if (t.startsWith("[")) {
      const arr = JSON.parse(t);
      if (!Array.isArray(arr)) throw new Error("JSON 输入必须是对象数组");
      return arr.map(x => (x && typeof x === "object" && !Array.isArray(x)) ? x : { value: x });
    }
    return t.split(/\r?\n/).filter(Boolean).map((line, i) => {
      try { return JSON.parse(line); } catch (e) { throw new Error("第 " + (i + 1) + " 行 JSON 解析失败: " + e.message); }
    });
  }
  return parseCsv(t);
}
function toNum(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v).trim().replace(/,/g, "");
  if (s === "" || s === "-" || s === "—") return null;
  if (!/^[-+]?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function isMissing(v) { return v === null || v === undefined || (typeof v === "string" && (v.trim() === "" || v.trim().toLowerCase() === "null" || v.trim().toLowerCase() === "nan")); }
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  if (lo === hi) return Number(sorted[lo].toFixed(4));
  const v = sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  return Number(v.toFixed(4));
}
function round(n) { return n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toFixed(4)); }

const HELP = `用法: node profile_table.mjs [--input <file.csv|.json|.jsonl>] [--key col1,col2] [--top N]
  --input     输入文件路径；省略或传 - 时从标准输入读取
  --key       可选业务主键列（逗号分隔多列），用于统计完全重复键的行数与比例
  --top       非纯数值列最多展示的 Top 高频取值个数（默认 8）
输出: stdout JSON（rowCount、每列类型/缺失率/唯一数/分位数/Top 取值、主键重复率与自动异常提示 warnings）。`; 

async function main() {
  const argv = process.argv.slice(2);
  const allowedFlags = new Set(["input","key","top","format"].concat(["help", "h"]));
  for (const a of argv) {
    if (a.startsWith("--") && !allowedFlags.has(a.slice(2))) { process.stderr.write("参数错误：未知参数 " + a + "（运行 --help 查看支持的参数）\n"); process.exit(2); }
  }
  if (argv.includes("--help") || argv.includes("-h")) { process.stdout.write(HELP + "\n"); return; }
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) { opt[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true; }
  }
  let raw;
  if (opt.input && opt.input !== "-") raw = fs.readFileSync(String(opt.input), "utf8");
  else raw = fs.readFileSync(0, "utf8");
  const fmt = opt.format === "csv" || opt.format === "json" ? opt.format : undefined;
  const rows = parseRows(raw, fmt);
  const colSet = new Map();
  for (const r of rows) for (const k of Object.keys(r || {})) if (!colSet.has(k)) colSet.set(k, true);
  const cols = Array.from(colSet.keys());
  const topN = Math.max(1, Math.min(50, Number(opt.top) || 8));
  const warnings = [];
  const outCols = cols.map((c) => {
    const vals = rows.map(r => r ? r[c] : undefined);
    const missingCount = vals.filter(isMissing).length;
    const nonMiss = vals.filter(v => !isMissing(v));
    const nums = nonMiss.map(toNum).filter(v => v !== null);
    const allNum = nonMiss.length > 0 && nums.length === nonMiss.length;
    const uniq = new Set(nonMiss.map(v => JSON.stringify(v)));
    const item = { name: c, missingCount, missingRate: rows.length ? round(missingCount / rows.length) : 0, uniqueCount: uniq.size };
    if (!nonMiss.length) item.type = "empty";
    else if (allNum) {
      item.type = "number";
      const s = [...nums].sort((a, b) => a - b);
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      item.numeric = { min: round(s[0]), p25: quantile(s, 0.25), p50: quantile(s, 0.5), p75: quantile(s, 0.75), p95: quantile(s, 0.95), max: round(s[s.length - 1]), mean: round(mean) };
      const med = quantile(s, 0.5), q1 = quantile(s, 0.25), q3 = quantile(s, 0.75), iqr = (q3 || 0) - (q1 || 0);
      if (iqr > 0 && (s[0] < q1 - 3 * iqr || s[s.length - 1] > q3 + 3 * iqr)) {
        warnings.push("数值列 " + c + " 存在远离四分位区间的极端值（min=" + round(s[0]) + ", P50=" + med + ", max=" + round(s[s.length - 1]) + "），请甄别是真实大单还是录入错误，勿盲目删除");
      }
    } else item.type = "string";
    const freq = new Map();
    for (const v of nonMiss) { const k = String(v); freq.set(k, (freq.get(k) || 0) + 1); }
    const sortedFreq = Array.from(freq.entries()).sort((a, b) => b[1] - a[1]);
    item.topValues = sortedFreq.slice(0, item.type === "number" ? Math.min(5, topN) : topN).map(([value, count]) => ({ value, count, rate: rows.length ? round(count / rows.length) : 0 }));
    if (rows.length >= 10 && missingCount / rows.length >= 0.2) warnings.push("列 " + c + " 缺失率达 " + (missingCount / rows.length * 100).toFixed(1) + "%，计算均值或过滤前请确认缺失的业务原因");
    if (rows.length >= 10 && nonMiss.length && sortedFreq[0] && sortedFreq[0][1] / nonMiss.length >= 0.98) warnings.push("列 " + c + " 取值高度单一（「" + sortedFreq[0][0] + "」占非空值 " + (sortedFreq[0][1] / nonMiss.length * 100).toFixed(1) + "%），作为分组维度区分度低");
    return item;
  });
  const result = { rowCount: rows.length, columnCount: cols.length, columns: outCols, warnings };
  if (opt.key) {
    const keys = String(opt.key).split(",").map(s => s.trim()).filter(Boolean);
    const seen = new Map();
    let dupRows = 0;
    for (const r of rows) {
      const k = keys.map(kk => String(r && r[kk] !== undefined ? r[kk] : "")).join("\u0001");
      const cnt = seen.get(k) || 0;
      if (cnt > 0) dupRows++;
      seen.set(k, cnt + 1);
    }
    result.keyColumns = keys;
    result.duplicateKeyRows = dupRows;
    result.duplicateKeyRate = rows.length ? round(dupRows / rows.length) : 0;
    if (dupRows > 0) warnings.unshift("按指定主键 [" + keys.join(",") + "] 发现 " + dupRows + " 行重复键（占 " + (dupRows / rows.length * 100).toFixed(1) + "%），统计前请确认是否需要按最新记录去重或一对多预聚合");
  }
  result.warnings = warnings;
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}
main().catch(e => { process.stderr.write("profile_table 失败: " + (e && e.message ? e.message : String(e)) + "\n"); process.exit(1); });