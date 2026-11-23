import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_PREFS } from '../../../../state/prefs';
import { ExperimentalPane } from './ExperimentalPane';

const state = vi.hoisted(() => ({
  prefs: {} as Record<string, unknown>,
  saveServerPref: vi.fn(),
  setPref: vi.fn(),
  refreshAgentStatus: vi.fn(),
  agentStatus: null as unknown,
}));
vi.mock('../../../../state/prefs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../state/prefs')>(),
  usePrefs: () => ({ prefs: state.prefs, setPref: state.setPref, saveServerPref: state.saveServerPref }),
}));
const invalidateUnifiedPages = vi.hoisted(() => vi.fn());
vi.mock('../../../../state/unifiedPages', () => ({ invalidateUnifiedPages }));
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
