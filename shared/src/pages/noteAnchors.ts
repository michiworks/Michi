/**
 * Where a saved page's note sits on its file (docs/features/unified-pages.md,
 * "Pinned notes"): a passage of a Markdown file's rendered text, an element
 * of an HTML page, or a point of an image. A note without an anchor belongs to
 * the whole page. The file is never changed: an anchor describes the place
 * well enough to find it again after the file is edited elsewhere, the way the
 * W3C Web Annotation selectors do (TextQuoteSelector with a position hint).
 *
 * `x` and `y` are fractions of the element's or the image's box, so a pin
 * moves and scales with what it is pinned to. `hash` is the SHA-256 of the
 * file the anchor was made on, when the client could compute it.
 */
import { isRecord } from '../guards';

export type NoteAnchor =
  | { kind: 'text'; exact: string; prefix?: string; suffix?: string; start?: number; hash?: string }
  | { kind: 'element'; selector: string; tag: string; text?: string; x: number; y: number; hash?: string }
  | { kind: 'point'; x: number; y: number };

export const NOTE_ANCHOR_LIMITS = { exact: 500, context: 64, selector: 400, tag: 32, text: 120 } as const;

const HASH = /^[0-9a-f]{64}$/;
const TAG = /^[a-z][a-z0-9-]*$/;

const fraction = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const short = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
const keysWithin = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).every((key) => allowed.includes(key));

/** A valid anchor as stored, or null; every field outside its kind is refused. */
export function parseNoteAnchor(value: unknown): NoteAnchor | null {
  if (!isRecord(value)) return null;
  if (value.hash !== undefined && !(typeof value.hash === 'string' && HASH.test(value.hash))) return null;
  const hash = value.hash === undefined ? {} : { hash: value.hash as string };
  switch (value.kind) {
    case 'text': {
      if (!keysWithin(value, ['kind', 'exact', 'prefix', 'suffix', 'start', 'hash'])) return null;
      if (!short(value.exact, NOTE_ANCHOR_LIMITS.exact) || !value.exact.trim()) return null;
      if (value.prefix !== undefined && !short(value.prefix, NOTE_ANCHOR_LIMITS.context)) return null;
      if (value.suffix !== undefined && !short(value.suffix, NOTE_ANCHOR_LIMITS.context)) return null;
      if (value.start !== undefined && !(Number.isSafeInteger(value.start) && (value.start as number) >= 0)) return null;
      return {
        kind: 'text', exact: value.exact,
        ...(value.prefix === undefined ? {} : { prefix: value.prefix as string }),
        ...(value.suffix === undefined ? {} : { suffix: value.suffix as string }),
        ...(value.start === undefined ? {} : { start: value.start as number }),
        ...hash,
      };
    }
    case 'element': {
      if (!keysWithin(value, ['kind', 'selector', 'tag', 'text', 'x', 'y', 'hash'])) return null;
      if (!short(value.selector, NOTE_ANCHOR_LIMITS.selector) || !value.selector.trim()) return null;
      if (!short(value.tag, NOTE_ANCHOR_LIMITS.tag) || !TAG.test(value.tag)) return null;
      if (value.text !== undefined && !short(value.text, NOTE_ANCHOR_LIMITS.text)) return null;
      if (!fraction(value.x) || !fraction(value.y)) return null;
      return {
        kind: 'element', selector: value.selector, tag: value.tag,
        ...(value.text === undefined ? {} : { text: value.text as string }),
        x: value.x, y: value.y, ...hash,
      };
    }
    case 'point':
      if (!keysWithin(value, ['kind', 'x', 'y']) || !fraction(value.x) || !fraction(value.y)) return null;
      return { kind: 'point', x: value.x, y: value.y };
    default:
      return null;
  }
}

/**
 * The spot an anchor names: notes added at one spot (a reply copies the
 * anchor) share it, so they read as one thread there. The file hash and the
 * position hint are left out, as they say where the spot was, not which it is.
 */
export function noteAnchorKey(anchor: NoteAnchor): string {
  switch (anchor.kind) {
    case 'text': return JSON.stringify(['text', anchor.exact, anchor.prefix ?? '', anchor.suffix ?? '']);
    case 'element': return JSON.stringify(['element', anchor.selector, anchor.tag, anchor.text ?? '', round(anchor.x), round(anchor.y)]);
    case 'point': return JSON.stringify(['point', round(anchor.x), round(anchor.y)]);
  }
}

const round = (value: number) => Math.round(value * 1000) / 1000;
