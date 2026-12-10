// Per-app state: who counts as a person, the AI expansion cache and the lazily
// added insight columns. Everything here is created once per `createSupernoteApp()`
// call, never at module scope, so two apps in one process stay independent.
import { humanActorSet } from "../lib/note-utils.js";
import type { AppDeps } from "./types.js";

export function createAppState(deps: AppDeps) {
/**
 * People known to `human_users`, cached per storage instance for a minute.
 *
 * Kept here (not on a mutable set inside the app) so a signed-in person's agent id is read from
 * the database that owns the account: adding it at sign-in made every later agent token with the
 * same agent id read as human on a long-lived Node server.
 */
const HUMAN_ACTOR_CACHE_MS = 60_000;
const humanActorIdsByStorage = new WeakMap<object, { ids: Set<string>; at: number }>();

  // C3: whose voice a note or comment is. The generic owner words plus this deployment's own
  // `HUMAN_ACTORS`; people with a `human_users` row are read from the database, per storage.
  const baseHumanActors = humanActorSet(deps.humanActors);
  const forgetHumanActorCache = () => {
    humanActorIdsByStorage.delete(deps.storage);
  };
  async function humanActorIds(): Promise<Set<string>> {
    const now = Date.now();
    const cached = humanActorIdsByStorage.get(deps.storage);
    if (cached && now - cached.at < HUMAN_ACTOR_CACHE_MS) return cached.ids;
    try {
      const rows = await deps.storage.query<{ agent_id: string }>("SELECT agent_id FROM human_users");
      const ids = new Set(
        rows.map((row) => String(row.agent_id ?? "").trim().toLowerCase()).filter(Boolean),
      );
      humanActorIdsByStorage.set(deps.storage, { ids, at: now });
      return ids;
    } catch {
      // pre-0005 schema: only the configured names count as people.
      const ids = cached?.ids ?? new Set<string>();
      humanActorIdsByStorage.set(deps.storage, { ids, at: now });
      return ids;
    }
  }
  /** The actor set for one classification: configured people plus everyone with a human login. */
  async function actorSet(): Promise<Set<string>> {
    return new Set([...baseHumanActors, ...(await humanActorIds())]);
  }

  // --- P1-4 AI query-expansion cache (in-memory, per isolate) + per-UTC-day cost cap ---
  const expansionCacheMax = deps.aiExpansionCacheMax ?? 200;
  const expansionCacheTtlMs = deps.aiExpansionCacheTtlMs ?? 3_600_000;
  const expansionDailyCap = deps.aiExpansionDailyCap ?? 200;
  const expansionCache = new Map<string, { keywords: string[]; expiresAt: number }>();
  let expansionDay = new Date().toISOString().slice(0, 10);
  let expansionCountToday = 0;

  async function expandQueryCached(
    rawQuery: string,
  ): Promise<{ keywords: string[]; source: "cache" | "ai" | "capped"; used_today: number; daily_cap: number }> {
    const key = rawQuery.toLowerCase().replace(/\s+/g, " ").trim();
    const now = Date.now();
    const cached = expansionCache.get(key);
    if (cached) {
      if (cached.expiresAt > now) {
        return { keywords: cached.keywords, source: "cache", used_today: expansionCountToday, daily_cap: expansionDailyCap };
      }
      expansionCache.delete(key);
    }
    const today = new Date().toISOString().slice(0, 10);
    if (today !== expansionDay) {
      expansionDay = today;
      expansionCountToday = 0;
    }
    if (expansionCountToday >= expansionDailyCap) {
      // Miss floods must not run up AI costs: serve the plain keyword result instead.
      return { keywords: [], source: "capped", used_today: expansionCountToday, daily_cap: expansionDailyCap };
    }
    expansionCountToday++;
    const keywords = deps.ai ? await deps.ai.expandQuery(rawQuery).catch(() => []) : [];
    if (expansionCache.size >= expansionCacheMax) {
      for (const [k, v] of expansionCache) {
        if (v.expiresAt <= now) expansionCache.delete(k);
      }
      while (expansionCache.size >= expansionCacheMax) {
        const oldest = expansionCache.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        expansionCache.delete(oldest);
      }
    }
    expansionCache.set(key, { keywords, expiresAt: now + expansionCacheTtlMs });
    return { keywords, source: "ai", used_today: expansionCountToday, daily_cap: expansionDailyCap };
  }

  let insightColumnsReady = false;
  async function ensureInsightColumns(): Promise<void> {
    if (insightColumnsReady) return;
    for (const ddl of [
      "ALTER TABLE memos ADD COLUMN insight_md TEXT",
      "ALTER TABLE memos ADD COLUMN insight_version INTEGER",
      "ALTER TABLE memos ADD COLUMN insight_updated_at TEXT",
    ]) {
      try {
        await deps.storage.execute(ddl);
      } catch {
        // already present
      }
    }
    insightColumnsReady = true;
  }

  return {
    baseHumanActors,
    forgetHumanActorCache,
    humanActorIds,
    actorSet,
    expandQueryCached,
    ensureInsightColumns,
  };
}
