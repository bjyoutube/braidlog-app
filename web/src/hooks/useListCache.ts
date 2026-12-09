/**
 * Persistent stale-while-revalidate snapshot cache for list surfaces (notes, folder tree, tag
 * counts, activity feed). Reading from `localStorage` lets the workspace paint the last snapshot
 * in 0 ms on reload while the network revalidates in the background with `If-None-Match`.
 *
 * Rules this module enforces:
 * - every entry lives under `sn2.lc.v1.<fnv1a-of-token-in-base36>.<key>` so the raw token is never
 *   stored and a different credential never sees the previous reader's snapshot;
 * - entries older than 7 days or with unexpected JSON shapes are discarded on read;
 * - writes over 512 KiB are skipped, and every storage failure (quota, Safari private mode) is
 *   swallowed so caching can never break the UI.
 */

import { useMemo } from "react";

const KEY_ROOT = "sn2.lc.";
const KEY_PREFIX = `${KEY_ROOT}v1.`;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SERIALIZED_LENGTH = 512 * 1024;

export interface ListSnapshot<T> {
  body: T;
  etag: string | null;
  at: number;
}

export interface ListCache {
  peek<T>(key: string): ListSnapshot<T> | null;
  put<T>(key: string, body: T, etag: string | null): void;
  forget(key: string): void;
  clear(): void;
}

/** 32-bit FNV-1a hash in base36 so credentials stay out of storage keys. */
function fnv1aBase36(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; code?: unknown };
  return (
    e.name === "QuotaExceededError" ||
    e.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    e.code === 22 ||
    e.code === 1014
  );
}

/**
 * Fold query parameters into a stable, order-independent cache key (`k1=v1|k2=v2`).
 * Keys are sorted and `null`/`undefined` entries are omitted so `""` (root folder) remains
 * distinct from an absent parameter. Callers may still pass keys in a fixed order for clarity.
 */
export function listCacheKey(parts: Record<string, string | number | null | undefined>): string {
  const keys = Object.keys(parts).sort();
  const segments: string[] = [];
  for (const key of keys) {
    const value = parts[key];
    if (value === null || value === undefined) continue;
    segments.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return segments.join("|");
}

function createNamespacedCache(namespace: string): ListCache {
  const storageKey = (key: string) => `${KEY_PREFIX}${namespace}.${key}`;

  const peek = <T>(key: string): ListSnapshot<T> | null => {
    const storage = getStorage();
    if (!storage) return null;
    const fullKey = storageKey(key);
    let raw: string | null = null;
    try {
      raw = storage.getItem(fullKey);
    } catch {
      return null;
    }
    if (raw === null) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      try {
        storage.removeItem(fullKey);
      } catch {
        // ignore cleanup failure
      }
      return null;
    }

    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (!Object.hasOwn(record, "body")) return null;
    if (typeof record.at !== "number" || !Number.isFinite(record.at)) return null;
    if (record.etag !== undefined && record.etag !== null && typeof record.etag !== "string") {
      return null;
    }

    if (Date.now() - record.at > MAX_AGE_MS) {
      try {
        storage.removeItem(fullKey);
      } catch {
        // ignore cleanup failure
      }
      return null;
    }

    return {
      body: record.body as T,
      etag: typeof record.etag === "string" ? record.etag : null,
      at: record.at,
    };
  };

  const put = <T>(key: string, body: T, etag: string | null): void => {
    const storage = getStorage();
    if (!storage) return;
    const fullKey = storageKey(key);
    const snapshot: ListSnapshot<T> = { body, etag, at: Date.now() };
    let serialized: string;
    try {
      serialized = JSON.stringify(snapshot);
    } catch {
      return;
    }
    if (typeof serialized !== "string" || serialized.length > MAX_SERIALIZED_LENGTH) {
      return;
    }
    try {
      storage.setItem(fullKey, serialized);
    } catch (err) {
      if (isQuotaError(err)) {
        try {
          storage.removeItem(fullKey);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  };

  const forget = (key: string): void => {
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.removeItem(storageKey(key));
    } catch {
      // ignore storage errors
    }
  };

  const clear = (): void => {
    const storage = getStorage();
    if (!storage) return;
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith(KEY_ROOT)) toRemove.push(k);
      }
      for (const k of toRemove) storage.removeItem(k);
    } catch {
      // ignore storage errors
    }
  };

  return { peek, put, forget, clear };
}

/**
 * Remember the credential-scoped cache namespace for the current token without side effects on
 * mount (safe under React StrictMode double-mounting).
 */
export function useListCache(token: string): {
  peek<T>(key: string): ListSnapshot<T> | null;
  put<T>(key: string, body: T, etag: string | null): void;
  forget(key: string): void;
  clear(): void;
} {
  const namespace = useMemo(() => fnv1aBase36(token), [token]);
  return useMemo(() => createNamespacedCache(namespace), [namespace]);
}
