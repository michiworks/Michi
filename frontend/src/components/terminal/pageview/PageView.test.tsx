import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageBlock, PageDto } from 'michi-shared';
import { pagePaneId, type PagePaneItem } from '../../../state/paneItems';

const H = vi.hoisted(() => ({
  fetch: vi.fn(),
  electron: null as object | null,
  phone: false,
  pins: true,
}));

vi.mock('../../../services/api/artifacts', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../../services/api/artifacts')),
  fetchArtifactContent: H.fetch,
  downloadArtifactFile: vi.fn(async () => undefined),
  artifactImageUrl: (workspaceId: string, path: string) => `/files/${workspaceId}/${path}`,
}));
vi.mock('../../../services/openUrl', () => ({ openPreferredUrl: vi.fn() }));
vi.mock('../../../state/prefs', () => ({ usePrefs: () => ({ prefs: { terminalPalette: 'graphite' } }) }));
vi.mock('../../../state/chatStore', () => ({ useChatNodesSnapshot: () => ({ 'node-review': { title: 'Design review' } }) }));
vi.mock('../../../lib/electronBridge', () => ({ getElectron: () => H.electron }));
vi.mock('../../../hooks/usePhoneLayout', () => ({ usePhoneLayout: () => H.phone }));
vi.mock('../../../state/unifiedPages', () => ({ usePinnedNotes: () => H.pins }));
vi.mock('../../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <div data-testid="markdown">{text}</div> }));

import { ArtifactReadError } from '../../../services/api/artifacts';
import PageView from './PageView';

const item: PagePaneItem = {
  id: pagePaneId('backend-a', 'ws', 'pg-ctx-1'),
  kind: 'page', projectId: 'ws', treeId: 'tree', title: 'plan', createdAt: 1,
  backendConnectionId: 'backend-a', workspaceId: 'ws', pageId: 'pg-ctx-1',
};

function savedPage(first: Record<string, unknown>, notes: PageBlock[] = []): PageDto {
  return {
    id: 'pg-ctx-1', workspaceId: 'ws', parentId: null, position: 0, title: 'Launch plan', color: null,
    updatedAt: 1, updatedBy: 'user', pendingProposals: 0, helperNodeId: null, collection: 'saved',
    revision: 3, viewVersion: 1, blocks: [{ id: 'saved-source', rev: 1, ...first } as PageBlock, ...notes],
  };
}

const note = (id: string, text: string, extra: Partial<PageBlock> = {}) => ({ id, rev: 2, type: 'markdown', text, ...extra }) as PageBlock;
const read = (content: string) => ({ content, path: 'x', basename: 'x', extension: 'md', size: content.length, modifiedAt: 1 });

function renderView(page: PageDto, { readOnlyReason = null as string | null, error = null as string | null } = {}) {
  const apply = vi.fn(async (..._args: unknown[]) => 'ok' as const);
  const view = render(<PageView item={item} page={page} state={{ apply, error }} readOnlyReason={readOnlyReason} />);
  return { ...view, apply };
}

const bar = () => document.querySelector<HTMLElement>('.pv-bar')!;

describe('PageView', () => {
  beforeEach(() => {
    H.fetch.mockReset();
    H.electron = null;
    H.phone = false;
    H.pins = true;
  });

  it('runs an HTML page in the whole pane, under a bar with its kind and path', async () => {
    H.fetch.mockResolvedValue(read('<h1>Mock</h1>'));
    renderView(savedPage({ type: 'file', path: 'mocks/landing.html', title: 'Landing' }));
    expect(within(bar()).getByText('HTML')).toBeTruthy();
    expect(within(bar()).getByTitle('mocks/landing.html')).toBeTruthy();
    expect(within(bar()).queryByRole('button', { name: 'Source' })).toBeNull();
    await waitFor(() => expect(document.querySelector('iframe.pv-frame')?.getAttribute('data-mode')).toBe('full'));
    const section = screen.getByRole('region', { name: 'Launch plan' });
    expect(section.dataset).toMatchObject({ kind: 'html', pageId: 'pg-ctx-1', workspaceId: 'ws', backendConnectionId: 'backend-a' });
    expect(section.hasAttribute('data-native-page-pane')).toBe(true);
  });

  it('renders Markdown as FilePane does, and shows it as written with Source', async () => {
    H.fetch.mockResolvedValue(read('# Plan'));
    renderView(savedPage({ type: 'file', path: 'docs/plan.md' }));
    expect(within(bar()).getByText('Markdown')).toBeTruthy();
    expect((await screen.findByTestId('markdown')).textContent).toBe('# Plan');
    const toggle = within(bar()).getByRole('button', { name: 'Source' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('markdown')).toBeNull();
    expect(document.querySelector('pre.pv-source')?.textContent).toBe('# Plan');
    fireEvent.click(toggle);
    expect(screen.getByTestId('markdown')).toBeTruthy();
  });

  it('shows an image whole, a link with its action and any other file with Download', () => {
    const view = renderView(savedPage({ type: 'file', path: 'shots/home.png' }));
    expect(within(bar()).getByText('Image')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'home.png' }).getAttribute('src')).toBe('/files/ws/shots/home.png');
    view.unmount();

    const link = renderView(savedPage({ type: 'link', url: 'https://example.com/spec', title: 'Spec' }));
    expect(within(bar()).getByText('Link')).toBeTruthy();
    expect(within(bar()).getByTitle('https://example.com/spec')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open link ↗' })).toBeTruthy();
    link.unmount();

    // A file with no preview here (CSV reads as text since 77404c946).
    renderView(savedPage({ type: 'file', path: 'data/export.xlsx' }));
    expect(within(bar()).getByText('File')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download' })).toBeTruthy();
    expect(H.fetch).not.toHaveBeenCalled();
  });

  it('says a missing file is missing, drops Source, and keeps the notes a click away', async () => {
    H.fetch.mockRejectedValue(new ArtifactReadError('File not found', 404));
    renderView(savedPage({ type: 'file', path: 'docs/gone.md' }, [note('n1', 'Still here')]));
    expect(await screen.findByText('gone.md is missing')).toBeTruthy();
    // ResourceBody says so in an effect after its missing state commits.
    await waitFor(() => expect(within(bar()).queryByRole('button', { name: 'Source' })).toBeNull());
    fireEvent.click(within(bar()).getByRole('button', { name: /Notes/ }));
    expect(within(screen.getByRole('dialog', { name: 'Notes' })).getByTestId('markdown').textContent).toBe('Still here');
    expect(within(bar()).queryByRole('button', { name: 'Pin' })).toBeNull();
  });

  it('opens and closes the notes, naming who wrote each one, and returns focus to Notes', () => {
    H.fetch.mockResolvedValue(read('x'));
    renderView(savedPage({ type: 'file', path: 'docs/plan.md' }, [
      note('mine', 'Mine', { edit: { at: Date.now() - 2 * 60_000 } }),
      note('agent', 'From the agent', { sources: [{ nodeId: 'node-review', turnId: 't', assistantId: 'a' }] }),
      note('gone', 'From a deleted chat', { sources: [{ nodeId: 'node-gone', turnId: 't', assistantId: 'a' }] }),
    ]));
    const toggle = within(bar()).getByRole('button', { name: 'Notes 3' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('dialog', { name: 'Notes' })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const panel = screen.getByRole('dialog', { name: 'Notes' });
    expect(toggle.getAttribute('aria-controls')).toBe(panel.id);
    // Newest first, each run under its writer.
    const runs = [...panel.querySelectorAll('.pv-run')];
    expect(runs.map((run) => run.querySelector('.pv-run__name')?.textContent)).toEqual(['A conversation', 'Design review', 'You']);
    expect(runs[2]!.querySelector('time')?.textContent).toBe('2m');
    expect(runs[1]!.querySelector('time')).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: 'Close notes' }));
    expect(screen.queryByRole('dialog', { name: 'Notes' })).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it('adds a note through the page apply, after the last block', async () => {
    H.fetch.mockResolvedValue(read('x'));
    const { apply } = renderView(savedPage({ type: 'file', path: 'docs/plan.md' }, [note('n1', 'First')]));
    fireEvent.click(within(bar()).getByRole('button', { name: /Notes/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Add a note' }), { target: { value: 'Second' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    // The list floats over the file; nothing docks beside or under it.
    expect(document.querySelector('.pv-body')?.contains(screen.getByRole('dialog', { name: 'Notes' }))).toBe(false);
    await waitFor(() => expect(apply).toHaveBeenCalledWith([{ op: 'insert', block: { type: 'markdown', text: 'Second' }, after: 'n1' }], 3));
  });

  it('shows why a page is read-only, as PagePane does, and offers no add field', () => {
    H.fetch.mockResolvedValue(read('x'));
    renderView(savedPage({ type: 'file', path: 'docs/plan.md' }), { readOnlyReason: 'This page is out of date. Reconnect before editing.', error: 'Could not refresh' });
    expect(document.querySelector('.pv-notice[role="status"]')?.textContent).toBe('This page is out of date. Reconnect before editing.');
    expect(screen.getByRole('alert').textContent).toBe('Could not refresh');
    fireEvent.click(within(bar()).getByRole('button', { name: /Notes/ }));
    expect(screen.getByText('This page has no notes.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Add a note' })).toBeNull();
    expect(within(bar()).queryByRole('button', { name: 'Pin' })).toBeNull();
  });

  describe('pinned notes', () => {
    const fromFrame = (frame: HTMLIFrameElement, data: Record<string, unknown>) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { michiNotes: 1, ...data }, source: frame.contentWindow }));
    });
    const confirm = { selector: 'main > button:nth-of-type(2)', tag: 'button', text: 'Confirm', x: 0.9, y: 0.5 };

    it('offers Pin only where the backend keeps anchors and the page can be written', async () => {
      H.fetch.mockResolvedValue(read('<h1>Mock</h1>'));
      H.pins = false;
      const view = renderView(savedPage({ type: 'file', path: 'mocks/card.html' }));
      await waitFor(() => expect(document.querySelector('iframe.pv-frame')).toBeTruthy());
      expect(within(bar()).queryByRole('button', { name: 'Pin' })).toBeNull();
      view.unmount();
      H.pins = true;
      renderView(savedPage({ type: 'file', path: 'mocks/card.html' }));
      await waitFor(() => expect(within(bar()).getByRole('button', { name: 'Pin' })).toBeTruthy());
    });

    it('pins a note to the element picked in an HTML page, then shows its pin and thread', async () => {
      H.fetch.mockResolvedValue(read('<main><button>Cancel</button><button>Confirm</button></main>'));
      const { apply, rerender } = renderView(savedPage({ type: 'file', path: 'mocks/card.html' }));
      await waitFor(() => expect(document.querySelector('iframe.pv-frame')).toBeTruthy());
      const frame = document.querySelector<HTMLIFrameElement>('iframe.pv-frame')!;
      expect(frame.getAttribute('srcdoc')).toContain('data-michi-notes');

      const pin = within(bar()).getByRole('button', { name: 'Pin' });
      fireEvent.click(pin);
      expect(pin.getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByRole('status').textContent).toContain('Click where the note goes');
      // Esc in the frame ends Pin, as it does here.
      fromFrame(frame, { type: 'escape' });
      expect(pin.getAttribute('aria-pressed')).toBe('false');

      fireEvent.click(pin);
      fromFrame(frame, { type: 'picked', anchor: confirm, x: 120, y: 80 });
      expect(pin.getAttribute('aria-pressed')).toBe('false');
      const draft = screen.getByRole('dialog', { name: 'Pin a note' });
      expect(within(draft).getByText('“Confirm”')).toBeTruthy();
      const field = within(draft).getByRole('textbox', { name: 'Note' });
      fireEvent.change(field, { target: { value: 'Give it 8px more' } });
      fireEvent.keyDown(field, { key: 'Enter' });
      await waitFor(() => expect(apply).toHaveBeenCalledWith([{ op: 'insert', after: 'saved-source',
        block: { type: 'markdown', text: 'Give it 8px more', anchor: expect.objectContaining({ kind: 'element', ...confirm }) } }], 3));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Pin a note' })).toBeNull());

      const anchor = { kind: 'element', ...confirm } as const;
      rerender(<PageView item={item} page={savedPage({ type: 'file', path: 'mocks/card.html' }, [note('n1', 'Give it 8px more', { anchor } as Partial<PageBlock>)])}
        state={{ apply, error: null }} readOnlyReason={null} />);
      const key = (await import('michi-shared')).noteAnchorKey(anchor);
      fromFrame(frame, { type: 'spots', spots: [{ key, fit: 'pinned', x: 200, y: 60, shown: true }] });
      const pinned = screen.getByRole('button', { name: '1 note on “Confirm”' });
      expect(pinned.textContent).toBe('1');
      // Its thread opened when it was added.
      const thread = screen.getByRole('dialog', { name: 'Notes on “Confirm”' });
      expect(within(thread).getByTestId('markdown').textContent).toBe('Give it 8px more');
      fireEvent.click(within(thread).getByRole('button', { name: 'Mark done' }));
      await waitFor(() => expect(apply).toHaveBeenLastCalledWith([{ op: 'update', id: 'n1', block: { type: 'markdown', text: 'Give it 8px more', anchor, resolved: true } }], 3));
    });

    it('pins the notes of a spot the file lost again, where the next pick lands', async () => {
      H.fetch.mockResolvedValue(read('<main><button>Submit</button></main>'));
      const { noteAnchorKey } = await import('michi-shared');
      const anchor = { kind: 'element', ...confirm } as const;
      const { apply } = renderView(savedPage({ type: 'file', path: 'mocks/card.html' }, [note('n1', 'Give it 8px more', { anchor } as Partial<PageBlock>)]));
      await waitFor(() => expect(document.querySelector('iframe.pv-frame')).toBeTruthy());
      const frame = document.querySelector<HTMLIFrameElement>('iframe.pv-frame')!;
      fromFrame(frame, { type: 'spots', spots: [{ key: noteAnchorKey(anchor), fit: 'lost' }] });
      fireEvent.click(within(bar()).getByRole('button', { name: /^Notes/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Spot not found · 1' }));
      fireEvent.click(screen.getByRole('button', { name: 'Pin again' }));
      expect(screen.queryByRole('dialog', { name: 'Notes' })).toBeNull();
      expect(within(bar()).getByRole('button', { name: 'Pin' }).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByRole('status').textContent).toContain('Click the note’s new spot');
      const submit = { selector: 'main > button', tag: 'button', text: 'Submit', x: 0.5, y: 0.5 };
      fromFrame(frame, { type: 'picked', anchor: submit, x: 20, y: 20 });
      expect(screen.queryByRole('dialog', { name: 'Pin a note' })).toBeNull();
      await waitFor(() => expect(apply).toHaveBeenCalledWith([{ op: 'update', id: 'n1',
        block: { type: 'markdown', text: 'Give it 8px more', anchor: expect.objectContaining({ kind: 'element', ...submit }) } }], 3));
    });

    it('keeps a spot found where it moved quietly, off the undo history', async () => {
      H.fetch.mockResolvedValue(read('<section><button>Confirm</button></section>'));
      const { noteAnchorKey } = await import('michi-shared');
      const anchor = { kind: 'element', ...confirm } as const;
      const { apply } = renderView(savedPage({ type: 'file', path: 'mocks/card.html' }, [note('n1', 'Give it 8px more', { anchor } as Partial<PageBlock>)]));
      await waitFor(() => expect(document.querySelector('iframe.pv-frame')).toBeTruthy());
      const frame = document.querySelector<HTMLIFrameElement>('iframe.pv-frame')!;
      fromFrame(frame, { type: 'spots', spots: [{ key: noteAnchorKey(anchor), fit: 'pinned', x: 10, y: 10, shown: true, moved: 'section > button' }] });
      await waitFor(() => expect(apply).toHaveBeenCalledWith([{ op: 'update', id: 'n1',
        block: { type: 'markdown', text: 'Give it 8px more', anchor: expect.objectContaining({ ...anchor, selector: 'section > button' }) } }], 3, { quiet: true }));
    });

    it('keeps a passage found at a new place quietly, and does not write when it is where it was', async () => {
      H.fetch.mockResolvedValue(read('A new opening. After a pick the review step is still hard to see.'));
      const anchor = { kind: 'text', exact: 'the review step', prefix: 'After a pick ', start: 13 } as const;
      const { apply } = renderView(savedPage({ type: 'file', path: 'docs/plan.md' }, [note('n1', 'Brighter', { anchor } as Partial<PageBlock>)]));
      await screen.findByTestId('markdown');
      await waitFor(() => expect(apply).toHaveBeenCalledWith([{ op: 'update', id: 'n1', block: { type: 'markdown', text: 'Brighter',
        anchor: expect.objectContaining({ kind: 'text', exact: 'the review step', start: 28, prefix: 'A new opening. After a pick ' }) } }], 3, { quiet: true }));
    });

    it('pins a note to a Markdown selection from the button beside it', async () => {
      H.fetch.mockResolvedValue(read('After a pick the review step is still hard to see.'));
      const { apply } = renderView(savedPage({ type: 'file', path: 'docs/plan.md' }));
      const text = (await screen.findByTestId('markdown')).firstChild as Text;
      const range = document.createRange();
      const start = text.data.indexOf('the review step');
      range.setStart(text, start);
      range.setEnd(text, start + 'the review step'.length);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      fireEvent.mouseUp(document.querySelector('.pv-doc__text')!);
      fireEvent.click(await screen.findByRole('button', { name: 'Note' }));
      const draft = screen.getByRole('dialog', { name: 'Pin a note' });
      expect(within(draft).getByText('“the review step”')).toBeTruthy();
      fireEvent.change(within(draft).getByRole('textbox', { name: 'Note' }), { target: { value: 'Brighter' } });
      fireEvent.click(within(draft).getByRole('button', { name: 'Add note' }));
      await waitFor(() => expect(apply).toHaveBeenCalledWith([{ op: 'insert', after: 'saved-source', block: { type: 'markdown', text: 'Brighter',
        anchor: expect.objectContaining({ kind: 'text', exact: 'the review step', prefix: 'After a pick ', start }) } }], 3));
    });

    it('pins a note to a point of an image while Pin is on', async () => {
      const { apply } = renderView(savedPage({ type: 'file', path: 'shots/home.png' }));
      const image = screen.getByRole('img', { name: 'home.png' });
      image.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
      fireEvent.click(image, { clientX: 50, clientY: 25 });
      expect(screen.queryByRole('dialog', { name: 'Pin a note' })).toBeNull();
      fireEvent.click(within(bar()).getByRole('button', { name: 'Pin' }));
      fireEvent.click(image, { clientX: 50, clientY: 25 });
      const draft = screen.getByRole('dialog', { name: 'Pin a note' });
      fireEvent.change(within(draft).getByRole('textbox', { name: 'Note' }), { target: { value: 'Crop this' } });
      fireEvent.keyDown(within(draft).getByRole('textbox', { name: 'Note' }), { key: 'Enter' });
      await waitFor(() => expect(apply).toHaveBeenCalledWith([{ op: 'insert', after: 'saved-source',
        block: { type: 'markdown', text: 'Crop this', anchor: { kind: 'point', x: 0.25, y: 0.25 } } }], 3));
    });
  });

  it('goes full screen as a modal layer with the page title, and Esc ends it', async () => {
    H.fetch.mockResolvedValue(read('<p>hi</p>'));
    renderView(savedPage({ type: 'file', path: 'mocks/landing.html' }));
    const enter = within(bar()).getByRole('button', { name: 'Full screen' });
    expect(within(bar()).queryByText('Launch plan')).toBeNull();
    enter.focus();
    fireEvent.click(enter);
    const dialog = screen.getByRole('dialog', { name: 'Launch plan' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.hasAttribute('data-fullscreen')).toBe(true);
    expect(dialog.hasAttribute('data-window-inset')).toBe(false);
    expect(within(bar()).getByText('Launch plan')).toBeTruthy();
    const exit = within(bar()).getByRole('button', { name: 'Exit full screen' });
    expect(document.activeElement).toBe(exit);

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('region', { name: 'Launch plan' }).hasAttribute('data-fullscreen')).toBe(false);
    expect(within(bar()).getByRole('button', { name: 'Full screen' })).toBeTruthy();
  });

  it('leaves an Esc to a menu open over the full-screen viewer, and the button ends it too', () => {
    H.electron = {};
    H.fetch.mockResolvedValue(read('<p>hi</p>'));
    renderView(savedPage({ type: 'file', path: 'mocks/landing.html' }));
    fireEvent.click(within(bar()).getByRole('button', { name: 'Full screen' }));
    // The desktop app's bar clears the window's own buttons.
    expect(screen.getByRole('dialog').hasAttribute('data-window-inset')).toBe(true);
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    document.body.appendChild(menu);
    try {
      act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
      expect(screen.getByRole('dialog')).toBeTruthy();
    } finally {
      menu.remove();
    }
    fireEvent.click(within(bar()).getByRole('button', { name: 'Exit full screen' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the notes in a bottom sheet on a phone', () => {
    H.phone = true;
    H.fetch.mockResolvedValue(read('x'));
    renderView(savedPage({ type: 'file', path: 'docs/plan.md' }, [note('n1', 'First')]));
    fireEvent.click(within(bar()).getByRole('button', { name: /Notes/ }));
    const sheet = screen.getByRole('dialog', { name: 'Notes' });
    expect(sheet.classList.contains('ui-sheet')).toBe(true);
    expect(within(sheet).getByTestId('markdown').textContent).toBe('First');
  });

  it('has no full screen on a phone, where the viewer already fills the screen', () => {
    H.phone = true;
    renderView(savedPage({ type: 'file', path: 'shots/home.png' }));
    expect(within(bar()).queryByRole('button', { name: 'Full screen' })).toBeNull();
    expect(within(bar()).getByRole('button', { name: /Notes/ })).toBeTruthy();
  });
});
