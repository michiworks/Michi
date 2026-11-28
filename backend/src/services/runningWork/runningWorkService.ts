import { assistantPurposeOf } from '../../assistant/identity';
import { workspaceOwnerMatches } from '../agentOwner';
import { getDb } from '../db';
import { log } from '../logger';
import { RunningWorkIndex, type NodePlacement } from './runningWorkIndex';

interface PlacementRow {
  workspace_id: string;
  deleted_at: number | null;
  purged_at: number | null;
  ws_id: string | null;
  owner_user_id: string | null;
  ws_deleted_at: number | null;
  ws_purged_at: number | null;
}

/** One node's workspace and whether it is live (neither it nor its workspace trashed or purged), by id. */
export function nodePlacement(nodeId: string): NodePlacement | null {
  const row = getDb().prepare(`
    SELECT n.workspace_id, n.deleted_at, n.purged_at,
           w.id AS ws_id, w.owner_user_id, w.deleted_at AS ws_deleted_at, w.purged_at AS ws_purged_at
    FROM nodes n LEFT JOIN workspaces w ON w.id = n.workspace_id
    WHERE n.id = ?
  `).get(nodeId) as PlacementRow | undefined;
  if (!row) return null;
  return {
    workspaceId: row.workspace_id,
    ownerUserId: row.owner_user_id ?? null,
    live: row.ws_id != null && row.deleted_at == null && row.purged_at == null
      && row.ws_deleted_at == null && row.ws_purged_at == null,
  };
}

/** Process-wide running-work list; server.ts connects its sources, routes/michi.ts serves it. */
export const runningWorkIndex = new RunningWorkIndex({
  resolvePlacement: nodePlacement,
  ownerScoped: () => process.env.MICHI_CLOUD === '1',
  ownerMatches: workspaceOwnerMatches,
  // As the background feed refuses a check-in's conversation (routes/michi.ts checkinPurposeId).
  refuses: (nodeId) => assistantPurposeOf(nodeId) === 'checkin',
  onError: (message, error) => log.warn('chat', message, { error: error instanceof Error ? error.message : String(error) }),
});
