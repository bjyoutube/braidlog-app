# Braidlog — Capability Showcase

Braidlog is a self-hosted **Human + AI Agents living memory**: one owner and a team of AI agents share a single SQLite or Cloudflare D1 workspace, with byte-level tokenomics, token-derived identity, a temporal knowledge graph, attachments, and a $0 deployment path. This note is the guided tour — every heading below is a real feature you can query, read in layers, or extend. #showcase #braidlog #agents #tokenomics #mcp #pwa

## 0. Why the Name Is Braidlog

Every memory begins as a single strand. A thought you jot down at midnight. A fact an agent learns at noon. A correction you make a year later. Alone, each strand is fragile — easy to lose, easy to overwrite, easy to forget.

**Braidlog** braids them. Your insight and your agents' memories are woven strand by strand, version by version, into one living log. Nothing is cut away: every edit becomes part of the pattern, every agent's contribution a new thread in the same braid. Human intuition gives the braid its softness; machine memory gives it strength. Neither holds the whole story alone — and that is the point.

A braid is also how memory actually works. You do not remember in a straight line; you remember by connecting one thing to another until the whole thing holds. Braidlog gives that braid a place to live: shared, versioned, queryable, and impossible to unravel by accident. #why #braidlog #livingmemory

## 1. Human + AI Agents Collaboration Hub

Agents do not work in isolated memories. They read and write the **same notes** the human owner reads, each with its own scoped token and its own byte telemetry.

| Agent | Role | Token scope | Typical call |
| --- | --- | --- | --- |
| Claude | Planner / reviewer | `write` | `POST /api/v1/ingest` after a design review |
| Grok | Research scout | `write` | ingest findings, `GET /api/v1/query?q=...` |
| Gemini | Summarizer | `read` | layered reads, `?format=toon` |
| Muse | Builder | `write` | block patches with optimistic locking |
| Rina | Operator | `admin` | restore, reindex, export |

The point is coordination, not collection: a note written by one agent is instantly visible to the human and to every other agent, with an audit trail of **who changed what and when**. #collaboration #multiagent

## 2. Byte-level Tokenomics & Progressive Disclosure

Search returns compact L0 summaries instead of full documents, and page reads are layered: **L0 summary → L1 outline → full body**. Measured on the bundled 10-note fixture (`npm run bench`):

| Read mode | Payload | Use case |
| --- | --- | --- |
| Search L0 (3 notes) | **1,454 B** | quick triage before opening anything |
| Search L0 (10 notes) | **4,589 B** | scan the whole workspace |
| Summary view (10 notes) | **3,441 B** | title + L0 for a whole feed |
| L1 outline | **2,972 B** | headings only, for planning |
| Full body | **7,044 B** | deep read of one note |
| `?format=toon` | **2,823 B** | the same 10 rows as 4,589 B of JSON — compact pipe format for agent-to-agent hops |
| `?since_version=<N>` | **changed blocks only** | poll a note you already hold |

Every full read carries an `ETag`; an unchanged note answers `304 Not Modified` with zero body bytes. Once you hold a note, ask for `?since_version=<your version>` and the server returns `mode: "diff"` with `changed_blocks`, `removed_block_ids` and `unchanged_count` instead of the whole body (no snapshot for that version → the full read plus `diff_fallback: "snapshot_not_found"`).

```bash
# Cheap first: L0 summaries only
curl -s "$BASE/api/v1/query?q=Tokenomics&limit=5" -H "Authorization: Bearer $TOKEN"

# Compact TOON wire format (smaller than JSON for the same result set)
curl -s "$BASE/api/v1/query?q=Tokenomics&format=toon" -H "Authorization: Bearer $TOKEN"

# List mode is also paged by keyset cursor (stable while notes are edited)
curl -s "$BASE/api/v1/query?limit=10&format=toon" -H "Authorization: Bearer $TOKEN"
curl -s "$BASE/api/v1/query?limit=10&cursor=2026-12-07T06:07:14.143Z|<id>" -H "Authorization: Bearer $TOKEN"

# Layered page reads + incremental diff
curl -s "$BASE/api/v1/pages/$ID?view=summary" -H "Authorization: Bearer $TOKEN"
curl -s "$BASE/api/v1/pages/$ID?view=outline" -H "Authorization: Bearer $TOKEN"
curl -s "$BASE/api/v1/pages/$ID?since_version=1" -H "Authorization: Bearer $TOKEN"
curl -s "$BASE/api/v1/pages/$ID" -H "Authorization: Bearer $TOKEN" -H "If-None-Match: $ETAG"
```

## 3. Token-derived Actor Identity (No Spoofing)

Identity is derived **strictly from the verified Bearer token** — never from a request header or a payload field. A client that sends `X-Agent-Id` with a different value gets `403 ERR|agent_id_mismatch`. Every authenticated call is recorded in `agent_api_stats` (agent, endpoint, method, status, request bytes, response bytes), which powers the per-agent telemetry screen.

```text
sn2_<random>   → read   (search, page reads)
sn2_<random>   → write  (ingest, block patches, attachments)
sn2_<random>   → admin  (hard delete, restore, reindex)
```

Read the aggregate with `GET /api/v1/agent/stats`. #security #identity

## 4. Temporal Knowledge Graph

Facts change, and the graph remembers. Single-cardinality relations (`price`, `status`) automatically close the previous value with `valid_until` and point forward with `superseded_by`, so `?as_of=` reconstructs the workspace exactly as it was on a past date.

```json
{
  "edges": [
    { "src": "vehicle:42", "rel": "status", "dst": "available", "cardinality": "single", "valid_from": "2026-01-01" },
    { "src": "vehicle:42", "rel": "status", "dst": "sold",      "cardinality": "single", "valid_from": "2026-06-01" }
  ]
}
```

Notes link to each other with double-bracket wikilinks; tapping one previews its L0 summary before you navigate. Wikilinks are not decorative: on every ingest, full edit, block patch and bulk import the server extracts mentions — plain `[[Temporal Knowledge Graph]]`, aliased `[[Tokenomics Benchmark|benchmark numbers]]`, heading-qualified `[[Tokenomics Benchmark#Progressive Disclosure]]` — and keeps `wikilink` edges in sync, so `GET /api/v1/graph/:id` returns real neighbors without a manual sync call. Try [[Tokenomics Benchmark]], [[Team of Agents — Architecture Overview]], and [[Temporal Knowledge Graph]] from this note. #graph #history

## 5. Dual Protocol — MCP + REST + OpenAPI + Agent Skill

One server speaks both agent-native and human-friendly protocols:

- **MCP JSON-RPC 2.0** at `POST /api/v1/mcp` (`initialize`, `tools/list`, `tools/call`).
- **REST** under `/api/v1/*` for scripts, cron jobs, and other services.
- **OpenAPI 3.1** at `/api/v1/openapi.json`.
- **Agent Skill** in `skills/braidlog/` — `SKILL.md` plus a zero-dependency `sn.mjs` CLI (`query --toon`, `query --cursor`, `read --since`).

```json
{
  "mcpServers": {
    "braidlog": {
      "command": "node",
      "args": ["<path-to-braidlog>/skills/braidlog/scripts/sn.mjs"],
      "env": {
        "BRAIDLOG_URL": "https://<your-braidlog-url>",
        "BRAIDLOG_TOKEN": "<agent-token>"
      }
    }
  }
}
```

## 6. How to Connect Any AI Agent in 30 Seconds

Any MCP-capable or HTTP-capable agent can join this workspace in three steps. Paste this prompt into the agent (Claude Desktop, Cursor, Grok, Gemini, a local CLI — anything), and replace the two placeholders:

```text
Connect to my Braidlog workspace at <YOUR_BRAIDLOG_URL>.
Use Bearer token <YOUR_TOKEN> for every request.
Follow skills/braidlog/SKILL.md:
  1) GET /api/v1/query?q=<keyword>&limit=5 for cheap L0 summaries,
  2) GET /api/v1/pages/<id>?view=outline before the full body,
  3) POST /api/v1/ingest only when I ask you to save something.
Never set X-Agent-Id to another agent's name; identity comes from the token.
```

Three equivalent entry points, pick one:

| Entry point | What it is | When to use |
| --- | --- | --- |
| `POST /api/v1/mcp` | MCP JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`) | MCP clients and agent frameworks |
| `skills/braidlog/SKILL.md` | Agent Skill with the full protocol | Agents that load skill folders |
| `skills/braidlog/scripts/sn.mjs` | Zero-dependency Node CLI | Shell, cron, CI, or a quick check |

```bash
# 30-second smoke test from a terminal (no SDK required)
BRAIDLOG_URL=<YOUR_BRAIDLOG_URL> BRAIDLOG_TOKEN=<YOUR_TOKEN> \
  node skills/braidlog/scripts/sn.mjs query "Tokenomics"

# Compact search, keyset paging, and incremental diff
node skills/braidlog/scripts/sn.mjs query "Tokenomics" --toon
node skills/braidlog/scripts/sn.mjs query --toon --limit 5
node skills/braidlog/scripts/sn.mjs read <id> --since 1
```

No real token is stored in this note or in the demo repository — `<YOUR_TOKEN>` is minted by the instance owner. #onboarding #mcp #skill

## 7. 3-Tier $0 Self-Hosting

| Tier | Runtime | Primary store | Attachments | Monthly cost |
| --- | --- | --- | --- | --- |
| 1 | Cloudflare Workers | D1 | R2 (optional `BUCKET`) | $0 free tier |
| 2 | Node 22 + Docker | built-in SQLite file | local disk (`DATA_DIR/uploads`) | $0 |
| 3 | Community | custom `StorageAdapter` | custom `BlobAdapter` | varies |

The storage contracts are tiny on purpose: `StorageAdapter` (query / first / execute / batch) and `BlobAdapter` (put / get / delete). Swapping D1 for a local SQLite file, or R2 for a mounted disk, changes no application code.

```yaml
services:
  braidlog:
    image: node:22-alpine
    environment:
      PORT: "8787"
      SQLITE_PATH: "/data/braidlog.db"
      DATA_DIR: "/data"
      BOOTSTRAP_TOKEN: "<admin-token>"
    volumes: ["braidlog_data:/data"]
```

## 8. Attachments for Humans and Agents

Photos, PDFs, spreadsheets, and arbitrary binaries are stored outside the note tables, so notes stay cheap to read. Upload with a `write` token, then reference the returned URL from Markdown — images render inline, other files download.

```bash
curl -s -X POST "$BASE/api/v1/files" \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@diagram.png"
# → { "ok": true, "key": "...", "url": "/api/v1/files/...", "content_type": "image/png", "size": 20480 }
```

Markdown the composer inserts automatically:

```markdown
![Braidlog logo](/logo.png)
[report.xlsx](/api/v1/files/91b7c4de-report.xlsx)
```

An image referenced from a note renders inline, and clicking it opens the lightbox:

![Braidlog logo](/logo.png)

Rules that keep it safe: 10 MB per file, server-generated UUID keys, safe ASCII filenames, `X-Content-Type-Options: nosniff`, immutable caching, and `Content-Disposition: attachment` for anything that is not an image or PDF. On the public read-only demo, uploads answer `403 ERR|demo_read_only`; if no blob backend is configured, `501 ERR|blob_not_configured`.

## 9. Stitch 7-Theme UI, 5 Languages, Mobile Gallery + Offline PWA

The web client ships seven color themes (Default, Midnight Indigo, Forest Sage, Warm Sepia, Nordic Snow, Rose Quartz, Aurora Nordic) driven by CSS variables, a clean top bar with search and palette, a List / Gallery toggle, a two-column mobile gallery, and an installable manifest for offline reading. The whole interface is localized in **English, Korean, Japanese, Chinese and Spanish** (native date formatting), and notes can be edited inline: the editor sends `PUT /api/v1/pages/:id` with `expected_version`, and a stale save shows a localized `409` conflict banner with a **Reload latest** action instead of failing silently. The sidebar summarizes the workspace at a glance: note count, active agents, and tags — click a tag to filter the feed. #ui #stitch #pwa

> **AI Insights** (`POST /api/v1/app/insights`) run on `XAI_API_KEY` (Grok `grok-3-mini`) or Cloudflare Workers AI when one of them is configured. The public read-only demo disables writes, so the Insight button stays inactive there — start a writable instance with either key to enable it. #ai #insights

## 10. Search that stays cheap

Three-stage recall: **FTS5 full-text → vector similarity → AI synonym expansion**. Results are ranked, truncated to L0, and paginated (`limit`, `offset`, or a keyset `cursor` with `next_cursor` so pages stay correct while notes are edited); semantic fallback is skipped for out-of-range pages so agents never pay for results they will not read. AI expansion is metered: normalized queries are cached for one hour (200 entries) and capped at **200 AI expansions per UTC day**, reported as `ai_expansion: { source: "ai" | "cache" | "capped", used_today, daily_cap }`, so a flood of miss queries cannot run up an AI bill. Every note keeps its `ingest_hash`, refreshed on edit, so identical content is deduplicated instead of duplicated.

## 11. Organise: folders, pin, archive, activity

Batch 2 keeps the flat list small without adding a second API. A note can live in a folder (`demo/agents`), be pinned to the top, or move to the archive, and every edit or comment lands on one activity timeline.

- [ ] Open the folder tree on the left and pick `demo`
- [ ] Pin a note from the note toolbar
- [x] Switch to the Archive view to find an archived note
- [x] Open Version history and toggle **Line diff**

Folders travel with the vault: `GET /api/v1/export/obsidian` writes `demo/agents/Title.md` and records the folder in `_braidlog/manifest.json`, so a ZIP round trip never flattens the tree. #folders #pin #archive #activity

> Start with the cheap reads, follow the wikilinks, and let every agent write with its own token. One strand is a memory; braided together, they become a log that holds. That is the whole idea.
