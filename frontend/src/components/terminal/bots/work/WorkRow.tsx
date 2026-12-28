import type { ReactNode } from 'react';
import { Row } from '../../primitives';
import { rowKeyDown } from '../../sidebar/rowKeyboard';
import { conversationRowBlock } from '../../sidebarRowStyle';
import '../../sidebar.css';
import '../../rail/rail.css';
import './workSidebar.css';

/**
 * A row of the Bots sidebar: a thread row's box, fill and keys, with a mark in
 * front. Its title carries `.sb-row-title`, which the sidebar's one title tip
 * (SidebarTitleTip) reads when the row cuts it.
 */
export function WorkRow({ label, describedBy, current = false, onOpen, mark, className, children }: {
  /** Its accessible name, when its text alone does not say enough. */
  label?: string;
  /** The ids of what else it says, when `label` is its name alone. */
  describedBy?: string;
  current?: boolean;
  onOpen: () => void;
  mark?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Row role="button" tabIndex={0} active={current} aria-current={current ? 'true' : undefined} aria-label={label} aria-describedby={describedBy}
      className={['area-side__row t-row-focus bot-row', className].filter(Boolean).join(' ')}
      style={conversationRowBlock(false)}
      onClick={onOpen} onKeyDown={(event) => rowKeyDown(event, { activate: onOpen })}>
      <span className="bot-row__mark">{mark}</span>
      {children}
    </Row>
  );
}
