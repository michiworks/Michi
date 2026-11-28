import type { ReviewDiffLine, ReviewFileDiff } from 'michi-shared';

/** A line on one side: `o<n>` for the old side, `n<n>` for the new; threads and composers key on it. */
export type DiffAnchorKey = `o${number}` | `n${number}`;

export interface DiffLineModel extends ReviewDiffLine {
  /** A -/+ pair shown as one line because only whitespace changed (ignore whitespace). */
  wsOnly?: boolean;
  /** Starts a hunk that does not follow the line before it in the file. */
  hunkStart?: boolean;
  /** git's section heading of the hunk this line starts. */
  heading?: string;
  /** Index of this line's text on the old side and on the new, for syntax tokens. */
  oi?: number;
  ni?: number;
}

/** The lines a row may show, and the hunks they fold into. */
export type DiffRow =
  | { kind: 'line'; index: number }
  | {
    kind: 'gap';
    key: string;
    /** Line indices [from, to) the gap folds. */
    from: number;
    to: number;
    position: 'top' | 'middle' | 'bottom';
    scope: string;
  }
  /** Lines between two hunks that the diff does not hold. */
  | { kind: 'skip'; key: string; index: number; heading: string };

/** Lines kept on screen either side of a change. */
export const DIFF_CONTEXT_LINES = 3;
/** A fold would hide no more than this many lines: show them instead. */
const MIN_FOLD = 3;

export function anchorKeysOf(line: ReviewDiffLine): DiffAnchorKey[] {
  const keys: DiffAnchorKey[] = [];
  if (line.t !== '+' && line.o !== undefined) keys.push(`o${line.o}`);
  if (line.t !== '-' && line.n !== undefined) keys.push(`n${line.n}`);
  return keys;
}

/**
 * The diff's lines for display: each side's text index, where hunks break, and with ignore
 * whitespace, -/+ runs that differ only in whitespace folded into context lines.
 */
export function prepareDiffLines(diff: ReviewFileDiff, ignoreWhitespace: boolean): DiffLineModel[] {
  const headings = new Map((diff.headings ?? []).map((h) => [h.at, h.text]));
  let oi = 0;
  let ni = 0;
  let lastO: number | undefined;
  let lastN: number | undefined;
  const lines: DiffLineModel[] = diff.lines.map((line, index) => {
    const model: DiffLineModel = { ...line };
    if (line.t !== '+') model.oi = oi++;
    if (line.t !== '-') model.ni = ni++;
    const jumpsOld = line.o !== undefined && (lastO === undefined ? line.o > 1 && index === 0 : line.o !== lastO + 1);
    const jumpsNew = line.n !== undefined && (lastN === undefined ? line.n > 1 && index === 0 : line.n !== lastN + 1);
    if (jumpsOld || jumpsNew) model.hunkStart = true;
    const heading = headings.get(index);
    if (heading) model.heading = heading;
    if (line.o !== undefined) lastO = line.o;
    if (line.n !== undefined) lastN = line.n;
    return model;
  });
  return ignoreWhitespace ? foldWhitespace(lines) : lines;
}

const squash = (text: string) => text.replace(/\s+/g, '');

/** -/+ runs of equal length whose lines differ only in whitespace become context lines. */
export function foldWhitespace(lines: readonly DiffLineModel[]): DiffLineModel[] {
  const out: DiffLineModel[] = [];
  for (let i = 0; i < lines.length;) {
    if (lines[i].t === ' ') { out.push(lines[i++]); continue; }
    const dels: DiffLineModel[] = [];
    const adds: DiffLineModel[] = [];
    while (i < lines.length && lines[i].t === '-' && (dels.length === 0 || !lines[i].hunkStart)) dels.push(lines[i++]);
    while (i < lines.length && lines[i].t === '+' && ((dels.length === 0 && adds.length === 0) || !lines[i].hunkStart)) adds.push(lines[i++]);
    if (dels.length === adds.length && dels.every((del, k) => squash(del.s) === squash(adds[k].s))) {
      dels.forEach((del, k) => {
        const add = adds[k];
        const folded: DiffLineModel = { t: ' ', o: del.o, n: add.n, s: add.s, wsOnly: true, oi: del.oi, ni: add.ni };
        const hunkStart = del.hunkStart || (k === 0 && add.hunkStart);
        if (hunkStart) folded.hunkStart = true;
        const heading = del.heading ?? (k === 0 ? add.heading : undefined);
        if (heading) folded.heading = heading;
        out.push(folded);
      });
    } else out.push(...dels, ...adds);
  }
  return out;
}

const SCOPE_LINE = [
  /^\s*(export\s+)?(default\s+)?(async\s+)?function[\s*]/,
  /^\s*(export\s+)?(default\s+)?(abstract\s+)?(class|interface|enum|type|namespace|module)\s/,
  /^\s*(export\s+)?(const|let|var)\s+[\w$]+\s*=\s*(async\s*)?(\([^)]*\)|[\w$]+)\s*=>/,
  /^\s*(describe|it|test)(\.\w+)?\(/,
  /^\s*(async\s+)?def\s|^\s*class\s/,
  /^\s*(pub(\(\w+\))?\s+)?(async\s+)?(fn|impl|struct|trait|enum|mod)\s/,
  /^\s*func\s/,
  /^\s*((public|private|protected|internal|static|final|abstract|override|suspend|synchronized)\s+)+[\w<>[\], ?]+\s+[\w$]+\s*\(/,
  /^#{1,6}\s/,
  // git's default: a line that starts with a letter, `_` or `$`.
  /^[A-Za-z_$]/,
];

const HEADING_LINE = /^ {0,3}#{1,6}\s/;
const SCOPE_MAX_CHARS = 80;

export interface ScopeOptions {
  /** Prose (Markdown): only headings name a scope, as git's markdown driver does. */
  headingsOnly?: boolean;
}

/** The nearest function, class or heading line above `index`, like the heading git gives a hunk. */
export function enclosingScope(lines: readonly ReviewDiffLine[], index: number, options: ScopeOptions = {}): string {
  const patterns = options.headingsOnly ? [HEADING_LINE] : SCOPE_LINE;
  for (let k = Math.min(index, lines.length) - 1; k >= 0; k--) {
    const text = lines[k].s;
    if (text.trim() === '' || /^\s*[})\]]/.test(text)) continue;
    if (patterns.some((pattern) => pattern.test(text))) {
      const trimmed = text.trim();
      return trimmed.length > SCOPE_MAX_CHARS ? `${trimmed.slice(0, SCOPE_MAX_CHARS - 1)}…` : trimmed;
    }
  }
  return '';
}

export interface BuildRowsOptions extends ScopeOptions {
  context?: number;
  /** Gap keys the person opened. */
  expanded?: ReadonlySet<string>;
  /** Anchor keys whose lines stay on screen: threads, an open composer. */
  anchors?: ReadonlySet<string>;
}

/**
 * Display rows: changes with `context` lines around them, a pinned line with one line either side,
 * and folds in between that open by key. A fold never hides a pinned line and never spans two hunks.
 */
export function buildDiffRows(lines: readonly DiffLineModel[], options: BuildRowsOptions = {}): DiffRow[] {
  const context = options.context ?? DIFF_CONTEXT_LINES;
  const expanded = options.expanded ?? new Set<string>();
  const anchors = options.anchors;
  const keep = new Array<boolean>(lines.length).fill(false);
  const mark = (center: number, radius: number) => {
    for (let k = Math.max(0, center - radius); k <= Math.min(lines.length - 1, center + radius); k++) keep[k] = true;
  };
  lines.forEach((line, i) => {
    if (line.t !== ' ') mark(i, context);
    if (anchors && anchors.size > 0 && anchorKeysOf(line).some((key) => anchors.has(key))) mark(i, 1);
  });
  const rows: DiffRow[] = [];
  for (let i = 0; i < lines.length;) {
    if (lines[i].hunkStart) rows.push({ kind: 'skip', key: `s${i}`, index: i, heading: lines[i].heading ?? enclosingScope(lines, i, options) });
    if (keep[i]) { rows.push({ kind: 'line', index: i }); i++; continue; }
    let j = i + 1;
    while (j < lines.length && !keep[j] && !lines[j].hunkStart) j++;
    const first = lines[i];
    const key = `g${first.o ?? ''}:${first.n ?? ''}`;
    if (j - i < MIN_FOLD || expanded.has(key)) {
      for (let k = i; k < j; k++) rows.push({ kind: 'line', index: k });
    } else {
      rows.push({
        kind: 'gap',
        key,
        from: i,
        to: j,
        position: i === 0 ? 'top' : j === lines.length ? 'bottom' : 'middle',
        scope: enclosingScope(lines, j, options),
      });
    }
    i = j;
  }
  return rows;
}

/** One row of the split layout: the old line on the left, the new on the right (indices into lines). */
export interface SplitPair {
  left?: number;
  right?: number;
}

/**
 * One run of adjacent lines (no fold or hunk break inside) side by side: context on both sides; in
 * each change block, paired lines (`partner`) on one row and the lines between pairs zipped in order.
 */
export function splitPairs(lines: readonly DiffLineModel[], indices: readonly number[], partner: ReadonlyMap<number, number>): SplitPair[] {
  const out: SplitPair[] = [];
  const zip = (dels: number[], adds: number[]) => {
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) out.push({ left: dels[k], right: adds[k] });
  };
  for (let p = 0; p < indices.length;) {
    const index = indices[p];
    if (lines[index].t === ' ') { out.push({ left: index, right: index }); p++; continue; }
    const dels: number[] = [];
    const adds: number[] = [];
    while (p < indices.length && lines[indices[p]].t !== ' ') {
      (lines[indices[p]].t === '-' ? dels : adds).push(indices[p]);
      p++;
    }
    let d = 0;
    let a = 0;
    for (let k = 0; k < dels.length; k++) {
      const mate = partner.get(dels[k]);
      const at = mate === undefined ? -1 : adds.indexOf(mate, a);
      if (at < 0) continue;
      zip(dels.slice(d, k), adds.slice(a, at));
      out.push({ left: dels[k], right: adds[at] });
      d = k + 1;
      a = at + 1;
    }
    zip(dels.slice(d), adds.slice(a));
  }
  return out;
}
