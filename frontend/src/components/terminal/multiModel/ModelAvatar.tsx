import React from 'react';
import { CheckIcon, CloseIcon } from '../icons';
import { runtimeGlyph } from './multiModelPresentation';
import './ModelAvatar.css';

/** Whether the model answered, or failed: the badge at an avatar's corner. */
export type AvatarBadge = 'ok' | 'fail';

/**
 * A model's mark: its runtime's letter in the runtime's colour, in a round tint of that
 * colour (a square box read as a close button for Codex's X). 22px, or 18px `small`.
 */
export function ModelAvatar({ runtimeId, label, small, badge }: {
  runtimeId: string;
  label: string;
  small?: boolean;
  badge?: AvatarBadge;
}) {
  const glyph = runtimeGlyph(runtimeId, label);
  return (
    <span
      aria-hidden
      className={small ? 'mm-avatar mm-avatar--sm' : 'mm-avatar'}
      style={{ '--avatar': glyph.color } as React.CSSProperties}
    >
      {glyph.letter}
      {badge && <span className="mm-avatar__badge" data-badge={badge}>{badge === 'ok' ? <CheckIcon size={8} /> : <CloseIcon size={8} />}</span>}
    </span>
  );
}

/** Avatars side by side, each a little over the last. */
export function AvatarStack({ children }: { children: React.ReactNode }) {
  return <span className="mm-avatars">{children}</span>;
}
