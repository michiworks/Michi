import React from 'react';
import { AnimatePresence } from 'motion/react';
import type { BotRuntimeProfile } from 'michi-shared';
import { useRuntimeCatalog } from '../../../../hooks/useRuntimeCatalog';
import { modelDisplayLabel } from '../../../../lib/modelLabel';
import type { ResolvedNodeBinding } from '../../../../state/nodeBindingResolution';
import { ComposerModelPicker } from '../../ComposerModelPicker';
import { effortFraction, resolveComposerReasoning } from '../../composerReasoning';
import type { PaneMenuAnchor } from '../../PaneComposerToolbarLeft';
import { RuntimeTargetButton } from '../../pages/settings/RuntimeTarget';
import { SettingsRow } from '../../pages/settings/SettingsSection';
import { useBotRuntime } from '../useBotRuntime';

/**
 * A Bot's model, changed with the picker chats use. `onChange` only gets a
 * profile that names a model: a runtime or provider picked without a known
 * one waits here until its catalog says which.
 */
export function BotModelRow({ connectionId, runtime, onChange, error }: {
  /** The machine the Bot lives on: its models are on offer. */
  connectionId: string;
  runtime: BotRuntimeProfile;
  onChange: (runtime: BotRuntimeProfile) => void;
  error?: string;
}) {
  const id = React.useId();
  const { status } = useBotRuntime(connectionId);
  const [menu, setMenu] = React.useState<PaneMenuAnchor | null>(null);
  const [waiting, setWaiting] = React.useState<BotRuntimeProfile | null>(null);
  const shown = waiting ?? runtime;
  const catalog = useRuntimeCatalog({
    enabled: !!shown.runtimeId, pickerOpen: !!menu, connectionId,
    runtime: shown.runtimeId, provider: shown.providerId,
  });
  const binding: ResolvedNodeBinding = {
    runtime: shown.runtimeId, provider: shown.providerId ?? undefined, model: shown.modelId || undefined,
    reasoning: (shown.reasoning ?? undefined) as ResolvedNodeBinding['reasoning'], source: 'global',
  };
  const effortFor = (model: string | undefined) =>
    resolveComposerReasoning({ ...binding, model }, status, catalog.capabilities, catalog.models, catalog.providers);
  const effort = effortFor(binding.model);

  const change = (next: BotRuntimeProfile) => {
    setWaiting(next.modelId ? null : next);
    if (next.modelId) onChange(next);
  };
  const firstModel = shown.runtimeId && !shown.modelId ? (catalog.models.find((model) => model.isDefault) ?? catalog.models[0])?.id : undefined;
  const settle = React.useEffectEvent((modelId: string) => change({ ...shown, modelId }));
  React.useEffect(() => { if (firstModel) settle(firstModel); }, [firstModel]);

  return (
    <SettingsRow label="Model" labelId={id}
      control={<RuntimeTargetButton
        target={{ runtimeId: binding.runtime, providerId: binding.provider, modelId: binding.model, ...(effort.adjustable && effort.value && { reasoning: effort.value }) }}
        model={modelDisplayLabel(binding.runtime, binding.model, catalog.models)} effort={effort.adjustable ? effortFraction(effort.levels, effort.value) : undefined}
        open={!!menu} labelledBy={id} emptyLabel="Pick a runtime" align="end" aria-describedby={error ? `${id}-error` : undefined}
        onToggle={(anchor) => setMenu((open) => (open ? null : anchor))} />}>
      {error && <p id={`${id}-error`} className="bot-surface__error" role="alert">{error}</p>}
      <AnimatePresence>{menu && (
        <ComposerModelPicker anchor={menu} connectionId={connectionId} agentStatus={status} resolvedBinding={binding} catalogCapabilities={catalog.capabilities}
          providerModels={catalog.models} providers={catalog.providers} modelsLoading={catalog.loading} modelsWaiting={catalog.waiting} modelsError={catalog.error}
          onRetryModels={() => catalog.retry()} onClose={() => setMenu(null)}
          onSwitchRuntime={(runtimeId) => {
            if (runtimeId !== shown.runtimeId) change({
              runtimeId, providerId: status?.providerByRuntime?.[runtimeId] ?? null, modelId: status?.modelByRuntime?.[runtimeId] ?? '', reasoning: null,
            });
          }}
          onSaveProvider={(providerId) => change({ ...shown, providerId: providerId || null, modelId: '', reasoning: null })}
          onSaveModel={(modelId) => {
            const next = effortFor(modelId || undefined);
            const drop = !!shown.reasoning && next.known && catalog.models.length > 0 && !next.levels.some((level) => level === shown.reasoning);
            change({ ...shown, modelId, ...(drop && { reasoning: null }) });
          }}
          onSaveReasoning={(reasoning) => change({ ...shown, reasoning })} />
      )}</AnimatePresence>
    </SettingsRow>
  );
}
