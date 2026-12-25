import { AgentRunChatSession } from './runs/agentRunChatSession';
import { clearSessionHandoffReceipt, sessionHandoffReceipt } from '../services/handoffReceipt';
import { canStartTurn, canSteerTurn, compactionAdmission, type TurnActivity } from 'michi-runtime/internal/core/turnAdmission';
import { randomUUID } from "node:crypto";
import {
  applyTurnEvent,
  CHAT_STREAM_EVENTS,
  normalizeUserInputAnswers,
  isCheckinNodeId,
  providerTurnErrorCode,
  TURN_ERROR_CODES,
  userTurnAssistantId,
  type UserInputAnswer,
  type ChatStreamEvent,
  type SteerMessageOptions,
} from "michi-shared";
import type { AgentSession, CompactResult, SteerResult } from "./types";
import { chatStreamErrorCode, chatStreamErrorResetsAt } from "../routes/chatStreamEvents";
import { getNode } from "../services/dbRepository";
import { BACKEND_RESTARTED_ERROR, BACKEND_RESTARTED_MESSAGE } from "../services/turnPersistence.recipes";
import { getDb } from "../services/db";
import { log as appLog } from "../services/logger";
import { ACPError } from "michi-runtime/internal/adapters/kiro/acpClient";
import { CANCEL_TIMEOUT_MS } from "../config/constants";
import { buildPageManifest } from '../services/pages/pageManifest';
import { assistantPurposeOf, isAssistantNode } from '../assistant/identity';
import { ReportedRuntimeError } from 'michi-runtime/internal/contract/errors';
import type { RuntimeErrorCategory } from 'michi-runtime';
import { recordUntrustedSource, type RecordSourceOptions, type TrustSource, type TurnRef } from '../services/turnTrust';
import { recordTypedText } from '../services/memory/typedText';
import { memoryInjector as defaultMemoryInjector, type MemoryInjector } from './memoryInjection';
import { instructionsInjector as defaultInstructionsInjector, type InstructionsInjector } from './instructionsInjection';
import { delegationInjector as defaultDelegationInjector, type DelegationInjector } from './delegationInjection';
import type {
  BackgroundSubscribeOptions,
  BackgroundSubscriber,
  CancelRequest,
  ChatObservationSnapshot,
  DurableTurnIdentity,
  HubSubscriber,
  PostSelfMessageArgs,
  PostSelfMessageResult,
  PrepareModelTurn,
  SettledTurnStatus,
  SidecarTitleGenerator,
  StartRequestedSelfTurnArgs,
  StartSelfTurnArgs,
  StartTurnArgs,
  StartedRequestedSelfTurn,
  StartedTurn,
  TurnFinalizedEvent,
  TurnPersistence,
} from './chatHubTypes';
import type { ChatHubCore } from './chatHubCore';
import {
  dropPersonWaiting, dropQueuedPlaces, MAX_QUEUED_PLACES, nextReleaseSignal, oneShotEnder, personWaitingUntil, PERSON_WAIT_TTL_MS,
  QUEUED_PLACE_KEY, QUEUED_PLACE_PREFIX,
} from './chatHubAdmission';
import {
  append, broadcast, createTurnLog, findLogByNodeId, findLogByTurnId, logInfo, markSettled, replayableLogs, stamp,
  toObservationSnapshot, trackPendingInteraction, type TurnLog,
} from './chatTurnLog';
import { persistenceSnapshot, repositoryTurnPersistence } from './chatTurnPersistence';
import { emitCancelSettled, finishWithPersistenceError, notifyTurnFinalized } from './chatTurnFinish';
import { cancelTurn } from './chatTurnCancel';
import { maybeGenerateTitle, runtimeSidecarTitleGenerator, titleSourceOf } from './chatTurnContext';
import { assertTurnCanStart, hasReservedTurnPrefix, TurnGuardError } from './chatTurnGuards';
import { runTurn } from './chatTurnRun';
import { subscribeBackgroundFeed, subscribeChat, subscribeForegroundTurn } from './chatTurnReplay';
import { postSelfMessage, startRequestedSelfTurn, startSelfTurn } from './chatSelfTurns';

export type {
  BackgroundCursor,
  BackgroundSubscribeOptions,
  BackgroundSubscriber,
  CancelRequest,
  ChatObservationSnapshot,
  FinalizedTurnSteer,
  HubSubscriber,
  NodeCompletionFacts,
  PostSelfMessageArgs,
  PostSelfMessageResult,
  SettledTurnStatus,
  SidecarTitleGenerator,
  SidecarTitleRequest,
  StartRequestedSelfTurnArgs,
  StartSelfTurnArgs,
  StartTurnArgs,
  StartedRequestedSelfTurn,
  StartedTurn,
  TurnFinalizedEvent,
  TurnPersistence,
} from './chatHubTypes';
export { TurnGuardError, type TurnGuardCode } from './chatTurnGuards';

export const ENDED_LOG_RETENTION_MS = 60_000;

/**
 * The wire error codes a runtime_error code may set: the error kinds Michi's
 * UI shows a banner for. Other wire codes (turn_active, turn_persistence_failed
 * and the like) change what the client does, so a runtime's own code never
 * reaches them.
 */
const RUNTIME_ERROR_KINDS: ReadonlySet<string> = new Set(["connection", "auth", "generic"]);

/**
 * The hub's current turn per chat. Every start puts its log here before its
 * turn_start frame (startTurn, the self-turn paths), so a write here is when
 * a turn may have started; its end is notifyTurnFinalized (onTurnFinalized).
 */
class TurnLogMap extends Map<string, TurnLog> {
  constructor(private readonly changed: () => void) { super(); }

  override set(chatId: string, log: TurnLog): this {
    super.set(chatId, log);
    this.changed();
    return this;
  }

  override delete(chatId: string): boolean {
    const deleted = super.delete(chatId);
    if (deleted) this.changed();
    return deleted;
  }
}

export class ChatHub {
  private readonly turnActivityListeners = new Set<() => void>();
  private readonly turns: Map<string, TurnLog> = new TurnLogMap(() => this.noteTurnActivity());
  /** Recently completed logs kept in order so reconnect can cross turn ids. */
  private readonly retainedTurns = new Map<string, TurnLog[]>();
  private readonly subscribers = new Map<string, Set<HubSubscriber>>();
  private readonly backgroundSubscribers = new Set<BackgroundSubscriber>();
  private readonly activeSessions = new Map<string, AgentSession>();
  /**
   * Chats whose session runs an idle compaction, each with a promise that
   * resolves when it ends: the runtime holds its turn lock, so no turn may
   * begin on it, and a queued requested turn waits for it (startRequestedSelfTurn).
   */
  private readonly idleCompactions = new Map<string, Promise<void>>();
  private readonly activeTurnCompletions = new Map<string, Promise<void>>();
  private readonly selfTurnQueues = new Map<string, Promise<void>>();
  private readonly pendingSelfTurns = new Set<string>();
  private readonly requestedSelfTurnCompletions = new Map<string, Promise<void>>();
  /**
   * People first (notePersonWaiting): per chat, the person's sends refused as
   * busy that are still being retried, by client turn id, with the time their
   * place lapses.
   */
  private readonly waitingPeople = new Map<string, Map<string, number>>();
  /** The queued agent turn holding its chat's queue for a person's send (yieldToPeople): wakes it to look again. */
  private readonly personGates = new Map<string, () => void>();
  /**
   * whenFree's one-shot release signals, per chat: noteMaybeFree calls each on
   * the next macrotask, and each waiter removes its own entry (resolved or not).
   */
  private readonly freeWaiters = new Map<string, Set<() => void>>();
  /** whenFree's shutdown reactions: prepareForShutdown calls each; each removes itself when its call returns. */
  private readonly shutdownWaiters = new Set<() => void>();
  /**
   * Per chat, the queued turns awaiting a person's turn (awaitForeground): the
   * cancel timeout's force-finish wakes them, since the stuck turn's promise may never settle.
   */
  private readonly forceReleaseWaiters = new Map<string, Set<() => void>>();
  /** Runtime self-turns (startSelfTurn) queued on a chat and not yet settled: a person's send never passes them. */
  private readonly queuedRuntimeSelfTurns = new Map<string, number>();
  private readonly personWaitMs: number;
  /** Turn-scoped cancellation prevents a delayed Stop for turn A from
   * cancelling turn B on the same chat. Entries may also reserve a
   * client-minted turn id when cancel wins the race against POST /message. */
  private readonly cancelledTurnIds = new Set<string>();
  /** Parallel to cancelledTurnIds, recording when cancellation was requested
   * so a read-only observer can derive a "cancelling" activity state and
   * apply a cancel-timeout rule without a dedicated ChatHub state machine.
   * Written/cleared at every site that adds/removes from cancelledTurnIds —
   * never read by cancel()/finish*() themselves, so it cannot perturb the
   * existing cancellation behaviour. */
  private readonly cancelRequestedAt = new Map<string, number>();
  /** Force-finish timers keyed by chatId. Cleared when the turn ends naturally. */
  private readonly cancelTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly cancelListeners = new Set<(request: CancelRequest) => void>();
  private shuttingDown = false;
  private readonly retentionMs: number;
  private readonly persistence: TurnPersistence;
  private readonly workspaceIdForNode: (nodeId: string) => string | null;
  private readonly lookupDurableTurn: (turnId: string) => DurableTurnIdentity | null;
  private readonly titleGenerator: SidecarTitleGenerator | null;
  private readonly nodeTitle: (nodeId: string) => string | null;
  private readonly pageManifestBuilder: typeof buildPageManifest;
  private readonly memoryInjector: Pick<MemoryInjector, 'prepare' | 'forget'> | null;
  private readonly instructionsInjector: Pick<InstructionsInjector, 'prepare' | 'forget'> | null;
  private readonly delegationInjector: Pick<DelegationInjector, 'prepare' | 'forget'> | null;
  private readonly turnFinalizedListeners = new Set<(turn: TurnFinalizedEvent) => void>();
  private readonly isAssistantNode: (nodeId: string) => boolean;
  private readonly assistantPurposeOf: (nodeId: string) => string;
  private readonly recordUntrusted: (ref: TurnRef, source: TrustSource, options?: RecordSourceOptions) => void;
  /** This hub's state and callbacks as its modules take them (chatHubCore.ts). */
  private readonly core: ChatHubCore;

  configureModelTurn(prepare: PrepareModelTurn): void {
    this.core.prepareModelTurn = prepare;
  }

  constructor(opts: {
    retentionMs?: number;
    persistence?: TurnPersistence;
    workspaceIdForNode?: (nodeId: string) => string | null;
    lookupDurableTurn?: (turnId: string) => DurableTurnIdentity | null;
    /** `null` disables sidecar title generation (tests, agent-run-only hubs). */
    titleGenerator?: SidecarTitleGenerator | null;
    nodeTitle?: (nodeId: string) => string | null;
    /** Injectable so focused turn tests can verify model-only context wiring. */
    pageManifestBuilder?: typeof buildPageManifest;
    /**
     * Michi Memory for the turns this hub sends (agents/memoryInjection).
     * `null` sends none; a hub built with injected persistence (a test
     * harness) sends none unless the test passes one.
     */
    memoryInjector?: Pick<MemoryInjector, 'prepare' | 'forget'> | null;
    /** Workspace instructions after a session's first turn (agents/instructionsInjection); defaults as memoryInjector does. */
    instructionsInjector?: Pick<InstructionsInjector, 'prepare' | 'forget'> | null;
    /** The chat's delegation policy (agents/delegationInjection); defaults as memoryInjector does. */
    delegationInjector?: Pick<DelegationInjector, 'prepare' | 'forget'> | null;
    /** Whether a node is an assistant conversation (assistant/identity); injectable for harness tests. */
    isAssistantNode?: (nodeId: string) => boolean;
    /** An assistant conversation's recorded purpose (assistant/identity); injectable for harness tests. */
    assistantPurposeOf?: (nodeId: string) => string;
    /** turnTrust.recordUntrustedSource; injectable for harness tests. */
    recordUntrustedSource?: (ref: TurnRef, source: TrustSource, options?: RecordSourceOptions) => void;
    /** PERSON_WAIT_TTL_MS; shorter in tests. */
    personWaitMs?: number;
  } = {}) {
    this.personWaitMs = opts.personWaitMs ?? PERSON_WAIT_TTL_MS;
    this.isAssistantNode = opts.isAssistantNode ?? isAssistantNode;
    this.assistantPurposeOf = opts.assistantPurposeOf ?? assistantPurposeOf;
    this.recordUntrusted = opts.recordUntrustedSource ?? recordUntrustedSource;
    this.retentionMs = opts.retentionMs ?? ENDED_LOG_RETENTION_MS;
    this.persistence = opts.persistence ?? repositoryTurnPersistence;
    this.workspaceIdForNode = opts.workspaceIdForNode
      ?? ((nodeId) => getNode(nodeId)?.workspace_id ?? null);
    this.pageManifestBuilder = opts.pageManifestBuilder ?? buildPageManifest;
    this.memoryInjector = opts.memoryInjector === undefined
      ? (opts.persistence ? null : defaultMemoryInjector)
      : opts.memoryInjector;
    this.instructionsInjector = opts.instructionsInjector === undefined
      ? (opts.persistence ? null : defaultInstructionsInjector)
      : opts.instructionsInjector;
    this.delegationInjector = opts.delegationInjector === undefined
      ? (opts.persistence ? null : defaultDelegationInjector)
      : opts.delegationInjector;
    // A hub built with injected persistence is a test harness; it must not
    // reach into the runtime registry unless the test asks for it.
    this.titleGenerator = opts.titleGenerator === undefined
      ? (opts.persistence ? null : runtimeSidecarTitleGenerator)
      : opts.titleGenerator;
    this.nodeTitle = opts.nodeTitle ?? ((nodeId) => getNode(nodeId)?.title ?? null);
    this.lookupDurableTurn = opts.lookupDurableTurn ?? ((turnId) => {
      const row = getDb().prepare(`SELECT turn_id, node_id, assistant_message_id, status
        FROM turns WHERE turn_id = ?`).get(turnId) as {
          turn_id: string;
          node_id: string;
          assistant_message_id: string;
          status: DurableTurnIdentity['status'];
        } | undefined;
      return row ? {
        turnId: row.turn_id,
        nodeId: row.node_id,
        assistantId: row.assistant_message_id,
        status: row.status,
      } : null;
    });
    const hub = this;
    this.core = {
      turns: this.turns,
      retainedTurns: this.retainedTurns,
      subscribers: this.subscribers,
      backgroundSubscribers: this.backgroundSubscribers,
      activeSessions: this.activeSessions,
      idleCompactions: this.idleCompactions,
      activeTurnCompletions: this.activeTurnCompletions,
      selfTurnQueues: this.selfTurnQueues,
      pendingSelfTurns: this.pendingSelfTurns,
      requestedSelfTurnCompletions: this.requestedSelfTurnCompletions,
      waitingPeople: this.waitingPeople,
      personGates: this.personGates,
      freeWaiters: this.freeWaiters,
      shutdownWaiters: this.shutdownWaiters,
      forceReleaseWaiters: this.forceReleaseWaiters,
      queuedRuntimeSelfTurns: this.queuedRuntimeSelfTurns,
      cancelledTurnIds: this.cancelledTurnIds,
      cancelRequestedAt: this.cancelRequestedAt,
      cancelTimers: this.cancelTimers,
      cancelListeners: this.cancelListeners,
      turnFinalizedListeners: this.turnFinalizedListeners,
      get shuttingDown() { return hub.shuttingDown; },
      personWaitMs: this.personWaitMs,
      retentionMs: this.retentionMs,
      persistence: this.persistence,
      workspaceIdForNode: this.workspaceIdForNode,
      lookupDurableTurn: this.lookupDurableTurn,
      titleGenerator: this.titleGenerator,
      nodeTitle: this.nodeTitle,
      pageManifestBuilder: this.pageManifestBuilder,
      memoryInjector: this.memoryInjector,
      instructionsInjector: this.instructionsInjector,
      delegationInjector: this.delegationInjector,
      isAssistantNode: this.isAssistantNode,
      assistantPurposeOf: this.assistantPurposeOf,
      recordUntrusted: this.recordUntrusted,
      noteMaybeFree: (chatId) => this.noteMaybeFree(chatId),
      forgetInjectedMemory: (session) => this.forgetInjectedMemory(session),
      persistError: (chatId, log, err) => this.persistError(chatId, log, err),
    };
  }

  /** Mark intentional teardown before disposing runtime sessions. Their exit
   * errors must retain the restart reason in the durable receipt. */
  prepareForShutdown(): void {
    this.shuttingDown = true;
    for (const session of this.activeSessions.values()) if (session instanceof AgentRunChatSession) session.detach();
    // A queue held for a person's send goes on as it would without one.
    for (const wake of [...this.personGates.values()]) wake();
    // whenFree answers 'shutdown', and every waiter looks again.
    for (const stop of [...this.shutdownWaiters]) stop();
    for (const waiters of [...this.freeWaiters.values()]) for (const wake of [...waiters]) wake();
  }

  /** prepareForShutdown has run: this process is going away. */
  isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  /**
   * Called for every Stop cancel() takes, with the turn it names: running,
   * or not yet started (a reserved cancellation). Explicit cancellation
   * only: a renderer disconnecting calls nothing. Listeners run
   * synchronously; one that throws is logged and skipped.
   */
  onCancel(listener: (request: CancelRequest) => void): () => void {
    this.cancelListeners.add(listener);
    return () => { this.cancelListeners.delete(listener); };
  }

  /**
   * Called once for every turn that reaches a terminal state: done
   * (completed or cancelled, including the cancel timeout's force-finish),
   * error, or a failed terminal commit (persisted false). Listeners run
   * synchronously after the terminal frame is broadcast; one that throws is
   * logged and skipped, never the turn's failure. A post (postSelfMessage)
   * ran nothing and is not reported.
   */
  onTurnFinalized(listener: (turn: TurnFinalizedEvent) => void): () => void {
    this.turnFinalizedListeners.add(listener);
    return () => { this.turnFinalizedListeners.delete(listener); };
  }

  /**
   * Called when a turn may have started or ended here, for hasActiveTurn: a
   * turn's log arrives (a start; a post arrives already ended) or leaves, or
   * a turn is finalized. Listeners run synchronously; one that throws is
   * logged and skipped.
   */
  onTurnActivity(listener: () => void): () => void {
    this.turnActivityListeners.add(listener);
    const stopFinalized = this.onTurnFinalized(() => listener());
    return () => {
      this.turnActivityListeners.delete(listener);
      stopFinalized();
    };
  }

  /** Any chat's turn runs now (status active), a private one (a check-in) included. */
  hasActiveTurn(): boolean {
    for (const log of this.turns.values()) if (log.status === "active") return true;
    return false;
  }

  private noteTurnActivity(): void {
    for (const listener of [...this.turnActivityListeners]) {
      try {
        listener();
      } catch (err) {
        appLog.warn('chat', 'turn activity listener failed', { error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  isActive(chatId: string): boolean {
    return this.turns.get(chatId)?.status === "active";
  }

  /** The node's active turn, including a chat keyed by runtime session id. */
  activeTurnIdForNode(nodeId: string, turnId?: string): string | null {
    for (const log of this.turns.values()) {
      if (log.nodeId === nodeId && log.status === 'active' && (turnId === undefined || log.turnId === turnId)) return log.turnId;
    }
    return null;
  }

  isOwnerTurnActive(chatId: string): boolean {
    return this.activeSessions.has(chatId);
  }

  /** A backend-requested or runtime self-turn is queued or running for this
   * chat. startTurn rejects while this holds (unless admitsPersonTurn), so
   * callers can report a busy chat as `turn_active` instead of a begin failure. */
  hasPendingSelfTurn(chatId: string): boolean {
    return this.pendingSelfTurns.has(chatId);
  }

  /** A turn still holds this chat's session: it runs, or its runtime cleanup
   * has not ended, or an idle compaction runs on it, or the queued turn that
   * will prompt it holds the queue for a person's send (admitsPersonTurn).
   * Releasing, reloading or replacing the session waits. */
  holdsSession(chatId: string): boolean {
    return !canStartTurn(this.turnActivity(chatId)) || this.personGates.has(chatId);
  }

  private turnActivity(chatId: string): TurnActivity {
    return {
      active: this.isActive(chatId), owned: this.isOwnerTurnActive(chatId),
      compacting: this.idleCompactions.has(chatId),
      stopping: this.isActive(chatId) && !!this.turns.get(chatId)?.finalization,
    };
  }

  /** holdsSession, or a self-turn is queued or running: startTurn rejects, but see admitsPersonTurn. */
  isBusy(chatId: string): boolean {
    return this.holdsSession(chatId) || this.hasPendingSelfTurn(chatId);
  }

  /**
   * Nothing holds or is queued on this chat: not isBusy, no turn claims it
   * (activeTurnCompletions, set by startTurn before persistence.begin while
   * isBusy is still false) and no self-turn queue.
   */
  isFree(chatId: string): boolean {
    return !this.isBusy(chatId) && !this.activeTurnCompletions.has(chatId) && !this.selfTurnQueues.has(chatId);
  }

  /**
   * Resolves once isFree(chatId) holds across a macrotask. A hint, not a
   * claim: a person's send can take the chat right after, so callers re-check
   * by trying. 'shutdown' once prepareForShutdown ran, 'aborted' when `signal`
   * aborts. Never rejects. It never polls: it wakes on the chat's release
   * signals (noteMaybeFree) and on the promises that hold it, and leaves no
   * listener behind on `signal` or in freeWaiters once it returns.
   */
  async whenFree(chatId: string, signal?: AbortSignal): Promise<'free' | 'shutdown' | 'aborted'> {
    if (this.shuttingDown) return 'shutdown';
    if (signal?.aborted) return 'aborted';
    const ender = oneShotEnder(this.core, signal);
    try {
      for (;;) {
        if (this.shuttingDown) return 'shutdown';
        if (signal?.aborted) return 'aborted';
        if (this.isFree(chatId)) {
          // A state that holds only between microtasks (a queue about to take its next turn) is not free.
          await new Promise<void>((resolve) => setImmediate(resolve));
          if (this.shuttingDown) return 'shutdown';
          if (signal?.aborted) return 'aborted';
          if (this.isFree(chatId)) return 'free';
          continue;
        }
        const wake = nextReleaseSignal(this.core, chatId);
        try {
          const holders = [
            this.activeTurnCompletions.get(chatId),
            this.selfTurnQueues.get(chatId),
            this.idleCompactions.get(chatId),
          ].filter((held): held is Promise<void> => held !== undefined).map((held) => held.catch(() => {}));
          const outcome = await Promise.race([...holders, wake.promise, ender.promise]);
          if (outcome === 'shutdown' || outcome === 'aborted') return outcome;
        } finally {
          wake.dispose();
        }
      }
    } finally {
      ender.dispose();
    }
  }

  /**
   * Something that held this chat let go: wake its whenFree waiters on the
   * next macrotask to look again. It never checks the chat's state itself.
   * Never called from notifyTurnFinalized, which runs before the session,
   * the queue and the claim are released.
   */
  private noteMaybeFree(chatId: string): void {
    if (!this.freeWaiters.get(chatId)?.size) return;
    setImmediate(() => {
      for (const wake of [...this.freeWaiters.get(chatId) ?? []]) wake();
    });
  }

  /**
   * People first. A person's send to this chat was refused as busy (POST
   * /message answered 409 turn_active, so it never began) and the client
   * retries the same request and turn id. Until this.personWaitMs after its
   * last refusal, or until it begins or is stopped (cancel), it goes ahead of
   * the backend-requested turns queued here that have not begun
   * (yieldToPeople): the turn running now is never interrupted, and the
   * queued turns keep their order among themselves. A send already stopped
   * keeps no place.
   */
  notePersonWaiting(chatId: string, turnId: string): void {
    if (this.cancelledTurnIds.has(turnId)) return;
    const waiting = this.waitingPeople.get(chatId) ?? new Map<string, number>();
    waiting.set(turnId, Date.now() + this.personWaitMs);
    this.waitingPeople.set(chatId, waiting);
    personWaitingUntil(this.core, chatId);
  }

  /**
   * People first, before the send: a person queued messages in a window's
   * composer while a turn runs here, and the window sends them when it ends.
   * The window renews this place while they wait (every PERSON_WAIT_TTL_MS
   * at most); it lapses like a refused send's, and it is dropped when a
   * person's turn begins on this chat (that window's send, or another's) or
   * when the window takes it back (releasePersonQueued). Returns false for a
   * key no window mints, or when the chat holds MAX_QUEUED_PLACES already.
   */
  notePersonQueued(chatId: string, windowKey: string): boolean {
    if (!QUEUED_PLACE_KEY.test(windowKey)) return false;
    const id = QUEUED_PLACE_PREFIX + windowKey;
    const waiting = this.waitingPeople.get(chatId);
    const places = waiting ? [...waiting.keys()].filter((key) => key.startsWith(QUEUED_PLACE_PREFIX)) : [];
    if (!places.includes(id) && places.length >= MAX_QUEUED_PLACES) return false;
    this.notePersonWaiting(chatId, id);
    return true;
  }

  /** The window's queued messages left its queue unsent (removed, or paused after an error or a Stop). */
  releasePersonQueued(chatId: string, windowKey: string): void {
    if (QUEUED_PLACE_KEY.test(windowKey)) dropPersonWaiting(this.core, chatId, QUEUED_PLACE_PREFIX + windowKey);
  }

  /**
   * The chat's next queued turn holds the queue, and with it the session
   * (holdsSession), for a person's send (yieldToPeople), and no turn runs,
   * cleans up or compacts there: a person's turn may start although
   * self-turns are queued (isBusy). One gets in: its start claims the chat
   * (activeTurnCompletions) before its first await.
   */
  admitsPersonTurn(chatId: string): boolean {
    return this.personGates.has(chatId) && !this.activeTurnCompletions.has(chatId)
      && canStartTurn(this.turnActivity(chatId));
  }

  /** isBusy, unless a person's turn may go first (admitsPersonTurn): POST /message answers 409 turn_active. */
  refusesPersonTurn(chatId: string): boolean {
    return this.isBusy(chatId) && !this.admitsPersonTurn(chatId);
  }

  activeOwnerTurnId(chatId: string): string | undefined {
    return this.activeSessions.has(chatId) ? this.turns.get(chatId)?.turnId : undefined;
  }

  requestedTurnStatus(turnId: string): DurableTurnIdentity['status'] | null {
    return this.lookupDurableTurn(turnId)?.status ?? null;
  }

  /**
   * The runtime's category of the failure a turn ended with (its
   * runtime_error event's), while this process holds the turn's log; the
   * wire error code is another vocabulary. Null when it gave none.
   */
  turnErrorCategory(turnId: string): RuntimeErrorCategory | null {
    return findLogByTurnId(this.core, turnId)?.errorCategory ?? null;
  }

  resolveActiveInvocationAnchor(input: {
    runtimeSessionId: string | null;
    nodeId: string;
    ownerUserId: string;
    runtimeToolCallId: string | null;
  }): { turnId: string; messageId: string; toolCallId: string | null } | null {
    const candidates = [...new Set([input.runtimeSessionId, input.nodeId].filter((value): value is string => !!value))];
    for (const chatId of candidates) {
      const log = this.turns.get(chatId);
      if (!log || log.status !== 'active' || log.nodeId !== input.nodeId) continue;
      if (log.ownerUserId !== null && log.ownerUserId !== input.ownerUserId) continue;
      return {
        turnId: log.turnId,
        messageId: log.assistantId,
        toolCallId: input.runtimeToolCallId,
      };
    }
    return null;
  }

  /**
   * Read-only observation entry point. Does NOT stamp an event, touch
   * nextSeq, checkpoint, notify subscribers, or delete from any map — a
   * turn streaming concurrently is completely unaffected by this call.
   *
   * Lookup order (COMMON decision 1): this.turns.get(nodeId) first — verified
   * that routes/michi.ts:1417 starts foreground turns with
   * `chatId: nodeId, nodeId`, so chatId===nodeId in that path but is NOT a
   * type-enforced invariant elsewhere (resolveActiveInvocationAnchor above
   * treats them as separate candidates). Falls back to scanning
   * this.turns.values() for log.nodeId === nodeId, then this.retainedTurns,
   * preferring an active log over an ended one, and the most recently ended
   * one otherwise.
   *
   * Returns null when this ChatHub instance (this process) has no in-memory
   * knowledge of the node. null means exactly that — NOT "no turn ever
   * existed for this node". In particular, after a process restart every
   * turn this process previously knew about is gone (ChatHub has no
   * boot-time reconstruction), so getSnapshot correctly returns null for a
   * turn that may well have committed successfully to SQLite before the
   * restart. The caller is responsible for falling back to the database and
   * reporting commitState=unknown in that case — this method must not be
   * used to conclude a turn failed or never happened.
   */
  getSnapshot(nodeId: string): ChatObservationSnapshot | null {
    const direct = this.turns.get(nodeId);
    const log = direct && direct.nodeId === nodeId && !direct.private ? direct : findLogByNodeId(this.core, nodeId);
    if (!log) return null;
    return toObservationSnapshot(this.core, log);
  }

  async startTurn(args: StartTurnArgs): Promise<StartedTurn> {
    assertTurnCanStart(this.shuttingDown);
    // DESIGN-v2 §2.5: a check-in node runs only its own private check-in
    // turn, and the Companion's turn ids are the backend's alone, so a
    // client-minted id can never pass for (or squat on) a post or a check-in.
    if (isCheckinNodeId(args.nodeId)) {
      throw new TurnGuardError('checkin_node', `check-in node ${args.nodeId} takes no ordinary turns`);
    }
    if (args.turnId !== undefined && hasReservedTurnPrefix(args.turnId)) {
      throw new TurnGuardError('reserved_turn_id', `turn id ${args.turnId} is reserved for Michi's own turns`);
    }
    // A person's turn may go ahead of queued self-turns whose queue holds for it (admitsPersonTurn).
    if (this.isBusy(args.chatId) && !(args.humanOrigin && this.admitsPersonTurn(args.chatId))) {
      throw new Error('a turn is already active for this chat');
    }
    // Claim the chat before the first await: a self-turn that starts while
    // this turn persists its first rows must wait for it, not begin beside
    // it (the later log would replace this one and leave it unfinished).
    let settleStart!: (completion?: Promise<void>) => void;
    const starting = new Promise<void>((resolve) => { settleStart = (completion) => resolve(completion); });
    this.activeTurnCompletions.set(args.chatId, starting);
    // This send waits no more, and a queue holding for a person waits for this turn instead. A
    // person's turn serves the queued places too: the window sends what it queued now.
    if (args.humanOrigin) dropQueuedPlaces(this.core, args.chatId);
    if (args.turnId !== undefined) dropPersonWaiting(this.core, args.chatId, args.turnId);
    else this.personGates.get(args.chatId)?.();
    // In the same step, let a turn the runtime started on its own (and has
    // not shown yet) give way, so it cannot begin showing behind this turn.
    const releaseClaim = args.session.claimTurn?.();
    try {
      const started = await this.beginTurn(args, (done) => settleStart(done.catch(() => {})));
      void started.done.then(() => releaseClaim?.(), () => releaseClaim?.());
      return started;
    } catch (error) {
      if (this.activeTurnCompletions.get(args.chatId) === starting) this.activeTurnCompletions.delete(args.chatId);
      settleStart();
      releaseClaim?.();
      this.noteMaybeFree(args.chatId);
      throw error;
    }
  }

  private async beginTurn(args: StartTurnArgs, started: (done: Promise<void>) => void): Promise<StartedTurn> {
    // A runtime's claimTurn callback can begin shutdown after admission.
    assertTurnCanStart(this.shuttingDown);
    const turnId = args.turnId ?? randomUUID();
    if (this.cancelledTurnIds.delete(turnId)) {
      this.cancelRequestedAt.delete(turnId);
      throw new Error(`turn ${turnId} was cancelled before it started`);
    }
    const handoffReceipt = sessionHandoffReceipt(args.session);
    const userMetadata = handoffReceipt ? { ...args.userMetadata, handoffReceipt } : args.userMetadata;
    const assistantId = userTurnAssistantId(args.nodeId, turnId);
    const log = createTurnLog(this.core, {
      chatId: args.chatId,
      turnId,
      assistantId,
      nodeId: args.nodeId,
      wireText: args.text,
      displayText: args.displayText ?? args.text,
      userMetadata,
      selfInitiated: false,
      ownerUserId: args.ownerUserId ?? null,
    });
    if (args.humanOrigin) log.humanOrigin = true;
    log.runtimeId = args.session.runtimeId;
    if (args.skill) log.skill = args.skill;
    const titleSource = titleSourceOf(args);
    if (titleSource) log.titleSource = titleSource;
    // The durable provisional rows are the prerequisite for both runtime
    // execution and the visible turn_start frame.
    const persistStartedAt = Date.now();
    await this.persistence.begin(log.snapshot);
    if (handoffReceipt) clearSessionHandoffReceipt(args.session);
    logInfo('turn begin committed', log, {
      durationMs: Date.now() - persistStartedAt,
      runtimeId: args.session.runtimeId,
      nativeSessionId: args.session.nativeSessionId ?? args.session.id,
    });
    this.turns.set(args.chatId, log);
    this.activeSessions.set(args.chatId, args.session);
    // What a person typed backs the memory tools' writes in a turn that reads outside content (services/memory/typedText.ts).
    if (log.humanOrigin) recordTypedText(log.nodeId, turnId, log.snapshot.userMessage?.content ?? '');
    append(this.core, args.chatId, log, {
      event: CHAT_STREAM_EVENTS.turnStart,
      data: {
        turnId,
        assistantId,
        nodeId: args.nodeId,
        userText: args.displayText ?? args.text,
        ...(userMetadata ? { userMetadata } : {}),
        startedAt: log.snapshot.startedAt,
      },
    }, false);
    if (!this.cancelledTurnIds.has(turnId)) maybeGenerateTitle(this.core, args, log);
    const done = runTurn(this.core, args.chatId, log, args.session);
    log.done = done;
    this.activeTurnCompletions.set(args.chatId, done);
    started(done);
    const releaseClaimOnChat = () => {
      if (this.activeTurnCompletions.get(args.chatId) === done) {
        this.activeTurnCompletions.delete(args.chatId);
        this.noteMaybeFree(args.chatId);
      }
    };
    void done.then(releaseClaimOnChat, releaseClaimOnChat);
    return { turnId, assistantId, done };
  }

  subscribe(
    chatId: string,
    sub: HubSubscriber,
    opts: { fromTurnId?: string; fromSeq?: number } = {},
  ): () => void {
    return subscribeChat(this.core, chatId, sub, opts);
  }

  subscribeBackground(
    sub: BackgroundSubscriber,
    opts: BackgroundSubscribeOptions = {},
  ): () => void {
    return subscribeBackgroundFeed(this.core, sub, opts);
  }

  /** Attach to exactly one foreground turn. Used by /message resumption. */
  subscribeTurn(
    chatId: string,
    turnId: string,
    sub: HubSubscriber,
    fromSeq = 0,
  ): (() => void) | null {
    return subscribeForegroundTurn(this.core, chatId, turnId, sub, fromSeq);
  }

  /**
   * A runtime self-turn this hub still holds. subscribeTurn() refuses it: the background feed delivers it.
   * A private turn (a check-in) is delivered to nobody, so it is never reported here either.
   */
  isSelfTurn(chatId: string, turnId: string): boolean {
    return replayableLogs(this.core, chatId).some((log) => log.turnId === turnId && log.selfInitiated && !log.private);
  }

  cancel(chatId: string, requestedTurnId?: string): boolean {
    return cancelTurn(this.core, chatId, requestedTurnId);
  }

  /**
   * Cancel the active turn and wait for it to finish (with a timeout).
   * Returns once the turn is no longer active, either because it ended
   * naturally, was force-finished by the timeout, or was not active to
   * begin with.
   */
  async cancelAndWait(chatId: string, timeoutMs = CANCEL_TIMEOUT_MS): Promise<void> {
    const log = this.turns.get(chatId);
    if (!log || log.status !== "active") return;
    const turnId = log.turnId;
    this.cancel(chatId, turnId);

    // Wait for the active turn to complete (or the force-finish timer to fire).
    const done = this.activeTurnCompletions.get(chatId)
      ?? this.selfTurnQueues.get(chatId);
    if (!done) return;
    await Promise.race([
      done.catch(() => {}),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
    // If the turn is still active after the race, the force-finish timer
    // from cancel() will handle it. Either way, the caller can proceed.
  }

  async steer(chatId: string, text: string, options: SteerMessageOptions = {}): Promise<SteerResult & {
    message?: Extract<ChatStreamEvent, { event: 'steer_accepted' }>['data'];
  }> {
    const session = this.activeSessions.get(chatId);
    const log = this.turns.get(chatId);
    if (!session?.steer || !log || !canSteerTurn(this.turnActivity(chatId))) {
      return { accepted: false, reason: 'invisible' };
    }
    const steer = session.steer.bind(session);
    const operation = (async () => {
      const result = await steer(text);
      if (result.accepted) {
        if (!log.finalizedNotified) recordTypedText(log.nodeId, log.turnId, options.displayText ?? text);
        const message = {
          text: options.displayText ?? text,
          pending: result.pending ?? true,
          messageId: `u-steer-${randomUUID()}`,
          createdAt: Date.now(),
          userMetadata: options.userMetadata,
          queueId: options.queueId,
          assistantId: log.assistantId,
          turnId: log.turnId,
        };
        append(this.core, chatId, log, {
          event: CHAT_STREAM_EVENTS.steerAccepted,
          data: {
            ...message,
            source: "native",
            confidence: "native",
            nativeMethod: "steer",
          },
        });
        return { ...result, message };
      }
      return result;
    })();
    (log.pendingSteers ??= new Set()).add(operation);
    try { return await operation; }
    finally { log.pendingSteers.delete(operation); }
  }

  /**
   * Compaction is normally requested *between* turns, so this must not require
   * an active turn — it previously did, which made the whole path unreachable
   * in the one state users actually invoke it from. Stream events are only
   * appended when a turn is live to carry them; an idle compaction still runs
   * and reports its result through the HTTP response.
   */
  async compact(
    chatId: string,
    instructions?: string,
    idleSession?: AgentSession,
  ): Promise<CompactResult> {
    // activeSessions only holds a session for the duration of a turn, so an
    // idle compaction has to be handed the live session by the caller (which
    // resolves it from sessionRegistry). Prefer the in-turn session when both
    // are present — they are the same object during a turn.
    const session = this.activeSessions.get(chatId) ?? idleSession;
    if (!session?.compact) return { started: false, detail: "unsupported" };
    const activity = this.turnActivity(chatId);
    if (compactionAdmission(activity, { compactDuringTurn: true }) === 'busy') {
      return { started: false, detail: activity.compacting
        ? 'This conversation is already compacting.'
        : 'Wait for the current turn to finish before compacting.' };
    }
    const log = this.turns.get(chatId);
    // An idle compaction holds the session like a turn does, so every busy check sees it.
    const idleRun = !this.activeSessions.has(chatId);
    let endCompaction: (() => void) | undefined;
    if (idleRun) this.idleCompactions.set(chatId, new Promise<void>((resolve) => { endCompaction = resolve; }));
    let result: CompactResult;
    try {
      result = await session.compact(instructions);
    } finally {
      if (idleRun) {
        this.idleCompactions.delete(chatId);
        endCompaction?.();
        this.noteMaybeFree(chatId);
      }
    }
    // The summary may leave out the memory block and the workspace instructions: send them again next turn.
    if (result.started) this.forgetInjectedMemory(session);
    const live = log && this.turns.get(chatId) === log && log.status === "active" ? log : null;
    if (result.started && live) {
      append(this.core, chatId, live, {
        event: CHAT_STREAM_EVENTS.compactionStart,
        data: {
          detail: instructions ?? result.detail,
          source: "native",
          confidence: "native",
          nativeMethod: "compact",
        },
      });
      // Runtimes whose compact call resolves on completion (Kiro) have no
      // follow-up event to close the lifecycle, so emit the end here. An
      // in-turn Codex compaction leaves `completed` unset and its translator
      // emits compaction_end; an idle one drains its own turn and reports
      // `completed` itself.
      if (result.completed) {
        append(this.core, chatId, live, {
          event: CHAT_STREAM_EVENTS.compactionEnd,
          data: {
            detail: result.detail,
            source: "native",
            confidence: "native",
            nativeMethod: "compact",
          },
        });
      }
    }
    return result;
  }

  /**
   * The session may no longer hold the Michi Memory block, the workspace
   * instructions or the delegation policy it was sent (a runtime command
   * such as /clear or /compact ran on it): its next turn carries them again.
   */
  forgetInjectedMemory(session: AgentSession): void {
    this.memoryInjector?.forget(session);
    this.instructionsInjector?.forget(session);
    this.delegationInjector?.forget(session);
  }

  /**
   * Clears the pending permission and tells every window (and the
   * multi-model approval mirror) with a permission_resolved frame. Only ACP
   * echoes one itself; a duplicate is a no-op downstream (matched by id).
   */
  resolvePermission(chatId: string, requestId: number): void {
    // Mirrored requests close only when the Run commits InteractionResolved.
    if (this.activeSessions.get(chatId) instanceof AgentRunChatSession) return;
    const log = this.turns.get(chatId);
    const pending = log?.pendingPermission;
    if (!log || pending?.event !== CHAT_STREAM_EVENTS.permissionRequest || pending.data.requestId !== requestId) return;
    log.pendingPermission = undefined;
    append(this.core, chatId, log, { event: CHAT_STREAM_EVENTS.permissionResolved, data: { requestId } });
  }

  getPendingPermission(chatId: string) {
    const event = this.turns.get(chatId)?.pendingPermission;
    return event?.event === CHAT_STREAM_EVENTS.permissionRequest ? event.data : null;
  }

  getPendingUserInput(chatId: string) {
    const event = this.turns.get(chatId)?.pendingUserInput;
    return event?.event === CHAT_STREAM_EVENTS.userInputRequest ? event.data : null;
  }

  resolveUserInput(chatId: string, requestId: number, answers: UserInputAnswer[] = [], skipped = answers.length === 0): void {
    if (this.activeSessions.get(chatId) instanceof AgentRunChatSession) return;
    const log = this.turns.get(chatId);
    const pending = log?.pendingUserInput;
    if (!log || pending?.event !== CHAT_STREAM_EVENTS.userInputRequest || pending.data.requestId !== requestId) return;
    append(this.core, chatId, log, { event: CHAT_STREAM_EVENTS.userInputResolved, data: {
      requestId, interactionId: pending.data.interactionId,
      answers: normalizeUserInputAnswers(pending.data.questions, answers), outcome: skipped ? 'skipped' : 'answered',
    } });
  }

  startSelfTurn(args: StartSelfTurnArgs): void {
    startSelfTurn(this.core, args);
  }

  /**
   * Starts a backend-requested Parent continuation with a caller-supplied
   * durable turn id. Committing that identity happens before the runtime
   * iterator is consumed. A retry returns the existing terminal turn, or
   * resumes an active turn that survived a crash but is absent in memory.
   * Queued, it gives way to a person's send waiting on the chat
   * (notePersonWaiting) unless it is already committed; queued turns keep
   * their order among themselves.
   */
  startRequestedSelfTurn(args: StartRequestedSelfTurnArgs): Promise<StartedRequestedSelfTurn> {
    return startRequestedSelfTurn(this.core, args);
  }

  /**
   * Posts a message into an assistant conversation as a complete turn of its
   * own (DESIGN-v2 §3.3): a check-in's post (`cmp-post-<runId>`, W2-G1a) or
   * first-run narration (`mna-*`). In order:
   * - queued like a self turn (hasPendingSelfTurn holds, so a user send gets
   *   409 turn_active and retries) and behind any turn running there, so it
   *   never lands under a reply still streaming; when its place comes up,
   *   shouldPost may still withdraw it (`withdrawn`);
   * - the untrusted source is recorded first (turn_trust is not keyed on the
   *   turn row, so a failed write below leaves at most a stray mark, never an
   *   unmarked post);
   * - the turn is written as begin + finalize in ONE transaction with no user
   *   message (TurnPersistence.beginAndFinalize): chips, watermark and node
   *   status go through the normal finalize projection, and a crash leaves
   *   either the whole post or nothing, never an active conversation;
   * - only after the commit, `turn_start{selfInitiated, assistantMetadata}` →
   *   `chunk` → (`follow_ups`) → `done` go to the log and every window.
   * Idempotent per turnId: `existing` when it was posted before (or its
   * message already exists in this conversation), with nothing written or
   * broadcast. Throws TurnGuardError for a node or id it may not post with;
   * a post never sets the conversation's title or branch overview.
   */
  postSelfMessage(args: PostSelfMessageArgs): Promise<PostSelfMessageResult> {
    return postSelfMessage(this.core, args);
  }

  private async persistError(chatId: string, log: TurnLog, err: unknown): Promise<void> {
    const interruptedByShutdown = this.shuttingDown;
    await Promise.allSettled(log.pendingSteers ?? []);
    let message = err instanceof Error ? err.message : String(err);
    // Surface the rpcData detail so the user sees the real reason (e.g.
    // "The model you've selected is temporarily unavailable") instead of the
    // opaque JSON-RPC envelope message (e.g. "Internal error").
    // A bare machine tag (`{ code: 'prompt_submitted' }`) is metadata, not a reason.
    const rpcData = err instanceof ACPError ? err.rpcData : undefined;
    const tagOnly = typeof rpcData === "object" && rpcData !== null && !Array.isArray(rpcData)
      && Object.keys(rpcData).length === 1 && typeof (rpcData as { code?: unknown }).code === "string";
    if (err instanceof ACPError && err.rpcData != null && !tagOnly) {
      const detail =
        typeof err.rpcData === "string"
          ? err.rpcData
          : JSON.stringify(err.rpcData);
      if (detail && !message.includes(detail.slice(0, 40))) {
        message = detail;
      }
    }
    // AcpAgentSession tags connection/auth/generic on the thrown error so the UI
    // can show a class-appropriate banner (retry vs. re-login vs. raw). Failing
    // that, a runtime_error event's own code is used if it is one of those
    // kinds. Absent for unclassified errors — the UI falls back to a plain
    // error tail. Whether the runtime called the failure retryable is not
    // sent: `recoverable` means the turn's output could not be saved, which
    // is a different thing.
    const acpErrorKind = (err as { acpErrorKind?: string })?.acpErrorKind;
    const reportedKind = err instanceof ReportedRuntimeError && err.code !== undefined && RUNTIME_ERROR_KINDS.has(err.code)
      ? err.code
      : undefined;
    const providerCode = providerTurnErrorCode(err) ?? providerTurnErrorCode(rpcData);
    const code = interruptedByShutdown ? BACKEND_RESTARTED_ERROR : providerCode ?? chatStreamErrorCode(err) ?? acpErrorKind ?? reportedKind;
    // When the usage limit that refused the turn resets, as its runtime read it from the provider.
    const resetsAt = code === TURN_ERROR_CODES.providerLimited ? chatStreamErrorResetsAt(err) : undefined;
    if (err instanceof ReportedRuntimeError && err.category !== undefined) log.errorCategory = err.category;
    if (interruptedByShutdown) {
      message = BACKEND_RESTARTED_MESSAGE;
    }
    try {
      emitCancelSettled(this.core, chatId, log);
      const stamped = stamp(log, {
        event: CHAT_STREAM_EVENTS.error,
        data: { message, completedAt: Date.now(), ...(code ? { code } : {}), ...(resetsAt !== undefined ? { resetsAt } : {}) },
      });
      log.terminalStamped = true;
      const terminalSnapshot = applyTurnEvent(log.snapshot, stamped.ev);
      // Keep the durable restart marker used by startup recovery and replay;
      // the live event above carries the human-readable explanation.
      if (interruptedByShutdown) terminalSnapshot.error = BACKEND_RESTARTED_ERROR;
      await this.persistence.finalize(persistenceSnapshot(log, terminalSnapshot, stamped.ev));
      log.snapshot = terminalSnapshot;
      log.events.push(stamped);
      trackPendingInteraction(log, stamped.ev);
      log.status = "error";
      broadcast(this.core, chatId, log, stamped.ev);
      markSettled(log);
    } catch (persistErr) {
      finishWithPersistenceError(this.core, chatId, log, persistErr);
      return;
    }
    notifyTurnFinalized(this.core, chatId, log, true);
  }

  /**
   * Resolves once the turn has settled, with the terminal status that was
   * committed for it: `completed` means it ran to its normal end (DESIGN-v2
   * §3.5: what the next turn was told counts as delivered only then).
   * Null when the outcome is unknown: no such turn, a turn this process
   * does not hold that is still active in the database (another process's,
   * or one a crash interrupted), or one whose final write failed. A turn
   * already over answers from memory or the database at once. Never rejects;
   * a turn stuck after Stop settles when the cancel timeout force-finishes it.
   */
  async whenTurnSettled(turnId: string): Promise<SettledTurnStatus | null> {
    const log = findLogByTurnId(this.core, turnId);
    if (log) {
      if (log.status === 'active') {
        await new Promise<void>((resolve) => { (log.settleWaiters ??= []).push(resolve); });
      }
      if (log.lastPersistenceError) return null;
      const status = log.snapshot.status;
      return status === 'active' ? null : status;
    }
    const durable = this.lookupDurableTurn(turnId);
    return durable && durable.status !== 'active' ? durable.status : null;
  }
}

export const chatHub = new ChatHub();
