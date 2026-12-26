// 4 个 agent 工具（Plan 1 Task 5；名称与参数逐字——Plan 2/后续任务依赖，不可改名）。
// 工具描述按 dsh-doc tool-design 规范：bounded outputs、参数规则放参数上、描述行为不描述实现、
// 删除模型可从结果习得的约束（未注册源会直接从错误结果习得）。
// 一期红线：不做权限判定、不做租户切换（tenant 来自装配，恒 default）、不做审批。
import { DataVoiceError, type ProfileDoc, type SourceConfig, type TableRef } from './types.js';
import type { DataVoiceStore } from './store.js';
import { getAdapter } from './adapters/contract.js';
import { probeSource } from './probes.js';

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
  switch (kind) {
    case 'demo': return 'adapter:demo（内置示例 CSV）';
    case 'local': return 'adapter:local（本地文件/文件夹）';
    case 'sqlite': return 'adapter:sqlite（本地文件库，只读）';
    default: return 'adapter:' + kind;
  }
}

async function findSource(store: DataVoiceStore, sourceId: string): Promise<SourceConfig> {
  const list = await store.listSources();
  const cfg = list.find((s) => s.id === sourceId);
  if (!cfg) throw new DataVoiceError('not-found', '数据源未注册: ' + sourceId + '（先登记，或用 datavoice_list_sources 看现有源）');
  return cfg;
}

/** 懒建档（§13 验收 3）：无档案表 → describeSchema + writeProfile（schemaSnapshot + tags=[]）。 */
async function ensureProfile(store: DataVoiceStore, tenant: string, cfg: SourceConfig, tableId: string): Promise<ProfileDoc> {
  const existing = await store.readProfile(tenant, cfg.id, tableId);
  if (existing) return existing;
  const adapter = getAdapter(cfg.kind);
  const schema = await adapter.describeSchema(cfg, tableId);
  const now = new Date().toISOString();
  const doc: ProfileDoc = {
    source: cfg.id,
    table: tableId,
    updatedAt: now,
    schemaSnapshot: schema,
    tags: [],
    access: accessText(cfg.kind),
    freshness: now,
    rules: [],
  };
  await store.writeProfile(tenant, doc);
  return doc;
}

/** 档案全文渲染：YAML 头键值行 + 正文（「## 标签」小节）。 */
function renderProfileText(cfg: SourceConfig, tableId: string, doc: ProfileDoc, body: string): string {
  const lines: string[] = [];
  lines.push('# 表档案 ' + doc.source + '.' + doc.table);
  lines.push('source: ' + doc.source);
  lines.push('table: ' + doc.table);
  lines.push('access: ' + doc.access);
  lines.push('updatedAt: ' + doc.updatedAt);
  if (doc.freshness) lines.push('freshness: ' + doc.freshness + '（schema 最后探查时间；数据新鲜度以源为准）');
  lines.push('tags: ' + (doc.tags.length > 0 ? doc.tags.join(', ') : '（无）'));
  const snap = doc.schemaSnapshot;
  if (snap) {
    lines.push('schemaSnapshot:');
    for (const c of snap.columns) {
      lines.push('  - ' + c.name + ': ' + c.type + (c.nullable ? '（可空）' : '') + (c.sample !== undefined ? ' 示例="' + c.sample + '"' : ''));
    }
    lines.push('  探查时间: ' + snap.probedAt);
  }
  if (doc.rules.length > 0) {
    lines.push('rules:');
    for (const r of doc.rules) lines.push('  - ' + r.id + ' [' + r.kind + '] ' + r.subject + '（' + r.status + '）');
  } else {
    lines.push('rules: （无）');
  }
  lines.push('---');
  lines.push(body.trim() === '' ? '## 标签\n（暂无条目）' : body.trimEnd());
  return lines.join('\n');
}

function jsonText(_args: unknown, value: unknown): Array<{ type: 'text'; text: string }> {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}
function rawText(_args: unknown, value: unknown): Array<{ type: 'text'; text: string }> {
  return [{ type: 'text', text: String(value ?? '') }];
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
      return store.listSources();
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
      for (const ref of refs) {
        if (out.length >= LIST_TABLES_LIMIT) break;
        await ensureProfile(store, tenant, cfg, ref.tableId);
        out.push(ref);
      }
      await deps.sync?.(); // 懒建档改变了索引快照
      return out;
    },
  };

  // ③ 读档案全文（YAML 头键值行 + 正文）；无档案时懒建档
  const readProfile: DataVoiceToolDef = {
    name: 'datavoice_read_profile',
    description: '读一张表的数据档案全文：schema 快照（列名/类型/可空/示例）+ 标签 + 规则 + 正文小节；档案缺失时先自动建档再返回。分析 @ 源.表 引用前先取上下文用。',
    parameters: {
      type: 'object',
      properties: {
        sourceId: { type: 'string', description: '数据源 id，取自 datavoice_list_sources' },
        tableId: { type: 'string', description: '表的 tableId（datavoice_list_tables 返回值，不是 displayName）' },
      },
      required: ['sourceId', 'tableId'],
      additionalProperties: false,
    },
    output: { schema: { type: 'string' }, render: rawText },
    async execute(args: any) {
      const sourceId = String(args?.sourceId ?? '').trim();
      const tableId = String(args?.tableId ?? '').trim();
      const cfg = await findSource(store, sourceId);
      const doc = await ensureProfile(store, tenant, cfg, tableId);
      const file = await store.readProfileFile(tenant, cfg.id, tableId);
      await deps.sync?.(); // 懒建档改变了索引快照
      return renderProfileText(cfg, tableId, doc, file?.body ?? '');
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
      const schema = await getAdapter(cfg.kind).describeSchema(cfg, tableId);
      const now = new Date().toISOString();
      const existing = await store.readProfile(tenant, cfg.id, tableId);
      const doc: ProfileDoc = {
        source: cfg.id,
        table: tableId,
        updatedAt: now,
        schemaSnapshot: schema,
        tags: existing?.tags ?? [],
        access: existing?.access ?? accessText(cfg.kind),
        freshness: now,
        rules: existing?.rules ?? [],
      };
      await store.writeProfile(tenant, doc);
      await deps.sync?.(); // 快照更新改变了索引
      return { sourceId: cfg.id, tableId, probedAt: schema.probedAt, columnCount: schema.columns.length, freshness: now };
    },
  };

  // ⑤ 登记数据源（v1：注册走对话——UI 向导后补；visibility 仅登记不做判定，§16.1）
  const addSource: DataVoiceToolDef = {
    name: 'datavoice_add_source',
    description: '登记一个数据源到 data-voice：kind 决定适配器（demo=内置示例/local=本地文件或文件夹/sqlite=本地 SQLite 库）；登记后用 datavoice_list_tables 浏览表。local 源 params.rootPath 填文件夹或单文件路径（支持 CSV/TSV/JSON/JSONL）；sqlite 源 params.dbPath 填 .db/.sqlite 文件路径。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '源 id，字母数字点连字符，如 bq-sjsj 或 local-sales；登记后用于 @引用前缀' },
        kind: { type: 'string', enum: ['demo', 'local', 'sqlite'], description: '数据源类型；bq/lark-base/lark-sheet/gws-sheet 属二期' },
        name: { type: 'string', description: '显示名，如 销售本地文件' },
        visibility: { type: 'string', enum: ['personal', 'shared'], description: 'personal=仅本人可见；shared=团队共享（登记权约束由配置层表达，工具不判定）' },
        owner: { type: 'string', description: '登记人署名；缺省填 current-user' },
        params: { type: 'object', description: '连接参数键值对：local→{rootPath}；sqlite→{dbPath}；demo→{}', properties: {}, additionalProperties: { type: 'string' } },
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
      const probe = await probeSource({ id: String(args?.id ?? ''), kind: String(args?.kind ?? ''), params } as any);
      const cfg = await store.addSource({
        id: String(args?.id ?? '').trim(),
        kind: String(args?.kind ?? '') as any,
        name: String(args?.name ?? '').trim() || String(args?.id ?? ''),
        visibility: (args?.visibility === 'shared' ? 'shared' : 'personal') as any,
        owner: String(args?.owner ?? 'current-user').trim(),
        params,
      });
      await deps.sync?.();
      return { id: cfg.id, probeOk: probe.ok, probeDetail: probe.detail, visibility: cfg.visibility };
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

  return [listSources, listTables, readProfile, refreshSchema, addSource, removeSource];
}

/** 注册 4 工具到宿主工具注册表（ctx.tools）；返回 disposer（宿主 register 的 disposer 逐个转发）。 */
export function registerDataVoiceTools(
  ctx: { tools?: { register?: (def: unknown) => (() => void) | void }; logger?: { warn?: (m: string) => void } },
  deps: DataVoiceToolsDeps,
): () => void {
  const disposers: Array<() => void> = [];
  for (const def of createDataVoiceTools(deps)) {
    const reg = ctx?.tools?.register;
    if (typeof reg !== 'function') continue;
    try {
      const d = reg.call(ctx.tools, def);
      if (typeof d === 'function') disposers.push(d);
    } catch (error) {
      ctx?.logger?.warn?.('[data-voice] 工具注册失败 ' + def.name + ': ' + (error as Error).message);
    }
  }
  return () => {
    for (const d of disposers) { try { d(); } catch { /* already gone */ } }
  };
}
