import { useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import type { BranchModelSelection } from 'michi-shared';
import { fetchRuntimeCatalog, type AgentStatus } from '../services/api';
import { peekRuntimeCatalog } from '../services/api/agentRuntime';
import { useAuthSession } from '../services/auth';
import { useBackendScope } from '../hooks/useBackendScope';
import { useRuntimeCatalog } from '../hooks/useRuntimeCatalog';
import { resolveNodeBinding, type ResolvedNodeBinding } from '../state/nodeBindingResolution';
import { modelDisplayLabel } from '../lib/modelLabel';
import { ComposerModelPicker, ModelIcon } from './terminal/ComposerModelPicker';
import { resolveComposerModel, resolveComposerReasoning } from './terminal/composerReasoning';
import { REASONING_LABELS, type PaneMenuAnchor } from './terminal/PaneComposerToolbarLeft';
import { HoverTip } from './ui/Popover';

export interface SelectionBranchModelSource {
  binding: ResolvedNodeBinding;
  agentStatus: AgentStatus | null;
  connectionId?: string;
}

/** Uses the shared picker, with every write confined to the selection draft. */
export function SelectionBranchModel({ source, value, onChange }: {
  source: SelectionBranchModelSource;
  value?: BranchModelSelection;
  onChange: (value: BranchModelSelection) => void;
}) {
  const [anchor, setAnchor] = useState<PaneMenuAnchor | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const binding: ResolvedNodeBinding = value ? { runtime: value.runtimeId, provider: value.providerId,
    model: value.modelId, reasoning: value.reasoning ?? undefined, source: 'pending' } : source.binding;
  const scope = useBackendScope(source.connectionId);
  const userId = useAuthSession()?.user.id;
  const catalog = useRuntimeCatalog({ enabled: true, pickerOpen: !!anchor, runtime: binding.runtime,
    provider: binding.provider, connectionId: source.connectionId, revalidateKey: !!anchor });
  const effort = resolveComposerReasoning(binding, source.agentStatus, catalog.capabilities, catalog.models, catalog.providers);
  const label = modelDisplayLabel(binding.runtime, binding.model, catalog.models);
  const changed = !!value && (value.runtimeId !== source.binding.runtime || value.providerId !== source.binding.provider
    || value.modelId !== source.binding.model || (value.reasoning ?? null) !== (source.binding.reasoning ?? null));
  const shownEffort = effort.known ? effort.value : binding.reasoning;
  const tip = `Model for this branch · ${label} · ${shownEffort ? REASONING_LABELS[shownEffort] : 'Default'}`;

  // A list this window holds is enough to switch by; only an unknown one is waited for.
  const catalogOf = async (runtime: string, provider?: string) => peekRuntimeCatalog(scope.base, runtime, provider, userId)
    ?? await fetchRuntimeCatalog(runtime, provider, { connectionId: source.connectionId, userId });
  const selectBinding = (next: ResolvedNodeBinding, nextCatalog = catalog) => {
    const model = resolveComposerModel(next, source.agentStatus, nextCatalog.models, nextCatalog.providers);
    if (!model) throw new Error('Choose an available model for this branch.');
    const reasoning = resolveComposerReasoning({ ...next, model: model.id }, source.agentStatus,
      nextCatalog.capabilities, nextCatalog.models, nextCatalog.providers);
    if (mounted.current) onChange({ runtimeId: next.runtime, providerId: next.provider, modelId: model.id, reasoning: reasoning.value ?? null });
  };

  return <>
    <HoverTip label={tip}>
      <button type="button" className={`sel-actions-model${changed ? ' is-changed' : ''}`}
        aria-label={tip} aria-haspopup="dialog" aria-expanded={!!anchor}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          if (anchor) { setAnchor(null); return; }
          const trigger = event.currentTarget;
          const rect = trigger.getBoundingClientRect();
          setAnchor({ x: rect.right, y: rect.bottom + 6, anchorBottom: rect.top - 6, align: 'end', trigger });
        }}>
        {/* The picker's own marks, so a Pi provider looks the same in both places. */}
        <ModelIcon runtime={binding.runtime} provider={binding.provider} />
        {changed && <span>{label.replace(/^(?:GPT-|Claude )/i, '')}</span>}
      </button>
    </HoverTip>
    <AnimatePresence>{anchor && <ComposerModelPicker anchor={anchor} zIndex="calc(var(--z-selection) + 1)" connectionId={source.connectionId} agentStatus={source.agentStatus}
      resolvedBinding={binding} catalogCapabilities={catalog.capabilities} providerModels={catalog.models}
      providers={catalog.providers} modelsLoading={catalog.loading} modelsWaiting={catalog.waiting} modelsError={catalog.error}
      onSwitchRuntime={async (runtime) => {
        const next = resolveNodeBinding(null, source.agentStatus, { runtime });
        const loaded = await catalogOf(runtime, next.provider);
        selectBinding({ ...next, model: loaded.models.some(model => model.id === next.model) ? next.model : undefined }, { ...catalog, ...loaded });
      }}
      onSaveProvider={async (provider) => {
        const loaded = await catalogOf(binding.runtime, provider);
        selectBinding({ ...binding, provider, model: undefined }, { ...catalog, ...loaded });
      }}
      onSaveModel={(model) => selectBinding({ ...binding, model })}
      onSaveReasoning={(reasoning) => selectBinding({ ...binding, reasoning })}
      onRetryModels={catalog.retry} onClose={() => setAnchor(null)} />}</AnimatePresence>
  </>;
}
