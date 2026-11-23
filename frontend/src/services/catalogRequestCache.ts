/** Reuse a recent catalog; check again on demand without background polling. */
export const CATALOG_MAX_AGE_MS = 60_000;

export function createCatalogRequestCache<T>(canCache: (value: T) => boolean = () => true) {
  const snapshots = new Map<string, { value: T; loadedAt: number }>();
  const requests = new Map<string, Promise<T>>();
  return {
    peek(key: string): T | undefined { return snapshots.get(key)?.value; },
    restore(key: string, value: T) {
      if (!snapshots.has(key) && canCache(value)) snapshots.set(key, { value, loadedAt: Date.now() });
    },
    load(key: string, fetchCatalog: (refresh: boolean) => Promise<T>, refresh = false, onChange?: (value: T) => void): Promise<T> {
      const pending = requests.get(key);
      if (pending) return pending;
      const snapshot = snapshots.get(key);
      if (!refresh && snapshot && Date.now() - snapshot.loadedAt < CATALOG_MAX_AGE_MS) {
        return Promise.resolve(snapshot.value);
      }
      const request = fetchCatalog(refresh || !!snapshot).then((value) => {
        if (canCache(value)) {
          const previous = snapshots.get(key)?.value;
          const next = previous !== undefined && JSON.stringify(previous) === JSON.stringify(value) ? previous : value;
          snapshots.set(key, { value: next, loadedAt: Date.now() });
          if (next !== previous) onChange?.(next);
          return next;
        }
        return value;
      }).finally(() => {
        if (requests.get(key) === request) requests.delete(key);
      });
      requests.set(key, request);
      return request;
    },
  };
}
