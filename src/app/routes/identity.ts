// Who you are: sign-in, sessions, admin user management and tokens.
import { TOKEN_PREFIX, AGENT_ID_RE, TOKEN_ROLES } from "../constants.js";
import { errText } from "../errors.js";
import { randomHex } from "../http/keys.js";
import { sha256Hex } from "../../lib/note-utils.js";
import { changeFeed } from "../../lib/change-feed.js";
import { DUMMY_PASSWORD_RECORD, USERNAME_RE, hashPassword, normalizeUsername, passwordProblem, verifyPassword } from "../../lib/human-auth.js";
import type { HumanUserRow } from "../auth.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

export function registerIdentityRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, forgetHumanActorCache, loginThrottle, ensureExtraTables, findHumanUser, issueHumanSession, authenticate, requireAdmin } = ctx;

    // 2a. Who am I — the web UI asks once per token so it can show admin-only controls.
    app.get(`${prefix}/auth/me`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const auth = c.get("auth");
      return c.json({
        ok: true,
        agent_id: auth.agentId,
        role: auth.role,
        ...(auth.username ? { username: auth.username, auth_kind: "human" as const } : { auth_kind: "agent" as const }),
        read_only_demo: Boolean(deps.readOnlyDemo),
      });
    });

    // 2a.2 Human sign-in: { username, password } -> a session token that behaves like a Bearer
    // token. The password only ever travels here and on change-password. Agents never take this
    // path (they are invited with an admin-minted token), so the workspace can keep one door for
    // people and one for machines.
    app.post(`${prefix}/auth/login`, async (c) => {
      // The answer carries a live session token: no browser, proxy or CDN may keep a copy.
      c.header("Cache-Control", "no-store");
      if (deps.readOnlyDemo) return c.text(errText("demo_read_only", 403).body, 403);
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      const body = (await c.req.json().catch(() => null)) as { username?: unknown; password?: unknown } | null;
      const username = typeof body?.username === "string" ? normalizeUsername(body.username) : "";
      const password = typeof body?.password === "string" ? body.password : "";
      if (!username || !password || username.length > 64 || password.length > 200) {
        return c.text(errText("invalid_credentials", 401).body, 401);
      }
      // `CF-Connecting-IP` is set by the edge and cannot be spoofed by the caller. The forwarded
      // headers are only read when the deployment says a trusted proxy sits in front of it.
      const ip = deps.trustProxy
        ? c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? c.req.header("x-real-ip") ?? "local"
        : c.req.header("cf-connecting-ip") ?? "local";
      const throttleKey = `${ip}|${username}`;
      // Reserve the slot before hashing: a burst of parallel guesses all waiting on PBKDF2 used
      // to pass the old check-then-fail test before any of them counted as a failure.
      const waitMs = loginThrottle.reserve(throttleKey);
      if (waitMs > 0) {
        return c.text(errText("too_many_attempts", 429).body, 429);
      }
      let user: HumanUserRow | null;
      try {
        user = await findHumanUser(username);
      } catch {
        return c.text(errText("human_auth_unavailable", 503).body, 503);
      }
      // Unknown username still pays the same PBKDF2 cost as a real one, so response time does
      // not tell an attacker which account exists.
      const okPassword = await verifyPassword(password, user ?? DUMMY_PASSWORD_RECORD);
      if (!user || !okPassword) {
        // The attempt is already counted; failing again would spend two slots on one guess.
        return c.text(errText("invalid_credentials", 401).body, 401);
      }
      loginThrottle.reset(throttleKey);
      const session = await issueHumanSession(user.username);
      return c.json({
        ok: true,
        token: session.token,
        agent_id: user.agent_id,
        role: user.role,
        username: user.username,
        expires_at: session.expires_at,
      });
    });

    // 2a.3 Logout — drops the session token that made this request (an agent token cannot be
    // logged out this way; an admin revokes it through /tokens).
    app.post(`${prefix}/auth/logout`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const auth = c.get("auth");
      if (!auth.sessionId) return c.json({ ok: true, revoked: 0 });
      const res = await deps.storage.execute("DELETE FROM human_sessions WHERE id = ?", [auth.sessionId]);
      // The row is gone, but a stream that token opened would keep receiving events; close it
      // in the same request that revoked the credential.
      const streams = changeFeed.closeForCredentials({ sessionIds: [auth.sessionId] });
      return c.json({ ok: true, revoked: res.changes ?? 0, streams_closed: streams });
    });

    // 2a.4 Change password — the current password is required even though the caller is already
    // signed in, so a borrowed phone cannot silently take the account. Other devices' sessions
    // are dropped: the new password means a fresh start on every device.
    app.post(`${prefix}/auth/change-password`, async (c) => {
      if (deps.readOnlyDemo) return c.text(errText("demo_read_only", 403).body, 403);
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      if (!auth.username) return c.text(errText("human_session_required", 403).body, 403);
      const body = (await c.req.json().catch(() => null)) as {
        current_password?: unknown;
        new_password?: unknown;
      } | null;
      const current = typeof body?.current_password === "string" ? body.current_password : "";
      const next = typeof body?.new_password === "string" ? body.new_password : "";
      const problem = passwordProblem(next);
      if (problem) return c.text(errText(problem === "too_short" ? "password_too_short" : "password_too_long", 400).body, 400);
      const user = await findHumanUser(auth.username).catch(() => null);
      if (!user) return c.text(errText("human_session_required", 403).body, 403);
      if (!(await verifyPassword(current, user))) {
        return c.text(errText("invalid_credentials", 401).body, 401);
      }
      const hashed = await hashPassword(next);
      const now = new Date().toISOString();
      await deps.storage.execute(
        "UPDATE human_users SET algo = ?, iterations = ?, salt = ?, password_hash = ?, updated_at = ?, password_changed_at = ? WHERE username = ?",
        [hashed.algo, hashed.iterations, hashed.salt, hashed.password_hash, now, now, user.username],
      );
      const revokedRows = await deps.storage
        .query<{ id: string }>("SELECT id FROM human_sessions WHERE username = ? AND id <> ?", [user.username, auth.sessionId ?? ""])
        .catch(() => [] as Array<{ id: string }>);
      const revoked = await deps.storage
        .execute("DELETE FROM human_sessions WHERE username = ? AND id <> ?", [user.username, auth.sessionId ?? ""])
        .catch(() => ({ changes: 0 }));
      // Those devices are signed out; their open event streams end with them.
      const streams = changeFeed.closeForCredentials({ sessionIds: revokedRows.map((row) => row.id) });
      return c.json({
        ok: true,
        username: user.username,
        sessions_revoked: revoked.changes ?? 0,
        streams_closed: streams,
      });
    });

    // 2a.5 Human accounts (admin only). There is normally exactly one person here; the route
    // exists so an owner can create or reset their own account from an agent, and so the first
    // password can be seeded without hand-writing hashes.
    app.get(`${prefix}/auth/users`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      let rows: Array<{ username: string; agent_id: string; role: string; created_at: string; updated_at: string; password_changed_at: string | null }>;
      try {
        rows = await deps.storage.query(
          "SELECT username, agent_id, role, created_at, updated_at, password_changed_at FROM human_users ORDER BY username ASC",
        );
      } catch {
        return c.json({ ok: true, total: 0, items: [], migration_pending: true });
      }
      return c.json({ ok: true, total: rows.length, items: rows });
    });

    app.post(`${prefix}/auth/users`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      const body = (await c.req.json().catch(() => null)) as {
        username?: unknown;
        password?: unknown;
        agent_id?: unknown;
        role?: unknown;
      } | null;
      const username = typeof body?.username === "string" ? normalizeUsername(body.username) : "";
      const password = typeof body?.password === "string" ? body.password : "";
      if (!USERNAME_RE.test(username)) return c.text(errText("invalid_username", 400).body, 400);
      const problem = passwordProblem(password);
      if (problem) {
        return c.text(errText(problem === "too_short" ? "password_too_short" : "password_too_long", 400).body, 400);
      }
      const agentId = typeof body?.agent_id === "string" && body.agent_id.trim() ? body.agent_id.trim() : username;
      if (!AGENT_ID_RE.test(agentId)) return c.text(errText("invalid_agent_id", 400).body, 400);
      // An unknown role used to fall back to `admin`: a typo became the widest permission there
      // is. Only an absent role defaults (to admin, the single-person case); a wrong one is 400.
      if (body?.role !== undefined && (typeof body.role !== "string" || !TOKEN_ROLES.has(body.role))) {
        return c.text(errText("invalid_role", 400).body, 400);
      }
      const role = typeof body?.role === "string" ? (body.role as "read" | "write" | "admin") : "admin";
      const existing = await findHumanUser(username).catch(() => null);
      const hashed = await hashPassword(password);
      const now = new Date().toISOString();
      if (existing) {
        await deps.storage.execute(
          "UPDATE human_users SET agent_id = ?, role = ?, algo = ?, iterations = ?, salt = ?, password_hash = ?, updated_at = ?, password_changed_at = ? WHERE username = ?",
          [agentId, role, hashed.algo, hashed.iterations, hashed.salt, hashed.password_hash, now, now, username],
        );
        // A reset invalidates every open session for that person.
        await deps.storage.execute("DELETE FROM human_sessions WHERE username = ?", [username]).catch(() => ({ changes: 0 }));
        forgetHumanActorCache();
        return c.json({ ok: true, username, agent_id: agentId, role, created: false });
      }
      await deps.storage.execute(
        "INSERT INTO human_users (username, agent_id, role, algo, iterations, salt, password_hash, created_at, updated_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [username, agentId, role, hashed.algo, hashed.iterations, hashed.salt, hashed.password_hash, now, now, now],
      );
      forgetHumanActorCache();
      return c.json({ ok: true, username, agent_id: agentId, role, created: true }, 201);
    });
}

export function registerTokenRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, tokenIsLive, countLiveAdmins, requireAdmin } = ctx;

    // 2b. Token management (admin only). The plaintext token is returned once, on creation;
    // every read path answers id/agent_id/role/created_at so a hash can never leak.
    app.get(`${prefix}/tokens`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const rows = await deps.storage.query<{
        id: string;
        agent_id: string;
        role: string;
        created_at: string;
        expires_at: string | null;
      }>("SELECT id, agent_id, role, created_at, expires_at FROM agent_tokens ORDER BY created_at ASC, id ASC");
      // `expired` is derived here so a manage-access list does not have to re-implement the
      // clock comparison the auth path uses.
      const now = Date.now();
      const items = rows.map((row) => ({
        ...row,
        expired: row.expires_at ? Date.parse(row.expires_at) <= now : false,
      }));
      return c.json({ ok: true, total: items.length, items });
    });

    app.post(`${prefix}/tokens`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const body = (await c.req.json().catch(() => null)) as { agent_id?: unknown; role?: unknown; expires_in_days?: unknown } | null;
      const agentId = typeof body?.agent_id === "string" ? body.agent_id.trim() : "";
      const role = body?.role;
      if (!agentId || agentId.length > 64 || !AGENT_ID_RE.test(agentId)) {
        return c.text(errText("invalid_agent_id", 400).body, 400);
      }
      if (typeof role !== "string" || !TOKEN_ROLES.has(role)) {
        return c.text(errText("invalid_role", 400).body, 400);
      }
      // `null` / `0` / omitted = never expires; anything else is a day count up to 10 years.
      const rawExpiry = body?.expires_in_days;
      let expiresAt: string | null = null;
      if (rawExpiry !== undefined && rawExpiry !== null) {
        const days = Number(rawExpiry);
        if (!Number.isInteger(days) || days < 0 || days > 3650) {
          return c.text(errText("invalid_expiry", 400).body, 400);
        }
        if (days > 0) expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
      }
      // `agent_tokens.agent_id` is UNIQUE: one live token per agent id. Rotating means
      // revoking the old token first, which never silently revives a leaked one.
      const clash = await deps.storage.first<{ id: string }>("SELECT id FROM agent_tokens WHERE agent_id = ?", [agentId]);
      if (clash) return c.text(errText("agent_exists", 409).body, 409);
      const token = `${TOKEN_PREFIX}${randomHex(16)}`;
      const tokenHash = await sha256Hex(token);
      const id = crypto.randomUUID();
      try {
        await deps.storage.execute(
          "INSERT INTO agent_tokens (id, agent_id, token_hash, role, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
          [id, agentId, tokenHash, role, new Date().toISOString(), expiresAt],
        );
      } catch {
        return c.text(errText("agent_exists", 409).body, 409);
      }
      return c.json({ ok: true, id, agent_id: agentId, role, expires_at: expiresAt, token }, 201);
    });

    app.patch(`${prefix}/tokens/:id`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<{ id: string; agent_id: string; role: string; expires_at: string | null }>(
        "SELECT id, agent_id, role, expires_at FROM agent_tokens WHERE id = ?",
        [id],
      );
      if (!row) return c.text(errText("token_not_found", 404).body, 404);
      const body = (await c.req.json().catch(() => null)) as { role?: unknown } | null;
      const role = body?.role;
      if (typeof role !== "string" || !TOKEN_ROLES.has(role)) {
        return c.text(errText("invalid_role", 400).body, 400);
      }
      if (row.role === "admin" && role !== "admin" && tokenIsLive(row.expires_at)) {
        if ((await countLiveAdmins(new Date().toISOString())) <= 1) {
          return c.text(errText("last_admin_protected", 409).body, 409);
        }
      }
      await deps.storage.execute("UPDATE agent_tokens SET role = ? WHERE id = ?", [role, id]);
      return c.json({ ok: true, id: row.id, agent_id: row.agent_id, role });
    });

    app.delete(`${prefix}/tokens/:id`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<{ id: string; agent_id: string; role: string; expires_at: string | null }>(
        "SELECT id, agent_id, role, expires_at FROM agent_tokens WHERE id = ?",
        [id],
      );
      if (!row) return c.text(errText("token_not_found", 404).body, 404);
      // R3: revoking an already-expired admin leaves the workspace exactly as locked as it was,
      // so only a live admin counts — and only a live one is protected.
      if (row.role === "admin" && tokenIsLive(row.expires_at)) {
        if ((await countLiveAdmins(new Date().toISOString())) <= 1) {
          return c.text(errText("last_admin_protected", 409).body, 409);
        }
      }
      await deps.storage.execute("DELETE FROM agent_tokens WHERE id = ?", [id]);
      return c.json({ ok: true, id: row.id, agent_id: row.agent_id, revoked: 1 });
    });

    // 2c. Trash — authenticated read+ only. Deliberately NOT a public demo path: a
    // deleted note is still the owner's data, and `READ_ONLY_DEMO` does not open it.
}
