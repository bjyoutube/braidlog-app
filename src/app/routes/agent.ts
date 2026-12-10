// Agent-facing surfaces: the guide, byte telemetry, insights and the MCP endpoint.
import { AGENT_GUIDE } from "../constants.js";
import { errText } from "../errors.js";
import { readTextWithLimit } from "../http/body.js";
import { buildLocalInsight, extractHeadingsL1, extractSummaryL0, extractTags, extractTitle, sha256Hex, stripFrontmatter } from "../../lib/note-utils.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

/**
 * MCP behaviour hints (MCP 2025-03-26, `Tool.annotations`). All four are declared on every tool,
 * explicitly, so a client can decide what to ask before it runs anything and never has to guess
 * from the name.
 *
 * `ingest_note` is `idempotentHint: true` because it is not a plain create: the note is keyed by
 * `sha256(content)` in `ingest_hash`, so the same content answers with the note that already
 * exists (`dedup: 1`, trashed notes restored) instead of adding a second one. Repeating the call
 * therefore leaves the workspace as it was.
 */
const MCP_TOOLS = [
  {
    name: "query_notes",
    description: "Search notes with L0 summaries (q is required; optional limit 1..50)",
    inputSchema: { type: "object", properties: { q: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["q"] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "read_note",
    description: "Read note by ID",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "ingest_note",
    description: "Create note",
    inputSchema: { type: "object", properties: { content: { type: "string" } }, required: ["content"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
] as const;

export function registerAgentGuideRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {

    // 2. Agent Guide
    app.get(`${prefix}/agent/guide`, (c) => c.text(AGENT_GUIDE));
}

export function registerAgentStatsRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate, demoPrivateReadDenied } = ctx;

    // 10. Agent Stats (Tokenomics telemetry)
    app.get(`${prefix}/agent/stats`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) {
        if (deps.readOnlyDemo) return c.text(errText("forbidden", 403).body, 403);
        return authErr;
      }
      const denied = demoPrivateReadDenied(c, c.get("auth"));
      if (denied) return denied;
      const rows = await deps.storage.query(
        `SELECT agent_id, COUNT(*) AS calls, SUM(req_bytes) AS req_bytes, SUM(res_bytes) AS res_bytes
         FROM agent_api_stats GROUP BY agent_id ORDER BY calls DESC`,
      );
      return c.json({ ok: true, agents: rows });
    });

}

export function registerInsightRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, ensureInsightColumns, authenticate } = ctx;

    // 13. Insights (Grok XAI_API_KEY first, fallback AI / deterministic summary)
    app.post(`${prefix}/app/insights`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const body = (await c.req.json().catch(() => null)) as
        | { content?: string; prompt?: string; memo_id?: string }
        | null;
      // Either an explicit body or a note id. With a memo id the content and the version it was
      // generated from are read here, so the stored insight can say exactly what it summarises.
      const target = (body?.memo_id ?? "").trim();
      let content = body?.content?.trim() ?? "";
      let memoId: string | null = null;
      let baseVersion: number | null = null;
      if (target) {
        const row = await deps.storage.first<{ id: string; content: string; version: number; status: string }>(
          "SELECT id, content, version, status FROM memos WHERE id = ?",
          [target],
        );
        if (!row || row.status === "trashed") return c.text(errText("page_not_found", 404).body, 404);
        memoId = row.id;
        baseVersion = row.version;
        if (!content) content = row.content;
      }
      if (!content) return c.text(errText("empty_content", 400).body, 400);

      const result = deps.ai
        ? { ...(await deps.ai.summarize(content, body?.prompt)) }
        : { model: "deterministic-l0", summary: buildLocalInsight(content) };
      const summary = String((result as { summary?: unknown }).summary ?? "");
      const generatedAt = new Date().toISOString();

      // Persisting is best-effort: a database that has not run migration 0007 still answers with
      // the insight, and the reader simply does not get it back on the next open.
      if (memoId) {
        const write = () =>
          deps.storage.execute(
            "UPDATE memos SET insight_md = ?, insight_version = ?, insight_updated_at = ? WHERE id = ?",
            [summary, baseVersion, generatedAt, memoId],
          );
        try {
          await write();
        } catch {
          // A D1 database whose migrations were applied without the D1 permission (a deploy-only
          // API token) has no insight columns yet: add them once per isolate, then retry.
          try {
            await ensureInsightColumns();
            await write();
          } catch {
            // still pre-0007: the insight is returned, just not stored
          }
        }
      }
      return c.json({
        ok: true,
        ...result,
        memo_id: memoId,
        insight_version: memoId ? baseVersion : null,
        insight_updated_at: memoId ? generatedAt : null,
      });
    });

}

export function registerMcpRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, safeSyncWikilinkEdges, syncInboundWikilinks, authenticate, emitChange } = ctx;

    // 14. MCP JSON-RPC 2.0
    app.post(`${prefix}/mcp`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      // Audit #1: the same capped reader ingest/import use. A declared Content-Length was the
      // only size check here, so a `Transfer-Encoding: chunked` body was buffered whole by
      // `c.req.text()` before the 1 MiB check ever ran. The stream is now counted as it arrives.
      const readMcp = await readTextWithLimit(c, 1_048_576).catch(() => null);
      if (!readMcp || !readMcp.ok) {
        return c.text("ERR|mcp_payload_too_large", 413);
      }
      const rawMcp = readMcp.text;
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawMcp);
      } catch {
        // K4: an unparseable body is a JSON-RPC Parse error (-32700), distinct from Invalid Request.
        // JSON-RPC over HTTP: the transport succeeded, so the status stays 200 and the
        // error lives in the body (MCP clients read `error.code`, not the HTTP status).
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 200);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, 200);
      }
      const rpc = parsed as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
      const rawId = rpc.id;
      if (rawId !== undefined && rawId !== null && typeof rawId !== "string" && typeof rawId !== "number") {
        return c.json(
          { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request: id must be a string, number or null" } },
          200,
        );
      }
      const rpcId: string | number | null = typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
      // #8: `jsonrpc` is not optional in JSON-RPC 2.0. A request without it (or announcing "1.0")
      // is an Invalid Request — and, like every protocol error, it still answers HTTP 200.
      if (rpc.jsonrpc !== "2.0") {
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32600, message: 'Invalid Request: jsonrpc must be "2.0"' } },
          200,
        );
      }
      if (typeof rpc.method !== "string" || rpc.method.trim() === "") {
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32600, message: "Invalid Request: method must be a non-empty string" } },
          200,
        );
      }
      const method = rpc.method;
      // A request with no id, or a notifications/* method, is a notification: 202 with no body.
      if (rawId === undefined || method.startsWith("notifications/")) {
        return c.body(null, 202);
      }
      // Every JSON-RPC error is delivered with HTTP 200: the call was accepted and the
      // failure is a protocol-level result (`error.code`), never a transport error.
      const rpcError = (code: number, message: string, errCode?: string) =>
        c.json({ jsonrpc: "2.0", id: rpcId, error: { code, message, ...(errCode ? { data: `ERR|${errCode}` } : {}) } }, 200);

      // #11: a storage exception inside a tool must answer `-32603` with the request's own id,
      // not Hono's plain-text 500 — an MCP client only understands the JSON-RPC envelope.
      try {
        if (method === "initialize") {
          // #9: `params` is optional, but when it is present it must be an object. A string or an
          // array is a client bug worth naming (-32602) instead of ignoring until the handshake
          // looks mysteriously broken.
          const initParams = rpc.params;
          if (initParams !== undefined && (initParams === null || typeof initParams !== "object" || Array.isArray(initParams))) {
            return rpcError(-32602, "Invalid params: initialize params must be an object");
          }
          const params = (initParams ?? {}) as Record<string, unknown>;
          if (params.protocolVersion !== undefined && typeof params.protocolVersion !== "string") {
            return rpcError(-32602, "Invalid params: protocolVersion must be a string");
          }
          if (params.clientInfo !== undefined) {
            const info = params.clientInfo;
            if (!info || typeof info !== "object" || Array.isArray(info) || typeof (info as Record<string, unknown>).name !== "string") {
              return rpcError(-32602, "Invalid params: clientInfo must be an object with a name");
            }
          }
          return c.json({
            jsonrpc: "2.0",
            id: rpcId,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "braidlog", version: "2.0.0" },
              capabilities: { tools: {} },
            },
          });
        }
        if (method === "tools/list") {
          return c.json({
            jsonrpc: "2.0",
            id: rpcId,
            result: { tools: MCP_TOOLS },
          });
        }
        if (method === "tools/call") {
          // #10: arguments are validated by type, not by `String(...)` coercion. An object sent as
          // `content` used to become "[object Object]" and create a nonsense note.
          if (rpc.params === undefined || rpc.params === null || typeof rpc.params !== "object" || Array.isArray(rpc.params)) {
            return rpcError(-32602, "Invalid params: tools/call requires an object with name and arguments");
          }
          const params = rpc.params as Record<string, unknown>;
          if (typeof params.name !== "string" || params.name.trim() === "") {
            return rpcError(-32602, "Invalid params: tool name must be a non-empty string");
          }
          const name = params.name;
          if (params.arguments !== undefined && (params.arguments === null || typeof params.arguments !== "object" || Array.isArray(params.arguments))) {
            return rpcError(-32602, "Invalid params: arguments must be an object");
          }
          const args = (params.arguments ?? {}) as Record<string, unknown>;
          if (name === "query_notes") {
            if (typeof args.q !== "string") return rpcError(-32602, "Invalid params: q must be a string", "invalid_query");
            // An empty query used to match everything (`instr(content, '') > 0`), which made a
            // stray tool call dump the whole workspace. It is an invalid argument, not a search.
            const q = args.q.trim();
            if (!q) return rpcError(-32602, "Query must not be empty", "invalid_query");
            if (args.limit !== undefined && typeof args.limit !== "number") {
              return rpcError(-32602, "Invalid params: limit must be a number", "invalid_limit");
            }
            const requested = Number(args.limit ?? 10);
            const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), 50) : 10;
            const rows = await deps.storage.query(
              `SELECT id, title, summary_l0, folder, pinned, version, updated_at
                 FROM memos
                WHERE status = 'normal'
                  AND (instr(lower(content), lower(?)) > 0 OR instr(lower(title), lower(?)) > 0)
                ORDER BY pinned DESC, updated_at DESC
                LIMIT ?`,
              [q, q, limit],
            );
            return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(rows) }] } });
          }
          if (name === "read_note") {
            if (typeof args.id !== "string" || !args.id.trim()) {
              return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
            }
            // R5: archived notes are readable over REST (`GET /pages/:id`), so MCP reads them too;
            // only trash stays out of reach.
            const row = await deps.storage.first(
              "SELECT id, title, content, version, status FROM memos WHERE id = ? AND status IN ('normal', 'archived')",
              [args.id.trim()],
            );
            if (!row) return rpcError(-32004, "Note not found");
            return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(row) }] } });
          }
          if (name === "ingest_note") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (auth.role === "read") return rpcError(-32003, "Read-only token cannot create notes", "forbidden_read_only_token");
            if (typeof args.content !== "string") {
              return rpcError(-32602, "Invalid params: content must be a string", "invalid_content");
            }
            const content = stripFrontmatter(args.content);
            if (!content.trim()) return rpcError(-32602, "Empty content", "empty_content");
            const hash = await sha256Hex(content);
            const existing = await deps.storage.first<{ id: string; version: number; status: string }>(
              "SELECT id, version, status FROM memos WHERE ingest_hash = ?",
              [hash],
            );
            if (existing) {
              const text = async (body: Record<string, unknown>) =>
                c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(body) }] } });
              if (existing.status === "trashed") {
                // M2: dedup must restore a trashed note exactly like REST POST /ingest.
                await deps.storage.execute(
                  "UPDATE memos SET status = 'normal', deleted_at = NULL, last_actor = ?, updated_at = ? WHERE id = ?",
                  [auth.agentId, new Date().toISOString(), existing.id],
                );
                await safeSyncWikilinkEdges(existing.id, content);
                await syncInboundWikilinks(extractTitle(content), existing.id).catch(() => 0);
                await emitChange(c, "note.restored", { id: existing.id, title: extractTitle(content), version: existing.version }, auth.agentId, {
                  via: "mcp_dedup_restore",
                });
                return text({ ok: true, id: existing.id, version: existing.version, dedup: 1, restored: 1 });
              }
              await safeSyncWikilinkEdges(existing.id, content);
              return text({ ok: true, id: existing.id, version: existing.version, dedup: 1 });
            }
            const id = crypto.randomUUID();
            const now = new Date().toISOString();
            const title = extractTitle(content);
            try {
              await deps.storage.execute(
                "INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, ingest_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'normal', ?, ?, ?)",
                [id, content, title, extractSummaryL0(content), JSON.stringify(extractHeadingsL1(content)), JSON.stringify(extractTags(content)), auth.agentId, hash, now, now],
              );
            } catch {
              const race = await deps.storage.first<{ id: string; version: number }>("SELECT id, version FROM memos WHERE ingest_hash = ?", [hash]);
              if (race) {
                return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, id: race.id, version: race.version, dedup: 1 }) }] } });
              }
              return rpcError(-32603, "Could not create the note", "ingest_failed");
            }
            // M2: a new MCP note gets the same vector + wikilink work as a REST ingest.
            if (deps.vector) {
              await deps.vector.upsert(id, `${title}\n${extractSummaryL0(content)}\n${content.slice(0, 2000)}`, { title }).catch(() => {});
            }
            await safeSyncWikilinkEdges(id, content);
            await syncInboundWikilinks(title, id).catch(() => 0);
            await emitChange(c, "note.created", { id, title, version: 1 }, auth.agentId, { via: "mcp" });
            return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, id, version: 1, dedup: 0, actor: auth.agentId }) }] } });
          }
          return rpcError(-32602, `Unknown tool: ${name}`);
        }
        return rpcError(-32601, "Method not found");
      } catch (err) {
        console.error("braidlog mcp error", err);
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32603, message: "Internal error", data: "ERR|internal_error" } },
          200,
        );
      }
    });
}
