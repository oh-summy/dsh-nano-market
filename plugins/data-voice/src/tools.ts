// agent 工具：datavoice_query + 源/表/数据档案（渐进式概览、读档案、规则提案与审批）/刷新/增删。
// 工具描述按 dsh-doc tool-design 规范：bounded outputs、参数规则放参数上、描述行为不描述实现、
// 删除模型可从结果习得的约束（未注册源会直接从错误结果习得）。
// 数据档案规范：AI 只传参经 store 串行写盘；审批双通道（工具审批与侧边栏审批共用同一 store 方法）。
import { DataVoiceError, type SourceConfig, type TableRef } from './types.js';
import { SUGGESTED_RULE_KINDS, buildOverviewCatalog, ruleTargetDescription, type ProposalInput } from './profile.js';
import type { DataVoiceStore } from './store.js';
import { getAdapter } from './adapters/contract.js';
import { probeSource } from './probes.js';
import { makeQueryTool, resolveCanonicalTableIds } from './query-tool.js';
import { KIND_LABEL, sanitizeParamsForSnapshot } from './sql-util.js';
import { setPreview, sanitizePreviewRows } from './source-preview.js';

export interface DataVoiceToolsDeps {
  /** 档案读写（懒建档/刷新都经它落盘，写走全局串行链）。 */
  store: DataVoiceStore;
  /** 工作区租户（一期恒 default；目录层级保留，无切换）。 */
  tenant: string;
  /** 变更后刷新 client 可见索引快照（index.json，见 snapshot.ts）；缺省跳过。 */
  sync?: () => Promise<void>;
}

/** 宿主 ToolDefinition 的纯对象形态（connect-lark feishu_send_media 同型：无 defineTool 依赖）。 */
export interface DataVoiceToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: {
    schema: Record<string, unknown>;
    render: (args: unknown, value: unknown) => Array<{ type: 'text'; text: string }>;
  };
  execute: (args: any, exec: any) => Promise<unknown>;
}

const LIST_TABLES_LIMIT = 200; // bounded output：超大目录截断并显式标注

function accessText(kind: string): string {
  return 'adapter:' + kind + '（' + (KIND_LABEL[kind] || kind) + '，只读）';
}
async function findSource(store: DataVoiceStore, sourceId: string): Promise<SourceConfig> {
  const list = await store.listSources();
  const cfg = list.find((s) => s.id === sourceId);
  if (!cfg) throw new DataVoiceError('not-found', '数据源未注册: ' + sourceId + '（先登记，或用 datavoice_list_sources 看现有源）');
  return cfg;
}

async function fillPreviewCache(adapter: ReturnType<typeof getAdapter>, cfg: SourceConfig, tableId: string): Promise<void> {
  try {
    const rows = await adapter.sampleRows(cfg, tableId, 5);
    setPreview(cfg.id, tableId, sanitizePreviewRows(rows, 5));
  } catch { /* 样本预览失败不影响 schema 建档 */ }
}

/** 懒建档：无 schema 快照档案时探查 schema 写入（已有档案只读不重复打源）。 */
async function ensureProfile(store: DataVoiceStore, tenant: string, cfg: SourceConfig, tableId: string, displayName?: string) {
  const existing = await store.readProfile(tenant, cfg.id, tableId, cfg.kind);
  if (existing && existing.schemaSnapshot) return existing;
  const schema = await getAdapter(cfg.kind).describeSchema(cfg, tableId);
  await fillPreviewCache(getAdapter(cfg.kind), cfg, tableId);
  return store.upsertSchemaSnapshot(tenant, { sourceId: cfg.id, tableId, sourceKind: cfg.kind, schema, displayName, access: accessText(cfg.kind) });
}

function jsonText(_args: unknown, value: unknown): Array<{ type: 'text'; text: string }> {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

export function createDataVoiceTools(deps: DataVoiceToolsDeps): DataVoiceToolDef[] {
  const { store, tenant } = deps;

  // ① 列出已注册数据源（agent 与 @ 补全共用）
  const listSources: DataVoiceToolDef = {
    name: 'datavoice_list_sources',
    description: '列出 data-voice 已登记的全部数据源（id、kind、名称、visibility/owner 登记、连接参数与最近探查状态）。无参数。需要分析数据时先调用它拿到 sourceId，再用 datavoice_list_tables 看该源的表清单。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' }, kind: { type: 'string' }, name: { type: 'string' },
            visibility: { type: 'string' }, owner: { type: 'string' },
            params: { type: 'object' }, createdAt: { type: 'string' },
            lastProbe: { type: 'string' }, probeOk: { type: 'boolean' },
          },
        },
      },
      render: jsonText,
    },
    async execute() {
      const all = await store.listSources();
      // 绝不把密码/密钥明文交给模型上下文（快照脱敏规则同源）
      return all.map((s) => ({ ...s, params: sanitizeParamsForSnapshot(s.params as Record<string, unknown>) }));
    },
  };

  // ② 表清单 + 懒建档（无档案表自动写 schema 快照档案）
  const listTables: DataVoiceToolDef = {
    name: 'datavoice_list_tables',
    description: '列出数据源下的全部表（tableId + displayName）；无档案的表自动懒建档（登记 schema 快照），无需再单独建档。单次最多返回 200 张表，超出部分被截断。',
    parameters: {
      type: 'object',
      properties: {
        sourceId: { type: 'string', description: '数据源 id，取自 datavoice_list_sources（如 demo / 本地源 id）' },
      },
      required: ['sourceId'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            sourceId: { type: 'string' }, tableId: { type: 'string' },
            displayName: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      render: jsonText,
    },
    async execute(args: any) {
      const sourceId = String(args?.sourceId ?? '').trim();
      const cfg = await findSource(store, sourceId);
      const refs = await getAdapter(cfg.kind).listTables(cfg);
      const out: TableRef[] = [];
      const toLazy: TableRef[] = [];
      const existingProfiles = await store.listTableProfiles(tenant).catch(() => []);
      const hasSchemaSet = new Set(existingProfiles.filter((x) => String(x.profile.source_id) === cfg.id && x.profile.schemaSnapshot).map((x) => x.tableId));
      for (const ref of refs) {
        if (out.length >= LIST_TABLES_LIMIT) break;
        out.push(ref);
        if (toLazy.length < 20 && !hasSchemaSet.has(ref.tableId)) toLazy.push(ref);
      }
      // 4 张一批并发懒建档，控制远端并发与总耗时
      for (let i = 0; i < toLazy.length; i += 4) {
        await Promise.all(toLazy.slice(i, i + 4).map((ref) => ensureProfile(store, tenant, cfg, ref.tableId).catch(() => null)));
      }
      if (toLazy.length > 0) await deps.sync?.();
      return out;
    },
  };

  // ③ 读数据档案（表级或源级；结构化 JSON 返回，档案懒建档时不改已有规则）
  const readProfile: DataVoiceToolDef = {
    name: 'datavoice_read_profile',
    description: '读取一张表（或一个数据源）的完整数据档案 Data Profile（概述 overview + 全部已批准业务规则 rules + schema 快照）。用于选表对比、查完整列定义与示例 SQL；若只为查数，可直接用 datavoice_query——非 PTC 模式规则附在结果上方，PTC run_code 模式由插件自动通过 deferContext 补齐当前会话未下发过的规则并按表去重，无需为拿规则逐表预读本工具。字段路径约定：批量 tableIds 模式读返回的 tables[i]（规则 tables[i].rules，列定义 tables[i].columns 或 tables[i].schemaSnapshot.columns，两者同值；批量模式不返回顶层 profile）；单表 tableId 模式读 profile.rules 与 profile.schemaSnapshot.columns；源级模式读 profile.rules。',
    parameters: {
      type: 'object',
      properties: {
        sourceId: { type: 'string', description: '数据源 id' },
        tableId: { type: 'string', description: '表的 tableId（传它读单表数据档案；不传则读该源的源级数据档案）' },
        tableIds: { type: 'array', items: { type: 'string' }, description: '可选：一次批量读取同一数据源下多张候选表（建议 2~3 张，最多 5 张）的完整档案用于对比选择，优先于 tableId' },
      },
      required: ['sourceId'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { scope: { type: 'string' }, sourceId: { type: 'string' }, tableId: { type: 'string' }, profile: { type: 'object' }, tables: { type: 'array' }, message: { type: 'string' } },
        required: ['scope', 'sourceId', 'message'],
      },
      render: jsonText,
    },
    async execute(args: any) {
      const sourceId = String(args?.sourceId ?? '').trim();
      const cfg = await findSource(store, sourceId);
      // 规范化 tableId：模型传入唯一裸表名或带 dataset/库名前缀时，统一解析到源内规范 tableId，避免找不到已有档案而误建新目录
      const adapter = getAdapter(cfg.kind);
      const resolveTid = async (tid: string): Promise<string> => {
        try {
          const r = await resolveCanonicalTableIds(adapter, cfg, [tid]);
          return r.canonical[0] || tid;
        } catch { return tid; }
      };
      const tableId = args?.tableId ? await resolveTid(String(args.tableId).trim()) : undefined;
      const srcProf = await store.readProfile(tenant, sourceId, undefined, cfg.kind);
      const srcRules = srcProf ? srcProf.rules : [];
      const rawBatch = Array.isArray(args.tableIds) ? args.tableIds.map(String).filter(Boolean).slice(0, 5) : [];
      const batchIds = await Promise.all(rawBatch.map(resolveTid));
      if (batchIds.length > 0) {
        const items: Array<Record<string, unknown>> = [];
        for (const tid of batchIds) {
          const d = await ensureProfile(store, tenant, cfg, tid);
          items.push({
            tableId: tid,
            overview: d.overview,
            overview_status: d.overview_status,
            rules: d.rules,
            pendingCount: d.pending.length,
            columns: d.schemaSnapshot?.columns || [],
            schemaSnapshot: { columns: d.schemaSnapshot?.columns || [] },
          });
        }
        await deps.sync?.();
        return {
          scope: 'tables-batch', sourceId, tableId: '', tableIds: batchIds,
          source_overview: srcProf ? srcProf.overview : undefined,
          source_rules: srcRules,
          tables: items,
          message: '已一次读取 ' + items.length + ' 张候选表的完整规则（连同所属数据源档案的源级规则 source_rules）。字段路径：每张表档案在 tables[i]——规则读 tables[i].rules，列定义读 tables[i].columns（或同值的 tables[i].schemaSnapshot.columns），概述读 tables[i].overview；批量模式不返回顶层 profile 对象。请对比选出最匹配的 1~2 张表；未批准的 pending 不得当作正式规则执行。',
        };
      }
      if (tableId) {
        const doc = await ensureProfile(store, tenant, cfg, tableId);
        await deps.sync?.();
        const fullProfile = { ...doc, pending: doc.pending.map((p) => ({ ...p, status: '待审批未生效' })) };
        return {
          scope: 'table', sourceId, tableId,
          profile: { ...fullProfile, source_overview: srcProf ? srcProf.overview : undefined, source_rules: srcRules },
          message: '已读取表级数据档案（列定义在 profile.schemaSnapshot.columns；profile.rules 为本表正式规则，profile.source_rules 为所属数据源档案的源级通用规则，两者都必须在本次查询中遵守，包括其中的暗号/固定话术或反问规则；pending 为尚未批准的提案，仅供参考不可当作正式规则）',
        };
      }
      // 单表数据源：源档案与唯一表档案等价，读取源档案时自动附带唯一表档案，避免 AI 多调一轮 read_profile
      let onlyTableBlock: Record<string, unknown> = {};
      try {
        const allTps = await store.listTableProfiles(tenant);
        const mine = allTps.filter((x) => String(x.profile.source_id || '') === sourceId);
        if (mine.length === 1) {
          const tDoc = mine[0].profile;
          const effOv = (srcProf && srcProf.overview && srcProf.overview.summary && srcProf.overview_status === 'ready') ? srcProf.overview : tDoc.overview;
          onlyTableBlock = {
            single_table_profile: {
              tableId: mine[0].tableId,
              overview: effOv,
              rules: tDoc.rules,
              columns: tDoc.schemaSnapshot?.columns || undefined,
            },
            source_rules: srcRules,
          };
          return {
            scope: 'source', sourceId, tableId: '',
            profile: { ...(srcProf || {}), overview: effOv, rules: srcRules },
            ...onlyTableBlock,
            message: '本数据源当前仅收录 1 张表（' + mine[0].tableId + '），已把这张表的数据档案一并附上（single_table_profile）。查询该源时请同时遵守源级规则 profile.rules/source_rules 与表级规则 single_table_profile.rules，概述参考 single_table_profile.overview；无需再额外调用 read_profile 读取表档案。',
          };
        }
      } catch { /* 附带失败降级为仅返回源档案 */ }
      return {
        scope: 'source', sourceId, tableId: '',
        profile: srcProf || {},
        message: srcProf ? '已读取源级数据档案（库级定位与跨表规则；每张表的粒度与单表规则见各表自己的数据档案）' : '该数据源暂未建立源级数据档案（overview 可在侧边栏「数据源档案」页补全或提规则提案）',
      };
    },
  };

  // ③-b 实时概述清单（datavoice-table-matching 渐进式第 1 步：不维护独立索引文件，现场从各档案 overview 汇总）
  const profileOverviews: DataVoiceToolDef = {
    name: 'datavoice_profile_overviews',
    description: '获取所有数据源与数据表的实时「数据档案概述」清单（每张表仅含一句话介绍、什么时候用、什么时候不用与关键词，轻量，不含表级正式规则）。用于用户未指定表时渐进式找表选出 1~3 张候选表；候选表正式规则可用 datavoice_read_profile 批量读取，或直接在 datavoice_query 查数时随结果自动附带。数据实时读取，无缓存索引文件。',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '可选检索关键词（支持中文长词组）。不填则返回全部概述。' },
        sourceId: { type: 'string', description: '可选：指定某个数据源 id，只看该数据源档案及该源下的表概述（适合先看源再选表的两层渐进）' },
        limit: { type: 'number', description: '可选：关键词召回最多返回多少张最相关候选表（默认 12，范围 1~50，避免一次塞太多无关元数据）' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          generated_at: { type: 'string' }, guide: { type: 'string' }, sourceCount: { type: 'number' },
          sources: { type: 'array' }, totalMatchingTables: { type: 'number' }, tablesTruncated: { type: 'boolean' }, tables: { type: 'array' },
        },
        required: ['generated_at', 'guide', 'sourceCount', 'sources', 'totalMatchingTables', 'tablesTruncated', 'tables'],
      },
      render: jsonText,
    },
    async execute(args: any) {
      const keyword = args?.keyword ? String(args.keyword).trim() : undefined;
      const sources = await store.listSources();
      const srcNameById = new Map(sources.map((s) => [s.id, s.name]));
      const srcProfList = await store.listSourceProfiles(tenant);
      // 未建源级档案的源也纳入概览（用源注册名称做草稿），让 AI 能看到全部已接入源
      const mergedSources = sources.map((s) => {
        const hit = srcProfList.find((x) => x.sourceId === s.id);
        return {
          profile: hit ? hit.profile : { source_id: s.id, table_source: s.kind, overview_status: 'draft', overview: { summary: s.name, when_to_use: '（尚未编写源级概述）', keywords: [] } },
          sourceName: s.name,
        } as never;
      });
      const tableProfList = await store.listTableProfiles(tenant);
      const tables = tableProfList.map(({ tableId, profile }) => ({ tableId, profile, sourceName: srcNameById.get(profile.source_id) || profile.source_id }));
      return buildOverviewCatalog(mergedSources, tables, keyword, args?.sourceId ? String(args.sourceId) : undefined, args?.limit !== undefined ? Number(args.limit) : undefined);
    },
  };

  // 共享规则入参 properties（propose 与 review 复用，避免同一套参数描述写两遍）
  const rulePropProps: Record<string, unknown> = {
    sourceId: { type: 'string', description: '数据源 id' },
    tableId: { type: 'string', description: '表 tableId；处理数据源档案时不传' },
    kind: { type: 'string', description: '规则类型（可自由命名！推荐：' + SUGGESTED_RULE_KINDS.join('、') + '；也支持用户自定义类型名如「A 规则」「财务口径」，不填默认「业务规则」）' },
    bucket: { type: 'string', description: '兼容旧参数名：等同于 kind（若同时传以 kind 为准）' },
    target_id: { type: 'number', description: '仅 action=update_rule 时必填：要修改的已有规则编号' },
    rules_name: { type: 'string', description: '规则名称（≤60 字）' },
    content: { type: 'string', description: '规则正文说明（口径、条件或场景说明）' },
    origin: { type: 'string', enum: ['engineer', 'business'], description: '来源：engineer=数据工程师规范，business=业务使用经验' },
    sql: { type: 'string', description: '可选：典型 SQL 代码（示例 SQL 类型必填；其它类型也可附带参考 SQL，须为含条件的只读查询）' },
    cases: { type: 'array', description: '枚举对照（枚举场景类型必填；其它类型可附带）：[{ scene: "场景", values: ["枚举值1","枚举值2"] }]' },
    overview: { type: 'object', description: 'action=update_overview 或 save_overview 时使用：{ summary, when_to_use, when_not_to_use?, grain?, keywords? }' },
    rationale: { type: 'string', description: '写入理由（≥10 字），说明为什么这条属于值得长期沉淀的稳定规则' },
  };

  const extractProposalInput = (args: any): ProposalInput => ({
    action: args.action === 'update_rule' || args.action === 'update_overview' ? args.action : 'add_rule',
    ...((args.kind !== undefined || args.bucket !== undefined) ? { kind: String(args.kind !== undefined ? args.kind : args.bucket) } : {}),
    ...(args.target_id !== undefined ? { target_id: Number(args.target_id) } : {}),
    ...(args.rules_name !== undefined ? { rules_name: args.rules_name } : {}),
    ...(args.content !== undefined ? { content: args.content } : {}),
    ...(args.origin !== undefined ? { origin: args.origin } : {}),
    ...(args.sql !== undefined ? { sql: args.sql } : {}),
    ...(args.cases !== undefined ? { cases: args.cases } : {}),
    ...(args.overview !== undefined ? { overview: args.overview } : {}),
    rationale: args.rationale !== undefined ? String(args.rationale) : '',
  });

  // ③-c 提交规则/概述提案（经三分类校验写入 pending 待审批区，不直接改正式规则）
  const rulePropose: DataVoiceToolDef = {
    name: 'datavoice_rule_propose',
    description: '提交数据档案规则或概述提案到「待审批」区（默认不会直接写入正式规则）。必须先做三分类判断并用 category_check 申报（只有 must_write 才进待审批；not_allowed/not_now 会被拦截不写入），并填 rationale 说明理由。规则编号在审批通过那一刻才按顺序分配。',
    parameters: {
      type: 'object',
      properties: {
        ...rulePropProps,
        action: { type: 'string', enum: ['add_rule', 'update_rule', 'update_overview'], description: 'add_rule 新增规则（默认）/ update_rule 修改已有规则（配 target_id）/ update_overview 补充修改概述（配 overview）' },
        category_check: { type: 'string', enum: ['must_write', 'not_allowed', 'not_now'], description: '三分类写入判断：must_write=真正必须写；not_allowed=不能写（一次性/具体数值/敏感/猜测）；not_now=暂不需要现在写' },
      },
      required: ['sourceId', 'category_check', 'rationale'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { result: { type: 'string' }, pendingId: { type: 'string' }, target: { type: 'string' }, message: { type: 'string' } },
        required: ['result', 'pendingId', 'target', 'message'],
      },
      render: jsonText,
    },
    async execute(args: any) {
      const sourceId = String(args?.sourceId ?? '').trim();
      const tableId = args?.tableId ? String(args.tableId).trim() : undefined;
      const cfg = await findSource(store, sourceId);
      if (tableId) await ensureProfile(store, tenant, cfg, tableId);
      const input: ProposalInput = { ...extractProposalInput(args), category_check: String(args?.category_check || '') };
      const res = await store.proposeRule(tenant, { sourceId, ...(tableId ? { tableId } : {}), sourceKind: cfg.kind, displayName: cfg.name, input });
      await deps.sync?.();
      if (res.filtered || !res.proposal) {
        return { result: 'filtered', pendingId: '', target: '', message: res.filtered?.message || '未进入待审批队列' };
      }
      const p = res.proposal;
      return {
        result: 'pending',
        pendingId: p.pending_id,
        target: ruleTargetDescription(p),
        message: '已提交到「' + (tableId || sourceId) + '」数据档案的待审批区（未写入正式规则，未占用正式编号）。请在侧边栏「数据档案」页提醒用户审批；若用户在对话中已明确表示同意写入，可用 datavoice_rule_review（action="approve", pendingId="' + p.pending_id + '"）直接批准。',
      };
    },
  };

  // ③-d 规则审批与本人直接写入（与侧边栏 UI 走同一个 store 方法，逻辑完全统一）
  const ruleReview: DataVoiceToolDef = {
    name: 'datavoice_rule_review',
    description: '浏览或处理数据档案待审批提案、或在用户明确同意后直接写入规则/概述。action=list 列出待审批（可跨全部表）；approve 批准提案（后端在串行锁内现场分配正式编号）；reject 驳回；approve_direct 用于对话中用户已明确同意后立即写入；save_overview / delete_rule 用于直接维护概述或删除规则。',
    parameters: {
      type: 'object',
      properties: {
        ...rulePropProps,
        action: { type: 'string', enum: ['list', 'approve', 'approve_all', 'reject', 'approve_direct', 'save_overview', 'delete_rule'], description: 'list=列出待审批；approve=批准指定提案(需 pendingId)；approve_all=批准该档案全部待批提案(需 sourceId)；reject=驳回(需 pendingId)；approve_direct=用户已同意时直接写入；save_overview=保存概述；delete_rule=删除正式规则(需 rulesId)' },
        pendingId: { type: 'string', description: 'approve 或 reject 时的待审批提案 pendingId' },
        rulesId: { type: 'number', description: 'delete_rule 时要删除的正式规则 rules_id' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { result: { type: 'string' }, assignedRulesId: { type: 'number' }, items: { type: 'array' }, profile: { type: 'object' }, message: { type: 'string' } },
        required: ['result', 'assignedRulesId', 'items', 'profile', 'message'],
      },
      render: jsonText,
    },
    async execute(args: any) {
      const action = String(args?.action || 'list');
      const sourceId = args?.sourceId ? String(args.sourceId).trim() : '';
      const tableId = args?.tableId ? String(args.tableId).trim() : undefined;

      if (action === 'list') {
        const items: Array<Record<string, unknown>> = [];
        if (sourceId) {
          const prof = await store.readProfile(tenant, sourceId, tableId);
          for (const p of prof?.pending || []) items.push({ ...p, sourceId, ...(tableId ? { tableId } : {}), targetLabel: ruleTargetDescription(p), kind: String(p.kind || p.bucket || '业务规则') });
        } else {
          for (const { tableId: tid, profile } of await store.listTableProfiles(tenant)) {
            for (const p of profile.pending) items.push({ ...p, sourceId: profile.source_id, tableId: tid, targetLabel: ruleTargetDescription(p) });
          }
          for (const { sourceId: sid, profile } of await store.listSourceProfiles(tenant)) {
            for (const p of profile.pending) items.push({ ...p, sourceId: sid, targetLabel: ruleTargetDescription(p) });
          }
        }
        return { result: 'list', assignedRulesId: 0, items, profile: {}, message: '共 ' + items.length + ' 条待审批提案' };
      }

      if (!sourceId) throw new DataVoiceError('bad-rule', '该操作必须提供 sourceId');
      const cfg = await findSource(store, sourceId);
      if (tableId) await ensureProfile(store, tenant, cfg, tableId);

      if (action === 'approve_all') {
        const cur = await store.readProfile(tenant, sourceId, tableId);
        const ids = (cur?.pending || []).map((p) => p.pending_id);
        let lastAssigned = 0;
        for (const pid of ids) {
          const r = await store.approveRule(tenant, { sourceId, ...(tableId ? { tableId } : {}), sourceKind: cfg.kind, pendingId: pid });
          if (r.assignedRulesId) lastAssigned = r.assignedRulesId;
        }
        const next = await store.readProfile(tenant, sourceId, tableId);
        await deps.sync?.();
        return { result: 'approved_all', assignedRulesId: lastAssigned, items: [], profile: next || {}, message: '已一次性批准 ' + ids.length + ' 条待审批提案（正式规则编号已按顺序分配）' };
      }
      if (action === 'approve') {
        const pid = String(args?.pendingId || '').trim();
        if (!pid) throw new DataVoiceError('bad-rule', 'approve 必须提供 pendingId');
        const res = await store.approveRule(tenant, { sourceId, ...(tableId ? { tableId } : {}), sourceKind: cfg.kind, pendingId: pid });
        await deps.sync?.();
        return {
          result: 'approved', assignedRulesId: res.assignedRulesId || 0, items: [], profile: res.nextProfile,
          message: res.assignedRulesId ? '已批准并写入正式规则，分配编号 #' + res.assignedRulesId + '（类型「' + (res.applied.kind || '业务规则') + '」）' : '已批准并应用（概述已更新为已完善状态）',
        };
      }
      if (action === 'reject') {
        const pid = String(args?.pendingId || '').trim();
        if (!pid) throw new DataVoiceError('bad-rule', 'reject 必须提供 pendingId');
        const next = await store.rejectRule(tenant, sourceId, tableId, pid);
        await deps.sync?.();
        return { result: 'rejected', assignedRulesId: 0, items: [], profile: next, message: '已驳回提案 ' + pid + '（未占用任何正式编号）' };
      }
      if (action === 'approve_direct') {
        const d: ProposalInput = { ...extractProposalInput(args), action: (args.overview && !args.kind && !args.bucket ? 'update_overview' : (args.target_id ? 'update_rule' : 'add_rule')) as ProposalInput['action'] };
        if (!d.rationale) d.rationale = '用户在对话中明确确认写入数据档案';
        const res = await store.approveRule(tenant, { sourceId, ...(tableId ? { tableId } : {}), sourceKind: cfg.kind, direct: d });
        await deps.sync?.();
        return {
          result: 'approved', assignedRulesId: res.assignedRulesId || 0, items: [], profile: res.nextProfile,
          message: res.assignedRulesId ? '已按你的确认直接写入正式数据档案，编号 #' + res.assignedRulesId : '已按你的确认更新概述',
        };
      }
      if (action === 'save_overview') {
        if (!args.overview || typeof args.overview !== 'object') throw new DataVoiceError('bad-rule', 'save_overview 必须提供 overview 对象');
        const res = await store.approveRule(tenant, { sourceId, ...(tableId ? { tableId } : {}), sourceKind: cfg.kind, direct: { action: 'update_overview', overview: args.overview, rationale: '本人直接编辑保存概述' } });
        await deps.sync?.();
        return { result: 'saved', assignedRulesId: 0, items: [], profile: res.nextProfile, message: '数据档案概述已保存并标记为已完善（ready）' };
      }
      if (action === 'delete_rule') {
        const rulesId = Number(args?.rulesId);
        if (!Number.isInteger(rulesId) || rulesId <= 0) throw new DataVoiceError('bad-rule', 'delete_rule 必须提供合法的 rulesId');
        const next = await store.deleteRule(tenant, sourceId, tableId, '', rulesId);
        await deps.sync?.();
        return { result: 'deleted', assignedRulesId: 0, items: [], profile: next, message: '已删除规则 #' + rulesId + '（其余规则编号保持不变，后续新增从最大号继续递增）' };
      }
      throw new DataVoiceError('bad-rule', '不支持的 action: ' + action);
    },
  };

  // ④ 手动刷新 schema 快照（§15：源 schema 漂移本地零动作，快照仅上下文缓存；刷新 = 重新探查 + 记 freshness）
  const refreshSchema: DataVoiceToolDef = {
    name: 'datavoice_refresh_schema',
    description: '手动刷新一张表的 schema 快照：重新探查源侧列结构并更新档案的 schemaSnapshot 与 freshness（最后探查时间）；标签/规则保留不动。真实取数始终以源为准，快照只是上下文缓存——怀疑源表结构变化后再调用。',
    parameters: {
      type: 'object',
      properties: {
        sourceId: { type: 'string', description: '数据源 id，取自 datavoice_list_sources' },
        tableId: { type: 'string', description: '表的 tableId（datavoice_list_tables 返回值）' },
      },
      required: ['sourceId', 'tableId'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          sourceId: { type: 'string' }, tableId: { type: 'string' },
          probedAt: { type: 'string' }, columnCount: { type: 'number' }, freshness: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: jsonText,
    },
    async execute(args: any) {
      const sourceId = String(args?.sourceId ?? '').trim();
      const tableId = String(args?.tableId ?? '').trim();
      const cfg = await findSource(store, sourceId);
      await refreshTableProfile(store, tenant, cfg.id, tableId);
      const doc = await store.readProfile(tenant, cfg.id, tableId);
      await deps.sync?.(); // 快照更新改变了索引
      return { sourceId: cfg.id, tableId, probedAt: doc?.schemaSnapshot?.probedAt || '', columnCount: doc?.schemaSnapshot?.columns.length || 0, freshness: doc?.freshness || '' };
    },
  };

  // ⑤ 登记数据源：先执行测试连接探针，通过后才写入注册表（UI 向导与对话均可触发）
  const addSource: DataVoiceToolDef = {
    name: 'datavoice_add_source',
    description: '测试连接通过后添加并登记数据源到数说（连接失败不保存）：kind 支持 demo（内置示例）、local（本地文件/文件夹，params.rootPath 支持 CSV/TSV/JSON/JSONL/Excel xlsx,xls/Parquet）、sqlite（params.dbPath）、pg/mysql/clickhouse（params 填 host/port/user/password/database，pg 可选 password）、bq（BigQuery，可用统一 Google 凭据或 projectId/dataset）以及飞书 lark-base/lark-sheet、Google Sheets（gws-sheet，params.url 填链接）。登记后用 datavoice_list_tables 浏览表。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '源 id，字母数字点连字符，如 bq-sjsj 或 local-sales；登记后用于 @引用前缀' },
        kind: { type: 'string', enum: ['demo', 'local', 'sqlite', 'pg', 'mysql', 'clickhouse', 'bq', 'lark-base', 'lark-sheet', 'gws-sheet'], description: '数据源类型；mysql=MySQL/MariaDB，pg=PostgreSQL，clickhouse=ClickHouse，bq=BigQuery，lark-base=飞书多维表格，lark-sheet=飞书电子表格，gws-sheet=Google Sheets' },
        name: { type: 'string', description: '显示名，如 销售本地文件' },
        visibility: { type: 'string', enum: ['personal', 'shared'], description: 'personal=仅本人可见；shared=团队共享（登记权约束由配置层表达，工具不判定）' },
        owner: { type: 'string', description: '登记人署名；缺省填 current-user' },
        params: { type: 'object', description: '连接参数键值对：local→{rootPath}；sqlite→{dbPath}；pg/mysql/clickhouse→{host,port,user,database,password(可选)}；bq→{projectId,dataset?}；lark-base/lark-sheet/gws-sheet→{url}；demo→{}', properties: {}, additionalProperties: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' }, description: '业务标签（初始维度键：订单/客户/财务等，可自定义），写入源级默认，建档时带入' },
      },
      required: ['id', 'kind', 'name', 'visibility'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          id: { type: 'string' }, probeOk: { type: 'boolean' }, probeDetail: { type: 'string' }, visibility: { type: 'string' },
        },
        required: ['id', 'probeOk', 'visibility'],
        additionalProperties: false,
      },
      render: jsonText,
    },
    async execute(args: any) {
      const paramsRaw = (args?.params ?? {}) as Record<string, unknown>;
      const params: Record<string, string> = {};
      for (const [k, v] of Object.entries(paramsRaw)) params[k] = String(v);
      const probe = await probeSource({ id: String(args?.id ?? ''), kind: String(args?.kind ?? '') as SourceConfig['kind'], params } as SourceConfig);
      if (!probe.ok) throw new DataVoiceError('probe-failed', '测试连接未通过，未保存数据源：' + probe.detail);
      const cfg = await store.addSource({
        id: String(args?.id ?? '').trim(),
        kind: String(args?.kind ?? '') as any,
        name: String(args?.name ?? '').trim() || String(args?.id ?? ''),
        visibility: (args?.visibility === 'shared' ? 'shared' : 'personal') as any,
        owner: String(args?.owner ?? 'current-user').trim(),
        params,
        ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
      });
      await store.updateSources((cur) => cur.map((s) => (s.id === cfg.id ? { ...s, lastProbe: new Date().toISOString(), probeOk: true } : s)));
      await deps.sync?.();
      return { id: cfg.id, probeOk: true, probeDetail: probe.detail, visibility: cfg.visibility };
    },
  };

  // ⑥ 注销数据源（档案保留在盘上，防误删知识积累；重登记同 id 即复用）
  const removeSource: DataVoiceToolDef = {
    name: 'datavoice_remove_source',
    description: '注销一个 data-voice 数据源（从注册表移除；已生成的表档案保留在磁盘，重登记同 id 可复用）。删除前向用户确认。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要注销的数据源 id' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { id: { type: 'string' }, removed: { type: 'boolean' } },
        required: ['id', 'removed'],
        additionalProperties: false,
      },
      render: jsonText,
    },
    async execute(args: any) {
      const id = String(args?.id ?? '').trim();
      await store.removeSource(id);
      await deps.sync?.();
      return { id, removed: true };
    },
  };

  const queryTool = makeQueryTool(deps) as unknown as DataVoiceToolDef;
  return [queryTool, listSources, listTables, profileOverviews, readProfile, rulePropose, ruleReview, refreshSchema, addSource, removeSource];
}

function excludedSet(cfg: { params?: Record<string, string> }): Set<string> {
  const raw = cfg.params && cfg.params.excludedTables ? String(cfg.params.excludedTables).trim() : '';
  if (!raw) return new Set<string>();
  try { const j = JSON.parse(raw); return new Set(Array.isArray(j) ? j.map(String) : []); } catch { return new Set(raw.split(',').map((x) => x.trim()).filter(Boolean)); }
}

export async function probeSourceTables(store: DataVoiceStore, tenant: string, sourceId: string, sync?: () => Promise<void>): Promise<number> {
  const cfg = await findSource(store, sourceId);
  const excl = excludedSet(cfg);
  const refs = (await getAdapter(cfg.kind).listTables(cfg)).filter((r) => !excl.has(r.tableId));
  let done = 0;
  for (const ref of refs) {
    if (done >= LIST_TABLES_LIMIT) break;
    await ensureProfile(store, tenant, cfg, ref.tableId, ref.displayName);
    done++;
  }
  await sync?.();
  return done;
}

/** 刷新单表 schema 快照（标签/规则不动），供面板一键刷新与工具复用。 */
export async function refreshTableProfile(store: DataVoiceStore, tenant: string, sourceId: string, tableId: string, displayName?: string): Promise<void> {
  const cfg = await findSource(store, sourceId);
  const schema = await getAdapter(cfg.kind).describeSchema(cfg, tableId);
  await fillPreviewCache(getAdapter(cfg.kind), cfg, tableId);
  await store.upsertSchemaSnapshot(tenant, { sourceId: cfg.id, tableId, sourceKind: cfg.kind, schema, ...(displayName ? { displayName } : {}), access: accessText(cfg.kind) });
}

/** 刷新一个数据源的全部表：新表懒建档、已有表重探 schema（标签/规则保留）。 */
export async function refreshSourceTables(store: DataVoiceStore, tenant: string, sourceId: string, sync?: () => Promise<void>): Promise<number> {
  const cfg = await findSource(store, sourceId);
  const excl = excludedSet(cfg);
  const refs = (await getAdapter(cfg.kind).listTables(cfg)).filter((r) => !excl.has(r.tableId));
  let done = 0;
  for (const ref of refs) {
    if (done >= LIST_TABLES_LIMIT) break;
    const existing = await store.readProfile(tenant, cfg.id, ref.tableId).catch(() => null);
    if (!existing) await ensureProfile(store, tenant, cfg, ref.tableId, ref.displayName);
    else await refreshTableProfile(store, tenant, cfg.id, ref.tableId, ref.displayName).catch(() => undefined);
    done++;
  }
  await sync?.();
  return done;
}

/** 注册全部 10 个数说工具（查数、源/表清单、数据档案概述与读取、提案审批、刷新 schema、源登记/注销）到宿主工具注册表。 */
/**
 * 工具返回值的统一 lossless JSON 清洗：递归剔除值为 undefined 的属性（绝不保留 undefined 键），
 * NaN/Infinity 转 null、bigint 转 number、Date 转 ISO、循环引用安全跳过，保证宿主 PTC 桥接校验 100% 通过。
 */
export function cleanToolOutput(v: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (v === undefined || v === null) return v === undefined ? undefined : null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v !== 'object') return String(v);
  if (seen.has(v as object) || depth >= 18) return null;
  seen.add(v as object);
  let out: unknown;
  if (Array.isArray(v)) {
    out = v.map((x) => { const c = cleanToolOutput(x, depth + 1, seen); return c === undefined ? null : c; });
  } else {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const c = cleanToolOutput(val, depth + 1, seen);
      if (c !== undefined) o[k] = c;
    }
    out = o;
  }
  seen.delete(v as object);
  return out;
}

export function registerDataVoiceTools(
  ctx: { tools?: { register?: (def: unknown) => (() => void) | void }; logger?: { warn?: (m: string) => void } },
  deps: DataVoiceToolsDeps,
): () => void {
  const disposers: Array<() => void> = [];
  for (const rawDef of createDataVoiceTools(deps)) {
    const reg = ctx?.tools?.register;
    if (typeof reg !== 'function') continue;
    try {
      const origExecute = (rawDef.execute || (async () => ({}))) as (...a: any[]) => Promise<unknown>;
      const def: DataVoiceToolDef = {
        ...rawDef,
        execute: async (...a: any[]) => cleanToolOutput(await origExecute.apply(rawDef, a)),
      };
      const d = reg.call(ctx.tools, def);
      if (typeof d === 'function') disposers.push(d);
    } catch (error) {
      ctx?.logger?.warn?.('[data-voice] 工具注册失败 ' + rawDef.name + ': ' + (error as Error).message);
    }
  }
  return () => {
    for (const d of disposers) { try { d(); } catch { /* already gone */ } }
  };
}
