// 插件侧 Skill 同步与 AI 合并冲突封装：复用 scripts/skill-sync-core.mjs（与独立 CLI 脚本完全同一份核心代码）。
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  planSkillSync, applySkillSyncPlan, syncSkills, inspectSkillStatus, uninstallManagedSkills,
  sha256Text, resolveSkillsDir, writeTextAtomic, MANIFEST_FILE,
} from "../scripts/skill-sync-core.mjs";

export const PLUGIN_SKILL_VERSION = "0.4.0";

/** 定位打包内置的 skills 目录：兼容 tsdown 打包后的 lib/index.mjs（上级目录的 skills/）与源码 src/ 运行（上级目录 skills/） */
export function resolveBundledSkillsDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "..", "skills"),
    path.resolve(here, "skills"),
    path.resolve(process.cwd(), "skills"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "datavoice-insight", "SKILL.md"))) return c;
  }
  return candidates[0];
}

/** 自定义目标 skills 目录归一：允许直接传 skillsDir（用户覆盖）或走默认 ~/.agents/skills */
export function resolveTargetSkillsDir(customSkillsDir?: string): string {
  if (customSkillsDir && String(customSkillsDir).trim()) return path.resolve(String(customSkillsDir).trim());
  return resolveSkillsDir();
}

/** 默认安全自动同步（插件启动/开关触发）：policy="keep-local" 保留手改、只更新无冲突文件 */
export function runAutoSkillSync(opts?: { targetSkillsDir?: string; policy?: string; forceTakeover?: boolean; backupDir?: string }) {
  return syncSkills({
    bundledSkillsDir: resolveBundledSkillsDir(),
    targetSkillsDir: resolveTargetSkillsDir(opts?.targetSkillsDir),
    pluginVersion: PLUGIN_SKILL_VERSION,
    policy: opts?.policy || "keep-local",
    forceTakeover: Boolean(opts?.forceTakeover),
    ...(opts?.backupDir ? { backupDir: opts.backupDir } : {}),
  });
}

/** 查询当前 Skill 安装/冲突概览（供快照推送给前端展示徽标） */
export function querySkillStatus(opts?: { targetSkillsDir?: string }) {
  const targetSkillsDir = resolveTargetSkillsDir(opts?.targetSkillsDir);
  try {
    const list = inspectSkillStatus({ bundledSkillsDir: resolveBundledSkillsDir(), targetSkillsDir });
    const conflictCount = list.reduce((acc, s) => acc + (s.conflicts ? s.conflicts.length : 0), 0);
    const unmanagedCount = list.filter((s) => s.unmanaged).length;
    return { targetSkillsDir, skills: list, conflictCount, unmanagedCount, ok: true };
  } catch (e) {
    return { targetSkillsDir, skills: [], conflictCount: 0, unmanagedCount: 0, ok: false, error: String((e as Error)?.message || e) };
  }
}

/** 非 AI 冲突策略立即执行（overwrite / pin-local / keep-local / takeover） */
export function applySkillPolicy(opts: { policy: string; skillNames?: string[]; forceTakeover?: boolean; targetSkillsDir?: string; backupDir?: string }) {
  const plan = planSkillSync({
    bundledSkillsDir: resolveBundledSkillsDir(),
    targetSkillsDir: resolveTargetSkillsDir(opts.targetSkillsDir),
    pluginVersion: PLUGIN_SKILL_VERSION,
    policy: opts.policy,
    forceTakeover: Boolean(opts.forceTakeover),
  });
  if (Array.isArray(opts.skillNames) && opts.skillNames.length) {
    const allow = new Set(opts.skillNames.map(String));
    // 不在指定列表里的 skill：如果是已安装且仅因为「官方还有更新待写入」而带 action=update 的，本次点「仅处理指定 skill」时不碰它们
    plan.skills = plan.skills.map((s) => allow.has(s.name) ? s : Object.assign({}, s, { action: "up-to-date", filesToWrite: {}, filesToRemove: [], conflicts: [] }));
  }
  return applySkillSyncPlan(plan, opts.backupDir ? { backupDir: opts.backupDir } : {});
}

/** 卸载托管 skill（保留手改与非托管目录） */
export function runUninstallSkills(opts?: { targetSkillsDir?: string; backupDir?: string }) {
  return uninstallManagedSkills({
    targetSkillsDir: resolveTargetSkillsDir(opts?.targetSkillsDir),
    ...(opts?.backupDir ? { backupDir: opts.backupDir } : {}),
  });
}

interface MergePreviewRecord {
  previewId: string;
  skillName: string;
  targetSkillsDir: string;
  createdAt: number;
  expiresAt: number;
  files: Record<string, { mergedContent: string; expectedLocalHash: string | null; officialHash: string | null; rationale: string }>;
}

const AI_PREVIEW_TTL_MS = 15 * 60 * 1000;
// 挂在 globalThis 防止 HMR/模块重载丢预览，同时保持纯内存不落盘
const globalPreviewStore: Map<string, MergePreviewRecord> =
  ((globalThis as Record<string, unknown>).__dvSkillMergePreviews as Map<string, MergePreviewRecord>) || new Map<string, MergePreviewRecord>();
(globalThis as Record<string, unknown>).__dvSkillMergePreviews = globalPreviewStore;

function extractFrontmatterBlock(md: string): { fm: string; body: string } {
  const text = String(md || "").replace(/^\uFEFF/, "");
  if (text.startsWith("---\n") || text.startsWith("---\r\n")) {
    const lines = text.split(/\r?\n/);
    let endIdx = -1;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === "---") { endIdx = i; break; }
    }
    if (endIdx > 0) return { fm: lines.slice(0, endIdx + 1).join("\n"), body: lines.slice(endIdx + 1).join("\n").trim() };
  }
  return { fm: "", body: text.trim() };
}

function extractJsonObjectLoose(text: string): { files?: Array<{ path?: string; content?: string; rationale?: string }> } {
  const t = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try { return JSON.parse(t); } catch { /* fallback */ }
  const i = t.indexOf("{");
  const j = t.lastIndexOf("}");
  if (i >= 0 && j > i) return JSON.parse(t.slice(i, j + 1));
  throw new Error("AI 未返回合法 JSON 合并结果，请重试或改用其他冲突策略");
}

async function callHostLlmForText(ctx: any, systemPrompt: string, userPrompt: string, maxTokens = 16000): Promise<string> {
  const llmSvc = ctx?.get ? ctx.get("llm") : ctx?.llm;
  const dmSvc = ctx?.get ? ctx.get("agentDefaultModel") : ctx?.agentDefaultModel;
  if (!llmSvc || typeof llmSvc.stream !== "function") throw new Error("当前宿主未提供可用的模型服务（llm），无法使用 AI 合并。请选择「仅更新官方」或「保留我的修改」。");
  let sel = dmSvc && typeof dmSvc.currentSelection === "function" ? dmSvc.currentSelection() : null;
  if (!sel || !sel.provider || !sel.model) {
    if (typeof llmSvc.listProviders === "function" && typeof llmSvc.listModels === "function") {
      for (const pv of (llmSvc.listProviders() || [])) {
        try {
          const ms = await llmSvc.listModels(pv.id);
          if (ms && ms.length > 0) { sel = { provider: pv.id, model: ms[0].id }; break; }
        } catch { /* next */ }
      }
    }
  }
  if (!sel || !sel.provider || !sel.model) throw new Error("未找到可用的宿主默认模型");
  let out = "";
  const run = (async () => {
    for await (const chunk of llmSvc.stream({
      provider: sel.provider, model: sel.model, system: systemPrompt,
      messages: [{ role: "user", content: [{ type: "text", text: userPrompt }] }],
      temperature: 0.1, maxTokens,
    })) {
      const c = chunk as { type?: string; text?: string; delta?: { text?: string } };
      if (c.type === "text" && typeof c.text === "string") out += c.text;
      else if (c.type === "text-delta") { if (c.delta && typeof c.delta.text === "string") out += c.delta.text; else if (typeof (c as { text?: string }).text === "string") out += (c as { text?: string }).text!; }
      else if (c.type === "finish") {
        const reason = (c as { reason?: { kind?: string; failure?: { message?: string } } }).reason;
        if (reason?.kind === "error") throw new Error("模型调用失败：" + (reason.failure?.message || "unknown"));
      }
    }
  })();
  await Promise.race([
    run,
    new Promise((_, rej) => { const t = setTimeout(() => rej(new Error("AI 合并模型调用超时（180s）")), 180000); (t as unknown as { unref?: () => void }).unref?.(); }),
  ]);
  return out;
}

/**
 * 第一步：AI 生成合并预览（绝不写盘！只生成预览存内存并返回给用户查看）
 * skillName 指定某个冲突 skill；不传则只处理指定 relPaths 的冲突文件。
 */
export async function previewAiSkillMerge(
  ctx: any,
  opts: { skillName: string; relPaths?: string[]; targetSkillsDir?: string; extraInstruction?: string },
): Promise<{ previewId: string; skillName: string; files: Array<{ relPath: string; localContent: string; mergedContent: string; rationale: string }> }> {
  const { skillName } = opts;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skillName)) throw new Error("非法 skill 名称");
  const targetSkillsDir = resolveTargetSkillsDir(opts.targetSkillsDir);
  const bundledDir = path.join(resolveBundledSkillsDir(), skillName);
  const targetDir = path.join(targetSkillsDir, skillName);
  const plan = planSkillSync({ bundledSkillsDir: path.dirname(bundledDir), targetSkillsDir, policy: "keep-local", pluginVersion: PLUGIN_SKILL_VERSION });
  const item = plan.skills.find((s) => s.name === skillName);
  if (!item) throw new Error("未找到该内置 skill: " + skillName);
  if (item.unmanaged) throw new Error("该目录不是数说托管目录（可能是你自行创建的同名目录），为防止误覆盖不支持直接 AI 合并；可先备份接管。");
  const allConflicts = item.conflicts || [];
  const targets = (opts.relPaths && opts.relPaths.length ? allConflicts.filter((c) => opts.relPaths!.includes(c.relPath)) : allConflicts);
  if (!targets.length) throw new Error("当前该 Skill 没有需要合并的冲突文件");
  // 每次最多合并 6 个文件防超长
  const slice = targets.slice(0, 6);
  const officialMap = new Map<string, string>();
  for (const c of slice) officialMap.set(c.relPath, fs.existsSync(path.join(bundledDir, c.relPath)) ? fs.readFileSync(path.join(bundledDir, c.relPath), "utf8") : "(官方新版已删除此文件)");

  const userPayload = slice.map((c) => ({
    path: c.relPath,
    changeType: c.change,
    localContent: fs.existsSync(path.join(targetDir, c.relPath)) ? fs.readFileSync(path.join(targetDir, c.relPath), "utf8").slice(0, 30000) : "(本地已删除)",
    officialNewContent: officialMap.get(c.relPath)!.slice(0, 30000),
  }));

  const systemPrompt = [
    "你是专业的方法论与提示词合并编辑。任务：把用户本地修改过的文件与官方新版本文件融合成一个更好的版本。",
    "融合规则（必须遵守）：",
    "1. 保留用户本地添加的专属经验、业务规则、阈值、案例、说明段落——除非它们与官方修复的严重错误直接矛盾；若矛盾以用户明确的个性化口径优先并在 rationale 说明。",
    "2. 吸收官方新版新增的方法、修复、更清晰表述与结构改进。",
    "3. 只返回 JSON，不要任何额外解释文字。JSON 结构：" + JSON.stringify({ files: [{ path: "相对路径（必须与输入完全一致）", content: "完整文件内容（不是 diff，不要省略号）", rationale: "一句话说明保留了用户什么、融合了官方什么" }] }),
    "4. 若输入是 SKILL.md，正文部分正常合并；代码只负责重贴 YAML frontmatter，所以 content 中不要包含 --- frontmatter --- 头部（直接输出正文 Markdown 即可）。",
    "5. 若输入是 .mjs 脚本，content 必须返回完整可运行的 Node ESM 脚本（含原有 import 语句），绝不省略代码或用伪代码替代。",
  ].join("\n");

  const raw = await callHostLlmForText(ctx, systemPrompt, JSON.stringify(userPayload), 20000);
  const parsed = extractJsonObjectLoose(raw);
  if (!parsed || !Array.isArray(parsed.files)) throw new Error("AI 合并返回缺少 files 数组");
  const byPath = new Map<string, { content: string; rationale: string }>();
  for (const f of parsed.files) { if (f && typeof f.path === "string" && typeof f.content === "string") byPath.set(f.path, { content: f.content, rationale: String(f.rationale || "") }); }

  const previewId = "mp_" + crypto.randomBytes(8).toString("hex");
  const record: MergePreviewRecord = {
    previewId, skillName, targetSkillsDir, createdAt: Date.now(), expiresAt: Date.now() + AI_PREVIEW_TTL_MS, files: {},
  };
  const outFiles: Array<{ relPath: string; localContent: string; mergedContent: string; rationale: string }> = [];
  for (const c of slice) {
    const got = byPath.get(c.relPath);
    if (!got || got.content.trim().length < 20) continue;
    let merged = got.content;
    if (c.relPath === "SKILL.md") {
      const officialFm = extractFrontmatterBlock(officialMap.get(c.relPath) || "").fm;
      const stripped = extractFrontmatterBlock(got.content).body;
      merged = (officialFm ? officialFm + "\n\n" : "") + stripped + "\n";
    }
    if (c.relPath.endsWith(".mjs")) {
      // Node 语法检查确保脚本可运行（写入临时文件用 node --check，绝不执行用户代码）
      const tmpCheck = path.join(os.tmpdir(), "dv-merge-check-" + crypto.randomBytes(4).toString("hex") + ".mjs");
      try {
        fs.writeFileSync(tmpCheck, merged, "utf8");
        const chk = spawnSync(process.execPath, ["--check", tmpCheck], { encoding: "utf8", timeout: 10000 });
        if (chk.status !== 0) throw new Error("AI 合并后的脚本未通过 Node 语法检查，已阻止写入：" + (chk.stderr || "").slice(0, 200));
      } finally { try { if (fs.existsSync(tmpCheck)) fs.unlinkSync(tmpCheck); } catch {} }
    }
    const curP = path.join(targetDir, c.relPath);
    const expectedLocalHash = fs.existsSync(curP) ? sha256Text(fs.readFileSync(curP, "utf8")) : null;
    const officialHash = officialMap.get(c.relPath) && officialMap.get(c.relPath) !== "(官方新版已删除此文件)" ? sha256Text(officialMap.get(c.relPath)!) : null;
    record.files[c.relPath] = { mergedContent: merged, expectedLocalHash, officialHash, rationale: got.rationale };
    const localContent = fs.existsSync(curP) ? fs.readFileSync(curP, "utf8") : "(本地文件已被删除)";
    outFiles.push({ relPath: c.relPath, localContent, mergedContent: merged, rationale: got.rationale });
  }
  if (!outFiles.length) throw new Error("AI 未产出可用的合并内容，请重试或换用「保留我的修改 / 仅更新官方」");
  // 清理过期预览
  for (const [k, v] of globalPreviewStore) if (v.expiresAt < Date.now()) globalPreviewStore.delete(k);
  globalPreviewStore.set(previewId, record);
  return { previewId, skillName, files: outFiles };
}

/**
 * 第二步：用户确认后落盘（CAS 校验 + 自动备份 + 原子写 + 更新托管基线）。
 */
export function applyAiSkillMerge(opts: { previewId: string; acceptPaths?: string[]; backupDir?: string }) {
  const rec = globalPreviewStore.get(opts.previewId);
  if (!rec) throw new Error("合并预览不存在或已失效，请重新生成 AI 合并预览");
  if (rec.expiresAt < Date.now()) { globalPreviewStore.delete(opts.previewId); throw new Error("合并预览已过期（15 分钟），请重新生成"); }
  const targetDir = path.join(rec.targetSkillsDir, rec.skillName);
  const acceptSet = Array.isArray(opts.acceptPaths) && opts.acceptPaths.length ? new Set(opts.acceptPaths) : new Set(Object.keys(rec.files));
  const chosen: Array<{ relPath: string; content: string; officialHash: string | null }> = [];
  // 先全部做 CAS 检查，任何一个文件在预览后被改动过 → 全部中止，绝不部分写入
  for (const [relPath, f] of Object.entries(rec.files)) {
    if (!acceptSet.has(relPath)) continue;
    const curP = path.join(targetDir, relPath);
    const curHash = fs.existsSync(curP) ? sha256Text(fs.readFileSync(curP, "utf8")) : null;
    if (curHash !== f.expectedLocalHash) {
      throw new Error("文件 " + relPath + " 在你预览合并期间又被修改过（CAS 保护中止）。请重新生成合并预览后再确认，避免覆盖你的最新修改。");
    }
    chosen.push({ relPath, content: f.mergedContent, officialHash: f.officialHash });
  }
  if (!chosen.length) throw new Error("未勾选任何要写入的文件");
  // 备份
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupRoot = opts.backupDir || path.join(os.homedir(), ".datavoice", "skill-backups");
  for (const c of chosen) {
    const curP = path.join(targetDir, c.relPath);
    if (fs.existsSync(curP)) {
      const dest = path.join(backupRoot, stamp, rec.skillName, c.relPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(curP, dest);
    }
  }
  // 原子写入并更新托管清单（mergedBaseline 记为本次合入的官方哈希，代表本地已基于该官方版合并）
  const manifestPath = path.join(targetDir, MANIFEST_FILE);
  const manifest: { files: Record<string, string>; pinned?: Record<string, unknown>; version?: string; [k: string]: unknown } = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    : { managedBy: "data-voice", schema: 1, version: PLUGIN_SKILL_VERSION, updatedAt: new Date().toISOString(), files: {}, pinned: {} };
  manifest.files = manifest.files || {};
  if (manifest.pinned) for (const c of chosen) delete manifest.pinned[c.relPath];
  for (const c of chosen) {
    const isScript = c.relPath.startsWith("scripts/") && c.relPath.endsWith(".mjs");
    writeTextAtomic(path.join(targetDir, c.relPath), c.content, isScript ? 0o755 : 0o644);
    if (c.officialHash) manifest.files[c.relPath] = c.officialHash; else delete manifest.files[c.relPath];
  }
  manifest.version = PLUGIN_SKILL_VERSION;
  writeTextAtomic(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  globalPreviewStore.delete(opts.previewId);
  return { ok: true, writtenPaths: chosen.map((c) => c.relPath), skillName: rec.skillName };
}
