// The temporal graph: sync, the whole-workspace read and one note's edges.
import { errText } from "../errors.js";
import { classifyActor } from "../../lib/note-utils.js";
import type { StatementSpec } from "../../storage/adapter.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

export function registerGraphRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, authenticate } = ctx;

    // 9. Temporal Knowledge Graph
    app.post(`${prefix}/graph/sync`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const body = (await c.req.json().catch(() => null)) as {
        edges?: Array<{ src: string; rel: string; dst: string; cardinality?: "single" | "multi"; memo_id?: string; valid_from?: string; valid_until?: string }>;
      } | null;
      if (!body || !Array.isArray(body.edges)) return c.text(errText("invalid_graph_payload", 400).body, 400);
      // Validate the whole batch up front: a half-applied batch on a DB CHECK constraint
      // (cardinality) used to surface as a 500 after earlier edges were already inserted.
      const isId = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
      const validEdges = body.edges.every(
        (e) =>
          Boolean(e) &&
          isId(e.src) &&
          isId(e.rel) &&
          isId(e.dst) &&
          (e.cardinality === undefined || e.cardinality === "single" || e.cardinality === "multi"),
      );
      if (!validEdges) return c.text(errText("invalid_graph_payload", 400).body, 400);

      const now = new Date().toISOString();
      // One transaction for the whole batch: a `single` edge closes its predecessor and opens
      // its successor together, so a failure half way cannot leave a subject with no live edge.
      const statements: StatementSpec[] = [];
      for (const e of body.edges) {
        const card = e.cardinality ?? "single";
        const newId = crypto.randomUUID();
        if (card === "single") {
          statements.push({
            sql: "UPDATE edges SET valid_until = ?, superseded_by = ? WHERE src_id = ? AND rel = ? AND valid_until IS NULL AND superseded_by IS NULL",
            params: [now, newId, e.src, e.rel],
          });
        }
        statements.push({
          sql: `INSERT INTO edges (id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          params: [newId, e.src, e.rel, e.dst, card, e.valid_from ?? now, e.valid_until ?? null, e.memo_id ?? null, now],
        });
      }
      await deps.storage.batch(statements);
      return c.json({ ok: true, inserted: body.edges.length });
    });

    // 9b. Whole-workspace graph (Roadmap B2: the web graph view needs the edges between notes,
    // not one note's neighbourhood at a time). One bounded read; the client renders what fits.
    app.get(`${prefix}/graph`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 400) || 400, 1), 1000);
      const edgeLimit = Math.min(Math.max(Number(c.req.query("edge_limit") ?? 3000) || 3000, 1), 10_000);
      const asOf = (c.req.query("as_of") ?? "").trim();
      // `history=1` shows edges that have already ended (`valid_until` in the past) so the graph
      // view can draw the temporal layer instead of only "true right now".
      const includeHistory = c.req.query("history") === "1";
      const nodes = await deps.storage.query<Record<string, unknown>>(
        `SELECT id, title, status, folder, pinned, version, last_actor, tags_json, updated_at
           FROM memos WHERE status IN ('normal', 'archived')
          ORDER BY updated_at DESC, id ASC LIMIT ?`,
        [limit + 1],
      );
      const truncated = nodes.length > limit;
      if (truncated) nodes.length = limit;
      // An edge whose endpoint is trashed or archived would draw a line to a node that is not
      // on screen. The subqueries drop those here instead of leaving the client to hide them.
      const liveEnds = `NOT EXISTS (SELECT 1 FROM memos ms WHERE ms.id = edges.src_id AND ms.status != 'normal')
                AND NOT EXISTS (SELECT 1 FROM memos md WHERE md.id = edges.dst_id AND md.status != 'normal')`;
      const edges = includeHistory
        ? await deps.storage.query<Record<string, unknown>>(
            `SELECT id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at
               FROM edges WHERE ${liveEnds} ORDER BY created_at DESC LIMIT ?`,
            [edgeLimit],
          )
        : asOf
        ? await deps.storage.query<Record<string, unknown>>(
            `SELECT id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at
               FROM edges
              WHERE (valid_from IS NULL OR valid_from <= ?) AND (valid_until IS NULL OR valid_until > ?)
                AND ${liveEnds}
              ORDER BY created_at DESC LIMIT ?`,
            [asOf, asOf, edgeLimit],
          )
        : await deps.storage.query<Record<string, unknown>>(
            `SELECT id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at
               FROM edges WHERE valid_until IS NULL AND superseded_by IS NULL AND ${liveEnds}
              ORDER BY created_at DESC LIMIT ?`,
            [edgeLimit],
          );
      const humans = await actorSet();
      return c.json({
        ok: true,
        as_of: asOf || null,
        history: includeHistory,
        // `tags` (arrays) rather than `tags_json` (strings): the graph view groups by first tag,
        // and a parsed list keeps the payload smaller than repeating escaped JSON per node.
        nodes: nodes.map(({ tags_json: tagsJson, ...row }) => {
          let tags: string[] = [];
          try {
            const parsed = JSON.parse(String(tagsJson ?? "[]"));
            if (Array.isArray(parsed)) tags = parsed.filter((tag): tag is string => typeof tag === "string");
          } catch {
            tags = [];
          }
          return { ...row, tags, actor_kind: classifyActor(row.last_actor, humans) };
        }),
        edges,
        truncated,
        node_limit: limit,
        edge_limit: edgeLimit,
      });
    });

    // 9c. Change notifications over SSE (Roadmap B3).
    //
    // A client that stays connected to this isolate hears every write handled here (and the last
    // 200 events replay from `Last-Event-ID`). Cloudflare may serve a long-lived stream from one
    // isolate while a write lands in another, so cross-isolate delivery is the webhook's job —
}

export function registerGraphNodeRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate } = ctx;

    app.get(`${prefix}/graph/:id`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const id = c.req.param("id");
      const asOf = c.req.query("as_of");
      // Both ends matter: a link from a trashed or archived note (or to one) is not a live edge.
      const liveEnds = `AND (ms.id IS NULL OR ms.status = 'normal') AND (md.id IS NULL OR md.status = 'normal')`;
      const edges = asOf
        ? await deps.storage.query(
            `SELECT e.* FROM edges e
               LEFT JOIN memos ms ON ms.id = e.src_id
               LEFT JOIN memos md ON md.id = e.dst_id
             WHERE (e.src_id = ? OR e.dst_id = ?) AND (e.valid_from IS NULL OR e.valid_from <= ?) AND (e.valid_until IS NULL OR e.valid_until > ?)
               ${liveEnds}`,
            [id, id, asOf, asOf],
          )
        : await deps.storage.query(
            `SELECT e.* FROM edges e
               LEFT JOIN memos ms ON ms.id = e.src_id
               LEFT JOIN memos md ON md.id = e.dst_id
             WHERE (e.src_id = ? OR e.dst_id = ?) AND e.valid_until IS NULL AND e.superseded_by IS NULL
               ${liveEnds}`,
            [id, id],
          );
      // Remy's test report: an unknown id used to answer `200 {edges: []}`. Custom entity ids
      // created via POST /graph/sync keep their 200 as long as they carry edges; an id with no
      // edges and no live memo behind it (a stray UUID, a trashed note) is a page miss.
      if (edges.length === 0) {
        const memo = await deps.storage.first<{ id: string }>(
          "SELECT id FROM memos WHERE id = ? AND status != 'trashed'",
          [id],
        );
        if (!memo) return c.text(errText("page_not_found", 404).body, 404);
      }
      return c.json({ ok: true, id, edges });
    });

}
