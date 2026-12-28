import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadyModelsDto } from 'michi-shared';
import { MultiModelModelPicker } from './MultiModelModelPicker';
import { MenuPresence } from '../../ContextMenu';
import { backTarget, hasBackLayer, registerBackLayer } from '../../../lib/backStack';

const DTO: ReadyModelsDto = {
  version: 1,
  runtimes: [
    { runtimeId: 'codex', label: 'Codex', defaultModelId: 'sol', defaultProviderId: null, models: [{ modelId: 'sol', label: 'GPT-6.1 Sol' }, { modelId: 'astra', label: 'GPT-6 Astra' }] },
    // Its list failed or timed out: only the default can be picked.
    { runtimeId: 'kiro', label: 'Kiro', defaultModelId: 'fable-5.1', defaultProviderId: null, models: [] },
    // The runtime's default model is its default provider's; OpenAI's list is empty.
    {
      runtimeId: 'pi', label: 'Pi', defaultModelId: 'argon', defaultProviderId: 'google', models: [],
      providers: [{ providerId: 'google', label: 'Google', models: [{ modelId: 'argon', label: 'Argon' }] }, { providerId: 'openai', label: 'OpenAI', models: [] }],
    },
  ],
};

type PickerProps = React.ComponentProps<typeof MultiModelModelPicker>;

/** The picker kept open under a row of a card, its callbacks recorded. */
function Open(props: Omit<PickerProps, 'anchor'>) {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  return (
    <div>
      <article>
        <div ref={setRow} data-testid="row"><button type="button">outside</button></div>
      </article>
      <input aria-label="another pane" />
      {row && <MultiModelModelPicker anchor={row} {...props} />}
    </div>
  );
}

function renderPicker(props: Partial<Omit<PickerProps, 'anchor'>> = {}) {
  const handlers = { onLoad: vi.fn(), onPick: vi.fn(), onClose: vi.fn() };
  const { unmount } = render(<Open title="Add a model" ready={{ status: 'ready', dto: DTO }} taken={[]} {...handlers} {...props} />);
  return { ...handlers, unmount, picker: screen.getByRole('dialog', { name: 'Add a model · ready models only' }) };
}

const rect = (left: number, top: number, width: number, height: number) => ({
  left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}),
}) as DOMRect;

afterEach(() => { vi.restoreAllMocks(); });

describe('MultiModelModelPicker', () => {
  it('offers runtimes without a read-only lane for answers and filters them for synthesis', () => {
    const dto: ReadyModelsDto = { ...DTO, runtimes: [...DTO.runtimes, { runtimeId: 'crew', label: 'Crew', models: [], defaultProviderId: null, defaultModelId: null, workflowLane: false }] };
    const ready = { status: 'ready' as const, dto };
    const legacy = renderPicker({ ready });
    expect(within(legacy.picker).getByRole('group', { name: 'Crew' })).toBeTruthy();
    legacy.unmount();
    const answers = renderPicker({ ready, workflowAccess: 'write' });
    expect(within(answers.picker).getByRole('group', { name: 'Crew' })).toBeTruthy();
    answers.unmount();
    const compare = renderPicker({ ready, workflowAccess: 'read-only' });
    expect(within(compare.picker).queryByRole('group', { name: 'Crew' })).toBeNull();
    expect(within(compare.picker).getByRole('group', { name: 'Codex' })).toBeTruthy();
  });

  it('offers the default of a runtime or provider whose model list is empty', () => {
    const { picker, onPick, onLoad } = renderPicker();
    expect(onLoad).toHaveBeenCalledTimes(1);
    fireEvent.click(within(within(picker).getByRole('group', { name: 'Kiro' })).getByRole('button', { name: /fable-5\.1/ }));
    expect(onPick).toHaveBeenLastCalledWith({ runtimeId: 'kiro', providerId: null, modelId: 'fable-5.1' });
    fireEvent.click(within(within(picker).getByRole('group', { name: 'Pi · OpenAI' })).getByRole('button', { name: /Default model/ }));
    expect(onPick).toHaveBeenLastCalledWith({ runtimeId: 'pi', providerId: 'openai', modelId: null });
  });

  it('offers a non-default provider with an empty list its own default, not the runtime\'s', () => {
    const { picker } = renderPicker();
    const openai = within(within(picker).getByRole('group', { name: 'Pi · OpenAI' })).getByRole('button');
    expect(openai.textContent).toBe('πDefault modelReady');
  });

  it('matches a row without a model or provider to the default it resolves to', () => {
    const { picker } = renderPicker({
      current: { runtimeId: 'pi', providerId: null, modelId: null },
      taken: [{ runtimeId: 'kiro', providerId: null, modelId: null }],
    });
    expect(within(within(picker).getByRole('group', { name: 'Pi · Google' })).getByRole('button').textContent).toContain('Current');
    expect(within(within(picker).getByRole('group', { name: 'Pi · OpenAI' })).getByRole('button').textContent).toContain('Ready');
    const kiro = within(within(picker).getByRole('group', { name: 'Kiro' })).getByRole('button') as HTMLButtonElement;
    expect([kiro.disabled, kiro.textContent]).toEqual([true, 'Kfable-5.1In the plan']);
  });

  it('marks the row\'s own model and the other rows\' models, and focuses its own', () => {
    const { picker, onPick, onClose } = renderPicker({
      current: { runtimeId: 'codex', providerId: null, modelId: 'astra' },
      taken: [{ runtimeId: 'codex', providerId: null, modelId: 'sol' }],
    });
    const sol = within(picker).getByRole('button', { name: /GPT-6\.1 Sol/ }) as HTMLButtonElement;
    expect([sol.disabled, sol.textContent]).toEqual([true, 'XGPT-6.1 SolIn the plan']);
    const astra = within(picker).getByRole('button', { name: /GPT-6 Astra/ });
    expect(astra.textContent).toContain('Current');
    expect(document.activeElement).toBe(astra);
    fireEvent.click(astra);
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('says it is loading, and offers Retry after a failure', () => {
    const { picker, onLoad, unmount } = renderPicker({ ready: { status: 'loading' } });
    expect(within(picker).getByRole('status', { name: 'Loading ready models…' })).toBeTruthy();
    unmount();
    const failed = renderPicker({ ready: { status: 'error' }, onLoad });
    expect(within(failed.picker).getByRole('alert').textContent).toContain("Couldn't load the ready models");
    const retry = within(failed.picker).getByRole('button', { name: 'Retry' });
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(onLoad).toHaveBeenCalledTimes(3);
  });

  it('is a menu surface in a portal: a popover and an Esc layer, its clicks no card\'s', () => {
    const onCardClick = vi.fn();
    const onCardMouseDown = vi.fn();
    const handlers = { onLoad: vi.fn(), onPick: vi.fn(), onClose: vi.fn() };
    render(
      <div onClick={onCardClick} onMouseDown={onCardMouseDown}>
        <Open title="Add a model" ready={{ status: 'ready', dto: DTO }} taken={[]} {...handlers} />
      </div>,
    );
    const picker = screen.getByRole('dialog', { name: 'Add a model · ready models only' });
    expect(picker.parentElement).toBe(document.body);
    expect(picker.classList.contains('michi-menu')).toBe(true);
    expect(picker.dataset.menuMotion).toBe('grow');
    expect(picker.dataset.escapeLayer).toBe('over');
    fireEvent.mouseDown(within(picker).getByText('Codex'));
    fireEvent.click(within(picker).getByText('Codex'));
    fireEvent.click(within(picker).getByRole('button', { name: /GPT-6 Astra/ }));
    expect(handlers.onPick).toHaveBeenCalledTimes(1);
    expect([onCardClick.mock.calls.length, onCardMouseDown.mock.calls.length]).toEqual([0, 0]);
  });

  it('hangs under its row as wide as it, above it when the room below runs out, and follows it as the page scrolls', () => {
    // jsdom's window: 1024 × 768.
    let box = rect(100, 200, 360, 30);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.getAttribute('data-testid') === 'row' ? box : rect(0, 0, 0, 0);
    });
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('mm-picker') ? 200 : 0;
    });
    const { picker } = renderPicker();
    const place = () => [picker.style.left, picker.style.top, picker.style.width, picker.style.maxHeight];
    expect(place()).toEqual(['100px', '234px', '360px', '300px']);
    // Scrolled near the bottom of the window: it opens above, capped by the room there.
    box = rect(100, 700, 900, 30);
    act(() => { window.dispatchEvent(new Event('scroll')); });
    expect(place()).toEqual(['100px', '496px', '480px', '300px']);
    box = rect(100, 150, 200, 30);
    act(() => { window.dispatchEvent(new Event('scroll')); });
    expect(place()).toEqual(['100px', '184px', '240px', '300px']);
  });

  it('hangs under what belongs to its anchor (a seat\'s end), and over the anchor itself', () => {
    let top = 200;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.getAttribute('data-testid') === 'row') return rect(100, top, 360, 30);
      return this.getAttribute('aria-label') === 'another pane' ? rect(100, top + 30, 360, 40) : rect(0, 0, 0, 0);
    });
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('mm-picker') ? 200 : 0;
    });
    const foot = document.body.appendChild(document.createElement('input'));
    foot.setAttribute('aria-label', 'another pane');
    const { picker } = renderPicker({ through: foot });
    expect(picker.style.top).toBe('274px');
    top = 690;
    act(() => { window.dispatchEvent(new Event('scroll')); });
    expect(picker.style.top).toBe('486px');
    foot.remove();
  });

  it("closes on the phone's Back before the drawer it sits in", () => {
    const drawer = vi.fn();
    const removeDrawer = registerBackLayer(() => ({ back: drawer }));
    try {
      const { onClose, unmount } = renderPicker();
      act(() => { backTarget()?.back(); });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(drawer).not.toHaveBeenCalled();
      unmount();
    } finally {
      removeDrawer();
    }
    const { unmount } = renderPicker();
    expect(hasBackLayer()).toBe(true);
    unmount();
    expect(hasBackLayer()).toBe(false);
  });

  it('moves with the arrow keys and closes on Escape or a click outside', () => {
    const { picker, onClose } = renderPicker({ taken: [{ runtimeId: 'codex', providerId: null, modelId: 'astra' }] });
    const enabled = within(picker).getAllByRole('button').filter((button) => !(button as HTMLButtonElement).disabled);
    expect(document.activeElement).toBe(enabled[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(enabled[1]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(enabled.at(-1));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(within(picker).getAllByRole('button')[0]);
    expect(onClose).toHaveBeenCalledTimes(1);
    // Its row is outside it too.
    fireEvent.pointerDown(screen.getByRole('button', { name: 'outside' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('takes Escape wherever the focus is, as every popover does, even while the list loads', () => {
    const { onClose } = renderPicker({ ready: { status: 'loading' } });
    const elsewhere = screen.getByRole('textbox', { name: 'another pane' });
    elsewhere.focus();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    elsewhere.dispatchEvent(escape);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(escape.defaultPrevented).toBe(true);
  });

  it('keeps the keys typed in it from the page', () => {
    const onPageKey = vi.fn();
    window.addEventListener('keydown', onPageKey);
    try {
      renderPicker();
      fireEvent.keyDown(document.activeElement!, { key: 'k' });
      expect(onPageKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onPageKey);
    }
  });
});

/** A card row with its toggle, the way the run cards open the picker. */
function Toggled({ ready = { status: 'ready', dto: DTO } as const }: { ready?: PickerProps['ready'] }) {
  const [open, setOpen] = useState(false);
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  return (
    <div>
      <article>
        <button type="button">first</button>
        <div ref={setRow}>
          <button type="button">Remove</button>
          <button type="button" data-picker-toggle aria-expanded={open} onClick={() => setOpen((value) => !value)}>Replace model</button>
          <button type="button">after</button>
          <MenuPresence>
            {open && row && <MultiModelModelPicker key="picker" anchor={row} title="Add a model" ready={ready} onLoad={() => {}} taken={[]} onPick={() => setOpen(false)} onClose={() => setOpen(false)} />}
          </MenuPresence>
        </div>
      </article>
      <input aria-label="another pane" />
    </div>
  );
}

describe('MultiModelModelPicker focus', () => {
  const toggle = () => screen.getByRole('button', { name: 'Replace model' });

  it('gives the focus back to its toggle on Escape or a pick', () => {
    render(<Toggled />);
    toggle().focus();
    fireEvent.click(toggle());
    const option = within(screen.getByRole('dialog')).getAllByRole('button')[0];
    expect(document.activeElement).toBe(option);
    fireEvent.keyDown(option, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(toggle());
    fireEvent.click(toggle());
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button')[1]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it('closes on Tab with the focus on its toggle, so Tab goes on from there', () => {
    render(<Toggled />);
    toggle().focus();
    fireEvent.click(toggle());
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('finds its toggle when the click focused nothing (Safari)', () => {
    render(<Toggled />);
    fireEvent.click(toggle());
    expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(document.activeElement).toBe(toggle());
  });

  it('a press on its toggle closes it once, not closed and reopened', () => {
    render(<Toggled />);
    fireEvent.click(toggle());
    fireEvent.pointerDown(toggle());
    fireEvent.click(toggle());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('leaves the focus where a click outside put it', () => {
    render(<Toggled />);
    toggle().focus();
    fireEvent.click(toggle());
    const elsewhere = screen.getByRole('textbox', { name: 'another pane' });
    fireEvent.pointerDown(elsewhere);
    elsewhere.focus();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  it('leaves the focus where it went while the list loaded', () => {
    render(<Toggled ready={{ status: 'loading' }} />);
    fireEvent.click(toggle());
    const elsewhere = screen.getByRole('textbox', { name: 'another pane' });
    elsewhere.focus();
    act(() => { fireEvent.click(toggle()); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  it('fades out inside AnimatePresence as a ghost that takes no keys, presses or Back', async () => {
    render(<Toggled />);
    toggle().focus();
    fireEvent.click(toggle());
    const surface = screen.getByRole('dialog');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    // Still on screen a moment, but no dialog, no Esc layer and no Back layer.
    expect(surface.isConnected).toBe(true);
    expect(surface.getAttribute('aria-hidden')).toBe('true');
    expect(surface.hasAttribute('data-escape-layer')).toBe(false);
    expect(hasBackLayer()).toBe(false);
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    window.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    await waitFor(() => expect(surface.isConnected).toBe(false));
  });
});
