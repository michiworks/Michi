/**
 * Running a turn: sending a person's turn to its session, pumping the
 * runtime's events into the turn's log (toChatStreamEvent), and ending the
 * turn from what the runtime reported, a thrown error or a Stop. Only the
 * chat's current log owns its chat-scoped timers, session and subscribers.
 */
import { CHAT_STREAM_EVENTS, extractBranchOverview } from "michi-shared";
import type { NormalizedEvent } from "../services/chatEvents";
import { toChatStreamEvent } from "../routes/chatStreamEvents";
import { TurnChangeCollector } from '../services/turnChangeCollector';
import { BACKEND_RESTARTED_ERROR } from "../services/turnPersistence.recipes";
import { observeTurnTrust } from '../services/turnTrust';
import { ReportedRuntimeError } from 'michi-runtime/internal/contract/errors';
import { isAssistantNode } from '../assistant/identity';
import { assistantCwd } from '../assistant/store';
import { prepareAssistantAttachments } from '../assistant/attachments';
import { prepareBotTurnContext } from './botTurnPort';
import { decodeMichiHostEvent } from "./hostEvents";
import { RuntimeRecoveryRequiredError } from './runtimeLifecycle';
import type { AgentSession } from "./types";
import type { ChatHubCore } from './chatHubCore';
import { append, rawAnswer, scheduleEvict, type TurnLog } from './chatTurnLog';
import { clearCancelTimer } from './chatTurnCancel';
import { finishWithDone, finishWithError } from './chatTurnFinish';
import {
  injectedContexts, instructionsContext, prepareDelegation, prepareInstructions, prepareMemory, type InjectedTurnContext,
} from './chatTurnContext';
import { isAgentRunChatTurn, AGENT_RUN_CHAT_RESTARTED } from '../services/agentRunChatIdentity';

type RunCore = Pick<ChatHubCore, 'turns' | 'retainedTurns' | 'retentionMs' | 'subscribers' | 'backgroundSubscribers' | 'activeSessions'
  | 'cancelledTurnIds' | 'cancelRequestedAt' | 'cancelTimers' | 'shuttingDown' | 'persistence' | 'turnFinalizedListeners'
  | 'pageManifestBuilder' | 'memoryInjector' | 'instructionsInjector' | 'delegationInjector'
  | 'prepareModelTurn' | 'noteMaybeFree' | 'forgetInjectedMemory' | 'persistError'>;

/** The runtime reported a non-empty branch overview (set_branch_overview), so the turn need not derive one. */
function reportsBranchOverview(ev: NormalizedEvent): boolean {
  if (ev.kind !== "host_event" || ev.type !== "branch_overview") return false;
  const product = decodeMichiHostEvent(ev);
  return product?.type === "branch_overview" && product.payload.overview.trim().length > 0;
}

/** What a turn stops with on a runtime_error event; ReportedRuntimeError keeps its code. */
function runtimeEventError(ev: Extract<NormalizedEvent, { kind: "runtime_error" }>): Error {
  return ev.recoveryRequired ? new RuntimeRecoveryRequiredError(ev.error) : new ReportedRuntimeError(ev);
}

export async function runTurn(hub: RunCore, chatId: string, log: TurnLog, session: AgentSession): Promise<void> {
  try {
    // Stop may arrive while the provisional rows are committing, before
    // activeSessions is installed. Preserve that cancellation before send().
    if (hub.cancelledTurnIds.has(log.turnId)) {
      await finishWithDone(hub, chatId, log, 'cancelled');
      return;
    }
    const prepared = prepareModelTurn(hub, chatId, log, session);
    if (prepared !== session) {
      session = await prepared;
      if (hub.turns.get(chatId) !== log) return;
      if (hub.cancelledTurnIds.has(log.turnId)) {
        await finishWithDone(hub, chatId, log, 'cancelled');
        return;
      }
    }
    const pageContext = hub.pageManifestBuilder({
      workspaceId: log.snapshot.workspaceId,
      nodeId: log.nodeId,
      ownerUserId: log.ownerUserId,
      now: Date.now(),
      turnId: log.turnId,
    });
    const bot = prepareBotTurnContext(log);
    const memory = prepareMemory(hub.memoryInjector, session, log);
    const instructions = prepareInstructions(hub.instructionsInjector, session, log);
    const delegation = prepareDelegation(hub.delegationInjector, session, log);
    const instructionsText = instructionsContext(instructions, delegation, bot);
    const uploaded = log.snapshot.userMessage?.metadata?.attachments;
    const input = uploaded?.length && isAssistantNode(log.nodeId)
      ? prepareAssistantAttachments(log.wireText, uploaded, assistantCwd())
      : { text: log.wireText, attachments: uploaded };
    await pumpTurnEvents(hub, chatId, log, session.send(input.text, {
      attachments: input.attachments,
      assistantMessageId: log.assistantId,
      userMessageId: log.snapshot.userMessage?.id,
      ...(instructionsText ? { instructionsContext: instructionsText } : {}),
      ...(memory ? { memoryContext: memory.text } : {}),
      ...(pageContext ? { pageContext } : {}),
      turnId: log.turnId,
      ...(log.humanOrigin ? { humanOrigin: true } : {}),
      ...(log.skill ? { skill: log.skill } : {}),
      ...(log.titleSource ? { titleSource: log.titleSource } : {}),
    }), session, injectedContexts(memory, instructions, delegation, bot));
  } catch (err) {
    await failTurn(hub, chatId, log, err);
  } finally {
    hub.cancelledTurnIds.delete(log.turnId);
    hub.cancelRequestedAt.delete(log.turnId);
    // A timed-out cancellation can finish after the next turn has started.
    // Only the current turn owns chat-scoped timers, sessions and subscribers.
    if (hub.turns.get(chatId) === log) {
      clearCancelTimer(hub, chatId);
      hub.activeSessions.delete(chatId);
      for (const sub of hub.subscribers.get(chatId) ?? []) {
        try {
          sub.close();
        } catch {
          // ignore subscriber teardown failures
        }
      }
    }
    hub.noteMaybeFree(chatId);
    scheduleEvict(hub, chatId, log);
  }
}

export async function runSelfTurn(
  hub: RunCore,
  chatId: string,
  log: TurnLog,
  events: AsyncIterableIterator<NormalizedEvent>,
  session?: AgentSession,
  injected: readonly InjectedTurnContext[] = [],
): Promise<void> {
  try {
    await pumpTurnEvents(hub, chatId, log, events, session, injected);
  } catch (err) {
    await failTurn(hub, chatId, log, err);
  } finally {
    hub.cancelledTurnIds.delete(log.turnId);
    hub.cancelRequestedAt.delete(log.turnId);
    if (hub.turns.get(chatId) === log) {
      clearCancelTimer(hub, chatId);
      if (session) hub.activeSessions.delete(chatId);
    }
    hub.noteMaybeFree(chatId);
    scheduleEvict(hub, chatId, log);
  }
}

/**
 * Folds a turn's runtime events into its log until the turn ends.
 * Stops reading once the log is no longer the chat's active one.
 */
async function pumpTurnEvents(
  hub: RunCore,
  chatId: string,
  log: TurnLog,
  events: AsyncIterable<NormalizedEvent>,
  session: AgentSession | undefined,
  injected: readonly InjectedTurnContext[],
): Promise<void> {
  let branchOverviewPublished = false;
  for await (const ev of events) {
    if (log.status !== 'active' || hub.turns.get(chatId) !== log) break;
    if (log.finalization) { await log.finalization; break; }
    if (reportsBranchOverview(ev)) branchOverviewPublished = true;
    observeTurnTrust({ nodeId: log.nodeId, turnId: log.turnId }, session?.runtimeId, ev);
    if (ev.kind === "runtime_error") throw runtimeEventError(ev);
    if (session && (ev.kind === 'compaction_start' || ev.kind === 'compaction_end')) hub.forgetInjectedMemory(session);
    if (ev.kind === "turn_end") {
      if (!branchOverviewPublished) {
        branchOverviewPublished = publishBranchOverview(hub, chatId, log);
      }
      await finishRuntimeTurn(hub, chatId, log, injected, ev);
      break;
    }
    if (ev.kind === 'file_change' || ev.kind === 'turn_diff') {
      (log.changes ??= new TurnChangeCollector()).add(ev);
      continue;
    }
    const wire = toChatStreamEvent(ev);
    if (wire) append(hub, chatId, log, wire);
  }
  if (log.finalization) await log.finalization;
  if (log.status === 'active' && hub.turns.get(chatId) === log) {
    if (!branchOverviewPublished) publishBranchOverview(hub, chatId, log);
    await finishRuntimeTurn(hub, chatId, log, injected);
  }
}

function finishRuntimeTurn(
  hub: RunCore, chatId: string, log: TurnLog, injected: readonly InjectedTurnContext[],
  end?: Extract<NormalizedEvent, { kind: 'turn_end' }>,
): Promise<void> {
  const reason = end?.stopReason;
  // Disposing a session can close its iterator or report an abort through
  // turn_end. Only the hub knows whether Stop was requested for this turn.
  if (hub.cancelledTurnIds.has(log.turnId)) return finishWithDone(hub, chatId, log, 'cancelled');
  if (hub.shuttingDown && (!end || reason === 'cancel' || reason === 'cancelled' || reason === 'error')) {
    return finishWithError(hub, chatId, log, isAgentRunChatTurn(log.turnId) ? AGENT_RUN_CHAT_RESTARTED : BACKEND_RESTARTED_ERROR);
  }
  const stopReason = end ? reason : 'end_turn';
  if (stopReason !== 'error' && stopReason !== 'cancelled' && stopReason !== 'cancel') {
    for (const context of injected) context.delivered();
  }
  return finishWithDone(hub, chatId, log, stopReason);
}

/** A turn that threw: a Stop's runtime error is a graceful cancellation, unless the runtime needs recovery. */
async function failTurn(hub: RunCore, chatId: string, log: TurnLog, err: unknown): Promise<void> {
  if (hub.cancelledTurnIds.has(log.turnId) && !(err instanceof RuntimeRecoveryRequiredError)) {
    await finishWithDone(hub, chatId, log, 'cancelled');
  } else {
    await finishWithError(hub, chatId, log, err);
  }
}

function publishBranchOverview(hub: Pick<ChatHubCore, 'backgroundSubscribers' | 'subscribers'>, chatId: string, log: TurnLog): boolean {
  const overview = extractBranchOverview(rawAnswer(log));
  if (!overview) return false;
  append(hub, chatId, log, {
    event: CHAT_STREAM_EVENTS.branchOverview,
    data: { overview },
  });
  return true;
}

/**
 * Both user sends and requested turns cross this boundary before sending their
 * prompt. Without a pending selection it returns the session itself, at once.
 */
export function prepareModelTurn(hub: Pick<ChatHubCore, 'prepareModelTurn' | 'turns' | 'activeSessions' | 'subscribers' | 'backgroundSubscribers' | 'cancelledTurnIds'>,
  chatId: string, log: TurnLog, session: AgentSession): AgentSession | Promise<AgentSession> {
  const preparer = hub.prepareModelTurn;
  if (!preparer || !preparer.hasPending(log.nodeId)) return session;
  return (async () => {
    const prepared = await preparer.apply(log.nodeId, session, log.ownerUserId,
      () => hub.turns.get(chatId) === log && log.status === 'active' && !hub.cancelledTurnIds.has(log.turnId));
    if (hub.turns.get(chatId) === log && log.status === 'active') {
      hub.activeSessions.set(chatId, prepared.session);
      if (prepared.warning) append(hub, chatId, log, { event: CHAT_STREAM_EVENTS.warning, data: prepared.warning });
    }
    return prepared.session;
  })();
}
