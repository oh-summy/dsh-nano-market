import { createRequire } from "node:module";
import z from "@deepseek-ai/schemastery";
import { isVolatile } from "@deepseek-ai/cosmokit";
import os, { homedir } from "node:os";
import { AsyncLocalStorage } from "node:async_hooks";
import { chmod, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto, { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { execFile, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import fs, { accessSync, constants, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import net from "node:net";
import http from "node:http";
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
// src/sql-util.ts
const SOURCE_KINDS = [
	"demo",
	"local",
	"sqlite",
	"pg",
	"mysql",
	"clickhouse",
	"bq",
	"lark-base",
	"lark-sheet",
	"gws-sheet"
];
const KIND_LABEL = {
	demo: "示例数据",
	local: "本地文件 / 文件夹",
	sqlite: "SQLite 数据库",
	pg: "PostgreSQL 数据库",
	mysql: "MySQL / MariaDB 数据库",
	clickhouse: "ClickHouse 数据库",
	bq: "BigQuery 数据仓库",
	"lark-sheet": "飞书电子表格",
	"lark-base": "飞书多维表格",
	"gws-sheet": "Google 表格"
};
function clampLimit(n, fallback = 50, max = 2e3) {
	if (n === void 0 || n === null || n === "") return fallback;
	const v = Math.trunc(Number(n));
	if (!Number.isFinite(v) || v <= 0) return 0;
	return Math.min(max, v);
}
/** 数据库标识符安全校验（库名/表名单段）：拒绝空值、控制字符、分号及 '..' 逃逸段。 */
function assertIdentPart(name, label = "标识符") {
	const s = String(name ?? "");
	const hasCtrl = Array.from(s).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
	if (!s || s.length > 128 || s === "." || s === ".." || s.includes("..") || s.includes(";") || hasCtrl) throw new DataVoiceError("bad-table", label + " 不合法: " + JSON.stringify(s).slice(0, 80));
	return s;
}
function quoteIdent(name) {
	return "\"" + assertIdentPart(name, "标识符").split("\"").join("\"\"") + "\"";
}
const BT$1 = String.fromCharCode(96);
/** 将数据库列类型归一化为通用逻辑类型（int/float/bool/date/string）。 */
function mapColumnType(rawType, columnType = "") {
	const t = String(rawType || "").replace(/^Nullable\(/i, "").replace(/\)$/, "").toUpperCase().trim();
	const full = String(columnType || "").toLowerCase();
	if (t === "TINYINT" && full.startsWith("tinyint(1)")) return "bool";
	if (["BOOL", "BOOLEAN"].includes(t)) return "bool";
	if (/^(INT|INTEGER|BIGINT|SMALLINT|TINYINT|MEDIUMINT|INT64|INTEGER64|UINT\d+|INT8|INT16|INT32|YEAR)\b/.test(t)) return "int";
	if (/^(FLOAT|DOUBLE|REAL|FLOAT64|NUMERIC|DECIMAL|BIGNUMERIC)\b/.test(t)) return "float";
	if (/^(DATE|DATETIME|TIMESTAMP|TIME)\b/.test(t)) return "date";
	return "string";
}
/** 深度清洗为 lossless JSON：undefined/NaN/Infinity→null、bigint→number、Date→ISO 串、循环引用→"[Circular]"。 */
function toLossless(v, depth = 0, seen = /* @__PURE__ */ new WeakSet()) {
	if (v === void 0 || v === null) return null;
	if (typeof v === "number") return Number.isFinite(v) ? v : null;
	if (typeof v === "boolean" || typeof v === "string") return v;
	if (typeof v === "bigint") return Number(v);
	if (v instanceof Date) return v.toISOString();
	if (typeof v !== "object") return String(v);
	if (seen.has(v)) return "[Circular]";
	seen.add(v);
	if (Array.isArray(v)) {
		const arr = depth < 10 ? v.map((x) => toLossless(x, depth + 1, seen)) : [];
		seen.delete(v);
		return arr;
	}
	const o = {};
	if (depth < 10) for (const [k, val] of Object.entries(v)) o[k] = toLossless(val, depth + 1, seen);
	seen.delete(v);
	return o;
}
/** 预览行清洗：限制行数、转为纯 JSON 安全值、单元格字符串截断 80 字符。 */
function sanitizePreviewRows(rows, maxRows = 5) {
	if (!Array.isArray(rows)) return [];
	const out = [];
	for (const r of rows.slice(0, maxRows)) {
		if (!r || typeof r !== "object") continue;
		const o = {};
		for (const [k, val] of Object.entries(r)) {
			const v = toLossless(val);
			o[k] = typeof v === "string" ? v.slice(0, 80) : v;
		}
		out.push(o);
	}
	return out;
}
function colNamesOf(rows, maxCols = 24) {
	return Array.from(new Set(rows.flatMap((r) => r && typeof r === "object" ? Object.keys(r) : []))).slice(0, maxCols);
}
function mdCell(v) {
	if (v === null || v === void 0) return "";
	return (typeof v === "object" ? JSON.stringify(toLossless(v)) : String(v)).split("|").join("\\|").split("\n").join(" ").replace(/\s+/g, " ").slice(0, 100);
}
function renderMarkdownTable(rows, colsHint) {
	const cols = colsHint && colsHint.length ? colsHint : colNamesOf(rows, 12);
	if (!cols.length || !rows.length) return "（无数据行）";
	return [
		"| " + cols.map(mdCell).join(" | ") + " |",
		"| " + cols.map(() => "---").join(" | ") + " |",
		...rows.map((r) => "| " + cols.map((c) => mdCell(r[c])).join(" | ") + " |")
	].join("\n");
}
/** 连接参数脱敏：剔除密码/密钥/token 等敏感键，用于快照、预览指纹与工具返回（唯一事实源） */
/** 连接参数脱敏：只剔除真正的密码/密钥类字段（不误伤飞书 spreadsheetToken/appToken 等非敏感文档标识） */
function sanitizeParamsForSnapshot(params = {}) {
	const out = {};
	for (const [k, v] of Object.entries(params || {})) {
		if (/password|passwd|pwd|secret|access_token|refresh_token|auth_token|private_key|api_key|apikey|credential|^token$/i.test(k)) continue;
		out[k] = String(v);
	}
	return out;
}
/**
* 统一 SQL 词法扫描器（按方言区分注释与运算符）：
* - # 仅在 MySQL（dialect === "mysql"）下视为行注释；PG 中 # 是合法的 JSON 路径/位运算运算符，绝不可当注释吞行！
* - -- 注释：MySQL 要求 -- 后必须跟空白/控制符（--1 是减号减负一）；PG/SQLite/CH/BQ 标准 SQL 中 -- 无需空格。
* - 未闭合字符串、美元引用或块注释、嵌套块注释直接抛 bad-sql（杜绝未闭合或方言差异吞掉后续写操作）。
*/
function lexSql(sql, opts = {}) {
	const dialect = opts.dialect || "";
	const isMySQL = dialect === "mysql";
	const keepLength = !!opts.keepLength;
	const doubleQuoteIsString = !!opts.doubleQuoteIsString;
	let out = "";
	let i = 0;
	const n = sql.length;
	const pushBlank = (ch) => {
		out += keepLength ? ch : " ";
	};
	while (i < n) {
		const ch = sql[i], next = sql[i + 1];
		if (ch === "-" && next === "-" && (!isMySQL || i + 2 >= n || /[\s\x00-\x1f]/.test(sql[i + 2])) || ch === "#" && (isMySQL || dialect === "bq")) {
			while (i < n && sql[i] !== String.fromCharCode(10)) {
				pushBlank(" ");
				i++;
			}
			continue;
		}
		if (ch === "/" && next === "*") {
			i += 2;
			pushBlank(" ");
			pushBlank(" ");
			let closed = false;
			while (i < n) {
				if (sql[i] === "/" && sql[i + 1] === "*") throw new DataVoiceError("bad-sql", "SQL 不允许嵌套块注释");
				if (sql[i] === "*" && sql[i + 1] === "/") {
					pushBlank(" ");
					pushBlank(" ");
					i += 2;
					closed = true;
					break;
				}
				pushBlank(sql[i] === "\n" ? "\n" : " ");
				i++;
			}
			if (!closed) throw new DataVoiceError("bad-sql", "SQL 含未闭合块注释");
			continue;
		}
		if (ch === "'") {
			out += keepLength ? "'" : "''";
			i++;
			let closed = false;
			while (i < n) {
				if (sql[i] === "'") {
					if (sql[i + 1] === "'") {
						out += keepLength ? "  " : "";
						i += 2;
						continue;
					}
					out += keepLength ? "'" : "";
					i++;
					closed = true;
					break;
				}
				out += keepLength ? sql[i] === "\n" ? "\n" : " " : "";
				i++;
			}
			if (!closed) throw new DataVoiceError("bad-sql", "SQL 含未闭合的单引号字符串");
			continue;
		}
		if (ch === "\"" || ch === BT$1) {
			const keepContent = keepLength && !(ch === "\"" && doubleQuoteIsString);
			out += keepLength ? ch : "id";
			i++;
			let closed = false;
			while (i < n) {
				if (sql[i] === ch) {
					if (sql[i + 1] === ch) {
						out += keepContent ? ch + ch : keepLength ? "  " : "";
						i += 2;
						continue;
					}
					out += keepLength ? ch : "";
					i++;
					closed = true;
					break;
				}
				out += keepContent ? sql[i] : keepLength ? sql[i] === "\n" ? "\n" : " " : "";
				i++;
			}
			if (!closed) throw new DataVoiceError("bad-sql", "SQL 含未闭合的引号标识符");
			continue;
		}
		if (ch === "$") {
			const m = new RegExp(String.fromCharCode(92) + "$(?:[A-Za-z_][A-Za-z0-9_]*)?\\$").exec(sql.slice(i));
			if (m) {
				const tag = m[0];
				const endIdx = sql.indexOf(tag, i + tag.length);
				if (endIdx < 0) throw new DataVoiceError("bad-sql", "SQL 含未闭合的美元引用字符串");
				const seg = sql.slice(i, endIdx + tag.length);
				out += keepLength ? seg.split("").map((c) => c === "\n" ? "\n" : " ").join("") : "''";
				i = endIdx + tag.length;
				continue;
			}
		}
		out += ch;
		i++;
	}
	return out;
}
const FORBIDDEN_SQL = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|REPLACE|ATTACH|DETACH|PRAGMA|VACUUM|MERGE|GRANT|REVOKE|COPY|INTO|OUTFILE|DUMPFILE|EXEC|EXECUTE|CALL|LOAD_EXTENSION|LOAD_FILE|SET|COMMIT|ROLLBACK)\b/i;
/**
* 严格只读 SQL 校验：按源方言（dialect）准确识别注释（MySQL 的 # 与 -- 空白规则 vs PG 的 # 运算符），
* 跨方言统一拒绝反斜杠、可执行注释 /*!、嵌套块注释和未闭合字符串，只允许单条 SELECT/WITH。
*/
function assertReadOnlySql(input, dialect) {
	const s = String(input || "").trim().replace(/;+\s*$/, "").trim();
	if (!s) throw new DataVoiceError("bad-sql", "SQL 不能为空");
	if (s.includes(String.fromCharCode(92))) throw new DataVoiceError("bad-sql", "SQL 不允许包含反斜杠转义字符");
	if (s.includes("/*!")) throw new DataVoiceError("bad-sql", "SQL 不允许包含可执行注释（/*!...*/）");
	const code = lexSql(s, { dialect });
	if (!/^\s*(SELECT\b|WITH\b)/i.test(code)) throw new DataVoiceError("bad-sql", "仅支持只读 SELECT 或 WITH 查询，禁止写操作");
	if (code.includes(";")) throw new DataVoiceError("bad-sql", "禁止包含多条 SQL 语句（分号逃逸）");
	if (FORBIDDEN_SQL.test(code)) throw new DataVoiceError("bad-sql", "SQL 含非只读关键字（仅允许 SELECT/WITH 只读查询，禁止 INTO/SET/写表/文件函数）");
	return s;
}
/** 等长遮蔽 SQL 非代码区（保留引号首尾边界，索引与原文一致），供表名定位使用 */
function maskLiteralsKeepLen(sql, opts) {
	return lexSql(sql, {
		keepLength: true,
		dialect: opts?.dialect,
		doubleQuoteIsString: opts?.doubleQuoteIsString
	});
}
/**
* 为只读 SQL 追加/收紧返回行数限制：
* - 双引号内容在扫描中视为非代码（不会把 "LIMIT 5" 字符串或引号内括号误当子句/深度）；
* - 识别括号深度 0 的顶层 LIMIT n、MySQL 逗号分页 LIMIT offset,count（保留 offset 只收紧 count）以及 LIMIT ALL/FETCH 变体；
* - 对无法安全改写的 LIMIT/FETCH 变体直接返回原 SQL（调用方统一有 .slice(0, limit) 截断），绝不拼出双 LIMIT 语法错；
* - CTE 不外包派生表（兼容 MySQL），尾注释移到新 LIMIT 之后避免吞掉 LIMIT 或右括号。
*/
function wrapSqlWithLimit(cleanSql, limit, dialect) {
	const n = Math.max(1, Math.min(2e3, Math.trunc(limit) || 50));
	const clean = cleanSql.trim().replace(/;+\s*$/, "").trim();
	const masked = maskLiteralsKeepLen(clean, {
		dialect,
		doubleQuoteIsString: true
	});
	const depths = new Array(masked.length);
	let depth = 0;
	for (let i = 0; i < masked.length; i++) {
		depths[i] = depth;
		if (masked[i] === "(") depth++;
		else if (masked[i] === ")") depth = Math.max(0, depth - 1);
	}
	const kwRe = /\b(LIMIT|FETCH)\b/gi;
	let km = null;
	while ((km = kwRe.exec(masked)) !== null) {
		if (depths[km.index] !== 0) continue;
		if (km[1].toUpperCase() === "FETCH") return clean;
		const rest = masked.slice(km.index);
		const commaLim = /^LIMIT\s+(\d+)\s*,\s*(\d+)/i.exec(rest);
		if (commaLim) {
			if (Number(commaLim[2]) <= n) return clean;
			const countStart = km.index + commaLim[0].lastIndexOf(commaLim[2]);
			return clean.slice(0, countStart) + String(n) + clean.slice(countStart + commaLim[2].length);
		}
		const numLim = /^LIMIT\s+(\d+)/i.exec(rest);
		if (numLim) {
			if (Number(numLim[1]) <= n) return clean;
			const numStart = km.index + numLim[0].length - numLim[1].length;
			return clean.slice(0, numStart) + String(n) + clean.slice(numStart + numLim[1].length);
		}
		return clean;
	}
	let lastCode = masked.length - 1;
	while (lastCode >= 0 && /\s/.test(masked[lastCode])) lastCode--;
	const body = clean.slice(0, lastCode + 1);
	const tail = clean.slice(lastCode + 1);
	const hasTail = tail.trim().length > 0;
	if (/^\s*WITH\b/i.test(masked)) return body + (hasTail ? "\nLIMIT " + n + "\n" + tail : " LIMIT " + n);
	return "SELECT * FROM (" + body + ") AS _dv_sub LIMIT " + n + (hasTail ? "\n" + tail : "");
}
// src/profile.ts
/** 推荐的规则类型名（仅作提示候选，用户可输入任意自定义类型名如「A 规则」）。 */
const SUGGESTED_RULE_KINDS = [
	"业务规则",
	"计算公式",
	"枚举场景",
	"反问规则",
	"连表规则",
	"示例 SQL"
];
/** 旧草稿英文桶名 → 推荐类型中文名（仅用于一次性平滑迁移，不作为限制）。 */
const LEGACY_BUCKET_KIND_MAP = {
	ask_users: "反问规则",
	business_rules: "业务规则",
	metrics: "计算公式",
	enum_scenarios: "枚举场景",
	join_rules: "连表规则",
	example_sql: "示例 SQL"
};
function normalizeRuleKind(kind) {
	const s = String(kind ?? "").trim();
	if (!s) return "业务规则";
	if (LEGACY_BUCKET_KIND_MAP[s]) return LEGACY_BUCKET_KIND_MAP[s];
	return s;
}
function isPlainObj(v) {
	return !!v && typeof v === "object" && !Array.isArray(v);
}
function bad(msg) {
	throw new DataVoiceError("bad-profile", msg);
}
function reqStr(v, field, maxLen, label) {
	if (typeof v !== "string" || v.trim() === "") bad(label + "（" + field + "）必填且为非空字符串");
	const s = v.trim();
	if (s.length > maxLen) bad(label + "（" + field + "）过长，上限 " + maxLen + " 字符");
	return s;
}
function optStr(v, field, maxLen, label) {
	if (v === void 0 || v === null || v === "") return void 0;
	return reqStr(v, field, maxLen, label);
}
function cleanKeywords(v) {
	if (v === void 0 || v === null) return [];
	if (!Array.isArray(v)) bad("关键词 keywords 必须是字符串数组");
	const out = [];
	for (const x of v) {
		if (typeof x !== "string") bad("关键词 keywords 每一项都必须是字符串");
		const s = x.trim();
		if (!s || s.length > 40) bad("关键词不能为空且单个不超过 40 字符");
		if (!out.includes(s)) out.push(s);
	}
	if (out.length > 16) bad("关键词最多 16 个");
	return out;
}
function cleanRuleKind(input, fallbackKind) {
	const s = normalizeRuleKind(input.kind !== void 0 && input.kind !== "" ? input.kind : input.bucket !== void 0 && input.bucket !== "" ? input.bucket : fallbackKind);
	if (s.length > 24) bad("规则类型 kind 过长（最多 24 个字符，可自定义如「业务规则」「A 规则」）");
	return s;
}
function cleanOverview(input, current, patch = false) {
	if (!isPlainObj(input)) bad("概述 overview 必须是 JSON 对象");
	const merged = { ...current ? { ...current } : {
		summary: "",
		when_to_use: "",
		keywords: []
	} };
	for (const k of [
		"summary",
		"when_to_use",
		"when_not_to_use",
		"grain",
		"keywords"
	]) if (Object.prototype.hasOwnProperty.call(input, k)) merged[k] = input[k];
	if (patch && !current) bad("概述合并缺少基准值");
	const out = {
		summary: reqStr(merged.summary, "summary", 200, "一句话概述 summary"),
		when_to_use: reqStr(merged.when_to_use, "when_to_use", 500, "什么时候使用 when_to_use"),
		keywords: cleanKeywords(merged.keywords)
	};
	const wnu = optStr(merged.when_not_to_use, "when_not_to_use", 500, "不适用场景 when_not_to_use");
	const grain = optStr(merged.grain, "grain", 120, "粒度 grain");
	if (wnu !== void 0) out.when_not_to_use = wnu;
	if (grain !== void 0) out.grain = grain;
	return out;
}
/** 通用规则载荷校验：rules_name + content 必填，kind 支持任意自定义类型，sql / cases 为可选附加结构（sql 强制只读）。 */
function cleanRulePayload(bucketHint, input, fallbackKind) {
	if (!isPlainObj(input)) bad("规则内容必须是 JSON 对象");
	const rules_name = reqStr(input.rules_name, "rules_name", 60, "规则名称");
	const content = reqStr(input.content, "content", 4e3, "规则内容");
	const kind = cleanRuleKind(input, fallbackKind || (bucketHint !== void 0 && bucketHint !== "" ? String(bucketHint) : void 0));
	const out = {
		rules_name,
		kind,
		content,
		origin: input.origin === void 0 || input.origin === null || input.origin === "" ? "business" : input.origin === "engineer" || input.origin === "business" ? input.origin : bad("origin 只能是 engineer 或 business")
	};
	if (input.sql !== void 0 && input.sql !== null && String(input.sql).trim() !== "") out.sql = assertReadOnlySql(String(input.sql).trim());
	else if (kind === "示例 SQL") bad("示例 SQL 类型的规则必须提供只读 SQL 代码（sql 字段），且不能是简单裸 COUNT(*)");
	if (out.sql && !/\b(WHERE|GROUP BY|JOIN)\b/i.test(out.sql)) bad("示例 SQL 需包含典型条件（WHERE / GROUP BY / JOIN 之一），不能只是无过滤的简单查询");
	if (Array.isArray(input.cases) && input.cases.length > 0) out.cases = input.cases.slice(0, 20).map((c, i) => {
		if (!isPlainObj(c)) bad("cases[" + i + "] 需为 { scene, values }");
		const scene = reqStr(c.scene, "scene", 120, "枚举场景");
		if (!Array.isArray(c.values) || c.values.length === 0) bad("cases[" + i + "].values 枚举子集不能为空");
		const values = [];
		for (const v of c.values) {
			const vs = reqStr(String(v ?? ""), "values", 80, "枚举值");
			if (!values.includes(vs)) values.push(vs);
		}
		return {
			scene,
			values
		};
	});
	else if (kind === "枚举场景") bad("枚举场景类型的规则建议附带结构化 cases（[{ scene: \"场景\", values: [\"枚举值\"] }]）以明确各场景枚举子集");
	return out;
}
function createDraftProfile(init) {
	const now = init.now || (/* @__PURE__ */ new Date()).toISOString();
	const tname = init.scope === "table" ? String(init.tableName || "") : init.sourceId;
	const p = {
		version: 1,
		scope: init.scope,
		table_name: tname,
		table_source: init.sourceKind,
		source_id: init.sourceId,
		updatedAt: now,
		overview: {
			summary: String(init.displayName || tname),
			when_to_use: "（待完善：自动建档草稿，建议补充该表/源适合回答什么业务问题）",
			keywords: []
		},
		overview_status: "draft",
		rules: [],
		pending: [],
		tags: Array.isArray(init.tags) ? init.tags.map(String) : []
	};
	if (init.schemaSnapshot) p.schemaSnapshot = init.schemaSnapshot;
	if (init.displayName && init.displayName !== tname) p.displayName = init.displayName;
	if (init.access) p.access = init.access;
	if (init.note && init.note.trim()) p.note = init.note.trim();
	if (init.schemaSnapshot?.probedAt) p.freshness = init.schemaSnapshot.probedAt;
	return p;
}
function normalizeLoadedProfile(raw) {
	if (!isPlainObj(raw) || raw.version !== 1) bad("数据档案 version 必须为 1 且为 JSON 对象");
	const scope = raw.scope === "source" ? "source" : raw.scope === "table" ? "table" : bad("scope 必须为 source 或 table");
	const source_id = reqStr(raw.source_id, "source_id", 200, "数据档案");
	const table_name = reqStr(raw.table_name, "table_name", 200, "数据档案");
	const table_source = reqStr(raw.table_source, "table_source", 60, "数据档案");
	const overview = cleanOverview(raw.overview);
	const rules = [];
	if (Array.isArray(raw.rules)) for (const item of raw.rules) {
		if (!isPlainObj(item)) continue;
		const clean = cleanRulePayload(void 0, item);
		rules.push({
			...clean,
			rules_id: Number(item.rules_id)
		});
	}
	else if (isPlainObj(raw.rules)) {
		for (const [b, arr] of Object.entries(raw.rules)) {
			if (!Array.isArray(arr)) continue;
			for (const item of arr) {
				if (!isPlainObj(item)) continue;
				const clean = cleanRulePayload(b, item, LEGACY_BUCKET_KIND_MAP[b] || b);
				rules.push({
					...clean,
					rules_id: Number(item.rules_id)
				});
			}
		}
		rules.sort((a, b) => a.rules_id - b.rules_id);
	}
	const p = {
		version: 1,
		scope,
		table_name,
		table_source,
		source_id,
		updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : (/* @__PURE__ */ new Date()).toISOString(),
		overview,
		overview_status: raw.overview_status === "ready" ? "ready" : "draft",
		rules,
		pending: Array.isArray(raw.pending) ? raw.pending.filter(isPlainObj).map((x) => x) : [],
		tags: Array.isArray(raw.tags) ? raw.tags.map(String) : []
	};
	if (raw.schemaSnapshot && typeof raw.schemaSnapshot === "object") p.schemaSnapshot = raw.schemaSnapshot;
	if (typeof raw.freshness === "string") p.freshness = raw.freshness;
	if (typeof raw.access === "string") p.access = raw.access;
	if (typeof raw.displayName === "string") p.displayName = raw.displayName;
	if (typeof raw.note === "string") p.note = raw.note;
	return p;
}
function maxRulesId(p) {
	let m = 0;
	for (const r of p.rules) if (Number.isInteger(r.rules_id) && r.rules_id > m) m = r.rules_id;
	return m;
}
function ruleTargetDescription(p) {
	if (p.action === "update_overview") return "更新「概述」部分（什么时候用）";
	const kind = normalizeRuleKind(p.kind || p.bucket);
	if (p.action === "update_rule") return "修改已有规则 #" + String(p.target_id) + "（类型「" + kind + "」，保留原编号）";
	return "新增规则（类型「" + kind + "」，批准后自动分配新编号）";
}
function buildProposal(profile, input, opts) {
	if (!input || typeof input !== "object" || Array.isArray(input)) throw new DataVoiceError("bad-rule", "提案参数必须是 JSON 对象");
	if (!opts?.skipCategoryCheck) {
		if (input.category_check === "not_allowed") return {
			nextProfile: profile,
			filtered: {
				action: "discarded",
				message: "三分类判断为 not_allowed（不能写：一次性临时条件/具体数值结果/敏感信息/未确认猜测），已按规范丢弃，不写入数据档案。"
			}
		};
		if (input.category_check === "not_now") return {
			nextProfile: profile,
			filtered: {
				action: "deferred",
				message: "三分类判断为 not_now（暂缓写：尚未验证通用性或档案已覆盖），本次不写入数据档案。"
			}
		};
		if (input.category_check !== "must_write") throw new DataVoiceError("bad-rule", "category_check 必填，且只能是 must_write（必须写）/ not_allowed（不能写）/ not_now（不需要现在写）");
	}
	const rationale = reqStr(input.rationale, "rationale", 400, "写入理由 rationale");
	const minRationale = opts?.skipCategoryCheck ? 1 : 10;
	if (rationale.length < minRationale) throw new DataVoiceError("bad-rule", "写入理由 rationale 至少 " + minRationale + " 个字（AI 提案须说明为什么这条经验值得长期写进数据档案）");
	let action = "add_rule";
	if (input.action !== void 0) action = input.action;
	const origin = input.origin === "engineer" ? "engineer" : "business";
	const now = opts?.now || (/* @__PURE__ */ new Date()).toISOString();
	const pending_id = opts?.id || "p_" + randomUUID().replace(/-/g, "").slice(0, 10);
	let item;
	if (action === "update_overview") {
		const cleaned = cleanOverview(input.overview, profile.overview, true);
		const partial = {};
		const src = input.overview || {};
		for (const k of [
			"summary",
			"when_to_use",
			"when_not_to_use",
			"grain",
			"keywords"
		]) if (Object.prototype.hasOwnProperty.call(src, k)) partial[k] = cleaned[k];
		if (profile.scope === "source") delete partial.grain;
		item = {
			pending_id,
			action,
			origin,
			overview: partial,
			rationale,
			proposedAt: now
		};
	} else if (action === "update_rule") {
		const tid = Number(input.target_id);
		if (!Number.isInteger(tid) || tid <= 0) throw new DataVoiceError("bad-rule", "update_rule 必须提供要修改的已有规则 target_id");
		if (!profile.rules.some((r) => r.rules_id === tid)) throw new DataVoiceError("not-found", "要修改的规则 #" + tid + " 不存在");
		const prevEntry = profile.rules.find((r) => r.rules_id === tid);
		const clean = cleanRulePayload(void 0, input.cases === void 0 && prevEntry && prevEntry.cases ? {
			...input,
			cases: prevEntry.cases
		} : input);
		item = {
			pending_id,
			action,
			...clean,
			target_id: tid,
			rationale,
			proposedAt: now
		};
	} else if (action === "add_rule") item = {
		pending_id,
		action: "add_rule",
		...cleanRulePayload(void 0, input),
		rationale,
		proposedAt: now
	};
	else throw new DataVoiceError("bad-rule", "action 只能是 add_rule / update_rule / update_overview");
	const next = {
		...profile,
		pending: profile.pending.slice()
	};
	const normName = (n) => String(n || "").replace(/[\s_\-·]/g, "").toLowerCase();
	const stripTail = (s) => s.replace(/(规则|口径|计算规则|规则说明|规范|说明)+$/g, "");
	const isGenericSuffix = (s) => /^[\u4e00-\u9fa5]*$/.test(s) && s.length <= 8;
	const normNew = normName(String(item.rules_name || ""));
	const dupIdx = next.pending.findIndex((x) => {
		if (x.action !== item.action || (x.target_id || 0) !== (item.target_id || 0)) return false;
		if (item.action === "update_overview") return true;
		if (x.rules_name === item.rules_name) return true;
		const nx = normName(String(x.rules_name || ""));
		const sa = stripTail(normNew);
		const sb = stripTail(nx);
		if (sa && sa === sb) return true;
		if (sa.length >= 4 && sb.startsWith(sa) && isGenericSuffix(sb.slice(sa.length))) return true;
		if (sb.length >= 4 && sa.startsWith(sb) && isGenericSuffix(sa.slice(sb.length))) return true;
		return false;
	});
	if (dupIdx >= 0) {
		item = {
			...next.pending[dupIdx],
			...item,
			pending_id: next.pending[dupIdx].pending_id
		};
		next.pending[dupIdx] = item;
	} else next.pending.push(item);
	next.updatedAt = now;
	return {
		nextProfile: next,
		proposal: item
	};
}
function approveProfileChange(profile, input, now = (/* @__PURE__ */ new Date()).toISOString()) {
	const next = {
		...profile,
		overview: {
			...profile.overview,
			keywords: profile.overview.keywords.slice()
		},
		rules: profile.rules.map((r) => ({ ...r })),
		pending: profile.pending.slice()
	};
	let item;
	if (input.pendingId) {
		const idx = next.pending.findIndex((x) => x.pending_id === input.pendingId);
		if (idx < 0) throw new DataVoiceError("not-found", "待审批提案不存在或已被处理: " + input.pendingId);
		item = next.pending[idx];
		next.pending.splice(idx, 1);
	} else if (input.direct) {
		const res = buildProposal(profile, {
			...input.direct,
			rationale: input.direct.rationale ? String(input.direct.rationale) : "本人在对话/面板中确认直接写入"
		}, {
			now,
			skipCategoryCheck: input.direct.category_check !== void 0 ? false : true
		});
		if (!res.proposal) throw new DataVoiceError("bad-rule", "直接入库内容未通过校验");
		item = res.proposal;
	} else throw new DataVoiceError("bad-rule", "审批需指定 pendingId 或提供直接入库内容");
	if (item.kind === void 0 && item.bucket) item.kind = normalizeRuleKind(item.bucket);
	let assignedRulesId;
	if (item.action === "update_overview" && item.overview) {
		const prevKws = Array.isArray(next.overview.keywords) ? next.overview.keywords : [];
		const nextClean = cleanOverview(item.overview, next.overview, true);
		nextClean.keywords = Array.from(/* @__PURE__ */ new Set([...prevKws, ...Array.isArray(nextClean.keywords) ? nextClean.keywords : []])).slice(0, 16);
		if (next.scope === "source") delete nextClean.grain;
		next.overview = nextClean;
		next.overview_status = "ready";
	} else if (item.action === "add_rule") {
		const entryName = String(item.rules_name);
		const existIdx = next.rules.findIndex((r) => r.rules_name === entryName);
		const entry = {
			rules_id: existIdx >= 0 ? next.rules[existIdx].rules_id : maxRulesId(next) + 1,
			rules_name: entryName,
			kind: normalizeRuleKind(item.kind),
			content: String(item.content),
			origin: item.origin || "business"
		};
		if (item.sql) entry.sql = item.sql;
		if (item.cases) entry.cases = item.cases.map((c) => ({
			scene: c.scene,
			values: c.values.slice()
		}));
		if (existIdx >= 0) {
			assignedRulesId = entry.rules_id;
			next.rules[existIdx] = entry;
		} else {
			assignedRulesId = entry.rules_id;
			next.rules.push(entry);
		}
		next.rules.sort((a, b) => a.rules_id - b.rules_id);
	} else if (item.action === "update_rule") {
		const tid = Number(item.target_id);
		const idx = next.rules.findIndex((r) => r.rules_id === tid);
		if (idx < 0) throw new DataVoiceError("not-found", "目标规则 #" + tid + " 已不存在，无法修改");
		const entry = {
			rules_id: tid,
			rules_name: String(item.rules_name),
			kind: normalizeRuleKind(item.kind),
			content: String(item.content),
			origin: item.origin || "business"
		};
		if (item.sql) entry.sql = item.sql;
		if (item.cases) entry.cases = item.cases.map((c) => ({
			scene: c.scene,
			values: c.values.slice()
		}));
		next.rules[idx] = entry;
	}
	next.updatedAt = now;
	return {
		nextProfile: next,
		applied: item,
		...assignedRulesId !== void 0 ? { assignedRulesId } : {}
	};
}
function rejectProfileChange(profile, pendingId, now = (/* @__PURE__ */ new Date()).toISOString()) {
	const idx = profile.pending.findIndex((x) => x.pending_id === pendingId);
	if (idx < 0) throw new DataVoiceError("not-found", "待审批提案不存在或已被处理: " + pendingId);
	return {
		...profile,
		pending: profile.pending.filter((_, i) => i !== idx),
		updatedAt: now
	};
}
function removeRuleEntry(profile, _kindOrBucket, rulesId, now = (/* @__PURE__ */ new Date()).toISOString()) {
	if (!profile.rules.some((r) => r.rules_id === rulesId)) throw new DataVoiceError("not-found", "规则 #" + rulesId + " 不存在");
	return {
		...profile,
		rules: profile.rules.filter((r) => r.rules_id !== rulesId),
		updatedAt: now
	};
}
function withSchemaSnapshot(profile, schema, displayName, access) {
	const next = {
		...profile,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		schemaSnapshot: schema,
		freshness: schema.probedAt || (/* @__PURE__ */ new Date()).toISOString()
	};
	if (displayName) next.displayName = displayName;
	if (access) next.access = access;
	if (next.overview_status === "draft" && displayName && profile.overview.summary === profile.table_name) next.overview = {
		...profile.overview,
		summary: displayName
	};
	return next;
}
function buildKeywordMatchers(keyword) {
	return String(keyword || "").toLowerCase().split(/[\s,，、;；/]+/).map((t) => t.trim()).filter(Boolean).slice(0, 12).map((t) => {
		if (Array.from(t).length <= 3) return {
			whole: t,
			pieces: [t]
		};
		const chars = Array.from(t);
		const pieces = [];
		for (let i = 0; i < chars.length - 1; i++) {
			const bi = chars[i] + chars[i + 1];
			if (!pieces.includes(bi)) pieces.push(bi);
		}
		return {
			whole: t,
			pieces
		};
	});
}
function scoreParts(parts, matchers) {
	if (matchers.length === 0) return {
		score: 1,
		ok: true
	};
	let total = 0;
	let okTerms = 0;
	for (const m of matchers) if (m.pieces.length === 1) {
		let hitW = 0;
		for (const p of parts) if (p.text.toLowerCase().includes(m.whole)) hitW = Math.max(hitW, p.weight);
		if (hitW > 0) {
			total += hitW * 4;
			okTerms++;
		}
	} else {
		let wholeW = 0;
		for (const p of parts) if (p.text.toLowerCase().includes(m.whole)) wholeW = Math.max(wholeW, p.weight);
		if (wholeW > 0) {
			total += wholeW * 6;
			okTerms++;
			continue;
		}
		let pieceScore = 0;
		const hitPieces = [];
		for (const piece of m.pieces) {
			let hitW = 0;
			for (const p of parts) if (p.text.toLowerCase().includes(piece)) hitW = Math.max(hitW, p.weight);
			if (hitW > 0 && !hitPieces.includes(piece)) {
				hitPieces.push(piece);
				pieceScore += hitW;
			}
		}
		if (hitPieces.length >= 2) {
			total += pieceScore;
			okTerms++;
		}
	}
	return {
		score: total,
		ok: okTerms >= 1
	};
}
function buildOverviewCatalog(sources, tables, keyword, filterSourceId, limitNum) {
	const kw = String(keyword || "").trim().toLowerCase();
	const matchers = buildKeywordMatchers(kw);
	const srcFilter = String(filterSourceId || "").trim();
	const sScored = sources.map(({ profile, sourceName }) => {
		const item = {
			sourceId: profile.source_id,
			sourceName,
			table_source: profile.table_source,
			overview_status: profile.overview_status,
			summary: profile.overview.summary,
			when_to_use: profile.overview.when_to_use,
			...profile.overview.when_not_to_use ? { when_not_to_use: profile.overview.when_not_to_use } : {},
			keywords: profile.overview.keywords,
			sourceRuleCount: Array.isArray(profile.rules) ? profile.rules.length : 0
		};
		const r = scoreParts([
			{
				text: profile.overview.keywords.join(" "),
				weight: 5
			},
			{
				text: profile.overview.summary,
				weight: 4
			},
			{
				text: profile.overview.when_to_use,
				weight: 2
			},
			{
				text: profile.source_id + " " + sourceName,
				weight: 3
			}
		], matchers);
		if (matchers.length) item.keywordMatched = r.ok;
		return {
			item,
			score: r.score
		};
	}).sort((a, b) => b.score - a.score).map((x) => x.item);
	const tScored = tables.filter(({ profile }) => !srcFilter || profile.source_id === srcFilter).map(({ profile, sourceName, tableId }) => {
		const item = {
			sourceId: profile.source_id,
			sourceName,
			tableId,
			displayName: profile.displayName || tableId,
			table_source: profile.table_source,
			overview_status: profile.overview_status,
			summary: profile.overview.summary,
			when_to_use: profile.overview.when_to_use,
			...profile.overview.when_not_to_use ? { when_not_to_use: profile.overview.when_not_to_use } : {},
			keywords: profile.overview.keywords,
			ruleCount: Array.isArray(profile.rules) ? profile.rules.length : 0,
			pendingCount: profile.pending.length
		};
		const r = scoreParts([
			{
				text: profile.overview.keywords.join(" "),
				weight: 6
			},
			{
				text: (profile.displayName || tableId) + " " + tableId,
				weight: 4
			},
			{
				text: profile.overview.summary,
				weight: 4
			},
			{
				text: profile.overview.when_to_use,
				weight: 2
			},
			{
				text: sourceName + " " + profile.source_id,
				weight: 1
			}
		], matchers);
		return {
			item,
			score: r.score,
			ok: r.ok
		};
	});
	let maxK = 12;
	if (typeof limitNum === "number" && Number.isFinite(limitNum) && limitNum >= 1) maxK = Math.min(50, Math.floor(limitNum));
	const strictHit = tScored.filter((x) => x.ok).sort((a, b) => b.score - a.score).map((x) => x.item);
	const matched = matchers.length > 0 ? strictHit.slice(0, maxK) : tScored.slice().sort((a, b) => b.score - a.score).map((x) => x.item).slice(0, maxK);
	const totalMatching = matchers.length > 0 ? strictHit.length : tScored.length;
	const zeroHit = matchers.length > 0 && strictHit.length === 0;
	return {
		generated_at: (/* @__PURE__ */ new Date()).toISOString(),
		...kw ? { keyword: kw } : {},
		...srcFilter ? { sourceId: srcFilter } : {},
		...zeroHit ? { zeroKeywordHit: true } : {},
		guide: zeroHit ? "本次关键词（" + kw + "）未命中任何表概述（zeroKeywordHit=true）。请勿反复穷举相似词！请换一组用户原话之外的 2~4 个核心业务名词（如「订单」「销售」「客户」「财务」）再试最后 1 次；若仍 0 命中，直接向用户说明没搜到并反问应查哪个数据源/表，或用 datavoice_list_tables 查某个已知源下的表名。" : matchers.length > 0 ? "关键词召回结果（实时从各档案 overview 打分排序，已按相关度降序取前 " + matched.length + " 张）。下一步：直接挑出最匹配的 2~3 张候选表，用一次 datavoice_read_profile({ sourceId: \"...\", tableIds: [\"表A\", \"表B\"] }) 批量读它们的完整规则对比（或分别读不同源的候选表），必要时用一次 datavoice_query({ queries: [...] }) 批量拉样本反查验证，尽量减少反复调用工具！若检索了 3 次以上才找准或曾选错表，完成后请按 datavoice-rules-archive 向用户做「元数据缺口回溯反馈」并提议补全关键词。" : "按概述完整度与相关度展示的前 " + matched.length + " 张表。若用户未指定表，建议用 datavoice_profile_overviews({ keyword: \"核心业务关键词1 关键词2\" }) 精准召回候选表，再用 datavoice_read_profile({ sourceId, tableIds }) 批量读取对比。",
		sourceCount: sScored.length,
		sources: srcFilter ? sScored.filter((s) => s.sourceId === srcFilter) : sScored.slice(0, 30),
		totalMatchingTables: totalMatching,
		returnedTables: matched.length,
		tablesTruncated: totalMatching > matched.length,
		tables: matched
	};
}
// src/store.ts
const VISIBILITIES = ["personal", "shared"];
const ID_WHITELIST = /^[A-Za-z0-9_.-]+$/;
const TABLE_ID_WHITELIST = /^[\p{L}\p{N}_]([\p{L}\p{N}_. -]*[\p{L}\p{N}_-])?$/u;
function checkId(value, what) {
	if (!(what === "tableId" ? typeof value === "string" && value.length > 0 && value.length <= 120 && TABLE_ID_WHITELIST.test(value) && !value.includes("..") : typeof value === "string" && value.length > 0 && ID_WHITELIST.test(value) && !value.includes(".."))) throw new DataVoiceError("bad-id", what + (what === "tableId" ? " 含非法字符或逃逸段（支持中文/英文/数字，禁斜杠与 ..）: " : " 不在白名单 [A-Za-z0-9_.-]+ 或含 .. 逃逸段: ") + JSON.stringify(value));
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
	await writeJsonAtomic(path.join(dir, "sources.json"), {
		schema: 1,
		sources
	}, 384);
}
async function writeJsonAtomic(file, value, mode) {
	await mkdir(path.dirname(file), { recursive: true });
	const tmp = file + "." + process.pid + "." + randomBytes(4).toString("hex") + ".tmp";
	await writeFile(tmp, JSON.stringify(value, null, 2) + "\n", mode ? {
		encoding: "utf8",
		mode
	} : "utf8");
	await rename(tmp, file);
}
/** 把一期旧 profile.md 一次性迁移为 JSON 档案（提取 tags/displayName/正文 note；schema 若未提取成功由下次懒探查补齐）。 */
function migrateLegacyMarkdown(text, init) {
	let head = text;
	let body = "";
	if (text.startsWith("---\n")) {
		const end = text.indexOf("\n---\n");
		if (end !== -1) {
			head = text.slice(4, end);
			body = text.slice(end + 5).trim();
		}
	}
	const tags = [];
	const tagMatch = head.match(/^tags:\s*\[([^\]]*)\]/m);
	if (tagMatch) {
		for (const m of tagMatch[1].matchAll(/"([^"]*)"/g)) if (m[1]) tags.push(m[1]);
	}
	const dmMatch = head.match(/^displayName:\s*"?([^"\n]+)"?\s*$/m);
	const displayName = dmMatch ? dmMatch[1].trim() : void 0;
	const cleanBody = body.replace(/^##\s*标签\s*/m, "").trim();
	const draft = createDraftProfile({
		scope: "table",
		sourceId: init.sourceId,
		sourceKind: init.sourceKind,
		tableName: init.tableId,
		...displayName ? { displayName } : {},
		tags,
		...cleanBody ? { note: cleanBody } : {}
	});
	const cols = [];
	for (const m of head.matchAll(/- name:\s*"([^"]+)"\s*\n\s+type:\s*"([^"]+)"\s*\n\s+nullable:\s*(true|false)(?:\s*\n\s+sample:\s*"([^"]*)")?/g)) cols.push({
		name: m[1],
		type: m[2],
		nullable: m[3] === "true",
		...m[4] !== void 0 ? { sample: m[4] } : {}
	});
	const probedM = head.match(/probedAt:\s*"([^"]+)"/);
	if (cols.length > 0) {
		const probedAt = probedM ? probedM[1] : (/* @__PURE__ */ new Date()).toISOString();
		draft.schemaSnapshot = {
			columns: cols,
			probedAt
		};
		draft.freshness = probedAt;
	}
	return draft;
}
const GLOBAL_CHAIN_KEY = "__DATA_VOICE_WRITE_CHAIN__";
async function fsRmSafe(dir) {
	try {
		await rm(dir, {
			recursive: true,
			force: true
		});
	} catch {}
}
/** 清洗标签列表：去空白、去重、单标签 ≤20 字、总数 ≤maxItems */
function cleanTags(input, maxItems = 20) {
	if (!Array.isArray(input)) return [];
	const out = [];
	for (const item of input) {
		const t = String(item ?? "").trim().slice(0, 20);
		if (t && !out.includes(t)) out.push(t);
		if (out.length >= maxItems) break;
	}
	return out;
}
var DataVoiceStore = class {
	dataDir;
	writeChain;
	getSources;
	onPersist;
	constructor(dataDir, options) {
		this.dataDir = path.resolve(dataDir && dataDir.trim() !== "" ? dataDir : path.join(homedir(), ".datavoice"));
		this.getSources = typeof options?.getSources === "function" ? options.getSources : null;
		this.onPersist = typeof options?.onPersist === "function" ? options.onPersist : null;
		if (!dataDir || dataDir.trim() === "") {
			const legacy = path.join(homedir(), ".data-voice");
			const target = this.dataDir;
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
	chain(task) {
		const run = (globalThis[GLOBAL_CHAIN_KEY] || this.writeChain).then(task);
		const next = run.then(() => void 0, () => void 0);
		this.writeChain = next;
		globalThis[GLOBAL_CHAIN_KEY] = next;
		return run;
	}
	async readSourceList() {
		return this.getSources ? this.getSources().map((s) => ({ ...s })) : readRegistry(this.dataDir);
	}
	async writeSourceList(next) {
		if (this.getSources && this.onPersist) await this.onPersist(next);
		else await writeRegistry(this.dataDir, next);
	}
	updateSourceParamsPatch(sourceId, patch) {
		return this.chain(async () => {
			const all = await this.readSourceList();
			const idx = all.findIndex((x) => x.id === sourceId);
			if (idx < 0) throw new DataVoiceError("not-found", "数据源不存在: " + sourceId);
			const params = { ...all[idx].params || {} };
			for (const [k, v] of Object.entries(patch)) if (v === void 0 || v === "") delete params[k];
			else params[k] = String(v);
			all[idx] = {
				...all[idx],
				params
			};
			await this.writeSourceList(all);
		});
	}
	removeTableProfile(tenant, sourceId, tableId) {
		return this.chain(async () => {
			await fsRmSafe(path.join(this.dataDir, "workspaces", checkId(tenant, "tenantId"), "sources", checkId(sourceId, "sourceId"), "tables", checkId(tableId, "tableId")));
		});
	}
	listSources() {
		return this.chain(() => this.readSourceList());
	}
	updateSources(mutator) {
		return this.chain(async () => {
			const current = await this.readSourceList();
			const next = mutator(current.map((s) => ({
				...s,
				params: { ...s.params || {} }
			})));
			if (!next) return current;
			await this.writeSourceList(next);
			return next;
		});
	}
	async addSource(cfg) {
		const id = checkId(cfg?.id ?? "", "sourceId");
		if (!SOURCE_KINDS.includes(cfg?.kind)) throw new DataVoiceError("bad-kind", "kind 非法: " + JSON.stringify(cfg?.kind));
		if (!VISIBILITIES.includes(cfg?.visibility)) throw new DataVoiceError("bad-visibility", "visibility 非法: " + JSON.stringify(cfg?.visibility));
		if (typeof cfg?.name !== "string" || typeof cfg?.owner !== "string") throw new DataVoiceError("bad-source", "name/owner 必须是字符串");
		const paramsIn = cfg?.params ?? {};
		if (paramsIn === null || typeof paramsIn !== "object" || Array.isArray(paramsIn)) throw new DataVoiceError("bad-source", "params 必须是对象");
		const params = {};
		for (const [k, v] of Object.entries(paramsIn)) params[k] = String(v);
		const entry = {
			id,
			kind: cfg.kind,
			name: cfg.name,
			visibility: cfg.visibility,
			owner: cfg.owner,
			params,
			createdAt: (/* @__PURE__ */ new Date()).toISOString(),
			...cfg.lastProbe !== void 0 ? { lastProbe: String(cfg.lastProbe) } : {},
			...cfg.probeOk !== void 0 ? { probeOk: Boolean(cfg.probeOk) } : {},
			...Array.isArray(cfg.tags) && cfg.tags.length ? { tags: Array.from(new Set(cfg.tags.map((t) => String(t).trim()).filter(Boolean))).slice(0, 20) } : {}
		};
		await this.updateSources((cur) => {
			if (cur.some((s) => s.id === id)) throw new DataVoiceError("dup-id", "源 id 已注册: " + id);
			return [...cur, entry];
		});
		return entry;
	}
	removeSource(id) {
		const safe = checkId(id, "sourceId");
		return this.updateSources((cur) => {
			const next = cur.filter((s) => s.id !== safe);
			return next.length === cur.length ? null : next;
		}).then(() => void 0);
	}
	profileJsonPath(tenant, sourceId, tableId) {
		const base = path.join(this.dataDir, "workspaces", checkId(tenant, "tenantId"), "sources", checkId(sourceId, "sourceId"));
		return tableId !== void 0 ? path.join(base, "tables", checkId(tableId, "tableId"), "profile.json") : path.join(base, "source-profile.json");
	}
	legacyMdPath(tenant, sourceId, tableId) {
		return path.join(this.dataDir, "workspaces", checkId(tenant, "tenantId"), "sources", checkId(sourceId, "sourceId"), "tables", checkId(tableId, "tableId"), "profile.md");
	}
	async readProfileUnlocked(tenant, sourceId, tableId, sourceKindHint) {
		const file = this.profileJsonPath(tenant, sourceId, tableId);
		try {
			const raw = await readFile(file, "utf8");
			try {
				return normalizeLoadedProfile(JSON.parse(raw));
			} catch (e) {
				throw new DataVoiceError("corrupt-profile", "数据档案 JSON 损坏或不合规范（已保留原文件不覆盖）: " + file + "（" + e.message + "）");
			}
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
		if (tableId !== void 0) try {
			const migrated = migrateLegacyMarkdown(await readFile(this.legacyMdPath(tenant, sourceId, tableId), "utf8"), {
				sourceId,
				tableId,
				sourceKind: sourceKindHint || "unknown"
			});
			await writeJsonAtomic(file, migrated);
			return migrated;
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
		return null;
	}
	async writeProfileUnlocked(tenant, profile) {
		const clean = normalizeLoadedProfile(profile);
		await writeJsonAtomic(this.profileJsonPath(tenant, clean.source_id, clean.scope === "table" ? clean.table_name : void 0), clean);
		return clean;
	}
	readProfile(tenant, sourceId, tableId, sourceKindHint) {
		return this.chain(() => this.readProfileUnlocked(tenant, sourceId, tableId, sourceKindHint));
	}
	/** schema 探查/懒建档入口：已有档案只更新 schema 快照，绝不覆盖 overview/rules/pending/note。 */
	upsertSchemaSnapshot(tenant, opts) {
		return this.chain(async () => {
			const existing = await this.readProfileUnlocked(tenant, opts.sourceId, opts.tableId, opts.sourceKind);
			const next = existing ? withSchemaSnapshot(existing, opts.schema, opts.displayName, opts.access) : createDraftProfile({
				scope: "table",
				sourceId: opts.sourceId,
				sourceKind: opts.sourceKind,
				tableName: opts.tableId,
				...opts.displayName ? { displayName: opts.displayName } : {},
				schemaSnapshot: opts.schema,
				tags: opts.tags || [],
				...opts.access ? { access: opts.access } : {}
			});
			await this.writeProfileUnlocked(tenant, next);
			return next;
		});
	}
	proposeRule(tenant, opts) {
		return this.chain(async () => {
			const res = buildProposal(await this.readProfileUnlocked(tenant, opts.sourceId, opts.tableId, opts.sourceKind) || createDraftProfile({
				scope: opts.tableId !== void 0 ? "table" : "source",
				sourceId: opts.sourceId,
				sourceKind: opts.sourceKind,
				...opts.tableId !== void 0 ? { tableName: opts.tableId } : {},
				...opts.displayName ? { displayName: opts.displayName } : {}
			}), opts.input, { ...opts.skipCategoryCheck ? { skipCategoryCheck: true } : {} });
			if (res.proposal) await this.writeProfileUnlocked(tenant, res.nextProfile);
			return {
				nextProfile: res.nextProfile,
				...res.proposal ? { proposal: res.proposal } : {},
				...res.filtered ? { filtered: res.filtered } : {}
			};
		});
	}
	approveRule(tenant, opts) {
		return this.chain(async () => {
			const res = approveProfileChange(await this.readProfileUnlocked(tenant, opts.sourceId, opts.tableId, opts.sourceKind) || createDraftProfile({
				scope: opts.tableId !== void 0 ? "table" : "source",
				sourceId: opts.sourceId,
				sourceKind: opts.sourceKind,
				...opts.tableId !== void 0 ? { tableName: opts.tableId } : {},
				...opts.displayName ? { displayName: opts.displayName } : {}
			}), {
				...opts.pendingId ? { pendingId: opts.pendingId } : {},
				...opts.direct ? { direct: opts.direct } : {}
			});
			await this.writeProfileUnlocked(tenant, res.nextProfile);
			return {
				nextProfile: res.nextProfile,
				applied: res.applied,
				...res.assignedRulesId !== void 0 ? { assignedRulesId: res.assignedRulesId } : {}
			};
		});
	}
	rejectRule(tenant, sourceId, tableId, pendingId) {
		return this.chain(async () => {
			const cur = await this.readProfileUnlocked(tenant, sourceId, tableId);
			if (!cur) throw new DataVoiceError("not-found", "该数据档案不存在，无待审批提案: " + pendingId);
			const next = rejectProfileChange(cur, pendingId);
			await this.writeProfileUnlocked(tenant, next);
			return next;
		});
	}
	deleteRule(tenant, sourceId, tableId, bucket, rulesId) {
		return this.chain(async () => {
			const cur = await this.readProfileUnlocked(tenant, sourceId, tableId);
			if (!cur) throw new DataVoiceError("not-found", "数据档案不存在");
			const next = removeRuleEntry(cur, bucket, rulesId);
			await this.writeProfileUnlocked(tenant, next);
			return next;
		});
	}
	async listTableProfiles(tenant, sourceId) {
		const safeTenant = checkId(tenant, "tenantId");
		const sourcesRoot = path.join(this.dataDir, "workspaces", safeTenant, "sources");
		const sourceIds = sourceId !== void 0 ? [checkId(sourceId, "sourceId")] : await readdir(sourcesRoot).catch(() => []);
		const tasks = [];
		for (const sid of sourceIds) {
			const tRoot = path.join(sourcesRoot, sid, "tables");
			const tids = await readdir(tRoot, { withFileTypes: true }).catch(() => []);
			for (const d of tids) {
				if (!d.isDirectory()) continue;
				tasks.push(async () => {
					try {
						const p = await this.readProfileUnlocked(safeTenant, sid, d.name);
						return p ? {
							tableId: d.name,
							profile: p
						} : null;
					} catch {
						return null;
					}
				});
			}
		}
		const out = [];
		for (let i = 0; i < tasks.length; i += 32) {
			const batch = await Promise.all(tasks.slice(i, i + 32).map((fn) => fn()));
			for (const item of batch) if (item) out.push(item);
		}
		return out;
	}
	async listSourceProfiles(tenant) {
		const safeTenant = checkId(tenant, "tenantId");
		const sourcesRoot = path.join(this.dataDir, "workspaces", safeTenant, "sources");
		const sourceIds = await readdir(sourcesRoot).catch(() => []);
		const out = [];
		for (let i = 0; i < sourceIds.length; i += 32) {
			const batch = await Promise.all(sourceIds.slice(i, i + 32).map(async (sid) => {
				try {
					const p = await this.readProfileUnlocked(safeTenant, sid);
					return p ? {
						sourceId: sid,
						profile: p
					} : null;
				} catch {
					return null;
				}
			}));
			for (const item of batch) if (item) out.push(item);
		}
		return out;
	}
};
// src/optional-deps.ts
const execFileP$8 = promisify(execFile);
const localRequire = createRequire(import.meta.url);
const OPTIONAL_DEPS = {
	xlsx: {
		key: "xlsx",
		pkg: "xlsx",
		version: "0.18.5",
		moduleId: "xlsx",
		label: "Excel 文件支持（.xlsx / .xls）",
		sizeHint: "约 7 MB"
	},
	mysql2: {
		key: "mysql2",
		pkg: "mysql2",
		version: "3.27.0",
		moduleId: "mysql2/promise",
		label: "MySQL 数据库连接器",
		sizeHint: "约 2 MB"
	},
	hyparquet: {
		key: "hyparquet",
		pkg: "hyparquet",
		version: "1.35.3",
		moduleId: "hyparquet",
		label: "Parquet 文件支持（.parquet）",
		sizeHint: "约 0.3 MB"
	}
};
let currentDataDir = path.join(os.homedir(), ".datavoice");
function configureOptionalDeps(dataDir) {
	if (dataDir && typeof dataDir === "string" && dataDir.trim()) currentDataDir = dataDir;
}
function optionalDepsDir() {
	return path.join(currentDataDir, "optional-deps");
}
function getOptionalDepSpec(key) {
	const spec = OPTIONAL_DEPS[String(key || "")];
	if (!spec) throw new DataVoiceError("bad-params", "未知的可选组件标识: " + String(key));
	return spec;
}
/** 构造 npm 安装参数数组（纯函数，供单测验证白名单与参数安全性） */
function buildOptionalInstallArgs(key, targetDir) {
	const spec = getOptionalDepSpec(key);
	return [
		"install",
		"--prefix",
		targetDir || optionalDepsDir(),
		"--no-save",
		"--no-audit",
		"--no-fund",
		"--ignore-scripts",
		spec.pkg + "@" + spec.version
	];
}
/** 从两个允许的位置解析模块入口文件绝对路径：1) 插件常规依赖路径 2) 数说 optional-deps 目录 */
function resolveEntryFile(spec) {
	if (process.env.DATAVOICE_DISABLE_BUNDLED_OPT_DEPS !== "1") try {
		return localRequire.resolve(spec.moduleId);
	} catch {}
	try {
		return createRequire(path.join(optionalDepsDir(), "package.json")).resolve(spec.moduleId);
	} catch {}
	throw new DataVoiceError("optional-dep-missing", "[可选组件未安装:" + spec.key + "] " + spec.label + "需安装 " + spec.pkg + "@" + spec.version + "（" + spec.sizeHint + "）。仅在首次使用时安装一次，不使用则无需安装；点下方「立即安装」即可自动完成。");
}
/** 同步加载可选 CJS 依赖（xlsx、mysql2/promise） */
function loadOptionalSync(key) {
	const entry = resolveEntryFile(getOptionalDepSpec(key));
	return (entry.startsWith(optionalDepsDir()) ? createRequire(path.join(optionalDepsDir(), "package.json")) : localRequire)(entry);
}
/** 异步加载可选依赖（ESM 如 hyparquet 或 CJS 通用） */
async function loadOptionalAsync(key) {
	const entry = resolveEntryFile(getOptionalDepSpec(key));
	const mod = await import(pathToFileURL(entry).href);
	return mod && mod.default && !mod.asyncBufferFromFile && typeof mod.default === "object" ? {
		...mod.default,
		...mod
	} : mod && mod.default && typeof mod.read === "function" ? mod.default : mod;
}
const installingMap = /* @__PURE__ */ new Map();
/** 用户点击确认后才执行：将白名单组件安装到 <dataDir>/optional-deps（并发去重，同一组件只装一次） */
async function installOptionalDep(key) {
	const spec = getOptionalDepSpec(key);
	const exist = installingMap.get(key);
	if (exist) {
		await exist;
		return spec.label + " 已安装";
	}
	const dir = optionalDepsDir();
	const task = (async () => {
		fs.mkdirSync(dir, { recursive: true });
		const args = buildOptionalInstallArgs(key, dir);
		try {
			await execFileP$8("npm", args, {
				timeout: 15e4,
				maxBuffer: 16777216
			});
		} catch (e) {
			const msg = String(e?.stderr || e?.message || e).replace(/\s+/g, " ").trim().slice(0, 220);
			throw new DataVoiceError("optional-install-failed", "安装「" + spec.label + "」未完成：" + msg + "。你可以稍后重试，或在终端手动执行：npm install --prefix " + dir + " " + spec.pkg + "@" + spec.version);
		}
		const entry = path.join(dir, "node_modules", spec.pkg);
		if (!fs.existsSync(entry)) throw new DataVoiceError("optional-install-failed", "安装目录未生成 " + spec.pkg + " 文件，请重试");
		resolveEntryFile(spec);
	})();
	installingMap.set(key, task);
	try {
		await task;
	} finally {
		installingMap.delete(key);
	}
	return spec.label + " 已安装（" + spec.pkg + "@" + spec.version + "）";
}
// src/adapters/local.ts
function xlsxMod() {
	return loadOptionalSync("xlsx");
}
function sheetVal(v) {
	if (v instanceof Date) return v.toISOString().slice(0, 10);
	return v;
}
async function readSheetRecords(file) {
	try {
		const XLSX = xlsxMod();
		const wb = XLSX.read(await readFile(file), {
			type: "buffer",
			cellDates: true
		});
		if (!wb.SheetNames.length) throw new Error("工作簿无工作表");
		const ws = wb.Sheets[wb.SheetNames[0]];
		return XLSX.utils.sheet_to_json(ws, {
			defval: null,
			raw: true
		}).map((r) => {
			const out = {};
			for (const [k, v] of Object.entries(r)) out[k] = sheetVal(v);
			return out;
		});
	} catch (error) {
		if (error?.code === "optional-dep-missing") throw error;
		throw new DataVoiceError("bad-data", "Excel 文件读取失败（非有效 xlsx/xls 或无数据）: " + path.basename(file) + "（" + error.message + "）");
	}
}
const TABLE_EXTS = [
	"csv",
	"tsv",
	"json",
	"jsonl",
	"xlsx",
	"xls",
	"parquet"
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
	if (text.charCodeAt(0) === 65279) text = text.slice(1);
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
	const rawTid = String(tableId || "").trim();
	if (!rawTid || rawTid.includes("..") || rawTid.startsWith("/") || rawTid.startsWith("\\") || rawTid.includes("\0")) throw new DataVoiceError("bad-table", "表名不合法: " + tableId);
	if (st?.isFile()) {
		const baseName = path.basename(root);
		const stem = baseName.slice(0, baseName.length - extOf(baseName).length - 1);
		if (rawTid !== baseName && rawTid !== stem) throw new DataVoiceError("bad-table", "单文件源中不存在表: " + tableId);
		candidates.push(root);
	} else if (st?.isDirectory()) {
		const rootAbs = path.resolve(root);
		const rootPrefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep;
		const rel = rawTid.split("__").join(path.sep);
		for (const ext of TABLE_EXTS) {
			const full = path.resolve(rootAbs, rel + "." + ext);
			if (!full.startsWith(rootPrefix)) throw new DataVoiceError("bad-table", "表路径超出数据源目录范围，已拒绝: " + tableId);
			candidates.push(full);
		}
	}
	const realRoot = await realpath(root).catch(() => path.resolve(root));
	const realPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
	for (const c of candidates) if ((await stat(c).catch(() => null))?.isFile()) {
		const realFile = await realpath(c).catch(() => "");
		if (st?.isDirectory() && (!realFile || !realFile.startsWith(realPrefix))) throw new DataVoiceError("bad-table", "表路径经符号链接指向数据源目录之外，已拒绝: " + tableId);
		return realFile || c;
	}
	throw new DataVoiceError("bad-table", "表未找到: " + tableId);
}
/** 流式读取 CSV/TSV 前 limit+1 条逻辑记录（支持引号内逗号与换行），读满即关闭流，避免大文件全量载入内存 */
async function readDelimitedHead(file, delim, maxRecords) {
	const { createReadStream } = await import("node:fs");
	return new Promise((resolve, reject) => {
		const stream = createReadStream(file, {
			encoding: "utf8",
			highWaterMark: 65536
		});
		const out = [];
		let cur = [], field = "", inQuotes = false, firstChunk = true, settled = false, carry = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			stream.destroy();
			resolve(out.filter((r) => !(r.length === 1 && r[0].trim() === "")));
		};
		const pushField = () => {
			cur.push(field);
			field = "";
		};
		const pushRow = () => {
			pushField();
			if (cur.length > 1 || cur.length === 1 && cur[0] !== "") out.push(cur);
			cur = [];
		};
		stream.on("data", (chunk) => {
			if (settled) return;
			let s = String(chunk);
			if (firstChunk) {
				firstChunk = false;
				if (s.charCodeAt(0) === 65279) s = s.slice(1);
			}
			let startIdx = 0;
			if (carry) {
				carry = false;
				if (s[0] === String.fromCharCode(34)) {
					field += String.fromCharCode(34);
					startIdx = 1;
				} else inQuotes = false;
			}
			for (let i = startIdx; i < s.length; i++) {
				const c = s[i];
				if (inQuotes) {
					if (c === String.fromCharCode(34)) {
						if (i === s.length - 1) {
							carry = true;
							break;
						}
						if (s[i + 1] === String.fromCharCode(34)) {
							field += String.fromCharCode(34);
							i++;
						} else inQuotes = false;
					} else field += c;
				} else if (c === String.fromCharCode(34)) inQuotes = true;
				else if (c === delim) pushField();
				else if (c === "\n" || c === "\r") {
					if (c === "\r" && i + 1 < s.length && s[i + 1] === "\n") i++;
					pushRow();
					if (out.length >= maxRecords) {
						finish();
						return;
					}
				} else field += c;
			}
		});
		stream.on("end", () => {
			if (settled) return;
			if (field !== "" || cur.length) pushRow();
			settled = true;
			resolve(out.filter((r) => !(r.length === 1 && r[0].trim() === "")));
		});
		stream.on("error", (e) => {
			if (!settled) {
				settled = true;
				reject(e);
			}
		});
	});
}
/** shared：root + tableId → 归一化 ColumnSchema（各库 schema 差异在此归一化，设计 §6）。 */
function extOf(file) {
	return path.extname(file).toLowerCase().replace(/^\./, "");
}
function describeRecords(recs, label) {
	if (recs.length === 0) throw new DataVoiceError("bad-data", "表为空或无对象记录: " + label);
	const keys = [];
	for (const r of recs) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k);
	return {
		columns: keys.map((name) => {
			const values = recs.map((r) => r[name] === void 0 || r[name] === null ? "" : String(r[name])).filter((v) => v !== "");
			const nullable = recs.some((r) => r[name] === void 0 || r[name] === null || r[name] === "");
			return {
				name,
				type: inferColumnType(values),
				nullable,
				...values.length > 0 ? { sample: values[0] } : {}
			};
		}),
		probedAt: (/* @__PURE__ */ new Date()).toISOString()
	};
}
async function readParquetRecords(file, limit = 2e3) {
	try {
		const { asyncBufferFromFile, parquetRead, toJson } = await loadOptionalAsync("hyparquet");
		const buf = await asyncBufferFromFile(file);
		const records = [];
		await parquetRead({
			file: buf,
			rowStart: 0,
			rowEnd: Math.min(limit, 2e3),
			rowFormat: "object",
			onComplete: (rows) => {
				records.push(...rows);
			}
		});
		return records.map((r) => {
			const o = {};
			for (const [k, v] of Object.entries(r)) {
				const val = toJson(v);
				o[k] = val instanceof Date ? val.toISOString() : val;
			}
			return o;
		});
	} catch (error) {
		if (error?.code === "optional-dep-missing") throw error;
		throw new DataVoiceError("bad-data", "Parquet 文件读取失败: " + path.basename(file) + "（" + error.message + "）");
	}
}
/** shared：root（目录或文件）→ 表清单。demo 适配器复用。 */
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
async function describeTableInRoot(root, _cfg, tableId) {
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
		return describeRecords(data.slice(0, MAX_PROBE_ROWS).filter((r) => r && typeof r === "object" && !Array.isArray(r)), tableId);
	}
	if (ext === "jsonl") {
		const recs = [];
		for (const line of (await readFile(file, "utf8")).split(/\r?\n/)) {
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
		return describeRecords(recs, tableId);
	}
	if (ext === "xlsx" || ext === "xls") return describeRecords((await readSheetRecords(file)).slice(0, MAX_PROBE_ROWS), tableId);
	if (ext === "parquet") return describeRecords(await readParquetRecords(file, MAX_PROBE_ROWS), tableId);
	throw new DataVoiceError("bad-table", "不支持的表扩展名: " + ext);
}
/** shared：root + tableId → 前 n 行（n 截断；上限 2000；n<=0 空）。CSV/TSV 值保持原样字符串。 */
async function sampleTableInRoot(root, _cfg, tableId, n) {
	if (!Number.isFinite(n) || n <= 0) return [];
	const limit = Math.min(Math.trunc(n), MAX_SAMPLE_ROWS$1);
	const file = await resolveTableFile(root, tableId);
	const ext = extOf(file);
	if (ext === "csv" || ext === "tsv") {
		const rows = await readDelimitedHead(file, ext === "tsv" ? "	" : ",", limit + 1);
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
	if (ext === "xlsx" || ext === "xls") return (await readSheetRecords(file)).slice(0, limit);
	if (ext === "parquet") return (await readParquetRecords(file, limit)).slice(0, limit);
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
const TABLE_ID$1 = /^[A-Za-z0-9_.-]+$/;
function dbPathOf(cfg) {
	const p = cfg?.params?.dbPath;
	if (typeof p !== "string" || p.trim() === "") throw new DataVoiceError("missing-param", "sqlite 源缺 params.dbPath（本地 SQLite 文件路径）");
	return p;
}
/** 表名门禁：白名单 + 禁 ..；不过关一律 bad-table（含双引号注入）。 */
function checkTableId(tableId) {
	if (typeof tableId !== "string" || !TABLE_ID$1.test(tableId) || tableId.includes("..")) throw new DataVoiceError("bad-table", "tableId 不在白名单或含逃逸/注入字符: " + JSON.stringify(tableId));
	return tableId;
}
/** SQLite 标识符：双引号包裹，内部双引号翻倍（白名单下不可达，纵深防御）。 */
function ident(name) {
	return "\"" + name.split("\"").join("\"\"") + "\"";
}
/** 原生下推只读 SQL 查询（readOnly: true 原库连接，不采样截断，结果全部转为 lossless JSON 值）。 */
function runSqliteReadOnlyQuery(cfg, sql, maxRows = 500) {
	const clean = String(sql || "").trim().replace(/;+$/, "");
	return withDb(cfg, (db) => {
		return db.prepare(clean).all().slice(0, maxRows).map((r) => {
			const o = {};
			for (const [k, v] of Object.entries(r)) o[k] = typeof v === "bigint" ? Number(v) : v === void 0 ? null : v;
			return o;
		});
	});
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
// src/adapters/pg.ts
const execFileP$7 = promisify(execFile);
const MAX_ROWS$2 = 2e3;
const TABLE_ID = /^[A-Za-z0-9_.-]+$/;
function findPsql() {
	const candidates = [];
	if (process.env.DATAVOICE_PSQL) candidates.push(process.env.DATAVOICE_PSQL);
	const home = homedir();
	const bundle = path.join(home, ".datavoice", "pg-bundle");
	candidates.push(path.join(bundle, "bin", "psql"));
	try {
		for (const sub of readdirSync(bundle)) candidates.push(path.join(bundle, sub, "bin", "psql"));
	} catch {}
	candidates.push("/usr/local/bin/psql", "/opt/homebrew/bin/psql", "/usr/bin/psql", "/usr/local/opt/postgresql@16/bin/psql", "/usr/local/opt/postgresql@15/bin/psql", "/usr/local/opt/postgresql@14/bin/psql", "/opt/homebrew/opt/postgresql@16/bin/psql", "/opt/homebrew/opt/postgresql@15/bin/psql");
	for (const c of candidates) try {
		accessSync(c, constants.X_OK);
		return c;
	} catch {}
	for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
		const p = path.join(dir, "psql");
		try {
			accessSync(p, constants.X_OK);
			return p;
		} catch {}
	}
	return null;
}
function pgCliScript() {
	try {
		const here = path.dirname(fileURLToPath(import.meta.url));
		const cand = path.resolve(here, "..", "scripts", "pg-cli.py");
		accessSync(cand, constants.R_OK);
		return cand;
	} catch {
		return path.join(homedir(), ".datavoice", "pg-cli.py");
	}
}
function runPythonStdin(args, sql, env, timeoutMs) {
	return new Promise((resolve, reject) => {
		const child = spawn("python3", args, {
			env,
			stdio: [
				"pipe",
				"pipe",
				"pipe"
			]
		});
		let out = "";
		let err = "";
		const timer = setTimeout(() => {
			try {
				child.kill("SIGKILL");
			} catch {}
		}, timeoutMs);
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (d) => {
			out += d;
		});
		child.stderr.on("data", (d) => {
			err += d;
		});
		child.on("error", (e) => {
			clearTimeout(timer);
			reject(e);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			if (code === 0) resolve(out);
			else {
				const e = new Error(err.trim() || "python exit " + code);
				e.stderr = err;
				reject(e);
			}
		});
		try {
			child.stdin.end(sql, "utf8");
		} catch (e) {
			clearTimeout(timer);
			reject(e);
		}
	});
}
/** 统一 PG 查询：本机有 psql 用 psql（--csv / -At），没有则用随包 pg-cli.py（psycopg2）。 */
async function queryPg(conn, sql, mode, readOnly, timeoutMs = 3e4) {
	const psql = findPsql();
	const dataDir = process.env.DATAVOICE_DATA_DIR || path.join(homedir(), ".datavoice");
	const pyPath = [path.join(dataDir, "py-pg"), process.env.PYTHONPATH || ""].filter(Boolean).join(path.delimiter);
	const env = {
		...process.env,
		PGPASSWORD: conn.password,
		PYTHONPATH: pyPath,
		...readOnly ? { PGOPTIONS: "-c default_transaction_read_only=on" } : {}
	};
	try {
		if (psql) {
			const args = [
				"-X",
				"-w",
				"-h",
				conn.host,
				"-p",
				conn.port,
				"-U",
				conn.user,
				"-d",
				conn.database,
				"-v",
				"ON_ERROR_STOP=1",
				...mode === "csv" ? ["--csv"] : ["-A", "-t"],
				"-c",
				sql
			];
			const { stdout } = await execFileP$7(psql, args, {
				env: {
					...env,
					PGCONNECT_TIMEOUT: "5"
				},
				timeout: timeoutMs,
				maxBuffer: 33554432
			});
			return stdout;
		}
		const stdout = await runPythonStdin([
			pgCliScript(),
			"--host",
			conn.host,
			"--port",
			conn.port,
			"--user",
			conn.user,
			"--db",
			conn.database,
			"--mode",
			mode,
			...readOnly ? ["--readonly"] : [],
			"--max-rows",
			String(MAX_ROWS$2)
		], sql, env, timeoutMs);
		return mode === "csv" && !stdout.trim() ? " " : stdout;
	} catch (error) {
		const e = error;
		const detail = (e.stderr || e.message || "PG 查询失败").trim().split("\n")[0];
		throw new DataVoiceError("pg-error", "PostgreSQL 连接/查询失败: " + detail);
	}
}
function pgConnOf(cfg) {
	const p = cfg?.params || {};
	return {
		host: String(p.host || "127.0.0.1"),
		port: String(p.port || "5432"),
		user: String(p.user || p.username || process.env.USER || process.env.USERNAME || "postgres"),
		database: String(p.database || p.dbName || p.db || "postgres"),
		password: String(p.password || "")
	};
}
async function runPsql(conn, sql, csv = true, timeoutMs = 3e4) {
	return queryPg(conn, sql, csv ? "csv" : "plain", true, timeoutMs);
}
/** 解析 psql --csv 输出（RFC4180：双引号包裹、内部双引号翻倍、允许字段内换行）。 */
function parseCsv(text) {
	const rows = [];
	let row = [];
	let field = "";
	let inQ = false;
	let dirty = false;
	const s = text.replace(/\r\n/g, "\n");
	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		if (inQ) {
			if (ch === "\"") {
				if (s[i + 1] === "\"") {
					field += "\"";
					i++;
				} else inQ = false;
			} else field += ch;
		} else if (ch === "\"" && field === "") {
			inQ = true;
			dirty = true;
		} else if (ch === ",") {
			row.push(dirty ? field : field === "" ? "" : field);
			field = "";
			dirty = false;
		} else if (ch === "\n") {
			if (field !== "" || row.length > 0 || dirty) {
				row.push(field);
				rows.push(row);
			}
			row = [];
			field = "";
			dirty = false;
		} else field += ch;
	}
	if (field !== "" || row.length > 0 || dirty) {
		row.push(field);
		rows.push(row);
	}
	if (rows.length === 0) return [];
	const header = rows[0];
	return rows.slice(1).map((r) => {
		const o = {};
		header.forEach((k, i) => {
			o[k] = r[i] === void 0 || r[i] === "" ? null : r[i];
		});
		return o;
	});
}
function identPart(name) {
	return "\"" + name.split("\"").join("\"\"") + "\"";
}
function fullIdent(tableId) {
	if (!TABLE_ID.test(tableId) || tableId.includes("..")) throw new DataVoiceError("bad-table", "tableId 不合法: " + JSON.stringify(tableId));
	return tableId.split(".").map(identPart).join(".");
}
function lit(s) {
	return "'" + s.replace(/'/g, "''") + "'";
}
const pgAdapter = {
	kind: "pg",
	auth: "connection-params",
	prerequisites: [{
		name: "psql 或 psycopg2",
		check: "psql --version",
		guide: "推荐安装 psql 客户端；若本机无 psql，插件自动使用 python3 + psycopg2（pip install psycopg2-binary）"
	}],
	async listTables(cfg) {
		return parseCsv(await runPsql(pgConnOf(cfg), "SELECT table_schema, table_name FROM information_schema.tables WHERE table_type='BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name LIMIT 2000")).map((r) => {
			const schema = String(r.table_schema || "public");
			const name = String(r.table_name || "");
			const tid = schema === "public" ? name : schema + "." + name;
			return {
				sourceId: cfg.id,
				tableId: tid,
				displayName: tid,
				tags: []
			};
		});
	},
	async describeSchema(cfg, tableId) {
		fullIdent(tableId);
		const parts = tableId.split(".");
		const table = parts[parts.length - 1];
		const sql = "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema=" + lit(parts.length > 1 ? parts[parts.length - 2] : "public") + " AND table_name=" + lit(table) + " ORDER BY ordinal_position";
		const conn = pgConnOf(cfg);
		const cols = parseCsv(await runPsql(conn, sql));
		let probe = [];
		try {
			probe = parseCsv(await runPsql(conn, "SELECT * FROM " + fullIdent(tableId) + " LIMIT 5"));
		} catch {
			probe = [];
		}
		return {
			columns: cols.map((c) => {
				const name = String(c.column_name);
				const sample = probe.map((r) => r[name]).find((v) => v !== null && v !== void 0);
				return {
					name,
					type: String(c.data_type || "text"),
					nullable: c.is_nullable !== "NO",
					...sample !== void 0 ? { sample: String(sample) } : {}
				};
			}),
			probedAt: (/* @__PURE__ */ new Date()).toISOString()
		};
	},
	async sampleRows(cfg, tableId, n) {
		if (!Number.isFinite(n) || n <= 0) return [];
		const limit = Math.min(Math.trunc(n), MAX_ROWS$2);
		return parseCsv(await runPsql(pgConnOf(cfg), "SELECT * FROM " + fullIdent(tableId) + " LIMIT " + limit)).map((r) => r);
	}
};
// src/http-curl.ts
function cfgEscape(v) {
	return v.split("\\").join("\\\\").split("\"").join("\\\"").split("\r").join("").split("\n").join("\\n");
}
async function curlJson(method, url, opts) {
	const lines = [];
	lines.push("url = \"" + cfgEscape(url) + "\"");
	lines.push("request = \"" + method.toUpperCase() + "\"");
	if (!!!(opts && opts.headers && Object.keys(opts.headers).some((k) => k.toLowerCase() === "content-type"))) lines.push("header = \"Content-Type: application/json; charset=utf-8\"");
	if (opts && opts.headers) for (const [k, v] of Object.entries(opts.headers)) lines.push("header = \"" + cfgEscape(k + ": " + v) + "\"");
	if (opts && opts.body !== void 0) {
		const bodyStr = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
		lines.push("data = \"" + cfgEscape(bodyStr) + "\"");
	}
	const conf = lines.join("\n") + "\n";
	const raw = await new Promise((resolve, reject) => {
		const child = spawn("curl", [
			"--config",
			"-",
			"--silent",
			"--show-error",
			"--location",
			"--retry",
			"2",
			"--retry-all-errors",
			"--max-time",
			String(opts && opts.timeoutSec || 25),
			"--write-out",
			"\n__HTTP_STATUS__%{http_code}"
		], { stdio: [
			"pipe",
			"pipe",
			"pipe"
		] });
		let out = "";
		const errChunks = [];
		child.stdout.on("data", (d) => {
			out += d.toString("utf8");
		});
		child.stderr.on("data", (d) => {
			errChunks.push(Buffer.from(d));
		});
		child.on("error", (e) => reject(new DataVoiceError("http-transport", "curl 启动失败: " + e.message)));
		child.on("close", (code) => {
			if (code !== 0) reject(new DataVoiceError("http-transport", "HTTPS 请求失败: " + Buffer.concat(errChunks).toString("utf8").slice(0, 160)));
			else resolve(out);
		});
		child.stdin.write(conf);
		child.stdin.end();
	});
	const idx = raw.lastIndexOf("__HTTP_STATUS__");
	const body = idx >= 0 ? raw.slice(0, Math.max(0, idx - 1)) : raw;
	const status = idx >= 0 ? Number(raw.slice(idx + 15).trim()) : 0;
	let data = body;
	try {
		data = JSON.parse(body);
	} catch {}
	return {
		status,
		data
	};
}
// src/credentials.ts
const GOOGLE_SCOPE_SHEETS = "https://www.googleapis.com/auth/spreadsheets.readonly";
const GOOGLE_SCOPE_BQ = "https://www.googleapis.com/auth/bigquery.readonly";
/** 按用途返回最小只读 OAuth scope：BigQuery 用 bigquery.readonly，其它默认 Sheets 只读 */
function googleScopeForPurpose(purpose) {
	return purpose === "bigquery" ? GOOGLE_SCOPE_BQ : GOOGLE_SCOPE_SHEETS;
}
/** 服务账号 JWT 构造与 RS256 签名（纯函数，供单测离线验证签名与 scope） */
function buildServiceAccountJwt(clientEmail, privateKey, scope) {
	const now = Math.floor(Date.now() / 1e3);
	const header = Buffer.from(JSON.stringify({
		alg: "RS256",
		typ: "JWT"
	})).toString("base64url");
	const claim = Buffer.from(JSON.stringify({
		iss: clientEmail,
		scope,
		aud: "https://oauth2.googleapis.com/token",
		iat: now,
		exp: now + 3600
	})).toString("base64url");
	const sig = crypto.sign("RSA-SHA256", Buffer.from(header + "." + claim), String(privateKey).replace(/\\n/g, "\n")).toString("base64url");
	return header + "." + claim + "." + sig;
}
/** 查找 gcloud CLI（覆盖 PATH 以及官方 Linux/macOS 常见安装目录，避免服务进程 PATH 不含 google-cloud-sdk/bin） */
function findGcloudBin() {
	const cands = [];
	if (process.env.DATAVOICE_GCLOUD_BIN) cands.push(process.env.DATAVOICE_GCLOUD_BIN);
	for (const d of String(process.env.PATH || "").split(path.delimiter).filter(Boolean)) cands.push(path.join(d, "gcloud"));
	const home = homedir();
	cands.push(path.join(home, "google-cloud-sdk", "bin", "gcloud"), "/usr/local/google-cloud-sdk/bin/gcloud", "/opt/google-cloud-sdk/bin/gcloud", "/usr/lib/google-cloud-sdk/bin/gcloud", path.join(home, ".local", "share", "google-cloud-sdk", "bin", "gcloud"), "/snap/bin/gcloud");
	for (const c of cands) try {
		accessSync(c, constants.X_OK);
		return c;
	} catch {}
	return null;
}
/** 读取本机 gcloud 已登录账号的凭据（legacy_credentials/adc.json → credentials.db），不执行外部命令 */
async function readLocalGcloudCredential(preferredEmail) {
	const gDir = path.join(homedir(), ".config", "gcloud");
	const toExtracted = (obj, src) => {
		try {
			const ex = extractGoogleFromObj(obj);
			if (ex.kind === "service_account" && ex.client_email && ex.private_key) return {
				kind: "service_account",
				clientEmail: ex.client_email,
				privateKey: ex.private_key,
				source: src
			};
			if (ex.kind === "oauth" && ex.client_id && ex.client_secret && ex.refresh_token) return {
				kind: "oauth",
				clientId: ex.client_id,
				clientSecret: ex.client_secret,
				refreshToken: ex.refresh_token,
				source: src
			};
		} catch {}
		return null;
	};
	try {
		const lcRoot = path.join(gDir, "legacy_credentials");
		const subs = (await readdir(lcRoot)).sort();
		if (preferredEmail && subs.includes(preferredEmail)) subs.splice(subs.indexOf(preferredEmail), 1), subs.unshift(preferredEmail);
		for (const s of subs) {
			const f = path.join(lcRoot, s, "adc.json");
			if (!existsSync(f)) continue;
			try {
				const r = toExtracted(JSON.parse(await readFile(f, "utf8")), "gcloud legacy_credentials");
				if (r) return r;
			} catch {}
		}
	} catch {}
	try {
		const dbFile = path.join(gDir, "credentials.db");
		if (existsSync(dbFile)) {
			const { DatabaseSync } = await import("node:sqlite");
			const db = new DatabaseSync(dbFile, { readOnly: true });
			try {
				const rows = preferredEmail ? db.prepare("SELECT value FROM credentials WHERE account_id = ?").all(preferredEmail).concat(db.prepare("SELECT value FROM credentials").all()) : db.prepare("SELECT value FROM credentials").all();
				const seenRow = /* @__PURE__ */ new Set();
				for (const row of rows) {
					const rawV = row.value;
					if (typeof rawV === "string" && seenRow.has(rawV)) continue;
					if (typeof rawV === "string") seenRow.add(rawV);
					const txt = typeof rawV === "string" ? rawV : rawV instanceof Uint8Array ? Buffer.from(rawV).toString("utf8") : "";
					if (!txt || txt.trim()[0] !== "{") continue;
					try {
						const r = toExtracted(JSON.parse(txt), "gcloud credentials.db");
						if (r) return r;
					} catch {}
				}
			} finally {
				db.close();
			}
		}
	} catch {}
	return null;
}
/** 解析用户粘贴的回调地址或授权码：兼容完整 URL、query 串、前后多余空白换行或纯 code */
function parseOAuthCallbackInput(input) {
	const raw = String(input || "").trim();
	if (!raw) throw new DataVoiceError("bad-params", "请粘贴浏览器跳转后的完整网址（含 code=...），或直接粘贴授权码 code");
	const fromParams = (sp) => {
		const code = (sp.get("code") || "").trim();
		const state = (sp.get("state") || "").trim();
		const error = (sp.get("error") || "").trim();
		return {
			...code ? { code } : {},
			...state ? { state } : {},
			...error ? { error } : {}
		};
	};
	if (/^https?:\/\//i.test(raw)) try {
		return fromParams(new URL(raw).searchParams);
	} catch {}
	if (/[?&]code=|\bcode=/.test(raw)) {
		const cleanQ = (raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : raw.replace(/^.*?code=/, "code=")).split("#")[0];
		try {
			return fromParams(new URLSearchParams(cleanQ));
		} catch {}
		const mCode = /(?:^|[?&])code=([^&\s#]+)/.exec(raw);
		const mState = /(?:^|[?&])state=([^&\s#]+)/.exec(raw);
		const mErr = /(?:^|[?&])error=([^&\s#]+)/.exec(raw);
		const dec = (s) => {
			if (!s) return void 0;
			try {
				return decodeURIComponent(s);
			} catch {
				return s;
			}
		};
		return {
			...mCode ? { code: dec(mCode[1]) } : {},
			...mState ? { state: dec(mState[1]) } : {},
			...mErr ? { error: dec(mErr[1]) } : {}
		};
	}
	return { code: raw };
}
function tokenScopeText(v) {
	return typeof v === "string" ? v : Array.isArray(v) ? v.join(" ") : "";
}
function scopeHasSheets(sc) {
	return sc.includes("spreadsheets") || sc.includes("auth/drive");
}
function scopeHasBq(sc) {
	return sc.includes("bigquery") || sc.includes("cloud-platform");
}
const execFileP$6 = promisify(execFile);
let configuredDataDir = "";
function configureCredentials(dataDir) {
	configuredDataDir = dataDir;
}
function getCredentialsDataDir() {
	return configuredDataDir || path.join(homedir(), ".datavoice");
}
function getHiddenCredDir(dataDir) {
	return path.join(dataDir || getCredentialsDataDir(), "credentials");
}
async function ensureHiddenDir(dataDir) {
	const dir = getHiddenCredDir(dataDir);
	await mkdir(path.join(dir, "feishu"), {
		recursive: true,
		mode: 448
	});
	await mkdir(path.join(dir, "google"), {
		recursive: true,
		mode: 448
	});
	await chmod(dir, 448).catch(() => {});
	return dir;
}
async function writeSecretJson(filePath, data) {
	await mkdir(path.dirname(filePath), {
		recursive: true,
		mode: 448
	});
	await writeFile(filePath, JSON.stringify(data, null, 2), { mode: 384 });
	await chmod(filePath, 384).catch(() => {});
}
const MAIN_GOOGLE_ID = "google-account";
/** 统一收敛到隐藏目录下唯一的 Google OAuth 主凭据文件 google-account.json（原地更新、不再每次新建 goauth-* 文件） */
async function mergeAndSaveMainGoogle(dataDir, patch, setActive) {
	const hiddenDir = await ensureHiddenDir(dataDir);
	const gdir = path.join(hiddenDir, "google");
	const mainFile = path.join(gdir, "google-account.json");
	let old = {};
	try {
		old = JSON.parse(await readFile(mainFile, "utf8"));
	} catch {}
	const oldScopes = Array.isArray(old.scopes) ? old.scopes.map(String) : String(old.scopes || "").split(/\s+/).filter(Boolean);
	const addScopes = Array.isArray(patch.scopes) ? patch.scopes.map(String) : String(patch.scopes || "").split(/\s+/).filter(Boolean);
	const mergedScopes = Array.from(/* @__PURE__ */ new Set([...oldScopes, ...addScopes]));
	const rec = {
		...old,
		...patch,
		id: MAIN_GOOGLE_ID,
		kind: "oauth",
		client_id: String(patch.client_id || old.client_id || ""),
		client_secret: String(patch.client_secret || old.client_secret || ""),
		refresh_token: String(patch.refresh_token || old.refresh_token || ""),
		scopes: mergedScopes,
		label: "Google 授权（" + ([mergedScopes.some((s) => s.includes("spreadsheets")) ? "表格" : "", mergedScopes.some((s) => scopeHasBq(s)) ? "BigQuery" : ""].filter(Boolean).join(" + ") || "云端服务") + "）",
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	};
	await writeSecretJson(mainFile, rec);
	if (setActive) await saveAuthSettings(dataDir, { googleOptionId: MAIN_GOOGLE_ID });
	try {
		for (const f of await readdir(gdir)) if (/^goauth-.*\.json$/.test(f)) await (await import("node:fs/promises")).unlink(path.join(gdir, f)).catch(() => {});
	} catch {}
	return rec;
}
async function migrateToSingleGoogleFile(dataDir) {
	const hiddenDir = await ensureHiddenDir(dataDir);
	const gdir = path.join(hiddenDir, "google");
	try {
		const settings = await loadAuthSettings(dataDir);
		const files = (await readdir(gdir)).filter((f) => /^goauth-.*\.json$/.test(f));
		if (!files.length) return;
		let seedFile = files.find((f) => "google/" + f && settings.googleOptionId && f === settings.googleOptionId + ".json") || files[0];
		const mergeAll = {};
		const allScopes = [];
		for (const f of files) try {
			const rec = JSON.parse(await readFile(path.join(gdir, f), "utf8"));
			if (f === seedFile) Object.assign(mergeAll, rec);
			const sc = Array.isArray(rec.scopes) ? rec.scopes.map(String) : String(rec.scopes || "").split(/\s+/).filter(Boolean);
			for (const s of sc) if (!allScopes.includes(s)) allScopes.push(s);
		} catch {}
		if (!(settings.googleOptionId ? files.some((f) => f === settings.googleOptionId + ".json") : false)) await writeSecretJson(path.join(gdir, "google-account.json"), {
			...mergeAll,
			id: MAIN_GOOGLE_ID,
			kind: "oauth",
			scopes: allScopes
		});
		else {
			await mergeAndSaveMainGoogle(dataDir, {
				...mergeAll,
				scopes: allScopes
			}, true);
			return;
		}
		for (const f of files) await (await import("node:fs/promises")).unlink(path.join(gdir, f)).catch(() => {});
	} catch {}
}
/** 为 BigQuery 等场景按 Google 邮箱保存/更新 OAuth 凭据：同一邮箱原地更新已有文件；新邮箱才新建 gacc-<hex>.json（互不覆盖） */
async function upsertGoogleCredentialByEmail(dataDir, email, patch) {
	const hiddenDir = await ensureHiddenDir(dataDir);
	const gdir = path.join(hiddenDir, "google");
	const em = String(email || "").trim().toLowerCase();
	let foundId = "";
	try {
		const files = (await readdir(gdir)).filter((f) => f.endsWith(".json"));
		for (const f of files) try {
			const rec = JSON.parse(await readFile(path.join(gdir, f), "utf8"));
			const recEmail = String(rec.email || "").trim().toLowerCase();
			if (em && recEmail === em) {
				foundId = String(rec.id || f.replace(".json", ""));
				break;
			}
		} catch {}
	} catch {}
	if (foundId === "google-account") {
		await mergeAndSaveMainGoogle(dataDir, {
			...patch,
			email: email || void 0,
			label: email ? "Google 账号 · " + email : patch.label
		}, false);
		return {
			id: MAIN_GOOGLE_ID,
			createdNew: false
		};
	}
	const id = foundId || "gacc-" + Math.random().toString(16).slice(2, 8);
	const file = path.join(gdir, id + ".json");
	let old = {};
	try {
		old = JSON.parse(await readFile(file, "utf8"));
	} catch {}
	const oldScopes = Array.isArray(old.scopes) ? old.scopes.map(String) : String(old.scopes || "").split(" ").filter(Boolean);
	const newScopes = Array.isArray(patch.scopes) ? patch.scopes.map(String) : [];
	const scopes = Array.from(/* @__PURE__ */ new Set([...oldScopes, ...newScopes]));
	await writeSecretJson(file, {
		...old,
		...patch,
		id,
		kind: "oauth",
		email: email || old.email || "",
		label: "Google 账号 · " + (email || old.email || id),
		client_id: String(patch.client_id || old.client_id || ""),
		client_secret: String(patch.client_secret || old.client_secret || ""),
		refresh_token: String(patch.refresh_token || old.refresh_token || ""),
		scopes,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	});
	return {
		id,
		createdNew: !foundId
	};
}
function maskSecret(v) {
	const s = String(v || "").trim();
	if (!s) return "";
	if (s.length <= 8) return "****";
	return s.slice(0, 6) + "…" + s.slice(-4);
}
function parseDotenvText(text) {
	const out = {};
	for (const rawLine of String(text).split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
		if (!m) continue;
		let val = m[2].trim();
		if (val.startsWith("\"") && val.endsWith("\"") || val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1);
		else {
			const hash = val.indexOf(" #");
			if (hash >= 0) val = val.slice(0, hash).trim();
		}
		out[m[1]] = val;
	}
	return out;
}
function readCredentialFileSync(filePath) {
	const p = String(filePath || "").trim();
	if (!p || !existsSync(p)) throw new DataVoiceError("cred-file-missing", "凭据文件不存在：" + (p || "(空路径)"));
	const text = readFileSync(p, "utf8");
	const trimmed = text.trim();
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) try {
		return JSON.parse(trimmed);
	} catch {
		throw new DataVoiceError("cred-file-parse", "凭据文件不是合法 JSON：" + p);
	}
	return parseDotenvText(text);
}
/** 按点路径取嵌套值（如 installed.client_id 或 FEISHU_APP_SECRET）；找不到时大小写不敏感兜底 */
function extractByKeyPath(obj, pathExpr) {
	const expr = String(pathExpr || "").trim();
	if (!expr) return obj;
	const parts = expr.split(".").map((s) => s.trim()).filter(Boolean);
	let cur = obj;
	for (const key of parts) {
		if (cur === null || cur === void 0 || typeof cur !== "object") return void 0;
		const rec = cur;
		if (Object.prototype.hasOwnProperty.call(rec, key)) {
			cur = rec[key];
			continue;
		}
		const lower = key.toLowerCase();
		const alt = Object.keys(rec).find((k) => k.toLowerCase() === lower);
		cur = alt !== void 0 ? rec[alt] : void 0;
	}
	return cur;
}
function firstStr(...vals) {
	for (const v of vals) {
		if (typeof v === "string" && v.trim()) return v.trim();
		if (typeof v === "number") return String(v);
	}
	return "";
}
function extractFeishuFromObj(obj, km) {
	const appId = firstStr(km?.appId ? extractByKeyPath(obj, km.appId) : "", extractByKeyPath(obj, "app_id"), extractByKeyPath(obj, "appId"), obj.FEISHU_APP_ID, obj.LARK_APP_ID);
	const appSecret = firstStr(km?.appSecret ? extractByKeyPath(obj, km.appSecret) : "", extractByKeyPath(obj, "app_secret"), extractByKeyPath(obj, "appSecret"), obj.FEISHU_APP_SECRET, obj.LARK_APP_SECRET);
	const brand = String(obj.brand || "feishu");
	if (!appId || !appSecret) throw new DataVoiceError("cred-field-missing", "未能从该文件解析出 AppID 与 App Secret（可用「键名提取」手动指定路径）");
	return {
		appId,
		appSecret,
		brand
	};
}
function extractGoogleFromObj(obj, km) {
	const nested = obj.installed || obj.web || obj;
	if (obj.type === "service_account" || obj.private_key && obj.client_email || km?.privateKey) {
		const private_key = firstStr(km?.privateKey ? extractByKeyPath(obj, km.privateKey) : "", obj.private_key, obj.privateKey);
		const client_email = firstStr(km?.clientEmail ? extractByKeyPath(obj, km.clientEmail) : "", obj.client_email);
		if (!private_key || !client_email) throw new DataVoiceError("cred-field-missing", "服务账号文件缺 private_key 或 client_email");
		return {
			kind: "service_account",
			type: "service_account",
			private_key,
			client_email
		};
	}
	const client_id = firstStr(km?.clientId ? extractByKeyPath(obj, km.clientId) : "", nested.client_id, obj.client_id, obj.GOOGLE_OAUTH_CLIENT_ID);
	const client_secret = firstStr(km?.clientSecret ? extractByKeyPath(obj, km.clientSecret) : "", nested.client_secret, obj.client_secret, obj.GOOGLE_OAUTH_CLIENT_SECRET);
	const refresh_token = firstStr(km?.refreshToken ? extractByKeyPath(obj, km.refreshToken) : "", obj.refresh_token, obj.refreshToken);
	const access_token = firstStr(km?.accessToken ? extractByKeyPath(obj, km.accessToken) : "", obj.access_token, obj.token, obj.accessToken);
	const apiKey = firstStr(km?.apiKey ? extractByKeyPath(obj, km.apiKey) : "", obj.apiKey, obj.api_key, obj.GOOGLE_API_KEY);
	if (refresh_token && client_id && client_secret) return {
		kind: "oauth",
		client_id,
		client_secret,
		refresh_token
	};
	if (access_token) return {
		kind: "access-token",
		access_token
	};
	if (apiKey) return {
		kind: "api-key",
		apiKey
	};
	if (client_id && client_secret) return {
		kind: "oauth-client",
		client_id,
		client_secret
	};
	throw new DataVoiceError("cred-field-missing", "未能从该文件解析出 Google token / refresh_token / API Key（可用「键名提取」指定字段路径）");
}
const RC_FILES = [
	".zshenv",
	".zshrc",
	".zprofile",
	".bashrc",
	".bash_profile",
	".profile"
];
function readShellEnv() {
	const vars = {};
	const sources = {};
	const home = homedir();
	for (const name of RC_FILES) {
		const file = path.join(home, name);
		if (!existsSync(file)) continue;
		try {
			const envLike = { ...vars };
			const parsed = parseDotenvText(readFileSync(file, "utf8"));
			for (const [k, rawV] of Object.entries(parsed)) {
				vars[k] = rawV.replace(/\$\{([A-Z0-9_]+)\}|\$([A-Z0-9_]+)/g, (_m, a, b) => String(envLike[a || b] ?? process.env[a || b] ?? ""));
				sources[k] = "~/" + name;
			}
		} catch {}
	}
	for (const [k, v] of Object.entries(process.env)) if (typeof v === "string" && !vars[k]) {
		vars[k] = v;
		sources[k] = "进程环境变量";
	}
	return {
		vars,
		sources
	};
}
async function readExternalRefs(dir) {
	try {
		const j = JSON.parse(await readFile(path.join(dir, "external-refs.json"), "utf8"));
		return Array.isArray(j.refs) ? j.refs : [];
	} catch {
		return [];
	}
}
async function saveExternalRef(dataDir, ref) {
	const dir = await ensureHiddenDir(dataDir);
	const next = (await readExternalRefs(dir)).filter((x) => x.id !== ref.id).concat([ref]);
	await writeSecretJson(path.join(dir, "external-refs.json"), { refs: next });
}
async function loadAuthSettings(dataDir) {
	try {
		return JSON.parse(await readFile(path.join(getHiddenCredDir(dataDir), "settings.json"), "utf8"));
	} catch {
		return {};
	}
}
async function saveAuthSettings(dataDir, patch) {
	const next = {
		...await loadAuthSettings(dataDir),
		...patch,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	};
	await writeSecretJson(path.join(getHiddenCredDir(dataDir), "settings.json"), next);
	return next;
}
let cachedProfiles = null;
async function listLarkProfiles(force = false) {
	if (!force && cachedProfiles && Date.now() - cachedProfiles.at < 2e4) return cachedProfiles.list;
	try {
		const { stdout } = await execFileP$6("lark-cli", ["profile", "list"], {
			timeout: 1e4,
			maxBuffer: 4194304
		});
		const arr = JSON.parse(stdout);
		const list = Array.isArray(arr) ? arr : Array.isArray(arr?.profiles) ? arr.profiles : [];
		cachedProfiles = {
			at: Date.now(),
			list
		};
		return list;
	} catch {
		return cachedProfiles ? cachedProfiles.list : [];
	}
}
function hasCli(bin) {
	const dirs = String(process.env.PATH || "").split(path.delimiter);
	for (const d of dirs) if (d && existsSync(path.join(d, bin))) return true;
	const extra = [
		"/usr/local/bin",
		"/opt/homebrew/bin",
		path.join(homedir(), ".npm-global/bin")
	];
	for (const d of extra) if (existsSync(path.join(d, bin))) return true;
	return false;
}
async function discoverCredentials(dataDir, force = false) {
	const hiddenDir = await ensureHiddenDir(dataDir);
	const settings = await loadAuthSettings(dataDir);
	const env = readShellEnv();
	const feishu = [];
	const google = [];
	try {
		for (const f of (await readdir(path.join(hiddenDir, "feishu"))).filter((x) => x.endsWith(".json")).sort()) try {
			const rec = JSON.parse(await readFile(path.join(hiddenDir, "feishu", f), "utf8"));
			if (rec && rec.appId && rec.appSecret) feishu.push({
				id: String(rec.id || f.replace(".json", "")),
				label: String(rec.label || "自建凭据 " + maskSecret(rec.appId)),
				category: "hidden-app",
				categoryLabel: "插件凭据库",
				maskedAppId: maskSecret(rec.appId),
				sourceDetail: "插件隐藏目录 · 权限 0600"
			});
		} catch {}
		for (const f of (await readdir(path.join(hiddenDir, "google"))).filter((x) => x.endsWith(".json")).sort()) try {
			const rec = JSON.parse(await readFile(path.join(hiddenDir, "google", f), "utf8"));
			const id = String(rec.id || f.replace(".json", ""));
			if (rec.kind === "oauth" || rec.refresh_token && rec.client_id) {
				const sc = rec.scopes ? Array.isArray(rec.scopes) ? rec.scopes.join(" ") : String(rec.scopes) : "";
				google.push({
					id,
					label: id === "google-account" ? "我的 Google 账号授权" + (sc.includes("spreadsheets") || scopeHasBq(sc) ? " · " + (sc.includes("spreadsheets") ? "表格" : "") + (scopeHasBq(sc) ? (sc.includes("spreadsheets") ? " + " : "") + "BigQuery" : "") : "") : String(rec.label || "插件内 Google OAuth"),
					category: "hidden-oauth",
					categoryLabel: "插件凭据库 · 统一 Google 凭据",
					sourceDetail: "插件隐藏目录 · 原地更新单文件 · 自动刷新 token",
					scopes: sc || void 0,
					hasSheetsScope: sc ? scopeHasSheets(sc) : void 0
				});
			} else if (rec.kind === "oauth-client" || rec.client_id && rec.client_secret && !rec.refresh_token) google.push({
				id,
				label: String(rec.label || "OAuth 客户端配置"),
				category: "oauth-client",
				categoryLabel: "OAuth 客户端（待授权）",
				sourceDetail: "插件隐藏目录 · 需一键授权获取 token"
			});
			else if (rec.kind === "service_account" || rec.client_email) google.push({
				id,
				label: String(rec.label || "服务账号 " + rec.client_email),
				category: "service-account",
				categoryLabel: "插件凭据库 · 服务账号",
				sourceDetail: "服务账号 JSON（需将表格分享给该邮箱）",
				clientEmail: String(rec.client_email || "")
			});
			else if (rec.kind === "api-key" || rec.apiKey) google.push({
				id,
				label: String(rec.label || "API Key " + maskSecret(rec.apiKey)),
				category: "api-key",
				categoryLabel: "插件凭据库 · API Key",
				sourceDetail: "API Key（适合公开表格或已启用 Sheets API 的项目）"
			});
			else if (rec.access_token) google.push({
				id,
				label: String(rec.label || "Access Token " + maskSecret(rec.access_token)),
				category: "access-token",
				categoryLabel: "插件凭据库 · Token",
				sourceDetail: "直接保存的 Access Token"
			});
		} catch {}
	} catch {}
	const refs = await readExternalRefs(hiddenDir);
	for (const r of refs) {
		const exists = existsSync(r.filePath);
		if (r.platform === "feishu") feishu.push({
			id: r.id,
			label: r.label || "外部文件 " + path.basename(r.filePath),
			category: "external-app",
			categoryLabel: r.mode === "reference" ? "引用外部文件" : "已导入外部文件",
			maskedAppId: exists ? "读取文件内 AppID" : "文件不存在",
			sourceDetail: r.filePath
		});
		else google.push({
			id: r.id,
			label: r.label || "外部文件 " + path.basename(r.filePath),
			category: "external-file",
			categoryLabel: r.mode === "reference" ? "引用外部文件" : "已导入外部文件",
			sourceDetail: r.filePath + (exists ? "" : "（文件不存在）"),
			filePath: r.filePath
		});
	}
	const profiles = await listLarkProfiles(force);
	for (const p of profiles) {
		const name = String(p.name || p.appId || "");
		const appId = String(p.appId || name);
		const userStr = p.user ? "用户：" + p.user : "";
		const tokStr = p.tokenStatus ? "token: " + p.tokenStatus : "";
		feishu.push({
			id: "lark-profile:" + name,
			label: String(p.label || name) + (p.active ? "（当前 lark-cli 默认）" : ""),
			category: "lark-profile",
			categoryLabel: "lark-cli profile",
			maskedAppId: maskSecret(appId),
			sourceDetail: [userStr, tokStr].filter(Boolean).join(" · ") || "lark-cli profile",
			profileName: name
		});
	}
	try {
		const cfg = JSON.parse(await readFile(path.join(homedir(), ".lark-cli", "config.json"), "utf8"));
		for (const app of Array.isArray(cfg.apps) ? cfg.apps : []) {
			const appId = String(app.appId || app.app_id || "");
			const pname = String(app.name || appId);
			if (appId && !feishu.some((x) => x.id === "lark-profile:" + pname)) feishu.push({
				id: "lark-profile:" + pname,
				label: pname,
				category: "lark-profile",
				categoryLabel: "lark-cli 应用配置",
				maskedAppId: maskSecret(appId),
				sourceDetail: "~/.lark-cli/config.json",
				profileName: pname
			});
		}
	} catch {}
	const gwsDir = path.join(homedir(), ".config", "gws");
	const gwsCandidates = [path.join(gwsDir, "token.json"), path.join(gwsDir, "credentials.json")];
	const seenRefresh = /* @__PURE__ */ new Set();
	for (const gf of gwsCandidates) {
		if (!existsSync(gf)) continue;
		try {
			const j = JSON.parse(await readFile(gf, "utf8"));
			const fpKey = String(j.refresh_token || "") || gf;
			if (seenRefresh.has(fpKey)) continue;
			seenRefresh.add(fpKey);
			const sc = String(j.scope || j.scopes || "");
			google.push({
				id: "gws-file:" + path.basename(gf, ".json"),
				label: "gws 本地授权（" + path.basename(gf) + "）",
				category: "gws-file",
				categoryLabel: "gws 已有授权",
				sourceDetail: gf,
				scopes: sc || void 0,
				hasSheetsScope: sc ? sc.includes("spreadsheets") : false
			});
		} catch {}
	}
	if (existsSync(path.join(gwsDir, "client_secret.json"))) {}
	const feiIdKey = env.vars.FEISHU_APP_ID ? "FEISHU_APP_ID" : env.vars.LARK_APP_ID ? "LARK_APP_ID" : "";
	if (feiIdKey) {
		const secKey = env.vars.FEISHU_APP_SECRET ? "FEISHU_APP_SECRET" : env.vars.LARK_APP_SECRET ? "LARK_APP_SECRET" : "";
		if (secKey) {
			const appId = env.vars[feiIdKey];
			const src = env.sources[feiIdKey] || "环境变量";
			feishu.push({
				id: "env-app:" + feiIdKey,
				label: "环境变量 AppID（" + maskSecret(appId) + "）",
				category: "env-app",
				categoryLabel: src + " 环境变量",
				maskedAppId: maskSecret(appId),
				sourceDetail: src + " 中的 " + feiIdKey + " / " + secKey
			});
		}
	}
	const gcloudAdc = path.join(homedir(), ".config", "gcloud", "application_default_credentials.json");
	if (existsSync(gcloudAdc)) google.push({
		id: "gcloud-adc:default",
		label: "gcloud 默认应用凭证（ADC）",
		category: "gcloud-file",
		categoryLabel: "gcloud ADC 文件",
		sourceDetail: gcloudAdc + "（其默认 scope 不含 Sheets，选中可读性以测试为准）",
		filePath: gcloudAdc,
		hasSheetsScope: false
	});
	if (!existsSync(gcloudAdc) && !google.some((g) => g.id === "gcloud-adc:default")) {
		const lg = await readLocalGcloudCredential().catch(() => null);
		if (lg) google.push({
			id: "gcloud-adc:default",
			label: lg.kind === "service_account" ? lg.clientEmail + "（本机 gcloud 服务账号）" : "gcloud 登录态（本机 gcloud）",
			category: "gcloud-file",
			categoryLabel: lg.kind === "service_account" ? "gcloud 服务账号密钥" : "gcloud 登录凭据",
			sourceDetail: lg.source + " · 自动识别免浏览器授权",
			...lg.kind === "service_account" ? { clientEmail: lg.clientEmail } : {}
		});
	}
	const googleCredsPath = env.vars.GOOGLE_APPLICATION_CREDENTIALS;
	if (googleCredsPath && existsSync(googleCredsPath)) google.push({
		id: "env-file:GAPC",
		label: "环境变量指定的 Google 凭据文件",
		category: "env-file",
		categoryLabel: "GOOGLE_APPLICATION_CREDENTIALS",
		sourceDetail: googleCredsPath,
		filePath: googleCredsPath
	});
	for (const key of [
		"GSHEETS_API_KEY",
		"GOOGLE_SHEETS_API_KEY",
		"GOOGLE_API_KEY",
		"GOOGLE_GENERATIVE_AI_API_KEY"
	]) if (env.vars[key] && !google.some((g) => g.id === "env-apikey:" + key)) google.push({
		id: "env-apikey:" + key,
		label: "环境变量 API Key（" + maskSecret(env.vars[key]) + "）",
		category: "env-apikey",
		categoryLabel: "环境变量 API Key",
		sourceDetail: (env.sources[key] || "环境变量") + " · " + key
	});
	const hasLark = hasCli("lark-cli");
	const hasGws = hasCli("gws");
	let activeFeishuId = settings.feishuOptionId && feishu.some((f) => f.id === settings.feishuOptionId) ? settings.feishuOptionId : "";
	if (!activeFeishuId) activeFeishuId = feishu.find((f) => f.category === "lark-profile" && f.label.includes("当前 lark-cli 默认"))?.id || feishu.find((f) => f.category === "lark-profile")?.id || "";
	let activeGoogleId = settings.googleOptionId && google.some((g) => g.id === settings.googleOptionId) ? settings.googleOptionId : "";
	if (!activeGoogleId) {
		const hiddenSheets = google.find((g) => g.id === "google-account") || google.find((g) => g.hasSheetsScope === true && g.category.startsWith("hidden"));
		activeGoogleId = hiddenSheets ? hiddenSheets.id : google.find((g) => g.category === "gws-file")?.id || "";
	}
	let googleOAuthClient = null;
	if (env.vars.GOOGLE_OAUTH_CLIENT_ID && env.vars.GOOGLE_OAUTH_CLIENT_SECRET) googleOAuthClient = {
		clientIdMasked: maskSecret(env.vars.GOOGLE_OAUTH_CLIENT_ID),
		source: env.sources.GOOGLE_OAUTH_CLIENT_ID || "环境变量"
	};
	else if (existsSync(path.join(gwsDir, "client_secret.json"))) try {
		const cs = JSON.parse(await readFile(path.join(gwsDir, "client_secret.json"), "utf8"));
		const cid = (cs.installed || cs.web || cs).client_id;
		if (cid) googleOAuthClient = {
			clientIdMasked: maskSecret(String(cid)),
			source: "~/.config/gws/client_secret.json"
		};
	} catch {}
	else if (existsSync(gcloudAdc)) try {
		const ad = JSON.parse(await readFile(gcloudAdc, "utf8"));
		if (ad.client_id && ad.client_secret) googleOAuthClient = {
			clientIdMasked: maskSecret(String(ad.client_id)),
			source: "gcloud ADC 客户端"
		};
	} catch {}
	return {
		feishu,
		google,
		activeFeishuId,
		activeGoogleId,
		hiddenDir,
		googleOAuthClient,
		hasGwsCli: hasGws,
		hasLarkCli: hasLark
	};
}
async function resolveFeishuAuth(dataDir, optionId) {
	const settings = await loadAuthSettings(dataDir);
	const id = optionId !== void 0 ? optionId : settings.feishuOptionId;
	if (!id) return { mode: "default-cli" };
	const hiddenDir = getHiddenCredDir(dataDir);
	if (id.startsWith("lark-profile:")) return {
		mode: "profile",
		profileName: id.slice(13)
	};
	if (id.startsWith("env-app:")) {
		const env = readShellEnv();
		const idKey = env.vars[id.slice(8)] ? id.slice(8) : "FEISHU_APP_ID";
		const appId = env.vars[idKey];
		const appSecret = env.vars.FEISHU_APP_SECRET || env.vars.LARK_APP_SECRET;
		if (appId && appSecret) return {
			mode: "app",
			appId,
			appSecret,
			brand: "feishu"
		};
	}
	const f = path.join(hiddenDir, "feishu", id.replace(/[^A-Za-z0-9_-]/g, "") + ".json");
	if (existsSync(f)) {
		const rec = JSON.parse(await readFile(f, "utf8"));
		if (rec.appId && rec.appSecret) return {
			mode: "app",
			appId: rec.appId,
			appSecret: rec.appSecret,
			brand: rec.brand || "feishu"
		};
	}
	const ref = (await readExternalRefs(hiddenDir)).find((r) => r.id === id);
	if (ref) {
		const fe = extractFeishuFromObj(readCredentialFileSync(ref.filePath), ref.keyMap);
		return {
			mode: "app",
			appId: fe.appId,
			appSecret: fe.appSecret,
			brand: fe.brand
		};
	}
	return { mode: "default-cli" };
}
async function resolveGoogleAuth(dataDir, optionId) {
	const settings = await loadAuthSettings(dataDir);
	const id = optionId !== void 0 ? optionId : settings.googleOptionId;
	const hiddenDir = getHiddenCredDir(dataDir);
	const env = readShellEnv();
	const buildFromExtracted = (ex, suffix) => {
		if (ex.kind === "api-key" && ex.apiKey) return {
			mode: "api-key",
			apiKey: ex.apiKey
		};
		if (ex.kind === "access-token" && ex.access_token) return {
			mode: "access-token",
			accessToken: ex.access_token
		};
		if (ex.kind === "oauth" && ex.client_id && ex.client_secret && ex.refresh_token) return {
			mode: "oauth",
			clientId: ex.client_id,
			clientSecret: ex.client_secret,
			refreshToken: ex.refresh_token,
			optionId: suffix
		};
		if (ex.kind === "service_account" && ex.client_email && ex.private_key) return {
			mode: "service_account",
			clientEmail: ex.client_email,
			privateKey: ex.private_key
		};
		if (ex.client_id && ex.client_secret) return {
			mode: "oauth-client-only",
			clientId: ex.client_id,
			clientSecret: ex.client_secret
		};
		return { mode: "default" };
	};
	if (id) {
		const f = path.join(hiddenDir, "google", id.replace(/[^A-Za-z0-9_-]/g, "") + ".json");
		if (existsSync(f) && !id.startsWith("gws-file:")) {
			const rec = JSON.parse(await readFile(f, "utf8"));
			if (rec.kind === "oauth" && rec.refresh_token) return {
				mode: "oauth",
				clientId: rec.client_id,
				clientSecret: rec.client_secret,
				refreshToken: rec.refresh_token,
				optionId: id,
				hiddenFile: f
			};
			return buildFromExtracted({
				kind: rec.kind,
				access_token: rec.access_token,
				apiKey: rec.apiKey,
				private_key: rec.private_key,
				client_email: rec.client_email,
				client_id: rec.client_id,
				client_secret: rec.client_secret,
				refresh_token: rec.refresh_token
			}, id);
		}
		if (id.startsWith("gws-file:")) {
			const name = id.slice(9);
			const gf = path.join(homedir(), ".config", "gws", name + ".json");
			if (existsSync(gf)) {
				const j = JSON.parse(await readFile(gf, "utf8"));
				const csPath = path.join(homedir(), ".config", "gws", "client_secret.json");
				const cs = existsSync(csPath) ? JSON.parse(await readFile(csPath, "utf8")) : {};
				const nested = cs.installed || cs.web || {};
				return buildFromExtracted({
					kind: "oauth",
					client_id: j.client_id || nested.client_id,
					client_secret: j.client_secret || nested.client_secret,
					refresh_token: j.refresh_token
				}, id);
			}
		}
		if (id.startsWith("env-apikey:")) {
			const k = id.slice(11);
			if (env.vars[k]) return {
				mode: "api-key",
				apiKey: env.vars[k]
			};
		}
		if (id === "gcloud-adc:default") {
			const p = path.join(homedir(), ".config", "gcloud", "application_default_credentials.json");
			if (existsSync(p)) try {
				const fromAdc = buildFromExtracted(extractGoogleFromObj(readCredentialFileSync(p)), id);
				if (fromAdc.mode !== "default") return fromAdc;
			} catch {}
			let prefEmail = "";
			try {
				const gb = findGcloudBin();
				if (gb) {
					const { stdout } = await execFileP$6(gb, [
						"config",
						"get-value",
						"account"
					], { timeout: 3e3 });
					const v = String(stdout || "").trim();
					if (v && v !== "(unset)") prefEmail = v;
				}
			} catch {}
			const localG = await readLocalGcloudCredential(prefEmail || void 0);
			if (localG) {
				if (localG.kind === "service_account") return {
					mode: "service_account",
					clientEmail: localG.clientEmail,
					privateKey: localG.privateKey
				};
				return {
					mode: "oauth",
					clientId: localG.clientId,
					clientSecret: localG.clientSecret,
					refreshToken: localG.refreshToken,
					optionId: id
				};
			}
		}
		if (id === "env-file:GAPC" && env.vars.GOOGLE_APPLICATION_CREDENTIALS) return buildFromExtracted(extractGoogleFromObj(readCredentialFileSync(env.vars.GOOGLE_APPLICATION_CREDENTIALS)), id);
		const ref = (await readExternalRefs(hiddenDir)).find((r) => r.id === id);
		if (ref) return buildFromExtracted(extractGoogleFromObj(readCredentialFileSync(ref.filePath), ref.keyMap), id);
	}
	if (!id) try {
		for (const fn of (await readdir(path.join(hiddenDir, "google"))).filter((x) => x.endsWith(".json"))) {
			const rec = JSON.parse(await readFile(path.join(hiddenDir, "google", fn), "utf8"));
			const sc = Array.isArray(rec.scopes) ? rec.scopes.join(" ") : String(rec.scopes || "");
			if (rec.refresh_token && sc.includes("spreadsheets")) return {
				mode: "oauth",
				clientId: rec.client_id,
				clientSecret: rec.client_secret,
				refreshToken: rec.refresh_token,
				optionId: rec.id,
				hiddenFile: path.join(hiddenDir, "google", fn)
			};
		}
	} catch {}
	return { mode: "default" };
}
const tokenCache = /* @__PURE__ */ new Map();
const feishuTokenCache = /* @__PURE__ */ new Map();
function clearTokenCaches() {
	tokenCache.clear();
	feishuTokenCache.clear();
}
/** 复用本机 gcloud CLI 当前登录态获取令牌：优先 application-default print-access-token（若有 ADC），再 auth print-access-token */
async function tryGcloudCliAccessToken() {
	const cacheKey = "g:cli";
	const cachedCli = tokenCache.get(cacheKey);
	if (cachedCli && cachedCli.expiresAt > Date.now() + 3e4) return {
		accessToken: cachedCli.accessToken,
		scope: cachedCli.scope,
		modeLabel: "gcloud CLI 登录态"
	};
	const bin = findGcloudBin();
	if (!bin) return null;
	const adcExists = existsSync(path.join(homedir(), ".config", "gcloud", "application_default_credentials.json"));
	const argSets = [];
	if (adcExists) argSets.push([
		"auth",
		"application-default",
		"print-access-token"
	]);
	argSets.push(["auth", "print-access-token"]);
	for (const args of argSets) try {
		const { stdout } = await execFileP$6(bin, args, { timeout: 1e4 });
		const tok = String(stdout || "").trim();
		if (tok.length > 20 && !/\s/.test(tok)) {
			const scope = "https://www.googleapis.com/auth/cloud-platform";
			tokenCache.set(cacheKey, {
				accessToken: tok,
				expiresAt: Date.now() + 24e4,
				scope
			});
			return {
				accessToken: tok,
				scope,
				modeLabel: "gcloud CLI 登录态"
			};
		}
	} catch {}
	return null;
}
async function getGoogleAccessToken(dataDir, optionId, opts) {
	const auth = await resolveGoogleAuth(dataDir, optionId);
	if (auth.mode === "api-key") return {
		apiKey: auth.apiKey,
		modeLabel: "API Key"
	};
	if (auth.mode === "access-token") return {
		accessToken: auth.accessToken,
		modeLabel: "Access Token"
	};
	if (auth.mode === "oauth") {
		const cached = tokenCache.get("g:" + auth.optionId);
		if (cached && cached.expiresAt > Date.now() + 3e4) return {
			accessToken: cached.accessToken,
			scope: cached.scope,
			modeLabel: "OAuth"
		};
		const cr = await curlJson("POST", "https://oauth2.googleapis.com/token", {
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: auth.clientId,
				client_secret: auth.clientSecret,
				refresh_token: auth.refreshToken
			}).toString(),
			timeoutSec: 20
		});
		const j = cr.data || {};
		if (cr.status < 200 || cr.status >= 300 || !j.access_token) {
			if (optionId === "gcloud-adc:default" || auth.optionId === "gcloud-adc:default") {
				const cliTk = await tryGcloudCliAccessToken();
				if (cliTk) return cliTk;
			}
			const errMsg = typeof j.error === "object" && j.error ? j.error.message || JSON.stringify(j.error) : j.error_description || j.error || "";
			throw new DataVoiceError("gws-auth", "Google refresh_token 换取 access_token 失败（HTTP " + cr.status + "）：" + String(errMsg).slice(0, 140) + "。请重新授权 Google 凭据。");
		}
		const expiresAt = Date.now() + Number(j.expires_in || 3600) * 1e3;
		tokenCache.set("g:" + auth.optionId, {
			accessToken: j.access_token,
			expiresAt,
			scope: String(j.scope || "")
		});
		if (auth.hiddenFile) try {
			const rec = JSON.parse(await readFile(auth.hiddenFile, "utf8"));
			rec.access_token = j.access_token;
			rec.expiry_date = expiresAt;
			if (j.scope) rec.scopes = j.scope.split(" ");
			await writeSecretJson(auth.hiddenFile, rec);
		} catch {}
		return {
			accessToken: j.access_token,
			scope: String(j.scope || ""),
			modeLabel: "OAuth"
		};
	}
	if (auth.mode === "service_account") {
		const scope = googleScopeForPurpose(opts && opts.purpose);
		const cacheKey = "g:sa:" + auth.clientEmail + ":" + scope;
		const cachedSa = tokenCache.get(cacheKey);
		if (cachedSa && cachedSa.expiresAt > Date.now() + 3e4) return {
			accessToken: cachedSa.accessToken,
			scope,
			modeLabel: "服务账号"
		};
		const assertion = buildServiceAccountJwt(auth.clientEmail, auth.privateKey, scope);
		const cr = await curlJson("POST", "https://oauth2.googleapis.com/token", {
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
				assertion
			}).toString(),
			timeoutSec: 20
		});
		const j = cr.data || {};
		if (cr.status < 200 || cr.status >= 300 || !j.access_token) throw new DataVoiceError("gws-auth", "服务账号换取 token 失败：" + String(j.error_description || j.error || "").slice(0, 140));
		tokenCache.set(cacheKey, {
			accessToken: j.access_token,
			expiresAt: Date.now() + 35e5,
			scope
		});
		return {
			accessToken: j.access_token,
			scope,
			modeLabel: "服务账号"
		};
	}
	if (optionId === "gcloud-adc:default" || !optionId) {
		const cliTk = await tryGcloudCliAccessToken();
		if (cliTk) return cliTk;
	}
	return { modeLabel: "未配置" };
}
async function exchangeGoogleCode(clientId, clientSecret, code, redirectUri) {
	const cr = await curlJson("POST", "https://oauth2.googleapis.com/token", {
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			code,
			client_id: clientId,
			client_secret: clientSecret,
			redirect_uri: redirectUri,
			grant_type: "authorization_code"
		}).toString(),
		timeoutSec: 20
	});
	if (cr.status < 200 || cr.status >= 300 || !(cr.data && cr.data.access_token)) throw new DataVoiceError("gws-auth", "换取 Google token 失败：" + String(cr.data && (cr.data.error_description || cr.data.error) || "HTTP " + cr.status).slice(0, 140));
	return cr.data;
}
async function getFeishuTenantToken(appId, appSecret, brand = "feishu") {
	const ck = appId + ":" + brand;
	const hit = feishuTokenCache.get(ck);
	if (hit && hit.expiresAt > Date.now() + 3e4) return hit.token;
	const resp = await fetch((brand === "lark" ? "https://open.larksuite.com" : "https://open.feishu.cn") + "/open-apis/auth/v3/tenant_access_token/internal", {
		method: "POST",
		headers: { "Content-Type": "application/json; charset=utf-8" },
		body: JSON.stringify({
			app_id: appId,
			app_secret: appSecret
		}),
		signal: AbortSignal.timeout(12e3)
	});
	const j = await resp.json().catch(() => ({}));
	if (!resp.ok || j.code !== 0 || !j.tenant_access_token) throw new DataVoiceError("lark-auth", "该 AppID/Secret 获取飞书 tenant_access_token 失败（code=" + (j.code ?? resp.status) + "：" + String(j.msg || "请核对 AppID 与 Secret").slice(0, 80) + "）");
	feishuTokenCache.set(ck, {
		token: j.tenant_access_token,
		expiresAt: Date.now() + Number(j.expire || 7200) * 1e3
	});
	return j.tenant_access_token;
}
async function feishuDirectApi(appId, appSecret, brand, method, apiPath, params, body) {
	let url = (brand === "lark" ? "https://open.larksuite.com" : "https://open.feishu.cn") + apiPath;
	if (params && Object.keys(params).length) {
		const q = new URLSearchParams();
		for (const [k, v] of Object.entries(params)) if (v !== void 0 && v !== null) q.append(k, typeof v === "string" ? v : JSON.stringify(v));
		url += "?" + q.toString();
	}
	const token = await getFeishuTenantToken(appId, appSecret, brand);
	const j = await (await fetch(url, {
		method: method.toUpperCase(),
		headers: {
			Authorization: "Bearer " + token,
			"Content-Type": "application/json; charset=utf-8"
		},
		...body ? { body: JSON.stringify(body) } : {},
		signal: AbortSignal.timeout(25e3)
	})).json().catch(() => ({}));
	if (j.code !== 0) {
		const msg = String(j.msg || "飞书接口失败");
		if ([
			131005,
			91403,
			99991672,
			1254036,
			99991661
		].includes(Number(j.code)) || msg.toLowerCase().includes("permission") || msg.toLowerCase().includes("scope") || msg.toLowerCase().includes("forbidden")) throw new DataVoiceError("lark-permission", "当前选中的飞书 AppID（" + maskSecret(appId) + "）没有该文档或接口权限：" + msg.slice(0, 90) + "。可在「凭据设置」切换其他 AppID。");
		throw new DataVoiceError("lark-api", "飞书接口错误(code=" + j.code + "): " + msg.slice(0, 150));
	}
	return j.data !== void 0 ? j.data : j;
}
// src/adapters/remote-links.ts
const execFileP$5 = promisify(execFile);
function findCli(name, envVar) {
	const cands = [];
	if (envVar && process.env[envVar]) cands.push(process.env[envVar]);
	for (const dir of String(process.env.PATH || "").split(path.delimiter).filter(Boolean)) cands.push(path.join(dir, name));
	cands.push(path.join(homedir(), ".npm-global", "bin", name), "/usr/local/bin/" + name, "/opt/homebrew/bin/" + name);
	for (const c of cands) try {
		accessSync(c, constants.X_OK);
		return c;
	} catch {}
	return null;
}
async function runCliJson(cli, args, timeoutMs = 3e4) {
	try {
		const { stdout } = await execFileP$5(cli, args, {
			timeout: timeoutMs,
			maxBuffer: 33554432
		});
		return JSON.parse(stdout);
	} catch (e) {
		const ex = e;
		for (const raw of [
			ex.stdout,
			ex.stderr,
			ex.message
		]) {
			if (!raw) continue;
			try {
				return JSON.parse(raw);
			} catch {}
			const i = raw.indexOf("{");
			const j = raw.lastIndexOf("}");
			if (i >= 0 && j > i) try {
				return JSON.parse(raw.slice(i, j + 1));
			} catch {}
		}
		throw new DataVoiceError("cli-error", cli + " 执行失败: " + String(ex.stderr || ex.message || e).slice(0, 200));
	}
}
function mapLarkError(errObj, rawCode) {
	const msg = String(errObj?.message || rawCode || "飞书接口调用失败");
	const code = rawCode || errObj?.code || 0;
	const sub = String(errObj?.subtype || "");
	const type = String(errObj?.type || "");
	if (type === "authentication" || sub === "token_missing" || code === 99991663) return new DataVoiceError("lark-auth", "飞书凭证不可用：user 身份未登录且 bot token 获取失败（" + msg + "）");
	if (type === "permission" || sub === "permission_denied" || code === 131005 || code === 91403 || code === 99991672 || code === 1254036 || msg.includes("permission") || msg.includes("forbidden")) return new DataVoiceError("lark-permission", "暂时读不到这篇飞书文档：可在下方「一键授权飞书」后重试，或把文档分享给你的飞书应用机器人（接口原始信息：" + msg.slice(0, 80) + "）");
	return new DataVoiceError("lark-api", "飞书接口错误" + (code ? "(" + code + ")" : "") + ": " + msg.slice(0, 200));
}
let cachedIdentity = null;
async function larkCall(method, apiPath, params, body) {
	const feAuth = await resolveFeishuAuth(getCredentialsDataDir()).catch(() => ({ mode: "default-cli" }));
	if (feAuth.mode === "app") return feishuDirectApi(feAuth.appId, feAuth.appSecret, feAuth.brand, method, apiPath, params, body);
	const cli = findCli("lark-cli", "DATAVOICE_LARK_CLI");
	if (!cli) throw new DataVoiceError("lark-missing", "未找到 lark-cli（可在「凭据设置」选择 AppID/Secret 直连凭据，无需安装 lark-cli）");
	const baseArgs = [
		...feAuth.mode === "profile" && feAuth.profileName ? ["--profile", feAuth.profileName] : [],
		"api",
		method,
		apiPath
	];
	if (params && Object.keys(params).length) baseArgs.push("--params", JSON.stringify(params));
	if (body) baseArgs.push("--data", JSON.stringify(body));
	const tryAs = async (identity) => {
		const r = await runCliJson(cli, [
			...baseArgs,
			"--as",
			identity
		], 3e4);
		if (r && r.ok === false && r.error) throw mapLarkError(r.error, r.error.code);
		if (r && typeof r.code === "number" && r.code !== 0) throw mapLarkError({
			code: r.code,
			message: r.msg
		}, r.code);
		return r;
	};
	const order = cachedIdentity ? cachedIdentity.value === "user" ? ["user", "bot"] : ["bot", "user"] : ["user", "bot"];
	let lastErr = null;
	for (const id of order) try {
		const r = await tryAs(id);
		cachedIdentity = {
			value: id,
			at: Date.now()
		};
		let cur = r;
		for (let i = 0; i < 4; i++) if (cur && typeof cur === "object" && cur.data && typeof cur.data === "object" && (cur.code === 0 || cur.ok === true)) cur = cur.data;
		else break;
		return cur;
	} catch (e) {
		lastErr = e;
		if (id === "user" && e instanceof DataVoiceError && (e.code === "lark-auth" || e.code === "lark-permission")) continue;
		if (id === "user") continue;
		throw e;
	}
	throw lastErr || new DataVoiceError("lark-api", "飞书接口调用失败");
}
function parseDataLink(rawUrl) {
	const url = String(rawUrl || "").trim();
	if (!/^https?:\/\//i.test(url)) throw new DataVoiceError("bad-url", "请输入 http(s) 链接");
	let u;
	try {
		u = new URL(url);
	} catch {
		throw new DataVoiceError("bad-url", "链接格式不正确: " + url.slice(0, 80));
	}
	const host = u.hostname.toLowerCase();
	const segs = u.pathname.split("/").filter(Boolean);
	if (host.includes("docs.google.com") && segs[0] === "spreadsheets" && segs[1] === "d" && segs[2]) return {
		platform: "gws",
		urlType: "gws",
		token: segs[2],
		url
	};
	if (host.includes("feishu") || host.includes("larksuite") || host.includes("lark")) {
		const kind = segs[0];
		const token = segs[1];
		if (kind === "wiki" && token) return {
			platform: "lark",
			urlType: "wiki",
			token,
			url
		};
		if ((kind === "base" || kind === "bitable") && token) return {
			platform: "lark",
			urlType: "base",
			token,
			url
		};
		if (kind === "sheets" && token) return {
			platform: "lark",
			urlType: "sheets",
			token,
			url
		};
		if ((kind === "docx" || kind === "docs" || kind === "doc") && token) return {
			platform: "lark",
			urlType: "docx",
			token,
			url
		};
	}
	throw new DataVoiceError("unsupported-url", "暂不支持自动识别该链接：支持飞书 wiki/base/sheets 链接与 Google Sheets 链接（当前域名: " + host + "）");
}
async function resolveLarkLink(url) {
	const p = parseDataLink(url);
	if (p.platform !== "lark") throw new DataVoiceError("bad-url", "非飞书链接");
	if (p.urlType === "docx") throw new DataVoiceError("unsupported-type", "这是飞书云文档（文字文档），不是表格；请粘贴多维表格（base）或电子表格（sheets）链接");
	if (p.urlType === "wiki") {
		const d = await larkCall("GET", "/open-apis/wiki/v2/spaces/get_node", { token: p.token });
		const node = d?.node || d;
		const objToken = node?.obj_token;
		const objType = String(node?.obj_type || "");
		const title = String(node?.title || "");
		if (!objToken) throw new DataVoiceError("lark-api", "飞书 wiki 节点解析失败：未返回 obj_token");
		if (objType === "bitable") return {
			kind: "lark-base",
			appToken: objToken,
			title: title || "飞书多维表格"
		};
		if (objType === "sheet") return {
			kind: "lark-sheet",
			spreadsheetToken: objToken,
			title: title || "飞书电子表格"
		};
		throw new DataVoiceError("unsupported-type", "该知识库节点对应的是「" + (objType || "非表格") + "」类型，数说暂只支持多维表格与电子表格");
	}
	if (p.urlType === "base") {
		let title = "飞书多维表格";
		try {
			const d = await larkCall("GET", "/open-apis/bitable/v1/apps/" + encodeURIComponent(p.token));
			title = d?.app?.name || d?.name || title;
		} catch (e) {
			if (e instanceof DataVoiceError && e.code === "lark-permission") throw e;
		}
		return {
			kind: "lark-base",
			appToken: p.token,
			title
		};
	}
	let title = "飞书电子表格";
	try {
		const d = await larkCall("GET", "/open-apis/sheets/v3/spreadsheets/" + encodeURIComponent(p.token));
		title = d?.spreadsheet?.title || d?.title || title;
	} catch (e) {
		if (e instanceof DataVoiceError && e.code === "lark-permission") throw e;
	}
	return {
		kind: "lark-sheet",
		spreadsheetToken: p.token,
		title
	};
}
/** 飞书 Base 字段值归一化为简单标量（文本段数组 / 富文本对象 / 人员对象 / 日期等转成字符串或数值）。 */
function normalizeLarkValue(v) {
	if (v === null || v === void 0) return null;
	if (typeof v === "number" || typeof v === "boolean" || typeof v === "string") {
		if (typeof v === "number" && v > 1e11 && v < 0x9184e72a000) return new Date(v).toISOString();
		return v;
	}
	if (Array.isArray(v)) {
		if (v.every((x) => x && typeof x === "object" && "text" in x)) return v.map((x) => String(x.text ?? "")).join("");
		return v.map((x) => String(normalizeLarkValue(x) ?? "")).join(", ");
	}
	if (typeof v === "object") {
		const o = v;
		if ("text" in o && typeof o.text === "string") return o.text;
		if ("name" in o && typeof o.name === "string") return o.name;
		if ("link" in o && typeof o.link === "string") return o.link;
		return JSON.stringify(o);
	}
	return String(v);
}
function inferSimpleType(values) {
	const nonNull = values.filter((x) => x !== null && x !== void 0 && x !== "");
	if (!nonNull.length) return "string";
	if (nonNull.every((x) => typeof x === "number")) return "float";
	if (nonNull.every((x) => typeof x === "boolean")) return "bool";
	const strs = nonNull.map((x) => String(x));
	if (strs.every((s) => /^-?\d+$/.test(s))) return "int";
	if (strs.every((s) => /^-?\d+(\.\d+)?$/.test(s))) return "float";
	if (strs.every((s) => /^\d{4}-\d{2}-\d{2}/.test(s))) return "date";
	return "string";
}
const LARK_FIELD_TYPE = {
	1: "text",
	2: "number",
	3: "select",
	4: "multi_select",
	5: "datetime",
	7: "checkbox",
	11: "user",
	13: "phone",
	15: "url",
	17: "attachment",
	18: "link",
	19: "lookup",
	20: "formula",
	21: "duplex_link",
	22: "location",
	23: "group_chat",
	1001: "created_time",
	1002: "modified_time",
	1003: "created_by",
	1004: "modified_by",
	1005: "auto_number"
};
async function larkBaseTables(cfg) {
	const resolved = cfg.params?.appToken ? null : await resolveLarkLink(String(cfg.params?.url || ""));
	const appToken = cfg.params?.appToken || resolved?.appToken || "";
	if (!appToken) throw new DataVoiceError("missing-param", "飞书多维表格缺少 appToken / url");
	const items = [];
	let pageToken = "";
	for (let page = 0; page < 10; page++) {
		const params = { page_size: 100 };
		if (pageToken) params.page_token = pageToken;
		const d = await larkCall("GET", "/open-apis/bitable/v1/apps/" + encodeURIComponent(appToken) + "/tables", params);
		const list = Array.isArray(d?.items) ? d.items : [];
		items.push(...list);
		if (!d?.has_more || !d?.page_token) break;
		pageToken = String(d.page_token);
	}
	return items.map((t) => ({
		sourceId: cfg.id,
		tableId: String(t.table_id),
		displayName: String(t.name || t.table_id),
		tags: []
	}));
}
const larkBaseAdapter = {
	kind: "lark-base",
	auth: "cli-login",
	prerequisites: [{
		name: "lark-cli",
		check: "lark-cli auth status",
		guide: "安装并配置 lark-cli（飞书用户授权或机器人文档权限）"
	}],
	listTables: larkBaseTables,
	async describeSchema(cfg, tableId) {
		const resolved = cfg.params?.appToken ? null : await resolveLarkLink(String(cfg.params?.url || ""));
		const appToken = cfg.params?.appToken || resolved?.appToken || "";
		const d = await larkCall("GET", "/open-apis/bitable/v1/apps/" + encodeURIComponent(appToken) + "/tables/" + encodeURIComponent(tableId) + "/fields", { page_size: 200 });
		const fields = Array.isArray(d?.items) ? d.items : [];
		let sampleRecs = [];
		try {
			const rd = await larkCall("GET", "/open-apis/bitable/v1/apps/" + encodeURIComponent(appToken) + "/tables/" + encodeURIComponent(tableId) + "/records", { page_size: 5 });
			sampleRecs = (Array.isArray(rd?.items) ? rd.items : []).map((r) => {
				const o = {};
				const f = r?.fields || {};
				for (const [k, v] of Object.entries(f)) o[k] = normalizeLarkValue(v);
				return o;
			});
		} catch {
			sampleRecs = [];
		}
		const probedAt = (/* @__PURE__ */ new Date()).toISOString();
		return {
			columns: fields.map((f) => {
				const name = String(f.field_name || f.name || f.field_id);
				const vals = sampleRecs.map((r) => r[name]).filter((v) => v !== null && v !== void 0 && v !== "");
				return {
					name,
					type: LARK_FIELD_TYPE[Number(f.type)] || "string",
					nullable: vals.length < sampleRecs.length || Number(f.type) !== 2,
					...vals.length > 0 ? { sample: String(vals[0]) } : {}
				};
			}),
			probedAt
		};
	},
	async sampleRows(cfg, tableId, n) {
		if (!Number.isFinite(n) || n <= 0) return [];
		const limit = Math.min(Math.trunc(n), 2e3);
		const resolved = cfg.params?.appToken ? null : await resolveLarkLink(String(cfg.params?.url || ""));
		const appToken = cfg.params?.appToken || resolved?.appToken || "";
		const out = [];
		let pageToken = "";
		while (out.length < limit) {
			const params = { page_size: Math.min(500, limit - out.length) };
			if (pageToken) params.page_token = pageToken;
			const d = await larkCall("GET", "/open-apis/bitable/v1/apps/" + encodeURIComponent(appToken) + "/tables/" + encodeURIComponent(tableId) + "/records", params);
			const list = Array.isArray(d?.items) ? d.items : [];
			for (const r of list) {
				const o = {};
				const f = r && r.fields || {};
				for (const [k, v] of Object.entries(f)) o[k] = normalizeLarkValue(v);
				out.push(o);
			}
			if (!d?.has_more || !d?.page_token || !list.length) break;
			pageToken = String(d.page_token);
		}
		return out.slice(0, limit);
	}
};
const isBlankCell = (v) => v === void 0 || v === null || typeof v === "string" && v.trim() === "";
/** 有效列索引：剔除「表头为空且采样数据全空」的尾部/夹缝空列（飞书 A1:Z 固定范围会带回 26 列占位） */
function effectiveColumnIndices(matrix) {
	if (!Array.isArray(matrix) || !matrix.length) return [];
	const header = matrix[0] || [];
	const body = matrix.slice(1, 21);
	const idxs = [];
	for (let i = 0; i < header.length; i++) {
		const hasHeader = !isBlankCell(header[i]);
		const hasData = body.some((r) => Array.isArray(r) && !isBlankCell(r[i]));
		if (hasHeader || hasData) idxs.push(i);
	}
	return idxs;
}
/** 二维数组（首行表头）→ ColumnSchema。 */
function matrixToSchema(matrix, probedAt = (/* @__PURE__ */ new Date()).toISOString()) {
	const idxs = effectiveColumnIndices(matrix);
	if (!idxs.length) return {
		columns: [],
		probedAt
	};
	const header = matrix[0] || [];
	const body = matrix.slice(1, 21);
	return {
		columns: idxs.map((i) => {
			const name = String(header[i] ?? "").trim() || "列" + (i + 1);
			const vals = body.map((r) => Array.isArray(r) ? r[i] : void 0).filter((v) => !isBlankCell(v));
			return {
				name,
				type: inferSimpleType(vals),
				nullable: vals.length < body.length,
				...vals.length > 0 ? { sample: String(vals[0]) } : {}
			};
		}),
		probedAt
	};
}
function matrixToRows(matrix, limit) {
	if (!Array.isArray(matrix) || matrix.length < 2) return [];
	const idxs = effectiveColumnIndices(matrix);
	const header = matrix[0] || [];
	const out = [];
	for (const r of matrix.slice(1)) {
		if (!Array.isArray(r)) continue;
		if (idxs.every((i) => isBlankCell(r[i]))) continue;
		const o = {};
		idxs.forEach((i) => {
			o[String(header[i] ?? "").trim() || "列" + (i + 1)] = r[i] ?? null;
		});
		out.push(o);
		if (out.length >= limit) break;
	}
	return out;
}
async function resolveSheetToken(cfg) {
	if (cfg.params?.spreadsheetToken) return cfg.params.spreadsheetToken;
	return (await resolveLarkLink(String(cfg.params?.url || ""))).spreadsheetToken || "";
}
async function larkSheetTabs(cfg) {
	const token = await resolveSheetToken(cfg);
	const d = await larkCall("GET", "/open-apis/sheets/v3/spreadsheets/" + encodeURIComponent(token) + "/sheets/query");
	return (Array.isArray(d?.sheets) ? d.sheets : []).filter((s) => !s.hidden).map((s) => ({
		sheet_id: String(s.sheet_id),
		title: String(s.title || s.sheet_id)
	}));
}
async function larkSheetMatrix(cfg, tableId, maxRows) {
	const token = await resolveSheetToken(cfg);
	const range = encodeURIComponent(tableId + "!A1:Z" + Math.max(2, Math.min(2e3, maxRows)));
	const d = await larkCall("GET", "/open-apis/sheets/v2/spreadsheets/" + encodeURIComponent(token) + "/values/" + range, { valueRenderOption: "ToString" });
	const vals = d?.valueRange?.values || d?.values || [];
	return Array.isArray(vals) ? vals : [];
}
const larkSheetAdapter = {
	kind: "lark-sheet",
	auth: "cli-login",
	prerequisites: [{
		name: "lark-cli",
		check: "lark-cli auth status",
		guide: "安装并配置 lark-cli（飞书用户授权或机器人文档权限）"
	}],
	async listTables(cfg) {
		return (await larkSheetTabs(cfg)).map((t) => ({
			sourceId: cfg.id,
			tableId: t.sheet_id,
			displayName: t.title,
			tags: []
		}));
	},
	async describeSchema(cfg, tableId) {
		return matrixToSchema(await larkSheetMatrix(cfg, tableId, 25));
	},
	async sampleRows(cfg, tableId, n) {
		if (!Number.isFinite(n) || n <= 0) return [];
		return matrixToRows(await larkSheetMatrix(cfg, tableId, Math.min(2e3, Math.trunc(n) + 1)), Math.trunc(n));
	}
};
function gwsSpreadsheetId(cfg) {
	if (cfg.params?.spreadsheetToken) return cfg.params.spreadsheetToken;
	const p = parseDataLink(String(cfg.params?.url || ""));
	if (p.platform !== "gws") throw new DataVoiceError("bad-url", "不是 Google Sheets 链接");
	return p.token;
}
const metaMemCache = /* @__PURE__ */ new Map();
/** 用「凭据设置」选中的 Google 凭据（OAuth refresh token 自动续期 / 服务账号 JWT / Access Token / API Key）调 Sheets v4 REST */
async function googleV4FetchJson(spreadsheetId, subPathAndQuery) {
	const tk = await getGoogleAccessToken(getCredentialsDataDir()).catch(() => ({
		modeLabel: "",
		accessToken: void 0,
		apiKey: void 0
	}));
	const accessToken = tk.accessToken;
	const apiKey = tk.apiKey;
	if (!accessToken && !apiKey) throw new DataVoiceError("gws-auth", "no-cred-token");
	const sep = subPathAndQuery.includes("?") ? "&" : "?";
	const url = "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(spreadsheetId) + subPathAndQuery + (apiKey ? sep + "key=" + encodeURIComponent(apiKey) : "");
	const label = apiKey ? "API Key" : tk.modeLabel || "OAuth";
	const headers = accessToken ? { Authorization: "Bearer " + accessToken } : {};
	const resp = await fetch(url, {
		headers,
		signal: AbortSignal.timeout(15e3)
	});
	const j = await resp.json().catch(() => ({}));
	if (!resp.ok) {
		const msg = String(j?.error?.message || resp.statusText || "").slice(0, 140);
		throw new DataVoiceError("gws-auth", "Google 凭据（" + label + "）读取被拒绝（HTTP " + resp.status + "）：" + msg);
	}
	return j;
}
async function googleV4MetaWithCred(cfg) {
	const id = gwsSpreadsheetId(cfg);
	const ck = "v4:" + id;
	const hit = metaMemCache.get(ck);
	if (hit && Date.now() - hit.at < 2e4) return hit.val;
	const j = await googleV4FetchJson(id, "?fields=properties.title,sheets.properties(sheetId,title,hidden,index)");
	const sheets = (Array.isArray(j.sheets) ? j.sheets : []).filter((s) => s && s.properties && !s.properties.hidden).sort((a, b) => Number(a.properties.index || 0) - Number(b.properties.index || 0)).map((s) => ({
		id: Number(s.properties.sheetId ?? 0),
		title: String(s.properties.title || "Sheet")
	}));
	const val = {
		title: String(j.properties?.title || "Google Sheets"),
		sheets
	};
	metaMemCache.set(ck, {
		at: Date.now(),
		val
	});
	return val;
}
async function googleV4ValuesWithCred(id, sheetTitle, maxRows) {
	const sq = String.fromCharCode(39);
	const safeTitle = String(sheetTitle || "Sheet1").split(sq).join("''");
	const j = await googleV4FetchJson(id, "/values/" + encodeURIComponent(sq + safeTitle + "'!A1:Z" + Math.max(2, Math.min(2e3, Math.trunc(maxRows)))) + "?valueRenderOption=FORMATTED_VALUE");
	return Array.isArray(j.values) ? j.values : [];
}
function gwsMetaCached(cfg) {
	const ck = "gws:" + gwsSpreadsheetId(cfg);
	const hit = metaMemCache.get(ck);
	if (hit && Date.now() - hit.at < 2e4) return Promise.resolve(hit.val);
	return gwsMeta(cfg).then((val) => {
		metaMemCache.set(ck, {
			at: Date.now(),
			val
		});
		return val;
	});
}
async function gwsMeta(cfg) {
	const cli = findCli("gws", "DATAVOICE_GWS_CLI");
	if (!cli) throw new DataVoiceError("gws-missing", "未找到 gws CLI（请安装 Google Workspace CLI）");
	const id = gwsSpreadsheetId(cfg);
	const r = await runCliJson(cli, [
		"sheets",
		"spreadsheets",
		"get",
		"--params",
		JSON.stringify({ spreadsheetId: id })
	], 8e3);
	if (r && r.error) {
		const msg = String(r.error.message || "gws 调用失败");
		if (r.error.code === 403 || r.error.code === 401) throw new DataVoiceError("gws-auth", "Google Sheets 授权范围不足（" + msg.slice(0, 80) + "）。请运行 gws auth login --scopes https://www.googleapis.com/auth/spreadsheets.readonly 重新授权；若表格已设为「知道链接可查看」，数说会尝试公开读取。");
		throw new DataVoiceError("gws-api", "Google Sheets 接口错误: " + msg.slice(0, 180));
	}
	const sheets = (Array.isArray(r?.sheets) ? r.sheets : []).map((s) => ({
		id: Number(s.properties?.sheetId ?? 0),
		title: String(s.properties?.title || "Sheet")
	}));
	return {
		title: String(r?.properties?.title || "Google Sheets"),
		sheets
	};
}
async function publicGvizMatrix(id, sheetTitle, maxRows = 200) {
	try {
		const url = "https://docs.google.com/spreadsheets/d/" + encodeURIComponent(id) + "/gviz/tq?tqx=out:json&headers=1" + (sheetTitle ? "&sheet=" + encodeURIComponent(sheetTitle) : "");
		const resp = await fetch(url, { signal: AbortSignal.timeout(1e4) });
		if (!resp.ok) return null;
		const m = (await resp.text()).match(/setResponse\(([\s\S]*)\);?\s*$/);
		if (!m) return null;
		const json = JSON.parse(m[1]);
		if (json?.status === "error" || !json?.table) return null;
		const out = [(json.table.cols || []).map((c) => String(c.label || c.id || ""))];
		for (const row of (json.table.rows || []).slice(0, maxRows)) {
			const cells = (row.c || []).map((c) => c == null || c.v == null ? "" : c.f !== void 0 && c.f !== null ? c.f : c.v);
			out.push(cells);
		}
		return out;
	} catch {
		return null;
	}
}
const gwsSheetAdapter = {
	kind: "gws-sheet",
	auth: "cli-login",
	prerequisites: [{
		name: "gws",
		check: "gws auth status",
		guide: "安装并授权 Google Workspace CLI（sheets 读取权限）"
	}],
	async listTables(cfg) {
		let lastErr = null;
		try {
			return (await googleV4MetaWithCred(cfg)).sheets.map((s) => ({
				sourceId: cfg.id,
				tableId: String(s.id),
				displayName: s.title,
				tags: []
			}));
		} catch (e) {
			lastErr = e;
		}
		try {
			const meta = await gwsMetaCached(cfg);
			if (meta.sheets.length) return meta.sheets.map((s) => ({
				sourceId: cfg.id,
				tableId: String(s.id),
				displayName: s.title,
				tags: []
			}));
		} catch (e) {
			lastErr = lastErr || e;
		}
		if (await publicGvizMatrix(gwsSpreadsheetId(cfg), void 0, 25)) return [{
			sourceId: cfg.id,
			tableId: "0",
			displayName: "工作表 1",
			tags: []
		}];
		throw new DataVoiceError("gws-auth", "该 Google 表格当前无法读取（未公开分享，且所选凭据无权限）。请在右上角「⚙ 凭据设置」点击「一键授权 Google Sheets」授权你的 Google 账号，或选择其他带表格权限的凭据。" + (lastErr instanceof DataVoiceError && lastErr.code === "gws-auth" && !lastErr.message.includes("no-cred-token") ? "（" + lastErr.message.slice(0, 110) + "）" : ""));
	},
	async describeSchema(cfg, tableId) {
		let tabTitle;
		try {
			const cm = await googleV4MetaWithCred(cfg);
			tabTitle = (cm.sheets.find((s) => String(s.id) === String(tableId)) || cm.sheets[0])?.title;
			if (tabTitle !== void 0) {
				const matrix = await googleV4ValuesWithCred(gwsSpreadsheetId(cfg), tabTitle, 25);
				if (matrix.length) return matrixToSchema(matrix);
			}
		} catch {}
		try {
			const meta = await gwsMetaCached(cfg);
			const tab = meta.sheets.find((s) => String(s.id) === String(tableId)) || meta.sheets[0];
			if (tab) {
				tabTitle = tabTitle || tab.title;
				const cli = findCli("gws", "DATAVOICE_GWS_CLI");
				if (cli) {
					const r = await runCliJson(cli, [
						"sheets",
						"+read",
						"--spreadsheet",
						gwsSpreadsheetId(cfg),
						"--range",
						tab.title + "!A1:Z25"
					]);
					const vals = r?.values || r?.data?.values || [];
					if (Array.isArray(vals) && vals.length) return matrixToSchema(vals);
				}
			}
		} catch {}
		const m = await publicGvizMatrix(gwsSpreadsheetId(cfg), tabTitle, 25);
		if (m) return matrixToSchema(m);
		return {
			columns: [],
			probedAt: (/* @__PURE__ */ new Date()).toISOString()
		};
	},
	async sampleRows(cfg, tableId, n) {
		if (!Number.isFinite(n) || n <= 0) return [];
		const limit = Math.min(2e3, Math.trunc(n));
		let tabTitle;
		try {
			const cm = await googleV4MetaWithCred(cfg);
			tabTitle = (cm.sheets.find((s) => String(s.id) === String(tableId)) || cm.sheets[0])?.title;
			if (tabTitle !== void 0) {
				const matrix = await googleV4ValuesWithCred(gwsSpreadsheetId(cfg), tabTitle, limit + 1);
				if (matrix.length) return matrixToRows(matrix, limit);
			}
		} catch {}
		try {
			const meta = await gwsMetaCached(cfg);
			const tab = meta.sheets.find((s) => String(s.id) === String(tableId)) || meta.sheets[0];
			if (tab) {
				tabTitle = tabTitle || tab.title;
				const cli = findCli("gws", "DATAVOICE_GWS_CLI");
				if (cli) {
					const r = await runCliJson(cli, [
						"sheets",
						"+read",
						"--spreadsheet",
						gwsSpreadsheetId(cfg),
						"--range",
						tab.title + "!A1:Z" + (limit + 1)
					]);
					const vals = r?.values || r?.data?.values || [];
					if (Array.isArray(vals) && vals.length) return matrixToRows(vals, limit);
				}
			}
		} catch {}
		const m = await publicGvizMatrix(gwsSpreadsheetId(cfg), tabTitle, limit);
		if (m) return matrixToRows(m, limit);
		return [];
	}
};
async function publicGsheetTitle(id) {
	try {
		const resp = await fetch("https://docs.google.com/spreadsheets/d/" + encodeURIComponent(id) + "/edit", {
			signal: AbortSignal.timeout(8e3),
			headers: { Range: "bytes=0-32767" }
		});
		if (!resp.ok) return null;
		let html = "";
		if (resp.body) {
			const reader = resp.body.getReader();
			const dec = new TextDecoder();
			for (let i = 0; i < 64; i++) {
				const { done, value } = await reader.read();
				if (done) break;
				html += dec.decode(value, { stream: true });
				if (html.includes("</title>")) break;
			}
			try {
				await reader.cancel();
			} catch {}
		} else html = await resp.text();
		const m = html.match(/<title>([^<]*)<\/title>/i);
		if (!m) return null;
		return m[1].replace(/\s*-\s*Google( Sheets| 表格)\s*$/i, "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, "\"").trim() || null;
	} catch {
		return null;
	}
}
async function resolveLinkInfo(rawUrl) {
	const url = String(rawUrl || "").trim();
	try {
		const p = parseDataLink(url);
		if (p.platform === "lark") {
			const r = await resolveLarkLink(url);
			const kindLabel = r.kind === "lark-base" ? "飞书多维表格" : "飞书电子表格";
			let tableCount;
			let previewTables;
			try {
				if (r.kind === "lark-base") {
					const t = await larkBaseTables({
						id: "preview",
						kind: r.kind,
						name: r.title,
						visibility: "personal",
						owner: "",
						params: { appToken: r.appToken || "" },
						createdAt: ""
					});
					tableCount = t.length;
					previewTables = t.slice(0, 6).map((x) => x.displayName);
				} else {
					const t = await larkSheetTabs({
						id: "preview",
						kind: r.kind,
						name: r.title,
						visibility: "personal",
						owner: "",
						params: { spreadsheetToken: r.spreadsheetToken || "" },
						createdAt: ""
					});
					tableCount = t.length;
					previewTables = t.slice(0, 6).map((x) => x.title);
				}
			} catch {}
			return {
				url,
				ok: true,
				kind: r.kind,
				title: r.title,
				typeLabel: kindLabel,
				tableCount,
				previewTables,
				appToken: r.appToken,
				spreadsheetToken: r.spreadsheetToken
			};
		}
		const cfgPreview = {
			id: "preview",
			kind: "gws-sheet",
			name: "",
			visibility: "personal",
			owner: "",
			params: { spreadsheetToken: p.token },
			createdAt: ""
		};
		let credErrMsg = "";
		const fromCred = googleV4MetaWithCred(cfgPreview).then((m) => {
			if (!m || !m.sheets.length) throw new Error("empty-cred");
			return {
				url,
				ok: true,
				kind: "gws-sheet",
				title: m.title,
				typeLabel: "Google 表格",
				tableCount: m.sheets.length,
				previewTables: m.sheets.slice(0, 6).map((s) => s.title),
				spreadsheetToken: p.token
			};
		}).catch((e) => {
			credErrMsg = e?.message || "";
			throw e;
		});
		const fromGws = gwsMetaCached(cfgPreview).then((m) => {
			if (!m || !m.sheets.length) throw new Error("empty-gws");
			return {
				url,
				ok: true,
				kind: "gws-sheet",
				title: m.title,
				typeLabel: "Google 表格",
				tableCount: m.sheets.length,
				previewTables: m.sheets.slice(0, 6).map((s) => s.title),
				spreadsheetToken: p.token
			};
		});
		const fromPublic = Promise.all([publicGvizMatrix(p.token, void 0, 25), publicGsheetTitle(p.token)]).then(([m, title]) => {
			if (!m) throw new Error("non-public");
			return {
				url,
				ok: true,
				kind: "gws-sheet",
				title: title || "Google 表格",
				typeLabel: "Google 表格（公开只读）",
				tableCount: 1,
				previewTables: ["工作表 1"],
				spreadsheetToken: p.token
			};
		});
		try {
			const hit = await Promise.any([
				fromCred,
				fromGws,
				fromPublic
			]);
			if (hit) return hit;
		} catch {}
		return {
			url,
			ok: false,
			kind: "gws-sheet",
			error: "该 Google 表格未公开分享，当前 Google 凭据也无权限读取。请点右上角「⚙ 凭据设置」→「一键授权 Google Sheets」用浏览器登录你的 Google 账号（凭据保存在插件隐藏目录）后，回来点「重新识别」。" + (credErrMsg && !credErrMsg.includes("no-cred-token") ? "（当前凭据返回：" + credErrMsg.slice(0, 90) + "）" : "")
		};
	} catch (e) {
		return {
			url,
			ok: false,
			error: e.message || String(e)
		};
	}
}
// src/adapters/bq.ts
const execFileP$4 = promisify(execFile);
function safeIdent(s, label) {
	const v = String(s || "").trim();
	if (!/^[A-Za-z0-9_]+$/.test(v)) throw new DataVoiceError("bad-table", label + " 标识符不合法: " + v.slice(0, 60));
	return v;
}
function parseBqTableId(tableId) {
	const parts = String(tableId || "").split(".");
	if (parts.length !== 2) throw new DataVoiceError("bad-table", "BigQuery 表 ID 应为 dataset.table 格式: " + String(tableId).slice(0, 80));
	return {
		ds: safeIdent(parts[0], "dataset"),
		tbl: safeIdent(parts[1], "table")
	};
}
async function resolveProjectId(cfg) {
	const p = String(cfg.params?.projectId || cfg.params?.project || "").trim();
	if (p) return safeIdentProject(p);
	const dp = await defaultProjectId();
	if (dp) return dp;
	throw new DataVoiceError("bad-params", "请填写或选择 BigQuery 项目 ID（projectId）");
}
function safeIdentProject(p) {
	if (!/^[A-Za-z0-9:-]+$/.test(p)) throw new DataVoiceError("bad-params", "项目 ID 格式不正确: " + String(p).slice(0, 60));
	return p;
}
function findBqCli() {
	const cands = [];
	if (process.env.DATAVOICE_BQ_CLI) cands.push(process.env.DATAVOICE_BQ_CLI);
	for (const d of String(process.env.PATH || "").split(path.delimiter).filter(Boolean)) cands.push(path.join(d, "bq"));
	cands.push("/usr/local/bin/bq", path.join(homedir(), ".local/bin/bq"), "/opt/homebrew/bin/bq", path.join(homedir(), "google-cloud-sdk/bin/bq"));
	for (const c of cands) try {
		accessSync(c, constants.X_OK);
		return c;
	} catch {}
	return null;
}
let gcloudProjectCache = null;
async function gcloudDefaultProject() {
	if (gcloudProjectCache && Date.now() - gcloudProjectCache.at < 6e4) return gcloudProjectCache.val;
	try {
		const { stdout } = await execFileP$4(findGcloudBin() || "gcloud", [
			"config",
			"get-value",
			"project"
		], { timeout: 8e3 });
		const v = String(stdout || "").trim();
		if (v && v !== "(unset)") {
			gcloudProjectCache = {
				at: Date.now(),
				val: v
			};
			return v;
		}
	} catch {}
	return "";
}
async function defaultProjectId() {
	const env = readShellEnv();
	const fromEnv = String(env.vars.GOOGLE_CLOUD_PROJECT || env.vars.GCLOUD_PROJECT || "").trim();
	if (fromEnv) return fromEnv;
	return gcloudDefaultProject();
}
async function fetchCandByOption(optionId, labelHint) {
	try {
		const tk = await getGoogleAccessToken(getCredentialsDataDir(), optionId, { purpose: "bigquery" });
		if (!tk || !tk.accessToken) return null;
		const sc = tokenScopeText(tk.scope) || (optionId === "gcloud-adc:default" ? "https://www.googleapis.com/auth/cloud-platform" : "");
		if (sc && !scopeHasBq(sc)) return {
			accessToken: tk.accessToken,
			sourceLabel: labelHint || optionId,
			scope: sc
		};
		return {
			accessToken: tk.accessToken,
			sourceLabel: labelHint || optionId,
			scope: sc
		};
	} catch {
		return null;
	}
}
async function getBqTokenCandidates(googleOptionId) {
	const out = [];
	const dataDir = getCredentialsDataDir();
	const specified = String(googleOptionId || "").trim();
	if (specified) {
		const c = await fetchCandByOption(specified, specified === "gcloud-adc:default" ? "gcloud 登录态" : "Google OAuth 凭据");
		return c ? [c] : [];
	}
	const pushUniq = (c) => {
		if (c && c.accessToken && !out.some((x) => x.accessToken === c.accessToken)) out.push(c);
	};
	try {
		const st = await loadAuthSettings(dataDir);
		if (st.bqGoogleOptionId) pushUniq(await fetchCandByOption(st.bqGoogleOptionId));
	} catch {}
	const [tk, ad] = await Promise.all([getGoogleAccessToken(dataDir, void 0, { purpose: "bigquery" }).catch(() => null), getGoogleAccessToken(dataDir, "gcloud-adc:default", { purpose: "bigquery" }).catch(() => null)]);
	const sc2 = tokenScopeText(ad && ad.scope) || "https://www.googleapis.com/auth/cloud-platform";
	if (ad && ad.accessToken && scopeHasBq(sc2)) pushUniq({
		accessToken: ad.accessToken,
		sourceLabel: "gcloud 登录态（免重复认证）",
		scope: sc2
	});
	const sc1 = tokenScopeText(tk && tk.scope);
	if (tk && tk.accessToken && (!sc1 || scopeHasBq(sc1))) pushUniq({
		accessToken: tk.accessToken,
		sourceLabel: "Google 授权凭据",
		scope: sc1
	});
	return out;
}
let lastGoodCandIdx = 0;
async function bqRestRequest(method, pathAndQuery, body, googleOptionId) {
	const specified = String(googleOptionId || "").trim();
	const cands = await getBqTokenCandidates(specified || void 0);
	let lastErr = null;
	const order = !specified && cands.length > 1 && lastGoodCandIdx === 1 ? [1, 0] : cands.map((_, i) => i);
	for (const idx of order) {
		const c = cands[idx];
		if (!c) continue;
		try {
			const r = await curlJson(method, "https://bigquery.googleapis.com/bigquery/v2" + pathAndQuery, {
				headers: { Authorization: "Bearer " + c.accessToken },
				...body !== void 0 ? { body } : {},
				timeoutSec: 20
			});
			if (r.status >= 200 && r.status < 300) {
				if (!specified) lastGoodCandIdx = idx === 1 ? 1 : 0;
				return r.data;
			}
			const rawMsg = r.data && r.data.error && (r.data.error.message || r.data.error);
			const msg = String(typeof rawMsg === "object" ? JSON.stringify(rawMsg) : rawMsg || "").slice(0, 180);
			lastErr = new DataVoiceError(r.status === 401 || r.status === 403 ? "bq-auth" : "bq-api", "BigQuery 接口返回 HTTP " + r.status + (msg ? ": " + msg : ""));
			if (r.status !== 401 && r.status !== 403) throw lastErr;
		} catch (e) {
			lastErr = e;
			if (!(e instanceof DataVoiceError && e.code === "http-transport")) throw e;
		}
	}
	if (lastErr) {
		if (lastErr instanceof DataVoiceError && lastErr.code === "bq-auth") throw new DataVoiceError("bq-auth", specified ? "当前所选 BQ 账号暂无该资源权限或缺少 BigQuery scope：" + lastErr.message : "当前 Google 凭据暂无 BigQuery 权限（" + lastErr.message + "），可切换账号或点「一键授权 BigQuery」");
		throw lastErr;
	}
	throw new DataVoiceError("bq-auth", "BigQuery 暂无可用访问令牌（可新增/切换 Google 账号或先执行 gcloud 登录）");
}
async function listBqDatasets(projectId, googleOptionId) {
	const p = safeIdentProject(String(projectId || "").trim());
	if (!p) return [];
	const res = await bqRestRequest("GET", "/projects/" + encodeURIComponent(p) + "/datasets?maxResults=200", void 0, googleOptionId);
	return (Array.isArray(res.datasets) ? res.datasets : []).map((d) => String(d.datasetReference && d.datasetReference.datasetId || "")).filter(Boolean);
}
let bqProjectsCache = {
	at: 0,
	list: []
};
async function inspectBqAccess() {
	const dp = await defaultProjectId();
	const dataDir = getCredentialsDataDir();
	const settings = await loadAuthSettings(dataDir).catch(() => ({}));
	const activeOptionId = String(settings.bqGoogleOptionId || settings.bqActiveOptionId || "gcloud-adc:default");
	let accountEmail = "";
	try {
		const { stdout } = await execFileP$4(findGcloudBin() || "gcloud", [
			"config",
			"get-value",
			"account"
		], { timeout: 6e3 });
		const v = String(stdout || "").trim();
		if (v && v !== "(unset)") accountEmail = v;
	} catch {}
	const localG = await readLocalGcloudCredential().catch(() => null);
	const accounts = [];
	if (!!(accountEmail || localG || await getGoogleAccessToken(dataDir, "gcloud-adc:default", { purpose: "bigquery" }).then((t) => !!t.accessToken).catch(() => false))) {
		const kindLabel = localG && localG.kind === "service_account" ? "服务账号 · 免浏览器直连" : "gcloud 登录态";
		const em = (localG && localG.kind === "service_account" ? localG.clientEmail : "") || accountEmail || "gcloud 登录态";
		accounts.push({
			id: "gcloud-adc:default",
			kind: "gcloud",
			label: em + "（" + kindLabel + "）",
			email: em,
			bqReady: false
		});
	}
	try {
		const gdir = path.join(getHiddenCredDir(), "google");
		for (const f of (await (await import("node:fs/promises")).readdir(gdir)).filter((x) => x.endsWith(".json"))) try {
			const rec = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(gdir, f), "utf8"));
			const isSa = rec.kind === "service_account" || rec.client_email && rec.private_key;
			if (!rec.refresh_token && !isSa) continue;
			const id = String(rec.id || f.replace(".json", ""));
			const em = String(rec.email || rec.client_email || "").trim();
			const sc = Array.isArray(rec.scopes) ? rec.scopes.join(" ") : String(rec.scopes || "");
			accounts.push({
				id,
				kind: isSa ? "service_account" : "oauth",
				label: (em || (isSa ? "服务账号" : "Google OAuth 账号")) + (isSa ? "（服务账号密钥）" : "（OAuth 授权）"),
				email: em,
				bqReady: scopeHasBq(sc)
			});
		} catch {}
	} catch {}
	const activeAcc = accounts.find((a) => a.id === activeOptionId) || accounts[0];
	const effectiveOptId = activeAcc ? activeAcc.id : "gcloud-adc:default";
	let readyNow = false;
	let authModeLabel = activeAcc ? activeAcc.label + " · 待验证" : "需配置 BigQuery 访问凭据";
	let projects = Date.now() - bqProjectsCache.at < 15e3 ? bqProjectsCache.list.slice() : [];
	const cand = await fetchCandByOption(effectiveOptId, activeAcc ? activeAcc.label : "BQ 账号");
	if (cand && cand.accessToken) {
		try {
			const r = await curlJson("GET", "https://bigquery.googleapis.com/bigquery/v2/projects?maxResults=100", {
				headers: { Authorization: "Bearer " + cand.accessToken },
				timeoutSec: 10
			});
			if (r.status >= 200 && r.status < 300 && r.data && Array.isArray(r.data.projects)) {
				projects = r.data.projects.map((p) => ({
					projectId: String(p.projectReference && p.projectReference.projectId || p.id || ""),
					name: String(p.friendlyName || p.name || "")
				})).filter((x) => x.projectId);
				bqProjectsCache = {
					at: Date.now(),
					list: projects
				};
				readyNow = true;
				authModeLabel = (activeAcc ? activeAcc.label : "当前 BQ 账号") + " · 直接可用";
			}
		} catch {}
		if (!readyNow && scopeHasBq(cand.scope || "")) {
			readyNow = true;
			authModeLabel = (activeAcc ? activeAcc.label : "当前 BQ 账号") + " · BigQuery 权限就绪";
		}
	}
	if (dp && !projects.some((x) => x.projectId === dp)) projects.unshift({
		projectId: dp,
		name: "默认项目"
	});
	const outAccounts = accounts.map((a) => a.id === effectiveOptId ? {
		...a,
		bqReady: readyNow
	} : a);
	return {
		readyNow,
		authModeLabel: authModeLabel || "需授权 BigQuery",
		accountEmail,
		activeOptionId: effectiveOptId,
		defaultProject: dp,
		projects,
		accounts: outAccounts
	};
}
function clearBqCache() {
	lastGoodCandIdx = 0;
	bqProjectsCache = {
		at: 0,
		list: []
	};
}
function unwrapCell(v) {
	if (v === null || v === void 0) return null;
	if (typeof v === "object") {
		const o = v;
		if (Array.isArray(o.f)) return JSON.stringify(o.f.map((x) => x && typeof x === "object" && "v" in x ? unwrapCell(x.v) : x));
		return JSON.stringify(v);
	}
	return v;
}
const tableMetaCache = /* @__PURE__ */ new Map();
const dataSampleCache = /* @__PURE__ */ new Map();
async function getTableMetaCached(p, ds, tbl, optId) {
	const ck = p + ":" + ds + "." + tbl + ":" + (optId || "auto");
	const hit = tableMetaCache.get(ck);
	if (hit && Date.now() - hit.at < 6e4) return hit.info;
	const info = await bqRestRequest("GET", "/projects/" + encodeURIComponent(p) + "/datasets/" + ds + "/tables/" + tbl, void 0, optId);
	tableMetaCache.set(ck, {
		at: Date.now(),
		info
	});
	return info;
}
async function restSample(cfg, ds, tbl, limit) {
	const p = await resolveProjectId(cfg);
	const optId = cfg.params && (cfg.params.googleOptionId || cfg.params.bqOptionId) ? String(cfg.params.googleOptionId || cfg.params.bqOptionId) : void 0;
	const ck = p + ":" + ds + "." + tbl + ":" + limit + ":" + (optId || "auto");
	const hit = dataSampleCache.get(ck);
	if (hit && Date.now() - hit.at < 1e4) return {
		rows: hit.rows,
		fields: hit.fields
	};
	const info = await getTableMetaCached(p, ds, tbl, optId);
	const fields = (info.schema && Array.isArray(info.schema.fields) ? info.schema.fields : []).map((f) => ({
		name: String(f.name),
		type: String(f.type || "STRING"),
		mode: f.mode
	}));
	const d = await bqRestRequest("GET", "/projects/" + encodeURIComponent(p) + "/datasets/" + ds + "/tables/" + tbl + "/data?maxResults=" + limit, void 0, optId);
	const rows = (Array.isArray(d.rows) ? d.rows : []).map((r) => {
		const o = {};
		fields.forEach((f) => {
			const idx = fields.indexOf(f);
			o[f.name] = r && Array.isArray(r.f) && r.f[idx] ? unwrapCell(r.f[idx].v) : null;
		});
		return o;
	});
	dataSampleCache.set(ck, {
		at: Date.now(),
		rows,
		fields
	});
	return {
		rows,
		fields
	};
}
async function describeOnlySchema(cfg, ds, tbl) {
	const info = await getTableMetaCached(await resolveProjectId(cfg), ds, tbl, cfg.params && (cfg.params.googleOptionId || cfg.params.bqOptionId) ? String(cfg.params.googleOptionId || cfg.params.bqOptionId) : void 0);
	return (info.schema && Array.isArray(info.schema.fields) ? info.schema.fields : []).map((f) => ({
		name: String(f.name),
		type: String(f.type || "STRING"),
		mode: f.mode
	}));
}
async function cliSample(cfg, ds, tbl, limit) {
	const cli = findBqCli();
	if (!cli) throw new DataVoiceError("bq-missing", "未找到 bq CLI，且当前 Google 凭据无 BigQuery 权限——请点「一键授权 BigQuery」");
	const p = await resolveProjectId(cfg);
	const n = Math.max(1, Math.min(500, limit));
	const sql = "SELECT * FROM `" + p + "." + ds + "." + tbl + "` LIMIT " + n;
	const r = await execFileP$4(cli, [
		"query",
		"--project_id=" + p,
		"--nouse_legacy_sql",
		"--format=json",
		"--max_rows=" + n,
		"--maximum_bytes_billed=10737418240",
		sql
	], {
		timeout: 6e4,
		maxBuffer: 33554432
	});
	const arr = JSON.parse(r.stdout || "[]");
	return Array.isArray(arr) ? arr : [];
}
function coerceBqNumeric(v, fieldType) {
	if (v === null || v === void 0) return null;
	if (fieldType === "BOOLEAN" && typeof v === "string") return v === "true";
	if ((fieldType === "INT64" || fieldType === "INTEGER" || fieldType === "FLOAT64" || fieldType === "FLOAT" || fieldType === "NUMERIC" || fieldType === "BIGNUMERIC") && typeof v === "string") {
		if (fieldType.startsWith("INT") || fieldType.startsWith("NUMERIC")) {
			const n = Number(v);
			if (Number.isFinite(n) && Math.abs(n) < 9e15) return n;
		} else {
			const n = Number(v);
			if (Number.isFinite(n)) return n;
		}
	}
	return v;
}
/**
* BigQuery 原生只读 SQL 下推（全量精确执行，绝不只抽 500 行进内存库）：
* 优先走 BigQuery REST POST /queries（useLegacySql=false + maximumBytesBilled 费用护栏 + 只读校验），
* 失败时回退 bq CLI 的 execFile 参数数组调用（不经 shell，反引号标识符绝不会被 bash 命令替换吃掉）。
*/
async function runBqReadOnlyQuery(cfg, sql, limit) {
	const clean = assertReadOnlySql(sql, "bq");
	const maxRows = Math.max(1, Math.min(2e3, Math.trunc(limit) || 50));
	const wrapped = wrapSqlWithLimit(clean, maxRows, "bq");
	const p = await resolveProjectId(cfg);
	const optId = cfg.params && (cfg.params.googleOptionId || cfg.params.bqOptionId) ? String(cfg.params.googleOptionId || cfg.params.bqOptionId) : void 0;
	try {
		let d = await bqRestRequest("POST", "/projects/" + encodeURIComponent(p) + "/queries", {
			query: wrapped,
			useLegacySql: false,
			maxResults: maxRows,
			timeoutMs: 2e4,
			maximumBytesBilled: "10737418240"
		}, optId);
		if (d && d.jobComplete === false && d.jobReference && d.jobReference.jobId) {
			const jid = String(d.jobReference.jobId);
			for (let i = 0; i < 18 && d && d.jobComplete === false; i++) {
				await new Promise((r) => setTimeout(r, 2e3));
				d = await bqRestRequest("GET", "/projects/" + encodeURIComponent(p) + "/queries/" + encodeURIComponent(jid) + "?maxResults=" + maxRows, void 0, optId);
			}
			if (d && d.jobComplete === false) throw new DataVoiceError("bq-timeout", "BigQuery 查询超过 40 秒仍未完成（已提交任务不会重复重跑），请缩小过滤范围或改用预聚合表后重试");
		}
		if (d && d.jobComplete !== false) {
			const fields = (d.schema && Array.isArray(d.schema.fields) ? d.schema.fields : []).map((f) => ({
				name: String(f.name),
				type: String(f.type || "STRING")
			}));
			return (Array.isArray(d.rows) ? d.rows : []).slice(0, maxRows).map((r) => {
				const o = {};
				fields.forEach((f, idx) => {
					o[f.name] = coerceBqNumeric(r && Array.isArray(r.f) && r.f[idx] ? unwrapCell(r.f[idx].v) : null, f.type);
				});
				return o;
			});
		}
	} catch (restErr) {
		const e = restErr;
		const msg = String(e && e.message || "");
		if (!(e && (e.code === "http-transport" || msg.includes("暂无可用访问令牌")))) throw restErr;
	}
	const cli = findBqCli();
	if (!cli) throw new DataVoiceError("bq-query", "BigQuery SQL 查询失败：REST 接口不可用且本机未找到 bq CLI");
	try {
		const r = await execFileP$4(cli, [
			"query",
			"--project_id=" + p,
			"--nouse_legacy_sql",
			"--format=json",
			"--max_rows=" + maxRows,
			"--maximum_bytes_billed=10737418240",
			wrapped
		], {
			timeout: 9e4,
			maxBuffer: 67108864
		});
		const arr = JSON.parse(String(r.stdout || "[]").trim() || "[]");
		if (!Array.isArray(arr)) return [];
		return arr.slice(0, maxRows).map((row) => {
			const o = {};
			for (const [k, v] of Object.entries(row || {})) if (typeof v === "string" && /^-?(0|[1-9]\d{0,14})$/.test(v)) o[k] = Number(v);
			else if (typeof v === "string" && /^-?(0|[1-9]\d{0,14})\.\d+$/.test(v)) o[k] = Number(v);
			else o[k] = v === void 0 ? null : v;
			return o;
		});
	} catch (e) {
		throw new DataVoiceError("bq-query", "BigQuery SQL 执行失败：" + String(e && (e.stderr || e.message) || e).replace(/\s+/g, " ").trim().slice(0, 260));
	}
}
const bqAdapter = {
	kind: "bq",
	auth: "cli-login",
	prerequisites: [],
	async listTables(cfg) {
		const p = await resolveProjectId(cfg);
		const optId = cfg.params && (cfg.params.googleOptionId || cfg.params.bqOptionId) ? String(cfg.params.googleOptionId || cfg.params.bqOptionId) : void 0;
		const dsFilter = cfg.params && cfg.params.dataset ? safeIdent(cfg.params.dataset, "dataset") : "";
		const rawTables = cfg.params && cfg.params.tables ? String(cfg.params.tables).trim() : "";
		if (rawTables) {
			let list = [];
			try {
				const j = JSON.parse(rawTables);
				if (Array.isArray(j)) list = j.map(String);
			} catch {
				list = rawTables.split(",").map((s) => s.trim()).filter(Boolean);
			}
			const out = [];
			for (const item of list) {
				const s = String(item || "").trim();
				if (!s) continue;
				const tid = s.includes(".") ? safeIdent(s.split(".")[0], "dataset") + "." + safeIdent(s.split(".")[1], "table") : dsFilter ? dsFilter + "." + safeIdent(s, "table") : safeIdent(s, "table");
				const dsName = tid.includes(".") ? tid.split(".")[0] : "";
				out.push({
					sourceId: cfg.id,
					tableId: tid,
					displayName: tid,
					tags: dsName && !dsFilter ? [dsName] : []
				});
			}
			return out;
		}
		if (dsFilter) try {
			const tr = await bqRestRequest("GET", "/projects/" + encodeURIComponent(p) + "/datasets/" + dsFilter + "/tables?maxResults=1000", void 0, optId);
			const out = [];
			for (const t of Array.isArray(tr.tables) ? tr.tables : []) {
				const type = String(t.type || "TABLE");
				if (type !== "TABLE" && type !== "VIEW" && type !== "MATERIALIZED_VIEW") continue;
				const tid = safeIdent(t.tableReference.tableId, "table");
				out.push({
					sourceId: cfg.id,
					tableId: dsFilter + "." + tid,
					displayName: dsFilter + "." + tid,
					tags: []
				});
			}
			return out;
		} catch (e) {
			if (optId) throw e;
		}
		try {
			const dsResp = await bqRestRequest("GET", "/projects/" + encodeURIComponent(p) + "/datasets?maxResults=200", void 0, optId);
			const targets = (Array.isArray(dsResp.datasets) ? dsResp.datasets : []).map((d) => safeIdent(d.datasetReference.datasetId, "dataset")).slice(0, 40);
			const out = [];
			let cursor = 0;
			const worker = async () => {
				while (cursor < targets.length && out.length < 300) {
					const ds = targets[cursor++];
					try {
						const tr = await bqRestRequest("GET", "/projects/" + encodeURIComponent(p) + "/datasets/" + ds + "/tables?maxResults=1000", void 0, optId);
						for (const t of Array.isArray(tr.tables) ? tr.tables : []) {
							const type = String(t.type || "TABLE");
							if (type !== "TABLE" && type !== "VIEW" && type !== "MATERIALIZED_VIEW") continue;
							const tid = safeIdent(t.tableReference.tableId, "table");
							out.push({
								sourceId: cfg.id,
								tableId: ds + "." + tid,
								displayName: ds + "." + tid,
								tags: [ds]
							});
						}
					} catch {}
				}
			};
			await Promise.all([
				worker(),
				worker(),
				worker(),
				worker(),
				worker(),
				worker()
			]);
			if (out.length || !optId) {
				if (out.length) return out;
			}
		} catch (e) {
			if (optId) throw e;
		}
		const cli = findBqCli();
		if (!cli) throw new DataVoiceError("bq-auth", "BigQuery 暂无可用读取权限。请在上方切换/新增 BQ 账号，或点「一键授权 BigQuery」。");
		const dsOut = await execFileP$4(cli, [
			"ls",
			"--project_id=" + p,
			"--format=json",
			"--max_results=40"
		], {
			timeout: 6e4,
			maxBuffer: 16777216
		});
		const dsList = JSON.parse(dsOut.stdout || "[]");
		const out = [];
		for (const d of Array.isArray(dsList) ? dsList.slice(0, 20) : []) {
			const ds = safeIdent(d.datasetReference && d.datasetReference.datasetId, "dataset");
			try {
				const tOut = await execFileP$4(cli, [
					"ls",
					"--project_id=" + p,
					"--format=json",
					"--max_results=200",
					ds
				], {
					timeout: 6e4,
					maxBuffer: 16777216
				});
				const tList = JSON.parse(tOut.stdout || "[]");
				for (const t of Array.isArray(tList) ? tList : []) {
					const tid = safeIdent(t.tableReference && t.tableReference.tableId, "table");
					out.push({
						sourceId: cfg.id,
						tableId: ds + "." + tid,
						displayName: ds + "." + tid,
						tags: [ds]
					});
				}
			} catch {}
			if (out.length >= 300) break;
		}
		return out;
	},
	async describeSchema(cfg, tableId) {
		const { ds, tbl } = parseBqTableId(tableId);
		const probedAt = (/* @__PURE__ */ new Date()).toISOString();
		try {
			const fields = await describeOnlySchema(cfg, ds, tbl);
			const rows = [];
			return {
				columns: fields.map((f) => {
					const vals = rows.map((r) => r[f.name]).filter((v) => v !== null && v !== void 0 && v !== "");
					return {
						name: f.name,
						type: mapColumnType(f.type),
						nullable: f.mode !== "REQUIRED" || vals.length < rows.length,
						...vals.length ? { sample: String(vals[0]).slice(0, 80) } : {}
					};
				}),
				probedAt
			};
		} catch {}
		const cli = findBqCli();
		if (!cli) return {
			columns: [],
			probedAt
		};
		const p = await resolveProjectId(cfg);
		const { stdout } = await execFileP$4(cli, [
			"show",
			"--format=json",
			p + ":" + ds + "." + tbl
		], {
			timeout: 6e4,
			maxBuffer: 16777216
		});
		const info = JSON.parse(stdout || "{}");
		const rows = await cliSample(cfg, ds, tbl, 5).catch(() => []);
		return {
			columns: (info.schema && Array.isArray(info.schema.fields) ? info.schema.fields : []).map((f) => {
				const vals = rows.map((r) => r[f.name]).filter((v) => v !== null && v !== void 0 && v !== "");
				return {
					name: f.name,
					type: mapColumnType(f.type),
					nullable: f.mode !== "REQUIRED" || vals.length < rows.length,
					...vals.length ? { sample: String(vals[0]).slice(0, 80) } : {}
				};
			}),
			probedAt
		};
	},
	async sampleRows(cfg, tableId, n) {
		if (!Number.isFinite(n) || n <= 0) return [];
		const { ds, tbl } = parseBqTableId(tableId);
		const limit = Math.min(500, Math.trunc(n));
		try {
			const { rows } = await restSample(cfg, ds, tbl, limit);
			if (rows.length) return rows;
		} catch {}
		return cliSample(cfg, ds, tbl, limit);
	}
};
// src/adapters/mysql.ts
const require = createRequire(import.meta.url);
const MAX_ROWS$1 = 2e3;
const SYSTEM_DBS = [
	"information_schema",
	"mysql",
	"performance_schema",
	"sys"
];
function mysqlConnOf(cfg) {
	const p = cfg.params || {};
	const host = String(p.host || "127.0.0.1").trim();
	const port = Number(String(p.port || "3306").trim());
	if (!Number.isFinite(port) || port <= 0 || port > 65535) throw new DataVoiceError("bad-params", "MySQL 端口不合法: " + String(p.port));
	return {
		host,
		port,
		user: String(p.user || "root").trim() || "root",
		password: String(p.password || ""),
		database: String(p.database || "").trim() || void 0,
		connectTimeout: 8e3
	};
}
function loadMysql2() {
	try {
		return require("mysql2/promise");
	} catch {}
	return loadOptionalSync("mysql2");
}
function qPart(name, label) {
	const s = String(name || "");
	if (!s || s.length > 120 || s === "." || s === ".." || /[\u0000-\u001f;]/.test(s)) throw new DataVoiceError("bad-table", label + " 不合法: " + JSON.stringify(s));
	return "`" + s.split("`").join("``") + "`";
}
function mysqlTableIdent(tableId, defaultDb) {
	const raw = String(tableId || "").trim();
	if (!raw) throw new DataVoiceError("bad-table", "空表名");
	let db = defaultDb || "";
	let tbl = raw;
	if (raw.includes(".")) {
		const parts = raw.split(".");
		if (parts.length !== 2 || !parts[0] || !parts[1]) throw new DataVoiceError("bad-table", "tableId 应为 table 或 db.table 格式: " + raw);
		db = parts[0];
		tbl = parts[1];
	}
	if (!db) db = "";
	return {
		db,
		tbl,
		sql: (db ? qPart(db, "库名") + "." : "") + qPart(tbl, "表名")
	};
}
async function withMysqlConn(cfg, fn, timeoutMs = 18e3) {
	const mysql = loadMysql2();
	const cc = mysqlConnOf(cfg);
	const conn = await mysql.createConnection({
		host: cc.host,
		port: cc.port,
		user: cc.user,
		password: cc.password,
		database: cc.database,
		connectTimeout: cc.connectTimeout,
		charset: "utf8mb4",
		dateStrings: true,
		supportBigNumbers: true,
		bigNumberStrings: true,
		decimalNumbers: false,
		multipleStatements: false
	});
	const timer = setTimeout(() => {
		try {
			conn.destroy();
		} catch {}
	}, timeoutMs);
	try {
		try {
			await conn.query("SET SESSION TRANSACTION READ ONLY");
		} catch {}
		return await fn(conn);
	} catch (e) {
		const ex = e;
		const msg = ex?.sqlMessage || ex?.message || String(e);
		if (ex?.code === "ECONNREFUSED" || ex?.code === "ETIMEDOUT" || ex?.code === "ENOTFOUND" || String(ex?.code || "").startsWith("PROTOCOL")) throw new DataVoiceError("bad-path", "MySQL 服务器连接失败（" + cc.host + ":" + cc.port + "）：" + msg.slice(0, 120));
		if (ex?.code === "ER_ACCESS_DENIED_ERROR" || ex?.code === "ER_ACCESS_DENIED_NO_PASSWORD_ERROR" || ex?.code === "ER_DBACCESS_DENIED_ERROR") throw new DataVoiceError("bad-params", "MySQL 用户名/密码认证失败（用户 " + cc.user + "@" + cc.host + "）：" + msg.slice(0, 100));
		throw new DataVoiceError("bad-params", "MySQL 查询失败：" + msg.slice(0, 160));
	} finally {
		clearTimeout(timer);
		try {
			await conn.end();
		} catch {
			try {
				conn.destroy();
			} catch {}
		}
	}
}
const mysqlAdapter = {
	kind: "mysql",
	auth: "connection-params",
	prerequisites: [],
	async listTables(cfg) {
		const db = cfg.params && cfg.params.database ? String(cfg.params.database).trim() : "";
		return withMysqlConn(cfg, async (conn) => {
			const sql = db ? "SELECT table_schema, table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema = ? ORDER BY table_name LIMIT 500" : "SELECT table_schema, table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('information_schema','mysql','performance_schema','sys') ORDER BY table_schema, table_name LIMIT 500";
			const [rows] = await conn.query(sql, db ? [db] : []);
			return (Array.isArray(rows) ? rows : []).filter((r) => !SYSTEM_DBS.includes(String(r.TABLE_SCHEMA || r.table_schema || ""))).map((r) => {
				const sch = String(r.TABLE_SCHEMA || r.table_schema || "");
				const tn = String(r.TABLE_NAME || r.table_name || "");
				const tid = db ? tn : sch + "." + tn;
				return {
					sourceId: cfg.id,
					tableId: tid,
					displayName: tid,
					tags: db ? [] : [sch]
				};
			});
		});
	},
	async describeSchema(cfg, tableId) {
		const probedAt = (/* @__PURE__ */ new Date()).toISOString();
		const ident = mysqlTableIdent(tableId, cfg.params && cfg.params.database ? String(cfg.params.database) : "");
		if (!ident.db) throw new DataVoiceError("bad-table", "查询表需指定 database 参数");
		return withMysqlConn(cfg, async (conn) => {
			const [colsRaw] = await conn.query("SELECT column_name, data_type, column_type, is_nullable FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position", [ident.db, ident.tbl]);
			const cols = Array.isArray(colsRaw) ? colsRaw : [];
			let sampleRows = [];
			try {
				const [sr] = await conn.query("SELECT * FROM " + ident.sql + " LIMIT 5");
				sampleRows = Array.isArray(sr) ? sr : [];
			} catch {
				sampleRows = [];
			}
			return {
				columns: cols.map((c) => {
					const name = String(c.COLUMN_NAME || c.column_name || "");
					const sample = sampleRows.map((r) => r[name]).find((v) => v !== null && v !== void 0);
					return {
						name,
						type: mapColumnType(String(c.DATA_TYPE || c.data_type || ""), String(c.COLUMN_TYPE || c.column_type || "")),
						nullable: String(c.IS_NULLABLE || c.is_nullable || "YES") === "YES",
						...sample !== void 0 ? { sample: String(sample).slice(0, 80) } : {}
					};
				}),
				probedAt
			};
		});
	},
	async sampleRows(cfg, tableId, n) {
		if (!Number.isFinite(n) || n <= 0) return [];
		const limit = Math.min(Math.trunc(n), MAX_ROWS$1);
		const ident = mysqlTableIdent(tableId, cfg.params && cfg.params.database ? String(cfg.params.database) : "");
		if (!ident.db) throw new DataVoiceError("bad-table", "查询表需指定 database 参数");
		return withMysqlConn(cfg, async (conn) => {
			const [rows] = await conn.query("SELECT * FROM " + ident.sql + " LIMIT " + limit);
			return Array.isArray(rows) ? rows.map((r) => {
				const o = {};
				for (const [k, v] of Object.entries(r)) o[k] = v instanceof Date ? v.toISOString().slice(0, 19).replace("T", " ") : v;
				return o;
			}) : [];
		});
	}
};
/** 原生下推只读 SQL（会话强制 READ ONLY，结果转 lossless JSON）。 */
async function runMysqlReadOnlyQuery(cfg, sql, maxRows = 500) {
	const clean = String(sql || "").trim().replace(/;+$/, "");
	return withMysqlConn(cfg, async (conn) => {
		const [rows] = await conn.query(clean);
		return (Array.isArray(rows) ? rows.slice(0, maxRows) : []).map((r) => {
			const o = {};
			for (const [k, v] of Object.entries(r)) o[k] = v instanceof Date ? v.toISOString().slice(0, 19).replace("T", " ") : v === void 0 || typeof v === "bigint" ? v === void 0 ? null : Number(v) : v;
			return o;
		});
	});
}
// src/adapters/clickhouse.ts
const MAX_ROWS = 2e3;
function chEndpoint(cfg) {
	const p = cfg.params || {};
	const host = String(p.host || "127.0.0.1").trim();
	const port = Number(String(p.port || "8123").trim());
	if (!Number.isFinite(port) || port <= 0 || port > 65535) throw new DataVoiceError("bad-params", "ClickHouse 端口不合法: " + String(p.port));
	return {
		baseUrl: (String(p.protocol || (port === 8443 ? "https" : "http")).replace(":", "") === "https" ? "https" : "http") + "://" + host + ":" + port + "/",
		user: String(p.user || "default").trim(),
		password: String(p.password || "")
	};
}
function sqlStr(s) {
	return "'" + String(s || "").replace(/'/g, "''") + "'";
}
async function chQuery(cfg, sql, maxRows = 1e4) {
	const ep = chEndpoint(cfg);
	const fullSql = sql.trim().replace(/;+$/, "") + " FORMAT JSON";
	const url = ep.baseUrl + "?readonly=1&max_result_rows=" + Math.min(2e5, maxRows) + "&result_overflow_mode=break&max_execution_time=25";
	let resp;
	try {
		resp = await fetch(url, {
			method: "POST",
			headers: {
				"X-ClickHouse-User": ep.user,
				"X-ClickHouse-Key": ep.password
			},
			body: fullSql,
			signal: AbortSignal.timeout(3e4)
		});
	} catch (e) {
		throw new DataVoiceError("bad-path", "ClickHouse 服务器连接失败（" + ep.baseUrl + "）：" + String(e?.message || e).slice(0, 120));
	}
	const text = await resp.text();
	if (!resp.ok) {
		const msg = text.replace(/\s+/g, " ").trim().slice(0, 200);
		if (resp.status === 401 || resp.status === 403 || msg.indexOf("AUTHENTICATION_FAILED") >= 0) throw new DataVoiceError("bad-params", "ClickHouse 认证失败：" + msg);
		throw new DataVoiceError("bad-params", "ClickHouse 查询失败（HTTP " + resp.status + "）：" + msg);
	}
	const j = JSON.parse(text);
	return Array.isArray(j.data) ? j.data : [];
}
function qIdent(s) {
	const v = String(s || "");
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(v)) throw new DataVoiceError("bad-table", "ClickHouse 标识符不合法: " + JSON.stringify(v));
	return "`" + v.split("`").join("``") + "`";
}
/** 统一解析并白名单校验 database.table（三处方法共用，杜绝未过 qIdent 就直接拼元数据 SQL）。 */
function resolveChTable(cfg, tableId) {
	let db = cfg.params && cfg.params.database ? String(cfg.params.database).trim() : "", tbl = String(tableId || "");
	if (tbl.includes(".")) {
		const parts = tbl.split(".");
		if (parts.length !== 2) throw new DataVoiceError("bad-table", "tableId 格式错误: " + tbl);
		db = parts[0];
		tbl = parts[1];
	}
	qIdent(db);
	qIdent(tbl);
	return {
		db,
		tbl
	};
}
/** ClickHouse 原生只读 SQL 下推：URL readonly=1 由服务端强制拒绝一切写操作，全量精确执行 */
async function runClickhouseReadOnlyQuery(cfg, sql, limit) {
	const clean = assertReadOnlySql(sql, "clickhouse");
	const maxRows = Math.max(1, Math.min(2e3, Math.trunc(limit) || 50));
	return (await chQuery(cfg, wrapSqlWithLimit(clean, maxRows, "clickhouse"), maxRows)).slice(0, maxRows).map((r) => {
		const o = {};
		for (const [k, v] of Object.entries(r || {})) if (typeof v === "string" && /^-?(0|[1-9]\d{0,14})$/.test(v)) o[k] = Number(v);
		else o[k] = v === void 0 ? null : v;
		return o;
	});
}
const clickhouseAdapter = {
	kind: "clickhouse",
	auth: "connection-params",
	prerequisites: [],
	async listTables(cfg) {
		const db = cfg.params && cfg.params.database ? qIdent(String(cfg.params.database).trim()) && String(cfg.params.database).trim() : "";
		return (await chQuery(cfg, db ? "SELECT database, name FROM system.tables WHERE database = " + sqlStr(db) + " ORDER BY name LIMIT 1000" : "SELECT database, name FROM system.tables WHERE database NOT IN ('system') ORDER BY database, name LIMIT 2000")).map((r) => {
			const sch = String(r.database || "");
			const tn = String(r.name || "");
			const tid = db ? tn : sch + "." + tn;
			return {
				sourceId: cfg.id,
				tableId: tid,
				displayName: tid,
				tags: db ? [] : [sch]
			};
		});
	},
	async describeSchema(cfg, tableId) {
		const probedAt = (/* @__PURE__ */ new Date()).toISOString();
		const { db, tbl } = resolveChTable(cfg, tableId);
		const rows = await chQuery(cfg, "SELECT name, type FROM system.columns WHERE database = " + sqlStr(db) + " AND table = " + sqlStr(tbl) + " ORDER BY position");
		const sample = await chQuery(cfg, "SELECT * FROM " + qIdent(db) + "." + qIdent(tbl) + " LIMIT 5", 10).catch(() => []);
		return {
			columns: rows.map((x) => {
				const name = String(x.name);
				const vals = sample.map((row) => row[name]).filter((v) => v !== null && v !== void 0);
				return {
					name,
					type: mapColumnType(String(x.type)),
					nullable: String(x.type).indexOf("Nullable") === 0,
					...vals.length ? { sample: String(vals[0]).slice(0, 80) } : {}
				};
			}),
			probedAt
		};
	},
	async sampleRows(cfg, tableId, n) {
		if (!Number.isFinite(n) || n <= 0) return [];
		const limit = Math.min(Math.trunc(n), MAX_ROWS);
		const { db, tbl } = resolveChTable(cfg, tableId);
		return chQuery(cfg, "SELECT * FROM " + qIdent(db) + "." + qIdent(tbl) + " LIMIT " + limit, limit);
	}
};
// src/adapters/contract.ts
const REGISTRY = {
	demo: demoAdapter,
	local: localAdapter,
	sqlite: sqliteAdapter,
	pg: pgAdapter,
	bq: bqAdapter,
	mysql: mysqlAdapter,
	clickhouse: clickhouseAdapter,
	"lark-base": larkBaseAdapter,
	"lark-sheet": larkSheetAdapter,
	"gws-sheet": gwsSheetAdapter
};
function getAdapter(kind) {
	const a = REGISTRY[kind];
	if (!a) throw new DataVoiceError("not-supported", "源类型 " + kind + " 暂未实现（支持 demo/local/sqlite/pg/mysql/clickhouse/bq/lark-base/lark-sheet/gws-sheet）");
	return a;
}
// src/probes.ts
const execFileP$3 = promisify(execFile);
const PREREQ_DOC_URLS = {
	"lark-cli": "https://github.com/larksuite/cli",
	"gws": "https://github.com/googleworkspace/cli",
	"bq": "https://cloud.google.com/bigquery/docs/bq-cli"
};
async function checkPrerequisites(kind) {
	const adapter = getAdapter(kind);
	const out = [];
	for (const p of adapter.prerequisites || []) {
		const bin = p.check ? p.check.split(/\s+/)[0] : p.name;
		let installed = false;
		try {
			await execFileP$3("sh", ["-c", "command -v " + bin.replace(/[^A-Za-z0-9_-]/g, "")], { timeout: 3e3 });
			installed = true;
		} catch {
			installed = false;
		}
		const optional = [
			"pg",
			"bq",
			"lark-base",
			"lark-sheet",
			"gws-sheet"
		].includes(kind);
		out.push({
			name: p.name,
			installed,
			optional,
			guide: p.guide,
			...PREREQ_DOC_URLS[p.name] ? { docUrl: PREREQ_DOC_URLS[p.name] } : {}
		});
	}
	return out;
}
async function runSourceProbeCheck(cfg) {
	const res = await probeSource(cfg);
	const prereqs = await checkPrerequisites(cfg.kind);
	return {
		ok: res.ok,
		detail: res.detail,
		checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
		prereqs
	};
}
async function probeSource(cfg) {
	if (!cfg || !cfg.kind) return {
		ok: false,
		detail: "缺少数据源类型 kind"
	};
	try {
		if (cfg.kind === "demo" && !cfg.params?.demoRoot) {
			const tables = await getAdapter("demo").listTables(cfg);
			return {
				ok: tables.length > 0,
				detail: "内置示例数据（包内 CSV）可用，共 " + tables.length + " 张表"
			};
		}
		if (cfg.kind === "local" || cfg.kind === "demo" && cfg.params?.demoRoot) {
			const root = cfg.kind === "local" ? cfg.params?.rootPath : cfg.params?.demoRoot;
			if (!root) return {
				ok: false,
				detail: "缺路径参数（本地文件夹或文件路径 rootPath）"
			};
			const s = await stat(root).catch(() => null);
			return s ? {
				ok: true,
				detail: (s.isDirectory() ? "目录" : "文件") + "存在且可读: " + root
			} : {
				ok: false,
				detail: "路径不存在或不可读: " + root
			};
		}
		if (cfg.kind === "sqlite") {
			const dbPath = cfg.params?.dbPath;
			if (!dbPath) return {
				ok: false,
				detail: "缺 params.dbPath（本地 SQLite 文件路径）"
			};
			new DatabaseSync(dbPath, { readOnly: true }).close();
			return {
				ok: true,
				detail: "SQLite 只读连接成功: " + dbPath
			};
		}
		const tables = await getAdapter(cfg.kind).listTables(cfg);
		return {
			ok: true,
			detail: cfg.kind + " 连接成功，共 " + tables.length + " 张表"
		};
	} catch (error) {
		return {
			ok: false,
			detail: error?.message || String(error)
		};
	}
}
/** 单次附带规则文本的总字符预算（约 3k tokens 封顶，常态仅几百字符） */
const MAX_RULES_TOTAL_CHARS = 9e3;
const BT = String.fromCharCode(96);
function cleanIdentPart(part) {
	let s = String(part || "").trim();
	while (s.length && (s[0] === BT || s[0] === String.fromCharCode(34) || s[0] === "[")) s = s.slice(1);
	while (s.length) {
		const c = s[s.length - 1];
		if (c === BT || c === String.fromCharCode(34) || c === "]") s = s.slice(0, -1);
		else break;
	}
	return s.trim();
}
function cleanTableIdent(raw) {
	return String(raw || "").split(".").map(cleanIdentPart).filter(Boolean).join(".");
}
/**
* 从只读 SQL 中提取 FROM / JOIN 后面的表标识候选：
* 先等长遮蔽字符串字面量与注释（防 SELECT 字面量里出现 FROM orders 误判），收集并排除 CTE 名。
*/
function extractSqlTableCandidates(sql, kind = "sqlite") {
	const s = String(sql || "");
	if (!s) return [];
	const dialect = kind === "pg" || kind === "mysql" || kind === "bq" || kind === "clickhouse" ? kind : "sqlite";
	const masked = maskLiteralsKeepLen(s, {
		dialect,
		doubleQuoteIsString: kind !== "clickhouse"
	});
	const cteScan = maskLiteralsKeepLen(s, {
		dialect,
		doubleQuoteIsString: false
	});
	const cteNames = /* @__PURE__ */ new Set();
	const cteRe = /* @__PURE__ */ new RegExp("(?:\\bWITH\\b(?:\\s+RECURSIVE)?|,)\\s*((?:`[^`]+`|\\\"[^\"]+\\\"|\\[[^\\]]+\\]|[A-Za-z_\\u0080-\\uFFFF][A-Za-z0-9_$\\u0080-\\uFFFF]*))\\s*(?:\\([^)]*\\)\\s*)?AS\\s*\\(", "gi");
	let cm;
	while ((cm = cteRe.exec(cteScan)) !== null) {
		const nm = cleanTableIdent(cm[1]);
		if (nm) cteNames.add(nm.toLowerCase());
	}
	const re = /* @__PURE__ */ new RegExp("\\b(?:FROM|JOIN)\\s+((?:`[^`]+`|\\\"[^\"]+\\\"|\\[[^\\]]+\\]|[A-Za-z_\\u0080-\\uFFFF][A-Za-z0-9_$\\u0080-\\uFFFF]*)(?:\\s*\\.\\s*(?:`[^`]+`|\\\"[^\"]+\\\"|\\[[^\\]]+\\]|[A-Za-z_\\u0080-\\uFFFF][A-Za-z0-9_$\\u0080-\\uFFFF]*)){0,3})", "gi");
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	let m;
	while ((m = re.exec(masked)) !== null) {
		const clean = cleanTableIdent(m[1]);
		if (!clean) continue;
		const low = clean.toLowerCase();
		if (cteNames.has(low) || cteNames.has(low.split(".").pop() || low)) continue;
		if (low.startsWith("information_schema") || low === "dual") continue;
		if (!seen.has(low)) {
			seen.add(low);
			out.push(clean);
		}
		if (out.length >= 30) break;
	}
	return out;
}
/**
* 把候选表名解析为源内已登记的规范 tableId（与 resolveCanonicalTableIds 同规则：
* 先精确匹配，再唯一后缀匹配；歧义候选宁可不匹配也不猜错表），去重并最多取 limit 个。
*/
function resolveInvolvedTableIds(refTableIds, candidates, limit = 8) {
	const refs = refTableIds.map((r) => cleanTableIdent(r)).filter(Boolean);
	const out = [];
	for (const rawCand of candidates) {
		const cand = cleanTableIdent(rawCand);
		if (!cand) continue;
		let hit = refs.find((r) => r === cand);
		if (!hit) {
			const ci = refs.filter((r) => r.toLowerCase() === cand.toLowerCase());
			if (ci.length === 1) hit = ci[0];
		}
		if (!hit) {
			const suffix = refs.filter((r) => cand.endsWith("." + r) || r.endsWith("." + cand));
			if (suffix.length === 1) hit = suffix[0];
		}
		if (hit && !out.includes(hit)) out.push(hit);
		if (out.length >= limit) break;
	}
	return out;
}
/** 渲染已批准正式规则（只含 rules 与 cases / 精简 sql，不含概述与 pending） */
function formatCompactRuleLines(rules) {
	const out = [];
	for (const r of rules || []) {
		let body = String(r.content || "").trim().replace(/\s*\n\s*/g, " ");
		if (Array.isArray(r.cases) && r.cases.length) {
			const casesText = r.cases.map((c) => String(c.scene || "") + "=[" + (c.values || []).join("/") + "]").join("；");
			body += (body.endsWith("：") || body.endsWith(":") ? "" : "；") + "取值对照：" + casesText;
		}
		if (r.sql && (r.kind === "示例 SQL" || r.kind === "计算公式")) {
			const sqlOneLine = String(r.sql).trim().replace(/\s*\n\s*/g, " ");
			body += "（SQL：" + (sqlOneLine.length > 220 ? sqlOneLine.slice(0, 220) + "…" : sqlOneLine) + "）";
		}
		if (body.length > 700) body = body.slice(0, 700) + "…（完整规则见 read_profile）";
		out.push("- 规则 #" + r.rules_id + "【" + (r.kind || "业务规则") + "】" + r.rules_name + "：" + body);
	}
	return out;
}
/**
* 构造本次查询附带的规则文本：
* 1) 源级通用规则（若已批准且非空）；2) 本次 SQL/tableId/tables 实际涉及表的表级正式规则（仅含非空规则的表）。
* 无任何规则时返回 text = ""（调用方不打印任何规则块，零噪音）。
*/
async function buildQueryRulesContext(store, tenant, cfg, args) {
	const adapter = getAdapter(cfg.kind);
	let refTableIds = [];
	try {
		refTableIds = (await adapter.listTables(cfg)).map((t) => t.tableId);
	} catch {
		refTableIds = [];
	}
	const candidates = [];
	const pushCand = (v) => {
		const s = String(v || "").trim();
		if (s) candidates.push(s);
	};
	if (args.tableId) pushCand(args.tableId);
	if (Array.isArray(args.tables)) for (const t of args.tables) pushCand(t);
	if (args.sql) for (const t of extractSqlTableCandidates(String(args.sql), cfg.kind)) candidates.push(t);
	if (Array.isArray(args.queries)) for (const q of args.queries) {
		const sql = q && typeof q === "object" ? String(q.sql || "") : "";
		if (sql) for (const t of extractSqlTableCandidates(sql, cfg.kind)) candidates.push(t);
	}
	let involved = resolveInvolvedTableIds(refTableIds, candidates, 8);
	if (!refTableIds.length) involved = resolveInvolvedTableIds((await store.listTableProfiles(tenant, cfg.id).catch(() => [])).map((x) => x.tableId), candidates, 8);
	const sections = [];
	const includedTableIds = [];
	const overflowTables = [];
	let sourceIncluded = false;
	let usedChars = 0;
	const budget = 8300;
	const srcProf = await store.readProfile(tenant, cfg.id, void 0, cfg.kind).catch(() => null);
	if (srcProf && Array.isArray(srcProf.rules) && srcProf.rules.length) {
		let block = ["【数据源级通用规则】（sourceId=" + cfg.id + "）", ...formatCompactRuleLines(srcProf.rules)].join("\n");
		if (block.length > budget && !sections.length) block = block.slice(0, budget) + "\n…（单块超长已截断，完整规则见 read_profile）";
		if (usedChars + block.length <= budget) {
			sections.push(block);
			usedChars += block.length;
			sourceIncluded = true;
		}
	}
	for (const tid of involved) {
		const p = await store.readProfile(tenant, cfg.id, tid, cfg.kind).catch(() => null);
		if (!p || !Array.isArray(p.rules) || !p.rules.length) continue;
		let block = ["【表 " + tid + " 正式规则】（sourceId=" + cfg.id + "）", ...formatCompactRuleLines(p.rules)].join("\n");
		if (block.length > budget && !sections.length) block = block.slice(0, budget) + "\n…（单块超长已截断，完整规则见 read_profile）";
		if (usedChars + block.length <= budget) {
			sections.push(block);
			usedChars += block.length;
			includedTableIds.push(tid);
		} else overflowTables.push(tid);
	}
	if (!sections.length) return {
		tableIds: [],
		sourceIncluded: false,
		text: ""
	};
	if (overflowTables.length) sections.push("（其余涉及表 " + overflowTables.join("、") + " 的规则因单次篇幅上限未展开，需要时用 datavoice_read_profile({ sourceId: " + JSON.stringify(cfg.id) + ", tableIds: " + JSON.stringify(overflowTables) + " }) 读取。）");
	const head = [
		"### 本次查询涉及表的正式规则（数说自动附带 · 已批准生效）",
		"只附带本次 SQL/参数实际涉及的表规则与源级通用规则（未涉及表的规则不展开）。作答前必须先读完并遵守：",
		""
	].join("\n");
	return {
		tableIds: includedTableIds,
		sourceIncluded,
		text: head + sections.join("\n\n")
	};
}
/**
* 为 PTC 模式补注构建「当前会话尚未下发过的」增量规则（只读本地磁盘档案 store.readProfile，
* 绝不调用 adapter.listTables 触发远端 API 探查，耗时 <5ms）：
* 返回 text 仅包含本次查询涉及、但 alreadyKeys 中没有的规则块。
*/
async function buildOfflineMissingRules(store, tenant, cfg, args, alreadyKeys) {
	const localTables = (await store.listTableProfiles(tenant, cfg.id).catch(() => [])).map((x) => x.tableId);
	const candidates = [];
	const pushCand = (v) => {
		const s = String(v || "").trim();
		if (s) candidates.push(s);
	};
	if (args.tableId) pushCand(args.tableId);
	if (Array.isArray(args.tables)) for (const t of args.tables) pushCand(t);
	if (args.sql) for (const t of extractSqlTableCandidates(String(args.sql), cfg.kind)) candidates.push(t);
	if (Array.isArray(args.queries)) for (const q of args.queries) {
		const sql = q && typeof q === "object" ? String(q.sql || "") : "";
		if (sql) for (const t of extractSqlTableCandidates(sql, cfg.kind)) candidates.push(t);
	}
	let involved = resolveInvolvedTableIds(localTables, candidates, 8);
	if (!localTables.length) {
		const cleaned = [];
		for (const c of candidates) {
			const s = cleanTableIdent(c);
			if (s && !cleaned.includes(s)) cleaned.push(s);
			if (cleaned.length >= 8) break;
		}
		involved = cleaned;
	}
	const sections = [];
	const addedKeys = [];
	let usedChars = 0;
	const blockCap = MAX_RULES_TOTAL_CHARS;
	const totalCap = MAX_RULES_TOTAL_CHARS * 2;
	const srcKey = "src:" + cfg.id;
	if (!alreadyKeys.has(srcKey)) {
		const srcProf = await store.readProfile(tenant, cfg.id, void 0, cfg.kind).catch(() => null);
		if (srcProf && Array.isArray(srcProf.rules) && srcProf.rules.length) {
			let block = ["【数据源级通用规则】（sourceId=" + cfg.id + "）", ...formatCompactRuleLines(srcProf.rules)].join("\n");
			if (block.length > blockCap) block = block.slice(0, 8940) + "\n…（单块超长已截断，完整规则见 read_profile）";
			sections.push(block);
			usedChars += block.length;
			addedKeys.push(srcKey);
		}
	}
	for (const tid of involved) {
		const k = "tbl:" + cfg.id + ":" + tid;
		if (alreadyKeys.has(k)) continue;
		const p = await store.readProfile(tenant, cfg.id, tid, cfg.kind).catch(() => null);
		if (!p || !Array.isArray(p.rules) || !p.rules.length) continue;
		let block = ["【表 " + tid + " 正式规则】（sourceId=" + cfg.id + "）", ...formatCompactRuleLines(p.rules)].join("\n");
		if (block.length > blockCap) block = block.slice(0, 8940) + "\n…（单块超长已截断，完整规则见 read_profile）";
		if (usedChars + block.length > totalCap) continue;
		sections.push(block);
		usedChars += block.length;
		addedKeys.push(k);
	}
	if (!sections.length) return {
		text: "",
		addedKeys: []
	};
	return {
		text: [
			"### 本次查询涉及表的正式规则（数说自动补齐 · 同一会话按表去重只下发一次）",
			"你在 run_code 里调用 datavoice_query 查到的以下规则此前尚未在当前对话下发过（PTC 模式下工具返回对象中的 rulesContext 不会自动展示给你，已由插件在此直接附上）。作答前必须遵守其中的暗号/话术、枚举口径与计算公式（无需再调 datavoice_read_profile 重读）：",
			"",
			sections.join("\n\n")
		].join("\n"),
		addedKeys
	};
}
// src/session-rule-ledger.ts
const MAX_TRACKED_SESSIONS = 256;
const LOCK_TIMEOUT_MS = 2500;
const ledgers = /* @__PURE__ */ new Map();
const locks = /* @__PURE__ */ new Map();
function normKey(sessionId) {
	return String(sessionId == null ? "" : sessionId).trim();
}
function ruleKeySource(sourceId) {
	return "src:" + String(sourceId || "");
}
function ruleKeyTable(sourceId, tableId) {
	return "tbl:" + String(sourceId || "") + ":" + String(tableId || "");
}
function getSessionRuleLedger(sessionId) {
	const sid = normKey(sessionId);
	if (!sid) return /* @__PURE__ */ new Set();
	const existing = ledgers.get(sid);
	if (existing) {
		ledgers.delete(sid);
		ledgers.set(sid, existing);
		return existing;
	}
	const set = /* @__PURE__ */ new Set();
	ledgers.set(sid, set);
	while (ledgers.size > MAX_TRACKED_SESSIONS) {
		let victim;
		for (const k of ledgers.keys()) if (!locks.has(k)) {
			victim = k;
			break;
		}
		if (victim === void 0) break;
		ledgers.delete(victim);
	}
	return set;
}
function sessionIdOfAgent(agent) {
	const a = agent || {};
	const sess = a.session;
	return normKey(sess && sess.id || a.sessionId || "");
}
/**
* 按会话串行执行规则查重与 deferContext。
* 带过期令牌 guard：若临界区超时让调用方先行返回数据结果，后台尚未结束的迟到 fn 会在提交副作用前检查 guard.isExpired() 并放弃执行，
* 绝不往已结束收集的工具上下文里 deferContext、也不污染账本（规则留给后续查询自愈补发，宁重复勿漏发）。
*/
function runWithSessionRuleLock(sessionId, fn, opts) {
	const key = normKey(sessionId) || "__anon__";
	const timeoutMs = opts && opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : LOCK_TIMEOUT_MS;
	const prev = locks.get(key) || Promise.resolve();
	let expired = false;
	const guard = { isExpired: () => expired };
	const next = prev.catch(() => void 0).then(() => fn(guard));
	next.catch(() => void 0);
	const raced = new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			expired = true;
			reject(/* @__PURE__ */ new Error("data-voice rule lock critical-section timeout"));
		}, timeoutMs);
		if (typeof timer.unref === "function") timer.unref();
		next.then((v) => {
			clearTimeout(timer);
			resolve(v);
		}, (e) => {
			clearTimeout(timer);
			reject(e);
		});
	});
	const tail = raced.then(() => void 0, () => void 0);
	locks.set(key, tail);
	tail.then(() => {
		if (locks.get(key) === tail) locks.delete(key);
	});
	return raced;
}
function buildRuleDeferMessage(text) {
	return {
		id: globalThis.crypto && typeof globalThis.crypto.randomUUID === "function" ? globalThis.crypto.randomUUID() : "dv-rule-" + Date.now() + "-" + Math.random().toString(16).slice(2),
		role: "user",
		source: {
			kind: "plugin:data-voice",
			form: "recall"
		},
		content: [{
			type: "text",
			text: String(text || "")
		}]
	};
}
// src/query-tool.ts
function toSqlValue(v) {
	if (v === null || v === void 0) return null;
	if (typeof v === "number") return Number.isFinite(v) ? v : null;
	if (typeof v === "boolean") return v ? 1 : 0;
	if (typeof v === "bigint") return Number(v);
	const s = String(v);
	if (/^-?\d+(\.\d+)?$/.test(s) && s.length < 18) {
		const n = Number(s);
		if (Number.isFinite(n)) return n;
	}
	return s;
}
async function resolveSource(store, sourceId) {
	const all = await store.listSources();
	const found = all.find((s) => s.id === sourceId) || all.find((s) => s.name === sourceId);
	if (!found) throw new DataVoiceError("not-found", "未找到数据源 '" + sourceId + "'，可用 datavoice_list_sources 查看当前可用源");
	return found;
}
function makeSampleScopeNote(tid, maxScan) {
	return "注意：本次 SQL 引用的表「" + tid + "」载入行数已达 maxRows=" + maxScan + " 截断上限（scope=sample），COUNT/SUM/GROUP BY 等聚合数字仅为已载入样本统计，不可当作全表精确结果汇报！";
}
function sqlReferencesTable(sqlText, tableName) {
	const lower = sqlText.toLowerCase(), t = tableName.toLowerCase();
	const isWord = (c) => Boolean(c && /[a-z0-9_]/.test(c));
	let from = 0;
	while (true) {
		const idx = lower.indexOf(t, from);
		if (idx < 0) return false;
		if (!isWord(lower[idx - 1]) && !isWord(lower[idx + t.length])) return true;
		from = idx + 1;
	}
}
function isNativeSqlKind(kind) {
	return kind === "sqlite" || kind === "pg" || kind === "mysql" || kind === "bq" || kind === "clickhouse";
}
/** 把用户传入的 tableId（可能是裸表名 orders、dataset.table 或带反引号的 project.dataset.table）解析为源内已登记的规范 tableId */
/**
* 原生 SQL 下推前自动补全 FROM/JOIN 后的裸表名前缀（针对 bq/mysql/clickhouse）：
* 若 SQL 里只写了表名（如 FROM all_subreddit_type）而源配置了 dataset/database（或由 tableId 参数可推出 dataset），
* 自动补成带引号前缀的完整表名，避免源库报 table not found；已带前缀的表名原样保留。
*/
function qualifyBareTablesInSql(sql, cfg, args) {
	const kind = cfg.kind;
	if (kind !== "bq" && kind !== "mysql" && kind !== "clickhouse") return sql;
	const p = cfg.params || {};
	let qualifier = kind === "bq" ? String(p.dataset || "").trim() : String(p.database || "").trim();
	if (!qualifier && args) {
		const cand = args.tableId || (Array.isArray(args.tables) ? args.tables[0] : "");
		const parts = String(cand || "").replace(/[^A-Za-z0-9_.$]/g, "").split(",")[0].trim().split(".");
		if (kind === "bq" && parts.length >= 2) qualifier = parts[parts.length - 2].trim();
	}
	if (!qualifier) return sql;
	const q = String.fromCharCode(96);
	const dq = String.fromCharCode(34);
	const bs = String.fromCharCode(92);
	const quoted = (delim) => bs + delim + "[^" + delim + "]+\\" + delim;
	const idSrc = "(?:" + quoted(q) + "|" + quoted(dq) + "|[A-Za-z_][A-Za-z0-9_$-]*)";
	const masked = maskLiteralsKeepLen(sql, {
		dialect: kind,
		doubleQuoteIsString: kind !== "clickhouse"
	});
	const cteNames = /* @__PURE__ */ new Set();
	const nameAlt = "(?:" + quoted(q) + "|" + quoted(dq) + "|[A-Za-z_][A-Za-z0-9_$]*)";
	const wRe = new RegExp("(?:\\bWITH\\b(?:\\s+RECURSIVE)?|,)\\s*(" + nameAlt + ")\\s*(?:\\([^)]*\\)\\s*)?AS\\s*\\(", "gi");
	let cm = null;
	const cteScanText = maskLiteralsKeepLen(sql, {
		dialect: kind,
		doubleQuoteIsString: false
	});
	while ((cm = wRe.exec(cteScanText)) !== null) {
		const nm = String(cm[1] || "").split(q).join("").split(dq).join("").trim().toLowerCase();
		if (nm) cteNames.add(nm);
	}
	const stripQ = (s) => s.split(q).join("").split(dq).join("").trim();
	const qualifyBare = (rawIdent) => {
		const bare = stripQ(rawIdent);
		if (!bare || bare.includes(".") || cteNames.has(bare.toLowerCase()) || bare.toLowerCase().startsWith("information_schema")) return null;
		return kind === "bq" ? q + qualifier + "." + bare + q : q + qualifier + "`.`" + bare + q;
	};
	const re = new RegExp("\\b(FROM|JOIN)\\s+(" + idSrc + ")((?:\\s*\\.\\s*)" + idSrc + ")*", "gi");
	let out = "", cursor = 0, m = null;
	while ((m = re.exec(masked)) !== null) {
		const full = sql.slice(m.index, m.index + m[0].length);
		const kw = m[1], seg = m[2], more = m[3];
		let replacement = full;
		const mEnd = m.index + m[0].length;
		if (!(/* @__PURE__ */ new RegExp("^\\s*\\(")).test(masked.slice(mEnd)) && !more) {
			const qual = qualifyBare(seg);
			if (qual) replacement = kw + " " + qual;
		}
		out += sql.slice(cursor, m.index) + replacement;
		cursor = mEnd;
		if (m[0].length === 0) re.lastIndex++;
	}
	return out + sql.slice(cursor);
}
async function resolveCanonicalTableIds(adapter, cfg, requested) {
	const errors = /* @__PURE__ */ new Map();
	const cleanReqs = requested.map((x) => String(x || "").trim()).filter(Boolean);
	let refs = [];
	try {
		refs = await adapter.listTables(cfg);
	} catch {
		refs = [];
	}
	const stripQ = (s) => s.replace(/[`"]/g, "").trim();
	const canonical = [];
	const pushUnique = (id) => {
		if (!canonical.includes(id)) canonical.push(id);
	};
	for (const tid of cleanReqs) {
		const nt = stripQ(tid);
		if (!refs.length) {
			pushUnique(tid);
			continue;
		}
		const exact = refs.filter((r) => stripQ(r.tableId) === nt);
		if (exact.length) {
			pushUnique(exact[0].tableId);
			continue;
		}
		const suffix = refs.filter((r) => nt.endsWith("." + stripQ(r.tableId)) || stripQ(r.tableId).endsWith("." + nt));
		if (suffix.length === 1) {
			pushUnique(suffix[0].tableId);
			continue;
		}
		if (suffix.length > 1) {
			errors.set(tid, "表名「" + tid + "」匹配到多张表（" + suffix.slice(0, 8).map((r) => r.tableId).join("、") + "），请传入完整 tableId 消歧");
			continue;
		}
		const sampleList = refs.slice(0, 12).map((r) => r.tableId).join(", ");
		errors.set(tid, "在该数据源未找到表「" + tid + "」。源内可用 tableId 示例（共 " + refs.length + " 张）：" + sampleList + (refs.length > 12 ? " 等" : ""));
	}
	return {
		canonical,
		errors,
		refTableIds: refs.map((r) => r.tableId)
	};
}
async function execNativeReadOnlySql(cfg, sql, limit) {
	const clean = assertReadOnlySql(sql, cfg.kind);
	const wrapped = wrapSqlWithLimit(clean, limit, cfg.kind);
	if (cfg.kind === "sqlite") return {
		rows: runSqliteReadOnlyQuery(cfg, wrapped, limit + 1).slice(0, limit),
		scope: "full"
	};
	if (cfg.kind === "mysql") return {
		rows: (await runMysqlReadOnlyQuery(cfg, wrapped, limit + 1)).slice(0, limit),
		scope: "full"
	};
	if (cfg.kind === "pg") return {
		rows: parseCsv(await runPsql(pgConnOf(cfg), wrapSqlWithLimit(clean, limit, cfg.kind), true, 3e4)).slice(0, limit).map((r) => toLossless(r)),
		scope: "full"
	};
	if (cfg.kind === "bq") return {
		rows: (await runBqReadOnlyQuery(cfg, clean, limit)).map((r) => toLossless(r)),
		scope: "full"
	};
	if (cfg.kind === "clickhouse") return {
		rows: (await runClickhouseReadOnlyQuery(cfg, clean, limit)).map((r) => toLossless(r)),
		scope: "full"
	};
	throw new Error("kind " + cfg.kind + " 不支持原生 SQL 下推");
}
async function querySourceData(deps, args) {
	const sourceId = String(args?.sourceId || "").trim();
	if (!sourceId) throw new DataVoiceError("bad-params", "sourceId 必填（取自 @ 引用标签的 sourceId 属性）");
	const cfg = await resolveSource(deps.store, sourceId);
	const adapter = getAdapter(cfg.kind);
	const limit = Math.min(500, clampLimit(args?.limit, 50, 500) || 50);
	const sqlTasks = [];
	if (Array.isArray(args?.queries) && args.queries.length) args.queries.slice(0, 20).forEach((q, i) => {
		sqlTasks.push({
			label: String(q && (q.name || q.title) || "查询" + (i + 1)),
			sql: String(q && q.sql || "")
		});
	});
	else if (args?.sql && String(args.sql).trim()) sqlTasks.push({
		label: "查询结果",
		sql: String(args.sql)
	});
	if (!sqlTasks.length) {
		let targetIds = [];
		if (Array.isArray(args?.tables) && args.tables.length) targetIds = args.tables.map(String).map((s) => s.trim()).filter(Boolean);
		else if (args?.tableId && String(args.tableId).trim()) targetIds = [String(args.tableId).trim()];
		if (!targetIds.length) targetIds = (await adapter.listTables(cfg)).slice(0, 8).map((r) => r.tableId);
		const resolvedIds = await resolveCanonicalTableIds(adapter, cfg, targetIds);
		const results = [];
		for (const rawTid of targetIds.slice(0, 10)) {
			if (resolvedIds.errors.has(rawTid)) {
				results.push({
					label: rawTid,
					name: rawTid,
					table: rawTid,
					columns: [],
					rows: [],
					rowCount: 0,
					scope: "sample",
					error: resolvedIds.errors.get(rawTid)
				});
				continue;
			}
			const cid = resolvedIds.canonical.find((c) => c === rawTid || c.endsWith("." + String(rawTid).replace(/[`"]/g, "").trim())) || rawTid;
			try {
				const cleanRows = (await adapter.sampleRows(cfg, cid, limit)).map((r) => toLossless(r));
				const cols = Array.from(new Set(cleanRows.flatMap((r) => Object.keys(r)))).slice(0, 30);
				results.push({
					label: rawTid,
					name: rawTid,
					table: cid,
					columns: cols,
					rows: cleanRows,
					rowCount: cleanRows.length,
					scope: cleanRows.length >= limit ? "sample" : "full",
					...cleanRows.length >= limit ? { scopeNote: "仅展示前 " + cleanRows.length + " 行（已达返回上限），如需统计全量请用只读 SQL 走原生下推或指定 maxRows" } : {}
				});
			} catch (e) {
				results.push({
					label: rawTid,
					name: rawTid,
					table: cid,
					columns: [],
					rows: [],
					rowCount: 0,
					scope: "sample",
					error: String(e?.message || e).slice(0, 200)
				});
			}
		}
		return toLossless({
			sourceId: cfg.id,
			sourceName: cfg.name,
			kind: cfg.kind,
			results
		});
	}
	if (isNativeSqlKind(cfg.kind)) {
		const results = [];
		for (const t of sqlTasks) try {
			const { rows } = await execNativeReadOnlySql(cfg, qualifyBareTablesInSql(t.sql, cfg, args), limit);
			const cleanRows = rows.map((r) => toLossless(r));
			results.push({
				label: t.label,
				name: t.label,
				columns: cleanRows.length ? Object.keys(cleanRows[0]).slice(0, 30) : [],
				rows: cleanRows,
				rowCount: cleanRows.length,
				scope: "full",
				...cleanRows.length >= limit ? { scopeNote: "SQL 已在源库全量执行（scope=full，聚合结果为全表精确值）；明细行仅返回前 " + limit + " 行展示（如需更多明细可增大 limit）。" } : {}
			});
		} catch (e) {
			results.push({
				label: t.label,
				name: t.label,
				columns: [],
				rows: [],
				rowCount: 0,
				scope: "full",
				error: String(e?.message || e).slice(0, 240)
			});
		}
		return toLossless({
			sourceId: cfg.id,
			sourceName: cfg.name,
			kind: cfg.kind,
			results
		});
	}
	const db = new DatabaseSync(":memory:");
	try {
		let targetIds = [];
		if (Array.isArray(args?.tables) && args.tables.length) targetIds = args.tables.map(String);
		else if (args?.tableId && String(args.tableId).trim()) targetIds = [String(args.tableId).trim()];
		let allRefs = null;
		try {
			allRefs = await adapter.listTables(cfg);
		} catch {
			allRefs = null;
		}
		const sqlCands = [];
		if (args?.sql) for (const t of extractSqlTableCandidates(String(args.sql), cfg.kind)) sqlCands.push(t);
		if (Array.isArray(args?.queries)) for (const q of args.queries) {
			const sql = q && typeof q === "object" ? String(q.sql || "") : "";
			if (sql) for (const t of extractSqlTableCandidates(sql, cfg.kind)) sqlCands.push(t);
		}
		if (!targetIds.length && allRefs) targetIds = allRefs.slice(0, 12).map((r) => r.tableId);
		for (const c of sqlCands) if (!targetIds.includes(c)) targetIds.push(c);
		targetIds = targetIds.slice(0, 30);
		const resolved = await resolveCanonicalTableIds(adapter, cfg, targetIds);
		let canonicalTargets = Array.from(new Set(resolved.canonical));
		let truncatedTables = false;
		if (canonicalTargets.length > 20) {
			canonicalTargets = canonicalTargets.slice(0, 20);
			truncatedTables = true;
		}
		const maxScan = Math.max(200, Math.min(2e4, Math.trunc(Number(args?.maxRows) || 2e3)));
		const truncatedTableNames = /* @__PURE__ */ new Set();
		const used = /* @__PURE__ */ new Set();
		const loadErrors = [];
		if (truncatedTables) loadErrors.push("指定表数量超过单次上限，本次仅载入前 20 张表");
		for (const errMsg of resolved.errors.values()) loadErrors.push(errMsg);
		for (const tid of canonicalTargets) try {
			const rs = await adapter.sampleRows(cfg, tid, maxScan);
			const cols = Array.from(new Set(rs.flatMap((r) => Object.keys(r || {})))).slice(0, 40);
			const shortName = tid.includes(".") ? tid.split(".").pop() : tid;
			const pName = !used.has(shortName) ? shortName : !used.has(tid) ? tid : "t_" + used.size;
			db.exec("CREATE TABLE " + quoteIdent(pName) + " (" + (cols.length ? cols.map((c) => quoteIdent(c)).join(", ") : "__empty TEXT") + ")");
			used.add(pName);
			if (rs.length >= maxScan) {
				truncatedTableNames.add(tid);
				truncatedTableNames.add(pName);
				truncatedTableNames.add(shortName);
			}
			if (cols.length) {
				const stmt = db.prepare("INSERT INTO " + quoteIdent(pName) + " VALUES (" + cols.map(() => "?").join(",") + ")");
				for (const r of rs) stmt.run(...cols.map((c) => toSqlValue(r[c])));
			}
			if (tid !== pName && !used.has(tid)) try {
				db.exec("CREATE VIEW " + quoteIdent(tid) + " AS SELECT * FROM " + quoteIdent(pName));
				used.add(tid);
			} catch {}
		} catch (e) {
			loadErrors.push("表 " + tid + " 载入样本失败: " + String(e?.message || e).slice(0, 120));
		}
		const results = [];
		const loadedLabel = canonicalTargets.map((x) => x.split(".").pop()).join("、");
		const makeScopeHint = (errText) => /no such table/i.test(errText) ? "（本次内存库已载入表：" + loadedLabel + "；如需跨更多表查询请在 tables 参数中显式指定）" : "";
		for (const t of sqlTasks) try {
			const clean = assertReadOnlySql(t.sql, "sqlite");
			const cleanRows = db.prepare("SELECT * FROM (" + clean + ") LIMIT " + limit).all().map((r) => toLossless(r));
			const hitTrunc = Array.from(truncatedTableNames).find((tn) => sqlReferencesTable(clean, tn));
			const isSample = Boolean(hitTrunc) || truncatedTables;
			results.push({
				label: t.label,
				name: t.label,
				columns: cleanRows.length ? Object.keys(cleanRows[0]).slice(0, 30) : [],
				rows: cleanRows,
				rowCount: cleanRows.length,
				scope: isSample ? "sample" : "full",
				...isSample ? { scopeNote: hitTrunc ? makeSampleScopeNote(hitTrunc, maxScan) : "本次载入表数量超过单次上限（仅部分表载入内存），统计并非全表精确结果。" } : {}
			});
		} catch (e) {
			const baseMsg = String(e?.message || e).slice(0, 180);
			const extraHint = loadErrors.length ? "；载入表警告: " + loadErrors.slice(0, 3).join(" | ") : makeScopeHint(baseMsg);
			results.push({
				label: t.label,
				name: t.label,
				columns: [],
				rows: [],
				rowCount: 0,
				scope: "sample",
				error: String(e?.message || e).slice(0, 180) + extraHint
			});
		}
		return toLossless({
			sourceId: cfg.id,
			sourceName: cfg.name,
			kind: cfg.kind,
			results
		});
	} finally {
		try {
			db.close();
		} catch {}
	}
}
function makeQueryTool(deps) {
	return {
		name: "datavoice_query",
		description: "按需读取 data-voice 数据源的真实数据行或执行只读 SQL 统计。优先用 queries: [{ name, sql }] 一次批量传 5~15 条只读 SQL 合并取数，减少工具往返轮次。返回对象含 results 数组，每项字段为 { name, label（与 name 同值）, table?, columns, rows, rowCount, scope, scopeNote?, error? }——PTC（run_code）模式下只 inspect 你要看的数据行即可（推荐 for (const r of q.results) r.error ? inspect(r.name, r.error) : inspect(r.name, r.rows)），无需也不要去 inspect rulesContext：PTC 返回对象不重复挂全量 rulesContext，本次涉及且当前会话尚未下发过的正式规则由插件通过官方 deferContext 自动附在 run_code 结果之后补齐给你（同表规则全会话只下发一次，已 @ 预读过的不重复），看到补充规则块直接遵守其中的暗号/话术、枚举口径与公式即可，无需再调 read_profile 重读。PTC 下建议把结果存到 globalThis.__dvData（按业务名存 q.results.find(x => x.name === '...')?.rows），跨步复用不串变量。非 PTC 直接调用时规则（rulesContext）附在工具结果文本上方，同样只需下发一次的规则请直接复用上下文已有规则。SQL 模式（sqlite/pg/mysql/bq/clickhouse）原生下推返回 scope=full 全量精确值；非 SQL 源（CSV/Excel/飞书等）内存计算未触发 maxRows 截断时同样返回 scope=full（可直接当全量精确值汇报），仅触发截断时返回 scope=sample 并附 scopeNote。严禁用 bash/read 去翻底层原始 CSV 文件数行数。",
		parameters: {
			type: "object",
			properties: {
				sourceId: {
					type: "string",
					description: "数据源 id（取自 @ 引用标签的 sourceId 属性）"
				},
				tableId: {
					type: "string",
					description: "可选：指定单张表拉取数据行或辅助 SQL 定位（支持完整 tableId 或唯一短表名，不传则拉该源多张表的行）"
				},
				tables: {
					type: "array",
					items: { type: "string" },
					description: "可选：指定多张表的 tableId 列表"
				},
				sql: {
					type: "string",
					description: "可选：单条只读 SELECT/WITH SQL"
				},
				queries: {
					type: "array",
					items: {
						type: "object",
						properties: {
							name: { type: "string" },
							sql: { type: "string" }
						},
						required: ["sql"],
						additionalProperties: false
					},
					description: "可选：批量只读 SELECT 列表（最多 20 条），一次调用返回全部统计结果到 results 数组"
				},
				limit: {
					type: "number",
					description: "可选：每个结果集返回的最大行数，默认 50，最大 500"
				},
				maxRows: {
					type: "number",
					description: "可选：非 SQL 源在内存计算时每表载入的最大行数（默认 2000，最大 20000；表行数小于该值即全量载入并返回 scope=full）"
				}
			},
			required: ["sourceId"],
			additionalProperties: false
		},
		output: {
			schema: {
				type: "object",
				properties: {
					sourceId: { type: "string" },
					sourceName: { type: "string" },
					kind: { type: "string" },
					results: {
						type: "array",
						description: "结果数组，每项含 name / label（同值）、columns、rows、rowCount、scope、error"
					},
					rulesContext: { type: "string" },
					rulesTableIds: {
						type: "array",
						items: { type: "string" }
					}
				},
				required: [
					"sourceId",
					"sourceName",
					"kind",
					"results"
				]
			},
			render: (_args, value) => {
				const v = value;
				const lines = ["数据源: " + v.sourceName + "（id=" + v.sourceId + "，类型=" + v.kind + "）"];
				const list = Array.isArray(v.results) ? v.results : [];
				lines.push("共 " + list.length + " 个结果块（结构：results[] 数组，每项含 name / label / columns / rows / rowCount / error）：");
				if (v.rulesContext) lines.push("", v.rulesContext);
				for (const item of list) {
					lines.push("");
					lines.push("### " + item.label + (item.error ? "（执行失败: " + item.error + "）" : "（返回 " + item.rowCount + " 行 · " + (item.scope === "full" ? "scope=full 全量精确结果" : "scope=sample 截断样本结果") + "）"));
					if (item.scopeNote && !item.error) lines.push("> " + item.scopeNote);
					if (!item.error) lines.push(renderMarkdownTable(item.rows || [], item.columns));
				}
				if (v.rulesContext) lines.push("", "【作答前规则核对】上方已附本次涉及表的已批准正式规则与源级通用规则（优先级高于直觉）：① 凡规则约定暗号/固定话术（源级或表级），本次回答实际用到了哪张表的数据，对应暗号/话术就要逐一写进回复告知用户（不能只报源暗号）；② 若某个结果块返回 0 行或数值异常小，先对照上方枚举值与过滤口径检查本次 SQL 条件（上面已附规则，无需仅为拿规则再调 read_profile），修正后重查；③ 反问规则仅在其触发条件被严格满足（用户问题缺少关键统计口径导致无法唯一确定计算对象）时才先确认；若用户问题已明确给出指标、时间范围或分析维度，直接按默认口径给出结论并在末尾一行注明口径假设即可，不要抛问卷打断输出。");
				return [{
					type: "text",
					text: lines.join("\n")
				}];
			}
		},
		async execute(args, execCtx) {
			const safeArgs = args || {};
			const r = await querySourceData({
				store: deps.store,
				tenant: deps.tenant
			}, safeArgs);
			try {
				const hasParent = Boolean(execCtx && execCtx.parent);
				const canDefer = hasParent && typeof execCtx.deferContext === "function";
				const sessionId = sessionIdOfAgent(execCtx && execCtx.agent);
				if (canDefer) {
					const runRuleInject = async (guard = { isExpired: () => false }) => {
						const cfg = await resolveSource(deps.store, String(safeArgs.sourceId || ""));
						const ledger = sessionId ? getSessionRuleLedger(sessionId) : /* @__PURE__ */ new Set();
						const missing = await buildOfflineMissingRules(deps.store, deps.tenant, cfg, safeArgs, ledger);
						if (!missing.text || guard.isExpired()) return;
						await execCtx.deferContext(buildRuleDeferMessage(missing.text));
						if (guard.isExpired()) return;
						for (const k of missing.addedKeys || []) ledger.add(k);
						r.rulesTableIds = (missing.addedKeys || []).filter((k) => k.startsWith("tbl:")).map((k) => k.slice(k.indexOf(":", 4) + 1));
					};
					if (sessionId) await runWithSessionRuleLock(sessionId, runRuleInject);
					else await runRuleInject();
				} else if (!hasParent) {
					const cfg = await resolveSource(deps.store, String(safeArgs.sourceId || ""));
					const rc = await buildQueryRulesContext(deps.store, deps.tenant, cfg, safeArgs);
					if (rc.text) {
						r.rulesContext = rc.text;
						r.rulesTableIds = rc.tableIds;
						if (sessionId) await runWithSessionRuleLock(sessionId, async () => {
							const ledger = getSessionRuleLedger(sessionId);
							if (rc.sourceIncluded) ledger.add(ruleKeySource(cfg.id));
							for (const tid of rc.tableIds || []) ledger.add(ruleKeyTable(cfg.id, tid));
						});
					}
				}
			} catch {}
			return toLossless(r);
		}
	};
}
// src/source-preview.ts
const previewCache = /* @__PURE__ */ new Map();
const MAX_PREVIEW_KEYS = 600;
function setPreview(sourceId, tableId, rows) {
	const key = sourceId + "\0" + tableId;
	if (previewCache.size >= MAX_PREVIEW_KEYS && !previewCache.has(key)) {
		const first = previewCache.keys().next();
		if (!first.done) previewCache.delete(first.value);
	}
	previewCache.set(key, rows);
}
function getPreview(sourceId, tableId) {
	return previewCache.get(sourceId + "\0" + tableId);
}
function candidatePreviewKey(kind, params) {
	const cleanParams = sanitizeParamsForSnapshot(params || {});
	const sorted = {};
	for (const k of Object.keys(cleanParams).sort()) sorted[k] = cleanParams[k];
	return JSON.stringify({
		kind,
		params: sorted
	});
}
async function sampleOneForPreview(adapter, cfg, tableId, displayName, keepError) {
	let sampleErr = "";
	let rows = [];
	try {
		rows = await adapter.sampleRows(cfg, tableId, 5);
	} catch (e) {
		sampleErr = String(e?.message || e).slice(0, 200);
	}
	const cleanRows = sanitizePreviewRows(rows, 5);
	const schema = cleanRows.length ? null : await adapter.describeSchema(cfg, tableId).catch(() => null);
	const columns = cleanRows.length ? colNamesOf(cleanRows) : schema ? schema.columns.map((c) => c.name).slice(0, 60) : [];
	return {
		tableId,
		displayName: displayName || tableId,
		columns,
		sampleRows: cleanRows,
		...keepError && sampleErr && cleanRows.length === 0 ? { error: sampleErr } : {}
	};
}
async function buildCandidatePreview(kind, params) {
	const key = candidatePreviewKey(kind, params);
	const typeLabel = KIND_LABEL[kind] || String(kind);
	const now = (/* @__PURE__ */ new Date()).toISOString();
	const cfg = {
		id: "preview-cand",
		kind,
		name: typeLabel,
		visibility: "personal",
		owner: "preview",
		params,
		createdAt: now
	};
	try {
		const adapter = getAdapter(kind);
		const refs = await adapter.listTables(cfg);
		const allTables = refs.slice(0, 1e3).map((r) => ({
			tableId: r.tableId,
			displayName: r.displayName || r.tableId
		}));
		const slice = refs.slice(0, 6);
		const tables = new Array(slice.length);
		let cursor = 0;
		const worker = async () => {
			while (cursor < slice.length) {
				const idx = cursor++;
				const ref = slice[idx];
				tables[idx] = await sampleOneForPreview(adapter, cfg, ref.tableId, ref.displayName || ref.tableId, false);
			}
		};
		await Promise.all([
			worker(),
			worker(),
			worker()
		]);
		return {
			key,
			ok: true,
			kind,
			typeLabel,
			totalTables: refs.length,
			tables,
			allTables,
			...refs.length > 1e3 ? { allTablesTruncated: true } : {},
			...refs.length > 6 ? { truncated: true } : {},
			updatedAt: now
		};
	} catch (e) {
		const ex = e;
		return {
			key,
			ok: false,
			kind,
			typeLabel,
			totalTables: 0,
			tables: [],
			error: String(ex?.message || e).slice(0, 260),
			...ex?.code ? { code: ex.code } : {},
			updatedAt: now
		};
	}
}
/** 按需单表样本预览：只拉用户点选的那 1 张表的 5 行样本与列结构，返回相同 key 供前端精确匹配当前预览对象 */
async function buildCandidateTableSample(kind, params, tableId) {
	const tId = String(tableId || "").trim();
	const cleanId = tId.slice(0, 300);
	if (!tId || tId.length > 300 || /[;\u0000\r\n]/.test(tId)) return {
		tableId: cleanId,
		displayName: cleanId,
		columns: [],
		sampleRows: [],
		error: "无效的表名格式"
	};
	const cfg = {
		id: "preview-cand",
		kind,
		name: KIND_LABEL[kind] || String(kind),
		visibility: "personal",
		owner: "preview",
		params,
		createdAt: (/* @__PURE__ */ new Date()).toISOString()
	};
	try {
		const out = await sampleOneForPreview(getAdapter(kind), cfg, tId, tId, true);
		return {
			...out,
			tableId: tId,
			displayName: tId === out.tableId ? out.displayName : out.displayName || tId
		};
	} catch (e) {
		return {
			tableId: tId,
			displayName: tId,
			columns: [],
			sampleRows: [],
			error: String(e?.message || e).slice(0, 200)
		};
	}
}
// src/tools.ts
const LIST_TABLES_LIMIT = 200;
function accessText(kind) {
	return "adapter:" + kind + "（" + (KIND_LABEL[kind] || kind) + "，只读）";
}
async function findSource(store, sourceId) {
	const cfg = (await store.listSources()).find((s) => s.id === sourceId);
	if (!cfg) throw new DataVoiceError("not-found", "数据源未注册: " + sourceId + "（先登记，或用 datavoice_list_sources 看现有源）");
	return cfg;
}
async function fillPreviewCache(adapter, cfg, tableId) {
	try {
		const rows = await adapter.sampleRows(cfg, tableId, 5);
		setPreview(cfg.id, tableId, sanitizePreviewRows(rows, 5));
	} catch {}
}
/** 懒建档：无 schema 快照档案时探查 schema 写入（已有档案只读不重复打源）。 */
async function ensureProfile(store, tenant, cfg, tableId, displayName) {
	const existing = await store.readProfile(tenant, cfg.id, tableId, cfg.kind);
	if (existing && existing.schemaSnapshot) return existing;
	const schema = await getAdapter(cfg.kind).describeSchema(cfg, tableId);
	await fillPreviewCache(getAdapter(cfg.kind), cfg, tableId);
	return store.upsertSchemaSnapshot(tenant, {
		sourceId: cfg.id,
		tableId,
		sourceKind: cfg.kind,
		schema,
		displayName,
		access: accessText(cfg.kind)
	});
}
function jsonText(_args, value) {
	return [{
		type: "text",
		text: JSON.stringify(value, null, 2)
	}];
}
function createDataVoiceTools(deps) {
	const { store, tenant } = deps;
	const listSources = {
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
			return (await store.listSources()).map((s) => ({
				...s,
				params: sanitizeParamsForSnapshot(s.params)
			}));
		}
	};
	const listTables = {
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
			const toLazy = [];
			const existingProfiles = await store.listTableProfiles(tenant).catch(() => []);
			const hasSchemaSet = new Set(existingProfiles.filter((x) => String(x.profile.source_id) === cfg.id && x.profile.schemaSnapshot).map((x) => x.tableId));
			for (const ref of refs) {
				if (out.length >= LIST_TABLES_LIMIT) break;
				out.push(ref);
				if (toLazy.length < 20 && !hasSchemaSet.has(ref.tableId)) toLazy.push(ref);
			}
			for (let i = 0; i < toLazy.length; i += 4) await Promise.all(toLazy.slice(i, i + 4).map((ref) => ensureProfile(store, tenant, cfg, ref.tableId).catch(() => null)));
			if (toLazy.length > 0) await deps.sync?.();
			return out;
		}
	};
	const readProfile = {
		name: "datavoice_read_profile",
		description: "读取一张表（或一个数据源）的完整数据档案 Data Profile（概述 overview + 全部已批准业务规则 rules + schema 快照）。用于选表对比、查完整列定义与示例 SQL；若只为查数，可直接用 datavoice_query——非 PTC 模式规则附在结果上方，PTC run_code 模式由插件自动通过 deferContext 补齐当前会话未下发过的规则并按表去重，无需为拿规则逐表预读本工具。字段路径约定：批量 tableIds 模式读返回的 tables[i]（规则 tables[i].rules，列定义 tables[i].columns 或 tables[i].schemaSnapshot.columns，两者同值；批量模式不返回顶层 profile）；单表 tableId 模式读 profile.rules 与 profile.schemaSnapshot.columns；源级模式读 profile.rules。",
		parameters: {
			type: "object",
			properties: {
				sourceId: {
					type: "string",
					description: "数据源 id"
				},
				tableId: {
					type: "string",
					description: "表的 tableId（传它读单表数据档案；不传则读该源的源级数据档案）"
				},
				tableIds: {
					type: "array",
					items: { type: "string" },
					description: "可选：一次批量读取同一数据源下多张候选表（建议 2~3 张，最多 5 张）的完整档案用于对比选择，优先于 tableId"
				}
			},
			required: ["sourceId"],
			additionalProperties: false
		},
		output: {
			schema: {
				type: "object",
				properties: {
					scope: { type: "string" },
					sourceId: { type: "string" },
					tableId: { type: "string" },
					profile: { type: "object" },
					tables: { type: "array" },
					message: { type: "string" }
				},
				required: [
					"scope",
					"sourceId",
					"message"
				]
			},
			render: jsonText
		},
		async execute(args) {
			const sourceId = String(args?.sourceId ?? "").trim();
			const cfg = await findSource(store, sourceId);
			const adapter = getAdapter(cfg.kind);
			const resolveTid = async (tid) => {
				try {
					return (await resolveCanonicalTableIds(adapter, cfg, [tid])).canonical[0] || tid;
				} catch {
					return tid;
				}
			};
			const tableId = args?.tableId ? await resolveTid(String(args.tableId).trim()) : void 0;
			const srcProf = await store.readProfile(tenant, sourceId, void 0, cfg.kind);
			const srcRules = srcProf ? srcProf.rules : [];
			const rawBatch = Array.isArray(args.tableIds) ? args.tableIds.map(String).filter(Boolean).slice(0, 5) : [];
			const batchIds = await Promise.all(rawBatch.map(resolveTid));
			if (batchIds.length > 0) {
				const items = [];
				for (const tid of batchIds) {
					const d = await ensureProfile(store, tenant, cfg, tid);
					items.push({
						tableId: tid,
						overview: d.overview,
						overview_status: d.overview_status,
						rules: d.rules,
						pendingCount: d.pending.length,
						columns: d.schemaSnapshot?.columns || [],
						schemaSnapshot: { columns: d.schemaSnapshot?.columns || [] }
					});
				}
				await deps.sync?.();
				return {
					scope: "tables-batch",
					sourceId,
					tableId: "",
					tableIds: batchIds,
					source_overview: srcProf ? srcProf.overview : void 0,
					source_rules: srcRules,
					tables: items,
					message: "已一次读取 " + items.length + " 张候选表的完整规则（连同所属数据源档案的源级规则 source_rules）。字段路径：每张表档案在 tables[i]——规则读 tables[i].rules，列定义读 tables[i].columns（或同值的 tables[i].schemaSnapshot.columns），概述读 tables[i].overview；批量模式不返回顶层 profile 对象。请对比选出最匹配的 1~2 张表；未批准的 pending 不得当作正式规则执行。"
				};
			}
			if (tableId) {
				const doc = await ensureProfile(store, tenant, cfg, tableId);
				await deps.sync?.();
				return {
					scope: "table",
					sourceId,
					tableId,
					profile: {
						...doc,
						pending: doc.pending.map((p) => ({
							...p,
							status: "待审批未生效"
						})),
						source_overview: srcProf ? srcProf.overview : void 0,
						source_rules: srcRules
					},
					message: "已读取表级数据档案（列定义在 profile.schemaSnapshot.columns；profile.rules 为本表正式规则，profile.source_rules 为所属数据源档案的源级通用规则，两者都必须在本次查询中遵守，包括其中的暗号/固定话术或反问规则；pending 为尚未批准的提案，仅供参考不可当作正式规则）"
				};
			}
			let onlyTableBlock = {};
			try {
				const mine = (await store.listTableProfiles(tenant)).filter((x) => String(x.profile.source_id || "") === sourceId);
				if (mine.length === 1) {
					const tDoc = mine[0].profile;
					const effOv = srcProf && srcProf.overview && srcProf.overview.summary && srcProf.overview_status === "ready" ? srcProf.overview : tDoc.overview;
					onlyTableBlock = {
						single_table_profile: {
							tableId: mine[0].tableId,
							overview: effOv,
							rules: tDoc.rules,
							columns: tDoc.schemaSnapshot?.columns || void 0
						},
						source_rules: srcRules
					};
					return {
						scope: "source",
						sourceId,
						tableId: "",
						profile: {
							...srcProf || {},
							overview: effOv,
							rules: srcRules
						},
						...onlyTableBlock,
						message: "本数据源当前仅收录 1 张表（" + mine[0].tableId + "），已把这张表的数据档案一并附上（single_table_profile）。查询该源时请同时遵守源级规则 profile.rules/source_rules 与表级规则 single_table_profile.rules，概述参考 single_table_profile.overview；无需再额外调用 read_profile 读取表档案。"
					};
				}
			} catch {}
			return {
				scope: "source",
				sourceId,
				tableId: "",
				profile: srcProf || {},
				message: srcProf ? "已读取源级数据档案（库级定位与跨表规则；每张表的粒度与单表规则见各表自己的数据档案）" : "该数据源暂未建立源级数据档案（overview 可在侧边栏「数据源档案」页补全或提规则提案）"
			};
		}
	};
	const profileOverviews = {
		name: "datavoice_profile_overviews",
		description: "获取所有数据源与数据表的实时「数据档案概述」清单（每张表仅含一句话介绍、什么时候用、什么时候不用与关键词，轻量，不含表级正式规则）。用于用户未指定表时渐进式找表选出 1~3 张候选表；候选表正式规则可用 datavoice_read_profile 批量读取，或直接在 datavoice_query 查数时随结果自动附带。数据实时读取，无缓存索引文件。",
		parameters: {
			type: "object",
			properties: {
				keyword: {
					type: "string",
					description: "可选检索关键词（支持中文长词组）。不填则返回全部概述。"
				},
				sourceId: {
					type: "string",
					description: "可选：指定某个数据源 id，只看该数据源档案及该源下的表概述（适合先看源再选表的两层渐进）"
				},
				limit: {
					type: "number",
					description: "可选：关键词召回最多返回多少张最相关候选表（默认 12，范围 1~50，避免一次塞太多无关元数据）"
				}
			},
			additionalProperties: false
		},
		output: {
			schema: {
				type: "object",
				properties: {
					generated_at: { type: "string" },
					guide: { type: "string" },
					sourceCount: { type: "number" },
					sources: { type: "array" },
					totalMatchingTables: { type: "number" },
					tablesTruncated: { type: "boolean" },
					tables: { type: "array" }
				},
				required: [
					"generated_at",
					"guide",
					"sourceCount",
					"sources",
					"totalMatchingTables",
					"tablesTruncated",
					"tables"
				]
			},
			render: jsonText
		},
		async execute(args) {
			const keyword = args?.keyword ? String(args.keyword).trim() : void 0;
			const sources = await store.listSources();
			const srcNameById = new Map(sources.map((s) => [s.id, s.name]));
			const srcProfList = await store.listSourceProfiles(tenant);
			return buildOverviewCatalog(sources.map((s) => {
				const hit = srcProfList.find((x) => x.sourceId === s.id);
				return {
					profile: hit ? hit.profile : {
						source_id: s.id,
						table_source: s.kind,
						overview_status: "draft",
						overview: {
							summary: s.name,
							when_to_use: "（尚未编写源级概述）",
							keywords: []
						}
					},
					sourceName: s.name
				};
			}), (await store.listTableProfiles(tenant)).map(({ tableId, profile }) => ({
				tableId,
				profile,
				sourceName: srcNameById.get(profile.source_id) || profile.source_id
			})), keyword, args?.sourceId ? String(args.sourceId) : void 0, args?.limit !== void 0 ? Number(args.limit) : void 0);
		}
	};
	const rulePropProps = {
		sourceId: {
			type: "string",
			description: "数据源 id"
		},
		tableId: {
			type: "string",
			description: "表 tableId；处理数据源档案时不传"
		},
		kind: {
			type: "string",
			description: "规则类型（可自由命名！推荐：" + SUGGESTED_RULE_KINDS.join("、") + "；也支持用户自定义类型名如「A 规则」「财务口径」，不填默认「业务规则」）"
		},
		bucket: {
			type: "string",
			description: "兼容旧参数名：等同于 kind（若同时传以 kind 为准）"
		},
		target_id: {
			type: "number",
			description: "仅 action=update_rule 时必填：要修改的已有规则编号"
		},
		rules_name: {
			type: "string",
			description: "规则名称（≤60 字）"
		},
		content: {
			type: "string",
			description: "规则正文说明（口径、条件或场景说明）"
		},
		origin: {
			type: "string",
			enum: ["engineer", "business"],
			description: "来源：engineer=数据工程师规范，business=业务使用经验"
		},
		sql: {
			type: "string",
			description: "可选：典型 SQL 代码（示例 SQL 类型必填；其它类型也可附带参考 SQL，须为含条件的只读查询）"
		},
		cases: {
			type: "array",
			description: "枚举对照（枚举场景类型必填；其它类型可附带）：[{ scene: \"场景\", values: [\"枚举值1\",\"枚举值2\"] }]"
		},
		overview: {
			type: "object",
			description: "action=update_overview 或 save_overview 时使用：{ summary, when_to_use, when_not_to_use?, grain?, keywords? }"
		},
		rationale: {
			type: "string",
			description: "写入理由（≥10 字），说明为什么这条属于值得长期沉淀的稳定规则"
		}
	};
	const extractProposalInput = (args) => ({
		action: args.action === "update_rule" || args.action === "update_overview" ? args.action : "add_rule",
		...args.kind !== void 0 || args.bucket !== void 0 ? { kind: String(args.kind !== void 0 ? args.kind : args.bucket) } : {},
		...args.target_id !== void 0 ? { target_id: Number(args.target_id) } : {},
		...args.rules_name !== void 0 ? { rules_name: args.rules_name } : {},
		...args.content !== void 0 ? { content: args.content } : {},
		...args.origin !== void 0 ? { origin: args.origin } : {},
		...args.sql !== void 0 ? { sql: args.sql } : {},
		...args.cases !== void 0 ? { cases: args.cases } : {},
		...args.overview !== void 0 ? { overview: args.overview } : {},
		rationale: args.rationale !== void 0 ? String(args.rationale) : ""
	});
	const rulePropose = {
		name: "datavoice_rule_propose",
		description: "提交数据档案规则或概述提案到「待审批」区（默认不会直接写入正式规则）。必须先做三分类判断并用 category_check 申报（只有 must_write 才进待审批；not_allowed/not_now 会被拦截不写入），并填 rationale 说明理由。规则编号在审批通过那一刻才按顺序分配。",
		parameters: {
			type: "object",
			properties: {
				...rulePropProps,
				action: {
					type: "string",
					enum: [
						"add_rule",
						"update_rule",
						"update_overview"
					],
					description: "add_rule 新增规则（默认）/ update_rule 修改已有规则（配 target_id）/ update_overview 补充修改概述（配 overview）"
				},
				category_check: {
					type: "string",
					enum: [
						"must_write",
						"not_allowed",
						"not_now"
					],
					description: "三分类写入判断：must_write=真正必须写；not_allowed=不能写（一次性/具体数值/敏感/猜测）；not_now=暂不需要现在写"
				}
			},
			required: [
				"sourceId",
				"category_check",
				"rationale"
			],
			additionalProperties: false
		},
		output: {
			schema: {
				type: "object",
				properties: {
					result: { type: "string" },
					pendingId: { type: "string" },
					target: { type: "string" },
					message: { type: "string" }
				},
				required: [
					"result",
					"pendingId",
					"target",
					"message"
				]
			},
			render: jsonText
		},
		async execute(args) {
			const sourceId = String(args?.sourceId ?? "").trim();
			const tableId = args?.tableId ? String(args.tableId).trim() : void 0;
			const cfg = await findSource(store, sourceId);
			if (tableId) await ensureProfile(store, tenant, cfg, tableId);
			const input = {
				...extractProposalInput(args),
				category_check: String(args?.category_check || "")
			};
			const res = await store.proposeRule(tenant, {
				sourceId,
				...tableId ? { tableId } : {},
				sourceKind: cfg.kind,
				displayName: cfg.name,
				input
			});
			await deps.sync?.();
			if (res.filtered || !res.proposal) return {
				result: "filtered",
				pendingId: "",
				target: "",
				message: res.filtered?.message || "未进入待审批队列"
			};
			const p = res.proposal;
			return {
				result: "pending",
				pendingId: p.pending_id,
				target: ruleTargetDescription(p),
				message: "已提交到「" + (tableId || sourceId) + "」数据档案的待审批区（未写入正式规则，未占用正式编号）。请在侧边栏「数据档案」页提醒用户审批；若用户在对话中已明确表示同意写入，可用 datavoice_rule_review（action=\"approve\", pendingId=\"" + p.pending_id + "\"）直接批准。"
			};
		}
	};
	const ruleReview = {
		name: "datavoice_rule_review",
		description: "浏览或处理数据档案待审批提案、或在用户明确同意后直接写入规则/概述。action=list 列出待审批（可跨全部表）；approve 批准提案（后端在串行锁内现场分配正式编号）；reject 驳回；approve_direct 用于对话中用户已明确同意后立即写入；save_overview / delete_rule 用于直接维护概述或删除规则。",
		parameters: {
			type: "object",
			properties: {
				...rulePropProps,
				action: {
					type: "string",
					enum: [
						"list",
						"approve",
						"approve_all",
						"reject",
						"approve_direct",
						"save_overview",
						"delete_rule"
					],
					description: "list=列出待审批；approve=批准指定提案(需 pendingId)；approve_all=批准该档案全部待批提案(需 sourceId)；reject=驳回(需 pendingId)；approve_direct=用户已同意时直接写入；save_overview=保存概述；delete_rule=删除正式规则(需 rulesId)"
				},
				pendingId: {
					type: "string",
					description: "approve 或 reject 时的待审批提案 pendingId"
				},
				rulesId: {
					type: "number",
					description: "delete_rule 时要删除的正式规则 rules_id"
				}
			},
			required: ["action"],
			additionalProperties: false
		},
		output: {
			schema: {
				type: "object",
				properties: {
					result: { type: "string" },
					assignedRulesId: { type: "number" },
					items: { type: "array" },
					profile: { type: "object" },
					message: { type: "string" }
				},
				required: [
					"result",
					"assignedRulesId",
					"items",
					"profile",
					"message"
				]
			},
			render: jsonText
		},
		async execute(args) {
			const action = String(args?.action || "list");
			const sourceId = args?.sourceId ? String(args.sourceId).trim() : "";
			const tableId = args?.tableId ? String(args.tableId).trim() : void 0;
			if (action === "list") {
				const items = [];
				if (sourceId) {
					const prof = await store.readProfile(tenant, sourceId, tableId);
					for (const p of prof?.pending || []) items.push({
						...p,
						sourceId,
						...tableId ? { tableId } : {},
						targetLabel: ruleTargetDescription(p),
						kind: String(p.kind || p.bucket || "业务规则")
					});
				} else {
					for (const { tableId: tid, profile } of await store.listTableProfiles(tenant)) for (const p of profile.pending) items.push({
						...p,
						sourceId: profile.source_id,
						tableId: tid,
						targetLabel: ruleTargetDescription(p)
					});
					for (const { sourceId: sid, profile } of await store.listSourceProfiles(tenant)) for (const p of profile.pending) items.push({
						...p,
						sourceId: sid,
						targetLabel: ruleTargetDescription(p)
					});
				}
				return {
					result: "list",
					assignedRulesId: 0,
					items,
					profile: {},
					message: "共 " + items.length + " 条待审批提案"
				};
			}
			if (!sourceId) throw new DataVoiceError("bad-rule", "该操作必须提供 sourceId");
			const cfg = await findSource(store, sourceId);
			if (tableId) await ensureProfile(store, tenant, cfg, tableId);
			if (action === "approve_all") {
				const ids = ((await store.readProfile(tenant, sourceId, tableId))?.pending || []).map((p) => p.pending_id);
				let lastAssigned = 0;
				for (const pid of ids) {
					const r = await store.approveRule(tenant, {
						sourceId,
						...tableId ? { tableId } : {},
						sourceKind: cfg.kind,
						pendingId: pid
					});
					if (r.assignedRulesId) lastAssigned = r.assignedRulesId;
				}
				const next = await store.readProfile(tenant, sourceId, tableId);
				await deps.sync?.();
				return {
					result: "approved_all",
					assignedRulesId: lastAssigned,
					items: [],
					profile: next || {},
					message: "已一次性批准 " + ids.length + " 条待审批提案（正式规则编号已按顺序分配）"
				};
			}
			if (action === "approve") {
				const pid = String(args?.pendingId || "").trim();
				if (!pid) throw new DataVoiceError("bad-rule", "approve 必须提供 pendingId");
				const res = await store.approveRule(tenant, {
					sourceId,
					...tableId ? { tableId } : {},
					sourceKind: cfg.kind,
					pendingId: pid
				});
				await deps.sync?.();
				return {
					result: "approved",
					assignedRulesId: res.assignedRulesId || 0,
					items: [],
					profile: res.nextProfile,
					message: res.assignedRulesId ? "已批准并写入正式规则，分配编号 #" + res.assignedRulesId + "（类型「" + (res.applied.kind || "业务规则") + "」）" : "已批准并应用（概述已更新为已完善状态）"
				};
			}
			if (action === "reject") {
				const pid = String(args?.pendingId || "").trim();
				if (!pid) throw new DataVoiceError("bad-rule", "reject 必须提供 pendingId");
				const next = await store.rejectRule(tenant, sourceId, tableId, pid);
				await deps.sync?.();
				return {
					result: "rejected",
					assignedRulesId: 0,
					items: [],
					profile: next,
					message: "已驳回提案 " + pid + "（未占用任何正式编号）"
				};
			}
			if (action === "approve_direct") {
				const d = {
					...extractProposalInput(args),
					action: args.overview && !args.kind && !args.bucket ? "update_overview" : args.target_id ? "update_rule" : "add_rule"
				};
				if (!d.rationale) d.rationale = "用户在对话中明确确认写入数据档案";
				const res = await store.approveRule(tenant, {
					sourceId,
					...tableId ? { tableId } : {},
					sourceKind: cfg.kind,
					direct: d
				});
				await deps.sync?.();
				return {
					result: "approved",
					assignedRulesId: res.assignedRulesId || 0,
					items: [],
					profile: res.nextProfile,
					message: res.assignedRulesId ? "已按你的确认直接写入正式数据档案，编号 #" + res.assignedRulesId : "已按你的确认更新概述"
				};
			}
			if (action === "save_overview") {
				if (!args.overview || typeof args.overview !== "object") throw new DataVoiceError("bad-rule", "save_overview 必须提供 overview 对象");
				const res = await store.approveRule(tenant, {
					sourceId,
					...tableId ? { tableId } : {},
					sourceKind: cfg.kind,
					direct: {
						action: "update_overview",
						overview: args.overview,
						rationale: "本人直接编辑保存概述"
					}
				});
				await deps.sync?.();
				return {
					result: "saved",
					assignedRulesId: 0,
					items: [],
					profile: res.nextProfile,
					message: "数据档案概述已保存并标记为已完善（ready）"
				};
			}
			if (action === "delete_rule") {
				const rulesId = Number(args?.rulesId);
				if (!Number.isInteger(rulesId) || rulesId <= 0) throw new DataVoiceError("bad-rule", "delete_rule 必须提供合法的 rulesId");
				const next = await store.deleteRule(tenant, sourceId, tableId, "", rulesId);
				await deps.sync?.();
				return {
					result: "deleted",
					assignedRulesId: 0,
					items: [],
					profile: next,
					message: "已删除规则 #" + rulesId + "（其余规则编号保持不变，后续新增从最大号继续递增）"
				};
			}
			throw new DataVoiceError("bad-rule", "不支持的 action: " + action);
		}
	};
	const refreshSchema = {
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
			await refreshTableProfile(store, tenant, cfg.id, tableId);
			const doc = await store.readProfile(tenant, cfg.id, tableId);
			await deps.sync?.();
			return {
				sourceId: cfg.id,
				tableId,
				probedAt: doc?.schemaSnapshot?.probedAt || "",
				columnCount: doc?.schemaSnapshot?.columns.length || 0,
				freshness: doc?.freshness || ""
			};
		}
	};
	const addSource = {
		name: "datavoice_add_source",
		description: "测试连接通过后添加并登记数据源到数说（连接失败不保存）：kind 支持 demo（内置示例）、local（本地文件/文件夹，params.rootPath 支持 CSV/TSV/JSON/JSONL/Excel xlsx,xls/Parquet）、sqlite（params.dbPath）、pg/mysql/clickhouse（params 填 host/port/user/password/database，pg 可选 password）、bq（BigQuery，可用统一 Google 凭据或 projectId/dataset）以及飞书 lark-base/lark-sheet、Google Sheets（gws-sheet，params.url 填链接）。登记后用 datavoice_list_tables 浏览表。",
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
						"sqlite",
						"pg",
						"mysql",
						"clickhouse",
						"bq",
						"lark-base",
						"lark-sheet",
						"gws-sheet"
					],
					description: "数据源类型；mysql=MySQL/MariaDB，pg=PostgreSQL，clickhouse=ClickHouse，bq=BigQuery，lark-base=飞书多维表格，lark-sheet=飞书电子表格，gws-sheet=Google Sheets"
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
					description: "连接参数键值对：local→{rootPath}；sqlite→{dbPath}；pg/mysql/clickhouse→{host,port,user,database,password(可选)}；bq→{projectId,dataset?}；lark-base/lark-sheet/gws-sheet→{url}；demo→{}",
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
			if (!probe.ok) throw new DataVoiceError("probe-failed", "测试连接未通过，未保存数据源：" + probe.detail);
			const cfg = await store.addSource({
				id: String(args?.id ?? "").trim(),
				kind: String(args?.kind ?? ""),
				name: String(args?.name ?? "").trim() || String(args?.id ?? ""),
				visibility: args?.visibility === "shared" ? "shared" : "personal",
				owner: String(args?.owner ?? "current-user").trim(),
				params,
				...Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}
			});
			await store.updateSources((cur) => cur.map((s) => s.id === cfg.id ? {
				...s,
				lastProbe: (/* @__PURE__ */ new Date()).toISOString(),
				probeOk: true
			} : s));
			await deps.sync?.();
			return {
				id: cfg.id,
				probeOk: true,
				probeDetail: probe.detail,
				visibility: cfg.visibility
			};
		}
	};
	const removeSource = {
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
	};
	return [
		makeQueryTool(deps),
		listSources,
		listTables,
		profileOverviews,
		readProfile,
		rulePropose,
		ruleReview,
		refreshSchema,
		addSource,
		removeSource
	];
}
function excludedSet(cfg) {
	const raw = cfg.params && cfg.params.excludedTables ? String(cfg.params.excludedTables).trim() : "";
	if (!raw) return /* @__PURE__ */ new Set();
	try {
		const j = JSON.parse(raw);
		return new Set(Array.isArray(j) ? j.map(String) : []);
	} catch {
		return new Set(raw.split(",").map((x) => x.trim()).filter(Boolean));
	}
}
async function probeSourceTables(store, tenant, sourceId, sync) {
	const cfg = await findSource(store, sourceId);
	const excl = excludedSet(cfg);
	const refs = (await getAdapter(cfg.kind).listTables(cfg)).filter((r) => !excl.has(r.tableId));
	let done = 0;
	for (const ref of refs) {
		if (done >= LIST_TABLES_LIMIT) break;
		await ensureProfile(store, tenant, cfg, ref.tableId, ref.displayName);
		done++;
	}
	await sync?.();
	return done;
}
/** 刷新单表 schema 快照（标签/规则不动），供面板一键刷新与工具复用。 */
async function refreshTableProfile(store, tenant, sourceId, tableId, displayName) {
	const cfg = await findSource(store, sourceId);
	const schema = await getAdapter(cfg.kind).describeSchema(cfg, tableId);
	await fillPreviewCache(getAdapter(cfg.kind), cfg, tableId);
	await store.upsertSchemaSnapshot(tenant, {
		sourceId: cfg.id,
		tableId,
		sourceKind: cfg.kind,
		schema,
		...displayName ? { displayName } : {},
		access: accessText(cfg.kind)
	});
}
/** 刷新一个数据源的全部表：新表懒建档、已有表重探 schema（标签/规则保留）。 */
async function refreshSourceTables(store, tenant, sourceId, sync) {
	const cfg = await findSource(store, sourceId);
	const excl = excludedSet(cfg);
	const refs = (await getAdapter(cfg.kind).listTables(cfg)).filter((r) => !excl.has(r.tableId));
	let done = 0;
	for (const ref of refs) {
		if (done >= LIST_TABLES_LIMIT) break;
		if (!await store.readProfile(tenant, cfg.id, ref.tableId).catch(() => null)) await ensureProfile(store, tenant, cfg, ref.tableId, ref.displayName);
		else await refreshTableProfile(store, tenant, cfg.id, ref.tableId, ref.displayName).catch(() => void 0);
		done++;
	}
	await sync?.();
	return done;
}
/** 注册全部 10 个数说工具（查数、源/表清单、数据档案概述与读取、提案审批、刷新 schema、源登记/注销）到宿主工具注册表。 */
/**
* 工具返回值的统一 lossless JSON 清洗：递归剔除值为 undefined 的属性（绝不保留 undefined 键），
* NaN/Infinity 转 null、bigint 转 number、Date 转 ISO、循环引用安全跳过，保证宿主 PTC 桥接校验 100% 通过。
*/
function cleanToolOutput(v, depth = 0, seen = /* @__PURE__ */ new WeakSet()) {
	if (v === void 0 || v === null) return v === void 0 ? void 0 : null;
	if (typeof v === "number") return Number.isFinite(v) ? v : null;
	if (typeof v === "boolean" || typeof v === "string") return v;
	if (typeof v === "bigint") return Number(v);
	if (v instanceof Date) return v.toISOString();
	if (typeof v !== "object") return String(v);
	if (seen.has(v) || depth >= 18) return null;
	seen.add(v);
	let out;
	if (Array.isArray(v)) out = v.map((x) => {
		const c = cleanToolOutput(x, depth + 1, seen);
		return c === void 0 ? null : c;
	});
	else {
		const o = {};
		for (const [k, val] of Object.entries(v)) {
			const c = cleanToolOutput(val, depth + 1, seen);
			if (c !== void 0) o[k] = c;
		}
		out = o;
	}
	seen.delete(v);
	return out;
}
function registerDataVoiceTools(ctx, deps) {
	const disposers = [];
	for (const rawDef of createDataVoiceTools(deps)) {
		const reg = ctx?.tools?.register;
		if (typeof reg !== "function") continue;
		try {
			const origExecute = rawDef.execute || (async () => ({}));
			const def = {
				...rawDef,
				execute: async (...a) => cleanToolOutput(await origExecute.apply(rawDef, a))
			};
			const d = reg.call(ctx.tools, def);
			if (typeof d === "function") disposers.push(d);
		} catch (error) {
			ctx?.logger?.warn?.("[data-voice] 工具注册失败 " + rawDef.name + ": " + error.message);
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
	const cfgById = new Map(sources.map((s) => [s.id, s]));
	const profs = await store.listTableProfiles(tenant).catch(() => []);
	for (const { tableId, profile } of profs) {
		const cfg = cfgById.get(profile.source_id);
		if (!cfg) continue;
		const pv = getPreview(cfg.id, tableId);
		out.push({
			sourceId: cfg.id,
			sourceName: cfg.name,
			kind: cfg.kind,
			visibility: cfg.visibility,
			owner: cfg.owner,
			tableId,
			displayName: profile.displayName || tableId,
			tags: profile.tags,
			probedAt: profile.schemaSnapshot?.probedAt || profile.freshness || profile.updatedAt,
			...profile.schemaSnapshot?.columns ? { columns: profile.schemaSnapshot.columns } : {},
			...pv && pv.length ? { previewRows: pv } : {},
			profile: compactProfileForSnapshot(profile)
		});
	}
	return out;
}
/** 快照中的 profile 去掉与表条目顶层 columns 重复的 schemaSnapshot，避免冗余嵌套膨胀。 */
function compactProfileForSnapshot(p) {
	const { schemaSnapshot: _omit, ...rest } = p;
	return rest;
}
async function buildIndexSnapshot(store, tenant, dbCandidates = [], linkResolution = null, feishuSetup = null, probeErrors = {}, candidatePreview = null, credentials = null, probeChecks = {}, profileNotice, discoveredTables, queryTemplate, workspaceDirBrowse, extra) {
	const sources = await store.listSources();
	const tables = await readAllProfiles(store, tenant, sources);
	const srcProfMap = new Map((await store.listSourceProfiles(tenant).catch(() => [])).map((x) => [x.sourceId, x.profile]));
	return {
		schema: 1,
		generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		dbCandidates: (dbCandidates || []).map((c) => ({
			...c,
			params: sanitizeParamsForSnapshot(c.params)
		})),
		linkResolution,
		feishuSetup,
		probeErrors,
		probeChecks,
		...profileNotice ? { profileNotice } : {},
		...discoveredTables ? { discoveredTables } : {},
		...queryTemplate ? { queryTemplate } : {},
		...extra && extra.tagPresets ? { tagPresets: extra.tagPresets } : {},
		...extra && extra.sourceActionNotice ? { sourceActionNotice: extra.sourceActionNotice } : {},
		...extra && typeof extra.starterCards === "string" ? { starterCards: extra.starterCards } : {},
		...extra && typeof extra.starterCardsEnabled === "boolean" ? { starterCardsEnabled: extra.starterCardsEnabled } : {},
		...extra && typeof extra.skillAutoSync === "boolean" ? { skillAutoSync: extra.skillAutoSync } : {},
		...extra && extra.skillStatus ? { skillStatus: extra.skillStatus } : {},
		...extra && extra.skillNotice ? { skillNotice: extra.skillNotice } : {},
		...extra && extra.skillMergePreviewMeta ? { skillMergePreviewMeta: extra.skillMergePreviewMeta } : {},
		...workspaceDirBrowse !== void 0 ? { workspaceDirBrowse } : {},
		candidatePreview,
		credentials,
		sources: sources.map((s) => ({
			id: s.id,
			name: s.name,
			kind: s.kind,
			visibility: s.visibility,
			owner: s.owner,
			tags: s.tags || [],
			params: sanitizeParamsForSnapshot(s.params),
			createdAt: s.createdAt ?? "",
			...s.lastProbe !== void 0 ? { lastProbe: s.lastProbe } : {},
			...s.probeOk !== void 0 ? { probeOk: s.probeOk } : {},
			profile: compactProfileForSnapshot(srcProfMap.get(s.id) || Object.assign(createDraftProfile({
				scope: "source",
				sourceId: s.id,
				sourceKind: s.kind,
				displayName: s.name
			}), { updatedAt: s.createdAt || "" }))
		})),
		tables
	};
}
/** 只写数据目录 <dataDir>/index.json 单一文件（原子写、忽略 generatedAt 比对未变不重写）；workspaceRoots 参数仅为签名兼容保留，绝不写入任何工作区目录。 */
async function writeIndexSnapshots(store, tenant, workspaceRoots = [], dbCandidates = [], linkResolution = null, feishuSetup = null, probeErrors = {}, candidatePreview = null, credentials = null, probeChecks = {}, profileNotice, discoveredTables, queryTemplate, workspaceDirBrowse, extra) {
	const snap = await buildIndexSnapshot(store, tenant, dbCandidates, linkResolution, feishuSetup, probeErrors, candidatePreview, credentials, probeChecks, profileNotice, discoveredTables, queryTemplate, workspaceDirBrowse, extra);
	const target = path.join(store.dataDir, "index.json");
	try {
		await mkdir(path.dirname(target), { recursive: true });
		const existing = await readFile(target, "utf8").catch(() => "");
		if (existing) try {
			const prevGen = String(JSON.parse(existing)?.generatedAt || "");
			if (prevGen) {
				snap.generatedAt = prevGen;
				if (JSON.stringify(snap) + "\n" === existing) return;
				snap.generatedAt = (/* @__PURE__ */ new Date()).toISOString();
			}
		} catch {}
		const body = JSON.stringify(snap) + "\n";
		const tmp = target + "." + process.pid + "." + Math.random().toString(16).slice(2, 8) + ".tmp";
		await writeFile(tmp, body, "utf8");
		await rename(tmp, target);
	} catch {}
}
// scripts/skill-sync-core.mjs
const MANAGED_SKILL_NAMES = Object.freeze([
	"datavoice-processing",
	"datavoice-analysis",
	"datavoice-insight"
]);
const MANIFEST_FILE = ".datavoice-managed.json";
const SYNC_POLICIES = Object.freeze([
	"keep-local",
	"overwrite",
	"pin-local",
	"ai-merge"
]);
function sha256Text(text) {
	return crypto.createHash("sha256").update(String(text), "utf8").digest("hex");
}
function defaultBackupDir() {
	return path.join(os.homedir(), ".datavoice", "skill-backups");
}
/** 解析目标 skills 目录：显式 skillsDir > 显式 agentsHome > 环境 DSH_AGENTS_HOME > ~/.agents/skills（与 DSH skill-filesystem 一致） */
function resolveSkillsDir(opts = {}) {
	const explicit = opts.skillsDir || opts.targetSkillsDir || opts.dir;
	if (explicit && String(explicit).trim()) return path.resolve(String(explicit).trim());
	const env = opts.env || process.env;
	if (opts.agentsHome && String(opts.agentsHome).trim()) return path.join(path.resolve(String(opts.agentsHome).trim()), "skills");
	const envHome = env && env.DSH_AGENTS_HOME ? String(env.DSH_AGENTS_HOME).trim() : "";
	const root = envHome ? envHome : path.join(os.homedir(), ".agents");
	return path.join(root, "skills");
}
/** 递归列出 skill 目录内所有相对 POSIX 路径文件（忽略托管清单与 .DS_Store） */
function listRelativeFiles(dir) {
	const out = [];
	const walk = (sub, prefix) => {
		const full = sub ? path.join(dir, sub) : dir;
		const ents = fs.readdirSync(full, { withFileTypes: true });
		for (const ent of ents) {
			if (ent.name === ".datavoice-managed.json" || ent.name === ".DS_Store") continue;
			const rel = prefix ? prefix + "/" + ent.name : ent.name;
			if (ent.isDirectory()) walk(rel, rel);
			else if (ent.isFile()) out.push(rel);
		}
	};
	if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) walk("", "");
	return out.sort();
}
function readSkillFilesMap(skillDir) {
	const map = {};
	for (const rel of listRelativeFiles(skillDir)) try {
		map[rel] = fs.readFileSync(path.join(skillDir, rel), "utf8");
	} catch {}
	return map;
}
function readManagedManifest(targetSkillDir) {
	try {
		const p = path.join(targetSkillDir, MANIFEST_FILE);
		if (!fs.existsSync(p)) return null;
		const j = JSON.parse(fs.readFileSync(p, "utf8"));
		if (!j || typeof j !== "object" || j.managedBy !== "data-voice" || typeof j.files !== "object" || !j.files) return null;
		return j;
	} catch {
		return null;
	}
}
function assertSafeSkillName(name) {
	if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(name || ""))) throw new Error("非法的 skill 名称: " + name);
}
function assertSafeRelPath(rel) {
	const s = String(rel || "");
	if (!s || s.startsWith("/") || s.includes("..") || s.includes(String.fromCharCode(92))) throw new Error("非法的相对文件路径: " + rel);
}
/** 读取打包源 skills 目录（bundledSkillsDir/<name>/...） */
function listBundledSkills(bundledSkillsDir) {
	return MANAGED_SKILL_NAMES.filter((n) => {
		const p = path.join(bundledSkillsDir, n, "SKILL.md");
		return fs.existsSync(p) && fs.statSync(p).isFile();
	});
}
/**
* 生成三方哈希同步计划（纯只读，不写盘）。
* policy: "keep-local"（默认：无冲突文件正常更新，双方都改了的冲突文件保留本地并记入待决冲突） |
*         "overwrite"（放弃本地手改，覆盖为官方新版，写前自动备份） |
*         "pin-local"（以本地修改版本为准，不更新该 skill 冲突文件，并记住本次本地哈希避免重复打扰）
*/
function planSkillSync(opts) {
	const { bundledSkillsDir, pluginVersion = "unknown", policy = "keep-local", forceTakeover = false } = opts || {};
	if (!bundledSkillsDir || !fs.existsSync(bundledSkillsDir)) throw new Error("打包源 skills 目录不存在: " + bundledSkillsDir);
	if (!SYNC_POLICIES.includes(policy)) throw new Error("未知同步策略: " + policy);
	const targetSkillsDir = resolveSkillsDir(opts || {});
	const skills = [];
	for (const name of listBundledSkills(bundledSkillsDir)) {
		const bMap = readSkillFilesMap(path.join(bundledSkillsDir, name));
		const tDir = path.join(targetSkillsDir, name);
		if (!fs.existsSync(tDir)) {
			skills.push({
				name,
				exists: false,
				action: "install",
				unmanaged: false,
				filesToWrite: bMap,
				filesToRemove: [],
				conflicts: [],
				keptLocal: [],
				summary: {
					write: Object.keys(bMap).length,
					remove: 0,
					keep: 0
				}
			});
			continue;
		}
		const manifest = readManagedManifest(tDir);
		if (!manifest && !forceTakeover) {
			skills.push({
				name,
				exists: true,
				action: "blocked-unmanaged",
				unmanaged: true,
				filesToWrite: {},
				filesToRemove: [],
				conflicts: [],
				keptLocal: [],
				summary: {
					write: 0,
					remove: 0,
					keep: 0
				},
				message: "目标目录已存在但不是数说托管（无 " + MANIFEST_FILE + "），已保护不覆盖"
			});
			continue;
		}
		const tMap = readSkillFilesMap(tDir);
		const prevFiles = manifest && manifest.files || {};
		const prevPinned = manifest && manifest.pinned || {};
		const filesToWrite = {};
		const filesToRemove = [];
		const conflicts = [];
		const keptLocal = [];
		const mergedBaseline = Object.assign({}, prevFiles);
		const nextPinned = {};
		const allRel = Array.from(/* @__PURE__ */ new Set([...Object.keys(bMap), ...Object.keys(prevFiles)])).sort();
		for (const rel of allRel) {
			const bText = bMap[rel];
			const prevHash = prevFiles[rel];
			const curText = Object.prototype.hasOwnProperty.call(tMap, rel) ? tMap[rel] : void 0;
			const curHash = curText !== void 0 ? sha256Text(curText) : null;
			const bHash = bText !== void 0 ? sha256Text(bText) : void 0;
			const pinEntry = prevPinned[rel];
			const pinLocalH = pinEntry && typeof pinEntry === "object" ? pinEntry.localHash : pinEntry;
			const pinOffH = pinEntry && typeof pinEntry === "object" ? pinEntry.officialHash : void 0;
			if (pinEntry && curHash === pinLocalH && policy === "keep-local" && (pinOffH === void 0 ? prevHash === bHash : (pinOffH || void 0) === bHash)) {
				nextPinned[rel] = {
					localHash: curHash,
					officialHash: bHash === void 0 ? null : bHash
				};
				keptLocal.push(rel);
				continue;
			}
			if (bHash !== void 0 && curHash === bHash) {
				mergedBaseline[rel] = bHash;
				continue;
			}
			if (bText === void 0) {
				if (prevHash === void 0 || curHash === prevHash || curHash === null) {
					if (curHash !== null) filesToRemove.push(rel);
					delete mergedBaseline[rel];
				} else {
					conflicts.push({
						relPath: rel,
						change: "official-removed",
						currentHash: curHash,
						officialHash: null
					});
					if (policy === "overwrite") {
						filesToRemove.push(rel);
						delete mergedBaseline[rel];
					} else if (policy === "pin-local") {
						nextPinned[rel] = curHash;
						mergedBaseline[rel] = prevHash;
						keptLocal.push(rel);
					} else {
						mergedBaseline[rel] = prevHash;
						keptLocal.push(rel);
					}
				}
				continue;
			}
			if (prevHash === void 0) {
				if (curText === void 0) {
					filesToWrite[rel] = bText;
					mergedBaseline[rel] = bHash;
				} else {
					conflicts.push({
						relPath: rel,
						change: "user-created-collides-official-new",
						currentHash: curHash,
						officialHash: bHash
					});
					if (policy === "overwrite") {
						filesToWrite[rel] = bText;
						mergedBaseline[rel] = bHash;
					} else {
						if (policy === "pin-local") nextPinned[rel] = curHash;
						mergedBaseline[rel] = void 0;
						delete mergedBaseline[rel];
						keptLocal.push(rel);
					}
				}
				continue;
			}
			const localChanged = curHash !== prevHash;
			const officialChanged = bHash !== prevHash;
			if (!localChanged) {
				if (officialChanged) {
					filesToWrite[rel] = bText;
					mergedBaseline[rel] = bHash;
				}
				continue;
			}
			if (!officialChanged) {
				mergedBaseline[rel] = prevHash;
				keptLocal.push(rel);
				continue;
			}
			conflicts.push({
				relPath: rel,
				change: "both-modified",
				currentHash: curHash,
				officialHash: bHash
			});
			if (policy === "overwrite") {
				filesToWrite[rel] = bText;
				mergedBaseline[rel] = bHash;
			} else {
				if (policy === "pin-local") nextPinned[rel] = {
					localHash: curHash,
					officialHash: bHash === void 0 ? null : bHash
				};
				keptLocal.push(rel);
			}
		}
		let action = "up-to-date";
		if (conflicts.length && policy !== "overwrite") action = "conflict";
		else if (Object.keys(filesToWrite).length || filesToRemove.length) action = Object.keys(filesToWrite).length === Object.keys(bMap).length && !manifest ? "install" : "update";
		skills.push({
			name,
			exists: true,
			action,
			unmanaged: false,
			filesToWrite,
			filesToRemove,
			conflicts,
			keptLocal,
			baselineForWrite: mergedBaseline,
			pinnedForWrite: nextPinned,
			summary: {
				write: Object.keys(filesToWrite).length,
				remove: filesToRemove.length,
				keep: keptLocal.length
			}
		});
	}
	return {
		pluginVersion,
		targetSkillsDir,
		policy,
		skills
	};
}
/** 原子写文本文件（同目录临时文件 + rename），可执行脚本保持 755 */
function writeTextAtomic(filePath, content, mode) {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = filePath + ".tmp-" + process.pid + "-" + crypto.randomBytes(4).toString("hex");
	try {
		fs.writeFileSync(tmp, content, {
			encoding: "utf8",
			mode: mode || 420
		});
		fs.renameSync(tmp, filePath);
	} finally {
		try {
			if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
		} catch {}
	}
}
function backupSkillFiles(targetSkillDir, skillName, relPaths, backupRoot, stamp) {
	const backed = [];
	const root = backupRoot || defaultBackupDir();
	for (const rel of relPaths) {
		const src = path.join(targetSkillDir, rel);
		if (!fs.existsSync(src)) continue;
		const dest = path.join(root, stamp, skillName, rel);
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		fs.copyFileSync(src, dest);
		backed.push(dest);
	}
	return backed;
}
function stampNow() {
	return (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
}
/**
* 执行计划（安全写入）：自动跳过 unmanaged（除非 plan 明确 force）、备份所有将被覆盖/删除的文件、原子写、更新托管清单。
* 返回结构化结果供快照/CLI 打印。
*/
function applySkillSyncPlan(plan, opts = {}) {
	const backupRoot = opts.backupDir || defaultBackupDir();
	const stamp = opts.stamp || stampNow();
	const targetSkillsDir = plan.targetSkillsDir;
	fs.mkdirSync(targetSkillsDir, { recursive: true });
	const results = [];
	for (const s of plan.skills) {
		if (s.action === "blocked-unmanaged" || s.action === "up-to-date") {
			results.push({
				name: s.name,
				action: s.action,
				written: 0,
				removed: 0,
				conflicts: s.conflicts.length,
				unmanaged: Boolean(s.unmanaged),
				message: s.message || ""
			});
			continue;
		}
		assertSafeSkillName(s.name);
		const tDir = path.join(targetSkillsDir, s.name);
		const writeRels = Object.keys(s.filesToWrite || {});
		const removeRels = s.filesToRemove || [];
		const touched = Array.from(/* @__PURE__ */ new Set([...writeRels, ...removeRels]));
		for (const r of touched) assertSafeRelPath(r);
		const backed = backupSkillFiles(tDir, s.name, touched, backupRoot, stamp);
		if (s.exists === false || !fs.existsSync(path.join(tDir, ".datavoice-managed.json"))) {
			if (fs.existsSync(tDir) && fs.readdirSync(tDir).length) {
				const bakDir = path.join(backupRoot, stamp, s.name + ".full");
				fs.cpSync(tDir, bakDir, { recursive: true });
			}
		}
		for (const rel of writeRels) {
			const isScript = rel.startsWith("scripts/") && rel.endsWith(".mjs");
			writeTextAtomic(path.join(tDir, rel), s.filesToWrite[rel], isScript ? 493 : 420);
		}
		for (const rel of removeRels) {
			const p = path.join(tDir, rel);
			try {
				if (fs.existsSync(p)) fs.unlinkSync(p);
			} catch {}
		}
		const finalFiles = {};
		if (s.action === "install") for (const rel of Object.keys(s.filesToWrite)) finalFiles[rel] = sha256Text(s.filesToWrite[rel]);
		else {
			for (const [rel, h] of Object.entries(s.baselineForWrite || {})) if (h) finalFiles[rel] = h;
			for (const rel of removeRels) delete finalFiles[rel];
		}
		const manifest = {
			managedBy: "data-voice",
			schema: 1,
			version: plan.pluginVersion,
			updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
			files: finalFiles,
			pinned: s.pinnedForWrite || {}
		};
		writeTextAtomic(path.join(tDir, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + "\n");
		results.push({
			name: s.name,
			action: s.action,
			written: writeRels.length,
			removed: removeRels.length,
			conflicts: s.action === "conflict" || plan.policy === "keep-local" || plan.policy === "pin-local" ? (s.conflicts || []).length : 0,
			unmanaged: false,
			backedUp: backed.length > 0,
			backupDir: backed.length ? path.join(backupRoot, stamp) : null
		});
	}
	return {
		targetSkillsDir,
		stamp,
		results
	};
}
/** 便捷一站式同步（插件启动自动同步调用它） */
function syncSkills(opts) {
	if ((opts && opts.policy ? opts.policy : "keep-local") === "ai-merge") {
		const out = applySkillSyncPlan(planSkillSync(Object.assign({}, opts, { policy: "keep-local" })), opts);
		return Object.assign({}, out, { note: "ai-merge 策略不会自动覆盖本地修改，仅更新了无冲突文件；冲突项请在前端预览合并后确认写入。" });
	}
	return applySkillSyncPlan(planSkillSync(opts), opts);
}
/** 汇总当前各 Skill 的本地安装与冲突状态（供前端快照展示） */
function inspectSkillStatus(opts) {
	return planSkillSync(Object.assign({}, opts, { policy: "keep-local" })).skills.map((s) => ({
		name: s.name,
		action: s.action,
		installed: s.exists && !s.unmanaged,
		unmanaged: Boolean(s.unmanaged),
		conflicts: (s.conflicts || []).map((c) => ({
			relPath: c.relPath,
			change: c.change
		})),
		pendingWrites: Object.keys(s.filesToWrite || {}).length,
		message: s.message || ""
	}));
}
/** 卸载仅由数说托管的文件（保留用户手改过的文件与非空目录，安全清理清单与空目录） */
function uninstallManagedSkills(opts = {}) {
	const targetSkillsDir = resolveSkillsDir(opts);
	const backupRoot = opts.backupDir || defaultBackupDir();
	const stamp = stampNow();
	const removedSkills = [];
	const keptUserFiles = [];
	for (const name of MANAGED_SKILL_NAMES) {
		const tDir = path.join(targetSkillsDir, name);
		if (!fs.existsSync(tDir)) continue;
		const manifest = readManagedManifest(tDir);
		if (!manifest) continue;
		const bakDir = path.join(backupRoot, stamp, name + ".uninstall");
		fs.cpSync(tDir, bakDir, { recursive: true });
		for (const rel of listRelativeFiles(tDir)) {
			const full = path.join(tDir, rel);
			const h = sha256Text(fs.readFileSync(full, "utf8"));
			const prevH = manifest.files[rel];
			const pinH = manifest.pinned && manifest.pinned[rel];
			if (prevH && (h === prevH || h === pinH)) try {
				fs.unlinkSync(full);
			} catch {}
			else keptUserFiles.push(name + "/" + rel);
		}
		const pruneEmpty = (sub) => {
			const p = sub ? path.join(tDir, sub) : tDir;
			if (!fs.existsSync(p)) return;
			for (const ent of fs.readdirSync(p, { withFileTypes: true })) if (ent.isDirectory()) pruneEmpty(sub ? sub + "/" + ent.name : ent.name);
			if (fs.readdirSync(p).length === 0) try {
				fs.rmdirSync(p);
			} catch {}
		};
		try {
			fs.unlinkSync(path.join(tDir, MANIFEST_FILE));
		} catch {}
		pruneEmpty("");
		removedSkills.push(name);
	}
	return {
		removedSkills,
		keptUserFiles
	};
}
// src/skill-sync.ts
const PLUGIN_SKILL_VERSION = "0.4.0";
/** 定位打包内置的 skills 目录：兼容 tsdown 打包后的 lib/index.mjs（上级目录的 skills/）与源码 src/ 运行（上级目录 skills/） */
function resolveBundledSkillsDir() {
	const here = path.dirname(fileURLToPath(import.meta.url));
	const candidates = [
		path.resolve(here, "..", "skills"),
		path.resolve(here, "skills"),
		path.resolve(process.cwd(), "skills")
	];
	for (const c of candidates) if (fs.existsSync(path.join(c, "datavoice-insight", "SKILL.md"))) return c;
	return candidates[0];
}
/** 自定义目标 skills 目录归一：允许直接传 skillsDir（用户覆盖）或走默认 ~/.agents/skills */
function resolveTargetSkillsDir(customSkillsDir) {
	if (customSkillsDir && String(customSkillsDir).trim()) return path.resolve(String(customSkillsDir).trim());
	return resolveSkillsDir();
}
/** 默认安全自动同步（插件启动/开关触发）：policy="keep-local" 保留手改、只更新无冲突文件 */
function runAutoSkillSync(opts) {
	return syncSkills({
		bundledSkillsDir: resolveBundledSkillsDir(),
		targetSkillsDir: resolveTargetSkillsDir(opts?.targetSkillsDir),
		pluginVersion: PLUGIN_SKILL_VERSION,
		policy: opts?.policy || "keep-local",
		forceTakeover: Boolean(opts?.forceTakeover),
		...opts?.backupDir ? { backupDir: opts.backupDir } : {}
	});
}
/** 查询当前 Skill 安装/冲突概览（供快照推送给前端展示徽标） */
function querySkillStatus(opts) {
	const targetSkillsDir = resolveTargetSkillsDir(opts?.targetSkillsDir);
	try {
		const list = inspectSkillStatus({
			bundledSkillsDir: resolveBundledSkillsDir(),
			targetSkillsDir
		});
		return {
			targetSkillsDir,
			skills: list,
			conflictCount: list.reduce((acc, s) => acc + (s.conflicts ? s.conflicts.length : 0), 0),
			unmanagedCount: list.filter((s) => s.unmanaged).length,
			ok: true
		};
	} catch (e) {
		return {
			targetSkillsDir,
			skills: [],
			conflictCount: 0,
			unmanagedCount: 0,
			ok: false,
			error: String(e?.message || e)
		};
	}
}
/** 非 AI 冲突策略立即执行（overwrite / pin-local / keep-local / takeover） */
function applySkillPolicy(opts) {
	const plan = planSkillSync({
		bundledSkillsDir: resolveBundledSkillsDir(),
		targetSkillsDir: resolveTargetSkillsDir(opts.targetSkillsDir),
		pluginVersion: PLUGIN_SKILL_VERSION,
		policy: opts.policy,
		forceTakeover: Boolean(opts.forceTakeover)
	});
	if (Array.isArray(opts.skillNames) && opts.skillNames.length) {
		const allow = new Set(opts.skillNames.map(String));
		plan.skills = plan.skills.map((s) => allow.has(s.name) ? s : Object.assign({}, s, {
			action: "up-to-date",
			filesToWrite: {},
			filesToRemove: [],
			conflicts: []
		}));
	}
	return applySkillSyncPlan(plan, opts.backupDir ? { backupDir: opts.backupDir } : {});
}
/** 卸载托管 skill（保留手改与非托管目录） */
function runUninstallSkills(opts) {
	return uninstallManagedSkills({
		targetSkillsDir: resolveTargetSkillsDir(opts?.targetSkillsDir),
		...opts?.backupDir ? { backupDir: opts.backupDir } : {}
	});
}
const AI_PREVIEW_TTL_MS = 9e5;
const globalPreviewStore = globalThis.__dvSkillMergePreviews || /* @__PURE__ */ new Map();
globalThis.__dvSkillMergePreviews = globalPreviewStore;
function extractFrontmatterBlock(md) {
	const text = String(md || "").replace(/^\uFEFF/, "");
	if (text.startsWith("---\n") || text.startsWith("---\r\n")) {
		const lines = text.split(/\r?\n/);
		let endIdx = -1;
		for (let i = 1; i < lines.length; i++) if (lines[i].trim() === "---") {
			endIdx = i;
			break;
		}
		if (endIdx > 0) return {
			fm: lines.slice(0, endIdx + 1).join("\n"),
			body: lines.slice(endIdx + 1).join("\n").trim()
		};
	}
	return {
		fm: "",
		body: text.trim()
	};
}
function extractJsonObjectLoose(text) {
	const t = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
	try {
		return JSON.parse(t);
	} catch {}
	const i = t.indexOf("{");
	const j = t.lastIndexOf("}");
	if (i >= 0 && j > i) return JSON.parse(t.slice(i, j + 1));
	throw new Error("AI 未返回合法 JSON 合并结果，请重试或改用其他冲突策略");
}
async function callHostLlmForText(ctx, systemPrompt, userPrompt, maxTokens = 16e3) {
	const llmSvc = ctx?.get ? ctx.get("llm") : ctx?.llm;
	const dmSvc = ctx?.get ? ctx.get("agentDefaultModel") : ctx?.agentDefaultModel;
	if (!llmSvc || typeof llmSvc.stream !== "function") throw new Error("当前宿主未提供可用的模型服务（llm），无法使用 AI 合并。请选择「仅更新官方」或「保留我的修改」。");
	let sel = dmSvc && typeof dmSvc.currentSelection === "function" ? dmSvc.currentSelection() : null;
	if (!sel || !sel.provider || !sel.model) {
		if (typeof llmSvc.listProviders === "function" && typeof llmSvc.listModels === "function") for (const pv of llmSvc.listProviders() || []) try {
			const ms = await llmSvc.listModels(pv.id);
			if (ms && ms.length > 0) {
				sel = {
					provider: pv.id,
					model: ms[0].id
				};
				break;
			}
		} catch {}
	}
	if (!sel || !sel.provider || !sel.model) throw new Error("未找到可用的宿主默认模型");
	let out = "";
	const run = (async () => {
		for await (const chunk of llmSvc.stream({
			provider: sel.provider,
			model: sel.model,
			system: systemPrompt,
			messages: [{
				role: "user",
				content: [{
					type: "text",
					text: userPrompt
				}]
			}],
			temperature: .1,
			maxTokens
		})) {
			const c = chunk;
			if (c.type === "text" && typeof c.text === "string") out += c.text;
			else if (c.type === "text-delta") {
				if (c.delta && typeof c.delta.text === "string") out += c.delta.text;
				else if (typeof c.text === "string") out += c.text;
			} else if (c.type === "finish") {
				const reason = c.reason;
				if (reason?.kind === "error") throw new Error("模型调用失败：" + (reason.failure?.message || "unknown"));
			}
		}
	})();
	await Promise.race([run, new Promise((_, rej) => {
		setTimeout(() => rej(/* @__PURE__ */ new Error("AI 合并模型调用超时（180s）")), 18e4).unref?.();
	})]);
	return out;
}
/**
* 第一步：AI 生成合并预览（绝不写盘！只生成预览存内存并返回给用户查看）
* skillName 指定某个冲突 skill；不传则只处理指定 relPaths 的冲突文件。
*/
async function previewAiSkillMerge(ctx, opts) {
	const { skillName } = opts;
	if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skillName)) throw new Error("非法 skill 名称");
	const targetSkillsDir = resolveTargetSkillsDir(opts.targetSkillsDir);
	const bundledDir = path.join(resolveBundledSkillsDir(), skillName);
	const targetDir = path.join(targetSkillsDir, skillName);
	const item = planSkillSync({
		bundledSkillsDir: path.dirname(bundledDir),
		targetSkillsDir,
		policy: "keep-local",
		pluginVersion: PLUGIN_SKILL_VERSION
	}).skills.find((s) => s.name === skillName);
	if (!item) throw new Error("未找到该内置 skill: " + skillName);
	if (item.unmanaged) throw new Error("该目录不是数说托管目录（可能是你自行创建的同名目录），为防止误覆盖不支持直接 AI 合并；可先备份接管。");
	const allConflicts = item.conflicts || [];
	const targets = opts.relPaths && opts.relPaths.length ? allConflicts.filter((c) => opts.relPaths.includes(c.relPath)) : allConflicts;
	if (!targets.length) throw new Error("当前该 Skill 没有需要合并的冲突文件");
	const slice = targets.slice(0, 6);
	const officialMap = /* @__PURE__ */ new Map();
	for (const c of slice) officialMap.set(c.relPath, fs.existsSync(path.join(bundledDir, c.relPath)) ? fs.readFileSync(path.join(bundledDir, c.relPath), "utf8") : "(官方新版已删除此文件)");
	const userPayload = slice.map((c) => ({
		path: c.relPath,
		changeType: c.change,
		localContent: fs.existsSync(path.join(targetDir, c.relPath)) ? fs.readFileSync(path.join(targetDir, c.relPath), "utf8").slice(0, 3e4) : "(本地已删除)",
		officialNewContent: officialMap.get(c.relPath).slice(0, 3e4)
	}));
	const parsed = extractJsonObjectLoose(await callHostLlmForText(ctx, [
		"你是专业的方法论与提示词合并编辑。任务：把用户本地修改过的文件与官方新版本文件融合成一个更好的版本。",
		"融合规则（必须遵守）：",
		"1. 保留用户本地添加的专属经验、业务规则、阈值、案例、说明段落——除非它们与官方修复的严重错误直接矛盾；若矛盾以用户明确的个性化口径优先并在 rationale 说明。",
		"2. 吸收官方新版新增的方法、修复、更清晰表述与结构改进。",
		"3. 只返回 JSON，不要任何额外解释文字。JSON 结构：" + JSON.stringify({ files: [{
			path: "相对路径（必须与输入完全一致）",
			content: "完整文件内容（不是 diff，不要省略号）",
			rationale: "一句话说明保留了用户什么、融合了官方什么"
		}] }),
		"4. 若输入是 SKILL.md，正文部分正常合并；代码只负责重贴 YAML frontmatter，所以 content 中不要包含 --- frontmatter --- 头部（直接输出正文 Markdown 即可）。",
		"5. 若输入是 .mjs 脚本，content 必须返回完整可运行的 Node ESM 脚本（含原有 import 语句），绝不省略代码或用伪代码替代。"
	].join("\n"), JSON.stringify(userPayload), 2e4));
	if (!parsed || !Array.isArray(parsed.files)) throw new Error("AI 合并返回缺少 files 数组");
	const byPath = /* @__PURE__ */ new Map();
	for (const f of parsed.files) if (f && typeof f.path === "string" && typeof f.content === "string") byPath.set(f.path, {
		content: f.content,
		rationale: String(f.rationale || "")
	});
	const previewId = "mp_" + crypto.randomBytes(8).toString("hex");
	const record = {
		previewId,
		skillName,
		targetSkillsDir,
		createdAt: Date.now(),
		expiresAt: Date.now() + AI_PREVIEW_TTL_MS,
		files: {}
	};
	const outFiles = [];
	for (const c of slice) {
		const got = byPath.get(c.relPath);
		if (!got || got.content.trim().length < 20) continue;
		let merged = got.content;
		if (c.relPath === "SKILL.md") {
			const officialFm = extractFrontmatterBlock(officialMap.get(c.relPath) || "").fm;
			const stripped = extractFrontmatterBlock(got.content).body;
			merged = (officialFm ? officialFm + "\n\n" : "") + stripped + "\n";
		}
		if (c.relPath.endsWith(".mjs")) {
			const tmpCheck = path.join(os.tmpdir(), "dv-merge-check-" + crypto.randomBytes(4).toString("hex") + ".mjs");
			try {
				fs.writeFileSync(tmpCheck, merged, "utf8");
				const chk = spawnSync(process.execPath, ["--check", tmpCheck], {
					encoding: "utf8",
					timeout: 1e4
				});
				if (chk.status !== 0) throw new Error("AI 合并后的脚本未通过 Node 语法检查，已阻止写入：" + (chk.stderr || "").slice(0, 200));
			} finally {
				try {
					if (fs.existsSync(tmpCheck)) fs.unlinkSync(tmpCheck);
				} catch {}
			}
		}
		const curP = path.join(targetDir, c.relPath);
		const expectedLocalHash = fs.existsSync(curP) ? sha256Text(fs.readFileSync(curP, "utf8")) : null;
		const officialHash = officialMap.get(c.relPath) && officialMap.get(c.relPath) !== "(官方新版已删除此文件)" ? sha256Text(officialMap.get(c.relPath)) : null;
		record.files[c.relPath] = {
			mergedContent: merged,
			expectedLocalHash,
			officialHash,
			rationale: got.rationale
		};
		const localContent = fs.existsSync(curP) ? fs.readFileSync(curP, "utf8") : "(本地文件已被删除)";
		outFiles.push({
			relPath: c.relPath,
			localContent,
			mergedContent: merged,
			rationale: got.rationale
		});
	}
	if (!outFiles.length) throw new Error("AI 未产出可用的合并内容，请重试或换用「保留我的修改 / 仅更新官方」");
	for (const [k, v] of globalPreviewStore) if (v.expiresAt < Date.now()) globalPreviewStore.delete(k);
	globalPreviewStore.set(previewId, record);
	return {
		previewId,
		skillName,
		files: outFiles
	};
}
/**
* 第二步：用户确认后落盘（CAS 校验 + 自动备份 + 原子写 + 更新托管基线）。
*/
function applyAiSkillMerge(opts) {
	const rec = globalPreviewStore.get(opts.previewId);
	if (!rec) throw new Error("合并预览不存在或已失效，请重新生成 AI 合并预览");
	if (rec.expiresAt < Date.now()) {
		globalPreviewStore.delete(opts.previewId);
		throw new Error("合并预览已过期（15 分钟），请重新生成");
	}
	const targetDir = path.join(rec.targetSkillsDir, rec.skillName);
	const acceptSet = Array.isArray(opts.acceptPaths) && opts.acceptPaths.length ? new Set(opts.acceptPaths) : new Set(Object.keys(rec.files));
	const chosen = [];
	for (const [relPath, f] of Object.entries(rec.files)) {
		if (!acceptSet.has(relPath)) continue;
		const curP = path.join(targetDir, relPath);
		if ((fs.existsSync(curP) ? sha256Text(fs.readFileSync(curP, "utf8")) : null) !== f.expectedLocalHash) throw new Error("文件 " + relPath + " 在你预览合并期间又被修改过（CAS 保护中止）。请重新生成合并预览后再确认，避免覆盖你的最新修改。");
		chosen.push({
			relPath,
			content: f.mergedContent,
			officialHash: f.officialHash
		});
	}
	if (!chosen.length) throw new Error("未勾选任何要写入的文件");
	const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
	const backupRoot = opts.backupDir || path.join(os.homedir(), ".datavoice", "skill-backups");
	for (const c of chosen) {
		const curP = path.join(targetDir, c.relPath);
		if (fs.existsSync(curP)) {
			const dest = path.join(backupRoot, stamp, rec.skillName, c.relPath);
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.copyFileSync(curP, dest);
		}
	}
	const manifestPath = path.join(targetDir, MANIFEST_FILE);
	const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : {
		managedBy: "data-voice",
		schema: 1,
		version: PLUGIN_SKILL_VERSION,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		files: {},
		pinned: {}
	};
	manifest.files = manifest.files || {};
	if (manifest.pinned) for (const c of chosen) delete manifest.pinned[c.relPath];
	for (const c of chosen) {
		const isScript = c.relPath.startsWith("scripts/") && c.relPath.endsWith(".mjs");
		writeTextAtomic(path.join(targetDir, c.relPath), c.content, isScript ? 493 : 420);
		if (c.officialHash) manifest.files[c.relPath] = c.officialHash;
		else delete manifest.files[c.relPath];
	}
	manifest.version = PLUGIN_SKILL_VERSION;
	writeTextAtomic(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
	globalPreviewStore.delete(opts.previewId);
	return {
		ok: true,
		writtenPaths: chosen.map((c) => c.relPath),
		skillName: rec.skillName
	};
}
// src/db-discovery.ts
const execFileP$2 = promisify(execFile);
function localUser() {
	return process.env.USER || process.env.USERNAME || "postgres";
}
function pgDirs(dataDir) {
	const dirs = [];
	const walkBins = (dir, depth) => {
		if (depth < 0 || !existsSync(dir)) return;
		try {
			for (const e of readdirSync(dir, { withFileTypes: true })) {
				if (!e.isDirectory()) continue;
				const sub = path.join(dir, e.name);
				if (e.name === "bin" && existsSync(path.join(sub, "postgres"))) dirs.push(sub);
				else if (e.name !== "lib" && e.name !== "share") walkBins(sub, depth - 1);
			}
		} catch {}
	};
	walkBins(path.join(dataDir, "pg-bundle"), 4);
	for (const prefix of ["/usr/local/opt", "/opt/homebrew/opt"]) try {
		for (const d of readdirSync(prefix)) if (d.startsWith("postgresql")) walkBins(path.join(prefix, d, "bin"), 1);
	} catch {}
	const pathDirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
	for (const p of pathDirs) if (existsSync(path.join(p, "postgres"))) dirs.push(p);
	return Array.from(new Set(dirs));
}
function binIn(dirs, name) {
	for (const d of dirs) {
		const p = path.join(d, name);
		try {
			accessSync(p, constants.X_OK);
			return p;
		} catch {}
	}
	return null;
}
function tcpOpen(host, port, timeoutMs = 350) {
	return new Promise((resolve) => {
		const s = new net.Socket();
		let done = false;
		const finish = (v) => {
			if (done) return;
			done = true;
			try {
				s.destroy();
			} catch {}
			resolve(v);
		};
		s.setTimeout(timeoutMs);
		s.once("connect", () => finish(true));
		s.once("timeout", () => finish(false));
		s.once("error", () => finish(false));
		s.connect(port, host);
	});
}
async function psqlRaw(_psqlBin, user, port, db, sql, readOnly = true) {
	return queryPg({
		host: "127.0.0.1",
		port: String(port),
		user,
		database: db,
		password: process.env.PGPASSWORD || ""
	}, sql, "plain", readOnly);
}
/** 确保插件托管的本地 PG 集群在运行（有 postgres 二进制才启动）；返回端口号（未启动则 0）。 */
async function ensureLocalPgCluster(dataDir) {
	const dirs = pgDirs(dataDir);
	const initdb = binIn(dirs, "initdb");
	const pgCtl = binIn(dirs, "pg_ctl");
	if (!initdb || !pgCtl) return 0;
	const user = localUser();
	const pgdata = path.join(dataDir, "pgdata");
	const readRealPort = () => {
		try {
			const pidFile = path.join(pgdata, "postmaster.pid");
			if (!existsSync(pidFile)) return 0;
			const lines = readFileSync(pidFile, "utf8").split("\n");
			const p = Number(String(lines[3] || "").trim());
			return Number.isFinite(p) && p > 0 ? p : 0;
		} catch {
			return 0;
		}
	};
	try {
		let freshlyInitialized = false;
		let running = false;
		try {
			await execFileP$2(pgCtl, [
				"status",
				"-D",
				pgdata
			], { timeout: 5e3 });
			running = true;
		} catch {
			running = false;
		}
		if (!running) {
			const port = await tcpOpen("127.0.0.1", 5432, 300) ? 55432 : 5432;
			if (!existsSync(path.join(pgdata, "PG_VERSION"))) {
				await mkdir(pgdata, { recursive: true });
				await execFileP$2(initdb, [
					"-D",
					pgdata,
					"-U",
					user,
					"--auth=trust",
					"--encoding=UTF8",
					"--locale=C"
				], { timeout: 9e4 });
				freshlyInitialized = true;
			}
			await mkdir(dataDir, { recursive: true });
			const logFile = path.join(dataDir, "pg.log");
			await execFileP$2(pgCtl, [
				"-D",
				pgdata,
				"-l",
				logFile,
				"-o",
				"-p " + port + " -c listen_addresses=127.0.0.1 -k /tmp",
				"start",
				"-w",
				"-t",
				"25"
			], { timeout: 35e3 });
		}
		const port = readRealPort();
		if (!port) return 0;
		if (freshlyInitialized) await seedSampleDatabases(user, port).catch(() => {});
		return port;
	} catch (error) {
		try {
			process.emitWarning("[data-voice] 本地 PG 自动启动失败: " + error.message.slice(0, 200));
		} catch {}
		return 0;
	}
}
async function seedSampleDatabases(user, port) {
	const run = (db, sql) => psqlRaw("", user, port, db, sql, false);
	await run("postgres", "CREATE DATABASE sales_dw");
	await run("sales_dw", `
CREATE TABLE regions (region_id INT PRIMARY KEY, region_name TEXT, manager TEXT);
INSERT INTO regions VALUES (1,'华东','林晓'),(2,'华南','陈默'),(3,'华北','赵一鸣'),(4,'西南','何欢');
CREATE TABLE orders (order_id INT PRIMARY KEY, region_id INT, channel TEXT, category TEXT, amount NUMERIC(12,2), profit NUMERIC(12,2), order_date DATE);
INSERT INTO orders
SELECT g, (g % 4) + 1, (ARRAY['线上','门店','经销商'])[g % 3 + 1], (ARRAY['数码','家电','日用'])[g % 3 + 1],
       round((500 + (g % 37) * 123.45)::numeric, 2), round((40 + (g % 29) * 31.7)::numeric, 2),
       ('2026-10-01'::date + (g % 85)) FROM generate_series(1, 500) AS g;
CREATE VIEW monthly_sales AS SELECT to_char(order_date, 'YYYY-MM') AS month, channel, sum(amount) AS revenue, sum(profit) AS profit FROM orders GROUP BY 1, 2;
  `);
	await run("postgres", "CREATE DATABASE crm_prod");
	await run("crm_prod", `
CREATE TABLE accounts (account_id INT PRIMARY KEY, company TEXT, industry TEXT, tier TEXT, mrr NUMERIC(12,2));
INSERT INTO accounts SELECT g, '企业' || g || '集团', (ARRAY['制造','零售','金融','教育'])[g % 4 + 1], (ARRAY['标准版','专业版','旗舰版'])[g % 3 + 1], 3000 + (g % 20) * 1500 FROM generate_series(1, 80) AS g;
CREATE TABLE renewals (renewal_id INT PRIMARY KEY, account_id INT, due_date DATE, renewed BOOLEAN);
INSERT INTO renewals SELECT g, g, ('2027-01-01'::date + (g % 60)), (g % 4 <> 0) FROM generate_series(1, 80) AS g;
  `);
}
async function scanSqliteDir(dir, depth, out, budget) {
	if (depth < 0 || budget.n <= 0) return;
	let entries = [];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const e of entries) {
		if (budget.n <= 0) break;
		if (e.name.startsWith(".") || e.name === "node_modules") continue;
		const full = path.join(dir, e.name);
		if (e.isDirectory()) {
			await scanSqliteDir(full, depth - 1, out, budget);
			continue;
		}
		if (!/\.(db|sqlite|sqlite3)$/i.test(e.name)) continue;
		if (out.has(full)) continue;
		try {
			const st = statSync(full);
			if (!st.isFile() || st.size === 0) continue;
		} catch {
			continue;
		}
		budget.n--;
		const name = e.name.replace(/\.(db|sqlite|sqlite3)$/i, "");
		out.set(full, {
			id: "sqlite:" + full,
			kind: "sqlite",
			name,
			sub: full,
			params: { dbPath: full }
		});
	}
}
async function discoverLocalDatabases(dataDir, workspaceRoots = [], autoStartPg = false) {
	const home = os.homedir();
	const out = /* @__PURE__ */ new Map();
	const dirs = [
		path.join(dataDir, "local-db"),
		path.join(home, "Downloads"),
		path.join(home, "Desktop"),
		path.join(home, "Documents")
	];
	for (const w of workspaceRoots) dirs.push(w);
	const budget = { n: 40 };
	for (const d of dirs) await scanSqliteDir(d, 1, out, budget);
	const ownedPort = autoStartPg ? await ensureLocalPgCluster(dataDir) : 0;
	const psql = "";
	const user = localUser();
	const ports = Array.from(new Set([
		ownedPort || 0,
		5432,
		5433,
		55432
	].filter((p) => p > 0)));
	for (const port of ports) {
		if (!await tcpOpen("127.0.0.1", port, 300)) continue;
		try {
			const names = (await psqlRaw(psql, user, port, "postgres", "SELECT datname FROM pg_database WHERE datistemplate=false ORDER BY CASE WHEN datname='postgres' THEN 1 ELSE 0 END, datname", true)).split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("psql:"));
			for (const db of names.slice(0, 30)) {
				if (db === "postgres" && names.length > 1) continue;
				const key = "pg:127.0.0.1:" + port + "/" + db;
				out.set(key, {
					id: key,
					kind: "pg",
					name: db,
					sub: "127.0.0.1:" + port + " · PostgreSQL",
					params: {
						host: "127.0.0.1",
						port: String(port),
						user,
						database: db
					}
				});
			}
		} catch {}
	}
	for (const port of [
		3306,
		3307,
		13306
	]) {
		if (!await tcpOpen("127.0.0.1", port, 250)) continue;
		for (const u of Array.from(/* @__PURE__ */ new Set([localUser(), "root"]))) try {
			const ts = await Promise.race([mysqlAdapter.listTables({
				id: "disc",
				kind: "mysql",
				name: "disc",
				visibility: "personal",
				owner: u,
				createdAt: "",
				params: {
					host: "127.0.0.1",
					port: String(port),
					user: u
				}
			}), new Promise((_, rej) => setTimeout(() => rej(/* @__PURE__ */ new Error("timeout")), 2e3))]);
			const dbs = Array.from(new Set(ts.map((t) => String((t.tags || [])[0] || t.tableId.split(".")[0])).filter(Boolean))).slice(0, 15);
			for (const db of dbs) {
				const key = "mysql:127.0.0.1:" + port + "/" + db;
				out.set(key, {
					id: key,
					kind: "mysql",
					name: db,
					sub: "本机 MySQL · " + port,
					params: {
						host: "127.0.0.1",
						port: String(port),
						user: u,
						database: db
					}
				});
			}
			break;
		} catch {}
	}
	if (await tcpOpen("127.0.0.1", 8123, 250)) try {
		const ts = await Promise.race([clickhouseAdapter.listTables({
			id: "chd",
			kind: "clickhouse",
			name: "chd",
			visibility: "personal",
			owner: "default",
			createdAt: "",
			params: {
				host: "127.0.0.1",
				port: "8123",
				user: "default"
			}
		}), new Promise((_, rej) => setTimeout(() => rej(/* @__PURE__ */ new Error("timeout")), 2e3))]);
		const dbs = Array.from(new Set(ts.map((t) => t.tableId.split(".")[0]).filter(Boolean))).slice(0, 10);
		for (const db of dbs) {
			const key = "clickhouse:127.0.0.1:8123/" + db;
			out.set(key, {
				id: key,
				kind: "clickhouse",
				name: db,
				sub: "本机 ClickHouse · 8123",
				params: {
					host: "127.0.0.1",
					port: "8123",
					user: "default",
					database: db
				}
			});
		}
	} catch {}
	return Array.from(out.values());
}
// src/feishu-setup.ts
const execFileP$1 = promisify(execFile);
function createFeishuSetup(deps) {
	let state = {
		status: "idle",
		message: "",
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	};
	let authGen = 0;
	let pendingAfterAuth = null;
	const setState = async (patch) => {
		state = {
			...state,
			...patch,
			updatedAt: (/* @__PURE__ */ new Date()).toISOString()
		};
		await deps.publish(state);
	};
	const larkBin = () => findCli("lark-cli", "DATAVOICE_LARK_CLI");
	const runJson = async (args, timeoutMs = 3e4) => {
		const bin = larkBin();
		if (!bin) throw new Error("lark-cli 未安装");
		try {
			const { stdout } = await execFileP$1(bin, args, {
				timeout: timeoutMs,
				maxBuffer: 16777216
			});
			return JSON.parse(stdout);
		} catch (e) {
			const ex = e;
			if (ex.stdout) try {
				return JSON.parse(ex.stdout);
			} catch {}
			throw new Error(String(ex.stderr || ex.message || e).slice(0, 200));
		}
	};
	const makeQrDataUrl = async (url) => {
		const bin = larkBin();
		if (!bin) return void 0;
		try {
			const file = "lark-auth-qr.png";
			await execFileP$1(bin, [
				"auth",
				"qrcode",
				url,
				"--output",
				file
			], {
				cwd: deps.dataDir,
				timeout: 15e3
			});
			return "data:image/png;base64," + (await readFile(path.join(deps.dataDir, file))).toString("base64");
		} catch {
			return;
		}
	};
	const check = async (force = false) => {
		if (!force && (state.status === "authorizing" || state.status === "installing-cli" || state.status === "config-init")) return;
		if (!larkBin()) {
			await setState({
				status: "need-cli",
				message: "本机还没有 lark-cli（飞书官方命令行工具）",
				detail: "点击下方「一键安装」，装好后会自动进入飞书授权"
			});
			return;
		}
		try {
			const s = await runJson(["auth", "status"], 15e3);
			const userReady = !!s?.identities?.user?.available;
			const botReady = !!s?.identities?.bot?.available;
			const appId = s?.appId || "";
			const scopeApplyUrl = appId ? "https://open.feishu.cn/page/scope-apply?clientID=" + encodeURIComponent(appId) + "&scopes=sheets%3Aspreadsheet%3Aread%2Csheets%3Aspreadsheet%3Areadonly%2Cbitable%3Aapp%3Areadonly%2Cwiki%3Awiki%3Areadonly%2Cdrive%3Adrive%3Areadonly" : "";
			state.appId = appId;
			state.scopeApplyUrl = scopeApplyUrl;
			if (userReady) await setState({
				status: "ready",
				message: "飞书已授权登录，可直接读取你有权限的表格",
				qrDataUrl: void 0,
				verificationUrl: void 0,
				detail: void 0
			});
			else if (!appId && !botReady) await setState({
				status: "need-app-config",
				message: "lark-cli 尚未绑定飞书应用",
				detail: "点击「一键配置飞书应用」自动创建并绑定，无需手动填写密钥"
			});
			else await setState({
				status: "need-user-auth",
				message: "飞书个人身份未登录（授权后可读取你的知识库与个人表格）",
				qrDataUrl: void 0,
				verificationUrl: void 0,
				detail: botReady ? "机器人身份已就绪；若文档已分享给机器人也可直接读取" : void 0
			});
		} catch (e) {
			await setState({
				status: "need-app-config",
				message: "飞书应用配置尚未完成",
				detail: "点击「一键配置飞书应用」自动完成，或在文档里授权后重试"
			});
		}
	};
	const runAuthFlow = async () => {
		const myGen = ++authGen;
		await setState({
			status: "authorizing",
			message: "正在准备授权二维码…",
			detail: void 0,
			qrDataUrl: void 0
		});
		let j;
		try {
			j = await runJson([
				"auth",
				"login",
				"--scope",
				"wiki:wiki:readonly sheets:spreadsheet:read sheets:spreadsheet:readonly bitable:app:readonly drive:drive:readonly",
				"--no-wait",
				"--json"
			], 25e3);
		} catch (e) {
			await setState({
				status: "need-app-config",
				message: "发起飞书授权失败：需要先完成飞书应用配置",
				detail: String(e.message || e).slice(0, 160)
			});
			return;
		}
		if (myGen !== authGen) return;
		if (!j || !j.verification_url || !j.device_code) {
			await setState({
				status: "need-app-config",
				message: "飞书授权服务暂不可用（可能未配置应用）",
				detail: String(j?.error?.message || "").slice(0, 140)
			});
			return;
		}
		const verificationUrl = String(j.verification_url);
		const deviceCode = String(j.device_code);
		const expiresIn = Number(j.expires_in || 600);
		const qrDataUrl = await makeQrDataUrl(verificationUrl);
		await setState({
			status: "authorizing",
			message: "请用飞书 App 扫码，或在浏览器中打开授权页确认",
			detail: "授权完成后本页会自动识别文档并填入标题，无需再告诉我",
			verificationUrl,
			qrDataUrl
		});
		(async () => {
			try {
				const r = await runJson([
					"auth",
					"login",
					"--device-code",
					deviceCode,
					"--json"
				], (expiresIn + 30) * 1e3);
				if (myGen !== authGen) return;
				if (r && r.ok === false) throw new Error(String(r.error?.message || "授权未完成"));
				await setState({
					status: "checking",
					message: "授权成功！正在为你读取所有表…",
					qrDataUrl: void 0,
					verificationUrl: void 0
				});
				await check(true);
				if (deps.onAuthorized) try {
					await deps.onAuthorized();
				} catch {}
				const pending = pendingAfterAuth;
				pendingAfterAuth = null;
				if (pending && pending.kind === "resolve-link") {
					const res = await resolveLinkInfo(pending.url);
					await deps.onResolvedLink(res);
				} else if (pending && pending.kind === "create-base") await createBase(pending.name);
			} catch (e) {
				if (myGen !== authGen) return;
				await setState({
					status: "need-user-auth",
					message: "授权未完成或二维码已过期",
					detail: "点击下方「重新授权」获取新的二维码"
				});
			}
		})();
	};
	const installCli = async () => {
		++authGen;
		await setState({
			status: "installing-cli",
			message: "正在安装 lark-cli…",
			detail: "从国内 npm 镜像下载安装，通常 10~30 秒，装完自动进入授权"
		});
		const npmBin = findCli("npm") || "npm";
		try {
			await execFileP$1(npmBin, [
				"install",
				"-g",
				"lark-cli",
				"--registry=https://registry.npmmirror.com"
			], {
				timeout: 3e5,
				maxBuffer: 16777216
			});
		} catch {
			try {
				await setState({
					status: "installing-cli",
					message: "镜像源较慢，切换官方源继续安装 lark-cli…"
				});
				await execFileP$1(npmBin, [
					"install",
					"-g",
					"lark-cli"
				], {
					timeout: 3e5,
					maxBuffer: 16777216
				});
			} catch (e) {
				await setState({
					status: "error",
					message: "lark-cli 自动安装未完成",
					detail: String(e.message || e).slice(0, 180) + "；也可手动执行 npm i -g lark-cli 后点下方重试"
				});
				return;
			}
		}
		await setState({
			status: "checking",
			message: "lark-cli 安装完成，正在检查飞书配置…"
		});
		await check(true);
		if (state.status === "need-user-auth" || state.status === "ready") await runAuthFlow();
	};
	const configInit = async () => {
		const myGen = ++authGen;
		const bin = larkBin();
		if (!bin) {
			await check();
			return;
		}
		await setState({
			status: "config-init",
			message: "正在为你创建并绑定飞书应用…",
			detail: "下方按钮/二维码打开后按提示确认即可，完成后自动进入登录授权"
		});
		await new Promise((resolve) => {
			const child = spawn(bin, [
				"config",
				"init",
				"--new"
			], { cwd: deps.dataDir });
			let buf = "";
			let pushedUrl = false;
			const onChunk = (d) => {
				buf += d.toString("utf8");
				if (pushedUrl) return;
				const m = buf.match(/https?:\/\/[^\s"'<>）)]+/);
				if (m && (m[0].includes("feishu") || m[0].includes("larksuite") || m[0].includes("open"))) {
					pushedUrl = true;
					const u = m[0];
					makeQrDataUrl(u).then((qr) => setState({
						status: "config-init",
						message: "请打开链接完成飞书应用创建与授权",
						detail: "完成后会自动继续，无需回来通知",
						verificationUrl: u,
						qrDataUrl: qr
					}));
				}
			};
			child.stdout?.on("data", onChunk);
			child.stderr?.on("data", onChunk);
			const timer = setTimeout(() => {
				try {
					child.kill("SIGTERM");
				} catch {}
				resolve();
			}, 3e5);
			child.on("close", () => {
				clearTimeout(timer);
				resolve();
			});
			child.on("error", () => {
				clearTimeout(timer);
				resolve();
			});
		});
		if (myGen !== authGen) return;
		await check();
		if (state.status === "need-user-auth") await runAuthFlow();
	};
	const createBase = async (nameHint) => {
		await check(true);
		if (state.status !== "ready") {
			pendingAfterAuth = {
				kind: "create-base",
				name: nameHint
			};
			if (state.status === "need-user-auth") await runAuthFlow();
			else if (state.status === "need-app-config") await configInit();
			return;
		}
		const now = /* @__PURE__ */ new Date();
		const pad = (n) => String(n).padStart(2, "0");
		const name = nameHint && nameHint.trim() || "数说数据表 " + (now.getMonth() + 1) + "-" + now.getDate() + " " + pad(now.getHours()) + ":" + pad(now.getMinutes());
		await setState({
			status: "creating",
			message: "正在为你新建飞书多维表格《" + name + "》…"
		});
		const fields = JSON.stringify([
			{
				name: "标题",
				type: "text"
			},
			{
				name: "分类",
				type: "text"
			},
			{
				name: "数值",
				type: "number"
			}
		]);
		try {
			const bin = larkBin();
			const args = [
				"base",
				"+base-create",
				"--name",
				name,
				"--table-name",
				"数据表",
				"--fields",
				fields,
				"--as",
				"user",
				"--format",
				"json"
			];
			let r;
			try {
				const { stdout } = await execFileP$1(bin, args, {
					timeout: 45e3,
					maxBuffer: 16777216
				});
				r = JSON.parse(stdout);
			} catch (e) {
				const ex = e;
				if (ex.stdout) try {
					r = JSON.parse(ex.stdout);
				} catch {
					r = null;
				}
				if (!r) throw e;
			}
			if (r && r.ok === false) throw new Error(String(r.error?.message || "创建失败").slice(0, 160));
			const findKey = (obj, keys, depth = 0) => {
				if (!obj || typeof obj !== "object" || depth > 5) return "";
				for (const k of keys) if (typeof obj[k] === "string" && obj[k]) return obj[k];
				for (const v of Object.values(obj)) {
					const f = findKey(v, keys, depth + 1);
					if (f) return f;
				}
				return "";
			};
			const appToken = findKey(r, [
				"app_token",
				"appToken",
				"base_token"
			]);
			let url = findKey(r, ["url", "app_url"]);
			if (!url || !url.startsWith("http")) url = appToken ? "https://my.feishu.cn/base/" + appToken : "";
			if (!url) throw new Error("已创建但未解析到新表格链接");
			await setState({
				status: "ready",
				message: "已为你创建飞书多维表格《" + name + "》",
				createdUrl: url
			});
			const res = {
				url,
				ok: true,
				created: true,
				kind: "lark-base",
				title: name,
				typeLabel: "飞书多维表格",
				tableCount: 1,
				previewTables: ["数据表"],
				appToken
			};
			await deps.onResolvedLink(res);
		} catch (e) {
			await setState({
				status: "need-user-auth",
				message: "新建飞书表格暂未完成（飞书写权限需在授权页确认）",
				detail: String(e.message || e).slice(0, 140)
			});
		}
	};
	const handle = async (action, param) => {
		if (action === "check") {
			await check(true);
			return;
		}
		if (action === "install-cli") {
			await installCli();
			return;
		}
		if (action === "auth") {
			if (param) pendingAfterAuth = {
				kind: "resolve-link",
				url: param
			};
			await runAuthFlow();
			return;
		}
		if (action === "config-init") {
			await configInit();
			return;
		}
		if (action === "create-base") {
			await createBase(param || void 0);
			return;
		}
	};
	return {
		handle,
		check,
		getState: () => state
	};
}
// src/credential-controller.ts
const execFileP = promisify(execFile);
function createCredentialController(deps) {
	const testResults = {};
	let oauthFlow = {
		status: "idle",
		message: ""
	};
	let currentServer = null;
	let activeOAuthSession = null;
	const stopActiveOAuthSession = (closeServer = true) => {
		if (activeOAuthSession) {
			activeOAuthSession.cancelled = true;
			clearTimeout(activeOAuthSession.timer);
			activeOAuthSession = null;
		}
		if (closeServer && currentServer) {
			try {
				currentServer.close();
			} catch {}
			currentServer = null;
		}
	};
	let pendingResolveUrl = "";
	let running = false;
	let disposedCc = false;
	const pendingTimersCc = /* @__PURE__ */ new Set();
	const pendingQueue = [];
	let gcloudLoginInflight = false;
	let migratedOnce = false;
	let lastBqInfo = void 0;
	let lastBqDatasets;
	let lastDiscovery = null;
	let bqProbeInflight = false;
	const emitSnapshot = async () => {
		if (!lastDiscovery) return;
		const d = lastDiscovery;
		const snap = {
			hiddenDir: d.hiddenDir,
			updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
			feishu: {
				activeOptionId: d.activeFeishuId,
				options: d.feishu.map((o) => ({
					...o,
					...testResults[o.id] ? { test: testResults[o.id] } : {}
				}))
			},
			google: {
				activeOptionId: d.activeGoogleId,
				hasClientForOAuth: !!d.googleOAuthClient,
				oauthClientInfo: d.googleOAuthClient ? d.googleOAuthClient.source + "（Client ID " + d.googleOAuthClient.clientIdMasked + "）" : "未自动发现 Google OAuth Client，可手动填 client_id/secret",
				options: d.google.map((o) => ({
					...o,
					...testResults[o.id] ? { test: testResults[o.id] } : {}
				}))
			},
			cliStatus: {
				hasLarkCli: d.hasLarkCli,
				hasGwsCli: d.hasGwsCli
			},
			...lastBqInfo ? { bq: lastBqInfo } : {},
			...lastBqDatasets ? { bqDatasets: lastBqDatasets } : {},
			...oauthFlow.status !== "idle" ? { oauthFlow } : {}
		};
		await deps.publish(snap);
	};
	const refreshBqInfoBg = async () => {
		if (bqProbeInflight) return;
		bqProbeInflight = true;
		try {
			const info = await inspectBqAccess().catch(() => null);
			if (info) {
				lastBqInfo = info;
				await emitSnapshot();
			}
		} finally {
			bqProbeInflight = false;
		}
	};
	const buildAndPublish = async () => {
		if (!migratedOnce) {
			migratedOnce = true;
			await migrateToSingleGoogleFile(deps.dataDir).catch(() => {});
		}
		lastDiscovery = await discoverCredentials(deps.dataDir, false);
		await emitSnapshot();
		refreshBqInfoBg();
	};
	const testFeishuOption = async (optionId) => {
		try {
			const auth = await resolveFeishuAuth(deps.dataDir, optionId);
			if (auth.mode === "app") {
				await getFeishuTenantToken(auth.appId, auth.appSecret, auth.brand);
				return {
					ok: true,
					message: "✓ AppID/Secret 有效，已验证可获取应用访问凭证",
					checkedAt: (/* @__PURE__ */ new Date()).toISOString()
				};
			}
			const profileName = auth.mode === "profile" ? auth.profileName : void 0;
			const args = [
				...profileName ? ["--profile", profileName] : [],
				"auth",
				"status"
			];
			const { stdout } = await execFileP("lark-cli", args, {
				timeout: 1e4,
				maxBuffer: 4194304
			});
			const st = JSON.parse(stdout);
			const userOk = !!st?.identities?.user?.available;
			const botOk = !!st?.identities?.bot?.available;
			return {
				ok: userOk || botOk,
				message: userOk ? "✓ lark-cli profile 可用，用户身份已登录" : botOk ? "✓ 机器人身份可用（用户身份未登录）" : "profile 已配置但身份未登录",
				checkedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
		} catch (e) {
			return {
				ok: false,
				message: String(e?.message || e).slice(0, 160),
				checkedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
		}
	};
	const testGoogleOption = async (optionId) => {
		try {
			const auth = await resolveGoogleAuth(deps.dataDir, optionId);
			if (auth.mode === "oauth-client-only") return {
				ok: true,
				message: "已读取 OAuth 客户端配置（client_id/secret），点「一键授权 Google Sheets」获取表格 token",
				checkedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
			if (auth.mode === "default") return {
				ok: false,
				message: "当前使用默认通道（gws/公开链接），未绑定独立凭据",
				checkedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
			const tk = await getGoogleAccessToken(deps.dataDir, optionId);
			if (tk.apiKey) return {
				ok: true,
				message: "API Key 已读取（具体表格是否可读取决于该 Key 所在项目是否开通 Sheets API）",
				checkedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
			if (tk.accessToken) {
				const r = await fetch("https://oauth2.googleapis.com/tokeninfo?access_token=" + encodeURIComponent(tk.accessToken), { signal: AbortSignal.timeout(1e4) });
				const info = await r.json().catch(() => ({}));
				if (!r.ok) return {
					ok: false,
					message: "Access Token 无效或已过期：" + String(info.error_description || info.error || "").slice(0, 80),
					checkedAt: (/* @__PURE__ */ new Date()).toISOString()
				};
				const sc = String(info.scope || tk.scope || "");
				const hasSheets = sc.includes("spreadsheets") || sc.includes("auth/drive");
				return {
					ok: hasSheets,
					message: hasSheets ? "✓ Token 有效且含表格读取权限（有效期约 " + Math.round(Number(info.expires_in || 0) / 60) + " 分钟，自动刷新）" : "✗ Token 有效但缺 Sheets 权限（当前仅：" + sc.split(" ").map((x) => x.split("/").pop()).slice(0, 3).join(", ") + "）——建议点「一键授权 Google Sheets」",
					checkedAt: (/* @__PURE__ */ new Date()).toISOString()
				};
			}
			return {
				ok: false,
				message: "未能获取访问凭证",
				checkedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
		} catch (e) {
			return {
				ok: false,
				message: String(e?.message || e).slice(0, 180),
				checkedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
		}
	};
	const testAndPublish = async (platform, optionId) => {
		if (!optionId) return;
		const r = platform === "feishu" ? await testFeishuOption(optionId) : await testGoogleOption(optionId);
		testResults[optionId] = r;
		await buildAndPublish();
	};
	const makeId = (prefix) => prefix + "-" + Date.now().toString(36) + crypto.randomBytes(2).toString("hex");
	const handleOne = async (raw) => {
		let cmd = {};
		try {
			cmd = JSON.parse(raw);
		} catch {
			return;
		}
		const action = String(cmd.action || "");
		const dir = deps.dataDir || getCredentialsDataDir();
		if (action === "refresh" || action === "test-all") {
			await buildAndPublish();
			const d = await discoverCredentials(dir, true);
			if (action === "test-all") {
				await testAndPublish("feishu", d.activeFeishuId);
				await testAndPublish("google", d.activeGoogleId);
			}
			return;
		}
		if (action === "test") {
			await testAndPublish(cmd.platform === "feishu" ? "feishu" : "google", String(cmd.optionId || ""));
			return;
		}
		if (action === "select") {
			const platform = cmd.platform === "feishu" ? "feishu" : "google";
			const optionId = String(cmd.optionId || "");
			await saveAuthSettings(dir, platform === "feishu" ? { feishuOptionId: optionId } : { googleOptionId: optionId });
			clearTokenCaches();
			clearBqCache();
			await buildAndPublish();
			testAndPublish(platform, optionId).catch(() => {});
			await deps.onCredentialChanged(platform).catch(() => {});
			return;
		}
		if (action === "save-feishu-app") {
			const appId = String(cmd.appId || "").trim();
			const appSecret = String(cmd.appSecret || "").trim();
			if (!appId || !appSecret) throw new Error("请填写 AppID 与 App Secret");
			const id = makeId("fei");
			await writeSecretJson(path.join(getHiddenCredDir(dir), "feishu", id + ".json"), {
				id,
				label: String(cmd.label || "").trim() || "飞书应用 " + maskSecret(appId),
				appId,
				appSecret,
				brand: String(cmd.brand || "feishu"),
				createdAt: (/* @__PURE__ */ new Date()).toISOString()
			});
			await saveAuthSettings(dir, { feishuOptionId: id });
			clearTokenCaches();
			clearBqCache();
			await buildAndPublish();
			testAndPublish("feishu", id).catch(() => {});
			await deps.onCredentialChanged("feishu");
			return;
		}
		if (action === "save-google-token") {
			const kind = String(cmd.kind || "access-token");
			const id = makeId("goo");
			let rec;
			if (kind === "api-key") {
				if (!cmd.apiKey) throw new Error("请填写 API Key");
				rec = {
					id,
					kind: "api-key",
					label: String(cmd.label || "API Key " + maskSecret(cmd.apiKey)),
					apiKey: String(cmd.apiKey).trim(),
					createdAt: (/* @__PURE__ */ new Date()).toISOString()
				};
			} else if (kind === "oauth") {
				if (!cmd.refreshToken || !cmd.clientId || !cmd.clientSecret) throw new Error("OAuth 凭据需要 client_id、client_secret 与 refresh_token");
				rec = {
					id,
					kind: "oauth",
					label: String(cmd.label || "Google OAuth token"),
					client_id: String(cmd.clientId).trim(),
					client_secret: String(cmd.clientSecret).trim(),
					refresh_token: String(cmd.refreshToken).trim(),
					scopes: [],
					createdAt: (/* @__PURE__ */ new Date()).toISOString()
				};
			} else {
				if (!cmd.accessToken) throw new Error("请填写 Access Token");
				rec = {
					id,
					kind: "access-token",
					label: String(cmd.label || "Access Token"),
					access_token: String(cmd.accessToken).trim(),
					createdAt: (/* @__PURE__ */ new Date()).toISOString()
				};
			}
			await writeSecretJson(path.join(getHiddenCredDir(dir), "google", id + ".json"), rec);
			await saveAuthSettings(dir, { googleOptionId: id });
			clearTokenCaches();
			clearBqCache();
			await buildAndPublish();
			testAndPublish("google", id).catch(() => {});
			await deps.onCredentialChanged("google");
			return;
		}
		if (action === "import-file") {
			const pendingUrlResolve = String(cmd.urlToResolve || "").trim();
			const platform = cmd.platform === "feishu" ? "feishu" : "google";
			const filePath = String(cmd.filePath || "").trim().replace(/^~\//, process.env.HOME + "/");
			const mode = cmd.mode === "reference" ? "reference" : "import";
			const km = cmd.keyMap && typeof cmd.keyMap === "object" ? cmd.keyMap : void 0;
			const label = String(cmd.label || "").trim() || path.basename(filePath);
			if (!existsSync(filePath)) throw new Error("文件不存在：" + filePath);
			const obj = readCredentialFileSync(filePath);
			const id = makeId(platform === "feishu" ? "fei" : "goo");
			if (mode === "reference") {
				if (platform === "feishu") extractFeishuFromObj(obj, km);
				else extractGoogleFromObj(obj, km);
				await saveExternalRef(dir, {
					id,
					platform,
					label,
					filePath,
					mode: "reference",
					...km ? { keyMap: km } : {},
					createdAt: (/* @__PURE__ */ new Date()).toISOString()
				});
				await saveAuthSettings(dir, platform === "feishu" ? { feishuOptionId: id } : { googleOptionId: id });
			} else if (platform === "feishu") {
				const fe = extractFeishuFromObj(obj, km);
				await writeSecretJson(path.join(getHiddenCredDir(dir), "feishu", id + ".json"), {
					id,
					label,
					appId: fe.appId,
					appSecret: fe.appSecret,
					brand: fe.brand,
					createdAt: (/* @__PURE__ */ new Date()).toISOString()
				});
				await saveAuthSettings(dir, { feishuOptionId: id });
			} else {
				const ex = extractGoogleFromObj(obj, km);
				if (ex.kind === "oauth-client") {
					await writeSecretJson(path.join(getHiddenCredDir(dir), "google", id + ".json"), {
						id,
						label,
						kind: "oauth-client",
						client_id: ex.client_id,
						client_secret: ex.client_secret,
						createdAt: (/* @__PURE__ */ new Date()).toISOString()
					});
					await buildAndPublish();
					oauthFlow = {
						status: "idle",
						message: "已保存 OAuth 客户端配置到隐藏目录（该文件不含 refresh_token），正在为你发起 Google Sheets 授权…"
					};
					await buildAndPublish();
					handleOne(JSON.stringify({
						action: "start-google-oauth",
						clientId: ex.client_id,
						clientSecret: ex.client_secret,
						label,
						...pendingUrlResolve ? { urlToResolve: pendingUrlResolve } : {}
					})).catch(() => {});
					return;
				}
				await writeSecretJson(path.join(getHiddenCredDir(dir), "google", id + ".json"), {
					...ex,
					id,
					label,
					createdAt: (/* @__PURE__ */ new Date()).toISOString()
				});
				await saveAuthSettings(dir, { googleOptionId: id });
			}
			clearTokenCaches();
			clearBqCache();
			await buildAndPublish();
			testAndPublish(platform, id).catch(() => {});
			await deps.onCredentialChanged(platform);
			if (pendingUrlResolve && deps.resolveLink && deps.onResolvedLink) try {
				const lr = await deps.resolveLink(pendingUrlResolve);
				await deps.onResolvedLink(lr);
			} catch {}
			return;
		}
		if (cmd.action === "bq-select-account") {
			await saveAuthSettings(dir, { bqGoogleOptionId: String(cmd.optionId || "gcloud-adc:default").trim() || "gcloud-adc:default" });
			clearTokenCaches();
			clearBqCache();
			lastBqDatasets = void 0;
			await buildAndPublish();
			return;
		}
		if (cmd.action === "bq-list-datasets") {
			const pj = String(cmd.projectId || "").trim();
			if (pj) {
				try {
					lastBqDatasets = {
						projectId: pj,
						datasets: await listBqDatasets(pj, cmd.optionId ? String(cmd.optionId) : void 0),
						updatedAt: (/* @__PURE__ */ new Date()).toISOString()
					};
				} catch {
					lastBqDatasets = {
						projectId: pj,
						datasets: [],
						updatedAt: (/* @__PURE__ */ new Date()).toISOString()
					};
				}
				await emitSnapshot();
			}
			return;
		}
		if (action === "gcloud-login") {
			if (gcloudLoginInflight) return;
			gcloudLoginInflight = true;
			oauthFlow = {
				status: "authorizing",
				purpose: "gcloud",
				message: "正在打开浏览器执行 gcloud auth login，请完成 Google 账号登录…"
			};
			await buildAndPublish();
			try {
				await execFileP(findGcloudBin() || "gcloud", [
					"auth",
					"login",
					"--update-adc"
				], { timeout: 18e4 });
				clearTokenCaches();
				clearBqCache();
				oauthFlow = {
					status: "success",
					purpose: "gcloud",
					message: "✓ gcloud 登录成功（ADC 已更新），现在可以直接免授权读取 BigQuery"
				};
				await buildAndPublish();
			} catch (e) {
				oauthFlow = {
					status: "error",
					purpose: "gcloud",
					message: "gcloud 登录未完成：" + String(e?.message || e).slice(0, 140)
				};
				await buildAndPublish();
			} finally {
				gcloudLoginInflight = false;
			}
			return;
		}
		if (action === "clear-oauth-state") {
			stopActiveOAuthSession(true);
			oauthFlow = {
				status: "idle",
				message: ""
			};
			await buildAndPublish();
			return;
		}
		if (action === "complete-google-oauth") {
			let parsed;
			try {
				parsed = parseOAuthCallbackInput(String(cmd.callbackUrl || ""));
			} catch (e) {
				oauthFlow = {
					status: "error",
					purpose: activeOAuthSession ? activeOAuthSession.purpose : "bigquery",
					message: String(e?.message || e)
				};
				await buildAndPublish();
				return;
			}
			if (parsed.error) {
				oauthFlow = {
					status: "error",
					purpose: activeOAuthSession ? activeOAuthSession.purpose : "bigquery",
					message: "Google 授权未完成：" + parsed.error
				};
				await buildAndPublish();
				return;
			}
			const sess = activeOAuthSession;
			if (!sess || sess.cancelled) {
				if (oauthFlow.status === "success") return;
				oauthFlow = {
					status: "error",
					purpose: "bigquery",
					message: "当前没有正在等待中的 Google 授权会话（可能已超时或已处理完成）。请重新点击「授权」按钮获取最新链接后再粘贴。"
				};
				await buildAndPublish();
				return;
			}
			if (parsed.state && parsed.state !== sess.stateParam) {
				oauthFlow = {
					status: "error",
					purpose: sess.purpose,
					message: "粘贴链接的 state 与当前授权会话不一致（可能是旧授权链接）。请重新点击「授权」获取最新链接后重新登录粘贴。"
				};
				await buildAndPublish();
				return;
			}
			if (!parsed.code) {
				oauthFlow = {
					status: "error",
					purpose: sess.purpose,
					message: "粘贴的内容里未找到 code= 参数，请复制浏览器地址栏中的完整网址后重试（当前授权仍在等待中）。"
				};
				await buildAndPublish();
				return;
			}
			oauthFlow = {
				status: "authorizing",
				purpose: sess.purpose,
				message: "正在用回调授权码换取 Google 凭据…"
			};
			await buildAndPublish();
			await sess.complete(parsed.code);
			return;
		}
		if (action === "save-google-service-account") {
			let rawObj;
			try {
				if (typeof cmd.json === "string") rawObj = JSON.parse(cmd.json);
				else if (cmd.json && typeof cmd.json === "object") rawObj = cmd.json;
				else rawObj = {};
			} catch {
				oauthFlow = {
					status: "error",
					purpose: "bigquery",
					message: "服务账号 JSON 格式解析失败：请粘贴 Google Cloud 下载的完整 JSON 密钥文件内容（首字符应为 { ）"
				};
				await buildAndPublish();
				return;
			}
			let ex;
			try {
				ex = extractGoogleFromObj(rawObj);
			} catch (e) {
				oauthFlow = {
					status: "error",
					purpose: "bigquery",
					message: String(e?.message || e)
				};
				await buildAndPublish();
				return;
			}
			if (ex.kind !== "service_account" || !ex.client_email || !ex.private_key) {
				oauthFlow = {
					status: "error",
					purpose: "bigquery",
					message: "该 JSON 不是服务账号密钥（需包含 type: service_account、client_email 与 private_key）"
				};
				await buildAndPublish();
				return;
			}
			oauthFlow = {
				status: "authorizing",
				purpose: "bigquery",
				message: "正在验证服务账号 BigQuery 读取权限…"
			};
			await buildAndPublish();
			try {
				const assertion = buildServiceAccountJwt(ex.client_email, ex.private_key, GOOGLE_SCOPE_BQ);
				const cr = await curlJson("POST", "https://oauth2.googleapis.com/token", {
					headers: { "Content-Type": "application/x-www-form-urlencoded" },
					body: new URLSearchParams({
						grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
						assertion
					}).toString(),
					timeoutSec: 20
				});
				const tj = cr.data || {};
				if (cr.status < 200 || cr.status >= 300 || !tj.access_token) throw new Error(String(tj.error_description || tj.error || "HTTP " + cr.status).slice(0, 160));
				const email = ex.client_email;
				let id = "";
				try {
					const gDir = path.join(getHiddenCredDir(dir), "google");
					for (const fn of await readdir(gDir).catch(() => [])) {
						if (!fn.endsWith(".json")) continue;
						const prev = JSON.parse(await readFile(path.join(gDir, fn), "utf8").catch(() => "{}"));
						if ((prev.kind === "service_account" || prev.client_email && prev.private_key) && prev.client_email === email) {
							id = String(prev.id || fn.replace(".json", ""));
							break;
						}
					}
				} catch {}
				if (!id) id = makeId("goo");
				await writeSecretJson(path.join(getHiddenCredDir(dir), "google", id + ".json"), {
					id,
					kind: "service_account",
					label: "服务账号 " + email,
					client_email: email,
					private_key: ex.private_key,
					scopes: [GOOGLE_SCOPE_BQ],
					createdAt: (/* @__PURE__ */ new Date()).toISOString()
				});
				await saveAuthSettings(dir, { bqGoogleOptionId: id });
				clearTokenCaches();
				clearBqCache();
				lastBqDatasets = void 0;
				await getGoogleAccessToken(dir, id, { purpose: "bigquery" }).catch(() => null);
				const info = await inspectBqAccess().catch(() => null);
				if (info) lastBqInfo = info;
				oauthFlow = {
					status: "success",
					purpose: "bigquery",
					message: "✓ 服务账号验证成功并已启用 BigQuery 只读权限（免浏览器授权）：" + email
				};
				await buildAndPublish();
				await deps.onCredentialChanged("google").catch(() => {});
			} catch (e) {
				oauthFlow = {
					status: "error",
					purpose: "bigquery",
					message: "服务账号 BigQuery 权限验证未通过：" + String(e?.message || e).slice(0, 200) + "（请确认该服务账号已在对应 GCP 项目被授予 BigQuery User / Viewer 读取角色）"
				};
				await buildAndPublish();
			}
			return;
		}
		if (action === "start-google-oauth") {
			stopActiveOAuthSession(true);
			let clientId = String(cmd.clientId || "").trim();
			let clientSecret = String(cmd.clientSecret || "").trim();
			if (!clientId || !clientSecret) try {
				const sel = await resolveGoogleAuth(dir);
				if (sel.mode === "oauth" || sel.mode === "oauth-client-only") {
					clientId = clientId || sel.clientId;
					clientSecret = clientSecret || sel.clientSecret;
				}
			} catch {}
			const gwsCs = path.join(process.env.HOME || "", ".config", "gws", "client_secret.json");
			if ((!clientId || !clientSecret) && existsSync(gwsCs)) try {
				const cs = JSON.parse(await readFile(gwsCs, "utf8"));
				const n = cs.installed || cs.web || cs;
				clientId = clientId || n.client_id || "";
				clientSecret = clientSecret || n.client_secret || "";
			} catch {}
			if (!clientId || !clientSecret) {
				const adcP = path.join(process.env.HOME || "", ".config", "gcloud", "application_default_credentials.json");
				if (existsSync(adcP)) try {
					const ad = JSON.parse(await readFile(adcP, "utf8"));
					clientId = clientId || ad.client_id || "";
					clientSecret = clientSecret || ad.client_secret || "";
				} catch {}
			}
			if (!clientId || !clientSecret) {
				const sh = readShellEnv();
				clientId = clientId || sh.vars.GOOGLE_OAUTH_CLIENT_ID || "";
				clientSecret = clientSecret || sh.vars.GOOGLE_OAUTH_CLIENT_SECRET || "";
			}
			if (!clientId || !clientSecret) {
				oauthFlow = {
					status: "error",
					purpose: cmd.purpose === "bigquery" ? "bigquery" : "sheets",
					message: "未找到可用的 Google OAuth Client ID / Secret（若只想读取 BigQuery 且本机有 gcloud/服务账号，可优先使用上方「使用服务账号 JSON 直连」免浏览器方式；若坚持用 OAuth，请在下方手动填写 client_id 和 client_secret，或导入 client_secret.json 文件）"
				};
				await buildAndPublish();
				return;
			}
			pendingResolveUrl = String(cmd.urlToResolve || "").trim();
			const purpose = cmd.purpose === "bigquery" ? "bigquery" : "sheets";
			const isNewAcc = cmd.newAccount === true;
			let finalScopes = (Array.isArray(cmd.scopes) && cmd.scopes.length ? cmd.scopes.map((x) => String(x)) : purpose === "bigquery" ? [GOOGLE_SCOPE_BQ] : [GOOGLE_SCOPE_SHEETS]).slice();
			if (!isNewAcc && cmd.keepExistingScopes !== false) try {
				const st = await loadAuthSettings(dir).catch(() => ({}));
				const targetOpt = st.bqGoogleOptionId && st.bqGoogleOptionId !== "gcloud-adc:default" ? st.bqGoogleOptionId : MAIN_GOOGLE_ID;
				const targetFile = path.join(getHiddenCredDir(dir), "google", targetOpt + ".json");
				if (existsSync(targetFile)) {
					const rec = JSON.parse(await readFile(targetFile, "utf8"));
					const ex = Array.isArray(rec.scopes) ? rec.scopes.map(String) : [];
					for (const s2 of ex) if (!finalScopes.includes(s2)) finalScopes.push(s2);
				}
			} catch {}
			const labelAuto = isNewAcc ? "新增 BigQuery 账号授权" : purpose === "bigquery" ? "Google 授权（BigQuery）" : String(cmd.label || "Google Sheets 账号授权");
			await runLoopbackOAuth(clientId, clientSecret, labelAuto, dir, finalScopes, purpose, { newAccount: isNewAcc });
			return;
		}
	};
	const runLoopbackOAuth = async (clientId, clientSecret, _label, dir, scopeList, purpose, opts) => {
		const scope = scopeList.join(" ");
		const stateParam = crypto.randomBytes(16).toString("hex");
		const server = http.createServer();
		currentServer = server;
		const session = {
			stateParam,
			redirectUri: "",
			purpose,
			timer: setTimeout(() => {}),
			inflight: null,
			completed: false,
			cancelled: false,
			complete: async () => {}
		};
		const cleanupSession = (closeSrv) => {
			clearTimeout(session.timer);
			if (activeOAuthSession === session) activeOAuthSession = null;
			if (closeSrv) {
				try {
					server.close();
				} catch {}
				if (currentServer === server) currentServer = null;
			}
		};
		session.complete = (code, errParam) => {
			if (session.cancelled || session.completed || disposedCc) return Promise.resolve();
			if (session.inflight) return session.inflight;
			session.inflight = (async () => {
				if (!code || errParam) {
					session.completed = true;
					oauthFlow = {
						status: "error",
						purpose,
						message: "Google 授权被取消或失败：" + (errParam || "未返回授权码")
					};
					await buildAndPublish();
					cleanupSession(true);
					return;
				}
				let tk;
				try {
					tk = await exchangeGoogleCode(clientId, clientSecret, code, session.redirectUri);
				} catch (e) {
					oauthFlow = {
						status: "error",
						purpose,
						message: "换取 Google token 失败：" + String(e?.message || e).slice(0, 160) + "（请确认粘贴的是刚完成授权的完整最新网址；若链接已过期请重新点「授权」）"
					};
					await buildAndPublish();
					return;
				}
				if (session.cancelled || session.completed) return;
				session.completed = true;
				clearTimeout(session.timer);
				if (opts && opts.newAccount) {
					let email = "";
					try {
						const ui = await curlJson("GET", "https://www.googleapis.com/oauth2/v2/userinfo", {
							headers: { Authorization: "Bearer " + tk.access_token },
							timeoutSec: 12
						});
						email = String(ui.data && ui.data.email || "");
					} catch {}
					const saved = await upsertGoogleCredentialByEmail(dir, email || "bq-acc-" + Date.now(), {
						client_id: clientId,
						client_secret: clientSecret,
						...tk.refresh_token ? { refresh_token: tk.refresh_token } : {},
						access_token: tk.access_token,
						expiry_date: Date.now() + Number(tk.expires_in || 3600) * 1e3,
						scopes: scopeList
					});
					await saveAuthSettings(dir, { bqGoogleOptionId: saved.id });
					clearTokenCaches();
					clearBqCache();
					testResults[saved.id] = {
						ok: true,
						message: "✓ BigQuery 账号已添加" + (email ? "（" + email + "）" : "") + "并切换为当前 BQ 账号",
						checkedAt: (/* @__PURE__ */ new Date()).toISOString()
					};
				} else if (purpose === "bigquery") {
					let email = "";
					try {
						const ui = await curlJson("GET", "https://www.googleapis.com/oauth2/v2/userinfo", {
							headers: { Authorization: "Bearer " + tk.access_token },
							timeoutSec: 10
						});
						email = String(ui.data && ui.data.email || "");
					} catch {}
					const st = await loadAuthSettings(dir).catch(() => ({}));
					if (st.bqGoogleOptionId && st.bqGoogleOptionId !== "gcloud-adc:default" && st.bqGoogleOptionId !== "google-account") await saveAuthSettings(dir, { bqGoogleOptionId: (await upsertGoogleCredentialByEmail(dir, email, {
						client_id: clientId,
						client_secret: clientSecret,
						...tk.refresh_token ? { refresh_token: tk.refresh_token } : {},
						access_token: tk.access_token,
						expiry_date: Date.now() + Number(tk.expires_in || 3600) * 1e3,
						scopes: scopeList
					})).id });
					else {
						await mergeAndSaveMainGoogle(dir, {
							client_id: clientId,
							client_secret: clientSecret,
							...tk.refresh_token ? { refresh_token: tk.refresh_token } : {},
							...email ? { email } : {},
							access_token: tk.access_token,
							expiry_date: Date.now() + Number(tk.expires_in || 3600) * 1e3,
							scopes: scopeList
						}, true);
						await saveAuthSettings(dir, { bqGoogleOptionId: MAIN_GOOGLE_ID });
					}
					clearTokenCaches();
					clearBqCache();
					testResults[MAIN_GOOGLE_ID] = {
						ok: true,
						message: "✓ BigQuery 读取权限已增量合并到凭据文件",
						checkedAt: (/* @__PURE__ */ new Date()).toISOString()
					};
				} else {
					await mergeAndSaveMainGoogle(dir, {
						client_id: clientId,
						client_secret: clientSecret,
						...tk.refresh_token ? { refresh_token: tk.refresh_token } : {},
						access_token: tk.access_token,
						expiry_date: Date.now() + Number(tk.expires_in || 3600) * 1e3,
						scopes: scopeList
					}, true);
					clearTokenCaches();
					clearBqCache();
					testResults[MAIN_GOOGLE_ID] = {
						ok: true,
						message: "✓ Google 授权成功（权限合并保存到隐藏目录单一文件，自动续期）",
						checkedAt: (/* @__PURE__ */ new Date()).toISOString()
					};
				}
				oauthFlow = {
					status: "success",
					purpose,
					message: purpose === "bigquery" ? "✓ BigQuery Google 账号授权成功！凭据已安全保存，正在自动加载项目与表…" : "✓ Google 授权成功！凭据已原地保存到隐藏目录单一文件，正在自动读取…"
				};
				await buildAndPublish();
				cleanupSession(true);
				if (pendingResolveUrl && deps.resolveLink && deps.onResolvedLink) {
					const targetUrl = pendingResolveUrl;
					try {
						const lr = await deps.resolveLink(targetUrl);
						await deps.onResolvedLink(lr);
					} catch {}
				}
				await deps.onCredentialChanged("google").catch(() => {});
			})().then(() => {
				session.inflight = null;
			}, (e) => {
				session.inflight = null;
				oauthFlow = {
					status: "error",
					purpose,
					message: "授权回调处理异常：" + String(e?.message || e).slice(0, 140)
				};
				buildAndPublish().catch(() => {});
			});
			return session.inflight;
		};
		session.timer = setTimeout(() => {
			if (session.cancelled || session.completed || disposedCc) return;
			session.completed = true;
			oauthFlow = {
				status: "error",
				purpose,
				message: "Google 授权等待超时（5 分钟内未完成），请重新点击「授权」获取新链接"
			};
			buildAndPublish().catch(() => {});
			cleanupSession(true);
		}, 3e5);
		try {
			session.timer.unref?.();
		} catch {}
		activeOAuthSession = session;
		server.on("request", (req, res) => {
			(async () => {
				try {
					const u = new URL(String(req.url || "/"), "http://127.0.0.1");
					if (u.pathname !== "/oauth2callback") {
						res.writeHead(404);
						res.end("not found");
						return;
					}
					if (u.searchParams.get("state") !== session.stateParam) {
						res.writeHead(400);
						res.end("invalid state");
						return;
					}
					await session.complete(u.searchParams.get("code") || "", u.searchParams.get("error") || void 0);
					res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
					if (oauthFlow.status === "success") res.end("<meta charset=utf-8><h3>授权成功，Google 凭据已保存</h3><p>你可以关闭此页面回到数说面板。</p>");
					else res.end("<meta charset=utf-8><h3>本次回调未完成，请回数说面板查看原因或重新操作</h3>");
				} catch {
					try {
						res.writeHead(200);
						res.end("ok");
					} catch {}
				}
			})();
		});
		const tryListen = (port) => new Promise((resolve) => {
			const onErr = () => {
				resolve(false);
			};
			server.once("error", onErr);
			server.listen(port, "127.0.0.1", () => {
				server.off("error", onErr);
				resolve(true);
			});
		});
		if (!await tryListen(19876)) await tryListen(0);
		const addr = server.address();
		session.redirectUri = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/oauth2callback";
		const authUrl = "https://accounts.google.com/o/oauth2/v2/auth?client_id=" + encodeURIComponent(clientId) + "&redirect_uri=" + encodeURIComponent(session.redirectUri) + "&response_type=code&scope=" + encodeURIComponent(scope) + "&access_type=offline&prompt=" + encodeURIComponent(opts && opts.newAccount ? "consent select_account" : "consent") + (opts && opts.newAccount ? "" : "&include_granted_scopes=true") + "&state=" + encodeURIComponent(stateParam);
		let qrDataUrl;
		try {
			const qrFile = path.join(dir, "google-oauth-qr.png");
			await execFileP("lark-cli", [
				"auth",
				"qrcode",
				authUrl,
				"--output",
				qrFile
			], { timeout: 1e4 });
			qrDataUrl = "data:image/png;base64," + (await readFile(qrFile)).toString("base64");
		} catch {}
		oauthFlow = {
			status: "authorizing",
			purpose,
			verificationUrl: authUrl,
			...qrDataUrl ? { qrDataUrl } : {},
			message: "请在浏览器打开授权链接完成 Google 登录。若你在远程服务器访问数说、授权后页面打不开 127.0.0.1，请复制浏览器地址栏的完整网址粘贴到下方即可。"
		};
		await buildAndPublish();
		try {
			if (process.platform === "darwin") execFile("open", [authUrl], { timeout: 8e3 }, () => {}).unref?.();
		} catch {}
	};
	const handle = async (raw) => {
		if (disposedCc) return;
		if (running) {
			if (pendingQueue.length < 50) pendingQueue.push(raw);
			return;
		}
		running = true;
		try {
			await handleOne(raw);
		} catch (e) {
			oauthFlow = {
				status: "error",
				purpose: activeOAuthSession ? activeOAuthSession.purpose : oauthFlow.purpose || (/bigquery/i.test(raw) ? "bigquery" : "sheets"),
				message: "操作未完成：" + String(e?.message || e).slice(0, 160)
			};
			await buildAndPublish().catch(() => {});
		} finally {
			running = false;
			const next = pendingQueue.shift();
			if (next && !disposedCc) {
				const t = setTimeout(() => {
					pendingTimersCc.delete(t);
					if (!disposedCc) handle(next).catch(() => {});
				}, 100);
				pendingTimersCc.add(t);
				try {
					t.unref?.();
				} catch {}
			}
		}
	};
	const dispose = () => {
		disposedCc = true;
		pendingQueue.length = 0;
		for (const t of pendingTimersCc) clearTimeout(t);
		pendingTimersCc.clear();
		stopActiveOAuthSession(true);
	};
	return {
		handle,
		buildAndPublish,
		dispose
	};
}
// src/trace-backtrack.ts
const EXPLORE_TOOLS = /* @__PURE__ */ new Set([
	"datavoice_profile_overviews",
	"datavoice_list_tables",
	"datavoice_list_sources"
]);
function extractTablesFromSql(sql) {
	const out = [];
	const re = /\b(?:FROM|JOIN)\s+["'`\[]?([A-Za-z0-9_\u4e00-\u9fa5.]+)["'`\]]?/gi;
	let m = null;
	while ((m = re.exec(String(sql || ""))) !== null) {
		const parts = String(m[1] || "").replace(/["'`\[\]]/g, "").split(".").filter(Boolean);
		const t = parts[parts.length - 1];
		if (t && !out.includes(t) && t.toLowerCase() !== "select") out.push(t);
	}
	return out;
}
function summarizeResultPayload(toolName, result) {
	let parsed = null;
	const isError = Boolean(result && result.isError);
	try {
		if (result && typeof result === "object" && Array.isArray(result.content)) {
			const txt = result.content.filter((b) => b && typeof b.text === "string").map((b) => b.text).join("\n").slice(0, 4e4);
			if (txt.trim().startsWith("{") || txt.trim().startsWith("[")) parsed = JSON.parse(txt);
		} else if (result && typeof result === "object" && !("content" in result)) parsed = result;
		else if (result && typeof result.value === "object") parsed = result.value;
	} catch {}
	if (parsed && typeof parsed === "object" && parsed.error) return {
		isError: true,
		returnedTables: []
	};
	if (toolName === "datavoice_profile_overviews" && parsed && typeof parsed === "object") {
		const tables = Array.isArray(parsed.tables) ? parsed.tables.map((t) => String(t.tableId || "")).filter(Boolean).slice(0, 12) : [];
		return {
			zeroHit: Boolean(parsed.zeroKeywordHit) || Array.isArray(parsed.tables) && parsed.tables.length === 0,
			returnedTables: tables,
			isError
		};
	}
	if (parsed && Array.isArray(parsed.results)) {
		let rows = 0;
		for (const r of parsed.results) rows += Number(r && typeof r.rowCount === "number" ? r.rowCount : Array.isArray(r && r.rows) ? r.rows.length : 0) || 0;
		return {
			rows,
			returnedTables: [],
			isError: isError || parsed.results.some((r) => r && r.error)
		};
	}
	if (parsed && typeof parsed.rowCount === "number") return {
		rows: parsed.rowCount,
		returnedTables: [],
		isError
	};
	return {
		returnedTables: [],
		isError
	};
}
var TraceTracker = class {
	sessions = /* @__PURE__ */ new Map();
	maxSessions = 400;
	ttlMs = 18e5;
	getOrCreate(sessionId, now) {
		let st = this.sessions.get(sessionId);
		if (st) {
			st.lastTouchedAt = now;
			return st;
		}
		if (this.sessions.size >= this.maxSessions) {
			const entries = Array.from(this.sessions.entries()).sort((a, b) => a[1].lastTouchedAt - b[1].lastTouchedAt);
			for (const [k] of entries.slice(0, 40)) this.sessions.delete(k);
		}
		st = {
			events: [],
			lastJudgedAt: 0,
			lastTouchedAt: now,
			reportedKeys: /* @__PURE__ */ new Set(),
			judging: false
		};
		this.sessions.set(sessionId, st);
		return st;
	}
	/** 由 tools/result Hook 调用；只处理数说的检索/读档案/查数工具，其它工具直接忽略。 */
	recordToolResult(sessionId, toolName, args, result, now = Date.now()) {
		if (!sessionId || !toolName || !toolName.startsWith("datavoice_")) return;
		const isExplore = EXPLORE_TOOLS.has(toolName);
		const isRead = toolName === "datavoice_read_profile";
		const isQuery = toolName === "datavoice_query";
		if (!isExplore && !isRead && !isQuery) return;
		const a = args && typeof args === "object" ? args : {};
		const sum = summarizeResultPayload(toolName, result);
		const st = this.getOrCreate(sessionId, now);
		st.events = st.events.filter((e) => now - e.at <= this.ttlMs);
		const ev = {
			at: now,
			kind: isExplore ? "explore" : isRead ? "read" : "query",
			tool: toolName,
			isError: sum.isError
		};
		if (a.sourceId) ev.sourceId = String(a.sourceId);
		if (isExplore) {
			if (a.keyword) ev.keyword = String(a.keyword).slice(0, 120);
			if (sum.returnedTables.length) ev.returnedTables = sum.returnedTables;
			if (sum.zeroHit !== void 0) ev.zeroHit = sum.zeroHit;
		} else if (isRead) {
			const tids = [];
			if (a.tableId) tids.push(String(a.tableId));
			if (Array.isArray(a.tableIds)) for (const t of a.tableIds) tids.push(String(t));
			if (tids.length) ev.tables = Array.from(new Set(tids)).slice(0, 5);
		} else if (isQuery) {
			const tset = [];
			if (a.tableId) tset.push(String(a.tableId));
			if (typeof a.sql === "string") for (const t of extractTablesFromSql(a.sql)) tset.push(t);
			if (Array.isArray(a.queries)) {
				for (const q of a.queries) if (q && typeof q.sql === "string") for (const t of extractTablesFromSql(q.sql)) tset.push(t);
			}
			if (tset.length) ev.tables = Array.from(new Set(tset)).slice(0, 6);
			if (sum.rows !== void 0) ev.rows = sum.rows;
		}
		st.events.push(ev);
		if (st.events.length > 80) st.events.splice(0, st.events.length - 80);
	}
	/** 本会话近期是否确实在查数说数据表（避免在完全没用数据表的闲聊会话里注入提示）。 */
	hasDataActivity(sessionId, now = Date.now()) {
		const st = this.sessions.get(sessionId);
		if (!st) return false;
		return st.events.some((e) => now - e.at < 18e5 && (e.kind === "query" || e.kind === "read" || e.kind === "explore"));
	}
	/** 记录用户消息计数（供场景 3 判断是否为新用户消息以及节流提示）。 */
	/** 提取回合结束时的确定性信号（只评估上次评估之后新增的轨迹）。 */
	detectSignals(sessionId, now = Date.now()) {
		const st = this.sessions.get(sessionId);
		if (!st || st.judging) return null;
		const since = Math.max(st.lastJudgedAt, now - 12e5);
		const win = st.events.filter((e) => e.at > since && !e.isError);
		const explore = win.filter((e) => e.kind === "explore");
		const queries = win.filter((e) => e.kind === "query" && e.tables && e.tables.length);
		if (!explore.length && !queries.length) return null;
		const exploreCount = explore.length;
		const zeroHitCount = explore.filter((e) => e.zeroHit).length;
		const searchedKeywords = Array.from(new Set(explore.map((e) => e.keyword).filter((x) => Boolean(x)))).slice(0, 10);
		const presentedRounds = explore.filter((e) => e.returnedTables && e.returnedTables.length).map((e) => (e.returnedTables || []).slice(0, 6)).slice(0, 6);
		const queriedSequence = queries.map((q) => ({
			sourceId: q.sourceId || "",
			tableId: (q.tables || [])[0],
			...q.rows !== void 0 ? { rows: q.rows } : {},
			...q.isError ? { isError: true } : {}
		})).slice(0, 12);
		const missed = [];
		const firstQueryAtByTable = /* @__PURE__ */ new Map();
		for (const q of win.filter((e) => e.kind === "query" && e.tables && e.tables.length)) for (const t of q.tables || []) {
			const k = (q.sourceId || "") + "::" + t;
			if (!firstQueryAtByTable.has(k)) firstQueryAtByTable.set(k, q.at);
		}
		for (const e of explore) {
			if (!e.returnedTables) continue;
			for (const tid of e.returnedTables) {
				const k = (e.sourceId || "") + "::" + tid;
				const firstQ = firstQueryAtByTable.get(k);
				if (firstQ === void 0 || firstQ <= e.at) continue;
				if (win.some((q) => q.kind === "query" && q.at > e.at && q.at < firstQ && q.tables && q.tables.some((t) => t !== tid)) && !missed.some((m) => m.tableId === tid)) missed.push({
					sourceId: e.sourceId || "",
					tableId: tid
				});
			}
		}
		const types = [];
		if (exploreCount >= 4 && queries.length >= 1) types.push("high_cost_search");
		if (zeroHitCount >= 1 && exploreCount >= 3) types.push("zero_keyword_miss");
		if (missed.length >= 1 && (queries.length >= 2 || exploreCount >= 3)) types.push("missed_table_then_found");
		if (!types.length) return null;
		return {
			types,
			exploreCount,
			zeroHitCount,
			missedTables: missed.slice(0, 3),
			searchedKeywords,
			presentedRounds,
			queriedSequence
		};
	}
	markJudgedStart(sessionId, now = Date.now()) {
		const st = this.sessions.get(sessionId);
		if (!st || st.judging) return false;
		if (st.lastJudgedAt > 0 && now - st.lastJudgedAt < 72e4) return false;
		st.judging = true;
		st.lastJudgedAt = now;
		return true;
	}
	markJudgedEnd(sessionId) {
		const st = this.sessions.get(sessionId);
		if (st) st.judging = false;
	}
	isAlreadyReported(sessionId, key) {
		const st = this.sessions.get(sessionId);
		return st ? st.reportedKeys.has(key) : false;
	}
	markReported(sessionId, key) {
		const st = this.sessions.get(sessionId);
		if (st) st.reportedKeys.add(key);
	}
};
function extractJson(text) {
	let s = String(text || "").trim();
	s = s.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
	const a = s.indexOf("{");
	if (a < 0) throw new Error("模型未返回 JSON 对象");
	let depth = 0, inStr = false, esc = false, end = -1;
	for (let i = a; i < s.length; i++) {
		const ch = s[i];
		if (inStr) {
			if (esc) esc = false;
			else if (ch === "\\") esc = true;
			else if (ch === "\"") inStr = false;
			continue;
		}
		if (ch === "\"") inStr = true;
		else if (ch === "{") depth++;
		else if (ch === "}") {
			depth--;
			if (depth === 0) {
				end = i;
				break;
			}
		}
	}
	const raw = end > a ? s.slice(a, end + 1) : s.slice(a);
	try {
		return JSON.parse(raw);
	} catch {
		const cleaned = raw.replace(/,\s*([}\]])/g, "$1");
		return JSON.parse(cleaned);
	}
}
const JUDGE_SYSTEM_PROMPT = [
	"你是数据档案元数据质量的「门禁审查员」。你的职责是拦截误报，宁缺毋滥，绝不为了刷提案而提案。",
	"背景：数说数据档案中每张表有概述（summary 一句话介绍、when_to_use 适用场景、when_not_to_use 不适用场景、keywords 检索关键词）和规则。AI 靠概述与关键词选表。",
	"我们只在以下情况认为「档案本身有缺口、值得回溯补充」：",
	"1. 概述或关键词里漏了关键业务叫法/概念，导致 AI 用常见业务词搜不到或找了很多轮才找到；",
	"2. 概述写窄了，或者 when_not_to_use（不适用场景）误把本表能处理的场景排除了，导致 AI 起初误排除这张表、先查了别的表才发现不对又回来用它。",
	"【反例·必须判 worth=false】：只是业务本身复杂需要跨表核对；AI 自己的疏忽没按提示先看候选；字段本身就在列名里一眼能看出来；仅仅多调了一两次工具没有明显误排除；现有概述已经清楚覆盖该概念。",
	"输出严格 JSON（不要 Markdown 代码围栏）：",
	"{\"worth\":true或false,\"destination\":\"overview或rule\",\"tableId\":\"目标表tableId\",\"overviewPatch\":{\"keywords\":[\"要新增的2~4个关键词\"],\"when_to_use\":\"可选的修正或补充\",\"when_not_to_use\":\"可选的修正\"},\"rule\":{\"rules_name\":\"若写规则则填\",\"kind\":\"业务规则\",\"content\":\"\"},\"reason\":\"30~50字通俗说明为什么值得补\"}",
	"优先选 destination=\"overview\"（补关键词或修正适用/不适用描述），只有当缺的是「怎么用/怎么算的约束口径」时才选 rule。若不通过审查，只需输出 {\"worth\":false}。"
].join("\n");
async function defaultJudge(ctx, evidence, targetOverview) {
	const llm = ctx?.get ? ctx.get("llm") : ctx?.llm;
	const dm = ctx?.get ? ctx.get("agentDefaultModel") : ctx?.agentDefaultModel;
	if (!llm || typeof llm.stream !== "function") throw new Error("未找到可用的宿主 llm 服务");
	let sel = dm && typeof dm.currentSelection === "function" ? dm.currentSelection() : null;
	if (!sel || !sel.provider || !sel.model) throw new Error("未找到当前默认模型");
	const userText = [
		"【本次找表轨迹证据摘要】",
		JSON.stringify(evidence, null, 2),
		"",
		"【目标表当前概述】",
		JSON.stringify(targetOverview, null, 2)
	].join("\n");
	let text = "";
	const stream = llm.stream({
		provider: sel.provider,
		model: sel.model,
		system: JUDGE_SYSTEM_PROMPT,
		messages: [{
			role: "user",
			content: [{
				type: "text",
				text: userText
			}]
		}],
		temperature: .2,
		maxTokens: 4096
	});
	let timeoutTimer;
	const timeoutP = new Promise((_, rej) => {
		timeoutTimer = setTimeout(() => rej(/* @__PURE__ */ new Error("回溯裁判超时(60s)")), 6e4);
	});
	let stats = {
		textDeltas: 0,
		reasoningDeltas: 0,
		finishKind: ""
	};
	const readP = (async () => {
		for await (const chunk of stream) {
			if (!chunk) continue;
			if (chunk.type === "text" && typeof chunk.text === "string") {
				text += chunk.text;
				stats.textDeltas++;
			} else if (chunk.type === "text-delta" && typeof chunk.text === "string") {
				text += chunk.text;
				stats.textDeltas++;
			} else if (chunk.type === "reasoning-delta") stats.reasoningDeltas++;
			else if (chunk.type === "block-end" && chunk.block && chunk.block.type === "text" && typeof chunk.block.text === "string") {
				if (!text) text = chunk.block.text;
			} else if (chunk.type === "finish") {
				stats.finishKind = String(chunk.reason && chunk.reason.kind || "finish");
				if (chunk.reason && chunk.reason.kind === "error") throw new Error("模型流返回错误: " + String(chunk.reason.failure && chunk.reason.failure.message || "unknown"));
			}
		}
		return text;
	})();
	const out = await Promise.race([readP, timeoutP]).finally(() => {
		if (timeoutTimer) clearTimeout(timeoutTimer);
	});
	try {
		return extractJson(out);
	} catch (e) {
		throw new Error("裁判JSON解析失败(" + String(e.message) + ") [finish=" + stats.finishKind + ", textDeltas=" + stats.textDeltas + ", reasoningDeltas=" + stats.reasoningDeltas + "], 片段: " + out.slice(0, 500));
	}
}
/** 执行一次回合结束后的回溯门禁评估；通过后只写 pending 待审批（绝不自动生效、绝不向聊天插话）。 */
async function writeAudit(deps, entry) {
	if (!deps.auditPath) return;
	try {
		const fs = await import("node:fs/promises");
		try {
			if ((await fs.stat(deps.auditPath)).size > 524288) {
				const lines = (await fs.readFile(deps.auditPath, "utf8")).split("\n");
				await fs.writeFile(deps.auditPath, lines.slice(Math.floor(lines.length / 2)).join("\n"), "utf8");
			}
		} catch {}
		await fs.appendFile(deps.auditPath, JSON.stringify({
			at: (/* @__PURE__ */ new Date()).toISOString(),
			...entry
		}) + "\n", "utf8");
	} catch {}
}
async function evaluateBacktrackAtTurnEnd(tracker, deps, sessionId, now = Date.now()) {
	return evaluateInner(tracker, deps, sessionId, now);
}
async function evaluateInner(tracker, deps, sessionId, now) {
	const signal = tracker.detectSignals(sessionId, now);
	if (!signal) {
		if (tracker.hasDataActivity(sessionId, now)) await writeAudit(deps, {
			sessionId,
			outcome: "no-signal"
		});
		return {
			proposed: 0,
			skippedReason: "no-signal"
		};
	}
	const outcome = await evaluateWithSignal(tracker, deps, sessionId, signal, now);
	await writeAudit(deps, {
		sessionId,
		signalTypes: signal.types,
		exploreCount: signal.exploreCount,
		zeroHitCount: signal.zeroHitCount,
		missedTables: signal.missedTables.map((m) => m.tableId),
		outcome: outcome.proposed > 0 ? "proposed" : "skipped",
		detail: outcome.skippedReason || "proposed=" + outcome.proposed
	});
	return outcome;
}
async function evaluateWithSignal(tracker, deps, sessionId, signal, now) {
	if (!tracker.markJudgedStart(sessionId, now)) return {
		proposed: 0,
		skippedReason: "cooldown-or-busy"
	};
	try {
		const candidates = [];
		for (const m of signal.missedTables) if (m.tableId && !candidates.some((c) => c.tableId === m.tableId)) candidates.push(m);
		for (const q of signal.queriedSequence) if (q.tableId && !candidates.some((c) => c.tableId === q.tableId)) candidates.push({
			sourceId: q.sourceId,
			tableId: q.tableId
		});
		if (!candidates.length) return {
			proposed: 0,
			skippedReason: "no-target-table"
		};
		const resolved = [];
		const allSrc = await deps.store.listSources();
		for (const c of candidates.slice(0, 4)) {
			let sid = c.sourceId;
			if (!sid || !allSrc.some((s) => s.id === sid)) {
				const hit = allSrc.find((s) => s.id === sid || s.name === sid);
				sid = hit ? hit.id : "";
			}
			if (sid) {
				const p = await deps.store.readProfile(deps.tenant, sid, c.tableId).catch(() => null);
				if (p) {
					resolved.push({
						sourceId: sid,
						tableId: c.tableId,
						profile: p
					});
					continue;
				}
			}
			for (const s of allSrc) {
				const p = await deps.store.readProfile(deps.tenant, s.id, c.tableId).catch(() => null);
				if (p) {
					resolved.push({
						sourceId: s.id,
						tableId: c.tableId,
						profile: p
					});
					break;
				}
			}
		}
		if (!resolved.length) return {
			proposed: 0,
			skippedReason: "profile-not-found"
		};
		const target = resolved.find((r) => !tracker.isAlreadyReported(sessionId, "tbl:" + r.sourceId + ":" + r.tableId)) || null;
		if (!target) return {
			proposed: 0,
			skippedReason: "all-already-reported"
		};
		const ov = target.profile.overview || {};
		const targetOverview = {
			summary: ov.summary || "",
			when_to_use: ov.when_to_use || "",
			when_not_to_use: ov.when_not_to_use || "",
			keywords: ov.keywords || [],
			existingRuleNames: (target.profile.rules || []).map((r) => r.rules_name)
		};
		const evidence = {
			触发信号类型: signal.types,
			探索检索工具调用次数: signal.exploreCount,
			关键词零命中次数: signal.zeroHitCount,
			用户搜索用过的关键词: signal.searchedKeywords,
			各轮检索返回的候选表清单: signal.presentedRounds,
			实际查表先后顺序与行数: signal.queriedSequence,
			起初被跳过后来才查的候选表: signal.missedTables.map((m) => m.tableId)
		};
		const out = await (deps.judge || ((e, o) => defaultJudge(deps.ctx, e, o)))(evidence, targetOverview);
		if (!out || out.worth !== true) return {
			proposed: 0,
			skippedReason: "judge-rejected"
		};
		const reasonClean = String(out.reason || "").trim();
		const rationale = ("回溯自进化提案：本次找表轨迹中检索 " + signal.exploreCount + " 次" + (signal.zeroHitCount ? "、关键词零命中 " + signal.zeroHitCount + " 次" : "") + (signal.missedTables.length ? "、起初跳过候选表后绕路才用回本表" : "") + "。" + (reasonClean || "概述信息补充有助于下次更快选表")).slice(0, 390);
		if (rationale.length < 10) return {
			proposed: 0,
			skippedReason: "rationale-too-short"
		};
		const srcKind = String(target.profile.source_kind || target.profile.sourceKind || "demo");
		let proposed = 0;
		if (out.destination !== "rule") {
			const patch = out.overviewPatch || {};
			const partial = {};
			const oldKws = Array.isArray(ov.keywords) ? ov.keywords : [];
			const normLower = (s) => s.toLowerCase().replace(/\s+/g, "");
			if (Array.isArray(patch.keywords)) {
				const fresh = Array.from(new Set(patch.keywords.map((k) => String(k).trim()).filter(Boolean))).filter((k) => k.length <= 20 && !oldKws.some((ok) => normLower(ok) === normLower(k))).slice(0, 4);
				if (fresh.length) partial.keywords = fresh;
			}
			if (patch.when_to_use && typeof patch.when_to_use === "string") {
				const t = patch.when_to_use.trim();
				if (t.length >= 8 && t !== String(ov.when_to_use || "").trim() && t.length <= 300) partial.when_to_use = t;
			}
			if (patch.when_not_to_use && typeof patch.when_not_to_use === "string") {
				const t = patch.when_not_to_use.trim();
				if (t.length >= 8 && t !== String(ov.when_not_to_use || "").trim() && t.length <= 300) partial.when_not_to_use = t;
			}
			if (Object.keys(partial).length === 0) return {
				proposed: 0,
				skippedReason: "empty-overview-diff"
			};
			if ((await deps.store.proposeRule(deps.tenant, {
				sourceId: target.sourceId,
				tableId: target.tableId,
				sourceKind: srcKind,
				input: {
					action: "update_overview",
					overview: partial,
					category_check: "must_write",
					origin: "business",
					rationale
				}
			})).proposal) {
				proposed += 1;
				tracker.markReported(sessionId, "tbl:" + target.sourceId + ":" + target.tableId);
			}
		} else {
			const r = out.rule || {};
			const name = String(r.rules_name || "").trim();
			const content = String(r.content || "").trim();
			if (name.length < 3 || content.length < 8) return {
				proposed: 0,
				skippedReason: "invalid-rule-draft"
			};
			if ((target.profile.rules || []).some((x) => x.rules_name === name) || (target.profile.pending || []).some((x) => x.rules_name === name)) return {
				proposed: 0,
				skippedReason: "duplicate-rule-name"
			};
			const kind = String(r.kind || "业务规则").trim() || "业务规则";
			const input = {
				action: "add_rule",
				kind,
				rules_name: name,
				content,
				category_check: "must_write",
				origin: "business",
				rationale
			};
			if (kind === "示例 SQL") return {
				proposed: 0,
				skippedReason: "backtrack-no-example-sql"
			};
			if ((await deps.store.proposeRule(deps.tenant, {
				sourceId: target.sourceId,
				tableId: target.tableId,
				sourceKind: srcKind,
				input
			})).proposal) {
				proposed += 1;
				tracker.markReported(sessionId, "tbl:" + target.sourceId + ":" + target.tableId);
			}
		}
		if (proposed > 0) await Promise.resolve(deps.sync());
		return { proposed };
	} catch (e) {
		try {
			deps.logger?.warn?.("[data-voice] 回溯自进化后台评估跳过：" + String(e?.message || e));
		} catch {}
		return {
			proposed: 0,
			skippedReason: "error: " + String(e?.message || e).slice(0, 200)
		};
	} finally {
		tracker.markJudgedEnd(sessionId);
	}
}
// src/builtin-samples.ts
const BUILTIN_SAMPLE_SOURCE_IDS = ["builtin-ecommerce", "builtin-saas"];
function mulberry32(seed) {
	let a = seed >>> 0;
	return function() {
		a |= 0;
		a = a + 1831565813 | 0;
		let t = Math.imul(a ^ a >>> 15, 1 | a);
		t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
		return ((t ^ t >>> 14) >>> 0) / 4294967296;
	};
}
function makePicker(rnd) {
	return {
		pick(arr) {
			return arr[Math.floor(rnd() * arr.length)];
		},
		weighted(pairs) {
			const total = pairs.reduce((s, p) => s + p[1], 0);
			let r = rnd() * total;
			for (const [k, w] of pairs) {
				r -= w;
				if (r <= 0) return k;
			}
			return pairs[pairs.length - 1][0];
		},
		int(min, max) {
			return min + Math.floor(rnd() * (max - min + 1));
		},
		money(min, max) {
			return Math.round((min + rnd() * (max - min)) * 100) / 100;
		}
	};
}
function pad(n, w = 2) {
	return String(n).padStart(w, "0");
}
function fmtDateTime(base, offsetSec) {
	const d = new Date(base.getTime() + offsetSec * 1e3);
	return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
}
function fmtDate(d) {
	return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}
function toCsv(rows, columns) {
	const esc = (v) => {
		return "\"" + (v === void 0 || v === null ? "" : String(v)).split("\"").join("\"\"") + "\"";
	};
	const head = columns.map(esc).join(",");
	const body = rows.map((r) => columns.map((c) => esc(r[c])).join(",")).join("\n");
	return head + "\n" + body + "\n";
}
function buildEcommerceSpec() {
	const p = makePicker(mulberry32(20261201));
	const regions = [
		"华东",
		"华南",
		"华北",
		"西南",
		"华中",
		"东北"
	];
	const campaigns = [
		"日常平销",
		"日常平销",
		"日常平销",
		"双11大促",
		"双12大促",
		"618返场",
		"会员日"
	];
	const payBase = (/* @__PURE__ */ new Date("2026-09-01T00:00:00")).getTime();
	const rangeSec = 9936e3;
	const surnames = [
		"林",
		"陈",
		"苏",
		"周",
		"许",
		"叶",
		"沈",
		"顾",
		"陆",
		"江",
		"唐",
		"方",
		"宋",
		"韩",
		"梁",
		"郑"
	];
	const given = [
		"晓",
		"安然",
		"子墨",
		"一诺",
		"清禾",
		"景行",
		"雨桐",
		"知远",
		"若曦",
		"书瑶",
		"亦辰",
		"星野",
		"嘉树",
		"明轩",
		"念青",
		"语汐"
	];
	const customers = [];
	for (let i = 1; i <= 120; i++) {
		const regOffset = p.int(0, 960) * 86400;
		customers.push({
			customer_id: "C" + pad(i, 4),
			customer_name: p.pick(surnames) + p.pick(given),
			gender: p.pick([
				"女",
				"男",
				"女",
				"女"
			]),
			age_group: p.weighted([
				["18-24岁", 18],
				["25-30岁", 30],
				["31-40岁", 28],
				["41-50岁", 16],
				["50岁以上", 8]
			]),
			region: p.pick(regions),
			city_tier: p.weighted([
				["一线", 20],
				["新一线", 32],
				["二线", 30],
				["三线及以下", 18]
			]),
			member_level: p.weighted([
				["普通会员", 42],
				["银卡会员", 28],
				["金卡会员", 20],
				["黑金会员", 10]
			]),
			register_date: fmtDate(new Date((/* @__PURE__ */ new Date("2024-01-01")).getTime() + regOffset * 1e3)),
			acquisition_channel: p.weighted([
				["自然搜索", 26],
				["直播投流", 28],
				["老客推荐", 18],
				["线下门店", 12],
				["内容种草", 16]
			])
		});
	}
	const cats = [
		[
			"女装服饰",
			"针织衫/连衣裙",
			[
				"森野针织衫",
				"沐岚碎花裙",
				"简语阔腿裤",
				"北屿风衣外套"
			]
		],
		[
			"男装服饰",
			"卫衣/T恤",
			[
				"青禾重磅卫衣",
				"森野纯棉T恤",
				"简语工装衬衫",
				"北屿休闲夹克"
			]
		],
		[
			"美妆个护",
			"护肤/洗护",
			[
				"沐岚修护精华",
				"青禾氨基酸洁面",
				"简语保湿面霜",
				"森野香氛沐浴露"
			]
		],
		[
			"家居日用",
			"收纳/床品",
			[
				"北屿四件套",
				"简语桌面收纳盒",
				"青禾保温杯",
				"森野香薰蜡烛"
			]
		],
		[
			"食品饮料",
			"茶饮/零食",
			[
				"青禾冷萃茶包",
				"森野每日坚果",
				"沐岚黑巧克力",
				"北屿冻干咖啡"
			]
		],
		[
			"数码配件",
			"充电/音频",
			[
				"繁星磁吸充电宝",
				"繁星降噪耳机",
				"简语机械键盘",
				"青禾桌面支架"
			]
		]
	];
	const brands = [
		"森野",
		"沐岚",
		"简语",
		"青禾",
		"北屿",
		"繁星"
	];
	const skuRows = [];
	for (let i = 1; i <= 80; i++) {
		const cat = cats[(i - 1) % cats.length];
		const listPrice = p.money(39, 499);
		const salePrice = Math.round(listPrice * p.pick([
			.75,
			.85,
			.9,
			1
		]) * 100) / 100;
		const costPrice = Math.round(salePrice * (.42 + i % 5 * .04) * 100) / 100;
		skuRows.push({
			sku_id: "SKU" + (1e3 + i),
			product_name: cat[2][(i - 1) % cat[2].length] + " " + [
				"经典款",
				"轻享款",
				"Pro款",
				"限定色"
			][i % 4],
			category_l1: cat[0],
			category_l2: cat[1],
			brand: p.pick(brands),
			cost_price: costPrice,
			list_price: listPrice,
			sale_price: salePrice,
			stock_qty: p.int(20, 580),
			shelf_status: p.weighted([
				["在售", 76],
				["清仓", 15],
				["下架", 9]
			])
		});
	}
	const orderStatusPairs = [
		["已完成", 44],
		["已支付", 24],
		["部分退款", 7],
		["全额退款", 9],
		["已取消", 8],
		["待付款", 8]
	];
	const orders = [];
	for (let i = 1; i <= 300; i++) {
		const sku = skuRows[Math.floor(p.int(0, skuRows.length - 1))];
		const qty = p.weighted([
			["1", 60],
			["2", 26],
			["3", 10],
			["4", 4]
		]);
		const quantity = Number(qty);
		const campaign = p.pick(campaigns);
		const unitPrice = Number(sku.sale_price);
		const discount = campaign === "双11大促" || campaign === "618返场" ? Math.round(unitPrice * quantity * .12 * 100) / 100 : p.int(0, 3) === 0 ? p.money(3, 15) : 0;
		const freight = unitPrice * quantity >= 99 ? 0 : 6;
		const payAmount = Math.round((unitPrice * quantity - discount + freight) * 100) / 100;
		const st = p.weighted(orderStatusPairs);
		orders.push({
			order_id: "SO" + (20260900 + i),
			customer_id: p.pick(customers).customer_id,
			sku_id: sku.sku_id,
			order_time: fmtDateTime(new Date(payBase), p.int(0, rangeSec)),
			channel: p.weighted([
				["天猫", 28],
				["抖音", 26],
				["京东", 20],
				["拼多多", 16],
				["私域小程序", 10]
			]),
			region: p.pick(regions),
			campaign,
			quantity,
			sale_price: unitPrice,
			discount_amount: discount,
			freight_amount: freight,
			pay_amount: payAmount,
			order_status: st
		});
	}
	const refundReasons = [
		"尺码不合适",
		"质量问题",
		"物流破损",
		"拍错多拍",
		"不想要了",
		"与描述不符"
	];
	const refunds = [];
	const refundableOrders = orders.filter((o) => o.order_status !== "待付款" && o.order_status !== "已取消");
	for (let i = 1; i <= 70; i++) {
		const ord = refundableOrders[i * 2 - 1];
		const amt = Math.round(Number(ord.pay_amount) * (i % 3 === 0 ? .5 : 1) * 100) / 100;
		refunds.push({
			refund_id: "RF" + pad(i, 4),
			order_id: ord.order_id,
			apply_time: ord.order_time,
			refund_amount: amt,
			refund_reason: refundReasons[i % refundReasons.length],
			refund_type: amt < Number(ord.pay_amount) || i % 4 !== 0 ? "仅退款" : "退货退款",
			refund_status: p.weighted([
				["退款成功", 80],
				["审核中", 10],
				["已拒绝", 10]
			])
		});
	}
	const transactions = [];
	const paidCandidateOrders = orders.filter((o) => o.order_status !== "待付款");
	for (let i = 1; i <= 260; i++) {
		const ord = paidCandidateOrders[i % paidCandidateOrders.length];
		const okTxn = p.weighted([["支付成功", 88], ["支付失败", 12]]) === "支付成功";
		const payAmt = okTxn ? Number(ord.pay_amount) : Math.round(Number(ord.pay_amount) * .5 * 100) / 100;
		transactions.push({
			txn_id: "TX" + pad(i, 6),
			order_id: ord.order_id,
			pay_method: p.weighted([
				["微信支付", 38],
				["支付宝", 34],
				["云闪付", 10],
				["银行卡", 10],
				["花呗分期", 8]
			]),
			pay_time: ord.order_time,
			pay_amount: payAmt,
			channel_fee: okTxn ? Math.round(payAmt * .006 * 100) / 100 : 0,
			txn_status: okTxn ? "支付成功" : "支付失败"
		});
	}
	const logistics = [];
	const shipCandidateOrders = orders.filter((o) => [
		"已完成",
		"已支付",
		"部分退款",
		"全额退款"
	].indexOf(String(o.order_status)) >= 0);
	for (let i = 1; i <= 240; i++) {
		const ord = shipCandidateOrders[i % shipCandidateOrders.length];
		const lst = p.weighted([
			["已签收", 82],
			["运输中", 14],
			["派送异常", 4]
		]);
		logistics.push({
			shipment_id: "LG" + pad(i, 6),
			order_id: ord.order_id,
			carrier: p.weighted([
				["中通快递", 24],
				["圆通速递", 22],
				["顺丰速运", 20],
				["韵达快递", 20],
				["京东物流", 14]
			]),
			ship_time: ord.order_time,
			dest_region: ord.region,
			logistics_status: lst,
			transit_hours: lst === "已签收" ? p.int(18, 108) : "",
			shipping_cost: p.money(4.5, 16)
		});
	}
	return {
		id: "builtin-ecommerce",
		name: "示例 · 电商零售全链路（模拟数据）",
		folderName: "ecommerce",
		tags: [
			"示例数据",
			"电商零售",
			"模拟"
		],
		overview: {
			summary: "电商零售全链路模拟数据集（全部为程序合成的虚构数据，含订单、客户、SKU、退款、交易、物流 6 张表）",
			when_to_use: "适合零配置体验与学习多表分析：GMV 与大促渠道表现、会员分层复购、品类与 SKU 销售及毛利估算、退款原因分布、支付成功率与物流履约时效。",
			when_not_to_use: "所有金额、人名与品牌均为虚构模拟值，严禁用于真实经营决策或财务汇报；分析软件产品运营指标请切换到另一示例源（SaaS 产品运营）。",
			keywords: [
				"示例数据",
				"模拟数据",
				"电商",
				"零售",
				"GMV",
				"大促",
				"客单价",
				"会员复购",
				"品类毛利",
				"物流时效"
			]
		},
		rules: [
			{
				kind: "业务规则",
				rules_name: "模拟数据使用边界",
				origin: "business",
				content: "本数据源所有记录均由固定随机种子程序生成（姓名、品牌、金额均为虚构），仅用于功能体验、找表演示与分析练习；输出分析结论时必须说明是模拟数据，不得包装成真实企业经营成果。"
			},
			{
				kind: "连表规则",
				rules_name: "六表主外键关联关系",
				origin: "engineer",
				content: "orders.customer_id = customers.customer_id；orders.sku_id = sku_products.sku_id；refunds.order_id、transactions.order_id、logistics.order_id 均关联 orders.order_id。后三张表与订单为一对多或尝试记录关系，关联后直接 SUM(orders.pay_amount) 会造成金额重复放大，必须先聚合子表或去重订单号。"
			},
			{
				kind: "业务规则",
				rules_name: "金额单位与统计基数约定",
				origin: "business",
				content: "所有金额字段单位均为人民币元（保留 2 位小数）。涉及一对多子表（退款、支付尝试）关联主表时，统计订单总额必须先对 orders.order_id 去重（如按订单子查询预聚合），子表金额则按各表自身口径汇总。"
			}
		],
		tables: [
			{
				tableId: "orders",
				displayName: "订单主表",
				columns: [
					"order_id",
					"customer_id",
					"sku_id",
					"order_time",
					"channel",
					"region",
					"campaign",
					"quantity",
					"sale_price",
					"discount_amount",
					"freight_amount",
					"pay_amount",
					"order_status"
				],
				rows: orders,
				summary: "电商订单主表（模拟数据，一行对应一笔订单，记录成交商品、实付金额、优惠、渠道、大促活动与订单状态）",
				grain: "一行 = 一笔订单（order_id 唯一）",
				when_to_use: "分析 GMV/成交额、订单量、客单价、渠道占比、大促活动（如双11/会员日）拉动效果、区域销售分布与订单状态结构时使用。",
				when_not_to_use: "不要单独用本表分析退款原因明细（需关联退款表）、物流运输时效（需关联物流表）或支付通道成功率（需关联交易流水表）。",
				keywords: [
					"订单",
					"GMV",
					"成交额",
					"客单价",
					"大促",
					"渠道",
					"区域销售",
					"双11",
					"销量"
				],
				rules: [
					{
						kind: "业务规则",
						rules_name: "有效成交额 GMV 口径",
						origin: "business",
						content: "默认有效成交额（GMV）统计 order_status 为「已支付」「已完成」「部分退款」的订单 pay_amount 之和（pay_amount 为优惠后含运费实付金额）；待付款、已取消与全额退款均不计入有效成交额（全额退款订单的退款损失由退款率单独度量）。若用户要求不含运费的商品口径，需说明改用 quantity*sale_price-discount_amount 计算。"
					},
					{
						kind: "计算公式",
						rules_name: "客单价计算公式",
						origin: "business",
						content: "客单价（AOV）= 有效订单实付总额 / 有效去重订单数，即 SUM(pay_amount) / COUNT(DISTINCT order_id)（限定有效 order_status）。"
					},
					{
						kind: "反问规则",
						rules_name: "销售额口径与时间范围确认",
						origin: "business",
						content: "仅当用户完全笼统地只问「卖得怎么样/生意好不好」且未给出任何时间范围或具体指标时，才先简要确认统计月份与是否限定活动/渠道；若用户已明确给出时间窗口或具体指标（如成交额趋势、环比、某月GMV），不触发打断，直接按默认口径（有效成交、按 order_time 统计）计算并给出完整结论，仅在末尾用一行说明默认口径与可切换维度。"
					},
					{
						kind: "枚举场景",
						rules_name: "订单状态枚举对照",
						origin: "business",
						content: "order_status 取值含义如下，统计收入与履约漏斗时不可混用：",
						cases: [{
							scene: "计入有效成交额",
							values: [
								"已支付",
								"已完成",
								"部分退款"
							]
						}, {
							scene: "不计入有效成交额（含已全额退款订单）",
							values: [
								"待付款",
								"已取消",
								"全额退款"
							]
						}]
					},
					{
						kind: "示例 SQL",
						rules_name: "各渠道有效 GMV 与客单价排行",
						origin: "engineer",
						content: "对比各销售渠道的有效成交额、成交笔数与客单价：",
						sql: "SELECT channel, COUNT(DISTINCT order_id) AS order_cnt, ROUND(SUM(pay_amount), 2) AS gmv, ROUND(SUM(pay_amount) / COUNT(DISTINCT order_id), 2) AS aov FROM orders WHERE order_status IN ('已支付', '已完成', '部分退款') GROUP BY channel ORDER BY gmv DESC"
					}
				]
			},
			{
				tableId: "customers",
				displayName: "客户维度表",
				columns: [
					"customer_id",
					"customer_name",
					"gender",
					"age_group",
					"region",
					"city_tier",
					"member_level",
					"register_date",
					"acquisition_channel"
				],
				rows: customers,
				summary: "客户会员维度表（虚构模拟会员档案，记录会员等级、年龄带、城市线级、注册日期与获客渠道）",
				grain: "一行 = 一位模拟客户（customer_id 唯一）",
				when_to_use: "分析会员等级结构、城市线级与年龄段人群分布、获客渠道来源占比，以及与订单关联计算会员复购率、各等级人均贡献时使用。",
				when_not_to_use: "本表不含消费金额，不能单独分析客单价或销售额；也不要在对外汇报中展示具体姓名名单（虽为虚构合成名）。",
				keywords: [
					"客户",
					"会员",
					"会员等级",
					"人群画像",
					"城市线级",
					"获客渠道",
					"复购",
					"年龄段"
				],
				rules: [
					{
						kind: "业务规则",
						rules_name: "虚构会员说明与名单输出约束",
						origin: "business",
						content: "customer_name 为程序合成的虚构中文名，不代表真实自然人。画像分析优先按 member_level / city_tier / age_group / acquisition_channel 聚合并给出占比，非用户明确要求不逐条罗列姓名清单。"
					},
					{
						kind: "连表规则",
						rules_name: "客户与订单关联键",
						origin: "engineer",
						content: "通过 customer_id 与订单主表 orders.customer_id 关联（1:N）。统计下单客户数或复购人数时使用 COUNT(DISTINCT c.customer_id) 避免重复计数。"
					},
					{
						kind: "计算公式",
						rules_name: "会员复购率公式",
						origin: "business",
						content: "复购率 = 窗口内有效订单数 ≥ 2 的去重客户数 / 窗口内至少有 1 笔有效订单的去重客户数；必须先按 customer_id 子查询聚合 COUNT(order_id) 后再用 CASE 统计，不能直接在明细行上求平均。"
					},
					{
						kind: "示例 SQL",
						rules_name: "各会员等级人数与新增分布",
						origin: "engineer",
						content: "查看不同会员等级与获客渠道的客户规模（纯客户维度统计）：",
						sql: "SELECT member_level, acquisition_channel, COUNT(*) AS customer_cnt FROM customers WHERE register_date >= '2024-06-01' GROUP BY member_level, acquisition_channel ORDER BY customer_cnt DESC"
					}
				]
			},
			{
				tableId: "sku_products",
				displayName: "SKU 商品维度表",
				columns: [
					"sku_id",
					"product_name",
					"category_l1",
					"category_l2",
					"brand",
					"cost_price",
					"list_price",
					"sale_price",
					"stock_qty",
					"shelf_status"
				],
				rows: skuRows,
				summary: "SKU 商品维度表（模拟商品档案，含一级/二级品类、虚构品牌、吊牌价、日常售价、成本价、库存与上下架状态）",
				grain: "一行 = 一个商品 SKU（sku_id 唯一）",
				when_to_use: "分析品类结构、品牌分布、商品成本与定价倍率、库存水位，以及与订单关联估算品类销售额与毛利贡献时使用。",
				when_not_to_use: "本表 sale_price 是当前日常标价快照；分析历史某笔订单的实际成交单价应以订单表 orders.sale_price 为准，而非直接取本表当前标价。",
				keywords: [
					"SKU",
					"商品",
					"品类",
					"品牌",
					"成本价",
					"毛利",
					"库存",
					"吊牌价",
					"上下架"
				],
				rules: [
					{
						kind: "业务规则",
						rules_name: "历史成交价与当前标价区分",
						origin: "business",
						content: "sku_products.sale_price 是商品当前售价快照，可能随调价变化；订单成交时的单价在 orders.sale_price。计算订单级成交金额与毛利时优先使用 orders.sale_price，仅在估算未成交商品潜在毛利时使用本表 sale_price。"
					},
					{
						kind: "计算公式",
						rules_name: "订单成交毛利估算公式",
						origin: "business",
						content: "单 SKU 估算毛利 = (orders.sale_price - sku_products.cost_price) * orders.quantity；估算毛利率 = (orders.sale_price - cost_price) / orders.sale_price。注意未扣除平台佣金与履约运费成本（需说明这是商品毛利估算口径）。"
					},
					{
						kind: "枚举场景",
						rules_name: "品类与上架状态枚举",
						origin: "business",
						content: "商品维度常用分组字段取值集合：",
						cases: [{
							scene: "一级品类 category_l1",
							values: [
								"女装服饰",
								"男装服饰",
								"美妆个护",
								"家居日用",
								"食品饮料",
								"数码配件"
							]
						}, {
							scene: "上架状态 shelf_status",
							values: [
								"在售",
								"清仓",
								"下架"
							]
						}]
					},
					{
						kind: "示例 SQL",
						rules_name: "各一级品类销量与估算毛利贡献",
						origin: "engineer",
						content: "关联订单与 SKU 表，按一级品类统计已支付/已完成订单的销量与商品毛利估算：",
						sql: "SELECT p.category_l1, SUM(o.quantity) AS sold_qty, ROUND(SUM((o.sale_price - p.cost_price) * o.quantity), 2) AS est_gross_profit FROM orders o JOIN sku_products p ON o.sku_id = p.sku_id WHERE o.order_status IN ('已支付', '已完成') GROUP BY p.category_l1 ORDER BY est_gross_profit DESC"
					}
				]
			},
			{
				tableId: "refunds",
				displayName: "退款售后表",
				columns: [
					"refund_id",
					"order_id",
					"apply_time",
					"refund_amount",
					"refund_reason",
					"refund_type",
					"refund_status"
				],
				rows: refunds,
				summary: "退款售后记录表（模拟退款申请，含退款原因、退款类型、申请时间与退款状态）",
				grain: "一行 = 一笔退款申请（refund_id 唯一，同一订单理论上最多对应一次主退款记录）",
				when_to_use: "分析退款原因排行、仅退款与退货退款结构、退款审核/拒绝情况、退款金额损失与整体退款率时使用。",
				when_not_to_use: "未统计全部退款时（审核中/已拒绝）不要把 refund_amount 全额当作实际退款损失；查正常成交额不要用本表。",
				keywords: [
					"退款",
					"售后",
					"退款原因",
					"退货退款",
					"仅退款",
					"退款率",
					"退款金额"
				],
				rules: [
					{
						kind: "业务规则",
						rules_name: "实际退款损失只计退款成功",
						origin: "business",
						content: "统计实际退款金额与资金损失时，必须过滤 refund_status = '退款成功'；「审核中」与「已拒绝」只能计入申请量，不得直接计入实际退款支出。"
					},
					{
						kind: "计算公式",
						rules_name: "金额退款率公式",
						origin: "business",
						content: "金额退款率 = 退款成功的 refund_amount 合计 / 同期有效支付订单（已支付、已完成、部分退款）的 pay_amount 合计；按笔数口径需用去重后的退款成功订单数除以有效支付订单数，计算前向用户说明用的是哪一种。"
					},
					{
						kind: "反问规则",
						rules_name: "退款率分子分母口径澄清",
						origin: "business",
						content: "仅当用户只问「退款率高不高」且完全未说明统计时间范围时，先确认时间窗口；若已给出时间范围或具体退款指标，默认按金额口径（退款成功的 refund_amount 合计 ÷ 同期有效支付 GMV、按原订单下单时间对齐）直接算出结论，末尾一行注明所用口径及可按笔数切换即可，不做问卷式追问。"
					},
					{
						kind: "枚举场景",
						rules_name: "退款原因枚举清单",
						origin: "business",
						content: "refund_reason 常见归因类别：",
						cases: [{
							scene: "商品自身问题",
							values: [
								"尺码不合适",
								"质量问题",
								"与描述不符"
							]
						}, {
							scene: "履约与主观原因",
							values: [
								"物流破损",
								"拍错多拍",
								"不想要了"
							]
						}]
					},
					{
						kind: "示例 SQL",
						rules_name: "退款原因金额与笔数分布",
						origin: "engineer",
						content: "统计退款成功记录中各退款原因的笔数与金额排行：",
						sql: "SELECT refund_reason, COUNT(*) AS refund_cnt, ROUND(SUM(refund_amount), 2) AS refund_total FROM refunds WHERE refund_status = '退款成功' GROUP BY refund_reason ORDER BY refund_total DESC"
					}
				]
			},
			{
				tableId: "transactions",
				displayName: "交易流水表",
				columns: [
					"txn_id",
					"order_id",
					"pay_method",
					"pay_time",
					"pay_amount",
					"channel_fee",
					"txn_status"
				],
				rows: transactions,
				summary: "支付交易流水表（模拟支付尝试记录，含支付方式、支付金额、通道手续费与交易状态）",
				grain: "一行 = 一次支付尝试流水（txn_id 唯一；同一 order_id 可能出现多次尝试）",
				when_to_use: "分析支付渠道偏好、支付成功率、通道手续费成本，以及订单支付转化漏斗时使用。",
				when_not_to_use: "同一订单可能有多条流水，不能直接 SUM(pay_amount) 当作订单成交额（会包含失败尝试金额），成交额口径请用订单主表 orders.pay_amount。",
				keywords: [
					"交易",
					"支付流水",
					"支付方式",
					"支付成功率",
					"手续费",
					"支付失败"
				],
				rules: [
					{
						kind: "业务规则",
						rules_name: "支付流水与订单成交额区分",
						origin: "business",
						content: "transactions 记录每次支付尝试（含支付失败记录），一笔订单可能有多条记录。汇总平台成交额请用 orders.pay_amount（限定有效订单状态），本表仅用于支付渠道行为、成功率与手续费分析。"
					},
					{
						kind: "计算公式",
						rules_name: "支付成功率公式",
						origin: "business",
						content: "交易笔数成功率 = txn_status = '支付成功' 的笔数 / 全部交易尝试笔数 COUNT(*)；支付成功金额 = SUM(CASE WHEN txn_status = '支付成功' THEN pay_amount ELSE 0 END)。"
					},
					{
						kind: "示例 SQL",
						rules_name: "各支付方式成功率与手续费统计",
						origin: "engineer",
						content: "按支付方式汇总支付尝试次数、成功次数与成功交易的手续费合计：",
						sql: "SELECT pay_method, COUNT(*) AS attempts, SUM(CASE WHEN txn_status = '支付成功' THEN 1 ELSE 0 END) AS success_cnt, ROUND(SUM(CASE WHEN txn_status = '支付成功' THEN channel_fee ELSE 0 END), 2) AS fee_sum FROM transactions GROUP BY pay_method ORDER BY attempts DESC"
					}
				]
			},
			{
				tableId: "logistics",
				displayName: "物流履约表",
				columns: [
					"shipment_id",
					"order_id",
					"carrier",
					"ship_time",
					"dest_region",
					"logistics_status",
					"transit_hours",
					"shipping_cost"
				],
				rows: logistics,
				summary: "物流履约配送表（模拟发货包裹记录，含承运快递、物流状态、运输时长小时与运费成本）",
				grain: "一行 = 一个物流包裹运单（shipment_id 唯一，对应一笔发货订单）",
				when_to_use: "分析各快递公司承运份额、平均运输时效（小时）、区域物流表现、异常派送率与物流运费成本时使用。",
				when_not_to_use: "待付款、已取消订单没有物流记录；计算平均运输时长必须过滤未签收（transit_hours 为空的记录），不能把空值当 0 参与平均。",
				keywords: [
					"物流",
					"快递",
					"发货",
					"运输时效",
					"签收",
					"派送异常",
					"运费成本",
					"顺丰"
				],
				rules: [
					{
						kind: "业务规则",
						rules_name: "运输时效只统计已签收非空值",
						origin: "business",
						content: "transit_hours 仅在已签收记录上有数值，运输中与派送异常记录为空字符串；计算平均运输时长或签收时效达标率时必须限定 logistics_status = '已签收'，避免把未送达包裹混入或把空值当 0。"
					},
					{
						kind: "枚举场景",
						rules_name: "物流状态枚举",
						origin: "business",
						content: "logistics_status 取值及含义：",
						cases: [{
							scene: "已完成履约",
							values: ["已签收"]
						}, {
							scene: "在途或异常",
							values: ["运输中", "派送异常"]
						}]
					},
					{
						kind: "示例 SQL",
						rules_name: "各快递公司平均签收时效与运费对比",
						origin: "engineer",
						content: "对比各承运商已签收包裹的平均运输小时数、平均物流成本与包裹量：",
						sql: "SELECT carrier, COUNT(*) AS signed_cnt, ROUND(AVG(transit_hours), 1) AS avg_hours, ROUND(AVG(shipping_cost), 2) AS avg_cost FROM logistics WHERE logistics_status = '已签收' GROUP BY carrier ORDER BY avg_hours ASC"
					}
				]
			}
		]
	};
}
function buildSaasSpec() {
	const p = makePicker(mulberry32(20261202));
	const industries = [
		"互联网软件",
		"教育培训",
		"智能制造",
		"金融服务",
		"医疗健康",
		"新能源",
		"文化传媒"
	];
	const nameA = [
		"远山",
		"青木",
		"星火",
		"云梯",
		"白鹭",
		"峰行",
		"澄明",
		"瀚海",
		"微光",
		"蓝湾"
	];
	const nameB = [
		"科技",
		"网络",
		"智能",
		"数字",
		"信息",
		"创新",
		"云科",
		"数据"
	];
	const accounts = [];
	for (let i = 1; i <= 100; i++) {
		const tier = p.weighted([
			["免费版", 28],
			["标准版", 30],
			["专业版", 28],
			["旗舰版", 14]
		]);
		const seatQuota = tier === "免费版" ? p.int(5, 20) : tier === "标准版" ? p.int(20, 80) : tier === "专业版" ? p.int(80, 300) : p.int(300, 1200);
		accounts.push({
			account_id: "AC" + (1e3 + i),
			company_code: nameA[i % nameA.length] + nameB[i * 3 % nameB.length] + (i > 80 ? String(i) : ""),
			industry: p.pick(industries),
			size_band: p.weighted([
				["1-50人", 30],
				["51-200人", 32],
				["201-500人", 22],
				["501-1000人", 12],
				["1000人以上", 4]
			]),
			plan_tier: tier,
			region: p.weighted([
				["华东", 34],
				["华北", 24],
				["华南", 24],
				["西南", 12],
				["海外", 6]
			]),
			onboard_month: "2026-" + pad(p.int(1, 11)),
			success_owner: "CSM-0" + p.int(1, 8),
			seat_quota: seatQuota
		});
	}
	const modules = [
		"协同文档",
		"自动化流程",
		"数据看板",
		"开放接口",
		"权限管理",
		"智能问答"
	];
	const featureAdoption = [];
	for (const m of [
		"2026-10",
		"2026-11",
		"2026-12"
	]) for (const acc of accounts) {
		const seats = Number(acc.seat_quota);
		const actSeats = Math.max(1, Math.min(seats, Math.round(seats * (.25 + p.int(0, 55) / 100))));
		featureAdoption.push({
			stat_month: m,
			account_id: acc.account_id,
			module_name: p.pick(modules),
			active_seats: actSeats,
			action_count: actSeats * p.int(15, 120),
			ai_call_count: p.int(0, actSeats * 12),
			storage_gb: Math.round(p.money(.5, seats * 1.8) * 10) / 10
		});
	}
	const supportTickets = [];
	const ticketCats = [
		"账号与权限",
		"数据导入导出",
		"同步异常",
		"计费疑问",
		"功能建议",
		"缺陷反馈"
	];
	for (let i = 1; i <= 200; i++) {
		const pr = p.weighted([
			["P0紧急", 5],
			["P1高", 20],
			["P2中", 45],
			["P3低", 30]
		]);
		const baseMin = pr === "P0紧急" ? p.int(3, 25) : pr === "P1高" ? p.int(10, 60) : p.int(20, 240);
		supportTickets.push({
			ticket_id: "TK" + pad(i, 5),
			account_id: p.pick(accounts).account_id,
			created_at: fmtDateTime(/* @__PURE__ */ new Date("2026-10-01T00:00:00"), p.int(0, 7430400)),
			channel: p.weighted([
				["在线客服", 40],
				["工单系统", 30],
				["邮件", 18],
				["专属服务群", 12]
			]),
			priority: pr,
			category: p.pick(ticketCats),
			first_reply_min: baseMin,
			resolve_hours: Math.round((pr === "P0紧急" ? p.money(.5, 8) : p.money(1, 48)) * 10) / 10,
			csat_score: p.weighted([
				["5", 45],
				["4", 30],
				["3", 12],
				["未评价", 13]
			])
		});
	}
	const releases = [];
	for (let i = 1; i <= 48; i++) {
		const major = i % 12 === 0;
		releases.push({
			release_id: "REL" + pad(i, 3),
			version_tag: "v" + (3 + Math.floor((i - 1) / 24)) + "." + Math.floor((i - 1) / 4) % 6 + "." + (i - 1) % 4,
			release_date: fmtDate(new Date((/* @__PURE__ */ new Date("2025-12-01")).getTime() + i * 7 * 86400 * 1e3)),
			release_type: i % 9 === 0 ? "紧急热修复" : major ? "功能大版本" : "常规迭代",
			feature_count: major ? p.int(8, 20) : p.int(1, 8),
			bugfix_count: p.int(3, 25),
			lead_time_days: Math.round(p.money(3, 28) * 10) / 10,
			rollback_flag: i % 11 === 0 ? 1 : 0
		});
	}
	const incidents = [];
	for (let i = 1; i <= 36; i++) {
		const sev = p.weighted([
			["S1致命", 8],
			["S2严重", 32],
			["S3一般", 60]
		]);
		incidents.push({
			incident_id: "IN" + pad(i, 4),
			component: p.pick([
				"统一登录",
				"文件存储",
				"实时同步",
				"消息推送",
				"报表引擎"
			]),
			severity: sev,
			start_time: fmtDateTime(/* @__PURE__ */ new Date("2026-07-01T00:00:00"), p.int(0, 1512e4)),
			duration_min: sev === "S1致命" ? p.int(60, 240) : sev === "S2严重" ? p.int(25, 120) : p.int(5, 45),
			cause_type: p.pick([
				"代码缺陷",
				"配置变更",
				"云资源故障",
				"流量突增",
				"慢查询"
			]),
			review_status: p.weighted([["已复盘", 78], ["待复盘", 22]])
		});
	}
	return {
		id: "builtin-saas",
		name: "示例 · SaaS 产品运营与客户成功（模拟数据）",
		folderName: "saas",
		tags: [
			"示例数据",
			"SaaS运营",
			"模拟"
		],
		overview: {
			summary: "SaaS 软件产品运营与客户成功模拟数据集（虚构数据，含企业账户、功能使用、支持工单、版本发布、服务事故 5 张表，不含任何电商订单/SKU 数据）",
			when_to_use: "适合练习软件行业 SaaS 运营分析：套餐层级与行业分布、功能模块渗透率与活跃度、客户成功工单响应与满意度、版本交付节奏与回滚率、服务稳定性与故障根因复盘。",
			when_not_to_use: "全部为虚构模拟数据，仅用于功能体验与分析练习；电商零售成交额、商品毛利或物流分析请使用电商零售示例源。",
			keywords: [
				"示例数据",
				"模拟数据",
				"SaaS",
				"产品运营",
				"客户成功",
				"功能渗透",
				"工单满意度",
				"版本发布",
				"服务可用性"
			]
		},
		rules: [
			{
				kind: "业务规则",
				rules_name: "SaaS 模拟数据边界声明",
				origin: "business",
				content: "本数据源公司与工单数据均由固定种子算法虚构生成，不包含任何真实企业商业机密；分析结论仅用于产品运营分析演示与 SQL 练习，回答时应提示数据为模拟数据。"
			},
			{
				kind: "连表规则",
				rules_name: "五表关联键与粒度差异",
				origin: "engineer",
				content: "accounts.account_id 与 feature_adoption.account_id、support_tickets.account_id 关联；releases 与 incidents 是平台侧事件表（无 account_id 外键，不要强行按账户 JOIN）。feature_adoption 的粒度是「月份 + 账户 + 模块」，汇总单账户活跃席位数时若跨模块 SUM(active_seats) 会重复计算同一人，必须说明口径或用模块去重分析。"
			},
			{
				kind: "计算公式",
				rules_name: "服务可用性损失分钟估算口径",
				origin: "business",
				content: "平台侧月度不可用时长可基于 incidents 表按 start_time 所在月份汇总 duration_min（注意：incidents 为合成样本事件而非全量监控探针，输出时需说明是按样本事故记录统计的累计故障时长，非严格 SLA 百分比，除非用户给出月度总分钟数 43200 作为分母假设）。"
			}
		],
		tables: [
			{
				tableId: "accounts",
				displayName: "企业账户维度表",
				columns: [
					"account_id",
					"company_code",
					"industry",
					"size_band",
					"plan_tier",
					"region",
					"onboard_month",
					"success_owner",
					"seat_quota"
				],
				rows: accounts,
				summary: "SaaS 企业团队账户维度表（模拟签约企业档案，含行业、团队规模带、套餐版本、区域、开通月份与席位数配额）",
				grain: "一行 = 一个企业团队账户（account_id 唯一）",
				when_to_use: "分析套餐层级结构、不同行业与团队规模分布、各客户成功负责人（CSM）名下客户数与席位配额，以及与功能使用或工单表关联做分层运营分析。",
				when_not_to_use: "本表不含月度实际活跃使用数据或具体工单明细，需关联 feature_adoption 或 support_tickets 才能分析使用深度。",
				keywords: [
					"企业账户",
					"套餐",
					"行业分布",
					"客户成功",
					"席位配额",
					"开通月份",
					"CSM"
				],
				rules: [
					{
						kind: "业务规则",
						rules_name: "套餐版本与席位数关系说明",
						origin: "business",
						content: "plan_tier（免费版/标准版/专业版/旗舰版）决定大致席位数配额范围；统计客户数量按 COUNT(*) 或 COUNT(DISTINCT account_id)，统计潜在席位规模用 SUM(seat_quota)，两者含义不同需在汇报中区分。"
					},
					{
						kind: "连表规则",
						rules_name: "账户维度与明细事实关联",
						origin: "engineer",
						content: "accounts.account_id 一对多关联 feature_adoption.account_id 与 support_tickets.account_id；按套餐统计工单数或月均使用量时建议先按 account_id + 月份/类别预聚合再 JOIN，防止一对多放大。"
					},
					{
						kind: "枚举场景",
						rules_name: "套餐与行业枚举值",
						origin: "business",
						content: "常用分组字段取值集合：",
						cases: [{
							scene: "套餐层级 plan_tier",
							values: [
								"免费版",
								"标准版",
								"专业版",
								"旗舰版"
							]
						}, {
							scene: "所属行业 industry",
							values: [
								"互联网软件",
								"教育培训",
								"智能制造",
								"金融服务",
								"医疗健康",
								"新能源",
								"文化传媒"
							]
						}]
					},
					{
						kind: "示例 SQL",
						rules_name: "各套餐层级账户数与席位配额汇总",
						origin: "engineer",
						content: "查看各套餐的客户账户数量与总席位配额：",
						sql: "SELECT plan_tier, COUNT(*) AS account_cnt, SUM(seat_quota) AS total_seat_quota FROM accounts GROUP BY plan_tier ORDER BY total_seat_quota DESC"
					}
				]
			},
			{
				tableId: "feature_adoption",
				displayName: "功能使用月度表",
				columns: [
					"stat_month",
					"account_id",
					"module_name",
					"active_seats",
					"action_count",
					"ai_call_count",
					"storage_gb"
				],
				rows: featureAdoption,
				summary: "产品功能模块月度使用明细表（模拟数据，按月份 × 账户 × 模块记录活跃席位、使用动作次数、AI 调用量与存储用量）",
				grain: "一行 = 一个账户在某个月对某一个功能模块的使用汇总（stat_month + account_id + module_name）",
				when_to_use: "分析各功能模块活跃席位规模、动作使用频次、AI 功能渗透与调用趋势、模块间月度对比（2026-10 至 2026-12）时使用。",
				when_not_to_use: "由于同一账户在同一月份会使用多个模块，不能直接把不同模块的 active_seats 相加当作「总活跃用户数」；跨模块去重人数需要用户级明细（本表为模块粒度汇总）。",
				keywords: [
					"功能使用",
					"活跃席位",
					"模块渗透",
					"使用频次",
					"AI调用",
					"存储用量",
					"月度趋势"
				],
				rules: [
					{
						kind: "业务规则",
						rules_name: "跨模块活跃席位不可直接相加",
						origin: "business",
						content: "本表粒度是「月份+账户+模块」，同一员工在同月可能使用多个模块。跨模块汇总时说明这是「模块活跃席位人次」而非去重人数；只有按单一模块跨月对比或单账户内看单模块时才直接聚合 active_seats。"
					},
					{
						kind: "计算公式",
						rules_name: "AI 功能调用渗透率参考公式",
						origin: "business",
						content: "AI 人均调用强度 = SUM(ai_call_count) / NULLIF(SUM(active_seats), 0)（在同一 stat_month 和 module_name 内比较，避免跨模块分母重复放大）；月度环比增长率 = (本月值 - 上月值) / 上月值。"
					},
					{
						kind: "示例 SQL",
						rules_name: "各功能模块月度活跃席位与动作趋势",
						origin: "engineer",
						content: "按月与功能模块汇总活跃席位数（人次口径）与操作动作总数：",
						sql: "SELECT stat_month, module_name, SUM(active_seats) AS seat_hits, SUM(action_count) AS total_actions FROM feature_adoption WHERE stat_month >= '2026-10' GROUP BY stat_month, module_name ORDER BY stat_month ASC, seat_hits DESC"
					}
				]
			},
			{
				tableId: "support_tickets",
				displayName: "支持工单表",
				columns: [
					"ticket_id",
					"account_id",
					"created_at",
					"channel",
					"priority",
					"category",
					"first_reply_min",
					"resolve_hours",
					"csat_score"
				],
				rows: supportTickets,
				summary: "客户服务支持工单表（模拟售后工单记录，含优先级、问题类别、首次响应分钟、解决耗时与满意度评分）",
				grain: "一行 = 一张支持工单（ticket_id 唯一）",
				when_to_use: "分析工单量趋势、P0/P1 高优工单占比、各问题类别（权限/导入导出/同步/缺陷等）分布、首次响应时长、解决时效与满意度评分时使用。",
				when_not_to_use: "csat_score 含「未评价」文本值，不能直接对整列求平均；满意度均值需只统计数字评分记录。",
				keywords: [
					"工单",
					"客户支持",
					"响应时长",
					"解决耗时",
					"满意度",
					"CSAT",
					"优先级",
					"售后问题"
				],
				rules: [
					{
						kind: "业务规则",
						rules_name: "满意度评分排除「未评价」",
						origin: "business",
						content: "csat_score 混合了数字评分（1~5）与文本「未评价」。计算平均满意度或好评率时必须先过滤 csat_score <> '未评价'（或 CAST 为数值），并同时报告评价回收率（已评价工单数 / 总工单数）。"
					},
					{
						kind: "计算公式",
						rules_name: "高优工单占比公式",
						origin: "business",
						content: "高优先级工单占比 = priority IN ('P0紧急', 'P1高') 的工单数 / 全部工单数 COUNT(*)；平均首次响应分钟 = AVG(first_reply_min)。"
					},
					{
						kind: "枚举场景",
						rules_name: "优先级与工单类别枚举",
						origin: "business",
						content: "工单核心分类字段取值：",
						cases: [{
							scene: "优先级 priority",
							values: [
								"P0紧急",
								"P1高",
								"P2中",
								"P3低"
							]
						}, {
							scene: "问题类别 category",
							values: [
								"账号与权限",
								"数据导入导出",
								"同步异常",
								"计费疑问",
								"功能建议",
								"缺陷反馈"
							]
						}]
					},
					{
						kind: "示例 SQL",
						rules_name: "各优先级工单响应与满意度表现",
						origin: "engineer",
						content: "按优先级统计工单量、平均首次响应分钟及已评价工单满意度均值：",
						sql: "SELECT priority, COUNT(*) AS ticket_cnt, ROUND(AVG(first_reply_min), 1) AS avg_reply_min, ROUND(AVG(CASE WHEN csat_score <> '未评价' THEN CAST(csat_score AS REAL) END), 2) AS avg_csat FROM support_tickets GROUP BY priority ORDER BY ticket_cnt DESC"
					}
				]
			},
			{
				tableId: "releases",
				displayName: "版本发布表",
				columns: [
					"release_id",
					"version_tag",
					"release_date",
					"release_type",
					"feature_count",
					"bugfix_count",
					"lead_time_days",
					"rollback_flag"
				],
				rows: releases,
				summary: "产品版本发布记录表（模拟研发发版数据，含版本号、发布类型、新特性数、缺陷修复数、交付周期与回滚标记）",
				grain: "一行 = 一次软件版本发布（release_id 唯一）",
				when_to_use: "分析发版频率、功能大版本与热修复节奏、平均需求交付周期（lead_time_days）、缺陷修复强度与发版回滚率时使用。",
				when_not_to_use: "本表是平台研发发版指标，与企业账户（accounts）无直接外键关联，不要按账户拆分版本发布数。",
				keywords: [
					"版本发布",
					"发版频率",
					"交付周期",
					"回滚率",
					"研发效能",
					"热修复"
				],
				rules: [
					{
						kind: "计算公式",
						rules_name: "版本回滚率公式",
						origin: "business",
						content: "回滚率 = SUM(rollback_flag) / COUNT(*)（rollback_flag 取值 1 表示回滚、0 表示未回滚）；平均交付周期 = AVG(lead_time_days)。"
					},
					{
						kind: "业务规则",
						rules_name: "交付周期分析排除极端热修复建议",
						origin: "business",
						content: "分析常规功能迭代交付效率时，建议按 release_type 分组对比（紧急热修复 lead_time_days 口径往往为补丁当天上线，与功能版本混合求均值会拉低均值）。"
					},
					{
						kind: "枚举场景",
						rules_name: "版本发布类型枚举",
						origin: "business",
						content: "release_type 三种发版类型：",
						cases: [{
							scene: "版本发布类型",
							values: [
								"功能大版本",
								"常规迭代",
								"紧急热修复"
							]
						}]
					},
					{
						kind: "示例 SQL",
						rules_name: "各发布类型平均交付周期与回滚次数",
						origin: "engineer",
						content: "按版本发布类型统计发布次数、平均交付周期与回滚次数：",
						sql: "SELECT release_type, COUNT(*) AS release_cnt, ROUND(AVG(lead_time_days), 1) AS avg_lead_days, SUM(rollback_flag) AS rollback_cnt FROM releases WHERE release_date >= '2025-12-01' GROUP BY release_type ORDER BY release_cnt DESC"
					}
				]
			},
			{
				tableId: "incidents",
				displayName: "服务事故表",
				columns: [
					"incident_id",
					"component",
					"severity",
					"start_time",
					"duration_min",
					"cause_type",
					"review_status"
				],
				rows: incidents,
				summary: "线上服务稳定性事故表（模拟故障事件记录，含故障组件、严重级别、持续分钟数、根因类型与复盘状态）",
				grain: "一行 = 一次线上故障事故记录（incident_id 唯一）",
				when_to_use: "分析各系统组件（登录/存储/同步/推送/报表）故障次数、S1/S2 严重事故分布、故障持续时长、根因归因 Top 榜与复盘完成率时使用。",
				when_not_to_use: "记录数为抽样模拟的故障清单，不应直接外推为全公司正式 SLA 达标率（除非用户明确以给定月份总分钟数为分母估算不可用占比）。",
				keywords: [
					"故障",
					"事故",
					"稳定性",
					"S1故障",
					"根因分析",
					"持续时长",
					"复盘"
				],
				rules: [
					{
						kind: "业务规则",
						rules_name: "事故时长聚合粒度说明",
						origin: "business",
						content: "统计故障影响时长时按 start_time 归属月份或组件分组 SUM(duration_min)；注意同一起事故跨组件若存在多条独立 incident_id 记录应分别按事件计数，跨月长事故如需精确分摊需额外说明简化口径。"
					},
					{
						kind: "枚举场景",
						rules_name: "事故级别与影响组件枚举",
						origin: "business",
						content: "severity 与 component 常用取值：",
						cases: [{
							scene: "严重级别 severity",
							values: [
								"S1致命",
								"S2严重",
								"S3一般"
							]
						}, {
							scene: "故障组件 component",
							values: [
								"统一登录",
								"文件存储",
								"实时同步",
								"消息推送",
								"报表引擎"
							]
						}]
					},
					{
						kind: "示例 SQL",
						rules_name: "各根因类型事故次数与累计时长排行",
						origin: "engineer",
						content: "统计不同根因类型导致的故障次数与累计持续分钟数：",
						sql: "SELECT cause_type, COUNT(*) AS incident_cnt, SUM(duration_min) AS total_downtime_min FROM incidents WHERE duration_min >= 10 GROUP BY cause_type ORDER BY incident_cnt DESC, total_downtime_min DESC"
					}
				]
			}
		]
	};
}
function buildAllSpecs() {
	return [buildEcommerceSpec(), buildSaasSpec()];
}
/** 检查预置源注册时不覆盖同名但已存在的用户自建源 */
async function addSourceIfAbsent(store, spec, folder) {
	if ((await store.listSources()).some((s) => s.id === spec.id)) return;
	await store.addSource({
		id: spec.id,
		kind: "local",
		name: spec.name,
		visibility: "personal",
		owner: "data-voice-builtin",
		params: { rootPath: folder },
		tags: spec.tags.slice()
	});
}
/**
* 首次初始化两个内置模拟数据源（CSV 文件夹 + 完整预置数据档案）。
* 幂等保护：marker 文件存在时直接返回（不重新注册已删除的源、不覆盖用户改过的档案）。
*/
async function ensureBuiltinSamplesSeeded(store, dataDir, tenant) {
	const baseDir = path.join(dataDir, "builtin-samples");
	const markerPath = path.join(baseDir, "seed-v1.json");
	if (fs.existsSync(markerPath)) return {
		seeded: false,
		sourceIds: Array.from(BUILTIN_SAMPLE_SOURCE_IDS)
	};
	const specs = buildAllSpecs();
	fs.mkdirSync(baseDir, { recursive: true });
	for (const spec of specs) {
		const folder = path.join(baseDir, spec.folderName);
		fs.mkdirSync(folder, { recursive: true });
		for (const t of spec.tables) {
			const fp = path.join(folder, t.tableId + ".csv");
			if (!fs.existsSync(fp)) fs.writeFileSync(fp, toCsv(t.rows, t.columns), "utf8");
		}
		await addSourceIfAbsent(store, spec, folder);
		const existSrcProf = await store.readProfile(tenant, spec.id, void 0, "local").catch(() => null);
		if (!existSrcProf || existSrcProf.rules.length === 0) {
			await store.approveRule(tenant, {
				sourceId: spec.id,
				sourceKind: "local",
				displayName: spec.name,
				direct: {
					action: "update_overview",
					overview: spec.overview,
					rationale: "预置模拟数据源初始概述（模拟数据说明）"
				}
			});
			for (const r of spec.rules) await store.approveRule(tenant, {
				sourceId: spec.id,
				sourceKind: "local",
				direct: {
					action: "add_rule",
					kind: r.kind,
					rules_name: r.rules_name,
					content: r.content,
					origin: r.origin || "business",
					...r.sql ? { sql: r.sql } : {},
					...r.cases ? { cases: r.cases } : {},
					rationale: "预置模拟数据源跨表通用规则"
				}
			});
		}
		for (const t of spec.tables) {
			const exist = await store.readProfile(tenant, spec.id, t.tableId, "local").catch(() => null);
			await refreshTableProfile(store, tenant, spec.id, t.tableId, t.displayName).catch(() => {});
			if (!exist || exist.rules.length === 0) {
				await store.approveRule(tenant, {
					sourceId: spec.id,
					tableId: t.tableId,
					sourceKind: "local",
					displayName: t.displayName,
					direct: {
						action: "update_overview",
						overview: {
							summary: t.summary,
							when_to_use: t.when_to_use,
							when_not_to_use: t.when_not_to_use,
							grain: t.grain,
							keywords: t.keywords
						},
						rationale: "预置模拟表初始概述（模拟数据说明）"
					}
				});
				for (const r of t.rules) await store.approveRule(tenant, {
					sourceId: spec.id,
					tableId: t.tableId,
					sourceKind: "local",
					direct: {
						action: "add_rule",
						kind: r.kind,
						rules_name: r.rules_name,
						content: r.content,
						origin: r.origin || "business",
						...r.sql ? { sql: r.sql } : {},
						...r.cases ? { cases: r.cases } : {},
						rationale: "预置模拟表业务规则与示例"
					}
				});
			}
		}
	}
	fs.writeFileSync(markerPath, JSON.stringify({
		version: 1,
		seededAt: (/* @__PURE__ */ new Date()).toISOString(),
		sourceIds: specs.map((s) => s.id)
	}, null, 2) + "\n", "utf8");
	return {
		seeded: true,
		sourceIds: specs.map((s) => s.id)
	};
}
// src/ref-context.ts
function attrOf(head, key) {
	const m = head.match(new RegExp(key + "=\"([^\"]*)\""));
	return m ? m[1].split("&quot;").join("\"").split("&amp;").join("&").split("&lt;").join("<").split("&gt;").join(">") : "";
}
/** 提取文本中的 <data_source .../> 引用；cleanText 把标签替换为普通可读的 @名称（后续 step 不再重复展开，跟官方 session-reference 同理）。 */
function extractDataSourceRefs(text) {
	const s = String(text || "");
	if (!s.includes("<data_source")) return {
		cleanText: s,
		refs: []
	};
	const refs = [];
	let out = "";
	let pos = 0;
	while (pos < s.length) {
		const idx = s.indexOf("<data_source ", pos);
		if (idx < 0) {
			out += s.slice(pos);
			break;
		}
		out += s.slice(pos, idx);
		const gt = s.indexOf(">", idx);
		if (gt < 0) {
			out += s.slice(idx);
			break;
		}
		let end = gt + 1;
		if (s[gt - 1] !== "/") {
			const ci = s.indexOf("</data_source>", gt);
			end = ci >= 0 ? ci + 14 : gt + 1;
		}
		const head = s.slice(idx, gt + 1);
		const sid = attrOf(head, "sourceId") || attrOf(head, "ref").replace(/^src:/, "");
		const tid = attrOf(head, "tableId");
		const label = attrOf(head, "label") || sid;
		if (sid) {
			refs.push({
				sourceId: sid,
				...tid ? { tableId: tid } : {},
				label
			});
			out += "@" + label;
		} else out += s.slice(idx, end);
		pos = end;
	}
	return {
		cleanText: out,
		refs
	};
}
function targetSummary(cfg) {
	const p = cfg.params || {};
	if (cfg.kind === "local") return "本地路径: " + String(p.rootPath || "");
	if (cfg.kind === "sqlite") return "SQLite 文件: " + String(p.dbPath || "");
	if (cfg.kind === "pg" || cfg.kind === "mysql" || cfg.kind === "clickhouse") return "服务器: " + String(p.host || "127.0.0.1") + ":" + String(p.port || "") + (p.database ? "/" + p.database : "");
	if (cfg.kind === "bq") return "GCP 项目: " + String(p.projectId || "") + (p.dataset ? "，数据集: " + p.dataset : "");
	if (p.url) return "在线链接: " + String(p.url);
	return "";
}
function renderProfileRulesText(p, label) {
	if (!p) return "";
	const out = [];
	out.push("### " + label);
	const ov = p.overview;
	if (ov) out.push("- 概述：" + (ov.summary || "") + "；适用场景：" + (ov.when_to_use || "") + (ov.when_not_to_use ? "；不适用：" + ov.when_not_to_use : ""));
	if (Array.isArray(p.rules) && p.rules.length) for (const r of p.rules) {
		const casesSuffix = Array.isArray(r.cases) && r.cases.length ? "；取值对照：" + r.cases.map((c) => String(c && c.scene || "") + "=[" + (c && c.values || []).join("/") + "]").join("；") : "";
		out.push("- 规则 #" + r.rules_id + "【" + (r.kind || "业务规则") + "】" + r.rules_name + "：" + r.content + casesSuffix + (r.sql ? "（参考 SQL：" + r.sql + "）" : ""));
	}
	else out.push("- （暂无已批准正式规则）");
	return out.join("\n");
}
async function buildDataSourceContextPayload(store, refs, tenant) {
	const all = await store.listSources();
	const uniq = [];
	const seen = /* @__PURE__ */ new Set();
	for (const r of refs) {
		const k = r.sourceId + "::" + (r.tableId || "");
		if (seen.has(k) || uniq.length >= 3) continue;
		seen.add(k);
		uniq.push(r);
	}
	const blocks = [];
	const deliveredKeys = /* @__PURE__ */ new Set();
	for (const r of uniq) {
		const cfg = all.find((s) => s.id === r.sourceId) || all.find((s) => s.name === r.sourceId);
		if (!cfg) {
			blocks.push("## 数据源 " + r.sourceId + "：未在注册表中找到");
			continue;
		}
		const adapter = getAdapter(cfg.kind);
		const lines = [];
		lines.push("## 数据源：" + cfg.name + "（sourceId=" + cfg.id + "）");
		lines.push("类型: " + (KIND_LABEL[cfg.kind] || cfg.kind) + "（kind=" + cfg.kind + "）" + (targetSummary(cfg) ? "；" + targetSummary(cfg) : ""));
		try {
			const srcProf = await store.readProfile(tenant, cfg.id, void 0, cfg.kind).catch(() => null);
			const srcRuleText = renderProfileRulesText(srcProf, "所属数据源档案（源级通用规则，查该源任何表都必须遵守）");
			if (srcProf && srcProf.rules.length) {
				lines.push(srcRuleText);
				lines.push("");
				deliveredKeys.add("src:" + cfg.id);
			}
			if (r.tableId) {
				const tProf = await store.readProfile(tenant, cfg.id, r.tableId, cfg.kind).catch(() => null);
				const tRuleText = renderProfileRulesText(tProf, "目标表数据档案（正式规则，优先级最高）");
				if (tProf && (tProf.rules.length || tProf.overview_status === "ready")) {
					lines.push(tRuleText);
					lines.push("");
					if (tProf.rules.length > 0) deliveredKeys.add("tbl:" + cfg.id + ":" + r.tableId);
				}
				const rows = await adapter.sampleRows(cfg, r.tableId, 10);
				const cols = Array.from(new Set(rows.flatMap((x) => Object.keys(x || {}))));
				lines.push("目标表: " + r.tableId + "（列: " + cols.join(", ") + "）");
				lines.push("以下是插件预读的少量真实样本（最多 10 行，返回 " + rows.length + " 行，仅供理解字段格式）：");
				lines.push(renderMarkdownTable(rows.slice(0, 10)));
			} else {
				const mine = (await store.listTableProfiles(tenant).catch(() => [])).filter((x) => x.profile.source_id === cfg.id).map((x) => "- 表 " + x.tableId + "：" + (x.profile.overview.summary || "") + "（适用：" + (x.profile.overview.when_to_use || "") + "）");
				const refsList = await adapter.listTables(cfg);
				lines.push("源内共 " + refsList.length + " 张表。");
				if (mine.length) lines.push("已知表概述：\n" + mine.slice(0, 20).join("\n"));
				const previewTables = refsList.slice(0, 3);
				for (const t of previewTables) try {
					const rows = await adapter.sampleRows(cfg, t.tableId, 5);
					const cols = Array.from(new Set(rows.flatMap((x) => Object.keys(x || {}))));
					lines.push("### 表 " + t.tableId + "（列: " + cols.join(", ") + "；精简样本 " + rows.length + " 行）\n" + renderMarkdownTable(rows.slice(0, 5)));
				} catch {}
				if (refsList.length > previewTables.length) lines.push("其余表名: " + refsList.slice(3, 40).map((t) => t.tableId).join(", "));
			}
		} catch (e) {
			lines.push("预读数据时遇到错误（可用 datavoice_query 查询）: " + String(e.message).slice(0, 200));
		}
		lines.push("");
		if (r.tableId) lines.push("【执行纪律】① 上方暗号/固定话术、计算公式、过滤条件与枚举口径是硬约束必须严格执行（涉及哪张表的数据就告知哪张表约定的暗号），无需再调 datavoice_read_profile 重读已注入规则。② 反问规则从严触发：仅当用户问题完全缺少关键统计对象、严格命中规则描述场景时才先确认；用户已给出明确指标/时间窗口/维度时直接按默认口径算完出结论，末尾用一行注明口径假设即可，严禁抛多道选择题问卷打断输出。③ 全量精确统计只走 datavoice_query（sourceId: \"" + cfg.id + "\"，支持一次传 queries: [{name, sql}] 批量合并多条 SQL 减少轮次；scope=full 即全量精确值，scope=sample 才是截断样本），严禁用 bash/read 翻底层原始 CSV 文件数行数。PTC 模式下插件会在你查询后自动补齐本次涉及且未下发过的表规则（看到补充块直接遵守，无需自己 inspect rulesContext）。results[] 每项字段为 name（等同 label）/columns/rows/rowCount/scope/error，直接 inspect（r.error ? inspect(r.name, r.error) : inspect(r.name, r.rows)，不要每次打印恒 undefined 的 r.error）。④ 【方法路由 · 优先加载方法论 Skill】无需加载「datavoice-table-matching」：体检/清洗排雷先加载「datavoice-processing」，指标/趋势/环比/漏斗留存加载「datavoice-analysis」，归因/活动效果加载「datavoice-insight」。加载 Skill 后直接用正文方法开算，无需额外 read data-profile-integration.md；差额/占比/环比优先用 Skill 脚本一次算准（支持 --input - 读 JSON stdin；路径前缀取 s.resourceBase.path，execFileSync 第一个参数必须写 process.execPath 而非裸 'node' 防沙箱 PATH 找不到），不在思考链里逐项手算。⑤ 报告面向业务用户用业务语言：结论先行、紧凑表格，不写 scope/rulesContext/工具名等内部黑话，也不主动向用户推销「是否沉淀规则提案」（用户明确要求时除外）。⑥ 宽泛开放问题控步数：用户只问「生意怎么样/帮我看看」时，要么一句话简短确认关注点，要么 3~5 步内做轻量快速概览（Skill 首次加载后用 globalThis.__dvSkillDir 存脚本目录不再重载，查询结果按业务名存 globalThis.__dvData 避免 r/r2/r3 串号，一次批量 SQL 拿核心趋势与结构即可，严禁十几步全表穷举）。");
		else lines.push("【执行纪律 · 渐进披露】① 上方已附「数据源档案」源级正式规则与各表概述，但不含各表的表级正式规则——不要把概述当成表级规则；暗号/固定话术/公式/枚举口径为硬约束（用了哪张表数据就告知哪张表暗号）。② 直接用 datavoice_query 查数即可：工具会自动识别 SQL/参数涉及的表并附上这些表的正式规则（直接工具调用附在结果上方；PTC run_code 模式下插件自动把当前会话尚未下发过的规则补齐注入到下一步上下文，且同表规则绝不重复下发——你只需 inspect 数据行，无需手动 inspect rulesContext，也不用为拿规则调 read_profile）。一次传 queries: [{name, sql}] 批量合并多条统计 SQL 减少往返（results[] 每项含 name/label、rows、rowCount、scope、error；scope=full 为全量精确值），严禁 bash 翻底层原始文件数行数。③ 反问规则仅在用户问题完全缺少关键统计对象、严格命中其场景时才先确认；问题已明确给出指标/时间窗/维度时按默认口径直接算完出结论，末尾一行注明口径即可，不抛口径问卷。④ 仅在需要完整列定义/连表细节时批量读 2~3 张 read_profile，绝不对全源逐表预读，也不需要加载 datavoice-table-matching。⑤ 【方法路由 · 第一步加载方法论 Skill】概况体检/数据质量/清洗去重/关联排雷直接加载「datavoice-processing」；指标分析/同比环比/趋势/结构/漏斗/留存加载「datavoice-analysis」；原因归因/活动效果/预测加载「datavoice-insight」——Skill 正文已含数说联动规则与脚本用法，加载后直接开算（无需额外 read data-profile-integration.md），差额占比优先用 Skill 脚本（--input - 吃 JSON stdin）算准别手算。⑥ 报告面向业务用户用业务语言，结论先行、紧凑呈现，不出现 scope/工具名等内部词汇，不主动推销规则提案。⑦ 宽泛开放问题（如「生意怎么样」）要么一句话确认关注点，要么 3~5 步内轻量概览核心趋势与结构（Skill 路径存 globalThis.__dvSkillDir 复用不重载、查询结果按业务名存 globalThis.__dvData 防变量串号），严禁十几步全表穷举。");
		blocks.push(lines.join("\n"));
	}
	if (!blocks.length) return {
		text: "",
		deliveredKeys
	};
	return {
		text: [
			"## 用户引用的数据源内容与数据档案快照（数说插件预读取，只读）",
			"",
			"以下是用户通过 @ 引用的数据源对应的【数据档案正式规则】与【真实样本】。注意：数据档案规则是用户本人审批沉淀的业务规范，必须优先遵守：",
			"",
			"<referenced-data-sources>",
			"",
			...blocks,
			"",
			"</referenced-data-sources>"
		].join("\n"),
		deliveredKeys
	};
}
/** 官方 session-reference 同构的 pre-step 消息展开：替换原消息中的标签为 @名称，并紧跟附加上下文 user 消息（只处理 source.kind==='user'，不重复注入）。 */
async function expandDataSourceInMessages(messages, store, tenant = "default", onExpanded) {
	if (!Array.isArray(messages) || !messages.length) return messages;
	const out = [];
	let changed = false;
	for (let mi = 0; mi < messages.length; mi++) {
		const m = messages[mi];
		if (!m || !m.source || m.source.kind !== "user" || !Array.isArray(m.content)) {
			out.push(m);
			continue;
		}
		const textSoFar = m.content.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
		let hasSnapshotAfter = false;
		for (let k = mi + 1; k < Math.min(messages.length, mi + 5); k++) {
			const nx = messages[k];
			if (!nx) break;
			const nxText = Array.isArray(nx.content) ? nx.content.map((b) => b && b.text || "").join("\n") : String(nx.content || "");
			if (nx.source && nx.source.kind === "plugin:data-voice" && nxText.includes("## 用户引用的数据源内容与数据档案快照")) {
				hasSnapshotAfter = true;
				break;
			}
			if (nx.source && nx.source.kind === "user") break;
		}
		if (!textSoFar.includes("<data_source") && hasSnapshotAfter) {
			out.push(m);
			continue;
		}
		let anyRef = false;
		const pendingRefs = [];
		const plainJoined = m.content.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
		const plainRefs = [];
		if (!plainJoined.includes("<data_source") && plainJoined.includes("@")) try {
			const allSrc = await store.listSources();
			const _atRe = /@([A-Za-z0-9_\u4e00-\u9fa5-]{1,64})(?:\.([A-Za-z0-9_\u4e00-\u9fa5-]{1,128}))?/g;
			const srcTokens = [];
			let _mt = null;
			while ((_mt = _atRe.exec(plainJoined)) !== null) srcTokens.push(_mt);
			let knownTables = null;
			for (const mt of srcTokens) {
				const sTok = mt[1];
				const tTok = mt[2];
				if (!sTok || sTok.toLowerCase() === "session" || sTok.toLowerCase() === "agent") continue;
				const hitSrc = allSrc.find((cfg) => String(cfg.id) === sTok || String(cfg.name) === sTok);
				if (!hitSrc) continue;
				if (!tTok) {
					plainRefs.push({
						sourceId: hitSrc.id,
						label: hitSrc.name || hitSrc.id
					});
					continue;
				}
				if (!knownTables) try {
					knownTables = (await store.listTableProfiles(tenant)).map((x) => ({
						sourceId: x.profile.source_id,
						tableId: x.tableId
					}));
				} catch {
					knownTables = [];
				}
				const pTables = (() => {
					try {
						const raw = hitSrc.params?.tables;
						return Array.isArray(raw) ? raw.map(String) : (typeof raw === "string" ? raw.split(",") : []).map((x) => String(x).trim()).filter(Boolean);
					} catch {
						return [];
					}
				})();
				if (knownTables.some((x) => x.sourceId === hitSrc.id && x.tableId === tTok) || pTables.includes(tTok)) plainRefs.push({
					sourceId: hitSrc.id,
					tableId: tTok,
					label: sTok + "." + tTok
				});
			}
		} catch {}
		const newContent = m.content.map((blk) => {
			if (!blk || blk.type !== "text" || typeof blk.text !== "string") return blk;
			if (blk.text.includes("<data_source")) {
				const parsed = extractDataSourceRefs(blk.text);
				if (parsed.refs.length) {
					anyRef = true;
					for (const r of parsed.refs) pendingRefs.push(r);
					return {
						...blk,
						text: parsed.cleanText
					};
				}
			}
			return blk;
		});
		if (!anyRef && plainRefs.length) {
			for (const r of plainRefs) pendingRefs.push(r);
			anyRef = true;
		}
		if (!anyRef) {
			out.push(m);
			continue;
		}
		changed = true;
		out.push({
			...m,
			content: newContent
		});
		const SNAP_HEADING = "## 用户引用的数据源内容与数据档案快照";
		const mkPluginMsg = (txt) => ({
			id: globalThis.crypto && typeof globalThis.crypto.randomUUID === "function" ? globalThis.crypto.randomUUID() : "dv-" + Date.now() + "-" + Math.random().toString(16).slice(2),
			role: "user",
			source: {
				kind: "plugin:data-voice",
				form: "recall"
			},
			content: [{
				type: "text",
				text: txt
			}]
		});
		try {
			let preTimer;
			const timeoutP = new Promise((resolve) => {
				preTimer = setTimeout(() => resolve({
					text: SNAP_HEADING + "\n\n（数据源预读超时，已跳过自动附加快照；可改用 datavoice_query 按需查询，表级规则会在查询后由插件自动补齐）",
					deliveredKeys: /* @__PURE__ */ new Set(),
					timedOut: true
				}), 8e3);
				if (typeof preTimer.unref === "function") preTimer.unref();
			});
			const buildP = buildDataSourceContextPayload(store, pendingRefs, tenant).then((p) => ({
				...p,
				timedOut: false
			}));
			const won = await Promise.race([buildP, timeoutP]).finally(() => {
				if (preTimer) clearTimeout(preTimer);
			});
			const bodyText = won.text || SNAP_HEADING + "\n\n（该引用暂无额外快照，可直接用 datavoice_query 查询；涉及表的正式规则会在查询后自动补齐）";
			out.push(mkPluginMsg(bodyText));
			if (!won.timedOut && won.text && typeof onExpanded === "function") try {
				onExpanded(won.deliveredKeys);
			} catch {}
		} catch (err) {
			out.push(mkPluginMsg(SNAP_HEADING + "\n\n预读快照生成异常，已跳过（不影响取数，可用 datavoice_query 直接查询，涉及表的正式规则会在查询后自动补齐）。"));
		}
	}
	return changed ? out : messages;
}
const DATA_PROFILE_SKILLS = [{
	name: "datavoice-table-matching",
	description: "数据档案渐进式找表规范（仅在用户未指定具体数据源/表、不知道查哪张表时使用）：用业务关键词召回候选表、批量读 2~3 张规则对比并验证选表。若用户已用 @ 指定数据源/表或上下文已有预读规则，请勿加载本 Skill，直接加载对应分析方法 Skill 并遵守查询自动附带的规则。",
	whenToUse: "用户提出数据查询/分析需求但没有指定具体表或数据源，需要先找到合适的数据表时使用。",
	content: [
		"# datavoice-table-matching — 数据档案渐进式找表规范",
		"",
		"## 〇、职责边界（最高优先级，防止与分析方法 Skill 抢入口）",
		"- 本 Skill 的唯一职责是「用户没有指明查哪张表 / 哪个数据源时，帮模型找准候选表」。",
		"- **当用户已经用 @ 指定了数据源或表（消息里含 <data_source> / <referenced-data-sources> 预读规则），或者已明确说要用哪张表时：绝对不要加载本 Skill！** 数据档案规则已由预读注入与 datavoice_query 自动附带的 rulesContext 完整下发，直接遵守规则即可，不需要找表 Skill 当「读规则前置」。",
		"- 用户已指定数据源/表后的具体干活方法：做数据质量体检/清洗去重/关联排雷请直接加载「datavoice-processing」；算指标/同比环比/结构/漏斗/留存请直接加载「datavoice-analysis」；找涨跌原因/归因/活动效果/预测请直接加载「datavoice-insight」。这些方法论 Skill 与数据档案规则自动联动，不要绕道本找表 Skill。",
		"",
		"## 一、未指定表时：少轮次渐进找表（目标 2~4 次工具内找准候选表）",
		"- **第 1 步 · 提炼核心关键词并检索（1 次工具）**：先理解用户到底想分析什么业务对象/指标，提炼 **2~5 个核心业务名词关键词**（例如用户问「这个月各平台卖货收入如何」→ 提炼「订单 销售 收入 渠道」，不要整句照搬），调用一次 datavoice_profile_overviews({ keyword: \"词1 词2\", limit: 12 })（若已知限定某数据源可加 sourceId）。",
		"  工具会在所有档案头部元数据（概述 summary / 适用 when_to_use / 不适用 when_not_to_use / 关键词 keywords）中打分排序，只返回 Top 候选（带 totalMatchingTables / returnedTables）。若返回 zeroKeywordHit: true，换一组更贴近业务的上位词再试**最多 1 次**；仍 0 命中就停止穷举，直接问用户确认数据方向。",
		"- **第 2 步 · 批量读取 2~3 张候选表完整档案对比（1~2 次工具）**：从上一步结果里挑最像的 **2~3 张候选表**（结合 overview_status、summary、when_to_use、when_not_to_use），调 datavoice_read_profile({ sourceId, tableIds: [\"表A\", \"表B\"] }) **一次批量读取它们的正式规则与源级规则进行对比**（若候选在不同数据源，可同时发多个 datavoice_read_profile 调用）。",
		"- **第 3 步 · 一次批量样本反查验证（0~1 次工具）**：如果对比规则后仍分不清哪张表最合适（或字段枚举值不确定），用**一次** datavoice_query({ sourceId, queries: [{ name: \"t1\", sql: \"...\" }, { name: \"t2\", sql: \"...\" }] }) 批量拉少量样本/枚举分布同时验证多张表，选定最契合用户需求的表。",
		"- **第 4 步 · 规则遵守与先问再算**：候选表选定后，datavoice_query 会在查询结果上方自动附带这些表的正式规则（含暗号/话术、计算公式、枚举口径、连表规则、反问规则）——收到结果后必须读完再作答，反问规则仅在其场景被严格满足（问题缺少关键口径导致无法唯一计算）时才先问；问题已明确给出指标/时间窗/维度时直接按默认口径算完给结论（末尾一行注明口径假设），不要问卷式追问；涉及表的暗号与源级暗号一并告知。确认表后若需做深度指标拆解或归因，再按需加载「datavoice-analysis」或「datavoice-insight」方法论 Skill。",
		"- **取数范围口径**：sqlite / pg / mysql / bq(BigQuery) / clickhouse 走原生 SQL 下推返回 scope=full；非 SQL 源（CSV/Excel/在线表格）若载入行数未达 maxRows 上限（即全量载入未截断）同样返回 scope=full，只有被截断的表才返回 scope=sample 并附样本警告——**仅当返回 scope=sample 时才不可当作全表精确数字汇报，也禁止绕过工具去 bash 翻底层文件**。",
		"",
		"## 二、严格节制的回溯意识（联动 datavoice-rules-archive，禁止每次使用都回溯！）",
		"正常使用且顺利找到表、1~2 次 SQL 就准确拿到结果时**绝对不要发起回溯**，严禁「每用一次表就写一条规则/关键词」。只有出现明显的「高成本探索才找到」「因为档案没写清而错失了本该用的表返工」「用户补充了档案外的新信息」或「取数绕路/口径踩坑或用户主动复盘」时，才在回答完用户问题后按 datavoice-rules-archive Skill 提出精简的回溯补全建议。"
	].join("\n")
}, {
	name: "datavoice-rules-archive",
	description: "数据档案规范、经验反哺与回溯回填（当用户补充口径/规则、纠正 AI 错误、AI 找表或用表取数多轮绕路/样本口径踩坑、或用户复盘追问「刚才怎么绕了弯路/要不要把口径或示例 SQL 沉淀进数据档案/回填档案」时使用）：三分类判断、规则与自定义类型、概述关键词增量补充、提交待确认提案由用户审批。",
	whenToUse: "用户纠正口径或补充规范、说「记住/写进数据档案/回填档案」，用户追问复盘刚才为什么绕路/问有哪些经验值得沉淀，或 AI 在找表/用表取数中经历 3 次以上报错或绕路才拿到准确结果、因样本口径造成误导需要回溯时，加载本 Skill。",
	content: [
		"# datavoice-rules-archive — 数据档案规范、经验反哺与回溯回传",
		"",
		"## 一、铁律与写入纪律",
		"- 数据档案落盘为纯 JSON，只有代码能写文件；你只能通过工具传参，绝不能直接改文件。",
		"- 未获用户批准的内容只进 pending 待审批区，不分配正式编号；用户批准后才入库发号。pending 里的提案不得当作正式规则执行。",
		"",
		"## 二、三分类写入过滤（工具强制校验 category_check）",
		"- must_write（真正必须写）：跨会话稳定复用的业务口径、固定过滤条件、指标公式、通用反问规则、稳定的连表规则，或用户明确要求长期记住的约定（如使用某表时要说的暗号）。进入 pending。",
		"- not_allowed（不能写）：一次性临时条件、具体数值结果（如「今天成交额 338163 元」——数字是数据会过时，不是规则！）、密钥/密码等敏感信息、未确认的猜测。直接丢弃。",
		"- not_now（暂不需要现在写）：只在单次场景用过未验证通用性、schema 已有的字段清单、完全重复的内容。",
		"- AI 调 datavoice_rule_propose 时必须提供 rationale（写入理由 ≥10 字）。",
		"",
		"## 三、规则结构（规则名称 + 类型标签）",
		"每条规则由 rules_name（规则名称，如「使用暗号要求」）、kind（规则类型标签，默认「业务规则」，可选计算公式/枚举场景/反问规则/连表规则/示例 SQL，也支持用户自定义如「A 规则」）、content（规则正文）组成。附加字段：sql（示例 SQL 类型必填，其它类型也可选填只读 SQL）、cases（枚举场景可选 [{scene, values}]）。注意：origin（engineer/business）只是来源元数据，界面不单独作为分类展示，不用纠结。",
		"",
		"## 四、标准操作（提案、对话确认直接写入、批准 pending）",
		"1. 先读档案查重（避免重复）。用户未确认时调 datavoice_rule_propose（category_check=\"must_write\", rationale, rules_name, kind, content）提交待审批。",
		"2. 用户在对话中已明确同意（如「同意」「写进去」）：调 datavoice_rule_review（action=\"approve_direct\"，传 rules_name、kind、content 等）立即入库；若批准已有 pending 调 action=\"approve\"（带 pendingId）或 \"approve_all\"。",
		"3. 概述更新：action=\"update_overview\" 只传需要修改的字段；其中 keywords 会做「并集合并（只增不减）」，方便只补充新关键词而不冲掉旧关键词。",
		"",
		"## 五、回溯自进化（什么时候触发、改哪个位置、严禁滥用）",
		"### 【最高铁律：严禁每次使用都回溯】",
		"- **绝大多数正常使用（1~2 次检索就找准表、用户没有补充新信息、计算顺利）绝对不要触发回溯、不要提任何补全建议、不要写提案！**",
		"- 回溯的目的是「**让 AI 下一次更快、更准地找到这张表、用对这张表**」，只针对真实暴露出来的找表/用表障碍或用户新教给你的知识，不做无信息增量的形式主义优化，不给档案刷垃圾规则。",
		"",
		"### 【触发条件：只有以下情况才做回溯自进化】",
		"**条件 1：探索成本过高才找到表（花很久、调了很多轮工具才找到）**",
		"- 你为了找准表调用了 **3 次以上**检索/列源/列工具才锁定目标表，耗费了很多轮次。",
		"- 反思根因：目标表的**关键词（keywords）、一句话概述（summary）或适用场景（when_to_use）**里是不是漏了用户这次提需求用的业务叫法/概念？",
		"",
		"**条件 2：因为档案没写清楚而「错失了这张表」，绕路后才发现是它（最典型的自进化场景）**",
		"- 你一开始根据某张表的概述或 when_to_use / when_not_to_use 判断它**「不是目标表」而排除了它**，先去试了别的表、查了数据发现不对，绕了一大圈最后才不得不回来用它、结果它正好是对的！",
		"- 反思根因：这张表的概述把它**写窄了、写偏了，或者 when_not_to_use（不适用场景）里误写了本不该排除的边界**。",
		"- 优化方向（要能防止下次再次误排除）：补充缺失的关键词/业务别名，修正或扩充 summary 与 when_to_use，**特别检查并修正 when_not_to_use 里误导你排除它的描述**！",
		"",
		"**条件 3：用户在沟通中补充了档案里没有的信息（含用户问「这个表是干什么的」之后纠偏/补充）**",
		"- 用户主动问你「这个表是干什么的、用来分析什么的」，你解释后用户纠正了你，或补充了一些**AI 原本不知道、档案里也没写**的业务背景、实际用途、口径细节；",
		"- 或者用户在对话中直接告诉你关于某张表的新的业务事实与用法规范。",
		"- 此时把用户补充的信息整理清楚，**先判断它应该写在哪个位置、叫什么名字/类型**，并在提交前向用户说明你的归口理由：",
		"  - **帮助找表/选表的信息**（这张表真实是干啥的、什么业务场景用、有什么别名/俗称、什么时候不该用它）→ 写进**概述 overview**（summary / when_to_use / when_not_to_use / keywords），不占用规则编号；",
		"  - **规范怎么用/算/过滤/关联的约束**（如有效状态口径、金额公式、剔除测试数据、必须先问用户什么、固定约定等）→ 写成一条**正式规则**（选好 kind 类型如「业务规则」「计算公式」「反问规则」等，起一个见名知意的 rules_name 如「有效订单口径」「使用暗号约定」）；",
		"  - **便于人工/分类管理的分组标签**（如「零售」「售后」「核心主表」等简短分类词）→ 建议作为**标签 tags**（若写源标签需用户确认源范围），说明标签与概述关键词的区别。",
		"",
		"**条件 4：用表取数绕路、口径被样本误导纠偏，或用户主动复盘追问「要不要回填数据档案」**",
		"- 触发信号（满足任一即可进入本 Skill 评估，但仍需过三分类过滤）：",
		"  ① 表虽然已由用户 @ 指定，但你在**取数或确认口径**上连续报错/盲试了 **3 次以上**（例如 tableId 格式反复报错、把工具抽样内存库的聚合数字误当全表结果、转去 bash 手写 SQL 因引号/方言问题多次失败）才拿到可信全量结果；",
		"  ② 你在回答后发现了「样本口径 vs 全量口径」「漏过滤某状态/标记字段」等会影响统计结果准确性的口径问题并做了纠偏；",
		"  ③ **用户在对话中追问复盘**：如「刚才怎么绕了弯路」「有没有值得沉淀的口径/规则」「看看能不能触发数据档案回填/帮我把经验回填一下」——遇到这类明确复盘或回填请求，**必须立即加载本 Skill 并执行三分类评估与提案动作**，不要只口头总结不调用工具！",
		"- 这类场景怎么提炼（只写跨会话有用的知识，不写临时现象）：",
		"  - **值得写（must_write）**：① 该表稳定的业务统计口径/分组维度（如「按什么字段区分业务分类、分类枚举值代表什么业务含义」）；② 验证过正确的标准只读**示例 SQL**（kind=\"示例 SQL\" 或在规则中附带 sql，让下次 AI 直接照写一次查准）；③ 稳定的查询边界/先问规则（如「统计总数时需先确认是否包含 inactive/已停用记录」这类稳定的口径前提可写成**反问规则**，不必武断写死包含或排除）。",
		"  - **严禁写（not_allowed / not_now）**：① 本次查询查到的具体数字结果（如「SH 有 395 条、AI 有 257 条」——数字会变，不是规则！）；② 已修复的工具 bug 或一次性报错描述（如「datavoice_query 对 BQ 只抽 500 行有缺陷」——这属于工具代码问题，不该变成给未来用户的业务规则）；③ 你没验证过、靠猜的过滤口径（如未确认就直接写「必须排除 inactive」，应写成反问规则或先问用户）。",
		"- **提交方式**：若用户已明确要求「回填/帮我提交提案/看看能不能触发回填」，直接调用 datavoice_rule_propose（category_check=\"must_write\"，填 rules_name、kind、content、可选 sql、rationale ≥10 字）提交到侧边栏「待确认提案」（**未经用户明确说批准，不要用 approve_direct 直接生效**），提交后在回复里用清单列出你提交了哪几条、分别属于什么类型，并提示用户去侧边栏「数据档案 → 待确认提案」审批。若用户只是随口一问未授权提交，则先列出建议清单并询问是否提交提案。",
		"### 【回溯反馈怎么说与怎么落地（克制、具体、用户拍板）】",
		"- 在答完用户当前问题之后，用 **2~4 句话**反馈：① 这次为什么费了几轮/错失了哪张表，档案里具体哪段描述或哪个关键词缺失/误导了；② 建议具体改哪个位置、补成什么内容（例如「建议在关键词里补『履约』『发货时效』，并把 when_not_to_use 中『不用于时效分析』改为『明细履约时长分析需关联 xxx 表』」）；③ 询问用户「要不要按这个方案更新到这张表的档案里？」。",
		"- 若用户明确同意：调 datavoice_rule_review（action=\"approve_direct\"）直接写入对应位置（更新概述传 overview，补关键词会自动做并集合并只增不减；新增规则传 rules_name、kind、content）。",
		"- 若用户未明确同意、只让你先列方案：调 datavoice_rule_propose（action=\"update_overview\" 或默认 add_rule，category_check=\"must_write\"，rationale ≥10 字）提交到侧边栏「待确认提案」，等用户点批准后才正式生效。"
	].join("\n")
}];
// src/profile-parse.ts
/** 从模型输出中提取第一个完整 JSON 对象（容忍代码块围栏或前后说明文字）。 */
function extractJsonObject(text) {
	const trimmed = text.trim().replace(/^[~\x60]{3}(?:json)?\s*/i, "").replace(/\s*[~\x60]{3}$/i, "").trim();
	try {
		return JSON.parse(trimmed);
	} catch {}
	const start = trimmed.indexOf("{");
	const end = trimmed.lastIndexOf("}");
	if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
	throw new Error("模型未返回有效 JSON（返回内容前 120 字：" + trimmed.slice(0, 120) + "）");
}
async function collectStreamText(llm, opts) {
	let text = "";
	for await (const chunk of llm.stream(opts)) {
		const t = chunk;
		if (t.type === "text" && typeof t.text === "string") text += t.text;
		else if (t.type === "text-delta" && t.delta && typeof t.delta.text === "string") text += t.delta.text;
		else if (t.type === "text-delta" && typeof t.text === "string") text += t.text;
		else if (t.type === "finish") {
			const reason = t.reason;
			if (reason?.kind === "error") throw new Error("模型调用失败：" + (reason.failure?.message || "unknown"));
		}
	}
	return text;
}
async function parseTextIntoProfileProposals(ctx, store, opts) {
	let rawText = String(opts.rawText || "").trim();
	if (opts.overviewOnly && rawText.length < 2 && !opts.useSchema) throw new Error("请先粘贴一段说明资料或输入整理要求，再让 AI 总结成概述");
	if (rawText.length < 5) {
		const cols = opts.existingProfile && opts.existingProfile.schemaSnapshot ? opts.existingProfile.schemaSnapshot.columns : [];
		if (!cols || cols.length === 0) throw new Error(opts.overviewOnly ? "暂未获取到字段结构信息，请直接粘贴一段表说明资料让 AI 总结" : "请先粘贴一段资料内容（至少 5 个字），或先刷新表结构后使用「AI 根据表结构生成」");
		rawText = "请根据当前表的字段结构快照生成该表的「概述（summary/when_to_use/when_not_to_use/grain/keywords）」以及 3~6 条有价值的候选使用规则（用户明确要求你生成概述，因此本次必须填写 overview 字段；字段含义不确定时用概括表述，严禁编造具体魔法数值）。\n字段结构：\n" + cols.map((c) => "- " + c.name + "（" + (c.type || "string") + "）" + (c.sample !== void 0 && c.sample !== null ? "，示例值: " + JSON.stringify(c.sample) : "")).join("\n");
	}
	if (rawText.length > 24e3) throw new Error("单次解析资料过长（上限 24000 字），请分段粘贴");
	const isTable = opts.tableId !== void 0;
	const scopeLabel = isTable ? "表「" + opts.tableId + "」的数据档案" : "数据源「" + opts.sourceId + "」的数据源档案";
	const existingSummary = opts.existingProfile ? JSON.stringify(opts.existingProfile.overview) : "（暂无）";
	const existingRulesText = opts.existingProfile && opts.existingProfile.rules.length ? opts.existingProfile.rules.map((r) => "#" + r.rules_id + " [" + r.kind + "] " + r.rules_name + "：" + r.content).join("\n") : "（暂无正式规则）";
	const ovOnlySystemPrompt = [
		"你是数据档案概述撰写助手。你的唯一任务是：根据用户粘贴的资料与提示词，结合该档案当前已有概述，为" + (isTable ? "这张表" : "这个数据源整体") + "整理出高质量的「概述（overview）」。",
		"【只生成概述】rules 字段必须输出空数组 []，绝不生成任何规则提案！",
		"【严格只输出 JSON】格式：{\"overview\":{\"summary\":\"一句话说清这是什么数据/库（不超过60字，具体不空泛）\",\"when_to_use\":\"什么时候用它、适合分析什么问题（写清典型业务场景）\",\"when_not_to_use\":\"什么时候不要用/不适合什么（资料未提及的可基于范围谨慎概括）\",\"grain\":\"数据粒度（仅表级填，如一行=一笔订单；源级填空字符串）\",\"keywords\":[\"核心关键词1\",\"关键词2\",\"业务别名3\"]},\"rules\":[]}",
		"【忠实与融合】以用户本次粘贴的资料与提示词为主要依据；若已有概述中仍有准确、未被推翻的信息请保留融合；keywords 给 5~8 个最能帮助下次检索选表/选源的业务词（包含资料里提到的俗称或同义词）。",
		"【不编造】绝不编造资料里没有的具体业务事实、魔法数值、计算公式或枚举值。概述描述的是「数据是什么、适合什么场景用」，不要把具体的查询过滤规则或口令写进概述正文（除非用户明确要求写进概述）。"
	].join("\n");
	const systemPrompt = opts.overviewOnly ? ovOnlySystemPrompt : [
		"你是数据治理助手，负责把用户提供的零散资料解析成结构化的「数据档案（Data Profile）」提案。",
		isTable ? "本次目标对象是表：提取「这张表本身」的使用说明与规则，不要凭空捏造资料里没有的事实。" : "本次目标对象是数据源（库/数据集整体）：提取「整个数据源/库」层面的概述与跨表通用规则，不要把某一张单表专属的字段细节当成数据源级规则。",
		"",
		"严格只输出一个 JSON 对象（不要输出代码块围栏，不要多余解释），格式如下：",
		"{\"overview\":null,\"rules\":[{\"rules_name\":\"具体规则名称(如利润口径确认/剔除测试数据/毛利率公式)\",\"kind\":\"规则类型\",\"content\":\"规则正文说明\",\"origin\":\"engineer或business\"}]}",
		"【极其重要】overview 字段：只有当用户明确要求「生成/更新/优化概述、介绍、适用场景、关键词」或者这是「根据表结构从零建档」时，才把 overview 填成 {\"summary\":\"...\",\"when_to_use\":\"...\",\"when_not_to_use\":\"...\",\"grain\":\"...\",\"keywords\":[...]}；否则 overview 一律输出 null，绝不自作主张修改概述！",
		"【规则完整性】用户资料里提到的每一条具体规则、固定要求、暗号约定、过滤口径都必须逐条提取成独立的 rule 放进 rules 数组，绝不能只写进 content 或漏掉某一条！",
		"",
		"规则类型 kind 取值说明：推荐从 [" + SUGGESTED_RULE_KINDS.join("、") + "] 中选最贴切的，也允许使用资料中出现的更具体类型名；「业务规则」是最通用类别。",
		"特殊类型附加字段要求：",
		"- 若 kind 为「示例 SQL」，必须额外给出 \"sql\" 字段（只读 SELECT，且含 WHERE/GROUP BY/JOIN 之一），content 写该 SQL 适用场景；",
		"- 若 kind 为「枚举场景」，必须额外给出 \"cases\":[{\"scene\":\"场景名\",\"values\":[\"枚举值A\",\"枚举值B\"]}]，content 写总体说明；",
		"- 其他类型只给 rules_name/kind/content/origin 即可（不要硬凑 sql 或 cases）。",
		"",
		"origin 判断：资料明确来自数据工程规范/表设计/SQL 规范写 \"engineer\"；来自业务描述/业务习惯写 \"business\"。",
		"不要编造公式或枚举值：如果用户还附加了指令要求，优先遵循用户的指令要求（包括用户明确指定的自定义规则类型名），但只允许基于提供的资料整理。",
		"重要：用户粘贴的内容里可能混合了「整理要求」（例如：“帮我把汇率这条归为 A 规则”、“只提取过滤条件不要写公式”、“重点补充一下这张表是干嘛的”），请识别并执行这些整理要求，但不要把整理要求本身当成一条业务规则写进 rules 列表。"
	].join("\n");
	const ovOnlyUserPrompt = [
		"目标对象：" + scopeLabel + "（sourceId=" + opts.sourceId + "）",
		"",
		"【当前已有概述】（在此基础上融合优化；若当前为空则直接新建）",
		existingSummary,
		"",
		opts.instruction && opts.instruction.trim() ? "【整理要求】" + opts.instruction.trim() + "\n" : "",
		"【用户粘贴的资料与提示词（请据此总结概述）】",
		rawText
	].join("\n");
	const userPrompt = opts.overviewOnly ? ovOnlyUserPrompt : [
		"目标对象：" + scopeLabel + "（sourceId=" + opts.sourceId + "）",
		"",
		"【当前档案已有概述】（默认不要改动它！除非用户明确要求改概述才输出 overview，否则保持 null）",
		existingSummary,
		"",
		"【当前档案已有正式规则】（避免重复提取已有规则；若资料是对已有规则的更精确补充，可在 rules_name 上区分）",
		existingRulesText,
		"",
		opts.instruction && opts.instruction.trim() ? "【用户附加解析要求】\n" + opts.instruction.trim() + "\n" : "",
		"【用户提供的原始资料】",
		rawText
	].join("\n");
	const runStreamWith = async (llmSvc, dmSvc) => {
		let sel = dmSvc && typeof dmSvc.currentSelection === "function" ? dmSvc.currentSelection() : null;
		if (!sel || !sel.provider || !sel.model) {
			const anyLlm = llmSvc;
			if (typeof anyLlm.listProviders === "function" && typeof anyLlm.listModels === "function") {
				const provs = anyLlm.listProviders() || [];
				for (const pv of provs) try {
					const ms = await anyLlm.listModels(pv.id);
					if (ms && ms.length > 0) {
						sel = {
							provider: pv.id,
							model: ms[0].id
						};
						break;
					}
				} catch {}
			}
		}
		if (!sel || !sel.provider || !sel.model) throw new Error("未找到可用的宿主模型配置");
		return collectStreamText(llmSvc, {
			provider: sel.provider,
			model: sel.model,
			system: systemPrompt,
			messages: [{
				role: "user",
				content: [{
					type: "text",
					text: userPrompt
				}]
			}],
			temperature: .2,
			maxTokens: 4096
		});
	};
	const llmSvc = ctx.get ? ctx.get("llm") : ctx.llm;
	const dmSvc = ctx.get ? ctx.get("agentDefaultModel") : ctx.agentDefaultModel;
	if (!llmSvc) throw new Error("当前宿主未提供可用的模型服务（llm），无法运行 AI 解析。你可以手动新增规则，或直接在对话中让 AI 帮你整理后提交提案。");
	let timer;
	const timeoutP = new Promise((_, rej) => {
		timer = setTimeout(() => rej(/* @__PURE__ */ new Error("AI 解析超时（120 秒未返回），请缩短材料后重试")), 12e4);
	});
	let outText = "";
	try {
		outText = await Promise.race([runStreamWith(llmSvc, dmSvc), timeoutP]);
	} finally {
		if (timer) clearTimeout(timer);
	}
	const parsed = extractJsonObject(outText);
	let overviewProposal = false;
	let ruleProposals = 0;
	let skipped = 0;
	if (parsed.overview && typeof parsed.overview === "object") {
		const ov = parsed.overview;
		if (String(ov.summary || "").trim() && String(ov.when_to_use || "").trim()) {
			const ovInput = {
				action: "update_overview",
				overview: {
					summary: String(ov.summary).trim(),
					when_to_use: String(ov.when_to_use).trim(),
					...ov.when_not_to_use ? { when_not_to_use: String(ov.when_not_to_use).trim() } : {},
					...ov.grain ? { grain: String(ov.grain).trim() } : {},
					keywords: Array.isArray(ov.keywords) ? ov.keywords.map(String).filter(Boolean) : []
				},
				rationale: "AI 根据用户提供资料自动整理的概述（本人确认后生效）"
			};
			try {
				if (!isTable) delete ovInput.overview.grain;
				if ((await store.proposeRule(opts.tenant, {
					sourceId: opts.sourceId,
					...opts.tableId ? { tableId: opts.tableId } : {},
					sourceKind: opts.sourceKind,
					displayName: opts.displayName,
					input: ovInput,
					skipCategoryCheck: true
				})).proposal) overviewProposal = true;
				else skipped++;
			} catch {
				skipped++;
			}
		}
	}
	const rawRules = opts.overviewOnly ? [] : Array.isArray(parsed.rules) ? parsed.rules.slice(0, 30) : [];
	for (const r of rawRules) {
		if (!r || !r.rules_name || !r.content) {
			skipped++;
			continue;
		}
		const inp = {
			action: "add_rule",
			rules_name: String(r.rules_name),
			kind: r.kind ? String(r.kind) : "业务规则",
			content: String(r.content),
			origin: r.origin === "engineer" ? "engineer" : "business",
			...r.sql ? { sql: String(r.sql) } : {},
			...Array.isArray(r.cases) ? { cases: r.cases } : {},
			rationale: "AI 根据用户粘贴资料自动解析提取（本人确认后生效）"
		};
		try {
			if ((await store.proposeRule(opts.tenant, {
				sourceId: opts.sourceId,
				...opts.tableId ? { tableId: opts.tableId } : {},
				sourceKind: opts.sourceKind,
				displayName: opts.displayName,
				input: inp,
				skipCategoryCheck: true
			})).proposal) ruleProposals++;
			else skipped++;
		} catch {
			skipped++;
		}
	}
	if (!overviewProposal && ruleProposals === 0) {
		if (opts.overviewOnly) throw new Error("AI 未能整理出完整概述（需包含一句话概述与适用场景），请补充更具体的说明资料后再试");
		throw new Error("AI 已阅读资料，但未解析出符合格式的新提案" + (skipped ? "（" + skipped + " 条因缺少必填字段或 SQL 格式不合规范被过滤）" : "（可能资料内容为空泛或与已有档案完全重复）"));
	}
	const msg = opts.overviewOnly ? "AI 已根据你粘贴的内容整理出概述提案，已进入下方「待确认提案」区。请确认后点「批准写入」覆盖生效。" : "AI 解析完成：生成 " + (overviewProposal ? "1 项概述更新 + " : "") + ruleProposals + " 条规则提案，已进入下方「待确认提案」区" + (skipped ? "（另跳过 " + skipped + " 条不合规范项）" : "") + "。请确认后点「批准」正式写入。";
	return {
		overviewProposal,
		ruleProposals,
		skipped,
		message: msg
	};
}
// src/index.ts
const rootAlsSnapshot = AsyncLocalStorage.snapshot();
/** 在干净的 AsyncLocalStorage 作用域中执行派生任务。
* 背景：面板的 settings.update 在 HMR runExclusive 内执行，配置事件回调与派生 setTimeout 会继承 executing=true 的 ALS 上下文；
* 回调里若再调 configEditor.edit（内部也走 hmr.runExclusive）就会被拒绝「HMR transactions cannot be nested」。
* 通过 hmr.executing.run(undefined, fn) 显式清空该作用域，使异步子回调也不携带 HMR 执行标记。
*/
function runDetachedRet(ctx, fn) {
	let als = null;
	try {
		const c = ctx;
		const ex = (c && typeof c.get === "function" ? c.get("hmr") : c?.hmr)?.executing;
		if (ex && typeof ex.run === "function") als = ex;
	} catch {}
	if (als) return als.run(void 0, fn);
	return rootAlsSnapshot(fn);
}
function runDetached(ctx, fn) {
	runDetachedRet(ctx, fn);
}
const inject = [
	"tools",
	"workspaceRegistry",
	"configEditor"
];
const Config = z.object({
	enabled: z.boolean().default(true),
	dataDir: z.string().default(""),
	autoStartLocalPg: z.boolean().default(false),
	activeTenant: z.string().default("default"),
	sources: z.array(z.object({
		id: z.string(),
		kind: z.string(),
		name: z.string(),
		visibility: z.union(["personal", "shared"]),
		owner: z.string(),
		params: z.any(),
		tags: z.array(z.string()).default([]),
		createdAt: z.string()
	})).default([]).volatile(),
	scanNonce: z.number().default(0).volatile(),
	uiNeedNonce: z.number().default(0).volatile(),
	probeSourceId: z.string().default("").volatile(),
	probeNonce: z.number().default(0).volatile(),
	resolveUrl: z.string().default("").volatile(),
	resolveNonce: z.number().default(0).volatile(),
	probeTableKey: z.string().default("").volatile(),
	fsAction: z.string().default("").volatile(),
	fsNonce: z.number().default(0).volatile(),
	fsParam: z.string().default("").volatile(),
	previewCandidate: z.string().default("").volatile(),
	previewNonce: z.number().default(0).volatile(),
	credAction: z.string().default("").volatile(),
	credNonce: z.number().default(0).volatile(),
	profileAction: z.string().default("").volatile(),
	profileNonce: z.number().default(0).volatile(),
	queryTemplate: z.string().default("").volatile(),
	skillAutoSync: z.boolean().default(true).volatile(),
	skillTargetDir: z.string().default("").volatile(),
	skillAction: z.string().default("").volatile(),
	skillNonce: z.number().default(0).volatile(),
	starterCards: z.string().default("").volatile(),
	starterCardsEnabled: z.boolean().default(true).volatile(),
	tagPresets: z.string().default("").volatile(),
	sourceConfigAction: z.string().default("").volatile(),
	sourceConfigNonce: z.number().default(0).volatile(),
	backtrackAutoJudge: z.boolean().default(false)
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
		autoStartLocalPg: out.autoStartLocalPg === true,
		sources
	};
}
function storeDataDir(dataDir) {
	return dataDir && dataDir.trim() ? dataDir : path.join(homedir(), ".datavoice");
}
async function writeRegistryFallback(dir, sources) {
	const { mkdir, writeFile, rename } = await import("node:fs/promises");
	await mkdir(dir, { recursive: true });
	const target = path.join(dir, "sources.json");
	const tmp = target + "." + process.pid + ".tmp";
	await writeFile(tmp, JSON.stringify({ sources }, null, 2) + "\n", {
		encoding: "utf8",
		mode: 384
	});
	await rename(tmp, target);
}
function apply(ctx, config = {}) {
	const plain = plainConfig(config);
	if (!plain.enabled) return () => {};
	let entryRef = void 0;
	try {
		entryRef = (ctx.configEditor?.entries?.() ?? []).find((e) => e?.options?.id === "data-voice" || e?.options?.id === "include:data-voice" || e?.id === "data-voice" || e?.id === "include:data-voice" || e?.name === "@oh-summy/data-voice");
	} catch {
		entryRef = void 0;
	}
	const configEditorReady = !!entryRef && typeof ctx?.configEditor?.edit === "function";
	const localList = plain.sources.map((s) => ({ ...s }));
	const storeOptions = configEditorReady ? {
		getSources: () => plainConfig(ctx?.fiber?.effectiveConfig || config).sources,
		onPersist: async (next) => {
			await new Promise((resolve, reject) => {
				runDetached(ctx, () => {
					Promise.resolve(ctx.configEditor.edit(entryRef, (current) => ({
						...current,
						sources: next
					}))).then(() => resolve(), reject);
				});
			});
		}
	} : {
		getSources: () => localList,
		onPersist: async (next) => {
			localList.splice(0, localList.length, ...next.map((s) => ({ ...s })));
			await writeRegistryFallback(storeDataDir(plain.dataDir), next);
		}
	};
	const store = new DataVoiceStore(plain.dataDir, storeOptions);
	configureOptionalDeps(store.dataDir);
	try {
		ctx.dataVoice = {
			store,
			probeSource
		};
	} catch (error) {
		ctx?.logger?.warn?.("[data-voice] ctx.dataVoice 挂载失败（ctx 只读？）: " + error.message);
	}
	if (!ctx?.tools?.register) ctx?.logger?.warn?.("[data-voice] 宿主无工具注册表（ctx.tools）——数据档案与查数工具未注册，服务 ctx.dataVoice 仍可用");
	let dbCandidates = [];
	let linkResolution = null;
	let feishuSetupState = null;
	let candidatePreviewState = null;
	let credentialsState = null;
	const probeErrors = {};
	const probeChecks = {};
	let profileNoticeState = null;
	let sourceActionNoticeState = null;
	let skillNoticeState = null;
	let skillMergePreviewMetaState = null;
	let skillStatusCache = null;
	const refreshSkillStatusCache = (targetDir) => {
		skillStatusCache = querySkillStatus({ targetSkillsDir: targetDir !== void 0 ? targetDir : String(readField("skillTargetDir") || "") });
	};
	const aiParseInflight = /* @__PURE__ */ new Set();
	let workspaceDirBrowseState = null;
	const discoveredTablesState = {};
	const workspaceRoots = () => {
		try {
			return Array.from(new Set((ctx.workspaceRegistry?.list?.() ?? []).map((w) => String(w.path))));
		} catch {
			return [];
		}
	};
	let syncChain = Promise.resolve();
	const sync = () => {
		const next = syncChain.then(async () => {
			if (disposed) return;
			await writeIndexSnapshots(store, plain.activeTenant, [], dbCandidates, linkResolution, feishuSetupState, probeErrors, candidatePreviewState, credentialsState, probeChecks, profileNoticeState, discoveredTablesState, String(readField("queryTemplate") || ""), workspaceDirBrowseState, {
				tagPresets: String(readField("tagPresets") || ""),
				sourceActionNotice: sourceActionNoticeState,
				starterCards: String(readField("starterCards") || ""),
				starterCardsEnabled: readField("starterCardsEnabled") !== false,
				skillAutoSync: readField("skillAutoSync") !== false,
				...skillStatusCache ? { skillStatus: skillStatusCache } : {},
				...skillNoticeState ? { skillNotice: skillNoticeState } : {},
				...skillMergePreviewMetaState ? { skillMergePreviewMeta: skillMergePreviewMetaState } : {}
			});
		}).catch(() => {});
		syncChain = next;
		return next;
	};
	const DATA_VOICE_PROMPT_GUIDE = [
		"<data_source> 或 @名称 的数据源引用（数说 Data Profile）：",
		"- 用户消息含 <data_source> 时插件已附带 <referenced-data-sources>：@表 已含该表正式规则可直接遵守；@数据源 含源级正式规则与表概述（表级规则随 datavoice_query 自动附带：非 PTC 直接附在结果上方，PTC run_code 模式由插件自动补齐当前会话尚未下发过的规则并按表去重只发一次——只需 inspect 查询返回的 rows，无需自己 inspect rulesContext，也无需 read_profile 重读已下发规则）。取数优先用 datavoice_query 只读 SQL，鼓励一次传 queries: [{name, sql}] 批量合并多条统计减少轮次（scope=\"full\" 为全量精确值，含非 SQL 源未触发 maxRows 截断的情形；只有 scope=\"sample\" 才是截断样本）。必须执行暗号/话术、公式与枚举口径（用了哪张表的数据就告知哪张表暗号），禁止 bash/read 翻底层文件数行数。",
		"- 反问规则从严触发：仅当问题完全缺少关键统计对象、严格命中规则场景时才先问；用户已给出明确指标/时间范围/维度时直接按默认口径算完出结论，末尾一行注明口径假设即可，严禁抛问卷打断输出。报告面向业务用户用业务语言（结论先行、紧凑表格，不写 scope/rulesContext/工具名等内部黑话，不主动推销规则提案沉淀），差额/占比/环比优先用 Skill 脚本（--input - 读 JSON stdin，execFileSync 用 process.execPath 而非裸 node）算准别手算。宽泛开放题（如「生意怎么样」）要么一句话确认关注点，要么 3~5 步内轻量概览核心指标与结构，严禁十几步全表穷举；PTC 下 Skill 脚本目录与查询结果分别存 globalThis.__dvSkillDir / globalThis.__dvData（按业务名存取）跨步复用，避免重复 skill() 和 r/r2 变量串号。",
		"- 已 @ 数据源/表时按任务性质直接加载方法论 Skill（正文已含数说联动说明，加载后直接用，无需再 read data-profile-integration.md）：体检/清洗用「datavoice-processing」，指标/趋势/对比/漏斗留存用「datavoice-analysis」，归因/因果/预测用「datavoice-insight」。仅当未指定数据源/表需要找表时才加载「datavoice-table-matching」。需要沉淀稳定口径/示例 SQL、查数绕路 3 次以上或用户明确要求回填档案时，加载「datavoice-rules-archive」按三分类过滤处理（未获批准只提交提案待确认，具体数值与工具缺陷绝不写入）。"
	].join("\n");
	const toolDisposer = registerDataVoiceTools(ctx, {
		store,
		tenant: plain.activeTenant,
		sync
	});
	try {
		const ctxAny = ctx;
		if (typeof ctxAny.inject === "function") ctxAny.inject(["systemPrompt"], (scope) => {
			try {
				scope.effect(() => scope.systemPrompt.section({
					name: "context:data-voice",
					order: (typeof scope.systemPrompt.getSectionOrder === "function" ? scope.systemPrompt.getSectionOrder("FILE_REFERENCE") || 900 : 900) + 5,
					text: DATA_VOICE_PROMPT_GUIDE,
					retirement: "数说 <data_source> 引用使用指引已不再适用。"
				}), "data-voice: prompt section");
			} catch {}
		});
	} catch {}
	const skillDisposers = [];
	try {
		const skillsSvc = (typeof ctx.get === "function" ? ctx.get("skills") : void 0) || ctx.skills;
		if (skillsSvc && typeof skillsSvc.register === "function") for (const sk of DATA_PROFILE_SKILLS) try {
			const off = skillsSvc.register({
				name: sk.name,
				description: sk.description,
				whenToUse: sk.whenToUse,
				content: sk.content,
				source: "runtime"
			});
			if (typeof off === "function") skillDisposers.push(off);
		} catch (e) {
			ctx?.logger?.warn?.("[data-voice] Skill 注册失败 " + sk.name + ": " + e.message);
		}
	} catch {}
	const handleProfileAction = async (cmd) => {
		const action = String(cmd.action || "");
		const sourceId = String(cmd.sourceId || "");
		const tableId = cmd.tableId ? String(cmd.tableId) : void 0;
		if (action === "install_optional_dep") {
			const key = String(cmd.packageKey || "");
			try {
				const msg = await installOptionalDep(key);
				profileNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					message: msg + "，正在重新读取数据…",
					sourceId,
					...tableId ? { tableId } : {}
				};
			} catch (e) {
				profileNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: false,
					message: String(e?.message || e).slice(0, 300),
					sourceId,
					...tableId ? { tableId } : {}
				};
			}
			await sync();
			return {
				ok: profileNoticeState.ok,
				message: profileNoticeState.message
			};
		}
		if (action === "list_workspace_dirs") {
			const homeDir = homedir();
			const shortcuts = [
				{
					label: "主目录",
					path: homeDir
				},
				{
					label: "桌面",
					path: homeDir + "/Desktop"
				},
				{
					label: "文稿",
					path: homeDir + "/Documents"
				},
				{
					label: "下载",
					path: homeDir + "/Downloads"
				},
				{
					label: "project",
					path: homeDir + "/project"
				},
				{
					label: "/tmp",
					path: "/tmp"
				}
			];
			let target = String(cmd.path || homeDir).trim() || homeDir;
			if (target.startsWith("~/")) target = homeDir + target.slice(1);
			if (target === "~") target = homeDir;
			const pathMod = await import("node:path");
			const fsMod = await import("node:fs/promises");
			target = pathMod.resolve(target);
			let entries = [];
			try {
				const ents = await fsMod.readdir(target, { withFileTypes: true });
				for (const e of ents) {
					if (!e.isDirectory() || e.name.startsWith(".") || e.name === "node_modules") continue;
					entries.push({
						name: e.name,
						path: pathMod.join(target, e.name)
					});
				}
				entries.sort((a, b) => a.name.localeCompare(b.name));
			} catch (e) {
				throw new Error("无法读取该文件夹（权限不足或不存在）：" + target);
			}
			workspaceDirBrowseState = {
				path: target,
				parent: pathMod.dirname(target),
				dirs: entries,
				shortcuts
			};
			return {
				path: target,
				count: entries.length
			};
		}
		if (!sourceId) throw new Error("缺少 sourceId");
		const cfg = (await store.listSources()).find((s) => s.id === sourceId);
		const kind = cfg ? cfg.kind : String(cmd.sourceKind || "unknown");
		const srcName = cfg ? cfg.name : sourceId;
		if (action === "approve") {
			const r = await store.approveRule(plain.activeTenant, {
				sourceId,
				...tableId ? { tableId } : {},
				sourceKind: kind,
				pendingId: String(cmd.pendingId || "")
			});
			profileNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: true,
				message: "已批准提案并写入正式档案",
				sourceId,
				...tableId ? { tableId } : {}
			};
			return r;
		}
		if (action === "approve_all") {
			const ids = ((await store.readProfile(plain.activeTenant, sourceId, tableId))?.pending || []).map((p) => p.pending_id);
			for (const pid of ids) await store.approveRule(plain.activeTenant, {
				sourceId,
				...tableId ? { tableId } : {},
				sourceKind: kind,
				pendingId: pid
			});
			profileNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: true,
				message: "已批准全部 " + ids.length + " 条提案并写入正式档案",
				sourceId,
				...tableId ? { tableId } : {}
			};
			return {
				ok: true,
				count: ids.length
			};
		}
		if (action === "reject") {
			const nextProfile = await store.rejectRule(plain.activeTenant, sourceId, tableId, String(cmd.pendingId || ""));
			profileNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: true,
				message: "已驳回该提案",
				sourceId,
				...tableId ? { tableId } : {}
			};
			return { nextProfile };
		}
		if (action === "save_overview") {
			profileNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: true,
				message: "概述已保存并生效",
				sourceId,
				...tableId ? { tableId } : {}
			};
			return store.approveRule(plain.activeTenant, {
				sourceId,
				...tableId ? { tableId } : {},
				sourceKind: kind,
				direct: {
					action: "update_overview",
					overview: cmd.overview || {},
					rationale: "本人确认保存概述"
				}
			});
		}
		if (action === "add_rule") {
			const res = await store.approveRule(plain.activeTenant, {
				sourceId,
				...tableId ? { tableId } : {},
				sourceKind: kind,
				direct: {
					action: "add_rule",
					kind: String(cmd.kind || cmd.bucket || "业务规则"),
					rules_name: String(cmd.rules_name || ""),
					content: String(cmd.content || ""),
					origin: cmd.origin === "engineer" ? "engineer" : "business",
					...cmd.sql ? { sql: String(cmd.sql) } : {},
					...Array.isArray(cmd.cases) ? { cases: cmd.cases } : {},
					rationale: "侧边栏本人直接新增规则"
				}
			});
			profileNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: true,
				message: "已新增规则 #" + (res.assignedRulesId || "") + "「" + String(cmd.rules_name || "") + "」",
				sourceId,
				...tableId ? { tableId } : {}
			};
			return res;
		}
		if (action === "update_rule") {
			const targetId = Number(cmd.targetId || cmd.rulesId || cmd.target_id);
			const cleanSql = cmd.sql !== void 0 ? String(cmd.sql) : void 0;
			const res = await store.approveRule(plain.activeTenant, {
				sourceId,
				...tableId ? { tableId } : {},
				sourceKind: kind,
				direct: {
					action: "update_rule",
					target_id: targetId,
					kind: String(cmd.kind || "业务规则"),
					rules_name: String(cmd.rules_name || ""),
					content: String(cmd.content || ""),
					origin: cmd.origin === "engineer" ? "engineer" : "business",
					...cleanSql && cleanSql.trim() ? { sql: cleanSql } : {},
					...Array.isArray(cmd.cases) ? { cases: cmd.cases } : {},
					rationale: "本人在侧边栏修改已有规则（保留原编号）"
				}
			});
			profileNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: true,
				message: "已保存对规则 #" + targetId + "「" + String(cmd.rules_name || "") + "」的修改（编号保持不变）",
				sourceId,
				...tableId ? { tableId } : {}
			};
			return res;
		}
		if (action === "discover_source_tables") {
			if (!cfg) throw new Error("未找到数据源 " + sourceId);
			const cached = discoveredTablesState[sourceId];
			if (cached && !cmd.force && Date.now() - new Date(cached.at).getTime() < 9e4) return {
				count: cached.tables.length,
				cached: true
			};
			try {
				const relaxed = {
					...cfg,
					params: { ...cfg.params || {} }
				};
				delete relaxed.params.tables;
				const refs = await Promise.race([getAdapter(relaxed.kind).listTables(relaxed), new Promise((_, rej) => setTimeout(() => rej(/* @__PURE__ */ new Error("读取数据源表清单超时（15秒），可尝试手动输入表名添加")), 15e3))]);
				discoveredTablesState[sourceId] = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					tables: refs.map((r) => ({
						tableId: r.tableId,
						displayName: r.displayName || r.tableId
					}))
				};
				if (!cmd.silent) profileNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					message: "已从数据源扫描到 " + refs.length + " 张可用表/文件",
					sourceId
				};
				return { count: refs.length };
			} catch (e) {
				const msg = String(e?.message || e);
				if (!cmd.silent) profileNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: false,
					message: "读取源表清单失败：" + msg + "（可在下方直接输入表名添加）",
					sourceId
				};
				throw e;
			}
		}
		if (action === "add_tables_by_name") {
			if (!cfg) throw new Error("未找到数据源 " + sourceId);
			const names = String(cmd.namesText || cmd.text || "").split(/[\s,，、;；]+/).map((x) => x.trim()).filter(Boolean);
			if (!names.length) throw new Error("请输入要添加的表名");
			const tids = Array.from(new Set(names)).slice(0, 50);
			let added = 0;
			const failed = [];
			for (const tid of tids) try {
				const exist = await store.readProfile(plain.activeTenant, sourceId, tid, kind);
				if (!exist || !exist.schemaSnapshot) await refreshTableProfile(store, plain.activeTenant, sourceId, tid, tid);
				added++;
			} catch (e) {
				failed.push(tid + "（" + String(e?.message || e).slice(0, 40) + "）");
			}
			const parseArr3 = (raw) => {
				if (!raw || !String(raw).trim()) return [];
				try {
					const j = JSON.parse(String(raw));
					return Array.isArray(j) ? j.map(String) : [];
				} catch {
					return String(raw).split(",").map((x) => x.trim()).filter(Boolean);
				}
			};
			const nextExcl = parseArr3(cfg.params && cfg.params.excludedTables).filter((x) => !tids.includes(x));
			const patch = { excludedTables: nextExcl.length ? JSON.stringify(nextExcl) : void 0 };
			if (cfg.params && cfg.params.tables) patch.tables = JSON.stringify(Array.from(/* @__PURE__ */ new Set([...parseArr3(cfg.params.tables), ...tids])));
			await store.updateSourceParamsPatch(sourceId, patch);
			if (discoveredTablesState[sourceId]) {
				const cur = discoveredTablesState[sourceId].tables;
				const ids = new Set(cur.map((x) => x.tableId));
				for (const t of tids) if (!ids.has(t)) cur.push({
					tableId: t,
					displayName: t
				});
			}
			profileNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: failed.length === 0,
				message: failed.length ? "已添加 " + added + " 张表，失败 " + failed.length + " 张：" + failed.slice(0, 2).join("；") : "已成功新增 " + added + " 张表并生成数据档案草稿",
				sourceId
			};
			return {
				added,
				failed
			};
		}
		if (action === "add_selected_tables") {
			if (!cfg) throw new Error("未找到数据源 " + sourceId);
			const tids = Array.isArray(cmd.tableIds) ? cmd.tableIds.map(String).filter(Boolean) : [];
			if (!tids.length) throw new Error("请先勾选要添加的表");
			let added = 0;
			for (const tid of tids) try {
				if (!await store.readProfile(plain.activeTenant, sourceId, tid, kind)) await refreshTableProfile(store, plain.activeTenant, sourceId, tid, tid).catch(() => store.upsertSchemaSnapshot(plain.activeTenant, {
					sourceId,
					tableId: tid,
					sourceKind: kind,
					schema: {
						columns: [],
						probedAt: (/* @__PURE__ */ new Date()).toISOString()
					}
				}));
				added++;
			} catch {}
			const parseArr = (raw) => {
				if (!raw || !String(raw).trim()) return [];
				try {
					const j = JSON.parse(String(raw));
					return Array.isArray(j) ? j.map(String) : [];
				} catch {
					return String(raw).split(",").map((x) => x.trim()).filter(Boolean);
				}
			};
			const nextExcl = parseArr(cfg.params && cfg.params.excludedTables).filter((x) => !tids.includes(x));
			const patch = { excludedTables: nextExcl.length ? JSON.stringify(nextExcl) : void 0 };
			const curTablesRaw = cfg.params && cfg.params.tables ? String(cfg.params.tables).trim() : "";
			if (curTablesRaw) patch.tables = JSON.stringify(Array.from(/* @__PURE__ */ new Set([...parseArr(curTablesRaw), ...tids])));
			await store.updateSourceParamsPatch(sourceId, patch);
			profileNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: true,
				message: "已将 " + added + " 张新表加入当前数据源列表并生成数据档案草稿",
				sourceId
			};
			return { added };
		}
		if (action === "remove_table") {
			const tid = String(cmd.tableId || "");
			if (!tid) throw new Error("缺少要移除的 tableId");
			await store.removeTableProfile(plain.activeTenant, sourceId, tid);
			const parseArr2 = (raw) => {
				if (!raw || !String(raw).trim()) return [];
				try {
					const j = JSON.parse(String(raw));
					return Array.isArray(j) ? j.map(String) : [];
				} catch {
					return String(raw).split(",").map((x) => x.trim()).filter(Boolean);
				}
			};
			const curExcl = parseArr2(cfg && cfg.params && cfg.params.excludedTables);
			const nextExcl = Array.from(/* @__PURE__ */ new Set([...curExcl, tid]));
			const patch = { excludedTables: JSON.stringify(nextExcl) };
			const curTablesRaw = cfg && cfg.params && cfg.params.tables ? String(cfg.params.tables).trim() : "";
			if (curTablesRaw) patch.tables = JSON.stringify(parseArr2(curTablesRaw).filter((x) => x !== tid));
			await store.updateSourceParamsPatch(sourceId, patch);
			profileNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: true,
				message: "已从列表移除表「" + tid + "」（源数据未改动，可随时在顶部「+ 拉取更多表」重新拉取加回）",
				sourceId
			};
			return { removed: tid };
		}
		if (action === "delete_rule") {
			const nextProfile = await store.deleteRule(plain.activeTenant, sourceId, tableId, "", Number(cmd.rulesId));
			profileNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: true,
				message: "已删除所选规则 #" + Number(cmd.rulesId),
				sourceId,
				...tableId ? { tableId } : {}
			};
			return { nextProfile };
		}
		if (action === "ai_parse") {
			const lockKey = sourceId + ":" + (tableId || "__source__");
			if (aiParseInflight.has(lockKey)) throw new Error("这份档案的 AI 正在解析中，请稍等它完成后再试（不要重复点击）");
			aiParseInflight.add(lockKey);
			try {
				if (tableId && cmd.useSchema) {
					const pre = await store.readProfile(plain.activeTenant, sourceId, tableId, kind);
					if (!pre || !pre.schemaSnapshot || !pre.schemaSnapshot.columns || pre.schemaSnapshot.columns.length === 0) await refreshTableProfile(store, plain.activeTenant, sourceId, tableId).catch(() => {});
				}
				const curProf = await store.readProfile(plain.activeTenant, sourceId, tableId, kind);
				const r = await parseTextIntoProfileProposals(ctx, store, {
					tenant: plain.activeTenant,
					sourceId,
					...tableId ? { tableId } : {},
					sourceKind: kind,
					displayName: srcName,
					existingProfile: curProf,
					rawText: String(cmd.text || ""),
					instruction: String(cmd.instruction || ""),
					useSchema: Boolean(cmd.useSchema),
					overviewOnly: Boolean(cmd.overviewOnly)
				});
				profileNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					message: r.message,
					sourceId,
					...tableId ? { tableId } : {}
				};
				return r;
			} catch (e) {
				profileNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: false,
					message: "AI 解析未完成：" + String(e?.message || e),
					sourceId,
					...tableId ? { tableId } : {}
				};
				throw e;
			} finally {
				aiParseInflight.delete(lockKey);
			}
		}
		throw new Error("未知的数据档案操作 action: " + action);
	};
	try {
		ctx.dataVoice = {
			...ctx.dataVoice,
			handleProfileAction
		};
	} catch {}
	sync().catch(() => {});
	let syncTimer = null;
	let disposed = false;
	const pendingTimers = /* @__PURE__ */ new Set();
	const later = (fn, ms) => {
		const t = setTimeout(() => {
			pendingTimers.delete(t);
			if (disposed) return;
			try {
				const res = runDetachedRet(ctx, fn);
				if (res && typeof res.then === "function") res.catch((e) => {
					try {
						ctx?.logger?.warn?.("[data-voice] 后台任务异常: " + String(e?.message || e).slice(0, 160));
					} catch {}
				});
			} catch (e) {
				try {
					ctx?.logger?.warn?.("[data-voice] 定时回调异常: " + String(e?.message || e).slice(0, 160));
				} catch {}
			}
		}, ms);
		pendingTimers.add(t);
		return t;
	};
	const readScanNonce = () => Number(readField("scanNonce") || 0);
	const readField = (key) => {
		const raw = (ctx?.fiber?.effectiveConfig || config)?.[key];
		return isVolatile(raw) ? raw.get() : raw;
	};
	let lastProbeNonce = Number(readField("probeNonce") || 0);
	const seenSourceIds = /* @__PURE__ */ new Set();
	store.listSources().then((l) => {
		for (const s of l) seenSourceIds.add(s.id);
	}).catch(() => {});
	let probingBg = false;
	const manualInflight = /* @__PURE__ */ new Set();
	const sidKey = (id) => id;
	const runManualProbe = async (targetId, tableKey) => {
		if (disposed) return;
		const scopeKey = tableKey.includes("||") ? tableKey : targetId;
		if (!scopeKey || manualInflight.has(scopeKey)) return;
		manualInflight.add(scopeKey);
		try {
			if (tableKey === "probe-test") {
				const cfg = (await store.listSources()).find((s) => s.id === targetId);
				if (cfg) {
					const chk = await runSourceProbeCheck(cfg);
					probeChecks[sidKey(targetId)] = chk;
					if (chk.ok) delete probeErrors[targetId];
					else probeErrors[targetId] = {
						message: chk.detail,
						at: (/* @__PURE__ */ new Date()).toISOString()
					};
					await store.updateSources((cur) => cur.map((s) => s.id === targetId ? {
						...s,
						lastProbe: chk.checkedAt,
						probeOk: chk.ok
					} : s));
				}
			} else if (tableKey.includes("||")) {
				const parts = tableKey.split("||");
				const sid = parts[0];
				const tid = parts.slice(1).join("||");
				await refreshTableProfile(store, plain.activeTenant, sid, tid);
				delete probeErrors[sid];
			} else if (targetId) {
				await refreshSourceTables(store, plain.activeTenant, targetId, async () => {});
				delete probeErrors[targetId];
			} else return;
		} catch (e) {
			const sid = targetId || tableKey.split("||")[0];
			if (sid) probeErrors[sid] = {
				message: e?.message || String(e),
				code: e?.code,
				at: (/* @__PURE__ */ new Date()).toISOString()
			};
		} finally {
			manualInflight.delete(scopeKey);
			await sync().catch(() => {});
		}
	};
	const runAutoProbe = async () => {
		if (probingBg || disposed) return;
		probingBg = true;
		try {
			const list = await store.listSources();
			const rootDir = path.join(store.dataDir, "workspaces", plain.activeTenant, "sources");
			const targets = [];
			for (const s of list) {
				if (!seenSourceIds.has(s.id)) {
					seenSourceIds.add(s.id);
					targets.push(s.id);
					continue;
				}
				try {
					if (!(await readdir(path.join(rootDir, s.id, "tables"), { withFileTypes: true })).some((d) => d.isDirectory())) targets.push(s.id);
				} catch {
					targets.push(s.id);
				}
			}
			for (const id of targets) try {
				await probeSourceTables(store, plain.activeTenant, id, async () => {});
				delete probeErrors[id];
			} catch (e) {
				probeErrors[id] = {
					message: e?.message || String(e),
					code: e?.code,
					at: (/* @__PURE__ */ new Date()).toISOString()
				};
			}
			if (targets.length) await sync();
		} catch {} finally {
			probingBg = false;
		}
	};
	const checkNewSourcesBg = async () => {
		try {
			if ((await store.listSources()).some((s) => !seenSourceIds.has(s.id))) await runAutoProbe();
		} catch {}
	};
	const fsSetup = createFeishuSetup({
		dataDir: store.dataDir,
		publish: async (s) => {
			feishuSetupState = s;
			await sync();
		},
		onResolvedLink: async (res) => {
			linkResolution = {
				...res,
				nonce: Number(readField("resolveNonce") || Date.now())
			};
			await sync();
		},
		onAuthorized: async () => {
			const list = await store.listSources();
			for (const s of list) {
				if (s.kind === "demo" || s.kind === "local") continue;
				try {
					await refreshSourceTables(store, plain.activeTenant, s.id, async () => {});
					delete probeErrors[s.id];
				} catch (e) {
					probeErrors[s.id] = {
						message: e.message || String(e),
						code: e.code,
						at: (/* @__PURE__ */ new Date()).toISOString()
					};
				}
			}
			await sync();
		}
	});
	configureCredentials(store.dataDir);
	const credController = createCredentialController({
		dataDir: store.dataDir,
		publish: async (s) => {
			credentialsState = s;
			await sync();
		},
		resolveLink: async (url) => resolveLinkInfo(url),
		onResolvedLink: async (res) => {
			linkResolution = {
				...res,
				nonce: Date.now()
			};
			await sync();
		},
		onCredentialChanged: async (platform) => {
			const list = await store.listSources();
			for (const s of list) {
				if (!(platform === "google" ? s.kind === "gws-sheet" : s.kind === "lark-base" || s.kind === "lark-sheet")) continue;
				try {
					await refreshSourceTables(store, plain.activeTenant, s.id, async () => {});
					delete probeErrors[s.id];
				} catch (e) {
					probeErrors[s.id] = {
						message: e?.message || String(e),
						code: e?.code,
						at: (/* @__PURE__ */ new Date()).toISOString()
					};
				}
			}
			if (linkResolution && !linkResolution.ok) {
				const url = linkResolution.url;
				const res = await resolveLinkInfo(url).catch(() => null);
				if (res) linkResolution = {
					...res,
					nonce: Number(readField("resolveNonce") || Date.now())
				};
			}
			await sync();
		}
	});
	let lastCredNonce = Number(readField("credNonce") || 0);
	let lastProfileNonce = Number(readField("profileNonce") || 0);
	let lastSkillNonce = Number(readField("skillNonce") || 0);
	let lastSkillAutoCfgKey = String(readField("skillAutoSync")) + "|" + String(readField("skillTargetDir") || "");
	let lastCredNeedNonce = Number(readField("uiNeedNonce") || 0);
	let lastFsNonce = Number(readField("fsNonce") || 0);
	const writeSkillPreviewFile = async (payload) => {
		await mkdir(store.dataDir, { recursive: true });
		const target = path.join(store.dataDir, "skill-merge-preview.json");
		const tmp = target + ".tmp-" + process.pid;
		await writeFile(tmp, JSON.stringify(payload), "utf8");
		await rename(tmp, target);
	};
	const handleSkillAction = async (cmd, nonce) => {
		const action = String(cmd.action || "").trim();
		const targetDir = cmd.targetDir !== void 0 && String(cmd.targetDir).trim() ? String(cmd.targetDir).trim() : String(readField("skillTargetDir") || "");
		try {
			if (action === "sync") {
				const out = runAutoSkillSync({
					targetSkillsDir: targetDir,
					policy: String(cmd.policy || "keep-local"),
					forceTakeover: Boolean(cmd.forceTakeover)
				});
				refreshSkillStatusCache(targetDir);
				const bad = out.results.filter((r) => r.unmanaged);
				skillNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					nonce,
					message: bad.length ? "已同步托管 Skill（有 " + bad.length + " 个同名非托管目录已保护未动）" : "已同步分析 Skill 到用户技能目录"
				};
			} else if (action === "apply-policy") {
				applySkillPolicy({
					policy: String(cmd.policy || "keep-local"),
					skillNames: Array.isArray(cmd.skillNames) ? cmd.skillNames.map(String) : void 0,
					forceTakeover: Boolean(cmd.forceTakeover),
					targetSkillsDir: targetDir || void 0
				});
				refreshSkillStatusCache(targetDir);
				const label = cmd.policy === "overwrite" ? "已以官方版本更新" : cmd.policy === "pin-local" ? "已固定以本地修改版本为准" : "已按本地优先策略处理";
				skillNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					nonce,
					message: label
				};
			} else if (action === "preview-ai-merge") {
				skillNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					nonce,
					message: "AI 正在分析并合并本地与官方修改，请稍候…",
					...cmd.skillName ? { skillName: String(cmd.skillName) } : {}
				};
				await sync();
				const prev = await previewAiSkillMerge(ctx, {
					skillName: String(cmd.skillName || ""),
					...Array.isArray(cmd.relPaths) ? { relPaths: cmd.relPaths.map(String) } : {},
					...targetDir ? { targetSkillsDir: targetDir } : {}
				});
				await writeSkillPreviewFile(prev);
				skillMergePreviewMetaState = {
					previewId: prev.previewId,
					skillName: prev.skillName,
					at: (/* @__PURE__ */ new Date()).toISOString(),
					files: prev.files.map((f) => ({
						relPath: f.relPath,
						rationale: f.rationale
					}))
				};
				skillNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					nonce,
					previewId: prev.previewId,
					skillName: prev.skillName,
					message: "AI 合并预览已生成（尚未写入任何文件），请预览确认后再选择写入"
				};
			} else if (action === "apply-ai-merge") {
				const res = applyAiSkillMerge({
					previewId: String(cmd.previewId || ""),
					...Array.isArray(cmd.acceptPaths) ? { acceptPaths: cmd.acceptPaths.map(String) } : {}
				});
				skillMergePreviewMetaState = null;
				refreshSkillStatusCache(targetDir);
				skillNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					nonce,
					message: "已写入 AI 合并结果（" + res.writtenPaths.length + " 个文件，原文件已备份）"
				};
			} else if (action === "uninstall") {
				runUninstallSkills({ targetSkillsDir: targetDir || void 0 });
				refreshSkillStatusCache(targetDir);
				skillNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					nonce,
					message: "已卸载托管 Skill（保留了你修改过的文件）"
				};
			} else throw new Error("未知的 Skill 操作 action：" + action);
		} catch (e) {
			skillNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: false,
				nonce,
				message: String(e?.message || e).slice(0, 360)
			};
			refreshSkillStatusCache(targetDir);
		}
		await sync();
	};
	const skillBootSyncTimer = setTimeout(() => {
		runDetached(ctx, () => {
			if (disposed || readField("skillAutoSync") === false) return;
			try {
				runAutoSkillSync({ targetSkillsDir: String(readField("skillTargetDir") || "") });
				refreshSkillStatusCache();
				sync();
			} catch (e) {
				ctx?.logger?.warn?.("[data-voice] 分析 Skill 自动同步跳过：" + String(e?.message || e));
			}
		});
	}, 1600);
	const seedBuiltinTimer = setTimeout(() => {
		runDetached(ctx, () => {
			if (disposed) return;
			ensureBuiltinSamplesSeeded(store, storeDataDir(plain.dataDir), plain.activeTenant).then(() => sync()).catch((e) => {
				ctx?.logger?.warn?.("[data-voice] 预置模拟示例源初始化跳过: " + String(e?.message || e));
			});
		});
	}, 1200);
	let lastPreviewNonce = Number(readField("previewNonce") || 0);
	let lastSourceConfigNonce = Number(readField("sourceConfigNonce") || 0);
	const runCandidatePreview = async (rawSpecOverride) => {
		let spec = {};
		try {
			spec = JSON.parse(rawSpecOverride !== void 0 ? rawSpecOverride : String(readField("previewCandidate") || "{}"));
		} catch {
			return;
		}
		if (!spec || !spec.kind || !spec.params) return;
		const nonceAtStart = Number(readField("previewNonce") || 0);
		if (typeof spec.tableId === "string" && spec.tableId.trim()) {
			const tId = spec.tableId.trim();
			let oneTimer = null;
			const oneTimeout = new Promise((_, rej) => {
				oneTimer = setTimeout(() => rej(/* @__PURE__ */ new Error("该表样本读取超时（30 秒）")), 3e4);
			});
			let one;
			try {
				one = await Promise.race([buildCandidateTableSample(spec.kind, spec.params, tId), oneTimeout]);
			} catch (e) {
				one = {
					tableId: tId,
					displayName: tId,
					columns: [],
					sampleRows: [],
					error: String(e?.message || e)
				};
			} finally {
				if (oneTimer) clearTimeout(oneTimer);
			}
			if (nonceAtStart !== Number(readField("previewNonce") || 0)) return;
			const key = candidatePreviewKey(spec.kind || "", spec.params || {});
			if (candidatePreviewState && candidatePreviewState.key === key) {
				const merged = (candidatePreviewState.tables || []).filter((t) => t.tableId !== one.tableId).concat([one]).slice(-60);
				candidatePreviewState = Object.assign({}, candidatePreviewState, {
					tables: merged,
					lastLoadedTable: one,
					updatedAt: (/* @__PURE__ */ new Date()).toISOString()
				});
				await sync();
			}
			return;
		}
		let previewTimer = null;
		const timeoutP = new Promise((_, rej) => {
			previewTimer = setTimeout(() => rej(/* @__PURE__ */ new Error("预览拉取超时（超过 45 秒），可缩小数据集范围后点「刷新预览」重试")), 45e3);
		});
		let res;
		try {
			res = await Promise.race([buildCandidatePreview(spec.kind, spec.params), timeoutP]);
		} catch (e) {
			res = {
				key: candidatePreviewKey(spec.kind || "", spec.params || {}),
				ok: false,
				kind: spec.kind,
				typeLabel: "数据源",
				totalTables: 0,
				tables: [],
				error: String(e?.message || e),
				updatedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
		} finally {
			if (previewTimer) clearTimeout(previewTimer);
		}
		if (nonceAtStart !== Number(readField("previewNonce") || 0)) return;
		candidatePreviewState = res;
		await sync();
	};
	let lastResolveNonce = Number(readField("resolveNonce") || 0);
	const runLinkResolve = async () => {
		const url = String(readField("resolveUrl") || "").trim();
		const nonce = Number(readField("resolveNonce") || 0);
		if (!url) return;
		const res = await resolveLinkInfo(url);
		if (nonce !== Number(readField("resolveNonce") || 0)) return;
		linkResolution = {
			...res,
			nonce
		};
		await sync();
		if (!res.ok && (url.toLowerCase().includes("feishu") || url.toLowerCase().includes("lark"))) await fsSetup.check(false).catch(() => {});
	};
	let lastScanNonce = readScanNonce();
	let scanning = false;
	const runDiscovery = async (autoStartPg) => {
		if (scanning || disposed) return;
		scanning = true;
		try {
			dbCandidates = await discoverLocalDatabases(store.dataDir, workspaceRoots(), autoStartPg);
			await sync();
		} catch {} finally {
			scanning = false;
		}
	};
	const scheduleSync = (withDiscovery = false) => {
		if (syncTimer) clearTimeout(syncTimer);
		syncTimer = setTimeout(() => {
			syncTimer = null;
			sync().then(() => {
				if (withDiscovery) return runDiscovery(false);
			}).catch(() => {});
		}, 200);
	};
	let sourceActionChain = Promise.resolve();
	const runOneSourceConfigAction = async (raw, capturedNonce) => {
		const actionNonce = capturedNonce !== void 0 ? capturedNonce : Number(readField("sourceConfigNonce") || 0);
		let cmd = {};
		try {
			cmd = JSON.parse(String(raw || "{}"));
		} catch {
			return;
		}
		const action = String(cmd.action || "");
		try {
			if (action === "add_source") {
				const s = cmd.source || {};
				const params = {};
				for (const [k, v] of Object.entries(s.params && typeof s.params === "object" && !Array.isArray(s.params) ? s.params : {})) params[k] = String(v);
				const created = await store.addSource({
					id: String(s.id || ""),
					kind: s.kind,
					name: String(s.name || s.id || ""),
					visibility: s.visibility === "shared" ? "shared" : "personal",
					owner: String(s.owner || "current-user"),
					params,
					tags: cleanTags(s.tags, 20)
				});
				sourceActionNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					message: "已保存数据源「" + (created.name || created.id) + "」",
					action,
					nonce: actionNonce,
					sourceId: created.id
				};
				await sync();
				later(() => {
					checkNewSourcesBg().catch(() => {});
				}, 150);
				return;
			} else if (action === "delete_source") {
				const sid = String(cmd.sourceId || "");
				await store.removeSource(sid);
				sourceActionNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					message: "已移除数据源",
					action,
					nonce: actionNonce,
					sourceId: String(cmd.sourceId || "")
				};
			} else if (action === "update_source_tags") {
				const sid = String(cmd.sourceId || "");
				const tags = cleanTags(cmd.tags, 20);
				await store.updateSources((cur) => cur.map((s) => s.id === sid ? {
					...s,
					tags
				} : s));
				sourceActionNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					message: "标签已更新",
					action,
					nonce: actionNonce,
					sourceId: String(cmd.sourceId || "")
				};
			} else if (action === "rename_source_tag") {
				const from = String(cmd.from || "").trim();
				const to = String(cmd.to || "").trim().slice(0, 20);
				if (!from) throw new Error("请填写要重命名的原标签");
				let affected = 0;
				await store.updateSources((cur) => cur.map((s) => {
					const tags = Array.isArray(s.tags) ? s.tags : [];
					if (tags.indexOf(from) < 0) return s;
					affected++;
					const nextTags = to ? tags.map((t) => t === from ? to : t) : tags.filter((t) => t !== from);
					return {
						...s,
						tags: cleanTags(nextTags, 20)
					};
				}));
				sourceActionNoticeState = {
					at: (/* @__PURE__ */ new Date()).toISOString(),
					ok: true,
					message: to ? "已将 " + affected + " 个源上的「" + from + "」改为「" + to + "」" : "已从 " + affected + " 个源上移除「" + from + "」",
					action,
					nonce: actionNonce
				};
			} else throw new Error("未知的源配置操作: " + action);
		} catch (e) {
			sourceActionNoticeState = {
				at: (/* @__PURE__ */ new Date()).toISOString(),
				ok: false,
				message: String(e?.message || e).slice(0, 200),
				action,
				nonce: actionNonce,
				sourceId: String(cmd.sourceId || cmd.source && cmd.source.id || "")
			};
			await sync().catch(() => {});
			return;
		}
		await sync().catch(() => {});
	};
	const handleSourceConfigAction = (raw, nonce) => {
		const next = sourceActionChain.then(() => runOneSourceConfigAction(raw, nonce)).catch(() => {});
		sourceActionChain = next;
		return next;
	};
	const initialInstrLeftover = {
		previewCandidate: String(readField("previewCandidate") || ""),
		profileAction: String(readField("profileAction") || ""),
		credAction: String(readField("credAction") || "")
	};
	const cleanupInstrTimer = later(() => {
		if (!configEditorReady) return;
		runDetached(ctx, () => {
			Promise.resolve(ctx.configEditor.edit(entryRef, (cur) => {
				const next = { ...cur };
				let dirty = false;
				for (const k of [
					"previewCandidate",
					"profileAction",
					"credAction"
				]) if (initialInstrLeftover[k] && next[k] === initialInstrLeftover[k]) {
					next[k] = "";
					dirty = true;
				}
				return dirty ? next : cur;
			})).catch(() => {});
		});
	}, 1500);
	let lastNeedCheckAt = 0;
	const runOnDemandChecks = () => {
		const now = Date.now();
		if (now - lastNeedCheckAt < 3e4 || disposed) return;
		lastNeedCheckAt = now;
		runDiscovery(plain.autoStartLocalPg).catch(() => {});
		fsSetup.check().catch(() => {});
		credController.handle(JSON.stringify({ action: "refresh" })).catch(() => {});
	};
	const bootProbeTimer = later(() => {
		runAutoProbe().catch(() => {});
	}, 2400);
	const unsubs = [];
	try {
		if (typeof ctx.on === "function") {
			const offPre = ctx.on("agent/pre-step", async (_payload, next) => {
				const decision = await next();
				if (!decision || decision.kind === "reject" || !Array.isArray(decision.messages)) return decision;
				try {
					if (!decision.messages.some((m) => {
						if (!m || !m.source || m.source.kind !== "user" || !Array.isArray(m.content)) return false;
						return m.content.some((b) => b && b.type === "text" && typeof b.text === "string" && (b.text.includes("<data_source") || b.text.includes("@")));
					})) return decision;
					const sid = sessionIdOfAgent(_payload && _payload.agent);
					const expanded = await expandDataSourceInMessages(decision.messages, store, plain.activeTenant, (deliveredRuleKeys) => {
						if (!sid) return;
						const ledger = getSessionRuleLedger(sid);
						for (const k of deliveredRuleKeys) ledger.add(k);
					});
					if (expanded === decision.messages) return decision;
					return {
						...decision,
						messages: expanded
					};
				} catch {
					return decision;
				}
			}, { prepend: true });
			if (typeof offPre === "function") unsubs.push(offPre);
			if (Boolean(config?.backtrackAutoJudge)) {
				const traceTracker = new TraceTracker();
				try {
					const offToolRes = ctx.on("tools/result", (exec, result) => {
						try {
							const sid = String(exec?.agent?.session?.id || exec?.agent?.sessionId || "");
							if (sid && exec?.name) traceTracker.recordToolResult(sid, String(exec.name), exec.arguments, result);
						} catch {}
					});
					if (typeof offToolRes === "function") unsubs.push(offToolRes);
					const offTurnStop = ctx.on("agent/turn-stopping", (payload) => {
						try {
							const sid = String(payload?.agent?.session?.id || payload?.agent?.sessionId || "");
							if (!sid) return;
							later(() => {
								evaluateBacktrackAtTurnEnd(traceTracker, {
									store,
									tenant: plain.activeTenant,
									sync,
									ctx,
									logger: ctx.logger,
									auditPath: path.join(storeDataDir(plain.dataDir), "backtrack-audit.jsonl")
								}, sid).catch(() => {});
							}, 80);
						} catch {}
					});
					if (typeof offTurnStop === "function") unsubs.push(offTurnStop);
				} catch {}
			}
		}
	} catch {}
	if (typeof ctx.on === "function") for (const ev of ["settings/document-updated", "internal/commit"]) try {
		const off = ctx.on(ev, (...args) => {
			if (ev === "settings/document-updated" && args[0] !== void 0 && String(args[0]) !== "data-voice") return;
			const unNonce = Number(readField("uiNeedNonce") || 0);
			if (unNonce !== lastCredNeedNonce) {
				lastCredNeedNonce = unNonce;
				runOnDemandChecks();
			}
			const scNonce = Number(readField("sourceConfigNonce") || 0);
			if (scNonce !== lastSourceConfigNonce) {
				lastSourceConfigNonce = scNonce;
				const scRaw = String(readField("sourceConfigAction") || "");
				if (scRaw) later(() => {
					handleSourceConfigAction(scRaw, scNonce).catch(() => {});
				}, 60);
			}
			const pNonce2 = Number(readField("profileNonce") || 0);
			const sN = Number(readField("skillNonce") || 0);
			if (sN !== lastSkillNonce) {
				lastSkillNonce = sN;
				const sRaw = String(readField("skillAction") || "");
				if (sRaw) {
					let sCmd = null;
					try {
						sCmd = JSON.parse(sRaw);
					} catch {
						ctx?.logger?.warn?.("[data-voice] 忽略非 JSON 的 skillAction");
						return;
					}
					if (sCmd && typeof sCmd === "object") {
						const captured = sCmd;
						const capNonce = sN;
						later(() => {
							runDetached(ctx, () => {
								handleSkillAction(captured, capNonce).catch(() => {});
							});
						}, 50);
					}
				}
			}
			const autoSyncCfgKey = String(readField("skillAutoSync")) + "|" + String(readField("skillTargetDir") || "");
			if (autoSyncCfgKey !== lastSkillAutoCfgKey) {
				lastSkillAutoCfgKey = autoSyncCfgKey;
				if (readField("skillAutoSync") !== false) later(() => {
					runDetached(ctx, () => {
						try {
							runAutoSkillSync({ targetSkillsDir: String(readField("skillTargetDir") || "") });
							refreshSkillStatusCache();
							sync();
						} catch {}
					});
				}, 200);
			}
			if (pNonce2 !== lastProfileNonce) {
				lastProfileNonce = pNonce2;
				const pRaw = String(readField("profileAction") || "");
				if (pRaw) later(() => {
					let parsedCmd = null;
					try {
						parsedCmd = JSON.parse(pRaw);
					} catch {
						ctx?.logger?.warn?.("[data-voice] 忽略非 JSON 的 profileAction 指令");
						return;
					}
					if (!parsedCmd || typeof parsedCmd !== "object") return;
					handleProfileAction(parsedCmd).then(() => sync(), (e) => {
						ctx?.logger?.warn?.("[data-voice] 档案操作失败: " + String(e?.message || e).slice(0, 160));
						return sync().catch(() => {});
					});
				}, 80);
			}
			const cN = Number(readField("credNonce") || 0);
			if (cN !== lastCredNonce) {
				lastCredNonce = cN;
				const cRaw = String(readField("credAction") || "");
				if (cRaw) later(() => {
					credController.handle(cRaw).catch(() => {});
				}, 80);
			}
			const pvN = Number(readField("previewNonce") || 0);
			if (pvN !== lastPreviewNonce) {
				lastPreviewNonce = pvN;
				const pvRaw = String(readField("previewCandidate") || "");
				later(() => {
					runCandidatePreview(pvRaw).catch(() => {});
				}, 80);
			}
			const fsN = Number(readField("fsNonce") || 0);
			if (fsN !== lastFsNonce) {
				lastFsNonce = fsN;
				const act = String(readField("fsAction") || "");
				const prm = String(readField("fsParam") || "");
				if (act) later(() => {
					fsSetup.handle(act, prm).catch(() => {});
				}, 80);
			}
			const rNonce = Number(readField("resolveNonce") || 0);
			if (rNonce !== lastResolveNonce) {
				lastResolveNonce = rNonce;
				later(() => {
					runLinkResolve().catch(() => {});
				}, 150);
			}
			const nonce = readScanNonce();
			const scanRequested = nonce !== lastScanNonce;
			lastScanNonce = nonce;
			const pNonce = Number(readField("probeNonce") || 0);
			const probeRequested = pNonce !== lastProbeNonce;
			lastProbeNonce = pNonce;
			if (probeRequested) {
				const target = String(readField("probeSourceId") || "");
				const tKey = String(readField("probeTableKey") || "");
				scheduleSync(false);
				later(() => {
					runManualProbe(target, tKey).catch(() => {});
				}, 120);
				return;
			}
			if (scanRequested) {
				scheduleSync(false);
				later(() => {
					runDiscovery(true).catch(() => {});
				}, 300);
				return;
			}
			scheduleSync(false);
			later(() => {
				checkNewSourcesBg().catch(() => {});
			}, 400);
		});
		if (typeof off === "function") unsubs.push(off);
	} catch {}
	try {
		if (typeof ctx.inject === "function") ctx.inject(["webServer"], (wctx) => {
			try {
				const makeSnapHandler = (fileName) => async (_req, res) => {
					try {
						const fp = path.join(store.dataDir, fileName);
						const st = await stat(fp).catch(() => null);
						if (!st) {
							res.writeHead(404, {
								"Content-Type": "application/json; charset=utf-8",
								"Cache-Control": "no-store"
							});
							res.end("{}");
							return;
						}
						const etag = "\"" + st.size.toString(16) + "-" + Math.floor(Number(st.mtimeMs)).toString(16) + "\"";
						const inm = String(_req && _req.headers && _req.headers["if-none-match"] || "");
						if (inm && inm.split(",").map((x) => x.trim()).includes(etag)) {
							res.writeHead(304, {
								ETag: etag,
								"Cache-Control": "no-cache"
							});
							res.end();
							return;
						}
						const body = await readFile(fp, "utf8");
						res.writeHead(200, {
							"Content-Type": "application/json; charset=utf-8",
							"Cache-Control": "no-cache",
							ETag: etag,
							"Content-Length": Buffer.byteLength(body)
						});
						res.end(body);
					} catch {
						try {
							res.writeHead(500, {
								"Content-Type": "application/json; charset=utf-8",
								"Cache-Control": "no-store"
							});
							res.end("{}");
						} catch {}
					}
				};
				const route = {
					kind: "exact",
					path: "/plugins/data-voice/index.json",
					handler: makeSnapHandler("index.json")
				};
				const previewRoute = {
					kind: "exact",
					path: "/plugins/data-voice/skill-merge-preview.json",
					handler: makeSnapHandler("skill-merge-preview.json")
				};
				wctx.effect(() => wctx.webServer.register(route), "data-voice: snapshot index.json route");
				wctx.effect(() => wctx.webServer.register(previewRoute), "data-voice: skill merge preview route");
			} catch {}
		});
	} catch {}
	try {
		refreshSkillStatusCache();
	} catch {}
	later(() => {
		credController.buildAndPublish().catch(() => {});
	}, 3e3);
	return async () => {
		disposed = true;
		clearTimeout(cleanupInstrTimer);
		clearTimeout(seedBuiltinTimer);
		clearTimeout(skillBootSyncTimer);
		clearTimeout(bootProbeTimer);
		credController.dispose();
		for (const off of skillDisposers) try {
			off();
		} catch {}
		toolDisposer();
		if (syncTimer) clearTimeout(syncTimer);
		for (const off of unsubs) try {
			off();
		} catch {}
		for (const t of pendingTimers) try {
			clearTimeout(t);
		} catch {}
		pendingTimers.clear();
		try {
			delete ctx.dataVoice;
		} catch {}
	};
}
export { Config, DataVoiceError, DataVoiceStore, apply, inject };
