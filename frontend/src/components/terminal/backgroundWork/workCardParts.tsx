import type React from 'react';
import type { CardLeafState } from './workflowCardModel';
import { CheckIcon, CloseIcon } from '../icons';

/** The corners of a box inside a card: the card's, capped at 6px. */
export const INNER_RADIUS = 'min(6px, var(--term-composer-radius, 0px))';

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
