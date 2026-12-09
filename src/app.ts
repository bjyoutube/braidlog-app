import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { AiAdapter, StatementSpec, StorageAdapter, VectorAdapter } from "./storage/adapter.js";
import type { BlobAdapter } from "./storage/blob-adapter.js";
import {
  blocksToMarkdown,
  buildZip,
  classifyActor,
  diffBlocks,
  extractFrontmatterTags,
  extractHeadingsL1,
  extractSummaryL0,
  extractTags,
  extractTitle,
  extractWikilinks,
  humanActorSet,
  isJunkTag,
  markdownToBlocks,
  normalizeFolder,
  parseToonPayload,
  publicBlocks,
  replaceCodeBlockText,
  sanitizeZipEntryName,
  sha256Hex,
  stripFrontmatter,
  wikilinkKey,
  ZipLimitError,
  ZIP_LIMITS,
} from "./lib/note-utils.js";
import { parseFieldsParam, projectFields, reciprocalRankFusion, trimToTokenBudget } from "./lib/search.js";
import {
  CHANGE_EVENT_TYPES,
  changeFeed,
  isAllowedWebhookUrl,
  SubscriberLimitError,
  webhookSignature,
  type ChangeEvent,
  type ChangeEventType,
} from "./lib/change-feed.js";
import {
  DUMMY_PASSWORD_RECORD,
  HUMAN_SESSION_DAYS,
  HUMAN_TOKEN_PREFIX,
  USERNAME_RE,
  createLoginThrottle,
  hashPassword,
  normalizeUsername,
  passwordProblem,
  randomHex as humanRandomHex,
  verifyPassword,
  type LoginThrottle,
  type PasswordRecord,
} from "./lib/human-auth.js";

export interface AppDeps {
  storage: StorageAdapter;
  vector?: VectorAdapter;
  ai?: AiAdapter;
  /** Optional attachment storage (R2 on Tier 1, local disk on Tier 2). */
  blob?: BlobAdapter;
  buildSha?: string;
  deployedAt?: string;
  readOnlyDemo?: boolean;
  /** Optional static token map for single-owner/dev mode when agent_tokens table is empty. */
  bootstrapTokens?: Record<string, { agentId: string; role: "read" | "write" | "admin" }>;
  /** P1-4 knobs for the AI query-expansion cache (defaults: 200 entries / 1h TTL / 200 per UTC day). */
  aiExpansionCacheMax?: number;
  aiExpansionCacheTtlMs?: number;
  aiExpansionDailyCap?: number;
  /**
   * Allow webhook targets on loopback/private addresses. Only a test harness should set this:
   * in production a webhook URL is an outbound request the server makes on an admin's behalf.
   */
  allowPrivateWebhookTargets?: boolean;
  /**
   * Create the human sign-in tables on first use. Set by the Worker when the deploy token cannot
   * run `wrangler d1 migrations apply`; Node deployments already have the tables.
   */
  ensureHumanSchema?: () => Promise<void>;
  /**
   * Extra ids to treat as people (`HUMAN_ACTORS`, comma-separated or already split). Generic
   * words (`human`, `owner`, `admin`, `user`, `web`, `ui`) are always included; anyone who signs
   * in is added at runtime, so this is only for pre-seeding a deployment.
   */
  humanActors?: string | readonly string[];
  /**
   * Trust `X-Forwarded-For` / `X-Real-IP` when there is no `CF-Connecting-IP`.
   *
   * Only a deployment behind its own proxy (the Node server, a self-hosted edge) may set this:
   * otherwise any caller can pick the address the login throttle counts against itself.
   */
  trustProxy?: boolean;
  /**
   * The login-guessing guard, shared by every request. The default is one process-wide instance:
   * building it inside `createSupernoteApp()` gave every Worker request (and every test app) its
   * own empty map, which is no guard at all against a burst.
   */
  loginThrottle?: LoginThrottle;
}

interface MemoRow {
  id: string;
  content: string;
  title: string;
  summary_l0: string;
  headings_json: string;
  tags_json: string;
  version: number;
  last_actor: string;
  status: string;
  folder: string;
  pinned: number;
  ingest_hash: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  // Persistent per-memo AI insight (migration 0007). Absent on a database that has not run it.
  insight_md?: string | null;
  insight_version?: number | null;
  insight_updated_at?: string | null;
}

interface AuthIdentity {
  agentId: string;
  role: "read" | "write" | "admin";
  /** Set when the caller signed in as a person; absent for an agent token. */
  username?: string;
  kind?: "agent" | "human";
  /** The human_sessions row behind this request, so logout/change-password can target it. */
  sessionId?: string;
}

type Variables = {
  auth: AuthIdentity;
};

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

function errText(code: string, status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 503) {
  return { body: `ERR|${code}`, status };
}

/**
 * Rows touched by one statement of `storage.batch()`. Both adapters answer a write with the
 * affected-row count (`{ changes }`) and a SELECT with its rows, so a batch can carry the
 * optimistic-lock UPDATE and its conditional snapshot INSERT and still report a 409.
 */
function batchChanges(entry: unknown): number {
  if (entry && typeof entry === "object" && "changes" in (entry as Record<string, unknown>)) {
    const n = (entry as { changes?: unknown }).changes;
    return typeof n === "number" ? n : 0;
  }
  return Array.isArray(entry) ? entry.length : 0;
}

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

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function isDemoPublicRead(method: string, path: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  return DEMO_PUBLIC_READ_PATHS.some((re) => re.test(path));
}

/** Attachment upload limits & safe-key rules. */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Single-note body cap for `POST /ingest` (K3): 1 MiB of Markdown is plenty for a note. */
const MAX_INGEST_BYTES = 1_048_576;
/** `/api/files/<key>` references inside note markdown (used when purging attachments). */
const FILE_REF_RE = /\/api(?:\/v1)?\/files\/([A-Za-z0-9._-]{1,200})/g;
const SAFE_KEY = /^[A-Za-z0-9._-]{1,200}$/;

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

/** The minimum a JSON body reader needs from a Hono context. */
type JsonBodyContext = {
  req: {
    header: (name: string) => string | undefined;
    text: () => Promise<string>;
    raw?: { body?: unknown };
  };
};

/**
 * Read a request body without ever buffering more than `maxBytes`.
 *
 * A declared `Content-Length` is checked first. When a request is chunked there is no length to
 * check, so the stream itself is counted chunk by chunk and cancelled the moment it crosses the
 * cap (audit D-3 / #4): a 1 GiB body therefore costs a few kilobytes, not a Worker's whole memory.
 * The decoded length is re-checked afterwards because `Content-Length` can lie.
 */
async function readTextWithLimit(
  c: JsonBodyContext,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; tooLarge: true }> {
  const declaredRaw = c.req.header("content-length");
  if (declaredRaw !== undefined && declaredRaw !== "") {
    const declared = Number(declaredRaw);
    if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, tooLarge: true };
  }
  const body = c.req.raw?.body as ReadableStream<Uint8Array> | null | undefined;
  if (declaredRaw === undefined && body) {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, tooLarge: true };
        }
        chunks.push(value);
      }
    } catch {
      throw new Error("body_read_failed");
    }
    const buf = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      buf.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, text: new TextDecoder().decode(buf) };
  }
  const raw = await c.req.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) return { ok: false, tooLarge: true };
  return { ok: true, text: raw };
}

/**
 * Read a JSON body with the same 1 MiB ceiling `POST /ingest` enforces. The capped reader above
 * keeps a chunked body from being buffered whole before the size is known.
 */
async function readJsonBody(
  c: JsonBodyContext,
  maxBytes: number,
): Promise<{ tooLarge: boolean; value: unknown }> {
  const read = await readTextWithLimit(c, maxBytes).catch(() => null);
  if (!read) return { tooLarge: false, value: null };
  if (!read.ok) return { tooLarge: true, value: null };
  try {
    return { tooLarge: false, value: JSON.parse(read.text) };
  } catch {
    return { tooLarge: false, value: null };
  }
}

const MEMO_STATUSES = new Set(["normal", "archived"]);

/** Process-wide password-guessing guard (see `AppDeps.loginThrottle`). */
const sharedLoginThrottle = createLoginThrottle();

/**
 * People known to `human_users`, cached per storage instance for a minute.
 *
 * Kept here (not on a mutable set inside the app) so a signed-in person's agent id is read from
 * the database that owns the account: adding it at sign-in made every later agent token with the
 * same agent id read as human on a long-lived Node server.
 */
const HUMAN_ACTOR_CACHE_MS = 60_000;
const humanActorIdsByStorage = new WeakMap<object, { ids: Set<string>; at: number }>();

/** A note id restored from `_braidlog/manifest.json` must be URL- and SQL-safe. */
const NOTE_ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;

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

/** Multipart framing (boundaries, headers) on top of the 10 MB file itself. */
const MULTIPART_OVERHEAD_BYTES = 1_048_576;

type UploadContext = {
  req: {
    header: (name: string) => string | undefined;
    raw: Request;
    formData: () => Promise<FormData>;
  };
};

/**
 * Read a multipart upload while counting bytes as they arrive (audit M6). A chunked request
 * carries no `Content-Length`, so `c.req.formData()` would buffer the whole body — including
 * 500 MB of it — before the 10 MB check could run. This wrapper aborts the stream as soon as
 * the cap is crossed, so the memory cost stays bounded.
 */
async function readFormDataCapped(
  c: UploadContext,
  maxBytes: number,
): Promise<{ form: FormData | null; tooLarge: boolean; invalid: boolean }> {
  const cap = maxBytes + MULTIPART_OVERHEAD_BYTES;
  const source = c.req.raw?.body;
  if (!source) {
    try {
      return { form: await c.req.formData(), tooLarge: false, invalid: false };
    } catch {
      return { form: null, tooLarge: false, invalid: true };
    }
  }
  let total = 0;
  let overflow = false;
  const reader = source.getReader();
  const counted = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      total += value.byteLength;
      if (total > cap) {
        overflow = true;
        await reader.cancel().catch(() => undefined);
        controller.error(new Error("payload_too_large"));
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  const headers = new Headers();
  const contentType = c.req.header("content-type");
  if (contentType) headers.set("content-type", contentType);
  try {
    const replay = new Request("http://localhost/upload", {
      method: "POST",
      headers,
      body: counted,
      duplex: "half",
    } as RequestInit);
    return { form: await replay.formData(), tooLarge: false, invalid: false };
  } catch {
    return { form: null, tooLarge: overflow, invalid: !overflow };
  }
}

/**
 * Response hardening (audit L7). Inline styles are needed by the React UI and the Google Fonts
 * stylesheet is imported from `themes.css`; everything else stays same-origin, and
 * `Referrer-Policy: no-referrer` keeps note URLs from leaking to external images and links.
 */
/**
 * The inline theme bootstrap in `web/index.html`, allowed by its exact hash.
 *
 * `script-src 'self'` blocks inline scripts, which is the point — but the tiny script that sets
 * `data-theme` before the bundle loads has to run inline or the first paint flashes white. A hash
 * allowlists that one script and nothing else; the contract suite recomputes the hash from
 * `web/index.html` and fails if the two ever drift apart.
 */
export const THEME_BOOTSTRAP_CSP_HASH = "sha256-LBg3A12z2UcqBxuJBtmupdWTGcWv3OHEiMCANJdx7mk=";

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // `wasm-unsafe-eval` lets the PDF/Hangul renderers compile their own WASM; without it the
  // browser refuses WebAssembly.compile and the viewer cannot start (C1).
  `script-src 'self' 'wasm-unsafe-eval' '${THEME_BOOTSTRAP_CSP_HASH}'`,
  // themes.css imports Pretendard from jsDelivr and Commissioner/JetBrains Mono from Google Fonts.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net",
  "font-src 'self' data: https://fonts.gstatic.com https://cdn.jsdelivr.net",
  "img-src 'self' data: https: blob:",
  "media-src 'self' https: blob:",
  // File Viewer renderers fetch their worker/WASM assets from the same origin and run workers
  // from blob: URLs; a PDF may be opened from a blob: URL on the viewer-test page.
  "connect-src 'self' blob:",
  "worker-src 'self' blob: data:",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Attach the security headers to a response without touching its body or status. */
export function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  if (!headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "no-referrer");
  // L4: every response says it must not be sniffed into a different content type, so a
  // mislabelled upload can never be executed as HTML/JS by a browser.
  if (!headers.has("X-Content-Type-Options")) headers.set("X-Content-Type-Options", "nosniff");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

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

export function createSupernoteApp(deps: AppDeps) {
  const app = new OpenAPIHono<{ Variables: Variables }>();

  // C3: whose voice a note or comment is. The generic owner words plus this deployment's own
  // `HUMAN_ACTORS`; people with a `human_users` row are read from the database, per storage.
  const baseHumanActors = humanActorSet(deps.humanActors);
  const forgetHumanActorCache = () => {
    humanActorIdsByStorage.delete(deps.storage);
  };
  async function humanActorIds(): Promise<Set<string>> {
    const now = Date.now();
    const cached = humanActorIdsByStorage.get(deps.storage);
    if (cached && now - cached.at < HUMAN_ACTOR_CACHE_MS) return cached.ids;
    try {
      const rows = await deps.storage.query<{ agent_id: string }>("SELECT agent_id FROM human_users");
      const ids = new Set(
        rows.map((row) => String(row.agent_id ?? "").trim().toLowerCase()).filter(Boolean),
      );
      humanActorIdsByStorage.set(deps.storage, { ids, at: now });
      return ids;
    } catch {
      // pre-0005 schema: only the configured names count as people.
      const ids = cached?.ids ?? new Set<string>();
      humanActorIdsByStorage.set(deps.storage, { ids, at: now });
      return ids;
    }
  }
  /** The actor set for one classification: configured people plus everyone with a human login. */
  async function actorSet(): Promise<Set<string>> {
    return new Set([...baseHumanActors, ...(await humanActorIds())]);
  }

  // Every response (API, SPA fallback, static files served by the Node adapter) carries the
  // policy and the no-referrer header. Worker assets are wrapped in `worker.ts`.
  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
  });

  // A thrown storage/internal exception must still answer in the documented wire format
  // instead of Hono's plain-text "Internal Server Error" (audit N2).
  app.onError((err, c) => {
    console.error("braidlog internal error", err);
    if (c.req.path.startsWith("/api")) {
      return c.json({ ok: false, error: "ERR|internal_error" }, 500);
    }
    return c.text("ERR|internal_error", 500);
  });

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

  // --- P1-4 AI query-expansion cache (in-memory, per isolate) + per-UTC-day cost cap ---
  const expansionCacheMax = deps.aiExpansionCacheMax ?? 200;
  const expansionCacheTtlMs = deps.aiExpansionCacheTtlMs ?? 3_600_000;
  const expansionDailyCap = deps.aiExpansionDailyCap ?? 200;
  const expansionCache = new Map<string, { keywords: string[]; expiresAt: number }>();
  let expansionDay = new Date().toISOString().slice(0, 10);
  let expansionCountToday = 0;

  async function expandQueryCached(
    rawQuery: string,
  ): Promise<{ keywords: string[]; source: "cache" | "ai" | "capped"; used_today: number; daily_cap: number }> {
    const key = rawQuery.toLowerCase().replace(/\s+/g, " ").trim();
    const now = Date.now();
    const cached = expansionCache.get(key);
    if (cached) {
      if (cached.expiresAt > now) {
        return { keywords: cached.keywords, source: "cache", used_today: expansionCountToday, daily_cap: expansionDailyCap };
      }
      expansionCache.delete(key);
    }
    const today = new Date().toISOString().slice(0, 10);
    if (today !== expansionDay) {
      expansionDay = today;
      expansionCountToday = 0;
    }
    if (expansionCountToday >= expansionDailyCap) {
      // Miss floods must not run up AI costs: serve the plain keyword result instead.
      return { keywords: [], source: "capped", used_today: expansionCountToday, daily_cap: expansionDailyCap };
    }
    expansionCountToday++;
    const keywords = deps.ai ? await deps.ai.expandQuery(rawQuery).catch(() => []) : [];
    if (expansionCache.size >= expansionCacheMax) {
      for (const [k, v] of expansionCache) {
        if (v.expiresAt <= now) expansionCache.delete(k);
      }
      while (expansionCache.size >= expansionCacheMax) {
        const oldest = expansionCache.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        expansionCache.delete(oldest);
      }
    }
    expansionCache.set(key, { keywords, expiresAt: now + expansionCacheTtlMs });
    return { keywords, source: "ai", used_today: expansionCountToday, daily_cap: expansionDailyCap };
  }

  // Per-agent byte telemetry middleware for /api/* and /api/v1/*
  app.use("/api/*", async (c, next) => {
    const reqBytes = Number(c.req.header("content-length") ?? 0);
    await next();
    const path = c.req.path;
    if (path.endsWith("/health") || path.endsWith("/openapi.json")) return;
    const auth = c.get("auth") as AuthIdentity | undefined;
    if (!auth) {
      // Public reads (notably `GET /files/:key`) never call `authenticate` in their handler,
      // so when a caller does present a token, resolve it here to bill the bytes to them.
      const bearer = (c.req.header("authorization") ?? "").startsWith("Bearer ");
      if (!bearer) return;
      const authErr = await authenticate(c, false);
      if (authErr) return;
    }
    const identity = (c.get("auth") as AuthIdentity | undefined) ?? auth;
    if (!identity) return;
    if (deps.readOnlyDemo) return;
    const agentId = identity.agentId;
    const resBytes = path.includes("/files/") || path.endsWith("/events/stream")
      ? // Attachments and an SSE stream never finish as a body to read: cloning one to count its
        // bytes would wait forever on the stream and hold the response back (the stream's own
        // header is enough).
        Number(c.res.headers.get("content-length") ?? 0) || 0
      : await (async () => {
          const cloned = c.res.clone();
          const resText = await cloned.text().catch(() => "");
          return new TextEncoder().encode(resText).byteLength;
        })();
    const record = (async () => {
      try {
        await deps.storage.execute(
          `INSERT INTO agent_api_stats (agent_id, endpoint, method, status, req_bytes, res_bytes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [agentId, path, c.req.method, c.res.status, reqBytes, resBytes, new Date().toISOString()],
        );
      } catch {
        // telemetry must never break API responses
      }
    })();
    // On Workers, keep the response flusher from waiting on a stats row.
    try {
      const ctx = c.executionCtx;
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(record);
        return;
      }
    } catch {
      // Node has no execution context; fall through and await the write.
    }
    await record;
  });

  // --- Human sign-in (username + password), alongside the agent token model ------------------
  // One guard for the whole process, so a Worker's per-request app instance cannot start each
  // request with an empty map (see `AppDeps.loginThrottle`).
  const loginThrottle = deps.loginThrottle ?? sharedLoginThrottle;

  interface HumanUserRow extends PasswordRecord {
    username: string;
    agent_id: string;
    role: "read" | "write" | "admin";
    created_at: string;
    updated_at: string;
    password_changed_at: string | null;
  }

  // A pre-0005 database has no human tables: the routes answer 503 instead of throwing, so an
  // agent-only deployment keeps working until the migration is applied.
  async function ensureExtraTables(): Promise<Response | null> {
    if (!deps.ensureHumanSchema) return null;
    try {
      await deps.ensureHumanSchema();
      return null;
    } catch {
      return new Response("ERR|human_auth_unavailable", { status: 503 });
    }
  }

  async function findHumanUser(username: string): Promise<HumanUserRow | null> {
    return deps.storage.first<HumanUserRow>(
      "SELECT username, agent_id, role, algo, iterations, salt, password_hash, created_at, updated_at, password_changed_at FROM human_users WHERE username = ?",
      [username],
    );
  }

  async function humanSessionFor(
    token: string,
    hash: string,
  ): Promise<{ auth: AuthIdentity } | { expired: true } | null> {
    if (!token.startsWith(HUMAN_TOKEN_PREFIX)) return null;
    let row: { id: string; username: string; expires_at: string | null; agent_id: string; role: "read" | "write" | "admin" } | null;
    try {
      row = await deps.storage.first(
        `SELECT s.id, s.username, s.expires_at, u.agent_id, u.role
           FROM human_sessions s JOIN human_users u ON u.username = s.username
          WHERE s.token_hash = ?`,
        [hash],
      );
    } catch {
      return null; // no human tables yet
    }
    if (!row) return null;
    // A session must carry a real expiry: a NULL or unreadable `expires_at` is not "never
    // expires", it is a row we cannot judge, and it is refused rather than trusted.
    const expiresAt = row.expires_at ? Date.parse(row.expires_at) : Number.NaN;
    if (!Number.isFinite(expiresAt)) return { expired: true };
    if (expiresAt <= Date.now()) return { expired: true };
    return {
      auth: { agentId: row.agent_id, role: row.role, username: row.username, kind: "human", sessionId: row.id },
    };
  }

  async function issueHumanSession(username: string): Promise<{ token: string; id: string; expires_at: string }> {
    const token = `${HUMAN_TOKEN_PREFIX}${humanRandomHex(24)}`;
    const id = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + HUMAN_SESSION_DAYS * 86_400_000).toISOString();
    await deps.storage.execute(
      "INSERT INTO human_sessions (id, username, token_hash, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)",
      [id, username, await sha256Hex(token), now.toISOString(), expiresAt, now.toISOString()],
    );
    // A person just signed in: their agent id is a person's voice from now on.
    forgetHumanActorCache();
    return { token, id, expires_at: expiresAt };
  }

  // Auth middleware for protected routes
  async function authenticate(
    c: {
      req: { header: (k: string) => string | undefined; method: string; path: string };
      set: (k: "auth", v: AuthIdentity) => void;
    },
    needWrite = false,
  ): Promise<Response | null> {
    if (deps.readOnlyDemo && needWrite) {
      return new Response("ERR|demo_read_only", { status: 403 });
    }
    const rawAuth = c.req.header("authorization") ?? "";
    const token = rawAuth.startsWith("Bearer ") ? rawAuth.slice(7).trim() : "";
    if (!token) {
      // READ_ONLY_DEMO only: let anonymous visitors (and agents) read public data
      // with a synthetic read-only identity. Never in a normal deployment.
      if (deps.readOnlyDemo && !needWrite && isDemoPublicRead(c.req.method, c.req.path)) {
        c.set("auth", { agentId: "demo-visitor", role: "read" });
        return null;
      }
      return new Response("ERR|unauthorized", { status: 401 });
    }
    const headerActor = c.req.header("x-agent-id")?.trim();
    if (deps.bootstrapTokens && Object.hasOwn(deps.bootstrapTokens, token)) {
      const entry = deps.bootstrapTokens[token];
      if (needWrite && entry.role === "read") {
        return new Response("ERR|forbidden_read_only_token", { status: 403 });
      }
      // Security: always derive identity from the verified token, never trust spoofable X-Agent-Id
      if (headerActor && headerActor !== entry.agentId) {
        return new Response("ERR|agent_id_mismatch", { status: 403 });
      }
      c.set("auth", { agentId: entry.agentId, role: entry.role });
      return null;
    }
    const hash = await sha256Hex(token);
    // Two tables hold tokens and the prefix says which one to ask: a person's session token is
    // `bl_h_...`, an agent token never is. The old code asked `agent_tokens` first and only then
    // `human_sessions`, so every signed-in person paid two sequential D1 round trips (the staging
    // DB is a continent away from the edge — that is ~75ms each) before the route even started.
    const isHumanToken = token.startsWith(HUMAN_TOKEN_PREFIX);
    const row = isHumanToken
      ? null
      : await deps.storage.first<{ agent_id: string; role: "read" | "write" | "admin"; expires_at: string | null }>(
          "SELECT agent_id, role, expires_at FROM agent_tokens WHERE token_hash = ?",
          [hash],
        );
    if (!row) {
      // A person who logged in with a password carries a `bl_h_...` session token instead of an
      // agent token. It grants the same identity shape, resolved from human_sessions.
      const human = await humanSessionFor(token, hash);
      if (human && "expired" in human) {
        return new Response("ERR|token_expired", { status: 401 });
      }
      if (human) {
        if (needWrite && human.auth.role === "read") {
          return new Response("ERR|forbidden_read_only_token", { status: 403 });
        }
        if (headerActor && headerActor !== human.auth.agentId) {
          return new Response("ERR|agent_id_mismatch", { status: 403 });
        }
        c.set("auth", human.auth);
        // Whose voice this is comes from `human_users` (see `actorSet`), never from a mutable
        // set that a request can add to: an agent token with the same agent id must stay an agent.
        return null;
      }
      return new Response("ERR|unauthorized", { status: 401 });
    }
    // An expired token is refused before any role check, with its own code so the caller
    // knows to ask for a fresh one instead of hunting for a typo.
    if (row.expires_at) {
      const expiresAt = Date.parse(row.expires_at);
      if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) {
        return new Response("ERR|token_expired", { status: 401 });
      }
    }
    if (needWrite && row.role === "read") {
      return new Response("ERR|forbidden_read_only_token", { status: 403 });
    }
    if (headerActor && headerActor !== row.agent_id) {
      return new Response("ERR|agent_id_mismatch", { status: 403 });
    }
    c.set("auth", { agentId: row.agent_id, role: row.role });
    return null;
  }

  /**
   * R2: the public demo read token is published in the bundle, so it is anonymous in effect.
   * Deleted notes (`/trash`) and byte telemetry (`/agent/stats`) stay with the real owner: a
   * demo visitor — or a caller with no token at all — gets `403 ERR|forbidden`.
   */
  function demoPrivateReadDenied(
    c: { text: (body: string, status: 403) => Response },
    auth: AuthIdentity | undefined,
  ): Response | null {
    if (!deps.readOnlyDemo) return null;
    if (!auth || auth.agentId === "demo-visitor") return c.text(errText("forbidden", 403).body, 403);
    return null;
  }

  /**
   * R3: count only admins that can still authenticate. An expired admin token cannot unlock the
   * workspace, so it must never stand in for the last live admin.
   */
  function tokenIsLive(expiresAt: string | null): boolean {
    if (!expiresAt) return true;
    const parsed = Date.parse(expiresAt);
    return !Number.isFinite(parsed) || parsed > Date.now();
  }

  async function countLiveAdmins(nowIso: string): Promise<number> {
    const admins = await deps.storage.first<{ c: number }>(
      "SELECT COUNT(*) AS c FROM agent_tokens WHERE role = 'admin' AND (expires_at IS NULL OR expires_at > ?)",
      [nowIso],
    );
    return admins?.c ?? 0;
  }

  // --- Real-time notifications: SSE fan-out + signed webhook delivery (Roadmap B3) ---
  /** Run work after the response where the runtime supports it (Workers `waitUntil`). */
  function background(c: unknown, work: Promise<unknown>): void {
    const run = work.catch(() => undefined);
    try {
      const ctx = (c as { executionCtx?: { waitUntil?: (p: Promise<unknown>) => void } }).executionCtx;
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(run);
        return;
      }
    } catch {
      // Hono throws when there is no execution context (Node); fall through.
    }
    void run;
  }

  async function deliverToWebhooks(event: ChangeEvent): Promise<void> {
    if (deps.readOnlyDemo) return;
    let hooks: Array<{ id: string; url: string; events: string; secret: string }>;
    try {
      hooks = await deps.storage.query(
        "SELECT id, url, events, secret FROM webhooks WHERE active = 1 ORDER BY created_at ASC",
      );
    } catch {
      return; // no webhook table (pre-0004 schema)
    }
    const body = JSON.stringify(event);
    await Promise.all(
      hooks.map(async (hook) => {
        let types: string[] = [];
        try {
          const parsed = JSON.parse(hook.events || "[]") as unknown;
          if (Array.isArray(parsed)) types = parsed.filter((t): t is string => typeof t === "string");
        } catch {
          types = [];
        }
        if (types.length > 0 && !types.includes(event.type)) return;
        if (!isAllowedWebhookUrl(hook.url, deps.allowPrivateWebhookTargets)) return;
        let status = 0;
        let error: string | null = null;
        try {
          const signature = await webhookSignature(hook.secret, body);
          const res = await fetch(hook.url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "User-Agent": "Braidlog-Webhook/2.0",
              "X-Braidlog-Event": event.type,
              "X-Braidlog-Delivery": event.id,
              "X-Braidlog-Signature": `sha256=${signature}`,
            },
            body,
            // A redirect could point anywhere (including `127.0.0.1`): the URL was vetted, so a
            // 3xx is reported as a failed delivery instead of being followed somewhere else.
            redirect: "manual",
            signal: AbortSignal.timeout(5_000),
          });
          status = res.status;
          // Drain so the connection can be reused instead of leaking a body.
          await res.text().catch(() => "");
          if (!res.ok) error = `http_${res.status}`;
        } catch (err) {
          error = err instanceof Error ? err.name : "fetch_failed";
        }
        try {
          await deps.storage.execute(
            "UPDATE webhooks SET last_status = ?, last_delivery_at = ?, last_error = ? WHERE id = ?",
            [status, new Date().toISOString(), error, hook.id],
          );
        } catch {
          // delivery bookkeeping must never fail the write that caused it
        }
      }),
    );
  }

  /**
   * Announce one change to both transports. The write is already committed when this runs; a
   * notification failure must never turn a 200 into an error, so delivery is backgrounded.
   */
  async function emitChange(
    c: unknown,
    type: ChangeEventType,
    memo: { id: string; title?: string; version?: number | null },
    actor: string,
    data?: Record<string, unknown>,
  ): Promise<ChangeEvent> {
    const event: ChangeEvent = {
      id: crypto.randomUUID(),
      type,
      memo_id: memo.id,
      version: memo.version ?? null,
      actor,
      at: new Date().toISOString(),
      ...(memo.title ? { title: memo.title } : {}),
      ...(data ? { data } : {}),
    };
    changeFeed.publish(event);
    background(c, deliverToWebhooks(event));
    return event;
  }

  // --- Weak ETag / 304 conditional responses for list surfaces ---
  function weakEtagOf(text: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= ch ^ ((i & 0xff) << 8);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    const hashHex = (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
    return `W/"${text.length.toString(16)}-${hashHex}"`;
  }

  function respondJsonWithEtag(c: Context, body: unknown): Response {
    const text = JSON.stringify(body);
    const etag = weakEtagOf(text);
    const normEtag = etag.replace(/^W\//i, "").toLowerCase();
    const inm = c.req.header("if-none-match") ?? "";
    const hit =
      inm.length > 0 &&
      inm
        .split(",")
        .map((s) => s.trim().replace(/^W\//i, "").toLowerCase())
        .some((s) => s === "*" || s === normEtag);
    if (hit) {
      return c.body(null, 304, { ETag: etag, "Cache-Control": "no-cache", Vary: "Authorization" });
    }
    return c.body(text, 200, {
      ETag: etag,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-cache",
      Vary: "Authorization",
    });
  }

  /**
   * Apply a caller's projection (`fields=a,b`) and token budget (`max_tokens=800`) to a page of
   * rows. Tokenomics v2: an agent that only needs `id,title` should not pay for summaries, and a
   * caller with a fixed context window gets the top rows plus `truncated: true` instead of a
   * payload it has to cut itself.
   */
  function shapePage(c: Context, rows: Array<Record<string, unknown>>): {
    items: Array<Record<string, unknown>>;
    truncated: boolean;
    estimated_tokens: number;
  } {
    const fields = parseFieldsParam(c.req.query("fields"));
    const projected = fields ? projectFields(rows, fields) : rows;
    const rawMax = Number(c.req.query("max_tokens"));
    const budget = trimToTokenBudget(projected, Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 0);
    return { items: budget.items, truncated: budget.truncated, estimated_tokens: budget.estimated_tokens };
  }

  /**
   * Add the insight columns on first use.
   *
   * `wrangler d1 migrations apply` needs the D1 permission, which a deploy-only token does not
   * have; the Worker adds these columns itself the first time an insight is stored (the same
   * on-demand pattern as the human-auth tables). Every statement is idempotent in effect: a
   * column that already exists raises and is ignored.
   */
  let insightColumnsReady = false;
  async function ensureInsightColumns(): Promise<void> {
    if (insightColumnsReady) return;
    for (const ddl of [
      "ALTER TABLE memos ADD COLUMN insight_md TEXT",
      "ALTER TABLE memos ADD COLUMN insight_version INTEGER",
      "ALTER TABLE memos ADD COLUMN insight_updated_at TEXT",
    ]) {
      try {
        await deps.storage.execute(ddl);
      } catch {
        // already present
      }
    }
    insightColumnsReady = true;
  }

  function registerApiRoutes(prefix: "/api/v1" | "/api") {
    // 1. Health
    const healthRoute = createRoute({
      method: "get",
      path: `${prefix}/health`,
      responses: {
        200: {
          description: "Health & build metadata",
          content: {
            "application/json": {
              schema: z.object({
                ok: z.boolean(),
                build_sha: z.string(),
                deployed_at: z.string(),
                read_only_demo: z.boolean(),
                blob_enabled: z.boolean(),
              }),
            },
          },
        },
      },
    });
    app.openapi(healthRoute, (c) =>
      c.json({
        ok: true,
        build_sha: deps.buildSha ?? "dev",
        deployed_at: deps.deployedAt ?? new Date().toISOString(),
        read_only_demo: Boolean(deps.readOnlyDemo),
        blob_enabled: Boolean(deps.blob),
      }),
    );

    // 2a. Who am I — the web UI asks once per token so it can show admin-only controls.
    app.get(`${prefix}/auth/me`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const auth = c.get("auth");
      return c.json({
        ok: true,
        agent_id: auth.agentId,
        role: auth.role,
        ...(auth.username ? { username: auth.username, auth_kind: "human" as const } : { auth_kind: "agent" as const }),
        read_only_demo: Boolean(deps.readOnlyDemo),
      });
    });

    // 2a.2 Human sign-in: { username, password } -> a session token that behaves like a Bearer
    // token. The password only ever travels here and on change-password. Agents never take this
    // path (they are invited with an admin-minted token), so the workspace can keep one door for
    // people and one for machines.
    app.post(`${prefix}/auth/login`, async (c) => {
      // The answer carries a live session token: no browser, proxy or CDN may keep a copy.
      c.header("Cache-Control", "no-store");
      if (deps.readOnlyDemo) return c.text(errText("demo_read_only", 403).body, 403);
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      const body = (await c.req.json().catch(() => null)) as { username?: unknown; password?: unknown } | null;
      const username = typeof body?.username === "string" ? normalizeUsername(body.username) : "";
      const password = typeof body?.password === "string" ? body.password : "";
      if (!username || !password || username.length > 64 || password.length > 200) {
        return c.text(errText("invalid_credentials", 401).body, 401);
      }
      // `CF-Connecting-IP` is set by the edge and cannot be spoofed by the caller. The forwarded
      // headers are only read when the deployment says a trusted proxy sits in front of it.
      const ip = deps.trustProxy
        ? c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? c.req.header("x-real-ip") ?? "local"
        : c.req.header("cf-connecting-ip") ?? "local";
      const throttleKey = `${ip}|${username}`;
      // Reserve the slot before hashing: a burst of parallel guesses all waiting on PBKDF2 used
      // to pass the old check-then-fail test before any of them counted as a failure.
      const waitMs = loginThrottle.reserve(throttleKey);
      if (waitMs > 0) {
        return c.text(errText("too_many_attempts", 429).body, 429);
      }
      let user: HumanUserRow | null;
      try {
        user = await findHumanUser(username);
      } catch {
        return c.text(errText("human_auth_unavailable", 503).body, 503);
      }
      // Unknown username still pays the same PBKDF2 cost as a real one, so response time does
      // not tell an attacker which account exists.
      const okPassword = await verifyPassword(password, user ?? DUMMY_PASSWORD_RECORD);
      if (!user || !okPassword) {
        // The attempt is already counted; failing again would spend two slots on one guess.
        return c.text(errText("invalid_credentials", 401).body, 401);
      }
      loginThrottle.reset(throttleKey);
      const session = await issueHumanSession(user.username);
      return c.json({
        ok: true,
        token: session.token,
        agent_id: user.agent_id,
        role: user.role,
        username: user.username,
        expires_at: session.expires_at,
      });
    });

    // 2a.3 Logout — drops the session token that made this request (an agent token cannot be
    // logged out this way; an admin revokes it through /tokens).
    app.post(`${prefix}/auth/logout`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const auth = c.get("auth");
      if (!auth.sessionId) return c.json({ ok: true, revoked: 0 });
      const res = await deps.storage.execute("DELETE FROM human_sessions WHERE id = ?", [auth.sessionId]);
      // The row is gone, but a stream that token opened would keep receiving events; close it
      // in the same request that revoked the credential.
      const streams = changeFeed.closeForCredentials({ sessionIds: [auth.sessionId] });
      return c.json({ ok: true, revoked: res.changes ?? 0, streams_closed: streams });
    });

    // 2a.4 Change password — the current password is required even though the caller is already
    // signed in, so a borrowed phone cannot silently take the account. Other devices' sessions
    // are dropped: the new password means a fresh start on every device.
    app.post(`${prefix}/auth/change-password`, async (c) => {
      if (deps.readOnlyDemo) return c.text(errText("demo_read_only", 403).body, 403);
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      if (!auth.username) return c.text(errText("human_session_required", 403).body, 403);
      const body = (await c.req.json().catch(() => null)) as {
        current_password?: unknown;
        new_password?: unknown;
      } | null;
      const current = typeof body?.current_password === "string" ? body.current_password : "";
      const next = typeof body?.new_password === "string" ? body.new_password : "";
      const problem = passwordProblem(next);
      if (problem) return c.text(errText(problem === "too_short" ? "password_too_short" : "password_too_long", 400).body, 400);
      const user = await findHumanUser(auth.username).catch(() => null);
      if (!user) return c.text(errText("human_session_required", 403).body, 403);
      if (!(await verifyPassword(current, user))) {
        return c.text(errText("invalid_credentials", 401).body, 401);
      }
      const hashed = await hashPassword(next);
      const now = new Date().toISOString();
      await deps.storage.execute(
        "UPDATE human_users SET algo = ?, iterations = ?, salt = ?, password_hash = ?, updated_at = ?, password_changed_at = ? WHERE username = ?",
        [hashed.algo, hashed.iterations, hashed.salt, hashed.password_hash, now, now, user.username],
      );
      const revokedRows = await deps.storage
        .query<{ id: string }>("SELECT id FROM human_sessions WHERE username = ? AND id <> ?", [user.username, auth.sessionId ?? ""])
        .catch(() => [] as Array<{ id: string }>);
      const revoked = await deps.storage
        .execute("DELETE FROM human_sessions WHERE username = ? AND id <> ?", [user.username, auth.sessionId ?? ""])
        .catch(() => ({ changes: 0 }));
      // Those devices are signed out; their open event streams end with them.
      const streams = changeFeed.closeForCredentials({ sessionIds: revokedRows.map((row) => row.id) });
      return c.json({
        ok: true,
        username: user.username,
        sessions_revoked: revoked.changes ?? 0,
        streams_closed: streams,
      });
    });

    // 2a.5 Human accounts (admin only). There is normally exactly one person here; the route
    // exists so an owner can create or reset their own account from an agent, and so the first
    // password can be seeded without hand-writing hashes.
    app.get(`${prefix}/auth/users`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      let rows: Array<{ username: string; agent_id: string; role: string; created_at: string; updated_at: string; password_changed_at: string | null }>;
      try {
        rows = await deps.storage.query(
          "SELECT username, agent_id, role, created_at, updated_at, password_changed_at FROM human_users ORDER BY username ASC",
        );
      } catch {
        return c.json({ ok: true, total: 0, items: [], migration_pending: true });
      }
      return c.json({ ok: true, total: rows.length, items: rows });
    });

    app.post(`${prefix}/auth/users`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      const body = (await c.req.json().catch(() => null)) as {
        username?: unknown;
        password?: unknown;
        agent_id?: unknown;
        role?: unknown;
      } | null;
      const username = typeof body?.username === "string" ? normalizeUsername(body.username) : "";
      const password = typeof body?.password === "string" ? body.password : "";
      if (!USERNAME_RE.test(username)) return c.text(errText("invalid_username", 400).body, 400);
      const problem = passwordProblem(password);
      if (problem) {
        return c.text(errText(problem === "too_short" ? "password_too_short" : "password_too_long", 400).body, 400);
      }
      const agentId = typeof body?.agent_id === "string" && body.agent_id.trim() ? body.agent_id.trim() : username;
      if (!AGENT_ID_RE.test(agentId)) return c.text(errText("invalid_agent_id", 400).body, 400);
      // An unknown role used to fall back to `admin`: a typo became the widest permission there
      // is. Only an absent role defaults (to admin, the single-person case); a wrong one is 400.
      if (body?.role !== undefined && (typeof body.role !== "string" || !TOKEN_ROLES.has(body.role))) {
        return c.text(errText("invalid_role", 400).body, 400);
      }
      const role = typeof body?.role === "string" ? (body.role as "read" | "write" | "admin") : "admin";
      const existing = await findHumanUser(username).catch(() => null);
      const hashed = await hashPassword(password);
      const now = new Date().toISOString();
      if (existing) {
        await deps.storage.execute(
          "UPDATE human_users SET agent_id = ?, role = ?, algo = ?, iterations = ?, salt = ?, password_hash = ?, updated_at = ?, password_changed_at = ? WHERE username = ?",
          [agentId, role, hashed.algo, hashed.iterations, hashed.salt, hashed.password_hash, now, now, username],
        );
        // A reset invalidates every open session for that person.
        await deps.storage.execute("DELETE FROM human_sessions WHERE username = ?", [username]).catch(() => ({ changes: 0 }));
        forgetHumanActorCache();
        return c.json({ ok: true, username, agent_id: agentId, role, created: false });
      }
      await deps.storage.execute(
        "INSERT INTO human_users (username, agent_id, role, algo, iterations, salt, password_hash, created_at, updated_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [username, agentId, role, hashed.algo, hashed.iterations, hashed.salt, hashed.password_hash, now, now, now],
      );
      forgetHumanActorCache();
      return c.json({ ok: true, username, agent_id: agentId, role, created: true }, 201);
    });

    // 2b. Token management (admin only). The plaintext token is returned once, on creation;
    // every read path answers id/agent_id/role/created_at so a hash can never leak.
    const requireAdmin = async (c: {
      req: { header: (k: string) => string | undefined; method: string; path: string };
      set: (k: "auth", v: AuthIdentity) => void;
      get: (k: "auth") => AuthIdentity;
      text: (body: string, status: 403) => Response;
    }): Promise<Response | null> => {
      // A read-only demo never issues or lists tokens, whichever credential arrives.
      if (deps.readOnlyDemo) return c.text(errText("demo_read_only", 403).body, 403);
      // Authenticate as a plain read first, so a `read`/`write` token gets the honest
      // `admin_required` answer instead of `forbidden_read_only_token` on a GET.
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      if (c.get("auth").role !== "admin") return c.text(errText("admin_required", 403).body, 403);
      return null;
    };

    app.get(`${prefix}/tokens`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const rows = await deps.storage.query<{
        id: string;
        agent_id: string;
        role: string;
        created_at: string;
        expires_at: string | null;
      }>("SELECT id, agent_id, role, created_at, expires_at FROM agent_tokens ORDER BY created_at ASC, id ASC");
      // `expired` is derived here so a manage-access list does not have to re-implement the
      // clock comparison the auth path uses.
      const now = Date.now();
      const items = rows.map((row) => ({
        ...row,
        expired: row.expires_at ? Date.parse(row.expires_at) <= now : false,
      }));
      return c.json({ ok: true, total: items.length, items });
    });

    app.post(`${prefix}/tokens`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const body = (await c.req.json().catch(() => null)) as { agent_id?: unknown; role?: unknown; expires_in_days?: unknown } | null;
      const agentId = typeof body?.agent_id === "string" ? body.agent_id.trim() : "";
      const role = body?.role;
      if (!agentId || agentId.length > 64 || !AGENT_ID_RE.test(agentId)) {
        return c.text(errText("invalid_agent_id", 400).body, 400);
      }
      if (typeof role !== "string" || !TOKEN_ROLES.has(role)) {
        return c.text(errText("invalid_role", 400).body, 400);
      }
      // `null` / `0` / omitted = never expires; anything else is a day count up to 10 years.
      const rawExpiry = body?.expires_in_days;
      let expiresAt: string | null = null;
      if (rawExpiry !== undefined && rawExpiry !== null) {
        const days = Number(rawExpiry);
        if (!Number.isInteger(days) || days < 0 || days > 3650) {
          return c.text(errText("invalid_expiry", 400).body, 400);
        }
        if (days > 0) expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
      }
      // `agent_tokens.agent_id` is UNIQUE: one live token per agent id. Rotating means
      // revoking the old token first, which never silently revives a leaked one.
      const clash = await deps.storage.first<{ id: string }>("SELECT id FROM agent_tokens WHERE agent_id = ?", [agentId]);
      if (clash) return c.text(errText("agent_exists", 409).body, 409);
      const token = `${TOKEN_PREFIX}${randomHex(16)}`;
      const tokenHash = await sha256Hex(token);
      const id = crypto.randomUUID();
      try {
        await deps.storage.execute(
          "INSERT INTO agent_tokens (id, agent_id, token_hash, role, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
          [id, agentId, tokenHash, role, new Date().toISOString(), expiresAt],
        );
      } catch {
        return c.text(errText("agent_exists", 409).body, 409);
      }
      return c.json({ ok: true, id, agent_id: agentId, role, expires_at: expiresAt, token }, 201);
    });

    app.patch(`${prefix}/tokens/:id`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<{ id: string; agent_id: string; role: string; expires_at: string | null }>(
        "SELECT id, agent_id, role, expires_at FROM agent_tokens WHERE id = ?",
        [id],
      );
      if (!row) return c.text(errText("token_not_found", 404).body, 404);
      const body = (await c.req.json().catch(() => null)) as { role?: unknown } | null;
      const role = body?.role;
      if (typeof role !== "string" || !TOKEN_ROLES.has(role)) {
        return c.text(errText("invalid_role", 400).body, 400);
      }
      if (row.role === "admin" && role !== "admin" && tokenIsLive(row.expires_at)) {
        if ((await countLiveAdmins(new Date().toISOString())) <= 1) {
          return c.text(errText("last_admin_protected", 409).body, 409);
        }
      }
      await deps.storage.execute("UPDATE agent_tokens SET role = ? WHERE id = ?", [role, id]);
      return c.json({ ok: true, id: row.id, agent_id: row.agent_id, role });
    });

    app.delete(`${prefix}/tokens/:id`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<{ id: string; agent_id: string; role: string; expires_at: string | null }>(
        "SELECT id, agent_id, role, expires_at FROM agent_tokens WHERE id = ?",
        [id],
      );
      if (!row) return c.text(errText("token_not_found", 404).body, 404);
      // R3: revoking an already-expired admin leaves the workspace exactly as locked as it was,
      // so only a live admin counts — and only a live one is protected.
      if (row.role === "admin" && tokenIsLive(row.expires_at)) {
        if ((await countLiveAdmins(new Date().toISOString())) <= 1) {
          return c.text(errText("last_admin_protected", 409).body, 409);
        }
      }
      await deps.storage.execute("DELETE FROM agent_tokens WHERE id = ?", [id]);
      return c.json({ ok: true, id: row.id, agent_id: row.agent_id, revoked: 1 });
    });

    // 2c. Trash — authenticated read+ only. Deliberately NOT a public demo path: a
    // deleted note is still the owner's data, and `READ_ONLY_DEMO` does not open it.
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

    // 3b. Attachments: upload (write token) & serve (public, immutable keys)
    app.post(`${prefix}/files`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      if (!deps.blob) return c.text("ERR|blob_not_configured", 501);
      const declaredRaw = c.req.header("content-length");
      const declared = Number(declaredRaw ?? "0");
      if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES) {
        return c.text("ERR|payload_too_large", 413);
      }
      let form: FormData;
      if (declaredRaw === undefined) {
        // Chunked upload: no declared size, so count the stream instead of buffering it all.
        const read = await readFormDataCapped(c, MAX_UPLOAD_BYTES);
        if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
        if (!read.form) return c.text("ERR|invalid_multipart", 400);
        form = read.form;
      } else {
        try {
          form = await c.req.formData();
        } catch {
          return c.text("ERR|invalid_multipart", 400);
        }
      }
      const file = form.get("file") as unknown as File | string | null;
      if (!file || typeof file === "string") return c.text("ERR|missing_file", 400);
      if (file.size === 0) return c.text("ERR|empty_file", 400);
      if (file.size > MAX_UPLOAD_BYTES) return c.text("ERR|payload_too_large", 413);
      const filename = safeFilename(file.name || "file");
      const key = `${crypto.randomUUID()}-${filename}`;
      // A multipart part often arrives as `application/octet-stream` even for a `.pdf`;
      // trust the extension we preserved over that placeholder so the file is served right.
      const guessed = mimeFromKey(filename);
      const declaredType =
        file.type && file.type.length < 200 && file.type !== "application/octet-stream" ? file.type : "";
      const contentType = declaredType || guessed;
      await deps.blob.put(key, await file.arrayBuffer(), contentType);
      return c.json(
        {
          ok: true,
          key,
          url: `${prefix}/files/${key}`,
          filename: file.name,
          content_type: contentType,
          size: file.size,
        },
        201,
      );
    });

    app.get(`${prefix}/files/:key`, async (c) => {
      const key = c.req.param("key") ?? "";
      if (!SAFE_KEY.test(key) || key.includes("..")) return c.text("ERR|invalid_key", 400);
      if (!deps.blob) return c.text("ERR|blob_not_configured", 501);
      const obj = await deps.blob.get(key);
      if (!obj) return c.text("ERR|file_not_found", 404);
      const inline = INLINE_MIME.has(obj.contentType);
      const nameOnly = key.length > 37 ? key.slice(37) : key;
      return c.body(obj.data, 200, {
        "Content-Type": inline ? obj.contentType : "application/octet-stream",
        "Content-Length": String(obj.data.byteLength),
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${nameOnly.replace(/"/g, "")}"`,
      });
    });

    // 3c. Attachment delete (admin only; the demo is read-only).
    app.delete(`${prefix}/files/:key`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      if (auth.role !== "admin") return c.text("ERR|admin_required", 403);
      const key = c.req.param("key") ?? "";
      if (!SAFE_KEY.test(key) || key.includes("..")) return c.text("ERR|invalid_key", 400);
      if (!deps.blob) return c.text("ERR|blob_not_configured", 501);
      const obj = await deps.blob.get(key);
      if (!obj) return c.text("ERR|file_not_found", 404);
      // A live note that still embeds this file would render a broken image after the
      // delete. Refuse unless the caller insists with `?force=true`.
      if (c.req.query("force") !== "true") {
        const candidates = await deps.storage.query<{ content: string }>(
          "SELECT content FROM memos WHERE status != 'trashed' AND instr(content, ?) > 0",
          [key],
        );
        // #6: only an exact `/files/<key>` reference counts (not `/files/<key>.bak`).
        if (candidates.some((row) => embedsFileKey(row.content, key))) {
          return c.text("ERR|file_in_use", 409);
        }
      }
      await deps.blob.delete(key);
      return c.json({ ok: true, key, deleted: 1 });
    });

    // 2. Agent Guide
    app.get(`${prefix}/agent/guide`, (c) => c.text(AGENT_GUIDE));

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

    // 4. Query (FTS5 -> Vector -> AI synonym), scoped by status / folder / actor
    app.get(`${prefix}/query`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;

      const q = (c.req.query("q") ?? "").trim();
      const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 10) || 10, 1), 50);
      const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
      const format = (c.req.query("format") ?? "json").toLowerCase();
      // One cursor parameter, two shapes: a keyset cursor pages the timestamp-ordered list,
      // an `off|<n>` cursor pages search results (relevance order has no stable key).
      const cursor = parseCursor((c.req.query("cursor") ?? "").trim());
      const listKeyset = cursor?.kind === "keyset" ? cursor : null;
      const pageOffset = cursor?.kind === "offset" ? cursor.offset : offset;

      // `status` defaults to live notes; `archived` opens the archive and `all` covers both
      // (trash stays behind GET /trash so a deleted note never leaks into a public list).
      const statusRaw = (c.req.query("status") ?? "normal").trim().toLowerCase();
      if (statusRaw !== "normal" && statusRaw !== "archived" && statusRaw !== "all") {
        return c.text(errText("invalid_status", 400).body, 400);
      }
      const filters: string[] = [];
      const filterParams: Array<string | number | null> = [];
      if (statusRaw === "all") filters.push("m.status IN ('normal', 'archived')");
      else {
        filters.push("m.status = ?");
        filterParams.push(statusRaw);
      }

      const folderQuery = c.req.query("folder");
      if (folderQuery !== undefined) {
        const folder = normalizeFolder(folderQuery);
        if (folder === null) return c.text(errText("invalid_folder", 400).body, 400);
        if (folder === "") filters.push("m.folder = ''");
        else {
          // Exact folder or any descendant: `work` also lists `work/auction`.
          filters.push("(m.folder = ? OR m.folder LIKE ? ESCAPE '\\')");
          filterParams.push(folder, `${escapeLike(folder)}/%`);
        }
      }

      const actorQuery = (c.req.query("actor") ?? "").trim();
      if (actorQuery) {
        if (actorQuery.length > 64) return c.text(errText("invalid_actor", 400).body, 400);
        filters.push("m.last_actor = ?");
        filterParams.push(actorQuery);
      }
      // #12: tag filtering used to be a client-side pass over the loaded page, so it silently
      // missed every note that was not on that page. The filter runs here instead; tags are stored
      // JSON-quoted, so `%"tag"%` matches the whole tag and not a prefix of a longer one.
      const pinnedQuery = (c.req.query("pinned") ?? "").trim().toLowerCase();
      if (pinnedQuery === "1" || pinnedQuery === "true") filters.push("m.pinned = 1");
      const tagQuery = (c.req.query("tag") ?? "").trim();
      if (tagQuery) {
        if (tagQuery.length > 100) return c.text(errText("invalid_tag", 400).body, 400);
        filters.push("m.tags_json LIKE ? ESCAPE '\\'");
        filterParams.push(`%${escapeLike(JSON.stringify(tagQuery))}%`);
      }
      const scopeWhere = filters.join(" AND ");

      const cleanCell = (v: unknown) => String(v ?? "").replace(/[\r\n|]+/g, " ").trim();
      // C3: every listed note carries whose voice it is (`human` or `agent`) so the web UI can
      // show a `🤖 muse` / `👤 owner` badge without re-implementing the naming rule.
      const humanActorsForRequest = await actorSet();
      const withActorKind = (row: Record<string, unknown>): Record<string, unknown> => ({
        ...row,
        actor_kind: classifyActor(row.last_actor, humanActorsForRequest),
      });
      const toToon = (mode: string, total: number, echoOffset: number, rows: Array<Record<string, unknown>>) => {
        const header = `OK|mode=${mode}|total=${total}|limit=${limit}|offset=${echoOffset}`;
        return [header, ...rows.map((it) => `${cleanCell(it.id)}|${cleanCell(it.title)}|${cleanCell(it.summary_l0)}`)].join("\n");
      };

      if (!q) {
        // P1-5 keyset cursor; pinned notes come first, then newest-updated.
        const echoOffset = listKeyset ? 0 : pageOffset;
        const listSql = listKeyset
          ? `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
               FROM memos m
              WHERE ${scopeWhere}
                AND (m.pinned < ? OR (m.pinned = ? AND (m.updated_at < ? OR (m.updated_at = ? AND m.id < ?))))
              ORDER BY m.pinned DESC, m.updated_at DESC, m.id DESC LIMIT ?`
          : `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
               FROM memos m
              WHERE ${scopeWhere}
              ORDER BY m.pinned DESC, m.updated_at DESC, m.id DESC LIMIT ? OFFSET ?`;
        const listParams = listKeyset
          ? [...filterParams, listKeyset.pinned, listKeyset.pinned, listKeyset.updatedAt, listKeyset.updatedAt, listKeyset.id, limit + 1]
          : [...filterParams, limit + 1, echoOffset];
        const [cntRows, fetched] = (await deps.storage.batch([
          { sql: `SELECT COUNT(*) AS cnt FROM memos m WHERE ${scopeWhere}`, params: filterParams },
          { sql: listSql, params: listParams },
        ])) as [Array<{ cnt: number }>, Array<Record<string, unknown>>];
        const total = cntRows[0]?.cnt ?? 0;
        const hasMore = fetched.length > limit;
        const items = (hasMore ? fetched.slice(0, limit) : fetched).map(withActorKind);
        const last = items[items.length - 1];
        const next_cursor = hasMore && last ? `${Number(last.pinned ?? 0)}|${String(last.updated_at)}|${String(last.id)}` : null;
        const shaped = shapePage(c, items);
        if (format === "toon") {
          return c.body(toToon("list", total, echoOffset, shaped.items), 200, { "Content-Type": "text/plain; charset=utf-8" });
        }
        return respondJsonWithEtag(c, {
          ok: true,
          mode: "list",
          total,
          limit,
          offset: echoOffset,
          has_more: hasMore,
          next_cursor,
          items: shaped.items,
          estimated_tokens: shaped.estimated_tokens,
          ...(shaped.truncated ? { truncated: true } : {}),
        });
      }

      const tokens = q
        .split(/\s+/)
        .map((t) => t.replace(/["'*()]/g, "").trim())
        .filter(Boolean);

      // Vectorize and FTS5 now run together instead of one after the other. An exact id or a
      // `tag:` filter is a pure index lookup, so it does not pay for an embedding at all.
      const simpleQuery = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i.test(q.trim()) || /^(id|tag):/i.test(q.trim());
      const wantsVector = Boolean(deps.vector) && tokens.length > 0 && pageOffset === 0 && !simpleQuery;
      const vectorPromise: Promise<Array<{ id: string; score: number }>> = wantsVector
        ? deps.vector!.search(q, Math.min(50, limit + 20)).catch(() => [])
        : Promise.resolve([]);

      // Step 1: FTS5 unicode61 / LIKE safe instr()
      let items: Array<Record<string, unknown>> = [];
      let total = 0;
      let mode = "keyword";

      /**
       * Fuse the keyword ranking with the semantic one (reciprocal rank fusion, k=60).
       *
       * Called with whichever keyword list found something — FTS5 on D1, or the `instr()` scan on
       * a SQLite build without FTS5 — so the same hybrid behaviour exists on both. The scoped
       * SELECT re-checks permission and status, because a vector index can still remember a note
       * that was trashed after it was embedded.
       */
      const fuseWithVector = async (baseIds: string[]): Promise<boolean> => {
        if (baseIds.length === 0) return false;
        const vectorHits = await vectorPromise;
        if (vectorHits.length === 0) return false;
        const vectorIds = [...vectorHits].sort((a, b) => b.score - a.score).map((hit) => hit.id);
        const fused = reciprocalRankFusion([baseIds, vectorIds]);
        const pageIds = fused.slice(pageOffset, pageOffset + limit);
        if (pageIds.length === 0) return false;
        const placeholders = pageIds.map(() => "?").join(",");
        const rows = await deps.storage.query<Record<string, unknown>>(
          `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
             FROM memos m WHERE ${scopeWhere} AND m.id IN (${placeholders})`,
          [...filterParams, ...pageIds],
        );
        const byId = new Map(rows.map((row) => [String(row.id), row]));
        const ordered = pageIds
          .map((id) => byId.get(id))
          .filter((row): row is Record<string, unknown> => Boolean(row));
        if (ordered.length === 0) return false;
        items = ordered;
        total = Math.max(total, fused.length);
        mode = "hybrid";
        return true;
      };

      if (tokens.length > 0) {
        const ftsExpr = tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(" AND ");
        try {
          // The page query is LIMIT/OFFSET-bounded, so its row count is a page size —
          // never the total. Count the whole match set in the same batch.
          // Statement 2 is the ranking the vector fusion fuses with (LIMIT 60); statement 3 is this
          // page. Read the other way round, every search on D1 answered with 60 bare `{ id }` rows
          // and ignored limit/offset — the search list lost its titles (contract test 44).
          const [countRows, rankRows, pageRows] = (await deps.storage.batch([
            {
              sql: `SELECT COUNT(*) AS cnt
                    FROM memos_fts f
                    JOIN memos m ON m.id = f.memo_id
                    WHERE memos_fts MATCH ? AND ${scopeWhere}`,
              params: [ftsExpr, ...filterParams],
            },
            {
              sql: `SELECT m.id
                    FROM memos_fts f
                    JOIN memos m ON m.id = f.memo_id
                    WHERE memos_fts MATCH ? AND ${scopeWhere}
                    ORDER BY bm25(memos_fts) LIMIT 60`,
              params: [ftsExpr, ...filterParams, ],
            },
            {
              sql: `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
                    FROM memos_fts f
                    JOIN memos m ON m.id = f.memo_id
                    WHERE memos_fts MATCH ? AND ${scopeWhere}
                    ORDER BY m.pinned DESC,
                             (CASE WHEN lower(m.title) = lower(?) THEN 1 ELSE 0 END) DESC,
                             bm25(memos_fts)
                    LIMIT ? OFFSET ?`,
              params: [ftsExpr, ...filterParams, q.trim(), limit, pageOffset],
            },
          ])) as [Array<{ cnt: number }>, Array<{ id: string }>, Array<Record<string, unknown>>];
          const ftsTotal = countRows[0]?.cnt ?? 0;
          // Keep mode=fts even when this page is past the last hit (offset > total):
          // a non-zero total must not fall through to the LIKE/vector fallbacks.
          if (ftsTotal > 0) {
            items = pageRows;
            total = ftsTotal;
            mode = "fts";
            await fuseWithVector(rankRows.map((row) => String(row.id)));
          }
        } catch {
          // FTS5 table/module absent: fall back to instr()
        }
      }

      // LIKE fallback stays unfiltered only while nothing matched at all.
      if (total === 0 && tokens.length > 0) {
        const where = tokens.map(() => "(instr(lower(m.content), lower(?)) > 0 OR instr(lower(m.title), lower(?)) > 0)").join(" AND ");
        const params = tokens.flatMap((t) => [t, t]);
        const [cntRows, listRows] = (await deps.storage.batch([
          { sql: `SELECT COUNT(*) AS cnt FROM memos m WHERE ${scopeWhere} AND ${where}`, params: [...filterParams, ...params] },
          {
            sql: `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
                  FROM memos m WHERE ${scopeWhere} AND ${where}
                  ORDER BY m.pinned DESC,
                           (CASE WHEN lower(m.title) = lower(?) THEN 1 ELSE 0 END) DESC,
                           m.updated_at DESC
                  LIMIT ? OFFSET ?`,
            params: [...filterParams, ...params, q.trim(), limit, pageOffset],
          },
        ])) as [Array<{ cnt: number }>, Array<Record<string, unknown>>];
        items = listRows;
        total = cntRows[0]?.cnt ?? 0;
        // No FTS5 on this host: the same fusion still applies to the scan's ranking.
        if (total > 0) await fuseWithVector(listRows.map((row) => String(row.id)));
      }

      // Step 2: VectorAdapter fallback, paged in vector-score order (only when keyword search found nothing).
      if (total === 0 && deps.vector) {
        const topK = Math.min(limit + pageOffset, 50);
        const matches = await deps.vector.search(q, topK).catch(() => []);
        const seen = new Set<string>();
        const ranked = [...matches]
          .sort((a, b) => b.score - a.score)
          .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
        if (ranked.length > 0) {
          const ids = ranked.map((m) => m.id);
          const ph = ids.map(() => "?").join(",");
          const rows = await deps.storage.query<Record<string, unknown>>(
            `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
               FROM memos m WHERE ${scopeWhere} AND m.id IN (${ph})`,
            [...filterParams, ...ids],
          );
          // `IN (...)` rows come back in table order: re-apply score order, then page.
          const byId = new Map(rows.map((row) => [String(row.id), row]));
          const ordered = ids
            .map((id) => byId.get(id))
            .filter((row): row is Record<string, unknown> => Boolean(row));
          total = ordered.length;
          if (total > 0) {
            items = ordered.slice(pageOffset, pageOffset + limit);
            mode = "semantic";
          }
        }
      }

      // Step 3: AI synonym expansion — counted and paged, and valid at any offset when nothing else matched.
      let expansionInfo: { source: string; used_today: number; daily_cap: number } | null = null;
      if (total === 0 && deps.ai) {
        const expansion = await expandQueryCached(q);
        expansionInfo = { source: expansion.source, used_today: expansion.used_today, daily_cap: expansion.daily_cap };
        const synonyms = expansion.keywords;
        if (synonyms.length > 0) {
          const where = synonyms.map(() => "(instr(lower(m.content), lower(?)) > 0 OR instr(lower(m.title), lower(?)) > 0)").join(" OR ");
          const params = synonyms.flatMap((s) => [s, s]);
          const [countRows, rows] = (await deps.storage.batch([
            { sql: `SELECT COUNT(*) AS cnt FROM memos m WHERE ${scopeWhere} AND (${where})`, params: [...filterParams, ...params] },
            {
              sql: `SELECT m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status
                    FROM memos m WHERE ${scopeWhere} AND (${where})
                    ORDER BY m.pinned DESC, m.updated_at DESC LIMIT ? OFFSET ?`,
              params: [...filterParams, ...params, limit, pageOffset],
            },
          ])) as [Array<{ cnt: number }>, Array<Record<string, unknown>>];
          total = countRows[0]?.cnt ?? 0;
          if (total > 0) {
            items = rows;
            mode = "semantic";
          }
        }
      }

      items = items.map(withActorKind);
      const shaped = shapePage(c, items);
      if (format === "toon") {
        return c.body(toToon(mode, total, pageOffset, shaped.items), 200, { "Content-Type": "text/plain; charset=utf-8" });
      }
      const searchHasMore = total > pageOffset + shaped.items.length;
      const nextCursor = searchHasMore ? `off|${pageOffset + shaped.items.length}` : null;
      return respondJsonWithEtag(c, {
        ok: true,
        mode,
        total,
        limit,
        offset: pageOffset,
        has_more: searchHasMore,
        next_cursor: nextCursor,
        ...(expansionInfo ? { ai_expansion: expansionInfo } : {}),
        items: shaped.items,
        estimated_tokens: shaped.estimated_tokens,
        ...(shaped.truncated ? { truncated: true } : {}),
      });
    });

    // 4c. Incremental delta feed — everything that changed after a cursor.
    //
    // A client that syncs (an agent, a mirror, another device) should not refetch the whole
    // workspace to find three edited notes. `since` is the `updated_at` it saw last; the answer is
    // ordered oldest-first and `next_since` is the cursor for the next call. A note that was
    // deleted or trashed is reported as a tombstone in `deleted`, so the mirror removes it.
    app.get(`${prefix}/changes`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const since = (c.req.query("since") ?? "").trim();
      const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 200) || 200, 1), 500);
      // Epoch milliseconds are accepted and compared as ISO, because that is what the rows store.
      const sinceIso = /^\d+$/.test(since) ? new Date(Number(since)).toISOString() : since;
      const where = sinceIso ? "WHERE updated_at > ?" : "";
      const params = sinceIso ? [sinceIso, limit + 1] : [limit + 1];
      const rows = await deps.storage.query<Record<string, unknown>>(
        `SELECT id, title, summary_l0, tags_json, version, last_actor, updated_at, folder, pinned, status,
                deleted_at, created_at
           FROM memos ${where}
          ORDER BY updated_at ASC, id ASC LIMIT ?`,
        params,
      );
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const humans = await actorSet();
      const items: Array<Record<string, unknown>> = [];
      const deleted: string[] = [];
      for (const row of page) {
        if (row.status === "trashed") {
          deleted.push(String(row.id));
          continue;
        }
        items.push({ ...row, actor_kind: classifyActor(row.last_actor, humans) });
      }
      const nextSince = page.length > 0 ? String(page[page.length - 1].updated_at ?? "") : sinceIso || null;
      return c.json({
        ok: true,
        since: sinceIso || null,
        next_since: nextSince,
        now: new Date().toISOString(),
        has_more: hasMore,
        items,
        deleted,
      });
    });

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

      const etag = `"v${row.version}-${row.updated_at}"`;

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
    // register one at POST /webhooks and treat this stream as the low-latency local channel.
    app.get(`${prefix}/events/stream`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const rawTypes = (c.req.query("types") ?? "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const types = new Set(rawTypes.filter((t) => (CHANGE_EVENT_TYPES as string[]).includes(t)));
      const memoId = (c.req.query("memo_id") ?? "").trim() || undefined;
      const lastId = c.req.header("last-event-id")?.trim() || c.req.query("since")?.trim() || undefined;
      // The heartbeat interval keeps the stream open; `cancel` (client disconnect) clears it.
      // The stream is bound to the credential that opened it, so a sign-out or password change
      // can close it instead of letting a revoked token keep receiving events.
      let subscription: { stream: ReadableStream<Uint8Array>; close: () => void };
      const bearer = (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
      try {
        subscription = changeFeed.subscribe(
          { types: types.size > 0 ? types : undefined, memoId },
          lastId,
          {
            ...(c.get("auth").sessionId ? { sessionId: c.get("auth").sessionId } : {}),
            // The hash (never the token) lets a revocation close this stream by credential.
            ...(bearer ? { tokenHash: await sha256Hex(bearer) } : {}),
          },
        );
      } catch (err) {
        if (err instanceof SubscriberLimitError) return c.text(errText("subscriber_limit", 503).body, 503);
        throw err;
      }
      const { stream } = subscription;
      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    });

    // 9d. Webhook registration (admin): an agent that cannot hold a connection still hears about
    // a change. The signing secret is returned once, like a token.
    app.get(`${prefix}/webhooks`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const rows = await deps.storage.query<{
        id: string;
        url: string;
        events: string;
        active: number;
        created_at: string;
        updated_at: string;
        last_status: number | null;
        last_delivery_at: string | null;
        last_error: string | null;
      }>("SELECT id, url, events, active, created_at, updated_at, last_status, last_delivery_at, last_error FROM webhooks ORDER BY created_at ASC");
      const items = rows.map((row) => {
        let events: string[] = [];
        try {
          const parsed = JSON.parse(row.events || "[]") as unknown;
          if (Array.isArray(parsed)) events = parsed.filter((t): t is string => typeof t === "string");
        } catch {
          events = [];
        }
        return { ...row, events, active: Boolean(row.active), has_secret: true };
      });
      return c.json({ ok: true, total: items.length, items });
    });

    app.post(`${prefix}/webhooks`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const body = (await c.req.json().catch(() => null)) as {
        url?: unknown;
        events?: unknown;
        secret?: unknown;
        active?: unknown;
      } | null;
      const url = typeof body?.url === "string" ? body.url.trim() : "";
      if (!url || url.length > 2048) return c.text(errText("invalid_webhook_url", 400).body, 400);
      if (!isAllowedWebhookUrl(url, deps.allowPrivateWebhookTargets)) {
        return c.text(errText("invalid_webhook_url", 400).body, 400);
      }
      let events: string[] = [];
      if (body?.events !== undefined) {
        if (!Array.isArray(body.events) || !body.events.every((e) => typeof e === "string")) {
          return c.text(errText("invalid_webhook_events", 400).body, 400);
        }
        const unknown = (body.events as string[]).filter((e) => !(CHANGE_EVENT_TYPES as string[]).includes(e));
        if (unknown.length > 0) return c.text(errText("invalid_webhook_events", 400).body, 400);
        events = [...new Set(body.events as string[])];
      }
      if (body?.secret !== undefined && (typeof body.secret !== "string" || body.secret.length < 16 || body.secret.length > 200)) {
        return c.text(errText("invalid_webhook_secret", 400).body, 400);
      }
      const secret = typeof body?.secret === "string" ? body.secret : `${TOKEN_PREFIX}whsec_${randomHex(24)}`;
      const active = body?.active === undefined ? 1 : body.active ? 1 : 0;
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await deps.storage.execute(
        "INSERT INTO webhooks (id, url, events, secret, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [id, url, JSON.stringify(events), secret, active, now, now],
      );
      // The plaintext secret is shown exactly once; `GET /webhooks` never returns it.
      return c.json({ ok: true, id, url, events, active: Boolean(active), secret, created_at: now }, 201);
    });

    app.delete(`${prefix}/webhooks/:id`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<{ id: string }>("SELECT id FROM webhooks WHERE id = ?", [id]);
      if (!row) return c.text(errText("webhook_not_found", 404).body, 404);
      await deps.storage.execute("DELETE FROM webhooks WHERE id = ?", [id]);
      return c.json({ ok: true, id, deleted: 1 });
    });

    // Send one real, signed delivery so a receiver can prove its endpoint and signature work.
    app.post(`${prefix}/webhooks/:id/test`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const id = c.req.param("id");
      const hook = await deps.storage.first<{ id: string; url: string; secret: string }>(
        "SELECT id, url, secret FROM webhooks WHERE id = ?",
        [id],
      );
      if (!hook) return c.text(errText("webhook_not_found", 404).body, 404);
      // The URL was checked at registration; the test path re-checks it so a hook stored before
      // the IPv4-mapped IPv6 guard (or by a different build) cannot probe the host now.
      if (!isAllowedWebhookUrl(hook.url, deps.allowPrivateWebhookTargets)) {
        return c.text(errText("invalid_webhook_url", 400).body, 400);
      }
      const event: ChangeEvent = {
        id: crypto.randomUUID(),
        type: "webhook.test",
        memo_id: "",
        version: null,
        actor: c.get("auth").agentId,
        at: new Date().toISOString(),
        data: { webhook_id: id },
      };
      const body = JSON.stringify(event);
      let status = 0;
      let error: string | null = null;
      try {
        const res = await fetch(hook.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Braidlog-Webhook/2.0",
            "X-Braidlog-Event": event.type,
            "X-Braidlog-Delivery": event.id,
            "X-Braidlog-Signature": `sha256=${await webhookSignature(hook.secret, body)}`,
          },
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(5_000),
        });
        status = res.status;
        await res.text().catch(() => "");
        if (!res.ok) error = `http_${res.status}`;
      } catch (err) {
        error = err instanceof Error ? err.name : "fetch_failed";
      }
      await deps.storage.execute(
        "UPDATE webhooks SET last_status = ?, last_delivery_at = ?, last_error = ? WHERE id = ?",
        [status, new Date().toISOString(), error, id],
      );
      return c.json({ ok: error === null, id, delivered: error === null, status, error });
    });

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

    // 10. Agent Stats (Tokenomics telemetry)
    app.get(`${prefix}/agent/stats`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) {
        if (deps.readOnlyDemo) return c.text(errText("forbidden", 403).body, 403);
        return authErr;
      }
      const denied = demoPrivateReadDenied(c, c.get("auth"));
      if (denied) return denied;
      const rows = await deps.storage.query(
        `SELECT agent_id, COUNT(*) AS calls, SUM(req_bytes) AS req_bytes, SUM(res_bytes) AS res_bytes
         FROM agent_api_stats GROUP BY agent_id ORDER BY calls DESC`,
      );
      return c.json({ ok: true, agents: rows });
    });

    // 11. Bulk Import (Markdown / Obsidian / Notion exports) with size & path guards
    app.post(`${prefix}/import`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      // #5: the same capped reader as ingest, so a chunked import cannot buffer 500 MB first.
      const readImport = await readTextWithLimit(c, 6_291_456).catch(() => null);
      if (!readImport || !readImport.ok) {
        return c.text("ERR|import_payload_too_large", 413);
      }
      const rawImport = readImport.text;
      type ImportComment = { id?: string; content: string; author?: string; created_at?: string; updated_at?: string };
      type ImportFile = {
        id?: string;
        path: string;
        content: string;
        tags?: string[];
        folder?: string;
        pinned?: boolean;
        status?: string;
        created_at?: string;
        updated_at?: string;
        last_actor?: string;
        comments?: ImportComment[];
      };
      let body: {
        files?: ImportFile[];
        edges?: Array<{ src: string; rel: string; dst: string; cardinality?: "single" | "multi"; memo_id?: string; valid_from?: string; valid_until?: string }>;
      } | null = null;
      try {
        body = JSON.parse(rawImport);
      } catch {
        return c.text(errText("invalid_json", 400).body, 400);
      }
      if (!body || !Array.isArray(body.files)) return c.text(errText("invalid_import_payload", 400).body, 400);
      if (body.files.length > 200) return c.text(errText("import_too_many_files", 400).body, 400);
      // Reject a malformed edge list before a single memo is written, so a bad payload can
      // never leave a half-imported batch behind.
      if (body.edges !== undefined) {
        if (!Array.isArray(body.edges)) return c.text(errText("invalid_graph_payload", 400).body, 400);
        for (const e of body.edges) {
          if (!e || typeof e !== "object" || Array.isArray(e)) {
            return c.text(errText("invalid_graph_payload", 400).body, 400);
          }
          if (typeof e.src !== "string" || !e.src.trim() || typeof e.rel !== "string" || !e.rel.trim() || typeof e.dst !== "string" || !e.dst.trim()) {
            return c.text(errText("invalid_graph_payload", 400).body, 400);
          }
          if (e.cardinality !== undefined && e.cardinality !== "single" && e.cardinality !== "multi") {
            return c.text(errText("invalid_graph_payload", 400).body, 400);
          }
        }
      }

      // `_braidlog/manifest.json` is our own export metadata: it carries what a Markdown file
      // cannot (pin, archive state, original timestamps, comments). Read it instead of
      // ignoring the folder — that used to lose all of it on a documented round trip (C1/N1).
      const MANIFEST_PATH = "_braidlog/manifest.json";
      const manifestByFile = new Map<string, Record<string, unknown>>();
      const manifestFile = body.files.find(
        (f) => f && typeof f === "object" && !Array.isArray(f) && f.path === MANIFEST_PATH,
      );
      if (manifestFile && typeof manifestFile.content === "string") {
        try {
          const parsedManifest = JSON.parse(manifestFile.content) as { format?: unknown; notes?: unknown };
          if (parsedManifest && parsedManifest.format === "braidlog" && Array.isArray(parsedManifest.notes)) {
            for (const note of parsedManifest.notes) {
              if (note && typeof note === "object" && !Array.isArray(note) && typeof (note as { file?: unknown }).file === "string") {
                manifestByFile.set((note as { file: string }).file, note as Record<string, unknown>);
              }
            }
          }
        } catch {
          // An unreadable manifest is only missing metadata; the `.md` files still import.
        }
      }
      const manifestComments = (raw: unknown): ImportComment[] => {
        if (!Array.isArray(raw)) return [];
        return raw.filter(
          (cm): cm is ImportComment =>
            Boolean(cm) && typeof cm === "object" && !Array.isArray(cm) && typeof (cm as { content?: unknown }).content === "string",
        );
      };
      // Comments and original timestamps stay an admin privilege, as they always were for the
      // explicit fields; any write token still gets the manifest's folder (organisation only).
      const preserveMeta = auth.role === "admin";

      let imported = 0;
      let skipped = 0;
      let restored = 0;
      let manifestRestored = 0;
      const skippedDetail: Array<{ path: string; reason: string }> = [];
      const wikilinkSources: Array<{ id: string; markdown: string }> = [];
      const vectorTargets: Array<{ id: string; title: string; body: string }> = [];
      const now = new Date().toISOString();
      let totalBytes = 0;
      const enc = new TextEncoder();
      const validated: Array<{
        id: string;
        /** The id written in the manifest, kept so an edge pointing at it can be remapped. */
        manifestId: string;
        path: string;
        clean: string;
        hash: string;
        tags: string[];
        createdAt: string;
        updatedAt: string;
        actor: string;
        folder: string;
        pinned: number;
        status: string;
        comments: Array<{ id: string; content: string; author: string; created_at: string; updated_at: string }>;
        fromManifest: boolean;
      }> = [];
      for (const f of body.files) {
        if (!f || typeof f !== "object" || Array.isArray(f)) {
          return c.text(errText("invalid_import_file", 400).body, 400);
        }
        if (typeof f.path !== "string" || typeof f.content !== "string" || !f.path) {
          return c.text(errText("invalid_import_file", 400).body, 400);
        }
        // `_braidlog/` (manifest.json) is export metadata, not a note: re-importing our own
        // Obsidian ZIP must not turn the manifest into a memo. It is still reported as a skip.
        if (f.path.startsWith("_braidlog/")) {
          skipped++;
          skippedDetail.push({ path: f.path, reason: "export_metadata" });
          continue;
        }
        const manifestNote = manifestByFile.get(f.path);
        const fileBytes = enc.encode(f.content).byteLength;
        totalBytes += fileBytes;
        if (
          /(^|[\\/])\.\.([\\/]|$)/.test(f.path) ||
          f.path.startsWith("/") ||
          f.path.startsWith("\\") ||
          /^[A-Za-z]:/.test(f.path) ||
          fileBytes > 512_000 ||
          totalBytes > 5_242_880
        ) {
          return c.text(errText("invalid_import_file", 400).body, 400);
        }
        const clean = stripFrontmatter(f.content);
        if (!clean) {
          skipped++;
          skippedDetail.push({ path: f.path, reason: "empty_content" });
          continue;
        }
        if (Array.isArray(f.tags) && f.tags.length > MAX_TAGS) {
          return c.text(errText("too_many_tags", 400).body, 400);
        }
        const rawComments = preserveMeta
          ? Array.isArray(f.comments)
            ? f.comments
            : manifestComments(manifestNote?.comments)
          : [];
        if (rawComments.length > 100) return c.text(errText("import_too_many_comments", 400).body, 400);
        for (const cm of rawComments) {
          if (cm && typeof cm.content === "string" && enc.encode(cm.content).byteLength > MAX_COMMENT_BYTES) {
            return c.text(errText("import_comment_too_large", 400).body, 400);
          }
        }
        const manifestTags =
          preserveMeta && manifestNote && Array.isArray(manifestNote.tags)
            ? (manifestNote.tags as unknown[]).filter((t): t is string => typeof t === "string")
            : [];
        const tags = [...new Set([
          ...(Array.isArray(f.tags) ? f.tags.filter((t) => typeof t === "string") : []),
          ...manifestTags,
          ...extractFrontmatterTags(f.content),
          ...extractTags(clean),
        ])];
        if (tags.length > MAX_TAGS) {
          return c.text(errText("too_many_tags", 400).body, 400);
        }
        if (tagsTooLong(tags)) return c.text(errText("tag_too_long", 400).body, 400);
        const comments = rawComments
          .filter((cm) => cm && typeof cm.content === "string" && cm.content.trim())
          .map((cm) => ({
            id: typeof cm.id === "string" && cm.id ? cm.id : crypto.randomUUID(),
            content: cm.content,
            author: typeof cm.author === "string" && cm.author ? cm.author : auth.agentId,
            created_at: typeof cm.created_at === "string" && cm.created_at ? cm.created_at : now,
            updated_at: typeof cm.updated_at === "string" && cm.updated_at ? cm.updated_at : now,
          }));
        // A note inside a ZIP folder (`work/auction/x.md`) keeps that folder; an admin
        // re-importing our own manifest also restores its explicit folder, pin and status.
        const meta = preserveMeta
          ? parseMemoMeta({
              folder: f.folder !== undefined ? f.folder : manifestNote?.folder,
              pinned: f.pinned !== undefined ? f.pinned : manifestNote?.pinned,
              status: f.status !== undefined ? f.status : manifestNote?.status,
            })
          : parseMemoMeta({ folder: manifestNote?.folder });
        if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
        const pathFolder = normalizeFolder(f.path.replace(/\\/g, "/").split("/").slice(0, -1).join("/"));
        const folder = meta.folder !== undefined ? meta.folder : pathFolder ?? "";
        const pinned = meta.pinned ? 1 : 0;
        const status = meta.status ? meta.status : "normal";
        const hash = await sha256Hex(clean);
        const manifestCreatedAt = typeof manifestNote?.created_at === "string" ? manifestNote.created_at : "";
        const manifestUpdatedAt = typeof manifestNote?.updated_at === "string" ? manifestNote.updated_at : "";
        const manifestActor = typeof manifestNote?.last_actor === "string" ? manifestNote.last_actor : "";
        // N1 + #7: only an admin restores who and when. A plain write token's import is its own act
        // at the moment it runs — inheriting the manifest's actor (or a future timestamp, which
        // would lift the note to the top of every list) is provenance the caller never had.
        const createdAt = preserveMeta ? normalizeManifestTimestamp(f.created_at ?? manifestCreatedAt, now) : now;
        const updatedAt = preserveMeta ? normalizeManifestTimestamp(f.updated_at ?? manifestUpdatedAt, now) : now;
        const actor = preserveMeta
          ? (typeof f.last_actor === "string" && f.last_actor.trim() ? f.last_actor.trim() : manifestActor || auth.agentId)
          : auth.agentId;
        // D-1: restore the original note id (its history and graph edges point at it) only when it
        // is well-formed and no other note already owns it.
        // The `.md` file itself never carries an id; the manifest does. Take either, preferring the
        // explicit file field (a caller may hand-write one).
        const wantedIdRaw =
          typeof f.id === "string" && f.id.trim() ? f.id.trim() : typeof manifestNote?.id === "string" ? manifestNote.id.trim() : "";
        const wantedId = preserveMeta ? wantedIdRaw : "";
        let noteId = crypto.randomUUID();
        if (wantedId && NOTE_ID_RE.test(wantedId)) {
          const owner = await deps.storage.first<{ id: string; ingest_hash: string | null }>(
            "SELECT id, ingest_hash FROM memos WHERE id = ?",
            [wantedId],
          );
          if (!owner || owner.ingest_hash === hash) noteId = wantedId;
        }
        validated.push({
          id: noteId,
          manifestId: wantedId,
          path: f.path,
          clean,
          hash,
          tags,
          createdAt,
          updatedAt,
          actor,
          folder,
          pinned,
          status,
          comments,
          fromManifest: Boolean(preserveMeta && manifestNote),
        });
      }
      // Writes collect into ONE batch: D1 runs a batch in a transaction and the Node adapter
      // wraps it in BEGIN/COMMIT, so a failure halfway leaves zero memos, comments or edges
      // behind instead of the partial 200 the old per-row loop produced (Manus #2).
      const statements: StatementSpec[] = [];
      const batchHashes = new Set<string>();
      const batchIds = new Set<string>();
      const batchCommentIds = new Set<string>();
      /** manifest id -> the id this import actually used (a clash gets a fresh one). */
      const idRemap = new Map<string, string>();
      for (const item of validated) {
        // Two files in one payload may claim the same restored id: the first keeps it, the second
        // gets a fresh one (dropping it would lose a note, and reusing it would fail the batch).
        if (batchIds.has(item.id) && !batchHashes.has(item.hash)) item.id = crypto.randomUUID();
        if (item.manifestId && item.manifestId !== item.id) idRemap.set(item.manifestId, item.id);
        const inBatch = batchHashes.has(item.hash) || batchIds.has(item.id);
        const exists = inBatch
          ? null
          : await deps.storage.first<{ id: string; status: string }>(
              "SELECT id, status FROM memos WHERE ingest_hash = ? OR id = ?",
              [item.hash, item.id],
            );
        if (inBatch || exists) {
          if (exists && exists.status === "trashed") {
            // Importing an identical note that sits in the trash restores it.
            statements.push({
              sql: "UPDATE memos SET status = 'normal', deleted_at = NULL, last_actor = ?, updated_at = ? WHERE id = ?",
              params: [item.actor, now, exists.id],
            });
            restored++;
            wikilinkSources.push({ id: exists.id, markdown: item.clean });
            vectorTargets.push({ id: exists.id, title: extractTitle(item.clean), body: item.clean });
          } else {
            // Already present, either in the store or twice inside this same payload.
            skipped++;
            skippedDetail.push({ path: item.path, reason: "duplicate" });
          }
          continue;
        }
        batchHashes.add(item.hash);
        batchIds.add(item.id);
        statements.push({
          sql: `INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, ingest_hash, created_at, updated_at, folder, pinned)
                VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
          params: [
            item.id,
            item.clean,
            extractTitle(item.clean),
            extractSummaryL0(item.clean),
            JSON.stringify(extractHeadingsL1(item.clean)),
            JSON.stringify(item.tags),
            item.actor,
            item.status,
            item.hash,
            item.createdAt,
            item.updatedAt,
            item.folder,
            item.pinned,
          ],
        });
        for (const cm of item.comments) {
          // A manifest may carry the same comment id twice; a repeated id is one comment.
          if (batchCommentIds.has(cm.id)) continue;
          batchCommentIds.add(cm.id);
          statements.push({
            sql: "INSERT OR IGNORE INTO comments (id, memo_id, content, author, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            params: [cm.id, item.id, cm.content, cm.author, cm.created_at, cm.updated_at],
          });
        }
        imported++;
        if (item.fromManifest) manifestRestored++;
        wikilinkSources.push({ id: item.id, markdown: item.clean });
        vectorTargets.push({ id: item.id, title: extractTitle(item.clean), body: item.clean });
      }
      // D-1: our own export writes each note's edges into `_braidlog/manifest.json` rather than a
      // top-level list, so a round trip used to lose the whole graph. Each edge appears once as an
      // "out" entry (and again as an "in" entry on the far note), so they are deduplicated by id.
      type PendingEdge = {
        id?: string;
        src: string;
        rel: string;
        dst: string;
        cardinality?: string;
        valid_from?: string | null;
        valid_until?: string | null;
        memo_id?: string | null;
      };
      const pendingEdges: PendingEdge[] = [];
      if (auth.role === "admin" && Array.isArray(body.edges)) {
        for (const e of body.edges) {
          if (!e?.src || !e?.rel || !e?.dst) continue;
          pendingEdges.push({ src: e.src, rel: e.rel, dst: e.dst, cardinality: e.cardinality, valid_from: e.valid_from, valid_until: e.valid_until, memo_id: e.memo_id });
        }
      }
      if (preserveMeta) {
        const seenEdgeIds = new Set<string>();
        for (const note of manifestByFile.values()) {
          const noteEdges = Array.isArray(note.edges) ? note.edges : [];
          for (const raw of noteEdges) {
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
            const e = raw as Record<string, unknown>;
            const id = typeof e.id === "string" ? e.id : "";
            const src = typeof e.src_id === "string" ? e.src_id : "";
            const rel = typeof e.rel === "string" ? e.rel : "";
            const dst = typeof e.dst_id === "string" ? e.dst_id : "";
            if (!id || !src || !rel || !dst || seenEdgeIds.has(id)) continue;
            seenEdgeIds.add(id);
            const card = e.cardinality === "single" || e.cardinality === "multi" ? e.cardinality : "single";
            pendingEdges.push({
              id,
              src,
              rel,
              dst,
              cardinality: card,
              valid_from: typeof e.valid_from === "string" ? e.valid_from : null,
              valid_until: typeof e.valid_until === "string" ? e.valid_until : null,
              memo_id: typeof e.memo_id === "string" ? e.memo_id : null,
            });
          }
        }
      }
      let edgesImported = 0;
      const batchEdges = new Set<string>();
      const batchEdgeIds = new Set<string>();
      for (const e of pendingEdges) {
        // An edge that pointed at a note whose id had to change follows it to the new id.
        const src = idRemap.get(e.src) ?? e.src;
        const dst = idRemap.get(e.dst) ?? e.dst;
        const memoId = e.memo_id ? idRemap.get(e.memo_id) ?? e.memo_id : null;
        const key = [src, e.rel, dst, memoId ?? "", e.valid_from ?? "", e.valid_until ?? ""].join("\u0000");
        if (batchEdges.has(key)) continue;
        const dup = await deps.storage.first(
          "SELECT id FROM edges WHERE src_id = ? AND rel = ? AND dst_id = ? AND COALESCE(memo_id, '') = COALESCE(?, '') AND COALESCE(valid_from, '') = COALESCE(?, '') AND COALESCE(valid_until, '') = COALESCE(?, '')",
          [src, e.rel, dst, memoId, e.valid_from ?? null, e.valid_until ?? null],
        );
        if (dup) continue;
        // A restored edge keeps its id when it is free, so a later export round-trips it again.
        let edgeId = e.id && NOTE_ID_RE.test(e.id) && !batchEdgeIds.has(e.id) ? e.id : crypto.randomUUID();
        if (edgeId === e.id) {
          const taken = await deps.storage.first<{ id: string }>("SELECT id FROM edges WHERE id = ?", [edgeId]);
          if (taken) edgeId = crypto.randomUUID();
        }
        batchEdgeIds.add(edgeId);
        batchEdges.add(key);
        statements.push({
          sql: "INSERT INTO edges (id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
          params: [edgeId, src, e.rel, dst, e.cardinality ?? "single", e.valid_from ?? now, e.valid_until ?? null, memoId, now],
        });
        edgesImported++;
      }
      if (statements.length > 0) {
        try {
          await deps.storage.batch(statements);
        } catch {
          // The transaction rolled back: nothing from this import was kept.
          return c.text(errText("import_failed", 500).body, 500);
        }
      }
      // Imported notes join the vector index like REST/MCP ingests do.
      if (deps.vector) {
        for (const target of vectorTargets) {
          await deps.vector.upsert(target.id, `${target.title}\n${target.body.slice(0, 2000)}`, { title: target.title }).catch(() => {});
        }
      }
      // Wikilink auto-graph (second pass so links inside the same import resolve too).
      let wikilinksMatched = 0;
      try {
        for (const src of wikilinkSources) {
          const synced = await safeSyncWikilinkEdges(src.id, src.markdown);
          wikilinksMatched += synced.added;
        }
        // Notes that already said [[Title]] before this import get their inbound edge.
        for (const src of wikilinkSources) {
          await syncInboundWikilinks(extractTitle(src.markdown), src.id).catch(() => 0);
        }
      } catch {
        // The notes are committed; a graph hiccup must not turn a successful import into a 500.
      }
      await emitChange(c, "note.imported", { id: "", version: null }, auth.agentId, {
        imported,
        skipped,
        edges_imported: edgesImported,
      });
      return c.json({
        ok: true,
        imported,
        skipped,
        skipped_detail: skippedDetail,
        restored,
        manifest_restored: manifestRestored,
        edges_imported: edgesImported,
        wikilink_edges: wikilinksMatched,
      });
    });

    // 12. Obsidian ZIP Export
    app.get(`${prefix}/export/obsidian`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      // Page every table in keyset chunks: an export must not hold the whole workspace in one
      // unbounded SELECT (a big vault would blow the Worker's memory before the ZIP is built).
      const EXPORT_CHUNK = 200;
      const enc = new TextEncoder();
      // The `.md` files stay plain Obsidian notes; `_braidlog/manifest.json` carries what a
      // Markdown file cannot (ids, versions, actors, comments, edges) so the ZIP is also a
      // complete round-trip backup. Import reads that manifest back on the way in.
      const commentRows: Array<{
        id: string;
        memo_id: string;
        content: string;
        author: string;
        created_at: string;
        updated_at: string;
      }> = [];
      for (;;) {
        const last = commentRows[commentRows.length - 1];
        const page = last
          ? await deps.storage.query<(typeof commentRows)[number]>(
              `SELECT id, memo_id, content, author, created_at, updated_at FROM comments
                WHERE (created_at > ? OR (created_at = ? AND id > ?))
                ORDER BY created_at ASC, id ASC LIMIT ?`,
              [last.created_at, last.created_at, last.id, EXPORT_CHUNK],
            )
          : await deps.storage.query<(typeof commentRows)[number]>(
              `SELECT id, memo_id, content, author, created_at, updated_at FROM comments
               ORDER BY created_at ASC, id ASC LIMIT ?`,
              [EXPORT_CHUNK],
            );
        commentRows.push(...page);
        if (page.length < EXPORT_CHUNK) break;
      }
      const edgeRows: Array<{
        id: string;
        src_id: string;
        rel: string;
        dst_id: string;
        cardinality: string;
        valid_from: string | null;
        valid_until: string | null;
        superseded_by: string | null;
        memo_id: string | null;
        created_at: string;
      }> = [];
      for (;;) {
        const last = edgeRows[edgeRows.length - 1];
        const page = last
          ? await deps.storage.query<(typeof edgeRows)[number]>(
              `SELECT id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at FROM edges
                WHERE (created_at > ? OR (created_at = ? AND id > ?))
                ORDER BY created_at ASC, id ASC LIMIT ?`,
              [last.created_at, last.created_at, last.id, EXPORT_CHUNK],
            )
          : await deps.storage.query<(typeof edgeRows)[number]>(
              `SELECT id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at FROM edges
               ORDER BY created_at ASC, id ASC LIMIT ?`,
              [EXPORT_CHUNK],
            );
        edgeRows.push(...page);
        if (page.length < EXPORT_CHUNK) break;
      }
      const commentsByMemo = new Map<string, typeof commentRows>();
      for (const cm of commentRows) {
        const list = commentsByMemo.get(cm.memo_id);
        if (list) list.push(cm);
        else commentsByMemo.set(cm.memo_id, [cm]);
      }
      const edgesByMemo = new Map<string, Array<Record<string, unknown>>>();
      const addEdge = (memoId: string, direction: "out" | "in", e: (typeof edgeRows)[number]) => {
        const entry = {
          direction,
          id: e.id,
          src_id: e.src_id,
          rel: e.rel,
          dst_id: e.dst_id,
          cardinality: e.cardinality,
          valid_from: e.valid_from,
          valid_until: e.valid_until,
          superseded_by: e.superseded_by,
          memo_id: e.memo_id,
          created_at: e.created_at,
        };
        const list = edgesByMemo.get(memoId);
        if (list) list.push(entry);
        else edgesByMemo.set(memoId, [entry]);
      };
      for (const e of edgeRows) {
        addEdge(e.src_id, "out", e);
        if (e.dst_id !== e.src_id) addEdge(e.dst_id, "in", e);
      }
      const usedNames = new Set<string>();
      const files: Array<{ name: string; data: Uint8Array }> = [];
      const manifestNotes: Array<Record<string, unknown>> = [];
      // #4/D-3: notes are turned into entries one page at a time and each page is dropped as soon
      // as it is consumed, so peak memory is one chunk of rows plus the archive itself. The raw
      // size assembled so far is checked against the 48 MiB ceiling before the manifest is added,
      // so a workspace that cannot fit fails fast with 413 instead of dying inside the builder.
      let totalRawBytes = 0;
      let lastKey: { updated_at: string; id: string } | null = null;
      for (;;) {
        const page: MemoRow[] = lastKey
          ? await deps.storage.query<MemoRow>(
              `SELECT * FROM memos WHERE status IN ('normal', 'archived')
                 AND (updated_at < ? OR (updated_at = ? AND id > ?))
               ORDER BY updated_at DESC, id ASC LIMIT ?`,
              [lastKey.updated_at, lastKey.updated_at, lastKey.id, EXPORT_CHUNK],
            )
          : await deps.storage.query<MemoRow>(
              `SELECT * FROM memos WHERE status IN ('normal', 'archived')
               ORDER BY updated_at DESC, id ASC LIMIT ?`,
              [EXPORT_CHUNK],
            );
        if (page.length === 0) break;
        for (const r of page) {
          // `[[Title]]` resolves by file name in Obsidian, so the name must be the bare title.
          // Slice by code point (emoji-safe); control characters never survive into the archive.
          const base =
            [...r.title.replace(/[/\\:*?"<>|]/g, "_").replace(/[\u0000-\u001f\u007f]+/g, " ")].slice(0, 40).join("").trim() ||
            r.id;
          // Folders become real directories in the vault; each segment is cleaned for ZIP safety.
          const folder = (r.folder ?? "")
            .split("/")
            .map((segment: string) => segment.replace(/[\\:*?"<>|\u0000-\u001f]/g, "_").trim())
            .filter(Boolean)
            .slice(0, 8)
            .join("/");
          // D-3: uniqueness is decided on the *sanitised* entry name. Two titles that differ only in
          // a control character collapse to the same `X.md` once cleaned, and a ZIP with two
          // identical names silently loses one of them on extraction.
          let name = base;
          let fileName = sanitizeZipEntryName(folder ? `${folder}/${name}.md` : `${name}.md`);
          for (let attempt = 2; usedNames.has(fileName.toLowerCase()); attempt++) {
            name = `${base} (${attempt})`;
            fileName = sanitizeZipEntryName(folder ? `${folder}/${name}.md` : `${name}.md`);
          }
          usedNames.add(fileName.toLowerCase());
          // Frontmatter keeps tags alive across an Obsidian round trip (export -> import).
          let tags: string[] = [];
          try {
            const parsed = JSON.parse(r.tags_json || "[]") as unknown;
            if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === "string");
          } catch {
            tags = [];
          }
          const frontmatter = tags.length > 0 ? `---\ntags: [${tags.map((t) => JSON.stringify(t)).join(", ")}]\n---\n\n` : "";
          const data = enc.encode(frontmatter + r.content);
          totalRawBytes += data.byteLength;
          if (totalRawBytes > ZIP_LIMITS.maxTotalBytes) {
            return c.text(errText("export_too_large", 413).body, 413);
          }
          files.push({ name: fileName, data });
          manifestNotes.push({
            id: r.id,
            title: r.title,
            file: fileName,
            folder: r.folder ?? "",
            pinned: Boolean(r.pinned),
            status: r.status,
            version: r.version,
            created_at: r.created_at,
            updated_at: r.updated_at,
            last_actor: r.last_actor,
            tags,
            comments: (commentsByMemo.get(r.id) ?? []).map((cm) => ({
              id: cm.id,
              author: cm.author,
              content: cm.content,
              created_at: cm.created_at,
              updated_at: cm.updated_at,
            })),
            edges: edgesByMemo.get(r.id) ?? [],
          });
        }
        const tail: MemoRow = page[page.length - 1];
        lastKey = { updated_at: tail.updated_at, id: tail.id };
        if (page.length < EXPORT_CHUNK) break;
      }
      const manifest = {
        format: "braidlog",
        version: 1,
        app_version: "2.0.0",
        exported_at: new Date().toISOString(),
        note_count: manifestNotes.length,
        notes: manifestNotes,
      };
      files.push({ name: "_braidlog/manifest.json", data: enc.encode(`${JSON.stringify(manifest, null, 2)}\n`) });
      let zip: Awaited<ReturnType<typeof buildZip>>;
      try {
        // Deflate (method 8) keeps the backup small; entry count and size limits are enforced
        // inside the builder so a hostile workspace cannot produce a runaway archive.
        zip = await buildZip(files.map((file) => ({ name: sanitizeZipEntryName(file.name), data: file.data })));
      } catch (err) {
        if (err instanceof ZipLimitError) return c.text(errText("export_too_large", 413).body, 413);
        return c.text(errText("export_failed", 500).body, 500);
      }
      return new Response(zip.data, {
        status: 200,
        headers: {
          "Content-Type": "application/zip",
          "Content-Encoding": "identity",
          "Content-Disposition": 'attachment; filename="braidlog-obsidian.zip"',
          "X-Zip-Method": String(zip.method),
          "X-Zip-Entries": String(zip.entries),
        },
      });
    });

    // 13. Insights (Grok XAI_API_KEY first, fallback AI / deterministic summary)
    app.post(`${prefix}/app/insights`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const body = (await c.req.json().catch(() => null)) as
        | { content?: string; prompt?: string; memo_id?: string }
        | null;
      // Either an explicit body or a note id. With a memo id the content and the version it was
      // generated from are read here, so the stored insight can say exactly what it summarises.
      const target = (body?.memo_id ?? "").trim();
      let content = body?.content?.trim() ?? "";
      let memoId: string | null = null;
      let baseVersion: number | null = null;
      if (target) {
        const row = await deps.storage.first<{ id: string; content: string; version: number; status: string }>(
          "SELECT id, content, version, status FROM memos WHERE id = ?",
          [target],
        );
        if (!row || row.status === "trashed") return c.text(errText("page_not_found", 404).body, 404);
        memoId = row.id;
        baseVersion = row.version;
        if (!content) content = row.content;
      }
      if (!content) return c.text(errText("empty_content", 400).body, 400);

      const result = deps.ai
        ? { ...(await deps.ai.summarize(content, body?.prompt)) }
        : { model: "deterministic-l0", summary: `### Summary\n\n${extractSummaryL0(content, 240)}` };
      const summary = String((result as { summary?: unknown }).summary ?? "");
      const generatedAt = new Date().toISOString();

      // Persisting is best-effort: a database that has not run migration 0007 still answers with
      // the insight, and the reader simply does not get it back on the next open.
      if (memoId) {
        const write = () =>
          deps.storage.execute(
            "UPDATE memos SET insight_md = ?, insight_version = ?, insight_updated_at = ? WHERE id = ?",
            [summary, baseVersion, generatedAt, memoId],
          );
        try {
          await write();
        } catch {
          // A D1 database whose migrations were applied without the D1 permission (a deploy-only
          // API token) has no insight columns yet: add them once per isolate, then retry.
          try {
            await ensureInsightColumns();
            await write();
          } catch {
            // still pre-0007: the insight is returned, just not stored
          }
        }
      }
      return c.json({
        ok: true,
        ...result,
        memo_id: memoId,
        insight_version: memoId ? baseVersion : null,
        insight_updated_at: memoId ? generatedAt : null,
      });
    });

    // 14. MCP JSON-RPC 2.0
    app.post(`${prefix}/mcp`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      // Audit #1: the same capped reader ingest/import use. A declared Content-Length was the
      // only size check here, so a `Transfer-Encoding: chunked` body was buffered whole by
      // `c.req.text()` before the 1 MiB check ever ran. The stream is now counted as it arrives.
      const readMcp = await readTextWithLimit(c, 1_048_576).catch(() => null);
      if (!readMcp || !readMcp.ok) {
        return c.text("ERR|mcp_payload_too_large", 413);
      }
      const rawMcp = readMcp.text;
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawMcp);
      } catch {
        // K4: an unparseable body is a JSON-RPC Parse error (-32700), distinct from Invalid Request.
        // JSON-RPC over HTTP: the transport succeeded, so the status stays 200 and the
        // error lives in the body (MCP clients read `error.code`, not the HTTP status).
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 200);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, 200);
      }
      const rpc = parsed as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
      const rawId = rpc.id;
      if (rawId !== undefined && rawId !== null && typeof rawId !== "string" && typeof rawId !== "number") {
        return c.json(
          { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request: id must be a string, number or null" } },
          200,
        );
      }
      const rpcId: string | number | null = typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
      // #8: `jsonrpc` is not optional in JSON-RPC 2.0. A request without it (or announcing "1.0")
      // is an Invalid Request — and, like every protocol error, it still answers HTTP 200.
      if (rpc.jsonrpc !== "2.0") {
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32600, message: 'Invalid Request: jsonrpc must be "2.0"' } },
          200,
        );
      }
      if (typeof rpc.method !== "string" || rpc.method.trim() === "") {
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32600, message: "Invalid Request: method must be a non-empty string" } },
          200,
        );
      }
      const method = rpc.method;
      // A request with no id, or a notifications/* method, is a notification: 202 with no body.
      if (rawId === undefined || method.startsWith("notifications/")) {
        return c.body(null, 202);
      }
      // Every JSON-RPC error is delivered with HTTP 200: the call was accepted and the
      // failure is a protocol-level result (`error.code`), never a transport error.
      const rpcError = (code: number, message: string, errCode?: string) =>
        c.json({ jsonrpc: "2.0", id: rpcId, error: { code, message, ...(errCode ? { data: `ERR|${errCode}` } : {}) } }, 200);

      // #11: a storage exception inside a tool must answer `-32603` with the request's own id,
      // not Hono's plain-text 500 — an MCP client only understands the JSON-RPC envelope.
      try {
        if (method === "initialize") {
          // #9: `params` is optional, but when it is present it must be an object. A string or an
          // array is a client bug worth naming (-32602) instead of ignoring until the handshake
          // looks mysteriously broken.
          const initParams = rpc.params;
          if (initParams !== undefined && (initParams === null || typeof initParams !== "object" || Array.isArray(initParams))) {
            return rpcError(-32602, "Invalid params: initialize params must be an object");
          }
          const params = (initParams ?? {}) as Record<string, unknown>;
          if (params.protocolVersion !== undefined && typeof params.protocolVersion !== "string") {
            return rpcError(-32602, "Invalid params: protocolVersion must be a string");
          }
          if (params.clientInfo !== undefined) {
            const info = params.clientInfo;
            if (!info || typeof info !== "object" || Array.isArray(info) || typeof (info as Record<string, unknown>).name !== "string") {
              return rpcError(-32602, "Invalid params: clientInfo must be an object with a name");
            }
          }
          return c.json({
            jsonrpc: "2.0",
            id: rpcId,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "braidlog", version: "2.0.0" },
              capabilities: { tools: {} },
            },
          });
        }
        if (method === "tools/list") {
          return c.json({
            jsonrpc: "2.0",
            id: rpcId,
            result: {
              tools: [
                { name: "query_notes", description: "Search notes with L0 summaries (q is required; optional limit 1..50)", inputSchema: { type: "object", properties: { q: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["q"] } },
                { name: "read_note", description: "Read note by ID", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
                { name: "ingest_note", description: "Create note", inputSchema: { type: "object", properties: { content: { type: "string" } }, required: ["content"] } },
              ],
            },
          });
        }
        if (method === "tools/call") {
          // #10: arguments are validated by type, not by `String(...)` coercion. An object sent as
          // `content` used to become "[object Object]" and create a nonsense note.
          if (rpc.params === undefined || rpc.params === null || typeof rpc.params !== "object" || Array.isArray(rpc.params)) {
            return rpcError(-32602, "Invalid params: tools/call requires an object with name and arguments");
          }
          const params = rpc.params as Record<string, unknown>;
          if (typeof params.name !== "string" || params.name.trim() === "") {
            return rpcError(-32602, "Invalid params: tool name must be a non-empty string");
          }
          const name = params.name;
          if (params.arguments !== undefined && (params.arguments === null || typeof params.arguments !== "object" || Array.isArray(params.arguments))) {
            return rpcError(-32602, "Invalid params: arguments must be an object");
          }
          const args = (params.arguments ?? {}) as Record<string, unknown>;
          if (name === "query_notes") {
            if (typeof args.q !== "string") return rpcError(-32602, "Invalid params: q must be a string", "invalid_query");
            // An empty query used to match everything (`instr(content, '') > 0`), which made a
            // stray tool call dump the whole workspace. It is an invalid argument, not a search.
            const q = args.q.trim();
            if (!q) return rpcError(-32602, "Query must not be empty", "invalid_query");
            if (args.limit !== undefined && typeof args.limit !== "number") {
              return rpcError(-32602, "Invalid params: limit must be a number", "invalid_limit");
            }
            const requested = Number(args.limit ?? 10);
            const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), 50) : 10;
            const rows = await deps.storage.query(
              `SELECT id, title, summary_l0, folder, pinned, version, updated_at
                 FROM memos
                WHERE status = 'normal'
                  AND (instr(lower(content), lower(?)) > 0 OR instr(lower(title), lower(?)) > 0)
                ORDER BY pinned DESC, updated_at DESC
                LIMIT ?`,
              [q, q, limit],
            );
            return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(rows) }] } });
          }
          if (name === "read_note") {
            if (typeof args.id !== "string" || !args.id.trim()) {
              return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
            }
            // R5: archived notes are readable over REST (`GET /pages/:id`), so MCP reads them too;
            // only trash stays out of reach.
            const row = await deps.storage.first(
              "SELECT id, title, content, version, status FROM memos WHERE id = ? AND status IN ('normal', 'archived')",
              [args.id.trim()],
            );
            if (!row) return rpcError(-32004, "Note not found");
            return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(row) }] } });
          }
          if (name === "ingest_note") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (auth.role === "read") return rpcError(-32003, "Read-only token cannot create notes", "forbidden_read_only_token");
            if (typeof args.content !== "string") {
              return rpcError(-32602, "Invalid params: content must be a string", "invalid_content");
            }
            const content = stripFrontmatter(args.content);
            if (!content.trim()) return rpcError(-32602, "Empty content", "empty_content");
            const hash = await sha256Hex(content);
            const existing = await deps.storage.first<{ id: string; version: number; status: string }>(
              "SELECT id, version, status FROM memos WHERE ingest_hash = ?",
              [hash],
            );
            if (existing) {
              const text = async (body: Record<string, unknown>) =>
                c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(body) }] } });
              if (existing.status === "trashed") {
                // M2: dedup must restore a trashed note exactly like REST POST /ingest.
                await deps.storage.execute(
                  "UPDATE memos SET status = 'normal', deleted_at = NULL, last_actor = ?, updated_at = ? WHERE id = ?",
                  [auth.agentId, new Date().toISOString(), existing.id],
                );
                await safeSyncWikilinkEdges(existing.id, content);
                await syncInboundWikilinks(extractTitle(content), existing.id).catch(() => 0);
                await emitChange(c, "note.restored", { id: existing.id, title: extractTitle(content), version: existing.version }, auth.agentId, {
                  via: "mcp_dedup_restore",
                });
                return text({ ok: true, id: existing.id, version: existing.version, dedup: 1, restored: 1 });
              }
              await safeSyncWikilinkEdges(existing.id, content);
              return text({ ok: true, id: existing.id, version: existing.version, dedup: 1 });
            }
            const id = crypto.randomUUID();
            const now = new Date().toISOString();
            const title = extractTitle(content);
            try {
              await deps.storage.execute(
                "INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, ingest_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'normal', ?, ?, ?)",
                [id, content, title, extractSummaryL0(content), JSON.stringify(extractHeadingsL1(content)), JSON.stringify(extractTags(content)), auth.agentId, hash, now, now],
              );
            } catch {
              const race = await deps.storage.first<{ id: string; version: number }>("SELECT id, version FROM memos WHERE ingest_hash = ?", [hash]);
              if (race) {
                return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, id: race.id, version: race.version, dedup: 1 }) }] } });
              }
              return rpcError(-32603, "Could not create the note", "ingest_failed");
            }
            // M2: a new MCP note gets the same vector + wikilink work as a REST ingest.
            if (deps.vector) {
              await deps.vector.upsert(id, `${title}\n${extractSummaryL0(content)}\n${content.slice(0, 2000)}`, { title }).catch(() => {});
            }
            await safeSyncWikilinkEdges(id, content);
            await syncInboundWikilinks(title, id).catch(() => 0);
            await emitChange(c, "note.created", { id, title, version: 1 }, auth.agentId, { via: "mcp" });
            return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, id, version: 1, dedup: 0, actor: auth.agentId }) }] } });
          }
          return rpcError(-32602, `Unknown tool: ${name}`);
        }
        return rpcError(-32601, "Method not found");
      } catch (err) {
        console.error("braidlog mcp error", err);
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32603, message: "Internal error", data: "ERR|internal_error" } },
          200,
        );
      }
    });
  }

  registerApiRoutes("/api/v1");
  registerApiRoutes("/api");

  // Compact agent discovery file (llms.txt convention), zero personal data.
  app.get("/llms.txt", (c) => {
    const body = [
      "# Braidlog — Human + AI Agents Hub",
      "> Where human insight and AI agents' memories braid into one living log. Shared SQLite/D1 workspace with byte-level tokenomics.",
      "",
      "- Agent guide: GET /api/v1/agent/guide",
      "- OpenAPI 3.1: GET /api/v1/openapi.json",
      "- MCP JSON-RPC 2.0: POST /api/v1/mcp",
      "- Cheap search: GET /api/v1/query?q=<keyword>&limit=5 (L0 summaries)",
      "- Compact wire format: GET /api/v1/query?q=<keyword>&format=toon (also works for list mode without q)",
      "- Layered read: GET /api/v1/pages/<id>?view=summary|outline|full (ETag/304)",
      "- Incremental diff: GET /api/v1/pages/<id>?since_version=<N> (changed_blocks only)",
      "- Keyset paging: GET /api/v1/query?cursor=<updated_at>|<id> (list mode, returns next_cursor)",
      "- Wikilink graph: [[Title]] mentions auto-sync `wikilink` edges (read GET /api/v1/graph/<id>)",
      "- Ingest: POST /api/v1/ingest (Bearer write token; identity is token-derived)",
      "- Attachments: POST /api/v1/files (multipart `file`), GET /api/v1/files/<key>",
      "- Telemetry: GET /api/v1/agent/stats",
      "- Who am I: GET /api/v1/auth/me (agent_id, role)",
      "- Tokens (admin): GET/POST /api/v1/tokens, PATCH/DELETE /api/v1/tokens/<id>; `bl_` token shown once",
      "- Trash: GET /api/v1/trash · restore POST /api/v1/pages/<id>/restore · purge DELETE /api/v1/pages/<id>?hard=true",
      "- History: GET /api/v1/pages/<id>/history (snapshots, newest first)",
      "- Comments: GET/POST /api/v1/pages/<id>/comments",
      "- Folders & tags: `folder` on ingest/PUT/PATCH · GET /api/v1/folders · GET /api/v1/tags (counts)",
      "- Pin & archive: POST /api/v1/pages/<id>/pin|/unpin|/archive|/unarchive · PATCH /pages/<id>",
      "- Realtime: GET /api/v1/events/stream (SSE) · admin webhooks GET/POST /api/v1/webhooks, DELETE /webhooks/<id>, POST /webhooks/<id>/test",
      "- Workspace graph: GET /api/v1/graph?limit=400&history=1 (nodes + edges for the graph view)",
      "- Scoped list: GET /api/v1/query?status=normal|archived|all&folder=<path>&actor=<id>&tag=<tag> (pinned first)",
      "- Activity: GET /api/v1/activity?limit=50 (recent edits + comments)",
      "- Token expiry: POST /api/v1/tokens { expires_in_days } · expired -> 401 ERR|token_expired",
      "- Health: GET /api/v1/health",
      "- Skill: skills/braidlog/SKILL.md + scripts/sn.mjs",
      "",
      "Identity comes from the Bearer token only. Errors follow `ERR|<code>`. No credentials in this file.",
    ].join("\n");
    return c.text(`${body}\n`, 200, { "Content-Type": "text/plain; charset=utf-8" });
  });

  app.get("/api/v1/openapi.json", (c) => {
    const doc = app.getOpenAPIDocument({
      openapi: "3.1.0",
      info: {
        title: "Braidlog — Human + AI Agents Collaboration Hub",
        version: "2.0.0",
        description: "Braidlog braids human insight and multiple AI agents' memories into one living log: a shared workspace with byte-level tokenomics and SQLite portability.",
      },
    });
    doc.paths = {
      ...doc.paths,
      "/api/v1/query": {
        get: {
          summary: "Search notes (FTS5 -> Vector -> AI synonym, cached + daily cap) or list notes; ?format=toon compact wire format, ?cursor= keyset paging",
          parameters: [
            { name: "q", in: "query", required: false, schema: { type: "string" } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 50 } },
            { name: "offset", in: "query", required: false, schema: { type: "integer", minimum: 0 } },
            {
              name: "cursor",
              in: "query",
              required: false,
              description: "`<pinned>|<updated_at>|<id>` keyset cursor for list mode (ISO or D1 `YYYY-MM-DD HH:MM:SS`), or `off|<n>` for search results; `next_cursor` and `has_more` say whether more rows remain",
              schema: { type: "string" },
            },
            {
              name: "format",
              in: "query",
              required: false,
              description: "`toon` returns `OK|mode=...|total=...|limit=...|offset=...` + `id|title|summary_l0` lines for search and list mode",
              schema: { type: "string", enum: ["json", "toon"] },
            },
            {
              name: "status",
              in: "query",
              required: false,
              description: "`normal` (default), `archived` or `all` (both live and archived; trash stays behind /trash)",
              schema: { type: "string", enum: ["normal", "archived", "all"] },
            },
            {
              name: "folder",
              in: "query",
              required: false,
              description: "Exact folder path or any descendant (`work` also matches `work/auction`); `folder=` selects the root",
              schema: { type: "string" },
            },
            {
              name: "actor",
              in: "query",
              required: false,
              description: "Only notes last edited by this agent id",
              schema: { type: "string" },
            },
            {
              name: "tag",
              in: "query",
              required: false,
              description: "Only notes carrying this exact tag (applies across the whole workspace, not just the current page)",
              schema: { type: "string" },
            },
          ],
          responses: { "200": { description: "Query results" } },
        },
      },
      "/api/v1/pages/{id}": {
        get: {
          summary: "Read note (ETag/304, view=summary|outline|full, `tags` included, ?since_version=<N> incremental block diff)",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "view", in: "query", required: false, schema: { type: "string", enum: ["summary", "outline", "full"] } },
            {
              name: "since_version",
              in: "query",
              required: false,
              description: "Positive integer. Returns `{ mode: \"diff\", changed_blocks, removed_block_ids, unchanged_count }`; falls back to full with `diff_fallback: \"snapshot_not_found\"` when no snapshot exists",
              schema: { type: "integer", minimum: 1 },
            },
          ],
          responses: { "200": { description: "Page detail" }, "404": { description: "Not found" } },
        },
        put: {
          summary: "Full markdown replace with optimistic locking (`expected_version`), optional folder/pinned/status/tags (max 40 tags), and wikilink graph auto-sync; a frontmatter-only body answers 400 ERR|empty_content; body capped at 1 MiB -> 413 ERR|payload_too_large",
          responses: { "200": { description: "Updated" }, "409": { description: "Version conflict" }, "413": { description: "Payload too large" } },
        },
        patch: {
          summary: "Organise a note without editing its body: `{ folder?, pinned?, status?, tags? }` (optional `expected_version` guard). Bumps `version`, so a concurrent editor gets 409 ERR|version_conflict",
          responses: { "200": { description: "Updated" }, "400": { description: "Invalid folder/pin/status" }, "409": { description: "Version conflict" } },
        },
        delete: { summary: "Soft delete or admin hard delete (?hard=true; purges unreferenced attachments)", responses: { "200": { description: "Deleted" } } },
      },
      "/api/v1/pages/{id}/blocks": {
        patch: {
          summary: "Optimistic-locked block patch (auto-syncs [[wikilink]] edges). `replace` works for headings/paragraphs/callouts/code (the code fence and language are kept); tables and lists answer 400 ERR|unsupported_block_edit — use PUT.",
          responses: { "200": { description: "Updated" }, "400": { description: "Invalid payload or unsupported block edit" }, "409": { description: "Version conflict" } },
        },
      },
      "/api/v1/pages/{id}/pin": { post: { summary: "Pin a note (pinned notes sort first in /query)", responses: { "200": { description: "Pinned" }, "404": { description: "Not found" } } } },
      "/api/v1/pages/{id}/unpin": { post: { summary: "Remove a pin", responses: { "200": { description: "Unpinned" } } } },
      "/api/v1/pages/{id}/archive": { post: { summary: "Move a note to the archive (status=archived, still readable with ?status=archived|all)", responses: { "200": { description: "Archived" } } } },
      "/api/v1/pages/{id}/unarchive": { post: { summary: "Bring an archived note back to normal", responses: { "200": { description: "Unarchived" } } } },
      "/api/v1/folders": { get: { summary: "Distinct folder paths with live-note counts and flattened ancestor `paths` (read+; public in the demo)", responses: { "200": { description: "Folders" } } } },
      "/api/v1/tags": { get: { summary: "Every tag with its note count, newest first by count; `status`/`folder`/`actor`/`pinned` take the same scope as /query so a count is exactly the list that tag opens (read+; public in the demo)", responses: { "200": { description: "Tags" } } } },
      "/api/v1/activity": {
        get: {
          summary: "Recent edit/comment timeline across live notes (read+; public in the demo)",
          parameters: [
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200 } },
            { name: "memo_id", in: "query", required: false, schema: { type: "string" } },
            { name: "actor", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Activity timeline" } },
        },
      },
      "/api/v1/pages/{id}/restore": { post: { summary: "Restore soft-deleted note", responses: { "200": { description: "Restored" } } } },
      "/api/v1/pages/{id}/history": {
        get: {
          summary: "Version history: memo_snapshots newest first, plus the current version summary (read+; 404 if the note is missing or trashed). In READ_ONLY_DEMO an anonymous read returns `redacted: true` items without `content`.",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200 } },
          ],
          responses: { "200": { description: "Snapshots" }, "404": { description: "Not found" } },
        },
      },
      "/api/v1/pages/{id}/comments": {
        get: { summary: "List comments (read+; 404 if the note is missing or trashed)", responses: { "200": { description: "Comments" }, "404": { description: "Not found" } } },
        post: {
          summary: "Add a comment (write+; author is the token's agent id; 403 in a read-only demo)",
          responses: { "201": { description: "Created" }, "400": { description: "Empty or oversized comment" }, "403": { description: "Read-only token or demo" }, "404": { description: "Not found" } },
        },
      },
      "/api/v1/trash": { get: { summary: "List trashed notes (authenticated read+ only, never public in the demo)", responses: { "200": { description: "Trashed notes" }, "401": { description: "Unauthorized" } } } },
      "/api/v1/auth/me": { get: { summary: "Current token identity (agent_id, role)", responses: { "200": { description: "Identity" }, "401": { description: "Unauthorized" } } } },
      "/api/v1/tokens": {
        get: { summary: "List agent tokens (admin only; never returns hashes)", responses: { "200": { description: "Tokens" }, "403": { description: "Admin required / read-only demo" } } },
        post: {
          summary: "Issue a token `{ agent_id, role, expires_in_days? }` → `201 { token, expires_at }` — plaintext shown once, only the SHA-256 hash is stored; `0`/`null` = never expires",
          responses: { "201": { description: "Created" }, "400": { description: "Invalid agent_id, role or expiry" }, "403": { description: "Admin required / read-only demo" }, "409": { description: "Agent already has a token" } },
        },
      },
      "/api/v1/tokens/{id}": {
        patch: { summary: "Change a token's role (admin only; the last admin cannot be demoted)", responses: { "200": { description: "Updated" }, "403": { description: "Admin required" }, "404": { description: "Not found" }, "409": { description: "Last admin protected" } } },
        delete: { summary: "Revoke a token (admin only; the last admin cannot be revoked)", responses: { "200": { description: "Revoked" }, "403": { description: "Admin required" }, "404": { description: "Not found" }, "409": { description: "Last admin protected" } } },
      },
      "/api/v1/pages/{id}/reindex": { post: { summary: "Recompute hash/outline/vector index", responses: { "200": { description: "Reindexed" } } } },
      "/api/v1/ingest": { post: { summary: "Create note from Markdown or TOON (auto-syncs [[wikilink]] edges; body capped at 1 MiB -> 413)", responses: { "201": { description: "Created" }, "413": { description: "Payload too large" } } } },
      "/api/v1/files": {
        post: {
          summary: "Upload attachment (multipart field `file`, max 10 MB) — write token required",
          responses: { "201": { description: "Created" }, "403": { description: "Read-only token or read-only demo" }, "501": { description: "Blob storage not configured" } },
        },
      },
      "/api/v1/files/{key}": {
        get: {
          summary: "Serve attachment bytes (immutable cache; safe inline types)",
          responses: { "200": { description: "File bytes" }, "404": { description: "Not found" } },
        },
        delete: {
          summary: "Delete an attachment (admin only; 409 ERR|file_in_use while a non-trashed note links it, ?force=true overrides)",
          parameters: [{ name: "force", in: "query", required: false, schema: { type: "string" } }],
          responses: { "200": { description: "Deleted" }, "403": { description: "Admin role required" }, "404": { description: "Not found" }, "409": { description: "File in use" } },
        },
      },
      "/api/v1/import": { post: { summary: "Bulk import Markdown/Obsidian notes in one transaction (all or nothing). Reads `_braidlog/manifest.json`; an admin token also restores folder, pin, archive state, timestamps and comments. Max 40 tags per note (`400 ERR|too_many_tags`); `skipped_detail` explains every skipped file", responses: { "200": { description: "Imported" }, "400": { description: "Invalid payload or too many tags" }, "500": { description: "ERR|import_failed — the transaction rolled back" } } } },
      "/api/v1/export/obsidian": { get: { summary: "Export all active notes as one Deflate-compressed ZIP (method 8) with `_braidlog/manifest.json`; reads the tables in 200-row keyset chunks and enforces entry count/size limits", responses: { "200": { description: "ZIP archive" }, "413": { description: "ERR|export_too_large" } } } },
      "/api/v1/graph/{id}": { get: { summary: "Read temporal knowledge graph edges (?as_of=)", responses: { "200": { description: "Graph edges" } } } },
      "/api/v1/graph": {
        get: {
          summary: "Whole-workspace graph for the graph view: nodes (live + archived notes) and edges (`history=1` includes ended edges, `as_of=` reads one instant)",
          parameters: [
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 1000 } },
            { name: "edge_limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 10000 } },
            { name: "history", in: "query", required: false, schema: { type: "string", enum: ["1"] } },
            { name: "as_of", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Nodes and edges" } },
        },
      },
      "/api/v1/events/stream": {
        get: {
          summary: "Server-Sent Events stream of note/comment changes (`types=`, `memo_id=`, `Last-Event-ID` replay of the last 200 events)",
          responses: { "200": { description: "text/event-stream" } },
        },
      },
      "/api/v1/webhooks": {
        get: { summary: "List webhook endpoints (admin; the signing secret is never returned)", responses: { "200": { description: "Webhooks" }, "403": { description: "Admin required" } } },
        post: {
          summary: "Register a webhook `{ url, events?, secret?, active? }` → `201 { secret }` (shown once; private/loopback targets refused; deliveries carry `X-Braidlog-Signature: sha256=<hmac>`)",
          responses: { "201": { description: "Created" }, "400": { description: "Invalid URL or events" }, "403": { description: "Admin required" } },
        },
      },
      "/api/v1/webhooks/{id}": { delete: { summary: "Delete a webhook (admin)", responses: { "200": { description: "Deleted" }, "404": { description: "Not found" } } } },
      "/api/v1/webhooks/{id}/test": { post: { summary: "Send one real, signed `webhook.test` delivery (admin)", responses: { "200": { description: "Delivery result" }, "404": { description: "Not found" } } } },
      "/api/v1/agent/stats": { get: { summary: "Per-agent byte telemetry", responses: { "200": { description: "Stats" } } } },
      "/api/v1/app/insights": { post: { summary: "Generate AI insight via Grok / Workers AI", responses: { "200": { description: "Insight" } } } },
      "/api/v1/mcp": { post: { summary: "MCP JSON-RPC 2.0 endpoint", responses: { "200": { description: "JSON-RPC response" } } } },
    };
    return c.json(doc);
  });

  // Unknown `/api*` route or unsupported method: keep the `ERR|<code>` wire format instead of
  // Hono's plain "404 Not Found" (Remy's test report). Non-API paths fall through to the default
  // 404 so the SPA fallback in worker.ts / node.ts still decides what the browser sees.
  app.notFound((c) => {
    if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
      return c.text("ERR|not_found", 404);
    }
    return c.text("404 Not Found", 404);
  });

  return app;
}
