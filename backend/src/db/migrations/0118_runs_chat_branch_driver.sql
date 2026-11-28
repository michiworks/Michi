-- Thread Run headers (services/runs/runSources.ts): a spawn_branches child chat
-- is a root thread Run driven by its own chat turns, the chat_branch driver.
-- SQLite cannot alter a CHECK, so runs is rebuilt with the same columns,
-- constraints and indexes and only that driver added.
DROP TABLE IF EXISTS runs_next;
CREATE TABLE runs_next (
  id                 TEXT PRIMARY KEY NOT NULL,
  owner_user_id      TEXT NOT NULL,
  workspace_id       TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  parent_run_id      TEXT,
  parent_attempt_id  TEXT,
  root_run_id        TEXT NOT NULL,
  executor           TEXT NOT NULL CHECK (executor IN ('headless', 'thread', 'script', 'observed')),
  skin               TEXT NOT NULL CHECK (skin IN ('task', 'workflow', 'compare')),
  driver             TEXT NOT NULL CHECK (driver IN ('agent_run', 'multi_model_v1', 'workflow_v3', 'observed_hub', 'history', 'chat_branch')),
  node_id            TEXT,
  caller_node_id     TEXT,
  caller_turn_id     TEXT,
  caller_message_id  TEXT,
  caller_tool_call_id TEXT,
  runtime            TEXT,
  native_id          TEXT,
  title              TEXT,
  status             TEXT NOT NULL CHECK (status IN (
    'proposed', 'queued', 'preparing', 'running', 'waiting', 'paused', 'idle', 'recovering',
    'completed', 'failed', 'cancelled', 'interrupted'
  )),
  waiting_reason     TEXT,
  active_attempt_id  TEXT,
  revision           INTEGER NOT NULL CHECK (revision >= 0),
  latest_event_seq   INTEGER NOT NULL DEFAULT -1 CHECK (latest_event_seq >= -1),
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  started_at         INTEGER,
  ended_at           INTEGER,
  expires_at         INTEGER,
  CHECK ((parent_run_id IS NULL) = (root_run_id = id)),
  CHECK (parent_run_id IS NULL OR parent_run_id <> id),
  CHECK ((ended_at IS NOT NULL) = (status IN ('completed', 'failed', 'cancelled', 'interrupted'))),
  CHECK (executor <> 'observed' OR (runtime IS NOT NULL AND native_id IS NOT NULL))
);
-- Foreign keys are on here: a header whose workspace is already gone (what
-- ON DELETE CASCADE would have removed) is not copied, so it cannot abort the
-- migration. Every other row is copied as it is.
INSERT INTO runs_next (id, owner_user_id, workspace_id, parent_run_id, parent_attempt_id, root_run_id, executor, skin, driver,
    node_id, caller_node_id, caller_turn_id, caller_message_id, caller_tool_call_id, runtime, native_id, title, status,
    waiting_reason, active_attempt_id, revision, latest_event_seq, created_at, updated_at, started_at, ended_at, expires_at)
  SELECT id, owner_user_id, workspace_id, parent_run_id, parent_attempt_id, root_run_id, executor, skin, driver,
    node_id, caller_node_id, caller_turn_id, caller_message_id, caller_tool_call_id, runtime, native_id, title, status,
    waiting_reason, active_attempt_id, revision, latest_event_seq, created_at, updated_at, started_at, ended_at, expires_at
  FROM runs
  WHERE workspace_id IN (SELECT id FROM workspaces);
DROP TABLE runs;
ALTER TABLE runs_next RENAME TO runs;

CREATE INDEX idx_runs_workspace ON runs(owner_user_id, workspace_id, updated_at DESC, id DESC);
CREATE INDEX idx_runs_root ON runs(root_run_id);
CREATE INDEX idx_runs_parent ON runs(parent_run_id);
CREATE INDEX idx_runs_caller_node ON runs(caller_node_id);
CREATE UNIQUE INDEX idx_runs_observed_native ON runs(owner_user_id, runtime, native_id) WHERE executor = 'observed';
