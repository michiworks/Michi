import React from 'react';
import { AnimatePresence } from 'motion/react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createPage: vi.fn(), getMaintenance: vi.fn(), excludeSpace: vi.fn(), firstRun: vi.fn() }));

vi.mock('../../../state/chatStore', () => ({ useChatProjects: () => ({ projects: [
  { id: 'ws-local', name: 'Local workspace', backendConnectionId: 'local' },
  { id: 'remote-ws', name: 'Remote workspace', backendConnectionId: 'remote-1' },
], activeProject: null }) }));
vi.mock('./home/SpacesHome', () => ({ default: () => <h1>Pages</h1> }));
vi.mock('./home/WorkspaceHome', () => ({ default: ({ workspaceId, backendConnectionId, onOpenPage }: { workspaceId: string; backendConnectionId: string; onOpenPage: (route: unknown) => void }) => (
  <button type="button" onClick={() => onOpenPage({ pageId: 'space-1', workspaceId, backendConnectionId })}>{`Home of ${workspaceId}`}</button>
) }));
vi.mock('./allTasks/AllTasksPage', () => ({ default: () => <h1>All tasks</h1> }));
vi.mock('../../../config/backendConnections', () => ({
  LOCAL_BACKEND_CONNECTION_ID: 'local',
  backendConnectionIdForWorkspace: (id: string) => id === 'remote-ws' ? 'remote-1' : 'local',
  getKnownBackendConnections: () => [{ id: 'local', name: 'Local' }, { id: 'remote-1', name: 'Research server' }],
}));
vi.mock('../../../services/api/pages', () => ({ createPage: mocks.createPage }));
vi.mock('../../../state/metaAgent/spacesFirstRun', () => ({ useSpacesFirstRun: mocks.firstRun }));
vi.mock('../../../services/api/pageMaintenance', () => ({ getPageMaintenance: mocks.getMaintenance, setPageMaintenanceSpaceExcluded: mocks.excludeSpace }));

import SpacesPage, { CreateSpaceDialog } from './SpacesPage';
import { act } from '@testing-library/react';
import { requestWorkspaceHome } from '../../../state/pages/workspaceHomeNav';

/** Picks an option from one of the form's menus. */
function choose(field: string, option: string) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${field} `) }));
  fireEvent.click(within(screen.getByRole('menu', { name: field })).getByRole('menuitemradio', { name: option }));
}

describe('Spaces main area', () => {
  it('shows All tasks', async () => {
    render(<SpacesPage target={{ kind: 'all-tasks' }} onOpenPage={vi.fn()} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'All tasks' })).toBeTruthy();
  });

  beforeEach(() => {
    mocks.createPage.mockReset();
    mocks.getMaintenance.mockReset().mockResolvedValue({ excludedSpaceIds: [], config: null, backlog: { plans: [], pendingSources: 0, attentionSources: 0 }, status: null, job: null });
    mocks.excludeSpace.mockReset().mockResolvedValue({});
    mocks.firstRun.mockReset();
  });

  it('starts the Meta agent’s first run on every visit', () => {
    render(<SpacesPage target={{ kind: 'home' }} onOpenPage={vi.fn()} />);
    expect(mocks.firstRun).toHaveBeenCalledWith('local', { start: true });
  });

  it('shows a workspace home nobody else answered for, until the shell’s own target changes', async () => {
    const view = render(<SpacesPage target={{ kind: 'home' }} onOpenPage={vi.fn()} />);
    await screen.findByRole('heading', { level: 1, name: 'Pages' });
    act(() => requestWorkspaceHome({ workspaceId: 'ws-local', backendConnectionId: 'local' }));
    expect(await screen.findByRole('button', { name: 'Home of ws-local' })).toBeTruthy();
    view.rerender(<SpacesPage target={{ kind: 'workspace', workspaceId: 'remote-ws', backendConnectionId: 'remote-1' }} onOpenPage={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Home of remote-ws' })).toBeTruthy();
  });

  it('shows a workspace home that opens the workspace Spaces', async () => {
    const onOpenPage = vi.fn();
    render(<SpacesPage target={{ kind: 'workspace', workspaceId: 'ws-local', backendConnectionId: 'local' }} onOpenPage={onOpenPage} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Home of ws-local' }));
    expect(onOpenPage).toHaveBeenCalledWith({ pageId: 'space-1', workspaceId: 'ws-local', backendConnectionId: 'local' });
  });

  it('creates a Space in the selected backend workspace and reports its exact route', async () => {
    mocks.createPage.mockResolvedValue({ id: 'remote-page', workspaceId: 'remote-ws' });
    const onCreated = vi.fn();
    render(<CreateSpaceDialog activeWorkspaceId="ws-local" onClose={vi.fn()} onCreated={onCreated} />);
    choose('Backend', 'Research server');
    choose('Workspace', 'Remote workspace');
    fireEvent.click(screen.getByRole('switch', { name: 'Keep up to date from threads' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Field notes' } });
    choose('Start from', 'Research');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(mocks.createPage).toHaveBeenCalledWith(
      { workspaceId: 'remote-ws', title: 'Field notes', template: 'research' },
      { backendConnectionId: 'remote-1', workspaceId: 'remote-ws' },
    ));
    await waitFor(() => expect(mocks.excludeSpace).toHaveBeenCalledWith('remote-page', true, 0, { backendConnectionId: 'remote-1', workspaceId: 'remote-ws' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ pageId: 'remote-page', workspaceId: 'remote-ws', backendConnectionId: 'remote-1' }));
  });

  function Opener() {
    const [open, setOpen] = React.useState(false);
    return <>
      <button type="button" onClick={() => setOpen(true)}>New page</button>
      <AnimatePresence>
        {open && <CreateSpaceDialog key="create" activeWorkspaceId="ws-local" onClose={() => setOpen(false)} onCreated={vi.fn()} />}
      </AnimatePresence>
    </>;
  }

  it.each([
    ['Esc', () => fireEvent.keyDown(window, { key: 'Escape' })],
    ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
  ])('gives focus back to what opened it when %s closes it, then fades out as an inert ghost', async (_how, close) => {
    render(<Opener />);
    const opener = screen.getByRole('button', { name: 'New page' });
    opener.focus();
    fireEvent.click(opener);
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'New page' }).contains(document.activeElement)).toBe(true));
    close();
    expect(document.activeElement).toBe(opener);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.ui-modal-positioner')?.hasAttribute('inert')).toBe(true);
    await waitFor(() => expect(document.querySelector('.ui-modal-positioner')).toBeNull());
  });

  it('gives Escape to an open menu first, then to the dialog', async () => {
    const onClose = vi.fn();
    render(<CreateSpaceDialog activeWorkspaceId="ws-local" onClose={onClose} onCreated={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Start from / }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('menu', { name: 'Start from' })).toBeNull());
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('cannot be closed while the page is being created', async () => {
    mocks.createPage.mockReturnValue(new Promise(() => {}));
    const onClose = vi.fn();
    render(<CreateSpaceDialog activeWorkspaceId="ws-local" onClose={onClose} onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Field notes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await screen.findByRole('button', { name: 'Creating…' });
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
