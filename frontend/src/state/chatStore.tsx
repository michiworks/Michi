import { UnsentContext, UnsentStore } from './unsent';
import { finalAnswerText } from 'michi-shared';
import { clearTerminalPaste, terminalHasExited } from './terminalPaste';
import { filePreviewKind } from '../lib/filePreviewKind';
import { CHAT_SETTINGS_CHANGED_EVENT } from 'michi-shared';
import { approvalAttentionCopy, artifactNameKey, artifactTypeForPath, completionAttentionCopy, deriveConversationTitle, parseSlashInvocation, questionAttentionCopy, userMessageIdFor } from 'michi-shared';
import { formatQuotedSelectionContext } from '../lib/quoteFormat';
import { isFileFeedbackTargetValid, type FileFeedbackTarget } from './fileFeedback';
import type { QuoteSource } from '../lib/quoteFormat';
import { backendFetch } from '../services/api/backendRequest';
import { useSessionPrewarm } from './useSessionPrewarm';
import { nextQueuedBatch, executeComposerCommand } from './chatCommands';
import { buildSlashEntries, liveSlashCommands, pickedSlashEntry, recordedSlashSkill, resolveSlashRun, type SlashEntry } from './slashEntries';
import { invalidateSkillCatalog, readSkillCatalog, rememberRuntimeLabels, settleSkillCatalog } from './skillCatalog';
import { chatPermissionChoiceParts, NO_APPLIED_TURN_CURSOR, parseSessionState, randomUuid, type ScheduledJobRunEvent, type SteerMessageOptions } from 'michi-shared';
import { createBackgroundCatchUp, type BackgroundCatchUpActions } from './backgroundCatchUp';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { allocateNodeIdsLocal, ensureSession, fetchAgentStatus, fetchAgentStatusAfterFirstPaint, fetchBackgroundCursors, fetchNodeWorkspace, fetchReady, fetchTreeMessagePage, fetchWorkspaceStructure, listAgentModels, setChatMode, respondToPermission, respondToUserInput, skipUserInput, cancelChatAndObserve, reattachTurnReplay, steerChat } from '../services/api';
import { bindPendingPrimaryAgent, type AgentStatus, type TreeMessagePage } from '../services/api';
import { firstBranchProfile } from './nodeBindingResolution';
import { scopeScheduledJobRunEvent, scopeScheduledJobsChangedEvent } from '../services/api/scheduledJobs';
import { DeferredToolCalls, DeferredToolCallsContext } from './deferredToolCalls';
import { activeTreeRootNodeId, findTreeIdForNode, descendants, resolveBranchParent, isBranchEdge, MERGE_ONE_THREAD } from './tree';
import { useMessageHistory, type MessageHistoryActions } from './useMessageHistory';
import { PaneShownContext } from '../hooks/paneShown';
export { activeTreeRootNodeId } from './tree';
import { usePrefs } from './prefs';
import { DARK_PALETTES } from '../components/terminal/tokens';
import { resolveAtNodeMentions, buildNodeTranscriptBlock, stripNodeMentionTokens, rewriteNodeMentionsForDisplay } from './contextBudget';
import { artifactManifestForBackend, deletedArtifactId, knownArtifactManifest } from './agentArtifacts';
import { runChatStream, type TurnEndReason } from './chatStreamRunner';
import { inspectOriginalTurn, turnErrorAction } from './turnErrorRecovery';
import { buildResumePrompt, interruptionCauseOfKind } from './turnInterruption';
import { createBackgroundTurnBinding } from './observeChatStream';
import { declineAutoContinue as declineAutoContinueRequest } from '../services/api/autoContinue';
import { createBackgroundTurnTransport } from './backgroundTurnTransport';
import { requireRunningWorkConnections } from './runningWorkStore';
import type { ReplayGapInstall } from '../services/api/stream';
import { visibleMessageText } from './assistantBlocks';
import * as perf from '../services/perf';
import { startupMarkOnce } from '../services/startupTrace';
import { TreePrefetchContext } from './treePrefetch';
import { useSidebarPreload } from './useSidebarPreload';
import { composeQueuedBatch } from './queueFlush';
import { appendAttachmentsSentinel } from '../lib/composerAttachments';
import { formatCommentsBlock, joinMessageParts } from '../lib/commentFormat';
import { restoreMentionTokens } from '../lib/mentions';
import { mentionedPageIds, rewritePageMentionsForDisplay } from '../lib/pageMentionTokens';
import { typedArtifactMentionsToTokens } from '../lib/typedArtifactMentions';
import { notifyPageChanged } from './pages/pageEvents';
import { readPageDirectory } from './pages/pageDirectory';
import { resolvePageReferences, withPageReferences } from './pageMentionContext';
import type { PageReference } from './contextBudget';
import { useDigestOrchestration } from './digestOrchestration';
import { visibleDigestMarkdown } from './digest';
import { buildSubtreeContextBlocks } from './mergePreamble';
import { paneAfterClose, usePaneState } from './paneState';
import { WINDOW_ID } from '../config/windowIdentity';
export { WINDOW_ID } from '../config/windowIdentity';
import { useFocusedNodeSeen, useShownNodesSeen } from './useCompletionSeen';
import { useUnreadHold } from './useUnreadHold';
import { useShownFailuresSeen } from './useFailureSeen';
import { usePanePresenceIntegration } from './usePanePresenceIntegration';
import {
  DEFAULT_BROWSER_URL, DEFAULT_REVIEW_VIEW, pagePaneId, normalizeBrowserUrl, parseSourceLocation, reviewPaneSourceKey, singletonPaneId, uniquePaneId,
  type PaneItem, type PaneLauncherChoice, type ReviewPaneItem, type ReviewPaneSource,
} from './paneItems';
import { boundReviewPaneId } from './boundReviewPanes';
import { knownAgentRunParentNodeId, openAgentRun } from './agentRunNotifications';
import { getElectron } from '../lib/electronBridge';
import { closeTerminal } from '../services/api/terminals';
import { TERMINAL_CLIENT_ID, newTerminalPaneContent, terminalPaneFields, terminalTargetForPane } from './terminalTarget';
import { isAbsoluteFilePath } from '../lib/workspaceFilePath';
import { navigateToNode } from './navigateToNode';
import { useAgentModeCatalog } from '../hooks/useAgentModeCatalog';
import { useWorkspacePrewarm } from '../hooks/useWorkspacePrewarm';
import { useArtifactWatch } from '../hooks/useArtifactWatch';
import { isPhoneLayout } from '../hooks/usePhoneLayout';
import { NODE_ACTIVITY_ACTIONS, reduceNodes, reduceProject, sentMessages, touchNodeTree } from './chatReducers';
import { clearSendPreview, showSendPreview } from './sendPreview';
import { prependToDraft } from './composerDraft';
import {
  LEGACY_STATE_KEY,
  buildStateKey,
  durableNodePrerequisite,
  readActiveProjectId,
  readInitialHydrated,
  useWorkspacePersistence,
  writeActiveProjectId,
  type BackendInstalledEntities,
} from './workspacePersistence';
import type { StructureAdoption } from './structureAdoption';
import { useLazyTreeMessages } from './useLazyTreeMessages';
import { TreeMessageRequests } from './treeMessageRequests';
import { backendConnectionProvisional, whenBackendConnectionConfirmed } from '../config/backendConnectionState';
import { NodeMessagesContext } from './nodeMessagesSelfHeal';
import { useStructureSync } from './useStructureSync';
import { backendInstalledEntities, mergeWorkspaceSnapshot } from './assistant/workspaceSnapshot';
import { isSystemWorkspace } from './assistant/systemWorkspace';
import { isBlankBranch, isVisibleConversationNode } from './conversationVisibility';
import { selectableTreeIds } from './sidebarSelectors';
import { rememberUserWorkspace, userWorkspaceToReturnTo } from './assistant/userWorkspace';
import { isNodeShownInWindow, useSurfaceShownNodeIds } from './attention/targetVisibility';
import { isConversationAttentionRecord, isServerAttentionActive, subscribeServerAttention, type AttentionIntent as ServerAttentionIntent } from '../services/serverAttention';
import { activeServerAttentionRecord } from '../services/serverAttentionStore';
import { rendererTimeOf } from '../services/backendClock';
import { getCompanionAssistant, isCompanionNodeId, noteCompanionTurnEnded } from './companion/companionStore';
import { closeCompanionPanel, getCompanionPanelState, openCompanionPanel } from './companion/companionPanel';
import { requestOpenCompanionTarget, requestOpenScheduledRun } from './attentionOpenRequests';
import { heldByWaitQueue } from './askUserSelectors';
import { noteEndedWaits } from './endedWaits';
import { companionNameNow } from './companion/companionName';
import { companionPostRunId, isCheckinNodeId, type RedoneMessageSource, type SkillMessageMetadata } from 'michi-shared';
import { captureMetaAgentTurnContext, mergeMetaAgentTurnContexts, withCarriedRefs } from '../services/api/assistant';
import { usePersonWaitingBeacon } from './personWaitingBeacon';
import { NodeChangeTracker, touchedNodeIds } from './nodeChanges';
import { HeldNodeWrites } from './heldNodeWrites';
import { NodeStatusIndex, NodeStatusIndexContext } from './nodeStatusIndex';
import { takeSourceJumpInto } from './sourceNav/sourceNav';
import { refreshMetaAgent } from './metaAgent/useMetaAgent';
import { quoteSourceOf } from './assistant/assistantContext';
import { useContextActions } from './contextActions';
import { useProjectActions, useTreeActions } from './projectTreeActions';
import { useExtractNodeTree } from './extractNodeTree';
import { useDiscardBlankBranch } from './discardBlankBranch';
import { useTrashActions } from './trashActions';
import { useUndoableActions } from './undoableActions';
import { attentionTargetKey, dismissAttention, presentAttention, type AttentionIntent } from '../services/attention/policy';
import {
  indexBackendProjects,
  backendConnectionIdForWorkspace,
  LOCAL_BACKEND_CONNECTION_ID,
  nodeBackendApiBase,
  projectConnectionId,
  setActiveBackendConnectionId,
} from '../config/backendConnections';
import { toast } from 'sonner';
import type { ChatAction, ChatActionsValue, ChatContextValue, ChatMessage, ChatNodeState, ChatPaneValue, ChatProjectsValue, ComposerDraft, PendingQueuedMessage, Project, ProjectEdge, SendBindingMeta, Theme, UserSendMeta } from './chatTypes';
import { announceRerun, computeSurvivingMessageIds, cleanupOrphanedAnchors, rerunReplacement } from './branchAnchors';
import { abortableDelay, sleep } from '../utils/sleep';
import {
  BackgroundGapRetries,
  backgroundReplayCursor,
  nextTurnSeq,
  installBackendWorkspaceNode,
  NEEDS_WHOLE_READ,
  readAndInstallNode,
  reconcileBackgroundWorkspaceSnapshot,
  type BackgroundReplayGap,
} from './backgroundGapReconcile';
import { SCHEDULED_JOB_RUN_WINDOW_EVENT, SCHEDULED_JOBS_CHANGED_WINDOW_EVENT, latestTurnIsScheduled } from './scheduledRunNotice';
import { latestReplyIsSilentCollaboration } from './completionFacts';
import type { StreamHandlers } from '../services/chatStreamEvents';
import type { CreateChildChatOptions } from './chatTypes';
import { backendEntityId, entityConnectionId, mapBackendPayload, remoteEntityIdentity } from '../config/backendIdentity';
import { revealWhenStructureLoads } from './structureCompleteness';
import { subscribeSavedArtifactChanges } from './pages/savedArtifactChanges';
import { mapContextRow } from './chatHydration';
import { navPageEvent } from './appEvents';
import { openNewBotBranch, revealBotConversation } from './bots/botDestination';
import { requestMessageJump } from './sourceNav/sourceNav';

/**
 * Construct a branch edge with provenance fields stamped at fork time.
 */
export function makeBranchEdge(params: {
  source: string;
  target: string;
  anchorMessageId?: string;
  createdAt: number;
  kind?: 'branch';
}): ProjectEdge {
  return {
    source: params.source,
    target: params.target,
    ...(params.kind ? { kind: params.kind } : {}),
    anchorMessageId: params.anchorMessageId,
    createdAt: params.createdAt,
  };
}

/** The / entries a send on `node` resolves against; its pane's menu lists the same (TPane). */
function sendSlashEntries(node: ChatNodeState, project: Project | undefined, runtimeId: string | undefined): SlashEntry[] {
  return buildSlashEntries({
    agentCommands: liveSlashCommands(node, runtimeId),
    catalog: readSkillCatalog(node.projectId, runtimeId),
    // The assistant's conversations run no skills; the backend refuses them there.
    skills: !isSystemWorkspace(project),
    runtimeId,
  });
}

/** How long a typed `/name` waits for what its runtime's catalog still lacks (settleSkillCatalog). */
const SLASH_CATALOG_WAIT_MS = 2500;

/**
 * A skill send's wire text: what the user wrote after the command, framed
 * the way the composer framed the whole message (comments, quote, attached
 * files), so the runtime gets its usual context along with the skill. The
 * arguments come last (SkillInvocationRequest.args), so the attached-files
 * line goes first.
 */
function skillWireText(args: string, meta: UserSendMeta | undefined): string {
  if (meta?.displayText === undefined) return args;
  const attached = appendAttachmentsSentinel('', meta.attachments ?? []).trim();
  const framed = joinMessageParts(meta.comments?.length ? formatCommentsBlock(meta.comments) : null, meta.quotedText ?? null, args, meta.quoteSource);
  return [attached, framed].filter(Boolean).join('\n\n');
}

export { hydrateBackendWorkspaces, hydrateSavedState, STATE_SCHEMA_VERSION } from './chatHydration';
export { reduceProject } from './chatReducers';
export type {
  ChatAction,
  ChatContextValue,
  ChatMessage,
  ChatNodeState,
  ChatPaneValue,
  ChatProjectsValue,
  ComposerDraft,
  ComposerMention,
  ArtifactEntry,
  EdgeKind,
  NodeKind,
  Project,
  ProjectAction,
  ProjectEdge,
  Theme,
  ToolCallState,
  Tree,
  ViewMode,
} from './chatTypes';

/**
 * Singleton workspace id for the "Chats" workspace — the default
 * folder-less home for ad-hoc conversations. Created lazily on first Skip.
 */
export const CHATS_WORKSPACE_ID = 'chats-default';

/** How long a chat the backend could not place is left alone before asking again. */
const BACKEND_CHAT_DISCOVERY_RETRY_MS = 10_000;
// A background replay gap holds every chat's frames on its feed while it reads
// one node: bounded reads, a bounded wait for a foreground turn on that node,
// and a few rereads when local edits race them.
const BACKGROUND_GAP_ATTEMPTS = 4;
const GAP_FOREGROUND_WAIT_MS = 10_000;
const GAP_READ_TIMEOUT_MS = 30_000;
// A backend-created thread installs off the feed, so it may reread more often.
const BACKEND_NODE_INSTALL_ATTEMPTS = 6;

/**
 * The agent's own conversation, V (DESIGN-v2 §0.2), or another node of the
 * assistant's hidden workspace (History, a check-in's scratch node): it shows
 * in the <name> panel, never as a pane of that workspace. V counts by its id
 * before its workspace has loaded here.
 */
export function isAssistantConversation(projects: ReadonlyArray<Pick<Project, 'system' | 'chatIds'>>, nodeId: string): boolean {
  if (!nodeId) return false;
  return isCheckinNodeId(nodeId) || isCompanionNodeId(nodeId)
    || projects.some((project) => isSystemWorkspace(project) && project.chatIds.includes(nodeId));
}

/**
 * Notifications, the "agent is asking" bar and source links that point into
 * the assistant's workspace open the panel on Chat, the one reveal for all of
 * them (DESIGN-v2 §1.2). False for any other node: the caller opens its pane.
 */
export function revealInCompanionPanel(projects: ReadonlyArray<Pick<Project, 'system' | 'chatIds'>>, nodeId: string): boolean {
  if (!isAssistantConversation(projects, nodeId)) return false;
  // A jump from Pages' source popover lands in the panel, not the conversation area: it leaves
  // no "Back to <page>" bar behind (F1b-review #6); the panel shows the cited message instead.
  const jump = takeSourceJumpInto(nodeId);
  const messageId = jump?.messageId && getCompanionAssistant().info?.nodeId === nodeId ? jump.messageId : null;
  openCompanionPanel({
    tab: 'chat',
    ...(messageId ? { focusMessageId: messageId } : {}),
    ...(jump ? { focusComposer: jump.focus === 'composer' } : {}),
  });
  return true;
}

/** First-run narration's message ids (backend services/metaAgent/firstRunNarration.ts). */
const NARRATION_ID_PREFIX = 'mna-';

/**
 * The agent speaking on its own in V: a check-in's post (`cmp-post-<runId>`,
 * §3.3, the shared post-id contract) or first-run narration (`mna-…`). Their
 * notices come from the agent's own gate by its level, never as chat
 * notifications. Narration's live frames carry no metadata, so its id is
 * what tells.
 */
export function isCompanionSelfMessage(message: Pick<ChatMessage, 'id' | 'role' | 'companionPost'> | undefined): boolean {
  if (!message || message.role !== 'assistant') return false;
  return !!message.companionPost || companionPostRunId(message.id) !== null || message.id.startsWith(NARRATION_ID_PREFIX);
}

function allocateAssistantId(nodeId: string) {
  return `a-${nodeId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * A retry or an edit of a message to the agent (F1a-review #1): it carries
 * what the original carried (its context while this window remembers it,
 * else the area now) plus every reference it was sent with, which a reload
 * keeps (companionRefs). Nothing is taken that the next send of the user's
 * own is about to carry. Undefined for any other chat.
 */
/**
 * The user message a Resume, Continue or Retry carries on with
 * (DurableMessageMetadata.redoes), with its scheduled job when it was one's:
 * a Retry replaces that row, so the backend could not read the job from it.
 */
function redoneSource(message: ChatMessage): RedoneMessageSource {
  return { messageId: message.id, ...(message.scheduledJobId ? { scheduledJobId: message.scheduledJobId } : {}) };
}

function resendTurnContext(nodeId: string, source: ChatMessage | undefined) {
  const base = source?.role === 'user' && source.metaAgentContext !== undefined
    ? source.metaAgentContext
    : captureMetaAgentTurnContext(nodeId, { consume: false });
  return withCarriedRefs(base, source?.role === 'user' ? source.companionRefs : undefined);
}

/** The titles of V's chat notifications carry the agent's name (§1.5). */
function companionNoticeTitle(kind: 'approval' | 'question' | 'reply'): string {
  const name = companionNameNow();
  return kind === 'approval' ? `${name}: needs your approval` : kind === 'question' ? `${name}: has a question` : `${name} replied`;
}

const HIGH_FREQ_TYPES = [
  'chunk', 'thought', 'heartbeat', 'tool-call', 'tool-call-update', 'plan',
  'subagent-list-update', 'subagent-tool-activity', 'apply-seq',
  'apply-background-seq', 'context-usage', 'set-composer-draft',
] as const satisfies readonly ChatAction['type'][];
type HighFreqAction = Extract<ChatAction, { type: (typeof HIGH_FREQ_TYPES)[number] }>;

/**
 * High-frequency action types: streamed tokens, heartbeats, tool progress.
 * Each writes its own node alone, held by the nodes ref (HeldNodeWrites) until
 * something reads the whole map, and none advances the structure version.
 * A node's own subscribers (an open pane, a work card) render it once per
 * animation frame; whole-map readers see every streamed write together every
 * UNWATCHED_STREAM_RENDER_MS. Locked by chatReducers.structural.test.ts — if
 * you add a new type here, that test verifies it does not mutate any
 * structural field, and that it writes its own node alone.
 */
export const HIGH_FREQ_ACTIONS: ReadonlySet<ChatAction['type']> = new Set<ChatAction['type']>(HIGH_FREQ_TYPES);

function isHighFreqAction(action: ChatAction): action is HighFreqAction {
  return HIGH_FREQ_ACTIONS.has(action.type);
}

/**
 * How long streamed writes wait before whole-map readers (the sidebar, Home,
 * Map) see them: they need a turn's start and end, which are not streamed,
 * not each token. A node's own subscribers see each write in the next frame.
 */
export const UNWATCHED_STREAM_RENDER_MS = 250;

interface AgentRunPaneActions {
  openPagePane: (page: { pageId: string; workspaceId: string; backendConnectionId: string; title?: string }) => string;
  /**
   * Show a node where it lives: its workspace and thread, on the Dashboard,
   * scrolled to `messageId` when given. The assistant's conversation shows in
   * its ⌘J panel. False when no workspace holds the node.
   */
  revealNode: (nodeId: string, opts?: { workspaceId?: string; messageId?: string }) => boolean;
  /** Open a thread the backend created (scheduled run); false if it cannot be found. */
  revealBackendNode: (workspaceId: string, nodeId: string, treeIdHint?: string | null) => Promise<boolean>;
}

interface WorkspaceSnapshotActions {
  /**
   * Install a backend workspace snapshot the store doesn't hold yet (or its
   * missing nodes) — the ⌘J assistant's system workspace is provisioned after
   * hydration. Nodes already in the store are left untouched. False when the
   * snapshot isn't a workspace. `readStartedAt` (Date.now() when its read
   * began) lets removals confirmed before then count as seen by it.
   */
  installWorkspaceSnapshot: (rawWorkspace: unknown, readStartedAt?: number) => boolean;
}

type ExtendedChatContextValue = ChatContextValue & AgentRunPaneActions;
type ExtendedChatActionsValue = ChatActionsValue & AgentRunPaneActions & WorkspaceSnapshotActions & MessageHistoryActions
  & BackgroundCatchUpActions & {
    prewarmSession: (nodeId: string) => void;
    /**
     * Something in this window follows the node (a pane, a card, the
     * running-work list) or is changing it (a send, a command, a replay, a
     * draft not saved yet): its messages must stay (conversationRetention.ts).
     */
    nodeInUse: (nodeId: string) => boolean;
  };

const ChatContext = createContext<ExtendedChatContextValue | null>(null);

interface ChatNodeStoreValue {
  getNode: (nodeId: string) => ChatNodeState | undefined;
  getNodes: () => Record<string, ChatNodeState>;
  /**
   * The map whole-map readers last rendered, without the streamed writes held
   * since (HeldNodeWrites.settled): for render-time selectors, which a
   * streamed frame may re-render but must not make build the map.
   */
  getSettledNodes: () => Record<string, ChatNodeState>;
  subscribeNode: (nodeId: string, listener: () => void) => () => void;
  /** Subscribe to ANY node change. Listener fires once per `nodes` reference flip. */
  subscribe: (listener: () => void) => () => void;
  /** Returns a monotonic counter that bumps on non-HIGH_FREQ_ACTIONS dispatches. */
  getStructureVersion: () => number;
  /** Subscribe to structural changes — fires only when the version advances. (Wired in Task 3.) */
  subscribeStructure: (listener: () => void) => () => void;
}

/**
 * @internal Exposed only for structural-channel tests.
 * Production code should use useChatNode, useNodesSelector, useStructureVersion,
 * useStructuralSelector, or useChatNodesSnapshot — not this raw context.
 */
export const ChatNodeStoreContext = createContext<ChatNodeStoreValue | null>(null);
const ChatActionsContext = createContext<ExtendedChatActionsValue | null>(null);
const ChatProjectsContext = createContext<ChatProjectsValue | null>(null);
const ChatPaneContext = createContext<ChatPaneValue | null>(null);

/**
 * Build a pre-rendered context block from a source node. The backend
 * embeds these verbatim into the merge node's first-message preamble.
 */
function buildMergeContextBlock(source: ChatNodeState | undefined): string | null {
  if (!source) return null;
  const title = source.title || source.messages.find((m) => m.role === 'user')?.text.slice(0, 80) || 'thread';
  const lastAssistant = [...source.messages].reverse().find((m) => m.role === 'assistant' && visibleMessageText(m));
  if (!lastAssistant) return null;
  const visibleText = visibleMessageText(lastAssistant);
  if (!visibleText) return null;
  return `=== Source: ${title} ===\n${visibleText}`;
}

/**
 * Build a preamble block from a digest node. Used when a chat is branched off
 * a digest (e.g. "explore" on an open thread, or follow-up question from the
 * digest pane) — without this the new session would inherit no context since
 * digests have no chatId of their own.
 */
function buildDigestContextBlock(source: ChatNodeState | undefined): string | null {
  if (!source || source.kind !== 'digest' || !source.digest) return null;
  const title = source.title || 'Workspace digest';
  const content = visibleDigestMarkdown(source.digest.content ?? '');
  if (!content) return null;
  return `=== Digest: ${title} ===\n${content}`;
}

/** Return the nodeIds of every peer connected to `nodeId` via a 'link' edge. */
/**
 * An agent saved, updated or removed an Artifact that is a page (unified
 * pages): open viewers of that page read it again, and so does the
 * workspace's page directory (picker, @ list, result cards).
 */
function notifyArtifactPage(workspaceId: string, pageId: string | undefined): void {
  if (!pageId) return;
  notifyPageChanged({ backendConnectionId: backendConnectionIdForWorkspace(workspaceId), workspaceId, pageId });
}

type SentMentions = UserSendMeta['mentions'];

/** What a page a message mentions is called: its chip's label, else the directory's title, else its Artifact's @name. */
function pageTitleOf(projectId: string, projects: readonly Project[], mentions: SentMentions): (pageId: string) => string | undefined {
  return (pageId) => mentions?.find((mention) => mention.kind === 'page' && mention.refId === pageId)?.label
    ?? readPageDirectory(backendConnectionIdForWorkspace(projectId), projectId)?.find((entry) => entry.id === pageId)?.title
    ?? projects.find((project) => project.id === projectId)?.artifacts?.find((artifact) => artifact.pageId === pageId)?.name;
}

/** A sent message as its bubble shows it: mentioned chats and pages as @<title>. */
function mentionDisplayText(text: string, nodes: Record<string, ChatNodeState>, projectId: string, projects: readonly Project[], mentions: SentMentions): string {
  const withNodes = rewriteNodeMentionsForDisplay(text, nodes);
  return mentionedPageIds(withNodes).length ? rewritePageMentionsForDisplay(withNodes, pageTitleOf(projectId, projects, mentions)) : withNodes;
}

function linkedPeersOf(
  nodeId: string,
  edges: ReadonlyArray<ProjectEdge>,
): string[] {
  const out: string[] = [];
  for (const e of edges) {
    if (e.kind !== 'link') continue;
    if (e.source === nodeId) out.push(e.target);
    else if (e.target === nodeId) out.push(e.source);
  }
  return out;
}

/**
 * The trashed nodes, sorted and joined. In a hook of its own because no
 * closure in ChatProvider may capture `nodes`: all of a render's closures
 * share one scope, so the callbacks memoized from an earlier render would keep
 * that render's whole map, with every message then loaded, for as long as
 * they last. They read nodesRef instead.
 */
function useDeletedNodeIdsKey(nodes: Record<string, ChatNodeState>): string {
  return useMemo(() => {
    const ids: string[] = [];
    for (const id in nodes) if (nodes[id]?.deletedAt) ids.push(id);
    return ids.sort().join(',');
  }, [nodes]);
}

export function ChatProvider({ children, userId }: { children: React.ReactNode; userId?: string }) {
  const [nodes, setNodes] = useState<Record<string, ChatNodeState>>({});
  const [projects, setProjectsState] = useState<Project[]>([]);
  // Structural actions often create a tree/node and submit its first message
  // in the same event handler. Keep the project forest synchronously readable,
  // matching nodesRef below, so startStream never builds a graph prerequisite
  // from the previous render's tree list.
  const projectsRef = useRef(projects);
  const setProjects = useCallback<React.Dispatch<React.SetStateAction<Project[]>>>((update) => {
    const updated = typeof update === 'function'
      ? (update as (prev: Project[]) => Project[])(projectsRef.current)
      : update;
    let renamed = false;
    const next = updated.map(project => {
      const identity = remoteEntityIdentity(project.id);
      if (!identity || project.backendConnectionId) return project;
      renamed = true;
      return { ...project, backendConnectionId: identity.connectionId };
    });
    // An update that returned the array it was given changed nothing, so it
    // must not hand out a new array either: `projects` is a dependency of the
    // action callbacks built from it (activateTree → revealNode → openNodePane
    // → the message list's props), so a fresh array re-renders the transcript
    // of every pane on a plain click (a click into a focused pane calls
    // setFocusedNodeId, which returns the list unchanged). See TPane's
    // openNodePane and PaneMessageList's memo.
    if (updated === projectsRef.current && !renamed) return;
    projectsRef.current = next;
    indexBackendProjects(next);
    setProjectsState(next);
  }, []);
  // A page trash or restore changed Artifacts on a backend (unified pages): apply it here as artifact events are applied.
  useEffect(() => subscribeSavedArtifactChanges((change) => {
    const removed = new Set(change.removedIds);
    setProjects((prev) => prev.map((project) => {
      if (projectConnectionId(project) !== change.backendConnectionId) return project;
      let next = removed.size ? { ...project, artifacts: (project.artifacts ?? []).filter((artifact) => !removed.has(artifact.id)) } : project;
      for (const raw of change.rows) {
        const row = mapBackendPayload(raw, change.backendConnectionId, 'renderer');
        const entry = row.workspace_id === project.id ? mapContextRow(row) : null;
        if (!entry) continue;
        next = reduceProject(next, {
          type: 'upsert-context',
          projectId: project.id,
          context: { id: entry.id, name: entry.name, filePath: entry.filePath, url: entry.url, type: entry.type, size: entry.size, source: entry.source,
            origin: entry.origin, kind: entry.kind, ...(entry.pageId ? { pageId: entry.pageId } : {}) },
        });
        if (entry.pinnedAt) next = reduceProject(next, { type: 'pin-context', projectId: project.id, contextId: entry.id, now: entry.pinnedAt });
      }
      return next;
    }));
  }), [setProjects]);
  const activeProjectBaseKey = userId ? buildStateKey(userId) : LEGACY_STATE_KEY;
  // Seed from localStorage so the most-recently-active workspace is restored on
  // boot. Backend hydration runs async; without this seed, `initialActiveProjectIdRef`
  // captures `null` and boot opens the first live workspace instead.
  const [activeProjectId, setActiveProjectId] = useState<string | null>(
    () => readActiveProjectId(
      userId ? buildStateKey(userId) : LEGACY_STATE_KEY,
      WINDOW_ID,
      readInitialHydrated(userId).activeProjectId,
    ),
  );
  const activeBackendConnectionId = projects.find((project) => project.id === activeProjectId)?.backendConnectionId
    ?? LOCAL_BACKEND_CONNECTION_ID;
  setActiveBackendConnectionId(activeBackendConnectionId);
  const { prefs, setPref } = usePrefs();
  const {
    openPanes,
    slotPanes,
    tabPanes,
    pagePane,
    focusedPane,
    zoomedPane,
    focusNonce,
    paneItems,
    viewMode,
    openPanesMap,
    setOpenPanes,
    setFocusedPane,
    openPane: openPaneState,
    registerPaneItem,
    updatePaneItem,
    replacePaneItem,
    removePaneItem,
    setPaneItemWidth,
    closePane: closePaneState,
    focusPane: focusPaneState,
    zoomPane: zoomPaneState,
    reorderPane,
    setViewMode,
    retainProjectPaneKeys,
    setPaneSlot,
    restorePaneInSlot,
    ensurePaneSlot,
    openPaneInTree,
    appendPaneInTree,
    prunePaneIds,
  } = usePaneState({ projects, activeProjectId, singlePage: prefs.singlePageMode });
  // Latest active workspace id, read synchronously by callbacks that must
  // stay referentially stable for the actions context.
  const activeProjectIdRef = useRef(activeProjectId);
  activeProjectIdRef.current = activeProjectId;
  // Agent runtime descriptors, fetched on mount and refreshed on the
  // `michi:reload-agent-status` window event (dispatched by chatStreamRunner on
  // auth errors and by Settings when keys change). Not persisted.
  //   - agentStatus: capabilities-shaped descriptor consumed by ApiKeyGate,
  //     Settings (provider/model/reasoning controls), and the TPane toolbar chips.
  //   - availableModes: runtime Agent catalog reused by every picker.
  //   - defaultModeId: fresh-session default resolved for the active workspace.
  // Status and modes retry independently during cold start. The mode hook
  // retains workspace catalogs and exposes a bounded loading state with retry.
  const [agentStatus, setAgentStatus] = useState<AgentStatus | null>(null);
  const agentStatusRef = useRef(agentStatus);
  const agentStatusConnectionRef = useRef(activeBackendConnectionId);
  agentStatusRef.current = agentStatus;
  const activeWarmProject = projects.find((project) => project.id === activeProjectId);
  const { availableModes, defaultModeId, agentModesLoading, agentModesError, retryAgentModes } =
    useAgentModeCatalog(activeProjectId, activeBackendConnectionId, agentStatus, activeWarmProject?.cwd);
  const [warmFailedError, setWarmFailedError] = useState<string | null>(null);
  // Tagged with the connection the failed reads went to, so a flag measured on
  // one backend never describes another, not even for the render before the
  // effect below resets it.
  const [agentStatusUnreachableFor, setAgentStatusUnreachableFor] = useState<string | null>(null);
  const agentStatusUnreachable = agentStatusUnreachableFor === activeBackendConnectionId;
  useEffect(() => {
    let cancelled = false;
    // The reads below go to the active backend, which this effect is keyed on.
    const connectionId = activeBackendConnectionId;
    setAgentStatus(null);
    setWarmFailedError(null);
    setAgentStatusUnreachableFor(null);
    let statusLoaded = false;
    let statusRequestSeq = 0;
    let statusLoads = 0;
    let retryRun = 0;

    // Track backend warmup for the cold-start error banner, but don't gate
    // /agent/status on it. Status is intentionally fast and lets the composer
    // render its agent/model chips while the runtime warm pool finishes.
    const POLL_INTERVAL_MS = 250;
    const POLL_TIMEOUT_MS = 30_000;

    const waitForReady = async (): Promise<'ready' | 'failed' | 'timeout'> => {
      const t0 = Date.now();
      while (!cancelled && Date.now() - t0 < POLL_TIMEOUT_MS) {
        try {
          const r = await fetchReady();
          if (r.status === 'ready') return 'ready';
          if (r.status === 'failed') {
            setWarmFailedError(r.error ?? 'Runtime failed to start');
            return 'failed';
          }
        } catch {
          // backend not yet listening — keep polling
        }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
      return 'timeout';
    };

    const refreshSanitizedModel = (status: AgentStatus, seq: number) => {
      if (status.capabilities.models !== true) return;
      void listAgentModels({ provider: status.provider })
        .then((modelsResp) => {
          if (cancelled || seq !== statusRequestSeq) return;
          if (!modelsResp.sanitizedModel || modelsResp.sanitizedModel === status.model) return;
          setAgentStatus((prev) =>
            prev && prev.runtime === status.runtime
              ? { ...prev, model: modelsResp.sanitizedModel ?? undefined }
              : prev,
          );
        })
        .catch(() => {});
    };

    const load = async (): Promise<boolean> => {
      const seq = ++statusRequestSeq;
      try {
        // The first read of a remote waits (bounded) for its conversation to paint; refreshes do not.
        const status = statusLoaded ? await fetchAgentStatus() : await fetchAgentStatusAfterFirstPaint(undefined);
        if (cancelled || seq !== statusRequestSeq) return false;
        statusLoaded = true;
        statusLoads += 1;
        rememberRuntimeLabels(activeBackendConnectionId, status.availableRuntimes);
        agentStatusConnectionRef.current = connectionId;
        setAgentStatus(status);
        setAgentStatusUnreachableFor(null);
        refreshSanitizedModel(status, seq);
        return true;
      } catch {
        // Backend may not be listening yet — loadUntilLoaded retries below.
        return false;
      }
    };

    // Status retries independently of the workspace mode catalog and warmup.
    // Boot and every reload get the same bounded retry; a newer run replaces
    // an older one, and only a run that ends without any status reports the
    // backend unreachable.
    const loadUntilLoaded = async () => {
      const run = ++retryRun;
      const loadsBefore = statusLoads;
      setAgentStatusUnreachableFor(null);
      const t0 = Date.now();
      while (!cancelled && run === retryRun && statusLoads === loadsBefore && Date.now() - t0 < POLL_TIMEOUT_MS) {
        if (await load()) return;
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
      if (!cancelled && run === retryRun && statusLoads === loadsBefore) setAgentStatusUnreachableFor(connectionId);
    };

    const watchReady = async () => {
      const result = await waitForReady();
      if (cancelled) return;
      if (result === 'ready') setWarmFailedError(null);
      // Backstop: surface status even if the poll above never landed.
      if (result !== 'timeout') {
        if (!statusLoaded) void load();
      }
    };

    void loadUntilLoaded();
    void watchReady();
    const handler = () => { void loadUntilLoaded(); };
    window.addEventListener('michi:reload-agent-status', handler);
    return () => {
      cancelled = true;
      window.removeEventListener('michi:reload-agent-status', handler);
    };
  }, [activeBackendConnectionId]);
  const refreshAgentStatus = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('michi:reload-agent-status'));
    }
  }, []);

  const [focusedNodeId, setFocusedNodeIdState] = useState<string | null>(null);
  const setFocusedNodeId = useCallback((id: string | null) => {
    setFocusedNodeIdState(id);
    // Keep activeTreeId in sync with focus so the sidebar's ThreadRow active
    // visual never lingers on a tree whose node is no longer focused. If the
    // focused node belongs to a tree, activate that tree. Nodes outside any
    // tree (digest, merge) resolve to null — don't deactivate the current tree.
    if (!id) return;
    setProjects((prev) => {
      const owning = prev.find((p) => p.chatIds.includes(id));
      if (!owning) return prev;
      const treeId = findTreeIdForNode(id, owning);
      if (!treeId || treeId === owning.activeTreeId) return prev;
      return prev.map((p) => (p.id === owning.id ? reduceProject(p, { type: 'activate-tree', treeId }) : p));
    });
  }, []);
  const [unreadFilterOn, setUnreadFilterOnState] = useState<boolean>(false);
  const setUnreadFilterOn = useCallback((on: boolean) => {
    setUnreadFilterOnState(on);
  }, []);

  const [selection, setSelectionState] = useState<ReadonlySet<string>>(() => new Set());

  const [hydrated, setHydrated] = useState(false);
  const [treeSelection, setTreeSelection] = useState<ReadonlySet<string>>(() => new Set());

  const toggleSelection = useCallback((nodeId: string) => {
    setSelectionState((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectionState(new Set());
  }, []);

  const toggleTreeSelection = useCallback((treeId: string) => {
    setTreeSelection((prev) => {
      const next = new Set(prev);
      if (next.has(treeId)) next.delete(treeId);
      else next.add(treeId);
      return next;
    });
  }, []);

  const clearTreeSelection = useCallback(() => {
    setTreeSelection(new Set());
  }, []);

  const selectTrees = useCallback((treeIds: Iterable<string>) => {
    setTreeSelection(new Set(treeIds));
  }, []);

  // The sidebar's thread rows of the active workspace; merge chats have a
  // section of their own. A surface that lists other rows passes its own ids.
  const selectAllTrees = useCallback(() => {
    const proj = projects.find((p) => p.id === activeProjectId);
    if (!proj) return;
    selectTrees(selectableTreeIds(proj, nodesRef.current));
  }, [projects, activeProjectId, selectTrees]);

  useEffect(() => {
    setSelectionState(new Set());
    setTreeSelection(new Set());
    retainProjectPaneKeys(activeProjectId);
  }, [activeProjectId, retainProjectPaneKeys]);

  // Close any open pane whose node became `deletedAt`, across EVERY pane key
  // (not just the active one). `deleteNode`/`trimNode` only clear the pane key
  // they run in, so a node deleted while another tree/tab holds an open pane —
  // or flipped to `deletedAt` by an L2 sync-conflict adoption — would otherwise
  // linger as a chattable pane even though the tree/sidebar hide it.
  //
  // The derived key is stable across renders (sorted trashed-id join), so the
  // EFFECT only re-fires when the trashed set actually changes; `prunePaneIds`
  // is additionally a no-op (no setState) when none of those ids are open.
  // The scan itself can't gate on the structural-version channel: not every
  // setNodes writer (a digest's or a purged workspace's removal) bumps
  // structureVersion, so gating there could miss deletions. It runs in
  // ChatProvider's render (which already commits per RAF frame while
  // streaming), adding only an allocation-free O(nodeCount) read loop — not the
  // channel-mutating per-chunk work the structural fast-path guards against.
  const deletedIdsKey = useDeletedNodeIdsKey(nodes);
  useEffect(() => {
    if (!deletedIdsKey) return;
    prunePaneIds(new Set(deletedIdsKey.split(',')));
  }, [deletedIdsKey, prunePaneIds]);

  const theme: Theme = DARK_PALETTES.has(prefs.terminalPalette) ? 'dark' : 'light';

  const cancelFns = useRef<Record<string, () => void>>({});
  // Tracks nodes whose Stop button was pressed before their cancelFn got
  // registered (i.e. during ensureSession await / pre-SSE window). When
  // startStream finally registers a cancelFn for a node in this set, it
  // invokes it immediately.
  const assistantTextBufs = useRef<Record<string, string>>({});
  /** Nodes ensured in this renderer. Follow-ups still validate with the backend,
   *  but can use its durable history instead of uploading the transcript again. */
  const boundSessionsRef = useRef<Set<string>>(new Set());
  const boundSessionAtRef = useRef(new Map<string, number>());
  /** Blank branches of a digest: the digest their first session takes as context. */
  const branchContextFromRef = useRef(new Map<string, string>());
  const backgroundTransportRef = useRef<Map<string, ReturnType<typeof createBackgroundTurnTransport>>>(new Map());
  // Direct replay streams installed after a renderer reload. Kept separate
  // from normal prompt cancel fns so re-rendering cannot open duplicate SSE
  // consumers for the same hydrated foreground turn.
  const recoveredForegroundReplayRef = useRef<Map<string, { cancel: () => void; inspect?: () => void }>>(new Map());
  // Stable handle to the current recover() closure so the lazy-loader can ask a
  // just-loaded streaming placeholder to reattach without re-running (and thus
  // tearing down) the whole foreground-replay effect.
  const reconnectStreamingNodeRef = useRef<(nodeId: string) => void>(() => {});
  const backgroundGapReconciliationsRef = useRef(new Map<string, { promise: Promise<ReplayGapInstall | undefined>; signal: AbortSignal }>());
  const backgroundGapRetriesRef = useRef(new BackgroundGapRetries());
  const sharedStreamHandlersRef = useRef<(nodeId: string) => Omit<Partial<StreamHandlers>, 'onEnvelope' | 'onTurnStart' | 'onDone' | 'onError' | 'onErrorPayload'>>(() => ({}));
  const turnEndHandlerRef = useRef<(reason: TurnEndReason, nodeId: string) => void>(() => {});
  const streamCompleteHandlerRef = useRef<(nodeId: string) => void>(() => {});
  // Navigates to a node's pane (switching workspace / thread when needed) and
  // lands on the Dashboard. Assigned below, once the nav actions exist; held in
  // a ref because the stream handlers are built earlier in this component.
  const revealNodeRef = useRef<(nodeId: string, opts?: { workspaceId?: string; messageId?: string }) => boolean>(() => false);
  // Threads created by scheduled runs. In the desktop app their notifications
  // come from Electron main (with click-to-open), so per-turn renderer
  // notifications for them are suppressed to avoid duplicates.
  const scheduledNodeIdsRef = useRef(new Set<string>());
  const scheduledJobRunHandlerRef = useRef<(event: ScheduledJobRunEvent) => void>(() => {});
  const backendNodeInstallsRef = useRef(new Map<string, Promise<boolean>>());
  const backendNodeInstallRequestsRef = useRef(new Map<string, AbortController>());
  useEffect(() => () => {
    for (const request of backendNodeInstallRequestsRef.current.values()) request.abort();
    backendNodeInstallRequestsRef.current.clear();
  }, []);
  // Background frames for a chat this window has never seen (a conversation
  // started on a phone or another machine): handlers for it, while it installs.
  const unknownBackendChatRef = useRef<(connectionId: string, chatId: string, nodeId?: string) => StreamHandlers>(() => ({}));
  const discoveredTurnEndRef = useRef<(nodeId: string) => void>(() => {});
  /** installBackendNode, for stream handlers made before it is defined. */
  const installBackendNodeRef = useRef<(workspaceId: string, nodeId: string, refresh: boolean) => Promise<boolean>>(
    async () => false,
  );
  const commandsInFlightRef = useRef(new Set<string>());
  const sendMessageRef = useRef<(nodeId: string, text: string, meta?: UserSendMeta) => void>(() => {});

  const nodesRef = useRef(nodes);
  // A person's queued messages keep their place ahead of agent turns queued on the chat (personWaitingBeacon).
  usePersonWaitingBeacon(nodes);
  // Draft edits keep structural subscribers quiet, but still need durable saves.
  const dirtyDraftNodeIdsRef = useRef(new Set<string>());
  // The nodes changed since the last commit's notifications: the ids each
  // dispatch's action names, or a full comparison after any other write.
  const nodeChangesRef = useRef<NodeChangeTracker | null>(null);
  nodeChangesRef.current ??= new NodeChangeTracker(nodes);
  // Which nodes stream, ask, failed, are trashed or unread, kept from the
  // nodes that change (see nodeStatusIndex.ts); read through nodeStatusHooks.
  const statusIndexRef = useRef<NodeStatusIndex | null>(null);
  statusIndexRef.current ??= new NodeStatusIndex(() => nodesRef.current);
  // Streamed writes wait in it until nodesRef.current is read (heldNodeWrites.ts);
  // the change trackers above learn of them when they enter the map.
  const heldWritesRef = useRef<HeldNodeWrites | null>(null);
  heldWritesRef.current ??= new HeldNodeWrites(nodesRef, (previous, next, ids) => {
    nodeChangesRef.current!.note(previous, next, ids);
    statusIndexRef.current!.note(previous, next, ids);
  });
  const nodeSubscribersRef = useRef<Map<string, Set<() => void>>>(new Map());
  const storeSubscribersRef = useRef<Set<() => void>>(new Set());
  // Bumps on every non-HIGH_FREQ dispatch. Streamed-token commits keep it
  // still so structural consumers (useStructuralSelector, Task 4) skip work
  // each frame. Locked by chatStore.structural.test.tsx.
  const structureVersionRef = useRef(0);
  // For writes that bypass dispatch: they must move it whenever they change a
  // structural field or which nodes exist (structuralWrites.test.tsx).
  const bumpStructureVersion = useCallback(() => { structureVersionRef.current += 1; }, []);
  const lastNotifiedStructureVersionRef = useRef(0);
  const structureSubscribersRef = useRef<Set<() => void>>(new Set());
  /**
   * Held true by destructive async actions (Empty Trash, single-group purge)
   * while they await the backend's explicit DELETE/purge endpoint. The 2s
   * persistence interval checks this and skips the full-state POST /sync that
   * would otherwise race the purge — a pre-purge snapshot in flight when the
   * DELETE lands would re-insert the just-purged rows. Cleared after the
   * follower setState resolves so the next interval syncs the clean state.
   */
  const syncPausedRef = useRef(false);

  const notifyNodeSubscribers = useCallback((nodeIds: Iterable<string>) => {
    const listeners = new Set<() => void>();
    for (const id of nodeIds) {
      nodeSubscribersRef.current.get(id)?.forEach((listener) => listeners.add(listener));
    }
    listeners.forEach((listener) => listener());
  }, []);

  const nodeStore = useMemo<ChatNodeStoreValue>(
    () => ({
      getNode: (nodeId) => heldWritesRef.current!.node(nodeId),
      getNodes: () => nodesRef.current,
      getSettledNodes: () => heldWritesRef.current!.settled(),
      subscribeNode: (nodeId, listener) => {
        let listeners = nodeSubscribersRef.current.get(nodeId);
        if (!listeners) {
          listeners = new Set();
          nodeSubscribersRef.current.set(nodeId, listeners);
        }
        listeners.add(listener);
        return () => {
          listeners?.delete(listener);
          if (listeners?.size === 0) nodeSubscribersRef.current.delete(nodeId);
        };
      },
      subscribe: (listener) => {
        storeSubscribersRef.current.add(listener);
        return () => {
          storeSubscribersRef.current.delete(listener);
        };
      },
      getStructureVersion: () => structureVersionRef.current,
      subscribeStructure: (listener) => {
        structureSubscribersRef.current.add(listener);
        return () => {
          structureSubscribersRef.current.delete(listener);
        };
      },
    }),
    [],
  );
  const prewarmSession = useSessionPrewarm(nodeStore.getNode, boundSessionsRef, boundSessionAtRef);

  const prefsRef = useRef(prefs);
  useEffect(() => { prefsRef.current = prefs; }, [prefs]);
  const focusedPaneRef = useRef(focusedPane);
  useEffect(() => { focusedPaneRef.current = focusedPane; }, [focusedPane]);
  const openPanesRef = useRef(openPanes);
  useEffect(() => { openPanesRef.current = openPanes; }, [openPanes]);
  const paneItemsRef = useRef(paneItems);
  paneItemsRef.current = paneItems;

  // Workspace switches intentionally discard the departing workspace's pane
  // slots. Release matching native runtimes at the same boundary so hidden
  // PTYs/WebContentsViews cannot become unreachable background processes.
  // Terminal panes are exempt: they are window-scoped and survive workspace
  // switches. Only an explicit pane close destroys their PTY.
  useEffect(() => {
    if (!hydrated || !activeProjectId) return;
    for (const item of Object.values(paneItemsRef.current)) {
      if (item.projectId === activeProjectId) continue;
      if (item.kind === 'terminal') continue;
      if (item.kind === 'browser') getElectron()?.browserDestroy?.(item.surfaceId);
      removePaneItem(item.id);
    }
  }, [activeProjectId, hydrated, removePaneItem]);

  useEffect(() => {
    if (!hydrated) return;
    for (const item of Object.values(paneItemsRef.current)) {
      // Terminal panes are window-scoped; never garbage-collected by tree/project orphan checks.
      if (item.kind === 'terminal') continue;
      const project = projects.find((candidate) => candidate.id === item.projectId);
      if (project && (item.treeId === null || project.trees.some((tree) => tree.id === item.treeId))) continue;
      if (item.kind === 'browser') getElectron()?.browserDestroy?.(item.surfaceId);
      removePaneItem(item.id);
    }
  }, [hydrated, projects, removePaneItem]);

  // Every switch of the focused pane (Ctrl+Tab, captions, tabs, the phone
  // switcher, zoom, a click, a close, a new branch) moves the viewed chat with
  // it: a chat pane is viewed, so its replies count as read; any other pane
  // leaves none.
  const viewPane = useCallback((paneId: string | null) => {
    setFocusedNodeIdState(paneId && nodesRef.current[paneId] ? paneId : null);
  }, []);

  /** useDiscardBlankBranch, made below once workspace mutations exist. */
  const discardBlankBranchRef = useRef<(nodeId: string) => void>(() => {});
  const closePaneRaw = useCallback((paneId: string, reason?: 'phone-budget') => {
    const item = paneItemsRef.current[paneId];
    if (item?.kind === 'terminal') {
      clearTerminalPaste(paneId);
      const target = terminalTargetForPane(item);
      if (target.transport === 'native') getElectron()?.terminalDestroy?.(item.surfaceId);
      // Ends the shell unless another window still shows it.
      else void closeTerminal(target.connectionId, item.surfaceId, TERMINAL_CLIENT_ID).catch(() => {});
    }
    if (item?.kind === 'browser') getElectron()?.browserDestroy?.(item.surfaceId);
    if (item) removePaneItem(paneId);
    // A chat's bound Review closes with it (paneState drops it from the slot).
    const review = boundReviewPaneId(paneId);
    if (paneItemsRef.current[review]) removePaneItem(review);

    const remaining = openPanes.filter((id) => id !== paneId && id !== review);
    closePaneState(paneId);
    if (focusedPane === paneId || focusedPane === review) viewPane(paneAfterClose((slotPanes ?? []).filter((id) => id !== review), paneId));
    else if (focusedNodeId === paneId) viewPane(focusedPane);
    // An explicit close discards an empty branch; budget eviction only drops its UI.
    if (!item && reason !== 'phone-budget') discardBlankBranchRef.current(paneId);
    // The assistant's hidden workspace is active only while its conversation
    // is open as a pane: closing that pane (×, ⌘W, ⌘J back to the panel)
    // returns to the user's workspace rather than leaving an empty one no
    // list shows.
    if (remaining.length === 0) {
      const projectsNow = projectsRef.current;
      if (isSystemWorkspace(projectsNow.find((p) => p.id === activeProjectIdRef.current))) {
        const back = userWorkspaceToReturnTo(projectsNow);
        if (back) setActiveProjectId(back);
      }
    }
  }, [closePaneState, focusedNodeId, focusedPane, openPanes, removePaneItem, slotPanes, viewPane]);

  const openPane = useCallback((paneId: string) => {
    openPaneState(paneId);
    viewPane(paneId);
  }, [openPaneState, viewPane]);
  const focusPane = useCallback((paneId: string) => {
    focusPaneState(paneId);
    viewPane(paneId);
  }, [focusPaneState, viewPane]);
  const zoomPane = useCallback((paneId: string | null) => {
    zoomPaneState(paneId);
    if (paneId !== null) viewPane(paneId);
  }, [zoomPaneState, viewPane]);

  // `dispatch` keeps nodesRef.current up-to-date synchronously for the
  // reducer path, and structural setNodes callers must do the same before
  // asking React to render. This effect is only the notification bridge for
  // React commits.
  //
  // IMPORTANT: do not copy the committed `nodes` value back into nodesRef.
  // RAF-coalesced streaming renders can commit an older snapshot after
  // nodesRef has already advanced. Treating that commit as authoritative
  // rolls the stream backward and drops text mid-reply (for example broken
  // `[FOLLOW-` prefixes in follow-up sentinels).
  // Structural refs (structureVersionRef / lastNotifiedStructureVersionRef /
  // structureSubscribersRef) are also intentionally omitted — refs are stable
  // by definition and adding them would make the gate self-defeating.
  useEffect(() => {
    const changes = nodeChangesRef.current!;
    const next = nodesRef.current;
    if (changes.from === next) return;
    // Per animation frame while a reply streams: only the nodes the
    // dispatches since the last commit named, unless something else wrote.
    const changed = changes.take(next).ids;
    if (changed.size > 0) notifyNodeSubscribers(changed);
    storeSubscribersRef.current.forEach((l) => l());

    // Structural channel: only fire when the version actually advanced since
    // the last commit. Streamed-token commits keep the version unchanged, so
    // useStructuralSelector consumers do not re-snapshot during streaming.
    const v = structureVersionRef.current;
    if (v !== lastNotifiedStructureVersionRef.current) {
      lastNotifiedStructureVersionRef.current = v;
      structureSubscribersRef.current.forEach((l) => l());
    }
    // Each status slice tells its readers only when it changed.
    statusIndexRef.current!.commit();
  }, [nodes, notifyNodeSubscribers]);

  // One tree read pool for the provider: hydration hands it the visible remote
  // thread's boot read, the lazy loader and self-heal read through it, and every
  // remote first page it reads is kept for the next boot.
  const remoteTreePageSinkRef = useRef<(project: Project, treeId: string, page: TreeMessagePage) => void>(() => {});
  const treeMessageRequestsRef = useRef<TreeMessageRequests | null>(null);
  treeMessageRequestsRef.current ??= new TreeMessageRequests({
    onRemotePage: (project, treeId, page) => remoteTreePageSinkRef.current(project, treeId, page),
  });
  const {
    runWorkspaceMutation, noteRemoteTreePage, noteBackendInstalled, pendingBackendDeletes, noteArtifactNamed, probeArtifacts,
    noteConnectionRecovered, adoptBackendStructure, structureGuards, workspacesBusy, whenWorkspacesSettled,
    hydrationError, retryHydration,
  } = useWorkspacePersistence({
    projects,
    activeProjectId,
    nodes,
    structureVersion: nodeStore.getStructureVersion(),
    structureVersionRef,
    hydrated,
    nodesRef,
    setProjects,
    setActiveProjectId,
    setNodes,
    setHydrated,
    userId,
    windowId: WINDOW_ID,
    syncPausedRef,
    dirtyDraftNodeIdsRef,
    treeMessageRequests: treeMessageRequestsRef.current,
  });
  remoteTreePageSinkRef.current = noteRemoteTreePage;

  // Structure changes made elsewhere (workspace_structure_changed on the
  // background feed): re-read the workspaces they name and merge them in.
  const structureFeedHandler = useStructureSync({
    hydrated,
    projectsRef,
    nodesRef,
    activeProjectIdRef,
    setProjects,
    setNodes,
    setActiveProjectId,
    structureVersionRef,
    prunePaneIds,
    persistence: { adoptBackendStructure, structureGuards, workspacesBusy, whenWorkspacesSettled },
  });
  const structureFeedHandlerRef = useRef(structureFeedHandler);
  structureFeedHandlerRef.current = structureFeedHandler;

  // Pane Presence — reports every open pane slot for the ACTIVE project (across all its trees,
  // not just the visible one), and the conversations Bot mode shows, each in its own workspace,
  // to the backend presence registry (design §9; W13 brief). Mounted
  // exactly once here so the reporter's own per-connection lease never gets duplicated by a
  // second mount elsewhere. Disabled entirely (empty `backends`) until the active connection's
  // capability probe confirms `paneInspection: 'v1'` support and workspace hydration completes —
  // see usePanePresenceIntegration's own doc comment for the full gate/allocation contract.
  usePanePresenceIntegration({
    windowId: WINDOW_ID,
    hydrated,
    projects,
    activeProjectId,
    activeBackendConnectionId,
    openPanesMap,
    paneItems,
    // What the active tree's layout displays (one page in single-page mode): of these, the
    // panes on screen are reported visible.
    displayedPanes: openPanes,
  });

  useEffect(() => {
    if (!hydrated) return;
    writeActiveProjectId(activeProjectBaseKey, WINDOW_ID, activeProjectId);
  }, [hydrated, activeProjectId, activeProjectBaseKey]);

  useWorkspacePrewarm(hydrated, activeWarmProject, agentStatus);

  const rafPending = React.useRef(false);
  const unwatchedRenderTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (unwatchedRenderTimer.current !== null) clearTimeout(unwatchedRenderTimer.current);
  }, []);

  const frameNodeIds = React.useRef(new Set<string>());

  // Whole-map readers (the sidebar, Home, Map) get streamed writes together
  // every UNWATCHED_STREAM_RENDER_MS: reading nodesRef.current puts every held
  // write into one new map, and ChatProvider's render walks all of it.
  const publishHeldWritesSoon = useCallback(() => {
    if (unwatchedRenderTimer.current !== null) return;
    unwatchedRenderTimer.current = setTimeout(() => {
      unwatchedRenderTimer.current = null;
      setNodes(nodesRef.current);
    }, UNWATCHED_STREAM_RENDER_MS);
  }, []);

  // The subscribers of a streamed node (an open pane, a work card) render it
  // in the next animation frame, reading the held write (getNode) without
  // building the map, so a frame costs the same however many nodes the
  // workspaces hold. A hidden page runs no frames, and publishes nothing
  // until it shows again.
  const renderStreamedWrite = useCallback((nodeId: string) => {
    if (!nodeSubscribersRef.current.has(nodeId)) {
      publishHeldWritesSoon();
      return;
    }
    frameNodeIds.current.add(nodeId);
    if (rafPending.current) return;
    rafPending.current = true;
    requestAnimationFrame(() => {
      rafPending.current = false;
      const ids = [...frameNodeIds.current];
      frameNodeIds.current.clear();
      notifyNodeSubscribers(ids);
      publishHeldWritesSoon();
    });
  }, [notifyNodeSubscribers, publishHeldWritesSoon]);

  const dispatch = useCallback((a: ChatAction) => {
    // A streamed action writes its own node alone: reduce that node, hold it,
    // and leave the map to be built when it is read (heldNodeWrites.ts).
    if (isHighFreqAction(a)) {
      const { nodeId } = a;
      const previousNode = heldWritesRef.current!.node(nodeId);
      const nextNode = previousNode ? reduceNodes({ [nodeId]: previousNode }, a)[nodeId] : undefined;
      // Something put in a blank branch (a draft typed, a message streamed
      // in) lists it: it is written below as a structural change instead.
      if (!(previousNode && nextNode && isBlankBranch(previousNode) && !isBlankBranch(nextNode))) {
        noteEndedWaits(nodeId, previousNode, nextNode);
        if (!previousNode || !nextNode || nextNode === previousNode) return;
        heldWritesRef.current!.hold(nodeId, nextNode);
        if (previousNode.composerDraft !== nextNode.composerDraft) dirtyDraftNodeIdsRef.current.add(nodeId);
        renderStreamedWrite(nodeId);
        return;
      }
    }
    // Compute next from the ref (single source of truth for "latest"),
    // update the ref synchronously, then push to React. The previous pattern
    // (inside the setNodes functional updater) relied on React running
    // updaters synchronously — which it does not reliably do across renders
    // and batched event handlers. This caused startStream(newId, …) to read
    // the old ref and bail out when called right after a 'create' dispatch.
    const previous = nodesRef.current;
    const next = reduceNodes(previous, a.type === 'create'
      && backendConnectionIdForWorkspace(a.projectId) === agentStatusConnectionRef.current
      ? { ...a, serviceTier: agentStatusRef.current?.defaultServiceTier ?? undefined } : a);
    nodesRef.current = next;
    const touched = touchedNodeIds(a);
    nodeChangesRef.current!.note(previous, next, touched);
    statusIndexRef.current!.note(previous, next, touched);
    // Before the structural version moves: Today reads it in the commit that clears the wait.
    if ('nodeId' in a) noteEndedWaits(a.nodeId, previous[a.nodeId], next[a.nodeId]);
    if ('nodeId' in a && previous[a.nodeId]?.composerDraft !== next[a.nodeId]?.composerDraft) {
      dirtyDraftNodeIdsRef.current.add(a.nodeId);
    }

    structureVersionRef.current += 1;
    // The ref is already up to date for synchronous reads (e.g. startStream right after create).
    setNodes(next);

    if (NODE_ACTIVITY_ACTIONS.has(a.type)) {
      const nodeId =
        'nodeId' in a ? a.nodeId : 'parentNodeId' in a ? a.parentNodeId : undefined;
      if (!nodeId) return;
      // No new forest when the touch changes nothing: every projects consumer would re-render for it.
      const forest = touchNodeTree(projectsRef.current, nodeId, next[nodeId]?.projectId, Date.now());
      if (forest !== projectsRef.current) setProjects(forest);
    }
  }, [renderStreamedWrite]);

  // Lazy-load: fetch the active tree's message bodies on demand when it's a
  // placeholder (hydration only eager-loads the initially-active tree).
  // Mounted after `dispatch` is defined so it can dispatch `messages-loaded`.
  const { prefetchNode: prefetchTreeForNode, ensureNodeMessages } = useLazyTreeMessages({ hydrated, activeProjectId, projects, nodesRef, dispatch, reconnectStreamingRef: reconnectStreamingNodeRef, requests: treeMessageRequestsRef.current });
  // Then the threads the sidebar and Home show: their newest messages, read at idle.
  useSidebarPreload({ hydrated, projects, activeProjectId, prefs, nodesRef, dispatch, requests: treeMessageRequestsRef.current, noteRemotePage: noteRemoteTreePage });
  const { loadOlderMessages, loadOlderUntil, ensureCompleteHistory, completing: completingHistory } = useMessageHistory(nodesRef, projectsRef, dispatch, reconnectStreamingNodeRef);
  const deferredToolCallsRef = useRef<DeferredToolCalls | null>(null);
  if (!deferredToolCallsRef.current) {
    deferredToolCallsRef.current = new DeferredToolCalls({
      nodes: () => nodesRef.current, projects: () => projectsRef.current, dispatch,
    });
  }
  useEffect(() => {
    const loader = deferredToolCallsRef.current!;
    loader.start();
    return () => loader.stop();
  }, []);
  // Sends waiting on their thread's history, their runtime's / catalog, or a
  // remote shown from the local cache.
  const preparingSends = useRef(new Set<string>());

  /** A foreground turn or host command owns the node's live state. */
  const nodeBusy = useCallback((nodeId: string) => !!cancelFns.current[nodeId] || commandsInFlightRef.current.has(nodeId), []);
  /** A send has left the composer: it may still be waiting, with nothing in the node yet. */
  const sendUnderway = useCallback((nodeId: string) => !!cancelFns.current[nodeId] || preparingSends.current.has(nodeId), []);
  // A waiting send, an export or a digest reads other nodes' histories when it goes on: all stay until it did.
  const nodeInUse = useCallback((nodeId: string) => nodeSubscribersRef.current.has(nodeId) || nodeBusy(nodeId)
    || recoveredForegroundReplayRef.current.has(nodeId) || dirtyDraftNodeIdsRef.current.has(nodeId)
    || preparingSends.current.size > 0 || completingHistory(), [nodeBusy, completingHistory]);

  /** Put what a backend read brings in into the store: it is already durable, so never written back. */
  const commitBackendInstall = useCallback((result: {
    projects: Project[];
    nodes: Record<string, ChatNodeState>;
    adoptions?: readonly StructureAdoption[];
    installed?: BackendInstalledEntities | null;
    artifactProbes?: { projectId: string; contextIds: string[] };
  }) => {
    // Before the store changes: the scan that renders it takes it as durable.
    for (const adoption of result.adoptions ?? []) adoptBackendStructure(adoption);
    if (result.installed) noteBackendInstalled(result.installed);
    if (result.projects !== projectsRef.current) setProjects(result.projects);
    if (result.artifactProbes) probeArtifacts(result.artifactProbes.projectId, result.artifactProbes.contextIds);
    if (result.nodes !== nodesRef.current) {
      nodesRef.current = result.nodes;
      structureVersionRef.current += 1;
      setNodes(result.nodes);
    }
  }, [adoptBackendStructure, noteBackendInstalled, probeArtifacts, setProjects]);

  const reconcileBackgroundGap = useCallback(async (
    gap: BackgroundReplayGap,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<ReplayGapInstall | undefined> => {
    const existing = backgroundGapReconciliationsRef.current.get(gap.chatId);
    // A reconnect re-sends the gap; a read tied to a feed that has closed since
    // is about to abort and is no answer for the new feed.
    if (existing && !existing.signal.aborted) return existing.promise;

    /**
     * Read the workspace's structure and the gap node's latest page, never the
     * workspace's bodies, and install them. Resolves the background cursor the
     * node now holds, or undefined when there is nothing to install: the node
     * is gone, moved to another thread, or this window's foreground stream
     * still owns its turn.
     */
    const install = async (nodeId: string, workspaceId: string): Promise<ReplayGapInstall | undefined> => {
      const foregroundDeadline = Date.now() + GAP_FOREGROUND_WAIT_MS;
      const read = await readAndInstallNode({
        workspaceId,
        nodeId,
        attempts: BACKGROUND_GAP_ATTEMPTS,
        signal,
        readTimeoutMs: GAP_READ_TIMEOUT_MS,
        project: () => projectsRef.current.find((candidate) => candidate.id === workspaceId),
        node: () => nodesRef.current[nodeId],
        nodeHeld: true,
        busy: () => nodeBusy(nodeId),
        // A foreground stream owns the node's live turn, and this window's
        // own turn frames never come through this feed. Hold the feed only so
        // long; the turn's own stream keeps the node current.
        idle: async () => {
          while (nodeBusy(nodeId)) {
            if (Date.now() >= foregroundDeadline) return false;
            await abortableDelay(50, signal);
          }
          return true;
        },
        fetchStructure: fetchWorkspaceStructure,
        fetchPage: fetchTreeMessagePage,
        install: ({ structure, page, readStartedAt }) => {
          const result = reconcileBackgroundWorkspaceSnapshot({
            currentProjects: projectsRef.current,
            currentNodes: nodesRef.current,
            rawWorkspace: structure,
            page,
            readStartedAt,
            guards: structureGuards,
            gap: { ...gap, nodeId },
          });
          if (!result) throw new Error(`Durable workspace snapshot omitted ${gap.chatId}`);
          if (result.needsWholeRead) return NEEDS_WHOLE_READ;
          commitBackendInstall(result);
          return result.cursor;
        },
      });
      if (read === 'exhausted') throw new Error(`The conversation kept changing while its replay gap was read: ${gap.chatId}`);
      return read === 'gone' ? undefined : read.installed;
    };

    const retries = backgroundGapRetriesRef.current;
    const reconciliation = (async (): Promise<ReplayGapInstall | undefined> => {
      const nodeId = gap.nodeId
        ?? Object.values(nodesRef.current).find((candidate) => candidate.chatId === gap.chatId)?.nodeId;
      const node = nodeId ? nodesRef.current[nodeId] : undefined;
      const project = node
        ? projectsRef.current.find((candidate) => candidate.id === node.projectId)
        : undefined;
      if (!nodeId || !node || !project) {
        throw new Error(`Cannot reconcile background gap for unknown chat ${gap.chatId}`);
      }
      // The same gap comes back on every reconnect until it reconciles.
      await abortableDelay(retries.delay(gap), signal);
      try {
        const installed = await install(nodeId, project.id);
        retries.settled(gap);
        return installed;
      } catch (error) {
        if (!signal.aborted) retries.failed(gap);
        throw error;
      }
    })().finally(() => {
      if (backgroundGapReconciliationsRef.current.get(gap.chatId)?.promise === reconciliation) {
        backgroundGapReconciliationsRef.current.delete(gap.chatId);
      }
    });
    backgroundGapReconciliationsRef.current.set(gap.chatId, { promise: reconciliation, signal });
    return reconciliation;
  }, [commitBackendInstall, nodeBusy, structureGuards]);

  const installWorkspaceSnapshot = useCallback((rawWorkspace: unknown, readStartedAt?: number): boolean => {
    // A snapshot read before one of this window's removals reached the
    // backend must not bring the removed trees and edges back.
    const merged = mergeWorkspaceSnapshot(projectsRef.current, nodesRef.current, rawWorkspace, {
      pendingDeletes: pendingBackendDeletes,
      readStartedAt,
    });
    if (!merged) return false;
    commitBackendInstall({ ...merged, installed: backendInstalledEntities(projectsRef.current, nodesRef.current, merged) });
    return true;
  }, [commitBackendInstall, pendingBackendDeletes]);

  // The backends' running-work lists answer only once every connection the
  // workspaces name sent one, a remote still shown from the cache included
  // (runningWorkStore).
  const runningWorkConnectionsKey = useMemo(
    () => Array.from(new Set([LOCAL_BACKEND_CONNECTION_ID, ...projects.map(projectConnectionId)])).sort().join('|'),
    [projects],
  );
  useEffect(() => { requireRunningWorkConnections(runningWorkConnectionsKey.split('|')); }, [runningWorkConnectionsKey]);

  // A remote shown from the local cache opens its feed once its own metadata
  // replaced the copy (that install changes `projects`): the feed's opening
  // cursor is then checked against a real hydration read, as at any boot.
  const backgroundConnectionIdsKey = useMemo(
    () => Array.from(new Set([
      LOCAL_BACKEND_CONNECTION_ID,
      ...projects.map(projectConnectionId)
        .filter((connectionId) => !backendConnectionProvisional(connectionId)),
    ])).sort().join('|'),
    [projects],
  );

  useEffect(() => {
    if (!hydrated) return;
    const connectionIds = backgroundConnectionIdsKey ? backgroundConnectionIdsKey.split('|') : [];
    for (const connectionId of connectionIds) {
      const bindings = new Map<string, { nodeId: string; handlers: StreamHandlers }>();
      const belongsToConnection = (node: ChatNodeState): boolean => {
        const project = projectsRef.current.find((candidate) => candidate.id === node.projectId);
        return (project ? projectConnectionId(project) : LOCAL_BACKEND_CONNECTION_ID) === connectionId;
      };
      // Per frame, here and in the bindings below, one node is read, not the
      // map: reading the map copies it to put in the streamed writes it holds
      // (heldNodeWrites.ts). Every ChatHub frame names its node.
      const nodeForChat = (chatId: string, envelopeNodeId?: string): ChatNodeState | undefined => {
        const byEnvelope = envelopeNodeId ? heldWritesRef.current!.node(envelopeNodeId) : undefined;
        return byEnvelope && (byEnvelope.chatId === chatId || byEnvelope.nodeId === chatId) && belongsToConnection(byEnvelope)
          ? byEnvelope
          : Object.values(nodesRef.current).find(
              (candidate) => candidate.chatId === chatId && belongsToConnection(candidate),
            );
      };
      // The holes this feed reopened for. One the reopened feed brings again
      // is let through, as before, rather than reopened for again and again.
      const resyncedHoles = new Set<string>();
      const transport = createBackgroundTurnTransport({
        connectionId,
        cursorSnapshot: () => {
          const cursors: Record<string, { turnId: string; seq: number }> = {};
          for (const node of Object.values(nodesRef.current)) {
            if (!belongsToConnection(node)) continue;
            // A bound chat's id is its node id. A chat with no applied turn
            // still names itself, so its first turn can come back as a gap.
            cursors[node.chatId ?? node.nodeId] = backgroundReplayCursor(node, !!cancelFns.current[node.nodeId])
              ?? NO_APPLIED_TURN_CURSOR;
          }
          return cursors;
        },
        onReplayGap: reconcileBackgroundGap,
        resyncFor: ({ chatId, nodeId, turnId, seq }) => {
          const node = chatId ? nodeForChat(chatId, nodeId) : undefined;
          // A chat this window does not hold is discovered. A turn it streams
          // itself never gets here (stream.ts locallyOwnedTurns); its Stop on
          // the node says nothing about this turn, which may be a self-turn
          // whose reattach the backend is about to refuse.
          if (!node || !turnId || typeof seq !== 'number') return false;
          const next = nextTurnSeq(node, turnId);
          if (seq <= next) return false;
          const hole = `${chatId}\u0000${turnId}\u0000${next}`;
          if (resyncedHoles.has(hole)) return false;
          if (resyncedHoles.size >= 256) resyncedHoles.clear();
          resyncedHoles.add(hole);
          return true;
        },
        // Each machine runs its own jobs; a remote frame's job and run ids are scoped to its connection.
        onScheduledJobRun: (event) => scheduledJobRunHandlerRef.current(scopeScheduledJobRunEvent(connectionId, event)),
        // The Scheduled page refreshes on this.
        onScheduledJobsChanged: (event) => window.dispatchEvent(new CustomEvent(SCHEDULED_JOBS_CHANGED_WINDOW_EVENT, {
          detail: scopeScheduledJobsChangedEvent(connectionId, event),
        })),
        onWorkspaceStructureChanged: (event) => structureFeedHandlerRef.current(connectionId, event),
        // Back after a disconnect, the backend may be another build: what it
        // advertised is read again before it is relied on (workspacePersistence).
        onReconnect: () => {
          for (const nodeId of boundSessionAtRef.current.keys()) {
            const node = nodesRef.current[nodeId];
            if (!node || backendConnectionIdForWorkspace(node.projectId) === connectionId) boundSessionAtRef.current.delete(nodeId);
          }
          noteConnectionRecovered(connectionId);
          if (connectionId === LOCAL_BACKEND_CONNECTION_ID) window.dispatchEvent(new Event(CHAT_SETTINGS_CHANGED_EVENT));
          if (connectionId === agentStatusConnectionRef.current) window.dispatchEvent(new Event('michi:reload-agent-status'));
        },
        handlersForChat: (chatId, envelopeNodeId) => {
          const node = nodeForChat(chatId, envelopeNodeId);
          // A conversation another device started after this window loaded:
          // install it from the backend so it shows up without a reload.
          if (!node) return unknownBackendChatRef.current(connectionId, chatId, envelopeNodeId);
          const nodeId = node.nodeId;
          // Another device can start the first turn before this renderer has
          // ever opened a native session for this existing node.
          if (!node.chatId) dispatch({ type: 'bind-chat', nodeId });
          const cached = bindings.get(chatId);
          if (cached?.nodeId === nodeId) return cached.handlers;
          const handlers = createBackgroundTurnBinding({
            chatId,
            nodeId,
            dispatch,
            lastTurnRef: {
              get current() { return heldWritesRef.current!.node(nodeId)?.lastAppliedBackgroundTurnId ?? ''; },
              set current(_value: string) {},
            },
            lastSeqRef: {
              get current() { return heldWritesRef.current!.node(nodeId)?.lastAppliedBackgroundSeq ?? -1; },
              set current(_value: number) {},
            },
            extraHandlers: sharedStreamHandlersRef.current(nodeId),
            workspaceId: () => heldWritesRef.current!.node(nodeId)?.projectId,
            onTurnEnd: (reason, endedNodeId) => {
              turnEndHandlerRef.current(reason, endedNodeId);
              discoveredTurnEndRef.current(endedNodeId);
            },
            onStreamComplete: () => streamCompleteHandlerRef.current(nodeId),
          }).createHandlers();
          bindings.set(chatId, { nodeId, handlers });
          return handlers;
        },
      });
      backgroundTransportRef.current.set(connectionId, transport);
      transport.start();
    }
    return () => {
      for (const connectionId of connectionIds) {
        backgroundTransportRef.current.get(connectionId)?.stop();
        backgroundTransportRef.current.delete(connectionId);
      }
    };
  }, [backgroundConnectionIdsKey, dispatch, hydrated, noteConnectionRecovered, reconcileBackgroundGap]);

  // Back in the foreground, or with a pane opened, the window checks itself
  // against SQLite: a feed that is down or missed a turn delays it, no more.
  const backgroundCatchUpRef = useRef<ReturnType<typeof createBackgroundCatchUp> | null>(null);
  useEffect(() => {
    if (!hydrated) return;
    const connectionOf = (node: ChatNodeState): string => (
      projectsRef.current.find((candidate) => candidate.id === node.projectId)?.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID
    );
    const catchUp = createBackgroundCatchUp({
      connectionIds: () => (backgroundConnectionIdsKey ? backgroundConnectionIdsKey.split('|') : []),
      // The workspace on screen; another one's panes check themselves as they open.
      nodesFor: (connectionId) => Object.values(nodesRef.current).filter((node) => (
        node.projectId === activeProjectIdRef.current && connectionOf(node) === connectionId
      )),
      node: (nodeId) => nodesRef.current[nodeId],
      nodeConnection: (nodeId) => {
        const node = nodesRef.current[nodeId];
        return node ? connectionOf(node) : undefined;
      },
      foregroundActive: (nodeId) => !!cancelFns.current[nodeId],
      fetchCursors: (chatIds, connectionId, signal) => fetchBackgroundCursors(chatIds, connectionId, signal),
      reconcile: (gap) => reconcileBackgroundGap(gap),
    });
    backgroundCatchUpRef.current = catchUp;
    const onForeground = () => {
      if (document.visibilityState === 'visible') catchUp.requestAll();
    };
    document.addEventListener('visibilitychange', onForeground);
    window.addEventListener('focus', onForeground);
    return () => {
      document.removeEventListener('visibilitychange', onForeground);
      window.removeEventListener('focus', onForeground);
      catchUp.dispose();
      if (backgroundCatchUpRef.current === catchUp) backgroundCatchUpRef.current = null;
    };
  }, [backgroundConnectionIdsKey, hydrated, reconcileBackgroundGap]);
  const catchUpNodes = useCallback((nodeIds: readonly string[]) => {
    backgroundCatchUpRef.current?.request(nodeIds);
  }, []);

  // A reload can happen while a turn is still active. Reattach to its per-chat
  // replay stream exactly once, as the sending window does (reattachTurnReplay).
  // A runtime self-turn is refused there (turn_background_owned) and is left
  // live: the shared background feed delivers it, and marking this node
  // done/error would hide it. When the live replay is gone, the saved turn decides.
  useEffect(() => {
    if (!hydrated) return;
    const recover = (nodeId: string) => {
      const node = nodesRef.current[nodeId];
      if (
        !node
        || node.status !== 'streaming'
        || !node.chatId
        || !node.lastAppliedTurnId
        || typeof node.lastAppliedSeq !== 'number'
        || recoveredForegroundReplayRef.current.has(nodeId)
      ) return;
      const assistantId = [...node.messages].reverse().find((message) => message.role === 'assistant')?.id;
      if (!assistantId) return;
      const chatId = node.chatId;
      const turnId = node.lastAppliedTurnId;
      let stopped = false;
      const finish = () => {
        const entry = recoveredForegroundReplayRef.current.get(nodeId);
        if (entry?.cancel === cancel) recoveredForegroundReplayRef.current.delete(nodeId);
        if (cancelFns.current[nodeId] === stop) delete cancelFns.current[nodeId];
      };
      // The turn may still be running or already saved: Retry inspects it, never re-sends its prompt.
      const fail = (message: string, errorKind: string) => {
        dispatch({ type: 'error', nodeId, assistantId, message, errorKind, turnId });
        finish();
      };
      const binding = createBackgroundTurnBinding({
        chatId,
        nodeId,
        dispatch,
        cursor: 'foreground',
        lastTurnRef: {
          get current() { return heldWritesRef.current!.node(nodeId)?.lastAppliedTurnId ?? ''; },
          set current(_value: string) {},
        },
        lastSeqRef: {
          get current() { return heldWritesRef.current!.node(nodeId)?.lastAppliedSeq ?? -1; },
          set current(_value: number) {},
        },
        extraHandlers: sharedStreamHandlersRef.current(nodeId),
        workspaceId: () => heldWritesRef.current!.node(nodeId)?.projectId,
        onTurnEnd: (reason, endedNodeId) => turnEndHandlerRef.current(reason, endedNodeId),
        onStreamComplete: () => streamCompleteHandlerRef.current(nodeId),
        onTerminal: finish,
      }).createHandlers();
      // The entry stays while the replay waits to reconnect, so Stop and
      // cleanup can end it. It replays only this turn into this assistant
      // message: once another turn owns the node, it ends instead.
      const cancel = reattachTurnReplay(chatId, {
        turnId,
        nextSeq: () => (heldWritesRef.current!.node(nodeId)?.lastAppliedSeq ?? -1) + 1,
        handlers: binding,
        isCurrent: () => {
          const current = heldWritesRef.current!.node(nodeId);
          return !stopped && recoveredForegroundReplayRef.current.get(nodeId)?.cancel === cancel
            && current?.status === 'streaming' && current.lastAppliedTurnId === turnId
            && current.messages.findLast((message) => message.role === 'assistant')?.id === assistantId;
        },
        onStale: finish,
        onBackgroundOwned: finish,
        onUnavailable: fail,
        onReplayGone: (message, errorKind) => {
          const entry = recoveredForegroundReplayRef.current.get(nodeId);
          if (!entry) return;
          entry.inspect = inspectOriginalTurn({
            chatId,
            turnId,
            onResult: ({ persisted, assistant, lastSeq, completedAt, stopReason }) => {
              const current = nodesRef.current[nodeId];
              if (stopped || current?.status !== 'streaming' || current.lastAppliedTurnId !== turnId) {
                finish();
                return;
              }
              if (!persisted || !assistant || typeof lastSeq !== 'number') {
                fail(message, errorKind);
                return;
              }
              dispatch({ type: 'recover-original-result', nodeId, turnId, assistantId, assistant, lastSeq, cursor: 'foreground' });
              binding.onDone?.(stopReason, assistant.id, turnId, true, completedAt);
            },
          });
        },
      });
      const stop = () => {
        stopped = true;
        recoveredForegroundReplayRef.current.get(nodeId)?.inspect?.();
        cancel();
        dispatch({ type: 'done', nodeId, assistantId, aborted: true });
        cancelChatAndObserve(chatId, turnId, (status) => {
          dispatch({ type: 'cancel-recovery', nodeId, assistantId, ...status });
        });
        finish();
        turnEndHandlerRef.current('cancel', nodeId);
      };
      recoveredForegroundReplayRef.current.set(nodeId, { cancel });
      cancelFns.current[nodeId] = stop;
    };
    // Expose the live closure so the lazy-loader can reattach a streaming
    // placeholder the moment its checkpoint body lands (recover() dedupes and
    // no-ops until the node has an assistant message, so re-calls are safe).
    reconnectStreamingNodeRef.current = recover;
    for (const node of Object.values(nodesRef.current)) recover(node.nodeId);
    return () => {
      for (const entry of recoveredForegroundReplayRef.current.values()) {
        entry.inspect?.();
        entry.cancel();
      }
      recoveredForegroundReplayRef.current.clear();
    };
  }, [dispatch, hydrated]);

  const heldUnreadTreeId = useUnreadHold(projects, nodes, focusedNodeId);

  // When the user moves focus to a node, mark it as viewed so the unread
  // indicator clears. On cleanup (focus departing), re-stamp viewedAt so any
  // lastAssistantAt that landed while focused is covered — without this, a
  // node that completed streaming while you were looking at it would show
  // unread the moment you navigated away.
  useEffect(() => {
    if (focusedNodeId !== null) {
      dispatch({ type: 'node-viewed', nodeId: focusedNodeId, viewedAt: Date.now() });
    }
    return () => {
      if (focusedNodeId !== null) {
        dispatch({ type: 'node-viewed', nodeId: focusedNodeId, viewedAt: Date.now() });
      }
    };
  }, [focusedNodeId, dispatch]);
  // Server completion facts: the focused node's completions are seen only while this window is in front.
  const focusedNodeFacts = focusedNodeId !== null ? nodes[focusedNodeId] : undefined;
  useFocusedNodeSeen(focusedNodeId, focusedNodeFacts?.completionSeq, focusedNodeFacts?.seenCompletionSeq, dispatch);
  // So are those of the conversations another surface shows: the panel (V, open on Chat) and Bot mode.
  const surfaceShownNodeIds = useSurfaceShownNodeIds();
  useShownNodesSeen(surfaceShownNodeIds, nodes, dispatch);
  // A failure is viewed once a pane on screen or Bot mode shows it, focused or not (the sidebar's Failed mark).
  useShownFailuresSeen(openPanes, nodes, dispatch);

  // Bulk close of the read loop — used by the unread filter's "Read all"
  // action to clear every unread chat thread at once.
  const markAllRead = useCallback(() => {
    dispatch({ type: 'mark-all-read', viewedAt: Date.now() });
  }, [dispatch]);

  const renameNodeRaw = useCallback(
    (nodeId: string, title: string) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      dispatch({ type: 'rename-node', nodeId, title: trimmed });
      // A thread's name is its root's title: a legacy name stored apart would still show.
      if (projectsRef.current.some((p) => p.trees.some((t) => t.rootNodeId === nodeId && t.name !== undefined))) {
        setProjects((prev) => prev.map((p) => reduceProject(p, { type: 'clear-thread-name', rootNodeId: nodeId })));
      }
    },
    [dispatch, setProjects],
  );

  const pinNodeRaw = useCallback(
    (nodeId: string) => {
      dispatch({ type: 'pin-node', nodeId, now: Date.now() });
    },
    [dispatch],
  );

  const unpinNodeRaw = useCallback(
    (nodeId: string) => {
      dispatch({ type: 'unpin-node', nodeId });
    },
    [dispatch],
  );

  const newNodeId = useCallback(
    (projectId = activeProjectIdRef.current) => backendEntityId(
      projectId ? backendConnectionIdForWorkspace(projectId) : LOCAL_BACKEND_CONNECTION_ID,
      allocateNodeIdsLocal(1)[0],
    ),
    [],
  );

  // Notices about a node go through the attention policy
  // (services/attention/policy.ts), which stays quiet only while this window
  // shows the node and has the user's attention.
  const presentNodeAttention = useCallback((
    nodeId: string,
    notice: Pick<AttentionIntent, 'kind' | 'title' | 'body' | 'isStillCurrent' | 'showToast'>,
  ) => {
    const node = nodesRef.current[nodeId];
    const project = node ? projectsRef.current.find((candidate) => candidate.id === node.projectId) : undefined;
    const target = {
      type: 'node' as const,
      nodeId,
      workspaceId: node?.projectId,
      backendConnectionId: project?.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID,
    };
    // That backend decides and announces this itself (attention_* frames,
    // presented below): a local notice would say it twice.
    if (isServerAttentionActive(target.backendConnectionId)) return;
    presentAttention({
      ...notice,
      key: attentionTargetKey(target),
      target,
      isTargetVisible: () => isNodeShownInWindow(nodeId, openPanesRef.current),
      onOpen: () => revealNodeRef.current(nodeId),
    });
  }, []);
  // Notices the backend decided (services/serverAttention.ts) go through the
  // same policy. Ids in the records are the backend's; this window's node and
  // workspace ids are scoped per connection. The policy's own delay re-reads
  // the record, so one resolved meanwhile (answered, seen) never shows.
  useEffect(() => {
    const localTarget = (target: ServerAttentionIntent['target']) => {
      const conn = target.backendConnectionId;
      const workspaceId = backendEntityId(conn, target.workspaceId);
      switch (target.type) {
        case 'node':
          return { type: 'node' as const, nodeId: backendEntityId(conn, target.nodeId), workspaceId, backendConnectionId: conn };
        case 'agent_run':
          return { type: 'agent_run' as const, runId: target.runId, workspaceId, backendConnectionId: conn };
        case 'agent':
          return { type: 'agent' as const, ref: target.ref, open: target.open, workspaceId, backendConnectionId: conn };
        case 'scheduled_run':
          return { type: 'scheduled_run' as const, runId: target.runId, jobId: target.jobId,
            nodeId: target.nodeId ? backendEntityId(conn, target.nodeId) : null, workspaceId, backendConnectionId: conn };
      }
    };
    /** A wait the record tells of that AskUserNotice already shows. */
    const heldServerWait = (intent: ServerAttentionIntent, target: ReturnType<typeof localTarget>): boolean => {
      const kind = intent.reason === 'question' ? 'question' : intent.reason === 'approval' ? 'approval' : null;
      if (!kind) return false;
      if (target.type === 'scheduled_run') return target.nodeId !== null && heldByWaitQueue(nodesRef.current[target.nodeId], kind);
      return target.type === 'node' && isConversationAttentionRecord(intent) && heldByWaitQueue(nodesRef.current[target.nodeId], kind);
    };
    const inView = (target: ReturnType<typeof localTarget>): boolean => {
      switch (target.type) {
        case 'node':
          return isNodeShownInWindow(target.nodeId, openPanesRef.current);
        case 'agent_run': {
          // A Run shows in the conversation that started it.
          const parent = knownAgentRunParentNodeId({ backendConnectionId: target.backendConnectionId, id: target.runId });
          return parent !== null && isNodeShownInWindow(backendEntityId(target.backendConnectionId, parent), openPanesRef.current);
        }
        case 'scheduled_run':
          return target.nodeId !== null && isNodeShownInWindow(target.nodeId, openPanesRef.current);
        case 'agent': {
          // Michi's own: its panel on the tab the record opens (this window's backend only), or the conversation it names.
          const { open } = target;
          if (open.kind === 'node') return isNodeShownInWindow(backendEntityId(target.backendConnectionId, open.nodeId), openPanesRef.current);
          if (open.kind !== 'companion' || target.backendConnectionId !== LOCAL_BACKEND_CONNECTION_ID) return false;
          const panel = getCompanionPanelState();
          return panel.open && panel.tab === open.tab;
        }
      }
    };
    /** Michi's and a scheduled run's records open through the shell's own openers; another backend's, where this window can. */
    const openTarget = (target: ReturnType<typeof localTarget>, serverTarget: ServerAttentionIntent['target']) => {
      if (target.type === 'node') {
        revealNodeRef.current(target.nodeId);
        return;
      }
      const local = target.backendConnectionId === LOCAL_BACKEND_CONNECTION_ID;
      if (target.type === 'agent') {
        if (local) requestOpenCompanionTarget(target.open);
        else if (target.open.kind === 'node') revealNodeRef.current(backendEntityId(target.backendConnectionId, target.open.nodeId));
        return;
      }
      if (target.type === 'scheduled_run' && serverTarget.type === 'scheduled_run') {
        // Any machine's run opens where it shows, by renderer ids (a remote one's scoped to its connection).
        const scoped = (id: string) => backendEntityId(target.backendConnectionId, id);
        requestOpenScheduledRun({
          runId: scoped(serverTarget.runId), jobId: scoped(serverTarget.jobId), workspaceId: scoped(serverTarget.workspaceId),
          nodeId: serverTarget.nodeId === null ? null : scoped(serverTarget.nodeId),
        });
        return;
      }
      if (target.type !== 'agent_run') return;
      // In its conversation's Background work drawer, as that conversation's subagent.
      openAgentRun({ backendConnectionId: target.backendConnectionId, id: target.runId }, target.workspaceId);
    };
    return subscribeServerAttention((intent, presentation) => {
      const target = localTarget(intent.target);
      const key = attentionTargetKey(target);
      presentAttention({
        key,
        kind: intent.kind,
        reason: intent.reason,
        title: intent.title,
        body: intent.body,
        target,
        source: 'server',
        // Another window holds the claim: it alone raises the OS notification.
        osNotification: presentation.claimed ? 'auto' : 'never',
        isTargetVisible: () => inView(target),
        isStillCurrent: () => activeServerAttentionRecord(target.backendConnectionId, intent.serverId) !== undefined,
        // A question or tool approval this window holds is in AskUserNotice already: no
        // toast saying it again. Only the conversation's own record (a workflow's waits
        // are not in the notice), or a scheduled run's record of its thread's wait.
        showToast: () => !heldServerWait(intent, target),
        onOpen: () => {
          try {
            openTarget(target, intent.target);
          } catch (error) {
            // Its workspace is not loaded in this window.
            console.warn('[attention] could not open the notice target', error);
          }
        },
      });
      return () => dismissAttention(key, intent.kind);
    }, { isTargetInView: (intent) => inView(localTarget(intent.target)) });
  }, []);
  // An approval or question answered (here, elsewhere or automatically): its
  // "needs input" notice is moot once nothing on the node waits for the user.
  const dismissAnsweredAttention = useCallback((nodeId: string) => {
    const node = nodesRef.current[nodeId];
    if (node?.pendingPermission || (node?.pendingUserInput && !node.pendingUserInput.resolved)) return;
    dismissAttention(attentionTargetKey({ type: 'node', nodeId }), 'needs_input');
  }, []);

  /** Feature side effects shared by foreground and runtime self-turn streams. */
  const createSharedStreamHandlers = useCallback((nodeId: string): Omit<Partial<StreamHandlers>, 'onEnvelope' | 'onTurnStart' | 'onDone' | 'onError' | 'onErrorPayload'> => ({
    onArtifactSaved: (name, filePath, size, contextId, pageId) => {
      const projectId = nodesRef.current[nodeId]?.projectId;
      if (!projectId) return;
      setProjects((prev) => prev.map((project) => {
        if (project.id !== projectId) return project;
        const existing = (project.artifacts ?? []).find((context) => artifactNameKey(context.name) === artifactNameKey(name));
        return reduceProject(project, {
          type: 'upsert-context',
          projectId,
          context: { id: contextId ?? existing?.id, name, filePath, size, type: artifactTypeForPath(filePath), kind: 'embedded', source: 'agent', origin: existing?.origin ?? { nodeId }, ...(pageId ? { pageId } : {}) },
        });
      }));
      notifyArtifactPage(projectId, pageId);
    },
    onArtifactUpdated: (name, filePath, size, contextId, pageId) => {
      const projectId = nodesRef.current[nodeId]?.projectId;
      if (!projectId) return;
      setProjects((prev) => prev.map((project) => project.id === projectId
        ? reduceProject(project, {
            type: 'update-context-by-name',
            projectId,
            context: { id: contextId, name, filePath, size, type: artifactTypeForPath(filePath), kind: 'embedded', source: 'agent', ...(pageId ? { pageId } : {}) },
          })
        : project));
      notifyArtifactPage(projectId, pageId);
    },
    // The backend already removed the row; dropping it here keeps this
    // window's persistence from writing it back. A replay of an artifact
    // already gone changes nothing.
    onArtifactDeleted: (name, contextId) => {
      const projectId = nodesRef.current[nodeId]?.projectId;
      if (!projectId) return;
      const held = projectsRef.current.find((project) => project.id === projectId)?.artifacts;
      const goneId = deletedArtifactId(held, { name, contextId });
      notifyArtifactPage(projectId, held?.find((artifact) => artifact.id === goneId)?.pageId);
      setProjects((prev) => prev.map((project) => {
        if (project.id !== projectId) return project;
        const id = deletedArtifactId(project.artifacts, { name, contextId });
        return id ? reduceProject(project, { type: 'delete-context', projectId, contextId: id }) : project;
      }));
    },
    onSpawnBranches: (topics) => {
      if (topics.length === 0) return;
      const parent = nodesRef.current[nodeId];
      if (!parent) return;
      const projectId = parent.projectId;
      const owningProject = projectsRef.current.find((project) => project.id === projectId);
      const treeId = owningProject ? findTreeIdForNode(nodeId, owningProject) : null;
      const spawned = topics.map((topic) => ({
        nodeId: topic.nodeId ?? topic.chatId,
        chatId: topic.chatId,
        title: topic.title,
        runtimeId: parent.runtimeId,
      }));
      const lastAssistantId = [...parent.messages]
        .reverse()
        .find((message) => message.role === 'assistant')?.id;
      const spawnCreatedAt = Date.now();
      dispatch({ type: 'agent-spawn', parentNodeId: nodeId, projectId, nodes: spawned });
      setProjects((prev) => prev.map((project) => project.id === projectId
        ? {
            ...project,
            chatIds: [...project.chatIds, ...spawned.map((child) => child.nodeId)
              .filter((nodeId) => !project.chatIds.includes(nodeId))],
            edges: [
              ...project.edges,
              ...spawned
                .filter((child) => !project.edges.some((edge) =>
                  edge.source === nodeId && edge.target === child.nodeId && isBranchEdge(edge)))
                .map((child) => makeBranchEdge({
                source: nodeId,
                target: child.nodeId,
                kind: 'branch',
                anchorMessageId: lastAssistantId,
                createdAt: spawnCreatedAt,
              })),
            ],
          }
        : project));
      if (treeId) {
        for (const child of spawned) appendPaneInTree(projectId, treeId, child.nodeId);
      }
      // The backend started each child's first turn before this frame, so the
      // feed brought its first frames while this window did not hold the
      // child. Reopened now, it names the children, and the backend sends each
      // a replay gap: its turn so far, then the frames after it, live.
      const transport = backgroundTransportRef.current.get(owningProject ? projectConnectionId(owningProject) : LOCAL_BACKEND_CONNECTION_ID);
      if (transport) {
        transport.resync();
      } else {
        for (const child of spawned) void installBackendNodeRef.current(projectId, child.nodeId, true).catch(() => {});
      }
    },
    onPermissionResolved: (data) => {
      dispatch({ type: 'permission-resolved', nodeId, requestId: data.requestId });
      dismissAnsweredAttention(nodeId);
    },
    onPermissionRequest: (data) => {
      dispatch({ type: 'permission-request', nodeId, permission: { ...data, since: rendererTimeOf(data.observedAt, data.assistantId) } });
      // The agent's conversation V notifies like any other, under its name (DESIGN-v2 §1.5).
      // In the window, the Needs you notice (AskUserNotice) shows the approval: no toast repeats it.
      presentNodeAttention(nodeId, {
        kind: 'needs_input',
        ...approvalAttentionCopy(
          isAssistantConversation(projectsRef.current, nodeId) ? companionNoticeTitle('approval') : nodesRef.current[nodeId]?.title,
          data.title,
        ),
        isStillCurrent: () => nodesRef.current[nodeId]?.pendingPermission?.requestId === data.requestId,
        showToast: () => !heldByWaitQueue(nodesRef.current[nodeId], 'approval'),
      });
    },
    onUserInputRequest: (data) => {
      dispatch({
        type: 'user-input-request',
        nodeId,
        assistantId: data.assistantId,
        userInput: { requestId: data.requestId, interactionId: data.interactionId, questions: data.questions, answers: [], since: rendererTimeOf(data.observedAt, data.assistantId) },
      });
      // The ask card renders inline in one pane's transcript, invisible when
      // that pane is closed or in another thread; the policy speaks unless
      // the node is in front of the user (the panel showing V counts, see
      // targetVisibility.ts) — as a tone and OS notification: in the window,
      // the AskUserNotice already shows the question, so no toast repeats it.
      // V's ask carries the agent's name (DESIGN-v2 §1.5).
      presentNodeAttention(nodeId, {
        kind: 'needs_input',
        ...questionAttentionCopy(
          isAssistantConversation(projectsRef.current, nodeId) ? companionNoticeTitle('question') : nodesRef.current[nodeId]?.title,
          data.questions[0]?.question,
        ),
        isStillCurrent: () => {
          const pending = nodesRef.current[nodeId]?.pendingUserInput;
          return !!nodesRef.current[nodeId]
            && !(pending?.requestId === data.requestId && (pending.resolved || pending.interrupted));
        },
        showToast: () => !heldByWaitQueue(nodesRef.current[nodeId], 'question'),
      });
    },
    onUserInputResolved: (data) => {
      dispatch({ type: 'user-input-resolved', nodeId, requestId: data.requestId, interactionId: data.interactionId, answers: data.answers, outcome: data.outcome });
      dismissAnsweredAttention(nodeId);
    },
  }), [dismissAnsweredAttention, dispatch, openPaneInTree, presentNodeAttention, setProjects]);
  sharedStreamHandlersRef.current = createSharedStreamHandlers;

  // The next queued entries that go as one message (nextQueuedBatch); an
  // entry a steer request owns stays.
  const queuedBatchOf = useCallback((node: ChatNodeState) => nextQueuedBatch(
    (node.pendingQueued ?? []).filter((entry) => !entry.steering),
    sendSlashEntries(node, projectsRef.current.find((project) => project.id === node.projectId), node.runtimeId ?? agentStatusRef.current?.runtime),
  ), []);

  /** Send a batch of a node's queue as one message: at its turn's end, or a paused queue's Send now. */
  const sendQueuedBatch = useCallback((endedNodeId: string, queue: ReturnType<typeof nextQueuedBatch>) => {
    const message = composeQueuedBatch(queue);
    if (!message) return;
    const { payload, quotes } = message;
    const restoredBlocks = [message.commentBlock, ...(quotes.length > 1 ? quotes.map(quote => formatQuotedSelectionContext(quote.text, quote.source)) : [])].filter(Boolean);
    const restoredQuotePrefix = restoredBlocks.length ? restoredBlocks.join('\n\n') + '\n\n' : '';
    const meta: UserSendMeta = {
      rejectedDraft: {
        ...prependToDraft(restoredQuotePrefix, { value: payload.value, mentions: payload.mentions }),
        ...(quotes.length === 1 ? { quotedText: quotes[0].text, quoteSource: quotes[0].source } : {}),
      },
      // A single quote has one structured source. Multiple independently
      // sourced quotes are saved with their framing in the message body so
      // reload/retry cannot mislabel the aggregate as an assistant selection.
      quotedText: quotes.length === 1 ? quotes[0].text : undefined,
      comments: message.comments,
      ...(quotes.length === 1 && quotes[0].source ? { quoteSource: quotes[0].source } : {}),
      attachments: payload.attachments.length > 0
        ? payload.attachments.map((attachment) => ({ ...attachment }))
        : undefined,
      displayText: message.displayText,
      // A queued send left the composer when it was queued; what the user
      // has typed since stays.
      keepDraft: true,
      // A block's answer drains alone (nextQueuedBatch) and stays marked as one.
      ...(queue.length === 1 && queue[0].blockAnswer ? { blockAnswer: queue[0].blockAnswer } : {}),
      // A picked command or skill drains alone (nextQueuedBatch).
      ...(queue.length === 1 && queue[0].slash ? { slash: queue[0].slash } : {}),
      // Each queued send's context was read when the user sent it; combined sends carry all their refs.
      metaAgentContext: mergeMetaAgentTurnContexts(queue.map((entry) => entry.metaAgentContext)),
    };
    // The batch leaves the queue only when it is sent. A turn that started
    // in between (a background turn) keeps it queued for its own end, and a
    // second turn-end callback finds it gone.
    setTimeout(() => {
      const node = nodesRef.current[endedNodeId];
      const queued = new Set((node?.pendingQueued ?? []).map((entry) => entry.id));
      if (!node || node.status === 'streaming' || !queue.every((entry) => queued.has(entry.id))) return;
      for (const entry of queue) dispatch({ type: 'dequeue-message', nodeId: endedNodeId, messageId: entry.id });
      sendMessageRef.current(endedNodeId, message.text, meta);
    }, 0);
  }, [dispatch]);

  /**
   * `neverSent`: the send failed before its prompt left (startStream). No
   * session took it, so the history binding stands and the retry uploads no
   * transcript holding the message the backend never got.
   */
  const handleTurnEnd = useCallback((reason: TurnEndReason, endedNodeId: string, neverSent = false) => {
    const ended = nodesRef.current[endedNodeId];
    // The visible answer can finish before its hidden runtime tail. If a new
    // foreground turn has already started, that older terminal callback must
    // not consume the new turn's queue or invalidate its session binding.
    if (!ended || ended.status === 'streaming') return;
    if (reason === 'error' && !neverSent) {
      boundSessionsRef.current.delete(endedNodeId);
    }
    // A turn in the agent's conversation ended: what it changed (a runtime switch, layout rules,
    // the Pages upkeep's state) is read again, whether or not the panel shows it (F1a-review #7).
    if (isCompanionNodeId(endedNodeId)) {
      noteCompanionTurnEnded(endedNodeId);
      void refreshMetaAgent();
    }
    // A queue waits for the user after an error, and after a Stop, here or in
    // another window: once its answer is cut short, what was queued may no
    // longer be what the user wants sent. Entries a steer request still owns
    // count: refused, they come back to a paused queue.
    if (reason === 'error' || reason === 'cancel') {
      if (ended.pendingQueued?.length) {
        dispatch({ type: 'mark-queue-errored', nodeId: endedNodeId, ...(reason === 'cancel' ? { stopped: true } : {}) });
      }
      return;
    }
    const queue = queuedBatchOf(ended);
    // A paused queue waits for the user (Send now), whatever turn ends next.
    if (queue.length === 0 || ended.queueErrored) return;
    sendQueuedBatch(endedNodeId, queue);
  }, [dispatch, queuedBatchOf, sendQueuedBatch]);
  turnEndHandlerRef.current = handleTurnEnd;

  /** Stream a message. Lazily creates the backend chat session on first use. */
  const startStream = useCallback(
    async (
      nodeId: string,
      text: string,
      opts?: { rerun?: { assistantId: string; sent: boolean; controller: AbortController } },
      meta?: UserSendMeta,
    ) => {
      const tSubmit = perf.now();
      perf.mark('client:user_submit', { nodeId, textLen: text.length });
      startupMarkOnce('first_message_send', { nodeId, textLen: text.length });
      let n = nodesRef.current[nodeId];
      if (!n) return;
      // A typed `@name` of an Artifact with a page goes as that page, as its
      // chip does; the composer has turned most into chips already.
      const typedText = text;
      const typedMentions = typedArtifactMentionsToTokens(text, projectsRef.current.find((p) => p.id === n!.projectId)?.artifacts ?? []);
      if (typedMentions.mentions.length) {
        text = typedMentions.text;
        meta = { ...meta, mentions: [...(meta?.mentions ?? []), ...typedMentions.mentions] };
      }
      // The agent's conversation: what this message carries is read now, as the user sends it, and
      // goes with it however long the waits below and ensureSession take (F1a-review #1). Undefined
      // for other chats.
      const metaAgentContext = meta?.metaAgentContext !== undefined ? meta.metaAgentContext : captureMetaAgentTurnContext(nodeId);
      // Named before the waits below, so the preview of a waiting send and
      // the messages it lands as share their rows (sendPreview.ts).
      const assistantId = opts?.rerun?.assistantId ?? allocateAssistantId(nodeId);
      const userSend = (userText: string, skill?: SkillMessageMetadata): Extract<ChatAction, { type: 'user-send' }> => ({
        type: 'user-send',
        nodeId,
        userText,
        assistantId,
        quotedText: meta?.quotedText,
        attachments: meta?.attachments,
        comments: meta?.comments,
        mentions: meta?.mentions,
        ...(meta?.keepDraft ? { keepDraft: true } : {}),
        ...(meta?.quoteSource ? { quoteSource: meta.quoteSource } : {}),
        ...(skill ? { skill } : {}),
        ...(metaAgentContext !== undefined ? { metaAgentContext } : {}),
        ...(meta?.blockAnswer ? { blockAnswer: meta.blockAnswer } : {}),
        ...(meta?.agentRunWake ? { agentRunWake: meta.agentRunWake } : {}),
      });
      // A send that has to wait shows at once, as a running turn the pane can
      // Stop. A `/name`, which may run as a command instead, and a skill's
      // rerun wait unseen.
      let stopped = false;
      const waitAborted = new AbortController();
      // Its Stop, registered once it shows (previewSend).
      let shownStop: (() => void) | undefined;
      const endPreview = () => {
        clearSendPreview(nodeId, assistantId);
        if (shownStop && cancelFns.current[nodeId] === shownStop) delete cancelFns.current[nodeId];
      };
      const rejectSend = (stop = false) => {
        if (shownStop) {
          endPreview();
          // It never became a turn: what was queued behind it waits for the user, as after a Stop.
          dispatch({ type: 'mark-queue-errored', nodeId, ...(stop ? { stopped: true } : {}) });
        }
        dispatch({ type: 'set-composer-draft', nodeId,
          draft: meta?.rejectedDraft ?? { value: typedText, mentions: [] }, preserveExisting: true });
        meta?.onRejected?.();
      };
      // Stopped before it left: nothing reached the agent, so it goes back to
      // the composer, and the next send need not wait for this one's wait.
      const stopWait = () => {
        stopped = true;
        opts?.rerun?.controller.abort();
        waitAborted.abort();
        preparingSends.current.delete(nodeId);
        rejectSend(true);
      };
      const previewSend = () => {
        if (shownStop || meta?.skill || parseSlashInvocation((meta?.displayText ?? text).trim())) return;
        showSendPreview(nodeId, sentMessages(userSend(mentionDisplayText(meta?.displayText ?? text, nodesRef.current, n.projectId, projectsRef.current, meta?.mentions))));
        cancelFns.current[nodeId] = shownStop = stopWait;
      };
      if (commandsInFlightRef.current.has(nodeId) || preparingSends.current.has(nodeId)) {
        rejectSend();
        return;
      }
      // Shown from the local cache: the send waits (bounded) for the remote's
      // own data, so it lands on the conversation as the remote has it.
      const sendConnection = backendConnectionIdForWorkspace(n.projectId);
      if (backendConnectionProvisional(sendConnection)) {
        preparingSends.current.add(nodeId);
        previewSend();
        try { await whenBackendConnectionConfirmed(sendConnection, undefined, waitAborted.signal); }
        finally { if (!stopped) preparingSends.current.delete(nodeId); }
        if (stopped) return;
        n = nodesRef.current[nodeId];
        if (!n) {
          endPreview();
          return;
        }
        if (n.status === 'streaming') {
          rejectSend();
          return;
        }
      }
      const contextProject = projectsRef.current.find(project => project.id === n.projectId);
      const contextNodes = new Set([nodeId, ...linkedPeersOf(nodeId, contextProject?.edges ?? []),
        ...resolveAtNodeMentions(text, nodesRef.current, { workspaceId: n.projectId,
          backendConnectionId: backendConnectionIdForWorkspace(n.projectId) }).map(node => node.nodeId)]);
      for (const source of n.mergeSources ?? []) {
        contextNodes.add(source);
        for (const id of descendants(source, contextProject?.edges ?? [])) contextNodes.add(id);
      }
      if ([...contextNodes].some(id => nodesRef.current[id]?.messagesLoaded === false)) {
        preparingSends.current.add(nodeId);
        previewSend();
        try { await ensureCompleteHistory([...contextNodes]); }
        catch (error) {
          if (stopped) return;
          rejectSend();
          toast.error((error as Error).message);
          return;
        } finally { if (!stopped) preparingSends.current.delete(nodeId); }
        if (stopped) return;
        n = nodesRef.current[nodeId];
        if (!n) {
          endPreview();
          return;
        }
        if (n.status === 'streaming') {
          rejectSend();
          return;
        }
      }
      const branchProfile = firstBranchProfile(n, n.parentNodeId ? nodesRef.current[n.parentNodeId] : undefined, meta);
      const binding = branchProfile ?? meta;
      const sendRuntimeId = binding?.runtimeId ?? n.runtimeId ?? agentStatusRef.current?.runtime;
      const slashRuntimeId = meta?.slashRuntimeId ?? sendRuntimeId;
      // `/name args` runs the / entry picked for it, or the name's first: a
      // skill as a turn whose text is the arguments (the bubble keeps what was
      // typed), a command on the command path. Any other `/word` is a message.
      // A repeated message runs the skill it ran, which a cold or changed
      // catalog would not find by name.
      const slashText = meta?.displayText ?? text;
      const picked = pickedSlashEntry(meta?.slash, slashRuntimeId);
      const resolveSlash = (node: ChatNodeState) => recordedSlashSkill(meta?.skill, slashText) ?? resolveSlashRun(slashText,
        sendSlashEntries(node, projectsRef.current.find((project) => project.id === node.projectId), slashRuntimeId), picked);
      let slashRun = resolveSlash(n);
      // A typed `/name` first waits briefly for what its runtime's catalog
      // still lacks. Before any answer a chat knows only its live session's
      // commands and skills: a name they run as a runtime skill may be a
      // library skill's, which wins. A name nothing runs yet may be a command
      // of a chat without a session, or a skill the runtime is still listing
      // where the chat runs skills at all.
      const typedName = parseSlashInvocation(slashText.trim())?.name;
      const typed = !!typedName && !meta?.skill && picked?.name !== typedName;
      const catalogNeed = !typed ? null
        : !slashRun ? (isSystemWorkspace(contextProject) ? 'answer' as const : 'skills' as const)
          : slashRun.kind === 'skill' && slashRun.skill.origin === 'runtime' ? 'answer' as const : null;
      const catalogWait = catalogNeed && slashRuntimeId
        ? settleSkillCatalog(n.projectId, slashRuntimeId, SLASH_CATALOG_WAIT_MS, catalogNeed) : null;
      if (catalogWait) {
        preparingSends.current.add(nodeId);
        try { await catalogWait; } finally { preparingSends.current.delete(nodeId); }
        n = nodesRef.current[nodeId];
        if (!n) return;
        if (n.status === 'streaming') {
          rejectSend();
          return;
        }
        slashRun = resolveSlash(n);
      }
      const skillSend = slashRun?.kind === 'skill' ? slashRun : null;
      // A command is the whole message: with a quote, comments or files it is prose.
      const command = slashRun?.kind === 'command' && text.trim() === slashText.trim() ? slashRun : null;
      const wireText = skillSend ? skillWireText(skillSend.args, meta) : text;
      const priorMessagesForResume = n.chatId && boundSessionsRef.current.has(nodeId)
        ? undefined
        : n.messages
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .map((m) => ({
            role: m.role,
            text: visibleMessageText(m),
          }));

      // Gather linked peers whose context hasn't been injected yet, so we
      // can bridge them into this node's session.
      const owningProject = projectsRef.current.find((p) => p.id === n.projectId);
      const consumed = new Set(n.consumedLinks ?? []);
      const peerIds = linkedPeersOf(nodeId, owningProject?.edges ?? []).filter(
        (pid) => !consumed.has(pid),
      );
      const peerBlocks = peerIds
        .map((pid) => buildMergeContextBlock(nodesRef.current[pid]))
        .filter((b): b is string => !!b);

      const parentNode = n.parentNodeId ? nodesRef.current[n.parentNodeId] : undefined;
      // Digest parents have no chatId — create a fresh/compatible session and
      // inject the digest content as a preamble block instead. When the caller
      // re-anchored the branch edge (a branch of a digest hangs under the
      // originating tree's root), registration keeps the digest as first-send context.
      const parentChatId = parentNode && parentNode.kind !== 'digest'
        ? parentNode.chatId ?? undefined
        : undefined;
      const cwd = owningProject?.cwd;
      const mergeContextsFromMerge = buildSubtreeContextBlocks(
        n.mergeSources ?? [],
        nodesRef.current,
        owningProject?.edges ?? [],
        (id) => !nodesRef.current[id]?.deletedAt,
      );
      if (n.chatId) branchContextFromRef.current.delete(nodeId);
      const contextFromNodeId = branchContextFromRef.current.get(nodeId);
      const digestSourceNode = contextFromNodeId
        ? nodesRef.current[contextFromNodeId]
        : parentNode;
      const digestParentBlock = buildDigestContextBlock(digestSourceNode);
      // Both merge sources and fresh link peers feed the same preamble slot;
      // a digest parent contributes its summary content the same way.
      const mergeContexts = [
        ...(digestParentBlock ? [digestParentBlock] : []),
        ...mergeContextsFromMerge,
        ...peerBlocks,
      ];

      // A mentioned Artifact goes as its page (@page tokens, read below).
      // `contextManifest` names only the PINNED artifacts, with
      // `artifactCount` for the rest, which the agent finds with
      // list_artifacts / search_artifacts; a backend without those tools gets
      // the list itself, at most 50 (artifactManifestForBackend) — links
      // carry a url and no filePath, so pass both and let the backend pick
      // per type.
      // Asked now so the capability probe, when one is needed, runs alongside
      // the rest of the send. When none is (no artifacts, a fresh answer),
      // ensure-session starts in this tick, without waiting a microtask.
      const knownManifest = knownArtifactManifest(sendConnection, owningProject?.artifacts);
      const artifactManifest = knownManifest ?? artifactManifestForBackend(sendConnection, owningProject?.artifacts);

      const ensureRuntimeSession = async (signal?: AbortSignal) => {
        if (!owningProject) throw new Error('workspace not found for node');
        const { contextManifest, artifactCount } = knownManifest ?? await artifactManifest;
        return ensureSession({
          nodeId,
          chatId: n.chatId,
          cwd,
          workspaceId: owningProject?.id,
          parentChatId,
          mergeContexts: mergeContexts.length > 0 ? mergeContexts : undefined,
          enableFollowUps: prefsRef.current.enableFollowUps,
          contextManifest,
          artifactCount,
          priorMessages: priorMessagesForResume,
          manualModelSelection: binding?.manualModelSelection,
          branchSelection: meta?.branchSelection,
          runtimeId: binding?.runtimeId ?? n.runtimeId,
          providerId: binding?.providerId ?? n.providerId,
          modelId: binding?.modelId ?? n.modelId,
          reasoning: binding?.reasoning !== undefined ? binding.reasoning : n.reasoning,
          // Desired agent for a brand-new thread (Home composer pre-selection).
          // Applied server-side after the fresh session is created, before this
          // first prompt streams. Ignored on resume (node already has a chatId).
          permissionMode: meta?.permissionMode ?? n.permissionMode,
          approveForMe: meta?.permissionMode ? meta.approveForMe === true : n.permissionApproveForMe === true,
          crewMemoryMode: meta?.crewMemoryMode,
          // A temporary chat's first session is created as one; a retry
          // after a failed first send asks again (the node keeps its mark).
          temporary: !n.chatId && (meta?.temporary === true || n.temporary === true) ? true : undefined,
          modeId: n.chatId ? undefined : n.currentModeId ?? undefined,
          graphPrerequisite: durableNodePrerequisite(owningProject, nodesRef.current, nodesRef.current[nodeId] ?? n),
          signal,
        });
      };

      const setupController = new AbortController();
      // A card's answer goes once it is stored (UserSendMeta.sendAfter). It
      // waits as the sends above do, shown and holding other sends back,
      // while the session is made ready: the store and ensure-session share
      // one round trip. A store that lost or failed ends the send unseen.
      let ensuring: ReturnType<typeof ensureRuntimeSession> | undefined;
      if (meta?.sendAfter) {
        preparingSends.current.add(nodeId);
        previewSend();
        if (!command) {
          ensuring = ensureRuntimeSession(setupController.signal);
          ensuring.catch(() => {}); // read where it is awaited, below
        }
        let go = false;
        try { go = await meta.sendAfter; } catch { go = false; }
        finally { if (!stopped) preparingSends.current.delete(nodeId); }
        const now = nodesRef.current[nodeId];
        if (stopped || !go || !now || now.status === 'streaming') {
          setupController.abort();
          if (stopped) return;
          if (!go || !now) { endPreview(); return; }
          rejectSend();
          return;
        }
      }

      if (command) {
        commandsInFlightRef.current.add(nodeId);
        dispatch({ type: 'command-result', nodeId, result: { command: command.name, status: 'running', message: 'Running…' } });
        void (async () => {
          // A command may be the first action after startup, or the first
          // action in an anchored blank branch. Resolve the same durable
          // session as a prompt before the runtime runs it.
          const ensured = await ensureRuntimeSession();
          dispatch({ type: 'bind-chat', nodeId, currentModeId: ensured.currentModeId,
            runtimeId: ensured.runtimeId, providerId: ensured.providerId,
            modelId: ensured.modelId, reasoning: ensured.reasoning, pendingModelChange: ensured.pendingModelChange });
          if (ensured.sessionState) dispatch({ type: 'session-state', nodeId, state: ensured.sessionState });
          boundSessionsRef.current.add(nodeId);
          boundSessionAtRef.current.set(nodeId, Date.now());
          if (ensured.lastUsedUpdated) refreshAgentStatus();
          return executeComposerCommand(nodeId, command);
        })().then((result) => {
          if (result.sessionState) dispatch({ type: 'session-state', nodeId, state: result.sessionState });
          if (typeof result.contextUsagePercentage === 'number') {
            dispatch({ type: 'context-usage', nodeId, contextUsagePercentage: result.contextUsagePercentage });
          }
          dispatch({ type: 'command-result', nodeId, result: { command: command.name,
            status: result.success ? 'completed' : 'error', message: result.message } });
          commandsInFlightRef.current.delete(nodeId);
          turnEndHandlerRef.current(result.success ? 'done' : 'error', nodeId);
        }).catch((error) => {
          dispatch({ type: 'command-result', nodeId, result: { command: command.name, status: 'error',
            message: String(error instanceof Error ? error.message : error) } });
          commandsInFlightRef.current.delete(nodeId);
          turnEndHandlerRef.current('error', nodeId);
        });
        return;
      }
      // A prompt moves the conversation on; a finished command's result goes.
      if (n.commandResult && n.commandResult.status !== 'running') {
        dispatch({ type: 'command-result', nodeId, result: null });
      }
      // Create assistant message synchronously first so status flips to 'streaming'
      // immediately, blocking concurrent submits on the same node.
      // Rewrite @node:xxx tokens to @<title> for display so the chip the user
      // typed survives in the transcript. Raw tokens are resolved later and
      // injected as context into the outgoing prompt.
      const baseDisplay = meta?.displayText ?? text;
      const displayText = mentionDisplayText(baseDisplay, nodesRef.current, n.projectId, projectsRef.current, meta?.mentions);
      // The arguments as the wire text carries them, where the runtime finds
      // them (SkillInvocationRequest.args): chat mentions leave the text and
      // come along as context instead.
      const skillArgs = skillSend
        ? mentionDisplayText(stripNodeMentionTokens(skillSend.args), nodesRef.current, n.projectId, projectsRef.current, meta?.mentions).trim()
        : '';
      dispatch(userSend(displayText, skillSend ? {
        id: skillSend.skill.id, name: skillSend.skill.name, origin: skillSend.skill.origin,
        ...(skillSend.skill.runtimeId ? { runtimeId: skillSend.skill.runtimeId } : {}), args: skillArgs,
      } : undefined));
      if (opts?.rerun) opts.rerun.sent = true;
      // After the dispatch: a render between the two still has the rows.
      endPreview();
      assistantTextBufs.current[assistantId] = '';

      let chatId = n.chatId;
      let outgoingText = wireText;
      const tEnsureStart = perf.now();
      // The empty assistant's loading dots cover session setup as well.
      let setupCancelled = false;
      const cancelSetup = () => {
        if (setupCancelled) return;
        setupCancelled = true;
        setupController.abort();
        delete assistantTextBufs.current[assistantId];
        if (cancelFns.current[nodeId] === cancelSetup) delete cancelFns.current[nodeId];
        dispatch({ type: 'done', nodeId, assistantId, aborted: true });
        handleTurnEnd('cancel', nodeId);
      };
      cancelFns.current[nodeId] = cancelSetup;
      // @page mentions (unified pages): their pages are read while the session is made ready.
      const pageScope = { workspaceId: n.projectId, backendConnectionId: backendConnectionIdForWorkspace(n.projectId) };
      const pageReading = mentionedPageIds(wireText).length > 0
        ? resolvePageReferences(wireText, pageScope, new Map((meta?.mentions ?? []).flatMap((mention) => (mention.kind === 'page' ? [[mention.refId, mention.label] as const] : []))))
        : null;
      let pageReferences: PageReference[] = [];
      try {
        if (!owningProject) throw new Error('workspace not found for node');
        if (meta?.permissionMode && !n.permissionMode) dispatch({ type: 'set-permission-mode', nodeId, mode: meta.permissionMode, approveForMe: meta.approveForMe });
        const ensured = await (ensuring ?? ensureRuntimeSession(setupController.signal));
        // Aborting the HTTP wait does not undo the server's native binding.
        // A late response must never send the cancelled prompt or bind over a newer turn.
        if (setupCancelled) return;
        perf.measure('client:ensure_session', tEnsureStart, { nodeId, strategy: ensured.resumeStrategy });
        perf.measure('client:submit_to_ensured', tSubmit, { nodeId });
        // New backends return chatId === nodeId. Ignore a legacy runtime id in
        // the compatibility field; all subsequent frontend operations address
        // the canonical nodeId.
        chatId = nodeId;
        dispatch({
          type: 'bind-chat',
          nodeId,
          currentModeId: ensured.currentModeId,
          runtimeId: ensured.runtimeId,
          providerId: ensured.providerId,
          modelId: ensured.modelId,
          reasoning: ensured.reasoning,
          pendingModelChange: ensured.pendingModelChange,
        });
        if (ensured.sessionState) dispatch({ type: 'session-state', nodeId, state: ensured.sessionState });
        boundSessionsRef.current.add(nodeId);
        boundSessionAtRef.current.set(nodeId, Date.now());
        // This send changed the runtime's remembered model. Reload status so
        // other panes switching to that runtime land on it instead of a
        // stale value from the last status load.
        if (ensured.lastUsedUpdated) refreshAgentStatus();
        if (pageReading) {
          pageReferences = await pageReading;
          if (setupCancelled) return;
        }

        if ((ensured.resumeStrategy === 'live' || ensured.resumeStrategy === 'exact') && peerBlocks.length > 0) {
          // Existing hidden context stays intact, so newly linked peer context
          // needs to ride on this user turn instead of first-message preamble.
          outgoingText =
            `The user linked a peer thread. Use the following as additional context:\n\n` +
            peerBlocks.join('\n\n') +
            `\n\n---\n\n${wireText}`;
        }
      } catch (err) {
        if (setupCancelled) {
          delete assistantTextBufs.current[assistantId];
          return;
        }
        const branchCode = (err as { code?: string }).code;
        const branchMessage = branchCode === 'BRANCH_ANCHOR_UNAVAILABLE'
          ? 'The message this branch was cut from no longer exists. Choose a different message to branch from.'
          : branchCode === 'BRANCH_PARENT_UNAVAILABLE'
            ? 'The parent conversation is no longer available, so this branch cannot be created.'
            : undefined;
        dispatch({
          type: 'error',
          nodeId,
          assistantId,
          message: branchMessage ?? ((err as Error).name === 'TimeoutError'
            ? 'Session connection timed out. The original session binding is retained; please retry.'
            : (err as Error).message || 'failed to ensure chat session'),
          // A login problem the backend tagged: the failure line offers Test connection.
          ...(branchCode === 'auth' || branchCode === 'login_required' ? { errorKind: branchCode } : {}),
        });
        delete assistantTextBufs.current[assistantId];
        // It ends as a failed turn does: what was queued behind it waits for the user.
        handleTurnEnd('error', nodeId, true);
        return;
      } finally {
        if (cancelFns.current[nodeId] === cancelSetup) delete cancelFns.current[nodeId];
      }

      // Mark these peers consumed so we don't re-inject on the next turn.
      if (peerIds.length > 0) {
        dispatch({ type: 'consume-links', nodeId, peerIds });
      }

      if (!chatId) {
        dispatch({ type: 'error', nodeId, assistantId, message: 'failed to bind chat session' });
        delete assistantTextBufs.current[assistantId];
        handleTurnEnd('error', nodeId, true);
        return;
      }

      // Resolve @node:xxx mentions — inject referenced node transcripts.
      const nodeMentionScope = { workspaceId: n.projectId, backendConnectionId: backendConnectionIdForWorkspace(n.projectId) };
      const mentionedNodes = resolveAtNodeMentions(outgoingText, nodesRef.current, nodeMentionScope);
      const cleanNodeMentionText = stripNodeMentionTokens(outgoingText);
      if (mentionedNodes.length > 0) {
        const nodeBlocks = mentionedNodes.map(mn => buildNodeTranscriptBlock(mn, nodeMentionScope));
        const cleanText = cleanNodeMentionText;
        outgoingText =
          `The user referenced the following chat nodes. Short conversations are ` +
          `included in full; for longer ones, use read_node or read_node_overview ` +
          `to retrieve full content when needed:\n\n` +
          nodeBlocks.join('\n\n') +
          `\n\n---\n\n${cleanText}`;
      } else {
        outgoingText = cleanNodeMentionText;
      }
      // Resolve @page:xxx mentions — what each page is and where, never its file (pageMentionContext.ts).
      outgoingText = withPageReferences(outgoingText, pageReferences, pageScope.backendConnectionId);

      const cancel = runChatStream({
        prompt: outgoingText,
        nodeId,
        assistantId,
        workspaceId: n.projectId,
        dispatch,
        assistantTextBufs,
        cancelFns,
        displayText,
        rejectedDraft: meta?.rejectedDraft ?? { value: meta?.displayText ?? text, mentions: [] },
        onRejected: meta?.onRejected,
        enableKiroSidecarTitle: prefsRef.current.enableKiroSidecarTitles,
        userMetadata: {
          quotedText: meta?.quotedText,
          quoteSource: meta?.quoteSource,
          attachments: meta?.attachments,
          comments: meta?.comments as Array<Record<string, unknown>> | undefined,
          ...(meta?.mentions?.length ? { mentions: meta.mentions } : {}),
          ...(metaAgentContext?.refs?.length ? { companionRefs: metaAgentContext.refs } : {}),
          ...(meta?.blockAnswer ? { blockAnswer: meta.blockAnswer } : {}),
          ...(meta?.agentRunWake ? { agentRunWake: meta.agentRunWake } : {}),
          ...(meta?.redoes ? { redoes: meta.redoes } : {}),
        },
        ...(skillSend ? { skill: { id: skillSend.skill.id, name: skillSend.skill.name, args: skillArgs } } : {}),
        ...(skillSend && slashRuntimeId ? {
          onSkillRejected: () => invalidateSkillCatalog(n.projectId, slashRuntimeId, skillSend.skill.id),
        } : {}),
        metaAgentContext,
        onTurnEnd: handleTurnEnd,
        extraHandlers: createSharedStreamHandlers(nodeId),
        onStreamComplete: () => streamCompleteHandlerRef.current(nodeId),
      });
      cancelFns.current[nodeId] = cancel;
    },
    [createSharedStreamHandlers, dispatch, handleTurnEnd, refreshAgentStatus, ensureCompleteHistory],
  );

  const {
    createProject,
    enterChatsWorkspace,
    renameProject: renameProjectRaw,
    setProjectCwd,
    addFolder,
    removeFolder,
    updateFolderLabel,
    setProjectInstructions,
    deleteProject: deleteProjectRaw,
    restoreProject: restoreProjectRaw,
    purgeProject,
    archiveProject: archiveProjectRaw,
    unarchiveProject: unarchiveProjectRaw,
    selectProject,
  } = useProjectActions({
    projects,
    activeProjectId,
    chatsWorkspaceId: CHATS_WORKSPACE_ID,
    nodesRef,
    setProjects,
    setActiveProjectId,
    setNodes,
    bumpStructureVersion,
  });

  const branchFrom = useCallback((sourceId: string) => {
    let source = nodesRef.current[sourceId];
    if (!source) throw new Error('unknown parent node');
    const project = projectsRef.current.find((p) => p.id === source.projectId);
    // A blank branch has nothing to branch from: a branch of it hangs where
    // it does, from the same message, so a blank branch never has branches
    // (isVisibleConversationNode hides it, and a hidden row hides its own).
    let fromBlank: { anchorMessageId?: string; contextFromNodeId?: string } | undefined;
    while (isBlankBranch(source) && source.parentNodeId && nodesRef.current[source.parentNodeId]) {
      const blankId = source.nodeId;
      fromBlank = {
        anchorMessageId: project?.edges.find((edge) => isBranchEdge(edge) && edge.target === blankId)?.anchorMessageId,
        contextFromNodeId: fromBlank?.contextFromNodeId ?? branchContextFromRef.current.get(blankId),
      };
      source = nodesRef.current[source.parentNodeId];
    }
    const branch = resolveBranchParent(source.nodeId, project, nodesRef.current);
    if (!branch) throw new Error('No chat to branch from');
    const contextFromNodeId = branch.contextFromNodeId ?? fromBlank?.contextFromNodeId;
    return { branchParentNodeId: branch.branchParentNodeId, ...(contextFromNodeId ? { contextFromNodeId } : {}), projectId: source.projectId, fromBlank };
  }, []);

  const registerBranches = useCallback((branch: ReturnType<typeof branchFrom>, childIds: string[], opts?: CreateChildChatOptions) => {
    const { projectId, branchParentNodeId, contextFromNodeId } = branch;
    // A branch of a blank branch starts from where that one did (branchFrom).
    const anchorMessageId = branch.fromBlank ? branch.fromBlank.anchorMessageId : opts?.anchorMessageId;
    for (const nodeId of childIds) {
      if (opts?.primaryAgent) bindPendingPrimaryAgent(nodeId, { workspaceId: projectId, ...opts.primaryAgent });
      if (contextFromNodeId) branchContextFromRef.current.set(nodeId, contextFromNodeId);
      dispatch({ type: 'create', nodeId, projectId, parentNodeId: branchParentNodeId, modeId: opts?.primaryAgent ? undefined : opts?.modeId });
    }
    const createdAt = Date.now();
    const edges = childIds.map((target) => makeBranchEdge({ source: branchParentNodeId, target, kind: 'branch', anchorMessageId, createdAt }));
    setProjects((prev) => prev.map((p) => p.id === projectId
      ? { ...p, chatIds: [...p.chatIds, ...childIds], edges: [...p.edges, ...edges] }
      : p));
    // With Bots on, a Bot's branch is never a pane here: it opens at once in the Bots area (owner 2026-12-18; spec UI16).
    const botId = prefsRef.current.enableBotMode ? nodesRef.current[branchParentNodeId]?.botId : null;
    if (botId) {
      if (childIds[0]) openNewBotBranch(childIds[0], botId);
      return;
    }
    setOpenPanes((prev) => [...prev, ...childIds.filter((id) => !prev.includes(id))]);
    if (opts?.focus !== false) {
      setFocusedPane(childIds[0]);
      viewPane(childIds[0]);
    }
  }, [dispatch, setProjects, setFocusedPane, setOpenPanes, viewPane]);

  const createChildChat = useCallback(
    async (parentNodeId: string, firstMessage: string, meta?: UserSendMeta, opts?: CreateChildChatOptions) => {
      const branch = branchFrom(parentNodeId);
      const nodeId = newNodeId(branch.projectId);
      registerBranches(branch, [nodeId], opts);
      const selection = meta?.branchSelection;
      void startStream(nodeId, firstMessage, undefined, selection ? { ...meta, ...selection, manualModelSelection: true } : meta);
      return nodeId;
    },
    [branchFrom, newNodeId, registerBranches, startStream],
  );

  const createBlankChild = useCallback(
    async (parentNodeId: string, opts?: { anchorMessageId?: string }) => {
      const branch = branchFrom(parentNodeId);
      const nodeId = newNodeId(branch.projectId);
      registerBranches(branch, [nodeId], opts);
      return nodeId;
    },
    [branchFrom, newNodeId, registerBranches],
  );

  const sameTree = useCallback(
    (a: string, b: string) => {
      const project = projects.find((p) => p.chatIds.includes(a) && p.chatIds.includes(b));
      if (!project) return false;
      return findTreeIdForNode(a, project) === findTreeIdForNode(b, project);
    },
    [projects],
  );

  const createMergedChat = useCallback(
    async (sourceNodeIds: string[]) => {
      if (sourceNodeIds.length < 2) {
        toast.error('Select at least two threads to merge.');
        throw new Error('createMergedChat requires at least 2 source nodes');
      }
      const dedup = new Set(sourceNodeIds);
      if (dedup.size !== sourceNodeIds.length) {
        toast.error('Cannot merge a thread with itself.');
        throw new Error('createMergedChat: duplicate source ids (self-merge?)');
      }
      // All sources must belong to the same workspace.
      const projectId = projects.find((p) => p.chatIds.includes(sourceNodeIds[0]))?.id;
      if (!projectId) {
        toast.error('Could not find the workspace for the selected threads.');
        throw new Error('unknown source workspace');
      }
      for (const sid of sourceNodeIds) {
        const p = projects.find((proj) => proj.chatIds.includes(sid));
        if (!p || p.id !== projectId) {
          toast.error('Cannot merge threads across workspaces.');
          throw new Error('cross-workspace merge');
        }
      }
      const sourceProject = projects.find((p) => p.id === projectId)!;
      const sourceTrees = new Set(sourceNodeIds.map((sid) => findTreeIdForNode(sid, sourceProject)));
      if (sourceTrees.size !== 1 || sourceTrees.has(null)) {
        toast.error(MERGE_ONE_THREAD);
        throw new Error('cross-thread merge');
      }
      const nodeId = newNodeId(projectId);
      const treeId = backendEntityId(backendConnectionIdForWorkspace(projectId), `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
      const now = Date.now();
      dispatch({
        type: 'create',
        nodeId,
        projectId,
        // No branch parent — merge nodes anchor a new tree of their own.
        mergeSources: sourceNodeIds,
      });
      setProjects((prev) =>
        prev.map((p) => {
          if (p.id !== projectId) return p;
          // Add merge edges first, then create the merge tree (sets activeTreeId
          // to this tree, which paneKey will pick up on the next render).
          const withEdges = {
            ...p,
            edges: [
              ...p.edges,
              ...sourceNodeIds.map((src) => ({ source: src, target: nodeId, kind: 'merge' as const })),
            ],
          };
          return reduceProject(withEdges, {
            type: 'create-tree',
            treeId,
            rootNodeId: nodeId,
            now,
            kind: 'merge',
          });
        }),
      );
      // Seed the new tree's pane slot so the merge view is visible immediately,
      // mirroring createThread (paneKey still reflects the old activeTreeId).
      setPaneSlot(projectId, treeId, [nodeId], nodeId);
      setFocusedNodeIdState(nodeId);
      return nodeId;
    },
    [dispatch, newNodeId, projects, setPaneSlot, setProjects],
  );

  const sendMessage = useCallback(
    (
      nodeId: string,
      text: string,
      meta?: UserSendMeta,
    ) => {
      // Defensive guard: when a node is already streaming, submit() in the UI
      // layer should have routed this to createChildChat (auto-branch). If we
      // ever land here on a streaming node, do nothing — auto-branching inside
      // startStream would risk recursion with createChildChat.
      const node = nodesRef.current[nodeId];
      if (node?.status === 'streaming') {
        console.warn(
          'sendMessage called on streaming node — expected createChildChat (auto-branch)',
        );
        return;
      }
      void startStream(nodeId, text, undefined, meta);
    },
    [startStream],
  );
  sendMessageRef.current = sendMessage;

  const turnInspections = useRef(new Map<string, () => void>());
  useEffect(() => () => {
    for (const detach of turnInspections.current.values()) detach();
    turnInspections.current.clear();
  }, []);

  // Reruns need the whole transcript of a partly loaded thread. The message a
  // rerun starts from is found again by id once older pages are in front of
  // it. Null when there is nothing left to rerun.
  const completeNodeHistory = useCallback(
    async (nodeId: string, fromIndex?: number): Promise<{ node: ChatNodeState; fromIndex?: number } | null> => {
      const before = nodesRef.current[nodeId];
      const anchor = fromIndex === undefined ? undefined : before?.messages[fromIndex]?.id;
      try { await ensureCompleteHistory([nodeId]); }
      catch (error) { toast.error((error as Error).message); return null; }
      const node = nodesRef.current[nodeId];
      if (!node || node.status === 'streaming') return null;
      // The page may already contain another turn. A click on the old
      // interruption must not continue (or rerun) the one that replaced it.
      if (before?.errorTurnId && interruptionCauseOfKind(before.errorKind) && before.errorTurnId !== node.errorTurnId) return null;
      if (fromIndex === undefined) return { node };
      const found = node.messages.findIndex(message => message.id === anchor);
      return found < 0 ? null : { node, fromIndex: found };
    },
    [ensureCompleteHistory],
  );

  // Drops what a rerun replaces, and the branch anchors on those messages.
  // The transcript hears first, while the replaced rows are still on screen:
  // it keeps the user message's row for the resend and fades the old reply out.
  const resendFrom = useCallback(async (node: ChatNodeState, fromIndex: number | undefined, wire: string, meta: UserSendMeta) => {
    const nodeId = node.nodeId;
    const send = { assistantId: allocateAssistantId(nodeId), sent: false, controller: new AbortController() };
    const survivingIds = computeSurvivingMessageIds(node.messages, fromIndex);
    const rerun = rerunReplacement(nodeId, node.messages, fromIndex, userMessageIdFor(send.assistantId), send.controller.signal);
    if (rerun) announceRerun(rerun);
    dispatch({ type: 'retry-trim', nodeId, fromIndex });
    setProjects((prev) =>
      prev.map((p) => {
        if (p.id !== node.projectId) return p;
        const edges = cleanupOrphanedAnchors(p.edges, nodeId, survivingIds);
        return edges === p.edges ? p : { ...p, edges };
      }),
    );
    try {
      await startStream(nodeId, wire, { rerun: send }, meta);
    } finally {
      if (!send.sent) send.controller.abort();
    }
  }, [dispatch, setProjects, startStream]);

  // A restart cut the last turn short. Its request and partial output are
  // already in the transcript, so the agent is asked to carry on from there;
  // the original request is never sent again (a second run would repeat the
  // tool calls the first one completed).
  const resumeLastTurn = useCallback(
    async (nodeId: string, binding?: SendBindingMeta) => {
      let n = nodesRef.current[nodeId];
      if (!n || n.status === 'streaming') return;
      if (n.messagesLoaded === false) {
        const completed = await completeNodeHistory(nodeId);
        if (!completed) return;
        n = completed.node;
      }
      // A turn that ended early or was stopped (its answer's mark) is carried
      // on the same way, by Continue.
      const last = n.messages.at(-1);
      const mark = n.status === 'idle' && last?.role === 'assistant' ? last.turnEnd : undefined;
      const prompt = buildResumePrompt(n.messages, interruptionCauseOfKind(n.errorKind) ?? mark ?? 'restart');
      if (!prompt) return;
      turnInspections.current.get(nodeId)?.();
      turnInspections.current.delete(nodeId);
      cancelFns.current[nodeId]?.();
      const lastUser = n.messages.findLast(message => message.role === 'user');
      void startStream(nodeId, prompt.text, undefined, {
        displayText: prompt.displayText,
        keepDraft: true,
        ...binding,
        ...(lastUser ? { redoes: redoneSource(lastUser) } : {}),
      });
    },
    [startStream, completeNodeHistory],
  );

  // A user message sent again: a retry with its stored text, or an edit with
  // new prose. An old message's stored text is already the wire text (quote
  // prefix and attachment sentinel baked in); a newer one keeps its quote,
  // attachments and review comments as fields, so they go back around the
  // prose the way the first send framed them, and the chats it mentioned go
  // back to @node tokens (its text shows them as @title).
  const resendOf = useCallback((n: ChatNodeState, source: ChatMessage, prose: string) => {
    const quote = source.quotedText;
    const attachments = source.attachments ?? [];
    // The quote keeps the framing it was sent with. A message read back
    // after a reload has lost it; in the assistant's conversation its
    // attached context is recognised by how that block opens.
    const quoteSource = source.quoteSource
      ?? (isSystemWorkspace(projectsRef.current.find((p) => p.id === n.projectId)) ? quoteSourceOf(quote) : undefined);
    const { text, mentions } = restoreMentionTokens(prose, source.mentions);
    return {
      wire: appendAttachmentsSentinel(joinMessageParts(formatCommentsBlock(source.comments ?? []), quote ?? null, text, quoteSource), attachments),
      meta: {
        keepDraft: true,
        quotedText: quote,
        ...(quote && quoteSource ? { quoteSource } : {}),
        attachments: attachments.length > 0 ? attachments.map((a) => ({ ...a })) : undefined,
        comments: source.comments,
        // An answer to a card, changed or sent again, still answers it.
        ...(source.blockAnswer ? { blockAnswer: source.blockAnswer } : {}),
        displayText: text,
        ...(mentions.length ? { mentions } : {}),
      },
    };
  }, []);

  const retryLastTurn = useCallback(
    async (nodeId: string, fromIndex?: number, binding?: SendBindingMeta, explicitRerun = false) => {
      let n = nodesRef.current[nodeId];
      if (!n || n.status === 'streaming') return;
      if (n.messagesLoaded === false) {
        const completed = await completeNodeHistory(nodeId, fromIndex);
        if (!completed) return;
        ({ node: n, fromIndex } = completed);
      }
      const action = turnErrorAction(n.errorKind);
      if (action === 'resume-turn' && !explicitRerun) {
        resumeLastTurn(nodeId, binding);
        return;
      }
      const uncertain = action === 'inspect-existing-turn';

      if (uncertain && !explicitRerun) {
        if (n.errorRecovery === 'checking') return;
        const turnId = n.errorTurnId;
        const assistantId = [...n.messages].reverse().find((m) => m.role === 'assistant')?.id;
        if (!n.chatId || !turnId || !assistantId) {
          dispatch({ type: 'error-recovery', nodeId, state: 'unavailable' });
          return;
        }
        turnInspections.current.get(nodeId)?.();
        dispatch({ type: 'error-recovery', nodeId, state: 'checking' });
        const detach = inspectOriginalTurn({
          chatId: n.chatId,
          turnId,
          onResult: ({ persisted, completedAt, assistant, lastSeq, stopReason }) => {
            turnInspections.current.delete(nodeId);
            const current = nodesRef.current[nodeId];
            // An old read must never finish or overwrite a newer execution.
            if (!current || current.status !== 'error' || current.errorTurnId !== turnId) return;
            dispatch({ type: 'error-recovery', nodeId, state: persisted ? undefined : 'unavailable' });
            if (persisted && assistant && typeof lastSeq === 'number') {
              dispatch({ type: 'recover-original-result', nodeId, turnId, assistantId, assistant, lastSeq, cursor: n.lastAppliedBackgroundTurnId === turnId && n.lastAppliedTurnId !== turnId ? 'background' : 'foreground' });
              // Named, so the completion counts once; a cancelled turn is not one.
              dispatch({ type: 'done', nodeId, assistantId: assistant.id, completedAt, turnId, ...(stopReason === 'cancelled' ? { aborted: true } : {}) });
            }
          },
        });
        turnInspections.current.set(nodeId, detach);
        return;
      }
      turnInspections.current.get(nodeId)?.();
      turnInspections.current.delete(nodeId);
      let sourceMsg: typeof n.messages[number] | undefined;
      if (fromIndex != null) {
        // Find the user message at or just before fromIndex.
        for (let j = fromIndex; j >= 0; j--) {
          if (n.messages[j]?.role === 'user') { sourceMsg = n.messages[j]; break; }
        }
      } else {
        sourceMsg = [...n.messages].reverse().find((m) => m.role === 'user');
      }
      if (!sourceMsg) return;
      cancelFns.current[nodeId]?.();
      const { wire, meta } = resendOf(n, sourceMsg, sourceMsg.text);
      const resent = resendTurnContext(nodeId, sourceMsg);
      // The skill it ran runs again; where it is gone, the backend says so.
      const resendMeta = {
        ...meta,
        redoes: redoneSource(sourceMsg),
        ...(sourceMsg.skill ? { skill: sourceMsg.skill } : {}),
        // Michi's wake prompt sent again is still Michi's, not the person's.
        ...(sourceMsg.agentRunWake ? { agentRunWake: sourceMsg.agentRunWake } : {}),
        // A model/effort picked after the failure applies to the retry,
        // the same way it would to a fresh send.
        ...binding,
        ...(resent !== undefined ? { metaAgentContext: resent } : {}),
      };
      if (uncertain && explicitRerun) void startStream(nodeId, wire, undefined, resendMeta);
      else void resendFrom(n, fromIndex, wire, resendMeta);
    },
    [dispatch, resumeLastTurn, startStream, completeNodeHistory, resendFrom, resendOf],
  );

  // An explicit rerun of an uncertain execution appends a new attempt, keeping
  // its existing output and anchors available for reference.
  const rerunLastTurn = useCallback(
    (nodeId: string, fromIndex?: number, binding?: SendBindingMeta) => retryLastTurn(nodeId, fromIndex, binding, true),
    [retryLastTurn],
  );

  // Don't resume on a failed line: its backend withdraws the waiting
  // continuation (routes/autoContinue.ts), then the line is a plain failure.
  const declineAutoContinue = useCallback(async (nodeId: string) => {
    const turnId = nodesRef.current[nodeId]?.errorTurnId;
    if (!turnId) return;
    await declineAutoContinueRequest(nodeId, turnId);
    dispatch({ type: 'error-plan', nodeId, turnId, plan: null });
  }, [dispatch]);

  // False when a turn runs on the conversation (this window's or another
  // device's): the edit would cancel and trim that newer turn, so it is not
  // sent and the editor keeps its text. Retry and Continue refuse the same
  // way, and completeNodeHistory again after a history read.
  const editAndResend = useCallback(
    (nodeId: string, fromIndex: number, newText: string, binding?: SendBindingMeta): boolean => {
      const shown = nodesRef.current[nodeId];
      if (!shown || shown.status === 'streaming') return false;
      void (async () => {
        let n = shown;
        if (n.messagesLoaded === false) {
          const completed = await completeNodeHistory(nodeId, fromIndex);
          if (!completed) return;
          n = completed.node;
          fromIndex = completed.fromIndex!;
        }
        cancelFns.current[nodeId]?.();
        // An edit that keeps the /name the message ran a skill with runs that
        // skill again; any other edit is read like a new message.
        const edited = n.messages[fromIndex];
        const slashName = (value: string) => parseSlashInvocation(value.trim())?.name.toLowerCase();
        const skill = edited?.skill && slashName(newText) !== undefined && slashName(newText) === slashName(edited.text)
          ? edited.skill : undefined;
        // The edited message keeps what it referred to (a post it replied to, handed-over rows).
        const resent = resendTurnContext(nodeId, n.messages[fromIndex]);
        // The edit replaces the prose; the quote, attachments, review comments
        // and chats the message carried go with it again.
        const { wire, meta } = edited ? resendOf(n, edited, newText) : { wire: newText, meta: { keepDraft: true } };
        // A model/effort picked since applies, as it does to a retry.
        void resendFrom(n, fromIndex, wire, {
          ...meta,
          ...(skill ? { skill } : {}),
          ...binding,
          ...(resent !== undefined ? { metaAgentContext: resent } : {}),
        });
      })();
      return true;
    },
    [completeNodeHistory, resendFrom, resendOf],
  );

  const cancelStream = useCallback((nodeId: string) => {
    const fn = cancelFns.current[nodeId];
    const node = nodesRef.current[nodeId];
    const activeTurnId = node?.activeTurnId ?? node?.lastAppliedTurnId ?? node?.lastAppliedBackgroundTurnId;
    const observeCancellation = () => {
      const assistantId = node?.messages.at(-1)?.id;
      if (assistantId) dispatch({ type: 'done', nodeId, assistantId, aborted: true });
      cancelChatAndObserve(node!.chatId!, activeTurnId, (status) => {
        if (assistantId) dispatch({ type: 'cancel-recovery', nodeId, assistantId, ...status });
      });
    };
    if (node?.status === 'streaming') {
      // Optimistic cancel: immediately transition the node to idle so the
      // composer unlocks. The backend cancel and turn cleanup happen
      // asynchronously. A follow-up waits for this exact cancelled turn's
      // cleanup; it never interrupts a different window's newer turn.
      dispatch({ type: 'optimistic-cancel', nodeId });
    }
    // A send of this window registers its cancel in the tick it marks the
    // node streaming, so a Stop always finds it. Without one, only a turn id
    // lets the backend stop the turn; with neither, nothing here runs it and
    // the optimistic cancel above is all a Stop can do. Remembering the Stop
    // instead would cancel the user's next message.
    if (fn) {
      fn();
    } else if (node?.chatId && activeTurnId) {
      observeCancellation();
    }
  }, []);

  const switchAgent = useCallback(
    async (nodeId: string, modeId: string) => {
      const n = nodesRef.current[nodeId];
      if (!n?.chatId) return;
      // Optimistic: kiro-cli 2.1.0 doesn't broadcast current_mode_update, so we
      // flip currentModeId locally. If the RPC fails we roll back.
      const prev = n.currentModeId ?? null;
      dispatch({ type: 'set-current-mode', nodeId, currentModeId: modeId });
      try {
        const updated = await setChatMode(n.chatId, modeId);
        if (updated && updated !== modeId) {
          dispatch({ type: 'set-current-mode', nodeId, currentModeId: updated });
        }
      } catch (err) {
        if (prev !== null) dispatch({ type: 'set-current-mode', nodeId, currentModeId: prev });
        throw err;
      }
    },
    [dispatch],
  );

  const setChatPermissionMode = useCallback(async (nodeId: string, choice: import('michi-shared').ChatPermissionChoice) => {
    const node = nodesRef.current[nodeId];
    const project = projectsRef.current.find((candidate) => candidate.id === node?.projectId);
    if (!node || !project) throw new Error('Chat not found');
    const { mode, approveForMe } = chatPermissionChoiceParts(choice);
    const res = await backendFetch(`${nodeBackendApiBase(nodeId)}/nodes/${encodeURIComponent(nodeId)}/permissions`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, approveForMe, graphPrerequisite: durableNodePrerequisite(project, nodesRef.current, node) }),
    });
    if (!res.ok) throw new Error('Failed to save chat permissions');
    // An older Backend ignores approveForMe: show what it saved.
    const saved = await res.json().catch(() => null) as { approveForMe?: unknown } | null;
    dispatch({ type: 'set-permission-mode', nodeId, mode, approveForMe: approveForMe && saved?.approveForMe === true });
  }, [dispatch]);

  const setChatUltracode = useCallback(async (nodeId: string, enabled: boolean) => {
    const node = nodesRef.current[nodeId];
    const project = projectsRef.current.find((candidate) => candidate.id === node?.projectId);
    if (!node || !project) throw new Error('Chat not found');
    const res = await backendFetch(`${nodeBackendApiBase(nodeId)}/nodes/${encodeURIComponent(nodeId)}/ultracode`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled, graphPrerequisite: durableNodePrerequisite(project, nodesRef.current, node) }),
    });
    if (!res.ok) {
      const failure = await res.json().catch(() => null) as { error?: unknown } | null;
      throw new Error(typeof failure?.error === 'string' && res.status < 500 ? failure.error : 'Failed to save Ultracode');
    }
    const saved = await res.json().catch(() => null) as { enabled?: unknown; sessionState?: unknown } | null;
    dispatch({ type: 'set-ultracode', nodeId, enabled: saved?.enabled === true });
    // The live session's report of what took effect (model, workflows).
    if (saved?.sessionState && typeof saved.sessionState === 'object') {
      dispatch({ type: 'session-state', nodeId, state: parseSessionState({ ...(saved.sessionState as Record<string, unknown>) }) });
    }
  }, [dispatch]);

  const setChatServiceTier = useCallback(async (nodeId: string, serviceTier: string | null) => {
    const node = nodesRef.current[nodeId];
    const project = projectsRef.current.find((candidate) => candidate.id === node?.projectId);
    if (!node || !project) throw new Error('Chat not found');
    const res = await backendFetch(`${nodeBackendApiBase(nodeId)}/nodes/${encodeURIComponent(nodeId)}/service-tier`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceTier, graphPrerequisite: durableNodePrerequisite(project, nodesRef.current, node) }),
    });
    if (!res.ok) {
      const failure = await res.json().catch(() => null) as { error?: unknown } | null;
      throw new Error(typeof failure?.error === 'string' && res.status < 500 ? failure.error : 'Failed to save the speed');
    }
    dispatch({ type: 'set-service-tier', nodeId, serviceTier });
    if (projectConnectionId(project) === agentStatusConnectionRef.current) {
      const status = agentStatusRef.current;
      if (status) {
        agentStatusRef.current = { ...status, defaultServiceTier: serviceTier };
        setAgentStatus(agentStatusRef.current);
      }
    }
  }, [dispatch]);

  const resolvePermission = useCallback((nodeId: string, optionId: string): Promise<boolean> => {
    const node = nodesRef.current[nodeId];
    if (!node?.chatId || !node.pendingPermission) return Promise.resolve(false);
    const requestId = node.pendingPermission.requestId;
    if (!node.pendingPermission.options.some((option) => option.optionId === optionId && !option.disabled)) return Promise.resolve(false);
    return respondToPermission(node.chatId, requestId, optionId)
      .then(() => {
        if (nodesRef.current[nodeId]?.pendingPermission?.requestId === requestId) dispatch({ type: 'permission-resolved', nodeId });
        return true;
      })
      .catch(() => { toast.error('Couldn’t send your answer. Try again.'); return false; });
  }, [dispatch]);

  // Both resolve whether the response landed (false after the failure toast),
  // so the ask card can take input again at once instead of waiting it out.
  const resolveUserInputRequest = useCallback((nodeId: string, answers: Array<{ question: string; answer: string }>): Promise<boolean> => {
    const node = nodesRef.current[nodeId];
    if (!node?.chatId || !node.pendingUserInput) return Promise.resolve(false);
    const { requestId, interactionId } = node.pendingUserInput;
    return respondToUserInput(node.chatId, requestId, answers, interactionId)
      .then(() => { dispatch({ type: 'user-input-resolved', nodeId, requestId, interactionId, answers, outcome: 'answered' }); return true; })
      .catch(() => { toast.error('Failed to send user input response'); return false; });
  }, [dispatch]);

  const skipUserInputRequest = useCallback((nodeId: string, inChatAnswer?: string): Promise<boolean> => {
    const node = nodesRef.current[nodeId];
    if (!node?.chatId || !node.pendingUserInput) return Promise.resolve(false);
    const { requestId, interactionId } = node.pendingUserInput;
    return skipUserInput(node.chatId, requestId, interactionId, inChatAnswer)
      .then(() => { dispatch({ type: 'user-input-resolved', nodeId, requestId, interactionId, answers: [], outcome: 'skipped' }); return true; })
      .catch(() => { toast.error('Failed to skip user input'); return false; });
  }, [dispatch]);

  const setPaneWidth = useCallback(
    (paneId: string, width: number | undefined) => {
      setPaneItemWidth(paneId, width);
      dispatch({ type: 'set-pane-width', nodeId: paneId, width });
    },
    [dispatch, setPaneItemWidth],
  );

  const addPendingComment = useCallback(
    (nodeId: string, quotedText: string, body: string, source?: QuoteSource, context?: FileFeedbackTarget): boolean => {
      if (context && (context.nodeId !== nodeId || !isFileFeedbackTargetValid(context, projectsRef.current, nodesRef.current))) return false;
      const snapshot = source?.snapshot;
      if (context && snapshot && (snapshot.backendConnectionId !== context.backendConnectionId
        || snapshot.projectId !== context.projectId
        || (snapshot.treeId != null && snapshot.treeId !== context.treeId))) return false;
      const trimmedQuote = quotedText.trim();
      const trimmedBody = body.trim();
      // Guard against empty entries: a comment needs at least the body text,
      // since a quote-only entry is what Quote reply already covers.
      if (!trimmedBody) return false;
      dispatch({
        type: 'add-comment',
        nodeId,
        comment: {
          id: randomUuid(),
          quotedText: trimmedQuote,
          body: trimmedBody,
          createdAt: Date.now(),
          ...(source ? { source } : {}),
        },
      });
      return true;
    },
    [dispatch],
  );

  const editPendingComment = useCallback(
    (nodeId: string, commentId: string, body: string) => {
      dispatch({ type: 'edit-comment', nodeId, commentId, body });
    },
    [dispatch],
  );

  const removePendingComment = useCallback(
    (nodeId: string, commentId: string) => {
      dispatch({ type: 'remove-comment', nodeId, commentId });
    },
    [dispatch],
  );

  const clearPendingComments = useCallback(
    (nodeId: string) => {
      dispatch({ type: 'clear-comments', nodeId });
    },
    [dispatch],
  );

  const steerMessage = useCallback(async (nodeId: string, text: string, options?: SteerMessageOptions, queueIds?: readonly string[]): Promise<boolean> => {
    const node = nodesRef.current[nodeId];
    if (!node?.chatId) return false;
    // The request owns every queued entry its text combines, and each remembers the one the wire names (steerOf).
    const owned = new Set(queueIds ?? (options?.queueId ? [options.queueId] : []));
    for (const queueId of owned) dispatch({ type: 'queue-steering', nodeId, queueId, steering: true, steerOf: options?.queueId });
    // Queued messages to the agent carry what they were sent with into the running turn (§2.8 T4).
    const queued = owned.size > 0 ? (node.pendingQueued ?? []).filter((entry) => owned.has(entry.id)) : [];
    // Refused, the turn did not take the message. A request that failed may still have reached it.
    let outcome: 'accepted' | 'refused' | 'unknown' = 'unknown';
    try {
      const result = await steerChat(node.chatId, text, options, mergeMetaAgentTurnContexts(queued.map((entry) => entry.metaAgentContext)));
      outcome = result.accepted ? 'accepted' : 'refused';
      if (result.accepted && result.message) dispatch({ type: 'steer-accepted', nodeId, data: result.message });
      // What the running turn took leaves the queue before the entries are released, so a turn's end cannot send it again.
      if (result.accepted) for (const queueId of owned) dispatch({ type: 'dequeue-message', nodeId, messageId: queueId });
      return result.accepted;
    } finally {
      for (const queueId of owned) {
        dispatch({ type: 'queue-steering', nodeId, queueId, steering: false, ...(outcome === 'refused' ? { steerOf: null } : {}) });
      }
      // The turn may have ended while the request held its entries, which that end then left alone. They go now,
      // as it would have sent them: a turn's receipt comes before its end, so what still waits here it did not take.
      const settled = nodesRef.current[nodeId];
      if (owned.size > 0 && outcome !== 'accepted' && settled && settled.status !== 'streaming' && !settled.queueErrored) {
        const queue = queuedBatchOf(settled);
        if (queue.length > 0) sendQueuedBatch(nodeId, queue);
      }
    }
  }, [dispatch, queuedBatchOf, sendQueuedBatch]);

  const queueMessage = useCallback(
    (nodeId: string, message: PendingQueuedMessage) => {
      // A message to the agent queued while it answers keeps what it carried when the user sent it
      // (its chips, the post it replies to, the area), for when it goes out (F1a-review #1).
      const metaAgentContext = message.metaAgentContext !== undefined ? message.metaAgentContext : captureMetaAgentTurnContext(nodeId);
      dispatch({ type: 'queue-message', nodeId, message: metaAgentContext !== undefined ? { ...message, metaAgentContext } : message });
    },
    [dispatch],
  );

  const dequeueMessage = useCallback(
    (nodeId: string, messageId: string) => {
      dispatch({ type: 'dequeue-message', nodeId, messageId });
    },
    [dispatch],
  );

  const sendQueuedNow = useCallback((nodeId: string) => {
    const node = nodesRef.current[nodeId];
    if (!node || node.status === 'streaming') return;
    dispatch({ type: 'resume-queue', nodeId });
    const queue = queuedBatchOf(node);
    if (queue.length > 0) sendQueuedBatch(nodeId, queue);
  }, [dispatch, queuedBatchOf, sendQueuedBatch]);

  const setComposerDraft = useCallback(
    (nodeId: string, draft: ComposerDraft | null) => {
      dispatch({ type: 'set-composer-draft', nodeId, draft });
    },
    [dispatch],
  );

  const fanoutBranches = useCallback(
    async (parentNodeId: string, topics: string[], opts?: { anchorMessageId?: string }, binding?: SendBindingMeta) => {
      const cleaned = topics.map((t) => t.trim()).filter(Boolean);
      if (cleaned.length === 0) return [];
      const branch = branchFrom(parentNodeId);
      const newIds = cleaned.map(() => newNodeId(branch.projectId));
      registerBranches(branch, newIds, opts);
      cleaned.forEach((topic, i) => { void startStream(newIds[i], topic, undefined, binding); });
      return newIds;
    },
    [branchFrom, newNodeId, registerBranches, startStream],
  );

  const { createDigest, refreshDigest, setDigestPrompt, markDigestViewed, deleteDigest } = useDigestOrchestration({
    projects,
    dispatch,
    nodesRef,
    setProjects,
    setNodes,
    bumpStructureVersion,
    sameTree,
    newNodeId,
    ensureCompleteHistory,
  });

  /** Open and focus a non-chat pane (a new item, or a registered one by id) in
   *  `slot`, else the item's own, then show the Dashboard. The slot is explicit
   *  because a workspace switch earlier in this tick has not rendered yet. */
  const revealPane = useCallback((
    itemOrId: PaneItem | string,
    slot?: { projectId: string; treeId: string | null },
  ): string => {
    const item = typeof itemOrId === 'string' ? paneItemsRef.current[itemOrId] : itemOrId;
    if (!item) throw new Error('Pane is no longer available');
    if (item === itemOrId) registerPaneItem(item);
    openPaneInTree(slot?.projectId ?? item.projectId, slot ? slot.treeId : item.treeId, item.id);
    setFocusedNodeIdState(null);
    navPageEvent.dispatch({ page: 'dashboard' });
    return item.id;
  }, [openPaneInTree, registerPaneItem]);


  const openPagePane = useCallback((page: { pageId: string; workspaceId: string; backendConnectionId: string; title?: string }): string => {
    const host = projectsRef.current.find((candidate) => candidate.id === activeProjectIdRef.current && !candidate.deletedAt);
    if (!host) throw new Error('No active workspace for the Page pane');
    const id = pagePaneId(page.backendConnectionId, page.workspaceId, page.pageId);
    const focused = focusedPaneRef.current;
    const shown = paneItemsRef.current[id];
    const originChatNodeId = focused && host.activeTreeId && isFileFeedbackTargetValid({
      backendConnectionId: host.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID, projectId: host.id, treeId: host.activeTreeId, nodeId: focused,
    }, projectsRef.current, nodesRef.current) ? focused : shown?.kind === 'page' ? shown.originChatNodeId : undefined;
    const item: PaneItem = {
      id,
      kind: 'page',
      ...(originChatNodeId ? { originChatNodeId } : {}),
      projectId: host.id,
      treeId: host.activeTreeId,
      title: page.title?.trim() || 'Page',
      createdAt: Date.now(),
      backendConnectionId: page.backendConnectionId,
      workspaceId: page.workspaceId,
      pageId: page.pageId,
    };
    return revealPane(item);
  }, [revealPane]);

  const openFilePane = useCallback((filePath: string, options?: { parseSourceLocation?: boolean }): string => {
    if (!activeProjectId) throw new Error('No active project');
    const raw = filePath.trim();
    if (!raw) throw new Error('No file path provided');
    const { filePath: cleanPath, line, column } = options?.parseSourceLocation
      ? parseSourceLocation(raw)
      : { filePath: raw, line: undefined, column: undefined };
    const sourceLocation = line != null ? (column != null ? { line, column } : { line }) : undefined;
    const sourceReferencePath = sourceLocation ? raw : undefined;
    const kind = filePreviewKind(cleanPath);
    const hasRenderedView = kind === 'markdown' || kind === 'html';
    const activeTreeId = projectsRef.current.find((project) => project.id === activeProjectId)?.activeTreeId ?? 'none';
    const paneTreeId = activeTreeId === 'none' ? null : activeTreeId;
    const originTarget = paneTreeId && focusedNodeId ? {
      backendConnectionId: projectsRef.current.find(project => project.id === activeProjectId)?.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID,
      projectId: activeProjectId, treeId: paneTreeId, nodeId: focusedNodeId,
    } : null;
    const originChatNodeId = originTarget && isFileFeedbackTargetValid(originTarget, projectsRef.current, nodesRef.current)
      ? originTarget.nodeId : undefined;
    const identityPath = sourceReferencePath ? `source\0${cleanPath}` : cleanPath;
    const id = singletonPaneId('file', `${activeProjectId}:${activeTreeId}`, identityPath);
    const exactPane = paneItemsRef.current[id];
    const existing = exactPane?.kind === 'file' ? exactPane : undefined;
    if (existing) {
      const previousBasename = existing.filePath.split(/[\\/]/).filter(Boolean).pop() ?? existing.filePath;
      const cleanTitle = cleanPath.split(/[\\/]/).filter(Boolean).pop() ?? cleanPath;
      updatePaneItem(existing.id, {
        originChatNodeId,
        filePath: cleanPath,
        title: existing.title === previousBasename ? cleanTitle : existing.title,
        sourceLocation,
        sourceReferencePath,
        ...(sourceLocation && hasRenderedView ? { viewMode: 'source' as const } : {}),
      });
      return revealPane(existing.id);
    }
    const title = cleanPath.split(/[\\/]/).filter(Boolean).pop() ?? cleanPath;
    return revealPane({
      id,
      kind: 'file',
      originChatNodeId,
      projectId: activeProjectId,
      treeId: paneTreeId,
      title,
      createdAt: Date.now(),
      filePath: cleanPath,
      viewMode: sourceLocation ? 'source' : hasRenderedView ? 'rendered' : 'source',
      sourceLocation,
      sourceReferencePath,
    });
  }, [activeProjectId, focusedNodeId, revealPane, updatePaneItem]);

  const openBrowserPane = useCallback((url = DEFAULT_BROWSER_URL): string => {
    if (!activeProjectId) throw new Error('No active project');
    const normalized = normalizeBrowserUrl(url) ?? DEFAULT_BROWSER_URL;
    const id = uniquePaneId('browser');
    const surfaceId = id.slice('pane:browser:'.length);
    const treeId = projectsRef.current.find((project) => project.id === activeProjectId)?.activeTreeId ?? null;
    return revealPane({
      id,
      kind: 'browser',
      projectId: activeProjectId,
      treeId,
      title: 'Browser',
      createdAt: Date.now(),
      surfaceId,
      url: normalized,
    });
  }, [activeProjectId, revealPane]);

  /** ⌃` and the palette's Open terminal: the Terminal already open beside the
   *  active thread, else a new one in the active workspace (UX-IA-11). */
  const openTerminalPane = useCallback((workspaceId?: string): string => {
    const project = projectsRef.current.find((candidate) => candidate.id === (workspaceId ?? activeProjectId) && !candidate.deletedAt);
    // The assistant's workspace is hidden: a terminal there would be out of sight once its pane closes.
    if (!project || isSystemWorkspace(project)) throw new Error('Choose a workspace to open a terminal in');
    const open = openPanesRef.current.find((id) => paneItemsRef.current[id]?.kind === 'terminal'
      && (!workspaceId || (paneItemsRef.current[id]?.projectId === workspaceId && !terminalHasExited(id))));
    if (open) {
      focusPane(open);
      navPageEvent.dispatch({ page: 'dashboard' });
      return open;
    }
    const id = uniquePaneId('terminal');
    // In the active thread's slot, where New pane puts it; the item itself names no tree.
    return revealPane(
      { id, projectId: project.id, createdAt: Date.now(), ...newTerminalPaneContent(project, id.slice('pane:terminal:'.length)) },
      { projectId: project.id, treeId: project.activeTreeId ?? null },
    );
  }, [activeProjectId, focusPane, revealPane]);

  const openLauncherPane = useCallback((): string => {
    if (!activeProjectId) throw new Error('No active project');
    const project = projectsRef.current.find((candidate) => candidate.id === activeProjectId);
    const id = uniquePaneId('launcher');
    const focusedId = focusedPaneRef.current;
    const anchorNodeId = focusedId && nodesRef.current[focusedId]?.projectId === activeProjectId
      ? focusedId
      : undefined;
    return revealPane({
      id,
      kind: 'launcher',
      projectId: activeProjectId,
      treeId: project?.activeTreeId ?? null,
      title: 'New pane',
      createdAt: Date.now(),
      anchorNodeId,
    });
  }, [activeProjectId, revealPane]);

  /** The Review pane on the active workspace's checkout, where a workflow's Apply put its changes (U12). */
  const openReviewPane = useCallback((): string => {
    if (!activeProjectId) throw new Error('No active project');
    const project = projectsRef.current.find((candidate) => candidate.id === activeProjectId);
    return revealPane({
      id: uniquePaneId('review'),
      kind: 'review',
      projectId: activeProjectId,
      treeId: project?.activeTreeId ?? null,
      title: 'Review',
      createdAt: Date.now(),
    });
  }, [activeProjectId, revealPane]);

  /**
   * Open `chatNodeId`'s Review beside it in the active slot, focused: on
   * `source` (else the one it shows), at `options.file` (null: the Overview).
   * The chat opens first when it is not open. Null when the chat is not in the
   * active workspace or there is nothing to review.
   */
  const openBoundReview = useCallback((chatNodeId: string, source?: ReviewPaneSource, options?: { file?: string | null }): string | null => {
    const node = nodesRef.current[chatNodeId];
    if (!node || node.deletedAt || node.projectId !== activeProjectIdRef.current) return null;
    const project = projectsRef.current.find((candidate) => candidate.id === node.projectId && !candidate.deletedAt);
    if (!project) return null;
    const id = boundReviewPaneId(chatNodeId);
    const current = paneItemsRef.current[id];
    const prior = current?.kind === 'review' ? current : undefined;
    const nextSource = source ?? prior?.source;
    if (!nextSource) return null;
    const sameSource = !!prior?.source && reviewPaneSourceKey(prior.source) === reviewPaneSourceKey(nextSource);
    const view = { ...(prior?.view ?? DEFAULT_REVIEW_VIEW) };
    if (options && 'file' in options) {
      if (options.file) view.file = options.file;
      else delete view.file;
    } else if (!sameSource) delete view.file;
    const item: ReviewPaneItem = {
      id,
      kind: 'review',
      projectId: project.id,
      treeId: project.activeTreeId,
      title: 'Review',
      createdAt: prior?.createdAt ?? Date.now(),
      ...(prior?.width !== undefined ? { width: prior.width } : {}),
      boundNodeId: chatNodeId,
      // A CR whose pair the pane already resolved keeps it when reopened by id alone.
      source: sameSource && prior?.source ? prior.source : nextSource,
      view,
    };
    registerPaneItem(item);
    // The chat first: the slot keeps a Review only beside its chat.
    openPaneInTree(project.id, project.activeTreeId, chatNodeId);
    openPaneInTree(project.id, project.activeTreeId, id);
    setFocusedNodeIdState(null);
    navPageEvent.dispatch({ page: 'dashboard' });
    return id;
  }, [openPaneInTree, registerPaneItem]);

  /** A conversation takes a launcher's slot and width, with focus; the launcher goes. */
  const takeLauncherSlot = useCallback((paneId: string, nodeId: string, width: number | undefined) => {
    setOpenPanes((previous) => {
      const withoutNode = previous.filter((id) => id !== nodeId);
      return withoutNode.map((id) => id === paneId ? nodeId : id);
    });
    setFocusedPane(nodeId);
    setFocusedNodeIdState(nodeId);
    if (width !== undefined) setPaneWidth(nodeId, width);
    removePaneItem(paneId);
  }, [removePaneItem, setFocusedPane, setOpenPanes, setPaneWidth]);

  const openNodeInLauncherPane = useCallback((paneId: string, nodeId: string) => {
    const launcher = paneItemsRef.current[paneId];
    if (!launcher || launcher.kind !== 'launcher') return;
    const node = nodesRef.current[nodeId];
    if (!node || node.deletedAt || node.projectId !== launcher.projectId) return;
    takeLauncherSlot(paneId, nodeId, launcher.width);
  }, [takeLauncherSlot]);

  const activateLauncherPane = useCallback(async (paneId: string, choice: PaneLauncherChoice): Promise<string> => {
    const launcher = paneItemsRef.current[paneId];
    if (!launcher || launcher.kind !== 'launcher') throw new Error('Pane launcher is no longer available');
    const project = projectsRef.current.find((candidate) => candidate.id === launcher.projectId);
    if (!project) throw new Error('Workspace is no longer available');
    const base = {
      id: paneId,
      projectId: launcher.projectId,
      treeId: launcher.treeId,
      createdAt: launcher.createdAt,
      width: launcher.width,
    };

    if (choice === 'files') {
      if (project.backendConnectionId) {
        throw new Error('Native folder browsing is unavailable for remote workspaces. Open files produced by the agent from chat artifacts instead.');
      }
      replacePaneItem(paneId, { ...base, kind: 'files', title: 'Files' });
      return paneId;
    }
    if (choice === 'review') {
      replacePaneItem(paneId, { ...base, kind: 'review', title: 'Review' });
      return paneId;
    }
    if (choice === 'terminal') {
      const runtimeId = uniquePaneId('terminal');
      replacePaneItem(paneId, { ...base, ...newTerminalPaneContent(project, runtimeId.slice('pane:terminal:'.length)) });
      return paneId;
    }
    if (choice === 'browser') {
      const runtimeId = uniquePaneId('browser');
      replacePaneItem(paneId, {
        ...base,
        kind: 'browser',
        title: 'Browser',
        surfaceId: runtimeId.slice('pane:browser:'.length),
        url: DEFAULT_BROWSER_URL,
      });
      return paneId;
    }

    const anchorNodeId = launcher.anchorNodeId && resolveBranchParent(launcher.anchorNodeId, project, nodesRef.current)
      ? launcher.anchorNodeId
      : activeTreeRootNodeId(project);
    if (!anchorNodeId) throw new Error('No chat is available to branch from');
    const nodeId = await createBlankChild(anchorNodeId);
    takeLauncherSlot(paneId, nodeId, launcher.width);
    return nodeId;
  }, [createBlankChild, replacePaneItem, takeLauncherSlot]);

  /** Move an existing detached terminal into the slot currently held by a launcher pane. */
  const adoptTerminalPane = useCallback((launcherPaneId: string, terminalPaneId: string) => {
    const launcher = paneItemsRef.current[launcherPaneId];
    const terminal = paneItemsRef.current[terminalPaneId];
    if (!launcher || launcher.kind !== 'launcher') return;
    if (!terminal || terminal.kind !== 'terminal') return;

    // Replace the launcher slot with the terminal pane id.
    setOpenPanes((prev) => prev.map((id) => (id === launcherPaneId ? terminalPaneId : id)));
    setFocusedPane(terminalPaneId);

    // Inherit the launcher's width so the pane doesn't jump.
    if (launcher.width !== undefined) {
      updatePaneItem(terminalPaneId, { width: launcher.width });
    }

    // Discard the launcher item — the terminal item already exists.
    removePaneItem(launcherPaneId);
  }, [removePaneItem, setFocusedPane, setOpenPanes, updatePaneItem]);

  /** Show a terminal a backend already runs (another window's, or one this window closed earlier) in a launcher slot. */
  const adoptBackendTerminal = useCallback((launcherPaneId: string, terminal: { terminalId: string; cwd: string }, connectionId: string) => {
    const launcher = paneItemsRef.current[launcherPaneId];
    if (!launcher || launcher.kind !== 'launcher') return;
    replacePaneItem(launcherPaneId, {
      id: launcherPaneId,
      projectId: launcher.projectId,
      treeId: null, // Terminal is window-scoped, not tree-scoped
      createdAt: launcher.createdAt,
      width: launcher.width,
      kind: 'terminal',
      title: 'Terminal',
      surfaceId: terminal.terminalId,
      cwd: terminal.cwd,
      ...terminalPaneFields({ transport: 'backend', connectionId }),
    });
  }, [replacePaneItem]);

  // Compatibility name retained for artifact shelf/link callers: artifacts
  // open as layout-only file PaneItems, not conversation-graph nodes.
  const openArtifactPane = useCallback(
    async (filePath: string, options?: { parseSourceLocation?: boolean }): Promise<string> => openFilePane(filePath, options),
    [openFilePane],
  );

  const {
    deleteSubtree,
    deleteNode: deleteNodeRaw,
    trimNode: trimNodeRaw,
    archiveNode: archiveNodeRaw,
    restoreDeletion,
    moveDeletionGroupLane,
    purgeDeletion,
    dropPurgedNodes,
    purgeDeletionAsync,
    restoreLastDeletion,
    emptyTrash,
    emptyTrashAsync,
  } = useTrashActions({
    projects,
    nodesRef,
    cancelFns,
    setProjects,
    setNodes,
    setOpenPanes,
    setFocusedPane,
    setFocusedNodeId: setFocusedNodeIdState,
    setSelection: setSelectionState,
    trashTTLDays: prefs.trashTTLDays,
    activeTreeRootNodeId,
    syncPausedRef,
    bumpStructureVersion,
  });

  const setSidebarExpandedPref = useCallback(
    (sidebarExpanded: typeof prefs.sidebarExpanded) => {
      setPref('sidebarExpanded', sidebarExpanded);
    },
    [setPref],
  );

  const extractNodeTree = useExtractNodeTree({
    projectsRef, activeProjectIdRef, nodesRef, commandsInFlightRef, boundSessionsRef,
    setProjects, setNodes, runWorkspaceMutation, prunePaneIds, setPaneSlot, selectProject,
    setFocusedNodeId: setFocusedNodeIdState, setSelection: setSelectionState,
    bumpStructureVersion,
  });
  discardBlankBranchRef.current = useDiscardBlankBranch({
    nodesRef, commandsInFlightRef, sendUnderway, runWorkspaceMutation, dropPurgedNodes, prunePaneIds,
  });

  const {
    createThread,
    archiveTree: archiveTreeRaw,
    unarchiveTree: unarchiveTreeRaw,
    pinTree: pinTreeRaw,
    unpinTree: unpinTreeRaw,
    pinProject: pinProjectRaw,
    unpinProject: unpinProjectRaw,
    renameTree: renameTreeRaw,
    activateTree,
    deleteTree: deleteTreeRaw,
    moveTreeToWorkspace: moveTreeToWorkspaceRaw,
  } = useTreeActions({
    projects,
    activeProjectId,
    nodesRef,
    dispatch,
    renameNode: renameNodeRaw,
    newNodeId,
    setProjects,
    setNodes,
    setPaneSlot,
    ensurePaneSlot,
    openPaneInTree,
    setFocusedNodeId: setFocusedNodeIdState,
    selectProject,
    deleteSubtree,
    sidebarExpanded: prefs.sidebarExpanded,
    setSidebarExpanded: setSidebarExpandedPref,
    runWorkspaceMutation,
    adoptBackendStructure,
    bumpStructureVersion,
  });

  // The user's workspace to come back to while the assistant's hidden one is
  // active (New thread, Home and the thread views return there).
  useEffect(() => {
    rememberUserWorkspace(projects.find((p) => p.id === activeProjectId));
  }, [activeProjectId, projects]);

  /** Focus the window, open `nodeId`'s pane wherever it lives, land on the
   *  Dashboard. Shared by notifications and every in-app link or button whose
   *  click should take the user to a node. */
  const revealNode = useCallback((nodeId: string, opts?: { workspaceId?: string; messageId?: string }): boolean => {
    window.focus();
    // The assistant's conversations live in its hidden workspace: they show
    // in the panel, never by switching to that workspace.
    if (revealInCompanionPanel(projectsRef.current, nodeId)) return true;
    const owner = (opts?.workspaceId
      ? projectsRef.current.find((p) => p.id === opts.workspaceId && p.chatIds.includes(nodeId))
      : undefined) ?? projectsRef.current.find((p) => p.chatIds.includes(nodeId));
    // Not loaded yet is not gone: after a first screen it opens once the rest is read.
    if (!owner) return revealWhenStructureLoads(entityConnectionId(opts?.workspaceId ?? nodeId), () => revealNodeRef.current(nodeId, opts));
    // Over the page in a narrow window the panel would hide the conversation: it
    // closes, as for a page opened from it (F1a-review #6). Docked beside the page it stays.
    if (isPhoneLayout()) closeCompanionPanel();
    const openAsPane = () => {
      navigateToNode(
        {
          projects: projectsRef.current,
          activeProjectId: activeProjectIdRef.current,
          selectProject,
          openPane,
          openPaneInTree,
          activateTree,
          setFocusedNodeId,
        },
        nodeId,
        owner.id,
      );
      navPageEvent.dispatch({ page: 'dashboard' });
      // The pane carries the jump out once it shows the message, even when it mounts later.
      if (opts?.messageId) requestMessageJump(nodeId, opts.messageId);
    };
    // With Bots on, a Bot's conversation, a branch included, opens in the Bots area (owner 2026-12-18), not as a pane here.
    if (prefsRef.current.enableBotMode
      && revealBotConversation(nodeId, { botId: nodesRef.current[nodeId]?.botId, messageId: opts?.messageId, ordinary: openAsPane })) return true;
    openAsPane();
    return true;
  }, [activateTree, openPane, openPaneInTree, selectProject, setFocusedNodeId]);
  revealNodeRef.current = revealNode;

  // The user's actions as the app exposes them, each recording its undo on
  // the window's undo history; the raw ones above stay for the store's own use.
  const {
    archiveTree,
    unarchiveTree,
    deleteTree,
    moveTreeToWorkspace,
    renameNode,
    renameTree,
    pinTree,
    unpinTree,
    pinNode,
    unpinNode,
    pinProject,
    unpinProject,
    deleteNode,
    trimNode,
    archiveNode,
    renameProject,
    archiveProject,
    unarchiveProject,
    deleteProject,
    restoreProject,
    bulkArchiveTrees,
    bulkDeleteTrees,
    bulkUnarchiveTrees,
    closePane,
  } = useUndoableActions({
    archiveTree: archiveTreeRaw,
    unarchiveTree: unarchiveTreeRaw,
    deleteTree: deleteTreeRaw,
    restoreDeletion,
    moveTreeToWorkspace: moveTreeToWorkspaceRaw,
    renameNode: renameNodeRaw,
    renameTree: renameTreeRaw,
    pinTree: pinTreeRaw,
    unpinTree: unpinTreeRaw,
    pinNode: pinNodeRaw,
    unpinNode: unpinNodeRaw,
    pinProject: pinProjectRaw,
    unpinProject: unpinProjectRaw,
    deleteNode: deleteNodeRaw,
    trimNode: trimNodeRaw,
    archiveNode: archiveNodeRaw,
    renameProject: renameProjectRaw,
    archiveProject: archiveProjectRaw,
    unarchiveProject: unarchiveProjectRaw,
    deleteProject: deleteProjectRaw,
    restoreProject: restoreProjectRaw,
    closePane: closePaneRaw,
    restorePaneInSlot,
    registerPaneItem,
    revealNode,
    selectProject,
    activateTree,
    clearTreeSelection,
  }, { projectsRef, nodesRef, activeProjectIdRef, paneItemsRef, slotPanes, focusedPane, treeSelection });

  // A multi-model run's branches next to the chat that started it. Defined
  // after the tree actions (activateTree), unlike fanoutBranches.
  const openPanesSideBySide = useCallback((callerNodeId: string, childNodeIds: readonly string[], opts?: { focusNodeId?: string }) => {
    const caller = nodesRef.current[callerNodeId];
    const project = caller ? projectsRef.current.find((p) => p.id === caller.projectId && !p.deletedAt) : undefined;
    const treeId = project ? findTreeIdForNode(callerNodeId, project) : null;
    if (!project || !treeId) return;
    const children = [...new Set(childNodeIds)].filter((id) => {
      const node = nodesRef.current[id];
      return id !== callerNodeId && !!node && !node.deletedAt && node.projectId === project.id && findTreeIdForNode(id, project) === treeId;
    });
    const group = [callerNodeId, ...children];
    const focusId = opts?.focusNodeId && group.includes(opts.focusNodeId) ? opts.focusNodeId : children[0] ?? callerNodeId;
    // With Bots on, a Bot's conversation and its branches are never panes here: the one asked for opens in the Bots area.
    if (prefsRef.current.enableBotMode && caller?.botId) {
      revealNodeRef.current(focusId);
      return;
    }
    if (project.id === activeProjectIdRef.current && treeId === project.activeTreeId) {
      // The branches sit right after the chat, even with unrelated panes open around it.
      setOpenPanes((prev) => {
        const rest = prev.filter((id) => !group.includes(id));
        const callerIndex = prev.indexOf(callerNodeId);
        if (callerIndex < 0) return [...rest, ...group];
        const at = prev.slice(0, callerIndex).filter((id) => !group.includes(id)).length;
        return [...rest.slice(0, at), ...group, ...rest.slice(at)];
      });
      setFocusedPane(focusId);
    } else {
      // Seed the destination slot before switching to it (navigateToNode explains why).
      if (project.id !== activeProjectIdRef.current) selectProject(project.id);
      for (const id of [...group.filter((id) => id !== focusId), focusId]) openPaneInTree(project.id, treeId, id);
      activateTree(treeId, project.id);
    }
    viewPane(focusId);
    navPageEvent.dispatch({ page: 'dashboard' });
  }, [activateTree, openPaneInTree, selectProject, setFocusedPane, setOpenPanes, viewPane]);

  const handleStreamComplete = useCallback((nodeId: string) => {
    // A scheduled run reports its own completion (with the job's name).
    if (scheduledNodeIdsRef.current.has(nodeId)) return;
    const node = nodesRef.current[nodeId];
    if (latestTurnIsScheduled(node?.messages)) return;
    // Agents handing work to each other: only what one showed the user (show_to_user) calls them.
    if (latestReplyIsSilentCollaboration(node)) return;
    // A check-in's post and first-run narration: the Companion's own notices
    // carry them, by its level (DESIGN-v2 §3.3). A reply in V does notify,
    // under the agent's name (the panel showing V counts as in view).
    const last = node?.messages[node.messages.length - 1];
    if (isCompanionSelfMessage(last)) return;
    const companion = isAssistantConversation(projectsRef.current, nodeId);
    // A renamed thread's root goes by the thread's name, as in the sidebar.
    const threadName = projectsRef.current.find((project) => project.id === node?.projectId)
      ?.trees.find((tree) => tree.rootNodeId === nodeId)?.name?.trim();
    // Even the focused pane: with the window in the background, nobody sees it finish.
    presentNodeAttention(nodeId, {
      kind: 'finished',
      ...completionAttentionCopy(threadName || node?.title, last?.role === 'assistant' ? finalAnswerText({ content: last.text, blocks: last.blocks, toolCalls: last.toolCalls }) : undefined),
      ...(companion ? { title: companionNoticeTitle('reply') } : {}),
      // A queued follow-up that already started makes "finished" untrue.
      isStillCurrent: () => {
        const current = nodesRef.current[nodeId];
        return !!current && current.status !== 'streaming' && !current.deletedAt;
      },
    });
  }, [presentNodeAttention]);
  streamCompleteHandlerRef.current = handleStreamComplete;

  /**
   * Install (or refresh) a thread the backend created without this renderer,
   * e.g. a scheduled run or a conversation started on another device.
   * Resolves false when its workspace is not loaded.
   */
  const installBackendNode = useCallback((workspaceId: string, nodeId: string, refresh: boolean, treeIdHint?: string | null): Promise<boolean> => {
    const key = `${workspaceId}\u0000${nodeId}\u0000${refresh ? 'refresh' : 'install'}`;
    if (!refresh) {
      const finalRefresh = backendNodeInstallsRef.current.get(`${workspaceId}\u0000${nodeId}\u0000refresh`);
      if (finalRefresh) return finalRefresh;
    }
    const pending = backendNodeInstallsRef.current.get(key);
    if (pending) return pending;
    const requestKey = `${workspaceId}\u0000${nodeId}`;
    // A newer request for the node supersedes this one: its reads stop.
    backendNodeInstallRequestsRef.current.get(requestKey)?.abort();
    const request = new AbortController();
    backendNodeInstallRequestsRef.current.set(requestKey, request);
    const { signal } = request;
    const work = (async () => {
      if (nodesRef.current[nodeId] && !refresh) return true;
      const project = projectsRef.current.find(candidate => candidate.id === workspaceId);
      const read = await readAndInstallNode({
        workspaceId,
        nodeId,
        treeIdHint: (project ? findTreeIdForNode(nodeId, project) : null) ?? treeIdHint,
        attempts: BACKEND_NODE_INSTALL_ATTEMPTS,
        signal,
        readTimeoutMs: GAP_READ_TIMEOUT_MS,
        project: () => projectsRef.current.find((candidate) => candidate.id === workspaceId && !candidate.deletedAt),
        node: () => nodesRef.current[nodeId],
        nodeHeld: false,
        busy: () => nodeBusy(nodeId),
        // Off the feed: wait as long as the turn or command runs, rather
        // than dropping the final refresh.
        idle: async () => {
          while (nodeBusy(nodeId) && !signal.aborted) await sleep(50);
          return !signal.aborted;
        },
        fetchStructure: fetchWorkspaceStructure,
        fetchPage: fetchTreeMessagePage,
        install: ({ structure, page, readStartedAt, connectionId }) => {
          const result = installBackendWorkspaceNode({
            currentProjects: projectsRef.current,
            currentNodes: nodesRef.current,
            rawWorkspace: structure,
            page,
            readStartedAt,
            guards: structureGuards,
            nodeId,
            connectionId,
          });
          if (result?.needsWholeRead) return NEEDS_WHOLE_READ;
          if (result) commitBackendInstall(result);
          return !!result;
        },
      });
      return typeof read === 'object' && read.installed;
    })().catch((error: unknown) => {
      if (signal.aborted) return false;
      throw error;
    }).finally(() => {
      if (backendNodeInstallsRef.current.get(key) === work) backendNodeInstallsRef.current.delete(key);
      if (backendNodeInstallRequestsRef.current.get(requestKey) === request) backendNodeInstallRequestsRef.current.delete(requestKey);
    });
    backendNodeInstallsRef.current.set(key, work);
    return work;
  }, [commitBackendInstall, nodeBusy, structureGuards]);
  installBackendNodeRef.current = installBackendNode;

  /** Open a backend-created thread (from a notification), installing it first if needed. */
  const revealBackendNode = useCallback(async (workspaceId: string, nodeId: string, treeIdHint?: string | null): Promise<boolean> => {
    if (!nodesRef.current[nodeId]) {
      const installed = await installBackendNode(workspaceId, nodeId, false, treeIdHint).catch(() => false);
      if (!installed || !nodesRef.current[nodeId]) return false;
    }
    return revealNode(nodeId, { workspaceId });
  }, [installBackendNode, revealNode]);

  // Per node: a discovery in flight (did its turn end meanwhile?), or when a
  // failed one may be tried again. Discovered nodes wait for their turn's end.
  const backendChatDiscoveriesRef = useRef(new Map<string, { ended: boolean } | { retryAt: number }>());
  const discoveredBackendNodesRef = useRef(new Map<string, string>());

  /**
   * A background frame named a chat this window has never seen: a conversation
   * started on a phone or another machine after this window loaded. Ask the
   * backend where it lives and install it, as a reload would. Frames that
   * arrive meanwhile are dropped, so its turn's end re-reads the exact
   * transcript, as a scheduled run's finish does. The returned handlers only
   * note that end, in case it comes before the install.
   */
  const discoverBackendChat = useCallback((connectionId: string, chatId: string, envelopeNodeId?: string): StreamHandlers => {
    let nodeId: string;
    try { nodeId = backendEntityId(connectionId, envelopeNodeId ?? chatId); } catch { return {}; }
    if (nodesRef.current[nodeId]) return {};
    const discoveries = backendChatDiscoveriesRef.current;
    const markEnded = () => {
      const current = discoveries.get(nodeId);
      if (current && 'ended' in current) current.ended = true;
    };
    const handlers: StreamHandlers = { onDone: markEnded, onError: markEnded, onErrorPayload: markEnded };
    const known = discoveries.get(nodeId);
    if (known && ('ended' in known || Date.now() < known.retryAt)) return handlers;
    const discovery = { ended: false };
    discoveries.set(nodeId, discovery);
    const settle = (installed: boolean) => {
      if (discoveries.get(nodeId) !== discovery) return;
      if (!installed) {
        discoveredBackendNodesRef.current.delete(nodeId);
        discoveries.set(nodeId, { retryAt: Date.now() + BACKEND_CHAT_DISCOVERY_RETRY_MS });
        return;
      }
      discoveries.delete(nodeId);
      // It ended while installing: no later frame will say so, re-read now.
      if (discovery.ended) discoveredTurnEndRef.current(nodeId);
    };
    void (async () => {
      const where = await fetchNodeWorkspace(nodeId);
      if (!where) return false; // Not a live thread (deleted, or a chat without one).
      if (nodesRef.current[nodeId]) return true;
      discoveredBackendNodesRef.current.set(nodeId, where.workspaceId);
      if (projectsRef.current.some((project) => project.id === where.workspaceId)) {
        return installBackendNode(where.workspaceId, nodeId, false, where.treeId);
      }
      // Its workspace is new here too. A remote connection's new workspaces
      // arrive with that connection's own load.
      if (connectionId !== LOCAL_BACKEND_CONNECTION_ID) return false;
      const readStartedAt = Date.now();
      // Structure only: its threads arrive as placeholders that load when
      // opened, and this one's turn end installs its transcript.
      const raw = await fetchWorkspaceStructure(where.workspaceId);
      return installWorkspaceSnapshot(raw, readStartedAt) && !!nodesRef.current[nodeId];
    })().then(settle, () => settle(false));
    return handlers;
  }, [installBackendNode, installWorkspaceSnapshot]);
  unknownBackendChatRef.current = discoverBackendChat;
  discoveredTurnEndRef.current = (nodeId: string) => {
    const workspaceId = discoveredBackendNodesRef.current.get(nodeId);
    if (!workspaceId) return;
    discoveredBackendNodesRef.current.delete(nodeId);
    void installBackendNode(workspaceId, nodeId, true).catch(() => {});
  };

  const handleScheduledJobRun = useCallback((event: ScheduledJobRunEvent) => {
    if (event.nodeId) scheduledNodeIdsRef.current.add(event.nodeId);
    // The Scheduled page refreshes its list on this, and in a browser
    // useScheduledRunOpening raises the run's notice from it.
    window.dispatchEvent(new CustomEvent(SCHEDULED_JOB_RUN_WINDOW_EVENT, { detail: event }));
    if (!event.nodeId) return;
    // Install on start so the run streams live; refresh on finish so the
    // final transcript is exact even if early frames arrived before install.
    void installBackendNode(event.workspaceId, event.nodeId, event.phase === 'finished', event.treeId).catch(() => {});
  }, [installBackendNode]);
  scheduledJobRunHandlerRef.current = handleScheduledJobRun;

  const {
    createContext,
    updateContext,
    deleteContext,
    pinContext,
  } = useContextActions({
    projects,
    activeProjectId,
    setProjects,
    onArtifactNamed: noteArtifactNamed,
  });

  // Auto-open the root pane when (and only when) the active workspace
  // CHANGES *and* the destination tree's pane slot is empty. Previously this
  // also depended on `projects`, which mutates on every chat/edge mutation —
  // so creating a new thread would trip this effect and blow away any split
  // panes the user had open. Now we also skip when callers (e.g. sidebar
  // cross-workspace branch click via `openPaneInTree`) have already seeded
  // the destination slot, so we don't clobber their explicit pane choice.
  const lastActiveProjectIdRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (lastActiveProjectIdRef.current === activeProjectId) return;
    lastActiveProjectIdRef.current = activeProjectId;
    const project = projects.find((p) => p.id === activeProjectId);
    if (!project) {
      setFocusedNodeIdState(null);
      setOpenPanes([]);
      setFocusedPane(null);
      return;
    }
    // If a caller has already populated the destination tree's pane slot
    // (paneKey = projectId::activeTreeId), let it stand — they own the
    // focused node + open panes for this switch. Reading openPanes here is
    // sound because openPanes already reflects the new paneKey by the time
    // this effect runs.
    if (openPanes.length > 0) return;
    setFocusedNodeIdState(null);
    const root = activeTreeRootNodeId(project);
    if (!root) {
      // No active tree: leave the workspace-only slot free of chat nodes,
      // including when every existing thread is archived or deleted.
      setOpenPanes([]);
      setFocusedPane(null);
      return;
    }
    setOpenPanes([root]);
    setFocusedPane(root);
  }, [activeProjectId, projects, openPanes, setFocusedPane, setOpenPanes]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId && !p.deletedAt) ?? null,
    [projects, activeProjectId],
  );

  // ── Artifact live-refresh watch ────────────────────────────────────────────
  // Subscribe to disk changes for the active workspace's artifacts so an open
  // FilePane can show a "Changed on disk · refresh" badge. The watch set is the union
  // of (a) registry artifacts with a real filePath — pre-arms a watcher before
  // the pane is even opened — and (b) any currently-open file pane's path,
  // which covers panes opened from a markdown link (not necessarily in the
  // registry). Link artifacts (empty filePath) and abs paths outside the cwd
  // are dropped server-side; that's a graceful no-badge downgrade, not an error.
  const artifactWatchPaths = useMemo(() => {
    const set = new Set<string>();
    for (const a of activeProject?.artifacts ?? []) {
      if (a.filePath && a.filePath.trim()) set.add(a.filePath);
    }
    for (const item of Object.values(paneItems)) {
      if (item.kind === 'file' && item.projectId === activeProjectId && !isAbsoluteFilePath(item.filePath)) {
        set.add(item.filePath);
      }
    }
    return Array.from(set);
  }, [activeProject, activeProjectId, paneItems]);

  // Stable dispatcher: on a disk change/removal, flag every matching open
  // file pane in the active workspace. Reads refs so identity never churns
  // the EventSource lifecycle.
  const markArtifactPanes = useCallback(
    (filePath: string, removed: boolean) => {
      const pid = activeProjectIdRef.current;
      for (const item of Object.values(paneItemsRef.current)) {
        if (item.kind === 'file' && item.projectId === pid && item.filePath === filePath) {
          updatePaneItem(item.id, { diskState: removed ? 'removed' : 'changed' });
        }
      }
    },
    [updatePaneItem],
  );

  useArtifactWatch({
    workspaceId: activeProjectId ?? undefined,
    enabled: !!activeProjectId && artifactWatchPaths.length > 0,
    paths: artifactWatchPaths,
    onChanged: (fp) => markArtifactPanes(fp, false),
    onRemoved: (fp) => markArtifactPanes(fp, true),
  });

  const projectsValue = useMemo<ChatProjectsValue>(
    () => ({
      projects,
      activeProjectId,
      activeProject,
      // Read nodesRef.current (not the `nodes` state) so this memo doesn't
      // re-fire on every streaming chunk. deleteNode/restoreDeletion bump
      // project identity to keep `order`/`edges` fresh on deletedAt flips.
      order: (activeProject?.chatIds ?? []).filter((id) => !nodesRef.current[id]?.deletedAt),
      edges: (activeProject?.edges ?? []).filter(
        (e) => !nodesRef.current[e.source]?.deletedAt && !nodesRef.current[e.target]?.deletedAt,
      ),
      theme,
      availableModes,
      defaultModeId,
      agentModesLoading,
      agentModesError,
      retryAgentModes,
      agentStatus,
      agentStatusUnreachable,
      agentStatusConnectionId: activeBackendConnectionId,
      warmFailedError,
      refreshAgentStatus,
      focusedNodeId,
      heldUnreadTreeId,
      selection,
      hydrated,
      hydrationError,
      retryHydration,
      treeSelection,
      unreadFilterOn,
    }),
    [
      projects,
      activeProjectId,
      activeProject,
      theme,
      availableModes,
      defaultModeId,
      agentModesLoading,
      agentModesError,
      retryAgentModes,
      agentStatus,
      agentStatusUnreachable,
      activeBackendConnectionId,
      warmFailedError,
      refreshAgentStatus,
      focusedNodeId,
      heldUnreadTreeId,
      selection,
      hydrated,
      hydrationError,
      retryHydration,
      treeSelection,
      unreadFilterOn,
    ],
  );

  const paneValue = useMemo<ChatPaneValue>(
    () => ({
      openPanes,
      tabPanes,
      pagePane,
      paneItems,
      focusedPane,
      zoomedPane,
      focusNonce,
      viewMode,
    }),
    [openPanes, tabPanes, pagePane, paneItems, focusedPane, zoomedPane, focusNonce, viewMode],
  );

  const value = useMemo<ExtendedChatContextValue>(
    () => ({
      projects,
      activeProjectId,
      activeProject,
      agentStatusConnectionId: activeBackendConnectionId,
      // order / edges are the LIVE projection — soft-deleted nodes and the
      // edges touching them are filtered out. Consumers that need the raw
      // list (including trash rows) read `activeProject.chatIds` / `.edges`.
      order: (activeProject?.chatIds ?? []).filter((id) => !nodesRef.current[id]?.deletedAt),
      edges: (activeProject?.edges ?? []).filter(
        (e) => !nodesRef.current[e.source]?.deletedAt && !nodesRef.current[e.target]?.deletedAt,
      ),
      theme,
      createProject,
      enterChatsWorkspace,
      renameProject,
      setProjectCwd,
      addFolder,
      removeFolder,
      updateFolderLabel,
      setProjectInstructions,
      deleteProject,
      restoreProject,
      purgeProject,
      archiveProject,
      unarchiveProject,
      selectProject,
      sendMessage,
      setChatPermissionMode,
      setChatUltracode,
      setChatServiceTier,
      retryLastTurn,
      rerunLastTurn,
      resumeLastTurn,
      declineAutoContinue,
      editAndResend,
      createChildChat,
      createBlankChild,
      createMergedChat,
      cancelStream,
      availableModes,
      defaultModeId,
      agentModesLoading,
      agentModesError,
      retryAgentModes,
      agentStatus,
      agentStatusUnreachable,
      warmFailedError,
      refreshAgentStatus,
      switchAgent,
      deleteNode,
      trimNode,
      extractNodeTree,
      archiveNode,
      restoreLastDeletion,
      restoreDeletion,
      moveDeletionGroupLane,
      purgeDeletion,
      purgeDeletionAsync,
      emptyTrash,
      emptyTrashAsync,
      setPaneWidth,
      fanoutBranches,
      openPanesSideBySide,
      createDigest,
      refreshDigest,
      setDigestPrompt,
      markDigestViewed,
      setComposerDraft,
      deleteDigest,
      openArtifactPane,
      openLauncherPane,
      activateLauncherPane,
      openReviewPane,
      openBoundReview,
      adoptTerminalPane,
      adoptBackendTerminal,
      openNodeInLauncherPane,
      openFilePane,
      openBrowserPane,
      openTerminalPane,
      openPagePane,
      revealNode,
      revealBackendNode,
      updatePaneItem,
      paneItems,
      openPanes,
      focusedPane,
      focusNonce,
      focusedNodeId,
      heldUnreadTreeId,
      setFocusedNodeId,
      viewMode,
      openPane,
      openPaneInTree,
      closePane,
      focusPane,
      zoomPane,
      reorderPane,
      setViewMode,
      selection,
      toggleSelection,
      clearSelection,
      createThread,
      archiveTree,
      unarchiveTree,
      pinTree,
      unpinTree,
      pinProject,
      unpinProject,
      renameTree,
      deleteTree,
      activateTree,
      moveTreeToWorkspace,
      createContext,
      updateContext,
      deleteContext,
      pinContext,
      resolvePermission,
      resolveUserInputRequest,
      skipUserInputRequest,
      hydrated,
      hydrationError,
      retryHydration,
      treeSelection,
      toggleTreeSelection,
      clearTreeSelection,
      selectAllTrees,
      selectTrees,
      bulkArchiveTrees,
      bulkDeleteTrees,
      bulkUnarchiveTrees,
      addPendingComment,
      editPendingComment,
      removePendingComment,
      clearPendingComments,
      steerMessage,
      queueMessage,
      dequeueMessage,
      sendQueuedNow,
      unreadFilterOn,
      setUnreadFilterOn,
      markAllRead,
      renameNode,
      pinNode,
      unpinNode,
    }),
    [
      projects,
      activeProjectId,
      activeProject,
      activeBackendConnectionId,
      theme,
      createProject,
      enterChatsWorkspace,
      renameProject,
      setProjectCwd,
      addFolder,
      removeFolder,
      updateFolderLabel,
      setProjectInstructions,
      deleteProject,
      restoreProject,
      purgeProject,
      archiveProject,
      unarchiveProject,
      selectProject,
      sendMessage,
      setChatPermissionMode,
      setChatUltracode,
      setChatServiceTier,
      retryLastTurn,
      rerunLastTurn,
      resumeLastTurn,
      declineAutoContinue,
      editAndResend,
      createChildChat,
      createBlankChild,
      createMergedChat,
      cancelStream,
      availableModes,
      defaultModeId,
      agentModesLoading,
      agentModesError,
      retryAgentModes,
      agentStatus,
      agentStatusUnreachable,
      warmFailedError,
      refreshAgentStatus,
      switchAgent,
      deleteNode,
      trimNode,
      extractNodeTree,
      archiveNode,
      restoreLastDeletion,
      restoreDeletion,
      moveDeletionGroupLane,
      purgeDeletion,
      purgeDeletionAsync,
      emptyTrash,
      emptyTrashAsync,
      setPaneWidth,
      fanoutBranches,
      openPanesSideBySide,
      createDigest,
      refreshDigest,
      setDigestPrompt,
      markDigestViewed,
      setComposerDraft,
      deleteDigest,
      openArtifactPane,
      openLauncherPane,
      activateLauncherPane,
      openReviewPane,
      openBoundReview,
      adoptTerminalPane,
      adoptBackendTerminal,
      openNodeInLauncherPane,
      openFilePane,
      openBrowserPane,
      openTerminalPane,
      openPagePane,
      revealNode,
      revealBackendNode,
      updatePaneItem,
      paneItems,
      openPanes,
      focusedPane,
      focusNonce,
      focusedNodeId,
      heldUnreadTreeId,
      setFocusedNodeId,
      viewMode,
      openPane,
      openPaneInTree,
      closePane,
      focusPane,
      zoomPane,
      reorderPane,
      setViewMode,
      selection,
      toggleSelection,
      clearSelection,
      createThread,
      archiveTree,
      unarchiveTree,
      pinTree,
      unpinTree,
      pinProject,
      unpinProject,
      renameTree,
      deleteTree,
      activateTree,
      moveTreeToWorkspace,
      createContext,
      updateContext,
      deleteContext,
      pinContext,
      resolvePermission,
      resolveUserInputRequest,
      skipUserInputRequest,
      hydrated,
      hydrationError,
      retryHydration,
      treeSelection,
      toggleTreeSelection,
      clearTreeSelection,
      selectAllTrees,
      selectTrees,
      bulkArchiveTrees,
      bulkDeleteTrees,
      bulkUnarchiveTrees,
      addPendingComment,
      editPendingComment,
      removePendingComment,
      clearPendingComments,
      steerMessage,
      queueMessage,
      dequeueMessage,
      sendQueuedNow,
      unreadFilterOn,
      setUnreadFilterOn,
      markAllRead,
      renameNode,
      pinNode,
      unpinNode,
    ],
  );

  const hotActions = useMemo<ExtendedChatActionsValue>(
    () => ({
      prewarmSession,
      nodeInUse,
      loadOlderMessages,
      loadOlderUntil,
      ensureCompleteHistory,
      catchUpNodes,
      createProject,
      enterChatsWorkspace,
      selectProject,
      renameProject,
      archiveProject,
      unarchiveProject,
      deleteProject,
      sendMessage,
      setChatPermissionMode,
      setChatUltracode,
      setChatServiceTier,
      retryLastTurn,
      rerunLastTurn,
      resumeLastTurn,
      declineAutoContinue,
      editAndResend,
      createChildChat,
      createBlankChild,
      createMergedChat,
      fanoutBranches,
      openPanesSideBySide,
      switchAgent,
      cancelStream,
      deleteNode,
      trimNode,
      extractNodeTree,
      archiveNode,
      setPaneWidth,
      openPane,
      openPaneInTree,
      closePane,
      focusPane,
      zoomPane,
      toggleSelection,
      clearSelection,
      restoreLastDeletion,
      restoreDeletion,
      createThread,
      archiveTree,
      unarchiveTree,
      pinTree,
      unpinTree,
      pinProject,
      unpinProject,
      renameTree,
      deleteTree,
      activateTree,
      moveTreeToWorkspace,
      toggleTreeSelection,
      clearTreeSelection,
      selectAllTrees,
      selectTrees,
      bulkArchiveTrees,
      bulkDeleteTrees,
      setFocusedNodeId,
      createDigest,
      resolvePermission,
      resolveUserInputRequest,
      skipUserInputRequest,
      addPendingComment,
      editPendingComment,
      removePendingComment,
      clearPendingComments,
      steerMessage,
      queueMessage,
      dequeueMessage,
      sendQueuedNow,
      setComposerDraft,
      createContext,
      reorderPane,
      openArtifactPane,
      openLauncherPane,
      activateLauncherPane,
      openReviewPane,
      openBoundReview,
      adoptTerminalPane,
      adoptBackendTerminal,
      openNodeInLauncherPane,
      openFilePane,
      openBrowserPane,
      openTerminalPane,
      openPagePane,
      revealNode,
      revealBackendNode,
      updatePaneItem,
      setUnreadFilterOn,
      markAllRead,
      renameNode,
      pinNode,
      unpinNode,
      dispatch,
      installWorkspaceSnapshot,
    }),
    [
      prewarmSession,
      nodeInUse,
      loadOlderMessages,
      loadOlderUntil,
      ensureCompleteHistory,
      catchUpNodes,
      installWorkspaceSnapshot,
      createProject,
      enterChatsWorkspace,
      selectProject,
      renameProject,
      archiveProject,
      unarchiveProject,
      deleteProject,
      sendMessage,
      setChatPermissionMode,
      setChatUltracode,
      setChatServiceTier,
      retryLastTurn,
      rerunLastTurn,
      resumeLastTurn,
      declineAutoContinue,
      editAndResend,
      createChildChat,
      createBlankChild,
      createMergedChat,
      fanoutBranches,
      openPanesSideBySide,
      switchAgent,
      cancelStream,
      deleteNode,
      trimNode,
      extractNodeTree,
      archiveNode,
      setPaneWidth,
      openPane,
      openPaneInTree,
      closePane,
      focusPane,
      zoomPane,
      toggleSelection,
      clearSelection,
      restoreLastDeletion,
      restoreDeletion,
      createThread,
      archiveTree,
      unarchiveTree,
      pinTree,
      unpinTree,
      pinProject,
      unpinProject,
      renameTree,
      deleteTree,
      activateTree,
      moveTreeToWorkspace,
      toggleTreeSelection,
      clearTreeSelection,
      selectAllTrees,
      selectTrees,
      bulkArchiveTrees,
      bulkDeleteTrees,
      setFocusedNodeId,
      createDigest,
      resolvePermission,
      resolveUserInputRequest,
      skipUserInputRequest,
      addPendingComment,
      editPendingComment,
      removePendingComment,
      clearPendingComments,
      steerMessage,
      queueMessage,
      dequeueMessage,
      sendQueuedNow,
      setComposerDraft,
      createContext,
      reorderPane,
      openArtifactPane,
      openLauncherPane,
      activateLauncherPane,
      openReviewPane,
      openBoundReview,
      adoptTerminalPane,
      adoptBackendTerminal,
      openNodeInLauncherPane,
      openFilePane,
      openBrowserPane,
      openTerminalPane,
      openPagePane,
      revealNode,
      revealBackendNode,
      updatePaneItem,
      setUnreadFilterOn,
      markAllRead,
      renameNode,
      pinNode,
      unpinNode,
      dispatch,
    ],
  );

  const [unsent] = useState(() => new UnsentStore());

  return (
    <ChatNodeStoreContext.Provider value={nodeStore}>
      <ChatProjectsContext.Provider value={projectsValue}>
        <ChatPaneContext.Provider value={paneValue}>
          <ChatActionsContext.Provider value={hotActions}>
            <TreePrefetchContext.Provider value={prefetchTreeForNode}>
              <NodeMessagesContext.Provider value={ensureNodeMessages}>
                <DeferredToolCallsContext.Provider value={deferredToolCallsRef.current}>
                  <ChatContext.Provider value={value}>
                    <NodeStatusIndexContext.Provider value={statusIndexRef.current}>
                      <UnsentContext.Provider value={unsent}>{children}</UnsentContext.Provider>
                    </NodeStatusIndexContext.Provider>
                  </ChatContext.Provider>
                </DeferredToolCallsContext.Provider>
              </NodeMessagesContext.Provider>
            </TreePrefetchContext.Provider>
          </ChatActionsContext.Provider>
        </ChatPaneContext.Provider>
      </ChatProjectsContext.Provider>
    </ChatNodeStoreContext.Provider>
  );
}

export function useChatStore(): ExtendedChatContextValue {
  const v = useContext(ChatContext);
  if (!v) throw new Error('useChatStore must be used within ChatProvider');
  return v;
}

export function useOptionalChatActions(): ExtendedChatActionsValue | null {
  return useContext(ChatActionsContext);
}

export function useChatActions(): ExtendedChatActionsValue {
  const v = useOptionalChatActions();
  if (!v) throw new Error('useChatActions must be used within ChatProvider');
  return v;
}


export function useChatProjects(): ChatProjectsValue {
  const v = useContext(ChatProjectsContext);
  if (!v) throw new Error('useChatProjects must be used within ChatProvider');
  return v;
}

/** Optional workspace slice for components that also render in isolated/provider-free contexts. */
export function useOptionalChatProjects(): ChatProjectsValue | null {
  return useContext(ChatProjectsContext);
}

/**
 * Pane-layout slice: `openPanes`, `paneItems`, `focusedPane`, `focusNonce`,
 * `viewMode`. Separated from {@link useChatProjects} so sidebar rows and
 * other structural consumers don't re-render on every pane-focus click.
 * Only components that truly need the pane layout should call this hook.
 */
export function useChatPanes(): ChatPaneValue {
  const v = useContext(ChatPaneContext);
  if (!v) throw new Error('useChatPanes must be used within ChatProvider');
  return v;
}

/**
 * Returns the current structural-version counter from the node store.
 * The value bumps on every non-HIGH_FREQ_ACTIONS dispatch and stays still
 * during streaming, so consumers can render at structural rhythm without
 * being woken up by per-token chunk/heartbeat traffic.
 *
 * Subscribes via `useSyncExternalStore` against the dedicated structural
 * channel; the consuming component re-renders whenever the version
 * advances — independently of the parent `setNodes` re-render. For data
 * selection, prefer {@link useStructuralSelector}; this raw hook is mainly
 * useful for debug overlays or "no-op during streaming" gates.
 */
export function useStructureVersion(): number {
  const store = useContext(ChatNodeStoreContext);
  if (!store) throw new Error('useStructureVersion must be used within ChatProvider');
  return useSyncExternalStore(
    store.subscribeStructure,
    store.getStructureVersion,
    store.getStructureVersion,
  );
}

/**
 * One node, re-rendering when it changes. Inside a hidden phone pane or a
 * Dashboard pane scrolled off the strip (PaneShown, MO-25) it holds still:
 * it keeps returning the last node and drops its notifications. When it comes
 * back it notifies once, so the pane catches up in one render.
 */
export function useChatNode(nodeId: string): ChatNodeState | undefined {
  const store = useContext(ChatNodeStoreContext);
  if (!store) throw new Error('useChatNode must be used within ChatProvider');
  const shown = useContext(PaneShownContext);
  const held = useRef<{ nodeId: string | null; node: ChatNodeState | undefined }>({ nodeId: null, node: undefined });
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!shown) return store.subscribeNode(nodeId, listener);
      let missed = false;
      const offNode = store.subscribeNode(nodeId, () => {
        if (shown.frozen) missed = true;
        else listener();
      });
      const offShown = shown.subscribe(() => {
        if (shown.frozen || !missed) return;
        missed = false;
        listener();
      });
      return () => {
        offNode();
        offShown();
      };
    },
    [store, nodeId, shown],
  );
  const getSnapshot = useCallback(
    () => {
      const last = held.current;
      if (shown?.frozen && last.nodeId === nodeId) return last.node;
      const node = store.getNode(nodeId);
      last.nodeId = nodeId;
      last.node = node;
      return node;
    },
    [store, nodeId, shown],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Reads a node as the store holds it at call time (each dispatch updates it
 * synchronously), without subscribing: for decisions made in event handlers
 * and store listeners that must see an edit the last render hasn't shown.
 */
export function useChatNodeReader(): (nodeId: string) => ChatNodeState | undefined {
  const store = useContext(ChatNodeStoreContext);
  if (!store) throw new Error('useChatNodeReader must be used within ChatProvider');
  return store.getNode;
}

/** {@link useChatNodeReader} for components that also render without ChatProvider (isolated tests): undefined there. */
export function useOptionalChatNodeReader(): ((nodeId: string) => ChatNodeState | undefined) | undefined {
  return useContext(ChatNodeStoreContext)?.getNode;
}

export function useChatNodesSnapshot(): Record<string, ChatNodeState> {
  const store = useContext(ChatNodeStoreContext);
  if (!store) throw new Error('useChatNodesSnapshot must be used within ChatProvider');
  return store.getNodes();
}

/**
 * `nodes`, a {@link useChatNodesSnapshot} read, held while the structure
 * version stays still: the map the first render at the current version read.
 * Like that hook it does not subscribe, so it renders nothing by itself;
 * streamed tokens (HIGH_FREQ_ACTIONS) leave it the same object, so memos and
 * callbacks keyed on it keep their identity while a turn streams. Outside a
 * ChatProvider it returns `nodes`.
 *
 * Read only structural fields from it (see {@link useStructuralSelector} and
 * chatReducers.structural.test.ts, which lists the fields): a node's message
 * text in it can be older than the store's.
 */
export function useStructuralSnapshot(nodes: Record<string, ChatNodeState>): Record<string, ChatNodeState> {
  const store = useContext(ChatNodeStoreContext);
  const held = useRef<{ store: ChatNodeStoreValue; version: number; nodes: Record<string, ChatNodeState> } | null>(null);
  if (!store) return nodes;
  const version = store.getStructureVersion();
  const last = held.current;
  if (last && last.store === store && last.version === version) return last.nodes;
  held.current = { store, version, nodes };
  return nodes;
}

/**
 * Subscribe to a derived value computed from the full nodes map. Re-renders
 * only when the selector's output changes per `equalityFn` (default: `Object.is`).
 *
 * Use for whole-map derived values (counts, filtered arrays, tree walks).
 * For a single node prefer `useChatNode(id)`. For non-reactive lookups
 * inside callbacks prefer `useChatNodesSnapshot()`.
 *
 * @remarks Selector and equality functions are read via refs each call, so
 * passing inline lambdas that close over per-render variables is fine — the
 * hook re-runs the selector when its identity changes. Memoizing the selector
 * (with `useCallback`) is still beneficial: it lets the hook keep the cached
 * value when nothing relevant changed, avoiding redundant selector invocations.
 */
export function useNodesSelector<T>(
  selector: (nodes: Record<string, ChatNodeState>) => T,
  equalityFn: (a: T, b: T) => boolean = Object.is,
): T {
  const store = useContext(ChatNodeStoreContext);
  if (!store) throw new Error('useNodesSelector must be used within ChatProvider');
  return useNodesSelection(store, selector, equalityFn);
}

/**
 * {@link useNodesSelector} that also renders outside a ChatProvider
 * (provider-free component tests), where its selector sees no nodes.
 */
export function useOptionalNodesSelector<T>(
  selector: (nodes: Record<string, ChatNodeState>) => T,
  equalityFn: (a: T, b: T) => boolean = Object.is,
): T {
  return useNodesSelection(useContext(ChatNodeStoreContext) ?? EMPTY_NODE_STORE, selector, equalityFn);
}

function useNodesSelection<T>(
  store: Pick<ChatNodeStoreValue, 'getSettledNodes' | 'subscribe'>,
  selector: (nodes: Record<string, ChatNodeState>) => T,
  equalityFn: (a: T, b: T) => boolean,
): T {
  // Hold the latest selector / equalityFn in refs so a stable getSnapshot
  // reads the most recent versions. Pattern mirrors react-redux `useSelector`.
  const selectorRef = useRef(selector);
  const equalityRef = useRef(equalityFn);

  // If the selector identity changed since the last render, blow away the
  // cached result so the new selector runs on the next snapshot read.
  // Without this, when callers pass per-render closures whose captures
  // changed but the nodes ref hasn't flipped, the cache short-circuit at
  // `last.nodes === nodes` would return the old selector's stale result.
  const lastRef = useRef<{ value: T; nodes: Record<string, ChatNodeState> } | null>(null);
  if (selectorRef.current !== selector) {
    lastRef.current = null;
  }
  selectorRef.current = selector;
  equalityRef.current = equalityFn;

  const getSnapshot = useCallback(() => {
    // Its subscribers hear of every published map (the commit effect), and a
    // published map holds every write so far; between them a render reads the
    // published map, so a streamed frame that re-renders this builds nothing.
    const nodes = store.getSettledNodes();
    const last = lastRef.current;
    if (last && last.nodes === nodes) return last.value;
    const value = selectorRef.current(nodes);
    if (last && equalityRef.current(last.value, value)) {
      lastRef.current = { value: last.value, nodes };
      return last.value;
    }
    lastRef.current = { value, nodes };
    return value;
  }, [store]);

  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

/**
 * Like {@link useNodesSelector}, but its `getSnapshot` cache is keyed on the
 * store's structure version rather than the nodes-map reference. Streamed-
 * token commits keep the version still, so the selector body is NOT executed
 * each frame for the duration of a stream.
 *
 * Use this for selectors that read only structural fields (status, kind,
 * title, deletedAt/pinnedAt, markedReadAt/seenMessageIds, paneWidth, digest,
 * project edges) — never message text or block content. The
 * HIGH_FREQ_ACTIONS structural invariant (chatReducers.structural.test.ts)
 * guarantees those fields cannot change without advancing the version.
 *
 * @remarks For the version cache to short-circuit correctly, the selector
 * identity must be stable across renders. Wrap inline lambdas with
 * `useCallback` (or define them outside the component). If the selector
 * identity changes, the cache is cleared and the selector re-runs once.
 */
export function useStructuralSelector<T>(
  selector: (nodes: Record<string, ChatNodeState>) => T,
  equalityFn: (a: T, b: T) => boolean = Object.is,
): T {
  const store = useContext(ChatNodeStoreContext);
  if (!store) throw new Error('useStructuralSelector must be used within ChatProvider');
  return useStructuralSelection(store, selector, equalityFn);
}

/**
 * {@link useStructuralSelector} that also renders outside a ChatProvider
 * (provider-free component tests), where its selector sees no nodes.
 */
export function useOptionalStructuralSelector<T>(
  selector: (nodes: Record<string, ChatNodeState>) => T,
  equalityFn: (a: T, b: T) => boolean = Object.is,
): T {
  return useStructuralSelection(useContext(ChatNodeStoreContext), selector, equalityFn);
}

const NO_NODES: Record<string, ChatNodeState> = {};
const NO_STRUCTURE_CHANGES = () => () => {};
const EMPTY_NODE_STORE: Pick<ChatNodeStoreValue, 'getSettledNodes' | 'subscribe'> = { getSettledNodes: () => NO_NODES, subscribe: NO_STRUCTURE_CHANGES };

function useStructuralSelection<T>(
  store: ChatNodeStoreValue | null,
  selector: (nodes: Record<string, ChatNodeState>) => T,
  equalityFn: (a: T, b: T) => boolean,
): T {
  const selectorRef = useRef(selector);
  const equalityRef = useRef(equalityFn);

  const lastRef = useRef<{ value: T; version: number } | null>(null);
  if (selectorRef.current !== selector) {
    // Per-render closures break the version cache; blow away cached result so
    // the new selector runs on the next snapshot read.
    lastRef.current = null;
  }
  selectorRef.current = selector;
  equalityRef.current = equalityFn;

  const getSnapshot = useCallback(() => {
    const version = store ? store.getStructureVersion() : 0;
    const last = lastRef.current;
    // Safe: HIGH_FREQ_ACTIONS cannot mutate structural fields, so same version
    // implies the selector output is unchanged. See chatReducers.structural.test.ts.
    if (last && last.version === version) return last.value;
    const value = selectorRef.current(store ? store.getNodes() : NO_NODES);
    if (last && equalityRef.current(last.value, value)) {
      lastRef.current = { value: last.value, version };
      return last.value;
    }
    lastRef.current = { value, version };
    return value;
  }, [store]);

  return useSyncExternalStore(store ? store.subscribeStructure : NO_STRUCTURE_CHANGES, getSnapshot, getSnapshot);
}

/** Shallow array equality — convenience for `useNodesSelector` outputs that are arrays. */
export function shallowArrayEqual<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Derive a short label for a chat node from its first user message. */
export function chatLabel(chat: ChatNodeState | undefined): string {
  if (!chat) return 'new thread';
  const first = chat.messages.find((m) => m.role === 'user');
  if (!first) return 'New thread';
  return deriveConversationTitle(first.text) ?? '';
}

/** Cross-project chat enumeration entry — used by the ⌘K palette and global search. */
export interface AllChatEntry {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
}

/**
 * Enumerate every non-deleted chat across every project that is not in Trash. Foundation for cross-project
 * surfaces (⌘K palette, global search). Returned unsorted — surfaces apply their own
 * ordering (Task 3 will add recency sort once a `lastInteractedAt` field lands on
 * ChatNodeState; today the field doesn't exist).
 */
export function selectAllChats(state: {
  projects: Project[];
  nodes: Record<string, ChatNodeState>;
}): AllChatEntry[] {
  const out: AllChatEntry[] = [];
  for (const project of state.projects) {
    if (project.deletedAt) continue;
    for (const chatId of project.chatIds) {
      const node = state.nodes[chatId];
      if (!node) continue;
      if (node.deletedAt || !isVisibleConversationNode(node)) continue;
      out.push({
        id: chatId,
        title: node.title?.trim() || chatLabel(node),
        projectId: project.id,
        projectName: project.name,
      });
    }
  }
  return out;
}
