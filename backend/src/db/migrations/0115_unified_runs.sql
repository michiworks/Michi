CREATE TABLE runs (
  id                 TEXT PRIMARY KEY NOT NULL,
  owner_user_id      TEXT NOT NULL,
  workspace_id       TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  parent_run_id      TEXT,
  parent_attempt_id  TEXT,
  root_run_id        TEXT NOT NULL,
  executor           TEXT NOT NULL CHECK (executor IN ('headless', 'thread', 'script', 'observed')),
  skin               TEXT NOT NULL CHECK (skin IN ('task', 'workflow', 'compare')),
  driver             TEXT NOT NULL CHECK (driver IN ('agent_run', 'multi_model_v1', 'workflow_v3', 'observed_hub', 'history')),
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

CREATE INDEX idx_runs_workspace ON runs(owner_user_id, workspace_id, updated_at DESC, id DESC);
CREATE INDEX idx_runs_root ON runs(root_run_id);
CREATE INDEX idx_runs_parent ON runs(parent_run_id);
CREATE INDEX idx_runs_caller_node ON runs(caller_node_id);
CREATE UNIQUE INDEX idx_runs_observed_native ON runs(owner_user_id, runtime, native_id) WHERE executor = 'observed';
