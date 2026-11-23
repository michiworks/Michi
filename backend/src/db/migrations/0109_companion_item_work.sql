-- The conversations Michi started for a Today item (services/companion/itemWorkStore.ts):
-- the user's ✦ on its row (origin user), or Michi's own step before anyone asks
-- (origin prework, once per work_key). The row shows the newest one's state.
CREATE TABLE companion_item_work (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL DEFAULT 'local-user',
  item_id TEXT NOT NULL,
  item_version TEXT NOT NULL,
  intent TEXT NOT NULL,
  label TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('user','prework')),
  work_key TEXT,
  workspace_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_companion_item_work_item ON companion_item_work(owner_user_id, item_id, created_at DESC);
CREATE INDEX idx_companion_item_work_node ON companion_item_work(node_id);
CREATE UNIQUE INDEX idx_companion_item_work_key ON companion_item_work(owner_user_id, work_key) WHERE work_key IS NOT NULL;
