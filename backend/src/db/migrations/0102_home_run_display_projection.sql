-- Existing receipts are projected lazily when they appear in the overview.
-- New receipts save the small display projection alongside their full result.
ALTER TABLE meta_agent_home_runs ADD COLUMN rewrote_blocks_json TEXT;
