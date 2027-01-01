import React, { useEffect, useMemo, useState } from 'react';
import { formatTokenCount, isAgentRunTerminal, type AgentRunEventV1, type AgentRunInteractionDtoV1 } from 'michi-shared';
import { useOptionalAgentDomain } from '../../../state/agentDomain';
import { agentRunNeedsYou } from '../../../state/agentRunParents';
import type { SubagentActivity, SubagentInfo } from '../../../state/chatTypes';
import MarkdownContent from '../../MarkdownContent';
import { Button } from '../../ui/controls';
import { ErrorDetails } from '../../ui/ErrorDetails';
import { SkeletonList } from '../../ui/Loading';
import { useAgentRunOfSession } from '../agentRuns/AgentRunControls';
import { agentRunIdentityOfSession, agentRunPermissionDenial, agentRunTimeline, projectAgentRunSubagent, type RunTimelineItem } from '../agentRuns/agentRunSubagent';
import { environmentLabel, runtimeProfileLabel, serviceTierLabel, type LocatedAgentRun } from '../agentRuns/agentRunSelectors';
import { useOpenRunAsChat, useStopRun } from '../agentRuns/useRunActions';
import { ChatIcon } from '../icons';
import { isRunningStatus } from '../toolCallGrouping';
import { subagentRowTitle, subagentShownDurationMs, subagentTone } from '../subagents/subagentPresentation';
import { RunAskBar } from './AskParts';
import { InsideBody, InsideHead, StatusLine } from './InsideBody';
import { HeaderActions, useInside } from './insideContext';
import { NestedWorkRows } from './NestedWorkRows';
import { RunChangesSection } from './RunChangesSection';
import { activityItems, StepTrail } from './StepTrail';
import { TaskBubble } from './TaskBubble';
import { useConversationSubagent } from './useConversationSubagent';
import { WorkClock, WorkTime } from './workClock';
import { agentSeed, type WorkState } from './workItems';

/**
 * One agent, read as a conversation: its task as the person's message, what
 * it did and wrote in order, what it does now, and how it ended. A Run can
 * be stopped, answered and opened as a chat; an agent its runtime started
 * itself has none of these.
 */
export function AgentInside({ nodeId, sessionId, actions, gone }: {
  nodeId: string;
  sessionId: string;
  /** What its workflow lets the person do with it. */
  actions?: React.ReactNode;
  /** Its page when its Run cannot be read: what its workflow kept of it. */
  gone?: React.ReactNode;
}) {
  const found = useAgentRunOfSession(sessionId);
  const isRun = agentRunIdentityOfSession(sessionId) !== null;
  const native = useConversationSubagent(isRun ? null : nodeId, isRun ? undefined : sessionId);
  const loading = useRunHistory(sessionId);
  if (found) return <RunInside nodeId={nodeId} sessionId={sessionId} resource={found.resource} events={found.events} interactions={found.interactions} actions={actions} />;
  if (native) return <NativeInside subagent={native.subagent} active={native.active} />;
  if (gone && !loading) return <>{gone}</>;
  return <InsideBody testId="background-work-agent">{loading ? <SkeletonList rows={3} label="Loading…" slowAfterMs={false} /> : <p className="bgw-empty">This agent is no longer here</p>}</InsideBody>;
}

/** Reads the Run's whole history once it is opened; true until that is settled. */
function useRunHistory(sessionId: string): boolean {
  const reconcile = useOptionalAgentDomain()?.reconcileRun;
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const identity = agentRunIdentityOfSession(sessionId);
    if (!identity || !reconcile) { setSettled(sessionId); return; }
    let gone = false;
    reconcile(identity).catch(() => undefined).finally(() => { if (!gone) setSettled(sessionId); });
    return () => { gone = true; };
  }, [sessionId, reconcile]);
  return settled !== sessionId;
}

/**
 * An ended Run says its result twice: in the bundle it hands its parent, then
 * as its last words. Its last words are the one shown; the bundle is in the
 * step that handed it over, and shows here when the Run ended on a step.
 */
function splitResult(items: readonly RunTimelineItem[], bundle: string | undefined): { steps: readonly RunTimelineItem[]; result: string | undefined } {
  const last = items[items.length - 1];
  return bundle && last?.kind === 'text' ? { steps: items.slice(0, -1), result: last.text } : { steps: items, result: bundle };
}

function RunInside({ nodeId, sessionId, resource, events, interactions, actions }: {
  nodeId: string;
  sessionId: string;
  resource: LocatedAgentRun;
  events?: readonly AgentRunEventV1[];
  interactions: readonly AgentRunInteractionDtoV1[];
  actions?: React.ReactNode;
}) {
  const { close, enter } = useInside();
  const run = resource.value;
  const subagent = useMemo(() => projectAgentRunSubagent(resource, events), [resource, events]);
  const ended = isAgentRunTerminal(run.status);
  const cleared = run.eventsClearedAt !== undefined;
  const { steps: items, result } = useMemo(() => {
    const all = events && !cleared ? agentRunTimeline(events) : [];
    return ended ? splitResult(all, subagent.result) : { steps: all, result: subagent.result };
  }, [events, cleared, ended, subagent.result]);
  const asks = agentRunNeedsYou(run);
  const denial = agentRunPermissionDenial(run, events, interactions);
  const last = items[items.length - 1];
  const heldStep = asks && last?.kind === 'tool' && isRunningStatus(last.tool.status) ? last.tool.id : asks ? '*' : null;
  const cwd = run.executionEnvironment?.cwd;
  const roots = useMemo(() => (cwd ? [cwd] : []), [cwd]);
  const tokens = subagent.usage?.totalTokens;
  return (
    <>
      <RunHeaderActions resource={resource} ended={ended} onOpened={close} />
      <AgentPage subagent={subagent} result={result} active={!ended} waiting={asks} bar={asks && <RunAskBar sessionId={sessionId} />}
        steps={<StepTrail items={items} running={!ended} waitingOn={heldStep} cleared={cleared} roots={roots} since={events?.at(-1)?.createdAt ?? run.startedAt ?? undefined} />}
        meta={[environmentLabel(run), runtimeProfileLabel(run), serviceTierLabel(run), tokens !== undefined ? `${formatTokenCount(tokens)} tokens` : null]}>
        {denial && <p className="bgw-note" data-testid="background-work-restricted">Restricted: {denial.tool}, {denial.reason}</p>}
        {actions}
        <RunChangesSection resource={resource} />
        <NestedWorkRows title="Started" runId={run.id} nodeId={nodeId} workspaceId={run.workspaceId} backendConnectionId={resource.backendConnectionId} depth={0}
          onOpenRun={(node, session) => enter({ at: 'item', ref: { nodeId: node, focus: { kind: 'subagent', sessionId: session } } }, subagentRowTitle(subagent).title)} onClose={close} />
      </AgentPage>
    </>
  );
}

function RunHeaderActions({ resource, ended, onOpened }: { resource: LocatedAgentRun; ended: boolean; onOpened: () => void }) {
  const { stop, stopping, error: stopError } = useStopRun(resource);
  const { open, opening, error: openError } = useOpenRunAsChat(resource, onOpened);
  const error = stopError ?? openError;
  return (
    <>
      <HeaderActions>
        {!ended && <Button variant="ghost" className="bgw-stop" busy={stopping} busyLabel="Stopping…" onClick={stop}>Stop</Button>}
        <Button size="decision" busy={opening} busyLabel="Opening…" onClick={open}><ChatIcon size="md" /> Open as chat</Button>
      </HeaderActions>
      {error && <div role="alert" className="bgw-notice bgw-error">{error.headline}<ErrorDetails text={error.detail} /></div>}
    </>
  );
}

const NO_ACTIVITY: readonly SubagentActivity[] = [];

function NativeInside({ subagent, active }: { subagent: SubagentInfo; active: boolean }) {
  const activity = subagent.activity ?? NO_ACTIVITY;
  const items = useMemo(() => activityItems(activity, active), [activity, active]);
  const last = activity[activity.length - 1];
  const atWork = active && last?.kind === 'tool' && isRunningStatus(last.status);
  const tokens = subagent.usage?.totalTokens;
  return (
    <AgentPage subagent={subagent} result={subagent.result} active={active}
      steps={<StepTrail items={items} running={active} atWork={atWork} dropped={subagent.activityDropped} cleared={subagent.eventsClearedAt !== undefined} since={last?.endedAt ?? subagent.startedAt} />}
      meta={[subagent.model, tokens !== undefined ? `${formatTokenCount(tokens)} tokens` : null]} />
  );
}

function AgentPage({ subagent, result, active, waiting = false, bar, steps, meta, children }: {
  subagent: SubagentInfo;
  result: string | undefined;
  active: boolean;
  waiting?: boolean;
  bar?: React.ReactNode;
  steps: React.ReactNode;
  meta: ReadonlyArray<string | null | undefined>;
  children?: React.ReactNode;
}) {
  const tone = subagentTone(subagent, active);
  const state: WorkState = active ? (waiting ? 'waiting' : 'running') : tone === 'failed' ? 'failed' : tone === 'cancelled' ? 'stopped' : 'done';
  const ran = active ? undefined : subagentShownDurationMs(subagent, false, Date.now());
  const time = active ? subagent.startedAt !== undefined : ran !== undefined;
  const said = meta.filter(Boolean);
  return (
    <WorkClock ticking={active}>
      <InsideBody follow={active} bar={bar} testId="background-work-agent">
        <InsideHead kind="agent" seed={agentSeed(subagent.sessionId)} state={state} title={subagentRowTitle(subagent).title}
          status={<StatusLine state={state} time={time && <WorkTime active={active} startedAt={subagent.startedAt} durationMs={ran} />} />} />
        {subagent.prompt && <TaskBubble text={subagent.prompt} />}
        {steps}
        {/* A stopped agent's error is the reason it stopped, not a failure. */}
        {subagent.error && <div className="bgw-end" data-testid="background-work-error" data-tone={state === 'failed' ? 'failed' : undefined}>{subagent.error}</div>}
        {result && <div className="bgw-result" data-testid="background-work-result"><MarkdownContent text={result} className="bgw-prose" /></div>}
        {children}
        {said.length > 0 && <p className="bgw-meta" data-testid="background-work-meta">{said.join(' · ')}</p>}
      </InsideBody>
    </WorkClock>
  );
}
