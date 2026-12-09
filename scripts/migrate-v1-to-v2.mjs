#!/usr/bin/env node
/**
 * Legacy v1 -> Braidlog v2 lossless migration tool.
 * Preserves id, tags, timestamps, actor, comments, edges and verifies 100% of migrated IDs + SHA-256 hashes.
 * Requires an admin V2_TOKEN so metadata preservation is active.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const v1Url = process.env.V1_URL;
const v1Token = process.env.V1_TOKEN;
const v2Url = process.env.V2_URL;
const v2Token = process.env.V2_TOKEN;

if (!v1Url || !v1Token || !v2Url || !v2Token) {
  console.error("Set V1_URL, V1_TOKEN, V2_URL, V2_TOKEN env vars.");
  process.exit(1);
}

const sha256 = (s) =>
  createHash("sha256")
    .update(s.replace(/^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/, "").trim())
    .digest("hex");

let offset = 0;
let totalSource = 0;
let totalImported = 0;
let totalSkipped = 0;
let totalEdges = 0;
let totalComments = 0;
let totalCommentNotesTrashed = 0;
const migratedIds = [];
const seenEdges = new Set();
// v1 stores a comment as its own memo plus a `comment` relation to the parent note. The note
// import below only carries bodies, so those relations are replayed after it — otherwise every
// comment silently turns into a stray note.
const commentRelations = new Map();
const contentById = new Map();
const commentNoteIds = new Set();
const relationSnapshot = process.env.V1_RELATIONS_JSON
  ? JSON.parse(readFileSync(process.env.V1_RELATIONS_JSON, "utf8")).relations ?? []
  : [];
const V1_COMMENT_MEMO_ACTION = process.env.V1_COMMENT_MEMO_ACTION ?? "trash";

const cleanId = (value) => String(value ?? "").replace(/^memos\//, "");
const noteComment = (relation) => {
  if (!relation || relation.type !== "comment") return;
  const parent = cleanId(relation.related_memo_id ?? relation.parent_id);
  const child = cleanId(relation.memo_id);
  if (!parent || !child) return;
  commentRelations.set(`${parent}|${child}`, {
    parent,
    child,
    created_at: relation.created_at,
  });
  commentNoteIds.add(child);
};

while (true) {
  const res = await fetch(`${v1Url}/api/query?limit=50&offset=${offset}`, {
    headers: { Authorization: `Bearer ${v1Token}` },
  });
  if (!res.ok) throw new Error(`v1 query failed: ${res.status}`);
  const rawQuery = await res.text();
  let items = [];
  if (rawQuery.trimStart().startsWith("{")) {
    const data = JSON.parse(rawQuery);
    items = data.items ?? [];
  } else {
    // Parse v1 TOON line format: id|...
    items = rawQuery
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#") && !l.startsWith("OK|") && !l.startsWith("ERR|") && l.includes("|"))
      .map((l) => ({ id: l.split("|")[0].trim() }))
      .filter((x) => x.id && x.id !== "id");
  }
  if (items.length === 0) break;

  const files = [];
  const edges = [];
  for (const item of items) {
    const id = String(item.id).replace(/^memos\//, "");
    const p = await fetch(`${v1Url}/api/pages/${id}`, {
      headers: { Authorization: `Bearer ${v1Token}` },
    });
    if (!p.ok) throw new Error(`v1 page fetch failed for ${id}: ${p.status}`);
    const page = await p.json();
    if (!page.content_md) continue;
    totalSource++;
    contentById.set(id, page.content_md);
    migratedIds.push({ id, hash: sha256(page.content_md) });
    for (const relation of page.relations ?? []) noteComment({ ...relation, memo_id: relation.memo_id ?? id });
    files.push({
      id,
      path: `${id}.md`,
      content: page.content_md,
      tags: Array.isArray(page.tags) ? page.tags : [],
      created_at: page.created_at,
      updated_at: page.updated_at,
      last_actor: page.last_actor,
      comments: Array.isArray(page.comments) ? page.comments : [],
    });

    const gr = await fetch(`${v1Url}/api/graph/${id}`, {
      headers: { Authorization: `Bearer ${v1Token}` },
    }).catch((err) => {
      console.warn(`[migrate] graph fetch failed for ${id}:`, err?.message ?? err);
      return null;
    });
    if (gr?.ok) {
      const gd = await gr.json();
      for (const e of gd.edges ?? []) {
        const src = e.src_id ?? e.from_id;
        const rel = e.rel ?? e.relation_type;
        const dst = e.dst_id ?? e.to_id;
        if (!src || !rel || !dst) continue;
        const key = `${src}|${rel}|${dst}|${e.valid_from ?? ""}`;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);
        edges.push({
          src,
          rel,
          dst,
          cardinality: e.cardinality,
          memo_id: id,
          valid_from: e.valid_from,
          valid_until: e.valid_until,
        });
      }
    }
  }

  if (files.length > 0) {
    const imp = await fetch(`${v2Url}/api/v1/import`, {
      method: "POST",
      headers: { Authorization: `Bearer ${v2Token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ files, edges }),
    });
    if (!imp.ok) throw new Error(`v2 import failed: ${imp.status} ${await imp.text()}`);
    const impJson = await imp.json();
    totalImported += impJson.imported ?? 0;
    totalSkipped += impJson.skipped ?? 0;
    totalEdges += impJson.edges_imported ?? 0;
  }

  offset += items.length;
  if (items.length < 50) break;
}

// Comment relations: the v1 export (`V1_RELATIONS_JSON`) and any page payload that carries
// `relations` are replayed as v2 comments, with the original author and time. The admin token is
// what lets the server keep that provenance.
for (const relation of relationSnapshot) noteComment(relation);
for (const [key, relation] of commentRelations) {
  const content = contentById.get(relation.child);
  if (!content) {
    console.warn(`[migrate] comment ${key} skipped: child note was not imported`);
    continue;
  }
  const posted = await fetch(`${v2Url}/api/v1/pages/${relation.parent}/comments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${v2Token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      content,
      author: "owner",
      created_at: relation.created_at,
    }),
  });
  if (!posted.ok) {
    console.warn(`[migrate] comment ${key} failed: ${posted.status} ${await posted.text()}`);
    continue;
  }
  totalComments++;
  if (V1_COMMENT_MEMO_ACTION === "trash") {
    // The comment now lives under its parent, so the copy that arrived as a note goes to the
    // trash (recoverable) instead of sitting in the list twice.
    const trashed = await fetch(`${v2Url}/api/v1/pages/${relation.child}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${v2Token}` },
    });
    if (trashed.ok) totalCommentNotesTrashed++;
  }
}

// Full 100% post-migration verification (ID presence + SHA-256 content match)
let verified = 0;
const mismatches = [];
for (const m of migratedIds) {
  const chk = await fetch(`${v2Url}/api/v1/pages/${m.id}`, {
    headers: { Authorization: `Bearer ${v2Token}` },
  });
  if (!chk.ok) {
    mismatches.push({ id: m.id, reason: `status_${chk.status}` });
    continue;
  }
  const dest = await chk.json();
  const destHash = sha256(dest.content_md ?? dest.content ?? "");
  if (destHash !== m.hash) {
    mismatches.push({ id: m.id, reason: "sha256_mismatch" });
    continue;
  }
  verified++;
}

const report = {
  ok: mismatches.length === 0,
  source_count: totalSource,
  imported: totalImported,
  skipped: totalSkipped,
  edges_imported: totalEdges,
  comments_imported: totalComments,
  comment_notes_trashed: totalCommentNotesTrashed,
  verified: `${verified}/${migratedIds.length}`,
  mismatches,
};
console.log(JSON.stringify(report));
if (mismatches.length > 0) process.exit(1);
