-- One row per wake Michi owes a chat: written by the source (Agent Run Watch,
-- Run question, workflow end, send_to_thread reply) in the same transaction
-- as its terminal state. id is the requested turn id. Delivered = a turns row
-- with that id exists (the row is then deleted). No prompt text: it is
-- rendered from source_ref at delivery. source_kind has no CHECK so a later
-- kind needs no table rebuild (add-only); services/wakes/wakeStore.ts
-- validates it.
CREATE TABLE IF NOT EXISTS wakes (
  id              TEXT PRIMARY KEY,
  owner_user_id   TEXT,
  workspace_id    TEXT NOT NULL,
  target_node_id  TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  source_kind     TEXT NOT NULL,
  source_ref      TEXT NOT NULL,
  caller_turn_id  TEXT,
  state           TEXT NOT NULL DEFAULT 'pending'
                  CHECK (state IN ('pending', 'withdrawn', 'undeliverable')),
  detail          TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  not_before      INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

-- Boot registration pages the pending rows in creation order.
CREATE INDEX IF NOT EXISTS idx_wakes_pending
  ON wakes (created_at, id) WHERE state = 'pending';

-- Node cascade, structure settles and the Today/Home "pending wake" test.
CREATE INDEX IF NOT EXISTS idx_wakes_target
  ON wakes (target_node_id, state);

-- A Stop finds the wakes its turn is owed.
CREATE INDEX IF NOT EXISTS idx_wakes_caller_turn
  ON wakes (caller_turn_id) WHERE caller_turn_id IS NOT NULL;

-- Sources withdraw or look up their wakes (workflow reopen, thread settle, retention guard).
CREATE INDEX IF NOT EXISTS idx_wakes_source
  ON wakes (source_kind, source_ref);
