// Build the DSH browser module for the data-voice sidebar panel, @ composer dock and starter cards.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";

const clientSrc = readFileSync(new URL("../client-src/client.js", import.meta.url), "utf8");
const sharedRoot = new URL("../../../packages/ui-essentials/src/", import.meta.url);
const sharedUiRaw = ["icons.js", "palette.js", "resolver.js", "recent.js", "tokens-ui.js", "picker.js", "confirm-button.js"].map((f) => readFileSync(new URL(f, sharedRoot), "utf8")).join("\n\n");
const layoutRaw = readFileSync(new URL("../client-src/starter-layout.mjs", import.meta.url), "utf8");
// 剥离纯逻辑模块的 export 关键字，内联为同一模块工厂作用域的普通函数/常量（icons 在前，layout 内可引用）
const sharedUiJs = sharedUiRaw.replace(/^import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "").replace(/^export\s+(const|function)\s+/gm, "$1 ");
const layoutJs = layoutRaw.replace(/^import\s+.*$/gm, "").replace(/^export\s+(const|function)\s+/gm, "$1 ");
const panelJs = readFileSync(new URL("../client-src/starter-panel.js", import.meta.url), "utf8");

const anchor = 'const KIND_LABEL = ';
const anchorIdx = clientSrc.indexOf(anchor);
if (anchorIdx < 0) throw new Error("client-src/client.js 缺少 KIND_LABEL 锚点，无法内联快捷卡片纯函数");
const lineEnd = clientSrc.indexOf("\n", anchorIdx);
if (lineEnd < 0) throw new Error("client-src/client.js KIND_LABEL 行异常");
const body = clientSrc.slice(0, lineEnd + 1) + "\n" + sharedUiJs + "\n" + layoutJs + "\n" + clientSrc.slice(lineEnd + 1) + "\n\n" + panelJs + "\n";

const { name } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const out = "window.__ModuleLoader__.load({\n" +
  "\tid: " + JSON.stringify(name) + ",\n" +
  "\tfactory: (require) => {\n" +
  "\t\tvar module = { exports: {} };\n" +
  "\t\tvar exports = module.exports;\n" +
  '\t\tObject.defineProperty(exports, Symbol.toStringTag, { value: "Module" });\n' +
  '\t\tconst React = require("react");\n' +
  "\t\t" + body + "\n" +
  "\t\texports.apply = apply;\n" +
  "\t\texports.inject = inject;\n" +
  "\t\treturn module.exports;\n" +
  "\t}\n" +
  "});\n";

// 语法门禁：client-src 是纯 JS（tsc 不检查），写盘前必须能编译成合法 Script
new vm.Script(out, { filename: "lib/client.js" });
mkdirSync(new URL("../lib", import.meta.url), { recursive: true });
writeFileSync(new URL("../lib/client.js", import.meta.url), out);
console.log("lib/client.js written (" + out.length + " bytes)");
