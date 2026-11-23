import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageBlock, PageDto } from 'michi-shared';
import type { PageApplyResult } from '../../../state/pages/usePage';

vi.mock('../../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <div data-testid="markdown">{text}</div> }));

import { PageNotes, savedPageNotes } from './PageNotes';

// The backend's saved page (lane A): its first block is always `saved-source`, the file or link.
const SOURCE = { id: 'saved-source', rev: 1, type: 'file', path: 'docs/plan.md', title: 'Plan' } as PageBlock;
const note = (id: string, text: string) => ({ id, rev: 2, type: 'markdown', text }) as PageBlock;

const page = (notes: PageBlock[] = [], revision = 7): PageDto => ({
  id: 'pg-ctx-1', workspaceId: 'ws', parentId: null, position: 0, title: 'Launch plan', color: null,
  updatedAt: 1, updatedBy: 'user', pendingProposals: 0, helperNodeId: null, collection: 'saved',
  revision, viewVersion: 1, blocks: [SOURCE, ...notes],
});

type Apply = (...args: unknown[]) => Promise<PageApplyResult>;

function notesFor(apply: Apply, shown: PageDto, readOnly = false) {
  return <PageNotes id="notes" page={shown} apply={apply} readOnly={readOnly} conversationTitle={() => undefined} onClose={vi.fn()} />;
}

const field = () => screen.getByRole('textbox', { name: 'Add a note' }) as HTMLTextAreaElement;
const addButton = () => screen.getByRole('button', { name: /Add note|Adding…|Retry/ });
const insert = (text: string, after: string) => [{ op: 'insert', block: { type: 'markdown', text }, after }];

describe('PageNotes', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('counts only the blocks after saved-source as notes', () => {
    expect(savedPageNotes(page([note('n1', 'First')])).map((block) => block.id)).toEqual(['n1']);
    expect(savedPageNotes({ blocks: [note('n1', 'First')] }).map((block) => block.id)).toEqual(['n1']);
  });

  it('says what goes here while a page has no notes, and adds one with ⌘↵ after saved-source', async () => {
    const apply = vi.fn<Apply>(async () => 'ok');
    render(notesFor(apply, page()));
    expect(screen.getByText('Notes you add stay on this page. The file itself is not changed.')).toBeTruthy();
    expect((addButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field(), { target: { value: '  Ship Friday  ' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(apply).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(apply).toHaveBeenCalledWith(insert('Ship Friday', 'saved-source'), 7));
    await waitFor(() => expect(field().value).toBe(''));
  });

  it('adds with Ctrl+Enter or the button after the newest note, and holds the field while it saves', async () => {
    let finish!: (result: PageApplyResult) => void;
    const apply = vi.fn<Apply>(() => new Promise<PageApplyResult>((resolve) => { finish = resolve; }));
    render(notesFor(apply, page([note('n1', 'First')])));
    fireEvent.change(field(), { target: { value: 'Second' } });
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true });
    expect(apply).toHaveBeenCalledWith(insert('Second', 'n1'), 7);
    const busy = addButton();
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect(busy.textContent).toContain('Adding…');
    expect(field().readOnly).toBe(true);
    // Presses while it saves add nothing twice.
    fireEvent.click(busy);
    fireEvent.keyDown(field(), { key: 'Enter', metaKey: true });
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () => { finish('ok'); });
    expect(field().value).toBe('');
    expect(field().readOnly).toBe(false);
    expect(addButton().getAttribute('aria-busy')).toBeNull();
  });

  // An Artifact save moves the page's revision on, so an insert can come back stale_revision (409).
  it('saves a note refused as stale once more against the page read again, after its new last block', async () => {
    const apply = vi.fn<Apply>().mockResolvedValueOnce('stale').mockResolvedValueOnce('ok');
    const view = render(notesFor(apply, page([note('n1', 'First')], 7)));
    fireEvent.change(field(), { target: { value: 'Mine' } });
    fireEvent.click(addButton());
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    // Still saving, the text kept, while usePage reads the page again.
    expect(addButton().getAttribute('aria-busy')).toBe('true');
    expect(field().value).toBe('Mine');
    expect(screen.queryByRole('alert')).toBeNull();

    view.rerender(notesFor(apply, page([note('n1', 'First'), note('agent', 'From the agent')], 9)));
    await waitFor(() => expect(apply).toHaveBeenLastCalledWith(insert('Mine', 'agent'), 9));
    await waitFor(() => expect(field().value).toBe(''));
    expect(apply).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the failure with Retry when it is stale twice, keeping the text, and Retry saves it again', async () => {
    const apply = vi.fn<Apply>().mockResolvedValueOnce('stale').mockResolvedValueOnce('stale').mockResolvedValueOnce('ok');
    const view = render(notesFor(apply, page([], 7)));
    fireEvent.change(field(), { target: { value: 'Keep me' } });
    fireEvent.click(addButton());
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    view.rerender(notesFor(apply, page([], 8)));
    const alert = await screen.findByRole('alert');
    expect(apply).toHaveBeenCalledTimes(2);
    expect(alert.textContent).toBe('The page kept changing while your note was saved. Your text is kept.');
    expect(field().value).toBe('Keep me');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(field().getAttribute('aria-describedby')).toBe(alert.id);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(apply).toHaveBeenLastCalledWith(insert('Keep me', 'saved-source'), 8));
    await waitFor(() => expect(field().value).toBe(''));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('gives up waiting for the page read again, and shows Retry with the text kept', async () => {
    vi.useFakeTimers();
    const apply = vi.fn<Apply>().mockResolvedValueOnce('stale');
    render(notesFor(apply, page([], 7)));
    fireEvent.change(field(), { target: { value: 'Keep me' } });
    fireEvent.click(addButton());
    await act(async () => { await Promise.resolve(); });
    expect(addButton().getAttribute('aria-busy')).toBe('true');
    await act(async () => { vi.advanceTimersByTime(8_000); });
    expect(screen.getByRole('alert').textContent).toBe('The page kept changing while your note was saved. Your text is kept.');
    expect(screen.getByRole('button', { name: 'Retry' }).getAttribute('aria-busy')).toBeNull();
    expect(field().value).toBe('Keep me');
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('keeps the text and says why when a note could not be added, until the text changes', async () => {
    const apply = vi.fn<Apply>().mockResolvedValueOnce('failed');
    render(notesFor(apply, page()));
    fireEvent.change(field(), { target: { value: 'Keep me' } });
    fireEvent.click(addButton());
    expect((await screen.findByRole('alert')).textContent).toBe('Couldn’t add the note. Your text is kept.');
    expect(apply).toHaveBeenCalledTimes(1);
    expect(field().value).toBe('Keep me');
    fireEvent.change(field(), { target: { value: 'Keep me!' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add note' })).toBeTruthy();
  });

  it('lists notes read-only with no add field, rendering other block kinds as their text', () => {
    render(notesFor(vi.fn<Apply>(), page([note('n1', '**Bold** note'), { id: 'n2', rev: 2, type: 'heading', text: 'A heading' } as PageBlock]), true));
    expect(screen.getAllByTestId('markdown').map((el) => el.textContent)).toEqual(['**Bold** note', 'A heading']);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('2')).toBeTruthy();
  });
});
