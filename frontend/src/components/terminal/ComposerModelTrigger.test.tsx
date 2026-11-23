import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposerModelTrigger } from './ComposerModelTrigger';
import type { AgentCapabilities } from '../../services/api';

const capabilities: AgentCapabilities = {
  modes: true, permissions: true, models: true, providerModels: false, reasoning: true,
  supportedReasoningLevels: ['low', 'medium', 'high'], apiKeys: false, nativeResume: true, warmSessions: true, saveContext: true, spawnBranches: true,
};

function trigger(props: Partial<React.ComponentProps<typeof ComposerModelTrigger>> = {}) {
  return render(<ComposerModelTrigger toolbarTier={0} agentStatus={null}
    resolvedBinding={{ runtime: 'claude', model: 'opus', reasoning: 'high', provider: undefined, source: 'node' }}
    catalogCapabilities={{ ...capabilities, ultracode: true }} providerModels={[{ id: 'opus', label: 'Opus' }]}
    isStreaming={false} onOpenModelMenu={vi.fn()} {...props} />);
}

describe('ComposerModelTrigger — Ultracode', () => {
  // Desktop layout: the chip shows its model and effort labels.
  beforeEach(() => { vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('marks the chip while the chat runs it, and says so in its label', () => {
    const { container } = trigger({ ultracode: { enabled: true, available: true } });
    const chip = screen.getByRole('button', { name: /Model settings/ });
    expect(chip.getAttribute('aria-label')).toMatch(/High effort, Ultracode on/);
    expect(chip.getAttribute('title')).toMatch(/Ultracode on/);
    expect(container.querySelector('[data-ultracode="on"]')).not.toBeNull();
  });

  it('says when it is on but cannot run, and shows nothing while it is off or not offered', () => {
    const unavailable = trigger({ ultracode: { enabled: true, available: false } });
    expect(screen.getByRole('button').getAttribute('aria-label')).toMatch(/Ultracode on, but unavailable/);
    expect(unavailable.container.querySelector('[data-ultracode="on"]')?.getAttribute('data-unavailable')).toBe('true');
    unavailable.unmount();
    const off = trigger({ ultracode: { enabled: false } });
    expect(screen.getByRole('button').getAttribute('aria-label')).not.toMatch(/Ultracode/);
    expect(off.container.querySelector('[data-ultracode]')).toBeNull();
    off.unmount();
    // A runtime without the capability ignores a stale choice.
    const other = trigger({ catalogCapabilities: capabilities, ultracode: { enabled: true } });
    expect(other.container.querySelector('[data-ultracode]')).toBeNull();
  });
});

describe('ComposerModelTrigger — speed tier', () => {
  beforeEach(() => { vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const models = [{ id: 'opus', label: 'Opus', serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] }];

  it("marks the chip while the chat's model runs the chosen tier, and names it in the label", () => {
    const on = trigger({ providerModels: models, serviceTier: 'ultrafast' });
    expect(screen.getByRole('button').getAttribute('aria-label')).toMatch(/High effort, Ultrafast on/);
    expect(on.container.querySelector('.composer-model-trigger-tier')).not.toBeNull();
    on.unmount();
    // Standard, or a tier the model does not list (it runs at standard).
    for (const props of [{ providerModels: models, serviceTier: null }, { serviceTier: 'ultrafast' }]) {
      const view = trigger(props);
      expect(screen.getByRole('button').getAttribute('aria-label')).not.toMatch(/Ultrafast/);
      expect(view.container.querySelector('.composer-model-trigger-tier')).toBeNull();
      view.unmount();
    }
  });
});

describe('ComposerModelTrigger — tray', () => {
  // A phone-width window, where the toolbar's chip is an icon.
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('names the model and its effort in the tray, where the toolbar shows an icon', () => {
    const tray = trigger({ inTray: true, toolbarTier: 2 });
    const chip = screen.getByRole('button', { name: /Model settings/ });
    expect(chip.className).not.toMatch(/is-icon/);
    expect(chip.hasAttribute('data-compact')).toBe(false);
    expect(chip.querySelector('.t-chip-label')?.textContent).toBe('Opus');
    expect(chip.querySelector('.composer-model-trigger-effort')?.textContent).toBe('High');
    tray.unmount();
    trigger({ toolbarTier: 2 });
    expect(screen.getByRole('button', { name: /Model settings/ }).className).toMatch(/is-icon/);
  });
});
