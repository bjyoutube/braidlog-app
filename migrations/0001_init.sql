-- Supernote v2 Clean-room SQLite/D1 Schema (7 tables + FTS5)

CREATE TABLE IF NOT EXISTS memos (
  id TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  summary_l0 TEXT NOT NULL DEFAULT '',
  headings_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  last_actor TEXT NOT NULL DEFAULT 'owner',
  status TEXT NOT NULL DEFAULT 'normal' CHECK (status IN ('normal', 'archived', 'trashed')),
  ingest_hash TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_memos_ingest_hash
  ON memos(ingest_hash)
  WHERE ingest_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_memos_status_updated
  ON memos(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS memo_snapshots (
  id TEXT PRIMARY KEY,
  memo_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_snapshots_memo
  ON memo_snapshots(memo_id, version DESC);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  memo_id TEXT NOT NULL,
  content TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'concept',
  valid_from TEXT,
  valid_until TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS edges (
  id TEXT PRIMARY KEY,
  src_id TEXT NOT NULL,
  rel TEXT NOT NULL,
  dst_id TEXT NOT NULL,
  cardinality TEXT NOT NULL DEFAULT 'single' CHECK (cardinality IN ('single', 'multi')),
  valid_from TEXT,
  valid_until TEXT,
  superseded_by TEXT,
  memo_id TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_edges_active
  ON edges(src_id, rel, valid_until, superseded_by);

CREATE TABLE IF NOT EXISTS agent_tokens (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('read', 'write', 'admin')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_api_stats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  method TEXT NOT NULL,
  status INTEGER NOT NULL,
  req_bytes INTEGER NOT NULL DEFAULT 0,
  res_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
