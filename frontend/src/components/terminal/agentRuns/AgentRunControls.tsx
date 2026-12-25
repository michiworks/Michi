import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { isAgentRunTerminal } from 'michi-shared';
import type { AgentRunEventV1, AgentRunInteractionDtoV1 } from 'michi-shared';
import { useOptionalAgentDomain } from '../../../state/agentDomain';
import { agentResourceKey } from '../../../state/agentIdentity';
import { backendEntityId, serverEntityId } from '../../../config/backendIdentity';
import type { AgentRunChanges } from '../../../services/api/agentRunActions';
import { Button } from '../../ui/controls';
import { ErrorDetails } from '../../ui/ErrorDetails';
import type { BannerPermission } from '../PermissionBanner';
import { DetailFold, DetailFooter } from '../subagents/detailParts';
import { AgentRunInteractionCard } from './AgentRunInteractions';
import { agentRunIdentityOfSession, agentRunPermissionDenial } from './agentRunSubagent';
import { agentRunNeedsYou } from '../../../state/agentRunParents';
import { answerAgentRunPermission, RUN_PERMISSION_OPTIONS, useAgentRunPermissionWaits, type AgentRunPermissionWait } from './agentRunPermissionWaits';
import { ACCESS_ICON, ACCESS_LABEL, accessLandsAtOnce } from '../delegation/delegationPresentation';
import { environmentLabel, environmentTier, runIdentity, runtimeProfileLabel, serviceTierLabel, type LocatedAgentRun } from './agentRunSelectors';
import { changedLines, hasWorktreeChanges, useRunChanges } from './runChanges';
import { pendingAsks, useAnswerRun, useOpenRunAsChat, useStopRun } from './useRunActions';
import './agentRuns.css';

/**
 * What only an Agent Run has beside its subagent line: the approvals it waits
 * on (the pane's permission banner, as a native subagent's are, and its
 * Background work detail), on its line the tier it ran on where its changes
 * land at once, and in that detail the worktree changes it made behind a
 * fold row, and the footer line: its tier and what runs it, with Stop while
 * it runs and Open as chat.
 */

const NO_INTERACTIONS: readonly AgentRunInteractionDtoV1[] = [];
const NO_ITEMS: ReadonlyArray<string | undefined> = [];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The Run a subagent session id names, as this window has it. */
export function useAgentRunOfSession(sessionId: string): { resource: LocatedAgentRun; events?: readonly AgentRunEventV1[]; interactions: readonly AgentRunInteractionDtoV1[] } | null {
  const domain = useOptionalAgentDomain();
  const identity = agentRunIdentityOfSession(sessionId);
  if (!domain || !identity) return null;
  const key = agentResourceKey(identity);
  const resource = domain.state.runs[key];
  return resource ? { resource, events: domain.state.eventsByRun[key], interactions: domain.state.interactionsByRun[key] ?? NO_INTERACTIONS } : null;
}

/**
 * On a Run's line: its tier's glyph, only for the two tiers whose changes
 * land at once (Workspace folder, Full access). A Run that reads, or works
 * in a worktree, cannot touch the person's files, so its line says nothing.
 * Nothing for a subagent that is not a Run, or a Run this window has not read.
 */
export function AgentRunTierMark({ sessionId }: { sessionId: string }) {
  const run = useAgentRunOfSession(sessionId)?.resource.value;
  const tier = run ? environmentTier(run) : null;
  if (!tier || !accessLandsAtOnce(tier)) return null;
  const Icon = ACCESS_ICON[tier];
  return (
    <span className="agent-run-tier" data-testid="agent-run-tier" data-tier={tier} title={`${ACCESS_LABEL[tier]} · changes land at once`}>
      <Icon size="sm" />
      <span className="sr-only">{ACCESS_LABEL[tier]}</span>
    </span>
  );
}

/**
 * The Run's interactions, read again while it waits on the person and has
 * none pending here (the event feed names a request; its card needs the
 * interaction). Once per event the Run is at, so a failed read is retried
 * by the Run's next event, not in a loop.
 */
export function useWaitingInteractions(resource: LocatedAgentRun | null, interactions: readonly AgentRunInteractionDtoV1[]) {
  const reconcile = useOptionalAgentDomain()?.reconcileRun;
  const run = resource?.value;
  const waiting = !!run && agentRunNeedsYou(run);
  const pending = interactions.some((interaction) => interaction.status === 'pending' && interaction.kind === run?.waitingReason);
  const read = useRef<string | null>(null);
  const refresh = useCallback(async () => {
    if (reconcile && resource) await reconcile(runIdentity(resource));
  }, [reconcile, resource]);
  const mark = resource ? `${agentResourceKey(runIdentity(resource))}:${resource.value.latestEventSeq}` : null;
  useEffect(() => {
    if (!waiting || pending || !mark || read.current === mark) return;
    read.current = mark;
    void refresh().catch(() => undefined);
  }, [waiting, pending, mark, refresh]);
  return refresh;
}

/** "+226 −198". */
export function ChangeCounts({ value }: { value: Pick<AgentRunChanges, 'files'> }) {
  const { added, removed } = changedLines(value);
  return (
    <span className="agent-run-changes__counts">
      <span className="agent-run-changes__add">+{added}</span> <span className="agent-run-changes__del">−{removed}</span>
    </span>
  );
}

/** The files it changed with their counts, and how they ended. */
export function RunChanges({ value }: { value: AgentRunChanges }) {
  const files = value.files.length;
  const fileWord = `${files} ${files === 1 ? 'file' : 'files'}`;
  return (
    <div className="agent-run-changes" data-status={value.status}>
      {files > 0 && (
        <ul className="agent-run-changes__files" aria-label="Changed files">
          {value.files.map((file) => (
            <li key={file.path}>
              <span className="agent-run-changes__path">{file.path}</span>
              <span className="agent-run-changes__counts">
                <span className="agent-run-changes__add">+{file.added}</span> <span className="agent-run-changes__del">−{file.removed}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {value.status === 'pending' ? (
        <span className="agent-run-changes__note">{fileWord} · <ChangeCounts value={value} /></span>
      ) : (
        <div className={`agent-run-changes__note${value.status === 'conflict' ? ' agent-run-changes__note--error' : ''}`} role="status">
          {value.status === 'applied' && `Applied ${fileWord}`}
          {value.status === 'discarded' && 'Discarded'}
          {value.status === 'conflict' && `Not applied: ${value.conflicts.join(', ') || 'conflicts'}`}
        </div>
      )}
    </div>
  );
}

/**
 * A finished worktree Run's changes behind the detail's "Changes" fold row,
 * with how many files: closed until asked for, open from the start when they
 * were not applied (a conflict). Changes that cannot be read say so in the
 * row's place.
 */
export function AgentRunDetailChanges({ sessionId }: { sessionId: string }) {
  const found = useAgentRunOfSession(sessionId);
  if (!found || !hasWorktreeChanges(found.resource)) return null;
  return <ChangesFold resource={found.resource} />;
}

function ChangesFold({ resource }: { resource: LocatedAgentRun }) {
  const entry = useRunChanges(resource);
  const panelId = useId();
  // The person's choice, once made; until then a conflict shows itself.
  const [chosen, setChosen] = useState<boolean | null>(null);
  if (entry?.status === 'error') {
    return <div role="alert" className="agent-run-changes__note agent-run-changes__note--error agent-run-detail-alert">Couldn’t read the changes<ErrorDetails text={entry.error} /></div>;
  }
  if (entry?.status !== 'ready') return null;
  const value = entry.value;
  const files = value.files.length;
  if (files === 0 && value.status === 'pending') return null;
  const open = chosen ?? value.status === 'conflict';
  return (
    <>
      <DetailFold label="Changes" count={files > 0 ? `${files} ${files === 1 ? 'file' : 'files'}` : undefined}
        open={open} onToggle={() => setChosen(!open)} controls={open ? panelId : undefined} />
      {open && <div id={panelId} className="subagent-panel agent-run-detail-changes"><RunChanges value={value} /></div>}
    </>
  );
}

/** Its pending approvals, answered in place. */
function Approvals({ resource, pending, refresh }: { resource: LocatedAgentRun; pending: readonly AgentRunInteractionDtoV1[]; refresh: () => Promise<void> }) {
  const { respond, busy, error } = useAnswerRun(resource, refresh);
  return (
    <div className="agent-run-approvals">
      {pending.map((interaction) => <AgentRunInteractionCard key={interaction.id} interaction={interaction} busy={busy} onRespond={respond} />)}
      {error && <div role="alert" className="agent-run-changes__note agent-run-changes__note--error">{error}</div>}
    </div>
  );
}

/**
 * A request the pane's permission banner shows for work the conversation
 * started, and its answer: a Run's, or a workflow's (useWorkflowPermission).
 */
export interface AgentRunPermission {
  /** The request's own: a new request is a new banner. */
  key: string;
  /** When it was asked (the backend's clock). */
  since: number;
  permission: BannerPermission;
  respond: (optionId: string) => void;
  error: string | null;
}

/** The request that has waited longest, whichever kind it is; of two asked in the same moment, the first given. */
export function longestWaiting(...requests: ReadonlyArray<AgentRunPermission | null>): AgentRunPermission | null {
  return requests.reduce((first, request) => (request && (!first || request.since < first.since) ? request : first), null);
}

/**
 * The oldest request one of this conversation's Runs waits on the person
 * for, where a native subagent's permission prompt shows: the pane's bottom
 * banner. A workflow's steps ask through their workflow (useWorkflowPermission).
 */
export function useAgentRunPermission(nodeId: string, backendConnectionId: string | undefined): AgentRunPermission | null {
  const waits = useAgentRunPermissionWaits();
  const reconcile = useOptionalAgentDomain()?.reconcileRun;
  const wait = useMemo(() => {
    if (!backendConnectionId) return null;
    const owner = backendEntityId(backendConnectionId, serverEntityId(nodeId, backendConnectionId));
    return waits.filter((item) => item.resource.backendConnectionId === backendConnectionId && item.nodeId === owner)
      .reduce<AgentRunPermissionWait | null>((first, item) => (!first || item.since < first.since ? item : first), null);
  }, [waits, nodeId, backendConnectionId]);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; text: string } | null>(null);
  const respond = useCallback((optionId: string) => {
    if (!wait || busy === wait.key) return;
    setBusy(wait.key); setFailure(null);
    answerAgentRunPermission(wait.resource, wait.interactionId, optionId)
      .then(() => reconcile?.(runIdentity(wait.resource)))
      .catch((reason: unknown) => setFailure({ key: wait.key, text: `Couldn’t confirm the answer: ${errorText(reason)}` }))
      .finally(() => setBusy((key) => (key === wait.key ? null : key)));
  }, [wait, busy, reconcile]);
  return useMemo(() => {
    if (!wait) return null;
    const permission: BannerPermission = {
      toolCallId: wait.key,
      title: wait.text,
      ...(wait.detail ? { detail: wait.detail } : {}),
      ...(wait.source ? { source: wait.source } : {}),
      busy: busy === wait.key,
      options: [...RUN_PERMISSION_OPTIONS],
    };
    return { key: wait.key, since: wait.since, permission, respond, error: failure?.key === wait.key ? failure.text : null };
  }, [wait, busy, failure, respond]);
}

/** Whether the Run this session names waits on the person now: its request is the first thing in its detail. */
export function useAgentRunNeedsYou(sessionId: string): boolean {
  const found = useAgentRunOfSession(sessionId);
  return !!found && agentRunNeedsYou(found.resource.value);
}

/**
 * What the Run needs from the person, first in the drawer detail: its pending
 * approvals and the command it was refused. Nothing when it has neither.
 */
export function AgentRunDetailHead({ sessionId }: { sessionId: string }) {
  const found = useAgentRunOfSession(sessionId);
  const resource = found?.resource ?? null;
  const interactions = found?.interactions ?? NO_INTERACTIONS;
  // Read here, not in the approvals: a Run that waits with no request loaded yet has nothing to draw.
  const refresh = useWaitingInteractions(resource, interactions);
  if (!found || !resource) return null;
  const run = resource.value;
  const pending = pendingAsks(run, interactions);
  const denial = agentRunPermissionDenial(run, found.events, found.interactions);
  if (pending.length === 0 && !denial) return null;
  return (
    <div data-testid="agent-run-detail-head" className="agent-run-detail-head">
      {pending.length > 0 && <Approvals resource={resource} pending={pending} refresh={refresh} />}
      {denial && (
        <div role="group" aria-label="Restricted" className="agent-run-ask">
          <div className="agent-run-ask__head">
            <span className="agent-run-ask__title">{denial.tool}</span>
            <span className="agent-run-ask__answer">Restricted</span>
          </div>
          <div className="agent-run-changes__note">{denial.reason}</div>
        </div>
      )}
    </div>
  );
}

/**
 * The detail's footer line for a Run: the tier it ran on first (the line
 * drops what does not fit from its end), then its runtime and model, its
 * speed and `counted` (the detail's own tokens and tool count), beside Stop
 * while it runs, and Open as chat. A Run this window has
 * not read yet shows `unread`, the line any subagent has.
 */
export function AgentRunDetailFoot({ sessionId, counted = NO_ITEMS, unread = NO_ITEMS }: {
  sessionId: string;
  counted?: ReadonlyArray<string | undefined>;
  unread?: ReadonlyArray<string | undefined>;
}) {
  const found = useAgentRunOfSession(sessionId);
  if (!found) return <DetailFooter items={unread} />;
  return <DetailFoot resource={found.resource} counted={counted} />;
}

function DetailFoot({ resource, counted }: { resource: LocatedAgentRun; counted: ReadonlyArray<string | undefined> }) {
  const run = resource.value;
  const { stop, stopping, error: stopError } = useStopRun(resource);
  const { open, opening, error: openError } = useOpenRunAsChat(resource);
  const error = stopError ?? openError;
  return (
    <DetailFooter
      testId="agent-run-detail-foot"
      lead={environmentLabel(run)}
      items={[runtimeProfileLabel(run), serviceTierLabel(run), ...counted]}
      action={(
        <>
          {!isAgentRunTerminal(run.status) && <Button size="sm" variant="ghost" busy={stopping} busyLabel="Stopping…" onClick={stop}>Stop</Button>}
          <Button size="sm" busy={opening} busyLabel="Opening…" onClick={open}>Open as chat</Button>
        </>
      )}
      alert={error && <div role="alert" className="agent-run-changes__note agent-run-changes__note--error agent-run-detail-alert">{error.headline}<ErrorDetails text={error.detail} /></div>}
    />
  );
}
