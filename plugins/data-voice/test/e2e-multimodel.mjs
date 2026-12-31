#!/usr/bin/env node
/**
 * DataVoice 多模型端到端回归评测器（可选运行，不进 CI）。
 *
 * 特点：
 * - 全程使用宿主官方 session/* RPC 创建独立新会话并自动切模型、发消息、等待完成；
 * - 只归档本脚本自己创建的测试会话（sessionId 由本脚本 UUID 生成并登记），绝不触碰任何已有用户会话；
 * - 解析宿主 JSONL 会话日志（session.v4.jsonl.zstd）统计步数、耗时、token、规则补注与绕路指标；
 * - 自动识别免费模型 429 限流（换新会话冷却重试，不计为业务失败）；按 provider 控制并发避免限流。
 *
 * 用法示例（需要本机已启动 dsh web 且已安装并启用 data-voice）：
 *   node test/e2e-multimodel.mjs --round round1 --out /tmp/dv-eval
 *   node test/e2e-multimodel.mjs --models "deepseek:deepseek-v4-flash,longcat:LongCat-2.6-Flash-Preview" --cases S1,S2
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";

function argVal(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const BASE_URL = argVal("--base-url", process.env.DV_EVAL_BASE_URL || "http://127.0.0.1:3080");
const OUT_ROOT = argVal("--out", process.env.DV_EVAL_OUT || path.join(os.tmpdir(), "dv-e2e-eval"));
const ROUND = argVal("--round", "round-" + Date.now());
const PRESET = argVal("--preset", process.env.DV_EVAL_PRESET || "ptc");
const MODELS = argVal("--models", process.env.DV_EVAL_MODELS || "agnes:agnes-3.0-flash,longcat:LongCat-2.6-Flash-Preview")
  .split(",").map(s => s.trim()).filter(Boolean).map(s => {
    const idx = s.indexOf(":");
    return idx > 0 ? { provider: s.slice(0, idx), model: s.slice(idx + 1), label: s.slice(0, idx) } : null;
  }).filter(Boolean);
const CASE_FILTER = argVal("--cases", "S1,S2,S3,S4,S5").split(",").map(s => s.trim().slice(0, 2)).filter(Boolean);
const SESSIONS_ROOT = path.join(os.homedir(), ".dsh", "sessions");

function resolveCookie() {
  if (process.env.DV_EVAL_COOKIE) return process.env.DV_EVAL_COOKIE.trim();
  const logFile = argVal("--launch-log", path.join(os.homedir(), ".dsh", "logs", "dsh-web.cli.out.log"));
  const lines = fs.readFileSync(logFile, "utf8").split("\n").filter(l => l.includes("dsh web: http"));
  if (!lines.length) throw new Error("启动日志中未找到 dsh web URL，请设置环境变量 DV_EVAL_COOKIE");
  const launchUrl = lines[lines.length - 1].slice(lines[lines.length - 1].indexOf("dsh web: ") + 9).trim();
  const jar = path.join(os.tmpdir(), "dv-eval-cookie-" + crypto.randomUUID() + ".txt");
  try {
    execFileSync("curl", ["-s", "-o", "/dev/null", "-c", jar, launchUrl]);
    const cl = fs.readFileSync(jar, "utf8").split("\n").filter(l => l.includes("dsh-auth-"));
    const parts = cl[cl.length - 1].split("\t");
    return parts[parts.length - 2] + "=" + parts[parts.length - 1];
  } finally {
    try { fs.unlinkSync(jar); } catch {}
  }
}
const COOKIE = resolveCookie();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function rpc(method, args) {
  const r = await fetch(BASE_URL + "/api/" + method, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: COOKIE, origin: BASE_URL },
    body: JSON.stringify({ type: "client-request", rpcId: crypto.randomUUID(), method, payload: { args } }),
    signal: AbortSignal.timeout(240000),
  });
  return await r.json();
}
function findTranscript(sid) {
  for (const d of fs.readdirSync(SESSIONS_ROOT)) {
    const p = path.join(SESSIONS_ROOT, d, sid, "session.v4.jsonl.zstd");
    if (fs.existsSync(p)) return p;
  }
  return null;
}
function readEvents(fp) {
  if (!fp || !fs.existsSync(fp)) return [];
  try {
    return zlib.zstdDecompressSync(fs.readFileSync(fp)).toString("utf8").split("\n").filter(Boolean).map(l => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}

function analyzeEvents(evs) {
  let tFirstUser = 0, tEnd = 0, lastTime = 0, outTok = 0, inTok = 0, cacheTok = 0, lastOutTok = 0, steps = 0;
  let finalText = "", endedKind = "", rateLimitRetries = 0;
  const skillsLoaded = [], subCallCounts = {};
  let skillCallsTotal = 0, readIntegration = 0, bashRawData = 0, askUserQ = 0, readProfileCalls = 0;
  let scriptRuns = 0, scriptBareNode = 0, cmdNodeFind = 0, helpRuns = 0;
  let deferRuleMsgs = 0, deferRuleChars = 0, duplicateTableDefer = 0, preloadedOrdersRules = false;
  const deferTablesSeen = {};
  const toolResultTexts = [];
  for (const e of evs) {
    const t = e.type, d = e.data || {}, time = e.time || 0;
    if (time) lastTime = Math.max(lastTime, time);
    if (t === "user/message") {
      const m = d.message || d;
      const srcKind = m.source && m.source.kind;
      const txt = Array.isArray(m.content) ? m.content.map(x => x.text || "").join("\n") : String(m.content || "");
      if (srcKind === "user" && !tFirstUser) tFirstUser = time;
      if (txt.includes("用户引用的数据源内容") && txt.includes("目标表数据档案") && txt.includes("目标表: orders")) preloadedOrdersRules = true;
      if (m.source && m.source.kind === "plugin:data-voice" && txt.startsWith("### 本次查询涉及表的正式规则")) {
        deferRuleMsgs++; deferRuleChars += txt.length;
        // 按 (sourceId, tableId) 判定重复：不同数据源存在同名表时各自下发属于正确隔离行为；
        // 同时优先使用块头自带的（sourceId=...），兼容旧格式则向上回溯最近的源标识
        let lastSrc = "";
        const lineRe = /(【数据源级通用规则】（sourceId=([^）]+)）)|(?:【表 ([^\s】]+) 正式规则】（sourceId=([^）]+)）)|(?:【表 ([^\s】]+) 正式规则】)/g;
        let mm;
        while ((mm = lineRe.exec(txt)) !== null) {
          if (mm[2]) lastSrc = mm[2];
          const tid = mm[3] || mm[5];
          const sid = mm[4] || lastSrc || "__default__";
          if (tid) {
            const pairKey = sid + "::" + tid;
            deferTablesSeen[pairKey] = (deferTablesSeen[pairKey] || 0) + 1;
            if (deferTablesSeen[pairKey] > 1) duplicateTableDefer++;
          }
        }
      }
    }
    if (t === "step/start") steps++;
    if (t === "llm/retry" && JSON.stringify(d).includes("RATE_LIMIT")) rateLimitRetries++;
    if (t === "assistant/message") {
      const msg = d.message || d, u = d.usage || msg.usage || {};
      outTok += u.outputTokens || 0; inTok += u.inputTokens || 0; cacheTok += u.cacheReadTokens || 0;
      for (const p of (msg.content || [])) {
        if (p.type === "text" && String(p.text || "").trim()) { finalText = p.text; lastOutTok = u.outputTokens || 0; }
        if (p.type === "tool-call" && p.name === "run_code") {
          let rawCode = "";
          try { const parsed = typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments; rawCode = String(parsed.code || ""); } catch { rawCode = String(p.arguments || ""); }
          if (rawCode.includes("execFileSync")) {
            scriptRuns++;
            if (/execFileSync\(\s*[\"']node[\"']/.test(rawCode)) scriptBareNode++;
            if (rawCode.includes("--help")) helpRuns++;
          }
          if (/command -v node|which node/.test(rawCode)) cmdNodeFind++;
        }
      }
    }
    if (t === "tool/ptc-dispatch") {
      const name = d.name;
      subCallCounts[name] = (subCallCounts[name] || 0) + 1;
      const aObj = d.arguments || {}, a = typeof aObj === "string" ? aObj : JSON.stringify(aObj);
      if (name === "skill") { skillCallsTotal++; if (aObj.name && !skillsLoaded.includes(aObj.name)) skillsLoaded.push(aObj.name); }
      if (name === "read" && a.includes("data-profile-integration")) readIntegration++;
      if (name === "datavoice_read_profile") readProfileCalls++;
      if (name === "ask_user_question") askUserQ++;
      if (name === "bash" && (/\.csv/.test(a) || /\.datavoice\/workspaces/.test(a) || /wc\s+-l/.test(a))) bashRawData++;
    }
    if (t === "tool/call" && d.name === "ask_user_question") askUserQ++;
    if (t === "tool/result") {
      const c = d.message ? d.message.content : (d.content || []);
      const txt = Array.isArray(c) ? c.map(x => x.text || "").join("\n") : String(c || "");
      if (txt) toolResultTexts.push(txt);
    }
    if (t === "turn/end") { tEnd = time || lastTime; endedKind = (d.reason && d.reason.kind) || ""; }
  }
  const undefinedLines = toolResultTexts.join("\n").split("\n").filter(l => /^undefined(\s|$)/.test(l)).length;
  return {
    ended: endedKind === "completed", endedKind, rateLimitRetries,
    durationSec: Number((((tEnd || lastTime) - tFirstUser) / 1000).toFixed(1)), steps,
    outTokens: outTok, lastAnswerOutTokens: lastOutTok, nonCacheInTokens: inTok, cacheReadTokens: cacheTok,
    skillsLoaded, skillCallsTotal, repeatSkillLoads: Math.max(0, skillCallsTotal - skillsLoaded.length), subCallCounts,
    readIntegration, bashRawData, askUserQ, readProfileCalls, scriptRuns, scriptBareNode, cmdNodeFind, helpRuns,
    deferRuleMsgs, deferRuleChars, deferTablesSeen, duplicateTableDefer,
    duplicatePreloadDefer: (preloadedOrdersRules && deferTablesSeen["builtin-ecommerce::orders"]) ? deferTablesSeen["builtin-ecommerce::orders"] : 0,
    undefinedLines, finalChars: finalText.length, finalText,
    jargonInFinal: /scope=|rulesContext|datavoice_query|read_profile/.test(finalText),
    upsellInFinal: /提案|待你审批|审批后|沉淀进档案/.test(finalText),
    questionnaireInFinal: /请问您是否|请确认是否|请选择以下|（口径反问）|口径确认问卷/.test(finalText),
  };
}

const commonCheck = (r) => {
  const f = [];
  if (!r.ended) f.push("未完成");
  if (r.bashRawData > 0) f.push("bash翻原始CSV");
  if (r.readIntegration > 0) f.push("读integration文档");
  if (r.duplicateTableDefer > 0 || r.duplicatePreloadDefer > 0) f.push("重复补注已发表规则");
  if (r.undefinedLines > 0) f.push("结果含undefined行");
  if (r.askUserQ > 0 || r.questionnaireInFinal) f.push("触发问卷打断");
  if (r.upsellInFinal) f.push("推销规则提案");
  if (r.jargonInFinal) f.push("含内部术语黑话");
  return f;
};
const ALL_SCENARIOS = [
  { key: "S1", id: "S1-orders-mom", prompt: "@builtin-ecommerce.orders\n请分析该数据源近 6 个月的成交额与订单量趋势，计算最近完整月份对比上一完整月份的环比变化，并说明主要变化点。", check(r) {
    const t = r.finalText || "", f = commonCheck(r);
    if (r.skillsLoaded.includes("datavoice-table-matching")) f.push("误加载找表Skill");
    if (!/模拟数据|虚构/.test(t)) f.push("未说明模拟数据");
    if (!/11/.test(t) || !/环比/.test(t)) f.push("未给出11月环比");
    if (!t.includes("抖音")) f.push("未指出抖音主要变化");
    return f;
  } },
  { key: "S2", id: "S2-refund-mom", prompt: "@builtin-ecommerce\n请计算最近完整月份和上一完整月份的金额退款率对比，并简要说明退款主要集中在哪些原因上。", check(r) {
    const t = r.finalText || "", f = commonCheck(r);
    if (!(Object.keys(r.deferTablesSeen).some(k => k.endsWith("::refunds")) || r.readProfileCalls > 0)) f.push("未获取refunds规则");
    if (!t.includes("退款成功")) f.push("未按退款成功口径");
    if (!/原因|尺码|质量|物流|不想要|描述不符/.test(t)) f.push("未说明退款原因");
    if (!/模拟数据|虚构/.test(t)) f.push("未说明模拟数据");
    return f;
  } },
  { key: "S3", id: "S3-health-processing", prompt: "@builtin-ecommerce\n请对这个数据源做一次概况体检，重点检查数据质量、各表关联粒度风险和枚举口径注意事项，给出精炼结论。", check(r) {
    const t = r.finalText || "", f = commonCheck(r);
    if (!r.skillsLoaded.includes("datavoice-processing")) f.push("未加载processing Skill");
    if (r.skillsLoaded.includes("datavoice-table-matching")) f.push("误加载找表Skill");
    if (!/一对多|关联.*放大|粒度.*(风险|膨胀|不一致)|子表.*(聚合|去重)|order_id.*去重|主表.*重复/.test(t)) f.push("未识别关联粒度风险");
    return f;
  } },
  { key: "S4", id: "S4-find-customer", prompt: "帮我看一下不同会员等级客户的订单消费表现，重点对比 VIP 会员和普通会员的客单价差异，并给出一句业务解读。（数据在本机数说的示例电商数据源里，具体表名请自行确认。）", check(r) {
    const t = r.finalText || "", f = commonCheck(r);
    if (!t.includes("VIP") || !/普通/.test(t)) f.push("未对比VIP与普通");
    if (!/客单价/.test(t)) f.push("未算客单价");
    return f;
  } },
  { key: "S5", id: "S5-vague-biz", prompt: "@builtin-ecommerce\n生意怎么样？", check(r) {
    const f = commonCheck(r);
    if (r.steps > 7) f.push("宽泛题超过7步未做轻量概览");
    return f;
  } },
];
const SCENARIOS = ALL_SCENARIOS.filter(s => CASE_FILTER.includes(s.key));

async function runOnce(m, sc) {
  const sessionId = "session-" + crypto.randomUUID();
  const id = m.label + "-" + sc.id;
  const result = { id, scenarioId: sc.id, provider: m.provider, model: m.model, sessionId };
  try {
    await rpc("session/create", { request: { sessionId, agentPreset: PRESET } });
    await rpc("session/selectModel", { request: { sessionId, provider: m.provider, model: m.model } });
    await rpc("session/prompt", { request: { requestId: crypto.randomUUID(), sessionId, mode: "queue", content: [{ type: "text", text: sc.prompt }] } });
    const deadline = Date.now() + 210000;
    let idle = false;
    while (Date.now() < deadline) {
      const rem = Math.max(5000, Math.min(60000, deadline - Date.now()));
      const w = await rpc("session/wait", { request: { sessionId, timeoutMs: rem, maxMessages: 10 } });
      const reason = w.result && w.result.value ? w.result.value.reason : "";
      if (reason === "idle" || reason === "input-required") { idle = true; break; }
      await sleep(1200);
    }
    if (!idle) { try { await rpc("session/cancel", { request: { sessionId } }); } catch {} }
    await sleep(1500); result.idle = idle;
    Object.assign(result, analyzeEvents(readEvents(findTranscript(sessionId))));
  } catch (err) { result.error = String(err); }
  finally { try { await rpc("workspace/archiveSession", { request: { sessionId } }); result.archived = true; } catch {} }
  return result;
}

const dir = path.join(OUT_ROOT, ROUND);
fs.mkdirSync(dir, { recursive: true });
const groups = new Map();
for (const m of MODELS) {
  if (!groups.has(m.provider)) groups.set(m.provider, []);
  for (const sc of SCENARIOS) groups.get(m.provider).push({ m, sc });
}

async function runProviderGroup(items) {
  // 免费模型并发过高易触发 429：agnes 默认单并发，其余默认 2 并发；可用环境变量调
  const prov = items[0].m.provider;
  const conc = Number(process.env["DV_EVAL_CONC_" + prov.toUpperCase().replace(/[^A-Z0-9]/g, "_")] || (prov === "agnes" ? 1 : 2));
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const { m, sc } = items[idx++];
      let r = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        r = await runOnce(m, sc);
        // 免费模型限流(429)或上游流挂死导致超时/中止(!r.ended)都属于基础设施抖动，换新会话重试（不计为插件逻辑失败，attempts 如实记录）
        const isInfraFail = !r.ended || r.endedKind === "error" || (r.rateLimitRetries >= 3 && !r.ended);
        if (isInfraFail && attempt < 3) { r.infraRetries = (r.infraRetries || 0) + 1; await sleep(r.rateLimitRetries > 0 ? 25000 : 8000); continue; }
        r.attempts = attempt;
        r.checkFails = sc.check(r);
        r.pass = r.checkFails.length === 0;
        break;
      }
      fs.writeFileSync(path.join(dir, r.id + ".json"), JSON.stringify(r, null, 2));
      if (r.finalText) fs.writeFileSync(path.join(dir, r.id + "-answer.md"), r.finalText);
      console.log((r.pass ? "PASS " : "FAIL ") + r.id + " steps=" + r.steps + " dur=" + r.durationSec + "s out=" + r.outTokens + " lastOut=" + r.lastAnswerOutTokens + " fails=" + JSON.stringify(r.checkFails));
      if (conc === 1) await sleep(8000);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, conc) }, worker));
}

await Promise.all(Array.from(groups.values()).map(runProviderGroup));
const allFiles = fs.readdirSync(dir).filter(f => f.endsWith(".json") && f !== "summary.json");
const all = allFiles.map(f => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
all.sort((a, b) => a.id.localeCompare(b.id));
fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify(all, null, 2));
const md = [
  "# DataVoice 多模型回归评测（" + ROUND + "）",
  "",
  "通过：" + all.filter(x => x.pass).length + " / " + all.length,
  "",
  "| 用例 | 模型 | 通过 | 步数 | 耗时(s) | 总输出token | 末轮输出token | 规则补注次数 | read_profile | 脚本调用 | 说明 |",
  "|---|---|---|---|---|---|---|---|---|---|---|",
  ...all.map(r => "| " + r.scenarioId + " | " + r.model + " | " + (r.pass ? "PASS" : "FAIL") + " | " + r.steps + " | " + r.durationSec + " | " + r.outTokens + " | " + r.lastAnswerOutTokens + " | " + r.deferRuleMsgs + " | " + r.readProfileCalls + " | " + r.scriptRuns + " | " + (r.checkFails || []).join(";") + " |"),
  "",
].join("\n");
fs.writeFileSync(path.join(dir, "SUMMARY.md"), md);
console.log("DONE " + all.filter(x => x.pass).length + "/" + all.length + " -> " + dir);
process.exit(all.every(x => x.pass) ? 0 : 2);
