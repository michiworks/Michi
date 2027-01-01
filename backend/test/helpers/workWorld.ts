/**
 * The Bots' work as server.ts puts it together, on a temporary data.db: the
 * real hub, wake dispatcher and tools, with a scripted agent behind every
 * conversation. It sets up botFixtures() itself: the work ends before its database does.
 */
import { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { WORK_TOOL, type WorkTaskDto } from 'michi-shared';
import { botCallerForSession, runBotTool } from '../../src/agents/botTools';
import { chatHub } from '../../src/agents/chatHub';
import type { HostApprovalRequest, HostApprovalResult } from '../../src/agents/hostApproval';
import { createThreadReplyWakeSource } from '../../src/services/wakes/threadReplyWakeSource';
import { clearAllSessions, registerSession } from '../../src/agents/sessionRegistry';
import type { AgentSession, AgentTurnInput } from '../../src/agents/types';
import { configureThreadMessaging, type ThreadMessagingDeps } from '../../src/agents/threadMessageTool';
import { botModeFeature } from '../../src/services/bots/featureGate';
import { workTasks } from '../../src/services/bots/work/tasks';
import { installWorkTurns } from '../../src/services/bots/work/turns';
import { createWorkWakeSource } from '../../src/services/bots/work/wakes';
import type { NormalizedEvent } from '../../src/services/chatEvents';
import { getDb } from '../../src/services/db';
import { WakeDispatcher } from '../../src/services/wakes/wakeDispatcher';
import { WakeSourceRegistry } from '../../src/services/wakes/wakeSources';
import { botFixtures } from './botFixtures';
import { chatOwner } from './owners';

export interface AgentTurn {
  nodeId: string;
  text: string;
  header: string;
  attachments: unknown;
  turnId: string;
  /** Calls a Bot's tool as this turn; the parsed answer, or the refusal's words as an Error. */
  tool(name: string, args?: Record<string, unknown>): Promise<any>;
  emit(event: NormalizedEvent): void;
  /** Settles when the person or Michi stops the turn. */
  stopped: Promise<void>;
}
/** What the agent does in a turn: its return value is what it says, a throw is a failed turn. */
export type Act = (turn: AgentTurn) => Promise<string | void> | string | void;

export function workWorld() {
  const world = {
    turns: [] as AgentTurn[],
    /** The next turn of a conversation takes the first act left; without one it says "ok" and changes nothing. */
    acts: new Map<string, Act[]>(),
    steered: [] as string[],
    canSteer: true,
    undeliverable: [] as string[],
    dispatcher: null as unknown as WakeDispatcher,
    failSession: false,
    /** Michi will carry a failed turn on by itself. */
    carriesOn: false,
    /** The approval cards shown, and how the person answers the next ones. */
    cards: [] as HostApprovalRequest[],
    answerCard: (async () => ({ approved: true })) as (card: HostApprovalRequest) => Promise<HostApprovalResult>,
    /** An act's own failed assertion, which the turn only sees as an error. */
    broken: [] as unknown[],
    next(nodeId: string, ...acts: Act[]) { world.acts.set(nodeId, [...(world.acts.get(nodeId) ?? []), ...acts]); },
    turnsOf: (nodeId: string) => world.turns.filter(turn => turn.nodeId === nodeId),
    /** Nothing runs and nothing is owed. */
    async quiet() {
      for (let calm = 0, spins = 0; calm < 5; spins++) {
        assert.ok(spins < 3000, 'the work never comes to rest');
        await new Promise(resolve => setTimeout(resolve, 2));
        const busy = getDb().prepare("SELECT (SELECT count(*) FROM turns WHERE status='active')+(SELECT count(*) FROM wakes WHERE state='pending' AND (not_before IS NULL OR not_before<=?)) AS n")
          .get(Date.now()) as { n: number };
        calm = busy.n ? 0 : calm + 1;
      }
      if (world.broken.length) throw world.broken[0];
    },
    async until(ready: () => unknown, what: string) {
      for (let spins = 0; !ready(); spins++) { assert.ok(spins < 3000, `never: ${what}`); await new Promise(resolve => setTimeout(resolve, 2)); }
    },
    /** A person types into a conversation. */
    async type(nodeId: string, text: string) {
      return (await chatHub.startTurn({ chatId: nodeId, nodeId, text, ownerUserId: 'alice', session: session(nodeId) })).done;
    },
    /** A task opened by its Bot, in a turn of its main conversation. */
    async start(args: Record<string, unknown> = {}, ...acts: Act[]): Promise<WorkTaskDto> {
      let id = '';
      world.next('builder-main', async turn => {
        id = (await turn.tool(WORK_TOOL.open, { title: 'Ship it', detail: 'Make it work', ...args })).taskId;
        world.next(workTasks.get('alice', id)!.nodeId!, ...acts);
      });
      await world.type('builder-main', 'Ship it please');
      return workTasks.get('alice', id)!;
    },
    restart() { work.close(); world.dispatcher.stop(); boot(); },
    ensureSession: async (input: { nodeId: string }) => { if (world.failSession) throw new Error('not signed in'); return session(input.nodeId); },
  };

  const sessions = new Map<string, AgentSession>();
  function session(nodeId: string): AgentSession {
    const known = sessions.get(nodeId);
    if (known) return known;
    let stop: () => void = () => {};
    const made = {
      id: nodeId, owner: chatOwner(nodeId), runtimeId: 'codex', runtimeProfileHash: null, currentModelId: null,
      getHistory: () => [], getPendingAssistant: () => undefined,
      cancel() { stop(); },
      async steer(text: string) { if (!world.canSteer) return { accepted: false }; world.steered.push(text); return { accepted: true }; },
      async *send(text: string, input?: AgentTurnInput) {
        const turnId = chatHub.activeTurnIdForNode(nodeId)!, queue: NormalizedEvent[] = [];
        let wake: () => void = () => {}, cancelled = false, calls = 0;
        const stopped = new Promise<void>(resolve => { stop = () => { cancelled = true; resolve(); wake(); }; });
        const turn: AgentTurn = {
          nodeId, text, turnId, stopped, header: input?.instructionsContext ?? '', attachments: (input as { attachments?: unknown } | undefined)?.attachments,
          emit(event) { queue.push(event); wake(); },
          async tool(name, args = {}) {
            const result = await runBotTool(name, botCallerForSession({ nodeId, ownerUserId: 'alice', turnId }), args, {
              toolCallId: `${turnId}-${++calls}`, approve: async card => { world.cards.push(card); return world.answerCard(card); },
            });
            const said = result.content[0]!.text;
            if (result.isError) throw new Error(said);
            try { return JSON.parse(said); } catch { return said; }
          },
        };
        world.turns.push(turn);
        const act = world.acts.get(nodeId)?.shift() ?? (() => 'ok');
        let ended = false, failure: unknown, reply = '';
        const acting = Promise.resolve().then(() => act(turn)).then(said => { reply = said ?? 'ok'; }, error => { failure = error; if (error instanceof assert.AssertionError) world.broken.push(error); }).finally(() => { ended = true; wake(); });
        while (!ended && !cancelled) {
          while (queue.length) yield queue.shift()!;
          if (!ended && !cancelled) await new Promise<void>(resolve => { wake = resolve; });
        }
        while (queue.length) yield queue.shift()!;
        if (cancelled) { yield { kind: 'turn_end', stopReason: 'cancelled' } as NormalizedEvent; return; }
        await acting;
        if (failure) throw failure;
        yield { kind: 'chunk', text: reply } as NormalizedEvent;
        yield { kind: 'turn_end', stopReason: 'end_turn' } as NormalizedEvent;
      },
    } as unknown as AgentSession;
    sessions.set(nodeId, made);
    registerSession(made, 'alice');
    return made;
  }

  let work: ReturnType<typeof installWorkTurns>;
  function boot(): void {
    const sources = new WakeSourceRegistry(), lock = async () => () => {};
    const dispatcher = new WakeDispatcher({
      hub: chatHub, ensureSession: world.ensureSession, acquireRestoreLock: lock, isLiveSession: () => true, targetUnavailable: () => null, sources,
      notifyUndeliverable: (_wake, detail) => { world.undeliverable.push(detail); },
      // Real time for what is due soon; a backoff or a stagger is not waited for.
      setTimer: (fn, ms) => { const timer = setTimeout(fn, Math.min(ms, 5)); return () => clearTimeout(timer); },
    });
    sources.register(createThreadReplyWakeSource());
    sources.register(createWorkWakeSource(id => dispatcher.schedule(id)));
    let ids = 0;
    configureThreadMessaging({
      ensureSession: world.ensureSession, startTurn: args => chatHub.startRequestedSelfTurn(args), acquireRestoreLock: lock,
      newTurnId: () => `sent-${++ids}`, startWaitMs: 200, scheduleWake: (id: string) => dispatcher.schedule(id),
    } as ThreadMessagingDeps);
    work = installWorkTurns({ carriesOn: () => world.carriesOn, sweepMs: 3_600_000 });
    world.dispatcher = dispatcher;
    dispatcher.open(Date.now());
    work.boot();
  }
  afterEach(async () => {
    try { await world.quiet(); }
    finally { work.close(); world.dispatcher.stop(); clearAllSessions(); botModeFeature.apply(null); }
  });
  botFixtures();
  beforeEach(() => {
    world.cards.length = 0; world.answerCard = async () => ({ approved: true });
    world.turns.length = 0; world.acts.clear(); world.steered.length = 0; world.undeliverable.length = 0; world.canSteer = true; world.failSession = false; world.carriesOn = false; world.broken.length = 0;
    sessions.clear();
    botModeFeature.apply({ enableBotMode: true });
    boot();
  });
  return world;
}
