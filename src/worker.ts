import { createSupernoteApp, withSecurityHeaders } from "./app.js";
import type { AiAdapter } from "./storage/adapter.js";
import { R2BlobAdapter } from "./storage/blob-adapter.js";
import { CloudflareVectorAdapter, D1StorageAdapter } from "./storage/d1-adapter.js";
import { HUMAN_AUTH_DDL, SHARE_DDL } from "./storage/schema.js";

export interface Env {
  DB: D1Database;
  /** Optional R2 bucket for note attachments (`wrangler r2 bucket create`). */
  BUCKET?: R2Bucket;
  ASSETS?: { fetch(request: Request): Promise<Response> };
  VECTORIZE?: VectorizeIndex;
  AI?: Ai;
  XAI_API_KEY?: string;
  BOOTSTRAP_TOKEN?: string;
  BOOTSTRAP_READ_TOKEN?: string;
  /** Extra human ids for the actor badge, comma-separated (`humanActors` in note-utils.ts). */
  HUMAN_ACTORS?: string;
  BUILD_SHA?: string;
  DEPLOYED_AT?: string;
  READ_ONLY_DEMO?: string;
  /** Trust `X-Forwarded-For` behind your own proxy. Unset on the plain Workers route. */
  TRUST_PROXY?: string;
}

function createWorkerAi(env: Env): AiAdapter | undefined {
  if (!env.AI && !env.XAI_API_KEY) return undefined;
  return {
    async expandQuery(query: string): Promise<string[]> {
      if (!env.AI) return [];
      const res = (await env.AI.run("@cf/meta/llama-3.2-3b-instruct" as Parameters<Ai["run"]>[0], {
        messages: [
          {
            role: "user",
            content: `Extract 3 to 5 Korean/English search keywords or synonyms for: "${query}". Reply as comma-separated words only.`,
          },
        ],
      })) as { response?: string };
      return (res.response ?? "")
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
        .slice(0, 5);
    },
    async summarize(content: string, prompt?: string) {
      if (env.XAI_API_KEY) {
        const resp = await fetch("https://api.x.ai/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.XAI_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "grok-3-mini",
            // An unset cap let the provider answer with a short default; ask for a summary long
            // enough to finish its last sentence instead.
            max_tokens: 1024,
            messages: [
              { role: "system", content: prompt ?? "Summarize concisely in markdown." },
              { role: "user", content: content.slice(0, 8000) },
            ],
          }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const text = data.choices?.[0]?.message?.content;
          if (text) return { model: "grok-3-mini", summary: text };
        }
      }
      if (env.AI) {
        const res = (await env.AI.run("@cf/meta/llama-3.2-3b-instruct" as Parameters<Ai["run"]>[0], {
          max_tokens: 1024,
          messages: [{ role: "user", content: `${prompt ?? "Summarize in markdown:"}\n\n${content.slice(0, 6000)}` }],
        })) as { response?: string };
        return { model: "@cf/meta/llama-3.2-3b-instruct", summary: res.response ?? "" };
      }
      return { model: "none", summary: "" };
    },
  };
}

/** Memoised per isolate: the DDL runs once, and every later request skips it. */
let extraSchemaReady: Promise<void> | null = null;
function ensureHumanSchema(db: D1Database): Promise<void> {
  if (!extraSchemaReady) {
    extraSchemaReady = db
      .batch([...HUMAN_AUTH_DDL, ...SHARE_DDL].map((sql) => db.prepare(sql)))
      .then(() => undefined)
      .catch((err) => {
        // Let the next request try again instead of caching a failure forever.
        extraSchemaReady = null;
        console.error("human_auth_schema_failed", err instanceof Error ? err.message : String(err));
        throw err;
      });
  }
  return extraSchemaReady;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/") && url.pathname !== "/llms.txt" && env.ASSETS) {
      const assetResp = await env.ASSETS.fetch(request);
      // A build asset that does not exist must not be answered with the SPA's index.html: the
      // browser would try to execute an HTML page as a module (`text/html`, "Expected a
      // JavaScript module"). The assets binding applies the SPA fallback itself, so a
      // `text/html` answer on an /assets, /viewer or /vendor path is a miss.
      const isBuildAsset = /^\/(?:assets|viewer|vendor)\//.test(url.pathname);
      const contentType = assetResp.headers.get("content-type") ?? "";
      if (isBuildAsset && (assetResp.status === 404 || contentType.includes("text/html"))) {
        return withSecurityHeaders(
          new Response("404 Not Found", {
            status: 404,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
          }),
        );
      }
      // Assets bypass Hono, so the CSP / no-referrer headers are added here too.
      if (assetResp.status !== 404) return withSecurityHeaders(assetResp);
    }

    const storage = new D1StorageAdapter(env.DB);
    const vector = env.VECTORIZE && env.AI ? new CloudflareVectorAdapter(env.VECTORIZE, env.AI) : undefined;
    const bootstrapTokens: Record<string, { agentId: string; role: "read" | "write" | "admin" }> = {};
    if (env.BOOTSTRAP_TOKEN) {
      bootstrapTokens[env.BOOTSTRAP_TOKEN] = { agentId: "owner-bootstrap", role: "admin" };
    }
    if (env.BOOTSTRAP_READ_TOKEN) {
      bootstrapTokens[env.BOOTSTRAP_READ_TOKEN] = { agentId: "demo-visitor", role: "read" };
    }

    const app = createSupernoteApp({
      storage,
      vector,
      ai: createWorkerAi(env),
      blob: env.BUCKET ? new R2BlobAdapter(env.BUCKET) : undefined,
      buildSha: env.BUILD_SHA,
      deployedAt: env.DEPLOYED_AT,
      readOnlyDemo: env.READ_ONLY_DEMO === "true",
      humanActors: env.HUMAN_ACTORS,
      trustProxy: env.TRUST_PROXY === "true",
      bootstrapTokens: Object.keys(bootstrapTokens).length > 0 ? bootstrapTokens : undefined,
      // The human sign-in tables are created on first use when `wrangler d1 migrations apply`
      // could not run (a deploy-only API token cannot touch D1). See storage/schema.ts.
      ensureHumanSchema: () => ensureHumanSchema(env.DB),
    });
    return app.fetch(request, env, ctx);
  },
};
