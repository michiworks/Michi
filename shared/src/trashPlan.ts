import { isArchiveGroupId, type TrimSnapshot } from './nodeLifecycle';

/**
 * What a trim, a deletion, a restore or a move between Trash and Archived
 * changes in a workspace's tree. The backend writes the plan; a window applies
 * the same plan to its own copy first, so both reach the same tree. Pure: the
 * time and the group id come in. A plan names only the rows the operation is
 * about: a workspace holds conversations deleted long ago, whose rows must
 * stay as their own restore needs them.
 *
 * Kept true by every plan: a live node's parent is live, in the same tree, and
 * joined to it by one branch edge; a tree with live nodes has a live root.
 */
export interface TrashNode {
  id: string;
  parentId: string | null;
  treeId: string | null;
  createdAt: number;
  deletedAt: number | null;
  groupId: string | null;
  trimSnapshot: TrimSnapshot | null;
}
export interface TrashBranch { source: string; target: string }
export interface TrashTree { id: string; rootId: string; createdAt: number }
export interface TrashState {
  nodes: readonly TrashNode[];
  branches: readonly TrashBranch[];
  trees: readonly TrashTree[];
  activeTreeId: string | null;
}
export interface TrashPlan {
  /** Changed nodes, whole, as they become. */
  nodes: TrashNode[];
  branchesAdded: TrashBranch[];
  branchesRemoved: TrashBranch[];
  treesCreated: TrashTree[];
  treesUpdated: TrashTree[];
  /** Clear every node's reference first: nodes.tree_id cascades. */
  treesRemoved: string[];
  /** Null once the active tree is removed: the caller picks where to land. */
  activeTreeId: string | null;
}
export type TrashRefusal = 'node_missing' | 'already_deleted' | 'group_missing' | 'group_conflict' | 'invalid_operation';
export type TrashPlanResult = { ok: true; plan: TrashPlan } | { ok: false; reason: TrashRefusal };

const live = (node: TrashNode | undefined): node is TrashNode & { deletedAt: null } => !!node && node.deletedAt === null;
const oldestFirst = (a: { id: string; createdAt: number }, b: { id: string; createdAt: number }) =>
  a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const refused = (reason: TrashRefusal): TrashPlanResult => ({ ok: false, reason });
const unchanged = (state: TrashState): TrashPlanResult => ({ ok: true, plan: {
  nodes: [], branchesAdded: [], branchesRemoved: [], treesCreated: [], treesUpdated: [], treesRemoved: [], activeTreeId: state.activeTreeId,
} });

class Draft {
  private readonly nodes: Map<string, TrashNode>;
  private readonly trees: Map<string, TrashTree>;
  private readonly changedNodes = new Map<string, TrashNode>();
  private readonly changedTrees = new Map<string, TrashTree | null>();
  private readonly added: TrashBranch[] = [];
  private readonly removed = new Set<TrashBranch>();
  activeTreeId: string | null;

  constructor(private readonly before: TrashState, private readonly at: number) {
    this.nodes = new Map(before.nodes.map((node) => [node.id, node]));
    this.trees = new Map(before.trees.map((tree) => [tree.id, tree]));
    this.activeTreeId = before.activeTreeId;
  }

  node(id: string | null | undefined): TrashNode | undefined {
    return id ? this.changedNodes.get(id) ?? this.nodes.get(id) : undefined;
  }

  edit(id: string, change: Partial<TrashNode>): TrashNode {
    const next = { ...this.node(id)!, ...change };
    this.changedNodes.set(id, next);
    return next;
  }

  all(): TrashNode[] {
    return this.before.nodes.map((node) => this.changedNodes.get(node.id) ?? node);
  }

  childrenOf(id: string): TrashNode[] {
    return this.all().filter((node) => node.parentId === id && node.id !== id);
  }

  tree(id: string | null | undefined): TrashTree | undefined {
    if (!id) return undefined;
    const changed = this.changedTrees.get(id);
    return changed === undefined ? this.trees.get(id) : changed ?? undefined;
  }

  treeRootedAt(id: string): TrashTree | undefined {
    for (const treeId of new Set([...this.trees.keys(), ...this.changedTrees.keys()])) {
      const tree = this.tree(treeId);
      if (tree?.rootId === id) return tree;
    }
    return undefined;
  }

  setRoot(tree: TrashTree, rootId: string): void {
    if (tree.rootId !== rootId) this.changedTrees.set(tree.id, { ...tree, rootId });
  }

  removeTree(id: string): void {
    this.changedTrees.set(id, null);
    for (const node of this.all()) if (node.treeId === id) this.edit(node.id, { treeId: null });
    if (this.activeTreeId === id) this.activeTreeId = null;
  }

  /** The nearest live node at or above `id`, by where trimmed ones stood. */
  private liveAncestor(id: string | null, exclude: ReadonlySet<string>): TrashNode | null {
    const seen = new Set<string>();
    for (let current = this.node(id); current && !seen.has(current.id); ) {
      if (live(current)) return exclude.has(current.id) ? null : current;
      seen.add(current.id);
      current = this.node(current.trimSnapshot ? current.trimSnapshot.parentId : current.parentId);
    }
    return null;
  }

  /** The tree `node` was in when its own reference was cleared: its trimmed ancestors remember. */
  private formerTreeId(parentId: string | null): string | null {
    const seen = new Set<string>();
    for (let current = this.node(parentId); current && !seen.has(current.id); ) {
      seen.add(current.id);
      const id = current.trimSnapshot?.wasTreeRoot?.treeId ?? current.treeId;
      if (id) return id;
      current = this.node(current.trimSnapshot ? current.trimSnapshot.parentId : current.parentId);
    }
    return null;
  }

  private liveBranch(id: string): Set<string> {
    const children = new Map<string, string[]>();
    for (const node of this.all()) {
      if (!live(node) || !node.parentId) continue;
      const siblings = children.get(node.parentId);
      if (siblings) siblings.push(node.id);
      else children.set(node.parentId, [node.id]);
    }
    const ids = new Set([id]);
    for (const current of ids) for (const child of children.get(current) ?? []) ids.add(child);
    return ids;
  }

  /**
   * Put a node just brought back under its nearest live ancestor. With none it
   * roots its tree again, over the root the tree has by now when it was the
   * root itself (`rootOf`), under it when it was not.
   */
  place(id: string, parentId: string | null, rootOf: string | null): void {
    const branch = this.liveBranch(id);
    const parent = this.liveAncestor(parentId, branch);
    let treeId: string;
    if (parent) {
      this.edit(id, { parentId: parent.id });
      treeId = parent.treeId ?? this.treeRootedAt(parent.id)?.id ?? `restored-${id}`;
    } else {
      treeId = rootOf ?? this.node(id)!.treeId ?? this.formerTreeId(parentId) ?? `restored-${id}`;
      const tree = this.tree(treeId);
      const root = this.node(tree?.rootId);
      if (tree && live(root) && !branch.has(root.id) && parentId !== null) {
        this.edit(id, { parentId: root.id });
      } else {
        this.edit(id, { parentId: null });
        if (!tree) {
          this.changedTrees.set(treeId, { id: treeId, rootId: id, createdAt: this.at });
          this.activeTreeId ??= treeId;
        } else {
          if (live(root) && !branch.has(root.id)) {
            this.edit(root.id, { parentId: id });
            branch.add(root.id);
          }
          this.setRoot(tree, id);
        }
      }
    }
    for (const member of this.liveBranch(id)) if (this.node(member)!.treeId !== treeId) this.edit(member, { treeId });
  }

  dropBranchesOf(id: string): void {
    for (const edge of this.before.branches) if (edge.source === id || edge.target === id) this.removed.add(edge);
  }

  finish(): TrashPlanResult {
    const nodes = [...this.changedNodes.values()].filter((node) => {
      const old = this.nodes.get(node.id)!;
      return old.parentId !== node.parentId || old.treeId !== node.treeId || old.deletedAt !== node.deletedAt
        || old.groupId !== node.groupId || old.trimSnapshot !== node.trimSnapshot;
    });
    // A node that moved or came back is joined to its parent and to nothing else.
    const joined = new Set(nodes.filter((node) => {
      const old = this.nodes.get(node.id)!;
      return old.parentId !== node.parentId || (old.deletedAt !== null && node.deletedAt === null);
    }).map((node) => node.id));
    const have = new Set<string>();
    for (const edge of this.before.branches) {
      if (!joined.has(edge.target)) continue;
      if (this.node(edge.target)!.parentId !== edge.source) this.removed.add(edge);
      else if (!this.removed.has(edge)) have.add(edge.target);
    }
    for (const id of joined) {
      const parentId = this.node(id)!.parentId;
      if (parentId && !have.has(id)) this.added.push({ source: parentId, target: id });
    }
    const trees = [...this.changedTrees.entries()];
    return { ok: true, plan: {
      nodes,
      branchesAdded: this.added,
      branchesRemoved: [...this.removed],
      treesCreated: trees.flatMap(([id, tree]) => (tree && !this.trees.has(id) ? [tree] : [])),
      treesUpdated: trees.flatMap(([id, tree]) => (tree && this.trees.has(id) ? [tree] : [])),
      treesRemoved: trees.flatMap(([id, tree]) => (tree === null && this.trees.has(id) ? [id] : [])),
      activeTreeId: this.activeTreeId,
    } };
  }
}

/** Why a node cannot be deleted into `groupId`; 'done' when it already was. */
function deletionRefusal(state: TrashState, nodeId: string, groupId: string, at: number): TrashRefusal | 'done' | null {
  if (!groupId || !Number.isFinite(at)) return 'invalid_operation';
  const node = state.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return 'node_missing';
  if (!live(node)) return node.groupId === groupId ? 'done' : 'already_deleted';
  return state.nodes.some((candidate) => candidate.groupId === groupId) ? 'group_conflict' : null;
}

/** Take one node out; its children move up, the oldest live one to the root when it was the root. */
export function planTrim(state: TrashState, nodeId: string, groupId: string, at: number): TrashPlanResult {
  const refusal = deletionRefusal(state, nodeId, groupId, at);
  if (refusal) return refusal === 'done' ? unchanged(state) : refused(refusal);
  const draft = new Draft(state, at);
  const node = draft.node(nodeId)!;
  const children = draft.childrenOf(nodeId);
  const tree = draft.treeRootedAt(nodeId);
  draft.edit(nodeId, {
    deletedAt: at,
    groupId,
    trimSnapshot: { parentId: node.parentId, childrenIds: children.map((child) => child.id), wasTreeRoot: tree ? { treeId: tree.id } : null },
  });
  draft.dropBranchesOf(nodeId);
  const heir = tree ? children.filter(live).sort(oldestFirst)[0]?.id ?? null : node.parentId;
  if (heir) {
    for (const child of children) draft.edit(child.id, { parentId: child.id === heir ? null : heir });
    if (tree) draft.setRoot(tree, heir);
  } else if (tree) {
    // Its deleted children stay on it: their restore finds the place through it.
    draft.removeTree(tree.id);
  }
  return draft.finish();
}

/** Delete a node with the live branch below it. The tree of a deleted root stays, for its restore. */
export function planTrash(state: TrashState, nodeId: string, groupId: string, at: number): TrashPlanResult {
  const refusal = deletionRefusal(state, nodeId, groupId, at);
  if (refusal) return refusal === 'done' ? unchanged(state) : refused(refusal);
  const draft = new Draft(state, at);
  const below = new Map<string, string[]>();
  const link = (source: string, target: string) => {
    const targets = below.get(source);
    if (targets) targets.push(target);
    else below.set(source, [target]);
  };
  for (const node of state.nodes) if (node.parentId) link(node.parentId, node.id);
  for (const edge of state.branches) link(edge.source, edge.target);
  const ids = new Set([nodeId]);
  for (const id of ids) for (const child of below.get(id) ?? []) if (live(draft.node(child))) ids.add(child);
  for (const id of ids) draft.edit(id, { deletedAt: at, groupId });
  return draft.finish();
}

/** Bring a deletion group back: a trimmed node to where it stood, a branch whole. */
export function planRestoreGroup(state: TrashState, groupId: string, at: number): TrashPlanResult {
  if (!Number.isFinite(at)) return refused('invalid_operation');
  const members = state.nodes.filter((node) => node.groupId === groupId && !live(node)).sort(oldestFirst);
  if (members.length === 0) return refused('group_missing');
  const draft = new Draft(state, at);
  for (const member of members) draft.edit(member.id, { deletedAt: null, groupId: null, trimSnapshot: null });
  for (const member of members) {
    const snapshot = member.trimSnapshot;
    if (!snapshot) {
      if (!live(draft.node(member.parentId))) draft.place(member.id, member.parentId, draft.treeRootedAt(member.id)?.id ?? null);
      continue;
    }
    draft.place(member.id, snapshot.parentId, snapshot.wasTreeRoot?.treeId ?? null);
    // Its children that slid up to its parent, and no further, come back under it.
    const parentId = draft.node(member.id)!.parentId;
    if (!parentId) continue;
    for (const id of snapshot.childrenIds) {
      const child = draft.node(id);
      if (live(child) && child.parentId === parentId && child.id !== member.id) draft.edit(id, { parentId: member.id });
    }
  }
  return draft.finish();
}

/** Move a single trimmed node between Trash and Archived; `at` restarts Trash's clock. */
export function planRelabelGroup(state: TrashState, groupId: string, nextGroupId: string, at: number): TrashPlanResult {
  if (!groupId || !nextGroupId || !Number.isFinite(at)) return refused('invalid_operation');
  const members = state.nodes.filter((node) => node.groupId === groupId && !live(node));
  if (members.length === 0) return refused('group_missing');
  if (state.nodes.some((node) => node.groupId === nextGroupId)) return refused('group_conflict');
  if (members.length !== 1 || !members[0].trimSnapshot
    || isArchiveGroupId(groupId) === isArchiveGroupId(nextGroupId)) return refused('invalid_operation');
  const draft = new Draft(state, at);
  draft.edit(members[0].id, { groupId: nextGroupId, deletedAt: at });
  return draft.finish();
}

/**
 * One operation on a workspace's threads, as a window applies it to its own
 * copy and then sends it (POST /workspaces/:id/commands, {type, payload}). The
 * backend plans it again over what it holds, so a window that missed another
 * window's change cannot write that change away. `id` is the node; for a
 * restore or a relabel it is the deletion group. Sending one twice is safe.
 */
export type TrashOperation =
  | { type: 'node.trim' | 'node.trash'; id: string; group_id: string; at: number }
  | { type: 'trash.restore'; id: string; at: number }
  | { type: 'trash.relabel'; id: string; group_id: string; at: number };

export const TRASH_OPERATION_TYPES = ['node.trim', 'node.trash', 'trash.restore', 'trash.relabel'] as const satisfies readonly TrashOperation['type'][];

/** GET /persistence/capabilities `trashOperations`: the backend takes them, and removes expired trash itself. */
export const TRASH_OPERATIONS_PROTOCOL = 'v1';

export function planTrashOperation(state: TrashState, operation: TrashOperation): TrashPlanResult {
  switch (operation.type) {
    case 'node.trim': return planTrim(state, operation.id, operation.group_id, operation.at);
    case 'node.trash': return planTrash(state, operation.id, operation.group_id, operation.at);
    case 'trash.restore': return planRestoreGroup(state, operation.id, operation.at);
    case 'trash.relabel': return planRelabelGroup(state, operation.id, operation.group_id, operation.at);
  }
}
