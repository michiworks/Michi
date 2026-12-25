import { isWorkflowScriptRun, type RunSummaryV1, type WorkflowApprovalDto, type WorkflowNodeDto, type WorkflowRunDtoV1 } from 'michi-shared';
import { useRunChildren } from '../../../state/runsDomain';
import { Duration, liveDuration, settledDuration } from '../AgentLineBlocks';
import type { FindProbe } from '../findFolds';
import { firstPlainLine } from '../subagents/subagentPresentation';
import { readResultValue } from '../backgroundWork/resultValue';
import { leafLabel, type CardLeafState } from '../backgroundWork/workflowCardModel';
import { stageRows, type CardRow, type CardStage, type NodeTree, type StageState } from '../backgroundWork/workflowStages';
import { WorkFold, WorkRow, type WorkMark, type WorkRowProps } from '../WorkRow';
import { nodeDurationMs, watchSummary, workflowNodeActivity, workflowNow } from './workflowPresentation';
import { StepRunChildren, workflowStepRunId } from './StepRunChildren';

/**
 * One stage of a running workflow as a row of its card: its mark, name and
 * time, a second line for what it does now, what it waits for or why it
 * failed. It opens in place to its agents and, once done, its result.
 */

const NONE_OPEN: ReadonlySet<string> = new Set();
/** Lines of a result an opened row shows; the rest is in Background work. */
const RESULT_LINES = 4;

/** A result or a reason as a few plain lines. Nothing for JSON, which reads as a tree in Background work. */
export function fewLines(text: string | undefined): string | undefined {
  if (!text || readResultValue(text) !== undefined) return undefined;
  const lines = text.split('\n').filter((line) => !line.trim().startsWith('```')).flatMap((line) => firstPlainLine(line) ?? []);
  return lines.slice(0, RESULT_LINES).join('\n') || undefined;
}

/** The small way out of an opened row, to the run in the drawer. */
export function OpenInBackgroundWork({ onOpen }: { onOpen?: () => void }) {
  if (!onOpen) return null;
  return <button type="button" className="wf-text-btn" onClick={onOpen}>Open in Background work</button>;
}

/** A row's time: spoken in words, nothing under a second. */
export function RowTime({ ms, live }: { ms: number | undefined; live: boolean }) {
  return ms !== undefined && ms >= 1000 ? <Duration {...(live ? liveDuration : settledDuration)(ms)} /> : null;
}

const LIVE: ReadonlySet<StageState> = new Set(['running', 'waiting', 'watch']);

/** A stage's time: its own, else from its first agent's start to its last one's end, or now. */
function stageMs({ node, leaves }: CardStage, now: number): number | undefined {
  const own = node ? nodeDurationMs(node, now) : undefined;
  if (own !== undefined) return own;
  const begun = leaves.filter((leaf) => leaf.startedAt !== undefined);
  if (begun.length === 0) return undefined;
  const end = begun.some((leaf) => leaf.endedAt === undefined) ? now : Math.max(...begun.map((leaf) => leaf.endedAt ?? 0));
  return Math.max(0, end - Math.min(...begun.map((leaf) => leaf.startedAt ?? end)));
}

const MARK: Record<StageState, WorkMark> = {
  done: 'done', failed: 'failed', running: 'running', waiting: 'waiting', queued: 'pending', stopped: 'stopped',
  // Waits on something outside, not on the person: muted.
  watch: 'stopped',
};

const STATE_WORD: Record<CardLeafState, string> = {
  queued: 'not started', running: 'running', paused: 'paused', waiting: 'waiting for you',
  completed: 'done', failed: 'failed', cancelled: 'stopped', skipped: 'skipped',
};

/** What an agent's line says after its name. */
function leafSays(run: WorkflowRunDtoV1, node: WorkflowNodeDto, state: CardLeafState, now: number, resultBelow: boolean): string {
  if (node.kind === 'watch' && isWorkflowScriptRun(run) && (state === 'running' || state === 'paused')) return watchSummary(node, now) ?? STATE_WORD[state];
  const said = state === 'running' ? workflowNodeActivity(node)
    : state === 'failed' ? firstPlainLine(node.error)
      : state === 'completed' && !resultBelow && readResultValue(node.result) === undefined ? firstPlainLine(node.result) : undefined;
  return said ?? STATE_WORD[state];
}

function AgentLine({ run, stage, row, now, resultBelow, stepRuns }: {
  run: WorkflowRunDtoV1;
  stage: CardStage;
  row: CardRow;
  now: number;
  /** The stage's one agent, whose result is the text under its line. */
  resultBelow: boolean;
  stepRuns: readonly RunSummaryV1[];
}) {
  if (row.kind === 'fold' || row.kind === 'more') return <li className="wf-open__line">{row.count} {row.kind === 'fold' ? 'done' : 'more'}</li>;
  const { node, state } = row;
  const name = leafLabel(node, stage.node?.kind === 'phase' ? stage.node : undefined);
  const word = STATE_WORD[state];
  const says = row.kind === 'loop' ? [row.tail, row.text].filter(Boolean).join(', ') || word : leafSays(run, node, state, now, resultBelow);
  const runId = row.kind === 'leaf' ? workflowStepRunId(run.id, node, stepRuns) : undefined;
  return (
    <li>
      <div className="wf-open__line" data-testid="workflow-stage-agent" data-state={state}>
        <span className="wf-open__says" title={says}>
          {name}: {says !== word && <span className="sr-only">{word}, </span>}<span className="wf-open__state">{says}</span>
        </span>
        <span className="wf-open__time"><RowTime ms={state === 'queued' || state === 'skipped' ? undefined : nodeDurationMs(node, now)} live={state === 'running'} /></span>
      </div>
      {runId && <StepRunChildren runId={runId} workspaceId={run.workspaceId} step={node.title} />}
    </li>
  );
}

/** What the run waits on the person for: the first request, and how many more. */
function asksLine(asks: readonly WorkflowApprovalDto[]): string {
  return `Waiting for you: ${asks[0].title}${asks.length > 1 ? `, and ${asks.length - 1} more` : ''}`;
}

/** A request with no stage to stand under. */
export function WorkflowAsksRow({ asks }: { asks: readonly WorkflowApprovalDto[] }) {
  return <WorkRow mark="waiting" spoken=""><span className="wf-waits">{asksLine(asks)}</span></WorkRow>;
}

interface StageProps {
  run: WorkflowRunDtoV1;
  tree: NodeTree;
  stage: CardStage;
  waiting: ReadonlySet<string>;
  /** What this stage waits on the person for. */
  asks: readonly WorkflowApprovalDto[];
  /** The stage the run is at. */
  current: boolean;
  now: number;
  /** The run's own Runs, to find a step's. */
  stepRuns: readonly RunSummaryV1[];
  onOpen?: () => void;
}

/** The row's second line, and its mark where the run's own state changes it. */
function secondLine({ run, stage, asks, current, now }: Pick<StageProps, 'run' | 'stage' | 'asks' | 'current' | 'now'>): Pick<WorkRowProps, 'mark' | 'spoken' | 'second' | 'secondTone'> {
  const mark = MARK[stage.state];
  if (asks.length > 0) return { mark: 'waiting', spoken: 'Needs you', second: asksLine(asks), secondTone: 'waiting' };
  if (stage.state === 'failed') {
    const failed = stage.leaves.find((leaf) => leaf.status === 'failed') ?? stage.node;
    return { mark, second: firstPlainLine(failed?.error) ?? firstPlainLine(failed?.statusMessage), secondTone: 'failed' };
  }
  if (!LIVE.has(stage.state)) return { mark };
  if (run.status === 'paused') {
    if (!current) return { mark: 'stopped', spoken: 'Paused' };
    return { mark: 'waiting', spoken: 'Paused', second: run.statusDetail ? `Paused: ${run.statusDetail}` : 'Paused', secondTone: 'waiting' };
  }
  if (stage.state === 'waiting') return { mark, spoken: 'Needs you', second: 'Waiting for your answer', secondTone: 'waiting' };
  const mine = [...stage.leaves, ...(stage.waits ?? [])];
  // Between its agents a stage says the run's latest line, which only the current one may.
  const doing = current || mine.some((node) => node.status === 'running') ? workflowNow({ ...run, nodes: mine }, now) : undefined;
  const said = doing && (doing.step && doing.step !== stage.title ? `${doing.step}: ${doing.detail}` : doing.detail);
  const failures = stage.leaves.filter((leaf) => leaf.status === 'failed').length;
  return {
    mark,
    ...(stage.state === 'watch' ? { spoken: 'Waiting' } : {}),
    second: said || failures > 0 ? (
      <span data-testid="workflow-now" data-wait={doing?.wait ? '' : undefined} title={said}>
        {failures > 0 && <><span className="wf-failed">{failures} failed</span>{said && ', '}</>}{said}
      </span>
    ) : undefined,
  };
}

export function WorkflowStageRow({ run, tree, stage, waiting, asks, current, now, stepRuns, onOpen }: StageProps) {
  // A step that is its own stage has no agents to list: only its result, and the Runs it started.
  const self = stage.node && stage.leaves[0] === stage.node ? stage.node : undefined;
  const selfRunId = self && workflowStepRunId(run.id, self, stepRuns);
  const selfRuns = useRunChildren(selfRunId, run.workspaceId);
  const begun = stage.state !== 'queued';
  const rows = begun && !self ? stageRows(tree, stage, { waiting, open: NONE_OPEN }) : [];
  const sole = stage.leaves.length === 1 ? stage.leaves[0] : undefined;
  const result = stage.state === 'done' ? fewLines(stage.node?.result ?? sole?.result) : undefined;
  const row = {
    ...secondLine({ run, stage, asks, current, now }),
    'data-testid': 'workflow-stage-row',
    'data-stage-state': stage.state,
    end: begun ? <RowTime ms={stageMs(stage, now)} live={LIVE.has(stage.state)} /> : undefined,
    children: stage.title,
  };
  if (!begun || (rows.length === 0 && !result && selfRuns.length === 0)) return <WorkRow {...row} />;
  const find: FindProbe = (query) => [...stage.leaves, ...(stage.waits ?? [])]
    .some((node) => query.text(node.title) || query.text(node.result) || query.text(node.error) || query.text(node.statusMessage));
  return (
    <WorkFold {...row} foldKey={`workflow ${run.id} ${stage.key}`} find={find} body={(
      <div className="wf-open" data-testid="workflow-stage-body">
        {rows.length > 0 && (
          <ul aria-label={`Agents in ${stage.title}`}>
            {rows.map((item) => <AgentLine key={item.key} run={run} stage={stage} row={item} now={now} resultBelow={!!sole && !!result} stepRuns={stepRuns} />)}
          </ul>
        )}
        {result && <p className="wf-open__text">{result}</p>}
        {selfRunId && <StepRunChildren runId={selfRunId} workspaceId={run.workspaceId} step={stage.title} />}
        <OpenInBackgroundWork onOpen={onOpen} />
      </div>
    )} />
  );
}
