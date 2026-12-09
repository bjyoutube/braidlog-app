#!/usr/bin/env node
/**
 * Seed / refresh the public read-only demo notes (zero personal data, English only).
 *
 * Default demo notes are short generic fixtures; `seed-showcase.md` is the long
 * capability tour that exercises wikilinks, L1 headings, tables and code blocks.
 *
 * The script is idempotent: a missing note is ingested, an existing note with
 * different content is updated in place with `PUT /api/v1/pages/:id`, so reruns
 * never duplicate demo notes and always refresh `[[wikilink]]` graph edges.
 *
 * Usage (needs a writable instance — temporarily deploy with READ_ONLY_DEMO:false
 * and a throwaway BOOTSTRAP_TOKEN, then redeploy locked and drop the token):
 *   V2_URL=http://127.0.0.1:8787 V2_TOKEN=dev-token-change-me node scripts/seed-demo.mjs
 */
import { DEMO_LAYOUT, LEGACY_TITLES, loadSeedNotes } from "./seed-content.mjs";

const url = process.env.V2_URL ?? "http://127.0.0.1:8787";
const token = process.env.V2_TOKEN ?? "dev-token-change-me";

const notes = loadSeedNotes();

const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

/** Mirror of extractTitle(): first non-empty line, heading markers stripped, 120 chars. */
function titleOf(markdown) {
  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed.replace(/^#{1,6}\s+/, "").slice(0, 120);
  }
  return "Untitled";
}

async function api(path, opts = {}) {
  const res = await fetch(`${url}${path}`, { headers, ...opts });
  const text = await res.text();
  if (!res.ok) {
    console.error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
    process.exitCode = 1;
    return null;
  }
  return text;
}

/** Put a demo note in its folder, pin or archive it (idempotent). */
async function applyLayout(id, title, layout) {
  const folder = layout.folder ?? "";
  const pinned = Boolean(layout.pinned);
  const archived = layout.status === "archived";
  const patched = await api(`/api/v1/pages/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ folder, pinned, status: archived ? "archived" : "normal" }),
  });
  console.log("layout:", title, folder || "(root)", pinned ? "pinned" : "-", archived ? "archived" : "normal", patched ? "ok" : "");
}

const listText = await api("/api/v1/query?limit=50&status=all");
const listed = listText ? JSON.parse(listText) : { items: [] };
const existing = new Map((listed.items ?? []).map((item) => [item.title, item]));

for (const content of notes) {
  const title = titleOf(content);
  const legacyTitles = LEGACY_TITLES.get(title) ?? [];
  const found = existing.get(title) ?? legacyTitles.map((legacy) => existing.get(legacy)).find(Boolean);
  if (!found) {
    const layout = DEMO_LAYOUT.get(title);
    const created = await api("/api/v1/ingest", {
      method: "POST",
      body: JSON.stringify({ content, ...(layout?.folder ? { folder: layout.folder } : {}) }),
    });
    console.log("ingest:", title, created);
    const createdId = created ? JSON.parse(created).id : undefined;
    if (createdId && layout) await applyLayout(createdId, title, layout);
    continue;
  }
  const pageText = await api(`/api/v1/pages/${encodeURIComponent(found.id)}?include=content_md`);
  if (!pageText) continue;
  const page = JSON.parse(pageText);
  if ((page.content_md ?? "").trim() === content.trim()) {
    console.log("unchanged:", title, `v${page.version}`);
    continue;
  }
  const updated = await api(`/api/v1/pages/${encodeURIComponent(found.id)}`, {
    method: "PUT",
    body: JSON.stringify({ expected_version: page.version, content_md: content }),
  });
  console.log("update:", title, updated);
  const layout = DEMO_LAYOUT.get(title);
  if (layout) await applyLayout(found.id, title, layout);
}

// If a renamed memo now exists under both titles, remove the stale legacy one so only one showcase remains.
for (const [title, legacyTitles] of LEGACY_TITLES) {
  for (const legacy of legacyTitles) {
    const stale = existing.get(legacy);
    const fresh = existing.get(title);
    if (stale && fresh && stale.id !== fresh.id) {
      const removed = await api(`/api/v1/pages/${encodeURIComponent(stale.id)}?hard=true`, { method: "DELETE" });
      console.log("delete-legacy:", legacy, stale.id, removed);
    }
  }
}
