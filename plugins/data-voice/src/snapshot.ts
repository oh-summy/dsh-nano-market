// client 可见的索引快照（Plan 1 v1 数据通道）：
//   ctx.remote 固定挂载官方命名空间、无插件自定义通道（dsh-api-remotes/src/client/index.ts 实证），
//   但 workspaceFiles.read 允许 client 按绝对路径读文本文件——因此把 sources + 表索引
//   写成 <dataDir>/index.json 与 <cwd>/.datavoice/index.json 两份快照，client 轮询读取。
// 纯派生数据：注册表与档案仍是唯一事实源；快照写失败不阻塞主流程（best effort）。
import { readdir, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { DataVoiceStore } from './store.js';
import type { SourceConfig } from './types.js';

export interface DataVoiceIndexEntry {
  sourceId: string; sourceName: string; kind: string;
  visibility: 'personal' | 'shared'; owner: string;
  tableId: string; displayName: string; tags: string[]; probedAt: string;
  /** 面板档案视图所需：schema 快照列（name/type/nullable/sample） */
  columns?: { name: string; type: string; nullable: boolean; sample?: string }[];
}

export interface DataVoiceIndexSnapshot {
  schema: 1; generatedAt: string;
  sources: Array<{
    id: string; name: string; kind: string; visibility: 'personal' | 'shared'; owner: string;
    /** 非敏感连接参数（路径等），面板展示用 */
    params: Record<string, string>;
    lastProbe?: string; probeOk?: boolean;
  }>;
  tables: DataVoiceIndexEntry[];
}

async function readAllProfiles(store: DataVoiceStore, tenant: string, sources: SourceConfig[]): Promise<DataVoiceIndexEntry[]> {
  const out: DataVoiceIndexEntry[] = [];
  const wsRoot = path.join(store.dataDir, 'workspaces', tenant, 'sources');
  for (const cfg of sources) {
    let tableIds: string[] = [];
    try {
      tableIds = (await readdir(path.join(wsRoot, cfg.id, 'tables'), { withFileTypes: true }))
        .filter((d) => d.isDirectory()).map((d) => d.name);
    } catch { continue; } // 该源还没有任何已建档表
    for (const tableId of tableIds) {
      const doc = await store.readProfile(tenant, cfg.id, tableId).catch(() => null);
      if (!doc) continue;
      out.push({
        sourceId: cfg.id, sourceName: cfg.name, kind: cfg.kind,
        visibility: cfg.visibility, owner: cfg.owner,
        tableId, displayName: doc.table === tableId ? tableId : doc.table,
        tags: doc.tags, probedAt: doc.schemaSnapshot?.probedAt ?? doc.freshness ?? doc.updatedAt,
        columns: doc.schemaSnapshot?.columns,
      });
    }
  }
  return out;
}

export async function buildIndexSnapshot(store: DataVoiceStore, tenant: string): Promise<DataVoiceIndexSnapshot> {
  const sources = await store.listSources();
  const tables = await readAllProfiles(store, tenant, sources);
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    sources: sources.map((s) => ({
      id: s.id, name: s.name, kind: s.kind, visibility: s.visibility, owner: s.owner,
      params: s.params ?? {},
      ...(s.lastProbe !== undefined ? { lastProbe: s.lastProbe } : {}),
      ...(s.probeOk !== undefined ? { probeOk: s.probeOk } : {}),
    })),
    tables,
  };
}

/**
 * 写快照：宿主数据目录一份 + 每个已注册工作区根一份（client 经 workspaceFiles.read 按
 * 工作区绝对路径读取；host cwd≠工作区，2026-12-26 真机实测确认）。best effort。
 * 已知局限 v1：新登记工作区在下一次索引变更（工具调用）时才会补写快照。
 */
export async function writeIndexSnapshots(store: DataVoiceStore, tenant: string, workspaceRoots: string[] = []): Promise<void> {
  const snap = await buildIndexSnapshot(store, tenant);
  const body = JSON.stringify(snap, null, 2) + '\n';
  const targets = [path.join(store.dataDir, 'index.json')]
    .concat(workspaceRoots.map((root) => path.join(root, '.datavoice', 'index.json')));
  for (const target of targets) {
    try {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, body, 'utf8');
    } catch { /* best effort：快照失败不影响注册表与档案 */ }
  }
}
