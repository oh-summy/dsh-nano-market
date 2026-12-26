// @oh-summy/data-voice — 落盘层（~/.datavoice 宿主数据，插件升级不触碰）。
// 布局：
//   <dataDir>/sources.json                     源注册表（仅非敏感连接参数）
//   <dataDir>/workspaces/<tenant>/sources/<sid>/tables/<tid>/profile.md   表档案（事实源）
// 一期红线：tenantId 恒 default（目录层级保留，无切换）；档案 YAML 头 + 「## 标签」正文；
// 路径白名单（等价 [A-Za-z0-9_.-]，即计划所称 [\w.-]+）且禁 '..'，防目录逃逸；一切写操作过全局串行链（writeChain）。
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { DataVoiceError, type ColumnSchema, type ProfileDoc, type SourceConfig, type SourceKind, type Visibility } from './types.js';

const BS = String.fromCharCode(92); // 运行时反斜杠字符（用于转义解算，避免转写层歧义）
const SOURCE_KINDS: readonly string[] = ['demo', 'local', 'sqlite', 'bq', 'lark-base', 'lark-sheet', 'gws-sheet'];
const VISIBILITIES: readonly string[] = ['personal', 'shared'];

// 白名单（等价 [\w.-]+，显式字符类避免正则转义歧义）+ 禁 '..' 段
const ID_WHITELIST = /^[A-Za-z0-9_.-]+$/;

function checkId(value: string, what: string): string {
  if (typeof value !== 'string' || value.length === 0 || !ID_WHITELIST.test(value) || value.includes('..')) {
    throw new DataVoiceError('bad-id', what + ' 不在白名单 [A-Za-z0-9_.-]+（即计划所称的 [w 反斜杠 . -] 类）或含 .. 逃逸段: ' + JSON.stringify(value));
  }
  return value;
}

type RegistryFile = { sources: SourceConfig[] };

async function readRegistry(dir: string): Promise<SourceConfig[]> {
  try {
    const raw = await readFile(path.join(dir, 'sources.json'), 'utf8');
    const data: unknown = JSON.parse(raw);
    const arr = Array.isArray(data) ? data : Array.isArray((data as RegistryFile | null)?.sources) ? (data as RegistryFile).sources : [];
    return arr as SourceConfig[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    if (error instanceof SyntaxError) throw new DataVoiceError('corrupt-registry', 'sources.json 无法解析——请备份后删除该文件');
    throw new DataVoiceError('io', 'sources.json 读取失败: ' + (error as Error).message);
  }
}

async function writeRegistry(dir: string, sources: SourceConfig[]): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'sources.json'), JSON.stringify({ schema: 1, sources }, null, 2) + '\n', 'utf8');
}

// ---- 最小 YAML（仅覆盖 profile 档案序列化/反序列化所需子集，零依赖）----
// 我们自产的档案只用：标量（JSON 双引号串 / 布尔 / null）、[]、{}、两空格缩进嵌套 map、
// 「- 」起的标量列表与 map 列表。解析器只认这一子集，手改档案写花 → 读档返回 null（按缺失处理）。

function emitYaml(doc: ProfileDoc): string {
  const out: string[] = [];
  out.push('source: ' + JSON.stringify(doc.source));
  out.push('table: ' + JSON.stringify(doc.table));
  out.push('updatedAt: ' + JSON.stringify(doc.updatedAt));
  const snap = doc.schemaSnapshot;
  if (snap) {
    out.push('schemaSnapshot:');
    out.push('  columns:');
    for (const col of snap.columns) {
      out.push('    - name: ' + JSON.stringify(col.name));
      out.push('      type: ' + JSON.stringify(col.type));
      out.push('      nullable: ' + String(col.nullable));
      if (col.sample !== undefined) out.push('      sample: ' + JSON.stringify(String(col.sample)));
    }
    out.push('  probedAt: ' + JSON.stringify(snap.probedAt));
  }
  out.push(doc.tags.length === 0 ? 'tags: []' : 'tags:');
  for (const t of doc.tags) out.push('  - ' + JSON.stringify(t));
  out.push('access: ' + JSON.stringify(doc.access));
  if (doc.freshness !== undefined) out.push('freshness: ' + JSON.stringify(doc.freshness));
  out.push(doc.rules.length === 0 ? 'rules: []' : 'rules:');
  for (const r of doc.rules) {
    out.push('  - id: ' + JSON.stringify(r.id));
    out.push('    kind: ' + JSON.stringify(r.kind));
    out.push('    subject: ' + JSON.stringify(r.subject));
    out.push('    status: ' + JSON.stringify(r.status));
  }
  return out.join('\n');
}

function indentOf(line: string): number {
  let n = 0;
  while (n < line.length && (line[n] === ' ' || line[n] === '\t')) n++;
  return n;
}

function parseScalar(tok: string): unknown {
  const t = tok.trim();
  if (t === '') return null;
  if (t === 'null' || t === '~') return null;
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t.startsWith('"')) {
    let s = t.slice(1);
    if (s.endsWith('"')) s = s.slice(0, -1);
    // 反解双引号转义（自产 YAML 只用 JSON 引号）：反斜杠+引号 -> 引号；双反斜杠 -> 单反斜杠
    return s.split(BS + '"').join('"').split(BS + BS).join(BS);
  }
  if (/^-?[0-9]+([.][0-9]+)?$/.test(t)) return Number(t);
  return t;
}

function looksLikeMap(text: string): boolean {
  const t = text.trim();
  if (t === '' || t.startsWith('- ')) return false;
  return t.indexOf(':') > 0;
}

type MiniLine = { indent: number; text: string }; // text = 去掉缩进后的内容

function toMiniLines(lines: string[]): MiniLine[] {
  const out: MiniLine[] = [];
  for (const raw of lines) {
    const t = raw.trim();
    if (t === '' || t.startsWith('#')) continue;
    out.push({ indent: indentOf(raw), text: t });
  }
  return out;
}

/** 从 from 起收集缩进 >= childBase 的连续块，重排成「原缩进 + 内容」的原始行（供递归解析）。 */
function collectBlock(arr: MiniLine[], from: number, childBase: number): { child: string[]; next: number } {
  let j = from;
  const child: string[] = [];
  while (j < arr.length && arr[j].indent >= childBase) {
    child.push(' '.repeat(arr[j].indent) + arr[j].text);
    j++;
  }
  return { child, next: j };
}

function parseMiniMapRaw(lines: string[], base: number): Record<string, unknown> {
  const arr = toMiniLines(lines);
  let i = 0;
  const obj: Record<string, unknown> = {};
  while (i < arr.length && arr[i].indent === base && !arr[i].text.startsWith('- ')) {
    const line = arr[i].text;
    const ci = line.indexOf(':');
    if (ci <= 0) { i++; continue; }
    const key = String(parseScalar(line.slice(0, ci)));
    const rest = line.slice(ci + 1).trim();
    i++;
    if (rest === '') {
      if (i < arr.length && arr[i].indent > base) {
        const childBase = arr[i].indent;
        const { child, next } = collectBlock(arr, i, childBase);
        const first = (child[0] ?? '').trim();
        obj[key] = first.startsWith('- ') ? parseMiniListRaw(child, childBase) : parseMiniMapRaw(child, childBase);
        i = next;
      } else {
        obj[key] = null;
      }
    } else if (rest === '[]') obj[key] = [];
    else if (rest === '{}') obj[key] = {};
    else obj[key] = parseScalar(rest);
  }
  return obj;
}

function parseMiniListRaw(lines: string[], base: number): unknown[] {
  const sub = toMiniLines(lines);
  let i = 0;
  const out: unknown[] = [];
  while (i < sub.length && sub[i].indent === base && sub[i].text.startsWith('- ')) {
    const text = sub[i].text; // trimmed
    i++;
    const inline = text.slice(2).trim();
    if (inline === '' || inline === '-') {
      // 裸项：子块或 null
      if (i < sub.length && sub[i].indent > base) {
        const childBase = sub[i].indent;
        const { child, next } = collectBlock(sub, i, childBase);
        const first = (child[0] ?? '').trim();
        out.push(first.startsWith('- ') ? parseMiniListRaw(child, childBase) : parseMiniMapRaw(child, childBase));
        i = next;
      } else {
        out.push(null);
      }
      continue;
    }
    if (inline.indexOf(':') >= 0 && looksLikeMap(inline)) {
      // 行内 map 首键：'    - name: x' 视为 (base+2) 缩进的 map 块起头，续行同缩进
      const pad = ' '.repeat(base + 2);
      const block: string[] = [pad + inline];
      while (i < sub.length && sub[i].indent === base + 2 && !sub[i].text.startsWith('- ')) {
        block.push(' '.repeat(sub[i].indent) + sub[i].text);
        i++;
      }
      out.push(parseMiniMapRaw(block, base + 2));
    } else {
      out.push(parseScalar(inline));
    }
  }
  return out;
}

function parseMiniYaml(text: string): unknown {
  const lines = toMiniLines(text.split('\n'));
  if (lines.length === 0) return null;
  const raw = lines.map((l) => ' '.repeat(l.indent) + l.text);
  if (lines[0].text.startsWith('- ')) return parseMiniListRaw(raw, lines[0].indent);
  return parseMiniMapRaw(raw, lines[0].indent);
}

function normalizeSnapshot(v: unknown): ColumnSchema | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const s = v as Record<string, unknown>;
  const colsRaw = Array.isArray(s.columns) ? s.columns : undefined;
  if (!colsRaw) return undefined;
  const cols = colsRaw.map((c) => {
    const o = (c ?? {}) as Record<string, unknown>;
    return {
      name: String(o.name ?? ''),
      type: String(o.type ?? 'string'),
      nullable: o.nullable === undefined ? true : Boolean(o.nullable),
      ...(typeof o.sample === 'string' ? { sample: o.sample } : {}),
    };
  });
  return { columns: cols, probedAt: typeof s.probedAt === 'string' ? s.probedAt : String(s.probedAt ?? '') };
}

function normalizeDoc(raw: unknown): ProfileDoc {
  const o = (raw ?? {}) as Record<string, unknown>;
  const src = typeof o.source === 'string' ? o.source : String(o.source ?? '');
  const tbl = typeof o.table === 'string' ? o.table : String(o.table ?? '');
  if (src === '' || tbl === '') throw new DataVoiceError('corrupt-profile', '档案 YAML 头缺 source/table 字段');
  const tagsRaw = o.tags;
  const rulesRaw = o.rules;
  return {
    source: src,
    table: tbl,
    updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : String(o.updatedAt ?? ''),
    ...(normalizeSnapshot(o.schemaSnapshot) ? { schemaSnapshot: normalizeSnapshot(o.schemaSnapshot) } : {}),
    tags: Array.isArray(tagsRaw) ? tagsRaw.map((t) => String(t)) : [],
    access: typeof o.access === 'string' ? o.access : String(o.access ?? ''),
    ...(typeof o.freshness === 'string' ? { freshness: o.freshness } : {}),
    rules: Array.isArray(rulesRaw)
      ? rulesRaw.map((r) => {
          const ro = (r ?? {}) as Record<string, unknown>;
          return {
            id: String(ro.id ?? ''),
            kind: String(ro.kind ?? ''),
            subject: String(ro.subject ?? ''),
            status: String(ro.status ?? ''),
          };
        })
      : [],
  };
}

const GLOBAL_CHAIN_KEY = '__DATA_VOICE_WRITE_CHAIN__';
type GlobalWithChain = typeof globalThis & { [GLOBAL_CHAIN_KEY]?: Promise<void> };

export class DataVoiceStore {
  readonly dataDir: string;
  /** 全局串行写链：跨 HMR 模块实例唯一（挂在 globalThis，参照 connect-lark globalThis 链注释，防 nested transactions）。 */
  writeChain: Promise<void>;

  /** config 驱动模式（v2）：注册表 = config.sources，写操作经 onPersist 回调落到 configEditor。 */
  private sourcesOverride: SourceConfig[] | null;
  private onPersist: ((sources: SourceConfig[]) => Promise<void>) | null;

  constructor(dataDir?: string, options?: { sources?: SourceConfig[]; onPersist?: (sources: SourceConfig[]) => Promise<void> }) {
    this.dataDir = path.resolve(dataDir && dataDir.trim() !== '' ? dataDir : path.join(homedir(), '.datavoice'));
    this.sourcesOverride = Array.isArray(options?.sources) ? options.sources.map((s) => ({ ...s })) : null;
    this.onPersist = typeof options?.onPersist === 'function' ? options.onPersist : null;
    // 改名迁移（data-voice → data-voice，2026-12-26）：旧目录存在且新目录缺席时整体改名一次。
    // 幂等：迁移后旧路径不存在，二次装载直接跳过；显式 dataDir 不触发（用户明确指定了落点）。
    const target = this.dataDir;
    if (!dataDir || dataDir.trim() === '') {
      const legacy = path.join(homedir(), '.data-voice');
      void (async () => {
        try {
          await stat(legacy);
          try { await stat(target); } catch { await rename(legacy, target); return; }
        } catch { /* 旧目录不存在：无需迁移 */ }
      })();
    }
    const g = globalThis as GlobalWithChain;
    this.writeChain = g[GLOBAL_CHAIN_KEY] ?? Promise.resolve();
    g[GLOBAL_CHAIN_KEY] = this.writeChain;
  }

  /** 把一次写操作接进全局串行链：前序失败不阻塞后续（单条坏档案/坏写不阻塞整库）。 */
  private chain<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(task);
    const next = run.then(
      () => undefined,
      () => undefined,
    ) as Promise<void>;
    this.writeChain = next;
    (globalThis as GlobalWithChain)[GLOBAL_CHAIN_KEY] = next;
    return run;
  }

  private profilePath(tenant: string, sourceId: string, tableId: string): string {
    return path.join(this.dataDir, 'workspaces', tenant, 'sources', sourceId, 'tables', tableId, 'profile.md');
  }

  listSources(): Promise<SourceConfig[]> {
    return this.chain(async () => {
      if (this.sourcesOverride) return this.sourcesOverride.map((s) => ({ ...s }));
      return readRegistry(this.dataDir);
    });
  }

  async addSource(cfg: Omit<SourceConfig, 'createdAt'>): Promise<SourceConfig> {
    const id = checkId(cfg?.id ?? '', 'sourceId');
    const kind: unknown = cfg?.kind;
    if (typeof kind !== 'string' || !SOURCE_KINDS.includes(kind)) {
      throw new DataVoiceError('bad-kind', 'kind 非法: ' + JSON.stringify(kind));
    }
    const visibility: unknown = cfg?.visibility;
    if (typeof visibility !== 'string' || !VISIBILITIES.includes(visibility)) {
      throw new DataVoiceError('bad-visibility', 'visibility 非法: ' + JSON.stringify(visibility));
    }
    const name = cfg?.name;
    if (typeof name !== 'string') throw new DataVoiceError('bad-source', 'name 必须是字符串');
    const owner = cfg?.owner;
    if (typeof owner !== 'string') throw new DataVoiceError('bad-source', 'owner 必须是字符串');
    const paramsIn = cfg?.params ?? {};
    if (paramsIn === null || typeof paramsIn !== 'object' || Array.isArray(paramsIn)) {
      throw new DataVoiceError('bad-source', 'params 必须是对象');
    }
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(paramsIn)) params[k] = String(v);
    const entry: SourceConfig = {
      id,
      kind: kind as SourceKind,
      name,
      visibility: visibility as Visibility,
      owner,
      params,
      createdAt: new Date().toISOString(),
      ...(cfg.lastProbe !== undefined ? { lastProbe: String(cfg.lastProbe) } : {}),
      ...(cfg.probeOk !== undefined ? { probeOk: Boolean(cfg.probeOk) } : {}),
    };
    return this.chain(async () => {
      if (this.sourcesOverride) {
        if (this.sourcesOverride.some((s) => s.id === id)) throw new DataVoiceError('dup-id', '源 id 已注册: ' + id);
        this.sourcesOverride.push(entry);
        await this.onPersist?.(this.sourcesOverride);
        return entry;
      }
      const sources = await readRegistry(this.dataDir);
      if (sources.some((s) => s.id === id)) throw new DataVoiceError('dup-id', '源 id 已注册: ' + id);
      sources.push(entry);
      await writeRegistry(this.dataDir, sources);
      return entry;
    });
  }

  async removeSource(id: string): Promise<void> {
    const safe = checkId(id, 'sourceId');
    return this.chain(async () => {
      if (this.sourcesOverride) {
        const next = this.sourcesOverride.filter((s) => s.id !== safe);
        if (next.length === this.sourcesOverride.length) return; // 幂等
        this.sourcesOverride.length = 0;
        this.sourcesOverride.push(...next);
        await this.onPersist?.(this.sourcesOverride);
        return;
      }
      const sources = await readRegistry(this.dataDir);
      const next = sources.filter((s) => s.id !== safe);
      if (next.length === sources.length) return; // 幂等：不存在则不动盘
      await writeRegistry(this.dataDir, next);
    });
  }

  /** 读档案；档案缺失或 YAML 头损坏 → null（单条坏档案不阻塞整库加载，§10；刷新时重建）。 */
  async readProfile(tenant: string, sourceId: string, tableId: string): Promise<ProfileDoc | null> {
    const file = await this.readProfileFile(tenant, sourceId, tableId);
    return file ? file.doc : null;
  }

  /** 读档案（扩展方法，供工具渲染「档案全文 = YAML 头键值行 + 正文」）；缺失/损坏 → null。 */
  async readProfileFile(tenant: string, sourceId: string, tableId: string): Promise<{ doc: ProfileDoc; body: string } | null> {
    const t = checkId(tenant, 'tenantId');
    const s = checkId(sourceId, 'sourceId');
    const tb = checkId(tableId, 'tableId');
    const file = this.profilePath(t, s, tb);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      return null; // 档案不存在（懒建档由工具完成）
    }
    // 档案 = YAML 头（--- 包裹）+ Markdown 正文（「## 标签」小节）
    let head = text;
    let body = '';
    if (text.startsWith('---\n')) {
      const end = text.indexOf('\n---', 4);
      if (end !== -1) {
        head = text.slice(4, end);
        const after = text.slice(end + 5);
        body = after.startsWith('\n') ? after.slice(1) : after;
      }
    }
    let raw: unknown;
    try {
      raw = parseMiniYaml(head);
    } catch {
      return null;
    }
    try {
      return { doc: normalizeDoc(raw), body };
    } catch {
      return null; // 损坏档案按缺失处理，刷新时重建
    }
  }

  /** 写档案：路径 workspaces/<tenant>/sources/<sid>/tables/<tid>/profile.md（YAML 头 + 「## 标签」正文），过全局串行写链。 */
  async writeProfile(tenant: string, doc: ProfileDoc): Promise<void> {
    if (doc === null || typeof doc !== 'object') throw new DataVoiceError('bad-profile', 'doc 必须是 ProfileDoc');
    const t = checkId(tenant, 'tenantId');
    const s = checkId(typeof doc.source === 'string' ? doc.source : '', 'sourceId');
    const tb = checkId(typeof doc.table === 'string' ? doc.table : '', 'tableId');
    if (typeof doc.updatedAt !== 'string') throw new DataVoiceError('bad-profile', 'updatedAt 必须是字符串');
    const content = '---\n' + emitYaml(doc) + '\n---\n' + '## 标签\n';
    return this.chain(async () => {
      const file = this.profilePath(t, s, tb);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content, 'utf8');
    });
  }
}
