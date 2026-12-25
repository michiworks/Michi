import { useId, type ReactNode } from 'react';
import { TurningChevronRightIcon } from './icons';

/**
 * A one-line note in the transcript whose text folds open under it: an
 * answer to a card, a plan's results, a scheduled or automatic prompt
 * (UX-PD-02). The whole line toggles and its › turns 90°. The › is the
 * line's button, named by the caption; its ::after covers the line, and a
 * link in the caption sits above it (ST-20, index.css `.t-fold-line`).
 */
export function FoldLine({ className, lead, open, onToggle, controls, children }: {
  /** The line's own layout class. */
  className: string;
  /** The mark before the caption (an icon or ↳). */
  lead: ReactNode;
  open: boolean;
  onToggle: () => void;
  /** The id of the text it folds, while that text is there. */
  controls?: string;
  children: ReactNode;
}) {
  const captionId = useId();
  return (
    <div className={`t-fold-line ${className}`}>
      {lead}
      <span id={captionId}>{children}</span>
      <button type="button" className="t-fold-line__toggle" aria-expanded={open} aria-controls={controls} aria-labelledby={captionId} onClick={onToggle}>
        <TurningChevronRightIcon size="sm" groupClassName="t-fold-line__chev" />
      </button>
    </div>
  );
}
