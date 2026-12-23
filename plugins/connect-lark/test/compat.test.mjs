// 跨版本模型目录兼容层（src/compat.ts）的契约测试。
//
// 版本断点实证（npm tarball 逐一核对，2026-12-23）：
//   DSH <= 0.2.3-alpha.3：sessionController.modelCatalog 存在；
//   DSH >= 0.2.3-alpha.4：modelController.catalog（操作名 models/catalog）。
// 两代 ModelCatalog 结构一致（default/routableProviders/groups/failures）。
import { test } from "node:test";
import assert from "node:assert/strict";

// 导入构建产物：同时证明 tsdown 打包后的 lib/index.mjs 真的导出了兼容层。
const { fetchModelCatalog } = await import("../lib/index.mjs");

const CATALOG = {
  default: { provider: "kimi", model: "k3.1-pro" },
  routableProviders: ["kimi"],
  groups: [{ id: "kimi", name: "Kimi", models: [{ id: "k3.1-pro", name: "k3.1-pro" }] }],
  failures: [],
};

test("fetchModelCatalog: 新 API 优先（modelController.catalog，DSH >= 0.2.3-alpha.4）", async () => {
  let viaNew = 0; let viaOld = 0;
  const ctx = {
    // 真实宿主 ctx 同形：ctx.get 软读（无 inject 要求），属性直读被代理拦截会抛。
    get(name) { if (name === "modelController") viaNew++; return name === "modelController" ? { catalog: async () => CATALOG } : undefined; },
    get sessionController() { viaOld++; throw new Error('cannot get property "sessionController" without inject'); },
  };
  const catalog = await fetchModelCatalog(ctx);
  assert.equal(catalog.default.model, "k3.1-pro");
  assert.equal(viaNew, 1, "should read via ctx.get exactly once");
  assert.equal(viaOld, 0, "must not touch the legacy API when the new one is present");
});

test("fetchModelCatalog: 旧 API 回退（sessionController.modelCatalog，DSH <= 0.2.3-alpha.3）", async () => {
  // 旧版宿主：没有 modelController 服务，ctx.get 返回 undefined；直读属性也可能抛。
  let viaOld = 0;
  const ctx = {
    get: () => undefined,
    get modelController() { throw new Error('cannot get required service "modelController" in inactive context'); },
    sessionController: {
      get modelCatalog() { viaOld++; return async () => CATALOG; },
    },
  };
  const catalog = await fetchModelCatalog(ctx);
  assert.equal(catalog.default.provider, "kimi");
  assert.equal(viaOld, 1, "legacy path must be exercised exactly once");
});

test("fetchModelCatalog: 纯对象 ctx（测试 mock / 无 get 方法的宿主）直读可用", async () => {
  const catalog = await fetchModelCatalog({
    modelController: { catalog: async () => CATALOG },
  });
  assert.equal(catalog.groups.length, 1);
  const legacy = await fetchModelCatalog({
    sessionController: { modelCatalog: async () => CATALOG },
  });
  assert.equal(legacy.default.model, "k3.1-pro");
});

test("fetchModelCatalog: catalog() 自身的业务错误要透传，不被误判成服务缺失", async () => {
  const ctx = {
    get: () => ({ catalog: async () => { throw new Error("provider credentials unavailable"); } }),
  };
  await assert.rejects(fetchModelCatalog(ctx), /provider credentials unavailable/);
});

test("fetchModelCatalog: 两代 API 都缺席时抛带版本线索的错（而非 TypeError）", async () => {
  await assert.rejects(
    fetchModelCatalog({ get: () => undefined }),
    /modelController\.catalog.*sessionController\.modelCatalog/s,
  );
});