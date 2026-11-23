-- The line under a reply that said what it was based on is gone (2026-11-17):
-- nothing writes memory_turn_sources any more, and no code reads it, so the
-- table goes with it. Its triggers are on other tables, so they go by name
-- (dropping the table leaves them, and they would fail on the next delete).
-- Reply sources still move a used memory's last_used_at (migration 0091).
DROP TRIGGER IF EXISTS memory_turn_sources_node_purged;
DROP TRIGGER IF EXISTS memory_turn_sources_node_ad;
DROP TRIGGER IF EXISTS memory_turn_sources_memory_ad;
DROP TRIGGER IF EXISTS memory_turn_sources_doc_hidden;
DROP TRIGGER IF EXISTS memory_turn_sources_doc_ad;
DROP TABLE IF EXISTS memory_turn_sources;
