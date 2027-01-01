// 新建会话快捷卡片面板 + 卡片/Skill 设置视图（拼接在 client.js 同一模块工厂作用域中执行）。
// 可依赖 client.js 顶层已定义的：React、P、createSourcesWriter、loadIndex，以及 starter-layout.mjs 内联的纯函数。

function dvscBtnStyle(variant, extra) {
  const base = { height: "28px", padding: "0 11px", borderRadius: "7px", fontSize: "12px", fontWeight: 500, cursor: "pointer", border: "1px solid transparent", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "4px", whiteSpace: "nowrap", transition: "all .14s" };
  const v = variant === "primary"
    ? { background: "#2563eb", color: "#fff", borderColor: "#2563eb" }
    : variant === "ghost"
      ? { background: "transparent", color: "#64748b", borderColor: "transparent" }
      : variant === "danger"
        ? { background: "#fff", color: "#dc2626", borderColor: "rgba(220,38,38,0.3)" }
        : { background: "var(--dsw-alias-bg-base, #fff)", color: "var(--dsw-alias-label-primary, #334155)", borderColor: "rgba(15,23,42,0.14)" };
  return Object.assign(base, v, extra || {});
}

function dvscInputStyle() {
  return { width: "100%", boxSizing: "border-box", padding: "7px 10px", borderRadius: "8px", border: "1px solid rgba(15,23,42,0.14)", background: "var(--dsw-alias-bg-base, #fff)", color: "var(--dsw-alias-label-primary, #0f172a)", fontSize: "13px", fontFamily: "inherit", outline: "none" };
}

async function dvscSendDirect(ctx, sessionId, text) {
  const sessionsSvc = ctx.get ? ctx.get("sessions") : null;
  const content = [{ type: "text", text }];
  if (sessionsSvc && typeof sessionsSvc.using === "function" && sessionId) {
    const pres = await sessionsSvc.using(sessionId, { source: "dataVoiceStarter", facets: { conversation: true } }, (reference) => reference.binding.session.prompt(content, "queue"));
    if (pres && pres.ok === false) throw new Error((pres.error && pres.error.message) || "发送失败");
    return sessionId;
  }
  if (!sessionsSvc || typeof sessionsSvc.create !== "function") throw new Error("当前宿主会话服务不可用，请改用「编辑」填入输入框");
  let targetWsId = "default";
  const wsSvc = ctx.get ? ctx.get("workspaces") : null;
  let wsItems = [];
  try { if (wsSvc && typeof wsSvc.list === "function") { const l = await wsSvc.list({}); wsItems = (l && l.value && l.value.items) || (Array.isArray(l) ? l : []); if (wsItems[0] && wsItems[0].workspaceId) targetWsId = wsItems[0].workspaceId; } } catch {}
  if (targetWsId === "default" && wsSvc && typeof wsSvc.initializeDefault === "function") {
    try { const d = await wsSvc.initializeDefault(); const dd = (d && (d.value || d)) || {}; targetWsId = dd.workspaceId || (dd.workspace && dd.workspace.workspaceId) || targetWsId; } catch {}
  }
  if (targetWsId === "default" && wsItems[0] && wsItems[0].workspaceId) targetWsId = wsItems[0].workspaceId;
  const sid = await sessionsSvc.create({ workspaceId: targetWsId });
  if (!sid) throw new Error("创建会话失败");
  const pres2 = await sessionsSvc.using(sid, { source: "dataVoiceStarter", facets: { conversation: true } }, (reference) => reference.binding.session.prompt(content, "queue"));
  if (pres2 && pres2.ok === false) throw new Error((pres2.error && pres2.error.message) || "发送失败");
  const uw = ctx.get ? ctx.get("uiWorkspace") : null;
  if (uw && typeof uw.openSession === "function") { try { uw.openSession(sid); } catch { try { if (sessionsSvc.refresh) await sessionsSvc.refresh(); } catch {} try { uw.openSession(sid); } catch {} } }
  return sid;
}

// ---------- 卡片编辑表单 ----------
function DataVoiceStarterCardEditor(props) {
  const h = React.createElement;
  const card = props.card;
  const [srcPick, setSrcPick] = React.useState("");
  const [tblPick, setTblPick] = React.useState("");
  const index = props.index;
  const sources = (index && Array.isArray(index.sources)) ? index.sources : [];
  const tables = (index && Array.isArray(index.tables)) ? index.tables : [];
  const srcTables = srcPick ? tables.filter((t) => t.sourceId === srcPick) : [];
  const addItem = (sid, tid, label) => {
    if (!sid) return;
    const key = sid + "::" + (tid || "");
    if ((card.items || []).some((it) => (it.sourceId + "::" + (it.tableId || "")) === key)) return;
    if ((card.items || []).length >= 20) return;
    props.onChange(Object.assign({}, card, { items: (card.items || []).concat([Object.assign({ sourceId: sid }, tid ? { tableId: tid } : {}, { label: label || tid || sid })]) }));
  };
  const srcNameOf = (sid) => { const s = sources.find((x) => x.id === sid); return s ? s.name : sid; };
  return h("div", { style: { border: "1px solid rgba(15,23,42,0.1)", borderRadius: "10px", padding: "12px", marginBottom: "10px", background: "#fff", display: "flex", flexDirection: "column", gap: "8px" } },
    h("div", { style: { display: "flex", alignItems: "center", gap: "8px" } },
      h("span", { style: { fontSize: "12px", color: "#64748b", flex: "none" } }, props.idxLabel),
      h("input", { value: card.title, placeholder: "卡片标题", onChange: (e) => props.onChange(Object.assign({}, card, { title: e.target.value })), style: Object.assign({}, dvscInputStyle(), { fontWeight: 600 }) }),
      h("button", { type: "button", disabled: props.first, onClick: props.onUp, style: dvscBtnStyle("outline", { opacity: props.first ? 0.4 : 1 }) }, "上移"),
      h("button", { type: "button", disabled: props.last, onClick: props.onDown, style: dvscBtnStyle("outline", { opacity: props.last ? 0.4 : 1 }) }, "下移"),
      h("button", { type: "button", onClick: props.onDelete, style: dvscBtnStyle("danger") }, "删除"),
    ),
    h("div", null,
      h("div", { style: { fontSize: "11.5px", color: "#64748b", marginBottom: "4px" } }, "绑定的数据源 / 数据表（自动生成引用标签）"),
      h("div", { style: { display: "flex", flexWrap: "wrap", gap: "5px", marginBottom: "6px" } },
        (card.items || []).length === 0 ? h("span", { style: { fontSize: "12px", color: "#94a3b8" } }, "暂未绑定（发送时仅发送提示词文本）") : null,
        (card.items || []).map((it, i) => h("span", { key: it.sourceId + "::" + (it.tableId || ""), style: { display: "inline-flex", alignItems: "center", gap: "4px", background: "#eff6ff", color: "#1d4ed8", borderRadius: "6px", padding: "2px 7px", fontSize: "12px" } },
          (it.tableId ? it.label : srcNameOf(it.sourceId)),
          h("button", { type: "button", onClick: () => props.onChange(Object.assign({}, card, { items: card.items.filter((_, k) => k !== i) })), style: { border: 0, background: "none", color: "#3b82f6", cursor: "pointer", padding: 0, fontSize: "13px" } }, "×"),
        )),
      ),
      h("div", { style: { display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" } },
        h("select", { value: srcPick, onChange: (e) => { setSrcPick(e.target.value); setTblPick(""); }, style: Object.assign({}, dvscInputStyle(), { width: "auto", minWidth: "160px" }) },
          h("option", { value: "" }, "选择数据源…"),
          sources.map((s) => h("option", { key: s.id, value: s.id }, s.name)),
        ),
        srcPick ? h("select", { value: tblPick, onChange: (e) => setTblPick(e.target.value), style: Object.assign({}, dvscInputStyle(), { width: "auto", minWidth: "160px" }) },
          h("option", { value: "" }, "整张数据源（不限单表）"),
          srcTables.map((t) => h("option", { key: t.tableId, value: t.tableId }, t.displayName || t.tableId)),
        ) : null,
        h("button", { type: "button", disabled: !srcPick, onClick: () => { const t = srcTables.find((x) => x.tableId === tblPick); addItem(srcPick, tblPick || undefined, t ? (t.displayName || t.tableId) : undefined); }, style: dvscBtnStyle("outline", { opacity: srcPick ? 1 : 0.5 }) }, "+ 添加引用"),
      ),
    ),
    h("div", null,
      h("div", { style: { fontSize: "11.5px", color: "#64748b", marginBottom: "4px" } }, "预制提示词（新建会话页点卡片主体填入输入框修改；点卡片右下角「运行」立即发送）"),
      h("textarea", { value: card.prompt, rows: 3, placeholder: "例如：请分析该表近 3 个月核心指标的环比变化与异常点…", onChange: (e) => props.onChange(Object.assign({}, card, { prompt: e.target.value })), style: Object.assign({}, dvscInputStyle(), { resize: "vertical", lineHeight: 1.55 }) }),
    ),
  );
}

// ---------- 快捷卡片设置视图 ----------
function DataVoiceStarterSettings(props) {
  const h = React.createElement;
  const normalized = props.initialCards && props.initialCards.length ? props.initialCards : DEFAULT_STARTER_CARDS;
  const [cards, setCards] = React.useState(() => JSON.parse(JSON.stringify(normalized)).slice(0, MAX_STARTER_CARDS));
  const [enabled, setEnabled] = React.useState(props.initialEnabled !== false);
  const [saving, setSaving] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  const enabledProp = props.index ? props.index.starterCardsEnabled : undefined;
  React.useEffect(() => { if (typeof enabledProp === "boolean") setEnabled(enabledProp); }, [enabledProp]);

  const save = async (nextCards, nextEnabled) => {
    setSaving(true); setMsg("");
    try {
      const w = props.writer || createSourcesWriter(props.ctx);
      const cleaned = (nextCards || cards).slice(0, MAX_STARTER_CARDS);
      const enVal = nextEnabled === undefined ? enabled : nextEnabled;
      if (w && w.saveStarterConfig) await w.saveStarterConfig(cleaned, enVal);
      setMsg("已保存");
      if (props.onSaved) props.onSaved();
    } catch (e) { setMsg("保存失败：" + (e && e.message ? e.message : String(e))); }
    finally { setSaving(false); }
  };

  return h("div", { style: { padding: props.inline ? "14px 18px" : "16px 20px", display: "flex", flexDirection: "column", gap: "10px" } },
    h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" } },
      h("div", { style: { fontSize: "14px", fontWeight: 600, color: "#0f172a" } }, "新建会话快捷卡片（最多 " + MAX_STARTER_CARDS + " 张）"),
      h("label", { style: { display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "13px", cursor: "pointer" } },
        h("input", { type: "checkbox", checked: enabled, onChange: (e) => { const v = e.target.checked; setEnabled(v); void save(cards, v); } }),
        "在新对话页显示卡片（关闭后完全隐藏，不显示任何卡片）",
      ),
    ),
    h("div", { style: { fontSize: "12px", color: "#64748b", lineHeight: 1.6 } }, "当前 " + cards.length + " / 12 张 · 自适应均衡分行：宽屏最多 3 行、每行最多 4 张（如 6 张排 2×3、8 张排 2×4、9 张排 3×3），窗口变窄自动降列。"),
    cards.map((c, i) => h(DataVoiceStarterCardEditor, {
      key: c.id || ("idx_" + i),
      card: c, index: props.index, idxLabel: "#" + (i + 1), first: i === 0, last: i === cards.length - 1,
      onChange: (nc) => setCards((prev) => prev.map((x, k) => (k === i ? nc : x))),
      onUp: () => { if (i === 0) return; const arr = cards.slice(); const t = arr[i - 1]; arr[i - 1] = arr[i]; arr[i] = t; setCards(arr); },
      onDown: () => { if (i >= cards.length - 1) return; const arr = cards.slice(); const t = arr[i + 1]; arr[i + 1] = arr[i]; arr[i] = t; setCards(arr); },
      onDelete: () => setCards((prev) => prev.filter((_, k) => k !== i)),
    })),
    h("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" } },
      h("button", { type: "button", disabled: cards.length >= MAX_STARTER_CARDS, onClick: () => setCards((prev) => prev.concat([{ id: "card_" + Date.now().toString(36), title: "新分析卡片", prompt: "", items: [] }])), style: dvscBtnStyle("outline", { opacity: cards.length >= MAX_STARTER_CARDS ? 0.5 : 1 }) }, cards.length >= MAX_STARTER_CARDS ? "+ 添加卡片（已达 12 张上限）" : "+ 添加卡片"),
      h("button", { type: "button", onClick: () => setCards(JSON.parse(JSON.stringify(DEFAULT_STARTER_CARDS))), style: dvscBtnStyle("outline") }, "恢复默认 6 张"),
      h("button", { type: "button", disabled: saving, onClick: () => void save(), style: dvscBtnStyle("primary", { opacity: saving ? 0.6 : 1 }) }, saving ? "保存中…" : "保存卡片配置"),
      msg ? h("span", { style: { fontSize: "12px", color: msg.indexOf("失败") >= 0 ? "#dc2626" : "#16a34a" } }, msg) : null,
    ),
  );
}

// ---------- AI 合并冲突预览弹窗 ----------
function DataVoiceMergePreviewModal(props) {
  const h = React.createElement;
  const [data, setData] = React.createElement ? React.useState(null) : [null, () => {}];
  const [err, setErr] = React.useState("");
  const [activeIdx, setActiveIdx] = React.useState(0);
  const [accepted, setAccepted] = React.useState({});
  const [busy, setBusy] = React.useState(false);
  const meta = props.meta;
  React.useEffect(() => {
    let dead = false;
    setData(null); setErr(""); setActiveIdx(0);
    (async () => {
      try {
        const u = new URL("plugins/data-voice/skill-merge-preview.json", document.baseURI || window.location.href);
        const r = await fetch(u.href, { credentials: "include", cache: "no-store" });
        if (!r.ok) throw new Error("读取预览文件失败 HTTP " + r.status);
        const j = await r.json();
        if (!j || !j.previewId || !Array.isArray(j.files)) throw new Error("预览内容格式无效，请重新生成预览");
        if (dead) return;
        const acc = {}; for (const f of j.files) acc[f.relPath] = true;
        setData(j); setAccepted(acc);
      } catch (e) { if (!dead) setErr(e && e.message ? e.message : String(e)); }
    })();
    return () => { dead = true; };
  }, [meta && meta.previewId]);

  const cur = data && data.files[activeIdx];
  const chosenCount = Object.keys(accepted || {}).filter((k) => accepted[k]).length;
  const applyMerge = async () => {
    if (busy) return;
    setBusy(true); setErr("");
    try {
      const w = props.writer || createSourcesWriter(props.ctx);
      const paths = Object.keys(accepted).filter((k) => accepted[k]);
      await w.skillAction({ action: "apply-ai-merge", previewId: data.previewId, acceptPaths: paths });
      props.onClose();
    } catch (e) { setErr("写入失败：" + (e && e.message ? e.message : String(e))); setBusy(false); }
  };

  return h("div", { style: { position: "fixed", inset: 0, zIndex: 10100, background: "rgba(15,23,42,0.42)", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }, onClick: props.onClose },
    h("div", { style: { width: "1080px", maxWidth: "96vw", height: "84vh", maxHeight: "88vh", background: "#fff", borderRadius: "14px", boxShadow: "0 24px 64px rgba(15,23,42,0.3)", display: "flex", flexDirection: "column", overflow: "hidden" }, onClick: (e) => e.stopPropagation() },
      h("div", { style: { padding: "14px 20px", borderBottom: "1px solid rgba(15,23,42,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between" } },
        h("div", { style: { fontSize: "15px", fontWeight: 600, color: "#0f172a" } }, "AI 合并冲突预览（尚未写入任何文件）" + (meta && meta.skillName ? " · " + meta.skillName : "")),
        h("button", { type: "button", onClick: props.onClose, style: dvscBtnStyle("ghost", { fontSize: "20px" }) }, "×"),
      ),
      h("div", { style: { flex: 1, overflowY: "auto", padding: "14px 20px", display: "flex", flexDirection: "column", gap: "12px" } },
        err ? h("div", { style: { color: "#dc2626", fontSize: "13px", padding: "8px 12px", background: "#fef2f2", borderRadius: "8px" } }, err) : null,
        !data && !err ? h("div", { style: { color: "#64748b", fontSize: "13px" } }, "正在读取 AI 合并预览…") : null,
        data ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: "8px" } }, data.files.map((f, i) => h("button", {
          key: f.relPath, type: "button", onClick: () => setActiveIdx(i),
          style: { padding: "6px 11px", borderRadius: "8px", border: "1px solid " + (activeIdx === i ? "#2563eb" : "rgba(15,23,42,0.12)"), background: activeIdx === i ? "#eff6ff" : "#fff", color: activeIdx === i ? "#1d4ed8" : "#334155", fontSize: "12px", cursor: "pointer" },
        }, f.relPath))) : null,
        cur ? h("div", { style: { display: "flex", flexDirection: "column", gap: "10px" } },
          h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" } },
            h("label", { style: { display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "13px", cursor: "pointer", fontWeight: 600 } },
              h("input", { type: "checkbox", checked: Boolean(accepted[cur.relPath]), onChange: (e) => setAccepted(Object.assign({}, accepted, { [cur.relPath]: e.target.checked })) }),
              "写入这个文件：", cur.relPath,
            ),
            h("div", { style: { fontSize: "12px", color: "#64748b", flex: 1, minWidth: "200px" } }, "AI 说明：", cur.rationale || "（无）"),
          ),
          h("div", { style: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "12px" } },
            h("div", { style: { display: "flex", flexDirection: "column", border: "1px solid rgba(15,23,42,0.1)", borderRadius: "10px", overflow: "hidden" } },
              h("div", { style: { padding: "7px 12px", background: "#f8fafc", fontSize: "12px", fontWeight: 600, color: "#475569", borderBottom: "1px solid rgba(15,23,42,0.08)" } }, "我的本地版本"),
              h("textarea", { readOnly: true, value: cur.localContent, style: { minHeight: "330px", border: 0, padding: "10px", fontFamily: "ui-monospace, monospace", fontSize: "12px", lineHeight: 1.5, background: "#fafafa", resize: "none", outline: "none" } }),
            ),
            h("div", { style: { display: "flex", flexDirection: "column", border: "1px solid rgba(37,99,235,0.25)", borderRadius: "10px", overflow: "hidden" } },
              h("div", { style: { padding: "7px 12px", background: "#eff6ff", fontSize: "12px", fontWeight: 600, color: "#1d4ed8", borderBottom: "1px solid rgba(37,99,235,0.15)" } }, "AI 融合建议版（官方 + 本地）"),
              h("textarea", { readOnly: true, value: cur.mergedContent, style: { minHeight: "330px", border: 0, padding: "10px", fontFamily: "ui-monospace, monospace", fontSize: "12px", lineHeight: 1.5, background: "#fff", resize: "none", outline: "none" } }),
            ),
          ),
        ) : null,
      ),
      h("div", { style: { padding: "12px 20px", borderTop: "1px solid rgba(15,23,42,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" } },
        h("span", { style: { fontSize: "12px", color: "#64748b" } }, "写入前自动备份原文件；若预览后本地文件又被修改会自动中止保护。"),
        h("div", { style: { display: "flex", gap: "8px" } },
          h("button", { type: "button", onClick: props.onClose, style: dvscBtnStyle("outline") }, "取消（不写入）"),
          h("button", { type: "button", disabled: busy || !data || chosenCount === 0, onClick: () => void applyMerge(), style: dvscBtnStyle("primary", { opacity: (busy || !data || chosenCount === 0) ? 0.55 : 1 }) }, busy ? "提交中…" : "确认写入勾选文件（" + chosenCount + "）"),
        ),
      ),
    ),
  );
}

// ---------- 分析 Skill 设置与冲突解决视图 ----------
function DataVoiceSkillSettings(props) {
  const h = React.createElement;
  const index = props.index || {};
  const [autoSync, setAutoSync] = React.useState(index.skillAutoSync !== false);
  const [busy, setBusy] = React.useState(false);
  const [previewMeta, setPreviewMeta] = React.useState(null);
  React.useEffect(() => { setAutoSync(index.skillAutoSync !== false); }, [index.skillAutoSync]);
  const metaProp = index.skillMergePreviewMeta;
  const noticeProp = index.skillNotice;
  React.useEffect(() => {
    if (metaProp && metaProp.previewId) setPreviewMeta(metaProp);
  }, [metaProp && metaProp.previewId]);
  // 在 Skill 设置页打开期间定时轻量刷新快照（ETag 304 缓存），确保异步 AI 合并完成后立即弹出预览框
  const hasRefresh = typeof props.onRefresh === "function";
  React.useEffect(() => {
    if (!hasRefresh) return;
    props.onRefresh([300]);
    const t = setInterval(() => { try { props.onRefresh([0]); } catch {} }, 3000);
    return () => clearInterval(t);
  }, [hasRefresh]);

  const runAction = async (payload) => {
    setBusy(true);
    try {
      const w = props.writer || createSourcesWriter(props.ctx);
      await w.skillAction(payload);
      if (props.onRefresh) props.onRefresh([300, 900, 2000, 4000, 8000, 14000, 22000, 32000, 45000, 60000]);
    }
    catch (e) { window.alert("操作发送失败：" + (e && e.message ? e.message : String(e))); }
    finally { setTimeout(() => setBusy(false), 1500); }
  };

  const st = index.skillStatus || {};
  const list = Array.isArray(st.skills) ? st.skills : [];
  const stateLabel = (s) => {
    if (s.unmanaged) return ["同名非托管目录（已保护）", "#b45309"];
    if (s.action === "conflict") return ["有 " + s.conflicts.length + " 处冲突待处理", "#dc2626"];
    if (!s.installed || s.action === "install") return ["待安装", "#2563eb"];
    if (s.action === "update") return ["有官方更新可同步", "#2563eb"];
    return ["已同步到本地", "#16a34a"];
  };
  const notice = index.skillNotice;

  return h("div", { style: { padding: props.inline ? "14px 18px" : "16px 20px", display: "flex", flexDirection: "column", gap: "12px" } },
    h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" } },
      h("div", { style: { fontSize: "14px", fontWeight: 600, color: "#0f172a" } }, "独立分析 Skill（落盘于用户级 skills 目录，可脱离插件独立使用）"),
      h("label", { style: { display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "13px", cursor: "pointer" } },
        h("input", { type: "checkbox", checked: autoSync, onChange: async (e) => { const v = e.target.checked; setAutoSync(v); try { const w = props.writer || createSourcesWriter(props.ctx); if (w.saveSkillAutoSync) await w.saveSkillAutoSync(v); } catch {} } }),
        "随插件自动同步更新（默认开启）",
      ),
    ),
    h("div", { style: { fontSize: "12px", color: "#64748b", lineHeight: 1.6 } },
      "目标目录：", h("code", { style: { background: "#f1f5f9", padding: "1px 5px", borderRadius: "4px" } }, st.targetSkillsDir || "~/.agents/skills"),
      "。遵循标准 Agent Skills 规范，DSH 自动发现并热重载，无需重启。",
    ),
    h("div", { style: { background: "#f8fafc", border: "1px solid rgba(15,23,42,0.08)", borderRadius: "10px", padding: "10px 12px", fontSize: "12px", color: "#334155", lineHeight: 1.7 } },
      h("div", { style: { fontWeight: 600, marginBottom: "3px" } }, "不装插件一键安装 / 一键更新（终端执行）："),
      h("code", { style: { display: "block", wordBreak: "break-all", color: "#0f172a" } }, "curl -fsSL https://raw.githubusercontent.com/oh-summy/dsh-nano-market/main/plugins/data-voice/scripts/datavoice-skills.mjs | node"),
      h("span", { style: { color: "#64748b" } }, "指定版本加 --version X.Y.Z ｜ 仅检查加 --check ｜ 卸载托管文件加 --uninstall（保留手改）"),
    ),
    h("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" } },
      h("button", { type: "button", disabled: busy, onClick: () => void runAction({ action: "sync" }), style: dvscBtnStyle("primary", { opacity: busy ? 0.6 : 1 }) }, "立即同步"),
      h("button", { type: "button", disabled: busy, onClick: () => { if (window.confirm("确认卸载由数说托管的 Skill 文件？你修改过或自建的文件会保留。")) void runAction({ action: "uninstall" }); }, style: dvscBtnStyle("outline") }, "卸载托管 Skill"),
      notice ? h("span", { style: { fontSize: "12px", color: notice.ok ? "#16a34a" : "#dc2626" } }, notice.message) : null,
    ),
    list.map((s) => {
      const pair = stateLabel(s);
      const hasConflict = s.action === "conflict" && s.conflicts && s.conflicts.length > 0;
      return h("div", { key: s.name, style: { border: "1px solid rgba(15,23,42,0.1)", borderRadius: "10px", padding: "12px 14px", display: "flex", flexDirection: "column", gap: "8px" } },
        h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" } },
          h("div", { style: { fontWeight: 600, fontSize: "13.5px", color: "#0f172a" } }, s.name),
          h("span", { style: { fontSize: "12px", fontWeight: 500, color: pair[1] } }, pair[0]),
        ),
        s.unmanaged ? h("div", { style: { fontSize: "12px", color: "#92400e", lineHeight: 1.6 } },
          "检测到目标目录已存在但不是数说托管，已默认保护未做任何修改。",
          h("div", { style: { marginTop: "6px" } }, h("button", { type: "button", disabled: busy, onClick: () => { if (window.confirm("接管前会自动完整备份现有目录到 skill-backups，确认接管？")) void runAction({ action: "sync", forceTakeover: true }); }, style: dvscBtnStyle("outline") }, "备份并接管为官方版本")),
        ) : null,
        hasConflict ? h("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } },
          h("div", { style: { fontSize: "12px", color: "#475569" } }, "冲突文件（您和官方都改过）：", s.conflicts.map((c) => c.relPath).join("、")),
          h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "8px" } },
            h("div", { style: { border: "1px solid rgba(37,99,235,0.3)", borderRadius: "8px", padding: "9px 10px", background: "#f8fbff", display: "flex", flexDirection: "column", gap: "6px" } },
              h("div", { style: { fontWeight: 600, fontSize: "12.5px", color: "#1d4ed8" } }, "AI 智能合并（需确认）"),
              h("div", { style: { fontSize: "11.5px", color: "#64748b", lineHeight: 1.5 } }, "融合官方更新与您的修改，预览确认后才写入"),
              h("button", { type: "button", disabled: busy, onClick: () => { setPreviewMeta(null); void runAction({ action: "preview-ai-merge", skillName: s.name }); }, style: dvscBtnStyle("primary") }, "生成 AI 合并预览"),
            ),
            h("div", { style: { border: "1px solid rgba(15,23,42,0.1)", borderRadius: "8px", padding: "9px 10px", display: "flex", flexDirection: "column", gap: "6px" } },
              h("div", { style: { fontWeight: 600, fontSize: "12.5px" } }, "仅更新官方版本"),
              h("div", { style: { fontSize: "11.5px", color: "#64748b", lineHeight: 1.5 } }, "放弃本地手改，覆盖为官方新版（自动备份）"),
              h("button", { type: "button", disabled: busy, onClick: () => { if (window.confirm("将放弃冲突文件的本地修改（自动备份），覆盖为官方版本。确认？")) void runAction({ action: "apply-policy", policy: "overwrite", skillNames: [s.name] }); }, style: dvscBtnStyle("outline") }, "覆盖为官方版本"),
            ),
            h("div", { style: { border: "1px solid rgba(15,23,42,0.1)", borderRadius: "8px", padding: "9px 10px", display: "flex", flexDirection: "column", gap: "6px" } },
              h("div", { style: { fontWeight: 600, fontSize: "12.5px" } }, "不更新，以本地为准"),
              h("div", { style: { fontSize: "11.5px", color: "#64748b", lineHeight: 1.5 } }, "保留本地内容，官方下次更新此文件前不再提醒"),
              h("button", { type: "button", disabled: busy, onClick: () => void runAction({ action: "apply-policy", policy: "pin-local", skillNames: [s.name] }), style: dvscBtnStyle("outline") }, "固定使用本地版本"),
            ),
          ),
        ) : null,
      );
    }),
    previewMeta ? h(DataVoiceMergePreviewModal, { ctx: props.ctx, writer: props.writer, meta: previewMeta, onClose: () => setPreviewMeta(null) }) : null,
  );
}

// ---------- 新建会话起始卡片面板（conversation.input.dock 插槽） ----------
function DataVoiceStarterPanel(props) {
  const h = React.createElement;
  const ctx = props.ctx;
  const [index, setIndex] = React.useState(null);
  const [enabledLocal, setEnabledLocal] = React.useState(null);
  const [busyId, setBusyId] = React.useState("");
  const [toast, setToast] = React.useState("");
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [width, setWidth] = React.useState(1200);
  const boxRef = React.useRef(null);

  const refresh = React.useCallback(async () => {
    try { if (typeof loadIndex === "function") { const j = await loadIndex(ctx); if (j) setIndex(j); } } catch {}
  }, [ctx]);
  React.useEffect(() => {
    let alive = true;
    refresh().then(() => { if (!alive) return; });
    const t = setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => { alive = false; clearInterval(t); window.removeEventListener("focus", onFocus); };
  }, [refresh]);
  React.useEffect(() => {
    const measure = () => { const w = boxRef.current && boxRef.current.clientWidth ? boxRef.current.clientWidth : (window.innerWidth || 1200); setWidth(Math.max(280, w)); };
    measure();
    window.addEventListener("resize", measure);
    let ro = null;
    try { if (typeof ResizeObserver === "function") { ro = new ResizeObserver(measure); if (boxRef.current) ro.observe(boxRef.current); } } catch {}
    return () => { window.removeEventListener("resize", measure); try { if (ro) ro.disconnect(); } catch {} };
  }, [settingsOpen]);

  // 只在空白的新建会话页显示：已进入对话（session.blank === false）一律不显示任何卡片
  const hasUseSession = typeof props.useSession === "function";
  const blankFromHook = hasUseSession ? props.useSession((s) => Boolean(s && s.blank)) : undefined;
  const blankFromProp = props.session && typeof props.session.blank === "boolean" ? Boolean(props.session.blank) : undefined;
  const isBlankSession = blankFromHook !== undefined ? blankFromHook : (blankFromProp !== undefined ? blankFromProp : true);

  const enabled = enabledLocal !== null ? enabledLocal : (index && typeof index.starterCardsEnabled === "boolean" ? index.starterCardsEnabled : true);
  const cardsRaw = index ? index.starterCards : "";
  const cards = React.useMemo(() => {
    const norm = normalizeStarterCards(cardsRaw);
    return (norm === null ? DEFAULT_STARTER_CARDS : norm).slice(0, MAX_STARTER_CARDS);
  }, [cardsRaw]);

  // 用户铁律：非空白会话或关闭卡片后，完全不渲染任何卡片（连容器节点都不渲染）
  if (!isBlankSession) return null;
  if (!enabled) return null;
  if (cards.length === 0 && !settingsOpen) return null;

  const validSourceIds = index && Array.isArray(index.sources) ? index.sources.map((s) => String(s.id)) : undefined;
  const getWriter = () => props.writer || createSourcesWriter(ctx);

  const hideAll = async () => {
    try {
      const w = getWriter();
      if (!w || typeof w.saveStarterCardsEnabled !== "function") throw new Error("配置写入通道不可用");
      await w.saveStarterCardsEnabled(false);
      setEnabledLocal(false);
    } catch (e) {
      setToast("关闭保存失败：" + (e && e.message ? e.message : String(e)));
      setTimeout(() => setToast(""), 4000);
    }
  };

  const getSourceNames = () => {
    const map = {};
    if (index && Array.isArray(index.sources)) for (const s of index.sources) if (s && s.id) map[String(s.id)] = String(s.name || s.id);
    return map;
  };

  const doEdit = (card) => {
    const draftInput = buildCardDraftInput(card, { validSourceIds, sourceNames: getSourceNames() });
    if (props.inputActions && typeof props.inputActions.setDraft === "function") {
      // 传入结构化草稿：上面是原生 @ 胶囊（ReferenceChipNode），换行后是可直接修改的提示词文本，绝不出现裸 XML
      props.inputActions.setDraft(draftInput);
    }
    try {
      setTimeout(() => {
        const els = document.querySelectorAll('[contenteditable="true"], textarea');
        for (const el of els) { if (el.offsetParent !== null && typeof el.focus === "function") { el.focus(); break; } }
      }, 60);
    } catch {}
    setToast("已填入输入框，可直接修改后发送");
    setTimeout(() => setToast(""), 2400);
  };

  const doDirect = async (card) => {
    if (busyId) return;
    setBusyId(card.id);
    try {
      const draftInput = buildCardDraftInput(card, { validSourceIds, sourceNames: getSourceNames() });
      if (props.inputActions && typeof props.inputActions.setDraft === "function" && typeof props.inputActions.submit === "function") {
        // 原生 @ 胶囊 + 提示词填入后走官方 submit 发送（与手动敲 @ 选源再回车 100% 一致，发送后 session.blank 变 false 卡片自动隐藏）
        props.inputActions.setDraft(draftInput);
        setToast("已开始查询");
        setTimeout(() => { try { props.inputActions.submit(); } catch {} }, 80);
        setBusyId("");
        return;
      }
      const text = buildCardPromptText(card, validSourceIds);
      await dvscSendDirect(ctx, props.sessionId, text);
      setToast("已开始查询");
    } catch (e) {
      setToast("发送失败：" + (e && e.message ? e.message : String(e)) + "（可点「编辑」填入输入框）");
    } finally { setBusyId(""); setTimeout(() => setToast(""), 3500); }
  };

  const maxPerRow = resolveMaxPerRow(width);
  const rows = sliceCardsIntoRows(cards, maxPerRow);
  // 统一整组列数（6 张为 3 列、8/12 张为 4 列），行左对齐，杜绝按 maxPerRow 限宽又居中导致 75% 缩中间错位
  const colsInGrid = rows.reduce((m, r) => Math.max(m, r.length), 1);
  const gap = 10;
  const unitMaxWidthCss = "calc(" + (100 / colsInGrid).toFixed(4) + "% - " + ((gap * (colsInGrid - 1)) / colsInGrid).toFixed(2) + "px)";
  // 原生线性图标：标准多齿齿轮（一眼可辨是设置）、关闭叉、运行斜箭头
  const svgStrokeProps = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } };
  const gearIcon = h("svg", Object.assign({ width: 15, height: 15, viewBox: "0 0 24 24" }, svgStrokeProps),
    h("path", { d: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" }),
    h("circle", { cx: "12", cy: "12", r: "3" })
  );
  const closeIcon = h("svg", Object.assign({ width: 14, height: 14, viewBox: "0 0 24 24" }, svgStrokeProps),
    h("path", { d: "M18 6 6 18M6 6l12 12" })
  );
  const runArrowIcon = h("svg", { width: 11, height: 11, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
    h("path", { d: "M7 17 17 7M8 7h9v9" })
  );

  const hudCss = [
    ".dvsc-panel{position:relative;width:100%;align-self:stretch;box-sizing:border-box}",
    ".dvsc-card{box-sizing:border-box;cursor:pointer;user-select:none;",
      "background:var(--dsw-alias-card-fill,#fafafa);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,0.10));",
      "border-radius:10px;transition:background-color .14s ease,border-color .14s ease}",
    ".dvsc-card:hover{background:var(--dsw-alias-card-fill-hover,#f3f4f6)}",
    ".dvsc-card:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:2px}",
    ".dvsc-card .dvsc-run{height:28px;min-width:58px;padding:0 9px;border-radius:7px;font-size:12px;font-weight:500;line-height:1;",
      "border:0;background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,0.06));color:var(--dsw-alias-label-primary,#0f172a);",
      "cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:3px;white-space:nowrap;flex:none;",
      "font-family:inherit;transition:background-color .14s ease,opacity .14s ease}",
    ".dvsc-card:hover .dvsc-run{background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,0.07))}",
    ".dvsc-card .dvsc-run:hover{background:var(--dsw-alias-interactive-bg-active,rgba(38,49,72,0.12))}",
    ".dvsc-card .dvsc-run:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:1px}",
    ".dvsc-card .dvsc-run:disabled{opacity:.5;cursor:default}",
    ".dvsc-icon-btn{width:26px;height:26px;border-radius:6px;border:0;background:transparent;cursor:pointer;padding:0;",
      "color:var(--dsw-alias-label-tertiary,#94a3b8);display:inline-flex;align-items:center;justify-content:center;font-family:inherit;",
      "transition:background-color .14s ease,color .14s ease}",
    ".dvsc-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,0.06));color:var(--dsw-alias-label-primary,#0f172a)}",
    ".dvsc-icon-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:1px}",
  ].join("\n");

  const sourceNamesMap = getSourceNames();
  const cardSourceText = (card) => {
    const parts = [];
    for (const it of (card.items || [])) {
      if (!it || !it.sourceId) continue;
      if (it.tableId) parts.push(String(it.label || it.tableId));
      else {
        const rawName = String(sourceNamesMap[it.sourceId] || it.label || it.sourceId);
        const cleanName = rawName.replace(/（模拟数据）|\(模拟数据\)/g, "").replace(/^示例\s*[·・]\s*/, "").trim();
        parts.push(cleanName || rawName);
      }
    }
    return parts.join(" · ");
  };

  return h("div", { ref: boxRef, "data-dv-starter-cards": "1", className: "dvsc-panel", style: { width: "100%", alignSelf: "stretch", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: "10px", marginBottom: "12px", fontFamily: "inherit" } },
    h("style", null, hudCss),
    h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", minHeight: "26px" } },
      h("div", { style: { display: "flex", alignItems: "center", gap: "10px", minWidth: 0, flexWrap: "wrap" } },
        h("span", { style: { fontSize: "12px", fontWeight: 600, color: "var(--dsw-alias-label-secondary, #64748b)" } }, "快捷分析"),
        toast
          ? h("span", { style: { fontSize: "12px", color: "var(--dsw-alias-label-secondary, #64748b)" } }, toast)
          : h("span", { style: { fontSize: "12px", color: "var(--dsw-alias-label-tertiary, #94a3b8)" } }, "点卡片填入修改 · 点运行直接查")
      ),
      h("div", { style: { display: "flex", alignItems: "center", gap: "2px", flex: "none" } },
        h("button", { type: "button", "data-dv-action": "config", onClick: () => setSettingsOpen(true), title: "配置快捷卡片", "aria-label": "配置快捷卡片", className: "dvsc-icon-btn" }, gearIcon),
        h("button", { type: "button", "data-dv-action": "hide", onClick: hideAll, title: "关闭卡片（可在数据源设置中重新开启）", "aria-label": "关闭卡片", className: "dvsc-icon-btn" }, closeIcon)
      )
    ),
    rows.map((row, rIdx) => h("div", { key: "row_" + rIdx, "data-dv-row-size": String(row.length), style: { display: "flex", justifyContent: "flex-start", alignItems: "stretch", gap: gap + "px", width: "100%" } },
      row.map((card) => {
        const srcText = cardSourceText(card);
        const summary = formatCardSummary(card);
        return h("div", {
          key: card.id, "data-dv-card-id": card.id, "data-dv-action": "fill", className: "dvsc-card",
          role: "button", tabIndex: 0, "aria-label": card.title + "，点击填入输入框修改",
          title: "点击填入输入框修改" + (card.prompt ? "\n\n" + card.prompt : ""),
          onClick: () => doEdit(card),
          onKeyDown: (e) => {
            if (!e || e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") { if (e.preventDefault) e.preventDefault(); doEdit(card); }
          },
          style: { flex: "1 1 0", minWidth: 0, maxWidth: unitMaxWidthCss, padding: "12px 14px", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: "6px", minHeight: "102px", color: "var(--dsw-alias-label-primary, #0f172a)" },
        },
          h("div", { style: { fontSize: "13px", fontWeight: 600, lineHeight: "19px", color: "var(--dsw-alias-label-primary, #0f172a)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, card.title),
          h("div", { style: { fontSize: "12px", lineHeight: "17px", minHeight: "17px", color: "var(--dsw-alias-label-secondary, #64748b)", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", wordBreak: "break-word" } }, summary),
          h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", minHeight: "28px", marginTop: "2px" } },
            h("span", { title: srcText || card.title, style: { flex: "1 1 auto", minWidth: 0, fontSize: "12px", lineHeight: "16px", color: "var(--dsw-alias-label-tertiary, #94a3b8)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, srcText || "快捷分析"),
            h("button", {
              type: "button", "data-dv-action": "direct", disabled: Boolean(busyId), className: "dvsc-run",
              "aria-label": "直接运行：" + card.title, title: "不修改，直接发送查询",
              onClick: (e) => { if (e && typeof e.stopPropagation === "function") e.stopPropagation(); void doDirect(card); },
              onKeyDown: (e) => { if (e && typeof e.stopPropagation === "function") e.stopPropagation(); },
            }, busyId === card.id ? "运行中…" : h(React.Fragment, null, "运行", runArrowIcon))
          )
        );
      })
    )),
    settingsOpen ? h("div", { style: { position: "fixed", inset: 0, zIndex: 10080, background: "rgba(15,23,42,0.38)", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }, onClick: () => { setSettingsOpen(false); void refresh(); } },
      h("div", { style: { width: "880px", maxWidth: "95vw", maxHeight: "86vh", overflowY: "auto", background: "var(--dsw-alias-bg-base, #fff)", color: "var(--dsw-alias-label-primary, #0f172a)", border: "1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.08))", borderRadius: "14px", boxShadow: "0 24px 64px rgba(15,23,42,0.28)" }, onClick: (e) => e.stopPropagation() },
        h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 20px 0" } },
          h("span", { style: { fontSize: "15px", fontWeight: 600 } }, "快捷卡片设置"),
          h("button", { type: "button", onClick: () => { setSettingsOpen(false); void refresh(); }, style: dvscBtnStyle("ghost", { fontSize: "20px" }) }, "×"),
        ),
        h(DataVoiceStarterSettings, { ctx, writer: props.writer, index, initialCards: cards, initialEnabled: enabled, inline: false, onSaved: () => { void refresh(); } }),
      ),
    ) : null,
  );
}
