import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { BackgroundTaskInfo } from 'michi-shared';
import { isBackgroundTaskRunning } from 'michi-shared';
import { useBackgroundTasks } from '../../../state/workflowDomain';
import { stopBackgroundTask } from '../../../services/api/workflowRuns';
import { Button } from '../../ui/controls';
import { LoadingNote } from '../../ui/Loading';
import { useOverlayRead } from '../../ui/useOverlayRead';
import { commandOutcome, commandTitle, kib, plainOutput, useCommandOutput, type OutputState } from './commandOutput';
import { InsideBody, InsideHead, StatusLine } from './InsideBody';
import { HeaderActions } from './insideContext';
import { WorkClock, WorkTime } from './workClock';
import type { WorkState } from './workItems';

/** One background command: its line, and the end of what it prints as it prints it. */
export function CommandInside({ workspaceId, nodeId, taskId }: { workspaceId: string; nodeId: string; taskId: string }) {
  const task = useBackgroundTasks()(workspaceId, nodeId)?.find((entry) => entry.taskId === taskId);
  if (!task) return <InsideBody testId="background-work-command"><p className="bgw-empty">This command is no longer here</p></InsideBody>;
  return <Command workspaceId={workspaceId} nodeId={nodeId} task={task} />;
}

function Command({ workspaceId, nodeId, task }: { workspaceId: string; nodeId: string; task: BackgroundTaskInfo }) {
  const active = isBackgroundTaskRunning(task);
  const output = useCommandOutput(workspaceId, nodeId, task, active);
  const [stop, setStop] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const onStop = useCallback(() => {
    setStop({ busy: true });
    stopBackgroundTask(workspaceId, nodeId, task.taskId).then(
      () => setStop({ busy: false }),
      (error: unknown) => setStop({ busy: false, error: error instanceof Error ? error.message : String(error) }),
    );
  }, [workspaceId, nodeId, task.taskId]);
  const state: WorkState = active ? 'running' : task.status === 'failed' ? 'failed' : task.status === 'stopped' ? 'stopped' : 'done';
  const took = !active && task.endedAt !== undefined && task.startedAt !== undefined ? Math.max(0, task.endedAt - task.startedAt) : undefined;
  const timed = active ? task.startedAt !== undefined : took !== undefined;
  const outcome = active ? undefined : commandOutcome(task);
  return (
    <WorkClock ticking={active}>
      {active && task.live !== false && (
        <HeaderActions><Button variant="ghost" className="bgw-stop" busy={stop.busy} busyLabel="Stopping…" onClick={onStop} data-testid="background-command-stop">Stop</Button></HeaderActions>
      )}
      {stop.error && <div role="alert" className="bgw-notice bgw-error">{stop.error}</div>}
      <InsideBody testId="background-work-command">
        <InsideHead kind="command" seed={task.taskId} state={state} title={commandTitle(task)}
          status={<StatusLine state={state} time={timed && <WorkTime active={active} startedAt={task.startedAt} durationMs={took} />} />} />
        {task.command && <pre className="bgw-command"><span aria-hidden>$ </span>{task.command}</pre>}
        <OutputView state={output} active={active} />
        {outcome && <p className={state === 'failed' ? 'bgw-error' : 'bgw-note'}>{outcome}</p>}
      </InsideBody>
    </WorkClock>
  );
}

function OutputView({ state, active }: { state: OutputState | null; active: boolean }) {
  const read = useOverlayRead(state?.phase === 'loading');
  const ref = useRef<HTMLPreElement>(null);
  const output = state?.phase === 'ready' ? state.output : state?.phase === 'failed' ? state.output : undefined;
  const text = output ? plainOutput(output.output) : '';
  // Follow the end while the reader is there; leave them where they scrolled to otherwise.
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const pre = ref.current;
    if (pre && atEnd.current) pre.scrollTop = pre.scrollHeight;
  }, [text]);
  if (!state) return <p className="bgw-note">The agent process that ran it has ended; its output is gone.</p>;
  if (state.phase === 'loading') return <LoadingNote style={{ fontSize: 'var(--fs-sm)' }} label={read.showLabel ? 'Reading output…' : ''} />;
  return (
    <>
      {output && (
        <pre ref={ref} className={`bgw-output bgw-output--live term-scrollbar${read.arrived ? ' overlay-read-arrived' : ''}`} data-testid="background-command-output" tabIndex={0} aria-label="Command output"
          onScroll={(event) => { const pre = event.currentTarget; atEnd.current = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24; }}>
          {text || <span className="bgw-output__none">{active ? 'No output yet' : 'No output'}</span>}
        </pre>
      )}
      {output?.truncated && <p className="bgw-note">Last {kib(new TextEncoder().encode(output.output).length)} of {kib(output.totalBytes)}</p>}
      {state.phase === 'failed' && <p role="status" className="bgw-error">{state.message}</p>}
    </>
  );
}
