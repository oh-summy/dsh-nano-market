// @oh-summy/data-atlas — 数据分析全链路插件（一期：数据源接入 + @引用 + 面板）。
// T1 骨架 stub；Task 5 在此装配 AtlasStore、probes 与 4 个 agent 工具。
import z from "@deepseek-ai/schemastery";

export const inject = [];

export const Config = z.object({
  enabled: z.boolean().default(true),
  // 空 = 默认 ~/.data-atlas
  dataDir: z.string().default(""),
  // 一期恒 default；字段保留给租户体系
  activeTenant: z.string().default("default"),
});

// ---- 契约导出（后续任务与测试经由 lib/index.mjs 消费；签名逐字见 types.ts/store.ts）----
export { AtlasStore } from "./store.js";
export { getAdapter } from "./adapters/contract.js";
export { localAdapter } from "./adapters/local.js";
export { demoAdapter } from "./adapters/demo.js";
export type { DataAdapter, Prereq } from "./adapters/contract.js";
export { AtlasError } from "./types.js";
export type {
  Visibility, SourceKind, TableTag, SourceConfig, TableRef, ColumnSchema, ProfileDoc,
} from "./types.js";

export function apply(ctx: any, config: any = {}) {
  // Task 5: store + probes + tools 注册；disposer 清理。
  return () => {};
}