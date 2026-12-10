// Health & build metadata (`GET /{prefix}/health`).
import { createRoute, z } from "@hono/zod-openapi";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

export function registerHealthRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps } = ctx;

    // 1. Health
    const healthRoute = createRoute({
      method: "get",
      path: `${prefix}/health`,
      responses: {
        200: {
          description: "Health & build metadata",
          content: {
            "application/json": {
              schema: z.object({
                ok: z.boolean(),
                build_sha: z.string(),
                deployed_at: z.string(),
                read_only_demo: z.boolean(),
                blob_enabled: z.boolean(),
              }),
            },
          },
        },
      },
    });
    app.openapi(healthRoute, (c) =>
      c.json({
        ok: true,
        build_sha: deps.buildSha ?? "dev",
        deployed_at: deps.deployedAt ?? new Date().toISOString(),
        read_only_demo: Boolean(deps.readOnlyDemo),
        blob_enabled: Boolean(deps.blob),
      }),
    );

}
