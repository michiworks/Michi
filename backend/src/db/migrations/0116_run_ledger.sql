-- Shadow accounting can start before the unified Run header is available.
CREATE TABLE run_budgets (
  root_run_id TEXT PRIMARY KEY NOT NULL,
  limits_json TEXT NOT NULL CHECK (json_valid(limits_json)),
  started_at INTEGER NOT NULL
);

CREATE TABLE run_admissions (
  run_id TEXT NOT NULL,
  task_key TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  root_run_id TEXT NOT NULL REFERENCES run_budgets(root_run_id),
  chat_scope TEXT,
  state TEXT NOT NULL CHECK (state IN ('reserved', 'active', 'released')),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  created_at INTEGER NOT NULL,
  released_at INTEGER,
  UNIQUE (run_id, task_key, attempt_id),
  CHECK ((state = 'released') = (released_at IS NOT NULL))
);
CREATE INDEX idx_run_admissions_root_state ON run_admissions(root_run_id, state);
CREATE INDEX idx_run_admissions_chat_state ON run_admissions(chat_scope, state);

CREATE TABLE run_usage (
  run_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  tokens INTEGER NOT NULL CHECK (typeof(tokens) = 'integer' AND tokens >= 0),
  spend_micros INTEGER NOT NULL CHECK (typeof(spend_micros) = 'integer' AND spend_micros >= 0),
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, attempt_id, source_key)
);
