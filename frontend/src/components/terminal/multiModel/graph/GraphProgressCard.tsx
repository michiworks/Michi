import React, { useState } from 'react';
import {
  formatBudgetTokens,
  joinAnd,
  plural,
  stepRecordOf,
  type MultiModelGraphView,
  type StepRecord,
  type WorkflowApprovalDto,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import { useOptionalChatActions } from '../../../../state/chatStore';
import type { WorkflowPendingKind } from '../../../../state/workflowDomain';
import type { AgentResourceIdentity } from '../../../../state/agentIdentity';
import { useNow } from '../../../../hooks/useNow';
import {
  approvalKindWord,
  approvalText,
  formatDuration,
  isLongApproval,
  RUN_CHIP_COLOR,
  type ChipTone,
} from '../multiModelPresentation';
import { ModelGlyph } from '../MultiModelModelPicker';
import { ForkIcon, GanttIcon } from '../../icons';
import { GraphLanes } from './GraphLanes';
import {
  autonomyText,
  errorKindLabel,
  GRAPH_STEP_ENDED,
  graphViewOf,
  isPausing,
  laneLabel,
  pauseText,
  stepName,
  stepStatusWord,
} from './graphPresentation';
import { StepDrawer } from './StepDrawer';
import { useGraphCommands, type GraphCommands } from './useGraphCommands';
import '../../workflows/runChip.css';
import '../../workflows/WorkflowRunCard.css';
import '../MultiModelRunCard.css';
import './graph.css';

/**
 * A workflow plan's run from Start on, in the chat that proposed it: the
 * run's chip, one live line (the chain of the latest step that waits on the
 * user, else what holds the first thing that needs them, else a running
 * step's tool, else why the run pauses), the swimlanes (a chip opens its step's
 * drawer), what needs the user in the backend's order (approvals answered
 * in place; a pause is one row, from the run), how the run finishes, the tokens
 * used, and Stop all or Retry. Read-only (a Scheduled-only transcript)
 * drops the controls and keeps the approvals answerable.
 */

/** A row of Needs you: one step, or the run's pause with every step it holds. */
type NeedRow = { kind: 'step'; record: StepRecord } | { kind: 'paused'; records: StepRecord[] };

/**
 * What needs the user in the backend's needsYouRank order, the steps a pause
 * holds in one row where the first of them ranks. The pause is the run's: a
 * pause that holds no step (only the finish) has its row too, last.
 */
function needRows(records: readonly StepRecord[], view: MultiModelGraphView): NeedRow[] {
  const ranked = records.filter((record) => record.needsYouRank !== undefined).sort((a, b) => a.needsYouRank! - b.needsYouRank!);
  const rows: NeedRow[] = [];
  let paused: Extract<NeedRow, { kind: 'paused' }> | undefined;
  for (const record of ranked) {
    if (record.blockedBy?.kind !== 'run_paused') rows.push({ kind: 'step', record });
    else if (paused) paused.records.push(record);
    else rows.push(paused = { kind: 'paused', records: [record] });
  }
  if (!paused && isPausing(view)) rows.push({ kind: 'paused', records: [] });
  return rows;
}

function runChip(run: Pick<WorkflowRunDtoV1, 'startedAt' | 'endedAt' | 'updatedAt'>, view: MultiModelGraphView, now: number): { label: string; tone: ChipTone; time?: string } {
  const startedAt = view.startedAt ?? run.startedAt;
  switch (view.phase) {
    case 'running': return view.pauseRequested ? { label: 'Pausing', tone: 'wait' } : { label: 'Running', tone: 'run', time: formatDuration(now - startedAt) };
    case 'paused': return { label: 'Paused', tone: 'wait' };
    case 'completed': return { label: 'Done', tone: 'ok', time: formatDuration((run.endedAt ?? run.updatedAt) - startedAt) };
    case 'failed': return { label: 'Failed', tone: 'fail' };
    case 'interrupted': return { label: 'Interrupted', tone: 'stop' };
    case 'cancelled': return { label: 'Stopped', tone: 'stop' };
    case 'proposed': return { label: 'Needs you', tone: 'wait' };
  }
}

function finishText(view: MultiModelGraphView): { text: string; tone?: 'ok' | 'fail' } {
  const { finish } = view;
  const deliver = finish.kind === 'deliver' && finish.step ? stepName(view, finish.step) : undefined;
  switch (finish.status) {
    case 'pending': return { text: deliver ? `Then ${deliver}'s answer comes to this chat` : 'Then this chat writes the synthesis' };
    case 'queued':
    case 'running':
    case 'waiting': return { text: deliver ? `Delivering ${deliver}'s answer…` : 'Writing the synthesis…' };
    case 'completed': return { text: deliver ? `Delivered ${deliver}'s answer below` : 'Synthesis written below', tone: 'ok' };
    case 'failed': return { text: `${deliver ? "Couldn't deliver the answer" : "Couldn't write the synthesis"}${finish.error ? `: ${finish.error}` : ''}`, tone: 'fail' };
    default: return { text: deliver ? 'Not delivered' : 'Synthesis not written' };
  }
}

function ApprovalLine({ approval, busy, onAnswer }: {
  approval: WorkflowApprovalDto;
  busy: boolean;
  onAnswer?: GraphCommands['answer'];
}) {
  const [open, setOpen] = useState(false);
  const detail = approvalText(approval);
  const long = isLongApproval(approval);
  const toggle = () => setOpen((value) => !value);
  return (
    <div className="apl" role="group" aria-label={`Approval needed: ${approval.title}`} data-testid="graph-approval">
      <span className="ak">{approvalKindWord(approval)}</span>
      {detail && (
        <code
          className={open ? 'open agent-verbatim' : 'agent-verbatim'}
          role="button"
          tabIndex={0}
          aria-expanded={open}
          title={open ? 'Click to collapse' : 'Click to show all'}
          onClick={toggle}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); } }}
        >
          {detail}
        </code>
      )}
      {onAnswer && (
        <span className="bb">
          {approval.options.map((option, index) => (
            <button key={option.optionId} type="button" className={index === 0 && !long ? 'qbtn warn' : 'qbtn'} disabled={busy} onClick={() => onAnswer(approval.id, option.optionId)}>
              {option.name}
            </button>
          ))}
        </span>
      )}
      {long && <span className="note">Long request: check it in the branch</span>}
    </div>
  );
}

function StepNeed({ view, record, approval, pending, controls, onAnswer, onOpenBranch }: {
  view: MultiModelGraphView;
  record: StepRecord;
  approval?: WorkflowApprovalDto;
  pending?: WorkflowPendingKind;
  controls: GraphCommands | null;
  onAnswer?: GraphCommands['answer'];
  onOpenBranch?: (childNodeId: string) => void;
}) {
  const lane = view.lanes.find((candidate) => candidate.key === record.lane);
  const ended = GRAPH_STEP_ENDED.has(record.status);
  const failure = [record.errorKind && errorKindLabel(record.errorKind), record.error].filter(Boolean).join(': ');
  const child = record.childNodeId;
  return (
    <div className="gnrow" data-testid="graph-need" data-kind={record.blockedBy?.kind ?? record.status} data-step={record.stepId}>
      <div className="r1">
        {lane && <ModelGlyph runtimeId={lane.runtimeId} label={lane.runtimeLabel} />}
        <span className="who"><b>{stepName(view, record.stepId)}</b> · {laneLabel(record)}</span>
      </div>
      {approval
        ? <ApprovalLine approval={approval} busy={pending === 'answer'} onAnswer={onAnswer} />
        : <div className={ended ? 'line err' : 'line'}>{record.blockedBy?.text ?? (failure || stepStatusWord(record.status))}</div>}
      {((controls && !ended) || (onOpenBranch && child)) && (
        <div className="acts">
          {controls && !ended && (
            <button type="button" className="linkbtn" disabled={!!pending} onClick={() => controls.skipStep(record.stepId)}>
              {pending === 'step' ? 'Skipping…' : 'Skip this step'}
            </button>
          )}
          {onOpenBranch && child && <button type="button" className="linkbtn" onClick={() => onOpenBranch(child)}>Open branch</button>}
        </div>
      )}
    </div>
  );
}

function PausedNeed({ view, records, pending, controls, canContinue }: {
  view: MultiModelGraphView;
  records: StepRecord[];
  pending?: WorkflowPendingKind;
  controls: GraphCommands | null;
  canContinue: boolean;
}) {
  const [first] = records;
  const held = first ? `${plural(records.length, 'step')} held` : view.finish.status === 'pending' ? 'the finish held' : undefined;
  return (
    <div className="gnrow flush" data-testid="graph-need" data-kind="run_paused">
      <div className="r1"><span className="who"><b>{view.pauseReason === 'budget' ? 'Token budget' : 'Paused'}</b>{held && ` · ${held}`}</span></div>
      <div className="line">{first ? first.blockedBy!.root ?? `${stepName(view, first.stepId)} ${first.blockedBy!.text}` : pauseText(view)}</div>
      {controls && canContinue && view.pauseReason === 'budget' && (
        <div className="acts">
          <button type="button" className="qbtn" disabled={!!pending} onClick={controls.continueBudget}>
            {pending === 'budget' ? 'Continuing…' : '+50% and continue'}
          </button>
        </div>
      )}
    </div>
  );
}

function Budget({ view }: { view: MultiModelGraphView }) {
  const { limitTokens, usedTokens, unknownSteps = [] } = view.budget;
  if (limitTokens === null && usedTokens === 0 && unknownSteps.length === 0) return null;
  const used = limitTokens === null ? `${formatBudgetTokens(usedTokens)} tokens used` : `${formatBudgetTokens(usedTokens)} of ${formatBudgetTokens(limitTokens)} tokens used`;
  return (
    <div className="gbud" data-testid="graph-budget">
      <span>{used}</span>
      {unknownSteps.length > 0 && <span> · Usage unknown for {joinAnd(unknownSteps.map((stepId) => stepName(view, stepId)))}</span>}
      {limitTokens !== null && limitTokens > 0 && (
        <div className={usedTokens >= limitTokens ? 'gbar full' : 'gbar'} aria-hidden>
          <i style={{ width: `${Math.min(100, (usedTokens / limitTokens) * 100)}%` }} />
        </div>
      )}
    </div>
  );
}

/** What Save as preset asks the agent in the chat that proposed the run: the agent drafts the preset, and the user saves it from its card. */
function presetRequest(runId: string, title: string): string {
  return `Save the workflow "${title}" as a preset I can run again with /name: draft it with propose_multi_model_plan's presetDraft, from run ${runId}.`;
}

/** Nothing without the run's plan view (a stub is UnsupportedPlanCard's). */
export function GraphProgressCard({ run, identity, pending, error, readOnly, onOpenTimeline, onOpenStep, onOpenedPane }: {
  run: WorkflowRunDtoV1;
  identity: AgentResourceIdentity;
  pending?: WorkflowPendingKind;
  error?: string;
  /** A Scheduled-only transcript: no Stop, Skip, Continue or Retry; approvals stay answerable. */
  readOnly?: boolean;
  /** Open the run's timeline; without it the card has no Timeline link. */
  onOpenTimeline?: () => void;
  /** Open a step's drawer where the parent layers it (Background work's card); without it the card opens its own. */
  onOpenStep?: (stepId: string) => void;
  /** The card opened a branch's pane: a modal drawer around it closes. */
  onOpenedPane?: () => void;
}) {
  const chat = useOptionalChatActions();
  const commands = useGraphCommands(identity);
  const controls = readOnly ? null : commands;
  const [drawer, setDrawer] = useState<{ stepId: string; open: boolean } | null>(null);
  const view = graphViewOf(run);
  const now = useNow(1_000, view?.phase === 'running');
  if (!view) return null;
  const records = view.steps.flatMap((step) => stepRecordOf(run, step.id, now) ?? []);
  const rows = needRows(records, view);
  // The backend marks a chain that ends at the user; the latest wave's says what the run waits for downstream.
  const downstream = records.reduce<StepRecord | undefined>((latest, record) => (
    record.blockedBy?.needsYou && record.blockedBy.root && (!latest || record.wave > latest.wave) ? record : latest), undefined);
  const held = downstream ?? rows.flatMap((row) => (row.kind === 'step' ? [row.record] : row.records)).find((record) => record.blockedBy?.root);
  const working = held ? undefined : records.find((record) => record.status === 'running' && record.currentTool);
  const pause = !held && !working && isPausing(view) ? pauseText(view) : undefined;
  const chip = runChip(run, view, now);
  const finish = finishText(view);
  const onOpenBranch = chat ? (childNodeId: string) => {
    chat.openPanesSideBySide(view.callerNodeId, [childNodeId], { focusNodeId: childNodeId });
    onOpenedPane?.();
  } : undefined;
  const busy = !!pending;
  // The hub offers what the orchestrator registered for the run as it is now: Stop, and Resume (+50%) at a budget pause.
  const stopAll = run.actions.includes('stop');
  const canContinue = run.actions.includes('resume');
  // Retry is no hub control (v1's card decides it by phase too): a started run that ended with steps left.
  const retry = view.startedAt !== undefined && (view.phase === 'failed' || view.phase === 'interrupted' || view.phase === 'cancelled');
  const detail = view.phase !== 'running' ? run.statusDetail : undefined;
  const savePreset = view.phase === 'completed' && controls && chat
    ? () => chat.sendMessage(view.callerNodeId, presetRequest(run.id, view.title))
    : undefined;
  return (
    <article className="workflow-run-card mm-card" data-testid="graph-progress-card" data-phase={view.phase} aria-label={`Workflow ${view.title}, ${chip.label.toLowerCase()}`}>
      <div className="top">
        <span className="eb"><span className="ic"><ForkIcon /></span>Workflow{view.presetRef && ` · ${view.presetRef.name}`}</span>
        <span className="run-chip" data-testid="graph-chip-run" style={{ color: RUN_CHIP_COLOR[chip.tone].color, background: RUN_CHIP_COLOR[chip.tone].fill }}>
          {chip.tone === 'run' && <span className="dot term-dot-i--run" />}
          {chip.label}
          {chip.time && <span className="run-chip__time">{chip.time}</span>}
        </span>
      </div>
      <h3 className="title">{view.title}</h3>
      {(detail || (retry && controls)) && (
        <div className="status">
          {detail && <span>{detail}</span>}
          {retry && controls && (
            <button type="button" className="qbtn" disabled={busy || !!view.settling} title={view.settling ? 'Waiting for its turns to stop' : undefined} onClick={controls.retry}>
              {pending === 'retry' ? 'Retrying…' : 'Retry'}
            </button>
          )}
        </div>
      )}
      {held && <p className="glive" data-testid="graph-live">{held.blockedBy!.root}</p>}
      {working && (
        <p className="glive now ellip agent-verbatim" data-testid="graph-live"><span className="k">❯</span> {stepName(view, working.stepId)} · {working.currentTool}</p>
      )}
      {pause && <p className="glive" data-testid="graph-live">{pause}</p>}
      <GraphLanes view={view} records={records} onOpenStep={onOpenStep ?? ((stepId) => setDrawer({ stepId, open: true }))} />
      {rows.length > 0 && (
        <section className="gneed" aria-label="Needs you">
          <h4>Needs you ({rows.length})</h4>
          {rows.map((row) => (row.kind === 'paused'
            ? <PausedNeed key="paused" view={view} records={row.records} pending={pending} controls={controls} canContinue={canContinue} />
            : (
              <StepNeed
                key={row.record.stepId}
                view={view}
                record={row.record}
                approval={run.approvals?.find((candidate) => candidate.nodeId === row.record.stepId)}
                pending={pending}
                controls={controls}
                onAnswer={commands?.answer}
                onOpenBranch={onOpenBranch}
              />
            )))}
        </section>
      )}
      <p className={finish.tone === 'ok' ? 'gfin c-ok' : finish.tone === 'fail' ? 'gfin c-fail' : 'gfin'} data-testid="graph-finish-status">{finish.text}</p>
      <Budget view={view} />
      {error && <div role="alert" className="alert">{error}</div>}
      <div className="foot2">
        <span>{view.autonomy ? `Permissions: ${autonomyText(view.autonomy)}` : 'Permissions as this chat'} · {plural(view.lanes.length, 'lane')}</span>
        {((stopAll && controls) || onOpenTimeline || savePreset) && (
          <span className="fa">
            {onOpenTimeline && <button type="button" className="linkbtn" onClick={onOpenTimeline}><GanttIcon /> Timeline</button>}
            {savePreset && <button type="button" className="linkbtn" disabled={busy} onClick={savePreset}>Save as preset</button>}
            {stopAll && controls && (
              <button type="button" className="linkbtn" disabled={busy} onClick={controls.stop}>{pending === 'stop' ? 'Stop all…' : 'Stop all'}</button>
            )}
          </span>
        )}
      </div>
      {drawer && (
        <StepDrawer
          run={run}
          identity={identity}
          stepId={drawer.stepId}
          open={drawer.open}
          onClose={() => setDrawer((current) => current && { ...current, open: false })}
        />
      )}
    </article>
  );
}
