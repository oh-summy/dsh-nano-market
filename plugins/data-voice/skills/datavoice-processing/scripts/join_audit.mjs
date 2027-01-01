#!/usr/bin/env node
// join_audit.mjs — 两张表按连接键关联前的膨胀/重复/孤儿键风险预检（不输出明细数据，只输出统计结论 JSON）。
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
    else if (ch === "\r") {}
    else field += ch;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter(r => r.some(c => String(c).trim() !== ""));
  if (!nonEmpty.length) return [];
  const headers = nonEmpty[0].map(h => String(h).trim());
  return nonEmpty.slice(1).map(r => { const o = {}; headers.forEach((h, idx) => { o[h] = r[idx] !== undefined ? r[idx] : ""; }); return o; });
}
function readRows(filePath) {
  const useStdin = !filePath || filePath === "-";
  const label = useStdin ? "stdin" : String(filePath);
  const text = useStdin ? fs.readFileSync(0, "utf8") : fs.readFileSync(filePath, "utf8");
  const t = text.trim();
  if (t.startsWith("[")) { const j = JSON.parse(t); if (!Array.isArray(j)) throw new Error(label + " JSON 必须是数组"); return j; }
  if ((!useStdin && label.endsWith(".jsonl")) || (t.startsWith("{") && !t.startsWith("{\n"))) {
    try { return t.split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l)); } catch { return parseCsv(text); }
  }
  return parseCsv(text);
}
function parseArgs(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) { opt[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true; }
  }
  return opt;
}
function num(v) { if (v === null || v === undefined || v === "") return null; const n = Number(String(v).replace(/,/g, "")); return Number.isFinite(n) ? n : null; }
function r4(x) { return x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toFixed(4)); }
function med(arr) { if (!arr.length) return null; const s = [...arr].sort((a,b)=>a-b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m-1]+s[m])/2; }

const HELP = `用法: node join_audit.mjs --left <左表.csv|json> --right <右表.csv|json> (--on key | --left-on k1 --right-on k2)
  --left / --right  左右表文件（支持 .csv / .json 数组 / .jsonl）
  --on              两侧共用的连接键列名（或用 --left-on 和 --right-on 分别指定）
输出: stdout JSON（行数、键唯一数、键重复率、左表孤儿数、右表孤儿数、INNER JOIN 后行数与最大膨胀倍数、风险建议）。`;
function audit(left, right, lk, rk) {
  const lMap = new Map(), rMap = new Map();
  for (const row of left) { const k = String(row && row[lk] !== undefined ? row[lk] : ""); lMap.set(k, (lMap.get(k) || 0) + 1); }
  for (const row of right) { const k = String(row && row[rk] !== undefined ? row[rk] : ""); rMap.set(k, (rMap.get(k) || 0) + 1); }
  let lDupKeys = 0, rDupKeys = 0, lDupExtraRows = 0, rDupExtraRows = 0;
  for (const c of lMap.values()) if (c > 1) { lDupKeys++; lDupExtraRows += c - 1; }
  for (const c of rMap.values()) if (c > 1) { rDupKeys++; rDupExtraRows += c - 1; }
  let leftMatchedRows = 0, innerRows = 0, maxMatchPerLeftKey = 0, matchedRightKeys = 0;
  for (const [k, lc] of lMap.entries()) {
    const rc = rMap.get(k) || 0;
    if (rc > 0) { leftMatchedRows += lc; matchedRightKeys++; innerRows += lc * rc; maxMatchPerLeftKey = Math.max(maxMatchPerLeftKey, rc); }
  }
  const leftUnmatchedRows = left.length - leftMatchedRows;
  let rightUnmatchedRows = 0;
  for (const [k, rc] of rMap.entries()) if (!lMap.has(k)) rightUnmatchedRows += rc;
  const fanout = left.length ? innerRows / left.length : 0;
  const advices = [];
  if (rDupKeys > 0) advices.push("右表连接键存在重复（" + rDupKeys + " 个键重复、多出 " + rDupExtraRows + " 行）：直接 JOIN 后 SUM 左表指标会被重复放大。请先对右表按键预聚合或去重（取最新一条）");
  if (lDupKeys > 0) advices.push("左表连接键本身重复（" + lDupKeys + " 个键重复）：若左表粒度不是该键（如一单多商品行），统计订单级指标请按主单 ID COUNT(DISTINCT) 或先在主表粒度聚合");
  if (leftUnmatchedRows > 0) advices.push("有 " + leftUnmatchedRows + " 行左表记录（" + r4(leftUnmatchedRows / (left.length || 1) * 100) + "%）在右表找不到匹配键：用 INNER JOIN 会丢失这部分分母，请确认是否应使用 LEFT JOIN 并单独统计未匹配组");
  const level = fanout > 1.5 ? "high" : (fanout > 1.001 || leftUnmatchedRows > 0 ? "medium" : "low");
  return {
    leftRows: left.length, rightRows: right.length,
    leftKey: lk, rightKey: rk,
    leftUniqueKeys: lMap.size, rightUniqueKeys: rMap.size,
    leftDuplicateKeys: lDupKeys, rightDuplicateKeys: rDupKeys,
    leftUnmatchedRows, rightUnmatchedRows,
    innerJoinRows: innerRows, fanoutRatio: r4(fanout), maxRightMatchesPerLeftRow: maxMatchPerLeftKey,
    fanoutRisk: level, advices,
  };
}
async function main() {
  const argv = process.argv.slice(2);
  const allowedFlags = new Set(["left","right","on","left-on","right-on"].concat(["help", "h"]));
  for (const a of argv) {
    if (a.startsWith("--") && !allowedFlags.has(a.slice(2))) { process.stderr.write("参数错误：未知参数 " + a + "（运行 --help 查看支持的参数）\n"); process.exit(2); }
  }
  if (argv.includes("--help") || argv.includes("-h")) { process.stdout.write(HELP + "\n"); return; }
  const opt = parseArgs(argv);
  const lk = String(opt["left-on"] || opt.on || "").trim();
  const rk = String(opt["right-on"] || opt.on || "").trim();
  if (!opt.left || !opt.right || !lk || !rk) { process.stderr.write("参数错误：必须提供 --left、--right 以及 --on（或 --left-on/--right-on）。用 --help 查看说明。\n"); process.exit(2); }
  const res = audit(readRows(String(opt.left)), readRows(String(opt.right)), lk, rk);
  process.stdout.write(JSON.stringify(res, null, 2) + "\n");
}
main().catch(e => { process.stderr.write("join_audit 失败: " + (e && e.message ? e.message : String(e)) + "\n"); process.exit(1); });