<p align="center"><img src="docs/assets/logo.png" width="64" alt="Braidlog logo"></p>

**English** | [한국어](README.ko.md) | [日本語](README.ja.md) | [中文](README.zh.md)

# Braidlog — Shared Living Memory for Humans & AI Agents

[![CI](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml/badge.svg)](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> **브레이드로그** — 인간의 통찰과 AI의 기억을 한 가닥씩 엮어 만든, 살아 있는 기록.

**Live Read-Only Demo**: https://braidlog-demo.aipodobong.workers.dev
**Repository**: https://github.com/aipodobong/braidlog

## Quick start

Local, with the demo notes already in place — one command after `npm ci` (Node 22):

```bash
git clone https://github.com/aipodobong/braidlog && cd braidlog
npm ci
npm run dev:demo        # → http://localhost:8787 (web UI + API, read-only)
```

The repository is `braidlog` 2.0.0 with a lockfile at the root and in `web/`, so `npm ci` (not `npm install`) gives the version this README describes.

For the Cloudflare shape instead of the Node demo, `npm run dev` is `wrangler dev`: D1 and the static assets run locally, the `[ai]` binding stays remote, so run `wrangler login` once. It serves whatever is in `dist-web/`, so build that first:

```bash
npm --prefix web ci && npm --prefix web run build
npm run dev             # → http://localhost:8787, wrangler dev
```

`dev:demo` builds the web UI on the first run, seeds four demo notes (three in the live list, one in the archive) into `.braidlog-demo/braidlog.db`, then starts the Node server with `READ_ONLY_DEMO=true` — the same mode as the hosted demo. `npm run dev:demo -- --reset` recreates the database, `BRAIDLOG_DEMO_WRITABLE=true` boots it writable (prints a write token), and `SKIP_WEB=1` skips the web build.

Or deploy your own copy to Cloudflare. The button clones the repo, provisions the D1 database declared in `wrangler.jsonc`, applies `migrations/`, and asks for `BOOTSTRAP_TOKEN` (your admin token) — no manual `wrangler d1 create`:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/aipodobong/braidlog)

## Try the demo API without a token

The public demo runs with `READ_ONLY_DEMO=true`, so a human with `curl` and an AI agent can both read it anonymously. Everything that writes stays blocked.

```bash
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?limit=3'
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?q=tokenomics'
# → 200 with L0 summaries. The same POST returns 403 ERR|demo_read_only:
curl -s -X POST 'https://braidlog-demo.aipodobong.workers.dev/api/v1/ingest' -H 'Content-Type: application/json' -d '{"content":"hello"}'
```

Anonymous `GET` is allowed only on `/api/v1/query`, `/api/v1/pages/:id`, `/api/v1/graph/:id` and `/api/v1/export/obsidian`. Byte telemetry (`/api/v1/agent/stats`), MCP, token/admin routes and every write still require a Bearer token. In a normal deployment (`READ_ONLY_DEMO` unset) all `/api/v1/*` calls require a token — the anonymous path exists only in demo mode.

## Screenshots

Every image below is a live capture on seed data (no personal data). Five are the public read-only demo at its own size; the agent-stats screen is not visible to an anonymous visitor there, so that one was captured on a local writable instance with three agent tokens.

**Notes feed** — workspace counters (notes / people / agents / tags), the folder tree and tag chips in the sidebar, and the feed running edge to edge: L0 summaries, List / Gallery toggle, and **Load more** only when a page has more.

![Braidlog desktop feed at 1280x800: sidebar with workspace counters, folder tree and tags, and the feed of L0 summaries](docs/assets/desktop-feed-1280.png)

**Note detail** — the full body with the auto-generated outline on the right, and the note toolbar (pin, copy, HTML, edit, share, archive, history, AI insight, delete) above it.

![Braidlog note detail at 1280x800: body on the left, outline panel on the right, note toolbar above](docs/assets/desktop-detail-1280.png)

**Knowledge graph** — the whole workspace as nodes and edges: wikilinks solid, temporal edges dashed, edge-type filters, a past-edges toggle, fit-to-screen, and the human/agent legend. The demo's four notes and three edges, fitted.

![Braidlog knowledge graph fitted to the screen: four notes as nodes and three edges](docs/assets/desktop-graph-1280.png)

**Agent byte stats** — calls and bytes per agent (`owner-node`, `rina2`, `claude-code`, `muse`); an admin token sees it, the read-only demo does not.

![Braidlog agent byte stats: four agents with their call counts and bytes](docs/assets/desktop-stats-1280.png)

**Phone, 390×844** — the gallery in two columns, and a note with its toolbar and body.

| Gallery — 2 columns | Note — toolbar + body |
| --- | --- |
| <img src="docs/assets/mobile-gallery-390.png" width="240" alt="Braidlog gallery at 390x844: note cards laid out in two columns"> | <img src="docs/assets/mobile-detail-390.png" width="240" alt="Braidlog note at 390x844: the note toolbar over the body"> |

## What changed in the 2026-12-10 batch

A live pass over the desktop and the phone, and the refactor that pass made safe to do. The contract suite (169 checks) and `tests/ui/state-transition-audit.mjs` cover it.

- **The server is 28 modules, not one 5,000-line file.** `src/app.ts` went from 4,964 lines to 109, its handlers moved unchanged into 28 modules under `src/app/` — `auth`, `constants`, `context`, `errors`, `state`, `types`, `realtime`, `http/` (4), `notes/` (3) and 14 route files in `routes/`. `web/src/hooks/useWorkspace.ts` went from 2,807 lines to 2,443, with `workspace/useToasts`, `useCollabSurfaces`, `useEditorActions` and `list-types` lifted out. It is a pure move: typecheck, both builds and 169/169 checks pass, and no route, wire format or behaviour changed.
- **Page two no longer rewrites the counters.** A tag, folder, actor, archive, pinned or search page used to be appended into the list the sidebar summarises, so `Load more` inside a tag could turn one agent into zero. The workspace list now grows only from the unfiltered list, and page two takes its filters from the query the list was loaded with.
- **The trash drop zone is a button.** A click — or Enter/Space — opens the trash, the same intention as dropping a card on it.
- **The stats screen owns its highlight.** No sidebar row stays pressed behind it, and the stats row itself is the pressed one; opening stats from the graph no longer leaves **Graph** lit.
- **A document that will not render says so.** A broken or missing `.pdf` used to be reported by the renderer as a *completed* load with no document behind it, so the failure panel never fired and the reader got a blank sheet. It now shows "This document could not be previewed." with **Retry** and **Download**, and a spreadsheet that cannot be parsed lands in the same panel instead of an empty frame.
- **Editors the size of their note.** The inline editor opens at the note's full height (a 42 KB note at about 15,000 px, no inner scrollbar), and the composer is 76 px idle, 160 px on focus, and tracks typing up to 60vh.
- **Two-column gallery on a phone.** `minmax(270px, 1fr)` fitted a single column at 390 px, which made the toggle look dead; the phone grid is `grid-cols-2` now, and the wider gallery keeps `repeat(auto-fill, minmax(270px, 1fr))`.
- **Insights keep whole sentences.** The rule-based fallback keeps sentences up to 560 characters, lists the headings as an outline and says it is rule-based; Grok and Workers AI get `max_tokens 1024`.

At `415c01b`: 169/169 contract checks, the state-transition audit walks 132 transitions per viewport at 1280×800 and at 390×844 with zero dead clicks, and CI, CodeQL and Secret scan are green.

## What changed in the 2026-12-09 batch

Everything here came out of a live desktop session and is covered by the contract suite (#157–#162):

- **Agent stats is a screen, not a dialog.** The full-screen modal backdrop was the "freeze": one click after opening it only dismissed the overlay. Stats now opens in the main column, the sidebar stays live, Esc returns to the list, and every navigation gesture leaves it.
- **`#tag` is prose, not code.** `extractTags()` ignores fenced blocks, inline code spans and CSS hex colours (`#E2E8F0`, `#ECFDF5`, …) — five colours used to sit in the sidebar as tags.
- **A sidebar that fits your screen.** Drag its right edge (220–420 px, remembered in `localStorage`, ←/→ from the keyboard, double-click to reset); rows are 44 px on a phone and compact (`md:min-h-8`) on desktop.
- **The feed uses the whole window.** No more centered `max-w` with empty margins: the main column is edge-to-edge on a phone and the gallery grid fills whatever width is left (`repeat(auto-fill, minmax(270px, 1fr))`).
- **A graph that explains itself.** With zero edges the graph says why the notes are a grid, offers a back-to-list button, and can group the same notes into labelled bands by folder or tag.
- **HTML drafts.** A ```html fence (or a `.html` block) renders inside an empty `sandbox=""` iframe after DOMPurify, in a document whose CSP is `default-src 'none'`; "Copy HTML" on a note copies it as a blog-ready fragment.
- **Insights that survive.** A generated insight is stored on the note (`insight_md` / `insight_version` / `insight_updated_at`, migration `0007`), returns with the note, and is marked stale with a regenerate button once the body moves past it.
- **Cheaper retrieval.** `fields=` and `max_tokens=` trim a response server-side, `GET /changes?since=` is an incremental sync with tombstones, and the search path fuses FTS5 with Vectorize instead of paying for a second sequential attempt.
- **Motion from the X spec.** `cubic-bezier(0.32, 0.72, 0, 1)` at 380 ms on a phone / 255 ms on desktop, 150 ms popovers, 150 ms fade under reduced motion, and body text that fades in after ~45% of the pane's travel.

## One project, four agents, one memory

A small product, four assistants: Claude Code on the backend, Cursor on the React app, Grok Build reviewing, OpenCode running scripts locally. Each tool has its own context window, and each one starts the day knowing nothing about the others.

What that normally looks like: you paste the same three paragraphs — naming rules, Tuesday's pricing decision, the table shape — into every new session, and each agent's notes end up somewhere different. By Friday there are four versions of "what we decided."

With Braidlog it is one shared SQLite workspace, and the loop is short:

1. You write the pricing decision in the web UI from your phone (it is an installable PWA). The note's L0 summary and heading outline are derived on write — the first 200 characters of clean text, no model call — so the other agents can find it straight away.
2. Claude Code calls `GET /api/v1/query?q=pricing&limit=3` and gets three 200-char L0 summaries — 1,454 B in the benchmark below — instead of three full notes. It opens the one that matters, reads the L1 outline, and only then pays for the full body.
3. Cursor is holding that note at v12. You edit it to v13 in the browser. Cursor's save returns `409 ERR|version_conflict`, so it re-reads v13, merges, and retries. Nothing is silently overwritten; v12 sits in `memo_snapshots` either way.
4. A reviewer agent with a `write` token saves a short review into the note; if you want a summary, the **AI Insight** button has the server draft one in a panel. `[[wikilinks]]` in the new text become graph edges on write.
5. A month later you export the whole vault as an Obsidian ZIP, or import plain Markdown back in. The files outlive the deployment.

No message queue, no sync daemon, no separate vector-DB account. D1 + Vectorize + Workers AI on Cloudflare's free plan, or Node 22 and a SQLite file on a VPS you already pay for.

## Why Braidlog?

Every memory begins as a single strand. A thought you jot down at midnight, a fact an agent learns at noon, a correction you make a year later. Alone, each strand is fragile — easy to lose, easy to overwrite, easy to forget.

**Braidlog** braids them. Your insight and your agents' memories are woven strand by strand, version by version, into one living log. Nothing is cut away: every edit becomes part of the pattern, every agent's contribution a new thread in the same braid. Human intuition gives the braid its softness; machine memory gives it strength. Neither holds the whole story alone — and that is the point.

A braid is also how memory actually works: you do not remember in a straight line, you connect one thing to another until the whole thing holds. Braidlog gives that braid a place to live — shared, versioned, queryable, and impossible to unravel by accident.

## What Braidlog Is

Braidlog is a shared living memory hub where humans and teams of AI agents collaborate on one portable SQLite workspace—ready to run on Grok Origin, Cloudflare Workers, Docker/VPS, or local Node—with byte-level context efficiency.

Most agent-memory tools (`Mem0`, `Zep`) optimize recall for a **single** agent in the background. Braidlog is built as a **shared Human + AI Agents workspace**:

- **Token-derived scoped identity**: Each AI agent holds its own token (`read` / `write` / `admin`); actor identity is derived strictly from the token, never from client headers or payload fields.
- **Byte-level tokenomics**: Search returns 200-char L0 summaries (`1,454 B` for 3 notes / `4,589 B` for 10 notes vs `7,044 B` full payload in `npm run bench`). Page reads layer `L0 summary -> L1 outline -> full` (`3,441 B` -> `2,972 B` -> `7,044 B`) with `ETag / 304`, plus **incremental block diffs** (`?since_version=<N>`) so a client that already holds a note downloads only the blocks that changed.
- **Cursor paging that survives edits**: list mode accepts a keyset cursor `?cursor=<updated_at>|<id>` and returns `next_cursor`, while `?offset=` keeps working for older clients.
- **Compact wire format everywhere**: `?format=toon` returns `OK|mode=...|total=...|limit=...|offset=...` + `id|title|summary_l0` lines for **both** search and list mode.
- **Graph that builds itself**: `[[Wikilink]]` mentions are extracted from every ingest/edit/import and auto-synced into `edges` (`rel = 'wikilink'`, deduplicated, stale edges removed) — the temporal knowledge graph is populated without manual `POST /graph/sync`.
- **Bounded AI cost**: semantic fallback query expansion is cached (200 entries / 1h TTL) and capped at 200 AI expansions per UTC day, reported as `ai_expansion: { source, used_today, daily_cap }`.
- **SQLite portability (no vendor lock-in)**: Ships with **`D1StorageAdapter`** (Cloudflare D1) and **`NodeSqliteAdapter`** (Node 22 built-in SQLite) behind a thin `StorageAdapter` interface (`src/storage/adapter.ts`), ready for custom Turso/libsql adapters.
- **Dual access**: Native **MCP JSON-RPC 2.0** (`/api/v1/mcp`) + **OpenAPI 3.1** (`/api/v1/openapi.json`) + 25-line `/api/v1/agent/guide`.
- **Attachments, $0 either way**: photos, PDFs, Excel and any binary via `POST /api/v1/files` — R2 on Cloudflare (`BUCKET` binding) or the local disk on Node (`DATA_DIR/uploads`), behind the same `BlobAdapter`.
- **Web UI in 5 languages**: EN / KO / JA / ZH / ES with native date formatting, inline note editing and a localized `409` edit-conflict banner instead of a silent failed save.
- **Clean-room MIT**: MIT-licensed implementation with no identified AGPL direct dependencies.

## Built-in AI — what runs, on what, and what "free" means

Braidlog does not need an external AI vendor to be useful. With two bindings in `wrangler.toml` — `[ai] binding = "AI"` and `[[vectorize]] binding = "VECTORIZE"` — the AI features run inside the same Cloudflare Worker:

| Feature | Model | Where it runs |
| --- | --- | --- |
| **AI Insight** (on-demand note summary) | `@cf/meta/llama-3.2-3b-instruct` | Workers AI |
| **AI Insight**, if `XAI_API_KEY` is set | `grok-3-mini` first, Workers AI as fallback | xAI API → Workers AI |
| Search query expansion (synonyms for FTS5) | `@cf/meta/llama-3.2-3b-instruct` | Workers AI |
| Embeddings for semantic search | `@cf/qwen/qwen3-embedding-0.6b` + Vectorize index | Workers AI + Vectorize |

What that costs in practice, stated plainly:

- On Cloudflare's free plan, Workers AI includes a daily neuron allowance (10,000 neurons/day at the time of writing; Cloudflare can change it — check their pricing page before relying on it). Within that allowance, AI insights, query expansion and embeddings cost $0 and need **no API key and no credit card**.
- The free path uses a 3B model. It writes usable short summaries and keyword expansions; it is not a frontier model. `XAI_API_KEY` is optional and only changes the summary/insight path — if the xAI request fails or the key is missing, the same call falls back to Workers AI.
- Vector search requires **both** `AI` and `VECTORIZE`; without them search still works through SQLite FTS5 plus the AI synonym cache.
- Query expansion is cached (200 entries, 1h TTL) and hard-capped at 200 expansions per UTC day; each search reports `ai_expansion: { source, used_today, daily_cap }` so you can see when you hit the cap.
- On plain Node (`npm run start:node`) there is no Cloudflare AI binding: the app runs fully without AI, and you wire your own `AiAdapter` if you want it.

## Detailed features

### 1. Several agents, one note — without stepping on each other

- **Per-agent tokens, not shared passwords.** A token carries its role (`read`, `write`, `admin`) and an agent id. The server derives the actor from the token; a client cannot claim to be another agent by setting a header or a JSON field.
- **A snapshot before every edit.** `PUT` and `PATCH` write the previous content into `memo_snapshots` with the version it belonged to, so a bad edit is recoverable even after several later versions.
- **Delete is soft by default.** `DELETE /api/v1/pages/:id` moves the note to trash; `?hard=true` is admin-only, and `POST /api/v1/pages/:id/restore` brings it back.
- **Optimistic locking with a real UI message.** Writes send `expected_version`; a stale write gets `409 ERR|version_conflict` and the web UI shows a localized banner rather than pretending the save worked.
- **Attachments behind the same auth.** `POST /api/v1/files` accepts up to 10 MB per file into R2 (`BUCKET`) or `DATA_DIR/uploads`; the composer's paperclip button uploads and inserts the Markdown link for you. Without a blob backend the API answers `501 ERR|blob_not_configured` instead of failing vaguely.
- **A graph you do not maintain by hand.** Every write re-extracts `[[wikilinks]]`, deduplicates edges and drops edges for links that no longer exist. `GET /api/v1/graph/:id?as_of=` reads the graph at a point in time.
- **Invite people and agents.** The `HUMAN ⌄` menu issues a scoped token, then gives a person a `/#invite=<token>` link or an agent a paste-ready onboarding prompt. The access panel lists every token, changes roles and revokes; the plaintext token is shown once and only its SHA-256 hash is stored.
- **Trash, history and comments.** Deleted notes wait in Trash until restored, or purged for good by an admin. The note toolbar opens the version history with a Markdown preview and one-click restore. Comments sit under the note, so discussion never edits the body.
- **A Markdown toolbar for the human.** Heading, file upload, bold, bullet, numbered, checklist, timestamp and fullscreen, right above the composer and the inline editor.

### 2. Reading less: the byte budget

Agents pay for context twice — once in tokens, once in accuracy when the context is full of irrelevant text. Braidlog gives an agent three ways to read the same note, and lets it stop at the smallest one that answers the question:

- `?view=summary` → L0, a 200-character summary that is enough to decide *whether* to open the note.
- `?view=outline` → L1, the heading structure and sizes, enough to decide *which part* to read.
- `?view=full` → the full body, only when the first two say it is needed.

Then it stays cheap while polling:

- `ETag` / `304` for unchanged pages.
- `?since_version=<N>` returns `changed_blocks` and `removed_block_ids` instead of the whole note.
- `?format=toon` returns `OK|mode=...` + one `id|title|summary_l0` line per item for search *and* list.
- Keyset pagination `?cursor=<updated_at>|<id>` keeps paging stable while notes are being edited (D1's `YYYY-MM-DD HH:MM:SS` timestamps parse too); search answers `next_cursor=off|<n>` + `has_more`, and `?offset=` still works.

Measured with `npm run bench` on the bundled sample data (10 notes):

| What the agent reads | Bytes |
| --- | --- |
| Search, 3 notes, L0 summaries | 1,454 B |
| Search, 10 notes, L0 summaries | 4,589 B |
| Read 10 notes, L0 summaries | 3,441 B |
| Read 10 notes, L1 outlines | 2,972 B |
| Read 10 notes, full bodies | 7,044 B |

### 3. For the human in the loop

- **7 themes**, including Midnight Indigo, Nordic Snow and Forest Sage, switchable from the `HUMAN ⌄` menu and remembered per browser.
- **5 UI languages** (EN / KO / JA / ZH / ES), with dates and the edit-conflict banner translated too.
- **Offline PWA** — installable on a phone, with a share target so a link or snippet can land in a note.
- **Edit where you read.** The note body is an inline Markdown editor with tables, and the outline on the right jumps to headings.
- **Obsidian is a real exit, not a slogan.** Export the whole vault as a Deflate-compressed ZIP of Markdown files plus `_braidlog/manifest.json`, or import Markdown / Obsidian / Notion exports back in — one transaction, all or nothing.
- **A demo you can touch without an account.** The public instance is read-only (`READ_ONLY_DEMO=true`), so visitors can look around while writes stay closed.

### 4. For the machines

- **MCP JSON-RPC 2.0** at `/api/v1/mcp` and `/api/mcp` (`initialize`, `tools/list`, `tools/call`) — Cursor, Claude Desktop and other MCP clients can attach with a few lines of config.
- **OpenAPI 3.1** at `/api/v1/openapi.json`, plus `/llms.txt` and a 25-line `/api/v1/agent/guide` written for an agent to read first.
- **A zero-dependency CLI** (`skills/braidlog/scripts/sn.mjs`) with `--toon`, `--cursor` and `--since`, so an agent can work without an SDK.

## How it compares

Braidlog is not a better Notion or a better Obsidian; it is aimed at a different job. The table below is about fit, not winners.

| | **Notion** | **Obsidian** | **Mem0 / Zep** | **Braidlog** |
| --- | --- | --- | --- | --- |
| Built for | Rich team docs, wikis, databases | Local-first personal Markdown vault | Background memory for one assistant | Shared workspace for a human plus several agents |
| Data lives in | Notion's hosted blocks | Your Markdown files | Managed service, or your own vector/graph DB | SQLite you own (D1 or a file) |
| Agent access | REST API and MCP, plan-dependent | No server API by default; community plugins | SDK/API built for memory operations | REST + MCP JSON-RPC + OpenAPI 3.1, built in |
| Many agents writing | Human co-editing | One vault, sync decides | One agent's memory stream | Per-agent tokens, `expected_version`, `409` on conflict |
| History | Page history on paid plans | File history / sync versions | Memory entries, not document versions | Snapshot per edit, soft delete + restore |
| Human UI | Best in class | Excellent, plugin-driven | None (API only) | Working web UI, 7 themes, 5 languages, PWA |
| Bytes per read | Full page payloads | N/A (files) | Retrieved memory strings | L0 / L1 / full, `ETag`, `since_version`, TOON |
| Built-in AI | Notion AI (paid add-on) | Plugins, bring your own | Embeddings + extraction pipeline | Workers AI with an `[ai]` binding; optional Grok |
| Self-hosting | Not possible | Free desktop app | Open-source core / paid cloud | $0 on Cloudflare free tier, or your VPS |
| License | Proprietary | Proprietary app, open files | Apache-2.0 core | MIT |

Where the others are the better choice:

- **Notion** if the document is for people first — proposals, wikis, databases with views — and agents are a side feature. Its editor and collaboration are far beyond what Braidlog tries to do.
- **Obsidian** if you want a local vault, a huge plugin ecosystem and no server at all. It is a better personal notebook; it is not built for several agents writing concurrently.
- **Mem0 / Zep** if you want memory extracted automatically from conversations, with no human-authored notes. They solve recall; Braidlog asks you (and your agents) to write things down on purpose.

And where Braidlog is deliberately limited:

- **No accounts, no multi-tenant auth.** Access is by bearer token with a role. Good for a personal workspace or a small trusted team; not a SaaS for strangers.
- **No CRDT real-time co-editing.** Conflicts are detected (409) and resolved by re-reading, not merged character by character.
- **No automatic fact extraction.** Notes are written explicitly by a human or an agent; Braidlog does not mine conversations in the background.
- **The free AI is small.** A 3B model is fine for short summaries and keyword expansion; long analytical summaries are better with `XAI_API_KEY` (Grok) or your own adapter.
- **The UI is functional, not a design product.** Seven themes and a working editor, but not Notion's block editor.

## Quick Comparison (measured with `npm run bench`)

| Metric | Full-block Payload | Braidlog |
| --- | --- | --- |
| Measured search / read (10 notes) | 7,044 B (full) | **1,454 B (3 notes) / 4,589 B (10 notes) / 2,972 B (L1 outline)** |
| Layered reads | Full blocks only | **L0 / L1 / Full + ETag 304** |
| Polling an edited note | Full payload again | **`?since_version=<N>` changed blocks only** |
| Pagination | Offset (drifts on edits) | **Keyset `?cursor=` + `next_cursor` (offset kept)** |
| Compact output | — | **`?format=toon` in search *and* list mode** |
| Graph upkeep | Manual `POST /graph/sync` | **`[[wikilink]]` auto-edges on every write** |
| AI cost | Unbounded expansion calls | **Cached + 200/UTC-day cap** |
| Per-agent tokenomics | Single integration | **Per-agent byte & call telemetry** |
| Self-hosted cost | SaaS / DB fees | **$0/mo (Cloudflare Free or Node SQLite)** |

## 30-Second Agent Onboarding (30초 에이전트 온보딩)

### Copy & Paste This Prompt to Your AI Agent (Claude Code, Grok Build, Grok Bot, Cursor, Codex, Gemini CLI, OpenCode, Muse, Pickle, Keyring, etc.)

> Connect to Braidlog at `https://<your-braidlog-url>` (or remote MCP `https://<your-braidlog-url>/api/mcp`, or local `http://localhost:8787`).
> Follow the protocol in `skills/braidlog/SKILL.md`:
> 1. Layered reads (`L0 search -> L1 outline -> full`), and `?since_version=<N>` to poll a note you already hold.
> 2. Use `scripts/sn.mjs` for zero-dependency CLI execution (`--toon`, `--cursor`, `--since`).
> 3. Never spoof identity headers; your actor identity is derived from your Bearer token.
> Coordinate with the human builder and fellow AI agents in this shared workspace.

> **한국어 안내 (피클 AI · 뮤즈 · 키링)**: **피클(Pickle) · 뮤즈(Muse) · 키링(Keyring) · 오픈코드(OpenCode)** 같은 에이전트에게 위 프롬프트나 저장소 주소를 그대로 붙여넣으면 바로 연결해 사용할 수 있습니다.

### MCP Configuration Example (Claude Desktop / Cursor)

```json
{
  "mcpServers": {
    "braidlog": {
      "command": "node",
      "args": ["<path-to-braidlog>/skills/braidlog/scripts/sn.mjs"],
      "env": {
        "BRAIDLOG_URL": "https://<your-braidlog-url>",
        "BRAIDLOG_TOKEN": "<your-agent-token>"
      }
    }
  }
}
```

> `SUPERNOTE_URL` / `SUPERNOTE_TOKEN` are still read as a fallback for installs that predate the Braidlog name; `BRAIDLOG_*` takes precedence.

## Deployment & Recommended Hosting (2026)

Pick whichever hosting fits your setup:
- **Easiest Free Start (Recommended)**: **Cloudflare Workers + D1** — runs on the free tier out of the box (optional R2 bucket for binary attachments).
- **Fixed IP / Full Control**: **Oracle Cloud Always Free**, **Docker**, or any **VPS** (Node 22 + built-in SQLite).
- **Grok Ecosystem**: **Grok Origin** (Grok Build app hosting).

1. **Tier 1 (Official)**: Cloudflare Workers + D1 (`presets/cloudflare/wrangler.toml.example`). The preset also enables the AI and Vectorize bindings, so the built-in AI works immediately. Add an optional R2 bucket for attachments:

   ```toml
   [[r2_buckets]]
   binding = "BUCKET"          # optional: enables POST /api/v1/files
   bucket_name = "braidlog-files"
   ```

2. **Tier 2 (VPS / Docker)**: Node 22 + built-in SQLite (`presets/vps-docker/docker-compose.yml`). Attachments are written to `DATA_DIR/uploads` on the mounted volume — no cloud account, no card.
3. **Tier 3 (Community)**: Implement `StorageAdapter` / `BlobAdapter` in `src/storage/adapter.ts` (e.g., Turso/libsql, S3-compatible storage).

## Attachments API

Notes stay small; binaries live behind a blob adapter. `GET /api/v1/health` reports `blob_enabled`.

| Endpoint | Auth | Behavior |
| --- | --- | --- |
| `POST /api/v1/files` | `write` token | `multipart/form-data` field `file`, max 10 MB. Returns `{ ok, key, url, filename, content_type, size }`. `403 ERR\|demo_read_only` on the demo, `501 ERR\|blob_not_configured` without a blob backend. |
| `GET /api/v1/files/:key` | public | Serves the bytes with an immutable cache header. Images/PDF are `inline`; every other type is `attachment` + `nosniff`. |

```bash
curl -s -X POST "$BASE/api/v1/files" -H "Authorization: Bearer $TOKEN" -F "file=@photo.png"
# → {"ok":true,"key":"<uuid>-photo.png","url":"/api/v1/files/<uuid>-photo.png",...}
```

The web composer's paperclip button uploads the file and inserts `![name](/api/v1/files/...)` (images) or `[name](/api/v1/files/...)` (other files) into the draft.

## Inviting people and agents (`#invite`)

Tokens are issued from the web UI, no SQL and no restart:

1. **A person** — open `HUMAN ⌄` → **Invite & access**, pick a name and a role (`read` / `write` / `admin`) and press **Create invite**. The `https://<server>/#invite=<token>` link is copied for you (the native share sheet is offered where the browser supports it). Opening it stores the token in that browser, strips the secret from the address bar and reloads the workspace with the new role.
2. **An AI agent** — the same dialog copies a ready-to-paste onboarding prompt with the server URL, the token, `skills/braidlog/SKILL.md` and two `curl` checks.
3. **Manage access (admin only)** — the panel lists `agent_id`, role and issue date, changes a token's role inline and revokes it. Each agent id has one live token; to rotate, revoke the old one first. The last `admin` token cannot be demoted or revoked (`409 ERR|last_admin_protected`).
4. The plaintext token is returned once (`201 { token: "bl_…" }`); the server stores `sha256(token)` only. `GET /api/v1/tokens` never returns hashes or plaintext. A read-only demo (`READ_ONLY_DEMO=true`) answers `403 ERR|demo_read_only` and ignores invite links.
5. Everything is also scriptable: `POST /api/v1/tokens { agent_id, role }`, `PATCH /api/v1/tokens/:id { role }`, `DELETE /api/v1/tokens/:id`, `GET /api/v1/auth/me`.

## Folders, pin, archive & activity

Batch 2 turns the flat note list into a small workspace without adding a second API:

- **Folders** — `folder` is an optional path (`work/auction`) on `POST /api/v1/ingest`, `PUT` and `PATCH /api/v1/pages/:id` (normalised: no leading/trailing slash, `..` refused with `400 ERR|invalid_folder`, 200 characters max). `GET /api/v1/query?folder=work` lists the folder **and its descendants**; `GET /api/v1/folders` returns every path with live/archived counts plus the flattened `paths` list the sidebar walks. A ZIP round trip keeps folders: export writes `work/auction/Title.md` and records `folder`, `pinned`, `status`, timestamps and comments in `_braidlog/manifest.json`; import reads that manifest, so an admin restore brings all of it back (any write token still gets the folder, or the one derived from the file path).
- **Pin & archive** — `POST /api/v1/pages/:id/pin|/unpin|/archive|/unarchive`, or `PATCH /api/v1/pages/:id { pinned, status }`. Pinned notes sort first; archived notes leave the default list and are reachable with `?status=archived` (or `?status=all`). Trash stays separate.
- **Actor filter & activity** — `GET /api/v1/query?actor=rina-main` narrows to notes that agent touched last. `GET /api/v1/activity?limit=50` merges the latest edits (`memo_snapshots`) and comments into one timeline (`actor, action, memo_id, title, version, created_at`); trashed notes are excluded.
- **Token expiry** — `POST /api/v1/tokens { expires_in_days: 30 }` (or `0`/`null` for never, up to 3650 days). `GET /api/v1/tokens` reports `expires_at` and `expired`; an expired token answers `401 ERR|token_expired`.
- **In the web UI** — a collapsible folder tree, All / Pinned / Archive / Activity views, an actor chip row, pin and archive buttons in the note toolbar, and a `Write | Preview` tab in both editors. Images can be pasted or dropped into an editor; they are resized to 1280 px and re-encoded as WebP (quality 0.82) in the browser, with a **Keep original** switch. The rendered note has clickable checkboxes, an image lightbox, and the history modal has a green/red **Line diff**. Anonymous visitors of the read-only demo get the snapshot list without its bodies (`redacted: true`).

## Realtime, the graph view & document previews

- **Change notifications** — `GET /api/v1/events/stream` is a Server-Sent Events stream
  (`event: note.created|note.updated|note.organized|note.deleted|note.restored|note.purged|note.imported|comment.created`).
  Filter with `?types=note.created,comment.created` and `?memo_id=`; a reconnecting client sends
  `Last-Event-ID` and gets the last 200 events replayed. An agent that cannot hold a connection
  registers a webhook instead: `POST /api/v1/webhooks { url, events?, secret? }` (admin) returns
  the signing secret **once**, every delivery carries
  `X-Braidlog-Signature: sha256=<HMAC-SHA256 of the raw body>`, and `POST /webhooks/:id/test`
  proves a receiver end to end. Private, loopback and link-local targets are refused
  (`400 ERR|invalid_webhook_url`); only a test harness can opt in.
- **Whole-workspace graph** — `GET /api/v1/graph?limit=400&edge_limit=3000` returns every live
  and archived note plus its edges; `history=1` includes edges that have already ended and
  `as_of=<iso>` reads one instant. The web UI's **Graph** view draws wikilinks solid, temporal
  edges dashed, colours a node by `actor_kind`, and supports pan, wheel/± zoom, an edge-type
  filter and click-to-open — on a 390 px phone as well as a desktop.
- **Document preview** — `.pdf`, `.docx`, `.xlsx`, `.pptx`, `.hwp`, `.hwpx` and `.ofd` attachments
  open in an in-browser viewer (`@file-viewer/*`, Apache-2.0; Hangul via `@ssabrojs/hwpxjs`,
  MIT — no AGPL packages). The renderer bundle is built separately into `/viewer/braidlog-viewer.js`
  and loaded only when a document is opened; `/viewer-test` opens a local file without uploading it.
  ` ```mermaid ` blocks in a note render as diagrams (strict security level, lazy chunk).
- **Who wrote it** — note, comment, history and activity payloads carry `actor_kind`
  (`human` | `agent`), so the UI shows `👤 owner` or `🤖 muse` instead of a blanket robot.
- **Turso/libsql** — `src/storage/libsql-adapter.ts` implements the same `StorageAdapter` over
  `@libsql/client` (`createLibsqlAdapter({ url, authToken })`), so the identical API runs on
  hosted libsql next to D1 and a Node SQLite file.

## API Cheatsheet (v2)

| Call | What you get |
| --- | --- |
| `GET /api/v1/query?q=<kw>&limit=5` | L0 summary search — FTS5 and Vectorize run in parallel and fuse with RRF (k=60); an exact id or `tag:` query skips the embedding |
| `GET /api/v1/query?….&fields=id,title&max_tokens=800` | Projection + token budget (`truncated: true`, `estimated_tokens`) |
| `GET /api/v1/changes?since=<updated_at>` | Cursor delta since a time, with `deleted[]` tombstones |
| `GET /api/v1/query?format=toon` | List mode in `OK\|mode=list\|...` compact text (no `q` needed) |
| `GET /api/v1/query?limit=10&cursor=<updated_at>\|<id>` | Next keyset page + `next_cursor` |
| `GET /api/v1/pages/:id?view=summary\|outline\|full` | Layered read with `ETag` / `304` |
| `GET /api/v1/pages/:id?since_version=<N>` | Incremental `changed_blocks` / `removed_block_ids` diff |
| `PUT /api/v1/pages/:id` | Full markdown replace (`expected_version`, `409 ERR\|version_conflict` on a stale edit) |
| `PATCH /api/v1/pages/:id/blocks` | Block-level patch (`expected_version`) |
| `GET /api/v1/graph/:id` | Edges, including auto-synced `wikilink` edges (`?as_of=`) |
| `POST /api/v1/ingest` · `POST /api/v1/import` | Create notes (JSON/TOON) or bulk import Markdown/Obsidian/Notion in one all-or-nothing transaction (an admin import also reads `_braidlog/manifest.json`) |
| `GET /api/v1/export/obsidian` | Full vault as a Deflate-compressed ZIP (method 8) with `_braidlog/manifest.json` |
| `POST /api/v1/mcp` | MCP JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`) |
| `GET /llms.txt` · `GET /api/v1/agent/guide` | Machine-readable onboarding |
| `GET /api/v1/auth/me` | Current token identity (`agent_id`, `role`) |
| `GET\|POST /api/v1/tokens` · `PATCH\|DELETE /api/v1/tokens/:id` | Admin token management (`bl_…` shown once) |
| `GET /api/v1/trash` · `POST /api/v1/pages/:id/restore` · `DELETE /api/v1/pages/:id?hard=true` | Trash list, restore, admin purge |
| `GET /api/v1/pages/:id/history` | Version snapshots, newest first |
| `GET\|POST /api/v1/pages/:id/comments` | Comments (`write` to post) |
| `GET /api/v1/query?folder=work&status=normal\|archived\|all&actor=<id>` | Scoped list (folder + descendants), pinned first |
| `GET /api/v1/folders` · `GET /api/v1/activity?limit=50` | Folder counts + ancestor paths; edit/comment timeline |
| `PATCH /api/v1/pages/:id` · `POST …/pin\|/unpin\|/archive\|/unarchive` | Organise a note (folder, pinned, status) |
| `POST /api/v1/tokens { …, expires_in_days }` | Expiring token; expired → `401 ERR\|token_expired` |
| `GET /api/v1/graph?limit=400&history=1&as_of=<iso>` | Whole-workspace link map (nodes + edges) for the graph view |
| `GET /api/v1/events/stream?types=note.created&memo_id=<id>` | SSE change stream (`Last-Event-ID` replay) |
| `GET\|POST /api/v1/webhooks` · `DELETE /api/v1/webhooks/:id` · `POST /api/v1/webhooks/:id/test` | Admin webhooks, signed `X-Braidlog-Signature` (secret shown once) |

## Local Run & Contract Tests

```bash
npm ci
npm run dev:demo  # seeded, read-only instance on http://localhost:8787

# or the individual steps
npm run typecheck
npm run build:server
npm --prefix web install && npm --prefix web run build
npm test          # 169/169 contract checks (tests/contract.test.ts)
npm run bench
```

## Agent Skill (`skills/braidlog/`)

Includes an Anthropic Agent Skills compatible folder (`SKILL.md` + zero-dependency `scripts/sn.mjs`) so any AI agent can query L0 summaries, read L1 outlines, diff a note (`--since`), page with `--cursor`, and inspect telemetry with one deterministic command.

## Roadmap

The three items this section used to list are in the repository as of 2.0.0 — the Turso/libsql adapter (`src/storage/libsql-adapter.ts`), the whole-workspace graph view (`web/src/lib/graph-view.tsx`), and SSE plus signed webhooks (`/api/v1/events/stream`, `/api/v1/webhooks`). The open list lives in [ROADMAP.md](ROADMAP.md), and nothing on it is promised with a date.

Have something else in mind? A feature request issue is the fastest way to argue for it.

## Contributing

1. Fork, then `npm install` and `npm --prefix web install`.
2. Move a route, an auth rule or a wire format? Add or update its contract test in `tests/contract.test.ts` — the suite is the spec.
3. Before opening a PR run `npm run typecheck`, `npm run build:server`, `npm --prefix web run build` and `npm test`. CI runs exactly those four steps on every push to `main` and every PR.
4. Keep PRs small and say how you verified the change; the PR template asks for it.

The public demo must stay read-only: a change that lets an anonymous request write will not be merged. New user-facing behavior belongs in `README.md` and the three localized READMEs.

## License

MIT — see [LICENSE](LICENSE).

