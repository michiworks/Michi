import { runtimeShortLabel } from 'michi-shared';
import { useRuntimeCatalog } from '../../../hooks/useRuntimeCatalog';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import { REASONING_LABELS } from '../PaneComposerToolbarLeft';
import type { DelegationProfileV1, DelegationRuleV1 } from '../../../services/api/delegationPolicies';
import { accessSummary, modelIdLabel, taskClassLabel, tierLabel } from './delegationPresentation';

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

/** What a profile sets that is not its runtime's default: "Extra high", "Ultrafast". */
function profileSettings(profile: DelegationProfileV1): string[] {
  return [
    profile.reasoning && (REASONING_LABELS[profile.reasoning] ?? profile.reasoning),
    profile.serviceTier && tierLabel(profile.serviceTier),
  ].filter((part): part is string => !!part);
}

/** "GPT-6.1 Sol · Extra high · Ultrafast": a seat's second line, whose avatar says the runtime. */
export function ProfileModel({ profile, connectionId }: { profile: DelegationProfileV1; connectionId: string }) {
  const labels = useProfileLabels(profile, connectionId);
  return <>{[labels.model ?? labels.runtime, ...profileSettings(profile)].join(' · ')}</>;
}

/** A profile as one line of words, "Codex GPT-6.1 Sol": the runtime and model, as the compact rows say. */
export function ProfileName({ profile, connectionId }: { profile: DelegationProfileV1; connectionId: string }) {
  return <>{profileLabel(useProfileLabels(profile, connectionId))}</>;
}

/** "Codex GPT-6.1 Sol · Extra high · Ultrafast": the runtime and model, then what is not their default. */
export function ProfileSummary({ profile, connectionId }: { profile: DelegationProfileV1; connectionId: string }) {
  const labels = useProfileLabels(profile, connectionId);
  return <>{[profileLabel(labels), ...profileSettings(profile)].join(' · ')}</>;
}

/** "Simple research → Codex GPT-6.1 Sol · Extra high · Ultrafast · Read-only"; a narrowed route ends "· Workspace folder · 1 folder". */
export function RuleSummary({ rule, profile, connectionId }: { rule: DelegationRuleV1; profile: DelegationProfileV1 | undefined; connectionId: string }) {
  return <>
    {taskClassLabel(rule.taskClass)} → {profile ? <ProfileSummary profile={profile} connectionId={connectionId} /> : `${rule.profile} (no such profile)`}
    {` · ${accessSummary(rule.access, rule.writable)}`}
  </>;
}
