import { test, before } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stubUrl = "data:text/javascript," + encodeURIComponent(`
export function createLarkChannel(options) {
  return globalThis.__connectLarkTestChannel.create(options);
}
`);

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@larksuite/channel") return { url: stubUrl, shortCircuit: true };
    return next(specifier, context);
  },
});

// 动态 import：必须在 registerHooks 之后，channel stub 才生效。
// 注意：必须放在 before() 测试调度阶段执行，而非模块顶层 TLA（top-level await）——
// Node 24.24 的 ESM loader 中，registerHooks 拦截 data: URL 后再做顶层 TLA import 存在跨线程加载死锁竞态
// （CI 曾连续卡在模块求值阶段 8~14 分钟、第一条测试都无法输出）；移到 before() 后与 apply.test.mjs 一致。
let cwdTag, buildSettingsPanel, buildApprovalCard, buildApprovalFinalCard;
let settingsStatusLine, modelOptions, effortOptions, currentModelValue;
before(async () => {
  const lib = await import("../lib/index.mjs");
  ({
    cwdTag, buildSettingsPanel, buildApprovalCard, buildApprovalFinalCard,
    settingsStatusLine, modelOptions, effortOptions, currentModelValue,
  } = lib);
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// 假 profile 目录 + patch 文件（插件持久化配置的落点）——每个 harness 独立
function makePatchDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "connect-lark-profile-"));
  const file = path.join(dir, "cordis.patch.yml");
  fs.writeFileSync(file, [
    "- id: connect-lark",
    "  name: \"@oh-summy/connect-lark\"",
    "  config:",
    "    appId: cli_test",
    "    provider: agnes",
    "    model: agnes-3.0-flash",
    '    reasoningEffort: ""',
    "    permissionPreset: workspace-write",
    '    defaultPath: ""',
    "- id: other-plugin",
    "  name: \"@example/other\"",
    "",
  ].join("\n"));
  return { dir, file };
}
// 假 per-chat 状态文件（一等公民维度的持久化落点 connect-lark-sessions.json）——每个 harness 独立
function makeStateFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "connect-lark-state-"));
  const file = path.join(dir, "connect-lark-sessions.json");
  fs.writeFileSync(file, "{}");
  return { dir, file };
}

test("cwdTag: stable, empty-safe", () => {
  assert.equal(cwdTag(""), "");
  assert.equal(cwdTag("/tmp/a"), cwdTag("/tmp/a"));
  assert.notEqual(cwdTag("/tmp/a"), cwdTag("/tmp/b"));
});

// ============ settings card builders ============

const catalog = {
  default: { provider: "kimi", model: "k3.1-pro" },
  groups: [{
    id: "kimi", name: "Kimi",
    models: [{
      id: "k3.1-pro", name: "K3.1 Pro",
      reasoning: { efforts: [{ id: "low", name: "低" }, { id: "high", name: "高" }], defaultEffort: "low" },
    }, {
      id: "k3.1-mini", name: "K3.1 Mini",
    }],
  }],
};
const workspaces = [{ id: "ws-a", title: "项目A", path: "/tmp/a" }, { id: "ws-b", title: "项目B", path: "/tmp/b" }];
const permissions = [
  { value: "read-only", name: "仅可查看" },
  { value: "workspace-write", name: "工作区内修改" },
  { value: "danger-full-access", name: "完全权限" },
  { value: "auto", name: "自动审查" },
];

test("settingsStatusLine: empty, configured, attach-gui", () => {
  assert.equal(settingsStatusLine(undefined, false), "⚙️ 模型 / 强度 / 权限 / 工作区：跟随 DSH 默认");
  assert.equal(settingsStatusLine({ workspace: "项目A", model: "k3.1-pro", effort: "high", permission: "工作区内修改" }, false), "⚙️ 工作区 项目A · 模型 k3.1-pro · 强度 high · 权限 工作区内修改");
  assert.match(settingsStatusLine(undefined, true), /attach-gui/);
});

// 面板里的 select 收集助手：面板本身可能是整张卡（tag=collapsible_panel）或卡内的面板元素
function panelSelects(card) {
  const panel = card.tag === "collapsible_panel"
    ? card
    : (card.body?.elements ?? []).find((e) => e.tag === "collapsible_panel" && String(e.header?.title?.content || "").startsWith("⚙️"));
  assert.ok(panel, "panel exists");
  const out = [];
  for (const el of panel.elements ?? []) {
    if (el.tag === "select_static") out.push(el);
    if (el.tag === "column_set") for (const col of el.columns ?? []) for (const sub of col.elements ?? []) if (sub.tag === "select_static") out.push(sub);
  }
  return out;
}

test("buildSettingsPanel: five named select_static elements with grouped layout", () => {
  const card = buildSettingsPanel({ catalog, workspaces, permissions, defaultPermission: "workspace-write" });
  assert.equal(card.tag, "collapsible_panel");
  assert.equal(card.expanded, false, "panel collapsed by default");
  const selects = panelSelects(card);
  assert.deepEqual(selects.map((s) => s.name), ["conversation", "model", "effort", "workspace", "permission"], "grouped row order");
  const conversation = selects.find((s) => s.name === "conversation");
  assert.ok(conversation.options.some((o) => o.value === "__new_conversation__"), "conversation list offers 新对话");
  assert.ok(conversation.options[0].value === "__new_conversation__", "conversation list starts with 新对话");
  assert.equal(conversation.initial_option, "__new_conversation__", "no sessions in args → initial falls back to 新对话");
  const withSessions = buildSettingsPanel({
    catalog, workspaces, permissions, defaultPermission: "workspace-write",
    chatSessions: [{ sessionId: "session-a", title: "调试问题" }, { sessionId: "session-b", title: "写脚本" }],
    currentSessionId: "session-b",
  });
  const conv = panelSelects(withSessions).find((s) => s.name === "conversation");
  assert.ok(conv.options.some((o) => o.value === "session-a" && /调试问题/.test(o.text.content)), "session options carry real titles");
  assert.equal(conv.initial_option, "session-b", "current binding is the initial option");
  assert.ok(conv.options.some((o) => /📍/.test(o.text.content)), "current session is visually marked");
  assert.ok(panelSelects(withSessions).every((s) => Array.isArray(s.options) && s.options.length > 0), "no empty options selects");
  assert.ok(selects.every((s) => s.behaviors?.[0]?.type === "callback"), "every select carries a callback behavior (official-recommended custom回传参数)");
  assert.ok(selects.every((s) => Array.isArray(s.options) && s.options.length > 0), "no empty options selects");
  const workspace = selects.find((s) => s.name === "workspace");
  const model = selects.find((s) => s.name === "model");
  const effort = selects.find((s) => s.name === "effort");
  const permission = selects.find((s) => s.name === "permission");
  assert.ok(workspace.options.some((o) => o.value === "ws-b"), "workspace options list the registry");
  assert.ok(model.options.some((o) => o.value === "kimi:k3.1-pro"), "model value = provider:model");
  assert.ok(model.options[0].value === "__default__", "model list starts with 跟随 DSH 默认");
  assert.ok(effort.options.some((o) => o.value === "high"), "effort options follow the model");
  assert.ok(permission.options.some((o) => o.value === "follow-dsh"), "explicit follow-dsh option offered");
});

test("buildSettingsPanel: current values become initial_option", () => {
  const card = buildSettingsPanel({
    catalog, workspaces, permissions, defaultPermission: "workspace-write",
    current: { workspaceId: "ws-b", provider: "kimi", model: "k3.1-pro", reasoningEffort: "high", permission: "read-only" },
  });
  const selects = panelSelects(card);
  assert.equal(selects.find((s) => s.name === "workspace").initial_option, "ws-b");
  assert.equal(selects.find((s) => s.name === "model").initial_option, "kimi:k3.1-pro");
  assert.equal(selects.find((s) => s.name === "effort").initial_option, "high");
  assert.equal(selects.find((s) => s.name === "permission").initial_option, "read-only");
});

test("buildSettingsPanel: pending permission shows confirm hint", () => {
  const card = buildSettingsPanel({ catalog, workspaces, permissions, hasPendingPermission: true });
  assert.match(JSON.stringify(card.elements), /确认/);
});

test("modelOptions flattens provider groups; effortOptions follow the current model", () => {
  const opts = modelOptions(catalog);
  assert.deepEqual(opts, [
    { label: "Kimi · K3.1 Pro", value: "kimi:k3.1-pro" },
    { label: "Kimi · K3.1 Mini", value: "kimi:k3.1-mini" },
  ]);
  const efforts = effortOptions("kimi:k3.1-pro", catalog);
  assert.deepEqual(efforts.map((e) => e.value), ["__default__", "low", "high"]);
  assert.deepEqual(currentModelValue({ provider: "kimi", model: "k3.1-pro" }, catalog), "kimi:k3.1-pro");
  assert.deepEqual(currentModelValue(undefined, catalog), "kimi:k3.1-pro", "default route is the current route");
});

// ============ apply 集成（cardAction 流程） ============

async function makeSettingsHarness({ ownedPerChat = true, accessMode = "app", senderAllowlist = [], resolveAgentReturnsAgent = false, catalog: catalogOverride, defaultPermission = "workspace-write", persistFails = false, failCreatesFrom = 0, failSessionCreates = false, failSessionCreatesFrom = 1, mutateFails = false, failCardSends = false, historySessions = [], historyTitleOf = (sid) => sid, configOverride = {}, mutateDelayMs = 0 } = {}) {
  const calls = { sends: [], cards: [], selects: [], presetSets: [], disposes: [], followups: [], resolveSessions: [], registered: [], updates: [], creates: [], sessionCreates: [], boots: 0, configEditorEdits: 0, configMutations: [], mutateInFlight: 0, mutateMaxInFlight: 0, createSeq: 0, prepended: [] };
  // per-chat 状态文件（一等公民维度的持久化落点）——插件经 CONNECT_LARK_SESSION_MAP 指向这里
  const stateFile = makeStateFile();
  process.env.CONNECT_LARK_SESSION_MAP = stateFile.file;
  const readState = () => fs.readFileSync(stateFile.file, "utf8");
  // 一等公民改造后：卡片切换【不再】写插件配置（configEditor），而是写会话投影 + per-chat 状态文件。
  // configEditor spy 只用于断言「确实没有触碰配置」；persistFails → 让 agent 创建失败以模拟投影写失败。
  const failAgentCreate = persistFails;
  const channelHandlers = new Map();
  const handlers = new Map();
  const agent = {
    session: { id: "session-test" },
    followup(message) { calls.followups.push(message); },
    model: { select(sel) { calls.selects.push(sel); } },
    ctx: { tools: { register(tool) { calls.registered.push(tool); } } },
  };
  const createHandle = { dispose: async () => { calls.disposes.push(1); } };
  // 活着的 agent 注册表（按 sessionId），与宿主 AgentRegistry 同形。
  const liveAgents = new Map();
  let disposer;
  let fiberListeners = [];
  const ctx = {
    logger: { info: (m) => console.log("[info]", m), warn: (m) => console.log("[warn]", m), error: (m) => console.log("[error]", m) },
    credentials: { resolve: async () => ({ value: "test-secret" }) },
    // 模拟 cordis fiber 语义：每次 apply = 新 fiber，fiber 内注册的监听器随
    // 插件卸载（disposer）自动清理（真实 cordis 语义：EventsService 监听器
    // 随 owning fiber dispose）——否则 mock 里会逐代累积（审查 P2-7 实测发现）。
    effect(fn) {
      fiberListeners = [];
      const prev = disposer;
      disposer = () => { try { prev?.(); } catch { /* noop */ } for (const u of fiberListeners) try { u(); } catch { /* noop */ } fiberListeners = []; };
      fn();
    },
    on(name, fn, options) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name).add(fn);
      // 记录 prepend 选项（waterfall 顺序语义）——供测试断言
      if (options && typeof options === "object" && options.prepend) {
        calls.prepended.push(name);
      }
      const unsub = () => handlers.get(name)?.delete(fn);
      fiberListeners.push(unsub);
      return unsub;
    },
    sessionController: {
      resolveAgent: async (sid) => { calls.resolveSessions.push(sid); return resolveAgentReturnsAgent ? { agent } : {}; },
      cancel: async () => {},
      // P4：历史会话列表 / 新会话创建（mock 默认返回空列表 / 生成确定性 id）
      // 动态列表：historySessions + 本次测试中 create 出的会话。宿主的 blank 标记
      // = 会话是否有过消息：测试里第一个 create 是承载 m1 消息的确定性会话（非 blank），
      // 其余（新对话/工作区切换产生）在无后续消息时为 blank——与生产路径一致。
      list: async () => ({ items: [...(historySessions ?? []), ...calls.sessionCreates.map((s, i) => ({ sessionId: s.sessionId, title: "", cwd: s.cwd ?? "", updatedAt: Date.now(), blank: i > 0 }))] }),
      create: async (req) => { calls.sessionCreates.push(req); if (failSessionCreates && calls.sessionCreates.length >= failSessionCreatesFrom) throw new Error("simulated session-create failure"); return { sessionId: "host-uuid-" + (++calls.createSeq) }; },
      rename: async () => {},
    },
    // 新代 API（DSH >= 0.2.3-alpha.4）：目录在 modelController.catalog。主链路 mock
    // 走新 API；旧代（sessionController.modelCatalog）回退由 apply.test.mjs 的
    // 旧式 mock 与 test/compat.test.mjs 覆盖。
    modelController: { catalog: async () => catalogOverride ?? catalog },
    workspaceRegistry: { list: () => workspaces },
    agents: {
      // 与宿主注册表同形：按 sessionId 返回活着的 agent（找不到才是 undefined），
      // 否则卡片热应用会在回合中途凭空造一个 agent（真机上不存在这个问题）。
      get: (sid) => (ownedPerChat ? liveAgents.get(sid) : agent),
      create: async (opts) => { calls.creates.push(opts); if (failAgentCreate && calls.creates.length >= failCreatesFrom) throw new Error("simulated session-create failure"); liveAgents.set(opts.sessionId, agent); return { agent, dispose: createHandle.dispose }; },
      resume: async (opts) => { calls.creates.push(opts); if (failAgentCreate && calls.creates.length >= failCreatesFrom) throw new Error("simulated session-resume failure"); liveAgents.set(opts.resumeSessionId, agent); return { agent, dispose: createHandle.dispose }; },
    },
    permissionPresets: (() => {
      const perSession = new Map();
      return {
        set(session, name) { calls.presetSets.push({ session, name }); perSession.set(session, name); },
        current(session) { return perSession.get(session) || defaultPermission; },
        catalog: () => ({ options: permissions, defaultPreset: defaultPermission }),
      };
    })(),
    attachments: { saveImages: async () => [{ id: "img-1" }] },
    llm: { resolveModelInfo: async () => ({ inputModalities: ["text"], reasoning: { efforts: [{ id: "low", name: "低" }, { id: "high", name: "高" }], defaultEffort: "low" } }) },
    // 一等公民改造后：configEditor 只用于断言「插件确实没碰配置」——真调 edit 就计数 + 抛错
    get(key) {
      if (key === "sessionQuery") {
        return {
          // 冷读会话标题（真机 root cause：rc.2 的 sessionListMetadata 只有 {blank, lastPromptAt}）
          readSession: async (sid) => ({
            events: [{ type: "session/title", data: { title: historyTitleOf(sid) } }],
          }),
        };
      }
      if (key === "profileContext") return { dir: stateFile.dir };
      if (key === "settings") {
        // 卡片与 Web 设置页共用的唯一配置保存路径（宿主 settings 服务）。
        return {
          async mutate(ns, ops) {
            if (mutateFails) throw new Error("simulated config-save failure");
            calls.mutateInFlight++;
            calls.mutateMaxInFlight = Math.max(calls.mutateMaxInFlight, calls.mutateInFlight);
            if (mutateDelayMs) await new Promise((r) => setTimeout(r, mutateDelayMs));
            calls.configMutations.push({ ns, ops });
            // 落盘模拟：宿主把新值并回 profile patch → loader 热更新（volatile）
            // → 插件重新读取配置快照。emit 触发插件的 volatile-update 监听器。
            const paths = [];
            for (const op of ops) {
              if (op.op !== "set") continue;
              const field = op.path[0];
              if (op.value === undefined) delete config[field];
              else config[field] = op.value;
              paths.push([field]);
            }
            emit("loader/volatile-update", paths);
            calls.mutateInFlight--;
          },
        };
      }
      if (key === "configEditor") {
        return {
          async edit() {
            calls.configEditorEdits++;
            throw new Error("configEditor.edit must NOT be called (cards write through the host settings service)");
          },
        };
      }
      return undefined;
    },
    fiber: { entry: { options: { id: "connect-lark", name: "@oh-summy/connect-lark" } } },
  };
  const config = {
    appId: "cli_test", appSecretRef: "CONNECT_LARK_TEST", defaultPath: "", openId: "",
    accessMode,
    domain: "feishu", requireMention: true,
    agentOwnership: ownedPerChat ? "owned-per-chat" : "attach-gui",
    attachSessionId: "session-test", provider: "", model: "", permissionPreset: "",
    senderAllowlist, groupAllowlist: [], thinkingPolicy: "cot-visible",
    ...configOverride,
  };
  globalThis.__connectLarkTestChannel = {
    create() {
      return {
        async connect() {},
        async disconnect() {},
        on(name, fn) { channelHandlers.set(name, fn); return () => channelHandlers.delete(name); },
        async send(chatId, input) { if (failCardSends && input?.card) throw new Error("simulated card send failure"); calls.sends.push({ chatId, input }); return { messageId: "msg-" + calls.sends.length }; },
        async updateCard(messageId, card) { calls.updates.push({ messageId, card }); },
        async stream(chatId, input) {
          const controller = { async update(card) { calls.cards.push(card); } };
          await input.card.producer(controller);
        },
        rawClient: { contact: { v3: { user: { findByDepartment: async () => ({ code: 0, data: { items: [] } }) } } } },
      };
    },
  };
  const emit = (name, ...args) => { let last; for (const fn of handlers.get(name) ?? []) last = fn(...args); return last; };
  const { apply } = await import("../lib/index.mjs");
  apply(ctx, config);
  await settle();
  // 模拟 DSH 重启：dispose + 重新 apply → 插件从 per-chat 状态文件重新 load（真机路径：重启不丢）
  const reloadPlugin = async () => {
    await disposer?.();
    disposer = undefined;
    calls.boots++;
    apply(ctx, config);
    await settle();
  };
  return {
    calls, agent, config,
    clearLiveAgents: () => { liveAgents.clear(); },
    // 直接暴露注册表 map：测试可精确删除某个 sessionId（模拟宿主侧销毁/替换，Issue #96）
    liveAgents,
    reloadPlugin,
    // 等 per-chat 状态文件落地（applyDimState 同步写，但保险起见轮询）
    async waitForState(match) {
      for (let i = 0; i < 60; i++) {
        if (readState().includes(match)) return true;
        await settle();
      }
      return false;
    },
    readState,
    // 监听器计数（HMR 泄漏回归断言用）：cordis handlers 各 Set 总数 + channel handlers
    handlerCount: () => { let n = channelHandlers.size; for (const [, s] of handlers) n += s.size; return n; },
    handlerNames: () => [...handlers.entries()].map(([k, s]) => [k, s.size]),
    emitApproval: (payload, next) => { let last; for (const fn of handlers.get("approval/request") ?? []) last = fn(payload, next); return last; },
    cardAction: async (evt) => {
      console.log("[probe]", new Date().toISOString().slice(11, 23), "cardAction called:", JSON.stringify(evt.action));
      const fn = channelHandlers.get("cardAction");
      if (typeof fn !== "function") { console.log("[probe]", "cardAction handler MISSING"); return undefined; }
      const t0 = Date.now();
      const result = await fn(evt);
      console.log("[probe]", new Date().toISOString().slice(11, 23), "cardAction resolved in", Date.now() - t0, "ms");
      return result;
    },
    message: async (msg) => {
      const fn = channelHandlers.get("message");
      if (typeof fn !== "function") { console.log("[probe]", "message handler MISSING"); return; }
      return fn(msg);
    },
    emit,
    async endTurn() {
      const sid = calls.resolveSessions.at(-1) ?? "session-test";
      emit("session/event", { id: sid }, { type: "turn/end" });
      await settle();
    },
    async dispose() { await disposer?.(); delete globalThis.__connectLarkTestChannel; delete process.env.CONNECT_LARK_SESSION_MAP; },
  };
}

test("apply: model select rebuilds the reply card in place (no separate card)", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn(); // 终稿卡片（含内嵌设置面板）已构建并存入 lastReplyCards
    const before = h.calls.cards.at(-1);
    const panelBefore = before.body.elements.find((e) => e.tag === "collapsible_panel" && String(e.header?.title?.content || "").startsWith("⚙️"));
    assert.ok(panelBefore, "finished reply card embeds the settings panel");
    const beforeSelects = [];
    for (const el of panelBefore.elements) {
      if (el.tag === "column_set") for (const col of el.columns ?? []) for (const sub of col.elements ?? []) if (sub.tag === "select_static") beforeSelects.push(sub);
      if (el.tag === "select_static") beforeSelects.push(sub);
    }
    assert.equal(beforeSelects.length, 5, "panel carries the five selects (conversation + four nested in column groups)");

    // 从回复卡内嵌面板选模型 → 就地重建同一张卡（不弹新卡）
    // 回归锁定（真机 bug 2026-11-14）：CardKit 2.0 select_static 回调可能不带 action.name——
    // behaviors 自定义回传参数 { value: 控件名 } 必须兜底识别
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { option: "kimi:k3.1-pro", value: { value: "model" } } });
    assert.ok(resp.toast, "immediate toast returned");
    assert.match(resp.toast.content, /模型已切换/, "A→B switch toast");
    assert.match(resp.toast.content, /跟随 DSH 默认 → Kimi · K3.1 Pro/);
    await settle();
    assert.ok(!h.calls.sends.some((s) => s.input && s.input.card), "no separate card message sent");
  } finally { await h.dispose(); }
});

test("apply: attach-gui finished reply card has no settings panel (P0-1)", async () => {
  const h = await makeSettingsHarness({ ownedPerChat: false });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    const finalCard = h.calls.cards.at(-1);
    const json = JSON.stringify(finalCard);
    assert.ok(!json.includes("快捷设置"), "no settings panel in attach-gui");
    assert.match(json, /attach-gui/, "status line explains why");
  } finally { await h.dispose(); }
});

test("apply: model select writes the PLUGIN CONFIG (same path as the Web settings page)", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    // 选模型 → 写插件配置（宿主 settings 服务，Web 设置页同一路径）+ 会话投影
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-pro" } });
    assert.ok(resp.toast, "immediate toast returned");
    assert.match(resp.toast.content, /插件配置/, "toast says the change landed in the plugin config");
    await settle();
    // 卡片写的是插件配置本身（namespace = connect-lark），不是 per-chat 私有状态
    const mutation = h.calls.configMutations.at(-1);
    assert.ok(mutation, "card selection wrote the plugin config");
    assert.equal(mutation.ns, "connect-lark", "same namespace as the Web settings page");
    assert.deepEqual(
      mutation.ops.map((op) => op.path[0]).sort(),
      ["model", "provider", "reasoningEffort"],
      "model selection writes provider/model/effort into the plugin config",
    );
    assert.equal(h.calls.configEditorEdits, 0, "configEditor.edit never used (cards go through the host settings service)");
    await settle();
    assert.ok(h.calls.selects.some((s) => s.provider === "kimi" && s.model === "k3.1-pro"), "agent.model.select wrote the session projection");
    // per-chat 状态文件只记会话绑定，不再存模型
    assert.doesNotMatch(h.readState(), /"provider"|"model"|"permissionPreset"/, "per-chat state holds session binding only");
  } finally { await h.dispose(); }
});

test("apply: workspace switch updates defaultPath, disposes old handle, rebuilds on next turn", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    h.calls.disposes.length = 0;
    // 切工作区 → 修改插件配置 defaultPath（与 Web 设置页同一份）+ 就地重建回复卡
    // 切换记录由 applyDimension 以卡片消息发送（不再回 toast）
    await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "workspace", option: "ws-b" } });
    await settle();
    const mutation = h.calls.configMutations.at(-1);
    assert.ok(mutation, "workspace switch wrote the plugin config");
    assert.equal(mutation.ns, "connect-lark");
    assert.deepEqual(mutation.ops, [{ op: "set", path: ["defaultPath"], value: "/tmp/b" }], "defaultPath written to the plugin config");
    await settle();
    const notice = h.calls.sends.find((s) => s.input?.card && String(s.input.card.header?.title?.content || "").includes("已切换工作区"));
    assert.ok(notice, "workspace switch card sent");
    assert.ok(notice.input.card.body.elements.some((e) => e.tag === "select_static"), "switch card embeds the conversation dropdown");
    // 下一条消息：旧 handle 被 dispose，重建（idle 路径）；新会话出身 = 新工作区
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m2", content: "next" });
    await h.endTurn();
    assert.equal(h.calls.disposes.length, 1, "old handle disposed on workspace switch (idle path)");
    assert.equal(h.calls.creates.at(-1).meta.cwd, "/tmp/b", "fresh session born in the new workspace");
  } finally { await h.dispose(); }
});

test("apply: fast path falls through to re-create when the registry no longer holds the agent (Issue #96)", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    assert.equal(h.calls.creates.length, 1);
    const sid = h.calls.creates[0].sessionId;
    // 模拟宿主侧销毁/替换：注册表里该会话已经拿不到这个 agent
    h.liveAgents.delete(sid);
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m2", content: "again" });
    await h.endTurn();
    assert.equal(h.calls.creates.length, 2, "registry mismatch must not blindly reuse the stale slot agent");
    assert.equal(h.calls.creates.at(-1).sessionId, sid, "re-create targets the same expected session id");
  } finally { await h.dispose(); }
});

test("apply: high permission requires confirm from the initiator only (P1-3)", async () => {
  const h = await makeSettingsHarness();
  try {
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "permission", option: "danger-full-access" } });
    assert.equal(resp.toast.type, "warning", "pending confirm toast");
    assert.match(resp.toast.content, /确认/);
    // 他人回复「确认」→ 不应用
    await h.message({ chatId: "oc-1", senderId: "ou-2", chatType: "p2p", messageId: "m-x", content: "确认" });
    await settle();
    assert.equal(h.calls.presetSets.length, 0, "non-initiator confirm ignored");
    // 发起人回复「确认」→ 写插件配置 + 回执
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m-y", content: "确认" });
    await settle();
    assert.match(JSON.stringify(h.calls.sends), /已应用权限/);
    const mutation = h.calls.configMutations.at(-1);
    assert.ok(mutation, "confirmed permission wrote the plugin config");
    assert.deepEqual(mutation.ops, [{ op: "set", path: ["permissionPreset"], value: "danger-full-access" }], "permissionPreset written to the plugin config");
    // 下一轮 createOrResumeAgent 把配置里的 permission 设到会话
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m3", content: "go" });
    assert.ok(h.calls.presetSets.length >= 1, "permission applied to session on next run");
    assert.equal(h.calls.presetSets.at(-1).name, "danger-full-access", "the configured permission reached the session");
  } finally { await h.dispose(); }
});

test("apply: running-turn card action hot-applies without disturbing the turn (P0-2)", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    const createsBefore = h.calls.creates.length;
    // m1 进行中（未 turn/end）：点模型 → 热应用（fiber.update 立即提交，无重连）
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-pro" } });
    assert.match(resp.toast.content, /已切换/, "immediate A→B toast");
    await settle();
    const mutation = h.calls.configMutations.at(-1);
    assert.ok(mutation, "choice written to the plugin config");
    assert.deepEqual(mutation.ops.map((op) => op.path[0]).sort(), ["model", "provider", "reasoningEffort"], "model selection written to the plugin config");
    assert.equal(h.calls.creates.length, createsBefore, "in-flight turn untouched (no new agent mid-turn)");
    // turn/end 后下一条消息 → resolveAgent 指纹检测 → 新 agent 用新模型
    await h.endTurn();
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m2", content: "next" });
    await h.endTurn();
    assert.ok(h.calls.selects.some((s) => s.provider === "kimi" && s.model === "k3.1-pro"), "new model reached the session via projection");
    // 模型来自插件配置（与 Web 设置页同一份）：新会话按它创建，agentOptions 带着它。
    assert.equal(h.calls.creates.at(-1).agentOptions?.provider, "kimi", "the configured provider reaches the session");
    assert.equal(h.calls.creates.at(-1).agentOptions?.model, "k3.1-pro", "the configured model reaches the session");
  } finally { await h.dispose(); }
});

test("apply: changing model clears a stale effort (DSH may reject unsupported effort)", async () => {
  const catalog2 = {
    default: { provider: "kimi", model: "k3.1-pro" },
    groups: [{
      id: "kimi", name: "Kimi",
      models: [
        { id: "k3.1-pro", name: "K3.1 Pro", reasoning: { efforts: [{ id: "low", name: "低" }, { id: "high", name: "高" }], defaultEffort: "low" } },
        { id: "k3.1-mini", name: "K3.1 Mini" },
      ],
    }],
  };
  const h = await makeSettingsHarness({ catalog: catalog2 });
  try {
    await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-pro" } });
    await h.cardAction({ chatId: "oc-1", messageId: "card-2", operator: { openId: "ou-1" }, action: { name: "effort", option: "high" } });
    // 换模型 B（无 efforts）→ effort 应被清除，不留残留
    await h.cardAction({ chatId: "oc-1", messageId: "card-3", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-mini" } });
    await settle();
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    const mutation = h.calls.configMutations.at(-1);
    assert.ok(mutation, "model switch wrote the plugin config");
    const ops = Object.fromEntries(mutation.ops.map((op) => [op.path[0], op.value]));
    assert.equal(ops.model, "k3.1-mini", "model switch recorded in the plugin config");
    assert.ok(!("reasoningEffort" in ops) || ops.reasoningEffort === undefined, "stale effort cleared on model change (no leftover effort for k3.1-mini)");
    await h.reloadPlugin();
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m2", content: "next" });
    await h.endTurn();
    // 会话不变（同一工作区 → 同一会话），模型经会话投影更新（配置即事实源）
    assert.ok(h.calls.selects.some((s) => s.model === "k3.1-mini" && !s.reasoningEffort), "no stale effort carried via the session projection");
  } finally { await h.dispose(); }
});

test("apply: selecting a normal permission cancels a pending high-permission confirm", async () => {
  const h = await makeSettingsHarness();
  try {
    // 高权限 → pending
    await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "permission", option: "danger-full-access" } });
    // 改选普通权限 → pending 清除 + 配置立即更新为 read-only
    await h.cardAction({ chatId: "oc-1", messageId: "card-2", operator: { openId: "ou-1" }, action: { name: "permission", option: "read-only" } });
    await settle();
    const mutation = h.calls.configMutations.at(-1);
    assert.ok(mutation, "permission written to the plugin config");
    assert.deepEqual(mutation.ops, [{ op: "set", path: ["permissionPreset"], value: "read-only" }], "read-only written to the plugin config");
    // 发起人回复「确认」→ 无 pending，不应用
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "确认" });
    await settle();
    assert.match(JSON.stringify(h.calls.sends), /没有待确认的设置/);
    // 下一轮：应用的是 read-only 而非 danger-full-access
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m2", content: "go" });
    await h.endTurn();
    assert.ok(h.calls.presetSets.length >= 1);
    assert.equal(h.calls.presetSets.at(-1).name, "read-only", "the configured preset reached the session");
    assert.ok(h.calls.presetSets.every((p) => p.name === "read-only"), "the cancelled high-permission preset was never applied");
  } finally { await h.dispose(); }
});

test("apply: explicit follow-dsh saves follow-dsh and does not override an existing session permission", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m0", content: "warm up" });
    await h.endTurn();
    h.calls.presetSets.length = 0;
    await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "permission", option: "follow-dsh" } });
    await settle();
    const mutation = h.calls.configMutations.at(-1);
    assert.ok(mutation, "follow-dsh written to the plugin config");
    assert.deepEqual(mutation.ops, [{ op: "set", path: ["permissionPreset"], value: "follow-dsh" }], "follow-dsh is an explicit sentinel, not catalog default");
    assert.equal(h.calls.presetSets.length, 0, "follow-dsh never calls permissionPresets.set on an existing live session");
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "go" });
    await h.endTurn();
    assert.equal(h.calls.presetSets.length, 0, "subsequent turns under follow-dsh also leave session permission untouched");
  } finally { await h.dispose(); }
});

test("P2-3 review: follow-dsh on a bound non-live session whose permission cannot be verified asks for confirmation", async () => {
  const sid = "persisted-cold-session";
  const h = await makeSettingsHarness({
    defaultPermission: "workspace-write",
    historySessions: [{ sessionId: sid, title: "冷持久会话", cwd: process.cwd(), updatedAt: Date.now(), blank: false }],
  });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m0", content: "warm up" });
    await h.endTurn();
    // 通过「对话」下拉绑定到一个已持久化、但当前未在运行（无 live agent）的会话
    await h.cardAction({ chatId: "oc-1", messageId: "card-cold", operator: { openId: "ou-1" }, action: { name: "conversation", option: sid } });
    await settle();
    assert.match(h.readState(), new RegExp(sid), "chat state bound to cold persisted session id");
    h.calls.configMutations.length = 0;

    // 直接选 follow-dsh：因无法确认该非运行会话的真实权限（不能用 catalog 默认冒充），必须走确认
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-cold-2", operator: { openId: "ou-1" }, action: { name: "permission", option: "follow-dsh" } });
    assert.equal(resp.toast.type, "warning", "unverifiable cold session permission cannot silently bypass confirmation");
    assert.equal(h.calls.configMutations.length, 0, "not applied before confirmation");
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m-confirm", content: "确认" });
    await settle();
    assert.ok(h.calls.configMutations.some((m) => m.ops.some((op) => op.path[0] === "permissionPreset" && op.value === "follow-dsh")), "initiator confirm writes follow-dsh");
  } finally { await h.dispose(); }
});

test("P2-3 default deterministic session (no explicit chatState.sessionId): follow-dsh without live agent still confirms", async () => {
  const h = await makeSettingsHarness({ configOverride: { permissionPreset: "workspace-write" } });
  try {
    await h.message({ chatId: "oc-default-cold", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hi" });
    await h.endTurn();
    // 模拟宿主重启/slot 淘汰后：清空内存 slot 与 agent 注册表，但默认会话在宿主已持久化（未显式写 chatState.sessionId）
    h.calls.disposes.length = 0;
    h.clearLiveAgents(); // 宿主重启后内存 AgentRegistry 为空
    await h.reloadPlugin();
    assert.doesNotMatch(h.readState(), /"sessionId"/, "默认确定性会话不在 chatState 中显式记录 sessionId");
    h.calls.configMutations.length = 0;

    const resp = await h.cardAction({ chatId: "oc-default-cold", messageId: "card-def-1", operator: { openId: "ou-1" }, action: { name: "permission", option: "follow-dsh" } });
    assert.equal(resp.toast.type, "warning", "默认确定性会话在无 live 权限读数时选 follow-dsh 也须确认，不能拿 catalog 默认冒充");
    assert.equal(h.calls.configMutations.length, 0, "未确认前不改配置");
  } finally { await h.dispose(); }
});

test("P1-1 regression: Web hot-changed permission applies on live slot fast-path reuse (#34)", async () => {
  // 宿主默认 danger-full-access + 插件 follow-dsh：会话真实权限是 danger（最危险起始态）
  const h = await makeSettingsHarness({ defaultPermission: "danger-full-access", configOverride: { permissionPreset: "follow-dsh" } });
  try {
    // 第 1 回合：follow-dsh 下建立 live slot，不调用 set
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "first" });
    await h.endTurn();
    assert.equal(h.calls.presetSets.length, 0, "follow-dsh first turn never overrides permission");
    const resolveCountBefore = h.calls.resolveSessions.length;
    h.calls.presetSets.length = 0;

    // 模拟用户在 Web 设置页把权限改为安全默认（""，而非卡片点击）→ 触发 loader/volatile-update 热更新
    delete h.config.permissionPreset;
    h.emit("loader/volatile-update", [["permissionPreset"]]);
    await settle();

    // 第 2 回合：slot 仍活着，走快路径复用 existing.agent（不经过 createOrResumeAgent）
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m2", content: "second" });
    await h.endTurn();
    assert.equal(h.calls.resolveSessions.length, resolveCountBefore, "确实走的是 live slot 快路径而非重建会话");
    assert.ok(h.calls.presetSets.some((p) => p.name === "workspace-write"), "live slot 快路径同样把会话收窄到 workspace-write");

    // 再改回显式 follow-dsh：快路径同样尊重「不覆盖会话权限」
    h.config.permissionPreset = "follow-dsh";
    h.emit("loader/volatile-update", [["permissionPreset"]]);
    await settle();
    h.calls.presetSets.length = 0;
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m3", content: "third" });
    await h.endTurn();
    assert.equal(h.calls.presetSets.length, 0, "follow-dsh 下 live slot 快路径也不覆盖会话权限");
  } finally { await h.dispose(); }
});

test("buildSettingsPanel: empty permission catalog still yields a selectable option", () => {
  const card = buildSettingsPanel({ catalog, workspaces, permissions: [], defaultPermission: "" });
  const perm = panelSelects(card).find((s) => s.name === "permission");
  assert.ok(perm.options.length > 0, "permission select must never be empty (Feishu rejects empty options)");
});

test("apply: effort options follow the model just selected (not the previous one)", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    // 选 MiniMax（其 catalog 档位为 low/medium/high）→ 面板就地更新，强度档位跟随新模型
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-mini" } });
    assert.ok(resp.card, "model select updates the card in place");
    const panel = resp.card.data.body.elements.find((e) => e.tag === "collapsible_panel" && String(e.header?.title?.content || "").startsWith("⚙️"));
    const selects = panel.elements
      .filter((e) => e.tag === "column_set").flatMap((cs) => (cs.columns ?? []).flatMap((c) => c.elements ?? []))
      .filter((e) => e.tag === "select_static");
    const effort = selects.find((e) => e.name === "effort");
    const values = effort.options.map((o) => o.value);
    assert.ok(values.includes("__default__"), "default option present");
    // k3.1-mini 在 catalog 里没有 reasoning.efforts → 只有默认档；k3.1-pro 才有 low/high
    assert.deepEqual(values, ["__default__"], "effort options belong to the newly selected model");
    const model = selects.find((e) => e.name === "model");
    assert.equal(model.initial_option, "kimi:k3.1-mini", "model select reflects the new model");
  } finally { await h.dispose(); }
});

test("apply: effort not supported by the current model is rejected", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    // 当前模型 kimi:k3.1-pro 支持 low/high；"max" 不支持 → 拒绝
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "effort", option: "max" } });
    assert.equal(resp.toast.type, "error");
    assert.match(resp.toast.content, /不支持/);
  } finally { await h.dispose(); }
});

test("apply: follow-dsh still requires confirmation when current(session) is danger even if catalog default is safe (#34)", async () => {
  const h = await makeSettingsHarness({ defaultPermission: "workspace-write", configOverride: { permissionPreset: "danger-full-access" } });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    h.calls.presetSets.length = 0;
    // 当前会话实际是 danger-full-access（来自既有配置），选 follow-dsh 不能因为「跟随」就绕过二次确认
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "permission", option: "follow-dsh" } });
    assert.equal(resp.toast.type, "warning", "follow-dsh resolving to current(session)=danger needs confirmation");
    assert.match(resp.toast.content, /确认/);
    // 他人回复「确认」不生效
    await h.message({ chatId: "oc-1", senderId: "ou-other", chatType: "p2p", messageId: "m2", content: "确认" });
    await settle();
    assert.equal(h.calls.configMutations.filter((m) => m.ops.some((op) => op.path[0] === "permissionPreset" && op.value === "follow-dsh")).length, 0);
    // 发起人确认后才写入 follow-dsh
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m3", content: "确认" });
    await settle();
    assert.ok(h.calls.configMutations.some((m) => m.ops.some((op) => op.path[0] === "permissionPreset" && op.value === "follow-dsh")), "initiator confirm persists follow-dsh");
  } finally { await h.dispose(); }
});

test("apply: a failed session projection is reported as saved-config + failed-switch (P1-4)", async () => {
  // 目标会话必须是非空的已存在会话——空会话会跳过投影（配置在创建时本就会带上）
  const { cwdTag } = await import("../lib/index.mjs");
  const det = "connect-lark:oc-1" + cwdTag(process.cwd());
  const h = await makeSettingsHarness({
    persistFails: true,
    failCreatesFrom: 1, // 首条消息的 create 成功（refresh 有数据、会话非空），卡片投影的 create 失败
    historySessions: [{ sessionId: det, title: "", cwd: process.cwd(), updatedAt: 1, blank: false }],
  });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-pro" } });
    await settle();
    // 配置保存成功 + 会话投影失败：必须如实区分，不能笼统说「设置未生效」
    // （真机实证：权限切换被宿主拒绝时配置其实已落盘——持久终端开着不能改 sandbox 模式）。
    const notified = h.calls.sends.some((s) => s.input && typeof s.input.markdown === "string"
      && /已保存到插件配置/.test(s.input.markdown) && /未切换/.test(s.input.markdown));
    assert.ok(notified, "the user is told the config was saved but the live switch failed");
    // 配置本身已写入（settings.mutate 被调用）
    assert.ok(h.calls.configMutations.length > 0, "the config mutation was recorded");
  } finally { await h.dispose(); }
});

test("apply: a failed CONFIG SAVE is reported as not-saved (config write throws)", async () => {
  const h = await makeSettingsHarness({ mutateFails: true });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    // 宿主 settings.mutate 抛错 → 配置保存失败 → 笼统「设置未生效」是对的
    await h.cardAction({ chatId: "oc-1", messageId: "card-2", operator: { openId: "ou-1" }, action: { name: "permission", option: "workspace-write" } });
    await settle();
    const notified = h.calls.sends.some((s) => s.input && typeof s.input.markdown === "string" && /设置未生效/.test(s.input.markdown));
    assert.ok(notified, "config save failure is reported as not-saved");
    assert.ok(h.calls.sends.every((s) => !(typeof s.input?.markdown === "string" && /已保存到插件配置/.test(s.input.markdown))),
      "no saved-config claim when the write itself failed");
  } finally { await h.dispose(); }
});

test("apply: settings in one chat never touch another chat's card (P1-1)", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-a", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello A" });
    await h.endTurn();
    await h.message({ chatId: "oc-b", senderId: "ou-1", chatType: "p2p", messageId: "m2", content: "hello B" });
    await h.endTurn();
    const cardB = h.calls.cards.at(-1);
    const before = JSON.stringify(cardB);
    // 在 A 聊天操作 → B 的卡片不得变化
    await h.cardAction({ chatId: "oc-a", messageId: "card-a", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-pro" } });
    await settle();
    assert.equal(JSON.stringify(cardB), before, "chat B's stored card is untouched");
  } finally { await h.dispose(); }
});

test("buildSettingsPanel: initial_option is only set when it exists in options (P2-6)", () => {
  const card = buildSettingsPanel({
    catalog, workspaces, permissions, defaultPermission: "workspace-write",
    current: { provider: "unknown", model: "not-in-catalog", reasoningEffort: "high" },
  });
  const selects = panelSelects(card);
  for (const s of selects) {
    if (s.initial_option !== undefined) {
      assert.ok(s.options.some((o) => o.value === s.initial_option), "initial_option must exist in options");
    }
  }
});

test("apply: DSH service-layer config is never touched by card settings (P1-6 / P0-1)", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-pro" } });
    await settle();
    assert.equal(h.calls.configEditorEdits, 0, "card settings never write the profile config (host's agent-default-model untouched)");
  } finally { await h.dispose(); }
});

test("apply: the auto preset does not require confirmation (it asks every call)", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    // auto = sandbox 全权 + approval ask（每次调用都审查）→ 比 danger-full-access（never）安全
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "permission", option: "auto" } });
    assert.equal(resp.toast.type, "success", "auto applies without a confirmation step");
    await settle();
    const mutation = h.calls.configMutations.at(-1);
    assert.ok(mutation, "auto wrote the plugin config");
    assert.deepEqual(mutation.ops, [{ op: "set", path: ["permissionPreset"], value: "auto" }], "auto persisted to the plugin config");
  } finally { await h.dispose(); }
});

test("apply: picking an effort right after a model switch validates against the new model", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    // 先切到有档位的模型，紧接着选它的档位——持久化是异步的，
    // 校验必须用「配置 + 待写候选」的合并视图，不能按旧模型误拒
    await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-pro" } });
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-2", operator: { openId: "ou-1" }, action: { name: "effort", option: "high" } });
    assert.equal(resp.toast.type, "success", "effort of the just-selected model is accepted");
    await settle();
    const mutation = h.calls.configMutations.at(-1);
    assert.ok(mutation, "effort wrote the plugin config");
    assert.deepEqual(mutation.ops, [{ op: "set", path: ["reasoningEffort"], value: "high" }], "effort persisted to the plugin config");
  } finally { await h.dispose(); }
});

test("apply: whitelist rejects cardAction in list mode (P1-3 鉴权)", async () => {
  const h = await makeSettingsHarness({ accessMode: "list", senderAllowlist: ["ou-ok"] });
  try {
    const denied = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-bad" }, action: { name: "model", option: "kimi:k3.1-pro" } });
    assert.equal(denied.toast.type, "error");
    assert.match(denied.toast.content, /无权/);
    await settle();
    assert.ok(!h.calls.sends.some((s) => s.input && s.input.card), "no card sent for unauthorized operator");
  } finally { await h.dispose(); }
});

test("apply: feishu_send_media tool delivers images through the current bot", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    assert.equal(h.calls.registered.length, 1, "media tool registered once for the created agent");
    assert.equal(h.calls.registered[0].name, "feishu_send_media");
    const img = "/tmp/cl-test-image.png";
    fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const tool = h.calls.registered[0];
    const result = await tool.execute(
      { path: img, caption: "给你" },
      { agent: { session: { id: h.calls.resolveSessions.at(-1) } } },
    );
    assert.equal(result.ok, true, "tool reports success");
    assert.equal(result.kind, "image");
    const sent = h.calls.sends.find((s) => s.input && s.input.image);
    assert.ok(sent, "image delivered via send({ image })");
    assert.equal(sent.chatId, "oc-1", "sent to the current chat, not another app");
    assert.equal(sent.input.image.source, img);
    const caption = h.calls.sends.filter((s) => s.input && s.input.text);
    assert.ok(caption.at(-1), "caption sent as text message");
    assert.equal(caption.at(-1).input.text, "给你");
  } finally { await h.dispose(); }
});

test("apply: attach-gui agents get no media tool", async () => {
  const h = await makeSettingsHarness({ ownedPerChat: false });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    assert.equal(h.calls.registered.length, 0, "no media tool on the shared GUI agent");
  } finally { await h.dispose(); }
});

test("apply: dedup swallows repeated card actions (60s TTL)", async () => {
  const h = await makeSettingsHarness();
  try {
    const evt = { chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-pro" } };
    const first = await h.cardAction(evt);
    const second = await h.cardAction(evt);
    assert.ok(first, "first applies");
    assert.equal(second, undefined, "same messageId+name+option deduped");
  } finally { await h.dispose(); }
});

test("apply: the reply card shows the PLUGIN-CONFIGURED model, not the DSH default", async () => {
  // 真机回归（2026-11-17）：插件配置里选了 Agnes，卡片却显示 DeepSeek——
  // 因为配置从未传给会话、卡片又另存了一份 per-chat 状态。
  const h = await makeSettingsHarness({ configOverride: { provider: "kimi", model: "k3.1-pro", reasoningEffort: "high" } });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    const finalCard = h.calls.cards.at(-1);
    const subtitle = String(finalCard.header?.subtitle?.content || "");
    assert.match(subtitle, /Kimi · K3.1 Pro/, "card shows the model configured in the plugin config");
    assert.match(subtitle, /高/, "card shows the configured reasoning effort");
    // 新会话按配置里的模型创建（不再是 DSH 默认模型）
    assert.ok(h.calls.creates.length > 0, "a session was created");
    const opts = h.calls.creates.at(-1);
    assert.equal(opts.agentOptions?.provider, "kimi", "session created with the configured provider");
    assert.equal(opts.agentOptions?.model, "k3.1-pro", "session created with the configured model");
    assert.equal(opts.agentOptions?.reasoningEffort, "high", "session created with the configured effort");
  } finally { await h.dispose(); }
});

test("apply: finished reply card carries status line and the inline settings panel", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    // 设置一个 override 让状态行有内容
    await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-pro" } });
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m2", content: "again" });
    await h.endTurn();
    h.calls.cards.length = 0;
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m3", content: "third" });
    await h.endTurn();
    // 终稿卡片：header.subtitle 状态行 + 内嵌「⚙️ 快捷设置」折叠面板（带标签的四个下拉）
    const finalCard = h.calls.cards.at(-1);
    assert.ok(finalCard, "final card produced");
    const subtitle = String(finalCard.header?.subtitle?.content || "");
    assert.match(subtitle, /⚙️/, "status line lives in header subtitle");
    assert.match(subtitle, /Kimi · K3.1 Pro/, "subtitle shows the effective model");
    const panel = finalCard.body.elements.find((e) => e.tag === "collapsible_panel" && String(e.header?.title?.content || "").startsWith("⚙️"));
    assert.ok(panel, "inline settings panel embedded");
    assert.equal(panel.expanded, false, "panel collapsed by default");
    // 分组布局：面板内嵌 column_set（模型+思考强度一组、工作区+权限一组）
    const selects = [];
    for (const el of panel.elements) {
      if (el.tag === "column_set") for (const col of el.columns ?? []) for (const sub of col.elements ?? []) if (sub.tag === "select_static") selects.push(sub);
      if (el.tag === "select_static") selects.push(el);
    }
    assert.deepEqual(selects.map((s) => s.name), ["conversation", "model", "effort", "workspace", "permission"], "grouped row order");
    assert.match(JSON.stringify(panel.elements), /<text_tag color='blue'>模型/, "panel labels present above selects (colored tags)");
    const modelSel = selects.find((s) => s.name === "model");
    assert.equal(modelSel.initial_option, "kimi:k3.1-pro", "panel reflects the override");
    assert.ok(!finalCard.body.elements.some((e) => e.tag === "div" && String(e.text?.content || "").startsWith("⚙️")), "status line no longer inside body");
  } finally { await h.dispose(); }
});

// ============ P5：审批终态 ============

test("buildApprovalCard: carries approve/reject buttons with callId", () => {
  const card = buildApprovalCard("write", "需要写文件", "call-123");
  assert.equal(String(card.header?.title?.content), "审批请求");
  const btns = card.body.elements.filter((e) => e.tag === "button");
  assert.equal(btns.length, 2);
  assert.equal(btns[0].behaviors[0].value.value, "approve:call-123");
  assert.equal(btns[1].behaviors[0].value.value, "reject:call-123");
});

test("buildApprovalFinalCard: terminal state replaces buttons with conclusion text", () => {
  const ok = buildApprovalFinalCard("write", "allowed-once");
  assert.match(String(ok.body.elements[0].text.content), /你已同意/);
  assert.ok(!ok.body.elements.some((e) => e.tag === "button"), "no buttons in final card");
  const rej = buildApprovalFinalCard("write", "rejected");
  assert.match(String(rej.body.elements[0].text.content), /你已拒绝/);
  const cancel = buildApprovalFinalCard("write", "cancelled");
  assert.match(String(cancel.body.elements[0].text.content), /已取消/);
});

test("apply: approval/request sends a card and resolves on approve click (P5)", async () => {
  const h = await makeSettingsHarness();
  try {
    // 先建立 sessionChat 归属：发一条消息让 resolveAgent 注册 sessionId → chatId
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    const sid = h.calls.resolveSessions.at(-1);
    assert.ok(sid, "session resolved");
    // 触发 approval/request，捕获 listener 返回的 Promise
    const approvalPromise = h.emit("approval/request", { agent: { session: { id: sid } }, toolName: "write", callId: "call-1", reason: "needs write" }, () => Promise.resolve("unavailable"));
    await settle();
    // 审批卡应已发出
    const approvalSend = h.calls.sends.find((s) => s.input?.card && String(s.input.card.header?.title?.content || "").includes("审批"));
    assert.ok(approvalSend, "approval card sent");
    // 点「同意」按钮
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "approval-card", operator: { openId: "ou-1" }, action: { value: { value: "approve:call-1" } } });
    assert.ok(resp?.toast, "approve toast");
    assert.match(resp.toast.content, /已同意/);
    // 审批 Promise 应已 resolve 为 allowed-once
    const outcome = await approvalPromise;
    assert.equal(outcome, "allowed-once", "approval resolved with allowed-once");
    // 审批卡就地更新为终态（updateCard 被调用）
    await settle();
    assert.ok(h.calls.updates.length > 0, "approval card updated to terminal state");
    const finalUpdate = h.calls.updates.at(-1);
    assert.match(String(finalUpdate.card.body.elements[0].text.content), /你已同意/, "final card shows consent");
  } finally { await h.dispose(); }
});

test("apply: the approval listener is registered with prepend (waterfall order, P5)", async () => {
  // 回归锁定：approval/request 是 waterfall，宿主 Web answerer 注册更早且会挂起等人点，
  // 插件若不 prepend 就永远轮不到（真机实测：approval/asked 有、decided 无、飞书无审批卡）。
  const h = await makeSettingsHarness();
  try {
    assert.ok(h.calls.prepended.includes("approval/request"), "approval listener registered with prepend");
  } finally { await h.dispose(); }
});

test("apply: approval for a non-owned agent delegates via next() (P5)", async () => {
  const h = await makeSettingsHarness();
  try {
    // 不先发消息 → sessionChat 为空 → 审批应交给 next()
    let nextCalled = false;
    const outcome = await h.emit("approval/request", { agent: { session: { id: "unknown-session" } }, toolName: "write", callId: "call-x" }, () => { nextCalled = true; return Promise.resolve("rejected"); });
    assert.equal(outcome, "rejected", "next() result returned");
    assert.ok(nextCalled, "next() was called");
    assert.ok(!h.calls.sends.some((s) => s.input?.card && String(s.input.card.header?.title?.content || "").includes("审批")), "no approval card for non-owned agent");
  } finally { await h.dispose(); }
});

test("apply: settings panel carries the conversation dropdown (P4, replaces history buttons)", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    const finalCard = h.calls.cards.at(-1);
    const panel = finalCard.body.elements.find((e) => e.tag === "collapsible_panel" && String(e.header?.title?.content || "").includes("会话设置"));
    assert.ok(panel, "settings panel present");
    const btns = panel.elements.filter((e) => e.tag === "button");
    const values = btns.map((b) => b.behaviors?.[0]?.value?.value);
    assert.ok(!values.includes("open-history") && !values.includes("new-conversation"), "history/new buttons are gone");
    const selects = [];
    for (const el of panel.elements) {
      if (el.tag === "select_static") selects.push(el);
      if (el.tag === "column_set") for (const col of el.columns ?? []) for (const sub of col.elements ?? []) if (sub.tag === "select_static") selects.push(sub);
    }
    const conv = selects.find((s) => s.name === "conversation");
    assert.ok(conv, "conversation dropdown present in panel");
    assert.ok(conv.options.some((o) => o.value === "__new_conversation__"), "dropdown offers 新对话");
    // 当前会话在候选里（默认确定性会话）
    const cur = conv.options.find((o) => String(o.value).includes("connect-lark:oc-1"));
    assert.ok(cur, "the deterministic default session is listed as a candidate");
  } finally { await h.dispose(); }
});

test("apply: conversation dropdown — 新对话真新建、切历史真绑定（不继承历史）", async () => {
  const h = await makeSettingsHarness({
    historySessions: [{ sessionId: "sess-x", title: "已命名的会话", cwd: process.cwd(), updatedAt: 2, blank: false }],
  });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    // 选「新对话」：默认会话**有历史**（确定性会话）→ 必须真正创建全新会话并绑定，
    // 不能 no-op（真机 bug 2026-11-18：误判「已是新对话」导致继续旧上下文）
    const createsBefore = h.calls.sessionCreates.length;
    console.log("[debug] sends:", JSON.stringify(h.calls.sends.map((s) => ({ md: typeof s.input?.markdown === "string" ? s.input.markdown.slice(0, 40) : (s.input?.card ? "CARD" : String(JSON.stringify(s.input)).slice(0, 30)) }))));
    const msgSent = (re) => { const hit = h.calls.sends.some((s) => s.input?.card && re.test(String(s.input.card.header?.title?.content || ""))); console.log("[debug] msgSent", re, "->", hit, "sends:", JSON.stringify(h.calls.sends.map((s) => ({ md: typeof s.input?.markdown === "string" ? s.input.markdown.slice(0, 40) : (s.input?.card ? "CARD" : String(JSON.stringify(s.input)).slice(0, 25)) })))); return hit; };
    await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "conversation", option: "__new_conversation__" } });
    await settle();
    assert.ok(msgSent(/📢 新建对话/), "switch record sent as a chat message");
    assert.equal(h.calls.sessionCreates.length, createsBefore + 1, "sessionController.create called once for the fresh session");
    const newId = h.calls.sessionCreates.at(-1).sessionId;
    await h.waitForState('"sessionId": "' + newId + '"');
    // 再点一次：刚绑定的会话不在 list 里（row 缺失 = 按有历史处理）→ 再建一个（诚实语义）
    await h.cardAction({ chatId: "oc-1", messageId: "card-2", operator: { openId: "ou-1" }, action: { name: "conversation", option: "__new_conversation__" } });
    await settle();
    assert.equal(h.calls.sessionCreates.length, createsBefore + 2);
    // 切到有历史的会话 → 绑定 + 消息记录（从 → 到）
    await h.cardAction({ chatId: "oc-1", messageId: "card-3", operator: { openId: "ou-1" }, action: { name: "conversation", option: "sess-x" } });
    await settle();
    assert.ok(msgSent(/📢 切换对话/), "switch record sent as a chat message");
    await h.waitForState('"sessionId": "sess-x"');
    // 清单里不存在的会话 → 拒绝伪造绑定
    const denied = await h.cardAction({ chatId: "oc-1", messageId: "card-4", operator: { openId: "ou-1" }, action: { name: "conversation", option: "sess-fake" } });
    assert.match(denied.toast.content, /不存在/, "fake session binding rejected");
    // 切回「新对话」：sess-x 有历史 → 再建新会话
    await h.cardAction({ chatId: "oc-1", messageId: "card-5", operator: { openId: "ou-1" }, action: { name: "conversation", option: "__new_conversation__" } });
    await settle();
    assert.ok(h.calls.sessionCreates.length >= createsBefore + 3, "creates again");
  } finally { await h.dispose(); }
});

test("apply: conversation bind rejects sessions from other workspaces (审查 P0-1)", async () => {
  const h = await makeSettingsHarness({
    historySessions: [
      { sessionId: "sess-other-ws", title: "别的会话", cwd: "/somewhere/else", updatedAt: 3, blank: false },
      { sessionId: "sess-x", title: "本工作区会话", cwd: process.cwd(), updatedAt: 2, blank: false },
    ],
  });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    const denied = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "conversation", option: "sess-other-ws" } });
    assert.match(denied.toast.content, /不在当前工作区/, "cross-workspace bind rejected");
    await settle();
    assert.doesNotMatch(h.readState(), /"sessionId": "sess-other-ws"/, "cross-workspace binding never recorded");
    const ok = await h.cardAction({ chatId: "oc-1", messageId: "card-2", operator: { openId: "ou-1" }, action: { name: "conversation", option: "sess-x" } });
    await settle();
    assert.ok(h.calls.sends.some((s) => s.input?.card && /📢 切换对话/.test(String(s.input.card.header?.title?.content || ""))), "same-workspace bind accepted (record sent as a message)");
    await h.waitForState('"sessionId": "sess-x"');
  } finally { await h.dispose(); }
});

test("apply: blank target session skips projection silently but config is saved (审查 P1-3)", async () => {
  const h = await makeSettingsHarness({
    historySessions: [{ sessionId: "blank-x", title: "", cwd: process.cwd(), updatedAt: 2, blank: true }],
  });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "conversation", option: "blank-x" } });
    await settle();
    const createsBefore = h.calls.creates.length;
    await h.cardAction({ chatId: "oc-1", messageId: "card-2", operator: { openId: "ou-1" }, action: { name: "model", option: "kimi:k3.1-pro" } });
    await settle();
    assert.equal(h.calls.creates.length, createsBefore, "no agent created for a blank target (no pollution)");
    assert.ok(h.calls.configMutations.some((m) => m.ops.some((op) => op.path[0] === "model" && op.value === "k3.1-pro")), "config still saved");
    assert.ok(!h.calls.sends.some((s) => typeof s.input?.markdown === "string" && /设置未生效/.test(s.input.markdown)), "no failure notice for an expected skip");
  } finally { await h.dispose(); }
});

test("apply: dedup key is released on failure so the user can retry within TTL (审查 P1-5)", async () => {
  const h = await makeSettingsHarness({ failSessionCreates: true, failSessionCreatesFrom: 0 });
  try {
    const resp1 = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "conversation", option: "__new_conversation__" } });
    await settle();
    assert.match(resp1.toast.content, /新会话创建失败/, "create failure reported");
    const resp2 = await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "conversation", option: "__new_conversation__" } });
    await settle();
    assert.match(resp2.toast.content, /新会话创建失败/, "retry within TTL is NOT silently swallowed");
    assert.ok(!h.calls.sends.some((s) => s.input?.card && /已开启全新会话/.test(String(s.input.card.header?.title?.content || ""))), "no success banner (create kept failing)");
  } finally { await h.dispose(); }
});

test("apply → dispose ×20：监听器回到基线，无泄漏（审查 P2-7 HMR 回归）", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    await h.reloadPlugin(); // 一次完整 HMR 周期后取基线
    const baseline = h.handlerCount();
    const namesBaseline = JSON.stringify(h.handlerNames());
    for (let i = 0; i < 20; i++) await h.reloadPlugin();
    assert.equal(h.handlerCount(), baseline, "listener count returns to baseline after 20 HMR cycles");
    assert.equal(JSON.stringify(h.handlerNames()), namesBaseline, "per-event listener sizes unchanged");
  } finally { await h.dispose(); }
});

test("审批缺 callId 时用匿名序号——两次审批互不覆盖（审查 P2-8）", async () => {
  const h = await makeSettingsHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    const sid = h.calls.sessionCreates[0]?.sessionId;
    assert.ok(sid, "deterministic session exists");
    // 两次不带 callId 的审批 → 各自发卡，callId 不同（不共用 key ""）。
    // 注意：不 await emit——审批 promise 要等用户点按钮才 resolve。
    h.emit("approval/request", { agent: { session: { id: sid } }, toolName: "write", reason: "r1" }, () => new Promise(() => {}));
    h.emit("approval/request", { agent: { session: { id: sid } }, toolName: "write", reason: "r2" }, () => new Promise(() => {}));
    await settle();
    const cards = h.calls.sends.filter((s) => s.input?.card && JSON.stringify(s.input.card).includes("anon-"));
    assert.equal(cards.length, 2, "two anon approval cards sent with distinct callIds");
    assert.notEqual(JSON.stringify(cards[0].input.card), JSON.stringify(cards[1].input.card), "cards differ");
  } finally { await h.dispose(); }
});

test("工作区切换卡发送失败时降级为 markdown 文案（审查 P2-1/P2-8）", async () => {
  const h = await makeSettingsHarness({ failCardSends: true });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "workspace", option: "ws-b" } });
    await settle();
    console.log("[debug] sends:", JSON.stringify(h.calls.sends.map((s) => ({ md: typeof s.input?.markdown === "string" ? s.input.markdown.slice(0, 50) : (s.input?.card ? "CARD" : String(JSON.stringify(s.input)).slice(0, 30)) }))));
    assert.ok(h.calls.sends.some((s) => typeof s.input?.markdown === "string" && /已切换工作区/.test(s.input.markdown)), "fallback markdown sent when the card send fails");
    assert.ok(!h.calls.sends.some((s) => s.input?.card && String(s.input.card.header?.title?.content || "").includes("已切换工作区")), "no card (send kept failing)");
  } finally { await h.dispose(); }
});

test("apply: 新对话 on a genuinely blank bound session is a no-op", async () => {
  // 绑定的会话在清单里标记 blank: true（从未发过消息）→ 「新对话」合法 no-op
  const h = await makeSettingsHarness({
    historySessions: [{ sessionId: "host-blank", title: "", cwd: process.cwd(), updatedAt: 2, blank: true }],
  });
  try {
    // 绑定空会话（走正常的切换路径）
    await h.cardAction({ chatId: "oc-1", messageId: "card-1", operator: { openId: "ou-1" }, action: { name: "conversation", option: "host-blank" } });
    await settle();
    assert.ok(h.calls.sends.some((s) => s.input?.card && /📢 切换对话/.test(String(s.input.card.header?.title?.content || ""))), "bind record sent as a chat message");
    // 新对话：当前绑定的会话是空会话 → 合法 no-op
    const resp = await h.cardAction({ chatId: "oc-1", messageId: "card-2", operator: { openId: "ou-1" }, action: { name: "conversation", option: "__new_conversation__" } });
    assert.match(resp.toast.content, /已是新对话/, "blank bound session → no-op");
    assert.equal(h.calls.sessionCreates.length, 0, "no new session created");
  } finally { await h.dispose(); }
});


test("apply: rapid card setting writes are serialized before the host HMR lock (Issue #99)", async () => {
  const h = await makeSettingsHarness({ mutateDelayMs: 60 });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    const p1 = h.cardAction({ chatId: "oc-1", messageId: "card-a", operator: { openId: "ou-1" }, action: { name: "permission", option: "workspace-write" } });
    const p2 = h.cardAction({ chatId: "oc-1", messageId: "card-b", operator: { openId: "ou-1" }, action: { name: "permission", option: "read-only" } });
    await Promise.all([p1, p2]);
    const deadline = Date.now() + 3000;
    while (h.calls.configMutations.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    await settle();
    assert.equal(h.calls.mutateMaxInFlight, 1, "concurrent config writes must be serialized (peak mutate concurrency = 1, no host HMR nested rejection)");
    assert.equal(h.calls.configMutations.length, 2, "both writes queued and persisted (queued, not dropped)");
  } finally { await h.dispose(); }
});

test("apply: a failed card setting write keeps the card untouched and notifies via text (Issue #99, revised 0.4.6)", async () => {
  // 0.4.6 修订：飞书卡片 update 是【整卡替换】，失败纠正会把该条消息里的回复正文
  // 一并覆盖为纯设置面板（sami 实测：用户历史回复丢失、下拉空白）。
  // 新语义：失败时【不】updateCard（保留用户当前看到的卡片），仅发文字提示告知未生效。
  const h = await makeSettingsHarness({ mutateFails: true });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    await h.endTurn();
    await h.cardAction({ chatId: "oc-1", messageId: "card-2", operator: { openId: "ou-1" }, action: { name: "permission", option: "workspace-write" } });
    await settle();
    const corrected = h.calls.updates.find((u) => u.messageId === "card-2" && u.card);
    assert.ok(!corrected, "a failed write must NOT replace the whole card (reply content must survive)");
    const notified = h.calls.sends.find((s) => typeof s.input?.markdown === "string" && s.input.markdown.includes("设置未生效"));
    assert.ok(notified, "failure must be notified via a text message so the user knows to retry");
    assert.equal(h.calls.configMutations.length, 0, "config was truly not persisted");
  } finally { await h.dispose(); }
});
