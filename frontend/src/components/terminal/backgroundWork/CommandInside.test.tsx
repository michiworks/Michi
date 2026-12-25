import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { BackgroundTaskInfo } from 'michi-shared';
import { CommandInside } from './CommandInside';
import { InsideContext } from './insideContext';
import { OUTPUT_POLL_MS, commandOutcome, plainOutput } from './commandOutput';

const api = vi.hoisted(() => ({ readBackgroundTaskOutput: vi.fn(), stopBackgroundTask: vi.fn() }));
vi.mock('../../../services/api/workflowRuns', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api/workflowRuns')>(),
  ...api,
}));
const feed = vi.hoisted(() => ({ tasks: [] as unknown[] }));
vi.mock('../../../state/workflowDomain', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../state/workflowDomain')>(),
  useBackgroundTasks: () => () => feed.tasks,
}));

const task = (taskId: string, patch: Partial<BackgroundTaskInfo> = {}): BackgroundTaskInfo => ({
  taskId, kind: 'shell', description: `Run ${taskId}`, command: `make ${taskId}`, status: 'running', startedAt: Date.now() - 5_000, live: true, ...patch,
});

function open(value: BackgroundTaskInfo) {
  feed.tasks = [value];
  const slot = document.createElement('div');
  document.body.append(slot);
  return render(
    <InsideContext.Provider value={{ slot, enter: vi.fn(), close: vi.fn(), onMenuOpenChange: vi.fn() }}>
      <CommandInside workspaceId="ws" nodeId="n1" taskId={value.taskId} />
    </InsideContext.Provider>,
  );
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  api.readBackgroundTaskOutput.mockReset();
  api.stopBackgroundTask.mockReset();
});

describe('CommandInside', () => {
  it('shows the command and its output, read again while it runs, and stops it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.readBackgroundTaskOutput
      .mockResolvedValueOnce({ output: '\u001b[32mPASS\u001b[0m a.test.ts\n', totalBytes: 20, truncated: false })
      .mockResolvedValue({ output: 'PASS a.test.ts\nPASS b.test.ts\n', totalBytes: 30, truncated: false });
    api.stopBackgroundTask.mockResolvedValue(undefined);
    open(task('build'));
    expect(screen.getByRole('heading', { name: 'Run build' })).toBeTruthy();
    expect(screen.getByTestId('background-work-head').textContent).toContain('Running, ');
    expect(screen.queryByText('Reading output…')).toBeNull();
    expect(await screen.findByText(/PASS a\.test\.ts/)).toBeTruthy();
    expect(screen.getByTestId('background-command-output').textContent).not.toContain('\u001b');
    expect(screen.getByText('make build')).toBeTruthy();
    expect(api.readBackgroundTaskOutput).toHaveBeenCalledWith('ws', 'n1', 'build', expect.any(AbortSignal));
    await act(async () => { await vi.advanceTimersByTimeAsync(OUTPUT_POLL_MS + 10); });
    expect(screen.getByTestId('background-command-output').textContent).toContain('PASS b.test.ts');
    fireEvent.click(screen.getByTestId('background-command-stop'));
    expect(api.stopBackgroundTask).toHaveBeenCalledWith('ws', 'n1', 'build');
    // A command is not a conversation.
    expect(screen.queryByRole('button', { name: /Open as chat/ })).toBeNull();
  });

  it("says a gone process's output cannot be read, and offers no Stop", () => {
    open(task('old', { status: 'stopped', endedAt: Date.now(), live: false, summary: 'Ended with the agent process' }));
    expect(screen.getByText(/its output is gone/)).toBeTruthy();
    expect(screen.getByTestId('background-work-head').textContent).toContain('Stopped');
    expect(screen.queryByTestId('background-command-stop')).toBeNull();
    expect(api.readBackgroundTaskOutput).not.toHaveBeenCalled();
  });

  it('says how a failed one ended', () => {
    api.readBackgroundTaskOutput.mockResolvedValue({ output: '', totalBytes: 0, truncated: false });
    open(task('tsc', { status: 'failed', endedAt: Date.now(), summary: 'Background command "tsc" failed (exit code 2)' }));
    expect(screen.getByTestId('background-work-head').getAttribute('data-state')).toBe('failed');
    expect(screen.getByText('exit 2')).toBeTruthy();
  });
});

describe('commandOutcome', () => {
  it('says the exit code, else the runtime\'s line without the command\'s description', () => {
    const ended = (summary: string) => task('x', { status: 'failed', summary });
    expect(commandOutcome(ended('Background command "Type-check" failed (exit code 2)'))).toBe('exit 2');
    expect(commandOutcome(ended('Background command "Watch" was stopped'))).toBe('was stopped');
    expect(commandOutcome(ended('Ended with the agent process'))).toBe('Ended with the agent process');
    expect(commandOutcome(task('y'))).toBeUndefined();
  });
});

describe('plainOutput', () => {
  it('drops colour and cursor sequences and lone carriage returns', () => {
    expect(plainOutput('\u001b[1;31mERR\u001b[0m\rdone\r\n\u001b]0;title\u0007ok')).toBe('ERRdone\r\nok');
  });
});
