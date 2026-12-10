// Comments and public sharing of a single note.
import { MAX_COMMENT_BYTES } from "../constants.js";
import { errText } from "../errors.js";
import { randomHex } from "../http/keys.js";
import { classifyActor } from "../../lib/note-utils.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

export function registerCommentShareRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, ensureExtraTables, authenticate, emitChange } = ctx;

    // 2e. Comments — read+ to list, write+ to post (the author is always the token identity).
    app.get(`${prefix}/pages/:id/comments`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const id = c.req.param("id");
      const memo = await deps.storage.first<{ id: string }>("SELECT id FROM memos WHERE id = ? AND status != 'trashed'", [id]);
      if (!memo) return c.text(errText("page_not_found", 404).body, 404);
      const items = await deps.storage.query<{
        id: string;
        content: string;
        author: string;
        created_at: string;
        updated_at: string;
      }>(
        "SELECT id, content, author, created_at, updated_at FROM comments WHERE memo_id = ? ORDER BY created_at ASC, id ASC",
        [id],
      );
      const humans = await actorSet();
      return c.json({
        ok: true,
        id,
        total: items.length,
        items: items.map((row) => ({ ...row, actor_kind: classifyActor(row.author, humans) })),
      });
    });

    app.post(`${prefix}/pages/:id/comments`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const id = c.req.param("id");
      const memo = await deps.storage.first<{ id: string }>("SELECT id FROM memos WHERE id = ? AND status != 'trashed'", [id]);
      if (!memo) return c.text(errText("page_not_found", 404).body, 404);
      const body = (await c.req.json().catch(() => null)) as {
        content?: unknown;
        author?: unknown;
        created_at?: unknown;
      } | null;
      if (typeof body?.content !== "string" || !body.content.trim()) {
        return c.text(errText("empty_content", 400).body, 400);
      }
      const content = body.content.trim();
      if (new TextEncoder().encode(content).byteLength > MAX_COMMENT_BYTES) {
        return c.text(errText("comment_too_large", 400).body, 400);
      }
      // Provenance override exists for one caller only: an admin migrating history needs the
      // original author and time. Everyone else authors as themselves, now.
      let author = auth.agentId;
      let createdAt = new Date().toISOString();
      if (auth.role === "admin") {
        if (typeof body?.author === "string" && body.author.trim()) {
          author = body.author.trim().slice(0, 64);
        }
        if (typeof body?.created_at === "string") {
          const parsed = Date.parse(body.created_at);
          if (Number.isFinite(parsed)) createdAt = new Date(parsed).toISOString();
        }
      }
      const humans = await actorSet();
      const comment = {
        id: crypto.randomUUID(),
        content,
        author,
        actor_kind: classifyActor(author, humans),
        created_at: createdAt,
      };
      await deps.storage.execute(
        "INSERT INTO comments (id, memo_id, content, author, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        [comment.id, id, content, comment.author, comment.created_at, comment.created_at],
      );
      await emitChange(c, "comment.created", { id, version: null }, comment.author, { comment_id: comment.id });
      // The response now carries the author's kind, so the client paints 👤/🤖 on the comment it
      // just posted without re-reading the whole discussion to learn it.
      return c.json({ ok: true, id, comment, actor_kind: comment.actor_kind }, 201);
    });

    // 2e.2 Public share links — the note body and nothing else, for whoever holds the token.
    // Off by default; each note carries its own revocable token.
    const shareToken = () => `shr_${randomHex(16)}`;

    app.get(`${prefix}/pages/:id/share`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      const id = c.req.param("id");
      const row = await deps.storage
        .first<{ token: string; created_at: string }>("SELECT token, created_at FROM public_shares WHERE memo_id = ?", [id])
        .catch(() => null);
      return c.json({
        ok: true,
        id,
        shared: Boolean(row),
        ...(row ? { token: row.token, path: `/p/${row.token}`, created_at: row.created_at } : {}),
      });
    });

    app.post(`${prefix}/pages/:id/share`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      const id = c.req.param("id");
      const memo = await deps.storage.first<{ id: string }>("SELECT id FROM memos WHERE id = ? AND status != 'trashed'", [id]);
      if (!memo) return c.text(errText("page_not_found", 404).body, 404);
      const existing = await deps.storage.first<{ token: string; created_at: string }>(
        "SELECT token, created_at FROM public_shares WHERE memo_id = ?",
        [id],
      );
      if (existing) {
        return c.json({ ok: true, id, shared: true, token: existing.token, path: `/p/${existing.token}`, created_at: existing.created_at });
      }
      const token = shareToken();
      const now = new Date().toISOString();
      await deps.storage.execute(
        "INSERT INTO public_shares (memo_id, token, created_at, updated_at) VALUES (?, ?, ?, ?)",
        [id, token, now, now],
      );
      return c.json({ ok: true, id, shared: true, token, path: `/p/${token}`, created_at: now }, 201);
    });

    app.delete(`${prefix}/pages/:id/share`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      const id = c.req.param("id");
      const res = await deps.storage
        .execute("DELETE FROM public_shares WHERE memo_id = ?", [id])
        .catch(() => ({ changes: 0 }));
      return c.json({ ok: true, id, shared: false, revoked: res.changes ?? 0 });
    });

    // The public read. No credential at all: the token in the URL is the whole permission, and
    // it reaches exactly one note. A trashed note answers 404 so a link dies with the note.
    app.get(`${prefix}/public/pages/:token`, async (c) => {
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      const token = c.req.param("token");
      if (!token || token.length > 80) return c.text(errText("share_not_found", 404).body, 404);
      const row = await deps.storage
        .first<{ id: string; title: string; content: string; updated_at: string; created_at: string; tags_json: string }>(
          `SELECT m.id, m.title, m.content, m.updated_at, m.created_at, m.tags_json
             FROM public_shares s JOIN memos m ON m.id = s.memo_id
            WHERE s.token = ? AND m.status != 'trashed'`,
          [token],
        )
        .catch(() => null);
      if (!row) return c.text(errText("share_not_found", 404).body, 404);
      let tags: string[] = [];
      try {
        const parsed = JSON.parse(row.tags_json || "[]") as unknown;
        if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === "string");
      } catch {
        tags = [];
      }
      c.header("Cache-Control", "no-store");
      return c.json({
        ok: true,
        id: row.id,
        title: row.title,
        content_md: row.content,
        tags,
        created_at: row.created_at,
        updated_at: row.updated_at,
      });
    });

}
