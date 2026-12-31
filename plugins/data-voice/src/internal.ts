// 内部模块聚合导出（仅用于 lib/internal.mjs 供单测导入，不作为插件公开 API 暴露给宿主）。
export { DataVoiceStore, cleanTags } from "./store.js";
export { DataVoiceError } from "./types.js";
export * from "./profile.js";
export { parseTextIntoProfileProposals } from "./profile-parse.js";
export { DATA_PROFILE_SKILLS, TABLE_MATCHING_SKILL, RULES_ARCHIVE_SKILL } from "./profile-skills.js";
export type { SourceConfig, SourceKind, ColumnSchema, Visibility } from "./types.js";
export { getAdapter } from "./adapters/contract.js";
export type { DataAdapter } from "./adapters/contract.js";
export { parseCsv as parsePgCsv } from "./adapters/pg.js";
export { isNativeSqlKind, resolveCanonicalTableIds, qualifyBareTablesInSql } from "./query-tool.js";
export { OPTIONAL_DEPS, configureOptionalDeps, optionalDepsDir, buildOptionalInstallArgs, loadOptionalSync, loadOptionalAsync, installOptionalDep, optionalDepMeta } from "./optional-deps.js";
export { wrapSqlWithLimit } from "./sql-util.js";
export { cleanToolOutput } from "./tools.js";
export { discoverLocalDatabases } from "./db-discovery.js";
export {
  configureCredentials, getHiddenCredDir, discoverCredentials, readShellEnv,
  parseDotenvText, extractByKeyPath, maskSecret, extractFeishuFromObj, extractGoogleFromObj,
  getGoogleAccessToken, resolveGoogleAuth, upsertGoogleCredentialByEmail, MAIN_GOOGLE_ID,
  findGcloudBin, googleScopeForPurpose, buildServiceAccountJwt, readLocalGcloudCredential, parseOAuthCallbackInput, clearTokenCaches,
} from "./credentials.js";
export { createCredentialController } from "./credential-controller.js";
export { inspectBqAccess, listBqDatasets } from "./adapters/bq.js";
export type { CredentialSnapshot } from "./credential-controller.js";
export type { FeishuSetupState } from "./feishu-setup.js";
export {
  resolveLinkInfo, parseDataLink, resolveLarkLink, normalizeLarkValue, matrixToSchema, matrixToRows,
  larkBaseAdapter, larkSheetAdapter, gwsSheetAdapter,
} from "./adapters/remote-links.js";
export { probeSource, checkPrerequisites, runSourceProbeCheck } from "./probes.js";
export type { ProbeResult } from "./probes.js";
export {
  createDataVoiceTools, registerDataVoiceTools, probeSourceTables, refreshSourceTables, refreshTableProfile,
} from "./tools.js";
export type { DataVoiceToolDef, DataVoiceToolsDeps } from "./tools.js";
export { buildCandidatePreview, buildCandidateTableSample, candidatePreviewKey, setPreview, getPreview, sanitizePreviewRows } from "./source-preview.js";
export { assertReadOnlySql, querySourceData, toLossless } from "./query-tool.js";
export { extractSqlTableCandidates, resolveInvolvedTableIds, buildQueryRulesContext, MAX_RULE_TABLES, MAX_RULES_TOTAL_CHARS } from "./rule-context.js";
export { expandDataSourceInMessages, buildDataSourceContextText, extractDataSourceRefs } from "./ref-context.js";
export { buildOfflineMissingRules } from "./rule-context.js";
export { getSessionRuleLedger, ruleKeySource, ruleKeyTable, sessionIdOfAgent, runWithSessionRuleLock, __ruleLedgerInternalsForTest } from "./session-rule-ledger.js";
export { TraceTracker, evaluateBacktrackAtTurnEnd } from "./trace-backtrack.js";
export { ensureBuiltinSamplesSeeded } from "./builtin-samples.js";
export { sanitizeParamsForSnapshot, buildIndexSnapshot, writeIndexSnapshots } from "./snapshot.js";
export { runAutoSkillSync, querySkillStatus, applySkillPolicy, previewAiSkillMerge, applyAiSkillMerge, runUninstallSkills, resolveBundledSkillsDir, resolveTargetSkillsDir, PLUGIN_SKILL_VERSION } from "./skill-sync.js";
