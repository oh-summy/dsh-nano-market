// local 适配器：文件夹/文件（CSV/TSV/JSON/JSONL），零依赖。
// 行为契约（Plan 1 Task 3）：
//   listTables：遍历 params.rootPath（单文件或一层目录），扩展名白名单 .csv/.tsv/.json/.jsonl；
//     TXT/MD 等非结构化不作为数据源（设计 §15）；tableId = 相对路径去扩展名（/ → __）
//   describeSchema：CSV/TSV 首行表头 + 前 20 行类型推断（int/float/bool/string/date）；
//     JSON 数组取首对象键；JSONL 逐行取并集键
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { DataVoiceError, type ColumnSchema, type SourceConfig, type TableRef } from '../types.js';
import type { DataAdapter } from './contract.js';

const TABLE_EXTS: readonly string[] = ['csv', 'tsv', 'json', 'jsonl'];
const MAX_PROBE_ROWS = 20;    // 类型推断只看前 20 行
const MAX_SAMPLE_ROWS = 2000;  // 设计 §15：查询结果上限 2000 行

const RE_INT = /^-?[0-9]+$/;
const RE_FLOAT = /^-?[0-9]+([.][0-9]+)?([eE][+-]?[0-9]+)?$/;
const RE_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}([ T][0-9]{2}:[0-9]{2}(:[0-9]{2})?)?$/;

function rootOf(cfg: SourceConfig): string {
  const root = cfg?.params?.rootPath;
  if (typeof root !== 'string' || root.trim() === '') {
    throw new DataVoiceError('missing-param', 'local 源缺 params.rootPath（文件夹或文件路径）');
  }
  return root;
}

function tableIdOf(relNoExt: string): string {
  return relNoExt.split(path.sep).join('__');
}

// 带引号的最小 CSV/TSV 解析（双引号字段、"" 转义、CRLF）
function parseDelimited(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let cur: string[] = [];
  let field = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === delim) { cur.push(field); field = ''; }
    else if (ch === '\n') { cur.push(field); rows.push(cur); cur = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field !== '' || cur.length > 0) { cur.push(field); rows.push(cur); }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

/** 列类型推断：前 20 行非空值全 int → int；int/float 混合 → float；全 true/false → bool；
 *  全日期字面量 → date；其余 → string（脏值把列降级为 string）。空值集合 → string。 */
function inferColumnType(values: string[]): string {
  const present = values.map((v) => v.trim()).filter((v) => v !== '');
  if (present.length === 0) return 'string';
  if (present.every((v) => RE_INT.test(v))) return 'int';
  if (present.every((v) => RE_FLOAT.test(v))) return 'float';
  if (present.every((v) => v === 'true' || v === 'false')) return 'bool';
  if (present.every((v) => RE_DATE.test(v))) return 'date';
  return 'string';
}

async function resolveTableFile(root: string, tableId: string): Promise<string> {
  const st = await stat(root).catch(() => null);
  const candidates: string[] = [];
  if (st?.isFile()) {
    candidates.push(root);
  } else if (st?.isDirectory()) {
    // tableId = 相对路径去扩展名（/ → __）；反推相对路径，逐个试白名单扩展名
    const rel = tableId.split('__').join(path.sep);
    for (const ext of TABLE_EXTS) candidates.push(path.join(root, rel + '.' + ext));
  }
  for (const c of candidates) {
    const s = await stat(c).catch(() => null);
    if (s?.isFile()) return c;
  }
  throw new DataVoiceError('bad-table', '表未找到: ' + tableId);
}

function extOf(file: string): string {
  return path.extname(file).toLowerCase().replace(/^\./, '');
}

/** shared：root（目录或文件）→ 表清单。demo 适配器复用（设计：demo = rootPath 指向包内 assets/demo 的 local 特例）。 */
export async function listTablesInRoot(root: string, cfg: SourceConfig): Promise<TableRef[]> {
  let st;
  try { st = await stat(root); } catch {
    throw new DataVoiceError('bad-path', 'rootPath 不存在或不可读: ' + root);
  }
  const files: string[] = [];
  if (st.isFile()) {
    files.push(root);
  } else if (st.isDirectory()) {
    for (const name of (await readdir(root)).sort()) {
      const p = path.join(root, name);
      const s = await stat(p).catch(() => null);
      if (s?.isFile()) files.push(p); // 只看一层目录下的文件
    }
  }
  const refs: TableRef[] = [];
  for (const f of files) {
    const ext = extOf(f);
    if (!TABLE_EXTS.includes(ext)) continue; // TXT/MD 等非结构化不作为数据源（§15）
    const relNoExt = st.isFile()
      ? path.basename(f, path.extname(f))
      : path.relative(root, f).slice(0, path.relative(root, f).length - path.extname(f).length);
    refs.push({
      sourceId: cfg.id,
      tableId: tableIdOf(relNoExt),
      displayName: path.basename(f, path.extname(f)),
      tags: [], // 一期懒建档；标签登记随档案（§16.3 仅登记不判定）
    });
  }
  return refs;
}

/** shared：root + tableId → 归一化 ColumnSchema（各库 schema 差异在此归一化，设计 §6）。 */
export async function describeTableInRoot(root: string, cfg: SourceConfig, tableId: string): Promise<ColumnSchema> {
  const file = await resolveTableFile(root, tableId);
  const ext = extOf(file);
  const probedAt = new Date().toISOString();
  if (ext === 'csv' || ext === 'tsv') {
    const text = await readFile(file, 'utf8');
    const rows = parseDelimited(text, ext === 'tsv' ? '\t' : ',');
    if (rows.length === 0) throw new DataVoiceError('bad-data', '表为空（无表头）: ' + tableId);
    const header = rows[0].map((h) => h.trim());
    const probe = rows.slice(1, 1 + MAX_PROBE_ROWS);
    const columns = header.map((name, i) => {
      const values = probe.map((r) => (r[i] ?? '').trim());
      const nonEmpty = values.filter((v) => v !== '');
      return {
        name,
        type: inferColumnType(values),
        nullable: values.some((v) => v === ''),
        ...(nonEmpty.length > 0 ? { sample: nonEmpty[0] } : {}),
      };
    });
    return { columns, probedAt };
  }
  if (ext === 'json') {
    let data: unknown;
    try { data = JSON.parse(await readFile(file, 'utf8')); }
    catch { throw new DataVoiceError('bad-data', 'JSON 解析失败: ' + tableId); }
    if (!Array.isArray(data)) throw new DataVoiceError('bad-data', 'JSON 源须为对象数组: ' + tableId);
    const recs = data.slice(0, MAX_PROBE_ROWS).filter((r) => r && typeof r === 'object' && !Array.isArray(r)) as Record<string, unknown>[];
    if (recs.length === 0) throw new DataVoiceError('bad-data', 'JSON 源为空或无对象记录: ' + tableId);
    const keys = Object.keys(recs[0]); // 契约：JSON 数组取首对象键
    const columns = keys.map((name) => {
      const values = recs.map((r) => (r[name] === undefined ? '' : String(r[name] ?? ''))).filter((v) => v !== '');
      const nullable = recs.some((r) => r[name] === undefined || r[name] === null);
      return {
        name,
        type: inferColumnType(values),
        nullable,
        ...(values.length > 0 ? { sample: values[0] } : {}),
      };
    });
    return { columns, probedAt };
  }
  if (ext === 'jsonl') {
    const lines = (await readFile(file, 'utf8')).split(/\r?\n/);
    const recs: Record<string, unknown>[] = [];
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      if (recs.length >= MAX_PROBE_ROWS) break;
      try {
        const parsed: unknown = JSON.parse(t);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
        recs.push(parsed as Record<string, unknown>);
      } catch {
        throw new DataVoiceError('bad-data', 'JSONL 行非法: ' + t.slice(0, 60));
      }
    }
    if (recs.length === 0) throw new DataVoiceError('bad-data', 'JSONL 源为空: ' + tableId);
    const keys: string[] = []; // 契约：JSONL 逐行取并集键（首现顺序）
    for (const r of recs) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k);
    const columns = keys.map((name) => {
      const values = recs.map((r) => (r[name] === undefined ? '' : String(r[name] ?? ''))).filter((v) => v !== '');
      const nullable = recs.some((r) => r[name] === undefined || r[name] === null);
      return {
        name,
        type: inferColumnType(values),
        nullable,
        ...(values.length > 0 ? { sample: values[0] } : {}),
      };
    });
    return { columns, probedAt };
  }
  throw new DataVoiceError('bad-table', '不支持的表扩展名: ' + ext);
}

/** shared：root + tableId → 前 n 行（n 截断；上限 2000；n<=0 空）。CSV/TSV 值保持原样字符串。 */
export async function sampleTableInRoot(root: string, cfg: SourceConfig, tableId: string, n: number): Promise<Record<string, unknown>[]> {
  if (!Number.isFinite(n) || n <= 0) return [];
  const limit = Math.min(Math.trunc(n), MAX_SAMPLE_ROWS);
  const file = await resolveTableFile(root, tableId);
  const ext = extOf(file);
  if (ext === 'csv' || ext === 'tsv') {
    const rows = parseDelimited(await readFile(file, 'utf8'), ext === 'tsv' ? '\t' : ',');
    if (rows.length === 0) return [];
    const header = rows[0].map((h) => h.trim());
    return rows.slice(1, 1 + limit).map((r) => {
      const out: Record<string, unknown> = {};
      header.forEach((h, i) => { out[h] = r[i] ?? ''; });
      return out;
    });
  }
  if (ext === 'json') {
    const data: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!Array.isArray(data)) throw new DataVoiceError('bad-data', 'JSON 源须为对象数组: ' + tableId);
    return (data as Record<string, unknown>[]).filter((r) => r && typeof r === 'object').slice(0, limit);
  }
  if (ext === 'jsonl') {
    const out: Record<string, unknown>[] = [];
    for (const line of (await readFile(file, 'utf8')).split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      if (out.length >= limit) break;
      out.push(JSON.parse(t) as Record<string, unknown>);
    }
    return out;
  }
  throw new DataVoiceError('bad-table', '不支持的表扩展名: ' + ext);
}

export const localAdapter: DataAdapter = {
  kind: 'local',
  auth: 'file-picker', // 文件选择器 → 路径引用（凭据路径之一，设计 §8）
  prerequisites: [],   // 零依赖源
  listTables: (cfg) => listTablesInRoot(rootOf(cfg), cfg),
  describeSchema: (cfg, tableId) => describeTableInRoot(rootOf(cfg), cfg, tableId),
  sampleRows: (cfg, tableId, n) => sampleTableInRoot(rootOf(cfg), cfg, tableId, n),
};
