import z from "@deepseek-ai/schemastery";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
// src/types.ts
/** 领域错误：code 区分失败类型（dup-id / bad-id / bad-table / corrupt…），detail 是人类可读上下文。 */
var AtlasError = class extends Error {
	code;
	constructor(code, detail) {
		super(detail ? code + ": " + detail : code);
		this.name = "AtlasError";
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
	if (typeof value !== "string" || value.length === 0 || !ID_WHITELIST.test(value) || value.includes("..")) throw new AtlasError("bad-id", what + " 不在白名单 [A-Za-z0-9_.-]+（即计划所称的 [w 反斜杠 . -] 类）或含 .. 逃逸段: " + JSON.stringify(value));
	return value;
}
async function readRegistry(dir) {
	try {
		const raw = await readFile(path.join(dir, "sources.json"), "utf8");
		const data = JSON.parse(raw);
		return Array.isArray(data) ? data : Array.isArray(data?.sources) ? data.sources : [];
	} catch (error) {
		if (error.code === "ENOENT") return [];
		if (error instanceof SyntaxError) throw new AtlasError("corrupt-registry", "sources.json 无法解析——请备份后删除该文件");
		throw new AtlasError("io", "sources.json 读取失败: " + error.message);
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
	if (src === "" || tbl === "") throw new AtlasError("corrupt-profile", "档案 YAML 头缺 source/table 字段");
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
const GLOBAL_CHAIN_KEY = "__DATA_ATLAS_WRITE_CHAIN__";
var AtlasStore = class {
	dataDir;
	/** 全局串行写链：跨 HMR 模块实例唯一（挂在 globalThis，参照 connect-lark globalThis 链注释，防 nested transactions）。 */
	writeChain;
	constructor(dataDir) {
		this.dataDir = path.resolve(dataDir && dataDir.trim() !== "" ? dataDir : path.join(homedir(), ".data-atlas"));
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
			return readRegistry(this.dataDir);
		});
	}
	async addSource(cfg) {
		const id = checkId(cfg?.id ?? "", "sourceId");
		const kind = cfg?.kind;
		if (typeof kind !== "string" || !SOURCE_KINDS.includes(kind)) throw new AtlasError("bad-kind", "kind 非法: " + JSON.stringify(kind));
		const visibility = cfg?.visibility;
		if (typeof visibility !== "string" || !VISIBILITIES.includes(visibility)) throw new AtlasError("bad-visibility", "visibility 非法: " + JSON.stringify(visibility));
		const name = cfg?.name;
		if (typeof name !== "string") throw new AtlasError("bad-source", "name 必须是字符串");
		const owner = cfg?.owner;
		if (typeof owner !== "string") throw new AtlasError("bad-source", "owner 必须是字符串");
		const paramsIn = cfg?.params ?? {};
		if (paramsIn === null || typeof paramsIn !== "object" || Array.isArray(paramsIn)) throw new AtlasError("bad-source", "params 必须是对象");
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
			const sources = await readRegistry(this.dataDir);
			if (sources.some((s) => s.id === id)) throw new AtlasError("dup-id", "源 id 已注册: " + id);
			sources.push(entry);
			await writeRegistry(this.dataDir, sources);
			return entry;
		});
	}
	async removeSource(id) {
		const safe = checkId(id, "sourceId");
		return this.chain(async () => {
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
		if (doc === null || typeof doc !== "object") throw new AtlasError("bad-profile", "doc 必须是 ProfileDoc");
		const t = checkId(tenant, "tenantId");
		const s = checkId(typeof doc.source === "string" ? doc.source : "", "sourceId");
		const tb = checkId(typeof doc.table === "string" ? doc.table : "", "tableId");
		if (typeof doc.updatedAt !== "string") throw new AtlasError("bad-profile", "updatedAt 必须是字符串");
		const content = "---\n" + emitYaml(doc) + "\n---\n## 标签\n";
		return this.chain(async () => {
			const file = this.profilePath(t, s, tb);
			await mkdir(path.dirname(file), { recursive: true });
			await writeFile(file, content, "utf8");
		});
	}
};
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
	if (typeof root !== "string" || root.trim() === "") throw new AtlasError("missing-param", "local 源缺 params.rootPath（文件夹或文件路径）");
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
	throw new AtlasError("bad-table", "表未找到: " + tableId);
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
		throw new AtlasError("bad-path", "rootPath 不存在或不可读: " + root);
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
		if (rows.length === 0) throw new AtlasError("bad-data", "表为空（无表头）: " + tableId);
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
			throw new AtlasError("bad-data", "JSON 解析失败: " + tableId);
		}
		if (!Array.isArray(data)) throw new AtlasError("bad-data", "JSON 源须为对象数组: " + tableId);
		const recs = data.slice(0, MAX_PROBE_ROWS).filter((r) => r && typeof r === "object" && !Array.isArray(r));
		if (recs.length === 0) throw new AtlasError("bad-data", "JSON 源为空或无对象记录: " + tableId);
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
				throw new AtlasError("bad-data", "JSONL 行非法: " + t.slice(0, 60));
			}
		}
		if (recs.length === 0) throw new AtlasError("bad-data", "JSONL 源为空: " + tableId);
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
	throw new AtlasError("bad-table", "不支持的表扩展名: " + ext);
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
		if (!Array.isArray(data)) throw new AtlasError("bad-data", "JSON 源须为对象数组: " + tableId);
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
	throw new AtlasError("bad-table", "不支持的表扩展名: " + ext);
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
	if (typeof p !== "string" || p.trim() === "") throw new AtlasError("missing-param", "sqlite 源缺 params.dbPath（本地 SQLite 文件路径）");
	return p;
}
/** 表名门禁：白名单 + 禁 ..；不过关一律 bad-table（含双引号注入）。 */
function checkTableId(tableId) {
	if (typeof tableId !== "string" || !TABLE_ID.test(tableId) || tableId.includes("..")) throw new AtlasError("bad-table", "tableId 不在白名单或含逃逸/注入字符: " + JSON.stringify(tableId));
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
		throw new AtlasError("bad-path", "SQLite 库打不开（路径不存在或不可读）: " + dbPathOf(cfg) + "（" + error.message + "）");
	}
	try {
		return fn(db);
	} finally {
		db.close();
	}
}
// src/adapters/contract.ts
const REGISTRY = {
	demo: demoAdapter,
	local: localAdapter,
	sqlite: {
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
	}
};
function getAdapter(kind) {
	const a = REGISTRY[kind];
	if (!a) throw new AtlasError("not-supported", "源类型 " + kind + " 属 Plan 2 云服务源（BQ/飞书/GWS），一期未实现");
	return a;
}
// src/index.ts
const inject = [];
const Config = z.object({
	enabled: z.boolean().default(true),
	dataDir: z.string().default(""),
	activeTenant: z.string().default("default")
});
function apply(ctx, config = {}) {
	return () => {};
}
export { AtlasError, AtlasStore, Config, apply, demoAdapter, getAdapter, inject, localAdapter };
