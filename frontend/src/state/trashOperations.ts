import { planTrashOperation, type TrashOperation, type TrashPlan } from 'michi-shared';
import type { ChatNodeState, Project } from './chatTypes';
import type { NodePlacement } from './chatHydration';
import { TREE_ADOPTED_FIELDS, type AdoptedTree, type StructureAdoption } from './structureAdoption';
import { pickLandingTreeId } from './conversationVisibility';
import { serializedEdgeId } from './edgeIds';
import { isBranchEdge } from './tree';

/**
 * A window's trims, deletions and restores. It applies the shared plan
 * (shared/src/trashPlan.ts) to its own copy at once and sends the operation;
 * the backend plans it again over what it holds. A re-read that may not show
 * the operation yet gets it applied too (structureMerge.ts), so what was just
 * deleted does not come back for a moment.
 */

type PlacedNode = ChatNodeState | NodePlacement;

/** An operation's outcome: the workspace after it, the nodes it changed, and the plan behind both. */
export interface AppliedTrashOperation<N extends PlacedNode> { project: Project; changed: N[]; plan: TrashPlan }

/** The plan's changes over `project`; null when it refuses the operation or it changes nothing. */
export function applyTrashOperation<N extends PlacedNode>(
  project: Project,
  nodes: Readonly<Record<string, N | undefined>>,
  operation: TrashOperation,
): AppliedTrashOperation<N> | null {
  const branches = project.edges.filter(isBranchEdge);
  const treeOf = new Map<string, string>();
  const children = new Map<string, string[]>();
  for (const id of project.chatIds) {
    const parent = nodes[id]?.parentNodeId;
    if (parent) children.set(parent, [...(children.get(parent) ?? []), id]);
  }
  for (const tree of project.trees) {
    const members = [tree.rootNodeId];
    for (const id of members) {
      if (treeOf.has(id)) continue;
      treeOf.set(id, tree.id);
      members.push(...(children.get(id) ?? []));
    }
  }
  const result = planTrashOperation({
    // A window keeps no creation time: a workspace lists its nodes oldest first.
    nodes: project.chatIds.flatMap((id, index) => {
      const node = nodes[id];
      return node ? [{
        id, parentId: node.parentNodeId ?? null, treeId: treeOf.get(id) ?? null, createdAt: index,
        deletedAt: node.deletedAt ?? null, groupId: node.deletionGroupId ?? null, trimSnapshot: node.trimSnapshot ?? null,
      }] : [];
    }),
    branches,
    trees: project.trees.map((tree) => ({ id: tree.id, rootId: tree.rootNodeId, createdAt: tree.createdAt })),
    activeTreeId: project.activeTreeId,
  }, operation);
  if (!result.ok) return null;
  const { plan } = result;
  if (plan.nodes.length === 0 && plan.treesRemoved.length === 0) return null;

  const changed = plan.nodes.map((planned) => {
    const { deletedAt: _at, deletionGroupId: _group, trimSnapshot: _snapshot, ...rest } = nodes[planned.id]!;
    return {
      ...rest,
      parentNodeId: planned.parentId ?? undefined,
      ...(planned.deletedAt !== null ? { deletedAt: planned.deletedAt } : {}),
      ...(planned.groupId ? { deletionGroupId: planned.groupId } : {}),
      ...(planned.trimSnapshot ? { trimSnapshot: planned.trimSnapshot } : {}),
    } as N;
  });
  const dropped = new Set<unknown>(plan.branchesRemoved);
  const updated = new Map(plan.treesUpdated.map((tree) => [tree.id, tree.rootId] as const));
  const trees = [
    ...project.trees.filter((tree) => !plan.treesRemoved.includes(tree.id))
      .map((tree) => (updated.has(tree.id) ? { ...tree, rootNodeId: updated.get(tree.id)! } : tree)),
    ...plan.treesCreated.map((tree) => ({ id: tree.id, rootNodeId: tree.rootId, createdAt: tree.createdAt, lastActiveAt: operation.at })),
  ];
  const byId = new Map(changed.map((node) => [node.nodeId, node] as const));
  return {
    plan,
    changed,
    project: {
      ...project,
      edges: [...project.edges.filter((edge) => !dropped.has(edge)), ...plan.branchesAdded.map((edge) => ({ ...edge, kind: 'branch' as const }))],
      trees,
      activeTreeId: plan.activeTreeId
        ?? (project.activeTreeId ? pickLandingTreeId(trees, { ...nodes, ...Object.fromEntries(byId) } as Record<string, ChatNodeState>) : null),
    },
  };
}

/**
 * What applying it put into the store, as a change the backend makes itself:
 * the window does not write these rows.
 */
export function trashAdoption({ project, changed, plan }: AppliedTrashOperation<ChatNodeState>, now: number): StructureAdoption {
  const created = new Set(plan.treesCreated.map((tree) => tree.id));
  const updated = new Set(plan.treesUpdated.map((tree) => tree.id));
  const added = new Set(plan.branchesAdded.map((edge) => serializedEdgeId({ ...edge, kind: 'branch' })));
  return {
    projectId: project.id,
    readStartedAt: now,
    nodes: changed.map((node) => ({ node, fields: ['parentNodeId', 'deletedAt', 'deletionGroupId', 'trimSnapshot'] })),
    trees: project.trees.filter((tree) => created.has(tree.id) || updated.has(tree.id)).map((tree): AdoptedTree => (created.has(tree.id)
      ? { tree, fields: TREE_ADOPTED_FIELDS.map(([field]) => field), isNew: true }
      : { tree, fields: ['rootNodeId'] })),
    removedTreeIds: plan.treesRemoved,
    edges: project.edges.filter((edge) => added.has(serializedEdgeId(edge))),
    removedEdgeIds: plan.branchesRemoved.map((edge) => serializedEdgeId({ ...edge, kind: 'branch' })),
  };
}

export function sameTrashOperation(a: TrashOperation, b: TrashOperation): boolean {
  return a.type === b.type && a.id === b.id && a.at === b.at;
}
