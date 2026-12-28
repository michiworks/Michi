import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ComposerShell } from '../components/terminal/ComposerShell';
import { useSessionPrewarm } from './useSessionPrewarm';
import { prewarmSession } from '../services/api/sessions';
import type { ChatNodeState } from './chatTypes';

vi.mock('../services/api/sessions', () => ({ prewarmSession: vi.fn(async () => {}) }));
const nodes = { current: {} as Record<string, ChatNodeState> };
const readNode = (id: string): ChatNodeState | undefined => nodes.current[id];
const bound = { current: new Set<string>() };
const boundAt = { current: new Map<string, number>() };
const originalWidth = window.innerWidth;
function Pane({ id }: { id: string }) {
  const prewarm = useSessionPrewarm(readNode, bound, boundAt);
  return <ComposerShell collapsible onInputActivity={() => prewarm(id)}
    input={<textarea aria-label={id} />} />;
}

beforeEach(() => {
  vi.mocked(prewarmSession).mockClear();
  vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  nodes.current = {
    a: { id: 'a', chatId: 'a', projectId: 'remote-workspace', status: 'idle', messages: [] } as unknown as ChatNodeState,
    b: { id: 'b', chatId: 'b', projectId: 'local-workspace', status: 'idle', messages: [] } as unknown as ChatNodeState,
  };
  bound.current.clear();
  boundAt.current.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
});

it.each([1440, 390])('focus and input share one prewarm per node for 30 seconds at width %s', (width) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  const view = render(<Pane id="a" />);
  act(() => screen.getByLabelText('a').focus());
  fireEvent.input(screen.getByLabelText('a'), { target: { value: 'hi' } });
  expect(prewarmSession).toHaveBeenCalledTimes(1);
  expect(prewarmSession).toHaveBeenLastCalledWith('a', 'remote-workspace');
  view.rerender(<Pane id="b" />);
  fireEvent.input(screen.getByLabelText('b'));
  expect(prewarmSession).toHaveBeenCalledTimes(2);
  view.rerender(<Pane id="a" />);
  vi.mocked(Date.now).mockReturnValue(1_030_000);
  fireEvent.input(screen.getByLabelText('a'));
  expect(prewarmSession).toHaveBeenCalledTimes(3);
});

it('skips streaming, already bound, new, and archived conversations, without consuming the window', () => {
  render(<Pane id="a" />);
  nodes.current.a.status = 'streaming';
  fireEvent.input(screen.getByLabelText('a'));
  nodes.current.a.status = 'idle';
  bound.current.add('a');
  boundAt.current.set('a', Date.now());
  fireEvent.input(screen.getByLabelText('a'));
  bound.current.clear();
  nodes.current.a.chatId = null;
  fireEvent.input(screen.getByLabelText('a'));
  nodes.current.a.chatId = 'a';
  nodes.current.a.deletedAt = 1;
  fireEvent.input(screen.getByLabelText('a'));
  expect(prewarmSession).not.toHaveBeenCalled();
  nodes.current.a.deletedAt = undefined;
  fireEvent.input(screen.getByLabelText('a'));
  expect(prewarmSession).toHaveBeenCalledTimes(1);
});

it('prewarms a historical binding after idle release or backend reconnect', () => {
  bound.current.add('a');
  boundAt.current.set('a', Date.now());
  render(<Pane id="a" />);
  fireEvent.input(screen.getByLabelText('a'));
  expect(prewarmSession).not.toHaveBeenCalled();
  vi.mocked(Date.now).mockReturnValue(4_600_000);
  fireEvent.input(screen.getByLabelText('a'));
  expect(prewarmSession).toHaveBeenCalledTimes(1);
  vi.mocked(Date.now).mockReturnValue(4_630_000);
  boundAt.current.set('a', Date.now());
  boundAt.current.clear(); // The connection's background feed reconnected.
  fireEvent.input(screen.getByLabelText('a'));
  expect(prewarmSession).toHaveBeenCalledTimes(2);
});

it('ignores background request failures and toolbar focus', async () => {
  vi.mocked(prewarmSession).mockRejectedValueOnce(new Error('offline'));
  render(<Pane id="a" />);
  fireEvent.focus(document.querySelector('.terminal-composer')!);
  expect(prewarmSession).not.toHaveBeenCalled();
  fireEvent.input(screen.getByLabelText('a'));
  await act(async () => {});
  expect(prewarmSession).toHaveBeenCalledTimes(1);
});
