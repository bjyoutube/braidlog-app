// The read-side indexes: trash, folders, tags, activity and one note's history.
import { errText } from "../errors.js";
import { escapeLike } from "../http/keys.js";
import { respondJsonWithEtag } from "../http/respond.js";
import { classifyActor, normalizeFolder } from "../../lib/note-utils.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, MemoRow } from "../types.js";

export function registerLibraryRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, authenticate, demoPrivateReadDenied } = ctx;

    app.get(`${prefix}/trash`, async (c) => {
      const authErr = await authenticate(c, false);
      // R2: in a read-only demo this surface answers 403 (not 401) for an unauthenticated
      // caller as well, so a visitor learns the door is closed instead of looking for a token.
      if (authErr) {
        if (deps.readOnlyDemo) return c.text(errText("forbidden", 403).body, 403);
        return authErr;
      }
      const denied = demoPrivateReadDenied(c, c.get("auth"));
      if (denied) return denied;
      const rows = await deps.storage.query<{
        id: string;
        title: string;
        summary_l0: string;
        updated_at: string;
        last_actor: string;
        deleted_at: string | null;
      }>(
        "SELECT id, title, summary_l0, updated_at, last_actor, deleted_at FROM memos WHERE status = 'trashed' ORDER BY deleted_at DESC, updated_at DESC, id ASC",
      );
      return c.json({ ok: true, total: rows.length, items: rows });
    });

    // 2c.2 Folders — folder paths with the counts of the list each one opens (read+; public in the demo).
    app.get(`${prefix}/folders`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const rows = await deps.storage.query<{ folder: string; count: number; archived: number; updated_at: string }>(
        `SELECT folder,
                SUM(CASE WHEN status = 'normal' THEN 1 ELSE 0 END) AS count,
                SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived,
                MAX(updated_at) AS updated_at
           FROM memos
          WHERE status IN ('normal', 'archived')
          GROUP BY folder
          ORDER BY folder ASC`,
      );
      // What each folder holds directly.
      const direct = new Map<string, { count: number; archived: number; updated_at: string | null }>();
      for (const row of rows) {
        direct.set(row.folder ?? "", {
          count: Number(row.count ?? 0),
          archived: Number(row.archived ?? 0),
          updated_at: row.updated_at ?? null,
        });
      }
      // The flattened tree the sidebar walks: every ancestor of a used folder appears once, so
      // `work/auction` also creates `work` even when no note sits there.
      const paths = new Set<string>([""]);
      for (const folder of direct.keys()) {
        if (!folder) continue;
        const segments = folder.split("/");
        for (let i = 1; i <= segments.length; i++) paths.add(segments.slice(0, i).join("/"));
      }
      // A folder's number is the list a press of it opens: `GET /query?folder=X` matches X and
      // every descendant (`work` also lists `work/auction`), so the count here is the whole
      // subtree — direct-only counts made `demo 1` open three notes. The root row is the exact
      // "미분류" list (`folder = ''`), so it stays direct.
      const items = [...paths].sort().map((folder) => {
        if (folder === "") {
          const own = direct.get("");
          return { folder, count: own?.count ?? 0, archived: own?.archived ?? 0, updated_at: own?.updated_at ?? null };
        }
        const subtree = `${folder}/`;
        let count = 0;
        let archived = 0;
        let updatedAt: string | null = null;
        for (const [path, entry] of direct) {
          if (path !== folder && !path.startsWith(subtree)) continue;
          count += entry.count;
          archived += entry.archived;
          if (entry.updated_at && (!updatedAt || entry.updated_at > updatedAt)) updatedAt = entry.updated_at;
        }
        return { folder, count, archived, updated_at: updatedAt };
      });
      return respondJsonWithEtag(c, { ok: true, total: items.length, paths: [...paths].sort(), items });
    });

    // 2c.3 Tags — every tag with its note count (read+; demo-public).
    // #12: the sidebar used to build this list from the 40 notes it happened to have loaded, so
    // a tag that only existed on note 41 was invisible and its filter could not be used.
    //
    // The counts take the same scope as `GET /query` (`status`, `folder`, `actor`, `pinned`), so a
    // number in the sidebar is exactly the number of notes that pressing that tag lists. Counting
    // the whole workspace regardless of scope is what made a tag advertise notes its own filter
    // could not show (live report: "태그에 숫자는 써있는데 누르면 해당 메모 없슴" — an archived, folder
    // or actor-scoped list answered empty under a count of 23).
    app.get(`${prefix}/tags`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const statusRaw = (c.req.query("status") ?? "all").trim().toLowerCase();
      if (statusRaw !== "normal" && statusRaw !== "archived" && statusRaw !== "all") {
        return c.text(errText("invalid_status", 400).body, 400);
      }
      const countFilters: string[] = [];
      const countParams: Array<string | number> = [];
      if (statusRaw === "all") countFilters.push("status IN ('normal', 'archived')");
      else {
        countFilters.push("status = ?");
        countParams.push(statusRaw);
      }
      const countFolderRaw = c.req.query("folder");
      if (countFolderRaw !== undefined) {
        const folder = normalizeFolder(countFolderRaw);
        if (folder === null) return c.text(errText("invalid_folder", 400).body, 400);
        if (folder === "") countFilters.push("folder = ''");
        else {
          countFilters.push("(folder = ? OR folder LIKE ? ESCAPE '\\')");
          countParams.push(folder, `${escapeLike(folder)}/%`);
        }
      }
      const countActor = (c.req.query("actor") ?? "").trim();
      if (countActor) {
        if (countActor.length > 64) return c.text(errText("invalid_actor", 400).body, 400);
        countFilters.push("last_actor = ?");
        countParams.push(countActor);
      }
      const countPinned = (c.req.query("pinned") ?? "").trim().toLowerCase();
      if (countPinned === "1" || countPinned === "true") countFilters.push("pinned = 1");
      const rows = await deps.storage.query<{ tags_json: string }>(
        `SELECT tags_json FROM memos WHERE ${countFilters.join(" AND ")}`,
        countParams,
      );
      const counts = new Map<string, number>();
      for (const row of rows) {
        let parsed: unknown = [];
        try {
          parsed = JSON.parse(row.tags_json || "[]");
        } catch {
          parsed = [];
        }
        if (!Array.isArray(parsed)) continue;
        for (const tag of parsed) {
          if (typeof tag !== "string" || !tag) continue;
          counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
      }
      const items = [...counts.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
      return respondJsonWithEtag(c, { ok: true, total: items.length, items });
    });

    // 2c.4 Activity — the recent edit/comment timeline across live notes (read+; demo-public).
    app.get(`${prefix}/activity`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 50) || 50, 1), 200);
      const memoFilter = (c.req.query("memo_id") ?? "").trim();
      const actorFilter = (c.req.query("actor") ?? "").trim();
      const memoClause = memoFilter ? " AND s.memo_id = ?" : "";
      const actorClause = actorFilter ? " AND s.actor = ?" : "";
      const params = [...(memoFilter ? [memoFilter] : []), ...(actorFilter ? [actorFilter] : [])];
      const snapshots = await deps.storage.query<{
        id: string;
        memo_id: string;
        version: number;
        reason: string;
        actor: string;
        created_at: string;
        title: string;
      }>(
        `SELECT s.id, s.memo_id, s.version, s.reason, s.actor, s.created_at, m.title
           FROM memo_snapshots s JOIN memos m ON m.id = s.memo_id
          WHERE m.status != 'trashed'${memoClause}${actorClause}
          ORDER BY s.created_at DESC, s.id DESC LIMIT ?`,
        [...params, limit],
      );
      const commentClause = memoFilter ? " AND c.memo_id = ?" : "";
      const commentActorClause = actorFilter ? " AND c.author = ?" : "";
      const comments = await deps.storage.query<{
        id: string;
        memo_id: string;
        actor: string;
        created_at: string;
        title: string;
        snippet: string;
      }>(
        `SELECT c.id, c.memo_id, c.author AS actor, c.created_at, m.title, substr(c.content, 1, 140) AS snippet
           FROM comments c JOIN memos m ON m.id = c.memo_id
          WHERE m.status != 'trashed'${commentClause}${commentActorClause}
          ORDER BY c.created_at DESC, c.id DESC LIMIT ?`,
        [...params, limit],
      );
      const humans = await actorSet();
      const timeline = [
        ...snapshots.map((row) => ({
          id: row.id,
          actor: row.actor,
          actor_kind: classifyActor(row.actor, humans),
          action: row.reason,
          memo_id: row.memo_id,
          title: row.title,
          version: row.version,
          created_at: row.created_at,
        })),
        ...comments.map((row) => ({
          id: row.id,
          actor: row.actor,
          actor_kind: classifyActor(row.actor, humans),
          action: "comment",
          memo_id: row.memo_id,
          title: row.title,
          version: null,
          created_at: row.created_at,
          snippet: row.snippet,
        })),
      ]
        .sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1))
        .slice(0, limit);
      return respondJsonWithEtag(c, { ok: true, limit, total: timeline.length, items: timeline });
    });

    // 2d. Version history — read+ (public in READ_ONLY_DEMO for a live note).
    app.get(`${prefix}/pages/:id/history`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
      if (!row) return c.text(errText("page_not_found", 404).body, 404);
      const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 50) || 50, 1), 200);
      // A public demo should not hand an anonymous visitor text that was deliberately
      // deleted from the current note: snapshot metadata stays, the old body does not.
      const presented = (c.req.header("authorization") ?? "").startsWith("Bearer ");
      // The public demo token is published in the bundle, so it is anonymous in effect: a
      // visitor holding it must not read text the owner removed. Only a real read+ identity
      // (an owner's own token) sees snapshot bodies.
      const demoVisitor = c.get("auth").agentId === "demo-visitor";
      const redact = Boolean(deps.readOnlyDemo) && (!presented || demoVisitor);
      const [countRows, items] = (await deps.storage.batch([
        { sql: "SELECT COUNT(*) AS c FROM memo_snapshots WHERE memo_id = ?", params: [id] },
        {
          sql: `SELECT id, version, content, reason, actor, created_at FROM memo_snapshots
                WHERE memo_id = ? ORDER BY version DESC, created_at DESC LIMIT ?`,
          params: [id, limit],
        },
      ])) as [Array<{ c: number }>, Array<Record<string, unknown>>];
      const humans = await actorSet();
      const rows = redact
        ? items.map((item) => ({
            id: item.id,
            version: item.version,
            reason: item.reason,
            actor: item.actor,
            actor_kind: classifyActor(item.actor, humans),
            created_at: item.created_at,
            redacted: true,
          }))
        : items.map((item) => ({ ...item, actor_kind: classifyActor(item.actor, humans) }));
      return c.json({
        ok: true,
        id,
        current: { version: row.version, title: row.title, updated_at: row.updated_at, last_actor: row.last_actor },
        total: countRows[0]?.c ?? items.length,
        limit,
        ...(redact ? { redacted: true } : {}),
        items: rows,
      });
    });

}
