import { ellipsize } from './text';

/**
 * A workflow's or a step's result kept within `max` characters. Cutting the
 * serialized text keeps only its start (one item of four, say); cutting by
 * structure keeps every key and, where it can, every item: long strings are
 * shortened to one shared length and end in "…", and only when that is not
 * enough do lists keep their first items, followed by an omitted-items
 * marker ("… 12 more"). A result with a report (workflowReportKey) keeps
 * the report whole and cuts the rest around it; a report too long even
 * alone keeps its start, and the rest is left out. Text that is not JSON,
 * or JSON too wide to fit even then, is cut at `max` as before.
 */

/** Strings are not shortened below this before lists lose items. */
const MIN_TEXT = 80;
const MORE = /^… (\d+) more$/;
const OVER = Symbol('over');
/** "report", "finalReport", "final_report". */
const REPORT_KEY = /^report$|[a-z0-9](?:Report|_report)$/;

/**
 * The top-level key of a result object that holds the run's report: a
 * document of more than one line, under a key named for it. The report is
 * what the run's reader wants; the other fields are the work behind it.
 */
export function workflowReportKey(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  return Object.keys(record).find((key) => {
    const item = record[key];
    return REPORT_KEY.test(key) && typeof item === 'string' && item.includes('\n');
  });
}

function omittedItemsMarker(count: number): string {
  return `… ${count} more`;
}

/** The count an omitted-items marker stands for; undefined for any other item. */
export function omittedItemsCount(item: unknown): number | undefined {
  const match = typeof item === 'string' ? MORE.exec(item) : null;
  return match ? Number(match[1]) : undefined;
}

/** A list's items and how many it stands for: a marker it ends with counts for what it left out. */
function listSize(list: readonly unknown[]): { present: number; total: number } {
  const omitted = omittedItemsCount(list[list.length - 1]);
  return omitted === undefined ? { present: list.length, total: list.length } : { present: list.length - 1, total: list.length - 1 + omitted };
}

function measure(value: unknown, out: { longest: number; widest: number }): void {
  if (typeof value === 'string') out.longest = Math.max(out.longest, value.length);
  else if (Array.isArray(value)) {
    out.widest = Math.max(out.widest, listSize(value).present);
    for (const item of value) measure(item, out);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) measure(item, out);
  }
}

/** A top-level field cut at its own length instead of the shared one. */
interface Pinned { key: string; text: number }

/** Compact JSON with strings cut at `text` (`pinned` at its own) and lists at `items`; undefined past `max`. */
function write(value: unknown, text: number, items: number, max: number, pinned?: Pinned): string | undefined {
  const parts: string[] = [];
  let size = 0;
  const push = (part: string) => {
    size += part.length;
    if (size > max) throw OVER;
    parts.push(part);
  };
  const visit = (node: unknown, limit = text): void => {
    if (typeof node === 'string') push(JSON.stringify(node.length > limit ? ellipsize(node, limit) : node));
    else if (Array.isArray(node)) {
      push('[');
      // A list cut before keeps counting what it left out then.
      const { present, total } = listSize(node);
      const kept = Math.min(present, items);
      for (let index = 0; index < kept; index += 1) {
        if (index > 0) push(',');
        // As JSON.stringify writes them in a list.
        visit(node[index] === undefined || typeof node[index] === 'function' ? null : node[index]);
      }
      if (kept < total) push(`${kept > 0 ? ',' : ''}${JSON.stringify(omittedItemsMarker(total - kept))}`);
      push(']');
    } else if (node && typeof node === 'object') {
      push('{');
      let first = true;
      for (const [key, item] of Object.entries(node)) {
        if (item === undefined || typeof item === 'function') continue;
        push(`${first ? '' : ','}${JSON.stringify(key)}:`);
        first = false;
        visit(item, node === value && key === pinned?.key ? pinned.text : text);
      }
      push('}');
    } else push(JSON.stringify(node) ?? 'null');
  };
  try {
    visit(value);
    return parts.join('');
  } catch (error) {
    if (error === OVER) return undefined;
    throw error;
  }
}

/** The largest n in [low, high] for which `fits(n)` holds, given that it holds at `low`. */
function largest(low: number, high: number, fits: (n: number) => boolean): number {
  let lo = low;
  let hi = high;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Strings cut to one shared length, then lists to their first items, to fit `max`; `pinned` keeps its length. */
function fit(value: object, max: number, pinned?: Pinned): string | undefined {
  const size = { longest: 0, widest: 0 };
  measure(pinned ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== pinned.key)) : value, size);
  const { longest, widest } = size;
  const floor = Math.min(MIN_TEXT, longest);
  let items = widest;
  if (write(value, floor, items, max, pinned) === undefined) {
    // Short text alone does not fit: lists keep their first items.
    if (widest <= 1 || write(value, floor, 1, max, pinned) === undefined) return undefined;
    items = largest(1, widest - 1, (n) => write(value, floor, n, max, pinned) !== undefined);
  }
  const text = largest(floor, Math.min(longest, max), (n) => write(value, n, items, max, pinned) !== undefined);
  return write(value, text, items, max, pinned);
}

function byStructure(value: object, max: number): string | undefined {
  const key = workflowReportKey(value);
  if (key === undefined) return fit(value, max);
  const report = (value as Record<string, string>)[key];
  const whole = fit(value, max, { key, text: report.length });
  if (whole !== undefined) return whole;
  const alone = { [key]: report };
  const fits = (n: number) => write(alone, n, 0, max) !== undefined;
  return fits(0) ? write(alone, largest(0, report.length, fits), 0, max) : undefined;
}

function jsonContainer(text: string): object | undefined {
  if (text[0] !== '{' && text[0] !== '[') return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `value` as a JSON value or text, within `max` characters. A value that
 * fits whole keeps its form: indented with `pretty`, compact otherwise;
 * one cut by structure is compact, to keep as much as it can.
 */
export function clampWorkflowResult(value: unknown, max: number, options: { pretty?: boolean } = {}): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return undefined;
    if (text.length <= max) return text;
    const parsed = jsonContainer(text);
    return (parsed && byStructure(parsed, max)) ?? ellipsize(text, max);
  }
  if (value === null || typeof value !== 'object') return ellipsize(JSON.stringify(value) ?? 'null', max);
  const whole = JSON.stringify(value, null, options.pretty ? 2 : undefined);
  if (whole.length <= max) return whole;
  return byStructure(value, max) ?? ellipsize(whole, max);
}
