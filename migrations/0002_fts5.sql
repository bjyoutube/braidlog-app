-- Supernote v2 Optional FTS5 Acceleration (for Cloudflare D1 / FTS5-enabled SQLite)

CREATE VIRTUAL TABLE IF NOT EXISTS memos_fts USING fts5(
  memo_id UNINDEXED,
  title,
  content,
  tags,
  tokenize = 'unicode61'
);

CREATE TRIGGER IF NOT EXISTS memos_ai AFTER INSERT ON memos BEGIN
  INSERT INTO memos_fts(memo_id, title, content, tags)
  VALUES (new.id, new.title, new.content, new.tags_json);
END;

CREATE TRIGGER IF NOT EXISTS memos_au AFTER UPDATE ON memos BEGIN
  DELETE FROM memos_fts WHERE memo_id = old.id;
  INSERT INTO memos_fts(memo_id, title, content, tags)
  VALUES (new.id, new.title, new.content, new.tags_json);
END;

CREATE TRIGGER IF NOT EXISTS memos_ad AFTER DELETE ON memos BEGIN
  DELETE FROM memos_fts WHERE memo_id = old.id;
END;
