/**
 * Platform detection + keyboard-shortcut formatting.
 *
 * The key handlers take ⌘ or Ctrl for the same bindings (the shell's main
 * handler takes one but not both, leaving ⌃⌘ chords to macOS) — this module
 * only exists to render the *display* string in tooltips, the palette, and
 * the Settings cheat sheet.
 *
 * Mac convention:   '⌘K', '⌘↵', '⇧⌘F'      (glyphs, no separator)
 * Win/Linux:        'Ctrl+K', 'Ctrl+Enter', 'Ctrl+Shift+F'  (words, '+' separator)
 */

export const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPod|iPhone|iPad/.test(navigator.platform);

const MOD = IS_MAC ? '⌘' : 'Ctrl';
const ALT = IS_MAC ? '⌥' : 'Alt';
const SHIFT = IS_MAC ? '⇧' : 'Shift';
const CTRL = IS_MAC ? '⌃' : 'Ctrl';
const ENTER = IS_MAC ? '↵' : 'Enter';
const SEP = IS_MAC ? '' : '+';

type Token = 'mod' | 'alt' | 'shift' | 'ctrl' | 'enter' | (string & {});

/**
 * Where each modifier goes, in the platform's own order: on a Mac Control,
 * Option, Shift, Command (⌃⌥⇧⌘, Apple Style Guide); elsewhere Ctrl, Alt,
 * Shift (Microsoft Style Guide). Keys that are not modifiers follow, as given.
 */
const MODIFIER_RANK: Readonly<Record<string, number>> = IS_MAC
  ? { ctrl: 0, alt: 1, shift: 2, mod: 3 }
  : { ctrl: 0, mod: 0, alt: 1, shift: 2 };

/**
 * Format a keyboard shortcut for display, modifiers in the platform's order
 * whatever order the caller names them in.
 *
 *   kbd('mod', 'K')             → '⌘K'        / 'Ctrl+K'
 *   kbd('shift', 'mod', 'F')    → '⇧⌘F'       / 'Ctrl+Shift+F'
 *   kbd('mod', 'alt', 'T')      → '⌥⌘T'       / 'Ctrl+Alt+T'
 *   kbd('mod', 'enter')         → '⌘↵'        / 'Ctrl+Enter'
 *   kbd('mod', ',')             → '⌘,'        / 'Ctrl+,'
 *   kbd('ctrl', 'Tab')          → '⌃Tab'      / 'Ctrl+Tab'
 *   kbd('enter')                → '↵'         / 'Enter'
 */
export function kbd(...parts: Token[]): string {
  const rank = (p: Token) => MODIFIER_RANK[p] ?? Number.POSITIVE_INFINITY;
  return parts
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i)
    .map(({ p }) => {
      switch (p) {
        case 'mod':
          return MOD;
        case 'alt':
          return ALT;
        case 'shift':
          return SHIFT;
        case 'ctrl':
          return CTRL;
        case 'enter':
          return ENTER;
        default:
          return p;
      }
    })
    .join(SEP);
}
