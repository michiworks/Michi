import React, { useId, useState } from 'react';
import {
  joinAnd,
  plural,
  type ChatPermissionChoice,
  type MultiModelGraphLaneView,
  type MultiModelGraphStepView,
  type MultiModelGraphView,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import type { AgentResourceIdentity } from '../../../../state/agentIdentity';
import type { WorkflowPendingKind } from '../../../../state/workflowDomain';
import { RUN_CHIP_COLOR } from '../multiModelPresentation';
import { ModelGlyph } from '../MultiModelModelPicker';
import { ForkIcon } from '../../icons';
import { GraphLanes } from './GraphLanes';
import { accessBadge, autonomyText, graphViewOf, laneLabel, stepName, stepsByWave } from './graphPresentation';
import { useGraphCommands, type GraphCommands } from './useGraphCommands';
import '../../workflows/runChip.css';
import '../../workflows/WorkflowRunCard.css';
import '../MultiModelRunCard.css';
import './graph.css';

/**
 * A workflow plan (plan v2) before Start, in the chat that proposed it: one
 * sentence on what runs, the lanes as swimlanes, the lanes' models and
 * access, the steps in the backend's waves with what each reads (prompts
 * folded), and how the run finishes. The user picks the lanes' permission
 * and an optional token budget and presses Start; changes go through the
 * composer, and the agent revises the plan in place. Read-only (a
 * Scheduled-only transcript) drops the controls.
 */

const CONTEXT = {
  fork: { word: 'Fork', explained: "Fork: inherits this conversation's history" },
  fresh: { word: 'Fresh', explained: 'Fresh: only the prompt the agent wrote' },
} as const;

const BUDGET = /^(\d+(?:\.\d+)?)\s*([km]?)$/i;
const BUDGET_UNIT: Record<string, number> = { '': 1, k: 1_000, m: 1_000_000 };

/** A typed token budget: undefined when empty (no limit), null when it is not a count. "500k", "1.5M", "200,000". */
function parseBudget(text: string): number | undefined | null {
  const trimmed = text.replace(/[,_\s]/g, '');
  if (!trimmed) return undefined;
  const match = BUDGET.exec(trimmed);
  const tokens = match ? Math.round(Number(match[1]) * BUDGET_UNIT[match[2].toLowerCase()]) : NaN;
  return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : null;
}

/** The plan's budget as the field shows it, exactly: "1.5M", "800k", "1234". */
function budgetText(tokens: number | null): string {
  if (tokens === null) return '';
  if (tokens >= 1_000_000 && Number.isInteger(tokens / 100_000)) return `${tokens / 1_000_000}M`;
  if (tokens >= 1_000 && Number.isInteger(tokens / 100)) return `${tokens / 1_000}k`;
  return String(tokens);
}

function laneOf(view: MultiModelGraphView, step: MultiModelGraphStepView): MultiModelGraphLaneView | undefined {
  return view.lanes.find((lane) => lane.key === step.lane);
}

/** "First draft on Opus 5.5, then Reviewer A and Reviewer B on GPT-6.1 and Gemini 3.1 (read-only). Delivers draft's answer to this chat." */
function PlanSummary({ view }: { view: MultiModelGraphView }) {
  const name = (stepId: string) => stepName(view, stepId);
  const { finish } = view;
  return (
    <p className="gsum" data-testid="graph-summary">
      {stepsByWave(view).map(({ wave, steps }, index) => {
        const models = [...new Set(steps.flatMap((step) => laneOf(view, step)?.modelLabel ?? []))];
        const readOnly = steps.every((step) => step.access === 'read-only');
        return (
          <React.Fragment key={wave}>
            {index === 0 ? 'First ' : ', then '}<b>{joinAnd(steps.map((step) => name(step.id)))}</b> on {joinAnd(models)}{readOnly && ' (read-only)'}
          </React.Fragment>
        );
      })}
      {'. '}
      {finish.kind === 'deliver' && finish.step
        ? <>Delivers <b>{name(finish.step)}</b>&apos;s answer to this chat.</>
        : <>This chat then writes the synthesis{finish.from?.length ? <> from <b>{joinAnd(finish.from.map(name))}</b></> : null}.</>}
    </p>
  );
}

function inputsSummary(view: MultiModelGraphView, step: MultiModelGraphStepView): string {
  const names = step.inputs.map((stepId) => stepName(view, stepId));
  if (names.length === 0) return 'Starts from its prompt';
  if (step.minInputs >= names.length) return `Reads ${joinAnd(names)}`;
  const rest = step.quorumWaitMin !== undefined ? `, it waits up to ${step.quorumWaitMin} min for the rest` : `, it starts`;
  return `Reads ${joinAnd(names)}; with ${step.minInputs} of ${names.length} in${rest}`;
}

function Prompt({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((value) => !value);
  return (
    <div
      className={open ? 'pp2 open' : 'pp2'}
      role="button"
      tabIndex={0}
      aria-expanded={open}
      title={open ? 'Click to collapse' : 'Click to show all'}
      onClick={toggle}
      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); } }}
    >
      {text}
    </div>
  );
}

function LaneRow({ lane }: { lane: MultiModelGraphLaneView }) {
  const [explain, setExplain] = useState(false);
  const badge = accessBadge(lane.access);
  const context = CONTEXT[lane.context];
  return (
    <div className="prow2" data-testid="graph-lane" data-key={lane.key}>
      <div className="r1">
        <ModelGlyph runtimeId={lane.runtimeId} label={lane.runtimeLabel} />
        <span className="who"><b>{lane.label}</b> · {laneLabel(lane)}</span>
        <button type="button" className="ctxq" title={context.explained} aria-expanded={explain} onClick={() => setExplain((open) => !open)}>
          {context.word}
        </button>
        <span className={`gbadge ${badge.tone}`} title={badge.title}>{badge.text}</span>
      </div>
      {explain && <p className="ctxx">{context.explained}</p>}
    </div>
  );
}

function StepRow({ view, step }: { view: MultiModelGraphView; step: MultiModelGraphStepView }) {
  const lane = laneOf(view, step);
  const name = stepName(view, step.id);
  return (
    <div className="prow2" data-testid="graph-plan-step" data-step={step.id}>
      <div className="r1">
        {lane && <ModelGlyph runtimeId={lane.runtimeId} label={lane.runtimeLabel} />}
        <span className="who"><b>{name}</b>{lane && lane.label !== name && <> · {lane.label}</>}</span>
      </div>
      <p className="gin">{inputsSummary(view, step)}</p>
      {step.promptPreview && <Prompt text={step.promptPreview} />}
    </div>
  );
}

function PlanControls({ view, pending, controls, onRefresh }: {
  view: MultiModelGraphView;
  pending?: WorkflowPendingKind;
  controls: GraphCommands;
  onRefresh?: () => void;
}) {
  const choices = view.autonomyChoices;
  const [picked, setPicked] = useState<ChatPermissionChoice | undefined>(choices[0]);
  const [budget, setBudget] = useState(() => budgetText(view.budget.limitTokens));
  const group = useId();
  // The chat's permission may narrow the choices under the card: the narrowest one left.
  const autonomy = picked && choices.includes(picked) ? picked : choices[0];
  const budgetTokens = parseBudget(budget);
  const busy = !!pending;
  const start = () => {
    if (!autonomy || budgetTokens === null) return;
    void controls.start({ expectedRevision: view.planRevision, autonomy, ...(budgetTokens !== undefined ? { budgetTokens } : {}) })
      .then((result) => { if (result === 'revision_mismatch') onRefresh?.(); });
  };
  return (
    <>
      <div className="meta2 gctl">
        <div className="gfield">
          <span id={`${group}-label`}>Permissions</span>
          <span className="gseg" role="radiogroup" aria-labelledby={`${group}-label`} title="None is wider than this chat's own">
            {choices.map((choice) => (
              <label key={choice} className={choice === autonomy ? 'on' : undefined}>
                <input type="radio" name={group} value={choice} checked={choice === autonomy} disabled={busy} onChange={() => setPicked(choice)} />
                {autonomyText(choice)}
              </label>
            ))}
          </span>
        </div>
        <div className="gfield">
          <label htmlFor={`${group}-budget`}>Token budget</label>
          <input
            id={`${group}-budget`}
            className="gbudget"
            value={budget}
            inputMode="decimal"
            placeholder="No limit"
            aria-invalid={budgetTokens === null || undefined}
            aria-describedby={`${group}-budget-hint`}
            disabled={busy}
            onChange={(event) => setBudget(event.target.value)}
          />
          <span id={`${group}-budget-hint`} className="ghint">{budgetTokens === null ? 'A count such as 500k or 2M' : 'The run pauses there; +50% lets it go on'}</span>
        </div>
        <p className="ghint">Describe changes in the composer below; the plan updates here.</p>
      </div>
      <div className="btns">
        <button
          type="button"
          className="qbtn pri"
          disabled={busy || !autonomy || budgetTokens === null}
          title={budgetTokens === null ? 'Enter a token count such as 500k or 2M, or leave it empty' : undefined}
          onClick={start}
        >
          {pending === 'start' ? 'Starting…' : 'Start'}
        </button>
        <button type="button" className="qbtn" disabled={busy} onClick={controls.cancel}>Cancel</button>
      </div>
    </>
  );
}

/** A proposal cancelled or replaced before Start: one line. */
function CancelledPlan({ run, view }: { run: WorkflowRunDtoV1; view: MultiModelGraphView }) {
  const replaced = run.statusDetail === 'Replaced by a newer plan';
  return (
    <article className="workflow-run-card mm-card is-compact" data-testid="graph-plan-card" data-phase={view.phase} aria-label={`Workflow plan ${view.title}, ${replaced ? 'replaced' : 'cancelled'}`}>
      <span className="eb"><span className="ic"><ForkIcon /></span>Workflow plan</span>
      <h3 className="title">{view.title}</h3>
      <span className="gone">{replaced ? 'Replaced by a newer plan' : 'Plan cancelled'}</span>
    </article>
  );
}

/**
 * The card for a workflow plan's run before Start: the plan while proposed,
 * one line once cancelled. From Start on the run is GraphProgressCard's.
 * Nothing without the run's plan view (a stub is UnsupportedPlanCard's).
 */
export function GraphPlanCard({ run, identity, pending, error, readOnly, onRefresh }: {
  run: WorkflowRunDtoV1;
  identity: AgentResourceIdentity;
  pending?: WorkflowPendingKind;
  error?: string;
  /** A Scheduled-only transcript: the plan without its controls. */
  readOnly?: boolean;
  /** Fetch the run again: Start found the plan revised since this card showed it. */
  onRefresh?: () => void;
}) {
  const commands = useGraphCommands(identity);
  const view = graphViewOf(run);
  if (!view) return null;
  if (view.phase !== 'proposed') return <CancelledPlan run={run} view={view} />;
  const controls = readOnly ? null : commands;
  const waves = stepsByWave(view);
  const finishName = view.finish.step ? stepName(view, view.finish.step) : undefined;
  const from = view.finish.from?.map((stepId) => stepName(view, stepId));
  return (
    <article className="workflow-run-card mm-card is-plan" data-testid="graph-plan-card" data-phase="proposed" data-revision={view.planRevision} aria-label={`Workflow plan ${view.title}, needs you`}>
      <div className="top">
        <span className="eb"><span className="ic"><ForkIcon /></span>Workflow plan{view.presetRef && ` · ${view.presetRef.name}`}</span>
        <span className="run-chip" style={{ color: RUN_CHIP_COLOR.wait.color, background: RUN_CHIP_COLOR.wait.fill }}><span className="dot" />Needs you</span>
      </div>
      <h3 className="title">{view.title}</h3>
      <PlanSummary view={view} />
      <p className="gmeta">
        {plural(view.lanes.length, 'lane')} · {plural(view.steps.length, 'step')}{view.planRevision > 1 && ` · version ${view.planRevision}`}
      </p>
      <GraphLanes view={view} />
      <div className="list2 glist">
        {view.lanes.map((lane) => <LaneRow key={lane.key} lane={lane} />)}
      </div>
      <ol className="steps">
        {waves.map(({ wave, steps }, index) => (
          <li key={wave} className="step" data-testid="graph-wave" data-wave={wave}>
            <span className="n">{index + 1}</span>
            <div className="list2 gwave">
              {steps.map((step) => <StepRow key={step.id} view={view} step={step} />)}
            </div>
          </li>
        ))}
        <li className="step" data-testid="graph-finish">
          <span className="n">{waves.length + 1}</span>
          <div className="sh">{view.finish.kind === 'deliver' ? 'Deliver' : 'Synthesis'}</div>
          <p className="sd">
            {view.finish.kind === 'deliver' && finishName
              ? <>Sends <b>{finishName}</b>&apos;s answer to this chat</>
              : <>Written by this chat after reading {from?.length ? <b>{joinAnd(from)}</b> : 'the last steps'}</>}
          </p>
        </li>
      </ol>
      {/* A revision is a new plan to confirm, its budget included. */}
      {controls && <PlanControls key={view.planRevision} view={view} pending={pending} controls={controls} onRefresh={onRefresh} />}
      {error && <div role="alert" className="alert">{error}</div>}
    </article>
  );
}
