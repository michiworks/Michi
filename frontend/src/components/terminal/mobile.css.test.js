import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'mobile.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

it('leaves the composer family its shared corner on the phone', () => {
  const shared = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../index.css'), 'utf8');
  expect(shared).toMatch(/--term-composer-radius:\s*var\(--ui-radius\)/);
  expect(css).not.toMatch(/--term-composer-radius:/);
});

it('keeps the disabled send plate visible at rest', () => {
  expect(css).not.toMatch(/\[data-collapsed\][^{]*\.t-action-btn:disabled\s*\{[^}]*display:\s*none/);
});

it('rests the phone top bar\'s glyphs and the drawer\'s › as the desktop does (owner 2026-12-23)', () => {
  // Nothing hands --term-mid back: the buttons' own rules (index.css, companion.css) set --term-faint.
  expect(css).not.toMatch(/\.terminal-topbar[^{]*\{[^}]*color:\s*var\(--term-mid\)/);
  expect(css).not.toContain('--sb-caret-color');
  // The title's ⌄ and the collapsed tools menu are the bar's own two.
  expect(css).toMatch(/\.mobile-pane-trigger \{[^}]*color: var\(--term-faint\);/);
  expect(css).toContain('.terminal-topbar .workspace-toolbar__trigger { color: var(--term-faint); }');
});
