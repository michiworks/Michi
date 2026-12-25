import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The approval choices' rules (index.css, .t-permission-decision): one look on both layouts (owner 2026-12-23).
const here = dirname(fileURLToPath(import.meta.url));
const read = (path) => readFileSync(join(here, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const index = read('../../index.css');
const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';

describe('the approval rules in the stylesheets', () => {
  it('keep no rule of the phone\'s old look: the declines-first groups and the three buttons alike', () => {
    for (const css of [index, read('mobile.css')]) expect(css).not.toMatch(/\.t-permission-(?:group|choice(?!s))/);
    expect(index).toMatch(/\.t-permission-choices\s*\{/);
  });

  it('on the phone give Allow once and Deny half the row each and a lasting choice its own line', () => {
    const at = index.indexOf('.t-permission-choices > .t-permission-decision--primary');
    expect(at).toBeGreaterThan(0);
    const start = index.lastIndexOf('@media', at);
    expect(index.slice(start, start + PHONE.length)).toBe(PHONE);
    const block = index.slice(start + PHONE.length, index.indexOf('\n}', start));
    expect(block).toMatch(/\.t-permission-choices > \.t-permission-decision--primary,\s*\.t-permission-choices > \.t-permission-decision--secondary,[^{]*\{\s*flex: 1 1 0;/);
    expect(block).toMatch(/\.t-permission-choices > \.t-permission-decision--lasting,[^{]*\{\s*flex: 0 0 100%;/);
    // The touch height stays the decision's own (--btn-decision-h): the block sets no height.
    expect(block).not.toMatch(/height/);
    // No hover on a phone, and no universal selector after a sibling combinator.
    expect(block).not.toMatch(/:hover|[+~]\s*\*/);
  });
});
