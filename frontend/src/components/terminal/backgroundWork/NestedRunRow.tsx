import React, { useId, useMemo } from 'react';
import { isTerminalRunStatus, runtimeShortLabel, type RunSummaryV1 } from 'michi-shared';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { useOptionalChatActions } from '../../../state/chatStore';
import { agentRunSessionId, projectAgentRunSubagent } from '../agentRuns/agentRunSubagent';
import { useAgentRunOfSession } from '../agentRuns/AgentRunControls';
import { LoadAgentRunHistory } from '../agentRuns/useConversationAgentRuns';
import { SubagentDetail, subagentDetailDomId } from '../subagents/SubagentDetail';
import { DisclosureChevron } from '../primitives';
import { RUN_STATUS_WORD, runLeafState } from './runNesting';
import { GLYPH_BOX, StateGlyph } from './workCardParts';
import './workControls.css';

/**
 * A Run another one started, as a compact row of the workflow and compare
 * cards: its name and unified status. An Agent Run's row opens its detail in
 * place (task, steps, approvals, Stop), a chat's row opens the chat; other
 * Runs only say how they stand.
 */

const ellipsis: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
/** Each level of nesting steps in this far. */
const DEPTH_INDENT = 16;
const ROW_PAD = 8;
const GLYPH_GAP = 10;
/** StateGlyph's box (GLYPH_BOX). */
const GLYPH_WIDTH = 10;

const EXECUTOR_NOUN: Record<RunSummaryV1['executor'], string> = { headless: 'Agent Run', thread: 'Chat', script: 'Workflow', observed: 'Workflow' };

/** Its title, else its runtime, else what kind of Run it is. */
export function runName(run: RunSummaryV1): string {
  return run.title?.trim() || (run.runtime ? runtimeShortLabel(run.runtime) ?? run.runtime : '') || (run.skin === 'compare' ? 'Compare' : EXECUTOR_NOUN[run.executor]);
}

function statusColor(run: RunSummaryV1): string {
  if (run.status === 'failed') return 'var(--term-danger-text)';
  if (run.status === 'waiting' || run.status === 'paused') return 'var(--term-waiting-text)';
  return 'var(--term-muted)';
}

function nameColor(run: RunSummaryV1): string {
  if (run.status === 'failed') return 'var(--term-danger-text)';
  return isTerminalRunStatus(run.status) ? 'var(--term-mid)' : 'var(--term-fg)';
}

export const NestedRunRow = React.memo(function NestedRunRow({ run, depth, backendConnectionId, rowKey, expanded, onToggle, onClose }: {
  run: RunSummaryV1;
  depth: number;
  backendConnectionId: string;
  rowKey: string;
  expanded: boolean;
  onToggle: (key: string) => void;
  onClose?: () => void;
}) {
  const instanceId = useId();
  const stacked = usePhoneLayout();
  const chat = useOptionalChatActions();
  const sessionId = run.executor === 'headless' ? agentRunSessionId({ backendConnectionId, id: run.id }) : '';
  const found = useAgentRunOfSession(sessionId);
  const resource = found?.resource;
  const events = found?.events;
  // The Agent Run as the drawer's subagent rows read it, for its detail.
  const subagent = useMemo(() => (resource ? projectAgentRunSubagent(resource, events) : null), [resource, events]);
  const detailId = subagent && onClose ? subagentDetailDomId(subagent) : instanceId;
  const name = runName(run);
  const word = RUN_STATUS_WORD[run.status];
  const indent = ROW_PAD + depth * DEPTH_INDENT;
  const rowStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: GLYPH_GAP, width: '100%', minWidth: 0, boxSizing: 'border-box', margin: 0,
    minHeight: stacked ? 44 : 28, padding: `4px ${ROW_PAD}px 4px ${indent}px`, fontFamily: 'var(--ui-font)',
  };
  const content = (
    <>
      <StateGlyph state={runLeafState(run.status)} />
      <span data-testid="background-run-child-name" style={{ ...ellipsis, flex: 1, fontSize: 'var(--fs-md)', color: nameColor(run) }}>{name}</span>
      <span data-testid="background-run-child-status" style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: statusColor(run) }}>{word}</span>
    </>
  );
  const nodeId = run.executor === 'thread' ? run.nodeId : null;
  const openChat = chat && nodeId ? () => { if (chat.revealNode(nodeId)) onClose?.(); } : undefined;
  return (
    <li data-testid="background-run-child" data-run-id={run.id} data-status={run.status} data-depth={depth}
      data-background-work-key={onClose && subagent ? rowKey : undefined} style={{ listStyle: 'none', minWidth: 0 }}>
      {subagent ? (
        <>
          <button type="button" aria-expanded={expanded} aria-controls={expanded ? detailId : undefined}
            aria-label={`${name}, ${word}`} onClick={() => onToggle(rowKey)} className="t-hover-bg-alt background-work-row" style={rowStyle}>
            {content}
            <DisclosureChevron open={expanded} style={{ ...GLYPH_BOX, fontSize: 'var(--fs-xs)', color: 'var(--term-faint)' }} />
          </button>
          {expanded && (
            <>
              <LoadAgentRunHistory sessionId={sessionId} />
              <SubagentDetail id={detailId} subagent={subagent} active={!isTerminalRunStatus(run.status)} style={{ margin: `0 ${ROW_PAD}px 10px ${indent + GLYPH_WIDTH + GLYPH_GAP}px` }} />
            </>
          )}
        </>
      ) : openChat ? (
        <button type="button" aria-label={`Open ${name}, ${word}`} onClick={openChat} className="t-hover-bg-alt background-work-row" style={rowStyle}>
          {content}
        </button>
      ) : (
        <div style={rowStyle}>{content}</div>
      )}
    </li>
  );
});
