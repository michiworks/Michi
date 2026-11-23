ALTER TABLE memories ADD COLUMN audience TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'companion'));
ALTER TABLE memories ADD COLUMN source_ref TEXT;
CREATE INDEX idx_companion_memories ON memories(owner_user_id, last_confirmed_at DESC, updated_at DESC) WHERE audience = 'companion' AND status = 'active';
CREATE UNIQUE INDEX idx_companion_memory_subject ON memories(owner_user_id, source_ref) WHERE audience = 'companion' AND status = 'active' AND source_ref IS NOT NULL;
CREATE VIEW general_memories AS SELECT * FROM memories WHERE audience = 'all';

-- Keep the last source id after an item leaves Today or is pruned. A note with
-- source items only applies while at least one of those items is still open.
CREATE TABLE memory_companion_items (
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  PRIMARY KEY (memory_id, item_id)
);
CREATE TABLE companion_today_groups (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL DEFAULT 'local-user',
  name TEXT NOT NULL,
  basis TEXT NOT NULL CHECK (basis IN ('workspace','topic')),
  match_value TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(owner_user_id, basis, match_value)
);
