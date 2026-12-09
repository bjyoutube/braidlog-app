-- 0006: public share links.
--
-- A share is opt-in per note and revocable: `public_shares` holds one random token per memo.
-- `GET /api/v1/public/pages/:token` reads through it without a credential, and only the note
-- body — never the workspace, comments or neighbours. Deleting the row closes the link; a
-- trashed note answers 404 even while its token still exists.
--
-- Additive only: a deployment without this table keeps working (share routes answer 503).

CREATE TABLE IF NOT EXISTS public_shares (
  memo_id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_public_shares_token ON public_shares(token);
