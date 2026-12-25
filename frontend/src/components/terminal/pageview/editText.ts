/**
 * What the file reads like while versions are tried and picked: pure, for
 * useEditPreview.ts. A pick shows at once and lies over the file until the
 * file read after it was saved has it, so nothing blinks in between.
 */
import { editPlace, editVersion, noteAnchorKey, plainText, withEditVersion, type PageBlock, type WorkEdit } from 'michi-shared';
import { resolveTextAnchor, type TextAnchor } from '../../../lib/noteAnchors';
import { markdownPlain } from '../../../state/branchAnchors';
import { editAnchor } from './noteModel';

export interface Pick {
  /** The edit as it stood when the version was picked. */
  edit: WorkEdit;
  version: number;
  /** The file as it was read then, and what the picks up to this one make of it; null: its words were not found here. */
  from: string;
  to: string | null;
  saved: boolean;
}
export interface Preview { editId: string; version: number }

/** Picks a new read of the file no longer needs: saved, and the file has changed since. */
export const openPicks = (picks: readonly Pick[], file: string): readonly Pick[] =>
  (picks.some((pick) => pick.saved && pick.from !== file) ? picks.filter((pick) => !pick.saved || pick.from === file) : picks);

export function withPicks(file: string, picks: readonly Pick[]): string {
  // The file may have a pick already whose answer is still on its way.
  return picks.reduce((text, pick) => (text === pick.to ? text : withEditVersion(text, pick.edit, pick.version) ?? text), file);
}

export const editsWithPicks = (edits: readonly WorkEdit[], picks: readonly Pick[]): readonly WorkEdit[] =>
  (picks.length ? edits.map((edit) => { const pick = picks.findLast((one) => one.edit.id === edit.id); return pick ? { ...edit, picked: pick.version } : edit; }) : edits);

/** Where an edit is marked: its note's spot, which may have moved since it was written, else where the note was. */
export function editKey(edit: WorkEdit, notes: readonly PageBlock[]): string {
  const anchor = editAnchor(edit, notes);
  return anchor ? noteAnchorKey(anchor) : `page:${edit.noteId}`;
}

/** The edits worth offering: the last one of each spot, and those before it whose words still stand in the file. */
export function standingEdits(edits: readonly WorkEdit[], text: string | null, notes: readonly PageBlock[]): readonly WorkEdit[] {
  const last = new Map(edits.map((edit) => [editKey(edit, notes), edit.id]));
  const kept = edits.filter((edit) => text === null || last.get(editKey(edit, notes)) === edit.id || editPlace(text, edit) !== null);
  return kept.length === edits.length ? edits : kept;
}

// ── Where a changed passage is in the rendered text ──────────────────────

const asRead = (source: string) => markdownPlain(plainText(source));
/** This much of what stood beside a passage, still there, tells it from the same words elsewhere. */
const BESIDE = 8;

function besideIt(text: string, start: number, end: number, { prefix = '', suffix = '' }: TextAnchor): boolean {
  const before = prefix.slice(-BESIDE), after = suffix.slice(0, BESIDE);
  return (!!before && text.slice(0, start).endsWith(before)) || (!!after && text.startsWith(after, end));
}

/** Every place `words` stand, whatever white space the rendering put between them. */
function everyPlace(text: string, words: string): Array<{ start: number; end: number }> {
  const parts = words.split(' ').filter(Boolean).slice(0, 60);
  if (!parts.length) return [];
  const pattern = new RegExp(parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'), 'g');
  return [...text.matchAll(pattern)].map((hit) => ({ start: hit.index, end: hit.index + hit[0].length }));
}

/**
 * The passage a comment was about, after its words were changed: as it was,
 * where what stood beside it still does; the words the file has now; what is
 * now between its neighbours. Null rather than a guess.
 */
export function editedPassage(text: string, anchor: TextAnchor, edits: readonly WorkEdit[]): { start: number; end: number } | null {
  const was = resolveTextAnchor(text, anchor);
  if (was && (besideIt(text, was.start, was.end, anchor) || (!anchor.prefix && !anchor.suffix))) return was;
  // While another version is tried, that one is what the file reads.
  const tries = [...edits].reverse().flatMap((edit) => [editVersion(edit, edit.picked) ?? '', ...edit.versions]);
  for (const words of tries) {
    const places = everyPlace(text, asRead(words));
    const beside = places.filter((place) => besideIt(text, place.start, place.end, anchor));
    const place = beside.length === 1 ? beside[0] : places.length === 1 ? places[0] : undefined;
    if (place) return place;
  }
  const { prefix, suffix } = anchor;
  if (prefix && suffix) {
    const from = text.indexOf(prefix), start = from + prefix.length, end = from < 0 ? -1 : text.indexOf(suffix, start);
    // An empty range has no line to sit beside: it takes the character after it.
    if (end >= 0 && end - start <= 2 * anchor.exact.length + 500) return { start, end: Math.max(end, start + 1) };
  }
  return was;
}
