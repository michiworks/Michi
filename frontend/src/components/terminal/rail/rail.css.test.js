import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// jsdom applies no stylesheet, so this reads the sheet.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'rail.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const body = (selector) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).replace(/\s+/g, ' ').trim();
};

it('marks the area in view with the ink on a raised step, not with the accent (owner 2026-12-22)', () => {
  const current = body(".area-rail__btn[aria-current='page'],\n.area-rail__btn[aria-expanded='true']");
  expect(current).toBe('background: var(--term-alt2); color: var(--term-fg);');
  // Resting and hovered icons are as they were.
  expect(body('.area-rail__btn')).toContain('color: var(--term-faint);');
  expect(body('.area-rail__btn:hover')).toBe('background: var(--term-hover-bg, var(--term-alt)); color: var(--term-fg);');
});

it('marks the phone drawer\'s open area in the ink too: a selected tab\'s pill, no accent', () => {
  const tab = body(".area-tabs__btn:active,\n.area-tabs__btn[aria-current='page'],\n.area-tabs__btn[aria-expanded='true']");
  expect(tab).toBe('background: var(--term-alt); color: var(--term-fg);');
  // The tabs' label is the phone preset's tab step, which is never under 13px (mobile.css).
  expect(body('.area-tabs__btn')).toContain('font-size: var(--pt-tab, var(--fs-2xs));');
});

it('says a failed scheduled job needs you in the waiting text hue on the desktop (owner 2026-12-23)', () => {
  expect(body('.scheduled-side__failed[data-needs-you]')).toBe('color: var(--term-waiting-text);');
  // The phone's "Failed" carries no data-needs-you and keeps the danger text colour.
  expect(body('.scheduled-side__failed')).toBe('color: var(--term-danger-text);');
});
