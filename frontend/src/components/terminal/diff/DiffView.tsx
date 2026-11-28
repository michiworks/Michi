import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReviewFileDiff } from 'michi-shared';
import { useDiffViewPrefs, type DiffLayout } from '../../../state/prefs';
import { tokenStyle } from '../../LegacyHighlightedCode';
import { Button } from '../../ui/controls';
import { HoverTip } from '../../ui/Popover';
import { ArrowDownIcon, ArrowUpIcon, ExpandAllIcon } from '../icons';
import {
  anchorKeysOf, buildDiffRows, foldSegments, planIntraLine, prepareDiffLines, splitPairs,
  type DiffAnchorKey, type DiffLineModel, type DiffRow, type FoldPiece, type IntraLinePlan, type Seg, type SplitPair,
} from 'michi-review/diff';
import { languageOfPath, useDiffSyntax, type TokenLine } from './useDiffSyntax';
import './DiffView.css';

export type { DiffAnchorKey };

/** Lines picked by their numbers: a click picks one, a shift-click extends from it on the same side. */
export interface DiffLineSelection {
  side: 'old' | 'new';
  from: number;
  to: number;
}

export interface DiffViewProps {
  diff: ReviewFileDiff;
  /** Override the shared preference (Settings-free surfaces such as a suggestion preview). */
  layout?: DiffLayout;
  wrap?: boolean;
  ignoreWhitespace?: boolean;
  /** Lockfiles and generated output start folded, unless an anchor is on one of their lines. */
  generated?: boolean;
  binary?: boolean;
  /** Anchor keys (`o<n>` / `n<n>`) whose lines never fold: threads, an open composer. */
  anchors?: Iterable<string>;
  /** Content shown under a line, full width: a thread, a composer. Null renders nothing. */
  renderAfterLine?: (anchorKey: DiffAnchorKey) => React.ReactNode;
  /** Line numbers become buttons; a click selects a line, a shift-click a range on that side. */
  onSelectLines?: (selection: DiffLineSelection) => void;
  /** Controlled selection to show; unset, the view shows the last one it reported. */
  selection?: DiffLineSelection | null;
  /** Lines kept around each change (default 3). */
  context?: number;
  /** Highlighter language; defaults to the path's extension. */
  language?: string;
  className?: string;
  'aria-label'?: string;
}

/** Past this many changed lines a diff waits behind Load diff, unless an anchor is inside. */
export const LARGE_DIFF_CHANGED_LINES = 1000;
/** Up to this many rows render at once; longer diffs render the chunks near the viewport. */
const WINDOW_MIN_ITEMS = 400;
const CHUNK_ITEMS = 100;
/** Height of a row not yet measured, in px (one 12px line at 1.6). */
const ESTIMATED_ROW_PX = 19;
/** Chunks this far outside the scroller still render, so a scroll seldom meets an empty stretch. */
const WINDOW_MARGIN = '1200px 0px';

type Item =
  | { kind: 'line'; index: number }
  | { kind: 'pair'; pair: SplitPair }
  | { kind: 'gap'; row: Extract<DiffRow, { kind: 'gap' }> }
  | { kind: 'skip'; row: Extract<DiffRow, { kind: 'skip' }> };

/** Languages whose folds are named by their headings only. */
const PROSE_LANGUAGES = new Set(['md', 'markdown', 'mdx', 'txt', 'rst']);
const FIRST_CHUNKS: ReadonlySet<number> = new Set([0, 1]);
const EMPTY_PLAN: IntraLinePlan = { partner: new Map(), marks: new Map() };
const NO_KEYS: ReadonlySet<string> = new Set();

function itemsOf(rows: readonly DiffRow[], lines: readonly DiffLineModel[], layout: DiffLayout, partner: IntraLinePlan['partner']): Item[] {
  const fold = (row: Exclude<DiffRow, { kind: 'line' }>): Item => (row.kind === 'gap' ? { kind: 'gap', row } : { kind: 'skip', row });
  if (layout === 'unified') return rows.map((row) => (row.kind === 'line' ? { kind: 'line', index: row.index } : fold(row)));
  const out: Item[] = [];
  let run: number[] = [];
  const flush = () => {
    for (const pair of splitPairs(lines, run, partner)) out.push({ kind: 'pair', pair });
    run = [];
  };
  for (const row of rows) {
    if (row.kind === 'line') run.push(row.index);
    else { flush(); out.push(fold(row)); }
  }
  flush();
  return out;
}

/** The anchor keys under an item, old side first: where its slots go and what pins it. */
function itemKeys(item: Item, lines: readonly DiffLineModel[]): DiffAnchorKey[] {
  if (item.kind === 'line') return anchorKeysOf(lines[item.index]);
  if (item.kind !== 'pair') return [];
  const keys: DiffAnchorKey[] = [];
  const left = item.pair.left === undefined ? undefined : lines[item.pair.left];
  const right = item.pair.right === undefined ? undefined : lines[item.pair.right];
  if (left && left.t !== '+' && left.o !== undefined) keys.push(`o${left.o}`);
  if (right && right.t !== '-' && right.n !== undefined) keys.push(`n${right.n}`);
  return keys;
}

/** An item holding a changed line: a change run starts at one whose previous item holds none. */
function isChangeItem(item: Item, lines: readonly DiffLineModel[]): boolean {
  if (item.kind === 'line') return lines[item.index].t !== ' ';
  if (item.kind !== 'pair') return false;
  const { left, right } = item.pair;
  return (left !== undefined && lines[left].t !== ' ') || (right !== undefined && lines[right].t !== ' ');
}

const inRange = (selection: DiffLineSelection | null, side: 'old' | 'new', line: number | undefined) =>
  !!selection && selection.side === side && line !== undefined && line >= selection.from && line <= selection.to;

/** The nearest scrolling ancestor, which windowing observes and slots size to. */
function scrollParentOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (/(auto|scroll|overlay)/.test(`${style.overflowY} ${style.overflowX}`)) return node;
  }
  return null;
}

/** Choices that belong to one file: reset when the path changes. */
function usePathSet(path: string): [ReadonlySet<string>, (key: string) => void] {
  const [state, setState] = useState<{ path: string; keys: ReadonlySet<string> }>({ path, keys: NO_KEYS });
  const keys = state.path === path ? state.keys : NO_KEYS;
  const add = useCallback((key: string) => {
    setState((previous) => {
      const base = previous.path === path ? previous.keys : NO_KEYS;
      if (base.has(key)) return previous;
      return { path, keys: new Set(base).add(key) };
    });
  }, [path]);
  return [keys, add];
}

/* ── Cells ── */

/** The text in [start, end) with its syntax colours, or plain until they arrive. */
function paintRange(text: string, tokens: TokenLine | undefined, start: number, end: number, key: string): React.ReactNode[] {
  if (!tokens) return [text.slice(start, end)];
  const out: React.ReactNode[] = [];
  let pos = 0;
  for (let t = 0; t < tokens.length && pos < end; t++) {
    const token = tokens[t];
    const tokenEnd = pos + token.content.length;
    const from = Math.max(pos, start);
    const to = Math.min(tokenEnd, end);
    if (to > from) {
      out.push(<span key={`${key}.${t}`} className="michi-code-token" style={tokenStyle(token)}>{text.slice(from, to)}</span>);
    }
    pos = tokenEnd;
  }
  return out;
}

const CodeCell = memo(function CodeCell({ text, tokens, segs, kind, foldKey, foldOpen, onOpenFold }: {
  text: string;
  tokens?: TokenLine;
  segs?: readonly Seg[];
  kind: 'add' | 'del' | 'ctx';
  foldKey: string;
  foldOpen: boolean;
  onOpenFold: (key: string) => void;
}) {
  // Tokens of another text (a whitespace-folded line's old side) would misplace colours.
  const usable = tokens && tokens.reduce((length, token) => length + token.content.length, 0) === text.length ? tokens : undefined;
  let pieces: FoldPiece[];
  if (!segs) pieces = [{ kind: 'text', start: 0, end: text.length }];
  else if (foldOpen) pieces = segs.map((seg) => ({ kind: seg.changed ? 'chg' : 'text', start: seg.start, end: seg.end }));
  else pieces = foldSegments(text, segs);
  return (
    <span className="diff-view__code" data-cell={kind}>
      {pieces.map((piece, index) => {
        const key = `${index}`;
        if (piece.kind === 'chg') return <mark key={key} className="diff-view__mark">{paintRange(text, usable, piece.start, piece.end, key)}</mark>;
        if (piece.kind === 'text') return <React.Fragment key={key}>{paintRange(text, usable, piece.start, piece.end, key)}</React.Fragment>;
        const label = `Show ${piece.end - piece.start} characters`;
        return (
          <HoverTip key={key} label={label}>
            <button type="button" className="diff-view__fold" aria-label={label} onClick={() => onOpenFold(foldKey)}>…</button>
          </HoverTip>
        );
      })}
    </span>
  );
});

function LineNumber({ side, line, selectable }: { side: 'old' | 'new'; line: number | undefined; selectable: boolean }) {
  if (line === undefined) return <span className="diff-view__ln" data-side={side} />;
  if (!selectable) return <span className="diff-view__ln" data-side={side}>{line}</span>;
  return (
    <button type="button" tabIndex={-1} className="diff-view__ln" data-side={side} data-line-side={side} data-line={line}
      aria-label={`${side === 'old' ? 'Old line' : 'Line'} ${line}`}>
      {line}
    </button>
  );
}

const kindOf = (line: DiffLineModel): 'add' | 'del' | 'ctx' => (line.t === '+' ? 'add' : line.t === '-' ? 'del' : 'ctx');
const foldKeyOf = (line: DiffLineModel) => `${line.t}${line.o ?? ''}:${line.n ?? ''}`;

interface LineCellProps {
  tokens?: TokenLine;
  segs?: readonly Seg[];
  foldOpen: boolean;
  onOpenFold: (key: string) => void;
}

const NO_CELL: LineCellProps = { foldOpen: false, onOpenFold: () => {} };

const UnifiedLine = memo(function UnifiedLine({ line, selected, selectable, changeStart, ...cell }: LineCellProps & {
  line: DiffLineModel;
  selected: boolean;
  selectable: boolean;
  changeStart: boolean;
}) {
  const kind = kindOf(line);
  return (
    <div className="diff-view__row" data-kind={kind} data-anchors={anchorKeysOf(line).join(' ')} data-selected={selected ? '' : undefined}
      data-change-start={changeStart ? '' : undefined}>
      <LineNumber side="old" line={line.t !== '+' ? line.o : undefined} selectable={selectable && line.t === '-'} />
      <LineNumber side="new" line={line.t !== '-' ? line.n : undefined} selectable={selectable && line.t !== '-'} />
      {line.wsOnly ? (
        <HoverTip label="Whitespace changed"><span className="diff-view__sign" data-ws="">≈</span></HoverTip>
      ) : (
        <span className="diff-view__sign">{line.t === '+' ? '+' : line.t === '-' ? '−' : ''}</span>
      )}
      <CodeCell text={line.s} kind={kind} foldKey={foldKeyOf(line)} {...cell} />
    </div>
  );
});

function SplitHalf({ side, line, selectable, selected, ...cell }: LineCellProps & {
  side: 'old' | 'new';
  line: DiffLineModel | undefined;
  selectable: boolean;
  selected: boolean;
}) {
  if (!line) {
    return (
      <>
        <span className="diff-view__ln" data-side={side} data-cell="empty" />
        <span className="diff-view__code" data-cell="empty" />
      </>
    );
  }
  const number = side === 'old' ? line.o : line.n;
  return (
    <>
      <span className="diff-view__half-ln" data-selected={selected ? '' : undefined} data-cell={kindOf(line)}>
        <LineNumber side={side} line={number} selectable={selectable} />
      </span>
      <span className="diff-view__half" data-selected={selected ? '' : undefined} data-cell={kindOf(line)}>
        <CodeCell text={line.s} kind={kindOf(line)} foldKey={`${side}${foldKeyOf(line)}`} {...cell} />
      </span>
    </>
  );
}

/** Flat props, so a row whose cells did not change skips its render. */
const SplitRow = memo(function SplitRow({
  left, right, leftTokens, rightTokens, leftSegs, rightSegs, leftFoldOpen, rightFoldOpen,
  leftSelected, rightSelected, selectable, changeStart, onOpenFold,
}: {
  left?: DiffLineModel;
  right?: DiffLineModel;
  leftTokens?: TokenLine;
  rightTokens?: TokenLine;
  leftSegs?: readonly Seg[];
  rightSegs?: readonly Seg[];
  leftFoldOpen: boolean;
  rightFoldOpen: boolean;
  leftSelected: boolean;
  rightSelected: boolean;
  selectable: boolean;
  changeStart: boolean;
  onOpenFold: (key: string) => void;
}) {
  const keys = [left && left.t !== '+' && left.o !== undefined ? `o${left.o}` : '', right && right.t !== '-' && right.n !== undefined ? `n${right.n}` : ''];
  return (
    <div className="diff-view__row" data-split="" data-kind={left && right && left === right ? 'ctx' : 'chg'} data-anchors={keys.filter(Boolean).join(' ')}
      data-change-start={changeStart ? '' : undefined}>
      <SplitHalf side="old" line={left} selectable={selectable} selected={leftSelected}
        tokens={leftTokens} segs={leftSegs} foldOpen={leftFoldOpen} onOpenFold={onOpenFold} />
      <SplitHalf side="new" line={right} selectable={selectable} selected={rightSelected}
        tokens={rightTokens} segs={rightSegs} foldOpen={rightFoldOpen} onOpenFold={onOpenFold} />
    </div>
  );
});

function GapRow({ row, onExpand }: { row: Extract<DiffRow, { kind: 'gap' }>; onExpand: (key: string) => void }) {
  const count = row.to - row.from;
  const label = `Show ${count} lines`;
  const Icon = row.position === 'top' ? ArrowUpIcon : row.position === 'bottom' ? ArrowDownIcon : ExpandAllIcon;
  return (
    <div className="diff-view__gap" data-position={row.position}>
      <HoverTip label={label}>
        <button type="button" className="diff-view__gap-btn" aria-label={label} onClick={() => onExpand(row.key)}>
          <Icon size="sm" />
          <span>{count}</span>
        </button>
      </HoverTip>
      {row.scope ? <span className="diff-view__scope">{row.scope}</span> : null}
    </div>
  );
}

function SkipRow({ row }: { row: Extract<DiffRow, { kind: 'skip' }> }) {
  return (
    <div className="diff-view__gap" data-position="skip">
      <span className="diff-view__skip" aria-hidden>⋯</span>
      {row.heading ? <span className="diff-view__scope">{row.heading}</span> : null}
    </div>
  );
}

/* ── The view ── */

/**
 * One file's diff from the review contract: unified or split, wrapped or not, unchanged stretches
 * folded behind expandable gaps labelled with their enclosing scope, changed words marked inside
 * paired lines, syntax colours filled in after a plain first paint. Lines under `anchors` never fold;
 * `renderAfterLine` places threads under their lines, and line-number clicks report a selection.
 * Long diffs render only the rows near the viewport. Text is rendered as text, never as HTML.
 */
export function DiffView({
  diff,
  layout: layoutProp,
  wrap: wrapProp,
  ignoreWhitespace: ignoreWhitespaceProp,
  generated = false,
  binary = false,
  anchors: anchorsProp,
  renderAfterLine,
  onSelectLines,
  selection: selectionProp,
  context,
  language: languageProp,
  className,
  'aria-label': ariaLabel,
}: DiffViewProps) {
  const prefs = useDiffViewPrefs();
  const layout = layoutProp ?? prefs.layout;
  const wrap = wrapProp ?? prefs.wrap;
  const ignoreWhitespace = ignoreWhitespaceProp ?? prefs.ignoreWhitespace;
  const rootRef = useRef<HTMLDivElement | null>(null);

  // A new array of the same keys each render must not rebuild the rows.
  const anchorList = anchorsProp ? [...anchorsProp].sort().join('\n') : '';
  const anchors = useMemo<ReadonlySet<string>>(() => (anchorList ? new Set(anchorList.split('\n')) : NO_KEYS), [anchorList]);

  const counts = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    let pinned = false;
    for (const line of diff.lines) {
      if (line.t === '+') additions++;
      else if (line.t === '-') deletions++;
      if (!pinned && anchors.size > 0) pinned = anchorKeysOf(line).some((key) => anchors.has(key));
    }
    return { additions, deletions, pinned };
  }, [diff.lines, anchors]);
  const [loaded, load] = usePathSet(diff.path);
  const folded = !loaded.has('diff') && !counts.pinned && (generated || counts.additions + counts.deletions > LARGE_DIFF_CHANGED_LINES);
  const showLines = !binary && !folded && diff.lines.length > 0;

  const lines = useMemo(() => (showLines ? prepareDiffLines(diff, ignoreWhitespace) : []), [diff, ignoreWhitespace, showLines]);
  const plan = useMemo(() => (lines.length > 0 ? planIntraLine(lines) : EMPTY_PLAN), [lines]);
  const [expanded, expand] = usePathSet(diff.path);
  const [openFolds, openFold] = usePathSet(diff.path);
  const language = languageProp ?? languageOfPath(diff.path);
  const headingsOnly = PROSE_LANGUAGES.has(language);
  const rows = useMemo(() => buildDiffRows(lines, { context, expanded, anchors, headingsOnly }), [lines, context, expanded, anchors, headingsOnly]);
  const items = useMemo(() => itemsOf(rows, lines, layout, plan.partner), [rows, lines, layout, plan.partner]);
  const syntax = useDiffSyntax(diff.lines, language, showLines);
  // The first row of each change run carries data-change-start, which a reader's next/previous change steps through.
  const changeStarts = useMemo(() => {
    const out = new Set<number>();
    items.forEach((item, index) => {
      if (isChangeItem(item, lines) && !(index > 0 && isChangeItem(items[index - 1], lines))) out.add(index);
    });
    return out;
  }, [items, lines]);

  const [ownSelection, setOwnSelection] = useState<{ path: string; selection: DiffLineSelection } | null>(null);
  const selection = selectionProp !== undefined ? selectionProp : ownSelection?.path === diff.path ? ownSelection.selection : null;
  const pivotRef = useRef<{ path: string; side: 'old' | 'new'; line: number } | null>(null);
  const selectable = !!onSelectLines;

  const select = useCallback((side: 'old' | 'new', line: number, extend: boolean) => {
    const pivot = pivotRef.current;
    let next: DiffLineSelection;
    if (extend && pivot && pivot.path === diff.path && pivot.side === side) {
      next = { side, from: Math.min(pivot.line, line), to: Math.max(pivot.line, line) };
    } else {
      next = { side, from: line, to: line };
      pivotRef.current = { path: diff.path, side, line };
    }
    setOwnSelection({ path: diff.path, selection: next });
    onSelectLines?.(next);
  }, [diff.path, onSelectLines]);

  // Only this view's own line numbers: a diff nested in a slot (a suggestion) answers for itself.
  const ownTarget = (event: React.MouseEvent) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-line-side]');
    return target && target.closest('.diff-view') === rootRef.current ? target : null;
  };
  const onClick = (event: React.MouseEvent) => {
    const target = ownTarget(event);
    if (!target || !onSelectLines) return;
    select(target.dataset.lineSide === 'old' ? 'old' : 'new', Number(target.dataset.line), event.shiftKey);
  };
  // A shift-click extends the line range, not the page's text selection.
  const onMouseDown = (event: React.MouseEvent) => {
    if (event.shiftKey && ownTarget(event)) event.preventDefault();
  };

  /* Windowing: chunks of rows near the scroller render; the rest hold their measured height. */
  const windowed = items.length > WINDOW_MIN_ITEMS;
  const chunkCount = windowed ? Math.ceil(items.length / CHUNK_ITEMS) : 0;
  // Chunks the observer last saw near the scroller; another file starts again from the top.
  const [near, setNear] = useState<{ path: string; chunks: ReadonlySet<number> }>({ path: diff.path, chunks: FIRST_CHUNKS });
  const nearChunks = near.path === diff.path ? near.chunks : FIRST_CHUNKS;
  const heightsRef = useRef<{ signature: string; heights: Map<number, number> }>({ signature: '', heights: new Map() });
  const signature = `${diff.path}|${layout}|${wrap}|${ignoreWhitespace}|${items.length}`;
  if (heightsRef.current.signature !== signature) heightsRef.current = { signature, heights: new Map() };
  const pinnedChunks = useMemo(() => {
    const out = new Set<number>();
    if (!windowed) return out;
    items.forEach((item, index) => {
      const keys = itemKeys(item, lines);
      const hit = keys.some((key) => anchors.has(key)
        || inRange(selection, key[0] === 'o' ? 'old' : 'new', Number(key.slice(1))));
      if (hit) out.add(Math.floor(index / CHUNK_ITEMS));
    });
    return out;
  }, [windowed, items, lines, anchors, selection]);

  useEffect(() => {
    const root = rootRef.current;
    if (!windowed || !root || typeof IntersectionObserver === 'undefined') return undefined;
    const path = diff.path;
    const observer = new IntersectionObserver((entries) => {
      setNear((state) => {
        const previous = state.path === path ? state.chunks : FIRST_CHUNKS;
        let next: Set<number> | null = null;
        for (const entry of entries) {
          const chunk = Number((entry.target as HTMLElement).dataset.diffChunk);
          if (entry.isIntersecting === previous.has(chunk)) continue;
          next ??= new Set(previous);
          if (entry.isIntersecting) next.add(chunk);
          else next.delete(chunk);
        }
        return next ? { path, chunks: next } : state;
      });
    }, { root: scrollParentOf(root), rootMargin: WINDOW_MARGIN });
    root.querySelectorAll(':scope > [data-diff-chunk]').forEach((chunk) => observer.observe(chunk));
    return () => observer.disconnect();
  }, [windowed, chunkCount, signature, diff.path]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!windowed || !root) return;
    root.querySelectorAll<HTMLElement>(':scope > [data-diff-chunk][data-rendered]').forEach((chunk) => {
      // Zero is a view not laid out (a hidden pane), not a height.
      if (chunk.offsetHeight > 0) heightsRef.current.heights.set(Number(chunk.dataset.diffChunk), chunk.offsetHeight);
    });
  });

  /* Unwrapped, the rows grow to the longest line; folds and slots keep to the scroller's width. */
  const [viewport, setViewport] = useState<number | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const scroller = root ? scrollParentOf(root) : null;
    if (!scroller) return undefined;
    const update = () => setViewport(scroller.clientWidth > 0 ? scroller.clientWidth : null);
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [showLines]);

  const digits = useMemo(() => {
    let max = 0;
    for (const line of lines) max = Math.max(max, line.o ?? 0, line.n ?? 0);
    return Math.max(2, String(max).length);
  }, [lines]);

  const cellOf = (line: DiffLineModel, index: number): LineCellProps => {
    const tokens = line.t === '-' ? (line.oi === undefined ? undefined : syntax.old?.[line.oi]) : (line.ni === undefined ? undefined : syntax.new?.[line.ni]);
    return { tokens, segs: plan.marks.get(index), foldOpen: openFolds.has(foldKeyOf(line)), onOpenFold: openFold };
  };

  const slots = (item: Item) => {
    if (!renderAfterLine) return null;
    return itemKeys(item, lines).map((key) => {
      const node = renderAfterLine(key);
      if (node === null || node === undefined || node === false) return null;
      return <div key={key} className="diff-view__slot" data-side={key[0] === 'o' ? 'old' : 'new'} data-anchor={key}>{node}</div>;
    });
  };

  const renderItem = (item: Item, index: number) => {
    if (item.kind === 'gap') return <GapRow key={item.row.key} row={item.row} onExpand={expand} />;
    if (item.kind === 'skip') return <SkipRow key={item.row.key} row={item.row} />;
    if (item.kind === 'line') {
      const line = lines[item.index];
      const selected = (line.t !== '-' && inRange(selection, 'new', line.n)) || (line.t === '-' && inRange(selection, 'old', line.o));
      return (
        <React.Fragment key={`l${item.index}`}>
          <UnifiedLine line={line} selected={selected} selectable={selectable} changeStart={changeStarts.has(index)} {...cellOf(line, item.index)} />
          {slots(item)}
        </React.Fragment>
      );
    }
    const { left, right } = item.pair;
    const leftLine = left === undefined ? undefined : lines[left];
    const rightLine = right === undefined ? undefined : lines[right];
    // A context line's left half shows the old side's text: the same text, so the new tokens fit.
    const leftCell = leftLine ? cellOf(leftLine, left!) : NO_CELL;
    const rightCell = rightLine ? cellOf(rightLine, right!) : NO_CELL;
    return (
      <React.Fragment key={`p${left ?? ''}-${right ?? ''}`}>
        <SplitRow
          left={leftLine}
          right={rightLine}
          leftTokens={leftCell.tokens}
          rightTokens={rightCell.tokens}
          leftSegs={leftCell.segs}
          rightSegs={rightCell.segs}
          leftFoldOpen={!!leftLine && openFolds.has(`old${foldKeyOf(leftLine)}`)}
          rightFoldOpen={!!rightLine && openFolds.has(`new${foldKeyOf(rightLine)}`)}
          onOpenFold={openFold}
          leftSelected={!!leftLine && leftLine.t !== '+' && inRange(selection, 'old', leftLine.o)}
          rightSelected={!!rightLine && rightLine.t !== '-' && inRange(selection, 'new', rightLine.n)}
          selectable={selectable}
          changeStart={changeStarts.has(index)}
        />
        {slots(item)}
      </React.Fragment>
    );
  };

  const rootClass = ['diff-view', className].filter(Boolean).join(' ');
  if (binary || folded || !showLines) {
    return (
      <div className={rootClass} data-state={binary ? 'binary' : folded ? 'folded' : 'empty'} role={ariaLabel ? 'group' : undefined} aria-label={ariaLabel}>
        <div className="diff-view__note">
          {binary ? <span>Binary file</span> : null}
          {!binary && !folded ? <span>No line changes</span> : null}
          {folded && generated ? <span className="diff-view__tag">Generated</span> : null}
          {folded ? (
            <>
              <span className="diff-view__stat"><span data-kind="add">+{counts.additions}</span> <span data-kind="del">−{counts.deletions}</span></span>
              <Button size="sm" onClick={() => load('diff')}>Load diff</Button>
            </>
          ) : null}
        </div>
      </div>
    );
  }

  const style = {
    '--diff-ln-digits': `${digits}ch`,
    ...(viewport ? { '--diff-viewport': `${viewport}px` } : {}),
  } as React.CSSProperties;

  let body: React.ReactNode;
  if (!windowed) body = items.map(renderItem);
  else {
    const measured = [...heightsRef.current.heights.entries()];
    const measuredItems = measured.reduce((sum, [chunk]) => sum + Math.min(CHUNK_ITEMS, items.length - chunk * CHUNK_ITEMS), 0);
    const perItem = measuredItems > 0 ? measured.reduce((sum, [, height]) => sum + height, 0) / measuredItems : ESTIMATED_ROW_PX;
    body = Array.from({ length: chunkCount }, (_, chunk) => {
      const start = chunk * CHUNK_ITEMS;
      const end = Math.min(items.length, start + CHUNK_ITEMS);
      const rendered = nearChunks.has(chunk) || pinnedChunks.has(chunk);
      const height = heightsRef.current.heights.get(chunk) ?? Math.round((end - start) * perItem);
      return (
        <div key={chunk} data-diff-chunk={chunk} data-rendered={rendered ? '' : undefined} style={rendered ? undefined : { height }}>
          {rendered ? items.slice(start, end).map((item, i) => renderItem(item, start + i)) : null}
        </div>
      );
    });
  }

  return (
    // Clicks on line numbers are delegated here; each number is its own button.
    <div ref={rootRef} className={rootClass} data-layout={layout} data-wrap={wrap ? 'on' : 'off'} style={style}
      onClick={onClick} onMouseDown={onMouseDown} role={ariaLabel ? 'group' : undefined} aria-label={ariaLabel}>
      {body}
    </div>
  );
}
