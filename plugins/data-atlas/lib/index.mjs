import z from "@deepseek-ai/schemastery";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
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
export { AtlasError, AtlasStore, Config, apply, inject };
