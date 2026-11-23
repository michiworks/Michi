import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import AgentRuntimeProfileFields, { catalogKey, emptyRuntimeProfileDraft, type RuntimeFieldCatalog } from './AgentRuntimeProfileFields';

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
    expect(within(speed).getAllByRole('option').map((option) => option.textContent)).toEqual(['standard', 'Ultrafast']);
    fireEvent.change(speed, { target: { value: 'ultrafast' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ serviceTier: 'ultrafast' }));
    rerender(<AgentRuntimeProfileFields value={{ ...emptyRuntimeProfileDraft(), runtimeId: 'codex', modelId: 'plain', serviceTier: 'ultrafast' }} onChange={onChange} catalog={tiers} />);
    expect(screen.getByRole('status').textContent).toBe('The selected model does not offer ultrafast; runs use standard speed.');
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
