import type { WorkflowTemplateShapeV1 } from 'michi-shared';
import { AvatarStack, ModelAvatar } from '../../multiModel/ModelAvatar';
import { runtimeName } from '../../workflows/RuntimeDot';
import { BranchIcon, ChevronRightIcon, UserIcon } from '../../icons';

/**
 * What Settings › Workflows draws of a template (WorkflowTemplateShapeV1):
 * each `meta.phases` step with a mark per role it names, the
 * runtime's letter (ModelAvatar) when meta names one and a dashed ring
 * when the run chooses it, and a diamond where you decide. Only meta is
 * drawn: how many times a step fans out and where a loop goes back to live
 * in the script's body.
 */

type Shape = WorkflowTemplateShapeV1;
type Step = Shape['phases'][number];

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

/** The detail's graph: left to right where it fits, top to bottom on a narrow page. */
export function WorkflowStepsGraph({ shape }: { shape: Shape }) {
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
        return (
          <li key={`${index}:${step.title}`} className="wf-step" title={step.detail}>
            <div className="wf-step-head"><span className="wf-step-title">{step.title}</span></div>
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

/** "3M tokens · 90 min · 14 agents"; null without limits. */
export function limitsText(limits: Shape['limits']): string | null {
  if (!limits) return null;
  const tokens = limits.tokens === undefined ? null
    : limits.tokens >= 1_000_000 ? `${+(limits.tokens / 1_000_000).toFixed(1)}M tokens` : `${Math.round(limits.tokens / 1000)}k tokens`;
  const parts = [tokens, limits.wallMin !== undefined ? `${limits.wallMin} min` : null, limits.agents !== undefined ? `${limits.agents} agent${limits.agents === 1 ? '' : 's'}` : null];
  const shown = parts.filter((part): part is string => part !== null);
  return shown.length > 0 ? shown.join(' · ') : null;
}
