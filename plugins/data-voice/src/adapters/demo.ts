// demo 适配器：内置示例源（零依赖开箱即用，设计 §8）= rootPath 指向包内 assets/demo 的 local 特例。
// 注册表里 demo 源 params 为空串占位（types.ts 注释）；params.demoRoot 可覆盖到任意 CSV 目录（测试/开发）。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SourceConfig } from '../types.js';
import type { DataAdapter } from './contract.js';
import { describeTableInRoot, listTablesInRoot, sampleTableInRoot } from './local.js';

function demoRoot(cfg: SourceConfig): string {
  const custom = cfg?.params?.demoRoot;
  if (typeof custom === 'string' && custom.trim() !== '') return custom;
  // lib/index.mjs 运行位 → 包根 assets/demo（dev 安装与 npm 安装均成立）
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'demo');
}

export const demoAdapter: DataAdapter = {
  kind: 'demo',
  auth: 'none', // 内置 bundled CSV，无任何凭据
  prerequisites: [],
  listTables: (cfg) => listTablesInRoot(demoRoot(cfg), cfg),
  describeSchema: (cfg, tableId) => describeTableInRoot(demoRoot(cfg), cfg, tableId),
  sampleRows: (cfg, tableId, n) => sampleTableInRoot(demoRoot(cfg), cfg, tableId, n),
};
