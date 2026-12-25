-- What a Bot would do next that nobody asked for (docs/features/bots.md). An
-- open one past until_at is deleted; a refused one is kept, so that its Bot
-- does not suggest it again.
CREATE TABLE IF NOT EXISTS work_suggestions (
  id             TEXT PRIMARY KEY NOT NULL,
  owner_user_id  TEXT NOT NULL,
  bot_id         TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- Where it comes from: the top task, or the routine.
  task_id        TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  routine_id     TEXT REFERENCES scheduled_jobs(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  why            TEXT NOT NULL,
  detail         TEXT NOT NULL,
  -- The turn that wrote it.
  node_id        TEXT NOT NULL,
  turn_id        TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','started','dismissed')),
  until_at       INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,
  settled_at     INTEGER,
  CHECK ((task_id IS NULL) <> (routine_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_work_suggestions_bot ON work_suggestions (owner_user_id, bot_id, status);
