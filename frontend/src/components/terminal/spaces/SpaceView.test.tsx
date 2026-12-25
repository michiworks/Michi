import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageBlock } from 'michi-shared';
import { PAGE_HELPER_DRAFT_EVENT, type PageHelperDraftRequest } from '../../../state/pages/pageHelperDraft';

const mocks = vi.hoisted(() => ({ edit: vi.fn(), readComponent: vi.fn(), layoutRules: vi.fn(), openTasks: vi.fn(), slotInsert: vi.fn(), listDatabases: vi.fn(), createDatabase: vi.fn(), loading: false }));

vi.mock('../../../state/chatStore', () => ({
  useChatActions: () => ({ openPagePane: vi.fn(), revealBackendNode: vi.fn() }),
  useChatNodesSnapshot: () => ({}),
  useChatProjects: () => ({ projects: [{ id: 'workspace-1', name: 'Workspace' }] }),
}));
vi.mock('../../../state/pages/useSpaceTree', () => ({ useSpaceTree: () => ({ pages: [{ id: 'page-1', workspaceId: 'workspace-1', parentId: null, position: 0, title: 'Project Space' }], status: 'ready', error: null, refresh: vi.fn() }) }));
vi.mock('../../../state/pages/usePage', () => ({ usePage: () => ({
  page: mocks.loading ? null : { id: 'page-1', workspaceId: 'workspace-1', parentId: null, position: 0, title: 'Project Space', color: null, updatedAt: 1, updatedBy: 'user', pendingProposals: 0, helperNodeId: null, revision: 1, viewVersion: 1, blocks: [{ id: 'md-1', rev: 1, type: 'markdown', text: 'Hello' }] },
  changes: [], status: mocks.loading ? 'loading' : 'ready', error: null, stale: false, refresh: vi.fn(), edit: mocks.edit, accept: vi.fn(), dismiss: vi.fn(), reopen: vi.fn(), revert: vi.fn(), redo: vi.fn(), revertBatch: vi.fn(),
}) }));
vi.mock('../../../state/pages/useSpaces', () => ({ useSpaces: () => ({ spaces: [], status: 'ready', error: null, refresh: vi.fn() }) }));
vi.mock('../../../state/pages/revealSource', () => ({ revealPageSource: vi.fn() }));
vi.mock('../../../state/pages/pageEvents', () => ({ notifyPageChanged: vi.fn(), subscribePageChanges: vi.fn(() => () => {}) }));
vi.mock('../../../services/api/pages', () => ({
  createWorkspaceDatabase: mocks.createDatabase, listWorkspaceDatabases: mocks.listDatabases, createPage: vi.fn(), deletePage: vi.fn(), fetchPage: vi.fn(), patchPage: vi.fn(),
}));
vi.mock('../../../services/api/pageComponents', () => ({ readPageComponent: mocks.readComponent }));
vi.mock('../../../services/api/taskDatabase', () => ({ openTaskDatabase: mocks.openTasks, fetchTaskDatabaseId: vi.fn() }));
vi.mock('../../../services/api/spacesHome', () => ({ fetchLayoutRules: mocks.layoutRules, deleteLayoutRule: vi.fn(), fetchLayoutPreferences: vi.fn().mockResolvedValue({ text: '', revision: 0, updatedAt: null, updatedBy: null }), saveLayoutPreferences: vi.fn() }));
vi.mock('./NativePageDocument', async (importOriginal) => ({ ...(await importOriginal<typeof import('./NativePageDocument')>()), default: ({ page, renderComponent, renderDatabaseRef, addEntries, slotAddEntries }: { page: { blocks: Array<{ type: string }> }; renderComponent?: (block: PageBlock) => React.ReactNode; renderDatabaseRef?: (block: Extract<PageBlock, { type: 'database-ref' }>) => React.ReactNode; addEntries?: (afterId: string, anchor: HTMLElement | null) => Array<{ id: string; label: string; onSelect(): void }>; slotAddEntries?: (insert: (block: { type: string }) => void) => Array<{ id: string; label: string; onSelect(): void }> }) => <div data-testid="native-document">{page.blocks.map((block, index) => <React.Fragment key={index}>{renderComponent?.(block as PageBlock)}</React.Fragment>)}{renderComponent?.({ id: 'component-block', rev: 1, type: 'component', componentId: 'component-1', props: {} })}{renderDatabaseRef?.({ id: 'database-block', rev: 1, type: 'database-ref', databaseId: 'database-1' })}{addEntries?.('', null).map(entry => <button key={entry.id} type="button" onClick={entry.onSelect}>{entry.label}</button>)}{slotAddEntries?.(mocks.slotInsert).map(entry => <button key={`slot-${entry.id}`} type="button" onClick={entry.onSelect}>{`Slot ${entry.label}`}</button>)}</div> }));
vi.mock('./NativeDatabase', () => ({ default: ({ onAskDraft }: { onAskDraft?: (text: string) => void }) => <button type="button" onClick={() => onAskDraft?.('Summarize this database')}>Ask database</button> }));
vi.mock('./components/CustomBlock', () => ({ CustomBlock: ({ block, onAskDraft }: { block: { componentId: string }; onAskDraft?(text: string): void }) => <div><div data-testid="custom-block">{block.componentId}</div><button type="button" onClick={() => onAskDraft?.('Summarize this component')}>Ask component</button></div> }));
vi.mock('./components/ComponentLibrary', () => ({ ComponentLibrary: ({ workspaceId, connectionId, onInsert }: { workspaceId: string; connectionId: string; onInsert(component: { id: string; enabled: boolean }, version: number): void }) => <div aria-label="Mock component library" data-workspace={workspaceId} data-connection={connectionId}><button type="button" onClick={() => onInsert({ id: 'component-1', enabled: true }, 3)}>Insert enabled component v3</button></div> }));
vi.mock('./MaintenanceStatus', () => ({ MaintenanceStatus: () => null }));
vi.mock('./conversation/SpaceConversationSlot', () => ({ NewChatSheetSlot: () => null, PageProgressCards: () => null }));

import SpaceView from './SpaceView';
import { SpaceTopbarActions } from './SpaceTopbarActions';

/** The page with its ⋯ (Page actions), which the top bar draws (owner 2026-12-23). */
const PageWithTopbar = (props: React.ComponentProps<typeof SpaceView>) => <><SpaceTopbarActions page="space" /><SpaceView {...props} /></>;

/** Answers the two dialogs a component's insert asks in: its properties, then its height. */
async function answerComponentDialogs(props = '{"title":"demo"}', height = '320') {
  fireEvent.change(await screen.findByRole('textbox', { name: /^JSON object/ }), { target: { value: props } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  fireEvent.change(await screen.findByRole('textbox', { name: /^Height in pixels/ }), { target: { value: height } });
  fireEvent.click(screen.getByRole('button', { name: 'Insert component' }));
}

describe('SpaceView components', () => {
  let drafts: PageHelperDraftRequest[] = [];
  const recordDraft = (event: Event) => { drafts.push((event as CustomEvent<PageHelperDraftRequest>).detail); };
  beforeEach(() => { window.addEventListener(PAGE_HELPER_DRAFT_EVENT, recordDraft); });
  afterEach(() => {
    window.removeEventListener(PAGE_HELPER_DRAFT_EVENT, recordDraft);
    drafts = [];
  });

  beforeEach(() => {
    mocks.loading = false;
    mocks.edit.mockReset().mockResolvedValue(undefined);
    mocks.openTasks.mockReset().mockResolvedValue({ database: { id: 'db-tasks' }, created: true });
    mocks.slotInsert.mockReset();
    mocks.layoutRules.mockReset().mockResolvedValue([{ id: 'rule-1', text: 'Progress: at most 3 items', createdBy: 'agent', createdAt: 1, sourceMessage: null }]);
    mocks.readComponent.mockReset().mockResolvedValue({ component: { id: 'component-1', enabled: true }, version: { version: 3, propsSchema: { type: 'object', required: ['title'], properties: { title: { type: 'string', minLength: 3, maxLength: 8 } } } } });
    mocks.listDatabases.mockReset().mockResolvedValue([]);
    mocks.createDatabase.mockReset().mockResolvedValue({ database: { id: 'db-new' } });
    // The desktop app has no window.prompt: nothing here may ask through it.
    vi.spyOn(window, 'prompt').mockReset().mockReturnValue(null);
  });

  it('opens the workspace component library and inserts the chosen enabled version as a bounded native block', async () => {
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Page actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Components/ }));
    const library = screen.getByLabelText('Mock component library');
    expect(library.getAttribute('data-workspace')).toBe('workspace-1');
    expect(library.getAttribute('data-connection')).toBe('backend-1');
    expect(screen.getByTestId('custom-block').textContent).toBe('component-1');
    fireEvent.click(screen.getByRole('button', { name: 'Insert enabled component v3' }));
    await waitFor(() => expect(mocks.readComponent).toHaveBeenCalledWith('component-1', 'workspace-1', 'backend-1', 3));
    await answerComponentDialogs();
    await waitFor(() => expect(mocks.edit).toHaveBeenCalledWith([{
      op: 'insert', after: 'md-1', block: { type: 'component', componentId: 'component-1', pinnedVersion: 3, props: { title: 'demo' }, height: 320 },
    }]));
  });

  it('hands a page skeleton watched on screen over to the page as Home does', () => {
    mocks.loading = true;
    const route = { type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' } as const;
    const { rerender } = render(<PageWithTopbar route={route} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toBe('Loading page…');
    mocks.loading = false;
    rerender(<PageWithTopbar route={route} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    const main = screen.getByRole('main', { name: 'Project Space' });
    expect(main.hasAttribute('data-arriving')).toBe(true);
    expect(main.querySelector('.spaces-arrival-ghost .michi-doc-skeleton')).toBeTruthy();
  });

  it('opens a menu panel above the page and closes it out of reach while it goes', async () => {
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Page actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Activity/ }));
    const panel = screen.getByRole('region', { name: 'Activity' });
    const close = screen.getByRole('button', { name: 'Close' });
    close.focus();
    fireEvent.click(close);
    // Closing: no longer a region to reach while it collapses, then gone.
    expect(screen.queryByRole('region', { name: 'Activity' })).toBeNull();
    expect(panel.closest('[inert]') ?? panel.closest('[aria-hidden="true"]')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Page actions' }));
    await waitFor(() => expect(panel.isConnected).toBe(false));
  });

  it('has no gear or ⋯ in its title row: Page settings is the first item of the top bar\'s ⋯ (owner 2026-12-23)', () => {
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    expect(document.querySelector('.michi-doc-title-row button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Page settings' })).toBeNull();
    const actions = screen.getByRole('button', { name: 'Page actions' });
    expect(actions.closest('.space-topbar-actions')).not.toBeNull();
    expect(actions.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(actions);
    expect(actions.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('menuitem')[0].textContent).toBe('Page settings');
    // The same button closes the menu.
    fireEvent.click(actions);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('starts focus on Back in the settings that replace the page, and gives it to the top bar\'s ⋯ when they close', () => {
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Page actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Page settings' }));
    const back = screen.getByRole('button', { name: '← Back to page' });
    expect(document.activeElement).toBe(back);
    fireEvent.click(back);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Page actions' }));
    // From its settings, ⋯ brings the page back and opens the menu on it.
    fireEvent.click(screen.getByRole('button', { name: 'Page actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Page settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Page actions' }));
    expect(screen.queryByRole('button', { name: '← Back to page' })).toBeNull();
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('lists the page\'s layout rules from the Page actions menu', async () => {
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    await waitFor(() => expect(mocks.layoutRules).toHaveBeenCalledWith('page-1', 'backend-1', expect.any(AbortSignal)));
    fireEvent.click(screen.getByRole('button', { name: 'Page actions' }));
    await waitFor(() => expect(screen.getByRole('menuitem', { name: /Layout preferences/ }).textContent).toContain('1'));
    fireEvent.click(screen.getByRole('menuitem', { name: /Layout preferences/ }));
    expect(screen.getByRole('dialog', { name: 'Layout preferences' }).textContent).toContain('Progress: at most 3 items');
  });

  it('offers Component from the native page insertion menu and keeps the top insertion anchor', async () => {
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Component' }));
    expect(screen.getByLabelText('Mock component library')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Insert enabled component v3' }));
    await answerComponentDialogs();
    await waitFor(() => expect(mocks.edit).toHaveBeenCalledWith([{
      op: 'insert', after: null, block: { type: 'component', componentId: 'component-1', pinnedVersion: 3, props: { title: 'demo' }, height: 320 },
    }]));
  });

  it('asks for a component\'s properties and height in a dialog, and keeps an answer it cannot use there', async () => {
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Component' }));
    fireEvent.click(screen.getByRole('button', { name: 'Insert enabled component v3' }));
    const props = await screen.findByRole('textbox', { name: /^JSON object/ }) as HTMLTextAreaElement;
    // The field starts from values the saved schema accepts.
    expect(JSON.parse(props.value)).toEqual({ title: 'Example' });
    fireEvent.change(props, { target: { value: '{"title":' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect((await within(screen.getByRole('dialog', { name: 'Component properties' })).findByRole('alert')).textContent).toBe('Component properties must be valid JSON.');
    fireEvent.change(props, { target: { value: '{"title":"x"}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect((await within(screen.getByRole('dialog', { name: 'Component properties' })).findByRole('alert')).textContent).toBe('Component properties do not match the saved schema or size limit.');
    fireEvent.change(props, { target: { value: '{"title":"demo"}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    const height = await screen.findByRole('textbox', { name: /^Height in pixels/ }) as HTMLInputElement;
    expect(height.value).toBe('280');
    fireEvent.change(height, { target: { value: 'tall' } });
    fireEvent.click(screen.getByRole('button', { name: 'Insert component' }));
    expect((await within(screen.getByRole('dialog', { name: 'Component height' })).findByRole('alert')).textContent).toMatch(/^Component height must be a whole number from \d+ to \d+\.$/);
    expect(mocks.edit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Component height' })).toBeNull());
    expect(mocks.edit).not.toHaveBeenCalled();
    expect(window.prompt).not.toHaveBeenCalled();
  });

  it('lists the workspace\'s databases under New database and links the one picked', async () => {
    mocks.listDatabases.mockResolvedValue([{ id: 'db-1', title: 'Roadmap' }, { id: 'db-2', title: '' }]);
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Database' }));
    const menu = await screen.findByRole('menu', { name: 'Add database' });
    expect(mocks.listDatabases).toHaveBeenCalledWith('workspace-1', { backendConnectionId: 'backend-1', workspaceId: 'workspace-1' });
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['New database', 'Roadmap', 'Untitled database']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Roadmap' }));
    await waitFor(() => expect(mocks.edit).toHaveBeenCalledWith([{ op: 'insert', block: { type: 'database-ref', databaseId: 'db-1' }, after: '' }]));
    expect(mocks.createDatabase).not.toHaveBeenCalled();
    expect(window.prompt).not.toHaveBeenCalled();
  });

  it('names a new database in a dialog, shows a failure there, then creates and links it', async () => {
    mocks.createDatabase.mockRejectedValueOnce(new Error('Workspace is archived'));
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Database' }));
    const menu = await screen.findByRole('menu', { name: 'Add database' });
    // A workspace with no databases offers only the new one.
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['New database']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'New database' }));
    const dialog = await screen.findByRole('dialog', { name: 'New database' });
    const name = within(dialog).getByRole('textbox', { name: 'Name' }) as HTMLInputElement;
    expect(name.value).toBe('New database');
    fireEvent.change(name, { target: { value: '  ' } });
    expect((within(dialog).getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(name, { target: { value: ' Roadmap ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Workspace is archived');
    expect(mocks.edit).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(mocks.edit).toHaveBeenCalledWith([{ op: 'insert', block: { type: 'database-ref', databaseId: 'db-new' }, after: '' }]));
    expect(mocks.createDatabase).toHaveBeenLastCalledWith('workspace-1', { title: 'Roadmap' }, { backendConnectionId: 'backend-1', workspaceId: 'workspace-1' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New database' })).toBeNull());
    expect(window.prompt).not.toHaveBeenCalled();
  });

  it('says why the databases could not be listed, and opens no menu', async () => {
    mocks.listDatabases.mockRejectedValue(new Error('Backend unavailable'));
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Database' }));
    expect(await screen.findByText('Backend unavailable')).toBeTruthy();
    expect(screen.queryByRole('menu', { name: 'Add database' })).toBeNull();
  });

  it('prefills the page helper from component asks without sending immediately', () => {
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask component' }));
    expect(drafts[0]).toMatchObject({
      backendConnectionId: 'backend-1', workspaceId: 'workspace-1', pageId: 'page-1',
      text: 'Summarize this component', blockContext: { blockId: 'component-block', title: 'Component' },
    });
  });

  it('adds a task board from the page\u2019s + menu, making the workspace\u2019s task database first', async () => {
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Task board' }));
    await waitFor(() => expect(mocks.edit).toHaveBeenCalledWith([{ op: 'insert', block: { type: 'task-view' }, after: null }]));
    expect(mocks.openTasks).toHaveBeenCalledWith({ backendConnectionId: 'backend-1', workspaceId: 'workspace-1' });
  });

  it('adds a task board at the foot of a container\u2019s section too', async () => {
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Slot Task board' }));
    await waitFor(() => expect(mocks.slotInsert).toHaveBeenCalledWith({ type: 'task-view' }));
    expect(mocks.edit).not.toHaveBeenCalled();
  });

  it('says why a task board could not be added, and adds none', async () => {
    mocks.openTasks.mockRejectedValue(new Error('Workspace is archived'));
    render(<PageWithTopbar route={{ type: 'space', pageId: 'page-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-1' }} onBack={vi.fn()} onOpenPage={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Task board' }));
    expect(await screen.findByText('Workspace is archived')).toBeTruthy();
    expect(mocks.edit).not.toHaveBeenCalled();
  });
});
