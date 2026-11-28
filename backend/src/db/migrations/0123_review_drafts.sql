-- The review tray (services/review/): every action on a review card is a draft
-- here until one Send (routes/reviewDrafts.ts), so a reload keeps the tray.
-- It is also Send's outbox: `state` is written before each request, `sending`
-- left behind by a stopped backend reads as `unknown`, and `unknown` blocks
-- further review service writes until a read reconciles it. `remote_state` records how far
-- a CR item got (drafted in review service, published) with the comment it made and the
-- revision it landed on, so a retry publishes instead of posting twice.
-- A chat's drafts go with the chat, and a workspace's with the workspace.
CREATE TABLE review_drafts (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_user_id TEXT NOT NULL DEFAULT 'local-user',
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  chat_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('reply','resolve','reopen','comment','post','desc','fix','ask','apply','dismiss')),
  source_key TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 512),
  thread_id TEXT CHECK (thread_id IS NULL OR length(thread_id) <= 128),
  finding_id TEXT CHECK (finding_id IS NULL OR length(finding_id) <= 128),
  anchor_json TEXT CHECK (anchor_json IS NULL OR length(anchor_json) <= 32768),
  text TEXT CHECK (text IS NULL OR length(text) <= 20000),
  from_michi_draft INTEGER NOT NULL DEFAULT 0 CHECK (from_michi_draft IN (0, 1)),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','unknown','failed')),
  remote_state TEXT CHECK (remote_state IS NULL OR remote_state IN ('drafted','published')),
  remote_ref TEXT CHECK (remote_ref IS NULL OR length(remote_ref) <= 32),
  remote_revision INTEGER,
  outcome TEXT CHECK (outcome IS NULL OR length(outcome) <= 32),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX idx_review_drafts_chat ON review_drafts(owner_user_id, chat_node_id, created_at);
CREATE INDEX idx_review_drafts_live ON review_drafts(owner_user_id, state) WHERE state <> 'sent';
