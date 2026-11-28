-- Michi's read of a change (services/review/read/): the brief, findings and
-- prior feedback the Review pane's Overview and the chat card show, one row
-- per read. Scoped to its owner; a source inside a workspace (working tree,
-- commit, branch, agent turn) also names that workspace and goes with it.
-- A CR read names no workspace: the same CR reads the same anywhere.
-- read_json holds the ReviewRead as written; revision is the CR revision read
-- (NULL for sources without revisions), so a later upload marks it stale.
-- origin: open (asked for when the Review opened) or auto (an automatic read,
-- which a day's cap counts). Rows are never rewritten; each source keeps its
-- few newest reads.
CREATE TABLE IF NOT EXISTS review_reads (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  source_key TEXT NOT NULL CHECK (length(source_key) <= 400),
  revision INTEGER,
  mode TEXT NOT NULL CHECK (mode IN ('full', 'interdiff')),
  origin TEXT NOT NULL CHECK (origin IN ('open', 'auto')),
  read_json TEXT NOT NULL CHECK (length(read_json) <= 262144),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_review_reads_source ON review_reads(owner_user_id, source_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_review_reads_auto ON review_reads(owner_user_id, created_at) WHERE origin = 'auto';
CREATE INDEX IF NOT EXISTS idx_review_reads_workspace ON review_reads(workspace_id) WHERE workspace_id IS NOT NULL;
