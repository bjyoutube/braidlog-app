#!/usr/bin/env node
/**
 * Supernote v1 (FlareMo) → local backup, without touching the live database.
 *
 * `wrangler d1 export` refuses a database that contains FTS5 virtual tables, so this reads the
 * same rows through the Cloudflare D1 HTTP API instead: every table the migration needs, plus a
 * SHA-256 per note computed with the same rule `migrate-v1-to-v2.mjs` verifies with.
 *
 * Usage:
 *   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... \
 *   V1_D1_ID=<database uuid> node scripts/backup-v1-d1.mjs [outDir]
 *
 * Writes (read-only against the live DB, all local):
 *   <outDir>/v1-backup.json            full rows of memos, tags, edges, relations
 *   <outDir>/v1-migration-input.json   files[] + edges[] ready for POST /api/v1/import
 *   <outDir>/v1-backup.sha256.json     { id → sha256 } + counts
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
// No default: the v1 database is the deployment's own, so the id always comes from the caller.
const DB = process.env.V1_D1_ID;
const ACTOR = process.env.V1_ACTOR?.trim() || "owner";
const OUT = process.argv[2] ?? ".migration";
if (!ACCOUNT || !TOKEN || !DB) {
  console.error("Set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN and V1_D1_ID.");
  process.exit(1);
}

async function query(sql, params = []) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/d1/database/${DB}/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sql, params }),
    });
    const body = await res.json();
    if (body.success) return body.result[0].results ?? [];
    if (res.status === 429 || body.errors?.some((e) => /rate/i.test(e.message ?? ""))) {
      await new Promise((r) => setTimeout(r, 1_000 * (attempt + 1)));
      continue;
    }
    throw new Error(`D1 query failed: ${JSON.stringify(body.errors)}`);
  }
  throw new Error("D1 query kept being rate limited");
}

/** Same canonical form as migrate-v1-to-v2.mjs: no frontmatter, trimmed. */
function canonical(content) {
  return String(content ?? "")
    .replace(/^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/, "")
    .trim();
}

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

async function pageAll(sql, size = 25) {
  const rows = [];
  for (let offset = 0; ; offset += size) {
    const page = await query(`${sql} LIMIT ${size} OFFSET ${offset}`);
    rows.push(...page);
    if (page.length < size) break;
  }
  return rows;
}

const memos = await pageAll("SELECT * FROM memos ORDER BY created_at ASC", 20);
const tags = await pageAll("SELECT memo_id, tag, created_at FROM memo_tags ORDER BY created_at ASC", 100);
const edges = await pageAll("SELECT * FROM edges ORDER BY created_at ASC", 100);
const relations = await pageAll(
  "SELECT memo_id, related_memo_id, type, created_at, updated_at FROM memo_relations ORDER BY created_at ASC",
  100,
);

const strip = (id) => String(id ?? "").replace(/^memos\//, "");
const tagsByMemo = new Map();
for (const row of tags) {
  const id = strip(row.memo_id);
  const list = tagsByMemo.get(id) ?? [];
  list.push(row.tag);
  tagsByMemo.set(id, list);
}

const liveMemos = memos.filter((memo) => memo.status === "normal");
const liveIds = new Set(liveMemos.map((memo) => strip(memo.id)));

const files = liveMemos.map((memo) => {
  const id = strip(memo.id);
  const memoTagList = tagsByMemo.get(id) ?? [];
  // A hierarchical tag carries its top group as the v2 folder (`자동차경매/롯데` → `자동차경매`).
  const folder = memoTagList.map((t) => t.split("/")[0]).filter((segment) => segment && segment.includes("/") === false);
  const topGroup = memoTagList.find((t) => t.includes("/"))?.split("/")[0] ?? "";
  return {
    id,
    path: `${id}.md`,
    content: memo.content,
    tags: memoTagList,
    folder: topGroup || (folder.length === 1 ? folder[0] : ""),
    pinned: Boolean(memo.pinned),
    status: "normal",
    created_at: memo.created_at,
    updated_at: memo.updated_at,
    last_actor: ACTOR,
  };
});

const migrationEdges = [];
const seen = new Set();
for (const edge of edges) {
  const src = strip(edge.from_id ?? edge.src_id);
  const dst = strip(edge.to_id ?? edge.dst_id);
  const rel = edge.relation_type ?? edge.rel ?? "related";
  if (!src || !dst || !liveIds.has(src) || !liveIds.has(dst)) continue;
  const key = `${src}|${rel}|${dst}`;
  if (seen.has(key)) continue;
  seen.add(key);
  migrationEdges.push({ src, rel, dst, cardinality: "multi", memo_id: src, valid_from: edge.created_at ?? null });
}
for (const relation of relations) {
  const src = strip(relation.memo_id);
  const dst = strip(relation.related_memo_id);
  const rel = relation.type || "reference";
  if (!src || !dst || !liveIds.has(src) || !liveIds.has(dst)) continue;
  const key = `${src}|${rel}|${dst}`;
  if (seen.has(key)) continue;
  seen.add(key);
  migrationEdges.push({ src, rel, dst, cardinality: "multi", memo_id: src, valid_from: relation.created_at ?? null });
}

const hashes = Object.fromEntries(liveMemos.map((memo) => [strip(memo.id), sha256(canonical(memo.content))]));

mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, "v1-backup.json"),
  JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      source: { database: DB, tables: { memos: memos.length, memo_tags: tags.length, edges: edges.length, memo_relations: relations.length } },
      memos,
      tags,
      edges,
      relations,
    },
    null,
    1,
  ),
);
writeFileSync(
  join(OUT, "v1-migration-input.json"),
  JSON.stringify({ files, edges: migrationEdges }, null, 1),
);
writeFileSync(
  join(OUT, "v1-backup.sha256.json"),
  JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      source_rows: { memos: memos.length, live: liveMemos.length, trashed: memos.length - liveMemos.length, tags: tags.length, edges: edges.length, relations: relations.length },
      notes: liveMemos.length,
      edges: migrationEdges.length,
      hashes,
    },
    null,
    1,
  ),
);

console.log(
  JSON.stringify({
    ok: true,
    out: OUT,
    memos: memos.length,
    live: liveMemos.length,
    trashed: memos.length - liveMemos.length,
    tags: tags.length,
    distinct_tags: new Set(tags.map((t) => t.tag)).size,
    edges: migrationEdges.length,
    files_bytes: JSON.stringify(files).length,
  }),
);
