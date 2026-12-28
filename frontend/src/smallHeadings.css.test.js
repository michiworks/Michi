import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SRC, nameOf, sourceFiles } from './designScans.shared.js';

// Owner 2026-12-23: small headings are sentence case with no tracking, 13px,
// 500, --term-muted, on the desktop and on the phone ("the phone follows the
// desktop"; the block of mobile.css that kept the phone's caps is gone).
// jsdom applies no stylesheet, so these read the sheets and the sources.
const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';
const CAPS = /text-transform:\s*uppercase|var\(\s*--ls-caps(?:-wide)?\s*[,)]/;
const INLINE_CAPS = /textTransform:\s*['"]uppercase['"]|text-transform:\s*uppercase|var\(--ls-caps(?:-wide)?[,)]/g;
const LANDING = /^components\/LandingPage/;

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
      if (!body.includes('{')) found.push({ selector: open.head.replace(/\s+/g, ' '), body: body.replace(/\s+/g, ' ').trim(), media: stack.map((s) => s.head.replace(/\s+/g, ' ')).join(' ') });
      start = i + 1;
    } else if (css[i] === ';' && stack.length === 0) start = i + 1;
  }
  return found;
}
const sheets = sourceFiles((name) => name.endsWith('.css')).map((path) => ({ name: nameOf(path), css: strip(readFileSync(path, 'utf8')) }));
const scripts = sourceFiles((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)).map((path) => ({ name: nameOf(path), text: readFileSync(path, 'utf8') }));
const sheet = (name) => sheets.find((entry) => entry.name === name).css;

/** The rules that still set caps or caps tracking outside the landing page, under any condition, each with why. */
const KEPT_RULES = {
  // (b) Data, not a label: a page's file type, set as a mono code tag.
  'components/terminal/pageview/pageview.css .pv-kind': 'the file-type tag (HTML, MARKDOWN, IMAGE…) in a page view’s header',
  'components/terminal/spaces/spaces.css .page-pane-tag': 'the same tag (PAGE) in a page pane’s header',
};
/** The same for inline styles and style strings in .tsx: file, how many, why. */
const KEPT_INLINE = {};

describe('small headings', () => {
  it('sets no rule in caps or with caps tracking, outside the landing page and the listed exceptions', () => {
    // Every rule, whatever at-rule it sits in: the phone layout's condition restores no caps.
    const found = sheets.filter(({ name }) => !LANDING.test(name)).flatMap(({ name, css }) => rules(css)
      .filter((rule) => CAPS.test(rule.body))
      .map((rule) => `${name} ${rule.selector}`));
    expect(found.sort()).toEqual(Object.keys(KEPT_RULES).sort());
  });

  it('sets no inline style or style string in caps either, outside the listed exceptions', () => {
    const found = Object.fromEntries(scripts.filter(({ name }) => !LANDING.test(name))
      .map(({ name, text }) => [name, (text.match(INLINE_CAPS) ?? []).length])
      .filter(([, count]) => count > 0));
    expect(found).toEqual(Object.fromEntries(Object.entries(KEPT_INLINE).map(([name, [count]]) => [name, count])));
  });

  it('gives the inline ones one class: 13px, 500, muted', () => {
    const own = rules(sheet('index.css')).filter((rule) => rule.selector === '.t-small-heading');
    expect(own.map((rule) => rule.body)).toEqual(['color: var(--term-muted); font-size: var(--fs-xs); font-weight: 500;']);
  });

  it('keeps both caps tracking steps defined for what still reads them', () => {
    const root = rules(sheet('index.css')).find((rule) => rule.selector === ':root' && rule.body.includes('--ls-caps:'));
    expect(root.body).toContain('--ls-caps: 0.08em; --ls-caps-wide: 0.14em;');
  });
});

describe('small headings on the phone', () => {
  it('restores no caps, tracking, weight or colour: mobile.css has no Small headings block', () => {
    const mobile = sheet('components/terminal/mobile.css');
    expect(readFileSync(`${SRC}/components/terminal/mobile.css`, 'utf8')).not.toContain('Small headings');
    expect(rules(mobile).filter((rule) => /text-transform|--ls-(?:caps|wide)/.test(rule.body)).map((rule) => rule.selector)).toEqual([]);
    // A heading the desktop set at 500 and muted is not re-weighted or re-coloured through `html .class` here.
    expect(rules(mobile).filter((rule) => rule.media === PHONE && rule.selector.startsWith('html .')).map((rule) => rule.selector)).toEqual([]);
  });

  it('sets the phone’s own headings as small headings too: Settings’ groups', () => {
    // Drawn only by the phone layout (PhoneSettingsMenu).
    const group = rules(sheet('components/terminal/pages/Settings.css')).filter((rule) => rule.selector === '.settings-phone__heading');
    expect(group.map((rule) => rule.body)).toEqual(['margin: 18px 12px 4px; color: var(--term-muted); font-size: var(--fs-xs); font-weight: 500;']);
  });
});
