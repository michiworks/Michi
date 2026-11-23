import { runAfterCommit } from '../db';

const listeners = new Set<() => void>();
let queued = false;

/** Best-effort wakeup only. SQL triggers retain changes even without a listener. */
export function notifyHomeSummaryChange(): void {
  if (!listeners.size) return;
  runAfterCommit(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      for (const listener of listeners) listener();
    });
  });
}

export function onHomeSummaryChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
