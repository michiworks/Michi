import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_PREFS } from '../../../../state/prefs';
import { backendApiBase, LOCAL_BACKEND_CONNECTION, setKnownBackendConnections, type BackendConnectionSummary } from '../../../../config/backendConnections';
import { UserInstructionsRow } from './UserInstructionsSection';

const state = vi.hoisted(() => ({
  prefs: {} as Record<string, unknown>,
  saveServerPref: vi.fn(),
  savePrefsOn: vi.fn(),
}));
vi.mock('../../../../state/prefs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../state/prefs')>(),
  usePrefs: () => ({ prefs: state.prefs, saveServerPref: state.saveServerPref }),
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
  state.saveServerPref.mockResolvedValue(true);
  state.savePrefsOn.mockResolvedValue(true);
  render(<UserInstructionsRow />);
  expect(screen.getByText('None')).toBeTruthy();
  edit('  Reply in Chinese.\n');
  await waitFor(() => expect(state.savePrefsOn).toHaveBeenCalledTimes(2));
  expect(state.saveServerPref).toHaveBeenCalledWith('userInstructions', 'Reply in Chinese.');
  expect(state.savePrefsOn).toHaveBeenCalledWith(backendApiBase('dev'), { userInstructions: 'Reply in Chinese.' });
  expect(state.savePrefsOn).toHaveBeenCalledWith(backendApiBase('lab'), { userInstructions: 'Reply in Chinese.' });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('names the machines that did not take it, and stops when this machine did not', async () => {
  state.saveServerPref.mockResolvedValue(true);
  state.savePrefsOn.mockImplementation(async (apiBase: string) => apiBase !== backendApiBase('lab'));
  const { unmount } = render(<UserInstructionsRow />);
  edit('Be brief.');
  expect((await screen.findByRole('alert')).textContent).toBe('Saved on this machine, not on Lab box. Save again once it’s reachable.');
  unmount();

  vi.clearAllMocks();
  state.saveServerPref.mockResolvedValue(false);
  render(<UserInstructionsRow />);
  edit('Be brief.');
  expect((await screen.findByRole('alert')).textContent).toBe('Couldn’t save your instructions.');
  expect(state.savePrefsOn).not.toHaveBeenCalled();
});
