// 跨 DSH 版本兼容层。
//
// 实测版本断点（npm tarball 逐一核过）：
//   - DSH <= 0.2.3-alpha.3：sessionController.modelCatalog() 存在，modelController 服务不存在；
//   - DSH >= 0.2.3-alpha.4（含全部 0.3.0-rc.*）：sessionController.modelCatalog 被移除，
//     目录搬到 settings-controller 的 modelController 服务（操作名 models/catalog）。
// 两代返回的 ModelCatalog 结构一致（default / routableProviders / groups / failures），
// 仅类型声明搬家（ModelSelection → ModelCatalogSelection），消费方代码无需改动。

import type { CatalogProviderView } from "./cards.js";

/** 两代 API 共有的目录形状（只声明插件实际消费的字段）。 */
export interface ModelCatalogShape {
  readonly default: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string };
  readonly routableProviders?: readonly string[];
  readonly groups: ReadonlyArray<CatalogProviderView>;
  readonly failures?: readonly unknown[];
}

/**
 * 软读一个宿主服务：优先 ctx.get（cordis 的无 inject 要求软读，服务缺失返回 undefined），
 * 不可用或未提供时再尝试直读属性。直读包 try/catch：cordis 代理在服务不存在时
 * 即使可选链也会抛 "cannot get property … without inject"（reflect.ts get trap），
 * 所以跨版本探测不能依赖可选链，必须逐点吞掉缺失错误。
 */
function softService(ctx: unknown, name: string): unknown {
  const c = ctx as ({ get?: (name: string) => unknown } & Record<string, unknown>) | null | undefined;
  if (c && typeof c.get === "function") {
    try {
      const viaGet = c.get(name);
      if (viaGet !== undefined && viaGet !== null) return viaGet;
    } catch { /* get 不可用或名字未提供 → 落到直读 */ }
  }
  try {
    return c?.[name];
  } catch {
    return undefined; // 服务在该 DSH 版本不存在
  }
}

/**
 * 读取模型目录：新 API（modelController.catalog，DSH >= 0.2.3-alpha.4）优先，
 * 旧 API（sessionController.modelCatalog，DSH <= 0.2.3-alpha.3）回退。
 * 两边都没有时抛出带版本线索的错误，而不是裸 TypeError。
 */
export async function fetchModelCatalog(ctx: unknown): Promise<ModelCatalogShape> {
  const modelController = softService(ctx, "modelController") as
    | { catalog?: () => Promise<ModelCatalogShape> | ModelCatalogShape }
    | undefined | null;
  const viaModelController = modelController?.catalog;
  if (typeof viaModelController === "function") {
    return await viaModelController.call(modelController);
  }
  const sessionController = softService(ctx, "sessionController") as
    | { modelCatalog?: () => Promise<ModelCatalogShape> | ModelCatalogShape }
    | undefined | null;
  const viaSessionController = sessionController?.modelCatalog;
  if (typeof viaSessionController === "function") {
    return await viaSessionController.call(sessionController);
  }
  throw new Error(
    "model catalog unavailable on this DSH build: neither modelController.catalog (DSH >= 0.2.3-alpha.4) " +
    "nor sessionController.modelCatalog (DSH <= 0.2.3-alpha.3) is present",
  );
}
