// Note metadata: the optional organise fields and the explicit tag list.
import { extractTags, isJunkTag, normalizeFolder } from "../../lib/note-utils.js";
import { MAX_TAG_LEN, MEMO_STATUSES } from "../constants.js";
type MemoMeta = { folder?: string; pinned?: boolean; status?: "normal" | "archived" };

/**
 * Parse an explicit `tags` array (Manus #1/#2, D-6). Only a real array of strings is accepted:
 * a string is not "one tag", it is a malformed payload, and silently ignoring it made an agent
 * believe it had set tags it had not.
 */
function parseExplicitTags(raw: unknown): { ok: true; tags?: string[] } | { ok: false; code: string } {
  if (raw === undefined) return { ok: true };
  if (!Array.isArray(raw) || !raw.every((t) => typeof t === "string")) return { ok: false, code: "invalid_tags" };
  const tags = [...new Set((raw as string[]).map((t) => t.trim()).filter(Boolean))];
  // A 10 KB "tag" is a payload, not a label: refuse it instead of storing it.
  if (tags.some((tag) => tag.length > MAX_TAG_LEN)) return { ok: false, code: "tag_too_long" };
  return { ok: true, tags };
}

/** The same 200-character ceiling for tags the body itself contributes as hashtags. */
function tagsTooLong(tags: string[]): boolean {
  return tags.some((tag) => tag.length > MAX_TAG_LEN);
}

/**
 * Merge an explicit tag list with the hashtags the body carries. Hashtags are derived from the
 * text, so an explicit list never has to repeat them; an explicit entry is kept even when the
 * body never mentions it (that was the K1 rule carried into PUT/PATCH).
 */
function mergeTags(explicit: string[], content: string): string[] {
  // A colour value or a bare number is refused even when a caller sends it as an explicit tag:
  // the product never shows one as a topic, so accepting it only stored noise for the sidebar.
  return [...new Set([...explicit, ...extractTags(content)].filter((tag) => !isJunkTag(tag)))];
}

/** Validate the optional organisation fields shared by ingest, PUT and PATCH. */
function parseMemoMeta(body: { folder?: unknown; pinned?: unknown; status?: unknown }):
  | ({ ok: true } & MemoMeta)
  | { ok: false; code: string } {
  const out: MemoMeta = {};
  if (body.folder !== undefined) {
    if (typeof body.folder !== "string") return { ok: false, code: "invalid_folder" };
    const folder = normalizeFolder(body.folder);
    if (folder === null) return { ok: false, code: "invalid_folder" };
    out.folder = folder;
  }
  if (body.pinned !== undefined) {
    if (typeof body.pinned === "boolean") out.pinned = body.pinned;
    else if (body.pinned === 0 || body.pinned === 1) out.pinned = body.pinned === 1;
    else return { ok: false, code: "invalid_pinned" };
  }
  if (body.status !== undefined) {
    if (typeof body.status !== "string" || !MEMO_STATUSES.has(body.status)) {
      return { ok: false, code: "invalid_status" };
    }
    out.status = body.status as "normal" | "archived";
  }
  return { ok: true, ...out };
}

export { parseExplicitTags, tagsTooLong, mergeTags, parseMemoMeta };
export type { MemoMeta };
