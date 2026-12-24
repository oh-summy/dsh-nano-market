import { test } from "node:test";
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("apply connects and disconnects on volatile enabled updates", async () => {
  const calls = { create: 0, connect: 0, disconnect: 0, domains: [] };
  globalThis.__connectLarkTestChannel = {
    create(options) {
      calls.create++;
      calls.domains.push(options.domain);
      return {
        async connect() { calls.connect++; },
        async disconnect() { calls.disconnect++; },
        on() { return () => {}; },
        async send() {},
      };
    },
  };
  const listeners = new Map();
  let disposer;
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    credentials: { resolve: async () => ({ value: "test-secret" }) },
    effect(fn) { disposer = fn(); },
    on(name, handler) {
      listeners.set(name, handler);
      return () => listeners.delete(name);
    },
  };
  const config = {
    enabled: false,
    appId: "cli_test",
    appSecretRef: "CONNECT_LARK_TEST",
    defaultPath: "",
    openId: "",
    accessMode: "open",
    domain: "feishu",
    requireMention: true,
    agentOwnership: "attach-gui",
    attachSessionId: "session-test",
    provider: "",
    model: "",
    senderAllowlist: ["ou_test"],
    groupAllowlist: ["oc_test"],
    thinkingPolicy: "stream-only",
  };
  const { apply } = await import("../lib/index.mjs");
  apply(ctx, config);
  await settle();
  assert.equal(calls.create, 1, "the enabled plugin bundle owns the connection lifecycle");
  assert.equal(calls.connect, 1, "legacy config.enabled is not a second switch");
  assert.equal(calls.domains[0], "https://open.feishu.cn");

  config.appId = "cli_test_changed";
  config.domain = "lark";
  // 生产中 cordis 携带变更字段路径——enabled 属于重连字段（连接级配置）
  listeners.get("loader/volatile-update")([["enabled"]]);
  await settle();
  assert.equal(calls.disconnect, 1, "saving a change reconnects the old channel");
  assert.equal(calls.create, 2);
  assert.equal(calls.connect, 2);
  assert.equal(calls.domains[1], "https://open.larksuite.com");
  await disposer?.();
  delete globalThis.__connectLarkTestChannel;
});


async function makeMessageHarness({ failStream = false, failUpdate = false, ownedPerChat = false, imageDownloadFails = false, managerOpenId = "", accessMode = "app" } = {}) {
  const calls = { streams: 0, sends: [], followups: [], cards: [], savedImages: 0, modelGates: 0 };
  // 隔离 per-chat 状态文件（一等公民维度持久化），避免测试污染真实 ~/.dsh/connect-lark-sessions.json
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "connect-lark-state-"));
  process.env.CONNECT_LARK_SESSION_MAP = path.join(stateDir, "connect-lark-sessions.json");
  fs.writeFileSync(process.env.CONNECT_LARK_SESSION_MAP, "{}");
  const handlers = new Map();
  const channelHandlers = new Map();
  globalThis.__connectLarkTestChannel = {
    create() {
      return {
        async connect() {},
        async disconnect() {},
        on(name, fn) { channelHandlers.set(name, fn); return () => channelHandlers.delete(name); },
        async send(chatId, input) { calls.sends.push({ chatId, input }); },
        async stream(chatId, input) {
          calls.streams++;
          if (failStream) throw new Error("card failed");
          const controller = {
            async update(card) {
              if (failUpdate) throw new Error("update failed");
              calls.cards.push(card);
            },
          };
          await input.card.producer(controller);
        },
        async downloadResourceToFile(messageId, fileKey, type, destPath) {
          if (imageDownloadFails) throw new Error("download failed");
          await fs.promises.writeFile(destPath, Buffer.from([0xff, 0xd8, 0xff, 0x00]));
        },
        async downloadResource() { throw new Error("must stream to file"); },
        rawClient: {
          contact: { v3: { user: { findByDepartment: async () => ({
            code: 0,
            data: { items: managerOpenId
              ? [{ name: "Owner", open_id: managerOpenId, is_tenant_manager: true }]
              : [] },
          }) } } },
        },
      };
    },
  };
  const agent = {
    session: { id: "session-test" },
    followup(message) { calls.followups.push(message); },
  };
  let disposer;
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    credentials: { resolve: async () => ({ value: "test-secret" }) },
    effect(fn) { disposer = fn(); },
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name).add(fn);
      return () => handlers.get(name)?.delete(fn);
    },
    sessionController: {
      resolveAgent: async () => ({ agent }),
      // 旧代 API（DSH <= 0.2.3-alpha.3）形状：目录仍挂在 sessionController 上。
      // 主链路走新 API（settings.test.mjs 的 modelController.catalog），
      // 这里故意只给旧 API，验证 fetchModelCatalog 的回退在全流程里可用。
      modelCatalog: async () => ({ default: { provider: "kimi", model: "k3.1-pro" } }),
      cancel: async () => {},
    },
    workspaceRegistry: { list: () => [] },
    agents: { get: () => agent },
    permissionPresets: { set() {} },
    attachments: { saveImages: async () => { calls.savedImages++; return [{ id: "img-1" }]; } },
    llm: { resolveModelInfo: async () => { calls.modelGates++; return { inputModalities: ["text"] }; } },
  };
  const config = {
    appId: "cli_test", appSecretRef: "CONNECT_LARK_TEST", defaultPath: "", openId: "",
    accessMode: "open",
    domain: "feishu", requireMention: true,
    agentOwnership: ownedPerChat ? "owned-per-chat" : "attach-gui",
    attachSessionId: "session-test", provider: "", model: "", permissionPreset: "",
    senderAllowlist: [], groupAllowlist: [], thinkingPolicy: "cot-visible",
    accessMode: accessMode,
  };
  const { apply } = await import("../lib/index.mjs");
  apply(ctx, config);
  await settle();
  return {
    calls, agent,
    message: (msg) => channelHandlers.get("message")(msg),
    emit(name, ...args) { for (const fn of handlers.get(name) ?? []) fn(...args); },
    async dispose() { await disposer?.(); delete globalThis.__connectLarkTestChannel; delete process.env.CONNECT_LARK_SESSION_MAP; },
  };
}

test("apply streams real messages through two consecutive card turns", async () => {
  const h = await makeMessageHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    h.emit("agent/assistant-stream", { agent: h.agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "first reply" } } });
    h.emit("session/event", { id: "session-test" }, { type: "turn/end" });
    await settle();
    assert.equal(h.calls.streams, 1);
    assert.match(JSON.stringify(h.calls.cards.at(-1)), /first reply/);

    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m2", content: "again" });
    h.emit("agent/assistant-stream", { agent: h.agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "second reply" } } });
    h.emit("session/event", { id: "session-test" }, { type: "turn/end" });
    await settle();
    assert.equal(h.calls.streams, 2);
    assert.equal(h.calls.followups.length, 2);
    assert.match(JSON.stringify(h.calls.cards.at(-1)), /second reply/);
    assert.doesNotMatch(JSON.stringify(h.calls.cards.at(-1)), /运行失败/);
    assert.equal(h.calls.sends.length, 0);
  } finally { await h.dispose(); }
});

test("apply persists a default-route image through the real message path", async () => {
  const h = await makeMessageHarness();
  try {
    await h.message({
      chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1",
      content: "look at this", resources: [{ fileKey: "image-key", type: "image" }],
    });
    assert.equal(h.calls.savedImages, 1);
    assert.equal(h.calls.modelGates, 0, "attach-gui lets the host choose the model");
    const image = h.calls.followups[0].content.find((block) => block.type === "image");
    assert.equal(image.attachment.id, "img-1");
    assert.equal(image.attachment._passthrough, undefined);
  } finally { await h.dispose(); }
});

test("apply gates default-route images against the model the agent actually uses", async () => {
  const h = await makeMessageHarness({ ownedPerChat: true });
  try {
    await h.message({
      chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1",
      content: "look at this", resources: [{ fileKey: "image-key", type: "image" }],
    });
    assert.equal(h.calls.modelGates, 1, "owned-per-chat resolves the model and gates images");
    assert.equal(h.calls.savedImages, 0, "text-only model must not save the image");
    assert.equal(h.calls.sends.length, 1, "user gets a clear unsupported reply");
    assert.match(h.calls.sends[0].input.markdown, /图片|image/i);
    assert.equal(h.calls.followups.length, 0);
  } finally { await h.dispose(); }
});

test("apply reports a failed image download instead of silently dropping it", async () => {
  const h = await makeMessageHarness({ imageDownloadFails: true });
  try {
    await h.message({
      chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1",
      content: "look at this", resources: [{ fileKey: "image-key", type: "image" }],
    });
    assert.equal(h.calls.savedImages, 0);
    assert.equal(h.calls.followups.length, 0, "no silent text-only reply");
    assert.equal(h.calls.sends.length, 1);
    assert.match(h.calls.sends[0].input.markdown, /图片|image/i);
  } finally { await h.dispose(); }
});

test("apply falls back to Markdown when card streaming fails", async () => {
  const h = await makeMessageHarness({ failStream: true });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    h.emit("agent/assistant-stream", { agent: h.agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "fallback reply" } } });
    h.emit("session/event", { id: "session-test" }, { type: "turn/end" });
    await settle();
    assert.equal(h.calls.sends.length, 1);
    assert.equal(h.calls.sends[0].input.markdown, "fallback reply");
  } finally { await h.dispose(); }
});


test("apply sends a no-text completion card instead of hanging at generating", async () => {
  const h = await makeMessageHarness();
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    // No text delta — just turn end
    h.emit("session/event", { id: "session-test" }, { type: "turn/end" });
    await settle();
    // Card should show completion status, not "正在生成回复…"
    const finalCard = JSON.stringify(h.calls.cards.at(-1));
    assert.match(finalCard, /没有文本输出|已完成/);
    assert.doesNotMatch(finalCard, /正在生成回复/);
  } finally { await h.dispose(); }
});

test("apply sends fallback when final card update fails", async () => {
  const h = await makeMessageHarness({ failUpdate: true });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    h.emit("agent/assistant-stream", { agent: h.agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "my reply" } } });
    h.emit("session/event", { id: "session-test" }, { type: "turn/end" });
    await settle();
    assert.equal(h.calls.sends.length, 1, "fallback should be sent when final update fails");
    assert.equal(h.calls.sends[0].input.markdown, "my reply");
  } finally { await h.dispose(); }
});

test("apply sends fallback when final update fails and there is no text", async () => {
  const h = await makeMessageHarness({ failUpdate: true });
  try {
    await h.message({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    h.emit("session/event", { id: "session-test" }, { type: "turn/end" });
    await settle();
    assert.equal(h.calls.sends.length, 1, "fallback should be sent even with no text");
    assert.match(h.calls.sends[0].input.markdown, /回复未生成|运行失败/);
  } finally { await h.dispose(); }
});

test("apply falls back when stream producer never starts (timeout)", async () => {
  const originalTimeout = process.env.CONNECT_LARK_STREAM_TIMEOUT_MS;
  process.env.CONNECT_LARK_STREAM_TIMEOUT_MS = "100";
  const stateDir2 = fs.mkdtempSync(path.join(os.tmpdir(), "connect-lark-state-"));
  process.env.CONNECT_LARK_SESSION_MAP = path.join(stateDir2, "connect-lark-sessions.json");
  fs.writeFileSync(process.env.CONNECT_LARK_SESSION_MAP, "{}");
  let disposer;
  try {
    const calls = { sends: [], streams: 0, followups: [] };
    const handlers = new Map();
    const channelHandlers = new Map();
    globalThis.__connectLarkTestChannel = {
      create() {
        return {
          async connect() {},
          async disconnect() {},
          on(name, fn) { channelHandlers.set(name, fn); return () => channelHandlers.delete(name); },
          async send(chatId, input) { calls.sends.push({ chatId, input }); },
          async stream(chatId, input) {
            calls.streams++;
            return new Promise(() => {});
          },
        };
      },
    };
    const agent = { session: { id: "session-test" }, followup(message) { calls.followups.push(message); } };
    const ctx = {
      logger: { info() {}, warn() {}, error() {} },
      credentials: { resolve: async () => ({ value: "test-secret" }) },
      effect(fn) { disposer = fn(); },
      on(name, fn) {
        if (!handlers.has(name)) handlers.set(name, new Set());
        handlers.get(name).add(fn);
        return () => handlers.get(name)?.delete(fn);
      },
      sessionController: { resolveAgent: async () => ({ agent }), modelCatalog: async () => ({ default: { provider: "kimi", model: "k3.1-pro" } }), cancel: async () => {} },
      agents: { get: () => agent },
      permissionPresets: { set() {} },
      attachments: { saveImages: async () => [] },
      llm: { resolveModelInfo: async () => ({ inputModalities: ["text"] }) },
    };
    const config = {
      appId: "cli_test", appSecretRef: "CONNECT_LARK_TEST", defaultPath: "", openId: "",
      accessMode: "open", domain: "feishu", requireMention: true,
      agentOwnership: "attach-gui", attachSessionId: "session-test",
      provider: "", model: "", permissionPreset: "",
      senderAllowlist: [], groupAllowlist: [], thinkingPolicy: "cot-visible",
    };
    const { apply } = await import("../lib/index.mjs");
    apply(ctx, config);
    await settle();
    await channelHandlers.get("message")({ chatId: "oc-1", senderId: "ou-1", chatType: "p2p", messageId: "m1", content: "hello" });
    handlers.get("agent/assistant-stream")?.forEach((fn) => fn({ agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "timeout reply" } } }));
    handlers.get("session/event")?.forEach((fn) => fn({ id: "session-test" }, { type: "turn/end" }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(calls.streams, 1, "stream should have been started");
    assert.equal(calls.followups.length, 1, "followup should have been called");
    assert.equal(calls.sends.length, 1, "fallback should be sent after timeout");
    assert.match(calls.sends[0].input.markdown, /timeout reply|回复未生成/);
  } finally {
    await disposer?.();
    process.env.CONNECT_LARK_STREAM_TIMEOUT_MS = originalTimeout;
    delete globalThis.__connectLarkTestChannel;
  }
});


test("apply lets the tenant manager through in list mode with an empty allowlist", async () => {
  const h = await makeMessageHarness({ managerOpenId: "ou_manager", accessMode: "list" });
  try {
    // Someone not granted is ignored.
    await h.message({ chatId: "oc-1", senderId: "ou_other", chatType: "p2p", messageId: "m1", content: "hi" });
    assert.equal(h.calls.followups.length, 0, "an ungranted sender must be ignored");

    // The tenant manager always gets through, without being listed.
    await h.message({ chatId: "oc-1", senderId: "ou_manager", chatType: "p2p", messageId: "m2", content: "hello" });
    assert.equal(h.calls.followups.length, 1, "the tenant manager must always be allowed");
  } finally { await h.dispose(); }
});
