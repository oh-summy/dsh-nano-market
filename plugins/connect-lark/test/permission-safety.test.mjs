import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolvePermissionAction, applyOwnedPermissionToAgent, createOrResumeAgent, passesWhitelist,
} from "../lib/index.mjs";

const CATALOG_OPTS = ["read-only", "workspace-write", "danger-full-access", "auto"].map((value) => ({ value, name: value }));

function makeHost({ defaultPreset = "danger-full-access", sessionPresets = {}, registerWorkspaceWrite = true } = {}) {
  const rawMap = new Map(Object.entries(sessionPresets));
  const keyOf = (s) => (typeof s === "string" ? s : (s && s.id) || String(s));
  const presetStore = { get: (s) => rawMap.get(keyOf(s)), set: (s, v) => rawMap.set(keyOf(s), v), has: (s) => rawMap.has(keyOf(s)) };
  const calls = [];
  const options = CATALOG_OPTS.filter((o) => registerWorkspaceWrite || o.value !== "workspace-write");
  const ctx = {
    agents: { get: () => undefined, create: async () => { throw new Error("not used in this test"); } },
    permissionPresets: {
      catalog: () => ({ options, defaultOptions: options, defaultPreset }),
      set(session, name) {
        const opts = ctx.permissionPresets.catalog().options;
        if (!opts.some((o) => o.value === name)) throw new Error("gateway/bad-request unknown preset " + name);
        rawMap.set(keyOf(session), name);
        calls.push(name);
      },
      current(session) { return rawMap.get(keyOf(session)) || defaultPreset; },
    },
  };
  return { ctx, presetStore, calls };
}

test("resolvePermissionAction：空串安全收窄 workspace-write，显式 follow-dsh 与显式 preset 区分清晰", () => {
  assert.deepEqual(resolvePermissionAction(""), { kind: "set", preset: "workspace-write" });
  assert.deepEqual(resolvePermissionAction(undefined), { kind: "set", preset: "workspace-write" });
  assert.deepEqual(resolvePermissionAction(null), { kind: "set", preset: "workspace-write" });
  assert.deepEqual(resolvePermissionAction("follow-dsh"), { kind: "follow-dsh" });
  assert.deepEqual(resolvePermissionAction("read-only"), { kind: "set", preset: "read-only" });
  assert.deepEqual(resolvePermissionAction("danger-full-access"), { kind: "set", preset: "danger-full-access" });
  assert.deepEqual(resolvePermissionAction("auto"), { kind: "set", preset: "auto" });
});

test("宿主默认 danger-full-access + 空配置：fresh 创建 / resume 恢复 / live 复用的 owned 会话都被设为 workspace-write", async () => {
  const { ctx, presetStore, calls } = makeHost({ defaultPreset: "danger-full-access" });
  const agentsMap = new Map();
  ctx.agents.get = (sid) => agentsMap.get(sid);
  ctx.agents.create = async ({ sessionId }) => { const a = { session: { id: sessionId } }; agentsMap.set(sessionId, a); return { agent: a }; };
  ctx.agents.resume = async ({ resumeSessionId }) => { const a = { session: { id: resumeSessionId } }; agentsMap.set(resumeSessionId, a); return { agent: a }; };

  // fresh create
  const r1 = await createOrResumeAgent(ctx, "s-fresh", { cwd: "/tmp" }, {}, "");
  assert.equal(presetStore.get(r1.agent.session), "workspace-write");
  // live 复用（把当前权限改回 danger 模拟外部变动，再复用仍收紧）
  presetStore.set(r1.agent.session, "danger-full-access");
  await createOrResumeAgent(ctx, "s-fresh", { cwd: "/tmp" }, {}, "");
  assert.equal(presetStore.get(r1.agent.session), "workspace-write", "live 复用仍强制安全收窄");
  // resume 恢复（绕过 get，模拟持久会话恢复路径）
  const r2 = await createOrResumeAgent(ctx, "s-resume", { cwd: "/tmp" }, {}, "");
  assert.equal(presetStore.get(r2.agent.session), "workspace-write");
  assert.ok(calls.every((p) => p === "workspace-write"), "所有权限写入都只写 workspace-write");
  assert.ok(presetStore.get(r1.agent.session) === "workspace-write");
  // 幂等：当前已是 workspace-write 时再复用不重复写 set
  const beforeCount = calls.length;
  await createOrResumeAgent(ctx, "s-fresh", { cwd: "/tmp" }, {}, "");
  assert.equal(calls.length, beforeCount, "当前已是目标预设时不重复写 set 事件");
});

test("follow-dsh 逃生门：fresh 不调用 set（宿主 pin 默认）；resume/live 既有会话保留自身权限，两种正反组合都不改写", async () => {
  // 组合 A：既有会话 danger + 宿主默认 workspace-write
  const a = makeHost({ defaultPreset: "workspace-write", sessionPresets: { live: "danger-full-access" } });
  const liveAgent = { session: { id: "live" } };
  a.ctx.agents.get = () => liveAgent;
  await createOrResumeAgent(a.ctx, "live", {}, {}, "follow-dsh");
  assert.equal(a.calls.length, 0, "live 会话绝不调用 set");
  assert.equal(a.presetStore.get(liveAgent.session), "danger-full-access", "保留该会话原本的 danger");
  assert.equal(a.ctx.permissionPresets.current(liveAgent.session), "danger-full-access", "current(session) 返回真实会话权限");

  // 组合 B：既有会话 read-only（安全） + 宿主默认 danger-full-access
  const b = makeHost({ defaultPreset: "danger-full-access", sessionPresets: { live2: "read-only" } });
  b.ctx.agents.get = () => ({ session: { id: "live2" } });
  await createOrResumeAgent(b.ctx, "live2", {}, {}, "follow-dsh");
  assert.equal(b.calls.length, 0);
  assert.equal(b.ctx.permissionPresets.current({ id: "live2" }), "read-only", "也不因宿主默认是 danger 把会话改成 danger");

  // fresh：不调用 set，宿主新建会话按其默认 pin
  const c = makeHost({ defaultPreset: "workspace-write" });
  let freshSession;
  c.ctx.agents.create = async () => { freshSession = { id: "fresh-follow" }; c.ctx.permissionPresets.current(freshSession); c.presetStore.set(freshSession, "workspace-write"); return { agent: { session: freshSession } }; };
  await createOrResumeAgent(c.ctx, "fresh-follow", {}, {}, "follow-dsh");
  assert.equal(c.calls.length, 0, "fresh follow-dsh 也不调 set");
  assert.equal(c.presetStore.get(freshSession), "workspace-write");
});

test("宿主未注册 workspace-write / auto / 显式预设时 fail loud，绝不回退成 danger 也不假装成功", () => {
  // workspace-write 未注册
  const h1 = makeHost({ defaultPreset: "danger-full-access", registerWorkspaceWrite: false });
  const s1 = { id: "s1" };
  assert.throws(() => applyOwnedPermissionToAgent(h1.ctx, { session: s1 }, "", "fresh"), /未注册权限预设「workspace-write」/);
  assert.equal(h1.calls.length, 0, "失败后绝不写任何其它预设");

  // auto 未注册
  const h2 = { permissionPresets: { catalog: () => ({ options: [{ value: "workspace-write" }] }), set() { throw new Error("should not reach"); } } };
  assert.throws(() => applyOwnedPermissionToAgent(h2, { session: { id: "s2" } }, "auto", "fresh"), /未注册权限预设「auto」/);

  // 宿主 set 自己抛错时也直接冒泡 fail loud（不吞错）
  const h3 = { permissionPresets: { catalog: () => ({ options: [{ value: "custom-x" }] }), set() { throw new Error("sandbox conflict with active terminal"); } } };
  assert.throws(() => applyOwnedPermissionToAgent(h3, { session: { id: "s3" } }, "custom-x", "existing"), /sandbox conflict/);
});

test("attach-gui 共享会话：即使 permissionPreset 配置为 danger 或空也绝不触发权限覆盖", async () => {
  const { ctx, calls } = makeHost({ defaultPreset: "workspace-write" });
  const guiAgent = { session: { id: "gui-shared" } };
  ctx.agents.get = () => guiAgent;
  await createOrResumeAgent(ctx, "gui-shared", {}, {}, "danger-full-access", "attach-gui");
  await createOrResumeAgent(ctx, "gui-shared", {}, {}, "", "attach-gui");
  assert.equal(calls.length, 0, "attach-gui 绝不调用 permissionPresets.set");
});

test("accessMode 文案与放行矩阵一致：app 模式无额外插件限制，list 只放行名单与管理员", () => {
  const appPlain = { accessMode: "app", openId: "", senderAllowlist: [], groupAllowlist: [] };
  assert.equal(passesWhitelist(appPlain, "c", "ou_any", "p2p"), true, "app 模式放行应用可用范围内用户（文案如实陈述）");
  const listPlain = { accessMode: "list", openId: "ou_owner", senderAllowlist: ["ou_a"], groupAllowlist: [] };
  assert.equal(passesWhitelist(listPlain, "c", "ou_a", "p2p", "ou_owner"), true);
  assert.equal(passesWhitelist(listPlain, "c", "ou_b", "p2p", "ou_owner"), false);
});
