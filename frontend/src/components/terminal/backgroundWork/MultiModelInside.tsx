import { useMemo } from 'react';
import { isWorkflowRunTerminal } from 'michi-shared';
import type { LocatedWorkflowRun } from '../../../state/workflowDomain';
import { CompareWorkCard } from '../multiModel/CompareRunCard';
import { compareRunModel, isCompareScriptRun } from '../multiModel/compareRun';
import { runChip } from '../multiModel/multiModelPresentation';
import { InsideBody, InsideHead, StatusLine } from './InsideBody';
import { useInside } from './insideContext';
import { MultiModelWorkCard } from './MultiModelWorkCard';
import { useWorkClock, WorkClock } from './workClock';
import { workflowDisplayName } from './workflowCardModel';
import { workflowState } from './workItems';

/** The branch a click in the conversation's card named, with its request's requestSeq. */
export interface BranchFocus { threadKey: string; step?: number; seq: number }

/** A multi-model run: its branches, steps and synthesis, on either engine. */
export function MultiModelInside({ located, runKey, focus }: { located: LocatedWorkflowRun; runKey: string; focus?: BranchFocus }) {
  const { close, onMenuOpenChange } = useInside();
  const run = located.value;
  const live = !isWorkflowRunTerminal(run.status);
  return (
    <WorkClock ticking={live}>
      <InsideBody testId="background-work-multi">
        <InsideHead kind="multi" seed={run.id} state={workflowState(run, live)} title={workflowDisplayName(run.multiModel?.title || run.name)} status={<Status located={located} live={live} />} />
        {isCompareScriptRun(run) ? <CompareWorkCard runKey={runKey} /> : <MultiModelWorkCard runKey={runKey} focus={focus} onClose={close} onMenuOpenChange={onMenuOpenChange} />}
      </InsideBody>
    </WorkClock>
  );
}

function Status({ located, live }: { located: LocatedWorkflowRun; live: boolean }) {
  const now = useWorkClock();
  const run = located.value;
  const view = useMemo(() => (isCompareScriptRun(run) ? compareRunModel(run)?.run.multiModel : run.multiModel), [run]);
  const state = workflowState(run, live);
  if (!view || state === 'waiting') return <StatusLine state={state} />;
  const chip = runChip(run, view, now);
  return <span data-testid="background-workflow-status"><StatusLine state={state} word={chip.label} time={chip.time} /></span>;
}
