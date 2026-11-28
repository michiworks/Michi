import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionsPane } from './ConnectionsPane';
import type { Project } from '../../../../state/chatTypes';
import { setKnownBackendConnections } from '../../../../config/backendConnections';
import { backendEntityId } from '../../../../config/backendIdentity';
import type { BackgroundServiceStatus } from 'michi-shared';
import { KEEP_RUNNING_LABEL } from './residencyCopy';
import { SettingsLayoutContext } from './settingsPhone';

const phoneAccess = vi.hoisted(() => ({ props: [] as Array<{ localStopsOnQuit?: boolean }> }));
vi.mock('./MobileAccessPanel', () => ({ MobileAccessPanel: (props: { localStopsOnQuit?: boolean }) => { phoneAccess.props.push(props); return null; } }));

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  test: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  workspaces: vi.fn(),
  sync: vi.fn(),
}));

vi.mock('../../../../services/api', () => ({
  listBackendConnections: mocks.list,
  testBackendConnection: mocks.test,
  saveBackendConnection: mocks.save,
  deleteBackendConnection: mocks.remove,
  setBackendConnectionSettingsSync: mocks.sync,
}));

vi.mock('../../../../services/api/remoteWorkspaces', () => ({ fetchRemoteWorkspaces: mocks.workspaces }));
// Phone setup has its own API and lifecycle tests; keep connection editing isolated.

const desktop = { id: 'remote-1', name: 'Build box', transport: 'ssh' as const, sshHost: 'build+', hasToken: true, createdAt: 1, updatedAt: 1 };
const other = { id: 'remote-2', name: 'Other machine', transport: 'direct' as const, apiUrl: 'https://example.com/api', hasToken: true, createdAt: 1, updatedAt: 1 };
const project = (id: string, backendConnectionId?: string, extra = {}): Project => ({
  id: backendConnectionId ? backendEntityId(backendConnectionId, id) : id,
  name: id, backendConnectionId, cwd: `/home/u/${id}`, chatIds: [], edges: [], trees: [], activeTreeId: null, createdAt: 1, ...extra,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
/** Opens a machine's ⋯ menu and picks an action from it. */
function pick(machine: string, action: string) {
  fireEvent.click(screen.getByRole('button', { name: `More actions for ${machine}` }));
  fireEvent.click(within(screen.getByRole('menu', { name: `${machine} actions` })).getByRole('menuitem', { name: action }));
}

describe('ConnectionsPane', () => {
  afterEach(() => { act(() => setKnownBackendConnections([])); vi.restoreAllMocks(); });
  beforeEach(() => {
    mocks.list.mockReset().mockResolvedValue([]);
    mocks.test.mockReset().mockResolvedValue({ ok: true, serverId: 'server-1' });
    mocks.save.mockReset().mockResolvedValue({
      id: 'remote-1', name: 'Build', transport: 'direct', apiUrl: 'https://build.example.com/api', hasToken: true, createdAt: 1, updatedAt: 1,
    });
    mocks.remove.mockReset().mockResolvedValue(undefined);
    mocks.workspaces.mockReset().mockResolvedValue([]);
    mocks.sync.mockReset();
  });

  it('keeps Local visible and validates before saving a remote backend', async () => {
    render(<ConnectionsPane projects={[]} />);
    expect(await screen.findByText('Local')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Manual setup/i }));
    // The form opens on its first field and, once saved, closes back to Manual setup.
    expect(document.activeElement).toBe(screen.getByPlaceholderText('build-server'));
    fireEvent.change(screen.getByPlaceholderText('build-server'), { target: { value: 'Build' } });
    fireEvent.change(screen.getByLabelText('Connection transport'), { target: { value: 'direct' } });
    fireEvent.change(screen.getByPlaceholderText('https://michi.example.com:3000'), { target: { value: 'https://build.example.com' } });
    fireEvent.change(screen.getByPlaceholderText('MICHI_REMOTE_TOKEN'), { target: { value: 'secret-remote-token' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await vi.waitFor(() => expect(mocks.test).toHaveBeenCalledWith(expect.objectContaining({ name: 'Build' })));
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      transport: 'direct',
      apiUrl: 'https://build.example.com',
    })));
    await vi.waitFor(() => expect(screen.queryByDisplayValue('secret-remote-token')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Manual setup' }));
  });

  it('lists current remote membership even when local projects disagree, and only opens workspaces loaded from that host', async () => {
    mocks.list.mockResolvedValue([desktop, other]);
    mocks.workspaces.mockImplementation(async id => id === desktop.id ? [
      { id: 'remote-project', name: 'Renamed on remote', cwd: '/srv/current' },
      { id: 'old-project', name: 'Archived project', archivedAt: 1 },
      { id: 'remote-only', name: 'Created on another device' },
      { id: 'collision', name: 'Remote ID collision' },
      { id: 'trashed-project', name: 'Deleted on remote', deletedAt: 1 },
    ] : [{ id: 'other-project', name: 'Other project' }]);
    const open = vi.fn();
    const projects = [project('Local project'), project('remote-project', desktop.id), project('stale-local', desktop.id),
      project('old-project', desktop.id, { archivedAt: 1 }), project('collision'), project('other-project', other.id)];
    render(<ConnectionsPane projects={projects} onOpenWorkspace={open} />);
    const buildSummary = await screen.findByRole('button', { name: '4 workspaces' });
    expect(buildSummary.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(buildSummary.getAttribute('aria-controls')!)!.hidden).toBe(true);
    fireEvent.click(buildSummary);
    expect(buildSummary.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(buildSummary.getAttribute('aria-controls')!)!.hidden).toBe(false);
    fireEvent.click(await screen.findByText('1 workspace'));
    const list = await screen.findByRole('list', { name: 'Workspaces on Build box' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
    expect(within(list).getByText('/srv/current')).toBeTruthy();
    expect(within(list).getByText('Archived')).toBeTruthy();
    for (const name of ['Local project', 'stale-local', 'Deleted on remote', 'Other project']) expect(within(list).queryByText(name)).toBeNull();
    fireEvent.click(within(list).getByRole('button', { name: 'Renamed on remote' }));
    expect(open).toHaveBeenCalledWith(backendEntityId(desktop.id, 'remote-project'));
    for (const name of ['Archived project', 'Created on another device', 'Remote ID collision']) {
      expect(within(list).getByText(name)).toBeTruthy();
      expect(within(list).queryByRole('button', { name })).toBeNull();
    }
    expect(within(screen.getByRole('list', { name: 'Workspaces on Other machine' })).getByRole('button', { name: 'Other project' })).toBeTruthy();
    expect(mocks.workspaces).toHaveBeenCalledWith(desktop.id, expect.any(AbortSignal));
    expect(mocks.workspaces).toHaveBeenCalledWith(other.id, expect.any(AbortSignal));
    // A compact row: what and where on the left, its status on the right.
    const row = screen.getByRole('listitem', { name: desktop.name });
    expect(row.querySelector('.remote-machine__sub')!.textContent).toBe('SSH · build+4 workspaces');
    expect(within(row).getByText('Connected')).toBeTruthy();
    expect(within(screen.getByRole('listitem', { name: 'Local' })).getByText('Built in')).toBeTruthy();
    expect(within(screen.getByRole('listitem', { name: 'Local' })).queryByRole('button', { name: /More actions/ })).toBeNull();
  });

  it('keeps a machine’s actions in its ⋯ menu, Remove last and marked as danger', async () => {
    mocks.list.mockResolvedValue([desktop]);
    render(<ConnectionsPane projects={[]} />);
    const machine = await screen.findByRole('listitem', { name: desktop.name });
    await within(machine).findByRole('button', { name: '0 workspaces' });
    expect(within(machine).queryByRole('button', { name: 'Refresh workspaces' })).toBeNull();
    const more = within(machine).getByRole('button', { name: 'More actions for Build box' });
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByRole('menu', { name: 'Build box actions' });
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Refresh workspaces', 'Edit', 'Remove']);
    expect(within(menu).getByRole('menuitem', { name: 'Remove' }).getAttribute('data-danger')).toBe('true');
    // Refresh reads the machine again.
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Refresh workspaces' }));
    expect(screen.queryByRole('menu')).toBeNull();
    await vi.waitFor(() => expect(mocks.workspaces).toHaveBeenCalledTimes(2));
    // Edit opens the connection's form.
    await within(machine).findByRole('button', { name: '0 workspaces' });
    pick(desktop.name, 'Edit');
    expect((screen.getByLabelText('SSH host') as HTMLInputElement).value).toBe('build+');
  });

  it('puts Connect remote and Manual setup side by side as bordered buttons', async () => {
    render(<ConnectionsPane projects={[]} />);
    await screen.findByText('Local');
    const connect = screen.getByRole('button', { name: 'Connect remote' });
    const manual = screen.getByRole('button', { name: 'Manual setup' });
    expect(connect.className).toContain('ui-btn--primary');
    expect(manual.className).toBe('ui-btn');
    expect(connect.parentElement).toBe(manual.parentElement);
  });

  it('keeps matching raw IDs on Local and other hosts separate when enabling and opening a workspace', async () => {
    mocks.list.mockResolvedValue([desktop, other]);
    mocks.workspaces.mockImplementation(async id => [{
      id: 'same', name: id === desktop.id ? 'Build box shared workspace' : 'Other host shared workspace',
    }]);
    const open = vi.fn();
    const projects = [project('same'), project('same', other.id)];
    const { rerender } = render(<ConnectionsPane projects={projects} onOpenWorkspace={open} />);
    for (const summary of await screen.findAllByText('1 workspace')) fireEvent.click(summary);
    const desktopList = await screen.findByRole('list', { name: 'Workspaces on Build box' });
    const otherList = await screen.findByRole('list', { name: 'Workspaces on Other machine' });
    expect(within(desktopList).getByText('Build box shared workspace')).toBeTruthy();
    expect(within(desktopList).queryByRole('button', { name: 'Build box shared workspace' })).toBeNull();
    fireEvent.click(within(otherList).getByRole('button', { name: 'Other host shared workspace' }));
    expect(open).toHaveBeenCalledExactlyOnceWith(backendEntityId(other.id, 'same'));

    rerender(<ConnectionsPane projects={[...projects, project('same', desktop.id)]} onOpenWorkspace={open} />);
    fireEvent.click(within(desktopList).getByRole('button', { name: 'Build box shared workspace' }));
    expect(open).toHaveBeenLastCalledWith(backendEntityId(desktop.id, 'same'));
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('clears old inventory while refreshing and after failure, and reflects remote rename and deletion', async () => {
    mocks.list.mockResolvedValue([desktop]);
    mocks.workspaces.mockResolvedValueOnce([{ id: 'one', name: 'Old name' }, { id: 'two', name: 'Removed remotely' }]);
    render(<ConnectionsPane projects={[project('stale-local', desktop.id)]} />);
    await screen.findByText('Old name');
    const pending = deferred<Array<{ id: string; name: string }>>();
    mocks.workspaces.mockReturnValueOnce(pending.promise);
    pick(desktop.name, 'Refresh workspaces');
    expect(screen.queryByText('Old name')).toBeNull();
    expect(screen.queryByText('2 workspaces')).toBeNull();
    expect(screen.getByText('Reading workspaces…')).toBeTruthy();
    await act(async () => pending.resolve([{ id: 'one', name: 'New name' }]));
    expect(await screen.findByText('New name')).toBeTruthy();
    expect(screen.getByText('1 workspace')).toBeTruthy();
    expect(screen.queryByText('Removed remotely')).toBeNull();
    mocks.workspaces.mockRejectedValueOnce(new Error('Remote backend unavailable'));
    pick(desktop.name, 'Refresh workspaces');
    expect(await screen.findByText('Can’t reach Build box')).toBeTruthy();
    expect(screen.queryByText('New name')).toBeNull();
    expect(screen.queryByText('1 workspace')).toBeNull();
    expect(screen.queryByText('0 workspaces')).toBeNull();
  });

  it('cancels the old target inventory when a saved connection is edited', async () => {
    mocks.list.mockResolvedValueOnce([desktop]).mockResolvedValue([{ ...desktop, sshHost: 'replacement', updatedAt: 2 }]);
    const pending = deferred<Array<{ id: string; name: string }>>();
    mocks.workspaces.mockReturnValueOnce(pending.promise).mockResolvedValueOnce([{ id: 'new', name: 'New host workspace' }]);
    render(<ConnectionsPane projects={[]} />);
    await screen.findByText('Reading workspaces…');
    expect(screen.getByText('Connecting')).toBeTruthy();
    await vi.waitFor(() => expect(mocks.workspaces).toHaveBeenCalledWith(desktop.id, expect.any(AbortSignal)));
    const signal = mocks.workspaces.mock.calls[0][1] as AbortSignal;
    pick(desktop.name, 'Edit');
    expect(screen.getByRole('region', { name: 'Edit connection' }).closest('li')?.getAttribute('aria-label')).toBe(desktop.name);
    fireEvent.change(screen.getByLabelText('SSH host'), { target: { value: 'replacement' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('New host workspace');
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve([{ id: 'old', name: 'Old host workspace' }]));
    expect(screen.queryByText('Old host workspace')).toBeNull();
  });

  it('rechecks removal against remote membership including Trash, rather than local projects', async () => {
    mocks.list.mockResolvedValue([desktop]);
    mocks.workspaces.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: 'active', name: 'Created remotely' }, { id: 'trashed', name: 'Remote Trash', deletedAt: 1 },
    ]);
    render(<ConnectionsPane projects={[]} />);
    await screen.findByText('0 workspaces');
    pick(desktop.name, 'Remove');
    expect(await screen.findByText('2 workspaces still use this connection.')).toBeTruthy();
    expect(screen.queryByText('Remote Trash')).toBeNull();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.workspaces).toHaveBeenCalledTimes(2);
  });

  it('does not block removal using stale local membership once the remote confirms it is empty', async () => {
    mocks.list.mockResolvedValueOnce([desktop]).mockResolvedValue([]);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<ConnectionsPane projects={[project('stale-local', desktop.id)]} />);
    await screen.findByText('0 workspaces');
    pick(desktop.name, 'Remove');
    await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledWith(desktop.id));
    expect(mocks.workspaces).toHaveBeenCalledTimes(2);
  });

  it('creates an SSH tunnel connection with numeric ports', async () => {
    render(<ConnectionsPane projects={[]} />);
    await screen.findByText('Local');
    fireEvent.click(screen.getByRole('button', { name: /Manual setup/i }));
    expect((screen.getByLabelText('Connection transport') as HTMLSelectElement).value).toBe('ssh');
    fireEvent.change(screen.getByPlaceholderText('build-server'), { target: { value: 'SSH Build' } });
    fireEvent.change(screen.getByLabelText('SSH host'), { target: { value: 'build-server-box' } });
    fireEvent.change(screen.getByLabelText('SSH user'), { target: { value: 'builder' } });
    fireEvent.change(screen.getByLabelText('SSH port'), { target: { value: '2222' } });
    fireEvent.change(screen.getByLabelText('Remote Michi port'), { target: { value: '4649' } });
    fireEvent.change(screen.getByPlaceholderText('MICHI_REMOTE_TOKEN'), { target: { value: 'secret-remote-token' } });
    fireEvent.click(screen.getByRole('button', { name: /test connection/i }));

    await vi.waitFor(() => expect(mocks.test).toHaveBeenCalledWith({
      id: undefined,
      name: 'SSH Build',
      transport: 'ssh',
      sshHost: 'build-server-box',
      sshUser: 'builder',
      sshPort: 2222,
      remotePort: 4649,
      token: 'secret-remote-token',
    }));
    expect(await screen.findByText(/Connected to Michi backend/)).toBeTruthy();
  });
  it('keeps quick connect and manual editing mutually exclusive', async () => {
    mocks.list.mockResolvedValue([{
      id: 'ssh-1', name: 'Remote Linux', transport: 'ssh', sshHost: 'build+',
      hasToken: true, createdAt: 1, updatedAt: 1,
    }]);
    render(<ConnectionsPane projects={[]} />);
    await screen.findByText('Remote Linux');
    await screen.findByText('0 workspaces');
    fireEvent.click(screen.getByRole('button', { name: 'Connect remote' }));
    expect(screen.getByLabelText(/\S+ SSH host$/)).toBeTruthy();
    pick('Remote Linux', 'Edit');
    expect(screen.queryByLabelText(/\S+ SSH host$/)).toBeNull();
    expect((screen.getByLabelText('SSH host') as HTMLInputElement).value).toBe('build+');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Connect remote' })).toBeTruthy();
  });

  it('says in one sentence that a machine is unreachable and why, with Retry, Edit and a log without terminal codes', async () => {
    mocks.list.mockResolvedValue([desktop]);
    // The escape character is already gone from these codes, as in the logs people saw.
    mocks.workspaces.mockRejectedValueOnce(new Error('Could not read remote workspaces (HTTP 502): [1G[2K[31mWSSH Proxy returned an error with code 400: '
      + 'Could not resolve target host[0m\nWebSocket was closed before the connection was established'));
    render(<ConnectionsPane projects={[]} />);
    const machine = await screen.findByRole('listitem', { name: desktop.name });
    const alert = (await within(machine).findByText('Can’t reach Build box')).closest<HTMLElement>('[role="alert"]')!;
    expect(within(alert).getByText('The SSH proxy could not find the host. Check the VPN, then retry.')).toBeTruthy();
    expect(within(machine).getByText('Offline')).toBeTruthy();
    expect(machine.querySelector('.remote-machine__status')!.getAttribute('data-state')).toBe('error');
    // Retry and Edit sit with the problem; the row offers no second copy of them.
    expect(within(machine).getAllByRole('button', { name: /Retry|Refresh workspaces/ }).map((button) => button.textContent)).toEqual(['Retry']);
    expect(within(machine).getAllByRole('button', { name: 'Edit' })).toHaveLength(1);
    fireEvent.click(within(machine).getByRole('button', { name: 'More actions for Build box' }));
    expect(within(screen.getByRole('menu', { name: 'Build box actions' })).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Remove']);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    const log = within(machine).getByText('Show log').closest('details')!;
    expect(log.open).toBe(false);
    const text = log.querySelector('pre')!.textContent!;
    expect(text).toBe('Could not read remote workspaces (HTTP 502): WSSH Proxy returned an error with code 400: Could not resolve target host\n'
      + 'WebSocket was closed before the connection was established');
    // Its workspaces wait for a retry, out of sight.
    expect(machine.querySelector<HTMLElement>('.remote-machine__workspaces')!.hidden).toBe(true);
    expect(within(machine).queryByRole('button', { name: /workspaces?$/ })).toBeNull();

    mocks.workspaces.mockResolvedValueOnce([]);
    fireEvent.click(within(machine).getByRole('button', { name: 'Retry' }));
    expect(await within(machine).findByText('0 workspaces')).toBeTruthy();
    expect(within(machine).queryByText('Can’t reach Build box')).toBeNull();
    expect(within(machine).queryByText('Show log')).toBeNull();
    fireEvent.click(within(machine).getByRole('button', { name: 'More actions for Build box' }));
    expect(within(screen.getByRole('menu', { name: 'Build box actions' })).getByRole('menuitem', { name: 'Refresh workspaces' })).toBeTruthy();
  });

  it('opens a list again after a retry if it was open before the machine became unreachable', async () => {
    mocks.list.mockResolvedValue([desktop]);
    mocks.workspaces.mockResolvedValueOnce([{ id: 'one', name: 'Kept open' }]);
    render(<ConnectionsPane projects={[]} />);
    const machine = await screen.findByRole('listitem', { name: desktop.name });
    fireEvent.click(await within(machine).findByRole('button', { name: '1 workspace' }));
    expect(within(machine).getByText('Kept open')).toBeTruthy();
    mocks.workspaces.mockRejectedValueOnce(new Error('Remote backend unavailable'));
    pick(desktop.name, 'Refresh workspaces');
    await within(machine).findByText('Can’t reach Build box');
    mocks.workspaces.mockResolvedValueOnce([{ id: 'one', name: 'Kept open' }]);
    fireEvent.click(within(machine).getByRole('button', { name: 'Retry' }));
    expect(await within(machine).findByText('Kept open')).toBeTruthy();
    expect(within(machine).getByRole('button', { name: '1 workspace' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('opens the connection for editing from an unreachable machine, and names no cause it does not recognize', async () => {
    mocks.list.mockResolvedValue([desktop]);
    mocks.workspaces.mockRejectedValueOnce(new Error('Something unexpected happened'));
    render(<ConnectionsPane projects={[]} />);
    const alert = (await screen.findByText('Can’t reach Build box')).closest('[role="alert"]')!;
    // The conclusion alone: no cause it would have to guess.
    expect(alert.textContent).toBe('Can’t reach Build box');
    fireEvent.click(within(alert.closest('.remote-problem')!).getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('SSH host') as HTMLInputElement).value).toBe('build+');
  });

  describe('Sync settings', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('is a switch on each remote machine, not on Local; turning it on asks once whose settings, then syncs with that one', async () => {
      mocks.list.mockResolvedValue([desktop]);
      mocks.sync.mockResolvedValue({ ...desktop, syncSettings: true });
      render(<ConnectionsPane projects={[]} />);
      const machine = await screen.findByRole('listitem', { name: desktop.name });
      expect(within(screen.getByRole('listitem', { name: 'Local' })).queryByRole('switch')).toBeNull();
      const toggle = within(machine).getByRole('switch', { name: 'Sync settings' });
      expect(toggle.getAttribute('aria-checked')).toBe('false');

      fireEvent.click(toggle);
      const choice = within(machine).getByRole('group', { name: 'Settings to keep for Build box' });
      expect(document.activeElement).toBe(within(choice).getByRole('button', { name: 'Use this machine’s settings' }));
      // It moves once the machines have synced (ST-33), not on the press.
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      expect(mocks.sync).not.toHaveBeenCalled();

      mocks.list.mockResolvedValue([{ ...desktop, syncSettings: true }]);
      fireEvent.click(within(choice).getByRole('button', { name: 'Use Build box’s settings' }));
      await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
      expect(mocks.sync).toHaveBeenCalledWith(desktop.id, { enabled: true, source: 'remote' });
      expect(within(machine).queryByRole('group', { name: 'Settings to keep for Build box' })).toBeNull();
      expect(document.activeElement).toBe(toggle);

      mocks.sync.mockResolvedValue({ ...desktop });
      mocks.list.mockResolvedValue([desktop]);
      fireEvent.click(toggle);
      expect(within(machine).queryByRole('group')).toBeNull();
      await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
      expect(mocks.sync).toHaveBeenLastCalledWith(desktop.id, { enabled: false });
    });

    it('takes this machine’s settings when asked to, and Cancel or Escape asks nothing', async () => {
      mocks.list.mockResolvedValue([desktop]);
      mocks.sync.mockResolvedValue({ ...desktop, syncSettings: true });
      render(<ConnectionsPane projects={[]} />);
      const machine = await screen.findByRole('listitem', { name: desktop.name });
      const toggle = within(machine).getByRole('switch', { name: 'Sync settings' });
      fireEvent.click(toggle);
      fireEvent.click(within(machine).getByRole('button', { name: 'Cancel' }));
      expect(within(machine).queryByRole('group')).toBeNull();
      expect(document.activeElement).toBe(toggle);
      fireEvent.click(toggle);
      fireEvent.keyDown(within(machine).getByRole('group'), { key: 'Escape' });
      expect(within(machine).queryByRole('group')).toBeNull();
      expect(mocks.sync).not.toHaveBeenCalled();

      mocks.list.mockResolvedValue([{ ...desktop, syncSettings: true }]);
      fireEvent.click(toggle);
      fireEvent.click(within(machine).getByRole('button', { name: 'Use this machine’s settings' }));
      await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
      expect(mocks.sync).toHaveBeenCalledWith(desktop.id, { enabled: true, source: 'this' });
    });

    it('shows why it could not turn on, on the row for a moment, and stays off', async () => {
      vi.useFakeTimers();
      mocks.list.mockResolvedValue([desktop]);
      mocks.sync.mockRejectedValue(new Error('Build box runs an older Michi. Update it, then try again.'));
      render(<ConnectionsPane projects={[]} />); await act(async () => {});
      const sync = screen.getByRole('listitem', { name: desktop.name }).querySelector<HTMLElement>('.remote-machine__sync')!;
      const toggle = within(sync).getByRole('switch', { name: 'Sync settings' });
      fireEvent.click(toggle);
      fireEvent.click(within(sync).getByRole('button', { name: 'Use this machine’s settings' })); await act(async () => {});
      expect(within(sync).getByRole('alert').textContent).toBe('Build box runs an older Michi. Update it, then try again.');
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      expect(within(sync).queryByRole('group')).toBeNull();
      expect(document.activeElement).toBe(toggle);
      await act(() => vi.advanceTimersByTimeAsync(7900));
      expect(within(sync).getByRole('alert')).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(within(sync).queryByRole('alert')).toBeNull();
    });
  });

  describe('Keep Michi running after you quit', () => {
    /** The desktop bridge's background service, as Electron main answers it. */
    function service(initial: BackgroundServiceStatus) {
      let status = initial;
      const bridge = {
        chooseFolder: vi.fn(), saveMarkdown: vi.fn(),
        getBackgroundServiceStatus: vi.fn(async () => status),
        setBackgroundServiceEnabled: vi.fn(async (enabled: boolean) => { status = { ...status, enabled, running: enabled }; return status; }),
      };
      (window as unknown as { electron?: unknown }).electron = bridge;
      return bridge;
    }
    beforeEach(() => { phoneAccess.props.length = 0; });
    afterEach(() => { delete (window as unknown as { electron?: unknown }).electron; });

    it('sits on Local alone, turns on once confirmed, and tells Phone access whether this computer’s backend stops on quit', async () => {
      const bridge = service({ supported: true, enabled: false, running: false, port: null });
      mocks.list.mockResolvedValue([desktop]);
      const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
      render(<ConnectionsPane projects={[]} />);
      const local = screen.getByRole('listitem', { name: 'Local' });
      const keep = await within(local).findByRole('switch', { name: KEEP_RUNNING_LABEL });
      expect(within(await screen.findByRole('listitem', { name: 'Build box' })).queryByText(KEEP_RUNNING_LABEL)).toBeNull();
      expect(phoneAccess.props.at(-1)).toMatchObject({ localStopsOnQuit: true });
      fireEvent.click(within(local).getByRole('button', { name: 'More about this setting' }));
      expect(local.textContent).toContain('so scheduled jobs run on time, phone access stays on and Michi can notify you.');

      fireEvent.click(keep);
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      expect(bridge.setBackgroundServiceEnabled).not.toHaveBeenCalled();
      fireEvent.click(keep);
      await vi.waitFor(() => expect(bridge.setBackgroundServiceEnabled).toHaveBeenCalledWith(true));
      expect(confirm.mock.calls[1]![0]).toContain('Michi can still notify you');
      await vi.waitFor(() => expect(within(local).getByRole('switch', { name: KEEP_RUNNING_LABEL }).getAttribute('aria-checked')).toBe('true'));
      expect(phoneAccess.props.at(-1)).toMatchObject({ localStopsOnQuit: false });
    });

    it('is left out without the desktop app and on a phone', async () => {
      const view = render(<ConnectionsPane projects={[]} />);
      expect(await screen.findByText('Local')).toBeTruthy();
      expect(screen.queryByText(KEEP_RUNNING_LABEL)).toBeNull();
      expect(phoneAccess.props.at(-1)).toMatchObject({ localStopsOnQuit: false });
      view.unmount();
      const bridge = service({ supported: true, enabled: false, running: false, port: null });
      render(<SettingsLayoutContext.Provider value="phone"><ConnectionsPane projects={[]} /></SettingsLayoutContext.Provider>);
      expect(await screen.findByText('Local')).toBeTruthy();
      await vi.waitFor(() => expect(bridge.getBackgroundServiceStatus).toHaveBeenCalled());
      expect(screen.queryByText(KEEP_RUNNING_LABEL)).toBeNull();
      expect(phoneAccess.props.at(-1)).toMatchObject({ localStopsOnQuit: false });
    });
  });
});
