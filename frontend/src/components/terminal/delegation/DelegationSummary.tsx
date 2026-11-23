import { runtimeShortLabel } from 'michi-shared';
import { useRuntimeCatalog } from '../../../hooks/useRuntimeCatalog';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import { REASONING_LABELS } from '../PaneComposerToolbarLeft';
import type { DelegationProfileV1, DelegationRuleV1 } from '../../../services/api/delegationPolicies';
import { ACCESS_LABEL, taskClassLabel, tierLabel } from './delegationPresentation';

/** "Codex GPT-6.1 Sol · Extra high · Ultrafast": the runtime and model, then what is not their default. */
export function ProfileSummary({ profile, connectionId }: { profile: DelegationProfileV1; connectionId: string }) {
  const catalog = useRuntimeCatalog({ enabled: !!profile.modelId, connectionId, runtime: profile.runtimeId, provider: profile.providerId });
  const runtime = runtimeShortLabel(profile.runtimeId) ?? profile.runtimeId;
  const model = profile.modelId ? modelDisplayLabel(profile.runtimeId, profile.modelId, catalog.models) : null;
  return <>{[
    model ? `${runtime} ${model}` : runtime,
    profile.reasoning && (REASONING_LABELS[profile.reasoning] ?? profile.reasoning),
    profile.serviceTier && tierLabel(profile.serviceTier),
  ].filter(Boolean).join(' · ')}</>;
}

/** "Simple research → Codex GPT-6.1 Sol · Extra high · Ultrafast · Read-only". */
export function RuleSummary({ rule, profile, connectionId }: { rule: DelegationRuleV1; profile: DelegationProfileV1 | undefined; connectionId: string }) {
  return <>
    {taskClassLabel(rule.taskClass)} → {profile ? <ProfileSummary profile={profile} connectionId={connectionId} /> : `${rule.profile} (no such profile)`}
    {` · ${ACCESS_LABEL[rule.access]}`}
  </>;
}
