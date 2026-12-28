import React, { useEffect, useMemo } from 'react';
import type { LocatedWorkflowRun } from '../../../state/workflowDomain';
import { useRefetchPartialWorkflowRun } from '../../../state/workflowDomain';
import { StageBar, stageAt, useRunStages } from './StageTicks';
import { WorkFace } from './WorkFace';
import type { WorkKind, WorkState } from './workItems';
import { WorkTime } from './workClock';

const SPOKEN: Record<WorkState, string> = { running: 'Running', waiting: 'Waiting for you', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
/** Said beside the time: only what the time and the face do not say. */
const WORD: Partial<Record<WorkState, string>> = { waiting: 'Waiting', failed: 'Failed', stopped: 'Stopped' };

export interface WorkListRowProps {
  itemKey: string;
  kind: WorkKind;
  seed: string;
  title: string;
  state: WorkState;
  active: boolean;
  startedAt?: number;
  durationMs?: number;
  /** Its conversation, when it is another one's. */
  from?: string;
  /** 0 stands on its own; more is under what started it. */
  depth?: number;
  /** Done rows are lower and their faces still. */
  quiet?: boolean;
  /** Its stages, drawn under the name while it runs. */
  run?: LocatedWorkflowRun;
  /** Goes inside; without it the row only says how the item stands. */
  onOpen?: (key: string) => void;
}

/** The list was sent without this run's steps: read them, as its bar shows them. */
function ReadWhole({ resource }: { resource: LocatedWorkflowRun }) {
  const { backendConnectionId, value: { id } } = resource;
  const identity = useMemo(() => ({ backendConnectionId, id }), [backendConnectionId, id]);
  useRefetchPartialWorkflowRun(identity, resource);
  return null;
}

function WorkflowRowBody({ run, title, from }: { run: LocatedWorkflowRun; title: string; from?: string }) {
  const { stages, tallies } = useRunStages(run.value);
  const several = stages.length > 1;
  return (
    <>
      <span className="bgw-row__main">
        <RowTitle title={title} from={from} />
        {stages.length > 0 && <StageBar stages={stages} tallies={tallies} />}
      </span>
      <span className="bgw-row__end">
        {several ? `${stageAt(stages)} of ${stages.length}` : <WorkTime active startedAt={run.value.startedAt} />}
      </span>
      {run.value.partial && <ReadWhole resource={run} />}
    </>
  );
}

function RowTitle({ title, from }: { title: string; from?: string }) {
  return (
    <span className="bgw-row__line">
      <span className="bgw-row__title" title={title}>{title}</span>
      {from && <span className="bgw-row__from">{from}</span>}
    </span>
  );
}

/** One item as a row: the whole of it goes inside. */
export const WorkListRow = React.memo(function WorkListRow({ itemKey, kind, seed, title, state, active, startedAt, durationMs, from, depth = 0, quiet = false, run, onOpen }: WorkListRowProps) {
  const word = WORD[state];
  const small = quiet || depth > 0;
  const staged = kind === 'workflow' && active && !!run;
  const props = {
    className: 'bgw-row', 'data-testid': 'background-work-row', 'data-work-key': itemKey, 'data-kind': kind, 'data-state': state,
    'data-small': small || undefined, style: depth > 0 ? { '--bgw-depth': depth } as React.CSSProperties : undefined,
  };
  const content = (
    <>
      <WorkFace kind={kind} seed={seed} state={state} size={small ? 20 : 28} />
      <span className="sr-only">{SPOKEN[state]}: </span>
      {staged ? <WorkflowRowBody run={run} title={title} from={from} /> : (
        <>
          <span className="bgw-row__main"><RowTitle title={title} from={from} /></span>
          <span className="bgw-row__end">
            {word && <span aria-hidden className="bgw-row__word" data-state={state}>{word}</span>}
            <WorkTime active={active} startedAt={startedAt} durationMs={durationMs} />
          </span>
        </>
      )}
    </>
  );
  return onOpen ? <button type="button" {...props} onClick={() => onOpen(itemKey)}>{content}</button> : <div {...props}>{content}</div>;
});

/** Focuses the row the person left from, once the list is back. */
export function useFocusRow(root: React.RefObject<HTMLElement | null>, key: string | null) {
  useEffect(() => {
    if (!key) return;
    const at = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-work-key]') ?? []).find((element) => element.dataset.workKey === key);
    at?.focus({ preventScroll: true });
  }, [root, key]);
}
