// 会话级规则下发账本（纯内存、LRU 有界、零外部依赖）：
// 记录当前会话里已经通过「@ 预读」或「此前查询附带的规则」下发给模型的正式规则键（src:<sourceId> / tbl:<sourceId>:<tableId>），
// 供 datavoice_query 在 PTC 模式下用官方 exec.deferContext 只补齐「尚未下发过的规则」，保证同一组规则在会话内最多出现一次。

export interface DeferUserMessage {
  id: string;
  role: "user";
  source: { kind: string; form?: string };
  content: Array<{ type: "text"; text: string }>;
}

const MAX_TRACKED_SESSIONS = 256;
const ledgers = new Map<string, Set<string>>();
const locks = new Map<string, Promise<unknown>>();

export function ruleKeySource(sourceId: string): string { return "src:" + String(sourceId || ""); }
export function ruleKeyTable(sourceId: string, tableId: string): string { return "tbl:" + String(sourceId || "") + ":" + String(tableId || ""); }

export function getSessionRuleLedger(sessionId: string): Set<string> {
  const sid = String(sessionId || "").trim() || "__anon__";
  let set = ledgers.get(sid);
  if (!set) {
    set = new Set<string>();
    ledgers.set(sid, set);
    while (ledgers.size > MAX_TRACKED_SESSIONS) {
      const oldest = ledgers.keys().next().value;
      if (oldest === undefined) break;
      ledgers.delete(oldest);
    }
  }
  return set;
}

export function sessionIdOfAgent(agent: unknown): string {
  const a = (agent || {}) as Record<string, unknown>;
  const sess = a.session as Record<string, unknown> | undefined;
  return String((sess && sess.id) || a.sessionId || "").trim();
}

/** 按会话串行执行规则查重与 deferContext，防止并行 Promise.all 查询时重复注入同一规则 */
export function runWithSessionRuleLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const key = String(sessionId || "__anon__");
  const prev = locks.get(key) || Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const tail = next.then(() => undefined, () => undefined);
  locks.set(key, tail);
  // 锁链尾部完成后自动清理 Map 键，避免长时间运行实例按会话数无限积累 Promise（仅当尾部仍是当前最新锁时删除）
  tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return next;
}

/** 仅供单元测试观测内部 Map 规模（验证无泄漏），业务代码勿用 */
export function __ruleLedgerInternalsForTest(): { ledgers: number; locks: number } {
  return { ledgers: ledgers.size, locks: locks.size };
}

export function buildRuleDeferMessage(text: string): DeferUserMessage {
  const id = (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") ? globalThis.crypto.randomUUID() : ("dv-rule-" + Date.now() + "-" + Math.random().toString(16).slice(2));
  return {
    id,
    role: "user",
    source: { kind: "plugin:data-voice", form: "recall" },
    content: [{ type: "text", text: String(text || "") }],
  };
}
