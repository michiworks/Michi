import { Button } from '../../ui/controls';
import React, { useCallback, useId, useState } from 'react';
import {
  joinAnd,
  type MultiModelModelPick,
  type WorkflowRunDtoV1,
  type WorkflowScriptPlanViewV1,
  type WorkflowScriptRoleViewV1,
} from 'michi-shared';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import type { WorkflowPendingKind } from '../../../state/workflowDomain';
import { MenuPresence } from '../../ContextMenu';
import { MultiModelModelPicker, useReadyModels } from '../multiModel/MultiModelModelPicker';
import { ChevronDownIcon } from '../icons';
import { WorkRow } from '../WorkRow';
import { workflowDisplayName } from '../backgroundWork/workflowCardModel';
import { WORKFLOW_START_REQUESTED_LABEL } from './workflowPresentation';
import './WorkflowRunCard.css';
import './WorkflowPlanCard.css';

/**
 * A script workflow's plan before Start, under the reply that proposed it:
 * the template's name, then `meta.phases` as rows that say what each step
 * does, with its roles' models at the end. A model is a button that swaps
 * the role's model by editing `meta` in place (U15). Changes in words go
 * through the composer, and the agent revises the plan in place (a new
 * version). Limits, permissions, where the plan came from and the body are
 * in View script, which marks the lines Michi changed. Only Start and Cancel
 * act on the run. Read-only (a Scheduled-only transcript) shows the plan
 * without its controls.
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

/** Where the plan comes from, over its script: "not saved", "built-in /compare · edited for this run", "your recipe /review-loop · trusted". */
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
      <p className="wf-quiet wf-plan-script-cap">
        <span data-testid="workflow-plan-origin">{originLine(plan)}</span>
        {(view.added > 0 || view.removed > 0) && (
          <span data-testid="workflow-plan-script-changes">Edited before Start <span className="wf-plan-add">+{view.added}</span> <span className="wf-plan-del">−{view.removed}</span></span>
        )}
      </p>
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

/** A role's model as a button that opens the picker; plain words where nothing can change it. `last`: the row's chevron follows it. */
function RoleModel({ role, open, disabled, last, onToggle }: {
  role: WorkflowScriptRoleViewV1;
  open: boolean;
  disabled: boolean;
  last: boolean;
  onToggle?: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const label = `${role.runtimeLabel} · ${role.modelLabel}${role.access === 'write' ? ', edits files' : ''}`;
  const unavailable = role.unavailable ? '' : undefined;
  if (!onToggle) return <span className="wf-plan-model" data-unavailable={unavailable} title={label}>{role.modelLabel}{!last && ','}</span>;
  return (
    <button
      type="button"
      className="wf-plan-model"
      data-testid="workflow-plan-model"
      data-role={role.key}
      data-unavailable={unavailable}
      data-picker-toggle
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`${role.key}: ${label}${role.unavailable ? ', not available now' : ''}. Change model`}
      title={`${label} · click to change`}
      disabled={disabled}
      onClick={onToggle}
    >
      {role.modelLabel}{last ? <ChevronDownIcon size="sm" /> : ','}
    </button>
  );
}

/** What a step does, as its own sentence: a detail may be written to follow its models' names ("drafts the design"). */
function stepSays(phase: { title: string; detail?: string }): string {
  const text = phase.detail ?? phase.title;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A plan that never starts (cancelled, or replaced by a later one): one quiet row, as a finished run's. */
export function GonePlanLine({ name, says, testId, phase }: { name: string; says: string; testId: string; phase?: string }) {
  return (
    <article className="wf-chat-rows wf-ended" data-testid={testId} data-phase={phase} aria-label={`Workflow plan ${name}, ${says}`}>
      <WorkRow mark="stopped" spoken="">{workflowDisplayName(name)} <span className="wf-quiet">{says}</span></WorkRow>
    </article>
  );
}

/**
 * The card for a script run before Start: the plan while proposed, one row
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
  const [picker, setPicker] = useState<{ role: string; step: number; anchor: HTMLElement } | null>(null);
  const closePicker = useCallback(() => setPicker(null), []);
  const [showScript, setShowScript] = useState(false);
  const scriptId = useId();
  if (!plan) return null;
  if (plan.phase === 'cancelled') {
    return <GonePlanLine name={run.name} says={run.statusDetail === 'Replaced by a newer plan' ? 'replaced by a newer plan' : 'cancelled'} testId="workflow-plan-card" phase="cancelled" />;
  }
  if (plan.phase !== 'proposed') return null;
  const controls = readOnly ? null : commands;
  const busy = !!pending;
  const roles = new Map(plan.roles.map((role) => [role.key, role]));
  const unavailable = plan.roles.filter((role) => role.unavailable);
  const startBlocked = unavailable.length > 0;
  const start = () => {
    if (!controls || busy || startBlocked) return;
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
  const waits = plan.startRequested ? <span role="status">{WORKFLOW_START_REQUESTED_LABEL}</span>
    : plan.needsStart && <span data-testid="workflow-plan-why">{plan.needsStart}</span>;
  return (
    <article className="chat-ground wf-chat wf-plan" data-testid="workflow-plan-card" data-phase="proposed" data-start-requested={plan.startRequested} data-revision={plan.planRevision}
      aria-label={`Workflow plan ${run.name}${plan.startRequested ? '' : ', needs your Start'}`} data-tap-target="true">
      <div className="wf-chat-rows">
        <WorkRow className="wf-chat-title" mark={plan.startRequested ? 'pending' : 'waiting'} spoken={plan.startRequested ? '' : 'Needs you'}
          second={waits} secondTone={plan.startRequested ? 'muted' : 'waiting'}>
          <span role="heading" aria-level={3}>{workflowDisplayName(run.name)}</span>
        </WorkRow>
        <ol className="wf-plan-steps">
          {plan.phases.map((phase, step) => {
            const models = (phase.agents ?? []).flatMap((key) => roles.get(key) ?? []);
            return (
              <li key={`${step}:${phase.title}`} data-testid="workflow-plan-step">
                <WorkRow mark="pending" spoken="" end={models.length > 0 ? models.map((role, index) => (
                  <RoleModel
                    key={role.key}
                    role={role}
                    last={index === models.length - 1}
                    open={picker?.role === role.key && picker.step === step}
                    disabled={busy}
                    onToggle={controls ? (event) => {
                      // The picker hangs under the model's step, as wide as the step.
                      const anchor = event.currentTarget.closest<HTMLElement>('li') ?? event.currentTarget;
                      setPicker((value) => (value?.role === role.key && value.step === step ? null : { role: role.key, step, anchor }));
                    } : undefined}
                  />
                )) : undefined}>
                  {stepSays(phase)}
                </WorkRow>
                {picker?.step === step && <MenuPresence>{pickerFor(picker.role, picker.anchor)}</MenuPresence>}
              </li>
            );
          })}
        </ol>
      </div>
      {startBlocked && !plan.startRequested && (
        <p className="wf-line" data-tone="waiting" role="status">
          {joinAnd(unavailable.map((role) => role.modelLabel))} can&apos;t run now. Pick another model to start.
        </p>
      )}
      {(controls || plan.script) && (
        <div className="wf-plan-actions">
          {controls && !plan.startRequested && (
            <Button variant="primary" size="decision" busy={pending === 'start'} busyLabel="Starting…" disabled={startBlocked || (busy && pending !== 'start')} aria-disabled={busy || startBlocked || undefined}
              title={startBlocked ? 'Pick another model for the one that can’t run now' : undefined} onClick={start}>
              Start
            </Button>
          )}
          {controls && (
            <Button size="decision" busy={pending === 'cancel'} busyLabel="Cancelling…" disabled={busy && pending !== 'cancel'} aria-disabled={busy || undefined}
              onClick={() => { if (!busy) controls.cancel(); }}>
              Cancel
            </Button>
          )}
          {plan.script && (
            <button type="button" className="wf-text-btn wf-plan-script-toggle" aria-expanded={showScript} aria-controls={showScript ? scriptId : undefined} onClick={() => setShowScript((value) => !value)}>
              {showScript ? 'Hide script' : 'View script'}
            </button>
          )}
        </div>
      )}
      {showScript && plan.script && <div id={scriptId}><ScriptView plan={plan} /></div>}
      {error && <p role="alert" className="wf-line" data-tone="failed">{error}</p>}
    </article>
  );
}
