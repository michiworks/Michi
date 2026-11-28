import type React from 'react';

/**
 * A double-click that zooms a sidebar row's conversation: on the row's body,
 * not on a control inside it (its caret, ⋯ or rename field, whose clicks
 * don't open the row), and without the ⌘, Ctrl or ⇧ that make its clicks
 * select.
 */
export function isRowBodyDoubleClick(event: React.MouseEvent<HTMLElement>): boolean {
  if (event.metaKey || event.ctrlKey || event.shiftKey) return false;
  const control = event.target instanceof Element
    ? event.target.closest('button, input, textarea, .t-caret-hit, [data-own-press]')
    : null;
  return !control || control === event.currentTarget || !event.currentTarget.contains(control);
}
