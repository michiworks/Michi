import { afterEach, describe, expect, it, vi } from 'vitest';
import { readBefore, settleNewVersion, sharedEnds } from './filePlace';

/** A scroller 100px tall whose lines are 20px each, as a browser would lay them out. */
function scrollerOf(lines: string[], scrollTop: number) {
  const scroller = document.createElement('div');
  const fill = (next: string[]) => {
    scroller.replaceChildren(...next.map((text) => {
      const line = document.createElement('span');
      line.className = 'file-line';
      line.textContent = text;
      return line;
    }));
  };
  fill(lines);
  scroller.scrollTop = scrollTop;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const index = Array.from(scroller.children).indexOf(this);
    const top = index < 0 ? 0 : index * 20 - scroller.scrollTop;
    return { top, bottom: top + (index < 0 ? 100 : 20), height: index < 0 ? 100 : 20 } as DOMRect;
  });
  const tinted: string[] = [];
  HTMLElement.prototype.animate = function (this: HTMLElement) { tinted.push(this.textContent!); return {} as Animation; };
  return { scroller, fill, tinted };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
});

const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index}`);

describe('a new version of a file on screen', () => {
  it('knows what two versions share at each end', () => {
    expect(sharedEnds(['a', 'b', 'c'], ['a', 'x', 'y', 'c'])).toEqual({ prefix: 1, suffix: 1 });
    expect(sharedEnds(['a', 'a'], ['a', 'a', 'a'])).toEqual({ prefix: 2, suffix: 0 });
    expect(sharedEnds(['a'], ['a'])).toEqual({ prefix: 1, suffix: 0 });
  });

  it('keeps the line being read where it was when lines come in above it', () => {
    const before = numbered(50);
    const { scroller, fill } = scrollerOf(before, 410);
    const seen = readBefore(scroller);
    fill(['new 1', 'new 2', 'new 3', ...before]);
    settleNewVersion(scroller, seen)();
    expect(scroller.scrollTop).toBe(470);
  });

  it('keeps it there between two changes, by the lines around it, and by the next one when it is itself changed', () => {
    const before = numbered(50).flatMap((line) => [line, '}']);
    const { scroller, fill } = scrollerOf(before, 410);
    const seen = readBefore(scroller);
    const after = [...before];
    after.splice(60, 1, 'changed below');
    after.splice(2, 0, 'new 1', '}', 'new 2');
    fill(after);
    settleNewVersion(scroller, seen)();
    expect(scroller.scrollTop).toBe(470);
    // The line at the top is gone: the one under it holds the view instead.
    const again = readBefore(scroller);
    after.splice(23, 1, 'changed at the top');
    after.splice(0, 1);
    fill(after);
    settleNewVersion(scroller, again)();
    expect(scroller.scrollTop).toBe(450);
  });

  it('stays at the top when that is where the reader is', () => {
    const before = numbered(50);
    const { scroller, fill } = scrollerOf(before, 0);
    const seen = readBefore(scroller);
    fill(['new 1', ...before]);
    settleNewVersion(scroller, seen)();
    expect(scroller.scrollTop).toBe(0);
  });

  it('tints the changed lines in view, and no blank, moved or unseen one', () => {
    const before = numbered(50);
    const { scroller, fill, tinted } = scrollerOf(before, 200);
    const seen = readBefore(scroller);
    const after = [...before];
    after.splice(11, 2, 'changed', '', 'line 11');
    after[40] = 'changed out of view';
    fill(after);
    settleNewVersion(scroller, seen)();
    expect(tinted).toEqual(['changed']);
  });
});
