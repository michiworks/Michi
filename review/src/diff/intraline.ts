export const INTRA_LINE_MAX_CHARS = 20_000;
export const INTRA_LINE_TIMEOUT_MS = 16;
export const INTRA_LINE_FILE_BUDGET_MS = 150;
export const INTRA_LINE_MIN_KEPT_SHARE = 0.4;
export const INTRA_LINE_PAIR_MIN_SIMILARITY = 0.35;
export const FOLD_MIN_LINE = 400;
export const FOLD_MIN_RUN = 200;
export const FOLD_CONTEXT = 60;

export interface Seg { start: number; end: number; changed: boolean }
export interface FoldPiece { kind: 'text' | 'chg' | 'fold'; start: number; end: number }
export interface IntraLineInput { t: ' ' | '+' | '-'; s: string; hunkStart?: boolean }
export interface IntraLinePlan { partner: ReadonlyMap<number, number>; marks: ReadonlyMap<number, readonly Seg[]> }
export type IntraLineOutcome = { kind: 'marked'; old: Seg[]; new: Seg[] }
  | { kind: 'too_long' | 'timed_out' | 'too_different' | 'whitespace_only' };

type Clock = () => number;
type Part = { value: string; added?: true; removed?: true };
const clock: Clock = () => performance.now();
const word = /[\p{L}\p{N}_]/u;
const characters = (text: string) => text.replace(/\s/gu, '').length;

function boundary(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return true;
  const left = text.charCodeAt(offset - 1), right = text.charCodeAt(offset);
  return !(left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff)
    && !(word.test(text[offset - 1]) && word.test(text[offset]));
}

export function commonEdges(a: string, b: string): { prefix: number; suffix: number } {
  const n = Math.min(a.length, b.length);
  let prefix = 0, suffix = 0;
  while (prefix < n && a[prefix] === b[prefix]) prefix++;
  while (!boundary(a, prefix) || !boundary(b, prefix)) prefix--;
  while (suffix < n - prefix && a[a.length - suffix - 1] === b[b.length - suffix - 1]) suffix++;
  while (!boundary(a, a.length - suffix) || !boundary(b, b.length - suffix)) suffix--;
  return { prefix, suffix };
}

export function diffWords(a: string, b: string, deadline: number, now: Clock = clock): Part[] | null {
  if (now() >= deadline) return null;
  const tokenize = (text: string) => text.match(/[\p{L}\p{N}_]+|\s+|[^\s]/gu) ?? [];
  const left = tokenize(a), right = tokenize(b);
  const trace: Map<number, number>[] = [];
  let frontier = new Map<number, number>([[1, 0]]);
  let distance = 0;
  // The furthest position on each diagonal determines the next edit. Store only visited diagonals.
  search: for (; distance <= left.length + right.length; distance++) {
    if (now() >= deadline || distance > 1000) return null;
    trace.push(frontier);
    const next = new Map<number, number>();
    for (let k = -distance; k <= distance; k += 2) {
      const insertion = k === -distance || (k !== distance && (frontier.get(k - 1) ?? -1) < (frontier.get(k + 1) ?? -1));
      let x = insertion ? frontier.get(k + 1) ?? 0 : (frontier.get(k - 1) ?? -1) + 1;
      let y = x - k;
      while (x < left.length && y < right.length && left[x] === right[y]) { x++; y++; }
      next.set(k, x);
      if (x === left.length && y === right.length) break search;
    }
    frontier = next;
  }
  if (now() >= deadline) return null;
  const backwards: Part[] = [];
  let x = left.length, y = right.length;
  for (let d = distance; d > 0; d--) {
    const prev = trace[d], k = x - y;
    const insert = k === -d || (k !== d && (prev.get(k - 1) ?? -1) < (prev.get(k + 1) ?? -1));
    const diagonal = k + (insert ? 1 : -1);
    const endX = prev.get(diagonal) ?? 0, endY = endX - diagonal;
    while (x > endX && y > endY) { backwards.push({ value: left[--x] }); y--; }
    backwards.push(insert ? { value: right[--y], added: true } : { value: left[--x], removed: true });
  }
  while (x > 0 && y > 0) { backwards.push({ value: left[--x] }); y--; }
  const result: Part[] = [];
  for (const token of backwards.reverse()) {
    const previous = result[result.length - 1];
    if (previous && previous.added === token.added && previous.removed === token.removed) previous.value += token.value;
    else result.push(token);
  }
  return result;
}

function ranges(parts: readonly Part[], old: boolean): Seg[] {
  const result: Seg[] = [];
  const visible = parts.filter(part => old ? !part.added : !part.removed);
  for (let i = 0; i < visible.length; i++) {
    const part = visible[i];
    let changed = Boolean(part.added || part.removed);
    const last = result[result.length - 1];
    // Treat whitespace between two edits as part of the edited phrase.
    if (!changed && last?.changed && /^\s+$/u.test(part.value)) {
      const next = visible[i + 1];
      changed = !!next && Boolean(next.added || next.removed);
    }
    const start = last?.end ?? 0;
    if (last?.changed === changed) last.end += part.value.length;
    else if (part.value) result.push({ start, end: start + part.value.length, changed });
  }
  return result;
}

export function intraLineOutcome(a: string, b: string, now: Clock = clock): IntraLineOutcome {
  if (Math.max(a.length, b.length) > INTRA_LINE_MAX_CHARS) return { kind: 'too_long' };
  if (a.replace(/\s/gu, '') === b.replace(/\s/gu, '')) return { kind: 'whitespace_only' };
  const deadline = now() + INTRA_LINE_TIMEOUT_MS;
  const { prefix, suffix } = commonEdges(a, b);
  const parts = diffWords(a.slice(prefix, a.length - suffix), b.slice(prefix, b.length - suffix), deadline, now);
  if (!parts) return { kind: 'timed_out' };
  if (prefix) parts.unshift({ value: a.slice(0, prefix) });
  if (suffix) parts.push({ value: a.slice(a.length - suffix) });
  const kept = parts.reduce((sum, p) => sum + (p.added || p.removed ? 0 : characters(p.value)), 0);
  if (!kept || kept < Math.min(characters(a), characters(b)) * INTRA_LINE_MIN_KEPT_SHARE) return { kind: 'too_different' };
  return { kind: 'marked', old: ranges(parts, true), new: ranges(parts, false) };
}

function tokens(text: string) {
  const items = text.match(/[\p{L}\p{N}_]+/gu) ?? Array.from(text.replace(/\s/gu, ''));
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return { counts, size: items.length };
}

function similarity(a: ReturnType<typeof tokens>, b: ReturnType<typeof tokens>): number {
  if (!a.size && !b.size) return 1;
  let shared = 0;
  for (const [word, count] of a.counts) shared += Math.min(count, b.counts.get(word) ?? 0);
  return 2 * shared / (a.size + b.size);
}

/** Maximum-weight, order-preserving matches. Windows bound the work and memory of a large change. */
export function pairChangedLines(removed: readonly string[], added: readonly string[], shouldStop = () => false): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  const left = removed.map(tokens), right = added.map(tokens);
  let first = 0;
  for (let start = 0; start < left.length && first < right.length; start += 96) {
    if (shouldStop()) break;
    const rows = Math.min(96, left.length - start), cols = Math.min(256, right.length - first);
    const stride = cols + 1, weights = new Float64Array((rows + 1) * stride), direction = new Uint8Array(weights.length);
    for (let i = 1; i <= rows; i++) {
      if (i % 16 === 0 && shouldStop()) return pairs;
      for (let j = 1; j <= cols; j++) {
        const k = i * stride + j, w = similarity(left[start + i - 1], right[first + j - 1]);
        const take = w >= INTRA_LINE_PAIR_MIN_SIMILARITY ? weights[k - stride - 1] + w : -1;
        if (take >= weights[k - 1] && take >= weights[k - stride]) { weights[k] = take; direction[k] = 1; }
        else if (weights[k - stride] >= weights[k - 1]) { weights[k] = weights[k - stride]; direction[k] = 2; }
        else { weights[k] = weights[k - 1]; direction[k] = 3; }
      }
    }
    const window: Array<[number, number]> = [];
    for (let i = rows, j = cols; i && j;) {
      const step = direction[i * stride + j];
      if (step === 1) { window.push([start + i - 1, first + j - 1]); i--; j--; }
      else if (step === 2) i--;
      else j--;
    }
    if (window.length) { first = window[0][1] + 1; pairs.push(...window.reverse()); }
  }
  return pairs;
}

export function planIntraLine(lines: readonly IntraLineInput[], now: Clock = clock): IntraLinePlan {
  const partner = new Map<number, number>(), marks = new Map<number, readonly Seg[]>();
  const deadline = now() + INTRA_LINE_FILE_BUDGET_MS;
  for (let i = 0; i < lines.length;) {
    if (lines[i].t === ' ') { i++; continue; }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    const before: number[] = [], after: number[] = [], start = i;
    while (i < lines.length && lines[i].t !== ' ' && (i === start || !lines[i].hunkStart)) {
      (lines[i].t === '-' ? before : after).push(i++);
    }
    const realDeadline = clock() + remaining;
    const pairs = pairChangedLines(before.map(n => lines[n].s), after.map(n => lines[n].s), () => clock() >= realDeadline);
    for (const [left, right] of pairs) {
      if (now() >= deadline) return { partner, marks };
      const a = before[left], b = after[right];
      partner.set(a, b); partner.set(b, a);
      const outcome = intraLineOutcome(lines[a].s, lines[b].s);
      if (outcome.kind === 'marked') { marks.set(a, outcome.old); marks.set(b, outcome.new); }
    }
  }
  return { partner, marks };
}

export function foldSegments(text: string, segs: readonly Seg[]): FoldPiece[] {
  const pieces: FoldPiece[] = [];
  const push = (kind: FoldPiece['kind'], start: number, end: number) => { if (end > start) pieces.push({ kind, start, end }); };
  for (const seg of segs) {
    if (seg.changed || text.length < FOLD_MIN_LINE || seg.end - seg.start < FOLD_MIN_RUN) {
      push(seg.changed ? 'chg' : 'text', seg.start, seg.end); continue;
    }
    let from = seg.start ? seg.start + FOLD_CONTEXT : seg.start;
    let to = seg.end < text.length ? seg.end - FOLD_CONTEXT : seg.end;
    if (from > seg.start && /[\uDC00-\uDFFF]/u.test(text[from])) from++;
    if (to < seg.end && /[\uDC00-\uDFFF]/u.test(text[to])) to--;
    push('text', seg.start, from); push('fold', from, to); push('text', to, seg.end);
  }
  return pieces;
}
