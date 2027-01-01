#!/usr/bin/env node
// datavoice-skills.mjs — 数说分析 Skill 一键安装/更新/卸载独立脚本（不装数说插件也能独立使用）。
// 单文件零第三方 npm 依赖：从 npm registry（默认）或 GitHub tarball 下载 @oh-summy/data-voice 包，只提取其中的 skills/ 与 skill-sync-core.mjs，
// 复用包内自带版本匹配的同步引擎写入 ~/.agents/skills/（支持 DSH_AGENTS_HOME 与 --dir 覆盖），绝不安装插件本体、绝不运行任何 npm 生命周期脚本。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const PKG_NAME = "@oh-summy/data-voice";
const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const REPO_TARBALL_PREFIX = "oh-summy/dsh-nano-market";
const MANIFEST_NAME = ".datavoice-managed.json";
const LOCAL_SKILL_NAMES = ["datavoice-processing", "datavoice-analysis", "datavoice-insight"];
const LF = String.fromCharCode(10);
const NUL = String.fromCharCode(0);

const HELP = [
  "数说分析 Skill 独立安装/更新工具（无需安装数说插件）",
  "",
  "包含 3 个标准 Skill：datavoice-processing（数据加工处理）、datavoice-analysis（指标分析）、datavoice-insight（深度洞察）。",
  "安装后位于用户级技能目录（默认 ~/.agents/skills/），DSH 会在文件变化后自动发现并热重载，无需重启。",
  "",
  "用法：",
  "  node datavoice-skills.mjs                         一键安装或更新到最新正式版（幂等，默认保留用户手改）",
  "  node datavoice-skills.mjs --version 0.4.0         安装/回滚到指定的精确版本",
  "  node datavoice-skills.mjs --ref main              从 GitHub 指定分支/tag 获取预览版 Skill（用户明确要求尝鲜时使用）",
  "  node datavoice-skills.mjs --check                 只检查是否有官方更新或冲突，不写盘（有更新退出码为 10）",
  "  node datavoice-skills.mjs --dry-run               预览本次将写入/保留哪些文件，不写盘",
  "  node datavoice-skills.mjs --policy <策略>         冲突策略：keep-local（默认，保留手改）/ overwrite（覆盖为官方）/ pin-local（固定本地）",
  "  node datavoice-skills.mjs --dir <目录>            指定目标 skills 目录（默认按 DSH_AGENTS_HOME 或 ~/.agents/skills）",
  "  node datavoice-skills.mjs --force-takeover        接管已存在的同名非托管目录（会先完整备份原目录）",
  "  node datavoice-skills.mjs --uninstall             卸载由数说托管的文件（离线执行；保留你手改过的文件与自建目录）",
  "  node datavoice-skills.mjs --json                  以 JSON 格式输出结果（便于脚本集成）",
  "",
  "在线管道一键安装/更新：",
  "  curl -fsSL https://raw.githubusercontent.com/oh-summy/dsh-nano-market/main/plugins/data-voice/scripts/datavoice-skills.mjs | node",
  "退出码：0=成功/已最新；10（仅 --check 时）=有官方更新可用；其它非 0=执行失败。",
  "",
].join(LF);

function parseCliArgs(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) { opt[key] = next; i++; }
    else opt[key] = true;
  }
  return opt;
}

function resolveTargetSkillsDir(opt) {
  if (opt.dir && String(opt.dir).trim()) return path.resolve(String(opt.dir).trim());
  if (opt["agents-home"] && String(opt["agents-home"]).trim()) return path.join(path.resolve(String(opt["agents-home"]).trim()), "skills");
  const envHome = process.env.DSH_AGENTS_HOME && String(process.env.DSH_AGENTS_HOME).trim() ? String(process.env.DSH_AGENTS_HOME).trim() : "";
  const root = envHome || path.join(os.homedir(), ".agents");
  return path.join(root, "skills");
}

/** 极简跨平台 tar 解包（支持 ustar、GNU longname L 与 PAX 扩展头 x 的 path 字段） */
function parseTarBuffer(buf) {
  const files = [];
  let offset = 0;
  let longName = null;
  let paxPath = null;
  const readStr = (start, len) => {
    const slice = buf.subarray(offset + start, offset + start + len);
    let end = slice.length;
    for (let i = 0; i < slice.length; i++) if (slice[i] === 0) { end = i; break; }
    return slice.subarray(0, end).toString("utf8");
  };
  while (offset + 512 <= buf.length) {
    const head = buf.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) if (head[i] !== 0) { allZero = false; break; }
    if (allZero) break;
    const name = readStr(0, 100);
    const prefix = readStr(345, 155);
    const sizeStr = readStr(124, 12).split(NUL).join("").split(" ").join("").trim();
    const size = parseInt(sizeStr || "0", 8) || 0;
    const type = String.fromCharCode(head[156] || 48);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (type === "x" || type === "X") {
      const txt = buf.subarray(dataStart, dataEnd).toString("utf8");
      for (const line of txt.split(LF)) {
        const sp = line.indexOf(" ");
        if (sp < 0) continue;
        const kv = line.slice(sp + 1);
        const eq = kv.indexOf("=");
        if (eq < 0) continue;
        if (kv.slice(0, eq) === "path") paxPath = kv.slice(eq + 1);
      }
      continue;
    }
    if (type === "L") {
      longName = buf.subarray(dataStart, dataEnd).toString("utf8").replace(/[\x00\r\n]+$/g, "");
      continue;
    }
    const finalName = paxPath || longName || (prefix ? prefix + "/" + name : name);
    paxPath = null; longName = null;
    if (type === "0" || head[156] === 0) files.push({ name: finalName, data: buf.subarray(dataStart, dataEnd) });
  }
  return files;
}

async function fetchBuffer(url, timeoutMs = 90000) {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "datavoice-skills-cli/1.0" } });
  if (!res.ok) throw new Error("下载失败 HTTP " + res.status + "：" + url);
  return Buffer.from(await res.arrayBuffer());
}

async function resolvePackageSource(opt) {
  if (opt.ref) {
    const ref = String(opt.ref).trim();
    const url = "https://codeload.github.com/" + REPO_TARBALL_PREFIX + "/tar.gz/" + encodeURIComponent(ref);
    const gz = await fetchBuffer(url);
    return { pkgVersion: "ref-" + ref, entries: parseTarBuffer(zlib.gunzipSync(gz)), mode: "git" };
  }
  const registry = String(opt.registry || DEFAULT_REGISTRY).replace(/\/+$/, "");
  const metaUrl = registry + "/" + encodeURIComponent(PKG_NAME);
  const metaRes = await fetch(metaUrl, { redirect: "follow", signal: AbortSignal.timeout(45000), headers: { "user-agent": "datavoice-skills-cli/1.0" } });
  if (!metaRes.ok) throw new Error("查询 npm registry 失败 HTTP " + metaRes.status + "（" + metaUrl + "）");
  const meta = await metaRes.json();
  const targetVer = opt.version ? String(opt.version).trim() : String((meta["dist-tags"] && meta["dist-tags"].latest) || "");
  const info = meta.versions && meta.versions[targetVer];
  if (!info || !info.dist || !info.dist.tarball) throw new Error("npm registry 上找不到版本 " + targetVer + " 的安装包");
  const gz = await fetchBuffer(info.dist.tarball);
  return { pkgVersion: targetVer, entries: parseTarBuffer(zlib.gunzipSync(gz)), mode: "npm" };
}

function materializeSkillsFromTarball(source, tmpDir) {
  const skillsOutDir = path.join(tmpDir, "bundled-skills");
  fs.mkdirSync(skillsOutDir, { recursive: true });
  let coreText = null;
  let skillFileCount = 0;
  for (const f of source.entries) {
    const parts = f.name.split("/");
    let rel = null;
    if (source.mode === "npm" && parts[0] === "package") rel = parts.slice(1).join("/");
    else {
      const idx = parts.indexOf("plugins");
      if (idx > 0 && parts[idx + 1] === "data-voice") rel = parts.slice(idx + 2).join("/");
    }
    if (!rel) continue;
    if (rel.startsWith("skills/") && !rel.endsWith("/")) {
      const outP = path.join(skillsOutDir, rel.slice("skills/".length));
      if (!path.resolve(outP).startsWith(path.resolve(skillsOutDir) + path.sep)) continue;
      fs.mkdirSync(path.dirname(outP), { recursive: true });
      fs.writeFileSync(outP, f.data, { mode: rel.includes("/scripts/") && rel.endsWith(".mjs") ? 0o755 : 0o644 });
      skillFileCount++;
    } else if (rel === "scripts/skill-sync-core.mjs") {
      coreText = f.data.toString("utf8");
    }
  }
  if (!skillFileCount) throw new Error("下载的包中未找到 skills/ 目录（该版本可能尚未内置独立 Skill）");
  if (!coreText) throw new Error("下载的包中未找到同步引擎 scripts/skill-sync-core.mjs");
  const corePath = path.join(tmpDir, "skill-sync-core.mjs");
  fs.writeFileSync(corePath, coreText, "utf8");
  return { skillsOutDir, corePath };
}

function runUninstallOffline(opt) {
  const targetSkillsDir = resolveTargetSkillsDir(opt);
  const backupRoot = opt["backup-dir"] ? String(opt["backup-dir"]) : path.join(os.homedir(), ".datavoice", "skill-backups");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const removedSkills = [], keptUserFiles = [];
  const hashOf = (s) => createHash("sha256").update(s, "utf8").digest("hex");
  for (const name of LOCAL_SKILL_NAMES) {
    const tDir = path.join(targetSkillsDir, name);
    const mPath = path.join(tDir, MANIFEST_NAME);
    if (!fs.existsSync(mPath)) continue;
    let manifest = null;
    try { const m = JSON.parse(fs.readFileSync(mPath, "utf8")); if (m && m.managedBy === "data-voice") manifest = m; } catch {}
    if (!manifest) continue;
    const bakDir = path.join(backupRoot, stamp, name + ".uninstall");
    fs.cpSync(tDir, bakDir, { recursive: true });
    const walk = (sub, prefix) => {
      const p = sub ? path.join(tDir, sub) : tDir;
      for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
        if (ent.name === MANIFEST_NAME) continue;
        const rel = prefix ? prefix + "/" + ent.name : ent.name;
        if (ent.isDirectory()) walk(rel, rel);
        else if (ent.isFile()) {
          const curH = hashOf(fs.readFileSync(path.join(tDir, rel), "utf8"));
          const prevH = manifest.files ? manifest.files[rel] : undefined;
          const pinRaw = manifest.pinned && manifest.pinned[rel];
          const pinH = pinRaw && typeof pinRaw === "object" ? pinRaw.localHash : pinRaw;
          if (prevH && (curH === prevH || curH === pinH)) fs.unlinkSync(path.join(tDir, rel));
          else keptUserFiles.push(name + "/" + rel);
        }
      }
    };
    walk("", "");
    fs.unlinkSync(mPath);
    const prune = (sub) => {
      const p = sub ? path.join(tDir, sub) : tDir;
      if (!fs.existsSync(p)) return;
      for (const ent of fs.readdirSync(p, { withFileTypes: true })) if (ent.isDirectory()) prune(sub ? sub + "/" + ent.name : ent.name);
      if (fs.existsSync(p) && fs.readdirSync(p).length === 0) { try { fs.rmdirSync(p); } catch {} }
    };
    prune("");
    removedSkills.push(name);
  }
  return { targetSkillsDir, removedSkills, keptUserFiles, uninstalled: true };
}

function printHumanSummary(res) {
  if (res.uninstalled) {
    console.log("已卸载数说托管文件：" + (res.removedSkills.join("、") || "（没有托管记录，未改动任何目录）"));
    if (res.keptUserFiles.length) console.log("保留了你修改或自建的文件（未删除）：" + LF + "  - " + res.keptUserFiles.join(LF + "  - "));
    console.log("安全备份位置：" + path.join(os.homedir(), ".datavoice", "skill-backups"));
    return;
  }
  console.log("目标目录：" + res.targetSkillsDir);
  if (res.sourceVersion) console.log("包来源版本：" + res.sourceVersion + (res.installedManagedVersion ? "（本地托管基线版本：" + res.installedManagedVersion + "）" : ""));
  if (res.checkOnly) {
    if (res.updateAvailable && res.conflictCount > 0) console.log("状态：有官方更新或 " + res.conflictCount + " 处冲突待处理（去掉 --check 运行可按策略处理）。");
    else if (res.updateAvailable) console.log("状态：有官方更新可用（去掉 --check 运行本脚本即可一键更新）。");
    else if (res.conflictCount > 0) console.log("状态：无待更新的非冲突文件，但有 " + res.conflictCount + " 处用户与官方同时修改的冲突。");
    else console.log("状态：已是最新。");
    return;
  }
  if (res.dryRun) { console.log("dry-run 预览：官方待写入文件 " + res.pendingUpdates + " 个，冲突文件 " + res.conflictCount + " 个（未写盘）。"); return; }
  for (const r of res.results || []) {
    if (r.unmanaged) { console.log("  [" + r.name + "] 跳过（同名非托管目录已保护，如需接管请加 --force-takeover）"); continue; }
    console.log("  [" + r.name + "] " + r.action + " — 写入/更新 " + r.written + " 个文件，删除过时 " + r.removed + " 个文件" + (r.conflicts ? "，保留你的本地冲突修改 " + r.conflicts + " 处" : ""));
  }
  if (res.conflictCount > 0) {
    console.log("提示：有 " + res.conflictCount + " 个文件你和官方都改了，已默认保留你的修改。可选处理：");
    console.log("  1) 重跑加 --policy overwrite（放弃手改）或 --policy pin-local（固定本地版本不再提醒）；");
    console.log("  2) 安装数说插件后在「设置 → 分析 Skill」里点「AI 合并冲突」预览融合双方修改后确认写入。");
  }
  console.log("完成。DSH 会在文件变更后自动发现并重载 Skill（无需重启 DSH）。");
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) { process.stdout.write(HELP); return; }
  const opt = parseCliArgs(argv);
  if (opt.uninstall) {
    const u = runUninstallOffline(opt);
    if (opt.json) process.stdout.write(JSON.stringify(u, null, 2) + LF); else printHumanSummary(u);
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "datavoice-skills-"));
  try {
    const source = await resolvePackageSource(opt);
    const mat = materializeSkillsFromTarball(source, tmpDir);
    const core = await import(pathToFileURL(mat.corePath).href);
    const targetSkillsDir = resolveTargetSkillsDir(opt);
    const policy = opt.policy ? String(opt.policy) : "keep-local";
    const manifestPath = path.join(targetSkillsDir, "datavoice-processing", MANIFEST_NAME);
    let localVer = null;
    try { if (fs.existsSync(manifestPath)) localVer = JSON.parse(fs.readFileSync(manifestPath, "utf8")).version || null; } catch {}
    if (opt.check || opt["dry-run"]) {
      const statuses = core.inspectSkillStatus({ bundledSkillsDir: mat.skillsOutDir, targetSkillsDir });
      const pendingUpdates = statuses.reduce((a, s) => a + (s.pendingWrites || 0), 0);
      const conflictCount = statuses.reduce((a, s) => a + ((s.conflicts || []).length), 0);
      const updateAvailable = pendingUpdates > 0 || conflictCount > 0 || statuses.some((s) => s.action === "update" || s.action === "install");
      const res = { targetSkillsDir, sourceVersion: source.pkgVersion, installedManagedVersion: localVer, checkOnly: Boolean(opt.check), dryRun: Boolean(opt["dry-run"]), updateAvailable, pendingUpdates, conflictCount, skills: statuses };
      if (opt.json) process.stdout.write(JSON.stringify(res, null, 2) + LF); else printHumanSummary(res);
      process.exitCode = opt.check && updateAvailable ? 10 : 0;
      return;
    }
    const syncOut = core.syncSkills({
      bundledSkillsDir: mat.skillsOutDir, targetSkillsDir,
      pluginVersion: source.pkgVersion, policy,
      forceTakeover: Boolean(opt["force-takeover"]),
    });
    const afterStatus = core.inspectSkillStatus({ bundledSkillsDir: mat.skillsOutDir, targetSkillsDir });
    const conflictCount = afterStatus.reduce((a, s) => a + ((s.conflicts || []).length), 0);
    const res = Object.assign({}, syncOut, { sourceVersion: source.pkgVersion, installedManagedVersion: source.pkgVersion, conflictCount });
    if (opt.json) process.stdout.write(JSON.stringify(res, null, 2) + LF); else printHumanSummary(res);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((e) => {
  process.stderr.write("datavoice-skills 失败: " + (e && e.message ? e.message : String(e)) + LF);
  process.exitCode = 1;
});
