import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { ARCHIVE_GROUP_PREFIX, isArchiveGroupId, type TrashOperation } from 'michi-shared';
import type { ChatNodeState, Project } from './chatTypes';
import { applyTrashOperation, type AppliedTrashOperation } from './trashOperations';
import { pickLandingTreeId } from './conversationVisibility';
import {
  emptyWorkspaceTrash as apiEmptyWorkspaceTrash,
  purgeWorkspaceNodes as apiPurgeWorkspaceNodes,
} from '../services/api';

type PaneUpdater<T> = T | ((prev: T) => T);
type PaneSetter<T> = (updater: PaneUpdater<T>) => void;

export { isArchiveGroupId };

const newGroupId = (prefix: string, at: number) => `${prefix}-${at}-${Math.random().toString(36).slice(2, 8)}`;

interface UseTrashActionsArgs {
  /** The workspaces as they are now: two actions in one tick build on each other. */
  projectsRef: MutableRefObject<Project[]>;
  nodesRef: MutableRefObject<Record<string, ChatNodeState>>;
  cancelFns: MutableRefObject<Record<string, () => void>>;
  setProjects: Dispatch<SetStateAction<Project[]>>;
  setNodes: Dispatch<SetStateAction<Record<string, ChatNodeState>>>;
  setOpenPanes: PaneSetter<string[]>;
  setFocusedPane: PaneSetter<string | null>;
  setFocusedNodeId: Dispatch<SetStateAction<string | null>>;
  setSelection: Dispatch<SetStateAction<ReadonlySet<string>>>;
  /** Sends the operation in place of the rows it changed (workspacePersistence.ts). */
  recordTrashOperation: (operation: TrashOperation, applied: AppliedTrashOperation<ChatNodeState>) => void;
  activeTreeRootNodeId: (project: Project | null | undefined) => string | null;
  /** See chatStore.tsx for semantics. Optional so tests can mount without it. */
  syncPausedRef?: MutableRefObject<boolean>;
  /** Bump the structure version so useStructuralSelector consumers re-compute. */
  bumpStructureVersion?: () => void;
}

export function useTrashActions({
  projectsRef,
  nodesRef,
  cancelFns,
  setProjects,
  setNodes,
  setOpenPanes,
  setFocusedPane,
  setFocusedNodeId,
  setSelection,
  recordTrashOperation,
  activeTreeRootNodeId,
  syncPausedRef,
  bumpStructureVersion,
}: UseTrashActionsArgs) {
  /**
   * Apply a trim, deletion or restore to this window's copy at once and send
   * the operation (trashOperations.ts, shared/src/trashPlan.ts). Null when it
   * changes nothing here.
   */
  const runTrashOperation = useCallback((
    projectId: string,
    operation: TrashOperation,
    updateProject: (project: Project, nodes: Record<string, ChatNodeState>) => Project = (project) => project,
  ): string[] | null => {
    const project = projectsRef.current.find((candidate) => candidate.id === projectId);
    const applied = project && applyTrashOperation(project, nodesRef.current, operation);
    if (!applied) return null;
    const next = { ...nodesRef.current };
    for (const node of applied.changed) next[node.nodeId] = node;
    nodesRef.current = next;
    setNodes(next);
    bumpStructureVersion?.();
    recordTrashOperation(operation, applied);
    setProjects((prev) => prev.map((held) => (held.id === projectId ? updateProject(applied.project, next) : held)));
    return applied.changed.map((node) => node.nodeId);
  }, [bumpStructureVersion, nodesRef, projectsRef, recordTrashOperation, setNodes, setProjects]);

  /** Stop what the given nodes run, and take them out of view. */
  const leaveNodes = useCallback((ids: ReadonlySet<string>) => {
    ids.forEach((id) => cancelFns.current[id]?.());
    setOpenPanes((prev) => prev.filter((id) => !ids.has(id)));
    setFocusedPane((cur) => (cur && ids.has(cur) ? null : cur));
    setFocusedNodeId((cur) => (cur && ids.has(cur) ? null : cur));
    setSelection((prev) => {
      if (![...ids].some((id) => prev.has(id))) return prev;
      return new Set([...prev].filter((id) => !ids.has(id)));
    });
  }, [cancelFns, setFocusedNodeId, setFocusedPane, setOpenPanes, setSelection]);

  /** Soft-delete `rootId` and its live descendants as one deletion group;
   *  `updateProject` gets the stamped nodes. Returns the group id. */
  const deleteSubtree = useCallback((
    project: Project,
    rootId: string,
    updateProject?: (project: Project, nodes: Record<string, ChatNodeState>) => Project,
  ): string | null => {
    const at = Date.now();
    const gid = newGroupId('del', at);
    const deleted = runTrashOperation(project.id, { type: 'node.trash', id: rootId, group_id: gid, at }, updateProject);
    if (!deleted) return null;
    leaveNodes(new Set(deleted));
    return gid;
  }, [leaveNodes, runTrashOperation]);

  /** Returns the deletion group id, or null when nothing moved to Trash. */
  const deleteNode = useCallback((nodeId: string): string | null => {
    const project = projectsRef.current.find((p) => p.chatIds.includes(nodeId));
    if (!project) return null;
    const rootOfActive = activeTreeRootNodeId(project);
    if (rootOfActive === nodeId) return null;
    if (project.trees.some((t) => t.rootNodeId === nodeId)) return null;
    return deleteSubtree(project, nodeId);
  }, [activeTreeRootNodeId, deleteSubtree, projectsRef]);

  /**
   * Take one node out and keep its children, which move up to its parent; the
   * oldest live one becomes the root when it was the root. `gidPrefix` decides
   * the lane: 'trim' is Trash, 'arch' is Archived. Null when the node is
   * unknown or already out.
   */
  const pruneNode = useCallback((nodeId: string, gidPrefix: 'trim' | 'arch'): string | null => {
    const project = projectsRef.current.find((p) => p.chatIds.includes(nodeId));
    if (!project || nodesRef.current[nodeId]?.deletedAt) return null;
    const at = Date.now();
    const gid = newGroupId(gidPrefix, at);
    if (!runTrashOperation(project.id, { type: 'node.trim', id: nodeId, group_id: gid, at })) return null;
    leaveNodes(new Set([nodeId]));
    return gid;
  }, [leaveNodes, nodesRef, projectsRef, runTrashOperation]);

  /** Send a single node to Trash, reparenting its children up. */
  const trimNode = useCallback((nodeId: string) => pruneNode(nodeId, 'trim'), [pruneNode]);

  /** Archive a single node: a trim routed to Archived, exempt from trash-only purge flows. */
  const archiveNode = useCallback((nodeId: string) => pruneNode(nodeId, 'arch'), [pruneNode]);

  /** The workspace that holds a deletion group, and the group's nodes in its order. */
  const deletionGroup = useCallback((groupId: string): { projectId: string; ids: string[] } | null => {
    for (const project of projectsRef.current) {
      const ids = project.chatIds.filter((id) => nodesRef.current[id]?.deletionGroupId === groupId);
      if (ids.length > 0) return { projectId: project.id, ids };
    }
    return null;
  }, [nodesRef, projectsRef]);

  /** Bring a deletion group back. Returns the node it hangs from, or null when nothing came back. */
  const restoreDeletion = useCallback((groupId: string): string | null => {
    const group = deletionGroup(groupId);
    if (!group) return null;
    const root = group.ids.find((id) => !group.ids.includes(nodesRef.current[id]?.parentNodeId ?? '')) ?? null;
    return runTrashOperation(group.projectId, { type: 'trash.restore', id: groupId, at: Date.now() }) ? root : null;
  }, [deletionGroup, nodesRef, runTrashOperation]);

  /**
   * Move a single-node trim group between Archived and Trash: the group id's
   * prefix is the lane, so either one restores it the same way. `at` restarts
   * the deletion clock: Trash's retention counts from the move. Returns the
   * group's new id, or null when nothing moved.
   */
  const moveDeletionGroupLane = useCallback((groupId: string, lane: 'trash' | 'archive', at = Date.now()): string | null => {
    const group = deletionGroup(groupId);
    if (!group) return null;
    const nextId = `${lane === 'archive' ? ARCHIVE_GROUP_PREFIX : 'trim-'}${groupId.replace(/^[a-z]+-/, '')}`;
    return runTrashOperation(group.projectId, { type: 'trash.relabel', id: groupId, group_id: nextId, at }) ? nextId : null;
  }, [deletionGroup, runTrashOperation]);

  /** Drop nodes the backend purged from this window: their rows, edges and the trees they root. */
  const dropPurgedNodes = useCallback((ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    const held = nodesRef.current;
    setProjects((prev) =>
      prev.map((p) => {
        if (!p.chatIds.some((id) => ids.has(id))) return p;
        const survivingTrees = p.trees.filter((t) => !ids.has(t.rootNodeId));
        const nextActive = p.activeTreeId != null && !survivingTrees.some((t) => t.id === p.activeTreeId)
          ? pickLandingTreeId(survivingTrees, held)
          : p.activeTreeId;
        return {
          ...p,
          chatIds: p.chatIds.filter((id) => !ids.has(id)),
          edges: p.edges.filter((e) => !ids.has(e.source) && !ids.has(e.target)),
          trees: survivingTrees,
          activeTreeId: nextActive,
        };
      }),
    );
    const next = { ...nodesRef.current };
    ids.forEach((id) => delete next[id]);
    nodesRef.current = next;
    setNodes(next);
    bumpStructureVersion?.();
  }, [bumpStructureVersion, nodesRef, setNodes, setProjects]);

  const purgeDeletion = useCallback((groupId: string) => {
    const ids = new Set<string>();
    for (const [id, n] of Object.entries(nodesRef.current)) {
      if (n.deletionGroupId === groupId) ids.add(id);
    }
    dropPurgedNodes(ids);
  }, [dropPurgedNodes, nodesRef]);

  const restoreLastDeletion = useCallback((): string | null => {
    const gidToAt = new Map<string, number>();
    for (const n of Object.values(nodesRef.current)) {
      if (!n.deletionGroupId || !n.deletedAt) continue;
      if (isArchiveGroupId(n.deletionGroupId)) continue; // ⌘Z is trash-only
      const cur = gidToAt.get(n.deletionGroupId);
      if (cur === undefined || n.deletedAt > cur) gidToAt.set(n.deletionGroupId, n.deletedAt);
    }
    let newest: string | null = null;
    let newestAt = -Infinity;
    gidToAt.forEach((at, g) => {
      if (at > newestAt) {
        newest = g;
        newestAt = at;
      }
    });
    if (!newest) return null;
    return restoreDeletion(newest);
  }, [nodesRef, restoreDeletion]);

  const emptyTrash = useCallback(() => {
    const gids = new Set<string>();
    for (const n of Object.values(nodesRef.current)) {
      if (n.deletionGroupId && !isArchiveGroupId(n.deletionGroupId)) gids.add(n.deletionGroupId);
    }
    gids.forEach((g) => purgeDeletion(g));
  }, [nodesRef, purgeDeletion]);

  /**
   * Permanently purge a single deletion group, awaiting backend
   * confirmation before clearing local state. Resolves with the count of
   * rows the backend physically removed. Throws if the backend rejects so
   * the caller can keep the local trash entry visible and surface an error.
   *
   * The persistence interval is paused for the duration so an in-flight
   * pre-purge POST /sync cannot revive the rows by re-inserting them.
   */
  const purgeDeletionAsync = useCallback(
    async (groupId: string): Promise<{ purged: number }> => {
      const nodesById = nodesRef.current;
      const ids: string[] = [];
      let projectId: string | undefined;
      for (const [id, n] of Object.entries(nodesById)) {
        if (n.deletionGroupId !== groupId) continue;
        ids.push(id);
        if (!projectId) projectId = n.projectId;
      }
      if (ids.length === 0 || !projectId) return { purged: 0 };

      if (syncPausedRef) syncPausedRef.current = true;
      try {
        const res = await apiPurgeWorkspaceNodes(projectId, ids);
        purgeDeletion(groupId);
        return { purged: res.purged ?? 0 };
      } finally {
        if (syncPausedRef) syncPausedRef.current = false;
      }
    },
    [nodesRef, purgeDeletion, syncPausedRef],
  );

  /**
   * Permanently purge every deletion group across every workspace,
   * awaiting backend confirmation before clearing local state. Calls one
   * `/trash/empty` endpoint per workspace in parallel. Resolves with the
   * aggregated row count; throws on the first backend failure so callers
   * can decide whether to retry. Local state is only cleared on success.
   */
  const emptyTrashAsync = useCallback(
    async (): Promise<{ purged: number }> => {
      const workspaceIds = new Set<string>();
      for (const n of Object.values(nodesRef.current)) {
        if (n.deletionGroupId && !isArchiveGroupId(n.deletionGroupId)) workspaceIds.add(n.projectId);
      }
      if (workspaceIds.size === 0) return { purged: 0 };

      if (syncPausedRef) syncPausedRef.current = true;
      try {
        const results = await Promise.all(
          Array.from(workspaceIds).map((id) => apiEmptyWorkspaceTrash(id)),
        );
        const total = results.reduce((s, r) => s + (r.purged ?? 0), 0);
        emptyTrash();
        return { purged: total };
      } finally {
        if (syncPausedRef) syncPausedRef.current = false;
      }
    },
    [nodesRef, emptyTrash, syncPausedRef],
  );

  return {
    deleteSubtree,
    deleteNode,
    trimNode,
    archiveNode,
    restoreDeletion,
    moveDeletionGroupLane,
    purgeDeletion,
    dropPurgedNodes,
    purgeDeletionAsync,
    restoreLastDeletion,
    emptyTrash,
    emptyTrashAsync,
  };
}
