import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AnimatePresence } from 'motion/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DbMenuItem, DbPopover } from './DbPopover';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('DbPopover positioning', () => {
  it('remeasures on scroll, viewport resize and observed content growth without dismissing', () => {
    let observeCallback: () => void = () => {};
    const disconnect = vi.fn();
    const observed: Element[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { observeCallback = callback; }
      observe(target: Element) { observed.push(target); }
      disconnect = disconnect;
    });
    const view = render(<button>Properties</button>);
    const anchor = screen.getByRole('button');
    let top = 100;
    let height = 100;
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => ({ left: 100, right: 140, top, bottom: top + 20, width: 40, height: 20, x: 100, y: top, toJSON() {} }));
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
      return this.classList.contains('michi-db-pop') ? { left: 0, right: 240, top: 0, bottom: height, width: 240, height, x: 0, y: 0, toJSON() {} } : original.call(this);
    });
    const close = vi.fn();
    view.rerender(<><button>Properties</button><DbPopover anchor={anchor} label="Properties" onClose={close}><button>Add rule</button></DbPopover></>);
    const panel = screen.getByRole('dialog');
    expect(panel.style.top).toBe('124px');
    expect(observed).toEqual([anchor, panel]);
    top = 200;
    fireEvent.scroll(window);
    expect(panel.style.top).toBe('224px');
    top = 500;
    fireEvent.resize(window);
    expect(panel.style.top).toBe('524px');
    height = 400;
    act(() => observeCallback());
    expect(panel.style.top).toBe('96px');
    expect(close).not.toHaveBeenCalled();
    view.unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});

describe('DbPopover focus', () => {
  function Menus() {
    const [outer, setOuter] = React.useState<HTMLElement | null>(null);
    const [inner, setInner] = React.useState<HTMLElement | null>(null);
    return <>
      <button type="button" onClick={(event) => setOuter(event.currentTarget)}>Status</button>
      {outer && (
        <DbPopover anchor={outer} label="Status column" role="menu" onClose={() => setOuter(null)}>
          <DbMenuItem label="Type" onSelect={(item) => setInner(item)} />
          {inner && (
            <DbPopover anchor={inner} label="Column type" role="menu" onClose={() => setInner(null)}>
              <DbMenuItem label="Number" onSelect={() => { setInner(null); setOuter(null); }} />
            </DbPopover>
          )}
        </DbPopover>
      )}
    </>;
  }

  it('gives focus back to the anchor when a choice closes it, also from a panel nested in it', async () => {
    render(<Menus />);
    const status = screen.getByRole('button', { name: 'Status' });
    fireEvent.click(status);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Type' }));
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Number' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Number' }));
    await act(async () => {});
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(status);
  });

  it('takes focus once it is shown: a browser gives a hidden control none', () => {
    const shown: string[] = [];
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) {
      const panel = this.closest<HTMLElement>('.michi-db-pop');
      if (panel) shown.push(panel.style.visibility);
      focus.call(this, options);
    });
    render(<Menus />);
    fireEvent.click(screen.getByRole('button', { name: 'Status' }));
    expect(shown).toEqual(['']);
  });

  it('gives focus back while the closed panel is still fading out', async () => {
    // Strict mode sets every effect up twice: the first cleanup is not a close.
    const panel = (open: boolean) => <React.StrictMode>
      <button type="button">Sort</button>
      <AnimatePresence>{open && <DbPopover anchor={screen.getByRole('button', { name: 'Sort' })} label="Sort" onClose={vi.fn()}><input aria-label="Value" /></DbPopover>}</AnimatePresence>
    </React.StrictMode>;
    const view = render(panel(false));
    view.rerender(panel(true));
    const field = screen.getByRole('textbox', { name: 'Value' });
    await act(async () => {});
    expect(document.activeElement).toBe(field);
    view.rerender(panel(false));
    expect(field.isConnected).toBe(true);
    await act(async () => {});
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sort' }));
  });

  it('gives focus back to what had it when a panel opened at a point closes', async () => {
    const view = render(<button type="button">Board</button>);
    const tab = screen.getByRole('button', { name: 'Board' });
    tab.focus();
    const panel = (open: boolean) => <>
      <button type="button">Board</button>
      {open && <DbPopover anchor={{ x: 40, y: 40 }} label="Board view" role="menu" onClose={vi.fn()}><DbMenuItem label="Duplicate" onSelect={vi.fn()} /></DbPopover>}
    </>;
    view.rerender(panel(true));
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Duplicate' }));
    view.rerender(panel(false));
    await act(async () => {});
    expect(document.activeElement).toBe(tab);
  });
});
