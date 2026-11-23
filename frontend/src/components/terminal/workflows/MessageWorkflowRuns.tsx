import React, { useId, useMemo, useRef, useState } from 'react';
import type { WorkflowRunStatus } from 'michi-shared';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import {
  useFinishedWorkflowRuns,
  useOptionalWorkflowDomain,
  useWorkflowRun,
  workflowRunKey,
  type WorkflowPlacement,
} from '../../../state/workflowDomain';
import { FadeOnChange, Reveal, RevealList, RevealOnShow, type RevealRow } from '../agentBlockMotion';
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CircleStopIcon, ErrorIcon, WorkflowIcon } from '../icons';
import { WORKFLOW_CHIP, WORKFLOW_STATUS_LABEL, workflowElapsedLabel } from './workflowPresentation';
import { WorkflowRunCard } from './WorkflowRunCard';

type OpenRun = (identity: AgentResourceIdentity, name: string) => void;

/**
 * One card, subscribed to its own run so other runs' progress skips it. A run
 * read after the card mounted grows in under a message made on screen (`enter`).
 */
const ConnectedWorkflowRunCard = React.memo(function ConnectedWorkflowRunCard({ identity, onOpen, enter }: {
  identity: AgentResourceIdentity;
  onOpen?: OpenRun;
  enter: boolean;
}) {
  const domain = useOptionalWorkflowDomain();
  const { resource, pending, error } = useWorkflowRun(workflowRunKey(identity));
  return (
    <RevealOnShow show={!!resource} enter={enter}>
      {resource && (
        <WorkflowRunCard
          run={resource.value}
          pending={pending}
          error={error}
          onAnswer={domain ? (approvalId, optionId) => { void domain.answer(identity, approvalId, optionId); } : undefined}
          onOpen={onOpen ? () => onOpen(identity, resource.value.name) : undefined}
        />
      )}
    </RevealOnShow>
  );
});

/** A message's finished runs fold into one line once it has this many, or at once when one failed. */
const FOLD_AT = 2;

/** Counts read done, failed, stopped. The open list shows those groups in reverse. */
const FOLD_STATUSES = ['completed', 'failed', 'cancelled'] as const;
type FoldStatus = typeof FOLD_STATUSES[number];
const FOLD_ICON = { completed: CheckIcon, failed: ErrorIcon, cancelled: CircleStopIcon };

function FoldOutcome({ status, children }: { status: FoldStatus; children: React.ReactNode }) {
  const Icon = FOLD_ICON[status];
  return <span className="workflow-fold__status" data-status={status}><Icon size="md" /><span>{children}</span></span>;
}

/** A folded run as one line; a click opens the run, as its card would. */
function FoldedRunRow({ identity, status, onOpen }: { identity: AgentResourceIdentity; status: FoldStatus; onOpen?: OpenRun }) {
  const { resource } = useWorkflowRun(workflowRunKey(identity));
  if (!resource) return null;
  const run = resource.value;
  const content = (
    <>
      <span className="workflow-fold__name" title={run.name}>{run.name}</span>
      <FoldOutcome status={status}>{WORKFLOW_CHIP[status].label}</FoldOutcome>
      <span className="workflow-fold__time">{workflowElapsedLabel(run)}</span>
      {onOpen && <ChevronRightIcon size="sm" className="workflow-fold__open" />}
    </>
  );
  return (
    <li>
      {onOpen ? (
        <button
          type="button"
          className="workflow-fold__row"
          aria-label={`Open workflow ${run.name}, ${WORKFLOW_STATUS_LABEL[run.status]}`}
          onClick={() => onOpen(identity, run.name)}
        >
          {content}
        </button>
      ) : (
        <div className="workflow-fold__row">{content}</div>
      )}
    </li>
  );
}

/**
 * The whole summary toggles the list. Inside each outcome, runs keep their launch order.
 */
function FinishedWorkflowRuns({ runs, finished, onOpen }: {
  runs: readonly WorkflowPlacement[];
  finished: ReadonlyMap<string, WorkflowRunStatus>;
  onOpen?: OpenRun;
}) {
  const [open, setOpen] = useState(false);
  const openedByClickRef = useRef(false);
  const listId = useId();
  const groups = FOLD_STATUSES.map((status) => {
    const placements = runs.filter(({ identity }) => finished.get(workflowRunKey(identity)) === status);
    return { status, placements, label: `${placements.length} ${WORKFLOW_CHIP[status].label.toLowerCase()}` };
  }).filter(({ placements }) => placements.length > 0);
  return (
    <section className="workflow-fold" aria-label={`${finished.size} finished workflows`}>
      <button
        type="button"
        className="workflow-fold__head"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={`Workflows: ${groups.map(({ label }) => label).join(', ')}`}
        onClick={() => { openedByClickRef.current = !open; setOpen(!open); }}
      >
        <span className="workflow-fold__summary">
          <span className="workflow-fold__title">
            <span className="workflow-fold__mark"><WorkflowIcon size="lg" /></span>
            Workflows
          </span>
          <span className="workflow-fold__counts">
            {groups.map(({ status, label }) => (
              <FadeOnChange key={status} k={label} className="workflow-fold__count">
                <FoldOutcome status={status}>{label}</FoldOutcome>
              </FadeOnChange>
            ))}
          </span>
          <ChevronDownIcon size="md" className="workflow-fold__chevron" />
        </span>
      </button>
      <div id={listId}>
        <Reveal show={open} preset="group" scrollOnOpen={openedByClickRef}>
          <ul className="workflow-fold__list" aria-label="Finished workflow runs">
            {[...groups].reverse().flatMap(({ status, placements }) => placements.map(({ identity }) => (
              <FoldedRunRow key={workflowRunKey(identity)} identity={identity} status={status} onOpen={onOpen} />
            )))}
          </ul>
        </Reveal>
      </div>
    </section>
  );
}

/**
 * Workflow runs a message launched, under its body and above its action row.
 * Live runs keep their cards. Once FOLD_AT have finished, or one failed, the
 * finished ones fold into one line above the cards: a card that finishes
 * collapses out as the line grows in or recounts. The line's red count keeps
 * a failure in view, and the message's text says what went wrong.
 */
export function MessageWorkflowRuns({ runs, onOpen, enter = false }: {
  runs: readonly WorkflowPlacement[];
  onOpen?: OpenRun;
  /** The message was made on screen: a card whose run is read later grows in. */
  enter?: boolean;
}) {
  const keys = useMemo(() => runs.map((placement) => workflowRunKey(placement.identity)), [runs]);
  const finished = useFinishedWorkflowRuns(keys);
  const fold = finished.size >= FOLD_AT || [...finished.values()].includes('failed');
  const rows: RevealRow[] = [];
  if (fold) {
    rows.push({ key: 'finished', node: <FinishedWorkflowRuns runs={runs} finished={finished} onOpen={onOpen} /> });
  }
  runs.forEach((placement, index) => {
    if (fold && finished.has(keys[index])) return;
    rows.push({ key: keys[index], node: <ConnectedWorkflowRunCard identity={placement.identity} onOpen={onOpen} enter={enter} /> });
  });
  return (
    <div style={{ margin: '10px 0 6px' }}>
      <RevealList rows={rows} gap={6} />
    </div>
  );
}
