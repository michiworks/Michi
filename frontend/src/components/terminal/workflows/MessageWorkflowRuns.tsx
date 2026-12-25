import React, { useMemo } from 'react';
import type { WorkflowRunDtoV1, WorkflowRunStatus } from 'michi-shared';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import {
  useFinishedWorkflowRuns,
  useWorkflowRun,
  workflowRunKey,
  type WorkflowPendingKind,
  type WorkflowPlacement,
} from '../../../state/workflowDomain';
import { RevealList, RevealOnShow, type RevealRow } from '../agentBlockMotion';
import type { FindProbe } from '../findFolds';
import { WorkflowIcon } from '../icons';
import { WorkFold, type WorkMark } from '../WorkRow';
import { workflowDisplayName } from '../backgroundWork/workflowCardModel';
import { WORKFLOW_CHIP, workflowElapsedMs } from './workflowPresentation';
import { WorkflowRunCard } from './WorkflowRunCard';
import { fewLines, OpenInBackgroundWork, RowTime } from './WorkflowStageRow';
import { WorktreeChanges, worktreeChangesLine } from './WorktreeChanges';
import { useWorkflowScriptCommands } from './workflowScriptCommands';
import './WorkflowRunCard.css';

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
  const { resource, error } = useWorkflowRun(workflowRunKey(identity));
  return (
    <RevealOnShow show={!!resource} enter={enter}>
      {resource && <WorkflowRunCard run={resource.value} error={error} onOpen={onOpen ? () => onOpen(identity, resource.value.name) : undefined} />}
    </RevealOnShow>
  );
});

/** Counts read done, failed, stopped. The open list shows those groups in reverse. */
const FOLD_STATUSES = ['completed', 'failed', 'cancelled'] as const;
const FOLD_MARK: Record<typeof FOLD_STATUSES[number], WorkMark> = { completed: 'done', failed: 'failed', cancelled: 'stopped' };

/**
 * One finished run as one row, with no ground: how it ended, its name, what
 * it changed and how long it took. It opens in place to why it ended early,
 * and to its changes with Apply and Discard, as Background work offers them,
 * or to what it answered.
 */
export function FinishedRunLine({ run, identity, pending, error, onOpen }: {
  run: WorkflowRunDtoV1;
  /** Given where its changes can be applied from here. */
  identity?: AgentResourceIdentity;
  pending?: WorkflowPendingKind;
  /** A command on it that failed. */
  error?: string;
  onOpen?: () => void;
}) {
  const commands = useWorkflowScriptCommands(identity ?? null);
  const status = FOLD_STATUSES.find((ended) => ended === run.status);
  if (!status) return null;
  const { changes } = run;
  const why = status === 'completed' ? undefined : fewLines(run.statusDetail);
  const result = changes ? undefined : fewLines(run.result);
  const find: FindProbe = (query) => query.text(why) || query.text(result) || !!changes?.files.some((file) => query.text(file.path));
  return (
    <section className="wf-chat-rows wf-ended" data-testid="workflow-run-line" data-status={run.status} aria-label={`Workflow ${run.name}`}>
      <WorkFold
        foldKey={`workflow ${run.id}`}
        mark={FOLD_MARK[status]}
        find={find}
        end={<RowTime ms={workflowElapsedMs(run)} live={false} />}
        body={(
          <div className="wf-open">
            {why && <p className="wf-open__text" data-tone={status === 'failed' ? 'failed' : undefined}>{why}</p>}
            {result && <p className="wf-open__text">{result}</p>}
            {changes && (
              <WorktreeChanges inChat changes={changes} commands={commands} pending={pending === 'apply' || pending === 'discard' ? pending : undefined}
                stepName={(nodeId) => run.nodes.find((node) => node.id === nodeId)?.title} />
            )}
            <OpenInBackgroundWork onOpen={onOpen} />
          </div>
        )}
      >
        {workflowDisplayName(run.name)}{changes && <>{' '}<span data-testid="workflow-changes-line" className="wf-quiet">{worktreeChangesLine(changes)}</span></>}
      </WorkFold>
      {error && <p role="alert" className="wf-line" data-tone="failed">{error}</p>}
    </section>
  );
}

/** A finished run's row, subscribed to its own run. */
function ConnectedFinishedRunLine({ identity, onOpen }: { identity: AgentResourceIdentity; onOpen?: OpenRun }) {
  const { resource, pending, error } = useWorkflowRun(workflowRunKey(identity));
  if (!resource) return null;
  const run = resource.value;
  return <FinishedRunLine run={run} identity={identity} pending={pending} error={error} onOpen={onOpen ? () => onOpen(identity, run.name) : undefined} />;
}

/** Two or more finished runs: one row of counts that opens to theirs. Inside each outcome, runs keep their launch order. */
function FinishedWorkflowRuns({ runs, finished, onOpen }: {
  runs: readonly WorkflowPlacement[];
  finished: ReadonlyMap<string, WorkflowRunStatus>;
  onOpen?: OpenRun;
}) {
  const groups = FOLD_STATUSES.map((status) => {
    const placements = runs.filter(({ identity }) => finished.get(workflowRunKey(identity)) === status);
    return { status, placements, label: `${placements.length} ${WORKFLOW_CHIP[status].label.toLowerCase()}` };
  }).filter(({ placements }) => placements.length > 0);
  return (
    <section className="wf-chat-rows wf-ended" aria-label={`${finished.size} finished workflows`}>
      <WorkFold
        foldKey={`workflows ${runs[0].identity.id}`}
        mark={null}
        glyph={<WorkflowIcon size="lg" />}
        body={(
          <ul className="wf-ended__list" aria-label="Finished workflow runs">
            {[...groups].reverse().flatMap(({ placements }) => placements.map(({ identity }) => (
              <li key={workflowRunKey(identity)}><ConnectedFinishedRunLine identity={identity} onOpen={onOpen} /></li>
            )))}
          </ul>
        )}
      >
        Workflows{' '}
        <span className="wf-quiet">
          {groups.map(({ status, label }, index) => (
            <React.Fragment key={status}>{index > 0 && ', '}<span data-status={status} className={status === 'failed' ? 'wf-failed' : undefined}>{label}</span></React.Fragment>
          ))}
        </span>
      </WorkFold>
    </section>
  );
}

/**
 * Workflow runs a message launched, under its body and above its action row.
 * Live runs keep their cards. A finished run never keeps one: a single
 * finished run is one line with its name, and two or more fold into one line
 * of counts, above the cards. A card that finishes collapses out as the line
 * grows in or recounts. The line's red mark keeps a failure in view; opened,
 * it says why.
 */
export function MessageWorkflowRuns({ runs, onOpen, enter = false }: {
  runs: readonly WorkflowPlacement[];
  onOpen?: OpenRun;
  /** The message was made on screen: a card whose run is read later grows in. */
  enter?: boolean;
}) {
  const keys = useMemo(() => runs.map((placement) => workflowRunKey(placement.identity)), [runs]);
  const finished = useFinishedWorkflowRuns(keys);
  const rows: RevealRow[] = [];
  if (finished.size === 1) {
    const only = runs[keys.findIndex((key) => finished.has(key))];
    rows.push({ key: 'finished', node: <ConnectedFinishedRunLine identity={only.identity} onOpen={onOpen} /> });
  } else if (finished.size > 1) {
    rows.push({ key: 'finished', node: <FinishedWorkflowRuns runs={runs} finished={finished} onOpen={onOpen} /> });
  }
  runs.forEach((placement, index) => {
    if (finished.has(keys[index])) return;
    rows.push({ key: keys[index], node: <ConnectedWorkflowRunCard identity={placement.identity} onOpen={onOpen} enter={enter} /> });
  });
  return (
    <div style={{ margin: '10px 0 6px' }}>
      <RevealList rows={rows} gap={6} />
    </div>
  );
}
