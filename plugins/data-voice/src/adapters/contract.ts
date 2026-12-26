// DataAdapter 契约（设计 §6，按可拆包设计签名；Plan 1 Task 3 逐字实现）。
// 一期零依赖类：demo（内置 CSV）/ local（文件·文件夹）；SQLite 在 Task 4 进场；
// 云源（bq/lark-base/lark-sheet/gws-sheet）属 Plan 2，取契约即抛 not-supported。
import { DataVoiceError, type ColumnSchema, type SourceConfig, type SourceKind, type TableRef } from '../types.js';
import { demoAdapter } from './demo.js';
import { localAdapter } from './local.js';
import { sqliteAdapter } from './sqlite.js';

/** 按需装配声明（CLI 名 / 检查命令 / 安装引导）——零依赖源 = []（设计 §8：未装项只给命令与链接，绝不静默安装）。 */
export interface Prereq {
  name: string;
  check: string;
  guide: string;
}

export interface DataAdapter {
  kind: SourceKind;
  auth: 'none' | 'cli-login' | 'file-picker' | 'connection-params';
  prerequisites: Prereq[];
  listTables(cfg: SourceConfig): Promise<TableRef[]>;
  describeSchema(cfg: SourceConfig, tableId: string): Promise<ColumnSchema>;
  sampleRows(cfg: SourceConfig, tableId: string, n: number): Promise<Record<string, unknown>[]>;
}

const REGISTRY: Partial<Record<SourceKind, DataAdapter>> = {
  demo: demoAdapter,
  local: localAdapter,
  sqlite: sqliteAdapter,
};

export function getAdapter(kind: SourceKind): DataAdapter {
  const a = REGISTRY[kind];
  if (!a) {
    throw new DataVoiceError('not-supported', '源类型 ' + kind + ' 属 Plan 2 云服务源（BQ/飞书/GWS），一期未实现');
  }
  return a;
}
