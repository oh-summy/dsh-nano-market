// @oh-summy/data-voice（数说）— 数据源接入、@ 引用自动上下文与只读取数工具。
// 标准 DSH 插件三件套：inject / Config / apply。
import z from "@deepseek-ai/schemastery";
import { isVolatile } from "@deepseek-ai/cosmokit";
import { homedir } from "node:os";
import { AsyncLocalStorage } from "node:async_hooks";

// 模块加载时捕获干净上下文快照（作为无 hmr 服务时的兜底，脱离调用方 AsyncLocalStorage 上下文）
const rootAlsSnapshot = AsyncLocalStorage.snapshot();

/** 在干净的 AsyncLocalStorage 作用域中执行派生任务。
 * 背景：面板的 settings.update 在 HMR runExclusive 内执行，配置事件回调与派生 setTimeout 会继承 executing=true 的 ALS 上下文；
 * 回调里若再调 configEditor.edit（内部也走 hmr.runExclusive）就会被拒绝「HMR transactions cannot be nested」。
 * 通过 hmr.executing.run(undefined, fn) 显式清空该作用域，使异步子回调也不携带 HMR 执行标记。
 */
function runDetachedRet(ctx: unknown, fn: () => unknown): unknown {
  let als: { run(store: unknown, cb: () => unknown): unknown } | null = null;
  try {
    const c = ctx as { get?: (k: string) => unknown; hmr?: unknown } | null;
    const hmr = (c && typeof c.get === "function" ? c.get("hmr") : c?.hmr) as { executing?: unknown } | undefined;
    const ex = hmr?.executing as { run?: unknown } | undefined;
    if (ex && typeof ex.run === "function") als = ex as { run(store: unknown, cb: () => unknown): unknown };
  } catch { /* 取不到 hmr 服务时走兜底 */ }
  if (als) return als.run(undefined, fn);
  return rootAlsSnapshot(fn);
}
function runDetached(ctx: unknown, fn: () => void): void {
  void runDetachedRet(ctx, fn);
}
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { DataVoiceStore, cleanTags } from "./store.js";
import { probeSource, runSourceProbeCheck } from "./probes.js";
import { registerDataVoiceTools, probeSourceTables, refreshSourceTables, refreshTableProfile } from "./tools.js";
import { getAdapter } from "./adapters/contract.js";
import type { SourceConfig } from "./types.js";
import { writeIndexSnapshots } from "./snapshot.js";
import { writeFile as writeFsFile, mkdir as mkdirFs, rename as renameFs } from "node:fs/promises";
import { runAutoSkillSync, querySkillStatus, applySkillPolicy, previewAiSkillMerge, applyAiSkillMerge, runUninstallSkills } from "./skill-sync.js";
import { discoverLocalDatabases, type DbCandidate } from "./db-discovery.js";
import { resolveLinkInfo, type LinkResolution } from "./adapters/remote-links.js";
import { createFeishuSetup, type FeishuSetupState } from "./feishu-setup.js";
import { buildCandidatePreview, buildCandidateTableSample, candidatePreviewKey, type CandidatePreview, type CandidatePreviewTable } from "./source-preview.js";
import { createCredentialController, type CredentialSnapshot } from "./credential-controller.js";
import { configureCredentials } from "./credentials.js";
import { TraceTracker, evaluateBacktrackAtTurnEnd } from "./trace-backtrack.js";
import { ensureBuiltinSamplesSeeded } from "./builtin-samples.js";
import { configureOptionalDeps, installOptionalDep } from "./optional-deps.js";
import { expandDataSourceInMessages } from "./ref-context.js";
import { getSessionRuleLedger, sessionIdOfAgent } from "./session-rule-ledger.js";
import { DATA_PROFILE_SKILLS } from "./profile-skills.js";
import { parseTextIntoProfileProposals } from "./profile-parse.js";

// configEditor：源注册表写回宿主配置的必经服务（未声明 inject 则 ctx.configEditor 为 undefined）
// 不把 llm / agentDefaultModel 放进强制 inject：核心查数与档案能力不依赖它们。
// 若放进 inject，宿主未配模型服务时插件 fiber 永不启动，且切换模型导致服务重建时插件会被连带重载。按需经 ctx.get 获取。
export const inject = ["tools", "workspaceRegistry", "configEditor"];

export const Config = z.object({
  enabled: z.boolean().default(true),
  // 空 = 默认 ~/.datavoice
  dataDir: z.string().default(""),
  // 默认关闭自动初始化/启动本地托管 PostgreSQL（低侵入铁律：装上插件绝不后台起常驻数据库进程；仅用户手动点「扫描本地数据库」显式触发）
  autoStartLocalPg: z.boolean().default(false),
  // 一期恒 default；字段保留给租户体系
  activeTenant: z.string().default("default"),
  // 源注册表（v2 单一事实源）：面板 configForms 与 agent 工具都写这里
  sources: z.array(z.object({
    id: z.string(),
    kind: z.string(),
    name: z.string(),
    visibility: z.union(["personal", "shared"]),
    owner: z.string(),
    // 结构校验在 store 层做（schemastery 本版本无 z.record）
    params: z.any(),
    tags: z.array(z.string()).default([]),
    createdAt: z.string(),
  })).default([]).volatile(), // volatile = 热更新字段（settings.update 写通道要求）
  // 面板点「扫描本地数据库」时递增此值 → 触发宿主探测并刷新快照中的 dbCandidates
  scanNonce: z.number().default(0).volatile(),
  // 面板首次打开「添加数据源 / 设置」时递增：后端仅在用户需要浏览本地库候选或凭据设置时才做扫描与 CLI 检查（默认启动零后台外部命令）
  uiNeedNonce: z.number().default(0).volatile(),
  // 面板点「扫描该源的表」时写入目标源 id 并递增 probeNonce
  probeSourceId: z.string().default('').volatile(),
  probeNonce: z.number().default(0).volatile(),
  // 面板粘贴链接自动识别：写入 resolveUrl 并递增 resolveNonce → 宿主解析后写回快照 linkResolution
  resolveUrl: z.string().default('').volatile(),
  resolveNonce: z.number().default(0).volatile(),
  // 非空（sourceId||tableId）时单表刷新 schema；为空则刷新整个源的表结构
  probeTableKey: z.string().default('').volatile(),
  // 面板内飞书一站式引导（安装 lark-cli / 扫码授权 / 初始化应用 / 新建多维表）触发字段
  fsAction: z.string().default('').volatile(),
  fsNonce: z.number().default(0).volatile(),
  fsParam: z.string().default('').volatile(),
  // 添加数据源底部「预览」：写入候选参数 JSON 并递增 previewNonce，宿主真实探表后写入快照 candidatePreview
  previewCandidate: z.string().default('').volatile(),
  previewNonce: z.number().default(0).volatile(),
  // 凭据与授权设置页动作（JSON 字符串指令 + 自增序号）
  credAction: z.string().default('').volatile(),
  credNonce: z.number().default(0).volatile(),
  // 侧边栏「数据档案」页的审批/编辑指令（JSON 字符串指令 + 自增序号，走 store 统一串行写锁）
  profileAction: z.string().default('').volatile(),
  profileNonce: z.number().default(0).volatile(),
  queryTemplate: z.string().default('').volatile(),
  // 分析 Skill 自动同步与冲突处理（默认开启自动同步到 ~/.agents/skills）
  skillAutoSync: z.boolean().default(true).volatile(),
  skillTargetDir: z.string().default('').volatile(),
  skillAction: z.string().default('').volatile(),
  skillNonce: z.number().default(0).volatile(),
  // 新建会话快捷数据卡片（JSON 数组字符串，持久化在宿主设置；关闭后起始页 0 渲染）
  starterCards: z.string().default('').volatile(),
  starterCardsEnabled: z.boolean().default(true).volatile(),
  // 业务标签预设（JSON 字符串数组：空串=未自定义用内置默认；'[]'=用户清空预设）与安全源配置指令通道（后端基于完整真实 params 执行，防密码被脱敏快照回写抹掉）
  tagPresets: z.string().default('').volatile(),
  sourceConfigAction: z.string().default('').volatile(),
  sourceConfigNonce: z.number().default(0).volatile(),
  // 回溯自进化的后台 LLM 自动裁判开关：默认 false 不注册回合末钩子、零后台模型调用（避免抢占前台会话模型额度）；回溯也可在对话内经 datavoice-rules-archive Skill 由模型征求用户同意后触发
  backtrackAutoJudge: z.boolean().default(false),
});

// 宿主 configEditor 值可能是 volatile 包装（cosmokit）：归一为普通值再读（connect-lark plainConfig 同款）。
function plainConfig(config: unknown): { enabled: boolean; dataDir: string; activeTenant: string; autoStartLocalPg: boolean; sources: Array<Record<string, unknown>> } {
  const out: Record<string, unknown> = {};
  const src = config && typeof config === "object" ? (config as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(src)) out[k] = isVolatile(v) ? (v as { get(): unknown }).get() : v;
  const sourcesRaw = Array.isArray(out.sources) ? out.sources : [];
  const sources = sourcesRaw
    .filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
    .map((s) => ({
      ...s,
      params: s.params && typeof s.params === "object" && !Array.isArray(s.params)
        ? Object.fromEntries(Object.entries(s.params as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
        : {},
      tags: Array.isArray(s.tags) ? s.tags.map((t) => String(t)) : [],
    }));
  return {
    enabled: out.enabled === undefined ? true : Boolean(out.enabled),
    dataDir: typeof out.dataDir === "string" ? out.dataDir : "",
    activeTenant: typeof out.activeTenant === "string" && out.activeTenant.trim() !== "" ? out.activeTenant : "default",
    autoStartLocalPg: out.autoStartLocalPg === true,
    sources,
  };
}

// ---- 契约导出（测试与后续任务经 lib/index.mjs 消费；签名逐字见各源文件）----
export { DataVoiceStore } from "./store.js";
export type { SourceConfig, SourceKind, TableRef, ColumnSchema, Visibility } from "./types.js";
export type { DataProfile, ProfileOverview, RuleEntry, PendingProposal } from "./profile.js";
export { DataVoiceError } from "./types.js";

function storeDataDir(dataDir: string): string {
  return dataDir && dataDir.trim() ? dataDir : path.join(homedir(), ".datavoice");
}
async function writeRegistryFallback(dir: string, sources: Array<Record<string, unknown>>): Promise<void> {
  const { mkdir, writeFile, rename } = await import("node:fs/promises");
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, "sources.json");
  const tmp = target + "." + process.pid + ".tmp";
  await writeFile(tmp, JSON.stringify({ sources }, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await rename(tmp, target);
}

export function apply(ctx: any, config: any = {}) {
  const plain = plainConfig(config);
  if (!plain.enabled) return () => {};

  // v2 源注册表：config.sources 单一事实源（configEditorReady 时启用 config 模式）。
  // 迁移策略：宿主侧不做迁移（apply 事务内 configEditor.edit 必嵌套死锁，真机实证）——
  // 由面板首次保存自然迁移：面板把「索引快照中的现有源 + 新源」整体写入 config.sources，
  // config 非空后自动切 config 模式；文件模式期间面板/工具照常读旧注册表。
  // 注意：DSH ConfigEditor.edit(entry, change) 要求传入 Loader Entry 对象实例（内部用 entries().includes(entry) 校验），不能传 id 字符串！
  let entryRef: unknown = undefined;
  try {
    const entries = ctx.configEditor?.entries?.() ?? [];
    entryRef = entries.find((e: { options?: { id?: string }; id?: string; name?: string }) =>
      e?.options?.id === "data-voice" || e?.options?.id === "include:data-voice" ||
      e?.id === "data-voice" || e?.id === "include:data-voice" || e?.name === "@oh-summy/data-voice");
  } catch { entryRef = undefined; }
  const configEditorReady = !!entryRef && typeof ctx?.configEditor?.edit === "function";
  // 源注册表唯一事实源为 config.sources（不论 configEditor 是否可写）：
  // - configEditor 可用时经 configEditor.edit 原子持久化回 cordis.patch.yml；
  // - configEditor 不可用（纯运行/受限宿主）时内存持有初始 config.sources，写入变更同步落 dataDir/sources.json。
  const localList: Array<Record<string, unknown>> = plain.sources.map((s) => ({ ...s }));
  const storeOptions = configEditorReady
    ? { getSources: () => plainConfig((ctx?.fiber?.effectiveConfig as Record<string, unknown> | undefined) || config).sources as never,
        onPersist: async (next: Array<Record<string, unknown>>) => {
          await new Promise<void>((resolve, reject) => {
            runDetached(ctx, () => {
              Promise.resolve(ctx.configEditor.edit(entryRef, (current: Record<string, unknown>) => ({ ...current, sources: next }))).then(() => resolve(), reject);
            });
          });
        } }
    : { getSources: () => localList as never,
        onPersist: async (next: Array<Record<string, unknown>>) => {
          localList.splice(0, localList.length, ...next.map((s) => ({ ...s })));
          await writeRegistryFallback(storeDataDir(plain.dataDir), next);
        } };
  const store = new DataVoiceStore(plain.dataDir, storeOptions as never);
  configureOptionalDeps(store.dataDir);

  // 服务注册：client 面板（Task 6/7）与后续任务经 ctx.dataVoice 消费；
  // ctx 被宿主冻结时降级（工具与 store 不受影响——装配闭包持有引用）。
  try {
    ctx.dataVoice = { store, probeSource };
  } catch (error) {
    ctx?.logger?.warn?.("[data-voice] ctx.dataVoice 挂载失败（ctx 只读？）: " + (error as Error).message);
  }

  // 数据档案与查数工具 → 宿主工具注册表（inject: ['tools'] 保证注册表在场；
  // 老宿主无注册表时降级：服务仍可用，仅工具缺席）
  if (!ctx?.tools?.register) {
    ctx?.logger?.warn?.("[data-voice] 宿主无工具注册表（ctx.tools）——数据档案与查数工具未注册，服务 ctx.dataVoice 仍可用");
  }
// client 可见索引快照：注册表/档案变更后只写宿主数据目录 <dataDir>/index.json（绝不写各工作区目录）
  let dbCandidates: DbCandidate[] = [];
  let linkResolution: LinkResolution | null = null;
  let feishuSetupState: FeishuSetupState | null = null;
  let candidatePreviewState: CandidatePreview | null = null;
  let credentialsState: CredentialSnapshot | null = null;
  const probeErrors: Record<string, { message: string; code?: string; at: string }> = {};
  const probeChecks: Record<string, import('./probes.js').SourceProbeCheck> = {};
  let profileNoticeState: { at: string; ok: boolean; message: string; sourceId?: string; tableId?: string } | null = null;
  let sourceActionNoticeState: { at: string; ok: boolean; message: string; action: string; nonce?: number; sourceId?: string } | null = null;
  let skillNoticeState: { at: string; ok: boolean; message: string; nonce?: number; previewId?: string; skillName?: string } | null = null;
  let skillMergePreviewMetaState: { previewId: string; skillName: string; at: string; files: Array<{ relPath: string; rationale: string }> } | null = null;
  let skillStatusCache: Record<string, unknown> | null = null;
  const refreshSkillStatusCache = (targetDir?: string) => { const t = targetDir !== undefined ? targetDir : String(readField('skillTargetDir') || ''); skillStatusCache = querySkillStatus({ targetSkillsDir: t }) as unknown as Record<string, unknown> };
  const aiParseInflight = new Set<string>();
  let workspaceDirBrowseState: { path: string; parent: string; dirs: Array<{ name: string; path: string }>; shortcuts: Array<{ label: string; path: string }> } | null = null;
  const discoveredTablesState: Record<string, { at: string; tables: Array<{ tableId: string; displayName: string }> }> = {};
  const workspaceRoots = (): string[] => {
    try { return Array.from(new Set((ctx.workspaceRegistry?.list?.() ?? []).map((w: { path: string }) => String(w.path)))); } catch { return []; }
  };
  let syncChain: Promise<void> = Promise.resolve();
  const sync = (): Promise<void> => {
    const next = syncChain.then(async () => {
      if (disposed) return;
      await writeIndexSnapshots(store, plain.activeTenant, [], dbCandidates, linkResolution, feishuSetupState, probeErrors, candidatePreviewState, credentialsState, probeChecks, profileNoticeState, discoveredTablesState, String(readField('queryTemplate') || ''), workspaceDirBrowseState, { tagPresets: String(readField('tagPresets') || ''), sourceActionNotice: sourceActionNoticeState, starterCards: String(readField('starterCards') || ''), starterCardsEnabled: readField('starterCardsEnabled') !== false, skillAutoSync: readField('skillAutoSync') !== false, ...(skillStatusCache ? { skillStatus: skillStatusCache } : {}), ...(skillNoticeState ? { skillNotice: skillNoticeState } : {}), ...(skillMergePreviewMetaState ? { skillMergePreviewMeta: skillMergePreviewMetaState } : {}) });
    }).catch(() => {});
    syncChain = next;
    return next;
  };
const DATA_VOICE_PROMPT_GUIDE = [
  '<data_source> 或 @名称 的数据源引用（数说 Data Profile）：',
  '- 用户消息含 <data_source> 时插件已附带 <referenced-data-sources>：@表 已含该表正式规则可直接遵守；@数据源 含源级正式规则与表概述（表级规则随 datavoice_query 自动附带：非 PTC 直接附在结果上方，PTC run_code 模式由插件自动补齐当前会话尚未下发过的规则并按表去重只发一次——只需 inspect 查询返回的 rows，无需自己 inspect rulesContext，也无需 read_profile 重读已下发规则）。取数优先用 datavoice_query 只读 SQL，鼓励一次传 queries: [{name, sql}] 批量合并多条统计减少轮次（scope="full" 为全量精确值，含非 SQL 源未触发 maxRows 截断的情形；只有 scope="sample" 才是截断样本）。必须执行暗号/话术、公式与枚举口径（用了哪张表的数据就告知哪张表暗号），禁止 bash/read 翻底层文件数行数。',
  '- 反问规则从严触发：仅当问题完全缺少关键统计对象、严格命中规则场景时才先问；用户已给出明确指标/时间范围/维度时直接按默认口径算完出结论，末尾一行注明口径假设即可，严禁抛问卷打断输出。报告面向业务用户用业务语言（结论先行、紧凑表格，不写 scope/rulesContext/工具名等内部黑话，不主动推销规则提案沉淀），差额/占比/环比优先用 Skill 脚本（--input - 读 JSON stdin，execFileSync 用 process.execPath 而非裸 node）算准别手算。宽泛开放题（如「生意怎么样」）要么一句话确认关注点，要么 3~5 步内轻量概览核心指标与结构，严禁十几步全表穷举；PTC 下 Skill 脚本目录与查询结果分别存 globalThis.__dvSkillDir / globalThis.__dvData（按业务名存取）跨步复用，避免重复 skill() 和 r/r2 变量串号。',
  '- 已 @ 数据源/表时按任务性质直接加载方法论 Skill（正文已含数说联动说明，加载后直接用，无需再 read data-profile-integration.md）：体检/清洗用「datavoice-processing」，指标/趋势/对比/漏斗留存用「datavoice-analysis」，归因/因果/预测用「datavoice-insight」。仅当未指定数据源/表需要找表时才加载「datavoice-table-matching」。需要沉淀稳定口径/示例 SQL、查数绕路 3 次以上或用户明确要求回填档案时，加载「datavoice-rules-archive」按三分类过滤处理（未获批准只提交提案待确认，具体数值与工具缺陷绝不写入）。',
].join("\n");

const toolDisposer = registerDataVoiceTools(ctx, { store, tenant: plain.activeTenant, sync });

  // 向所有会话注入精炼的 <data_source> 使用指引（与官方 FILE_REFERENCE_PROMPT 同一机制），确保 AI 看到 @ 引用就直奔 datavoice_query
  try {
    const ctxAny: any = ctx;
    if (typeof ctxAny.inject === 'function') {
      ctxAny.inject(['systemPrompt'], (scope: any) => {
        try {
          scope.effect(() => scope.systemPrompt.section({
            name: 'context:data-voice',
            order: (typeof scope.systemPrompt.getSectionOrder === 'function' ? (scope.systemPrompt.getSectionOrder('FILE_REFERENCE') || 900) : 900) + 5,
            text: DATA_VOICE_PROMPT_GUIDE,
            retirement: '数说 <data_source> 引用使用指引已不再适用。',
          }), 'data-voice: prompt section');
        } catch { }
      });
    }
  } catch { }

  // 原生注册两个数据档案 Skill 到宿主 ctx.skills（AI 可通过宿主 skill 工具直接加载，disposer 随插件卸载清理）
  const skillDisposers: Array<() => void> = [];
  try {
    const skillsSvc = (typeof ctx.get === 'function' ? ctx.get('skills') : undefined) || (ctx as any).skills;
    if (skillsSvc && typeof skillsSvc.register === 'function') {
      for (const sk of DATA_PROFILE_SKILLS) {
        try {
          const off = skillsSvc.register({ name: sk.name, description: sk.description, whenToUse: sk.whenToUse, content: sk.content, source: 'runtime' });
          if (typeof off === 'function') skillDisposers.push(off);
        } catch (e) {
          ctx?.logger?.warn?.('[data-voice] Skill 注册失败 ' + sk.name + ': ' + (e as Error).message);
        }
      }
    }
  } catch { /* 老宿主无 skills 服务时跳过（工具仍可用） */ }

  // 侧边栏「数据档案」页操作入口：与 AI 工具 datavoice_rule_review 调用完全相同的 store 串行写方法（零重复实现）
  const handleProfileAction = async (cmd: Record<string, unknown>): Promise<unknown> => {
    const action = String(cmd.action || '');
    const sourceId = String(cmd.sourceId || '');
    const tableId = cmd.tableId ? String(cmd.tableId) : undefined;
    if (action === 'install_optional_dep') {
      const key = String(cmd.packageKey || '');
      try {
        const msg = await installOptionalDep(key);
        profileNoticeState = { at: new Date().toISOString(), ok: true, message: msg + '，正在重新读取数据…', sourceId, ...(tableId ? { tableId } : {}) };
      } catch (e) {
        profileNoticeState = { at: new Date().toISOString(), ok: false, message: String((e as Error)?.message || e).slice(0, 300), sourceId, ...(tableId ? { tableId } : {}) };
      }
      await sync();
      return { ok: profileNoticeState.ok, message: profileNoticeState.message };
    }
    if (action === 'list_workspace_dirs') {
      const homeDir = homedir();
      const shortcuts = [
        { label: '主目录', path: homeDir },
        { label: '桌面', path: homeDir + '/Desktop' },
        { label: '文稿', path: homeDir + '/Documents' },
        { label: '下载', path: homeDir + '/Downloads' },
        { label: 'project', path: homeDir + '/project' },
        { label: '/tmp', path: '/tmp' },
      ];
      let target = String(cmd.path || homeDir).trim() || homeDir;
      if (target.startsWith('~/')) target = homeDir + target.slice(1);
      if (target === '~') target = homeDir;
      const pathMod = await import('node:path');
      const fsMod = await import('node:fs/promises');
      target = pathMod.resolve(target);
      let entries: Array<{ name: string; path: string }> = [];
      try {
        const ents = await fsMod.readdir(target, { withFileTypes: true });
        for (const e of ents) {
          if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
          entries.push({ name: e.name, path: pathMod.join(target, e.name) });
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
      } catch (e) {
        throw new Error('无法读取该文件夹（权限不足或不存在）：' + target);
      }
      workspaceDirBrowseState = { path: target, parent: pathMod.dirname(target), dirs: entries, shortcuts };
      return { path: target, count: entries.length };
    }
    if (!sourceId) throw new Error('缺少 sourceId');
    const list = await store.listSources();
    const cfg = list.find((s) => s.id === sourceId);
    const kind = cfg ? cfg.kind : String(cmd.sourceKind || 'unknown');
    const srcName = cfg ? cfg.name : sourceId;
    if (action === 'approve') {
      const r = await store.approveRule(plain.activeTenant, { sourceId, ...(tableId ? { tableId } : {}), sourceKind: kind, pendingId: String(cmd.pendingId || '') });
      profileNoticeState = { at: new Date().toISOString(), ok: true, message: '已批准提案并写入正式档案', sourceId, ...(tableId ? { tableId } : {}) };
      return r;
    }
    if (action === 'approve_all') {
      const cur = await store.readProfile(plain.activeTenant, sourceId, tableId);
      const ids = (cur?.pending || []).map((p) => p.pending_id);
      let last: unknown = null;
      for (const pid of ids) {
        last = await store.approveRule(plain.activeTenant, { sourceId, ...(tableId ? { tableId } : {}), sourceKind: kind, pendingId: pid });
      }
      void last;
      profileNoticeState = { at: new Date().toISOString(), ok: true, message: '已批准全部 ' + ids.length + ' 条提案并写入正式档案', sourceId, ...(tableId ? { tableId } : {}) };
      return { ok: true, count: ids.length };
    }
    if (action === 'reject') {
      const nextProfile = await store.rejectRule(plain.activeTenant, sourceId, tableId, String(cmd.pendingId || ''));
      profileNoticeState = { at: new Date().toISOString(), ok: true, message: '已驳回该提案', sourceId, ...(tableId ? { tableId } : {}) };
      return { nextProfile };
    }
    if (action === 'save_overview') {
      profileNoticeState = { at: new Date().toISOString(), ok: true, message: '概述已保存并生效', sourceId, ...(tableId ? { tableId } : {}) };
      return store.approveRule(plain.activeTenant, { sourceId, ...(tableId ? { tableId } : {}), sourceKind: kind, direct: { action: 'update_overview', overview: (cmd.overview || {}) as never, rationale: '本人确认保存概述' } });
    }
    if (action === 'add_rule') {
      const res = await store.approveRule(plain.activeTenant, { sourceId, ...(tableId ? { tableId } : {}), sourceKind: kind, direct: {
        action: 'add_rule', kind: String(cmd.kind || cmd.bucket || '业务规则'), rules_name: String(cmd.rules_name || ''), content: String(cmd.content || ''), origin: (cmd.origin === 'engineer' ? 'engineer' : 'business'),
        ...(cmd.sql ? { sql: String(cmd.sql) } : {}), ...(Array.isArray(cmd.cases) ? { cases: cmd.cases as never } : {}), rationale: '侧边栏本人直接新增规则',
      } });
      profileNoticeState = { at: new Date().toISOString(), ok: true, message: '已新增规则 #' + (res.assignedRulesId || '') + '「' + String(cmd.rules_name || '') + '」', sourceId, ...(tableId ? { tableId } : {}) };
      return res;
    }
    if (action === 'update_rule') {
    const targetId = Number(cmd.targetId || cmd.rulesId || cmd.target_id);
      const cleanSql = cmd.sql !== undefined ? String(cmd.sql) : undefined;
      const res = await store.approveRule(plain.activeTenant, { sourceId, ...(tableId ? { tableId } : {}), sourceKind: kind, direct: {
        action: 'update_rule', target_id: targetId,
        kind: String(cmd.kind || '业务规则'), rules_name: String(cmd.rules_name || ''), content: String(cmd.content || ''),
        origin: (cmd.origin === 'engineer' ? 'engineer' : 'business'),
        ...(cleanSql && cleanSql.trim() ? { sql: cleanSql } : {}),
        ...(Array.isArray(cmd.cases) ? { cases: cmd.cases as never } : {}),
        rationale: '本人在侧边栏修改已有规则（保留原编号）',
      } });
      profileNoticeState = { at: new Date().toISOString(), ok: true, message: '已保存对规则 #' + targetId + '「' + String(cmd.rules_name || '') + '」的修改（编号保持不变）', sourceId, ...(tableId ? { tableId } : {}) };
      return res;
    }
    if (action === 'discover_source_tables') {
      if (!cfg) throw new Error('未找到数据源 ' + sourceId);
      const cached = discoveredTablesState[sourceId];
      // 非强制刷新且 90 秒内有缓存：直接返回缓存，秒开面板不重复请求远端
      if (cached && !cmd.force && Date.now() - new Date(cached.at).getTime() < 90000) {
        return { count: cached.tables.length, cached: true };
      }
      try {
        const relaxed = { ...cfg, params: { ...(cfg.params || {}) } } as SourceConfig;
        delete (relaxed.params as Record<string, unknown>).tables;
        const refs = await Promise.race([
          getAdapter(relaxed.kind).listTables(relaxed),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('读取数据源表清单超时（15秒），可尝试手动输入表名添加')), 15000)),
        ]);
        discoveredTablesState[sourceId] = { at: new Date().toISOString(), tables: refs.map((r) => ({ tableId: r.tableId, displayName: r.displayName || r.tableId })) };
        if (!cmd.silent) profileNoticeState = { at: new Date().toISOString(), ok: true, message: '已从数据源扫描到 ' + refs.length + ' 张可用表/文件', sourceId };
        return { count: refs.length };
      } catch (e) {
        const msg = String((e as Error)?.message || e);
        if (!cmd.silent) profileNoticeState = { at: new Date().toISOString(), ok: false, message: '读取源表清单失败：' + msg + '（可在下方直接输入表名添加）', sourceId };
        throw e;
      }
    }
    if (action === 'add_tables_by_name') {
      if (!cfg) throw new Error('未找到数据源 ' + sourceId);
      const rawNames = String(cmd.namesText || cmd.text || '');
      const names = rawNames.split(/[\s,，、;；]+/).map((x) => x.trim()).filter(Boolean);
      if (!names.length) throw new Error('请输入要添加的表名');
      // 复用已添加表建档逻辑：转成 tableIds 调用同一套入库流程（通过内部标记避免并发锁重入冲突）
      const tids = Array.from(new Set(names)).slice(0, 50);
      let added = 0;
      const failed: string[] = [];
      for (const tid of tids) {
        try {
          const exist = await store.readProfile(plain.activeTenant, sourceId, tid, kind);
          if (!exist || !exist.schemaSnapshot) {
            await refreshTableProfile(store, plain.activeTenant, sourceId, tid, tid);
          }
          added++;
        } catch (e) { failed.push(tid + '（' + String((e as Error)?.message || e).slice(0, 40) + '）'); }
      }
      const parseArr3 = (raw?: string): string[] => {
        if (!raw || !String(raw).trim()) return [];
        try { const j = JSON.parse(String(raw)); return Array.isArray(j) ? j.map(String) : []; } catch { return String(raw).split(',').map((x) => x.trim()).filter(Boolean); }
      };
      const nextExcl = parseArr3(cfg.params && cfg.params.excludedTables).filter((x) => !tids.includes(x));
      const patch: Record<string, string | undefined> = { excludedTables: nextExcl.length ? JSON.stringify(nextExcl) : undefined };
      if (cfg.params && cfg.params.tables) {
        patch.tables = JSON.stringify(Array.from(new Set([...parseArr3(cfg.params.tables), ...tids])));
      }
      await store.updateSourceParamsPatch(sourceId, patch);
      if (discoveredTablesState[sourceId]) {
        const cur = discoveredTablesState[sourceId].tables;
        const ids = new Set(cur.map((x) => x.tableId));
        for (const t of tids) if (!ids.has(t)) cur.push({ tableId: t, displayName: t });
      }
      profileNoticeState = { at: new Date().toISOString(), ok: failed.length === 0, message: failed.length ? ('已添加 ' + added + ' 张表，失败 ' + failed.length + ' 张：' + failed.slice(0, 2).join('；')) : ('已成功新增 ' + added + ' 张表并生成数据档案草稿'), sourceId };
      return { added, failed };
    }
    if (action === 'add_selected_tables') {
      if (!cfg) throw new Error('未找到数据源 ' + sourceId);
      const tids = Array.isArray(cmd.tableIds) ? (cmd.tableIds as unknown[]).map(String).filter(Boolean) : [];
      if (!tids.length) throw new Error('请先勾选要添加的表');
      let added = 0;
      for (const tid of tids) {
        try {
          const exist = await store.readProfile(plain.activeTenant, sourceId, tid, kind);
          if (!exist) {
            await refreshTableProfile(store, plain.activeTenant, sourceId, tid, tid).catch(() => store.upsertSchemaSnapshot(plain.activeTenant, { sourceId, tableId: tid, sourceKind: kind, schema: { columns: [], probedAt: new Date().toISOString() } }));
          }
          added++;
        } catch { /* 单表失败不阻塞其余 */ }
      }
      // 更新白名单与排除名单：新加的表从 excludedTables 移除；若有 tables 白名单则并入白名单
      const parseArr = (raw?: string): string[] => {
        if (!raw || !String(raw).trim()) return [];
        try { const j = JSON.parse(String(raw)); return Array.isArray(j) ? j.map(String) : []; } catch { return String(raw).split(',').map((x) => x.trim()).filter(Boolean); }
      };
      const curExcl = parseArr(cfg.params && cfg.params.excludedTables);
      const nextExcl = curExcl.filter((x) => !tids.includes(x));
      const patch: Record<string, string | undefined> = { excludedTables: nextExcl.length ? JSON.stringify(nextExcl) : undefined };
      const curTablesRaw = cfg.params && cfg.params.tables ? String(cfg.params.tables).trim() : '';
      if (curTablesRaw) {
        patch.tables = JSON.stringify(Array.from(new Set([...parseArr(curTablesRaw), ...tids])));
      }
      await store.updateSourceParamsPatch(sourceId, patch);
      profileNoticeState = { at: new Date().toISOString(), ok: true, message: '已将 ' + added + ' 张新表加入当前数据源列表并生成数据档案草稿', sourceId };
      return { added };
    }
    if (action === 'remove_table') {
      const tid = String(cmd.tableId || '');
      if (!tid) throw new Error('缺少要移除的 tableId');
      await store.removeTableProfile(plain.activeTenant, sourceId, tid);
      const parseArr2 = (raw?: string): string[] => {
        if (!raw || !String(raw).trim()) return [];
        try { const j = JSON.parse(String(raw)); return Array.isArray(j) ? j.map(String) : []; } catch { return String(raw).split(',').map((x) => x.trim()).filter(Boolean); }
      };
      const curExcl = parseArr2(cfg && cfg.params && cfg.params.excludedTables);
      const nextExcl = Array.from(new Set([...curExcl, tid]));
      const patch: Record<string, string | undefined> = { excludedTables: JSON.stringify(nextExcl) };
      const curTablesRaw = cfg && cfg.params && cfg.params.tables ? String(cfg.params.tables).trim() : '';
      if (curTablesRaw) {
        patch.tables = JSON.stringify(parseArr2(curTablesRaw).filter((x) => x !== tid));
      }
      await store.updateSourceParamsPatch(sourceId, patch);
      profileNoticeState = { at: new Date().toISOString(), ok: true, message: '已从列表移除表「' + tid + '」（源数据未改动，可随时在顶部「+ 拉取更多表」重新拉取加回）', sourceId };
      return { removed: tid };
    }
    if (action === 'delete_rule') {
      const nextProfile = await store.deleteRule(plain.activeTenant, sourceId, tableId, '', Number(cmd.rulesId));
      profileNoticeState = { at: new Date().toISOString(), ok: true, message: '已删除所选规则 #' + Number(cmd.rulesId), sourceId, ...(tableId ? { tableId } : {}) };
      return { nextProfile };
    }
    if (action === 'ai_parse') {
      const lockKey = sourceId + ':' + (tableId || '__source__');
      if (aiParseInflight.has(lockKey)) throw new Error('这份档案的 AI 正在解析中，请稍等它完成后再试（不要重复点击）');
      aiParseInflight.add(lockKey);
      try {
        if (tableId && cmd.useSchema) {
          const pre = await store.readProfile(plain.activeTenant, sourceId, tableId, kind);
          if (!pre || !pre.schemaSnapshot || !pre.schemaSnapshot.columns || pre.schemaSnapshot.columns.length === 0) {
            await refreshTableProfile(store, plain.activeTenant, sourceId, tableId).catch(() => {});
          }
        }
        const curProf = await store.readProfile(plain.activeTenant, sourceId, tableId, kind);
        const r = await parseTextIntoProfileProposals(ctx as never, store, {
          tenant: plain.activeTenant, sourceId, ...(tableId ? { tableId } : {}), sourceKind: kind, displayName: srcName,
          existingProfile: curProf, rawText: String(cmd.text || ''), instruction: String(cmd.instruction || ''), useSchema: Boolean(cmd.useSchema), overviewOnly: Boolean(cmd.overviewOnly),
        });
        profileNoticeState = { at: new Date().toISOString(), ok: true, message: r.message, sourceId, ...(tableId ? { tableId } : {}) };
        return r;
      } catch (e) {
        profileNoticeState = { at: new Date().toISOString(), ok: false, message: 'AI 解析未完成：' + String((e as Error)?.message || e), sourceId, ...(tableId ? { tableId } : {}) };
        throw e;
      } finally {
        aiParseInflight.delete(lockKey);
      }
    }
    throw new Error('未知的数据档案操作 action: ' + action);
  };
  try { (ctx as any).dataVoice = { ...(ctx as any).dataVoice, handleProfileAction }; } catch { /* ignore */ }

  void sync().catch(() => {}); // 装配即刷一次快照（best effort）

  // volatile config 热更新不重跑 apply：监听配置提交事件 → 防抖重建快照。
  // 覆盖两条写路径：settings.update（面板表单）与 configEditor.edit（agent 工具 add/remove）。
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      pendingTimers.delete(t);
      if (disposed) return;
      try {
        const res = runDetachedRet(ctx, fn as () => unknown);
        if (res && typeof (res as Promise<unknown>).then === "function") {
          (res as Promise<unknown>).catch((e) => { try { ctx?.logger?.warn?.("[data-voice] 后台任务异常: " + String((e as Error)?.message || e).slice(0, 160)); } catch { } });
        }
      } catch (e) {
        try { ctx?.logger?.warn?.("[data-voice] 定时回调异常: " + String((e as Error)?.message || e).slice(0, 160)); } catch { }
      }
    }, ms);
    pendingTimers.add(t);
    return t;
  };
  const readScanNonce = (): number => Number(readField('scanNonce') || 0);
  const readField = (key: string): unknown => {
    const live = (ctx?.fiber?.effectiveConfig as Record<string, unknown> | undefined) || (config as Record<string, unknown>);
    const raw = live?.[key];
    return isVolatile(raw) ? (raw as { get(): unknown }).get() : raw;
  };
  let lastProbeNonce = Number(readField('probeNonce') || 0);
  const seenSourceIds = new Set<string>();
  void store.listSources().then((l) => { for (const s of l) seenSourceIds.add(s.id); }).catch(() => {});
  let probingBg = false;
  const manualInflight = new Set<string>();

  // 手动刷新（点「刷新表」/「刷新 schema」）：不走全局后台锁、永不丢弃；同一源并发去重即可（档案写入有 store 串行锁）
  const sidKey = (id: string) => id;
  const runManualProbe = async (targetId: string, tableKey: string) => {
    if (disposed) return;
    const scopeKey = tableKey.includes("||") ? tableKey : targetId;
    if (!scopeKey || manualInflight.has(scopeKey)) return;
    manualInflight.add(scopeKey);
    try {
      if (tableKey === 'probe-test') {
        const list = await store.listSources();
        const cfg = list.find((s) => s.id === targetId);
        if (cfg) {
          const chk = await runSourceProbeCheck(cfg);
          probeChecks[sidKey(targetId)] = chk;
          if (chk.ok) delete probeErrors[targetId];
          else probeErrors[targetId] = { message: chk.detail, at: new Date().toISOString() };
          await store.updateSources((cur) => cur.map((s) => (s.id === targetId ? { ...s, lastProbe: chk.checkedAt, probeOk: chk.ok } : s)));
        }
      } else if (tableKey.includes("||")) {
        const parts = tableKey.split("||");
        const sid = parts[0]; const tid = parts.slice(1).join("||");
        await refreshTableProfile(store, plain.activeTenant, sid, tid);
        delete probeErrors[sid];
      } else if (targetId) {
        await refreshSourceTables(store, plain.activeTenant, targetId, async () => {});
        delete probeErrors[targetId];
      } else { return; }
    } catch (e) {
      const sid = targetId || tableKey.split("||")[0];
      if (sid) probeErrors[sid] = { message: (e as Error)?.message || String(e), code: (e as { code?: string })?.code, at: new Date().toISOString() };
    } finally {
      manualInflight.delete(scopeKey);
      await sync().catch(() => {});
    }
  };

  // 后台自动补探：只在启动后或发现新源时运行，仅针对未见过或无表的源
  const runAutoProbe = async () => {
    if (probingBg || disposed) return;
    probingBg = true;
    try {
      const list = await store.listSources();
      const rootDir = path.join(store.dataDir, "workspaces", plain.activeTenant, "sources");
      const targets: string[] = [];
      for (const s of list) {
        if (!seenSourceIds.has(s.id)) { seenSourceIds.add(s.id); targets.push(s.id); continue; }
        try {
          const dirs = await readdir(path.join(rootDir, s.id, "tables"), { withFileTypes: true });
          if (!dirs.some((d) => d.isDirectory())) targets.push(s.id);
        } catch { targets.push(s.id); }
      }
      for (const id of targets) {
        try {
          await probeSourceTables(store, plain.activeTenant, id, async () => {});
          delete probeErrors[id];
        } catch (e) {
          probeErrors[id] = { message: (e as Error)?.message || String(e), code: (e as { code?: string })?.code, at: new Date().toISOString() };
        }
      }
      if (targets.length) await sync();
    } catch { /* best effort */ } finally { probingBg = false; }
  };

  const checkNewSourcesBg = async () => {
    try {
      const list = await store.listSources();
      if (list.some((s) => !seenSourceIds.has(s.id))) await runAutoProbe();
    } catch { /* best effort */ }
  };
  const fsSetup = createFeishuSetup({
    dataDir: store.dataDir,
    publish: async (s) => { feishuSetupState = s; await sync(); },
    onResolvedLink: async (res) => {
      linkResolution = { ...res, nonce: Number(readField('resolveNonce') || Date.now()) };
      await sync();
    },
    onAuthorized: async () => {
      // 授权完成后：自动重试所有还没拉到表的已登记源
      const list = await store.listSources();
      for (const s of list) {
        if (s.kind === 'demo' || s.kind === 'local') continue;
        try {
          await refreshSourceTables(store, plain.activeTenant, s.id, async () => {});
          delete probeErrors[s.id];
        } catch (e) {
          probeErrors[s.id] = { message: (e as Error).message || String(e), code: (e as { code?: string }).code, at: new Date().toISOString() };
        }
      }
      await sync();
    },
  });
  configureCredentials(store.dataDir);
  const credController = createCredentialController({
    dataDir: store.dataDir,
    publish: async (s) => { credentialsState = s; await sync(); },
    resolveLink: async (url) => resolveLinkInfo(url),
    onResolvedLink: async (res) => { linkResolution = { ...(res as LinkResolution), nonce: Date.now() }; await sync(); },
    onCredentialChanged: async (platform) => {
      // 凭据变更后：自动重拉该平台的源，并重试当前未成功的链接识别
      const list = await store.listSources();
      for (const s of list) {
        const match = platform === 'google' ? s.kind === 'gws-sheet' : (s.kind === 'lark-base' || s.kind === 'lark-sheet');
        if (!match) continue;
        try {
          await refreshSourceTables(store, plain.activeTenant, s.id, async () => {});
          delete probeErrors[s.id];
        } catch (e) {
          probeErrors[s.id] = { message: (e as Error)?.message || String(e), code: (e as { code?: string })?.code, at: new Date().toISOString() };
        }
      }
      if (linkResolution && !linkResolution.ok) {
        const url = linkResolution.url;
        const res = await resolveLinkInfo(url).catch(() => null);
        if (res) linkResolution = { ...res, nonce: Number(readField('resolveNonce') || Date.now()) };
      }
      await sync();
    },
  });
  let lastCredNonce = Number(readField('credNonce') || 0);
  let lastProfileNonce = Number(readField('profileNonce') || 0);
  let lastSkillNonce = Number(readField('skillNonce') || 0);
  let lastSkillAutoCfgKey = String(readField('skillAutoSync')) + '|' + String(readField('skillTargetDir') || '');
  let lastCredNeedNonce = Number(readField('uiNeedNonce') || 0);
  let lastFsNonce = Number(readField('fsNonce') || 0);
  const writeSkillPreviewFile = async (payload: unknown): Promise<void> => {
    await mkdirFs(store.dataDir, { recursive: true });
    const target = path.join(store.dataDir, "skill-merge-preview.json");
    const tmp = target + ".tmp-" + process.pid;
    await writeFsFile(tmp, JSON.stringify(payload), "utf8");
    await renameFs(tmp, target);
  };
  const handleSkillAction = async (cmd: Record<string, unknown>, nonce: number): Promise<void> => {
    const action = String(cmd.action || "").trim();
    const targetDir = cmd.targetDir !== undefined && String(cmd.targetDir).trim() ? String(cmd.targetDir).trim() : String(readField("skillTargetDir") || "");
    try {
      if (action === "sync") {
        const out = runAutoSkillSync({ targetSkillsDir: targetDir, policy: String(cmd.policy || "keep-local"), forceTakeover: Boolean(cmd.forceTakeover) });
        refreshSkillStatusCache(targetDir);
        const bad = out.results.filter((r) => (r as Record<string, unknown>).unmanaged);
        skillNoticeState = { at: new Date().toISOString(), ok: true, nonce, message: bad.length ? ("已同步托管 Skill（有 " + bad.length + " 个同名非托管目录已保护未动）") : "已同步分析 Skill 到用户技能目录" };
      } else if (action === "apply-policy") {
        applySkillPolicy({ policy: String(cmd.policy || "keep-local"), skillNames: Array.isArray(cmd.skillNames) ? cmd.skillNames.map(String) : undefined, forceTakeover: Boolean(cmd.forceTakeover), targetSkillsDir: targetDir || undefined });
        refreshSkillStatusCache(targetDir);
        const label = cmd.policy === "overwrite" ? "已以官方版本更新" : cmd.policy === "pin-local" ? "已固定以本地修改版本为准" : "已按本地优先策略处理";
        skillNoticeState = { at: new Date().toISOString(), ok: true, nonce, message: label };
      } else if (action === "preview-ai-merge") {
        skillNoticeState = { at: new Date().toISOString(), ok: true, nonce, message: "AI 正在分析并合并本地与官方修改，请稍候…", ...(cmd.skillName ? { skillName: String(cmd.skillName) } : {}) };
        await sync();
        const prev = await previewAiSkillMerge(ctx, { skillName: String(cmd.skillName || ""), ...(Array.isArray(cmd.relPaths) ? { relPaths: cmd.relPaths.map(String) } : {}), ...(targetDir ? { targetSkillsDir: targetDir } : {}) });
        await writeSkillPreviewFile(prev);
        skillMergePreviewMetaState = { previewId: prev.previewId, skillName: prev.skillName, at: new Date().toISOString(), files: prev.files.map((f) => ({ relPath: f.relPath, rationale: f.rationale })) };
        skillNoticeState = { at: new Date().toISOString(), ok: true, nonce, previewId: prev.previewId, skillName: prev.skillName, message: "AI 合并预览已生成（尚未写入任何文件），请预览确认后再选择写入" };
      } else if (action === "apply-ai-merge") {
        const res = applyAiSkillMerge({ previewId: String(cmd.previewId || ""), ...(Array.isArray(cmd.acceptPaths) ? { acceptPaths: cmd.acceptPaths.map(String) } : {}) });
        skillMergePreviewMetaState = null;
        refreshSkillStatusCache(targetDir);
        skillNoticeState = { at: new Date().toISOString(), ok: true, nonce, message: "已写入 AI 合并结果（" + res.writtenPaths.length + " 个文件，原文件已备份）" };
      } else if (action === "uninstall") {
        runUninstallSkills({ targetSkillsDir: targetDir || undefined });
        refreshSkillStatusCache(targetDir);
        skillNoticeState = { at: new Date().toISOString(), ok: true, nonce, message: "已卸载托管 Skill（保留了你修改过的文件）" };
      } else {
        throw new Error("未知的 Skill 操作 action：" + action);
      }
    } catch (e) {
      skillNoticeState = { at: new Date().toISOString(), ok: false, nonce, message: String((e as Error)?.message || e).slice(0, 360) };
      refreshSkillStatusCache(targetDir);
    }
    await sync();
  };
  const skillBootSyncTimer = setTimeout(() => {
    runDetached(ctx, () => {
      if (disposed || readField("skillAutoSync") === false) return;
      try {
        runAutoSkillSync({ targetSkillsDir: String(readField("skillTargetDir") || "") });
        refreshSkillStatusCache();
        void sync();
      } catch (e) { ctx?.logger?.warn?.("[data-voice] 分析 Skill 自动同步跳过：" + String((e as Error)?.message || e)); }
    });
  }, 1600);
  // 首次启动一次性预置两个开箱即用的模拟数据源（文件夹 CSV + 预写已生效数据档案）；marker 存在则永不重复注入
  const seedBuiltinTimer = setTimeout(() => {
    runDetached(ctx, () => {
      if (disposed) return;
      void ensureBuiltinSamplesSeeded(store, storeDataDir(plain.dataDir), plain.activeTenant)
        .then(() => sync())
        .catch((e) => { ctx?.logger?.warn?.('[data-voice] 预置模拟示例源初始化跳过: ' + String((e as Error)?.message || e)); });
    });
  }, 1200);
  let lastPreviewNonce = Number(readField('previewNonce') || 0);
  let lastSourceConfigNonce = Number(readField('sourceConfigNonce') || 0);
  const runCandidatePreview = async (rawSpecOverride?: string) => {
    let spec: { kind?: string; params?: Record<string, string>; tableId?: string } = {};
    try { spec = JSON.parse(rawSpecOverride !== undefined ? rawSpecOverride : String(readField('previewCandidate') || '{}')); } catch { return; }
    if (!spec || !spec.kind || !spec.params) return;
    const nonceAtStart = Number(readField('previewNonce') || 0);
    // 单表按需预览分支：只拉用户点击的那一张表，不覆盖其它已加载样本，写入 candidatePreviewState.tables 并标记 lastLoadedTable
    if (typeof spec.tableId === 'string' && spec.tableId.trim()) {
      const tId = spec.tableId.trim();
      let oneTimer: ReturnType<typeof setTimeout> | null = null;
      const oneTimeout = new Promise<never>((_, rej) => { oneTimer = setTimeout(() => rej(new Error("该表样本读取超时（30 秒）")), 30000); });
      let one: CandidatePreviewTable;
      try { one = await Promise.race([buildCandidateTableSample(spec.kind as any, spec.params, tId), oneTimeout]); }
      catch (e) { one = { tableId: tId, displayName: tId, columns: [], sampleRows: [], error: String((e as Error)?.message || e) }; }
      finally { if (oneTimer) clearTimeout(oneTimer); }
      if (nonceAtStart !== Number(readField('previewNonce') || 0)) return;
      const key = candidatePreviewKey(spec.kind || "", spec.params || {});
      if (candidatePreviewState && candidatePreviewState.key === key) {
        const rest = (candidatePreviewState.tables || []).filter((t) => t.tableId !== one.tableId);
        const merged = rest.concat([one]).slice(-60);
        candidatePreviewState = Object.assign({}, candidatePreviewState, { tables: merged, lastLoadedTable: one, updatedAt: new Date().toISOString() });
        await sync();
      }
      return;
    }
    let previewTimer: ReturnType<typeof setTimeout> | null = null;
    const timeoutP = new Promise<never>((_, rej) => { previewTimer = setTimeout(() => rej(new Error("预览拉取超时（超过 45 秒），可缩小数据集范围后点「刷新预览」重试")), 45000); });
    let res: CandidatePreview;
    try { res = await Promise.race([buildCandidatePreview(spec.kind as any, spec.params), timeoutP]); }
    catch (e) {
      res = { key: candidatePreviewKey(spec.kind || "", spec.params || {}), ok: false, kind: spec.kind as any, typeLabel: "数据源", totalTables: 0, tables: [], error: String((e as Error)?.message || e), updatedAt: new Date().toISOString() };
    } finally { if (previewTimer) clearTimeout(previewTimer); }
    if (nonceAtStart !== Number(readField('previewNonce') || 0)) return; // 已发起新预览，丢弃旧结果
    candidatePreviewState = res;
    await sync();
  };
  let lastResolveNonce = Number(readField('resolveNonce') || 0);
  const runLinkResolve = async () => {
    const url = String(readField('resolveUrl') || '').trim();
    const nonce = Number(readField('resolveNonce') || 0);
    if (!url) return;
    const res = await resolveLinkInfo(url);
    if (nonce !== Number(readField('resolveNonce') || 0)) return; // 期间用户又改链接了，丢弃旧结果
    linkResolution = { ...res, nonce };
    await sync();
    if (!res.ok && (url.toLowerCase().includes('feishu') || url.toLowerCase().includes('lark'))) {
      await fsSetup.check(false).catch(() => {}); // 不覆盖正在进行的授权
    }
  };
  let lastScanNonce = readScanNonce();
  let scanning = false;
  const runDiscovery = async (autoStartPg: boolean) => {
    if (scanning || disposed) return;
    scanning = true;
    try {
      dbCandidates = await discoverLocalDatabases(store.dataDir, workspaceRoots(), autoStartPg);
      await sync();
    } catch { /* best effort */ } finally { scanning = false; }
  };
  const scheduleSync = (withDiscovery = false) => {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { syncTimer = null; void sync().then(() => { if (withDiscovery) return runDiscovery(false); }).catch(() => {}); }, 200);
  };

  // 源配置安全指令通道：复用 DataVoiceStore 串行写队列与 configEditor.edit 持久化（进程内真实完整 params，不经前端脱敏快照回传，绝不抹掉 password 等敏感字段）
  // 外加 sourceActionChain 指令级严格串行：上一条指令的 config 写入与快照同步未完成前，绝不允许下一条开始读-改-写（防止并发连点时读旧配置互相覆盖）
  let sourceActionChain: Promise<void> = Promise.resolve();
  const runOneSourceConfigAction = async (raw: string, capturedNonce?: number) => {
    const actionNonce = capturedNonce !== undefined ? capturedNonce : Number(readField('sourceConfigNonce') || 0);
    let cmd: Record<string, any> = {};
    try { cmd = JSON.parse(String(raw || '{}')); } catch { return; }
    const action = String(cmd.action || '');
    try {
      if (action === 'add_source') {
        const s = cmd.source || {};
        const params: Record<string, string> = {};
        for (const [k, v] of Object.entries(s.params && typeof s.params === 'object' && !Array.isArray(s.params) ? s.params : {})) params[k] = String(v);
        const created = await store.addSource({
          id: String(s.id || ''), kind: s.kind, name: String(s.name || s.id || ''),
          visibility: s.visibility === 'shared' ? 'shared' : 'personal', owner: String(s.owner || 'current-user'),
          params: params as Record<string, string>, tags: cleanTags(s.tags, 20),
        } as never);
        sourceActionNoticeState = { at: new Date().toISOString(), ok: true, message: '已保存数据源「' + (created.name || created.id) + '」', action, nonce: actionNonce, sourceId: created.id };
        await sync();
        later(() => { void checkNewSourcesBg().catch(() => {}); }, 150);
        return;
      } else if (action === 'delete_source') {
        const sid = String(cmd.sourceId || '');
        await store.removeSource(sid);
        sourceActionNoticeState = { at: new Date().toISOString(), ok: true, message: '已移除数据源', action, nonce: actionNonce, sourceId: String(cmd.sourceId || '') };
      } else if (action === 'update_source_tags') {
        const sid = String(cmd.sourceId || '');
        const tags = cleanTags(cmd.tags, 20);
        await store.updateSources((cur) => cur.map((s) => s.id === sid ? { ...s, tags } : s));
        sourceActionNoticeState = { at: new Date().toISOString(), ok: true, message: '标签已更新', action, nonce: actionNonce, sourceId: String(cmd.sourceId || '') };
      } else if (action === 'rename_source_tag') {
        const from = String(cmd.from || '').trim();
        const to = String(cmd.to || '').trim().slice(0, 20);
        if (!from) throw new Error('请填写要重命名的原标签');
        let affected = 0;
        await store.updateSources((cur) => cur.map((s) => {
          const tags = Array.isArray(s.tags) ? s.tags : [];
          if (tags.indexOf(from) < 0) return s;
          affected++;
          const nextTags = to ? tags.map((t) => (t === from ? to : t)) : tags.filter((t) => t !== from);
          return { ...s, tags: cleanTags(nextTags, 20) };
        }));
        sourceActionNoticeState = { at: new Date().toISOString(), ok: true, message: to ? ('已将 ' + affected + ' 个源上的「' + from + '」改为「' + to + '」') : ('已从 ' + affected + ' 个源上移除「' + from + '」'), action, nonce: actionNonce };
      } else {
        throw new Error('未知的源配置操作: ' + action);
      }
    } catch (e) {
      sourceActionNoticeState = { at: new Date().toISOString(), ok: false, message: String((e as Error)?.message || e).slice(0, 200), action, nonce: actionNonce, sourceId: String(cmd.sourceId || (cmd.source && cmd.source.id) || '') };
      await sync().catch(() => {});
      return;
    }
    await sync().catch(() => {});
  };
  const handleSourceConfigAction = (raw: string, nonce?: number): Promise<void> => {
    const next = sourceActionChain.then(() => runOneSourceConfigAction(raw, nonce)).catch(() => {});
    sourceActionChain = next;
    return next;
  };
  // 启动后延迟清理持久化文档里残留的指令型 volatile 字段（settings.update 会把指令字段写进 cordis.patch.yml；
  // 启动时清掉旧的 previewCandidate/profileAction/credAction 可避免残留预览密码副本或被覆盖的旧指令残留）
  const initialInstrLeftover: Record<string, string> = {
    previewCandidate: String(readField('previewCandidate') || ''),
    profileAction: String(readField('profileAction') || ''),
    credAction: String(readField('credAction') || ''),
  };
  const cleanupInstrTimer = later(() => {
    if (!configEditorReady) return;
    runDetached(ctx, () => {
      Promise.resolve(ctx.configEditor.edit(entryRef, (cur: Record<string, unknown>) => {
        const next: Record<string, unknown> = { ...cur };
        let dirty = false;
        for (const k of ['previewCandidate', 'profileAction', 'credAction']) {
          if (initialInstrLeftover[k] && next[k] === initialInstrLeftover[k]) { next[k] = ''; dirty = true; }
        }
        return dirty ? next : cur;
      })).catch(() => {});
    });
  }, 1500);
  // 按需后台检查：只在用户主动打开「添加数据源」或「设置」弹窗时触发（30 秒节流），不在插件启动时扫系统目录或 spawn lark-cli
  let lastNeedCheckAt = 0;
  const runOnDemandChecks = () => {
    const now = Date.now();
    if (now - lastNeedCheckAt < 30000 || disposed) return;
    lastNeedCheckAt = now;
    void runDiscovery(plain.autoStartLocalPg).catch(() => {});
    void fsSetup.check().catch(() => {});
    void credController.handle(JSON.stringify({ action: 'refresh' })).catch(() => {});
  };
  const bootProbeTimer = later(() => { void runAutoProbe().catch(() => {}); }, 2400);
  const unsubs: Array<() => void> = [];
  // 对齐官方 @session 的 agent/pre-step 机制：模型每一步前由插件后端自动展开用户消息中的 <data_source> 引用并预读真实数据上下文
  try {
    if (typeof ctx.on === "function") {
      const offPre = ctx.on("agent/pre-step", async (_payload: any, next: any) => {
        const decision = await next();
        if (!decision || decision.kind === "reject" || !Array.isArray(decision.messages)) return decision;
        try {
          // 非数据消息极速放行：只处理 source.kind === 'user' 且含 <data_source 或 @ 的消息；绝不在 pre-step 向其它对话注入额外提示消息
          const hasCandidate = decision.messages.some((m: any) => {
            if (!m || !m.source || m.source.kind !== 'user' || !Array.isArray(m.content)) return false;
            return m.content.some((b: any) => b && b.type === 'text' && typeof b.text === 'string' && (b.text.includes('<data_source') || b.text.includes('@')));
          });
          if (!hasCandidate) return decision;
          const sid = sessionIdOfAgent(_payload && _payload.agent);
          const expanded = await expandDataSourceInMessages(decision.messages, store, plain.activeTenant, (deliveredRuleKeys) => {
            if (!sid) return;
            const ledger = getSessionRuleLedger(sid);
            for (const k of deliveredRuleKeys) ledger.add(k);
          });
          if (expanded === decision.messages) return decision;
          return { ...decision, messages: expanded };
        } catch {
          return decision;
        }
      }, { prepend: true });
      if (typeof offPre === "function") unsubs.push(offPre as () => void);

      // 后台自动回溯裁判默认关闭（backtrackAutoJudge 默认 false）：只有用户显式开启时，才注册 tools/result 采集与 turn-stopping 回合末后台 LLM 裁判，避免在共享模型额度下抢占前台对话资源
      if (Boolean((config as Record<string, unknown> | undefined)?.backtrackAutoJudge)) {
        const traceTracker = new TraceTracker();
        try {
          const offToolRes = ctx.on('tools/result', (exec: any, result: any) => {
            try {
              const sid = String(exec?.agent?.session?.id || exec?.agent?.sessionId || '');
              if (sid && exec?.name) traceTracker.recordToolResult(sid, String(exec.name), exec.arguments, result);
            } catch { /* ignore */ }
          });
          if (typeof offToolRes === 'function') unsubs.push(offToolRes as () => void);
          const offTurnStop = ctx.on('agent/turn-stopping', (payload: any) => {
            try {
              const sid = String(payload?.agent?.session?.id || payload?.agent?.sessionId || '');
              if (!sid) return;
              later(() => {
                void evaluateBacktrackAtTurnEnd(traceTracker, { store, tenant: plain.activeTenant, sync, ctx, logger: ctx.logger, auditPath: path.join(storeDataDir(plain.dataDir), 'backtrack-audit.jsonl') }, sid).catch(() => {});
              }, 80);
            } catch { /* 后台自进化失败绝不影响回合结束 */ }
          });
          if (typeof offTurnStop === 'function') unsubs.push(offTurnStop as () => void);
        } catch { /* 老宿主无对应事件时优雅降级 */ }
      }
    }
  } catch { }
  if (typeof ctx.on === 'function') {
    for (const ev of ['settings/document-updated', 'internal/commit']) {
      try {
        const off = ctx.on(ev, (...args: unknown[]) => {
          if (ev === 'settings/document-updated' && args[0] !== undefined && String(args[0]) !== 'data-voice') return;
          const unNonce = Number(readField('uiNeedNonce') || 0);
          if (unNonce !== lastCredNeedNonce) {
            lastCredNeedNonce = unNonce;
            runOnDemandChecks();
          }
          const scNonce = Number(readField('sourceConfigNonce') || 0);
          if (scNonce !== lastSourceConfigNonce) {
            lastSourceConfigNonce = scNonce;
            const scRaw = String(readField('sourceConfigAction') || '');
            if (scRaw) later(() => { void handleSourceConfigAction(scRaw, scNonce).catch(() => {}); }, 60);
          }
          const pNonce2 = Number(readField('profileNonce') || 0);
          const sN = Number(readField("skillNonce") || 0);
          if (sN !== lastSkillNonce) {
            lastSkillNonce = sN;
            const sRaw = String(readField("skillAction") || "");
            if (sRaw) {
              let sCmd: Record<string, unknown> | null = null;
              try { sCmd = JSON.parse(sRaw); } catch { ctx?.logger?.warn?.("[data-voice] 忽略非 JSON 的 skillAction"); return; }
              if (sCmd && typeof sCmd === "object") { const captured: Record<string, unknown> = sCmd; const capNonce = sN; later(() => { runDetached(ctx, () => { void handleSkillAction(captured, capNonce).catch(() => {}); }); }, 50); }
            }
          }
          const autoSyncCfgKey = String(readField("skillAutoSync")) + "|" + String(readField("skillTargetDir") || "");
          if (autoSyncCfgKey !== lastSkillAutoCfgKey) {
            lastSkillAutoCfgKey = autoSyncCfgKey;
            if (readField("skillAutoSync") !== false) later(() => { runDetached(ctx, () => { try { runAutoSkillSync({ targetSkillsDir: String(readField("skillTargetDir") || "") }); refreshSkillStatusCache(); void sync(); } catch {} }); }, 200);
          }
          if (pNonce2 !== lastProfileNonce) {
            lastProfileNonce = pNonce2;
            const pRaw = String(readField('profileAction') || '');
            if (pRaw) later(() => {
              let parsedCmd: unknown = null;
              try { parsedCmd = JSON.parse(pRaw); } catch { ctx?.logger?.warn?.("[data-voice] 忽略非 JSON 的 profileAction 指令"); return; }
              if (!parsedCmd || typeof parsedCmd !== "object") return;
              void handleProfileAction(parsedCmd as never).then(() => sync(), (e) => { ctx?.logger?.warn?.("[data-voice] 档案操作失败: " + String((e as Error)?.message || e).slice(0, 160)); return sync().catch(() => {}); });
            }, 80);
          }
          const cN = Number(readField('credNonce') || 0);
          if (cN !== lastCredNonce) {
            lastCredNonce = cN;
            const cRaw = String(readField('credAction') || '');
            if (cRaw) later(() => { void credController.handle(cRaw).catch(() => {}); }, 80);
          }
          const pvN = Number(readField('previewNonce') || 0);
          if (pvN !== lastPreviewNonce) {
            lastPreviewNonce = pvN;
            const pvRaw = String(readField('previewCandidate') || '');
            later(() => { void runCandidatePreview(pvRaw).catch(() => {}); }, 80);
          }
          const fsN = Number(readField('fsNonce') || 0);
          if (fsN !== lastFsNonce) {
            lastFsNonce = fsN;
            const act = String(readField('fsAction') || '');
            const prm = String(readField('fsParam') || '');
            if (act) later(() => { void fsSetup.handle(act, prm).catch(() => {}); }, 80);
          }
          const rNonce = Number(readField('resolveNonce') || 0);
          if (rNonce !== lastResolveNonce) {
            lastResolveNonce = rNonce;
            later(() => { void runLinkResolve().catch(() => {}); }, 150);
          }
          const nonce = readScanNonce();
          const scanRequested = nonce !== lastScanNonce;
          lastScanNonce = nonce;
          const pNonce = Number(readField("probeNonce") || 0);
          const probeRequested = pNonce !== lastProbeNonce;
          lastProbeNonce = pNonce;
          if (probeRequested) {
            const target = String(readField("probeSourceId") || "");
            const tKey = String(readField("probeTableKey") || "");
            scheduleSync(false);
            later(() => { void runManualProbe(target, tKey).catch(() => {}); }, 120);
            return;
          }
          if (scanRequested) { scheduleSync(false); later(() => { void runDiscovery(true).catch(() => {}); }, 300); return; }
          scheduleSync(false);
          later(() => { void checkNewSourcesBg().catch(() => {}); }, 400);        });
        if (typeof off === 'function') unsubs.push(off as () => void);
      } catch { /* 老宿主无该事件则跳过 */ }
    }
  }

  // 快照读取专用 HTTP 通道（官方 webServer.register，auth 默认 required 沿用宿主登录鉴权）：
  // 前端同源 fetch 直接读取当前实例 <dataDir>/index.json，绕开 workspaceFiles 在 DSH 0.4 的绝对路径与 roots 目录边界限制。
  // 用 ctx.inject(["webServer"], ...) 软依赖：无 webServer 的环境自动跳过；wctx.effect 自动处理热重载/卸载注销。
  try {
    if (typeof ctx.inject === "function") {
      ctx.inject(["webServer"], (wctx: any) => {
        try {
          const makeSnapHandler = (fileName: string) => async (_req: any, res: any) => {
              try {
                const fp = path.join(store.dataDir, fileName);
                const st = await stat(fp).catch(() => null);
                if (!st) { res.writeHead(404, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); res.end("{}"); return; }
                const etag = '"' + st.size.toString(16) + '-' + Math.floor(Number(st.mtimeMs)).toString(16) + '"';
                const inm = String((_req && _req.headers && _req.headers["if-none-match"]) || "");
                if (inm && inm.split(",").map((x: string) => x.trim()).includes(etag)) { res.writeHead(304, { ETag: etag, "Cache-Control": "no-cache" }); res.end(); return; }
                const body = await readFile(fp, "utf8");
                res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache", ETag: etag, "Content-Length": Buffer.byteLength(body) });
                res.end(body);
              } catch { try { res.writeHead(500, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); res.end("{}"); } catch { } }
          };
          const route = { kind: "exact", path: "/plugins/data-voice/index.json", handler: makeSnapHandler("index.json") };
          const previewRoute = { kind: "exact", path: "/plugins/data-voice/skill-merge-preview.json", handler: makeSnapHandler("skill-merge-preview.json") };
          wctx.effect(() => wctx.webServer.register(route), 'data-voice: snapshot index.json route');
          wctx.effect(() => wctx.webServer.register(previewRoute), 'data-voice: skill merge preview route');
        } catch { /* webServer 不可用时静默降级 */ }
      });
    }
  } catch { }
  // 启动预热一次凭据与 BQ 可用态（纯内存/JWT，不 spawn lark-cli），让新连接的面板首屏即拿到最新 credentials.bq
  try { refreshSkillStatusCache(); } catch {}
  later(() => { void credController.buildAndPublish().catch(() => {}); }, 3000);

  return async () => {
    // disposer：注销工具（宿主 register 返回的 disposer 逐个转发）；
    // store 的写链是进程级 globalThis 链，随进程退场，无需显式清理。
    disposed = true;
    clearTimeout(cleanupInstrTimer);
    clearTimeout(seedBuiltinTimer);
    clearTimeout(skillBootSyncTimer);
    clearTimeout(bootProbeTimer);
    credController.dispose();
    for (const off of skillDisposers) { try { off(); } catch { /* ignore */ } }
    toolDisposer();
    if (syncTimer) clearTimeout(syncTimer);
    for (const off of unsubs) { try { off(); } catch { /* ignore */ } }
    for (const t of pendingTimers) { try { clearTimeout(t); } catch { } }
    pendingTimers.clear();
    try { delete ctx.dataVoice; } catch { /* 只读 ctx：保留（无害） */ }
  };
}

