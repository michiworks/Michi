import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerUiNode } from 'michi-shared';
import { AnswerUiView } from './AnswerUiView';

const el = (t: string, p: Record<string, unknown> = {}, ...c: AnswerUiNode[]) => ({ t, p, c }) as unknown as AnswerUiNode;
const text = (s: string) => el('Text', {}, s);
const arriving = (s: string) => screen.getByText(s).closest('[data-arriving]');
const delay = (s: string) => (arriving(s) as HTMLElement | null)?.style.getPropertyValue('--aui-delay');
type Program = { arrivals: Map<string, number>; arriving: boolean };
const view = (program: Program, ...nodes: AnswerUiNode[]) => <AnswerUiView send={vi.fn()} nodes={nodes} program={program} />;

describe('a part of an interface arriving', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('comes in when the stream draws it, and only then', () => {
    const program = { arrivals: new Map(), arriving: true };
    const { rerender } = render(view(program, el('Stack', {}, text('one'), text('two'))));
    // The layout around them places them; it does not move itself.
    expect(document.querySelector('.aui-stack')?.hasAttribute('data-arriving')).toBe(false);
    expect([delay('one'), delay('two')]).toEqual(['0ms', '40ms']);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(document.querySelector('[data-arriving]')).toBeNull();
    rerender(view(program, el('Stack', {}, text('one'), text('two'), text('three'))));
    expect(arriving('one')).toBeNull();
    expect(delay('three')).toBe('0ms');
  });

  it('brings what a card already holds in with it, and what joins it later on its own', () => {
    const program = { arrivals: new Map(), arriving: true };
    const { rerender } = render(view(program, el('Card', { title: 'Seattle' }, text('one'))));
    expect(document.querySelectorAll('[data-arriving]')).toHaveLength(1);
    expect(arriving('one')?.className).toBe('aui-card');
    rerender(view(program, el('Card', { title: 'Seattle' }, text('one'), text('two'))));
    expect(arriving('two')?.className).toBe('aui-text');
  });

  it('carries on where it was when the end of the stream mounts the block again', () => {
    const program = { arrivals: new Map(), arriving: true };
    const first = render(view(program, text('old')));
    act(() => { vi.advanceTimersByTime(1500); });
    first.rerender(view(program, text('old'), text('new')));
    act(() => { vi.advanceTimersByTime(200); });
    first.unmount();
    render(view(program, text('old'), text('new'), text('last')));
    expect(arriving('old')).toBeNull();
    expect(delay('new')).toBe('-200ms');
    expect(delay('last')).toBe('0ms');
  });

  it('is just there in an answer that is not being written, and for what the reader’s own move draws', () => {
    const read = render(view({ arrivals: new Map(), arriving: false }, text('one')));
    expect(arriving('one')).toBeNull();
    read.unmount();
    const program = { arrivals: new Map(), arriving: true };
    const { rerender } = render(view(program, text('one')));
    act(() => { vi.advanceTimersByTime(2000); });
    program.arriving = false;
    rerender(view(program, text('one'), text('two')));
    expect(arriving('two')).toBeNull();
  });
});
