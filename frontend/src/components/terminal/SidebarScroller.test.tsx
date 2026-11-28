import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { SidebarScroller } from './SidebarScroller';

afterEach(cleanup);

function mountList(scrollKey?: string) {
  const { container, unmount } = render(
    <SidebarScroller scrollKey={scrollKey}>
      <div style={{ height: 2000 }} />
    </SidebarScroller>,
  );
  return { view: container.querySelector('.sb-scroller__view') as HTMLElement, unmount };
}

describe('SidebarScroller', () => {
  it('reveals only the scrolling list until 700ms after its last scroll', () => {
    vi.useFakeTimers();
    try {
      const { view } = mountList();
      const other = mountList();
      const frame = view.parentElement!;
      fireEvent.pointerEnter(view);
      fireEvent.focus(view);
      expect(frame.hasAttribute('data-scrolling')).toBe(false);
      fireEvent.scroll(view);
      expect(frame.hasAttribute('data-scrolling')).toBe(true);
      expect(other.view.parentElement!.hasAttribute('data-scrolling')).toBe(false);
      vi.advanceTimersByTime(500);
      fireEvent.scroll(view);
      vi.advanceTimersByTime(699);
      expect(frame.hasAttribute('data-scrolling')).toBe(true);
      vi.advanceTimersByTime(1);
      expect(frame.hasAttribute('data-scrolling')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reopens a keyed list where it was left', () => {
    const first = mountList('reopen');
    first.view.scrollTop = 640;
    fireEvent.scroll(first.view);
    first.unmount();

    expect(mountList('reopen').view.scrollTop).toBe(640);
  });

  it('starts an unkeyed list at the top', () => {
    const first = mountList();
    first.view.scrollTop = 640;
    fireEvent.scroll(first.view);
    first.unmount();

    expect(mountList().view.scrollTop).toBe(0);
  });
});
