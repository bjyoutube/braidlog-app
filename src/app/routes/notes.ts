// One note: read, block patch, full replace, organise, delete and restore.
import { MAX_TAGS, MAX_INGEST_BYTES, FILE_REF_RE } from "../constants.js";
import { errText, batchChanges } from "../errors.js";
import { readJsonBody } from "../http/body.js";
import { embedsFileKey } from "../http/keys.js";
import { parseExplicitTags, tagsTooLong, mergeTags, parseMemoMeta } from "../notes/meta.js";
import { blocksToMarkdown, classifyActor, diffBlocks, extractHeadingsL1, extractSummaryL0, extractTitle, markdownToBlocks, publicBlocks, replaceCodeBlockText, stripFrontmatter } from "../../lib/note-utils.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, AuthIdentity, MemoRow } from "../types.js";

export function registerNoteReadRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, authenticate } = ctx;

    // 5. Read Page (ETag/304, view=summary|outline|full, include=content_md|blocks|all)
    app.get(`${prefix}/pages/:id`, async (c) => {
      const id = c.req.param("id");
      // The token check and the row read do not depend on each other, and the staging D1 sits a
      // continent away from the edge: running the two together turns what used to be sequential
      // round trips into one. Nothing is returned unless the caller passes the check below.
      const [authErr, row] = await Promise.all([
        authenticate(c, false),
        deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [id]),
      ]);
      if (authErr) return authErr;

      // M1: trashed notes are never served by a read endpoint. (`?reason=delete` used to
      // bypass this and leaked deleted notes to any reader.) Restore is the only way back.
      if (!row || row.status === "trashed") {
        return c.text(errText("page_not_found", 404).body, 404);
      }

      // The ETag names the insight too: generating one changes neither `version` nor
      // `updated_at`, so a reader holding the note's old ETag would get a 304 for a payload
      // that now carries an insight — the panel then stayed empty until the body was edited.
      const etag = `"v${row.version}-${row.updated_at}-${row.insight_updated_at ?? ""}"`;

      // P2-9 Incremental block diff: `?since_version=<N>` returns only the blocks that changed.
      let diffFallback: string | null = null;
      const sinceRaw = (c.req.query("since_version") ?? "").trim();
      if (/^\d+$/.test(sinceRaw) && Number(sinceRaw) > 0) {
        const sinceVersion = Number(sinceRaw);
        const currentBlocks = markdownToBlocks(row.content);
        if (sinceVersion >= row.version) {
          return c.json(
            {
              id: row.id,
              version: row.version,
              since_version: sinceVersion,
              mode: "diff",
              changed_blocks: [],
              removed_block_ids: [],
              unchanged_count: currentBlocks.length,
            },
            200,
            { ETag: etag },
          );
        }
        const snapshot = await deps.storage.first<{ content: string }>(
          "SELECT content FROM memo_snapshots WHERE memo_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1",
          [id, sinceVersion],
        );
        if (snapshot) {
          const diff = diffBlocks(snapshot.content, row.content);
          return c.json(
            {
              id: row.id,
              version: row.version,
              since_version: sinceVersion,
              mode: "diff",
              changed_blocks: publicBlocks(diff.changed_blocks),
              removed_block_ids: diff.removed_block_ids,
              unchanged_count: diff.unchanged_count,
            },
            200,
            { ETag: etag },
          );
        }
        diffFallback = "snapshot_not_found";
      }

      const inm = c.req.header("if-none-match") ?? "";
      const normEtag = etag.replace(/^W\//i, "");
      if (
        inm
          .split(",")
          .map((s) => s.trim().replace(/^W\//i, ""))
          .some((s) => s === "*" || s === normEtag)
      ) {
        return c.body(null, 304, { ETag: etag });
      }
      c.header("ETag", etag);

      const view = c.req.query("view") ?? "full";
      if (view === "summary") {
        return c.json({ id: row.id, title: row.title, summary_l0: row.summary_l0, version: row.version, last_actor: row.last_actor });
      }
      if (view === "outline") {
        return c.json({ id: row.id, title: row.title, headings: JSON.parse(row.headings_json || "[]"), version: row.version });
      }

      const include = c.req.query("include") ?? "content_md";
      // #2/#6: the read view now carries the note's tag list, so an agent can see what it is
      // about to edit (and what PUT/PATCH would keep) without re-parsing `content_md`.
      let tags: string[] = [];
      try {
        const parsedTags = JSON.parse(row.tags_json || "[]") as unknown;
        if (Array.isArray(parsedTags)) tags = parsedTags.filter((t): t is string => typeof t === "string");
      } catch {
        tags = [];
      }
      const res: Record<string, unknown> = {
        id: row.id,
        title: row.title,
        version: row.version,
        last_actor: row.last_actor,
        actor_kind: classifyActor(row.last_actor, await actorSet()),
        status: row.status,
        folder: row.folder ?? "",
        pinned: Boolean(row.pinned),
        tags,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
      // The insight belongs to this note, so it travels with it: a reader who reopens the note
      // (or another device that opens it) sees the last generated insight instead of an empty
      // panel, and `insight_version < version` is what marks it stale.
      res.insight_md = row.insight_md ?? null;
      res.insight_version = row.insight_version ?? null;
      res.insight_updated_at = row.insight_updated_at ?? null;
      if (include === "content_md" || include === "all") res.content_md = row.content;
      if (include === "blocks" || include === "all") res.blocks = publicBlocks(markdownToBlocks(row.content));
      if (diffFallback) res.diff_fallback = diffFallback;
      return c.json(res);
    });

}

export function registerNoteBlockRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, safeSyncWikilinkEdges, syncRenamedWikilinks, computeTags, memoWriteApplied, resolveIngestHash, authenticate, emitChange } = ctx;

    // 6. Patch Blocks (optimistic locking)
    app.patch(`${prefix}/pages/:id/blocks`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const id = c.req.param("id");
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
      if (!row) return c.text(errText("page_not_found", 404).body, 404);

      // A block patch replaces body text, so it gets the same 1 MiB ceiling as PUT/ingest
      // instead of reading whatever the caller sent into memory first.
      const read = await readJsonBody(c, MAX_INGEST_BYTES);
      if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
      const body = read.value as {
        expected_version?: number;
        ops?: Array<{ op: "replace" | "insert" | "delete"; target: string; position?: "before" | "after"; text?: string }>;
        tags?: unknown;
        folder?: unknown;
        pinned?: unknown;
        status?: unknown;
      } | null;
      if (!body || typeof body.expected_version !== "number" || !Array.isArray(body.ops)) {
        return c.text(errText("invalid_patch_payload", 400).body, 400);
      }
      const meta = parseMemoMeta(body);
      if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
      const explicitTags = parseExplicitTags(body.tags);
      if (!explicitTags.ok) return c.text(errText(explicitTags.code, 400).body, 400);
      // An empty op list or an unknown op used to bump the version with no visible change.
      const PATCH_OPS = new Set(["replace", "insert", "delete"]);
      if (body.ops.length === 0 || !body.ops.every((op) => op && typeof op.op === "string" && PATCH_OPS.has(op.op))) {
        return c.text(errText("invalid_patch_payload", 400).body, 400);
      }
      if (body.expected_version !== row.version) {
        return c.text(errText("version_conflict", 409).body, 409);
      }

      const blocks = markdownToBlocks(row.content);
      for (const op of body.ops) {
        const idx = blocks.findIndex((b) => b.id === op.target);
        if (idx === -1) return c.text(errText("invalid_target", 400).body, 400);
        if (op.op === "replace") {
          // Headings, paragraphs, callouts and code can be replaced textually. A table or a
          // nested list has no single-safe text form, so editing one must go through PUT
          // (a replace there would silently flatten the structure).
          const current = blocks[idx];
          if (current.type === "table" || current.type === "list") {
            return c.text(errText("unsupported_block_edit", 400).body, 400);
          }
          if (current.type === "code") {
            // Keep the fence and language: the raw source held them.
            blocks[idx] = { ...current, text: replaceCodeBlockText(current.raw, op.text ?? ""), raw: undefined };
          } else {
            // Drop `raw` so the edited text is re-rendered; keep `sep` so spacing survives.
            blocks[idx] = { ...current, text: op.text ?? "", raw: undefined };
          }
        } else if (op.op === "delete") {
          blocks.splice(idx, 1);
        } else if (op.op === "insert") {
          const newBlocks = markdownToBlocks(op.text ?? "");
          // Fresh ids start after every existing id: `b0` from the snippet must never
          // collide with the current `b0`, or a later op in this request could edit
          // the wrong block (get-original-id lookup stays intact).
          const maxId = blocks.reduce((max, b) => {
            const n = Number(b.id.slice(1));
            return Number.isFinite(n) ? Math.max(max, n) : max;
          }, -1);
          const pos = op.position === "before" ? idx : idx + 1;
          blocks.splice(
            pos,
            0,
            ...newBlocks.map((b, i) => ({ ...b, id: `b${maxId + 1 + i}` })),
          );
        }
      }

      const nextContent = blocksToMarkdown(blocks);
      // A patch that leaves nothing behind would erase the note without saying so; PUT
      // refuses empty content, so PATCH must match it (`ERR|empty_content`).
      if (!nextContent.trim()) return c.text(errText("empty_content", 400).body, 400);
      const nextTitle = extractTitle(nextContent);
      const nextVersion = row.version + 1;
      const now = new Date().toISOString();
      const nextTags =
        explicitTags.tags !== undefined
          ? mergeTags(explicitTags.tags, nextContent)
          : computeTags(row.tags_json, row.content, nextContent);
      if (nextTags.length > MAX_TAGS) return c.text(errText("too_many_tags", 400).body, 400);
      const nextHash = await resolveIngestHash(id, nextContent);

      // Optimistic lock and history stay in one transaction: the snapshot only inserts when
      // the guarded UPDATE applied, so a failed write can never leave a stray snapshot behind.
      const patchRes = await deps.storage.batch([
        {
          sql: `UPDATE memos SET content = ?, title = ?, summary_l0 = ?, headings_json = ?, tags_json = ?, version = ?, last_actor = ?, updated_at = ?, ingest_hash = ?, folder = ?, pinned = ?, status = ?
                WHERE id = ? AND version = ? AND status != 'trashed'`,
          params: [
            nextContent,
            nextTitle,
            extractSummaryL0(nextContent),
            JSON.stringify(extractHeadingsL1(nextContent)),
            JSON.stringify(nextTags),
            nextVersion,
            auth.agentId,
            now,
            nextHash,
            meta.folder ?? (row.folder ?? ""),
            meta.pinned === undefined ? Number(row.pinned ?? 0) : meta.pinned ? 1 : 0,
            meta.status ?? (row.status === "archived" ? "archived" : "normal"),
            id,
            body.expected_version,
          ],
        },
        {
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at)
                SELECT ?, ?, ?, ?, 'patch', ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND status != 'trashed')
                  AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
          params: [
            crypto.randomUUID(),
            id,
            row.version,
            row.content,
            auth.agentId,
            now,
            id,
            nextVersion,
            nextContent,
            id,
            row.version,
          ],
        },
      ]);
      // D-2: the snapshot commits only when this request's guarded UPDATE actually applied.
      if (batchChanges(patchRes[0]) !== 1 && !(await memoWriteApplied(id, nextVersion, nextContent))) {
        return c.text(errText("version_conflict", 409).body, 409);
      }
      await safeSyncWikilinkEdges(id, nextContent);
      if (nextTitle !== row.title) await syncRenamedWikilinks(id, nextTitle);
      if (deps.vector) {
        await deps.vector.upsert(id, `${extractTitle(nextContent)}\n${nextContent}`, { status: "normal" }).catch(() => {});
      }

      await emitChange(c, "note.updated", { id, title: nextTitle, version: nextVersion }, auth.agentId, {
        via: "blocks",
        folder: meta.folder ?? (row.folder ?? ""),
      });
      return c.json({ ok: true, id, version: nextVersion });
    });

}

export function registerNoteWriteRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, safeSyncWikilinkEdges, syncRenamedWikilinks, computeTags, memoWriteApplied, resolveIngestHash, authenticate, emitChange } = ctx;

    // 6b. Replace Full Markdown (optimistic locking)
    app.put(`${prefix}/pages/:id`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const id = c.req.param("id");
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
      if (!row) {
        // A normal save must never quietly pull a trashed note back out of the trash: say which
        // state the note is in so the UI can offer "restore first" instead of a bare 404.
        const trashed = await deps.storage.first<{ version: number }>(
          "SELECT version FROM memos WHERE id = ? AND status = 'trashed'",
          [id],
        );
        if (trashed) return c.text(errText("page_trashed", 409).body, 409);
        return c.text(errText("page_not_found", 404).body, 404);
      }

      const body = await readJsonBody(c, MAX_INGEST_BYTES);
      if (body.tooLarge) return c.text("ERR|payload_too_large", 413);
      const parsedBody = body.value as {
        expected_version?: unknown;
        content?: unknown;
        content_md?: unknown;
        tags?: unknown;
        folder?: unknown;
        pinned?: unknown;
        status?: unknown;
      } | null;
      const raw = parsedBody?.content_md ?? parsedBody?.content;
      if (!parsedBody || typeof parsedBody.expected_version !== "number" || typeof raw !== "string" || !raw.trim()) {
        return c.text(errText("invalid_patch_payload", 400).body, 400);
      }
      const meta = parseMemoMeta(parsedBody);
      if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
      const explicitTags = parseExplicitTags(parsedBody.tags);
      if (!explicitTags.ok) return c.text(errText(explicitTags.code, 400).body, 400);
      if (parsedBody.expected_version !== row.version) {
        return c.text(errText("version_conflict", 409).body, 409);
      }

      const nextContent = stripFrontmatter(raw);
      // #3: a body that is *only* frontmatter strips down to nothing. Refusing it here keeps the
      // note as it was instead of writing an empty memo and bumping the version for it.
      if (!nextContent.trim()) return c.text(errText("empty_content", 400).body, 400);
      const nextTitle = extractTitle(nextContent);
      const nextVersion = row.version + 1;
      const now = new Date().toISOString();
      const nextTags =
        explicitTags.tags !== undefined
          ? mergeTags(explicitTags.tags, nextContent)
          : computeTags(row.tags_json, row.content, nextContent);
      // #1/#2: one note takes at most 40 tags, the same ceiling as ingest and import.
      if (nextTags.length > MAX_TAGS) return c.text(errText("too_many_tags", 400).body, 400);
      if (tagsTooLong(nextTags)) return c.text(errText("tag_too_long", 400).body, 400);
      const nextHash = await resolveIngestHash(id, nextContent);
      const nextFolder = meta.folder ?? (row.folder ?? "");
      const nextPinned = meta.pinned === undefined ? Number(row.pinned ?? 0) : meta.pinned ? 1 : 0;
      const nextStatus = meta.status ?? (row.status === "archived" ? "archived" : "normal");

      // See PATCH above: the optimistic lock and its history snapshot commit together.
      const putRes = await deps.storage.batch([
        {
          sql: `UPDATE memos SET content = ?, title = ?, summary_l0 = ?, headings_json = ?, tags_json = ?, version = ?, last_actor = ?, updated_at = ?, ingest_hash = ?, folder = ?, pinned = ?, status = ?
                WHERE id = ? AND version = ? AND status != 'trashed'`,
          params: [
            nextContent,
            nextTitle,
            extractSummaryL0(nextContent),
            JSON.stringify(extractHeadingsL1(nextContent)),
            JSON.stringify(nextTags),
            nextVersion,
            auth.agentId,
            now,
            nextHash,
            nextFolder,
            nextPinned,
            nextStatus,
            id,
            parsedBody.expected_version,
          ],
        },
        {
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at)
                SELECT ?, ?, ?, ?, 'edit', ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND status != 'trashed')
                  AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
          params: [
            crypto.randomUUID(),
            id,
            row.version,
            row.content,
            auth.agentId,
            now,
            id,
            nextVersion,
            nextContent,
            id,
            row.version,
          ],
        },
      ]);
      // D-2: the snapshot above is inserted only when this transaction's own UPDATE landed (the
      // row is at `nextVersion` with exactly `nextContent`), so a lost lock never leaves a second,
      // duplicate history entry behind.
      if (batchChanges(putRes[0]) !== 1 && !(await memoWriteApplied(id, nextVersion, nextContent))) {
        return c.text(errText("version_conflict", 409).body, 409);
      }
      await safeSyncWikilinkEdges(id, nextContent);
      if (nextTitle !== row.title) await syncRenamedWikilinks(id, nextTitle);
      if (deps.vector) {
        await deps.vector.upsert(id, `${extractTitle(nextContent)}\n${nextContent}`, { status: "normal" }).catch(() => {});
      }

      await emitChange(c, "note.updated", { id, title: nextTitle, version: nextVersion }, auth.agentId, {
        via: "put",
        folder: nextFolder,
        tags: nextTags,
      });
      return c.json({ ok: true, id, version: nextVersion, folder: nextFolder, pinned: Boolean(nextPinned), status: nextStatus, tags: nextTags, updated_at: now });
    });

    // 6c. Organise a note without editing its body: folder, pin, archive.
    const applyMemoFlags = async (
      id: string,
      auth: AuthIdentity,
      current: MemoRow,
      patch: { pinned?: boolean; status?: "normal" | "archived" },
    ): Promise<
      | { ok: true; id: string; pinned: boolean; status: string; version: number; updated_at: string }
      | { ok: false }
    > => {
      const pinned = patch.pinned === undefined ? Number(current.pinned ?? 0) : patch.pinned ? 1 : 0;
      const status = patch.status ?? (current.status === "archived" ? "archived" : "normal");
      const now = new Date().toISOString();
      // Audit · Consistency: pin/archive are real changes, so they bump `version` exactly like
      // `PATCH /pages/:id`. A `?since_version=` reader and the history list now see them instead
      // of a note that moved in the list while its version stood still.
      const nextVersion = Number(current.version) + 1;
      const res = await deps.storage.batch([
        {
          sql: "UPDATE memos SET pinned = ?, status = ?, last_actor = ?, updated_at = ?, version = ? WHERE id = ? AND version = ? AND status != 'trashed'",
          params: [pinned, status, auth.agentId, now, nextVersion, id, current.version],
        },
        {
          // The snapshot of the note as it was before the flag change, so `history` shows why the
          // version moved. Inserted only when this request's own guarded UPDATE landed.
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at)
                SELECT ?, ?, ?, ?, 'organize', ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND status != 'trashed')
                  AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
          params: [
            crypto.randomUUID(),
            id,
            current.version,
            current.content,
            auth.agentId,
            now,
            id,
            nextVersion,
            current.content,
            id,
            current.version,
          ],
        },
      ]);
      if (batchChanges(res[0]) !== 1) {
        // D1 has answered an applied write with `changes: 0`; confirm by reading the row back.
        const after = await deps.storage.first<{ pinned: number; status: string; version: number }>(
          "SELECT pinned, status, version FROM memos WHERE id = ?",
          [id],
        );
        if (
          !after ||
          Number(after.version) !== nextVersion ||
          Number(after.pinned) !== pinned ||
          after.status !== status
        ) {
          return { ok: false };
        }
      }
      return { ok: true, id, pinned: Boolean(pinned), status, version: nextVersion, updated_at: now };
    };

    app.patch(`${prefix}/pages/:id`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
      if (!row) return c.text(errText("page_not_found", 404).body, 404);
      const read = await readJsonBody(c, MAX_INGEST_BYTES);
      if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
      const body = (read.value ?? {}) as { folder?: unknown; pinned?: unknown; status?: unknown; tags?: unknown; expected_version?: unknown };
      const meta = parseMemoMeta(body);
      if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
      const explicitTags = parseExplicitTags(body.tags);
      if (!explicitTags.ok) return c.text(errText(explicitTags.code, 400).body, 400);
      if (meta.folder === undefined && meta.pinned === undefined && meta.status === undefined && explicitTags.tags === undefined) {
        return c.text(errText("invalid_patch_payload", 400).body, 400);
      }
      if (body.expected_version !== undefined) {
        if (typeof body.expected_version !== "number") return c.text(errText("invalid_patch_payload", 400).body, 400);
        if (body.expected_version !== row.version) return c.text(errText("version_conflict", 409).body, 409);
      }
      const now = new Date().toISOString();
      const folder = meta.folder ?? (row.folder ?? "");
      const pinned = meta.pinned === undefined ? Number(row.pinned ?? 0) : meta.pinned ? 1 : 0;
      const status = meta.status ?? (row.status === "archived" ? "archived" : "normal");
      let tags: string[] = [];
      try {
        const parsedTags = JSON.parse(row.tags_json || "[]") as unknown;
        if (Array.isArray(parsedTags)) tags = parsedTags.filter((t): t is string => typeof t === "string");
      } catch {
        tags = [];
      }
      if (explicitTags.tags !== undefined) {
        // An explicit list replaces the caller-chosen tags while the body's hashtags always count.
        tags = mergeTags(explicitTags.tags, row.content);
        if (tags.length > MAX_TAGS) return c.text(errText("too_many_tags", 400).body, 400);
        if (tagsTooLong(tags)) return c.text(errText("tag_too_long", 400).body, 400);
      }
      // R1 + #14 + #15: organising a note is a real change, so it bumps the version. An editor
      // holding the old version then gets a clean 409 (folder/pin/status conflict) instead of
      // silently overwriting a move that happened after they opened the note.
      const nextVersion = row.version + 1;
      const organizeRes = await deps.storage.batch([
        {
          sql: "UPDATE memos SET folder = ?, pinned = ?, status = ?, tags_json = ?, last_actor = ?, updated_at = ?, version = ? WHERE id = ? AND version = ? AND status != 'trashed'",
          params: [folder, pinned, status, JSON.stringify(tags), c.get("auth").agentId, now, nextVersion, id, row.version],
        },
        {
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at)
                SELECT ?, ?, ?, ?, 'organize', ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND status != 'trashed')
                  AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
          params: [
            crypto.randomUUID(),
            id,
            row.version,
            row.content,
            c.get("auth").agentId,
            now,
            id,
            nextVersion,
            row.content,
            id,
            row.version,
          ],
        },
      ]);
      if (batchChanges(organizeRes[0]) !== 1) {
        // Same D1 caveat: verify the row really is at `nextVersion` with these flags.
        const after = await deps.storage.first<{ version: number; folder: string; pinned: number; status: string }>(
          "SELECT version, folder, pinned, status FROM memos WHERE id = ?",
          [id],
        );
        if (
          !after ||
          Number(after.version) !== nextVersion ||
          (after.folder ?? "") !== (folder ?? "") ||
          Number(after.pinned) !== pinned ||
          after.status !== status
        ) {
          return c.text(errText("version_conflict", 409).body, 409);
        }
      }
      await emitChange(c, "note.organized", { id, title: row.title, version: nextVersion }, c.get("auth").agentId, {
        folder,
        pinned: Boolean(pinned),
        status,
      });
      return c.json({
        ok: true,
        id,
        version: nextVersion,
        folder: meta.folder === undefined ? undefined : folder,
        pinned: Boolean(pinned),
        status,
        tags,
        updated_at: now,
      });
    });

    // Pin / archive shortcuts: POST with no body (the note id decides the target state).
    const flagRoutes: Array<{ suffix: string; patch: { pinned?: boolean; status?: "normal" | "archived" } }> = [
      { suffix: ":id/pin", patch: { pinned: true } },
      { suffix: ":id/unpin", patch: { pinned: false } },
      { suffix: ":id/archive", patch: { status: "archived" } },
      { suffix: ":id/unarchive", patch: { status: "normal" } },
    ];
    for (const route of flagRoutes) {
      app.post(`${prefix}/pages/${route.suffix}`, async (c) => {
        const authErr = await authenticate(c, true);
        if (authErr) return authErr;
        const id = c.req.param("id") ?? "";
        const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
        if (!row) return c.text(errText("page_not_found", 404).body, 404);
        const out = await applyMemoFlags(id, c.get("auth"), row, route.patch);
        if (!out.ok) return c.text(errText("version_conflict", 409).body, 409);
        await emitChange(c, "note.organized", { id, title: row.title, version: out.version }, c.get("auth").agentId, {
          via: route.suffix.replace(":id/", ""),
          pinned: out.pinned,
          status: out.status,
        });
        return c.json(out);
      });
    }

}

export function registerNoteDeleteRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, safeSyncWikilinkEdges, syncInboundWikilinks, computeTags, memoStatusApplied, authenticate, emitChange } = ctx;

    // 7. Soft Delete (hard=true allowed only for owner/admin) & Restore
    app.delete(`${prefix}/pages/:id`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const id = c.req.param("id");
      if (c.req.query("hard") === "true") {
        if (auth.role !== "admin") {
          return c.text(errText("hard_delete_forbidden", 403).body, 403);
        }
        const exists = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [id]);
        if (!exists) return c.text(errText("page_not_found", 404).body, 404);
        // M4: remember which attachments this note pointed at before its body is gone.
        const fileKeys = new Set<string>();
        for (const m of exists.content.matchAll(FILE_REF_RE)) fileKeys.add(m[1]);
        await deps.storage.batch([
          { sql: "DELETE FROM memo_snapshots WHERE memo_id = ?", params: [id] },
          { sql: "DELETE FROM comments WHERE memo_id = ?", params: [id] },
          { sql: "DELETE FROM edges WHERE memo_id = ? OR src_id = ? OR dst_id = ?", params: [id, id, id] },
          // A purged note must not keep a public share link alive or stay a wikilink target.
          { sql: "DELETE FROM public_shares WHERE memo_id = ?", params: [id] },
          { sql: "DELETE FROM wikilink_refs WHERE src_id = ?", params: [id] },
          { sql: "DELETE FROM memos WHERE id = ?", params: [id] },
        ]);
        if (deps.vector) await deps.vector.delete(id).catch(() => {});
        // Only purge blobs no other note still references (trashed notes count: they can come back).
        let filesDeleted = 0;
        if (deps.blob && fileKeys.size > 0) {
          for (const key of fileKeys) {
            // Only purge a blob no other note still embeds — and only on an exact reference.
            const candidates = await deps.storage.query<{ content: string }>(
              "SELECT content FROM memos WHERE instr(content, ?) > 0",
              [key],
            );
            if (candidates.some((row) => embedsFileKey(row.content, key))) continue;
            try {
              await deps.blob.delete(key);
              filesDeleted++;
            } catch {
              // a missing blob must not fail the purge
            }
          }
        }
        await emitChange(c, "note.purged", { id, title: exists.title, version: exists.version }, auth.agentId, {
          files_deleted: filesDeleted,
        });
        return c.json({ ok: true, id, status: "purged", files_deleted: filesDeleted });      }
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
      if (!row) return c.text(errText("page_not_found", 404).body, 404);

      const now = new Date().toISOString();
      const nextVersion = row.version + 1;
      // A delete is a write: it bumps `version` under the same optimistic guard as an edit, so an
      // editor holding the old version gets a 409 instead of saving into a note that moved to the
      // trash behind their back.
      const delRes = await deps.storage.batch([
        {
          sql: "UPDATE memos SET status = 'trashed', deleted_at = ?, last_actor = ?, updated_at = ?, version = ? WHERE id = ? AND version = ? AND status != 'trashed'",
          params: [now, auth.agentId, now, nextVersion, id, row.version],
        },
        {
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at)
                SELECT ?, ?, ?, ?, 'delete', ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND status = 'trashed')
                  AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
          params: [crypto.randomUUID(), id, row.version, row.content, auth.agentId, now, id, nextVersion, id, row.version],
        },
      ]);
      if (batchChanges(delRes[0]) !== 1 && !(await memoStatusApplied(id, "trashed", nextVersion))) {
        return c.text(errText("version_conflict", 409).body, 409);
      }
      await emitChange(c, "note.deleted", { id, title: row.title, version: nextVersion }, auth.agentId, { soft: true });
      return c.json({ ok: true, id, status: "trashed", version: nextVersion, deleted_at: now });
    });

    app.post(`${prefix}/pages/:id/restore`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const id = c.req.param("id");
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status = 'trashed'", [id]);
      if (!row) return c.text(errText("trashed_page_not_found", 404).body, 404);

      const now = new Date().toISOString();
      const nextVersion = row.version + 1;
      // Restoring is a write too: another device that restored (or purged) the same note first
      // wins, and this call reports a conflict rather than double-writing the state.
      const restored = await deps.storage.execute(
        "UPDATE memos SET status = 'normal', deleted_at = NULL, last_actor = ?, updated_at = ?, version = ? WHERE id = ? AND version = ? AND status = 'trashed'",
        [auth.agentId, now, nextVersion, id, row.version],
      );
      if (restored.changes !== 1 && !(await memoStatusApplied(id, "normal", nextVersion))) {
        return c.text(errText("version_conflict", 409).body, 409);
      }
      await safeSyncWikilinkEdges(id, row.content);
      await syncInboundWikilinks(row.title, id).catch(() => 0);
      await emitChange(c, "note.restored", { id, title: row.title, version: nextVersion }, auth.agentId, { via: "restore" });
      return c.json({ ok: true, id, status: "normal", version: nextVersion, updated_at: now });
    });

    // 8. Reindex (skip snapshot when unchanged)
    app.post(`${prefix}/pages/:id/reindex`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status = 'normal'", [id]);
      if (!row) return c.text(errText("page_not_found", 404).body, 404);

      const clean = stripFrontmatter(row.content);
      const nextTitle = extractTitle(clean);
      const nextL0 = extractSummaryL0(clean);
      const nextHeadings = JSON.stringify(extractHeadingsL1(clean));
      const nextTags = JSON.stringify(computeTags(row.tags_json, row.content, clean));

      if (nextTitle === row.title && nextL0 === row.summary_l0 && nextHeadings === row.headings_json && nextTags === row.tags_json) {
        return c.json({ ok: true, id, version: row.version, unchanged: 1 });
      }
      const nextVersion = row.version + 1;
      await deps.storage.execute(
        "UPDATE memos SET title = ?, summary_l0 = ?, headings_json = ?, tags_json = ?, version = ?, updated_at = ? WHERE id = ?",
        [nextTitle, nextL0, nextHeadings, nextTags, nextVersion, new Date().toISOString(), id],
      );
      if (deps.vector) {
        await deps.vector.upsert(id, `${nextTitle}\n${clean}`, { status: "normal" }).catch(() => {});
      }
      return c.json({ ok: true, id, version: nextVersion, unchanged: 0 });
    });

}
