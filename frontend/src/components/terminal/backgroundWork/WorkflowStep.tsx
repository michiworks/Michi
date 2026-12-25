import React, { useMemo } from 'react';
import { isWorkflowScriptRun, plural, type WorkflowNodeDto, type WorkflowRunDtoV1 } from 'michi-shared';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import { useOptionalChatActions } from '../../../state/chatStore';
import MarkdownContent from '../../MarkdownContent';
import { Button } from '../../ui/controls';
import { LineRow } from '../AgentLineBlocks';
import { ChatIcon } from '../icons';
import { formatWorkflowTokens, watchGiveUp, watchSummary } from '../workflows/workflowPresentation';
import type { WorkflowScriptRunCommands } from '../workflows/workflowScriptCommands';
import { InsideBody, InsideHead, StatusLine } from './InsideBody';
import { HeaderActions, useInside } from './insideContext';
import { readResultValue } from './resultValue';
import { ResultValueView } from './ResultValueView';
import { TaskBubble } from './TaskBubble';
import { WorkTime, useWorkClock } from './workClock';
import type { WorkState } from './workItems';
import type { CardLeafState } from './workflowCardModel';
import { CUT_NOTE, jsonResult, leafDurationMs, scriptStepMeta } from './workflowText';

export function leafWorkState(state: CardLeafState): WorkState {
  switch (state) {
    case 'failed': return 'failed';
    case 'completed': return 'done';
    case 'waiting': return 'waiting';
    case 'cancelled': case 'skipped': return 'stopped';
    default: return 'running';
  }
}

const LEAF_WORD: Record<CardLeafState, string> = {
  queued: 'Not started', running: 'Running', paused: 'Paused', waiting: 'Waiting for you', completed: 'Done', failed: 'Failed', cancelled: 'Stopped', skipped: 'Skipped',
};

/** The face of a workflow's agent: its Run's when it is one, so it is the same face inside. */
export function stepSeed(run: Pick<WorkflowRunDtoV1, 'id'>, node: WorkflowNodeDto): string {
  return node.open && 'run' in node.open ? node.open.run : `${run.id}:${node.id}`;
}

/** What a script's step can do: check or stop a wait, or run a failed step again. */
export function StepActions({ node, commands }: { node: WorkflowNodeDto; commands: WorkflowScriptRunCommands }) {
  const waits = node.kind === 'watch' && (node.status === 'running' || node.status === 'paused');
  const auth = waits && node.status === 'paused' ? commands.refreshAuthentication : undefined;
  const retry = node.status === 'failed' ? commands.retryStep : undefined;
  if (!auth && !retry && !(waits && (commands.checkWait || commands.stopWait))) return null;
  return (
    <div className="bgw-step__acts" data-testid="workflow-step-actions">
      {auth && <Button size="decision" onClick={auth}>Refresh Authentication</Button>}
      {waits && !auth && commands.checkWait && <Button size="decision" onClick={() => commands.checkWait?.(node.id)}>Check now</Button>}
      {waits && commands.stopWait && <Button size="decision" variant="ghost" onClick={() => commands.stopWait?.(node.id)}>Stop waiting</Button>}
      {retry && <Button size="decision" title="The rest replays from the log" onClick={() => retry(node.id)}>Try again</Button>}
    </div>
  );
}

/** A step's own words: what it was asked, what it does now, why it failed, what it gave back. In place under its stage, or as a page. */
export function WorkflowStepBody({ run, node, commands }: { run: WorkflowRunDtoV1; node: WorkflowNodeDto; commands: WorkflowScriptRunCommands }) {
  const now = useWorkClock();
  const value = useMemo(() => readResultValue(node.result), [node.result]);
  const json = useMemo(() => jsonResult(node.result), [node.result]);
  const live = node.status === 'running' || node.status === 'paused';
  // Only a script's wait says what it waits for and how often it checked (U5).
  const watch = node.kind === 'watch' && isWorkflowScriptRun(run) ? node.watch : undefined;
  const script = scriptStepMeta(node);
  const summary = watch ? watchSummary(node, now) : live && !node.currentTool ? node.statusMessage : undefined;
  const meta = [
    ...script,
    node.agentName && node.agentName !== node.title ? node.agentName : undefined,
    !node.runtime && node.model ? modelDisplayLabel(run.runtime, node.model, []) : undefined,
    watch ? plural(watch.polls, 'check') : undefined,
    watch ? watchGiveUp(node, now) : undefined,
    node.attempt !== undefined && node.attempt > 1 ? `attempt ${node.attempt}` : undefined,
    node.toolCount ? `${node.toolCount} ${node.toolCount === 1 ? 'tool' : 'tools'}` : undefined,
    formatWorkflowTokens(node.usage?.totalTokens),
  ].filter(Boolean);
  return (
    <div className="bgw-step" data-testid="workflow-node-detail">
      {node.prompt && <TaskBubble text={node.prompt} />}
      {watch?.label && <p className="bgw-note">{watch.link ? <a className="wf-watch-link" href={watch.link} target="_blank" rel="noopener noreferrer">{watch.label} ↗</a> : watch.label}</p>}
      {live && node.currentTool && <div className="bgw-steps"><LineRow step live view={{ icon: 'dot', lead: node.currentTool }} /></div>}
      {summary && <p className="bgw-note" data-tone={node.status === 'paused' ? 'waiting' : undefined}>{summary}</p>}
      {node.error && <div className="bgw-end" data-tone="failed">{node.error}</div>}
      {node.result && (
        <div className="bgw-result">
          {value !== undefined
            ? <ResultValueView result={value} compact cutNote={run.runtime === 'claude' ? CUT_NOTE.claudeAgent : CUT_NOTE.step} />
            : json !== undefined ? <pre className="bgw-output term-scrollbar">{json}</pre> : <MarkdownContent text={node.result} className="bgw-prose" />}
        </div>
      )}
      <StepActions node={node} commands={commands} />
      {meta.length > 0 && <p className="bgw-meta">{meta.join(' · ')}</p>}
    </div>
  );
}

/** An agent of a workflow that is not a Run of its own, as a page. */
export function WorkflowStepPage({ run, node, state, title, commands, bar }: {
  run: WorkflowRunDtoV1;
  node: WorkflowNodeDto;
  state: CardLeafState;
  title: string;
  commands: WorkflowScriptRunCommands;
  bar?: React.ReactNode;
}) {
  const { close } = useInside();
  const chat = useOptionalChatActions();
  const now = useWorkClock();
  const took = leafDurationMs(node, state, now);
  const active = state === 'running' || state === 'waiting' || state === 'paused';
  const thread = node.open && 'thread' in node.open ? node.open.thread : undefined;
  return (
    <>
      {thread && chat && (
        <HeaderActions><Button size="decision" onClick={() => { if (chat.revealNode(thread)) close(); }}><ChatIcon size="md" /> Open chat</Button></HeaderActions>
      )}
      <InsideBody testId="background-work-step" bar={bar}>
        <InsideHead kind={node.kind === 'watch' ? 'workflow' : 'agent'} seed={stepSeed(run, node)} state={leafWorkState(state)} title={title}
          status={<StatusLine state={leafWorkState(state)} word={LEAF_WORD[state]} time={took !== undefined && <WorkTime active={active && node.startedAt !== undefined} startedAt={node.startedAt} durationMs={took} />} />} />
        <WorkflowStepBody run={run} node={node} commands={commands} />
      </InsideBody>
    </>
  );
}
