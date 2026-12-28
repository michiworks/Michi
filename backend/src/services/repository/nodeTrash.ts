// Trash: soft delete and restore, single-node trim and its undo, and the purges that
// tombstone trashed nodes.
import { composerDraftIsEmpty, edgeRowId, isArchiveGroupId, planTrim, planRestoreGroup, planTrashOperation,
  type TrashOperation, type TrashState, type TrashNode, type TrashPlan, type TrashPlanResult, type TrimSnapshot } from 'michi-shared';
import { getDb, runInTransaction } from '../db';
import { trashGroupSql } from '../nodeLifecycleSql';
import { REPOINT_ACTIVE_TREE_SQL } from '../nodePlacement';
import { recordStructureChange, recordNodeRowChange } from '../structureEvents';
import { runTombstoneGc } from './tombstones';

export type { TrimSnapshot } from 'michi-shared';

/** Where the nodes of a deletion group are: a restore brings back all of them. */
export function deletionGroupNodes(groupId: string): Array<{ id: string; workspace_id: string; tree_id: string | null }> {
  return getDb().prepare('SELECT id, workspace_id, tree_id FROM nodes WHERE deletion_group_id = ? AND purged_at IS NULL')
    .all(groupId) as Array<{ id: string; workspace_id: string; tree_id: string | null }>;
}

/**
 * Empty a workspace's trash by tombstoning every soft-deleted node. Returns
 * the count of rows newly tombstoned (already-tombstoned rows are skipped).
 *
 * Why tombstones instead of physical DELETE: a stale POST /sync from another
 * tab carries a snapshot in which the just-purged ids are still alive. With
 * `purged_at` non-null, `saveNode` refuses to revive them.
 *
 * Messages and edges of tombstoned nodes are physically deleted in the same
 * transaction — they only matter when joined to a live node, and the node
 * tombstone already blocks anything from re-creating that join. Trees whose
 * root is now tombstoned (or never had any live nodes) are dropped.
 *
 * Triggers `runTombstoneGc()` at the end so old tombstones don't accumulate.
 */
export function emptyWorkspaceTrash(workspaceId: string): number {
  const changed = runInTransaction(() => {
    const now = Date.now();
    const db = getDb();
    // Archived nodes also carry deleted_at (archive reuses the trim engine),
    // so they are explicitly excluded here — "empty trash" must never touch the
    // archived lane. They are removed only via explicit purgeWorkspaceNodes.
    const purgedIds = db.prepare(
      `SELECT id FROM nodes
       WHERE workspace_id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL
         AND ${trashGroupSql('deletion_group_id')}`,
    ).all(workspaceId) as Array<{ id: string }>;
    const result = db.prepare(
      `UPDATE nodes SET purged_at = ?
       WHERE workspace_id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL
         AND ${trashGroupSql('deletion_group_id')}`,
    ).run(now, workspaceId);
    recordPurgedNodes(workspaceId, purgedIds.map((row) => row.id));
    // Drop dependent rows for the just-tombstoned nodes. These are physically
    // deleted because a tombstoned node can never come back, so its messages /
    // edges have nowhere to attach.
    db.prepare(
      `DELETE FROM messages
       WHERE node_id IN (SELECT id FROM nodes WHERE workspace_id = ? AND purged_at IS NOT NULL)`,
    ).run(workspaceId);
    db.prepare(
      `DELETE FROM edges
       WHERE workspace_id = ?
         AND (source_node_id IN (SELECT id FROM nodes WHERE workspace_id = ? AND purged_at IS NOT NULL)
              OR target_node_id IN (SELECT id FROM nodes WHERE workspace_id = ? AND purged_at IS NOT NULL))`,
    ).run(workspaceId, workspaceId, workspaceId);
    deleteOrphanedTrees(workspaceId);
    return result.changes as number;
  });
  runTombstoneGc();
  return changed;
}

function recordPurgedNodes(workspaceId: string, nodeIds: readonly string[]): void {
  for (const nodeId of nodeIds) recordStructureChange({ entity: 'node', op: 'purged', workspaceId, nodeId });
}

/** A purge must not cascade through trees into surviving nodes or tombstones. */
function deleteOrphanedTrees(workspaceId: string): void {
  const db = getDb();
  const orphaned = db.prepare(`SELECT id FROM trees WHERE workspace_id = ?
    AND root_node_id NOT IN (SELECT id FROM nodes WHERE workspace_id = ? AND purged_at IS NULL)`)
    .all(workspaceId, workspaceId) as { id: string }[];
  for (const { id } of orphaned) {
    const root = db.prepare(`SELECT id FROM nodes WHERE workspace_id = ? AND tree_id = ?
      AND purged_at IS NULL AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1`)
      .get(workspaceId, id) as { id: string } | undefined;
    if (root) {
      db.prepare('UPDATE nodes SET parent_node_id = NULL WHERE id = ?').run(root.id);
      db.prepare("DELETE FROM edges WHERE workspace_id = ? AND target_node_id = ? AND COALESCE(kind, 'branch') = 'branch'").run(workspaceId, root.id);
      db.prepare('UPDATE trees SET root_node_id = ? WHERE id = ?').run(root.id, id);
      recordStructureChange({ entity: 'node', op: 'moved', workspaceId, nodeId: root.id, treeId: id });
      recordStructureChange({ entity: 'tree', op: 'updated', workspaceId, treeId: id });
    } else {
      db.prepare('UPDATE nodes SET tree_id = NULL WHERE workspace_id = ? AND tree_id = ?').run(workspaceId, id);
      db.prepare('DELETE FROM trees WHERE workspace_id = ? AND id = ?').run(workspaceId, id);
      recordStructureChange({ entity: 'tree', op: 'deleted', workspaceId, treeId: id });
      db.prepare('UPDATE workspaces SET active_tree_id = NULL WHERE id = ? AND active_tree_id = ?').run(workspaceId, id);
    }
  }
  // Old windows can leave a live child on a trashed parent. Expiry must keep it
  // reachable, even though it was not part of the expired deletion group.
  const children = db.prepare(`SELECT n.id, n.parent_node_id, t.root_node_id FROM nodes n
    LEFT JOIN trees t ON t.id = n.tree_id AND t.workspace_id = n.workspace_id
    WHERE n.workspace_id = ? AND n.deleted_at IS NULL AND n.purged_at IS NULL AND n.parent_node_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM nodes p WHERE p.id = n.parent_node_id AND p.workspace_id = n.workspace_id
        AND p.purged_at IS NULL AND p.deleted_at IS NULL)`)
    .all(workspaceId) as { id: string; parent_node_id: string; root_node_id: string | null }[];
  for (const child of children) {
    let parent: string | null = child.parent_node_id;
    const seen = new Set<string>([child.id]);
    let found = false;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const row = db.prepare('SELECT parent_node_id, deleted_at, purged_at FROM nodes WHERE id = ? AND workspace_id = ?')
        .get(parent, workspaceId) as { parent_node_id: string | null; deleted_at: number | null; purged_at: number | null } | undefined;
      if (row && row.deleted_at === null && row.purged_at === null) { found = true; break; }
      parent = row?.parent_node_id ?? null;
    }
    if (!found) parent = child.root_node_id !== child.id ? child.root_node_id : null;
    db.prepare('UPDATE nodes SET parent_node_id = ? WHERE id = ?').run(parent, child.id);
    db.prepare(`DELETE FROM edges WHERE workspace_id = ? AND target_node_id = ? AND COALESCE(kind, 'branch') = 'branch'`)
      .run(workspaceId, child.id);
    if (parent) db.prepare(`INSERT OR IGNORE INTO edges (id, workspace_id, source_node_id, target_node_id, kind)
      VALUES (?, ?, ?, ?, 'branch')`).run(edgeRowId('branch', parent, child.id), workspaceId, parent, child.id);
    recordStructureChange({ entity: 'node', op: 'moved', workspaceId, nodeId: child.id });
  }
}

/**
 * Tombstone an explicit list of node ids inside a workspace. Used for the
 * "delete permanently" action on a single trash group. nodeIds outside the
 * given workspace are ignored (defence in depth). Same cascade rules as
 * `emptyWorkspaceTrash` — messages/edges/orphan-trees are physically dropped
 * in the same transaction; the tombstone is the anti-revival mechanism.
 */
export function purgeWorkspaceNodes(workspaceId: string, nodeIds: readonly string[], ownerUserId?: string): number {
  if (nodeIds.length === 0) return 0;
  const changed = runInTransaction(() => {
    if (process.env.MICHI_CLOUD === '1' && ownerUserId !== undefined && !getDb().prepare(
      'SELECT 1 FROM workspaces WHERE id = ? AND owner_user_id = ? AND purged_at IS NULL',
    ).get(workspaceId, ownerUserId)) return 0;
    const now = Date.now();
    const placeholders = nodeIds.map(() => '?').join(',');
    const db = getDb();
    const purgedIds = db.prepare(
      `SELECT id FROM nodes WHERE workspace_id = ? AND id IN (${placeholders}) AND purged_at IS NULL`,
    ).all(workspaceId, ...nodeIds) as Array<{ id: string }>;
    const result = db.prepare(
      `UPDATE nodes SET purged_at = ?
       WHERE workspace_id = ? AND id IN (${placeholders}) AND purged_at IS NULL`,
    ).run(now, workspaceId, ...nodeIds);
    recordPurgedNodes(workspaceId, purgedIds.map((row) => row.id));
    db.prepare(
      `DELETE FROM messages
       WHERE node_id IN (SELECT id FROM nodes WHERE workspace_id = ? AND purged_at IS NOT NULL
                           AND id IN (${placeholders}))`,
    ).run(workspaceId, ...nodeIds);
    db.prepare(
      `DELETE FROM edges
       WHERE workspace_id = ?
         AND (source_node_id IN (${placeholders}) OR target_node_id IN (${placeholders}))`,
    ).run(workspaceId, ...nodeIds, ...nodeIds);
    deleteOrphanedTrees(workspaceId);
    return result.changes as number;
  });
  runTombstoneGc();
  return changed;
}

/**
 * Tombstone, as purgeWorkspaceNodes does, the branches among `nodeIds` that
 * hold nothing: a live chat with a parent and no message, turn, branch, name,
 * pin or draft in any window, that nothing else was made from or bound to.
 * A window discards a blank branch when its pane closes (the frontend's
 * isBlankBranch); this is the check that decides, since a discard cannot be
 * undone and the window may not hold everything this database does. Returns
 * the ids it discarded; every other id is left as it is.
 */
export function discardBlankBranches(workspaceId: string, nodeIds: readonly string[]): string[] {
  if (nodeIds.length === 0) return [];
  return runInTransaction(() => {
    const placeholders = nodeIds.map(() => '?').join(',');
    const candidates = getDb().prepare(
      `SELECT n.id, n.composer_draft FROM nodes n
       WHERE n.workspace_id = ? AND n.id IN (${placeholders})
         AND n.purged_at IS NULL AND n.deleted_at IS NULL
         AND n.kind = 'chat' AND n.parent_node_id IS NOT NULL
         AND COALESCE(n.title, '') = '' AND n.pinned_at IS NULL AND COALESCE(n.spawned_by_agent, 0) = 0
         AND n.page_id IS NULL AND n.maintenance_job_id IS NULL AND n.scheduled_only_job_id IS NULL
         AND n.multi_model_run_id IS NULL AND n.forked_from_node_id IS NULL AND n.digest IS NULL
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.node_id = n.id)
         AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.node_id = n.id)
         AND NOT EXISTS (SELECT 1 FROM nodes c WHERE c.parent_node_id = n.id AND c.purged_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM edges e WHERE e.source_node_id = n.id)
         AND NOT EXISTS (SELECT 1 FROM edges e WHERE e.target_node_id = n.id
           AND NOT (COALESCE(e.kind, 'branch') = 'branch' AND e.source_node_id = n.parent_node_id))
         AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.parent_node_id = n.id)
         AND NOT EXISTS (SELECT 1 FROM contexts x WHERE x.origin_node_id = n.id)
         AND NOT EXISTS (SELECT 1 FROM scheduled_jobs j WHERE j.persistent_node_id = n.id)
         AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.helper_node_id = n.id)
         AND NOT EXISTS (SELECT 1 FROM review_drafts d WHERE d.chat_node_id = n.id)`,
    ).all(workspaceId, ...nodeIds) as Array<{ id: string; composer_draft: string | null }>;
    const blank = candidates.filter((row) => composerDraftIsEmpty(row.composer_draft)).map((row) => row.id);
    purgeWorkspaceNodes(workspaceId, blank);
    return blank;
  });
}

interface PlanNodeRow {
  id: string;
  parent_node_id: string | null;
  tree_id: string | null;
  created_at: number;
  deleted_at: number | null;
  deletion_group_id: string | null;
  trim_snapshot: string | null;
}

function readTrashState(workspaceId: string): TrashState {
  const db = getDb();
  const rows = db.prepare(`SELECT id, parent_node_id, tree_id, created_at, deleted_at, deletion_group_id, trim_snapshot
    FROM nodes WHERE workspace_id = ? AND purged_at IS NULL`).all(workspaceId) as unknown as PlanNodeRow[];
  const workspace = db.prepare('SELECT active_tree_id FROM workspaces WHERE id = ?').get(workspaceId) as { active_tree_id: string | null };
  return {
    nodes: rows.map(row => ({ id: row.id, parentId: row.parent_node_id, treeId: row.tree_id,
      createdAt: row.created_at, deletedAt: row.deleted_at, groupId: row.deletion_group_id,
      trimSnapshot: row.trim_snapshot ? JSON.parse(row.trim_snapshot) as TrimSnapshot : null })),
    branches: db.prepare(`SELECT source_node_id AS source, target_node_id AS target FROM edges
      WHERE workspace_id = ? AND COALESCE(kind, 'branch') = 'branch'`).all(workspaceId) as unknown as TrashState['branches'],
    trees: db.prepare('SELECT id, root_node_id AS rootId, created_at AS createdAt FROM trees WHERE workspace_id = ?')
      .all(workspaceId) as unknown as TrashState['trees'],
    activeTreeId: workspace.active_tree_id,
  };
}

function structureNode(workspaceId: string, node: TrashNode) {
  return { id: node.id, workspace_id: workspaceId, tree_id: node.treeId, parent_node_id: node.parentId,
    deleted_at: node.deletedAt, deletion_group_id: node.groupId };
}

function writeTrashPlan(workspaceId: string, before: TrashState, plan: TrashPlan, at: number): void {
  const db = getDb();
  // Create before binding nodes, and clear every reference before dropping a tree.
  for (const tree of plan.treesCreated) {
    db.prepare(`INSERT INTO trees (id, workspace_id, root_node_id, last_active_at, created_at)
      VALUES (?, ?, ?, ?, ?)`).run(tree.id, workspaceId, tree.rootId, at, tree.createdAt);
    recordStructureChange({ entity: 'tree', op: 'created', workspaceId, treeId: tree.id });
  }
  for (const node of plan.nodes) {
    db.prepare(`UPDATE nodes SET parent_node_id = ?, tree_id = ?, deleted_at = ?, deletion_group_id = ?, trim_snapshot = ?
      WHERE id = ? AND workspace_id = ? AND purged_at IS NULL`).run(node.parentId, node.treeId, node.deletedAt, node.groupId,
      node.trimSnapshot ? JSON.stringify(node.trimSnapshot) : null, node.id, workspaceId);
    const old = before.nodes.find(n => n.id === node.id)!;
    recordNodeRowChange(structureNode(workspaceId, old), structureNode(workspaceId, node));
    if (old.deletedAt !== null && node.deletedAt !== null && old.groupId !== node.groupId) {
      recordStructureChange({ entity: 'node', op: isArchiveGroupId(node.groupId) ? 'archived' : 'deleted', workspaceId, nodeId: node.id });
    }
  }
  for (const edge of plan.branchesRemoved) {
    db.prepare(`DELETE FROM edges WHERE workspace_id = ? AND source_node_id = ? AND target_node_id = ?
      AND COALESCE(kind, 'branch') = 'branch'`).run(workspaceId, edge.source, edge.target);
  }
  for (const edge of plan.branchesAdded) {
    db.prepare(`INSERT OR IGNORE INTO edges (id, workspace_id, source_node_id, target_node_id, kind)
      VALUES (?, ?, ?, ?, 'branch')`).run(edgeRowId('branch', edge.source, edge.target), workspaceId, edge.source, edge.target);
  }
  const announcedNodes = new Set(plan.nodes.map(node => node.id));
  for (const edge of [...plan.branchesRemoved, ...plan.branchesAdded]) {
    if (announcedNodes.has(edge.target)) continue;
    recordStructureChange({ entity: 'node', op: 'moved', workspaceId, nodeId: edge.target });
    announcedNodes.add(edge.target);
  }
  for (const tree of plan.treesUpdated) {
    db.prepare('UPDATE trees SET root_node_id = ? WHERE id = ? AND workspace_id = ?').run(tree.rootId, tree.id, workspaceId);
    recordStructureChange({ entity: 'tree', op: 'updated', workspaceId, treeId: tree.id });
  }
  for (const id of plan.treesRemoved) {
    // Purged tombstones were not planner inputs, but must survive the FK cascade too.
    const refs = db.prepare('SELECT id FROM nodes WHERE workspace_id = ? AND tree_id = ?').all(workspaceId, id) as { id: string }[];
    db.prepare('UPDATE nodes SET tree_id = NULL WHERE workspace_id = ? AND tree_id = ?').run(workspaceId, id);
    for (const row of refs) recordStructureChange({ entity: 'node', op: 'moved', workspaceId, nodeId: row.id });
    db.prepare('DELETE FROM trees WHERE id = ? AND workspace_id = ?').run(id, workspaceId);
    recordStructureChange({ entity: 'tree', op: 'deleted', workspaceId, treeId: id });
  }
  if (plan.activeTreeId !== before.activeTreeId) {
    if (plan.activeTreeId === null) db.prepare(REPOINT_ACTIVE_TREE_SQL).run(workspaceId);
    else db.prepare('UPDATE workspaces SET active_tree_id = ? WHERE id = ?').run(plan.activeTreeId, workspaceId);
  }
}

function executeTrashPlan(workspaceId: string, at: number, ownerUserId: string | undefined,
  planner: (state: TrashState) => TrashPlanResult): TrashPlanResult {
  return runInTransaction(() => {
    const workspace = getDb().prepare('SELECT owner_user_id, purged_at FROM workspaces WHERE id = ?')
      .get(workspaceId) as { owner_user_id: string | null; purged_at: number | null } | undefined;
    if (!workspace || workspace.purged_at !== null || (process.env.MICHI_CLOUD === '1'
      && ownerUserId !== undefined && workspace.owner_user_id !== ownerUserId)) return { ok: false, reason: 'node_missing' };
    const state = readTrashState(workspaceId);
    const result = planner(state);
    if (result.ok) writeTrashPlan(workspaceId, state, result.plan, at);
    return result;
  });
}

/** Existing routes authorize the workspace before calling these two legacy signatures. */
export function trimNode(workspaceId: string, nodeId: string, deletedAt: number, groupId: string): { trimmed: number } {
  const result = executeTrashPlan(workspaceId, deletedAt, undefined, state => planTrim(state, nodeId, groupId, deletedAt));
  return { trimmed: result.ok ? result.plan.nodes.filter(n => n.id === nodeId && n.deletedAt !== null).length : 0 };
}

export function restoreTrimmedNode(workspaceId: string, nodeId: string): { restored: boolean } {
  const at = Date.now();
  const result = executeTrashPlan(workspaceId, at, undefined, state => {
    const node = state.nodes.find(n => n.id === nodeId);
    if (!node?.trimSnapshot || !node.groupId) return { ok: false, reason: 'invalid_operation' };
    return planRestoreGroup(state, node.groupId, at);
  });
  return { restored: result.ok };
}

/** A window's operation. In cloud mode a caller without an owner is refused. */
export function runTrashOperation(workspaceId: string, operation: TrashOperation, ownerUserId?: string): TrashPlanResult {
  if (process.env.MICHI_CLOUD === '1' && !ownerUserId) return { ok: false, reason: 'node_missing' };
  return executeTrashPlan(workspaceId, operation.at, ownerUserId, state => planTrashOperation(state, operation));
}
