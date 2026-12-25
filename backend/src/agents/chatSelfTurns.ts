import { clearSessionHandoffReceipt, sessionHandoffReceipt } from '../services/handoffReceipt';
/**
 * Turns nobody typed: a runtime's own (startSelfTurn), a backend-requested
 * continuation under a caller-supplied durable id (startRequestedSelfTurn)
 * and a post Michi writes complete (postSelfMessage). Each waits in the
 * chat's self-turn queue, behind a person's turn.
 */
import { randomUUID } from "node:crypto";
import { applyTurnEvent, CHAT_STREAM_EVENTS, isCheckinNodeId, selfTurnAssistantId, type ChatStreamEvent } from "michi-shared";
import type { NormalizedEvent } from "../services/chatEvents";
import { log as appLog } from "../services/logger";
import { discardBackgroundTurn } from "michi-runtime/internal/core/backgroundTurns";
import { chatNodeOf } from './ownerMapping';
import type {
  PostSelfMessageArgs, PostSelfMessageResult, StartRequestedSelfTurnArgs, StartSelfTurnArgs, StartedRequestedSelfTurn,
} from './chatHubTypes';
import type { ChatHubCore } from './chatHubCore';
import { awaitForeground, yieldToPeople } from './chatHubAdmission';
import { append, broadcast, createTurnLog, logInfo, scheduleEvict, stamp, type TurnLog } from './chatTurnLog';
import { withCompletionFacts } from './chatTurnPersistence';
import { injectedContexts, instructionsContext, prepareDelegation, prepareInstructions, prepareMemory } from './chatTurnContext';
import {
  assertPostIdentity, assertRequestedTurnAllowed, assertRequestedTurnIdentity, assertTurnCanStart, preparePost, TurnGuardError, type PreparedPost,
} from './chatTurnGuards';
import { prepareModelTurn, runSelfTurn } from './chatTurnRun';
import { prepareBotTurnContext } from './botTurnPort';
import { AgentRunChatSession } from './runs/agentRunChatSession';

type SelfTurnCore = ChatHubCore;

export function startSelfTurn(hub: SelfTurnCore, args: StartSelfTurnArgs): void {
  hub.pendingSelfTurns.add(args.chatId);
  // The runtime already runs this turn: no person's send passes the queue
  // while it waits there (yieldToPeople), so a queue holding for one goes on.
  hub.queuedRuntimeSelfTurns.set(args.chatId, (hub.queuedRuntimeSelfTurns.get(args.chatId) ?? 0) + 1);
  hub.personGates.get(args.chatId)?.();
  const previous = hub.selfTurnQueues.get(args.chatId) ?? Promise.resolve();
  const queued = previous
    .catch(() => {})
    .then(async () => {
      // A Claude idle callback can race a user submission. Let the user
      // turn finish before consuming the self-turn iterator, so its log is
      // never overwritten and the two turn histories remain serial.
      const activeForeground = hub.activeTurnCompletions.get(args.chatId);
      if (activeForeground) await awaitForeground(hub, args.chatId, activeForeground);
      await beginSelfTurn(hub, args);
    })
    .catch(async (err) => {
      // Claude's idle pump has already claimed the first runtime frame and
      // waits for this iterator to finish. If durable setup fails (for
      // example the node was deleted), drain the claimed turn so the pump's
      // single EventQueue waiter and runtime mutex are always released.
      // A runtime that can stop its turn does so first: nobody will see
      // it, so nothing it asks for (approvals) could be answered.
      await discardBackgroundTurn(args);
      appLog.warn('chat', 'self turn discarded before durable begin', {
        nodeId: args.nodeId,
        errorClass: err instanceof Error ? err.name : 'Error',
        error: err instanceof Error ? err.message : String(err),
      });
    })
    .finally(() => {
      const left = (hub.queuedRuntimeSelfTurns.get(args.chatId) ?? 1) - 1;
      if (left > 0) hub.queuedRuntimeSelfTurns.set(args.chatId, left);
      else hub.queuedRuntimeSelfTurns.delete(args.chatId);
    });
  hub.selfTurnQueues.set(args.chatId, queued);
  releaseSelfTurnQueueWhenSettled(hub, args.chatId, queued);
}

/** Once the chat's last queued self turn settles, the chat has none pending. */
function releaseSelfTurnQueueWhenSettled(hub: SelfTurnCore, chatId: string, queued: Promise<void>): void {
  const release = () => {
    if (hub.selfTurnQueues.get(chatId) === queued) {
      hub.selfTurnQueues.delete(chatId);
      hub.pendingSelfTurns.delete(chatId);
      hub.noteMaybeFree(chatId);
    }
  };
  void queued.then(release, release);
}

export async function startRequestedSelfTurn(hub: SelfTurnCore, args: StartRequestedSelfTurnArgs): Promise<StartedRequestedSelfTurn> {
  assertRequestedTurnAllowed(hub, args);
  const durable = hub.lookupDurableTurn(args.turnId);
  if (durable) {
    assertRequestedTurnIdentity(durable, args);
    if (durable.status !== 'active') {
      return { turnId: durable.turnId, assistantId: durable.assistantId, done: Promise.resolve(), existing: true };
    }
    const inMemory = hub.turns.get(args.chatId);
    const completion = hub.requestedSelfTurnCompletions.get(args.turnId);
    if (inMemory?.turnId === args.turnId && completion) {
      return { turnId: durable.turnId, assistantId: durable.assistantId, done: completion, existing: true };
    }
  }

  hub.pendingSelfTurns.add(args.chatId);
  // Queued now, this turn will prompt the session: a turn the runtime
  // starts on its own meanwhile must give way rather than queue behind it
  // (its prompt would then wait for that turn). See startTurn.
  const releaseClaim = args.session.claimTurn?.();
  const previous = hub.selfTurnQueues.get(args.chatId) ?? Promise.resolve();
  let started!: StartedRequestedSelfTurn;
  const began = new Promise<void>((resolve, reject) => {
    const queued = previous
      .catch(() => {})
      .then(async () => {
        // An idle compaction holds the session's turn lock: prompting it now
        // would run beside the compaction (people are held by isBusy). Then a
        // person's turn running or waiting here goes first (notePersonWaiting),
        // and a compaction begun meanwhile ends first too.
        for (;;) {
          const compacting = hub.idleCompactions.get(args.chatId);
          if (compacting) {
            await compacting;
            continue;
          }
          await yieldToPeople(hub, args.chatId, args.turnId);
          if (!hub.idleCompactions.has(args.chatId)) break;
        }
        await runRequestedSelfTurn(hub, args, (value) => { started = value; resolve(); });
      })
      .finally(() => releaseClaim?.())
      .catch((error) => {
        reject(error);
      });
    hub.selfTurnQueues.set(args.chatId, queued);
    releaseSelfTurnQueueWhenSettled(hub, args.chatId, queued);
  });
  await began;
  return started;
}

export async function postSelfMessage(hub: SelfTurnCore, args: PostSelfMessageArgs): Promise<PostSelfMessageResult> {
  const prepared = preparePost(hub, args);
  const durable = hub.lookupDurableTurn(args.turnId);
  if (durable) {
    assertPostIdentity(durable, args, prepared.messageId);
    return 'existing';
  }
  hub.pendingSelfTurns.add(args.chatId);
  const previous = hub.selfTurnQueues.get(args.chatId) ?? Promise.resolve();
  const posting = previous
    .catch(() => {})
    .then(async () => {
      const activeForeground = hub.activeTurnCompletions.get(args.chatId);
      if (activeForeground) await awaitForeground(hub, args.chatId, activeForeground);
      return commitPost(hub, args, prepared);
    });
  const queued = posting.then(() => {}, () => {});
  hub.selfTurnQueues.set(args.chatId, queued);
  void queued.then(() => {
    if (hub.selfTurnQueues.get(args.chatId) === queued) {
      hub.selfTurnQueues.delete(args.chatId);
      hub.pendingSelfTurns.delete(args.chatId);
      hub.noteMaybeFree(args.chatId);
    }
  });
  return posting;
}

/** postSelfMessage once its queue position is reached: write, then show. */
async function commitPost(hub: SelfTurnCore, args: PostSelfMessageArgs, prepared: PreparedPost): Promise<PostSelfMessageResult> {
  const raced = hub.lookupDurableTurn(args.turnId);
  if (raced) {
    assertPostIdentity(raced, args, prepared.messageId);
    return 'existing';
  }
  if (args.shouldPost && !args.shouldPost()) return 'withdrawn';
  const write = hub.persistence.beginAndFinalize;
  if (!write) throw new Error('this hub cannot post: its persistence has no beginAndFinalize');
  const log = createTurnLog(hub, {
    chatId: args.chatId,
    turnId: args.turnId,
    assistantId: prepared.messageId,
    nodeId: args.nodeId,
    wireText: '',
    displayText: '',
    selfInitiated: true,
    ownerUserId: args.ownerUserId ?? null,
  });
  if (prepared.metadata) {
    log.snapshot = { ...log.snapshot, assistantMessage: { ...log.snapshot.assistantMessage, metadata: prepared.metadata } };
  }
  const companionPost = prepared.metadata?.companionPost;
  const { followUps } = prepared;
  const frames = [
    {
      event: CHAT_STREAM_EVENTS.turnStart,
      data: {
        turnId: args.turnId,
        assistantId: prepared.messageId,
        nodeId: args.nodeId,
        userText: '',
        selfInitiated: true,
        startedAt: log.snapshot.startedAt,
        ...(companionPost ? { assistantMetadata: { companionPost } } : {}),
      },
    },
    // The visible text only: a window reads a title, branch overview or chips from what it streamed.
    { event: CHAT_STREAM_EVENTS.chunk, data: { text: prepared.text } },
    ...(followUps.length ? [{ event: CHAT_STREAM_EVENTS.followUps, data: { followUps } }] : []),
    { event: CHAT_STREAM_EVENTS.done, data: { stopReason: 'end_turn', persisted: true, completedAt: Date.now() } },
  ] as ChatStreamEvent[];
  for (const frame of frames) {
    const stamped = stamp(log, frame);
    log.snapshot = applyTurnEvent(log.snapshot, stamped.ev);
    log.events.push(stamped);
  }
  // Only the chips project onto the conversation: a post never names it
  // or journals its branch overview (its streamed text carries neither).
  const chips = log.snapshot.nodeMetadata.followUps;
  log.snapshot = { ...log.snapshot, nodeMetadata: chips !== undefined ? { followUps: chips } : {} };
  if (prepared.untrusted) {
    // The post's own record only: its text never reaches the conversation's native session (§2.8 T2), so the
    // session's later turns carry nothing from it (w4-fix D25); a turn that reads or replies to it records that itself.
    hub.recordUntrusted({ nodeId: args.nodeId, turnId: args.turnId }, {
      tool: prepared.untrusted.tool,
      runtimeId: prepared.untrusted.runtimeId ?? 'michi',
      ...(prepared.untrusted.detail ? { detail: prepared.untrusted.detail } : {}),
    }, { carry: false });
  }
  const outcome = await write(log.snapshot);
  if (outcome === 'existing') return 'existing';
  // Its `done` carries the node's committed completion facts, as persistDone's does: a post adds
  // none (coreBeginAndFinalizeTurn), and a window without them would count the post itself.
  log.events = log.events.map((entry) => withCompletionFacts(hub.persistence, entry, args.nodeId));
  log.status = 'ended';
  hub.turns.set(args.chatId, log);
  logInfo('post committed', log, { chars: prepared.text.length });
  for (const { ev } of log.events) broadcast(hub, args.chatId, log, ev);
  scheduleEvict(hub, args.chatId, log);
  return 'posted';
}

/** The body of a requested self-turn once its queue position is reached. */
async function runRequestedSelfTurn(
  hub: SelfTurnCore,
  args: StartRequestedSelfTurnArgs,
  onStarted: (started: StartedRequestedSelfTurn) => void,
): Promise<void> {
  const existing = hub.lookupDurableTurn(args.turnId);
  if (existing) {
    assertRequestedTurnIdentity(existing, args);
    // A start of the same id queued before the first one began (both passed
    // startRequestedSelfTurn's check): that turn ran, and is not run again.
    if (existing.status !== 'active') {
      onStarted({ turnId: args.turnId, assistantId: existing.assistantId, done: Promise.resolve(), existing: true });
      return;
    }
  } else if (args.shouldStart && !args.shouldStart()) {
    throw new Error(`requested turn ${args.turnId} was withdrawn before it started`);
  }
  if (!existing) assertTurnCanStart(hub.shuttingDown);
  const assistantId = existing?.assistantId ?? selfTurnAssistantId(args.nodeId, args.turnId);
  const displayText = args.displayText ?? '';
  const keepUserMessage = displayText.length > 0;
  const handoffReceipt = keepUserMessage ? sessionHandoffReceipt(args.session) : undefined;
  const userMetadata = handoffReceipt ? { ...args.userMetadata, handoffReceipt } : args.userMetadata;
  const log = createTurnLog(hub, {
    chatId: args.chatId,
    turnId: args.turnId,
    assistantId,
    nodeId: args.nodeId,
    wireText: args.text,
    displayText,
    userMetadata: keepUserMessage ? userMetadata : undefined,
    selfInitiated: true,
    keepUserMessage,
    ownerUserId: args.ownerUserId ?? null,
    maintenance: !!args.maintenanceContext,
  });
  log.runtimeId = args.session.runtimeId;
  if (args.private === true || isCheckinNodeId(args.nodeId)) log.private = true;
  await hub.persistence.begin(log.snapshot);
  if (handoffReceipt) clearSessionHandoffReceipt(args.session);
  hub.turns.set(args.chatId, log);
  hub.activeSessions.set(args.chatId, args.session);
  append(hub, args.chatId, log, {
    event: CHAT_STREAM_EVENTS.turnStart,
    data: {
      turnId: args.turnId,
      assistantId,
      nodeId: args.nodeId,
      userText: displayText,
      selfInitiated: true,
      startedAt: log.snapshot.startedAt,
      ...(keepUserMessage && userMetadata ? { userMetadata } : {}),
    },
  } as ChatStreamEvent, false);
  const cancelledTurnIds = hub.cancelledTurnIds;
  const idleCompactions = hub.idleCompactions;
  const injected: ReturnType<typeof injectedContexts>[number][] = [];
  const events = (async function* (): AsyncIterableIterator<NormalizedEvent> {
    // An idle compaction can start while begin() commits (the chat had no
    // active session yet): prompting now would run beside it. None can start
    // once the session is active, so one wait suffices.
    const compacting = idleCompactions.get(args.chatId);
    if (compacting) await compacting;
    // Stop can reserve this id while begin() commits, or arrive from
    // a synchronous turn_start subscriber. Never dispatch that work.
    if (cancelledTurnIds.has(log.turnId)) {
      yield { kind: 'turn_end', stopReason: 'cancelled' };
      return;
    }
    if (args.session instanceof AgentRunChatSession) {
      yield* args.session.send('');
      return;
    }
    const prepared = prepareModelTurn(hub, args.chatId, log, args.session);
    if (prepared !== args.session) {
      args.session = await prepared;
      if (cancelledTurnIds.has(log.turnId) || hub.turns.get(args.chatId) !== log) {
        yield { kind: 'turn_end', stopReason: 'cancelled' };
        return;
      }
    }
    // An Agent Run wake keeps its prompt as a message only so Resume can carry
    // it on (DurableMessageMetadata.agentRunWake); it sends what it sent while
    // it stored none, without the page manifest.
    const pageContext = keepUserMessage && !args.maintenanceContext && !args.userMetadata?.agentRunWake ? hub.pageManifestBuilder({
      workspaceId: log.snapshot.workspaceId, nodeId: log.nodeId, ownerUserId: log.ownerUserId,
      now: Date.now(), turnId: log.turnId,
    }) : '';
    // Pages maintenance gets no Michi Memory; a turn whose caller brings its
    // own (a check-in's) sends that; every other requested turn runs in an
    // ordinary chat.
    const bot = prepareBotTurnContext(log);
    const memory = args.maintenanceContext || args.memoryContext !== undefined ? null : prepareMemory(hub.memoryInjector, args.session, log);
    const memoryContext = args.maintenanceContext ? null : args.memoryContext ?? memory?.text ?? null;
    const instructions = args.maintenanceContext ? null : prepareInstructions(hub.instructionsInjector, args.session, log);
    const delegation = args.maintenanceContext ? null : prepareDelegation(hub.delegationInjector, args.session, log);
    const instructionsText = instructionsContext(instructions, delegation, bot);
    injected.push(...injectedContexts(memory, instructions, delegation, bot));
    yield* args.session.send(args.text, {
      assistantMessageId: assistantId,
      ...(log.snapshot.userMessage?.id ? { userMessageId: log.snapshot.userMessage.id } : {}),
      ...(args.userMetadata?.attachments?.length ? { attachments: args.userMetadata.attachments } : {}),
      ...(instructionsText ? { instructionsContext: instructionsText } : {}),
      ...(memoryContext ? { memoryContext } : {}),
      ...(pageContext ? { pageContext } : {}),
      ...(args.maintenanceContext ? { maintenanceContext: args.maintenanceContext } : {}),
      turnId: log.turnId,
    });
  })();
  const done = runSelfTurn(hub, args.chatId, log, events, args.session, injected);
  hub.requestedSelfTurnCompletions.set(args.turnId, done);
  void done.then(
    () => hub.requestedSelfTurnCompletions.delete(args.turnId),
    () => hub.requestedSelfTurnCompletions.delete(args.turnId),
  );
  onStarted({ turnId: args.turnId, assistantId, done, existing: !!existing });
  await awaitSelfTurn(log, done);
}

/**
 * Waits for a self-turn's runSelfTurn promise, or for the cancel timeout to
 * force-finish its log: a stuck runtime iterator can leave that promise
 * pending for good, and the chat's self-turn queue behind it must settle.
 */
async function awaitSelfTurn(log: TurnLog, done: Promise<void>): Promise<void> {
  const released = new Promise<void>((resolve) => { log.releaseSelfTurnQueue = resolve; });
  try {
    await Promise.race([done, released]);
  } finally {
    log.releaseSelfTurnQueue = undefined;
  }
}

async function beginSelfTurn(hub: SelfTurnCore, args: StartSelfTurnArgs): Promise<void> {
  assertTurnCanStart(hub.shuttingDown);
  // A turn the runtime starts on its own in a check-in's session would run
  // unrequested and unwatched: startSelfTurn stops and drains it instead.
  if (isCheckinNodeId(args.nodeId)) {
    throw new TurnGuardError('checkin_node', `check-in node ${args.nodeId} takes no turns the runtime starts on its own`);
  }
  if (args.session && (
    args.session.id !== args.chatId
    || chatNodeOf(args.session.owner) !== args.nodeId
  )) {
    throw new Error('self turn runtime does not match its chat node owner');
  }
  const turnId = randomUUID();
  const assistantId = selfTurnAssistantId(args.nodeId, turnId);
  const log = createTurnLog(hub, {
    chatId: args.chatId,
    turnId,
    assistantId,
    nodeId: args.nodeId,
    wireText: '',
    displayText: '',
    selfInitiated: true,
    ownerUserId: args.ownerUserId ?? null,
  });
  if (args.cancel) log.selfCancel = args.cancel;
  log.runtimeId = args.session?.runtimeId ?? null;
  const persistStartedAt = Date.now();
  await hub.persistence.begin(log.snapshot);
  logInfo('self turn begin committed', log, { durationMs: Date.now() - persistStartedAt });
  hub.turns.set(args.chatId, log);
  if (args.session) hub.activeSessions.set(args.chatId, args.session);
  append(hub, args.chatId, log, {
    event: CHAT_STREAM_EVENTS.turnStart,
    data: {
      turnId,
      assistantId,
      nodeId: args.nodeId,
      userText: '',
      selfInitiated: true,
      startedAt: log.snapshot.startedAt,
    },
  } as ChatStreamEvent, false);
  await awaitSelfTurn(log, runSelfTurn(hub, args.chatId, log, args.events, args.session));
}
