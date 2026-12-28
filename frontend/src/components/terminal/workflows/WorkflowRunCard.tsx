import { isWorkflowRunTerminal, type WorkflowAction, type WorkflowApprovalDto, type WorkflowRunDtoV1 } from 'michi-shared';
import { ACTION_LABEL, runNounTitle, WORKFLOW_STATUS_LABEL, workflowChipOf, workflowElapsedMs, workflowNow } from './workflowPresentation';
import { useCardRuns } from './StepRunChildren';
import { RowTime, WorkflowAsksRow, WorkflowColumns } from './WorkflowStageRow';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import type { WorkflowPendingKind } from '../../../state/workflowDomain';
import { useNow } from '../../../hooks/useNow';
import { buttonAt, useFocusAfterAction } from '../../../hooks/useFocusAfterAction';
import { WorkflowIcon } from '../icons';
import { waitingNodeIds, workflowDisplayName } from '../backgroundWork/workflowCardModel';
import { cardStages, defaultStage, nodeTree, type CardStage } from '../backgroundWork/workflowStages';
import { useWorkflowScriptCommands } from './workflowScriptCommands';
import './WorkflowRunCard.css';

export function WorkflowActions({ run, pending, onAction, focusFallback }: {
  run: WorkflowRunDtoV1;
  pending?: WorkflowPendingKind;
  onAction?: (action: WorkflowAction) => void;
  /** Where focus goes when the action pressed leaves no control in its place (Stop). */
  focusFallback?: () => HTMLElement | null;
}) {
  const focusAfter = useFocusAfterAction(!!pending);
  if (!onAction || run.actions.length === 0) return null;
  return (
    <>
      {run.actions.map((action, index) => (
        <button
          key={action}
          type="button"
          disabled={!!pending}
          onClick={(event) => {
            const row = event.currentTarget.parentElement;
            focusAfter(() => buttonAt(row, index) ?? focusFallback?.());
            onAction(action);
          }}
          aria-label={`${ACTION_LABEL[action]} workflow ${run.name}`}
          aria-busy={pending === action || undefined}
          className="workflow-action"
          data-action={action}
        >
          {pending === action ? `${ACTION_LABEL[action]}…` : ACTION_LABEL[action]}
        </button>
      ))}
    </>
  );
}

/** The stage a request that names no step belongs to: the one at work, else the next to start. */
function askedStage(stages: readonly CardStage[]): CardStage | undefined {
  const at = (state: CardStage['state']) => stages.find((stage) => stage.state === state);
  return at('waiting') ?? at('running') ?? at('watch') ?? at('queued');
}

/** Each stage's open requests, and those with no stage to stand under. */
function asksByStage(stages: readonly CardStage[], approvals: readonly WorkflowApprovalDto[]): { of: ReadonlyMap<string, WorkflowApprovalDto[]>; rest: WorkflowApprovalDto[] } {
  const of = new Map<string, WorkflowApprovalDto[]>();
  const rest: WorkflowApprovalDto[] = [];
  for (const approval of approvals) {
    const named = approval.nodeId === undefined ? undefined
      : stages.find((stage) => stage.node?.id === approval.nodeId || [...stage.leaves, ...(stage.waits ?? [])].some((node) => node.id === approval.nodeId));
    const stage = named ?? askedStage(stages);
    if (stage) of.set(stage.key, [...(of.get(stage.key) ?? []), approval]);
    else rest.push(approval);
  }
  return { of, rest };
}

/**
 * A workflow launched by this message, while it runs: its name and total
 * time, then a column per stage with its agents as seats (WorkflowColumns),
 * on the raised ground. A seat opens in place; from there the run opens in
 * Background work, which has its description, runtimes, tokens and controls.
 * What it waits on the person for is answered at the bottom of the pane: the
 * seat only says so.
 */
export function WorkflowRunCard({ run, identity, error, onOpen }: {
  run: WorkflowRunDtoV1;
  /** Given where a step's own commands (Check now, Stop waiting) can be sent from here. */
  identity?: AgentResourceIdentity;
  error?: string;
  onOpen?: () => void;
}) {
  const stepRuns = useCardRuns(run);
  const commands = useWorkflowScriptCommands(identity ?? null);
  const live = !isWorkflowRunTerminal(run.status);
  const now = useNow(1_000, live);
  const { kind } = workflowChipOf(run);
  const tree = nodeTree(run.nodes);
  const waiting = waitingNodeIds(run);
  const stages = cardStages(run, tree, waiting, runNounTitle(run.runtime));
  const asks = asksByStage(stages, run.approvals ?? []);
  const current = defaultStage(stages);
  // Before its first stage the run's own line says what it does.
  const doing = stages.length === 0 && asks.rest.length === 0 ? workflowNow(run, now) : undefined;
  return (
    <article
      data-testid="workflow-run-card"
      aria-label={`Workflow ${run.name}, ${kind === 'needs-you' ? 'needs approval' : kind === 'waiting' ? 'waiting' : WORKFLOW_STATUS_LABEL[run.status]}`}
      className="chat-ground seat-ground wf-chat wf-chat-run"
      // A tap here is for its rows; it does not reveal the message's actions (index.css's touch rule for them).
      data-tap-target="true"
    >
      <div className="seat-ground__head">
        <WorkflowIcon size="lg" />
        <span role="heading" aria-level={3} className="wf-head__name">{workflowDisplayName(run.name)}</span>
        <span className="wf-head__end"><RowTime ms={workflowElapsedMs(run, now)} live={live} /></span>
      </div>
      {run.overrides?.map((line) => <p key={line} data-testid="workflow-override" className="wf-line">{line}</p>)}
      {stages.length > 0 && (
        <WorkflowColumns run={run} tree={tree} waiting={waiting} now={now} stepRuns={stepRuns} commands={commands} onOpen={onOpen} stages={stages} asks={asks.of} current={current} />
      )}
      {asks.rest.length > 0 && <WorkflowAsksRow asks={asks.rest} />}
      {doing && <p data-testid="workflow-now" className="wf-line">{doing.detail}</p>}
      {!live && run.statusDetail && run.status !== 'completed' && <p className="wf-line" data-tone={run.status === 'failed' ? 'failed' : undefined}>{run.statusDetail}</p>}
      {error && <p role="alert" className="wf-line" data-tone="failed">{error}</p>}
    </article>
  );
}
