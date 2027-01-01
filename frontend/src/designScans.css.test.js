import { describe, expect, it } from 'vitest';
import {
  LEGACY_ALIAS, TOKEN_LITERAL_FALLBACK, cssSource, declarationHits, findingsOf, fontSizeProperties, hoverGated,
  inState, nameOf, ownState, ratchetReport, readBaseline, readSource, roundRadiusHits, selectorsOf, setsFontSize,
  shrinksBelowFloor, smallFontSizes, sourceFiles, textHits, tokenCurves, typedCurves,
} from './designScans.shared.js';

/**
 * Design rules that a stylesheet can break, as scans over every .css file in
 * src/ (vendored blocks and comments left out). Each scan states one clause
 * of DESIGN.md or docs/design/ (`rule`), finds where a file breaks it (`find`),
 * says what to write instead (`fix`), and proves itself on a `bad` and a
 * `good` sample. CSS strings and inline styles in .ts/.tsx:
 * designScans.tsx.test.js.
 *
 * Where today's code already breaks a rule, designScans.baseline.json holds
 * the count per file under the scan's `key` ("css" section). The counts only
 * shrink: a file above its count fails with the place and the fix, and a file
 * below it, or gone, fails until the entry is lowered or deleted. A scan with
 * no entry allows nothing.
 */

const PX_LITERAL = /^[\d.]+px$/;
const withoutVars = (value) => value.replace(/var\([^()]*\)/g, '');
const DISABLED = /:disabled\b|\[aria-disabled=.?true.?\]|\[data-disabled=.?true.?\]/;
// A state the user puts a control in by pointing, pressing, focusing or picking.
const INTERACTION = /:hover\b|:active\b|:focus\b|:focus-visible\b|\[aria-(?:selected|current|pressed|checked)|\.is-(?:active|selected)\b|\[data-(?:active|selected)\b/;
const COLOUR_ONLY = /^(?:color|background|background-color|background-image|border|border-color|border-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?-color|outline|outline-color|box-shadow|fill|stroke|text-decoration-color|opacity|transition|cursor|--[\w-]+)$/;
const LAYOUT = /(?:^|[\s,])(?:width|height|min-width|max-width|min-height|max-height|top|right|bottom|left|inset[\w-]*|padding[\w-]*|margin[\w-]*|gap|grid-template-\w+|font-size|line-height|flex-basis)\b/;
// A state that stays until the user acts or nothing happens: a word of a class, an attribute or its value.
const RESTING_STATE = /(?<![a-z\d])(?:unread|unseen|new|done|completed?|ok|success|ready|connected|online|synced|idle|verified)(?![a-z\d])/i;

// The window's own containers: html, body, :root, #root, .terminal-shell, .terminal-body.
const FRAME = /^(?:html|body)(?![\w-])|(?::root|#root|\.terminal-(?:shell|body))(?![\w-])/;

/** The compounds of a selector, split at its top-level combinators. */
function compoundsOf(selector) {
  const compounds = [];
  let depth = 0;
  let current = '';
  for (const char of `${selector} `) {
    if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    if (depth === 0 && /[\s>+~]/.test(char)) {
      if (current) compounds.push(current);
      current = '';
    } else current += char;
  }
  return compounds;
}

/** The compounds of a selector: each without its attribute selectors, and its own part without what its parentheses hold. */
function ownCompounds(selector) {
  return compoundsOf(selector).map((compound) => {
    const bare = compound.replace(/\[[^\]]*\]/g, '');
    return { compound: bare, own: ownState(bare).replace(/\[[^\]]*\]/g, '') };
  });
}

const POINTER_STATE = /:(?:hover|active|focus|focus-within|focus-visible)(?![\w-])/;
const classesOf = (text) => new Set([...text.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '').matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map(([, name]) => name));

/** What each `:has(…)` (or other pseudo-class named) of a compound holds, its nested parentheses kept. */
function hasArguments(compound, pseudo = ':has(') {
  const found = [];
  for (let at = compound.indexOf(pseudo); at >= 0; at = compound.indexOf(pseudo, at + 1)) {
    let depth = 0;
    for (let i = at + pseudo.length - 1; i < compound.length; i++) {
      if (compound[i] === '(') depth++;
      else if (compound[i] === ')' && --depth === 0) { found.push(compound.slice(at + pseudo.length, i)); break; }
    }
  }
  return found;
}

/** Whether a selector goes from a `:has()` or `:hover` to an element it does not name, itself or in an :is() or :not() it holds. */
function endsUnnamed(selector) {
  const compounds = compoundsOf(selector);
  const last = ownState(compounds.at(-1)).replace(/::?[\w-]+(?:\([^)]*\))?/g, '');
  if (/^\*?$/.test(last) && compounds.slice(0, -1).some((compound) => /:has\(|:hover(?![\w-])/.test(compound))) return true;
  return compounds.some((compound) => [':not(', ':is(', ':where('].flatMap((pseudo) => hasArguments(compound, pseudo))
    .flatMap(selectorsOf).some((inner) => compoundsOf(inner).length > 1 && endsUnnamed(inner)));
}

/** The first time value of each comma-separated part of a transition or animation shorthand: its duration. */
function durations(value) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= value.length; i++) {
    if (value[i] === '(') depth++;
    else if (value[i] === ')') depth--;
    else if (i === value.length || (value[i] === ',' && depth === 0)) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  return parts.map((part) => part.match(/(?:^|\s)(var\(--[\w-]+\)|calc\([^;]*?\)|-?\d*\.?\d+m?s)(?=\s|$)/)?.[1]).filter(Boolean);
}

const SCANS = [
  {
    key: 'MO-11 transition all',
    id: 'MO-11',
    rule: 'No `transition: all`: it animates layout properties and whatever is added later.',
    fix: 'name the properties, e.g. `transition: background var(--t-quick) var(--t-ease), color var(--t-quick) var(--t-ease)`.',
    find: (file) => declarationHits(file, ({ prop, value }) => /^transition(-property)?$/.test(prop) && /(?:^|,\s*)all\b/.test(value)),
    bad: ['.x { transition: all var(--t-soft); }', '.x { transition-property: color, all; }'],
    good: ['.x { transition: color var(--t-soft) var(--t-ease); }'],
  },
  {
    key: 'MO-11 layout transition',
    id: 'MO-11',
    rule: 'Transitions animate transform, opacity and colour, never a layout property (width, height, max-height, padding, margin, inset, grid tracks).',
    fix: 'commit the layout in the click’s commit, then move it with transform or clip-path, or tween `height` with motion on one small subtree (motion.md MO-11).',
    find: (file) => declarationHits(file, ({ prop, value }) => /^transition(-property)?$/.test(prop) && LAYOUT.test(withoutVars(value))),
    bad: ['.x { transition: max-height var(--t-enter) var(--t-ease); }', '.x { transition: opacity var(--t-soft), padding-top var(--t-collapse); }'],
    good: ['.x { transition: transform var(--t-enter) var(--t-ease), opacity var(--t-soft); }', '.x { transition: color var(--row-height-time); }'],
  },
  {
    key: 'MO-11 live blur',
    id: 'MO-11',
    rule: 'No live blur: `filter` and `backdrop-filter` are never transitioned or keyframed.',
    fix: 'fade a layer’s opacity instead; a blur that stays still is fine.',
    find: (file) => [
      ...declarationHits(file, ({ prop, value }) => /^transition(-property)?$/.test(prop) && /(?:^|[\s,])(?:backdrop-)?filter\b/.test(value)),
      ...file.keyframes.filter(({ body }) => /(?:^|[;{\s])(?:backdrop-)?filter\s*:/.test(body)).map(({ at, name }) => file.hit(at, `@keyframes ${name} animates filter`)),
    ],
    bad: ['.x { transition: backdrop-filter var(--t-soft); }', '@keyframes haze { from { filter: blur(6px); } to { filter: none; } }'],
    good: ['.x { backdrop-filter: blur(12px); transition: opacity var(--t-soft); }', '@keyframes fade { from { opacity: 0; } }'],
  },
  {
    key: 'MO-17 dim with filter',
    id: 'MO-17',
    rule: 'Dim with a layer of its own, not `filter` (brightness, opacity, grayscale, saturate, contrast): a filter repaints the text under it.',
    fix: 'put a pseudo-element or sibling layer over the surface and set its opacity, as the unfocused pane does.',
    find: (file) => declarationHits(file, ({ prop, value }) => prop === 'filter' && /brightness|opacity|grayscale|saturate|contrast/.test(value)),
    bad: ['.pane[data-dim] { filter: brightness(0.92); }'],
    good: ['.pane[data-dim]::after { opacity: 0.08; background: var(--term-fg); }', '.x { filter: drop-shadow(0 1px 0 var(--term-line)); }'],
  },
  {
    key: 'MO-13 loop token',
    id: 'MO-13',
    rule: 'A loop runs on a loop token: `infinite` animations take `var(--t-loop-fast)` (1s), `var(--t-loop)` (1.4s) or `var(--t-loop-slow)` (2.4s).',
    fix: 'write e.g. `animation: tspin var(--t-loop-fast) linear infinite`.',
    find: (file) => file.rules.flatMap((rule) => {
      const text = (prop) => rule.declarations.filter((declaration) => declaration.prop === prop).map(({ value }) => value).join(' ');
      const loops = /\binfinite\b/.test(`${text('animation')} ${text('animation-iteration-count')}`);
      const timed = /var\(--t-loop/.test(`${text('animation')} ${text('animation-duration')}`);
      const at = rule.declarations.find(({ prop }) => /^animation/.test(prop));
      return loops && !timed && at ? [file.hit(at.at, `${at.prop}: ${at.value}`)] : [];
    }),
    bad: ['.spin { animation: turn 1s linear infinite; }', '.spin { animation-name: turn; animation-duration: 900ms; animation-iteration-count: infinite; }'],
    good: ['.spin { animation: turn var(--t-loop-fast) linear infinite; }', '.in { animation: fadeIn var(--t-enter) var(--t-ease) both; }'],
  },
  {
    key: 'MO-13 loop animates paint',
    id: 'MO-13',
    rule: 'A loop animates only opacity or transform (the Map’s feeding-edge dashes are the one exception): anything else repaints every frame, forever.',
    fix: 'rebuild the loop from opacity and transform (translate, scale, rotate) on a layer of its own.',
    find: (file, { frames }) => declarationHits(file, ({ prop, value }) => prop === 'animation' && value.split(/,(?![^()]*\))/)
      .filter((part) => /\binfinite\b/.test(part))
      .some((part) => {
        const name = part.trim().split(' ').find((word) => word !== 'map-edge-flow' && (file.keyframes.some((frame) => frame.name === word) || frames.has(word)));
        const body = file.keyframes.find((frame) => frame.name === name)?.body ?? frames.get(name) ?? '';
        return [...body.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:/g)].some(([, animated]) => !/^(?:opacity|transform|translate|scale|rotate|animation-timing-function)$/.test(animated));
      })),
    bad: ['@keyframes glow { 50% { box-shadow: 0 0 8px var(--term-run); } }\n.live { animation: glow var(--t-loop-slow) ease-in-out infinite; }'],
    good: [
      '@keyframes breathe { 50% { opacity: 0.4; transform: scale(0.9); } }\n.live { animation: breathe var(--t-loop) ease-in-out infinite; }',
      '@keyframes tint { to { background: var(--term-alt); } }\n.once { animation: tint var(--t-slow) both; }',
    ],
  },
  {
    key: 'MO-13 loop on a resting state',
    id: 'MO-13',
    rule: 'A loop marks work in flight: an element in a resting state (unread, new, done, ok, ready, connected, synced, idle, verified) never runs an infinite animation. Its dot, count or colour is the signal (UX-AT-04).',
    fix: 'drop the animation and show the state still; keep loops for running, streaming, waiting and loading.',
    find: (file) => file.rules.flatMap((rule) => {
      const loop = rule.declarations.find(({ prop, value }) => /^animation(?:-iteration-count)?$/.test(prop) && /\binfinite\b/.test(value));
      return loop ? rule.selectors.filter((selector) => RESTING_STATE.test(selector)).map((selector) => file.hit(loop.at, selector)) : [];
    }),
    bad: [
      '.map-card__unread-dot::after { animation: glow var(--t-loop-slow) ease-in-out infinite; }',
      ".dot[data-tone='ok'] { animation-name: blink; animation-iteration-count: infinite; }",
      '.badge--new, .row { animation: pulse var(--t-loop) infinite; }',
    ],
    good: [
      ".sched-status-dot[data-tone='active'] { animation: pulse var(--t-loop) ease-in-out infinite; }",
      '.map-card__unread-dot { background: var(--term-digest); }',
      '.row--done { animation: fadeIn var(--t-enter) var(--t-ease) both; }',
      '.newsletter-spinner { animation: tspin var(--t-loop-fast) linear infinite; }',
    ],
  },
  {
    key: 'MO-14 reduced motion for both triggers',
    id: 'MO-14',
    rule: 'A reduced end state that differs is written for both triggers: a rule under `@media (prefers-reduced-motion: reduce)` that sets more than `animation`/`transition: none` has the same selector under `:root[data-reduce-motion=\'on\']` in its file.',
    fix: 'add `:root[data-reduce-motion=\'on\'] <selector> { …same declarations… }` beside the media query (homeCards.css, DrawerShell.css), or drop the rule when the catch-all in index.css already gives that end state.',
    find: (file) => {
      const app = file.rules.filter(({ head }) => /data-reduce-motion/.test(head)).map(({ head }) => head).join(' , ');
      return file.rules
        .filter(({ conditions }) => conditions.some((condition) => /prefers-reduced-motion:\s*reduce/.test(condition)))
        .filter(({ selectors }) => !selectors.every((selector) => /^\*(?:::(?:before|after))?$/.test(selector)))
        .filter(({ declarations }) => declarations.some(({ prop, value }) => !(/^(?:animation|transition)(?:-[\w-]+)?$/.test(prop) && /^none\b/.test(value))))
        .filter(({ selectors }) => !selectors.every((selector) => app.includes(selector)))
        .map(({ at, head }) => file.hit(at, `@media (prefers-reduced-motion: reduce) { ${head} }`));
    },
    bad: ['@media (prefers-reduced-motion: reduce) { .card:hover { transform: none; } }'],
    good: [
      '@media (prefers-reduced-motion: reduce) { .card:hover { transform: none; } }\n:root[data-reduce-motion=\'on\'] .card:hover { transform: none; }',
      '@media (prefers-reduced-motion: reduce) { .spin { animation: none; } }',
      '@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; } }',
    ],
  },
  {
    key: 'ST-02 :active inside the hover gate',
    id: 'ST-02',
    rule: '`:active` sits outside `@media (hover: hover)`, so a tap shows its press.',
    fix: 'move the `:active` rule out of the media query; only `:hover` belongs inside it.',
    find: (file) => file.rules.filter(({ conditions, selectors }) => hoverGated(conditions) && selectors.some((selector) => inState(selector, /:active\b/)))
      .map(({ at, head }) => file.hit(at, head)),
    bad: ['@media (hover: hover) { .row:hover, .row:active { background: var(--term-hover-bg, var(--term-alt)); } }'],
    good: ['@media (hover: hover) { .row:hover { background: var(--term-alt); } }\n.row:active { background: var(--term-alt); }', '@media (hover: hover) { .row:not(:active):hover { color: var(--term-fg); } }'],
  },
  {
    key: 'ST-06 press changes only colour',
    id: 'ST-06',
    rule: 'A press changes only the fill and ink: an `:active` rule sets colour properties (and transition or cursor), never transform, size or spacing.',
    fix: 'drop the property, or press with the fill: `background: color-mix(in srgb, var(--term-hover-bg, var(--term-alt)) 90%, var(--term-fg))`.',
    find: (file) => declarationHits(file, ({ prop }, { selectors }) => selectors.some((selector) => /:active\b/.test(ownState(selector))) && !COLOUR_ONLY.test(prop)),
    bad: ['.btn:active { transform: scale(0.97); }', '.chip:active { padding: 0 7px; background: var(--term-alt); }'],
    good: ['.btn:active { background: var(--term-alt); color: var(--term-fg); }', '.row:has(.btn:active) .lead { transform: none; }'],
  },
  {
    key: 'ST-07 focus ring offset',
    id: 'ST-07',
    rule: 'The focus ring sits at `outline-offset: 1px` on a standalone control and `-2px` on a row, tab or list item; no other offset.',
    fix: 'use `1px` (buttons, chips, cards, links) or `-2px` (rows and items inside lists, menus, tab strips, scrollers).',
    find: (file) => file.rules.filter(({ declarations }) => declarations.some(({ prop, value }) => prop === 'outline' && /var\(--focus-ring\)/.test(value)))
      .flatMap(({ declarations }) => declarations.filter(({ prop, value }) => prop === 'outline-offset' && !/^(?:1px|-2px)$/.test(value)))
      .map(({ at, prop, value }) => file.hit(at, `${prop}: ${value}`)),
    bad: ['.card:focus-visible { outline: var(--focus-ring); outline-offset: 3px; }'],
    good: ['.card:focus-visible { outline: var(--focus-ring); outline-offset: 1px; }', '.row:focus-visible { outline: var(--focus-ring); outline-offset: -2px; }', '.hit { outline: 1px dashed var(--term-line); outline-offset: 4px; }'],
  },
  {
    key: 'ST-09 row lit by :focus-within',
    id: 'ST-09',
    rule: 'A row or card lights for `:focus-visible` (or `:has(:focus-visible)`), never `:focus-within`, which keeps a clicked row lit after the pointer leaves.',
    fix: 'write `.row:focus-visible, .row:has(:focus-visible) { background: … }` and draw the inset ring (ST-07).',
    // The composer frame is a field group, not a row (states.md ST-09).
    find: (file) => declarationHits(file, ({ prop }, { selectors }) => /^background(-color)?$/.test(prop)
      && selectors.some((selector) => inState(selector, /:focus-within\b/) && !/^\.terminal-composer:focus-within$/.test(selector))),
    bad: ['.note:focus-within { background: var(--term-hover-bg); }'],
    good: ['.note:focus-visible, .note:has(:focus-visible) { background: var(--term-hover-bg); }', '.terminal-composer:focus-within { background: var(--term-surface); }', '.field:focus-within { border-color: var(--term-accent); }'],
  },
  {
    key: 'ST-09 composer look while its menu is open',
    id: 'ST-09',
    rule: 'The composer keeps its focused look while a toolbar menu is open: the menu renders outside it and takes focus, so `:focus-within` alone repaints the field when a menu opens.',
    fix: "give the same rule `.terminal-composer:has([aria-expanded='true'])`, or write `.terminal-composer:is(:focus-within, :has([aria-expanded='true']))`.",
    find: (file) => file.rules
      .filter(({ selectors }) => selectors.some((s) => /\.terminal-composer:(?:is\([^)]*)?focus-within/.test(s))
        && !selectors.some((s) => /\.terminal-composer(?::is\([^)]*)?:has\(\[aria-expanded=['"]?true['"]?\]\)/.test(s)))
      .map((rule) => file.hit(rule.at, rule.selectors.join(', '))),
    bad: ['.terminal-composer:focus-within { background: var(--term-surface); }', '.terminal-composer:focus-within .badge { box-shadow: none; }'],
    good: [".terminal-composer:focus-within, .terminal-composer:has([aria-expanded='true']) { background: var(--term-surface); }", ".terminal-composer:is(:focus-within, :has([aria-expanded='true'])) .badge { box-shadow: none; }"],
  },
  {
    key: 'ST-11 disabled look',
    id: 'ST-11',
    rule: 'A disabled control is `opacity: 0.5; cursor: not-allowed` (a primary button keeps opacity 1): no other opacity, and never `cursor: default` or `pointer`.',
    fix: 'use `opacity: 0.5` (or `1` with the --term-alt2 fill and --term-muted ink of a disabled primary) and `cursor: not-allowed`; `cursor: progress` while busy.',
    find: (file) => declarationHits(file, ({ prop, value }, { selectors }) => selectors.some((selector) => inState(selector, DISABLED))
      && ((prop === 'opacity' && !/^(?:0?\.5|1)$/.test(value)) || (prop === 'cursor' && /^(?:default|pointer)\b/.test(value)))),
    bad: ['.btn:disabled { opacity: 0.6; }', '.entry[aria-disabled=true] { cursor: default; }'],
    good: ['.btn:disabled { opacity: 0.5; cursor: not-allowed; }', '.btn:not(:disabled) { cursor: pointer; opacity: 0.8; }'],
  },
  {
    key: 'ST-22 cursor',
    id: 'ST-22',
    rule: 'A busy control shows `cursor: progress`, never `wait`; `cursor: help` belongs to InfoTip alone.',
    fix: 'use `progress` while the action runs; for an explanation, wrap the element in <InfoTip> or <HoverTip> instead of a help cursor.',
    find: (file) => declarationHits(file, ({ prop, value }) => prop === 'cursor' && (/^wait\b/.test(value) || (/^help\b/.test(value) && file.name !== 'components/ui/InfoTip.css'))),
    bad: ['.row[aria-busy="true"] { cursor: wait; }', '.conf { cursor: help; }'],
    good: ['.row[aria-busy="true"] { cursor: progress; }', '.row { cursor: pointer; }'],
  },
  {
    key: 'ST-23 state changes weight or size',
    id: 'ST-23',
    rule: 'A state (hover, pressed, focused, selected, current) never changes `font-weight`, `font-size` or `letter-spacing`: the text would shift.',
    fix: 'show the state by colour, a fill or a bar.',
    find: (file) => declarationHits(file, ({ prop }, { selectors }) => /^(?:font-weight|font-size|letter-spacing)$/.test(prop)
      && selectors.some((selector) => INTERACTION.test(ownState(selector).split(/[\s>+~]+/).pop() ?? ''))),
    bad: ['.tab[aria-selected="true"] { font-weight: 600; }', '.link:hover { letter-spacing: 0.01em; }'],
    good: ['.tab[aria-selected="true"] { color: var(--term-fg); }', '.item[data-state="done"] .label { font-weight: 500; }', '.tabs:has([aria-selected]) .title { font-size: var(--fs-lg); }'],
  },
  {
    key: 'TK-01 literal token fallback',
    id: 'TK-01',
    rule: 'Palette, type, motion and font tokens are written bare: no literal fallback such as `var(--t-slow, 600ms)` or `var(--term-danger, #a8261a)`.',
    fix: 'write the bare token; inside the shell it always resolves, so the literal only hides a typo. Layout hooks (--term-pane-*, --term-sidebar-* …) and your own component properties keep fallbacks.',
    find: (file) => textHits(file, TOKEN_LITERAL_FALLBACK),
    bad: ['.x { transition: color var(--t-quick, 60ms); }', '.x { color: var(--term-danger, #a8261a); }'],
    good: ['.x { background: var(--term-hover-bg, var(--term-alt)); }', '.x { width: var(--term-pane-min, 320px); height: var(--row-height, 28px); }', '.x { color: var(--term-danger); }'],
  },
  {
    key: 'TK-02 legacy alias',
    id: 'TK-02',
    rule: 'Colour goes through a role, `var(--term-*)` or `--sel-bar-*`: no legacy alias (--fg, --surface, --line, --accent, --danger, --ok, --app-bg …) and no `var(--color-*)` @theme name.',
    fix: 'take the role from cssVarsFor() in components/terminal/tokens.ts, e.g. --fg → --term-fg, --line → --term-line, --surface → --term-surface.',
    find: (file) => declarationHits(file, ({ value }) => { LEGACY_ALIAS.lastIndex = 0; return LEGACY_ALIAS.test(value); }),
    bad: ['.x { color: var(--fg-muted); }', '.x { border: 1px solid var(--term-line, var(--line)); }', '.x { background: var(--color-surface); }'],
    good: ['.x { color: var(--term-mid); border-color: var(--term-line-s); }', '@theme { --color-surface: var(--surface); }'],
  },
  {
    key: 'TK-10 font-size literal',
    id: 'TK-10',
    rule: 'Chrome text sizes go through the type scale, `--fs-md` (13px) to `--fs-3xl` (18px), never a px literal and never a size between two steps.',
    fix: 'write a token, e.g. `font-size: var(--fs-md)` 13px, `var(--fs-xl)` 14px, `var(--fs-2xl)` 16px (index.css :root).',
    find: (file) => declarationHits(file, ({ prop, value }) => prop === 'font-size' && PX_LITERAL.test(value)),
    bad: ['.label { font-size: 13px; }'],
    good: ['.label { font-size: var(--fs-lg); }', '.prose th { font-size: 0.92em; }'],
  },
  {
    key: 'TK-10 font size under 12px',
    id: 'TK-10',
    rule: 'No interface text is set below 12px: not by `font-size`, by a `font` shorthand, by a `--fs-*` step or by a custom property a font size reads; a size that shrinks from another (`0.88em`, `* 0.9`) has a floor, `max(12px, …)`.',
    fix: 'write `var(--fs-md)`, the smallest step of the type scale (13px, on the desktop and the phone), or `max(12px, 0.88em)` for a relative size, and give the element the room its text needs instead of shrinking the text.',
    // A sheet's own size properties count too, so a property and its only reader can sit in one file.
    find: (file, { sizeProps }) => {
      const sizes = new Set([...sizeProps, ...fontSizeProperties([file])]);
      return declarationHits(file, ({ prop, value }) => setsFontSize(prop, sizes) && (smallFontSizes(value).length > 0 || shrinksBelowFloor(value)));
    },
    bad: [
      '.tag { font-size: 10px; }',
      '.tip { font: 600 10.5px/1 var(--ui-font); }',
      ':root { --fs-xs: 11px; }',
      '.pane { --pane-size: 11px; }\n.pane p { font-size: var(--pane-size); }',
      '.x { font-size: max(9px, 0.8em); }',
      '.prose code { font-size: 0.88em; }',
      '.prose pre { font-size: calc(var(--message-body-size) * 0.9); }',
      '.sub { font-size: 85%; }',
    ],
    good: [
      '.tag { font-size: var(--fs-md); }',
      '.tip { font: 600 12px/10px var(--ui-font); }',
      '.x { font-size: calc(var(--message-body-size) - 1px); }',
      '.gap { font-size: 0; }',
      '.pane { --pane-gap: 4px; padding: var(--pane-gap); font-size: 12px; }',
      '.prose code { font-size: max(12px, 0.88em); }',
      '.prose pre { font-size: max(12px, calc(var(--message-body-size) * 0.9)); }',
      '.prose h1 { font-size: 1.75em; line-height: 1.2; }',
    ],
  },
  {
    key: 'TK-20 radius literal',
    id: 'TK-20',
    rule: 'Corners round only through the pref’s tokens: `--ui-radius`, `--ui-radius-sm`, `--ui-radius-lg`, `--ui-radius-pill`, or `--term-composer-radius` for the composer family.',
    fix: 'write the token for the surface: --ui-radius cards and buttons, -sm rows, inputs and badges, -lg hover cards, -pill dots and avatars.',
    find: (file) => declarationHits(file, ({ prop, value }) => /^border(?:-\w+-\w+)?-radius$/.test(prop) && /[1-9]/.test(withoutVars(value))),
    bad: ['.dot { border-radius: 50%; }', '.card { border-radius: calc(var(--ui-radius) + 2px); }'],
    good: ['.dot { border-radius: var(--ui-radius-pill); }', '.card { border-radius: var(--ui-radius) var(--ui-radius) 0 0; }'],
  },
  {
    key: 'TK-20 round radius',
    id: 'TK-20',
    rule: '`--ui-radius-pill` rounds round shapes only: a dot, avatar, radio or thumb (equal `width` and `height`), a count badge (`min-width` equal to `height`), a bar at most 8px thick. A chip, tag, tab or button takes `--ui-radius`.',
    fix: 'write `border-radius: var(--ui-radius)` on a chip, tag, tab or button; a round shape states its equal width and height in the rule that rounds it.',
    find: (file) => roundRadiusHits(file),
    bad: [
      '.chip { height: 20px; padding: 0 9px; border-radius: var(--ui-radius-pill); }',
      '.save { min-width: 64px; min-height: 40px; border-radius: var(--ui-radius-pill); }',
      '.grip { width: 20px; height: 42px; border-radius: var(--ui-radius-pill) 0 0 var(--ui-radius-pill); }',
    ],
    good: [
      '.dot { width: 6px; height: 6px; border-radius: var(--ui-radius-pill); }',
      '.count { min-width: 18px; height: 18px; padding: 0 5px; border-radius: var(--ui-radius-pill); }',
      '.meter { height: 6px; border-radius: var(--ui-radius-pill); }',
      '.x::-webkit-scrollbar-thumb { border-radius: var(--ui-radius-pill); }',
      '.chip { height: 20px; padding: 0 9px; border-radius: var(--ui-radius); }',
    ],
  },
  {
    key: 'TK-24 shadow literal',
    id: 'TK-24',
    rule: 'A shadow comes from its elevation token, never a literal colour.',
    fix: 'use --term-float-shadow (floating), --ui-popover-shadow (menus), --ui-tooltip-shadow, --sel-bar-shadow (dark bars) or --term-composer-shadow-muted (a card on hover); in flow, no shadow.',
    // The landing page keeps its own fixed palette (tokens.md TK-02).
    find: (file) => (file.name === 'components/LandingPage.css' ? [] : declarationHits(file, ({ prop, value }) => prop === 'box-shadow' && /rgba?\(|#[0-9a-f]{3,8}\b/i.test(value))),
    bad: ['.card { box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); }'],
    good: ['.card { box-shadow: var(--term-float-shadow); }', '.field:focus { box-shadow: 0 0 0 2px var(--term-accent-f); }'],
  },
  {
    key: 'TK-26 z-index literal',
    id: 'TK-26',
    rule: 'A z-index of 7 or more is a rung of the ladder (`--z-*` in index.css :root); literals 1 to 6 only order siblings inside one component.',
    fix: 'write the rung, e.g. `z-index: var(--z-pane-overlay)` or `var(--z-popover)`.',
    find: (file) => declarationHits(file, ({ prop, value }) => prop === 'z-index' && /^\d+$/.test(value) && Number(value) >= 7),
    bad: ['.menu { z-index: 1000; }'],
    good: ['.menu { z-index: var(--z-popover); }', '.above { z-index: 2; }'],
  },
  {
    key: 'TK-29 duration literal',
    id: 'TK-29',
    rule: 'No duration is retyped: a transition or animation takes its time from `--t-quick` … `--t-slow` or a loop token.',
    fix: 'pick the token by what moves (index.css :root): --t-quick 60ms hovers, --t-soft 100ms state, --t-brief 120ms menus, --t-enter 180ms, --t-exit 165ms, --t-move 220ms, --t-collapse 160ms.',
    find: (file) => declarationHits(file, ({ prop, value }) => /^(?:transition|animation)(?:-duration)?$/.test(prop)
      && durations(value).some((time) => /^-?\d*\.?\d+m?s$/.test(time) && parseFloat(time) > 0.01)),
    bad: ['.x { transition: opacity 150ms ease; }', '.x { animation: pop var(--t-enter) both, glow 2s linear; }', '.x { transition-duration: 0.2s; }'],
    good: ['.x { transition: opacity var(--t-soft) var(--t-ease); }', '.x { animation: fadeIn var(--t-enter) var(--t-ease) 200ms both; }', '* { transition-duration: 0.01ms !important; }', '.x { transition-duration: 0s; }'],
  },
  {
    key: 'TK-30 curve outside the tokens',
    id: 'TK-30',
    rule: 'No new easing curve and no overshoot: a `cubic-bezier()` is one that motion/tokens.ts names (EASE.out, EASE.drawer, EASE.term = `--t-ease`, EASE.responsive, EASE.sticky and EASE.expressive = `--t-ease-*`).',
    fix: 'use `var(--t-ease)` for a state change, EASE.out `cubic-bezier(0.23, 1, 0.32, 1)` for an entrance, EASE.drawer `cubic-bezier(0.32, 0.72, 0, 1)` for a panel; a new curve is named in motion/tokens.ts first.',
    find: (file, { curves }) => declarationHits(file, ({ value }) => typedCurves(value).some((curve) => !curves.has(curve))),
    bad: ['.x { transition: transform var(--t-enter) cubic-bezier(.34, 1.56, .64, 1); }'],
    good: ['.x { transition: transform var(--t-enter) cubic-bezier(.23, 1, .32, 1); }', '.x { transition: color var(--t-quick) var(--t-ease); }'],
  },
  {
    key: 'PF-01 :has() on the window frame',
    id: 'PF-01',
    rule: 'No `:has()` on the window’s own containers (html, body, :root, #root, .terminal-shell, .terminal-body): Chromium keeps the mark until the DOM is rebuilt, and every hover anywhere then restyles the whole window.',
    fix: 'render the state as an attribute where React knows it, e.g. `.terminal-shell:not([data-sidebar-collapsed])`, or move the `:has()` onto the component it reads.',
    find: (file) => file.rules.flatMap(({ at, selectors }) => selectors
      .filter((selector) => ownCompounds(selector).some(({ compound, own }) => /:has\(/.test(compound) && FRAME.test(own)))
      .map((selector) => file.hit(at, selector))),
    bad: [
      ".terminal-shell[data-sidebar-layout='docked']:has(.terminal-sidebar:not([data-collapsed])) .terminal-topbar .terminal-topbar-main { box-shadow: none; }",
      ':root:has(dialog[open]) { overflow: hidden; }',
      'body:has(.modal) .x { opacity: 0; }',
      '.terminal-shell:not(:has(.pane)) .empty { display: block; }',
    ],
    good: [
      ".terminal-shell[data-sidebar-layout='docked']:not([data-sidebar-collapsed]) .terminal-topbar .terminal-topbar-main { box-shadow: none; }",
      '.terminal-shell .row:has(> .hit:hover) { background: var(--term-alt); }',
      '.terminal-shell-note:has(.x), .body:has(.x) { color: var(--term-fg); }',
      '.terminal-shell [data-x="body:has(a)"] { color: var(--term-fg); }',
    ],
  },
  {
    key: 'PF-02 :has() over its own kind’s hover',
    id: 'PF-02',
    rule: 'No `:has()` asks whether an element of its own kind inside it is hovered or focused (`.block:has(.block:hover)`): a container holds many of them, and every move between them restyles the whole container.',
    fix: 'let the component mark the innermost one with an attribute (docPointer.ts sets `data-pointer` and `data-lit`) and select `.block:hover:not([data-pointer])`.',
    find: (file) => file.rules.flatMap(({ at, selectors }) => selectors
      .filter((selector) => compoundsOf(selector.replace(/\[[^\]]*\]/g, '')).some((compound) => {
        const own = classesOf(ownState(compound));
        return hasArguments(compound).some((argument) => selectorsOf(argument).flatMap(compoundsOf)
          .some((piece) => POINTER_STATE.test(piece) && [...classesOf(piece)].some((name) => own.has(name))));
      }))
      .map((selector) => file.hit(at, selector))),
    bad: [
      '.michi-doc-block:has(.michi-doc-block:hover, .x:hover) > .michi-doc-toolbar { opacity: 0; }',
      '.slot:is(:hover, :focus-within):not(:has(.slot:is(:hover, :focus-within))) > .add { opacity: 1; }',
      '.tree .tree-row:has(> .tree-row:focus-visible) .label { color: var(--term-fg); }',
    ],
    good: [
      '.michi-doc-block:hover:not([data-pointer]) > .michi-doc-toolbar { opacity: 0; }',
      '.michi-doc-block:has(.michi-doc-block[data-active="true"]) > .michi-doc-toolbar { opacity: 0; }',
      '.row:has(> .hit:hover) { background: var(--term-alt); }',
      '.card:has(.card__link:hover) { border-color: var(--term-line-s); }',
      '.slot:has(.other:not(.slot):hover) { color: var(--term-fg); }',
    ],
  },
  {
    key: 'PF-03 :has() or :hover before an unnamed part',
    id: 'PF-03',
    rule: 'After a `:has()` or a `:hover`, a selector ends in a class, an id or an attribute, not in `*` or `:not(…)`, nor after a `:has()` in a tag that text is made of: Chromium keeps one list of what every `:has()`, and one of what every `:hover`, in the app may restyle, so one such rule makes every character streamed into a message, or the pointer over it, restyle all of that message.',
    fix: 'name what the rule styles, e.g. `.row:has(select) > .row__control`, also inside `:not()` (`.x:not(.row:not(:hover) .x)`, not `*`), or select it without the `:has()`.',
    find: (file) => file.rules.flatMap(({ at, selectors }) => selectors
      .filter((selector) => {
        if (endsUnnamed(selector)) return true;
        const compounds = compoundsOf(selector);
        const last = compounds.pop().replace(/:(?:not|has)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, '');
        if (/[.#[]/.test(last) || !compounds.some((compound) => /:has\(/.test(compound))) return false;
        const tags = last.replace(/::?[\w-]+/g, '').match(/[\w-]+/g);
        return !tags || tags.some((tag) => /^(?:span|div|p|ul|ol|li|t[dhr]|pre|code|strong|em)$/.test(tag));
      })
      .map((selector) => file.hit(at, selector))),
    bad: [
      '.settings-row:has(> .control :is(select, input:not([type]))) > .control > :not(.status) { width: 100%; }',
      '.list :is(.goals li, li:has(.who)) > span:first-child { flex: 1 1 100%; }',
      '.card:has(img) * { color: var(--term-fg); }',
      '.card:not(:has(img)) > :is(div, h2) { margin: 0; }',
      '.row:is(:hover, :has(.x)) > :first-child { color: var(--term-fg); }',
      '.block:hover > .margin > * { opacity: 1; }',
      '.row:hover .x:not(.row:not(:hover) *) { opacity: 1; }',
    ],
    good: [
      '.settings-row:has(> .control :is(select, input:not([type]))) > .control { justify-content: stretch; }',
      '.goals li > span:first-child { flex: 1 1 100%; }',
      '.card:has(img) > button { color: var(--term-fg); }',
      '.card > span:has(img) { color: var(--term-fg); }',
      '.card:has(img) + [data-tail] { color: var(--term-fg); }',
      '.row > .control > :not(.status):is(select, :has(select)) { width: 100%; }',
      '.row:hover .x:not(.row:not(:hover) .x) { opacity: 1; }',
      '.row:hover:not(:has(button:not(.x *):hover)) .x { opacity: 1; }',
      '.row > * { color: var(--term-fg); }',
    ],
  },
  {
    key: 'TR-38 palette change animates',
    id: 'TR-38',
    rule: 'A palette or accent change is a one-frame cut: no rule keyed on `data-terminal-palette` carries a transition or an animation.',
    fix: 'set the colours only; TerminalShell cuts the colour fades that states already carry (motion/colorFades.ts).',
    find: (file) => file.rules.filter(({ head, declarations }) => /data-terminal-palette/.test(head) && declarations.some(({ prop }) => /^(?:transition|animation)/.test(prop)))
      .map(({ at, head }) => file.hit(at, head)),
    bad: [":root[data-terminal-palette='slate'] .terminal-shell { transition: background var(--t-decay); }"],
    good: [":root[data-terminal-palette='slate'] { --term-bg: #1c1f24; }"],
  },
];

const baseline = readBaseline('css');

describe('design rules in stylesheets', () => {
  const sources = sourceFiles((name) => name.endsWith('.css')).flatMap((path) => {
    const text = readSource(path);
    return text === null ? [] : [cssSource(nameOf(path), text)];
  });
  const scripts = sourceFiles((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$|\.d\.ts$/.test(name)).map((path) => readSource(path) ?? '');
  // What a scan needs beyond its own file: the curves motion/tokens.ts names, every stylesheet's @keyframes,
  // and the custom properties a font size reads, in a stylesheet or inline.
  const context = {
    curves: tokenCurves(),
    frames: new Map(sources.flatMap(({ keyframes }) => keyframes.map(({ name, body }) => [name, body]))),
    sizeProps: fontSizeProperties(sources, scripts),
  };

  for (const scan of SCANS) {
    it(`${scan.key}: ${scan.rule}`, () => {
      const report = ratchetReport(scan, findingsOf(scan, sources, context), baseline[scan.key]);
      if (report) throw new Error(report);
    });

    it(`${scan.key}: the scan flags its bad samples and passes its good ones`, () => {
      for (const sample of scan.bad) expect(scan.find(cssSource('sample.css', sample), context), sample).not.toEqual([]);
      for (const sample of scan.good) expect(scan.find(cssSource('sample.css', sample), context), sample).toEqual([]);
    });
  }

  it('keeps no baseline for a scan that is gone', () => {
    expect(Object.keys(baseline).filter((key) => !SCANS.some((scan) => scan.key === key))).toEqual([]);
  });

  it('reports a file above its count with the place and the fix, and one below it or gone as an entry to lower', () => {
    const scan = { key: 'X-01 sample', id: 'X-01', rule: 'No sample.', fix: 'write the token.' };
    const found = { 'a.css': [{ line: 3, text: 'x: 1' }, { line: 9, text: 'x: 2' }], 'new.css': [{ line: 1, text: 'x: 3' }], 'same.css': [{ line: 2, text: 'x: 4' }] };
    expect(ratchetReport(scan, found, { 'a.css': 1, 'same.css': 1, 'lower.css': 2 })).toBe([
      'X-01: No sample.',
      '  a.css has 2, its baseline allows 1; one of these is new:',
      '    a.css:3  x: 1',
      '    a.css:9  x: 2',
      '    new.css:1  x: 3',
      '  Fix: write the token.',
      'X-01: fewer violations than designScans.baseline.json lists under "X-01 sample" (the list only shrinks):',
      '  lower.css has 0, its baseline says 2: delete the entry.',
    ].join('\n'));
    expect(ratchetReport(scan, { 'same.css': found['same.css'] }, { 'same.css': 1 })).toBe('');
  });
});
