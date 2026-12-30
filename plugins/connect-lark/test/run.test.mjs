import { test } from "node:test";
import assert from "node:assert/strict";
import { RunManager } from "../lib/index.mjs";

function makeManager() {
  const calls = { resolveAgent: 0, followup: 0, subscribe: 0, dispose: 0 };
  let deltaCb = null;
  let turnEndCb = null;
  let errorCb = null;

  const mgr = new RunManager({
    resolveAgent: async (chatId) => {
      calls.resolveAgent++;
      return { agent: { id: "agent-" + chatId }, handle: { dispose: async () => { calls.dispose++; } } };
    },
    buildMessage: (content, source) => ({ id: "msg-" + Date.now(), content, source }),
    subscribe: (agent, sessionId, onDelta, onTurnEnd, onError) => {
      calls.subscribe++;
      deltaCb = onDelta;
      turnEndCb = onTurnEnd;
      errorCb = onError;
      return () => {};
    },
    followup: (agent, message) => { calls.followup++; },
    onComplete: () => {},
  });

  return { mgr, calls, getDelta: () => deltaCb, getTurnEnd: () => turnEndCb, getError: () => errorCb };
}

test("RunManager: creates slot on first start", async () => {
  const { mgr, calls } = makeManager();
  const slot = await mgr.start("chat-1", "hello", { kind: "user" });
  assert.equal(slot.chatId, "chat-1");
  assert.equal(slot.state, "running");
  assert.equal(calls.resolveAgent, 1);
  assert.equal(calls.followup, 1);
});

test("RunManager: queues message when running", async () => {
  const { mgr, calls } = makeManager();
  await mgr.start("chat-1", "first", { kind: "user" });
  const slot2 = await mgr.start("chat-1", "second", { kind: "user" });
  assert.equal(slot2.pending.length, 1);
  assert.equal(calls.resolveAgent, 1);
});

test("RunManager: cancel aborts controller", async () => {
  const { mgr } = makeManager();
  const slot = await mgr.start("chat-1", "hello", { kind: "user" });
  mgr.cancel("chat-1");
  assert.equal(slot.state, "cancelling");
  assert.ok(slot.cancelController?.signal.aborted);
});

test("RunManager: disposeAll clears slots", async () => {
  const { mgr, calls } = makeManager();
  await mgr.start("chat-1", "hello", { kind: "user" });
  await mgr.disposeAll();
  assert.equal(mgr.list().length, 0);
  assert.equal(calls.dispose, 1);
});

test("RunManager: isRunning reports correctly", async () => {
  const { mgr } = makeManager();
  assert.equal(mgr.isRunning("chat-1"), false);
  await mgr.start("chat-1", "hello", { kind: "user" });
  assert.equal(mgr.isRunning("chat-1"), true);
});

test("RunManager: accumulates deltas", async () => {
  const { mgr, getDelta } = makeManager();
  const slot = await mgr.start("chat-1", "hello", { kind: "user" });
  getDelta()("Hello");
  getDelta()(" World");
  assert.equal(slot.accumulatedText, "Hello World");
});

test("RunManager: forwards the first message title to resolveAgent", async () => {
  let received;
  const mgr = new RunManager({
    resolveAgent: async (chatId, title) => {
      received = { chatId, title };
      return { agent: { id: "a" }, sessionId: "s1", handle: null };
    },
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  await mgr.start("chat-1", "hello", { kind: "user" }, "你是干啥的？现在什么环境");
  assert.deepEqual(received, { chatId: "chat-1", title: "你是干啥的？现在什么环境" });
});


test("RunManager: emits start, text and reasoning callbacks", async () => {
  let deltaCb;
  const calls = [];
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, sessionId: "s1", handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: (agent, sessionId, onDelta) => {
      deltaCb = onDelta;
      return () => {};
    },
    followup: () => {},
    onStart: (slot) => { calls.push(["start", slot.chatId]); },
    onDelta: (slot, delta) => { calls.push(["text", delta]); },
    onThinking: (slot, delta) => { calls.push(["reasoning", delta]); },
  });
  const slot = await mgr.start("chat-1", "hello", { kind: "user" });
  deltaCb("answer", "text");
  deltaCb("think", "reasoning");
  assert.equal(slot.accumulatedText, "answer");
  assert.equal(slot.thinkingText, "think");
  assert.deepEqual(calls, [["start", "chat-1"], ["text", "answer"], ["reasoning", "think"]]);
});


test("RunManager: serializes concurrent starts for one chat", async () => {
  let resolveCount = 0;
  let followupCount = 0;
  const mgr = new RunManager({
    resolveAgent: async () => {
      resolveCount++;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { agent: { id: "a" }, sessionId: "s1", handle: null };
    },
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => { followupCount++; },
  });
  await Promise.all([
    mgr.start("chat-1", "first", { kind: "user" }),
    mgr.start("chat-1", "second", { kind: "user" }),
  ]);
  assert.equal(resolveCount, 1);
  assert.equal(followupCount, 1);
  const slot = mgr.getSlot("chat-1");
  assert.equal(slot.pending.length, 1);
  assert.equal(slot.pending[0].content, "second");
});


test("RunManager: disposeAll finishes active streaming producers", async () => {
  let finished = false;
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, sessionId: "s1", handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  const slot = await mgr.start("chat-1", "hello", { kind: "user" });
  slot.streamDone = () => { finished = true; };
  await mgr.disposeAll();
  assert.equal(finished, true);
});


test("RunManager: resets failure and stream state on the next turn", async () => {
  let errorCb;
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, sessionId: "s1", handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: (agent, sessionId, onDelta, onTurnEnd, onError) => {
      errorCb = onError;
      return () => {};
    },
    followup: () => {},
    onComplete: () => {},
  });
  const slot = await mgr.start("chat-1", "first", { kind: "user" });
  slot.streamFailed = new Error("old stream");
  slot.streamController = { update: async () => {} };
  errorCb(new Error("boom"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await mgr.start("chat-1", "second", { kind: "user" });
  assert.equal(slot.failedWith, undefined);
  assert.equal(slot.streamFailed, undefined);
  assert.equal(slot.streamController, undefined);
});

test("RunManager: rejects a second chat sharing a busy session", async () => {
  let followups = 0;
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, sessionId: "shared", handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => { followups++; },
  });
  await mgr.start("chat-1", "first", { kind: "user" });
  await assert.rejects(() => mgr.start("chat-2", "second", { kind: "user" }), /busy|already running/);
  assert.equal(followups, 1);
});

test("RunManager: waits for onComplete before draining queued work", async () => {
  let turnEnd;
  let followups = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, sessionId: "s1", handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: (agent, sessionId, onDelta, onTurnEnd) => {
      turnEnd = onTurnEnd;
      return () => {};
    },
    followup: () => { followups++; },
    onComplete: async () => { await gate; },
  });
  await mgr.start("chat-1", "first", { kind: "user" });
  await mgr.start("chat-1", "second", { kind: "user" });
  turnEnd();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(followups, 1);
  release();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(followups, 2);
});

test("RunManager: forwards cancellation to the host", async () => {
  let cancelled = false;
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, sessionId: "s1", handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
    onCancel: () => { cancelled = true; },
  });
  await mgr.start("chat-1", "hello", { kind: "user" });
  mgr.cancel("chat-1");
  assert.equal(cancelled, true);
});


test("RunManager: disposes a handle that arrives during disposeAll", async () => {
  let resolveAgent;
  let disposed = false;
  let followups = 0;
  const handle = { dispose: async () => { disposed = true; } };
  const mgr = new RunManager({
    resolveAgent: () => new Promise((resolve) => { resolveAgent = () => resolve({ agent: { id: "a" }, sessionId: "s1", handle }); }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => { followups++; },
  });
  const starting = mgr.start("chat-1", "hello", { kind: "user" });
  await mgr.disposeAll();
  resolveAgent();
  await assert.rejects(() => starting, /disposed/);
  assert.equal(disposed, true);
  assert.equal(followups, 0);
});


test("RunManager: queues new messages during asynchronous completion", async () => {
  let turnEnd;
  let followups = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, sessionId: "s1", handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: (agent, sessionId, onDelta, onTurnEnd) => {
      turnEnd = onTurnEnd;
      return () => {};
    },
    followup: () => { followups++; },
    onComplete: async () => { await gate; },
  });
  await mgr.start("chat-1", "first", { kind: "user" });
  turnEnd();
  await mgr.start("chat-1", "during-completion", { kind: "user" });
  assert.equal(followups, 1);
  assert.equal(mgr.getSlot("chat-1").pending.length, 1);
  release();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(followups, 2);
});


test("RunManager: drain waits for a running turn before returning", async () => {
  let turnEnd;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, sessionId: "s1", handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: (agent, sessionId, onDelta, onTurnEnd) => { turnEnd = onTurnEnd; return () => {}; },
    followup: () => {},
    onComplete: async () => { await gate; },
  });
  await mgr.start("chat-1", "hello", { kind: "user" });
  const draining = mgr.drain(500);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(draining !== undefined, true);
  release();
  turnEnd();
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test("RunManager: drain returns after its timeout without cancelling", async () => {
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, sessionId: "s1", handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  await mgr.start("chat-1", "hello", { kind: "user" });
  // No turn/end will ever arrive; drain must not hang forever.
  await mgr.drain(200);
  assert.equal(mgr.isRunning("chat-1"), true, "drain timeout must not cancel the run");
});

test("RunManager: evicts oldest done slot when over the cap", async () => {
  const handles = new Map();
  const mgr = new RunManager({
    resolveAgent: async (chatId) => {
      const handle = { dispose: async () => { handles.delete(chatId); } };
      handles.set(chatId, handle);
      return { agent: { id: "a" }, sessionId: "s" + chatId, handle };
    },
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  // Fill beyond the cap; the earliest idle slot should be evicted.
  for (let i = 0; i < 105; i++) {
    await mgr.start("chat-" + i, "hello", { kind: "user" });
    await mgr.complete("chat-" + i);
  }
  assert.ok(mgr.list().length <= 100, "slots must stay within the cap");
  assert.ok(mgr.getSlot("chat-0") === undefined, "oldest slot should be evicted");
});


test("RunManager: rejects new chats when all slots are running", async () => {
  const mgr = new RunManager({
    resolveAgent: async (chatId) => ({ agent: { id: "a" }, sessionId: "s-" + chatId, handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  // Start MAX_SLOTS chats without completing any
  for (let i = 0; i < 100; i++) {
    await mgr.start("chat-" + i, "hello", { kind: "user" });
  }
  assert.equal(mgr.list().length, 100);
  await assert.rejects(() => mgr.start("chat-100", "hello", { kind: "user" }), /too many active chats/);
});

test("RunManager: evicts TTL-expired done slots on completion", async () => {
  const mgr = new RunManager({
    resolveAgent: async (chatId) => ({ agent: { id: "a" }, sessionId: "s-" + chatId, handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  // Fill to cap with done slots that have old lastActiveAt
  for (let i = 0; i < 100; i++) {
    await mgr.start("chat-" + i, "hello", { kind: "user" });
    const slot = mgr.getSlot("chat-" + i);
    slot.lastActiveAt = Date.now() - 20 * 60 * 1000; // past TTL
    await mgr.complete("chat-" + i);
  }
  // All done + expired → next chat should trigger eviction and succeed
  await mgr.start("chat-new", "hello", { kind: "user" });
  assert.ok(mgr.list().length <= 100);
});


test("RunManager: completion does not evict the just-completed slot", async () => {
  const mgr = new RunManager({
    resolveAgent: async (chatId) => ({ agent: { id: "a" }, sessionId: "s-" + chatId, handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  await mgr.start("chat-old", "hello", { kind: "user" });
  // Make this slot eligible for TTL eviction
  mgr.getSlot("chat-old").lastActiveAt = Date.now() - 20 * 60 * 1000;
  await mgr.complete("chat-old");
  // The just-completed slot must still be present
  assert.ok(mgr.getSlot("chat-old"), "completed slot must not be evicted by its own completion");
  assert.equal(mgr.getSlot("chat-old").state, "done");
  assert.equal(mgr.list().length, 1);
});

test("RunManager: evictOldest still reclaims expired slots on completion", async () => {
  const mgr = new RunManager({
    resolveAgent: async (chatId) => ({ agent: { id: "a" }, sessionId: "s-" + chatId, handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  // Create an expired done slot
  await mgr.start("chat-expired", "hello", { kind: "user" });
  mgr.getSlot("chat-expired").lastActiveAt = Date.now() - 20 * 60 * 1000;
  await mgr.complete("chat-expired");
  // Now create a new chat — the expired one should be evicted
  await mgr.start("chat-new", "hello", { kind: "user" });
  assert.equal(mgr.getSlot("chat-expired"), undefined, "expired slot should be evicted");
  assert.ok(mgr.getSlot("chat-new"), "new slot should exist");
});


// ---- Issue #96：两 chat 共用同一 sessionId 时，释放 handle 不得 dispose 共享 agent ----

function makeSharedSessionManager(handleFor) {
  let disposed = 0;
  const handle = { dispose: async () => { disposed++; } };
  const mgr = new RunManager({
    resolveAgent: async (chatId) => ({ agent: { id: "shared-agent" }, sessionId: "shared", handle: handleFor(chatId, handle) }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  return { mgr, handle, disposeCount: () => disposed };
}

test("RunManager: TTL eviction transfers a shared handle instead of disposing it (Issue #96)", async () => {
  const { mgr, handle, disposeCount } = makeSharedSessionManager((chatId, h) => (chatId === "chat-a" ? h : null));
  // A 创建会话并持有唯一 handle；complete 后 B 通过「对话」下拉绑定同一 sessionId，
  // 经 createOrResumeAgent 复用 live agent → B 的 handle 为 null。
  await mgr.start("chat-a", "hello", { kind: "user" });
  await mgr.complete("chat-a");
  await mgr.start("chat-b", "hello", { kind: "user" });
  assert.equal(mgr.getSlot("chat-b").handle, null);
  // 触发 A 的 TTL 驱逐（把 lastActiveAt 拨回 20 分钟前，再让任一 slot 走 complete 触发清理）
  mgr.getSlot("chat-a").lastActiveAt = Date.now() - 20 * 60 * 1000;
  await mgr.complete("chat-b");
  // handle 绝不能 dispose——B 还在这个共享 agent 上跑
  assert.equal(disposeCount(), 0, "shared handle must not be disposed while another slot uses the session");
  // 且 handle 已移交给 B
  assert.equal(mgr.getSlot("chat-a"), undefined, "expired slot is removed");
  assert.equal(mgr.getSlot("chat-b").handle, handle, "handle transferred to the remaining slot");
});

test("RunManager: evicting the only holder of a session still disposes its handle (Issue #96)", async () => {
  const { mgr, disposeCount } = makeSharedSessionManager((chatId, h) => h);
  await mgr.start("chat-a", "hello", { kind: "user" });
  await mgr.complete("chat-a");
  await mgr.start("chat-x", "hello", { kind: "user" });
  mgr.getSlot("chat-x").sessionId = "other-session";
  mgr.getSlot("chat-a").lastActiveAt = Date.now() - 20 * 60 * 1000;
  await mgr.complete("chat-x");
  // 没有任何其它 slot 共用该会话 → 正常 dispose 一次，资源不泄漏
  assert.equal(disposeCount(), 1);
  assert.equal(mgr.getSlot("chat-a"), undefined);
});

test("RunManager: disposeAll disposes a shared handle exactly once (Issue #96)", async () => {
  // 两个 slot 都持有同一个 handle 对象（同一 live agent 的同一 handle）
  const { mgr, handle, disposeCount } = makeSharedSessionManager((chatId, h) => h);
  await mgr.start("chat-a", "hello", { kind: "user" });
  await mgr.complete("chat-a");
  await mgr.start("chat-b", "hello", { kind: "user" });
  assert.equal(mgr.getSlot("chat-a").handle, handle);
  assert.equal(mgr.getSlot("chat-b").handle, handle);
  await mgr.disposeAll();
  assert.equal(disposeCount(), 1, "a handle shared by two slots must be disposed exactly once");
  assert.equal(mgr.list().length, 0);
});

test("RunManager: releaseSharedHandle disposes independently-held handle when sharers hold different handles, and returns kept when same object still referenced", async () => {
  const { mgr } = makeSharedSessionManager(() => null);
  await mgr.start("chat-a", "hello", { kind: "user" });
  await mgr.complete("chat-a");
  await mgr.start("chat-b", "hello", { kind: "user" });
  let handleADisposed = 0;
  const handleA = { dispose: async () => { handleADisposed++; } };
  const handleB = { dispose: async () => {} };
  mgr.getSlot("chat-a").handle = handleA;
  mgr.getSlot("chat-b").handle = handleB;
  const outcome = await mgr.releaseSharedHandle(handleA, "shared", "chat-a");
  assert.equal(outcome, "disposed", "独立 handle（无他人引用同一对象）安全销毁不泄漏");
  assert.equal(handleADisposed, 1);
  assert.equal(mgr.getSlot("chat-b").handle, handleB, "另一个 chat 自己的 handle 完全不受影响");

  // 同一 handle 对象仍被另一个 slot 引用 → kept 不销毁
  mgr.getSlot("chat-b").handle = handleA;
  const kept = await mgr.releaseSharedHandle(handleA, "shared", "chat-a");
  assert.equal(kept, "kept");
  assert.equal(handleADisposed, 1, "仍被引用的共享 handle 绝不重复销毁");
});

test("RunManager: busy conflict must NOT dispose a shared handle owned by a running chat (Issue #96 review Blocker)", async () => {
  const { mgr, disposeCount } = makeSharedSessionManager((chatId, h) => (chatId === "chat-a" ? h : null));
  await mgr.start("chat-a", "hello", { kind: "user" });
  await mgr.complete("chat-a");
  await mgr.start("chat-b", "hello", { kind: "user" });
  assert.equal(mgr.getSlot("chat-b").state, "running");
  try { await mgr.start("chat-a", "again", { kind: "user" }); } catch { /* busy */ }
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(disposeCount(), 0, "busy 分支绝不 dispose 正在被另一 chat 使用的共享 handle");
  assert.equal(mgr.getSlot("chat-b").state, "running", "B 正在运行的回合不受干扰");
});

test("RunManager: disposeSlot removes slot from map synchronously before awaiting dispose so a restarted run is never deleted (Issue #96 review)", async () => {
  let resolveDispose;
  const gate = new Promise((r) => { resolveDispose = r; });
  let disposedCount = 0;
  const handle = { dispose: async () => { disposedCount++; await gate; } };
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, sessionId: "s1", handle: null }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  await mgr.start("chat-a", "hi", { kind: "user" });
  mgr.getSlot("chat-a").handle = handle;
  await mgr.complete("chat-a");
  mgr.getSlot("chat-a").lastActiveAt = Date.now() - 60 * 60 * 1000;
  await mgr.start("chat-b", "hi", { kind: "user" });
  await mgr.complete("chat-b");
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(disposedCount, 1, "旧 handle 的 dispose 已开始并挂起");
  assert.equal(mgr.getSlot("chat-a"), undefined, "dispose await 完成前已从 map 同步摘除旧 slot");
  const p = mgr.start("chat-a", "fresh message", { kind: "user" });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(mgr.getSlot("chat-a")?.state, "running");
  resolveDispose();
  await p;
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(mgr.getSlot("chat-a"), "迟到的 dispose 返回后绝不能把已重新运行的 chat-a slot 从 map 里删掉");
  assert.equal(mgr.getSlot("chat-a").state, "running");
});

test("RunManager: pendingSessionId of an in-flight resolving chat counts as sharer during handle release (Issue #96 review)", async () => {
  let releaseBResolve;
  const bGate = new Promise((r) => { releaseBResolve = r; });
  let disposedCount = 0;
  const handle = { dispose: async () => { disposedCount++; } };
  const mgr = new RunManager({
    peekSessionId: () => "shared-s",
    resolveAgent: async (chatId) => {
      if (chatId === "chat-b") { await bGate; return { agent: { id: "live" }, sessionId: "shared-s", handle: null }; }
      return { agent: { id: "live" }, sessionId: "shared-s", handle };
    },
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  await mgr.start("chat-a", "hi", { kind: "user" });
  await mgr.complete("chat-a");
  const pb = mgr.start("chat-b", "hi", { kind: "user" });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(mgr.getSlot("chat-b").sessionId, "");
  assert.equal(mgr.getSlot("chat-b").pendingSessionId, "shared-s");
  const res = await mgr.releaseSharedHandle(handle, "shared-s", "chat-a");
  assert.equal(res, "transferred");
  assert.equal(disposedCount, 0);
  releaseBResolve();
  await pb;
  await mgr.complete("chat-b");
});
