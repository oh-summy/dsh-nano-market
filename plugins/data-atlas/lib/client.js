window.__ModuleLoader__.load({
	id: "@oh-summy/data-atlas",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const React = require("react");
		// data-atlas client v1：@ 数据源引用浮层（Plan 1 Task 7，L1 全功能）。
// 通道实测结论（DESIGN.md「client 通道实测」节同步）：
//   - ctx.remote 为官方固定命名空间挂载（dsh-api-remotes/src/client/index.ts），无插件自定义通道；
//   - workspaceFiles.read 支持按宿主绝对路径读文本文件 → host 把索引快照写
//     <workspace cwd>/.data-atlas/index.json，client 轮询读取（10s）+ 打开时刷新；
//   - composer 输入：session 级 slot 收到标准 props（useInput / inputActions，见
//     dsh-client-ui-conversation slots.ts 的 SessionStandardProps），draft 读尾随 @token，
//     inputActions.setDraft 完成替换插入。
const inject = ["slots", "locale", "remote", "workspaces"];

const NS = "data-atlas.panel";
const PACKAGE = "@oh-summy/data-atlas";
const POLL_MS = 10000;

const zh = {
  panelTitle: "data-atlas 数据源",
  personalGroup: "个人数据源",
  sharedGroup: "公共数据源",
  noSources: "还没有数据源——在对话里说「帮我登记一个本地数据源」，agent 会调用 atlas_add_source 完成登记。",
  noMatch: "没有匹配的表——继续输入或让 agent 执行 atlas_list_tables 浏览全部表。",
  loadFail: "索引快照读取失败（首次使用请先让 agent 登记数据源）。",
  insertHint: "点击插入 @源.表 引用",
};

const en = {
  panelTitle: "data-atlas sources",
  personalGroup: "Personal sources",
  sharedGroup: "Shared sources",
  noSources: "No sources yet — ask the agent to register one (atlas_add_source).",
  noMatch: "No matching table — keep typing or ask the agent to run atlas_list_tables.",
  loadFail: "Index snapshot unavailable (register a source first).",
  insertHint: "Click to insert a @source.table reference",
};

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
  if (entry.displayName.toLowerCase().startsWith(w) || entry.tableId.toLowerCase().startsWith(w)) return 3;
  if (hay.includes(w)) return 2;
  return 0;
}

// 候选构建 + 过滤排序（纯函数，便于将来抽测试）
function buildCandidates(index, word) {
  const tables = (index && Array.isArray(index.tables)) ? index.tables : [];
  const sources = (index && Array.isArray(index.sources)) ? index.sources : [];
  const tableEntries = tables
    .map((t) => ({ ...t, insert: "@" + t.sourceId + "." + t.tableId + " ", kind: "table" }))
    .map((t) => ({ ...t, s: score(t, word) }))
    .filter((t) => t.s > 0);
  const matchedSourceIds = new Set(tableEntries.map((t) => t.sourceId));
  // 已有匹配表的源不再重复给「源级」候选；输入只命中源名时给「@源.」引导候选
  const sourceEntries = sources
    .filter((s) => !matchedSourceIds.has(s.id))
    .map((s) => ({ ...s, displayName: s.name, tableId: "", tags: [], insert: "@" + s.id + ".", kind: "source" }))
    .map((t) => ({ ...t, s: score(t, word) }))
    .filter((t) => t.s > 0);
  const all = tableEntries.concat(sourceEntries).sort((a, b) => b.s - a.s);
  const cap = 20;
  return { personal: all.filter((t) => t.visibility === "personal").slice(0, cap), shared: all.filter((t) => t.visibility === "shared").slice(0, cap), total: all.length };
}

function apply(ctx) {
  const t = ctx.locale.bind(NS);
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), "data-atlas: dictionaries");

  async function loadIndex() {
    try {
      if (typeof ctx.remote?.workspaceFiles?.read !== "function") return null;
      let root = "";
      try {
        const ws = ctx.workspaces && typeof ctx.workspaces.current === "function" ? await ctx.workspaces.current() : null;
        root = ws && ws.root ? String(ws.root) : (ws && ws.path ? String(ws.path) : "");
      } catch { root = ""; }
      if (root) {
        try {
          const page = await ctx.remote.workspaceFiles.read({ absolutePath: root + "/.data-atlas/index.json" });
          if (page && page.text) return JSON.parse(page.text);
        } catch { /* fallthrough */ }
      }
    } catch { /* best effort */ }
    return null;
  }

  function AtlasPopup(props) {
    const [open, setOpen] = React.useState(false);
    const [index, setIndex] = React.useState(null);
    const draft = props && typeof props.useInput === "function" ? props.useInput((s) => (s && typeof s.draft === "string" ? s.draft : "")) : "";
    const inputActions = props ? props.inputActions : undefined;

    React.useEffect(() => {
      let alive = true;
      loadIndex().then((idx) => { if (alive) setIndex(idx); });
      const timer = setInterval(() => { loadIndex().then((idx) => { if (alive && idx) setIndex(idx); }); }, POLL_MS);
      return () => { alive = false; clearInterval(timer); };
    }, []);

    React.useEffect(() => {
      setOpen(detectAtToken(draft) !== null);
    }, [draft]);

    React.useEffect(() => {
      if (!open) return undefined;
      const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, [open]);

    if (!open) return null;
    const token = detectAtToken(draft);
    if (!token) return null;
    const { personal, shared } = buildCandidates(index, token.word);

    const pick = (entry) => {
      try {
        if (inputActions && typeof inputActions.setDraft === "function" && typeof draft === "string") {
          inputActions.setDraft(draft.slice(0, token.start) + entry.insert);
        }
      } catch { /* setDraft 拒绝（提交锁定等）：保持浮层原状 */ }
      setOpen(false);
    };

    const dot = (color) => ({ width: "8px", height: "8px", borderRadius: "50%", background: color, flexShrink: 0 });
    const groupLabel = { fontSize: "11px", opacity: 0.6, padding: "6px 10px 2px" };
    const rows = [];
    const pushGroup = (label, list, color) => {
      if (list.length === 0) return;
      rows.push(React.createElement("div", { key: label, style: groupLabel }, label));
      for (const entry of list) {
        rows.push(React.createElement("div", {
          key: entry.kind + ":" + entry.sourceId + ":" + entry.tableId,
          style: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 10px", cursor: "pointer", borderRadius: "6px", fontSize: "13px" },
          onMouseDown: (e) => { e.preventDefault(); pick(entry); },
          title: t.insertHint,
        },
          React.createElement("span", { style: dot(color) }),
          React.createElement("span", { style: { fontWeight: 500 } }, entry.displayName || entry.tableId),
          React.createElement("span", { style: { opacity: 0.55, fontSize: "12px" } }, entry.kind === "table" ? "@" + entry.sourceId + "." + entry.tableId : "@" + entry.sourceId + ".…"),
          (entry.tags || []).slice(0, 3).map((tag) => React.createElement("span", { key: tag, style: { fontSize: "11px", border: "1px solid currentColor", borderRadius: "8px", padding: "0 6px", opacity: 0.7 } }, tag)),
        ));
      }
    };
    pushGroup(t.personalGroup, personal, "#3b82f6");
    pushGroup(t.sharedGroup, shared, "#22c55e");

    const body = rows.length > 0
      ? rows
      : [React.createElement("div", { key: "none", style: { padding: "8px 10px", fontSize: "12px", opacity: 0.7 } }, index ? t.noMatch : t.loadFail)];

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

  ctx.effect(() => ctx.slots.inject(
    "conversation.input.overlay",
    () => ctx.slots.register({ name: "data-atlas.atlas-popup", key: PACKAGE, locale: NS }, AtlasPopup),
  ), "data-atlas: @ popup");
}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
