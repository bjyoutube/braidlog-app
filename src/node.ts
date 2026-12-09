import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createSupernoteApp } from "./app.js";
import { LocalFsBlobAdapter } from "./storage/local-blob-adapter.js";
import { NodeSqliteAdapter } from "./storage/sqlite-adapter.js";

const dbPath = process.env.SQLITE_PATH ?? "./braidlog.db";
const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const storage = new NodeSqliteAdapter(dbPath, initSql);
try {
  const ftsSql = readFileSync(new URL("../migrations/0002_fts5.sql", import.meta.url), "utf8");
  storage.execRaw?.(ftsSql);
} catch {
  // FTS5 module may be absent in minimal SQLite builds; app falls back gracefully to instr()
}

const readOnlyDemo = process.env.READ_ONLY_DEMO === "true";

// A read-only demo forbids every write, so it needs no write token at all.
let token = process.env.BOOTSTRAP_TOKEN?.trim();
if (!token && !readOnlyDemo) {
  token = `sn2_${randomBytes(18).toString("hex")}`;
  console.warn(`BOOTSTRAP_TOKEN not set; generated ephemeral admin token: ${token}`);
}

// C1: mirror worker.ts — the read-only public token the web UI sends in demo mode
// (`Authorization: Bearer demo-public-readonly`) must resolve to a read identity here too.
const bootstrapTokens: Record<string, { agentId: string; role: "read" | "write" | "admin" }> = {};
if (token) bootstrapTokens[token] = { agentId: "owner-node", role: "admin" };
const readToken = process.env.BOOTSTRAP_READ_TOKEN?.trim();
if (readToken) bootstrapTokens[readToken] = { agentId: "demo-visitor", role: "read" };

const dataDir = process.env.DATA_DIR ?? "./data";
const app = createSupernoteApp({
  storage,
  blob: new LocalFsBlobAdapter(dataDir),
  bootstrapTokens: Object.keys(bootstrapTokens).length > 0 ? bootstrapTokens : undefined,
  buildSha: process.env.BUILD_SHA ?? "node-local",
  readOnlyDemo,
  humanActors: process.env.HUMAN_ACTORS,
  // The Node server is normally reached through its own proxy/load balancer, so the forwarded
  // client address may be trusted here; a bare Worker deployment leaves this off.
  trustProxy: process.env.TRUST_PROXY === "true",
});

// Serve the built web client (dist-web) when it exists, so `npm run dev:demo`
// opens the real instance instead of an API-only port. API routes were
// registered first, so they always win over the static middleware.
const webRoot = fileURLToPath(new URL("../dist-web", import.meta.url));
const webIndexPath = `${webRoot}/index.html`;
if (existsSync(webIndexPath)) {
  const indexHtml = readFileSync(webIndexPath, "utf8");
  app.use("*", serveStatic({ root: webRoot }));
  app.get("*", (c) => {
    const path = c.req.path;
    if (path.startsWith("/api/") || path === "/llms.txt") return c.notFound();
    return c.html(indexHtml);
  });
}

const port = Number(process.env.PORT ?? 8787);
console.log(`Braidlog (Node SQLite) listening on http://127.0.0.1:${port}`);
console.log(`Attachments: local disk at ${dataDir}/uploads`);
if (readOnlyDemo) console.log("READ_ONLY_DEMO: anonymous reads on public endpoints, all writes blocked");
if (existsSync(webIndexPath)) console.log("Web UI: http://localhost:" + port + "/");
serve({ fetch: app.fetch, port });
