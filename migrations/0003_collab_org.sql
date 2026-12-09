-- Braidlog 0003 — folders, pin/archive, activity log and token expiry.
-- Additive only: older clients that never send `folder`, `pinned` or `expires_in_days`
-- keep working because every column has a default and every new field is optional.

ALTER TABLE memos ADD COLUMN folder TEXT NOT NULL DEFAULT '';
ALTER TABLE memos ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_tokens ADD COLUMN expires_at TEXT;

CREATE INDEX IF NOT EXISTS idx_memos_folder_updated
  ON memos(folder, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_memos_pinned_updated
  ON memos(pinned, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_memos_actor_updated
  ON memos(last_actor, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_snapshots_created_at
  ON memo_snapshots(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_comments_created_at
  ON comments(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stats_created
  ON agent_api_stats(created_at);
