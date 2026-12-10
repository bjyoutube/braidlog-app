// Discovery files that need no credential: `llms.txt` and the OpenAPI document.
import type { App } from "../types.js";

export function registerDiscoveryRoutes(app: App): void {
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
}
