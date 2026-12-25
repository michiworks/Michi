import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// jsdom applies no stylesheet, so this reads the sheet.
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'sidebar.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');

it('rests the row\'s buttons faint on the desktop and in the phone drawer (owner 2026-12-23)', () => {
  // One rule for both: the desktop row's +, the drawer's Search and New thread.
  // One class deep, so .t-icon-btn's hover and press still set the colour.
  expect(css).toContain('.sidebar-view-search { position: relative; margin-left: auto; flex: none; width: 26px; height: 26px; color: var(--term-faint); }');
  expect(css).not.toContain('[data-new-thread]) .sidebar-view-search');
});
