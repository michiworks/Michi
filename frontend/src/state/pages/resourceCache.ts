import { useSyncExternalStore } from 'react';
import { startVisiblePoll } from '../visiblePoll';

export type ResourceStatus = 'loading' | 'ready' | 'error';

export interface ResourceSnapshot<T> {
  data: T | null;
  status: ResourceStatus;
  error: string | null;
  stale: boolean;
}

interface Entry<T> {
  snapshot: ResourceSnapshot<T>;
  generation: number;
  listeners: Set<() => void>;
  pending: { controller: AbortController; promise: Promise<void>; version?: unknown } | null;
}

const entries = new Map<string, Entry<unknown>>();

function entry<T>(key: string): Entry<T> {
  let current = entries.get(key) as Entry<T> | undefined;
  if (!current) {
    current = {
      snapshot: { data: null, status: 'loading', error: null, stale: false },
      generation: 0,
      listeners: new Set(),
      pending: null,
    };
    entries.set(key, current as Entry<unknown>);
  }
  return current;
}

export function resourceKey(...parts: Array<string | null | undefined>): string {
  return parts.map((part) => encodeURIComponent(part ?? '')).join('|');
}

export function readResource<T>(key: string): ResourceSnapshot<T> {
  return entry<T>(key).snapshot;
}

export function subscribeResource(key: string, listener: () => void): () => void {
  const current = entry(key);
  current.listeners.add(listener);
  return () => current.listeners.delete(listener);
}

export function useResource<T>(key: string): ResourceSnapshot<T> {
  return useSyncExternalStore(
    (listener) => subscribeResource(key, listener),
    () => readResource<T>(key),
    () => readResource<T>(key),
  );
}

export function startResourceRead(key: string): number {
  return beginResourceRead(entry(key), null);
}

/** Whether loadResource still owns a read for this key. */
export function isResourceReadInFlight(key: string): boolean {
  return entry(key).pending !== null;
}

function beginResourceRead<T>(current: Entry<T>, pending: Entry<T>['pending']): number {
  current.pending?.controller.abort();
  current.pending = pending;
  current.generation += 1;
  publish(current, {
    ...current.snapshot,
    status: current.snapshot.data === null ? 'loading' : 'ready',
    error: null,
    // A request in flight is not evidence that the retained snapshot is stale.
    // Keep confirmed data usable until a refresh actually fails or a scoped
    // invalidation says that its underlying resource changed.
    stale: current.snapshot.data === null ? false : current.snapshot.stale,
  });
  return current.generation;
}

export function commitResourceRead<T>(key: string, generation: number, data: T): boolean {
  const current = entry<T>(key);
  if (current.generation !== generation) return false;
  current.pending = null;
  publish(current, { data, status: 'ready', error: null, stale: false });
  return true;
}

export function retainResource(key: string, generation: number): boolean {
  const current = entry(key);
  if (current.generation !== generation) return false;
  current.pending = null;
  publish(current, { ...current.snapshot, status: current.snapshot.data === null ? 'error' : 'ready', error: null, stale: false });
  return true;
}

export function failResourceRead(key: string, generation: number, error: unknown): boolean {
  const current = entry(key);
  if (current.generation !== generation) return false;
  current.pending = null;
  const message = error instanceof Error ? error.message : 'Could not load this resource';
  publish(current, {
    data: current.snapshot.data,
    status: current.snapshot.data === null ? 'error' : 'ready',
    error: message,
    stale: current.snapshot.data !== null,
  });
  return true;
}

/**
 * Reads `load` into `key`: a read started later wins, and a failed read
 * keeps the last data, marked stale. A read aborted through `signal` changes
 * nothing. Shared readers can join an in-flight read of the same version.
 * Poll holders own the request: the last holder leaving aborts it.
 */
export function loadResource<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
  { dedupe = false, version }: { dedupe?: boolean; version?: unknown } = {},
): Promise<void> {
  const current = entry<T>(key);
  if (dedupe && current.pending && current.pending.version === version) return current.pending.promise;
  const controller = new AbortController();
  const pending = { controller, version, promise: Promise.resolve() };
  const generation = beginResourceRead(current, pending);
  const abort = () => {
    controller.abort();
    if (current.pending === pending) {
      current.pending = null;
      current.generation += 1;
    }
  };
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  pending.promise = load(controller.signal).then(
    (data) => { if (!controller.signal.aborted) commitResourceRead(key, generation, data); },
    (error: unknown) => { if (!controller.signal.aborted) failResourceRead(key, generation, error); },
  ).finally(() => { signal?.removeEventListener('abort', abort); });
  return pending.promise;
}

export function writeResource<T>(key: string, data: T): void {
  const current = entry<T>(key);
  current.pending?.controller.abort();
  current.pending = null;
  current.generation += 1;
  publish(current, { data, status: 'ready', error: null, stale: false });
}

function publish<T>(current: Entry<T>, snapshot: ResourceSnapshot<T>): void {
  const prev = current.snapshot;
  if (prev.data === snapshot.data && prev.status === snapshot.status && prev.error === snapshot.error && prev.stale === snapshot.stale) return;
  current.snapshot = snapshot;
  for (const listener of current.listeners) listener();
}

const pollers = new Map<string, { holders: Array<() => void>; stop: () => void }>();

/**
 * @testonly Forgets every read and poll, for a test file whose tests read the
 * same key straight from this cache. It does not reset cachedRead's in-flight
 * reads or pageDirectory, so it is not a global between-tests reset.
 */
export function resetResourcesForTests(): void {
  for (const poller of pollers.values()) poller.stop();
  for (const current of entries.values()) current.pending?.controller.abort();
  pollers.clear();
  entries.clear();
}

/**
 * One visible-tab poll and focus refresh per key, however many readers mount
 * it; callers can join mount and page-event reads through loadResource. The poll runs
 * the newest reader.
 */
export function pollResource(key: string, intervalMs: number, refresh: () => void): () => void {
  let poller = pollers.get(key);
  if (!poller) {
    const holders: Array<() => void> = [];
    const run = () => {
      holders[holders.length - 1]?.();
    };
    poller = { holders, stop: startVisiblePoll(run, { intervalMs }) };
    pollers.set(key, poller);
  }
  const owned = poller;
  const holder = refresh;
  owned.holders.push(holder);
  return () => {
    const index = owned.holders.indexOf(holder);
    if (index >= 0) owned.holders.splice(index, 1);
    if (owned.holders.length === 0 && pollers.get(key) === owned) {
      owned.stop();
      pollers.delete(key);
      const current = entry(key);
      if (current.pending) {
        current.pending.controller.abort();
        current.pending = null;
        current.generation += 1;
      }
    }
  };
}
