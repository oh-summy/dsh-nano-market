// 发布一致性校验（release-plugin.yml 的门禁步骤）：任何不一致都以非零码拒绝发布。
import { readFileSync } from "node:fs";
const [name, expectedVersion] = process.argv.slice(2);
if (!name || !/^[A-Za-z0-9_-]+$/.test(name)) throw new Error("usage: node build/check-release-manifest.mjs <plugin-name> [expected-version]");
const p = JSON.parse(readFileSync(new URL(`../plugins/${name}/package.json`, import.meta.url), "utf8"));
if (p.name !== "@oh-summy/" + name) throw new Error(`manifest name mismatch: ${p.name} (expected @oh-summy/${name})`);
if (!p.engines || !p.engines.dsh) throw new Error("missing engines.dsh — market 索引会省略所有版本");
if (!p.dsh || !p.dsh.bundle || !p.dsh.bundle.patch) throw new Error("missing dsh.bundle.patch");
if (p.private === true) throw new Error("package.json private:true 会阻止 npm publish");
if (expectedVersion !== undefined && p.version !== expectedVersion) {
  throw new Error(`manifest version ${p.version} != release ${expectedVersion} —— tag 与 package.json 不同步，拒绝发布`);
}
console.log(`manifest OK: ${p.name}@${p.version}`);