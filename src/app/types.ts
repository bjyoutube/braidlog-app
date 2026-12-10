import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AiAdapter, StorageAdapter, VectorAdapter } from "../storage/adapter.js";
import type { BlobAdapter } from "../storage/blob-adapter.js";
import type { LoginThrottle } from "../lib/human-auth.js";

// The request-scoped dependencies and the shapes every layer below agrees on.
export interface AppDeps {
  storage: StorageAdapter;
  vector?: VectorAdapter;
  ai?: AiAdapter;
  /** Optional attachment storage (R2 on Tier 1, local disk on Tier 2). */
  blob?: BlobAdapter;
  buildSha?: string;
  deployedAt?: string;
  readOnlyDemo?: boolean;
  /** Optional static token map for single-owner/dev mode when agent_tokens table is empty. */
  bootstrapTokens?: Record<string, { agentId: string; role: "read" | "write" | "admin" }>;
  /** P1-4 knobs for the AI query-expansion cache (defaults: 200 entries / 1h TTL / 200 per UTC day). */
  aiExpansionCacheMax?: number;
  aiExpansionCacheTtlMs?: number;
  aiExpansionDailyCap?: number;
  /**
   * Allow webhook targets on loopback/private addresses. Only a test harness should set this:
   * in production a webhook URL is an outbound request the server makes on an admin's behalf.
   */
  allowPrivateWebhookTargets?: boolean;
  /**
   * Create the human sign-in tables on first use. Set by the Worker when the deploy token cannot
   * run `wrangler d1 migrations apply`; Node deployments already have the tables.
   */
  ensureHumanSchema?: () => Promise<void>;
  /**
   * Extra ids to treat as people (`HUMAN_ACTORS`, comma-separated or already split). Generic
   * words (`human`, `owner`, `admin`, `user`, `web`, `ui`) are always included; anyone who signs
   * in is added at runtime, so this is only for pre-seeding a deployment.
   */
  humanActors?: string | readonly string[];
  /**
   * Trust `X-Forwarded-For` / `X-Real-IP` when there is no `CF-Connecting-IP`.
   *
   * Only a deployment behind its own proxy (the Node server, a self-hosted edge) may set this:
   * otherwise any caller can pick the address the login throttle counts against itself.
   */
  trustProxy?: boolean;
  /**
   * The login-guessing guard, shared by every request. The default is one process-wide instance:
   * building it inside `createSupernoteApp()` gave every Worker request (and every test app) its
   * own empty map, which is no guard at all against a burst.
   */
  loginThrottle?: LoginThrottle;
}

interface MemoRow {
  id: string;
  content: string;
  title: string;
  summary_l0: string;
  headings_json: string;
  tags_json: string;
  version: number;
  last_actor: string;
  status: string;
  folder: string;
  pinned: number;
  ingest_hash: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  // Persistent per-memo AI insight (migration 0007). Absent on a database that has not run it.
  insight_md?: string | null;
  insight_version?: number | null;
  insight_updated_at?: string | null;
}

interface AuthIdentity {
  agentId: string;
  role: "read" | "write" | "admin";
  /** Set when the caller signed in as a person; absent for an agent token. */
  username?: string;
  kind?: "agent" | "human";
  /** The human_sessions row behind this request, so logout/change-password can target it. */
  sessionId?: string;
}

type Variables = {
  auth: AuthIdentity;
};

export type { MemoRow, AuthIdentity, Variables };

/** The Hono app every route module registers on. */
export type App = OpenAPIHono<{ Variables: Variables }>;
/** Both mounting points: `/api/v1` (documented) and `/api` (short alias). */
export type ApiPrefix = "/api/v1" | "/api";
