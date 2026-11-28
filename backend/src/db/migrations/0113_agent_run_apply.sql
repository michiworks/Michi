-- Apply or Discard of a worktree Agent Run's changes (U12), for any Agent Run.
-- apply_json: the files changed, their line counts, and the files that conflicted.
ALTER TABLE agent_runs ADD COLUMN apply_status TEXT
  CHECK (apply_status IS NULL OR apply_status IN ('pending','applied','discarded','conflict'));
ALTER TABLE agent_runs ADD COLUMN apply_json TEXT CHECK (apply_json IS NULL OR json_valid(apply_json));
