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
const inject = ["slots", "locale", "remote"];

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
const KIND_LABEL = { demo: "示例", local: "本地", sqlite: "SQLite" };

function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

function DataVoicePanel(ctx) {
  const t = ctx.locale.bind(NS);
  const [index, setIndex] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const [src, setSrc] = React.useState(null);     // 选中源 id
  const [tbl, setTbl] = React.useState(null);    // 选中表 tableId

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
      key: s.id, style: activeSrc && activeSrc.id === s.id ? cardActive : card,
      onClick: () => { setSrc(activeSrc && activeSrc.id === s.id ? null : s.id); setTbl(null); },
    },
      React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px" } },
        React.createElement("span", { style: dot(dotColor) }),
        React.createElement("span", { style: { fontWeight: 600 } }, s.name || s.id),
        React.createElement("span", { style: small }, KIND_LABEL[s.kind] || s.kind),
      ),
      s.params && Object.keys(s.params).length > 0 ? React.createElement("div", { style: { ...small, marginTop: "4px", wordBreak: "break-all" } },
        Object.entries(s.params).map(([k, v]) => k + "=" + v).join("  ")) : null,
      React.createElement("div", { style: { ...small, marginTop: "4px" } }, count + " " + t.tablesCount),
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

  return React.createElement("div", { style: { padding: "20px 24px", maxWidth: "960px", height: "100%", overflowY: "auto" } },
    React.createElement("div", { style: { display: "flex", alignItems: "baseline", gap: "10px", marginBottom: "4px" } },
      React.createElement("h2", { style: { margin: 0, fontSize: "18px" } }, t.panel),
      React.createElement("span", { style: small }, t.panelSubtitle),
    ),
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
  const [open, setOpen] = React.useState(false);
  const [index, setIndex] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const useInput = props && typeof props.useInput === "function" ? props.useInput : null;
  const inputActions = props && props.inputActions;
  const draftVal = useInput ? useInput((s) => (s && typeof s.draft === "string" ? s.draft : "")) : "";

  React.useEffect(() => {
    let alive = true;
    const load = () => loadIndex(ctx).then((idx) => { if (alive) { setIndex(idx); setFailed(idx === null); } });
    load();
    const timer = setInterval(load, POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [ctx]);

  React.useEffect(() => { setOpen(detectAtToken(draftVal) !== null); }, [draftVal]);
  React.useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;
  const token = detectAtToken(draftVal);
  if (!token) return null;
  const { personal, shared } = buildCandidates(index, token.word);

  const pick = (entry) => {
    try {
      if (inputActions && typeof inputActions.setDraft === "function") {
        inputActions.setDraft(draftVal.slice(0, token.start) + entry.insert);
      }
    } catch { /* 提交锁定等场景：保持原状 */ }
    setOpen(false);
  };

  const row = (entry, color) => React.createElement("div", {
    key: entry.kind + ":" + entry.sourceId + ":" + entry.tableId,
    style: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 10px", cursor: "pointer", borderRadius: "6px", fontSize: "13px" },
    onMouseDown: (e) => { e.preventDefault(); pick(entry); },
    title: t.insertHint,
  },
    React.createElement("span", { style: { width: "8px", height: "8px", borderRadius: "50%", background: color, flexShrink: 0 } }),
    React.createElement("span", { style: { fontWeight: 500 } }, entry.displayName || entry.tableId || entry.sourceId),
    React.createElement("span", { style: { opacity: 0.55, fontSize: "12px" } }, entry.kind === "table" ? "@" + entry.sourceId + "." + entry.tableId : "@" + entry.sourceId + ".…"),
    (entry.tags || []).slice(0, 3).map((tag) => React.createElement("span", { key: tag, style: { fontSize: "11px", border: "1px solid currentColor", borderRadius: "8px", padding: "0 6px", opacity: 0.7 } }, tag)),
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
      position: "fixed", bottom: "140px", left: "50%", transform: "translateX(-50%)",
      minWidth: "320px", maxWidth: "520px", maxHeight: "280px", overflowY: "auto",
      background: "var(--dsh-bg, #ffffff)", color: "inherit",
      border: "1px solid rgba(127,127,127,0.35)", borderRadius: "10px",
      boxShadow: "0 8px 24px rgba(0,0,0,0.18)", padding: "6px", zIndex: 1000,
    },
    onMouseDown: (e) => e.preventDefault(),
  },
    React.createElement("div", { style: { fontSize: "11px", opacity: 0.6, padding: "4px 10px 0" } }, t.panelTitle + " · " + PACKAGE),
    body,
  );
}

function apply(ctx) {
  const t = ctx.locale.bind(NS);
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), "data-voice: dictionaries");

  // 左侧栏入口（sidebar.panellist：id + order + label → 图标组件）
  ctx.effect(() => ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
    name: "sidebar.panellist", id: PANEL_ID, order: 100, label: () => t("panel"), locale: NS,
  }, DataVoiceIcon)), "data-voice: sidebar entry");

  // 面板内容（main 槽 keyed = PANEL_ID；无 Session 绑定）
  ctx.effect(() => ctx.slots.inject("main", () => ctx.slots.register({
    name: "main", key: PANEL_ID, locale: NS,
  }, (props) => DataVoicePanel(ctx))), "data-voice: main panel");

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
