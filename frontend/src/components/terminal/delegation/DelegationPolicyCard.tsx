import React from 'react';
import { runtimeShortLabel } from 'michi-shared';
import {
  delegationAccessTakesFolders, type DelegationPolicyBodyV1, type DelegationPolicyDraftV1, type DelegationPolicyV1, type DelegationProfileV1, type DelegationRuleV1,
} from '../../../services/api/delegationPolicies';
import { HoverTip } from '../../ui/Popover';
import { Button } from '../../ui/controls';
import { formatMessageTime } from '../../../lib/messageTime';
import { CheckIcon, CloseIcon, ShieldIcon, SubagentIcon, TurningChevronRightIcon } from '../icons';
import { ModelAvatar } from '../multiModel/ModelAvatar';
import { Seat, SeatFold, SeatGrid } from '../Seat';
import { MarkIcon } from '../WorkRow';
import {
  ACCESS_HELP, ACCESS_ICON, FULL_ACCESS_NOTE, NATIVE_LABEL, NATIVE_MODES, SCOPE_LABEL, accessSummary, limitParts, policyChanges, taskClassLabel, unusedProfiles,
  type DelegationChange,
} from './delegationPresentation';
import { ProfileModel, ProfileName, ProfileSummary, RuleSummary } from './DelegationSummary';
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

const foldersOf = (rule: DelegationRuleV1) => (delegationAccessTakesFolders(rule.access) ? rule.writable ?? [] : []);
const avatarOf = (profile: DelegationProfileV1) => <ModelAvatar runtimeId={profile.runtimeId} label={runtimeShortLabel(profile.runtimeId) ?? profile.runtimeId} />;

/** What the saved policy says of this task class: nothing yet, or another target, access or "when". */
type RuleChange = { kind: 'added' } | { kind: 'changed'; was: { rule: DelegationRuleV1; profile: DelegationProfileV1 | undefined }; target: boolean };

function ruleChange(change: DelegationChange | undefined, current: DelegationPolicyBodyV1 | null): RuleChange | null {
  if (change?.kind === 'added') return { kind: 'added' };
  if (change?.kind === 'changed') return { kind: 'changed', was: change.was, target: true };
  const rule = change?.kind === 'when' ? current?.rules.find((saved) => saved.taskClass === change.taskClass) : undefined;
  return rule && current ? { kind: 'changed', was: { rule, profile: current.profiles[rule.profile] }, target: false } : null;
}

/** One line of an opened rule: what it is, then what it says. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <><dt>{label}</dt><dd>{children}</dd></>;
}

/**
 * A rule as a seat: its task class, the model it goes to, what that may do,
 * and whether it differs from the saved policy. It opens to when it applies,
 * what the access means, its folders and what the saved policy says instead.
 */
function RuleSeat({ rule, profile, change, foldKey, connectionId }: {
  rule: DelegationRuleV1;
  profile: DelegationProfileV1 | undefined;
  change: RuleChange | null;
  foldKey: string;
  connectionId: string;
}) {
  const AccessIcon = ACCESS_ICON[rule.access];
  const folders = foldersOf(rule);
  const was = change?.kind === 'changed' ? change.was : null;
  const wasFolders = was ? foldersOf(was.rule) : [];
  const rewhen = !!was && (was.rule.when ?? '') !== (rule.when ?? '');
  return (
    <SeatFold
      data-testid="delegation-rule"
      data-access={rule.access}
      className="dp-rule"
      foldKey={foldKey}
      find={() => true}
      lead={profile ? avatarOf(profile) : <SubagentIcon size="lg" />}
      mark={null}
      corner={<TurningChevronRightIcon size="sm" groupClassName="dp-rule__chev" />}
      end={change && (change.kind === 'added' ? 'New' : 'Changed')}
      second={(
        <span className="dp-target">
          <span className="dp-target__model">{profile ? <ProfileModel profile={profile} connectionId={connectionId} /> : `${rule.profile} (no such profile)`}</span>
          <span className="dp-target__access"> · {accessSummary(rule.access, rule.writable)}</span>
        </span>
      )}
      body={(
        <dl className="dp-facts" data-testid="delegation-rule-details">
          {rule.when && <Fact label="When">{rule.when}</Fact>}
          <Fact label="Runs on">{profile ? <ProfileSummary profile={profile} connectionId={connectionId} /> : `${rule.profile} (no such profile)`}</Fact>
          <Fact label="Access"><AccessIcon size="sm" className="dp-facts__icon" />{ACCESS_HELP[rule.access]}</Fact>
          {rule.access === 'full' && <Fact label="Still asks"><ShieldIcon size="sm" className="dp-facts__icon" />{FULL_ACCESS_NOTE}</Fact>}
          {folders.length > 0 && <Fact label="Folders">{folders.join(', ')}</Fact>}
          {change?.kind === 'changed' && change.target && (
            <Fact label="Was">
              {change.was.profile ? <ProfileSummary profile={change.was.profile} connectionId={connectionId} /> : change.was.rule.profile}
              {` · ${accessSummary(change.was.rule.access, change.was.rule.writable)}`}
              {wasFolders.length > 0 && ` (${wasFolders.join(', ')})`}
            </Fact>
          )}
          {rewhen && <Fact label="Was for">{was.rule.when ?? 'Not said'}</Fact>}
        </dl>
      )}
    >
      {taskClassLabel(rule.taskClass)}
    </SeatFold>
  );
}

/** A change no rule's seat shows: a rule that goes, a profile none names, and what holds for all of them. */
type OtherChange = Exclude<DelegationChange, { kind: 'added' | 'changed' | 'when' }>;
const isRuleChange = (change: DelegationChange): change is Exclude<DelegationChange, OtherChange> =>
  change.kind === 'added' || change.kind === 'changed' || change.kind === 'when';

function Change({ change, connectionId }: { change: OtherChange; connectionId: string }) {
  switch (change.kind) {
    case 'removed':
      return <><span className="gbadge">Removed</span><span><RuleSummary {...change.was} connectionId={connectionId} /></span></>;
    case 'profile':
      return <>
        <span className="gbadge">{change.change}</span>
        <span>
          Profile {change.name} → <ProfileSummary profile={change.profile} connectionId={connectionId} />
          {change.was && <span className="dp-was"> (was <ProfileSummary profile={change.was} connectionId={connectionId} />)</span>}
        </span>
      </>;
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
 * the user to save or discard: where it applies, each rule as a seat that
 * says whether it is new or changed, every other profile it defines, the
 * guidance, what else it changes in the policy saved there now, and at the
 * foot the limits and what Claude's own subagents do. Once answered or
 * drafted again, one row.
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
  const ruleChanges = new Map(changes.filter(isRuleChange).map((change) => [change.kind === 'when' ? change.taskClass : change.next.rule.taskClass, change]));
  const others = changes.filter((change): change is OtherChange => !isRuleChange(change));
  const byNameOnly = unusedProfiles(policy);
  const stale = (current?.revision ?? null) !== draft.baseRevision;
  const limits = limitParts(policy.limits);
  const native = NATIVE_MODES.find((mode) => mode.value === policy.nativeSubagents);
  const busy = !!pending;
  return (
    <section className="chat-ground seat-ground dp-card" data-testid="delegation-policy-card" data-state="pending"
      aria-label={`Delegation policy for ${scope.toLowerCase()}, needs you`}>
      <div className="seat-ground__head">
        <span className="dp-wait"><MarkIcon mark="waiting" /><span className="sr-only">Needs you</span></span>
        <h3 className="title">Delegation<span className="scope"> · {scope}</span></h3>
        {current && !stale && <span className="gmeta">Replaces version {current.revision}</span>}
      </div>
      {stale && <p className="gmeta dp-stale">{POLICY_CHANGED}</p>}
      {policy.rules.length === 0 ? <p className="dp-text">No rules</p> : (
        <SeatGrid label="Rules">
          {policy.rules.map((rule) => (
            <RuleSeat key={rule.taskClass} rule={rule} profile={policy.profiles[rule.profile]} change={ruleChange(ruleChanges.get(rule.taskClass), current)}
              foldKey={`delegation ${draft.id} ${rule.taskClass}`} connectionId={connectionId} />
          ))}
        </SeatGrid>
      )}
      {byNameOnly.length > 0 && <>
        <h4 className="dp-sec">Also usable by name</h4>
        <SeatGrid>
          {byNameOnly.map((name) => (
            <Seat key={name} data-testid="delegation-profile" lead={avatarOf(policy.profiles[name])} mark={null}
              second={<ProfileModel profile={policy.profiles[name]} connectionId={connectionId} />}>
              {name}
            </Seat>
          ))}
        </SeatGrid>
      </>}
      {policy.guidance?.trim() && <blockquote className="dp-guidance">{policy.guidance}</blockquote>}
      {current && changes.length === 0 && <p className="dp-text">Same as the saved policy</p>}
      {others.length > 0 && <>
        <h4 className="dp-sec">Changes</h4>
        <ul className="dp-changes">
          {others.map((change, index) => <li key={index} data-kind={change.kind}><Change change={change} connectionId={connectionId} /></li>)}
        </ul>
      </>}
      <p className="dp-defaults" data-testid="delegation-defaults">
        {(limits.length === 0 ? ['No limits'] : limits).map((limit) => <span key={limit}>{limit}</span>)}
        <span title={native?.description}>
          {native?.value === 'prompt' ? 'Built-in subagents allowed' : `Built-in subagents: ${native?.label ?? NATIVE_LABEL[policy.nativeSubagents]}`}
        </span>
      </p>
      {!readOnly && (
        <div className="dp-acts">
          {!stale && <Button size="decision" busy={pending === 'confirm'} busyLabel="Saving…" variant="primary" disabled={(busy && pending !== 'confirm')} onClick={onConfirm}>Save rules</Button>}
          <Button size="decision" busy={pending === 'discard'} busyLabel="Discarding…" variant={stale ? 'primary' : 'ghost'} disabled={(busy && pending !== 'discard')} onClick={onDiscard}>Discard</Button>
        </div>
      )}
      {error && <div role="alert" className="dp-alert">{error}</div>}
    </section>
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
