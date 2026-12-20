type CacheEnvelope<T> = {
  savedAt: number;
  value: T;
};

const CACHE_PREFIX = "gpd-cache-v1:";

export function readLocalCache<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return fallback;
    const envelope = JSON.parse(raw) as CacheEnvelope<T>;
    return envelope.value ?? fallback;
  } catch {
    return fallback;
  }
}

export function readLocalCacheEnvelope<T>(key: string): CacheEnvelope<T> | null {
  try {
    const raw = window.localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    return JSON.parse(raw) as CacheEnvelope<T>;
  } catch {
    return null;
  }
}

export function writeLocalCache<T>(key: string, value: T): void {
  try {
    const envelope: CacheEnvelope<T> = { savedAt: Date.now(), value };
    window.localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(envelope));
  } catch {
    // Storage may be unavailable in private or restricted browser contexts.
  }
}
