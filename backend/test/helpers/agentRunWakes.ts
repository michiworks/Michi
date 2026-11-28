/**
 * The wake path server.ts wires for Agent Runs, for tests: a WakeDispatcher
 * over the test's hub and sessions, the assembly's run_end and run_question
 * sources, and the WatchWakePort the assembly takes (createAgentRunAssembly
 * `wakes`). Pass `port` to the assembly, then `connect(assembly)`, which
 * registers its sources and opens the dispatcher.
 */
import type { AgentRunAssembly } from '../../src/agents/agentRunAssembly';
import type { WatchWakePort } from '../../src/agents/runs/ports';
import type { AgentSession } from '../../src/agents/types';
import type { StartRequestedSelfTurnArgs } from '../../src/agents/chatHub';
import { chatTargetUnavailable } from '../../src/services/chatTarget';
import { getDb } from '../../src/services/db';
import { getNode } from '../../src/services/dbRepository';
import { WakeDispatcher, type WakeDispatcherDeps } from '../../src/services/wakes/wakeDispatcher';
import { WakeSourceRegistry } from '../../src/services/wakes/wakeSources';
import { oweWake, type WakeRecord } from '../../src/services/wakes/wakeStore';

export interface AgentRunWakeHarness {
  dispatcher: WakeDispatcher;
  sources: WakeSourceRegistry;
  port: WatchWakePort;
  /** Wakes that ran out of attempts (notifyUndeliverable). */
  undeliverable: Array<{ wake: WakeRecord; detail: string }>;
  connect(assembly: Pick<AgentRunAssembly, 'wakeSources'>): void;
}

export function agentRunWakeHarness(input: {
  hub: WakeDispatcherDeps['hub'];
  ensureSession: WakeDispatcherDeps['ensureSession'];
  acquireRestoreLock?: WakeDispatcherDeps['acquireRestoreLock'];
  isLiveSession?: (session: AgentSession) => boolean;
  setTimer?: WakeDispatcherDeps['setTimer'];
}): AgentRunWakeHarness {
  const sources = new WakeSourceRegistry();
  const undeliverable: AgentRunWakeHarness['undeliverable'] = [];
  const dispatcher = new WakeDispatcher({
    hub: input.hub,
    ensureSession: input.ensureSession,
    acquireRestoreLock: input.acquireRestoreLock ?? (async () => () => {}),
    isLiveSession: input.isLiveSession ?? (() => true),
    targetUnavailable: (nodeId, workspaceId) => chatTargetUnavailable(getNode(nodeId), workspaceId),
    sources,
    notifyUndeliverable: (wake, detail) => { undeliverable.push({ wake, detail }); },
    ...(input.setTimer ? { setTimer: input.setTimer } : {}),
  });
  return {
    dispatcher,
    sources,
    undeliverable,
    port: {
      schedule: (id) => dispatcher.schedule(id),
      oweQuestion: (question) => oweWake({ ...question, sourceKind: 'run_question' }),
      withdraw: (id, detail) => dispatcher.withdraw(id, detail),
    },
    connect(assembly) {
      sources.register(...assembly.wakeSources());
      dispatcher.open(Date.now());
    },
  };
}

/**
 * A ChatHub for wake deliveries that begins each requested turn at once
 * (writes its turns row, as the begin commit does) and records it; the chat
 * is always free.
 */
export function recordingWakeHub(): WakeDispatcherDeps['hub'] & { started: StartRequestedSelfTurnArgs[] } {
  const started: StartRequestedSelfTurnArgs[] = [];
  const status = (turnId: string) => (getDb().prepare('SELECT status FROM turns WHERE turn_id = ?').get(turnId) as
    { status: 'active' | 'completed' | 'cancelled' | 'error' } | undefined)?.status ?? null;
  return {
    started,
    startRequestedSelfTurn: async (args) => {
      if (status(args.turnId) === null) {
        if (args.shouldStart && !args.shouldStart()) throw new Error(`requested turn ${args.turnId} was withdrawn before it started`);
        started.push(args);
        getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
          VALUES (?, ?, ?, 'completed', 1, 1)`).run(args.turnId, args.nodeId, `self-${args.nodeId}-${args.turnId}`);
        return { turnId: args.turnId, assistantId: `self-${args.nodeId}-${args.turnId}`, existing: false, done: Promise.resolve() };
      }
      return { turnId: args.turnId, assistantId: `self-${args.nodeId}-${args.turnId}`, existing: true, done: Promise.resolve() };
    },
    requestedTurnStatus: status,
    whenFree: async () => 'free',
    isShuttingDown: () => false,
    cancel: () => false,
  };
}
