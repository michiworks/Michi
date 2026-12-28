import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PaneAgentMenus } from './PaneAgentMenus';

const status = {
  runtime: 'gemini',
  label: 'Gemini',
  capabilities: {
    modes: true,
    permissions: true,
    models: true,
    providerModels: false,
    reasoning: false,
    supportedReasoningLevels: [],
    apiKeys: false,
    warmSessions: true,
    saveContext: true,
    spawnBranches: true,
    nativeResume: true,
  },
  availableRuntimes: [],
  model: 'auto',
  hasRequiredKey: true,
};

const baseProps = {
  agentMenu: null,
  modelMenu: { x: 10, y: 10 },
  availableModes: [],
  agentStatus: status,
  resolvedBinding: { runtime: 'gemini', provider: undefined, model: 'auto', reasoning: undefined, source: 'global' as const },
  catalogCapabilities: null,
  providerModels: [],
  modelsLoading: false,
  modelsError: null,
  onSwitchAgent: vi.fn(),
  onSwitchRuntime: vi.fn(),
  onSaveModel: vi.fn(),
  onRetryModels: vi.fn(),
  onSaveReasoning: vi.fn(),
  onCloseAgentMenu: vi.fn(),
  onCloseModelMenu: vi.fn(),
};

describe('PaneAgentMenus model catalog states', () => {
  it('keeps model settings open while agent changes are disabled for a running reply', () => {
    render(<PaneAgentMenus {...baseProps} agentDisabled />);
    expect(screen.getByRole('dialog', { name: 'Model settings' })).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search models' })).toBeTruthy();
    expect(baseProps.onCloseModelMenu).not.toHaveBeenCalled();
  });
  it('shows the error and exposes a manual retry action', async () => {
    const onRetryModels = vi.fn();
    render(
      <PaneAgentMenus
        {...baseProps}
        modelsError="catalog unavailable"
        onRetryModels={onRetryModels}
      />,
    );

    expect(screen.getAllByText('Couldn’t load models').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /^Retry (?!favorites)/ }));
    await waitFor(() => expect(onRetryModels).toHaveBeenCalledTimes(1));
  });
});

describe('PaneAgentMenus agent catalog states', () => {
  const props = { ...baseProps, agentMenu: { x: 10, y: 10 }, modelMenu: null };

  it('distinguishes pending discovery from a successfully loaded empty catalog', () => {
    const view = render(<PaneAgentMenus {...props} agentModesLoading />);
    expect(screen.getByText('Loading agents…')).toBeTruthy();
    view.rerender(<PaneAgentMenus {...props} agentModesLoading={false} />);
    expect(screen.queryByText('Loading agents…')).toBeNull();
    expect(screen.getByText('No agents available')).toBeTruthy();
  });

  it('shows discovery failure and retries without a page reload', async () => {
    const retry = vi.fn();
    render(<PaneAgentMenus {...props} agentModesError="Agents took too long to load. Please retry." onRetryAgentModes={retry} />);
    expect(screen.queryByText('Loading agents…')).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Retry loading agents' }));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  });
});
