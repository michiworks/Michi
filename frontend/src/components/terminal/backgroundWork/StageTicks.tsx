import type { WorkflowRunDtoV1 } from 'michi-shared';
import { useMemo } from 'react';
import { runNounTitle } from '../workflows/workflowPresentation';
import { waitingNodeIds, type CardLeafState } from './workflowCardModel';
import { cardStages, nodeTree, stageTally, type CardStage, type StageState } from './workflowStages';

/** A bar's ticks: one per agent up to this many, then one piece per state, as wide as its share. */
const TICKS_MAX = 48;
const ORDER: readonly CardLeafState[] = ['completed', 'failed', 'waiting', 'paused', 'running', 'queued', 'skipped', 'cancelled'];
const STAGE_LEAF: Record<StageState, CardLeafState> = {
  done: 'completed', failed: 'failed', running: 'running', waiting: 'waiting', watch: 'running', queued: 'queued', stopped: 'cancelled',
};

/** One stage as ticks, coloured by each agent's state; a stage with no agents yet is one tick in its own. */
export function StageTicks({ states, stage, max = TICKS_MAX }: { states: readonly CardLeafState[]; stage: StageState; max?: number }) {
  if (states.length === 0) return <span aria-hidden className="bgw-ticks"><i data-state={STAGE_LEAF[stage]} /></span>;
  if (states.length > max) {
    return (
      <span aria-hidden className="bgw-ticks">
        {ORDER.map((state) => [state, states.filter((value) => value === state).length] as const).filter(([, count]) => count > 0)
          .map(([state, count]) => <i key={state} data-state={state} style={{ flexGrow: count }} />)}
      </span>
    );
  }
  return <span aria-hidden className="bgw-ticks">{states.map((state, index) => <i key={index} data-state={state} />)}</span>;
}

/** The stages of a run with how each stands, kept while the run is the same object. */
export function useRunStages(run: WorkflowRunDtoV1 | undefined) {
  return useMemo(() => {
    const tree = nodeTree(run?.nodes ?? []);
    const waiting = waitingNodeIds(run ?? {});
    const stages = run ? cardStages(run, tree, waiting, runNounTitle(run.runtime)) : [];
    return { tree, waiting, stages, tallies: stages.map((stage) => stageTally(run!, tree, stage, waiting)) };
  }, [run]);
}

/** The stage a run is at, counted from 1: the one at work, else the last one begun. */
export function stageAt(stages: readonly CardStage[]): number {
  const open = stages.findIndex((stage) => stage.state === 'running' || stage.state === 'waiting' || stage.state === 'watch');
  if (open >= 0) return open + 1;
  return stages.reduce((last, stage, index) => (stage.state === 'queued' ? last : index + 1), stages.length > 0 ? 1 : 0);
}

/** A workflow's whole progress on one line: a segment per stage, wider with its agents, one tick each. */
export function StageBar({ stages, tallies }: Pick<ReturnType<typeof useRunStages>, 'stages' | 'tallies'>) {
  return (
    <span aria-hidden className="bgw-bar">
      {stages.map((stage, index) => (
        <span key={stage.key} style={{ flexGrow: Math.min(3, 1 + tallies[index].total / 6) }}>
          <StageTicks states={tallies[index].states} stage={stage.state} max={24} />
        </span>
      ))}
    </span>
  );
}
