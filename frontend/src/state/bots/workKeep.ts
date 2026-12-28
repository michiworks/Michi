const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const idOf = (value: unknown): string | null => (isRecord(value) && typeof value.id === 'string' ? value.id : null);

/**
 * `next`, with every part that equals its counterpart in `prev` taken from
 * `prev`: a read that changed one task re-renders one task. Rows match by
 * `id`, anything else by place. For plain JSON data only.
 */
export function keep<T>(prev: unknown, next: T): T {
  if (Object.is(prev, next)) return next;
  if (Array.isArray(prev) && Array.isArray(next)) {
    const rows = new Map(prev.flatMap((item) => (idOf(item) === null ? [] : [[idOf(item), item] as const])));
    const kept = next.map((item: unknown, at) => keep(idOf(item) === null ? prev[at] : rows.get(idOf(item)!), item));
    if (kept.length === prev.length && kept.every((item, at) => Object.is(item, prev[at]))) return prev as T;
    return (kept.every((item, at) => Object.is(item, next[at])) ? next : kept) as T;
  }
  if (isRecord(prev) && isRecord(next)) {
    const keys = Object.keys(next);
    const kept = Object.fromEntries(keys.map((key) => [key, keep(prev[key], next[key])]));
    if (keys.length === Object.keys(prev).length && keys.every((key) => key in prev && Object.is(kept[key], prev[key]))) return prev as T;
    return (keys.every((key) => Object.is(kept[key], next[key])) ? next : kept) as T;
  }
  return next;
}
