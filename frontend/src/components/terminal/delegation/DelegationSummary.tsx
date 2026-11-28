import { runtimeShortLabel } from 'michi-shared';
import { useRuntimeCatalog } from '../../../hooks/useRuntimeCatalog';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import { REASONING_LABELS } from '../PaneComposerToolbarLeft';
import type { DelegationProfileV1, DelegationRuleV1 } from '../../../services/api/delegationPolicies';
import { ModelAvatar } from '../multiModel/ModelAvatar';
import { ACCESS_LABEL, modelIdLabel, taskClassLabel, tierLabel } from './delegationPresentation';

/** A profile's runtime and model as people say them: the catalog's name for the model, else its id as words (never "openai.gpt-6.2-astra"). */
export function useProfileLabels(profile: DelegationProfileV1, connectionId: string): { runtime: string; model: string | null } {
  const catalog = useRuntimeCatalog({ enabled: !!profile.modelId, connectionId, runtime: profile.runtimeId, provider: profile.providerId });
  const runtime = runtimeShortLabel(profile.runtimeId) ?? profile.runtimeId;
  if (!profile.modelId) return { runtime, model: null };
  const named = modelDisplayLabel(profile.runtimeId, profile.modelId, catalog.models);
  return { runtime, model: named === profile.modelId ? modelIdLabel(profile.modelId) : named };
}

/** "Codex GPT-6.1 Sol": a profile's runtime and model. */
export function profileLabel(labels: { runtime: string; model: string | null }): string {
  return labels.model ? `${labels.runtime} ${labels.model}` : labels.runtime;
}

/** Where a route goes: the model's avatar and name, then a pill for the reasoning and one for the service tier, when they are not the default. */
export function ProfileTarget({ profile, connectionId }: { profile: DelegationProfileV1; connectionId: string }) {
  const labels = useProfileLabels(profile, connectionId);
  return (
    <>
      <span className="dp-target" title={profileLabel(labels)}>
        <ModelAvatar small runtimeId={profile.runtimeId} label={labels.runtime} />
        <span className="dp-model">{labels.model ?? labels.runtime}</span>
      </span>
      {profile.reasoning && <span className="mm-pill">{REASONING_LABELS[profile.reasoning] ?? profile.reasoning}</span>}
      {profile.serviceTier && <span className="mm-pill">{tierLabel(profile.serviceTier)}</span>}
    </>
  );
}

/** A profile as one line of words, "Codex GPT-6.1 Sol": the runtime and model, as the compact rows say. */
export function ProfileName({ profile, connectionId }: { profile: DelegationProfileV1; connectionId: string }) {
  return <>{profileLabel(useProfileLabels(profile, connectionId))}</>;
}

/** "Codex GPT-6.1 Sol · Extra high · Ultrafast": the runtime and model, then what is not their default. */
export function ProfileSummary({ profile, connectionId }: { profile: DelegationProfileV1; connectionId: string }) {
  const labels = useProfileLabels(profile, connectionId);
  return <>{[
    profileLabel(labels),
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
