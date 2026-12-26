// @oh-summy/data-voice — 共享数据模型（知识库 + 源注册表）。
// 签名是后续任务（Plan 1 Task 3/4/5）的契约：方法名、字段名逐字不可改。
// 一期范围红线（设计文档 §15）：不做权限判定（visibility 仅登记）、不做租户切换（tenantId 恒 default）、
// schema 快照只是上下文缓存（不做自动监听/刷新）。

export type Visibility = 'personal' | 'shared';
export type SourceKind = 'demo' | 'local' | 'sqlite' | 'bq' | 'lark-base' | 'lark-sheet' | 'gws-sheet';

/** 表标签（一期 = 登记值字符串；key=value 结构化形式后续版本，设计 §16.3）。 */
export type TableTag = string;

export interface SourceConfig {
  id: string;
  kind: SourceKind;
  name: string;
  visibility: Visibility;
  owner: string;
  /** local: rootPath; sqlite: dbPath; demo: '' */
  params: Record<string, string>;
  createdAt: string;
  lastProbe?: string;
  probeOk?: boolean;
}

export interface TableRef {
  sourceId: string;
  tableId: string;
  displayName: string;
  tags: string[];
}

/** 各库 schema 差异在此归一化（DataAdapter.describeSchema，设计 §6）。 */
export interface ColumnSchema {
  columns: { name: string; type: string; nullable: boolean; sample?: string }[];
  probedAt: string;
}

/** 表档案（profile.md 的 YAML 头；正文「## 标签」小节另计，§4.1）。 */
export interface ProfileDoc {
  source: string;
  table: string;
  updatedAt: string;
  /** 结构快照：可刷新、不人工维护；真实取数以源为准（§15）。 */
  schemaSnapshot?: ColumnSchema;
  tags: string[];
  /** 接入方式：适配器 + 凭据路径（记录「从哪取、怎么取」，不是同步链路）。 */
  access: string;
  /** schema 最后探查时间（数据新鲜度由源自身决定，本插件不承诺）。 */
  freshness?: string;
  rules: { id: string; kind: string; subject: string; status: string }[];
}

/** 领域错误：code 区分失败类型（dup-id / bad-id / bad-table / corrupt…），detail 是人类可读上下文。 */
export class DataVoiceError extends Error {
  readonly code: string;
  constructor(code: string, detail?: string) {
    super(detail ? code + ': ' + detail : code);
    this.name = 'DataVoiceError';
    this.code = code;
  }
}