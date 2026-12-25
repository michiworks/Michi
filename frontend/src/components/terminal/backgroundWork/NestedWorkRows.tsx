import React, { useMemo } from 'react';
import { isTerminalRunStatus, type RunSummaryV1, type WorkflowRunDtoV1 } from 'michi-shared';
import { useRun, useRunChildren, useRunTree } from '../../../state/runsDomain';
import { useOptionalChatActions } from '../../../state/chatStore';
import { agentRunSessionId } from '../agentRuns/agentRunSubagent';
import { nestedRuns, runLeafState, workflowCardDraws } from './runNesting';
import { runName } from './NestedRunRow';
import { itemKey } from './workKeys';
import type { WorkState } from './workItems';
import { WorkListRow } from './WorkListRow';

const NOT_LISTED = () => false;

function stateOf(run: RunSummaryV1): WorkState {
  switch (runLeafState(run.status)) {
    case 'completed': return 'done';
    case 'failed': return 'failed';
    case 'cancelled': return 'stopped';
    case 'waiting': return 'waiting';
    default: return 'running';
  }
}

/**
 * The Runs an item started, as rows under it (runNesting.ts says which): an
 * Agent Run goes inside, a chat's row opens the chat. `elsewhere`: Runs with
 * a place of their own in the list, not repeated here.
 */
export const NestedWorkRows = React.memo(function NestedWorkRows({ runId, workflow, nodeId, workspaceId, backendConnectionId, elsewhere = NOT_LISTED, depth = 1, title, onOpenRun, onClose }: {
  runId: string;
  /** The workflow it is: the Runs its own steps are, are not rows here. */
  workflow?: WorkflowRunDtoV1;
  nodeId: string;
  workspaceId: string;
  backendConnectionId: string;
  elsewhere?: (id: string) => boolean;
  /** The first level's indent: 1 under a row, 0 on their own. */
  depth?: number;
  /** A heading over them, inside the item. */
  title?: string;
  onOpenRun: (nodeId: string, sessionId: string) => void;
  onClose: () => void;
}) {
  const chat = useOptionalChatActions();
  const direct = useRunChildren(runId, workspaceId);
  const root = useRun(runId, workspaceId);
  // Most items start no Runs: their tree is not walked.
  const tree = useRunTree(direct.length > 0 ? root?.rootRunId ?? runId : null, workspaceId);
  const rows = useMemo(() => (tree.length > 0 ? nestedRuns(runId, tree, workflow && workflowCardDraws(workflow), elsewhere) : []), [runId, tree, workflow, elsewhere]);
  if (rows.length === 0) return null;
  return (
    <div className="bgw-nested" data-testid="background-work-nested" role="group" aria-label="Runs it started">
      {title && <h3 className="bgw-section__title">{title} <span>{rows.length}</span></h3>}
      {rows.map(({ run, depth: level }) => {
        const sessionId = agentRunSessionId({ backendConnectionId, id: run.id });
        const open = run.executor === 'headless' ? () => onOpenRun(nodeId, sessionId)
          : run.executor === 'thread' && run.nodeId && chat ? () => { if (chat.revealNode(run.nodeId!)) onClose(); } : undefined;
        return (
          <NestedRow key={run.id} run={run} itemKey={itemKey(nodeId, { kind: 'subagent', sessionId })} depth={depth + level} open={open} />
        );
      })}
    </div>
  );
});

function NestedRow({ run, itemKey: key, depth, open }: { run: RunSummaryV1; itemKey: string; depth: number; open?: () => void }) {
  const active = !isTerminalRunStatus(run.status);
  const from = run.startedAt ?? run.createdAt;
  return (
    <WorkListRow itemKey={key} kind={run.executor === 'headless' || run.executor === 'thread' ? 'agent' : 'workflow'} seed={run.id} title={runName(run)}
      state={stateOf(run)} active={active} startedAt={from} durationMs={run.endedAt === null ? undefined : Math.max(0, run.endedAt - from)}
      depth={depth} onOpen={open} />
  );
}
