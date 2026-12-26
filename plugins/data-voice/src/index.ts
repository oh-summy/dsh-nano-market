// @oh-summy/data-voice — 数据分析全链路插件（一期：数据源接入 + @引用 + 面板）。
// house 三件套（参照 connect-lark）：inject / Config / apply。
// apply 装配（Plan 1 Task 5）：config 归一 → new DataVoiceStore(dataDir) → 挂服务 ctx.dataVoice
// （{ store, probeSource }，供 client/后续任务消费）→ 注册 4 个 agent 工具 → disposer 清理。
// 一期红线：不做权限判定（visibility 仅登记）、不做租户切换（activeTenant 恒 default）、
// 不做装配 runtime、不做审批；schema 漂移本地零动作（快照仅上下文缓存，§15）。
import z from "@deepseek-ai/schemastery";
import { isVolatile } from "@deepseek-ai/cosmokit";
import { readFile, rename } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { DataVoiceStore } from "./store.js";
import { probeSource } from "./probes.js";
import { registerDataVoiceTools } from "./tools.js";
import { writeIndexSnapshots } from "./snapshot.js";

export const inject = ["tools", "workspaceRegistry"];

export const Config = z.object({
  enabled: z.boolean().default(true),
  // 空 = 默认 ~/.datavoice
  dataDir: z.string().default(""),
  // 一期恒 default；字段保留给租户体系
  activeTenant: z.string().default("default"),
  // 源注册表（v2 单一事实源）：面板 configForms 与 agent 工具都写这里
  sources: z.array(z.object({
    id: z.string(),
    kind: z.union(["demo", "local", "sqlite", "bq", "lark-base", "lark-sheet", "gws-sheet"]),
    name: z.string(),
    visibility: z.union(["personal", "shared"]),
    owner: z.string(),
    // 结构校验在 store 层做（schemastery 本版本无 z.record）
    params: z.any(),
    tags: z.array(z.string()).default([]),
    createdAt: z.string(),
  })).default([]),
});

// 宿主 configEditor 值可能是 volatile 包装（cosmokit）：归一为普通值再读（connect-lark plainConfig 同款）。
function plainConfig(config: unknown): { enabled: boolean; dataDir: string; activeTenant: string; sources: Array<Record<string, unknown>> } {
  const out: Record<string, unknown> = {};
  const src = config && typeof config === "object" ? (config as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(src)) out[k] = isVolatile(v) ? (v as { get(): unknown }).get() : v;
  const sourcesRaw = Array.isArray(out.sources) ? out.sources : [];
  const sources = sourcesRaw
    .filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
    .map((s) => ({
      ...s,
      params: s.params && typeof s.params === "object" && !Array.isArray(s.params)
        ? Object.fromEntries(Object.entries(s.params as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
        : {},
      tags: Array.isArray(s.tags) ? s.tags.map((t) => String(t)) : [],
    }));
  return {
    enabled: out.enabled === undefined ? true : Boolean(out.enabled),
    dataDir: typeof out.dataDir === "string" ? out.dataDir : "",
    activeTenant: typeof out.activeTenant === "string" && out.activeTenant.trim() !== "" ? out.activeTenant : "default",
    sources,
  };
}

// ---- 契约导出（测试与后续任务经 lib/index.mjs 消费；签名逐字见各源文件）----
export { DataVoiceStore } from "./store.js";
export { DataVoiceError } from "./types.js";
export type {
  Visibility, SourceKind, TableTag, SourceConfig, TableRef, ColumnSchema, ProfileDoc,
} from "./types.js";
export { getAdapter } from "./adapters/contract.js";
export type { DataAdapter, Prereq } from "./adapters/contract.js";
export { localAdapter } from "./adapters/local.js";
export { demoAdapter } from "./adapters/demo.js";
export { sqliteAdapter } from "./adapters/sqlite.js";
export { probeSource } from "./probes.js";
export type { ProbeResult } from "./probes.js";
export { createDataVoiceTools, registerDataVoiceTools } from "./tools.js";
export type { DataVoiceToolDef, DataVoiceToolsDeps } from "./tools.js";

export function apply(ctx: any, config: any = {}) {
  const plain = plainConfig(config);
  if (!plain.enabled) return () => {};

  // v2 源注册表：config.sources 单一事实源。store 走 override 模式，写操作经 configEditor 落回
  // 配置（宿主 reconcile + 插件重跑）；config.sources 为空且旧 sources.json 有数据时一次性迁移
  // （旧文件改名 .migrated，幂等）。configEditor 缺席 → 降级文件模式（工具可用，面板添加不可用）。
  let entryId: unknown = undefined;
  try {
    entryId = ctx.configEditor?.entries?.().find?.((e: { name?: string }) => e.name === "@oh-summy/data-voice");
  } catch { entryId = undefined; }
  const configEditorReady = !!entryId && typeof ctx.configEditor?.edit === "function";
  let storeOptions: { sources?: Array<Record<string, unknown>>; onPersist?: (s: Array<Record<string, unknown>>) => Promise<void> } | undefined;
  if (configEditorReady) {
    if (plain.sources.length === 0) {
      // 一次性迁移：旧 sources.json 有数据 → 写入 config + 旧文件改名（幂等）。
      // 迁移是异步的（apply 同步）：本次装配保持文件模式，config 写入触发重跑后切换 config 模式。
      void (async () => {
        try {
          const legacyPath = path.join(plain.dataDir || path.join(homedir(), ".datavoice"), "sources.json");
          const raw = JSON.parse(await readFile(legacyPath, "utf8"));
          const legacy = Array.isArray(raw) ? raw : Array.isArray(raw?.sources) ? raw.sources : [];
          if (legacy.length > 0) {
            await ctx.configEditor.edit(entryId, (current: Record<string, unknown>) => ({ ...current, sources: legacy }));
            await rename(legacyPath, legacyPath + ".migrated");
          }
        } catch { /* 无旧文件或读失败：跳过迁移 */ }
      })();
    } else {
      storeOptions = {
        sources: plain.sources as Array<Record<string, unknown>>,
        onPersist: async (next: Array<Record<string, unknown>>) => {
          await ctx.configEditor.edit(entryId, (current: Record<string, unknown>) => ({ ...current, sources: next }));
        },
      };
    }
  } else {
    ctx?.logger?.warn?.("[data-voice] configEditor 不可用——源注册表降级文件模式，面板添加不可用");
  }

  // plain.sources 来自宿主 config（宽松 Record），store 构造器内再做 SourceConfig 级校验
  const store = new DataVoiceStore(plain.dataDir, storeOptions as never);

  // 服务注册：client 面板（Task 6/7）与后续任务经 ctx.dataVoice 消费；
  // ctx 被宿主冻结时降级（工具与 store 不受影响——装配闭包持有引用）。
  try {
    ctx.dataVoice = { store, probeSource };
  } catch (error) {
    ctx?.logger?.warn?.("[data-voice] ctx.dataVoice 挂载失败（ctx 只读？）: " + (error as Error).message);
  }

  // 4 个 agent 工具 → 宿主工具注册表（inject: ['tools'] 保证注册表在场；
  // 老宿主无注册表时降级：服务仍可用，仅工具缺席）
  if (!ctx?.tools?.register) {
    ctx?.logger?.warn?.("[data-voice] 宿主无工具注册表（ctx.tools）——4 个 agent 工具未注册，服务 ctx.dataVoice 仍可用");
  }
  // client 可见索引快照：注册表/档案变更后重写 index.json，落宿主数据目录 + 每个已注册工作区
  // （workspaceRegistry.list() 实时取；老宿主缺该服务时降级仅写数据目录）
  const sync = async () => {
    let roots: string[] = [];
    try {
      roots = (ctx.workspaceRegistry?.list?.() ?? []).map((w: { path: string }) => String(w.path));
    } catch { roots = []; }
    await writeIndexSnapshots(store, plain.activeTenant, roots);
  };
  const toolDisposer = registerDataVoiceTools(ctx, { store, tenant: plain.activeTenant, sync });
  void sync().catch(() => {}); // 装配即刷一次快照（best effort）

  return async () => {
    // disposer：注销工具（宿主 register 返回的 disposer 逐个转发）；
    // store 的写链是进程级 globalThis 链，随进程退场，无需显式清理。
    toolDisposer();
    try { delete ctx.dataVoice; } catch { /* 只读 ctx：保留（无害） */ }
  };
}
