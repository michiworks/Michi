-- What a Bot changed in a page it made because of a comment there: only the
-- words of that place, before and as each version, so a person can swap them
-- where they stand (docs/features/bots.md). Rows past a week are deleted; the
-- file stays as it was last picked.
CREATE TABLE IF NOT EXISTS work_edits (
  id            TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL,
  task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  page_id       TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  note_id       TEXT NOT NULL,
  anchor        TEXT CHECK (anchor IS NULL OR json_valid(anchor)),
  before        TEXT NOT NULL,
  versions      TEXT NOT NULL CHECK (json_valid(versions)),
  -- What to call each version when its text is code, not words.
  names         TEXT CHECK (names IS NULL OR json_valid(names)),
  -- An index into versions; -1 is before.
  picked        INTEGER NOT NULL DEFAULT 0 CHECK (picked >= -1),
  lead          TEXT NOT NULL,
  trail         TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_work_edits_page ON work_edits (page_id, created_at);
CREATE INDEX IF NOT EXISTS idx_work_edits_age ON work_edits (created_at);
