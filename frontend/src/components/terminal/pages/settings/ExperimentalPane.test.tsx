import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_PREFS } from '../../../../state/prefs';
import { ExperimentalPane } from './ExperimentalPane';

const state = vi.hoisted(() => ({
  prefs: {} as Record<string, unknown>,
  saveServerPref: vi.fn(),
  saveUiOnlyServerPref: vi.fn(),
  setPref: vi.fn(),
  refreshAgentStatus: vi.fn(),
  agentStatus: null as unknown,
}));
vi.mock('../../../../state/prefs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../state/prefs')>(),
  usePrefs: () => ({ prefs: state.prefs, setPref: state.setPref, saveServerPref: state.saveServerPref, saveUiOnlyServerPref: state.saveUiOnlyServerPref }),
}));
const invalidateUnifiedPages = vi.hoisted(() => vi.fn());
vi.mock('../../../../state/unifiedPages', () => ({ invalidateUnifiedPages }));
const refusal = vi.hoisted(() => ({ uiOnlyRefusalMessage: vi.fn(() => 'Only the Michi app can change this. Open Michi on the computer that runs this backend.') }));
vi.mock('./uiOnlyRefusal', () => refusal);
vi.mock('../../../../state/chatStore', () => ({
  useChatStore: () => ({ agentStatus: state.agentStatus, refreshAgentStatus: state.refreshAgentStatus }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  state.prefs = { ...DEFAULT_PREFS };
  state.agentStatus = null;
});

it('turns Agent Runs on through the backend pref, then refreshes the status that shows its entry points', async () => {
  state.saveServerPref.mockResolvedValue(true);
  render(<ExperimentalPane />);
  const runs = screen.getByRole('switch', { name: 'Agent Runs' });
  expect(runs.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(runs);
  expect(state.saveServerPref).toHaveBeenCalledWith('enableAgentRuns', true);
  await waitFor(() => expect(state.refreshAgentStatus).toHaveBeenCalledTimes(1));
});

it('turns unified pages on through the backend pref, then asks the backends again what they support', async () => {
  state.saveServerPref.mockResolvedValue(true);
  render(<ExperimentalPane />);
  const pages = screen.getByRole('switch', { name: 'Unified pages' });
  expect(pages.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(pages);
  expect(state.saveServerPref).toHaveBeenCalledWith('enableUnifiedPages', true);
  await waitFor(() => expect(invalidateUnifiedPages).toHaveBeenCalledTimes(1));
});

it('keeps what the backends support when the unified pages switch could not be saved', async () => {
  state.saveServerPref.mockResolvedValue(false);
  state.prefs = { ...DEFAULT_PREFS, enableUnifiedPages: true };
  render(<ExperimentalPane />);
  const pages = screen.getByRole('switch', { name: 'Unified pages' });
  expect(pages.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(pages);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(invalidateUnifiedPages).not.toHaveBeenCalled();
});

it('turns Digest on and off, a setting of this device moved here from Appearance', () => {
  render(<ExperimentalPane />);
  const digest = screen.getByRole('switch', { name: 'Digest' });
  expect(digest.getAttribute('aria-checked')).toBe(String(DEFAULT_PREFS.digestEnabled));
  fireEvent.click(digest);
  expect(state.setPref).toHaveBeenCalledWith('digestEnabled', !DEFAULT_PREFS.digestEnabled);
  expect(state.saveServerPref).not.toHaveBeenCalled();
});

it('keeps Workflows off until Agent Runs is on, then saves it through the backend pref', async () => {
  const { rerender } = render(<ExperimentalPane />);
  const workflows = screen.getByRole('switch', { name: 'Workflows' }) as HTMLButtonElement;
  expect(workflows.disabled).toBe(true);
  expect(screen.getByText('Needs Agent Runs.')).toBeTruthy();

  state.prefs = { ...DEFAULT_PREFS, enableAgentRuns: true };
  state.saveUiOnlyServerPref.mockResolvedValue('saved');
  rerender(<ExperimentalPane />);
  expect(workflows.disabled).toBe(false);
  expect(screen.queryByText('Needs Agent Runs.')).toBeNull();
  fireEvent.click(workflows);
  expect(state.saveUiOnlyServerPref).toHaveBeenCalledWith('enableScriptWorkflows', true);
  await waitFor(() => expect(state.refreshAgentStatus).toHaveBeenCalledTimes(1));
  expect(state.saveServerPref).not.toHaveBeenCalled();
});

it('keeps the saved workflow preference while Agent Runs is off', () => {
  state.prefs = { ...DEFAULT_PREFS, enableScriptWorkflows: true };
  render(<ExperimentalPane />);
  expect(screen.getByRole('switch', { name: 'Workflows' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('switch', { name: 'Workflows' }).getAttribute('aria-checked')).toBe('false');
});

it('says why the backend refused Workflows as not the Michi app’s, and a failed save as before', async () => {
  state.prefs = { ...DEFAULT_PREFS, enableAgentRuns: true };
  state.saveUiOnlyServerPref.mockResolvedValueOnce('refused').mockResolvedValueOnce('failed');
  render(<ExperimentalPane />);
  fireEvent.click(screen.getByRole('switch', { name: 'Workflows' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Only the Michi app can change this. Open Michi on the computer that runs this backend.');
  fireEvent.click(screen.getByRole('switch', { name: 'Workflows' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Could not save.'));
  expect(refusal.uiOnlyRefusalMessage).toHaveBeenCalledTimes(1);
  expect(state.refreshAgentStatus).not.toHaveBeenCalled();
});
