import type { DatabaseSync } from "node:sqlite";

/**
 * The human sign-in tables from `migrations/0005_human_auth.sql`, as plain statements.
 *
 * D1 normally gets this file through `wrangler d1 migrations apply`, but that command needs the
 * D1 permission on the API token, which a deploy-only token does not have. So the Worker also
 * hands these statements to `env.DB.exec()` once per isolate the first time a person signs in:
 * every statement is `IF NOT EXISTS`, so a database that already ran the migration pays nothing.
 * `migrations/0005_human_auth.sql` and this constant must stay in step.
 */
export const HUMAN_AUTH_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS human_users (
     username TEXT PRIMARY KEY, agent_id TEXT NOT NULL,
     role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('read', 'write', 'admin')),
     algo TEXT NOT NULL DEFAULT 'pbkdf2-sha256', iterations INTEGER NOT NULL,
     salt TEXT NOT NULL, password_hash TEXT NOT NULL,
     created_at TEXT NOT NULL, updated_at TEXT NOT NULL, password_changed_at TEXT)`,
  "CREATE INDEX IF NOT EXISTS idx_human_users_agent ON human_users(agent_id)",
  `CREATE TABLE IF NOT EXISTS human_sessions (
     id TEXT PRIMARY KEY, username TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL, expires_at TEXT, last_seen_at TEXT)`,
  "CREATE INDEX IF NOT EXISTS idx_human_sessions_username ON human_sessions(username)",
];

/** One string for D1's multi-statement `exec()`. */
export const HUMAN_AUTH_SQL = HUMAN_AUTH_DDL.join(";\n") + ";";

/**
 * The public-share table from `migrations/0006_public_share.sql`, created the same on-demand way
 * as the human tables above (the D1 migration is the normal path).
 */
export const SHARE_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS public_shares (
     memo_id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS idx_public_shares_token ON public_shares(token)",
];

/**
 * Additive schema for the "collaboration & organisation" batch (mirrors
 * `migrations/0003_collab_org.sql`). D1 applies that file through
 * `wrangler d1 migrations apply`; a Node SQLite database (local server, every
 * contract test) has no migration bookkeeping, so the columns are added here
 * only when they are missing. Both paths converge on the same schema.
 */
export function ensureCollabSchema(db: DatabaseSync): void {
  const tableColumns = (table: string): string[] => {
    try {
      return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>)
        .map((row) => String(row.name ?? ""))
        .filter(Boolean);
    } catch {
      return [];
    }
  };

  const memoColumns = tableColumns("memos");
  if (memoColumns.length > 0) {
    if (!memoColumns.includes("folder")) {
      db.exec("ALTER TABLE memos ADD COLUMN folder TEXT NOT NULL DEFAULT ''");
    }
    if (!memoColumns.includes("pinned")) {
      db.exec("ALTER TABLE memos ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
    }
    // 0007: the per-memo AI insight survives a reload and knows which version it describes.
    if (!memoColumns.includes("insight_md")) {
      db.exec("ALTER TABLE memos ADD COLUMN insight_md TEXT");
    }
    if (!memoColumns.includes("insight_version")) {
      db.exec("ALTER TABLE memos ADD COLUMN insight_version INTEGER");
    }
    if (!memoColumns.includes("insight_updated_at")) {
      db.exec("ALTER TABLE memos ADD COLUMN insight_updated_at TEXT");
    }
  }

  const tokenColumns = tableColumns("agent_tokens");
  if (tokenColumns.length > 0 && !tokenColumns.includes("expires_at")) {
    db.exec("ALTER TABLE agent_tokens ADD COLUMN expires_at TEXT");
  }

  db.exec(
    [
      "CREATE INDEX IF NOT EXISTS idx_memos_folder_updated ON memos(folder, updated_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_memos_pinned_updated ON memos(pinned, updated_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_memos_actor_updated ON memos(last_actor, updated_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_snapshots_created_at ON memo_snapshots(created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_comments_created_at ON comments(created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_stats_created ON agent_api_stats(created_at)",
      // 0004 (real-time + indexed wikilink lookup), mirrored for a Node SQLite database.
      "CREATE TABLE IF NOT EXISTS wikilink_refs (src_id TEXT NOT NULL, title_key TEXT NOT NULL, PRIMARY KEY (src_id, title_key))",
      "CREATE INDEX IF NOT EXISTS idx_wikilink_refs_title ON wikilink_refs(title_key)",
      `CREATE TABLE IF NOT EXISTS webhooks (
         id TEXT PRIMARY KEY, url TEXT NOT NULL, events TEXT NOT NULL DEFAULT '[]',
         secret TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
         created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
         last_status INTEGER, last_delivery_at TEXT, last_error TEXT)`,
      "CREATE INDEX IF NOT EXISTS idx_webhooks_active ON webhooks(active)",
      // 0005 (human sign-in), mirrored for a Node SQLite database.
      ...HUMAN_AUTH_DDL,
      // 0006 (public share links).
      ...SHARE_DDL,
    ].join(";\n") + ";",
  );
}
