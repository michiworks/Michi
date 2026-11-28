import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_PREFS } from '../../../../state/prefs';
import { backendApiBase, LOCAL_BACKEND_CONNECTION, setKnownBackendConnections, type BackendConnectionSummary } from '../../../../config/backendConnections';
import { UserInstructionsRow } from './UserInstructionsSection';

const state = vi.hoisted(() => ({
  prefs: {} as Record<string, unknown>,
  saveServerText: vi.fn(),
  savePrefsOn: vi.fn(),
}));
vi.mock('../../../../state/prefs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../state/prefs')>(),
  usePrefs: () => ({ prefs: state.prefs, saveServerText: state.saveServerText }),
}));
vi.mock('../../../../services/api/prefs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../services/api/prefs')>(),
  savePrefsOn: state.savePrefsOn,
}));

const remote = (id: string, name: string): BackendConnectionSummary => ({
  id, name, transport: 'ssh', hasToken: true, createdAt: 1, updatedAt: 1,
});

beforeEach(() => {
  vi.clearAllMocks();
  state.prefs = { ...DEFAULT_PREFS };
  setKnownBackendConnections([LOCAL_BACKEND_CONNECTION, remote('dev', 'Dev desktop'), remote('lab', 'Lab box')]);
});

const edit = (text: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Edit your instructions' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Your instructions' }), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
};

it('saves the trimmed text on this machine, then on every connected one', async () => {
  state.saveServerText.mockResolvedValue('saved');
  state.savePrefsOn.mockResolvedValue(true);
  render(<UserInstructionsRow />);
  expect(screen.getByText('None')).toBeTruthy();
  edit('  Reply in Chinese.\n');
  await waitFor(() => expect(state.savePrefsOn).toHaveBeenCalledTimes(2));
  expect(state.saveServerText).toHaveBeenCalledWith('userInstructions', 'Reply in Chinese.');
  expect(state.savePrefsOn).toHaveBeenCalledWith(backendApiBase('dev'), { userInstructions: 'Reply in Chinese.' });
  expect(state.savePrefsOn).toHaveBeenCalledWith(backendApiBase('lab'), { userInstructions: 'Reply in Chinese.' });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('leaves a machine that syncs settings to the sync', async () => {
  setKnownBackendConnections([LOCAL_BACKEND_CONNECTION, { ...remote('dev', 'Dev desktop'), syncSettings: true }, remote('lab', 'Lab box')]);
  state.saveServerText.mockResolvedValue('saved');
  state.savePrefsOn.mockResolvedValue(true);
  render(<UserInstructionsRow />);
  edit('Be brief.');
  await waitFor(() => expect(state.savePrefsOn).toHaveBeenCalledTimes(1));
  expect(state.savePrefsOn).toHaveBeenCalledWith(backendApiBase('lab'), { userInstructions: 'Be brief.' });
  expect(state.savePrefsOn).not.toHaveBeenCalledWith(backendApiBase('dev'), expect.anything());
  expect(screen.queryByRole('alert')).toBeNull();
});

it('names the machines that did not take it, and stops when this machine did not', async () => {
  state.saveServerText.mockResolvedValue('saved');
  state.savePrefsOn.mockImplementation(async (apiBase: string) => apiBase !== backendApiBase('lab'));
  const { unmount } = render(<UserInstructionsRow />);
  edit('Be brief.');
  expect((await screen.findByRole('alert')).textContent).toBe('Saved on this machine, not on Lab box. Save again once it’s reachable.');
  unmount();

  vi.clearAllMocks();
  state.saveServerText.mockResolvedValue('failed');
  render(<UserInstructionsRow />);
  edit('Be brief.');
  expect((await screen.findByRole('alert')).textContent).toBe('Couldn’t save your instructions.');
  expect(state.savePrefsOn).not.toHaveBeenCalled();
});

it('saves nothing further when this machine held instructions written elsewhere: the editor shows them', async () => {
  state.saveServerText.mockResolvedValue('changed');
  render(<UserInstructionsRow />);
  edit('Be brief.');
  await waitFor(() => expect(state.saveServerText).toHaveBeenCalledWith('userInstructions', 'Be brief.'));
  expect(state.savePrefsOn).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();
  expect((screen.getByRole('textbox', { name: 'Your instructions' }) as HTMLTextAreaElement).value).toBe('Be brief.');
});
