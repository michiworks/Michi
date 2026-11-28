-- One Pages upkeep run's changes (services/pages/historyRepository.ts listUpkeepRunChanges, read by its Undo and by
-- Home's list of Michi's changes): a run's changes name no one node (source_node_id is the conversation each cites),
-- so without this index every lookup read every past change, large JSON columns included.
CREATE INDEX IF NOT EXISTS idx_page_changes_maintenance_run ON page_changes(json_extract(source,'$.runId'), seq)
  WHERE json_extract(source,'$.kind')='maintenance';
