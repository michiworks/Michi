import React, { useCallback, useRef } from 'react';
import { useNodesSelector } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import {
  describeRunningWork,
  runningWorkTotal,
  sameBackgroundWorkIndicator,
  selectBackgroundWorkIndicator,
  type BackgroundWorkIndicator,
} from '../../../state/backgroundWork';
import { useBackgroundSubagentLiveness, useBackgroundTasks, useWorkflowRunsForNodes } from '../../../state/workflowDomain';
import { HoverTip } from '../../ui/Popover';
import { TOPBAR_TIP_DELAY_MS } from '../TopbarIconButton';
import { openBackgroundWork } from './backgroundWorkEvents';
import { LoadAgentRunHistory, useConversationAgentRunsLookup } from '../agentRuns/useConversationAgentRuns';
import { RUN_STATUS_LABEL } from '../agentRuns/agentRunSelectors';
import { AgentRunGlyph, CheckIcon, ClockIcon, CloseIcon, LockIcon, PauseIcon, RetryIcon, StopIcon } from '../icons';

const STATUS_LABEL = { ...RUN_STATUS_LABEL, active: 'Active', finished: 'Finished' };

/**
 * What the top-bar button shows for the open panes (selectBackgroundWorkIndicator).
 * Stream chunks do not re-render the caller: the value stays the same object
 * until the conversation, a count or the waiting state changes.
 */
export function useBackgroundWorkIndicator(
  paneIds: readonly string[],
  paneItems: Readonly<Record<string, unknown>>,
  focusedId: string | null | undefined,
  workspaceId: string,
): BackgroundWorkIndicator | null {
  const chatPanes = useStableChatPanes(paneIds, paneItems);
  const runs = useWorkflowRunsForNodes(chatPanes);
  const liveness = useBackgroundSubagentLiveness();
  const tasks = useBackgroundTasks();
  const agentRuns = useConversationAgentRunsLookup();
  const select = useCallback(
    (nodes: Record<string, ChatNodeState>) => selectBackgroundWorkIndicator(nodes, chatPanes, focusedId, runs, liveness, tasks, agentRuns, workspaceId),
    [chatPanes, focusedId, runs, liveness, tasks, agentRuns, workspaceId],
  );
  return useNodesSelector(select, sameBackgroundWorkIndicator);
}

/** Chat panes only (pane items are launchers, browsers, files…), as one array until they change. */
function useStableChatPanes(paneIds: readonly string[], paneItems: Readonly<Record<string, unknown>>): readonly string[] {
  const cache = useRef<readonly string[]>([]);
  const next = paneIds.filter((id) => !paneItems[id]);
  const prev = cache.current;
  if (next.length !== prev.length || next.some((id, index) => id !== prev[index])) cache.current = next;
  return cache.current;
}

/** The button's words: running counts, the approval it waits for, or what finished. */
export function backgroundWorkIndicatorLabel(indicator: BackgroundWorkIndicator): string {
  const running = describeRunningWork(indicator.running);
  if (running) return indicator.waiting ? `${running} · waiting for your approval` : running;
  return `${indicator.total} background ${indicator.total === 1 ? 'item' : 'items'} finished`;
}

/**
 * Opens the existing drawer on the chat whose work is counted. Durable
 * Runs show a short state word on desktop and a state glyph on phones.
 */
export default function BackgroundWorkButton({
  paneIds,
  paneItems,
  focusedId,
  workspaceId,
}: {
  paneIds: readonly string[];
  paneItems: Readonly<Record<string, unknown>>;
  focusedId: string | null | undefined;
  workspaceId: string;
}) {
  const indicator = useBackgroundWorkIndicator(paneIds, paneItems, focusedId, workspaceId);
  if (!indicator) return null;
  const runningCount = runningWorkTotal(indicator.running);
  const { runStatus, waiting, needsYouCount } = indicator;
  const state = waiting ? 'waiting' : runStatus ?? (runningCount > 0 ? 'running' : 'done');
  const word = runStatus && (waiting ? 'Needs you' : STATUS_LABEL[runStatus]);
  const count = needsYouCount || runningCount || indicator.total;
  const restricted = indicator.restrictedCount;
  const label = [
    word ? `Background work · ${word} ${count}` : backgroundWorkIndicatorLabel(indicator),
    restricted && `Restricted ${restricted}`, indicator.sourceTitle, indicator.restriction,
  ].filter(Boolean).join(' · ');
  return (
    <>
      {indicator.historySessions?.map((id) => <LoadAgentRunHistory key={id} sessionId={id} />)}
      <HoverTip label={label} delayMs={TOPBAR_TIP_DELAY_MS}>
        <button
          type="button"
          className="t-icon-btn topbar-background-work"
          data-testid="topbar-background-work"
          data-state={state}
          aria-label={word ? label : `${label}. Show background work`}
          aria-haspopup="dialog"
          onClick={() => openBackgroundWork({ nodeId: indicator.nodeId })}
        >
          <span className="topbar-background-work__glyph" aria-hidden="true">
            <WorkGlyph state={state} />
          </span>
          {word && <span className="background-work-status">{word}</span>}
          <span>{count}</span>
          {restricted && <>
            <span aria-hidden="true">·</span>
            <LockIcon size={12} aria-hidden="true" />
            <span className="background-work-status">Restricted</span>
            <span>{restricted}</span>
          </>}
        </button>
      </HoverTip>
    </>
  );
}

function WorkGlyph({ state }: { state: string }) {
  switch (state) {
    case 'queued':
    case 'preparing': return <ClockIcon size={12} />;
    case 'recovering': return <RetryIcon size={12} />;
    case 'waiting': return <PauseIcon size={12} />;
    case 'done':
    case 'finished':
    case 'completed': return <CheckIcon size={12} />;
    case 'failed': return <CloseIcon size={12} />;
    case 'cancelled': return <StopIcon size={12} />;
    default: return <AgentRunGlyph running={state === 'running'} />;
  }
}
