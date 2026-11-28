-- The workflow template versions the user trusted: one per name, overwritten when
-- trusted again. A template whose file no longer has this sha256 is not trusted.
-- Only the UI writes these rows (backend/src/routes/middleware/uiToken.ts).
CREATE TABLE workflow_trust (
  id            TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  workspace_id  TEXT REFERENCES workspaces(id) ON DELETE CASCADE,  -- NULL for personal and builtin templates
  source        TEXT NOT NULL CHECK (source IN ('repo','personal','builtin')),
  name          TEXT NOT NULL,
  rel_path      TEXT NOT NULL,                 -- relative to its source directory
  sha256        TEXT NOT NULL,
  trusted_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_workflow_trust ON workflow_trust (owner_user_id, IFNULL(workspace_id,''), source, name);
