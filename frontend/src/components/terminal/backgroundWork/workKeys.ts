import type { BackgroundWorkKeep } from '../../../state/backgroundWork';
import type { BackgroundWorkFocus } from './backgroundWorkEvents';

/** An item of the drawer: its conversation and what it is. */
export interface WorkRef {
  nodeId: string;
  focus: BackgroundWorkFocus;
}

export function itemKey(nodeId: string, focus: BackgroundWorkFocus): string {
  return JSON.stringify([nodeId, focus.kind, focus.kind === 'subagent' ? focus.sessionId : focus.kind === 'command' ? focus.taskId : focus.runKey]);
}

/** selectBackgroundWork's `keep`, per conversation. */
export function keepByNode(refs: Iterable<WorkRef>): Map<string, BackgroundWorkKeep> {
  const byNode = new Map<string, { subagentIds: Set<string>; runKeys: Set<string>; taskIds: Set<string> }>();
  for (const { nodeId, focus } of refs) {
    let keep = byNode.get(nodeId);
    if (!keep) {
      keep = { subagentIds: new Set(), runKeys: new Set(), taskIds: new Set() };
      byNode.set(nodeId, keep);
    }
    if (focus.kind === 'subagent') keep.subagentIds.add(focus.sessionId);
    else if (focus.kind === 'command') keep.taskIds.add(focus.taskId);
    else keep.runKeys.add(focus.runKey);
  }
  return byNode;
}
