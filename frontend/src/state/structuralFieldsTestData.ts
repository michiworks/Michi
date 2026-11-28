import type { ChatNodeState } from './chatTypes';

/**
 * Node fields structural readers depend on (useStructuralSelector,
 * useStructuralSnapshot): a change to one must move the structure version,
 * whether a dispatch makes it (chatReducers.structural.test.ts) or a write
 * that bypasses dispatch (structuralWrites.test.tsx). Listed explicitly so
 * adding a new node field does not silently widen the invariant.
 */
export const STRUCTURAL_FIELDS = [
  'status', 'kind', 'title', 'deletedAt', 'pinnedAt',
  'markedReadAt', 'seenMessageIds', 'paneWidth', 'digest',
  'lastAssistantAt', 'viewedAt', 'deletionGroupId',
  'completionSeq', 'seenCompletionSeq', 'temporary',
  // Which list shows a node (isVisibleConversationNode) and where it lives:
  // the sidebar's useStructuralSnapshot readers and Activity's derivation.
  'pageId', 'maintenanceJobId', 'scheduledOnlyJobId', 'projectId',
  // A turn whose visible answer is complete runs until its done (Activity's
  // Now; the phone pane switcher's streaming mark).
  'backgroundTurnAssistantId', 'visibleResponseComplete',
] as const;

export function pickStructural(n: ChatNodeState | undefined) {
  if (!n) return undefined;
  const out: Record<string, unknown> = {};
  for (const k of STRUCTURAL_FIELDS) out[k] = (n as unknown as Record<string, unknown>)[k];
  return out;
}
