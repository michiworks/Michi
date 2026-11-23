import type { DelegationPolicyBodyV1, DelegationPolicyDraftV1, DelegationPolicyV1 } from '../../../services/api/delegationPolicies';
import { RUN_CHIP_COLOR } from '../multiModel/multiModelPresentation';
import { SubagentIcon } from '../icons';
import {
  ACCESS_LABEL, NATIVE_LABEL, SCOPE_LABEL, limitsSummary, policyChanges, taskClassLabel, unusedProfiles, type DelegationChange,
} from './delegationPresentation';
import { ProfileSummary, RuleSummary } from './DelegationSummary';
import '../workflows/runChip.css';
import '../workflows/WorkflowRunCard.css';
import '../multiModel/MultiModelRunCard.css';
import '../multiModel/graph/graph.css';
import './delegationCard.css';

const ENDED: Record<Exclude<DelegationPolicyDraftV1['status'], 'pending'>, (baseRevision: number | null) => string> = {
  // The backend saves a draft only over the revision it was proposed against.
  confirmed: (baseRevision) => `Saved (version ${(baseRevision ?? 0) + 1})`,
  discarded: () => 'Not saved',
  superseded: () => 'Replaced by a newer draft below',
};

/** The scope's policy is no longer the one the draft was proposed over, so the backend refuses to confirm it. */
export const POLICY_CHANGED = 'The policy here changed since this was proposed. Discard this one and ask again.';

function Rules({ policy, connectionId }: { policy: DelegationPolicyBodyV1; connectionId: string }) {
  if (policy.rules.length === 0) return <p className="gsum">No rules</p>;
  return (
    <div className="list2">
      {policy.rules.map((rule) => (
        <div key={rule.taskClass} className="prow2" data-testid="delegation-rule">
          <p className="dp-line"><RuleSummary rule={rule} profile={policy.profiles[rule.profile]} connectionId={connectionId} /></p>
          {rule.when && <p className="dp-when">{rule.when}</p>}
        </div>
      ))}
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
      return <><span className="gbadge">Changed</span><span>Claude subagents: {NATIVE_LABEL[change.from]} → {NATIVE_LABEL[change.to]}</span></>;
    case 'limits':
      return <><span className="gbadge">Changed</span><span>Limits: {change.from} → {change.to}</span></>;
    case 'guidance':
      return <><span className="gbadge">Changed</span><span>Guidance</span></>;
  }
}

/**
 * A delegation policy the agent proposed (propose_delegation_policy), for
 * the user to save or discard: where it applies, each rule in words, every
 * other profile it defines, the limits, what Claude's own subagents do, and
 * what it changes in the policy saved there now. Once answered or drafted
 * again, one line.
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
  if (draft.status !== 'pending') {
    return (
      <article className="workflow-run-card mm-card is-compact" data-testid="delegation-policy-card" data-state={draft.status}
        aria-label={`Delegation policy for ${scope.toLowerCase()}, ${draft.status}`}>
        <span className="eb"><span className="ic"><SubagentIcon /></span>Delegation policy</span>
        <h3 className="title">{scope}</h3>
        <span className="gone">{ENDED[draft.status](draft.baseRevision)}</span>
      </article>
    );
  }
  const { policy } = draft;
  const changes = current ? policyChanges(current, policy) : [];
  const byNameOnly = unusedProfiles(policy);
  const stale = (current?.revision ?? null) !== draft.baseRevision;
  const limits = limitsSummary(policy.limits);
  const busy = !!pending;
  return (
    <article className="workflow-run-card mm-card is-plan" data-testid="delegation-policy-card" data-state="pending"
      aria-label={`Delegation policy for ${scope.toLowerCase()}, needs you`}>
      <div className="top">
        <span className="eb"><span className="ic"><SubagentIcon /></span>Delegation policy</span>
        <span className="run-chip" style={{ color: RUN_CHIP_COLOR.wait.color, background: RUN_CHIP_COLOR.wait.fill }}><span className="dot" />Needs you</span>
      </div>
      <h3 className="title">{scope}</h3>
      <p className="gmeta">{stale ? POLICY_CHANGED : current ? `Replaces version ${current.revision}` : 'New policy'}</p>
      <h4 className="gsec">Rules</h4>
      <Rules policy={policy} connectionId={connectionId} />
      {byNameOnly.length > 0 && <>
        <h4 className="gsec">Also usable by name</h4>
        <div className="list2">
          {byNameOnly.map((name) => (
            <div key={name} className="prow2" data-testid="delegation-profile">
              <p className="dp-line">{name} → <ProfileSummary profile={policy.profiles[name]} connectionId={connectionId} /></p>
            </div>
          ))}
        </div>
      </>}
      <h4 className="gsec">Limits</h4>
      <p className="gsum">{limits || 'None'}</p>
      <h4 className="gsec">Claude subagents</h4>
      <p className="gsum">{NATIVE_LABEL[policy.nativeSubagents]}</p>
      {policy.guidance?.trim() && <>
        <h4 className="gsec">Guidance</h4>
        <p className="gsum dp-guidance">{policy.guidance}</p>
      </>}
      {current && <>
        <h4 className="gsec">Changes</h4>
        {changes.length === 0 ? <p className="gsum">Same as the saved policy</p> : (
          <ul className="dp-changes">
            {changes.map((change, index) => <li key={index} data-kind={change.kind}><Change change={change} connectionId={connectionId} /></li>)}
          </ul>
        )}
      </>}
      {!readOnly && (
        <div className="btns">
          {!stale && <button type="button" className="qbtn pri" disabled={busy} onClick={onConfirm}>{pending === 'confirm' ? 'Saving…' : 'Confirm'}</button>}
          <button type="button" className={stale ? 'qbtn pri' : 'qbtn'} disabled={busy} onClick={onDiscard}>{pending === 'discard' ? 'Discarding…' : 'Discard'}</button>
        </div>
      )}
      {error && <div role="alert" className="alert">{error}</div>}
    </article>
  );
}
