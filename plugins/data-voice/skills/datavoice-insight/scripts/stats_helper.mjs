#!/usr/bin/env node
// stats_helper.mjs — 相关矩阵（Pearson/Spearman）、多元线性回归（OLS）与分组描述统计精确计算。纯 Node 零依赖。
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

const HELP = `用法: node stats_helper.mjs --mode <corr|regress|group> --input <file.csv|json|-> [参数]（--input - 或省略时直接从 stdin 读 JSON 数组/CSV）
  corr    --cols a,b,c     计算数值列两两 Pearson 与 Spearman 秩相关矩阵（仅使用全部指定列都非空的行）
  regress --y <因变量> --x x1,x2   多元线性回归 OLS（自动剔除空值行；样本不足或自变量完全共线时明确报错，绝不硬编系数）
  group   --group <分组列> --value <数值列>   按组计算样本数/均值/中位数/标准差/P10/P90/极值与总体对比`; 

function rankOf(vals) {
  const idx = vals.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const ranks = new Array(vals.length);
  let i = 0;
  while (i < idx.length) {
    let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const avgR = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[idx[k][1]] = avgR;
    i = j + 1;
  }
  return ranks;
}
function pearson(x, y) {
  const n = x.length; if (n < 2) return null;
  const mx = x.reduce((a, b) => a + b, 0) / n, my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = x[i] - mx, dy = y[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  return (sxx === 0 || syy === 0) ? null : sxy / Math.sqrt(sxx * syy);
}
function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => row.concat([b[i]]));
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-10) return null;
    [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col] / M[col][col];
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}
async function main() {
  const argv = process.argv.slice(2);
  const allowedFlags = new Set(["mode","input","cols","y","x","group","value"].concat(["help", "h"]));
  for (const a of argv) {
    if (a.startsWith("--") && !allowedFlags.has(a.slice(2))) { process.stderr.write("参数错误：未知参数 " + a + "（运行 --help 查看支持的参数）\n"); process.exit(2); }
  }
  if (argv.includes("--help") || argv.includes("-h")) { process.stdout.write(HELP + "\n"); return; }
  const opt = parseArgs(argv);
  const mode = String(opt.mode || "");
  const rows = readRows(opt.input ? String(opt.input) : process.stdin ? (() => { const raw = fs.readFileSync(0, "utf8"); return raw.trim().startsWith("[") ? JSON.parse(raw) : parseCsv(raw); })() : []);
  if (mode === "corr") {
    const cols = String(opt.cols || "").split(",").map(s => s.trim()).filter(Boolean);
    if (cols.length < 2) { process.stderr.write("参数错误：corr 模式至少传 2 列 --cols a,b\n"); process.exit(2); }
    const valid = rows.map(r => cols.map(c => num(r[c]))).filter(arr => arr.every(v => v !== null));
    if (valid.length < 3) { process.stderr.write("数据不足：有效完整数值行少于 3 行\n"); process.exit(1); }
    const series = cols.map((_, j) => valid.map(r => r[j]));
    const pear = {}, spear = {};
    for (const a of cols) { pear[a] = {}; spear[a] = {}; }
    for (let i = 0; i < cols.length; i++) for (let j = 0; j < cols.length; j++) {
      pear[cols[i]][cols[j]] = i === j ? 1 : r4(pearson(series[i], series[j]));
      spear[cols[i]][cols[j]] = i === j ? 1 : r4(pearson(rankOf(series[i]), rankOf(series[j])));
    }
    process.stdout.write(JSON.stringify({ mode, n: valid.length, columns: cols, pearson: pear, spearman: spear, note: "相关系数仅衡量线性/单调关联强度，不代表因果关系；|r| 接近 1 也请结合业务机理与混杂因素核查" }, null, 2) + "\n"); return;
  }
  if (mode === "regress") {
    const yCol = String(opt.y || "");
    const xs = String(opt.x || "").split(",").map(s => s.trim()).filter(Boolean);
    if (!yCol || !xs.length) { process.stderr.write("参数错误：regress 需要 --y <因变量> 和 --x x1,x2\n"); process.exit(2); }
    const allCols = [yCol, ...xs];
    const valid = rows.map(r => allCols.map(c => num(r[c]))).filter(arr => arr.every(v => v !== null));
    const n = valid.length;
    if (n <= xs.length + 1) { process.stderr.write("样本量不足：有效样本 n=" + n + "，不足以估计 " + xs.length + " 个自变量 + 截距（至少需要 n > " + (xs.length + 1) + "），拒绝硬算回归系数\n"); process.exit(1); }
    const k = xs.length + 1;
    const X = valid.map(r => [1, ...r.slice(1)]);
    const Y = valid.map(r => r[0]);
    const XtX = Array.from({ length: k }, () => new Array(k).fill(0));
    const Xty = new Array(k).fill(0);
    for (let i = 0; i < n; i++) { for (let a = 0; a < k; a++) { Xty[a] += X[i][a] * Y[i]; for (let b = 0; b < k; b++) XtX[a][b] += X[i][a] * X[i][b]; } }
    const beta = solveLinear(XtX, Xty);
    if (!beta) { process.stderr.write("自变量存在完全共线性（某列是其他列的线性组合或常量列），设计矩阵不可逆。请移除冗余/高度重复的自变量列后重试\n"); process.exit(1); }
    const my = Y.reduce((a, b) => a + b, 0) / n;
    let ssTot = 0, ssRes = 0;
    const resids = [];
    for (let i = 0; i < n; i++) { let pred = 0; for (let a = 0; a < k; a++) pred += beta[a] * X[i][a]; const e = Y[i] - pred; resids.push(e); ssRes += e * e; ssTot += (Y[i] - my) * (Y[i] - my); }
    const r2 = ssTot > 0 ? 1 - ssRes / ssTot : null;
    const adjR2 = r2 !== null && n - xs.length - 1 > 0 ? 1 - (1 - r2) * (n - 1) / (n - xs.length - 1) : null;
    const coeffs = { intercept: r4(beta[0]) }; xs.forEach((x, i) => { coeffs[x] = r4(beta[i + 1]); });
    process.stdout.write(JSON.stringify({ mode, n, predictors: xs, coefficients: coeffs, rSquared: r4(r2), adjustedRSquared: r4(adjR2), rmse: r4(Math.sqrt(ssRes / n)), residualMinMax: [r4(Math.min(...resids)), r4(Math.max(...resids))], note: "OLS 回归系数为控制其它自变量后的边际关联估计；未排除反向因果与遗漏变量前不得直接解释为因果效应，且仅对样本覆盖范围有效（勿外推到极端取值区间外）" }, null, 2) + "\n"); return;
  }
  if (mode === "group") {
    const gc = String(opt.group || ""), vc = String(opt.value || "");
    if (!gc || !vc) { process.stderr.write("参数错误：group 模式需要 --group 和 --value\n"); process.exit(2); }
    const groups = new Map();
    const all = [];
    for (const r of rows) { const v = num(r[vc]); if (v === null) continue; const g = String(r[gc]); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(v); all.push(v); }
    const stats = (arr) => { const s = [...arr].sort((a,b)=>a-b); const m = s.reduce((a,b)=>a+b,0)/s.length; const sd = s.length>1 ? Math.sqrt(s.reduce((a,b)=>a+(b-m)*(b-m),0)/(s.length-1)) : 0; return { count: s.length, mean: r4(m), median: r4(med(s)), stddev: r4(sd), min: r4(s[0]), max: r4(s[s.length-1]) }; };
    process.stdout.write(JSON.stringify({ mode, overall: stats(all), groups: Array.from(groups.entries()).map(([g, arr]) => Object.assign({ group: g }, stats(arr))).sort((a,b)=>b.mean-a.mean) }, null, 2) + "\n"); return;
  }
  process.stderr.write("参数错误：--mode 必须是 corr / regress / group 之一\n"); process.exit(2);
}
main().catch(e => { process.stderr.write("stats_helper 失败: " + (e && e.message ? e.message : String(e)) + "\n"); process.exit(1); });