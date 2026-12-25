/**
 * Stopping and steering a Claude session's running turn: the interrupt
 * (or retirement) behind cancel(), withdrawing steers the CLI has not
 * started, and same-turn steers.
 */
import { canSteerTurn } from '../../core/turnAdmission';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { CancelAck, SteerResult } from '../../contract/types';
import { ownerMode } from '../../contract/host';
import { withDeadline } from '../../core/runtimeLifecycle';
import { SDK_CONTROL_TIMEOUT_MS } from './claudeSessionTypes';
import { userEnvelope } from './claudeUserMessages';
import type { ClaudeSessionCore } from './claudeSessionCore';
import { clearInteractions, retireProcess, sendInput } from './claudeSessionProcess';

type CancelCore = ClaudeSessionCore;

export async function cancelActiveTurn(s: CancelCore): Promise<CancelAck> {
  if (s.turn?.nativeEnded && s.state === 'idle') {
    // The CLI already answered: only the turn's last events are still
    // being drained. Nothing runs that an interrupt could stop, and the
    // process (with its background work) stays.
    s.turnAbort?.abort();
    return { acknowledged: true, source: 'native', confidence: 'native', nativeMethod: 'SDK result' };
  }
  const canInterrupt = s.transport && s.state === 'in_turn' && !s.resumePending;
  s.turnAbort?.abort();
  clearInteractions(s);
  if (canInterrupt) {
    const settled = new Promise<void>((resolve) => { s.settleInterrupt = resolve; });
    try {
      // A steer the CLI has not started survives an interrupt and would
      // run as a turn of its own after the Stop: withdraw it first.
      const steers = s.pendingSteers.size > 0 ? await withdrawPendingSteers(s) : 'withdrawn';
      if (steers === 'failed') throw new Error('Claude did not withdraw the queued steer');
      if (steers === 'withdrawn' && s.heldTurnEnd) {
        // The CLI is idle between the held result and the withdrawn
        // steer's turn: nothing runs that an interrupt could stop.
        s.heldTurnEnd = false;
        s.releaseHeldTurn?.();
        await withDeadline(settled, SDK_CONTROL_TIMEOUT_MS, 'Claude turn did not settle');
        return { acknowledged: true, source: 'native', confidence: 'native', nativeMethod: 'SDK cancel_async_message' };
      }
      const [receipt] = await withDeadline(Promise.all([s.transport!.query.interrupt(), settled]), SDK_CONTROL_TIMEOUT_MS, 'Claude interrupt did not settle');
      // interrupt_receipt_v1: a steer of this turn listed as still queued will run.
      if (receipt?.still_queued?.some((uuid) => s.turnSteers.has(uuid))) throw new Error('A steer survived the interrupt');
      return { acknowledged: true, source: 'native', confidence: 'native', nativeMethod: 'SDK interrupt + result' };
    } catch { /* Retire the owned process if the SDK cannot confirm a boundary. */ }
    finally { s.settleInterrupt = null; }
  }
  // Only a retired process takes its background workflows with it; a
  // confirmed SDK interrupt keeps the process.
  s.workflowTap.expectStop('Stopped with the chat reply: Claude ends background workflows when a turn is stopped');
  try { await retireProcess(s); }
  catch { return { acknowledged: false, source: 'inferred', confidence: 'unknown' }; }
  return { acknowledged: true, source: 'inferred', confidence: 'unknown', nativeMethod: 'SIGINT/SIGKILL' };
}

/**
 * Withdraw the steers the CLI has not started (cancel_async_message).
 * `dequeued`: one was already taken for a turn, which the caller's
 * interrupt then stops. `failed`: the SDK has no such control or did not
 * answer, so one may still run.
 */
export async function withdrawPendingSteers(s: CancelCore): Promise<'withdrawn' | 'dequeued' | 'failed'> {
  const uuids = [...s.pendingSteers];
  if (uuids.length === 0) return 'withdrawn';
  const cancelAsyncMessage = sdkCancelAsyncMessage(s);
  if (!cancelAsyncMessage) return 'failed';
  try {
    const removed = await withDeadline(Promise.all(uuids.map((uuid) => cancelAsyncMessage(uuid))),
      SDK_CONTROL_TIMEOUT_MS, 'Claude did not confirm withdrawing the steer');
    uuids.forEach((uuid, index) => { if (removed[index] === true) s.pendingSteers.delete(uuid); });
    return removed.every((value) => value === true) ? 'withdrawn' : 'dequeued';
  } catch (error) {
    s.host.observability.log('warn', 'chat', 'claude steer could not be withdrawn', {
      nodeId: s.nodeId, error: error instanceof Error ? error.message : String(error),
    });
    return 'failed';
  }
}

/**
 * The SDK's cancel_async_message control. Query implements it in the
 * pinned SDK (0.3.337) without declaring it in its types, so it is
 * feature-detected: without it, steering is not offered.
 */
export function sdkCancelAsyncMessage(s: CancelCore): ((uuid: string) => Promise<boolean>) | null {
  const query = s.transport?.query as { cancelAsyncMessage?: (uuid: string) => Promise<boolean> } | undefined;
  return typeof query?.cancelAsyncMessage === 'function' ? (uuid) => query.cancelAsyncMessage!(uuid) : null;
}

/**
 * Same-turn steer: an SDK user message sent while a turn runs. The CLI
 * folds it into that turn at its next model call (between tool rounds).
 * When the turn makes no further call, the CLI runs it as its own turn
 * right after, and this Michi turn goes on until that one ends
 * (holdTurnEnd), so the reply still belongs to it. command_lifecycle
 * frames (msg_lifecycle_v1) say which happened; Stop withdraws a steer the
 * CLI has not started. Chats only, a restricted one (a Bot's) included: it
 * limits tools, not what the person may say. Agent Runs take input on the
 * next turn.
 */
export async function steer(s: CancelCore, text: string): Promise<SteerResult> {
  if (!text.trim()) return { accepted: false, reason: 'empty' };
  // A slash command would run as a command, not as input to this turn.
  if (text.trimStart().startsWith('/')) return { accepted: false, reason: 'not_queued' };
  if (ownerMode(s.owner) !== 'interactive' || s.permissionBroker) {
    return { accepted: false, reason: 'unsupported' };
  }
  const transport = s.transport;
  if (!canSteerTurn(s.turnActivity) || !transport || !s.turnAbort || s.resumePending) {
    return { accepted: false, reason: 'no_active_turn' };
  }
  if (!s.nativeCapabilities.has('msg_lifecycle_v1') || !sdkCancelAsyncMessage(s)) {
    return { accepted: false, reason: 'unsupported' };
  }
  const message: SDKUserMessage = { ...userEnvelope(text), priority: 'next' };
  const uuid = message.uuid!;
  s.pendingSteers.add(uuid);
  s.turnSteers.add(uuid);
  try {
    sendInput(s, message);
  } catch (error) {
    s.pendingSteers.delete(uuid);
    s.turnSteers.delete(uuid);
    return { accepted: false, reason: error instanceof Error ? error.message : 'not_queued' };
  }
  s.history.push({ role: 'user', content: text });
  return { accepted: true, pending: true };
}
