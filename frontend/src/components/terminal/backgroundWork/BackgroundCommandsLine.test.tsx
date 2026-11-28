import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { BackgroundTaskInfo } from 'michi-shared';
import { BackgroundCommandsLineView, COMMAND_DONE_HOLD_MS } from './BackgroundCommandsLine';
import { OPEN_BACKGROUND_WORK_EVENT, type OpenBackgroundWorkDetail } from './backgroundWorkEvents';

const START = Date.UTC(2026, 10, 26, 5, 0, 0);
const task = (taskId: string, patch: Partial<BackgroundTaskInfo> = {}): BackgroundTaskInfo => ({
  taskId, kind: 'shell', description: `Run ${taskId}`, command: `make ${taskId}`, status: 'running', startedAt: START, live: true, ...patch,
});
const line = () => screen.queryByTestId('background-commands-line');

afterEach(() => { vi.useRealTimers(); });

describe('BackgroundCommandsLineView', () => {
  it('names one running command with its elapsed time and opens the drawer on it', () => {
    vi.useFakeTimers({ now: START + 192_000 });
    const opened: OpenBackgroundWorkDetail[] = [];
    const listener = (event: Event) => opened.push((event as CustomEvent<OpenBackgroundWorkDetail>).detail);
    window.addEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
    render(<BackgroundCommandsLineView nodeId="n1" tasks={[task('build', { description: 'Full build' })]} streaming={false} />);
    expect(line()?.textContent).toBe('Full build3m 12s');
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(line()?.textContent).toBe('Full build3m 14s');
    fireEvent.click(screen.getByRole('button', { name: 'Full build running. Show in Background work' }));
    window.removeEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
    expect(opened).toEqual([{ nodeId: 'n1', focus: { kind: 'command', taskId: 'build' } }]);
  });

  it('counts several running commands, leaves out ended ones, and hides while a turn streams', () => {
    const tasks = [task('a'), task('b', { kind: 'monitor' }), task('c', { status: 'failed', endedAt: START + 1 })];
    const view = render(<BackgroundCommandsLineView nodeId="n1" tasks={tasks} streaming={false} />);
    expect(line()?.textContent).toBe('2 commandsRun a, Run b');
    view.rerender(<BackgroundCommandsLineView nodeId="n1" tasks={tasks} streaming />);
    expect(line()).toBeNull();
  });

  it('shows a check for a while when its commands completed, and goes at once when one failed', () => {
    vi.useFakeTimers({ now: START + 60_000 });
    const view = render(<BackgroundCommandsLineView nodeId="n1" tasks={[task('a')]} streaming={false} />);
    view.rerender(<BackgroundCommandsLineView nodeId="n1" tasks={[task('a', { status: 'completed', endedAt: START + 61_000 })]} streaming={false} />);
    expect(line()?.dataset.state).toBe('done');
    expect(line()?.textContent).toBe('Run a1m 1s');
    act(() => { vi.advanceTimersByTime(COMMAND_DONE_HOLD_MS); });
    expect(line()).toBeNull();

    view.rerender(<BackgroundCommandsLineView nodeId="n1" tasks={[task('b')]} streaming={false} />);
    view.rerender(<BackgroundCommandsLineView nodeId="n1" tasks={[task('b', { status: 'failed', endedAt: START + 62_000 })]} streaming={false} />);
    expect(line()).toBeNull();
  });
});
