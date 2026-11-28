import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AnimatePresence } from 'motion/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ContextMenu, { MenuPresence, menuOpenKey } from './ContextMenu';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('ContextMenu confirmation', () => {
  const open = (searchable = false) => {
    const run = vi.fn();
    const onClose = vi.fn();
    const view = render(<ContextMenu x={20} y={40} searchable={searchable} onClose={onClose}
      sections={[{ items: [{ id: 'open', label: 'Open', keys: 'O', run }, { id: 'disabled', label: 'Disabled', disabled: true, run }] }]} />);
    return { ...view, run, onClose };
  };

  it.each(['escape', 'outside', 'unmount', 'filter'])('cancels pending actions on %s', (dismiss) => {
    vi.useFakeTimers();
    const { run, unmount } = open(dismiss === 'filter');
    act(() => { vi.advanceTimersByTime(20); });
    fireEvent.click(screen.getByText('Open'));
    if (dismiss === 'escape') fireEvent.keyDown(window, { key: 'Escape' });
    if (dismiss === 'outside') fireEvent.mouseDown(document.body);
    if (dismiss === 'unmount') unmount();
    if (dismiss === 'filter') fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new query' } });
    act(() => { vi.advanceTimersByTime(200); });
    expect(run).not.toHaveBeenCalled();
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])('keeps its filter on the Esc or Enter that ends an IME composition (%o)', (ime) => {
    const { run, onClose } = open(true);
    const filter = screen.getByRole('textbox');
    fireEvent.change(filter, { target: { value: 'kai' } });
    fireEvent.keyDown(filter, { key: 'Escape', ...ime });
    fireEvent.keyDown(filter, { key: 'Enter', ...ime });
    expect(onClose).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    fireEvent.keyDown(filter, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('fades out inside AnimatePresence without taking keys, clicks or a pending confirmation', async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const onClose = vi.fn();
    const menu = (shown: boolean) => <AnimatePresence>{shown && <ContextMenu key="menu" x={20} y={40} onClose={onClose}
      sections={[{ items: [{ id: 'open', label: 'Open', keys: 'O', run }] }]} />}</AnimatePresence>;
    const view = render(menu(true));
    act(() => { vi.advanceTimersByTime(20); });
    fireEvent.click(screen.getByText('Open'));
    // Closed by its caller mid-blink: the fading menu is no layer and never fires.
    view.rerender(menu(false));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.keyDown(window, { key: 'o' });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.mouseDown(document.body);
    act(() => { vi.advanceTimersByTime(200); });
    expect(run).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    vi.useRealTimers();
    await waitFor(() => expect(screen.queryByText('Open')).toBeNull());
  });

  it('mounts afresh when its opener reopens it during the fade-out', async () => {
    const menu = (anchor: { x: number; y: number } | null) => <AnimatePresence>{anchor && <ContextMenu key={menuOpenKey(anchor)} {...anchor} searchable onClose={() => {}}
      sections={[{ items: [{ id: 'a', label: 'Alpha', run: () => {} }, { id: 'b', label: 'Beta', run: () => {} }] }]} />}</AnimatePresence>;
    const view = render(menu({ x: 20, y: 40 }));
    const first = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(first, { target: { value: 'be' } });
    view.rerender(menu(null));
    // Same trigger, same place: a new anchor object, so a new menu.
    view.rerender(menu({ x: 20, y: 40 }));
    const second = screen.getByRole('textbox') as HTMLInputElement;
    expect(second).not.toBe(first);
    expect(second.value).toBe('');
    expect(document.activeElement).toBe(second);
    await waitFor(() => expect(first.isConnected).toBe(false));
    expect(second.isConnected).toBe(true);
  });

  it('MenuPresence, mounted when its row first opens the menu, plays each fade-out', async () => {
    const menu = (shown: boolean) => <MenuPresence>{shown && <ContextMenu key="menu" x={20} y={40} onClose={() => {}}
      sections={[{ items: [{ id: 'open', label: 'Open', run: () => {} }] }]} />}</MenuPresence>;
    const view = render(menu(false));
    for (let round = 0; round < 2; round++) {
      view.rerender(menu(true));
      expect(screen.getByRole('menu')).toBeTruthy();
      view.rerender(menu(false));
      expect(screen.queryByRole('menu')).toBeNull();
      expect(screen.getByText('Open').closest('[aria-hidden="true"]')).not.toBeNull();
      await waitFor(() => expect(screen.queryByText('Open')).toBeNull());
    }
  });

  it('honors reduced motion and keeps disabled items inert', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
    const { run } = open();
    fireEvent.click(screen.getByText('Disabled'));
    expect(run).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'o' });
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('ContextMenu keyboard focus', () => {
  const sections = (run = vi.fn()) => [{ items: [
    { id: 'a', label: 'Alpha', run },
    { id: 'off', label: 'Off', disabled: true, run },
    { id: 'b', label: 'Beta', run },
  ] }];

  it('focuses its first enabled row and moves with arrows, Home and End past disabled rows', () => {
    render(<ContextMenu x={20} y={40} sections={sections()} onClose={() => {}} />);
    const alpha = screen.getByRole('menuitem', { name: 'Alpha' });
    const beta = screen.getByRole('menuitem', { name: 'Beta' });
    expect(document.activeElement).toBe(alpha);
    fireEvent.keyDown(alpha, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(beta);
    fireEvent.keyDown(beta, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(alpha);
    fireEvent.keyDown(alpha, { key: 'End' });
    expect(document.activeElement).toBe(beta);
    fireEvent.keyDown(beta, { key: 'Home' });
    expect(document.activeElement).toBe(alpha);
  });

  it.each(['Escape', 'Tab', 'Enter'])('hands focus back to what held it as the menu opened on %s', (key) => {
    // Reduced motion: a choice runs without its confirm blink.
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
    const run = vi.fn();
    const onClose = vi.fn();
    render(<button type="button">Opener</button>);
    const opener = screen.getByRole('button', { name: 'Opener' });
    opener.focus();
    render(<ContextMenu x={20} y={40} sections={sections(run)} onClose={onClose} />);
    const alpha = screen.getByRole('menuitem', { name: 'Alpha' });
    expect(document.activeElement).toBe(alpha);
    fireEvent.keyDown(alpha, { key });
    expect(document.activeElement).toBe(opener);
    expect(onClose).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledTimes(key === 'Enter' ? 1 : 0);
  });

  it('hands focus to its trigger when it has one', () => {
    render(<><button type="button">Opener</button><button type="button">More</button></>);
    const [opener, trigger] = screen.getAllByRole('button');
    opener.focus();
    render(<ContextMenu x={20} y={40} trigger={trigger} sections={sections()} onClose={() => {}} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });
});

describe('ContextMenu toolbar anchoring', () => {
  const rect = (height: number) => ({ x: 0, y: 0, top: 0, left: 0, right: 480, bottom: height, width: 480, height, toJSON: () => ({}) }) as DOMRect;
  const openAnchored = (menuHeight: number, triggerTop: number, triggerBottom: number, viewport: number) => {
    vi.stubGlobal('innerHeight', viewport);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(menuHeight));
    render(<ContextMenu x={100} y={triggerBottom + 6} anchorBottom={triggerTop - 6} menuKind="agents" onClose={() => {}}
      sections={[{ items: [{ id: 'a', label: 'Agent', run: () => {} }] }]} />);
    const menu = screen.getByRole('menu');
    return { top: parseFloat(menu.style.top), maxHeight: parseFloat(menu.style.maxHeight) };
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it('opens a menu that fits only above there, as the model picker does, when it would prefer below', () => {
    // A Home composer trigger on a 390 × 844 phone: 436px above, 352px below;
    // the agents menu is a 320px list under a 52px filter.
    vi.stubGlobal('innerHeight', 844);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return rect(this.classList.contains('michi-menu-list') ? 320 : 372);
    });
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('michi-menu-list') ? 320 : 0;
    });
    render(<ContextMenu x={100} y={484} anchorBottom={444} preferBelow menuKind="agents" searchable onClose={() => {}}
      sections={[{ items: Array.from({ length: 12 }, (_, i) => ({ id: `agent-${i}`, label: `Agent ${i}`, run: () => {} })) }]} />);
    const menu = screen.getByRole('menu');
    expect(parseFloat(menu.style.top)).toBe(72);
    expect(parseFloat(menu.style.maxHeight)).toBe(436);
  });

  it('caps a tall list to the space above instead of sliding over the trigger', () => {
    const { top, maxHeight } = openAnchored(900, 506, 530, 700);
    expect(top).toBe(8);
    expect(maxHeight).toBe(492);
    expect(top + maxHeight).toBeLessThanOrEqual(506);
  });
});

describe('ContextMenu description detail card', () => {
  const longText = 'Migrates static configurations to a shared settings catalog and prepares a code review. This sample agent is managed by the demo workspace.';
  const renderAgents = (clamped: boolean) => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('michi-menu-sublabel') && clamped ? 80 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('michi-menu-sublabel') ? 36 : 0;
    });
    render(<ContextMenu x={20} y={40} menuKind="agents" searchable onClose={() => {}}
      sections={[{ items: [
        { id: 'settings', label: 'settings-migration', glyph: '✓', sublabel: longText, run: () => {} },
        { id: 'plain', label: 'plain', run: () => {} },
      ] }]} />);
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it('hides when the pointer leaves the list and skips descriptions that already fit', () => {
    vi.useFakeTimers();
    renderAgents(true);
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: /settings-migration/ }));
    act(() => { vi.advanceTimersByTime(250); });
    fireEvent.mouseLeave(screen.getByRole('menu').querySelector('.michi-menu-list')!);
    expect(screen.queryByRole('tooltip')).toBeNull();
    cleanup();
    renderAgents(false);
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: /settings-migration/ }));
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

describe('ContextMenu filter', () => {
  it('says the filter found nothing, in place of the emptied sections and their dividers', () => {
    render(<ContextMenu x={20} y={40} searchable onClose={() => {}}
      sections={[{ items: [{ id: 'open', label: 'Open', run: vi.fn() }] }, { label: 'More', items: [{ id: 'rename', label: 'Rename', run: vi.fn() }] }]} />);
    const filter = screen.getByRole('textbox');
    fireEvent.change(filter, { target: { value: 'zzz' } });
    expect(screen.getByRole('status').textContent).toBe('No matches for “zzz”');
    expect(document.querySelector('.michi-menu-divider')).toBeNull();
    fireEvent.change(filter, { target: { value: 'ren' } });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Rename')).toBeTruthy();
  });
});

describe('ContextMenu filter on a touch screen', () => {
  const sections = (count: number) => [{ items: Array.from({ length: count }, (_, i) => ({ id: `agent-${i}`, label: `Agent ${i}`, run: vi.fn() })) }];
  const pointer = (coarse: boolean) => vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: coarse && query.includes('pointer: coarse'), media: query, addEventListener() {}, removeEventListener() {},
  })));

  it('shows no filter for a short list, so no keyboard rises over it', () => {
    pointer(true);
    render(<ContextMenu x={20} y={40} searchable sections={sections(4)} onClose={() => {}} />);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('keeps the filter for a long list without focusing it', () => {
    pointer(true);
    render(<ContextMenu x={20} y={40} searchable sections={sections(12)} onClose={() => {}} />);
    expect(document.activeElement).not.toBe(screen.getByRole('textbox'));
  });

  it('focuses the filter for a pointer, as before', () => {
    pointer(false);
    render(<ContextMenu x={20} y={40} searchable sections={sections(4)} onClose={() => {}} />);
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });
});

describe('ContextMenu submenus', () => {
  const box = (left: number, top: number, width: number, height: number) =>
    ({ x: left, y: top, left, top, right: left + width, bottom: top + height, width, height, toJSON: () => ({}) }) as DOMRect;
  const open = () => {
    // Reduced motion: a choice runs without its confirm blink.
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
    const run = { open: vi.fn(), hour: vi.fn(), noisy: vi.fn() };
    const onClose = vi.fn();
    render(<ContextMenu x={20} y={40} onClose={onClose} sections={[
      { items: [{ id: 'open', label: 'Open', keys: 'O', run: run.open }] },
      { items: [{ id: 'more', label: 'More', run: () => {}, submenu: [{ items: [
        { id: 'hour', label: 'Snooze for 1 hour', run: run.hour },
        { id: 'down', label: 'Not helpful', run: () => {}, submenu: [{ items: [{ id: 'noisy', label: 'Too noisy', run: run.noisy }] }] },
      ] }] }] },
    ]} />);
    return { run, onClose, more: screen.getByRole('menuitem', { name: 'More' }) };
  };
  // jsdom has no PointerEvent: a mouse event under a pointer's name carries the coordinates.
  const pointer = (type: 'pointermove' | 'pointerout', row: HTMLElement, x: number, y: number) => {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, relatedTarget: null });
    Object.defineProperty(event, 'pointerType', { value: 'mouse' });
    fireEvent(row, event);
  };
  const hover = (row: HTMLElement, x = 0, y = 0) => pointer('pointermove', row, x, y);
  const leave = (row: HTMLElement, x = 0, y = 0) => pointer('pointerout', row, x, y);

  it('opens beside the menu after a beat under the pointer, over it rather than in its place', () => {
    vi.useFakeTimers();
    const { run, onClose, more } = open();
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    hover(more);
    expect(screen.queryByRole('menu', { name: 'More' })).toBeNull();
    act(() => { vi.advanceTimersByTime(100); });
    expect(screen.getByRole('menu', { name: 'More' })).toBeTruthy();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('menuitem', { name: /^Open/ })).toBeTruthy();
    // A choice in it runs and closes the whole menu.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Snooze for 1 hour' }));
    expect(run.hour).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('opens nothing for a pointer that only crosses the row, and closes when another row takes the hover', () => {
    vi.useFakeTimers();
    const { more } = open();
    hover(more);
    leave(more);
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.queryByRole('menu', { name: 'More' })).toBeNull();
    fireEvent.click(more);
    expect(screen.getByRole('menu', { name: 'More' })).toBeTruthy();
    hover(screen.getByRole('menuitem', { name: /^Open/ }));
    expect(screen.queryByRole('menu', { name: 'More' })).toBeNull();
  });

  it('stays open while the pointer heads for it across other rows, until its grace runs out', () => {
    vi.useFakeTimers();
    const { more } = open();
    fireEvent.click(more);
    const sub = screen.getByRole('menu', { name: 'More' });
    vi.spyOn(sub, 'getBoundingClientRect').mockReturnValue(box(300, 100, 200, 80));
    const openRow = screen.getByRole('menuitem', { name: /^Open/ });
    // Out of More's right half toward the submenu, over Open on the way.
    leave(more, 280, 120);
    hover(openRow, 290, 118);
    expect(screen.getByRole('menu', { name: 'More' })).toBeTruthy();
    // Away from it: Open takes the hover back at once.
    hover(openRow, 100, 60);
    expect(screen.queryByRole('menu', { name: 'More' })).toBeNull();
    // A pointer resting on a row when the grace ends gives it the hover then.
    fireEvent.click(more);
    vi.spyOn(screen.getByRole('menu', { name: 'More' }), 'getBoundingClientRect').mockReturnValue(box(300, 100, 200, 80));
    leave(more, 280, 120);
    hover(openRow, 290, 118);
    const elementFromPoint = vi.fn(() => openRow);
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: elementFromPoint });
    try {
      act(() => { vi.advanceTimersByTime(300); });
      expect(elementFromPoint).toHaveBeenCalledWith(290, 118);
      expect(screen.queryByRole('menu', { name: 'More' })).toBeNull();
    } finally {
      delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it('opens on → with its first row focused; ← and Esc go back one level, then Esc closes the menu', () => {
    const { run, onClose, more } = open();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(more);
    fireEvent.keyDown(more, { key: 'ArrowRight' });
    const hour = screen.getByRole('menuitem', { name: 'Snooze for 1 hour' });
    expect(document.activeElement).toBe(hour);
    // ↓ moves inside the submenu, and a nested one opens on Enter.
    fireEvent.keyDown(hour, { key: 'ArrowDown' });
    const down = screen.getByRole('menuitem', { name: 'Not helpful' });
    expect(document.activeElement).toBe(down);
    fireEvent.keyDown(down, { key: 'Enter' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Too noisy' }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(down);
    expect(screen.queryByRole('menu', { name: 'Not helpful' })).toBeNull();
    // A letter belongs to the panel that holds focus: O is the menu's, not the submenu's.
    fireEvent.keyDown(down, { key: 'o' });
    expect(run.open).not.toHaveBeenCalled();
    fireEvent.keyDown(down, { key: 'Escape' });
    expect(document.activeElement).toBe(more);
    expect(screen.queryByRole('menu', { name: 'More' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(more, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('takes a press inside a submenu as the menu’s own, and runs a nested choice', () => {
    const { run, onClose, more } = open();
    fireEvent.click(more);
    fireEvent.mouseDown(screen.getByRole('menuitem', { name: 'Snooze for 1 hour' }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Not helpful' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Too noisy' }));
    expect(run.noisy).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });
});
