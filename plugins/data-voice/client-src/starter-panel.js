// 新建会话快捷卡片面板 + 卡片/Skill 设置视图（拼接在 client.js 同一模块工厂作用域中执行）。
// 可依赖 client.js 顶层已定义的：React、P、createSourcesWriter、loadIndex，以及 starter-layout.mjs 内联的纯函数。

function dvscBtnStyle(variant, extra) {
  const base = { height: "28px", padding: "0 11px", borderRadius: UI_TOKENS.radius.sm, fontSize: "12px", fontWeight: 500, cursor: "pointer", border: UI_TOKENS.borderWidth + " solid transparent", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "4px", whiteSpace: "nowrap", transition: "background-color .14s ease,border-color .14s ease,color .14s ease" };
  const v = variant === "primary"
    ? { background: "#2563eb", color: "#fff", borderColor: "#2563eb" }
    : variant === "ghost"
      ? { background: "transparent", color: "#64748b", borderColor: "transparent" }
      : { background: "var(--dsw-alias-bg-base, #fff)", color: "var(--dsw-alias-label-primary, #334155)", borderColor: UI_TOKENS.color.borderBase };
  return Object.assign(base, v, extra || {});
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

// ---------- 卡片编辑表单（可折叠卡片：折叠头一行目录 + 展开态严格两列标签表单网格） ----------
function dvscMiniSvg(entry, size, color, strokeWidth) {
  const h = React.createElement;
  return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: color, strokeWidth: strokeWidth || 1.85, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
    (entry.d || []).map((d, i) => h("path", { key: i, d }))
  );
}

const DvSharedIconColorPanel = createIconColorPicker(React).IconColorPanel;
const DvConfirmDeleteButton = createConfirmDeleteButton(React).ConfirmDeleteButton;
function DataVoiceStarterCardEditor(props) {
  const h = React.createElement;
  const card = props.card;
  const expanded = props.expanded !== undefined ? Boolean(props.expanded) : true;
  const toggleExpand = () => { if (typeof props.onToggleExpand === "function") props.onToggleExpand(); };
  const stop = (fn) => (e) => { if (e && typeof e.stopPropagation === "function") e.stopPropagation(); if (fn) fn(); };
  const [srcPick, setSrcPick] = React.useState("");
  const [tblPick, setTblPick] = React.useState("");
  const [srcQuery, setSrcQuery] = React.useState("");
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [styleOpen, setStyleOpen] = React.useState(false);
  const logoBtnRef = React.useRef(null);
  const stylePanelRef = React.useRef(null);
  const srcTriggerRef = React.useRef(null);
  const srcPanelRef = React.useRef(null);
  React.useEffect(() => {
    if (!styleOpen || typeof document === "undefined") return undefined;
    return bindPopoverOutsideDismiss(document, (target) => Boolean((logoBtnRef.current && logoBtnRef.current.contains(target)) || (stylePanelRef.current && stylePanelRef.current.contains(target))), () => setStyleOpen(false));
  }, [styleOpen]);
  React.useEffect(() => {
    if (!pickerOpen || typeof document === "undefined") return undefined;
    return bindPopoverOutsideDismiss(document, (target) => Boolean((srcTriggerRef.current && srcTriggerRef.current.contains(target)) || (srcPanelRef.current && srcPanelRef.current.contains(target))), () => { setPickerOpen(false); setSrcQuery(""); });
  }, [pickerOpen]);
  const index = props.index;
  const sources = (index && Array.isArray(index.sources)) ? index.sources : [];
  const tables = (index && Array.isArray(index.tables)) ? index.tables : [];
  const srcTables = srcPick ? tables.filter((t) => t.sourceId === srcPick) : [];
  const change = (patch) => props.onChange(Object.assign({}, card, patch));
  const resetSrcPicker = () => { setSrcPick(""); setTblPick(""); setSrcQuery(""); setPickerOpen(false); };
  const addItem = (sid, tid, label) => {
    if (!sid) return;
    const key = sid + "::" + (tid || "");
    if ((card.items || []).some((it) => (it.sourceId + "::" + (it.tableId || "")) === key)) { resetSrcPicker(); return; }
    if ((card.items || []).length >= 20) return;
    change({ items: (card.items || []).concat([Object.assign({ sourceId: sid }, tid ? { tableId: tid } : {}, { label: label || tid || sid })]) });
    resetSrcPicker();
  };
  const srcNameOf = (sid) => { const s = sources.find((x) => x.id === sid); return s ? s.name : sid; };
  const iconId = resolveCardIcon(card.icon, 0);
  const colorId = resolveCardColor(card.color, 0);
  const icEntry = getCardIconEntry(iconId);
  const pal = getCardColorEntry(colorId);

  const miniBtn = (disabled) => ({
    width: "28px", height: "28px", flex: "none", padding: 0, borderRadius: UI_TOKENS.radius.sm,
    border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, background: "#fff", cursor: disabled ? "default" : "pointer",
    display: "inline-flex", alignItems: "center", justifyContent: "center",
    color: UI_TOKENS.color.textMuted, opacity: disabled ? 0.32 : 1, fontSize: "12.5px", lineHeight: 1, boxSizing: "border-box",
  });
  const labelStyle = (topAlign) => ({ fontSize: "12px", color: "#64748b", textAlign: "right", whiteSpace: "nowrap", alignSelf: topAlign ? "flex-start" : "center", paddingTop: topAlign ? "8px" : 0 });
  const titleChars = Array.from(card.title || "").length;
  const dbIconEntry = { d: ["M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3z", "M21 12c0 1.66-4 3-9 3s-9-1.34-9-3", "M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"] };
  const searchIconEntry = { d: ["M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0z", "m21 21-6-6"] };
  const checkIconEntry = { d: ["M20 6 9 17l-5-5"] };

  const qq = String(srcQuery || "").trim().toLowerCase();
  const filteredSources = sources.filter((src) => !qq || String(src.name || "").toLowerCase().includes(qq) || String(src.id || "").toLowerCase().includes(qq));

  return h("div", { style: { flexShrink: 0, border: UI_TOKENS.borderWidth + " solid " + (expanded || styleOpen ? UI_TOKENS.color.brandSoftBorder : UI_TOKENS.color.borderBase), borderRadius: UI_TOKENS.radius.md, background: "#fff", overflow: "hidden", boxShadow: expanded ? "0 1px 3px rgba(15,23,42,0.04)" : "none" } },

    // 第一行：序号（点击折叠/展开） + Logo（点击开关图标颜色面板） + 标题输入框（点击直接改字） + 空白热区（点击折叠/展开） + 右侧按钮组
    h("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 12px", minHeight: "46px", boxSizing: "border-box", background: (expanded || styleOpen) ? "#fbfdff" : "#fff", userSelect: "none" } },

      h("button", {
        type: "button",
        "data-dv-seq-toggle": card.id,
        "aria-label": (expanded ? "收起卡片序号 " : "展开卡片序号 ") + props.idxLabel,
        title: expanded ? "点击序号收起卡片" : "点击序号展开卡片（编辑数据源和提示词）",
        onClick: toggleExpand,
        style: { display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "3px", height: "28px", minWidth: "42px", padding: "0 6px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + (expanded ? UI_TOKENS.color.brandSoftBorder : UI_TOKENS.color.borderSoft), background: expanded ? "#eff6ff" : "#f8fafc", color: expanded ? "#2563eb" : "#64748b", fontSize: "11.5px", fontWeight: 600, cursor: "pointer", flex: "none", fontFamily: "inherit", boxSizing: "border-box" },
      },
        h("span", { style: { fontSize: "9px", lineHeight: 1, width: "8px" } }, expanded ? "▾" : "▸"),
        h("span", null, props.idxLabel)
      ),

      h("button", {
        type: "button",
        "data-dv-logo-btn": card.id,
        ref: logoBtnRef,
        title: "点击切换 Logo 图标和配色（预览模式，点外部空白处收起）",
        "aria-label": "更换图标和配色：" + icEntry.label,
        onClick: () => setStyleOpen(!styleOpen),
        style: { width: "30px", height: "30px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + (styleOpen ? "#2563eb" : (colorId === "white" || colorId === "native" ? "rgba(100,116,139,0.32)" : pal.border)), background: pal.bg, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", padding: 0, flex: "none", boxSizing: "border-box" }
      }, dvscMiniSvg(icEntry, 17, pal.accent)),

      h("input", {
        value: card.title,
        placeholder: "点击输入卡片名称",
        className: "dvsc-title-inline",
        title: "点击修改卡片名称",
        "aria-label": "卡片名称（点击直接修改）",
        onClick: stop(),
        onChange: (e) => change({ title: e.target.value }),
        onKeyDown: (e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); try { e.currentTarget.blur(); } catch {} } },
        style: { width: (Math.min(380, Math.max(92, Math.round(titleChars * 13 + 20)))) + "px", flex: "none" },
      }),

      // 标题右侧空白弹性区：专门用于点击展开/折叠
      h("div", {
        "data-dv-fold-spacer": card.id,
        title: expanded ? "点击空白处收起卡片" : "点击空白处展开卡片",
        "aria-label": (expanded ? "空白热区收起卡片 " : "空白热区展开卡片 ") + (card.title || ""),
        onClick: toggleExpand,
        style: { flex: 1, alignSelf: "stretch", minWidth: "24px", cursor: "pointer", borderRadius: UI_TOKENS.radius.sm },
      }),

      h("div", { style: { display: "flex", alignItems: "center", gap: "5px", flex: "none" } },
        h("button", { type: "button", title: "上移", "aria-label": "上移卡片", disabled: props.first, onClick: stop(props.onUp), style: miniBtn(props.first) }, "↑"),
        h("button", { type: "button", title: "下移", "aria-label": "下移卡片", disabled: props.last, onClick: stop(props.onDown), style: miniBtn(props.last) }, "↓"),
        h(DvConfirmDeleteButton, {
          size: 28, radius: UI_TOKENS.radius.sm, timeoutMs: 3000,
          label: "删除卡片", title: "删除这张卡片（第一次点击确认，再点一次执行）",
          onConfirm: () => { if (typeof props.onDelete === "function") props.onDelete(); },
          buttonProps: { "data-dv-card-delete": card.id },
        }),
        h("button", {
          type: "button",
          "data-dv-toggle-card": card.id,
          onClick: stop(toggleExpand),
          style: { height: "28px", marginLeft: "4px", padding: "0 8px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, background: expanded ? "#eff6ff" : "#fff", color: expanded ? "#2563eb" : "#64748b", fontSize: "11.5px", cursor: "pointer", fontFamily: "inherit", minWidth: "46px" }
        }, expanded ? "收起" : "展开")
      )
    ),

    // Logo 与配色面板（共享包 IconColorPanel：配色置顶、默认实时预览不自动收起，点外部空白或再点 Logo 收起）
    styleOpen ? h("div", { ref: stylePanelRef, style: { margin: "0 12px 10px", padding: "9px 10px", borderRadius: UI_TOKENS.radius.md, border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, background: UI_TOKENS.color.bgCanvas } },
      h(DvSharedIconColorPanel, {
        icon: iconId,
        color: colorId,
        onChange: (patch) => change(patch),
        onClose: () => setStyleOpen(false),
        closeOnSelectIcon: false,
        closeOnSelectColor: false,
      })
    ) : null,

    // 展开编辑区：仅 数据源 + 提示词 两行
    expanded ? h("div", { style: { padding: "11px 14px 13px", borderTop: "1px solid rgba(15,23,42,0.07)", display: "grid", gridTemplateColumns: "54px minmax(0, 1fr)", columnGap: "12px", rowGap: "10px", alignItems: "center", background: "#fff" } },
      h("span", { style: labelStyle(false) }, "数据源"),
      h("div", { style: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 } },
        h("div", { style: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "6px", minHeight: "24px" } },
          (card.items || []).map((it, i) => h("span", {
            key: it.sourceId + "::" + (it.tableId || ""),
            title: "发送时自动携带 @" + (it.tableId ? (it.label || it.tableId) : srcNameOf(it.sourceId)),
            style: { display: "inline-flex", alignItems: "center", gap: "4px", height: "24px", boxSizing: "border-box", background: "#eff6ff", color: UI_TOKENS.color.brandSoftText, border: UI_TOKENS.borderWidth + " solid rgba(29,78,216,0.16)", borderRadius: UI_TOKENS.radius.sm, padding: "0 3px 0 8px", fontSize: "11.5px", maxWidth: "250px" }
          },
            h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, (it.tableId ? it.label : srcNameOf(it.sourceId))),
            h(DvConfirmDeleteButton, {
              compact: true, size: 18, radius: UI_TOKENS.radius.pill, timeoutMs: 3000,
              label: "移除该引用", title: "移除该引用（点两次确认，点外部取消）",
              icon: h("span", { style: { fontSize: "13px", lineHeight: 1, color: "#60a5fa" } }, "×"),
              onConfirm: () => change({ items: (card.items || []).filter((_, k) => k !== i) }),
              idleStyle: { background: "transparent", border: "1px solid transparent", color: "#60a5fa", boxShadow: "none" },
              buttonProps: { "data-dv-remove-ref": i },
            })
          )),
          h("button", {
            type: "button",
            ref: srcTriggerRef,
            "data-dv-source-trigger": card.id,
            onClick: () => setPickerOpen(!pickerOpen),
            style: { height: "24px", padding: "0 8px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + (pickerOpen ? UI_TOKENS.color.brandSoftBorder : UI_TOKENS.color.borderBase), background: pickerOpen ? UI_TOKENS.color.brandSoftBg : "#fff", color: pickerOpen ? "#1d4ed8" : UI_TOKENS.color.textMuted, fontSize: "11.5px", cursor: "pointer", fontFamily: "inherit", boxSizing: "border-box" }
          }, pickerOpen ? "收起引用" : "+ 引用数据源"),
          h("span", { style: { fontSize: "11px", color: "#94a3b8", marginLeft: "2px" } }, (card.items || []).length ? "运行时自动携带 @ 引用" : "未绑定（仅发送提示词文本）")
        ),

        // 精美自定义数据源选择下拉面板（替代原生 select：搜索条 + 图标数据源列表 + 范围胶囊组 + 底部状态与按钮）
        pickerOpen ? h("div", {
          ref: srcPanelRef,
          "data-dv-source-panel": card.id,
          style: { border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, borderRadius: UI_TOKENS.radius.md, background: "#fff", boxShadow: "0 8px 28px rgba(15,23,42,0.09)", overflow: "hidden", display: "flex", flexDirection: "column" },
        },
          h("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 12px", borderBottom: "1px solid rgba(15,23,42,0.07)", background: "#fafbfc" } },
            dvscMiniSvg(searchIconEntry, 14, "#94a3b8"),
            h("input", {
              value: srcQuery,
              onChange: (e) => setSrcQuery(e.target.value),
              placeholder: "搜索数据源名称…",
              "aria-label": "搜索数据源",
              style: { flex: 1, minWidth: 0, border: 0, outline: "none", background: "transparent", fontSize: "12.5px", color: "#0f172a", fontFamily: "inherit", padding: 0 },
            }),
            h("button", { type: "button", title: "关闭选择", "aria-label": "关闭数据源选择", onClick: resetSrcPicker, style: { border: 0, background: "transparent", color: "#94a3b8", cursor: "pointer", fontSize: "16px", lineHeight: 1, padding: "0 2px" } }, "×")
          ),
          h("div", { style: { maxHeight: "164px", overflowY: "auto", padding: "6px", display: "flex", flexDirection: "column", gap: "2px" } },
            filteredSources.length ? filteredSources.map((src) => {
              const selected = srcPick === src.id;
              const tCount = tables.filter((t) => t.sourceId === src.id).length;
              const kindText = tCount ? (tCount + " 张表") : (src.kind ? String(src.kind) : "数据源");
              return h("button", {
                key: src.id, type: "button", "data-dv-source-option": src.id,
                onClick: () => { setSrcPick(src.id); setTblPick(""); },
                style: { display: "flex", alignItems: "center", gap: "10px", width: "100%", padding: "6px 8px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + (selected ? UI_TOKENS.color.brandSoftBorder : "transparent"), background: selected ? "#eff6ff" : "transparent", cursor: "pointer", textAlign: "left", fontFamily: "inherit", boxSizing: "border-box" },
              },
                h("span", { style: { width: "30px", height: "30px", borderRadius: "8px", background: selected ? "#dbeafe" : "#f1f5f9", display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none", boxSizing: "border-box" } },
                  dvscMiniSvg(dbIconEntry, 15, selected ? "#2563eb" : "#64748b")
                ),
                h("span", { style: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, flex: 1 } },
                  h("span", { style: { fontSize: "12.5px", fontWeight: 500, color: selected ? "#1d4ed8" : "#1f2328", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, src.name || src.id),
                  h("span", { style: { fontSize: "11px", color: selected ? "#3b82f6" : "#94a3b8" } }, kindText)
                ),
                selected ? dvscMiniSvg(checkIconEntry, 15, "#2563eb", 2.2) : null
              );
            }) : h("div", { style: { padding: "18px 10px", textAlign: "center", fontSize: "12px", color: "#94a3b8" } }, sources.length ? "没有匹配的数据源，换个关键词试试" : "当前还没有登记数据源")
          ),
          srcPick ? h("div", { style: { padding: "9px 12px 10px", borderTop: "1px solid rgba(15,23,42,0.07)", background: "#fcfdff" } },
            h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "7px" } },
              h("span", { style: { fontSize: "11px", fontWeight: 600, color: "#64748b" } }, "引用范围"),
              h("span", { style: { fontSize: "11px", color: "#94a3b8" } }, "可选整张数据源或指定单表")
            ),
            h("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px", maxHeight: "78px", overflowY: "auto" } },
              [{ id: "", label: "整张数据源" }].concat(srcTables.map((t) => ({ id: t.tableId, label: t.displayName || t.tableId }))).map((op) => {
                const on = tblPick === op.id;
                return h("button", {
                  key: op.id || "__all__", type: "button", "data-dv-scope-chip": op.id || "all",
                  onClick: () => setTblPick(op.id),
                  style: { height: "24px", padding: "0 10px", borderRadius: UI_TOKENS.radius.pill, border: UI_TOKENS.borderWidth + " solid " + (on ? UI_TOKENS.color.brandSoftBorder : UI_TOKENS.color.borderBase), background: on ? UI_TOKENS.color.brandSoftBg : "#fff", color: on ? UI_TOKENS.color.brandSoftText : UI_TOKENS.color.textMuted, fontSize: "11.5px", fontWeight: on ? 600 : 400, cursor: "pointer", fontFamily: "inherit", boxSizing: "border-box" },
                }, op.label);
              })
            )
          ) : null,
          h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", padding: "9px 12px", borderTop: "1px solid rgba(15,23,42,0.07)", background: "#fff" } },
            h("span", { style: { fontSize: "11.5px", color: srcPick ? "#334155" : "#94a3b8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 } },
              srcPick ? ("将引用 @" + srcNameOf(srcPick) + (tblPick ? " · 指定数据表" : " · 整张数据源")) : "点击上方选择一个数据源"
            ),
            h("div", { style: { display: "flex", alignItems: "center", gap: "6px", flex: "none" } },
              h("button", { type: "button", onClick: resetSrcPicker, style: dvscBtnStyle("ghost", { height: "28px", fontSize: "12px" }) }, "取消"),
              h("button", { type: "button", disabled: !srcPick, "data-dv-source-add-confirm": card.id, onClick: () => { const t = srcTables.find((x) => x.tableId === tblPick); addItem(srcPick, tblPick || undefined, t ? (t.displayName || t.tableId) : undefined); }, style: dvscBtnStyle("primary", { height: "28px", fontSize: "12px", opacity: srcPick ? 1 : 0.42 }) }, "添加引用")
            )
          )
        ) : null
      ),

      h("span", { style: labelStyle(true) }, "提示词"),
      h("textarea", {
        value: card.prompt,
        rows: 2,
        placeholder: "输入点击胶囊后填入输入框的提示词…",
        "aria-label": "预制提示词",
        onChange: (e) => change({ prompt: e.target.value }),
        style: { width: "100%", boxSizing: "border-box", padding: "6px 10px", borderRadius: UI_TOKENS.radius.sm, border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, background: "#fff", color: UI_TOKENS.color.textMain, fontSize: "12.5px", lineHeight: 1.5, fontFamily: "inherit", outline: "none", resize: "vertical", minHeight: "54px" }
      })
    ) : null
  );
}
// ---------- 快捷卡片设置视图（可折叠卡片列表 + 全部展开/收起 + 固定头与吸底保存栏） ----------
function DataVoiceStarterSettings(props) {
  const h = React.createElement;
  const normalized = props.initialCards && props.initialCards.length ? props.initialCards : DEFAULT_STARTER_CARDS;
  const [cards, setCards] = React.useState(() => JSON.parse(JSON.stringify(normalized)).slice(0, MAX_STARTER_CARDS));
  // 展开状态映射：默认只展开第 1 张，其余收起，一眼看全列表又方便立即编辑
  const [openMap, setOpenMap] = React.useState(() => {
    const m = {};
    const list = JSON.parse(JSON.stringify(normalized)).slice(0, MAX_STARTER_CARDS);
    if (list[0]) m[list[0].id || "idx_0"] = true;
    return m;
  });
  const isOpen = (c, i) => Boolean(openMap[c.id || ("idx_" + i)]);
  const toggleCardOpen = (i) => setOpenMap((prev) => {
    const c = cards[i];
    if (!c) return prev;
    const k = c.id || ("idx_" + i);
    return Object.assign({}, prev, { [k]: !prev[k] });
  });
  const setAllOpen = (open) => {
    const m = {};
    if (open) cards.forEach((c, i) => { m[c.id || ("idx_" + i)] = true; });
    setOpenMap(m);
  };

  const [enabled, setEnabled] = React.useState(props.initialEnabled !== false);
  const [saving, setSaving] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  const [dirty, setDirty] = React.useState(false);
  const enabledProp = props.index ? props.index.starterCardsEnabled : undefined;
  React.useEffect(() => { if (typeof enabledProp === "boolean") setEnabled(enabledProp); }, [enabledProp]);

  const updateCards = (updater) => {
    setCards((prev) => (typeof updater === "function" ? updater(prev) : updater));
    setDirty(true);
    setMsg("");
  };

  const save = async (nextCards, nextEnabled) => {
    if (saving) return;
    setSaving(true); setMsg("");
    try {
      const w = props.writer || createSourcesWriter(props.ctx);
      const cleaned = (nextCards || cards).slice(0, MAX_STARTER_CARDS);
      const enVal = nextEnabled === undefined ? enabled : nextEnabled;
      if (w && w.saveStarterConfig) await w.saveStarterConfig(cleaned, enVal);
      setMsg("已保存");
      setDirty(false);
      if (props.onSaved) props.onSaved(cleaned, enVal);
    } catch (e) { setMsg("保存失败：" + (e && e.message ? e.message : String(e))); }
    finally { setSaving(false); }
  };

  const addCard = () => {
    if (cards.length >= MAX_STARTER_CARDS) return;
    const newId = "card_" + Date.now().toString(36);
    setOpenMap((prev) => Object.assign({}, prev, { [newId]: true }));
    updateCards((prev) => prev.concat([{
      id: newId, title: "新分析卡片", prompt: "", items: [],
      icon: resolveCardIcon("", prev.length), color: resolveCardColor("", prev.length),
    }]));
  };
  const restoreDefaults = () => {
    const def = JSON.parse(JSON.stringify(DEFAULT_STARTER_CARDS));
    const m = {}; if (def[0]) m[def[0].id || "idx_0"] = true;
    setOpenMap(m);
    updateCards(def);
  };
  const autoColors = () => updateCards((prev) => prev.map((c, i) => Object.assign({}, c, { color: resolveCardColor("", i) })));

  const toggleNode = h("label", { title: "关闭后新建会话页完全不显示快捷卡片", style: { display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#334155", cursor: "pointer", whiteSpace: "nowrap", userSelect: "none" } },
    h("input", { type: "checkbox", checked: enabled, onChange: (e) => { const v = e.target.checked; setEnabled(v); setDirty(true); void save(cards, v); } }),
    "在新对话页显示"
  );

  const toolbarBtns = [
    h("button", { key: "add", type: "button", disabled: cards.length >= MAX_STARTER_CARDS, onClick: addCard, title: cards.length >= MAX_STARTER_CARDS ? "最多 12 张卡片" : "新增一张快捷卡片", style: dvscBtnStyle("outline", { height: "28px", fontSize: "12px", color: "#2563eb", borderColor: "rgba(37,99,235,0.3)", background: "#eff6ff", opacity: cards.length >= MAX_STARTER_CARDS ? 0.45 : 1 }) }, "+ 添加卡片"),
    h("button", { key: "auto", type: "button", onClick: autoColors, title: "按色板顺序为每张卡片轮换不同的浅色系颜色", style: dvscBtnStyle("outline", { height: "28px", fontSize: "12px" }) }, "一键配色"),
    h("button", { key: "reset", type: "button", onClick: restoreDefaults, title: "恢复内置的 6 张默认卡片（点保存后生效）", style: dvscBtnStyle("outline", { height: "28px", fontSize: "12px" }) }, "恢复默认 6 张"),
    h("span", { key: "sep", style: { width: "1px", height: "16px", background: "rgba(15,23,42,0.1)", margin: "0 3px" } }),
    h("button", { key: "openAll", type: "button", "data-dv-open-all": "1", onClick: () => setAllOpen(true), style: dvscBtnStyle("ghost", { height: "28px", fontSize: "12px", color: "#475569", padding: "0 6px" }) }, "全部展开"),
    h("button", { key: "closeAll", type: "button", "data-dv-collapse-all": "1", onClick: () => setAllOpen(false), style: dvscBtnStyle("ghost", { height: "28px", fontSize: "12px", color: "#475569", padding: "0 6px" }) }, "全部收起"),
  ];

  const cardsList = cards.map((c, i) => h(DataVoiceStarterCardEditor, {
    key: c.id || ("idx_" + i),
    card: c, index: props.index, idxLabel: "#" + (i + 1), first: i === 0, last: i === cards.length - 1,
    expanded: isOpen(c, i),
    onToggleExpand: () => toggleCardOpen(i),
    onChange: (nc) => updateCards((prev) => prev.map((x, k) => (k === i ? nc : x))),
    onUp: () => { if (i === 0) return; updateCards((prev) => { const arr = prev.slice(); const t = arr[i - 1]; arr[i - 1] = arr[i]; arr[i] = t; return arr; }); },
    onDown: () => { if (i >= cards.length - 1) return; updateCards((prev) => { const arr = prev.slice(); const t = arr[i + 1]; arr[i + 1] = arr[i]; arr[i] = t; return arr; }); },
    onDelete: () => updateCards((prev) => prev.filter((_, k) => k !== i)),
  }));

  const statusNode = msg
    ? h("span", { style: { fontSize: "12px", color: msg.indexOf("失败") >= 0 ? "#dc2626" : "#16a34a" } }, msg.indexOf("失败") >= 0 ? msg : "✓ " + msg)
    : dirty
      ? h("span", { style: { fontSize: "12px", color: "#b45309", display: "inline-flex", alignItems: "center", gap: "5px" } },
          h("span", { style: { width: "6px", height: "6px", borderRadius: "50%", background: "#f59e0b" } }),
          "有未保存的修改")
      : h("span", { style: { fontSize: "12px", color: "#94a3b8" } }, "点击卡片行展开编辑 · 最多 " + MAX_STARTER_CARDS + " 张");

  if (props.inline) {
    return h("div", { style: { padding: "12px 4px 4px", display: "flex", flexDirection: "column", gap: "10px" } },
      h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" } },
        h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
          toggleNode,
          h("span", { style: { fontSize: "11.5px", color: "#94a3b8" } }, "点卡片行展开编辑")
        ),
        h("div", { style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" } }, toolbarBtns)
      ),
      h("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } }, cardsList),
      h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "10px 2px 2px", borderTop: "1px solid rgba(15,23,42,0.08)" } },
        statusNode,
        h("button", { type: "button", disabled: saving, onClick: () => void save(), style: dvscBtnStyle("primary", { height: "30px", padding: "0 14px", opacity: saving ? 0.6 : 1 }) }, saving ? "保存中…" : "保存卡片配置")
      )
    );
  }

  return h("div", { style: { display: "flex", flexDirection: "column", flex: 1, minHeight: 0, background: "#f8fafc" } },
    h("div", { style: { flexShrink: 0, padding: "16px 22px 13px", background: "#fff", borderBottom: "1px solid rgba(15,23,42,0.07)", display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "16px" } },
      h("div", null,
        h("div", { style: { fontSize: "15px", fontWeight: 600, color: "#0f172a", letterSpacing: "0.2px" } }, "快捷卡片设置"),
        h("div", { style: { fontSize: "12px", color: "#64748b", marginTop: "4px" } }, "显示在新建会话输入框上方 · 点胶囊文字填入提示词，点右侧 ↗ 直接发送")
      ),
      h("div", { style: { display: "flex", alignItems: "center", gap: "12px", flex: "none" } },
        toggleNode,
        props.onClose ? h("button", { type: "button", "aria-label": "关闭卡片设置", onClick: props.onClose, style: { width: "28px", height: "28px", border: 0, borderRadius: UI_TOKENS.radius.sm, background: "transparent", color: UI_TOKENS.color.textMuted, fontSize: "20px", lineHeight: 1, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center" } }, "×") : null
      )
    ),

    h("div", { style: { flexShrink: 0, padding: "11px 22px 10px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" } },
      h("span", { style: { display: "inline-flex", alignItems: "center", height: "22px", padding: "0 9px", borderRadius: UI_TOKENS.radius.pill, background: UI_TOKENS.color.bgTray, color: UI_TOKENS.color.textMuted, fontSize: "11.5px", fontWeight: 500 } }, "共 " + cards.length + " / " + MAX_STARTER_CARDS + " 张"),
      h("div", { style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" } }, toolbarBtns)
    ),

    h("div", { style: { flex: 1, minHeight: 0, overflowY: "auto", padding: "0 22px 16px", display: "flex", flexDirection: "column", gap: "8px" } },
      cards.length ? cardsList : h("div", { style: { padding: "36px 0", textAlign: "center", fontSize: "12.5px", color: "#94a3b8" } }, "还没有卡片，点击上方「+ 添加卡片」创建一张吧")
    ),

    h("div", { style: { flexShrink: 0, padding: "12px 22px", background: "#fff", borderTop: "1px solid rgba(15,23,42,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" } },
      statusNode,
      h("div", { style: { display: "flex", alignItems: "center", gap: "8px" } },
        props.onClose ? h("button", { type: "button", onClick: props.onClose, style: dvscBtnStyle("outline", { height: "32px", padding: "0 14px", fontSize: "12.5px" }) }, "取消") : null,
        h("button", { type: "button", disabled: saving, onClick: () => void save(), style: dvscBtnStyle("primary", { height: "32px", padding: "0 18px", fontSize: "12.5px", opacity: saving ? 0.6 : 1 }) }, saving ? "保存中…" : "保存卡片配置")
      )
    )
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
  const busyTimerRef = React.useRef(null);
  React.useEffect(() => () => { if (busyTimerRef.current) { clearTimeout(busyTimerRef.current); busyTimerRef.current = null; } }, []);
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
    finally { if (busyTimerRef.current) clearTimeout(busyTimerRef.current); busyTimerRef.current = setTimeout(() => { busyTimerRef.current = null; setBusy(false); }, 1500); }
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
  const [collapsedFor, setCollapsedFor] = React.useState(null);
  const uiTimersRef = React.useRef(new Set());
  const later = React.useCallback((fn, ms) => { const id = setTimeout(() => { uiTimersRef.current.delete(id); fn(); }, ms); uiTimersRef.current.add(id); return id; }, []);
  React.useEffect(() => { const bag = uiTimersRef.current; return () => { for (const id of bag) clearTimeout(id); bag.clear(); }; }, []);
  const showToast = React.useCallback((text, ms = 2600) => { setToast(text || ""); if (text) later(() => setToast(""), ms); }, [later]);
  const refreshSeqRef = React.useRef(0);
  const localSaveGuardRef = React.useRef(null);
  const cardSig = (raw) => {
    try {
      const arr = typeof raw === "string" ? JSON.parse(raw || "[]") : (Array.isArray(raw) ? raw : []);
      return arr.map((c) => [c && c.id, (c && c.color) || "", (c && c.icon) || "", (c && c.title) || "", (c && c.prompt) || ""].join(":")).join("|");
    } catch { return ""; }
  };
  const refresh = React.useCallback(async () => {
    const seq = ++refreshSeqRef.current;
    try {
      if (typeof loadIndex === "function") {
        const j = await loadIndex(ctx);
        if (j) {
          if (seq !== refreshSeqRef.current) return;
          const guard = localSaveGuardRef.current;
          if (guard) {
            const cardsMatch = cardSig(j.starterCards) === guard.sig;
            const enabledMatch = guard.enabled === undefined || j.starterCardsEnabled === guard.enabled;
            if ((cardsMatch && enabledMatch) || Date.now() - guard.at > 3500) {
              localSaveGuardRef.current = null;
            } else {
              // 保存保护窗内且磁盘快照还没追平刚保存的配置：绝不拿旧快照回滚本地状态
              return;
            }
          }
          setIndex(j);
        }
      }
    } catch {}
  }, [ctx]);
  React.useEffect(() => {
    let alive = true;
    refresh().then(() => { if (!alive) return; });
    const t = setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => { alive = false; clearInterval(t); window.removeEventListener("focus", onFocus); };
  }, [refresh]);
  const [dockBox, setDockBox] = React.useState(null);
  const boxRef = React.useRef(null);
  const measureDock = React.useCallback(() => {
    const selfEl = boxRef.current;
    if (!selfEl || typeof document === "undefined") return;
    try {
      const selfR = selfEl.getBoundingClientRect();
      if (!selfR.width) return;
      const eds = Array.from(document.querySelectorAll('[contenteditable="true"], textarea')).filter((e) => e.offsetParent !== null);
      let comp = null;
      if (eds.length) {
        const below = eds.filter((e) => e.getBoundingClientRect().top >= selfR.top - 40);
        let el = (below.length ? below : eds)[0];
        while (el && el !== document.body) {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          if (parseFloat(cs.borderTopLeftRadius) >= 16 && r.width > 320) { comp = el; break; }
          el = el.parentElement;
        }
      }
      if (!comp) return;
      const cr = comp.getBoundingClientRect();
      const curMl = parseFloat(getComputedStyle(selfEl).marginLeft) || 0;
      const targetW = Math.min(cr.width, selfR.width || cr.width);
      const targetMl = curMl + (cr.left - selfR.left);
      setDockBox((prev) => {
        if (prev && Math.abs(prev.width - targetW) < 0.4 && Math.abs(prev.marginLeft - targetMl) < 0.4) return prev;
        return { width: Math.round(targetW * 100) / 100, marginLeft: Math.round(targetMl * 100) / 100 };
      });
    } catch {}
  }, []);
  React.useEffect(() => {
    measureDock();
    const t1 = setTimeout(measureDock, 200);
    const t2 = setTimeout(measureDock, 800);
    window.addEventListener("resize", measureDock);
    let ro = null;
    try { if (typeof ResizeObserver === "function") { ro = new ResizeObserver(measureDock); if (boxRef.current) ro.observe(boxRef.current); } } catch {}
    const iv = setInterval(() => { if (!document.hidden) measureDock(); }, 1500);
    return () => { clearTimeout(t1); clearTimeout(t2); clearInterval(iv); window.removeEventListener("resize", measureDock); try { if (ro) ro.disconnect(); } catch {} };
  }, [measureDock, settingsOpen]);

  // 只在空白的新建会话页显示：已进入对话（session.blank === false）一律不显示任何卡片
  const hasUseSession = typeof props.useSession === "function";
  const blankFromHook = hasUseSession ? props.useSession((s) => Boolean(s && s.blank)) : undefined;
  const blankFromProp = props.session && typeof props.session.blank === "boolean" ? Boolean(props.session.blank) : undefined;
  const isBlankSession = blankFromHook !== undefined ? blankFromHook : (blankFromProp !== undefined ? blankFromProp : true);
  const sessionHookId = hasUseSession ? props.useSession((s) => s && (s.sessionId || s.id)) : undefined;
  const currentSessionKey = String((props.session && (props.session.sessionId || props.session.id)) || props.sessionId || sessionHookId || "__blank_session__");
  const isSessionCollapsed = collapsedFor !== null && collapsedFor === currentSessionKey;

  // 以服务器 index.starterCardsEnabled 为唯一真源（外部/其他入口改回 true 时能自动恢复显示）；enabledLocal 仅在快照未载入时兜底
  const enabled = index && typeof index.starterCardsEnabled === "boolean" ? index.starterCardsEnabled : (enabledLocal !== null ? enabledLocal : true);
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
      localSaveGuardRef.current = { at: Date.now(), sig: cardSig(cardsRaw), enabled: false };
      refreshSeqRef.current += 1;
      setEnabledLocal(false);
      setIndex((prev) => Object.assign({}, prev || {}, { starterCardsEnabled: false }));
      await w.saveStarterCardsEnabled(false);
    } catch (e) {
      showToast("关闭保存失败：" + (e && e.message ? e.message : String(e)), 4000);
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
      later(() => {
        const els = document.querySelectorAll('[contenteditable="true"], textarea');
        for (const el of els) { if (el.offsetParent !== null && typeof el.focus === "function") { el.focus(); break; } }
      }, 60);
    } catch {}
    showToast("已填入输入框，可直接修改后发送", 2400);
  };

  const doDirect = async (card) => {
    if (busyId) return;
    setBusyId(card.id);
    try {
      const draftInput = buildCardDraftInput(card, { validSourceIds, sourceNames: getSourceNames() });
      if (props.inputActions && typeof props.inputActions.setDraft === "function" && typeof props.inputActions.submit === "function") {
        // 原生 @ 胶囊 + 提示词填入后走官方 submit 发送（与手动敲 @ 选源再回车 100% 一致，发送后 session.blank 变 false 卡片自动隐藏）
        props.inputActions.setDraft(draftInput);
        showToast("已开始查询", 2200);
        later(() => { try { props.inputActions.submit(); } catch {} }, 80);
        setBusyId("");
        return;
      }
      const text = buildCardPromptText(card, validSourceIds);
      await dvscSendDirect(ctx, props.sessionId, text);
      showToast("已开始查询", 2200);
    } catch (e) {
      showToast("发送失败：" + (e && e.message ? e.message : String(e)), 3500);
    } finally { setBusyId(""); }
  };

  const runArrowIcon = h("svg", { width: 12, height: 12, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
    h("path", { d: "M7 17 17 7M8 7h9v9" })
  );
  const gearIcon = h("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
    h("circle", { cx: "12", cy: "12", r: "3" }),
    h("path", { d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" })
  );
  const foldIcon = (isCol) => h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } }, isCol ? h("path", { d: "m6 9 6 6 6-6" }) : h("path", { d: "m18 15-6-6-6 6" }));
  const closeIcon = h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", style: { flex: "none", display: "block" } },
    h("path", { d: "M18 6 6 18M6 6l12 12" })
  );

  const hudCss = [
    ".dvsc-pill{display:inline-flex;align-items:center;overflow:hidden;flex:none;max-width:100%;transition:background-color .14s ease,border-color .14s ease}",
    ".dvsc-pill:hover{background:var(--dvsc-hover-bg,#eceef2)}",
    ".dvsc-pill-main{display:inline-flex;align-items:center;gap:7px;height:33px;padding:0 5px 0 12px;border:0;background:transparent;cursor:pointer;font-family:inherit;color:var(--dsw-alias-label-primary,#2c313a);font-size:12.5px;font-weight:500;min-width:0;transition:opacity .14s ease}",
    ".dvsc-pill-main:hover{opacity:.85}",
    ".dvsc-pill-main:focus-visible{outline:2px solid #2563eb;outline-offset:-2px;border-radius:999px}",
    ".dvsc-pill-run{display:inline-flex;align-items:center;justify-content:center;width:29px;height:33px;margin-right:2px;padding:0;border:0;background:transparent;cursor:pointer;border-radius:0 999px 999px 0;transition:background-color .14s ease}",
    ".dvsc-pill-run:hover{background:rgba(255,255,255,0.72)}",
    ".dvsc-pill-run:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:-2px}",
    ".dvsc-pill-run:disabled{opacity:.5;cursor:default}",
    ".dvsc-icon-btn{width:28px;height:28px;border-radius:8px;border:1px solid transparent;background:transparent;cursor:pointer;padding:0;color:#64748b;display:inline-flex;align-items:center;justify-content:center;font-family:inherit;box-sizing:border-box;transition:background-color .14s ease,color .14s ease,border-color .14s ease}",
    ".dvsc-icon-btn:hover{background:rgba(15,23,42,0.05);color:#334155}",
    ".dvsc-icon-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:1px}",
    ".dvsc-title-inline{border:1px solid transparent;background:transparent;border-radius:8px;height:28px;padding:0 7px;font-family:inherit;font-size:13px;font-weight:600;color:#0f172a;outline:none;box-sizing:border-box;cursor:text;transition:background .12s,border-color .12s,box-shadow .12s}",
    ".dvsc-title-inline:hover{background:#f1f5f9;border-color:rgba(15,23,42,0.1)}",
    ".dvsc-title-inline:focus{background:#fff;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,0.12)}"
  ].join(String.fromCharCode(10)) + String.fromCharCode(10) + CONFIRM_DELETE_CSS;

  const panelWidthStyle = dockBox
    ? { width: (dockBox.width + "px"), maxWidth: "100%", marginLeft: (dockBox.marginLeft + "px"), alignSelf: "flex-start", flex: "none" }
    : { width: "100%", maxWidth: "100%", alignSelf: "stretch", flex: "none" };
  const NL_T = String.fromCharCode(10);

  return h("div", { ref: boxRef, "data-dv-starter-cards": "1", "data-dv-layout": "chips", style: Object.assign({ boxSizing: "border-box", position: "relative", display: "flex", flexDirection: "column", gap: "9px", marginBottom: "11px", fontFamily: "inherit" }, panelWidthStyle) },
    h("style", null, hudCss),
    h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", height: "22px", padding: "0 2px" } },
      h("div", { style: { display: "flex", alignItems: "center", gap: "10px", minWidth: 0 } },
        h("span", { style: { fontSize: "11.5px", fontWeight: 500, color: "var(--dsw-alias-label-tertiary, #9aa0aa)" } }, "快捷分析"),
        isSessionCollapsed ? h("span", { style: { fontSize: "11px", color: "#94a3b8" } }, "已折叠 · 仅本次会话") : null,
        toast ? h("span", { style: { fontSize: "11.5px", color: "var(--dsw-alias-label-secondary, #64748b)" } }, toast) : null
      ),
      h("div", { style: { display: "flex", alignItems: "center", gap: "4px", flex: "none" } },
        h("button", { type: "button", "data-dv-action": "collapse-session", onClick: () => setCollapsedFor(isSessionCollapsed ? null : currentSessionKey), title: isSessionCollapsed ? "展开卡片（仅当前会话）" : "折叠卡片（仅当前会话生效，不影响其他新建会话）", "aria-label": isSessionCollapsed ? "展开当前会话卡片" : "折叠当前会话卡片", className: "dvsc-icon-btn" }, foldIcon(isSessionCollapsed)),
        h("button", { type: "button", "data-dv-action": "config", onClick: () => setSettingsOpen(true), title: "设置快捷卡片（名称、图标、配色、提示词）", "aria-label": "设置快捷卡片", className: "dvsc-icon-btn" }, gearIcon),
        h(DvConfirmDeleteButton, {
          fixedWidth: true, size: 28, radius: UI_TOKENS.radius.sm, timeoutMs: 3500,
          label: "关闭卡片显示", title: "关闭显示（所有新建会话都不再显示；点两次确认，可在左侧数说面板「卡片」设置中重新开启）",
          icon: closeIcon, confirmContent: "?",
          onConfirm: () => { void hideAll(); },
          idleStyle: { background: "transparent", border: "1px solid transparent", color: "#64748b", boxShadow: "none" },
          buttonProps: { "data-dv-action": "hide", "aria-label": "关闭卡片" },
        })
      )
    ),
    !isSessionCollapsed ? h("div", { "data-dv-chips-row": "1", title: "点胶囊文字填入输入框修改，点右侧箭头一键直接运行", style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "9px" } },
      cards.map((card, cIdx) => {
        const icEntry = getCardIconEntry(resolveCardIcon(card.icon, cIdx));
        const pal = getCardColorEntry(resolveCardColor(card.color, cIdx));
        const iconSvg = h("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: pal.accent, strokeWidth: 1.85, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none", display: "block" } },
          (icEntry.d || []).map((d, i) => h("path", { key: i, d }))
        );
        return h("div", {
          key: card.id, "data-dv-chip-card": card.id, className: "dvsc-pill",
          style: { "--dvsc-hover-bg": pal.hoverBg, height: "35px", borderRadius: UI_TOKENS.radius.pill, background: pal.bg, border: (UI_TOKENS.borderWidth + " solid " + pal.border) }
        },
          h("button", {
            type: "button", "data-dv-card-id": card.id, "data-dv-action": "fill", className: "dvsc-pill-main",
            "aria-label": card.title + "，点击填入输入框修改",
            title: "点击填入输入框修改" + (card.prompt ? (NL_T + NL_T + card.prompt) : ""),
            style: { color: pal.text },
            onClick: () => doEdit(card)
          }, iconSvg, h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "220px" } }, card.title)),
          h("button", {
            type: "button", "data-dv-action": "direct", disabled: Boolean(busyId), className: "dvsc-pill-run",
            "aria-label": "直接运行：" + card.title, title: "不修改，直接运行：" + card.title,
            style: { borderLeft: "1px solid " + pal.border, color: pal.accent },
            onClick: (e) => { if (e && typeof e.stopPropagation === "function") e.stopPropagation(); void doDirect(card); }
          }, busyId === card.id ? h("span", { style: { fontSize: "12px" } }, "…") : runArrowIcon)
        );
      })
    ) : null,
    settingsOpen ? h("div", { style: { position: "fixed", inset: 0, zIndex: 10080, background: "rgba(15,23,42,0.38)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px" }, onClick: () => { setSettingsOpen(false); void refresh(); } },
      h("div", { style: { width: "880px", maxWidth: "96vw", height: "min(86vh, 820px)", maxHeight: "88vh", display: "flex", flexDirection: "column", overflow: "hidden", background: "#f8fafc", color: "var(--dsw-alias-label-primary, #0f172a)", border: UI_TOKENS.borderWidth + " solid " + UI_TOKENS.color.borderBase, borderRadius: UI_TOKENS.radius.lg, boxShadow: "0 24px 64px rgba(15,23,42,0.24)" }, onClick: (e) => e.stopPropagation() },
h(DataVoiceStarterSettings, { ctx, writer: props.writer, index, initialCards: cards, initialEnabled: enabled, inline: false, onClose: () => { setSettingsOpen(false); void refresh(); }, onSaved: (savedCards, savedEnabled) => { const nextCards = savedCards || cards; const enVal = savedEnabled !== false; localSaveGuardRef.current = { at: Date.now(), sig: cardSig(nextCards), enabled: enVal }; refreshSeqRef.current += 1; setEnabledLocal(enVal); setIndex((prev) => Object.assign({}, prev || {}, { starterCardsEnabled: enVal, starterCards: JSON.stringify(nextCards) })); } }),
      ),
    ) : null,
  );
}
