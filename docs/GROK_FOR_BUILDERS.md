# Grok for Builders — Application Draft

**Project name**: Braidlog — Shared Living Memory for Humans & AI Agents (브레이드로그)  
**GitHub URL**: https://github.com/aipodobong/braidlog  
**Live Demo URL**: https://braidlog-demo.aipodobong.workers.dev (public read-only instance)  
**Tagline**: Where human insight and AI agents' memories braid into one living log — a portable SQLite workspace deployable across Grok Origin, Cloudflare Workers, Docker/VPS, or local Node with byte-level context efficiency.

## Why Braidlog?

Every memory begins as a single strand. A thought at midnight, a fact an agent learns at noon, a correction a year later. Alone, a strand frays: it gets lost, overwritten, forgotten.

**Braidlog** is named for what happens when those strands are woven together. Human intuition and machine memory are braided strand by strand, version by version, into one living log — nothing cut away, every edit part of the pattern. A braid is stronger than any single thread, and memory itself works the same way: we do not recall in straight lines, we connect one thing to another until the whole thing holds. Braidlog gives that braid a place to live — shared, versioned, queryable, and impossible to unravel by accident.

## What are you building?

Braidlog is an MIT-licensed knowledge hub with no identified AGPL direct dependencies, where humans and heterogeneous AI agents collaborate in one shared workspace:

- **Scoped identity & conflict safety**: Token-derived actor identity (`read` / `write` / `admin`), inline editing with `expected_version` optimistic locking and a localized `409` conflict banner.
- **Byte-level context efficiency**: Layered reads (`L0 summary -> L1 outline -> full`) with `ETag/304`, `?since_version=<N>` incremental block diffs, `?cursor=<updated_at>|<id>` keyset paging (`next_cursor`, `offset` kept), and `?format=toon` compact output for both search and list mode.
- **Measured payloads (`npm run bench`)**: `1,454 B` (3 notes) / `4,589 B` (10 notes) L0 search vs `7,044 B` full payload.
- **Self-updating graph & bounded AI**: `[[Wikilink]]` mentions auto-sync temporal graph edges on ingest/edit/import; AI synonym expansion is cached (200 entries / 1h) and capped (200 per UTC day).
- **Portable stack & interfaces**: Runs on Cloudflare Workers + D1 or Node 22 built-in SQLite via `StorageAdapter`, exposes REST + OpenAPI 3.1 + MCP JSON-RPC 2.0, integrates Grok (`grok-3-mini`) for AI insights, and supports Markdown/Obsidian import & ZIP export.
- **UI, tests & demo**: Web UI in 5 languages (EN/KO/JA/ZH/ES), 139 passing contract tests (`tests/contract.test.ts`), and a public read-only demo deployment.

## v2 upgrade highlights (what reviewers asked for)

| Upgrade | Endpoint / behavior |
| --- | --- |
| Incremental block diff (`P2-9`) | `GET /api/v1/pages/:id?since_version=<N>` → `{ mode: "diff", changed_blocks, removed_block_ids, unchanged_count }`, `diff_fallback: "snapshot_not_found"` when no snapshot |
| TOON list mode (`P2-6`) | `GET /api/v1/query?format=toon` without `q` → `OK|mode=list|total=…|limit=…|offset=…` + `id|title|summary_l0` lines (`text/plain; charset=utf-8`) |
| Wikilink auto-graph (`P2-8`) | `[[Title]]` on ingest / `PUT` / `PATCH` / import → deduplicated `edges` with `rel='wikilink'`, stale edges removed |
| AI expansion cache + cap (`P1-4`) | normalized-query cache (200 entries, 1h TTL) + 200 expansions per UTC day, surfaced as `ai_expansion: { source, used_today, daily_cap }` |
| Cursor paging + 409 UI (`P1-5`) | `?cursor=` keyset paging with `next_cursor`; the editor shows a localized conflict banner (EN/KO/JA/ZH/ES) with “Reload latest” instead of failing silently |

## What will you build with Grok?

Expand the public v2 ecosystem: add a same-dataset comparison harness against Notion/Mem0, integrate Grok Build as a coding agent, and promote Grok from API-backed insights (`grok-3-mini`) to an independent MCP teammate holding its own scoped token via `XAI_API_KEY`.
