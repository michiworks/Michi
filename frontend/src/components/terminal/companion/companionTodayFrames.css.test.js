import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Owner 2026-12-23 (mock michi-home, items 4 and 5): Today's head is a small
// heading, a group has no frame and no line between its rows, and a row's
// icon has no tile. The phone follows the desktop (mock michi-phone, place 7):
// no rule under the phone layout's condition gives Today its old look back.
// The head, the groups' headings and the icons start on one left edge.
// jsdom applies no stylesheet, so this reads the sheet; CompanionToday.test.tsx
// holds the head's words.
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'companion.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';

/** Every innermost rule of the sheet, with the at-rule it sits in. */
function rules(text) {
  const found = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '{') { stack.push({ head: text.slice(start, i).trim(), at: i }); start = i + 1; }
    else if (text[i] === '}') {
      const open = stack.pop();
      const body = text.slice(open.at + 1, i);
      if (!body.includes('{')) found.push({ selector: open.head.replace(/\s+/g, ' '), body: body.replace(/\s+/g, ' ').trim(), media: stack.map((s) => s.head).join(' ') });
      start = i + 1;
    } else if (text[i] === ';' && stack.length === 0) start = i + 1;
  }
  return found;
}
const all = rules(css);
const base = all.filter((rule) => rule.media === '');
const phone = all.filter((rule) => rule.media === PHONE);
const only = (list, selector) => {
  const hits = list.filter((rule) => rule.selector === selector);
  expect(hits, selector).toHaveLength(1);
  return hits[0].body;
};
const sets = (property) => new RegExp(`(?<![-\\w])${property}\\s*:`);
const parts = (rule) => rule.selector.split(/,(?![^(]*\))/).map((part) => part.trim());
/** A hairline between rows: an absolutely placed 1px pseudo-element of a group's rows. */
const isDivider = (rule) => /::(after|before)/.test(rule.selector) && rule.body.includes('height: 1px;')
  && /companion-(group|fold__body|members)/.test(rule.selector);
/** A rule about Today's head, groups, folds, rows, lines or reminders. */
const isToday = (rule) => /\.companion-(today|group|fold|row|line|members|reminder)/.test(rule.selector);
/** A px length of a rule, by property. */
const px = (body, property) => {
  const match = body.match(new RegExp(`(?<![-\\w])${property}: (\\d+)px;`));
  expect(match, `${property} in "${body}"`).toBeTruthy();
  return Number(match[1]);
};
/** The left side of a margin or padding shorthand, in px. */
const leftOf = (body, property) => {
  const match = body.match(new RegExp(`(?<![-\\w])${property}: ([^;]+);`));
  expect(match, `${property} in "${body}"`).toBeTruthy();
  const sides = match[1].split(' ').map((side) => Number(side.replace('px', '')));
  return sides.length === 4 ? sides[3] : sides.length === 1 ? sides[0] : sides[1];
};

describe('Today’s head', () => {
  it('leaves its size, weight, colour and tracking to .t-small-heading, and keeps the count in tabular figures', () => {
    const head = only(all, '.companion-today__head');
    for (const property of ['font-size', 'font-weight', 'color', 'letter-spacing', 'display']) expect(head).not.toMatch(sets(property));
    expect(only(all, '.companion-today__count')).toBe('font-variant-numeric: tabular-nums;');
  });
});

describe('the phone layout', () => {
  it('has no rule of its own for Today: it draws the desktop’s head, groups and icons', () => {
    expect(phone.filter(isToday).map((rule) => rule.selector)).toEqual([]);
  });
});

describe('a group of Today’s rows', () => {
  it('has no frame and no line between its rows, under any condition', () => {
    expect(all.filter((rule) => parts(rule).includes('.companion-group') && sets('border').test(rule.body))).toEqual([]);
    expect(all.filter(isDivider).map((rule) => rule.selector)).toEqual([]);
  });
});

describe('a row’s icon', () => {
  it('has no tile: the glyph alone, muted for every source, in its 32px box', () => {
    const icon = only(all, '.companion-row__icon');
    expect(icon).toContain('width: 32px; height: 32px;');
    expect(icon).toContain('color: var(--term-muted);');
    expect(icon).not.toMatch(sets('background'));
    // No source and no severity colours it.
    expect(all.filter((rule) => rule.selector.includes('.companion-row__icon') && rule.selector !== '.companion-row__icon' && rule.selector !== '.companion-row__icon > svg')).toEqual([]);
  });

  it('marks an item that interrupts in amber on its time instead, unless a check marks the row', () => {
    expect(only(all, ".companion-row[data-now] .companion-row__age:is(:not([data-check]), [data-check='same']) > .companion-check__meta")).toBe('color: var(--term-waiting-text);');
  });
});

describe('the icons of Today’s folds and lines', () => {
  it('are the glyph alone, muted, under any condition', () => {
    for (const selector of ['.companion-fold__icon', '.companion-line__icon']) {
      const body = only(all, selector);
      expect(body, selector).not.toMatch(sets('background'));
      expect(body, selector).toContain('color: var(--term-muted);');
    }
    // No rule gives any of them a tile, by source or for the reminder row.
    expect(all.filter((rule) => /companion-(fold|line)__icon/.test(rule.selector) && sets('background').test(rule.body))).toEqual([]);
  });
});

describe('Today’s left edge', () => {
  it('starts the head, a group’s heading, a row’s icon and a fold’s icon on one line', () => {
    const head = leftOf(only(base, '.companion-today__top'), 'margin');
    const groupHeading = leftOf(only(base, '.companion-section__head'), 'margin');
    // A row's glyph sits centred in its box.
    const rowBox = only(base, '.companion-row__icon');
    expect(rowBox).toContain('place-items: center;');
    const rowGlyph = leftOf(only(base, '.companion-row__head'), 'padding') + (px(rowBox, 'width') - px(only(base, '.companion-row__icon > svg'), 'width')) / 2;
    // A fold's glyph is smaller, so its box starts it at the same inset instead of centring it.
    const foldBox = only(base, '.companion-fold__icon');
    expect(foldBox).toContain('place-items: center start;');
    const foldGlyph = leftOf(only(base, '.companion-fold__summary'), 'padding') + px(foldBox, 'padding-left');
    // A reminder's row holds the same icon box.
    const reminderGlyph = leftOf(only(base, '.companion-reminder'), 'padding') + px(foldBox, 'padding-left');
    expect({ head, groupHeading, rowGlyph, foldGlyph, reminderGlyph }).toEqual({ head: 20, groupHeading: 20, rowGlyph: 20, foldGlyph: 20, reminderGlyph: 20 });
  });
});
