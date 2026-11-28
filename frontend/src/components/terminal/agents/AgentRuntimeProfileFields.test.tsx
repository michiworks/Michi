import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import AgentRuntimeProfileFields, { catalogKey, type RuntimeFieldCatalog, type RuntimeProfileDraft } from './AgentRuntimeProfileFields';

const emptyRuntimeProfileDraft = (): RuntimeProfileDraft => ({
  runtimeId: '', providerId: '', modelId: '', reasoning: '', serviceTier: '', modeId: '',
});

const catalog: RuntimeFieldCatalog = {
  runtimes: [{ id: 'claude', label: 'Claude', available: true }, { id: 'crew', label: 'Kiro Crew', available: false }],
  providersFor: {}, modelsFor: {}, request: vi.fn(),
};

describe('Agent runtime choices', () => {
  it('hides unavailable choices while preserving a saved binding', () => {
    const value = { ...emptyRuntimeProfileDraft(), runtimeId: 'crew' };
    const onChange = vi.fn();
    render(<AgentRuntimeProfileFields value={value} onChange={onChange} catalog={catalog} />);
    const picker = screen.getByRole('combobox', { name: 'runtime runtime' });
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['choose runtime…', 'Claude']);
    expect((picker as HTMLSelectElement).value).toBe('crew');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('offers the speed tiers the model lists, and says a saved one it lacks runs at standard', () => {
    const tiers: RuntimeFieldCatalog = { ...catalog, runtimes: [{ id: 'codex', label: 'Codex', available: true }],
      modelsFor: { [catalogKey('codex', '')]: [{ id: 'sol', serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] }, { id: 'plain' }] } };
    const onChange = vi.fn();
    const { rerender } = render(<AgentRuntimeProfileFields value={{ ...emptyRuntimeProfileDraft(), runtimeId: 'codex', modelId: 'sol' }} onChange={onChange} catalog={tiers} />);
    const speed = screen.getByRole('combobox', { name: 'runtime speed' });
    expect(within(speed).getAllByRole('option').map((option) => option.textContent)).toEqual(['Standard', 'Ultrafast']);
    fireEvent.change(speed, { target: { value: 'ultrafast' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ serviceTier: 'ultrafast' }));
    rerender(<AgentRuntimeProfileFields value={{ ...emptyRuntimeProfileDraft(), runtimeId: 'codex', modelId: 'plain', serviceTier: 'ultrafast' }} onChange={onChange} catalog={tiers} />);
    expect(screen.getByRole('status').textContent).toBe('The selected model does not offer Ultrafast; runs use standard speed.');
    expect(within(screen.getByRole('combobox', { name: 'runtime speed' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['Standard', 'Ultrafast (unavailable)']);
    // Models not loaded yet: the saved tier stays as saved, not unavailable.
    rerender(<AgentRuntimeProfileFields value={{ ...emptyRuntimeProfileDraft(), runtimeId: 'codex', modelId: 'sol', serviceTier: 'ultrafast' }} onChange={onChange} catalog={{ ...tiers, modelsFor: {} }} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect((screen.getByRole('combobox', { name: 'runtime speed' }) as HTMLSelectElement).value).toBe('ultrafast');
    rerender(<AgentRuntimeProfileFields value={{ ...emptyRuntimeProfileDraft(), runtimeId: 'codex', modelId: 'plain' }} onChange={onChange} catalog={tiers} />);
    expect(screen.queryByRole('combobox', { name: 'runtime speed' })).toBeNull();
  });

  it('keeps an empty known catalog as a picker instead of offering arbitrary runtime input', () => {
    render(<AgentRuntimeProfileFields value={emptyRuntimeProfileDraft()} onChange={vi.fn()} catalog={{ ...catalog, runtimes: [] }} />);
    expect(screen.getByRole('combobox', { name: 'runtime runtime' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'runtime runtime' })).toBeNull();
  });
});

describe('AgentRuntimeProfileFields — dropdowns from the runtime catalog', () => {
  const catalog: RuntimeFieldCatalog = {
    runtimes: [
      { id: 'pi', label: 'Pi', available: true, requiresApiKey: true },
      { id: 'claude', label: 'Claude', available: true },
    ],
    providersFor: { pi: [{ id: 'anthropic', label: 'Anthropic', keyLabel: 'key', envVars: [], defaultModel: 'opus', supportsReasoning: true, hasKey: true }] },
    modelsFor: { [catalogKey('pi', 'anthropic')]: [{ id: 'opus-4-5', label: 'Opus 4.5' }] },
    request: vi.fn(),
  };

  it('offers runtimes, providers, and models as selects when the catalog is loaded', () => {
    const onChange = vi.fn();
    render(<AgentRuntimeProfileFields catalog={catalog} onChange={onChange}
      value={{ ...emptyRuntimeProfileDraft(), runtimeId: 'pi', providerId: 'anthropic' }} />);
    const runtime = screen.getByLabelText('runtime runtime') as HTMLSelectElement;
    expect(runtime.tagName).toBe('SELECT');
    expect([...runtime.options].map((option) => option.value)).toContain('claude');
    fireEvent.change(screen.getByLabelText('runtime provider'), { target: { value: 'anthropic' } });
    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({ providerId: 'anthropic', modelId: '' });
    const model = screen.getByLabelText('runtime model') as HTMLSelectElement;
    expect([...model.options].map((option) => option.value)).toContain('opus-4-5');
    // Switching runtime resets dependent provider/model selections.
    fireEvent.change(runtime, { target: { value: 'claude' } });
    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({ runtimeId: 'claude', providerId: '', modelId: '' });
    expect(catalog.request).toHaveBeenCalledWith('pi', 'anthropic');
  });
});

it('uses model reasoning capabilities and clears runtime dependencies for the actual form controls', () => {
  const onChange = vi.fn();
  const catalog: RuntimeFieldCatalog = {
    runtimes: [{ id: 'pi', label: 'Pi', available: true }, { id: 'codex', label: 'Codex', available: true }],
    providersFor: {},
    modelsFor: { [catalogKey('pi', '')]: [{ id: 'model', supportedReasoningLevels: ['high'] }] },
    capabilitiesFor: { pi: { nativeResume: false, models: true, modes: false, permissions: false, providerModels: true, reasoning: true, supportedReasoningLevels: ['low', 'high'], apiKeys: true, warmSessions: false, saveContext: false, spawnBranches: false } },
    request: vi.fn(),
  };
  render(<AgentRuntimeProfileFields catalog={catalog} onChange={onChange} value={{ runtimeId: 'pi', providerId: '', modelId: 'model', reasoning: 'high', serviceTier: '', modeId: 'plan' }} />);
  const reasoning = screen.getByLabelText('runtime reasoning') as HTMLSelectElement;
  expect([...reasoning.options].map((option) => option.value)).toEqual(['', 'high']);
  fireEvent.change(screen.getByLabelText('runtime runtime'), { target: { value: 'codex' } });
  expect(onChange).toHaveBeenLastCalledWith({ runtimeId: 'codex', providerId: '', modelId: '', reasoning: '', serviceTier: '', modeId: '' });
});
