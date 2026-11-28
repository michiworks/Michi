import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { isBackgroundTaskRunning, type BackgroundTaskInfo } from 'michi-shared';
import { useNow } from '../../../hooks/useNow';
import { useBackgroundTasks } from '../../../state/workflowDomain';
import { CheckIcon, ChevronRightIcon } from '../icons';
import { formatElapsedMs } from '../toolCallGrouping/toolDuration';
import { commandTitle } from './CommandCard';
import { openBackgroundWork } from './backgroundWorkEvents';
import './BackgroundCommandsLine.css';

/** How long a command that finished while the chat sat idle shows its check before the line goes. */
export const COMMAND_DONE_HOLD_MS = 1_200;

/**
 * The commands an agent left running in the background (Claude's
 * `run_in_background`, Monitor), as one line under the conversation's last
 * reply: the pane-title badge alone is easy to miss once the answer says
 * "I'll report when it finishes". Hidden while a turn streams, where the
 * activity line is the pane's one turn signal (UX-AG-03). A click opens the
 * Background work drawer on the command.
 */
// Memoized: the pane re-renders on every streamed chunk, when these props stay
// the same (PaneMessageList.renderPerf keeps the tail from re-rendering then).
export const BackgroundCommandsLine = memo(function BackgroundCommandsLine({ workspaceId, nodeId, streaming }: { workspaceId: string; nodeId: string; streaming: boolean }) {
  const tasks = useBackgroundTasks()(workspaceId, nodeId);
  return <BackgroundCommandsLineView nodeId={nodeId} tasks={tasks} streaming={streaming} />;
});

export function BackgroundCommandsLineView({ nodeId, tasks, streaming }: { nodeId: string; tasks: readonly BackgroundTaskInfo[]; streaming: boolean }) {
  const running = useMemo(() => (streaming ? [] : tasks.filter(isBackgroundTaskRunning)), [tasks, streaming]);
  // What the line showed running, and the same commands once they all
  // completed while it showed them (no turn started meanwhile). A failed or
  // stopped command just leaves: the drawer keeps how it ended.
  const shownRef = useRef<readonly string[]>([]);
  const [done, setDone] = useState<readonly BackgroundTaskInfo[] | null>(null);
  useEffect(() => {
    const shown = shownRef.current;
    shownRef.current = running.map((task) => task.taskId);
    if (running.length > 0 || streaming) {
      setDone(null);
      return;
    }
    if (shown.length === 0) return;
    const ended = shown.map((id) => tasks.find((task) => task.taskId === id));
    if (ended.every((task) => task?.status === 'completed')) setDone(ended as BackgroundTaskInfo[]);
  }, [running, tasks, streaming]);
  useEffect(() => {
    if (!done) return undefined;
    const timer = window.setTimeout(() => setDone(null), COMMAND_DONE_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [done]);

  const items = done ?? running;
  const single = items.length === 1 ? items[0] : undefined;
  const now = useNow(1_000, !done && single?.startedAt !== undefined);
  if (items.length === 0) return null;

  const names = items.map(commandTitle);
  const lead = single ? names[0] : `${items.length} commands`;
  let rest = single ? '' : names.join(', ');
  if (single?.startedAt !== undefined) {
    const end = done ? single.endedAt : now;
    if (end !== undefined) rest = formatElapsedMs(Math.max(0, end - single.startedAt));
  }
  const label = single
    ? `${names[0]} ${done ? 'finished' : 'running'}. Show in Background work`
    : `${items.length} commands ${done ? 'finished' : 'running'}: ${names.join(', ')}. Show in Background work`;

  return (
    <div className="agent-line-run background-commands-line" data-testid="background-commands-line" data-state={done ? 'done' : 'running'}>
      <button
        type="button"
        className="agent-line"
        aria-haspopup="dialog"
        aria-label={label}
        onClick={() => openBackgroundWork({ nodeId, ...(single ? { focus: { kind: 'command' as const, taskId: single.taskId } } : {}) })}
      >
        <span className="agent-line__ico" aria-hidden>
          {done
            ? <CheckIcon size="sm" className="background-commands-line__check" />
            : <span className="background-commands-line__dots">{items.slice(0, 2).map((task) => <span key={task.taskId} className="term-dot-i term-dot-i--run" />)}</span>}
        </span>
        <span className="agent-line__txt">
          <span className="agent-line__lead"><span className="agent-line__layer">{lead}</span></span>
          {rest && <span className="agent-line__rest background-commands-line__rest"><span className="agent-line__layer">{rest}</span></span>}
        </span>
        <span className="agent-line__frag" />
        <span className="agent-line__meta" />
        <ChevronRightIcon size="sm" className="agent-line__chev" aria-hidden />
      </button>
    </div>
  );
}
