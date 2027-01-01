import { ICON_LIBRARY } from "./icons.js";

export const RECENT_ICON_STORAGE_KEY = "@oh-summy/ui-essentials:recent-icons";

// 首次使用（无历史记录）时的「最近/常用」兜底集合，保证最近栏不空
export const DEFAULT_RECENT_ICON_IDS = [
  "activity", "trending-up", "bar-chart", "pie-chart", "users", "shopping-bag", "wallet",
  "repeat", "rotate-ccw", "shield-check", "zap", "rocket", "sparkles", "star", "target", "search",
];

const VALID_ICON_SET = new Set(ICON_LIBRARY.map((x) => x.id));

function resolveStorage(storage) {
  if (storage) return storage;
  try { return (typeof globalThis !== "undefined" && globalThis.localStorage) ? globalThis.localStorage : null; } catch { return null; }
}

export function loadRecentIconIds(storageKey = RECENT_ICON_STORAGE_KEY, storage) {
  const key = String(storageKey || RECENT_ICON_STORAGE_KEY);
  const st = resolveStorage(storage);
  if (st) {
    try {
      const raw = st.getItem(key);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          const clean = [];
          for (const id of arr) {
            if (typeof id === "string" && VALID_ICON_SET.has(id) && !clean.includes(id)) clean.push(id);
          }
          if (clean.length) return clean;
        }
      }
    } catch {}
  }
  return DEFAULT_RECENT_ICON_IDS.slice();
}

export function recordRecentIconId(iconId, storageKey = RECENT_ICON_STORAGE_KEY, storage, maxItems = 24) {
  const id = String(iconId || "").trim();
  const prev = loadRecentIconIds(storageKey, storage).filter((x) => x !== id);
  const next = (VALID_ICON_SET.has(id) ? [id, ...prev] : prev).slice(0, Math.max(1, Number(maxItems) || 24));
  const st = resolveStorage(storage);
  if (st) { try { st.setItem(String(storageKey || RECENT_ICON_STORAGE_KEY), JSON.stringify(next)); } catch {} }
  return next;
}

export function getRecentIconEntries(storageKey = RECENT_ICON_STORAGE_KEY, limit = 16, storage) {
  const ids = loadRecentIconIds(storageKey, storage).slice(0, Math.max(1, Number(limit) || 16));
  return ids.map((id) => ICON_LIBRARY.find((x) => x.id === id)).filter(Boolean);
}

