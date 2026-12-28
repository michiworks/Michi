/**
 * A saved page's notes as the viewer shows them (docs/features/unified-pages.md,
 * "Pinned notes"): which are open or done, which share a spot of the file,
 * what each spot is called, and the page writes that add, edit, mark done and
 * remove a note. Pure: PageView, PageNotes and NotePins draw from it.
 */
import { noteAnchorKey, SAVED_SOURCE_BLOCK_ID, type NoteAnchor, type PageBlock, type PageBlockInput, type PageDto, type PageEditOp, type WorkEdit } from 'michi-shared';
import { pageBlockTarget } from '../spaces/metaChat/blockTarget';

/** The notes of a saved page: every block after its `saved-source` block (all of them while the sync restores a deleted one). */
export function savedPageNotes(page: Pick<PageDto, 'blocks'>): PageBlock[] {
  const source = page.blocks.findIndex((block) => block.id === SAVED_SOURCE_BLOCK_ID);
  return source < 0 ? [...page.blocks] : page.blocks.slice(source + 1);
}

type MarkdownNote = Extract<PageBlock, { type: 'markdown' }>;

export function isMarkdownNote(note: PageBlock): note is MarkdownNote {
  return note.type === 'markdown';
}

export function noteAnchor(note: PageBlock): NoteAnchor | undefined {
  return isMarkdownNote(note) ? note.anchor : undefined;
}

export function isDone(note: PageBlock): boolean {
  return isMarkdownNote(note) && note.resolved === true;
}

/** An agent's note carries the conversation it came from; the person's carries none. */
export function isAgentNote(note: PageBlock): boolean {
  return note.sources?.[0]?.nodeId !== undefined;
}

export function noteText(note: PageBlock): string {
  return isMarkdownNote(note) ? note.text : pageBlockTarget(note).content;
}

/** When a note was last written, for its time and the list's order. */
export function noteTime(note: PageBlock): number | undefined {
  return note.edit?.at;
}

/** Open notes pinned to one spot, oldest first: a thread there; and what its Bot changed there, where it did. */
export interface NoteSpot { key: string; anchor: NoteAnchor; notes: PageBlock[]; edits?: WorkEdit[] }

/** The spots of the open pinned notes, in the order their first notes were added. */
export function openSpots(notes: readonly PageBlock[]): NoteSpot[] {
  const spots = new Map<string, NoteSpot>();
  for (const note of notes) {
    const anchor = noteAnchor(note);
    if (!anchor || isDone(note)) continue;
    const key = noteAnchorKey(anchor);
    const spot = spots.get(key);
    if (spot) spot.notes.push(note);
    else spots.set(key, { key, anchor, notes: [note] });
  }
  return [...spots.values()];
}

/** Where a change is marked: its note's spot, which may have moved since, else where the note was when it was read. */
export function editAnchor(edit: WorkEdit, notes: readonly PageBlock[]): NoteAnchor | null {
  const note = notes.find((one) => one.id === edit.noteId);
  return (note && noteAnchor(note)) ?? edit.anchor;
}

/** The spots, with those a Bot changed, whose notes may all be done. */
export function spotsWithEdits(spots: readonly NoteSpot[], edits: readonly WorkEdit[], notes: readonly PageBlock[]): readonly NoteSpot[] {
  if (!edits.length) return spots;
  const all = new Map(spots.map((spot) => [spot.key, spot]));
  for (const edit of edits) {
    const anchor = editAnchor(edit, notes);
    if (!anchor) continue;
    const key = noteAnchorKey(anchor), spot = all.get(key) ?? { key, anchor, notes: [] };
    all.set(key, { ...spot, edits: [...(spot.edits ?? []), edit] });
  }
  return [...all.values()];
}

const clip = (text: string, max: number) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** What a spot is called in the list and its thread: the passage, the element's words, or the point. */
export function spotLabel(anchor: NoteAnchor | undefined): string {
  if (!anchor) return 'Whole page';
  switch (anchor.kind) {
    case 'text': return `“${clip(anchor.exact, 48)}”`;
    case 'element': return anchor.text ? `“${clip(anchor.text, 48)}”` : `<${anchor.tag}>`;
    case 'point': return 'A point on the image';
  }
}

/** Consecutive notes by the same writer, shown under one name. */
export interface NoteRun { agent: boolean; nodeId?: string; notes: PageBlock[] }

export function noteRuns(notes: readonly PageBlock[]): NoteRun[] {
  const runs: NoteRun[] = [];
  for (const note of notes) {
    const nodeId = note.sources?.[0]?.nodeId;
    const last = runs.at(-1);
    if (last && last.nodeId === nodeId) last.notes.push(note);
    else runs.push({ agent: nodeId !== undefined, ...(nodeId === undefined ? {} : { nodeId }), notes: [note] });
  }
  return runs;
}

// ── Writes ──────────────────────────────────────────────────────────────

/** The page edits a change makes against the page as read; null when the note it names is gone. */
export type NoteWrite = (page: PageDto) => PageEditOp[] | null;

/** A Markdown note after the page's current last block; never touching saved-source, which the sync owns. */
export function addNote(text: string, anchor?: NoteAnchor): NoteWrite {
  return (page) => [{ op: 'insert', block: { type: 'markdown', text, ...(anchor ? { anchor } : {}) }, after: page.blocks.at(-1)?.id ?? null }];
}

function noteContent(note: MarkdownNote): Extract<PageBlockInput, { type: 'markdown' }> {
  const { id: _id, rev: _rev, sources: _sources, edit: _edit, ...content } = note;
  return content as Extract<PageBlockInput, { type: 'markdown' }>;
}

function changeNote(id: string, change: (content: Extract<PageBlockInput, { type: 'markdown' }>) => PageBlockInput): NoteWrite {
  return (page) => {
    const note = page.blocks.find((block) => block.id === id);
    return note && isMarkdownNote(note) ? [{ op: 'update', id, block: change(noteContent(note)) }] : null;
  };
}

export function markDone(id: string, done: boolean): NoteWrite {
  return changeNote(id, ({ resolved: _resolved, ...content }) => (done ? { ...content, resolved: true } : content));
}

/** New words drop the segment sources, which name the old words' segments. */
export function editNote(id: string, text: string): NoteWrite {
  return changeNote(id, ({ segmentSources: _segments, ...content }) => ({ ...content, text }));
}

/** Every open note at each of these spots, pinned to the spot's new anchor: a pin pinned again, or found where it moved. */
export function moveNotes(moved: ReadonlyMap<string, NoteAnchor>): NoteWrite {
  return (page) => {
    const ops: PageEditOp[] = [];
    for (const note of savedPageNotes(page)) {
      const anchor = noteAnchor(note);
      const next = anchor && !isDone(note) ? moved.get(noteAnchorKey(anchor)) : undefined;
      if (next && isMarkdownNote(note)) ops.push({ op: 'update', id: note.id, block: { ...noteContent(note), anchor: next } });
    }
    return ops.length ? ops : null;
  };
}

export function removeNote(id: string): NoteWrite {
  return (page) => (page.blocks.some((block) => block.id === id) ? [{ op: 'delete', id }] : null);
}
