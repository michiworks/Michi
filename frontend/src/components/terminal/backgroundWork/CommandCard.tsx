import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { BackgroundTaskInfo, BackgroundTaskOutput } from 'michi-shared';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { useNow } from '../../../hooks/useNow';
import type { BackgroundCommandItem } from '../../../state/backgroundWork';
import { readBackgroundTaskOutput, stopBackgroundTask } from '../../../services/api/workflowRuns';
import { formatDurationMs } from '../toolCallGrouping/toolDuration';
import { Button } from '../../ui/controls';
import { BAND_ROW } from './WorkflowWorkCard';
import type { CardLeafState } from './workflowCardModel';
import { Band, INNER_RADIUS, SegmentStrip, StateGlyph, WORK_CARD, useFinishedFold, useListBand } from './workCardParts';
import './WorkflowWorkCard.css';

/**
 * A conversation's background commands in the Background work drawer: the
 * shell commands and Monitor watches its agent left running, one card in
 * the subagents card's language. A row leads with what the command is for
 * (its command line waits in the detail), its kind a quiet label after it;
 * the glyph column marks only what differs from running.
 *
 * Opening a row reads the end of the command's output from the agent's
 * process, again every OUTPUT_POLL_MS while it runs, and offers Stop.
 * Commands of a process that has ended (`live` false) can no longer be read.
 */

const MONO = 'var(--font-mono)';
const ellipsis: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/** How often an open row reads a running command's output. */
export const OUTPUT_POLL_MS = 1_500;

const TASK_STATE: Record<BackgroundTaskInfo['status'], CardLeafState> = {
  running: 'running', completed: 'completed', failed: 'failed', stopped: 'cancelled',
};

/** Escape sequences the command printed (colours, cursor moves): the output is shown as plain text. */
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]|\r(?!\n)/g;

export function plainOutput(text: string): string {
  return text.replace(ESCAPES, '');
}

function kib(bytes: number): string {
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

function CommandDuration({ task, active }: { task: BackgroundTaskInfo; active: boolean }) {
  const now = useNow(1_000, active);
  if (task.startedAt === undefined) return null;
  const end = active ? now : task.endedAt;
  return end === undefined ? null : <span>{formatDurationMs(Math.max(0, end - task.startedAt))}</span>;
}

type OutputState =
  | { phase: 'loading' }
  | { phase: 'ready'; output: BackgroundTaskOutput }
  | { phase: 'failed'; message: string; output?: BackgroundTaskOutput };

/** Reads the output while mounted: once, then every OUTPUT_POLL_MS while the command runs. */
function useCommandOutput(workspaceId: string, nodeId: string, task: BackgroundTaskInfo, active: boolean): OutputState | null {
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

function OutputView({ state, active }: { state: OutputState | null; active: boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  const output = state?.phase === 'ready' ? state.output : state?.phase === 'failed' ? state.output : undefined;
  const text = output ? plainOutput(output.output) : '';
  // Follow the end while the reader is there; leave them where they scrolled to otherwise.
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const pre = ref.current;
    if (pre && atEnd.current) pre.scrollTop = pre.scrollHeight;
  }, [text]);
  if (!state) {
    return <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-muted)' }}>The agent process that ran it has ended; its output is gone.</div>;
  }
  if (state.phase === 'loading') return <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-muted)' }}>Reading output…</div>;
  return (
    <>
      {output && (
        <div style={{ position: 'relative' }}>
          <pre
            ref={ref}
            data-testid="background-command-output"
            tabIndex={0}
            aria-label="Command output"
            onScroll={(event) => {
              const pre = event.currentTarget;
              atEnd.current = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
            }}
            style={{
              margin: 0, padding: '8px 10px', maxHeight: 220, overflow: 'auto', boxSizing: 'border-box',
              border: '1px solid var(--term-line)', borderRadius: INNER_RADIUS,
              background: 'color-mix(in srgb, var(--term-bg) 70%, transparent)',
              fontFamily: MONO, fontSize: 'var(--fs-sm)', lineHeight: 1.55, color: 'var(--term-mid)',
              whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontVariantLigatures: 'none',
            }}
          >
            {text || <span style={{ color: 'var(--term-muted)' }}>{active ? 'No output yet' : 'No output'}</span>}
          </pre>
        </div>
      )}
      {output?.truncated && (
        <div style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>last {kib(new TextEncoder().encode(output.output).length)} of {kib(output.totalBytes)}</div>
      )}
      {state.phase === 'failed' && (
        <div role="status" style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-danger-text)' }}>{state.message}</div>
      )}
    </>
  );
}

function CommandDetail({ id, task, active, workspaceId, nodeId }: {
  id: string;
  task: BackgroundTaskInfo;
  active: boolean;
  workspaceId: string;
  nodeId: string;
}) {
  const output = useCommandOutput(workspaceId, nodeId, task, active);
  const [stop, setStop] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const onStop = useCallback(() => {
    setStop({ busy: true });
    stopBackgroundTask(workspaceId, nodeId, task.taskId).then(
      () => setStop({ busy: false }),
      (error: unknown) => setStop({ busy: false, error: error instanceof Error ? error.message : String(error) }),
    );
  }, [workspaceId, nodeId, task.taskId]);
  const canStop = active && task.live !== false;
  return (
    <div id={id} data-testid="background-command-detail" style={{ display: 'flex', flexDirection: 'column', gap: 8, margin: `2px ${BAND_ROW.detailInset}px 12px` }}>
      {task.command && (
        <div style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', lineHeight: 1.5, color: 'var(--term-muted)', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
          <span aria-hidden style={{ color: 'var(--term-faint)' }}>$ </span>{task.command}
        </div>
      )}
      <OutputView state={output} active={active} />
      {!active && task.summary && (
        <div style={{ fontSize: 'var(--fs-sm)', color: task.status === 'failed' ? 'var(--term-danger-text)' : 'var(--term-mid)' }}>{task.summary}</div>
      )}
      {canStop && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end' }}>
          {stop.error && <span role="status" style={{ ...ellipsis, flex: 1, fontSize: 'var(--fs-sm)', color: 'var(--term-danger-text)' }}>{stop.error}</span>}
          <Button size="sm" danger busy={stop.busy} busyLabel="Stopping…" onClick={onStop} data-testid="background-command-stop">Stop</Button>
        </div>
      )}
    </div>
  );
}

const rowLine: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: BAND_ROW.gap, width: '100%', minWidth: 0 };

const STATE_WORD: Partial<Record<BackgroundTaskInfo['status'], string>> = { stopped: 'stopped' };

const CommandRow = React.memo(function CommandRow({ task, active, rowKey, expanded, onToggle, workspaceId, nodeId }: {
  task: BackgroundTaskInfo;
  active: boolean;
  rowKey: string;
  expanded: boolean;
  onToggle: (key: string) => void;
  workspaceId: string;
  nodeId: string;
}) {
  const stacked = usePhoneLayout();
  const detailId = useId();
  const title = commandTitle(task);
  const ended = !active;
  const failed = task.status === 'failed';
  const glyph = <StateGlyph state={TASK_STATE[task.status]} />;
  const nameText = (
    <span style={{ ...ellipsis, ...(stacked ? { flex: 1 } : { width: '42%', flexShrink: 0 }), fontSize: 'var(--fs-md)', fontWeight: 500, color: failed ? 'var(--term-danger-text)' : ended ? 'var(--term-mid)' : 'var(--term-fg)' }}>
      {title}
    </span>
  );
  const summary = ended ? commandOutcome(task) : undefined;
  const what = (
    <>
      <span style={{ flexShrink: 0, fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-faint)' }}>{task.kind}</span>
      {summary && <span aria-hidden style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--term-faint)' }}>·</span>}
      {summary && <span style={{ ...ellipsis, flex: 1, fontSize: 'var(--fs-sm)', color: failed ? 'var(--term-danger-text)' : 'var(--term-muted)' }}>{summary}</span>}
    </>
  );
  const word = STATE_WORD[task.status];
  const state = word ? <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>{word}</span> : null;
  const time = (
    <span style={{ flexShrink: 0, width: '8ch', whiteSpace: 'nowrap', textAlign: 'right', fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-faint)' }}>
      <CommandDuration task={task} active={active} />
    </span>
  );
  const statusLabel = active ? 'running' : task.status === 'completed' ? 'done' : task.status;
  return (
    <div data-testid="background-command-row" data-background-work-key={rowKey} data-task-id={task.taskId} data-active={active ? 'true' : undefined}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? detailId : undefined}
        aria-label={`${title}, ${task.kind}, ${statusLabel}${summary ? `: ${summary}` : ''}`}
        onClick={() => onToggle(rowKey)}
        className="t-hover-bg-alt background-work-row"
        style={{
          display: 'flex', flexDirection: stacked ? 'column' : 'row', alignItems: stacked ? 'stretch' : 'center', gap: stacked ? 3 : BAND_ROW.gap,
          width: '100%', minWidth: 0, boxSizing: 'border-box', margin: 0,
          padding: stacked ? `8px ${BAND_ROW.padRight}px 8px 8px` : `6px ${BAND_ROW.padRight}px 6px 8px`,
          fontFamily: 'var(--ui-font)',
        }}
      >
        {stacked ? (
          <>
            <span data-row-line="" style={rowLine}>{glyph}{nameText}{state}{time}</span>
            <span data-row-line="" style={{ ...rowLine, gap: 6, paddingLeft: BAND_ROW.textIndent, boxSizing: 'border-box' }}>{what}</span>
          </>
        ) : (
          <>{glyph}{nameText}<span style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>{what}</span>{state}{time}</>
        )}
      </button>
      {expanded && <CommandDetail id={detailId} task={task} active={active} workspaceId={workspaceId} nodeId={nodeId} />}
    </div>
  );
});

function Segments({ items }: { items: readonly BackgroundCommandItem[] }) {
  return <SegmentStrip segments={items.map(({ task }) => ({ key: task.taskId, state: TASK_STATE[task.status] }))} fixed />;
}

function counts(items: readonly BackgroundCommandItem[]): { running: number; failed: number } {
  return {
    running: items.filter((item) => item.active).length,
    failed: items.filter((item) => item.task.status === 'failed').length,
  };
}

/**
 * Finished commands fold behind their own band while others run
 * (useFinishedFold), as the subagents' do; when none has run since the
 * drawer opened, the list band starts closed (useListBand).
 */
export function CommandCard({ items, keyOf, folded, foldKey, listKey, openedKey, closedByDefault, openFolds, onSetFold, expandedKey, onToggle, workspaceId, nodeId }: {
  items: readonly BackgroundCommandItem[];
  keyOf: (item: BackgroundCommandItem) => string;
  /** Item keys behind the Finished band (foldedItems). */
  folded: ReadonlySet<string>;
  foldKey: string;
  /** The list band's keys in `openFolds`: there while the user has it closed, or opened. */
  listKey: string;
  openedKey: string;
  /** Nothing in it has run since the drawer opened: the list band starts closed. */
  closedByDefault: boolean;
  openFolds: ReadonlySet<string>;
  onSetFold: (key: string, open: boolean) => void;
  expandedKey: string | null;
  onToggle: (key: string) => void;
  workspaceId: string;
  nodeId: string;
}) {
  const stacked = usePhoneLayout();
  const listId = useId();
  const finishedId = useId();
  const { inline, tucked, folds, open: finishedOpen, toggle: toggleFinished } = useFinishedFold({
    items, keyOf, folded, foldKey, foldOpen: openFolds.has(foldKey), onSetFold, expandedKey, onToggle,
  });
  const { open: listOpen, toggle: toggleList } = useListBand({
    closedKey: listKey, openedKey, closedByDefault, rowKeys: inline.map(({ key }) => key), openFolds, onSetFold, expandedKey, onToggle,
  });
  const rows = (entries: typeof inline) => entries.map(({ item, key }) => (
    <CommandRow key={key} task={item.task} active={item.active} rowKey={key} expanded={expandedKey === key} onToggle={onToggle} workspaceId={workspaceId} nodeId={nodeId} />
  ));
  const shown = inline.map(({ item }) => item);
  const listed = counts(shown);
  const finished = tucked.map(({ item }) => item);
  const finishedFailed = counts(finished).failed;
  const countText = listed.running > 0 ? `${listed.running} running` : `${shown.length}`;
  return (
    <article data-testid="background-command-card" className="background-subagent-card" style={WORK_CARD}>
      {inline.length > 0 && (
        <section>
          <Band
            title="Commands"
            segments={<Segments items={shown} />}
            count={{ text: countText, failed: listed.failed }}
            label={`Commands, ${countText}${listed.failed > 0 ? `, ${listed.failed} failed` : ''}`}
            open={listOpen}
            controls={listId}
            onClick={toggleList}
            testId="background-command-band"
            stacked={stacked}
            done={listed.running === 0}
          />
          {listOpen && <div id={listId} style={{ padding: '4px 8px 6px' }}>{rows(inline)}</div>}
        </section>
      )}
      {folds && (
        <section style={inline.length > 0 ? { borderTop: '1px solid var(--term-line)' } : undefined}>
          <Band
            title="Finished"
            segments={<Segments items={finished} />}
            count={{ text: `${finished.length}`, failed: finishedFailed }}
            label={`${finished.length} finished commands${finishedFailed > 0 ? `, ${finishedFailed} failed` : ''}`}
            open={finishedOpen}
            controls={finishedId}
            onClick={toggleFinished}
            testId="background-command-fold"
            stacked={stacked}
            done
          />
          {finishedOpen && <div id={finishedId} style={{ padding: '4px 8px 6px' }}>{rows(tucked)}</div>}
        </section>
      )}
    </article>
  );
}
