-- Pages upkeep's editor pass (services/metaAgent/homeEdit.ts): a home run that
-- reads a workspace home as a whole and tidies it, separate from the
-- per-conversation writes. SQLite cannot alter a CHECK, so the table is rebuilt
-- with the same columns, keys and index and 'home-edit' added to its kinds.
DROP TABLE IF EXISTS meta_agent_home_runs_next;
CREATE TABLE meta_agent_home_runs_next (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('first-run','home-summary','home-edit')),
  owner_user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  target_page_id TEXT NOT NULL,
  fingerprint TEXT,
  state TEXT NOT NULL CHECK(state IN ('active','written','no_change','failed','superseded')),
  payload_hash TEXT,
  result_json TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  rewrote_blocks_json TEXT,
  UNIQUE(job_id, run_id)
);
-- A row whose workspace is gone is dropped, as ON DELETE CASCADE would have done,
-- so stale rows from a database that once ran without foreign keys cannot abort this.
INSERT INTO meta_agent_home_runs_next (id, kind, owner_user_id, workspace_id, job_id, run_id, target_page_id, fingerprint, state,
  payload_hash, result_json, error, created_at, updated_at, rewrote_blocks_json)
  SELECT id, kind, owner_user_id, workspace_id, job_id, run_id, target_page_id, fingerprint, state,
    payload_hash, result_json, error, created_at, updated_at, rewrote_blocks_json
  FROM meta_agent_home_runs WHERE workspace_id IN (SELECT id FROM workspaces);
DROP TABLE meta_agent_home_runs;
ALTER TABLE meta_agent_home_runs_next RENAME TO meta_agent_home_runs;
CREATE INDEX IF NOT EXISTS idx_meta_agent_home_runs_owner_created ON meta_agent_home_runs(owner_user_id, kind, state, created_at);
