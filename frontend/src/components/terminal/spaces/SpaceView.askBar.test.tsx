import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCompanionPanelState, resetCompanionPanelForTests, takeCompanionRequests } from '../../../state/companion/companionPanel';
import { resetCompanionStoreForTests } from '../../../state/companion/companionStore';
import { companionSnapshot } from '../../../test/companionFixtures';
import SpaceView from './SpaceView';

const state = vi.hoisted(() => ({
  archived: false,
  page: { status: 'ready' as 'ready' | 'loading' | 'error', stale: false },
}));

vi.mock('../../../state/chatStore', () => ({
  useChatActions: () => ({ openPagePane: vi.fn(), revealBackendNode: vi.fn() }),
  useChatNodesSnapshot: () => ({}),
  useChatProjects: () => ({ projects: [{ id: 'workspace-1', name: 'Workspace', ...(state.archived ? { archivedAt: 1 } : {}) }], agentStatus: null }),
  useStructuralSelector: (selector: (nodes: Record<string, unknown>) => unknown) => selector({}),
}));
vi.mock('../../../state/pages/useSpaceTree', () => ({ useSpaceTree: () => ({ pages: [{ id: 'page-1', workspaceId: 'workspace-1', parentId: null, position: 0, title: 'Release' }], status: 'ready', error: null, refresh: vi.fn() }) }));
vi.mock('../../../state/pages/usePage', () => ({ usePage: () => ({
  page: {
    id: 'page-1', workspaceId: 'workspace-1', parentId: null, position: 0, title: 'Release', color: null, updatedAt: 1, updatedBy: 'user', pendingProposals: 0, helperNodeId: null, revision: 1, viewVersion: 1,
    blocks: [{ id: 'notes', rev: 1, type: 'markdown', text: 'Plain notes' }],
  },
  changes: [], status: state.page.status, error: null, stale: state.page.stale, refresh: vi.fn(), edit: vi.fn(), accept: vi.fn(), dismiss: vi.fn(), reopen: vi.fn(), revert: vi.fn(), redo: vi.fn(), revertBatch: vi.fn(),
}) }));
vi.mock('../../../state/pages/useSpaces', () => ({ useSpaces: () => ({ spaces: [], status: 'ready', error: null, refresh: vi.fn() }) }));
vi.mock('../../../state/pages/revealSource', () => ({ revealPageSource: vi.fn() }));
vi.mock('../../../state/pages/pageEvents', () => ({ notifyPageChanged: vi.fn(), subscribePageChanges: vi.fn(() => () => {}) }));
vi.mock('../../../services/api/pages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api/pages')>()),
  createWorkspaceDatabase: vi.fn(), listWorkspaceDatabases: vi.fn(), createPage: vi.fn(), deletePage: vi.fn(), fetchPage: vi.fn(), patchPage: vi.fn(),
}));
vi.mock('./MaintenanceStatus', () => ({ MaintenanceStatus: () => null }));
vi.mock('./conversation/SpaceConversationSlot', () => ({ NewChatSheetSlot: () => null, PageProgressCards: () => null }));

const local = { type: 'space' as const, pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'local' };
const renderPage = (route = local) => render(<SpaceView route={route} onBack={vi.fn()} onOpenPage={vi.fn()} />);
const bar = () => screen.queryByRole('textbox', { name: 'Say what to change' }) as HTMLInputElement | null;
const scroller = () => screen.getByRole('main');

// The one-line bar at the bottom of a Space page (owner 2026-12-23): a line about the whole page, sent through the panel.
describe('Say what to change, at the bottom of a page', () => {
  beforeEach(() => {
    state.archived = false;
    state.page = { status: 'ready', stale: false };
    resetCompanionPanelForTests();
    resetCompanionStoreForTests();
  });
  afterEach(() => { cleanup(); act(() => resetCompanionPanelForTests()); });

  it('is the last thing in the page’s scroller’s flow, after the column, and the page keeps room for it', () => {
    renderPage();
    const field = bar()!;
    expect(field.placeholder).toBe('Say what to change');
    const dock = field.closest('.ask-bar')!;
    expect(dock.parentElement).toBe(scroller());
    expect(dock.previousElementSibling?.classList.contains('spaces-home__doc')).toBe(true);
    expect(dock.classList.contains('space-ask-bar')).toBe(true);
    expect(scroller().hasAttribute('data-ask-bar')).toBe(true);
  });

  it('Enter sends the line through the panel, about the whole page, and leaves the bar empty', () => {
    renderPage();
    fireEvent.change(bar()!, { target: { value: 'Move the risks to the top' } });
    fireEvent.keyDown(bar()!, { key: 'Enter' });
    const panel = getCompanionPanelState();
    expect(panel).toMatchObject({ open: true, tab: 'chat' });
    // The page, not one of its blocks.
    expect(panel.target).toEqual({ pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'local', title: 'Release' });
    expect(takeCompanionRequests()).toEqual([{ send: 'Move the risks to the top' }]);
    expect(bar()!.value).toBe('');
    // No block is outlined for a target that names none.
    expect(document.querySelector('.michi-doc-block[data-selected="true"]')).toBeNull();
  });

  it('an empty line opens nothing', () => {
    renderPage();
    fireEvent.keyDown(bar()!, { key: 'Enter' });
    expect(getCompanionPanelState()).toMatchObject({ open: false, target: null });
    expect(takeCompanionRequests()).toEqual([]);
  });

  it('is not on a page showing its last saved version (the connection is down): read-only', () => {
    state.page = { status: 'ready', stale: true };
    renderPage();
    expect(bar()).toBeNull();
    expect(scroller().hasAttribute('data-ask-bar')).toBe(false);
  });

  it('is not on a page that is still being read again', () => {
    state.page = { status: 'loading', stale: false };
    renderPage();
    expect(bar()).toBeNull();
  });

  it('is not on a page of an archived workspace', () => {
    state.archived = true;
    renderPage();
    expect(bar()).toBeNull();
  });

  it('is not on a page of a remote machine, which the panel cannot read', () => {
    renderPage({ ...local, backendConnectionId: 'remote-1' });
    expect(bar()).toBeNull();
    expect(scroller().hasAttribute('data-ask-bar')).toBe(false);
  });

  it('is not there while Michi is off, and comes with it on', () => {
    const on = companionSnapshot();
    resetCompanionStoreForTests({ snapshot: companionSnapshot({ settings: { ...on.settings, paused: true } }) });
    renderPage();
    expect(bar()).toBeNull();
    act(() => resetCompanionStoreForTests({ snapshot: on }));
    expect(bar()).not.toBeNull();
  });

  it('is not there where this backend has no assistant', () => {
    resetCompanionStoreForTests({ assistant: { status: 'unsupported', info: null, error: null } });
    renderPage();
    expect(bar()).toBeNull();
  });
});
