import z from "@deepseek-ai/schemastery";
import { isVolatile } from "@deepseek-ai/cosmokit";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
// src/types.ts
/** 领域错误：code 区分失败类型（dup-id / bad-id / bad-table / corrupt…），detail 是人类可读上下文。 */
var DataVoiceError = class extends Error {
	code;
	constructor(code, detail) {
		super(detail ? code + ": " + detail : code);
		this.name = "DataVoiceError";
		this.code = code;
	}
};
// src/store.ts
const BS = String.fromCharCode(92);
const SOURCE_KINDS = [
	"demo",
	"local",
	"sqlite",
	"bq",
	"lark-base",
	"lark-sheet",
	"gws-sheet"
];
const VISIBILITIES = ["personal", "shared"];
const ID_WHITELIST = /^[A-Za-z0-9_.-]+$/;
function checkId(value, what) {
	if (typeof value !== "string" || value.length === 0 || !ID_WHITELIST.test(value) || value.includes("..")) throw new DataVoiceError("bad-id", what + " 不在白名单 [A-Za-z0-9_.-]+（即计划所称的 [w 反斜杠 . -] 类）或含 .. 逃逸段: " + JSON.stringify(value));
	return value;
}
async function readRegistry(dir) {
	try {
		const raw = await readFile(path.join(dir, "sources.json"), "utf8");
		const data = JSON.parse(raw);
		return Array.isArray(data) ? data : Array.isArray(data?.sources) ? data.sources : [];
	} catch (error) {
		if (error.code === "ENOENT") return [];
		if (error instanceof SyntaxError) throw new DataVoiceError("corrupt-registry", "sources.json 无法解析——请备份后删除该文件");
		throw new DataVoiceError("io", "sources.json 读取失败: " + error.message);
	}
}
async function writeRegistry(dir, sources) {
	await mkdir(dir, { recursive: true });
	await writeFile(path.join(dir, "sources.json"), JSON.stringify({
		schema: 1,
		sources
	}, null, 2) + "\n", "utf8");
}
function emitYaml(doc) {
	const out = [];
	out.push("source: " + JSON.stringify(doc.source));
	out.push("table: " + JSON.stringify(doc.table));
	out.push("updatedAt: " + JSON.stringify(doc.updatedAt));
	const snap = doc.schemaSnapshot;
	if (snap) {
		out.push("schemaSnapshot:");
		out.push("  columns:");
		for (const col of snap.columns) {
			out.push("    - name: " + JSON.stringify(col.name));
			out.push("      type: " + JSON.stringify(col.type));
			out.push("      nullable: " + String(col.nullable));
			if (col.sample !== void 0) out.push("      sample: " + JSON.stringify(String(col.sample)));
		}
		out.push("  probedAt: " + JSON.stringify(snap.probedAt));
	}
	out.push(doc.tags.length === 0 ? "tags: []" : "tags:");
	for (const t of doc.tags) out.push("  - " + JSON.stringify(t));
	out.push("access: " + JSON.stringify(doc.access));
	if (doc.freshness !== void 0) out.push("freshness: " + JSON.stringify(doc.freshness));
	out.push(doc.rules.length === 0 ? "rules: []" : "rules:");
	for (const r of doc.rules) {
		out.push("  - id: " + JSON.stringify(r.id));
		out.push("    kind: " + JSON.stringify(r.kind));
		out.push("    subject: " + JSON.stringify(r.subject));
		out.push("    status: " + JSON.stringify(r.status));
	}
	return out.join("\n");
}
function indentOf(line) {
	let n = 0;
	while (n < line.length && (line[n] === " " || line[n] === "	")) n++;
	return n;
}
function parseScalar(tok) {
	const t = tok.trim();
	if (t === "") return null;
	if (t === "null" || t === "~") return null;
	if (t === "true") return true;
	if (t === "false") return false;
	if (t.startsWith("\"")) {
		let s = t.slice(1);
		if (s.endsWith("\"")) s = s.slice(0, -1);
		return s.split("\\\"").join("\"").split("\\\\").join(BS);
	}
	if (/^-?[0-9]+([.][0-9]+)?$/.test(t)) return Number(t);
	return t;
}
function looksLikeMap(text) {
	const t = text.trim();
	if (t === "" || t.startsWith("- ")) return false;
	return t.indexOf(":") > 0;
}
function toMiniLines(lines) {
	const out = [];
	for (const raw of lines) {
		const t = raw.trim();
		if (t === "" || t.startsWith("#")) continue;
		out.push({
			indent: indentOf(raw),
			text: t
		});
	}
	return out;
}
/** 从 from 起收集缩进 >= childBase 的连续块，重排成「原缩进 + 内容」的原始行（供递归解析）。 */
function collectBlock(arr, from, childBase) {
	let j = from;
	const child = [];
	while (j < arr.length && arr[j].indent >= childBase) {
		child.push(" ".repeat(arr[j].indent) + arr[j].text);
		j++;
	}
	return {
		child,
		next: j
	};
}
function parseMiniMapRaw(lines, base) {
	const arr = toMiniLines(lines);
	let i = 0;
	const obj = {};
	while (i < arr.length && arr[i].indent === base && !arr[i].text.startsWith("- ")) {
		const line = arr[i].text;
		const ci = line.indexOf(":");
		if (ci <= 0) {
			i++;
			continue;
		}
		const key = String(parseScalar(line.slice(0, ci)));
		const rest = line.slice(ci + 1).trim();
		i++;
		if (rest === "") {
			if (i < arr.length && arr[i].indent > base) {
				const childBase = arr[i].indent;
				const { child, next } = collectBlock(arr, i, childBase);
				obj[key] = (child[0] ?? "").trim().startsWith("- ") ? parseMiniListRaw(child, childBase) : parseMiniMapRaw(child, childBase);
				i = next;
			} else obj[key] = null;
		} else if (rest === "[]") obj[key] = [];
		else if (rest === "{}") obj[key] = {};
		else obj[key] = parseScalar(rest);
	}
	return obj;
}
function parseMiniListRaw(lines, base) {
	const sub = toMiniLines(lines);
	let i = 0;
	const out = [];
	while (i < sub.length && sub[i].indent === base && sub[i].text.startsWith("- ")) {
		const text = sub[i].text;
		i++;
		const inline = text.slice(2).trim();
		if (inline === "" || inline === "-") {
			if (i < sub.length && sub[i].indent > base) {
				const childBase = sub[i].indent;
				const { child, next } = collectBlock(sub, i, childBase);
				const first = (child[0] ?? "").trim();
				out.push(first.startsWith("- ") ? parseMiniListRaw(child, childBase) : parseMiniMapRaw(child, childBase));
				i = next;
			} else out.push(null);
			continue;
		}
		if (inline.indexOf(":") >= 0 && looksLikeMap(inline)) {
			const block = [" ".repeat(base + 2) + inline];
			while (i < sub.length && sub[i].indent === base + 2 && !sub[i].text.startsWith("- ")) {
				block.push(" ".repeat(sub[i].indent) + sub[i].text);
				i++;
			}
			out.push(parseMiniMapRaw(block, base + 2));
		} else out.push(parseScalar(inline));
	}
	return out;
}
function parseMiniYaml(text) {
	const lines = toMiniLines(text.split("\n"));
	if (lines.length === 0) return null;
	const raw = lines.map((l) => " ".repeat(l.indent) + l.text);
	if (lines[0].text.startsWith("- ")) return parseMiniListRaw(raw, lines[0].indent);
	return parseMiniMapRaw(raw, lines[0].indent);
}
function normalizeSnapshot(v) {
	if (!v || typeof v !== "object" || Array.isArray(v)) return void 0;
	const s = v;
	const colsRaw = Array.isArray(s.columns) ? s.columns : void 0;
	if (!colsRaw) return void 0;
	return {
		columns: colsRaw.map((c) => {
			const o = c ?? {};
			return {
				name: String(o.name ?? ""),
				type: String(o.type ?? "string"),
				nullable: o.nullable === void 0 ? true : Boolean(o.nullable),
				...typeof o.sample === "string" ? { sample: o.sample } : {}
			};
		}),
		probedAt: typeof s.probedAt === "string" ? s.probedAt : String(s.probedAt ?? "")
	};
}
function normalizeDoc(raw) {
	const o = raw ?? {};
	const src = typeof o.source === "string" ? o.source : String(o.source ?? "");
	const tbl = typeof o.table === "string" ? o.table : String(o.table ?? "");
	if (src === "" || tbl === "") throw new DataVoiceError("corrupt-profile", "档案 YAML 头缺 source/table 字段");
	const tagsRaw = o.tags;
	const rulesRaw = o.rules;
	return {
		source: src,
		table: tbl,
		updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : String(o.updatedAt ?? ""),
		...normalizeSnapshot(o.schemaSnapshot) ? { schemaSnapshot: normalizeSnapshot(o.schemaSnapshot) } : {},
		tags: Array.isArray(tagsRaw) ? tagsRaw.map((t) => String(t)) : [],
		access: typeof o.access === "string" ? o.access : String(o.access ?? ""),
		...typeof o.freshness === "string" ? { freshness: o.freshness } : {},
		rules: Array.isArray(rulesRaw) ? rulesRaw.map((r) => {
			const ro = r ?? {};
			return {
				id: String(ro.id ?? ""),
				kind: String(ro.kind ?? ""),
				subject: String(ro.subject ?? ""),
				status: String(ro.status ?? "")
			};
		}) : []
	};
}
const GLOBAL_CHAIN_KEY = "__DATA_VOICE_WRITE_CHAIN__";
var DataVoiceStore = class {
	dataDir;
	/** 全局串行写链：跨 HMR 模块实例唯一（挂在 globalThis，参照 connect-lark globalThis 链注释，防 nested transactions）。 */
	writeChain;
	/** config 驱动模式（v2）：注册表 = config.sources，写操作经 onPersist 回调落到 configEditor。 */
	sourcesOverride;
	onPersist;
	constructor(dataDir, options) {
		this.dataDir = path.resolve(dataDir && dataDir.trim() !== "" ? dataDir : path.join(homedir(), ".datavoice"));
		this.sourcesOverride = Array.isArray(options?.sources) ? options.sources.map((s) => ({ ...s })) : null;
		this.onPersist = typeof options?.onPersist === "function" ? options.onPersist : null;
		const target = this.dataDir;
		if (!dataDir || dataDir.trim() === "") {
			const legacy = path.join(homedir(), ".data-voice");
			(async () => {
				try {
					await stat(legacy);
					try {
						await stat(target);
					} catch {
						await rename(legacy, target);
						return;
					}
				} catch {}
			})();
		}
		const g = globalThis;
		this.writeChain = g[GLOBAL_CHAIN_KEY] ?? Promise.resolve();
		g[GLOBAL_CHAIN_KEY] = this.writeChain;
	}
	/** 把一次写操作接进全局串行链：前序失败不阻塞后续（单条坏档案/坏写不阻塞整库）。 */
	chain(task) {
		const run = this.writeChain.then(task);
		const next = run.then(() => void 0, () => void 0);
		this.writeChain = next;
		globalThis[GLOBAL_CHAIN_KEY] = next;
		return run;
	}
	profilePath(tenant, sourceId, tableId) {
		return path.join(this.dataDir, "workspaces", tenant, "sources", sourceId, "tables", tableId, "profile.md");
	}
	listSources() {
		return this.chain(async () => {
			if (this.sourcesOverride) return this.sourcesOverride.map((s) => ({ ...s }));
			return readRegistry(this.dataDir);
		});
	}
	async addSource(cfg) {
		const id = checkId(cfg?.id ?? "", "sourceId");
		const kind = cfg?.kind;
		if (typeof kind !== "string" || !SOURCE_KINDS.includes(kind)) throw new DataVoiceError("bad-kind", "kind 非法: " + JSON.stringify(kind));
		const visibility = cfg?.visibility;
		if (typeof visibility !== "string" || !VISIBILITIES.includes(visibility)) throw new DataVoiceError("bad-visibility", "visibility 非法: " + JSON.stringify(visibility));
		const name = cfg?.name;
		if (typeof name !== "string") throw new DataVoiceError("bad-source", "name 必须是字符串");
		const owner = cfg?.owner;
		if (typeof owner !== "string") throw new DataVoiceError("bad-source", "owner 必须是字符串");
		const paramsIn = cfg?.params ?? {};
		if (paramsIn === null || typeof paramsIn !== "object" || Array.isArray(paramsIn)) throw new DataVoiceError("bad-source", "params 必须是对象");
		const params = {};
		for (const [k, v] of Object.entries(paramsIn)) params[k] = String(v);
		const entry = {
			id,
			kind,
			name,
			visibility,
			owner,
			params,
			createdAt: (/* @__PURE__ */ new Date()).toISOString(),
			...cfg.lastProbe !== void 0 ? { lastProbe: String(cfg.lastProbe) } : {},
			...cfg.probeOk !== void 0 ? { probeOk: Boolean(cfg.probeOk) } : {}
		};
		return this.chain(async () => {
			if (this.sourcesOverride) {
				if (this.sourcesOverride.some((s) => s.id === id)) throw new DataVoiceError("dup-id", "源 id 已注册: " + id);
				this.sourcesOverride.push(entry);
				await this.onPersist?.(this.sourcesOverride);
				return entry;
			}
			const sources = await readRegistry(this.dataDir);
			if (sources.some((s) => s.id === id)) throw new DataVoiceError("dup-id", "源 id 已注册: " + id);
			sources.push(entry);
			await writeRegistry(this.dataDir, sources);
			return entry;
		});
	}
	async removeSource(id) {
		const safe = checkId(id, "sourceId");
		return this.chain(async () => {
			if (this.sourcesOverride) {
				const next = this.sourcesOverride.filter((s) => s.id !== safe);
				if (next.length === this.sourcesOverride.length) return;
				this.sourcesOverride.length = 0;
				this.sourcesOverride.push(...next);
				await this.onPersist?.(this.sourcesOverride);
				return;
			}
			const sources = await readRegistry(this.dataDir);
			const next = sources.filter((s) => s.id !== safe);
			if (next.length === sources.length) return;
			await writeRegistry(this.dataDir, next);
		});
	}
	/** 读档案；档案缺失或 YAML 头损坏 → null（单条坏档案不阻塞整库加载，§10；刷新时重建）。 */
	async readProfile(tenant, sourceId, tableId) {
		const file = await this.readProfileFile(tenant, sourceId, tableId);
		return file ? file.doc : null;
	}
	/** 读档案（扩展方法，供工具渲染「档案全文 = YAML 头键值行 + 正文」）；缺失/损坏 → null。 */
	async readProfileFile(tenant, sourceId, tableId) {
		const t = checkId(tenant, "tenantId");
		const s = checkId(sourceId, "sourceId");
		const tb = checkId(tableId, "tableId");
		const file = this.profilePath(t, s, tb);
		let text;
		try {
			text = await readFile(file, "utf8");
		} catch {
			return null;
		}
		let head = text;
		let body = "";
		if (text.startsWith("---\n")) {
			const end = text.indexOf("\n---", 4);
			if (end !== -1) {
				head = text.slice(4, end);
				const after = text.slice(end + 5);
				body = after.startsWith("\n") ? after.slice(1) : after;
			}
		}
		let raw;
		try {
			raw = parseMiniYaml(head);
		} catch {
			return null;
		}
		try {
			return {
				doc: normalizeDoc(raw),
				body
			};
		} catch {
			return null;
		}
	}
	/** 写档案：路径 workspaces/<tenant>/sources/<sid>/tables/<tid>/profile.md（YAML 头 + 「## 标签」正文），过全局串行写链。 */
	async writeProfile(tenant, doc) {
		if (doc === null || typeof doc !== "object") throw new DataVoiceError("bad-profile", "doc 必须是 ProfileDoc");
		const t = checkId(tenant, "tenantId");
		const s = checkId(typeof doc.source === "string" ? doc.source : "", "sourceId");
		const tb = checkId(typeof doc.table === "string" ? doc.table : "", "tableId");
		if (typeof doc.updatedAt !== "string") throw new DataVoiceError("bad-profile", "updatedAt 必须是字符串");
		const content = "---\n" + emitYaml(doc) + "\n---\n## 标签\n";
		return this.chain(async () => {
			const file = this.profilePath(t, s, tb);
			await mkdir(path.dirname(file), { recursive: true });
			await writeFile(file, content, "utf8");
		});
	}
};
// src/probes.ts
async function probeSource(cfg) {
	switch (cfg?.kind) {
		case "demo": {
			const root = cfg.params?.demoRoot;
			if (!root) return {
				ok: true,
				detail: "内置示例数据（包内 CSV），开箱可用"
			};
			return await stat(root).catch(() => null) ? {
				ok: true,
				detail: "示例目录存在且可读: " + root
			} : {
				ok: false,
				detail: "demoRoot 不存在或不可读: " + root
			};
		}
		case "local": {
			const root = cfg.params?.rootPath;
			if (!root) return {
				ok: false,
				detail: "缺 params.rootPath（本地文件夹或文件路径）"
			};
			const s = await stat(root).catch(() => null);
			if (!s) return {
				ok: false,
				detail: "rootPath 不存在或不可读: " + root
			};
			return {
				ok: true,
				detail: (s.isDirectory() ? "目录" : "文件") + "存在且可读: " + root
			};
		}
		case "sqlite": {
			const dbPath = cfg.params?.dbPath;
			if (!dbPath) return {
				ok: false,
				detail: "缺 params.dbPath（本地 SQLite 文件路径）"
			};
			try {
				new DatabaseSync(dbPath, { readOnly: true }).close();
				return {
					ok: true,
					detail: "只读连接成功: " + dbPath
				};
			} catch (error) {
				return {
					ok: false,
					detail: "只读连接失败（文件缺失或不是 SQLite 库）: " + error.message
				};
			}
		}
		default: return {
			ok: false,
			detail: "云源 " + cfg?.kind + " 一期未实现（Plan 2），暂不可用"
		};
	}
}
// src/adapters/local.ts
const TABLE_EXTS = [
	"csv",
	"tsv",
	"json",
	"jsonl"
];
const MAX_PROBE_ROWS = 20;
const MAX_SAMPLE_ROWS$1 = 2e3;
const RE_INT = /^-?[0-9]+$/;
const RE_FLOAT = /^-?[0-9]+([.][0-9]+)?([eE][+-]?[0-9]+)?$/;
const RE_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}([ T][0-9]{2}:[0-9]{2}(:[0-9]{2})?)?$/;
function rootOf(cfg) {
	const root = cfg?.params?.rootPath;
	if (typeof root !== "string" || root.trim() === "") throw new DataVoiceError("missing-param", "local 源缺 params.rootPath（文件夹或文件路径）");
	return root;
}
function tableIdOf(relNoExt) {
	return relNoExt.split(path.sep).join("__");
}
function parseDelimited(text, delim) {
	const rows = [];
	let cur = [];
	let field = "";
	let inQ = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (inQ) {
			if (ch === "\"") {
				if (text[i + 1] === "\"") {
					field += "\"";
					i++;
				} else inQ = false;
			} else field += ch;
		} else if (ch === "\"") inQ = true;
		else if (ch === delim) {
			cur.push(field);
			field = "";
		} else if (ch === "\n") {
			cur.push(field);
			rows.push(cur);
			cur = [];
			field = "";
		} else if (ch !== "\r") field += ch;
	}
	if (field !== "" || cur.length > 0) {
		cur.push(field);
		rows.push(cur);
	}
	return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}
/** 列类型推断：前 20 行非空值全 int → int；int/float 混合 → float；全 true/false → bool；
*  全日期字面量 → date；其余 → string（脏值把列降级为 string）。空值集合 → string。 */
function inferColumnType(values) {
	const present = values.map((v) => v.trim()).filter((v) => v !== "");
	if (present.length === 0) return "string";
	if (present.every((v) => RE_INT.test(v))) return "int";
	if (present.every((v) => RE_FLOAT.test(v))) return "float";
	if (present.every((v) => v === "true" || v === "false")) return "bool";
	if (present.every((v) => RE_DATE.test(v))) return "date";
	return "string";
}
async function resolveTableFile(root, tableId) {
	const st = await stat(root).catch(() => null);
	const candidates = [];
	if (st?.isFile()) candidates.push(root);
	else if (st?.isDirectory()) {
		const rel = tableId.split("__").join(path.sep);
		for (const ext of TABLE_EXTS) candidates.push(path.join(root, rel + "." + ext));
	}
	for (const c of candidates) if ((await stat(c).catch(() => null))?.isFile()) return c;
	throw new DataVoiceError("bad-table", "表未找到: " + tableId);
}
function extOf(file) {
	return path.extname(file).toLowerCase().replace(/^\./, "");
}
/** shared：root（目录或文件）→ 表清单。demo 适配器复用（设计：demo = rootPath 指向包内 assets/demo 的 local 特例）。 */
async function listTablesInRoot(root, cfg) {
	let st;
	try {
		st = await stat(root);
	} catch {
		throw new DataVoiceError("bad-path", "rootPath 不存在或不可读: " + root);
	}
	const files = [];
	if (st.isFile()) files.push(root);
	else if (st.isDirectory()) for (const name of (await readdir(root)).sort()) {
		const p = path.join(root, name);
		if ((await stat(p).catch(() => null))?.isFile()) files.push(p);
	}
	const refs = [];
	for (const f of files) {
		const ext = extOf(f);
		if (!TABLE_EXTS.includes(ext)) continue;
		const relNoExt = st.isFile() ? path.basename(f, path.extname(f)) : path.relative(root, f).slice(0, path.relative(root, f).length - path.extname(f).length);
		refs.push({
			sourceId: cfg.id,
			tableId: tableIdOf(relNoExt),
			displayName: path.basename(f, path.extname(f)),
			tags: []
		});
	}
	return refs;
}
/** shared：root + tableId → 归一化 ColumnSchema（各库 schema 差异在此归一化，设计 §6）。 */
async function describeTableInRoot(root, cfg, tableId) {
	const file = await resolveTableFile(root, tableId);
	const ext = extOf(file);
	const probedAt = (/* @__PURE__ */ new Date()).toISOString();
	if (ext === "csv" || ext === "tsv") {
		const rows = parseDelimited(await readFile(file, "utf8"), ext === "tsv" ? "	" : ",");
		if (rows.length === 0) throw new DataVoiceError("bad-data", "表为空（无表头）: " + tableId);
		const header = rows[0].map((h) => h.trim());
		const probe = rows.slice(1, 21);
		return {
			columns: header.map((name, i) => {
				const values = probe.map((r) => (r[i] ?? "").trim());
				const nonEmpty = values.filter((v) => v !== "");
				return {
					name,
					type: inferColumnType(values),
					nullable: values.some((v) => v === ""),
					...nonEmpty.length > 0 ? { sample: nonEmpty[0] } : {}
				};
			}),
			probedAt
		};
	}
	if (ext === "json") {
		let data;
		try {
			data = JSON.parse(await readFile(file, "utf8"));
		} catch {
			throw new DataVoiceError("bad-data", "JSON 解析失败: " + tableId);
		}
		if (!Array.isArray(data)) throw new DataVoiceError("bad-data", "JSON 源须为对象数组: " + tableId);
		const recs = data.slice(0, MAX_PROBE_ROWS).filter((r) => r && typeof r === "object" && !Array.isArray(r));
		if (recs.length === 0) throw new DataVoiceError("bad-data", "JSON 源为空或无对象记录: " + tableId);
		return {
			columns: Object.keys(recs[0]).map((name) => {
				const values = recs.map((r) => r[name] === void 0 ? "" : String(r[name] ?? "")).filter((v) => v !== "");
				const nullable = recs.some((r) => r[name] === void 0 || r[name] === null);
				return {
					name,
					type: inferColumnType(values),
					nullable,
					...values.length > 0 ? { sample: values[0] } : {}
				};
			}),
			probedAt
		};
	}
	if (ext === "jsonl") {
		const lines = (await readFile(file, "utf8")).split(/\r?\n/);
		const recs = [];
		for (const line of lines) {
			const t = line.trim();
			if (!t) continue;
			if (recs.length >= MAX_PROBE_ROWS) break;
			try {
				const parsed = JSON.parse(t);
				if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
				recs.push(parsed);
			} catch {
				throw new DataVoiceError("bad-data", "JSONL 行非法: " + t.slice(0, 60));
			}
		}
		if (recs.length === 0) throw new DataVoiceError("bad-data", "JSONL 源为空: " + tableId);
		const keys = [];
		for (const r of recs) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k);
		return {
			columns: keys.map((name) => {
				const values = recs.map((r) => r[name] === void 0 ? "" : String(r[name] ?? "")).filter((v) => v !== "");
				const nullable = recs.some((r) => r[name] === void 0 || r[name] === null);
				return {
					name,
					type: inferColumnType(values),
					nullable,
					...values.length > 0 ? { sample: values[0] } : {}
				};
			}),
			probedAt
		};
	}
	throw new DataVoiceError("bad-table", "不支持的表扩展名: " + ext);
}
/** shared：root + tableId → 前 n 行（n 截断；上限 2000；n<=0 空）。CSV/TSV 值保持原样字符串。 */
async function sampleTableInRoot(root, cfg, tableId, n) {
	if (!Number.isFinite(n) || n <= 0) return [];
	const limit = Math.min(Math.trunc(n), MAX_SAMPLE_ROWS$1);
	const file = await resolveTableFile(root, tableId);
	const ext = extOf(file);
	if (ext === "csv" || ext === "tsv") {
		const rows = parseDelimited(await readFile(file, "utf8"), ext === "tsv" ? "	" : ",");
		if (rows.length === 0) return [];
		const header = rows[0].map((h) => h.trim());
		return rows.slice(1, 1 + limit).map((r) => {
			const out = {};
			header.forEach((h, i) => {
				out[h] = r[i] ?? "";
			});
			return out;
		});
	}
	if (ext === "json") {
		const data = JSON.parse(await readFile(file, "utf8"));
		if (!Array.isArray(data)) throw new DataVoiceError("bad-data", "JSON 源须为对象数组: " + tableId);
		return data.filter((r) => r && typeof r === "object").slice(0, limit);
	}
	if (ext === "jsonl") {
		const out = [];
		for (const line of (await readFile(file, "utf8")).split(/\r?\n/)) {
			const t = line.trim();
			if (!t) continue;
			if (out.length >= limit) break;
			out.push(JSON.parse(t));
		}
		return out;
	}
	throw new DataVoiceError("bad-table", "不支持的表扩展名: " + ext);
}
const localAdapter = {
	kind: "local",
	auth: "file-picker",
	prerequisites: [],
	listTables: (cfg) => listTablesInRoot(rootOf(cfg), cfg),
	describeSchema: (cfg, tableId) => describeTableInRoot(rootOf(cfg), cfg, tableId),
	sampleRows: (cfg, tableId, n) => sampleTableInRoot(rootOf(cfg), cfg, tableId, n)
};
// src/adapters/demo.ts
function demoRoot(cfg) {
	const custom = cfg?.params?.demoRoot;
	if (typeof custom === "string" && custom.trim() !== "") return custom;
	return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "demo");
}
const demoAdapter = {
	kind: "demo",
	auth: "none",
	prerequisites: [],
	listTables: (cfg) => listTablesInRoot(demoRoot(cfg), cfg),
	describeSchema: (cfg, tableId) => describeTableInRoot(demoRoot(cfg), cfg, tableId),
	sampleRows: (cfg, tableId, n) => sampleTableInRoot(demoRoot(cfg), cfg, tableId, n)
};
// src/adapters/sqlite.ts
const MAX_SAMPLE_ROWS = 2e3;
const TABLE_ID = /^[A-Za-z0-9_.-]+$/;
function dbPathOf(cfg) {
	const p = cfg?.params?.dbPath;
	if (typeof p !== "string" || p.trim() === "") throw new DataVoiceError("missing-param", "sqlite 源缺 params.dbPath（本地 SQLite 文件路径）");
	return p;
}
/** 表名门禁：白名单 + 禁 ..；不过关一律 bad-table（含双引号注入）。 */
function checkTableId(tableId) {
	if (typeof tableId !== "string" || !TABLE_ID.test(tableId) || tableId.includes("..")) throw new DataVoiceError("bad-table", "tableId 不在白名单或含逃逸/注入字符: " + JSON.stringify(tableId));
	return tableId;
}
/** SQLite 标识符：双引号包裹，内部双引号翻倍（白名单下不可达，纵深防御）。 */
function ident(name) {
	return "\"" + name.split("\"").join("\"\"") + "\"";
}
/** 每次调用开→关一个只读连接（无共享状态；只读打开绝不建库/写库）。 */
function withDb(cfg, fn) {
	let db;
	try {
		db = new DatabaseSync(dbPathOf(cfg), { readOnly: true });
	} catch (error) {
		throw new DataVoiceError("bad-path", "SQLite 库打不开（路径不存在或不可读）: " + dbPathOf(cfg) + "（" + error.message + "）");
	}
	try {
		return fn(db);
	} finally {
		db.close();
	}
}
const sqliteAdapter = {
	kind: "sqlite",
	auth: "connection-params",
	prerequisites: [],
	async listTables(cfg) {
		return withDb(cfg, (db) => {
			return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => ({
				sourceId: cfg.id,
				tableId: String(r.name),
				displayName: String(r.name),
				tags: []
			}));
		});
	},
	async describeSchema(cfg, tableId) {
		const safe = checkTableId(tableId);
		return withDb(cfg, (db) => {
			const info = db.prepare("PRAGMA table_info(" + ident(safe) + ")").all();
			const probe = db.prepare("SELECT * FROM " + ident(safe) + " LIMIT 5").all();
			return {
				columns: info.map((c) => {
					const sample = probe.map((r) => r[c.name]).find((v) => v !== null && v !== void 0);
					return {
						name: c.name,
						type: c.type !== void 0 && c.type !== "" ? String(c.type) : "string",
						nullable: c.notnull === 0,
						...sample !== void 0 && sample !== null ? { sample: String(sample) } : {}
					};
				}),
				probedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
		});
	},
	async sampleRows(cfg, tableId, n) {
		if (!Number.isFinite(n) || n <= 0) return [];
		const safe = checkTableId(tableId);
		const limit = Math.min(Math.trunc(n), MAX_SAMPLE_ROWS);
		return withDb(cfg, (db) => {
			return db.prepare("SELECT * FROM " + ident(safe) + " LIMIT ?").all(limit).map((r) => {
				const out = {};
				for (const [k, v] of Object.entries(r)) out[k] = v instanceof Uint8Array ? null : v;
				return out;
			});
		});
	}
};
// src/adapters/contract.ts
const REGISTRY = {
	demo: demoAdapter,
	local: localAdapter,
	sqlite: sqliteAdapter
};
function getAdapter(kind) {
	const a = REGISTRY[kind];
	if (!a) throw new DataVoiceError("not-supported", "源类型 " + kind + " 属 Plan 2 云服务源（BQ/飞书/GWS），一期未实现");
	return a;
}
// src/tools.ts
const LIST_TABLES_LIMIT = 200;
function accessText(kind) {
	switch (kind) {
		case "demo": return "adapter:demo（内置示例 CSV）";
		case "local": return "adapter:local（本地文件/文件夹）";
		case "sqlite": return "adapter:sqlite（本地文件库，只读）";
		default: return "adapter:" + kind;
	}
}
async function findSource(store, sourceId) {
	const cfg = (await store.listSources()).find((s) => s.id === sourceId);
	if (!cfg) throw new DataVoiceError("not-found", "数据源未注册: " + sourceId + "（先登记，或用 datavoice_list_sources 看现有源）");
	return cfg;
}
/** 懒建档（§13 验收 3）：无档案表 → describeSchema + writeProfile（schemaSnapshot + tags=[]）。 */
async function ensureProfile(store, tenant, cfg, tableId) {
	const existing = await store.readProfile(tenant, cfg.id, tableId);
	if (existing) return existing;
	const schema = await getAdapter(cfg.kind).describeSchema(cfg, tableId);
	const now = (/* @__PURE__ */ new Date()).toISOString();
	const doc = {
		source: cfg.id,
		table: tableId,
		updatedAt: now,
		schemaSnapshot: schema,
		tags: [],
		access: accessText(cfg.kind),
		freshness: now,
		rules: []
	};
	await store.writeProfile(tenant, doc);
	return doc;
}
/** 档案全文渲染：YAML 头键值行 + 正文（「## 标签」小节）。 */
function renderProfileText(cfg, tableId, doc, body) {
	const lines = [];
	lines.push("# 表档案 " + doc.source + "." + doc.table);
	lines.push("source: " + doc.source);
	lines.push("table: " + doc.table);
	lines.push("access: " + doc.access);
	lines.push("updatedAt: " + doc.updatedAt);
	if (doc.freshness) lines.push("freshness: " + doc.freshness + "（schema 最后探查时间；数据新鲜度以源为准）");
	lines.push("tags: " + (doc.tags.length > 0 ? doc.tags.join(", ") : "（无）"));
	const snap = doc.schemaSnapshot;
	if (snap) {
		lines.push("schemaSnapshot:");
		for (const c of snap.columns) lines.push("  - " + c.name + ": " + c.type + (c.nullable ? "（可空）" : "") + (c.sample !== void 0 ? " 示例=\"" + c.sample + "\"" : ""));
		lines.push("  探查时间: " + snap.probedAt);
	}
	if (doc.rules.length > 0) {
		lines.push("rules:");
		for (const r of doc.rules) lines.push("  - " + r.id + " [" + r.kind + "] " + r.subject + "（" + r.status + "）");
	} else lines.push("rules: （无）");
	lines.push("---");
	lines.push(body.trim() === "" ? "## 标签\n（暂无条目）" : body.trimEnd());
	return lines.join("\n");
}
function jsonText(_args, value) {
	return [{
		type: "text",
		text: JSON.stringify(value, null, 2)
	}];
}
function rawText(_args, value) {
	return [{
		type: "text",
		text: String(value ?? "")
	}];
}
function createDataVoiceTools(deps) {
	const { store, tenant } = deps;
	return [
		{
			name: "datavoice_list_sources",
			description: "列出 data-voice 已登记的全部数据源（id、kind、名称、visibility/owner 登记、连接参数与最近探查状态）。无参数。需要分析数据时先调用它拿到 sourceId，再用 datavoice_list_tables 看该源的表清单。",
			parameters: {
				type: "object",
				properties: {},
				additionalProperties: false
			},
			output: {
				schema: {
					type: "array",
					items: {
						type: "object",
						properties: {
							id: { type: "string" },
							kind: { type: "string" },
							name: { type: "string" },
							visibility: { type: "string" },
							owner: { type: "string" },
							params: { type: "object" },
							createdAt: { type: "string" },
							lastProbe: { type: "string" },
							probeOk: { type: "boolean" }
						}
					}
				},
				render: jsonText
			},
			async execute() {
				return store.listSources();
			}
		},
		{
			name: "datavoice_list_tables",
			description: "列出数据源下的全部表（tableId + displayName）；无档案的表自动懒建档（登记 schema 快照），无需再单独建档。单次最多返回 200 张表，超出部分被截断。",
			parameters: {
				type: "object",
				properties: { sourceId: {
					type: "string",
					description: "数据源 id，取自 datavoice_list_sources（如 demo / 本地源 id）"
				} },
				required: ["sourceId"],
				additionalProperties: false
			},
			output: {
				schema: {
					type: "array",
					items: {
						type: "object",
						properties: {
							sourceId: { type: "string" },
							tableId: { type: "string" },
							displayName: { type: "string" },
							tags: {
								type: "array",
								items: { type: "string" }
							}
						}
					}
				},
				render: jsonText
			},
			async execute(args) {
				const sourceId = String(args?.sourceId ?? "").trim();
				const cfg = await findSource(store, sourceId);
				const refs = await getAdapter(cfg.kind).listTables(cfg);
				const out = [];
				for (const ref of refs) {
					if (out.length >= LIST_TABLES_LIMIT) break;
					await ensureProfile(store, tenant, cfg, ref.tableId);
					out.push(ref);
				}
				await deps.sync?.();
				return out;
			}
		},
		{
			name: "datavoice_read_profile",
			description: "读一张表的数据档案全文：schema 快照（列名/类型/可空/示例）+ 标签 + 规则 + 正文小节；档案缺失时先自动建档再返回。分析 @ 源.表 引用前先取上下文用。",
			parameters: {
				type: "object",
				properties: {
					sourceId: {
						type: "string",
						description: "数据源 id，取自 datavoice_list_sources"
					},
					tableId: {
						type: "string",
						description: "表的 tableId（datavoice_list_tables 返回值，不是 displayName）"
					}
				},
				required: ["sourceId", "tableId"],
				additionalProperties: false
			},
			output: {
				schema: { type: "string" },
				render: rawText
			},
			async execute(args) {
				const sourceId = String(args?.sourceId ?? "").trim();
				const tableId = String(args?.tableId ?? "").trim();
				const cfg = await findSource(store, sourceId);
				const doc = await ensureProfile(store, tenant, cfg, tableId);
				const file = await store.readProfileFile(tenant, cfg.id, tableId);
				await deps.sync?.();
				return renderProfileText(cfg, tableId, doc, file?.body ?? "");
			}
		},
		{
			name: "datavoice_refresh_schema",
			description: "手动刷新一张表的 schema 快照：重新探查源侧列结构并更新档案的 schemaSnapshot 与 freshness（最后探查时间）；标签/规则保留不动。真实取数始终以源为准，快照只是上下文缓存——怀疑源表结构变化后再调用。",
			parameters: {
				type: "object",
				properties: {
					sourceId: {
						type: "string",
						description: "数据源 id，取自 datavoice_list_sources"
					},
					tableId: {
						type: "string",
						description: "表的 tableId（datavoice_list_tables 返回值）"
					}
				},
				required: ["sourceId", "tableId"],
				additionalProperties: false
			},
			output: {
				schema: {
					type: "object",
					properties: {
						sourceId: { type: "string" },
						tableId: { type: "string" },
						probedAt: { type: "string" },
						columnCount: { type: "number" },
						freshness: { type: "string" }
					},
					additionalProperties: false
				},
				render: jsonText
			},
			async execute(args) {
				const sourceId = String(args?.sourceId ?? "").trim();
				const tableId = String(args?.tableId ?? "").trim();
				const cfg = await findSource(store, sourceId);
				const schema = await getAdapter(cfg.kind).describeSchema(cfg, tableId);
				const now = (/* @__PURE__ */ new Date()).toISOString();
				const existing = await store.readProfile(tenant, cfg.id, tableId);
				const doc = {
					source: cfg.id,
					table: tableId,
					updatedAt: now,
					schemaSnapshot: schema,
					tags: existing?.tags ?? [],
					access: existing?.access ?? accessText(cfg.kind),
					freshness: now,
					rules: existing?.rules ?? []
				};
				await store.writeProfile(tenant, doc);
				await deps.sync?.();
				return {
					sourceId: cfg.id,
					tableId,
					probedAt: schema.probedAt,
					columnCount: schema.columns.length,
					freshness: now
				};
			}
		},
		{
			name: "datavoice_add_source",
			description: "登记一个数据源到 data-voice：kind 决定适配器（demo=内置示例/local=本地文件或文件夹/sqlite=本地 SQLite 库）；登记后用 datavoice_list_tables 浏览表。local 源 params.rootPath 填文件夹或单文件路径（支持 CSV/TSV/JSON/JSONL）；sqlite 源 params.dbPath 填 .db/.sqlite 文件路径。",
			parameters: {
				type: "object",
				properties: {
					id: {
						type: "string",
						description: "源 id，字母数字点连字符，如 bq-sjsj 或 local-sales；登记后用于 @引用前缀"
					},
					kind: {
						type: "string",
						enum: [
							"demo",
							"local",
							"sqlite"
						],
						description: "数据源类型；bq/lark-base/lark-sheet/gws-sheet 属二期"
					},
					name: {
						type: "string",
						description: "显示名，如 销售本地文件"
					},
					visibility: {
						type: "string",
						enum: ["personal", "shared"],
						description: "personal=仅本人可见；shared=团队共享（登记权约束由配置层表达，工具不判定）"
					},
					owner: {
						type: "string",
						description: "登记人署名；缺省填 current-user"
					},
					params: {
						type: "object",
						description: "连接参数键值对：local→{rootPath}；sqlite→{dbPath}；demo→{}",
						properties: {},
						additionalProperties: { type: "string" }
					},
					tags: {
						type: "array",
						items: { type: "string" },
						description: "业务标签（初始维度键：订单/客户/财务等，可自定义），写入源级默认，建档时带入"
					}
				},
				required: [
					"id",
					"kind",
					"name",
					"visibility"
				],
				additionalProperties: false
			},
			output: {
				schema: {
					type: "object",
					properties: {
						id: { type: "string" },
						probeOk: { type: "boolean" },
						probeDetail: { type: "string" },
						visibility: { type: "string" }
					},
					required: [
						"id",
						"probeOk",
						"visibility"
					],
					additionalProperties: false
				},
				render: jsonText
			},
			async execute(args) {
				const paramsRaw = args?.params ?? {};
				const params = {};
				for (const [k, v] of Object.entries(paramsRaw)) params[k] = String(v);
				const probe = await probeSource({
					id: String(args?.id ?? ""),
					kind: String(args?.kind ?? ""),
					params
				});
				const cfg = await store.addSource({
					id: String(args?.id ?? "").trim(),
					kind: String(args?.kind ?? ""),
					name: String(args?.name ?? "").trim() || String(args?.id ?? ""),
					visibility: args?.visibility === "shared" ? "shared" : "personal",
					owner: String(args?.owner ?? "current-user").trim(),
					params
				});
				await deps.sync?.();
				return {
					id: cfg.id,
					probeOk: probe.ok,
					probeDetail: probe.detail,
					visibility: cfg.visibility
				};
			}
		},
		{
			name: "datavoice_remove_source",
			description: "注销一个 data-voice 数据源（从注册表移除；已生成的表档案保留在磁盘，重登记同 id 可复用）。删除前向用户确认。",
			parameters: {
				type: "object",
				properties: { id: {
					type: "string",
					description: "要注销的数据源 id"
				} },
				required: ["id"],
				additionalProperties: false
			},
			output: {
				schema: {
					type: "object",
					properties: {
						id: { type: "string" },
						removed: { type: "boolean" }
					},
					required: ["id", "removed"],
					additionalProperties: false
				},
				render: jsonText
			},
			async execute(args) {
				const id = String(args?.id ?? "").trim();
				await store.removeSource(id);
				await deps.sync?.();
				return {
					id,
					removed: true
				};
			}
		}
	];
}
/** 注册 4 工具到宿主工具注册表（ctx.tools）；返回 disposer（宿主 register 的 disposer 逐个转发）。 */
function registerDataVoiceTools(ctx, deps) {
	const disposers = [];
	for (const def of createDataVoiceTools(deps)) {
		const reg = ctx?.tools?.register;
		if (typeof reg !== "function") continue;
		try {
			const d = reg.call(ctx.tools, def);
			if (typeof d === "function") disposers.push(d);
		} catch (error) {
			ctx?.logger?.warn?.("[data-voice] 工具注册失败 " + def.name + ": " + error.message);
		}
	}
	return () => {
		for (const d of disposers) try {
			d();
		} catch {}
	};
}
// src/snapshot.ts
async function readAllProfiles(store, tenant, sources) {
	const out = [];
	const wsRoot = path.join(store.dataDir, "workspaces", tenant, "sources");
	for (const cfg of sources) {
		let tableIds = [];
		try {
			tableIds = (await readdir(path.join(wsRoot, cfg.id, "tables"), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
		} catch {
			continue;
		}
		for (const tableId of tableIds) {
			const doc = await store.readProfile(tenant, cfg.id, tableId).catch(() => null);
			if (!doc) continue;
			out.push({
				sourceId: cfg.id,
				sourceName: cfg.name,
				kind: cfg.kind,
				visibility: cfg.visibility,
				owner: cfg.owner,
				tableId,
				displayName: doc.table === tableId ? tableId : doc.table,
				tags: doc.tags,
				probedAt: doc.schemaSnapshot?.probedAt ?? doc.freshness ?? doc.updatedAt,
				columns: doc.schemaSnapshot?.columns
			});
		}
	}
	return out;
}
async function buildIndexSnapshot(store, tenant) {
	const sources = await store.listSources();
	const tables = await readAllProfiles(store, tenant, sources);
	return {
		schema: 1,
		generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		sources: sources.map((s) => ({
			id: s.id,
			name: s.name,
			kind: s.kind,
			visibility: s.visibility,
			owner: s.owner,
			params: s.params ?? {},
			...s.lastProbe !== void 0 ? { lastProbe: s.lastProbe } : {},
			...s.probeOk !== void 0 ? { probeOk: s.probeOk } : {}
		})),
		tables
	};
}
/**
* 写快照：宿主数据目录一份 + 每个已注册工作区根一份（client 经 workspaceFiles.read 按
* 工作区绝对路径读取；host cwd≠工作区，2026-12-26 真机实测确认）。best effort。
* 已知局限 v1：新登记工作区在下一次索引变更（工具调用）时才会补写快照。
*/
async function writeIndexSnapshots(store, tenant, workspaceRoots = []) {
	const snap = await buildIndexSnapshot(store, tenant);
	const body = JSON.stringify(snap, null, 2) + "\n";
	const targets = [path.join(store.dataDir, "index.json")].concat(workspaceRoots.map((root) => path.join(root, ".datavoice", "index.json")));
	for (const target of targets) try {
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, body, "utf8");
	} catch {}
}
// src/index.ts
const inject = ["tools", "workspaceRegistry"];
const Config = z.object({
	enabled: z.boolean().default(true),
	dataDir: z.string().default(""),
	activeTenant: z.string().default("default"),
	sources: z.array(z.object({
		id: z.string(),
		kind: z.union([
			"demo",
			"local",
			"sqlite",
			"bq",
			"lark-base",
			"lark-sheet",
			"gws-sheet"
		]),
		name: z.string(),
		visibility: z.union(["personal", "shared"]),
		owner: z.string(),
		params: z.any(),
		tags: z.array(z.string()).default([]),
		createdAt: z.string()
	})).default([])
});
function plainConfig(config) {
	const out = {};
	const src = config && typeof config === "object" ? config : {};
	for (const [k, v] of Object.entries(src)) out[k] = isVolatile(v) ? v.get() : v;
	const sources = (Array.isArray(out.sources) ? out.sources : []).filter((s) => !!s && typeof s === "object").map((s) => ({
		...s,
		params: s.params && typeof s.params === "object" && !Array.isArray(s.params) ? Object.fromEntries(Object.entries(s.params).map(([k, v]) => [k, String(v)])) : {},
		tags: Array.isArray(s.tags) ? s.tags.map((t) => String(t)) : []
	}));
	return {
		enabled: out.enabled === void 0 ? true : Boolean(out.enabled),
		dataDir: typeof out.dataDir === "string" ? out.dataDir : "",
		activeTenant: typeof out.activeTenant === "string" && out.activeTenant.trim() !== "" ? out.activeTenant : "default",
		sources
	};
}
function apply(ctx, config = {}) {
	const plain = plainConfig(config);
	if (!plain.enabled) return () => {};
	let entryId = void 0;
	try {
		entryId = ctx.configEditor?.entries?.().find?.((e) => e.name === "@oh-summy/data-voice");
	} catch {
		entryId = void 0;
	}
	const configEditorReady = !!entryId && typeof ctx.configEditor?.edit === "function";
	let storeOptions;
	if (configEditorReady) {
		if (plain.sources.length === 0) (async () => {
			try {
				const legacyPath = path.join(plain.dataDir || path.join(homedir(), ".datavoice"), "sources.json");
				const raw = JSON.parse(await readFile(legacyPath, "utf8"));
				const legacy = Array.isArray(raw) ? raw : Array.isArray(raw?.sources) ? raw.sources : [];
				if (legacy.length > 0) {
					await ctx.configEditor.edit(entryId, (current) => ({
						...current,
						sources: legacy
					}));
					await rename(legacyPath, legacyPath + ".migrated");
				}
			} catch {}
		})();
		else storeOptions = {
			sources: plain.sources,
			onPersist: async (next) => {
				await ctx.configEditor.edit(entryId, (current) => ({
					...current,
					sources: next
				}));
			}
		};
	} else ctx?.logger?.warn?.("[data-voice] configEditor 不可用——源注册表降级文件模式，面板添加不可用");
	const store = new DataVoiceStore(plain.dataDir, storeOptions);
	try {
		ctx.dataVoice = {
			store,
			probeSource
		};
	} catch (error) {
		ctx?.logger?.warn?.("[data-voice] ctx.dataVoice 挂载失败（ctx 只读？）: " + error.message);
	}
	if (!ctx?.tools?.register) ctx?.logger?.warn?.("[data-voice] 宿主无工具注册表（ctx.tools）——4 个 agent 工具未注册，服务 ctx.dataVoice 仍可用");
	const sync = async () => {
		let roots = [];
		try {
			roots = (ctx.workspaceRegistry?.list?.() ?? []).map((w) => String(w.path));
		} catch {
			roots = [];
		}
		await writeIndexSnapshots(store, plain.activeTenant, roots);
	};
	const toolDisposer = registerDataVoiceTools(ctx, {
		store,
		tenant: plain.activeTenant,
		sync
	});
	sync().catch(() => {});
	return async () => {
		toolDisposer();
		try {
			delete ctx.dataVoice;
		} catch {}
	};
}
export { Config, DataVoiceError, DataVoiceStore, apply, createDataVoiceTools, demoAdapter, getAdapter, inject, localAdapter, probeSource, registerDataVoiceTools, sqliteAdapter };
