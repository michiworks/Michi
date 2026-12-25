/**
 * A turn's in-memory log (TurnLog) and what ChatHub does to it event by
 * event: stamping and sequencing, tracking the interaction it waits on,
 * appending and broadcasting, finding it again, evicting it, and the
 * read-only observation of it.
 */
import {
  applyTurnEvent,
  CHAT_STREAM_EVENTS,
  createDurableTurn,
  isActiveToolStatus,
  normalizeUserInputQuestions,
  userInputInteractionId,
  type ChatStreamEvent,
  type DurableMessageMetadata,
  type DurableTurnSnapshot,
} from "michi-shared";
import type { RuntimeErrorCategory } from 'michi-runtime';
import type { TurnChangeCollector } from '../services/turnChangeCollector';
import { log as appLog } from "../services/logger";
import type { SkillTurnInvocation, CancelAck } from "./types";
import { MAINTENANCE_CHECKPOINT_PACING, TURN_CHECKPOINT_PACING, TurnCheckpointScheduler } from './turnCheckpoints';
import type { ChatObservationSnapshot, HubSubscriber } from './chatHubTypes';
import type { ChatHubCore } from './chatHubCore';
import { writeCheckpoint } from './chatTurnPersistence';
import { botTurnEvent } from './botTurnPort';

export interface LoggedEvent {
  seq: number;
  ev: ChatStreamEvent;
}

export interface TurnLog {
  chatId: string;
  turnId: string;
  assistantId: string;
  nodeId: string;
  wireText: string;
  events: LoggedEvent[];
  status: "active" | "ended" | "error";
  nextSeq: number;
  snapshot: DurableTurnSnapshot;
  /** Paces this turn's checkpoints (turnCheckpoints.ts); finalization cancels it. */
  checkpoints: TurnCheckpointScheduler;
  checkpointCount: number;
  /** The last seq a written checkpoint carried; later events go with the next write (persistenceSnapshot). */
  persistedEventSeq: number;
  selfInitiated: boolean;
  ownerUserId: string | null;
  /** See StartTurnArgs.humanOrigin. */
  humanOrigin?: boolean;
  /** The runtime the turn ran on, for TurnFinalizedEvent. */
  runtimeId?: string | null;
  /** What the turn's runtime reported it changed (file_change, turn_diff), recorded once the turn is saved. */
  changes?: TurnChangeCollector;
  /** onTurnFinalized listeners have been told about this turn. */
  finalizedNotified?: boolean;
  /** See StartTurnArgs.skill. */
  skill?: SkillTurnInvocation;
  /** See AgentTurnInput.titleSource. */
  titleSource?: { text: string; context?: string };
  /** Stops the runtime turn behind a self-turn (see StartSelfTurnArgs.cancel). */
  selfCancel?: () => Promise<CancelAck | void> | CancelAck | void;
  /** Permission handles remain transient. Keep unresolved interaction handles
   * so gap recovery can restore actionable UI alongside the durable transcript. */
  pendingPermission?: ChatStreamEvent;
  pendingUserInput?: ChatStreamEvent;
  /** Commit accepted input before done/error so queue flushing cannot resend it. */
  pendingSteers?: Set<Promise<unknown>>;
  /** Runtime completion and the cancel timeout share one durability boundary. */
  finalization?: Promise<void>;
  /** A person's turn's runTurn promise (beginTurn): the force-finish drops it from activeTurnCompletions. */
  done?: Promise<void>;
  /**
   * A self-turn's queue waits on its runSelfTurn promise (awaitSelfTurn): the
   * force-finish calls this, so the chat's self-turn queue settles even when
   * the stuck runtime iterator never returns.
   */
  releaseSelfTurnQueue?: () => void;
  /**
   * done or error holds its seq while finalize commits, and goes out only
   * after it: append() drops anything later, so no event overtakes it.
   */
  terminalStamped?: boolean;
  /**
   * Set only inside the existing finishWithPersistenceError path, beside its
   * pre-existing effects (log.status = "error", the live broadcast event).
   * This is IN-MEMORY ONLY and does not survive a process restart — nothing
   * here is written to SQLite. After a restart this process never sees the
   * turn again (getSnapshot returns null for it), so a caller must fall back
   * to the database and report commitState=unknown rather than trusting a
   * stale in-memory conclusion. Do not treat the absence of this field after
   * a restart as proof the commit succeeded.
   */
  lastPersistenceError?: { message: string; recoverable: boolean; occurredAt: number };
  /** The category of the runtime_error the turn ended with, when the runtime gave one (turnErrorCategory). */
  errorCategory?: RuntimeErrorCategory;
  /**
   * DESIGN-v2 §3.2: no subscriber of any kind sees this turn, live or in a
   * replay, and getSnapshot does not report it: a Companion check-in in its
   * throwaway node, which no window may discover (a window installs any node
   * a frame names). Set by StartRequestedSelfTurnArgs.private and for every
   * turn of a check-in node.
   */
  private?: boolean;
  /** whenTurnSettled callers waiting for this turn to leave `active`. */
  settleWaiters?: Array<() => void>;
}

/**
 * Events whose checkpoint is written on the next tick rather than at the
 * turn's interval: a tool's result, a prompt waiting on the user, accepted
 * steering, the title and the turn's other structure. A tool's start and the
 * usage summary wait for the interval: the next update or finalize rewrites
 * the row anyway, and usage_summary comes just before turn_end.
 */
const SOON_CHECKPOINT_EVENTS = new Set<ChatStreamEvent['event']>([
  CHAT_STREAM_EVENTS.plan,
  CHAT_STREAM_EVENTS.image,
  CHAT_STREAM_EVENTS.blocks,
  CHAT_STREAM_EVENTS.title,
  CHAT_STREAM_EVENTS.followUps,
  CHAT_STREAM_EVENTS.branchOverview,
  CHAT_STREAM_EVENTS.steerAccepted,
  CHAT_STREAM_EVENTS.permissionRequest,
  CHAT_STREAM_EVENTS.permissionResolved,
  CHAT_STREAM_EVENTS.userInputRequest,
  CHAT_STREAM_EVENTS.userInputResolved,
  CHAT_STREAM_EVENTS.warning,
]);

function checkpointsSoon(event: ChatStreamEvent): boolean {
  if (event.event === CHAT_STREAM_EVENTS.toolCall || event.event === CHAT_STREAM_EVENTS.toolCallUpdate) {
    return !isActiveToolStatus(event.data.status);
  }
  return SOON_CHECKPOINT_EVENTS.has(event.event);
}

/** A new turn's log, active with no event yet; its checkpoints write through the hub's persistence. */
export function createTurnLog(hub: Pick<ChatHubCore, 'workspaceIdForNode' | 'persistence'>, input: {
  chatId: string;
  turnId: string;
  assistantId: string;
  nodeId: string;
  wireText: string;
  displayText: string;
  userMetadata?: DurableMessageMetadata;
  selfInitiated: boolean;
  keepUserMessage?: boolean;
  ownerUserId: string | null;
  /** A Pages maintenance turn (StartRequestedSelfTurnArgs.maintenanceContext), checkpointed less often. */
  maintenance?: boolean;
}): TurnLog {
  const workspaceId = hub.workspaceIdForNode(input.nodeId);
  if (!workspaceId) throw new Error(`node ${input.nodeId} does not exist`);
  const startedAt = Date.now();
  const log: TurnLog = {
    chatId: input.chatId,
    turnId: input.turnId,
    assistantId: input.assistantId,
    nodeId: input.nodeId,
    wireText: input.wireText,
    events: [],
    status: "active",
    nextSeq: 0,
    snapshot: createDurableTurn({
      turnId: input.turnId,
      assistantId: input.assistantId,
      nodeId: input.nodeId,
      workspaceId,
      displayUserText: input.displayText,
      userMetadata: input.userMetadata,
      selfInitiated: input.selfInitiated,
      keepUserMessage: input.keepUserMessage,
      startedAt,
    }),
    checkpoints: new TurnCheckpointScheduler(
      () => writeCheckpoint(hub.persistence, log),
      input.maintenance ? MAINTENANCE_CHECKPOINT_PACING : TURN_CHECKPOINT_PACING,
      startedAt,
    ),
    checkpointCount: 0,
    persistedEventSeq: -1,
    selfInitiated: input.selfInitiated,
    ownerUserId: input.ownerUserId,
  };
  return log;
}

export function stamp(log: TurnLog, ev: ChatStreamEvent): { seq: number; ev: ChatStreamEvent } {
  const seq = log.nextSeq++;
  if (ev.event === CHAT_STREAM_EVENTS.permissionRequest) {
    ev = { ...ev, data: { ...ev.data, interactionId: ev.data.interactionId ?? `permission:${log.turnId}:${ev.data.requestId}:${seq}` } };
  } else if (ev.event === CHAT_STREAM_EVENTS.userInputRequest) {
    const interactionId = ev.data.interactionId ?? `${userInputInteractionId(log.turnId, ev.data.requestId)}:${seq}`;
    ev = { ...ev, data: { ...ev.data, interactionId, questions: normalizeUserInputQuestions(interactionId, ev.data.questions) } };
  } else if (ev.event === CHAT_STREAM_EVENTS.userInputResolved) {
    const pending = log.pendingUserInput;
    const requestId = ev.data.requestId;
    const prior = [...log.snapshot.assistantMessage.blocks].reverse().find(block => block.kind === 'user-input' && block.requestId === requestId);
    const priorInteractionId = prior?.kind === 'user-input' ? prior.interaction?.interactionId : undefined;
    const interactionId = ev.data.interactionId ?? (pending?.event === CHAT_STREAM_EVENTS.userInputRequest && pending.data.requestId === ev.data.requestId
      ? pending.data.interactionId : undefined) ?? priorInteractionId ?? userInputInteractionId(log.turnId, ev.data.requestId);
    ev = { ...ev, data: { ...ev.data, interactionId } };
  }
  return {
    seq,
    ev: {
      ...ev,
      data: {
        ...ev.data,
        observedAt: ev.data.observedAt ?? Date.now(),
        chatId: log.chatId,
        nodeId: log.nodeId,
        turnId: log.turnId,
        seq,
        assistantId: log.assistantId,
        source: ev.data.source ?? "michi_simulated",
        confidence: ev.data.confidence ?? "projected",
      },
    } as ChatStreamEvent,
  };
}

export function append(
  hub: Pick<ChatHubCore, 'backgroundSubscribers' | 'subscribers'>,
  chatId: string,
  log: TurnLog,
  ev: ChatStreamEvent,
  checkpoint = true,
): void {
  if (log.terminalStamped) return;
  const stamped = stamp(log, ev);
  botTurnEvent(log, stamped.ev);
  log.snapshot = applyTurnEvent(log.snapshot, stamped.ev);
  log.events.push(stamped);
  trackPendingInteraction(log, stamped.ev);
  broadcast(hub, chatId, log, stamped.ev);
  if (checkpoint) log.checkpoints.markDirty(checkpointsSoon(stamped.ev));
}

export function trackPendingInteraction(log: TurnLog, event: ChatStreamEvent): void {
  if (event.event === CHAT_STREAM_EVENTS.permissionRequest) {
    log.pendingPermission = event;
  } else if (event.event === CHAT_STREAM_EVENTS.permissionResolved) {
    if (log.pendingPermission?.event === CHAT_STREAM_EVENTS.permissionRequest && log.pendingPermission.data.requestId === event.data.requestId) log.pendingPermission = undefined;
  } else if (event.event === CHAT_STREAM_EVENTS.userInputRequest) {
    log.pendingUserInput = event;
  } else if (
    event.event === CHAT_STREAM_EVENTS.userInputResolved
    && log.pendingUserInput?.event === CHAT_STREAM_EVENTS.userInputRequest
    && log.pendingUserInput.data.requestId === event.data.requestId
    && (!event.data.interactionId || log.pendingUserInput.data.interactionId === event.data.interactionId)
  ) {
    log.pendingUserInput = undefined;
  } else if (event.event === CHAT_STREAM_EVENTS.done || event.event === CHAT_STREAM_EVENTS.error) {
    log.pendingPermission = undefined;
    log.pendingUserInput = undefined;
  }
}

export function pendingInteractionRecovery(log: TurnLog, throughSeq: number): ChatStreamEvent[] {
  return [log.pendingPermission, log.pendingUserInput].flatMap((event) => {
    if (!event) return [];
    if (typeof event.data.seq === 'number' && event.data.seq > throughSeq) return [];
    // An unsequenced recovery frame deliberately does not advance the
    // durable cursor. It restores transient UI state while normal tail
    // replay continues from durable.seq + 1.
    return [{
      ...event,
      data: { ...event.data, seq: undefined },
    } as ChatStreamEvent];
  });
}

export function broadcast(
  hub: Pick<ChatHubCore, 'backgroundSubscribers' | 'subscribers'>,
  chatId: string,
  log: TurnLog,
  event: ChatStreamEvent,
): void {
  // A private turn reaches no subscriber at all, background or direct.
  if (log.private) return;
  for (const sub of hub.backgroundSubscribers) {
    if (!log.selfInitiated && !sub.includeForeground) continue;
    try {
      if (sub.ownerUserId !== undefined && sub.ownerUserId !== log.ownerUserId) continue;
      sub.send(chatId, event, log.selfInitiated);
    } catch {
      // A broken background window must not stop the central runner.
    }
  }
  for (const sub of hub.subscribers.get(chatId) ?? []) {
    try {
      sub.send(event);
    } catch {
      // A broken subscriber must not stop the central runner or persistence.
    }
  }
}

export function subscribersFor(hub: Pick<ChatHubCore, 'subscribers'>, chatId: string): Set<HubSubscriber> {
  let set = hub.subscribers.get(chatId);
  if (!set) {
    set = new Set();
    hub.subscribers.set(chatId, set);
  }
  return set;
}

export function replayableLogs(hub: Pick<ChatHubCore, 'turns' | 'retainedTurns'>, chatId: string): TurnLog[] {
  const retained = hub.retainedTurns.get(chatId) ?? [];
  const current = hub.turns.get(chatId);
  if (!current || retained.includes(current)) return [...retained];
  return [...retained, current];
}

export function rawAnswer(log: TurnLog): string {
  return log.snapshot.assistantMessage.blocks
    .map((block) => block.kind === 'answer' ? block.rawText : '')
    .join('');
}

/** The turn left `active`: release whenTurnSettled's waiters. */
export function markSettled(log: TurnLog): void {
  const waiters = log.settleWaiters;
  log.settleWaiters = undefined;
  for (const waiter of waiters ?? []) waiter();
}

/** The in-memory log of a turn, current or retained, or null. */
export function findLogByTurnId(hub: Pick<ChatHubCore, 'turns' | 'retainedTurns'>, turnId: string): TurnLog | null {
  for (const log of hub.turns.values()) if (log.turnId === turnId) return log;
  for (const logs of hub.retainedTurns.values()) {
    for (const log of logs) if (log.turnId === turnId) return log;
  }
  return null;
}

/** Private turns (TurnLog.private) are never observed: a pane or tool cannot read a check-in through them. */
export function findLogByNodeId(hub: Pick<ChatHubCore, 'turns' | 'retainedTurns'>, nodeId: string): TurnLog | null {
  let bestActive: TurnLog | null = null;
  for (const candidate of hub.turns.values()) {
    if (candidate.nodeId !== nodeId || candidate.private) continue;
    if (candidate.status === "active") return candidate;
    if (!bestActive) bestActive = candidate;
  }
  if (bestActive) return bestActive;
  let bestEnded: TurnLog | null = null;
  for (const candidates of hub.retainedTurns.values()) {
    for (const candidate of candidates) {
      if (candidate.nodeId !== nodeId || candidate.private) continue;
      if (!bestEnded || candidate.snapshot.startedAt > bestEnded.snapshot.startedAt) {
        bestEnded = candidate;
      }
    }
  }
  return bestEnded;
}

export function toObservationSnapshot(hub: Pick<ChatHubCore, 'cancelRequestedAt'>, log: TurnLog): ChatObservationSnapshot {
  const pendingInteraction: ChatObservationSnapshot["pendingInteraction"] = log.pendingPermission
    ? { waiting: true, reason: permissionReason(log.pendingPermission) }
    : log.pendingUserInput
      ? { waiting: true, reason: userInputReason(log.pendingUserInput) }
      : { waiting: false };
  return {
    chatId: log.chatId,
    nodeId: log.nodeId,
    turnId: log.turnId,
    assistantId: log.assistantId,
    inMemoryStatus: log.status,
    durableStatus: log.snapshot.status,
    stopReason: log.snapshot.stopReason,
    error: log.snapshot.error,
    snapshot: structuredClone(log.snapshot),
    cursor: { turnId: log.turnId, seq: log.nextSeq - 1 },
    startedAt: log.snapshot.startedAt,
    completedAt: log.snapshot.completedAt,
    pendingInteraction,
    cancelRequestedAt: hub.cancelRequestedAt.get(log.turnId) ?? null,
    lastPersistenceError: log.lastPersistenceError
      ? { ...log.lastPersistenceError }
      : null,
    selfInitiated: log.selfInitiated,
  };
}

function permissionReason(event: ChatStreamEvent): string {
  return event.event === CHAT_STREAM_EVENTS.permissionRequest && event.data.title
    ? event.data.title
    : "waiting for permission";
}

function userInputReason(event: ChatStreamEvent): string {
  if (event.event === CHAT_STREAM_EVENTS.userInputRequest) {
    const first = event.data.questions?.[0]?.question;
    if (first) return first;
  }
  return "waiting for user input";
}

export function scheduleEvict(hub: Pick<ChatHubCore, 'turns' | 'retainedTurns' | 'retentionMs'>, chatId: string, log: TurnLog): void {
  const retained = hub.retainedTurns.get(chatId) ?? [];
  if (!retained.includes(log)) {
    retained.push(log);
    hub.retainedTurns.set(chatId, retained);
  }
  const timer = setTimeout(() => {
    log.checkpoints.cancel();
    if (hub.turns.get(chatId) === log) hub.turns.delete(chatId);
    const remaining = (hub.retainedTurns.get(chatId) ?? []).filter((entry) => entry !== log);
    if (remaining.length > 0) hub.retainedTurns.set(chatId, remaining);
    else hub.retainedTurns.delete(chatId);
  }, hub.retentionMs);
  timer.unref?.();
}

export function logInfo(
  message: string,
  turn: TurnLog,
  extra: Record<string, unknown>,
): void {
  appLog.info('chat', message, {
    turnId: turn.turnId,
    nodeId: turn.nodeId,
    eventCount: turn.events.length,
    checkpointCount: turn.checkpointCount,
    ...extra,
  });
}
