// 会话级规则下发账本（纯内存、LRU 有界、锁自清理 + 超时保护、零外部依赖）：
// 记录当前会话里已经通过「@ 预读」或「此前查询附带的规则」下发给模型的正式规则键（src:<sourceId> / tbl:<sourceId>:<tableId>），
// 供 datavoice_query 在 PTC 模式下用官方 exec.deferContext 只补齐「尚未下发过的规则」，保证同一组规则在会话内最多出现一次。
// 去重键统一使用 store 已校验的 ID（checkId 不含 ':'，键编码无碰撞）；锁键与账本键统一 trim 归一化，绝不共享匿名会话账本。

export interface DeferUserMessage {
  id: string;
  role: "user";
  source: { kind: string; form?: string };
  content: Array<{ type: "text"; text: string }>;
}

const MAX_TRACKED_SESSIONS = 256;
const LOCK_TIMEOUT_MS = 2500;
const ledgers = new Map<string, Set<string>>();
const locks = new Map<string, Promise<unknown>>();

function normKey(sessionId: unknown): string {
  return String(sessionId == null ? "" : sessionId).trim();
}

export function ruleKeySource(sourceId: string): string { return "src:" + String(sourceId || ""); }
export function ruleKeyTable(sourceId: string, tableId: string): string { return "tbl:" + String(sourceId || "") + ":" + String(tableId || ""); }

export function getSessionRuleLedger(sessionId: unknown): Set<string> {
  const sid = normKey(sessionId);
  if (!sid) return new Set<string>();
  const existing = ledgers.get(sid);
  if (existing) {
    ledgers.delete(sid);
    ledgers.set(sid, existing);
    return existing;
  }
  const set = new Set<string>();
  ledgers.set(sid, set);
  while (ledgers.size > MAX_TRACKED_SESSIONS) {
    let victim: string | undefined;
    for (const k of ledgers.keys()) {
      if (!locks.has(k)) { victim = k; break; }
    }
    if (victim === undefined) break;
    ledgers.delete(victim);
  }
  return set;
}

export function sessionIdOfAgent(agent: unknown): string {
  const a = (agent || {}) as Record<string, unknown>;
  const sess = a.session as Record<string, unknown> | undefined;
  return normKey((sess && sess.id) || a.sessionId || "");
}

export interface RuleLockGuard { isExpired: () => boolean }

/**
 * 按会话串行执行规则查重与 deferContext。
 * 带过期令牌 guard：若临界区超时让调用方先行返回数据结果，后台尚未结束的迟到 fn 会在提交副作用前检查 guard.isExpired() 并放弃执行，
 * 绝不往已结束收集的工具上下文里 deferContext、也不污染账本（规则留给后续查询自愈补发，宁重复勿漏发）。
 */
export function runWithSessionRuleLock<T>(sessionId: unknown, fn: (guard: RuleLockGuard) => Promise<T>, opts?: { timeoutMs?: number }): Promise<T> {
  const key = normKey(sessionId) || "__anon__";
  const timeoutMs = (opts && opts.timeoutMs && opts.timeoutMs > 0) ? opts.timeoutMs : LOCK_TIMEOUT_MS;
  const prev = locks.get(key) || Promise.resolve();
  let expired = false;
  const guard: RuleLockGuard = { isExpired: () => expired };
  const next = prev.catch(() => undefined).then(() => fn(guard));
  next.catch(() => undefined);
  const raced = new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { expired = true; reject(new Error("data-voice rule lock critical-section timeout")); }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    next.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
  const tail = raced.then(() => undefined, () => undefined);
  locks.set(key, tail);
  tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return raced;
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
