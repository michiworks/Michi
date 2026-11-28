import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { keyboardField } from '../../hooks/useKeyboardInset';
import type { AgentCapabilities, AgentModelInfo, AgentProviderInfo, AgentStatus } from '../../services/api';
import type { ResolvedNodeBinding } from '../../state/nodeBindingResolution';
import { ChevronRightIcon, ClaudeMarkIcon, CpuIcon, GaugeIcon, GeminiMarkIcon, KiroMarkIcon, OpenAIMarkIcon, WorkflowIcon, type IconComponent, type IconSize } from './icons';
import { REASONING_LABELS, composerIconSize, composerMenuBelowEdge, composerMenusOpenBelow, type PaneMenuAnchor } from './PaneComposerToolbarLeft';
import './ComposerModelPicker.css';
import { resolveComposerModel, resolveComposerReasoning } from './composerReasoning';
import { modelDisplayLabel } from '../../lib/modelLabel';
import { modelMarkFor, type ModelMarkKind } from '../../lib/modelMark';
import type { ComposerUltracode } from './ComposerModelPicker';

const MODEL_MARKS: Record<ModelMarkKind, IconComponent> = { kiro: KiroMarkIcon, claude: ClaudeMarkIcon, openai: OpenAIMarkIcon, gemini: GeminiMarkIcon, chip: CpuIcon };

interface ComposerModelTriggerProps {
  toolbarTier: 0 | 1 | 2;
  agentStatus: AgentStatus | null;
  resolvedBinding: ResolvedNodeBinding;
  catalogCapabilities: AgentCapabilities | null;
  providerModels: readonly AgentModelInfo[];
  providers?: readonly AgentProviderInfo[];
  isStreaming: boolean;
  /** Shows the binding without offering a picker (the ⌘J assistant's: Settings owns it). */
  locked?: boolean;
  modelMenuOpen?: boolean;
  onOpenModelMenu: (anchor: PaneMenuAnchor) => void;
  /** What switching the model also ends (e.g. a running workflow). */
  switchHint?: string;
  /** The chat's Ultracode choice: an indicator while it is on. */
  ultracode?: ComposerUltracode;
  /** The chat's speed tier: an indicator while its model runs it. */
  serviceTier?: string | null;
  /** In the tray under Home's narrow composer: name and effort written out, even on a phone. */
  inTray?: boolean;
}

export function ComposerModelTrigger({ toolbarTier, agentStatus, resolvedBinding, catalogCapabilities, providerModels, providers, isStreaming, locked = false, modelMenuOpen = false, onOpenModelMenu, switchHint, ultracode, serviceTier, inTray = false }: ComposerModelTriggerProps) {
  const caps = catalogCapabilities ?? (resolvedBinding.runtime === agentStatus?.runtime ? agentStatus.capabilities : undefined);
  const ultracodeOn = caps?.ultracode === true && ultracode?.enabled === true;
  const ultracodeLabel = ultracodeOn ? ultracode?.available === false ? 'Ultracode on, but unavailable' : 'Ultracode on' : undefined;
  const tier = serviceTier ? resolveComposerModel(resolvedBinding, agentStatus, providerModels, providers)?.serviceTiers?.find((entry) => entry.id === serviceTier) : undefined;
  const tierLabel = tier ? `${tier.name} on` : undefined;
  const runtimeLabel = agentStatus?.availableRuntimes?.find((runtime) => runtime.id === resolvedBinding.runtime)?.label || resolvedBinding.runtime;
  const hasModel = caps?.providerModels || caps?.models || resolvedBinding.model;
  const modelLabel = modelDisplayLabel(resolvedBinding.runtime, resolvedBinding.model, providerModels);
  const mark = modelMarkFor(resolvedBinding.runtime, resolvedBinding.provider, resolvedBinding.model, hasModel ? modelLabel : undefined);
  const effort = resolveComposerReasoning(resolvedBinding, agentStatus, catalogCapabilities, providerModels, providers);
  const effortLabel = effort.adjustable ? REASONING_LABELS[effort.value ?? ''] ?? effort.value : undefined;
  // A locked binding cannot be switched here, so there is nothing to warn about.
  const hint = locked ? undefined : switchHint;
  const phone = usePhoneLayout();
  const icon = phone && !inTray;

  return (
    <button type="button" className={`t-toolbar-chip composer-model-trigger${icon ? ' is-icon' : ''}`} data-compact={(!inTray && toolbarTier > 0) || undefined}
      aria-label={`${locked ? 'Model' : 'Model settings'}: ${runtimeLabel}, ${modelLabel}${effortLabel ? `, ${effortLabel} effort` : ''}${tierLabel ? `, ${tierLabel}` : ''}${ultracodeLabel ? `, ${ultracodeLabel}` : ''}${hint ? `. ${hint}` : ''}`}
      title={[[runtimeLabel, modelLabel, effortLabel, tierLabel, ultracodeLabel].filter(Boolean).join(' · '), hint].filter(Boolean).join('. ')}
      aria-haspopup={locked ? undefined : 'dialog'} aria-expanded={locked ? undefined : modelMenuOpen} disabled={isStreaming || locked}
      // A tap leaves focus in the field the phone's keyboard is up for, so
      // the keyboard stays while a model is picked (ComposerModelPicker).
      onMouseDown={(event) => { if (phone && keyboardField()) event.preventDefault(); }}
      onClick={(event) => {
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        onOpenModelMenu({ x: rect.right, y: composerMenuBelowEdge(event.currentTarget), anchorBottom: rect.top - 6, preferBelow: composerMenusOpenBelow(event.currentTarget),
          align: 'end', trigger: event.currentTarget, keyboard: event.detail === 0 });
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        event.stopPropagation();
        if (!modelMenuOpen) event.currentTarget.click();
      }}>
      {icon ? <>
        {/* The effort stays in the label and the picker, not on the icon. */}
        <ModelMark kind={mark} size={composerIconSize(true)} />
        {tier && <ServiceTierMark phone />}
        {ultracodeOn && <UltracodeMark unavailable={ultracode?.available === false} phone />}
      </> : <>
        <ModelMark kind={mark} />
        <span className="t-chip-label">{hasModel ? modelLabel : runtimeLabel}</span>
        {effortLabel && <span className="composer-model-trigger-effort">{effortLabel}</span>}
        {tier && <ServiceTierMark />}
        {ultracodeOn && <UltracodeMark unavailable={ultracode?.available === false} />}
        {/* The tray draws its own up-down mark on every chip that opens a menu. */}
        {!locked && !inTray && <ChevronRightIcon className="composer-model-chevron" />}
      </>}
    </button>
  );
}

/** Whose model the chat runs; its name is in the label (aria-label and title). */
function ModelMark({ kind, size = 'md' }: { kind: ModelMarkKind; size?: IconSize }) {
  const Mark = MODEL_MARKS[kind];
  return <span className="composer-model-mark" data-model-mark={kind} aria-hidden="true"><Mark size={size} /></span>;
}

/** A speed tier is on: the label (aria-label and title) names it. */
function ServiceTierMark({ phone = false }: { phone?: boolean }) {
  return (
    <span className="composer-model-trigger-tier" aria-hidden="true">
      <GaugeIcon size={phone ? composerIconSize(true) - 4 : 'md'} />
    </span>
  );
}

/** Ultracode is on: the label (aria-label and title) says so in words. */
function UltracodeMark({ unavailable, phone = false }: { unavailable: boolean; phone?: boolean }) {
  return (
    <span className="composer-model-trigger-ultracode" data-ultracode="on" data-unavailable={unavailable || undefined} aria-hidden="true">
      <WorkflowIcon size={phone ? composerIconSize(true) - 4 : 'md'} />
    </span>
  );
}
