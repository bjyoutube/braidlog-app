// The composition root: one Hono app, the per-app context and the two mounting
// points. Everything else lives under `src/app/` — `src/app/routes/index.ts` holds the
// route table and `DESIGN.md` describes the layering rules.
import { OpenAPIHono } from "@hono/zod-openapi";
import { createAppContext } from "./app/context.js";
import { withSecurityHeaders } from "./app/http/security.js";
import { registerDiscoveryRoutes } from "./app/routes/discovery.js";
import { registerApiRoutes } from "./app/routes/index.js";
import type { AppDeps, AuthIdentity, Variables } from "./app/types.js";

export { CONTENT_SECURITY_POLICY, THEME_BOOTSTRAP_CSP_HASH } from "./app/http/security.js";
export { withSecurityHeaders };
export type { AppDeps };

export function createSupernoteApp(deps: AppDeps) {
  const app = new OpenAPIHono<{ Variables: Variables }>();

  // One context per app instance: state and helpers are never module-level, so two apps
  // in one process (two test suites, two tenants) stay independent.
  const ctx = createAppContext(deps);
  const { authenticate } = ctx;

  // Every response (API, SPA fallback, static files served by the Node adapter) carries the
  // policy and the no-referrer header. Worker assets are wrapped in `worker.ts`.
  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
  });

  // A thrown storage/internal exception must still answer in the documented wire format
  // instead of Hono's plain-text "Internal Server Error" (audit N2).
  app.onError((err, c) => {
    console.error("braidlog internal error", err);
    if (c.req.path.startsWith("/api")) {
      return c.json({ ok: false, error: "ERR|internal_error" }, 500);
    }
    return c.text("ERR|internal_error", 500);
  });

  // Per-agent byte telemetry middleware for /api/* and /api/v1/*
  app.use("/api/*", async (c, next) => {
    const reqBytes = Number(c.req.header("content-length") ?? 0);
    await next();
    const path = c.req.path;
    if (path.endsWith("/health") || path.endsWith("/openapi.json")) return;
    const auth = c.get("auth") as AuthIdentity | undefined;
    if (!auth) {
      // Public reads (notably `GET /files/:key`) never call `authenticate` in their handler,
      // so when a caller does present a token, resolve it here to bill the bytes to them.
      const bearer = (c.req.header("authorization") ?? "").startsWith("Bearer ");
      if (!bearer) return;
      const authErr = await authenticate(c, false);
      if (authErr) return;
    }
    const identity = (c.get("auth") as AuthIdentity | undefined) ?? auth;
    if (!identity) return;
    if (deps.readOnlyDemo) return;
    const agentId = identity.agentId;
    const resBytes = path.includes("/files/") || path.endsWith("/events/stream")
      ? // Attachments and an SSE stream never finish as a body to read: cloning one to count its
        // bytes would wait forever on the stream and hold the response back (the stream's own
        // header is enough).
        Number(c.res.headers.get("content-length") ?? 0) || 0
      : await (async () => {
          const cloned = c.res.clone();
          const resText = await cloned.text().catch(() => "");
          return new TextEncoder().encode(resText).byteLength;
        })();
    const record = (async () => {
      try {
        await deps.storage.execute(
          `INSERT INTO agent_api_stats (agent_id, endpoint, method, status, req_bytes, res_bytes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [agentId, path, c.req.method, c.res.status, reqBytes, resBytes, new Date().toISOString()],
        );
      } catch {
        // telemetry must never break API responses
      }
    })();
    // On Workers, keep the response flusher from waiting on a stats row.
    try {
      const ctx = c.executionCtx;
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(record);
        return;
      }
    } catch {
      // Node has no execution context; fall through and await the write.
    }
    await record;
  });

  registerApiRoutes(app, "/api/v1", ctx);
  registerApiRoutes(app, "/api", ctx);

  registerDiscoveryRoutes(app);

  // Unknown `/api*` route or unsupported method: keep the `ERR|<code>` wire format instead of
  // Hono's plain "404 Not Found" (Remy's test report). Non-API paths fall through to the default
  // 404 so the SPA fallback in worker.ts / node.ts still decides what the browser sees.
  app.notFound((c) => {
    if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
      return c.text("ERR|not_found", 404);
    }
    return c.text("404 Not Found", 404);
  });

  return app;
}
