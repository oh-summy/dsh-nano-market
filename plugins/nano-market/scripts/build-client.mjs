// Wraps client-src/client.js into the dsh client-module facade (lib/client.js),
// mirroring the official inventory client's shape:
// window.__ModuleLoader__.load({ id, factory: (require) => { var module={exports:{}}; ...; return module.exports } }).
// The body gets React from the platform module table via the factory's require.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

// 市场快照先行：条目在构建期就确定（catalog → dist/index.json → 快照），
// 页签首屏因此不需要等网络。
const snapshot = JSON.parse(readFileSync(new URL("../src/market-snapshot.json", import.meta.url), "utf8"));
// 纯逻辑（normalizeEntry / updateTarget / updatePayloadOf…）先拼进包体：客户端直接可见，
// 测试则直接 import 源文件（ESM 导出）做行为级验证——同一份实现，两条消费路径。
const logic = readFileSync(new URL("../client-src/market-logic.js", import.meta.url), "utf8").replace(/^export /gm, "");
const body = logic + "\n" + readFileSync(new URL("../client-src/client.js", import.meta.url), "utf8");
const { name } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
// 构建期守卫：market-logic.js 的 SELF_PACKAGE 必须等于本包名，否则「市场不列出自己」静默失效。
const selfMatch = logic.match(/SELF_PACKAGE\s*=\s*"([^"]+)"/);
if (!selfMatch || selfMatch[1] !== name) {
  throw new Error(
    "market-logic.js 的 SELF_PACKAGE（" + (selfMatch ? selfMatch[1] : "未找到") +
    "）与 package.json 的 name（" + name + "）不一致——市场会把自己的条目列进管理页。",
  );
}
const out = `window.__ModuleLoader__.load({
\tid: ${JSON.stringify(name)},
\tfactory: (require) => {
\t\tvar module = { exports: {} };
\t\tvar exports = module.exports;
\t\tObject.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
\t\tconst React = require("react");
\t\tconst MARKET_SNAPSHOT = ${JSON.stringify(snapshot)};
\t\t${body}
\t\texports.apply = apply;
\t\texports.inject = inject;
\t\treturn module.exports;
\t}
});
`;
mkdirSync(new URL("../lib", import.meta.url), { recursive: true });
writeFileSync(new URL("../lib/client.js", import.meta.url), out);
console.log("lib/client.js written (" + out.length + " bytes)");
