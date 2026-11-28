import { useCallback } from 'react';
import { shallowArrayEqual, useNodesSelector } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import { countActiveSubagents, type RunningWorkCounts } from '../../../state/backgroundWork';
import { isBackgroundTaskRunning } from 'michi-shared';
import { useActiveWorkflowCounts, useBackgroundSubagentLiveness, useBackgroundTasks, useWaitingWorkflowNodeIds } from '../../../state/workflowDomain';

const IDLE: RunningWorkCounts = { subagents: 0, workflows: 0 };

/**
 * Running background work per open pane, for the pane-title badges. Chat
 * panes only; other pane items count nothing. A background agent no live
 * process tracks any more does not count (countActiveSubagents). `waiting`
 * is set while one of the conversation's runs waits on an approval.
 *
 * Subagent roster updates are HIGH_FREQ actions the structural channel
 * ignores, so this reads every committed nodes map (useNodesSelector) and
 * returns the same arrays until a count changes: stream chunks do not
 * re-render the caller.
 */
export function usePaneBackgroundWorkCounts(
  paneIds: readonly string[],
  paneItems: Readonly<Record<string, unknown>>,
): (index: number) => RunningWorkCounts {
  const liveness = useBackgroundSubagentLiveness();
  const selectSubagentCounts = useCallback(
    (nodes: Record<string, ChatNodeState>) => paneIds.map((id) => {
      const node = nodes[id];
      return paneItems[id] || node?.kind !== 'chat' ? 0 : countActiveSubagents(node, liveness(node.projectId, node.nodeId));
    }),
    [paneIds, paneItems, liveness],
  );
  const subagents: readonly number[] | undefined = useNodesSelector(selectSubagentCounts, shallowArrayEqual);
  const tasks = useBackgroundTasks();
  const selectCommandCounts = useCallback(
    (nodes: Record<string, ChatNodeState>) => paneIds.map((id) => {
      const node = nodes[id];
      return paneItems[id] || node?.kind !== 'chat' ? 0 : tasks(node.projectId, node.nodeId).filter(isBackgroundTaskRunning).length;
    }),
    [paneIds, paneItems, tasks],
  );
  const commands: readonly number[] | undefined = useNodesSelector(selectCommandCounts, shallowArrayEqual);
  const workflows = useActiveWorkflowCounts(paneIds);
  const waiting = useWaitingWorkflowNodeIds();
  return useCallback((index: number) => {
    const id = paneIds[index];
    if (id === undefined || paneItems[id]) return IDLE;
    const running = commands?.[index] ?? 0;
    const counts: RunningWorkCounts = { subagents: subagents?.[index] ?? 0, workflows: workflows[index] ?? 0, ...(running > 0 ? { commands: running } : {}) };
    if (counts.subagents === 0 && counts.workflows === 0 && running === 0) return IDLE;
    return waiting.has(id) ? { ...counts, waiting: true } : counts;
  }, [paneIds, paneItems, subagents, workflows, commands, waiting]);
}
