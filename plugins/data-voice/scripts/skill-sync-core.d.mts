export const MANAGED_SKILL_NAMES: readonly string[];
export const MANIFEST_FILE: string;
export const SYNC_POLICIES: readonly string[];
export function sha256Text(text: string): string;
export function writeTextAtomic(filePath: string, content: string, mode?: number): void;
export function defaultBackupDir(): string;
export function resolveSkillsDir(opts?: { skillsDir?: string; targetSkillsDir?: string; dir?: string; agentsHome?: string; env?: Record<string, string | undefined> }): string;
export function listRelativeFiles(dir: string): string[];
export function readSkillFilesMap(skillDir: string): Record<string, string>;
export function readManagedManifest(targetSkillDir: string): null | { version?: string; files: Record<string, string>; pinned?: Record<string, unknown> };
export function listBundledSkills(bundledSkillsDir: string): string[];
export interface SkillConflictItem { relPath: string; change: string; currentHash: string | null; officialHash: string | undefined | null }
export interface SkillPlanItem {
  name: string;
  exists: boolean;
  action: string;
  unmanaged: boolean;
  filesToWrite: Record<string, string>;
  filesToRemove: string[];
  conflicts: SkillConflictItem[];
  keptLocal: string[];
  baselineForWrite?: Record<string, string>;
  pinnedForWrite?: Record<string, unknown>;
  summary: { write: number; remove: number; keep: number };
  message?: string;
}
export function planSkillSync(opts: { bundledSkillsDir: string; targetSkillsDir?: string; skillsDir?: string; pluginVersion?: string; policy?: string; forceTakeover?: boolean; env?: Record<string, string | undefined> }): { pluginVersion: string; targetSkillsDir: string; policy: string; skills: SkillPlanItem[] };
export function applySkillSyncPlan(plan: ReturnType<typeof planSkillSync>, opts?: { backupDir?: string; stamp?: string }): { targetSkillsDir: string; stamp: string; results: Array<Record<string, unknown>> };
export function syncSkills(opts: { bundledSkillsDir: string; targetSkillsDir?: string; skillsDir?: string; pluginVersion?: string; policy?: string; forceTakeover?: boolean; backupDir?: string; env?: Record<string, string | undefined> }): { targetSkillsDir: string; stamp: string; results: Array<Record<string, unknown>>; note?: string };
export function inspectSkillStatus(opts: { bundledSkillsDir: string; targetSkillsDir?: string; skillsDir?: string; pluginVersion?: string; env?: Record<string, string | undefined> }): Array<{ name: string; action: string; installed: boolean; unmanaged: boolean; conflicts: Array<{ relPath: string; change: string }>; pendingWrites: number; message: string }>;
export function uninstallManagedSkills(opts?: { targetSkillsDir?: string; skillsDir?: string; backupDir?: string }): { removedSkills: string[]; keptUserFiles: string[] };
