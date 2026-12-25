import { useSyncExternalStore } from 'react';

/** ⌘K's "New scheduled job": kept until the Scheduled page takes it, so it may be asked before the page mounts. */
let newJobRequested = false;
const newJobListeners = new Set<() => void>();

function setNewJobRequested(next: boolean): void {
  if (newJobRequested === next) return;
  newJobRequested = next;
  for (const listener of newJobListeners) listener();
}

/** Ask the Scheduled page to open its New job form. */
export function requestNewScheduledJob(): void { setNewJobRequested(true); }

/** The page takes the request once: true when one was waiting. */
export function takeNewScheduledJobRequest(): boolean {
  const waiting = newJobRequested;
  setNewJobRequested(false);
  return waiting;
}

export function useNewScheduledJobRequest(): boolean {
  return useSyncExternalStore((listener) => {
    newJobListeners.add(listener);
    return () => { newJobListeners.delete(listener); };
  }, () => newJobRequested, () => false);
}
