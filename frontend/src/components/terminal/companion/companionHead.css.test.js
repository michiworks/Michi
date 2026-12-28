import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// jsdom applies no stylesheet, so these read the sheet.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'companion.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');

it('moves the face only while it works, and flattens it on a failure (owner 2026-12-23)', () => {
  expect(css).toContain(".companion-face[data-state='working'] .companion-face__eyes { transform: translate(7px, 3px); animation: companion-face-scan var(--t-loop-slow) var(--t-ease) infinite; }");
  expect(css).toContain(".companion-face[data-state='failed'] .companion-face__body { transform: scale(1.05, 0.88); }");
  // One loop, with one user: nothing moves at rest, on a failure or off.
  expect(css.split('companion-face-scan')).toHaveLength(3);
  expect(css).toContain(".companion-face[data-state='off'] { color: var(--term-faint); }");
});

it('keeps a tab as wide as its heavier, selected form, so selecting moves nothing (ST-23)', () => {
  expect(css).toContain(".companion-tab__label::after { content: attr(data-label); grid-area: 1 / 1; height: 0; visibility: hidden; font-weight: 500; }");
  expect(css).toContain(".companion-tab[aria-selected='true'] .companion-tab__label { font-weight: 500; }");
  expect(css).not.toContain('t-underline-tab');
});

it('lays the header as one 44px row, 46px on a phone with the status on a line of its own', () => {
  expect(css).toContain('.companion-head__row { display: flex; align-items: center; gap: 10px; min-width: 0; height: 44px; padding: 0 9px 0 14px; }');
  expect(css).toContain('.companion-head[data-compact] .companion-head__row { flex-wrap: wrap; row-gap: 0; height: auto; min-height: 46px; padding: 0 4px 0 14px; }');
  expect(css).toContain('.companion-head[data-compact] .companion-head__status { order: 9; flex: 0 0 100%;');
  // The words give way before the name; the tabs never do.
  expect(css).toContain('.companion-head__status { flex: 1 1 0; min-width: 0;');
  expect(css).toContain('.companion-tabs { flex: none;');
  // No Needs you button, and no line under the header.
  expect(css).not.toContain('companion-needs-pill');
  expect(css).not.toMatch(/\.companion-head \{[^}]*border-bottom/);
});
