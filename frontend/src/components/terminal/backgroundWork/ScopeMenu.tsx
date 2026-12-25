import React, { useRef } from 'react';
import { AnimatePresence } from 'motion/react';
import { useWidthSettle } from '../../../motion/useWidthSettle';
import { useReducedMotion } from '../../../hooks/useReducedMotion';
import { ActionMenu } from '../../ui/ActionMenu';
import { useOverlaySwap } from '../../ui/useOverlaySwap';
import { LabelSwap } from '../agentBlockMotion';
import { CheckIcon } from '../icons';

export type WorkScope = 'conversation' | 'thread';

const SCOPES: Array<{ value: WorkScope; label: string }> = [
  { value: 'conversation', label: 'This chat' },
  { value: 'thread', label: 'Whole thread' },
];

/** The scope, as a quiet menu at the header's end: secondary to what it lists. */
export function ScopeMenu({ scope, onChange, open, onOpenChange }: {
  scope: WorkScope;
  onChange: (scope: WorkScope) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const swap = useOverlaySwap(scope);
  const reduced = useReducedMotion();
  useWidthSettle(anchor, String(swap.move));
  React.useLayoutEffect(() => {
    const chip = anchor.current;
    if (!swap.animate && chip?.hasAttribute('data-width-settling')) {
      chip.getAnimations().forEach(animation => animation.cancel());
    }
  }, [swap]);
  const label = SCOPES.find((entry) => entry.value === scope)?.label ?? '';
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Show background work for: ${label}`}
        onClick={() => onOpenChange(!open)}
        className="t-hover-bg-alt background-work-scope"
      >
        {reduced ? label : <LabelSwap key={swap.generation} k={scope}>{label}</LabelSwap>}
        <span aria-hidden style={{ fontSize: 'var(--fs-2xs)' }}>▾</span>
      </button>
      <AnimatePresence>{open && anchor.current && (
        <ActionMenu
          key="scope"
          anchor={anchor.current}
          onClose={() => onOpenChange(false)}
          label="Show background work for"
          width={208}
          items={SCOPES.map(({ value, label: text }) => ({
            id: value,
            label: text,
            checked: value === scope,
            icon: <span aria-hidden style={{ width: 14, flexShrink: 0, display: 'inline-flex', justifyContent: 'center', color: 'var(--term-accent)' }}>{value === scope && <CheckIcon size="sm" />}</span>,
            onSelect: () => onChange(value),
          }))}
        />
      )}</AnimatePresence>
    </>
  );
}
