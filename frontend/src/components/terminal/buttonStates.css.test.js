import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Vitest stubs CSS imports (css: false), so the stylesheets are read from
// disk; a .js test, since the frontend's TypeScript has no Node types.
const here = dirname(fileURLToPath(import.meta.url));
const css = (path) => readFileSync(join(here, path), 'utf8');
/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(sheet, selector) {
  const escaped = selector.replace(/[.():[\]-]/g, '\\$&');
  const body = new RegExp(`(?:^|\\n)\\s*${escaped} \\{([^}]*)\\}`).exec(sheet)?.[1];
  if (body === undefined) throw new Error(`no ${selector} rule`);
  return body.trim();
}

describe('button states', () => {
  it('dims the drawer card\'s buttons and links while a command is in flight, as the chat card it copies does', () => {
    const drawer = css('backgroundWork/MultiModelWorkCard.css');
    const card = css('multiModel/MultiModelRunCard.css');
    expect(rule(drawer, '.mm-dbtn:disabled')).toBe(rule(card, '.mm-card .qbtn:disabled'));
    expect(rule(drawer, '.mm-dlink:disabled')).toBe(rule(card, '.mm-card .linkbtn:disabled'));
  });

  it('leaves the Button primitive its own ink and size inside the chat card: the card\'s button reset skips .ui-btn', () => {
    const sheet = css('multiModel/MultiModelRunCard.css');
    // `.mm-card button` (0,1,1) outranks `.ui-btn--primary` (0,1,0): Save rules and Start drew the card's light ink on the accent fill.
    expect(sheet).not.toMatch(/(?:^|\n)\s*\.mm-card button \{/);
    expect(rule(sheet, '.mm-card button:not(.ui-btn)')).toContain('color: inherit;');
  });

  it('rounds the chat card\'s buttons by the Corner radius setting, like every other button', () => {
    expect(rule(css('multiModel/MultiModelRunCard.css'), '.mm-card .qbtn')).toContain('border-radius: var(--ui-radius);');
  });

  it('dims the hand-rolled ⋯ and bordered buttons while disabled, and stops their hover', () => {
    const index = css('../../index.css');
    // A failed turn's actions are the shared Button now (ErrorTail.css): no danger-outlined copy is left to dim.
    expect(index).not.toContain('.t-danger-outline-btn');
    for (const cls of ['.ws-action-btn', '.t-border-btn']) {
      const escaped = cls.replace(/[.-]/g, '\\$&');
      const disabled = new RegExp(`${escaped}:disabled[^{]*\\{([^}]*)\\}`).exec(index)?.[1] ?? '';
      expect(disabled, cls).toMatch(/opacity: 0\.5;[\s\S]*cursor: not-allowed;/);
      expect(index, cls).not.toMatch(new RegExp(`${escaped}:hover \\{`));
    }
  });

  it('draws the database\'s and the page dialogs\' buttons with the shared Button, not copies of it', () => {
    // A copy drifts: the database's had its own height and the Create page dialog faded its disabled primary.
    expect(css('content/db/db.css')).not.toContain('.michi-db-btn');
    expect(css('spaces/spaces.css')).not.toMatch(/\.spaces-(primary|secondary)\b/);
    expect(css('spaces/pageChanges.css')).not.toContain('.page-change-card .page-change-primary');
  });

  it('paints the primary Button and Send from the primary button tokens: the text colour under the page colour', () => {
    // Owner 2026-12-23: the primary button no longer wears the accent. tokens.ts primaryButtonFor works the pair out per palette.
    const index = css('../../index.css');
    const primary = /\.ui-btn--primary,\n\.t-action-btn\.is-primary \{([^}]*)\}/.exec(index)?.[1] ?? '';
    expect(primary.trim()).toBe('background-color: var(--term-primary-btn-bg);\n  color: var(--term-primary-btn-fg);');
    // The Button and Send share each rule: both selectors, so neither can drop out of one.
    const able = ":not\\(:disabled, \\[aria-disabled='true'\\]\\)";
    const hovered = new RegExp(`\\.ui-btn--primary:hover${able},\\n\\s*\\.t-action-btn\\.is-primary:hover \\{([^}]*)\\}`).exec(index)?.[1];
    const pressed = new RegExp(`\\.ui-btn--primary${able}:active,\\n\\.t-action-btn\\.is-primary${able}:active \\{([^}]*)\\}`).exec(index)?.[1];
    for (const fill of [hovered, pressed]) expect(fill?.trim()).toBe('background-color: var(--term-primary-btn-hover);');
    // Outside the shell the same rule holds through the fallbacks.
    expect(index).toContain('--term-primary-btn-bg: var(--term-fg);');
    expect(index).toContain('--term-primary-btn-fg: var(--term-bg);');
    // Stop is the same plate with the Stop pair (running's on White and Black, tokens.ts stopButtonFor).
    expect(rule(index, '.t-action-btn.is-primary.is-stop')).toBe('background-color: var(--term-stop-btn-bg);\n  color: var(--term-stop-btn-fg);');
    expect(rule(index, '.t-action-btn.is-primary.is-stop:hover')).toBe('background-color: var(--term-stop-btn-hover);');
    // The filled danger button keeps its own pair.
    expect(rule(index, ".ui-btn--primary[data-danger='true']")).toContain('background: var(--term-danger-btn-bg);');
  });

  it('draws the primary buttons that are not the Button primitive from the same tokens', () => {
    // A page suggestion's Apply, a note's Send and Settings' preview of Send: a copy that kept the accent would be a second primary button.
    const changes = css('spaces/pageChanges.css');
    expect(rule(changes, '.page-change-prop__actions > .page-change-primary')).toBe(
      'border-color: var(--term-primary-btn-bg); background: var(--term-primary-btn-bg); color: var(--term-primary-btn-fg);',
    );
    expect(rule(changes, '.page-change-prop__actions > .page-change-primary:hover:not(:disabled)')).toBe('background: var(--term-primary-btn-hover);');
    expect(rule(css('pageview/pageview.css'), '.pv-field[data-has] .pv-field__send:not(:disabled)')).toBe(
      'background: var(--term-primary-btn-bg); color: var(--term-primary-btn-fg);',
    );
    expect(rule(css('pages/Settings.css'), '.appearance-preview__send')).toMatch(
      /background: var\(--term-primary-btn-bg\); color: var\(--term-primary-btn-fg\);/,
    );
  });

  it('draws the same primary button on the phone layout: no sheet puts the accent pair back', () => {
    // Owner 2026-12-23: the phone follows the desktop. This replaces the rule that restored the accent pair under
    // the phone layout's condition (2026-12-13 "the phone's primary button wears the accent").
    const SET = /--term-primary-btn-(?:bg|fg|hover):/g;
    const index = css('../../index.css');
    // Only :root's three fallbacks set them in a sheet; the per-palette values come from tokens.ts.
    expect([...index.matchAll(SET)]).toHaveLength(3);
    for (const fallback of ['--term-primary-btn-bg: var(--term-fg);', '--term-primary-btn-fg: var(--term-bg);']) expect(index).toContain(fallback);
    // Neither the phone's sheet nor the sheets of the three copies above set them.
    for (const sheet of ['mobile.css', 'spaces/pageChanges.css', 'pageview/pageview.css', 'pages/Settings.css']) {
      expect([...css(sheet).matchAll(SET)], sheet).toHaveLength(0);
    }
  });

  it('rests the top bar\'s Michi brand at full ink and gives it the sidebar toggle\'s hover ground and pressed step', () => {
    const index = css('../../index.css');
    // Owner 2026-12-23: the name rests at opacity 1, so hover lifts a ground instead of brightening it.
    expect(rule(index, '.topbar-brand')).not.toContain('opacity');
    expect(rule(index, '.topbar-brand:hover')).toBe(rule(index, '.t-sidebar-toggle:hover').split('\n')[0].trim());
    expect(index).toMatch(/@media \(hover: hover\) \{[^@]*\.topbar-brand:hover \{/);
    expect(index).toMatch(/\.t-sidebar-toggle:active,\s*\.topbar-brand:active \{/);
  });
});
