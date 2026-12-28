/**
 * How ChatHub's turns reach the database: the repository's TurnPersistence
 * (the hub's default), and the checkpoint and terminal writes the hub makes
 * through whichever persistence it has.
 */
import type { ChatStreamEvent } from "michi-shared";
import { CHAT_STREAM_EVENTS } from "michi-shared";
import { beginTurn, checkpointTurn, finalizeTurn, getNode, recordStopRequested } from "../services/dbRepository";
import { announcingClaims, beginCanClaim, steerCanClaim } from "../services/conversationClaim";
import { log as appLog } from "../services/logger";
import { dbWorker, isDbWorkerReady } from "../services/dbWorkerClient";
import { coreBeginAndFinalizeTurn } from '../services/turnPersistence.core';
import { mainThreadDb } from '../services/turnPersistence.mainAdapter';
import type { TurnWriteSnapshot } from '../services/turnStreamEvents';
import type { NodeCompletionFacts, TurnPersistence } from './chatHubTypes';
import type { TurnLog } from './chatTurnLog';
import { beginBotTurn } from './botTurnPort';

// A begin or a steer can claim a conversation the person did not start;
// announcingClaims tells every window (services/conversationClaim.ts).
export const repositoryTurnPersistence: TurnPersistence = {
  begin: announcingClaims((snapshot) => {
    if (beginBotTurn(snapshot, () => { beginTurn(snapshot); })) return;
    if (isDbWorkerReady()) {
      return dbWorker.beginTurn(snapshot).then(() => {});
    }
    beginTurn(snapshot);
  }, beginCanClaim),
  // Checkpoints are idempotent and non-critical: one lost to a process exit
  // leaves the previous one, and finalize persists the terminal state. The
  // scheduler calls this from its own timer, after the events were broadcast,
  // so without the worker the write runs here; the hub logs a failure.
  checkpoint: announcingClaims((snapshot) => isDbWorkerReady()
    ? dbWorker.checkpointTurn(snapshot)
    : { payloadBytes: checkpointTurn(snapshot).payloadBytes }, steerCanClaim),
  finalize: announcingClaims((snapshot) => {
    if (isDbWorkerReady()) {
      return dbWorker.finalizeTurn(snapshot).then(() => {});
    }
    finalizeTurn(snapshot);
  }, steerCanClaim),
  // A read on this thread's connection sees what the worker committed.
  completionFacts: (nodeId) => {
    const node = getNode(nodeId);
    if (typeof node?.completion_seq !== 'number' || typeof node.seen_completion_seq !== 'number') return null;
    return { nodeCompletionSeq: node.completion_seq, nodeSeenCompletionSeq: node.seen_completion_seq };
  },
  // Always on the main thread's connection: the worker has no such call, and
  // a post waits for the conversation's previous turn to finalize first (its
  // late checkpoints then find that turn terminal and write nothing).
  beginAndFinalize: (snapshot) => coreBeginAndFinalizeTurn(mainThreadDb, snapshot).posted ? 'posted' : 'existing',
  // One small write on the main thread's connection; a begin still in the worker finds nothing to mark.
  stopRequested: (turnId) => { recordStopRequested(turnId); },
};

/** The scheduler's write: the snapshot as it is now, and the bytes the store reports. */
export function writeCheckpoint(persistence: TurnPersistence, log: TurnLog): number | null | Promise<number | null> {
  let written: ReturnType<TurnPersistence['checkpoint']>;
  const snapshot = persistenceSnapshot(log);
  try {
    written = persistence.checkpoint(snapshot);
  } catch (err) {
    checkpointFailed(log, err);
    return null;
  }
  log.checkpointCount += 1;
  if (!(written instanceof Promise)) {
    log.persistedEventSeq = Math.max(log.persistedEventSeq, snapshot.lastAppliedSeq);
    return written?.payloadBytes ?? null;
  }
  return written.then(
    (result) => {
      log.persistedEventSeq = Math.max(log.persistedEventSeq, snapshot.lastAppliedSeq);
      return result?.payloadBytes ?? null;
    },
    (err: unknown) => {
      checkpointFailed(log, err);
      return null;
    },
  );
}

/**
 * The snapshot a checkpoint or finalization writes, with the turn's events
 * not yet in a written checkpoint (and the terminal frame finalization adds),
 * stored for replay (services/turnStreamEvents.ts). A self-turn or a private
 * turn stores none: no foreground replay serves it (subscribeTurn).
 */
export function persistenceSnapshot(log: TurnLog, snapshot = log.snapshot, terminal?: ChatStreamEvent): TurnWriteSnapshot {
  if (log.selfInitiated || log.private) return snapshot;
  const streamEvents = log.events.filter(entry => entry.seq > log.persistedEventSeq).map(entry => entry.ev);
  if (terminal) streamEvents.push(terminal);
  return { ...snapshot, streamEvents };
}

function checkpointFailed(log: TurnLog, err: unknown): void {
  appLog.warn('chat', 'turn checkpoint failed; continuing to finalization', {
    turnId: log.turnId,
    nodeId: log.nodeId,
    eventCount: log.events.length,
    checkpointCount: log.checkpointCount,
    errorClass: err instanceof Error ? err.name : 'Error',
  });
}

/**
 * The finalized `done` with the node's committed completion facts, so every
 * window (live or replaying) holds the server's count, whether or not it
 * watched the reply stream. Without facts the frame goes out as it was.
 */
export function withCompletionFacts(persistence: TurnPersistence, entry: { seq: number; ev: ChatStreamEvent }, nodeId: string): { seq: number; ev: ChatStreamEvent } {
  const ev = entry.ev;
  if (ev.event !== CHAT_STREAM_EVENTS.done) return entry;
  let facts: NodeCompletionFacts | null = null;
  try {
    facts = persistence.completionFacts?.(nodeId) ?? null;
  } catch {
    // The receipt committed; only the facts are missing from the frame.
  }
  return facts ? { ...entry, ev: { ...ev, data: { ...ev.data, ...facts } } } : entry;
}
