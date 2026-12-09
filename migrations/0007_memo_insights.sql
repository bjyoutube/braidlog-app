-- Persistent per-memo AI insight (2026-12-09).
--
-- The insight panel used to live in React state, so switching notes or reloading threw it away
-- and the only way back was to spend another model call. It now belongs to the note: the text,
-- the version it was generated from (a later edit makes it stale) and when it was generated.
ALTER TABLE memos ADD COLUMN insight_md TEXT;
ALTER TABLE memos ADD COLUMN insight_version INTEGER;
ALTER TABLE memos ADD COLUMN insight_updated_at TEXT;
