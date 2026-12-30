import { test } from "node:test";
import assert from "node:assert/strict";
import { passesWhitelist, downloadInboundImage, MAX_IMAGE_BYTES, RunManager, resolveAgentModelOptions, createOrResumeAgent, fetchDirectoryUsers, listDirectoryUsers, startDirectoryService, formatDirectoryReason, describeUnresolvedUsers, directoryAllowedOrigins } from "../lib/index.mjs";


// ---- passesWhitelist ----

test("passesWhitelist: app scope defers to the Feishu app availability scope", () => {
  const plain = { accessMode: "app", openId: "", senderAllowlist: [], groupAllowlist: [] };
  assert.equal(passesWhitelist(plain, "chat-1", "ou_1", "p2p"), true);
  assert.equal(passesWhitelist(plain, "chat-1", "ou_1", "group"), true);
});

test("passesWhitelist: legacy open mode keeps the permissive behaviour", () => {
  const plain = { accessMode: "open", openId: "", senderAllowlist: [], groupAllowlist: [] };
  assert.equal(passesWhitelist(plain, "chat-1", "ou_1", "p2p"), true);
});

test("passesWhitelist: list mode denies anyone not granted", () => {
  const plain = { accessMode: "list", openId: "", senderAllowlist: ["ou_allowed"], groupAllowlist: [] };
  assert.equal(passesWhitelist(plain, "chat-1", "ou_allowed", "p2p"), true);
  assert.equal(passesWhitelist(plain, "chat-1", "ou_other", "p2p"), false);
  assert.equal(passesWhitelist(plain, "chat-1", "ou_other", "group"), false);
});

test("passesWhitelist: list mode always allows the tenant manager", () => {
  const plain = { accessMode: "list", openId: "", senderAllowlist: [], groupAllowlist: [] };
  assert.equal(passesWhitelist(plain, "chat-1", "ou_manager", "p2p", "ou_manager"), true);
  assert.equal(passesWhitelist(plain, "chat-1", "ou_other", "p2p", "ou_manager"), false);
});

test("passesWhitelist: list mode honours the openId field", () => {
  const plain = { accessMode: "list", openId: "ou_owner", senderAllowlist: [], groupAllowlist: [] };
  assert.equal(passesWhitelist(plain, "chat-1", "ou_owner", "p2p"), true);
  assert.equal(passesWhitelist(plain, "chat-1", "ou_other", "p2p"), false);
});

test("passesWhitelist: list mode gates groups by the group allowlist", () => {
  const plain = { accessMode: "list", openId: "", senderAllowlist: [], groupAllowlist: ["oc_allowed"] };
  assert.equal(passesWhitelist(plain, "oc_allowed", "ou_1", "group"), true);
  assert.equal(passesWhitelist(plain, "oc_other", "ou_1", "group"), false);
});

// ---- downloadInboundImage SSRF ----

test("downloadInboundImage: rejects non-https", async () => {
  await assert.rejects(() => downloadInboundImage("http://example.com/img.png"), /must be https/);
});

test("downloadInboundImage: rejects non-CDN host", async () => {
  await assert.rejects(() => downloadInboundImage("https://evil.com/img.png"), /host not in allowed/);
});

test("downloadInboundImage: rejects invalid URL", async () => {
  await assert.rejects(() => downloadInboundImage("not a url"), /invalid image URL/);
});

// ---- RunManager complete/cancelling ----

test("RunManager: complete() works after cancelling", async () => {
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, handle: { dispose: async () => {} } }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
    onComplete: () => {},
  });
  const slot = await mgr.start("chat-1", "hello", { kind: "user" });
  mgr.cancel("chat-1");
  assert.equal(slot.state, "cancelling");
  assert.ok(slot.cancelController?.signal.aborted);
});

test("RunManager: cancel on idle slot is a no-op", async () => {
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, handle: { dispose: async () => {} } }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  mgr.cancel("never-started");
  assert.equal(mgr.isRunning("never-started"), false);
});

test("RunManager: disposeAll works with no active runs", async () => {
  const mgr = new RunManager({
    resolveAgent: async () => ({ agent: { id: "a" }, handle: { dispose: async () => {} } }),
    buildMessage: () => ({ id: "m" }),
    subscribe: () => () => {},
    followup: () => {},
  });
  await mgr.disposeAll();
  assert.equal(mgr.list().length, 0);
});

test("resolveAgentModelOptions: empty route inherits DSH default model and effort", () => {
  const catalog = {
    default: { provider: "kimi", model: "k3.1-pro", reasoningEffort: "high" },
    groups: [],
  };
  assert.deepEqual(resolveAgentModelOptions({ provider: "", model: "", reasoningEffort: "" }, catalog), {
    provider: "kimi", model: "k3.1-pro", reasoningEffort: "high",
  });
});

test("resolveAgentModelOptions: selected model inherits its own default effort", () => {
  const catalog = {
    default: { provider: "kimi", model: "k3.1-pro", reasoningEffort: "high" },
    groups: [{ id: "kimi", models: [{ id: "other", reasoning: { defaultEffort: "low", efforts: [] } }] }],
  };
  assert.deepEqual(resolveAgentModelOptions({ provider: "kimi", model: "other", reasoningEffort: "" }, catalog), {
    provider: "kimi", model: "other", reasoningEffort: "low",
  });
});

test("resolveAgentModelOptions: explicit effort wins", () => {
  const catalog = { default: { provider: "kimi", model: "k3.1-pro", reasoningEffort: "high" }, groups: [] };
  assert.deepEqual(resolveAgentModelOptions({ provider: "", model: "", reasoningEffort: "max" }, catalog), {
    provider: "kimi", model: "k3.1-pro", reasoningEffort: "max",
  });
});


test("createOrResumeAgent: reuses a live agent without creating", async () => {
  const live = { id: "live" };
  const ctx = { agents: { get: () => live, create: async () => { throw new Error("must not create"); } }, permissionPresets: { set() {} } };
  const result = await createOrResumeAgent(ctx, "session-live", { cwd: "/tmp" }, {});
  assert.equal(result.agent, live);
  assert.equal(result.handle, null);
});

test("createOrResumeAgent: resumes a persisted session on duplicate create", async () => {
  const permStub = { set() {} };
  const resumed = { agent: { id: "resumed", session: {} }, dispose: async () => {} };
  const ctx = { agents: {
    get: () => undefined,
    create: async () => { throw new Error("session already exists"); },
    resume: async () => resumed,
  }, permissionPresets: permStub };
  const result = await createOrResumeAgent(ctx, "session-existing", { cwd: "/tmp" }, {});
  assert.equal(result.agent, resumed.agent);
  assert.equal(result.handle, resumed);
});

test("createOrResumeAgent: rethrows unrelated create failures", async () => {
  const ctx = { agents: {
    get: () => undefined,
    create: async () => { throw new Error("provider unavailable"); },
    resume: async () => { throw new Error("must not resume"); },
  } };
  await assert.rejects(() => createOrResumeAgent(ctx, "session-new", {}, {}), /provider unavailable/);
});


test("createOrResumeAgent: applies a selected permission preset to the live agent", async () => {
  const live = { id: "live", session: { id: "session-live" } };
  const calls = [];
  const ctx = {
    agents: { get: () => live },
    permissionPresets: { set: (session, name) => calls.push([session.id, name]) },
  };
  await createOrResumeAgent(ctx, "session-live", {}, {}, "workspace-write");
  assert.deepEqual(calls, [["session-live", "workspace-write"]]);
});


test("createOrResumeAgent: retries active write handle and reuses the live agent", async () => {
  const live = { id: "live" };
  let gets = 0;
  let creates = 0;
  const ctx = { agents: {
    get: () => (++gets === 3 ? live : undefined),
    create: async () => { creates++; throw new Error("session is already owned by an active write handle"); },
  }, permissionPresets: { set() {} } };
  const result = await createOrResumeAgent(ctx, "session-live", {}, {});
  assert.equal(result.agent, live);
  assert.equal(result.handle, null);
  assert.equal(gets, 3);
  assert.equal(creates, 2);
});


test("createOrResumeAgent: prefers sessionController's live agent", async () => {
  const live = { id: "live", session: {} };
  const ctx = {
    sessionController: { resolveAgent: async () => ({ agent: live }) },
    agents: { get: () => { throw new Error("must not call get"); }, create: async () => { throw new Error("must not create"); } },
    permissionPresets: { set() {} },
  };
  const result = await createOrResumeAgent(ctx, "session-live", {}, {});
  assert.equal(result.agent, live);
  assert.equal(result.sessionId, "session-live");
});

test("createOrResumeAgent: creates a fresh session when writer stays held", async () => {
  const created = { agent: { id: "fresh" }, dispose: async () => {} };
  const ctx = {
    sessionController: { resolveAgent: async () => ({ error: { code: "session/writer-held" } }) },
    agents: {
      get: () => undefined,
      create: async (options) => {
        if (options.sessionId === "session-live") throw new Error("active write handle");
        return created;
      },
      resume: async () => { throw new Error("active write handle"); },
    },
    permissionPresets: { set() {} },
  };
  const result = await createOrResumeAgent(ctx, "session-live", {}, {});
  assert.equal(result.agent, created.agent);
  assert.equal(result.handle, created);
  assert.notEqual(result.sessionId, "session-live");
  assert.ok(result.sessionId.startsWith("session-live:"));
});


// ---- 授权用户目录 ----

test("fetchDirectoryUsers: marks the tenant manager and lists users", async () => {
  const client = {
    contact: { v3: { user: { findByDepartment: async () => ({
      code: 0,
      data: { items: [
        { name: "陈鑫", open_id: "ou_owner", is_tenant_manager: true, email: "a@b.c" },
        { name: "李四", open_id: "ou_other", is_tenant_manager: false },
      ] },
    }) } } },
  };
  const result = await fetchDirectoryUsers(client);
  assert.equal(result.ok, true);
  assert.equal(result.users.length, 2);
  assert.equal(result.manager.openId, "ou_owner");
  assert.equal(result.manager.isManager, true);
  assert.equal(result.users[1].isManager, false);
});

test("fetchDirectoryUsers: reports permission failures without throwing", async () => {
  const client = {
    contact: { v3: { user: { findByDepartment: async () => ({ code: 99992402, msg: "field validation failed" }) } } },
  };
  const result = await fetchDirectoryUsers(client);
  assert.equal(result.ok, false);
  assert.match(result.reason, /field validation/);
  assert.equal(result.users.length, 0);
});

test("fetchDirectoryUsers: survives a thrown SDK error", async () => {
  const client = {
    contact: { v3: { user: { findByDepartment: async () => { throw new Error("network down"); } } } },
  };
  const result = await fetchDirectoryUsers(client);
  assert.equal(result.ok, false);
  assert.match(result.reason, /network down/);
});

test("listDirectoryUsers: rejects a non-zero Feishu code", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ code: 99992402, msg: "no permission" }) });
  const result = await listDirectoryUsers("token", fetchImpl);
  assert.equal(result.ok, false);
  assert.match(result.reason, /no permission/);
});

test("directory service serves the user list over loopback", async () => {
  const service = await startDirectoryService({
    directory: async () => ({ ok: true, users: [{ name: "陈鑫", openId: "ou_owner", isManager: true }], chats: [], manager: { name: "陈鑫", openId: "ou_owner", isManager: true } }),
    port: 0,
  });
  try {
    const response = await fetch("http://127.0.0.1:" + service.port + "/lark-api/directory");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.manager.openId, "ou_owner");
  } finally {
    await service.close();
  }
});

test("directory service rejects unknown paths", async () => {
  const service = await startDirectoryService({ directory: async () => ({ ok: true, users: [], chats: [] }), port: 0 });
  try {
    const response = await fetch("http://127.0.0.1:" + service.port + "/other");
    assert.equal(response.status, 404);
  } finally {
    await service.close();
  }
});





test("directory service refuses a foreign origin and allows a local one", async () => {
  const service = await startDirectoryService({
    directory: async () => ({ ok: true, users: [{ name: "Owner", openId: "ou_owner", isManager: true }], chats: [] }),
    allowedOrigins: new Set(["http://127.0.0.1:3080"]),
    port: 0,
  });
  try {
    // A page on any other site must not be able to read the tenant directory.
    const foreign = await fetch("http://127.0.0.1:" + service.port + "/lark-api/directory", {
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(foreign.status, 403);
    const foreignBody = await foreign.json();
    assert.equal(foreignBody.ok, false);
    assert.equal(foreignBody.users.length, 0);

    // The DSH page itself may read it.
    const local = await fetch("http://127.0.0.1:" + service.port + "/lark-api/directory", {
      headers: { Origin: "http://127.0.0.1:3080" },
    });
    assert.equal(local.status, 200);
    assert.equal(local.headers.get("access-control-allow-origin"), "http://127.0.0.1:3080");
  } finally {
    await service.close();
  }
});

test("fetchDirectoryUsers follows page_token so pages do not repeat", async () => {
  const seen = [];
  const client = {
    contact: { v3: { user: { findByDepartment: async ({ params }) => {
      seen.push(params.page_token ?? "");
      if (!params.page_token) {
        return { code: 0, data: {
          has_more: true,
          page_token: "p2",
          items: [{ name: "A", open_id: "ou_a", is_tenant_manager: false }],
        } };
      }
      return { code: 0, data: {
        has_more: false,
        items: [{ name: "B", open_id: "ou_b", is_tenant_manager: true }],
      } };
    } } } },
  };
  const result = await fetchDirectoryUsers(client);
  assert.equal(result.ok, true);
  assert.deepEqual(seen, ["", "p2"], "the second round must carry the page token");
  assert.equal(result.users.length, 2);
  assert.equal(result.manager.openId, "ou_b");
});


// ---- Issue #95：目录服务不信任 Origin: null ----

test("directory service never trusts Origin: null (Issue #95)", async () => {
  const service = await startDirectoryService({
    directory: async () => ({ ok: true, users: [], chats: [] }),
    allowedOrigins: directoryAllowedOrigins({}), // 走 apply 共用的生产构造函数，不自造白名单（否则旧代码也绿）
    port: 0,
  });
  try {
    // 沙箱页 / 本地文件页 / 隐身窗口会伪造 Origin: null——必须 403 且不带 CORS 放行头
    const nullOrigin = await fetch("http://127.0.0.1:" + service.port + "/lark-api/directory", {
      headers: { Origin: "null" },
    });
    assert.equal(nullOrigin.status, 403);
    assert.equal(nullOrigin.headers.get("access-control-allow-origin"), null);

    // 预检同样拒绝：OPTIONS 分支之前已经按 Origin 拦截
    const nullPreflight = await fetch("http://127.0.0.1:" + service.port + "/lark-api/directory", {
      method: "OPTIONS",
      headers: { Origin: "null" },
    });
    assert.equal(nullPreflight.status, 403);
    assert.equal(nullPreflight.headers.get("access-control-allow-origin"), null);

    // 真实页面来源不受影响
    const allowed = await fetch("http://127.0.0.1:" + service.port + "/lark-api/directory", {
      headers: { Origin: "http://127.0.0.1:3080" },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("access-control-allow-origin"), "http://127.0.0.1:3080");
  } finally {
    await service.close();
  }
});


// ---- Issue #42：通讯录错误诊断保真 + unresolved 处理 ----

test("listDirectoryUsers: 40004 + no dept authority maps to the data-scope guidance (Issue #42)", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({
    code: 40004,
    msg: "no dept authority error",
    error: { log_id: "log-1", helps: [{ description: "配置通讯录数据权限", url: "https://open.feishu.cn/document/configure-app-data-permissions" }] },
  }) });
  const result = await listDirectoryUsers("token", fetchImpl);
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes("通讯录数据权限范围（可见部门/人员范围）不足"), "data-scope guidance rendered verbatim");
  assert.ok(result.reason.includes("发布版本/通过审核生效"), "release/review reminder included");
  assert.match(result.reason, /40004/, "original code must stay visible");
  assert.match(result.reason, /no dept authority/, "original msg must stay visible");
  assert.equal(result.code, 40004);
  assert.equal(result.detail.logId, "log-1");
  assert.equal(result.detail.msg, "no dept authority error");
  assert.equal(result.detail.helps[0].url, "https://open.feishu.cn/document/configure-app-data-permissions");
});

test("listDirectoryUsers: 40004 without the no-dept-authority detail keeps the raw message (Issue #42)", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ code: 40004, msg: "some other 40004" }) });
  const result = await listDirectoryUsers("token", fetchImpl);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "some other 40004", "no detail match — never force the guidance");
  assert.equal(result.code, 40004);
});

test("listDirectoryUsers: lists permission violations and whitelists official helps (Issue #42)", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({
    code: 99991679,
    msg: "permission denied",
    error: {
      permission_violations: ["contact:department.organize:readonly", { scope: "contact:user.base:readonly", action: "read" }],
      helps: [
        { description: "如何申请权限", url: "https://open.feishu.cn/document/faq" },
        { link: "https://open.larksuite.com/document/help" },
        "https://open.feishu.cn/document/trouble-shooting",
        { url: "javascript:alert(1)" },
        { url: "https://evil.example.com/doc" },
      ],
    },
  }) });
  const result = await listDirectoryUsers("token", fetchImpl);
  assert.equal(result.ok, false);
  // 列出具体缺失 scope，且不武断写成「必须只开某一个 scope」
  assert.match(result.reason, /contact:department.organize:readonly/);
  assert.match(result.reason, /contact:user.base:readonly:read/);
  assert.match(result.reason, /多种通讯录只读权限组合/);
  assert.equal(result.detail.permissionViolations.length, 2);
  // helps 兼容三种形态；非官方域名/协议一律不保留
  assert.deepEqual(result.detail.helps.map((help) => help.url), [
    "https://open.feishu.cn/document/faq",
    "https://open.larksuite.com/document/help",
    "https://open.feishu.cn/document/trouble-shooting",
  ]);
  assert.equal(result.detail.helps[0].description, "如何申请权限");
});

test("fetchDirectoryUsers: preserves diagnostics from a thrown SDK error envelope (Issue #42)", async () => {
  const client = {
    contact: { v3: { user: { findByDepartment: async () => {
      const error = new Error("Request failed with status code 403");
      error.response = { data: { code: 99991672, msg: "permission denied", error: { log_id: "log-2" } } };
      throw error;
    } } } },
  };
  const result = await fetchDirectoryUsers(client);
  assert.equal(result.ok, false);
  assert.match(result.reason, /99991672/);
  assert.match(result.reason, /permission denied/);
  assert.equal(result.code, 99991672);
  assert.equal(result.detail.logId, "log-2");
});

test("formatDirectoryReason: unknown structures keep their original text (Issue #42)", () => {
  assert.equal(formatDirectoryReason("weird failure").reason, "weird failure");
  assert.equal(formatDirectoryReason(new Error("network down")).reason, "network down");
  const bareCode = formatDirectoryReason({ code: 42 });
  assert.equal(bareCode.reason, "directory request failed");
  assert.equal(bareCode.code, 42);
  const httpOnly = formatDirectoryReason(undefined, "HTTP 502");
  assert.equal(httpOnly.reason, "HTTP 502");
});

test("listDirectoryUsers: entries missing open_id become unresolved instead of unavailable (Issue #42)", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({
    code: 0,
    data: { items: [{ name: "张三", email: "z@example.cn" }, { name: "李四" }] },
  }) });
  const result = await listDirectoryUsers("token", fetchImpl);
  // 查询本身成功了：绝不能伪装成「无权限/网络失败」式 unavailable
  assert.equal(result.ok, true);
  assert.equal(result.users.length, 0);
  assert.equal(result.unresolvedCount, 2);
  assert.match(result.reason, /缺少 open_id/);
  assert.match(result.reason, /手填 open_id/);
});

test("listDirectoryUsers: partial unresolved counts ride along with resolved users (Issue #42)", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({
    code: 0,
    data: { items: [{ name: "A", open_id: "ou_a" }, { name: "B" }, { name: "C" }] },
  }) });
  const result = await listDirectoryUsers("token", fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.users.length, 1);
  assert.equal(result.users[0].openId, "ou_a");
  assert.equal(result.unresolvedCount, 2);
  // 部分成功时 reason 保持空（不制造「失败」假象），说明文案由 helper 供 UI 使用
  assert.equal(result.reason, undefined);
  assert.match(describeUnresolvedUsers(2), /缺少 open_id/);
});

test("fetchDirectoryUsers: unresolved entries do not break manager extraction (Issue #42)", async () => {
  const client = {
    contact: { v3: { user: { findByDepartment: async () => ({
      code: 0,
      data: { items: [
        { name: "Owner", is_tenant_manager: true },
        { name: "A", open_id: "ou_a", is_tenant_manager: false },
      ] },
    }) } } },
  };
  const result = await fetchDirectoryUsers(client);
  assert.equal(result.ok, true);
  assert.equal(result.users.length, 1);
  // 管理员记录缺 open_id → manager 保持为空，绝不拿残缺记录充当管理员，也不抛错
  assert.equal(result.manager, undefined);
  assert.equal(result.unresolvedCount, 1);
});

test("fetchDirectoryUsers: all entries missing open_id stay ok with an honest reason (Issue #42)", async () => {
  const client = {
    contact: { v3: { user: { findByDepartment: async () => ({
      code: 0,
      data: { items: [{ name: "张三", email: "z@example.cn" }, { name: "李四" }] },
    }) } } },
  };
  const result = await fetchDirectoryUsers(client);
  assert.equal(result.ok, true);
  assert.equal(result.users.length, 0);
  assert.equal(result.unresolvedCount, 2);
  assert.match(result.reason, /缺少 open_id/);
});
