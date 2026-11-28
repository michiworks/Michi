import React, { useCallback, useId, useState } from 'react';
import {
  joinAnd,
  type MultiModelModelPick,
  type WorkflowRunDtoV1,
  type WorkflowScriptPhaseV1,
  type WorkflowScriptPlanViewV1,
  type WorkflowScriptRoleViewV1,
} from 'michi-shared';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import type { WorkflowPendingKind } from '../../../state/workflowDomain';
import { MenuPresence } from '../../ContextMenu';
import { MultiModelModelPicker, useReadyModels } from '../multiModel/MultiModelModelPicker';
import { WorkflowIcon } from '../icons';
import { RuntimeDot } from './RuntimeDot';
import './runChip.css';
import './WorkflowRunCard.css';
import './WorkflowPlanCard.css';

/**
 * A script workflow's plan before Start (the B card, design §10.1), under
 * the reply that proposed it: the template's name, then `meta.phases` as
 * numbered plain-language steps, each step's roles as model buttons. A
 * button swaps the role's model by editing `meta` in place (U15); a role
 * that writes files carries ✎. Changes in words go through the composer,
 * and the agent revises the plan in place (a new version). Limits,
 * permissions and the body are in View script, which marks the lines Michi
 * changed. Only Start and Cancel act on the run. Read-only (a
 * Scheduled-only transcript) shows the plan without its controls.
 */

export interface WorkflowPlanCommands {
  /** Start the revision this card shows; 'revision_mismatch': the agent revised it since, and nothing started. */
  start(expectedRevision: number): Promise<'sent' | 'revision_mismatch'>;
  cancel(): void;
  /** Michi edits `meta.agents[role]` in place: the role runs on `pick` from now on. */
  replaceRole(role: string, pick: MultiModelModelPick): void;
}

function rolePick(role: WorkflowScriptRoleViewV1): MultiModelModelPick {
  return { runtimeId: role.runtimeId, providerId: role.providerId, modelId: role.modelId };
}

/** Where the plan comes from, beside the eyebrow: "not saved", "built-in /compare · edited for this run", "your recipe /review-loop · trusted". */
function originLine(plan: WorkflowScriptPlanViewV1): string {
  const edited = plan.proposedScript !== undefined;
  const template = plan.template;
  const origin = !template
    ? 'not saved'
    : template.source === 'builtin'
      ? `built-in /${template.name}`
      : `${template.source === 'repo' ? 'this repo’s' : 'your'} recipe /${template.name} · ${template.trusted ? 'trusted' : 'not trusted'}`;
  return [plan.planRevision > 1 ? `version ${plan.planRevision}` : undefined, origin, edited && template ? 'edited for this run' : undefined]
    .filter(Boolean).join(' · ');
}

/** The script with the lines that differ from the proposed one lit, and how many changed (U15). */
export function scriptChanges(script: string, proposed: string | undefined): { lines: Array<{ text: string; changed: boolean }>; added: number; removed: number } {
  const current = script.split('\n');
  if (proposed === undefined) return { lines: current.map((text) => ({ text, changed: false })), added: 0, removed: 0 };
  const before = proposed.split('\n');
  const was = new Set(before);
  const now = new Set(current);
  const lines = current.map((text) => ({ text, changed: !was.has(text) }));
  return { lines, added: lines.filter((line) => line.changed).length, removed: before.filter((text) => !now.has(text)).length };
}

function ScriptView({ plan }: { plan: WorkflowScriptPlanViewV1 }) {
  const view = scriptChanges(plan.script ?? '', plan.proposedScript);
  return (
    <>
      {(view.added > 0 || view.removed > 0) && (
        <p className="wf-plan-script-cap" data-testid="workflow-plan-script-changes">
          Edited before Start · <span className="wf-plan-add">+{view.added}</span> <span className="wf-plan-del">−{view.removed}</span> lines
        </p>
      )}
      <pre className="wf-plan-script term-scrollbar" data-testid="workflow-plan-script" tabIndex={0} aria-label="Workflow script, read-only">
        {view.lines.map((line, index) => (
          <React.Fragment key={index}>
            {index > 0 && '\n'}
            {line.changed ? <mark className="wf-plan-changed">{line.text}</mark> : line.text}
          </React.Fragment>
        ))}
      </pre>
    </>
  );
}

/** A role's model as a button that opens the picker; static where nothing can change it. */
function RoleChip({ role, open, disabled, onToggle }: {
  role: WorkflowScriptRoleViewV1;
  open: boolean;
  disabled: boolean;
  onToggle?: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const label = `${role.runtimeLabel} · ${role.modelLabel}`;
  const content = (
    <>
      <RuntimeDot runtimeId={role.runtimeId} />
      {role.modelLabel}
      {role.access === 'write' && <span className="wf-plan-edit" title="Edits files" aria-label="Edits files">✎</span>}
    </>
  );
  if (!onToggle) {
    return <span className="wf-plan-chip" data-static="" data-unavailable={role.unavailable ? '' : undefined} title={label}>{content}</span>;
  }
  return (
    <button
      type="button"
      className="wf-plan-chip"
      data-testid="workflow-plan-model"
      data-role={role.key}
      data-unavailable={role.unavailable ? '' : undefined}
      data-picker-toggle
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`${role.key}: ${label}${role.unavailable ? ', not available now' : ''}. Change model`}
      title={`${label} · click to change`}
      disabled={disabled}
      onClick={onToggle}
    >
      {content}
    </button>
  );
}

/** A role named again after its button: the model, not a second button. */
function RoleName({ role }: { role: WorkflowScriptRoleViewV1 }) {
  return <span className="wf-plan-name"><RuntimeDot runtimeId={role.runtimeId} />{role.modelLabel}</span>;
}

interface StepModel {
  phase: WorkflowScriptPhaseV1;
  /** The roles this step names, each a button the first time the plan names it. */
  roles: Array<{ role: WorkflowScriptRoleViewV1; chip: boolean }>;
}

function stepsOf(plan: WorkflowScriptPlanViewV1): StepModel[] {
  const byKey = new Map(plan.roles.map((role) => [role.key, role]));
  const named = new Set<string>();
  return plan.phases.map((phase) => ({
    phase,
    roles: (phase.agents ?? []).flatMap((key) => {
      const role = byKey.get(key);
      if (!role) return [];
      const chip = !named.has(key);
      named.add(key);
      return [{ role, chip }];
    }),
  }));
}

/**
 * One step as a sentence: the models, then what they do ("Opus 5.5 drafts
 * the design"). A detail written as its own sentence takes the models after
 * its opening clause ("If either wants changes, Opus 5.5 revises …"), or at
 * its end when it has none.
 */
function StepText({ step, chipFor }: { step: StepModel; chipFor: (role: WorkflowScriptRoleViewV1) => React.ReactNode }) {
  const detail = step.phase.detail ?? step.phase.title;
  const names = step.roles.map(({ role, chip }) => (
    <React.Fragment key={role.key}>{chip ? chipFor(role) : <RoleName role={role} />}</React.Fragment>
  ));
  if (names.length === 0) return <span>{detail}</span>;
  const joined = names.flatMap((name, index) => [
    ...(index === 0 ? [] : [<React.Fragment key={`sep${index}`}>{index === names.length - 1 ? ' and ' : ', '}</React.Fragment>]),
    name,
  ]);
  if (/^[a-z]/.test(detail)) return <span>{joined} {detail}</span>;
  const clause = detail.indexOf(', ');
  const rest = clause > 0 ? detail.slice(clause + 2) : '';
  if (/^[a-z]/.test(rest)) return <span>{detail.slice(0, clause + 2)}{joined} {rest}</span>;
  return <span>{detail} <span className="wf-plan-by">· {joined}</span></span>;
}

/** A plan cancelled or replaced before Start: one line. */
function CancelledPlan({ run }: { run: WorkflowRunDtoV1 }) {
  const replaced = run.statusDetail === 'Replaced by a newer plan';
  return (
    <article className="workflow-run-card wf-plan-card wf-plan-card--gone" data-testid="workflow-plan-card" data-phase="cancelled" aria-label={`Workflow plan ${run.name}, ${replaced ? 'replaced' : 'cancelled'}`}>
      <span className="workflow-run-card__eyebrow"><WorkflowIcon size="sm" className="workflow-run-card__icon" />Workflow plan</span>
      <span className="wf-plan-title-inline">{run.name}</span>
      <span className="wf-plan-gone">{replaced ? 'Replaced by a newer plan' : 'Plan cancelled'}</span>
    </article>
  );
}

/**
 * The card for a script run before Start: the plan while proposed, one line
 * once cancelled. From Start on the run is WorkflowRunCard's. Nothing
 * without the run's plan view.
 */
export function WorkflowPlanCard({ run, identity, commands, pending, error, readOnly, onRefresh }: {
  run: WorkflowRunDtoV1;
  identity: AgentResourceIdentity;
  commands: WorkflowPlanCommands | null;
  pending?: WorkflowPendingKind;
  error?: string;
  /** A Scheduled-only transcript: the plan without its controls. */
  readOnly?: boolean;
  /** Fetch the run again: Start found the plan revised since this card showed it. */
  onRefresh?: () => void;
}) {
  const plan = run.scriptPlan;
  const ready = useReadyModels(identity.backendConnectionId, run.workspaceId);
  const [picker, setPicker] = useState<{ role: string; anchor: HTMLElement } | null>(null);
  const closePicker = useCallback(() => setPicker(null), []);
  const [showScript, setShowScript] = useState(false);
  const scriptId = useId();
  if (!plan) return null;
  if (plan.phase === 'cancelled') return <CancelledPlan run={run} />;
  if (plan.phase !== 'proposed') return null;
  const controls = readOnly ? null : commands;
  const busy = !!pending;
  const steps = stepsOf(plan);
  const unavailable = plan.roles.filter((role) => role.unavailable);
  const startBlocked = unavailable.length > 0;
  const start = () => {
    if (!controls || startBlocked) return;
    void controls.start(plan.planRevision).then((result) => { if (result === 'revision_mismatch') onRefresh?.(); });
  };
  const pickerFor = (roleKey: string, anchor: HTMLElement) => {
    const role = plan.roles.find((item) => item.key === roleKey);
    if (!role) return null;
    // Roles that share a step answer side by side: another one's model is taken there.
    const peers = new Set(plan.phases.filter((phase) => phase.agents?.includes(roleKey)).flatMap((phase) => phase.agents ?? []));
    const taken = plan.roles.filter((other) => other.key !== roleKey && peers.has(other.key)).map(rolePick);
    return (
      <MultiModelModelPicker
        key="picker"
        anchor={anchor}
        title={`Replace ${role.runtimeLabel} · ${role.modelLabel}`}
        ready={ready.state}
        onLoad={ready.load}
        current={rolePick(role)}
        taken={taken}
        onClose={closePicker}
        onPick={(pick) => {
          setPicker(null);
          controls?.replaceRole(roleKey, pick);
        }}
      />
    );
  };
  const chipFor = (role: WorkflowScriptRoleViewV1) => (
    <RoleChip
      role={role}
      open={picker?.role === role.key}
      disabled={busy}
      onToggle={controls ? (event) => {
        // The picker hangs under the model's step, as wide as the step.
        const anchor = event.currentTarget.closest<HTMLElement>('li') ?? event.currentTarget;
        setPicker((value) => (value?.role === role.key ? null : { role: role.key, anchor }));
      } : undefined}
    />
  );
  return (
    <article className="workflow-run-card wf-plan-card" data-testid="workflow-plan-card" data-phase="proposed" data-revision={plan.planRevision}
      aria-label={`Workflow plan ${run.name}, needs your Start`}>
      <div className="workflow-run-card__top">
        <span className="workflow-run-card__eyebrow"><WorkflowIcon size="sm" className="workflow-run-card__icon" />Workflow plan</span>
        <span className="wf-plan-origin" data-testid="workflow-plan-origin">{originLine(plan)}</span>
      </div>
      <h3 className="workflow-run-card__title">{run.name}</h3>
      {plan.needsStart && <p className="wf-plan-why" data-testid="workflow-plan-why">{plan.needsStart}</p>}
      <ol className="wf-plan-steps">
        {steps.map((step, index) => (
          <li key={`${index}:${step.phase.title}`} className="wf-plan-step" data-testid="workflow-plan-step">
            <span className="wf-plan-n" aria-hidden>{index + 1}</span>
            <StepText step={step} chipFor={chipFor} />
            {picker && step.roles.some(({ role, chip }) => chip && role.key === picker.role) && (
              <MenuPresence>{pickerFor(picker.role, picker.anchor)}</MenuPresence>
            )}
          </li>
        ))}
      </ol>
      {startBlocked && (
        <p className="wf-plan-why" role="status">
          {joinAnd(unavailable.map((role) => role.modelLabel))} can&apos;t run now. Pick another model to start.
        </p>
      )}
      {showScript && plan.script && <div id={scriptId}><ScriptView plan={plan} /></div>}
      <div className="wf-plan-actions">
        {plan.script && (
          <button type="button" className="wf-plan-link" aria-expanded={showScript} aria-controls={showScript ? scriptId : undefined} onClick={() => setShowScript((value) => !value)}>
            {showScript ? 'Hide script' : 'View script'}
          </button>
        )}
        <span className="wf-plan-spacer" />
        {controls && (
          <>
            <button type="button" className="wf-plan-btn" disabled={busy} aria-busy={pending === 'cancel' || undefined} onClick={controls.cancel}>
              {pending === 'cancel' ? 'Cancelling…' : 'Cancel'}
            </button>
            <button type="button" className="wf-plan-btn" data-variant="primary" disabled={busy || startBlocked} aria-busy={pending === 'start' || undefined}
              title={startBlocked ? 'Pick another model for the one that can’t run now' : undefined} onClick={start}>
              {pending === 'start' ? 'Starting…' : 'Start'}
            </button>
          </>
        )}
      </div>
      {error && <div role="alert" className="wf-plan-error">{error}</div>}
    </article>
  );
}
