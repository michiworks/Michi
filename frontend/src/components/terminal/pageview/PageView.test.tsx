import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageBlock, PageDto } from 'michi-shared';
import { pagePaneId, type PagePaneItem } from '../../../state/paneItems';

const H = vi.hoisted(() => ({
  fetch: vi.fn(),
  electron: null as object | null,
  phone: false,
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
  const apply = vi.fn(async () => 'ok' as const);
  const view = render(<PageView item={item} page={page} state={{ apply, error }} readOnlyReason={readOnlyReason} />);
  return { ...view, apply };
}

const bar = () => document.querySelector<HTMLElement>('.pv-bar')!;

describe('PageView', () => {
  beforeEach(() => {
    H.fetch.mockReset();
    H.electron = null;
    H.phone = false;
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
    expect(within(screen.getByRole('complementary', { name: 'Notes on Launch plan' })).getByTestId('markdown').textContent).toBe('Still here');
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
    expect(screen.queryByRole('complementary')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const panel = screen.getByRole('complementary', { name: 'Notes on Launch plan' });
    expect(toggle.getAttribute('aria-controls')).toBe(panel.id);
    const rows = within(panel).getAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('.pv-note__author')?.textContent)).toEqual(['You', 'Design review', 'A conversation']);
    expect(rows[0].querySelector('time')?.textContent).toBe('2m');
    expect(rows[1].querySelector('time')).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: 'Close notes' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it('adds a note through the page apply, after the last block', async () => {
    H.fetch.mockResolvedValue(read('x'));
    const { apply } = renderView(savedPage({ type: 'file', path: 'docs/plan.md' }, [note('n1', 'First')]));
    fireEvent.click(within(bar()).getByRole('button', { name: /Notes/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Add a note' }), { target: { value: 'Second' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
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

  it('has no full screen on a phone, where the viewer already fills the screen', () => {
    H.phone = true;
    renderView(savedPage({ type: 'file', path: 'shots/home.png' }));
    expect(within(bar()).queryByRole('button', { name: 'Full screen' })).toBeNull();
    expect(within(bar()).getByRole('button', { name: /Notes/ })).toBeTruthy();
  });
});
