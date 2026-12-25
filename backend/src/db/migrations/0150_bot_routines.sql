-- The schedule stays on scheduled_jobs. Only an interrupted occurrence and
-- its single retry / human answer live here, across scheduler restarts.
CREATE TABLE bot_routine_state (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES scheduled_jobs(id) ON DELETE CASCADE,
  retry_of TEXT,
  resume_at INTEGER,
  cause_ref TEXT,
  question TEXT,
  detail TEXT,
  task_id TEXT,
  decision_id TEXT,
  catchup INTEGER NOT NULL DEFAULT 0 CHECK (catchup IN (0, 1))
);
CREATE INDEX idx_bot_routine_cause ON bot_routine_state(cause_ref) WHERE cause_ref IS NOT NULL;
ALTER TABLE scheduled_job_runs ADD COLUMN routine_outcome TEXT
  CHECK (routine_outcome IS NULL OR routine_outcome IN ('nothing', 'spoke', 'recovered', 'failed', 'missed'));
-- 1 while what a run said is still to be posted into its Bot's conversation.
ALTER TABLE scheduled_job_runs ADD COLUMN routine_news INTEGER NOT NULL DEFAULT 0 CHECK (routine_news IN (0, 1));
CREATE INDEX idx_scheduled_job_runs_routine_news ON scheduled_job_runs(job_id) WHERE routine_news = 1;
ALTER TABLE scheduled_jobs ADD COLUMN routine_from TEXT CHECK (routine_from IS NULL OR json_valid(routine_from));
UPDATE scheduled_jobs SET owner_user_id=(SELECT owner_user_id FROM bots WHERE bots.id=scheduled_jobs.bot_id)
  WHERE bot_id IS NOT NULL AND owner_user_id IS NULL;
CREATE TABLE bot_routine_misses (
  job_id TEXT NOT NULL REFERENCES scheduled_jobs(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  PRIMARY KEY (job_id, at)
);
