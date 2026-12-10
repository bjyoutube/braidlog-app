// Static tables and limits. No behaviour lives here, and nothing in this file
// imports back from the layers above it.
const AGENT_GUIDE = [
  "# Braidlog — Team of Agents Guide",
  "1. Read cheap first: GET /api/v1/query?q=...&limit=5 returns 200-char L0 summaries.",
  "2. Layered page read: ?view=summary (L0) -> ?view=outline (L1) -> full (ETag/304).",
  "3. Identity comes from your Bearer token; optional X-Agent-Id must match it.",
  "4. Ingest JSON or compact TOON (`@tag1,tag2|markdown`) via POST /api/v1/ingest.",
  "5. Deduplication: repeated identical ingest content returns existing memo (dedup=1).",
  "6. Edits: PATCH /api/v1/pages/:id/blocks requires expected_version (optimistic lock).",
  "7. Soft-delete by default: DELETE /api/v1/pages/:id trashes note; ?hard=true is admin-only (403 otherwise).",
  "8. Restore anytime: POST /api/v1/pages/:id/restore brings trashed notes back.",
  "9. Semantic fallback: query runs FTS5 -> VectorAdapter -> AI synonym OR expansion.",
  "10. Temporal graph: POST /api/v1/graph/sync with single/multi cardinality & valid_until.",
  "11. MCP endpoint: POST /api/v1/mcp (initialize, tools/list, tools/call).",
  "12. OpenAPI spec: GET /api/v1/openapi.json.",
  "13. Bulk import: POST /api/v1/import (markdown/Obsidian/Notion files; reads `_braidlog/manifest.json` and, as admin, restores folder/pin/status/timestamps/comments; one transaction — all or nothing).",
  "14. Full backup: GET /api/v1/export/obsidian returns a Deflate-compressed ZIP (method 8) with `_braidlog/manifest.json`.",
  "15. Errors follow `ERR|<code>` (e.g. ERR|unauthorized, ERR|version_conflict).",
  "16. Incremental diff: GET /api/v1/pages/:id?since_version=<N> returns only changed_blocks + removed_block_ids.",
  "17. Keyset paging: GET /api/v1/query?cursor=<updated_at>|<id> returns next_cursor (list mode; offset still works).",
  "18. Wikilinks: [[Note Title]] mentions auto-sync `wikilink` graph edges on ingest/PUT/PATCH/import.",
  "19. Compact list: GET /api/v1/query?format=toon works for both search and list mode (?q= optional).",
  "20. Who am I: GET /api/v1/auth/me returns your agent_id + role (read|write|admin).",
  "21. Tokens (admin): GET/POST /api/v1/tokens, PATCH/DELETE /api/v1/tokens/:id; the plaintext `bl_...` token is shown once; the last admin cannot be demoted or revoked.",
  "22. Trash: GET /api/v1/trash lists trashed notes; POST /api/v1/pages/:id/restore restores one; DELETE ?hard=true (admin) purges for good.",
  "23. History: GET /api/v1/pages/:id/history returns memo_snapshots newest first; restore a version with PUT /api/v1/pages/:id + expected_version.",
  "24. Comments: GET/POST /api/v1/pages/:id/comments (write+ to post; author = your token's agent id).",
  "25. Folders & tags: optional `folder` ('work/auction', no '..') on ingest/PUT/PATCH; GET /api/v1/folders lists folders with counts, GET /api/v1/tags lists every tag with its note count (takes the same `status`/`folder`/`actor`/`pinned` scope as /query, so a count equals the list that tag opens).",
  "26. Organise: PATCH /api/v1/pages/:id sets folder/pinned/status; POST .../pin, .../unpin, .../archive, .../unarchive.",
  "27. Scoped lists: GET /api/v1/query?status=normal|archived|all&folder=<path>&actor=<agent_id>&tag=<tag>&pinned=1; pinned notes sort first.",
  "28. Activity: GET /api/v1/activity?limit=50 returns the recent edit/comment timeline (actor, action, memo, version).",
  "29. Token expiry: POST /api/v1/tokens takes expires_in_days (0/null = never); an expired token answers 401 ERR|token_expired.",
  "30. Block edits: PATCH replace covers headings/paragraphs/callouts/code (fence + language kept); table/list replaces answer 400 ERR|unsupported_block_edit — use PUT. PUT/PATCH take an explicit `tags` list and GET /pages/:id returns `tags`.",
  "31. Attachments: DELETE /api/v1/files/<key> answers 409 ERR|file_in_use while a live note embeds it; ?force=true overrides. /import returns skipped_detail. A note takes at most 40 tags (ERR|too_many_tags).",
  "32. Realtime: GET /api/v1/events/stream (SSE, `types=`/`memo_id=` filters, Last-Event-ID replay); admin webhooks at GET/POST /api/v1/webhooks, DELETE /webhooks/:id, POST /webhooks/:id/test (HMAC-SHA256 `X-Braidlog-Signature`).",
  "33. Workspace graph: GET /api/v1/graph?limit=400&history=1 returns every live note and edge for the graph view (?as_of= for one instant).",
  "34. People, not agents: a human signs in with POST /api/v1/auth/login {username, password} and gets a `bl_h_...` session token that behaves like a Bearer token (change-password + logout live under /auth).",
  "35. Share: POST /api/v1/pages/:id/share mints a revocable public token (GET for status, DELETE to revoke); GET /api/v1/public/pages/:token reads that one note with no credential at all.",
].join("\n");

/**
 * Read-only endpoints an anonymous visitor may call **only** when READ_ONLY_DEMO=true.
 * Every write, delete, token/admin and telemetry route stays behind a Bearer token.
 * (`GET /api/v1/files/:key` is public in every mode: attachment keys are immutable UUIDs.)
 * Keep this list in sync with the public demo documented in the READMEs.
 */
const DEMO_PUBLIC_READ_PATHS: RegExp[] = [
  /^\/api(?:\/v1)?\/query$/,
  /^\/api(?:\/v1)?\/folders$/,
  /^\/api(?:\/v1)?\/tags$/,
  /^\/api(?:\/v1)?\/activity$/,
  /^\/api(?:\/v1)?\/pages\/[^/]+$/,
  /^\/api(?:\/v1)?\/pages\/[^/]+\/history$/,
  /^\/api(?:\/v1)?\/pages\/[^/]+\/comments$/,
  /^\/api(?:\/v1)?\/graph\/[^/]+$/,
  /^\/api(?:\/v1)?\/graph$/,
  /^\/api(?:\/v1)?\/export\/obsidian$/,
];

/**
 * Token issuance (`POST /api/v1/tokens`). A fresh token is `bl_` + 32 lowercase hex
 * characters (16 random bytes); only its SHA-256 hash is stored, and the plaintext is
 * returned exactly once. `agent_id` is human-chosen, so it is limited to a safe pattern
 * (letters/digits including Hangul, plus . _ @ : + - and spaces, max 64 chars).
 *
 * The leading character may be any of those too, so a human username that starts with `_ . @ + -`
 * (allowed by `USERNAME_RE`) is also a valid default agent id when an account is created.
 */
const TOKEN_PREFIX = "bl_";
const AGENT_ID_RE = /^[\p{L}\p{N}._@:+-][\p{L}\p{N}._@:+ -]{0,63}$/u;
const TOKEN_ROLES = new Set(["read", "write", "admin"]);
const MAX_COMMENT_BYTES = 393_216;
/** One note may carry at most 40 tags — the same ceiling on ingest, import and edits (Manus #1). */
const MAX_TAGS = 40;
/** A single tag may be at most 200 characters (API and UI both refuse longer ones). */
const MAX_TAG_LEN = 200;

/** Attachment upload limits & safe-key rules. */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Single-note body cap for `POST /ingest` (K3): 1 MiB of Markdown is plenty for a note. */
const MAX_INGEST_BYTES = 1_048_576;
/** `/api/files/<key>` references inside note markdown (used when purging attachments). */
const FILE_REF_RE = /\/api(?:\/v1)?\/files\/([A-Za-z0-9._-]{1,200})/g;
const SAFE_KEY = /^[A-Za-z0-9._-]{1,200}$/;

const INLINE_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "application/pdf",
]);
const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  json: "application/json",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  hwp: "application/x-hwp",
  hwpx: "application/hwp+zip",
  zip: "application/zip",
};

const MEMO_STATUSES = new Set(["normal", "archived"]);

/** A note id restored from `_braidlog/manifest.json` must be URL- and SQL-safe. */
const NOTE_ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;

/** Multipart framing (boundaries, headers) on top of the 10 MB file itself. */
const MULTIPART_OVERHEAD_BYTES = 1_048_576;

export {
  AGENT_GUIDE,
  DEMO_PUBLIC_READ_PATHS,
  TOKEN_PREFIX,
  AGENT_ID_RE,
  TOKEN_ROLES,
  MAX_COMMENT_BYTES,
  MAX_TAGS,
  MAX_TAG_LEN,
  MAX_UPLOAD_BYTES,
  MAX_INGEST_BYTES,
  FILE_REF_RE,
  SAFE_KEY,
  INLINE_MIME,
  MIME_BY_EXT,
  MEMO_STATUSES,
  NOTE_ID_RE,
  MULTIPART_OVERHEAD_BYTES,
};
