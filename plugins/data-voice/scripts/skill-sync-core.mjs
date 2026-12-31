// datavoice 分析 Skill 同步核心（纯 JS 零第三方依赖）
// 同时被两处消费（单一事实源）：
//   1) 数说插件后端 src/skill-sync.ts（启动自动同步 + 侧边栏动作 + AI 合并冲突）；
//   2) 独立一键脚本 scripts/datavoice-skills.mjs（从下载的 npm 包中直接 import 本文件，无需安装插件）。
// 安全原则：三方哈希比对（上次官方写入基线 / 本地当前文件 / 新官方文件）保护用户手改；非托管同名目录默认绝不覆盖；
//           所有写入前先备份原文件到独立备份目录，原子写盘，绝不留半截文件。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

export const MANAGED_SKILL_NAMES = Object.freeze(["datavoice-processing", "datavoice-analysis", "datavoice-insight"]);
export const MANIFEST_FILE = ".datavoice-managed.json";
export const SYNC_POLICIES = Object.freeze(["keep-local", "overwrite", "pin-local", "ai-merge"]);

export function sha256Text(text) {
  return crypto.createHash("sha256").update(String(text), "utf8").digest("hex");
}

export function defaultBackupDir() {
  return path.join(os.homedir(), ".datavoice", "skill-backups");
}

/** 解析目标 skills 目录：显式 skillsDir > 显式 agentsHome > 环境 DSH_AGENTS_HOME > ~/.agents/skills（与 DSH skill-filesystem 一致） */
export function resolveSkillsDir(opts = {}) {
  const explicit = opts.skillsDir || opts.targetSkillsDir || opts.dir;
  if (explicit && String(explicit).trim()) return path.resolve(String(explicit).trim());
  const env = opts.env || process.env;
  if (opts.agentsHome && String(opts.agentsHome).trim()) return path.join(path.resolve(String(opts.agentsHome).trim()), "skills");
  const envHome = env && env.DSH_AGENTS_HOME ? String(env.DSH_AGENTS_HOME).trim() : "";
  const root = envHome ? envHome : path.join(os.homedir(), ".agents");
  return path.join(root, "skills");
}

/** 递归列出 skill 目录内所有相对 POSIX 路径文件（忽略托管清单与 .DS_Store） */
export function listRelativeFiles(dir) {
  const out = [];
  const walk = (sub, prefix) => {
    const full = sub ? path.join(dir, sub) : dir;
    const ents = fs.readdirSync(full, { withFileTypes: true });
    for (const ent of ents) {
      if (ent.name === MANIFEST_FILE || ent.name === ".DS_Store") continue;
      const rel = prefix ? prefix + "/" + ent.name : ent.name;
      if (ent.isDirectory()) walk(rel, rel);
      else if (ent.isFile()) out.push(rel);
    }
  };
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) walk("", "");
  return out.sort();
}

export function readSkillFilesMap(skillDir) {
  const map = {};
  for (const rel of listRelativeFiles(skillDir)) {
    try { map[rel] = fs.readFileSync(path.join(skillDir, rel), "utf8"); } catch { /* 跳过不可读文件 */ }
  }
  return map;
}

export function readManagedManifest(targetSkillDir) {
  try {
    const p = path.join(targetSkillDir, MANIFEST_FILE);
    if (!fs.existsSync(p)) return null;
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!j || typeof j !== "object" || j.managedBy !== "data-voice" || typeof j.files !== "object" || !j.files) return null;
    return j;
  } catch { return null; }
}

function assertSafeSkillName(name) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(name || ""))) throw new Error("非法的 skill 名称: " + name);
}
function assertSafeRelPath(rel) {
  const s = String(rel || "");
  if (!s || s.startsWith("/") || s.includes("..") || s.includes(String.fromCharCode(92))) throw new Error("非法的相对文件路径: " + rel);
}

/** 读取打包源 skills 目录（bundledSkillsDir/<name>/...） */
export function listBundledSkills(bundledSkillsDir) {
  const names = MANAGED_SKILL_NAMES.filter((n) => {
    const p = path.join(bundledSkillsDir, n, "SKILL.md");
    return fs.existsSync(p) && fs.statSync(p).isFile();
  });
  return names;
}

/**
 * 生成三方哈希同步计划（纯只读，不写盘）。
 * policy: "keep-local"（默认：无冲突文件正常更新，双方都改了的冲突文件保留本地并记入待决冲突） |
 *         "overwrite"（放弃本地手改，覆盖为官方新版，写前自动备份） |
 *         "pin-local"（以本地修改版本为准，不更新该 skill 冲突文件，并记住本次本地哈希避免重复打扰）
 */
export function planSkillSync(opts) {
  const { bundledSkillsDir, pluginVersion = "unknown", policy = "keep-local", forceTakeover = false } = opts || {};
  if (!bundledSkillsDir || !fs.existsSync(bundledSkillsDir)) throw new Error("打包源 skills 目录不存在: " + bundledSkillsDir);
  if (!SYNC_POLICIES.includes(policy)) throw new Error("未知同步策略: " + policy);
  const targetSkillsDir = resolveSkillsDir(opts || {});
  const skills = [];
  for (const name of listBundledSkills(bundledSkillsDir)) {
    const bMap = readSkillFilesMap(path.join(bundledSkillsDir, name));
    const tDir = path.join(targetSkillsDir, name);
    const exists = fs.existsSync(tDir);
    if (!exists) {
      skills.push({ name, exists: false, action: "install", unmanaged: false, filesToWrite: bMap, filesToRemove: [], conflicts: [], keptLocal: [], summary: { write: Object.keys(bMap).length, remove: 0, keep: 0 } });
      continue;
    }
    const manifest = readManagedManifest(tDir);
    if (!manifest && !forceTakeover) {
      skills.push({ name, exists: true, action: "blocked-unmanaged", unmanaged: true, filesToWrite: {}, filesToRemove: [], conflicts: [], keptLocal: [], summary: { write: 0, remove: 0, keep: 0 }, message: "目标目录已存在但不是数说托管（无 " + MANIFEST_FILE + "），已保护不覆盖" });
      continue;
    }
    const tMap = readSkillFilesMap(tDir);
    const prevFiles = (manifest && manifest.files) || {};
    const prevPinned = (manifest && manifest.pinned) || {};
    const filesToWrite = {};
    const filesToRemove = [];
    const conflicts = [];
    const keptLocal = [];
    const mergedBaseline = Object.assign({}, prevFiles);
    const nextPinned = {};
    const allRel = Array.from(new Set([...Object.keys(bMap), ...Object.keys(prevFiles)])).sort();
    for (const rel of allRel) {
      const bText = bMap[rel];
      const prevHash = prevFiles[rel];
      const curText = Object.prototype.hasOwnProperty.call(tMap, rel) ? tMap[rel] : undefined;
      const curHash = curText !== undefined ? sha256Text(curText) : null;
      const bHash = bText !== undefined ? sha256Text(bText) : undefined;

      // 已在 pin-local 中固定且用户未再改动、官方也没变出新版本：保持静默不提示
      const pinEntry = prevPinned[rel];
      const pinLocalH = pinEntry && typeof pinEntry === "object" ? pinEntry.localHash : pinEntry;
      const pinOffH = pinEntry && typeof pinEntry === "object" ? pinEntry.officialHash : undefined;
      if (pinEntry && curHash === pinLocalH && policy === "keep-local" && (pinOffH === undefined ? prevHash === bHash : (pinOffH || undefined) === bHash)) {
        nextPinned[rel] = { localHash: curHash, officialHash: bHash === undefined ? null : bHash };
        keptLocal.push(rel);
        continue;
      }

      // 本地与目标官方一致
      if (bHash !== undefined && curHash === bHash) { mergedBaseline[rel] = bHash; continue; }

      if (bText === undefined) {
        // 官方新版删除了此文件
        if (prevHash === undefined || curHash === prevHash || curHash === null) {
          if (curHash !== null) filesToRemove.push(rel);
          delete mergedBaseline[rel];
        } else {
          // 用户本地改过这个将被官方删除的文件
          conflicts.push({ relPath: rel, change: "official-removed", currentHash: curHash, officialHash: null });
          if (policy === "overwrite") { filesToRemove.push(rel); delete mergedBaseline[rel]; }
          else if (policy === "pin-local") { nextPinned[rel] = curHash; mergedBaseline[rel] = prevHash; keptLocal.push(rel); }
          else { mergedBaseline[rel] = prevHash; keptLocal.push(rel); }
        }
        continue;
      }

      if (prevHash === undefined) {
        // 上次托管记录里没有的新文件，但目标磁盘已存在（用户自建同名新文件）
        if (curText === undefined) { filesToWrite[rel] = bText; mergedBaseline[rel] = bHash; }
        else {
          conflicts.push({ relPath: rel, change: "user-created-collides-official-new", currentHash: curHash, officialHash: bHash });
          if (policy === "overwrite") { filesToWrite[rel] = bText; mergedBaseline[rel] = bHash; }
          else { if (policy === "pin-local") nextPinned[rel] = curHash; mergedBaseline[rel] = undefined; delete mergedBaseline[rel]; keptLocal.push(rel); }
        }
        continue;
      }

      // 正常三方比较：prevHash 为基线
      const localChanged = curHash !== prevHash;
      const officialChanged = bHash !== prevHash;
      if (!localChanged) {
        if (officialChanged) { filesToWrite[rel] = bText; mergedBaseline[rel] = bHash; }
        continue;
      }
      if (!officialChanged) {
        // 用户本地改了，官方这版没动：永远保留用户手改且不提示冲突
        mergedBaseline[rel] = prevHash;
        keptLocal.push(rel);
        continue;
      }
      // 双方都改了 → 真冲突
      conflicts.push({ relPath: rel, change: "both-modified", currentHash: curHash, officialHash: bHash });
      if (policy === "overwrite") { filesToWrite[rel] = bText; mergedBaseline[rel] = bHash; }
      else {
        if (policy === "pin-local") nextPinned[rel] = { localHash: curHash, officialHash: bHash === undefined ? null : bHash };
        keptLocal.push(rel);
        // 注意：mergedBaseline[rel] 保留 prevHash（上次官方基线），确保下次仍知道它是分叉状态
      }
    }

    let action = "up-to-date";
    if (conflicts.length && policy !== "overwrite") action = "conflict";
    else if (Object.keys(filesToWrite).length || filesToRemove.length) action = Object.keys(filesToWrite).length === Object.keys(bMap).length && !manifest ? "install" : "update";

    skills.push({
      name, exists: true, action, unmanaged: false,
      filesToWrite, filesToRemove, conflicts, keptLocal,
      baselineForWrite: mergedBaseline, pinnedForWrite: nextPinned,
      summary: { write: Object.keys(filesToWrite).length, remove: filesToRemove.length, keep: keptLocal.length },
    });
  }
  return { pluginVersion, targetSkillsDir, policy, skills };
}

/** 原子写文本文件（同目录临时文件 + rename），可执行脚本保持 755 */
export function writeTextAtomic(filePath, content, mode) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + ".tmp-" + process.pid + "-" + crypto.randomBytes(4).toString("hex");
  try {
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode: mode || 0o644 });
    fs.renameSync(tmp, filePath);
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
  }
}

function backupSkillFiles(targetSkillDir, skillName, relPaths, backupRoot, stamp) {
  const backed = [];
  const root = backupRoot || defaultBackupDir();
  for (const rel of relPaths) {
    const src = path.join(targetSkillDir, rel);
    if (!fs.existsSync(src)) continue;
    const dest = path.join(root, stamp, skillName, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    backed.push(dest);
  }
  return backed;
}

function stampNow() { return new Date().toISOString().replace(/[:.]/g, "-"); }

/**
 * 执行计划（安全写入）：自动跳过 unmanaged（除非 plan 明确 force）、备份所有将被覆盖/删除的文件、原子写、更新托管清单。
 * 返回结构化结果供快照/CLI 打印。
 */
export function applySkillSyncPlan(plan, opts = {}) {
  const backupRoot = opts.backupDir || defaultBackupDir();
  const stamp = opts.stamp || stampNow();
  const targetSkillsDir = plan.targetSkillsDir;
  fs.mkdirSync(targetSkillsDir, { recursive: true });
  const results = [];
  for (const s of plan.skills) {
    if (s.action === "blocked-unmanaged" || s.action === "up-to-date") {
      results.push({ name: s.name, action: s.action, written: 0, removed: 0, conflicts: s.conflicts.length, unmanaged: Boolean(s.unmanaged), message: s.message || "" });
      continue;
    }
    assertSafeSkillName(s.name);
    const tDir = path.join(targetSkillsDir, s.name);
    const writeRels = Object.keys(s.filesToWrite || {});
    const removeRels = s.filesToRemove || [];
    const touched = Array.from(new Set([...writeRels, ...removeRels]));
    for (const r of touched) assertSafeRelPath(r);
    // 写前备份所有已存在的受影响文件
    const backed = backupSkillFiles(tDir, s.name, touched, backupRoot, stamp);
    if (s.exists === false || !fs.existsSync(path.join(tDir, MANIFEST_FILE))) {
      // 首次安装或 takeover 前整目录备份（若存在非托管目录且有内容则整目录备份）
      if (fs.existsSync(tDir) && fs.readdirSync(tDir).length) {
        const bakDir = path.join(backupRoot, stamp, s.name + ".full");
        fs.cpSync(tDir, bakDir, { recursive: true });
      }
    }
    for (const rel of writeRels) {
      const isScript = rel.startsWith("scripts/") && rel.endsWith(".mjs");
      writeTextAtomic(path.join(tDir, rel), s.filesToWrite[rel], isScript ? 0o755 : 0o644);
    }
    for (const rel of removeRels) {
      const p = path.join(tDir, rel);
      try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {}
    }
    // 若本次处理不是 overwrite，其余未冲突文件已通过 filesToWrite 全部写完；构造最终托管清单
    const finalFiles = {};
    if (s.action === "install") {
      for (const rel of Object.keys(s.filesToWrite)) finalFiles[rel] = sha256Text(s.filesToWrite[rel]);
    } else {
      for (const [rel, h] of Object.entries(s.baselineForWrite || {})) if (h) finalFiles[rel] = h;
      // 已被用户保留手改但文件在本地不存在的特殊情况清理：确保清单与实际写入一致
      for (const rel of removeRels) delete finalFiles[rel];
    }
    const manifest = {
      managedBy: "data-voice",
      schema: 1,
      version: plan.pluginVersion,
      updatedAt: new Date().toISOString(),
      files: finalFiles,
      pinned: s.pinnedForWrite || {},
    };
    writeTextAtomic(path.join(tDir, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + "\n");
    results.push({
      name: s.name, action: s.action, written: writeRels.length, removed: removeRels.length,
      conflicts: (s.action === "conflict" || plan.policy === "keep-local" || plan.policy === "pin-local") ? (s.conflicts || []).length : 0,
      unmanaged: false, backedUp: backed.length > 0, backupDir: backed.length ? path.join(backupRoot, stamp) : null,
    });
  }
  return { targetSkillsDir, stamp, results };
}

/** 便捷一站式同步（插件启动自动同步调用它） */
export function syncSkills(opts) {
  const policy = opts && opts.policy ? opts.policy : "keep-local";
  if (policy === "ai-merge") {
    // ai-merge 不会自动落盘（必须用户预览确认），无确认请求时按 keep-local 保守处理并返回冲突列表
    const plan = planSkillSync(Object.assign({}, opts, { policy: "keep-local" }));
    const out = applySkillSyncPlan(plan, opts);
    return Object.assign({}, out, { note: "ai-merge 策略不会自动覆盖本地修改，仅更新了无冲突文件；冲突项请在前端预览合并后确认写入。" });
  }
  const plan = planSkillSync(opts);
  return applySkillSyncPlan(plan, opts);
}

/** 汇总当前各 Skill 的本地安装与冲突状态（供前端快照展示） */
export function inspectSkillStatus(opts) {
  const plan = planSkillSync(Object.assign({}, opts, { policy: "keep-local" }));
  return plan.skills.map((s) => ({
    name: s.name,
    action: s.action,
    installed: s.exists && !s.unmanaged,
    unmanaged: Boolean(s.unmanaged),
    conflicts: (s.conflicts || []).map((c) => ({ relPath: c.relPath, change: c.change })),
    pendingWrites: Object.keys(s.filesToWrite || {}).length,
    message: s.message || "",
  }));
}

/** 卸载仅由数说托管的文件（保留用户手改过的文件与非空目录，安全清理清单与空目录） */
export function uninstallManagedSkills(opts = {}) {
  const targetSkillsDir = resolveSkillsDir(opts);
  const backupRoot = opts.backupDir || defaultBackupDir();
  const stamp = stampNow();
  const removedSkills = [];
  const keptUserFiles = [];
  for (const name of MANAGED_SKILL_NAMES) {
    const tDir = path.join(targetSkillsDir, name);
    if (!fs.existsSync(tDir)) continue;
    const manifest = readManagedManifest(tDir);
    if (!manifest) continue; // 非托管目录绝不卸载删除！
    // 先全量备份该目录，给后悔药
    const bakDir = path.join(backupRoot, stamp, name + ".uninstall");
    fs.cpSync(tDir, bakDir, { recursive: true });
    for (const rel of listRelativeFiles(tDir)) {
      const full = path.join(tDir, rel);
      const content = fs.readFileSync(full, "utf8");
      const h = sha256Text(content);
      const prevH = manifest.files[rel];
      const pinH = manifest.pinned && manifest.pinned[rel];
      // 仅删除与上次官方写入一致（用户未改）或已被 pin 固定且未再改的文件
      if (prevH && (h === prevH || h === pinH)) {
        try { fs.unlinkSync(full); } catch {}
      } else {
        keptUserFiles.push(name + "/" + rel);
      }
    }
    // 清理空子目录（自下而上）
    const pruneEmpty = (sub) => {
      const p = sub ? path.join(tDir, sub) : tDir;
      if (!fs.existsSync(p)) return;
      for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
        if (ent.isDirectory()) pruneEmpty(sub ? sub + "/" + ent.name : ent.name);
      }
      if (fs.readdirSync(p).length === 0) { try { fs.rmdirSync(p); } catch {} }
    };
    try { fs.unlinkSync(path.join(tDir, MANIFEST_FILE)); } catch {}
    pruneEmpty("");
    removedSkills.push(name);
  }
  return { removedSkills, keptUserFiles };
}
