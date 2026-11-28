/**
 * The send_to_thread reply wake as server.ts wires it, for tests: a
 * WakeDispatcher with the thread_reply source (services/wakes/
 * threadReplyWakeSource.ts) over the test's hub and sessions, and the
 * scheduleWake dep the tool takes (ThreadMessagingDeps.scheduleWake).
 * Retry timers are recorded, not armed: runTimers() fires them.
 */
import type { AgentSession } from '../../src/agents/types';
import { chatTargetUnavailable } from '../../src/services/chatTarget';
import { getNode } from '../../src/services/dbRepository';
import { createThreadReplyWakeSource } from '../../src/services/wakes/threadReplyWakeSource';
import { WakeDispatcher, type WakeDispatcherDeps } from '../../src/services/wakes/wakeDispatcher';
import { WakeSourceRegistry } from '../../src/services/wakes/wakeSources';
import type { WakeRecord } from '../../src/services/wakes/wakeStore';

export interface ThreadReplyWakeHarness {
  dispatcher: WakeDispatcher;
  scheduleWake: (id: string) => void;
  /** Retry timers armed so far and not yet run, with their delays. */
  timers: Array<{ ms: number; run: () => void }>;
  /** Runs the armed timers (each once). */
  runTimers(): void;
  /** Wakes that ran out of attempts (notifyUndeliverable). */
  undeliverable: Array<{ wake: WakeRecord; detail: string }>;
}

export function threadReplyWakeHarness(input: {
  hub: WakeDispatcherDeps['hub'];
  ensureSession: WakeDispatcherDeps['ensureSession'];
  acquireRestoreLock?: WakeDispatcherDeps['acquireRestoreLock'];
  isLiveSession?: (session: AgentSession) => boolean;
  /** The boot gate's time; false leaves the dispatcher closed. 0 by default: nothing earlier is listed. */
  openAt?: number | false;
}): ThreadReplyWakeHarness {
  const timers: ThreadReplyWakeHarness['timers'] = [];
  const undeliverable: ThreadReplyWakeHarness['undeliverable'] = [];
  const sources = new WakeSourceRegistry();
  sources.register(createThreadReplyWakeSource());
  const dispatcher = new WakeDispatcher({
    hub: input.hub,
    ensureSession: input.ensureSession,
    acquireRestoreLock: input.acquireRestoreLock ?? (async () => () => {}),
    isLiveSession: input.isLiveSession ?? (() => true),
    targetUnavailable: (nodeId, workspaceId) => chatTargetUnavailable(getNode(nodeId), workspaceId),
    sources,
    notifyUndeliverable: (wake, detail) => { undeliverable.push({ wake, detail }); },
    setTimer: (fn, ms) => {
      const timer = { ms, run: fn };
      timers.push(timer);
      return () => {
        const index = timers.indexOf(timer);
        if (index >= 0) timers.splice(index, 1);
      };
    },
  });
  if (input.openAt !== false) dispatcher.open(input.openAt ?? 0);
  return {
    dispatcher,
    scheduleWake: (id) => dispatcher.schedule(id),
    timers,
    runTimers() {
      for (const timer of timers.splice(0)) timer.run();
    },
    undeliverable,
  };
}
