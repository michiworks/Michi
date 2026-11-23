import { useCallback, useEffect, useRef, useState } from 'react';
import { CATALOG_MAX_AGE_MS } from '../services/catalogRequestCache';

const RETRY_DELAYS_MS = [500, 1_000, 2_000] as const;
interface Options<T> {
  enabled: boolean;
  requestKey: string;
  empty: T;
  load: (refresh: boolean) => Promise<T>;
  complete: (value: T) => boolean;
  errorMessage: string;
  waitHintMs?: number;
  /** Check a loaded catalog's age again whenever this changes (e.g. a picker opens). */
  revalidateKey?: unknown;
  /** Revalidate a loaded catalog, whatever its age, each time the request is enabled again. */
  revalidateOnEnable?: boolean;
  readCached?: () => T | undefined;
}

/** Shared lifecycle only: callers retain their endpoint and completeness semantics. */
export function useCatalogRequest<T>({ enabled, requestKey, empty, load, complete, errorMessage, waitHintMs, readCached, revalidateKey, revalidateOnEnable = false }: Options<T>) {
  const [reloadNonce, setReloadNonce] = useState(0);
  const refreshRequested = useRef(false);
  const loaded = useRef<{ key: string; at: number } | null>(null);
  const wasEnabled = useRef(false);
  const [state, setState] = useState({ key: requestKey, value: empty, loading: enabled, waiting: false, error: null as string | null });
  useEffect(() => {
    if (!enabled) { wasEnabled.current = false; return; }
    const reenabled = !wasEnabled.current;
    wasEnabled.current = true;
    const loadedHere = loaded.current?.key === requestKey;
    const stale = loadedHere && Date.now() - loaded.current!.at >= CATALOG_MAX_AGE_MS;
    const warm = !!readCached && (readCached() !== undefined || loadedHere);
    const refresh = refreshRequested.current || stale || (revalidateOnEnable && (warm || (reenabled && loadedHere)));
    refreshRequested.current = false;
    if (!refresh && (warm || loadedHere)) return;
    if (!warm) loaded.current = null;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    if (!warm) setState((previous) => ({ key: requestKey, value: previous.key === requestKey ? previous.value : empty, loading: true, waiting: false, error: null }));
    const waitTimer = warm || waitHintMs === undefined ? undefined : setTimeout(() => {
      if (!cancelled) setState((previous) => ({ ...previous, waiting: previous.loading }));
    }, waitHintMs);
    const request = async () => {
      try {
        const value = await load(refresh);
        if (cancelled) return;
        const ready = complete(value);
        if (warm && !ready) return;
        loaded.current = ready ? { key: requestKey, at: Date.now() } : null;
        clearTimeout(waitTimer);
        setState((previous) => previous.key === requestKey && previous.value === value && !previous.loading && !previous.error
          ? previous : { key: requestKey, value, loading: false, waiting: false, error: null });
      } catch (error) {
        if (cancelled || warm) return;
        const message = error instanceof Error && error.message ? error.message : errorMessage;
        const delay = RETRY_DELAYS_MS[failures++];
        setState((previous) => ({ key: requestKey, value: previous.key === requestKey ? previous.value : empty, loading: delay !== undefined, waiting: delay !== undefined && previous.waiting, error: delay === undefined ? message : `${message}. Retrying…` }));
        if (delay !== undefined) retryTimer = setTimeout(() => { void request(); }, delay);
        else clearTimeout(waitTimer);
      }
    };
    void request();
    return () => { cancelled = true; clearTimeout(waitTimer); clearTimeout(retryTimer); };
  }, [enabled, requestKey, reloadNonce, load, complete, empty, errorMessage, waitHintMs, readCached, revalidateKey, revalidateOnEnable]);
  const retry = useCallback(() => { refreshRequested.current = true; setReloadNonce((nonce) => nonce + 1); }, []);
  const cached = readCached?.();
  if (cached !== undefined) return { key: requestKey, value: cached, loading: false, waiting: false, error: null, retry };
  const current = state.key === requestKey ? state : { key: requestKey, value: empty, loading: enabled, waiting: false, error: null };
  return { ...current, loading: enabled && current.loading, waiting: enabled && current.waiting, retry };
}
