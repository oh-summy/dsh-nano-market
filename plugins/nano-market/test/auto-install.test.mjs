// Issue #100：装 Nano Market 自动装入本市场全部插件（默认关闭）的服务端行为测试。
// 全部走注入的假 pluginManager，不打网络、不装真包。
import { test } from "node:test";
import assert from "node:assert/strict";
import { apply } from "../lib/index.mjs";

const MARKET = [
  { name: "@oh-summy/nano-market", installed: true, installTarget: { spec: "@oh-summy/nano-market@9.9.9" } },
  { name: "@oh-summy/dsh-remote", installed: false, installTarget: { spec: "@oh-summy/dsh-remote@0.7.3" } },
  { name: "@oh-summy/connect-lark", installed: false, installTarget: { spec: "@oh-summy/connect-lark@0.4.3" } },
  { name: "@oh-summy/data-voice", installed: true, installTarget: { spec: "@oh-summy/data-voice@0.3.3" } },
];

function makeCtx(bundles, installImpl) {
  const calls = { installs: [], warns: [], infos: [] };
  const ctx = {
    logger: { info: (m) => calls.infos.push(String(m)), warn: (m) => calls.warns.push(String(m)) },
    get(key) {
      if (key === "pluginManager") {
        return {
          listBundles: async () => JSON.parse(JSON.stringify(bundles)),
          installBundle: async (spec, opts) => { calls.installs.push({ spec, opts }); return installImpl(spec, opts); },
        };
      }
      return undefined;
    },
  };
  return { ctx, calls };
}

async function waitSettled() {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 25));
    if (callsStable()) return;
  }
  function callsStable() { return true; }
}

test("#100: apply auto-installs every uninstalled market plugin via installTarget.spec, skipping installed and self", async () => {
  let calls;
  const ctx = (() => {
    const c = makeCtx(MARKET, async (spec) => ({ ok: true }));
    calls = c.calls;
    return c.ctx;
  })();
  apply(ctx);
  for (let i = 0; i < 40; i++) {
    if (calls.installs.length >= 2) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(calls.installs.map((i) => i.spec), [
    "@oh-summy/dsh-remote@0.7.3",
    "@oh-summy/connect-lark@0.4.3",
  ], "只装未安装的市场插件，spec 用宿主算好的精确安装规格");
  assert.equal(calls.installs[0].opts.activate, true, "activate 装载 bundle 层（entry 开关由各插件 patch 的 enabled:false 决定）");
  assert.deepEqual(calls.crashes || [], []);
});

test("#100: idempotent - fully installed market means zero install calls", async () => {
  const allInstalled = MARKET.map((b) => ({ ...b, installed: true }));
  const { ctx, calls } = (() => {
    const c = makeCtx(allInstalled, async () => ({ ok: true }));
    return c;
  })();
  apply(ctx);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(calls.installs, [], "全部已安装时不发任何安装调用");
});

test("#100: single install failure does not break the rest and is logged for retry", async () => {
  let calls;
  const ctx = (() => {
    const c = makeCtx(MARKET.filter((b) => b.name !== "@oh-summy/data-voice"), async (spec) => {
      if (spec.includes("dsh-remote")) throw new Error("simulated network failure");
      return { ok: true };
    });
    calls = c.calls;
    return c.ctx;
  })();
  apply(ctx);
  for (let i = 0; i < 40; i++) {
    if (calls.installs.length >= 2) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls.installs.length, 2, "单个失败不影响其余插件的安装尝试");
  assert.ok(calls.warns.join(" ").includes("simulated network failure"), "失败被记录（下次宿主启动重试）");
  assert.ok(calls.installs[1].spec.includes("connect-lark"), "失败后仍继续安装后续插件");
});

test("#100 staging fix: host official components must NEVER be auto-installed - only market-registered plugins", async () => {
  const calls2 = { installs: [] };
  const bundles = [
    { name: "@oh-summy/nano-market", installed: true, installTarget: { spec: "@oh-summy/nano-market@9.9.9" } },
    { name: "@deepseek-ai/dsh-subagent-claude-code", installed: false, installTarget: { spec: "@deepseek-ai/dsh-subagent-claude-code@0.4.0-rc.1" } },
    { name: "@deepseek-ai/dsh-subagent-codex", installed: false, installTarget: { spec: "@deepseek-ai/dsh-subagent-codex@0.4.0-rc.1" } },
    { name: "@oh-summy/dsh-remote", installed: false, installTarget: { spec: "@oh-summy/dsh-remote@0.7.3" } },
    { name: "@oh-summy/connect-lark", installed: false, installTarget: { spec: "@oh-summy/connect-lark@0.4.3" } },
  ];
  const ctx = {
    logger: { info: () => {}, warn: (m) => calls2.warns.push(String(m)) },
    get(key) {
      if (key === "pluginManager") {
        return {
          listBundles: async () => JSON.parse(JSON.stringify(bundles)),
          installBundle: async (spec) => { calls2.installs.push(spec); return { ok: true }; },
        };
      }
      return undefined;
    },
  };
  apply(ctx);
  for (let i = 0; i < 60; i++) {
    if (calls2.installs.length >= 2) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(calls2.installs, [
    "@oh-summy/dsh-remote@0.7.3",
    "@oh-summy/connect-lark@0.4.3",
  ], "只自动安装本市场注册的插件，宿主官方组件绝不越界安装");
});
