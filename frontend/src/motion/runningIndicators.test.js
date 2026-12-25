import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// Vitest stubs CSS imports (css: false), so sources and stylesheets are read
// from disk; a .js test, since the frontend's TypeScript has no Node types.
const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const plain = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const read = (path) => plain(readFileSync(join(src, path), 'utf8'));

function files(dir, pick) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'vendor-blocks' ? [] : files(path, pick);
    return pick(entry.name) ? [path] : [];
  });
}
const sources = () => files(src, (name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name));
const stylesheets = () => files(src, (name) => name.endsWith('.css'));

function rule(css, selector) {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`no ${selector} rule`);
  return css.slice(at, css.indexOf('}', at));
}

/** Every rule of a stylesheet as [selector, declarations], and its @keyframes as name → body. */
function parse(css) {
  const rules = [];
  const frames = new Map();
  const open = [];
  let buffer = '';
  for (const char of css) {
    if (char === '{') { open.push(buffer.trim()); buffer = ''; continue; }
    if (char !== '}') { buffer += char; continue; }
    const head = open.pop() ?? '';
    const keyframes = open.find((outer) => outer.startsWith('@keyframes'));
    if (keyframes) frames.set(keyframes.split(/\s+/)[1], `${frames.get(keyframes.split(/\s+/)[1]) ?? ''}${buffer};`);
    else if (!head.startsWith('@')) rules.push([head.replace(/\s+/g, ' '), buffer]);
    buffer = '';
  }
  return { rules, frames };
}

it('loops running indicators through classes, which the reduced-motion rules can stop', () => {
  const inline = /['"`](tpulse|termBreathe|pulse|tspin|tblink) [^'"`]*infinite['"`]/;
  const offenders = sources().filter((path) => inline.test(readFileSync(path, 'utf8')));
  expect(offenders.map((path) => relative(src, path))).toEqual([]);
});

/**
 * The loops that fade in and out and are not "running": a placeholder for
 * content still loading, the dots of someone typing, the mic while it
 * records, a terminal waiting to reconnect. Nothing is added here to make a
 * running mark breathe: running is a spinner, or still.
 */
const NOT_RUNNING = [
  /^t-skeleton-pulse(?:-soft)?$/,
  /^bounce-dot$/,
  /^termBreathe$/,
  /^backend-terminal-breathe$/,
];

it('lets nothing that says "running" breathe: a loop that fades is a skeleton, typing dots, the mic or a reconnect', () => {
  const sheets = stylesheets().map((path) => ({ path: relative(src, path), ...parse(plain(readFileSync(path, 'utf8'))) }));
  const frames = new Map(sheets.flatMap((sheet) => [...sheet.frames]));
  const breathing = [];
  for (const { path, rules } of sheets) {
    for (const [selector, body] of rules) {
      for (const line of body.split(';').map((text) => text.trim()).filter((text) => /^animation\s*:/.test(text) && /\binfinite\b/.test(text))) {
        const name = line.replace(/^animation\s*:/, '').split(/[\s,]+/).find((word) => frames.has(word));
        if (name && /\bopacity\s*:/.test(frames.get(name)) && !NOT_RUNNING.some((allowed) => allowed.test(name))) breathing.push(`${path}: ${selector} { ${line} }`);
      }
    }
  }
  expect(breathing).toEqual([]);
  // The mic is the only user of the one breathing loop left in index.css.
  const users = sheets.flatMap(({ rules }) => rules.filter(([, body]) => /\btermBreathe\b/.test(body)).map(([selector]) => selector));
  expect(users).toEqual([".composer-dictate[aria-pressed='true'] svg"]);
  // The loops this replaced are gone, keyframes and all.
  for (const gone of ['tpulse', 'map-glow-breathe', 'map-live-blink', 'sched-pulse']) expect(frames.has(gone), gone).toBe(false);
});

it('shows running as the spinner: one ring for the spinner and for a running dot, its arc in --term-run', () => {
  const css = read('index.css');
  const spinner = rule(css, '.agent-spinner,\n.term-dot-i--run');
  expect(spinner).toContain('animation: tspin var(--t-loop-fast) linear infinite');
  // Running takes --term-run, not the accent a user may pick red.
  expect(spinner).toContain('border-top-color: var(--term-run)');
  expect(rule(css, '.agent-glyph-run')).toContain('animation: tspin var(--t-loop-fast) linear infinite');
  // A phone's pane status and the other dots take the same class instead of a loop of their own.
  expect(rule(read('components/terminal/mobile.css'), '.mobile-pane-status')).not.toContain('animation');
  expect(readFileSync(join(src, 'components/terminal/MobilePaneSwitcher.tsx'), 'utf8')).toContain('"mobile-pane-status term-dot-i--run"');
});

it('keeps a live label and the Map’s streaming card still', () => {
  const css = read('index.css');
  expect(css).not.toContain('.term-shimmer');
  const card = rule(css, '.map-card--breathe::after');
  expect(card).toContain('border: 1px solid var(--term-accent)');
  expect(card).not.toMatch(/animation|box-shadow|opacity/);
  // The edge feeding a streaming card keeps its running dashes (owner 2026-11-15).
  expect(rule(css, '.map-edge--flow')).toContain('animation: map-edge-flow var(--t-loop-fast) linear infinite');
});

it('spins the area sidebar spinner at the shared pace and stops it under reduced motion', () => {
  const css = read('components/terminal/rail/rail.css');
  expect(rule(css, '.area-side__spin')).toContain('tspin var(--t-loop-fast)');
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*\.area-side__spin \{ animation: none; \}/);
});
