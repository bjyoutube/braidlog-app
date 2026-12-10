import { mkdtempSync, readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSupernoteApp } from "../src/app.js";
import { LocalFsBlobAdapter } from "../src/storage/local-blob-adapter.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import type { VectorAdapter } from "../src/storage/adapter.js";
import {
  blocksToMarkdown,
  buildZip,
  diffBlocks,
  extractTags,
  extractWikilinks,
  lineDiff,
  markdownToBlocks,
  normalizeFolder,
  sanitizeZipEntryName,
  stripFrontmatter,
  ZIP_LIMITS,
} from "../src/lib/note-utils.js";
import { isSafeUrl } from "../web/src/lib/safe-url.js";
import { resolveBootstrapToken } from "../src/lib/bootstrap-token.js";
import { parseInlineLink, splitTableRow } from "../web/src/lib/markdown-inline.js";
import { createTranslator } from "../web/src/i18n.js";
import { insertText, localStamp, prefixLines, toggleHeading, wrapSelection } from "../web/src/lib/editor.js";
import {
  buildSandboxDocument,
  looksLikeHtml,
  markdownToHtml,
  stripUnsafeHtml,
} from "../web/src/lib/html-sandbox-core.js";
import { fitDimensions, shouldCompressImage, formatBytes, compressedName } from "../web/src/lib/image-compress-core.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const ftsSql = readFileSync(new URL("../migrations/0002_fts5.sql", import.meta.url), "utf8");

function setupTestApp(opts?: { readOnlyDemo?: boolean; storage?: NodeSqliteAdapter; fts?: boolean; vector?: VectorAdapter }) {
  const storage = opts?.storage ?? new NodeSqliteAdapter(":memory:", initSql);
  // Some Node builds ship SQLite without the FTS5 module. The product target (D1) has it; the
  // local run then exercises the documented LIKE fallback instead of crashing on setup.
  let ftsReady = false;
  if (opts?.fts) {
    try {
      storage.execRaw(ftsSql);
      ftsReady = true;
    } catch {
      ftsReady = false;
    }
  }
  const app = createSupernoteApp({
    storage,
    vector: opts?.vector,
    buildSha: "test-sha",
    readOnlyDemo: opts?.readOnlyDemo,
    bootstrapTokens: {
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-read": { agentId: "muse", role: "read" },
    },
    ai: {
      async expandQuery(q) {
        if (q.includes("안팔림")) return ["유찰"];
        return [];
      },
      async summarize(content) {
        return { model: "mock-grok", summary: `### Summary\n${content.slice(0, 50)}` };
      },
    },
  });
  return { app, storage, ftsReady };
}

const asJson = (r: Response) => r.json() as Promise<any>;
const H_WRITE = { Authorization: "Bearer tok-write", "Content-Type": "application/json", "X-Agent-Id": "rina-main" };
const H_READ = { Authorization: "Bearer tok-read", "X-Agent-Id": "muse" };

describe("Braidlog Contract Suite (48 checks)", () => {
  it("1. Health & OpenAPI & 20-line Agent Guide", async () => {
    const { app } = setupTestApp();
    const h = await app.request("/api/v1/health");
    expect(h.status).toBe(200);
    expect((await asJson(h)).build_sha).toBe("test-sha");

    const guide = await app.request("/api/v1/agent/guide");
    expect(guide.status).toBe(200);
    const guideText = await guide.text();
    expect(guideText).toContain("Braidlog");
    expect(guideText.split("\n").length).toBe(36);
    expect(guideText).toContain("/api/v1/tokens");
    expect(guideText).toContain("GET /api/v1/trash");

    const spec = await app.request("/api/v1/openapi.json");
    expect(spec.status).toBe(200);
    expect((await asJson(spec)).openapi).toBe("3.1.0");

    const llms = await app.request("/llms.txt");
    expect(llms.status).toBe(200);
    const llmsText = await llms.text();
    expect(llmsText).toContain("/api/v1/agent/guide");
    expect(llmsText).toContain("/api/v1/mcp");
    expect(llmsText).toContain("/api/v1/tokens");
    expect(llmsText).toContain("/api/v1/trash");
    expect(llmsText).toContain("/history");
    expect(llmsText).toContain("/comments");
    expect(llmsText.split("\n").length).toBeLessThanOrEqual(34);
  });

  it("2. Scoped auth enforces read-only vs write tokens with ERR| codes", async () => {
    const { app } = setupTestApp();
    const unauth = await app.request("/api/v1/query");
    expect(unauth.status).toBe(401);
    expect(await unauth.text()).toBe("ERR|unauthorized");

    const roWrite = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { ...H_READ, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Blocked write" }),
    });
    expect(roWrite.status).toBe(403);
    expect(await roWrite.text()).toBe("ERR|forbidden_read_only_token");
  });

  it("3. Ingest JSON & TOON + frontmatter strip + deduplication", async () => {
    const { app } = setupTestApp();
    const r1 = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "---\nsecret: 1\n---\n# Auction Note\n\nEV 유찰 2건 #auction" }),
    });
    expect(r1.status).toBe(201);
    const j1 = await asJson(r1);
    expect(j1.dedup).toBe(0);

    const r2 = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Auction Note\n\nEV 유찰 2건 #auction" }),
    });
    expect(r2.status).toBe(200);
    expect((await asJson(r2)).dedup).toBe(1);

    const r3 = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { Authorization: "Bearer tok-write", "Content-Type": "text/plain" },
      body: "@keyring|ev,bolt|## Bolt EV\n\nTOON line ingest works.",
    });
    expect(r3.status).toBe(201);
  });

  it("4. FTS5 search & AI synonym semantic fallback", async () => {
    const { app } = setupTestApp();
    await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# 경매 결과\n\n유찰 차량 3대 정리" }),
    });

    const fts = await app.request("/api/v1/query?q=" + encodeURIComponent("유찰"), { headers: H_READ });
    expect(fts.status).toBe(200);
    const ftsJson = await asJson(fts);
    expect(ftsJson.items.length).toBe(1);

    const sem = await app.request("/api/v1/query?q=" + encodeURIComponent("경매에서 안팔림"), { headers: H_READ });
    expect(sem.status).toBe(200);
    const semJson = await asJson(sem);
    expect(semJson.mode).toBe("semantic");
    expect(semJson.items.length).toBe(1);
  });

  it("5. Layered page reads (summary L0, outline L1, full, ETag 304)", async () => {
    const { app } = setupTestApp();
    const res = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Main Title\n\n## Section A\n\nBody text here." }),
    });
    const { id } = await asJson(res);

    const l0 = await app.request(`/api/v1/pages/${id}?view=summary`, { headers: H_READ });
    expect((await asJson(l0)).summary_l0).toContain("Main Title");

    const l1 = await app.request(`/api/v1/pages/${id}?view=outline`, { headers: H_READ });
    expect((await asJson(l1)).headings.length).toBe(2);

    const full = await app.request(`/api/v1/pages/${id}`, { headers: H_READ });
    const etag = full.headers.get("ETag")!;
    expect(etag).toBeTruthy();

    const notMod = await app.request(`/api/v1/pages/${id}`, { headers: { ...H_READ, "If-None-Match": etag } });
    expect(notMod.status).toBe(304);
  });

  it("6. Optimistic locking PATCH blocks & conflict 409", async () => {
    const { app } = setupTestApp();
    const { id } = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Doc\n\nLine 1" }),
      })
    );

    const ok = await app.request(`/api/v1/pages/${id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, ops: [{ op: "replace", target: "b1", text: "Line 1 updated" }] }),
    });
    expect(ok.status).toBe(200);
    expect((await asJson(ok)).version).toBe(2);

    const conflict = await app.request(`/api/v1/pages/${id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, ops: [{ op: "replace", target: "b1", text: "Stale" }] }),
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.text()).toBe("ERR|version_conflict");
  });

  it("7. Hard delete 403, soft delete snapshot, and restore", async () => {
    const { app } = setupTestApp();
    const { id } = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Temp\n\nDelete test" }),
      })
    );

    const hard = await app.request(`/api/v1/pages/${id}?hard=true`, { method: "DELETE", headers: H_WRITE });
    expect(hard.status).toBe(403);
    expect(await hard.text()).toBe("ERR|hard_delete_forbidden");

    const soft = await app.request(`/api/v1/pages/${id}`, { method: "DELETE", headers: H_WRITE });
    expect(soft.status).toBe(200);

    const gone = await app.request(`/api/v1/pages/${id}`, { headers: H_READ });
    expect(gone.status).toBe(404);

    // M1: the old `?reason=delete` bypass is gone — a trashed note is 404 for readers.
    const trashView = await app.request(`/api/v1/pages/${id}?reason=delete`, { headers: H_READ });
    expect(trashView.status).toBe(404);
    expect(await trashView.text()).toBe("ERR|page_not_found");
    const trashSummary = await app.request(`/api/v1/pages/${id}?view=summary`, { headers: H_READ });
    expect(trashSummary.status).toBe(404);

    const restored = await app.request(`/api/v1/pages/${id}/restore`, { method: "POST", headers: H_WRITE });
    expect(restored.status).toBe(200);
  });

  it("8. Reindex skips unchanged notes", async () => {
    const { app } = setupTestApp();
    const { id } = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Stable Note\n\nNo change" }),
      })
    );

    const r = await app.request(`/api/v1/pages/${id}/reindex`, { method: "POST", headers: H_WRITE });
    expect((await asJson(r)).unchanged).toBe(1);
  });

  it("9. Temporal graph: single cardinality supersedes, multi preserves, as_of queries history", async () => {
    const { app } = setupTestApp();
    await app.request("/api/v1/graph/sync", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        edges: [
          { src: "car:101", rel: "price", dst: "1900", cardinality: "single", valid_from: "2026-12-01T00:00:00Z" },
          { src: "car:101", rel: "tag", dst: "ev", cardinality: "multi" },
        ],
      }),
    });
    await app.request("/api/v1/graph/sync", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        edges: [{ src: "car:101", rel: "price", dst: "1850", cardinality: "single" }],
      }),
    });

    const cur = await app.request("/api/v1/graph/car:101", { headers: H_READ });
    const curJson = await asJson(cur);
    expect(curJson.edges.length).toBe(2);
    expect(curJson.edges.find((e: { rel: string }) => e.rel === "price").dst_id).toBe("1850");
  });

  it("10. MCP JSON-RPC 2.0 initialize, tools/list, tools/call", async () => {
    const { app } = setupTestApp();
    const init = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect((await asJson(init)).result.serverInfo.name).toBe("braidlog");

    const call = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "ingest_note", arguments: { content: "# MCP Note\n\nCreated via MCP" } },
      }),
    });
    expect(JSON.parse((await asJson(call)).result.content[0].text).ok).toBe(true);
  });

  it("10a. MCP tools/list declares all four behaviour hints, as booleans, on every tool", async () => {
    const { app } = setupTestApp();
    const list = (await asJson(
      await app.request("/api/v1/mcp", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      }),
    )) as { result: { tools: Array<{ name: string; annotationsRaw?: unknown; annotations?: Record<string, unknown> }> } };

    // The exact contract each tool advertises, so a client's policy ("may I run this without
    // asking?") is decided from the hints and not from the tool's name.
    const expected: Record<string, Record<string, boolean>> = {
      query_notes: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      read_note: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // A write, but a repeatable one: the content hash dedups onto the existing note.
      ingest_note: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    };
    expect(list.result.tools.map((t) => t.name).sort()).toEqual(Object.keys(expected).sort());
    for (const tool of list.result.tools) {
      expect(tool.annotations, tool.name).toBeTypeOf("object");
      // All four keys present and real booleans — a string "true" would be a different answer.
      for (const key of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
        expect(typeof tool.annotations![key], `${tool.name}.${key}`).toBe("boolean");
      }
      expect(tool.annotations, tool.name).toEqual(expected[tool.name]);
    }
  });

  it("10b. MCP ingest_note is idempotent: the same content answers with the same note", async () => {
    const { app } = setupTestApp();
    const send = async (id: number) =>
      (await asJson(
        await app.request("/api/v1/mcp", {
          method: "POST",
          headers: H_WRITE,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name: "ingest_note", arguments: { content: "# Repeatable\n\nsame bytes" } },
          }),
        }),
      )) as { result: { content: Array<{ text: string }> } };

    const first = JSON.parse((await send(1)).result.content[0].text) as { id: string; dedup: number };
    const second = JSON.parse((await send(2)).result.content[0].text) as { id: string; dedup: number };
    expect(first.dedup).toBe(0);
    expect(second.dedup).toBe(1);
    expect(second.id).toBe(first.id);
    // One note in the workspace, because the second call changed nothing — the idempotentHint.
    const rows = (await asJson(await app.request("/api/v1/query?q=Repeatable", { headers: H_READ }))) as { items?: unknown[]; results?: unknown[] };
    expect((rows.items ?? rows.results ?? []).length).toBe(1);
  });

  it("10c. a generated bootstrap token is never written to the log", () => {
    const logged: string[] = [];
    const token = resolveBootstrapToken({ readOnlyDemo: false, warn: (m) => logged.push(m) });
    expect(token).toMatch(/^sn2_[0-9a-f]{36}$/);
    expect(logged.length).toBe(1);
    expect(logged[0]).toContain("BOOTSTRAP_TOKEN not set");
    // Neither the whole secret nor a usable piece of it reaches the message.
    expect(logged[0]).not.toContain(token!);
    expect(logged[0]).not.toContain(token!.slice(4));
    expect(logged[0]).not.toContain(token!.slice(-6));

    const quiet: string[] = [];
    expect(resolveBootstrapToken({ token: "  given-token  ", readOnlyDemo: false, warn: (m) => quiet.push(m) })).toBe("given-token");
    // A read-only demo has no write token at all, and says nothing.
    expect(resolveBootstrapToken({ readOnlyDemo: true, warn: (m) => quiet.push(m) })).toBeUndefined();
    expect(quiet).toEqual([]);
  });

  it("11. Bulk import & Obsidian ZIP export", async () => {
    const { app } = setupTestApp();
    const imp = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        files: [
          { path: "a.md", content: "# Note A\n\nHello" },
          { path: "b.md", content: "# Note B\n\nWorld" },
        ],
      }),
    });
    expect((await asJson(imp)).imported).toBe(2);

    const zip = await app.request("/api/v1/export/obsidian", { headers: H_READ });
    expect(zip.status).toBe(200);
    expect(zip.headers.get("Content-Type")).toBe("application/zip");
    const buf = new Uint8Array(await zip.arrayBuffer());
    expect(buf[0]).toBe(0x50); // 'P'
    expect(buf[1]).toBe(0x4b); // 'K'
  });

  it("12. Per-agent byte telemetry stats", async () => {
    const { app } = setupTestApp();
    await app.request("/api/v1/query", { headers: H_READ });
    const stats = await app.request("/api/v1/agent/stats", { headers: H_READ });
    const j = await asJson(stats);
    expect(j.agents.length).toBeGreaterThanOrEqual(1);
    expect(j.agents[0].res_bytes).toBeGreaterThan(0);
  });

  it("13. Insights endpoint & read-only demo guard", async () => {
    const { app } = setupTestApp();
    const ins = await app.request("/api/v1/app/insights", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Long text\n\nSome important insight." }),
    });
    expect((await asJson(ins)).model).toBe("mock-grok");

    const demo = setupTestApp({ readOnlyDemo: true }).app;
    const blocked = await demo.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "No write allowed" }),
    });
    expect(blocked.status).toBe(403);
    expect(await blocked.text()).toBe("ERR|demo_read_only");
  });

  it("14. Backward-compatible /api/* aliases match /api/v1/*", async () => {
    const { app } = setupTestApp();
    const h = await app.request("/api/health");
    expect(h.status).toBe(200);
  });

  it("15. Security: blocks spoofed X-Agent-Id & read-only MCP ingest_note", async () => {
    const { app } = setupTestApp();
    const spoof = await app.request("/api/v1/query", {
      headers: { Authorization: "Bearer tok-read", "X-Agent-Id": "rina-main" },
    });
    expect(spoof.status).toBe(403);
    expect(await spoof.text()).toBe("ERR|agent_id_mismatch");

    const mcpWrite = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { ...H_READ, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: { name: "ingest_note", arguments: { content: "# Spoof" } },
      }),
    });
    // JSON-RPC over HTTP: a protocol error is delivered with HTTP 200 (M4).
    expect(mcpWrite.status).toBe(200);
    // M2: MCP errors are JSON-RPC 2.0 objects, not plain `ERR|...` text.
    const mcpErr = (await mcpWrite.json()) as { jsonrpc: string; error: { code: number; data: string } };
    expect(mcpErr.jsonrpc).toBe("2.0");
    expect(mcpErr.error.code).toBe(-32003);
    expect(mcpErr.error.data).toBe("ERR|forbidden_read_only_token");
  });

  it("16. Security: blocks path traversal in /import while allowing v1..v2.md", async () => {
    const { app } = setupTestApp();
    const bad = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ files: [{ path: "../etc/passwd", content: "bad" }] }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toBe("ERR|invalid_import_file");

    const ok = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ files: [{ path: "v1..v2.md", content: "# Dots OK\n\nValid filename" }] }),
    });
    expect(ok.status).toBe(200);
  });

  it("17. Security: blocks prototype-key Bearer bypass & avoids unauthenticated stats writes", async () => {
    const { app, storage } = setupTestApp();
    for (const key of ["constructor", "__proto__", "toString"]) {
      const res = await app.request("/api/v1/query", {
        headers: { Authorization: `Bearer ${key}` },
      });
      expect(res.status).toBe(401);
      expect(await res.text()).toBe("ERR|unauthorized");
    }
    const cnt = await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM agent_api_stats");
    expect(cnt?.c).toBe(0);
  });

  it("18. Security: TOON cannot spoof actor & admin hard=true purges snapshots", async () => {
    const { app, storage } = setupTestApp();
    const res = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { Authorization: "Bearer tok-write", "Content-Type": "text/plain" },
      body: "@owner-fake|tag1|## Spoof Attempt\n\nBody text",
    });
    expect(res.status).toBe(201);
    const { id } = await asJson(res);
    const page = await asJson(await app.request(`/api/v1/pages/${id}`, { headers: H_READ }));
    expect(page.last_actor).toBe("rina-main");

    await app.request(`/api/v1/pages/${id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, ops: [{ op: "replace", target: "b1", text: "Updated" }] }),
    });

    const adminApp = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const purged = await adminApp.request(`/api/v1/pages/${id}?hard=true`, {
      method: "DELETE",
      headers: { Authorization: "Bearer tok-admin" },
    });
    expect(purged.status).toBe(200);
    const snaps = await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM memo_snapshots WHERE memo_id = ?", [id]);
    expect(snaps?.c).toBe(0);
  });

  it("19. Security: /import validates all files atomically before inserting", async () => {
    const { app, storage } = setupTestApp();
    const res = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        files: [
          { path: "good.md", content: "# Good\n\nShould not persist" },
          { path: "../bad.md", content: "Bad" },
        ],
      }),
    });
    expect(res.status).toBe(400);
    const cnt = await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM memos");
    expect(cnt?.c).toBe(0);
  });

  it("20. Robustness: preserves explicit tags on PATCH/reindex & validates types/frontmatter", async () => {
    const { app, storage } = setupTestApp();
    const badTags = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Test", tags: "notarray" }),
    });
    expect(badTags.status).toBe(400);

    const emptyFm = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "---\n---" }),
    });
    expect(emptyFm.status).toBe(400);

    const created = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Tags\n\nBody", tags: ["explicit-tag"] }),
      }),
    );
    await app.request(`/api/v1/pages/${created.id}/reindex`, { method: "POST", headers: H_WRITE });
    const row = await storage.first<{ tags_json: string }>("SELECT tags_json FROM memos WHERE id = ?", [created.id]);
    expect(JSON.parse(row!.tags_json)).toContain("explicit-tag");
  });

  it("21. Robustness: MCP notifications 202, unknown tool -32602, Windows path blocked", async () => {
    const { app } = setupTestApp();
    const notif = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { ...H_READ, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notif.status).toBe(202);

    const unk = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { ...H_READ, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope" } }),
    });
    expect((await asJson(unk)).error.code).toBe(-32602);

    const winPath = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ files: [{ path: "C:\\bad.md", content: "x" }] }),
    });
    expect(winPath.status).toBe(400);
  });

  it("22. Migration: admin /import preserves id, tags, timestamps, comments, and edges", async () => {
    const { storage } = setupTestApp();
    const adminApp = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const res = await adminApp.request("/api/v1/import", {
      method: "POST",
      headers: { Authorization: "Bearer tok-admin", "Content-Type": "application/json" },
      body: JSON.stringify({
        files: [
          {
            id: "legacy-uuid-1",
            path: "legacy-uuid-1.md",
            content: "# Legacy Note\n\nPreserved body",
            tags: ["migrated"],
            created_at: "2026-11-01T00:00:00Z",
            updated_at: "2026-11-02T00:00:00Z",
            last_actor: "muse",
            comments: [{ id: "c-1", content: "Old comment", author: "owner", created_at: "2026-11-01T01:00:00Z" }],
          },
        ],
        edges: [{ src: "legacy-uuid-1", rel: "topic", dst: "supernote", memo_id: "legacy-uuid-1" }],
      }),
    });
    expect(res.status).toBe(200);
    const j = await asJson(res);
    expect(j.imported).toBe(1);
    expect(j.edges_imported).toBe(1);

    const row = await storage.first<{ id: string; last_actor: string; created_at: string; tags_json: string }>(
      "SELECT id, last_actor, created_at, tags_json FROM memos WHERE id = ?",
      ["legacy-uuid-1"],
    );
    expect(row?.last_actor).toBe("muse");
    // #7: a restored timestamp is normalised to ISO-8601 like every other write.
    expect(row?.created_at).toBe(new Date("2026-11-01T00:00:00Z").toISOString());
    expect(JSON.parse(row!.tags_json)).toContain("migrated");
    const cm = await storage.first<{ count: number }>("SELECT COUNT(*) AS count FROM comments WHERE memo_id = ?", ["legacy-uuid-1"]);
    expect(cm?.count).toBe(1);
  });

  it("23. Audit P0: /import enforces tag/comment limits & hard=true purges src/dst orphan edges", async () => {
    const { app, storage } = setupTestApp();
    const tooManyTags = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        files: [{ path: "t.md", content: "# T", tags: Array.from({ length: 51 }, (_, i) => `t${i}`) }],
      }),
    });
    expect(tooManyTags.status).toBe(400);

    const adminApp = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const created = await asJson(
      await adminApp.request("/api/v1/ingest", {
        method: "POST",
        headers: { Authorization: "Bearer tok-admin", "Content-Type": "application/json" },
        body: JSON.stringify({ content: "# Orphan Target\n\nBody" }),
      }),
    );
    await storage.execute(
      "INSERT INTO edges (id, src_id, rel, dst_id, cardinality, valid_from, memo_id, created_at) VALUES (?, ?, 'links', 'other', 'multi', '2026-12-07', NULL, '2026-12-07')",
      ["orphan-e1", created.id],
    );
    await adminApp.request(`/api/v1/pages/${created.id}?hard=true`, {
      method: "DELETE",
      headers: { Authorization: "Bearer tok-admin" },
    });
    const left = await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM edges WHERE id = 'orphan-e1'");
    expect(left?.c).toBe(0);
  });

  it("24. Audit P0: PATCH & reindex sync VectorAdapter embeddings", async () => {
    const upserts: string[] = [];
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      vector: {
        async upsert(id) { upserts.push(id); },
        async search() { return []; },
        async delete() {},
      },
      bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } },
    });
    const created = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Vec\n\nOriginal" }),
      }),
    );
    const page = await asJson(await app.request(`/api/v1/pages/${created.id}?include=blocks`, { headers: { Authorization: "Bearer tok-write" } }));
    const patchRes = await app.request(`/api/v1/pages/${created.id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, ops: [{ op: "replace", target: page.blocks[0].id, text: "# Vec Updated" }] }),
    });
    expect(patchRes.status).toBe(200);
    expect(upserts.length).toBe(2);

    // Also trigger reindex after changing title directly to verify reindex syncs VectorAdapter
    await storage.execute("UPDATE memos SET content = '# Vec Reindexed\n\nNew body' WHERE id = ?", [created.id]);
    const reindexRes = await app.request(`/api/v1/pages/${created.id}/reindex`, { method: "POST", headers: H_WRITE });
    expect(reindexRes.status).toBe(200);
    expect(upserts.length).toBe(3);
  });

  it("25. Read-only demo skips agent_api_stats D1 writes", async () => {
    const { app, storage } = setupTestApp({ readOnlyDemo: true });
    const before = await storage.first<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM agent_api_stats", []);
    const res = await app.request("/api/v1/query?q=Braidlog", { headers: H_READ });
    expect(res.status).toBe(200);
    const after = await storage.first<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM agent_api_stats", []);
    expect(after?.cnt).toBe(before?.cnt);
  });

  it("26. MCP read_note answers HTTP 200 with JSON-RPC -32004 when the note is missing", async () => {
    const { app } = setupTestApp();
    const res = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { ...H_READ, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "read_note", arguments: { id: "non-existent-id" } } }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { error: { code: number; message: string } };
    expect(body.error.code).toBe(-32004);
  });

  it("27. /import deduplicates identical edges while preserving distinct valid_from history", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const H_ADM = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
    const payload = {
      files: [{ id: "edge-hist-1", path: "edge-hist.md", content: "# Edge Hist\n\nBody" }],
      edges: [
        { src: "car:101", rel: "price", dst: "1900", memo_id: "edge-hist-1", valid_from: "2026-01-01" },
        { src: "car:101", rel: "price", dst: "1900", memo_id: "edge-hist-1", valid_from: "2026-06-01" },
      ],
    };
    const r1 = await app.request("/api/v1/import", { method: "POST", headers: H_ADM, body: JSON.stringify(payload) });
    expect(r1.status).toBe(200);
    const j1 = (await r1.json()) as { edges_imported: number };
    expect(j1.edges_imported).toBe(2);

    const r2 = await app.request("/api/v1/import", { method: "POST", headers: H_ADM, body: JSON.stringify(payload) });
    expect(r2.status).toBe(200);
    const j2 = (await r2.json()) as { edges_imported: number };
    expect(j2.edges_imported).toBe(0);
  });

  it("28. Pre-parse size guards reject >6MiB /import and >1MiB /mcp with 413", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const H_ADM = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
    const bigImport = await app.request("/api/v1/import", {
      method: "POST",
      headers: { ...H_ADM, "Content-Length": String(6_291_457) },
      body: "{}",
    });
    expect(bigImport.status).toBe(413);

    const bigMcp = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_ADM,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", pad: "x".repeat(1_048_600) }),
    });
    expect(bigMcp.status).toBe(413);
  });

  it("29. Pagination offset > 0 skips semantic fallback & OpenAPI covers core endpoints", async () => {
    const { app } = setupTestApp();
    await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# 유찰 테스트\n\n유찰 매물 본문" }),
    });
    const outOfRange = await asJson(await app.request("/api/v1/query?q=%EC%95%88%ED%8C%94%EB%A6%BC&offset=99999", { headers: H_READ }));
    expect(outOfRange.items.length).toBe(0);

    const spec = await asJson(await app.request("/api/v1/openapi.json"));
    expect(Object.keys(spec.paths)).toContain("/api/v1/query");
    expect(Object.keys(spec.paths)).toContain("/api/v1/mcp");
  });

  it("30. Optional ?format=toon query mode cuts search payload size without breaking JSON default", async () => {
    const { app } = setupTestApp();
    await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# TOON Test Note\n\nCompact search output benchmark check." }),
    });
    const jsonRes = await app.request("/api/v1/query?q=TOON", { headers: H_READ });
    const jsonText = await jsonRes.text();
    const toonRes = await app.request("/api/v1/query?q=TOON&format=toon", { headers: H_READ });
    const toonText = await toonRes.text();
    expect(toonRes.status).toBe(200);
    expect(toonText.startsWith("OK|mode=")).toBe(true);
    expect(toonText).toContain("|TOON Test Note|");
    expect(Buffer.byteLength(toonText, "utf8")).toBeLessThan(Buffer.byteLength(jsonText, "utf8"));
  });

  it("31. File attachments: write upload -> public serve, read token 403, demo 403, unconfigured 501", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      blob: new LocalFsBlobAdapter(mkdtempSync(join(tmpdir(), "sn2-blob-"))),
      bootstrapTokens: {
        "tok-write": { agentId: "rina-main", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
      },
    });
    const upload = (token: string) => {
      const form = new FormData();
      form.set("file", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "photo.png", { type: "image/png" }));
      return app.request("/api/v1/files", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
    };

    const created = await upload("tok-write");
    expect(created.status).toBe(201);
    const meta = (await created.json()) as { key: string; url: string; content_type: string; size: number };
    expect(meta.url).toBe(`/api/v1/files/${meta.key}`);
    expect(meta.content_type).toBe("image/png");
    expect(meta.size).toBe(4);

    const served = await app.request(meta.url);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("cache-control")).toContain("immutable");
    expect((await served.arrayBuffer()).byteLength).toBe(4);

    expect(await (await app.request("/api/v1/files/absent.png")).text()).toBe("ERR|file_not_found");
    expect((await app.request("/api/v1/files/photo..png")).status).toBe(400);

    const readDenied = await upload("tok-read");
    expect(readDenied.status).toBe(403);
    expect(await readDenied.text()).toBe("ERR|forbidden_read_only_token");

    const readOnlyApp = createSupernoteApp({
      storage,
      blob: new LocalFsBlobAdapter(mkdtempSync(join(tmpdir(), "sn2-blob-ro-"))),
      readOnlyDemo: true,
      bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } },
    });
    const demoForm = new FormData();
    demoForm.set("file", new File([new Uint8Array([1, 2, 3])], "demo.bin"));
    const demoDenied = await readOnlyApp.request("/api/v1/files", {
      method: "POST",
      headers: { Authorization: "Bearer tok-write" },
      body: demoForm,
    });
    expect(demoDenied.status).toBe(403);
    expect(await demoDenied.text()).toBe("ERR|demo_read_only");

    const noBlobApp = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } },
    });
    const noBlobForm = new FormData();
    noBlobForm.set("file", new File([new Uint8Array([1])], "x.bin"));
    const notConfigured = await noBlobApp.request("/api/v1/files", {
      method: "POST",
      headers: { Authorization: "Bearer tok-write" },
      body: noBlobForm,
    });
    expect(notConfigured.status).toBe(501);
    expect(await notConfigured.text()).toBe("ERR|blob_not_configured");

    const health = (await (await app.request("/api/v1/health")).json()) as { blob_enabled: boolean };
    expect(health.blob_enabled).toBe(true);
  });

  it("32. Conditional GET: weak ETag (W/ from gzip proxies) returns 304", async () => {
    const { app } = setupTestApp();
    const created = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Weak ETag Test\n\nBody" }),
      }),
    )) as { id: string };
    const first = await app.request(`/api/v1/pages/${created.id}`, { headers: H_READ });
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;
    expect(etag).toBeTruthy();

    const weakInm = await app.request(`/api/v1/pages/${created.id}`, {
      headers: { ...H_READ, "If-None-Match": `W/${etag}` },
    });
    expect(weakInm.status).toBe(304);
  });

  it("33. Full edit: PUT /pages/:id updates content with optimistic locking", async () => {
    const { app } = setupTestApp();
    const created = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Original\n\nFirst draft" }),
      }),
    )) as { id: string; version: number };

    const conflict = await app.request(`/api/v1/pages/${created.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 99, content_md: "# Stale" }),
    });
    expect(conflict.status).toBe(409);

    const updated = (await asJson(
      await app.request(`/api/v1/pages/${created.id}`, {
        method: "PUT",
        headers: H_WRITE,
        body: JSON.stringify({ expected_version: created.version, content_md: "# Edited\n\nSecond draft #edited" }),
      }),
    )) as { ok: boolean; version: number };
    expect(updated.ok).toBe(true);
    expect(updated.version).toBe(2);

    const page = (await asJson(await app.request(`/api/v1/pages/${created.id}`, { headers: H_READ }))) as {
      title: string;
      content_md: string;
    };
    expect(page.title).toBe("Edited");
    expect(page.content_md).toContain("Second draft");

    // Editing refreshes ingest_hash, so the edited body dedupes back to this note.
    const dedup = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Edited\n\nSecond draft #edited" }),
      }),
    )) as { dedup: number; id: string };
    expect(dedup.dedup).toBe(1);
    expect(dedup.id).toBe(created.id);
  });

  it("34. P2-9 incremental diff: ?since_version returns changed/removed blocks only", async () => {
    const { app, storage } = setupTestApp();
    const created = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Diff Doc\n\nLine A" }),
      }),
    )) as { id: string };
    const v1 = (await asJson(await app.request(`/api/v1/pages/${created.id}?include=blocks`, { headers: H_READ }))) as {
      blocks: Array<{ id: string; text: string }>;
    };
    expect(v1.blocks.length).toBe(2);

    const edited = (await asJson(
      await app.request(`/api/v1/pages/${created.id}`, {
        method: "PUT",
        headers: H_WRITE,
        body: JSON.stringify({ expected_version: 1, content_md: "# Diff Doc\n\nLine A changed\n\nBrand new" }),
      }),
    )) as { version: number };
    expect(edited.version).toBe(2);

    const diff = (await asJson(await app.request(`/api/v1/pages/${created.id}?since_version=1`, { headers: H_READ }))) as {
      mode: string;
      version: number;
      changed_blocks: Array<{ id: string; text: string }>;
      removed_block_ids: string[];
      unchanged_count: number;
    };
    expect(diff.mode).toBe("diff");
    expect(diff.version).toBe(2);
    expect(diff.changed_blocks.map((b) => b.id)).toEqual(["b1", "b2"]);
    expect(diff.changed_blocks[0].text).toBe("Line A changed");
    // Content matching (not positional ids): `Line A` really did vanish, so its old id is
    // reported as removed while the edited line arrives as a changed block.
    expect(diff.removed_block_ids).toEqual(["b1"]);
    expect(diff.unchanged_count).toBe(1);

    const upToDate = (await asJson(await app.request(`/api/v1/pages/${created.id}?since_version=2`, { headers: H_READ }))) as {
      mode: string;
      changed_blocks: unknown[];
      unchanged_count: number;
    };
    expect(upToDate.mode).toBe("diff");
    expect(upToDate.changed_blocks.length).toBe(0);
    expect(upToDate.unchanged_count).toBe(3);

    const ahead = (await asJson(await app.request(`/api/v1/pages/${created.id}?since_version=9`, { headers: H_READ }))) as {
      mode: string;
      changed_blocks: unknown[];
    };
    expect(ahead.mode).toBe("diff");
    expect(ahead.changed_blocks.length).toBe(0);

    // Removal: shrinking the note reports the vanished block ids.
    await app.request(`/api/v1/pages/${created.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 2, content_md: "# Diff Doc" }),
    });
    const removed = (await asJson(await app.request(`/api/v1/pages/${created.id}?since_version=2`, { headers: H_READ }))) as {
      removed_block_ids: string[];
      changed_blocks: unknown[];
    };
    expect(removed.removed_block_ids).toEqual(["b1", "b2"]);
    expect(removed.changed_blocks.length).toBe(0);

    // No snapshot for the requested version -> clean fallback to the full read.
    await storage.execute("DELETE FROM memo_snapshots WHERE memo_id = ?", [created.id]);
    const fallback = (await asJson(
      await app.request(`/api/v1/pages/${created.id}?since_version=2`, { headers: H_READ }),
    )) as { diff_fallback: string; content_md: string; mode?: string };
    expect(fallback.diff_fallback).toBe("snapshot_not_found");
    expect(fallback.content_md).toContain("# Diff Doc");
    expect(fallback.mode).toBeUndefined();

    // Non-numeric since_version is ignored (backwards compatible full read).
    const ignored = (await asJson(
      await app.request(`/api/v1/pages/${created.id}?since_version=abc`, { headers: H_READ }),
    )) as { content_md?: string };
    expect(ignored.content_md).toBeTruthy();
  });

  it("35. P2-6 list mode ?format=toon returns OK|mode=list header and id|title|summary lines", async () => {
    const { app } = setupTestApp();
    for (const title of ["Alpha Note", "Beta Note"]) {
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: `# ${title}\n\nBody of ${title}.` }),
      });
    }

    const toon = await app.request("/api/v1/query?format=toon", { headers: H_READ });
    expect(toon.status).toBe(200);
    expect(toon.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    const toonText = await toon.text();
    const lines = toonText.split("\n");
    expect(lines[0]).toBe("OK|mode=list|total=2|limit=10|offset=0");
    expect(lines.length).toBe(3);
    expect(lines[1]).toMatch(/^[0-9a-f-]{36}\|(Alpha Note|Beta Note)\|/);
    expect(toonText).toContain("|Alpha Note|");
    expect(toonText).toContain("|Beta Note|");

    const jsonRes = await app.request("/api/v1/query", { headers: H_READ });
    const jsonText = await jsonRes.text();
    expect(Buffer.byteLength(toonText, "utf8")).toBeLessThan(Buffer.byteLength(jsonText, "utf8"));

    // Search mode keeps its compact form too.
    const toonSearch = await app.request("/api/v1/query?q=Alpha&format=toon", { headers: H_READ });
    expect((await toonSearch.text()).startsWith("OK|mode=")).toBe(true);
    expect(await (await app.request("/api/v1/query?q=Alpha&format=toon", { headers: H_READ })).text()).toContain("|Alpha Note|");

    // limit/offset are echoed in list mode
    const paged = await (await app.request("/api/v1/query?format=toon&limit=1&offset=1", { headers: H_READ })).text();
    expect(paged.split("\n")[0]).toBe("OK|mode=list|total=2|limit=1|offset=1");
  });

  it("36. P2-8 [[wikilink]] mentions auto-sync graph edges on create, update, dedupe and import", async () => {
    const { app } = setupTestApp();
    const beta = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Beta Target\n\nBody" }),
      }),
    )) as { id: string };
    const alpha = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Alpha Source\n\nSee [[Beta Target]] and [[Missing Note]]." }),
      }),
    )) as { id: string };

    type Edge = { rel: string; src_id: string; dst_id: string; memo_id: string | null };
    const wikilinksOf = async (id: string) =>
      ((await asJson(await app.request(`/api/v1/graph/${id}`, { headers: H_READ }))) as { edges: Edge[] }).edges.filter(
        (e) => e.rel === "wikilink",
      );

    const created = await wikilinksOf(alpha.id);
    expect(created.length).toBe(1);
    expect(created[0].src_id).toBe(alpha.id);
    expect(created[0].dst_id).toBe(beta.id);
    expect(created[0].memo_id).toBe(alpha.id);

    // Removing the mention deletes the stale edge.
    await app.request(`/api/v1/pages/${alpha.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, content_md: "# Alpha Source\n\nNo links now." }),
    });
    expect((await wikilinksOf(alpha.id)).length).toBe(0);

    // Repeated mentions (plain + aliased) never duplicate the (src, dst, rel) edge.
    await app.request(`/api/v1/pages/${alpha.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({
        expected_version: 2,
        content_md: "# Alpha Source\n\n[[Beta Target]] again and [[Beta Target|alias]] too.",
      }),
    });
    expect((await wikilinksOf(alpha.id)).length).toBe(1);

    // Block PATCH keeps the graph in sync as well.
    const page = (await asJson(await app.request(`/api/v1/pages/${alpha.id}?include=blocks`, { headers: H_READ }))) as {
      blocks: Array<{ id: string }>;
    };
    const patched = await app.request(`/api/v1/pages/${alpha.id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({
        expected_version: 3,
        ops: [{ op: "insert", target: page.blocks[1].id, position: "after", text: "Another [[Beta Target]] line" }],
      }),
    });
    expect(patched.status).toBe(200);
    expect((await wikilinksOf(alpha.id)).length).toBe(1);

    // Import resolves links between notes created in the same batch.
    const imported = (await asJson(
      await app.request("/api/v1/import", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({
          files: [
            { path: "gamma.md", content: "# Gamma Note\n\nLinks to [[Delta Note]]." },
            { path: "delta.md", content: "# Delta Note\n\nBody" },
          ],
        }),
      }),
    )) as { imported: number; wikilink_edges: number };
    expect(imported.imported).toBe(2);
    expect(imported.wikilink_edges).toBe(1);
  });

  it("37. P1-4 AI query expansion: cache hits and per-UTC-day cap stop repeat AI calls", async () => {
    const calls: string[] = [];
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      aiExpansionDailyCap: 2,
      bootstrapTokens: {
        "tok-write": { agentId: "rina-main", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
      },
      ai: {
        async expandQuery(q) {
          calls.push(q);
          return q.includes("안팔림") ? ["유찰"] : ["nowhere-term"];
        },
        async summarize() {
          return { model: "mock", summary: "s" };
        },
      },
    });
    await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# 경매 결과\n\n유찰 차량 3대" }),
    });

    type Expansion = { source: string; used_today: number; daily_cap: number };
    const ask = async (q: string) =>
      (await asJson(await app.request(`/api/v1/query?q=${encodeURIComponent(q)}`, { headers: H_READ }))) as {
        mode: string;
        items: unknown[];
        ai_expansion?: Expansion;
      };

    const first = await ask("경매에서 안팔림");
    expect(first.mode).toBe("semantic");
    expect(first.items.length).toBe(1);
    expect(first.ai_expansion?.source).toBe("ai");
    expect(first.ai_expansion?.daily_cap).toBe(2);
    expect(calls.length).toBe(1);

    // Same query (even with different spacing/case) is served from cache: zero AI calls.
    const cached = await ask("경매에서  안팔림");
    expect(cached.ai_expansion?.source).toBe("cache");
    expect(cached.items.length).toBe(1);
    expect(calls.length).toBe(1);

    const secondDistinct = await ask("없는말 하나");
    expect(secondDistinct.ai_expansion?.source).toBe("ai");
    expect(calls.length).toBe(2);

    // Cap (2/day) reached: further misses skip the AI entirely.
    const capped = await ask("없는말 둘");
    expect(capped.ai_expansion?.source).toBe("capped");
    expect(capped.ai_expansion?.used_today).toBe(2);
    expect(calls.length).toBe(2);
    expect(capped.items.length).toBe(0);
  });

  it("38. P1-5 cursor keyset pagination + 409 conflict copy in all 5 locales", async () => {
    const { app } = setupTestApp();
    for (const title of ["Page One", "Page Two", "Page Three"]) {
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: `# ${title}\n\nBody ${title}.` }),
      });
    }

    type ListPage = { items: Array<{ id: string; updated_at: string }>; next_cursor: string | null; total: number };
    const first = (await asJson(await app.request("/api/v1/query?limit=2", { headers: H_READ }))) as ListPage;
    expect(first.items.length).toBe(2);
    expect(first.total).toBe(3);
    expect(first.next_cursor).toBe(`0|${first.items[1].updated_at}|${first.items[1].id}`);

    const second = (await asJson(
      await app.request(`/api/v1/query?limit=2&cursor=${encodeURIComponent(String(first.next_cursor))}`, { headers: H_READ }),
    )) as ListPage;
    expect(second.items.length).toBe(1);
    expect(second.next_cursor).toBeNull();
    const seen = new Set([...first.items, ...second.items].map((i) => i.id));
    expect(seen.size).toBe(3);

    // offset stays backwards-compatible and agrees with the cursor page.
    const offsetPage = (await asJson(await app.request("/api/v1/query?limit=2&offset=2", { headers: H_READ }))) as ListPage;
    expect(offsetPage.items.length).toBe(1);
    expect(offsetPage.items[0].id).toBe(second.items[0].id);

    // A malformed cursor degrades to offset mode instead of erroring.
    const bogus = await app.request("/api/v1/query?limit=2&cursor=not-a-cursor", { headers: H_READ });
    expect(bogus.status).toBe(200);
    expect(((await asJson(bogus)) as ListPage).items.length).toBe(2);

    // 409 from a stale edit version — the editor surfaces note.editConflict for it.
    const created = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Conflict Note\n\nv1" }),
      }),
    )) as { id: string };
    await app.request(`/api/v1/pages/${created.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, content_md: "# Conflict Note\n\nv2" }),
    });
    const stale = await app.request(`/api/v1/pages/${created.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, content_md: "# Conflict Note\n\nstale" }),
    });
    expect(stale.status).toBe(409);
    expect(await stale.text()).toBe("ERR|version_conflict");

    const en = createTranslator("en");
    expect(en("note.editConflict")).toContain("Reload");
    for (const locale of ["ko", "ja", "zh", "es"] as const) {
      const message = createTranslator(locale)("note.editConflict");
      expect(message.length).toBeGreaterThan(10);
      expect(message).not.toBe(en("note.editConflict"));
      const failed = createTranslator(locale)("note.editFailed");
      expect(failed).not.toBe(en("note.editFailed"));
    }
  });
});

describe("READ_ONLY_DEMO public read access (5 checks)", () => {
  const seedNote = async (app: ReturnType<typeof setupTestApp>["app"], content: string) =>
    (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content }),
      }),
    )) as { id: string };

  it("39. Normal mode: anonymous GET/POST on /api/v1 stays 401", async () => {
    const { app } = setupTestApp();
    for (const path of ["/api/v1/query", "/api/v1/pages/anything", "/api/v1/graph/anything", "/api/v1/export/obsidian"]) {
      const res = await app.request(path);
      expect(res.status).toBe(401);
      expect(await res.text()).toBe("ERR|unauthorized");
    }
    const post = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "anonymous write" }),
    });
    expect(post.status).toBe(401);
  });

  it("40. READ_ONLY_DEMO: anonymous GET query/pages/graph/export return 200", async () => {
    const { app: writer, storage } = setupTestApp();
    const created = await seedNote(writer, "# Demo Note\n\nAnyone may read this. See [[Demo Note]]");
    const demo = setupTestApp({ storage, readOnlyDemo: true }).app;

    const query = await demo.request("/api/v1/query?limit=3");
    expect(query.status).toBe(200);
    expect((await asJson(query)).items.length).toBe(1);

    const page = await demo.request(`/api/v1/pages/${created.id}`);
    expect(page.status).toBe(200);
    expect((await asJson(page)).title).toBe("Demo Note");

    const graph = await demo.request(`/api/v1/graph/${created.id}`);
    expect(graph.status).toBe(200);

    const exportZip = await demo.request("/api/v1/export/obsidian");
    expect(exportZip.status).toBe(200);
    expect(exportZip.headers.get("content-type")).toContain("application/zip");
  });

  it("41. READ_ONLY_DEMO: writes, insights and deletes return 403 ERR|demo_read_only", async () => {
    const { app: writer, storage } = setupTestApp();
    const created = await seedNote(writer, "# Protected Note\n\nSeed only.");
    const demo = setupTestApp({ storage, readOnlyDemo: true }).app;

    const ingest = await demo.request("/api/v1/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "anonymous write" }),
    });
    expect(ingest.status).toBe(403);
    expect(await ingest.text()).toBe("ERR|demo_read_only");

    for (const [method, path] of [
      ["DELETE", `/api/v1/pages/${created.id}`],
      ["PUT", `/api/v1/pages/${created.id}`],
      ["POST", "/api/v1/app/insights"],
      ["POST", "/api/v1/import"],
    ] as const) {
      const res = await demo.request(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "x", content_md: "x", files: [] }),
      });
      expect(res.status).toBe(403);
      expect(await res.text()).toBe("ERR|demo_read_only");
    }
  });

  it("42. READ_ONLY_DEMO: admin/telemetry and MCP still require a Bearer token", async () => {
    const { app: writer, storage } = setupTestApp();
    await seedNote(writer, "# Admin Surface\n\nTelemetry stays private.");
    const demo = setupTestApp({ storage, readOnlyDemo: true }).app;

    // Byte telemetry is an owner surface, not public demo data. R2: in the demo an anonymous
    // caller is told the door is closed (403) rather than being sent to look for a token (401).
    const stats = await demo.request("/api/v1/agent/stats");
    expect(stats.status).toBe(403);
    expect(await stats.text()).toBe("ERR|forbidden");

    // MCP is a POST endpoint whose tools can ingest: keep it token-only.
    const mcp = await demo.request("/api/v1/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcp.status).toBe(401);

    // Token management exists now, but a read-only demo never issues or lists tokens.
    const tokens = await demo.request("/api/v1/tokens");
    expect(tokens.status).toBe(403);
    expect(await tokens.text()).toBe("ERR|demo_read_only");
  });

  it("43. READ_ONLY_DEMO: a bogus Bearer token is rejected, never downgraded to the demo actor", async () => {
    const { app: writer, storage } = setupTestApp();
    await seedNote(writer, "# Token Check\n\nBad tokens must fail.");
    const demo = setupTestApp({ storage, readOnlyDemo: true }).app;

    const res = await demo.request("/api/v1/query", { headers: { Authorization: "Bearer not-a-real-token" } });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("ERR|unauthorized");
  });
});

describe("Query search regressions (3 checks)", () => {
  const ingest = (app: ReturnType<typeof setupTestApp>["app"], content: string) =>
    app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content }),
    });

  it("44. FTS: total counts every match and a page past the end stays mode=fts", async () => {
    const { app, ftsReady } = setupTestApp({ fts: true });
    for (let i = 1; i <= 5; i++) {
      expect((await ingest(app, `# Quokka Note ${i}\n\nquokka sighting number ${i}`)).status).toBe(201);
    }
    // Without the FTS5 module the same paging contract is served by the LIKE fallback; the mode
    // name is the only difference, and it is asserted honestly for this runtime.
    const expectMode = ftsReady ? "fts" : "keyword";

    const first = await asJson(await app.request("/api/v1/query?q=quokka&limit=2", { headers: H_READ }));
    expect(first.mode).toBe(expectMode);
    expect(first.total).toBe(5);
    expect(first.items.length).toBe(2);
    // A search answer is a list of notes, not of ids: a row without its title painted blank cards
    // on the workspace (the FTS page used to hand back the ranking's id list).
    expect((first.items[0] as { title?: string }).title ?? "").toContain("Quokka");

    const second = await asJson(await app.request("/api/v1/query?q=quokka&limit=2&offset=2", { headers: H_READ }));
    expect(second.mode).toBe(expectMode);
    expect(second.total).toBe(5);
    expect(second.items.length).toBe(2);
    const firstIds = first.items.map((item: { id: string }) => item.id);
    const secondIds = second.items.map((item: { id: string }) => item.id);
    expect(firstIds.some((id: string) => secondIds.includes(id))).toBe(false);

    const third = await asJson(await app.request("/api/v1/query?q=quokka&limit=2&offset=4", { headers: H_READ }));
    expect(third.total).toBe(5);
    expect(third.items.length).toBe(1);

    // Offset past the last hit must report the real total, not fall through to a fallback.
    const past = await asJson(await app.request("/api/v1/query?q=quokka&limit=2&offset=8", { headers: H_READ }));
    expect(past.mode).toBe(expectMode);
    expect(past.total).toBe(5);
    expect(past.items.length).toBe(0);
  });

  it("45. Vector fallback keeps score order, skips trashed hits and pages without overlap", async () => {
    const { app: writer, storage } = setupTestApp();
    const ids: string[] = [];
    for (const title of ["Alpha", "Bravo", "Charlie", "Delta"]) {
      const created = await asJson(await ingest(writer, `# ${title}\n\nbody without the query token`));
      ids.push(created.id);
      // No FTS triggers in this storage: the LIKE scan only.
    }
    await storage.execute("UPDATE memos SET status = 'trashed' WHERE id = ?", [ids[3]]);

    // Deliberately return hits out of order; Delta's high score must still be filtered (trashed).
    const hits = [
      { id: ids[1], score: 0.55 },
      { id: ids[3], score: 0.99 },
      { id: ids[0], score: 0.72 },
      { id: ids[2], score: 0.91 },
      { id: ids[0], score: 0.72 },
    ];
    const vector: VectorAdapter = {
      async upsert() {},
      async delete() {},
      async search() {
        return hits;
      },
    };
    const semantic = createSupernoteApp({
      storage,
      vector,
      buildSha: "test-sha",
      bootstrapTokens: { "tok-read": { agentId: "muse", role: "read" } },
    });

    const page1 = await asJson(await semantic.request("/api/v1/query?q=zephyr&limit=2", { headers: H_READ }));
    expect(page1.mode).toBe("semantic");
    expect(page1.total).toBe(3);
    expect(page1.items.map((i: { id: string }) => i.id)).toEqual([ids[2], ids[0]]);

    const page2 = await asJson(await semantic.request("/api/v1/query?q=zephyr&limit=2&offset=2", { headers: H_READ }));
    expect(page2.mode).toBe("semantic");
    expect(page2.total).toBe(3);
    expect(page2.items.map((i: { id: string }) => i.id)).toEqual([ids[1]]);
  });

  it("46. AI synonym expansion reports the true total and pages at offset > 0", async () => {
    const { app } = setupTestApp();
    for (let i = 1; i <= 3; i++) {
      expect((await ingest(app, `# Auction Result ${i}\n\nEV 유찰 기록 ${i}`)).status).toBe(201);
    }

    const query = `/api/v1/query?q=${encodeURIComponent("경매에서 안팔림")}&limit=2`;
    const page1 = await asJson(await app.request(query, { headers: H_READ }));
    expect(page1.mode).toBe("semantic");
    expect(page1.total).toBe(3);
    expect(page1.items.length).toBe(2);

    const page2 = await asJson(await app.request(`${query}&offset=2`, { headers: H_READ }));
    expect(page2.mode).toBe("semantic");
    expect(page2.total).toBe(3);
    expect(page2.items.length).toBe(1);
    const ids = new Set(page1.items.map((i: { id: string }) => i.id));
    for (const item of page2.items) expect(ids.has(item.id)).toBe(false);
  });
});

describe("Block round-trip regressions (2 checks)", () => {
  // Headings, a paragraph, a fenced code block, a table, a numbered list and a
  // nested list — every structure PATCH used to corrupt.
  const structuredNote = [
    "# Release Notes",
    "",
    "Intro paragraph.",
    "",
    "```bash",
    "npm install",
    "npm run dev",
    "  indented_code()",
    "```",
    "",
    "| Col A | Col B |",
    "| --- | --- |",
    "| 1 | 2 |",
    "| 3 | 4 |",
    "",
    "1. First step",
    "2. Second step",
    "   - nested bullet A",
    "   - nested bullet B",
    "",
    "Closing paragraph.",
  ].join("\n");

  it("47. markdownToBlocks/blocksToMarkdown round-trips code, tables and nested lists byte-for-byte", () => {
    expect(blocksToMarkdown(markdownToBlocks(structuredNote))).toBe(structuredNote);
  });

  it("48. PATCH keeps code fences, tables, numbered and nested lists intact; insert ids never collide", async () => {
    const { app } = setupTestApp();
    const created = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: structuredNote }),
      }),
    )) as { id: string };

    const page = (await asJson(
      await app.request(`/api/v1/pages/${created.id}?include=blocks`, { headers: H_READ }),
    )) as { blocks: Array<{ id: string; type: string; text: string; raw?: string; sep?: string }> };
    // Wire shape stays {id,type,text}: round-trip metadata is internal.
    for (const block of page.blocks) {
      expect(block.raw).toBeUndefined();
      expect(block.sep).toBeUndefined();
    }
    const intro = page.blocks.find((block) => block.text === "Intro paragraph.");
    expect(intro).toBeTruthy();

    const patched = await app.request(`/api/v1/pages/${created.id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({
        expected_version: 1,
        ops: [{ op: "replace", target: intro!.id, text: "Intro paragraph, edited." }],
      }),
    });
    expect(patched.status).toBe(200);

    const readBack = (await asJson(
      await app.request(`/api/v1/pages/${created.id}?include=content_md`, { headers: H_READ }),
    )) as { content_md: string };
    // Only the edited paragraph changes: no blank line inside the fence, no flattened table rows,
    // no lost list numbering or nested indentation.
    expect(readBack.content_md).toBe(
      structuredNote.replace("Intro paragraph.", "Intro paragraph, edited."),
    );

    // insert (before b0) followed by a replace of b0 in the same request: the snippet's
    // fresh id must not be b0, or the second op would edit the inserted line instead.
    const second = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "First line\n\nSecond line" }),
      }),
    )) as { id: string };
    const insertPatch = await app.request(`/api/v1/pages/${second.id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({
        expected_version: 1,
        ops: [
          { op: "insert", target: "b0", position: "before", text: "Inserted line" },
          { op: "replace", target: "b0", text: "First edited" },
        ],
      }),
    });
    expect(insertPatch.status).toBe(200);

    const secondRead = (await asJson(
      await app.request(`/api/v1/pages/${second.id}?include=all`, { headers: H_READ }),
    )) as { content_md: string; blocks: Array<{ id: string }> };
    expect(secondRead.content_md).toBe("Inserted line\n\nFirst edited\n\nSecond line");
    const ids = secondRead.blocks.map((block) => block.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

/** Minimal reader for buildZip output: stored (0) and Deflate (8) entries, UTF-8 names. */
function readZipEntries(bytes: Uint8Array): Array<{ name: string; text: string; method: number }> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Array<{ name: string; text: string; method: number }> = [];
  let i = 0;
  while (i + 30 <= bytes.length && dv.getUint32(i, true) === 0x04034b50) {
    const method = dv.getUint16(i + 8, true);
    const compressed = dv.getUint32(i + 18, true);
    const nameLen = dv.getUint16(i + 26, true);
    const extraLen = dv.getUint16(i + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(i + 30, i + 30 + nameLen));
    const start = i + 30 + nameLen + extraLen;
    const payload = bytes.subarray(start, start + compressed);
    const data = method === 8 ? new Uint8Array(inflateRawSync(payload)) : payload;
    out.push({ name, text: new TextDecoder().decode(data), method });
    i = start + compressed;
  }
  return out;
}

describe("Security & stability regressions (M1-M5, K1-K6, steering #131898/#131918)", () => {
  const H_ADM = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
  const ingest = (app: ReturnType<typeof setupTestApp>["app"], content: string, tags?: string[]) =>
    app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify(tags ? { content, tags } : { content }),
    });

  it("49. M1: a trashed note is 404 on every read view (no ?reason bypass)", async () => {
    const { app } = setupTestApp();
    const { id } = await asJson(await ingest(app, "# Hidden\n\nSecret body"));
    await app.request(`/api/v1/pages/${id}`, { method: "DELETE", headers: H_WRITE });
    for (const suffix of ["", "?reason=delete", "?view=summary", "?view=outline", "?include=all", "?since_version=1"]) {
      const res = await app.request(`/api/v1/pages/${id}${suffix}`, { headers: H_READ });
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("ERR|page_not_found");
    }
  });

  it("50. M2: MCP ingest_note syncs vectors + wikilinks and restores a trashed duplicate", async () => {
    const upserts: string[] = [];
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      vector: {
        async upsert(id) { upserts.push(id); },
        async search() { return []; },
        async delete() {},
      },
      bootstrapTokens: {
        "tok-write": { agentId: "rina-main", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
      },
    });
    const target = await asJson(await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# MCP Target\n\nbody" }),
    }));
    const body = "# MCP Source\n\nSee [[MCP Target]]";
    const call = await asJson(await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ingest_note", arguments: { content: body } } }),
    }));
    const created = JSON.parse(call.result.content[0].text) as { id: string; dedup: number };
    expect(created.dedup).toBe(0);
    expect(upserts).toContain(created.id);

    const graph = (await asJson(await app.request(`/api/v1/graph/${created.id}`, { headers: H_READ }))) as {
      edges: Array<{ rel: string; dst_id: string }>;
    };
    expect(graph.edges.filter((e) => e.rel === "wikilink").map((e) => e.dst_id)).toEqual([target.id]);

    await app.request(`/api/v1/pages/${created.id}`, { method: "DELETE", headers: H_WRITE });
    const again = await asJson(await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ingest_note", arguments: { content: body } } }),
    }));
    const restored = JSON.parse(again.result.content[0].text) as { id: string; restored?: number };
    expect(restored.id).toBe(created.id);
    expect(restored.restored).toBe(1);
    expect((await app.request(`/api/v1/pages/${created.id}`, { headers: H_READ })).status).toBe(200);
  });

  it("51. K4 + M2: MCP errors are JSON-RPC objects (-32700/-32600/-32602/-32003)", async () => {
    const { app } = setupTestApp();
    const rpc = (body: string, headers: Record<string, string> = H_WRITE) =>
      app.request("/api/v1/mcp", { method: "POST", headers, body });

    const parseErr = await rpc("{not json");
    expect(parseErr.status).toBe(200);
    expect(((await parseErr.json()) as any).error.code).toBe(-32700);

    const noMethod = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 1 }));
    expect(noMethod.status).toBe(200);
    expect(((await noMethod.json()) as any).error.code).toBe(-32600);

    const numericMethod = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 1, method: 123 }));
    expect(numericMethod.status).toBe(200);
    expect(((await numericMethod.json()) as any).error.code).toBe(-32600);

    const badId = await rpc(JSON.stringify({ jsonrpc: "2.0", id: { nested: true }, method: "initialize" }));
    expect(badId.status).toBe(200);
    expect(((await badId.json()) as any).error.code).toBe(-32600);

    const noId = await rpc(JSON.stringify({ jsonrpc: "2.0", method: "initialize" }));
    expect(noId.status).toBe(202);

    const empty = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ingest_note", arguments: { content: "  " } } }));
    expect(empty.status).toBe(200);
    const emptyJson = (await empty.json()) as any;
    expect(emptyJson.jsonrpc).toBe("2.0");
    expect(emptyJson.id).toBe(7);
    expect(emptyJson.error.code).toBe(-32602);
    expect(emptyJson.error.data).toBe("ERR|empty_content");

    const ro = await rpc(
      JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "ingest_note", arguments: { content: "# x" } } }),
      { ...H_READ, "Content-Type": "application/json" },
    );
    expect(ro.status).toBe(200);
    expect(((await ro.json()) as any).error.code).toBe(-32003);
  });

  it("52. M4: hard delete purges unreferenced attachments, keeps shared ones, DELETE /files is admin-only", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const blob = new LocalFsBlobAdapter(mkdtempSync(join(tmpdir(), "sn2-blob-purge-")));
    const app = createSupernoteApp({
      storage,
      blob,
      bootstrapTokens: {
        "tok-admin": { agentId: "owner", role: "admin" },
        "tok-write": { agentId: "rina-main", role: "write" },
      },
    });
    const up = async (name: string) => {
      const form = new FormData();
      form.set("file", new File([new Uint8Array([1, 2, 3, 4])], name, { type: "image/png" }));
      return (await asJson(await app.request("/api/v1/files", {
        method: "POST",
        headers: { Authorization: "Bearer tok-write" },
        body: form,
      }))) as { key: string; url: string };
    };
    const create = (content: string) =>
      app.request("/api/v1/ingest", {
        method: "POST",
        headers: { Authorization: "Bearer tok-write", "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });

    const own = await up("own.png");
    const note = (await asJson(await create(`# Own file\n\n![pic](${own.url})`))) as { id: string };
    expect(await blob.get(own.key)).not.toBeNull();
    const purged = await app.request(`/api/v1/pages/${note.id}?hard=true`, { method: "DELETE", headers: H_ADM });
    expect(purged.status).toBe(200);
    expect(((await purged.json()) as any).files_deleted).toBe(1);
    expect(await blob.get(own.key)).toBeNull();

    const shared = await up("shared.png");
    const first = (await asJson(await create(`# First\n\n![pic](${shared.url})`))) as { id: string };
    await create(`# Second\n\n![pic](${shared.url})`);
    await app.request(`/api/v1/pages/${first.id}?hard=true`, { method: "DELETE", headers: H_ADM });
    expect(await blob.get(shared.key)).not.toBeNull();

    const writeDelete = await app.request(`/api/v1/files/${shared.key}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer tok-write" },
    });
    expect(writeDelete.status).toBe(403);
    expect(await writeDelete.text()).toBe("ERR|admin_required");
    // A live note still embeds this file: refuse unless the admin insists.
    const guarded = await app.request(`/api/v1/files/${shared.key}`, { method: "DELETE", headers: H_ADM });
    expect(guarded.status).toBe(409);
    expect(await guarded.text()).toBe("ERR|file_in_use");
    const adminDelete = await app.request(`/api/v1/files/${shared.key}?force=true`, { method: "DELETE", headers: H_ADM });
    expect(adminDelete.status).toBe(200);
    expect(await blob.get(shared.key)).toBeNull();
  });

  it("53. K1: removing a #hashtag drops it on PUT/PATCH but explicit tags survive", async () => {
    const { app, storage } = setupTestApp();
    const created = (await asJson(await ingest(app, "# Tagged\n\nBody #old #keep", ["explicit"]))) as { id: string };
    const before = await storage.first<{ tags_json: string }>("SELECT tags_json FROM memos WHERE id = ?", [created.id]);
    expect(JSON.parse(before!.tags_json)).toEqual(expect.arrayContaining(["old", "keep", "explicit"]));

    const put = await app.request(`/api/v1/pages/${created.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, content_md: "# Tagged\n\nBody #keep" }),
    });
    expect(put.status).toBe(200);
    const afterPut = await storage.first<{ tags_json: string }>("SELECT tags_json FROM memos WHERE id = ?", [created.id]);
    const putTags = JSON.parse(afterPut!.tags_json) as string[];
    expect(putTags).toContain("keep");
    expect(putTags).toContain("explicit");
    expect(putTags).not.toContain("old");

    const page = (await asJson(await app.request(`/api/v1/pages/${created.id}?include=blocks`, { headers: H_READ }))) as {
      blocks: Array<{ id: string; text: string }>;
    };
    const bodyBlock = page.blocks.find((b) => b.text.includes("#keep"));
    const patch = await app.request(`/api/v1/pages/${created.id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 2, ops: [{ op: "replace", target: bodyBlock!.id, text: "Body without tags" }] }),
    });
    expect(patch.status).toBe(200);
    const afterPatch = await storage.first<{ tags_json: string }>("SELECT tags_json FROM memos WHERE id = ?", [created.id]);
    const patchTags = JSON.parse(afterPatch!.tags_json) as string[];
    expect(patchTags).toContain("explicit");
    expect(patchTags).not.toContain("keep");
  });

  it("54. K2: a dedup hit still applies newly supplied explicit tags", async () => {
    const { app } = setupTestApp();
    const body = "# Dedup Tags\n\nsame body";
    const first = (await asJson(await ingest(app, body, ["first"]))) as { id: string; dedup: number };
    expect(first.dedup).toBe(0);

    const second = await ingest(app, body, ["second"]);
    expect(second.status).toBe(200);
    const j = (await second.json()) as { dedup: number; tags_applied?: number };
    expect(j.dedup).toBe(1);
    expect(j.tags_applied).toBe(1);

    const page = (await asJson(await app.request(`/api/v1/query?limit=5`, { headers: H_READ }))) as {
      items: Array<{ id: string; tags_json: string }>;
    };
    const row = page.items.find((i) => i.id === first.id);
    expect(JSON.parse(row!.tags_json)).toEqual(expect.arrayContaining(["first", "second"]));
  });

  it("55. K3: POST /ingest rejects a body above 1 MiB with 413 before storing it", async () => {
    const { app, storage } = setupTestApp();
    const big = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: `# Huge\n\n${"x".repeat(1_048_600)}` }),
    });
    expect(big.status).toBe(413);
    expect(await big.text()).toBe("ERR|ingest_payload_too_large");
    const cnt = await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM memos");
    expect(cnt?.c).toBe(0);
  });

  it("56. K5 + steering #2: /import validates files/edges up front and skips duplicates", async () => {
    const { app, storage } = setupTestApp();
    const nullFile = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ files: [null] }),
    });
    expect(nullFile.status).toBe(400);
    expect(await nullFile.text()).toBe("ERR|invalid_import_file");

    const badEdge = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        files: [{ path: "ok.md", content: "# Would Persist\n\nbody" }],
        edges: [{ src: "a", rel: "knows", dst: "b", cardinality: "bad" }],
      }),
    });
    expect(badEdge.status).toBe(400);
    expect(await badEdge.text()).toBe("ERR|invalid_graph_payload");
    expect((await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM memos"))?.c).toBe(0);

    const dup = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        files: [
          { path: "a.md", content: "# Same Body\n\nidentical" },
          { path: "b.md", content: "# Same Body\n\nidentical" },
        ],
      }),
    });
    expect(dup.status).toBe(200);
    const j = (await dup.json()) as { imported: number; skipped: number };
    expect(j.imported).toBe(1);
    expect(j.skipped).toBe(1);
  });

  it("57. K6: graph hides edges to trashed targets and restores them on restore", async () => {
    const { app } = setupTestApp();
    const target = (await asJson(await ingest(app, "# Gone Target\n\nbody"))) as { id: string };
    const src = (await asJson(await ingest(app, "# Source Note\n\n[[Gone Target]]"))) as { id: string };
    const wikilinks = async () =>
      ((await asJson(await app.request(`/api/v1/graph/${src.id}`, { headers: H_READ }))) as {
        edges: Array<{ rel: string; dst_id: string }>;
      }).edges.filter((e) => e.rel === "wikilink");

    expect((await wikilinks()).map((e) => e.dst_id)).toEqual([target.id]);
    await app.request(`/api/v1/pages/${target.id}`, { method: "DELETE", headers: H_WRITE });
    expect(await wikilinks()).toEqual([]);
    await app.request(`/api/v1/pages/${target.id}/restore`, { method: "POST", headers: H_WRITE });
    expect((await wikilinks()).map((e) => e.dst_id)).toEqual([target.id]);
  });

  it("58. Steering #1: a note that linked a missing title gains the edge when the target appears or is renamed", async () => {
    const { app } = setupTestApp();
    const src = (await asJson(await ingest(app, "# Early Source\n\npoints to [[Later Note]]"))) as { id: string };
    const dstOf = async () =>
      ((await asJson(await app.request(`/api/v1/graph/${src.id}`, { headers: H_READ }))) as {
        edges: Array<{ rel: string; dst_id: string }>;
      }).edges.filter((e) => e.rel === "wikilink").map((e) => e.dst_id);

    expect(await dstOf()).toEqual([]);
    const later = (await asJson(await ingest(app, "# Later Note\n\nnow it exists"))) as { id: string };
    expect(await dstOf()).toEqual([later.id]);

    // Renaming the target makes the old mention unresolved again.
    await app.request(`/api/v1/pages/${later.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, content_md: "# Renamed Note\n\nnow it is renamed" }),
    });
    expect(await dstOf()).toEqual([]);

    const src2 = (await asJson(await ingest(app, "# Second Source\n\n[[Renamed Note]]"))) as { id: string };
    const src2Edges = ((await asJson(await app.request(`/api/v1/graph/${src2.id}`, { headers: H_READ }))) as {
      edges: Array<{ rel: string; dst_id: string }>;
    }).edges.filter((e) => e.rel === "wikilink");
    expect(src2Edges.map((e) => e.dst_id)).toEqual([later.id]);
  });

  it("59. Steering #3/#4: Obsidian export keeps emoji titles and tags round-trip", async () => {
    const { app } = setupTestApp();
    const emojiTitle = `${"A".repeat(39)}🚀 Rocket`;
    const created = (await asJson(await ingest(app, `# ${emojiTitle}\n\nBody with a rocket`, ["survives"]))) as { id: string };

    const zip = await app.request("/api/v1/export/obsidian", { headers: H_READ });
    expect(zip.status).toBe(200);
    const entries = readZipEntries(new Uint8Array(await zip.arrayBuffer()));
    const name = entries.map((e) => e.name).find((n) => n.includes("🚀"));
    expect(name).toBe(`${"A".repeat(39)}🚀.md`);
    expect(entries.every((e) => !e.name.includes("\uFFFD"))).toBe(true);

    const exported = entries.find((e) => e.name === name)!;
    expect(exported.text.startsWith("---\n")).toBe(true);
    expect(exported.text).toContain("survives");

    // Round trip into a fresh workspace: the wikilink title and the tag both survive.
    const fresh = new NodeSqliteAdapter(":memory:", initSql);
    const app2 = createSupernoteApp({
      storage: fresh,
      bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } },
    });
    const imported = await app2.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ files: entries.map((e) => ({ path: e.name, content: e.text })) }),
    });
    expect(imported.status).toBe(200);
    const row = await fresh.first<{ tags_json: string; title: string }>("SELECT tags_json, title FROM memos WHERE title = ?", [emojiTitle]);
    expect(row).not.toBeNull();
    expect(JSON.parse(row!.tags_json)).toContain("survives");
    expect(row!.title).toBe(emojiTitle);
    expect(created.id).toBeTruthy();
  });

  it("60. C1: READ_ONLY_DEMO accepts the web UI's demo-public-readonly read token", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const writer = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } },
    });
    await writer.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Demo Visible\n\npublic body" }),
    });
    const demo = createSupernoteApp({
      storage,
      readOnlyDemo: true,
      bootstrapTokens: { "demo-public-readonly": { agentId: "demo-visitor", role: "read" } },
    });
    const res = await demo.request("/api/v1/query?limit=5", {
      headers: { Authorization: "Bearer demo-public-readonly" },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { items: unknown[] }).items.length).toBe(1);
    // The same token still cannot write.
    const write = await demo.request("/api/v1/ingest", {
      method: "POST",
      headers: { Authorization: "Bearer demo-public-readonly", "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# Nope" }),
    });
    expect(write.status).toBe(403);
    expect(await write.text()).toBe("ERR|demo_read_only");
  });

  it("62. Graph read: an id with no edges and no live memo is 404 page_not_found, custom entity ids keep 200", async () => {
    const { app } = setupTestApp();

    // Remy's report: a stray UUID used to answer 200 with an empty edge list.
    const missing = await app.request("/api/v1/graph/00000000-0000-0000-0000-000000000000", { headers: H_READ });
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("ERR|page_not_found");

    // Page ids created by POST /graph/sync that carry edges stay readable (non-UUID entity ids).
    await app.request("/api/v1/graph/sync", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ edges: [{ src: "car:101", rel: "price", dst: "1900", cardinality: "single" }] }),
    });
    const entity = await app.request("/api/v1/graph/car:101", { headers: H_READ });
    expect(entity.status).toBe(200);
    expect(((await asJson(entity)) as { edges: unknown[] }).edges.length).toBe(1);

    // A live note with no edges is still a real page: 200 with an empty list (test 58 depends on it).
    const lonely = (await asJson(await ingest(app, "# Lonely Note\n\nno links here"))) as { id: string };
    const lonelyRes = await app.request(`/api/v1/graph/${lonely.id}`, { headers: H_READ });
    expect(lonelyRes.status).toBe(200);
    expect(((await asJson(lonelyRes)) as { edges: unknown[] }).edges).toEqual([]);

    // A trashed note with no edges is gone from the graph read too.
    await app.request(`/api/v1/pages/${lonely.id}`, { method: "DELETE", headers: H_WRITE });
    const trashed = await app.request(`/api/v1/graph/${lonely.id}`, { headers: H_READ });
    expect(trashed.status).toBe(404);
    expect(await trashed.text()).toBe("ERR|page_not_found");
  });

  it("63. Unknown /api route or unsupported method answers ERR|not_found, non-API paths keep the plain 404", async () => {
    const { app } = setupTestApp();

    const badMethod = await app.request("/api/v1/query?limit=1", { method: "DELETE", headers: H_READ });
    expect(badMethod.status).toBe(404);
    expect(await badMethod.text()).toBe("ERR|not_found");

    const unknown = await app.request("/api/v1/nope", { headers: H_READ });
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).toBe("ERR|not_found");

    const shortPrefix = await app.request("/api/nope", { headers: H_READ });
    expect(shortPrefix.status).toBe(404);
    expect(await shortPrefix.text()).toBe("ERR|not_found");

    // SPA routes must not change: worker.ts / node.ts still own the non-API fallback.
    const spa = await app.request("/some/spa/route");
    expect(spa.status).toBe(404);
    expect(await spa.text()).not.toContain("ERR|");
  });

  it("64. graph/sync validates every edge up front: 400, no partial batch, no 500", async () => {
    const { app } = setupTestApp();
    // The first edge is valid; the second fails the DB CHECK constraint. Nothing may land.
    const bad = await app.request("/api/v1/graph/sync", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        edges: [
          { src: "batch:1", rel: "ok", dst: "x" },
          { src: "batch:1", rel: "bad", dst: "y", cardinality: "many" },
        ],
      }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toBe("ERR|invalid_graph_payload");
    const leftover = await app.request("/api/v1/graph/batch:1", { headers: H_READ });
    expect(leftover.status).toBe(404);

    for (const edges of [
      [{ src: "", rel: "r", dst: "x" }],
      [{ src: "s", rel: "   ", dst: "x" }],
      [{ src: "s", rel: "r" }],
      [{ src: "s", rel: "r", dst: "x", cardinality: "multi" }, { src: "s", rel: "r2", dst: "y", cardinality: null }],
    ]) {
      const res = await app.request("/api/v1/graph/sync", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ edges }),
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toBe("ERR|invalid_graph_payload");
    }
  });

  it("65. PATCH blocks rejects empty / unknown / erase-all ops; lock and snapshot commit together", async () => {
    const { app, storage } = setupTestApp();
    const { id } = (await asJson(await ingest(app, "# Patch Guard\n\nOnly line"))) as { id: string };
    const blocks = (
      (await asJson(await app.request(`/api/v1/pages/${id}?include=blocks`, { headers: H_READ }))) as {
        blocks: Array<{ id: string }>;
      }
    ).blocks;
    const patch = (payload: unknown) =>
      app.request(`/api/v1/pages/${id}/blocks`, {
        method: "PATCH",
        headers: H_WRITE,
        body: JSON.stringify(payload),
      });

    const emptyOps = await patch({ expected_version: 1, ops: [] });
    expect(emptyOps.status).toBe(400);
    expect(await emptyOps.text()).toBe("ERR|invalid_patch_payload");

    const unknownOp = await patch({ expected_version: 1, ops: [{ op: "append", target: blocks[0].id, text: "x" }] });
    expect(unknownOp.status).toBe(400);
    expect(await unknownOp.text()).toBe("ERR|invalid_patch_payload");

    const eraseAll = await patch({ expected_version: 1, ops: blocks.map((b) => ({ op: "delete", target: b.id })) });
    expect(eraseAll.status).toBe(400);
    expect(await eraseAll.text()).toBe("ERR|empty_content");

    // Rejected requests never bump the version, so the note is still at v1.
    const still = (await asJson(await app.request(`/api/v1/pages/${id}`, { headers: H_READ }))) as { version: number };
    expect(still.version).toBe(1);

    // A stale lock answers 409 with no snapshot written.
    const stale = await patch({ expected_version: 9, ops: [{ op: "replace", target: blocks[blocks.length - 1].id, text: "nope" }] });
    expect(stale.status).toBe(409);
    expect(await stale.text()).toBe("ERR|version_conflict");
    const before = await storage.query<{ c: number }>("SELECT COUNT(*) AS c FROM memo_snapshots WHERE memo_id = ?", [id]);
    expect(before[0].c).toBe(0);

    const ok = await patch({ expected_version: 1, ops: [{ op: "replace", target: blocks[blocks.length - 1].id, text: "Edited line" }] });
    expect(ok.status).toBe(200);
    const snaps = await storage.query<{ version: number; reason: string; content: string }>(
      "SELECT version, reason, content FROM memo_snapshots WHERE memo_id = ?",
      [id],
    );
    expect(snaps.length).toBe(1);
    expect(snaps[0].version).toBe(1);
    expect(snaps[0].reason).toBe("patch");
    expect(snaps[0].content).toContain("Only line");
  });

  it("66. Obsidian export ships _braidlog/manifest.json; `.md` files stay plain and re-import clean", async () => {
    const { app, storage } = setupTestApp();
    const target = (await asJson(await ingest(app, "# Manifest Target\n\nbody"))) as { id: string };
    const src = (await asJson(await ingest(app, "# Manifest Source\n\n[[Manifest Target]]", ["zipped"]))) as { id: string };
    await storage.execute(
      "INSERT INTO comments (id, memo_id, content, author, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["cm-1", src.id, "note to self", "muse", "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z"],
    );

    const zip = await app.request("/api/v1/export/obsidian", { headers: H_READ });
    expect(zip.status).toBe(200);
    const entries = readZipEntries(new Uint8Array(await zip.arrayBuffer()));
    const manifestEntry = entries.find((e) => e.name === "_braidlog/manifest.json");
    expect(manifestEntry).toBeTruthy();
    const manifest = JSON.parse(manifestEntry!.text) as {
      version: number;
      exported_at: string;
      note_count: number;
      notes: Array<{
        id: string;
        title: string;
        file: string;
        version: number;
        created_at: string;
        updated_at: string;
        last_actor: string;
        tags: string[];
        comments: Array<{ content: string }>;
        edges: Array<{ direction: string; src_id: string; dst_id: string; rel: string }>;
      }>;
    };
    expect(manifest.version).toBe(1);
    expect(manifest.exported_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(manifest.note_count).toBe(2);
    const note = manifest.notes.find((n) => n.id === src.id)!;
    expect(note.title).toBe("Manifest Source");
    expect(note.file).toBe("Manifest Source.md");
    expect(note.version).toBe(1);
    expect(note.last_actor).toBe("rina-main");
    expect(note.tags).toContain("zipped");
    expect(note.comments.map((c) => c.content)).toEqual(["note to self"]);
    expect(note.edges.some((e) => e.direction === "out" && e.rel === "wikilink" && e.dst_id === target.id)).toBe(true);
    const targetNote = manifest.notes.find((n) => n.id === target.id)!;
    expect(targetNote.edges.some((e) => e.direction === "in" && e.src_id === src.id)).toBe(true);
    expect(
      entries
        .filter((e) => e.name.endsWith(".md"))
        .map((e) => e.name)
        .sort(),
    ).toEqual(["Manifest Source.md", "Manifest Target.md"]);

    // Re-importing the same ZIP must skip `_braidlog/` and still import both notes.
    const fresh = new NodeSqliteAdapter(":memory:", initSql);
    const app2 = createSupernoteApp({ storage: fresh, bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } } });
    const back = await app2.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ files: entries.map((e) => ({ path: e.name, content: e.text })) }),
    });
    expect(back.status).toBe(200);
    expect((await asJson(back)).imported).toBe(2);
    const notesOnly = await fresh.first<{ c: number }>("SELECT COUNT(*) AS c FROM memos");
    expect(notesOnly?.c).toBe(2);
  });
});

describe("Batch 2 organisation, activity and audit fixes", () => {
  const W = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const R = { Authorization: "Bearer tok-read" };
  const A = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };

  function setup(readOnlyDemo = false) {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      readOnlyDemo,
      blob: new LocalFsBlobAdapter(mkdtempSync(join(tmpdir(), "sn2-batch2-"))),
      bootstrapTokens: {
        "tok-admin": { agentId: "owner-admin", role: "admin" },
        "tok-write": { agentId: "rina-main", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
      },
    });
    return { app, storage };
  }

  const create = async (
    app: ReturnType<typeof setup>["app"],
    content: string,
    extra: Record<string, unknown> = {},
    headers: Record<string, string> = W,
  ) =>
    (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers,
        body: JSON.stringify({ content, ...extra }),
      }),
    )) as { id: string; version: number; dedup: number; folder?: string; pinned?: boolean };

  it("79. Folders: normalised paths on ingest, /folders counts + ancestors, subtree filtering", async () => {
    const { app } = setup();
    const deep = await create(app, "# Deep Note\n\nbody", { folder: "/work/auction/" });
    expect(deep.folder).toBeUndefined(); // ingest answers ids only
    const page = (await asJson(await app.request(`/api/v1/pages/${deep.id}`, { headers: R }))) as {
      folder: string;
      pinned: boolean;
      status: string;
    };
    expect(page.folder).toBe("work/auction");
    expect(page.pinned).toBe(false);
    expect(page.status).toBe("normal");

    const mid = await create(app, "# Mid Note\n\nbody", { folder: "work" });
    const root = await create(app, "# Root Note\n\nbody");

    for (const bad of ["../etc", "work/../secret", "a//../../b", "x".repeat(90) + "/y"]) {
      const res = await app.request("/api/v1/ingest", {
        method: "POST",
        headers: W,
        body: JSON.stringify({ content: `# Bad ${bad}\n\nbody`, folder: bad }),
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toBe("ERR|invalid_folder");
    }
    const wrongType = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: W,
      body: JSON.stringify({ content: "# Bad type\n\nbody", folder: 42 }),
    });
    expect(wrongType.status).toBe(400);

    const folders = (await asJson(await app.request("/api/v1/folders", { headers: R }))) as {
      total: number;
      paths: string[];
      items: Array<{ folder: string; count: number; archived: number }>;
    };
    expect(folders.items.find((f) => f.folder === "work/auction")?.count).toBe(1);
    // `work` is the list its press opens: itself plus `work/auction` (2 notes), not 1.
    expect(folders.items.find((f) => f.folder === "work")?.count).toBe(2);
    expect(folders.items.find((f) => f.folder === "")?.count).toBe(1);
    expect(folders.paths).toEqual(["", "work", "work/auction"]);

    // Prefix match: `work` also lists its descendants; the exact folder lists only itself.
    const work = (await asJson(await app.request("/api/v1/query?folder=work", { headers: R }))) as {
      total: number;
      items: Array<{ id: string }>;
    };
    expect(work.total).toBe(2);
    expect(work.items.map((i) => i.id).sort()).toEqual([deep.id, mid.id].sort());
    const exact = (await asJson(await app.request("/api/v1/query?folder=work/auction", { headers: R }))) as { total: number };
    expect(exact.total).toBe(1);
    const rootOnly = (await asJson(await app.request("/api/v1/query?folder=", { headers: R }))) as { total: number };
    expect(rootOnly.total).toBe(1);
    expect(rootOnly.total).toBe(1);
    const badFolder = await app.request("/api/v1/query?folder=../etc", { headers: R });
    expect(badFolder.status).toBe(400);
    expect(await badFolder.text()).toBe("ERR|invalid_folder");

    // Folder survives a body edit and can be changed by PUT / PATCH.
    const edited = (await asJson(
      await app.request(`/api/v1/pages/${mid.id}`, {
        method: "PUT",
        headers: W,
        body: JSON.stringify({ expected_version: 1, content_md: "# Mid Note\n\nbody v2" }),
      }),
    )) as { folder: string };
    expect(edited.folder).toBe("work");
    const moved = (await asJson(
      await app.request(`/api/v1/pages/${mid.id}`, {
        method: "PATCH",
        headers: W,
        body: JSON.stringify({ folder: "work/auction/2026" }),
      }),
    )) as { folder: string; pinned: boolean; status: string };
    expect(moved.folder).toBe("work/auction/2026");
    expect(root.id).toBeTruthy();
  });

  it("80. Pin & archive: sort, filters, shortcuts, and metadata PATCH", async () => {
    const { app } = setup();
    const a = await create(app, "# Alpha\n\nfirst");
    const b = await create(app, "# Beta\n\nsecond");
    const c = await create(app, "# Gamma\n\nthird");

    const list = (await asJson(await app.request("/api/v1/query?limit=10", { headers: R }))) as {
      items: Array<{ id: string; pinned: number }>;
    };
    expect(list.items.length).toBe(3);

    const pinned = (await asJson(await app.request(`/api/v1/pages/${a.id}/pin`, { method: "POST", headers: W }))) as {
      pinned: boolean;
      status: string;
    };
    expect(pinned.pinned).toBe(true);
    const afterPin = (await asJson(await app.request("/api/v1/query", { headers: R }))) as {
      items: Array<{ id: string; pinned: number }>;
    };
    expect(afterPin.items[0].id).toBe(a.id);
    expect(Number(afterPin.items[0].pinned)).toBe(1);

    const unpinned = (await asJson(await app.request(`/api/v1/pages/${a.id}/unpin`, { method: "POST", headers: W }))) as {
      pinned: boolean;
    };
    expect(unpinned.pinned).toBe(false);
    await app.request(`/api/v1/pages/${a.id}/pin`, { method: "POST", headers: W });

    const archived = (await asJson(await app.request(`/api/v1/pages/${b.id}/archive`, { method: "POST", headers: W }))) as {
      status: string;
    };
    expect(archived.status).toBe("archived");
    const live = (await asJson(await app.request("/api/v1/query", { headers: R }))) as { total: number; items: Array<{ id: string }> };
    expect(live.items.map((i) => i.id)).not.toContain(b.id);
    expect(live.total).toBe(2);
    const archiveOnly = (await asJson(await app.request("/api/v1/query?status=archived", { headers: R }))) as {
      total: number;
      items: Array<{ id: string; status: string }>;
    };
    expect(archiveOnly.total).toBe(1);
    expect(archiveOnly.items[0].id).toBe(b.id);
    expect(archiveOnly.items[0].status).toBe("archived");
    const everything = (await asJson(await app.request("/api/v1/query?status=all", { headers: R }))) as { total: number };
    expect(everything.total).toBe(3);

    // Trash is deliberately not part of `status=all`.
    await app.request(`/api/v1/pages/${c.id}`, { method: "DELETE", headers: W });
    const stillThree = (await asJson(await app.request("/api/v1/query?status=all", { headers: R }))) as { total: number };
    expect(stillThree.total).toBe(2);

    // Archived notes stay readable, and the archived flag is on the page body.
    const archivedPage = (await asJson(await app.request(`/api/v1/pages/${b.id}`, { headers: R }))) as { status: string };
    expect(archivedPage.status).toBe("archived");
    const back = (await asJson(await app.request(`/api/v1/pages/${b.id}/unarchive`, { method: "POST", headers: W }))) as {
      status: string;
    };
    expect(back.status).toBe("normal");

    const invalid = await app.request("/api/v1/query?status=trashed", { headers: R });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).toBe("ERR|invalid_status");

    const missing = await app.request("/api/v1/pages/nope/pin", { method: "POST", headers: W });
    expect(missing.status).toBe(404);

    // Metadata PATCH: explicit pin/status, optimistic guard, and empty body refusal.
    // Pin/unpin/pin above each bump the version (audit #4), so the guard is taken from the note
    // as it stands now — a stale value must still conflict below.
    const beforePatch = (await asJson(await app.request(`/api/v1/pages/${b.id}`, { headers: R }))) as { version: number };
    const patched = (await asJson(
      await app.request(`/api/v1/pages/${b.id}`, {
        method: "PATCH",
        headers: W,
        body: JSON.stringify({ pinned: true, folder: "archive/2026", expected_version: beforePatch.version }),
      }),
    )) as { pinned: boolean; folder: string };
    expect(patched.pinned).toBe(true);
    expect(patched.folder).toBe("archive/2026");
    const stale = await app.request(`/api/v1/pages/${b.id}`, {
      method: "PATCH",
      headers: W,
      body: JSON.stringify({ pinned: false, expected_version: 99 }),
    });
    expect(stale.status).toBe(409);
    const empty = await app.request(`/api/v1/pages/${b.id}`, { method: "PATCH", headers: W, body: JSON.stringify({}) });
    expect(empty.status).toBe(400);
    expect(await empty.text()).toBe("ERR|invalid_patch_payload");

    // A read token cannot organise, and the demo refuses every write with its own code.
    const readDenied = await app.request(`/api/v1/pages/${b.id}/archive`, { method: "POST", headers: R });
    expect(readDenied.status).toBe(403);
    const demo = setup(true);
    const demoId = "demo-protected-note";
    await demo.storage.execute(
      "INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, created_at, updated_at) VALUES (?, ?, ?, ?, '[]', '[]', 1, 'owner', 'normal', ?, ?)",
      [demoId, "# Demo Protected\n\nbody", "Demo Protected", "body", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"],
    );
    const demoArchive = await demo.app.request(`/api/v1/pages/${demoId}/archive`, { method: "POST", headers: W });
    expect(demoArchive.status).toBe(403);
    expect(await demoArchive.text()).toBe("ERR|demo_read_only");
  });

  it("81. Actor filter narrows the list and search to the last editor", async () => {
    const { app } = setup();
    const byWriter = await create(app, "# Writer Note\n\nby rina");
    const byAdmin = await create(app, "# Owner Note\n\nby owner", {}, A);
    const actors = (await asJson(await app.request("/api/v1/query?actor=rina-main", { headers: R }))) as {
      total: number;
      items: Array<{ id: string; last_actor: string }>;
    };
    expect(actors.total).toBe(1);
    expect(actors.items[0].id).toBe(byWriter.id);
    expect(actors.items[0].last_actor).toBe("rina-main");
    const owner = (await asJson(await app.request("/api/v1/query?actor=owner-admin", { headers: R }))) as { total: number };
    expect(owner.total).toBe(1);
    const searched = (await asJson(await app.request("/api/v1/query?q=Owner&actor=owner-admin", { headers: R }))) as {
      total: number;
      items: Array<{ id: string }>;
    };
    expect(searched.items.map((i) => i.id)).toEqual([byAdmin.id]);
    const nobody = (await asJson(await app.request("/api/v1/query?actor=ghost", { headers: R }))) as { total: number };
    expect(nobody.total).toBe(0);
  });

  it("82. Activity timeline merges edits and comments, newest first, and hides trashed notes", async () => {
    const { app } = setup();
    const note = await create(app, "# Timeline Note\n\nv1");
    await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 1, content_md: "# Timeline Note\n\nv2" }),
    });
    await app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: W,
      body: JSON.stringify({ content: "looks good" }),
    });

    const activity = (await asJson(await app.request("/api/v1/activity", { headers: R }))) as {
      items: Array<{ actor: string; action: string; memo_id: string; title: string; version: number | null; created_at: string }>;
      total: number;
    };
    expect(activity.total).toBe(2);
    const actions = activity.items.map((i) => i.action);
    expect(actions).toContain("edit");
    expect(actions).toContain("comment");
    expect(activity.items[0].created_at >= activity.items[1].created_at).toBe(true);
    const editRow = activity.items.find((i) => i.action === "edit")!;
    expect(editRow.actor).toBe("rina-main");
    expect(editRow.memo_id).toBe(note.id);
    expect(editRow.title).toBe("Timeline Note");
    expect(editRow.version).toBe(1);
    const commentRow = activity.items.find((i) => i.action === "comment")!;
    expect(commentRow.actor).toBe("rina-main");

    const limited = (await asJson(await app.request("/api/v1/activity?limit=1", { headers: R }))) as { items: unknown[] };
    expect(limited.items.length).toBe(1);
    const byMemo = (await asJson(await app.request(`/api/v1/activity?memo_id=${note.id}`, { headers: R }))) as { total: number };
    expect(byMemo.total).toBe(2);

    await app.request(`/api/v1/pages/${note.id}`, { method: "DELETE", headers: W });
    const afterTrash = (await asJson(await app.request("/api/v1/activity", { headers: R }))) as { total: number };
    expect(afterTrash.total).toBe(0);
  });

  it("83. Token expiry: stored timestamp, listing, invalid values and 401 ERR|token_expired", async () => {
    const { app, storage } = setup();
    const issued = (await asJson(
      await app.request("/api/v1/tokens", {
        method: "POST",
        headers: A,
        body: JSON.stringify({ agent_id: "temp-agent", role: "read", expires_in_days: 30 }),
      }),
    )) as { id: string; token: string; expires_at: string | null };
    expect(issued.expires_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const days = (Date.parse(issued.expires_at as string) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);

    const never = (await asJson(
      await app.request("/api/v1/tokens", {
        method: "POST",
        headers: A,
        body: JSON.stringify({ agent_id: "forever-agent", role: "read", expires_in_days: 0 }),
      }),
    )) as { expires_at: string | null };
    expect(never.expires_at).toBeNull();

    for (const bad of [-1, 3651, 1.5, "soon"]) {
      const res = await app.request("/api/v1/tokens", {
        method: "POST",
        headers: A,
        body: JSON.stringify({ agent_id: `bad-expiry-${String(bad)}`, role: "read", expires_in_days: bad }),
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toBe("ERR|invalid_expiry");
    }

    const listed = (await asJson(await app.request("/api/v1/tokens", { headers: A }))) as {
      items: Array<{ agent_id: string; expires_at: string | null; expired: boolean }>;
    };
    const tempRow = listed.items.find((t) => t.agent_id === "temp-agent")!;
    expect(tempRow.expires_at).toBe(issued.expires_at);
    expect(tempRow.expired).toBe(false);

    // A live token works, then the same token is refused once its row says it expired.
    expect((await app.request("/api/v1/query", { headers: { Authorization: `Bearer ${issued.token}` } })).status).toBe(200);
    await storage.execute("UPDATE agent_tokens SET expires_at = ? WHERE id = ?", ["2000-01-01T00:00:00.000Z", issued.id]);
    const expired = await app.request("/api/v1/query", { headers: { Authorization: `Bearer ${issued.token}` } });
    expect(expired.status).toBe(401);
    expect(await expired.text()).toBe("ERR|token_expired");
    const expiredList = (await asJson(await app.request("/api/v1/tokens", { headers: A }))) as {
      items: Array<{ agent_id: string; expired: boolean }>;
    };
    expect(expiredList.items.find((t) => t.agent_id === "temp-agent")?.expired).toBe(true);
  });

  it("84. PUT /pages/:id enforces the 1 MiB body cap with 413 ERR|payload_too_large", async () => {
    const { app } = setup();
    const note = await create(app, "# Size Guard\n\nsmall");
    const huge = "x".repeat(1_048_577);
    const tooBig = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 1, content_md: `# Big\n\n${huge}` }),
    });
    expect(tooBig.status).toBe(413);
    expect(await tooBig.text()).toBe("ERR|payload_too_large");

    const page = (await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: R }))) as { version: number };
    expect(page.version).toBe(1); // the oversized write never landed

    const ok = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 1, content_md: "# Size Guard\n\nfine" }),
    });
    expect(ok.status).toBe(200);
  });

  it("85. MCP query_notes rejects an empty q (-32602 invalid_query) and honours limit", async () => {
    const { app } = setup();
    for (let i = 0; i < 6; i++) await create(app, `# MCP note ${i}\n\nfindable body`);
    const call = (args: Record<string, unknown>) =>
      app.request("/api/v1/mcp", {
        method: "POST",
        headers: W,
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "query_notes", arguments: args } }),
      });

    for (const q of [undefined, "", "   "]) {
      const res = await call(q === undefined ? {} : { q });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { error: { code: number; data: string } };
      expect(body.error.code).toBe(-32602);
      expect(body.error.data).toBe("ERR|invalid_query");
    }

    const two = (await (await call({ q: "findable", limit: 2 })).json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect((JSON.parse(two.result.content[0].text) as unknown[]).length).toBe(2);
    const all = (await (await call({ q: "findable" })).json()) as { result: { content: Array<{ text: string }> } };
    expect((JSON.parse(all.result.content[0].text) as unknown[]).length).toBe(6);
    const clamped = (await (await call({ q: "findable", limit: 999 })).json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect((JSON.parse(clamped.result.content[0].text) as unknown[]).length).toBe(6);

    const tools = (await asJson(
      await app.request("/api/v1/mcp", {
        method: "POST",
        headers: W,
        body: JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/list" }),
      }),
    )) as { result: { tools: Array<{ name: string; inputSchema: { required?: string[] } }> } };
    const queryTool = tools.result.tools.find((t) => t.name === "query_notes")!;
    expect(queryTool.inputSchema.required).toContain("q");
  });

  it("86. Attachment filenames keep their extension for Unicode names", async () => {
    const { app } = setup();
    const upload = async (name: string) => {
      const form = new FormData();
      form.set("file", new File([new Uint8Array([1, 2, 3, 4])], name));
      return (await asJson(
        await app.request("/api/v1/files", { method: "POST", headers: { Authorization: "Bearer tok-write" }, body: form }),
      )) as { key: string; content_type: string; url: string };
    };

    const pdf = await upload("보고서.pdf");
    expect(pdf.key.endsWith("-file.pdf")).toBe(true);
    expect(pdf.content_type).toBe("application/pdf");
    const served = await app.request(pdf.url);
    expect(served.headers.get("content-type")).toBe("application/pdf");

    const xlsx = await upload("한글 문서.xlsx");
    expect(xlsx.key.endsWith("-file.xlsx")).toBe(true);
    expect(xlsx.content_type).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");

    const hwp = await upload("회의록 12월.hwp");
    expect(hwp.key.endsWith("-12_.hwp")).toBe(true);
    expect(hwp.content_type).toBe("application/x-hwp");

    const noExt = await upload("메모");
    expect(noExt.key.endsWith("-file")).toBe(true);
    expect(noExt.content_type).toBe("application/octet-stream");
  });

  it("87. Export and import carry folders, pin and archive state", async () => {
    const { app, storage } = setup();
    const folded = await create(app, "# Foldered Note\n\nbody", { folder: "work/auction", pinned: true });
    const archived = await create(app, "# Archived Note\n\nbody", { folder: "work", status: "archived" });

    const zip = await app.request("/api/v1/export/obsidian", { headers: R });
    expect(zip.status).toBe(200);
    const entries = readZipEntries(new Uint8Array(await zip.arrayBuffer()));
    expect(entries.map((e) => e.name)).toContain("work/auction/Foldered Note.md");
    expect(entries.map((e) => e.name)).toContain("work/Archived Note.md");
    const manifest = JSON.parse(entries.find((e) => e.name === "_braidlog/manifest.json")!.text) as {
      notes: Array<{ id: string; file: string; folder: string; pinned: boolean; status: string }>;
    };
    const foldedMeta = manifest.notes.find((n) => n.id === folded.id)!;
    expect(foldedMeta.file).toBe("work/auction/Foldered Note.md");
    expect(foldedMeta.folder).toBe("work/auction");
    expect(foldedMeta.pinned).toBe(true);
    expect(manifest.notes.find((n) => n.id === archived.id)!.status).toBe("archived");

    // A fresh workspace imports the ZIP back, rebuilding folders from the manifest/paths.
    const fresh = new NodeSqliteAdapter(":memory:", initSql);
    const app2 = createSupernoteApp({
      storage: fresh,
      bootstrapTokens: {
        "tok-admin": { agentId: "owner-admin", role: "admin" },
        "tok-write": { agentId: "rina-main", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
      },
    });
    const payload = entries
      .filter((e) => !e.name.startsWith("_braidlog/"))
      .map((e) => {
        const meta = manifest.notes.find((n) => n.file === e.name);
        return meta ? { path: e.name, content: e.text, folder: meta.folder, pinned: meta.pinned, status: meta.status } : { path: e.name, content: e.text };
      });
    const back = (await asJson(
      await app2.request("/api/v1/import", {
        method: "POST",
        headers: A,
        body: JSON.stringify({ files: payload }),
      }),
    )) as { imported: number };
    expect(back.imported).toBe(2);
    const rows = await fresh.query<{ folder: string; pinned: number; status: string }>(
      "SELECT folder, pinned, status FROM memos ORDER BY folder ASC",
    );
    expect(rows.map((r) => r.folder)).toEqual(["work", "work/auction"]);
    expect(rows.find((r) => r.folder === "work/auction")?.pinned).toBe(1);
    expect(rows.find((r) => r.folder === "work")?.status).toBe("archived");

    // A plain writer importing a nested path still gets the folder from the path alone.
    await app.request("/api/v1/import", {
      method: "POST",
      headers: W,
      body: JSON.stringify({ files: [{ path: "inbox/quick.md", content: "# Quick\n\nnested" }] }),
    });
    const quick = await storage.first<{ folder: string }>("SELECT folder FROM memos WHERE title = 'Quick'");
    expect(quick?.folder).toBe("inbox");
  });

  it("88. Content-based diffs: an inserted line stays local (blocks + line diff + since_version)", async () => {
    const before = "# Doc\n\nAlpha\n\nBeta\n\nGamma";
    const after = "Fresh line\n\n# Doc\n\nAlpha\n\nBeta\n\nGamma";
    const blocks = diffBlocks(before, after);
    expect(blocks.changed_blocks.map((b) => b.text)).toEqual(["Fresh line"]);
    expect(blocks.removed_block_ids).toEqual([]);
    expect(blocks.unchanged_count).toBe(4);

    const rows = lineDiff("# Doc\n\nAlpha\n\nBeta", "# Doc\n\nAlpha\n\nBeta\n\nGamma");
    expect(rows.filter((r) => r.type === "add").map((r) => r.text)).toEqual(["", "Gamma"]);
    expect(rows.filter((r) => r.type === "del")).toEqual([]);
    const edit = lineDiff("Alpha\nBeta", "Alpha\nBeta changed");
    expect(edit.map((r) => r.type)).toEqual(["same", "del", "add"]);

    const { app } = setup();
    const note = await create(app, "# Insert Target\n\nAlpha\n\nBeta");
    await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 1, content_md: "Top line\n\n# Insert Target\n\nAlpha\n\nBeta" }),
    });
    const diff = (await asJson(
      await app.request(`/api/v1/pages/${note.id}?since_version=1`, { headers: R }),
    )) as { changed_blocks: Array<{ text: string }>; unchanged_count: number };
    expect(diff.changed_blocks.map((b) => b.text)).toEqual(["Top line"]);
    expect(diff.unchanged_count).toBe(3);
  });

  it("95. Web and server line diffs agree (the viewer never drifts from the API)", async () => {
    const web = await import("../web/src/lib/diff.js");
    const cases: Array<[string, string]> = [
      ["# Doc\n\nAlpha\n\nBeta", "Inserted\n\n# Doc\n\nAlpha\n\nBeta"],
      ["a\nb\nc", "a\nc"],
      ["a\nb", "b\na"],
      ["same\nlines", "same\nlines"],
      ["x", "x\ny\nz"],
    ];
    for (const [before, after] of cases) {
      expect(web.lineDiff(before, after)).toEqual(lineDiff(before, after));
    }
    // The inserted line is the only green row; untouched lines stay neutral.
    const rows = web.lineDiff("# Doc\n\nAlpha", "New\n\n# Doc\n\nAlpha");
    expect(rows.filter((r) => r.type === "add").map((r) => r.text)).toEqual(["New", ""]);
    expect(rows.every((r) => r.type !== "del")).toBe(true);
  });

  it("89. Folder helper and image-compression helpers behave as pure functions", () => {
    expect(normalizeFolder("  /work//auction/ ")).toBe("work/auction");
    expect(normalizeFolder("/")).toBe("");
    expect(normalizeFolder("../x")).toBeNull();
    expect(normalizeFolder("a/./b")).toBe("a/b");
    expect(normalizeFolder("x".repeat(201))).toBeNull();
    expect(normalizeFolder("a/".repeat(120) + "b")).toBeNull();

    expect(fitDimensions(4000, 3000)).toEqual({ width: 1280, height: 960 });
    expect(fitDimensions(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitDimensions(0, 0)).toEqual({ width: 0, height: 0 });
    expect(fitDimensions(3000, 4000)).toEqual({ width: 960, height: 1280 });

    expect(shouldCompressImage({ type: "image/jpeg", size: 2_400_000 })).toBe(true);
    expect(shouldCompressImage({ type: "image/png", size: 2_400_000 })).toBe(true);
    expect(shouldCompressImage({ type: "image/jpeg", size: 40_000 })).toBe(false);
    expect(shouldCompressImage({ type: "image/gif", size: 2_400_000 })).toBe(false);
    expect(shouldCompressImage({ type: "image/svg+xml", size: 2_400_000 })).toBe(false);
    expect(shouldCompressImage({ type: "image/webp", size: 2_400_000 })).toBe(false);
    expect(shouldCompressImage({ type: "image/avif", size: 2_400_000 })).toBe(false);
    expect(shouldCompressImage({ type: "application/pdf", size: 2_400_000 })).toBe(false);
    expect(shouldCompressImage({ type: "image/jpeg", size: 2_400_000 }, true)).toBe(false);

    expect(formatBytes(844)).toBe("844 B");
    expect(formatBytes(143_360)).toBe("140 KB");
    expect(formatBytes(2_516_582)).toBe("2.4 MB");
    expect(compressedName("IMG_0421.JPG")).toBe("IMG_0421.webp");
    expect(compressedName("noext")).toBe("noext.webp");
  });
});

describe("Batch 2 second audit: streaming stats, block edits, demo history, import detail", () => {
  const W = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const R = { Authorization: "Bearer tok-read" };
  const ADM = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };

  function setup(readOnlyDemo = false) {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      readOnlyDemo,
      blob: new LocalFsBlobAdapter(mkdtempSync(join(tmpdir(), "sn2-batch2b-"))),
      bootstrapTokens: {
        "tok-admin": { agentId: "owner-admin", role: "admin" },
        "tok-write": { agentId: "rina-main", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
      },
    });
    return { app, storage };
  }

  it("90. File responses are measured from Content-Length, never by cloning the body", async () => {
    const { app, storage } = setup();
    const form = new FormData();
    form.set("file", new File([new Uint8Array([9, 8, 7, 6, 5])], "shot.png", { type: "image/png" }));
    const up = (await asJson(
      await app.request("/api/v1/files", { method: "POST", headers: { Authorization: "Bearer tok-write" }, body: form }),
    )) as { key: string; url: string };

    const served = await app.request(up.url, { headers: { Authorization: "Bearer tok-read" } });
    expect(served.status).toBe(200);
    expect((await served.arrayBuffer()).byteLength).toBe(5);
    const rows = await storage.query<{ endpoint: string; method: string; res_bytes: number; status: number }>(
      "SELECT endpoint, method, res_bytes, status FROM agent_api_stats WHERE endpoint LIKE ?",
      [`%${up.key}%`],
    );
    expect(rows.length).toBe(1);
    expect(rows[0].method).toBe("GET");
    expect(rows[0].status).toBe(200);
    expect(rows[0].res_bytes).toBe(5);

    const stats = (await asJson(await app.request("/api/v1/agent/stats", { headers: R }))) as {
      agents: Array<{ agent_id: string; calls: number }>;
    };
    expect(stats.agents.length).toBeGreaterThan(0);
  });

  it("91. PATCH replace keeps a code fence and refuses table / list replaces", async () => {
    const { app } = setup();
    const created = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: W,
        body: JSON.stringify({
          content: "# Code Note\n\n```ts\nconst a = 1;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- one\n  - two\n",
        }),
      }),
    )) as { id: string };
    const page = (await asJson(await app.request(`/api/v1/pages/${created.id}?include=blocks`, { headers: R }))) as {
      blocks: Array<{ id: string; type: string; text: string }>;
    };
    const code = page.blocks.find((b) => b.type === "code")!;
    const table = page.blocks.find((b) => b.type === "table")!;
    const list = page.blocks.find((b) => b.type === "list")!;
    expect(code).toBeTruthy();
    expect(table).toBeTruthy();
    expect(list).toBeTruthy();

    const replaced = await app.request(`/api/v1/pages/${created.id}/blocks`, {
      method: "PATCH",
      headers: W,
      body: JSON.stringify({
        expected_version: 1,
        ops: [{ op: "replace", target: code.id, text: "const a = 2;\nconst b = 3;" }],
      }),
    });
    expect(replaced.status).toBe(200);
    const after = (await asJson(await app.request(`/api/v1/pages/${created.id}`, { headers: R }))) as { content_md: string };
    expect(after.content_md).toContain("```ts\nconst a = 2;\nconst b = 3;\n```");
    expect(after.content_md).not.toContain("const a = 1;");
    // Tables and lists survive untouched.
    expect(after.content_md).toContain("| a | b |");
    expect(after.content_md).toContain("- one");

    for (const target of [table.id, list.id]) {
      const res = await app.request(`/api/v1/pages/${created.id}/blocks`, {
        method: "PATCH",
        headers: W,
        body: JSON.stringify({ expected_version: 2, ops: [{ op: "replace", target, text: "flat text" }] }),
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toBe("ERR|unsupported_block_edit");
    }

    // A fenced text sent back with its own fence is unwrapped, not double-fenced.
    const reFenced = await app.request(`/api/v1/pages/${created.id}/blocks`, {
      method: "PATCH",
      headers: W,
      body: JSON.stringify({
        expected_version: 2,
        ops: [{ op: "replace", target: code.id, text: "```ts\nconst c = 4;\n```" }],
      }),
    });
    expect(reFenced.status).toBe(200);
    const final = (await asJson(await app.request(`/api/v1/pages/${created.id}`, { headers: R }))) as { content_md: string };
    expect(final.content_md).toContain("```ts\nconst c = 4;\n```");
    expect(final.content_md.match(/```/g)?.length).toBe(2);
  });

  it("92. Anonymous demo history redacts old snapshot bodies; a token still reads them", async () => {
    // The demo worker is read-only, so the note is written through a writable app over the
    // same storage — exactly the shape of the live demo (seeded, then served read-only).
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const tokens = {
      "tok-admin": { agentId: "owner-admin", role: "admin" as const },
      "tok-write": { agentId: "rina-main", role: "write" as const },
      "tok-read": { agentId: "muse", role: "read" as const },
    };
    const writer = createSupernoteApp({ storage, bootstrapTokens: tokens });
    const app = createSupernoteApp({ storage, readOnlyDemo: true, bootstrapTokens: tokens });
    const seeded = (await asJson(
      await writer.request("/api/v1/ingest", {
        method: "POST",
        headers: W,
        body: JSON.stringify({ content: "# Public Note\n\nSECRET-DRAFT-ONE" }),
      }),
    )) as { id: string };
    const id = seeded.id;
    await writer.request(`/api/v1/pages/${id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 1, content_md: "# Public Note\n\nclean public body" }),
    });

    const anon = await app.request(`/api/v1/pages/${id}/history`);
    expect(anon.status).toBe(200);
    const anonBody = (await anon.text()) as string;
    expect(anonBody).not.toContain("SECRET-DRAFT-ONE");
    const anonJson = JSON.parse(anonBody) as {
      redacted: boolean;
      items: Array<{ version: number; reason: string; actor: string; created_at: string; content?: string; redacted?: boolean }>;
    };
    expect(anonJson.redacted).toBe(true);
    expect(anonJson.items[0].version).toBe(1);
    expect(anonJson.items[0].reason).toBe("edit");
    expect(anonJson.items[0].actor).toBe("rina-main");
    expect(anonJson.items[0].content).toBeUndefined();
    expect(anonJson.items[0].redacted).toBe(true);

    const authed = (await asJson(
      await app.request(`/api/v1/pages/${id}/history`, { headers: { Authorization: "Bearer tok-read" } }),
    )) as { redacted?: boolean; items: Array<{ content?: string }> };
    expect(authed.redacted).toBeUndefined();
    expect(authed.items[0].content).toContain("SECRET-DRAFT-ONE");

    // The demo's published read token is anonymous in effect and gets the same redaction.
    const demoApp = createSupernoteApp({
      storage,
      readOnlyDemo: true,
      bootstrapTokens: { "demo-public-readonly": { agentId: "demo-visitor", role: "read" as const } },
    });
    const viaDemoToken = (await asJson(
      await demoApp.request(`/api/v1/pages/${id}/history`, { headers: { Authorization: "Bearer demo-public-readonly" } }),
    )) as { redacted?: boolean; items: Array<{ content?: string }> };
    expect(viaDemoToken.redacted).toBe(true);
    expect(viaDemoToken.items[0].content).toBeUndefined();
  });

  it("94. Batch 2 UI copy is translated in all 5 locales", () => {
    const en = createTranslator("en");
    const keys = [
      "nav.pinned",
      "nav.archived",
      "nav.activity",
      "sidebar.folders",
      "sidebar.actors",
      "actor.all",
      "folder.root",
      "folder.empty",
      "folder.expand",
      "folder.collapse",
      "note.pin",
      "note.unpin",
      "note.pinned",
      "note.archive",
      "note.unarchive",
      "note.archived",
      "note.folder",
      "note.folderPlaceholder",
      "editor.mode",
      "editor.write",
      "editor.preview",
      "editor.previewEmpty",
      "editor.pasteHint",
      "img.keepOriginal",
      "img.keepOriginalHint",
      "img.compressed",
      "checklist.toggle",
      "history.diff",
      "history.redacted",
      "activity.title",
      "activity.empty",
      "activity.refresh",
      "activity.comment",
      "activity.edit",
      "invite.expiryLabel",
      "invite.expiryNever",
      "invite.expiry30",
      "invite.expiry90",
      "invite.expiry365",
      "invite.expiryHint",
      "invite.expiresAt",
      "invite.expired",
      "lightbox.title",
      "lightbox.close",
    ] as const;
    for (const key of keys) {
      expect(en(key).length).toBeGreaterThan(0);
      for (const locale of ["ko", "ja", "zh", "es"] as const) {
        const message = createTranslator(locale)(key);
        expect(message.length).toBeGreaterThan(0);
        expect(message).not.toBe(en(key));
      }
    }
  });

  it("93. /import explains every skip in skipped_detail", async () => {
    const { app } = setup();
    await app.request("/api/v1/ingest", {
      method: "POST",
      headers: W,
      body: JSON.stringify({ content: "# Existing\n\nsame body" }),
    });
    const res = (await asJson(
      await app.request("/api/v1/import", {
        method: "POST",
        headers: W,
        body: JSON.stringify({
          files: [
            { path: "_braidlog/manifest.json", content: '{"format":"braidlog"}' },
            { path: "empty.md", content: "---\n\n---\n" },
            { path: "existing.md", content: "# Existing\n\nsame body" },
            { path: "fresh.md", content: "# Fresh\n\nimported body" },
          ],
        }),
      }),
    )) as {
      imported: number;
      skipped: number;
      skipped_detail: Array<{ path: string; reason: string }>;
    };
    expect(res.imported).toBe(1);
    expect(res.skipped).toBe(3);
    expect(res.skipped_detail).toEqual(
      expect.arrayContaining([
        { path: "_braidlog/manifest.json", reason: "export_metadata" },
        { path: "empty.md", reason: "empty_content" },
        { path: "existing.md", reason: "duplicate" },
      ]),
    );
    expect(res.skipped_detail.some((d) => d.path === "fresh.md")).toBe(false);
  });
});

describe("Markdown link safety (M5)", () => {
  it("61. only http(s)/mailto/relative targets stay clickable; script and data URLs do not", async () => {
    const { isSafeUrl } = await import("../web/src/lib/safe-url.js");
    for (const ok of [
      "https://example.com/a?b=1#c",
      "http://example.com",
      "/api/v1/files/abc-123.png",
      "#section",
      "./doc.md",
      "../up.md",
      "notes/doc.md",
      "?q=1",
    ]) {
      expect(isSafeUrl(ok, { mailto: true })).toBe(true);
    }
    for (const bad of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "java\tscript:alert(1)",
      " javascript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "file:///etc/passwd",
      "blob:https://x/y",
    ]) {
      expect(isSafeUrl(bad, { mailto: true })).toBe(false);
      expect(isSafeUrl(bad)).toBe(false);
    }
    // mailto is link-only: never a valid image target.
    expect(isSafeUrl("mailto:a@b.c", { mailto: true })).toBe(true);
    expect(isSafeUrl("mailto:a@b.c")).toBe(false);
    expect(isSafeUrl("")).toBe(false);
  });
});

describe("Collaboration & admin features (14 checks)", () => {
  const A_ADMIN = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
  const H_WRITE_ONLY = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const H_READ_ONLY = { Authorization: "Bearer tok-read" };

  function setupAdminApp(readOnlyDemo = false) {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      readOnlyDemo,
      bootstrapTokens: {
        "tok-admin": { agentId: "owner-admin", role: "admin" },
        "tok-write": { agentId: "rina-main", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
      },
    });
    return { app, storage };
  }

  const seed = async (app: ReturnType<typeof setupAdminApp>["app"], content: string) =>
    (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE_ONLY,
        body: JSON.stringify({ content }),
      }),
    )) as { id: string };

  it("67. Token API is admin-only: 401 anonymous, 403 read/write, 403 demo_read_only", async () => {
    const { app } = setupAdminApp();
    const anon = await app.request("/api/v1/tokens");
    expect(anon.status).toBe(401);
    expect(await anon.text()).toBe("ERR|unauthorized");

    for (const headers of [H_READ_ONLY, H_WRITE_ONLY, { Authorization: "Bearer tok-admin" }]) {
      const res = await app.request("/api/v1/tokens", { headers });
      // `tok-admin` without a body is a valid GET and must pass the gate.
      if (headers.Authorization === "Bearer tok-admin") expect(res.status).toBe(200);
      else {
        expect(res.status).toBe(403);
        expect(await res.text()).toBe("ERR|admin_required");
      }
    }

    const demo = setupAdminApp(true).app;
    const demoAnon = await demo.request("/api/v1/tokens");
    expect(demoAnon.status).toBe(403);
    expect(await demoAnon.text()).toBe("ERR|demo_read_only");
    const demoAdmin = await demo.request("/api/v1/tokens", { headers: A_ADMIN });
    expect(demoAdmin.status).toBe(403);
    expect(await demoAdmin.text()).toBe("ERR|demo_read_only");
  });

  it("68. Issue a token once, list it without hashes, change its role, revoke it", async () => {
    const { app } = setupAdminApp();
    const created = await app.request("/api/v1/tokens", {
      method: "POST",
      headers: A_ADMIN,
      body: JSON.stringify({ agent_id: "keyring-3", role: "write" }),
    });
    expect(created.status).toBe(201);
    const issued = (await created.json()) as { id: string; token: string; role: string; agent_id: string };
    expect(issued.agent_id).toBe("keyring-3");
    expect(issued.role).toBe("write");
    expect(issued.token).toMatch(/^bl_[0-9a-f]{32}$/);

    // The fresh token authenticates as its own agent, not as the admin who issued it.
    const me = (await asJson(await app.request("/api/v1/auth/me", { headers: { Authorization: `Bearer ${issued.token}` } }))) as any;
    expect(me.agent_id).toBe("keyring-3");
    expect(me.role).toBe("write");
    expect((await app.request("/api/v1/query", { headers: { Authorization: `Bearer ${issued.token}` } })).status).toBe(200);

    // Validation + uniqueness.
    const dup = await app.request("/api/v1/tokens", { method: "POST", headers: A_ADMIN, body: JSON.stringify({ agent_id: "keyring-3", role: "read" }) });
    expect(dup.status).toBe(409);
    expect(await dup.text()).toBe("ERR|agent_exists");
    for (const bad of [{ agent_id: "bad/id", role: "read" }, { agent_id: "", role: "read" }, { agent_id: "ok-name", role: "root" }, { agent_id: "x".repeat(65), role: "read" }]) {
      const res = await app.request("/api/v1/tokens", { method: "POST", headers: A_ADMIN, body: JSON.stringify(bad) });
      expect(res.status).toBe(400);
    }

    // List never leaks hashes or plaintext.
    const listed = await app.request("/api/v1/tokens", { headers: A_ADMIN });
    const listBody = await listed.text();
    expect(listBody).toContain("keyring-3");
    expect(listBody).not.toContain(issued.token);
    expect(listBody).not.toContain("token_hash");
    const listJson = JSON.parse(listBody) as { items: Array<{ id: string; agent_id: string; role: string; created_at: string }> };
    const row = listJson.items.find((it) => it.agent_id === "keyring-3")!;
    expect(Object.keys(row).sort()).toEqual(["agent_id", "created_at", "expired", "expires_at", "id", "role"]);

    // Role changes take effect on the next request.
    const promoted = await app.request(`/api/v1/tokens/${issued.id}`, { method: "PATCH", headers: A_ADMIN, body: JSON.stringify({ role: "admin" }) });
    expect(promoted.status).toBe(200);
    expect(((await promoted.json()) as any).role).toBe("admin");
    const badRole = await app.request(`/api/v1/tokens/${issued.id}`, { method: "PATCH", headers: A_ADMIN, body: JSON.stringify({ role: "owner" }) });
    expect(badRole.status).toBe(400);
    expect(await badRole.text()).toBe("ERR|invalid_role");
    const missing = await app.request("/api/v1/tokens/does-not-exist", { method: "PATCH", headers: A_ADMIN, body: JSON.stringify({ role: "read" }) });
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("ERR|token_not_found");

    // `keyring-3` is the only admin row now, so revoking it is refused until a second
    // admin exists (bootstrap tokens are not rows in `agent_tokens`).
    const lastAdmin = await app.request(`/api/v1/tokens/${issued.id}`, { method: "DELETE", headers: A_ADMIN });
    expect(lastAdmin.status).toBe(409);
    expect(await lastAdmin.text()).toBe("ERR|last_admin_protected");
    await app.request("/api/v1/tokens", { method: "POST", headers: A_ADMIN, body: JSON.stringify({ agent_id: "admin-two", role: "admin" }) });

    // Revoke: the token stops working immediately.
    const revoked = await app.request(`/api/v1/tokens/${issued.id}`, { method: "DELETE", headers: A_ADMIN });
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as any).revoked).toBe(1);
    expect((await app.request("/api/v1/query", { headers: { Authorization: `Bearer ${issued.token}` } })).status).toBe(401);
    expect((await app.request(`/api/v1/tokens/${issued.id}`, { method: "DELETE", headers: A_ADMIN })).status).toBe(404);
  });

  it("69. Last admin token cannot be demoted or revoked (409 last_admin_protected)", async () => {
    const { app } = setupAdminApp();
    const issue = async (agent_id: string) =>
      (await asJson(await app.request("/api/v1/tokens", { method: "POST", headers: A_ADMIN, body: JSON.stringify({ agent_id, role: "admin" }) }))) as { id: string };
    const a = await issue("admin-a");
    const b = await issue("admin-b");

    expect((await app.request(`/api/v1/tokens/${a.id}`, { method: "DELETE", headers: A_ADMIN })).status).toBe(200);
    const lastDemote = await app.request(`/api/v1/tokens/${b.id}`, { method: "PATCH", headers: A_ADMIN, body: JSON.stringify({ role: "write" }) });
    expect(lastDemote.status).toBe(409);
    expect(await lastDemote.text()).toBe("ERR|last_admin_protected");
    const lastRevoke = await app.request(`/api/v1/tokens/${b.id}`, { method: "DELETE", headers: A_ADMIN });
    expect(lastRevoke.status).toBe(409);
    expect(await lastRevoke.text()).toBe("ERR|last_admin_protected");

    // With a second admin in place the same demotion is allowed again.
    await issue("admin-c");
    expect((await app.request(`/api/v1/tokens/${b.id}`, { method: "PATCH", headers: A_ADMIN, body: JSON.stringify({ role: "write" }) })).status).toBe(200);
  });

  it("70. GET /trash lists only trashed notes, read+ only, never public in the demo", async () => {
    const { app, storage } = setupAdminApp();
    const keep = await seed(app, "# Kept\n\nLive note.");
    const gone = await seed(app, "# Gone\n\nTrashed note.");
    expect((await app.request(`/api/v1/pages/${gone.id}`, { method: "DELETE", headers: H_WRITE_ONLY })).status).toBe(200);

    const list = (await asJson(await app.request("/api/v1/trash", { headers: H_READ_ONLY }))) as any;
    expect(list.ok).toBe(true);
    expect(list.total).toBe(1);
    expect(list.items[0].id).toBe(gone.id);
    expect(list.items[0].title).toBe("Gone");
    expect(Object.keys(list.items[0])).toEqual(expect.arrayContaining(["summary_l0", "updated_at", "last_actor"]));
    expect(list.items.some((it: any) => it.id === keep.id)).toBe(false);

    expect((await app.request("/api/v1/trash")).status).toBe(401);

    // Demo: R2 — an anonymous caller gets 403 ERR|forbidden, and the published demo read token
    // (anonymous in effect) gets the same. A real owner read+ token still reads it.
    const demo = setupTestApp({ storage, readOnlyDemo: true }).app;
    const anonTrash = await demo.request("/api/v1/trash");
    expect(anonTrash.status).toBe(403);
    expect(await anonTrash.text()).toBe("ERR|forbidden");
    const demoToken = await demo.request("/api/v1/trash", { headers: { Authorization: "Bearer demo-public-readonly" } });
    expect(demoToken.status).toBe(403);
    expect(await demoToken.text()).toBe("ERR|forbidden");
    expect((await demo.request("/api/v1/trash", { headers: H_READ_ONLY })).status).toBe(200);
  });

  it("71. Version history returns snapshots newest first with content; 404 on unknown/trashed", async () => {
    const { app, storage } = setupAdminApp();
    const note = await seed(app, "# History Note\n\nv1 body");
    for (const body of ["v2 body", "v3 body"]) {
      const res = await app.request(`/api/v1/pages/${note.id}`, { method: "PUT", headers: H_WRITE_ONLY, body: JSON.stringify({ expected_version: 1, content_md: `# History Note\n\n${body}` }) });
      // expected_version must be the live one, so read it back each round.
      if (res.status === 409) {
        const fresh = (await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: H_READ_ONLY }))) as any;
        await app.request(`/api/v1/pages/${note.id}`, { method: "PUT", headers: H_WRITE_ONLY, body: JSON.stringify({ expected_version: fresh.version, content_md: `# History Note\n\n${body}` }) });
      }
    }
    const history = (await asJson(await app.request(`/api/v1/pages/${note.id}/history`, { headers: H_READ_ONLY }))) as any;
    expect(history.ok).toBe(true);
    expect(history.current.version).toBe(3);
    expect(history.items.map((it: any) => it.version)).toEqual([2, 1]);
    expect(history.items[0].content).toContain("v2 body");
    expect(history.items[1].content).toContain("v1 body");
    expect(history.total).toBe(2);

    const limited = (await asJson(await app.request(`/api/v1/pages/${note.id}/history?limit=1`, { headers: H_READ_ONLY }))) as any;
    expect(limited.items.length).toBe(1);
    expect(limited.total).toBe(2);

    expect((await app.request("/api/v1/pages/nope/history", { headers: H_READ_ONLY })).status).toBe(404);
    await app.request(`/api/v1/pages/${note.id}`, { method: "DELETE", headers: H_WRITE_ONLY });
    const trashed = await app.request(`/api/v1/pages/${note.id}/history`, { headers: H_READ_ONLY });
    expect(trashed.status).toBe(404);
    expect(await trashed.text()).toBe("ERR|page_not_found");

    // History is a public read in the read-only demo, like page reads.
    const demo = setupTestApp({ storage, readOnlyDemo: true }).app;
    const live = await seed(app, "# Demo History\n\nbody");
    expect((await demo.request(`/api/v1/pages/${live.id}/history`)).status).toBe(200);
  });

  it("72. Restoring a history snapshot is a normal PUT with expected_version", async () => {
    const { app } = setupAdminApp();
    const note = await seed(app, "# Rollback\n\nfirst draft");
    await app.request(`/api/v1/pages/${note.id}`, { method: "PUT", headers: H_WRITE_ONLY, body: JSON.stringify({ expected_version: 1, content_md: "# Rollback\n\nsecond draft" }) });
    const history = (await asJson(await app.request(`/api/v1/pages/${note.id}/history`, { headers: H_READ_ONLY }))) as any;
    const snapshot = history.items[0];
    const restore = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: H_WRITE_ONLY,
      body: JSON.stringify({ expected_version: history.current.version, content_md: snapshot.content }),
    });
    expect(restore.status).toBe(200);
    const page = (await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: H_READ_ONLY }))) as any;
    expect(page.content_md).toBe(snapshot.content);
    expect(page.version).toBe(3);
  });

  it("73. Comments: read+ list, write+ post with token identity, demo_read_only on POST", async () => {
    const { app, storage } = setupAdminApp();
    const note = await seed(app, "# Talk\n\nComment target.");

    expect((await app.request(`/api/v1/pages/${note.id}/comments`)).status).toBe(401);
    const empty = (await asJson(await app.request(`/api/v1/pages/${note.id}/comments`, { headers: H_READ_ONLY }))) as any;
    expect(empty.total).toBe(0);

    const readPost = await app.request(`/api/v1/pages/${note.id}/comments`, { method: "POST", headers: H_READ_ONLY, body: JSON.stringify({ content: "hi" }) });
    expect(readPost.status).toBe(403);
    expect(await readPost.text()).toBe("ERR|forbidden_read_only_token");

    const bad = await app.request(`/api/v1/pages/${note.id}/comments`, { method: "POST", headers: H_WRITE_ONLY, body: JSON.stringify({ content: "   " }) });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toBe("ERR|empty_content");
    const huge = await app.request(`/api/v1/pages/${note.id}/comments`, { method: "POST", headers: H_WRITE_ONLY, body: JSON.stringify({ content: "x".repeat(393_217) }) });
    expect(huge.status).toBe(400);
    expect(await huge.text()).toBe("ERR|comment_too_large");

    const posted = await app.request(`/api/v1/pages/${note.id}/comments`, { method: "POST", headers: H_WRITE_ONLY, body: JSON.stringify({ content: " 첫 댓글 " }) });
    expect(posted.status).toBe(201);
    const created = (await posted.json()) as any;
    expect(created.comment.author).toBe("rina-main");
    expect(created.comment.content).toBe("첫 댓글");

    const list = (await asJson(await app.request(`/api/v1/pages/${note.id}/comments`, { headers: H_READ_ONLY }))) as any;
    expect(list.total).toBe(1);
    expect(list.items[0].author).toBe("rina-main");

    expect((await app.request("/api/v1/pages/nope/comments", { headers: H_READ_ONLY })).status).toBe(404);
    await app.request(`/api/v1/pages/${note.id}`, { method: "DELETE", headers: H_WRITE_ONLY });
    expect((await app.request(`/api/v1/pages/${note.id}/comments`, { headers: H_READ_ONLY })).status).toBe(404);
    expect((await app.request(`/api/v1/pages/${note.id}/comments`, { method: "POST", headers: H_WRITE_ONLY, body: JSON.stringify({ content: "late" }) })).status).toBe(404);

    // Demo: comments are readable without a token, but never writable.
    const demo = setupTestApp({ storage, readOnlyDemo: true }).app;
    const demoNote = await seed(app, "# Demo Talk\n\nbody");
    expect((await demo.request(`/api/v1/pages/${demoNote.id}/comments`)).status).toBe(200);
    const demoPost = await demo.request(`/api/v1/pages/${demoNote.id}/comments`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: "nope" }) });
    expect(demoPost.status).toBe(403);
    expect(await demoPost.text()).toBe("ERR|demo_read_only");
  });

  it("74. Purge from trash is admin-only and removes the note for good", async () => {
    const { app } = setupAdminApp();
    const note = await seed(app, "# Purge Me\n\nbody");
    await app.request(`/api/v1/pages/${note.id}`, { method: "DELETE", headers: H_WRITE_ONLY });
    const writePurge = await app.request(`/api/v1/pages/${note.id}?hard=true`, { method: "DELETE", headers: H_WRITE_ONLY });
    expect(writePurge.status).toBe(403);
    expect(await writePurge.text()).toBe("ERR|hard_delete_forbidden");
    const adminPurge = await app.request(`/api/v1/pages/${note.id}?hard=true`, { method: "DELETE", headers: A_ADMIN });
    expect(adminPurge.status).toBe(200);
    const trash = (await asJson(await app.request("/api/v1/trash", { headers: H_READ_ONLY }))) as any;
    expect(trash.items.some((it: any) => it.id === note.id)).toBe(false);
  });

  it("75. /auth/me answers the token's role; demo says read + read_only_demo", async () => {
    const { app, storage } = setupAdminApp();
    const admin = (await asJson(await app.request("/api/v1/auth/me", { headers: A_ADMIN }))) as any;
    expect(admin).toMatchObject({ ok: true, agent_id: "owner-admin", role: "admin", read_only_demo: false });
    const reader = (await asJson(await app.request("/api/v1/auth/me", { headers: H_READ_ONLY }))) as any;
    expect(reader.role).toBe("read");
    expect((await app.request("/api/v1/auth/me")).status).toBe(401);

    const demo = setupTestApp({ storage, readOnlyDemo: true }).app;
    const demoMe = (await asJson(await demo.request("/api/v1/auth/me", { headers: H_READ_ONLY }))) as any;
    expect(demoMe).toMatchObject({ agent_id: "muse", role: "read", read_only_demo: true });
    expect((await demo.request("/api/v1/auth/me")).status).toBe(401);
  });

  it("76. OpenAPI documents tokens, trash, history and comments", async () => {
    const { app } = setupAdminApp();
    const doc = (await asJson(await app.request("/api/v1/openapi.json"))) as any;
    for (const path of ["/api/v1/tokens", "/api/v1/tokens/{id}", "/api/v1/trash", "/api/v1/pages/{id}/history", "/api/v1/pages/{id}/comments", "/api/v1/auth/me"]) {
      expect(doc.paths[path]).toBeTruthy();
    }
    expect(doc.paths["/api/v1/pages/{id}/comments"].post).toBeTruthy();
  });

  it("77. New UI copy exists in all 5 locales (no English fallback)", () => {
    const en = createTranslator("en");
    const keys = [
      "invite.menu",
      "invite.title",
      "invite.human",
      "invite.agent",
      "invite.nameLabel",
      "invite.roleLabel",
      "invite.create",
      "invite.createFailed",
      "invite.demoDisabled",
      "invite.copyDemoLink",
      "invite.humanLinkCopied",
      "invite.agentPromptCopied",
      "invite.share",
      "invite.manage",
      "invite.revoke",
      "invite.revokeConfirm",
      "invite.agentExists",
      "invite.lastAdmin",
      "invite.inviteApplied",
      "invite.inviteDemoIgnored",
      "trash.menu",
      "trash.title",
      "trash.empty",
      "trash.restore",
      "trash.purge",
      "trash.purgeConfirm",
      "trash.restored",
      "history.title",
      "history.current",
      "history.empty",
      "history.restore",
      "history.restoreConfirm",
      "history.restored",
      "history.preview",
      "comments.title",
      "comments.empty",
      "comments.placeholder",
      "comments.send",
      "comments.demoDisabled",
      "error.actionFailed",
      "invite.copyAgain",
      "invite.copyManual",
      "invite.secureNote",
      "trash.adminOnly",
      "support.bug",
      "support.email",
      "editor.toolbar",
      "editor.heading",
      "editor.file",
      "editor.bold",
      "editor.bullet",
      "editor.numbered",
      "editor.checklist",
      "editor.timestamp",
      "editor.expand",
      "editor.collapse",
      "role.read",
      "role.write",
      "role.admin",
    ] as const;
    for (const key of keys) {
      expect(en(key).length).toBeGreaterThan(0);
      for (const locale of ["ko", "ja", "zh", "es"] as const) {
        const message = createTranslator(locale)(key);
        expect(message.length).toBeGreaterThan(0);
        expect(message).not.toBe(en(key));
      }
    }
  });
});

describe("Editor toolbar helpers (1 check)", () => {
  it("78. Heading toggle, bullet/numbered/checklist prefixes, bold wrap, insert and timestamp", () => {
    const heading = toggleHeading("body line", 3, 3);
    expect(heading.text).toBe("# body line");
    expect(toggleHeading(heading.text, heading.selStart, heading.selStart).text).toBe("body line");
    expect(toggleHeading("## keep level", 0, 0).text).toBe("keep level");

    expect(prefixLines("one\ntwo", 0, 7, () => "- ").text).toBe("- one\n- two");
    expect(prefixLines("one\ntwo", 0, 7, (i) => `${i + 1}. `).text).toBe("1. one\n2. two");
    // An existing marker is replaced, not stacked.
    expect(prefixLines("- one\ntwo", 0, 9, () => "- [ ] ").text).toBe("- [ ] one\n- [ ] two");

    expect(wrapSelection("say hi", 4, 6, "**", "**", "bold").text).toBe("say **hi**");
    const empty = wrapSelection("", 0, 0, "**", "**", "굵게");
    expect(empty.text).toBe("**굵게**");
    expect(empty.selStart).toBe(2);

    expect(insertText("abc", 1, 1, "[X]").text).toBe("a[X]bc");
    expect(localStamp(new Date(2026, 11, 7, 9, 5))).toBe("2026-12-07 09:05");
  });
});

describe("Final integration patch (D1 cursor, deflate ZIP, manifest restore, atomic import)", () => {
  const H_ADM = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };

  it("96. D1 space-separated updated_at keeps keyset paging moving (no page-1 loop)", async () => {
    const { app, storage } = setupTestApp();
    for (const title of ["Cursor One", "Cursor Two", "Cursor Three"]) {
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: `# ${title}\n\nbody ${title}` }),
      });
    }
    // Cloudflare D1 returns `YYYY-MM-DD HH:MM:SS`; reproduce that shape in the local store.
    await storage.execute("UPDATE memos SET updated_at = substr(replace(updated_at, 'T', ' '), 1, 19)");

    type ListPage = { items: Array<{ id: string }>; next_cursor: string | null; has_more: boolean; total: number };
    const first = (await asJson(await app.request("/api/v1/query?limit=2", { headers: H_READ }))) as ListPage;
    expect(first.items.length).toBe(2);
    expect(first.has_more).toBe(true);
    expect(first.next_cursor).toMatch(/^0\|\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\|/);

    const second = (await asJson(
      await app.request(`/api/v1/query?limit=2&cursor=${encodeURIComponent(String(first.next_cursor))}`, { headers: H_READ }),
    )) as ListPage;
    expect(second.items.length).toBe(1);
    expect(second.next_cursor).toBeNull();
    const firstIds = first.items.map((i) => i.id);
    expect(firstIds).not.toContain(second.items[0].id);
    expect(new Set([...firstIds, second.items[0].id]).size).toBe(3);
  });

  it("97. Obsidian export is a Deflate ZIP (method 8) with sanitised entry names and limits", async () => {
    const { app } = setupTestApp();
    await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: `# Zip Note\n\n${"compressible text ".repeat(60)}` }),
    });
    const res = await app.request("/api/v1/export/obsidian", { headers: H_READ });
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(dv.getUint32(0, true)).toBe(0x04034b50);
    expect(dv.getUint16(8, true)).toBe(8);
    expect(dv.getUint32(18, true)).toBeLessThan(dv.getUint32(22, true));
    expect(res.headers.get("x-zip-method")).toBe("8");

    const entries = readZipEntries(bytes);
    expect(entries.length).toBeGreaterThan(1);
    expect(entries.every((e) => e.method === 8)).toBe(true);
    const note = entries.find((e) => e.name === "Zip Note.md")!;
    expect(note.text).toContain("compressible text");

    // Control characters never reach an entry name; `..` cannot walk out of the archive.
    expect(sanitizeZipEntryName("bad\u0000name\n.md")).toBe("badname.md");
    expect(sanitizeZipEntryName("../../etc/passwd")).toBe("etc/passwd");
    expect(sanitizeZipEntryName("\u007f")).toBe("note.md");
    await expect(
      buildZip(new Array(5001).fill({ name: "x.md", data: new Uint8Array(1) })),
    ).rejects.toMatchObject({ code: "zip_too_many_entries" });
  });

  it("98. /import restores the _braidlog manifest (folder, pin, status, timestamps, comments)", async () => {
    const { app, storage } = setupTestApp();
    const admin = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const created = (await asJson(
      await admin.request("/api/v1/ingest", {
        method: "POST",
        headers: H_ADM,
        body: JSON.stringify({ content: "# Manifest Restore\n\nbackup body", folder: "work/deep", pinned: true, status: "archived", tags: ["alpha"] }),
      }),
    )) as { id: string };
    await admin.request(`/api/v1/pages/${created.id}/comments`, {
      method: "POST",
      headers: H_ADM,
      body: JSON.stringify({ content: "restored comment" }),
    });
    const before = await storage.first<{ created_at: string; updated_at: string }>(
      "SELECT created_at, updated_at FROM memos WHERE id = ?",
      [created.id],
    );

    const zip = await admin.request("/api/v1/export/obsidian", { headers: H_ADM });
    const entries = readZipEntries(new Uint8Array(await zip.arrayBuffer()));
    expect(entries.some((e) => e.name === "_braidlog/manifest.json")).toBe(true);

    const fresh = new NodeSqliteAdapter(":memory:", initSql);
    const restoreApp = createSupernoteApp({
      storage: fresh,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const back = (await asJson(
      await restoreApp.request("/api/v1/import", {
        method: "POST",
        headers: H_ADM,
        body: JSON.stringify({ files: entries.map((e) => ({ path: e.name, content: e.text })) }),
      }),
    )) as { imported: number; manifest_restored: number; skipped_detail: Array<{ path: string; reason: string }> };
    expect(back.imported).toBe(1);
    expect(back.manifest_restored).toBe(1);
    expect(back.skipped_detail).toEqual(
      expect.arrayContaining([{ path: "_braidlog/manifest.json", reason: "export_metadata" }]),
    );

    const row = await fresh.first<{ folder: string; pinned: number; status: string; created_at: string; updated_at: string; tags_json: string }>(
      "SELECT folder, pinned, status, created_at, updated_at, tags_json FROM memos",
    );
    expect(row?.folder).toBe("work/deep");
    expect(row?.pinned).toBe(1);
    expect(row?.status).toBe("archived");
    expect(row?.created_at).toBe(before?.created_at);
    expect(row?.updated_at).toBe(before?.updated_at);
    expect(JSON.parse(row!.tags_json)).toContain("alpha");
    const comment = await fresh.first<{ content: string; author: string }>("SELECT content, author FROM comments");
    expect(comment?.content).toBe("restored comment");
    expect(comment?.author).toBe("owner");

    // Without the manifest the path still rebuilds the folder (documented fallback).
    const fresh2 = new NodeSqliteAdapter(":memory:", initSql);
    const app3 = createSupernoteApp({ storage: fresh2, bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } } });
    await app3.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ files: [{ path: "inbox/plain.md", content: "# Plain\n\nbody" }] }),
    });
    const plain = await fresh2.first<{ folder: string }>("SELECT folder FROM memos");
    expect(plain?.folder).toBe("inbox");
  });

  it("99. A note takes at most 40 tags on both /ingest and /import", async () => {
    const { app } = setupTestApp();
    const tags = (n: number) => Array.from({ length: n }, (_, i) => `tag${i}`);
    const ingestWith = (n: number, body: string) =>
      app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: body, tags: tags(n) }),
      });

    expect((await ingestWith(40, "# Forty Tags\n\nbody forty")).status).toBe(201);
    const fortyOne = await ingestWith(41, "# Forty One Tags\n\nbody forty one");
    expect(fortyOne.status).toBe(400);
    expect(await fortyOne.text()).toBe("ERR|too_many_tags");

    const importWith = (n: number, path: string) =>
      app.request("/api/v1/import", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ files: [{ path, content: `# ${path}\n\nbody ${path}`, tags: tags(n) }] }),
      });
    expect((await importWith(40, "forty.md")).status).toBe(200);
    const importFortyOne = await importWith(41, "forty-one.md");
    expect(importFortyOne.status).toBe(400);
    expect(await importFortyOne.text()).toBe("ERR|too_many_tags");
  });

  it("100. /import is atomic: a mid-batch failure leaves zero memos, comments and edges", async () => {
    const { storage } = setupTestApp();
    const admin = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    storage.execRaw(
      "CREATE TRIGGER fail_one_note BEFORE INSERT ON memos WHEN NEW.title = 'Fail Note' BEGIN SELECT RAISE(ABORT, 'boom'); END;",
    );
    const res = await admin.request("/api/v1/import", {
      method: "POST",
      headers: H_ADM,
      body: JSON.stringify({
        files: [
          { path: "ok.md", content: "# Good Note\n\nkept?", comments: [{ content: "still here?" }] },
          { path: "bad.md", content: "# Fail Note\n\nboom" },
        ],
        edges: [{ src: "a", rel: "links", dst: "b" }],
      }),
    });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("ERR|import_failed");
    expect((await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM memos"))?.c).toBe(0);
    expect((await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM comments"))?.c).toBe(0);
    expect((await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM edges"))?.c).toBe(0);
  });

  it("101. MCP protocol errors answer HTTP 200 (notifications stay 202)", async () => {
    const { app } = setupTestApp();
    const call = (body: unknown) =>
      app.request("/api/v1/mcp", { method: "POST", headers: H_WRITE, body: JSON.stringify(body) });
    const unknownMethod = await call({ jsonrpc: "2.0", id: 1, method: "nope/nope" });
    expect(unknownMethod.status).toBe(200);
    expect(((await unknownMethod.json()) as any).error.code).toBe(-32601);
    const unknownTool = await call({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "nope" } });
    expect(unknownTool.status).toBe(200);
    expect(((await unknownTool.json()) as any).error.code).toBe(-32602);
    const notification = await call({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notification.status).toBe(202);
  });

  it("102. A chunked upload with no Content-Length aborts at the 10 MB cap with 413", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      blob: new LocalFsBlobAdapter(mkdtempSync(join(tmpdir(), "sn2-blob-cap-"))),
      bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } },
    });
    const boundary = "----braidlogcap";
    const head = new TextEncoder().encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    );
    const payload = new Uint8Array(11 * 1024 * 1024);
    const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
    const body = new Uint8Array(head.length + payload.length + tail.length);
    body.set(head, 0);
    body.set(payload, head.length);
    body.set(tail, head.length + payload.length);

    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(body);
        controller.close();
      },
    });
    const res = await app.request(
      new Request("http://localhost/api/v1/files", {
        method: "POST",
        headers: { Authorization: "Bearer tok-write", "Content-Type": `multipart/form-data; boundary=${boundary}` },
        body: streamed,
        duplex: "half",
      } as RequestInit),
    );
    expect(res.status).toBe(413);
    expect(await res.text()).toBe("ERR|payload_too_large");
  });

  it("103. Search results page with next_cursor / has_more and the last page closes the cursor", async () => {
    const { app } = setupTestApp();
    for (let i = 0; i < 45; i++) {
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: `# Pageable ${i}\n\n${"pagination ".repeat(i + 1)}body ${i}` }),
      });
    }
    type SearchPage = { items: Array<{ id: string }>; total: number; has_more: boolean; next_cursor: string | null };
    const page1 = (await asJson(await app.request("/api/v1/query?q=pagination&limit=20", { headers: H_READ }))) as SearchPage;
    expect(page1.total).toBe(45);
    expect(page1.items.length).toBe(20);
    expect(page1.has_more).toBe(true);
    expect(page1.next_cursor).toBe("off|20");

    const page2 = (await asJson(
      await app.request("/api/v1/query?q=pagination&limit=20&cursor=off%7C20", { headers: H_READ }),
    )) as SearchPage;
    expect(page2.items.length).toBe(20);
    expect(page2.next_cursor).toBe("off|40");

    const page3 = (await asJson(
      await app.request("/api/v1/query?q=pagination&limit=20&cursor=off%7C40", { headers: H_READ }),
    )) as SearchPage;
    expect(page3.items.length).toBe(5);
    expect(page3.has_more).toBe(false);
    expect(page3.next_cursor).toBeNull();

    const seen = new Set([...page1.items, ...page2.items, ...page3.items].map((i) => i.id));
    expect(seen.size).toBe(45);
  });

  it("104. stripFrontmatter keeps line breaks and never eats a horizontal-rule sandwich", () => {
    expect(stripFrontmatter("# A\n\nB")).toBe("# A\n\nB");
    expect(stripFrontmatter("---\ntags: [a]\n---\n\n# A\n\nB")).toBe("# A\n\nB");
    expect(stripFrontmatter("---\nsecret: 1\n---\n# A")).toBe("# A");
    expect(stripFrontmatter("---\n---")).toBe("");
    // A document that opens with a rule and closes it later is content, not metadata.
    expect(stripFrontmatter("---\nfirst\n---\n\nsecond")).toBe("---\nfirst\n---\n\nsecond");
    // Leading blank lines of a plain note survive; trailing whitespace is trimmed.
    expect(stripFrontmatter("\n\n# A\n\nB\n\n")).toBe("\n\n# A\n\nB");
  });

  it("105. Markdown inline helpers handle balanced URLs and escaped table pipes", () => {
    expect(parseInlineLink("[wiki](https://en.wikipedia.org/wiki/Foo_(bar))")).toEqual({
      image: false,
      label: "wiki",
      url: "https://en.wikipedia.org/wiki/Foo_(bar)",
    });
    expect(parseInlineLink("![alt](/api/v1/files/x_(1).png)")).toEqual({
      image: true,
      label: "alt",
      url: "/api/v1/files/x_(1).png",
    });
    expect(parseInlineLink("not a link")).toBeNull();
    expect(splitTableRow("| a \\| b | c |")).toEqual(["a | b", "c"]);
    // A backslash is literal inside a code span, and the pipe inside it does not split the cell.
    expect(splitTableRow("| `x\\|y` | z |")).toEqual(["`x\\|y`", "z"]);
    expect(splitTableRow("| `a|b` | c |")).toEqual(["`a|b`", "c"]);
    expect(splitTableRow("| plain | cells |")).toEqual(["plain", "cells"]);
  });

  it("107. An unexpected storage exception answers 500 JSON ERR|internal_error, not plain text", async () => {
    const boom = async () => {
      throw new Error("storage exploded");
    };
    const app = createSupernoteApp({
      storage: { query: boom, first: boom, execute: boom, batch: boom } as unknown as NodeSqliteAdapter,
      bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } },
    });
    const res = await app.request("/api/v1/trash", { headers: H_WRITE });
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({ ok: false, error: "ERR|internal_error" });
  });

  it("106. Responses carry a Content-Security-Policy and Referrer-Policy: no-referrer", async () => {
    const { app } = setupTestApp();
    for (const path of ["/api/v1/health", "/api/v1/query?limit=1"]) {
      const res = await app.request(path, { headers: H_READ });
      expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
      expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    }
    // Static assets bypass the Worker, so the same policy ships as a `_headers` file.
    const headersFile = readFileSync(new URL("../web/public/_headers", import.meta.url), "utf8");
    expect(headersFile).toContain("Content-Security-Policy: default-src 'self'");
    expect(headersFile).toContain("frame-ancestors 'none'");
    expect(headersFile).toContain("Referrer-Policy: no-referrer");
  });
});

describe("Final hardening patch (R1-R5, N1/N2, #1-#17, D-1/D-2/D-3/D-6, L4/L6)", () => {
  const W = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const R = { Authorization: "Bearer tok-read" };
  const ADM = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
  const fortyTags = Array.from({ length: 40 }, (_, i) => `t${i}`);
  const fortyOneTags = Array.from({ length: 41 }, (_, i) => `t${i}`);

  function suite(readOnlyDemo = false) {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      readOnlyDemo,
      blob: new LocalFsBlobAdapter(mkdtempSync(join(tmpdir(), "sn2-final-"))),
      bootstrapTokens: {
        "tok-admin": { agentId: "owner", role: "admin" },
        "tok-write": { agentId: "rina-main", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
      },
    });
    return { app, storage };
  }

  const create = async (
    app: ReturnType<typeof suite>["app"],
    body: Record<string, unknown>,
    headers: Record<string, string> = W,
  ) =>
    (await asJson(
      await app.request("/api/v1/ingest", { method: "POST", headers, body: JSON.stringify(body) }),
    )) as { id: string; version: number };

  it("108. R1/#15: organising a note bumps its version, so a stale editor gets a clean 409", async () => {
    const { app } = suite();
    const note = await create(app, { content: "# Meta Note\n\nalpha" });
    expect(note.version).toBe(1);

    const moved = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PATCH",
      headers: W,
      body: JSON.stringify({ folder: "work/auction", expected_version: 1 }),
    });
    expect(moved.status).toBe(200);
    const movedJson = (await moved.json()) as any;
    expect(movedJson.version).toBe(2);
    expect(movedJson.folder).toBe("work/auction");

    const read = (await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: R }))) as any;
    expect(read.version).toBe(2);
    expect(read.folder).toBe("work/auction");

    const stale = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 1, content_md: "# Meta Note\n\nbeta" }),
    });
    expect(stale.status).toBe(409);
    expect(await stale.text()).toBe("ERR|version_conflict");

    const fresh = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 2, content_md: "# Meta Note\n\nbeta" }),
    });
    expect(fresh.status).toBe(200);
    expect(((await fresh.json()) as any).version).toBe(3);
  });

  it("109. D-2: a lost optimistic lock never writes a second history snapshot", async () => {
    const { app, storage } = suite();
    const note = await create(app, { content: "# Snapshot Note\n\none" });
    const put = (body: Record<string, unknown>) =>
      app.request(`/api/v1/pages/${note.id}`, { method: "PUT", headers: W, body: JSON.stringify(body) });

    expect((await put({ expected_version: 1, content_md: "# Snapshot Note\n\ntwo" })).status).toBe(200);
    const lost = await put({ expected_version: 1, content_md: "# Snapshot Note\n\nthree" });
    expect(lost.status).toBe(409);

    const snaps = await storage.query<{ version: number; content: string }>(
      "SELECT version, content FROM memo_snapshots WHERE memo_id = ?",
      [note.id],
    );
    expect(snaps.length).toBe(1);
    expect(snaps[0].content).toContain("one");

    const page = (await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: R }))) as any;
    expect(page.content_md).toContain("two");
    expect(page.version).toBe(2);
  });

  it("110. #1/#2/D-6: 40-tag cap on dedup re-ingest, PUT and PATCH; explicit tags are honoured; GET returns tags", async () => {
    const { app } = suite();
    const note = await create(app, { content: "# Tag Limit\n\nbody", tags: fortyTags });
    expect(note.id).toBeTruthy();

    // Dedup path: the same body plus one more tag would make 41.
    const dedupOver = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: W,
      body: JSON.stringify({ content: "# Tag Limit\n\nbody", tags: ["one-more"] }),
    });
    expect(dedupOver.status).toBe(400);
    expect(await dedupOver.text()).toBe("ERR|too_many_tags");

    // PUT with an explicit list over the cap is refused, not silently ignored.
    const putOver = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 1, content_md: "# Tag Limit\n\nbody", tags: fortyOneTags }),
    });
    expect(putOver.status).toBe(400);
    expect(await putOver.text()).toBe("ERR|too_many_tags");

    // PATCH (organise) with an explicit list over the cap is refused too.
    const patchOver = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PATCH",
      headers: W,
      body: JSON.stringify({ tags: fortyOneTags }),
    });
    expect(patchOver.status).toBe(400);
    expect(await patchOver.text()).toBe("ERR|too_many_tags");

    // An explicit list within the cap replaces the caller's tags (hashtags always count).
    const putOk = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 1, content_md: "# Tag Limit\n\nbody #hashtag", tags: ["alpha", "beta"] }),
    });
    expect(putOk.status).toBe(200);
    const putJson = (await putOk.json()) as any;
    expect(putJson.tags).toEqual(expect.arrayContaining(["alpha", "beta", "hashtag"]));

    const read = (await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: R }))) as any;
    expect(read.tags).toEqual(expect.arrayContaining(["alpha", "beta", "hashtag"]));

    // PATCH can set tags without touching the body (and bumps the version).
    const patched = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PATCH",
      headers: W,
      body: JSON.stringify({ tags: ["gamma"], expected_version: 2 }),
    });
    expect(patched.status).toBe(200);
    const patchedJson = (await patched.json()) as any;
    expect(patchedJson.version).toBe(3);
    expect(patchedJson.tags).toEqual(expect.arrayContaining(["gamma", "hashtag"]));
  });

  it("111. #3: a frontmatter-only PUT answers 400 ERR|empty_content and leaves the note alone", async () => {
    const { app } = suite();
    const note = await create(app, { content: "# Keep Me\n\nreal body" });
    const res = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 1, content_md: "---\ntags: [x]\n---\n" }),
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("ERR|empty_content");

    const page = (await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: R }))) as any;
    expect(page.version).toBe(1);
    expect(page.content_md).toContain("real body");
  });

  it("112. N1/N2/#7: a write token cannot inherit manifest metadata; an admin restores ISO timestamps, ids and edges", async () => {
    const { app, storage } = suite();
    const manifest = {
      format: "braidlog",
      version: 1,
      notes: [
        {
          file: "a.md",
          id: "spoofed-id",
          title: "Spoof",
          created_at: "2020-01-01T00:00:00Z",
          updated_at: "2099-01-01T00:00:00Z",
          last_actor: "ghost",
          tags: ["from-manifest"],
        },
      ],
    };
    const spoof = await app.request("/api/v1/import", {
      method: "POST",
      headers: W,
      body: JSON.stringify({
        files: [
          { path: "a.md", content: "# Spoof\n\nbody", id: "spoofed-id", last_actor: "ghost", created_at: "2020-01-01T00:00:00Z", updated_at: "2099-01-01T00:00:00Z" },
          { path: "_braidlog/manifest.json", content: JSON.stringify(manifest) },
        ],
      }),
    });
    expect(spoof.status).toBe(200);
    const spoofJson = (await spoof.json()) as any;
    expect(spoofJson.manifest_restored).toBe(0);
    const row = await storage.first<{ id: string; last_actor: string; created_at: string; updated_at: string }>(
      "SELECT id, last_actor, created_at, updated_at FROM memos WHERE title = 'Spoof'",
    );
    expect(row?.last_actor).toBe("rina-main");
    expect(row?.id).not.toBe("spoofed-id");
    expect(Date.parse(row!.created_at)).toBeGreaterThan(Date.parse("2026-01-01T00:00:00Z"));
    expect(Date.parse(row!.updated_at)).toBeLessThan(Date.parse("2099-01-01T00:00:00Z"));

    // Admin round trip: ids, ISO timestamps (a future date falls back to now) and manual edges.
    const adminManifest = {
      format: "braidlog",
      version: 1,
      notes: [
        {
          file: "work/a.md",
          id: "admin-note-a",
          title: "Admin A",
          folder: "work",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-02T00:00:00Z",
          last_actor: "owner",
          tags: ["alpha"],
          edges: [
            {
              direction: "out",
              id: "edge-a-b",
              src_id: "admin-note-a",
              rel: "related",
              dst_id: "admin-note-b",
              cardinality: "multi",
              valid_from: "2026-01-03T00:00:00Z",
              valid_until: null,
              memo_id: "admin-note-a",
              created_at: "2026-01-03T00:00:00Z",
            },
            // The mirror copy the export also writes on the far note must not become a second edge.
            { direction: "in", id: "edge-a-b", src_id: "admin-note-a", rel: "related", dst_id: "admin-note-b", cardinality: "multi" },
          ],
        },
        {
          file: "work/b.md",
          id: "admin-note-b",
          title: "Admin B",
          folder: "work",
          created_at: "2099-01-01T00:00:00Z",
          updated_at: "2099-01-01T00:00:00Z",
          last_actor: "ghost",
        },
      ],
    };
    const restore = await app.request("/api/v1/import", {
      method: "POST",
      headers: ADM,
      body: JSON.stringify({
        files: [
          { path: "work/a.md", content: "# Admin A\n\nA body" },
          { path: "work/b.md", content: "# Admin B\n\nB body" },
          { path: "_braidlog/manifest.json", content: JSON.stringify(adminManifest) },
        ],
      }),
    });
    expect(restore.status).toBe(200);
    const restoreJson = (await restore.json()) as any;
    expect(restoreJson.manifest_restored).toBe(2);
    expect(restoreJson.edges_imported).toBe(1);

    const a = await storage.first<{ id: string; created_at: string; updated_at: string; folder: string }>(
      "SELECT id, created_at, updated_at, folder FROM memos WHERE id = 'admin-note-a'",
    );
    expect(a?.folder).toBe("work");
    expect(a?.created_at).toBe(new Date("2026-01-01T00:00:00Z").toISOString());
    const b = await storage.first<{ created_at: string; updated_at: string; last_actor: string }>(
      "SELECT created_at, updated_at, last_actor FROM memos WHERE id = 'admin-note-b'",
    );
    expect(Date.parse(b!.created_at)).toBeLessThan(Date.parse("2099-01-01T00:00:00Z"));
    expect(b?.last_actor).toBe("ghost");

    const edge = await storage.first<{ id: string; src_id: string; dst_id: string; cardinality: string }>(
      "SELECT id, src_id, dst_id, cardinality FROM edges WHERE id = 'edge-a-b'",
    );
    expect(edge?.src_id).toBe("admin-note-a");
    expect(edge?.dst_id).toBe("admin-note-b");
    expect(edge?.cardinality).toBe("multi");

    // Re-importing the same archive does not duplicate the edge.
    const again = await app.request("/api/v1/import", {
      method: "POST",
      headers: ADM,
      body: JSON.stringify({
        files: [
          { path: "work/a.md", content: "# Admin A\n\nA body" },
          { path: "work/b.md", content: "# Admin B\n\nB body" },
          { path: "_braidlog/manifest.json", content: JSON.stringify(adminManifest) },
        ],
      }),
    });
    expect(((await again.json()) as any).edges_imported).toBe(0);
  });

  it("113. R3: an expired admin never counts as the live admin that keeps a workspace unlocked", async () => {
    const { app, storage } = suite();
    const now = Date.now();
    const past = new Date(now - 86_400_000).toISOString();
    const future = new Date(now + 86_400_000).toISOString();
    await storage.execute(
      "INSERT INTO agent_tokens (id, agent_id, token_hash, role, created_at, expires_at) VALUES (?, ?, ?, 'admin', ?, ?)",
      ["tok-expired", "old-admin", "hash-1", past, past],
    );
    await storage.execute(
      "INSERT INTO agent_tokens (id, agent_id, token_hash, role, created_at, expires_at) VALUES (?, ?, ?, 'admin', ?, ?)",
      ["tok-live", "live-admin", "hash-2", past, future],
    );

    const demote = await app.request("/api/v1/tokens/tok-live", {
      method: "PATCH",
      headers: ADM,
      body: JSON.stringify({ role: "write" }),
    });
    expect(demote.status).toBe(409);
    expect(await demote.text()).toBe("ERR|last_admin_protected");

    const revoke = await app.request("/api/v1/tokens/tok-live", { method: "DELETE", headers: ADM });
    expect(revoke.status).toBe(409);

    // The expired one protects nothing, so it can go.
    const dropExpired = await app.request("/api/v1/tokens/tok-expired", { method: "DELETE", headers: ADM });
    expect(dropExpired.status).toBe(200);
  });

  it("114. R4: Windows-forbidden characters are refused in folder paths", async () => {
    const { app } = suite();
    for (const folder of ["bad:name", "a*b", "q?", 'say"hi', "a<b", "a>b", "a|b"]) {
      const res = await app.request("/api/v1/ingest", {
        method: "POST",
        headers: W,
        body: JSON.stringify({ content: "# Win Folder\n\nbody", folder }),
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toBe("ERR|invalid_folder");
    }
    const ok = await create(app, { content: "# Good Folder\n\nbody", folder: "work/2026" });
    expect(ok.id).toBeTruthy();
  });

  it("115. R5: MCP read_note reads archived notes (like REST) and still refuses trash", async () => {
    const { app } = suite();
    const note = await create(app, { content: "# Archived Note\n\narchived body" });
    await app.request(`/api/v1/pages/${note.id}/archive`, { method: "POST", headers: W });

    const call = (id: string) =>
      app.request("/api/v1/mcp", {
        method: "POST",
        headers: R,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_note", arguments: { id } } }),
      });
    const archived = await call(note.id);
    expect(archived.status).toBe(200);
    const archivedJson = (await archived.json()) as any;
    const text = JSON.parse(archivedJson.result.content[0].text) as any;
    expect(text.content).toContain("archived body");
    expect(text.status).toBe("archived");

    await app.request(`/api/v1/pages/${note.id}`, { method: "DELETE", headers: W });
    const trashed = await call(note.id);
    expect(((await trashed.json()) as any).error.code).toBe(-32004);
  });

  it("116. #8-#11: strict JSON-RPC 2.0 envelope, typed tool arguments and -32603 on a storage failure", async () => {
    const { app } = suite();
    const post = (payload: unknown) =>
      app.request("/api/v1/mcp", { method: "POST", headers: R, body: JSON.stringify(payload) });

    const noVersion = await post({ id: 1, method: "tools/list" });
    expect(noVersion.status).toBe(200);
    expect(((await noVersion.json()) as any).error.code).toBe(-32600);

    const oldVersion = await post({ jsonrpc: "1.0", id: 1, method: "tools/list" });
    expect(((await oldVersion.json()) as any).error.code).toBe(-32600);

    const badInit = await post({ jsonrpc: "2.0", id: 2, method: "initialize", params: "nope" });
    expect(badInit.status).toBe(200);
    expect(((await badInit.json()) as any).error.code).toBe(-32602);

    const badClient = await post({ jsonrpc: "2.0", id: 3, method: "initialize", params: { clientInfo: { name: 7 } } });
    expect(((await badClient.json()) as any).error.code).toBe(-32602);

    const goodInit = await post({ jsonrpc: "2.0", id: 4, method: "initialize", params: { protocolVersion: "2025-03-26", clientInfo: { name: "claude-code" } } });
    const goodInitJson = (await goodInit.json()) as any;
    expect(goodInitJson.id).toBe(4);
    expect(goodInitJson.result.protocolVersion).toBe("2025-03-26");

    // An object sent as `content` is a client bug, not the note "[object Object]".
    const objectContent = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: W,
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "ingest_note", arguments: { content: { object: true } } } }),
    });
    expect(objectContent.status).toBe(200);
    expect(((await objectContent.json()) as any).error.code).toBe(-32602);

    // A storage exception inside a tool keeps the JSON-RPC envelope and the request id.
    const failing = createSupernoteApp({
      storage: {
        query: async () => {
          throw new Error("storage exploded");
        },
        first: async () => {
          throw new Error("storage exploded");
        },
        execute: async () => {
          throw new Error("storage exploded");
        },
        batch: async () => {
          throw new Error("storage exploded");
        },
      },
      bootstrapTokens: { "tok-read": { agentId: "muse", role: "read" } },
    });
    const boom = await failing.request("/api/v1/mcp", {
      method: "POST",
      headers: R,
      body: JSON.stringify({ jsonrpc: "2.0", id: "boom-1", method: "tools/call", params: { name: "read_note", arguments: { id: "x" } } }),
    });
    expect(boom.status).toBe(200);
    const boomJson = (await boom.json()) as any;
    expect(boomJson.id).toBe("boom-1");
    expect(boomJson.error.code).toBe(-32603);
    expect(boomJson.error.data).toBe("ERR|internal_error");
  });

  it("117. #6: attachment references are matched exactly, not as a prefix of a longer key", async () => {
    const { app } = suite();
    const upload = async (name: string) => {
      const form = new FormData();
      form.set("file", new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" }));
      const res = await app.request("/api/v1/files", { method: "POST", headers: { Authorization: "Bearer tok-admin" }, body: form });
      expect(res.status).toBe(201);
      return ((await res.json()) as { key: string }).key;
    };
    const exactKey = await upload("report.png");
    const prefixKey = await upload("photo.png");

    await create(app, { content: `# Exact\n\n![r](/api/v1/files/${exactKey})` }, ADM);
    const blocked = await app.request(`/api/v1/files/${exactKey}`, { method: "DELETE", headers: ADM });
    expect(blocked.status).toBe(409);
    expect(await blocked.text()).toBe("ERR|file_in_use");

    // Only `<key>x` is mentioned, which is a different key: the delete goes through.
    await create(app, { content: `# Prefix\n\n![p](/api/v1/files/${prefixKey}x)` }, ADM);
    const deleted = await app.request(`/api/v1/files/${prefixKey}`, { method: "DELETE", headers: ADM });
    expect(deleted.status).toBe(200);
  });

  it("118. #4/#5: a chunked body over the cap aborts with 413 on ingest, PUT and import", async () => {
    const { app } = suite();
    const note = await create(app, { content: "# Chunk Target\n\nsmall" });
    const big = new Uint8Array(2 * 1024 * 1024).fill(0x61);
    const streamOf = (payload: Uint8Array) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payload);
          controller.close();
        },
      });

    const ingestRes = await app.request(
      new Request("http://localhost/api/v1/ingest", {
        method: "POST",
        headers: { Authorization: "Bearer tok-write", "Content-Type": "application/json" },
        body: streamOf(big),
        duplex: "half",
      } as RequestInit),
    );
    expect(ingestRes.status).toBe(413);
    expect(await ingestRes.text()).toBe("ERR|ingest_payload_too_large");

    const putRes = await app.request(
      new Request(`http://localhost/api/v1/pages/${note.id}`, {
        method: "PUT",
        headers: { Authorization: "Bearer tok-write", "Content-Type": "application/json" },
        body: streamOf(big),
        duplex: "half",
      } as RequestInit),
    );
    expect(putRes.status).toBe(413);
    expect(await putRes.text()).toBe("ERR|payload_too_large");

    const hugeImport = new Uint8Array(6_500_000).fill(0x7b);
    const importRes = await app.request(
      new Request("http://localhost/api/v1/import", {
        method: "POST",
        headers: { Authorization: "Bearer tok-write", "Content-Type": "application/json" },
        body: streamOf(hugeImport),
        duplex: "half",
      } as RequestInit),
    );
    expect(importRes.status).toBe(413);
    expect(await importRes.text()).toBe("ERR|import_payload_too_large");
  });

  it("119. D-3/ZIP cap: 32 MiB ceiling, sanitised entry-name dedupe, and a hard export limit", async () => {
    expect(ZIP_LIMITS.maxTotalBytes).toBe(32 * 1024 * 1024);
    await expect(
      buildZip([{ name: "a.bin", data: new Uint8Array(25 * 1024 * 1024) }, { name: "b.bin", data: new Uint8Array(25 * 1024 * 1024) }]),
    ).rejects.toMatchObject({ code: "zip_too_large" });

    const { app } = suite();
    // Titles that differ only in a control character collapse to the same sanitised name.
    await create(app, { content: "# Twin\u0001\n\nfirst" });
    await create(app, { content: "# Twin\u0002\n\nsecond" });
    const zip = await app.request("/api/v1/export/obsidian", { headers: R });
    expect(zip.status).toBe(200);
    const names = readZipEntries(new Uint8Array(await zip.arrayBuffer())).map((e) => e.name);
    const twins = names.filter((n) => n.startsWith("Twin"));
    expect(twins.length).toBe(2);
    expect(new Set(twins).size).toBe(2);
  });

  it("120. #12: GET /tags counts across the workspace and ?tag= filters past the first page", async () => {
    const { app } = suite();
    await create(app, { content: "# First\n\nbody", tags: ["shared"] });
    await create(app, { content: "# Second\n\nbody", tags: ["shared"] });
    await create(app, { content: "# Third\n\nbody", tags: ["late"] });

    const tags = (await asJson(await app.request("/api/v1/tags", { headers: R }))) as any;
    expect(tags.ok).toBe(true);
    const byTag = new Map(tags.items.map((row: any) => [row.tag, row.count]));
    expect(byTag.get("shared")).toBe(2);
    expect(byTag.get("late")).toBe(1);

    const filtered = (await asJson(await app.request("/api/v1/query?limit=1&tag=late", { headers: R }))) as any;
    expect(filtered.total).toBe(1);
    expect(filtered.items[0].title).toBe("Third");

    const invalid = await app.request(`/api/v1/query?tag=${"x".repeat(101)}`, { headers: R });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).toBe("ERR|invalid_tag");

    // Public in the read-only demo, like the other navigation lists.
    const demo = suite(true).app;
    expect((await demo.request("/api/v1/tags")).status).toBe(200);
  });

  it("121. L4/L6/#13/#18: nosniff everywhere, network-path URLs blocked, code-span pipes kept", () => {
    for (const bad of ["//evil.example/x.png", "/\\evil.example/x.png", "\\\\evil.example\\x"]) {
      expect(isSafeUrl(bad)).toBe(false);
      expect(isSafeUrl(bad, { mailto: true })).toBe(false);
    }
    for (const ok of ["/api/v1/files/abc.png", "/logo.png", "https://example.com/a.png", "images/a.png", "#top"]) {
      expect(isSafeUrl(ok)).toBe(true);
    }
    expect(splitTableRow("| `a|b` | c |")).toEqual(["`a|b`", "c"]);
    expect(splitTableRow("| `a|b` and `c|d` | e |")).toEqual(["`a|b` and `c|d`", "e"]);
  });

  it("124. D1: a batched UPDATE reporting `changes: 0` is still confirmed by reading the row back", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    // Cloudflare D1 can answer a batched statement with `meta.changes === 0` even when it applied;
    // the demo proved it (a successful PUT answered 409). Mimic that here.
    const d1ish = {
      query: (sql: string, params?: never[]) => storage.query(sql, params),
      first: (sql: string, params?: never[]) => storage.first(sql, params),
      // Same story for a single statement: D1 can report 0 changed rows for an applied UPDATE.
      execute: async (sql: string, params?: never[]) => {
        await storage.execute(sql, params);
        return { changes: 0 };
      },
      batch: async (statements: Array<{ sql: string; params?: never[] }>) => {
        const results = await storage.batch(statements);
        return results.map((entry, index) =>
          /^\s*(select|with)\b/i.test(statements[index].sql) ? entry : { changes: 0 },
        );
      },
    };
    const app = createSupernoteApp({
      storage: d1ish as unknown as NodeSqliteAdapter,
      bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } },
    });
    const note = (await asJson(
      await app.request("/api/v1/ingest", { method: "POST", headers: W, body: JSON.stringify({ content: "# D1 Write\n\none" }) }),
    )) as { id: string };

    const put = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 1, content_md: "# D1 Write\n\ntwo" }),
    });
    expect(put.status).toBe(200);
    expect(((await put.json()) as any).version).toBe(2);

    // A genuinely stale lock is still a conflict, and leaves no extra snapshot behind.
    const stale = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: W,
      body: JSON.stringify({ expected_version: 1, content_md: "# D1 Write\n\nnope" }),
    });
    expect(stale.status).toBe(409);
    expect(((await app.request(`/api/v1/pages/${note.id}`, { headers: W })).status) as number).toBe(200);
    const snaps = await storage.query<{ c: number }>("SELECT COUNT(*) AS c FROM memo_snapshots WHERE memo_id = ?", [note.id]);
    expect(snaps[0].c).toBe(1);

    // Pin/archive shortcuts and the metadata PATCH confirm from the row, not from `changes`.
    const pin = await app.request(`/api/v1/pages/${note.id}/pin`, { method: "POST", headers: W });
    expect(pin.status).toBe(200);
    expect(((await pin.json()) as any).pinned).toBe(true);

    const metaBefore = (await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: W }))) as { version: number };
    const meta = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PATCH",
      headers: W,
      body: JSON.stringify({ folder: "d1/moved", expected_version: metaBefore.version }),
    });
    expect(meta.status).toBe(200);
    const metaJson = (await meta.json()) as any;
    expect(metaJson.version).toBe(metaBefore.version + 1);
    expect(metaJson.folder).toBe("d1/moved");

    // A delete is the same caveat and the same fix: D1 answered an applied trash with `changes: 0`,
    // so the route said 409 over a note that had really gone to the trash — the live workspace then
    // showed a conflict and never left the note. Reading the row back makes it a plain success.
    const del = await app.request(`/api/v1/pages/${note.id}`, { method: "DELETE", headers: W });
    expect(del.status).toBe(200);
    expect(((await del.json()) as any).status).toBe("trashed");
    expect(((await app.request(`/api/v1/pages/${note.id}`, { headers: W })).status) as number).toBe(404);
    const trashed = await storage.first<{ status: string; version: number }>(
      "SELECT status, version FROM memos WHERE id = ?",
      [note.id],
    );
    expect(trashed!.status).toBe("trashed");

    // Restoring reads the row back too, so an applied restore is never reported as a conflict.
    const restore = await app.request(`/api/v1/pages/${note.id}/restore`, { method: "POST", headers: W });
    expect(restore.status).toBe(200);
    expect(((await app.request(`/api/v1/pages/${note.id}`, { headers: W })).status) as number).toBe(200);

    // A note that is not there is still a 404: the read-back must not turn an unknown id into 200.
    const missing = await app.request(`/api/v1/pages/does-not-exist`, { method: "DELETE", headers: W });
    expect(missing.status).toBe(404);
  });

  it("123. D-1 round trip: an exported ZIP imports into a fresh workspace with ids, edges, folder, pin and comments", async () => {
    const source = suite();
    const target = await create(source.app, { content: "# Round Target\n\ntarget body" });
    const note = await create(
      source.app,
      { content: "# Round Source\n\nlinks [[Round Target]]", folder: "work/deep", pinned: true, tags: ["trip"] },
      ADM,
    );
    await source.app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: ADM,
      body: JSON.stringify({ content: "a comment" }),
    });

    const zipRes = await source.app.request("/api/v1/export/obsidian", { headers: ADM });
    expect(zipRes.status).toBe(200);
    const entries = readZipEntries(new Uint8Array(await zipRes.arrayBuffer()));
    const files = entries.map((entry) => ({ path: entry.name, content: entry.text }));
    expect(files.some((f) => f.path === "_braidlog/manifest.json")).toBe(true);

    const cloneApp = suite();
    const imported = await cloneApp.app.request("/api/v1/import", {
      method: "POST",
      headers: ADM,
      body: JSON.stringify({ files }),
    });
    expect(imported.status).toBe(200);
    const result = (await imported.json()) as any;
    expect(result.imported).toBe(2);
    expect(result.manifest_restored).toBe(2);

    const restored = await cloneApp.storage.first<{ id: string; folder: string; pinned: number; title: string }>(
      "SELECT id, folder, pinned, title FROM memos WHERE id = ?",
      [note.id],
    );
    expect(restored?.folder).toBe("work/deep");
    expect(Number(restored?.pinned)).toBe(1);
    expect(restored?.title).toBe("Round Source");

    const edges = await cloneApp.storage.query<{ src_id: string; dst_id: string; rel: string }>(
      "SELECT src_id, dst_id, rel FROM edges WHERE rel = 'wikilink'",
    );
    expect(edges.length).toBeGreaterThan(0);
    expect(edges[0].src_id).toBe(note.id);
    expect(edges[0].dst_id).toBe(target.id);

    const comments = await cloneApp.storage.query<{ content: string }>("SELECT content FROM comments WHERE memo_id = ?", [note.id]);
    expect(comments.map((c) => c.content)).toContain("a comment");
  });

  it("122. L4: every response (API, error, static) carries X-Content-Type-Options: nosniff", async () => {
    const { app } = suite();
    for (const path of ["/api/v1/health", "/api/v1/nope", "/llms.txt"]) {
      const res = await app.request(path);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });
});

// ---------------------------------------------------------------------------
// v2 roadmap batch (Roadmap A/B/C): libsql, graph view API, realtime, audit fixes.
// ---------------------------------------------------------------------------

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createHmac } from "node:crypto";
import { applyLibsqlSchema, createLibsqlAdapter } from "../src/storage/libsql-adapter.js";
import { CONTENT_SECURITY_POLICY, THEME_BOOTSTRAP_CSP_HASH } from "../src/app.js";
import { classifyActor, humanActorSet, wikilinkKey } from "../src/lib/note-utils.js";
import { layoutGraph } from "../web/src/lib/graph-layout.js";
import { isPreviewableDocument } from "../web/src/lib/doc-kinds.js";

const collabSql = readFileSync(new URL("../migrations/0003_collab_org.sql", import.meta.url), "utf8");
const realtimeSql = readFileSync(new URL("../migrations/0004_realtime_graph.sql", import.meta.url), "utf8");

describe("v2 roadmap batch: libsql, graph, realtime, viewer port and audit fixes", () => {
  const ADMIN = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
  const WRITE = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const READ = { Authorization: "Bearer tok-read" };
  const HUMAN = { Authorization: "Bearer tok-human", "Content-Type": "application/json" };

  function setup(opts?: { privateHooks?: boolean; storage?: NodeSqliteAdapter }) {
    const storage = opts?.storage ?? new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      buildSha: "roadmap-batch",
      allowPrivateWebhookTargets: opts?.privateHooks,
      bootstrapTokens: {
        "tok-admin": { agentId: "owner", role: "admin" },
        "tok-write": { agentId: "rina-main", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
        "tok-human": { agentId: "alice", role: "write" },
      },
      // A deployment's own people come from config, never from the source: `alice` stands in
      // for the `HUMAN_ACTORS` secret a real instance sets.
      humanActors: "alice",
    });
    return { app, storage };
  }

  const create = async (app: ReturnType<typeof setup>["app"], content: string, headers = WRITE) =>
    (await asJson(await app.request("/api/v1/ingest", { method: "POST", headers, body: JSON.stringify({ content }) }))) as {
      id: string;
      version: number;
      dedup: number;
    };

  it("123. libsql/Turso StorageAdapter runs the same writes, reads, history and graph sync", async () => {
    const dir = mkdtempSync(join(tmpdir(), "braidlog-libsql-"));
    const adapter = await createLibsqlAdapter({ url: `file:${join(dir, "braidlog.db")}` });
    await applyLibsqlSchema(adapter, initSql, collabSql, realtimeSql);
    const { app } = setup({ storage: adapter as unknown as NodeSqliteAdapter });

    const target = await create(app, "# Libre Target\n\nbody");
    const source = await create(app, "# Libre Source\n\nsee [[Libre Target]]");
    expect(source.id).toBeTruthy();

    const list = (await asJson(await app.request("/api/v1/query", { headers: READ }))) as { total: number };
    expect(list.total).toBe(2);

    const put = await app.request(`/api/v1/pages/${target.id}`, {
      method: "PUT",
      headers: WRITE,
      body: JSON.stringify({ expected_version: 1, content_md: "# Libre Target\n\nupdated" }),
    });
    expect(put.status).toBe(200);
    const page = (await asJson(await app.request(`/api/v1/pages/${target.id}`, { headers: READ }))) as { version: number; content_md: string };
    expect(page.version).toBe(2);
    expect(page.content_md).toContain("updated");

    // A batched optimistic lock (PATCH organise) behaves the same on libsql.
    const patch = await app.request(`/api/v1/pages/${target.id}`, {
      method: "PATCH",
      headers: WRITE,
      body: JSON.stringify({ pinned: true, expected_version: 2 }),
    });
    expect(patch.status).toBe(200);
    const history = (await asJson(await app.request(`/api/v1/pages/${target.id}/history`, { headers: READ }))) as {
      items: Array<{ version: number; reason: string }>;
    };
    expect(history.items.map((item) => item.version)).toEqual([2, 1]);
    expect(history.items[0].reason).toBe("organize");

    const edges = await adapter.query<{ src_id: string; dst_id: string }>(
      "SELECT src_id, dst_id FROM edges WHERE rel = 'wikilink'",
    );
    expect(edges).toEqual([{ src_id: source.id, dst_id: target.id }]);
    adapter.close();
  });

  it("124. Audit #1: a chunked MCP body over 1 MiB is refused before it is buffered", async () => {
    const { app } = setup();
    const big = new TextEncoder().encode(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"pad":"${"x".repeat(1_100_000)}"}}`);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(big);
        controller.close();
      },
    });
    const req = new Request("http://localhost/api/v1/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer tok-read", "Content-Type": "application/json" },
      body: stream,
      // Node needs this for a streaming request body; the browser fetch API implies it.
      duplex: "half",
    } as RequestInit);
    const res = await app.fetch(req);
    expect(res.status).toBe(413);
    expect(await res.text()).toBe("ERR|mcp_payload_too_large");
  });

  it("125. Audit #2: the export ceiling is 32 MiB and the ZIP builder refuses more", async () => {
    expect(ZIP_LIMITS.maxTotalBytes).toBe(32 * 1024 * 1024);
    const tooBig = new Uint8Array(ZIP_LIMITS.maxTotalBytes + 1);
    await expect(buildZip([{ name: "huge.md", data: tooBig }])).rejects.toThrow("zip_too_large");
  });

  it("126. Audit #4: pin/archive shortcuts bump version, show in history, and reach ?since_version", async () => {
    const { app } = setup();
    const note = await create(app, "# Pin Me\n\nbody");

    const pinned = (await asJson(await app.request(`/api/v1/pages/${note.id}/pin`, { method: "POST", headers: WRITE }))) as {
      version: number;
      pinned: boolean;
    };
    expect(pinned.pinned).toBe(true);
    expect(pinned.version).toBe(2);

    const page = (await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: READ }))) as { version: number; pinned: boolean };
    expect(page.version).toBe(2);
    expect(page.pinned).toBe(true);

    const diff = (await asJson(await app.request(`/api/v1/pages/${note.id}?since_version=1`, { headers: READ }))) as {
      mode: string;
      changed_blocks: unknown[];
    };
    expect(diff.mode).toBe("diff");
    expect(Array.isArray(diff.changed_blocks)).toBe(true);

    const history = (await asJson(await app.request(`/api/v1/pages/${note.id}/history`, { headers: READ }))) as {
      items: Array<{ version: number; reason: string }>;
    };
    expect(history.items.some((item) => item.reason === "organize" && item.version === 1)).toBe(true);

    const archived = (await asJson(await app.request(`/api/v1/pages/${note.id}/archive`, { method: "POST", headers: WRITE }))) as {
      version: number;
      status: string;
    };
    expect(archived.version).toBe(3);
    expect(archived.status).toBe("archived");
  });

  it("127. Audit #5: two concurrent identical PUTs leave exactly one snapshot at that version", async () => {
    const { app, storage } = setup();
    const note = await create(app, "# Race\n\none");
    const put = () =>
      app.request(`/api/v1/pages/${note.id}`, {
        method: "PUT",
        headers: WRITE,
        body: JSON.stringify({ expected_version: 1, content_md: "# Race\n\ntwo" }),
      });
    const [a, b] = await Promise.all([put(), put()]);
    expect([a.status, b.status].filter((status) => status === 200).length).toBeGreaterThanOrEqual(1);
    const snaps = await storage.query<{ version: number; content: string }>(
      "SELECT version, content FROM memo_snapshots WHERE memo_id = ? AND version = 1",
      [note.id],
    );
    expect(snaps.length).toBe(1);
    expect(snaps[0].content).toContain("one");
  });

  it("128. Audit #3: inbound wikilinks resolve from the reverse index, and legacy notes self-heal", async () => {
    const { app, storage } = setup();
    const early = await create(app, "# Early\n\npoints at [[Later Note]]");
    const refKey = wikilinkKey("Later Note");
    const refs = await storage.query<{ title_key: string }>(
      "SELECT title_key FROM wikilink_refs WHERE src_id = ?",
      [early.id],
    );
    expect(refs.map((row) => row.title_key)).toEqual([refKey]);

    const later = await create(app, "# Later Note\n\nnow it exists");
    const edges = await storage.query<{ src_id: string; dst_id: string }>(
      "SELECT src_id, dst_id FROM edges WHERE src_id = ? AND rel = 'wikilink'",
      [early.id],
    );
    expect(edges).toEqual([{ src_id: early.id, dst_id: later.id }]);

    // A note written before the index existed (raw SQL, so no ref rows) still resolves through
    // the bounded fallback, and that pass records its refs for next time.
    await storage.execute(
      "INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, created_at, updated_at) VALUES (?, ?, ?, ?, '[]', '[]', 1, 'legacy', 'normal', ?, ?)",
      ["legacy-src", "# Legacy Source\n\n[[Legacy Target]]", "Legacy Source", "body", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"],
    );
    const legacyTarget = await create(app, "# Legacy Target\n\ncreated later");
    const legacyEdges = await storage.query<{ src_id: string; dst_id: string }>(
      "SELECT src_id, dst_id FROM edges WHERE src_id = 'legacy-src' AND rel = 'wikilink'",
    );
    expect(legacyEdges).toEqual([{ src_id: "legacy-src", dst_id: legacyTarget.id }]);
    const healed = await storage.query<{ title_key: string }>("SELECT title_key FROM wikilink_refs WHERE src_id = 'legacy-src'");
    expect(healed.map((row) => row.title_key)).toEqual([wikilinkKey("Legacy Target")]);
  });

  it("129. Roadmap B2: GET /graph returns the workspace nodes and edges, with a history switch", async () => {
    const { app, storage } = setup();
    const target = await create(app, "# Graph Target\n\nbody");
    const source = await create(app, "# Graph Source\n\n[[Graph Target]]");
    await app.request("/api/v1/graph/sync", {
      method: "POST",
      headers: WRITE,
      body: JSON.stringify({ edges: [{ src: source.id, rel: "mentions", dst: target.id, cardinality: "multi" }] }),
    });

    const graph = (await asJson(await app.request("/api/v1/graph?limit=50", { headers: READ }))) as {
      nodes: Array<{ id: string; actor_kind: string }>;
      edges: Array<{ src_id: string; rel: string }>;
      truncated: boolean;
    };
    expect(graph.nodes.map((node) => node.id).sort()).toEqual([target.id, source.id].sort());
    expect(graph.nodes.every((node) => node.actor_kind === "agent")).toBe(true);
    expect(graph.edges.some((edge) => edge.rel === "wikilink")).toBe(true);
    expect(graph.edges.some((edge) => edge.rel === "mentions")).toBe(true);
    expect(graph.truncated).toBe(false);

    // A superseded temporal edge leaves the "now" graph but is still visible with history=1.
    await app.request("/api/v1/graph/sync", {
      method: "POST",
      headers: WRITE,
      body: JSON.stringify({ edges: [{ src: source.id, rel: "mentions", dst: target.id, cardinality: "single" }] }),
    });
    const historical = (await asJson(await app.request("/api/v1/graph?history=1", { headers: READ }))) as {
      edges: Array<{ rel: string; valid_until: string | null }>;
    };
    expect(historical.edges.some((edge) => edge.rel === "mentions" && edge.valid_until !== null)).toBe(true);
    const ended = await storage.query<{ c: number }>("SELECT COUNT(*) AS c FROM edges WHERE rel = 'mentions' AND valid_until IS NOT NULL");
    expect(Number(ended[0]?.c)).toBeGreaterThanOrEqual(1);
  });

  it("130. Roadmap B3: the SSE stream announces a created note and replays from Last-Event-ID", async () => {
    const { app } = setup();
    const res = await app.request("/api/v1/events/stream", { headers: READ });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    const readUntil = async (needle: string, timeoutMs = 4_000): Promise<string> => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (buffered.includes(needle)) return buffered;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(`timed out waiting for ${needle}: ${buffered.slice(0, 300)}`);
        const next = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("sse_timeout")), remaining)),
        ]);
        if (next.done) throw new Error("stream closed");
        buffered += decoder.decode(next.value, { stream: true });
      }
    };
    try {
      await readUntil("event: hello");
      const note = await create(app, "# SSE Created\n\nbody");
      const frames = await readUntil("event: note.created");
      expect(frames).toContain(note.id);
      const delivery = /id: ([0-9a-f-]{36})/.exec(frames.split("event: note.created")[0].split("event: hello").pop() ?? "");
      expect(delivery).toBeTruthy();
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  });

  it("131. Roadmap B3: a webhook signs its delivery, hides its secret, and refuses private targets by default", async () => {
    const received: Array<{ body: string; signature: string; event: string }> = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({
          body: Buffer.concat(chunks).toString("utf8"),
          signature: String(req.headers["x-braidlog-signature"] ?? ""),
          event: String(req.headers["x-braidlog-event"] ?? ""),
        });
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/hook`;
    try {
      // Without the explicit test opt-in, a loopback URL is refused (SSRF guard).
      const closed = setup();
      const denied = await closed.app.request("/api/v1/webhooks", {
        method: "POST",
        headers: ADMIN,
        body: JSON.stringify({ url }),
      });
      expect(denied.status).toBe(400);
      expect(await denied.text()).toBe("ERR|invalid_webhook_url");

      const { app } = setup({ privateHooks: true });
      const created = await app.request("/api/v1/webhooks", {
        method: "POST",
        headers: ADMIN,
        body: JSON.stringify({ url, events: ["note.created"] }),
      });
      expect(created.status).toBe(201);
      const hook = (await asJson(created)) as { id: string; secret: string };
      expect(hook.secret.startsWith("bl_whsec_")).toBe(true);

      const list = (await asJson(await app.request("/api/v1/webhooks", { headers: ADMIN }))) as {
        items: Array<Record<string, unknown>>;
      };
      expect(list.items).toHaveLength(1);
      expect(list.items[0].secret).toBeUndefined();
      expect(list.items[0].has_secret).toBe(true);

      await create(app, "# Webhook Note\n\nbody");
      const deadline = Date.now() + 5_000;
      while (received.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
      expect(received.length).toBeGreaterThanOrEqual(1);
      const delivery = received[0];
      expect(delivery.event).toBe("note.created");
      const expected = createHmac("sha256", hook.secret).update(delivery.body).digest("hex");
      expect(delivery.signature).toBe(`sha256=${expected}`);
      expect(JSON.parse(delivery.body).type).toBe("note.created");

      // Only the admin can manage hooks.
      const readDenied = await app.request("/api/v1/webhooks", { method: "POST", headers: WRITE, body: JSON.stringify({ url }) });
      expect(readDenied.status).toBe(403);

      const removed = await app.request(`/api/v1/webhooks/${hook.id}`, { method: "DELETE", headers: ADMIN });
      expect(removed.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("132. C3 + viewer port: actor_kind, document kinds, deterministic layout and translated labels", async () => {
    const { app } = setup();
    const agentNote = await create(app, "# Agent Note\n\nbody", WRITE);
    const humanNote = await create(app, "# Human Note\n\nbody", HUMAN);
    const list = (await asJson(await app.request("/api/v1/query", { headers: READ }))) as {
      items: Array<{ id: string; last_actor: string; actor_kind: string }>;
    };
    const byId = new Map(list.items.map((item) => [item.id, item]));
    expect(byId.get(agentNote.id)?.actor_kind).toBe("agent");
    expect(byId.get(humanNote.id)?.actor_kind).toBe("human");
    expect(byId.get(humanNote.id)?.last_actor).toBe("alice");

    const detail = (await asJson(await app.request(`/api/v1/pages/${humanNote.id}`, { headers: READ }))) as { actor_kind: string };
    expect(detail.actor_kind).toBe("human");

    const comment = (await asJson(
      await app.request(`/api/v1/pages/${agentNote.id}/comments`, {
        method: "POST",
        headers: WRITE,
        body: JSON.stringify({ content: "agent comment" }),
      }),
    )) as { comment: { author: string } };
    expect(comment.comment.author).toBe("rina-main");

    expect(classifyActor("muse")).toBe("agent");
    expect(classifyActor("alice", humanActorSet("alice, bob"))).toBe("human");
    // The generic words work with no config; a personal handle never does unless a deployment
    // names it, so `alice` is an agent on a stock install.
    expect(classifyActor("alice")).toBe("agent");
    expect(classifyActor("owner-2")).toBe("human");
    expect(classifyActor("human:guest")).toBe("human");

    expect(isPreviewableDocument("/api/v1/files/abc-report.xlsx")).toBe(true);
    expect(isPreviewableDocument("/api/v1/files/abc-report.hwpx")).toBe(true);
    expect(isPreviewableDocument("/api/v1/files/abc-photo.png")).toBe(false);
    expect(isPreviewableDocument("https://example.com/doc.PDF?v=1")).toBe(true);

    const nodes = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const edges = [
      { src_id: "a", dst_id: "b" },
      { src_id: "b", dst_id: "c" },
    ];
    const first = layoutGraph(nodes, edges, 600, 400);
    const second = layoutGraph(nodes, edges, 600, 400);
    expect([...first.keys()]).toEqual(["a", "b", "c"]);
    for (const id of first.keys()) {
      expect(first.get(id)).toEqual(second.get(id));
      const point = first.get(id)!;
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(600);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(400);
    }
    expect(layoutGraph([], [], 600, 400).size).toBe(0);

    for (const locale of ["en", "ko", "ja", "zh", "es"] as const) {
      const t = createTranslator(locale);
      for (const key of ["nav.graph", "graph.title", "graph.empty", "viewer.testTitle", "mermaid.error"] as const) {
        expect(t(key)).toBeTruthy();
      }
    }
  });

  it("133. List surfaces answer 304 to a matching If-None-Match", async () => {
    const { app } = setup();
    const created = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: WRITE,
        body: JSON.stringify({ content: "# Cacheable Note\n\n#etag-tag body", folder: "work/cache" }),
      }),
    );
    const noteId = created.id as string;

    const assert304 = async (path: string) => {
      const first = await app.request(path, { headers: READ });
      expect(first.status).toBe(200);
      const etag = first.headers.get("etag");
      expect(etag).toBeTruthy();
      expect(etag!.startsWith('W/"')).toBe(true);
      expect(first.headers.get("vary")).toContain("Authorization");
      expect(first.headers.get("cache-control")).toBe("no-cache");

      const second = await app.request(path, { headers: { ...READ, "If-None-Match": etag! } });
      expect(second.status).toBe(304);
      expect(await second.text()).toBe("");
      return etag!;
    };

    const queryEtag = await assert304("/api/v1/query?limit=5");
    await assert304("/api/v1/folders");
    await assert304("/api/v1/tags");
    await assert304("/api/v1/activity?limit=10");

    const patched = await app.request(`/api/v1/pages/${noteId}`, {
      method: "PATCH",
      headers: WRITE,
      body: JSON.stringify({ pinned: true, expected_version: 1 }),
    });
    expect(patched.status).toBe(200);

    const afterPatch = await app.request("/api/v1/query?limit=5", {
      headers: { ...READ, "If-None-Match": queryEtag },
    });
    expect(afterPatch.status).toBe(200);
    const nextEtag = afterPatch.headers.get("etag");
    expect(nextEtag).toBeTruthy();
    expect(nextEtag).not.toBe(queryEtag);
  });
});

describe("Human sign-in (username + password)", () => {
  function setupHumanApp() {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      buildSha: "test-human",
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    return { app, storage };
  }
  const H_ADM = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };

  it("H1. admin creates a person, password login issues a session token, agents keep their own door", async () => {
    const { app } = setupHumanApp();
    const created = await app.request("/api/v1/auth/users", {
      method: "POST",
      headers: H_ADM,
      body: JSON.stringify({ username: "alice", password: "temporary-pass-1" }),
    });
    expect(created.status).toBe(201);
    const createdBody = await asJson(created);
    expect(createdBody).toMatchObject({ ok: true, username: "alice", agent_id: "alice", role: "admin", created: true });

    // Wrong password is the same 401 a missing username gets — no account oracle.
    const wrong = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "not-the-password" }),
    });
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toBe("ERR|invalid_credentials");
    const nobody = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "ghost", password: "not-the-password" }),
    });
    expect(nobody.status).toBe(401);
    expect(await nobody.text()).toBe("ERR|invalid_credentials");

    // A capitalised username from a phone keyboard still finds the account.
    const login = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "  AliCe ", password: "temporary-pass-1" }),
    });
    expect(login.status).toBe(200);
    const session = await asJson(login);
    expect(session.ok).toBe(true);
    expect(String(session.token).startsWith("bl_h_")).toBe(true);
    expect(session.agent_id).toBe("alice");
    expect(session.role).toBe("admin");
    const H_HUMAN = { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" };

    const me = await app.request("/api/v1/auth/me", { headers: H_HUMAN });
    expect(await asJson(me)).toMatchObject({ ok: true, agent_id: "alice", role: "admin", username: "alice", auth_kind: "human" });

    // The session token behaves like any Bearer token: it can write, and telemetry/admin read work.
    const wrote = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_HUMAN,
      body: JSON.stringify({ content: "# Human note\n\nwritten from a password session" }),
    });
    expect(wrote.status).toBe(201);
    const list = await app.request("/api/v1/query?limit=5", { headers: H_HUMAN });
    expect((await asJson(list)).total).toBe(1);

    // A person who signs in counts as a person on a stock install (no HUMAN_ACTORS list): the
    // note they just wrote reads back as theirs, not as an agent's.
    const wroteBody = (await asJson(wrote)) as { id: string };
    const own = (await asJson(await app.request(`/api/v1/pages/${wroteBody.id}`, { headers: H_HUMAN }))) as {
      last_actor: string;
      actor_kind: string;
    };
    expect(own).toMatchObject({ last_actor: "alice", actor_kind: "human" });

    // Agent tokens are untouched: the bootstrap admin still works and the token list is agent-only.
    const agentMe = await app.request("/api/v1/auth/me", { headers: H_ADM });
    expect(await asJson(agentMe)).toMatchObject({ agent_id: "owner", role: "admin", auth_kind: "agent" });
    const tokens = await asJson(await app.request("/api/v1/tokens", { headers: H_ADM }));
    expect(tokens.total).toBe(0);

    const users = await asJson(await app.request("/api/v1/auth/users", { headers: H_ADM }));
    expect(users.total).toBe(1);
    expect(users.items[0]).toMatchObject({ username: "alice", agent_id: "alice", role: "admin" });
    expect(JSON.stringify(users)).not.toContain("temporary-pass-1");
  });

  it("H2. change-password needs the old password and drops the other devices", async () => {
    const { app } = setupHumanApp();
    await app.request("/api/v1/auth/users", {
      method: "POST",
      headers: H_ADM,
      body: JSON.stringify({ username: "alice", password: "temporary-pass-1" }),
    });
    const loginA = await asJson(
      await app.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "alice", password: "temporary-pass-1" }),
      }),
    );
    const loginB = await asJson(
      await app.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "alice", password: "temporary-pass-1" }),
      }),
    );
    const A = { Authorization: `Bearer ${loginA.token}`, "Content-Type": "application/json" };
    const B = { Authorization: `Bearer ${loginB.token}` };

    const wrongCurrent = await app.request("/api/v1/auth/change-password", {
      method: "POST",
      headers: A,
      body: JSON.stringify({ current_password: "nope", new_password: "another-good-pass" }),
    });
    expect(wrongCurrent.status).toBe(401);
    expect(await wrongCurrent.text()).toBe("ERR|invalid_credentials");

    // Only an empty password is refused now — "short" is a perfectly valid password.
    const tooShort = await app.request("/api/v1/auth/change-password", {
      method: "POST",
      headers: A,
      body: JSON.stringify({ current_password: "temporary-pass-1", new_password: "" }),
    });
    expect(tooShort.status).toBe(400);
    expect(await tooShort.text()).toBe("ERR|password_too_short");

    const changed = await app.request("/api/v1/auth/change-password", {
      method: "POST",
      headers: A,
      body: JSON.stringify({ current_password: "temporary-pass-1", new_password: "another-good-pass" }),
    });
    expect(changed.status).toBe(200);
    expect(await asJson(changed)).toMatchObject({ ok: true, username: "alice", sessions_revoked: 1 });

    // The other phone is signed out; the device that changed the password stays in.
    expect((await app.request("/api/v1/auth/me", { headers: B })).status).toBe(401);
    expect((await app.request("/api/v1/auth/me", { headers: A })).status).toBe(200);

    const oldPassword = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "temporary-pass-1" }),
    });
    expect(oldPassword.status).toBe(401);
    const newPassword = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "another-good-pass" }),
    });
    expect(newPassword.status).toBe(200);

    // An agent token cannot use the human-only route.
    const agentChange = await app.request("/api/v1/auth/change-password", {
      method: "POST",
      headers: H_ADM,
      body: JSON.stringify({ current_password: "x", new_password: "another-good-pass" }),
    });
    expect(agentChange.status).toBe(403);
    expect(await agentChange.text()).toBe("ERR|human_session_required");
  });

  it("H3. logout drops the session and the leaked token stops working", async () => {
    const { app } = setupHumanApp();
    await app.request("/api/v1/auth/users", {
      method: "POST",
      headers: H_ADM,
      body: JSON.stringify({ username: "owner", password: "long-enough-pw" }),
    });
    const session = await asJson(
      await app.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "owner", password: "long-enough-pw" }),
      }),
    );
    const H = { Authorization: `Bearer ${session.token}` };
    const out = await app.request("/api/v1/auth/logout", { method: "POST", headers: H });
    expect(out.status).toBe(200);
    expect(await asJson(out)).toMatchObject({ ok: true, revoked: 1 });
    expect((await app.request("/api/v1/auth/me", { headers: H })).status).toBe(401);
  });

  it("H4. a one-character Korean username and a one-character password sign in", async () => {
    const { app } = setupHumanApp();
    const created = await app.request("/api/v1/auth/users", {
      method: "POST",
      headers: H_ADM,
      body: JSON.stringify({ username: "박", password: "1" }),
    });
    expect(created.status).toBe(201);
    expect(await asJson(created)).toMatchObject({ ok: true, username: "박", agent_id: "박", created: true });

    const login = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "박", password: "1" }),
    });
    expect(login.status).toBe(200);
    const session = await asJson(login);
    expect(session.ok).toBe(true);
    const me = await app.request("/api/v1/auth/me", { headers: { Authorization: `Bearer ${session.token}` } });
    expect(me.status).toBe(200);

    // The two floors that remain: a password is not empty, and a username has no space.
    const emptyPw = await app.request("/api/v1/auth/users", {
      method: "POST",
      headers: H_ADM,
      body: JSON.stringify({ username: "anon", password: "" }),
    });
    expect(emptyPw.status).toBe(400);
    expect(await emptyPw.text()).toBe("ERR|password_too_short");
    const spaced = await app.request("/api/v1/auth/users", {
      method: "POST",
      headers: H_ADM,
      body: JSON.stringify({ username: "a b", password: "1" }),
    });
    expect(spaced.status).toBe(400);
    expect(await spaced.text()).toBe("ERR|invalid_username");
  });
});

describe("Public share links", () => {
  function setupShareApp() {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      buildSha: "test-share",
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    return { app };
  }
  const H = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };

  it("S1. a shared note is readable with no credential, and closing the link closes it", async () => {
    const { app } = setupShareApp();
    const created = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H,
        body: JSON.stringify({ content: "# 공유할 메모\n\n본문입니다." }),
      }),
    );
    const id = created.id as string;

    // Off by default: no token, no public page.
    expect((await asJson(await app.request(`/api/v1/pages/${id}/share`, { headers: H }))).shared).toBe(false);
    expect((await app.request("/api/v1/public/pages/shr_doesnotexist")).status).toBe(404);

    const shared = await app.request(`/api/v1/pages/${id}/share`, { method: "POST", headers: H });
    expect(shared.status).toBe(201);
    const share = await asJson(shared);
    expect(share.shared).toBe(true);
    expect(String(share.token).startsWith("shr_")).toBe(true);

    // No Authorization header at all — the token in the path is the permission.
    const pub = await app.request(`/api/v1/public/pages/${share.token}`);
    expect(pub.status).toBe(200);
    const page = await asJson(pub);
    expect(page).toMatchObject({ ok: true, id });
    expect(page.content_md).toContain("본문입니다");

    // The same token opened twice returns the same link, not a new one.
    const again = await asJson(
      await app.request(`/api/v1/pages/${id}/share`, { method: "POST", headers: H }),
    );
    expect(again.token).toBe(share.token);

    // Trashing the note kills the public read even before the link is revoked.
    await app.request(`/api/v1/pages/${id}`, { method: "DELETE", headers: H });
    expect((await app.request(`/api/v1/public/pages/${share.token}`)).status).toBe(404);

    // Restore, revoke, and the link stays dead.
    await app.request(`/api/v1/pages/${id}/restore`, { method: "POST", headers: H });
    expect((await app.request(`/api/v1/public/pages/${share.token}`)).status).toBe(200);
    const revoked = await app.request(`/api/v1/pages/${id}/share`, { method: "DELETE", headers: H });
    expect(await asJson(revoked)).toMatchObject({ ok: true, shared: false, revoked: 1 });
    expect((await app.request(`/api/v1/public/pages/${share.token}`)).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// 2026-12-09 audit patch: SSRF through IPv6-mapped forms, session revocation, the reserved
// login slot, honest graph edges, and a libsql schema whose triggers actually apply.
// ---------------------------------------------------------------------------

import { ChangeFeed, isAllowedWebhookUrl } from "../src/lib/change-feed.js";
import { splitSqlScript } from "../src/storage/libsql-adapter.js";

describe("2026-12-09 patch: SSRF, sessions, graph edges and libsql triggers", () => {
  const ADMIN = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
  const WRITE = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const READ = { Authorization: "Bearer tok-read" };

  function setup() {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      buildSha: "audit-patch",
      bootstrapTokens: {
        "tok-admin": { agentId: "owner", role: "admin" },
        "tok-write": { agentId: "rina-audit", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
      },
    });
    return { app, storage };
  }

  const create = async (app: ReturnType<typeof setup>["app"], content: string) =>
    (await asJson(
      await app.request("/api/v1/ingest", { method: "POST", headers: WRITE, body: JSON.stringify({ content }) }),
    )) as { id: string; version: number };

  it("139. a webhook can no longer reach loopback through an IPv4-mapped IPv6 literal", () => {
    // The old guard only compared the text with `::1`, so every one of these got through.
    for (const host of [
      "[::ffff:127.0.0.1]",
      "[::ffff:7f00:1]",
      "[0:0:0:0:0:ffff:7f00:1]",
      "[::ffff:169.254.169.254]",
      "[64:ff9b::a9fe:a9fe]",
      "[::ffff:10.0.0.1]",
      "[::ffff:c0a8:101]",
    ]) {
      expect(isAllowedWebhookUrl(`http://${host}/hook`), host).toBe(false);
    }
    // Ordinary IPv6 and IPv4 hosts are still allowed.
    expect(isAllowedWebhookUrl("https://[2606:4700::1111]/hook")).toBe(true);
    expect(isAllowedWebhookUrl("https://example.com/hook")).toBe(true);
    expect(isAllowedWebhookUrl("http://127.0.0.1/hook", true)).toBe(true);
  });

  it("140. registration and the test route both refuse a mapped-loopback webhook", async () => {
    const { app, storage } = setup();
    const created = await app.request("/api/v1/webhooks", {
      method: "POST",
      headers: ADMIN,
      body: JSON.stringify({ url: "http://[::ffff:127.0.0.1]:9/hook" }),
    });
    expect(created.status).toBe(400);
    expect(await created.text()).toBe("ERR|invalid_webhook_url");

    // A row written before the guard existed is re-checked when a test delivery asks for it, so an
    // older hook cannot be used as an SSRF probe either.
    const good = (await asJson(
      await app.request("/api/v1/webhooks", {
        method: "POST",
        headers: ADMIN,
        body: JSON.stringify({ url: "https://example.com/hook" }),
      }),
    )) as { id: string };
    await storage.execute("UPDATE webhooks SET url = ? WHERE id = ?", ["http://[::ffff:127.0.0.1]:9/hook", good.id]);
    const tested = await app.request(`/api/v1/webhooks/${good.id}/test`, { method: "POST", headers: ADMIN });
    expect(tested.status).toBe(400);
    expect(await tested.text()).toBe("ERR|invalid_webhook_url");
  });

  it("141. the login answer is no-store, an unreadable session expiry is refused, an unknown role is 400", async () => {
    const { app, storage } = setup();
    await app.request("/api/v1/auth/users", {
      method: "POST",
      headers: ADMIN,
      body: JSON.stringify({ username: "auditor", password: "temporary-pass-1" }),
    });
    const login = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "auditor", password: "temporary-pass-1" }),
    });
    expect(login.status).toBe(200);
    expect(login.headers.get("cache-control")).toBe("no-store");
    const session = (await asJson(login)) as { token: string };
    const H = { Authorization: `Bearer ${session.token}` };
    expect((await app.request("/api/v1/auth/me", { headers: H })).status).toBe(200);

    // A session whose expiry cannot be read is not "valid forever".
    await storage.execute("UPDATE human_sessions SET expires_at = NULL WHERE username = ?", ["auditor"]);
    expect((await app.request("/api/v1/auth/me", { headers: H })).status).toBe(401);
    await storage.execute("UPDATE human_sessions SET expires_at = 'not-a-date' WHERE username = ?", ["auditor"]);
    expect((await app.request("/api/v1/auth/me", { headers: H })).status).toBe(401);

    const badRole = await app.request("/api/v1/auth/users", {
      method: "POST",
      headers: ADMIN,
      body: JSON.stringify({ username: "typoed", password: "temporary-pass-1", role: "supruser" }),
    });
    expect(badRole.status).toBe(400);
    expect(await badRole.text()).toBe("ERR|invalid_role");
  });

  it("142. a block patch over 1 MiB is refused before the note changes", async () => {
    const { app, storage } = setup();
    const note = await create(app, "# Patch Cap\n\nbody");
    const huge = "y".repeat(1_200_000);
    const res = await app.request(`/api/v1/pages/${note.id}/blocks`, {
      method: "PATCH",
      headers: WRITE,
      body: JSON.stringify({ expected_version: 1, ops: [{ op: "replace", target: "b1", text: huge }] }),
    });
    expect(res.status).toBe(413);
    expect(await res.text()).toBe("ERR|payload_too_large");
    const row = await storage.first<{ version: number; content: string }>(
      "SELECT version, content FROM memos WHERE id = ?",
      [note.id],
    );
    expect(row?.version).toBe(1);
    expect(row?.content).toContain("body");
  });

  it("143. PUT answers with updated_at so the pane can paint the saved note exactly", async () => {
    const { app } = setup();
    const note = await create(app, "# Stamp\n\none");
    const put = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: WRITE,
      body: JSON.stringify({ expected_version: 1, content_md: "# Stamp\n\ntwo" }),
    });
    expect(put.status).toBe(200);
    const body = (await asJson(put)) as { updated_at?: string };
    expect(typeof body.updated_at).toBe("string");
    expect(Number.isFinite(Date.parse(String(body.updated_at)))).toBe(true);
  });

  it("144. purging a note takes its share link and wikilink reference with it", async () => {
    const { app, storage } = setup();
    const note = await create(app, "# Purge Target\n\nbody");
    const source = await create(app, "# Purge Source\n\n[[Purge Target]]");
    const share = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/share`, { method: "POST", headers: ADMIN }),
    )) as { token: string };
    expect(share.token).toBeTruthy();

    const purge = await app.request(`/api/v1/pages/${note.id}?hard=true`, { method: "DELETE", headers: ADMIN });
    expect(purge.status).toBe(200);

    const shares = await storage.query("SELECT memo_id FROM public_shares WHERE memo_id = ?", [note.id]);
    expect(shares.length).toBe(0);
    // The source note is untouched, but it is no longer an inbound reference of the purged id.
    const refs = await storage.query("SELECT src_id FROM wikilink_refs WHERE src_id = ?", [source.id]);
    expect(refs.length).toBe(1); // its own [[Purge Target]] mention is still recorded
    const edges = await storage.query("SELECT id FROM edges WHERE dst_id = ? OR src_id = ?", [note.id, note.id]);
    expect(edges.length).toBe(0);
  });

  it("145. a burst of wrong passwords is stopped by a slot reserved before hashing", async () => {
    const { app } = setup();
    const attempt = () =>
      app.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "burst-audit", password: "wrong-every-time" }),
      });
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) statuses.push((await attempt()).status);
    expect(statuses.slice(0, 7).every((status) => status === 401)).toBe(true);
    expect(statuses[7]).toBe(429);
    expect(statuses[8]).toBe(429);
  });

  it("146. the graph keeps no edge whose endpoint is trashed or archived", async () => {
    const { app } = setup();
    const target = await create(app, "# Edge Target\n\nbody");
    const source = await create(app, "# Edge Source\n\n[[Edge Target]]");
    const trashed = await create(app, "# Edge Trashed\n\n[[Edge Source]]");

    const before = (await asJson(await app.request("/api/v1/graph?limit=50", { headers: READ }))) as {
      edges: Array<{ src_id: string; dst_id: string }>;
    };
    expect(before.edges.some((edge) => edge.src_id === source.id && edge.dst_id === target.id)).toBe(true);
    expect(before.edges.some((edge) => edge.src_id === trashed.id)).toBe(true);

    await app.request(`/api/v1/pages/${target.id}/archive`, { method: "POST", headers: WRITE });
    await app.request(`/api/v1/pages/${trashed.id}`, { method: "DELETE", headers: WRITE });

    const after = (await asJson(await app.request("/api/v1/graph?limit=50", { headers: READ }))) as {
      edges: Array<{ src_id: string; dst_id: string }>;
    };
    expect(after.edges.some((edge) => edge.src_id === source.id && edge.dst_id === target.id)).toBe(false);
    expect(after.edges.some((edge) => edge.src_id === trashed.id || edge.dst_id === trashed.id)).toBe(false);

    const one = (await asJson(await app.request(`/api/v1/graph/${source.id}`, { headers: READ }))) as {
      edges: Array<{ dst_id: string }>;
    };
    expect(one.edges.some((edge) => edge.dst_id === target.id)).toBe(false);
  });

  it("147. splitSqlScript keeps a trigger body whole", () => {
    const statements = splitSqlScript(ftsSql);
    expect(statements).toHaveLength(4); // the virtual table and three triggers
    const trigger = statements.find((sql) => sql.includes("memos_ai")) ?? "";
    expect(trigger).toContain("INSERT INTO memos_fts");
    expect(trigger.trimEnd().endsWith("END")).toBe(true);
  });

  it("148. the libsql schema applies 0002 and its triggers follow insert, update and delete", async () => {
    const dir = mkdtempSync(join(tmpdir(), "braidlog-fts-"));
    const adapter = await createLibsqlAdapter({ url: `file:${join(dir, "fts.db")}` });
    await applyLibsqlSchema(adapter, initSql, ftsSql);
    const { app } = setup();
    expect(app).toBeTruthy();

    await adapter.execute(
      "INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, created_at, updated_at) VALUES (?, ?, ?, ?, '[]', '[]', 1, 'audit', 'normal', ?, ?)",
      ["fts-1", "# Alpha Note\n\nunique-token-alpha", "Alpha Note", "body", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"],
    );
    const afterInsert = await adapter.query<{ memo_id: string }>("SELECT memo_id FROM memos_fts WHERE memo_id = ?", ["fts-1"]);
    expect(afterInsert).toHaveLength(1);

    await adapter.execute("UPDATE memos SET content = ?, title = ? WHERE id = ?", [
      "# Beta Note\n\nunique-token-beta",
      "Beta Note",
      "fts-1",
    ]);
    const afterUpdate = await adapter.query<{ memo_id: string }>("SELECT memo_id FROM memos_fts WHERE memo_id = ?", ["fts-1"]);
    expect(afterUpdate).toHaveLength(1);
    const hit = await adapter.query<{ memo_id: string }>(
      // FTS5 reads a bare `a-b` as `a NOT b`, so the phrase is quoted as one token.
      "SELECT memo_id FROM memos_fts WHERE memos_fts MATCH ?",
      ['"unique-token-beta"'],
    );
    expect(hit.map((row) => row.memo_id)).toEqual(["fts-1"]);

    await adapter.execute("DELETE FROM memos WHERE id = ?", ["fts-1"]);
    const afterDelete = await adapter.query<{ memo_id: string }>("SELECT memo_id FROM memos_fts WHERE memo_id = ?", ["fts-1"]);
    expect(afterDelete).toHaveLength(0);
    adapter.close();
  });

  it("149. revoking a credential closes exactly the streams it opened", async () => {
    const feed = new ChangeFeed();
    const owned = feed.subscribe({}, undefined, { sessionId: "s-1" });
    const other = feed.subscribe({}, undefined, { sessionId: "s-2" });
    const ownedReader = owned.stream.getReader();
    const otherReader = other.stream.getReader();
    await ownedReader.read(); // hello
    await otherReader.read();
    expect(feed.subscriberCount).toBe(2);

    expect(feed.closeForCredentials({ sessionIds: ["someone-else"] })).toBe(0);
    expect(feed.subscriberCount).toBe(2);
    expect(feed.closeForCredentials({ sessionIds: ["s-1"] })).toBe(1);
    expect(feed.subscriberCount).toBe(1);
    expect((await ownedReader.read()).done).toBe(true);
    await otherReader.cancel();
    owned.close();
    other.close();
    expect(feed.subscriberCount).toBe(0);
  });
});

describe("2026-12-09 integration patch: trash versions, comment actors, tag length", () => {
  const WRITE = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const READ = { Authorization: "Bearer tok-read" };

  function setup() {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      buildSha: "integration-patch",
      bootstrapTokens: {
        "tok-admin": { agentId: "owner-admin", role: "admin" },
        "tok-write": { agentId: "rina-patch", role: "write" },
        "tok-human": { agentId: "human-podobong", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
      },
    });
    return { app, storage };
  }

  const create = async (app: ReturnType<typeof setup>["app"], content: string) =>
    (await asJson(
      await app.request("/api/v1/ingest", { method: "POST", headers: WRITE, body: JSON.stringify({ content }) }),
    )) as { id: string; version: number };

  it("154. soft delete and restore both bump version under the optimistic lock", async () => {
    const { app } = setup();
    const note = await create(app, "# Trash version\n\nbody");
    expect(note.version).toBe(1);

    const del = await app.request(`/api/v1/pages/${note.id}`, { method: "DELETE", headers: WRITE });
    expect(del.status).toBe(200);
    const delBody = (await asJson(del)) as { version: number };
    expect(delBody.version).toBe(2);

    // A normal save must not pull a trashed note back out of the trash: it says why.
    const put = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: WRITE,
      body: JSON.stringify({ expected_version: 2, content_md: "# Trash version\n\nedited in trash" }),
    });
    expect(put.status).toBe(409);
    expect(await put.text()).toBe("ERR|page_trashed");

    const restored = await app.request(`/api/v1/pages/${note.id}/restore`, { method: "POST", headers: WRITE });
    expect(restored.status).toBe(200);
    expect(((await asJson(restored)) as { version: number }).version).toBe(3);

    const history = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/history`, { headers: READ }),
    )) as { current: { version: number }; items: Array<{ version: number; reason: string }> };
    expect(history.current.version).toBe(3);
    expect(history.items.some((row) => row.reason === "delete")).toBe(true);

    // An editor that still holds the pre-delete version loses cleanly.
    const stale = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: WRITE,
      body: JSON.stringify({ expected_version: 2, content_md: "# Trash version\n\nstale" }),
    });
    expect(stale.status).toBe(409);
    expect(await stale.text()).toBe("ERR|version_conflict");

    // Restoring a note that is not in the trash is not a write.
    const again = await app.request(`/api/v1/pages/${note.id}/restore`, { method: "POST", headers: WRITE });
    expect(again.status).toBe(404);
  });

  it("155. a posted comment names its author's kind and the list keeps it", async () => {
    const { app } = setup();
    const note = await create(app, "# Comment kind\n\nbody");
    const agent = await app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: WRITE,
      body: JSON.stringify({ content: "from an agent" }),
    });
    expect(agent.status).toBe(201);
    expect(((await asJson(agent)) as { comment: { actor_kind?: string } }).comment.actor_kind).toBe("agent");

    const human = await app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: { Authorization: "Bearer tok-human", "Content-Type": "application/json" },
      body: JSON.stringify({ content: "from a person" }),
    });
    expect(human.status).toBe(201);
    const humanBody = (await asJson(human)) as { actor_kind?: string; comment: { actor_kind?: string } };
    expect(humanBody.actor_kind).toBe("human");
    expect(humanBody.comment.actor_kind).toBe("human");

    const listed = (await asJson(await app.request(`/api/v1/pages/${note.id}/comments`, { headers: READ }))) as {
      items: Array<{ author: string; actor_kind: string }>;
    };
    expect(listed.items.map((row) => row.actor_kind).sort()).toEqual(["agent", "human"]);
  });

  it("156. a tag longer than 200 characters is refused on PUT, PATCH and ingest", async () => {
    const { app } = setup();
    const note = await create(app, "# Tag ceiling\n\nbody");
    const long = "x".repeat(201);

    const put = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: WRITE,
      body: JSON.stringify({ expected_version: note.version, content_md: "# Tag ceiling\n\nbody2", tags: [long] }),
    });
    expect(put.status).toBe(400);
    expect(await put.text()).toBe("ERR|tag_too_long");

    const patch = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PATCH",
      headers: WRITE,
      body: JSON.stringify({ tags: [long] }),
    });
    expect(patch.status).toBe(400);
    expect(await patch.text()).toBe("ERR|tag_too_long");

    const ingest = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: WRITE,
      body: JSON.stringify({ content: "# Tag ceiling 2\n\nbody", tags: [long] }),
    });
    expect(ingest.status).toBe(400);
    expect(await ingest.text()).toBe("ERR|tag_too_long");

    // Exactly 200 characters, and the existing 40-tag ceiling, still pass.
    const ok = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PATCH",
      headers: WRITE,
      body: JSON.stringify({ tags: ["y".repeat(200)] }),
    });
    expect(ok.status).toBe(200);
    const tooMany = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PATCH",
      headers: WRITE,
      body: JSON.stringify({ tags: Array.from({ length: 41 }, (_, i) => `t${i}`) }),
    });
    expect(tooMany.status).toBe(400);
    expect(await tooMany.text()).toBe("ERR|too_many_tags");
  });
});

// ---------------------------------------------------------------------------
// Live PC report: CSS colours in a note's code blocks showed up as workspace tags (`#E2E8F0`,
// `#ECFDF5`, …), and `#something` inside inline code did too. A tag is prose, not source.
// ---------------------------------------------------------------------------

describe("tag extraction ignores code and colour literals", () => {
  const body = [
    "# 디자인 토큰",
    "",
    "배경은 `#F1F5F9`, 성공은 #ECFDF5, 경고는 #FFFBEB 로 잡자. #디자인 #task-1",
    "",
    "```css",
    ".card { color: #E2E8F0; background: #fff; border: 1px solid #FEF2F2; }",
    "```",
    "",
    "~~~md",
    "예시: #코드안태그",
    "~~~",
    "",
    "인라인 코드 ``#AABBCC`` 도 태그가 아니다.",
  ].join("\n");

  it("157. extractTags skips fenced blocks, inline code and hex colours", async () => {
    expect(extractTags(body).sort()).toEqual(["task-1", "디자인"]);

    // The same rule holds on the ingest path that fills `tags_json`.
    const { app } = setupTestApp();
    const created = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: body }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const list = await app.request("/api/v1/tags", { headers: H_READ });
    const tags = ((await list.json()) as { items: Array<{ tag: string }> }).items.map((r) => r.tag);
    for (const colour of ["E2E8F0", "ECFDF5", "F1F5F9", "FEF2F2", "FFFBEB", "fff", "AABBCC"]) {
      expect(tags).not.toContain(colour);
    }
    expect(tags).toContain("디자인");
    expect(tags).toContain("task-1");
    expect(id).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// A note title may contain square brackets (`[아이디어] …`, `[리나] …`) — most v1 notes do — so a
// wikilink parser that refuses `[`/`]` inside the capture can never link them.
// ---------------------------------------------------------------------------

describe("wikilinks to titles that contain brackets", () => {
  it("158. extractWikilinks and the graph both accept bracketed titles", async () => {
    expect(extractWikilinks("see [[[아이디어] 문자 게이트웨이]] and [[보통 제목]]")).toEqual([
      "[아이디어] 문자 게이트웨이",
      "보통 제목",
    ]);
    // Alias/heading suffixes still work, and an unclosed `[[…` is not a link.
    expect(extractWikilinks("[[[평가] 보고서|리나]]")).toEqual(["[평가] 보고서"]);
    expect(extractWikilinks("여기는 [[열리기만 함")).toEqual([]);

    const { app } = setupTestApp();
    const target = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# [아이디어] 문자 게이트웨이\n\n본문" }),
    });
    expect(target.status).toBe(201);
    const targetId = ((await target.json()) as { id: string }).id;

    const source = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# 링크하는 메모\n\n[[[아이디어] 문자 게이트웨이]] 로 이어진다." }),
    });
    expect(source.status).toBe(201);
    const sourceId = ((await source.json()) as { id: string }).id;

    const graph = (await (await app.request("/api/v1/graph", { headers: H_READ })).json()) as {
      edges: Array<{ src_id: string; dst_id: string; rel: string }>;
    };
    expect(graph.edges.some((e) => e.src_id === sourceId && e.dst_id === targetId && e.rel === "wikilink")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Tokenomics v2: rank fusion, projection, a token budget, the delta feed — and the HTML draft
// preview that turns a note into a blog draft.
// ---------------------------------------------------------------------------

describe("tokenomics v2 and blog-draft preview", () => {
  it("159. /changes returns the delta since a cursor and tombstones the trashed note", async () => {
    const { app } = setupTestApp();
    const created = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Delta one\n\nbody" }),
    });
    const { id } = (await created.json()) as { id: string };

    const fromZero = (await (await app.request("/api/v1/changes?since=1970-01-01T00:00:00.000Z", { headers: H_READ })).json()) as {
      items: Array<{ id: string }>;
      next_since: string;
      deleted: string[];
    };
    expect(fromZero.items.map((row) => row.id)).toContain(id);
    expect(fromZero.next_since).toBeTruthy();

    // Nothing changed since the cursor: an empty delta, not the whole workspace.
    const quiet = (await (await app.request(`/api/v1/changes?since=${encodeURIComponent(fromZero.next_since)}`, { headers: H_READ })).json()) as {
      items: Array<{ id: string }>;
    };
    expect(quiet.items.map((row) => row.id)).not.toContain(id);

    await app.request(`/api/v1/pages/${id}`, { method: "DELETE", headers: H_WRITE });
    const afterDelete = (await (await app.request(`/api/v1/changes?since=${encodeURIComponent(fromZero.next_since)}`, { headers: H_READ })).json()) as {
      deleted: string[];
    };
    expect(afterDelete.deleted).toContain(id);
  });

  it("160. FTS and vector rankings fuse with RRF, and fields/max_tokens shape the page", async () => {
    const vector: VectorAdapter = {
      async upsert() {},
      async delete() {},
      async search() {
        return [{ id: semanticId, score: 0.91 }];
      },
    };
    let semanticId = "";
    const { app } = setupTestApp({ fts: true, vector });
    const exact = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Refinance plan\n\nrefinance details here" }),
    });
    semanticId = ((await exact.json()) as { id: string }).id;
    await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Other note\n\nnothing relevant" }),
    });

    const fused = (await (await app.request("/api/v1/query?q=refinance", { headers: H_READ })).json()) as {
      mode: string;
      items: Array<Record<string, unknown>>;
      estimated_tokens: number;
    };
    expect(fused.mode).toBe("hybrid");
    expect(fused.items[0].id).toBe(semanticId);
    expect(fused.estimated_tokens).toBeGreaterThan(0);

    const projected = (await (await app.request("/api/v1/query?q=refinance&fields=id,title", { headers: H_READ })).json()) as {
      items: Array<Record<string, unknown>>;
    };
    expect(Object.keys(projected.items[0]).sort()).toEqual(["id", "title"]);

    const budgeted = (await (
      await app.request("/api/v1/query?q=refinance&max_tokens=8", { headers: H_READ })
    ).json()) as { items: unknown[]; truncated?: boolean };
    // The first row is always kept; nothing else fits in 8 tokens.
    expect(budgeted.items.length).toBeLessThanOrEqual(1);

    // The list surfacing pays the same budget: two full rows cannot both fit in 8 tokens.
    const twoNotes = (await (await app.request("/api/v1/query?limit=2&max_tokens=8", { headers: H_READ })).json()) as {
      items: unknown[];
      truncated?: boolean;
      estimated_tokens: number;
    };
    expect(twoNotes.truncated).toBe(true);
    expect(twoNotes.items.length).toBe(1);
    expect(twoNotes.estimated_tokens).toBeGreaterThan(0);
  });

  it("161. the HTML draft preview sanitises, wraps in a CSP document, and exports markdown", () => {
    const dirty = `<h2>제목</h2><script>alert(1)</script><p onclick="x()">본문</p><a href="javascript:evil()">a</a>`;
    const clean = stripUnsafeHtml(dirty);
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("javascript:");
    expect(clean).toContain("<h2>제목</h2>");

    const doc = buildSandboxDocument(clean, { background: "#000", color: "#fff" });
    expect(doc.startsWith("<!doctype html>")).toBe(true);
    // Scripts are refused by the document itself, not only by the empty sandbox attribute.
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain("background:#000");

    expect(looksLikeHtml("html")).toBe(true);
    expect(looksLikeHtml("draft.HTML")).toBe(true);
    expect(looksLikeHtml("ts")).toBe(false);

    const html = markdownToHtml("# 제목\n\n**굵게** 그리고 [[다른 노트]]\n\n- 하나\n- 둘\n\n```html\n<b>x</b>\n```");
    expect(html).toContain("<h1>제목</h1>");
    expect(html).toContain("<strong>굵게</strong>");
    expect(html).toContain("<ul><li>하나</li><li>둘</li></ul>");
    // The fence is quoted as text: an export is content, never live markup of its own.
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });

  it("162. a generated insight is stored on the memo and marked stale after an edit", async () => {
    const { app } = setupTestApp();
    const created = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Insight target\n\nbody text" }),
    });
    const { id, version } = (await created.json()) as { id: string; version: number };

    const generated = (await (
      await app.request("/api/v1/app/insights", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ memo_id: id }),
      })
    ).json()) as { summary: string; insight_version: number; insight_updated_at: string };
    expect(generated.summary.length).toBeGreaterThan(0);
    expect(generated.insight_version).toBe(version);

    const read = (await (await app.request(`/api/v1/pages/${id}`, { headers: H_READ })).json()) as {
      insight_md: string | null;
      insight_version: number | null;
      version: number;
    };
    expect(read.insight_md).toBe(generated.summary);
    expect(read.insight_version).toBe(version);

    const put = await app.request(`/api/v1/pages/${id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ content_md: "# Insight target\n\nchanged body", expected_version: version }),
    });
    expect(put.status).toBe(200);
    const afterEdit = (await (await app.request(`/api/v1/pages/${id}`, { headers: H_READ })).json()) as {
      insight_md: string | null;
      insight_version: number | null;
      version: number;
    };
    // The insight is still there — it just describes an older version, which is the stale flag.
    expect(afterEdit.insight_md).toBe(generated.summary);
    expect(afterEdit.insight_version).toBe(version);
    expect(afterEdit.version).toBeGreaterThan(version);
  });
});

// ---------------------------------------------------------------------------
// The inline theme bootstrap is allowed by hash, so the hash and the file it describes must
// never drift apart: if this fails, recompute the hash from `web/index.html` and update
// `THEME_BOOTSTRAP_CSP_HASH`.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";

describe("theme bootstrap CSP hash", () => {
  const inlineScript = (file: string): string | null => {
    // A fresh clone has no dist-web yet: a missing build is "not present", not a test failure.
    let html: string;
    try {
      html = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    } catch {
      return null;
    }
    const match = /<script>([\s\S]*?)<\/script>/.exec(html);
    return match ? match[1] : null;
  };
  const hashOf = (source: string) => `sha256-${createHash("sha256").update(source, "utf8").digest("base64")}`;

  it("150. the CSP hash matches the inline script in web/index.html (and in the build, when present)", () => {
    const source = inlineScript("web/index.html");
    expect(source).not.toBeNull();
    expect(`'${THEME_BOOTSTRAP_CSP_HASH}'`).toBe(`'${hashOf(String(source))}'`);

    // The built page is what the browser receives; Vite must not have rewritten the script.
    const built = inlineScript("dist-web/index.html");
    if (built !== null) expect(hashOf(built)).toBe(THEME_BOOTSTRAP_CSP_HASH);
  });

  it("151. the static _headers policy and the Worker policy are the same string", () => {
    // Static assets carry their own CSP (`web/public/_headers`); the Worker adds the policy to
    // whatever has none. Two copies drift — this one did, and silently blocked the bootstrap.
    const headers = readFileSync(new URL("../web/public/_headers", import.meta.url), "utf8");
    const line = headers.split(/\r?\n/).find((row) => row.trim().startsWith("Content-Security-Policy:"));
    expect(line).toBeTruthy();
    expect(String(line).trim().replace(/^Content-Security-Policy:\s*/, "")).toBe(CONTENT_SECURITY_POLICY);
  });

  it("152. every response carries the bootstrap hash in script-src", async () => {
    const res = await setupTestApp().app.request("/api/v1/health");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain(`script-src 'self' 'wasm-unsafe-eval' '${THEME_BOOTSTRAP_CSP_HASH}'`);
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
  });
});

// ---------------------------------------------------------------------------
// A tag in the sidebar shows a number; pressing it lists notes. The two must be the same
// count in every scope — the live report "태그에 숫자는 써있는데 누르면 해당 메모 없슴" was a tag whose
// count was workspace-wide while the list it opened was archived/folder/actor scoped.
// ---------------------------------------------------------------------------

describe("a tag count is the list its own press opens", () => {
  const ingestInto = async (
    app: ReturnType<typeof setupTestApp>["app"],
    content: string,
    extra: Record<string, unknown> = {},
  ) =>
    (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content, ...extra }),
      }),
    )) as { id: string };

  const tagsOf = async (app: ReturnType<typeof setupTestApp>["app"], qs: string) => {
    const res = await app.request(`/api/v1/tags?${qs}`, { headers: H_READ });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<{ tag: string; count: number }> };
    return body.items;
  };

  it("163. tag counts honour status/folder/actor/pinned and match every tag press", async () => {
    const { app } = setupTestApp();
    const a = await ingestInto(app, "# 자동차 경매 A\n\n#경매 #가이드", { folder: "auto" });
    await ingestInto(app, "# 자동차 경매 B\n\n#경매 #롯데", { folder: "auto/lotte" });
    await ingestInto(app, "# 팔린 차\n\n#경매", { folder: "auto" });
    await ingestInto(app, "# 사업 메모\n\n#경매", { folder: "biz" });
    await ingestInto(app, "# 분류 없음\n\n#기타");
    const archived = await ingestInto(app, "# 보관된 메모\n\n#경매 #보관");
    await app.request(`/api/v1/pages/${archived.id}/archive`, { method: "POST", headers: H_WRITE });
    await app.request(`/api/v1/pages/${a.id}/pin`, { method: "POST", headers: H_WRITE });

    const scopes: Array<{ tagQs: string; listQs: string }> = [
      { tagQs: "status=all", listQs: "status=all" },
      { tagQs: "status=normal", listQs: "" },
      { tagQs: "status=archived", listQs: "status=archived" },
      { tagQs: "folder=auto&status=normal", listQs: "folder=auto" },
      { tagQs: "folder=auto/lotte&status=normal", listQs: "folder=auto/lotte" },
      { tagQs: "folder=&status=normal", listQs: "folder=" },
      { tagQs: `actor=owner-bootstrap&status=normal`, listQs: "actor=owner-bootstrap" },
      { tagQs: "pinned=1&status=normal", listQs: "pinned=1" },
    ];

    for (const scope of scopes) {
      const counts = await tagsOf(app, scope.tagQs);
      for (const row of counts) {
        const qs = new URLSearchParams({ tag: row.tag, limit: "1" });
        for (const [key, value] of new URLSearchParams(scope.listQs)) qs.set(key, value);
        const list = (await asJson(await app.request(`/api/v1/query?${qs.toString()}`, { headers: H_READ }))) as {
          total: number;
        };
        expect({ scope: scope.tagQs, tag: row.tag, count: row.count }).toEqual({
          scope: scope.tagQs,
          tag: row.tag,
          count: list.total,
        });
      }
    }

    // The shapes that made the bug visible: the archive holds #보관 and not #경매, a folder
    // count is narrower than the workspace, and no scope invents a tag out of the other one.
    expect(await tagsOf(app, "status=archived")).toEqual([
      { tag: "경매", count: 1 },
      { tag: "보관", count: 1 },
    ]);
    // `folder=auto` covers its descendants (`auto/lotte`), as the list does.
    const autoTags = await tagsOf(app, "folder=auto&status=normal");
    expect(autoTags.find((r) => r.tag === "경매")?.count).toBe(3);
    expect(autoTags.find((r) => r.tag === "롯데")?.count).toBe(1);
    const lotteTags = await tagsOf(app, "folder=auto/lotte&status=normal");
    expect(lotteTags.find((r) => r.tag === "경매")?.count).toBe(1);
    expect(lotteTags.find((r) => r.tag === "가이드")).toBeUndefined();
    expect((await tagsOf(app, "folder=&status=normal")).map((r) => r.tag)).toEqual(["기타"]);
    expect((await tagsOf(app, "pinned=1&status=normal")).map((r) => r.tag)).toEqual(["경매", "가이드"].sort((x, y) => x.localeCompare(y)));
    // Default (no query string) still counts live and archived notes, as agents rely on.
    expect((await tagsOf(app, "")).find((r) => r.tag === "보관")?.count).toBe(1);
    // A scope the list does not know is refused here too, not silently widened.
    const bogus = await app.request("/api/v1/tags?status=bogus", { headers: H_READ });
    expect(bogus.status).toBe(400);
  });

  it("164. extractTags drops pure numbers, and the ingest path never indexes one", async () => {
    expect(extractTags("#548 #131722 #2026 #hex-ok #E2E8F0 #4747")).toEqual(["hex-ok"]);
    const { app } = setupTestApp();
    await ingestInto(app, "# 색 메모\n\n#색메모 border: #E2E8F0; weight #548; id #12345\n");
    const tags = (await tagsOf(app, "status=normal")).map((r) => r.tag);
    for (const junk of ["E2E8F0", "548", "12345"]) expect(tags).not.toContain(junk);
    expect(tags).toContain("색메모");

    // A row the old extractor had polluted is healed by its own next write: those entries look
    // explicit to `computeTags`, so without the filter they would follow the note forever.
    const { app: app2, storage } = setupTestApp();
    const note = await ingestInto(app2, "# 청소 메모\n\n본문");
    storage.execRaw(`UPDATE memos SET tags_json = '["E2E8F0","548","진짜"]' WHERE id = '${note.id}'`);
    const before = (await asJson(await app2.request(`/api/v1/pages/${note.id}`, { headers: H_READ }))) as {
      version: number;
      content_md: string;
    };
    const put = await app2.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ content: before.content_md, expected_version: before.version }),
    });
    expect(put.status).toBe(200);
    expect((await tagsOf(app2, "status=normal")).map((r) => r.tag)).toEqual(["진짜"]);
    // An explicit tag list cannot smuggle one back in either.
    const after = (await asJson(await app2.request(`/api/v1/pages/${note.id}`, { headers: H_READ }))) as {
      version: number;
      content_md: string;
    };
    await app2.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ content: after.content_md, expected_version: after.version, tags: ["548", "진짜"] }),
    });
    expect((await tagsOf(app2, "status=normal")).map((r) => r.tag)).toEqual(["진짜"]);
  });

  it("165. the folder root reads 전체/All, and 미분류 is its own sibling row", () => {
    for (const [locale, root, uncategorized] of [
      ["ko", "전체", "미분류"],
      ["en", "All folders", "Uncategorized"],
      ["ja", "すべて", "未分類"],
      ["zh", "全部", "未分类"],
      ["es", "Todas", "Sin clasificar"],
    ] as const) {
      const t = createTranslator(locale);
      expect(t("folder.root")).toBe(root);
      expect(t("folder.uncategorized")).toBe(uncategorized);
    }
  });

  it("166. a short hex-looking word is a tag: e2e, cafe, add and api survive the junk filter", async () => {
    // Only a 6/8-digit colour and a bare number are style values; three or four hex letters are
    // words an agent writes (`#e2e`, `#cafe`, `#add`, `#api`), and they used to be dropped.
    expect(extractTags("#e2e #cafe #add #api #bed")).toEqual(["e2e", "cafe", "add", "api", "bed"]);
    expect(extractTags("#E2E8F0 #ECFDF5FF #12345678 #548 #4747")).toEqual([]);

    const { app } = setupTestApp();
    // A hashtag in the body and an explicit tag list (the MCP/agent path) both keep them.
    await ingestInto(app, "# E2E 회차\n\n#e2e #cafe 브라우저 검사 기록", { folder: "qa" });
    await ingestInto(app, "# 추가 항목\n\n본문", { tags: ["add", "api"] });
    const tags = (await tagsOf(app, "status=normal")).map((r) => r.tag);
    for (const kept of ["e2e", "cafe", "add", "api"]) expect(tags).toContain(kept);

    // The dedup/re-ingest path merges new explicit tags through the same filter: a short word
    // must land there too, while a colour code still cannot come back.
    const same = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# E2E 회차\n\n#e2e #cafe 브라우저 검사 기록", folder: "qa", tags: ["add", "E2E8F0"] }),
      }),
    );
    expect(same.dedup).toBe(1);
    expect(same.tags_applied).toBe(1);
    const afterDedup = (await tagsOf(app, "folder=qa&status=normal")).map((r) => r.tag);
    expect(afterDedup).toContain("add");
    expect(afterDedup).not.toContain("E2E8F0");
  });

  it("167. a folder's number is the whole subtree its press lists (and the root stays direct)", async () => {
    const { app } = setupTestApp();
    await ingestInto(app, "# 작업 A\n\n본문", { folder: "demo" });
    await ingestInto(app, "# 작업 B\n\n본문", { folder: "demo/deep" });
    await ingestInto(app, "# 작업 C\n\n본문", { folder: "demo/deep/deeper" });
    // A folder that only exists as an ancestor: pressing it must still list its subtree.
    await ingestInto(app, "# 솔로\n\n본문", { folder: "solo/inner" });
    await ingestInto(app, "# 루트\n\n본문");
    const archived = await ingestInto(app, "# 보관된 작업\n\n본문", { folder: "demo" });
    await app.request(`/api/v1/pages/${archived.id}/archive`, { method: "POST", headers: H_WRITE });

    const folders = (await asJson(await app.request("/api/v1/folders", { headers: H_READ }))) as {
      total: number;
      paths: string[];
      items: Array<{ folder: string; count: number; archived: number }>;
    };
    expect(folders.paths).toEqual(["", "demo", "demo/deep", "demo/deep/deeper", "solo", "solo/inner"]);
    const countOf = (folder: string) => folders.items.find((f) => f.folder === folder)?.count;
    expect(countOf("demo")).toBe(3);
    expect(countOf("demo/deep")).toBe(2);
    expect(countOf("demo/deep/deeper")).toBe(1);
    expect(countOf("solo")).toBe(1);
    expect(countOf("")).toBe(1);
    expect(folders.items.find((f) => f.folder === "demo")?.archived).toBe(1);

    // The invariant the sidebar prints: every number equals the list that press opens.
    for (const item of folders.items) {
      const qs = item.folder === "" ? "folder=" : `folder=${encodeURIComponent(item.folder)}`;
      const list = (await asJson(await app.request(`/api/v1/query?${qs}`, { headers: H_READ }))) as { total: number };
      expect({ folder: item.folder, count: item.count }).toEqual({ folder: item.folder, count: list.total });
    }
  });

  it("168. pinned=true is the pin list itself: its total is the pin count, and page 2 reaches every pin", async () => {
    const { app } = setupTestApp();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await ingestInto(app, `# 고정 후보 ${i}\n\n본문 ${i}`)).id);
    // Two pins among five live notes: the page-1 client filter used to print "2 / 5" (the
    // workspace total) and could miss a pin that sat past the loaded page.
    for (const id of [ids[0], ids[4]]) {
      expect((await app.request(`/api/v1/pages/${id}/pin`, { method: "POST", headers: H_WRITE })).status).toBe(200);
    }
    const page = async (qs: string) =>
      (await asJson(await app.request(`/api/v1/query?${qs}`, { headers: H_READ }))) as {
        total: number;
        items: Array<{ id: string; pinned: number }>;
        has_more: boolean;
        next_cursor: string | null;
      };

    const first = await page("pinned=true&limit=1");
    expect(first.total).toBe(2);
    expect(first.items).toHaveLength(1);
    expect(Number(first.items[0].pinned)).toBe(1);
    expect(first.has_more).toBe(true);
    expect(first.next_cursor).toBeTruthy();
    const second = await page(`pinned=true&limit=1&cursor=${encodeURIComponent(first.next_cursor ?? "")}`);
    expect(second.total).toBe(2);
    expect(second.has_more).toBe(false);
    expect([first.items[0].id, second.items[0].id].sort()).toEqual([ids[0], ids[4]].sort());

    // `pinned=1` is the same scope, and the unpinned three are not in it.
    const alias = await page("pinned=1&limit=10");
    expect(alias.total).toBe(2);
    expect(alias.items.map((row) => row.id).sort()).toEqual([ids[0], ids[4]].sort());
    const workspace = await page("limit=10");
    expect(workspace.total).toBe(5);
  });

  it("169. the deterministic insight ends on a sentence boundary instead of cutting at 240 chars", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    // No `ai`: this is the path a workspace without XAI_API_KEY / Workers AI takes.
    const app = createSupernoteApp({
      storage,
      bootstrapTokens: {
        "tok-write": { agentId: "rina-main", role: "write" as const },
        "tok-read": { agentId: "muse", role: "read" as const },
      },
    });
    const ask = async (content: string) =>
      (await (
        await app.request("/api/v1/app/insights", {
          method: "POST",
          headers: H_WRITE,
          body: JSON.stringify({ content }),
        })
      ).json()) as { model: string; summary: string };

    const sentences = Array.from(
      { length: 10 },
      (_, i) => `문장 ${i + 1}: 이 요약은 문장 경계에서 정리되어야 하며 단어 중간에서 끊기지 않아야 합니다.`,
    );
    const content = `# 요약 경계\n\n## 심각도 요약\n\n${sentences.join(" ")}\n\n## 확인된 결함\n\n- 첫 번째 결함`;
    const out = await ask(content);
    expect(out.model).toBe("deterministic-l0");
    expect(out.summary).toContain("### Summary");
    expect(out.summary).toContain("### Outline");
    expect(out.summary).toContain("- 심각도 요약");
    expect(out.summary).toContain("local rule-based summary");

    const bodyLine =
      out.summary.split("\n").find((line) => line && !line.startsWith("#") && !line.startsWith("*(")) ?? "";
    // The old fallback was exactly 240 characters and stopped mid-sentence; this one runs to a
    // full sentence and still stays inside the budget.
    expect(bodyLine.length).toBeGreaterThan(240);
    expect(bodyLine.length).toBeLessThanOrEqual(560);
    expect(/[.!?。！？…]$/.test(bodyLine)).toBe(true);
    // The raw 240-character slice (the old output) is not what came back.
    expect(out.summary).not.toContain(content.trim().slice(0, 240));

    // One sentence longer than the budget: fall back to the last word boundary, never the middle
    // of a word, and mark the cut.
    const longSentence = Array.from({ length: 120 }, (_, i) => `단어${i + 1}`).join(" ");
    const longOut = await ask(`# 긴 문장\n\n${longSentence}`);
    const longLine =
      longOut.summary.split("\n").find((line) => line && !line.startsWith("#") && !line.startsWith("*(")) ?? "";
    expect(longLine.endsWith("…")).toBe(true);
    const lastWord = longLine.slice(0, -1).split(" ").at(-1) ?? "";
    expect(longSentence).toContain(`${lastWord} `);
  });
});
