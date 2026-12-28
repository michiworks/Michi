import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageDirectoryEntry } from 'michi-shared';
import { resetPageDirectoryForTests } from '../../../state/pages/pageDirectory';

const state = vi.hoisted(() => ({ workspaceId: 'ws-0', focusedNodeId: 'n-here' as string | null, phone: false }));
const openPagePane = vi.hoisted(() => vi.fn());
const listPageDirectory = vi.hoisted(() => vi.fn());
const fetchPage = vi.hoisted(() => vi.fn());

vi.mock('../../../state/chatStore', () => ({
  useChatProjects: () => ({
    activeProject: { id: state.workspaceId, name: 'Workspace', backendConnectionId: 'local', chatIds: [], edges: [], trees: [], activeTreeId: null, createdAt: 0 },
    focusedNodeId: state.focusedNodeId,
  }),
  useChatActions: () => ({ openPagePane }),
}));
vi.mock('../../../services/api/pages', () => ({ listPageDirectory, fetchPage }));
vi.mock('../../../hooks/usePhoneLayout', () => ({ usePhoneLayout: () => state.phone }));
vi.mock('./ResourceBody', () => ({
  ResourceBody: ({ source, mode }: { source: { kind: string; path?: string; url?: string }; mode: string }) =>
    <div data-testid="resource" data-mode={mode}>{source.kind}:{source.path ?? source.url}</div>,
}));

import PagePicker, { groupPickerEntries } from './PagePicker';

const entry = (over: Partial<PageDirectoryEntry>): PageDirectoryEntry => ({
  id: 'page', workspaceId: state.workspaceId, title: 'Page', kind: 'page', collection: null, aliases: [], notesCount: 0, updatedAt: 1, ...over,
});

let seq = 0;
function directory(items: PageDirectoryEntry[]) {
  listPageDirectory.mockResolvedValue({ items: items.map((item) => ({ ...item, workspaceId: state.workspaceId })), nextCursor: null });
}

const onClose = vi.fn();
const closeAtOnce = vi.fn();
const onBrowsePages = vi.fn();
const renderPicker = () => render(<PagePicker onClose={onClose} closeAtOnce={closeAtOnce} onBrowsePages={onBrowsePages} />);
const field = () => screen.getByRole('combobox', { name: 'Find a page' });
const options = () => screen.queryAllByRole('option').map((option) => option.querySelector('.michi-menu-label')?.textContent);

beforeEach(() => {
  seq += 1;
  state.workspaceId = `ws-${seq}`;
  state.focusedNodeId = 'n-here';
  state.phone = false;
  fetchPage.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  resetPageDirectoryForTests();
  vi.clearAllMocks();
});

const report = entry({ id: 'pg-ctx-1', title: 'Launch review', kind: 'html', collection: 'saved', path: 'reports/q4.html', aliases: ['launch_v2'], originNodeId: 'n-here', notesCount: 2, updatedAt: 30 });
const notes = entry({ id: 'pg-ctx-2', title: 'Field notes', kind: 'markdown', collection: 'saved', path: '.contexts/field.md', aliases: ['field'], updatedAt: 50 });
const plan = entry({ id: 'page-3', title: 'Roadmap', updatedAt: 40 });

describe('the page picker', () => {
  it('has the cursor in its field as it opens, and keeps it there', async () => {
    directory([report, plan]);
    renderPicker();
    expect(document.activeElement).toBe(field());
    // ModalShell places the first focus a frame later: it finds the field focused.
    await act(async () => { await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); });
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  });

  it('marks the words typed, and takes the highlight only from a pointer that moves', async () => {
    directory([report, notes, plan]);
    renderPicker();
    await waitFor(() => expect(options()).toHaveLength(3));
    const selected = () => screen.getAllByRole('option').findIndex((option) => option.getAttribute('aria-selected') === 'true');
    fireEvent.mouseMove(screen.getAllByRole('option')[2]!, { screenX: 5, screenY: 5 });
    expect(selected()).toBe(0);
    fireEvent.mouseMove(screen.getAllByRole('option')[2]!, { screenX: 5, screenY: 9 });
    expect(selected()).toBe(2);
    fireEvent.change(field(), { target: { value: 'MAP' } });
    expect(document.querySelector('.palette-match')?.textContent).toBe('map');
  });

  it('lists this conversation’s pages first, then the rest newest first, as a listbox the field drives', async () => {
    directory([report, notes, plan]);
    renderPicker();
    expect(screen.getByRole('status', { name: 'Loading pages…' })).toBeTruthy();
    await waitFor(() => expect(options()).toEqual(['Launch review', 'Field notes', 'Roadmap']));
    const groups = screen.getAllByRole('group');
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual(['In this conversation', 'Other pages']);
    expect(within(groups[0]!).getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('listbox', { name: 'Pages' }).id).toBe(field().getAttribute('aria-controls'));
    const first = screen.getAllByRole('option')[0]!;
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(field().getAttribute('aria-activedescendant')).toBe(first.id);
    expect(first.textContent).toContain('HTML');
    // The file name and the notes are the preview's; an ordinary page names no kind.
    expect(first.textContent).not.toContain('q4.html');
    expect(screen.getAllByRole('option')[2]!.textContent).toMatch(/^Roadmap\d+w$/);
  });

  it('has one group, Pages, when nothing came from this conversation', async () => {
    state.focusedNodeId = null;
    directory([report, plan]);
    renderPicker();
    await waitFor(() => expect(options()).toEqual(['Roadmap', 'Launch review']));
    expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['Pages']);
  });

  it('finds a page by title, old @name or file name, and says when nothing matches', async () => {
    directory([report, notes, plan]);
    renderPicker();
    await waitFor(() => expect(options()).toHaveLength(3));
    fireEvent.change(field(), { target: { value: 'road' } });
    expect(options()).toEqual(['Roadmap']);
    fireEvent.change(field(), { target: { value: '@launch_v2' } });
    expect(options()).toEqual(['Launch review']);
    fireEvent.change(field(), { target: { value: 'field.md' } });
    expect(options()).toEqual(['Field notes']);
    fireEvent.change(field(), { target: { value: 'budget' } });
    expect(options()).toEqual([]);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('No matches for “budget”');
    fireEvent.click(within(status).getByRole('button', { name: 'Clear search' }));
    expect(options()).toHaveLength(3);
    expect(listPageDirectory).toHaveBeenCalledTimes(1);
  });

  it('moves with the arrows and opens the highlighted page beside the chat on Enter, closing at once', async () => {
    directory([report, notes, plan]);
    renderPicker();
    await waitFor(() => expect(options()).toHaveLength(3));
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    const selected = screen.getAllByRole('option').filter((option) => option.getAttribute('aria-selected') === 'true');
    expect(selected.map((option) => option.textContent)).toEqual([expect.stringContaining('Roadmap')]);
    fireEvent.keyDown(field(), { key: 'ArrowUp' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(closeAtOnce).toHaveBeenCalledTimes(1);
    expect(openPagePane).toHaveBeenCalledWith({ pageId: 'pg-ctx-2', workspaceId: state.workspaceId, backendConnectionId: 'local', title: 'Field notes' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('opens a clicked page and closes on Escape without opening anything', async () => {
    directory([report, plan]);
    renderPicker();
    await waitFor(() => expect(options()).toHaveLength(2));
    fireEvent.click(screen.getAllByRole('option')[1]!);
    expect(openPagePane).toHaveBeenCalledWith(expect.objectContaining({ pageId: 'page-3', title: 'Roadmap' }));
    expect(closeAtOnce).toHaveBeenCalledTimes(1);
    openPagePane.mockClear();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(openPagePane).not.toHaveBeenCalled();
  });

  it('says a workspace has no pages yet, with the way to make one', async () => {
    directory([]);
    renderPicker();
    expect(await screen.findByText('No pages yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Pages' }));
    expect(onBrowsePages).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('says the pages could not be loaded, and loads them again on Retry', async () => {
    listPageDirectory.mockRejectedValueOnce(new Error('backend unreachable'));
    renderPicker();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not load pages: backend unreachable');
    directory([plan]);
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(options()).toEqual(['Roadmap']));
  });

  it('previews the highlighted page: a saved file through the shared renderer, a native page by its first lines', async () => {
    fetchPage.mockResolvedValue({ id: 'page-3', workspaceId: state.workspaceId, title: 'Roadmap', blocks: [
      { id: 'b1', type: 'heading', level: 1, text: 'Q1 goals' },
      { id: 'b2', type: 'markdown', text: 'Ship the picker.' },
    ] });
    directory([report, plan]);
    renderPicker();
    const shot = await screen.findByTestId('resource');
    expect(shot.textContent).toBe('file:reports/q4.html');
    expect(shot.getAttribute('data-mode')).toBe('thumb');
    expect(screen.getByLabelText('Preview of Launch review').textContent).toMatch(/q4\.html · 2 notes · \d+w/);
    vi.useFakeTimers();
    try {
      fireEvent.keyDown(field(), { key: 'ArrowDown' });
      // The highlight moves at once; the preview waits for it to rest.
      expect(screen.getByLabelText('Preview of Launch review')).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    } finally { vi.useRealTimers(); }
    expect(await screen.findByText('Q1 goals')).toBeTruthy();
    expect(screen.getByText('Ship the picker.')).toBeTruthy();
    expect(fetchPage).toHaveBeenCalledWith('page-3', { backendConnectionId: 'local', workspaceId: state.workspaceId });
  });

  it('is one column on a phone, with no preview', async () => {
    state.phone = true;
    directory([report, plan]);
    renderPicker();
    await waitFor(() => expect(options()).toHaveLength(2));
    expect(screen.queryByTestId('resource')).toBeNull();
    expect(document.querySelector('.pg-picker')?.getAttribute('data-layout')).toBe('single');
  });
});

describe('grouping', () => {
  it('keeps the search inside each group', () => {
    const groups = groupPickerEntries([report, notes, plan], 'notes', 'n-here');
    expect(groups).toEqual([{ label: 'Pages', items: [notes] }]);
    expect(groupPickerEntries([report, notes], '', 'n-here').map((group) => group.label)).toEqual(['In this conversation', 'Other pages']);
    expect(groupPickerEntries([], '', null)).toEqual([]);
  });
});
