/**
 * Finding a pinned note's passage in a Markdown file's rendered text, before
 * and after the file changes (docs/features/unified-pages.md, "Pinned notes").
 *
 * The text is the rendered document's text nodes joined as they are
 * (`textContent`, which a Range's `toString()` agrees with), so an offset here
 * is an offset there. A passage is found again in four steps, the way
 * Hypothesis anchors annotations: where it was; exactly, with the context and
 * the old position choosing between repeats; approximately, for a passage long
 * enough to judge; otherwise not at all. A wrong place is worse than none.
 */
import { NOTE_ANCHOR_LIMITS, type NoteAnchor } from 'michi-shared';
import { approxSearch } from './approxStringMatch';

export type TextAnchor = Extract<NoteAnchor, { kind: 'text' }>;
/** `pinned`: the passage as it was. `changed`: a close match, the passage having been edited. */
export type AnchorFit = 'pinned' | 'changed';
export interface TextFit { start: number; end: number; fit: AnchorFit }

const CONTEXT_CHARS = 32;
/** Shorter passages are found only exactly: an approximate match of a word or two is as likely elsewhere. */
const MIN_FUZZY_CHARS = 12;
/** An approximate match differs in at most this share of the passage. */
const MAX_ERROR_SHARE = 0.25;
/** Exact repeats weighed at most; a passage repeated more often is judged by its first ones. */
const MAX_REPEATS = 200;

/** The passage between `start` and `end` of `text`, trimmed of the whitespace a selection catches, as an anchor. */
export function describeTextAnchor(text: string, start: number, end: number, hash?: string): TextAnchor | null {
  let from = Math.max(0, start);
  let to = Math.min(text.length, end);
  while (from < to && /\s/.test(text[from]!)) from += 1;
  while (to > from && /\s/.test(text[to - 1]!)) to -= 1;
  if (to <= from) return null;
  const exact = text.slice(from, Math.min(to, from + NOTE_ANCHOR_LIMITS.exact));
  const prefix = text.slice(Math.max(0, from - CONTEXT_CHARS), from);
  const suffix = text.slice(from + exact.length, from + exact.length + CONTEXT_CHARS);
  return { kind: 'text', exact, ...(prefix ? { prefix } : {}), ...(suffix ? { suffix } : {}), start: from, ...(hash ? { hash } : {}) };
}

/** How much of the anchor's context surrounds `start`–`end`: 1 when all of it, as the share of characters that agree. */
function contextScore(text: string, start: number, end: number, prefix: string, suffix: string): number {
  if (!prefix && !suffix) return 0;
  let before = 0;
  while (before < prefix.length && text[start - 1 - before] === prefix[prefix.length - 1 - before]) before += 1;
  let after = 0;
  while (after < suffix.length && text[end + after] === suffix[after]) after += 1;
  return (before + after) / (prefix.length + suffix.length);
}

/** Where the anchor's passage is in `text`, or null when it cannot be told. */
export function resolveTextAnchor(text: string, anchor: TextAnchor): TextFit | null {
  const { exact } = anchor;
  const prefix = anchor.prefix ?? '';
  const suffix = anchor.suffix ?? '';
  const hint = anchor.start;
  if (!exact) return null;

  // 1. Where it was.
  if (hint !== undefined && text.startsWith(exact, hint)) return { start: hint, end: hint + exact.length, fit: 'pinned' };

  // 2. Exactly, elsewhere.
  const short = exact.trim().length < MIN_FUZZY_CHARS;
  const repeats: number[] = [];
  for (let at = text.indexOf(exact); at >= 0 && repeats.length < MAX_REPEATS; at = text.indexOf(exact, at + 1)) repeats.push(at);
  if (repeats.length === 1) return { start: repeats[0]!, end: repeats[0]! + exact.length, fit: 'pinned' };
  if (repeats.length > 1) {
    const ranked = repeats
      .map((at) => ({ at, context: contextScore(text, at, at + exact.length, prefix, suffix), distance: hint === undefined ? 0 : Math.abs(at - hint) }))
      .sort((a, b) => b.context - a.context || a.distance - b.distance);
    const best = ranked[0]!;
    if (best.context >= 0.5) return { start: best.at, end: best.at + exact.length, fit: 'pinned' };
    // The context changed too: a short passage could be any of its repeats; a longer one is taken nearest where it was.
    if (short || best.context === 0 && hint === undefined) return null;
    return { start: best.at, end: best.at + exact.length, fit: 'changed' };
  }

  // 3. Approximately.
  if (short) return null;
  const maxErrors = Math.floor(exact.length * MAX_ERROR_SHARE);
  const matches = approxSearch(text, exact, maxErrors);
  if (matches.length === 0) return null;
  const scored = matches.slice(0, MAX_REPEATS).map((match) => {
    const quote = 1 - match.errors / exact.length;
    const context = contextScore(text, match.start, match.end, prefix, suffix);
    const position = hint === undefined || text.length === 0 ? 0 : 1 - Math.min(1, Math.abs(match.start - hint) / text.length);
    return { match, quote, score: 50 * quote + 20 * context + 2 * position };
  }).sort((a, b) => b.score - a.score);
  const best = scored[0]!;
  if (best.quote < 1 - MAX_ERROR_SHARE) return null;
  return { start: best.match.start, end: best.match.end, fit: 'changed' };
}

// ── The rendered text of a container ─────────────────────────────────────

/** The text anchors are described in: every text node under `root`, joined as they are. */
export function containerText(root: Node): string {
  return root.textContent ?? '';
}

/** The offset into containerText(root) of a DOM boundary point inside it, or null when it lies outside. */
export function textOffsetOf(root: Node, node: Node, offset: number): number | null {
  if (!root.contains(node)) return null;
  const range = root.ownerDocument!.createRange();
  range.setStart(root, 0);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** The DOM range of containerText(root).slice(start, end), or null when the offsets fall outside it. */
export function rangeAtOffsets(root: Node, start: number, end: number): Range | null {
  const doc = root.ownerDocument!;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  let seen = 0;
  let started = false;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const length = node.data.length;
    if (!started && start <= seen + length) {
      range.setStart(node, start - seen);
      started = true;
    }
    if (started && end <= seen + length) {
      range.setEnd(node, end - seen);
      return range;
    }
    seen += length;
  }
  return null;
}

/** The SHA-256 of a file's text, hex, or undefined where Web Crypto is unavailable (an insecure origin). */
export async function textSha256(text: string): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return undefined;
  try {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}
