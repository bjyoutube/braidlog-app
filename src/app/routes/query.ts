// Search or list notes (`GET /{prefix}/query`).
import { errText } from "../errors.js";
import { escapeLike, parseCursor } from "../http/keys.js";
import { respondJsonWithEtag, shapePage } from "../http/respond.js";
import { classifyActor, normalizeFolder } from "../../lib/note-utils.js";
import { reciprocalRankFusion } from "../../lib/search.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

export function registerQueryRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, expandQueryCached, authenticate } = ctx;

    // 4. Query (FTS5 -> Vector -> AI synonym), scoped by status / folder / actor
    app.get(`${prefix}/query`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;

      const q = (c.req.query("q") ?? "").trim();
      const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 10) || 10, 1), 50);
      const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
      const format = (c.req.query("format") ?? "json").toLowerCase();
      // One cursor parameter, two shapes: a keyset cursor pages the timestamp-ordered list,
      // an `off|<n>` cursor pages search results (relevance order has no stable key).
      const cursor = parseCursor((c.req.query("cursor") ?? "").trim());
      const listKeyset = cursor?.kind === "keyset" ? cursor : null;
      const pageOffset = cursor?.kind === "offset" ? cursor.offset : offset;

      // `status` defaults to live notes; `archived` opens the archive and `all` covers both
      // (trash stays behind GET /trash so a deleted note never leaks into a public list).
      const statusRaw = (c.req.query("status") ?? "normal").trim().toLowerCase();
      if (statusRaw !== "normal" && statusRaw !== "archived" && statusRaw !== "all") {
        return c.text(errText("invalid_status", 400).body, 400);
      }
      const filters: string[] = [];
      const filterParams: Array<string | number | null> = [];
      if (statusRaw === "all") filters.push("m.status IN ('normal', 'archived')");
      else {
        filters.push("m.status = ?");
        filterParams.push(statusRaw);
      }

      const folderQuery = c.req.query("folder");
      if (folderQuery !== undefined) {
        const folder = normalizeFolder(folderQuery);
        if (folder === null) return c.text(errText("invalid_folder", 400).body, 400);
        if (folder === "") filters.push("m.folder = ''");
        else {
          // Exact folder or any descendant: `work` also lists `work/auction`.
          filters.push("(m.folder = ? OR m.folder LIKE ? ESCAPE '\\')");
          filterParams.push(folder, `${escapeLike(folder)}/%`);
        }
      }

      const actorQuery = (c.req.query("actor") ?? "").trim();
      if (actorQuery) {
        if (actorQuery.length > 64) return c.text(errText("invalid_actor", 400).body, 400);
        filters.push("m.last_actor = ?");
        filterParams.push(actorQuery);
      }
      // #12: tag filtering used to be a client-side pass over the loaded page, so it silently
      // missed every note that was not on that page. The filter runs here instead; tags are stored
      // JSON-quoted, so `%"tag"%` matches the whole tag and not a prefix of a longer one.
      const pinnedQuery = (c.req.query("pinned") ?? "").trim().toLowerCase();
      if (pinnedQuery === "1" || pinnedQuery === "true") filters.push("m.pinned = 1");
      const tagQuery = (c.req.query("tag") ?? "").trim();
      if (tagQuery) {
        if (tagQuery.length > 100) return c.text(errText("invalid_tag", 400).body, 400);
        filters.push("m.tags_json LIKE ? ESCAPE '\\'");
        filterParams.push(`%${escapeLike(JSON.stringify(tagQuery))}%`);
      }
      const scopeWhere = filters.join(" AND ");

      const cleanCell = (v: unknown) => String(v ?? "").replace(/[\r\n|]+/g, " ").trim();
      // C3: every listed note carries whose voice it is (`human` or `agent`) so the web UI can
      // show a `🤖 muse` / `👤 owner` badge without re-implementing the naming rule.
      const humanActorsForRequest = await actorSet();
      const withActorKind = (row: Record<string, unknown>): Record<string, unknown> => ({
        ...row,
        actor_kind: classifyActor(row.last_actor, humanActorsForRequest),
      });
      const toToon = (mode: string, total: number, echoOffset: number, rows: Array<Record<string, unknown>>) => {
        const header = `OK|mode=${mode}|total=${total}|limit=${limit}|offset=${echoOffset}`;
        return [header, ...rows.map((it) => `${cleanCell(it.id)}|${cleanCell(it.title)}|${cleanCell(it.summary_l0)}`)].join("\n");
      };

      if (!q) {
        // P1-5 keyset cursor; pinned notes come first, then newest-updated.
        const echoOffset = listKeyset ? 0 : pageOffset;
        const listSql = listKeyset
          ? `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
               FROM memos m
              WHERE ${scopeWhere}
                AND (m.pinned < ? OR (m.pinned = ? AND (m.updated_at < ? OR (m.updated_at = ? AND m.id < ?))))
              ORDER BY m.pinned DESC, m.updated_at DESC, m.id DESC LIMIT ?`
          : `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
               FROM memos m
              WHERE ${scopeWhere}
              ORDER BY m.pinned DESC, m.updated_at DESC, m.id DESC LIMIT ? OFFSET ?`;
        const listParams = listKeyset
          ? [...filterParams, listKeyset.pinned, listKeyset.pinned, listKeyset.updatedAt, listKeyset.updatedAt, listKeyset.id, limit + 1]
          : [...filterParams, limit + 1, echoOffset];
        const [cntRows, fetched] = (await deps.storage.batch([
          { sql: `SELECT COUNT(*) AS cnt FROM memos m WHERE ${scopeWhere}`, params: filterParams },
          { sql: listSql, params: listParams },
        ])) as [Array<{ cnt: number }>, Array<Record<string, unknown>>];
        const total = cntRows[0]?.cnt ?? 0;
        const hasMore = fetched.length > limit;
        const items = (hasMore ? fetched.slice(0, limit) : fetched).map(withActorKind);
        const last = items[items.length - 1];
        const next_cursor = hasMore && last ? `${Number(last.pinned ?? 0)}|${String(last.updated_at)}|${String(last.id)}` : null;
        const shaped = shapePage(c, items);
        if (format === "toon") {
          return c.body(toToon("list", total, echoOffset, shaped.items), 200, { "Content-Type": "text/plain; charset=utf-8" });
        }
        return respondJsonWithEtag(c, {
          ok: true,
          mode: "list",
          total,
          limit,
          offset: echoOffset,
          has_more: hasMore,
          next_cursor,
          items: shaped.items,
          estimated_tokens: shaped.estimated_tokens,
          ...(shaped.truncated ? { truncated: true } : {}),
        });
      }

      const tokens = q
        .split(/\s+/)
        .map((t) => t.replace(/["'*()]/g, "").trim())
        .filter(Boolean);

      // Vectorize and FTS5 now run together instead of one after the other. An exact id or a
      // `tag:` filter is a pure index lookup, so it does not pay for an embedding at all.
      const simpleQuery = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i.test(q.trim()) || /^(id|tag):/i.test(q.trim());
      const wantsVector = Boolean(deps.vector) && tokens.length > 0 && pageOffset === 0 && !simpleQuery;
      const vectorPromise: Promise<Array<{ id: string; score: number }>> = wantsVector
        ? deps.vector!.search(q, Math.min(50, limit + 20)).catch(() => [])
        : Promise.resolve([]);

      // Step 1: FTS5 unicode61 / LIKE safe instr()
      let items: Array<Record<string, unknown>> = [];
      let total = 0;
      let mode = "keyword";

      /**
       * Fuse the keyword ranking with the semantic one (reciprocal rank fusion, k=60).
       *
       * Called with whichever keyword list found something — FTS5 on D1, or the `instr()` scan on
       * a SQLite build without FTS5 — so the same hybrid behaviour exists on both. The scoped
       * SELECT re-checks permission and status, because a vector index can still remember a note
       * that was trashed after it was embedded.
       */
      const fuseWithVector = async (baseIds: string[]): Promise<boolean> => {
        if (baseIds.length === 0) return false;
        const vectorHits = await vectorPromise;
        if (vectorHits.length === 0) return false;
        const vectorIds = [...vectorHits].sort((a, b) => b.score - a.score).map((hit) => hit.id);
        const fused = reciprocalRankFusion([baseIds, vectorIds]);
        const pageIds = fused.slice(pageOffset, pageOffset + limit);
        if (pageIds.length === 0) return false;
        const placeholders = pageIds.map(() => "?").join(",");
        const rows = await deps.storage.query<Record<string, unknown>>(
          `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
             FROM memos m WHERE ${scopeWhere} AND m.id IN (${placeholders})`,
          [...filterParams, ...pageIds],
        );
        const byId = new Map(rows.map((row) => [String(row.id), row]));
        const ordered = pageIds
          .map((id) => byId.get(id))
          .filter((row): row is Record<string, unknown> => Boolean(row));
        if (ordered.length === 0) return false;
        items = ordered;
        total = Math.max(total, fused.length);
        mode = "hybrid";
        return true;
      };

      if (tokens.length > 0) {
        const ftsExpr = tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(" AND ");
        try {
          // The page query is LIMIT/OFFSET-bounded, so its row count is a page size —
          // never the total. Count the whole match set in the same batch.
          // Statement 2 is the ranking the vector fusion fuses with (LIMIT 60); statement 3 is this
          // page. Read the other way round, every search on D1 answered with 60 bare `{ id }` rows
          // and ignored limit/offset — the search list lost its titles (contract test 44).
          const [countRows, rankRows, pageRows] = (await deps.storage.batch([
            {
              sql: `SELECT COUNT(*) AS cnt
                    FROM memos_fts f
                    JOIN memos m ON m.id = f.memo_id
                    WHERE memos_fts MATCH ? AND ${scopeWhere}`,
              params: [ftsExpr, ...filterParams],
            },
            {
              sql: `SELECT m.id
                    FROM memos_fts f
                    JOIN memos m ON m.id = f.memo_id
                    WHERE memos_fts MATCH ? AND ${scopeWhere}
                    ORDER BY bm25(memos_fts) LIMIT 60`,
              params: [ftsExpr, ...filterParams, ],
            },
            {
              sql: `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
                    FROM memos_fts f
                    JOIN memos m ON m.id = f.memo_id
                    WHERE memos_fts MATCH ? AND ${scopeWhere}
                    ORDER BY m.pinned DESC,
                             (CASE WHEN lower(m.title) = lower(?) THEN 1 ELSE 0 END) DESC,
                             bm25(memos_fts)
                    LIMIT ? OFFSET ?`,
              params: [ftsExpr, ...filterParams, q.trim(), limit, pageOffset],
            },
          ])) as [Array<{ cnt: number }>, Array<{ id: string }>, Array<Record<string, unknown>>];
          const ftsTotal = countRows[0]?.cnt ?? 0;
          // Keep mode=fts even when this page is past the last hit (offset > total):
          // a non-zero total must not fall through to the LIKE/vector fallbacks.
          if (ftsTotal > 0) {
            items = pageRows;
            total = ftsTotal;
            mode = "fts";
            await fuseWithVector(rankRows.map((row) => String(row.id)));
          }
        } catch {
          // FTS5 table/module absent: fall back to instr()
        }
      }

      // LIKE fallback stays unfiltered only while nothing matched at all.
      if (total === 0 && tokens.length > 0) {
        const where = tokens.map(() => "(instr(lower(m.content), lower(?)) > 0 OR instr(lower(m.title), lower(?)) > 0)").join(" AND ");
        const params = tokens.flatMap((t) => [t, t]);
        const [cntRows, listRows] = (await deps.storage.batch([
          { sql: `SELECT COUNT(*) AS cnt FROM memos m WHERE ${scopeWhere} AND ${where}`, params: [...filterParams, ...params] },
          {
            sql: `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
                  FROM memos m WHERE ${scopeWhere} AND ${where}
                  ORDER BY m.pinned DESC,
                           (CASE WHEN lower(m.title) = lower(?) THEN 1 ELSE 0 END) DESC,
                           m.updated_at DESC
                  LIMIT ? OFFSET ?`,
            params: [...filterParams, ...params, q.trim(), limit, pageOffset],
          },
        ])) as [Array<{ cnt: number }>, Array<Record<string, unknown>>];
        items = listRows;
        total = cntRows[0]?.cnt ?? 0;
        // No FTS5 on this host: the same fusion still applies to the scan's ranking.
        if (total > 0) await fuseWithVector(listRows.map((row) => String(row.id)));
      }

      // Step 2: VectorAdapter fallback, paged in vector-score order (only when keyword search found nothing).
      if (total === 0 && deps.vector) {
        const topK = Math.min(limit + pageOffset, 50);
        const matches = await deps.vector.search(q, topK).catch(() => []);
        const seen = new Set<string>();
        const ranked = [...matches]
          .sort((a, b) => b.score - a.score)
          .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
        if (ranked.length > 0) {
          const ids = ranked.map((m) => m.id);
          const ph = ids.map(() => "?").join(",");
          const rows = await deps.storage.query<Record<string, unknown>>(
            `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
               FROM memos m WHERE ${scopeWhere} AND m.id IN (${ph})`,
            [...filterParams, ...ids],
          );
          // `IN (...)` rows come back in table order: re-apply score order, then page.
          const byId = new Map(rows.map((row) => [String(row.id), row]));
          const ordered = ids
            .map((id) => byId.get(id))
            .filter((row): row is Record<string, unknown> => Boolean(row));
          total = ordered.length;
          if (total > 0) {
            items = ordered.slice(pageOffset, pageOffset + limit);
            mode = "semantic";
          }
        }
      }

      // Step 3: AI synonym expansion — counted and paged, and valid at any offset when nothing else matched.
      let expansionInfo: { source: string; used_today: number; daily_cap: number } | null = null;
      if (total === 0 && deps.ai) {
        const expansion = await expandQueryCached(q);
        expansionInfo = { source: expansion.source, used_today: expansion.used_today, daily_cap: expansion.daily_cap };
        const synonyms = expansion.keywords;
        if (synonyms.length > 0) {
          const where = synonyms.map(() => "(instr(lower(m.content), lower(?)) > 0 OR instr(lower(m.title), lower(?)) > 0)").join(" OR ");
          const params = synonyms.flatMap((s) => [s, s]);
          const [countRows, rows] = (await deps.storage.batch([
            { sql: `SELECT COUNT(*) AS cnt FROM memos m WHERE ${scopeWhere} AND (${where})`, params: [...filterParams, ...params] },
            {
              sql: `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
                    FROM memos m WHERE ${scopeWhere} AND (${where})
                    ORDER BY m.pinned DESC, m.updated_at DESC LIMIT ? OFFSET ?`,
              params: [...filterParams, ...params, limit, pageOffset],
            },
          ])) as [Array<{ cnt: number }>, Array<Record<string, unknown>>];
          total = countRows[0]?.cnt ?? 0;
          if (total > 0) {
            items = rows;
            mode = "semantic";
          }
        }
      }

      items = items.map(withActorKind);
      const shaped = shapePage(c, items);
      if (format === "toon") {
        return c.body(toToon(mode, total, pageOffset, shaped.items), 200, { "Content-Type": "text/plain; charset=utf-8" });
      }
      const searchHasMore = total > pageOffset + shaped.items.length;
      const nextCursor = searchHasMore ? `off|${pageOffset + shaped.items.length}` : null;
      return respondJsonWithEtag(c, {
        ok: true,
        mode,
        total,
        limit,
        offset: pageOffset,
        has_more: searchHasMore,
        next_cursor: nextCursor,
        ...(expansionInfo ? { ai_expansion: expansionInfo } : {}),
        items: shaped.items,
        estimated_tokens: shaped.estimated_tokens,
        ...(shaped.truncated ? { truncated: true } : {}),
      });
    });

    // 4c. Incremental delta feed — everything that changed after a cursor.
    //
    // A client that syncs (an agent, a mirror, another device) should not refetch the whole
    // workspace to find three edited notes. `since` is the `updated_at` it saw last; the answer is
    // ordered oldest-first and `next_since` is the cursor for the next call. A note that was
}
