import { useEffect, useRef, useSyncExternalStore } from 'react';
import { fetchThreadLines, ThreadLinesMissing } from '../../../services/api/threadLines';

/** A thread the page shows, and when it was last active: a line is asked for again only once that changes. */
export interface LineTarget { nodeId: string; activeAt: number }

/** What each shown thread's line is: '' once it is known to have none, absent while it is not known. */
export type ThreadLines = ReadonlyMap<string, string>;

/** Rows that come and go while a search is typed ask once it rests. */
const TYPING_DELAY_MS = 200;
/** The threads one request names: a line costs the backend about 2 ms, so a screenful comes first and soon. */
const BATCH = 25;

export interface ThreadLineStore {
  read: () => ThreadLines;
  subscribe: (listener: () => void) => () => void;
  /** The threads on screen, from the top. They take the place of those still waiting to be asked for. */
  ask: (targets: readonly LineTarget[]) => void;
}

/**
 * One workspace's thread lines, held by its page for as long as that is open,
 * so a list that comes back from another tab asks for nothing twice. Asks in
 * small batches, one request at a time, once per thread until its last activity changes. A backend without
 * lines (404) is asked no more, and a request that fails leaves its rows
 * without one; neither is shown or retried. Another workspace has a store of
 * its own, so an answer that arrives late lands where nobody reads it.
 */
export function createThreadLineStore(workspaceId: string): ThreadLineStore {
  const asked = new Map<string, number>();
  const listeners = new Set<() => void>();
  let lines: ThreadLines = new Map();
  let missing = false;
  let waiting: readonly LineTarget[] = [];
  let asking = false;
  const settle = (batch: readonly LineTarget[], answer?: ReadonlyMap<string, string>) => {
    const next = new Map(lines);
    for (const { nodeId, activeAt } of batch) {
      // A newer request is out for this one: its answer counts.
      if (asked.get(nodeId) === activeAt) next.set(nodeId, answer?.get(nodeId) ?? '');
    }
    lines = next;
    listeners.forEach((listener) => listener());
  };
  const askNext = async () => {
    if (asking) return;
    asking = true;
    for (;;) {
      const due = waiting.filter((target) => asked.get(target.nodeId) !== target.activeAt);
      const batch = missing ? due : due.slice(0, BATCH);
      if (batch.length === 0) break;
      for (const { nodeId, activeAt } of batch) asked.set(nodeId, activeAt);
      if (missing) { settle(batch); break; }
      try {
        settle(batch, await fetchThreadLines(workspaceId, batch.map((target) => target.nodeId)));
      } catch (error) {
        if (error instanceof ThreadLinesMissing) missing = true;
        settle(batch);
      }
    }
    asking = false;
  };
  return {
    read: () => lines,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    ask: (targets) => { waiting = targets; void askNext(); },
  };
}

/** The store's lines, after asking it for the threads on screen. */
export function useThreadLines(store: ThreadLineStore, targets: readonly LineTarget[], typing = false): ThreadLines {
  // The targets are a new array on most renders; what they name rarely changes.
  const key = targets.map((target) => `${target.nodeId}:${target.activeAt}`).join('|');
  const latest = useRef(targets);
  latest.current = targets;
  useEffect(() => {
    if (!key) return;
    const timer = typing ? setTimeout(() => store.ask(latest.current), TYPING_DELAY_MS) : undefined;
    if (!typing) store.ask(latest.current);
    // Rows that left the screen before their turn are not asked for.
    return () => { clearTimeout(timer); store.ask([]); };
  }, [store, key, typing]);
  return useSyncExternalStore(store.subscribe, store.read);
}
