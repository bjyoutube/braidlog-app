// Identity: the agent-token check, the human session model and the admin guards.
import {
  HUMAN_SESSION_DAYS,
  HUMAN_TOKEN_PREFIX,
  createLoginThrottle,
  type PasswordRecord,
} from "../lib/human-auth.js";
import { randomHex as humanRandomHex } from "../lib/human-auth.js";
import { sha256Hex } from "../lib/note-utils.js";
import { DEMO_PUBLIC_READ_PATHS } from "./constants.js";
import { errText } from "./errors.js";
import type { AppDeps, AuthIdentity } from "./types.js";

export interface HumanUserRow extends PasswordRecord {
  username: string;
  agent_id: string;
  role: "read" | "write" | "admin";
  created_at: string;
  updated_at: string;
  password_changed_at: string | null;
}

export function createAuthHelpers(deps: AppDeps, hooks: { forgetHumanActorCache: () => void }) {
  const { forgetHumanActorCache } = hooks;
function isDemoPublicRead(method: string, path: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  return DEMO_PUBLIC_READ_PATHS.some((re) => re.test(path));
}

/** Process-wide password-guessing guard (see `AppDeps.loginThrottle`). */
const sharedLoginThrottle = createLoginThrottle();

  // --- Human sign-in (username + password), alongside the agent token model ------------------
  // One guard for the whole process, so a Worker's per-request app instance cannot start each
  // request with an empty map (see `AppDeps.loginThrottle`).
  const loginThrottle = deps.loginThrottle ?? sharedLoginThrottle;

  // A pre-0005 database has no human tables: the routes answer 503 instead of throwing, so an
  // agent-only deployment keeps working until the migration is applied.
  async function ensureExtraTables(): Promise<Response | null> {
    if (!deps.ensureHumanSchema) return null;
    try {
      await deps.ensureHumanSchema();
      return null;
    } catch {
      return new Response("ERR|human_auth_unavailable", { status: 503 });
    }
  }

  async function findHumanUser(username: string): Promise<HumanUserRow | null> {
    return deps.storage.first<HumanUserRow>(
      "SELECT username, agent_id, role, algo, iterations, salt, password_hash, created_at, updated_at, password_changed_at FROM human_users WHERE username = ?",
      [username],
    );
  }

  async function humanSessionFor(
    token: string,
    hash: string,
  ): Promise<{ auth: AuthIdentity } | { expired: true } | null> {
    if (!token.startsWith(HUMAN_TOKEN_PREFIX)) return null;
    let row: { id: string; username: string; expires_at: string | null; agent_id: string; role: "read" | "write" | "admin" } | null;
    try {
      row = await deps.storage.first(
        `SELECT s.id, s.username, s.expires_at, u.agent_id, u.role
           FROM human_sessions s JOIN human_users u ON u.username = s.username
          WHERE s.token_hash = ?`,
        [hash],
      );
    } catch {
      return null; // no human tables yet
    }
    if (!row) return null;
    // A session must carry a real expiry: a NULL or unreadable `expires_at` is not "never
    // expires", it is a row we cannot judge, and it is refused rather than trusted.
    const expiresAt = row.expires_at ? Date.parse(row.expires_at) : Number.NaN;
    if (!Number.isFinite(expiresAt)) return { expired: true };
    if (expiresAt <= Date.now()) return { expired: true };
    return {
      auth: { agentId: row.agent_id, role: row.role, username: row.username, kind: "human", sessionId: row.id },
    };
  }

  async function issueHumanSession(username: string): Promise<{ token: string; id: string; expires_at: string }> {
    const token = `${HUMAN_TOKEN_PREFIX}${humanRandomHex(24)}`;
    const id = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + HUMAN_SESSION_DAYS * 86_400_000).toISOString();
    await deps.storage.execute(
      "INSERT INTO human_sessions (id, username, token_hash, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)",
      [id, username, await sha256Hex(token), now.toISOString(), expiresAt, now.toISOString()],
    );
    // A person just signed in: their agent id is a person's voice from now on.
    forgetHumanActorCache();
    return { token, id, expires_at: expiresAt };
  }

  // Auth middleware for protected routes
  async function authenticate(
    c: {
      req: { header: (k: string) => string | undefined; method: string; path: string };
      set: (k: "auth", v: AuthIdentity) => void;
    },
    needWrite = false,
  ): Promise<Response | null> {
    if (deps.readOnlyDemo && needWrite) {
      return new Response("ERR|demo_read_only", { status: 403 });
    }
    const rawAuth = c.req.header("authorization") ?? "";
    const token = rawAuth.startsWith("Bearer ") ? rawAuth.slice(7).trim() : "";
    if (!token) {
      // READ_ONLY_DEMO only: let anonymous visitors (and agents) read public data
      // with a synthetic read-only identity. Never in a normal deployment.
      if (deps.readOnlyDemo && !needWrite && isDemoPublicRead(c.req.method, c.req.path)) {
        c.set("auth", { agentId: "demo-visitor", role: "read" });
        return null;
      }
      return new Response("ERR|unauthorized", { status: 401 });
    }
    const headerActor = c.req.header("x-agent-id")?.trim();
    if (deps.bootstrapTokens && Object.hasOwn(deps.bootstrapTokens, token)) {
      const entry = deps.bootstrapTokens[token];
      if (needWrite && entry.role === "read") {
        return new Response("ERR|forbidden_read_only_token", { status: 403 });
      }
      // Security: always derive identity from the verified token, never trust spoofable X-Agent-Id
      if (headerActor && headerActor !== entry.agentId) {
        return new Response("ERR|agent_id_mismatch", { status: 403 });
      }
      c.set("auth", { agentId: entry.agentId, role: entry.role });
      return null;
    }
    const hash = await sha256Hex(token);
    // Two tables hold tokens and the prefix says which one to ask: a person's session token is
    // `bl_h_...`, an agent token never is. The old code asked `agent_tokens` first and only then
    // `human_sessions`, so every signed-in person paid two sequential D1 round trips (the staging
    // DB is a continent away from the edge — that is ~75ms each) before the route even started.
    const isHumanToken = token.startsWith(HUMAN_TOKEN_PREFIX);
    const row = isHumanToken
      ? null
      : await deps.storage.first<{ agent_id: string; role: "read" | "write" | "admin"; expires_at: string | null }>(
          "SELECT agent_id, role, expires_at FROM agent_tokens WHERE token_hash = ?",
          [hash],
        );
    if (!row) {
      // A person who logged in with a password carries a `bl_h_...` session token instead of an
      // agent token. It grants the same identity shape, resolved from human_sessions.
      const human = await humanSessionFor(token, hash);
      if (human && "expired" in human) {
        return new Response("ERR|token_expired", { status: 401 });
      }
      if (human) {
        if (needWrite && human.auth.role === "read") {
          return new Response("ERR|forbidden_read_only_token", { status: 403 });
        }
        if (headerActor && headerActor !== human.auth.agentId) {
          return new Response("ERR|agent_id_mismatch", { status: 403 });
        }
        c.set("auth", human.auth);
        // Whose voice this is comes from `human_users` (see `actorSet`), never from a mutable
        // set that a request can add to: an agent token with the same agent id must stay an agent.
        return null;
      }
      return new Response("ERR|unauthorized", { status: 401 });
    }
    // An expired token is refused before any role check, with its own code so the caller
    // knows to ask for a fresh one instead of hunting for a typo.
    if (row.expires_at) {
      const expiresAt = Date.parse(row.expires_at);
      if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) {
        return new Response("ERR|token_expired", { status: 401 });
      }
    }
    if (needWrite && row.role === "read") {
      return new Response("ERR|forbidden_read_only_token", { status: 403 });
    }
    if (headerActor && headerActor !== row.agent_id) {
      return new Response("ERR|agent_id_mismatch", { status: 403 });
    }
    c.set("auth", { agentId: row.agent_id, role: row.role });
    return null;
  }

  /**
   * R2: the public demo read token is published in the bundle, so it is anonymous in effect.
   * Deleted notes (`/trash`) and byte telemetry (`/agent/stats`) stay with the real owner: a
   * demo visitor — or a caller with no token at all — gets `403 ERR|forbidden`.
   */
  function demoPrivateReadDenied(
    c: { text: (body: string, status: 403) => Response },
    auth: AuthIdentity | undefined,
  ): Response | null {
    if (!deps.readOnlyDemo) return null;
    if (!auth || auth.agentId === "demo-visitor") return c.text(errText("forbidden", 403).body, 403);
    return null;
  }

  /**
   * R3: count only admins that can still authenticate. An expired admin token cannot unlock the
   * workspace, so it must never stand in for the last live admin.
   */
  function tokenIsLive(expiresAt: string | null): boolean {
    if (!expiresAt) return true;
    const parsed = Date.parse(expiresAt);
    return !Number.isFinite(parsed) || parsed > Date.now();
  }

  async function countLiveAdmins(nowIso: string): Promise<number> {
    const admins = await deps.storage.first<{ c: number }>(
      "SELECT COUNT(*) AS c FROM agent_tokens WHERE role = 'admin' AND (expires_at IS NULL OR expires_at > ?)",
      [nowIso],
    );
    return admins?.c ?? 0;
  }

  // Moved out of the token section: the webhook routes answer the same admin-only question.
  const requireAdmin = async (c: {
    req: { header: (k: string) => string | undefined; method: string; path: string };
    set: (k: "auth", v: AuthIdentity) => void;
    get: (k: "auth") => AuthIdentity;
    text: (body: string, status: 403) => Response;
  }): Promise<Response | null> => {
    // A read-only demo never issues or lists tokens, whichever credential arrives.
    if (deps.readOnlyDemo) return c.text(errText("demo_read_only", 403).body, 403);
    // Authenticate as a plain read first, so a `read`/`write` token gets the honest
    // `admin_required` answer instead of `forbidden_read_only_token` on a GET.
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    if (c.get("auth").role !== "admin") return c.text(errText("admin_required", 403).body, 403);
    return null;
  };

  return {
    loginThrottle,
    ensureExtraTables,
    findHumanUser,
    humanSessionFor,
    issueHumanSession,
    authenticate,
    demoPrivateReadDenied,
    tokenIsLive,
    countLiveAdmins,
    requireAdmin,
  };
}
