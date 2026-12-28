import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// jsdom applies no stylesheet, so this reads the sheet.
const here = dirname(fileURLToPath(import.meta.url));
const index = readFileSync(join(here, '../../index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');

it('grounds what I said like a card, on the phone as on the desktop (owner 2026-12-23)', () => {
  expect(index).toContain('background: var(--term-user-bubble-alt, var(--term-user-bubble-bg)); }');
  expect(index).toContain('--term-user-bubble-bg: var(--term-lift-bg);');
  // One ground for both layouts: nothing hands the phone its old 4% lift back.
  expect(index.split('.terminal-message-user { background:')).toHaveLength(1);
});
