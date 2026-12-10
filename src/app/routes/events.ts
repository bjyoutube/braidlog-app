// Realtime: the change feed, the SSE stream and admin webhooks.
import { TOKEN_PREFIX } from "../constants.js";
import { errText } from "../errors.js";
import { randomHex } from "../http/keys.js";
import { classifyActor, sha256Hex } from "../../lib/note-utils.js";
import { CHANGE_EVENT_TYPES, changeFeed, isAllowedWebhookUrl, SubscriberLimitError, webhookSignature } from "../../lib/change-feed.js";
import type { ChangeEvent } from "../../lib/change-feed.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

export function registerChangesRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, authenticate } = ctx;

    // deleted or trashed is reported as a tombstone in `deleted`, so the mirror removes it.
    app.get(`${prefix}/changes`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const since = (c.req.query("since") ?? "").trim();
      const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 200) || 200, 1), 500);
      // Epoch milliseconds are accepted and compared as ISO, because that is what the rows store.
      const sinceIso = /^\d+$/.test(since) ? new Date(Number(since)).toISOString() : since;
      const where = sinceIso ? "WHERE updated_at > ?" : "";
      const params = sinceIso ? [sinceIso, limit + 1] : [limit + 1];
      const rows = await deps.storage.query<Record<string, unknown>>(
        `SELECT id, title, summary_l0, tags_json, version, last_actor, updated_at, folder, pinned, status,
                deleted_at, created_at
           FROM memos ${where}
          ORDER BY updated_at ASC, id ASC LIMIT ?`,
        params,
      );
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const humans = await actorSet();
      const items: Array<Record<string, unknown>> = [];
      const deleted: string[] = [];
      for (const row of page) {
        if (row.status === "trashed") {
          deleted.push(String(row.id));
          continue;
        }
        items.push({ ...row, actor_kind: classifyActor(row.last_actor, humans) });
      }
      const nextSince = page.length > 0 ? String(page[page.length - 1].updated_at ?? "") : sinceIso || null;
      return c.json({
        ok: true,
        since: sinceIso || null,
        next_since: nextSince,
        now: new Date().toISOString(),
        has_more: hasMore,
        items,
        deleted,
      });
    });

}

export function registerEventStreamRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate, requireAdmin } = ctx;

    // register one at POST /webhooks and treat this stream as the low-latency local channel.
    app.get(`${prefix}/events/stream`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const rawTypes = (c.req.query("types") ?? "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const types = new Set(rawTypes.filter((t) => (CHANGE_EVENT_TYPES as string[]).includes(t)));
      const memoId = (c.req.query("memo_id") ?? "").trim() || undefined;
      const lastId = c.req.header("last-event-id")?.trim() || c.req.query("since")?.trim() || undefined;
      // The heartbeat interval keeps the stream open; `cancel` (client disconnect) clears it.
      // The stream is bound to the credential that opened it, so a sign-out or password change
      // can close it instead of letting a revoked token keep receiving events.
      let subscription: { stream: ReadableStream<Uint8Array>; close: () => void };
      const bearer = (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
      try {
        subscription = changeFeed.subscribe(
          { types: types.size > 0 ? types : undefined, memoId },
          lastId,
          {
            ...(c.get("auth").sessionId ? { sessionId: c.get("auth").sessionId } : {}),
            // The hash (never the token) lets a revocation close this stream by credential.
            ...(bearer ? { tokenHash: await sha256Hex(bearer) } : {}),
          },
        );
      } catch (err) {
        if (err instanceof SubscriberLimitError) return c.text(errText("subscriber_limit", 503).body, 503);
        throw err;
      }
      const { stream } = subscription;
      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    });

    // 9d. Webhook registration (admin): an agent that cannot hold a connection still hears about
    // a change. The signing secret is returned once, like a token.
    app.get(`${prefix}/webhooks`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const rows = await deps.storage.query<{
        id: string;
        url: string;
        events: string;
        active: number;
        created_at: string;
        updated_at: string;
        last_status: number | null;
        last_delivery_at: string | null;
        last_error: string | null;
      }>("SELECT id, url, events, active, created_at, updated_at, last_status, last_delivery_at, last_error FROM webhooks ORDER BY created_at ASC");
      const items = rows.map((row) => {
        let events: string[] = [];
        try {
          const parsed = JSON.parse(row.events || "[]") as unknown;
          if (Array.isArray(parsed)) events = parsed.filter((t): t is string => typeof t === "string");
        } catch {
          events = [];
        }
        return { ...row, events, active: Boolean(row.active), has_secret: true };
      });
      return c.json({ ok: true, total: items.length, items });
    });

    app.post(`${prefix}/webhooks`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const body = (await c.req.json().catch(() => null)) as {
        url?: unknown;
        events?: unknown;
        secret?: unknown;
        active?: unknown;
      } | null;
      const url = typeof body?.url === "string" ? body.url.trim() : "";
      if (!url || url.length > 2048) return c.text(errText("invalid_webhook_url", 400).body, 400);
      if (!isAllowedWebhookUrl(url, deps.allowPrivateWebhookTargets)) {
        return c.text(errText("invalid_webhook_url", 400).body, 400);
      }
      let events: string[] = [];
      if (body?.events !== undefined) {
        if (!Array.isArray(body.events) || !body.events.every((e) => typeof e === "string")) {
          return c.text(errText("invalid_webhook_events", 400).body, 400);
        }
        const unknown = (body.events as string[]).filter((e) => !(CHANGE_EVENT_TYPES as string[]).includes(e));
        if (unknown.length > 0) return c.text(errText("invalid_webhook_events", 400).body, 400);
        events = [...new Set(body.events as string[])];
      }
      if (body?.secret !== undefined && (typeof body.secret !== "string" || body.secret.length < 16 || body.secret.length > 200)) {
        return c.text(errText("invalid_webhook_secret", 400).body, 400);
      }
      const secret = typeof body?.secret === "string" ? body.secret : `${TOKEN_PREFIX}whsec_${randomHex(24)}`;
      const active = body?.active === undefined ? 1 : body.active ? 1 : 0;
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await deps.storage.execute(
        "INSERT INTO webhooks (id, url, events, secret, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [id, url, JSON.stringify(events), secret, active, now, now],
      );
      // The plaintext secret is shown exactly once; `GET /webhooks` never returns it.
      return c.json({ ok: true, id, url, events, active: Boolean(active), secret, created_at: now }, 201);
    });

    app.delete(`${prefix}/webhooks/:id`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<{ id: string }>("SELECT id FROM webhooks WHERE id = ?", [id]);
      if (!row) return c.text(errText("webhook_not_found", 404).body, 404);
      await deps.storage.execute("DELETE FROM webhooks WHERE id = ?", [id]);
      return c.json({ ok: true, id, deleted: 1 });
    });

    // Send one real, signed delivery so a receiver can prove its endpoint and signature work.
    app.post(`${prefix}/webhooks/:id/test`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const id = c.req.param("id");
      const hook = await deps.storage.first<{ id: string; url: string; secret: string }>(
        "SELECT id, url, secret FROM webhooks WHERE id = ?",
        [id],
      );
      if (!hook) return c.text(errText("webhook_not_found", 404).body, 404);
      // The URL was checked at registration; the test path re-checks it so a hook stored before
      // the IPv4-mapped IPv6 guard (or by a different build) cannot probe the host now.
      if (!isAllowedWebhookUrl(hook.url, deps.allowPrivateWebhookTargets)) {
        return c.text(errText("invalid_webhook_url", 400).body, 400);
      }
      const event: ChangeEvent = {
        id: crypto.randomUUID(),
        type: "webhook.test",
        memo_id: "",
        version: null,
        actor: c.get("auth").agentId,
        at: new Date().toISOString(),
        data: { webhook_id: id },
      };
      const body = JSON.stringify(event);
      let status = 0;
      let error: string | null = null;
      try {
        const res = await fetch(hook.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Braidlog-Webhook/2.0",
            "X-Braidlog-Event": event.type,
            "X-Braidlog-Delivery": event.id,
            "X-Braidlog-Signature": `sha256=${await webhookSignature(hook.secret, body)}`,
          },
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(5_000),
        });
        status = res.status;
        await res.text().catch(() => "");
        if (!res.ok) error = `http_${res.status}`;
      } catch (err) {
        error = err instanceof Error ? err.name : "fetch_failed";
      }
      await deps.storage.execute(
        "UPDATE webhooks SET last_status = ?, last_delivery_at = ?, last_error = ? WHERE id = ?",
        [status, new Date().toISOString(), error, id],
      );
      return c.json({ ok: error === null, id, delivered: error === null, status, error });
    });
}
