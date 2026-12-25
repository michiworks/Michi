import React, { useState } from 'react';
import type { WorkflowNodeDto, WorkflowRunDtoV1 } from 'michi-shared';
import { isWorkflowContainerNode } from 'michi-shared';
import { CheckIcon, HourglassIcon } from '../icons';
import { settledDuration, Duration } from '../AgentLineBlocks';
import { WorkRow, type WorkMark } from '../WorkRow';
import type { WorkflowScriptRunCommands } from '../workflows/workflowScriptCommands';
import { StageTicks, type useRunStages } from './StageTicks';
import { WorkFace } from './WorkFace';
import { MoreLine } from './WorkList';
import { useWorkClock, WorkTime } from './workClock';
import { leafWorkState, stepSeed, WorkflowStepBody } from './WorkflowStep';
import { leafLabel, type CardLeafState } from './workflowCardModel';
import { defaultStage, stageCount, stageRows, stageSubline, type CardRow, type CardStage, type StageState } from './workflowStages';
import { stageDurationMs } from './workflowText';

/** Agents of a stage shown before "N more". */
const AGENTS_SHOWN = 12;

const MARK: Record<StageState, WorkMark | null> = {
  done: 'done', failed: 'failed', running: 'running', waiting: 'waiting', watch: null, queued: 'pending', stopped: 'stopped',
};
/** In a cell, instead of a time. */
const CELL_WORD: Partial<Record<CardLeafState, string>> = { failed: 'Failed', waiting: 'Waiting', paused: 'Paused', cancelled: 'Stopped', skipped: 'Skipped' };
const SPOKEN: Record<CardLeafState, string> = {
  queued: 'Not started', running: 'Running', paused: 'Paused', waiting: 'Waiting for you', completed: 'Done', failed: 'Failed', cancelled: 'Stopped', skipped: 'Skipped',
};

function without(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
}

interface StagesProps extends ReturnType<typeof useRunStages> {
  run: WorkflowRunDtoV1;
  commands: WorkflowScriptRunCommands;
  onOpenAgent: (node: WorkflowNodeDto) => void;
  /** Kept by the page's owner, so going in and back finds them as they were. */
  memory: StageMemory;
}

/** Which stages the person opened or closed, and which folds inside them. */
export interface StageMemory { stages: Record<string, boolean>; folds: ReadonlySet<string> }
export function newStageMemory(): StageMemory { return { stages: {}, folds: new Set() }; }

/** The run's stages as steps down the page; the one at work stands open. */
export function WorkflowStages({ memory, ...props }: StagesProps) {
  const { stages, tallies, run } = props;
  const [, render] = useState(0);
  const current = defaultStage(stages);
  const update = (change: Partial<StageMemory>) => { Object.assign(memory, change); render((count) => count + 1); };
  return (
    <div className="bgw-stages" role="group" aria-label="Stages" data-testid="workflow-stages">
      {stages.map((stage, index) => {
        const open = memory.stages[stage.key] ?? stage === current;
        return (
          <Stage key={stage.key} {...props} stage={stage} tally={tallies[index]} open={open} folds={memory.folds}
            onToggle={() => update({ stages: { ...memory.stages, [stage.key]: !open } })}
            onFold={(key) => update({ folds: without(memory.folds, key) })} />
        );
      })}
      {stages.length === 0 && <p className="bgw-empty">{run.endedAt === undefined ? 'Waiting for the first step…' : 'The runtime reported no steps'}</p>}
    </div>
  );
}

/** A stage that is one step without a page of its own: its words show in place. */
function ownStep(stage: CardStage): WorkflowNodeDto | undefined {
  const { node } = stage;
  return node && !isWorkflowContainerNode(node) && !(node.open && 'run' in node.open) ? node : undefined;
}

function Stage({ run, tree, waiting, stage, tally, open: wanted, folds, commands, onToggle, onFold, onOpenAgent }: Omit<StagesProps, 'memory' | 'stages' | 'tallies'> & {
  stage: CardStage;
  tally: StagesProps['tallies'][number];
  open: boolean;
  folds: ReadonlySet<string>;
  onToggle: () => void;
  onFold: (key: string) => void;
}) {
  const now = useWorkClock();
  const step = ownStep(stage);
  const rows = step ? [] : stageRows(tree, stage, { waiting, open: folds, cap: AGENTS_SHOWN, failedFirst: true });
  // A stage not begun has nothing to open yet.
  const empty = stage.state === 'queued' ? !step?.prompt && rows.length === 0 : !step && rows.length === 0;
  const open = wanted && !empty;
  const count = stageCount(run, tree, stage, waiting);
  const took = stage.state === 'queued' ? undefined : stageDurationMs(stage, now);
  const busy = stage.state === 'running' || stage.state === 'waiting' || stage.state === 'watch';
  const counted = busy && count.text && tally.total > 1 ? count.text.replace('/', ' of ') : undefined;
  const end = counted ?? (took !== undefined && <Duration {...settledDuration(took)} />);
  const subline = stageSubline(tree, stage);
  return (
    <section className="bgw-stage" data-stage-name={stage.title} data-stage-state={stage.state}>
      <WorkRow mark={MARK[stage.state]} glyph={stage.state === 'watch' ? <HourglassIcon size="md" /> : undefined} spoken={stage.state === 'watch' ? 'Waiting on an event' : undefined}
        end={end || undefined} className="bgw-stage__row" data-testid="workflow-stage"
        button={empty ? null : { 'aria-expanded': open, onClick: onToggle }}>
        {stage.title}
      </WorkRow>
      {open && (
        <div className="bgw-stage__body" data-testid="background-workflow-agents">
          {tally.total > 1 && <StageTicks states={tally.states} stage={stage.state} />}
          {subline && <p className="bgw-note">{subline.text}{subline.note && `, ${subline.note}`}</p>}
          {step ? <WorkflowStepBody run={run} node={step} commands={commands} />
            : <StageRows run={run} stage={stage} rows={rows} folds={folds} commands={commands} onFold={onFold} onOpenAgent={onOpenAgent} />}
        </div>
      )}
    </section>
  );
}

/** Rows side by side in one grid; a loop, a wait or a fold takes the line between two. */
function StageRows({ run, stage, rows, folds, commands, onFold, onOpenAgent }: {
  run: WorkflowRunDtoV1;
  stage: CardStage;
  rows: readonly CardRow[];
  folds: ReadonlySet<string>;
  commands: WorkflowScriptRunCommands;
  onFold: (key: string) => void;
  onOpenAgent: (node: WorkflowNodeDto) => void;
}) {
  const out: React.ReactNode[] = [];
  let cells: React.ReactNode[] = [];
  let depth = 0;
  const flush = () => {
    if (cells.length > 0) out.push(<div key={`cells-${out.length}`} className="bgw-cells" style={indent(depth)}>{cells}</div>);
    cells = [];
  };
  for (const row of rows) {
    if (row.kind === 'leaf' && row.node.kind !== 'watch') {
      if (row.indent !== depth) { flush(); depth = row.indent; }
      cells.push(<Cell key={row.key} run={run} node={row.node} state={row.state} title={leafLabel(row.node, stage.node?.kind === 'phase' ? stage.node : undefined)} onOpen={onOpenAgent} />);
      continue;
    }
    flush();
    depth = row.indent;
    if (row.kind === 'leaf') out.push(<Wait key={row.key} run={run} node={row.node} commands={commands} depth={row.indent} open={folds.has(row.node.id)} onToggle={() => onFold(row.node.id)} />);
    else if (row.kind === 'loop') {
      out.push(
        <div key={row.key} style={indent(row.indent)} data-testid="workflow-loop" data-node-status={row.state}>
          <MoreLine open={row.open} onToggle={() => onFold(row.key)}><span>{row.node.title}{row.tail && `, ${row.tail}`}</span></MoreLine>
          {row.text && <p className="bgw-note" data-tone={row.state === 'failed' ? 'failed' : undefined}>{row.text}</p>}
        </div>,
      );
    } else {
      out.push(
        <div key={row.key} style={indent(row.indent)}>
          <MoreLine testId={row.kind === 'fold' ? 'workflow-done-fold' : 'workflow-more-rows'} open={row.kind === 'fold' && row.open} onToggle={() => onFold(row.key)}
            mark={row.kind === 'fold' ? <CheckIcon size="md" /> : undefined}>{row.kind === 'fold' ? `${row.count} done` : `${row.count} more`}</MoreLine>
        </div>,
      );
    }
  }
  flush();
  return <>{out}</>;
}

function indent(depth: number): React.CSSProperties | undefined {
  return depth > 0 ? { marginLeft: depth * 16 } : undefined;
}

/** One agent of a stage: its face in its state's colour, its name, its time. */
const Cell = React.memo(function Cell({ run, node, state, title, onOpen }: { run: WorkflowRunDtoV1; node: WorkflowNodeDto; state: CardLeafState; title: string; onOpen: (node: WorkflowNodeDto) => void }) {
  const word = CELL_WORD[state];
  const ran = node.usage?.durationMs ?? (node.startedAt !== undefined && node.endedAt !== undefined ? node.endedAt - node.startedAt : undefined);
  return (
    <button type="button" className="bgw-cell" data-testid="workflow-node" data-node-id={node.id} data-node-status={state} onClick={() => onOpen(node)}>
      <WorkFace kind="agent" seed={stepSeed(run, node)} state={leafWorkState(state)} size={20} />
      <span className="sr-only">{SPOKEN[state]}: </span>
      <span className="bgw-cell__title" title={title}>{title}</span>
      <span className="bgw-cell__end">{word ? <span aria-hidden>{word}</span> : state !== 'queued' && <WorkTime active={state === 'running'} startedAt={node.startedAt} durationMs={ran} />}</span>
    </button>
  );
});

function Wait({ run, node, commands, depth, open, onToggle }: { run: WorkflowRunDtoV1; node: WorkflowNodeDto; commands: WorkflowScriptRunCommands; depth: number; open: boolean; onToggle: () => void }) {
  return (
    <div style={indent(depth)} data-testid="workflow-node" data-node-id={node.id} data-node-status={node.status}>
      <MoreLine open={open} onToggle={onToggle} mark={<HourglassIcon size="md" />}>{node.watch?.label ?? node.title}</MoreLine>
      {open && <WorkflowStepBody run={run} node={node} commands={commands} />}
    </div>
  );
}

