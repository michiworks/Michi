import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusPaneComposer } from './paneFocus';

function mountPane() {
  document.body.innerHTML = `
    <div class="terminal-pane">
      <div class="transcript"><p id="inside">text</p></div>
      <div class="terminal-composer"><div role="textbox" contenteditable="true"></div></div>
    </div>`;
  const editor = document.querySelector<HTMLElement>('[role="textbox"]')!;
  return { inside: document.getElementById('inside')!, editor, focus: vi.spyOn(editor, 'focus') };
}

describe('focusPaneComposer', () => {
  afterEach(() => {
    delete (window as { visualViewport?: unknown }).visualViewport;
    document.body.innerHTML = '';
  });

  it('focuses the composer without scrolling when no on-screen keyboard is up', () => {
    const { inside, editor, focus } = mountPane();
    expect(focusPaneComposer(inside)).toBe(true);
    expect(document.activeElement).toBe(editor);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('lets the browser reveal the composer while the on-screen keyboard is up', () => {
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight - 300, offsetTop: 300, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
    const { inside, focus } = mountPane();
    expect(focusPaneComposer(inside)).toBe(true);
    expect(focus).toHaveBeenCalledWith({ preventScroll: false });
  });
});
