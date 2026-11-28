import type { ChatNodeState } from './chatTypes';
import { readStreaming, sameIdSet, STREAMING, useIndexed } from './nodeStatusHooks';

/**
 * The nodes whose status is 'streaming': the whole-map scan the node status
 * index's streaming slice replaces, kept as its reference and for stores
 * without an index. Module-level, so useStructuralSelector's cache holds.
 */
export function selectStreamingNodeIds(nodes: Record<string, ChatNodeState>): ReadonlySet<string> {
  const out = new Set<string>();
  for (const [id, node] of Object.entries(nodes)) {
    if (node.status === 'streaming') out.add(id);
  }
  return out;
}

/** The nodes whose status is 'streaming', as one set until that changes. */
export function useStreamingNodeIds(): ReadonlySet<string> {
  return useIndexed(STREAMING, readStreaming, selectStreamingNodeIds, sameIdSet);
}
