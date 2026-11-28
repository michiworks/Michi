/**
 * Start one backend-requested turn of a multi-model run or a workflow say()
 * step and resolve its outcome: open the node's session, start the turn
 * under the restore lock, then read the outcome from the durable receipt
 * once it is done. A busy node is waited for as the wake dispatcher does
 * (services/wakes/wakeDispatcher.ts): ParentSessionBusyError waits on
 * ChatHub.whenFree and SessionChangedError opens again at once; neither is
 * a failure. startRequestedSelfTurn itself queues behind the chat's turns.
 *
 * Callers await `began` only where they must serialize (a new child in the
 * open queue) and settle the step from `outcome`; nothing awaits `outcome`
 * inline, so a child waiting on an approval never holds anyone else up.
 */
import type { RuntimeErrorCategory } from 'michi-runtime';
import { BACKEND_RESTARTED_ERROR, MULTI_MODEL_LIMITS, type DurableMessageMetadata } from 'michi-shared';
import type { StartedRequestedSelfTurn, StartRequestedSelfTurnArgs } from '../../agents/chatHub';
import { ParentSessionBusyError, SessionChangedError, startUnderRestoreLock } from '../../agents/requestedTurnStart';
import type { AgentSession } from '../../agents/types';

export interface PlanTurnDeps {
  /** chatHub.startRequestedSelfTurn. */
  startTurn(args: StartRequestedSelfTurnArgs): Promise<StartedRequestedSelfTurn>;
  /** chatManager.ensureParentSession. */
  ensureSession(input: { ownerUserId: string; workspaceId: string; nodeId: string }): Promise<AgentSession | null>;
  /** The orchestrator's open queue. ensureSession runs inside it when the node has no live session. */
  serialOpen<T>(fn: () => Promise<T>): Promise<T>;
  /** sessionRegistry lookup. */
  hasLiveSession(nodeId: string): boolean;
  acquireRestoreLock(nodeId: string): Promise<() => void>;
  /** ThreadMessagingDeps.isLiveSession. */
  isLiveSession?(session: AgentSession): boolean;
  requestedTurnStatus(turnId: string): 'active' | 'completed' | 'cancelled' | 'error' | null;
  /** threadTurnReceipt(turnId)?.error. */
  turnError(turnId: string): string | null;
  /** chatHub.turnErrorCategory: the runtime's category of the failure the turn ended with, while the hub holds the turn. */
  turnErrorCategory?(turnId: string): RuntimeErrorCategory | null;
  /** chatHub.whenFree: what the open waits on when the node's chat is not free (ParentSessionBusyError). */
  whenFree(nodeId: string, signal?: AbortSignal): Promise<'free' | 'shutdown' | 'aborted'>;
}

export type PlanTurnOutcome =
  | { kind: 'completed' }
  /** `category`: the runtime_error's, when the runtime gave one. */
  | { kind: 'failed'; error: string; category?: RuntimeErrorCategory }
  /** A stop this plan did not request: a runtime or user cancel. */
  | { kind: 'cancelled' }
  /** shouldStart said no, or the request's signal ended the wait for a busy node (the caller maps it to interrupted while shutting down). */
  | { kind: 'withdrawn' }
  /** backend_restarted, or Michi began shutting down while the turn waited for its busy node. */
  | { kind: 'interrupted' };

export interface PlanTurnRequest {
  ownerUserId: string;
  workspaceId: string;
  nodeId: string;
  turnId: string;
  text: string;
  userMetadata: DurableMessageMetadata;
  /** Already-open session (first child turn, lock held by the caller); else ensureSession is used. */
  opened?: { session: AgentSession; release(): void };
  shouldStart: () => boolean;
  /** Called holding the restore lock, right before the turn is started (trust carried onto it). */
  beforeStart?: (session: AgentSession) => void;
  /** Called synchronously right after the turn began (startRequestedSelfTurn resolved). */
  onBegan?: (assistantId: string) => void;
  /** Ends the wait for a busy node: the turn is then withdrawn (a workflow step's stop or deadline). */
  signal?: AbortSignal;
}

export interface PlanTurnHandle {
  /**
   * Resolves once the turn began, or once it can no longer begin (withdrawn, failed open/start), or before an
   * `opened` start opens the session again, since that open may queue behind the caller's own serialOpen job.
   * Never rejects.
   */
  began: Promise<void>;
  /** Resolves with the final outcome in every case, including a withdrawn or failed begin. Never rejects. */
  outcome: Promise<PlanTurnOutcome>;
}

/** Re-opens in a row after the session changed under a start (as WAKE_SESSION_CHANGED_LIMIT). */
const SESSION_CHANGED_LIMIT = 5;
const WITHDRAWN = 'was withdrawn before it started';

interface OpenedSession {
  session: AgentSession;
  release(): void;
  /** The open waited for the node's chat to free (whenFree answered 'free'). */
  waited?: boolean;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clampError(text: string): string {
  return text.length > MULTI_MODEL_LIMITS.error ? `${text.slice(0, MULTI_MODEL_LIMITS.error - 1)}…` : text;
}

function openFailed(error: unknown): PlanTurnOutcome {
  return { kind: 'failed', error: clampError(`Could not open the thread's session: ${errorText(error)}`) };
}

/**
 * The node's session with its restore lock held, or the outcome of a turn
 * that cannot start. A chat that is not free (ParentSessionBusyError) is
 * waited for outside the open queue with whenFree, however long that takes,
 * then opened again; the wait is not a failure. Shutdown ends the wait as
 * interrupted, the request's signal as withdrawn.
 */
async function openSession(deps: PlanTurnDeps, request: PlanTurnRequest): Promise<OpenedSession | PlanTurnOutcome> {
  const input = { ownerUserId: request.ownerUserId, workspaceId: request.workspaceId, nodeId: request.nodeId };
  // ensureParentSession takes the restore lock itself, which is not re-entrant.
  const open = () => deps.hasLiveSession(request.nodeId) ? deps.ensureSession(input) : deps.serialOpen(() => deps.ensureSession(input));
  let waited = false;
  for (;;) {
    // No session is opened for a turn that may no longer start (a Stop, or shutdown).
    if (!request.shouldStart()) return { kind: 'withdrawn' };
    let session: AgentSession | null;
    try {
      session = await open();
    } catch (error) {
      if (!(error instanceof ParentSessionBusyError)) return openFailed(error);
      const freed = await deps.whenFree(request.nodeId, request.signal);
      if (freed === 'shutdown') return { kind: 'interrupted' };
      if (freed === 'aborted') return { kind: 'withdrawn' };
      waited = true;
      continue;
    }
    if (!session) return { kind: 'failed', error: "Could not open the thread's session: it is no longer available" };
    try {
      return { session, release: await deps.acquireRestoreLock(request.nodeId), ...(waited ? { waited } : {}) };
    } catch (error) {
      return openFailed(error);
    }
  }
}

function outcomeOf(deps: PlanTurnDeps, turnId: string): PlanTurnOutcome {
  const status = deps.requestedTurnStatus(turnId);
  if (status === 'completed') return { kind: 'completed' };
  if (status === 'cancelled') return { kind: 'cancelled' };
  if (status === 'error') {
    const error = deps.turnError(turnId);
    if (error === BACKEND_RESTARTED_ERROR) return { kind: 'interrupted' };
    const category = deps.turnErrorCategory?.(turnId);
    return { kind: 'failed', error: clampError(error || 'The turn failed'), ...(category ? { category } : {}) };
  }
  return { kind: 'failed', error: 'The answer could not be saved' };
}

export function startPlanTurn(deps: PlanTurnDeps, request: PlanTurnRequest): PlanTurnHandle {
  let resolveBegan!: () => void;
  const began = new Promise<void>((resolve) => { resolveBegan = resolve; });
  const outcome = (async (): Promise<PlanTurnOutcome> => {
    let opened: OpenedSession | null = request.opened ?? null;
    let sessionChanges = 0;
    for (;;) {
      if (!opened) {
        const next = await openSession(deps, request);
        if ('kind' in next) return next;
        // A wait for the chat to free ends a run of session changes, as the wake dispatcher's 'again' does.
        if (next.waited) sessionChanges = 0;
        opened = next;
      }
      const current = opened;
      const { session } = current;
      opened = null;
      let started: StartedRequestedSelfTurn;
      try {
        started = await startUnderRestoreLock(() => current.release(), session, deps.isLiveSession, () => {
          request.beforeStart?.(session);
          return deps.startTurn({
            chatId: session.id,
            nodeId: request.nodeId,
            ownerUserId: request.ownerUserId,
            turnId: request.turnId,
            text: request.text,
            displayText: request.text,
            userMetadata: request.userMetadata,
            session,
            shouldStart: request.shouldStart,
          });
        });
      } catch (error) {
        // The session was released or replaced before the start: open it again at once, never reusing the captured one.
        if (error instanceof SessionChangedError && ++sessionChanges <= SESSION_CHANGED_LIMIT) {
          // An `opened` start's caller may hold the open queue until `began`; the re-open may need that queue.
          if (request.opened) resolveBegan();
          continue;
        }
        const message = errorText(error);
        return message.includes(WITHDRAWN) ? { kind: 'withdrawn' } : { kind: 'failed', error: clampError(message) };
      }
      request.onBegan?.(started.assistantId);
      resolveBegan();
      await started.done.catch(() => {});
      return outcomeOf(deps, request.turnId);
    }
  })().catch((error): PlanTurnOutcome => ({ kind: 'failed', error: clampError(errorText(error)) }))
    .finally(() => resolveBegan());
  return { began, outcome };
}
