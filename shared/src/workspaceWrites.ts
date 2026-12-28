import type { TrashOperation, TrashRefusal } from './trashPlan';

/**
 * What a window writes to a workspace's and a tree's row (POST
 * /workspaces/:id/commands). A create makes a row that does not exist and
 * never changes one that does; a patch writes only the keys it carries, so a
 * window that has not seen another's change cannot put the old value back.
 * Both sides list the fields from here: a new one belongs in these lists, is
 * announced (structureEvents.ts) and is taken over by other windows
 * (frontend state/structureAdoption.ts), or says here why it is not.
 */

/** GET /persistence/capabilities `workspaceWrites`: the backend takes the four commands below. */
export const WORKSPACE_WRITES_PROTOCOL = 'v2';

export type WorkspaceWriteCommandType = 'workspace.create' | 'workspace.patch' | 'tree.create' | 'tree.patch';

/** Keys of `settings` a patch writes, each on its own; null clears one. Other keys of the blob stay. */
export interface WorkspaceSettingsPatch {
  instructions?: string | null;
  /** Off is `false`; null is on, the default. */
  aiGlobalContext?: false | null;
}

/** An absent key keeps the column; null clears it. Any other key is refused. */
export interface WorkspacePatchPayload {
  id: string;
  name?: string;
  cwd?: string | null;
  /** The folder list as stored: a JSON array of paths. Sent with `cwd`. */
  folders?: string | null;
  /** This window's open tree: neither announced nor taken over by others. */
  active_tree_id?: string | null;
  pinned_at?: number | null;
  archived_at?: number | null;
  deleted_at?: number | null;
  settings?: WorkspaceSettingsPatch;
}

/** As WorkspacePatchPayload. The backend alone writes last_active_at. */
export interface TreePatchPayload {
  id: string;
  name?: string | null;
  archived_at?: number | null;
  pinned_at?: number | null;
  root_node_id?: string;
}

export const WORKSPACE_PATCH_FIELDS = [
  'name', 'cwd', 'folders', 'active_tree_id', 'pinned_at', 'archived_at', 'deleted_at', 'settings',
] as const satisfies ReadonlyArray<Exclude<keyof WorkspacePatchPayload, 'id'>>;

export const WORKSPACE_SETTINGS_PATCH_FIELDS = [
  'instructions', 'aiGlobalContext',
] as const satisfies ReadonlyArray<keyof WorkspaceSettingsPatch>;

export const TREE_PATCH_FIELDS = [
  'name', 'archived_at', 'pinned_at', 'root_node_id',
] as const satisfies ReadonlyArray<Exclude<keyof TreePatchPayload, 'id'>>;

/**
 * What a window edits of an artifact; its file, size and the rest are the
 * backend's. Its context.upsert carries the whole row, which makes an artifact
 * the backend does not have, and `edited`, the fields changed there: of one it
 * has, only those are written. Without `edited` (an older window) all are.
 */
export const ARTIFACT_EDIT_FIELDS = ['name', 'pinned_at'] as const;
export type ArtifactEditField = (typeof ARTIFACT_EDIT_FIELDS)[number];

/** A row a batch named: a key remote id mapping knows (frontend config/backendIdentity.ts). */
export type WorkspaceWriteRef = { workspaceId: string } | { treeId: string };

/** What a committed batch adds to its answer; each list only when non-empty. */
export interface WorkspaceWritesAnswer {
  /** Creates of rows that were already there: nothing written, so the sender reads the workspace again. */
  existing?: WorkspaceWriteRef[];
  /** Patches of rows that are gone: nothing written, the rest of the batch is. */
  skipped?: WorkspaceWriteRef[];
  /** Trash operations (trashPlan.ts) that could not be done on what the backend holds: nothing written for them. */
  refusedOperations?: Array<{ type: TrashOperation['type']; reason: TrashRefusal }>;
}
