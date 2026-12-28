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

it('keeps Workflows off until Agent Runs is on, then saves it through the backend pref', async () => {
  const { rerender } = render(<ExperimentalPane />);
  const workflows = screen.getByRole('switch', { name: 'Workflows' }) as HTMLButtonElement;
  expect(workflows.disabled).toBe(true);
  expect(screen.getByText('Needs Agent Runs')).toBeTruthy();

  state.prefs = { ...DEFAULT_PREFS, enableAgentRuns: true };
  state.saveUiOnlyServerPref.mockResolvedValue('saved');
  rerender(<ExperimentalPane />);
  expect(workflows.disabled).toBe(false);
  expect(screen.queryByText('Needs Agent Runs')).toBeNull();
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

it('saves Claude Code Mode as a setting only the Michi app may change', async () => {
  state.saveUiOnlyServerPref.mockResolvedValue('saved');
  render(<ExperimentalPane />);
  const codeMode = screen.getByRole('switch', { name: 'Claude Code Mode' });
  expect(codeMode.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(codeMode);
  expect(state.saveUiOnlyServerPref).toHaveBeenCalledWith('claudeCodeMode', true);
  expect(state.saveServerPref).not.toHaveBeenCalled();
  await waitFor(() => expect(state.refreshAgentStatus).toHaveBeenCalledTimes(1));
});

it('turns Bots on as a setting only the Michi app may change, showing the switch busy until it is saved', async () => {
  let saved: (write: 'saved') => void = () => {};
  state.saveUiOnlyServerPref.mockReturnValue(new Promise((resolve) => { saved = resolve; }));
  render(<ExperimentalPane />);
  const bots = screen.getByRole('switch', { name: 'Bots' });
  expect(bots.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(bots);
  expect(state.saveUiOnlyServerPref).toHaveBeenCalledWith('enableBotMode', true);
  expect(state.saveServerPref).not.toHaveBeenCalled();
  await waitFor(() => expect(bots.getAttribute('aria-disabled')).toBe('true'));
  // A second press while the save is on its way starts no second save.
  fireEvent.click(bots);
  expect(state.saveUiOnlyServerPref).toHaveBeenCalledTimes(1);
  saved('saved');
  await waitFor(() => expect(bots.hasAttribute('aria-disabled')).toBe(false));
  expect(state.refreshAgentStatus).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('says why Bots could not be saved, under its own row, and saves again on Retry', async () => {
  state.prefs = { ...DEFAULT_PREFS, enableBotMode: true };
  state.saveUiOnlyServerPref.mockResolvedValueOnce('failed').mockResolvedValueOnce('refused').mockResolvedValueOnce('saved');
  render(<ExperimentalPane />);
  const bots = screen.getByRole('switch', { name: 'Bots' });
  expect(bots.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(bots);
  expect((await screen.findByRole('alert')).textContent).toContain('Could not save.');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Only the Michi app can change this.'));
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(state.saveUiOnlyServerPref.mock.calls).toEqual([['enableBotMode', false], ['enableBotMode', false], ['enableBotMode', false]]);
});


it('keeps workflow approval off by default and disabled until Workflows is on, saving with the UI token', async () => {
  state.saveUiOnlyServerPref.mockResolvedValue('saved');
  const { rerender } = render(<ExperimentalPane />);
  const approval = screen.getByRole('switch', { name: 'Workflows need approval' });
  expect(approval.getAttribute('aria-checked')).toBe('false');
  expect(approval).toHaveProperty('disabled', true);
  state.prefs = { ...DEFAULT_PREFS, enableAgentRuns: true, enableScriptWorkflows: true };
  rerender(<ExperimentalPane />);
  expect(approval).toHaveProperty('disabled', false);
  expect(screen.getByText('Each workflow waits for Start, except trusted recipes')).toBeTruthy();
  fireEvent.click(approval);
  expect(state.saveUiOnlyServerPref).toHaveBeenCalledWith('workflowsNeedApproval', true);
  expect(state.saveServerPref).not.toHaveBeenCalled();
  await waitFor(() => expect(state.refreshAgentStatus).toHaveBeenCalledTimes(1));
});
