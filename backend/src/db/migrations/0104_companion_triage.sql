-- A judgement belongs to the currently observed version. A held notification
-- and one actually handed to attention are distinct even when both are settled.
ALTER TABLE companion_items ADD COLUMN triage_json TEXT;
ALTER TABLE companion_items ADD COLUMN triage_notice TEXT;
-- Only the user's feedback needs to survive a new message in the same item.
CREATE TABLE companion_triage_feedback (
  id INTEGER PRIMARY KEY, owner_user_id TEXT NOT NULL DEFAULT 'local-user', item_id TEXT NOT NULL,
  version TEXT NOT NULL, reason TEXT NOT NULL, title TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE(owner_user_id, item_id, version)
);
