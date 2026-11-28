import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { AgentStatus } from '../../services/api';
import { PaneComposerToolbarLeft } from './PaneComposerToolbarLeft';
import { ComposerModelTrigger } from './ComposerModelTrigger';

const STATUS: AgentStatus = {
  runtime: 'kiro',
  label: 'Kiro',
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
  model: 'claude-sonnet',
  hasRequiredKey: true,
};

function renderToolbar(overrides: Partial<ComponentProps<typeof PaneComposerToolbarLeft> & ComponentProps<typeof ComposerModelTrigger>> = {}, within?: HTMLElement) {
  const props = {
    canAttach: true,
    toolbarTier: 0 as const,
    availableModesCount: 0,
    agentStatus: STATUS,
    resolvedBinding: { runtime: 'kiro', provider: undefined, model: 'claude-sonnet', reasoning: undefined, source: 'global' as const },
    catalogCapabilities: null,
    providerModels: [],
    isStreaming: false,
    onPickFile: vi.fn(),
    onInsertMentionTrigger: vi.fn(),
    onOpenAgentMenu: vi.fn(),
    onOpenModelMenu: vi.fn(),
    ...overrides,
  };
  const ui = <><PaneComposerToolbarLeft {...props} /><ComposerModelTrigger {...props} /></>;
  return render(ui, within ? { container: within.appendChild(document.createElement('div')) } : undefined);
}

describe('ComposerModelTrigger switch hint', () => {
  test('says what a model switch also stops, in its label and tooltip', () => {
    const hint = 'Switching the model also stops the running workflow.';
    renderToolbar({ switchHint: hint });
    const trigger = screen.getByRole('button', { name: /^Model settings: .*\. Switching the model also stops the running workflow\.$/ });
    expect(trigger.title.endsWith(`. ${hint}`)).toBe(true);
    cleanup();
    renderToolbar();
    expect(screen.getByRole('button', { name: /^Model settings: / }).title).not.toContain(hint);
  });
});

describe('PaneComposerToolbarLeft', () => {
  test('offers attach and mention, and leaves both out where they do nothing (the assistant)', () => {
    const view = renderToolbar();
    expect(screen.getByRole('button', { name: 'Attach file' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mention a chat or artifact' })).toBeTruthy();
    view.unmount();
    renderToolbar({ contextTools: false });
    expect(screen.queryByRole('button', { name: 'Attach file' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mention a chat or artifact' })).toBeNull();
  });

  test('keeps attach focusable without a workspace, ignoring clicks and saying why on keyboard focus', async () => {
    const onPickFile = vi.fn();
    renderToolbar({ canAttach: false, onPickFile });
    const attach = screen.getByRole('button', { name: 'Attach file' });
    expect(attach.getAttribute('aria-disabled')).toBe('true');
    expect(attach.hasAttribute('disabled')).toBe(false);
    fireEvent.click(attach);
    expect(onPickFile).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    fireEvent.focus(attach);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Open a workspace to attach files');
  });

  test('keeps model settings reachable in the narrowest toolbar', () => {
    const onOpenModelMenu = vi.fn();
    renderToolbar({ toolbarTier: 2, onOpenModelMenu });
    const trigger = screen.getByRole('button', { name: /Model settings/ });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(onOpenModelMenu).toHaveBeenCalledWith(expect.objectContaining({ trigger, keyboard: true }));
  });

  test('opens the agent and model menus downward on Home, whose composer sits at the top', () => {
    const onOpenAgentMenu = vi.fn();
    const onOpenModelMenu = vi.fn();
    const props = { onOpenAgentMenu, onOpenModelMenu, availableModesCount: 2, currentModeId: 'dev' };
    const openBoth = () => {
      fireEvent.click(screen.getByTitle(/^Switch agent/));
      fireEvent.click(screen.getByRole('button', { name: /Model settings/ }));
    };
    renderToolbar(props);
    openBoth();
    expect(onOpenAgentMenu).toHaveBeenLastCalledWith(expect.objectContaining({ preferBelow: false }));
    expect(onOpenModelMenu).toHaveBeenLastCalledWith(expect.objectContaining({ preferBelow: false }));
    cleanup();

    const home = document.body.appendChild(document.createElement('div'));
    home.className = 'home-compose';
    // The chips sit inside the composer frame; the menus open under the frame.
    const frame = home.appendChild(document.createElement('div'));
    frame.className = 'terminal-composer';
    frame.getBoundingClientRect = () => ({ top: 20, bottom: 120, left: 0, right: 600, width: 600, height: 100, x: 0, y: 20, toJSON: () => ({}) });
    renderToolbar(props, frame);
    openBoth();
    expect(onOpenAgentMenu).toHaveBeenLastCalledWith(expect.objectContaining({ preferBelow: true, y: 126 }));
    expect(onOpenModelMenu).toHaveBeenLastCalledWith(expect.objectContaining({ preferBelow: true, y: 126 }));
    cleanup();
    home.remove();
  });

  test('the chip follows the chat\'s runtime: no modes there hides it although the default runtime has them', () => {
    const live = { availableModesCount: 2, currentModeId: 'dev' };
    renderToolbar({ ...live, modesSupported: false });
    expect(screen.queryByTitle(/^Switch agent/)).toBeNull();
    cleanup();
    renderToolbar({ ...live, modesSupported: true });
    expect(screen.getByTitle(/^Switch agent/)).toBeTruthy();
    cleanup();
    renderToolbar(live);
    expect(screen.getByTitle(/^Switch agent/)).toBeTruthy();
  });
});
