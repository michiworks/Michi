import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'homeCards.css'), 'utf8');
const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';

/** The body of the phone-layout block that holds `selector`. */
function phoneBlockWith(selector) {
  for (let at = css.indexOf(PHONE); at >= 0; at = css.indexOf(PHONE, at + 1)) {
    const open = css.indexOf('{', at);
    let depth = 1;
    let end = open + 1;
    for (; depth > 0 && end < css.length; end += 1) {
      if (css[end] === '{') depth += 1;
      else if (css[end] === '}') depth -= 1;
    }
    const body = css.slice(open + 1, end - 1);
    if (body.includes(selector)) return body;
  }
  return '';
}

it('colours a Start here card’s kind by its tone', () => {
  expect(css).toMatch(/\.home-card\[data-tone='accent'\] \.home-card__kind\s*\{\s*color: var\(--term-accent-text\);/);
});

it('has no rules left for the work strip or the Jump back in cards (owner 2026-12-23: neither layout shows them)', () => {
  expect(css).not.toMatch(/\.home-work\b/);
  expect(css).not.toMatch(/\.home-card--recent\b/);
  expect(css).not.toMatch(/\.home-card__(overview|status|spinner|done|dot)\b/);
});

it('gives the phone layout’s need-you line, rows and "N more" a 44px touch height, and nothing else of its own', () => {
  const body = phoneBlockWith('.home-now__row');
  expect(body).toMatch(/\.home-now__wait\s*\{\s*height: 44px;\s*\}/);
  expect(body).toMatch(/\.home-now__row\s*\{\s*min-height: 44px;\s*align-content: center;\s*\}/);
  expect(body).toMatch(/\.home-now__more\s*\{\s*min-height: 44px;\s*\}/);
  // Sizes only: the phone takes the desktop's colours, weights and words.
  expect(body).not.toMatch(/color|font|background|display/);
});
