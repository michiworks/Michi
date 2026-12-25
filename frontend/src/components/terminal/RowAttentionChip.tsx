import { motion } from 'motion/react';
import { DUR, EASE } from '../../motion/tokens';
import React from 'react';
import type { RowAttention } from '../../state/sidebarSelectors';
import { WORKFLOW_CHIP, WORKFLOW_NEEDS_YOU_CHIP } from './workflows/workflowPresentation';

/**
 * The word and the hue per state are the workflow surfaces' own
 * (workflowPresentation), so "Needs you" and "Failed" read the same in a
 * sidebar row as on a run card.
 */
const ATTENTION_CHIP: Record<Exclude<RowAttention, 'none'>, { label: string; color: string }> = {
  waiting: WORKFLOW_NEEDS_YOU_CHIP,
  failed: WORKFLOW_CHIP.failed,
  paused: WORKFLOW_CHIP.paused,
};

/**
 * What the state adds to the row's name for a screen reader. The chip itself
 * is `aria-hidden`: a row carries one `aria-label` (its title), which would
 * hide the chip's words anyway.
 */
const ATTENTION_LABEL: Record<Exclude<RowAttention, 'none'>, string> = {
  waiting: 'needs you',
  failed: 'last turn failed',
  paused: 'paused until signed in',
};

/** The row's name plus its state, for `aria-label`; `asks`, what a waiting row says it waits for. */
export function attentionLabel(parts: ReadonlyArray<string | false | undefined>, attention: RowAttention, asks?: string): string {
  const state = attention !== 'none' && `${ATTENTION_LABEL[attention]}${asks ? `: ${asks}` : ''}`;
  return [...parts, state].filter(Boolean).join(', ');
}

/**
 * A sidebar row's state, in words and no fill: a turn waiting on you, a
 * last turn that failed, or one paused until its machine is signed in again
 * (R2, see RowAttention). Nothing in every other state —
 * running, open and unread stay the rail's and the dot's job.
 *
 * A two-line card row puts it on its workspace line after a `·` (`sep`), so
 * the title keeps the row's width and the row's end is left to its rail and
 * ⋯. A one-line row puts it after its title, where the hover ⋯ lands unless
 * the row keeps that room; there it `yields`, hidden while the ⋯ shows.
 * `label` replaces the state's own word, as a Recent row's question does.
 */
export function RowAttentionChip({ attention, sep = false, yields = false, label }: {
  attention: RowAttention;
  sep?: boolean;
  yields?: boolean;
  label?: string;
}) {
  const previous = React.useRef(attention);
  const arriving = previous.current !== attention;
  React.useLayoutEffect(() => { previous.current = attention; }, [attention]);
  if (attention === 'none') return null;
  const chip = ATTENTION_CHIP[attention];
  return (
    <>
      {sep && <span aria-hidden className="sb-attn-sep">·</span>}
      <motion.span
        key={attention}
        initial={arriving ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        transition={{ duration: DUR.brief, ease: EASE.out }}
        aria-hidden
        className="sb-attn"
        data-attn={attention}
        data-yields={yields || undefined}
        style={{ ['--sb-attn-fg' as string]: chip.color }}
      >
        {label ?? chip.label}
      </motion.span>
    </>
  );
}
