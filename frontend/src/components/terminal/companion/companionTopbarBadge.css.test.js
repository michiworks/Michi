import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Owner 2026-12-23: the Michi button draws no count and no dot, on the desktop
// or the phone (the phone follows the desktop; this replaces "the phone layout
// draws the number as before"). jsdom applies no stylesheet, so this reads the
// sheets; CompanionNotifications.test.tsx holds the label.
const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '../../..');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const sheets = readdirSync(src, { recursive: true })
  .filter((file) => String(file).endsWith('.css'))
  .map((file) => ({ file: relative(src, join(src, String(file))).replace(/\\/g, '/'), css: strip(readFileSync(join(src, String(file)), 'utf8')) }));

const COMPANION = 'components/terminal/companion/companion.css';
const BADGE = '.companion-topbar-btn__badge';

/** Every innermost rule of a sheet, with the at-rule it sits in. */
function rules(css) {
  const found = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < css.length; i += 1) {
    if (css[i] === '{') { stack.push({ head: css.slice(start, i).trim(), at: i }); start = i + 1; }
    else if (css[i] === '}') {
      const open = stack.pop();
      const body = css.slice(open.at + 1, i);
      if (!body.includes('{')) found.push({ selector: open.head.replace(/\s+/g, ' '), body: body.replace(/\s+/g, ' ').trim(), media: stack.map((s) => s.head).join(' ') });
      start = i + 1;
    } else if (css[i] === ';' && stack.length === 0) start = i + 1;
  }
  return found;
}
/** Every rule, in any sheet, that sets whether the badge is drawn. */
const drawing = sheets.flatMap(({ file, css }) => rules(css)
  .filter((rule) => rule.selector.includes(BADGE) && /(?<![-\w])(display|visibility|opacity|content-visibility)\s*:/.test(rule.body))
  .map((rule) => ({ file, selector: rule.selector, media: rule.media, body: rule.body })));

describe('the count on the top bar’s Michi button', () => {
  it('is not drawn', () => {
    const base = drawing.filter((rule) => rule.media === '');
    expect(base.map((rule) => `${rule.file} ${rule.selector}`)).toEqual([`${COMPANION} ${BADGE}`]);
    expect(base[0].body).toMatch(/(?<![-\w])display: none;/);
  });

  it('is drawn under no condition: the phone layout shows no number either', () => {
    expect(drawing.filter((rule) => rule.media !== '')).toEqual([]);
  });
});
