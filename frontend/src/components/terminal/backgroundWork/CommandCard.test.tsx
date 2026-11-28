import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { BackgroundTaskInfo } from 'michi-shared';
import type { BackgroundCommandItem } from '../../../state/backgroundWork';
import { CommandCard, OUTPUT_POLL_MS, commandOutcome, plainOutput } from './CommandCard';

const api = vi.hoisted(() => ({
  readBackgroundTaskOutput: vi.fn(),
  stopBackgroundTask: vi.fn(),
}));
vi.mock('../../../services/api/workflowRuns', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api/workflowRuns')>(),
  ...api,
}));

const task = (taskId: string, patch: Partial<BackgroundTaskInfo> = {}): BackgroundTaskInfo => ({
  taskId, kind: 'shell', description: `Run ${taskId}`, command: `make ${taskId}`, status: 'running', startedAt: Date.now() - 5_000, live: true, ...patch,
});
const item = (value: BackgroundTaskInfo): BackgroundCommandItem => ({ task: value, active: value.status === 'running' });

function Harness({ items, folded = new Set<string>(), closedByDefault = false }: { items: BackgroundCommandItem[]; folded?: ReadonlySet<string>; closedByDefault?: boolean }) {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(new Set());
  return (
    <CommandCard
      items={items}
      keyOf={(entry) => entry.task.taskId}
      folded={folded}
      foldKey="fold"
      listKey="closed"
      openedKey="opened"
      closedByDefault={closedByDefault}
      openFolds={openFolds}
      onSetFold={(key, open) => setOpenFolds((current) => {
        const next = new Set(current);
        if (open) next.add(key); else next.delete(key);
        return next;
      })}
      expandedKey={expandedKey}
      onToggle={(key) => setExpandedKey((current) => (current === key ? null : key))}
      workspaceId="ws"
      nodeId="n1"
    />
  );
}

afterEach(() => {
  vi.useRealTimers();
  api.readBackgroundTaskOutput.mockReset();
  api.stopBackgroundTask.mockReset();
});

describe('CommandCard', () => {
  it('leads each row with what the command is for, not its command line', () => {
    render(<Harness items={[item(task('build')), item(task('watch', { kind: 'monitor', description: 'Wait for build' }))]} />);
    const rows = screen.getAllByTestId('background-command-row');
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining('Run build'), expect.stringContaining('Wait for build')]);
    expect(rows[1].textContent).toContain('monitor');
    expect(screen.queryByText('make build')).toBeNull();
    expect(screen.getByTestId('background-command-band').textContent).toContain('2 running');
  });

  it('reads a running command\'s output when opened, again while it runs, and stops it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.readBackgroundTaskOutput
      .mockResolvedValueOnce({ output: '\u001b[32mPASS\u001b[0m a.test.ts\n', totalBytes: 20, truncated: false })
      .mockResolvedValue({ output: 'PASS a.test.ts\nPASS b.test.ts\n', totalBytes: 30, truncated: false });
    api.stopBackgroundTask.mockResolvedValue(undefined);
    render(<Harness items={[item(task('build'))]} />);
    fireEvent.click(within(screen.getByTestId('background-command-row')).getByRole('button', { name: /Run build/ }));
    expect(await screen.findByText(/PASS a\.test\.ts/)).toBeTruthy();
    expect(screen.getByTestId('background-command-output').textContent).not.toContain('\u001b');
    expect(screen.getByText('make build')).toBeTruthy();
    expect(api.readBackgroundTaskOutput).toHaveBeenCalledWith('ws', 'n1', 'build', expect.any(AbortSignal));
    await act(async () => { await vi.advanceTimersByTimeAsync(OUTPUT_POLL_MS + 10); });
    expect(screen.getByTestId('background-command-output').textContent).toContain('PASS b.test.ts');
    fireEvent.click(screen.getByTestId('background-command-stop'));
    expect(api.stopBackgroundTask).toHaveBeenCalledWith('ws', 'n1', 'build');
  });

  it('says a gone process\'s output cannot be read, and offers no Stop', () => {
    render(<Harness items={[item(task('old', { status: 'stopped', endedAt: Date.now(), live: false, summary: 'Ended with the agent process' }))]} />);
    fireEvent.click(screen.getByRole('button', { name: /Run old/ }));
    expect(screen.getByText(/its output is gone/)).toBeTruthy();
    expect(screen.queryByTestId('background-command-stop')).toBeNull();
    expect(api.readBackgroundTaskOutput).not.toHaveBeenCalled();
  });

  it('folds finished commands behind their band while others run', () => {
    const items = [
      item(task('build')),
      item(task('a', { status: 'completed', endedAt: Date.now() })),
      item(task('b', { status: 'failed', endedAt: Date.now(), summary: 'exit code 2' })),
    ];
    render(<Harness items={items} folded={new Set(['a', 'b'])} />);
    expect(screen.getAllByTestId('background-command-row')).toHaveLength(1);
    const fold = screen.getByTestId('background-command-fold');
    expect(fold.getAttribute('aria-label')).toBe('2 finished commands, 1 failed');
    fireEvent.click(fold);
    expect(screen.getAllByTestId('background-command-row')).toHaveLength(3);
  });

  it('starts closed when none has run since the drawer opened, its failures on the band', () => {
    const items = [
      item(task('a', { status: 'completed', endedAt: Date.now() })),
      item(task('b', { status: 'failed', endedAt: Date.now(), summary: 'exit code 2' })),
    ];
    render(<Harness items={items} closedByDefault />);
    const band = screen.getByTestId('background-command-band');
    expect(band.getAttribute('aria-expanded')).toBe('false');
    expect(band.getAttribute('aria-label')).toBe('Commands, 2, 1 failed');
    expect(band.textContent).toContain('2 · 1 failed');
    expect(screen.queryAllByTestId('background-command-row')).toHaveLength(0);
    fireEvent.click(band);
    expect(band.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByTestId('background-command-row')).toHaveLength(2);
    fireEvent.click(band);
    expect(screen.queryAllByTestId('background-command-row')).toHaveLength(0);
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
