import React from 'react';
import { isWorkflowRunTerminal, isWorkflowWorkNode, workflowProgress, type WorkflowAction, type WorkflowRunDtoV1 } from 'michi-shared';
import {
  ACTION_LABEL,
  NODE_STATUS_COLOR,
  RUNTIME_LABEL,
  RUN_NOUN,
  WORKFLOW_STATUS_LABEL,
  workflowChipOf,
  workflowElapsedLabel,
  workflowNow,
  workflowRuntimes,
  workflowStartedByLabel,
  workflowTokensLabel,
} from './workflowPresentation';
import { StepRunChildren, useCardRuns, workflowStepRunId } from './StepRunChildren';
import { WorkflowApprovals } from './WorkflowApprovals';
import { RuntimeDot, RuntimeNames } from './RuntimeDot';
import { worktreeChangesLine } from './WorktreeChanges';
import type { WorkflowPendingKind } from '../../../state/workflowDomain';
import { FadeOnChange, RevealOnShow } from '../agentBlockMotion';
import { useNow } from '../../../hooks/useNow';
import { buttonAt, useFocusAfterAction } from '../../../hooks/useFocusAfterAction';
import { cardClickOpens } from '../../../lib/cardClick';
import { HoverTip } from '../../ui/Popover';
import { WorkflowIcon } from '../icons';
import { SEGMENT_COLOR } from '../backgroundWork/workCardParts';
import './runChip.css';
import './WorkflowRunCard.css';

/**
 * A workflow launched by this message, under the chip that launched it.
 * The shared card shell and the drawer's status chip: the workflow's icon, its
 * name and the status with the elapsed time on one row, a
 * progress strip of the run's agents/steps, the live "now" strip, and a
 * footer. The card carries no run controls (they live in the run's detail);
 * a click anywhere on it opens the run, and its › is the keyboard target.
 */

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

/** One cell per agent/step, colored by status (a change eases in); hover names it. */
function ProgressRow({ run }: { run: WorkflowRunDtoV1 }) {
  const leaves = run.nodes.filter(isWorkflowWorkNode);
  if (leaves.length === 0) return null;
  const progress = workflowProgress(run);
  return (
    <div className="workflow-run-card__progress">
      <div aria-hidden className="workflow-run-card__segments">
        {leaves.slice(0, 48).map((node) => (
          <span
            key={node.id}
            title={`${node.title} · ${node.status}`}
            className={node.status === 'running' ? 'workflow-run-card__segment term-dot-i--run' : 'workflow-run-card__segment'}
            style={{
              background: node.status === 'completed' ? SEGMENT_COLOR.completed
                : node.status === 'queued' || node.status === 'skipped' ? 'var(--term-line)' : NODE_STATUS_COLOR[node.status],
            }}
          />
        ))}
      </div>
      <span className="workflow-run-card__count">
        <b>{progress.done}</b>/{progress.total} {RUN_NOUN[run.runtime]}
        {progress.failed > 0 && <span style={{ color: 'var(--term-danger-text)' }}> · {progress.failed} failed</span>}
      </span>
    </div>
  );
}

export function WorkflowRunCard({ run, pending, error, onOpen, onAnswer }: {
  run: WorkflowRunDtoV1;
  pending?: WorkflowPendingKind;
  error?: string;
  onOpen?: () => void;
  onAnswer?: (approvalId: string, optionId: string) => void;
}) {
  const stepRuns = useCardRuns(run);
  const live = !isWorkflowRunTerminal(run.status);
  const now = useNow(1_000, live);
  const doing = workflowNow(run, now);
  const chip = workflowChipOf(run);
  const needsYou = chip.kind === 'needs-you';
  const waiting = chip.kind === 'waiting';
  const tokens = workflowTokensLabel(run);
  // A script run names the runtimes its steps use (U1); Claude's and Kiro's name their own.
  const runtimes = run.runtime === 'michi' ? workflowRuntimes(run) : [];
  const startedBy = workflowStartedByLabel(run);
  return (
    <article
      data-testid="workflow-run-card"
      aria-label={`Workflow ${run.name}, ${needsYou ? 'needs approval' : waiting ? 'waiting' : WORKFLOW_STATUS_LABEL[run.status]}`}
      className={onOpen ? 'workflow-run-card workflow-run-card--opens' : 'workflow-run-card'}
      // A tap here opens the run; it does not reveal the message's actions (index.css's touch rule for them).
      data-tap-target={onOpen ? 'true' : undefined}
      onClick={onOpen ? (event) => { if (cardClickOpens(event)) onOpen(); } : undefined}
    >
      <div className="workflow-run-card__top">
        <HoverTip label="Workflow"><span className="workflow-run-card__icon-wrap"><WorkflowIcon size="lg" className="workflow-run-card__icon" /></span></HoverTip>
        <h3 className="workflow-run-card__name">{run.name}</h3>
        {/* A new status fades in in its colour; sections that appear later grow in. */}
        <FadeOnChange
          k={chip.kind}
          className="run-chip"
          style={{ color: chip.color, background: chip.fill }}
        >
          {waiting ? <span aria-hidden>◷</span>
            : live ? <span className={run.status === 'running' && !needsYou ? 'term-dot-i term-dot-i--run' : 'term-dot-i'} aria-hidden /> : null}
          {chip.label}
          <span className="run-chip__time">{workflowElapsedLabel(run, now)}</span>
        </FadeOnChange>
      </div>
      {run.description && run.description !== run.name && (
        <p className="workflow-run-card__description">{run.description}</p>
      )}
      {run.overrides?.map((line) => (
        <p key={line} data-testid="workflow-override" className="workflow-run-card__detail wf-notice">{line}</p>
      ))}
      <ProgressRow run={run} />
      {run.nodes.map((node) => {
        const id = workflowStepRunId(run.id, node, stepRuns);
        return id && <StepRunChildren key={node.id} runId={id} workspaceId={run.workspaceId} step={node.title} />;
      })}
      <RevealOnShow show={!!doing}>
        <div data-testid="workflow-now" className="workflow-run-card__now" data-wait={doing?.wait ? '' : undefined}>
          <span aria-hidden className="workflow-run-card__caret">{doing?.wait ? '◷' : '❯'}</span>
          {doing?.step && (
            <span data-testid="workflow-now-step" className="workflow-run-card__step">
              {doing.runtime ? <span className="wf-rt-model"><RuntimeDot runtimeId={doing.runtime} />{doing.step}</span> : doing.step}
            </span>
          )}
          <span className="workflow-run-card__doing" style={run.status === 'paused' ? { color: 'var(--term-waiting-text)' } : undefined}>{doing?.detail}</span>
        </div>
      </RevealOnShow>
      <RevealOnShow show={needsYou}>
        <div data-card-click="ignore" style={{ marginTop: 10 }}><WorkflowApprovals run={run} busy={pending === 'answer'} onAnswer={onAnswer} /></div>
      </RevealOnShow>
      <RevealOnShow show={!live && !!run.statusDetail && run.status !== 'completed'}>
        <p className="workflow-run-card__detail" style={{ color: run.status === 'failed' ? 'var(--term-danger-text)' : 'var(--term-muted)' }}>{run.statusDetail}</p>
      </RevealOnShow>
      <RevealOnShow show={!live && !!run.changes}>
        {run.changes && <p data-testid="workflow-changes-line" className="workflow-run-card__detail" style={{ color: 'var(--term-mid)' }}>{worktreeChangesLine(run.changes)}</p>}
      </RevealOnShow>
      <RevealOnShow show={!!error}>
        <div role="alert" className="workflow-run-card__detail" style={{ fontSize: 'var(--fs-xs)', color: 'var(--term-danger-text)' }}>{error}</div>
      </RevealOnShow>
      <div className="workflow-run-card__foot">
        {runtimes.length > 0 ? <RuntimeNames runtimes={runtimes} /> : <span>{RUNTIME_LABEL[run.runtime]}</span>}
        {tokens && (<><span aria-hidden className="workflow-run-card__sep">·</span><span className="workflow-run-card__mono">{tokens}</span></>)}
        {startedBy && (<><span aria-hidden className="workflow-run-card__sep">·</span><span data-testid="workflow-started-by">{startedBy}</span></>)}
        {onOpen && (
          <button type="button" onClick={onOpen} aria-label={`Open workflow ${run.name}`} className="workflow-run-card__open">
            <span aria-hidden>›</span>
          </button>
        )}
      </div>
    </article>
  );
}
