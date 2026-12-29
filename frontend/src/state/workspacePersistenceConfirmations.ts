import type { WorkspaceCommand } from '../services/api';
import type { ChatNodeState, Project } from './chatTypes';
import {
  NODE_ADOPTED_FIELDS,
  TREE_ADOPTED_FIELDS,
  WORKSPACE_ADOPTED_FIELDS,
  type NodeGuardField,
  type TreeGuardField,
} from './structureAdoption';
import type { WorkspaceCommandsAnswer } from '../services/api/persistence';
import { settingsFieldValues, type TreeField, type WorkspaceField } from './workspacePersistenceRows';

// ── Confirmed structure values ─────────────────────────────────────────────
// The value of each structural field the backend last confirmed to this
// window (hydration, its own writes, adopted re-reads), and when. A store
// value that differs is this window's unconfirmed edit; a re-read must not
// overwrite it, nor anything confirmed after the re-read began.

export type FieldConfirmations = Map<string, { value: unknown; at: number }>;

/**
 * A field sent in a batch that got no answer: the backend may hold what was
 * sent or what it had before. Equal to no value, so the field counts as this
 * window's edit and its next write carries it, even back to the old value.
 */
export const UNANSWERED = Symbol('unanswered');
/** UNANSWERED in a node projection, which is JSON: an object, as no column value is. */
export const UNANSWERED_COLUMN = { unanswered: true };

// (The active tree is adopted only where this window's own is gone.)
export const WORKSPACE_FIELD_COLUMNS = new Map<string, WorkspaceField>([...WORKSPACE_ADOPTED_FIELDS, ['activeTreeId', 'active_tree_id']]);
export const TREE_FIELD_COLUMNS = new Map<string, TreeGuardField>(TREE_ADOPTED_FIELDS);
export const NODE_FIELD_COLUMNS = new Map<string, NodeGuardField>(NODE_ADOPTED_FIELDS);
/** Node projection columns a structure re-read may adopt. */
export const NODE_STRUCTURE_COLUMNS = ['tree_id', 'parent_node_id', 'title', 'deleted_at', 'deletion_group_id', 'trim_snapshot', 'pinned_at'] as const;

export function confirmFields(
  into: Map<string, FieldConfirmations>,
  id: string,
  values: Partial<Record<WorkspaceField | TreeField, unknown>>,
  at: number,
  fields: readonly string[] = Object.keys(values),
): void {
  const confirmations = into.get(id) ?? new Map<string, { value: unknown; at: number }>();
  for (const [field, value] of Object.entries(values)) if (fields.includes(field)) confirmations.set(field, { value, at });
  into.set(id, confirmations);
}

/** The fields a workspace or tree command carries, by the names their confirmations go by. */
export function carriedFields({ payload }: WorkspaceCommand): Partial<Record<WorkspaceField | TreeField, unknown>> {
  const { id: _id, workspace_id: _workspaceId, created_at: _createdAt, updated_at: _updatedAt, last_active_at: _lastActiveAt, settings, ...columns } = payload;
  // A whole row carries the settings blob as stored, a patch the keys it changes.
  if (settings && typeof settings === 'object') return { ...columns, ...settings };
  if (!('settings' in payload)) return columns;
  return { ...columns, ...settingsFieldValues(typeof settings === 'string' ? JSON.parse(settings) as Record<string, unknown> : null) };
}

export function fieldEdited(confirmations: FieldConfirmations | undefined, field: string, value: unknown, readStartedAt: number): boolean {
  const confirmed = confirmations?.get(field);
  if (!confirmed) return false;
  return confirmed.value !== value || confirmed.at > readStartedAt;
}

type HeldEntity = 'workspace' | 'tree' | 'node';

/**
 * Note that the backend held an entity at `at` (keeps the earliest): loaded
 * from it, adopted from a read, installed, or saved with a confirmed write.
 * Never what a localStorage fallback restored: the backend may never have had it.
 */
export function noteHeld(into: Map<string, number>, entity: HeldEntity, id: string, at: number): void {
  const key = `${entity}:${id}`;
  const since = into.get(key);
  if (since === undefined || at < since) into.set(key, at);
}

export function noteProjectHeld(into: Map<string, number>, project: Project, at: number): void {
  noteHeld(into, 'workspace', project.id, at);
  for (const tree of project.trees) noteHeld(into, 'tree', tree.id, at);
  for (const nodeId of project.chatIds) noteHeld(into, 'node', nodeId, at);
}

export function noteDurableViewedAt(known: Map<string, number>, nodeId: string, node: ChatNodeState | undefined): void {
  if (node?.viewedAt !== undefined) known.set(nodeId, node.viewedAt);
}

export function noteDurableSeenCompletion(known: Map<string, number>, nodeId: string, node: ChatNodeState | undefined): void {
  if (node?.seenCompletionSeq !== undefined) known.set(nodeId, node.seenCompletionSeq);
}

/**
 * Confirmed tree/edge deletes remembered per workspace, newest kept. Only a
 * snapshot read that began before a delete was confirmed needs it (see
 * pendingBackendDeletes); this just bounds the memory.
 */
const CONFIRMED_DELETES_KEPT = 500;

export function rememberConfirmedDelete<T>(ids: Map<string, T>, id: string, at: T): void {
  ids.delete(id); // re-set moves it to the newest end
  ids.set(id, at);
  for (const oldest of ids.keys()) {
    if (ids.size <= CONFIRMED_DELETES_KEPT) break;
    ids.delete(oldest);
  }
}

/** Rows a committed batch named that it did not write (WorkspaceWritesAnswer). */
export interface UnwrittenRows {
  existing: { workspace: boolean; treeIds: ReadonlySet<string> };
  skipped: { workspace: boolean; treeIds: ReadonlySet<string> };
}

export function writeRefs(projectId: string, refs: WorkspaceCommandsAnswer['existing'] = []): UnwrittenRows['existing'] {
  return {
    workspace: refs.some((ref) => 'workspaceId' in ref && ref.workspaceId === projectId),
    treeIds: new Set(refs.flatMap((ref) => ('treeId' in ref ? [ref.treeId] : []))),
  };
}

/** Keys of a node.patch that are no column of the node's projection. */
export const NODE_PATCH_NOT_PROJECTED = { id: true, composer_draft_window_id: true, viewed_at: true, seen_completion_seq: true };
