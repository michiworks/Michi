/**
 * The end wake of script workflow runs as server.ts wires it, for tests: the
 * workflow_end source and port (services/workflows/endWake.ts) over the
 * test's service, and a WakeDispatcher whose hub begins each requested turn
 * at once (recordingWakeHub) and records it. Pass `port` to the service as
 * its endWake.
 */
import type { AgentSession } from '../../src/agents/types';
import type { ChatTargetUnavailable } from '../../src/services/chatTarget';
import type { TurnRef } from '../../src/services/turnTrust';
import { WakeDispatcher } from '../../src/services/wakes/wakeDispatcher';
import { WakeSourceRegistry } from '../../src/services/wakes/wakeSources';
import { createScriptRunEndWake, type ScriptRunEndWakePort } from '../../src/services/workflows/endWake';
import type { ScriptWorkflowService } from '../../src/services/workflows/service';
import { recordingWakeHub } from './agentRunWakes';

export function scriptRunEndWakeHarness(service: () => ScriptWorkflowService, opts: {
  unavailable?: () => ChatTargetUnavailable | null;
  /** The boot gate's time; false leaves the dispatcher closed (schedule() only records the id). */
  openAt?: number | false;
  sessionId?: string;
  /** The hub deliveries start their turns on; recordingWakeHub by default. */
  hub?: ReturnType<typeof recordingWakeHub>;
} = {}): {
  port: ScriptRunEndWakePort;
  dispatcher: WakeDispatcher;
  hub: ReturnType<typeof recordingWakeHub>;
  carried: Array<[TurnRef, TurnRef, string]>;
} {
  const hub = opts.hub ?? recordingWakeHub();
  const carried: Array<[TurnRef, TurnRef, string]> = [];
  const sources = new WakeSourceRegistry();
  const dispatcher = new WakeDispatcher({
    hub,
    ensureSession: async ({ nodeId }) => ({ id: opts.sessionId ?? nodeId, runtimeId: 'claude' }) as unknown as AgentSession,
    acquireRestoreLock: async () => () => {},
    isLiveSession: () => true,
    targetUnavailable: () => null,
    sources,
    notifyUndeliverable: () => {},
    setTimer: () => () => {},
  });
  const endWake = createScriptRunEndWake({
    unavailable: () => opts.unavailable?.() ?? null,
    effects: (runId) => service().effects.list(runId),
    carryTrust: (from, to, runtimeId) => { carried.push([from, to, runtimeId]); },
    titleOf: () => 'The caller',
    storedRun: (ownerUserId, runId) => service().store.get(ownerUserId, runId),
    schedule: (id) => dispatcher.schedule(id),
    withdraw: (sourceRef, detail) => dispatcher.withdrawSource('workflow_end', sourceRef, detail),
  });
  sources.register(endWake.source);
  if (opts.openAt !== false) dispatcher.open(opts.openAt ?? 0);
  return { port: endWake.port, dispatcher, hub, carried };
}
