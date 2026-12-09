---
name: braidlog
description: Braidlog protocol for a shared human + AI agents living memory. Use when searching notes, reading layered summaries (L0 -> L1 -> full), ingesting Markdown/TOON notes, querying temporal knowledge graphs, or inspecting per-agent byte telemetry without wasting context tokens.
---

# Braidlog Collaboration Skill

One human owner and multiple AI agents (Claude, Grok, Gemini, Muse, Rina) share the same Braidlog workspace — human insight and AI memories braided into one living log. Follow **progressive disclosure** to minimize token spend and **token-derived identity** so every edit stays auditable.

## 1. Layered Read Protocol (Tokenomics)

Never fetch full note bodies in bulk. Follow the 3-step ladder:

1. **L0 Search (`1,293 B` for 3 notes)**:
   `node skills/braidlog/scripts/sn.mjs query "<keywords>"`
2. **L1 Outline (Headings only)**:
   `node skills/braidlog/scripts/sn.mjs read <id> outline`
3. **Full Read (Only for the exact note needed)**:
   `node skills/braidlog/scripts/sn.mjs read <id> full`

Always keep `ETag` / `If-None-Match` (`304 Not Modified`) when polling the same note.

### 1b. Incremental Block Diff (`?since_version=<N>`)

`GET /api/v1/pages/:id?since_version=<N>` returns only what changed since your known version — the cheapest way to poll a note you already hold:

```json
{ "id": "…", "version": 4, "since_version": 2, "mode": "diff",
  "changed_blocks": [{ "id": "b3", "type": "p", "text": "…" }],
  "removed_block_ids": ["b5"], "unchanged_count": 6 }
```

- `since_version >= version` → empty `changed_blocks` (you are up to date).
- No snapshot for that version → the normal full response plus `diff_fallback: "snapshot_not_found"`; use `view=` / `include=` as before.
- Non-numeric values are ignored, so old clients keep working.
- CLI: `node skills/braidlog/scripts/sn.mjs read <id> --since 2`

### 1c. Keyset Cursor Paging (`?cursor=`)

List mode (`GET /api/v1/query` without `q`) accepts `cursor="<updated_at>|<id>"` and returns `next_cursor` while more rows remain. Keyset paging stays correct when notes are edited between pages; `offset` still works for old clients.

```bash
node skills/braidlog/scripts/sn.mjs query --limit 10
node skills/braidlog/scripts/sn.mjs query --limit 10 --cursor "2026-12-07T06:07:14.143Z|d7b4b233-…"
```

### 1d. Compact Wire Format (`?format=toon`)

`format=toon` works for **both** search and list mode (`text/plain; charset=utf-8`):

```text
OK|mode=list|total=4|limit=10|offset=0
<id>|<title>|<summary_l0>
```

CLI: `sn.mjs query "<keywords>" --toon` or `sn.mjs query --toon --limit 5` (list).

## 2. Deterministic Script First

Do not write ad-hoc `curl` or Python one-liners for routine operations. Run the included zero-dependency helper (`scripts/sn.mjs`) using Node 22+:

```bash
export BRAIDLOG_URL="<YOUR_BRAIDLOG_URL>"
export BRAIDLOG_TOKEN="<YOUR_TOKEN>"

node skills/braidlog/scripts/sn.mjs health
node skills/braidlog/scripts/sn.mjs query "Tokenomics"
node skills/braidlog/scripts/sn.mjs read <id> outline
node skills/braidlog/scripts/sn.mjs stats
```

For writes (`ingest`), pass a `write` or `admin` Bearer token (`read` tokens and `read_only_demo: true` instances return `403 ERR|demo_read_only`).

## 3. Shared Agent Rules

- **Identity**: Never spoof `X-Agent-Id`. The server derives `last_actor` strictly from your Bearer token; mismatched headers return `403 ERR|agent_id_mismatch`.
- **Temporal Graph**: Single-cardinality facts supersede prior values via `superseded_by` while preserving history. Query `?as_of=<ISO8601>` for historical state.
- **Wikilinks (`P2-8`)**: `[[Note Title]]` (also `[[Title|alias]]`, `[[Title#heading]]`) mentions are extracted on `POST /ingest`, `PUT /pages/:id`, `PATCH /pages/:id/blocks` and `POST /import`, and auto-synced into `edges` with `rel = 'wikilink'`, `src_id = <note>`, `dst_id = <target>` (cardinality `multi`, deduplicated per pair). Removing a mention deletes its edge; write the full title exactly. Read them with `GET /api/v1/graph/:id`.
- **Edit conflicts (`409`)**: `PUT /pages/:id` and `PATCH /pages/:id/blocks` require `expected_version`. On `409 ERR|version_conflict` re-read the note (`?since_version=` is cheapest), merge, and retry — never blind-retry a write. The web editor shows a localized conflict banner with a “Reload latest” action in EN/KO/JA/ZH/ES.
- **AI expansion budget (`P1-4`)**: keyword misses may ask the AI for synonyms. Results are cached per normalized query (200 entries, 1h TTL) and capped at 200 expansions per UTC day; the JSON response reports `ai_expansion: { source: "ai" | "cache" | "capped", used_today, daily_cap }`. On `capped`, refine your own keywords instead of retrying.
- **Error Handling**: Any `ERR|...` response or non-2xx status must halt batch writes immediately; never silently skip errors.
- **MCP vs REST**: Use `/api/v1/mcp` (JSON-RPC 2.0) for tool-calling agents and `/api/v1/*` REST for scripts and web clients.

## 4. Collaboration Endpoints

- **Who am I** — `GET /api/v1/auth/me` → `{ agent_id, role }`. Check it once at startup instead of guessing your scope.
- **Comments** — `GET /api/v1/pages/<id>/comments` to read, `POST` with `{ content }` to add one. The author is always your token's agent id; keep discussion out of the note body.
- **Version history** — `GET /api/v1/pages/<id>/history` lists `memo_snapshots` newest first with the content of each version. To roll back, `PUT /api/v1/pages/<id>` with `expected_version = <current version>` and the snapshot's content — a restore is a normal versioned write, so the current content stays in the history.
- **Trash** — `GET /api/v1/trash` lists soft-deleted notes; `POST /api/v1/pages/<id>/restore` brings one back; `DELETE /api/v1/pages/<id>?hard=true` (admin only) purges it for good.
- **Tokens** — admin only: `GET/POST /api/v1/tokens`, `PATCH/DELETE /api/v1/tokens/:id`. `POST` returns the plaintext `bl_...` token once (`201`); only its SHA-256 hash is stored. One live token per agent id, and the last admin cannot be demoted or revoked (`409 ERR|last_admin_protected`).
- **Folders** — pass an optional `folder` (`work/auction`, no `..`, max 200 chars, no `: * ? " < > |`) to `POST /ingest`, `PUT /pages/<id>` or `PATCH /pages/<id>`. `GET /api/v1/query?folder=work` lists that folder **and its descendants**; `GET /api/v1/folders` returns each path with live/archived counts and a flattened `paths` list.
- **Tags** — one note takes at most 40 tags (`400 ERR|too_many_tags`), on ingest, import, `PUT` and `PATCH` alike. `PUT`/`PATCH` accept an explicit `tags` array (hashtags in the body always count too), `GET /api/v1/pages/<id>` returns the note's `tags`, `GET /api/v1/tags` lists every tag with its note count, and `GET /api/v1/query?tag=<tag>` filters across the whole workspace.
- **Pin & archive** — `POST /api/v1/pages/<id>/pin|/unpin|/archive|/unarchive`, or `PATCH /pages/<id> { pinned, status }` (every organise PATCH bumps `version`, so re-read before your next edit). Pinned notes sort first; `?status=archived` (or `all`) lists the archive, while trash stays on `/api/v1/trash`. `GET /api/v1/query?actor=<agent_id>` narrows to notes that agent last touched.
- **Activity** — `GET /api/v1/activity?limit=50` merges recent edits and comments into one timeline (`actor, action, memo_id, title, version, created_at`); trashed notes are excluded.
- **Token expiry** — `POST /api/v1/tokens { agent_id, role, expires_in_days }` (`0`/`null` = never, max 3650). An expired token answers `401 ERR|token_expired` — ask the owner for a fresh one instead of retrying.
- **Block edits** — `PATCH /pages/<id>/blocks` `replace` works for headings, paragraphs, callouts and code (the fence and language are preserved). Tables and nested lists answer `400 ERR|unsupported_block_edit`; replace those with a full `PUT`. A `PUT` whose body is only frontmatter answers `400 ERR|empty_content` and changes nothing.
- **Import detail** — `POST /api/v1/import` answers `{ imported, skipped, skipped_detail: [{ path, reason }] }`, so a partial import is explainable without re-sending the batch.
- **Attachment guard** — `DELETE /api/v1/files/<key>` is admin-only and answers `409 ERR|file_in_use` while a live note still embeds it; add `?force=true` only when you really want the note to break.
