#!/usr/bin/env node
/**
 * One-command local demo for Braidlog.
 *
 *   npm install
 *   npm run dev:demo        # → http://localhost:8787 with the demo notes already in place
 *
 * What it does, in order:
 *   1. builds the web UI once if `dist-web/index.html` is missing (skippable: SKIP_WEB=1);
 *   2. seeds the demo notes straight into a local SQLite file (`.braidlog-demo/braidlog.db`),
 *      so the server can boot already locked read-only — no writable window, no token dance;
 *   3. starts the Node server (dist/node.js) in READ_ONLY_DEMO mode and waits for `/api/v1/health`;
 *   4. prints the URL plus a couple of anonymous curl examples.
 *
 * Flags / env:
 *   --reset                     recreate the demo database from scratch
 *   PORT=8787                   pick another port
 *   BRAIDLOG_DEMO_WRITABLE=true boot writable (accepts a write token; see README)
 *   SKIP_WEB=1                  never build the web UI, API only
 *   BRAIDLOG_DEMO_DIR=...       database + attachment directory
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEMO_LAYOUT, loadSeedNotes } from "./seed-content.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.PORT ?? 8787);
const writable = process.env.BRAIDLOG_DEMO_WRITABLE === "true";
const skipWeb = process.env.SKIP_WEB === "1";
const reset = process.argv.includes("--reset");
const demoDir = process.env.BRAIDLOG_DEMO_DIR ?? join(root, ".braidlog-demo");
const dbPath = process.env.SQLITE_PATH ?? join(demoDir, "braidlog.db");
const dataDir = join(demoDir, "data");

function log(message) {
  console.log(`[braidlog demo] ${message}`);
}

function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: root, stdio: "inherit", env: process.env });
    child.on("close", (code) => resolve(code ?? 1));
    child.on("error", () => resolve(1));
  });
}

if (!existsSync(join(root, "dist", "node.js"))) {
  console.error("[braidlog demo] dist/node.js is missing. Run `npm run build:server` first (or just `npm run dev:demo`).");
  process.exit(1);
}

// 1. Web UI (optional but it is what makes this feel like an instance, not an API).
if (!skipWeb && !existsSync(join(root, "dist-web", "index.html"))) {
  log("building the web UI once (first run only)…");
  const installed = await run("npm", ["--prefix", "web", "install", "--no-audit", "--no-fund"]);
  const built = installed === 0 ? await run("npm", ["--prefix", "web", "run", "build"]) : 1;
  if (built !== 0) {
    log("web UI build failed — continuing with the API only (set SKIP_WEB=1 to skip this step).");
  }
}

// 2. Seed the database before the server boots (keeps the instance locked read-only from the first request).
mkdirSync(dirname(dbPath), { recursive: true });
mkdirSync(dataDir, { recursive: true });
if (reset) {
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${dbPath}${suffix}`, { force: true });
  }
  log("--reset: removed the previous demo database");
}

const { NodeSqliteAdapter } = await import(new URL("../dist/storage/sqlite-adapter.js", import.meta.url).href);
const notes = await import(new URL("../dist/lib/note-utils.js", import.meta.url).href);

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const storage = new NodeSqliteAdapter(dbPath, initSql);
try {
  storage.execRaw?.(readFileSync(new URL("../migrations/0002_fts5.sql", import.meta.url), "utf8"));
} catch {
  // FTS5 may be absent in minimal SQLite builds; search falls back to instr().
}

async function syncWikilinks(memoId, markdown) {
  const targets = new Set();
  for (const title of notes.extractWikilinks(markdown)) {
    const target = await storage.first("SELECT id FROM memos WHERE LOWER(title) = LOWER(?) AND status != 'trashed' LIMIT 1", [title]);
    if (target && target.id !== memoId) targets.add(target.id);
  }
  const existing = await storage.query("SELECT id, dst_id FROM edges WHERE src_id = ? AND rel = 'wikilink'", [memoId]);
  let removed = 0;
  for (const edge of existing) {
    if (!targets.has(edge.dst_id)) {
      await storage.execute("DELETE FROM edges WHERE id = ?", [edge.id]);
      removed++;
    }
  }
  const kept = new Set(existing.filter((edge) => targets.has(edge.dst_id)).map((edge) => edge.dst_id));
  let added = 0;
  const now = new Date().toISOString();
  for (const dst of targets) {
    if (kept.has(dst)) continue;
    await storage.execute(
      `INSERT INTO edges (id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at)
       VALUES (?, ?, 'wikilink', ?, 'multi', ?, NULL, NULL, ?, ?)`,
      [crypto.randomUUID(), memoId, dst, now, memoId, now],
    );
    added++;
  }
  return { added, removed };
}

/** Same shape as POST /api/v1/ingest, minus HTTP: idempotent by title. */
async function upsertNote(markdown) {
  const content = notes.stripFrontmatter(markdown);
  const title = notes.extractTitle(content);
  const layout = DEMO_LAYOUT.get(title) ?? { folder: "", pinned: false, status: "normal" };
  const folder = layout.folder ?? "";
  const pinned = layout.pinned ? 1 : 0;
  const status = layout.status ?? "normal";
  const now = new Date().toISOString();
  const summary = notes.extractSummaryL0(content);
  const headings = JSON.stringify(notes.extractHeadingsL1(content));
  const tags = JSON.stringify(notes.extractTags(content));
  const hash = await notes.sha256Hex(content);
  const clash = await storage.first("SELECT id FROM memos WHERE ingest_hash = ?", [hash]);
  const ingestHash = clash ? null : hash;

  const existing = await storage.first("SELECT id, content FROM memos WHERE title = ? AND status != 'trashed' LIMIT 1", [title]);
  if (existing) {
    if (existing.content === content) return { id: existing.id, action: "unchanged" };
    await storage.execute(
      `UPDATE memos SET content = ?, summary_l0 = ?, headings_json = ?, tags_json = ?, version = version + 1,
         last_actor = 'demo-seed', updated_at = ?, ingest_hash = ?, folder = ?, pinned = ?, status = ? WHERE id = ?`,
      [content, summary, headings, tags, now, ingestHash, folder, pinned, status, existing.id],
    );
    return { id: existing.id, action: "updated" };
  }
  const id = crypto.randomUUID();
  await storage.execute(
    `INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, ingest_hash, created_at, updated_at, folder, pinned)
     VALUES (?, ?, ?, ?, ?, ?, 1, 'demo-seed', ?, ?, ?, ?, ?, ?)`,
    [id, content, title, summary, headings, tags, status, ingestHash, now, now, folder, pinned],
  );
  return { id, action: "created" };
}

const seeded = [];
for (const markdown of loadSeedNotes()) {
  seeded.push(await upsertNote(markdown));
}
for (const { id } of seeded) {
  const row = await storage.first("SELECT content FROM memos WHERE id = ?", [id]);
  if (row) await syncWikilinks(id, row.content);
}
const counts = await storage.first("SELECT COUNT(*) AS notes FROM memos WHERE status = 'normal'");
log(`seeded ${counts?.notes ?? 0} demo notes (${seeded.filter((s) => s.action === "created").length} new)`);
storage.close();

// 3. Start the server and wait until it answers.
const env = {
  ...process.env,
  SQLITE_PATH: dbPath,
  DATA_DIR: dataDir,
  PORT: String(port),
  BUILD_SHA: "local-demo",
  READ_ONLY_DEMO: writable ? "false" : "true",
  BOOTSTRAP_TOKEN: writable ? process.env.BOOTSTRAP_TOKEN ?? "dev-token-change-me" : process.env.BOOTSTRAP_TOKEN ?? "",
  // C1: the web UI sends this token in demo mode; node.ts registers it as a read identity.
  BOOTSTRAP_READ_TOKEN: process.env.BOOTSTRAP_READ_TOKEN ?? "demo-public-readonly",
  NODE_NO_WARNINGS: "1",
};
const server = spawn(process.execPath, [join(root, "dist", "node.js")], { cwd: root, stdio: "inherit", env });

let healthy = false;
for (let attempt = 0; attempt < 100 && !healthy; attempt++) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
    healthy = res.ok;
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

if (!healthy) {
  server.kill("SIGTERM");
  console.error(`[braidlog demo] the server did not answer on http://127.0.0.1:${port} — is the port already in use?`);
  process.exit(1);
}

const base = `http://localhost:${port}`;
console.log("");
console.log(`  Braidlog demo is running → ${base}`);
console.log(`  Mode: ${writable ? "writable (BOOTSTRAP_TOKEN=" + env.BOOTSTRAP_TOKEN + ")" : "read-only (anonymous reads allowed)"}`);
console.log(`  DB:   ${dbPath}`);
console.log("");
console.log(`  Notes list:  ${base}/api/v1/query?limit=3`);
console.log(`  Web UI:      ${base}/   ${existsSync(join(root, "dist-web", "index.html")) ? "" : "(not built — see SKIP_WEB)"}`);
console.log(`  Examples:    curl -s '${base}/api/v1/query?limit=3'`);
console.log(`               curl -s '${base}/api/v1/query?q=tokenomics'`);
console.log("");
console.log("  Ctrl+C stops the demo.");
console.log("");

const shutdown = (signal) => {
  server.kill(signal);
};
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
server.on("exit", (code) => process.exit(code ?? 0));
