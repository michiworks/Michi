/**
 * send_to_thread `wake`: when the target thread's turn for a message ends,
 * its reply starts a backend-requested turn in the SENDING thread, as a
 * "[Thread reply]" message (formatThreadReply). The sender's agent ends its
 * turn instead of waiting, and the reply continues its task.
 *
 * Registration (services/threadMessageWakeStore.ts, migration 0065). The tool
 * writes the record before it delivers the message, keyed by the target turn,
 * with the reply turn's derived id (threadReplyTurnId), and watches the
 * target turn's completion (watchThreadWake).
 *
 * Firing. When the target's turn ends, fireThreadWake applies the outcome
 * rules and, when a reply is owed, moves the record pending -> delivering and
 * owes the reply's wakes row (source thread_reply) in one transaction, then
 * schedules it (ThreadMessagingDeps.scheduleWake). The wake dispatcher
 * (services/wakes/) delivers it: it renders the reply at delivery
 * (renderThreadReply), retries a session that does not open or a turn that
 * does not begin with backoff, and settles this record with the wakes row in
 * one transaction. The reply turn's id never changes, so a delivery retried
 * after a crash returns the turn that already began instead of sending the
 * reply twice.
 *
 * Restarts. Boot reconciliation (services/wakes/wakeBoot.ts, step 2) settles
 * what a previous process left open. Nobody may be at the keyboard after a
 * restart, so an answer the restart cut short, or a message that never
 * started, starts no turn: the record settles undeliverable (`interrupted`,
 * `not_started`). A reply turn that a restart interrupts keeps its ordinary
 * restart receipt and is not run again; its record settles delivered. Boot
 * also drops settled records older than 14 days.
 *
 * Stop (ChatHub.cancel, wired in server.ts). The user stopping the turn that
 * asked for a wake withdraws it (`caller_cancelled`): before it fired, here
 * (settleStoppedThreadWakes); after, through its wakes row (the dispatcher's
 * Stop listener, which runs first), also when its reply waits in the
 * sender's queue behind that turn. Stopping the target's turn for the message
 * settles it `target_cancelled`: no reply starts. A turn the runtime itself
 * ended as cancelled is not a Stop, and its reply says it was stopped.
 *
 * Ordering. Like the message itself, the reply turn is a requested self-turn
 * registered under the sender's restore lock: it queues behind the sender's
 * running turn, and a user send meanwhile gets 409 turn_active.
 *
 * Trust (services/turnTrust.ts). The reply turn counts as having consumed
 * untrusted content when the target turn that answered did (and wrote a
 * reply), or when the turn that asked for the wake did or is unknown: it
 * carries on that turn's work.
 *
 * The loop guard (THREAD_WAKE_MAX_HOPS) is the tool's: a record carries the
 * reply turn's hop, and the reply's metadata passes it on.
 */

import {
  PANE_INSPECTION_LIMITS,
  PaneInspectionError,
  formatThreadReply,
  sanitizeThreadTitle,
  type DurableMessageMetadata,
  type ThreadReplyOutcome,
  type WorkspaceStructureChangedEvent,
} from "michi-shared";
import { chatTargetUnavailable, type ChatTargetUnavailable } from "../services/chatTarget";
import { isBotNode } from "../services/bots/nodeRows";
import { getNode } from "../services/dbRepository";
import { log } from "../services/logger";
import { authorizeCaller, type PaneInspectionCaller } from "../services/paneInspection";
import { readOutput } from "../services/paneInspectionOutput";
import {
  createThreadWake,
  getThreadWake,
  listPendingThreadWakes,
  oweThreadReply,
  settleStoppedTurnWakes,
  settleThreadWake,
  threadTurnReceipt,
  type NewThreadWake,
  type ThreadTurnReceipt,
  type ThreadWakeRecord,
  type ThreadWakeState,
} from "../services/threadMessageWakeStore";
import { BACKEND_RESTARTED_ERROR } from "../services/turnPersistence.recipes";
import { getTurnTrust, recordUntrustedSource, type TurnRef } from "../services/turnTrust";
import { recordPassedOutsideContent, turnHoldsOutsideContent } from "../services/turnGuard";
import { buildPaneInspectionCaller } from "./paneInspectionTools";
import type { ThreadMessagingDeps } from "./threadMessageTool";
import type { AgentSession } from "./types";

/** The longest reply a wait result or a thread reply carries; read_pane_output pages the rest. */
export const THREAD_REPLY_MAX_BYTES = PANE_INSPECTION_LIMITS.readOutputDefaultBytes;

/** What firing a wake needs from the tool's wiring. */
type FireDeps = Pick<ThreadMessagingDeps, "isShuttingDown" | "scheduleWake">;

/**
 * Turns the user stopped in this process, newest last: a wake one of them
 * asks for afterwards (its call was already on its way) is cancelled at once.
 */
const stoppedTurns = new Set<string>();
const STOPPED_TURNS_MAX = 1_000;

/** The sender's reply turn for a woken message: derived, so every retry names the same turn. */
export function threadReplyTurnId(targetTurnId: string): string {
  return `thread-reply-${targetTurnId}`;
}

/**
 * Records a pending wake. Called before the message is delivered;
 * watchThreadWake or abandonThreadWake follows. Settled at once
 * (`caller_cancelled`) when the user already stopped the asking turn.
 */
export function registerThreadWake(input: Omit<NewThreadWake, "requestedTurnId">): ThreadWakeRecord {
  const record = createThreadWake({ ...input, requestedTurnId: threadReplyTurnId(input.targetTurnId) });
  if (input.callerTurnId && stoppedTurns.has(input.callerTurnId)) {
    settleThreadWake(record.targetTurnId, "caller_cancelled");
    return getThreadWake(record.targetTurnId) ?? record;
  }
  return record;
}

/** The message never began and the sender was told so: nothing to wake it for. */
export function abandonThreadWake(targetTurnId: string, detail: string): void {
  settleThreadWake(targetTurnId, detail);
}

/**
 * ChatHub.cancel's listener (server.ts): the user stopped `turnId`, so no
 * reply starts a turn for a wake that turn asked for, or for the message it
 * was answering. Settles the wakes that have not fired; the wake
 * dispatcher's own listener withdraws those that have. Never throws.
 */
export function settleStoppedThreadWakes(turnId: string): void {
  stoppedTurns.add(turnId);
  if (stoppedTurns.size > STOPPED_TURNS_MAX) stoppedTurns.delete(stoppedTurns.values().next().value!);
  try {
    const settled = settleStoppedTurnWakes(turnId);
    if (settled.callerCancelled || settled.targetCancelled) log.info("chat", "thread reply wakes cancelled by stop", { turnId, ...settled });
  } catch (error) {
    log.warn("chat", "thread reply wakes not cancelled on stop", { turnId, error: errorMessage(error) });
  }
}

/**
 * A structure frame archived or deleted chats, threads or workspaces
 * (server.ts): every wake that has not fired whose sender is now archived,
 * in the Trash or gone settles undeliverable with its delivery's detail.
 * Putting the sender away ends its wait for the reply, so a sender restored
 * before the reply comes is not woken by it. A wake that fired settles
 * through its wakes row (WakeDispatcher.structureChanged). Never throws.
 */
export function settleRetiredSenderWakes(frame: WorkspaceStructureChangedEvent): void {
  const retiring = frame.resync === true
    || frame.changes.some((change) => change.op === "archived" || change.op === "deleted" || change.op === "purged");
  if (!retiring) return;
  try {
    let settled = 0;
    for (let after: string | null = null; ;) {
      const records = listPendingThreadWakes(after, 100);
      for (const record of records) {
        const unavailable = chatTargetUnavailable(getNode(record.callerNodeId));
        if (!unavailable || unavailable === "not_chat" || unavailable === "moved") continue;
        if (settleThreadWake(record.targetTurnId, SENDER_UNAVAILABLE[unavailable])) settled += 1;
      }
      if (records.length < 100) break;
      after = records[records.length - 1].targetTurnId;
    }
    if (settled > 0) log.info("chat", "thread reply wakes of retired senders settled", { count: settled });
  } catch (error) {
    log.warn("chat", "thread reply wakes of retired senders not settled", { error: errorMessage(error) });
  }
}

/** Fires the wake once the target's turn for the message has ended (or never began). */
export function watchThreadWake(targetTurnId: string, targetTurnEnded: Promise<unknown>, deps: FireDeps): Promise<ThreadWakeState | null> {
  return targetTurnEnded.then(() => true, () => false)
    .then((ended) => fireThreadWake(targetTurnId, deps, { targetEnded: ended }))
    .catch((error) => {
      log.warn("chat", "thread reply wake not fired", { targetTurnId, error: errorMessage(error) });
      return null;
    });
}

/**
 * Fires a pending wake if its reply is due: in one transaction the record
 * moves to delivering and the reply's wakes row is owed, then the row is
 * scheduled on the wake dispatcher (without scheduleWake, the dispatcher
 * delivers it at the next boot). Returns the record's state afterwards.
 * `targetEnded`: the target turn's runner has ended in this process (its
 * `done` resolved).
 */
export function fireThreadWake(targetTurnId: string, deps: FireDeps, opts: { targetEnded?: boolean } = {}): ThreadWakeState | null {
  const record = getThreadWake(targetTurnId);
  if (!record || record.state !== "pending") return record?.state ?? null;
  const outcome = replyOutcome(threadTurnReceipt(record.targetTurnId));
  if (outcome === null) {
    // The target turn ended here without a final receipt (ChatHub could not
    // save its end): no turn will finish it, and a restart would call it
    // interrupted. Otherwise it is still answering, and its watcher fires it.
    if (opts.targetEnded && !deps.isShuttingDown?.()) return settle(record, "target_unsaved");
    return record.state;
  }
  // This process's own shutdown cut the answer short: boot reconciliation settles it.
  if (outcome === "interrupted") return record.state;
  const shuttingDown = deps.isShuttingDown?.() ?? false;
  // A message that never began while this process shuts down: boot reconciliation settles it.
  if (shuttingDown && outcome === "not_started") return record.state;
  if (!oweThreadReply(targetTurnId)) return getThreadWake(targetTurnId)?.state ?? null;
  log.info("chat", "thread reply owed", { targetTurnId, callerNodeId: record.callerNodeId, outcome });
  // Shutting down, the dispatcher has stopped: the owed row (no age cutoff) is delivered after the next boot.
  if (!shuttingDown) deps.scheduleWake?.(record.requestedTurnId);
  return "delivering";
}

/** The reply turn a fired wake starts in the sender, as the wake dispatcher takes it (services/wakes/wakeSources.ts RenderedWake). */
export interface ThreadReplyTurn {
  text: string;
  displayText: string;
  userMetadata: DurableMessageMetadata;
  /** The owner the sender's session opens as: the send's own, resolved (the local owner for a NULL owner_user_id). */
  sessionOwnerUserId: string;
  /** The target's outcome, the record's detail once the reply turn began. */
  beganDetail: ThreadReplyOutcome;
  /** Under the sender's restore lock, before the turn starts: the reply's trust marks. Never throws. */
  beforeStart(session: AgentSession): void;
}

/**
 * The reply a fired wake delivers, read now: the target's outcome and
 * answer, as the sender may still read them. A string is why it cannot be
 * delivered (the sender is gone or no chat, or AI navigation is off).
 */
export function renderThreadReply(record: ThreadWakeRecord): ThreadReplyTurn | string {
  const outcome = replyOutcome(threadTurnReceipt(record.targetTurnId));
  // A fired wake's target has ended; a receipt still active was never saved.
  if (outcome === null) return "target_unsaved";
  const sender = deliverableSender(record);
  if (typeof sender === "string") return sender;
  const reply = outcome === "not_started" ? null : readReply(sender.caller, record);
  const fromTitle = sanitizeThreadTitle(getNode(record.targetNodeId)?.title ?? null);
  const text = formatThreadReply({
    fromNodeId: record.targetNodeId,
    fromTitle,
    turnId: record.targetTurnId,
    outcome,
    text: reply?.text ?? "",
    truncated: reply?.truncated,
    bot: isBotNode(record.callerNodeId),
  });
  return {
    text,
    // The reply stays visible as sent.
    displayText: text,
    userMetadata: { threadMessage: { fromNodeId: record.targetNodeId, fromTitle, kind: "reply", hop: record.hop } },
    sessionOwnerUserId: sender.caller.ownerUserId,
    beganDetail: outcome,
    beforeStart: (session) => markReplyTrust(record, reply?.text ?? "", session.runtimeId),
  };
}

function replyOutcome(receipt: ThreadTurnReceipt | null): ThreadReplyOutcome | null {
  if (!receipt) return "not_started";
  if (receipt.status === "completed") return "completed";
  if (receipt.status === "cancelled") return "cancelled";
  if (receipt.status === "error") return receipt.error === BACKEND_RESTARTED_ERROR ? "interrupted" : "failed";
  return null;
}

const SENDER_UNAVAILABLE: Record<ChatTargetUnavailable, string> = {
  gone: "sender_gone",
  not_chat: "sender_not_chat",
  archived: "sender_archived",
  trashed: "sender_trashed",
  workspace_archived: "workspace_archived",
  workspace_trashed: "workspace_trashed",
  moved: "sender_gone",
};

/** Whether the reply may start a turn in the sender, and the caller to read the target as. */
function deliverableSender(record: ThreadWakeRecord): { caller: PaneInspectionCaller } | string {
  try {
    // The same owner and workspace scoping the send itself had.
    const caller = buildPaneInspectionCaller({
      ownerUserId: record.ownerUserId,
      workspaceId: record.workspaceId,
      runOwnerRunId: null,
      backendConnectionId: "local",
      callerNodeId: record.callerNodeId,
    });
    const authorized = authorizeCaller(caller, { kind: "node", nodeId: record.callerNodeId });
    if (authorized.kind !== "node") return "sender_not_chat";
    const unavailable = chatTargetUnavailable(authorized.node);
    return unavailable ? SENDER_UNAVAILABLE[unavailable] : { caller };
  } catch (error) {
    if (error instanceof PaneInspectionError) return error.code === "NAVIGATION_DISABLED" ? "navigation_disabled" : "sender_gone";
    throw error;
  }
}

/** The target turn's answer, bounded; null when it cannot be read (the target is gone). */
function readReply(caller: PaneInspectionCaller, record: ThreadWakeRecord): { text: string; truncated: boolean } | null {
  try {
    const output = readOutput(caller, {
      locator: { nodeId: record.targetNodeId },
      selection: "execution",
      executionRef: { kind: "chat_turn", nodeId: record.targetNodeId, turnId: record.targetTurnId },
      limitBytes: THREAD_REPLY_MAX_BYTES,
    });
    return { text: output.text, truncated: output.nextPageCursor !== null };
  } catch (error) {
    if (error instanceof PaneInspectionError) return null;
    throw error;
  }
}

/**
 * A reply written by a turn that consumed untrusted content (services/
 * turnTrust.ts) can carry instructions nobody in either chat wrote, so the
 * turn that receives it (`to`) counts as having consumed it too. Never throws.
 */
export function carryReplyTrust(from: TurnRef, to: TurnRef, runtimeId: string): void {
  try {
    if (!getTurnTrust(from).untrusted) return;
    recordUntrustedSource(to, { tool: "send_to_thread", runtimeId, detail: `thread:${from.nodeId}` });
  } catch (error) {
    log.warn("chat", "thread reply trust record failed", { fromTurnId: from.turnId, toTurnId: to.turnId, error: errorMessage(error) });
  }
}

/**
 * A message from a sending turn that consumed untrusted content carries what
 * that content may have planted, so the target's turn for it (`to`) counts as
 * having consumed it too; so does one from a sender whose turn could not be
 * identified (`fromTurnId` null). Never throws.
 */
export function carrySenderTrust(fromNodeId: string, fromTurnId: string | null, to: TurnRef, runtimeId: string): void {
  try {
    if (fromTurnId && !getTurnTrust({ nodeId: fromNodeId, turnId: fromTurnId }).untrusted) return;
    recordUntrustedSource(to, { tool: "send_to_thread", runtimeId, detail: `thread:${fromNodeId}` });
    // D19: the target then works from content someone else wrote (services/turnGuard.ts outsideSourced).
    if (!fromTurnId || turnHoldsOutsideContent({ nodeId: fromNodeId, turnId: fromTurnId })) recordPassedOutsideContent(to, fromNodeId, runtimeId);
  } catch (error) {
    log.warn("chat", "thread message trust record failed", { fromTurnId, toTurnId: to.turnId, error: errorMessage(error) });
  }
}

/**
 * The reply turn reads the target's answer and carries on the asking turn's
 * work, so it is untrusted when the answering turn was (and wrote a reply),
 * or the asking turn was or is unknown. Never throws.
 */
function markReplyTrust(record: ThreadWakeRecord, replyText: string, runtimeId: string): void {
  const to = { nodeId: record.callerNodeId, turnId: record.requestedTurnId };
  if (replyText) carryReplyTrust({ nodeId: record.targetNodeId, turnId: record.targetTurnId }, to, runtimeId);
  try {
    if (record.callerTurnId && !getTurnTrust({ nodeId: record.callerNodeId, turnId: record.callerTurnId }).untrusted) return;
    recordUntrustedSource(to, { tool: "send_to_thread", runtimeId, detail: `turn:${record.callerTurnId ?? "unknown"}` });
  } catch (error) {
    log.warn("chat", "thread reply trust record failed", { fromTurnId: record.callerTurnId, toTurnId: to.turnId, error: errorMessage(error) });
  }
}

function settle(record: ThreadWakeRecord, detail: string): ThreadWakeState | null {
  if (settleThreadWake(record.targetTurnId, detail)) {
    log.warn("chat", "thread reply undeliverable", { targetTurnId: record.targetTurnId, callerNodeId: record.callerNodeId, detail });
  }
  return getThreadWake(record.targetTurnId)?.state ?? null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
