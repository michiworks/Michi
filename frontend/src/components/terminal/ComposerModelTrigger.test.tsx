import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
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

it('opens model settings by click and keyboard while the reply is streaming', async () => {
  const onOpenModelMenu = vi.fn();
  trigger({ isStreaming: true, onOpenModelMenu });
  const chip = screen.getByRole('button', { name: /Model settings/ });
  expect(chip.hasAttribute('aria-disabled')).toBe(false);
  expect(chip.hasAttribute('disabled')).toBe(false);
  chip.focus();
  expect(document.activeElement).toBe(chip);
  fireEvent.click(chip);
  fireEvent.keyDown(chip, { key: 'ArrowDown' });
  expect(onOpenModelMenu).toHaveBeenCalledTimes(2);
  fireEvent.mouseEnter(chip);
  expect((await screen.findByRole('tooltip')).textContent).toMatch(/Opus · High/);
});

describe('ComposerModelTrigger — pending selection', () => {
  const runningBinding = { runtime: 'claude', model: 'sonnet', reasoning: 'high' as const, provider: undefined, source: 'node' as const };
  beforeEach(() => { vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('shows the next model without a clock and distinguishes the running reply in two lines', async () => {
    trigger({ isStreaming: true, runningBinding, providerModels: [{ id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }] });
    const chip = screen.getByRole('button', { name: /Model settings/ });
    expect(chip.querySelector('.t-chip-label')?.textContent).toBe('Opus');
    expect(chip.querySelector('svg.composer-model-trigger-pending')).toBeNull();
    expect(chip.querySelector('.composer-model-badge')).toBeNull();
    expect(chip.getAttribute('title')).toBe('Next message: claude · Opus · High\nThis reply: claude · Sonnet');
    fireEvent.mouseEnter(chip);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toBe('Next message: claude · Opus · HighThis reply: claude · Sonnet');
    expect(tooltip.querySelector('br')).not.toBeNull();
  });

  it('marks an effort-only change and returns to normal when the bound selection matches', () => {
    const view = trigger({ runningBinding: { ...runningBinding, model: 'opus', reasoning: 'low' as const } });
    expect(screen.getByRole('button').getAttribute('title')).toBe('Next message: claude · Opus · High\nThis reply: claude · Opus');
    view.rerender(<ComposerModelTrigger toolbarTier={0} agentStatus={null}
      resolvedBinding={{ ...runningBinding, model: 'opus' }} runningBinding={{ ...runningBinding, model: 'opus' }}
      catalogCapabilities={capabilities} providerModels={[{ id: 'opus', label: 'Opus' }]}
      isStreaming onOpenModelMenu={vi.fn()} />);
    expect(view.container.querySelector('.composer-model-trigger-pending')).toBeNull();
    expect(screen.getByRole('button').getAttribute('title')).toBe('claude · Opus · High');
  });

  it('keeps the pending signal and accessible names in the phone-sized chip', () => {
    vi.stubGlobal('innerWidth', 390);
    trigger({ isStreaming: true, runningBinding });
    const chip = screen.getByRole('button', { name: /Next message: claude · Opus · High/ });
    expect(chip.querySelector('.t-chip-label')).toBeNull();
  });

  it('keeps a locked binding read-only even during streaming', () => {
    const onOpenModelMenu = vi.fn();
    trigger({ isStreaming: true, locked: true, onOpenModelMenu });
    fireEvent.click(screen.getByRole('button'));
    expect(onOpenModelMenu).not.toHaveBeenCalled();
  });
});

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

describe("ComposerModelTrigger — maker's mark", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const media = () => vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));

  it("puts the model's mark before its name on the chip", () => {
    media();
    trigger();
    const chip = screen.getByRole('button', { name: /Model settings/ });
    const mark = chip.querySelector('[data-model-mark]');
    expect(mark?.getAttribute('data-model-mark')).toBe('claude');
    // The name comes next, in the slot that cross-fades it when the model changes.
    expect(mark?.nextElementSibling?.querySelector(':scope > * > .t-chip-label')?.textContent).toBe(chip.querySelector('.t-chip-label')?.textContent);
  });

  it("shows only the mark on a phone: Kiro's for Kiro, the chip when the maker is unknown, and no effort", () => {
    vi.stubGlobal('innerWidth', 390);
    media();
    const kiro = trigger({ resolvedBinding: { runtime: 'kiro', model: 'opus', reasoning: 'high', provider: undefined, source: 'node' } });
    const chip = screen.getByRole('button', { name: /Model settings/ });
    expect(chip.className).toMatch(/is-icon/);
    expect(chip.querySelector('[data-model-mark]')?.getAttribute('data-model-mark')).toBe('kiro');
    expect(chip.querySelector('.composer-model-trigger-effort')).toBeNull();
    expect(chip.querySelector('.composer-model-trigger-gauge')).toBeNull();
    expect(chip.textContent).toBe('');
    expect(chip.getAttribute('aria-label')).toMatch(/High effort/);
    kiro.unmount();
    trigger({ resolvedBinding: { runtime: 'custom', model: 'default', reasoning: undefined, provider: undefined, source: 'node' }, providerModels: [] });
    expect(screen.getByRole('button', { name: /Model settings/ }).querySelector('[data-model-mark]')?.getAttribute('data-model-mark')).toBe('chip');
  });
});

describe('ComposerModelTrigger — narrow toolbar', () => {
  // A desktop window: only the toolbar is narrow.
  beforeEach(() => { vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const models = [{ id: 'opus', label: 'Opus 4.5', serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] }];

  it('shows the whole name in a wide toolbar', () => {
    trigger({ providerModels: models });
    const chip = screen.getByRole('button', { name: /Model settings/ });
    expect(chip.className).not.toMatch(/is-icon/);
    expect(chip.querySelector('.t-chip-label')?.textContent).toBe('Opus 4.5');
    expect(chip.querySelector('.composer-model-trigger-gauge')).not.toBeNull();
  });

  it("shows the maker's mark alone in a narrow pane, never a cut name, and keeps the name in the tooltip and the label", async () => {
    for (const toolbarTier of [1, 2] as const) {
      const view = trigger({ providerModels: models, serviceTier: 'ultrafast', toolbarTier, markOnly: true });
      const chip = screen.getByRole('button', { name: /Model settings/ });
      expect(chip.className).toMatch(/is-icon/);
      expect(chip.querySelector('[data-model-mark]')?.getAttribute('data-model-mark')).toBe('claude');
      expect(chip.textContent).toBe('');
      expect(chip.querySelector('.t-chip-label')).toBeNull();
      expect(chip.querySelector('.composer-model-trigger-gauge')).toBeNull();
      // A speed tier is the dot on the mark, not a bolt.
      expect(chip.querySelector('.composer-model-trigger-tier')).toBeNull();
      expect(chip.querySelector('.composer-model-badge')?.getAttribute('data-tier')).toBe('true');
      expect(chip.getAttribute('aria-label')).toMatch(/Opus 4\.5, High effort, Ultrafast on/);
      fireEvent.mouseEnter(chip);
      expect((await screen.findByRole('tooltip')).textContent).toMatch(/Opus 4\.5 · High · Ultrafast on/);
      view.unmount();
    }
  });

  it("keeps the name at the glyph tier of Home's toolbar, where it fits, without the dial or the bolt", () => {
    trigger({ providerModels: models, serviceTier: 'ultrafast', toolbarTier: 1 });
    const chip = screen.getByRole('button', { name: /Model settings/ });
    expect(chip.className).not.toMatch(/is-icon/);
    expect(chip.getAttribute('data-compact')).toBe('true');
    expect(chip.querySelector('.t-chip-label')?.textContent).toBe('Opus 4.5');
    expect(chip.querySelector('.composer-model-trigger-gauge')).toBeNull();
    expect(chip.querySelector('.composer-model-trigger-tier')).toBeNull();
    expect(chip.querySelector('.composer-model-badge')?.getAttribute('data-tier')).toBe('true');
  });

  it('writes the name out in the tray under Home’s composer, whatever the pane asks', () => {
    trigger({ providerModels: models, toolbarTier: 2, markOnly: true, inTray: true });
    const chip = screen.getByRole('button', { name: /Model settings/ });
    expect(chip.className).not.toMatch(/is-icon/);
    expect(chip.querySelector('.t-chip-label')?.textContent).toBe('Opus 4.5');
  });
});

describe('ComposerModelTrigger — effort', () => {
  beforeEach(() => { vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const at = (reasoning: string) => {
    const view = trigger({ resolvedBinding: { runtime: 'claude', model: 'opus', reasoning, provider: undefined, source: 'node' } as never });
    const chip = screen.getByRole('button', { name: /Model settings/ });
    const dial = chip.querySelector('.composer-model-trigger-gauge');
    const result = { dial: dial?.getAttribute('data-effort'), hidden: dial?.getAttribute('aria-hidden'), words: chip.querySelector('.composer-model-trigger-effort'), label: chip.getAttribute('aria-label') };
    view.unmount();
    return result;
  };

  it("draws the effort as a dial at the level's place among the model's levels, and names it in the label", () => {
    // Low, Medium, High: the slider's scale.
    expect(at('low')).toMatchObject({ dial: '0', hidden: 'true', words: null, label: expect.stringMatching(/Low effort/) });
    expect(at('medium')).toMatchObject({ dial: '0.5', words: null, label: expect.stringMatching(/Medium effort/) });
    expect(at('high')).toMatchObject({ dial: '1', words: null, label: expect.stringMatching(/High effort/) });
  });
});

describe('ComposerModelTrigger — speed tier', () => {
  beforeEach(() => { vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const models = [{ id: 'opus', label: 'Opus', serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] }];

  it("draws the bolt after the model's name while the chat's model runs the chosen tier, and names it in the label", () => {
    const on = trigger({ providerModels: models, serviceTier: 'ultrafast' });
    const chip = screen.getByRole('button');
    expect(chip.getAttribute('aria-label')).toMatch(/High effort, Ultrafast on/);
    const bolt = chip.querySelector('.composer-model-trigger-tier');
    expect(bolt?.tagName.toLowerCase()).toBe('svg');
    expect(bolt?.getAttribute('aria-hidden')).toBe('true');
    expect(bolt!.closest('[data-glyph-slot]')).toBe(chip.lastElementChild);
    expect(chip.querySelector('.t-chip-label')!.compareDocumentPosition(bolt!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The mark's dot is Ultracode's alone on desktop.
    expect(chip.querySelector('.composer-model-badge')).toBeNull();
    on.unmount();
    trigger({ providerModels: models, serviceTier: 'ultrafast', ultracode: { enabled: true, available: true } });
    expect(screen.getByRole('button').querySelector('.composer-model-badge')?.hasAttribute('data-tier')).toBe(false);
    expect(screen.getByRole('button').querySelector('.composer-model-trigger-tier')).not.toBeNull();
  });

  it('shows nothing at standard speed, or for a tier the model does not list (it runs at standard)', () => {
    for (const props of [{ providerModels: models, serviceTier: null }, { serviceTier: 'ultrafast' }]) {
      const view = trigger(props);
      expect(screen.getByRole('button').getAttribute('aria-label')).not.toMatch(/Ultrafast/);
      expect(view.container.querySelector('.composer-model-trigger-tier')).toBeNull();
      expect(view.container.querySelector('.composer-model-badge')).toBeNull();
      view.unmount();
    }
  });

  it("keeps the phone's icon-only button one glyph wide: a dot on the mark, no bolt", () => {
    vi.stubGlobal('innerWidth', 390);
    trigger({ providerModels: models, serviceTier: 'ultrafast' });
    const chip = screen.getByRole('button');
    expect(chip.className).toMatch(/is-icon/);
    expect(chip.querySelector('.composer-model-trigger-tier')).toBeNull();
    expect(chip.querySelector('.composer-model-badge')?.getAttribute('data-tier')).toBe('true');
    expect(chip.getAttribute('aria-label')).toMatch(/Ultrafast on/);
  });
});

describe('ComposerModelTrigger — tray', () => {
  // A phone-width window, where the toolbar's chip is an icon.
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('names the model and draws its effort as the dial in the tray, where the toolbar shows an icon', () => {
    const tray = trigger({ inTray: true, toolbarTier: 2 });
    const chip = screen.getByRole('button', { name: /Model settings/ });
    expect(chip.className).not.toMatch(/is-icon/);
    expect(chip.hasAttribute('data-compact')).toBe(false);
    expect(chip.querySelector('.t-chip-label')?.textContent).toBe('Opus');
    // The dial, as the desktop chip draws it: High is the top of low, medium, high.
    expect(chip.querySelector('.composer-model-trigger-gauge')?.getAttribute('data-effort')).toBe('1');
    expect(chip.querySelector('.composer-model-trigger-effort')).toBeNull();
    expect(chip.getAttribute('aria-label')).toMatch(/High effort/);
    tray.unmount();
    trigger({ toolbarTier: 2 });
    expect(screen.getByRole('button', { name: /Model settings/ }).className).toMatch(/is-icon/);
  });
});

// jsdom has no PointerEvent, so fireEvent would drop pointerType.
class TestPointerEvent extends MouseEvent {
  pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerType = init.pointerType ?? '';
  }
}

describe('ComposerModelTrigger — phone keyboard', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("leaves focus in the focused field for a finger's press, whatever the viewport reports", () => {
    // The visual viewport never shrinks here: the press keeps the field by
    // its focus alone, as it must when an iPhone's reading misses the keyboard.
    const field = document.createElement('textarea');
    document.body.append(field);
    trigger();
    const chip = screen.getByRole('button', { name: /Model settings/ });
    try {
      fireEvent.pointerDown(chip, { pointerType: 'touch' });
      expect(fireEvent.mouseDown(chip)).toBe(true);
      field.focus();
      fireEvent.pointerDown(chip, { pointerType: 'mouse' });
      expect(fireEvent.mouseDown(chip)).toBe(true);
      fireEvent.pointerDown(chip, { pointerType: 'touch' });
      expect(fireEvent.mouseDown(chip)).toBe(false);
    } finally {
      field.remove();
    }
  });
});
