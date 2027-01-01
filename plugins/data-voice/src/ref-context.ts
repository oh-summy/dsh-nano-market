// 数据源引用的宿主端上下文自动展开（完全对齐 DSH 原生 @session 的 agent/pre-step 机制）。
// 用户在输入框 @ 数据源后，codec.serialize 只产生简洁的 <data_source .../> 标记；
// 本模块在 agent/pre-step 阶段由插件后端直接读好该源的表结构与真实数据样本，
// 紧跟用户消息注入一条只读上下文消息（role=user, source.kind=plugin:data-voice），
// 因此模型收到消息时数据已在眼前——常规「这是啥数据、分析一下」无需任何工具调用！
import type { SourceConfig } from "./types.js";
import type { DataVoiceStore } from "./store.js";
import { getAdapter } from "./adapters/contract.js";
import { KIND_LABEL, renderMarkdownTable } from "./sql-util.js";

export interface ParsedRef { sourceId: string; tableId?: string; label: string }

function attrOf(head: string, key: string): string {
  const m = head.match(new RegExp(key + '="([^"]*)"'));
  return m ? m[1].split("&quot;").join('"').split("&amp;").join("&").split("&lt;").join("<").split("&gt;").join(">") : "";
}

/** 提取文本中的 <data_source .../> 引用；cleanText 把标签替换为普通可读的 @名称（后续 step 不再重复展开，跟官方 session-reference 同理）。 */
export function extractDataSourceRefs(text: string): { cleanText: string; refs: ParsedRef[] } {
  const s = String(text || "");
  if (!s.includes("<data_source")) return { cleanText: s, refs: [] };
  const refs: ParsedRef[] = [];
  let out = "";
  let pos = 0;
  while (pos < s.length) {
    const idx = s.indexOf("<data_source ", pos);
    if (idx < 0) { out += s.slice(pos); break; }
    out += s.slice(pos, idx);
    const gt = s.indexOf(">", idx);
    if (gt < 0) { out += s.slice(idx); break; }
    let end = gt + 1;
    if (s[gt - 1] !== "/") {
      const ci = s.indexOf("</data_source>", gt);
      end = ci >= 0 ? ci + "</data_source>".length : gt + 1;
    }
    const head = s.slice(idx, gt + 1);
    const sid = attrOf(head, "sourceId") || (attrOf(head, "ref").replace(/^src:/, ""));
    const tid = attrOf(head, "tableId");
    const label = attrOf(head, "label") || sid;
    if (sid) {
      refs.push({ sourceId: sid, ...(tid ? { tableId: tid } : {}), label });
      out += "@" + label;
    } else {
      out += s.slice(idx, end);
    }
    pos = end;
  }
  return { cleanText: out, refs };
}

function targetSummary(cfg: SourceConfig): string {
  const p = (cfg.params || {}) as Record<string, string>;
  if (cfg.kind === "local") return "本地路径: " + String(p.rootPath || "");
  if (cfg.kind === "sqlite") return "SQLite 文件: " + String(p.dbPath || "");
  if (cfg.kind === "pg" || cfg.kind === "mysql" || cfg.kind === "clickhouse") return "服务器: " + String(p.host || "127.0.0.1") + ":" + String(p.port || "") + (p.database ? "/" + p.database : "");
  if (cfg.kind === "bq") return "GCP 项目: " + String(p.projectId || "") + (p.dataset ? "，数据集: " + p.dataset : "");
  if (p.url) return "在线链接: " + String(p.url);
  return "";
}

function renderProfileRulesText(p: import('./profile.js').DataProfile | null, label: string): string {
  if (!p) return '';
  const out: string[] = [];
  out.push('### ' + label);
  const ov = p.overview;
  if (ov) {
    out.push('- 概述：' + (ov.summary || '') + '；适用场景：' + (ov.when_to_use || '') + (ov.when_not_to_use ? ('；不适用：' + ov.when_not_to_use) : ''));
  }
  if (Array.isArray(p.rules) && p.rules.length) {
    for (const r of p.rules) {
      const casesSuffix = (Array.isArray(r.cases) && r.cases.length) ? ('；取值对照：' + r.cases.map((c: any) => String((c && c.scene) || '') + '=[' + (((c && c.values) || []) as string[]).join('/') + ']').join('；')) : '';
      out.push('- 规则 #' + r.rules_id + '【' + (r.kind || '业务规则') + '】' + r.rules_name + '：' + r.content + casesSuffix + (r.sql ? ('（参考 SQL：' + r.sql + '）') : ''));
    }
  } else {
    out.push('- （暂无已批准正式规则）');
  }
  return out.join('\n');
}

/** 由插件后端预读引用源的真实数据样本，生成紧跟用户消息之后的上下文文本（不含任何密码字段）。 */
export async function buildDataSourceContextText(store: DataVoiceStore, refs: ParsedRef[], tenant: string = "default"): Promise<string> {
  return (await buildDataSourceContextPayload(store, refs, tenant)).text;
}
async function buildDataSourceContextPayload(store: DataVoiceStore, refs: ParsedRef[], tenant: string): Promise<{ text: string; deliveredKeys: Set<string> }> {
  const all = await store.listSources();
  const uniq: ParsedRef[] = [];
  const seen = new Set<string>();
  for (const r of refs) {
    const k = r.sourceId + "::" + (r.tableId || "");
    if (seen.has(k) || uniq.length >= 3) continue;
    seen.add(k); uniq.push(r);
  }
  const blocks: string[] = [];
  const deliveredKeys = new Set<string>();
  for (const r of uniq) {
    const cfg = all.find((s) => s.id === r.sourceId) || all.find((s) => s.name === r.sourceId);
    if (!cfg) { blocks.push("## 数据源 " + r.sourceId + "：未在注册表中找到"); continue; }
    const adapter = getAdapter(cfg.kind);
    const lines: string[] = [];
    lines.push("## 数据源：" + cfg.name + "（sourceId=" + cfg.id + "）");
    lines.push("类型: " + (KIND_LABEL[cfg.kind] || cfg.kind) + "（kind=" + cfg.kind + "）" + (targetSummary(cfg) ? "；" + targetSummary(cfg) : ""));
    try {
      // 1) 优先注入「数据源档案」源级正式规则（对该源下所有表生效）
      const srcProf = await store.readProfile(tenant, cfg.id, undefined, cfg.kind).catch(() => null);
      const srcRuleText = renderProfileRulesText(srcProf, '所属数据源档案（源级通用规则，查该源任何表都必须遵守）');
      if (srcProf && srcProf.rules.length) { lines.push(srcRuleText); lines.push(''); deliveredKeys.add('src:' + cfg.id); }

      if (r.tableId) {
        // 2) 优先注入「表级数据档案」正式规则（暗号/话术/口径/公式/连表/反问规则等）
        const tProf = await store.readProfile(tenant, cfg.id, r.tableId, cfg.kind).catch(() => null);
        const tRuleText = renderProfileRulesText(tProf, '目标表数据档案（正式规则，优先级最高）');
        if (tProf && (tProf.rules.length || tProf.overview_status === 'ready')) {
          lines.push(tRuleText);
          lines.push('');
          if (tProf.rules.length > 0) deliveredKeys.add('tbl:' + cfg.id + ':' + r.tableId);
        }
        // 3) 附少量样本供格式参考（控制行数避免诱导 AI 跳规则直接心算）
        const rows = await adapter.sampleRows(cfg, r.tableId, 10);
        const cols = Array.from(new Set(rows.flatMap((x) => Object.keys(x || {}))));
        lines.push("目标表: " + r.tableId + "（列: " + cols.join(", ") + "）");
        lines.push("以下是插件预读的少量真实样本（最多 10 行，返回 " + rows.length + " 行，仅供理解字段格式）：");
        lines.push(renderMarkdownTable(rows.slice(0, 10)));
      } else {
        // 源级引用：列出源内各表概述，辅助选表
        const tProfs = await store.listTableProfiles(tenant).catch(() => []);
        const mine = tProfs.filter((x) => x.profile.source_id === cfg.id).map((x) => '- 表 ' + x.tableId + '：' + (x.profile.overview.summary || '') + '（适用：' + (x.profile.overview.when_to_use || '') + '）');
        const refsList = await adapter.listTables(cfg);
        lines.push("源内共 " + refsList.length + " 张表。");
        if (mine.length) lines.push("已知表概述：\n" + mine.slice(0, 20).join("\n"));
        const previewTables = refsList.slice(0, 3);
        for (const t of previewTables) {
          try {
            const rows = await adapter.sampleRows(cfg, t.tableId, 5);
            const cols = Array.from(new Set(rows.flatMap((x) => Object.keys(x || {}))));
            lines.push("### 表 " + t.tableId + "（列: " + cols.join(", ") + "；精简样本 " + rows.length + " 行）\n" + renderMarkdownTable(rows.slice(0, 5)));
          } catch { }
        }
        if (refsList.length > previewTables.length) lines.push("其余表名: " + refsList.slice(3, 40).map((t) => t.tableId).join(", "));
      }
    } catch (e) {
      lines.push("预读数据时遇到错误（可用 datavoice_query 查询）: " + String((e as Error).message).slice(0, 200));
    }
    lines.push("");
    if (r.tableId) {
      lines.push("【执行纪律】① 上方暗号/固定话术、计算公式、过滤条件与枚举口径是硬约束必须严格执行（涉及哪张表的数据就告知哪张表约定的暗号），无需再调 datavoice_read_profile 重读已注入规则。② 反问规则从严触发：仅当用户问题完全缺少关键统计对象、严格命中规则描述场景时才先确认；用户已给出明确指标/时间窗口/维度时直接按默认口径算完出结论，末尾用一行注明口径假设即可，严禁抛多道选择题问卷打断输出。③ 全量精确统计只走 datavoice_query（sourceId: \"" + cfg.id + "\"，支持一次传 queries: [{name, sql}] 批量合并多条 SQL 减少轮次；scope=full 即全量精确值，scope=sample 才是截断样本），严禁用 bash/read 翻底层原始 CSV 文件数行数。PTC 模式下插件会在你查询后自动补齐本次涉及且未下发过的表规则（看到补充块直接遵守，无需自己 inspect rulesContext）。results[] 每项字段为 name（等同 label）/columns/rows/rowCount/scope/error，直接 inspect（r.error ? inspect(r.name, r.error) : inspect(r.name, r.rows)，不要每次打印恒 undefined 的 r.error）。④ 【方法路由 · 优先加载方法论 Skill】无需加载「datavoice-table-matching」：体检/清洗排雷先加载「datavoice-processing」，指标/趋势/环比/漏斗留存加载「datavoice-analysis」，归因/活动效果加载「datavoice-insight」。加载 Skill 后直接用正文方法开算，无需额外 read data-profile-integration.md；差额/占比/环比优先用 Skill 脚本一次算准（支持 --input - 读 JSON stdin；路径前缀取 s.resourceBase.path，execFileSync 第一个参数必须写 process.execPath 而非裸 'node' 防沙箱 PATH 找不到），不在思考链里逐项手算。⑤ 报告面向业务用户用业务语言：结论先行、紧凑表格，不写 scope/rulesContext/工具名等内部黑话，也不主动向用户推销「是否沉淀规则提案」（用户明确要求时除外）。⑥ 宽泛开放问题控步数：用户只问「生意怎么样/帮我看看」时，要么一句话简短确认关注点，要么 3~5 步内做轻量快速概览（Skill 首次加载后用 globalThis.__dvSkillDir 存脚本目录不再重载，查询结果按业务名存 globalThis.__dvData 避免 r/r2/r3 串号，一次批量 SQL 拿核心趋势与结构即可，严禁十几步全表穷举）。");
    } else {
      lines.push("【执行纪律 · 渐进披露】① 上方已附「数据源档案」源级正式规则与各表概述，但不含各表的表级正式规则——不要把概述当成表级规则；暗号/固定话术/公式/枚举口径为硬约束（用了哪张表数据就告知哪张表暗号）。② 直接用 datavoice_query 查数即可：工具会自动识别 SQL/参数涉及的表并附上这些表的正式规则（直接工具调用附在结果上方；PTC run_code 模式下插件自动把当前会话尚未下发过的规则补齐注入到下一步上下文，且同表规则绝不重复下发——你只需 inspect 数据行，无需手动 inspect rulesContext，也不用为拿规则调 read_profile）。一次传 queries: [{name, sql}] 批量合并多条统计 SQL 减少往返（results[] 每项含 name/label、rows、rowCount、scope、error；scope=full 为全量精确值），严禁 bash 翻底层原始文件数行数。③ 反问规则仅在用户问题完全缺少关键统计对象、严格命中其场景时才先确认；问题已明确给出指标/时间窗/维度时按默认口径直接算完出结论，末尾一行注明口径即可，不抛口径问卷。④ 仅在需要完整列定义/连表细节时批量读 2~3 张 read_profile，绝不对全源逐表预读，也不需要加载 datavoice-table-matching。⑤ 【方法路由 · 第一步加载方法论 Skill】概况体检/数据质量/清洗去重/关联排雷直接加载「datavoice-processing」；指标分析/同比环比/趋势/结构/漏斗/留存加载「datavoice-analysis」；原因归因/活动效果/预测加载「datavoice-insight」——Skill 正文已含数说联动规则与脚本用法，加载后直接开算（无需额外 read data-profile-integration.md），差额占比优先用 Skill 脚本（--input - 吃 JSON stdin）算准别手算。⑥ 报告面向业务用户用业务语言，结论先行、紧凑呈现，不出现 scope/工具名等内部词汇，不主动推销规则提案。⑦ 宽泛开放问题（如「生意怎么样」）要么一句话确认关注点，要么 3~5 步内轻量概览核心趋势与结构（Skill 路径存 globalThis.__dvSkillDir 复用不重载、查询结果按业务名存 globalThis.__dvData 防变量串号），严禁十几步全表穷举。");
    }
    blocks.push(lines.join("\n"));
  }
  if (!blocks.length) return { text: "", deliveredKeys };
  const text = [
    "## 用户引用的数据源内容与数据档案快照（数说插件预读取，只读）",
    "",
    "以下是用户通过 @ 引用的数据源对应的【数据档案正式规则】与【真实样本】。注意：数据档案规则是用户本人审批沉淀的业务规范，必须优先遵守：",
    "",
    "<referenced-data-sources>",
    "",
    ...blocks,
    "",
    "</referenced-data-sources>",
  ].join("\n");
  return { text, deliveredKeys };
}

/** 官方 session-reference 同构的 pre-step 消息展开：替换原消息中的标签为 @名称，并紧跟附加上下文 user 消息（只处理 source.kind==='user'，不重复注入）。 */
export async function expandDataSourceInMessages(messages: any[], store: DataVoiceStore, tenant = "default", onExpanded?: (deliveredRuleKeys: Set<string>) => void): Promise<any[]> {
  if (!Array.isArray(messages) || !messages.length) return messages;
  const out: any[] = [];
  let changed = false;
  for (let mi = 0; mi < messages.length; mi++) {
    const m = messages[mi];
    if (!m || !m.source || m.source.kind !== "user" || !Array.isArray(m.content)) {
      out.push(m);
      continue;
    }
    // 幂等保护：向后扫描紧邻的几条消息（容忍宿主中间插入 system-reminder），只认本插件「预读快照」标题的专属消息；
    // 不认 deferContext 规则补注消息（同是 plugin:data-voice 但内容不同），避免误判或重复展开打远端 API。
    const textSoFar = m.content.filter((b: any) => b && b.type === "text" && typeof b.text === "string").map((b: any) => b.text).join("\n");
    let hasSnapshotAfter = false;
    for (let k = mi + 1; k < Math.min(messages.length, mi + 5); k++) {
      const nx = messages[k];
      if (!nx) break;
      const nxText = Array.isArray(nx.content) ? nx.content.map((b: any) => (b && b.text) || "").join("\n") : String(nx.content || "");
      if (nx.source && nx.source.kind === "plugin:data-voice" && nxText.includes("## 用户引用的数据源内容与数据档案快照")) { hasSnapshotAfter = true; break; }
      if (nx.source && nx.source.kind === "user") break;
    }
    if (!textSoFar.includes("<data_source") && hasSnapshotAfter) {
      out.push(m);
      continue;
    }
    let anyRef = false;
    const pendingRefs: ParsedRef[] = [];
    // 纯手打兜底：对文本里形如 @源ID.表名 / @源名.表名 的写法（用户没点联想胶囊直接打字），若精确匹配已注册源和已知表，也自动展开档案规则与样本
    const plainJoined = m.content.filter((b: any) => b && b.type === "text" && typeof b.text === "string").map((b: any) => b.text).join("\n");
    const plainRefs: ParsedRef[] = [];
    if (!plainJoined.includes("<data_source") && plainJoined.includes("@")) {
      try {
        const allSrc = await store.listSources();
        const _atRe = /@([A-Za-z0-9_\u4e00-\u9fa5-]{1,64})(?:\.([A-Za-z0-9_\u4e00-\u9fa5-]{1,128}))?/g;
        const srcTokens: RegExpExecArray[] = [];
        let _mt: RegExpExecArray | null = null;
        while ((_mt = _atRe.exec(plainJoined)) !== null) srcTokens.push(_mt);
        let knownTables: Array<{ sourceId: string; tableId: string }> | null = null;
        for (const mt of srcTokens) {
          const sTok = mt[1]; const tTok = mt[2];
          if (!sTok || sTok.toLowerCase() === "session" || sTok.toLowerCase() === "agent") continue;
          const hitSrc = allSrc.find((cfg) => String(cfg.id) === sTok || String(cfg.name) === sTok);
          if (!hitSrc) continue;
          if (!tTok) {
            plainRefs.push({ sourceId: hitSrc.id, label: hitSrc.name || hitSrc.id });
            continue;
          }
          if (!knownTables) {
            try {
              const tps = await store.listTableProfiles(tenant);
              knownTables = tps.map((x) => ({ sourceId: x.profile.source_id, tableId: x.tableId }));
            } catch { knownTables = []; }
          }
          const pTables: string[] = (() => { try { const raw = (hitSrc.params as Record<string, unknown> | undefined)?.tables; return Array.isArray(raw) ? raw.map(String) : (typeof raw === 'string' ? raw.split(',') : []).map(x => String(x).trim()).filter(Boolean); } catch { return []; } })();
          const isKnownTable = knownTables.some((x) => x.sourceId === hitSrc.id && x.tableId === tTok) || pTables.includes(tTok);
          if (isKnownTable) plainRefs.push({ sourceId: hitSrc.id, tableId: tTok, label: sTok + "." + tTok });
        }
      } catch { }
    }
    const newContent = m.content.map((blk: any) => {
      if (!blk || blk.type !== "text" || typeof blk.text !== "string") return blk;
      if (blk.text.includes("<data_source")) {
        const parsed = extractDataSourceRefs(blk.text);
        if (parsed.refs.length) {
          anyRef = true;
          for (const r of parsed.refs) pendingRefs.push(r);
          return { ...blk, text: parsed.cleanText };
        }
      }
      return blk;
    });
    if (!anyRef && plainRefs.length) {
      for (const r of plainRefs) pendingRefs.push(r);
      anyRef = true;
    }
    if (!anyRef) { out.push(m); continue; }
    changed = true;
    out.push({ ...m, content: newContent });
    const SNAP_HEADING = "## 用户引用的数据源内容与数据档案快照";
    const mkPluginMsg = (txt: string) => ({
      id: (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function" ? globalThis.crypto.randomUUID() : "dv-" + Date.now() + "-" + Math.random().toString(16).slice(2)),
      role: "user",
      source: { kind: "plugin:data-voice", form: "recall" },
      content: [{ type: "text", text: txt }],
    });
    try {
      let preTimer: ReturnType<typeof setTimeout> | undefined;
      const timeoutP = new Promise<{ text: string; deliveredKeys: Set<string>; timedOut: boolean }>((resolve) => {
        preTimer = setTimeout(() => resolve({ text: SNAP_HEADING + "\n\n（数据源预读超时，已跳过自动附加快照；可改用 datavoice_query 按需查询，表级规则会在查询后由插件自动补齐）", deliveredKeys: new Set<string>(), timedOut: true }), 8000);
        if (typeof preTimer.unref === "function") preTimer.unref();
      });
      const buildP = buildDataSourceContextPayload(store, pendingRefs, tenant).then((p) => ({ ...p, timedOut: false }));
      const won = await Promise.race([buildP, timeoutP]).finally(() => { if (preTimer) clearTimeout(preTimer); });
      const bodyText = won.text || (SNAP_HEADING + "\n\n（该引用暂无额外快照，可直接用 datavoice_query 查询；涉及表的正式规则会在查询后自动补齐）");
      out.push(mkPluginMsg(bodyText));
      if (!won.timedOut && won.text && typeof onExpanded === "function") {
        try { onExpanded(won.deliveredKeys); } catch { }
      }
    } catch (err) {
      out.push(mkPluginMsg(SNAP_HEADING + "\n\n预读快照生成异常，已跳过（不影响取数，可用 datavoice_query 直接查询，涉及表的正式规则会在查询后自动补齐）。"));
    }
  }
  return changed ? out : messages;
}
