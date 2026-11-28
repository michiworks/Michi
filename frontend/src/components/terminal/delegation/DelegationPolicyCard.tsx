import React from 'react';
import type { DelegationPolicyBodyV1, DelegationPolicyDraftV1, DelegationPolicyV1 } from '../../../services/api/delegationPolicies';
import { RUN_CHIP_COLOR } from '../multiModel/multiModelPresentation';
import { HoverTip } from '../../ui/Popover';
import { Button } from '../../ui/controls';
import { formatMessageTime } from '../../../lib/messageTime';
import { BranchIcon, CheckIcon, CloseIcon, FolderIcon, SubagentIcon } from '../icons';
import {
  ACCESS_LABEL, NATIVE_LABEL, NATIVE_MODES, SCOPE_LABEL, folderCountLabel, limitParts, policyChanges, taskClassLabel, unusedProfiles, type DelegationChange,
} from './delegationPresentation';
import { ProfileName, ProfileSummary, ProfileTarget, RuleSummary } from './DelegationSummary';
import '../workflows/runChip.css';
import '../workflows/WorkflowRunCard.css';
import '../multiModel/MultiModelRunCard.css';
import './delegationCard.css';

type Ended = Exclude<DelegationPolicyDraftV1['status'], 'pending'>;
const ENDED_TITLE: Record<Ended, string> = { confirmed: 'Delegation saved', discarded: 'Delegation discarded', superseded: 'Delegation replaced' };

/** The scope's policy is no longer the one the draft was proposed over, so the backend refuses to confirm it. */
export const POLICY_CHANGED = 'The policy here changed since this was proposed. Discard this one and ask again.';

/** The card's kind: the agent's diamond, named on hover (the article's aria-label names it for a screen reader). */
export function DelegationKindIcon() {
  return <HoverTip label="Delegation policy"><span className="mm-kind"><SubagentIcon size="lg" /></span></HoverTip>;
}

/**
 * A rule as a route: its task class as a tag, where it goes (the model's
 * avatar and name, its reasoning and service tier as pills), where it runs, and
 * under it when it applies.
 */
function Rules({ policy, connectionId }: { policy: DelegationPolicyBodyV1; connectionId: string }) {
  if (policy.rules.length === 0) return <p className="gsum">No rules</p>;
  return (
    <div className="dp-routes">
      {policy.rules.map((rule) => {
        const profile = policy.profiles[rule.profile];
        return (
          <div key={rule.taskClass} className="dp-route" data-testid="delegation-rule">
            <div className="dp-line">
              <span className="dp-tag">{taskClassLabel(rule.taskClass)}</span>
              <span className="dp-arrow" aria-hidden>→</span>
              {profile ? <ProfileTarget profile={profile} connectionId={connectionId} /> : <span className="dp-model">{rule.profile} (no such profile)</span>}
              {rule.access === 'write'
                ? <span className="mm-pill" title="Runs in its own git worktree"><BranchIcon size="sm" />worktree</span>
                : rule.access === 'scoped_write'
                  ? <span className="mm-pill" title={rule.writable?.join(', ')}><FolderIcon size="sm" />{folderCountLabel(rule.writable?.length ?? 0)}</span>
                  : <span className="mm-pill">{ACCESS_LABEL[rule.access]}</span>}
            </div>
            {rule.when && <p className="dp-when">{rule.when}</p>}
          </div>
        );
      })}
    </div>
  );
}

function Change({ change, connectionId }: { change: DelegationChange; connectionId: string }) {
  switch (change.kind) {
    case 'added':
      return <><span className="gbadge">Added</span><span><RuleSummary {...change.next} connectionId={connectionId} /></span></>;
    case 'removed':
      return <><span className="gbadge">Removed</span><span><RuleSummary {...change.was} connectionId={connectionId} /></span></>;
    case 'changed':
      return <>
        <span className="gbadge">Changed</span>
        <span>
          <RuleSummary {...change.next} connectionId={connectionId} />
          <span className="dp-was"> (was {change.was.profile ? <ProfileSummary profile={change.was.profile} connectionId={connectionId} /> : change.was.rule.profile}
            {` · ${ACCESS_LABEL[change.was.rule.access]}`})</span>
        </span>
      </>;
    case 'profile':
      return <>
        <span className="gbadge">{change.change}</span>
        <span>
          Profile {change.name} → <ProfileSummary profile={change.profile} connectionId={connectionId} />
          {change.was && <span className="dp-was"> (was <ProfileSummary profile={change.was} connectionId={connectionId} />)</span>}
        </span>
      </>;
    case 'when':
      return <><span className="gbadge">Changed</span><span>When {taskClassLabel(change.taskClass).toLowerCase()} applies</span></>;
    case 'native':
      return <><span className="gbadge">Changed</span><span>Built-in subagents: {NATIVE_LABEL[change.from]} → {NATIVE_LABEL[change.to]}</span></>;
    case 'limits':
      return <><span className="gbadge">Changed</span><span>Limits: {change.from} → {change.to}</span></>;
    case 'guidance':
      return <><span className="gbadge">Changed</span><span>Guidance</span></>;
    case 'enabled':
      return <><span className="gbadge">{change.on ? 'On' : 'Off'}</span><span>{change.on ? 'Turns delegation back on' : 'Turns delegation off'}</span></>;
  }
}

/**
 * A delegation policy the agent proposed (propose_delegation_policy), for
 * the user to save or discard: where it applies, each rule as a route, every
 * other profile it defines, the guidance, what it changes in the policy saved
 * there now, and at the foot the limits and what Claude's own subagents do
 * (pills, dashed while they are the defaults). Once answered or drafted
 * again, one row.
 */
export function DelegationPolicyCard({ draft, current, connectionId, pending, error, readOnly, onConfirm, onDiscard }: {
  draft: DelegationPolicyDraftV1;
  /** The policy saved at the draft's scope now, which confirming replaces. */
  current: DelegationPolicyV1 | null;
  connectionId: string;
  pending?: 'confirm' | 'discard';
  error?: string | null;
  /** A Scheduled-only transcript: the draft without its buttons. */
  readOnly?: boolean;
  onConfirm: () => void;
  onDiscard: () => void;
}) {
  const scope = SCOPE_LABEL[draft.scope];
  if (draft.status !== 'pending') return <EndedCard draft={draft} status={draft.status} scope={scope} connectionId={connectionId} />;
  const { policy } = draft;
  const changes = current ? policyChanges(current, policy) : [];
  const byNameOnly = unusedProfiles(policy);
  const stale = (current?.revision ?? null) !== draft.baseRevision;
  const limits = limitParts(policy.limits);
  const native = NATIVE_MODES.find((mode) => mode.value === policy.nativeSubagents);
  const busy = !!pending;
  return (
    <article className="workflow-run-card mm-card is-plan" data-testid="delegation-policy-card" data-state="pending"
      aria-label={`Delegation policy for ${scope.toLowerCase()}, needs you`}>
      <div className="mm-head">
        <DelegationKindIcon />
        <h3 className="title ellip">Delegation<span className="scope"> · {scope}</span></h3>
        <span className="run-chip" style={{ color: RUN_CHIP_COLOR.wait.color, background: RUN_CHIP_COLOR.wait.fill }}><span className="dot" />Needs you</span>
      </div>
      {(stale || current) && <p className="gmeta">{stale ? POLICY_CHANGED : `Replaces version ${current!.revision}`}</p>}
      <Rules policy={policy} connectionId={connectionId} />
      {byNameOnly.length > 0 && <>
        <h4 className="gsec">Also usable by name</h4>
        <div className="dp-routes">
          {byNameOnly.map((name) => (
            <div key={name} className="dp-route" data-testid="delegation-profile">
              <div className="dp-line">
                <span className="dp-tag is-plain">{name}</span>
                <span className="dp-arrow" aria-hidden>→</span>
                <ProfileTarget profile={policy.profiles[name]} connectionId={connectionId} />
              </div>
            </div>
          ))}
        </div>
      </>}
      {policy.guidance?.trim() && <blockquote className="dp-guidance">{policy.guidance}</blockquote>}
      {current && <>
        <h4 className="gsec">Changes</h4>
        {changes.length === 0 ? <p className="gsum">Same as the saved policy</p> : (
          <ul className="dp-changes">
            {changes.map((change, index) => <li key={index} data-kind={change.kind}><Change change={change} connectionId={connectionId} /></li>)}
          </ul>
        )}
      </>}
      <div className="mm-foot">
        <span className="dp-defaults" data-testid="delegation-defaults">
          {limits.length === 0 ? <span className="mm-pill is-default">No limits</span> : limits.map((limit) => <span key={limit} className="mm-pill">{limit}</span>)}
          {native?.value === 'prompt'
            ? <span className="mm-pill is-default" title={native.description}>Built-in subagents allowed</span>
            : <span className="mm-pill" title={native?.description}>Built-in subagents: {native?.label ?? NATIVE_LABEL[policy.nativeSubagents]}</span>}
        </span>
        {!readOnly && (
          <span className="mm-foot__acts">
            <Button variant={stale ? 'primary' : 'ghost'} size="sm" disabled={busy} onClick={onDiscard}>{pending === 'discard' ? 'Discarding…' : 'Discard'}</Button>
            {!stale && <Button variant="primary" size="sm" disabled={busy} onClick={onConfirm}>{pending === 'confirm' ? 'Saving…' : 'Save rules'}</Button>}
          </span>
        )}
      </div>
      {error && <div role="alert" className="alert">{error}</div>}
    </article>
  );
}

const ENDED_ICON: Record<Ended, React.ReactNode> = {
  confirmed: <span className="c-ok"><CheckIcon size="lg" /></span>,
  discarded: <span className="dp-muted"><CloseIcon size="lg" /></span>,
  superseded: <span className="dp-muted"><SubagentIcon size="lg" /></span>,
};

/** A policy once saved, discarded or proposed again: one row, the check, what it says and where it goes, and its version and time at the right. */
function EndedCard({ draft, status, scope, connectionId }: { draft: DelegationPolicyDraftV1; status: Ended; scope: string; connectionId: string }) {
  const [first] = draft.policy.rules;
  const profile = first && draft.policy.profiles[first.profile];
  const more = draft.policy.rules.length - 1;
  // The backend saves a draft only over the revision it was proposed against.
  const version = status === 'confirmed' ? `v${(draft.baseRevision ?? 0) + 1}` : null;
  const time = draft.resolvedAt ? formatMessageTime(draft.resolvedAt) : '';
  const meta = status === 'superseded' ? 'Newer draft below' : [version, time].filter(Boolean).join(' · ') || (status === 'discarded' ? 'Not saved' : '');
  return (
    <article className="workflow-run-card mm-card is-compact" data-testid="delegation-policy-card" data-state={status}
      aria-label={`Delegation policy for ${scope.toLowerCase()}, ${status}`}>
      {ENDED_ICON[status]}
      <h3 className="title ellip">
        {ENDED_TITLE[status]}
        {first && <>
          <span className="scope"> · </span>
          <span className="dp-tag">{taskClassLabel(first.taskClass)}</span>
          {profile && <><span className="dp-arrow" aria-hidden> → </span><span className="dp-ended-model"><ProfileName profile={profile} connectionId={connectionId} /></span></>}
          {more > 0 && <span className="scope"> +{more}</span>}
        </>}
      </h3>
      <span className="gone">{meta}</span>
    </article>
  );
}
