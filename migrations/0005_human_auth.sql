-- 0005: human sign-in (username + password) on top of the agent-token model.
--
-- Humans no longer paste a Bearer token into the web UI: they log in with a username and a
-- password. `human_users` holds the credential (PBKDF2-SHA256, per-user salt, work factor
-- stored per row so it can be raised later) and `human_sessions` holds the short-lived
-- tokens a successful login hands out. Agent tokens stay exactly as they were: an agent is
-- still invited with `POST /api/v1/tokens`, and MCP/Bearer auth is unchanged.
--
-- Additive only. A pre-0005 database keeps working for agents; the human routes answer
-- 503 ERR|human_auth_unavailable until this file is applied.

CREATE TABLE IF NOT EXISTS human_users (
  username TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('read', 'write', 'admin')),
  algo TEXT NOT NULL DEFAULT 'pbkdf2-sha256',
  iterations INTEGER NOT NULL,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  password_changed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_human_users_agent
  ON human_users(agent_id);

CREATE TABLE IF NOT EXISTS human_sessions (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_seen_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_human_sessions_username
  ON human_sessions(username);
