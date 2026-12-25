import { act, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SteadyFrame } from './SteadyFrame';

const frames = () => [...document.querySelectorAll<HTMLIFrameElement>('iframe')];
const says = (frame: HTMLIFrameElement, data: Record<string, unknown>) => act(() => {
  window.dispatchEvent(new MessageEvent('message', { data: { michiNotes: 1, ...data }, source: frame.contentWindow }));
});
const draw = (srcdoc: string) => <SteadyFrame srcdoc={srcdoc} title="page" frameRef={() => {}} onLoad={() => {}} />;
afterEach(() => { vi.useRealTimers(); });

it('keeps the old document on screen until the new one is painted where the old one was scrolled', () => {
  const view = render(draw('one'));
  const [first] = frames();
  says(first!, { type: 'scrolled', places: [{ selector: '', x: 0, y: 420 }] });
  view.rerender(draw('two'));
  expect(frames().map((frame) => [frame.srcdoc, frame.hasAttribute('data-next')])).toEqual([['one', false], ['two', true]]);
  expect(frames()[0]).toBe(first);
  const next = frames()[1]!, post = vi.spyOn(next.contentWindow!, 'postMessage');
  says(next, { type: 'ready' });
  expect(post).toHaveBeenCalledWith({ michiNotes: 1, type: 'settle', places: [{ selector: '', x: 0, y: 420 }] }, '*');
  says(next, { type: 'settled' });
  // The same element: a frame made again would load again.
  expect(frames()).toEqual([next]);
  expect(next.hasAttribute('data-next')).toBe(false);
});

it('drops a document no longer wanted, and shows one that never says it is ready', () => {
  vi.useFakeTimers();
  const view = render(draw('one'));
  const [first] = frames();
  view.rerender(draw('two'));
  view.rerender(draw('one'));
  expect(frames()).toEqual([first]);
  view.rerender(draw('three'));
  act(() => { vi.advanceTimersByTime(3_000); });
  expect(frames().map((frame) => frame.srcdoc)).toEqual(['three']);
});
