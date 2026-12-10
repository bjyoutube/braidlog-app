// Creating a note from Markdown or TOON (`POST /{prefix}/ingest`).
import { MAX_TAGS, MAX_INGEST_BYTES } from "../constants.js";
import { errText } from "../errors.js";
import { readTextWithLimit } from "../http/body.js";
import { tagsTooLong, parseMemoMeta } from "../notes/meta.js";
import { extractHeadingsL1, extractSummaryL0, extractTags, extractTitle, isJunkTag, parseToonPayload, sha256Hex, stripFrontmatter } from "../../lib/note-utils.js";
import type { AppContext } from "../context.js";
import type { MemoMeta } from "../notes/meta.js";
import type { ApiPrefix, App } from "../types.js";

export function registerIngestRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, safeSyncWikilinkEdges, syncInboundWikilinks, authenticate, emitChange } = ctx;

    // 3. Ingest
    app.post(`${prefix}/ingest`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      // K3 + #4: refuse an oversized body before buffering/parsing it — including a chunked one
      // that declares no length at all.
      const readIngest = await readTextWithLimit(c, MAX_INGEST_BYTES).catch(() => null);
      if (!readIngest || !readIngest.ok) {
        return c.text("ERR|ingest_payload_too_large", 413);
      }
      const rawBody = readIngest.text;
      let content = "";
      let explicitTags: string[] = [];
      let meta: MemoMeta = {};
      const actor = auth.agentId; // Always token-derived; never allow TOON/body actor spoofing

      const ct = c.req.header("content-type") ?? "";
      if (ct.includes("application/json")) {
        try {
          const body = JSON.parse(rawBody) as Record<string, unknown>;
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return c.text(errText("invalid_ingest_payload", 400).body, 400);
          }
          if (body.tags !== undefined && (!Array.isArray(body.tags) || !body.tags.every((t) => typeof t === "string"))) {
            return c.text(errText("invalid_tags", 400).body, 400);
          }
          const validatedMeta = parseMemoMeta(body);
          if (!validatedMeta.ok) return c.text(errText(validatedMeta.code, 400).body, 400);
          meta = { folder: validatedMeta.folder, pinned: validatedMeta.pinned, status: validatedMeta.status };
          explicitTags = (body.tags as string[] | undefined) ?? [];
          if (body.toon !== undefined) {
            if (typeof body.toon !== "string") return c.text(errText("invalid_ingest_payload", 400).body, 400);
            const parsed = parseToonPayload(body.toon);
            content = parsed.content;
            explicitTags = [...explicitTags, ...(parsed.tags ?? [])];
          } else {
            if (typeof body.content !== "string") return c.text(errText("invalid_ingest_payload", 400).body, 400);
            content = body.content;
          }
        } catch {
          return c.text(errText("invalid_json", 400).body, 400);
        }
      } else {
        const parsed = parseToonPayload(rawBody);
        content = parsed.content;
        explicitTags = parsed.tags ?? [];
      }

      const cleanContent = stripFrontmatter(content);
      if (!cleanContent) {
        return c.text(errText("empty_content", 400).body, 400);
      }

      const ingestHash = await sha256Hex(cleanContent);
      const existing = await deps.storage.first<{ id: string; version: number; status: string; content: string; tags_json: string }>(
        "SELECT id, version, status, content, tags_json FROM memos WHERE ingest_hash = ?",
        [ingestHash],
      );
      if (existing) {
        // K2: an identical body can still carry new explicit tags; merge them instead of
        // returning a dedup hit that silently drops the caller's tags.
        let tagsApplied = 0;
        let mergedTags: string[] | null = null;
        if (explicitTags.length > 0) {
          const prevTags = JSON.parse(existing.tags_json || "[]") as string[];
          mergedTags = [...new Set([...prevTags, ...explicitTags].filter((tag) => !isJunkTag(tag)))];
          // #1/D-6: a re-ingest that adds tags to an existing note obeys the same 40-tag ceiling
          // as a fresh ingest, instead of quietly growing past it through the dedup path.
          if (mergedTags.length > MAX_TAGS) return c.text(errText("too_many_tags", 400).body, 400);
          if (mergedTags.length !== prevTags.length) {
            await deps.storage.execute("UPDATE memos SET tags_json = ? WHERE id = ?", [JSON.stringify(mergedTags), existing.id]);
            tagsApplied = 1;
          }
        }
        const tagPatch = tagsApplied ? { tags_applied: 1 } : {};
        if (existing.status === "trashed") {
          await deps.storage.execute(
            "UPDATE memos SET status = 'normal', deleted_at = NULL, last_actor = ?, updated_at = ? WHERE id = ?",
            [actor, new Date().toISOString(), existing.id],
          );
          await safeSyncWikilinkEdges(existing.id, existing.content);
          await syncInboundWikilinks(extractTitle(existing.content), existing.id).catch(() => 0);
          await emitChange(c, "note.restored", { id: existing.id, title: extractTitle(existing.content), version: existing.version }, actor, {
            via: "ingest_dedup_restore",
          });
          return c.json({ ok: true, id: existing.id, version: existing.version, dedup: 1, restored: 1, ...tagPatch });
        }
        // Keep the graph honest even when dedup short-circuits the insert.
        await safeSyncWikilinkEdges(existing.id, existing.content);
        return c.json({ ok: true, id: existing.id, version: existing.version, dedup: 1, ...tagPatch });
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const title = extractTitle(cleanContent);
      const summaryL0 = extractSummaryL0(cleanContent);
      const headings = extractHeadingsL1(cleanContent);
      const tags = [...new Set([...explicitTags, ...extractTags(cleanContent)])];
      if (tagsTooLong(tags)) return c.text(errText("tag_too_long", 400).body, 400);
      if (tags.length > MAX_TAGS) {
        return c.text(errText("too_many_tags", 400).body, 400);
      }

      try {
        await deps.storage.execute(
          `INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, ingest_hash, created_at, updated_at, folder, pinned)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            cleanContent,
            title,
            summaryL0,
            JSON.stringify(headings),
            JSON.stringify(tags),
            actor,
            meta.status ?? "normal",
            ingestHash,
            now,
            now,
            meta.folder ?? "",
            meta.pinned ? 1 : 0,
          ],
        );
      } catch {
        const race = await deps.storage.first<{ id: string; version: number }>(
          "SELECT id, version FROM memos WHERE ingest_hash = ?",
          [ingestHash],
        );
        if (race) return c.json({ ok: true, id: race.id, version: race.version, dedup: 1 });
        return c.text(errText("ingest_failed", 500).body, 500);
      }

      if (deps.vector) {
        await deps.vector.upsert(id, `${title}\n${summaryL0}\n${cleanContent.slice(0, 2000)}`, { title }).catch(() => {});
      }
      await safeSyncWikilinkEdges(id, cleanContent);
      // A source written before this note existed gains its inbound edge now.
      await syncInboundWikilinks(title, id).catch(() => 0);
      await emitChange(c, "note.created", { id, title, version: 1 }, actor, { folder: meta.folder ?? "", tags });
      return c.json({ ok: true, id, version: 1, dedup: 0 }, 201);
    });

}
