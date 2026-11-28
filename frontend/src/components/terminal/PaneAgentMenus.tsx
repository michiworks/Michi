import { useEffect } from 'react';
import { AnimatePresence } from 'motion/react';
import type { AgentCapabilities, AgentModelInfo, AgentProviderInfo, AgentReasoning, AgentStatus, SessionMode } from '../../services/api';
import type { ResolvedNodeBinding } from '../../state/nodeBindingResolution';
import ContextMenu, { menuOpenKey, type MenuSection } from '../ContextMenu';
import type { PaneMenuAnchor } from './PaneComposerToolbarLeft';
import { ComposerModelPicker, type ComposerUltracode } from './ComposerModelPicker';
import { CheckIcon } from './icons';

interface PaneAgentMenusProps {
  agentMenu: PaneMenuAnchor | null;
  modelMenu: PaneMenuAnchor | null;
  disabled?: boolean;
  availableModes: readonly SessionMode[];
  agentModesLoading?: boolean;
  agentModesError?: string | null;
  onRetryAgentModes?: () => void;
  currentModeId?: string;
  agentStatus: AgentStatus | null;
  resolvedBinding: ResolvedNodeBinding;
  catalogCapabilities: AgentCapabilities | null;
  providerModels: readonly AgentModelInfo[];
  providers?: readonly AgentProviderInfo[];
  modelsLoading: boolean;
  modelsWaiting?: boolean;
  modelsError: string | null;
  onSwitchAgent: (modeId: string) => void;
  onSwitchRuntime: (runtimeId: string) => void | Promise<void>;
  onSaveProvider?: (providerId: string) => void | Promise<void>;
  onSaveModel: (modelId: string) => void | Promise<void>;
  onRetryModels: () => void;
  onSaveReasoning: (reasoning: AgentReasoning) => void | Promise<void>;
  /** The chat's Ultracode switch; omitted where a chat cannot have one. */
  ultracode?: ComposerUltracode;
  onSaveUltracode?: (enabled: boolean) => void | Promise<void>;
  /** The chat's speed tier (null: standard); omitted where a chat cannot have one. */
  serviceTier?: string | null;
  onSaveServiceTier?: (serviceTier: string | null) => void | Promise<void>;
  onCloseAgentMenu: () => void;
  onCloseModelMenu: () => void;
  primaryAgents?: readonly PrimaryAgentMenuOption[];
  selectedPrimaryAgentId?: string;
  primaryAgentsLoading?: boolean;
  primaryAgentsError?: string | null;
  onSelectPrimaryAgent?: (id: string) => void;
  onSelectDefaultAgent?: () => void;
  /** The mode ACP assigns to a fresh session. Null when unavailable. */
  defaultModeId?: string | null;
  /** Whether the chat's own runtime lists modes (the retry row); absent follows the default runtime's. */
  modesSupported?: boolean;
  /** Current runtime id — used to derive the mode section header label. */
  runtimeId?: string;
}

export interface PrimaryAgentMenuOption {
  id: string;
  name: string;
  scope: 'global' | 'workspace';
  runtimeSummary: string;
}

export function PaneAgentMenus({
  agentMenu,
  modelMenu,
  disabled = false,
  availableModes,
  agentModesLoading = false,
  agentModesError = null,
  onRetryAgentModes,
  currentModeId,
  agentStatus,
  modesSupported = agentStatus?.capabilities.modes,
  resolvedBinding,
  catalogCapabilities,
  providerModels,
  providers = [],
  modelsLoading,
  modelsWaiting = false,
  modelsError,
  onSwitchAgent,
  onSwitchRuntime,
  onSaveProvider,
  onSaveModel,
  onRetryModels,
  onSaveReasoning,
  ultracode,
  onSaveUltracode,
  serviceTier,
  onSaveServiceTier,
  onCloseAgentMenu,
  onCloseModelMenu,
  primaryAgents = [],
  selectedPrimaryAgentId,
  primaryAgentsLoading = false,
  primaryAgentsError = null,
  onSelectPrimaryAgent,
  onSelectDefaultAgent,
  defaultModeId,
  runtimeId,
}: PaneAgentMenusProps) {
  useEffect(() => {
    if (disabled && modelMenu) onCloseModelMenu();
  }, [disabled, modelMenu, onCloseModelMenu]);

  const runtimeLabel = runtimeId === 'kiro'
    ? 'Kiro'
    : agentStatus?.label ?? runtimeId ?? 'Runtime';
  const resolvedDefaultName = defaultModeId
    ? availableModes.find((mode) => mode.id === defaultModeId)?.name
    : undefined;
  const defaultAgentLabel = resolvedDefaultName ?? `${runtimeLabel} Default Agent`;
  const followsRuntimeDefault = !selectedPrimaryAgentId && !currentModeId;

  const primarySections: MenuSection[] = onSelectPrimaryAgent && onSelectDefaultAgent
    ? [
        {
          items: [{
            id: 'primary-default',
            label: defaultAgentLabel,
            glyph: followsRuntimeDefault ? <CheckIcon size="sm" /> : undefined,
            sublabel: `${runtimeLabel} default agent · follows runtime and model controls`,
            run: onSelectDefaultAgent,
          }],
        },
        ...(['workspace', 'global'] as const).map((scope) => ({
          label: scope === 'workspace' ? 'Workspace Agents' : 'Global Agents',
          items: primaryAgents.filter((agent) => agent.scope === scope).map((agent) => ({
            id: `primary-${agent.id}`,
            label: agent.name,
            glyph: selectedPrimaryAgentId === agent.id ? <CheckIcon size="sm" /> : undefined,
            sublabel: agent.runtimeSummary,
            run: () => onSelectPrimaryAgent(agent.id),
          })),
        })).filter((section) => section.items.length > 0),
        ...(primaryAgentsLoading ? [{ items: [{ id: 'primary-loading', label: 'Loading Custom Agents…', disabled: true, run: () => {} }] }] : []),
        ...(primaryAgentsError ? [{ items: [{ id: 'primary-error', label: primaryAgentsError, disabled: true, run: () => {} }] }] : []),
      ]
    : [];

  // Section header: "Kiro Agents" when the runtime is Kiro, neutral wording otherwise.
  const modesSectionLabel = (() => {
    if (primarySections.length === 0) return undefined;
    if (runtimeId === 'kiro') return 'Kiro Agents';
    if (agentStatus?.label) return `${agentStatus.label} Agents`;
    return 'Built-in Agents';
  })();

  return (
    <>
      <AnimatePresence>{agentMenu && (
        <ContextMenu
          key={menuOpenKey(agentMenu)}
          x={agentMenu.x}
          y={agentMenu.y}
          anchorBottom={agentMenu.anchorBottom}
          preferBelow={agentMenu.preferBelow}
          trigger={agentMenu.trigger}
          menuKind="agents"
          searchable
          sections={[
            ...primarySections,
            {
              label: modesSectionLabel,
              items: [
                ...availableModes.map((m) => ({
                  id: m.id,
                  label: m.name,
                  glyph: currentModeId === m.id ? <CheckIcon size="sm" /> : undefined,
                  sublabel: m.description || undefined,
                  run: () => {
                    if (m.id !== currentModeId) onSwitchAgent(m.id);
                  },
                })),
                ...(agentModesError ? [{ id: 'agent-error', label: agentModesError, disabled: true, run: () => {} }] : []),
                ...(onRetryAgentModes && (agentModesError || (!agentModesLoading && availableModes.length === 0 && modesSupported))
                  ? [{ id: 'agent-retry', label: 'Retry loading agents', run: onRetryAgentModes }] : []),
                ...(availableModes.length === 0 && !agentModesError ? [{
                  id: 'agent-status', label: agentModesLoading ? 'Loading agents…' : 'No agents available', disabled: true, run: () => {},
                }] : []),
              ],
            },
          ]}
          onClose={onCloseAgentMenu}
        />
      )}</AnimatePresence>

      <AnimatePresence>{modelMenu && !disabled && (
        <ComposerModelPicker
          key={menuOpenKey(modelMenu)}
          anchor={modelMenu}
          agentStatus={agentStatus}
          resolvedBinding={resolvedBinding}
          catalogCapabilities={catalogCapabilities}
          providerModels={providerModels}
          providers={providers}
          modelsLoading={modelsLoading}
          modelsWaiting={modelsWaiting}
          modelsError={modelsError}
          onSwitchRuntime={onSwitchRuntime}
          onSaveProvider={onSaveProvider}
          onSaveModel={onSaveModel}
          onRetryModels={onRetryModels}
          onSaveReasoning={onSaveReasoning}
          ultracode={ultracode}
          onSaveUltracode={onSaveUltracode}
          serviceTier={serviceTier}
          onSaveServiceTier={onSaveServiceTier}
          onClose={onCloseModelMenu}
        />
      )}</AnimatePresence>
    </>
  );
}
