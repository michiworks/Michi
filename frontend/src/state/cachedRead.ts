import { useCallback, useEffect, useRef } from 'react';
import { loadResource, useResource, type ResourceSnapshot } from './pages/resourceCache';

export type CachedRead<T> = ResourceSnapshot<T> & { refresh: () => Promise<void> };

const NO_KEY = '\u0000cached-read:none';
/** Reads on their way, by key: surfaces mounting the same key share one. */
const inFlight = new Map<string, Promise<void>>();

function readInto<T>(key: string, read: () => Promise<T>, force: boolean): Promise<void> {
  const pending = inFlight.get(key);
  if (pending && !force) return pending;
  const started = loadResource(key, read).finally(() => { if (inFlight.get(key) === started) inFlight.delete(key); });
  inFlight.set(key, started);
  return started;
}

/**
 * A backend read kept in resourceCache for this window, for a surface that
 * would otherwise lose its answer when it unmounts. A remount or reopen
 * shows the last answer at once and reads again behind it (on a remote
 * machine each read is a round trip through the tunnel); a mount joins a read
 * of the same key already on its way, and `refresh` starts a new one. A read
 * started later wins and a failed read keeps the last answer (resourceCache).
 * A read is not cancelled when its surface closes, so its answer is there
 * next time. `key` (resourceKey) names the backend and scope; null reads nothing.
 */
export function useCachedRead<T>(key: string | null, read: () => Promise<T>): CachedRead<T> {
  const readRef = useRef(read);
  useEffect(() => { readRef.current = read; });
  const snapshot = useResource<T>(key ?? NO_KEY);
  const refresh = useCallback(() => (key ? readInto(key, () => readRef.current(), true) : Promise.resolve()), [key]);
  useEffect(() => { if (key) void readInto(key, () => readRef.current(), false); }, [key]);
  return { ...snapshot, refresh };
}
