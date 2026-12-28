import { NODE_OUTLINE_COLUMNS } from 'michi-shared';
import type { StructureEditGuards } from '../state/structureMerge';

/** Guards of a window with no edit the backend has not confirmed. */
export const quietStructureGuards = (overrides: Partial<StructureEditGuards> = {}): StructureEditGuards => ({
  trashOperationsSince: () => [],
  workspaceFieldEdited: () => false,
  treeFieldEdited: () => false,
  nodeFieldEdited: () => false,
  pendingDeletes: () => ({ treeIds: new Set(), edgeIds: new Set() }),
  pendingEdgeUpserts: () => new Set(),
  heldByBackendBefore: () => false,
  ...overrides,
});

/** A structure read that began at 1 000 ms, in such a window. */
export const quietStructureRead = { readStartedAt: 1_000, guards: quietStructureGuards() };

/** The same workspace as an outline read answers it: whole rows only for `whole`. */
export function outlined<W extends { nodes: Array<{ id: string }> }>(workspace: W, whole: (nodeId: string) => boolean) {
  return {
    ...workspace,
    nodes: workspace.nodes.filter((node) => whole(node.id)),
    nodeOutlines: workspace.nodes.filter((node) => !whole(node.id)).map((node) => {
      const row = node as Record<string, unknown>;
      return Object.fromEntries(NODE_OUTLINE_COLUMNS.filter((column) => row[column] != null).map((column) => [column, row[column]]));
    }),
  };
}
