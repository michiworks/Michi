import type { WorkflowTemplateLastRunV1, WorkflowTemplateShapeV1 } from 'michi-shared';
import { AvatarStack, ModelAvatar } from '../../multiModel/ModelAvatar';
import { runtimeName } from '../../workflows/RuntimeDot';
import { formatDuration, relativePastTime } from '../../scheduled/scheduleModel';
import { BranchIcon, CheckIcon, ChevronRightIcon, CloseIcon, StopIcon, UserIcon } from '../../icons';

/**
 * What Settings › Workflows draws of a template (WorkflowTemplateShapeV1):
 * each `meta.phases` step with a mark per role it names, the
 * runtime's letter (ModelAvatar) when meta names one and a dashed ring
 * when the run chooses it, and a diamond where you decide. Only meta is
 * drawn: how many times a step fans out and where a loop goes back to live
 * in the script's body. The detail's graph also shows how each step did in
 * the last run that ended.
 */

type Shape = WorkflowTemplateShapeV1;
type Step = Shape['phases'][number];
type Run = WorkflowTemplateLastRunV1;
type RunStep = Run['phases'][number];

/** A step that names no roles, in a workflow that uses gate(): where you decide. */
function isGateStep(shape: Shape, step: Step): boolean {
  return step.agents.length === 0 && shape.uses.includes('gate');
}

export function shapeWrites(shape: Shape): boolean {
  return Object.values(shape.roles).some((role) => role.writes);
}

function RoleMark({ runtime, small }: { runtime?: string; small?: boolean }) {
  if (runtime) return <ModelAvatar runtimeId={runtime} label={runtimeName(runtime)} small={small} />;
  return <span aria-hidden className="wf-role-open" data-size={small ? 'sm' : undefined} />;
}

/** The row's steps on one line, chevrons between; the row's text names the workflow, so this is decoration. */
export function WorkflowShapeStrip({ shape }: { shape: Shape }) {
  return (
    <ol className="wf-shape" aria-hidden="true" data-testid="workflow-shape">
      {shape.phases.map((step, index) => (
        <li key={`${index}:${step.title}`} className="wf-shape-step" data-gate={isGateStep(shape, step) ? '' : undefined}>
          {index > 0 && <ChevronRightIcon size="sm" className="wf-shape-next" />}
          {isGateStep(shape, step)
            ? <span className="wf-gate" data-size="sm" />
            : <AvatarStack>{step.agents.map((role, at) => <RoleMark key={`${at}:${role}`} runtime={shape.roles[role]?.runtime} small />)}</AvatarStack>}
          <span className="wf-shape-title">{isGateStep(shape, step) ? 'You' : step.title}</span>
        </li>
      ))}
    </ol>
  );
}

/** Each step of the template with the run's step of the same title, in order. */
function runStepsFor(shape: Shape, run: Run | undefined): Array<RunStep | undefined> {
  if (!run) return [];
  const used = new Set<number>();
  return shape.phases.map((step) => {
    const at = run.phases.findIndex((candidate, index) => !used.has(index) && candidate.title === step.title);
    if (at < 0) return undefined;
    used.add(at);
    return run.phases[at];
  });
}

const STEP_WORD: Record<RunStep['status'], string> = { completed: 'Done', failed: 'Failed', cancelled: 'Stopped', skipped: 'Skipped', pending: 'Not reached' };

function StepOutcome({ step }: { step: RunStep }) {
  const icon = step.status === 'completed' ? <CheckIcon size="sm" /> : step.status === 'failed' ? <CloseIcon size="sm" /> : step.status === 'cancelled' ? <StopIcon size="sm" /> : null;
  if (!icon) return <span className="wf-step-outcome" data-status={step.status}>{STEP_WORD[step.status]}</span>;
  return (
    <span className="wf-step-outcome" data-status={step.status}>
      <span className="sr-only">{STEP_WORD[step.status]}{step.agents > 0 ? `, ${step.agents} agent${step.agents === 1 ? '' : 's'}` : ''}</span>
      {step.agents > 0 && <span aria-hidden="true" className="wf-step-count">{step.agents}</span>}
      <span aria-hidden="true">{icon}</span>
    </span>
  );
}

/** The detail's graph: left to right where it fits, top to bottom on a narrow page. */
export function WorkflowStepsGraph({ shape, run }: { shape: Shape; run?: Run }) {
  const outcomes = runStepsFor(shape, run);
  return (
    <ol className="wf-steps" aria-label="Steps" data-testid="workflow-steps">
      {shape.phases.map((step, index) => {
        if (isGateStep(shape, step)) {
          return (
            <li key={`${index}:${step.title}`} className="wf-step" data-gate="" title={step.detail}>
              <span className="wf-gate" data-size="lg"><UserIcon size="sm" /></span>
              <span className="wf-step-gate-label">You decide</span>
            </li>
          );
        }
        const outcome = outcomes[index];
        return (
          <li key={`${index}:${step.title}`} className="wf-step" data-status={outcome?.status} title={step.detail}>
            <div className="wf-step-head">
              <span className="wf-step-title">{step.title}</span>
              {outcome && <StepOutcome step={outcome} />}
            </div>
            <ul className="wf-step-roles">
              {step.agents.map((role, at) => {
                const spec = shape.roles[role];
                return (
                  <li key={`${at}:${role}`} className="wf-step-role">
                    <RoleMark runtime={spec?.runtime} />
                    <span className="wf-step-role-name">{role}</span>
                    {spec?.writes && <BranchIcon size="sm" aria-label="Writes files" className="wf-step-role-writes" />}
                    <span className="wf-step-role-runtime">{spec?.runtime ? runtimeName(spec.runtime) : 'Chosen per run'}</span>
                  </li>
                );
              })}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}

const RUN_WORD: Record<Run['status'], string> = { completed: 'Done', failed: 'Failed', cancelled: 'Stopped' };

/** Workflows the page's picture names; past this many, the last place says how many more. */
const RUNS_SHOWN = 8;

/** The picture's places: every workflow, or all but the last place with how many more there are. */
export function runsShown<T>(entries: readonly T[]): { shown: readonly T[]; more: number } {
  return entries.length <= RUNS_SHOWN ? { shown: entries, more: 0 } : { shown: entries.slice(0, RUNS_SHOWN - 1), more: entries.length - RUNS_SHOWN + 1 };
}

/** Each workflow with how its last run ended: a bar in the outcome's colour, its name, and the outcome in words. */
export function LastRuns({ entries }: { entries: ReadonlyArray<{ key: string; name: string; lastRun?: Run }> }) {
  const { shown, more } = runsShown(entries);
  return (
    <ul className="wf-runs" data-testid="workflow-last-runs">
      {shown.map(({ key, name, lastRun }) => (
        <li key={key} data-outcome={lastRun?.status ?? 'none'}>
          <i aria-hidden="true" />
          <span className="wf-runs__name" title={name}>{name}</span>
          <span className="wf-runs__word">{lastRun ? RUN_WORD[lastRun.status] : 'Not run'}</span>
        </li>
      ))}
      {more > 0 && <li className="wf-runs__more">+{more}</li>}
    </ul>
  );
}

/** How the last run ended: a dot and a word in its colour, when, and on the detail how long it took. */
export function RunOutcome({ run, withDuration, now }: { run: Run; withDuration?: boolean; now?: number }) {
  return (
    <span className="wf-run" data-status={run.status}>
      <span aria-hidden="true" className="wf-run-dot" />
      <span className="wf-run-word">{RUN_WORD[run.status]}</span>
      <span className="wf-run-when">· {relativePastTime(run.endedAt, now)}{withDuration ? ` · ${formatDuration(run.startedAt, run.endedAt)}` : ''}</span>
    </span>
  );
}

/** "3M tokens · 90 min · 14 agents"; null without limits. */
export function limitsText(limits: Shape['limits']): string | null {
  if (!limits) return null;
  const tokens = limits.tokens === undefined ? null
    : limits.tokens >= 1_000_000 ? `${+(limits.tokens / 1_000_000).toFixed(1)}M tokens` : `${Math.round(limits.tokens / 1000)}k tokens`;
  const parts = [tokens, limits.wallMin !== undefined ? `${limits.wallMin} min` : null, limits.agents !== undefined ? `${limits.agents} agent${limits.agents === 1 ? '' : 's'}` : null];
  const shown = parts.filter((part): part is string => part !== null);
  return shown.length > 0 ? shown.join(' · ') : null;
}
