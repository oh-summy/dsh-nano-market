import { createDraftProfile } from "./profile.js";
// client 可见的索引快照通道：宿主写 <dataDir>/index.json，面板经 workspaceFiles.read 按绝对路径（支持 ~ 展开）读取。
//   workspaceFiles.read 官方支持读取工作区外的宿主绝对路径，因此只在数据目录写一份快照——
//   绝不往用户各工作区目录写 .datavoice/index.json（避免污染 git status 及触发宿主「已编辑文件」卡片）。
// 纯派生数据：注册表与档案仍是唯一事实源；快照写失败不阻塞主流程（best effort）。
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import type { DataVoiceStore } from './store.js';
import type { SourceConfig } from './types.js';
import type { DbCandidate } from './db-discovery.js';
import type { LinkResolution } from './adapters/remote-links.js';
import type { FeishuSetupState } from './feishu-setup.js';
import { getPreview } from './source-preview.js';
import type { CandidatePreview } from './source-preview.js';
import type { CredentialSnapshot } from './credential-controller.js';
import type { DataProfile } from './profile.js';

export interface DataVoiceIndexEntry {
  sourceId: string; sourceName: string; kind: string;
  visibility: 'personal' | 'shared'; owner: string;
  tableId: string; displayName: string; tags: string[]; probedAt: string;
  /** 面板档案视图所需：schema 快照列（name/type/nullable/sample） */
  columns?: { name: string; type: string; nullable: boolean; sample?: string }[];
  /** 前 5 行样本预览（探 schema 时缓存写入，面板「数据预览」展示） */
  previewRows?: Array<Record<string, unknown>>;
  /** 表级数据档案（overview + rules + pending 等，供侧边栏数据档案视图直接展示） */
  profile?: DataProfile;
}

export interface SnapshotExtra {
  tagPresets?: string;
  sourceActionNotice?: { at: string; ok: boolean; message: string; action: string; nonce?: number; sourceId?: string } | null;
  starterCards?: string;
  starterCardsEnabled?: boolean;
  skillAutoSync?: boolean;
  skillStatus?: Record<string, unknown> | null;
  skillNotice?: { at: string; ok: boolean; message: string; nonce?: number; previewId?: string; skillName?: string } | null;
  skillMergePreviewMeta?: { previewId: string; skillName: string; at: string; files: Array<{ relPath: string; rationale: string }> } | null;
}

export interface DataVoiceIndexSnapshot {
  schema: 1; generatedAt: string;
  discoveredTables?: Record<string, { at: string; tables: Array<{ tableId: string; displayName: string }> }>;
  queryTemplate?: string;
  tagPresets?: string;
  sourceActionNotice?: { at: string; ok: boolean; message: string; action: string; nonce?: number; sourceId?: string } | null;
  workspaceDirBrowse?: { path: string; parent: string; dirs: Array<{ name: string; path: string }>; shortcuts: Array<{ label: string; path: string }> } | null;
  /** 最近一次数据档案 AI 解析/操作反馈（供前端提示成功或失败原因） */
  profileNotice?: { at: string; ok: boolean; message: string; sourceId?: string; tableId?: string };
  sources: Array<{
    id: string; name: string; kind: string; visibility: 'personal' | 'shared'; owner: string;
    /** 非敏感连接参数（路径等），面板展示用 */
    params: Record<string, string>;
    lastProbe?: string; probeOk?: boolean;
    createdAt?: string;
    /** 源级数据档案（可选） */
    profile?: DataProfile;
  }>;
  tables: DataVoiceIndexEntry[];
  /** 本地可接入数据库候选（SQLite 文件 + 运行中的 PG 库），面板「本地数据库」列表直选用 */
  dbCandidates?: DbCandidate[];
  /** 粘贴链接自动解析结果（标题/真实类型/表预览），面板回填显示名用 */
  linkResolution?: LinkResolution | null;
  /** 面板内飞书一站式引导状态（安装/授权/新建表进度） */
  feishuSetup?: FeishuSetupState | null;
  /** 各源最近一次探表失败原因（面板展示真实原因与解决入口，不静默显示 0 张表） */
  probeErrors?: Record<string, { message: string; code?: string; at: string }>;
  /** 各源最近一次测试连接与依赖检查结果（含 prereqs） */
  probeChecks?: Record<string, unknown>;
  /** 添加数据源时底部「预览」的结果（未落库的真实表与样本） */
  candidatePreview?: CandidatePreview | null;
  /** 凭据与授权设置快照（只含脱敏元信息与状态，绝不含 secret 原文） */
  credentials?: CredentialSnapshot | null;
}

async function readAllProfiles(store: DataVoiceStore, tenant: string, sources: SourceConfig[]): Promise<DataVoiceIndexEntry[]> {
  const out: DataVoiceIndexEntry[] = [];
  const cfgById = new Map(sources.map((s) => [s.id, s]));
  const profs = await store.listTableProfiles(tenant).catch(() => []);
  for (const { tableId, profile } of profs) {
    const cfg = cfgById.get(profile.source_id);
    if (!cfg) continue; // 已删除源的孤儿档案不进索引
    const pv = getPreview(cfg.id, tableId);
    out.push({
      sourceId: cfg.id, sourceName: cfg.name, kind: cfg.kind,
      visibility: cfg.visibility, owner: cfg.owner,
      tableId, displayName: profile.displayName || tableId,
      tags: profile.tags, probedAt: profile.schemaSnapshot?.probedAt || profile.freshness || profile.updatedAt,
      ...(profile.schemaSnapshot?.columns ? { columns: profile.schemaSnapshot.columns } : {}),
      ...(pv && pv.length ? { previewRows: pv } : {}),
      profile: compactProfileForSnapshot(profile),
    });
  }
  return out;
}

/** 快照中的 profile 去掉与表条目顶层 columns 重复的 schemaSnapshot，避免冗余嵌套膨胀。 */
function compactProfileForSnapshot(p: DataProfile): Omit<DataProfile, 'schemaSnapshot'> {
  const { schemaSnapshot: _omit, ...rest } = p;
  return rest;
}

import { sanitizeParamsForSnapshot } from './sql-util.js';
export { sanitizeParamsForSnapshot };

export async function buildIndexSnapshot(store: DataVoiceStore, tenant: string, dbCandidates: DbCandidate[] = [], linkResolution: LinkResolution | null = null, feishuSetup: FeishuSetupState | null = null, probeErrors: Record<string, { message: string; code?: string; at: string }> = {}, candidatePreview: CandidatePreview | null = null, credentials: CredentialSnapshot | null = null, probeChecks: Record<string, unknown> = {}, profileNotice?: { at: string; ok: boolean; message: string; sourceId?: string; tableId?: string } | null, discoveredTables?: Record<string, { at: string; tables: Array<{ tableId: string; displayName: string }> }>, queryTemplate?: string, workspaceDirBrowse?: { path: string; parent: string; dirs: Array<{ name: string; path: string }>; shortcuts: Array<{ label: string; path: string }> } | null, extra?: SnapshotExtra): Promise<DataVoiceIndexSnapshot> {
  const sources = await store.listSources();
  const tables = await readAllProfiles(store, tenant, sources);
  const srcProfMap = new Map((await store.listSourceProfiles(tenant).catch(() => [])).map((x) => [x.sourceId, x.profile]));
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    dbCandidates: (dbCandidates || []).map((c) => ({ ...c, params: sanitizeParamsForSnapshot(c.params as Record<string, unknown>) })),
    linkResolution,
    feishuSetup,
    probeErrors,
    probeChecks,
    ...(profileNotice ? { profileNotice } : {}),
    ...(discoveredTables ? { discoveredTables } : {}),
    ...(queryTemplate ? { queryTemplate } : {}),
    ...(extra && extra.tagPresets ? { tagPresets: extra.tagPresets } : {}),
    ...(extra && extra.sourceActionNotice ? { sourceActionNotice: extra.sourceActionNotice } : {}),
    ...(extra && typeof extra.starterCards === 'string' ? { starterCards: extra.starterCards } : {}),
    ...(extra && typeof extra.starterCardsEnabled === 'boolean' ? { starterCardsEnabled: extra.starterCardsEnabled } : {}),
    ...(extra && typeof extra.skillAutoSync === 'boolean' ? { skillAutoSync: extra.skillAutoSync } : {}),
    ...(extra && extra.skillStatus ? { skillStatus: extra.skillStatus } : {}),
    ...(extra && extra.skillNotice ? { skillNotice: extra.skillNotice } : {}),
    ...(extra && extra.skillMergePreviewMeta ? { skillMergePreviewMeta: extra.skillMergePreviewMeta } : {}),
    ...(workspaceDirBrowse !== undefined ? { workspaceDirBrowse } : {}),
    candidatePreview,
    credentials,
    sources: sources.map((s) => ({
      id: s.id, name: s.name, kind: s.kind, visibility: s.visibility, owner: s.owner,
      tags: s.tags || [],
      params: sanitizeParamsForSnapshot(s.params as Record<string, unknown>),
      // 面板首次保存自然迁移需要完整 SourceConfig 字段（合并进 config.sources）
      createdAt: s.createdAt ?? "",
      ...(s.lastProbe !== undefined ? { lastProbe: s.lastProbe } : {}),
      ...(s.probeOk !== undefined ? { probeOk: s.probeOk } : {}),
      // 未建源档案时用稳定 updatedAt（取源 createdAt）的草稿，避免每次快照都生成新的时间戳导致「内容未变不重写」防抖失效
      profile: compactProfileForSnapshot(srcProfMap.get(s.id) || Object.assign(createDraftProfile({ scope: "source", sourceId: s.id, sourceKind: s.kind, displayName: s.name }), { updatedAt: s.createdAt || "" })),
    })),
    tables,
  };
}

/** 只写数据目录 <dataDir>/index.json 单一文件（原子写、忽略 generatedAt 比对未变不重写）；workspaceRoots 参数仅为签名兼容保留，绝不写入任何工作区目录。 */
export async function writeIndexSnapshots(store: DataVoiceStore, tenant: string, workspaceRoots: string[] = [], dbCandidates: DbCandidate[] = [], linkResolution: LinkResolution | null = null, feishuSetup: FeishuSetupState | null = null, probeErrors: Record<string, { message: string; code?: string; at: string }> = {}, candidatePreview: CandidatePreview | null = null, credentials: CredentialSnapshot | null = null, probeChecks: Record<string, unknown> = {}, profileNotice?: { at: string; ok: boolean; message: string; sourceId?: string; tableId?: string } | null, discoveredTables?: Record<string, { at: string; tables: Array<{ tableId: string; displayName: string }> }>, queryTemplate?: string, workspaceDirBrowse?: { path: string; parent: string; dirs: Array<{ name: string; path: string }>; shortcuts: Array<{ label: string; path: string }> } | null, extra?: SnapshotExtra): Promise<void> {
  const snap = await buildIndexSnapshot(store, tenant, dbCandidates, linkResolution, feishuSetup, probeErrors, candidatePreview, credentials, probeChecks, profileNotice, discoveredTables, queryTemplate, workspaceDirBrowse, extra);
  // 必须写紧凑 JSON：workspaceFiles.read 默认 maxLines=5000，缩进多行 JSON 一旦超 5000 行会被截断导致 JSON.parse 全部失败！
  void workspaceRoots; // 保留入参签名兼容；绝不写入任何工作区目录
  // 单一事实快照：只写 <dataDir>/index.json（原子写，内容未变不重写）
  const target = path.join(store.dataDir, 'index.json');
  try {
    await mkdir(path.dirname(target), { recursive: true });
    const existing = await readFile(target, 'utf8').catch(() => '');
    if (existing) {
      try {
        // 沿用旧文件 generatedAt 后只对新快照做一次 stringify 比较（避免新旧各 stringify 一次的双倍 CPU 开销）
        const prevGen = String(JSON.parse(existing)?.generatedAt || '');
        if (prevGen) {
          snap.generatedAt = prevGen;
          if (JSON.stringify(snap) + '\n' === existing) return;
          snap.generatedAt = new Date().toISOString();
        }
      } catch { /* 旧文件损坏则重写 */ }
    }
    const body = JSON.stringify(snap) + '\n';
    const tmp = target + '.' + process.pid + '.' + Math.random().toString(16).slice(2, 8) + '.tmp';
    await writeFile(tmp, body, 'utf8');
    await rename(tmp, target);
  } catch { /* best effort：快照失败不影响注册表与档案 */ }
}
