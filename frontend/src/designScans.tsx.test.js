import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  LEGACY_ALIAS, MIN_FONT_PX, ROUND_RADIUS, SRC, TOKEN_LITERAL_FALLBACK, cssSource, findingsOf, fontSizeProperties,
  hoverGated, inState, nameOf, ratchetReport, readBaseline, readSource, roundRadiusHits, roundSizes,
  shrinksBelowFloor, smallFontSizes, sourceFiles, textHits, tsSource,
} from './designScans.shared.js';

/**
 * Design rules that a component can break, as scans over every .ts/.tsx file
 * in src/ (tests, src/test/, vendored blocks and comments left out): inline
 * styles, CSS strings, class names and JSX. Each scan states one clause of
 * DESIGN.md or docs/design/ (`rule`), finds where a file breaks it (`find`),
 * says what to write instead (`fix`), and proves itself on a `bad` and a
 * `good` sample. Stylesheets: designScans.css.test.js.
 *
 * Where today's code already breaks a rule, designScans.baseline.json holds
 * the count per file under the scan's `key` ("tsx" section). The counts only
 * shrink: a file above its count fails with the place and the fix, and a file
 * below it, or gone, fails until the entry is lowered or deleted. A scan with
 * no entry allows nothing.
 */

const text = (value) => (typeof value === 'string' ? value : '');
/** JSX elements a test picks, each shown as its opening tag. */
const elementHits = (file, test) => file.elements.filter(test).map((element) => file.hit(element.at, element.text));
/** String literals and template chunks a pattern matches, each shown from the match on. */
const stringHits = (file, pattern) => file.strings.flatMap((string) => {
  const at = string.text.search(pattern);
  return at < 0 ? [] : [file.hit(string.at, string.text.slice(at, at + 90))];
});
const propHits = (file, test) => file.props.filter(test).map((prop) => file.hit(prop.at, `${prop.name}: ${prop.value}`));
const classOf = (element) => text(element.attrs.get('className'));
const hasClass = (element, name) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(classOf(element));
// A template literal that holds style rules: `selector { prop: value }`.
const cssIn = (file) => file.templates.filter((template) => /[^{}]+\{[^{}]*:[^{}]*\}/.test(template.text));
/** The object literal around an offset, as its text between the braces. */
function objectAround(code, at) {
  let start = 0;
  let end = code.length;
  for (let i = at - 1, depth = 0; i >= 0; i--) {
    if (code[i] === '}') depth++;
    else if (code[i] === '{' && depth-- === 0) { start = i + 1; break; }
  }
  for (let i = at, depth = 0; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && depth-- === 0) { end = i; break; }
  }
  return code.slice(start, end);
}
/** Whether the inline style around an offset sizes a round shape (roundSizes): its width, height and minWidth as written. */
function roundInline(file, at) {
  const object = objectAround(file.code, at);
  const size = (name) => object.match(new RegExp(`(?<![\\w-])${name}:\\s*([^,}\\n]+)`))?.[1].trim();
  return roundSizes({ width: size('width'), height: size('height'), minWidth: size('minWidth') });
}
// A Tailwind class that rounds fully: a class states no size, so it cannot show a round shape.
const ROUND_CLASS = /(?<![\w-])rounded(?:-[a-z]{1,2})?-(?:full|\(--ui-radius-pill\)|\[var\(--ui-radius-pill\)\])(?![\w-])/;
// What a hover class changes, which an inline value of the same property cancels.
const HOVER_CLASSES = { 't-hover-fg': /\bcolor\s*:/, 't-hover-accent': /\bcolor\s*:/, 't-hover-bg-alt': /\bbackground(?:Color)?\s*:/ };
const UNSAFE_CLASS = /(?<![\w-])text-(?:muted|secondary|sidebar|card|popover|background|primary|danger)(?![\w-])|(?<![\w-])(?:bg|text|border|ring|fill|stroke)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|white|black)(?:-\d{2,3})?(?![\w-])/;
// A retry on frames capped by a count: `++n < 60` next to requestAnimationFrame, or a *_FRAMES constant other than a count of still frames.
const FRAME_COUNT_WAIT = /\b(?![A-Z_]*STABLE)[A-Z_]*FRAMES\s*=\s*\d|(?:\+\+\s*\w+|\w+\s*\+\+)\s*<\s*[\w.]+[^;\n]*requestAnimationFrame|requestAnimationFrame\([^;\n]*(?:\+\+\s*\w+|\w+\s*\+\+)\s*<\s*[\w.]+/g;
const LIBRARY_PROPERTY = /^--(?:tw|mantine|shiki)-|^--(?:width|offset-top|mobile-offset-top)$/;
const VAR_READ = /var\(\s*(--[\w-]+)/g;
/** Whether an expression gives a text size under 12px: a px length or an unfloored `0.9em` in a string, or a bare number (px in React and SVG) that is not a factor. */
function smallFontSize(expression) {
  if (smallFontSizes(expression).length) return true;
  if ((expression.match(/'[^']*'|"[^"]*"|`[^`]*`/g) ?? []).some(shrinksBelowFloor)) return true;
  const bare = expression.replace(/^\{?\s*(['"])\s*(\d*\.?\d+)\s*\1\s*\}?$/, '$2').replace(/'[^']*'|"[^"]*"|`[^`]*`/g, "''");
  return [...bare.matchAll(/(?<![\w.$])(\d+\.?\d*|\.\d+)(?![\w.%])/g)].some((match) => {
    const size = Number(match[1]);
    return size > 0 && size < MIN_FONT_PX && !/[*/]\s*$/.test(bare.slice(0, match.index)) && !/^\s*[*/]/.test(bare.slice(match.index + match[0].length));
  });
}

const SCANS = [
  {
    key: 'TR-13 popover without its motion',
    id: 'TR-13',
    rule: 'Every desktop menu and anchored popover grows through PopoverSurface’s own motion: no `animate={false}`.',
    fix: 'drop the prop; render the surface inside <AnimatePresence> so it grows over 120ms and leaves over 80ms.',
    find: (file) => elementHits(file, (element) => !element.tag.startsWith('motion.') && /^\{\s*false\s*\}$/.test(text(element.attrs.get('animate')))),
    bad: ['const a = <PopoverSurface animate={false} anchor={anchor} />;'],
    good: ['const a = <PopoverSurface anchor={anchor} />;', 'const b = <motion.div animate={false} />;'],
  },
  {
    key: 'TR-14 bare Tooltip',
    id: 'TR-14',
    rule: 'A hover label is a `HoverTip`, never a bare `Tooltip`.',
    fix: 'wrap the control in <HoverTip label="…"> (components/ui/Popover.tsx); it owns the dwell, the warm-up and the fade.',
    find: (file) => (file.name === 'components/ui/Popover.tsx' ? [] : elementHits(file, (element) => element.tag === 'Tooltip')),
    bad: ['const a = <Tooltip label="Close"><button type="button" /></Tooltip>;'],
    good: ['const a = <HoverTip label="Close"><button type="button" /></HoverTip>;'],
  },
  {
    key: 'TR-14 literal tip dwell',
    id: 'TR-14',
    rule: 'A tip keeps the default dwell (450ms); top-bar chrome passes `TOPBAR_TIP_DELAY_MS`. No new literal `delayMs`.',
    fix: 'drop `delayMs`, or pass a named constant that says why this tip differs.',
    find: (file) => elementHits(file, (element) => /^\{\s*\d/.test(text(element.attrs.get('delayMs')))),
    bad: ['const a = <HoverTip delayMs={250} label="Sources"><i /></HoverTip>;'],
    good: ['const a = <HoverTip delayMs={TOPBAR_TIP_DELAY_MS} label="Sources"><i /></HoverTip>;', 'const b = <HoverTip label="Sources"><i /></HoverTip>;'],
  },
  {
    key: 'TR-09 scrim outside the primitives',
    id: 'TR-09',
    rule: 'Only the surface primitives draw a scrim: `ui-scrim` appears in components/ui/ alone.',
    fix: 'build the surface from ModalShell, DrawerShell or BottomSheet, which draw and clear their own scrim.',
    find: (file) => (file.name.startsWith('components/ui/') ? [] : stringHits(file, /(?<![\w-])ui-scrim(?![\w-])/)),
    bad: ['const a = <div className="ui-scrim" onClick={close} />;'],
    good: ['const a = <ModalShell onClose={close}>{body}</ModalShell>;'],
  },
  {
    key: 'TR-27 scripted smooth scroll',
    id: 'TR-27',
    rule: 'A scripted scroll takes `behavior: smoothScrollBehavior()`: a literal `\'smooth\'` beats the reduced-motion catch-all.',
    fix: 'write `behavior: smoothScrollBehavior()` (hooks/useReducedMotion.ts); a jump to a search hit or a quoted source lands instantly instead.',
    find: (file) => (file.name === 'hooks/useReducedMotion.ts' ? [] : propHits(file, (prop) => prop.name === 'behavior' && prop.literal === 'smooth')),
    bad: ["el.scrollIntoView({ block: 'center', behavior: 'smooth' });"],
    good: ['el.scrollIntoView({ block: \'center\', behavior: smoothScrollBehavior() });', "el.scrollBy({ top: 4, behavior: reduced ? 'auto' : 'smooth' });"],
  },
  {
    key: 'ST-02 ungated hover in a CSS string',
    id: 'ST-02',
    rule: 'Every `:hover` sits inside `@media (hover: hover)`, CSS strings in .ts/.tsx included: a touch screen keeps :hover on the last element tapped.',
    fix: 'wrap the rule in `@media (hover: hover) { … }` and give taps their press with `:active` outside it.',
    find: (file) => cssIn(file).flatMap((template) => cssSource(file.name, template.text).rules
      .filter(({ conditions }) => !hoverGated(conditions))
      .flatMap(({ selectors, at }) => selectors.filter((selector) => inState(selector, /:hover\b/)).map((selector) => file.hit(template.at + at, selector)))),
    bad: ['const CSS = `\n.x-btn { color: var(--term-mid); }\n.x-btn:hover { color: var(--term-fg); }\n`;'],
    good: ['const CSS = `\n@media (hover: hover) { .x-btn:hover { color: var(--term-fg); } }\n.x-btn:active { color: var(--term-fg); }\n`;', 'const note = `Use :hover { sparingly }`;'],
  },
  {
    key: 'ST-05 inline colour on a hover class',
    id: 'ST-05',
    rule: 'An element with a state class sets its resting colour in CSS: an inline `color` on `.t-hover-fg` / `.t-hover-accent`, or `background` on `.t-hover-bg-alt`, beats the class’s :hover.',
    fix: 'pass a custom property the class reads, `style={{ \'--tone\': … }}`, or move the resting value into CSS.',
    find: (file) => elementHits(file, (element) => Object.entries(HOVER_CLASSES)
      .some(([name, property]) => hasClass(element, name) && property.test(text(element.attrs.get('style'))))),
    bad: ['const a = <button type="button" className="t-hover-fg" style={{ color: \'var(--term-muted)\' }}>Open</button>;'],
    good: ['const a = <button type="button" className="t-hover-accent" style={{ background: \'none\', padding: 0 }}>Open</button>;'],
  },
  {
    key: 'ST-08 inline outline none',
    id: 'ST-08',
    rule: '`outline: none` is never inline: an inline value also removes the :focus-visible ring.',
    fix: 'drop it and let the baseline ring show, or in CSS draw a visible replacement plus `outline: 2px solid transparent`.',
    find: (file) => propHits(file, (prop) => prop.name === 'outline' && (prop.literal === 'none' || prop.literal === '0' || prop.literal === 0)),
    bad: ["const style = { border: 0, outline: 'none' };"],
    good: ["const style = { outline: 'var(--focus-ring)', outlineOffset: -2 };"],
  },
  {
    key: 'ST-17 native dialog',
    id: 'ST-17',
    rule: 'Never a native `alert()` or `confirm()`.',
    fix: 'report a failure with `toast.error(\'Couldn’t <verb> <object>: <reason>\')` or at the item; ask with confirmDialog() (components/ui/ConfirmDialog.tsx).',
    find: (file) => (file.name === 'components/ui/ConfirmDialog.tsx' ? [] : textHits(file, /(?<![.\w$])alert\(|\bwindow\.(?:alert|confirm)\(/g)),
    bad: ["function f() { alert('Update failed'); }", "const ok = window.confirm('Delete?');"],
    good: ["toast.error('Couldn’t update'); const ok = await confirmDialog({ title: 'Delete?' }); // alert('x')", 'menu.confirm(id, run);'],
  },
  {
    key: 'ST-20 button without a type',
    id: 'ST-20',
    rule: 'An action is `<button type="button">`: without a type a button submits the form around it.',
    fix: 'add `type="button"` (or `type="submit"` on the one that submits), or use <Button>, which sets it.',
    find: (file) => elementHits(file, (element) => element.tag === 'button' && !element.spread && !element.attrs.has('type')),
    bad: ['const a = <button onClick={close}>Close</button>;'],
    good: ['const a = <button type="button" onClick={close}>Close</button>;', 'const b = <button {...props} />;', 'const c = <Button onClick={close}>Close</Button>;'],
  },
  {
    key: 'ST-20 link without href',
    id: 'ST-20',
    rule: 'Navigation is `<a href>`; an `<a>` without one is not focusable and is an action in disguise.',
    fix: 'give it the `href`, or make it a `<button type="button">`.',
    find: (file) => elementHits(file, (element) => element.tag === 'a' && !element.spread && !element.attrs.has('href')),
    bad: ['const a = <a onClick={open}>Open</a>;'],
    good: ['const a = <a href={url}>Open</a>;', 'const b = <a {...linkProps}>Open</a>;'],
  },
  {
    key: 'ST-34 icon button without a name',
    id: 'ST-34',
    rule: 'An icon-only button carries an `aria-label` (the words of its HoverTip).',
    fix: 'add `aria-label="…"`, or `aria-labelledby` naming the visible text.',
    find: (file) => elementHits(file, (element) => hasClass(element, 't-icon-btn') && !element.spread
      && !['aria-label', 'aria-labelledby', 'aria-hidden'].some((name) => element.attrs.has(name))),
    bad: ['const a = <button type="button" className="t-icon-btn" onClick={close}><CloseIcon /></button>;'],
    good: ['const a = <button type="button" className="t-icon-btn" aria-label="Close" onClick={close}><CloseIcon /></button>;'],
  },
  {
    key: 'ST-27 hover held in React state',
    id: 'ST-27',
    rule: 'Interaction states come from CSS pseudo-classes and attributes, not React pointer state (a listbox highlight excepted).',
    fix: 'style `:hover` (gated) or an aria/data attribute; keep state for what a pointer cannot express.',
    find: (file) => (file.name.startsWith('components/terminal/') ? elementHits(file, (element) => [...element.attrs]
      .some(([name, value]) => /^on(?:Mouse|Pointer)(?:Enter|Leave|Move|Over|Out)$/.test(name) && /^\{\s*\(\w*\)\s*=>\s*set[A-Z]/.test(text(value)))) : []),
    bad: ['const a = <div onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} />;'],
    good: ['const a = <div className="row" onMouseEnter={scheduleOpen} />;'],
  },
  {
    key: 'TK-02 unsafe Tailwind colour class',
    id: 'TK-02',
    rule: 'Tailwind colours only from the safe list (bg-app, bg-surface, text-fg, text-fg-muted, text-fg-subtle, border-line, `text-(--term-…)`): no `text-muted`, `text-primary`, `text-danger` …, and no palette class such as `text-red-500`.',
    fix: 'text-muted → text-fg-subtle, text-primary → text-(--term-accent-text), text-danger → text-(--term-danger-text); otherwise an arbitrary-variable class on a --term-* role.',
    find: (file) => stringHits(file, UNSAFE_CLASS),
    bad: ['const a = <p className="text-xs text-muted">Saved</p>;', "const tone = failed ? 'text-red-500' : 'text-fg';"],
    good: ['const a = <p className="text-xs text-fg-muted border-line bg-surface text-(--term-mid)">Saved</p>;'],
  },
  {
    key: 'TK-02 legacy alias',
    id: 'TK-02',
    rule: 'Colour goes through a role, `var(--term-*)` or `--sel-bar-*`: no legacy alias (--fg, --surface, --line, --accent, --danger, --ok, --app-bg …) and no `var(--color-*)` @theme name.',
    fix: 'take the role from cssVarsFor() in components/terminal/tokens.ts, e.g. --fg → --term-fg, --line → --term-line, --surface → --term-surface.',
    find: (file) => textHits(file, LEGACY_ALIAS),
    bad: ["const style = { color: 'var(--fg-muted)', borderColor: 'var(--line)' };", 'const CSS = `.x { background: var(--color-surface); }`;'],
    good: ["const style = { color: 'var(--term-mid)', borderColor: 'var(--term-line-s)', accentColor: 'var(--accent-hue)' };"],
  },
  {
    key: 'MO-11 transition all',
    id: 'MO-11',
    rule: 'No `transition: all`, inline, in a CSS string or as the `transition-all` class.',
    fix: 'name the properties, e.g. `transition: \'background var(--t-quick) var(--t-ease)\'`.',
    find: (file) => [
      ...propHits(file, (prop) => /^transition(?:Property)?$/.test(prop.name) && /(?:^|,\s*)all\b/.test(text(prop.literal))),
      ...stringHits(file, /(?<![\w-])transition-all(?![\w-])|(?:^|[;{\s])transition(?:-property)?:\s*all\b/),
    ],
    bad: ["const style = { transition: 'all var(--t-soft)' };", 'const a = <div className="rounded transition-all" />;', 'const CSS = `.x { transition: all 0.2s; }`;'],
    good: ["const style = { transition: 'opacity var(--t-soft) var(--t-ease)' };", 'const a = <div className="transition-colors" />;'],
  },
  {
    key: 'MO-17 dim with filter',
    id: 'MO-17',
    rule: 'Dim with a layer of its own, not `filter` (brightness, opacity, grayscale, saturate, contrast).',
    fix: 'put a layer over the surface and set its opacity.',
    find: (file) => [
      ...propHits(file, (prop) => prop.name === 'filter' && /brightness|opacity|grayscale|saturate|contrast/.test(prop.value)),
      ...stringHits(file, /(?:^|[;{\s])filter:\s*(?:brightness|opacity|grayscale|saturate|contrast)\(/),
    ],
    bad: ["const style = { filter: dim ? 'brightness(0.9)' : undefined };", 'const CSS = `.pane { filter: grayscale(1); }`;'],
    good: ["const style = { opacity: dim ? 0.6 : 1, filter: 'drop-shadow(0 1px 0 var(--term-line))' };"],
  },
  {
    key: 'TK-29 duration literal',
    id: 'TK-29',
    rule: 'No duration is retyped: motion takes its `duration` from `DUR` (motion/tokens.ts), the mirror of the CSS `--t-*` tokens.',
    fix: 'write `duration: DUR.enter` (0.18s), DUR.exit, DUR.brief, DUR.collapse …, or `DUR.enter * 1000` for WAAPI; a time with no token gets a named constant beside its reason.',
    // Above a second it is a dwell (a toast's stay), not a motion.
    find: (file) => (file.name === 'motion/tokens.ts' ? [] : propHits(file, (prop) => /^(?:duration|visualDuration)$/.test(prop.name)
      && typeof prop.literal === 'number' && prop.literal > 0 && prop.literal < 1000)),
    bad: ['const FADE = { duration: 0.18, ease: EASE.out };', 'el.animate(frames, { duration: 160 });'],
    good: ['const FADE = { duration: DUR.enter, ease: EASE.out };', "toast('Saved', { duration: 10_000 });", 'const none = { duration: 0 };'],
  },
  {
    key: 'MO frame-count wait',
    id: 'MO',
    rule: 'A wait or hold that retries on requestAnimationFrame gives up by the clock, never after a count of frames: a 120Hz display runs a count in half the time.',
    fix: 'start `const inTime = frameDeadline(ms)` (lib/frameDeadline.ts) with the wait and retry while `inTime()`; a count of still frames (STABLE_FRAMES) is fine.',
    find: (file) => textHits(file, FRAME_COUNT_WAIT),
    bad: [
      'if (++tries < 60) frame = requestAnimationFrame(step);',
      'frame = requestAnimationFrame(stable < 3 && ++settle < 60 ? hold : done);',
      'const FOCUS_FRAMES = 30;',
    ],
    good: [
      'if (inTime()) frame = requestAnimationFrame(step);',
      'frame = requestAnimationFrame(stable < 3 && holding() ? hold : done);',
      'const STABLE_FRAMES = 3;',
    ],
  },
  {
    key: 'TK-30 curve typed out',
    id: 'TK-30',
    rule: 'No easing curve is retyped: curves come from `EASE` (motion/tokens.ts), through `cssBezier()` where CSS wants a string.',
    fix: 'write `ease: EASE.out` / `EASE.drawer`, or `cssBezier(EASE.out)` in a transition string; a new curve is named in motion/tokens.ts first.',
    find: (file) => (file.name === 'motion/tokens.ts' ? [] : [
      ...stringHits(file, /cubic-bezier\(\s*-?[\d.]/),
      ...propHits(file, (prop) => prop.name === 'ease' && /^\[\s*-?[\d.]/.test(prop.value)),
    ]),
    bad: ["const style = { transition: 'width var(--t-enter) cubic-bezier(.4,0,1,1)' };", 'const GLIDE = { duration: DUR.move, ease: [0.25, 1, 0.5, 1] };'],
    good: ['const EASE_OUT_CSS = cssBezier(EASE.out); const GLIDE = { duration: DUR.move, ease: EASE.out };', 'const FLIGHT = `cubic-bezier(${EASE.expressive.join(\', \')})`;'],
  },
  {
    key: 'TK-01 literal token fallback',
    id: 'TK-01',
    rule: 'Palette, type, motion and font tokens are written bare: no literal fallback such as `var(--font-mono, ui-monospace, monospace)`.',
    fix: 'write the bare token; inside the shell it always resolves. Layout hooks (--term-pane-*, --term-sidebar-* …) and component properties keep fallbacks.',
    // The crash screen renders without the shell (tokens.md TK-01).
    find: (file) => (file.name === 'components/AppErrorBoundary.tsx' ? [] : textHits(file, TOKEN_LITERAL_FALLBACK)),
    bad: ["const style = { fontFamily: 'var(--font-mono, ui-monospace, monospace)' };"],
    good: ["const style = { fontFamily: 'var(--font-mono)', background: 'var(--term-hover-bg, var(--term-alt))', width: 'var(--term-pane-min, 320px)' };"],
  },
  {
    key: 'TK-20 round radius',
    id: 'TK-20',
    rule: '`--ui-radius-pill` rounds round shapes only, in inline styles, CSS strings and classes: a dot or avatar (equal `width` and `height`), a count badge (`minWidth` equal to `height`), a bar at most 8px thick. A chip, tag, tab or button takes `--ui-radius`; no `rounded-full`.',
    fix: "write borderRadius: 'var(--ui-radius)' on a chip, tag, tab or button; a round shape states its equal width and height in the same style object.",
    find: (file) => [
      ...propHits(file, (prop) => prop.name === 'borderRadius' && ROUND_RADIUS.test(prop.value) && !roundInline(file, prop.at)),
      ...cssIn(file).flatMap((template) => roundRadiusHits(cssSource(file.name, template.text), (at, shown) => file.hit(template.at + at, shown))),
      ...stringHits(file, ROUND_CLASS),
    ],
    bad: [
      "const style = { border: '1px solid var(--term-line)', borderRadius: 'var(--ui-radius-pill)', padding: '1px 7px' };",
      'const CSS = `\n.x-chip { height: 20px; padding: 0 9px; border-radius: var(--ui-radius-pill); }\n`;',
      'const chip = <span className="rounded-full px-2">Off</span>;',
    ],
    good: [
      "const style = { width: 6, height: 6, borderRadius: 'var(--ui-radius-pill)' };",
      "const dot = {\n  width: size,\n  height: size,\n  borderRadius: 'var(--ui-radius-pill)',\n  ...extra,\n};",
      'const CSS = `\n.x-dot { width: 6px; height: 6px; border-radius: var(--ui-radius-pill); }\n`;',
      "const style = { borderRadius: 'var(--ui-radius)', padding: '1px 7px' };",
    ],
  },
  {
    key: 'TK-10 font size under 12px',
    id: 'TK-10',
    rule: 'No interface text is set below 12px: not by an inline `fontSize`, a `fontSize` attribute, a `text-[…px]` class, a size in a CSS string or a custom property a font size reads; a size that shrinks from another (`0.88em`) has a floor, `max(12px, …)`.',
    fix: "write 'var(--fs-md)', the smallest step of the type scale (13px, on the desktop and the phone), or 'max(12px, 0.88em)' for a relative size, and give the element the room its text needs instead of shrinking the text.",
    find: (file, { sizeProps = new Set() } = {}) => {
      const sizes = new Set([...sizeProps, ...fontSizeProperties([], [file.text])]);
      return [
        ...propHits(file, (prop) => (prop.name === 'fontSize' || prop.name.startsWith('--fs-') || sizes.has(prop.name)) && smallFontSize(prop.value)),
        ...elementHits(file, (element) => ['fontSize', 'font-size'].some((name) => smallFontSize(text(element.attrs.get(name))))),
        ...file.strings.flatMap((string) => {
          const found = [...string.text.matchAll(/(?<![\w-])text-\[([\d.]+)px\]|(?:^|[;{\s])(?:font(?:-size)?|--fs-[\w-]+):\s*([^;}]*)/g)]
            .find(([, cls, declared]) => (cls ? Number(cls) < MIN_FONT_PX : smallFontSizes(declared).length > 0 || shrinksBelowFloor(declared)));
          return found ? [file.hit(string.at, found[0])] : [];
        }),
      ];
    },
    bad: [
      'const style = { fontSize: 11 };',
      "const style = { color: 'var(--term-mid)', fontSize: compact ? '10px' : 'var(--fs-md)' };",
      'const a = <text x={4} y={12} fontSize={10}>42</text>;',
      'const a = <span className="text-[10px] text-fg-muted">New</span>;',
      'const CSS = `.x-tag { font-size: 10.5px; }`;',
      "const vars = { '--row-size': '11px' }; const style = { fontSize: 'var(--row-size)' };",
      "const style = { fontSize: '0.85em' };",
    ],
    good: [
      "const style = { fontSize: 'var(--fs-md)', lineHeight: 1.4, padding: '2px 6px' };",
      'const style = { fontSize: 14, borderWidth: 1 }; const a = <Icon size={10} />;',
      "const style = { fontSize: 'calc(var(--fs-xl) + 1px)' }; const scaled = { fontSize: base * 0.9 };",
      'const a = <span className="text-[13px] text-xs">New</span>;',
      'const CSS = `.x-tag { font-size: var(--fs-md); padding: 0 4px; }`;',
      "const style = { fontSize: 'max(12px, 0.85em)', lineHeight: '1.2em' };",
    ],
  },
  {
    key: 'TK-24 shadow literal',
    id: 'TK-24',
    rule: 'A shadow comes from its elevation token, never a literal colour.',
    fix: 'use var(--term-float-shadow), var(--ui-popover-shadow), var(--ui-tooltip-shadow) or var(--sel-bar-shadow); in flow, no shadow.',
    find: (file) => propHits(file, (prop) => prop.name === 'boxShadow' && /rgba?\(|#[0-9a-f]{3,8}\b/i.test(prop.value)),
    bad: ["const style = { boxShadow: '0 4px 14px rgba(0,0,0,.08)' };"],
    good: ["const style = { boxShadow: 'var(--term-float-shadow)' };"],
  },
];

/**
 * TK-01, across stylesheets and components: every `var(--x)` names a property
 * that something defines. Defined: `--x:` in a stylesheet or @property, and any
 * `--x` a .ts/.tsx string or index.html names outside a var() (a style key, a
 * setProperty call, a CSS string); a string ending in `-` (`--term-chart-${i}`)
 * defines the names that start with it. Libraries own --tw-*, --mantine-*,
 * --shiki-* and Sonner's --width and offsets.
 */
const UNDEFINED = {
  key: 'TK-01 undefined custom property',
  id: 'TK-01',
  rule: 'Every `var(--x)` is defined: in index.css, by cssVarsFor() (components/terminal/tokens.ts), by a prefs effect, or by the component that sets it.',
  fix: 'correct the name (a typo paints nothing), or define the property; an override hook nobody sets yet is read with a fallback and gets its setter.',
  find: (file, { defined, prefixes }) => textHits(file, VAR_READ, ([, name]) => !name.endsWith('-') && !defined.has(name) && !LIBRARY_PROPERTY.test(name)
    && !prefixes.some((prefix) => name.startsWith(prefix))),
};

/** The custom properties a set of sources defines: exact names, and the prefixes of names built in a template. */
function definedProperties(stylesheets, scripts, pages = []) {
  const defined = new Set();
  const prefixes = new Set();
  for (const { text: css } of stylesheets) {
    for (const [, name] of css.matchAll(/(--[\w-]+)\s*:/g)) defined.add(name);
    for (const [, name] of css.matchAll(/@property\s+(--[\w-]+)/g)) defined.add(name);
  }
  const named = (string) => {
    for (const match of string.matchAll(/--[\w-]+/g)) {
      if (/var\(\s*$/.test(string.slice(0, match.index))) continue;
      if (match[0].endsWith('-') && match.index + match[0].length === string.length) prefixes.add(match[0]);
      else defined.add(match[0]);
    }
  };
  for (const { strings } of scripts) for (const string of strings) named(string.text);
  for (const page of pages) for (const [, quoted] of page.matchAll(/['"`](--[\w-]+)['"`]/g)) defined.add(quoted);
  return { defined, prefixes: [...prefixes] };
}

const baseline = readBaseline('tsx');
const sample = (code, name = 'components/terminal/Sample.tsx') => tsSource(ts, name, code);

describe('design rules in components', () => {
  const read = (keep, parse) => sourceFiles(keep).flatMap((path) => {
    const raw = readSource(path);
    return raw === null ? [] : [parse(nameOf(path), raw)];
  });
  // Parsing every source takes seconds, so the scans share one read.
  let scripts;
  const sources = () => (scripts ??= read((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$|\.d\.ts$/.test(name), (name, raw) => tsSource(ts, name, raw)));
  // What a scan needs beyond its own file: the custom properties a font size reads, in a stylesheet or inline.
  let shared;
  const context = () => (shared ??= {
    sizeProps: fontSizeProperties(read((name) => name.endsWith('.css'), cssSource), sources().map(({ text: raw }) => raw)),
  });

  for (const scan of SCANS) {
    it(`${scan.key}: ${scan.rule}`, () => {
      const report = ratchetReport(scan, findingsOf(scan, sources(), context()), baseline[scan.key]);
      if (report) throw new Error(report);
    }, 30_000);

    it(`${scan.key}: the scan flags its bad samples and passes its good ones`, () => {
      for (const code of scan.bad) expect(scan.find(sample(code)), code).not.toEqual([]);
      for (const code of scan.good) expect(scan.find(sample(code)), code).toEqual([]);
    });
  }

  it(`${UNDEFINED.key}: ${UNDEFINED.rule}`, () => {
    const stylesheets = read((name) => name.endsWith('.css'), cssSource);
    const names = definedProperties(stylesheets, sources(), [readFileSync(join(SRC, '..', 'index.html'), 'utf8')]);
    const report = ratchetReport(UNDEFINED, findingsOf(UNDEFINED, [...stylesheets, ...sources()], names), baseline[UNDEFINED.key]);
    if (report) throw new Error(report);
  }, 30_000);

  it(`${UNDEFINED.key}: the scan flags a name nothing defines and passes defined, built and library names`, () => {
    const sheet = cssSource('a.css', ':root { --term-fg: #111; }\n.x { color: var(--term-fg); background: var(--term-hover); width: var(--tw-ring); fill: var(--term-chart-2); }');
    const script = sample("const style = { '--row-h': '28px', height: 'var(--row-h)', gap: 'var(--row-gap, 4px)' };\nconst series = [1, 2].map((i) => [`--term-chart-${i}`, color]);\n// var(--in-a-comment)");
    const names = definedProperties([sheet], [script]);
    expect(UNDEFINED.find(sheet, names).map(({ text: shown }) => shown)).toEqual([expect.stringContaining('var(--term-hover')]);
    expect(UNDEFINED.find(script, names).map(({ text: shown }) => shown)).toEqual([expect.stringContaining('var(--row-gap')]);
  });

  it('keeps no baseline for a scan that is gone', () => {
    expect(Object.keys(baseline).filter((key) => key !== UNDEFINED.key && !SCANS.some((scan) => scan.key === key))).toEqual([]);
  });

  it('reads code without its comments, and strings, templates and JSX as they are', () => {
    const file = sample([
      "const url = 'https://example.com/a'; // transition: all",
      '/* <Tooltip /> */ const tip = <HoverTip label="a // b">x // y</HoverTip>;',
      'const css = `.a:hover { color: ${tone}; } /* kept: it is CSS */`;',
    ].join('\n'));
    expect(file.code).not.toMatch(/transition: all|<Tooltip/);
    expect(file.code).toContain("'https://example.com/a'");
    expect(file.code).toContain('x // y');
    expect(file.elements.map(({ tag }) => tag)).toEqual(['HoverTip']);
    expect(file.templates[0].text).toBe('.a:hover { color: xxxxxxx; } /* kept: it is CSS */');
  });
});
