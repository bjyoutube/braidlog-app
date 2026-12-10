// Pure helpers over ids, keys, filenames and paging cursors.
import { MIME_BY_EXT } from "../constants.js";
function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Does this markdown reference exactly this attachment key?
 *
 * #6: a plain `instr(content, key)` says yes to `.../files/<key>x`, so deleting `report.pdf`
 * looked "in use" while `report.pdf.bak` was the thing actually embedded — and vice versa. The
 * match is anchored on the `/files/` path and must end at a URL boundary.
 */
function embedsFileKey(content: string, key: string): boolean {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`/files/${escaped}(?![A-Za-z0-9._-])`).test(content);
}

/** Keep the stored key URL-safe while preserving the extension `mimeFromKey` needs. */
function safeFilename(raw: string): string {
  const base = (raw.split(/[\\/]/).pop() ?? "").normalize("NFKC");
  // Split the extension first: sanitising the whole name would turn `보고서.pdf` into
  // `_.pdf`, and a key without a known extension is served as application/octet-stream.
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const rawExt = dot > 0 ? base.slice(dot + 1) : "";
  const ext = rawExt.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 10);
  const cleaned =
    stem
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^[._]+/, "")
      .slice(0, 80) || "file";
  return ext ? `${cleaned}.${ext}` : cleaned;
}

/** Escape `%`, `_` and `\` for a SQL `LIKE ... ESCAPE '\'` prefix match. */

function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * SQLite stores `CURRENT_TIMESTAMP`/`datetime()` as `YYYY-MM-DD HH:MM:SS`, while the app writes
 * ISO-8601 (`...T...Z`). Cloudflare D1 hands back the space-separated form, so a cursor built
 * from a live D1 row must parse back — otherwise paging silently restarts at page 1.
 */

const CURSOR_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?$/;

type ParsedCursor =
  | { kind: "keyset"; pinned: number; updatedAt: string; id: string }
  | { kind: "offset"; offset: number };

/**
 * Parse an opaque cursor. Keyset form is `"<pinned>|<updated_at>|<id>"` (the earlier two-part
 * form `"<updated_at>|<id>"` still parses with pinned = 0), and `"off|<n>"` is an offset cursor
 * used by search results, whose relevance order has no stable timestamp key. An invalid cursor
 * falls back to the first page / plain offset.
 */
function parseCursor(raw: string): ParsedCursor | null {
  if (!raw) return null;
  const offsetMatch = /^off\|(\d{1,9})$/.exec(raw);
  if (offsetMatch) return { kind: "offset", offset: Number(offsetMatch[1]) };
  const parts = raw.split("|");
  let pinned = 0;
  let updatedAt = "";
  let id = "";
  if (parts.length === 3) {
    if (!/^[01]$/.test(parts[0])) return null;
    pinned = Number(parts[0]);
    updatedAt = parts[1];
    id = parts[2];
  } else if (parts.length === 2) {
    updatedAt = parts[0];
    id = parts[1];
  } else {
    return null;
  }
  if (!updatedAt || !id || id.length > 200) return null;
  if (!CURSOR_TIMESTAMP_RE.test(updatedAt)) return null;
  return { kind: "keyset", pinned, updatedAt, id };
}

function mimeFromKey(key: string): string {
  const ext = key.includes(".") ? key.slice(key.lastIndexOf(".") + 1).toLowerCase() : "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

/**
 * #7: a restored timestamp must be a real instant in the past. A garbage string, a 1970
echo, or a future date (which would pin the note above every genuinely new one) falls back to
 * the import moment. Values are stored as ISO-8601 like every other write.
 */
function normalizeManifestTimestamp(raw: unknown, fallback: string): string {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  const parsed = Date.parse(raw.trim());
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < Date.UTC(1970, 0, 2)) return fallback;
  if (parsed > Date.now() + 60_000) return fallback;
  return new Date(parsed).toISOString();
}

export { randomHex, embedsFileKey, safeFilename, escapeLike, parseCursor, mimeFromKey, normalizeManifestTimestamp };
export type { ParsedCursor };
