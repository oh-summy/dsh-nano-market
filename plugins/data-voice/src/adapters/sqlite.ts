// SQLite 只读适配器（node:sqlite，Node 24 内置，零依赖；设计 §15：本地零引擎，SQL 在源侧执行）。
// 契约（Plan 1 Task 4 逐字）：
//   listTables   = SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'
//   describeSchema = PRAGMA table_info（+ LIMIT 5 采样补 sample）
//   sampleRows   = 参数化 SELECT * FROM <标识符> LIMIT ?
// 路径安全：tableId 白名单 [\w.-]+（等价显式类）且禁 '..'；标识符双引号包裹 + 内部 " 翻倍转义；
// 禁值拼接（LIMIT 走参数绑定）。
import { DatabaseSync } from 'node:sqlite';
import type { ColumnSchema, SourceConfig, TableRef } from '../types.js';
import { DataVoiceError } from '../types.js';
import type { DataAdapter } from './contract.js';

const MAX_SAMPLE_ROWS = 2000; // 设计 §15 查询结果上限
const TABLE_ID = /^[A-Za-z0-9_.-]+$/; // 白名单 [\w.-]+（显式类）

function dbPathOf(cfg: SourceConfig): string {
  const p = cfg?.params?.dbPath;
  if (typeof p !== 'string' || p.trim() === '') {
    throw new DataVoiceError('missing-param', 'sqlite 源缺 params.dbPath（本地 SQLite 文件路径）');
  }
  return p;
}

/** 表名门禁：白名单 + 禁 ..；不过关一律 bad-table（含双引号注入）。 */
function checkTableId(tableId: string): string {
  if (typeof tableId !== 'string' || !TABLE_ID.test(tableId) || tableId.includes('..')) {
    throw new DataVoiceError('bad-table', 'tableId 不在白名单或含逃逸/注入字符: ' + JSON.stringify(tableId));
  }
  return tableId;
}

/** SQLite 标识符：双引号包裹，内部双引号翻倍（白名单下不可达，纵深防御）。 */
function ident(name: string): string {
  return '"' + name.split('"').join('""') + '"';
}

/** 每次调用开→关一个只读连接（无共享状态；只读打开绝不建库/写库）。 */
function withDb<T>(cfg: SourceConfig, fn: (db: DatabaseSync) => T): T {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPathOf(cfg), { readOnly: true });
  } catch (error) {
    throw new DataVoiceError('bad-path', 'SQLite 库打不开（路径不存在或不可读）: ' + dbPathOf(cfg) + '（' + (error as Error).message + '）');
  }
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

const sqliteAdapter: DataAdapter = {
  kind: 'sqlite',
  auth: 'connection-params', // 连接参数类凭据路径（本地文件路径，设计 §8 三条路径之三）
  prerequisites: [], // 本地文件库，零依赖
  async listTables(cfg: SourceConfig): Promise<TableRef[]> {
    return withDb(cfg, (db) => {
      const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>;
      return rows.map((r) => ({ sourceId: cfg.id, tableId: String(r.name), displayName: String(r.name), tags: [] }));
    });
  },
  async describeSchema(cfg: SourceConfig, tableId: string): Promise<ColumnSchema> {
    const safe = checkTableId(tableId); // 门禁先于开库：注入表名在任何 DB 访问前拒收
    return withDb(cfg, (db) => {
      const info = db.prepare('PRAGMA table_info(' + ident(safe) + ')').all() as Array<{ cid: number; name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>;
      // sample：前 5 行首值（有界；列级采样供档案注入上下文，取数仍以源为准——§15）
      const probe = db.prepare('SELECT * FROM ' + ident(safe) + ' LIMIT 5').all() as Array<Record<string, unknown>>;
      const columns = info.map((c) => {
        const sample = probe.map((r) => r[c.name]).find((v) => v !== null && v !== undefined);
        return {
          name: c.name,
          type: c.type !== undefined && c.type !== '' ? String(c.type) : 'string',
          nullable: c.notnull === 0,
          ...(sample !== undefined && sample !== null ? { sample: String(sample) } : {}),
        };
      });
      return { columns, probedAt: new Date().toISOString() };
    });
  },
  async sampleRows(cfg: SourceConfig, tableId: string, n: number): Promise<Record<string, unknown>[]> {
    if (!Number.isFinite(n) || n <= 0) return [];
    const safe = checkTableId(tableId);
    const limit = Math.min(Math.trunc(n), MAX_SAMPLE_ROWS);
    return withDb(cfg, (db) => {
      const raw = db.prepare('SELECT * FROM ' + ident(safe) + ' LIMIT ?').all(limit) as Record<string, unknown>[];
      // BLOB 不进档案/模型上下文：置 null（其余原样）
      return raw.map((r) => {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(r)) out[k] = v instanceof Uint8Array ? null : v;
        return out;
      });
    });
  },
};

export { sqliteAdapter };
