import { useRef } from 'react';
import { AnimatePresence } from 'motion/react';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { touchTypingField } from '../../hooks/useKeyboardInset';
import { useWidthSettle } from '../../motion/useWidthSettle';
import type { AgentCapabilities, AgentModelInfo, AgentProviderInfo, AgentStatus } from '../../services/api';
import type { ResolvedNodeBinding } from '../../state/nodeBindingResolution';
import { BoltIcon, ClaudeMarkIcon, CpuIcon, GeminiMarkIcon, KiroMarkIcon, OpenAIMarkIcon, type IconComponent } from './icons';
import { EffortGauge } from './EffortGauge';
import { GlyphSlot, GlyphSwap, LabelSwap } from './agentBlockMotion';
import { REASONING_LABELS, composerGlyphPx, composerMenuBelowEdge, composerMenusOpenBelow, type PaneMenuAnchor } from './PaneComposerToolbarLeft';
import './ComposerModelPicker.css';
import { effortFraction, resolveComposerModel, resolveComposerReasoning } from './composerReasoning';
import { modelDisplayLabel } from '../../lib/modelLabel';
import { modelMarkFor, type ModelMarkKind } from '../../lib/modelMark';
import type { ComposerUltracode } from './ComposerModelPicker';
import { HoverTip } from '../ui/Popover';

const MODEL_MARKS: Record<ModelMarkKind, IconComponent> = { kiro: KiroMarkIcon, claude: ClaudeMarkIcon, openai: OpenAIMarkIcon, gemini: GeminiMarkIcon, chip: CpuIcon };
/** = .composer-model-trigger's gap: a glyph slot opens and closes it with itself. */
const CHIP_GAP = 6;

interface ComposerModelTriggerProps {
  toolbarTier: 0 | 1 | 2;
  agentStatus: AgentStatus | null;
  resolvedBinding: ResolvedNodeBinding;
  /** The bound reply, before a deferred composer selection is resolved. */
  runningBinding?: ResolvedNodeBinding;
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
  /** In the tray under Home's narrow composer: the name and the effort's dial, even on a phone. */
  inTray?: boolean;
  /**
   * A narrow pane's toolbar, where the name was cut short ("Opus …") and lost
   * its version: the maker's mark alone, as on a phone. Home's toolbar keeps
   * the name at its glyph tier, where it fits; under that its tray takes the chip.
   */
  markOnly?: boolean;
}

export function ComposerModelTrigger({ toolbarTier, agentStatus, resolvedBinding, runningBinding, catalogCapabilities, providerModels, providers, locked = false, modelMenuOpen = false, onOpenModelMenu, switchHint, ultracode, serviceTier, inTray = false, markOnly = false }: ComposerModelTriggerProps) {
  const pending = !locked && runningBinding && (runningBinding.runtime !== resolvedBinding.runtime
    || runningBinding.provider !== resolvedBinding.provider || runningBinding.model !== resolvedBinding.model
    || runningBinding.reasoning !== resolvedBinding.reasoning);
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
  // A narrow toolbar's chip gives up the effort and a tier's bolt; the tier
  // is then the dot on the mark that the phone shows.
  const compact = !inTray && toolbarTier > 0;
  // The effort is a dial, in the toolbar and the tray alike; the label names it.
  const effortAt = effortLabel && !compact ? effortFraction(effort.levels, effort.value) : undefined;
  const phone = usePhoneLayout();
  // The maker's mark alone, on a phone and in a narrow pane: the name, the
  // effort and a tier stay in the label and the tooltip.
  const icon = !inTray && (phone || markOnly);
  // A locked binding cannot be switched here, so there is nothing to warn about.
  const hint = locked ? undefined : switchHint;
  const title = [[runtimeLabel, modelLabel, effortLabel, tierLabel, ultracodeLabel].filter(Boolean).join(' · '), hint].filter(Boolean).join('. ');
  const nextTitle = `Next message: ${[runtimeLabel, modelLabel, effortLabel].filter(Boolean).join(' · ')}`;
  const runningRuntimeLabel = agentStatus?.availableRuntimes?.find((runtime) => runtime.id === runningBinding?.runtime)?.label || runningBinding?.runtime;
  const runningTitle = runningBinding ? `This reply: ${runningRuntimeLabel} · ${modelDisplayLabel(runningBinding.runtime, runningBinding.model,
    runningBinding.runtime === resolvedBinding.runtime ? providerModels : [])}` : '';
  const tooltip = pending ? <>{nextTitle}<br />{runningTitle}</> : title;
  const name = hasModel ? modelLabel : runtimeLabel;
  // Another model: its mark and name swap in place, the dial's needle moves
  // to the effort's place among the new model's levels, a dial or bolt that
  // comes or goes opens or closes its slot, and the chip's width settles.
  const chipRef = useRef<HTMLButtonElement>(null);
  useWidthSettle(chipRef, name);
  const gaugePx = composerGlyphPx('gauge', phone);
  const boltPx = composerGlyphPx('bolt', phone);

  return (
    <HoverTip label={tooltip}>
    <button ref={chipRef} type="button" className={`t-toolbar-chip composer-model-trigger${icon ? ' is-icon' : ''}`} data-compact={compact || undefined}
      aria-label={`${locked ? 'Model' : 'Model settings'}: ${runtimeLabel}, ${modelLabel}${effortLabel ? `, ${effortLabel} effort` : ''}${tierLabel ? `, ${tierLabel}` : ''}${ultracodeLabel ? `, ${ultracodeLabel}` : ''}${hint ? `. ${hint}` : ''}${pending ? `. ${nextTitle}. ${runningTitle}` : ''}`}
      title={pending ? `${nextTitle}\n${runningTitle}` : title}
      aria-haspopup={locked ? undefined : 'dialog'} aria-expanded={locked ? undefined : modelMenuOpen}
      aria-disabled={locked || undefined}
      // A tap leaves focus in the field the phone's keyboard is up for, so
      // the keyboard stays while a model is picked (ComposerModelPicker).
      onMouseDown={(event) => { if (phone && touchTypingField()) event.preventDefault(); }}
      onClick={(event) => {
        event.stopPropagation();
        if (locked) return;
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
      {/* Ultracode is a dot on the mark, and so is a speed tier on the
          icon-only button and a narrow toolbar's chip; the label (aria-label
          and title) names them. */}
      <ModelMark kind={mark} phone={phone} ultracode={ultracodeOn ? ultracode?.available === false ? 'unavailable' : 'on' : undefined} tier={(icon || compact) && !!tier} />
      {!icon && <>
        <LabelSwap k={name}><span className="t-chip-label">{name}</span></LabelSwap>
        <AnimatePresence initial={false}>
          {effortAt !== undefined && (
            <GlyphSlot key="gauge" size={gaugePx} gap={CHIP_GAP}>
              <EffortGauge className="composer-model-trigger-gauge" value={effortAt} size={gaugePx} />
            </GlyphSlot>
          )}
          {/* A speed tier on: the bolt, as the Codex app marks its speed menu. */}
          {tier && !compact && (
            <GlyphSlot key="tier" size={boltPx} gap={CHIP_GAP}>
              <BoltIcon className="composer-model-trigger-tier" size={boltPx} />
            </GlyphSlot>
          )}
        </AnimatePresence>
      </>}
    </button>
    </HoverTip>
  );
}

/**
 * Whose model the chat runs; its name is in the label (aria-label and title).
 * Ultracode being on puts one dot on the mark's top-end corner; on the
 * icon-only button and a narrow toolbar's chip a speed tier does too (`tier`),
 * so neither grows a glyph.
 */
function ModelMark({ kind, phone, ultracode, tier }: { kind: ModelMarkKind; phone: boolean; ultracode?: 'on' | 'unavailable'; tier: boolean }) {
  const Mark = MODEL_MARKS[kind];
  return (
    <span className="composer-model-mark" data-model-mark={kind} aria-hidden="true">
      {/* Another maker's mark swaps in place: the old one shrinks out as the new one springs in. */}
      <GlyphSwap glyph={kind}><Mark size={composerGlyphPx(kind === 'chip' ? 'chip' : 'mark', phone)} /></GlyphSwap>
      {(ultracode || tier) && (
        <span className="composer-model-badge" data-ultracode={ultracode ? 'on' : undefined} data-tier={tier || undefined}
          data-unavailable={ultracode === 'unavailable' && !tier || undefined} />
      )}
    </span>
  );
}
