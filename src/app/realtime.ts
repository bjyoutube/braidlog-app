// Change notification: the in-process fan-out plus signed webhook delivery.
import {
  changeFeed,
  isAllowedWebhookUrl,
  webhookSignature,
  type ChangeEvent,
  type ChangeEventType,
} from "../lib/change-feed.js";
import type { AppDeps } from "./types.js";

export function createRealtime(deps: AppDeps) {
  // --- Real-time notifications: SSE fan-out + signed webhook delivery (Roadmap B3) ---
  /** Run work after the response where the runtime supports it (Workers `waitUntil`). */
  function background(c: unknown, work: Promise<unknown>): void {
    const run = work.catch(() => undefined);
    try {
      const ctx = (c as { executionCtx?: { waitUntil?: (p: Promise<unknown>) => void } }).executionCtx;
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(run);
        return;
      }
    } catch {
      // Hono throws when there is no execution context (Node); fall through.
    }
    void run;
  }

  async function deliverToWebhooks(event: ChangeEvent): Promise<void> {
    if (deps.readOnlyDemo) return;
    let hooks: Array<{ id: string; url: string; events: string; secret: string }>;
    try {
      hooks = await deps.storage.query(
        "SELECT id, url, events, secret FROM webhooks WHERE active = 1 ORDER BY created_at ASC",
      );
    } catch {
      return; // no webhook table (pre-0004 schema)
    }
    const body = JSON.stringify(event);
    await Promise.all(
      hooks.map(async (hook) => {
        let types: string[] = [];
        try {
          const parsed = JSON.parse(hook.events || "[]") as unknown;
          if (Array.isArray(parsed)) types = parsed.filter((t): t is string => typeof t === "string");
        } catch {
          types = [];
        }
        if (types.length > 0 && !types.includes(event.type)) return;
        if (!isAllowedWebhookUrl(hook.url, deps.allowPrivateWebhookTargets)) return;
        let status = 0;
        let error: string | null = null;
        try {
          const signature = await webhookSignature(hook.secret, body);
          const res = await fetch(hook.url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "User-Agent": "Braidlog-Webhook/2.0",
              "X-Braidlog-Event": event.type,
              "X-Braidlog-Delivery": event.id,
              "X-Braidlog-Signature": `sha256=${signature}`,
            },
            body,
            // A redirect could point anywhere (including `127.0.0.1`): the URL was vetted, so a
            // 3xx is reported as a failed delivery instead of being followed somewhere else.
            redirect: "manual",
            signal: AbortSignal.timeout(5_000),
          });
          status = res.status;
          // Drain so the connection can be reused instead of leaking a body.
          await res.text().catch(() => "");
          if (!res.ok) error = `http_${res.status}`;
        } catch (err) {
          error = err instanceof Error ? err.name : "fetch_failed";
        }
        try {
          await deps.storage.execute(
            "UPDATE webhooks SET last_status = ?, last_delivery_at = ?, last_error = ? WHERE id = ?",
            [status, new Date().toISOString(), error, hook.id],
          );
        } catch {
          // delivery bookkeeping must never fail the write that caused it
        }
      }),
    );
  }

  /**
   * Announce one change to both transports. The write is already committed when this runs; a
   * notification failure must never turn a 200 into an error, so delivery is backgrounded.
   */
  async function emitChange(
    c: unknown,
    type: ChangeEventType,
    memo: { id: string; title?: string; version?: number | null },
    actor: string,
    data?: Record<string, unknown>,
  ): Promise<ChangeEvent> {
    const event: ChangeEvent = {
      id: crypto.randomUUID(),
      type,
      memo_id: memo.id,
      version: memo.version ?? null,
      actor,
      at: new Date().toISOString(),
      ...(memo.title ? { title: memo.title } : {}),
      ...(data ? { data } : {}),
    };
    changeFeed.publish(event);
    background(c, deliverToWebhooks(event));
    return event;
  }

  return { background, deliverToWebhooks, emitChange };
}
