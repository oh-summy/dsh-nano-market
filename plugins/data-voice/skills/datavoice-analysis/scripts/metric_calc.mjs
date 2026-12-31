#!/usr/bin/env node
// metric_calc.mjs — 指标对比、加权比率、帕累托集中度与同期群留存的确定性计算（防口算误差与 AVG(比率) 误用）。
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

const HELP = `用法（输入 CSV/JSON 文件或 stdin）: node metric_calc.mjs --mode <compare|ratio|pareto|cohort> [参数]
  compare  --period <期间列> --value <指标列> [--group <分组列>] [--cur <本期值>]
           按时间先后取最后两个期间计算整体及分组变化额、变化率、对大盘变动的贡献率
  ratio    --num <分子列> --den <分母列> [--group <分组列>]
           计算严格加权利率 SUM(分子)/SUM(分母)（绝不 AVG(比率)）
  pareto   --value <数值列> [--label <名称列>]
           按数值降序输出每项占比与累计占比，及 Top 20%/Top 5 集中度
  cohort   --cohort <首购/首次队列期列> --period <活动期列> --users <当期活跃数列>
           输出队列留存率矩阵（分子为当期留存数、分母为该队列初始规模）`;
function readIn(p) {
  if (p && p !== "-") return readRows(p);
  const raw = fs.readFileSync(0, "utf8");
  const t = raw.trim();
  if (!t) return [];
  if (t.startsWith("[")) return JSON.parse(t);
  return t.split(/\r?\n/).filter(Boolean).map(l => l.trim().startsWith("{") ? JSON.parse(l) : null).filter(Boolean).length ? t.split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l)) : parseCsv(raw);
}
function compareMode(rows, opt) {
  const pCol = String(opt.period || ""), vCol = String(opt.value || ""), gCol = opt.group ? String(opt.group) : null;
  if (!pCol || !vCol) throw new Error("compare 模式必须提供 --period 和 --value");
  const periods = Array.from(new Set(rows.map(r => String(r[pCol])))).sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
  if (periods.length < 2) throw new Error("compare 模式至少需要两个不同的期间取值，当前只有 " + periods.length + " 个");
  let cur = periods[periods.length - 1], prev = periods[periods.length - 2];
  if (opt.cur !== undefined && opt.cur !== true && String(opt.cur).trim() !== "") {
    const target = String(opt.cur).trim();
    const idx = periods.indexOf(target);
    if (idx < 0) throw new Error("--cur 指定的本期值 '" + target + "' 不在数据期间中（可选: " + periods.join(", ") + "）");
    if (idx === 0) throw new Error("--cur 指定的本期值 '" + target + "' 为最早一期、无上一期可比（可选非首期间: " + periods.slice(1).join(", ") + "）");
    cur = periods[idx];
    prev = periods[idx - 1];
  }
  const agg = (g) => {
    let pSum = 0, cSum = 0;
    for (const r of rows) {
      if (g !== null && String(r[gCol]) !== g) continue;
      const p = String(r[pCol]);
      const v = num(r[vCol]) || 0;
      if (p === prev) pSum += v; else if (p === cur) cSum += v;
    }
    return { prev: pSum, cur: cSum };
  };
  const tot = agg(null);
  const totDelta = tot.cur - tot.prev;
  const groups = gCol ? Array.from(new Set(rows.map(r => String(r[gCol])))).map(g => { const a = agg(g); return { group: g, prev: a.prev, cur: a.cur, delta: r4(a.cur - a.prev) }; }) : [];
  const sumAbs = groups.reduce((s, x) => s + Math.abs(x.cur - x.prev), 0);
  const items = groups.map(x => {
    const d = x.cur - x.prev;
    return Object.assign({}, x, {
      changePct: x.prev !== 0 ? r4(d / x.prev) : null,
      contributionPct: totDelta !== 0 ? r4(d / totDelta) : (sumAbs > 0 ? r4(d / sumAbs) : null),
      shareOfCur: tot.cur !== 0 ? r4(x.cur / tot.cur) : null,
    });
  }).sort((a, b) => (a.delta || 0) - (b.delta || 0));
  return {
    previousPeriod: prev, currentPeriod: cur,
    total: { prev: r4(tot.prev), cur: r4(tot.cur), delta: r4(totDelta), changePct: tot.prev !== 0 ? r4(totDelta / tot.prev) : null },
    contributionNote: totDelta !== 0 ? "contributionPct = 该组变化额 / 大盘总变化额（负值表示拉低大盘的幅度）" : "大盘总变化额为 0，contributionPct 退化为各组变动占绝对变动总和的比重",
    groupsSortedByDragAsc: items,
  };
}
function ratioMode(rows, opt) {
  const nc = String(opt.num || ""), dc = String(opt.den || ""), gc = opt.group ? String(opt.group) : null;
  if (!nc || !dc) throw new Error("ratio 模式必须提供 --num 和 --den");
  const bucket = (filterG) => { let n = 0, d = 0, nCnt = 0, dCnt = 0, bad = 0; for (const r of rows) { if (filterG && String(r[gc]) !== filterG) continue; const nv = num(r[nc]), dv = num(r[dc]); if (nv === null || dv === null) { bad++; continue; } n += nv; d += dv; nCnt++; dCnt++; } return { sumNum: r4(n), sumDen: r4(d), weightedRatio: d !== 0 ? r4(n / d) : null, validRows: dCnt, skippedRows: bad, note: d === 0 ? "分母合计为 0，比率返回 null（不可当作 0 汇报）" : undefined }; };
  if (!gc) return Object.assign({ formula: "SUM(" + nc + ") / SUM(" + dc + ")" }, bucket(null));
  const groups = Array.from(new Set(rows.map(r => String(r[gc]))));
  return { formula: "SUM(" + nc + ") / SUM(" + dc + ")（严禁对各组比率直接取平均）", overall: Object.assign({ label: "全部组合计加权（非组比率均值）" }, bucket(null)), groups: groups.map(g => Object.assign({ group: g }, bucket(g))) };
}
function paretoMode(rows, opt) {
  const vc = String(opt.value || ""), lc = opt.label ? String(opt.label) : null;
  if (!vc) throw new Error("pareto 模式必须提供 --value");
  const items = rows.map((r, i) => ({ label: lc ? String(r[lc]) : ("row_" + (i + 1)), value: num(r[vc]) || 0 })).sort((a, b) => b.value - a.value);
  const tot = items.reduce((s, x) => s + x.value, 0);
  let acc = 0;
  const out = items.map(x => { acc += x.value; return { label: x.label, value: r4(x.value), share: tot !== 0 ? r4(x.value / tot) : 0, cumulativeShare: tot !== 0 ? r4(acc / tot) : 0 }; });
  const k80 = out.filter((x, idx) => idx === 0 || out[idx - 1].cumulativeShare < 0.8).length;
  const top5N = Math.max(1, Math.ceil(out.length * 0.2));
  return { total: r4(tot), itemCount: out.length, top5ItemsShare: out.length && tot ? r4(out.slice(0, Math.min(5, out.length)).reduce((s, x) => s + x.value, 0) / tot) : null, top20PercentItemsCount: top5N, top20PercentShare: out.length && tot ? r4(out.slice(0, top5N).reduce((s, x) => s + x.value, 0) / tot) : null, itemsNeededFor80Percent: tot > 0 ? k80 : null, items: out.slice(0, 200), truncated: out.length > 200 };
}
function cohortMode(rows, opt) {
  const cc = String(opt.cohort || ""), pc = String(opt.period || ""), uc = String(opt.users || "");
  if (!cc || !pc || !uc) throw new Error("cohort 模式必须提供 --cohort、--period、--users");
  const cohorts = Array.from(new Set(rows.map(r => String(r[cc])))).sort();
  const periods = Array.from(new Set(rows.map(r => String(r[pc])))).sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
  const matrix = cohorts.map(c => {
    const byP = new Map();
    for (const r of rows) if (String(r[cc]) === c) byP.set(String(r[pc]), (byP.get(String(r[pc])) || 0) + (num(r[uc]) || 0));
    const size = byP.get(c) !== undefined ? byP.get(c) : Math.max(0, ...Array.from(byP.values()));
    return { cohort: c, cohortSize: size, retentionByPeriod: periods.map(p => ({ period: p, users: byP.get(p) || 0, rate: size > 0 && byP.has(p) ? r4((byP.get(p) || 0) / size) : null })) };
  });
  return { periods, matrix, note: "rate 为相对该队列初始规模 cohortSize 的留存率；缺该期记录时 rate 为 null（代表尚未到达该期，非 0% 留存）" };
}
async function main() {
  const argv = process.argv.slice(2);
  const allowedFlags = new Set(["mode","input","period","value","group","cur","num","den","label","cohort","users"].concat(["help", "h"]));
  for (const a of argv) {
    if (a.startsWith("--") && !allowedFlags.has(a.slice(2))) { process.stderr.write("参数错误：未知参数 " + a + "（运行 --help 查看支持的参数）\n"); process.exit(2); }
  }
  if (argv.includes("--help") || argv.includes("-h")) { process.stdout.write(HELP + "\n"); return; }
  const opt = parseArgs(argv);
  const mode = String(opt.mode || "");
  const rows = readIn(opt.input ? String(opt.input) : undefined);
  let res;
  if (mode === "compare") res = compareMode(rows, opt);
  else if (mode === "ratio") res = ratioMode(rows, opt);
  else if (mode === "pareto") res = paretoMode(rows, opt);
  else if (mode === "cohort") res = cohortMode(rows, opt);
  else { process.stderr.write("参数错误：--mode 必须是 compare / ratio / pareto / cohort 之一。\n"); process.exit(2); }
  process.stdout.write(JSON.stringify(Object.assign({ mode }, res), null, 2) + "\n");
}
main().catch(e => { process.stderr.write("metric_calc 失败: " + (e && e.message ? e.message : String(e)) + "\n"); process.exit(1); });