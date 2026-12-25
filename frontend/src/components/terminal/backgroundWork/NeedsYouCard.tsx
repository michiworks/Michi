import React from 'react';
import { plural, type AgentRunInteractionDtoV1, type WorkflowRunDtoV1 } from 'michi-shared';
import { useOptionalChatActions } from '../../../state/chatStore';
import type { LocatedWorkflowRun } from '../../../state/workflowDomain';
import { Button } from '../../ui/controls';
import { ErrorDetails } from '../../ui/ErrorDetails';
import { ChatIcon } from '../icons';
import { ChangeCounts, useAgentRunOfSession } from '../agentRuns/AgentRunControls';
import type { LocatedAgentRun } from '../agentRuns/agentRunSelectors';
import { settleRunChanges, useRunChanges } from '../agentRuns/runChanges';
import { useOpenRunAsChat } from '../agentRuns/useRunActions';
import { AskDetail, useRunAsks, workflowAsks, type Ask } from './AskParts';
import { useWorkflowControls } from './useWorkflowControls';
import { WorkFace } from './WorkFace';
import type { WorkItem } from './workItems';
import { WorkTime } from './workClock';
import { changedFiles } from './workflowText';

/**
 * One item that needs the person, answered on its card: what it asks with
 * its answers, why it failed with a way on, or its changes with Apply. A
 * click anywhere else on the card goes inside.
 */

export interface NeedsYouCardProps {
  item: WorkItem;
  onOpen: (key: string) => void;
  /** Closes the drawer, once a chat opened from the card shows. */
  onClose: () => void;
}

function onOwnControl(event: React.MouseEvent): boolean {
  return event.target instanceof Element && !!event.target.closest('button, a, input, form, pre');
}

function Card({ item, onOpen, why, tone, detail, children, error }: {
  item: WorkItem;
  onOpen: (key: string) => void;
  why?: React.ReactNode;
  tone?: 'failed';
  detail?: React.ReactNode;
  children?: React.ReactNode;
  error?: React.ReactNode;
}) {
  const open = () => onOpen(item.key);
  return (
    // The card's own button is the name; the pointer may land anywhere on it.
    <article className="bgw-card" data-testid="background-work-card" data-reason={item.reason ?? undefined} data-kind={item.kind} data-interaction="" tabIndex={-1} aria-label={item.title}
      onClick={(event) => { if (!onOwnControl(event)) open(); }}>
      <button type="button" className="bgw-card__open" data-work-key={item.key} onClick={open}>
        <WorkFace kind={item.kind} seed={item.seed} state={item.state} size={40} />
        <span className="bgw-card__main">
          <span className="bgw-row__line">
            <span className="bgw-card__title">{item.title}</span>
            {item.from && <span className="bgw-row__from">{item.from}</span>}
          </span>
          {why && <span className="bgw-card__why" data-tone={tone}>{why}</span>}
        </span>
        <span className="bgw-card__time"><WorkTime minutes active={item.active} startedAt={item.startedAt} durationMs={item.durationMs} /></span>
      </button>
      {detail}
      {children && <div className="bgw-card__acts">{children}</div>}
      {error && <div role="alert" className="bgw-card__error bgw-error">{error}</div>}
    </article>
  );
}

/* ── It asks ── */

function AskCard({ ask, more, error, ...props }: Pick<NeedsYouCardProps, 'item' | 'onOpen'> & { ask: Ask | undefined; more: number; error?: React.ReactNode; children?: React.ReactNode }) {
  if (!ask) return <Card {...props} why="Waiting for you" error={error} />;
  const why = more > 0 ? `${ask.title}, and ${more} more` : ask.title;
  return <Card item={props.item} onOpen={props.onOpen} why={why} detail={ask.detail && <AskDetail ask={ask} />} error={error}>{ask.answers}</Card>;
}

function RunAskCard({ resource, interactions, ...props }: NeedsYouCardProps & { resource: LocatedAgentRun; interactions: readonly AgentRunInteractionDtoV1[] }) {
  const { asks, error } = useRunAsks(resource, interactions);
  return <AskCard {...props} ask={asks[0]} more={asks.length - 1} error={error} />;
}

/** The chat a run's waiting branch asks in: its question is answered there. */
function askingChat(run: WorkflowRunDtoV1): string | undefined {
  const branch = run.multiModel?.threads.find((thread) => !thread.removed && thread.childNodeId && thread.steps.some((step) => step.status === 'waiting'));
  if (branch?.childNodeId) return branch.childNodeId;
  const step = run.nodes.find((node) => node.needsInput && node.open && 'thread' in node.open);
  return step?.open && 'thread' in step.open ? step.open.thread : undefined;
}

function WorkflowAskCard({ located, ...props }: NeedsYouCardProps & { located: LocatedWorkflowRun }) {
  const chat = useOptionalChatActions();
  const { run, pending, error, answer } = useWorkflowControls(located, runKeyOf(props.item));
  const asks = workflowAsks(run, pending === 'answer', answer);
  const nodeId = asks.length === 0 ? askingChat(run) : undefined;
  return (
    <AskCard {...props} ask={asks[0]} more={asks.length - 1} error={error}>
      {nodeId && chat && <Button size="decision" onClick={() => { if (chat.revealNode(nodeId)) props.onClose(); }}><ChatIcon size="sm" /> Open chat</Button>}
    </AskCard>
  );
}

/* ── It failed ── */

function RunFailedCard({ resource, ...props }: NeedsYouCardProps & { resource: LocatedAgentRun }) {
  const { open, opening, error } = useOpenRunAsChat(resource, props.onClose);
  return (
    <Card item={props.item} onOpen={props.onOpen} why={props.item.error ?? 'Failed'} tone="failed" error={error && <>{error.headline}<ErrorDetails text={error.detail} /></>}>
      <Button size="decision" busy={opening} busyLabel="Opening…" onClick={open}><ChatIcon size="sm" /> Open as chat</Button>
    </Card>
  );
}

function WorkflowFailedCard({ located, ...props }: NeedsYouCardProps & { located: LocatedWorkflowRun }) {
  const { retry, pending, error } = useWorkflowControls(located, runKeyOf(props.item));
  return (
    <Card item={props.item} onOpen={props.onOpen} why={props.item.error ?? 'Failed'} tone="failed" error={error}>
      {(retry || pending) && <Button size="decision" busy={!!pending} busyLabel="Trying…" onClick={retry}>Try again</Button>}
    </Card>
  );
}

/* ── It left changes ── */

function ChangesLine({ files, counts }: { files: number; counts: React.ReactNode }) {
  return <>{plural(files, 'file')} {counts}</>;
}

function RunChangesCard({ resource, ...props }: NeedsYouCardProps & { resource: LocatedAgentRun }) {
  const entry = useRunChanges(resource);
  if (entry?.status !== 'ready') return <Card item={props.item} onOpen={props.onOpen} />;
  const { value, settling, error } = entry;
  const conflict = value.status === 'conflict' ? `Not applied: ${value.conflicts.join(', ') || 'conflicts'}` : undefined;
  return (
    <Card item={props.item} onOpen={props.onOpen} why={<ChangesLine files={value.files.length} counts={<ChangeCounts value={value} />} />} error={error ?? conflict}>
      <Button size="decision" variant="primary" busy={settling === 'apply'} busyLabel="Applying…" disabled={settling === 'discard'} onClick={() => { void settleRunChanges(resource, 'apply'); }}>Apply</Button>
      <Button size="decision" onClick={() => props.onOpen(props.item.key)}>Review</Button>
    </Card>
  );
}

function WorkflowChangesCard({ located, ...props }: NeedsYouCardProps & { located: LocatedWorkflowRun }) {
  const { run, script, pending, error } = useWorkflowControls(located, runKeyOf(props.item));
  const { changes } = run;
  if (!changes) return <Card item={props.item} onOpen={props.onOpen} />;
  const changed = changedFiles(changes);
  return (
    <Card item={props.item} onOpen={props.onOpen} why={<ChangesLine files={changed.count} counts={<ChangeCounts value={changed} />} />} error={error}>
      {script.apply && <Button size="decision" variant="primary" busy={pending === 'apply'} busyLabel="Applying…" disabled={pending === 'discard'} onClick={script.apply}>Apply</Button>}
      <Button size="decision" onClick={() => props.onOpen(props.item.key)}>Review</Button>
    </Card>
  );
}

function runKeyOf(item: WorkItem): string {
  return item.ref.focus.kind === 'workflow' ? item.ref.focus.runKey : '';
}

/** The card of an item, by what it is and what it needs. A native agent and a command have no action of their own. */
export const NeedsYouCard = React.memo(function NeedsYouCard(props: NeedsYouCardProps) {
  const { item } = props;
  const found = useAgentRunOfSession(item.ref.focus.kind === 'subagent' ? item.ref.focus.sessionId : '');
  if (item.run) {
    if (item.reason === 'asks') return <WorkflowAskCard {...props} located={item.run} />;
    return item.reason === 'failed' ? <WorkflowFailedCard {...props} located={item.run} /> : <WorkflowChangesCard {...props} located={item.run} />;
  }
  if (found) {
    if (item.reason === 'asks') return <RunAskCard {...props} resource={found.resource} interactions={found.interactions} />;
    return item.reason === 'failed' ? <RunFailedCard {...props} resource={found.resource} /> : <RunChangesCard {...props} resource={found.resource} />;
  }
  return <Card item={item} onOpen={props.onOpen} why={item.error ?? (item.reason === 'failed' ? 'Failed' : undefined)} tone={item.reason === 'failed' ? 'failed' : undefined} />;
});
