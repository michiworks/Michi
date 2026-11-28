-- Deleting a tree left any workspace whose active_tree_id named it pointing at
-- nothing: deleteTree, trash purges (deleteOrphanedTrees and a root trimmed
-- without live children), check-in and Scheduled-only cleanups all drop tree
-- rows without touching workspaces. Every later graph command there then
-- failed with active_tree_workspace_mismatch, which stopped Pages upkeep in
-- that workspace. This trigger repoints the workspace whenever a tree row goes,
-- however it goes, to the tree moveTreeToWorkspace and the renderer land on
-- (nodePlacement.ts LANDING_TREE_SQL, frozen here), else none. A multi-row
-- delete re-repairs: a later row's trigger catches a pick deleted by the same
-- statement. The UPDATE after it repairs workspaces already left dangling.
CREATE TRIGGER IF NOT EXISTS trees_delete_repoint_active_tree AFTER DELETE ON trees BEGIN
  UPDATE workspaces SET active_tree_id = (
    SELECT t.id FROM trees t JOIN nodes n ON n.id = t.root_node_id
    WHERE t.workspace_id = workspaces.id AND t.archived_at IS NULL
      AND n.deleted_at IS NULL AND n.purged_at IS NULL
      AND n.page_id IS NULL AND n.maintenance_job_id IS NULL AND n.scheduled_only_job_id IS NULL
    ORDER BY t.last_active_at DESC, t.id LIMIT 1
  )
  WHERE active_tree_id = OLD.id;
END;

UPDATE workspaces SET active_tree_id = (
  SELECT t.id FROM trees t JOIN nodes n ON n.id = t.root_node_id
  WHERE t.workspace_id = workspaces.id AND t.archived_at IS NULL
    AND n.deleted_at IS NULL AND n.purged_at IS NULL
    AND n.page_id IS NULL AND n.maintenance_job_id IS NULL AND n.scheduled_only_job_id IS NULL
  ORDER BY t.last_active_at DESC, t.id LIMIT 1
)
WHERE active_tree_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM trees t WHERE t.id = workspaces.active_tree_id AND t.workspace_id = workspaces.id
  );
