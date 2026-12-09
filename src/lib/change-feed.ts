/**
 * Real-time change notifications for Braidlog.
 *
 * Two transports, one event shape:
 *  - **SSE** (`GET /api/v1/events/stream`) is for a client that stays connected. Subscribers live
 *    in the isolate that accepted the connection, and a small ring buffer replays what a
 *    reconnecting client missed (`Last-Event-ID`).
 *  - **Webhooks** are for an agent that cannot hold a connection: a registered URL receives one
 *    signed POST per matching event, so "a note changed" arrives instead of polled
 *    `?since_version=`.
 *
 * The feed never throws into a request: a broken subscriber or an unreachable hook is dropped,
 * never allowed to fail the write that triggered it.
 */

export type ChangeEventType =
  | "note.created"
  | "note.updated"
  | "note.organized"
  | "note.deleted"
  | "note.restored"
  | "note.purged"
  | "note.imported"
  | "comment.created"
  | "webhook.test";

export const CHANGE_EVENT_TYPES: ChangeEventType[] = [
  "note.created",
  "note.updated",
  "note.organized",
  "note.deleted",
  "note.restored",
  "note.purged",
  "note.imported",
  "comment.created",
  "webhook.test",
];

export interface ChangeEvent {
  id: string;
  type: ChangeEventType;
  memo_id: string;
  version: number | null;
  actor: string;
  at: string;
  title?: string;
  data?: Record<string, unknown>;
}

export interface EventFilter {
  types?: Set<string>;
  memoId?: string;
}

export function matchesFilter(event: ChangeEvent, filter: EventFilter): boolean {
  if (filter.types && filter.types.size > 0 && !filter.types.has(event.type)) return false;
  if (filter.memoId && event.memo_id !== filter.memoId) return false;
  return true;
}

/** One SSE frame. `id:` is what a reconnecting client sends back as `Last-Event-ID`. */
export function formatSseFrame(event: ChangeEvent): string {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

type Subscriber = {
  controller: ReadableStreamDefaultController<Uint8Array>;
  filter: EventFilter;
  /** The credential that opened the stream, so a sign-out can close exactly its streams. */
  sessionId?: string;
  tokenHash?: string;
};

/** Nobody needs more than a handful of streams per deployment; the cap keeps an isolate's memory bounded. */
export const MAX_SSE_SUBSCRIBERS = 100;

/** Thrown by `subscribe()` when the cap is reached; the route turns it into a 503. */
export class SubscriberLimitError extends Error {
  constructor() {
    super("subscriber_limit");
  }
}

/**
 * In-isolate pub/sub with a bounded replay buffer.
 *
 * A module-level instance is shared by every `createSupernoteApp()` call in the same runtime:
 * on the Node server the app is built once, and in a Worker isolate a long-lived SSE response
 * keeps its isolate alive, so subscriptions do see writes handled there. Cross-isolate delivery
 * is exactly what webhooks are for, and the SSE route says so in its own documentation.
 */
export class ChangeFeed {
  private readonly subscribers = new Set<Subscriber>();
  private readonly recent: ChangeEvent[] = [];

  constructor(private readonly maxRecent = 200) {}

  /** Events newer than `lastId`, oldest first (empty when the id has fallen out of the buffer). */
  replay(lastId: string | undefined): ChangeEvent[] {
    if (!lastId) return [];
    const idx = this.recent.findIndex((e) => e.id === lastId);
    if (idx === -1) return [];
    return this.recent.slice(idx + 1);
  }

  subscribe(
    filter: EventFilter,
    lastId?: string,
    owner?: { sessionId?: string; tokenHash?: string },
  ): { stream: ReadableStream<Uint8Array>; close: () => void } {
    if (this.subscribers.size >= MAX_SSE_SUBSCRIBERS) throw new SubscriberLimitError();
    const encoder = new TextEncoder();
    let sub: Subscriber;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      this.subscribers.delete(sub);
    };
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        sub = { controller, filter, ...(owner?.sessionId ? { sessionId: owner.sessionId } : {}), ...(owner?.tokenHash ? { tokenHash: owner.tokenHash } : {}) };
        this.subscribers.add(sub);
        try {
          controller.enqueue(
            encoder.encode(
              `retry: 3000\nevent: hello\ndata: ${JSON.stringify({ ok: true, types: [...(filter.types ?? [])], memo_id: filter.memoId ?? null })}\n\n`,
            ),
          );
          for (const event of this.replay(lastId)) {
            if (matchesFilter(event, filter)) controller.enqueue(encoder.encode(formatSseFrame(event)));
          }
        } catch {
          cleanup();
        }
        // A comment frame keeps proxies from closing an idle stream; it is not an event.
        heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
          } catch {
            cleanup();
          }
        }, 15_000);
      },
      cancel: cleanup,
    });
    return { stream, close: cleanup };
  }

  /**
   * End every stream opened by a credential that has just been revoked.
   *
   * Deleting the session row stops the next request, but a stream already open kept receiving
   * events: the token was still in its query/header and the connection stayed up. A sign-out or
   * a password change now closes those streams in the same request that revokes them.
   */
  closeForCredentials(owner: { sessionIds?: readonly string[]; tokenHashes?: readonly string[] }): number {
    const sessions = new Set((owner.sessionIds ?? []).filter(Boolean));
    const hashes = new Set((owner.tokenHashes ?? []).filter(Boolean));
    let closed = 0;
    for (const sub of [...this.subscribers]) {
      if ((sub.sessionId && sessions.has(sub.sessionId)) || (sub.tokenHash && hashes.has(sub.tokenHash))) {
        closed++;
        this.subscribers.delete(sub);
        try {
          sub.controller.close();
        } catch {
          // already gone
        }
      }
    }
    return closed;
  }

  /** How many streams are open (diagnostics and tests). */
  get subscriberCount(): number {
    return this.subscribers.size;
  }

  publish(event: ChangeEvent): void {
    this.recent.push(event);
    if (this.recent.length > this.maxRecent) this.recent.splice(0, this.recent.length - this.maxRecent);
    const frame = new TextEncoder().encode(formatSseFrame(event));
    for (const sub of [...this.subscribers]) {
      if (!matchesFilter(event, sub.filter)) continue;
      try {
        sub.controller.enqueue(frame);
      } catch {
        this.subscribers.delete(sub);
      }
    }
  }
}

/** The process-wide feed (see the class comment for why it is a singleton). */
export const changeFeed = new ChangeFeed();

/**
 * Is this URL safe for the server itself to POST to?
 *
 * A webhook URL is an outbound request the server makes, so without a guard an admin token could
 * turn Braidlog into an SSRF probe of `http://169.254.169.254/` or `http://localhost:6379`.
 * Only http(s), no embedded credentials, and no loopback/private/link-local target — unless the
 * host app explicitly opts in for a local test receiver.
 */
/** Loopback / private / link-local / reserved IPv4 space (the first two octets decide). */
function isPrivateIpv4(a: number, b: number): boolean {
  if (!Number.isInteger(a) || !Number.isInteger(b)) return false;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

/** The 16 bytes of an IPv6 literal, or null when the text is not one. */
function ipv6ToBytes(host: string): number[] | null {
  let text = host.replace(/^\[|\]$/g, "");
  // A dotted-quad tail (`::ffff:127.0.0.1`) becomes two hex groups so one parser covers both.
  const dotted = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (dotted) {
    const quad = [Number(dotted[2]), Number(dotted[3]), Number(dotted[4]), Number(dotted[5])];
    if (quad.some((n) => n > 255)) return null;
    text = `${dotted[1]}${((quad[0] << 8) | quad[1]).toString(16)}:${((quad[2] << 8) | quad[3]).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (part: string): number[] | null => {
    if (!part) return [];
    const out: number[] = [];
    for (const group of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
      out.push(Number.parseInt(group, 16));
    }
    return out;
  };
  const head = groupsOf(halves[0]);
  const tail = halves.length === 2 ? groupsOf(halves[1]) : [];
  if (!head || !tail) return null;
  const gap = 8 - head.length - tail.length;
  if (halves.length === 2 ? gap < 0 : gap !== 0) return null;
  const groups = halves.length === 2 ? [...head, ...Array<number>(gap).fill(0), ...tail] : head;
  const bytes: number[] = [];
  for (const group of groups) bytes.push((group >> 8) & 0xff, group & 0xff);
  return bytes.length === 16 ? bytes : null;
}

export function isAllowedWebhookUrl(raw: string, allowPrivate = false): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  if (allowPrivate) return true;
  let host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return false;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    if ([v4[1], v4[2], v4[3], v4[4]].some((part) => Number(part) > 255)) return false;
    return !isPrivateIpv4(Number(v4[1]), Number(v4[2]));
  }
  if (host.includes(":")) {
    const bytes = ipv6ToBytes(host);
    // An IPv6 literal this parser cannot read is not something to send a signed POST to.
    if (!bytes) return false;
    const zeroHead = (n: number) => bytes.slice(0, n).every((b) => b === 0);
    // IPv4-mapped (`::ffff:7f00:1`), IPv4-compatible (`::7f00:1`) and NAT64 (`64:ff9b::`)
    // all reach an IPv4 address, so the IPv4 rules decide for them.
    const mapped = zeroHead(10) && bytes[10] === 0xff && bytes[11] === 0xff;
    const compatible = zeroHead(12);
    // NAT64 is `64:ff9b::/96` — the prefix is the *first* four bytes.
    const nat64 =
      bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytes.slice(4, 12).every((b) => b === 0);
    if (mapped || compatible || nat64) {
      return !isPrivateIpv4(bytes[12], bytes[13]);
    }
    if (bytes.every((b) => b === 0)) return false; // ::
    if (zeroHead(15) && bytes[15] === 1) return false; // ::1
    if (bytes[0] === 0xfc || bytes[0] === 0xfd) return false; // fc00::/7 unique-local
    if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return false; // fe80::/10 link-local
    if (bytes[0] === 0xff) return false; // multicast
  }
  return true;
}

/** `X-Braidlog-Signature: sha256=<hex>` — an HMAC over the exact request body. */
export async function webhookSignature(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
