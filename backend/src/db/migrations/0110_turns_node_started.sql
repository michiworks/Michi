-- A conversation's latest turn (ORDER BY started_at DESC, rowid DESC LIMIT 1 per node: the
-- Spaces Home's sections, the Companion's Michi source, thread cards) is one index seek, with no
-- table reads or sort per node.
CREATE INDEX idx_turns_node_started ON turns(node_id, started_at);
