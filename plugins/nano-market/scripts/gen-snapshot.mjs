// 生成本市场快照：把已发布的 dist/index.json 变成页签能直接吃的一小块数据。
//
// 为什么要它：页签首屏不该等网络。市场条目在发布时才变（一天最多一次），
// 而 GitHub Pages 的往返有几百毫秒——每次新开页面都要等，就是「点开卡一下」。
// 快照把首屏变成零网络；真正安装仍然用宿主搜索到的规格（见 client.js）。
//
// 目录是仓库根的 dist/index.json（根构建产出，CI 里先生成后构建插件）。
//
// 确定性：快照里不放任何时间戳。根索引每次构建都会写新的 generatedAt，
// 带着它就意味着每次 CI 都会写出与仓库里不同的 lib/，插件守卫必红、
// Pages 永远发不出去。快照的内容只由市场内容决定。
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { installTarget } from "./install-target.mjs";

const indexUrl = new URL("../../../dist/index.json", import.meta.url);
if (!existsSync(indexUrl)) {
  throw new Error(
    "gen-snapshot: 找不到 dist/index.json —— 先在仓库根运行 `npm run build`（它生成本市场发布的索引），再构建插件。",
  );
}
const index = JSON.parse(readFileSync(indexUrl, "utf8"));

// 宿主的 defaultVersion 规则：最高且非预发布。快照按同样的规则挑，
// 否则离线首屏那条路径可能指向一个预发布版本。
//
// 旧实现取「数组第一个稳定版」并依赖注释里「官方索引 semver 降序」的假设——
// 实测 dist/index.json 的 versions 是 npm packument 插入序 = **升序**（2026-12-24
// 实证：dsh-remote [0.7.0, 0.7.1]，旧实现选出 0.7.0），快照离线默认版本因此落后。
// 现改为按 semver 直接取最高，与数组顺序解耦；全预发布时回退到最高的预发布。
function semverTuple(version) {
  const [core, ...pre] = String(version).split("-");
  const nums = core.split(".").map((part) => (Number.isFinite(+part) ? +part : 0));
  return { nums, pre: pre.join("-") };
}
function compareVersions(a, b) {
  const x = semverTuple(a);
  const y = semverTuple(b);
  for (let i = 0; i < 3; i++) {
    if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
  }
  // 同核心版本：稳定版 > 预发布；预发布之间按字典序近似 npm 优先级
  if (!x.pre && y.pre) return 1;
  if (x.pre && !y.pre) return -1;
  return (x.pre > y.pre) - (x.pre < y.pre);
}
function highestOf(names) {
  return names.reduce((best, name) => (best === undefined || compareVersions(name, best) > 0 ? name : best), undefined);
}
function defaultVersionOf(versions) {
  const names = (versions || []).map((item) => item.version);
  const stable = names.filter((name) => !/-/.test(name));
  return highestOf(stable.length ? stable : names);
}
const entries = (index.plugins || []).map((plugin) => ({
  name: plugin.name,
  title: plugin.title,
  description: plugin.description,
  icon: plugin.icon,
  // dist/index.json 的 versions 按 npm packument 插入序排列（semver 升序）。
  // 快照不依赖顺序：defaultVersion 按 semver 取最高稳定版；宿主刷新成功后
  // 会换成它算好的「最高兼容版本」。
  versions: (plugin.versions || []).map((version) => ({
    version: version.version,
    engines: version.engines,
    install: installTarget(plugin.name, version),
  })),
  defaultVersion: defaultVersionOf(plugin.versions || []),
}));
const snapshot = { entries };
writeFileSync(new URL("../src/market-snapshot.json", import.meta.url), JSON.stringify(snapshot, null, 2) + "\n");
console.log(`market snapshot written: ${entries.length} plugin(s)`);
