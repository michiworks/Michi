import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_PREFS } from '../../../../state/prefs';
import { ClaudeSubagentSection } from './ClaudeSubagentSection';

const state = vi.hoisted(() => ({
  prefs: {} as Record<string, unknown>,
  setPref: vi.fn(),
  models: [] as Array<{ id: string; label?: string }>,
}));
vi.mock('../../../../state/prefs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../state/prefs')>(),
  usePrefs: () => ({ prefs: state.prefs, setPref: state.setPref }),
}));
vi.mock('../../../../hooks/useAgentModelCatalog', () => ({
  useAgentModelCatalog: () => ({ models: state.models, loading: false }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  state.prefs = { ...DEFAULT_PREFS };
  state.models = [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }];
});

it("offers Claude's models and efforts, defaulting to the chat's, and saves a choice", () => {
  render(<ClaudeSubagentSection />);
  const model = screen.getByLabelText('Model') as HTMLSelectElement;
  const effort = screen.getByLabelText('Effort') as HTMLSelectElement;
  expect(model.value).toBe('');
  expect([...model.options].map((o) => o.text)).toEqual(['Same as chat', 'Opus 5.5', 'Sonnet 5.5']);
  expect([...effort.options].map((o) => o.value)).toEqual(['', 'low', 'medium', 'high', 'xhigh', 'max']);
  fireEvent.change(model, { target: { value: 'claude-sonnet-5-5' } });
  fireEvent.change(effort, { target: { value: 'xhigh' } });
  expect(state.setPref).toHaveBeenCalledWith('claudeSubagentModel', 'claude-sonnet-5-5');
  expect(state.setPref).toHaveBeenCalledWith('claudeSubagentEffort', 'xhigh');
});

it('keeps showing a saved model the catalog no longer lists', () => {
  state.prefs = { ...DEFAULT_PREFS, claudeSubagentModel: 'claude-haiku-5-5' };
  render(<ClaudeSubagentSection />);
  expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('claude-haiku-5-5');
});
