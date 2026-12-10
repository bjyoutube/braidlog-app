// The wikilink half of the graph: forward edges, the reverse index and the inbound
// re-sync. Built once per app, so a write route and an ingest route share one code path.
import { extractWikilinks, wikilinkKey } from "../../lib/note-utils.js";
import type { AppDeps } from "../types.js";

export function createWikilinkSync(deps: AppDeps) {
  // --- P3 Wikilink auto-graph: keep `wikilink` edges in sync with [[Title]] mentions ---
  /**
   * Rewrite the note's reverse-index rows for its `[[Title]]` mentions.
   *
   * `wikilink_refs` is what makes an inbound lookup cheap: creating `[[Later Note]]` used to
   * `instr()`-scan every note body (Roadmap performance item); now the sources of that title are
   * one indexed SELECT. A database created before migration 0004 has no such table, so a failure
   * here is swallowed and the bounded fallback in `syncInboundWikilinks` keeps working.
   */
  async function replaceWikilinkRefs(memoId: string, markdown: string): Promise<void> {
    const keys = [...new Set(extractWikilinks(markdown).map(wikilinkKey).filter(Boolean))];
    try {
      await deps.storage.execute("DELETE FROM wikilink_refs WHERE src_id = ?", [memoId]);
      if (keys.length === 0) return;
      await deps.storage.batch(
        keys.map((key) => ({ sql: "INSERT OR IGNORE INTO wikilink_refs (src_id, title_key) VALUES (?, ?)", params: [memoId, key] })),
      );
    } catch {
      // pre-0004 schema: fall back to the bounded scan
    }
  }

  async function syncWikilinkEdges(memoId: string, markdown: string): Promise<{ added: number; removed: number }> {
    const targets = new Set<string>();
    for (const title of extractWikilinks(markdown)) {
      // K6: deterministic pick when several notes share a title (newest edit wins, id breaks ties).
      const target = await deps.storage.first<{ id: string }>(
        "SELECT id FROM memos WHERE LOWER(title) = LOWER(?) AND status != 'trashed' ORDER BY updated_at DESC, id ASC LIMIT 1",
        [title],
      );
      if (target && target.id !== memoId) targets.add(target.id);
    }
    const existing = await deps.storage.query<{ id: string; dst_id: string }>(
      "SELECT id, dst_id FROM edges WHERE src_id = ? AND rel = 'wikilink'",
      [memoId],
    );
    let removed = 0;
    for (const edge of existing) {
      if (!targets.has(edge.dst_id)) {
        await deps.storage.execute("DELETE FROM edges WHERE id = ?", [edge.id]);
        removed++;
      }
    }
    const kept = new Set(existing.filter((e) => targets.has(e.dst_id)).map((e) => e.dst_id));
    const now = new Date().toISOString();
    let added = 0;
    for (const dst of targets) {
      if (kept.has(dst)) continue;
      await deps.storage.execute(
        `INSERT INTO edges (id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at)
         VALUES (?, ?, 'wikilink', ?, 'multi', ?, NULL, NULL, ?, ?)`,
        [crypto.randomUUID(), memoId, dst, now, memoId, now],
      );
      added++;
    }
    // The reverse index is rewritten on every sync, so an inbound lookup never scans note bodies.
    await replaceWikilinkRefs(memoId, markdown);
    return { added, removed };
  }

  /**
   * The graph is derived data: a failure to re-resolve `[[links]]` must never fail the write that
   * changed a note. Every write route goes through this one wrapper so they all behave alike.
   */
  async function safeSyncWikilinkEdges(memoId: string, markdown: string): Promise<{ added: number; removed: number }> {
    try {
      return await syncWikilinkEdges(memoId, markdown);
    } catch {
      return { added: 0, removed: 0 };
    }
  }

  /**
   * Inbound half of the wikilink graph: notes written before their target existed hold a
   * `[[Later]]` link that resolved to nothing. When that target is created (or restored),
   * re-sync each source note so the missing inbound edge appears.
   *
   * Sources come from `wikilink_refs` (indexed). Only a database that predates the index — or a
   * note written before refs were recorded — falls back to a *bounded* `instr` scan (200 newest
   * candidates), and that pass rewrites their refs as it goes, so the next lookup is indexed.
   */
  async function syncInboundWikilinks(title: string, excludeId: string): Promise<number> {
    const key = wikilinkKey(title);
    if (!key) return 0;
    let sourceIds: string[] = [];
    try {
      const rows = await deps.storage.query<{ src_id: string }>(
        "SELECT src_id FROM wikilink_refs WHERE title_key = ? AND src_id != ? LIMIT 200",
        [key, excludeId],
      );
      sourceIds = rows.map((row) => row.src_id);
    } catch {
      sourceIds = [];
    }
    if (sourceIds.length === 0) {
      const needle = `[[${title.trim()}`;
      if (needle.length <= 2) return 0;
      const rows = await deps.storage.query<{ id: string }>(
        "SELECT id FROM memos WHERE status = 'normal' AND id != ? AND instr(lower(content), lower(?)) > 0 ORDER BY updated_at DESC LIMIT 200",
        [excludeId, needle],
      );
      sourceIds = rows.map((row) => row.id);
    }
    let added = 0;
    for (const srcId of sourceIds) {
      const src = await deps.storage.first<{ id: string; content: string }>(
        "SELECT id, content FROM memos WHERE id = ? AND status = 'normal'",
        [srcId],
      );
      if (!src) continue;
      added += (await safeSyncWikilinkEdges(src.id, src.content)).added;
    }
    return added;
  }

  /**
   * A renamed target keeps its id, so edges survive, but sources that still say `[[Old Title]]`
   * must be re-resolved (their old mention no longer resolves) and sources that already say
   * `[[New Title]]` gain the edge.
   */
  async function syncRenamedWikilinks(memoId: string, newTitle: string): Promise<void> {
    const linked = await deps.storage.query<{ src_id: string }>(
      "SELECT src_id FROM edges WHERE dst_id = ? AND rel = 'wikilink'",
      [memoId],
    );
    for (const edge of linked) {
      const src = await deps.storage.first<{ id: string; content: string }>(
        "SELECT id, content FROM memos WHERE id = ? AND status = 'normal'",
        [edge.src_id],
      );
      if (src) await safeSyncWikilinkEdges(src.id, src.content);
    }
    await syncInboundWikilinks(newTitle, memoId);
  }

  return { replaceWikilinkRefs, syncWikilinkEdges, safeSyncWikilinkEdges, syncInboundWikilinks, syncRenamedWikilinks };
}
