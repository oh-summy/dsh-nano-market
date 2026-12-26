window.__ModuleLoader__.load({
	id: "@oh-summy/data-voice",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const React = require("react");
		// data-voice client v2：左侧栏入口 + 数据源面板 + @ 引用浮层。
// 数据通道（DESIGN.md「client 通道实测」）：
//   host 把索引快照写 <dataDir>/index.json + 每个注册工作区根 .datavoice/index.json；
//   client 经 ctx.remote.session.list() 找会话 → 其 cwd → ctx.remote.workspaceFiles.read(
//   sessionId, 宿主绝对路径) 读取。remote.session/workspaceFiles 软读（ctx.get），老宿主缺失时降级。
// 写操作（登记/删除/刷新）走 agent 工具（datavoice_add_source 等）——面板只做浏览与引导。
const P = require("@deepseek-ai/dsh-client-ui-primitives");
const inject = ["slots", "locale", "remote", "configForms"];

const NS = "data-voice.panel";
const PACKAGE = "@oh-summy/data-voice";
const PANEL_ID = "dataVoice";
const POLL_MS = 10000;

const zh = {
  panel: "数据源",
  panelSubtitle: "多源接入 · @ 引用 · 表档案",
  personalGroup: "个人数据源",
  sharedGroup: "公共数据源",
  noIndex: "索引快照未就绪",
  noIndexHint: "先在对话里让 agent 登记一个数据源（datavoice_add_source），再打开此页。",
  noSources: "还没有数据源",
  noSourcesHint: "在对话里说「帮我登记一个本地数据源（CSV / SQLite）」，agent 会完成登记与探查。",
  agentHint: "登记 / 删除数据源、刷新 schema 快照：在对话里告诉 agent（工具：datavoice_add_source / datavoice_remove_source / datavoice_refresh_schema）",
  refreshHint: "刷新该表 schema：让 agent 执行 datavoice_refresh_schema",
  schema: "表结构",
  tags: "标签",
  noTags: "（无）",
  probedAt: "最后探查",
  params: "连接参数",
  status: "状态",
  probeOk: "可用",
  probeFail: "探查失败",
  tablesCount: "张表",
  emptyProfile: "该表尚无档案（未探查 schema）——让 agent 执行 datavoice_list_tables 懒建档。",
  panelTitle: "data-voice 数据源",
  noMatch: "没有匹配的表——继续输入或让 agent 执行 datavoice_list_tables 浏览全部表。",
  loadFail: "索引快照读取失败（首次使用请先让 agent 登记数据源）。",
  insertHint: "点击插入 @源.表 引用",
  addSourceBtn: "＋ 添加数据源",
  formTitle: "登记数据源",
  formId: "源 ID",
  formIdHint: "字母数字点连字符，如 local-sales；@引用的前缀",
  formName: "显示名",
  formKind: "类型",
  formVisibility: "可见范围",
  visPersonal: "个人（仅本人）",
  visShared: "公共（团队共享）",
  formOwner: "登记人",
  formPathLocal: "本地路径（文件夹或 CSV/TSV/JSON/JSONL 文件）",
  formPathSqlite: "SQLite 文件路径（.db / .sqlite）",
  formTags: "业务标签（逗号分隔，初始键：订单/客户/财务…）",
  submit: "登记并探查",
  cancel: "取消",
  saving: "保存中…",
  saved: "已保存 ✓（正在生效…）",
  saveFail: "保存失败：",
  deleteSource: "删除",
  confirmDelete: "再点一次确认删除",
  dupId: "源 ID 已存在",
  badId: "ID 只允许字母数字点连字符",
};

const en = {
  panel: "Data Sources",
  panelSubtitle: "multi-source · @ refs · table profiles",
  personalGroup: "Personal sources",
  sharedGroup: "Shared sources",
  noIndex: "Index snapshot not ready",
  noIndexHint: "Ask the agent to register a source first (datavoice_add_source), then open this panel.",
  noSources: "No sources yet",
  noSourcesHint: "Say “register a local data source (CSV / SQLite)” in the chat — the agent will register and probe it.",
  agentHint: "Register / remove sources or refresh schema snapshots: ask the agent (tools: datavoice_add_source / datavoice_remove_source / datavoice_refresh_schema)",
  refreshHint: "Refresh this table's schema: ask the agent to run datavoice_refresh_schema",
  schema: "Schema",
  tags: "Tags",
  noTags: "(none)",
  probedAt: "Last probed",
  params: "Connection params",
  status: "Status",
  probeOk: "ok",
  probeFail: "probe failed",
  tablesCount: "tables",
  emptyProfile: "No profile for this table yet — ask the agent to run datavoice_list_tables to create one.",
  panelTitle: "data-voice sources",
  noMatch: "No matching table — keep typing or ask the agent to run datavoice_list_tables.",
  loadFail: "Index snapshot unavailable (register a source first).",
  insertHint: "Click to insert a @source.table reference",
  addSourceBtn: "＋ Add source",
  formTitle: "Register a data source",
  formId: "Source ID",
  formIdHint: "letters/digits/dots/dashes, e.g. local-sales; used as @ prefix",
  formName: "Display name",
  formKind: "Type",
  formVisibility: "Visibility",
  visPersonal: "Personal",
  visShared: "Shared",
  formOwner: "Owner",
  formPathLocal: "Local path (folder or CSV/TSV/JSON/JSONL file)",
  formPathSqlite: "SQLite file path (.db / .sqlite)",
  formTags: "Business tags (comma-separated; seed keys: orders/customers/finance…)",
  submit: "Register & probe",
  cancel: "Cancel",
  saving: "Saving…",
  saved: "Saved ✓ (taking effect…)",
  saveFail: "Save failed: ",
  deleteSource: "Delete",
  confirmDelete: "Click again to confirm",
  dupId: "Source ID already exists",
  badId: "ID allows letters/digits/dots/dashes only",
};

// ---- 索引快照读取（宿主绝对路径 + 会话作用域）----
async function loadIndex(ctx) {
  try {
    const sess = typeof ctx.get === "function" ? ctx.get("remote.session") : (ctx.remote && ctx.remote.session);
    const wf = typeof ctx.get === "function" ? ctx.get("remote.workspaceFiles") : (ctx.remote && ctx.remote.workspaceFiles);
    if (!sess || typeof sess.list !== "function" || !wf || typeof wf.read !== "function") return null;
    const listed = await sess.list({});
    if (!listed || !listed.ok || !Array.isArray(listed.value && listed.value.items)) return null;
    const items = listed.value.items.filter((s) => s && typeof s.cwd === "string" && s.cwd);
    if (items.length === 0) return null;
    items.sort((a, b) => ((b.agentAvailable ? 1 : 0) - (a.agentAvailable ? 1 : 0)) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
    for (const s of items.slice(0, 5)) {
      const abs = s.cwd.replace(/\/+$/, "") + "/.datavoice/index.json";
      const res = await wf.read(s.sessionId, abs, {});
      if (res && res.ok && res.value && typeof res.value.text === "string" && res.value.text.trim()) {
        try { return JSON.parse(res.value.text); } catch { continue; }
      }
    }
    return null;
  } catch { return null; }
}

// ---- 侧边栏入口图标（logo 迷你版：三递进条 + 琥珀火花）----
function DataVoiceIcon(props) {
  const size = props && props.size ? props.size : 18;
  const active = !!(props && props.active);
  const main = active ? "#3b82f6" : "currentColor";
  return React.createElement("svg", { width: size, height: size, viewBox: "0 0 48 48", "aria-hidden": true },
    React.createElement("rect", { x: 11, y: 27, width: 6, height: 10, rx: 2.5, fill: main, opacity: 0.7 }),
    React.createElement("rect", { x: 21, y: 21, width: 6, height: 16, rx: 2.5, fill: main, opacity: 0.85 }),
    React.createElement("rect", { x: 31, y: 14, width: 6, height: 23, rx: 2.5, fill: main }),
    React.createElement("circle", { cx: 34, cy: 9.5, r: 3.5, fill: "#fbbf24" }),
  );
}

// ---- 数据源面板（main 面板，key = PANEL_ID；浏览 + agent 引导，写操作走工具）----
const KIND_LABEL = { demo: "示例", local: "本地", sqlite: "SQLite", bq: "BigQuery", "lark-base": "飞书多维", "lark-sheet": "飞书表格", "gws-sheet": "Google 表格" };
const KIND_ENUM = ["demo", "local", "sqlite", "bq", "lark-base", "lark-sheet", "gws-sheet"];

// ---- sources 字段定义（configForms JSON 往返：面板程序化写，用户不见原始文本）----
function sourcesFieldDefinition(field) {
  const base = P.settingsTextField(field.path);
  return {
    ...base,
    format(value) { return JSON.stringify(Array.isArray(value) ? value : [], null, 2); },
    parse(text) {
      let list;
      try { list = JSON.parse(text); } catch { return undefined; }
      if (!Array.isArray(list)) return undefined;
      const ok = list.every((s) => s && typeof s === "object"
        && typeof s.id === "string" && /^[A-Za-z0-9_.-]+$/.test(s.id)
        && typeof s.name === "string"
        && (s.visibility === "personal" || s.visibility === "shared")
        && typeof s.owner === "string"
        && s.params && typeof s.params === "object" && !Array.isArray(s.params)
        && Object.entries(s.params).every(([k, v]) => typeof k === "string" && typeof v === "string"));
      if (!ok) return undefined;
      return { kind: "set", value: list.map((s) => ({
        id: s.id, kind: s.kind, name: s.name, visibility: s.visibility, owner: s.owner,
        params: { ...s.params }, tags: Array.isArray(s.tags) ? s.tags.map(String) : [], createdAt: String(s.createdAt || ""),
      })) };
    },
  };
}

// 面板写通道：configForms get(ENTRY) → SettingsFormModel → edit+save（connect-lark 设置页同型）
function createSourcesWriter(ctx) {
  if (!ctx.configForms || typeof ctx.configForms.get !== "function") return null;
  let scope;
  try { scope = ctx.configForms.get(ENTRY); } catch { return null; }
  if (!scope) return null;
  const form = new P.SettingsFormModel(scope, [{ path: "sources", kind: "json" }].map(sourcesFieldDefinition));
  return {
    current() {
      try {
        const value = scope.getSnapshot().value;
        return Array.isArray(value && value.sources) ? value.sources : [];
      } catch { return []; }
    },
    async save(next) {
      form.actions().edit("sources", JSON.stringify(next, null, 2));
      const result = await form.actions().save();
      if (result && result.ok === false) throw new Error(result.error && result.error.message || "save failed");
    },
  };
}

function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

function DataVoicePanel(ctx, writer) {
  const t = ctx.locale.bind(NS);
  const [index, setIndex] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const [src, setSrc] = React.useState(null);     // 选中源 id
  const [tbl, setTbl] = React.useState(null);    // 选中表 tableId
  const [showForm, setShowForm] = React.useState(false);
  const [formErr, setFormErr] = React.useState("");
  const [saveState, setSaveState] = React.useState("idle"); // idle | saving | saved
  const [confirmId, setConfirmId] = React.useState(null);
  const [draft, setDraft] = React.useState({ id: "", kind: "local", name: "", visibility: "personal", owner: "current-user", rootPath: "", dbPath: "", tags: "" });

  const submitSource = async () => {
    if (!writer) return;
    const id = draft.id.trim();
    if (!/^[A-Za-z0-9_.-]+$/.test(id)) { setFormErr(t.badId); return; }
    const list = writer.current();
    if (list.some((s) => s.id === id)) { setFormErr(t.dupId); return; }
    const params = {};
    if (draft.kind === "local" && draft.rootPath.trim()) params.rootPath = draft.rootPath.trim();
    if (draft.kind === "sqlite" && draft.dbPath.trim()) params.dbPath = draft.dbPath.trim();
    const entry = {
      id, kind: draft.kind, name: draft.name.trim() || id, visibility: draft.visibility,
      owner: draft.owner.trim() || "current-user", params,
      tags: draft.tags.split(/[,，]/).map((x) => x.trim()).filter(Boolean),
      createdAt: new Date().toISOString(),
    };
    setSaveState("saving"); setFormErr("");
    try {
      await writer.save(list.concat([entry]));
      setSaveState("saved"); setShowForm(false);
      setDraft({ ...draft, id: "", name: "", rootPath: "", dbPath: "", tags: "" });
      setTimeout(() => refresh(), 1200); setTimeout(() => refresh(), 4000);
      setTimeout(() => setSaveState("idle"), 4000);
    } catch (error) {
      setSaveState("idle");
      setFormErr(t.saveFail + (error && error.message ? error.message : String(error)));
    }
  };

  const deleteSource = async (id) => {
    if (!writer) return;
    if (confirmId !== id) { setConfirmId(id); return; } // 两击确认，不用 window.confirm
    setConfirmId(null);
    try {
      await writer.save(writer.current().filter((s) => s.id !== id));
      if (src === id) { setSrc(null); setTbl(null); }
      setTimeout(() => refresh(), 1200);
    } catch { /* 保存失败：静默，下次再试 */ }
  };

  const refresh = React.useCallback(() => {
    let alive = true;
    loadIndex(ctx).then((idx) => {
      if (!alive) return;
      setIndex(idx);
      setFailed(idx === null);
    });
    return () => { alive = false; };
  }, [ctx]);

  React.useEffect(() => {
    const dispose = refresh();
    const timer = setInterval(() => { loadIndex(ctx).then((idx) => { setIndex(idx); setFailed(idx === null); }); }, POLL_MS);
    return () => { dispose(); clearInterval(timer); };
  }, [refresh]);

  const sources = index && Array.isArray(index.sources) ? index.sources : [];
  const tables = index && Array.isArray(index.tables) ? index.tables : [];
  const personal = sources.filter((s) => s.visibility !== "shared");
  const shared = sources.filter((s) => s.visibility === "shared");
  const activeSrc = src ? sources.find((s) => s.id === src) : null;
  const activeTables = activeSrc ? tables.filter((x) => x.sourceId === activeSrc.id) : [];
  const activeTbl = activeSrc && tbl ? activeTables.find((x) => x.tableId === tbl) : null;

  const card = { border: "1px solid rgba(127,127,127,0.25)", borderRadius: "10px", padding: "10px 12px", cursor: "pointer", background: "transparent" };
  const cardActive = { ...card, borderColor: "#3b82f6" };
  const small = { fontSize: "12px", opacity: 0.65 };
  const groupLabel = { fontSize: "12px", fontWeight: 600, opacity: 0.7, margin: "14px 0 6px" };
  const dot = (color) => ({ width: "8px", height: "8px", borderRadius: "50%", background: color, display: "inline-block", flexShrink: 0 });

  const SourceRow = (s) => {
    const count = tables.filter((x) => x.sourceId === s.id).length;
    const dotColor = s.probeOk === false ? "#ef4444" : (count > 0 ? "#22c55e" : "#3b82f6");
    return React.createElement("div", {
      key: s.id, className: "dv-card",
      style: { ...(activeSrc && activeSrc.id === s.id ? cardActive : card), position: "relative" },
      onClick: () => { setSrc(activeSrc && activeSrc.id === s.id ? null : s.id); setTbl(null); },
    },
      React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", paddingRight: "64px" } },
        React.createElement("span", { style: dot(dotColor) }),
        React.createElement("span", { style: { fontWeight: 600 } }, s.name || s.id),
        React.createElement("span", { style: { ...small, border: "1px solid currentColor", borderRadius: "8px", padding: "0 6px", opacity: 0.7 } }, KIND_LABEL[s.kind] || s.kind),
      ),
      s.params && Object.keys(s.params).length > 0 ? React.createElement("div", { style: { ...small, marginTop: "4px", wordBreak: "break-all" } },
        Object.entries(s.params).map(([k, v]) => k + "=" + v).join("  ")) : null,
      React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginTop: "6px" } },
        React.createElement("span", { style: small }, count + " " + t.tablesCount),
        React.createElement("button", {
          className: "dv-btn dv-btn-danger", style: { marginLeft: "auto" },
          onClick: (e) => { e.stopPropagation(); deleteSource(s.id); },
        }, confirmId === s.id ? t.confirmDelete : t.deleteSource),
      ),
    );
  };

  const sourceGroup = (label, list, color) => {
    if (list.length === 0) return null;
    return [React.createElement("div", { key: "g-" + label, style: groupLabel },
      React.createElement("span", { style: { ...dot(color), marginRight: "6px" } }), label),
      list.map(SourceRow)];
  };

  const tableRow = (x) => {
    const active2 = activeTbl && activeTbl.tableId === x.tableId;
    return React.createElement("div", {
      key: x.tableId,
      style: { ...card, ...(active2 ? { borderColor: "#3b82f6" } : {}), padding: "8px 10px", cursor: "pointer" },
      onClick: () => setTbl(active2 ? null : x.tableId),
    },
      React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" } },
        React.createElement("span", { style: { fontWeight: 600 } }, x.displayName || x.tableId),
        (x.tags || []).slice(0, 4).map((tag) => React.createElement("span", { key: tag, style: { fontSize: "11px", border: "1px solid currentColor", borderRadius: "8px", padding: "0 6px", opacity: 0.7 } }, tag)),
      ),
      x.probedAt ? React.createElement("div", { style: small }, x.probedAt) : null,
    );
  };

  const profileView = activeTbl ? React.createElement("div", { style: { marginTop: "10px", ...card, cursor: "default" } },
      React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" } },
        React.createElement("span", { style: { fontWeight: 700 } }, "@" + activeSrc.id + "." + activeTbl.tableId),
        (activeTbl.tags || []).length > 0 ? React.createElement("span", { style: small }, t.tags + ": " + activeTbl.tags.join(", ")) : null,
      ),
      activeTbl.columns && activeTbl.columns.length > 0
        ? React.createElement("div", null,
            React.createElement("div", { style: { ...small, marginBottom: "4px" } }, t.schema),
            React.createElement("table", { style: { width: "100%", borderCollapse: "collapse", fontSize: "12px" } },
              React.createElement("thead", null, React.createElement("tr", null,
                ["列", "类型", "可空", "示例"].map((h) => React.createElement("th", { key: h, style: { textAlign: "left", padding: "3px 8px", borderBottom: "1px solid currentColor", opacity: 0.6, fontWeight: 600 } }, h)),
              )),
              React.createElement("tbody", null, activeTbl.columns.map((c) => React.createElement("tr", { key: c.name },
                React.createElement("td", { style: { padding: "3px 8px", borderBottom: "1px solid rgba(127,127,127,0.15)" } }, c.name),
                React.createElement("td", { style: { padding: "3px 8px", borderBottom: "1px solid rgba(127,127,127,0.15)", opacity: 0.8 } }, c.type),
                React.createElement("td", { style: { padding: "3px 8px", borderBottom: "1px solid rgba(127,127,127,0.15)" } }, c.nullable ? "✓" : ""),
                React.createElement("td", { style: { padding: "3px 8px", borderBottom: "1px solid rgba(127,127,127,0.15)", opacity: 0.6 } }, String(c.sample !== undefined ? c.sample : "")),
              ))),
            ),
            React.createElement("div", { style: { ...small, marginTop: "6px" } }, t.probedAt + ": " + fmtTime(activeTbl.probedAt)),
          )
        : React.createElement("div", { style: { ...small, padding: "8px 0" } }, t.emptyProfile),
      activeSrc ? React.createElement("div", { style: { ...small, marginTop: "8px", color: "#3b82f6" } }, "⟳ " + t.refreshHint + "（sourceId=" + activeSrc.id + ", tableId=" + activeTbl.tableId + "）") : null,
    ) : null;

  // 添加数据源表单（写通道 = configForms；保存后宿主热重载，索引快照随之刷新）
  const input = (label, key, placeholder, extra) => React.createElement("label", { key, style: { display: "block", marginTop: "8px" } },
    React.createElement("div", { style: { ...small, marginBottom: "3px" } }, label),
    React.createElement("input", {
      className: "dv-input", value: draft[key] || "", placeholder: placeholder || "",
      onChange: (e) => setDraft({ ...draft, [key]: e.target.value }),
      ...(extra || {}),
    }));
  const formCard = showForm ? React.createElement("div", { className: "dv-card", style: { margin: "12px 0", cursor: "default", padding: "14px 16px" } },
    React.createElement("div", { style: { fontWeight: 700, marginBottom: "4px" } }, t.formTitle),
    input(t.formId, "id", "local-sales"),
    React.createElement("div", { style: { ...small, marginTop: "2px" } }, t.formIdHint),
    input(t.formName, "name", "销售本地文件"),
    React.createElement("label", { style: { display: "block", marginTop: "8px" } },
      React.createElement("div", { style: { ...small, marginBottom: "3px" } }, t.formKind),
      React.createElement("select", {
        className: "dv-input", value: draft.kind,
        onChange: (e) => setDraft({ ...draft, kind: e.target.value }),
      }, KIND_ENUM.filter((k) => k === "demo" || k === "local" || k === "sqlite").map((k) =>
        React.createElement("option", { key: k, value: k }, KIND_LABEL[k] || k)))),
    React.createElement("label", { style: { display: "block", marginTop: "8px" } },
      React.createElement("div", { style: { ...small, marginBottom: "3px" } }, t.formVisibility),
      React.createElement("select", {
        className: "dv-input", value: draft.visibility,
        onChange: (e) => setDraft({ ...draft, visibility: e.target.value }),
      },
        React.createElement("option", { value: "personal" }, t.visPersonal),
        React.createElement("option", { value: "shared" }, t.visShared))),
    draft.kind === "local" ? input(t.formPathLocal, "rootPath", "/path/to/folder-or-file.csv") : null,
    draft.kind === "sqlite" ? input(t.formPathSqlite, "dbPath", "/path/to/db.sqlite") : null,
    input(t.formOwner, "owner", "current-user"),
    input(t.formTags, "tags", "订单, 财务"),
    React.createElement("div", { style: { ...small, marginTop: "2px" } }, t.formTags),
    formErr ? React.createElement("div", { style: { marginTop: "8px", color: "#ef4444", fontSize: "12px" } }, formErr) : null,
    React.createElement("div", { style: { display: "flex", gap: "8px", marginTop: "12px" } },
      React.createElement("button", { className: "dv-btn dv-btn-primary", onClick: submitSource, disabled: saveState === "saving" },
        saveState === "saving" ? t.saving : t.submit),
      React.createElement("button", { className: "dv-btn", onClick: () => { setShowForm(false); setFormErr(""); } }, t.cancel),
      saveState === "saved" ? React.createElement("span", { style: { ...small, color: "#22c55e", alignSelf: "center" } }, t.saved) : null,
    ),
  ) : null;

  return React.createElement("div", { className: "dv-panel-root", style: { padding: "20px 24px", maxWidth: "960px", height: "100%", overflowY: "auto" } },
    React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "10px", marginBottom: "4px" } },
      React.createElement("h2", { style: { margin: 0, fontSize: "18px" } }, t.panel),
      React.createElement("span", { style: small }, t.panelSubtitle),
      React.createElement("button", {
        className: "dv-btn dv-btn-primary", style: { marginLeft: "auto" },
        onClick: () => { setShowForm(!showForm); setFormErr(""); }, disabled: !writer,
      }, t.addSourceBtn),
      saveState === "saved" ? React.createElement("span", { style: { ...small, color: "#22c55e" } }, t.saved) : null,
    ),
    formCard,
    failed
      ? React.createElement("div", { style: { ...card, borderStyle: "dashed", margin: "12px 0" } },
          React.createElement("div", null, t.noIndex),
          React.createElement("div", { style: small }, t.noIndexHint),
        )
      : sources.length === 0
        ? React.createElement("div", { style: { ...card, borderStyle: "dashed", margin: "12px 0" } },
            React.createElement("div", null, t.noSources),
            React.createElement("div", { style: small }, t.noSourcesHint),
          )
        : [
            React.createElement("div", { key: "layout", style: { display: "grid", gridTemplateColumns: "minmax(260px, 340px) 1fr", gap: "16px", marginTop: "8px" } },
              // 左列：源清单（个人/公共分组）
              React.createElement("div", null,
                sourceGroup(t.personalGroup, personal, "#3b82f6"),
                sourceGroup(t.sharedGroup, shared, "#22c55e"),
              ),
              // 右列：表清单 + 档案
              React.createElement("div", null,
                activeSrc
                  ? [
                      React.createElement("div", { key: "tables-label", style: groupLabel }, (activeSrc.name || activeSrc.id) + " · " + activeTables.length + " " + t.tablesCount),
                      activeTables.length > 0 ? activeTables.map(tableRow) : React.createElement("div", { key: "no-tbl", style: { ...card, borderStyle: "dashed" } }, t.emptyProfile),
                      profileView,
                    ]
                  : React.createElement("div", { key: "idle-hint", style: { ...small, padding: "12px 4px" } }, "←"),
              ),
            ),
            React.createElement("div", { key: "agent", style: { ...small, marginTop: "18px", padding: "8px 10px", border: "1px dashed rgba(127,127,127,0.3)", borderRadius: "8px" } }, t.agentHint),
          ],
  );
}

// ---- @ 引用浮层（composer input.overlay；session 级标准注入 useInput/inputActions）----
function detectAtToken(draft) {
  if (typeof draft !== "string") return null;
  const m = draft.match(/(^|\s)@([A-Za-z0-9_.-]*)$/u);
  if (!m) return null;
  return { word: m[2], start: draft.length - m[2].length - 1 };
}

function score(entry, word) {
  if (!word) return 1;
  const w = word.toLowerCase();
  const hay = (entry.displayName + " " + entry.tableId + " " + entry.sourceId + " " + (entry.tags || []).join(" ")).toLowerCase();
  if (entry.displayName && entry.displayName.toLowerCase().startsWith(w)) return 3;
  if (entry.tableId.toLowerCase().startsWith(w)) return 3;
  if (hay.includes(w)) return 2;
  return 0;
}

function buildCandidates(index, word) {
  const tables = (index && Array.isArray(index.tables)) ? index.tables : [];
  const sources = (index && Array.isArray(index.sources)) ? index.sources : [];
  const tableEntries = tables
    .map((x) => ({ ...x, insert: "@" + x.sourceId + "." + x.tableId + " ", kind: "table" }))
    .map((x) => ({ ...x, s: score(x, word) }))
    .filter((x) => x.s > 0);
  const matchedSourceIds = new Set(tableEntries.map((x) => x.sourceId));
  const sourceEntries = sources
    .filter((s) => !matchedSourceIds.has(s.id))
    .map((s) => ({ ...s, displayName: s.name, tableId: "", tags: [], insert: "@" + s.id + ".", kind: "source" }))
    .map((x) => ({ ...x, s: score(x, word) }))
    .filter((x) => x.s > 0);
  const all = tableEntries.concat(sourceEntries).sort((a, b) => b.s - a.s);
  const cap = 20;
  return { personal: all.filter((x) => x.visibility !== "shared").slice(0, cap), shared: all.filter((x) => x.visibility === "shared").slice(0, cap) };
}

function DataVoicePopup(props, ctx) {
  const t = ctx.locale.bind(NS);
  const [manualOpen, setManualOpen] = React.useState(false);
  const [copied, setCopied] = React.useState("");
  const [index, setIndex] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const useInput = props && typeof props.useInput === "function" ? props.useInput : null;
  const inputActions = props && props.inputActions;
  const draftVal = useInput ? useInput((s) => (s && typeof s.draft === "string" ? s.draft : "")) : "";
  const token = detectAtToken(draftVal);

  React.useEffect(() => {
    let alive = true;
    const load = () => loadIndex(ctx).then((idx) => { if (alive) { setIndex(idx); setFailed(idx === null); } });
    load();
    const timer = setInterval(load, POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [ctx]);

  // 自动模式：useInput 可用时跟随 @ 输入；手动模式：useInput 缺席时由常驻芯片触发
  const [autoOpen, setAutoOpen] = React.useState(false);
  React.useEffect(() => { if (useInput) setAutoOpen(token !== null); }, [draftVal, useInput]);
  const open = useInput ? autoOpen : manualOpen;
  React.useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") { setAutoOpen(false); setManualOpen(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) {
    if (useInput) return null; // 自动模式关合即无渲染
    // 降级触发芯片：composer 卡内常驻，点击展开候选面板
    return React.createElement("button", {
      className: "dv-btn",
      style: { marginLeft: "6px", flexShrink: 0 },
      onClick: () => { setManualOpen(true); },
      title: t.panelTitle,
    }, "＠ " + t.panel);
  }
  const word = token ? token.word : query.trim();
  const { personal, shared } = buildCandidates(index, word);

  const pick = (entry) => {
    if (token && inputActions && typeof inputActions.setDraft === "function") {
      try { inputActions.setDraft(draftVal.slice(0, token.start) + entry.insert); } catch { }
      setAutoOpen(false);
      return;
    }
    // 手动模式：无法可靠改写 draft → 复制到剪贴板 + 提示
    try { navigator.clipboard.writeText(entry.insert); setCopied(entry.insert); setTimeout(() => setCopied(""), 2000); } catch { }
  };

  const chip = (text) => React.createElement("span", { style: { fontSize: "11px", border: "1px solid currentColor", borderRadius: "8px", padding: "0 6px", opacity: 0.7 } }, text);
  const row = (entry, color) => React.createElement("div", {
    key: entry.kind + ":" + entry.sourceId + ":" + entry.tableId,
    className: "dv-card",
    style: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 10px", cursor: "pointer", borderRadius: "8px", fontSize: "13px" },
    onMouseDown: (e) => { e.preventDefault(); pick(entry); },
    title: t.insertHint,
  },
    React.createElement("span", { style: { width: "8px", height: "8px", borderRadius: "50%", background: color, flexShrink: 0 } }),
    React.createElement("span", { style: { fontWeight: 500 } }, entry.displayName || entry.tableId || entry.sourceId),
    React.createElement("span", { style: { opacity: 0.55, fontSize: "12px" } }, entry.kind === "table" ? "@" + entry.sourceId + "." + entry.tableId : "@" + entry.sourceId + ".…"),
    (entry.tags || []).slice(0, 3).map((tag) => React.createElement("span", { key: tag }, chip(tag))),
  );

  const rows = [];
  if (personal.length > 0) {
    rows.push(React.createElement("div", { key: "gp", style: { fontSize: "11px", opacity: 0.6, padding: "6px 10px 2px" } }, t.personalGroup));
    personal.forEach((x) => rows.push(row(x, "#3b82f6")));
  }
  if (shared.length > 0) {
    rows.push(React.createElement("div", { key: "gs", style: { fontSize: "11px", opacity: 0.6, padding: "6px 10px 2px" } }, t.sharedGroup));
    shared.forEach((x) => rows.push(row(x, "#22c55e")));
  }
  const body = rows.length > 0 ? rows : [React.createElement("div", { key: "none", style: { padding: "8px 10px", fontSize: "12px", opacity: 0.7 } }, failed || !index ? t.loadFail : t.noMatch)];

  return React.createElement("div", {
    style: {
      position: "fixed", bottom: "120px", left: "50%", transform: "translateX(-50%)",
      minWidth: "300px", maxWidth: "480px", maxHeight: "300px", overflowY: "auto",
      background: "var(--dsh-bg, #ffffff)", color: "inherit",
      border: "1px solid rgba(127,127,127,0.3)", borderRadius: "12px",
      boxShadow: "0 10px 30px rgba(0,0,0,0.16)", padding: "6px", zIndex: 1000,
    },
    onMouseDown: (e) => e.preventDefault(),
  },
    React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "4px 8px 2px" } },
      React.createElement("span", { style: { fontSize: "11px", opacity: 0.6, flex: 1 } }, t.panelTitle + " · " + t.insertHint),
      copied ? React.createElement("span", { style: { fontSize: "11px", color: "#22c55e" } }, copied + " ✓") : null,
    ),
    !useInput ? React.createElement("input", {
      className: "dv-input", style: { margin: "2px 8px 4px", width: "calc(100% - 16px)" },
      placeholder: t.panelTitle, value: query, onChange: (e) => setQuery(e.target.value),
    }) : null,
    body,
  );
}

function apply(ctx) {
  const t = ctx.locale.bind(NS);
  // locale.register 对重复 (ns, locale) 直接 throw（源码实证）：热重载重跑 apply 会重复注册，
  // 抛错会中断后续 effect（@ 浮层因此消失）且字典停留在首版（「3 undefined」根因）。
  // 解法：旧 disposer 挂 globalThis，重载时先注销再注册，字典始终与最新代码同步。
  ctx.effect(() => {
    const k = "__DATAVOICE_LOCALE_DISPOSER__";
    const g = globalThis;
    try { if (typeof g[k] === "function") g[k](); } catch { }
    const dispose = ctx.locale.register(NS, { zh, en });
    g[k] = dispose;
    return () => { try { if (g[k] === dispose) { dispose(); delete g[k]; } } catch { } };
  }, "data-voice: dictionaries");

  // 面板写通道（configForms）+ 组件样式（hover/按钮/输入框；主题继承 currentColor）
  const writer = createSourcesWriter(ctx);
  if (!writer) {
    try { ctx.logger && ctx.logger.warn && ctx.logger.warn("[data-voice] configForms 不可用——面板添加降级为只读"); } catch { }
  }
  ctx.effect(() => {
    const style = document.createElement("style");
    style.textContent = [
      ".dv-card{transition:background .15s ease,border-color .15s ease}",
      ".dv-card:hover{background:rgba(127,127,127,0.08)}",
      ".dv-input{width:100%;box-sizing:border-box;padding:6px 10px;border-radius:8px;border:1px solid rgba(127,127,127,0.35);background:transparent;color:inherit;font:inherit;font-size:13px}",
      ".dv-input:focus{outline:none;border-color:#3b82f6}",
      ".dv-btn{padding:5px 12px;border-radius:8px;border:1px solid rgba(127,127,127,0.35);background:transparent;color:inherit;font:inherit;font-size:13px;cursor:pointer}",
      ".dv-btn:hover{background:rgba(127,127,127,0.1)}",
      ".dv-btn-primary{border-color:#3b82f6;color:#3b82f6}",
      ".dv-btn-primary:hover{background:rgba(59,130,246,0.12)}",
      ".dv-btn-primary:disabled{opacity:0.5;cursor:default}",
      ".dv-btn-danger{border-color:rgba(239,68,68,0.5);color:#ef4444;padding:2px 8px;font-size:11px}",
      ".dv-btn-danger:hover{background:rgba(239,68,68,0.12)}",
    ].join("\n");
    document.head.appendChild(style);
    return () => style.remove();
  }, "data-voice: panel styles");

  // 左侧栏入口（sidebar.panellist：id + order + label → 图标组件）
  ctx.effect(() => ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
    name: "sidebar.panellist", id: PANEL_ID, order: 100, label: () => t("panel"), locale: NS,
  }, DataVoiceIcon)), "data-voice: sidebar entry");

  // 面板内容（main 槽 keyed = PANEL_ID；无 Session 绑定）
  ctx.effect(() => ctx.slots.inject("main", () => ctx.slots.register({
    name: "main", key: PANEL_ID, locale: NS,
  }, (props) => DataVoicePanel(ctx, writer))), "data-voice: main panel");

  // @ 浮层（composer input.overlay；session 级标准注入 useInput/inputActions）
  // 注意：slots.register 的 name 必须等于被注入的槽位名（父槽 children 表声明的名字），
  // 自造名会同步失败「slot … is not declared」（2026-12-26 真机实测）。
  ctx.effect(() => ctx.slots.inject("conversation.input.overlay", () => ctx.slots.register({
    name: "conversation.input.overlay", key: PACKAGE, locale: NS,
  }, (props) => DataVoicePopup(props, ctx))), "data-voice: @ popup");
}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
