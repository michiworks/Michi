import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AgentRunStatus, AgentRunWaitingReason, isAgentRunTerminal } from 'michi-shared';
import type { AgentRunEventV1, AgentRunInteractionDtoV1, JsonValue } from 'michi-shared';
import { useOptionalAgentDomain } from '../../../state/agentDomain';
import { agentResourceKey } from '../../../state/agentIdentity';
import { useOptionalChatActions } from '../../../state/chatStore';
import { serverEntityId } from '../../../config/backendIdentity';
import { respondAgentRunInteraction } from '../../../services/api';
import {
  continueAgentRunAsBranch, createAgentRunActionOperationId, getAgentRunChanges, type AgentRunChanges,
} from '../../../services/api/agentRunActions';
import { Button } from '../../ui/controls';
import type { BannerPermission } from '../PermissionBanner';
import { AgentRunInteractionCard, requestWords } from './AgentRunInteractions';
import { agentRunIdentityOfSession, agentRunPermissionDenial, selectConversationAgentRuns } from './agentRunSubagent';
import { agentRunNeedsYou } from '../../../state/agentRunParents';
import { answerAgentRunPermission, requestSource, RUN_PERMISSION_OPTIONS } from './agentRunPermissionWaits';
import { environmentLabel, runIdentity, runtimeProfileLabel, serviceTierLabel, type LocatedAgentRun } from './agentRunSelectors';
import './agentRuns.css';

/**
 * What only an Agent Run has beside its subagent line: the approvals it waits
 * on (the pane's permission banner, as a native subagent's are, and its
 * Background work detail), and in that detail the worktree changes it made,
 * Stop while it runs, and Continue as branch once it ended.
 */

const NO_INTERACTIONS: readonly AgentRunInteractionDtoV1[] = [];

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
 * The Run's interactions, read again while it waits on the person and has
 * none pending here (the event feed names a request; its card needs the
 * interaction). Once per event the Run is at, so a failed read is retried
 * by the Run's next event, not in a loop.
 */
function useWaitingInteractions(resource: LocatedAgentRun | null, interactions: readonly AgentRunInteractionDtoV1[]) {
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

// ── Worktree changes, one copy per Run for every view of it ──

type ChangesEntry = { status: 'loading' } | { status: 'ready'; value: AgentRunChanges } | { status: 'error'; error: string };
const changes = new Map<string, ChangesEntry>();
const listeners = new Set<() => void>();
function setChanges(key: string, entry: ChangesEntry) { changes.set(key, entry); for (const listener of listeners) listener(); }
function subscribeChanges(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

function hasWorktreeChanges(resource: LocatedAgentRun): boolean {
  const run = resource.value;
  return run.status === AgentRunStatus.Completed && run.executionEnvironment.kind === 'git_worktree';
}

function useRunChanges(resource: LocatedAgentRun): ChangesEntry | undefined {
  const { backendConnectionId } = resource;
  const { id, workspaceId } = resource.value;
  const key = agentResourceKey({ backendConnectionId, id });
  const entry = useSyncExternalStore(subscribeChanges, () => changes.get(key));
  useEffect(() => {
    if (changes.has(key)) return;
    setChanges(key, { status: 'loading' });
    getAgentRunChanges({ backendConnectionId, id }, workspaceId).then(
      (value) => setChanges(key, { status: 'ready', value }),
      (error: unknown) => setChanges(key, { status: 'error', error: errorText(error) }),
    );
  }, [key, backendConnectionId, id, workspaceId]);
  return entry;
}

function lineCounts(value: AgentRunChanges): { added: number; removed: number } {
  return value.files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
}

function Counts({ value }: { value: AgentRunChanges }) {
  const { added, removed } = lineCounts(value);
  return (
    <span className="agent-run-changes__counts">
      <span className="agent-run-changes__add">+{added}</span> <span className="agent-run-changes__del">−{removed}</span>
    </span>
  );
}

/** The files it changed with their counts, and how they ended, or why they could not be read. */
function RunChanges({ resource }: { resource: LocatedAgentRun }) {
  const entry = useRunChanges(resource);
  if (entry?.status !== 'ready') {
    return entry?.status === 'error'
      ? <div role="alert" className="agent-run-changes__note agent-run-changes__note--error">Changes could not be read: {entry.error}</div>
      : null;
  }
  const value = entry.value;
  if (value.files.length === 0 && value.status === 'pending') return null;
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
        <span className="agent-run-changes__note">{fileWord} · <Counts value={value} /></span>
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

/** Its pending approvals, answered in place. */
function Approvals({ resource, interactions }: { resource: LocatedAgentRun; interactions: readonly AgentRunInteractionDtoV1[] }) {
  const refresh = useWaitingInteractions(resource, interactions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = interactions.filter((interaction) => interaction.status === 'pending' && interaction.kind === resource.value.waitingReason);
  if (pending.length === 0) return null;
  const respond = (interaction: AgentRunInteractionDtoV1, response: JsonValue) => {
    if (busy) return;
    setBusy(true); setError(null);
    const target = { identity: runIdentity(resource), workspaceId: resource.value.workspaceId, parentNodeId: resource.value.parentNodeId };
    respondAgentRunInteraction(target, interaction.id, { version: 1, response })
      .then(() => refresh())
      .catch((reason: unknown) => setError(`The answer could not be confirmed: ${errorText(reason)}`))
      .finally(() => setBusy(false));
  };
  return (
    <div className="agent-run-approvals">
      {pending.map((interaction) => <AgentRunInteractionCard key={interaction.id} interaction={interaction} busy={busy} onRespond={respond} />)}
      {error && <div role="alert" className="agent-run-changes__note agent-run-changes__note--error">{error}</div>}
    </div>
  );
}

/** A Run's request as the pane's permission banner shows one, and its answer. */
export interface AgentRunPermission {
  /** The interaction's id: a new request is a new banner. */
  key: string;
  permission: BannerPermission;
  respond: (optionId: string) => void;
  error: string | null;
}

/**
 * The oldest request one of this conversation's Runs waits on the person
 * for, where a native subagent's permission prompt shows: the pane's bottom
 * banner. A workflow's steps ask on their workflow's card.
 */
export function useAgentRunPermission(nodeId: string, backendConnectionId: string | undefined): AgentRunPermission | null {
  const domain = useOptionalAgentDomain();
  const runs = domain?.state.runs;
  const eventsByRun = domain?.state.eventsByRun;
  const interactionsByRun = domain?.state.interactionsByRun;
  const resource = useMemo(() => {
    if (!backendConnectionId) return null;
    return selectConversationAgentRuns(runs, eventsByRun, nodeId, backendConnectionId, interactionsByRun).find((entry) => entry.needsYou && !entry.workflowStep && entry.run.value.waitingReason === AgentRunWaitingReason.Permission)?.run ?? null;
  }, [runs, eventsByRun, nodeId, backendConnectionId, interactionsByRun]);
  const key = resource ? agentResourceKey(runIdentity(resource)) : null;
  const interactions = (key && domain?.state.interactionsByRun[key]) || NO_INTERACTIONS;
  const refresh = useWaitingInteractions(resource, interactions);
  const interaction = interactions.find((item) => item.status === 'pending' && item.kind === 'permission') ?? null;
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ id: string; text: string } | null>(null);
  const respond = useCallback((optionId: string) => {
    if (!resource || !interaction || busy) return;
    setBusy(interaction.id); setFailure(null);
    answerAgentRunPermission(resource, interaction.id, optionId)
      .then(() => refresh())
      .catch((reason: unknown) => setFailure({ id: interaction.id, text: `The answer could not be confirmed: ${errorText(reason)}` }))
      .finally(() => setBusy(null));
  }, [resource, interaction, busy, refresh]);
  return useMemo(() => {
    if (!interaction) return null;
    const { title, detail } = requestWords(interaction);
    const source = requestSource(interaction.request);
    const permission: BannerPermission = {
      title,
      ...(detail ? { detail } : {}),
      ...(source ? { source } : {}),
      options: RUN_PERMISSION_OPTIONS.map((option) => ({ ...option, disabled: busy === interaction.id })),
    };
    return { key: interaction.id, permission, respond, error: failure?.id === interaction.id ? failure.text : null };
  }, [interaction, busy, failure, respond]);
}

/** The runtime and model, the speed and where it works: the drawer detail's first line. */
export function AgentRunDetailHead({ sessionId }: { sessionId: string }) {
  const found = useAgentRunOfSession(sessionId);
  if (!found) return null;
  const run = found.resource.value;
  const tier = serviceTierLabel(run);
  const chips = [runtimeProfileLabel(run), tier, environmentLabel(run)].filter((chip): chip is string => !!chip);
  const denial = agentRunPermissionDenial(run, found.events, found.interactions);
  return (
    <div data-testid="agent-run-detail-head" className="agent-run-detail-head">
      <div className="agent-run-chips">{chips.map((chip) => <span key={chip} className="agent-run-chip">{chip}</span>)}</div>
      {agentRunNeedsYou(run) && <Approvals resource={found.resource} interactions={found.interactions} />}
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

/** Its changes file by file, then Stop while it runs or Continue as branch once it ended. */
export function AgentRunDetailFoot({ sessionId }: { sessionId: string }) {
  const found = useAgentRunOfSession(sessionId);
  if (!found) return null;
  return <DetailFoot resource={found.resource} />;
}

function DetailFoot({ resource }: { resource: LocatedAgentRun }) {
  const domain = useOptionalAgentDomain();
  const chat = useOptionalChatActions();
  const run = resource.value;
  const terminal = isAgentRunTerminal(run.status);
  const identity = runIdentity(resource);
  const stopping = !!domain?.state.optimisticCancel[agentResourceKey(identity)];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const operation = useRef(createAgentRunActionOperationId());
  const stop = () => {
    if (!domain || stopping) return;
    setError(null);
    domain.cancel({ identity, workspaceId: run.workspaceId, parentNodeId: run.parentNodeId }, { version: 1, expectedAttemptId: run.activeAttemptId, reason: null })
      .catch((reason: unknown) => setError(`Stop could not be confirmed: ${errorText(reason)}`));
  };
  const continueAsBranch = () => {
    if (busy) return;
    setBusy(true); setError(null);
    continueAgentRunAsBranch(identity, {
      version: 1, workspaceId: run.workspaceId, includeTask: true, includeResult: !!run.resultBundle, includeTranscript: false, fallback: 'new_thread',
    }, operation.current).then((result) => {
      operation.current = createAgentRunActionOperationId();
      chat?.revealNode(serverEntityId(result.nodeId, identity.backendConnectionId));
    }).catch((reason: unknown) => setError(errorText(reason))).finally(() => setBusy(false));
  };
  return (
    <div data-testid="agent-run-detail-foot" className="agent-run-detail-foot">
      {hasWorktreeChanges(resource) && <RunChanges resource={resource} />}
      <div className="agent-run-detail-foot__bar">
        {!terminal && <Button size="sm" busy={stopping} busyLabel="Stopping…" aria-disabled={stopping || undefined} onClick={stop}>Stop</Button>}
        {terminal && <Button variant="ghost" size="sm" busy={busy} busyLabel="Creating…" aria-disabled={busy || undefined} onClick={continueAsBranch}>Continue as branch</Button>}
      </div>
      {error && <div role="alert" className="agent-run-changes__note agent-run-changes__note--error">{error}</div>}
    </div>
  );
}
