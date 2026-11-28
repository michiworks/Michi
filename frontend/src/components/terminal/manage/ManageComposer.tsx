import { usePermissionPreferences } from '../../../hooks/usePermissionPreferences';
import { ComposerPermissionControl } from '../ComposerPermissionControl';
import { approveForMeRuntimeIds, chatPermissionChoiceForRuntime } from '../../../lib/chatPermissionModes';
import { chatPermissionChoiceParts } from 'michi-shared';
import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useChatStore } from '../../../state/chatStore';
import { isSystemWorkspace } from '../../../state/assistant/systemWorkspace';
import { appendComposerLine } from '../../../state/composerDraft';
import { receiveHomeDraft } from '../../../state/homeDraft';
import { useRuntimeLabel, useSkillCatalog } from '../../../state/skillCatalog';
import { buildSlashEntries, keepsSlashPick, type SlashPick } from '../../../state/slashEntries';
import { resetTemporaryChatDraft } from '../../../state/temporaryChatDraft';
import type { MentionEditorHandle } from '../../MentionEditor';
import LazyMentionEditor from '../../LazyMentionEditor';
import type { MentionRecord } from '../../../lib/mentions';
import { expandMentions } from '../../../lib/mentions';
import { draftToDoc } from '../../mentionDoc';
import { collectCrossTreeGroups } from '../../crossTreeMentions';
import { useMentionCandidates } from '../../mentionCandidates';
import { getElectron } from '../../../lib/electronBridge';
import {
  copyWorkspaceFile,
  saveAgentOptions,
  bindPendingPrimaryAgent,
  fetchAgentStatusAfterFirstPaint,
  listPrimaryAgentDefinitions,
  type PrimaryAgentDefinitionOption,
  type AgentReasoning,
  type AgentStatus,
} from '../../../services/api';
import { useRuntimeCatalog, useWarmRuntimeCatalogs } from '../../../hooks/useRuntimeCatalog';
import { filterAvailableRuntimes } from '../../../lib/runtimeVisibility';
import { resolveNodeBinding, type PendingNodeBindingOverride } from '../../../state/nodeBindingResolution';
import { appendAttachmentsSentinel } from '../../../lib/composerAttachments';
import { toast } from 'sonner';
import { ComposerShell } from '../ComposerShell';
import './ManageComposer.css';
import { PaneComposerToolbarLeft, type PaneMenuAnchor } from '../PaneComposerToolbarLeft';
import { ComposerModelTrigger } from '../ComposerModelTrigger';
import { resolveComposerModel, resolveComposerReasoning } from '../composerReasoning';
import { PaneAgentMenus } from '../PaneAgentMenus';
import { PaneComposerActions } from '../PaneComposerActions';
import {
  activeBackendApiBase,
  backendConnectionIdForWorkspace,
  LOCAL_BACKEND_CONNECTION_ID,
  workspaceBackendApiBase,
} from '../../../config/backendConnections';
import {
  clearComposerAgentSelections,
  readComposerModeSelection,
  readComposerPrimaryAgentSelection,
  writeComposerModeSelection,
  writeComposerPrimaryAgentSelection,
} from './composerAgentSelection';
import UploadProgressBar from '../../UploadProgressBar';
import { PendingAttachmentRow, type PanePendingAttachment } from '../PaneComposerPreBlocks';
import { useComposerAttachments } from '../useComposerAttachments';
import { isFileDrag, useFileDropZone } from '../useFileDropZone';
import { focusIsTaken } from '../escapeLayers';

type ComposerDraft = { value: string; mentions: MentionRecord[]; slash?: SlashPick & { workspaceId: string } };

// In-memory draft survives unmount within a session, but successful sends
// reset it. Cleared on full reload.
const composerDrafts = new Map<string, ComposerDraft>();
const draftPermissionModes = new Map<string, import('michi-shared').ChatPermissionChoice>();
// Pre-picked agent, sticky across unmounts and app restarts. The session
// copy keeps the pick while agent status is still loading; once the runtime
// is known the pick is also stored per Backend + runtime (see
// composerAgentSelection.ts) so the next launch starts from it. A stale id is
// dropped at render time once the mode list is known.
type StickyModePick = { backendConnectionId: string; runtimeId: string | undefined; modeId: string | undefined };
let manageStickyModePick: StickyModePick | undefined;
const manageStickyPrimaryAgent = new Map<string, PrimaryAgentDefinitionOption>();
// The Home thread's Ultracode choice until it is sent; like the draft, it
// survives unmount within a session and a send resets it.
let homeDraftUltracode = false;
const homeDraftServiceTiers = new Map<string, string | null>();

/** @testonly */
export function __resetManageComposerSessionStateForTests(options: { keepPersisted?: boolean } = {}) {
  composerDrafts.clear();
  draftPermissionModes.clear();
  homeDraftUltracode = false;
  homeDraftServiceTiers.clear();
  manageStickyModePick = undefined;
  manageStickyPrimaryAgent.clear();
  if (!options.keepPersisted) clearComposerAgentSelections();
}

/**
 * Mode pick for this Backend/runtime: the session copy when it applies
 * (including one made before the runtime was known), else the stored pick.
 */
function stickyModeFor(backendConnectionId: string, runtimeId: string | undefined): string | undefined {
  const session = manageStickyModePick;
  if (session && session.backendConnectionId === backendConnectionId
    && (session.runtimeId === undefined || session.runtimeId === runtimeId)) {
    return session.modeId;
  }
  return readComposerModeSelection(backendConnectionId, runtimeId);
}

function rememberModePick(backendConnectionId: string, runtimeId: string | undefined, modeId: string | undefined) {
  manageStickyModePick = { backendConnectionId, runtimeId, modeId };
  writeComposerModeSelection(backendConnectionId, runtimeId, modeId);
}

interface Props {
  /** Create a follow-up from this digest instead of a new root thread. */
  parentNodeId?: string;
  /** Fixed workspace target. Omit on Home where the user picks via the chip. */
  workspaceId?: string;
  /** Display name for fixed-workspace mode. Falls back to active project name. */
  workspaceName?: string;
  /**
   * Extra toolbar content rendered before the standard left toolbar (e.g.
   * workspace picker chip). Below `trayBelow` it leads the tray instead.
   */
  toolbarLeftPrefix?: React.ReactNode;
  /**
   * Toolbar width (border box, px) below which the toolbar keeps one row and
   * `toolbarLeftPrefix` and the model chip move to a tray under the
   * composer. Without it they always stay in the toolbar.
   */
  trayBelow?: number;
  /**
   * Show the agent (⎇) chip so the user can pre-pick an agent before the
   * thread exists. The pick is applied to the new thread's session on send.
   * Off by default — entry points that create a conversation on submit
   * (Home or digest follow-ups) can enable it.
   */
  enableAgentSelect?: boolean;
  /**
   * Toolbar widths (border box, px) below which the toolbar compacts the way
   * a pane composer's does: the agent, permission and model chips drop their
   * text (the model chip keeps its name and drops the effort), then the agent
   * chip is hidden. They depend on the caller's chip scale and extra chips,
   * so there is no default; without them the toolbar never compacts.
   */
  toolbarCompaction?: { glyphsBelow: number; hideAgentBelow: number };
  /**
   * Home's temporary-chat switch is on: the new thread starts as a temporary
   * chat (memory off), its composer is dashed, and the send turns the switch
   * off. Ignored for a digest follow-up.
   */
  temporary?: boolean;
  onSubmitted: () => void;
}

/** Puts text in the composer for the user to edit and send; nothing here sends. */
export interface ManageComposerHandle {
  /**
   * Adds `text` to the draft: alone in an empty composer, otherwise on a new
   * line after what is there. Focuses the composer with the caret at the end.
   */
  insert: (text: string) => void;
  /** Types `@` at the end of the draft, which opens the mention picker. */
  startMention: () => void;
}

type ToolbarTier = 0 | 1 | 2;
interface ToolbarLayout { tier: ToolbarTier; tray: boolean }
const FULL_TOOLBAR: ToolbarLayout = { tier: 0, tray: false };

/** Pick the toolbar tier, and whether the tray is used, from the toolbar's
 *  measured width, following it as the window (or the page zoom) changes.
 *  Moving chips into the tray leaves the toolbar's width unchanged. Measured
 *  before paint, so a phone never shows the full toolbar first. */
function useToolbarLayout(
  toolbarRef: React.RefObject<HTMLDivElement | null>,
  compaction: Props['toolbarCompaction'],
  trayBelow: number | undefined,
): ToolbarLayout {
  const [layout, setLayout] = useState<ToolbarLayout>(FULL_TOOLBAR);
  const glyphsBelow = compaction?.glyphsBelow;
  const hideAgentBelow = compaction?.hideAgentBelow;
  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if ((glyphsBelow === undefined || hideAgentBelow === undefined) && trayBelow === undefined) {
      setLayout(FULL_TOOLBAR);
      return;
    }
    if (!el || typeof ResizeObserver === 'undefined') return;
    const apply = (width: number) => {
      const tier: ToolbarTier = glyphsBelow === undefined || hideAgentBelow === undefined ? 0
        : width < hideAgentBelow ? 2 : width < glyphsBelow ? 1 : 0;
      const tray = trayBelow !== undefined && width < trayBelow;
      setLayout((prev) => (prev.tier === tier && prev.tray === tray ? prev : { tier, tray }));
    };
    apply(el.offsetWidth);
    const observer = new ResizeObserver((entries) => {
      apply(entries[0]?.borderBoxSize?.[0]?.inlineSize ?? el.offsetWidth);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [toolbarRef, glyphsBelow, hideAgentBelow, trayBelow]);
  return layout;
}

const ManageComposer = React.forwardRef<ManageComposerHandle, Props>(function ManageComposer(props, ref) {
  const scope = props.parentNodeId ? `${props.workspaceId ?? ''}:${props.parentNodeId}` : '__manage__';
  return <ScopedManageComposer key={scope} {...props} handleRef={ref} />;
});
export default ManageComposer;

function ScopedManageComposer({
  parentNodeId,
  workspaceId: fixedWorkspaceId,
  toolbarLeftPrefix,
  trayBelow,
  enableAgentSelect = false,
  toolbarCompaction,
  temporary: temporaryProp = false,
  onSubmitted,
  handleRef,
}: Props & { handleRef: React.ForwardedRef<ManageComposerHandle> }) {
  const temporary = temporaryProp && !parentNodeId;
  const toolbarRef = useRef<HTMLDivElement>(null);
  const { tier: toolbarTier, tray } = useToolbarLayout(toolbarRef, toolbarCompaction, trayBelow);
  const {
    activeProject,
    selectProject,
    createThread,
    createChildChat,
    sendMessage,
    setChatUltracode,
    setChatServiceTier,
    agentStatus,
    refreshAgentStatus,
    availableModes,
    defaultModeId,
    agentModesLoading,
    agentModesError,
    retryAgentModes,
    projects,
  } = useChatStore();

  const workspaceId = fixedWorkspaceId ?? activeProject?.id ?? '';
  const permissionPreferences = usePermissionPreferences(workspaceBackendApiBase(workspaceId));
  const project = projects.find((p) => p.id === workspaceId);
  const usesActiveBackend = workspaceBackendApiBase(workspaceId) === activeBackendApiBase();
  const customAgentsEnabled = agentStatus?.customAgentsEnabled === true;

  const draftKey = parentNodeId ? `${workspaceId}:${parentNodeId}` : '__manage__';
  const [draft, setDraftState] = useState<ComposerDraft>(
    () => composerDrafts.get(draftKey) ?? { value: '', mentions: [] },
  );
  const draftRef = useRef<ComposerDraft>(draft);
  const storeDraft = useCallback(
    (next: ComposerDraft) => {
      draftRef.current = next;
      composerDrafts.set(draftKey, next);
      setDraftState(next);
    },
    [draftKey],
  );
  const setDraft = useCallback(({ value, mentions }: ComposerDraft) => {
    const slash = draftRef.current.slash;
    storeDraft({ value, mentions, ...(slash && keepsSlashPick(value, slash.entry.name) ? { slash } : {}) });
  }, [storeDraft]);
  const inputRef = useRef<MentionEditorHandle>(null);
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);

  const [agentMenu, setAgentMenu] = useState<PaneMenuAnchor | null>(null);
  const [modelMenu, setModelMenu] = useState<PaneMenuAnchor | null>(null);
  const permissionDraftKey = `${workspaceId}:${parentNodeId ?? '__new__'}`;
  const [, setPermissionModeRevision] = useState(0);
  const permissionMode = draftPermissionModes.get(permissionDraftKey) ?? 'ask';
  const setPermissionMode = (mode: import('michi-shared').ChatPermissionChoice) => {
    draftPermissionModes.set(permissionDraftKey, mode);
    setPermissionModeRevision((revision) => revision + 1);
  };
  // Pre-session agent pick. Only meaningful when enableAgentSelect is on; the
  // chosen mode is stamped onto the new thread in submit() and applied to its
  // session at ensure-session time so the first message runs under it. Mode
  // ids belong to the catalog of the active Backend's runtime (the same
  // source as availableModes), so the pick is remembered per Backend + runtime.
  const modeBackendConnectionId = activeProject?.backendConnectionId || LOCAL_BACKEND_CONNECTION_ID;
  const modeRuntimeId = agentStatus?.runtime;
  const [, setModePickRevision] = useState(0);
  const pendingModeId = stickyModeFor(modeBackendConnectionId, modeRuntimeId);
  const setPendingModeId = useCallback((id: string | undefined) => {
    rememberModePick(modeBackendConnectionId, modeRuntimeId, id);
    setModePickRevision((revision) => revision + 1);
  }, [modeBackendConnectionId, modeRuntimeId]);
  const [primaryAgents, setPrimaryAgents] = useState<PrimaryAgentDefinitionOption[]>([]);
  const [primaryAgentsLoading, setPrimaryAgentsLoading] = useState(false);
  const [primaryAgentsError, setPrimaryAgentsError] = useState<string | null>(null);
  const [pendingPrimaryAgent, setPendingPrimaryAgentState] = useState<PrimaryAgentDefinitionOption | undefined>(
    () => workspaceId ? manageStickyPrimaryAgent.get(workspaceId) : undefined,
  );
  const setPendingPrimaryAgent = useCallback((agent: PrimaryAgentDefinitionOption | undefined) => {
    if (workspaceId) {
      if (agent) manageStickyPrimaryAgent.set(workspaceId, agent);
      else manageStickyPrimaryAgent.delete(workspaceId);
      writeComposerPrimaryAgentSelection(workspaceId, agent
        ? { backendConnectionId: agent.backendConnectionId, definitionId: agent.definition.id }
        : undefined);
    }
    setPendingPrimaryAgentState(agent);
  }, [workspaceId]);
  // Ultracode is the new chat's, which Home does not have yet: the switch
  // holds the choice and submit() saves it to the chat before its first
  // message. Only an ordinary Home thread runs it, not a custom agent; the
  // picker offers it only where the runtime has it (capabilities.ultracode).
  const [ultracodeDraft, setUltracodeDraftState] = useState(() => homeDraftUltracode);
  const setUltracodeDraft = (enabled: boolean) => {
    homeDraftUltracode = enabled;
    setUltracodeDraftState(enabled);
  };
  const ultracode = !parentNodeId && !pendingPrimaryAgent ? { enabled: ultracodeDraft } : undefined;
  // An absent draft follows the backend preference. An explicit null requests standard speed.
  const speedBackend = backendConnectionIdForWorkspace(workspaceId);
  const defaultServiceTier = usesActiveBackend ? agentStatus?.defaultServiceTier ?? null : null;
  const serviceTierDraft = homeDraftServiceTiers.get(speedBackend);
  const [, setSpeedRevision] = useState(0);
  const setServiceTierDraft = (tier: string | null | undefined) => {
    if (tier === undefined) homeDraftServiceTiers.delete(speedBackend);
    else homeDraftServiceTiers.set(speedBackend, tier);
    setSpeedRevision((revision) => revision + 1);
  };
  const homeSpeed = serviceTierDraft === undefined ? defaultServiceTier : serviceTierDraft;
  const serviceTier = !parentNodeId && !pendingPrimaryAgent ? homeSpeed : undefined;

  useEffect(() => {
    setPendingPrimaryAgentState(workspaceId ? manageStickyPrimaryAgent.get(workspaceId) : undefined);
    if (!enableAgentSelect || !workspaceId || (usesActiveBackend && !customAgentsEnabled)) {
      setPrimaryAgents([]);
      setPrimaryAgentsLoading(false);
      setPrimaryAgentsError(null);
      return;
    }
    const controller = new AbortController();
    setPrimaryAgentsLoading(true);
    setPrimaryAgentsError(null);
    const load = async () => {
      if (!usesActiveBackend) {
        const status = await fetchAgentStatusAfterFirstPaint(backendConnectionIdForWorkspace(workspaceId), controller.signal);
        if (!status.customAgentsEnabled) return [];
      }
      return listPrimaryAgentDefinitions(workspaceId, controller.signal);
    };
    void load()
      .then((definitions) => {
        if (controller.signal.aborted) return;
        setPrimaryAgents(definitions);
        // The session copy wins; after a restart only the stored ids remain,
        // and they are restored only if that Definition is listed again.
        const sticky = manageStickyPrimaryAgent.get(workspaceId);
        const wanted = sticky
          ? { backendConnectionId: sticky.backendConnectionId, definitionId: sticky.definition.id }
          : readComposerPrimaryAgentSelection(workspaceId);
        if (!wanted) return;
        const match = definitions.find((candidate) =>
          candidate.definition.id === wanted.definitionId && candidate.backendConnectionId === wanted.backendConnectionId);
        if (match) {
          manageStickyPrimaryAgent.set(workspaceId, match);
          setPendingPrimaryAgentState(match);
        } else {
          manageStickyPrimaryAgent.delete(workspaceId);
          writeComposerPrimaryAgentSelection(workspaceId, undefined);
          setPendingPrimaryAgentState(undefined);
        }
      })
      .catch((error) => {
        if ((error as Error).name !== 'AbortError') setPrimaryAgentsError((error as Error).message);
      })
      .finally(() => { if (!controller.signal.aborted) setPrimaryAgentsLoading(false); });
    return () => controller.abort();
  }, [enableAgentSelect, workspaceId, usesActiveBackend, customAgentsEnabled]);
  // The tray writes the model and its effort out, which takes the catalog's names and levels.
  const shouldLoadModels = (!!modelMenu || !!serviceTier || agentStatus?.runtime === 'claude' || tray) && !!(
    agentStatus?.capabilities.providerModels || agentStatus?.capabilities.models === true
  );
  const {
    models: providerModels,
    loading: modelsLoading,
    error: modelsError,
    retry: retryModels,
  } = useRuntimeCatalog({
    enabled: shouldLoadModels,
    pickerOpen: !!modelMenu,
    connectionId: backendConnectionIdForWorkspace(workspaceId),
    runtime: agentStatus?.runtime,
    provider: agentStatus?.provider,
    revalidateKey: !!modelMenu,
  });

  // ManageComposer creates new threads — use global agentStatus as the binding
  // (no node exists yet). resolveNodeBinding(null, agentStatus) returns source: 'global'.
  const manageResolvedBinding = resolveNodeBinding(null, agentStatus);
  // A runtime pick shows at once and saves behind it. Until agent status
  // reports that runtime, and its catalog has something to show, only the
  // picker and its trigger show the pick, from its own catalog read (warmed
  // while the menu was open); the permission, slash and mode logic keep the
  // status and catalog they have. A send waits for the save and sends what
  // the picker shows.
  const [picked, setPicked] = useState<{
    pick: number;
    override: PendingNodeBindingOverride & { runtime: string };
    /** The status shown when the save landed: the next one is the saved state, whichever runtime it names. */
    savedWith?: AgentStatus | null;
  } | null>(null);
  const runtimePicks = useRef(0);
  // The newest pick's save: true once it is saved.
  const runtimeSaves = useRef<Promise<boolean>>(Promise.resolve(true));
  const statusRef = useRef(agentStatus);
  statusRef.current = agentStatus;
  const statusCatalogEmpty = modelsLoading && providerModels.length === 0;
  // Dropped when status goes (another backend), or reports another runtime after the save.
  const holdsPick = !!picked && !!agentStatus && (picked.override.runtime === agentStatus.runtime
    ? statusCatalogEmpty : picked.savedWith === undefined || picked.savedWith === agentStatus);
  const switching = holdsPick ? picked.override : null;
  useEffect(() => {
    if (picked && !holdsPick) setPicked(null);
  }, [picked, holdsPick]);
  // What status reports for a runtime once it is the default (backend
  // resolveProvider, resolveModel, resolveReasoning), so neither the
  // catalog read nor the chip changes when status lands. An older backend
  // names only the provider memory, and Pi with none remembered picks one by
  // its keys, whose catalog then loads.
  const defaultsAfterSwitch = (runtime: string): PendingNodeBindingOverride & { runtime: string } => {
    const option = agentStatus?.availableRuntimes.find(({ id }) => id === runtime);
    return {
      runtime,
      provider: option?.defaultProvider ?? agentStatus?.providerByRuntime?.[runtime] ?? agentStatus?.provider,
      ...(option?.defaultModel !== undefined && { model: option.defaultModel }),
      ...(option?.defaultReasoning !== undefined && { reasoning: option.defaultReasoning }),
    };
  };
  const switchingCatalog = useRuntimeCatalog({
    enabled: !!switching,
    pickerOpen: false,
    connectionId: backendConnectionIdForWorkspace(workspaceId),
    runtime: switching?.runtime,
    provider: switching?.provider,
  });
  const picker = switching ? {
    binding: resolveNodeBinding(null, agentStatus, switching,
      switchingCatalog.providers.length > 0 ? switchingCatalog.providers : undefined),
    capabilities: switchingCatalog.capabilities,
    models: switchingCatalog.models,
    providers: switchingCatalog.providers,
    loading: switchingCatalog.loading,
    error: switchingCatalog.error,
    retry: switchingCatalog.retry,
  } : {
    binding: manageResolvedBinding, capabilities: null, models: providerModels, providers: agentStatus?.providers,
    loading: modelsLoading, error: modelsError, retry: retryModels,
  };
  useWarmRuntimeCatalogs({
    enabled: !!modelMenu,
    connectionId: backendConnectionIdForWorkspace(workspaceId),
    targets: modelMenu ? filterAvailableRuntimes(agentStatus?.availableRuntimes ?? [])
      .filter(({ id }) => id !== picker.binding.runtime)
      .map(({ id }) => ({ runtime: id, provider: defaultsAfterSwitch(id).provider })) : [],
  });
  const switchRuntime = (runtimeId: string) => {
    const pick = ++runtimePicks.current;
    setPicked({ pick, override: defaultsAfterSwitch(runtimeId) });
    // In order, so the backend ends on the newest pick; only that one reloads
    // status, or takes the pick back and says why.
    const saved = runtimeSaves.current
      .then(() => saveAgentOptions({ runtime: runtimeId }))
      .then((result) => { if (!result.ok) throw new Error(result.error); });
    runtimeSaves.current = saved.then(() => true, () => false);
    void saved.then(
      () => {
        if (pick !== runtimePicks.current) return;
        setPicked((current) => current?.pick === pick ? { ...current, savedWith: statusRef.current } : current);
        refreshAgentStatus();
      },
      (error: unknown) => {
        if (pick !== runtimePicks.current) return;
        setPicked((current) => current?.pick === pick ? null : current);
        refreshAgentStatus();
        toast.error('Could not switch runtime', { description: (error as Error).message });
      });
  };
  const slashRuntimeId = pendingPrimaryAgent?.definition.runtimeProfile.runtimeId ?? agentStatus?.runtime;
  const skillWorkspaceId = project && !isSystemWorkspace(project) ? workspaceId : undefined;
  const { catalog, load: loadSlashCatalog } = useSkillCatalog(skillWorkspaceId, slashRuntimeId, draft.value.startsWith('/'));
  const slashRuntimeLabel = useRuntimeLabel(skillWorkspaceId, slashRuntimeId);
  // A new thread can run a skill on its first turn. Pane actions such as /branch need an existing thread.
  const slashEntries = useMemo(() => buildSlashEntries({ catalog, runtimeId: slashRuntimeId, runtimeLabel: slashRuntimeLabel })
    .filter((entry) => entry.source === 'skill'), [catalog, slashRuntimeId, slashRuntimeLabel]);
  // Provider, model and effort picks are the global defaults of the runtime
  // this picker shows. The backend refuses them if its active runtime has
  // changed since; reload status either way so the picker shows what is saved.
  // A runtime pick still saving lands first.
  const saveHomeDefault = async (patch: { provider?: string; model?: string; reasoning?: AgentReasoning }) => {
    await runtimeSaves.current;
    const result = await saveAgentOptions({ ...patch, expectedRuntime: switching?.runtime ?? agentStatus?.runtime });
    refreshAgentStatus();
    if (!result.ok) throw new Error(result.error);
  };
  const permissionRuntime = pendingPrimaryAgent?.definition.runtimeProfile.runtimeId ?? manageResolvedBinding.runtime;
  const approveRuntimeIds = approveForMeRuntimeIds(agentStatus);
  const effectivePermissionMode = chatPermissionChoiceForRuntime(permissionMode, permissionRuntime, approveRuntimeIds.includes(permissionRuntime));
  // What the picker shows, which a send follows.
  const composerEffort = resolveComposerReasoning(picker.binding, agentStatus, picker.capabilities, picker.models, picker.providers);
  const shownCapabilities = picker.capabilities
    ?? (picker.binding.runtime === agentStatus?.runtime ? agentStatus.capabilities : null);

  const {
    pending: pendingAttachments,
    setPending: setPendingAttachments,
    removePending: removePendingAttachment,
    uploadProgress,
    attachFiles,
    handlePaste,
    pickFiles: onPickFile,
    resolveCwd: resolveAttachCwd,
  } = useComposerAttachments(project);
  // Stops propagation so WorkspaceManage's own drop zone (artifact import)
  // does not also take a file dropped on this composer.
  const {
    visible: dragHover,
    onDragEnter: handleDragEnter,
    onDragOver: handleDragOver,
    onDragLeave: handleDragLeave,
    endDrag,
  } = useFileDropZone({ stopPropagation: true });

  useEffect(() => {
    if (focusIsTaken(toolbarRef.current)) return;
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  const insertMentionTrigger = useCallback(() => inputRef.current?.startMention(), []);

  const insert = useCallback((text: string) => {
    const editor = inputRef.current?.editor;
    const live = editor && !editor.isDestroyed ? editor : null;
    if (text.trim()) {
      const next = appendComposerLine(draftRef.current, text);
      // Through the editor, so its change path updates the draft and the
      // caret can be placed after the new text at once.
      if (live) live.commands.setContent(draftToDoc(next.value, next.mentions));
      else setDraft(next);
    }
    if (live) live.commands.focus('end');
    else inputRef.current?.focus();
  }, [setDraft]);

  useImperativeHandle(handleRef, () => ({
    insert,
    startMention: () => inputRef.current?.startMention('end'),
  }), [insert]);

  // The new-thread composer also takes words sent from elsewhere (the
  // palette's "New thread: …"), as a card's prompt arrives.
  useEffect(() => (draftKey === '__manage__' ? receiveHomeDraft(insert) : undefined), [draftKey, insert]);

  const openModelMenu = useCallback(
    (anchor: PaneMenuAnchor) => {
      setAgentMenu(null);
      setModelMenu((current) => current ? null : anchor);
    },
    [],
  );
  // Same toggle contract as the model trigger: a second press closes.
  const openAgentMenu = useCallback(
    (anchor: PaneMenuAnchor) => {
      setModelMenu(null);
      setAgentMenu((current) => current ? null : anchor);
    },
    [],
  );

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      endDrag();
      await attachFiles(Array.from(e.dataTransfer.files));
    },
    [attachFiles, endDrag],
  );

  // This composer outlives a workspace switch, so an attachment can still sit
  // in the workspace it was added in. Copy it into the workspace the thread
  // starts in: its agent reads it there, and its thumbnail is served from there.
  const isFromOtherWorkspace = (p: PanePendingAttachment) => !!p.workspaceId && p.workspaceId !== workspaceId;
  const copyAttachmentsHere = async (items: PanePendingAttachment[]): Promise<PanePendingAttachment[] | null> => {
    try {
      const cwd = await resolveAttachCwd();
      if (!cwd) throw new Error('No workspace folder');
      const copied = await Promise.all(items.map(async (p) => {
        if (!isFromOtherWorkspace(p)) return p;
        const result = await copyWorkspaceFile(workspaceId, cwd, p.absPath, { subdir: '.attachments' });
        const absPath = result.filePath.startsWith('/')
          ? result.filePath
          : `${cwd.replace(/\/$/, '')}/${result.filePath}`;
        return { ...p, absPath, relPath: result.filePath, workspaceId };
      }));
      // A failed send then retries with the copies.
      setPendingAttachments((current) => current.map((p) => copied.find((c) => c.id === p.id) ?? p));
      return copied;
    } catch (error) {
      toast.error(`Could not copy attachments into ${project?.name ?? 'this workspace'}`, {
        description: `${(error as Error).message}. Remove them and attach them again.`,
      });
      return null;
    }
  };

  const submit = async () => {
    if (submittingRef.current || uploadProgress) return;
    const submitDraft = draftRef.current;
    const raw = expandMentions(submitDraft.value, submitDraft.mentions).trim();
    if (!raw && pendingAttachments.length === 0) return;
    if (!workspaceId) return;

    submittingRef.current = true;
    setSubmitting(true);
    // A new thread runs on the saved default; a failed save has taken the pick back and said why.
    if (switching && !await runtimeSaves.current) {
      submittingRef.current = false;
      setSubmitting(false);
      return;
    }
    const attachments = pendingAttachments.some(isFromOtherWorkspace)
      ? await copyAttachmentsHere(pendingAttachments)
      : pendingAttachments;
    if (!attachments) {
      submittingRef.current = false;
      setSubmitting(false);
      return;
    }

    selectProject(workspaceId);
    const attachmentsForSend = attachments.map((p) => ({
      name: p.name,
      absPath: p.absPath,
      relPath: p.relPath,
    }));
    // Attachments stay scoped to the thread we're about to create (the agent
    // reads them via the [Attached files: …] sentinel). We intentionally do
    // NOT promote them to workspace artifacts: that registered each upload as a
    // workspace-level context row which the first-turn manifest then advertised
    // to every other conversation, so sibling threads kept reading unrelated
    // screenshots.

    const finalText = appendAttachmentsSentinel(raw, attachmentsForSend);
    const mentionsForMeta = submitDraft.mentions.length > 0
      ? submitDraft.mentions.map(m => ({ kind: m.kind, refId: m.refId, label: m.label }))
      : undefined;
    // A digest follow-up has a parent session. Make the visible selection
    // explicit so that session's runtime/model cannot override the chips.
    const bindingMeta = parentNodeId && !pendingPrimaryAgent && agentStatus ? {
      runtimeId: picker.binding.runtime,
      providerId: picker.binding.provider,
      modelId: picker.binding.model,
      reasoning: composerEffort.value ?? null,
    } : undefined;
    const slash = submitDraft.slash;
    const slashMeta = skillWorkspaceId && slashRuntimeId && raw.startsWith('/') ? {
      slashRuntimeId,
      ...(slash?.workspaceId === workspaceId && slash.runtimeId === slashRuntimeId ? { slash } : {}),
    } : undefined;
    const meta =
      attachmentsForSend.length > 0 || mentionsForMeta || bindingMeta || slashMeta
        ? {
            ...bindingMeta,
            ...slashMeta,
            ...(attachmentsForSend.length > 0 ? { attachments: attachmentsForSend.map((a) => ({ ...a })) } : {}),
            displayText: raw,
            mentions: mentionsForMeta,
          }
        : undefined;
    try {
      const permissionParts = chatPermissionChoiceParts(effectivePermissionMode);
      const overrides = permissionPreferences.global || effectivePermissionMode === 'ask' ? {}
        : { permissionMode: permissionParts.mode, ...(permissionParts.approveForMe ? { approveForMe: true } : {}) };
      const permissionMeta = Object.keys(overrides).length ? { ...meta, ...overrides } : meta;
      const modeId = pendingPrimaryAgent ? undefined : currentModeId;
      const primaryAgent = pendingPrimaryAgent ? {
        backendConnectionId: pendingPrimaryAgent.backendConnectionId,
        definitionId: pendingPrimaryAgent.definition.id,
      } : undefined;
      if (parentNodeId) {
        await createChildChat(parentNodeId, finalText, permissionMeta, { modeId, primaryAgent });
      } else {
        // A temporary chat is marked at once, so the pane opens with its marks.
        const nodeId = await (temporary ? createThread(modeId, { temporary: true }) : createThread(modeId));
        if (!nodeId) return;
        if (primaryAgent) {
          bindPendingPrimaryAgent(nodeId, { workspaceId, ...primaryAgent });
        }
        // Saved before the first message, whose spawn reads it. Not sent
        // when the runtime changed since the switch was turned on.
        if (ultracode?.enabled && shownCapabilities?.ultracode === true) {
          try {
            await setChatUltracode(nodeId, true);
          } catch (error) {
            toast.error('Could not turn on Ultracode', {
              description: `${(error as Error).message}. The chat starts without it; its model picker can turn it on.`,
            });
          }
        }
        // A model/runtime switch can leave a draft tier it no longer offers.
        const tier = resolveComposerModel(picker.binding, agentStatus, picker.models, picker.providers)
          ?.serviceTiers?.find((entry) => entry.id === serviceTier);
        if (serviceTierDraft !== undefined && serviceTier !== undefined && serviceTier !== defaultServiceTier
          && (serviceTier === null || tier)) {
          try {
            await setChatServiceTier(nodeId, serviceTier);
          } catch (error) {
            toast.error(tier ? `Could not turn on ${tier.name}` : 'Could not switch to standard speed', {
              description: `${(error as Error).message}. The chat keeps its saved speed. You can change it in the model picker.`,
            });
          }
        }
        // Its first session is created as a temporary chat (ensure-session).
        sendMessage(nodeId, finalText, temporary ? { ...permissionMeta, temporary: true } : permissionMeta);
      }
      setDraft({ value: '', mentions: [] });
      setPermissionMode('ask');
      // The switch was for this chat only.
      if (temporary) resetTemporaryChatDraft();
      setUltracodeDraft(false);
      if (serviceTier !== undefined && serviceTierDraft !== undefined) setServiceTierDraft(undefined);
      setPendingAttachments([]);
      onSubmitted();
    } catch (error) {
      toast.error(parentNodeId ? 'Could not start digest follow-up' : 'Could not start thread', {
        description: (error as Error).message,
      });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  // No active thread here. When agent pre-selection is enabled, the chip
  // reflects the user's pending pick (applied to the new thread on send);
  // otherwise it stays unset so the chip reads "agent" rather than asserting
  // a selection that has no target. A sticky pick that no longer exists in the
  // loaded mode list is dropped so the chip never shows a dangling raw id.
  const selectedModeId = enableAgentSelect ? pendingModeId : undefined;
  const currentModeId =
    selectedModeId && availableModes.length > 0 && !availableModes.some((m) => m.id === selectedModeId)
      ? undefined
      : selectedModeId;
  const currentMode = currentModeId
    ? availableModes.find((m) => m.id === currentModeId)
    : undefined;
  const defaultMode = defaultModeId
    ? availableModes.find((mode) => mode.id === defaultModeId)
    : undefined;
  const selectedAgentLabel = pendingPrimaryAgent?.definition.name;
  const displayedMode = selectedAgentLabel
    ? { id: pendingPrimaryAgent!.definition.id, name: selectedAgentLabel }
    : currentMode ?? defaultMode;
  const displayedModeId = selectedAgentLabel
    ? pendingPrimaryAgent!.definition.id
    : currentModeId ?? defaultMode?.id;

  const canAttach = !!getElectron()?.chooseFiles || !!project;
  const sendDisabled =
    (!draft.value.trim() && pendingAttachments.length === 0) || !workspaceId || submitting || !!uploadProgress;

  // Same-tree mentions don't apply on the manage page (no active thread).
  // Pass the project's artifacts so @<contextName> still works.
  const artifacts = useMemo(() => project?.artifacts ?? [], [project?.artifacts]);

  // Every conversation in the target workspace is @-mentionable from here.
  // There is no "current thread" on Home or for a digest follow-up root, so
  // nothing is excluded and all nodes flow through the cross-tree path
  // (grouped by thread, most recently active thread first), built when the
  // menu opens (useMentionCandidates).
  const getMentionCandidates = useMentionCandidates((nodesMap) => ({
    sameTree: [], crossTree: project ? collectCrossTreeGroups(nodesMap, project, null) : [],
  }));

  // The toolbar shortens the chip as it narrows.
  const permissionControl = permissionPreferences.global ? null : (
    <ComposerPermissionControl apiBase={workspaceBackendApiBase(workspaceId)} mode={permissionMode}
      runtimeIds={[permissionRuntime]} approveForMeRuntimeIds={approveRuntimeIds} compact={toolbarTier > 0}
      disabled={submitting || permissionPreferences.loading} onChange={setPermissionMode} />
  );
  const modelTrigger = (
    <ComposerModelTrigger
      toolbarTier={toolbarTier}
      agentStatus={agentStatus}
      resolvedBinding={picker.binding}
      catalogCapabilities={picker.capabilities}
      providerModels={picker.models}
      providers={picker.providers}
      isStreaming={submitting}
      modelMenuOpen={!!modelMenu}
      onOpenModelMenu={openModelMenu}
      ultracode={ultracode}
      serviceTier={serviceTier}
      inTray={tray}
    />
  );

  return (
    <div style={{ marginBottom: parentNodeId ? 0 : 18, flexShrink: 0, minWidth: 0 }} data-composer-tray={tray || undefined}
      data-temporary-chat={temporary || undefined}>
      <ComposerShell
        position="static"
        toolbarRef={toolbarRef}
        dragHover={dragHover}
        // Never collapses on a phone: a new thread's workspace, permission and
        // model are chosen here, so they stay in view.
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={(e) => { void handleDrop(e); }}
        preBlocks={
          <>
            <UploadProgressBar progress={uploadProgress} />
            <PendingAttachmentRow items={pendingAttachments} workspaceId={workspaceId} onRemove={removePendingAttachment} />
          </>
        }
        input={
          <LazyMentionEditor
            ref={inputRef}
            value={draft.value}
            mentions={draft.mentions}
            onChange={setDraft}
            disabled={submitting}
            placeholder={temporary ? 'Ask in a temporary chat' : 'What would you like to explore?'}
            className="hide-sb"
            artifacts={artifacts}
            getMentionCandidates={getMentionCandidates}
            currentNodeId={parentNodeId ?? '__manage__'}
            slashEntries={slashEntries}
            onSlashOpen={loadSlashCatalog}
            onSlashPick={(entry) => storeDraft({ ...draftRef.current, slash: entry ? { entry, runtimeId: slashRuntimeId, workspaceId } : undefined })}
            onSubmit={() => submit()}
            onPaste={(e) => { void handlePaste(e as unknown as React.ClipboardEvent<HTMLTextAreaElement>); }}
          />
        }
        toolbarLeft={<div className="manage-composer-toolbar-left">
          {!tray && toolbarLeftPrefix}
          <PaneComposerToolbarLeft
            canAttach={canAttach}
            toolbarTier={toolbarTier}
            enableAgentChip={enableAgentSelect}
            currentMode={displayedMode}
            currentModeId={displayedModeId}
            availableModesCount={enableAgentSelect ? availableModes.length + primaryAgents.length + 1 : 0}
            agentStatus={agentStatus}
            onPickFile={() => void onPickFile()}
            onInsertMentionTrigger={insertMentionTrigger}
            onOpenAgentMenu={openAgentMenu}
            agentMenuOpen={!!agentMenu}
          />
        </div>}
        toolbarRight={
          <>
          {permissionControl}
          {!tray && modelTrigger}
          <PaneComposerActions
            draftHasText={false}
            sendMode="send"
            streaming={false}
            sendDisabled={sendDisabled}
            onBranch={() => { /* manage page has no thread to branch from */ }}
            onSend={submit}
            onStop={() => { /* never reached: streaming=false */ }}
            onRetry={() => { /* never reached: sendMode='send' */ }}
          />
          </>
        }
      />
      {tray && (
        // Where the new thread starts and which model answers it, both named
        // in full; the toolbar above keeps +, permissions and send.
        <div className="composer-tray">
          <div className="composer-tray__start">{toolbarLeftPrefix}</div>
          <div className="composer-tray__end">{modelTrigger}</div>
        </div>
      )}

      <PaneAgentMenus
        agentMenu={agentMenu}
        modelMenu={modelMenu}
        disabled={submitting}
        availableModes={availableModes}
        agentModesLoading={agentModesLoading}
        agentModesError={agentModesError}
        onRetryAgentModes={retryAgentModes}
        currentModeId={currentModeId}
        agentStatus={agentStatus}
        resolvedBinding={picker.binding}
        catalogCapabilities={picker.capabilities}
        providerModels={picker.models}
        providers={picker.providers}
        modelsLoading={picker.loading}
        modelsError={picker.error}
        defaultModeId={defaultModeId}
        runtimeId={agentStatus?.runtime}
        onSwitchAgent={(modeId) => {
          // No thread yet — record the pick locally. submit() stamps it onto
          // the new thread, which applies it to the session on send. When
          // enableAgentSelect is off the chip is hidden, so this never fires.
          setPendingModeId(modeId);
          setPendingPrimaryAgent(undefined);
          setAgentMenu(null);
        }}
        primaryAgents={primaryAgents.map(({ definition }) => ({
          id: definition.id,
          name: definition.name,
          scope: definition.scope,
          runtimeSummary: [definition.runtimeProfile.runtimeId, definition.runtimeProfile.providerId, definition.runtimeProfile.modelId].filter(Boolean).join(' · '),
        }))}
        selectedPrimaryAgentId={pendingPrimaryAgent?.definition.id}
        primaryAgentsLoading={primaryAgentsLoading}
        primaryAgentsError={primaryAgentsError}
        onSelectPrimaryAgent={(id) => {
          const selected = primaryAgents.find((agent) => agent.definition.id === id);
          if (!selected) return;
          setPendingPrimaryAgent(selected);
          setPendingModeId(undefined);
          setAgentMenu(null);
        }}
        onSelectDefaultAgent={() => {
          setPendingPrimaryAgent(undefined);
          setPendingModeId(undefined);
          setAgentMenu(null);
        }}
        onSwitchRuntime={switchRuntime}
        onSaveProvider={(provider) => saveHomeDefault({ provider })}
        onSaveModel={(model) => saveHomeDefault({ model })}
        onSaveReasoning={(reasoning) => saveHomeDefault({ reasoning: reasoning as AgentReasoning })}
        ultracode={ultracode}
        onSaveUltracode={ultracode ? setUltracodeDraft : undefined}
        serviceTier={serviceTier}
        onSaveServiceTier={serviceTier !== undefined ? setServiceTierDraft : undefined}
        onRetryModels={picker.retry}
        onCloseAgentMenu={() => setAgentMenu(null)}
        onCloseModelMenu={() => setModelMenu(null)}
      />
    </div>
  );
}
