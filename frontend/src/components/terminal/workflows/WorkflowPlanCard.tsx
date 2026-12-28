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
import { ModelAvatar } from '../multiModel/ModelAvatar';
import { Seat } from '../Seat';
import { MarkIcon, WorkRow } from '../WorkRow';
import { workflowDisplayName } from '../backgroundWork/workflowCardModel';
import { WORKFLOW_START_REQUESTED_LABEL } from './workflowPresentation';
import { MAX_COLUMNS, StageColumnFrame } from './WorkflowStageRow';
import './WorkflowRunCard.css';
import './WorkflowPlanCard.css';

/**
 * A script workflow's plan before Start, under the reply that proposed it:
 * the template's name, then a column per `meta.phases` that says what the
 * step does, with a seat per role that names its model. A seat swaps the
 * role's model by editing `meta` in place (U15). Changes in words go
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

/** A role as a seat: its name and model. A click opens the picker; where nothing can change it, it is no button. */
function RoleSeat({ role, open, disabled, onToggle }: {
  role: WorkflowScriptRoleViewV1;
  open: boolean;
  disabled: boolean;
  onToggle?: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const label = `${role.runtimeLabel} · ${role.modelLabel}${role.access === 'write' ? ', edits files' : ''}`;
  return (
    <Seat
      size="s"
      className="wf-seat"
      mark={null}
      lead={<ModelAvatar small runtimeId={role.runtimeId} label={role.runtimeLabel} />}
      sub={role.modelLabel}
      corner={onToggle ? <ChevronDownIcon size="sm" /> : undefined}
      data-testid={onToggle ? 'workflow-plan-model' : 'workflow-plan-role'}
      data-role={role.key}
      data-unavailable={role.unavailable ? '' : undefined}
      data-picker-toggle={onToggle ? '' : undefined}
      button={onToggle && {
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-label': `${role.key}: ${label}${role.unavailable ? ', not available now' : ''}. Change model`,
        title: `${label} · click to change`,
        disabled,
        onClick: onToggle,
      }}
    >
      {role.key}
    </Seat>
  );
}

/** What a step does, as its own sentence: a detail may be written to follow its models' names ("drafts the design"). */
function stepSays(detail: string): string {
  return detail.charAt(0).toUpperCase() + detail.slice(1);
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
    <article className="chat-ground seat-ground wf-chat wf-plan" data-testid="workflow-plan-card" data-phase="proposed" data-start-requested={plan.startRequested} data-revision={plan.planRevision}
      aria-label={`Workflow plan ${run.name}${plan.startRequested ? '' : ', needs your Start'}`} data-tap-target="true">
      <div className="seat-ground__head">
        <span className="wf-head__mark" data-mark={plan.startRequested ? 'pending' : 'waiting'}><MarkIcon mark={plan.startRequested ? 'pending' : 'waiting'} /></span>
        {!plan.startRequested && <span className="sr-only">Needs you: </span>}
        <span role="heading" aria-level={3} className="wf-head__name">{workflowDisplayName(run.name)}</span>
      </div>
      {waits && <p className="wf-line" data-tone={plan.startRequested ? undefined : 'waiting'}>{waits}</p>}
      <div className="wf-cols" role="list" style={{ '--wf-cols': Math.min(MAX_COLUMNS, plan.phases.length) } as React.CSSProperties}>
        {plan.phases.map((phase, step) => (
          <div key={`${step}:${phase.title}`} role="listitem" data-testid="workflow-plan-step">
            <StageColumnFrame name={phase.title}>
              {phase.detail && <p className="wf-plan-says" title={stepSays(phase.detail)}>{stepSays(phase.detail)}</p>}
              {(phase.agents ?? []).flatMap((key) => roles.get(key) ?? []).map((role) => (
                <div key={role.key} data-role-seat="">
                  <RoleSeat
                    role={role}
                    open={picker?.role === role.key && picker.step === step}
                    disabled={busy}
                    onToggle={controls ? (event) => {
                      // The picker hangs under the seat, and finds its way back to it.
                      const anchor = event.currentTarget.closest<HTMLElement>('[data-role-seat]') ?? event.currentTarget;
                      setPicker((value) => (value?.role === role.key && value.step === step ? null : { role: role.key, step, anchor }));
                    } : undefined}
                  />
                </div>
              ))}
            </StageColumnFrame>
            {picker?.step === step && <MenuPresence>{pickerFor(picker.role, picker.anchor)}</MenuPresence>}
          </div>
        ))}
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
