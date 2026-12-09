-- 0004: real-time notifications + an indexed wikilink reverse lookup.
--
-- `wikilink_refs` records every `[[Title]]` a note mentions (case/space-insensitive key), so
-- creating that title later resolves its inbound sources with an index hit instead of scanning
-- every note body with `instr()` (Roadmap performance item).
CREATE TABLE IF NOT EXISTS wikilink_refs (
  src_id TEXT NOT NULL,
  title_key TEXT NOT NULL,
  PRIMARY KEY (src_id, title_key)
);
CREATE INDEX IF NOT EXISTS idx_wikilink_refs_title ON wikilink_refs(title_key);

-- Registered webhook endpoints. `events` is a JSON array of ChangeEventType values, or `[]`
-- for "every event". The signing secret is shown once at creation and never returned again.
CREATE TABLE IF NOT EXISTS webhooks (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT '[]',
  secret TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_status INTEGER,
  last_delivery_at TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_webhooks_active ON webhooks(active);
