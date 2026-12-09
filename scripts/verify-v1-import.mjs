#!/usr/bin/env node
/**
 * Import a `v1-migration-input.json` into a running Braidlog and verify every note by SHA-256.
 *
 * The same check `scripts/migrate-v1-to-v2.mjs` performs, but with a clear per-note report and a
 * non-zero exit when anything differs. `--chunk=N` splits the files into N-note import requests
 * (the endpoint caps a request at 6 MiB).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const input = process.argv[2];
const base = process.env.V2_URL ?? "http://127.0.0.1:8791";
const token = process.env.V2_TOKEN ?? "staging-migrate-token";
const chunkSize = Number((process.argv.find((a) => a.startsWith("--chunk=")) ?? "--chunk=20").split("=")[1]);

if (!input) {
  console.error("usage: node scripts/verify-v1-import.mjs <v1-migration-input.json>");
  process.exit(1);
}

const payload = JSON.parse(readFileSync(input, "utf8"));
const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

function canonical(content) {
  return String(content ?? "")
    .replace(/^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/, "")
    .trim();
}
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

let imported = 0;
let skipped = 0;
let edgeCount = 0;
for (let i = 0; i < payload.files.length; i += chunkSize) {
  const files = payload.files.slice(i, i + chunkSize);
  const ids = new Set(files.map((file) => file.id));
  const edges = payload.edges.filter((edge) => ids.has(edge.src));
  const res = await fetch(`${base}/api/v1/import`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ files, edges }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`import failed ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  imported += Number(body.imported ?? 0);
  skipped += Number(body.skipped ?? 0);
  edgeCount += Number(body.edges_imported ?? 0);
}

const mismatches = [];
for (const file of payload.files) {
  const res = await fetch(`${base}/api/v1/pages/${encodeURIComponent(file.id)}`, { headers: auth });
  if (!res.ok) {
    mismatches.push({ id: file.id, reason: `status_${res.status}` });
    continue;
  }
  const page = await res.json();
  const got = sha256(canonical(page.content_md ?? page.content ?? ""));
  const want = sha256(canonical(file.content));
  if (got !== want) mismatches.push({ id: file.id, reason: "sha256_mismatch", want, got });
}

const listed = await (await fetch(`${base}/api/v1/query?limit=1&status=all`, { headers: auth })).json();
const report = {
  ok: mismatches.length === 0,
  source_files: payload.files.length,
  imported,
  skipped,
  edges: edgeCount,
  verified: `${payload.files.length - mismatches.length}/${payload.files.length}`,
  workspace_total: listed.total,
  mismatches: mismatches.slice(0, 10),
};
console.log(JSON.stringify(report, null, 1));
if (mismatches.length > 0) process.exit(1);
