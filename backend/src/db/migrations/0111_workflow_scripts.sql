-- Script workflows (shared/src/workflowScript.ts). A run is a multi_model_runs row
-- (plan_json version 3, kind 'script'); these tables hold what its runner writes.

-- One row per effect the script called (agent, say, gate, waitFor, now, random,
-- workflow), in completion order. A replay returns the stored result for a key it
-- has seen; a key the log does not have past its end is a run that went another way.
CREATE TABLE workflow_effects (
  run_id        TEXT NOT NULL REFERENCES multi_model_runs(id) ON DELETE CASCADE,
  seq           INTEGER NOT NULL,              -- completion order
  key           TEXT NOT NULL,                 -- kind|role|args hash|occurrence
  kind          TEXT NOT NULL CHECK (kind IN ('agent','say','gate','wait','now','random','workflow')),
  role          TEXT,
  phase         TEXT,                          -- title of a meta.phases entry
  node_id       TEXT NOT NULL,                 -- the run card node
  parent_node_id TEXT,                         -- its loop, parallel or group node
  status        TEXT NOT NULL CHECK (status IN ('pending','running','waiting','completed','failed','skipped','cancelled')),
  agent_run_id  TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
  thread_node_id TEXT REFERENCES nodes(id) ON DELETE SET NULL,
  turn_id       TEXT,
  request_json  TEXT NOT NULL CHECK (json_valid(request_json)),   -- the whole prompt, schema and options
  result_json   TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
  error         TEXT,
  usage_json    TEXT CHECK (usage_json IS NULL OR json_valid(usage_json)),
  started_at    INTEGER, ended_at INTEGER,
  PRIMARY KEY (run_id, seq),
  UNIQUE (run_id, key)
);
CREATE INDEX idx_workflow_effects_agent_run ON workflow_effects (agent_run_id) WHERE agent_run_id IS NOT NULL;

-- The run's latest VM snapshot, overwritten after each settled effect and deleted when the run ends.
CREATE TABLE workflow_snapshots (
  run_id         TEXT PRIMARY KEY REFERENCES multi_model_runs(id) ON DELETE CASCADE,
  runner_version TEXT NOT NULL,                -- sha256 of the wasm and the prelude version
  effect_seq     INTEGER NOT NULL,             -- effects completed when it was taken
  bytes          BLOB NOT NULL,                -- the gzipped VM snapshot
  created_at     INTEGER NOT NULL
);

-- waitFor's external waits, which the wait scheduler checks when due.
CREATE TABLE workflow_waits (
  run_id        TEXT NOT NULL REFERENCES multi_model_runs(id) ON DELETE CASCADE,
  effect_key    TEXT NOT NULL,
  source        TEXT NOT NULL CHECK (source IN ('cr','pipeline','time')),
  query_json    TEXT NOT NULL CHECK (json_valid(query_json)),     -- CR and condition, pipeline and stage
  label         TEXT NOT NULL,                                    -- what the card says it waits for
  link          TEXT,
  next_check_at INTEGER NOT NULL,
  give_up_at    INTEGER,
  last_check_at INTEGER, last_outcome TEXT, polls INTEGER NOT NULL DEFAULT 0,
  paused_since  INTEGER,                      -- set while Authentication is expired: give_up_at moves on by the pause
  done_at       INTEGER,
  PRIMARY KEY (run_id, effect_key)
);
CREATE INDEX idx_workflow_waits_due ON workflow_waits (next_check_at) WHERE done_at IS NULL;

-- The Agent Run a script step started, and which effect it is.
ALTER TABLE agent_runs ADD COLUMN workflow_run_id TEXT REFERENCES multi_model_runs(id) ON DELETE SET NULL;
ALTER TABLE agent_runs ADD COLUMN workflow_effect_key TEXT;
CREATE INDEX idx_agent_runs_workflow ON agent_runs (workflow_run_id) WHERE workflow_run_id IS NOT NULL;
