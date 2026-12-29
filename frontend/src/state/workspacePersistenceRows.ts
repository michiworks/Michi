import { storedTreeIdForNode } from './tree';
import { isNodeFieldDeferred } from './chatHydration';
import {
  serializeBranchOverviewEntries,
  WORKSPACE_SETTINGS_PATCH_FIELDS,
  type ArtifactEditField,
  type TREE_PATCH_FIELDS,
  type WORKSPACE_PATCH_FIELDS,
} from 'michi-shared';
import type { ChatNodeState, Project, ProjectEdge } from './chatTypes';
import { serializedEdgeId } from './edgeIds';

// Note: the inbound load path for `Project.aiGlobalContext` lives in
// `chatHydration.ts` (which actually maps backend workspace rows to Project
// shape). This file owns the outbound command-row serialization. The dedicated
// POST /workspaces/:id/ai-global-context endpoint also writes the same field
// directly, so the next load picks it up either way.

// ── Shared row-mapping helpers ─────────────────────────────────────────────
// The workspace commands (buildExplicitWorkspaceCommands), the durable-node
// prerequisite and the field-guard confirmation build their wire rows
// EXCLUSIVELY through these helpers, so each entity's mapping stays in
// one place. Do NOT inline divergent mapping logic where they are built.

/** The workspace row's settings, or null when it has none. */
function workspaceSettings(project: Project): Record<string, unknown> | null {
  // Embed per-workspace flags into the opaque settings JSON. Default ON: only
  // serialize aiGlobalContext when explicitly disabled, so existing rows that
  // never carried this field keep their default-true semantics.
  const settings: Record<string, unknown> = {};
  if (project.aiGlobalContext === false) settings.aiGlobalContext = false;
  // Only emit when non-empty: keeps the settings blob absent for the common
  // case where the user never touched Instructions.
  if (project.instructions && project.instructions.length > 0) {
    settings.instructions = project.instructions;
  }
  // The row upsert replaces the whole settings blob: a system workspace (the
  // assistant's) must keep its flag or it would turn into a user workspace.
  if (project.system) settings.system = project.system;
  return Object.keys(settings).length > 0 ? settings : null;
}

/** Build the single `workspaces` row. Identical for full + delta. */
export function serializeWorkspaceRow(project: Project) {
  const settings = workspaceSettings(project);
  return {
    id: project.id,
    name: project.name,
    cwd: project.cwd || null,
    active_tree_id: project.activeTreeId || null,
    created_at: project.createdAt || Date.now(),
    updated_at: Date.now(),
    // The command handler stores settings in a TEXT column, so pass a
    // serialized JSON string (or null).
    settings: settings ? JSON.stringify(settings) : null,
    // Soft-delete + archive + pin timestamps live on the row so a "deleted"
    // workspace stays in the trash across restarts. Always emit (number or
    // null) so restore clears the column instead of leaving stale state.
    deleted_at: project.deletedAt ?? null,
    archived_at: project.archivedAt ?? null,
    pinned_at: project.pinnedAt ?? null,
    // Multi-folder: persist the full folder array (JSON string or null).
    folders: (project.folders && project.folders.length > 0)
      ? JSON.stringify(project.folders)
      : null,
  };
}

/** Build one `trees` row. */
export function serializeTreeRow(project: Project, t: Project['trees'][number]) {
  return {
    id: t.id,
    workspace_id: project.id,
    root_node_id: t.rootNodeId,
    name: t.name || null,
    archived_at: t.archivedAt || null,
    pinned_at: t.pinnedAt || null,
    last_active_at: t.lastActiveAt || Date.now(),
    created_at: t.createdAt || Date.now(),
  };
}

/**
 * Build one `nodes` row, or null when the node is missing from `nodes`.
 * Callers filter null out of the wire array. A lean field the node deferred
 * (ChatNodeState.deferredNodeFields) is left out: this window holds no value
 * for it, and the backend keeps a column whose key a row leaves out.
 */
export function serializeNodeRow(
  project: Project,
  nodes: Record<string, ChatNodeState>,
  nid: string,
) {
  const n = nodes[nid];
  if (!n) return null;
  const draftDeferred = isNodeFieldDeferred(n, 'composer_draft');
  return {
    id: nid,
    workspace_id: project.id,
    tree_id: storedTreeIdForNode(nid, project, nodes),
    parent_node_id: n.parentNodeId || null,
    kind: n.kind || 'chat',
    title: n.title || null,
    ...(isNodeFieldDeferred(n, 'branch_overview') ? {} : {
      branch_overview: serializeBranchOverviewEntries(n.branchOverviewEntries ?? []),
    }),
    status: 'idle',
    position_x: n.position?.x ?? null,
    position_y: n.position?.y ?? null,
    minimized: n.minimized ? 1 : 0,
    deleted_at: n.deletedAt ?? null,
    deletion_group_id: n.deletionGroupId ?? null,
    spawned_by_agent: n.spawnedByAgent ? 1 : 0,
    current_mode_id: n.currentModeId ?? null,
    pane_width: n.paneWidth ?? null,
    digest: n.digest ?? null,
    ...(isNodeFieldDeferred(n, 'follow_ups') ? {} : {
      follow_ups: n.followUps.length > 0 ? JSON.stringify(n.followUps) : null,
      follow_ups_source_message_id: n.followUpsSourceMessageId ?? null,
    }),
    // Runtime session bindings are server-owned. In particular, never write
    // the public node id over Kiro's persisted ACP session id.
    runtime_id: n.runtimeId ?? null,
    provider_id: n.providerId ?? null,
    model_id: n.modelId ?? null,
    reasoning: n.reasoning ?? null,
    resume_fingerprint: n.resumeFingerprint ?? null,
    last_applied_turn_id: n.lastAppliedTurnId ?? null,
    last_applied_seq: n.lastAppliedSeq ?? null,
    ...(draftDeferred ? {} : {
      composer_draft: n.composerDraft ? JSON.stringify(n.composerDraft) : null,
    }),
    trim_snapshot: n.trimSnapshot ? JSON.stringify(n.trimSnapshot) : null,
    pinned_at: n.pinnedAt ?? null,
    created_at: n.messages[0]?.createdAt ?? project.createdAt ?? Date.now(),
  };
}

/** Build one `edges` row. The id derivation is the convergence key. */
export function serializeEdgeRow(project: Project, e: Project['edges'][number]) {
  return {
    id: serializedEdgeId(e),
    workspace_id: project.id,
    source_node_id: e.source,
    target_node_id: e.target,
    kind: e.kind || 'branch',
    anchor_message_id: e.anchorMessageId ?? null,
    created_at: e.createdAt ?? null,
  };
}

/**
 * The graph slice a request carries for a node the backend may not hold yet
 * (the backend's EnsureDurableGraphNodeInput, in camelCase). Built from the
 * row serializers, so it writes what the next sync of those rows would.
 */
export function durableNodePrerequisite(
  project: Project,
  nodes: Record<string, ChatNodeState>,
  node: ChatNodeState,
): Record<string, unknown> {
  const withNode = nodes[node.nodeId] === node ? nodes : { ...nodes, [node.nodeId]: node };
  const workspace = serializeWorkspaceRow(project);
  const row = serializeNodeRow(project, withNode, node.nodeId)!;
  const tree = row.tree_id ? project.trees.find((candidate) => candidate.id === row.tree_id) : undefined;
  const treeRow = tree ? serializeTreeRow(project, tree) : null;
  const existingEdges = project.edges.filter((edge) => edge.target === node.nodeId);
  const graphEdges: ProjectEdge[] = existingEdges.length > 0
    ? existingEdges
    : node.parentNodeId
      ? [{ source: node.parentNodeId, target: node.nodeId, kind: 'branch' as const }]
      : (node.mergeSources ?? []).map((source) => ({ source, target: node.nodeId, kind: 'merge' as const }));
  return {
    workspace: {
      id: workspace.id,
      name: workspace.name,
      cwd: workspace.cwd,
      createdAt: workspace.created_at,
      activeTreeId: workspace.active_tree_id,
      settings: workspaceSettings(project),
    },
    ...(treeRow ? {
      tree: {
        id: treeRow.id,
        rootNodeId: treeRow.root_node_id,
        name: treeRow.name,
        archivedAt: treeRow.archived_at,
        pinnedAt: treeRow.pinned_at,
        lastActiveAt: treeRow.last_active_at,
        createdAt: treeRow.created_at,
      },
    } : {}),
    node: {
      id: row.id,
      treeId: row.tree_id,
      parentNodeId: row.parent_node_id,
      kind: row.kind,
      title: row.title,
      spawnedByAgent: row.spawned_by_agent === 1,
      currentModeId: row.current_mode_id,
      createdAt: row.created_at,
    },
    edges: graphEdges.map((edge) => {
      const edgeRow = serializeEdgeRow(project, edge);
      return {
        id: edgeRow.id,
        sourceNodeId: edgeRow.source_node_id,
        targetNodeId: edgeRow.target_node_id,
        kind: edgeRow.kind,
        anchorMessageId: edgeRow.anchor_message_id,
        createdAt: edgeRow.created_at,
      };
    }),
  };
}

/** Build one `artifacts` row. The artifact fields (type/url/origin/kind/pinned_at)
 *  round-trip via migration 0008. */
export function serializeContextRow(project: Project, c: NonNullable<Project['artifacts']>[number]) {
  return {
    id: c.id,
    workspace_id: project.id,
    name: c.name,
    file_path: c.filePath ?? '',
    size: c.size ?? null,
    source: c.source || 'user',
    type: c.type ?? null,
    url: c.url ?? null,
    origin_node_id: c.origin?.nodeId ?? null,
    origin_message_id: c.origin?.messageId ?? null,
    kind: c.kind ?? null,
    pinned_at: c.pinnedAt ?? null,
    created_at: c.createdAt || Date.now(),
    updated_at: c.updatedAt || Date.now(),
  };
}

// ── Row values ─────────────────────────────────────────────────────────────
// What each serializer writes, minus its Date.now() fallbacks: two entities
// with the same key write the same row. Snapshot installs and re-reads bring
// fresh objects for unchanged rows; comparing these keys (not identities)
// keeps those out of the dirty delta.

/** What a window writes of a workspace, the settings keys each on its own. */
export type WorkspaceField = Exclude<(typeof WORKSPACE_PATCH_FIELDS)[number], 'settings'> | (typeof WORKSPACE_SETTINGS_PATCH_FIELDS)[number];
export type TreeField = (typeof TREE_PATCH_FIELDS)[number];

/** Settings keys as a patch writes them: no Instructions and the default aiGlobalContext (on) are both null. */
export function settingsFieldValues(settings: Record<string, unknown> | null): Record<(typeof WORKSPACE_SETTINGS_PATCH_FIELDS)[number], unknown> {
  return {
    instructions: settings?.instructions || null,
    aiGlobalContext: settings?.aiGlobalContext === false ? false : null,
  };
}

/** Every field a window writes of a workspace, as its row holds it: what the confirmed values are compared with. */
export function workspaceFieldValues(project: Project): Record<WorkspaceField, unknown> {
  const { name, cwd, folders, active_tree_id, pinned_at, archived_at, deleted_at } = serializeWorkspaceRow(project);
  return { name, cwd, folders, active_tree_id, pinned_at, archived_at, deleted_at, ...settingsFieldValues(workspaceSettings(project)) };
}

/** As workspaceFieldValues, for a tree. Its last active time is not one of them: the backend keeps it. */
export function treeFieldValues(project: Project, tree: Project['trees'][number]): Record<TreeField, unknown> {
  const { name, archived_at, pinned_at, root_node_id } = serializeTreeRow(project, tree);
  return { name, archived_at, pinned_at, root_node_id };
}

export function workspaceRowKey(project: Project): string {
  const { updated_at: _updatedAt, created_at: _createdAt, ...row } = serializeWorkspaceRow(project);
  return JSON.stringify({ ...row, created_at: project.createdAt || 0 });
}

/** `withActivity` false (the backend keeps the last active time itself): activity alone is no change. */
export function treeRowKey(tree: Project['trees'][number], withActivity = true): string {
  return JSON.stringify([tree.rootNodeId, tree.name || null, tree.archivedAt || null, tree.pinnedAt || null,
    withActivity ? tree.lastActiveAt || 0 : null, tree.createdAt || 0]);
}

/** The serialized edge id carries kind, source and target. */
export function edgeRowKey(edge: Project['edges'][number]): string {
  return JSON.stringify([edge.anchorMessageId ?? null, edge.createdAt ?? null]);
}

export function contextRowKey(context: NonNullable<Project['artifacts']>[number]): string {
  return JSON.stringify([context.name, context.filePath ?? '', context.size ?? null, context.source || 'user',
    context.type ?? null, context.url ?? null, context.origin?.nodeId ?? null, context.origin?.messageId ?? null,
    context.kind ?? null, context.pinnedAt ?? null, context.createdAt || 0, context.updatedAt || 0]);
}

/** The fields a window edits (ARTIFACT_EDIT_FIELDS) that differ between two states of an artifact. */
export function artifactEdits(before: NonNullable<Project['artifacts']>[number], after: NonNullable<Project['artifacts']>[number]): ArtifactEditField[] {
  return [
    ...(before.name !== after.name ? ['name' as const] : []),
    ...((before.pinnedAt ?? null) !== (after.pinnedAt ?? null) ? ['pinned_at' as const] : []),
  ];
}

export function serializedComposerDraft(node: ChatNodeState): string | null {
  return node.composerDraft ? JSON.stringify(node.composerDraft) : null;
}
