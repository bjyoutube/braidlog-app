// Write-side bookkeeping shared by ingest, PUT, PATCH and import.
import { extractTags, isJunkTag, sha256Hex } from "../../lib/note-utils.js";
import type { AppDeps } from "../types.js";

export function createNoteWriteHelpers(deps: AppDeps) {
  /**
   * K1: hashtags are derived from the body, so deleting `#old` must drop it. Tags that were
   * supplied explicitly (and never appeared as a hashtag) are the caller's, not the body's, so
   * they are carried over.
   */
  function computeTags(prevTagsJson: string, prevContent: string, nextContent: string): string[] {
    let prevTags: string[] = [];
    try {
      const parsed = JSON.parse(prevTagsJson || "[]") as unknown;
      if (Array.isArray(parsed)) prevTags = parsed.filter((t): t is string => typeof t === "string");
    } catch {
      prevTags = [];
    }
    const prevHashtags = new Set(extractTags(prevContent));
    // `isJunkTag` also drops what the old extractor had written into `tags_json`: those entries
    // look explicit now, and without this they would follow the note forever.
    const explicit = prevTags.filter((t) => !prevHashtags.has(t) && !isJunkTag(t));
    return [...new Set([...explicit, ...extractTags(nextContent)])];
  }

  /**
   * Did this request's guarded write actually land?
   *
   * D1 answers a batched statement with `meta.changes`, but in a batch that count can come back 0
   * (or absent) for an UPDATE that applied — verified on the live demo, where a successful PUT
   * reported a conflict. Rather than trust that number alone, a write is confirmed by reading the
   * row back: only the request that won the lock can leave the note at `version` with exactly
   * `content`.
   */
  async function memoWriteApplied(id: string, version: number, content: string): Promise<boolean> {
    const row = await deps.storage.first<{ version: number; content: string }>(
      "SELECT version, content FROM memos WHERE id = ? AND status != 'trashed'",
      [id],
    );
    return Boolean(row) && Number(row!.version) === version && row!.content === content;
  }

  /**
   * Did this request's trash/restore write land?
   *
   * The same D1 caveat the flag shortcuts and the metadata PATCH work around: a batched UPDATE was
   * answered with `changes: 0` while it applied. A delete trusted that count and said 409, so the
   * live workspace showed "다른 곳에서 먼저 수정된 메모입니다" over a note that really had gone to the
   * trash — and the client, believing the conflict, never left the note. Read the row back.
   */
  async function memoStatusApplied(id: string, status: string, version: number): Promise<boolean> {
    const row = await deps.storage.first<{ status: string; version: number }>(
      "SELECT status, version FROM memos WHERE id = ?",
      [id],
    );
    return Boolean(row) && row!.status === status && Number(row!.version) === version;
  }

  /** Keep `ingest_hash` matching the current body after edits; never collide with another note's hash (unique index). */
  async function resolveIngestHash(memoId: string, content: string): Promise<string | null> {
    const hash = await sha256Hex(content);
    const clash = await deps.storage.first<{ id: string }>(
      "SELECT id FROM memos WHERE ingest_hash = ? AND id != ?",
      [hash, memoId],
    );
    return clash ? null : hash;
  }

  return { computeTags, memoWriteApplied, memoStatusApplied, resolveIngestHash };
}
