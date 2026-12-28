import React from 'react';
import { ListHoverTip } from '../../ui/Popover';
import { clipped } from '../ContextItem';
import { sidebarRowGeom } from '../sidebarRowStyle';

/** The row an event is on. A button inside a row (⋯, a caret) speaks for itself. */
function rowOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element && !target.closest('button') ? target.closest<HTMLElement>('.t-row-hover') : null;
}

/** The row's title, when the row cuts it and its menu is closed. */
function cutTitle(row: HTMLElement): React.ReactNode {
  const title = row.querySelector<HTMLElement>('.sb-row-title');
  return title && clipped(title) && !row.querySelector('.row-kebab.is-open')
    ? <span style={{ display: 'block', maxWidth: 'min(420px, 50vw)', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{title.textContent}</span>
    : null;
}

/**
 * The full title of a sidebar row that cuts it: on hover, and at once for
 * keyboard focus (HoverTip's rules, TR-14). It opens beside the sidebar, so it
 * covers neither the row's ⋯ nor its state. One tip serves every row: an old
 * conversation opened from ⌘K lists thousands of rows, which each mount only
 * what they show. The row's accessible name already is its full title.
 */
export function SidebarTitleTip({ sidebarRef }: { sidebarRef: React.RefObject<HTMLElement | null> }) {
  return <ListHoverTip listRef={sidebarRef} itemOf={rowOf} labelOf={cutTitle} side="right" offset={sidebarRowGeom().inset + 8} />;
}
