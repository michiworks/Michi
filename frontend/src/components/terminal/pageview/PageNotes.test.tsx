import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteAnchorKey, type NoteAnchor, type PageBlock, type PageDto } from 'michi-shared';
import type { PageApplyResult } from '../../../state/pages/usePage';

vi.mock('../../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <div data-testid="markdown">{text}</div> }));

import { PageNotes } from './PageNotes';
import { savedPageNotes } from './noteModel';
import { useNoteWriter } from './useNoteWriter';
import type { SpotPlaces } from './useNoteSpots';

// The backend's saved page (lane A): its first block is always `saved-source`, the file or link.
const SOURCE = { id: 'saved-source', rev: 1, type: 'file', path: 'docs/plan.md', title: 'Plan' } as PageBlock;
const note = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, rev: 2, type: 'markdown', text, ...extra }) as PageBlock;
const agent = { sources: [{ nodeId: 'node-review', turnId: 't', assistantId: 'a' }] };

const page = (notes: PageBlock[] = [], revision = 7): PageDto => ({
  id: 'pg-ctx-1', workspaceId: 'ws', parentId: null, position: 0, title: 'Launch plan', color: null,
  updatedAt: 1, updatedBy: 'user', pendingProposals: 0, helperNodeId: null, collection: 'saved',
  revision, viewVersion: 1, blocks: [SOURCE, ...notes],
});

type Apply = (...args: unknown[]) => Promise<PageApplyResult>;

function Notes({ shown, apply, readOnly = false, places = null, onReveal = vi.fn(), onRepin }: {
  shown: PageDto; apply: Apply; readOnly?: boolean; places?: SpotPlaces | null; onReveal?: (key: string) => void; onRepin?: (key: string) => void;
}) {
  const write = useNoteWriter(shown, apply as never, readOnly);
  return <PageNotes id="notes" notes={savedPageNotes(shown)} readOnly={readOnly} pinnable places={places}
    conversationTitle={(id) => (id === 'node-review' ? 'Design review' : undefined)} write={write} onReveal={onReveal} onRepin={onRepin} onClose={vi.fn()} />;
}

const field = () => screen.getByRole('textbox', { name: 'Add a note' }) as HTMLTextAreaElement;
const send = () => screen.getByRole('button', { name: 'Add note' }) as HTMLButtonElement;
const insert = (text: string, after: string) => [{ op: 'insert', block: { type: 'markdown', text }, after }];
const shownTexts = () => screen.queryAllByTestId('markdown').map((el) => el.textContent);
const STALE = 'The page kept changing while your note was saved. Your text is kept.';

describe('PageNotes', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('counts only the blocks after saved-source as notes', () => {
    expect(savedPageNotes(page([note('n1', 'First')])).map((block) => block.id)).toEqual(['n1']);
    expect(savedPageNotes({ blocks: [note('n1', 'First')] }).map((block) => block.id)).toEqual(['n1']);
  });

  it('says what goes here while a page has no notes, and adds one with Enter after saved-source', async () => {
    const apply = vi.fn<Apply>(async () => 'ok');
    render(<Notes shown={page()} apply={apply} />);
    expect(screen.getByText(/Pin a note on the file, or add one to the page/)).toBeTruthy();
    expect(send().disabled).toBe(true);
    fireEvent.change(field(), { target: { value: '  Ship Friday  ' } });
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
    expect(apply).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Enter' });
    await waitFor(() => expect(apply).toHaveBeenCalledWith(insert('Ship Friday', 'saved-source'), 7));
    await waitFor(() => expect(field().value).toBe(''));
  });

  it('holds the field while a note saves, and adds it once however often it is sent', async () => {
    let finish!: (result: PageApplyResult) => void;
    const apply = vi.fn<Apply>(() => new Promise<PageApplyResult>((resolve) => { finish = resolve; }));
    render(<Notes shown={page([note('n1', 'First')])} apply={apply} />);
    fireEvent.change(field(), { target: { value: 'Second' } });
    fireEvent.click(send());
    expect(apply).toHaveBeenCalledWith(insert('Second', 'n1'), 7);
    expect(field().readOnly).toBe(true);
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () => { finish('ok'); });
    expect(field().value).toBe('');
    expect(field().readOnly).toBe(false);
  });

  // An Artifact save moves the page's revision on, so a write can come back stale_revision (409).
  it('saves a note refused as stale once more against the page read again, after its new last block', async () => {
    const apply = vi.fn<Apply>().mockResolvedValueOnce('stale').mockResolvedValueOnce('ok');
    const view = render(<Notes shown={page([note('n1', 'First')], 7)} apply={apply} />);
    fireEvent.change(field(), { target: { value: 'Mine' } });
    fireEvent.click(send());
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect(field().value).toBe('Mine');
    expect(screen.queryByRole('alert')).toBeNull();
    view.rerender(<Notes shown={page([note('n1', 'First'), note('agent', 'From the agent', agent)], 9)} apply={apply} />);
    await waitFor(() => expect(apply).toHaveBeenLastCalledWith(insert('Mine', 'agent'), 9));
    await waitFor(() => expect(field().value).toBe(''));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says so when it is stale twice, keeping the text, and sending again saves it', async () => {
    const apply = vi.fn<Apply>().mockResolvedValueOnce('stale').mockResolvedValueOnce('stale').mockResolvedValueOnce('ok');
    const view = render(<Notes shown={page([], 7)} apply={apply} />);
    fireEvent.change(field(), { target: { value: 'Keep me' } });
    fireEvent.click(send());
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    view.rerender(<Notes shown={page([], 8)} apply={apply} />);
    expect((await screen.findByRole('alert')).textContent).toBe(STALE);
    expect(field().value).toBe('Keep me');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(send());
    await waitFor(() => expect(apply).toHaveBeenLastCalledWith(insert('Keep me', 'saved-source'), 8));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('gives up waiting for the page read again, keeping the text', async () => {
    vi.useFakeTimers();
    const apply = vi.fn<Apply>().mockResolvedValueOnce('stale');
    render(<Notes shown={page([], 7)} apply={apply} />);
    fireEvent.change(field(), { target: { value: 'Keep me' } });
    fireEvent.click(send());
    await act(async () => { await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(8_000); });
    expect(screen.getByRole('alert').textContent).toBe(STALE);
    expect(field().value).toBe('Keep me');
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('shows the newest first, one name over a run, and folds all but the three latest into Earlier', () => {
    render(<Notes shown={page([
      note('n1', 'One'), note('n2', 'Two', agent), note('n3', 'Three'), note('n4', 'Four'), note('n5', 'Five', agent),
    ])} apply={vi.fn<Apply>()} />);
    expect(shownTexts()).toEqual(['Five', 'Four', 'Three']);
    expect([...document.querySelectorAll('.pv-run__name')].map((el) => el.textContent)).toEqual(['Design review', 'You']);
    fireEvent.click(screen.getByRole('button', { name: 'Earlier · 2' }));
    expect(shownTexts()).toEqual(['Five', 'Four', 'Three', 'Two', 'One']);
    expect(screen.getByRole('button', { name: 'Show fewer' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('marks a note done keeping its pin, folds it under Done, and opens it again', async () => {
    const anchor: NoteAnchor = { kind: 'point', x: 0.25, y: 0.5 };
    const apply = vi.fn<Apply>(async () => 'ok');
    const view = render(<Notes shown={page([note('n1', 'Brighter', { anchor })])} apply={apply} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith([{ op: 'update', id: 'n1', block: { type: 'markdown', text: 'Brighter', anchor, resolved: true } }], 7));

    view.rerender(<Notes shown={page([note('n1', 'Brighter', { anchor, resolved: true })], 8)} apply={apply} />);
    expect(screen.getByText('Nothing open.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Done · 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open again' }));
    await waitFor(() => expect(apply).toHaveBeenLastCalledWith([{ op: 'update', id: 'n1', block: { type: 'markdown', text: 'Brighter', anchor } }], 8));
  });

  it('edits only the person\'s own notes, and deletes any', async () => {
    const apply = vi.fn<Apply>(async () => 'ok');
    render(<Notes shown={page([note('mine', 'Mine'), note('theirs', 'Theirs', agent)])} apply={apply} />);
    const theirs = document.querySelector<HTMLElement>('[data-note-id="theirs"]')!;
    expect(within(theirs).queryByRole('button', { name: 'Edit note' })).toBeNull();
    fireEvent.click(within(theirs).getByRole('button', { name: 'Delete note' }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith([{ op: 'delete', id: 'theirs' }], 7));

    const mine = document.querySelector<HTMLElement>('[data-note-id="mine"]')!;
    fireEvent.click(within(mine).getByRole('button', { name: 'Edit note' }));
    const edit = screen.getByRole('textbox', { name: 'Edit note' });
    fireEvent.change(edit, { target: { value: 'Mine, fixed' } });
    fireEvent.keyDown(edit, { key: 'Enter' });
    await waitFor(() => expect(apply).toHaveBeenLastCalledWith([{ op: 'update', id: 'mine', block: { type: 'markdown', text: 'Mine, fixed' } }], 7));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Edit note' })).toBeNull());
  });

  it('names a pinned note\'s spot and goes there, and folds notes whose spot the file lost', () => {
    const here: NoteAnchor = { kind: 'text', exact: 'the review step', prefix: 'After a pick ' };
    const gone: NoteAnchor = { kind: 'element', selector: '#old', tag: 'button', text: 'Old button', x: 0.5, y: 0.5 };
    const onReveal = vi.fn();
    const places: SpotPlaces = new Map([[noteAnchorKey(here), { fit: 'pinned', x: 1, y: 1, shown: true }], [noteAnchorKey(gone), { fit: 'lost' }]]);
    const onRepin = vi.fn();
    render(<Notes shown={page([note('n1', 'Here', { anchor: here }), note('n2', 'Gone', { anchor: gone }), note('n3', 'Page-wide')])} apply={vi.fn<Apply>()}
      places={places} onReveal={onReveal} onRepin={onRepin} />);
    expect(shownTexts()).toEqual(['Page-wide', 'Here']);
    fireEvent.click(screen.getByRole('button', { name: '“the review step”' }));
    expect(onReveal).toHaveBeenCalledWith(noteAnchorKey(here));
    fireEvent.click(screen.getByRole('button', { name: 'Spot not found · 1' }));
    expect(shownTexts()).toEqual(['Page-wide', 'Here', 'Gone']);
    expect(screen.getByText('“Old button”').getAttribute('data-lost')).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Pin again' }));
    expect(onRepin).toHaveBeenCalledWith(noteAnchorKey(gone));
    expect(document.querySelector('.pv-count')?.textContent).toBe('3');
  });

  it('lists notes read-only with no field or actions, rendering other block kinds as their text', () => {
    render(<Notes shown={page([note('n1', '**Bold** note'), { id: 'n2', rev: 2, type: 'heading', text: 'A heading' } as PageBlock])} apply={vi.fn<Apply>()} readOnly />);
    expect(shownTexts()).toEqual(['A heading', '**Bold** note']);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
    expect(document.querySelector('.pv-count')?.textContent).toBe('2');
  });
});
