import React from 'react';
import { kbd } from '../../lib/platform';
import { HoverTip } from '../ui/Popover';
import { TOPBAR_TIP_DELAY_MS } from './TopbarIconButton';
import { SidebarIcon } from './icons';

export interface SidebarToggleButtonProps {
  collapsed: boolean;
  onToggle: () => void;
  style?: React.CSSProperties;
  /** The phone's top bar draws solid glyphs: the frame with its sidebar filled in. */
  filled?: boolean;
}

export default function SidebarToggleButton({ collapsed, onToggle, style, filled = false }: SidebarToggleButtonProps) {
  const label = collapsed ? 'Open sidebar' : 'Collapse sidebar';
  return (
    <HoverTip label={label} kbd={kbd('mod', 'B')} delayMs={TOPBAR_TIP_DELAY_MS}>
      <button
        type="button"
        onClick={onToggle}
        aria-label={label}
        // The button discloses the sidebar: expanded while it is open.
        aria-expanded={!collapsed}
        // Its colours and hover are .t-sidebar-toggle's (index.css).
        style={{
          width: 26,
          height: 26,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 'var(--ui-radius)',
          cursor: 'pointer',
          padding: 0,
          flexShrink: 0,
          ...style,
        }}
        className="t-sidebar-toggle"
      >
        <SidebarIcon size="md" filled={filled} />
      </button>
    </HoverTip>
  );
}
