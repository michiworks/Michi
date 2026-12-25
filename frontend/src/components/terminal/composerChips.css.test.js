import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// jsdom applies no stylesheet, so these read the sheets.
const here = dirname(fileURLToPath(import.meta.url));
const strip = (file) => readFileSync(join(here, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
const index = strip('../../index.css');
const picker = strip('ComposerModelPicker.css');
const mobile = strip('mobile.css');
const PHONE = '@media (max-width: 700px), (pointer: coarse) and (max-height: 500px)';

it('rests a composer toolbar\'s chips muted and regular (owner 2026-12-23)', () => {
  expect(index).toContain('.terminal-composer__toolbar { --composer-chip-ink: var(--term-muted); --composer-chip-weight: 400; --composer-chip-tracking: 0; --composer-chip-box-h: 28px; }');
  // A chip reads both, with the look it had as the fallback, so a chip outside a composer's toolbar is unchanged.
  expect(index).toContain('font-weight: var(--composer-chip-weight, 500);');
  expect(index).toContain('color: var(--composer-chip-ink, var(--term-mid));');
  // The model's name and its mark follow the toolbar's ink instead of setting their own.
  expect(picker).toContain('color: var(--composer-chip-ink, var(--term-fg));');
  expect(picker).toContain('.composer-model-mark { display: inline-flex; flex-shrink: 0; color: var(--composer-chip-ink, var(--term-mid)); }');
});

it('keeps hovered, pressed, open and disabled chips in their own inks', () => {
  expect(index).toContain('.t-toolbar-chip:not(:disabled):not([aria-disabled="true"]):hover, .t-action-btn.is-outline:not(:disabled):not([aria-disabled="true"]):hover { background: var(--term-hover-bg, var(--term-alt)); color: var(--term-fg); }');
  expect(index).toContain('.t-toolbar-chip[aria-expanded="true"] { background: var(--term-hover-bg, var(--term-alt)); color: var(--term-fg); }');
  expect(index).toContain('.t-toolbar-chip:disabled, .t-toolbar-chip[aria-disabled="true"] { cursor: not-allowed; color: var(--term-faint); }');
});

it('makes a chip\'s box 28px tall without narrowing it or shrinking send (owner 2026-12-23)', () => {
  // The height reads the box; an icon chip's width and send's square stay on --composer-chip-height.
  expect(index).toContain('height: var(--composer-chip-box-h, var(--composer-chip-height, 30px)); padding: 0 var(--composer-chip-h-pad, 12px);');
  expect(index).toContain('.t-toolbar-chip[data-icononly="true"] { padding: 0; width: var(--composer-chip-height, 30px);');
  expect(index).toContain('.t-action-btn { width: var(--composer-chip-height, 30px); height: var(--composer-chip-height, 30px);');
  expect(index).toContain('.terminal-composer__toolbar .composer-dictate { flex: none; width: calc(var(--composer-chip-height, 30px) - 3.75px); height: var(--composer-chip-box-h, var(--composer-chip-height, 30px));');
  // Branch follows the chips' box and ink.
  expect(index).toContain('.terminal-composer__toolbar .t-action-btn.is-outline { height: var(--composer-chip-box-h, var(--composer-chip-height, 30px)); color: var(--composer-chip-ink, var(--term-mid)); }');
});

const THIN = '.terminal-composer__toolbar :is(.t-toolbar-chip, .t-action-btn.is-outline) svg :is(path, line, rect, circle, ellipse, polyline, polygon)';

it('draws every chip\'s glyph and Branch with a 1px line on both layouts; send and the context ring keep theirs', () => {
  // Under no media query: the rule closes the one before it and opens the phone's block.
  expect(index).toContain(`} ${THIN} { vector-effect: non-scaling-stroke; stroke-width: 1px; } ${PHONE} {`);
  // One rule, and nothing hands a width back.
  expect(index.split('stroke-width: 1px;')).toHaveLength(2);
  expect(index).not.toContain('stroke-width: inherit');
  expect(index).not.toContain('@media (min-width: 701px) and (pointer: fine)');
});

it('sets the prompt and the queue\'s mark in mono 13px medium, the prompt faint until the composer is in use', () => {
  expect(index).toContain('.terminal-composer__prompt, .t-queue-mark { font-family: var(--font-mono); font-size: var(--fs-md); font-weight: 500; }');
  expect(index).toContain('color: var(--term-faint); } .terminal-composer__prompt, .t-queue-mark {');
  expect(index).toContain(".terminal-composer:is(:focus-within, :has([aria-expanded='true'])) .terminal-composer__prompt { color: var(--term-fg); }");
  // The row's first marks start 15px inside the frame: 1px of border, then these.
  expect(index).toContain('--composer-input-padding: 16px 21px 4px 14px; --composer-att-row-padding: 16px 21px 0 14px; --composer-toolbar-padding: 4px 14px 14px 5.25px;');
});

it('gives the phone layout the chips\' ink and weight and the prompt\'s colours; it keeps its touch box, tracking and the draft\'s type (owner 2026-12-23)', () => {
  expect(index).toContain(`${PHONE} { .terminal-composer__toolbar { --composer-chip-tracking: inherit; --composer-chip-box-h: initial; } }`);
  expect(index).toContain(`${PHONE} { .terminal-composer__prompt { font-family: var(--ui-font); font-size: var(--composer-body-size, var(--message-body-size, 12.5px)); font-weight: inherit; } .t-queue-mark { font-family: inherit; font-size: inherit; font-weight: inherit; line-height: inherit; } }`);
  // Nothing hands the old inks back: no reset of the chips' ink or weight, no accent or dimmed prompt.
  expect(index).not.toContain('--composer-chip-ink: initial');
  expect(index).not.toContain('--composer-chip-weight: initial');
  expect(mobile).not.toContain('.terminal-composer__prompt { opacity');
});
