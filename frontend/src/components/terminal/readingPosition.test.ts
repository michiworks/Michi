import { afterEach, describe, expect, it, vi } from 'vitest';
import { readingPagesAdded, readReadingPosition, readingBlockRedrawn, readingPositionShift } from './readingPosition';

function transcript() {
  const el = document.createElement('div');
  el.innerHTML = '<div><article data-msg-id="before"><p>Repeated words</p></article><article data-msg-id="reply"><p>Working</p><p>Repeated words</p><p>After</p></article></div>';
  document.body.append(el);
  Object.defineProperties(el, {
    clientWidth: { value: 600 }, clientHeight: { value: 400 }, scrollHeight: { value: 2000, configurable: true },
  });
  el.scrollTop = 700;
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ top: 100 } as DOMRect);
  const frames = el.querySelectorAll<HTMLElement>('article');
  vi.spyOn(frames[0], 'getBoundingClientRect').mockReturnValue({ top: -400, bottom: 0 } as DOMRect);
  vi.spyOn(frames[1], 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 700 } as DOMRect);
  const layout = (p: HTMLElement, top: number, height = 100) => {
    Object.defineProperty(p, 'offsetHeight', { value: height, configurable: true });
    vi.spyOn(p, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + height, height } as DOMRect);
  };
  const blocks = frames[1].querySelectorAll<HTMLElement>('p');
  layout(blocks[0], 0, 80);
  layout(blocks[1], 80);
  layout(blocks[2], 180);
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => blocks[1] });
  return { el, frame: frames[1], blocks, layout };
}
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  delete (document as Partial<Document>).elementFromPoint;
});

describe('reading position', () => {
  it('finds the passage again in its message once it is drawn in another element', () => {
    const { el, frame, blocks, layout } = transcript();
    const position = readReadingPosition(el)!;
    expect(position.block).toBe(blocks[1]);
    const replacement = blocks[1].cloneNode(true) as HTMLElement;
    blocks[1].replaceWith(replacement);
    layout(replacement, 240);
    expect(readingBlockRedrawn(position)).toBe(true);
    expect(readingPositionShift(el, position, false)).toBe(160);
    frame.remove();
    expect(readingPositionShift(el, position, false)).toBe(0);
  });

  it('of passages that start alike, takes the one that was read', () => {
    const { el, frame, blocks, layout } = transcript();
    const part = document.createElement('section');
    const later = blocks[1].cloneNode(true) as HTMLElement;
    part.append(blocks[1], blocks[2], later);
    frame.append(part);
    layout(later, 400);
    const position = readReadingPosition(el)!;
    expect(position.block).toBe(blocks[1]);
    const again = part.cloneNode(true) as HTMLElement;
    part.replaceWith(again);
    const [read, , other] = Array.from(again.querySelectorAll('p'));
    layout(read, 240);
    layout(other, 560);
    expect(readingPositionShift(el, position, false)).toBe(160);
  });

  it('keeps the line of a paragraph that was drawn again with more text below it', () => {
    const { el, blocks, layout } = transcript();
    const position = readReadingPosition(el)!;
    const replacement = blocks[1].cloneNode(true) as HTMLElement;
    blocks[1].replaceWith(replacement);
    layout(replacement, 80, 400);
    expect(readingPositionShift(el, position, false)).toBe(0);
  });

  it('tells older messages drawn above, and the line they moved', () => {
    const { el, frame, blocks, layout } = transcript();
    const position = readReadingPosition(el)!;
    expect(readingPagesAdded(el, position)).toBe(false);
    const older = document.createElement('article');
    older.dataset.msgId = 'older';
    frame.parentElement!.prepend(older);
    layout(blocks[1], 480);
    expect(readingPagesAdded(el, position)).toBe(true);
    expect(readingPositionShift(el, position, false)).toBe(400);
  });

  it('takes the next passage between two', () => {
    const { el, frame, blocks } = transcript();
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => frame });
    expect(readReadingPosition(el)!.block).toBe(blocks[1]);
  });

  it('keeps following at the bottom', () => {
    const { el } = transcript();
    el.scrollTop = 1600;
    const position = readReadingPosition(el)!;
    expect(position.atEnd).toBe(true);
    Object.defineProperty(el, 'scrollHeight', { value: 2300 });
    expect(readingPositionShift(el, position, true)).toBe(300);
  });
});
