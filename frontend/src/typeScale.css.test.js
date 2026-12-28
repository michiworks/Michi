import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The type decisions of owner 2026-12-23. They were the desktop's first; the
// phone layout takes the same values ("the phone follows the desktop"), and
// keeps only its text-size presets, none of which sets a step under 13px.
// jsdom applies no stylesheet, so these read the sheets.
const here = dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(join(here, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const index = read('index.css');
const mobile = read('components/terminal/mobile.css');
const companion = read('components/terminal/companion/companion.css');

const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';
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
      if (!body.includes('{')) found.push({ selector: open.head.replace(/\s+/g, ' '), body: body.replace(/\s+/g, ' ').trim(), media: stack.map((s) => s.head).join(' '), at: open.at });
      start = i + 1;
    } else if (css[i] === ';' && stack.length === 0) start = i + 1;
  }
  return found;
}
const find = (css, selector, media) => rules(css).filter((rule) => rule.selector === selector && (media === undefined || rule.media === media));
const only = (css, selector, media) => {
  const hits = find(css, selector, media);
  expect(hits, `${selector} in ${media ?? 'any block'}`).toHaveLength(1);
  return hits[0];
};
/** The px sizes a rule gives to the type steps (--fs-*) and the phone preset's text steps (--pt-*, not its icon sizes). */
const textSteps = (body) => [...body.matchAll(/(--fs-[\w-]+|--pt-(?:body|composer|title|row|sub|tab)):\s*([\d.]+)px/g)].map(([, name, px]) => [name, Number(px)]);

describe('the type scale', () => {
  it('reads its four small steps at 13px and keeps the steps above them', () => {
    const root = rules(index).find((rule) => rule.selector === ':root' && rule.body.includes('--fs-md:'));
    const step = (name) => root.body.match(new RegExp(`--fs-${name}:\\s*([^;]+);`))[1];
    expect(['2xs', 'xs', 'sm', 'md'].map(step)).toEqual(['13px', '13px', '13px', '13px']);
    expect(['lg', 'xl', '2xl'].map(step)).toEqual(['13px', '14px', '16px']);
  });

  it('sets no text step under 13px on the phone: not in a text-size preset, not in a drawer', () => {
    // Replaces "the phone's smallest text is 12px" (2026-11-29, 2026-12-08, and the pin of 2026-12-23).
    expect(find(mobile, 'html:root')).toEqual([]);
    const stepped = rules(mobile).filter((rule) => textSteps(rule.body).length > 0);
    // The three presets and the three drawer blocks, all under the phone layout's condition.
    expect(stepped.map((rule) => rule.selector)).toEqual([
      'html',
      "html[data-phone-text='m']",
      "html[data-phone-text='l']",
      '.drawer-shell-panel[data-phone] > :not(.ui-overlay-header, .page-view-content)',
      "html[data-phone-text='m'] .drawer-shell-panel[data-phone] > :not(.ui-overlay-header, .page-view-content)",
      "html[data-phone-text='l'] .drawer-shell-panel[data-phone] > :not(.ui-overlay-header, .page-view-content)",
    ]);
    for (const rule of stepped) {
      expect(rule.media, rule.selector).toBe(PHONE);
      for (const [name, px] of textSteps(rule.body)) expect(px, `${rule.selector} ${name}`).toBeGreaterThanOrEqual(13);
    }
    // 小 and 中 read the scale as :root sets it; 大 steps it up 1px from md on, its captions at the floor.
    expect(textSteps(only(mobile, 'html', PHONE).body).filter(([name]) => name.startsWith('--fs-'))).toEqual([]);
    expect(textSteps(only(mobile, "html[data-phone-text='m']", PHONE).body).filter(([name]) => name.startsWith('--fs-'))).toEqual([]);
    const large = only(mobile, "html[data-phone-text='l']", PHONE);
    expect(large.body).toContain('--fs-2xs: 13px; --fs-xs: 13px; --fs-sm: 13px; --fs-md: 14px; --fs-lg: 14px; --fs-xl: 15px; --fs-2xl: 17px; --fs-3xl: 19px;');
    // Nothing outside the phone layout restates a small step.
    const elsewhere = [...rules(index), ...rules(mobile), ...rules(companion)]
      .filter((rule) => /--fs-(2xs|xs|sm|md):/.test(rule.body) && rule.media !== PHONE && rule.selector !== ':root');
    expect(elsewhere.map((rule) => rule.selector)).toEqual([]);
  });
});

describe('a title', () => {
  it('sets a pane caption’s title at 14px semibold, on a phone too', () => {
    expect(only(index, '.pane-caption__title').body).toBe('font-size: var(--fs-xl); font-weight: 600;');
    expect(rules(mobile).filter((rule) => rule.selector.includes('.pane-caption__title'))).toEqual([]);
  });

  it('sets the Michi panel’s name at 14px semibold, in the phone’s one row too', () => {
    expect(only(companion, '.companion-head__name').body).toMatch(/^font-size: var\(--fs-xl\); font-weight: 600;/);
    // The phone's row sets nothing of the name's own (owner 2026-12-23: one row for both layouts).
    expect(rules(companion).filter((rule) => rule.selector.includes('[data-compact] .companion-head__name'))).toEqual([]);
  });
});

describe('small headings', () => {
  it('reads Home’s captions at --fs-xs, 500, muted: 13px on the desktop and in every phone preset', () => {
    const home = read('components/terminal/content/home/michiHome.css');
    expect(only(home, '.michi-home-eyebrow, .michi-home-caption').body).toBe('color: var(--term-muted); font-size: var(--fs-xs); font-weight: 500; white-space: nowrap;');
  });

  it('reads Today’s group heading the same way', () => {
    const michi = read('components/terminal/content/michi.css');
    expect(only(michi, '.michi-section-label__text').body).toMatch(/^color: var\(--term-muted\); font-size: var\(--fs-xs\); font-weight: 500;/);
  });
});

describe('boxes that hold the small text', () => {
  it('gives a pill the room 13px text needs, the same on a phone', () => {
    // --fs-2xs is 13px in every scope: text and 2px. (A panel tab's count is a plain number now, with no pill.)
    const badge = only(companion, '.companion-topbar-btn__badge').body;
    expect(badge).toContain('--badge: calc(var(--fs-2xs) + 2px);');
    expect(badge).toContain('height: var(--badge);');
    expect(only(read('components/terminal/content/page/michiPage.css'), '.michi-doc-edited').body).toContain('line-height: calc(var(--fs-2xs) + 2px);');
    // --fs-md differs between phone presets, so this one is pinned by name; the phone no longer shortens it.
    expect(only(read('components/terminal/content/michi.css'), '.michi-app-badge').body).toContain('line-height: 15px;');
    expect(rules(mobile).filter((rule) => rule.selector.includes('.michi-app-badge'))).toEqual([]);
  });
});
