import React, { useEffect } from 'react';
import type { CardLeafState } from './workflowCardModel';
import { CheckIcon, CloseIcon } from '../icons';
import { DisclosureChevron } from '../primitives';

const MONO = 'var(--font-mono)';
const ellipsis: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/**
 * What the Background work drawer's cards share. Not in
 * BackgroundWorkDrawer.tsx, which imports the cards.
 */

/* A card takes the composer's corners, like the chat's workflow card:
   square on desktop, rounded on the phone (mobile.css). Boxes inside it
   follow the card, capped at 6px. */
export const WORK_CARD: React.CSSProperties = {
  border: '1px solid var(--term-line)',
  borderRadius: 'var(--term-composer-radius, 0px)',
  background: 'color-mix(in srgb, var(--term-alt) 28%, transparent)',
  overflow: 'hidden',
  minWidth: 0,
};
export const WORK_CARD_CLASS = 'background-workflow-card';
export const INNER_RADIUS = 'min(6px, var(--term-composer-radius, 0px))';

/** A fold of one row is no shorter than the row: one stays inline. */
const FOLD_MIN = 2;

/**
 * Finished items folded behind one line (or band): the ones `folded` names
 * that are no longer active, when there are at least FOLD_MIN. The fold
 * opens on a click, or by itself while it holds the expanded item (a
 * focused finished item, or one the user expanded before it finished), and
 * then stays open, so collapsing that row does not close it under the
 * user. Closing it collapses the row it hides.
 */
export function useFinishedFold<T extends { active: boolean }>({ items, keyOf, folded, foldKey, foldOpen, onSetFold, expandedKey, onToggle }: {
  items: readonly T[];
  keyOf: (item: T) => string;
  folded: ReadonlySet<string>;
  foldKey: string;
  foldOpen: boolean;
  onSetFold: (key: string, open: boolean) => void;
  expandedKey: string | null;
  onToggle: (key: string) => void;
}) {
  const keyed = items.map((item) => ({ item, key: keyOf(item) }));
  const tucked = keyed.filter(({ item, key }) => !item.active && folded.has(key));
  const folds = tucked.length >= FOLD_MIN;
  const inline = folds ? keyed.filter((entry) => !tucked.includes(entry)) : keyed;
  const holdsExpanded = folds && expandedKey !== null && tucked.some(({ key }) => key === expandedKey);
  useEffect(() => {
    if (holdsExpanded && !foldOpen) onSetFold(foldKey, true);
  }, [holdsExpanded, foldOpen, foldKey, onSetFold]);
  const open = foldOpen || holdsExpanded;
  const toggle = () => {
    if (!open) {
      onSetFold(foldKey, true);
      return;
    }
    if (holdsExpanded && expandedKey) onToggle(expandedKey);
    onSetFold(foldKey, false);
  };
  return { inline, tucked, folds, open, toggle };
}

/**
 * A card's list band (Subagents, Commands): open, unless the user closed it
 * or it starts closed (`closedByDefault`: nothing in it has run since the
 * drawer opened). `closedKey` and `openedKey` record the user's choice in
 * `openFolds`, so a default that changes does not turn it around. The band
 * opens by itself while it holds the expanded row (the item the drawer
 * opened on), and then stays open. Closing it collapses that row.
 */
export function useListBand({ closedKey, openedKey, closedByDefault, rowKeys, openFolds, onSetFold, expandedKey, onToggle }: {
  closedKey: string;
  openedKey: string;
  closedByDefault: boolean;
  rowKeys: readonly string[];
  openFolds: ReadonlySet<string>;
  onSetFold: (key: string, open: boolean) => void;
  expandedKey: string | null;
  onToggle: (key: string) => void;
}) {
  const closed = openFolds.has(closedKey);
  const opened = openFolds.has(openedKey);
  const holdsExpanded = expandedKey !== null && rowKeys.includes(expandedKey);
  const open = holdsExpanded || opened || (!closed && !closedByDefault);
  useEffect(() => {
    if (holdsExpanded && !opened) {
      onSetFold(closedKey, false);
      onSetFold(openedKey, true);
    }
  }, [holdsExpanded, opened, closedKey, openedKey, onSetFold]);
  const toggle = () => {
    if (open && holdsExpanded && expandedKey) onToggle(expandedKey);
    onSetFold(open ? openedKey : closedKey, false);
    onSetFold(open ? closedKey : openedKey, true);
  };
  return { open, toggle };
}

export const GLYPH_BOX: React.CSSProperties = { width: 10, flexShrink: 0, display: 'inline-flex', justifyContent: 'center', alignItems: 'center', alignSelf: 'center', lineHeight: 1 };

/** A row's state mark. Running is a card's default: the chip carries the one running light, and the column stays empty. */
export function StateGlyph({ state }: { state: CardLeafState }) {
  if (state === 'failed') return <span aria-hidden style={{ ...GLYPH_BOX, color: 'var(--term-danger)' }}><CloseIcon size="sm" /></span>;
  if (state === 'completed') return <span aria-hidden style={{ ...GLYPH_BOX, color: 'var(--term-digest)' }}><CheckIcon size="sm" /></span>;
  if (state === 'cancelled') return <span aria-hidden style={GLYPH_BOX}><span style={{ width: 6, height: 6, background: 'var(--term-faint)' }} /></span>;
  if (state === 'queued' || state === 'skipped') return <span aria-hidden style={GLYPH_BOX}><span style={{ width: 6, height: 6, boxSizing: 'border-box', borderRadius: 'var(--ui-radius-pill)', border: '1px solid var(--term-faint)' }} /></span>;
  if (state === 'running') return <span aria-hidden style={GLYPH_BOX} />;
  return <span aria-hidden style={GLYPH_BOX}><span style={{ width: 6, height: 6, borderRadius: 'var(--ui-radius-pill)', background: 'var(--term-select)' }} /></span>;
}

/** Finished work is green, the Done chip's colour; running work is neutral, the chip carries the run colour. */
export const SEGMENT_COLOR: Record<CardLeafState, string> = {
  queued: 'var(--term-line)', skipped: 'var(--term-line)', running: 'color-mix(in srgb, var(--term-fg) 36%, transparent)', paused: 'var(--term-select)',
  waiting: 'var(--term-select)', completed: 'color-mix(in srgb, var(--term-digest) 82%, transparent)',
  failed: 'var(--term-danger)', cancelled: 'var(--term-faint)',
};

/**
 * One segment per item, up to 48; none draws a dashed strip. `fixed` keeps
 * each segment one width, so the strip's length is the group's size.
 */
export function SegmentStrip({ segments, fixed = false }: { segments: ReadonlyArray<{ key: string; state: CardLeafState; title?: string }>; fixed?: boolean }) {
  if (segments.length === 0) {
    return <div aria-hidden style={{ height: 4, borderRadius: 'var(--ui-radius-sm)', background: 'repeating-linear-gradient(90deg, var(--term-line) 0 5px, transparent 5px 9px)' }} />;
  }
  return (
    <div aria-hidden style={{ display: 'flex', gap: 3, height: 4, minWidth: 0 }}>
      {segments.slice(0, 48).map((segment) => (
        <span key={segment.key} title={segment.title} style={{ ...(fixed ? { flex: '0 1 12px', minWidth: 2 } : { flex: 1 }), borderRadius: 'var(--ui-radius-sm)', background: SEGMENT_COLOR[segment.state], transition: 'background-color var(--t-enter) ease-out' }} />
      ))}
    </div>
  );
}

/**
 * A card band: its title, the segments of what it lists, a count, and the
 * disclosure chevron. Commands' card uses it, and the workflow card draws
 * each stage as one, its number as the `mark` before the title.
 */
export function Band({ title, mark, segments, count, label, open, controls, onClick, testId, stacked, done, attrs }: {
  title: string;
  /** Drawn before the title: a workflow stage's number. */
  mark?: React.ReactNode;
  segments: React.ReactNode;
  /** What the band says after its segments: how many, and how many failed. */
  count: { text: string; failed: number };
  label: string;
  open: boolean;
  controls: string;
  /** Absent for a band with nothing under it yet: it is a line, with no chevron. */
  onClick?: () => void;
  testId: string;
  stacked: boolean;
  /** Nothing under it runs: its title steps back like a finished phase's. */
  done: boolean;
  /** Data attributes the band carries for its card (a stage's state). */
  attrs?: Record<`data-${string}`, string | undefined>;
}) {
  const style: React.CSSProperties = {
    display: 'grid', gridTemplateColumns: 'fit-content(46%) minmax(24px, 1fr) auto 10px', alignItems: 'center', columnGap: 12,
    width: '100%', minWidth: 0, minHeight: stacked ? 44 : 36, padding: '0 16px', border: 0,
    borderBottom: open ? '1px solid var(--term-line)' : 0, borderRadius: 0, color: 'inherit', font: 'inherit', textAlign: 'left',
  };
  const content = (
    <>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        {mark}
        <span style={{ ...ellipsis, fontSize: 'var(--fs-md)', fontWeight: 600, color: done ? 'var(--term-mid)' : 'var(--term-fg)' }}>{title}</span>
      </span>
      {segments}
      <span style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-mid)', whiteSpace: 'nowrap', textAlign: 'right' }}>
        {count.text}
        {count.failed > 0 && <span style={{ color: 'var(--term-danger-text)' }}> · {count.failed} failed</span>}
      </span>
      {onClick ? <DisclosureChevron open={open} style={{ justifySelf: 'end', fontSize: 'var(--fs-xs)', color: 'var(--term-faint)' }} /> : <span />}
    </>
  );
  if (!onClick) {
    return <div role="group" data-testid={testId} {...attrs} aria-label={label} className="workflow-phase-band" style={style}>{content}</div>;
  }
  return (
    <button type="button" data-testid={testId} {...attrs} aria-expanded={open} aria-controls={open ? controls : undefined} aria-label={label}
      onClick={onClick} className="workflow-phase-band" style={style}>
      {content}
    </button>
  );
}
