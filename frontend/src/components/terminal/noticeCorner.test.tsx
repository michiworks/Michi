import { render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useNoticeCornerBelow, useNoticeCornerBeside } from './noticeCorner';

const inset = () => document.documentElement.style.getPropertyValue('--shell-notices-inset');

function Panel({ on, left }: { on: boolean; left: number }) {
  const ref = useRef<HTMLElement>(null);
  useNoticeCornerBeside(ref, on);
  return <div>{on && <aside ref={(element) => {
    ref.current = element;
    if (element) element.getBoundingClientRect = () => ({ left, right: left + 340, width: 340, top: 44, bottom: 900, height: 856, x: left, y: 44, toJSON: () => ({}) });
  }} />}</div>;
}

describe('useNoticeCornerBeside', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('seats the notice corner left of a panel docked at the right of the page, and lets it back to the edge once the panel is gone', () => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
    expect(inset()).toBe('');
    const view = render(<Panel on left={1100} />);
    // From the window's right edge to the panel's left one: the panel's width, and any panel docked beside it.
    expect(inset()).toBe('340px');
    view.rerender(<Panel on={false} left={1100} />);
    expect(inset(), 'the panel closed').toBe('');
    view.rerender(<Panel on left={600} />);
    expect(inset()).toBe('840px');
    view.unmount();
    expect(inset(), 'the page left').toBe('');
  });
});

function Page({ head }: { head: number }) {
  useNoticeCornerBelow(head);
  return null;
}

describe('useNoticeCornerBelow', () => {
  const clear = () => document.documentElement.style.getPropertyValue('--shell-notices-clear');

  it('starts the corner below the page’s head while the page has one there', () => {
    const view = render(<Page head={60} />);
    expect(clear()).toBe('60px');
    view.rerender(<Page head={0} />);
    expect(clear(), 'a wide window: nothing under the corner').toBe('');
    view.rerender(<Page head={48} />);
    view.unmount();
    expect(clear(), 'the page left').toBe('');
  });
});
