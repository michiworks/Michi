/**
 * A turn's terminal state: the one finalization each turn gets, the done
 * write and its durability boundary, the persistence failure after it, the
 * settled cancel phase, and onTurnFinalized's report. The error write
 * (persistError) stays in chatHub.ts.
 */
import { applyTurnEvent, CHAT_STREAM_EVENTS, TURN_ERROR_CODES, type ChatStreamEvent } from "michi-shared";
import { timedSync } from '../services/performanceDiagnostics';
import { log as appLog } from "../services/logger";
import { releaseTypedText } from '../services/memory/typedText';
import { createChatStreamError } from "../routes/chatStreamEvents";
import type { TurnFinalizedEvent } from './chatHubTypes';
import type { ChatHubCore } from './chatHubCore';
import { append, broadcast, logInfo, markSettled, rawAnswer, stamp, trackPendingInteraction, type TurnLog } from './chatTurnLog';
import { persistenceSnapshot, withCompletionFacts } from './chatTurnPersistence';

type FinishCore = Pick<ChatHubCore, 'persistence' | 'cancelledTurnIds' | 'turnFinalizedListeners' | 'backgroundSubscribers' | 'subscribers'>;

export function notifyTurnFinalized(hub: Pick<ChatHubCore, 'turnFinalizedListeners'>, chatId: string, log: TurnLog, persisted: boolean): void {
  if (log.finalizedNotified) return;
  log.finalizedNotified = true;
  releaseTypedText(log.nodeId, log.turnId);
  if (hub.turnFinalizedListeners.size === 0) return;
  const { snapshot } = log;
  const user = snapshot.userMessage;
  const terminal = log.events.at(-1)?.ev;
  const event: TurnFinalizedEvent = {
    chatId,
    nodeId: log.nodeId,
    turnId: log.turnId,
    workspaceId: snapshot.workspaceId,
    ownerUserId: log.ownerUserId,
    humanOrigin: log.humanOrigin === true,
    selfInitiated: log.selfInitiated,
    userText: user?.content ?? '',
    userMessageId: user?.id ?? null,
    userMessageAt: user?.createdAt ?? null,
    quotedText: user?.metadata?.quotedText ?? null,
    steers: (snapshot.steeredMessages ?? []).map((message) => ({
      messageId: message.id,
      text: message.content,
      quotedText: message.metadata?.quotedText ?? null,
      createdAt: message.createdAt,
    })),
    assistantText: snapshot.assistantMessage.content || rawAnswer(log),
    status: log.status === 'ended' ? 'ended' : 'error',
    outcome: persisted ? snapshot.status : 'error',
    persisted,
    stopReason: snapshot.stopReason ?? null,
    assistantMessageId: log.assistantId,
    ...(log.changes ? { changes: log.changes } : {}),
    error: snapshot.error ?? null,
    errorCode: terminal?.event === CHAT_STREAM_EVENTS.error ? terminal.data.code ?? null : null,
    errorResetsAt: terminal?.event === CHAT_STREAM_EVENTS.error ? terminal.data.resetsAt ?? null : null,
    runtimeId: log.runtimeId ?? null,
    completedAt: snapshot.completedAt ?? Date.now(),
  };
  for (const listener of hub.turnFinalizedListeners) {
    try {
      timedSync('turn-finalized listener', () => listener(event));
    } catch (err) {
      appLog.warn('chat', 'turn finalized listener failed', { chatId, turnId: log.turnId, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

export function emitCancelSettled(hub: Pick<ChatHubCore, 'cancelledTurnIds' | 'backgroundSubscribers' | 'subscribers'>, chatId: string, log: TurnLog): void {
  if (!hub.cancelledTurnIds.has(log.turnId)) return;
  if (log.events.some((entry) =>
    entry.ev.event === CHAT_STREAM_EVENTS.cancelPhase && entry.ev.data.phase === "settled"
  )) return;
  append(hub, chatId, log, {
    event: CHAT_STREAM_EVENTS.cancelPhase,
    data: {
      phase: "settled",
      source: "michi_simulated",
      confidence: "projected",
      nativeMethod: "cancel",
    },
  }, false);
}

function finalizeOnce(log: TurnLog, finalize: () => Promise<void>): Promise<void> {
  if (log.finalization) return log.finalization;
  if (log.status !== 'active') return Promise.resolve();
  // finalize writes the terminal snapshot, with the steering it waits for;
  // a checkpoint still pending would only rewrite the row before it.
  log.checkpoints.cancel();
  log.finalization = Promise.resolve().then(finalize);
  return log.finalization;
}

export function finishWithDone(hub: FinishCore, chatId: string, log: TurnLog, stopReason?: string): Promise<void> {
  return finalizeOnce(log, () => persistDone(hub, chatId, log, stopReason));
}

async function persistDone(hub: FinishCore, chatId: string, log: TurnLog, stopReason?: string): Promise<void> {
  await Promise.allSettled(log.pendingSteers ?? []);
  emitCancelSettled(hub, chatId, log);
  const stamped = stamp(log, {
    event: CHAT_STREAM_EVENTS.done,
    data: { stopReason, persisted: true, completedAt: Date.now() },
  });
  log.terminalStamped = true;
  const terminalSnapshot = applyTurnEvent(log.snapshot, stamped.ev);
  // This is the durability boundary: successful done is not observable until
  // the transaction containing messages + node metadata + turn receipt commits.
  const persistStartedAt = Date.now();
  try {
    await hub.persistence.finalize(persistenceSnapshot(log, terminalSnapshot, stamped.ev));
  } catch (err) {
    finishWithPersistenceError(hub, chatId, log, err);
    return;
  }
  const committed = withCompletionFacts(hub.persistence, stamped, log.nodeId);
  log.snapshot = terminalSnapshot;
  log.events.push(committed);
  trackPendingInteraction(log, committed.ev);
  log.status = "ended";
  logInfo('turn finalized', log, {
    durationMs: Date.now() - persistStartedAt,
    status: terminalSnapshot.status,
    payloadBytes: Buffer.byteLength(JSON.stringify(terminalSnapshot)),
  });
  broadcast(hub, chatId, log, committed.ev);
  markSettled(log);
  notifyTurnFinalized(hub, chatId, log, true);
}

export function finishWithError(hub: Pick<ChatHubCore, 'persistError'>, chatId: string, log: TurnLog, err: unknown): Promise<void> {
  return finalizeOnce(log, () => hub.persistError(chatId, log, err));
}

export function finishWithPersistenceError(
  hub: Pick<ChatHubCore, 'turnFinalizedListeners' | 'backgroundSubscribers' | 'subscribers'>, chatId: string, log: TurnLog, err: unknown,
): void {
  const persistError = err instanceof Error ? err : new Error(String(err));
  log.status = "error";
  // Dedicated field beside the existing effects above/below (status, log,
  // broadcast) — none of those are altered. This is the only durable-ish
  // record of the failure and it is IN-MEMORY ONLY; see the TurnLog field
  // doc-comment for why it must never be treated as surviving a restart.
  log.lastPersistenceError = {
    message: persistError.message,
    recoverable: true,
    occurredAt: Date.now(),
  };
  appLog.error('chat', 'turn persistence finalize failed', {
    turnId: log.turnId,
    nodeId: log.nodeId,
    eventCount: log.events.length,
    checkpointCount: log.checkpointCount,
    errorClass: persistError.name,
  });
  const persistenceError = stamp(log, createChatStreamError(
    `Turn output was produced but could not be committed: ${persistError.message}`,
  ));
  persistenceError.ev = {
    ...persistenceError.ev,
    data: {
      ...persistenceError.ev.data,
      code: TURN_ERROR_CODES.persistenceFailed,
      recoverable: true,
      completedAt: Date.now(),
    },
  } as ChatStreamEvent;
  log.events.push(persistenceError);
  trackPendingInteraction(log, persistenceError.ev);
  broadcast(hub, chatId, log, persistenceError.ev);
  markSettled(log);
  notifyTurnFinalized(hub, chatId, log, false);
}
