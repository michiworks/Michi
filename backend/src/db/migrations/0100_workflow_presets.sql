-- Workflow presets (services/multiModel/graph/presetStore.ts): a workflow plan
-- the user saved from a run, run again with /<name> <task>. A preset belongs to
-- one workspace, or with workspace_id NULL to every workspace of its owner.
-- json is the preset (shared/src/multiModelPreset.ts) without its name and
-- revision, which are the row's. Overwriting a preset raises its revision.
CREATE TABLE IF NOT EXISTS workflow_presets (
  id            TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  workspace_id  TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  json          TEXT NOT NULL CHECK (json_valid(json) AND json_extract(json, '$.version') = 1),
  revision      INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
-- One name per owner and scope. A unique index treats NULLs as distinct, so the
-- presets of no workspace are keyed by ''.
CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_presets_name ON workflow_presets (owner_user_id, IFNULL(workspace_id, ''), name);
