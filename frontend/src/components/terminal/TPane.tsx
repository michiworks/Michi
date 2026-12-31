import { saveChatModelSelection } from '../../services/api/sessions';
import { CommandOutputQuoteContext } from '../CodeBlockRunContext';
import { sessionModeCatalog, sessionSnapshotModes } from '../../state/sessionModeCatalog';
import { runtimeCompactCommand, runtimeHarnessFor, runtimeModesSupported } from '../../state/runtimeOptions';
import { usePaneModeCatalog } from '../../hooks/usePaneModeCatalog';
import { insertCitation } from '../mentionEnter';
import { ChatCommandResult } from './ChatCommandResult';
import { effectiveChatPermissionChoice, usePermissionPreferences } from '../../hooks/usePermissionPreferences';
import { backendConnectionProvisional } from '../../config/backendConnectionState';
import { backendConnectionIdForWorkspace, LOCAL_BACKEND_CONNECTION_ID, projectConnectionId, workspaceBackendApiBase } from '../../config/backendConnections';
import { ComposerPermissionControl } from './ComposerPermissionControl';
import { TemporaryChatNote } from './TemporaryChat';
import { approveForMeRuntimeIds, declaredFullAccess } from '../../lib/chatPermissionModes';
import { mergeContextQuote } from '../../state/assistant/assistantContext';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { useStillLayer } from '../../motion/reducedMotion';
import { DUR, EASE } from '../../motion/tokens';
import { mergeSourcesOf, sameMergeSources } from '../../state/mergeSources';
import { useChatActions, useChatNode, useChatPanes, useChatProjects, useOptionalChatNodeReader, useStructuralSelector, shallowArrayEqual, chatLabel } from '../../state/chatStore';
import type { ChatNodeState, ArtifactEntry, ProjectEdge } from '../../state/chatStore';
import { useSendPreview, withSendPreview } from '../../state/sendPreview';
import { usePrefs } from '../../state/prefs';
import { messageDensity } from '../../state/density';
import { usePaneShellStyle } from '../../hooks/usePaneShellStyle';
import { stripBranchPrefix, parseFanoutCommand, shouldBranchOnSubmit } from '../nodes/chatNodeUtils';
import SelectionActions, { findMessageIdForRange } from '../SelectionActions';
import { DOCK_ROOM_VAR } from '../selectionDockRoom';
import type { MentionEditorHandle } from '../MentionEditor';
import LazyMentionEditor from '../LazyMentionEditor';
import { spaceBeforeMention } from '../mentionSpacing';
import type { MentionRecord } from '../mentions';
import { expandMentions } from '../mentions';
import { findTreeIdForNode } from '../../state/tree';
import { paneMentionCandidates, useMentionCandidates } from '../mentionCandidates';
import { ATTACHED_QUOTE_SOURCE, formatNewChatQuotedMessage, formatQuotedMessage, type AnyQuoteSource } from '../../lib/quoteFormat';
import { buildAnchorMap, type ChildAnchor } from '../../state/branchAnchors';
import { branchQuoteOrigin, quoteOriginEqual, type QuoteOrigin } from '../../state/quoteOrigins';
import { formatCommentsBlock, joinMessageParts } from '../../lib/commentFormat';
import { filePreviewKind } from '../../lib/filePreviewKind';
import { openUnpreviewableFile } from '../../services/openWorkspaceFile';
import { parseSourceLocation } from '../../state/paneItems';
import { getElectron } from '../../lib/electronBridge';
import { useComposerAttachments } from './useComposerAttachments';
import { registerPaneFileDropTarget } from './paneFileDropTargets';
import { isFileDrag, useFileDropZone } from './useFileDropZone';
import { openArtifact, showArtifactInDrawer } from './artifacts/artifactOpen';
import { backendHasUnifiedPages } from '../../state/unifiedPages';
import { toast } from 'sonner';
import { fetchAssistant, updateAssistantSettings, type AssistantSettingsPatch } from '../../services/api/assistant';
import { adoptCompanionAssistant, getCompanionAssistant } from '../../state/companion/companionStore';
import { appendAttachmentsSentinel } from '../../lib/composerAttachments';
import { checkRuntimeHealth } from '../../services/api';
import { artifactNameKey, companionPostRunId, shouldSteerInsteadOfQueue, type BlockAnswerSource } from 'michi-shared';
import { useRuntimeCatalog, useWarmRuntimeCatalogs } from '../../hooks/useRuntimeCatalog';
import { filterAvailableRuntimes } from '../../lib/runtimeVisibility';
import { firstBranchProfile, resolveNodeBinding, type PendingNodeBindingOverride } from '../../state/nodeBindingResolution';
import { useRuntimeLabel, useSkillCatalog } from '../../state/skillCatalog';
import { buildSlashEntries, keepsSlashPick, liveSlashCommands, pickedSlashEntry, resolveSlashRun, type SlashPick } from '../../state/slashEntries';
import type { CreateChildChatOptions, PendingComment, SendBindingMeta, UserSendMeta } from '../../state/chatTypes';
import { appendComposerLine, mergeComposerDraft, prependToDraft } from '../../state/composerDraft';
import { composeQueuedBatch } from '../../state/queueFlush';
import UploadProgressBar from '../UploadProgressBar';
import PermissionBanner from './PermissionBanner';
import { longestWaiting, useAgentRunPermission } from './agentRuns/AgentRunControls';
import { useWorkflowPermission } from './workflows/useWorkflowPermission';
import { permissionCopy, permissionTool } from './permissionCopy';
import { markAskAnsweredInChat } from './askAnsweredInChat';
import MergeBanner from './MergeBanner';
import PaneFind from './PaneFind';
import { FindQueryContext, usePaneFindFolds } from './findFolds';
import { ComposerShell, type ComposerShellHandle } from './ComposerShell';
import type { PaneComposerParts } from './paneComposer';
import { withoutProcess } from './bots/work/botReply';
import { isPhoneLayout, usePhoneLayout } from '../../hooks/usePhoneLayout';
import { closeCompanionPanel } from '../../state/companion/companionPanel';
import { navPageEvent } from '../../state/appEvents';
import { useDismissKeyboardOnDrag } from '../../hooks/useDismissKeyboardOnDrag';
import { modelDisplayLabel } from '../../lib/modelLabel';
import { PaneMessageList } from './PaneMessageList';
import { ToolPathRootsContext } from './AgentLineBlocks';
import { ReplyQuoteEditContext, type ReplyQuoteEdit } from './ReplyQuoteEdit';
import { ChatBlocksHostContext, type ChatBlocksHost } from './ChatBlocksView';
import { chatBlockFollowUps, sameChatBlockFollowUps } from './chatBlocks/chatBlockFollowUps';
import type { ChatBlockSend } from './chatBlocks/useChatBlockAnswer';
import { failedPlanStep, useMultiModelBranch } from './multiModelBranch';
import { TranscriptScrubber } from './TranscriptScrubber';
import { PaneComposerPreBlocks, queueSteer, type PanePendingAttachment } from './PaneComposerPreBlocks';
import { useDictationControls } from './composerDictation';
import { PaneComposerActions, type PaneComposerSendMode } from './PaneComposerActions';
import { PaneComposerToolbarLeft, switchModelAnchor, type PaneMenuAnchor } from './PaneComposerToolbarLeft';
import { ATTACHMENT_BLOCK_SEND_TIP, composerAttachmentBlock, isImageAttachment } from './attachmentModelBlock';
import { ComposerModelTrigger } from './ComposerModelTrigger';
import { resolveComposerModel, resolveComposerReasoning } from './composerReasoning';
import { PaneAgentMenus } from './PaneAgentMenus';
import type { PaneCapabilities } from './paneCapabilities';
import { FileDropOverlay, PaneDropIndicator } from './PaneDragOverlays';
import { PaneReadingContext } from './PaneReadingContext';
import { animationEndCallbacks, sidebarAnimatingRef } from './sidebarAnimating';
import {
  COMPOSER_BOTTOM_INSET, COMPOSER_CLEARANCE, PANE_TOP_FADE, usePaneComposerScroll, usePaneFindHistory, usePaneFocusScroll, usePaneMessageJump,
  usePaneTailFollow, usePaneTranscriptScroll,
} from './usePaneTranscriptScroll';
import { claimSourceJump, requestMessageJump, useSourceJump } from '../../state/sourceNav/sourceNav';
import { useRunningClaudeWorkflow } from '../../state/workflowDomain';
import { focusIsTaken } from './escapeLayers';
import {
  noteAssistantContextSent,
  pendingAssistantContext,
  takeAssistantSends,
  useAssistantPendingSends,
} from '../../state/assistant/assistantComposer';
import { isSystemWorkspace } from '../../state/assistant/systemWorkspace';
import { assistantComposerBinding } from '../../state/assistant/assistantBinding';
import { useCompanionAssistantInfo } from '../../state/companion/companionStore';
import { noteCompanionPostReply } from '../../state/companion/companionReply';
import type { AssistantConversationSource } from '../../state/assistant/assistantSource';
import * as perf from '../../services/perf';
import { BranchIcon } from './icons';
import { focusPaneComposer } from './paneFocus';

/** Older pages (up to 50 messages each) a jump reads to reach its message before it asks. */
const JUMP_HISTORY_PAGES = 10;
const PANE_PERF_SLOW_COMMIT_MS = 16;
// Phone: the opaque strip under the card fades out this far above its top.
// Kept below COMPOSER_TAIL_GAP so content at rest at the end is never dimmed.
const COMPOSER_TOP_FADE = 24;
const EMPTY_CONTEXTS: ArtifactEntry[] = [];
const EMPTY_EDGES: readonly ProjectEdge[] = [];
const EMPTY_CONTEXT_NAMES: ReadonlySet<string> = new Set();
const NO_MESSAGES: ChatNodeState['messages'] = [];

function anchorEqual(a: ChildAnchor, b: ChildAnchor): boolean {
  return (
    a.childNodeId === b.childNodeId &&
    a.title === b.title &&
    a.automaticallyNamed === b.automaticallyNamed &&
    (a.messageCount ?? 0) === (b.messageCount ?? 0) &&
    a.createdAt === b.createdAt &&
    a.status === b.status &&
    (a.quotedText ?? '') === (b.quotedText ?? '') &&
    (a.question ?? '') === (b.question ?? '') &&
    (a.reply ?? '') === (b.reply ?? '')
  );
}

function branchQuoteEqual(
  a: { messageId: string; origin: QuoteOrigin } | null,
  b: { messageId: string; origin: QuoteOrigin } | null,
): boolean {
  return a === b || (!!a && !!b && a.messageId === b.messageId && quoteOriginEqual(a.origin, b.origin));
}

function anchorMapEqual(a: Map<string, ChildAnchor[]>, b: Map<string, ChildAnchor[]>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [messageId, prevAnchors] of a) {
    const nextAnchors = b.get(messageId);
    if (!nextAnchors || prevAnchors.length !== nextAnchors.length) return false;
    for (let i = 0; i < prevAnchors.length; i += 1) {
      if (!anchorEqual(prevAnchors[i], nextAnchors[i])) return false;
    }
  }
  return true;
}

type ComposerDraftState = { value: string; mentions: MentionRecord[] };

const EMPTY_COMPOSER_DRAFT: ComposerDraftState = { value: '', mentions: [] };

function messageRenderStats(node: ChatNodeState | undefined) {
  if (!node) return { messages: 0, chars: 0, codeFences: 0 };
  let chars = 0;
  let codeFences = 0;
  for (const m of node.messages) {
    chars += m.text?.length ?? 0;
    codeFences += (m.text?.match(/```/g)?.length ?? 0) / 2;
    for (const b of m.blocks ?? []) {
      if (b.kind !== 'answer' && b.kind !== 'thinking') continue;
      chars += b.rawText.length;
      codeFences += (b.rawText.match(/```/g)?.length ?? 0) / 2;
    }
  }
  return {
    messages: node.messages.length,
    chars,
    codeFences: Math.floor(codeFences),
  };
}

function TPane({ nodeId, contentMaxWidth, embedded = false, draftRequest = null, composerPreBlocks, composerFocusToken = 0, composerDisabled = false, spacesAssistant = false, assistantSource, readOnly = false, permissionControl = true, capabilities, transcriptHeader, composer }: {
  nodeId: string;
  contentMaxWidth?: number | null;
  /** Rendered outside the pane grid (the ⌘J assistant panel): clicks and
   *  drops must not open or focus the node as a pane in the current slot. */
  embedded?: boolean;
  /** Explicit user-authorized draft request; populates the composer without submitting. */
  draftRequest?: { id: number; text: string } | null;
  composerPreBlocks?: React.ReactNode | ((draftHasText: boolean) => React.ReactNode);
  composerFocusToken?: number;
  composerDisabled?: boolean;
  /** Spaces reuses the complete chat composer; its model picker updates the Meta agent settings. */
  spacesAssistant?: boolean;
  /**
   * Where this window's assistant conversation lives (the Scheduled window);
   * the global assistant store when absent (Spaces, the ⌘J panel).
   */
  assistantSource?: AssistantConversationSource;
  /**
   * A transcript to read, not continue (a Scheduled-only run on the Scheduled
   * page): no composer, selection actions or message actions. A pending
   * approval and an ask_user question can still be answered.
   */
  readOnly?: boolean;
  /**
   * false: the composer has no permission chip, for a conversation whose
   * every tool runs without an approval (the Companion's closed toolset).
   */
  permissionControl?: boolean;
  /**
   * What this pane leaves out because the conversation's settings are not the
   * chat's to change (paneCapabilities.ts): a Bot's conversations in Bot mode.
   * With it an `embedded` pane is an ordinary conversation, not the assistant's.
   */
  capabilities?: PaneCapabilities;
  /** Shown above the first message and scrolled with the transcript (a Bot task's source, goal and Steps). */
  transcriptHeader?: React.ReactNode;
  /** Draws another composer in the place of the pane's own, from the pane's parts (paneComposer.ts). Keep it stable. */
  composer?: (parts: PaneComposerParts) => React.ReactNode;
}) {
  const renderStartedAt = perf.enabled() ? perf.now() : 0;
  const {
    focusPane,
    createThread,
    sendMessage,
    retryLastTurn,
    rerunLastTurn,
    resumeLastTurn,
    declineAutoContinue,
    editAndResend,
    cancelStream,
    setChatPermissionMode,
    setChatUltracode,
    setChatServiceTier,
    createChildChat,
    createBlankChild,
    fanoutBranches,
    setFocusedNodeId,
    switchAgent,
    resolvePermission,
    addPendingComment,
    editPendingComment,
    removePendingComment,
    clearPendingComments,
    queueMessage,
    steerMessage,
    dequeueMessage,
    skipUserInputRequest,
    sendQueuedNow,
    setComposerDraft,
    prewarmSession,
    reorderPane,
    openArtifactPane,
    openPagePane,
    revealNode,
    loadOlderMessages,
    loadOlderUntil,
    ensureCompleteHistory,
    catchUpNodes,
    dispatch,
  } = useChatActions();
  // An opened pane checks its thread against SQLite once (chatStore's catch-up).
  useEffect(() => {
    catchUpNodes?.([nodeId]);
  }, [catchUpNodes, nodeId]);
  const {
    availableModes: defaultAvailableModes,
    defaultModeId,
    agentModesLoading,
    agentModesError,
    retryAgentModes,
    agentStatus,
    activeProject: shellActiveProject,
    projects,
  } = useChatProjects();
  const { focusedPane } = useChatPanes();
  const { prefs } = usePrefs();
  const quiet = capabilities?.process === 'hidden';
  const listPrefs = useMemo(() => (quiet ? { ...prefs, showThoughts: false, enableSteps: false } : prefs), [quiet, prefs]);
  // Never dimmed as an unfocused pane when embedded: it isn't one of the grid's panes.
  const { style: paneShellStyle, recede, surface: paneSurface, receded: paneReceded } = usePaneShellStyle(nodeId, { dim: !embedded });
  const n = useChatNode(nodeId);
  const sendPreview = useSendPreview(nodeId);
  // What the transcript shows: a send still on its way included (sendPreview.ts).
  const shownNode = useMemo(() => {
    const node = withSendPreview(n, sendPreview);
    return quiet && node ? withoutProcess(node) : node;
  }, [n, sendPreview, quiet]);
  const activeProject = embedded && n
    ? projects?.find((project) => project.id === n.projectId) ?? shellActiveProject
    : shellActiveProject;
  const claudeWorkflowRunning = useRunningClaudeWorkflow(nodeId);
  // The ⌘J assistant's conversation (in the panel, or as a pane of its hidden
  // workspace) never branches: a branch would land where no list shows it.
  // Branch and fan-out sends go to the conversation itself; a selection's
  // Branch asks in a new chat in the user's workspace (askInNewChat).
  const nodeProjectId = n?.projectId;
  // The ⌘J panel's pane (spacesAssistant) is the assistant's even with capabilities: they only trim its chrome.
  const isAssistantConversation = useMemo(
    () => (embedded && !capabilities) || spacesAssistant || isSystemWorkspace(projects?.find((p) => p.id === nodeProjectId)),
    [embedded, capabilities, spacesAssistant, nodeProjectId, projects],
  );
  const branchesOff = isAssistantConversation;
  // Capabilities (paneCapabilities.ts). Branch from selected text stays when the rest of Branch is left out.
  const modelSwitcher = capabilities?.model !== false;
  const agentSwitcher = capabilities?.agent !== false;
  const composerBranchesOff = branchesOff || capabilities?.branch === 'selection';
  // The assistant's conversation has no attachments in a pane; the <name> panel's composer (spacesAssistant) has them.
  const attachmentRestricted = isAssistantConversation && !spacesAssistant;
  const globalAssistantInfo = useCompanionAssistantInfo();
  const assistantInfo = assistantSource ? assistantSource.info : globalAssistantInfo;
  const assistantSourceRef = useRef(assistantSource);
  assistantSourceRef.current = assistantSource;
  const permissionPreferences = usePermissionPreferences(n ? workspaceBackendApiBase(n.projectId) : undefined);
  // Latest node state for callbacks that outlive their render closure — the
  // unmount-time scroll save reads messages through this.
  const nLatestRef = useRef(n);
  nLatestRef.current = n;
  // The node as the store holds it when a send outlives its render (sendBesideComposer).
  const readNode = useOptionalChatNodeReader();
  const hasCommittedRef = useRef(false);
  useEffect(() => {
    if (!perf.enabled()) return;
    const phase = hasCommittedRef.current ? 'pane:commit' : 'pane:mount_commit';
    const durationMs = perf.now() - renderStartedAt;
    if (!hasCommittedRef.current || durationMs >= PANE_PERF_SLOW_COMMIT_MS) {
      const stats = messageRenderStats(n);
      perf.measure(phase, renderStartedAt, {
        nodeId,
        kind: n?.kind,
        status: n?.status,
        messages: stats.messages,
        chars: stats.chars,
        codeFences: stats.codeFences,
      });
    }
    hasCommittedRef.current = true;
  });
  const draft = useMemo<ComposerDraftState>(
    () => n?.composerDraft
      ? { value: n.composerDraft.value, mentions: n.composerDraft.mentions as MentionRecord[] }
      : EMPTY_COMPOSER_DRAFT,
    [n?.composerDraft],
  );
  const quotedText = n?.composerDraft?.quotedText ?? null;
  const quoteSource = n?.composerDraft?.quoteSource;
  // Store writes are RAF-coalesced, so the render snapshot can trail the
  // TipTap transaction that immediately precedes Enter / a toolbar click.
  // Keep a synchronous source of truth for submit and quote composition.
  const latestDraftRef = useRef<ComposerDraftState>(draft);
  const latestQuotedTextRef = useRef<string | null>(quotedText);
  const latestQuoteSourceRef = useRef<AnyQuoteSource | undefined>(quoteSource);
  // The full draft stays RAF-coalesced, but the primary action must flip
  // immediately between disabled / Send / Send next / Stop. Updating this
  // boolean only on empty↔non-empty transitions avoids per-keystroke renders.
  const [draftHasText, setDraftHasText] = useState(() => draft.value.trim().length > 0);
  const [steeringQueued, setSteeringQueued] = useState(false);
  useLayoutEffect(() => {
    // Sync only when the committed store draft changes. An unrelated render
    // can happen before the RAF-coalesced draft commit; copying render-time
    // props on every render would roll the synchronous editor value back.
    latestDraftRef.current = draft;
    latestQuotedTextRef.current = quotedText;
    latestQuoteSourceRef.current = quoteSource;
    setDraftHasText(draft.value.trim().length > 0);
  }, [draft, quotedText, quoteSource]);
  const persistComposerDraft = useCallback(
    (nextDraft: ComposerDraftState, nextQuotedText: string | null, nextSource: AnyQuoteSource | null = latestQuoteSourceRef.current ?? null) => {
      latestDraftRef.current = nextDraft;
      latestQuotedTextRef.current = nextQuotedText;
      latestQuoteSourceRef.current = nextQuotedText ? nextSource ?? undefined : undefined;
      setDraftHasText(nextDraft.value.trim().length > 0);
      setComposerDraft(nodeId, {
        value: nextDraft.value,
        mentions: nextDraft.mentions,
        quotedText: nextQuotedText ?? undefined,
        ...(nextQuotedText && nextSource ? { quoteSource: nextSource } : {}),
      });
    },
    [nodeId, setComposerDraft],
  );
  // The / menu row the draft's `/name` was picked from (MentionEditor's
  // onSlashPick), or the pick a restored or rejected message brought back.
  // An edit that leaves the text without that `/name` drops it, so a name
  // typed again by hand runs by the typed-name rules.
  const slashPickRef = useRef<SlashPick | null>(null);
  const setDraft = useCallback(
    (nextOrUpdater: ComposerDraftState | ((prev: ComposerDraftState) => ComposerDraftState)) => {
      const next = typeof nextOrUpdater === 'function'
        ? nextOrUpdater(latestDraftRef.current)
        : nextOrUpdater;
      const pick = slashPickRef.current;
      if (pick && !keepsSlashPick(next.value, pick.entry.name)) slashPickRef.current = null;
      persistComposerDraft(next, latestQuotedTextRef.current);
    },
    [persistComposerDraft],
  );
  const appliedDraftRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!draftRequest || appliedDraftRequest.current === draftRequest.id) return;
    appliedDraftRequest.current = draftRequest.id;
    const requested = draftRequest.text.trim();
    if (!requested) return;
    setDraft((previous) => appendComposerLine(previous, requested));
  }, [draftRequest, setDraft]);
  const setQuotedText = useCallback(
    (next: string | null) => persistComposerDraft(latestDraftRef.current, next, null),
    [persistComposerDraft],
  );
  const quoteCommandOutput = useCallback(
    (text: string) => persistComposerDraft(latestDraftRef.current, text, ATTACHED_QUOTE_SOURCE),
    [persistComposerDraft],
  );
  // The cards over quoted passages change the comments and the quote still in
  // the composer (BranchQuoteUnderline); a quote given words becomes a comment.
  const replyQuoteEdit = useMemo((): ReplyQuoteEdit | null => (readOnly ? null : {
    saveComment: (commentId, body) => editPendingComment(nodeId, commentId, body),
    removeComment: (commentId) => removePendingComment(nodeId, commentId),
    saveQuote: (body) => {
      const quoted = latestQuotedTextRef.current;
      if (quoted && addPendingComment(nodeId, quoted, body)) setQuotedText(null);
    },
    removeQuote: () => setQuotedText(null),
  }), [readOnly, nodeId, editPendingComment, removePendingComment, addPendingComment, setQuotedText]);
  const clearComposerDraft = useCallback(() => {
    latestDraftRef.current = EMPTY_COMPOSER_DRAFT;
    latestQuotedTextRef.current = null;
    latestQuoteSourceRef.current = undefined;
    setDraftHasText(false);
    setComposerDraft(nodeId, null);
  }, [nodeId, setComposerDraft]);
  const [agentMenu, setAgentMenu] = useState<PaneMenuAnchor | null>(null);
  const [modelMenu, setModelMenu] = useState<PaneMenuAnchor | null>(null);

  // Per-node binding: resolve runtime/model/effort from node → global fallback.
  const [pendingBindingOverride, setPendingBindingOverride] = useState<PendingNodeBindingOverride | null>(null);
  const modelSaveVersion = useRef(0);
  // A node continued from Michi asks for the attached session's runtime on its first send.
  // While a Michi continue is attaching this node's session, sending would race it.
  // The backend pins the assistant's runtime: what the user picked in the
  // conversation, else the global settings. The current conversation's chips
  // show that and save a pick for it alone; an older one shows what it ran on.
  const currentAssistant = isAssistantConversation && !!assistantInfo && assistantInfo.nodeId === nodeId;
  const assistantRuns = currentAssistant ? assistantInfo.conversation ?? assistantInfo.settings : null;
  const assistantBinding = isAssistantConversation ? assistantRuns
    ? { runtime: assistantRuns.runtimeId, provider: assistantRuns.providerId ?? undefined, model: assistantRuns.modelId ?? undefined,
      reasoning: assistantRuns.reasoning ?? undefined, source: 'node' as const }
    : assistantComposerBinding(n, assistantInfo, agentStatus) : null;
  const [savingAssistantModel, setSavingAssistantModel] = useState(false);
  const assistantModelSave = useRef(false);
  const saveAssistantModel = async (patch: AssistantSettingsPatch) => {
    if (assistantModelSave.current) return;
    assistantModelSave.current = true; setSavingAssistantModel(true);
    try {
      const info = await updateAssistantSettings({ ...patch, nodeId });
      const source = assistantSourceRef.current;
      if (source) { if (source.current()?.nodeId === info.nodeId) source.adopt(info); }
      else if (getCompanionAssistant().info?.nodeId === info.nodeId) adoptCompanionAssistant(info);
    } finally { assistantModelSave.current = false; setSavingAssistantModel(false); }
  };
  // Without a pick of its own the conversation follows the global settings,
  // which change under it (Settings, the model another chat last used): read
  // them again when they may have, so the chips show what the next message runs on.
  const assistantFollowsGlobal = currentAssistant && assistantInfo.conversationFollowsGlobal !== false;
  const assistantNodeStatus = n?.status;
  const modelMenuOpen = !!modelMenu;
  const modelMenuOpenRef = useRef(modelMenuOpen);
  useLayoutEffect(() => { modelMenuOpenRef.current = modelMenuOpen; }, [modelMenuOpen]);
  useEffect(() => {
    if (!assistantFollowsGlobal) return undefined;
    let live = true;
    const source = assistantSourceRef.current;
    (source ? source.refetch() : fetchAssistant()).then((info) => {
      if (!live) return;
      if (source) { if (source.current()?.nodeId === info.nodeId) source.adopt(info); }
      else if (getCompanionAssistant().info?.nodeId === info.nodeId) adoptCompanionAssistant(info);
    }, () => {});
    return () => { live = false; };
  }, [assistantFollowsGlobal, agentStatus, assistantNodeStatus, modelMenuOpen]);
  const bindingSource = firstBranchProfile(n, n?.parentNodeId ? readNode?.(n.parentNodeId) : undefined) ?? n;
  const requestedBinding = assistantBinding ?? resolveNodeBinding(bindingSource, agentStatus, pendingBindingOverride);

  // NB: do NOT call this `pending` — `onSubmit` already has a local
  // `const pending = n.pendingComments ?? []`.
  const {
    pending: pendingAttachments,
    setPending: setPendingAttachments,
    removePending: removePendingAttachment,
    uploadProgress,
    attachFiles,
    handlePaste,
    pickFiles: onPickFile,
  } = useComposerAttachments(activeProject, { restricted: attachmentRestricted, nodeId });
  // An attached image is checked against the model's catalog before the send (attachmentModelBlock).
  const pendingImage = pendingAttachments.some(isImageAttachment);

  // Load catalog for the *resolved* runtime (which may differ from the global active runtime).
  // Claude's labels, a chosen speed tier's mark and a pending image's check need the catalog before the picker opens.
  const canRetryOnModel = n?.status === 'error' && n.errorKind === 'provider_overloaded'
    && !readOnly && !isAssistantConversation && modelSwitcher && !failedPlanStep(n);
  const shouldLoadModels = !!requestedBinding.runtime
    && (!!modelMenu || !!n?.serviceTier || requestedBinding.runtime === 'claude' || pendingImage
      || (canRetryOnModel && !n?.sessionState?.availableModels?.length));
  const {
    models: catalogModels,
    providers: catalogProviders,
    capabilities: catalogCapabilities,
    loading: modelsLoading,
    waiting: modelsWaiting,
    error: modelsError,
    retry: retryModels,
  } = useRuntimeCatalog({
    enabled: shouldLoadModels,
    pickerOpen: !!modelMenu,
    connectionId: n ? backendConnectionIdForWorkspace(n.projectId) : undefined,
    runtime: requestedBinding.runtime,
    provider: requestedBinding.provider,
    revalidateKey: modelMenuOpen,
  });
  // The runtimes the open picker can switch to, each with the provider the
  // switch (a pending { runtime } override) asks for. The assistant's switch
  // is a save that closes the picker, so it shows nothing from memory.
  const warmRuntimes = modelMenuOpen && !currentAssistant;
  useWarmRuntimeCatalogs({
    enabled: warmRuntimes,
    connectionId: n ? backendConnectionIdForWorkspace(n.projectId) : undefined,
    targets: warmRuntimes ? filterAvailableRuntimes(agentStatus?.availableRuntimes ?? [])
      .filter(({ id }) => id !== requestedBinding.runtime)
      .map(({ id }) => ({ runtime: id, provider: resolveNodeBinding(bindingSource, agentStatus, { runtime: id }).provider })) : [],
  });
  const resolvedBinding = assistantBinding ?? resolveNodeBinding(bindingSource, agentStatus, pendingBindingOverride,
    catalogProviders.length > 0 ? catalogProviders : undefined);
  const providerMatchesNode = !(catalogCapabilities ?? (resolvedBinding.runtime === agentStatus?.runtime ? agentStatus.capabilities : null))?.providerModels
    || resolvedBinding.provider === (n?.providerId ?? undefined);
  const runningBinding = n?.chatId ? resolveNodeBinding({ ...n, nextModelSelection: null }, agentStatus) : undefined;
  const saveComposerSelection = async (patch: Parameters<typeof saveChatModelSelection>[1]) => {
    const version = ++modelSaveVersion.current;
    if (currentAssistant) return saveAssistantModel(patch);
    // Branch and Send can consume the choice before the save response arrives.
    setPendingBindingOverride(prev => ({ ...prev,
      ...(patch.modelId !== undefined ? { model: patch.modelId } : {}),
      ...(patch.reasoning != null ? { reasoning: patch.reasoning } : {}),
    }));
    if (!n?.chatId || resolvedBinding.runtime !== n.runtimeId || !providerMatchesNode) {
      return;
    }
    try {
      const selection = await saveChatModelSelection(nodeId, patch);
      if (version !== modelSaveVersion.current) return;
      dispatch({ type: 'model-selection-saved', nodeId, runtimeId: resolvedBinding.runtime, selection });
      setPendingBindingOverride(null);
    } catch (error) {
      const latest = version === modelSaveVersion.current;
      if (latest) setPendingBindingOverride(null);
      // An open picker shows the error, and saves no effort after a model that was not saved.
      if (modelMenuOpenRef.current) throw error;
      if (latest) toast.error((error as Error).message);
    }
  };
  // The runtime this chat runs on: the live session's, else the node's, else the default's.
  // Not resolvedBinding's, which is the next send's once a chip override is pending.
  const paneRuntime = assistantBinding?.runtime ?? n?.sessionState?.runtimeId ?? bindingSource?.runtimeId ?? agentStatus?.runtime;
  const paneRuntimeIsDefault = paneRuntime === agentStatus?.runtime;
  const paneHasModes = runtimeModesSupported(agentStatus, paneRuntime,
    requestedBinding.runtime === paneRuntime ? catalogCapabilities?.modes : undefined);
  // Another runtime's agents come from its own session, else from its own catalog (Codex has no session state).
  const paneModes = usePaneModeCatalog(n?.projectId ?? null, paneRuntime,
    !paneRuntimeIsDefault && paneHasModes === true && !sessionSnapshotModes(n?.sessionState, paneRuntime));
  const availableModes = sessionModeCatalog(n?.sessionState, paneRuntimeIsDefault ? defaultAvailableModes : paneModes.availableModes,
    paneRuntime, paneRuntime);
  // A gateway that does not say whether another runtime lists modes is taken at the word of its live catalog.
  const modesSupported = paneHasModes ?? (paneRuntimeIsDefault ? undefined : availableModes.length > 0);
  const modesLoading = paneRuntimeIsDefault ? agentModesLoading : paneModes.loading;
  const modesError = paneRuntimeIsDefault ? agentModesError : paneModes.error;
  const retryModes = paneRuntimeIsDefault ? retryAgentModes : paneModes.retry;
  // The steer-or-queue decision follows that runtime's own harness; an unknown one queues.
  const steersRunningTurn = (node: ChatNodeState | undefined) =>
    node?.status === 'streaming' && shouldSteerInsteadOfQueue(runtimeHarnessFor(agentStatus,
      assistantBinding?.runtime ?? node.sessionState?.runtimeId ?? node.runtimeId ?? agentStatus?.runtime));
  const providerModels = requestedBinding.runtime === n?.runtimeId && n?.sessionState?.availableModels?.length
    ? n.sessionState.availableModels : catalogModels;
  // Error cards belong to the last turn. Its bound model survives a pending composer pick.
  const failedModelId = n?.sessionState?.modelId ?? n?.modelId ?? resolvedBinding.model
    ?? (canRetryOnModel ? resolveComposerModel(resolvedBinding, agentStatus, providerModels, catalogProviders)?.id : undefined);
  const retryModelOptions = useMemo(() => canRetryOnModel
    ? providerModels.filter((model) => model.id !== failedModelId).map((model) => ({
        id: model.id, label: modelDisplayLabel(resolvedBinding.runtime, model.id, [model]),
      }))
    : undefined, [canRetryOnModel, failedModelId, providerModels, resolvedBinding.runtime]);
  // Ultracode is an ordinary chat's: never the assistant's or a maintenance
  // transcript's, nor a custom agent's (its live session reports none). The
  // picker offers it only on a runtime that has it (capabilities.ultracode).
  const liveSessionState = n?.sessionState?.runtimeId === resolvedBinding.runtime ? n.sessionState : undefined;
  const ultracode = n && !isAssistantConversation && !n.maintenanceJobId && !(liveSessionState && !liveSessionState.ultracode)
    ? { enabled: n.ultracode === true, available: liveSessionState?.ultracode?.available } : undefined;
  // A speed tier is any chat's but the assistant's and a maintenance transcript's;
  // the picker offers the tiers the chat's model lists (Codex: Ultrafast).
  const serviceTier = n && !isAssistantConversation && !n.maintenanceJobId ? n.serviceTier ?? null : undefined;
  const composerEffort = resolveComposerReasoning(resolvedBinding, agentStatus, catalogCapabilities, providerModels, catalogProviders);
  // Snapshot the composer's runtime/model/effort for a send or retry, and
  // clear the pending chip override that this call consumes.
  const consumeBindingMeta = (): SendBindingMeta => {
    modelSaveVersion.current++;
    if (pendingBindingOverride) setPendingBindingOverride(null);
    // The backend pins the assistant's runtime, model and reasoning; a send
    // asks for none (the node's own binding, as the backend wrote it, goes).
    // Without a model picker the conversation's own binding goes too (a Bot's, set in its settings).
    if (isAssistantConversation || !modelSwitcher) return {};
    // A cached binding is a preview. The store resolves it once the remote answers.
    if (!pendingBindingOverride && n && bindingSource?.runtimeId && backendConnectionProvisional(backendConnectionIdForWorkspace(n.projectId))) return {};
    return {
      manualModelSelection: !!pendingBindingOverride,
      runtimeId: resolvedBinding.runtime || undefined,
      providerId: resolvedBinding.provider || undefined,
      modelId: resolvedBinding.model || undefined,
      reasoning: composerEffort.known ? composerEffort.value ?? null : resolvedBinding.reasoning,
    };
  };
  // Memoized message-list callbacks read the latest binding through this ref.
  const consumeBindingMetaRef = useRef(consumeBindingMeta);
  consumeBindingMetaRef.current = consumeBindingMeta;
  // The / menu: the runtime's commands and the skills of this workspace for
  // the runtime the next message runs on, asked for while the pane has focus
  // so the first send can resolve one. A send resolves against the same
  // entries (chatStore), and runs the row picked for its `/name`.
  // The assistant's conversations run no skills, only commands.
  const slashRuntimeId = resolvedBinding.runtime || undefined;
  const { catalog: skillCatalog, load: loadSlashCatalog } = useSkillCatalog(
    n && !readOnly ? n.projectId : undefined, slashRuntimeId, focusedPane === nodeId);
  const slashRuntimeLabel = useRuntimeLabel(n?.projectId, slashRuntimeId);
  const liveCommands = liveSlashCommands(n, slashRuntimeId);
  const slashCompact = runtimeCompactCommand(agentStatus, slashRuntimeId);
  const slashEntries = useMemo(
    () => buildSlashEntries({ agentCommands: liveCommands, catalog: skillCatalog, skills: !isAssistantConversation,
      runtimeId: slashRuntimeId, runtimeLabel: slashRuntimeLabel, compact: slashCompact }),
    [liveCommands, skillCatalog, isAssistantConversation, slashRuntimeId, slashRuntimeLabel, slashCompact],
  );
  const [dragHover, setDragHover] = useState(false);

  // The assistant takes no files, in the ⌘J panel or as a pane (they would
  // land in a workspace folder, and it has no tool to read them).
  const {
    visible: dropzoneVisible,
    fileCount: droppedFileCount,
    onDragEnter: handleDragEnter,
    onDragOver: handleDragOver,
    onDragLeave: handleDragLeave,
    endDrag,
  } = useFileDropZone({ enabled: !attachmentRestricted });

  const inputRef = useRef<MentionEditorHandle>(null);
  useEffect(() => {
    if (composerFocusToken) inputRef.current?.focus();
  }, [composerFocusToken, nodeId]);

  // "Test connection" on a connection or sign-in failure line: force-respawn the
  // runtime and probe reachability. Desktop sends the workspace cwd; cloud
  // sends the workspaceId (backend derives the sandbox cwd).
  const handleTestConnection = useCallback(async () => {
    const runtimeId = paneRuntime;
    if (activeProject?.cwd) return checkRuntimeHealth({ cwd: activeProject.cwd, workspaceId: activeProject.id, runtimeId });
    if (activeProject?.id) return checkRuntimeHealth({ workspaceId: activeProject.id, runtimeId });
    return { ok: false, detail: 'no active workspace' };
  }, [activeProject?.cwd, activeProject?.id, paneRuntime]);

  const composerDropRef = useRef<((files: File[]) => void) | null>(null);
  const handleDrop = useCallback(async (e: React.DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    endDrag();
    // The assistant takes no files (see useFileDropZone above).
    if (attachmentRestricted) return;

    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;

    if (!embedded) focusPane(nodeId);
    if (composerDropRef.current) { composerDropRef.current(files); return; }
    await attachFiles(files);
  }, [attachFiles, attachmentRestricted, embedded, endDrag, focusPane, nodeId]);

  const composerHandle = useRef<ComposerShellHandle>(null);
  const transcriptScroll = usePaneTranscriptScroll({
    nodeId, n, nLatestRef, quiet, composerHandle, actions: { loadOlderMessages, loadOlderUntil, dispatch },
  });
  const { scrollRef } = transcriptScroll;
  const { mount, paneReading, unreadStart, loadingOlder, loadOlder } = transcriptScroll.list;
  const { noteKeyboardSend, prepareBranchScroll, stopUnreadRead, handleScrub } = transcriptScroll.tell;

  // Whether the composer is in the pane's bottom slot. A permission request
  // takes its place only after the composer has faded out, and the composer
  // comes back only after the banner has left (ComposerSlot), so the
  // transcript's clearance and the composer's observers follow its mount,
  // not pendingPermission. Until the shell first reports in, the guess is
  // taken from the first node this pane sees (it can render once before its
  // node arrives) and then held: a banner that was pending at mount keeps
  // its 12px clearance while it leaves. Mocked shells that drop the ref keep
  // the guess.
  // A request one of its Agent Runs or workflows waits on takes the same slot
  // after the chat's own, the longest wait first.
  const agentRunPermission = useAgentRunPermission(nodeId, n ? backendConnectionIdForWorkspace(n.projectId) : undefined);
  const workflowPermission = useWorkflowPermission(nodeId);
  const runPermission = longestWaiting(agentRunPermission, workflowPermission);
  const [composerAttached, setComposerAttached] = useState<boolean | null>(null);
  // `composer` can put one shell in another's place while the slot stays filled; the height is then the new one's.
  const [composerEl, setComposerEl] = useState<HTMLElement | null>(null);
  const composerGuessRef = useRef<boolean | null>(null);
  if (composerGuessRef.current === null && n) composerGuessRef.current = !n.pendingPermission && !runPermission;
  const composerMounted = readOnly ? false : composerAttached ?? composerGuessRef.current ?? true;
  const composerHandleRef = useCallback((handle: ComposerShellHandle | null) => {
    composerHandle.current = handle;
    setComposerAttached(handle !== null);
    setComposerEl(handle?.el ?? null);
  }, []);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const composerToolbarRef = useRef<HTMLDivElement>(null);
  // Measured height of the floating composer card. Drives the scroll area's
  // bottom padding so the last message can scroll above the card instead of
  // being trapped behind it.
  const [composerHeight, setComposerHeight] = useState(96);
  // How far a phone keyboard lifts the card (ComposerShell). The transcript
  // keeps room for the card where it is: its height plus the lift.
  const [composerLift, setComposerLift] = useState(0);
  const composerRoom = composerHeight + composerLift;
  const recordSlotSwap = usePaneComposerScroll(transcriptScroll.core, { composerMounted, composerHeight, composerLift });
  // Width-driven compaction tier for the toolbar:
  // 0 = full labels, 1 = compact model settings and agent glyph,
  // 2 = hide the agent chip; model settings remain reachable.
  const [toolbarTier, setToolbarTier] = useState<0 | 1 | 2>(0);
  const [findOpen, setFindOpen] = useState(false);
  // Find walks the DOM: every message is mounted while it is open, and shut
  // blocks mount what they hide when it may hold the query (findFolds).
  const mountAllMessages = mount.mountAll;
  useEffect(() => { if (findOpen) mountAllMessages(); }, [findOpen, mountAllMessages]);
  const findFolds = usePaneFindFolds(findOpen);
  const [findFocusNonce, setFindFocusNonce] = useState(0);
  const isFocused = focusedPane === nodeId;
  // When another pane is being dragged over us, show a drop indicator on the
  // appropriate side. `null` means no pane drag is currently hovering.
  const [paneDropSide, setPaneDropSide] = useState<'left' | 'right' | null>(null);
  // Listen for the global ⌘F dispatch — only act when the event targets this pane.
  // Each press: open if closed, and bump the focus nonce so PaneFind refocuses
  // its input even when already open.
  useEffect(() => {
    const onOpenFind = (e: Event) => {
      const detail = (e as CustomEvent).detail as { nodeId?: string };
      if (detail?.nodeId !== nodeId) return;
      setFindOpen(true);
      setFindFocusNonce((n) => n + 1);
    };
    window.addEventListener('michi:open-pane-find', onOpenFind as EventListener);
    return () => window.removeEventListener('michi:open-pane-find', onOpenFind as EventListener);
  }, [nodeId]);

  // Auto-close find when this pane loses focus (user switched panes / pages).
  useEffect(() => {
    if (!isFocused && findOpen) setFindOpen(false);
  }, [isFocused, findOpen]);

  // Files the Dashboard receives outside any chat pane reach this composer
  // when it is the pane under the cursor or the focused one.
  useEffect(() => {
    if (embedded) return;
    return registerPaneFileDropTarget(nodeId, async (files) => {
      if (attachmentRestricted) return false;
      focusPane(nodeId);
      return attachFiles(files);
    });
  }, [attachFiles, attachmentRestricted, embedded, focusPane, nodeId]);

  // Keep source references in the workspace, even for an unfamiliar extension.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onInternalLink = (e: Event) => {
      const { href, filePath } = (e as CustomEvent).detail ?? {};
      if (typeof href !== 'string' || !href.trim()) return;
      if (activeProject && activeProject.id === nodeProjectId && typeof filePath === 'string') {
        const { line } = parseSourceLocation(filePath);
        if (line === undefined && !filePreviewKind(filePath)) {
          void openUnpreviewableFile(filePath, activeProject).catch(error => toast.error(error.message));
          return;
        }
      }
      void openArtifactPane(href, { parseSourceLocation: true });
    };
    el.addEventListener('michi:internal-link', onInternalLink);
    return () => el.removeEventListener('michi:internal-link', onInternalLink);
  }, [openArtifactPane, activeProject, nodeProjectId, scrollRef]);

  // Auto-grow now lives inside MentionEditor (its contenteditable owns the
  // min/max-height sizing).

  // Track the floating composer's actual rendered height so the scroll area can
  // reserve matching bottom clearance. Without this, multi-line input + a quote
  // bar push the card taller than any fixed padding can cover.
  useEffect(() => {
    const el = composerHandle.current?.el;
    composerRef.current = el ?? null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setComposerHeight(Math.ceil(el.offsetHeight));
    // Border box: the card's padding and border are part of what the
    // transcript must clear (contentRect left the resting phone card 14px short).
    const ro = new ResizeObserver((entries) => {
      if (sidebarAnimatingRef.current) return;
      const h = entries[0]?.borderBoxSize?.[0]?.blockSize ?? el.offsetHeight;
      setComposerHeight(Math.ceil(h));
    });
    ro.observe(el, { box: 'border-box' });
    animationEndCallbacks.add(measure);
    return () => {
      ro.disconnect();
      animationEndCallbacks.delete(measure);
    };
  }, [composerMounted, composerEl]);

  // Width-driven compaction for the composer toolbar. Below ~360px the
  // agent / model chips drop their text labels (glyph-only); below ~260px
  // they are hidden entirely. The action buttons on the right never shrink,
  // and individual chip labels also clip with an ellipsis on the way down,
  // so the transition between tiers stays smooth. Measured before paint, so
  // a narrow pane never shows the full toolbar first.
  useLayoutEffect(() => {
    const el = composerToolbarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const tierFor = (w: number): 0 | 1 | 2 => (w < 260 ? 2 : w < 360 ? 1 : 0);
    // The toolbar's content width. A phone composer at rest folds the
    // toolbar into its one row (display: contents, no box); the chips are
    // then sized for the open toolbar, which spans the composer, so they are
    // ready, at their final size, when it opens.
    const contentWidth = () => {
      const style = getComputedStyle(el);
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const width = style.display === 'contents' ? el.parentElement?.clientWidth ?? 0 : el.clientWidth;
      return width > 0 ? width - padding : 0;
    };
    const measure = () => {
      const width = contentWidth();
      if (width <= 0) return;
      const next = tierFor(width);
      setToolbarTier((prev) => (prev === next ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(() => {
      if (sidebarAnimatingRef.current) return;
      measure();
    });
    ro.observe(el);
    if (el.parentElement) ro.observe(el.parentElement);
    animationEndCallbacks.add(measure);
    return () => {
      ro.disconnect();
      animationEndCallbacks.delete(measure);
    };
  }, [composerMounted]);

  const activeProjectEdges = activeProject?.edges ?? EMPTY_EDGES;
  const mentionContexts = activeProject?.artifacts ?? EMPTY_CONTEXTS;
  const mentionContextsRef = useRef(mentionContexts);
  mentionContextsRef.current = mentionContexts;
  // Where the backend keeps Artifacts as pages, the @ menu lists this workspace's pages (MentionEditor).
  const mentionWorkspaceId = activeProject?.id;
  const mentionConnectionId = activeProject ? projectConnectionId(activeProject) : undefined;
  const mentionPageScope = useMemo(() => (mentionWorkspaceId && mentionConnectionId
    ? { backendConnectionId: mentionConnectionId, workspaceId: mentionWorkspaceId } : null), [mentionConnectionId, mentionWorkspaceId]);

  const contextNamesSet = useMemo(() => {
    if (mentionContexts.length === 0) return EMPTY_CONTEXT_NAMES;
    return new Set(mentionContexts.map(c => c.name.toLowerCase()));
  }, [mentionContexts]);

  const parentTitle = useStructuralSelector(
    useCallback((nodesMap) => {
      const parentId = nodesMap[nodeId]?.parentNodeId;
      return parentId ? nodesMap[parentId]?.title : undefined;
    }, [nodeId]),
  );
  // A multi-model branch or workflow lane: the banner opens its plan, a failed step retries through the run.
  const multiModelBranch = useMultiModelBranch({
    nodeId, workspaceId: n?.projectId, runId: n?.multiModelRunId, parentNodeId: n?.parentNodeId,
  });

  // The @ menu's conversations, built when it opens (useMentionCandidates).
  const getMentionCandidates = useMentionCandidates((nodesMap) => paneMentionCandidates(nodesMap, {
    nodeId, project: activeProject, projects: projects ?? [], assistant: !!spacesAssistant,
  }));

  // A merge thread's sources, as its source line names them (MergeSourcesLine).
  const mergeSources = useStructuralSelector(useCallback(
    (nodesMap) => mergeSourcesOf(nodesMap, nodeId, chatLabel), [nodeId]), sameMergeSources);

  // Compute which child branches are anchored to which assistant message in
  // this pane. Passed to PaneMessageList so it can render BranchAnchorRow
  // turn markers after each anchored message.
  //
  // The anchor row only needs structural fields (title/status/message count
  // and anchored message ids). Keeping it on the structural channel prevents
  // a streaming child from waking every parent pane on each token.
  const anchorsByMessage = useStructuralSelector(
    useCallback(
      (nodesMap) => buildAnchorMap(nodeId, activeProjectEdges, nodesMap),
      [nodeId, activeProjectEdges],
    ),
    anchorMapEqual,
  );

  // The reply a branch's first message quoted, so its quote row goes back
  // there. Structural too: the parent's settled reply, not its stream.
  const branchQuote = useStructuralSelector(
    useCallback(
      (nodesMap) => branchQuoteOrigin(nodeId, activeProjectEdges, nodesMap),
      [nodeId, activeProjectEdges],
    ),
    branchQuoteEqual,
  );

  // The phone scrubber's questions change only when the user sends: streamed
  // chunks leave user messages as they are (MO-17).
  const userMessages = useStructuralSelector(useCallback(
    (nodesMap) => (nodesMap[nodeId]?.messages ?? NO_MESSAGES).filter((m) => m.role === 'user'),
    [nodeId],
  ), shallowArrayEqual);

  usePaneTailFollow(transcriptScroll.core, { shownNode, composerRoom, anchorsByMessage, quiet });

  // Auto-focus the composer textarea when the user's intent is clearly to
  // type into this pane: the pane just became the focused pane, the agent
  // just finished streaming on a focused pane, or a quote was just attached
  // to a focused pane. We skip the focus pull when the user is already
  // typing somewhere else (another input/textarea/contenteditable) so we
  // don't yank focus mid-keystroke.
  //
  // A send still on its way runs as a turn here: Stop withdraws it, Enter queues behind it.
  const streaming = shownNode?.status === 'streaming';

  // Blur the composer once when streaming starts, removing the distracting
  // blinking cursor while the user is reading the AI response. We only blur
  // once (on the idle→streaming transition); user can click back any time.
  const prevStreamingForBlur = useRef(streaming);
  useEffect(() => {
    const justStarted = !prevStreamingForBlur.current && streaming;
    prevStreamingForBlur.current = streaming;
    if (justStarted) {
      inputRef.current?.editor?.commands.blur();
    }
  }, [streaming]);

  // A send that isn't the composer's — a prompt a caller asked the ⌘J
  // assistant to send, a follow-up, a reply to a selection where branches
  // are off, or a card's answer — goes out like one: the pending assistant context as its quote (framed as
  // attached context), the pane's runtime binding, queued while the node
  // answers. The user's draft and quote stay as they are. A card's answer the
  // thread refuses before it lands goes back to its card (`onRejected`), never
  // into the composer.
  const sendBesideComposer = (prompt: string, selectionQuote: string | null, queue = false, blockAnswer?: BlockAnswerSource,
    onRejected?: () => void, sendAfter?: Promise<boolean>): void => {
    const text = prompt.trim();
    if (!text) return;
    const context = pendingAssistantContext(nodeId);
    const quote = mergeContextQuote(context, selectionQuote?.trim() || null);
    const quoteSource = context ? ATTACHED_QUOTE_SOURCE : undefined;
    noteAssistantContextSent(nodeId);
    // The node as the store holds it now, not as this pane last drew it: a card's answer goes once it is
    // stored, by when the pane may have closed (useChatBlockAnswer) and the turn started or ended.
    const node = readNode?.(nodeId) ?? nLatestRef.current;
    if (queue || node?.status === 'streaming') {
      queueMessage(nodeId, {
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        value: text,
        mentions: [],
        attachments: [],
        ...(quote ? { quotedText: quote } : {}),
        ...(quote && quoteSource ? { quoteSource } : {}),
        ...(blockAnswer ? { blockAnswer } : {}),
        queuedAt: Date.now(),
      });
      return;
    }
    sendMessage(nodeId, joinMessageParts(null, quote, text, quoteSource), {
      ...(quote ? { quotedText: quote } : {}),
      ...(quote && quoteSource ? { quoteSource } : {}),
      ...(blockAnswer ? { blockAnswer, rejectedDraft: EMPTY_COMPOSER_DRAFT, ...(onRejected ? { onRejected } : {}), ...(sendAfter ? { sendAfter } : {}) } : {}),
      displayText: text,
      // Not the composer's send: its draft stays as the user left it.
      keepDraft: true,
      ...consumeBindingMeta(),
    });
  };
  const sendBesideComposerRef = useRef(sendBesideComposer);
  sendBesideComposerRef.current = sendBesideComposer;
  // A reply's blocks (show_blocks) answer in this thread, as the user's next
  // message, through the same send as a follow-up. A thread that cannot take
  // one (read-only, archived, its composer disabled) draws them as previews.
  const nodeProject = useMemo(() => projects?.find((project) => project.id === nodeProjectId), [projects, nodeProjectId]);
  // Tool lines name a path by the workspace folder it is in (ToolPathRootsContext).
  const nodeCwd = nodeProject?.cwd;
  const nodeFolders = nodeProject?.folders;
  const toolPathRoots = useMemo(
    () => [...new Set([nodeCwd, ...(nodeFolders ?? []).map((folder) => folder.path)].filter((root): root is string => !!root))],
    [nodeCwd, nodeFolders],
  );
  const nodeArchived = useMemo(() => {
    if (!nodeProject) return false;
    if (nodeProject.archivedAt) return true;
    const treeId = findTreeIdForNode(nodeId, nodeProject);
    return !!treeId && !!nodeProject.trees?.find((tree) => tree.id === treeId)?.archivedAt;
  }, [nodeProject, nodeId]);
  const blocksCanAnswer = !readOnly && !composerDisabled && !nodeArchived;
  // The pane's, so it outlives the card: an answer stored as the card closed still goes, through the pane's last
  // send, which is this thread's. Never another's: a pane shown for another node since refuses it.
  const paneNodeRef = useRef(nodeId);
  paneNodeRef.current = nodeId;
  const sendBlockAnswer = useCallback<ChatBlockSend>((text, answer, onRejected, sendAfter) => {
    if (!text.trim() || paneNodeRef.current !== nodeId) return false;
    // An answer to a thread that is answering is queued once it is stored, as the thread is then; a send waits for the store itself.
    if (sendAfter && (readNode?.(nodeId) ?? nLatestRef.current)?.status === 'streaming') {
      void sendAfter.then((go) => { if (go) sendBesideComposerRef.current(text, null, false, answer, onRejected); }, () => {});
    } else {
      sendBesideComposerRef.current(text, null, false, answer, onRejected, sendAfter);
    }
    return true;
  }, [nodeId, readNode]);
  // What followed each reply that showed blocks: a card whose reply the person wrote after was answered in the chat. Streamed
  // chunks leave message roles, who sent each one, answers and the queue as they are, so this stays off the per-chunk path.
  const blockFollowUps = useStructuralSelector(
    useCallback((nodesMap) => chatBlockFollowUps(nodesMap[nodeId]), [nodeId]),
    sameChatBlockFollowUps,
  );
  const chatBlocksHost = useMemo<ChatBlocksHost>(() => ({
    nodeId,
    ...(nodeProjectId ? { workspaceId: nodeProjectId, connectionId: backendConnectionIdForWorkspace(nodeProjectId) } : {}),
    ...(blocksCanAnswer ? { send: sendBlockAnswer } : {}),
    followUps: blockFollowUps,
  }), [blockFollowUps, blocksCanAnswer, nodeId, nodeProjectId, sendBlockAnswer]);
  // A selection can choose its own binding; other branches take the
  // composer's selection. Both leave the user on this pane.
  const branchBesideComposer = (firstMessage: string, meta: UserSendMeta | undefined, opts: CreateChildChatOptions): void => {
    prepareBranchScroll();
    const binding = meta?.branchSelection ? {} : consumeBindingMeta();
    void createChildChat(nodeId, firstMessage, { ...binding, ...meta }, { ...opts, focus: false }).catch(() => {});
  };
  const branchBesideComposerRef = useRef(branchBesideComposer);
  branchBesideComposerRef.current = branchBesideComposer;
  // Where this conversation can't branch (the Michi agent's), a selection's
  // Branch asks in a new chat: a thread of its own in the user's workspace
  // (createThread leaves the assistant's hidden one), on the global settings
  // like any new chat, shown on the Dashboard. False keeps the selection's
  // draft when no workspace can hold the chat.
  const askInNewChat = (quoted: string, prompt: string): boolean => {
    const threadId = createThread();
    if (!threadId) {
      toast.error('Couldn’t start a new chat', { description: 'Open a workspace first.' });
      return false;
    }
    sendMessage(threadId, formatNewChatQuotedMessage(quoted, prompt), { quotedText: quoted, displayText: prompt });
    // A narrow window's panel would cover the new chat, as revealNode closes it.
    if (isPhoneLayout()) closeCompanionPanel();
    navPageEvent.dispatch({ page: 'dashboard' });
    return true;
  };

  // Sends requested through the assistant's composer store (openMichiAssistant
  // with send): taken once, the first sent and any further ones queued behind it.
  const requestedSends = useAssistantPendingSends(nodeId);
  useEffect(() => {
    if (requestedSends.length === 0) return;
    const node = nLatestRef.current;
    if (!node || node.deletedAt) return;
    takeAssistantSends(nodeId).forEach((send, i) => sendBesideComposerRef.current(send.prompt, null, i > 0));
  }, [nodeId, requestedSends]);

  const waitingForAnswer = !!n?.pendingPermission || !!runPermission || !!(n?.pendingUserInput && !n.pendingUserInput.resolved);
  // A pane that opens focused becomes focused then, so its composer takes the
  // keyboard. The assistant's Chat opens without it (owner 2026-12-20), and so
  // does a conversation whose question or approval waits.
  const prevFocusedRef = useRef(isFocused && (embedded || waitingForAnswer));
  const wasStreamingRef = useRef(streaming);
  const lastQuoteRef = useRef(quotedText);
  const phone = usePhoneLayout();
  const wasFocusedRef = usePaneFocusScroll(transcriptScroll.core, { nodeId, n, readNode, isFocused, phone });
  useDismissKeyboardOnDrag(scrollRef, phone, () => composerHandle.current?.el);
  // A pane on screen shows what is marked seen as it lands: nothing is left
  // for its next opening to land on.
  const unreadOnOpen = n?.unreadOnOpen;
  const onScreen = !phone || isFocused;
  useEffect(() => {
    if (unreadOnOpen !== undefined && onScreen) dispatch({ type: 'unread-on-open-shown', nodeId });
  }, [unreadOnOpen, onScreen, dispatch, nodeId]);
  // A focus pull that lands while the permission banner still holds the slot
  // (a turn that ends as its request is withdrawn) waits for the composer.
  const composerFocusPendingRef = useRef(false);
  // An approval answered from its own card gives the keyboard back to the
  // composer that takes its place.
  const returnFromPermission = () => {
    const slot = scrollRef.current?.closest('.terminal-pane')?.querySelector('[data-permission-slot]');
    if (!phone && isFocused && slot?.contains(document.activeElement)) composerFocusPendingRef.current = true;
  };
  // A sidebar row the keyboard is on keeps it too: the arrows go on from there.
  const composerFocusIsTaken = useCallback(() => focusIsTaken(scrollRef.current)
    || !!document.activeElement?.matches('.terminal-sidebar :focus-visible'), [scrollRef]);
  const composerMountedRef = useRef(composerMounted);
  composerMountedRef.current = composerMounted;
  useEffect(() => {
    const becameFocused = !prevFocusedRef.current && isFocused;
    const justFinishedStreaming = wasStreamingRef.current && !streaming;
    const quoteJustAdded = !!quotedText && quotedText !== lastQuoteRef.current;
    prevFocusedRef.current = isFocused;
    wasStreamingRef.current = streaming;
    lastQuoteRef.current = quotedText;

    if (!isFocused) return;
    if (!becameFocused && !justFinishedStreaming && !quoteJustAdded) return;
    // A phone composer rests as one row until it is tapped. Focusing it here
    // would open it after every reply (on iOS without the keyboard), so only
    // a new quote, which the user is about to answer, still focuses it.
    if (phone && !quoteJustAdded) return;

    // Don't steal focus from a control or an open dialog (our composer counts).
    if (composerFocusIsTaken()) return;
    if (!composerMountedRef.current) {
      composerFocusPendingRef.current = true;
      return;
    }
    // Dashboard owns horizontal reveal; focus fallback must not scroll it again.
    // Not cancelled by the next run: a pane still loading as it opens runs this
    // again within the frame, and would lose the caret it just asked for.
    requestAnimationFrame(() => {
      if (wasFocusedRef.current && !composerFocusIsTaken()) inputRef.current?.editor?.commands.focus(undefined, { scrollIntoView: false });
    });
  }, [isFocused, streaming, quotedText, phone, composerFocusIsTaken, wasFocusedRef]);
  useEffect(() => {
    if (!composerFocusPendingRef.current) return;
    if (!isFocused) { composerFocusPendingRef.current = false; return; }
    if (!composerMounted || n?.pendingPermission || runPermission) return;
    composerFocusPendingRef.current = false;
    if (composerFocusIsTaken()) return;
    const frame = requestAnimationFrame(() => {
      if (!composerFocusIsTaken()) inputRef.current?.editor?.commands.focus(undefined, { scrollIntoView: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [composerMounted, isFocused, n?.pendingPermission, runPermission, composerFocusIsTaken]);

  const jumpToMessage = usePaneMessageJump(transcriptScroll.core, nodeId);

  // A jump asked for from outside the pane (a page's source, search, the ask
  // bar): scroll to the message once, then put the cursor in the composer
  // (Continue), keep it out (Open full chat) or leave focus where it is.
  const sourceJump = useSourceJump(nodeId);
  // A jump waits for the conversation's first page; to a message older than
  // what is loaded it reads older pages until the message is there.
  const historyReady = !!n && (n.messagesLoaded !== false || n.historyBefore !== undefined);
  useEffect(() => {
    if (!sourceJump || !historyReady) return;
    // A jump outranks an unread landing still reading back to its reply.
    stopUnreadRead();
    const { token, messageId, focus, flash, quote, held } = sourceJump;
    const reading = new AbortController();
    let cancelJump = () => {};
    let frame = 0;
    let composerTries = 0;
    const finish = () => {
      const editor = inputRef.current?.editor;
      // The message can render before the lazy composer. Keep the explicit
      // Continue request pending until its editor exists, within the same
      // bounded window as message loading; unmount cancels the frame.
      if (focus === 'composer' && !editor && ++composerTries < 300) {
        frame = requestAnimationFrame(finish);
        return;
      }
      claimSourceJump(token);
      const composer = composerHandle.current?.el;
      if (focus === 'composer') editor?.commands.focus('end', { scrollIntoView: false });
      else if (focus === 'message' && composer && document.activeElement instanceof HTMLElement && composer.contains(document.activeElement)) document.activeElement.blur();
    };
    const jump = () => { cancelJump = jumpToMessage(messageId, { flash: !flash ? undefined : quote ? { quote, held } : 'message', onDone: finish }); };
    const loaded = nLatestRef.current;
    if (!messageId || !loaded?.historyBefore || loaded.messages.some((m) => m.id === messageId)) jump();
    else {
      loadOlderUntil(nodeId, (node) => node.messages.some((m) => m.id === messageId), { maxPages: JUMP_HISTORY_PAGES, signal: reading.signal })
        .then(({ found, pages, more }) => {
          if (reading.signal.aborted) return;
          // Found, or nothing older to read: the jump looks, as the pane mounts it.
          if (found || pages === 0) { jump(); return; }
          claimSourceJump(token);
          if (more) {
            toast("That message is further back than this pane has read.", {
              action: { label: 'Load all', onClick: () => {
                ensureCompleteHistory([nodeId]).then(
                  () => requestMessageJump(nodeId, messageId, { quote, held }),
                  () => toast.error("Couldn't load this conversation's history."),
                );
              } },
            });
          } else toast("Couldn't find that message. It may have been deleted.");
        }, () => {
          if (reading.signal.aborted) return;
          claimSourceJump(token);
          toast.error("Couldn't load the older messages to reach that one.", {
            action: { label: 'Retry', onClick: () => requestMessageJump(nodeId, messageId, { quote, held }) },
          });
        });
    }
    return () => { reading.abort(); cancelJump(); cancelAnimationFrame(frame); };
  }, [sourceJump, historyReady, jumpToMessage, loadOlderUntil, ensureCompleteHistory, nodeId, stopUnreadRead]);

  const { findOlder, readOlderForFind } = usePaneFindHistory({ nodeId, loadOlderUntil, findOpen, hasOlderHistory: !!n?.historyBefore, phone });

  const dismissCommandResult = useCallback(() => dispatch({ type: 'command-result', nodeId, result: null }), [dispatch, nodeId]);
  const insertMentionTrigger = useCallback(() => inputRef.current?.startMention(), []);

  // "Cite" from the Artifacts drawer: the Artifact's page chip at the caret
  // (insertCitation). Only the focused pane (event's target nodeId) reacts.
  useEffect(() => {
    const onCite = (e: Event) => {
      const detail = (e as CustomEvent).detail as { nodeId?: string; name?: string } | undefined;
      if (!detail || detail.nodeId !== nodeId || !detail.name) return;
      const ed = inputRef.current?.editor;
      if (!ed) return;
      ed.commands.focus();
      const key = artifactNameKey(detail.name);
      const pageId = mentionContextsRef.current.find((artifact) => artifactNameKey(artifact.name) === key)?.pageId ?? undefined;
      insertCitation(ed, detail.name, spaceBeforeMention(ed), pageId);
    };
    window.addEventListener('michi:cite-artifact', onCite);
    return () => window.removeEventListener('michi:cite-artifact', onCite);
  }, [nodeId]);

  const openModelMenu = useCallback((
    anchor: PaneMenuAnchor,
  ) => {
    setAgentMenu(null);
    setModelMenu((current) => current ? null : anchor);
  }, []);
  // Same toggle contract as the model trigger: a second press closes.
  const openAgentMenu = useCallback((anchor: PaneMenuAnchor) => {
    setModelMenu(null);
    setAgentMenu((current) => current ? null : anchor);
  }, []);

  // A node of the shown thread opens beside this pane. Any other node, or any
  // node from the ⌘J panel, opens wherever it lives, never in this slot.
  const openNodePane = useCallback((targetNodeId: string) => {
    if (!embedded && activeProject && findTreeIdForNode(targetNodeId, activeProject) === activeProject.activeTreeId) {
      focusPane(targetNodeId);
      return;
    }
    revealNode(targetNodeId);
  }, [embedded, focusPane, activeProject, revealNode]);

  const handleOpenBranch = useCallback((childNodeId: string) => {
    openNodePane(childNodeId);
  }, [openNodePane]);

  // A sent quote goes back to its passage: the parent's pane (beside this one,
  // as a branch opens) or this pane, which lands on the passage.
  const handleOpenQuoteOrigin = useCallback((origin: QuoteOrigin) => {
    if (origin.nodeId !== nodeId) openNodePane(origin.nodeId);
    if (origin.messageId) requestMessageJump(origin.nodeId, origin.messageId, { quote: origin.markKey, held: origin.nodeId !== nodeId });
  }, [nodeId, openNodePane]);

  const handleMentionClick = useCallback((name: string, kind: string, mentionNodeId?: string) => {
    if (kind === 'node' && mentionNodeId) {
      // Open the referenced conversation node as a pane
      openNodePane(mentionNodeId);
    } else if (kind === 'page' && mentionNodeId) {
      // A page the message mentioned (unified pages): beside the chat, as a picked page opens.
      if (!mentionPageScope) return;
      try {
        openPagePane({ pageId: mentionNodeId, workspaceId: mentionPageScope.workspaceId, backendConnectionId: mentionPageScope.backendConnectionId, title: name });
      } catch (error) {
        toast.error(`Couldn’t open ${name}: ${(error as Error).message}`);
      }
    } else {
      // Context/artifact mention — find the artifact by name and open it as the drawer would.
      const artifact = mentionContexts.find(
        a => artifactNameKey(a.name) === artifactNameKey(name),
      );
      if (!artifact) return;
      void (async () => {
        // Asked only for an Artifact with a page, so a pane never probes on mount (artifactOpen.ts).
        const unifiedPages = !!artifact.pageId && !!activeProject
          && await backendHasUnifiedPages(activeProject.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID);
        await openArtifact(artifact, {
          project: activeProject,
          unifiedPages,
          openPagePane,
          openArtifactPane,
          onLightbox: () => showArtifactInDrawer(artifact.id),
          onPreview: () => showArtifactInDrawer(artifact.id),
          onError: (message) => toast.error(`Couldn’t open ${artifact.name}: ${message}`),
        });
      })();
    }
  }, [openNodePane, mentionContexts, activeProject, openArtifactPane, openPagePane, mentionPageScope]);

  const handleRetryTurn = useCallback((userIdx: number) => {
    retryLastTurn(nodeId, userIdx, consumeBindingMetaRef.current());
  }, [nodeId, retryLastTurn]);

  const handleRetryTurnOnModel = useCallback((userIdx: number, modelId: string) => {
    // A model picked in the retry menu is the user's choice: it wins over a model change an agent queued.
    retryLastTurn(nodeId, userIdx, { ...consumeBindingMetaRef.current(), modelId, manualModelSelection: true });
  }, [nodeId, retryLastTurn]);

  const handleRunAgain = useCallback((userIdx: number) => {
    rerunLastTurn(nodeId, userIdx, consumeBindingMetaRef.current());
  }, [nodeId, rerunLastTurn]);

  const handleContinueTurn = useCallback(() => {
    resumeLastTurn(nodeId, consumeBindingMetaRef.current());
  }, [nodeId, resumeLastTurn]);

  const handleDeclineContinuation = useCallback(() => declineAutoContinue(nodeId), [nodeId, declineAutoContinue]);

  // --- In-place edit state ---
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);

  const handleEditStart = useCallback((messageId: string) => {
    setEditingMessageId(messageId);
  }, []);

  const handleEditCancel = useCallback(() => {
    setEditingMessageId(null);
  }, []);

  // A save resends from the edited message, so its Edit button stays away
  // while the turn runs: the composer takes focus in the commit that closes
  // the field (ST-10). Esc and Cancel go back to Edit (MessageBlock).
  const editSavedRef = useRef(false);
  const handleEditSave = useCallback((messageIndex: number, newText: string) => {
    // Refused while a turn runs: the field stays open with the edit in it.
    if (!editAndResend(nodeId, messageIndex, newText, consumeBindingMetaRef.current())) return;
    editSavedRef.current = true;
    setEditingMessageId(null);
  }, [nodeId, editAndResend]);
  useLayoutEffect(() => {
    if (editingMessageId || !editSavedRef.current) return;
    editSavedRef.current = false;
    focusPaneComposer(scrollRef.current);
  }, [editingMessageId, scrollRef]);

  // DESIGN-v2 §2.8 T3: chips a check-in's post offered are check-in material. One only fills the
  // composer for the user to read and send (never sends, never branches), and the message then
  // says it replies to that post (metaAgentContext.refs), so its turn starts in Ask (T4).
  const followUpsPostId = useMemo(() => {
    const source = n?.followUpsSourceMessageId;
    if (source) {
      if (companionPostRunId(source)) return source;
      return n?.messages.find((m) => m.id === source)?.companionPost ? source : null;
    }
    const lastAssistant = n?.messages.findLast((m) => m.role === 'assistant');
    return lastAssistant && (lastAssistant.companionPost || companionPostRunId(lastAssistant.id)) ? lastAssistant.id : null;
  }, [n?.followUpsSourceMessageId, n?.messages]);
  const fillFromPostChip = useCallback((question: string, postId: string) => {
    persistComposerDraft({ value: question, mentions: [] }, latestQuotedTextRef.current);
    noteCompanionPostReply(nodeId, postId);
    inputRef.current?.focus();
  }, [nodeId, persistComposerDraft]);
  // DESIGN-v2 D8: quoting, commenting on or replying to a selection inside a post carries its text,
  // check-in material, so the message that sends it replies to that post (refs `post`, §2.8 T4).
  const notePostSelection = (range?: Range, anchorMessageId?: string): void => {
    const messageId = anchorMessageId ?? (range ? findMessageIdForRange(range) : undefined);
    if (!messageId) return;
    const message = nLatestRef.current?.messages.find((m) => m.id === messageId);
    if (message?.role === 'assistant' && (message.companionPost || companionPostRunId(message.id))) noteCompanionPostReply(nodeId, message.id);
  };

  const handleContinueFollowUp = useCallback((question: string) => {
    if (followUpsPostId) {
      fillFromPostChip(question, followUpsPostId);
      return;
    }
    sendBesideComposerRef.current(question, null);
  }, [followUpsPostId, fillFromPostChip]);

  const handleBranchFollowUp = useCallback((question: string) => {
    if (followUpsPostId) {
      fillFromPostChip(question, followUpsPostId);
      return;
    }
    if (composerBranchesOff) {
      sendBesideComposerRef.current(question, null);
      return;
    }
    branchBesideComposerRef.current(question, undefined, { anchorMessageId: n?.followUpsSourceMessageId });
  }, [composerBranchesOff, n?.followUpsSourceMessageId, followUpsPostId, fillFromPostChip]);

  // Not offered at all when branches are off (see onBranchFromMessage below).
  const handleBranchFromMessage = useCallback((messageId: string) => {
    prepareBranchScroll();
    void createBlankChild(nodeId, { anchorMessageId: messageId }).catch(() => {});
  }, [createBlankChild, nodeId, prepareBranchScroll]);

  const innerWrap = useMemo<React.CSSProperties>(
    () => (
      contentMaxWidth != null
        ? { maxWidth: contentMaxWidth, marginLeft: 'auto', marginRight: 'auto', width: '100%' }
        : { width: '100%' }
    ),
    [contentMaxWidth],
  );

  const dictationBase = n && !n.deletedAt && !readOnly && !composerDisabled && !n.pendingPermission && !runPermission
    ? workspaceBackendApiBase(n.projectId) : undefined;
  const dictation = useDictationControls({ base: dictationBase, focused: isFocused, focusedPane,
    editorRef: inputRef, send: () => void onSubmit(), phone, shortcut: prefs.dictationShortcut, language: prefs.dictationLanguage });
  const listening = dictation.listening;
  // The CRs this chat follows, read again when a turn ends or a wake arrives.
  // Not in an embedded chat (the Michi panel's, a Space's): no Review opens beside it.
  // Where a message joins the running reply by itself (paneCapabilities midReply), it goes once the reply has
  // begun: until then its turn takes no input. Each batch is tried once; refused, it waits as any queued one.
  const replyBegun = n?.messages.some((m) => m.role === 'assistant' && m.streaming && !!(m.blocks?.length || m.toolCalls.length || m.text)) === true;
  const joining = capabilities?.midReply === 'steer' && n && replyBegun
    ? queueSteer(n.pendingQueued ?? [], slashEntries, steersRunningTurn(n), !!n.queueErrored, steeringQueued)?.ids.join('\n') ?? '' : '';
  const joinTriedRef = useRef('');
  const steerQueuedRef = useRef<((queueIds: readonly string[], byItself?: boolean) => Promise<void>) | null>(null);
  useEffect(() => {
    if (!joining || joinTriedRef.current === joining) return;
    joinTriedRef.current = joining;
    void steerQueuedRef.current?.(joining.split('\n'), true);
  }, [joining]);

  if (!n) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--term-surface)',
          borderRight: '1px solid var(--term-line)',
          minWidth: 0,
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--term-muted)',
          fontSize: 'var(--fs-sm)',
        }}
      >
        — empty pane —
      </div>
    );
  }

  // A node can become `deletedAt` while this pane is still open — e.g. it was
  // deleted in another tree/tab, or a backend sync flipped the flag. The tree
  // and sidebar already hide trashed nodes; render a placeholder instead of the
  // chat surface + composer so a lingering pane can't keep chatting with a
  // deleted node. The reactive pane prune (chatStore) closes the pane shortly
  // after; this is the render-time backstop.
  if (n.deletedAt) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--term-surface)',
          borderRight: '1px solid var(--term-line)',
          minWidth: 0,
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--term-muted)',
          fontSize: 'var(--fs-sm)',
          gap: 4,
        }}
      >
        <div>— this conversation was deleted —</div>
      </div>
    );
  }

  const currentMode = n.currentModeId
    ? availableModes.find((m) => m.id === n.currentModeId)
    : undefined;

  /**
   * Steers queued messages into the running turn as the one message they would be sent as.
   * byItself: nobody pressed Steer, so a refusal says nothing; the queue's caption tells when they go.
   */
  const steerQueued = async (queueIds: readonly string[], byItself = false) => {
    const ids = new Set(queueIds);
    const batch = (nLatestRef.current?.pendingQueued ?? []).filter((queued) => ids.has(queued.id));
    const message = composeQueuedBatch(batch);
    if (!message || batch.length !== ids.size || batch.some((queued) => queued.steering) || steeringQueued) return;
    setSteeringQueued(true);
    const { quotes, comments, payload } = message;
    // While the reply still runs, what was not taken waits for its end. Once it has ended the store sends it as
    // the next message, or the paused queue says why it waits.
    const stillRunning = () => nLatestRef.current?.status === 'streaming';
    const remain = ` The ${batch.length > 1 ? 'messages remain' : 'message remains'} queued.`;
    try {
      const accepted = await steerMessage(nodeId, message.text, {
        // The wire names the last entry: a later request can name the same one only for a part of this batch,
        // so a late receipt never takes an entry that no request carried.
        queueId: batch[batch.length - 1].id,
        displayText: message.displayText,
        userMetadata: {
          // One quote has one structured source; several stay framed in the text.
          ...(quotes.length === 1 ? { quotedText: quotes[0].text, ...(quotes[0].source ? { quoteSource: quotes[0].source } : {}) } : {}),
          ...(comments.length ? { comments: comments as unknown as Array<Record<string, unknown>> } : {}),
          attachments: payload.attachments.length ? payload.attachments.map((attachment) => ({ ...attachment })) : undefined,
        },
      }, batch.map((queued) => queued.id));
      if (!accepted && !byItself && stillRunning()) toast.error(`Steer was not accepted.${remain}`);
    } catch (error) {
      if (!byItself) toast.error(error instanceof Error ? error.message : `Steer failed.${stillRunning() ? remain : ''}`);
    } finally {
      setSteeringQueued(false);
    }
  };
  steerQueuedRef.current = steerQueued;

  // An unsent message back in the composer (a rejected send, a dequeued one)
  // brings its attachments, comments and / pick, in front of the draft's own.
  const restoreUnsentExtras = (unsent: { attachments: PanePendingAttachment[]; comments?: readonly PendingComment[]; slash?: SlashPick }) => {
    if (unsent.slash) slashPickRef.current = unsent.slash;
    setPendingAttachments((current) => [
      ...unsent.attachments,
      ...current.filter((attachment) => !unsent.attachments.some((restored) => restored.absPath === attachment.absPath)),
    ]);
    for (const comment of unsent.comments ?? []) addPendingComment(nodeId, comment.quotedText, comment.body, comment.source);
  };

  async function onSubmit(branchRequested = false) {
    if (!n) return;
    if (savingAssistantModel || composerDisabled) return;
    // An image the model can't read holds the send, Enter and Branch included (UX-RV-02).
    if (attachmentBlock) return;
    // The assistant's conversation sends a branch request to itself.
    const forceBranch = branchRequested && !composerBranchesOff;
    const submitDraft = latestDraftRef.current;
    // A pending Michi handoff rides on this send as (the start of) its quote.
    // So do the ⌘J assistant's attachments and page context, framed on the
    // wire as attached context rather than a selection from a reply.
    const assistantContext = pendingAssistantContext(nodeId);
    const submitQuoteSource = assistantContext ? ATTACHED_QUOTE_SOURCE : latestQuoteSourceRef.current;
    const submitQuotedText = mergeContextQuote(assistantContext, latestQuotedTextRef.current?.trim() || null);
    // Expand mention chips back to wire-format tokens (`@node:<id>` for nodes,
    // `@<name>` for artifacts) before any downstream parsing — fanout, branch
    // prefix stripping, etc. all see the wire string, not the chip-display.
    const raw = expandMentions(submitDraft.value, submitDraft.mentions).trim();
    const pending = n.pendingComments ?? [];
    // Comment-only sends are allowed: empty text is fine as long as there's
    // at least one pending comment to flush. Attachment-only sends are also
    // allowed.
    if (!raw && pending.length === 0 && pendingAttachments.length === 0) return;
    const slashPick = slashPickRef.current ?? undefined;
    slashPickRef.current = null;
    // A skill row picked for the name of one of Michi's own commands (/explore,
    // /branch) runs the skill, so neither command reads the text.
    const skillPicked = resolveSlashRun(raw, [], pickedSlashEntry(slashPick, slashRuntimeId))?.kind === 'skill';
    clearComposerDraft();
    // A phone composer rests as one row again once the message is on its way;
    // a desktop one lets its height settle to the emptied field. The field
    // empties a frame later (the draft store commits on the next frame).
    // Leaving a phone field lowers the keyboard; the send glide then rides it.
    const loweredKeyboard = composerHandle.current?.settle() ?? false;
    noteKeyboardSend(loweredKeyboard);
    const attachmentsForSend = pendingAttachments.map(p => ({ name: p.name, absPath: p.absPath, relPath: p.relPath }));
    // Attachments stay scoped to this turn — the agent reads them via the
    // [Attached files: …] sentinel appended below. We deliberately do NOT
    // promote them to workspace artifacts: that registered every uploaded image
    // as a workspace-level context row, which the first-turn manifest then
    // advertised to *every other* conversation in the workspace, so sibling
    // threads kept reading unrelated screenshots.
    setPendingAttachments([]);

    // Fanout commands (`/fan topic1, topic2`) bypass the normal pipeline. The
    // parser requires text so it short-circuits on comment-only sends
    // automatically; we still guard explicitly so the intent is readable.
    if (raw && !composerBranchesOff && !skillPicked) {
      const fanout = parseFanoutCommand(raw);
      if (fanout) {
        if (!fanout.topics.length) return;
        const lastAssistantId = [...(n.messages ?? [])].reverse().find((m) => m.role === 'assistant')?.id;
        await fanoutBranches(nodeId, fanout.topics, { anchorMessageId: lastAssistantId }, consumeBindingMeta());
        return;
      }
    }

    const { branched: slashRequested, text } = raw && !skillPicked
      ? stripBranchPrefix(raw)
      : { branched: false, text: raw };
    const slashBranched = slashRequested && !composerBranchesOff;

    // With comment-only enabled, `text` can legitimately be empty. Only bail
    // when there's nothing outgoing at all (no comments AND no text AND no
    // attachments).
    if (!text && pending.length === 0 && attachmentsForSend.length === 0) return;
    // Resumed from Michi: if the runtime cannot load the session, its restart
    // starts from these. A branch forks from this node instead.
    // The handoff goes with this send; the stored Michi lines shrink to the last answer.
    noteAssistantContextSent(nodeId);

    // Compute commentBlock BEFORE the queue branch so it can be folded into
    // the queue payload. quotedText is already captured in scope from the
    // pre-clear draft snapshot.
    const commentBlock = pending.length > 0 ? formatCommentsBlock(pending) : null;
    const queuedQuote = submitQuotedText;

    // Streaming + plain Enter (no force, no slash-branch) → queue path.
    // Branch button still bypasses (forceBranch=true) and calls
    // createChildChat as before. Pending-comment-only sends also queue
    // during streaming (text empty, but comments exist) — otherwise they
    // would fall through to sendMessage on a streaming node and the
    // chatStore guard would no-op them with a console warning.
    if (
      streaming &&
      !forceBranch &&
      !slashBranched &&
      (text || attachmentsForSend.length > 0 || pending.length > 0)
    ) {
      const queueId = `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      queueMessage(nodeId, {
        id: queueId,
        value: submitDraft.value,           // literal text (chip labels intact)
        mentions: [...submitDraft.mentions],
        attachments: attachmentsForSend.map(a => ({ ...a })),
        quotedText: queuedQuote ?? undefined,
        ...(queuedQuote && submitQuoteSource ? { quoteSource: submitQuoteSource } : {}),
        commentBlock: commentBlock ?? undefined,
        ...(pending.length ? { comments: pending.map(comment => ({ ...comment })) } : {}),
        ...(slashPick ? { slash: slashPick } : {}),
        queuedAt: Date.now(),
      });
      // Comments were folded into the queue entry — clear them off the node
      // so they don't double-fire when the next idle send runs.
      if (pending.length > 0) clearPendingComments(nodeId);
      // A message written while a question waits answers it in the chat: the
      // question is skipped (its card says Answered in chat) and, where the
      // runtime takes a message mid-turn, the message goes now instead of
      // after the reply (owner, 2026-11-24, Q02).
      const asking = nLatestRef.current?.pendingUserInput;
      if (asking && !asking.resolved) {
        markAskAnsweredInChat(nodeId, asking.requestId);
        void skipUserInputRequest(nodeId, text).then((skipped) => {
          const node = nLatestRef.current;
          if (!skipped || !steersRunningTurn(node)) return;
          window.setTimeout(() => {
            if (nLatestRef.current?.pendingQueued?.some((queued) => queued.id === queueId && !queued.steering)) void steerQueued([queueId]);
          }, 0);
        });
      }
      return;
    }

    const baseFinal = joinMessageParts(commentBlock, submitQuotedText, text, submitQuoteSource);
    const finalText = appendAttachmentsSentinel(baseFinal, attachmentsForSend);
    if (pending.length > 0) clearPendingComments(nodeId);

    // The wire payload (`finalText`) carries the flattened quote + sentinel.
    // The optimistic user message renders only the bare prose plus structured
    // quotedText / attachments / comments, so the bubble can show them as modules.
    const meta = {
      // The store puts the rejected text back in front of the draft.
      rejectedDraft: { ...submitDraft, quotedText: submitQuotedText ?? undefined, ...(submitQuoteSource ? { quoteSource: submitQuoteSource } : {}) },
      onRejected: () => restoreUnsentExtras({ attachments: pendingAttachments, comments: pending, slash: slashPick }),
      quotedText: submitQuotedText ?? undefined,
      ...(submitQuotedText && submitQuoteSource ? { quoteSource: submitQuoteSource } : {}),
      attachments: attachmentsForSend.length > 0 ? attachmentsForSend.map(a => ({ ...a })) : undefined,
      comments: pending.length > 0 ? pending.map(c => ({ ...c })) : undefined,
      displayText: text,
      mentions: submitDraft.mentions.length > 0
        ? submitDraft.mentions.map(m => ({ kind: m.kind, refId: m.refId, label: m.label }))
        : undefined,
      ...(slashPick ? { slash: slashPick } : {}),
      ...(slashRuntimeId ? { slashRuntimeId } : {}),
      // Per-node runtime binding: pass resolved binding to ensureSession
      // so it uses the right runtime/model/effort instead of the global config.
      ...consumeBindingMeta(),
    };

    // Comment-only sends do not branch: branching semantics tie to the user's
    // current turn, and flushing pending reply-to-selection comments is the
    // opposite of starting a new line of inquiry.
    const shouldBranch =
      !!text && shouldBranchOnSubmit({ forceBranch, slashBranched, streaming });
    if (shouldBranch) {
      // Keep the user on the current pane — the branch streams in the
      // background and appears in the sidebar / Map (see createChildChat).
      prepareBranchScroll();
      await createChildChat(nodeId, finalText, meta, { focus: false });
    } else {
      sendMessage(nodeId, finalText, meta);
    }
  }

  const canAttach = !attachmentRestricted && (!!getElectron()?.chooseFiles || !!activeProject);
  // Held before the send: images the next send's model can't read (its catalog says so).
  const attachmentBlock = composerAttachmentBlock(resolvedBinding, agentStatus, providerModels, catalogProviders, pendingAttachments);
  const switchModelFrom = (trigger: HTMLButtonElement, keyboard: boolean) => openModelMenu(switchModelAnchor(trigger, keyboard));
  const sendDisabledBase = !draftHasText
    && pendingAttachments.length === 0
    && (n.pendingComments?.length ?? 0) === 0;
  const sendDisabled = sendDisabledBase || savingAssistantModel || composerDisabled;

  const planStep = multiModelBranch && failedPlanStep(n) ? multiModelBranch : undefined;
  // composerEmpty mirrors the same predicate used in the onSubmit early-return above.
  const composerEmpty = sendDisabledBase;
  const pendingQueued = n.pendingQueued ?? [];
  const steerTarget = queueSteer(pendingQueued, slashEntries,
    steersRunningTurn(n),
    !!n.queueErrored, steeringQueued);
  // A phone steers from the queue's caption, away from Stop; a wider window beside Stop.
  const steerAction = steerTarget
    ? { busy: steerTarget.busy, onSteer: () => void steerQueued(steerTarget.ids) }
    : undefined;
  // A failed turn's Retry or Resume is its failure line's (MessageBlock ErrorTail): the plate stays Send.
  const sendMode: PaneComposerSendMode = composerEmpty && streaming ? 'stop' : 'send';

  const PANE_DRAG_MIME = 'application/x-michi-pane-id';

  const handlePaneDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(PANE_DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const next: 'left' | 'right' = e.clientX < r.left + r.width / 2 ? 'left' : 'right';
    // dragOver fires ~60 Hz; gate setState so an unchanged side doesn't
    // re-render the whole pane (MessageBlock + composer) every tick.
    setPaneDropSide((cur) => (cur === next ? cur : next));
  };
  const handlePaneDragLeave = (e: React.DragEvent) => {
    // Ignore leaves into descendants
    if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) return;
    setPaneDropSide(null);
  };
  const handlePaneDrop = (e: React.DragEvent) => {
    const fromId = e.dataTransfer.getData(PANE_DRAG_MIME);
    setPaneDropSide(null);
    if (!fromId || fromId === nodeId) return;
    e.preventDefault();
    reorderPane(fromId, nodeId);
  };
  const composerShell: PaneComposerParts['shell'] = {
    ref: composerHandleRef,
    onInputActivity: () => prewarmSession?.(nodeId),
    position: 'absolute',
    contentMaxWidth: contentMaxWidth ?? null,
    dragHover,
    toolbarRef: composerToolbarRef,
    recededSurface: paneReceded ? paneSurface : undefined,
    onKeyboardLift: setComposerLift,
    onDragEnter: (e: React.DragEvent<HTMLDivElement>) => {
      // Always preventDefault so the browser doesn't navigate to a
      // dropped file in pure-browser dev mode.
      e.preventDefault();
      e.stopPropagation();
      if (!canAttach) return;
      setDragHover(true);
    },
    onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (!canAttach) return;
      e.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      // Ignore leaves into our own descendants — only clear when truly leaving.
      if (composerHandle.current?.el?.contains(e.relatedTarget as Node | null)) return;
      setDragHover(false);
    },
    onDrop: (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setDragHover(false);
      void handleDrop(e);
    },
    preBlocks: (
    <>
      {typeof composerPreBlocks === 'function' ? composerPreBlocks(draftHasText) : composerPreBlocks}
      {dictation.notice}
      <ChatCommandResult result={n.commandResult} onDismiss={dismissCommandResult} />
      <UploadProgressBar progress={uploadProgress} />
      <PaneComposerPreBlocks
        node={n}
        quoteMaxLines={prefs.quoteMaxLines}
        quotedText={quotedText}
        pendingAttachments={pendingAttachments}
        workspaceId={activeProject?.id}
        slashEntries={slashEntries}
        steeringQueued={steeringQueued}
        steer={phone ? steerAction : undefined}
        onSendQueuedNow={() => sendQueuedNow(nodeId)}
        onRestoreQueued={(queueId) => {
          // Restore the entry to the composer so the user can edit or
          // branch it, in front of what was typed since, as a rejected
          // send comes back. Order: read entry, splice from queue, populate draft.
          const entry = (n.pendingQueued ?? []).find((x) => x.id === queueId);
          if (!entry) return;
          dequeueMessage(nodeId, queueId);
          const legacyCommentPrefix = !entry.comments?.length && entry.commentBlock ? entry.commentBlock + '\n\n' : '';
          const restored = mergeComposerDraft(
            { ...prependToDraft(legacyCommentPrefix, { value: entry.value, mentions: entry.mentions }),
              quotedText: entry.quotedText, quoteSource: entry.quoteSource },
            { ...latestDraftRef.current, quotedText: latestQuotedTextRef.current ?? undefined, quoteSource: latestQuoteSourceRef.current },
          );
          if (restored) persistComposerDraft(restored, restored.quotedText ?? null, restored.quoteSource ?? null);
          restoreUnsentExtras({
            attachments: entry.attachments.map((a, idx) => ({
              id: `att-restored-${Date.now()}-${idx}`,
              name: a.name,
              absPath: a.absPath,
              relPath: a.relPath,
            })),
            comments: entry.comments,
            slash: entry.slash,
          });
          requestAnimationFrame(() => inputRef.current?.focus());
        }}
        onEditPendingComment={(commentId, body) => editPendingComment(nodeId, commentId, body)}
        onRemovePendingComment={(commentId) => removePendingComment(nodeId, commentId)}
        onDismissQuote={() => setQuotedText(null)}
        onRemovePendingAttachment={removePendingAttachment}
        attachmentBlock={attachmentBlock}
        onSwitchModel={streaming || !modelSwitcher ? undefined : switchModelFrom}
      />
    </>
    ),
  };
  const composerField = (placeholder?: string) => (
    <div style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex' }}>
      <LazyMentionEditor
        ref={inputRef}
        placeholder={listening && !phone ? "Listening…" : draftHasText ? undefined : placeholder}
        value={draft.value}
        mentions={draft.mentions}
        onChange={setDraft}
        className="hide-sb"
        artifacts={mentionContexts}
        pageScope={mentionPageScope}
        getMentionCandidates={getMentionCandidates}
        currentNodeId={nodeId}
        slashEntries={slashEntries}
        onSlashOpen={loadSlashCatalog}
        onSlashPick={(entry) => { slashPickRef.current = entry ? { entry, runtimeId: slashRuntimeId } : null; }}
        availableModes={agentSwitcher ? availableModes : undefined}
        currentModeId={n.currentModeId}
        onSwitchAgent={(modeId) => { if (agentSwitcher) switchAgent(nodeId, modeId).catch(() => {}); }}
        onSubmit={({ branch, steer }) => {
          if (dictation.active) { void dictation.finishAndSend(); return; }
          if (steer && composerEmpty && steerTarget && !steerTarget.busy) void steerQueued(steerTarget.ids);
          else void onSubmit(branch);
        }}
        onPaste={(e) => { void handlePaste(e as unknown as React.ClipboardEvent<HTMLTextAreaElement>); }}
      />
    </div>
  );
  const composerActions = (
    <PaneComposerActions
      dictation={composerDisabled ? undefined : dictation.button}
      steer={phone ? undefined : steerAction}
      allowBranch={!composerBranchesOff}
      draftHasText={draftHasText}
      sendMode={sendMode}
      streaming={streaming}
      sendDisabled={sendDisabled}
      sendBlockedReason={attachmentBlock ? ATTACHMENT_BLOCK_SEND_TIP : undefined}
      onBranch={() => void onSubmit(true)}
      onSend={dictation.submitOr(() => void onSubmit())}
      onStop={() => cancelStream(nodeId)}
      contextUsagePercentage={composer ? undefined : n.contextUsagePercentage}
      usageSummary={n.usageSummary}
      stopHint={claudeWorkflowRunning ? 'Also stops the running workflow.' : undefined}
    />
  );

  const bottomRoom = `calc(${composerMounted ? composerRoom + COMPOSER_CLEARANCE : COMPOSER_BOTTOM_INSET}px + var(${DOCK_ROOM_VAR}, 0px))`;

  return (
    <div
      data-node-id={nodeId}
      className="terminal-pane"
      data-density={messageDensity(prefs.sidebarDensity)}
      onMouseDown={embedded ? undefined : () => {
        focusPane(nodeId);
        setFocusedNodeId(nodeId);
      }}
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes(PANE_DRAG_MIME)) return;
        handleDragEnter(e);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(PANE_DRAG_MIME)) {
          handlePaneDragOver(e);
          return;
        }
        handleDragOver(e);
      }}
      onDragLeave={(e) => {
        if (e.dataTransfer.types.includes(PANE_DRAG_MIME)) {
          handlePaneDragLeave(e);
          return;
        }
        handleDragLeave(e);
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes(PANE_DRAG_MIME)) {
          handlePaneDrop(e);
          return;
        }
        void handleDrop(e);
      }}
      style={paneShellStyle}
    >
      {(n.spawnedByAgent || n.multiModelRunId) && (
        <div
          data-testid="pane-spawn-banner"
          style={{
            padding: '6px 14px',
            background: 'var(--term-mauve-f)',
            borderBottom: '1px solid var(--term-line)',
            fontSize: 'var(--fs-sm)',
            color: 'var(--term-mauve)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <BranchIcon size="sm" style={{ flexShrink: 0 }} />
          <span style={{ letterSpacing: 'var(--ls-wide)', flex: 1, minWidth: 0 }}>
            {n.multiModelRunId
              ? n.freshContext ? 'multi-model branch · fresh context, prompt only' : `multi-model branch${parentTitle ? ` · inherits ${parentTitle}` : ''}`
              : `spawned by agent${parentTitle ? ` · inherits ${parentTitle}` : ''}`}
          </span>
          {n.multiModelRunId && multiModelBranch && (
            <button
              type="button"
              className="t-hover-fg t-rest-ink"
              data-testid="pane-open-plan"
              onClick={multiModelBranch.openPlan}
              style={{
                flexShrink: 0,
                // A larger target on a phone, without a taller banner.
                padding: phone ? '8px 10px' : '2px 6px',
                margin: phone ? '-8px -10px' : '-2px -6px',
                border: 'none',
                '--rest-ink': 'var(--term-mauve)',
                font: 'inherit',
                fontWeight: 600,
                letterSpacing: 'var(--ls-wide)',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              } as React.CSSProperties}
            >
              Open plan
            </button>
          )}
        </div>
      )}
      {n.temporary && <TemporaryChatNote contentMaxWidth={contentMaxWidth ?? null} />}

      <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {!readOnly && <SelectionActions
          containerRef={scrollRef}
          branchAs={branchesOff ? 'new-chat' : 'branch'}
          branchModel={branchesOff ? undefined : { binding: resolvedBinding, agentStatus,
            connectionId: backendConnectionIdForWorkspace(n.projectId) }}
          onBranch={(q, p, anchorMessageId, _range, _context, branchSelection) => {
            if (branchesOff) return askInNewChat(q, p);
            branchBesideComposer(formatQuotedMessage(q, p), { quotedText: q, displayText: p, branchSelection }, { anchorMessageId });
          }}
          onComment={(q, body, range) => {
            notePostSelection(range);
            addPendingComment(nodeId, q, body);
          }}
        />}
      <div
        aria-hidden
        data-pane-band="top"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: PANE_TOP_FADE,
          // The pane's surface as its recede leaves it: the band hides
          // content behind the pane's own colour, so it sinks with the body
          // instead of standing out as a lighter strip (usePaneShellStyle).
          background: paneSurface,
          transition: 'background-color var(--t-soft) var(--t-ease)',
          maskImage: 'linear-gradient(to bottom, black, transparent)',
          WebkitMaskImage: 'linear-gradient(to bottom, black, transparent)',
          pointerEvents: 'none',
          zIndex: 2,
        }}
      />
      <div
        ref={scrollRef}
        {...transcriptScroll.handlers}
        className="term-scrollbar terminal-pane__transcript"
        data-density={messageDensity(prefs.sidebarDensity)}
        style={{
          flex: 1,
          overflowY: 'auto',
          overflowAnchor: 'none',
          // Sides + top scale with density (index.css); bottom always reserves clearance for
          // the floating composer (~card height + 12px gutter on each side, plus a
          // bit extra for the optional quote bar) so the last message can scroll
          // above the card instead of being trapped behind it.
          // The top also clears the pane-top fade overlay, so the first
          // message is not drawn under it while the pane is scrolled to top.
          ['--pane-top-fade' as string]: `${PANE_TOP_FADE}px`,
          paddingTop: 'calc(var(--pane-top-fade) + var(--pane-pad-top))',
          paddingLeft: 'var(--pane-gutter)',
          paddingRight: 'var(--pane-gutter)',
          // Reserve clearance equal to the measured composer height + the
          // card's bottom inset + the tail gap, so the last line of content
          // scrolls clear of the card rather than resting against it.
          // A docked phone selection can add room below it (SelectionActions).
          paddingBottom: bottomRoom,
          // Reduce motion's 0.01ms global transition would delay the room
          // until after the layout effect scrolls to the new bottom.
          transitionProperty: 'none',
          // What the composer and the top fade cover is not shown: a block
          // opened under the composer scrolls clear of it (agentBlockMotion).
          scrollPaddingTop: PANE_TOP_FADE,
          scrollPaddingBottom: bottomRoom,
          fontSize: 'var(--pane-font-size)',
          lineHeight: 'var(--pane-leading)',
          color: 'var(--term-fg)',
        }}
      >
        <ChatBlocksHostContext.Provider value={chatBlocksHost}>
        <ReplyQuoteEditContext.Provider value={replyQuoteEdit}>
        <ToolPathRootsContext.Provider value={toolPathRoots}>
        <PaneReadingContext.Provider value={paneReading}>
        <FindQueryContext.Provider value={findFolds.query}>
        <CommandOutputQuoteContext.Provider value={quoteCommandOutput}>
        {transcriptHeader != null && <div data-pane-transcript-header style={innerWrap}>{transcriptHeader}</div>}
        <PaneMessageList
          node={shownNode ?? n}
          messageTimes={capabilities?.messageTimes}
          usage={capabilities?.usage}
          threadTurns={capabilities?.threadTurns}
          unreadFrom={unreadStart?.firstId}
          mountFrom={mount.from}
          loadingOlder={loadingOlder}
          onLoadOlder={loadOlder}
          mergeSources={mergeSources}
          prefs={listPrefs}
          quiet={quiet}
          contentStyle={innerWrap}
          streaming={streaming}
          onRetryTurn={handleRetryTurn}
          onRetryTurnOnModel={handleRetryTurnOnModel}
          retryModels={retryModelOptions}
          onRunAgain={handleRunAgain}
          onContinueTurn={handleContinueTurn}
          onContinueFollowUp={handleContinueFollowUp}
          onBranchFollowUp={capabilities?.branch === 'selection' ? undefined : handleBranchFollowUp}
          followUpsDisabled={false}
          anchorsByMessage={anchorsByMessage}
          onOpenBranch={handleOpenBranch}
          branchQuote={branchQuote}
          onOpenQuoteOrigin={handleOpenQuoteOrigin}
          onMentionClick={handleMentionClick}
          onBranchFromMessage={composerBranchesOff ? undefined : handleBranchFromMessage}
          contextNames={contextNamesSet}
          editingMessageId={editingMessageId}
          onEditStart={handleEditStart}
          onEditSave={handleEditSave}
          onEditCancel={handleEditCancel}
          onTestConnection={handleTestConnection}
          onDeclineContinuation={handleDeclineContinuation}
          readOnly={readOnly}
          planStep={planStep}
        />
        </CommandOutputQuoteContext.Provider>
        </FindQueryContext.Provider>
        </PaneReadingContext.Provider>
        </ToolPathRootsContext.Provider>
        </ReplyQuoteEditContext.Provider>
        </ChatBlocksHostContext.Provider>
      </div>
      {phone && (
        <TranscriptScrubber
          scrollRef={scrollRef}
          messages={userMessages}
          hasOlder={Boolean(n.historyBefore) || mount.from > 0}
          top={PANE_TOP_FADE + 6}
          bottom={(composerMounted ? composerRoom + COMPOSER_CLEARANCE : COMPOSER_BOTTOM_INSET) + 8}
          onScrub={handleScrub}
        />
      )}
      <MergeBanner nodeId={nodeId} />
      <AnimatePresence initial={false} mode="wait">
      {n.pendingPermission ? (
        <PermissionSlot key="permission" room={composerHeight + 12} onLeave={recordSlotSwap}>
          <PermissionBanner
            permission={n.pendingPermission}
            copy={permissionCopy(n.pendingPermission, permissionTool(n.messages, n.pendingPermission.toolCallId), activeProject?.cwd)}
            onRespond={(optionId) => { returnFromPermission(); resolvePermission(nodeId, optionId); }}
            contentStyle={innerWrap}
          />
        </PermissionSlot>
      ) : runPermission ? (
        <PermissionSlot key="permission" room={composerHeight + 12} onLeave={recordSlotSwap}>
          <PermissionBanner
            key={runPermission.key}
            permission={runPermission.permission}
            error={runPermission.error}
            onRespond={(optionId) => { returnFromPermission(); runPermission.respond(optionId); }}
            contentStyle={innerWrap}
          />
        </PermissionSlot>
      ) : readOnly ? null : (
      <ComposerSlot key="composer">
      <div
        aria-hidden
        data-pane-band="bottom"
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          // On a phone the strip also runs under the card and fades out 24px
          // above it (below COMPOSER_TAIL_GAP, so settled text is never dimmed),
          // softening text that scrolls under the card's top edge.
          height: phone ? COMPOSER_BOTTOM_INSET + composerRoom + COMPOSER_TOP_FADE : 12,
          background: paneSurface,
          transition: 'background-color var(--t-soft) var(--t-ease)',
          ...(phone ? {
            maskImage: `linear-gradient(to top, black calc(100% - ${COMPOSER_TOP_FADE}px), transparent)`,
            WebkitMaskImage: `linear-gradient(to top, black calc(100% - ${COMPOSER_TOP_FADE}px), transparent)`,
          } : null),
          zIndex: 1,
          pointerEvents: 'none',
        }}
      />
      {composer ? composer({ shell: composerShell, field: composerField, actions: composerActions, onAttach: canAttach ? () => void onPickFile() : undefined,
        onStop: streaming ? () => cancelStream(nodeId) : undefined, dropRef: composerDropRef }) : (
      <ComposerShell
        {...composerShell}
        collapsible
        hasContent={draftHasText}
        holdOpen={!!agentMenu || !!modelMenu || dictation.phase !== 'idle' || !!dictation.error}
        collapsedHint={listening ? "Listening…" : "Reply…"}
        input={composerField()}
        toolbarLeft={
          <PaneComposerToolbarLeft
            canAttach={canAttach}
            // Spaces uses the shared context controls; the global assistant keeps its restricted toolbar.
            contextTools={!isAssistantConversation || spacesAssistant}
            enableAgentChip={!isAssistantConversation && agentSwitcher}
            toolbarTier={toolbarTier}
            currentMode={currentMode}
            currentModeId={n.currentModeId ?? undefined}
            availableModesCount={availableModes.length}
            modesSupported={modesSupported}
            agentStatus={agentStatus}
            onPickFile={() => void onPickFile()}
            onInsertMentionTrigger={insertMentionTrigger}
            onOpenAgentMenu={openAgentMenu}
            agentMenuOpen={!!agentMenu}
          />
        }
        toolbarRight={
          <>
          {permissionControl && capabilities?.permission !== false && !permissionPreferences.global && <ComposerPermissionControl apiBase={workspaceBackendApiBase(n.projectId)}
            mode={effectiveChatPermissionChoice(permissionPreferences, n)}
            runtimeIds={[resolvedBinding.runtime]} approveForMeRuntimeIds={approveForMeRuntimeIds(agentStatus)} fullAccess={declaredFullAccess(agentStatus)}
            compact={toolbarTier > 0} disabled={streaming || permissionPreferences.loading}
            disabledReason={streaming ? 'Available when the reply ends' : undefined}
            yoloRestartHint={claudeWorkflowRunning ? 'Claude restarts on your next message, which stops the running workflow.' : undefined}
            onChange={(mode) => setChatPermissionMode(nodeId, mode)} />}
          {modelSwitcher && <ComposerModelTrigger
            toolbarTier={toolbarTier}
            markOnly={toolbarTier > 0}
            agentStatus={agentStatus}
            resolvedBinding={resolvedBinding}
            runningBinding={runningBinding}
            catalogCapabilities={catalogCapabilities}
            providerModels={providerModels}
            providers={catalogProviders}
            isStreaming={false}
            locked={isAssistantConversation && !currentAssistant}
            modelMenuOpen={!!modelMenu}
            onOpenModelMenu={openModelMenu}
            switchHint={claudeWorkflowRunning ? 'Switching the model also stops the running workflow.' : undefined}
            ultracode={ultracode}
            serviceTier={serviceTier}
          />}
          {composerActions}
          </>
        }
      />
      )}
      </ComposerSlot>
      )}
      </AnimatePresence>
      <PaneFind
        open={findOpen}
        rootRef={scrollRef}
        focusNonce={findFocusNonce}
        onClose={() => {
          setFindOpen(false);
          if (!phone) focusPaneComposer(scrollRef.current);
        }}
        olderHistory={findOlder}
        onLoadOlder={readOlderForFind}
        onSearch={findFolds.onSearch}
        searched={findFolds.searched}
        onVisitMatch={(range) => jumpToMessage(
          range.startContainer.parentElement?.closest('[data-msg-id]')?.getAttribute('data-msg-id') ?? null,
          { flash: { range } },
        )}
      />
      </div>

      {/* The ask_user card renders inline in the message flow (see
          InlineUserInputSegment in MessageBlock), not as a docked overlay, so
          it scrolls with the transcript and never shifts the page or hides
          behind the composer. */}
      <PaneAgentMenus
        agentMenu={agentMenu}
        modelMenu={modelMenu}
        disabled={savingAssistantModel}
        agentDisabled={streaming || savingAssistantModel}
        connectionId={backendConnectionIdForWorkspace(n.projectId)}
        savedBinding={runningBinding}
        runningModel={streaming && n.runtimeId && n.modelId ? { runtime: n.runtimeId, provider: n.providerId ?? undefined, model: n.modelId } : undefined}
        availableModes={availableModes}
        agentModesLoading={modesLoading}
        agentModesError={modesError}
        onRetryAgentModes={retryModes}
        modesSupported={modesSupported}
        currentModeId={n.currentModeId ?? undefined}
        agentStatus={currentAssistant && agentStatus ? { ...agentStatus, availableRuntimes: agentStatus.availableRuntimes?.filter(runtime => assistantInfo?.supportedRuntimes.includes(runtime.id)) } : agentStatus}
        resolvedBinding={resolvedBinding}
        catalogCapabilities={catalogCapabilities}
        providerModels={providerModels}
        providers={catalogProviders}
        modelsLoading={modelsLoading}
        modelsWaiting={modelsWaiting}
        modelsError={modelsError}
        defaultModeId={defaultModeId}
        runtimeId={agentStatus?.runtime}
        onSwitchAgent={(modeId) => void switchAgent(nodeId, modeId)}
        onSwitchRuntime={(runtimeId) => {
          modelSaveVersion.current++;
          return currentAssistant ? saveAssistantModel({ runtimeId, providerId: null, modelId: null, reasoning: null }) : setPendingBindingOverride({ runtime: runtimeId });
        }}
        onSaveProvider={(provider) => {
          modelSaveVersion.current++;
          if (currentAssistant) return saveAssistantModel({ providerId: provider, modelId: null });
          // Provider change invalidates the pending model (models are
          // provider-scoped); resolution re-derives a valid one.
          setPendingBindingOverride((prev) => ({ ...prev, provider, model: undefined }));
        }}
        onSaveModel={(modelId) => saveComposerSelection({ modelId })}
        onSaveReasoning={(reasoning) => saveComposerSelection({ reasoning })}
        ultracode={ultracode}
        onSaveUltracode={ultracode ? (enabled) => setChatUltracode(nodeId, enabled) : undefined}
        serviceTier={serviceTier}
        onSaveServiceTier={serviceTier !== undefined ? (tier) => setChatServiceTier(nodeId, tier) : undefined}
        onRetryModels={retryModels}
        onCloseAgentMenu={() => setAgentMenu(null)}
        onCloseModelMenu={() => setModelMenu(null)}
      />

      <PaneDropIndicator side={paneDropSide} />
      <FileDropOverlay visible={dropzoneVisible} fileCount={droppedFileCount} />
      {recede}
    </div>
  );
}

/*
 * The bottom of a pane is one slot (AnimatePresence mode="wait"): the
 * composer or, while the agent waits on an approval, the permission banner
 * in its place. The outgoing side fades and stops being live at once (inert,
 * hidden from assistive tech: a stale Allow must not answer twice); then the
 * incoming side comes in. The composer floats over the transcript with a
 * matching bottom clearance while the banner takes room in the pane's flow,
 * so the banner grows from the room the composer took (card + gutter) to its
 * own height and gives that room back as it leaves. The transcript's bottom
 * edge therefore moves once, smoothly, and the follow pin tracks it through
 * the viewport's resize. A pane that mounts with either side shows it as it
 * is (initial={false}).
 */
const SLOT_FADE_OUT = { duration: DUR.soft, ease: EASE.out };
const SLOT_FADE_IN = { duration: 0.14, ease: 'linear' } as const;

function ComposerSlot({ children }: { children: React.ReactNode }) {
  const present = useIsPresent();
  const still = useStillLayer(present);
  return (
    <motion.div
      initial={still ? false : { opacity: 0 }}
      animate={{ opacity: 1, transition: SLOT_FADE_IN }}
      exit={still ? still.exit : { opacity: 0, transition: SLOT_FADE_OUT }}
      style={still?.style}
      inert={!present}
      aria-hidden={present ? undefined : true}
    >
      {children}
    </motion.div>
  );
}

function PermissionSlot({ room, onLeave, children }: { room: number; onLeave: () => void; children: React.ReactNode }) {
  const present = useIsPresent();
  // Runs in the commit that removes the banner, before its box leaves the
  // DOM and the composer takes its place.
  useLayoutEffect(() => () => onLeave(), [onLeave]);
  return (
    <motion.div
      data-permission-slot=""
      initial={{ height: room, opacity: 0 }}
      animate={{
        height: 'auto',
        opacity: 1,
        transition: {
          height: { duration: DUR.enter, ease: EASE.drawer },
          opacity: { ...SLOT_FADE_IN, delay: DUR.quick },
        },
      }}
      exit={{
        height: room,
        opacity: 0,
        transition: { height: { duration: DUR.collapse, ease: EASE.drawer }, opacity: SLOT_FADE_OUT },
      }}
      inert={!present}
      aria-hidden={present ? undefined : true}
      style={{ overflow: 'hidden', flexShrink: 0 }}
    >
      {children}
    </motion.div>
  );
}

const MemoizedTPane = React.memo(TPane);

MemoizedTPane.displayName = 'TPane';

export default MemoizedTPane;
