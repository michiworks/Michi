import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { normalizeAgentStatus } from 'michi-shared';
import { CATALOG_MAX_AGE_MS } from '../services/catalogRequestCache';
import { fetchRuntimeCatalog } from '../services/api/agentRuntime';
import { SelectionBranchModel } from './SelectionBranchModel';
import type { ComposerModelPickerProps } from './terminal/ComposerModelPicker';

const picker = vi.hoisted(() => ({ props: null as unknown }));
vi.mock('./terminal/ComposerModelPicker', () => ({ ModelIcon: () => null,
  ComposerModelPicker: (props: unknown) => { picker.props = props; return null; } }));

it('switches to a runtime whose models this window holds without waiting for their refresh', async () => {
  const agentStatus = normalizeAgentStatus({ runtime: 'codex', label: 'Codex', capabilities: { models: true } });
  const answer = () => new Response(JSON.stringify({ models: [{ id: 'held-model' }], providers: [], capabilities: agentStatus.capabilities }));
  const fetch = vi.fn(async (): Promise<Response> => answer());
  vi.stubGlobal('fetch', fetch);
  await fetchRuntimeCatalog('claude', undefined, { connectionId: 'local' });
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + CATALOG_MAX_AGE_MS);
  fetch.mockReturnValue(new Promise(() => {}));
  const onChange = vi.fn();
  render(<SelectionBranchModel onChange={onChange} source={{ agentStatus, connectionId: 'local',
    binding: { runtime: 'codex', provider: undefined, model: 'm', reasoning: undefined, source: 'node' } }} />);
  fireEvent.click(screen.getByRole('button'));
  await act(async () => {
    void (picker.props as ComposerModelPickerProps).onSwitchRuntime('claude');
    await Promise.resolve();
  });
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ runtimeId: 'claude', modelId: 'held-model' }));
});
