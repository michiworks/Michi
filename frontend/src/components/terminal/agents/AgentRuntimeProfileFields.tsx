import React from 'react';
import { changeRuntimeProfile, resolveProfileReasoning, supportedProfileReasoning } from '../../../lib/runtimeProfile';
import { filterAvailableRuntimes } from '../../../lib/runtimeVisibility';
import type { RuntimeReasoning } from 'michi-shared';
import type { AgentCapabilities, AgentModelInfo, AgentProviderInfo, AgentRuntimeOption } from '../../../services/api/agentRuntime';
import { tierLabel } from '../delegation/delegationPresentation';
import { useFieldError, type FieldErrorProps } from './useFieldError';

export interface RuntimeProfileDraft {
  runtimeId: string;
  providerId: string;
  modelId: string;
  reasoning: RuntimeReasoning | '';
  /** A speed tier id the model lists; empty for standard. */
  serviceTier: string;
  modeId: string;
}

/**
 * Catalog shape shared by the primary profile and every fallback profile.
 * `modelsFor` is keyed by `catalogKey(runtimeId, providerId)` (providerId may be
 * empty for runtimes that own their model list). `requestModels` is fired
 * lazily so fallback rows do not fan out fetches until they need options.
 */
export interface RuntimeFieldCatalog {
  runtimes: AgentRuntimeOption[];
  providersFor: Record<string, AgentProviderInfo[] | undefined>;
  modelsFor: Record<string, AgentModelInfo[] | undefined>;
  errorsFor?: Record<string, string | undefined>;
  retry?: (runtimeId: string, providerId: string) => void;
  capabilitiesFor?: Record<string, AgentCapabilities | undefined>;
  request: (runtimeId: string, providerId: string) => void;
}

/** A note under a field: the label's capitals and tracking are for its name only (as useFieldError's line). */
const NOTE_STYLE: React.CSSProperties = { color: 'var(--term-muted)', fontSize: 'var(--fs-md)', letterSpacing: 0, textTransform: 'none' };

export const catalogKey = (runtimeId: string, providerId: string) => JSON.stringify([runtimeId, providerId]);

/**
 * The choices a runtime profile's fields offer for `value`: available
 * runtimes, the runtime's providers, the provider's models and reasoning
 * levels. Requests the catalog entry `value` needs; `retry` is set while
 * that entry failed to load.
 */
export function useRuntimeProfileChoices(value: Pick<RuntimeProfileDraft, 'runtimeId' | 'providerId' | 'modelId'>, catalog: RuntimeFieldCatalog | null | undefined) {
  const runtimes = filterAvailableRuntimes(catalog?.runtimes ?? []);
  const providers = catalog?.providersFor[value.runtimeId];
  const models = catalog?.modelsFor[catalogKey(value.runtimeId, value.providerId)];
  const { levels: reasoningLevels } = resolveProfileReasoning(catalog?.capabilitiesFor?.[value.runtimeId], models, value.modelId, providers?.find((provider) => provider.id === value.providerId));
  React.useEffect(() => {
    if (catalog && value.runtimeId) catalog.request(value.runtimeId, value.providerId);
  }, [catalog, value.runtimeId, value.providerId]);
  const retry = catalog?.errorsFor?.[catalogKey(value.runtimeId, value.providerId)]
    ? () => catalog.retry?.(value.runtimeId, value.providerId)
    : undefined;
  return { runtimes, providers, models, reasoningLevels, retry };
}

export function RuntimeOptionsError({ onRetry }: { onRetry: () => void }) {
  return <p role="alert">Unable to load runtime options. <button type="button" onClick={onRetry}>Retry</button></p>;
}

/** An option for a saved id the list no longer has, so the select shows what will be saved. */
export function SavedOption({ id, options, hidden = false }: { id: string; options: readonly { id: string }[]; hidden?: boolean }) {
  if (!id || options.some((option) => option.id === id)) return null;
  return hidden ? <option value={id} disabled hidden>{id}</option> : <option value={id}>{id}</option>;
}

interface Props {
  value: RuntimeProfileDraft;
  onChange: (value: RuntimeProfileDraft) => void;
  prefix?: string;
  errors?: Partial<Record<keyof RuntimeProfileDraft, string>>;
  compact?: boolean;
  /** When null/undefined (catalog unavailable) fields fall back to text inputs. */
  catalog?: RuntimeFieldCatalog | null;
}

export default function AgentRuntimeProfileFields({ value, onChange, prefix = 'runtime', errors = {}, compact = false, catalog = null }: Props) {
  const set = <K extends keyof RuntimeProfileDraft>(key: K, next: RuntimeProfileDraft[K]) => onChange({ ...value, [key]: next });
  const { runtimes, providers, models, reasoningLevels, retry } = useRuntimeProfileChoices(value, catalog);
  const model = value.modelId ? models?.find((entry) => entry.id === value.modelId) : models?.find((entry) => entry.isDefault);
  const serviceTiers = model?.serviceTiers ?? [];
  // Only a model the loaded catalog knows can lack a tier; until then the saved tier shows as saved.
  const tierUnavailable = !!value.serviceTier && !!model && !serviceTiers.some((tier) => tier.id === value.serviceTier);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: compact ? 'repeat(2, minmax(0, 1fr))' : 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
      {retry && <RuntimeOptionsError onRetry={retry} />}
      <Field label="Runtime" error={errors.runtimeId}>
        {(control) => catalog ? (
          <select className="ui-select" aria-label={`${prefix} runtime`} {...control} value={value.runtimeId}
            onChange={(event) => onChange(changeRuntimeProfile(value, 'runtimeId', event.target.value))}>
            <option value="">choose runtime…</option>
            {runtimes.map((runtime) => (
              <option key={runtime.id} value={runtime.id}>{runtime.label}</option>
            ))}
            <SavedOption id={value.runtimeId} options={runtimes} hidden />
          </select>
        ) : (
          <input className="ui-input" aria-label={`${prefix} runtime`} {...control} value={value.runtimeId} onChange={(event) => onChange(changeRuntimeProfile(value, 'runtimeId', event.target.value))} placeholder="pi, claude, kiro, codex" />
        )}
      </Field>
      <Field label="Provider" error={errors.providerId}>
        {(control) => providers && providers.length > 0 ? (
          <select className="ui-select" aria-label={`${prefix} provider`} {...control} value={value.providerId}
            onChange={(event) => onChange(changeRuntimeProfile(value, 'providerId', event.target.value))}>
            <option value="">choose provider…</option>
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>{provider.label}{provider.hasKey === false ? ' (no key)' : ''}</option>
            ))}
            <SavedOption id={value.providerId} options={providers} />
          </select>
        ) : (
          <input className="ui-input" aria-label={`${prefix} provider`} {...control} value={value.providerId} onChange={(event) => onChange(changeRuntimeProfile(value, 'providerId', event.target.value))} placeholder={catalog && value.runtimeId ? 'runtime-managed' : 'optional'} />
        )}
      </Field>
      <Field label="Model" error={errors.modelId}>
        {(control) => models && models.length > 0 ? (
          <select className="ui-select" aria-label={`${prefix} model`} {...control} value={value.modelId} onChange={(event) => onChange(changeRuntimeProfile(value, 'modelId', event.target.value))}>
            <option value="">runtime default</option>
            {models.map((model) => (
              <option key={model.id} value={model.id}>{model.label ?? model.id}</option>
            ))}
            <SavedOption id={value.modelId} options={models} />
          </select>
        ) : (
          <input className="ui-input" aria-label={`${prefix} model`} {...control} value={value.modelId} onChange={(event) => onChange(changeRuntimeProfile(value, 'modelId', event.target.value))} placeholder="optional model ID" />
        )}
      </Field>
      <Field label="Reasoning" error={errors.reasoning}>
        {(control) => <>
          <select className="ui-select" aria-label={`${prefix} reasoning`} {...control} value={value.reasoning} onChange={(event) => set('reasoning', event.target.value as RuntimeProfileDraft['reasoning'])}>
            <option value="">runtime default</option>
            {value.reasoning && !supportedProfileReasoning(value.reasoning, reasoningLevels) && <option value={value.reasoning} disabled>{value.reasoning} (unavailable)</option>}
            {reasoningLevels.map((reasoning) => <option key={reasoning} value={reasoning}>{reasoning}</option>)}
          </select>
          {value.reasoning && !supportedProfileReasoning(value.reasoning, reasoningLevels) && <span role="alert">This reasoning level is unavailable for the selected model. Choose runtime default or a supported level.</span>}
        </>}
      </Field>
      <Field label="Mode" error={errors.modeId}>
        {(control) => <input className="ui-input" aria-label={`${prefix} mode`} {...control} value={value.modeId} onChange={(event) => set('modeId', event.target.value)} placeholder="optional mode" />}
      </Field>
      {(serviceTiers.length > 0 || value.serviceTier) && (
        <Field label="Speed" error={errors.serviceTier}>
          {(control) => <>
            <select className="ui-select" aria-label={`${prefix} speed`} {...control} value={value.serviceTier} onChange={(event) => set('serviceTier', event.target.value)}>
              <option value="">Standard</option>
              {serviceTiers.map((tier) => <option key={tier.id} value={tier.id}>{tier.name}</option>)}
              {tierUnavailable
                ? <option value={value.serviceTier} disabled>{tierLabel(value.serviceTier)} (unavailable)</option>
                : <SavedOption id={value.serviceTier} options={serviceTiers} />}
            </select>
            {tierUnavailable && <span role="status" style={NOTE_STYLE}>The selected model does not offer {tierLabel(value.serviceTier)}; runs use standard speed.</span>}
          </>}
        </Field>
      )}
    </div>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: (control: FieldErrorProps) => React.ReactNode }) {
  const { control, line } = useFieldError(error);
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0, color: 'var(--term-muted)', fontFamily: 'var(--ui-font)', fontSize: 'var(--fs-xs)', letterSpacing: 'var(--ls-caps)', textTransform: 'uppercase' }}>
      {label}
      {children(control)}
      {line}
    </label>
  );
}
