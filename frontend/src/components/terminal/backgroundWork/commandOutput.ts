import { useEffect, useState } from 'react';
import type { BackgroundTaskInfo, BackgroundTaskOutput } from 'michi-shared';
import { readBackgroundTaskOutput } from '../../../services/api/workflowRuns';

/**
 * A background command's words and output, for the Background work drawer
 * and the conversation's own row (AtWorkCard): what it is called, how it
 * ended, and the end of what it printed, read from the agent's process.
 * A process that has ended (`live` false) can no longer be read.
 */

/** How often the output of a running command is read. */
export const OUTPUT_POLL_MS = 1_500;

/** Escape sequences the command printed (colours, cursor moves): the output is shown as plain text. */
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]|\r(?!\n)/g;

export function plainOutput(text: string): string {
  return text.replace(ESCAPES, '');
}

export function kib(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
}

/**
 * The row's word on how a command ended: its exit code when the runtime's
 * line names one, else that line without the command's own description,
 * which the row already leads with.
 */
export function commandOutcome(task: BackgroundTaskInfo): string | undefined {
  const summary = task.summary;
  if (!summary) return undefined;
  const code = /\(exit code (-?\d+)\)/.exec(summary);
  if (code) return `exit ${code[1]}`;
  return summary.replace(/^Background command ".*?"\s*/, '') || summary;
}

export function commandTitle(task: BackgroundTaskInfo): string {
  return task.description || task.command || (task.kind === 'monitor' ? 'Monitor' : 'Command');
}

export type OutputState =
  | { phase: 'loading' }
  | { phase: 'ready'; output: BackgroundTaskOutput }
  | { phase: 'failed'; message: string; output?: BackgroundTaskOutput };

/** Reads the output while mounted: once, then every OUTPUT_POLL_MS while the command runs. */
export function useCommandOutput(workspaceId: string, nodeId: string, task: BackgroundTaskInfo, active: boolean): OutputState | null {
  const [state, setState] = useState<OutputState | null>(task.live === false ? null : { phase: 'loading' });
  const readable = task.live !== false;
  useEffect(() => {
    if (!readable) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const read = () => {
      readBackgroundTaskOutput(workspaceId, nodeId, task.taskId, controller.signal).then(
        (output) => { if (!stopped) setState({ phase: 'ready', output }); },
        (error: unknown) => {
          if (stopped) return;
          const message = error instanceof Error ? error.message : String(error);
          setState((previous) => ({ phase: 'failed', message, output: previous?.phase === 'ready' ? previous.output : previous?.phase === 'failed' ? previous.output : undefined }));
        },
      ).finally(() => {
        if (!stopped && active) timer = setTimeout(read, OUTPUT_POLL_MS);
      });
    };
    read();
    return () => {
      stopped = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [workspaceId, nodeId, task.taskId, active, readable]);
  return readable ? state : null;
}

