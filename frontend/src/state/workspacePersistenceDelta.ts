import type { WorkspaceCommand } from '../services/api';
import { isNodeFieldDeferred } from './chatHydration';
import { WORKSPACE_SETTINGS_PATCH_FIELDS, type ArtifactEditField, type TrashOperation } from 'michi-shared';
import type { ChatNodeState, Project } from './chatTypes';
import { serializedEdgeId } from './edgeIds';
import { assertNever } from '../utils/assertNever';
import {
  serializeWorkspaceRow,
  serializeTreeRow,
  serializeNodeRow,
  serializeEdgeRow,
  serializeContextRow,
  workspaceFieldValues,
  treeFieldValues,
  workspaceRowKey,
  treeRowKey,
  edgeRowKey,
  contextRowKey,
  artifactEdits,
} from './workspacePersistenceRows';
import type { FieldConfirmations } from './workspacePersistenceConfirmations';

// ── Incremental delta serialization ────────────────────────────────────────

/**
 * Per-project pending delta accumulated by the dirty-tracking effect between
 * flushes. Each set is in terms of the SERIALIZED id of the entity (e.g. edge
 * ids are `${kind}-${source}-${target}`, matching serializeEdgeRow).
 */
export interface WorkspaceDirtyDelta {
  /** Nodes whose row changed → upsert these node rows. */
  nodeIds: Set<string>;
  /** Draft-only edits; save no shared pane or graph fields. */
  draftNodeIds: Set<string>;
  /** Edges added/changed (by serialized edge id). */
  edgeUpsertIds: Set<string>;
  /** Edges removed (by serialized edge id). */
  edgeDeleteIds: Set<string>;
  treeUpsertIds: Set<string>;
  treeDeleteIds: Set<string>;
  contextUpsertIds: Set<string>;
  /** What this window changed of those (artifactEdits); one with none is only made where it is missing. */
  contextEdits: Map<string, Set<ArtifactEditField>>;
  contextDeleteIds: Set<string>;
  /** The workspace row (workspaceRowKey) changed. */
  workspaceChanged: boolean;
  /** Trims, deletions and restores made here (trashOperations.ts), oldest first. */
  trashOperations: TrashOperation[];
}

/** A fresh, empty dirty delta. */
export function emptyWorkspaceDirtyDelta(): WorkspaceDirtyDelta {
  return {
    nodeIds: new Set<string>(),
    draftNodeIds: new Set<string>(),
    edgeUpsertIds: new Set<string>(),
    edgeDeleteIds: new Set<string>(),
    treeUpsertIds: new Set<string>(),
    treeDeleteIds: new Set<string>(),
    contextUpsertIds: new Set<string>(),
    contextEdits: new Map<string, Set<ArtifactEditField>>(),
    contextDeleteIds: new Set<string>(),
    workspaceChanged: false,
    trashOperations: [],
  };
}

/**
 * Entities a backend snapshot just brought into the store
 * (installWorkspaceSnapshot: the assistant's workspace, a thread made in
 * another window). They are already durable, so the dirty tracker never
 * writes them back; it treats them as loaded, the way hydration does.
 */
export interface BackendInstalledEntities {
  projectId: string;
  /** The whole workspace is new to the store. */
  newProject: boolean;
  nodeIds: readonly string[];
  treeIds: readonly string[];
  /** Serialized edge ids (serializedEdgeId). */
  edgeIds: readonly string[];
  /** Artifacts it brought in (a cached copy replaced by the remote's answer). */
  contextIds?: readonly string[];
  /** The workspace row as rendered is the backend's (that answer, where nothing here changed it). */
  workspaceRow?: boolean;
}

/** True once `project` (as rendered) holds everything a noted install brought in. */
export function backendInstallLanded(project: Project, installed: BackendInstalledEntities): boolean {
  const trees = new Set(project.trees.map((tree) => tree.id));
  const edges = new Set(project.edges.map(serializedEdgeId));
  return installed.nodeIds.every((id) => project.chatIds.includes(id))
    && installed.treeIds.every((id) => trees.has(id))
    && installed.edgeIds.every((id) => edges.has(id));
}

/**
 * Trees, edges and artifacts this window removed from a workspace that the
 * backend may not have heard of yet (or only just has): a backend snapshot
 * read earlier must not bring them back.
 */
export interface PendingBackendDeletes {
  treeIds: ReadonlySet<string>;
  /** Serialized edge ids (serializedEdgeId). */
  edgeIds: ReadonlySet<string>;
  /** Only node installs read artifacts back. */
  contextIds?: ReadonlySet<string>;
}

function mergeBackendInstalled(a: BackendInstalledEntities, b: BackendInstalledEntities): BackendInstalledEntities {
  return {
    projectId: a.projectId,
    newProject: a.newProject || b.newProject,
    nodeIds: [...new Set([...a.nodeIds, ...b.nodeIds])],
    treeIds: [...new Set([...a.treeIds, ...b.treeIds])],
    edgeIds: [...new Set([...a.edgeIds, ...b.edgeIds])],
    ...(a.contextIds || b.contextIds ? { contextIds: [...new Set([...(a.contextIds ?? []), ...(b.contextIds ?? [])])] } : {}),
    ...(a.workspaceRow || b.workspaceRow ? { workspaceRow: true } : {}),
  };
}

export function rememberBackendInstalled(
  into: Map<string, { installed: BackendInstalledEntities; misses: number }>,
  installed: BackendInstalledEntities,
): void {
  const prev = into.get(installed.projectId);
  into.set(installed.projectId, { installed: prev ? mergeBackendInstalled(prev.installed, installed) : installed, misses: 0 });
}

/** `delta` without the installed entities; null when nothing else is left to write. */
export function withoutBackendInstalled(
  delta: WorkspaceDirtyDelta,
  installed: BackendInstalledEntities,
): WorkspaceDirtyDelta | null {
  if (installed.newProject) return null;
  const without = (ids: Set<string>, drop: readonly string[]) => {
    const next = new Set(ids);
    for (const id of drop) next.delete(id);
    return next;
  };
  const rest: WorkspaceDirtyDelta = {
    ...delta,
    nodeIds: without(delta.nodeIds, installed.nodeIds),
    draftNodeIds: without(delta.draftNodeIds, installed.nodeIds),
    treeUpsertIds: without(delta.treeUpsertIds, installed.treeIds),
    edgeUpsertIds: without(delta.edgeUpsertIds, installed.edgeIds),
    contextUpsertIds: without(delta.contextUpsertIds, installed.contextIds ?? []),
    workspaceChanged: delta.workspaceChanged && !installed.workspaceRow,
  };
  const empty = !rest.workspaceChanged
    && rest.nodeIds.size === 0 && rest.draftNodeIds.size === 0
    && rest.edgeUpsertIds.size === 0 && rest.edgeDeleteIds.size === 0
    && rest.treeUpsertIds.size === 0 && rest.treeDeleteIds.size === 0
    && rest.contextUpsertIds.size === 0 && rest.contextDeleteIds.size === 0
    && rest.trashOperations.length === 0;
  return empty ? null : rest;
}

/** The artifact edits of `deltas` together, of the artifacts each still writes. */
function mergedContextEdits(...deltas: WorkspaceDirtyDelta[]): WorkspaceDirtyDelta['contextEdits'] {
  const merged: WorkspaceDirtyDelta['contextEdits'] = new Map();
  for (const { contextEdits, contextUpsertIds } of deltas) {
    for (const [id, edits] of contextEdits) if (contextUpsertIds.has(id)) merged.set(id, new Set([...merged.get(id) ?? [], ...edits]));
  }
  return merged;
}

/** The delta (serialized ids) a command list writes. */
export function commandsDelta(commands: readonly WorkspaceCommand[]): WorkspaceDirtyDelta {
  const delta = emptyWorkspaceDirtyDelta();
  for (const command of commands) {
    const id = typeof command.payload.id === 'string' ? command.payload.id : '';
    switch (command.type) {
      case 'workspace.upsert':
      case 'workspace.create':
      case 'workspace.patch': delta.workspaceChanged = true; break;
      case 'tree.upsert':
      case 'tree.create':
      case 'tree.patch': delta.treeUpsertIds.add(id); break;
      case 'tree.delete': delta.treeDeleteIds.add(id); break;
      case 'node.upsert':
      case 'node.patch': delta.nodeIds.add(id); break;
      case 'edge.upsert': delta.edgeUpsertIds.add(id); break;
      case 'edge.delete': delta.edgeDeleteIds.add(id); break;
      case 'context.upsert': delta.contextUpsertIds.add(id); break;
      case 'context.delete': delta.contextDeleteIds.add(id); break;
      case 'node.trim':
      case 'node.trash':
      case 'trash.restore':
      case 'trash.relabel': delta.trashOperations.push({ ...command.payload, type: command.type } as TrashOperation); break;
      default: assertNever(command.type);
    }
  }
  return delta;
}

export function deltaIsEmpty(delta: WorkspaceDirtyDelta): boolean {
  return !delta.workspaceChanged
    && delta.nodeIds.size === 0 && delta.draftNodeIds.size === 0
    && delta.edgeUpsertIds.size === 0 && delta.edgeDeleteIds.size === 0
    && delta.treeUpsertIds.size === 0 && delta.treeDeleteIds.size === 0
    && delta.contextUpsertIds.size === 0 && delta.contextDeleteIds.size === 0
    && delta.trashOperations.length === 0;
}

/**
 * `pending` reduced to what `commands` (built from it) write: an id that
 * builds to nothing (a node the backend already holds, an entity gone since)
 * no longer waits, nor shields its entity from a re-read.
 */
export function pendingThatWrites(pending: WorkspaceDirtyDelta, commands: readonly WorkspaceCommand[]): WorkspaceDirtyDelta {
  const written = commandsDelta(commands);
  const keep = (ids: Set<string>, from: Set<string>) => new Set([...ids].filter((id) => from.has(id)));
  return {
    nodeIds: keep(pending.nodeIds, written.nodeIds),
    draftNodeIds: keep(pending.draftNodeIds, written.nodeIds),
    edgeUpsertIds: keep(pending.edgeUpsertIds, written.edgeUpsertIds),
    edgeDeleteIds: keep(pending.edgeDeleteIds, written.edgeDeleteIds),
    treeUpsertIds: keep(pending.treeUpsertIds, written.treeUpsertIds),
    treeDeleteIds: keep(pending.treeDeleteIds, written.treeDeleteIds),
    contextUpsertIds: keep(pending.contextUpsertIds, written.contextUpsertIds),
    contextEdits: pending.contextEdits,
    contextDeleteIds: keep(pending.contextDeleteIds, written.contextDeleteIds),
    workspaceChanged: pending.workspaceChanged && written.workspaceChanged,
    trashOperations: pending.trashOperations,
  };
}

export interface ExplicitCommandBatch {
  commands: WorkspaceCommand[];
  nodeProjectionUpdates: Map<string, string>;
  /** View marks this batch writes, by node: what `knownViewedAt` holds once it lands. */
  viewedAtUpdates: Map<string, number>;
  /** Seen completion counts this batch writes: what `knownSeenCompletion` holds once it lands. */
  seenCompletionUpdates: Map<string, number>;
}

/**
 * The node.patch a node's row writes, which is also its projection: what the
 * backend holds of it once written. `withoutDraft` leaves the draft out, as
 * for a node whose draft lean metadata deferred.
 */
export function nodeCommandPatch(
  row: NonNullable<ReturnType<typeof serializeNodeRow>>,
  node: ChatNodeState,
  windowId?: string,
  withoutDraft = false,
): Record<string, unknown> {
  return {
    id: row.id,
    tree_id: row.tree_id,
    parent_node_id: row.parent_node_id,
    kind: row.kind,
    spawned_by_agent: row.spawned_by_agent,
    ...(node.titleNeedsPersistence ? { title: row.title } : {}),
    current_mode_id: row.current_mode_id,
    pane_width: row.pane_width,
    position_x: row.position_x,
    position_y: row.position_y,
    minimized: row.minimized,
    digest: row.digest,
    ...('composer_draft' in row && !withoutDraft ? {
      composer_draft: row.composer_draft,
      ...(windowId ? { composer_draft_window_id: windowId } : {}),
    } : {}),
    deleted_at: row.deleted_at,
    deletion_group_id: row.deletion_group_id,
    trim_snapshot: row.trim_snapshot,
    pinned_at: row.pinned_at,
  };
}

/**
 * The part of `patch` that differs from `known` (the projection the backend
 * holds): node.patch writes only the keys it carries, so a field this window
 * did not change keeps whatever another window wrote since. A draft carries
 * the window it was typed in. An edited draft is always written: draft-only
 * writes leave `known` behind, so it can match a draft the backend no longer holds.
 */
export function changedNodeFields(patch: Record<string, unknown>, known: string, draftEdited = false): Record<string, unknown> {
  const held = JSON.parse(known) as Record<string, unknown>;
  const changed: Record<string, unknown> = { id: patch.id };
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'composer_draft_window_id') continue;
    if (!(key in held) || JSON.stringify(held[key]) !== JSON.stringify(value)) changed[key] = value;
  }
  if (draftEdited && 'composer_draft' in patch) changed.composer_draft = patch.composer_draft;
  if ('composer_draft' in changed && 'composer_draft_window_id' in patch) {
    changed.composer_draft_window_id = patch.composer_draft_window_id;
  }
  return changed;
}

/**
 * What the backend confirmed of the workspace and tree rows, for one that
 * takes creates and patches (workspaceWrites): see confirmFields and noteHeld.
 */
export interface ConfirmedRows {
  /** `workspace:<id>` and `tree:<id>` of the rows it holds. */
  held: { has(key: string): boolean };
  workspaces: ReadonlyMap<string, FieldConfirmations>;
  trees: ReadonlyMap<string, FieldConfirmations>;
}

/** The part of `values` that differs from what the backend confirmed, or that it never confirmed. */
export function changedFields<F extends string>(values: Partial<Record<F, unknown>>, confirmed: FieldConfirmations | undefined): Partial<Record<F, unknown>> {
  const changed: Partial<Record<F, unknown>> = {};
  for (const [field, value] of Object.entries(values) as Array<[F, unknown]>) {
    const known = confirmed?.get(field);
    if (!known || known.value !== value) changed[field] = value;
  }
  return changed;
}

export function workspaceWrite(project: Project, rows: ConfirmedRows | undefined): WorkspaceCommand | null {
  if (!rows) return { type: 'workspace.upsert', payload: serializeWorkspaceRow(project) };
  if (!rows.held.has(`workspace:${project.id}`)) return { type: 'workspace.create', payload: serializeWorkspaceRow(project) };
  const values = workspaceFieldValues(project);
  const changed: Record<string, unknown> = changedFields(values, rows.workspaces.get(project.id));
  // The backend refuses a blank name (and kept its own when a whole row carried one).
  if (typeof changed.name === 'string' && !changed.name.trim()) delete changed.name;
  // The first folder is the cwd: one without the other could disagree with it.
  if ('cwd' in changed || 'folders' in changed) Object.assign(changed, { cwd: values.cwd, folders: values.folders });
  const settings: Record<string, unknown> = {};
  for (const key of WORKSPACE_SETTINGS_PATCH_FIELDS) {
    if (!(key in changed)) continue;
    settings[key] = changed[key];
    delete changed[key];
  }
  if (Object.keys(settings).length > 0) changed.settings = settings;
  return Object.keys(changed).length > 0 ? { type: 'workspace.patch', payload: { id: project.id, ...changed } } : null;
}

export function treeWrite(project: Project, tree: Project['trees'][number], rows: ConfirmedRows | undefined): WorkspaceCommand | null {
  if (!rows) return { type: 'tree.upsert', payload: serializeTreeRow(project, tree) };
  if (!rows.held.has(`tree:${tree.id}`)) return { type: 'tree.create', payload: serializeTreeRow(project, tree) };
  const changed = changedFields(treeFieldValues(project, tree), rows.trees.get(tree.id));
  return Object.keys(changed).length > 0 ? { type: 'tree.patch', payload: { id: tree.id, ...changed } } : null;
}

/** A view mark only counts against a reply (unread, Just done), so a node without one has none to save. */
function hasReply(node: ChatNodeState): boolean {
  return node.lastAssistantAt !== undefined
    || node.messages.some((message) => message.role === 'assistant')
    || (node.messagesLoaded === false && (node.messageCount ?? 0) > 1);
}

/**
 * Convert an entity delta into explicit, message-free domain commands. With
 * `knownViewedAt` (the view mark the backend holds per node), a node viewed
 * since gets a patch carrying only `viewed_at`, after any upsert that creates
 * it, so a view never replays this window's pane or graph fields. A node with
 * no reply yet gets none, unless its last turn failed. With `knownSeenCompletion` too, the mark also carries
 * a seen completion count newer than the backend's (`seen_completion_seq`),
 * only for nodes whose backend sent completion facts. With `rows` (a backend
 * that takes them) a workspace or tree row it holds gets a patch of what
 * changed, or nothing, and one it does not a create; else each goes whole.
 */
export function buildExplicitWorkspaceCommands(
  project: Project,
  nodes: Record<string, ChatNodeState>,
  delta: WorkspaceDirtyDelta,
  knownNodeProjections: ReadonlyMap<string, string>,
  windowId?: string,
  knownViewedAt?: ReadonlyMap<string, number>,
  knownSeenCompletion?: ReadonlyMap<string, number>,
  rows?: ConfirmedRows,
): ExplicitCommandBatch {
  const commands: WorkspaceCommand[] = [];
  const nodeProjectionUpdates = new Map<string, string>();
  const viewedAtUpdates = new Map<string, number>();
  const seenCompletionUpdates = new Map<string, number>();
  // First, in the order they were made: every other write below is of the store after them.
  for (const { type, ...payload } of delta.trashOperations) commands.push({ type, payload });
  if (delta.workspaceChanged) {
    const write = workspaceWrite(project, rows);
    if (write) commands.push(write);
  }

  for (const treeId of delta.treeUpsertIds) {
    const tree = project.trees.find((candidate) => candidate.id === treeId);
    const write = tree && treeWrite(project, tree, rows);
    if (write) commands.push(write);
  }
  // A node marked here that has since left (a thread moved to another
  // workspace) is not this workspace's to write: the backend refuses it.
  // (A view mark alone is harmless: the backend ignores one for a node elsewhere.)
  const members = new Set(project.chatIds);
  for (const nodeId of delta.nodeIds) {
    if (!members.has(nodeId)) continue;
    const row = serializeNodeRow(project, nodes, nodeId);
    if (!row) continue;
    const patch = nodeCommandPatch(row, nodes[nodeId], windowId);
    const projection = JSON.stringify(patch);
    const known = knownNodeProjections.get(nodeId);
    if (known === projection) continue;
    // Known while the draft was deferred, and the draft since came from the
    // backend's own page: nothing to write. A draft typed since is written
    // by the draft-only patch below.
    if (known !== undefined && 'composer_draft' in patch
      && known === JSON.stringify(nodeCommandPatch(row, nodes[nodeId], windowId, true))) continue;
    const draftWindow = 'composer_draft' in row && windowId;
    commands.push({ type: 'node.upsert', payload: { ...row, ...(draftWindow ? { composer_draft_window_id: windowId } : {}) } });
    commands.push({ type: 'node.patch', payload: known === undefined ? patch : changedNodeFields(patch, known, delta.draftNodeIds.has(nodeId)) });
    nodeProjectionUpdates.set(nodeId, projection);
  }
  // Draft-only writes must not replay stale pane/graph fields from this window.
  // A row written above carries the draft; one skipped as unchanged may not:
  // draft-only writes leave its known projection behind, so a send that empties
  // the draft can match the projection from before it was typed.
  for (const nodeId of delta.draftNodeIds) {
    if (nodeProjectionUpdates.has(nodeId) || !members.has(nodeId)) continue;
    const node = nodes[nodeId];
    // A deferred draft has no value here to write.
    if (!node || node.deletedAt || isNodeFieldDeferred(node, 'composer_draft')) continue;
    commands.push({ type: 'node.patch', payload: {
      id: nodeId,
      composer_draft: node.composerDraft ? JSON.stringify(node.composerDraft) : null,
      ...(windowId ? { composer_draft_window_id: windowId } : {}),
    } });
  }
  if (knownViewedAt) {
    for (const nodeId of delta.nodeIds) {
      const node = nodes[nodeId];
      const viewedAt = node?.viewedAt;
      // A failed turn is worth a view mark even with no reply to show for it:
      // the sidebar's Failed mark (sidebarSelectors' nodeAttention) reads this
      // against the failure's own time, and without it the mark would come
      // back on every reload of a conversation the user has already opened.
      if (viewedAt === undefined || !(hasReply(node) || node.status === 'error')) continue;
      const viewAdvanced = viewedAt > (knownViewedAt.get(nodeId) ?? 0);
      const seen = node.completionSeq !== undefined ? node.seenCompletionSeq : undefined;
      const seenAdvanced = seen !== undefined && knownSeenCompletion !== undefined
        && seen > (knownSeenCompletion.get(nodeId) ?? 0);
      if (!viewAdvanced && !seenAdvanced) continue;
      commands.push({ type: 'node.patch', payload: {
        id: nodeId,
        viewed_at: viewedAt,
        ...(seenAdvanced ? { seen_completion_seq: seen } : {}),
      } });
      if (viewAdvanced) viewedAtUpdates.set(nodeId, viewedAt);
      if (seenAdvanced) seenCompletionUpdates.set(nodeId, seen);
    }
  }
  const edgeById = delta.edgeUpsertIds.size > 0
    ? new Map(project.edges.map((edge) => [serializedEdgeId(edge), edge] as const))
    : null;
  for (const edgeId of delta.edgeUpsertIds) {
    const edge = edgeById?.get(edgeId);
    if (edge) commands.push({ type: 'edge.upsert', payload: serializeEdgeRow(project, edge) });
  }
  const contextById = delta.contextUpsertIds.size > 0
    ? new Map((project.artifacts ?? []).map((context) => [context.id, context] as const))
    : null;
  for (const contextId of delta.contextUpsertIds) {
    const context = contextById?.get(contextId);
    if (context) commands.push({ type: 'context.upsert', payload: { ...serializeContextRow(project, context), edited: [...delta.contextEdits.get(contextId) ?? []] } });
  }
  for (const edgeId of delta.edgeDeleteIds) {
    commands.push({ type: 'edge.delete', payload: { id: edgeId } });
  }
  for (const contextId of delta.contextDeleteIds) {
    commands.push({ type: 'context.delete', payload: { id: contextId } });
  }
  for (const treeId of delta.treeDeleteIds) {
    commands.push({ type: 'tree.delete', payload: { id: treeId } });
  }
  return { commands, nodeProjectionUpdates, viewedAtUpdates, seenCompletionUpdates };
}

/**
 * `base` (older: the pending delta, possibly in flight) and `incoming` (newer:
 * what the tracker saw since) as one delta. For an artifact the later state
 * wins: a newer delete drops an older upsert, which otherwise would build
 * nothing (the artifact is gone from the store) and lose the delete, so an
 * upsert still in flight would leave it on the backend; a newer upsert (a
 * re-create) drops an older delete.
 */
export function mergeWorkspaceDirtyDelta(
  base: WorkspaceDirtyDelta,
  incoming: WorkspaceDirtyDelta,
): WorkspaceDirtyDelta {
  const merged = emptyWorkspaceDirtyDelta();
  for (const key of [
    'nodeIds', 'draftNodeIds', 'edgeUpsertIds', 'edgeDeleteIds',
    'treeUpsertIds', 'treeDeleteIds', 'contextUpsertIds', 'contextDeleteIds',
  ] as const) {
    for (const value of base[key]) merged[key].add(value);
    for (const value of incoming[key]) merged[key].add(value);
  }
  for (const id of merged.edgeUpsertIds) merged.edgeDeleteIds.delete(id);
  for (const id of merged.treeUpsertIds) merged.treeDeleteIds.delete(id);
  for (const id of incoming.contextDeleteIds) if (!incoming.contextUpsertIds.has(id)) merged.contextUpsertIds.delete(id);
  for (const id of merged.contextUpsertIds) merged.contextDeleteIds.delete(id);
  merged.contextEdits = mergedContextEdits(base, incoming);
  merged.workspaceChanged = base.workspaceChanged || incoming.workspaceChanged;
  merged.trashOperations.push(...base.trashOperations, ...incoming.trashOperations);
  return merged;
}

/**
 * Pure accumulator: diff `cur` (and `curNodes`) against `prev` / `prevNodes`
 * and merge the changes into `existing`, returning a new delta. Called once
 * per dirty project per React render; results fold into `dirtyDeltaByProjectRef`.
 *
 * Invariant maintained after every call: no id appears in BOTH an upsert set
 * and its corresponding delete set. Each entity transition is symmetric:
 *   - added/changed  → add to upsertIds,  remove from deleteIds
 *   - removed        → add to deleteIds,   remove from upsertIds
 * This ensures that a delete-then-re-add or add-then-delete sequence across
 * ticks within one flush window always converges to the LAST observed state.
 *
 * Node removal is intentionally NOT tracked here — node removal is handled by
 * the dedicated trash/purge endpoints, not by the delta path.
 */
export function accumulateWorkspaceDirtyDelta(
  prev: Project | undefined,
  cur: Project,
  prevNodes: Record<string, ChatNodeState>,
  curNodes: Record<string, ChatNodeState>,
  existing: WorkspaceDirtyDelta,
  /** False when the backend keeps trees' last active time: activity alone is then nothing to save. */
  treeActivity = true,
): WorkspaceDirtyDelta {
  // Clone the existing sets so we return a new object (pure function).
  const d: WorkspaceDirtyDelta = {
    nodeIds: new Set(existing.nodeIds),
    draftNodeIds: new Set(existing.draftNodeIds),
    edgeUpsertIds: new Set(existing.edgeUpsertIds),
    edgeDeleteIds: new Set(existing.edgeDeleteIds),
    treeUpsertIds: new Set(existing.treeUpsertIds),
    treeDeleteIds: new Set(existing.treeDeleteIds),
    contextUpsertIds: new Set(existing.contextUpsertIds),
    contextEdits: mergedContextEdits(existing),
    contextDeleteIds: new Set(existing.contextDeleteIds),
    workspaceChanged: existing.workspaceChanged,
    trashOperations: [...existing.trashOperations],
  };

  if (!prev) {
    // Brand-new project: mark every structural entity so the first command
    // batch creates the whole workspace graph.
    d.workspaceChanged = true;
    for (const nid of cur.chatIds) {
      d.nodeIds.add(nid);
    }
    for (const e of cur.edges || []) {
      const id = serializedEdgeId(e);
      d.edgeUpsertIds.add(id);
      d.edgeDeleteIds.delete(id);
    }
    for (const t of cur.trees || []) {
      d.treeUpsertIds.add(t.id);
      d.treeDeleteIds.delete(t.id);
    }
    for (const c of cur.artifacts || []) {
      d.contextUpsertIds.add(c.id);
      d.contextDeleteIds.delete(c.id);
    }
    return d;
  }

  // Compared by row value: a snapshot install brings an equal but fresh
  // folder list.
  if (prev !== cur && workspaceRowKey(prev) !== workspaceRowKey(cur)) d.workspaceChanged = true;

  // Edges: diff by serialized id, then by row value (snapshot installs and
  // re-reads bring fresh objects for edges that did not change).
  // Invariant: upsertIds ∩ deleteIds = ∅ after each branch:
  //   added/changed → upsertIds.add, deleteIds.delete
  //   removed       → deleteIds.add, upsertIds.delete
  if (prev.edges !== cur.edges) {
    const prevEdges = new Map((prev.edges || []).map((e) => [serializedEdgeId(e), e] as const));
    const curEdges = new Map((cur.edges || []).map((e) => [serializedEdgeId(e), e] as const));
    for (const [id, e] of curEdges) {
      const pe = prevEdges.get(id);
      if (!pe || (pe !== e && edgeRowKey(pe) !== edgeRowKey(e))) {
        // Added or changed — the last known state is "present": upsert wins.
        d.edgeUpsertIds.add(id);
        d.edgeDeleteIds.delete(id);
      }
    }
    for (const id of prevEdges.keys()) {
      if (!curEdges.has(id)) {
        // Removed — the last known state is "absent": delete wins.
        d.edgeDeleteIds.add(id);
        d.edgeUpsertIds.delete(id);
      }
    }
  }

  // Trees: diff by id, then by row value.
  if (prev.trees !== cur.trees) {
    const prevTrees = new Map((prev.trees || []).map((t) => [t.id, t] as const));
    const curTrees = new Map((cur.trees || []).map((t) => [t.id, t] as const));
    for (const [id, t] of curTrees) {
      const pt = prevTrees.get(id);
      if (!pt || (pt !== t && treeRowKey(pt, treeActivity) !== treeRowKey(t, treeActivity))) {
        d.treeUpsertIds.add(id);
        d.treeDeleteIds.delete(id);
      }
    }
    for (const id of prevTrees.keys()) {
      if (!curTrees.has(id)) {
        d.treeDeleteIds.add(id);
        d.treeUpsertIds.delete(id);
      }
    }
  }

  // Contexts: diff by id, then by row value.
  if (prev.artifacts !== cur.artifacts) {
    const prevCtx = new Map((prev.artifacts || []).map((c) => [c.id, c] as const));
    const curCtx = new Map((cur.artifacts || []).map((c) => [c.id, c] as const));
    for (const [id, c] of curCtx) {
      const pc = prevCtx.get(id);
      if (!pc || (pc !== c && contextRowKey(pc) !== contextRowKey(c))) {
        d.contextUpsertIds.add(id);
        d.contextDeleteIds.delete(id);
        const edits = pc ? artifactEdits(pc, c) : [];
        if (edits.length > 0) d.contextEdits.set(id, new Set([...d.contextEdits.get(id) ?? [], ...edits]));
      }
    }
    for (const id of prevCtx.keys()) {
      if (!curCtx.has(id)) {
        d.contextDeleteIds.add(id);
        d.contextUpsertIds.delete(id);
      }
    }
  }

  // Nodes: attribute changes in curNodes to this project's chatIds.
  // Node removal is NOT tracked here — handled by trash/purge endpoints.
  for (const nid of cur.chatIds) {
    const curN = curNodes[nid];
    const prevN = prevNodes[nid];
    if (curN !== prevN) {
      d.nodeIds.add(nid);
    }
  }

  return d;
}
