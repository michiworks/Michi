import { getDb } from './db';
import { getNode } from './dbRepository';
import { REPOINT_ACTIVE_TREE_SQL, type NodePlacementLookup } from './nodePlacement';

export const nodePlacementRepository: NodePlacementLookup = {
  getNode,
  getTree: (id) => getDb().prepare('SELECT workspace_id FROM trees WHERE id = ?')
    .get(id) as { workspace_id: string } | undefined,
};

/** Gives the workspace its landing tree, or none (nodePlacement.ts settleActiveTree). */
export function repointActiveTree(workspaceId: string): void {
  getDb().prepare(REPOINT_ACTIVE_TREE_SQL).run(workspaceId);
}
