import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Checkbox, Radio } from '@mantine/core';
import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { MichiMantine } from './content/page/mantine/MichiMantine';

// Vitest stubs CSS imports (css: false), so the stylesheets are read from
// disk; a .js test, since the frontend's TypeScript has no Node types.
const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '../..');
const read = (path) => readFileSync(join(src, path), 'utf8');

/** Every flat `selector { declarations }` of a sheet, or of the CSS a .tsx keeps in a template string. */
function rulesOf(text) {
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim(),
    body: body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim(),
  }));
}
/** The declarations of the rule whose selector is exactly `selector`. */
function rule(path, selector) {
  const found = rulesOf(read(path)).filter((each) => each.selector === selector);
  if (found.length !== 1) throw new Error(`${found.length} rules for ${selector} in ${path}`);
  return found[0].body;
}

// The accent can be picked, and most picked hues miss 4.5:1 under any one fixed
// ink (cyan under Bone's white reads 1.7:1). tokens.ts accentButtonFor derives a
// fill and an ink that read with every accent on offer ("the accent button" in
// tokens.test.ts); a fill that carries ink reads that pair, never the bare accent.
// The primary button is not one of them (owner 2026-12-23): it and its copies read
// --term-primary-btn-* (buttonStates.css.test.js), on the phone layout too.
const FILL = 'var(--term-accent-btn-bg)';
const INK = 'var(--term-accent-btn-fg)';
const HOVER = 'var(--term-accent-btn-hover)';
const T = 'components/terminal';

describe('accent fills that carry ink', () => {
  it.each([
    [`${T}/companion/companion.css`, '.companion-topbar-btn__badge'],
    [`${T}/backendTerminal.css`, '.terminal-keybar__key--armed'],
    [`${T}/pages/Profile.tsx`, '.phero__avatar--initials'],
    [`${T}/mobile.css`, '.mobile-branch-flight'],
    ['lib/backSwipe.css', ".back-swipe-arrow[data-armed='true']"],
  ])('%s %s writes the accent button\'s ink on the accent button\'s fill', (path, selector) => {
    const body = rule(path, selector);
    expect(body).toContain(`background: ${FILL};`);
    expect(body).toMatch(new RegExp(`(?<![-\\w])color: ${INK.replace(/[()]/g, '\\$&')};`));
  });

  it('hands the primary button no accent fill, on the phone layout either (owner 2026-12-23)', () => {
    // index.css used to give the phone's primary button the accent pair and its hover fill together.
    const handed = rulesOf(read('index.css')).filter(({ body }) => /--term-primary-btn-(?:bg|fg|hover): var\(--term-accent-btn-/.test(body));
    expect(handed).toEqual([]);
  });

  it('writes a Michi panel tab\'s count as a plain number in the accent\'s text colour, with no fill (owner 2026-12-23)', () => {
    const count = rule(`${T}/companion/companion.css`, '.companion-tab__count');
    expect(count).toContain('color: var(--term-accent-text);');
    expect(count).not.toContain('background');
  });

  it('marks the command palette\'s matches in bold text colour, not in the accent (owner 2026-12-23)', () => {
    const palette = read(`${T}/CommandPalette.tsx`);
    expect(palette).not.toContain('--term-accent');
    expect(rule('components/ui/Menu.css', '.palette-match')).toContain('color: var(--term-fg);');
    expect(rule('components/ui/Menu.css', '.palette-match')).toContain('font-weight: 600;');
  });

  it('draws a switch\'s knob and a checkbox\'s tick as the ink on that fill, so an on switch and a ticked box show with any accent', () => {
    // The knob or tick is the only thing that tells on from off inside the fill: 3:1 (WCAG 1.4.11).
    // One track for every switch: the Switch button itself, or the decorative track in a row that is the switch.
    expect(rule('index.css', ".ui-switch[aria-checked='true'], [role='switch'][aria-checked='true'] > .ui-switch")).toContain(`background: ${FILL};`);
    expect(rule('index.css', ".ui-switch[aria-checked='true'] .ui-switch__knob, [role='switch'][aria-checked='true'] > .ui-switch .ui-switch__knob")).toContain(`background: ${INK};`);
    expect(rule('index.css', '.ui-checkbox:checked, .ui-checkbox:indeterminate')).toBe(`border-color: ${FILL}; background: ${FILL};`);
    expect(rule('index.css', '.ui-checkbox:checked::after')).toContain(`border: solid ${INK};`);
    expect(rule('index.css', '.ui-checkbox:indeterminate::after')).toContain(`background: ${INK};`);
  });

  it('never writes a fixed ink on the bare accent, in any sheet or inline style', () => {
    // A mark that carries no ink (a dot, a bar, an underline) keeps var(--term-accent); a rule that paints
    // it as a background and sets a text colour is a fill with ink, and reads the pair above instead.
    const offenders = [];
    for (const path of readdirSync(src, { recursive: true })) {
      if (!/\.(css|tsx)$/.test(path) || /\.test\./.test(path)) continue;
      const text = read(path);
      for (const { selector, body } of rulesOf(text)) {
        if (/background(?:-color)?:\s*var\(--term-accent\)/.test(body) && /(?<![-\w])color:/.test(body)) offenders.push(`${path}: ${selector}`);
      }
      for (const [style] of text.matchAll(/\{[^{}]*background(?:Color)?:\s*'var\(--term-accent\)'[^{}]*\}/g)) {
        if (/(?<![\w])color:/.test(style)) offenders.push(`${path}: ${style.slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('Mantine\'s filled primary colour', () => {
  afterEach(cleanup);
  const mantine = `${T}/content/page/mantine`;

  it('is the accent button\'s fill, hover fill and ink', () => {
    const provider = read(`${mantine}/MichiMantine.tsx`);
    for (const line of [
      `'--mantine-primary-color-filled': '${FILL}',`,
      `'--mantine-primary-color-filled-hover': '${HOVER}',`,
      `'--mantine-primary-color-contrast': '${INK}',`,
      `'--mantine-color-michi-filled': '${FILL}',`,
      `'--mantine-color-michi-filled-hover': '${HOVER}',`,
    ]) expect(provider).toContain(line);
  });

  it('answers every rule of Mantine\'s sheets that writes its white on that fill', () => {
    // Mantine's white is --term-surface here, which is not always the ink that reads on the fill.
    // If this count changes (a Mantine upgrade, a newly imported sheet), find the new rule and give it
    // var(--mantine-primary-color-contrast) in michiMantine.css, then update the count.
    const sheet = read(`${mantine}/michiMantine.css`);
    const require = createRequire(import.meta.url);
    const written = {};
    for (const [, id] of sheet.matchAll(/@import '(@mantine\/[^']+)';/g)) {
      for (const { selector, body } of rulesOf(readFileSync(require.resolve(id), 'utf8'))) {
        if (!/background-color: var\(--mantine-primary-color-filled\)/.test(body) || !/(?<![-\w])color: var\(--mantine-color-white\)/.test(body)) continue;
        (written[id] ??= []).push(selector);
      }
    }
    expect(Object.fromEntries(Object.entries(written).map(([id, selectors]) => [id, selectors.length]))).toEqual({
      // The chosen option of a Select or MultiSelect list.
      '@mantine/core/styles/Combobox.layer.css': 1,
      // TimePicker's chosen entry, chosen preset and focused field; TimeGrid's chosen time; TimeInput's focused part.
      '@mantine/dates/styles.layer.css': 5,
    });
    const contrast = 'color: var(--mantine-primary-color-contrast);';
    expect(rule(`${mantine}/michiMantine.css`, [
      '.michi-mantine [data-combobox-option][data-combobox-selected],',
      '.michi-mantine :is(.mantine-TimePicker-control, .mantine-TimePicker-presetControl, .mantine-TimeGrid-control)[data-active],',
      '.michi-mantine .mantine-TimePicker-field:focus,',
      '.michi-mantine .mantine-TimePicker-field:focus::placeholder',
    ].join(' '))).toBe(contrast);
    expect(rule(`${mantine}/michiMantine.css`, ['hour', 'minute', 'second', 'ampm']
      .map((part) => `.michi-mantine .mantine-TimeInput-input::-webkit-datetime-edit-${part}-field:focus`).join(', '))).toBe(contrast);
    // A box's tick and a radio's dot are drawn in a variable whose default is the same white.
    expect(rule(`${mantine}/michiMantine.css`, ".michi-mantine .mantine-Checkbox-root[data-variant='filled']")).toBe('--checkbox-icon-color: var(--mantine-primary-color-contrast);');
    expect(rule(`${mantine}/michiMantine.css`, ".michi-mantine .mantine-Radio-root:not([data-variant]), .michi-mantine .mantine-Radio-root[data-variant='filled']")).toBe('--radio-icon-color: var(--mantine-primary-color-contrast);');
  });

  it('reaches the box and the radio Mantine draws when a block names no variant', () => {
    // The tick and the dot take the ink through a variable on the control's root. A rule whose selector
    // the rendered root does not match changes nothing, and reading the sheet alone cannot tell: a radio
    // carries no data-variant unless it is given one, a box always carries its default.
    const selectorOf = (variable) => rulesOf(read(`${mantine}/michiMantine.css`))
      .find((each) => each.body === `${variable}: var(--mantine-primary-color-contrast);`)?.selector ?? '';
    const [box, radio] = [selectorOf('--checkbox-icon-color'), selectorOf('--radio-icon-color')];
    render(createElement(MichiMantine, null,
      createElement(Checkbox, { label: 'Tea' }),
      createElement(Radio, { label: 'Coffee', value: 'coffee' }),
      createElement(Radio, { label: 'Water', value: 'water', variant: 'outline' })));
    const root = (label, part) => screen.getByLabelText(label).closest(part);
    expect(root('Tea', '.mantine-Checkbox-root').matches(box)).toBe(true);
    expect(root('Coffee', '.mantine-Radio-root').matches(radio)).toBe(true);
    // An outlined radio's dot is the colour itself on a clear ground, which Mantine sets on the dot.
    expect(root('Water', '.mantine-Radio-root').matches(radio)).toBe(false);
  });

  it('leaves a slider, which carries no ink, in the accent itself', () => {
    expect(rule(`${mantine}/michiMantine.css`, '.michi-mantine .mantine-Slider-root')).toBe('--slider-color: var(--term-accent);');
  });
});
