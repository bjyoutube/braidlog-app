/**
 * The session's note cache: note bodies and their discussion, kept in memory so a tap paints in
 * the same frame instead of after a round trip to a D1 database in the US.
 *
 * Rules this module enforces, unchanged from when it lived inside `App`:
 * - one shared request per note (an in-flight read is reused, never doubled);
 * - a cached body is re-verified with `If-None-Match` and costs a 304 when nobody touched it;
 * - at most two warm requests in flight, so prefetching never starves the open it serves;
 * - a different credential is a different reader: every cache is dropped when the token changes.
 *
 * Two more rules were added after the 2026-12 audit:
 * - a reply that belongs to an older credential generation is thrown away instead of being
 *   written into the new session's cache (signing out mid-fetch used to leak the old reader's
 *   notes into the next one);
 * - the caches are LRU-bounded, so a long session on a phone cannot grow them without limit.
 */

import { useEffect, useRef } from "react";
import type { CommentRow, CommentsFetch, DetailFetch, MemoDetail, MemoSummary } from "../types";

export interface NoteCache {
  readDetail: (id: string) => Promise<DetailFetch>;
  readComments: (id: string) => Promise<CommentsFetch>;
  /** Warm one note (and its comments) without touching the screen — the tap opens at 0ms. */
  prefetchDetail: (id: string) => void;
  prefetchComments: (id: string) => void;
  rememberComments: (id: string, rows: CommentRow[]) => void;
  /** Prefetch the notes at the top of a freshly loaded list, staggered. */
  warmTopNotes: (list: MemoSummary[]) => void;
  detailOf: (id: string) => MemoDetail | undefined;
  setDetail: (id: string, next: MemoDetail) => void;
  /** Patch a cached body in place — a no-op when that note was never cached. */
  patchDetail: (id: string, patch: (prev: MemoDetail) => MemoDetail) => void;
  commentsOf: (id: string) => CommentRow[] | undefined;
  /** Age in ms of the cached discussion, for the "still fresh enough" test. */
  commentsAge: (id: string) => number;
  forgetDetail: (id: string) => void;
  forgetComments: (id: string) => void;
  /** A note this session deleted: warm requests for it are pointless and log a 404. */
  markDeleted: (id: string) => void;
  /** A note that came back (restored from the trash) is prefetchable again. */
  clearDeleted: (id: string) => void;
  /** Drop everything (a command hook, and what a credential change does on its own). */
  clear: () => void;
}

/** Bodies and discussions kept per session: enough for the list a thumb walks, bounded. */
export const NOTE_CACHE_LIMIT = 50;

/** How long a note deleted in this session stays out of the prefetcher. */
const DELETED_TTL_MS = 5 * 60 * 1000;

/**
 * Read bodies are also kept on the device, so a note read once opens offline.
 *
 * One namespace per credential (`sn2.body.v1.<hash>.<id>`), seven days, and a hard byte budget:
 * a phone's localStorage is ~5 MB for everything, and a signed-out reader's notes must not sit
 * there for the next person. The token itself is never part of the key.
 */
const BODY_PREFIX = "sn2.body.v1.";
const BODY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const BODY_MAX_BYTES = 1_200_000;
const BODY_MAX_CHARS = 200_000;

function tokenHash(token: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

function bodyPrefix(token: string): string {
  return token ? `${BODY_PREFIX}${tokenHash(token)}.` : "";
}

function loadPersistedBodies(token: string): Map<string, MemoDetail> {
  const out = new Map<string, MemoDetail>();
  const prefix = bodyPrefix(token);
  if (!prefix) return out;
  try {
    const now = Date.now();
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) keys.push(key);
    }
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      // One corrupted entry must not stop the rest of the device cache from loading.
      try {
        const parsed = JSON.parse(raw) as { at?: number; detail?: MemoDetail };
        if (!parsed?.detail || typeof parsed.at !== "number" || now - parsed.at > BODY_TTL_MS) {
          localStorage.removeItem(key);
          continue;
        }
        out.set(parsed.detail.id, parsed.detail);
      } catch {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // storage disabled or quota exhausted: the memory cache still works
  }
  return out;
}

function removePersistedBody(token: string, id: string): void {
  try {
    localStorage.removeItem(`${bodyPrefix(token)}${id}`);
  } catch {
    // ignore
  }
}

function clearPersistedBodies(token: string): void {
  const prefix = bodyPrefix(token);
  if (!prefix) return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/**
 * A shared device must not keep an earlier reader's bodies: on a new session, every namespace
 * except the active one is dropped (a reload as the same reader keeps its own).
 */
function clearOtherPersistedBodies(token: string): void {
  const keep = bodyPrefix(token);
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      // Signed out (keep === ""): every reader's device copy goes.
      if (key && key.startsWith(BODY_PREFIX) && (keep === "" || !key.startsWith(keep))) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function persistBody(token: string, detail: MemoDetail): void {
  const prefix = bodyPrefix(token);
  if (!prefix || !detail?.id) return;
  // A huge note would eat the whole budget: the list cache and the memory copy remain.
  if ((detail.content_md ?? "").length > BODY_MAX_CHARS) return;
  try {
    localStorage.setItem(`${prefix}${detail.id}`, JSON.stringify({ at: Date.now(), detail }));
    // Enforce the byte budget oldest-first, so a long reading session cannot fill the phone.
    const entries: Array<{ key: string; at: number; size: number }> = [];
    let total = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(prefix)) continue;
      const raw = localStorage.getItem(key) ?? "";
      let at = 0;
      try {
        at = Number((JSON.parse(raw || "{}") as { at?: number }).at) || 0;
      } catch {
        at = 0;
      }
      entries.push({ key, at, size: key.length + raw.length });
      total += key.length + raw.length;
    }
    if (total > BODY_MAX_BYTES) {
      entries.sort((a, b) => a.at - b.at);
      for (const entry of entries) {
        if (total <= BODY_MAX_BYTES) break;
        localStorage.removeItem(entry.key);
        total -= entry.size;
      }
    }
  } catch {
    // QuotaExceeded: drop only this note's device copy rather than failing the read — never a
    // note that was already stored and is still valid.
    try {
      localStorage.removeItem(`${prefix}${detail.id}`);
    } catch {
      // ignore
    }
  }
}

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > NOTE_CACHE_LIMIT) {
    const oldest = map.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function useNoteCache(token: string): NoteCache {
  const authHeaders = () => ({
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    "Content-Type": "application/json",
  });

  // Instant opening: what we already know about each note's body, kept for the session. Opening a
  // cached note paints it in the same frame and only *verifies* it against D1 in the background.
  const detailCacheRef = useRef<Map<string, MemoDetail>>(new Map());
  const detailInflightRef = useRef<Map<string, Promise<DetailFetch>>>(new Map());
  // Discussion is cached exactly like the bodies: warmed on prefetch, painted *with* the note
  // instead of a beat later, and revalidated behind an already-drawn list (no pop-in).
  const commentsCacheRef = useRef<Map<string, CommentRow[]>>(new Map());
  const commentsAtRef = useRef<Map<string, number>>(new Map());
  const commentsInflightRef = useRef<Map<string, Promise<CommentsFetch>>>(new Map());
  const warmTimersRef = useRef<number[]>([]);
  // Notes deleted in this session, with the time of the delete. Prefetch used to fire for the card
  // under the pointer the moment the delete dialog closed — `GET /comments` then answered 404 in
  // the console for a note the reader had just thrown away on purpose.
  const deletedIdsRef = useRef<Map<string, number>>(new Map());
  const recentlyDeleted = (id: string): boolean => {
    const at = deletedIdsRef.current.get(id);
    if (at === undefined) return false;
    if (Date.now() - at > DELETED_TTL_MS) {
      deletedIdsRef.current.delete(id);
      return false;
    }
    return true;
  };
  // Bumped whenever the credential changes (or `clear()` runs). A reply that started under an
  // older generation must not be written into the cache the *new* reader will see.
  const generationRef = useRef(0);

  const clearWarmTimers = () => {
    for (const timer of warmTimersRef.current) window.clearTimeout(timer);
    warmTimersRef.current = [];
  };

  // --- Note bodies: one memory cache, one shared request per note ---------------------------------
  // The staging D1 lives in the US, so `/api/v1/pages/:id` costs a few hundred ms on a Korean
  // phone. That round trip is unavoidable — so it happens *before* the tap (prefetch) or behind an
  // already-painted pane (revalidation), never as a blank "loading" screen in front of the reader.
  const readDetail = (id: string): Promise<DetailFetch> => {
    const inflight = detailInflightRef.current.get(id);
    if (inflight) return inflight;
    const cached = detailCacheRef.current.get(id);
    const headers: Record<string, string> = { ...authHeaders() };
    // The server's ETag is `"v<version>-<updated_at>-<insight_updated_at>"`, which the cached
    // copy can rebuild exactly. A note nobody touched then costs a 304 instead of its whole body,
    // while a newly generated insight changes the tag and brings the fresh panel down.
    if (cached) headers["If-None-Match"] = `"v${cached.version}-${cached.updated_at}-${cached.insight_updated_at ?? ""}"`;
    const generation = generationRef.current;
    const stillCurrent = () => generationRef.current === generation;
    // A holder, not the variable itself: the request's `finally` compares its own promise with
    // whatever the map holds *now*, and a newer request for the same note must keep its slot.
    const holder: { promise?: Promise<DetailFetch> } = {};
    const request: Promise<DetailFetch> = (async (): Promise<DetailFetch> => {
      try {
        const res = await fetch(`/api/v1/pages/${encodeURIComponent(id)}`, { headers });
        if (!stillCurrent()) return { detail: null, status: "error" };
        if (res.status === 304) {
          // Re-reading a note keeps it warm on the device: refresh its LRU slot and its age.
          if (cached) {
            remember(detailCacheRef.current, id, cached);
            persistBody(token, cached);
          }
          return { detail: cached ?? null, status: "unchanged" };
        }
        if (res.status === 404) {
          // A deleted note must not come back from the device on the next offline open.
          detailCacheRef.current.delete(id);
          removePersistedBody(token, id);
          return { detail: null, status: "notfound" };
        }
        if (!res.ok) return { detail: null, status: "error" };
        const loaded = (await res.json()) as MemoDetail;
        if (!stillCurrent()) return { detail: null, status: "error" };
        remember(detailCacheRef.current, id, loaded);
        persistBody(token, loaded);
        return { detail: loaded, status: "ok" };
      } catch {
        if (!stillCurrent()) return { detail: null, status: "error" };
        // Offline, a note read once still opens: the body the reader already saw is the body.
        return cached ? { detail: cached, status: "ok" } : { detail: null, status: "error" };
      } finally {
        // Only this request may clear its own slot: a newer request for the same note (issued
        // after `clear()`) must keep its in-flight entry.
        if (holder.promise && detailInflightRef.current.get(id) === holder.promise) detailInflightRef.current.delete(id);
      }
    })();
    holder.promise = request;
    detailInflightRef.current.set(id, request);
    return request;
  };

  // --- Comments: one cache, one shared request per note (the body's rules apply) ----------------
  const readComments = (id: string): Promise<CommentsFetch> => {
    const inflight = commentsInflightRef.current.get(id);
    if (inflight) return inflight;
    const generation = generationRef.current;
    const holder: { promise?: Promise<CommentsFetch> } = {};
    const request: Promise<CommentsFetch> = (async (): Promise<CommentsFetch> => {
      try {
        const res = await fetch(`/api/v1/pages/${encodeURIComponent(id)}/comments`, { headers: authHeaders() });
        if (generationRef.current !== generation) return { rows: null, status: "error" };
        if (!res.ok) return { rows: null, status: "error" };
        const data = (await res.json()) as { items?: CommentRow[] };
        const rows = data.items ?? [];
        if (generationRef.current !== generation) return { rows: null, status: "error" };
        remember(commentsCacheRef.current, id, rows);
        commentsAtRef.current.set(id, Date.now());
        for (const key of commentsAtRef.current.keys()) {
          if (!commentsCacheRef.current.has(key)) commentsAtRef.current.delete(key);
        }
        return { rows, status: "ok" };
      } catch {
        return { rows: null, status: "error" };
      } finally {
        if (holder.promise && commentsInflightRef.current.get(id) === holder.promise) commentsInflightRef.current.delete(id);
      }
    })();
    holder.promise = request;
    commentsInflightRef.current.set(id, request);
    return request;
  };

  /** Warm one note's discussion too — the note and its comments then open in the same frame. */
  const prefetchComments = (id: string) => {
    if (!token) return;
    if (recentlyDeleted(id)) return;
    if (commentsCacheRef.current.has(id)) return;
    if (commentsInflightRef.current.size >= 2) return;
    void readComments(id);
  };

  /** Keep the cache honest after a write, so the next open does not fetch what we just made. */
  const rememberComments = (id: string, rows: CommentRow[]) => {
    remember(commentsCacheRef.current, id, rows);
    commentsAtRef.current.set(id, Date.now());
    // `remember` evicts the oldest body past the cap; its timestamp goes with it.
    for (const key of commentsAtRef.current.keys()) {
      if (!commentsCacheRef.current.has(key)) commentsAtRef.current.delete(key);
    }
  };

  /** Warm one note's body (and its comments) without touching the screen — the tap opens at 0ms. */
  const prefetchDetail = (id: string) => {
    if (!token) return;
    // A note this reader just deleted is not "likely next": warming it only logs a 404.
    if (recentlyDeleted(id)) return;
    prefetchComments(id);
    if (detailCacheRef.current.has(id)) return;
    // Two warm requests at a time at most: prefetching must never starve the open it serves.
    if (detailInflightRef.current.size >= 2) return;
    void readDetail(id);
  };

  /**
   * Prefetch the notes at the top of a freshly loaded list, staggered so the first paint and the
   * readable list keep the bandwidth they need.
   *
   * The old cleanup captured `warmTimersRef.current` once and cleared that array later, while
   * `warmTopNotes` kept pushing new timers into a *new* array — so every list reload left the
   * previous batch of timers running into a cached, replaced screen.
   */
  const warmTopNotes = (list: MemoSummary[]) => {
    clearWarmTimers();
    warmTimersRef.current = list.slice(0, 5).map((row, i) =>
      window.setTimeout(() => prefetchDetail(row.id), 140 + i * 160),
    );
  };

  const clear = () => {
    generationRef.current += 1;
    detailCacheRef.current.clear();
    detailInflightRef.current.clear();
    commentsCacheRef.current.clear();
    commentsAtRef.current.clear();
    commentsInflightRef.current.clear();
    deletedIdsRef.current.clear();
    clearWarmTimers();
  };

  const detailOf = (id: string) => detailCacheRef.current.get(id);
  const setDetail = (id: string, next: MemoDetail) => {
    remember(detailCacheRef.current, id, next);
    persistBody(token, next);
  };
  const patchDetail = (id: string, patch: (prev: MemoDetail) => MemoDetail) => {
    const prev = detailCacheRef.current.get(id);
    if (prev) {
      const next = patch(prev);
      remember(detailCacheRef.current, id, next);
      persistBody(token, next);
    }
  };
  const commentsOf = (id: string) => commentsCacheRef.current.get(id);
  const commentsAge = (id: string) => commentsAtRef.current.get(id) ?? 0;
  const forgetDetail = (id: string) => {
    detailCacheRef.current.delete(id);
    removePersistedBody(token, id);
  };
  const forgetComments = (id: string) => {
    commentsCacheRef.current.delete(id);
    commentsAtRef.current.delete(id);
  };
  const markDeleted = (id: string) => {
    deletedIdsRef.current.set(id, Date.now());
  };
  const clearDeleted = (id: string) => {
    deletedIdsRef.current.delete(id);
  };

  // A different credential is a different reader: nothing cached under the old one may be shown
  // to the next person who signs in on this tab.
  const previousTokenRef = useRef<string | null>(null);
  useEffect(() => {
    clear();
    // The namespace that is being left behind is the previous token's, not this one's. A
    // re-run for the same token (StrictMode) must not wipe what it is about to read.
    if (previousTokenRef.current && previousTokenRef.current !== token) {
      clearPersistedBodies(previousTokenRef.current);
    }
    previousTokenRef.current = token;
    // Any namespace that is not this session's goes too, including one left by an earlier sign-in
    // on this device (the token effect never saw it, because that was a previous page load).
    clearOtherPersistedBodies(token);
    if (token) {
      for (const [id, detail] of loadPersistedBodies(token)) {
        detailCacheRef.current.set(id, detail);
      }
    }
    // `clear` only touches refs; it is stable enough for this effect's purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Sweep the prefetch timers when the app unmounts (they only warm a cache; nothing to flush).
  useEffect(() => () => clearWarmTimers(), []);

  return {
    readDetail,
    readComments,
    prefetchDetail,
    prefetchComments,
    rememberComments,
    warmTopNotes,
    detailOf,
    setDetail,
    patchDetail,
    commentsOf,
    commentsAge,
    forgetDetail,
    forgetComments,
    markDeleted,
    clearDeleted,
    clear,
  };
}
