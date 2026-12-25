import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotFace } from './BotFace';

const reduced = (matches: boolean) => vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
const face = (ui: React.ReactElement) => render(ui).container.querySelector('.bot-face')!;
/** Whether the eyes do anything in a minute. */
const moves = (el: Element) => {
  for (let i = 0; i < 600; i++) {
    act(() => { vi.advanceTimersByTime(100); });
    if (el.hasAttribute('data-act')) return true;
  }
  return false;
};

beforeEach(() => { vi.useFakeTimers(); reduced(false); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('BotFace', () => {
  it('blinks or glances now and then', () => {
    expect(moves(face(<BotFace seed="Travel#0" hue={0} size={40} />))).toBe(true);
  });

  it('holds still when small, under reduced motion, in a hidden page, and with its eyes shut', () => {
    expect(moves(face(<BotFace seed="Travel#0" hue={0} size={20} />))).toBe(false);
    expect(moves(face(<BotFace seed="Travel#0" hue={0} size={40} mood="asleep" />))).toBe(false);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    expect(moves(face(<BotFace seed="Travel#0" hue={0} size={40} />))).toBe(false);
    hidden.mockRestore();
    reduced(true);
    expect(moves(face(<BotFace seed="Travel#0" hue={0} size={40} />))).toBe(false);
  });

  it('opens the eyes wider below 20px', () => {
    const width = (size: number) => Number(face(<BotFace seed="Travel#0" hue={0} size={size} />).querySelector('mask ellipse')!.getAttribute('rx'));
    expect(width(16)).toBeGreaterThan(width(20) * 1.5);
  });

  it('gives each face its own eye holes, and Michi its own mark', () => {
    const { container } = render(<><BotFace seed="a" hue={0} /><BotFace seed="b" hue={0} /><BotFace seed="" hue={0} builtin /></>);
    expect(new Set([...container.querySelectorAll('mask')].map((mask) => mask.id)).size).toBe(2);
    expect(container.querySelectorAll('[data-companion-glyph]')).toHaveLength(1);
  });
});
