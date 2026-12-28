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
import { DUR, EASE, KEYBOARD_MOVE } from '../../motion/tokens';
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
import { buildAnchorMap, onRerun, type ChildAnchor, type RerunReplacement } from '../../state/branchAnchors';
import { branchQuoteOrigin, quoteOriginEqual, type QuoteOrigin } from '../../state/quoteOrigins';
import { quoteLandingTop, quoteMarksIn } from './quoteLanding';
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
import type { ChatMessage, CreateChildChatOptions, PendingComment, SendBindingMeta, UserSendMeta } from '../../state/chatTypes';
import { isUnreadCandidate } from '../../state/sidebarSelectors';
import { isCountedReply } from '../../state/completionFacts';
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
import { useProgressiveMount } from './progressiveMount';
import { FindQueryContext, usePaneFindFolds } from './findFolds';
import { ComposerShell, type ComposerShellHandle } from './ComposerShell';
import type { PaneComposerParts } from './paneComposer';
import { withoutProcess } from './bots/work/botReply';
import { isPhoneLayout, usePhoneLayout } from '../../hooks/usePhoneLayout';
import { closeCompanionPanel } from '../../state/companion/companionPanel';
import { navPageEvent } from '../../state/appEvents';
import { useHoldScrollOnKeyboard } from '../../hooks/useHoldScrollOnKeyboard';
import { blurWithin, useDismissKeyboardOnDrag } from '../../hooks/useDismissKeyboardOnDrag';
import { modelDisplayLabel } from '../../lib/modelLabel';
import { PaneMessageList } from './PaneMessageList';
import { isLeftOutOfList, isPersonTranscriptMessage, messageRunPositions } from './messageRuns';
import { steerLayout } from './steerPlacement';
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
import { nextFollowScrollTop } from './scrollPinning';
import { PaneReadingContext } from './PaneReadingContext';
import { readingBlockAt, readingBlockRedrawn, readingBlocks, readingPagesAdded, readReadingPosition, readingPositionShift, readingPositionStale, selectionIn, type ReadingPosition } from './readingPosition';
import { glideToTail } from './sendScroll';
import { interruptDisclosureReveal } from './agentBlockMotion';
import { holdForDisclosure } from './disclosureHold';
import { prefersReducedMotion } from '../../hooks/useReducedMotion';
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
import { frameDeadline } from '../../lib/frameDeadline';

// Shared module-level flag flipped by the Sidebar's `michi:sidebar-animating`
// event. While true, every pane skips ResizeObserver-driven reflow work so
// the sidebar's width transition stays smooth even with many tabs open.
// Each pane registers a flush callback that runs once when the flag clears.
const sidebarAnimatingRef = { current: false };
const animationEndCallbacks = new Set<() => void>();
const PROGRAMMATIC_SCROLL_WINDOW_MS = 800;
const USER_SCROLL_INTENT_WINDOW_MS = 1200;
/** How close to the top of the loaded page, in viewport heights, the next older page loads. */
const OLDER_PREFETCH_VIEWPORTS = 1.5;
/** Older pages (up to 50 messages each) a jump reads to reach its message before it asks. */
const JUMP_HISTORY_PAGES = 10;
/** Older pages find reads each time it reads, up to about 1,000 messages. */
const FIND_HISTORY_PAGES = 20;
/** Older pages an opening pane reads to reach the first of its unread replies. */
const UNREAD_HISTORY_PAGES = 5;
/** A send's message lands within this of the send; a glide later than that is not the keyboard send's. */
const KEYBOARD_SEND_WINDOW_MS = 1000;
/** How long a click in the transcript may still turn out to open or close something. */
const USER_CLICK_LAYOUT_WINDOW_MS = 300;
/** How long tail-following outlasts a stream, while the finished answer settles. */
const TAIL_SETTLE_MS = 400;

/** The transcript, the clicked message and what the clicked control opens, as they were when a click landed. */
interface UserClickLayout {
  scrollHeight: number;
  block: HTMLElement | null;
  blockHeight: number;
  /** The clicked control's `aria-controls` target: Explore further sits in the answer's meta line, its rows after the answer. */
  controlled: HTMLElement | null;
  controlledHeight: number;
}

/**
 * A click changed the layout when the message it landed in changed height
 * (or it landed outside one), or what the clicked control opens did. Output
 * streaming into another message within the click's window is still output
 * to follow: a Copy during a reply keeps the pane tailing it.
 */
function clickChangedLayout(click: UserClickLayout): boolean {
  if (!click.block || !click.block.isConnected) return true;
  if (click.controlled && click.controlled.offsetHeight !== click.controlledHeight) return true;
  return click.block.offsetHeight !== click.blockHeight;
}

/** A sent message keeps its key when realign-assistant-id renames it. */
function sentMessageKey(message: { id: string; clientKey?: string }): string {
  return message.clientKey ?? message.id;
}
// Mount-time scroll restore: the target is re-derived from the anchor's live
// rect and re-applied every time the content's size changes — the container
// sets overflow-anchor:none, so nothing else compensates when
// progressive batches, composer measurement or image loads shift the content
// under the viewport. The restore holds the anchor until the layout has been
// quiet for QUIET_MS (hard cap MAX_MS), or the user scrolls.
const RESTORE_QUIET_MS = 350;
const RESTORE_MAX_MS = 3000;

// Persists per-pane scroll anchors across pane unmount/remount AND page
// refresh. Backed by localStorage with an LRU cap so it doesn't grow
// unbounded.
//
// Entries are message anchors, not pixel scrollTops: progressive mounting,
// media loads and a changed pane width can all shift a pixel offset to another
// message. An anchor id keeps the same reading position through those changes.
const SCROLL_CACHE_LS_KEY = 'michi:paneScrollAnchors';
const SCROLL_CACHE_MAX_ENTRIES = 200;

export interface PaneScrollEntry {
  /** data-msg-id of the topmost visible message when the pane was left. */
  anchorId: string | null;
  /** anchor top − viewport top at save time, px (≤ 0 when the viewport sat partway into the anchor message). */
  offset: number;
  /** Pane was left pinned within 24px of the bottom (and not mid-stream). */
  atBottom: boolean;
  /** The passage at the top edge, counted from its message's end (what is above it may change), and its top. */
  block?: { fromEnd: number; top: number };
  /** The "Worked for" folds left open. */
  folds?: string[];
  /** Newest timestamp at save, retained for older clients reading the cache. */
  lastSeen: number;
}

type OpenUnread = ChatNodeState['unreadOnOpen'];

export interface PaneRestoreTarget {
  kind: 'unseen' | 'anchor' | 'bottom';
  block?: PaneScrollEntry['block'];
  anchorId?: string;
  offset: number;
  unread?: { firstId: string; pastPage?: boolean };
  /** The saved place is on an older page: where to land once it is read. */
  past?: PaneRestoreTarget;
}

export interface UnreadTurn {
  /** The user message(s) just before the reply, else the reply itself. */
  openerId: string;
  replyId: string;
  /** The first unread reply is older than the loaded page, which opens on its first message. */
  pastPage?: true;
}

/**
 * Counts back `unread` replies of the kind the server counts as completions
 * (isCountedReply) and returns the first of them with its question. A page
 * holding fewer, with older history still to load, is unread all through: it
 * opens on its first message (pastPage). A full history holding fewer opens
 * on its oldest counted reply. Null when nothing is unread or no reply counts.
 */
export function firstUnreadTurn(
  messages: readonly ChatMessage[],
  unread: number,
  olderToLoad: boolean,
): UnreadTurn | null {
  if (unread <= 0 || messages.length === 0) return null;
  let reply = -1;
  let counted = 0;
  for (let i = messages.length - 1; i >= 0 && counted < unread; i--) {
    if (isCountedReply(messages, i)) {
      reply = i;
      counted += 1;
    }
  }
  if (counted < unread && olderToLoad) return { openerId: messages[0].id, replyId: messages[0].id, pastPage: true };
  if (reply < 0) return null;
  let opener = reply;
  while (opener > 0 && messages[opener - 1].role === 'user') opener -= 1;
  return { openerId: messages[opener].id, replyId: messages[reply].id };
}

/**
 * Restore the saved reading position when the opening has no unread boundary.
 * One older than the loaded page opens on that page's first message until it
 * is read (`past`).
 */
export function resolvePaneRestore(
  saved: PaneScrollEntry | undefined,
  messages: readonly Pick<ChatMessage, 'id' | 'createdAt'>[],
  olderToLoad = false,
): PaneRestoreTarget | null {
  if (messages.length === 0) return null;
  if (saved && !saved.atBottom && saved.anchorId) {
    const { anchorId, offset } = saved;
    const place: PaneRestoreTarget = { kind: 'anchor', anchorId, offset, ...(saved.block ? { block: saved.block } : {}) };
    if (messages.some((m) => m.id === anchorId)) return place;
    if (olderToLoad) return { kind: 'anchor', anchorId: messages[0].id, offset: PANE_TOP_FADE, past: place };
  }
  return { kind: 'bottom', offset: 0 };
}

const paneScrollCache = (() => {
  const map = new Map<string, PaneScrollEntry>();

  // Hydrate from localStorage on startup
  try {
    // Drop the pre-anchor pixel cache from earlier builds.
    window.localStorage.removeItem('michi:paneScrollPositions');
    const raw = window.localStorage.getItem(SCROLL_CACHE_LS_KEY);
    if (raw) {
      const entries: [string, PaneScrollEntry][] = JSON.parse(raw);
      for (const [k, v] of entries) {
        if (v && typeof v === 'object' && typeof v.lastSeen === 'number') map.set(k, v);
      }
    }
  } catch { /* corrupt or missing — start fresh */ }

  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  function flush() {
    flushTimer = null;
    // Keep only the most recent entries (Map iteration = insertion order)
    const entries = [...map.entries()];
    const trimmed = entries.slice(-SCROLL_CACHE_MAX_ENTRIES);
    try {
      window.localStorage.setItem(SCROLL_CACHE_LS_KEY, JSON.stringify(trimmed));
    } catch { /* quota — non-critical */ }
  }

  function scheduleFlush() {
    if (flushTimer == null) flushTimer = setTimeout(flush, 1000);
  }

  // pagehide rather than beforeunload: panes write their final anchor on
  // beforeunload, which fires first — flushing here catches those writes.
  window.addEventListener('pagehide', () => {
    if (flushTimer != null) { clearTimeout(flushTimer); flush(); }
  });

  return {
    get(key: string) { return map.get(key); },
    set(key: string, value: PaneScrollEntry) {
      map.delete(key); // reinsert at end for LRU ordering
      map.set(key, value);
      scheduleFlush();
    },
  };
})();

/**
 * Replies a pane showing `node` now has to show: those marked seen as its
 * thread opened (unreadOnOpen) and those not marked yet.
 */
function unreadToShow(node: ChatNodeState): OpenUnread {
  if (!node.unreadOnOpen && !isUnreadCandidate(node)) return undefined;
  const unmarked = (node.completionSeq ?? 0) - (node.seenCompletionSeq ?? 0);
  return {
    viewedAt: node.unreadOnOpen ? node.unreadOnOpen.viewedAt : node.viewedAt,
    replies: (node.unreadOnOpen?.replies ?? 0) + Math.max(0, unmarked),
  };
}

/**
 * Where a pane opened on unread replies starts, on a message the list draws:
 * a boundary on one it leaves out (isLeftOutOfList: Michi's carry-on prompt
 * or an empty part it carried on, a steer shown inside its reply) moves to
 * the next it draws.
 */
export function unreadBoundary(node: ChatNodeState, unread: OpenUnread): PaneRestoreTarget['unread'] {
  if (!unread) return undefined;
  const { messages, historyBefore } = node;
  const steers = steerLayout(messages);
  const positions = messageRunPositions(messages);
  const drawnFrom = (at: number) => (at < 0 ? undefined : messages.find((message, k) => k >= at && !isLeftOutOfList(message, steers, positions[k])));
  // Without server counts a never-viewed thread starts with its first message.
  const since = unread.viewedAt ?? (unread.replies === 0 ? 0 : undefined);
  if (since !== undefined) {
    const newer = messages.filter(message => (message.createdAt ?? 0) > since);
    if (newer.length) {
      // A reply asked for before the visit and finished after it comes first.
      const counted = unread.replies > 0 ? firstUnreadTurn(messages, unread.replies, !!historyBefore) : null;
      const newerAt = messages.indexOf(newer[0]);
      const replyAt = counted ? messages.findIndex(message => message.id === counted.replyId) : -1;
      const first = drawnFrom(replyAt < 0 ? newerAt : Math.min(replyAt, newerAt));
      const pastPage = !!counted?.pastPage || (!!historyBefore && newer.length === messages.length);
      return first ? { firstId: first.id, pastPage } : undefined;
    }
  }
  // A reply can finish in a placeholder created before the reader left.
  // Older server rows can also carry completion counts without a view timestamp.
  const turn = firstUnreadTurn(messages, unread.replies || 1, !!historyBefore);
  if (!turn) return undefined;
  const firstId = since !== undefined && !turn.pastPage ? turn.replyId : turn.openerId;
  const first = drawnFrom(messages.findIndex(message => message.id === firstId));
  return first ? { firstId: first.id, pastPage: turn.pastPage } : undefined;
}

function paneRestoreFor(nodeId: string, node: ChatNodeState, unread: OpenUnread, live: boolean): PaneRestoreTarget | null {
  const boundary = unreadBoundary(node, unread);
  if (boundary) return { kind: 'unseen', anchorId: boundary.firstId, offset: PANE_TOP_FADE, unread: boundary };
  return live ? null : resolvePaneRestore(paneScrollCache.get(nodeId), node.messages, !!node.historyBefore);
}
const PANE_PERF_SLOW_COMMIT_MS = 16;
// The floating composer card is pinned this far above the pane's bottom edge
// (ComposerShell's `bottom: 12` on the absolute position style).
const COMPOSER_BOTTOM_INSET = 12;
// Breathing room between the last line of transcript content and the top edge
// of the composer card. The transcript reserves the card height plus the inset
// plus this gap, and tail-following uses the same sum, so
// the last line always comes to rest clear of the card instead of hugging it.
const COMPOSER_TAIL_GAP = 28;
const COMPOSER_CLEARANCE = COMPOSER_BOTTOM_INSET + COMPOSER_TAIL_GAP;
// Phone: the opaque strip under the card fades out this far above its top.
// Kept below COMPOSER_TAIL_GAP so content at rest at the end is never dimmed.
const COMPOSER_TOP_FADE = 24;
/** The soft fade at the pane's top, where content scrolls under the title area (px). */
const PANE_TOP_FADE = 30;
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
if (typeof window !== 'undefined') {
  window.addEventListener('michi:sidebar-animating', (e) => {
    const animating = (e as CustomEvent<{ animating: boolean }>).detail.animating;
    sidebarAnimatingRef.current = animating;
    if (!animating) {
      // Flush queued resize-driven work after the next paint so the layout has
      // settled to its final width before observers re-measure.
      requestAnimationFrame(() => {
        for (const cb of animationEndCallbacks) cb();
      });
    }
  });
}

type ComposerDraftState = { value: string; mentions: MentionRecord[] };

const EMPTY_COMPOSER_DRAFT: ComposerDraftState = { value: '', mentions: [] };

/** The message list in the scrolling transcript, under the header where the pane has one (`transcriptHeader`). */
function transcriptList(scroller: HTMLElement): Element | null {
  const first = scroller.firstElementChild;
  return first?.hasAttribute('data-pane-transcript-header') ? first.nextElementSibling : first;
}

/** Watches what makes the transcript taller: its list, and its header. */
function observeTranscript(observer: ResizeObserver, scroller: HTMLElement): void {
  const list = transcriptList(scroller);
  if (list) observer.observe(list);
  if (list !== scroller.firstElementChild && scroller.firstElementChild) observer.observe(scroller.firstElementChild);
}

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

  const scrollRef = useRef<HTMLDivElement>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // The first message's offset from the top of the content when Load older
  // started: the page prepended above it moves the view by its height alone.
  const olderAnchorRef = useRef<{ id: string; at: number } | null>(null);
  // Scroll events arrive faster than the loading state re-renders.
  const loadingOlderRef = useRef(false);
  // A fill (fillShortHistory) reads for a pane the reader cannot scroll, with
  // no restore under way: it leaves follow mode as it is.
  const loadOlder = useCallback(async (options?: { fill?: boolean }) => {
    if (loadingOlder || loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    if (!options?.fill) {
      cancelScrollRestoreRef.current?.();
      followRef.current = false;
    }
    const el = scrollRef.current;
    const anchor = el?.querySelector<HTMLElement>('[data-msg-id]');
    if (el && anchor?.dataset.msgId) {
      olderAnchorRef.current = { id: anchor.dataset.msgId, at: anchor.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop };
    }
    setLoadingOlder(true);
    try { await loadOlderMessages(nodeId); }
    catch (error) { olderAnchorRef.current = null; toast.error((error as Error).message); }
    finally { loadingOlderRef.current = false; setLoadingOlder(false); }
  }, [loadOlderMessages, loadingOlder, nodeId]);
  useLayoutEffect(() => {
    const anchor = olderAnchorRef.current;
    const el = scrollRef.current;
    if (!anchor || !el || loadingOlder) return;
    const target = [...el.querySelectorAll<HTMLElement>('[data-msg-id]')].find(item => item.dataset.msgId === anchor.id);
    if (!target) { olderAnchorRef.current = null; return; }
    // A prepended page and its media can settle over several paints, so one
    // scrollTop write would drift. Only what lands above the anchor is made
    // up for: the reading upward that started the load keeps going.
    let frame = 0;
    let done = false;
    let at = anchor.at;
    const started = performance.now();
    let lastMove = started;
    const finish = () => {
      done = true;
      cancelAnimationFrame(frame);
      if (olderAnchorRef.current === anchor) olderAnchorRef.current = null;
    };
    const apply = () => {
      if (done) return;
      const now = performance.now();
      const current = target.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      if (Math.abs(current - at) > 1) {
        programmaticScrollUntilRef.current = now + PROGRAMMATIC_SCROLL_WINDOW_MS;
        el.scrollTop += current - at;
        prevScrollTopRef.current = el.scrollTop;
        at = current;
        lastMove = now;
      }
      if (now - started >= RESTORE_MAX_MS || now - lastMove >= RESTORE_QUIET_MS) finish();
      else frame = requestAnimationFrame(apply);
    };
    apply();
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const event of events) el.addEventListener(event, finish, { passive: true });
    return () => {
      finish();
      for (const event of events) el.removeEventListener(event, finish);
    };
  }, [loadingOlder, nodeId]);
  // "Follow mode": while true and the agent is streaming, new content
  // pins the viewport to the bottom. Toggles on/off based on the user's
  // scroll direction (see onScroll handler below). Initial value is true
  // so a freshly-opened pane tails the conversation by default.
  const followRef = useRef<boolean>(true);
  // Previous scrollTop sample — used by onScroll to detect direction.
  const prevScrollTopRef = useRef<number>(0);
  // ID of the last user message we've already auto-scrolled for. Used to
  // detect a *new* user send (vs. a re-render of the same message) so we
  // only fire the send glide (sendScroll.ts) once per send.
  // Initialise to the current latest user message so a freshly-mounted
  // (reopened) pane doesn't mistake existing history for a new send.
  // Compared by sentMessageKey: realign-assistant-id renames a sent message
  // to the server's id, which is not a new send.
  const prevSentMsgIdRef = useRef<string | null>((() => {
    const msgs = n?.messages;
    if (!msgs) return null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') return sentMessageKey(msgs[i]);
    }
    return null;
  })());
  const rerunScrollRef = useRef<Pick<RerunReplacement, 'userMessageId' | 'previousUserKey'> | null>(null);
  useLayoutEffect(() => onRerun(replacement => {
    if (replacement.nodeId === nodeId) {
      const { userMessageId, previousUserKey } = replacement;
      rerunScrollRef.current = { userMessageId, previousUserKey };
    }
  }), [nodeId]);
  // performance.now() timestamp until which follow-mode auto-pinning is
  // suppressed. Set when a user message lands so the send glide owns the
  // scroll until it lands; it clears this itself when it ends.
  const userMsgPinUntilRef = useRef<number>(0);
  // Cancels the send glide in progress (sendScroll.ts), if any.
  const sendGlideRef = useRef<(() => void) | null>(null);
  useEffect(() => () => sendGlideRef.current?.(), []);
  // Until when the next send glide rides the keyboard (KEYBOARD_MOVE): the
  // composer's send lowered it. The message lands a commit or two later.
  const keyboardSendUntilRef = useRef<number>(0);
  // Programmatic smooth-scroll emits ordinary scroll events. Without this
  // guard, the first in-between frame can look like an upward user scroll and
  // incorrectly disable follow mode for the rest of the streaming turn.
  const programmaticScrollUntilRef = useRef<number>(0);
  const cancelScrollRestoreRef = useRef<(() => void) | null>(null);
  // Layout reflow during a long stream can move scrollTop upward by itself
  // (markdown blocks forming, browser scroll anchoring). Only
  // leave follow mode when that upward scroll is tied to recent user input.
  const userScrollIntentUntilRef = useRef<number>(0);
  // A click in the transcript that changes its height (Show more on a long
  // user message, opening a thinking or tool card) is the reader asking to
  // see that content, not new output to tail. Follow mode used to pin the
  // grown transcript to its tail, so expanding a message above the reply
  // threw the viewport to the bottom. The click records the transcript
  // height; the first pin that finds it changed by the clicked message
  // (clickChangedLayout) leaves follow mode. The record lasts
  // USER_CLICK_LAYOUT_WINDOW_MS, as an opening animates its height from a
  // frame or two later (motion), or after an outgoing part has faded.
  const userClickLayoutRef = useRef<UserClickLayout | null>(null);
  // A new branch is output to tail, even when its insertion follows a click
  // inside the transcript. Keep the existing follow mode instead of treating
  // the new anchor row as a reader expanding a message.
  const prepareBranchScroll = useCallback(() => {
    userClickLayoutRef.current = null;
  }, []);
  // Latest pin function — set inside the streaming-follow effect so the
  // ResizeObserver/animation-end pin can run the same anchor-vs-tail
  // logic without recapturing message state in its `[]` deps closure.
  const pinFnRef = useRef<(() => void) | null>(null);
  // Whether the last follow pass saw the node streaming, and until when the
  // answer that stream left may still settle (TAIL_SETTLE_MS).
  const followSawStreamingRef = useRef(false);
  const tailSettleUntilRef = useRef(0);

  // ── Scroll persistence ─────────────────────────────────────────────────
  // True while the mount-time restore below is still positioning the
  // viewport. Saves are suppressed during that window: a save would capture
  // the half-restored position AND advance the lastSeen horizon — under
  // StrictMode's dev double-mount the first cleanup fires exactly then, and
  // without the guard it poisons the entry the second mount restores from
  // (read chats snapped to the bottom, unread chats lost their horizon).
  const restoreInFlightRef = useRef(false);
  // The backfill of a pane too short to scroll waits for a restore, which
  // places the view and may be reading older pages itself; it checks again
  // when the restore ends (fillShortHistory below).
  const fillShortHistoryRef = useRef<() => void>(() => {});
  // Tracks whether the mount-time restore (or its lazy-load retry below)
  // successfully positioned the viewport. When mount fires with no messages
  // (lazy-loaded tree), this stays false so the retry effect can run.
  const didRestoreRef = useRef(false);
  // The unread replies this pane opened on (unreadToShow at mount), kept for
  // a history that only arrives after it; null before the pane has mounted.
  const openUnreadRef = useRef<OpenUnread>(undefined);
  const [unreadStart, setUnreadStart] = useState<PaneRestoreTarget['unread']>();
  // A long transcript mounts its newest messages first and the rest in idle
  // batches above them (progressiveMount): the first window reaches the
  // message the restore below lands on.
  const adjustMountScroll = useCallback((delta: number) => {
    const el = scrollRef.current;
    if (!el) return;
    programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
    el.scrollTop += delta;
    prevScrollTopRef.current = el.scrollTop;
  }, []);
  const mount = useProgressiveMount({
    nodeId,
    messages: n?.messages ?? NO_MESSAGES,
    scrollRef,
    initialTarget: () => (n
      ? paneRestoreFor(nodeId, n, openUnreadRef.current ?? unreadToShow(n), n.status === 'streaming' || !!n.followUpsGenerating)?.anchorId
      : undefined),
    paused: () => restoreInFlightRef.current || loadingOlderRef.current || olderAnchorRef.current !== null,
    following: () => followRef.current,
    adjustScroll: adjustMountScroll,
  });
  // A conversation too short to scroll cannot be read upward, so nothing
  // would ask for its older pages: they come in on their own until it fills
  // the pane or runs out, the way a chat timeline backfills (Element's
  // ScrollPanel, checkFillState). One read per cursor: a failed or stalled
  // read leaves Load older to the reader.
  const fillTriedRef = useRef<string | null>(null);
  const mountFrom = mount.from;
  const mountMore = mount.mountMore;
  const fillShortHistory = useCallback(() => {
    const el = scrollRef.current;
    const before = nLatestRef.current?.historyBefore;
    if (!el || !before || loadingOlderRef.current || restoreInFlightRef.current || el.clientHeight === 0) return;
    if (el.scrollHeight - el.clientHeight > 1) return;
    if (mountFrom > 0) { mountMore(); return; }
    const cursor = `${before.id}:${before.seq}`;
    if (fillTriedRef.current === cursor) return;
    fillTriedRef.current = cursor;
    void loadOlder({ fill: true });
  }, [loadOlder, mountFrom, mountMore]);
  useLayoutEffect(() => { fillShortHistoryRef.current = fillShortHistory; }, [fillShortHistory]);
  // After each commit that can change the content's height or the cursor.
  useLayoutEffect(() => { fillShortHistory(); }, [fillShortHistory, n?.historyBefore, n?.messages.length, loadingOlder]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    // The pane's height and the content's, which settles after the first
    // commits (composer room, measured rows).
    const ro = new ResizeObserver(() => fillShortHistory());
    ro.observe(el);
    observeTranscript(ro, el);
    return () => ro.disconnect();
  }, [fillShortHistory]);
  // What the reader sees, taken as the view moves, so a change of the
  // transcript's width (a branch opening beside the pane) leaves it in place:
  // the selected text, else the top line, and the rest goes past the bottom.
  // Only a reply being followed keeps its end instead (readingPosition.ts).
  // A pass that owns the scroll keeps it instead.
  const readingPositionRef = useRef<ReadingPosition | null>(null);
  const paneReading = useMemo(() => ({
    openFolds: new Set(paneScrollCache.get(nodeId)?.folds),
    position: readingPositionRef,
  }), [nodeId]);
  const releaseMountHold = mount.release;
  const keepReadingPosition = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const position = readingPositionRef.current;
    // A click on a fold and the glide of a send move the view themselves. Pages that Find or a jump
    // reads land above the line; Load older makes up for its own.
    const redrawn = (readingBlockRedrawn(position) || readingPagesAdded(el, position)) && !userClickLayoutRef.current && performance.now() >= userMsgPinUntilRef.current;
    if (position && (redrawn || readingPositionStale(el, position))
      && !restoreInFlightRef.current && !loadingOlderRef.current && olderAnchorRef.current === null) {
      const stale = readingPositionStale(el, position);
      const node = nLatestRef.current;
      const live = node?.status === 'streaming' || !!node?.followUpsGenerating || quiet || performance.now() < tailSettleUntilRef.current;
      const following = live && followRef.current;
      const shift = readingPositionShift(el, position, position.atEnd && (following || !stale));
      if (Math.abs(shift) >= 0.5) {
        // A batch's hold would move the view again by the rewrap above it.
        releaseMountHold();
        programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
        el.scrollTop += shift;
        prevScrollTopRef.current = el.scrollTop;
      }
      if (stale && !following) followRef.current = !live && el.scrollHeight - el.clientHeight - el.scrollTop < 24;
      else if (position.atEnd) followRef.current = true;
    }
    readingPositionRef.current = readReadingPosition(el, PANE_TOP_FADE, position) ?? position;
  }, [quiet, releaseMountHold]);
  // Text selected in the transcript is what stays in place. A press on a
  // button (the selection's own Branch, the zoom) also drops the selection,
  // before the panes change: only a press on this pane's text or composer
  // lets go of it, or the reader moving the view.
  useEffect(() => {
    let letsGo = false;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      letsGo = !!target && !!scrollRef.current?.closest('[data-node-id]')?.contains(target) && !target.closest('button, a, [role="button"]');
    };
    const onSelectionChange = () => {
      const el = scrollRef.current;
      const position = readingPositionRef.current;
      if (!el || !position || readingPositionStale(el, position)) return;
      if (selectionIn(el) || (position.selected && letsGo)) {
        readingPositionRef.current = readReadingPosition(el, PANE_TOP_FADE) ?? position;
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, []);
  const cancelDisclosureRef = useRef<(() => void) | null>(null);
  const beginDisclosure = useCallback((el: HTMLElement, toggle: Element, controlled: HTMLElement | null) => {
    // A message clips its paint to its frame. Keep the room there so the sliding
    // answer remains visible. Pane-level disclosures such as follow-ups use the column.
    const frame = controlled?.closest<HTMLElement>('.terminal-message-frame');
    const box = frame && el.contains(frame) ? frame : transcriptList(el);
    if (!(box instanceof HTMLElement)) return;
    // The tap changed the layout. A subsequent wheel or drag marks fresh scroll intent.
    userScrollIntentUntilRef.current = 0;
    const unshownRoom = toggle.getAttribute('aria-expanded') === 'true' ? interruptDisclosureReveal(toggle, controlled, el) : 0;
    const previous = cancelDisclosureRef.current;
    // Read the displayed height before cancelling a close interrupted by another tap.
    cancelDisclosureRef.current = !prefersReducedMotion() && typeof box.animate === 'function'
      ? holdForDisclosure(box, unshownRoom, () => {
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) {
          userClickLayoutRef.current = null;
          followRef.current = true;
        }
      })
      : null;
    previous?.();
  }, []);
  useEffect(() => () => cancelDisclosureRef.current?.(), []);
  // Capture where the user is in this pane as a message anchor plus the
  // newest message timestamp (see PaneScrollEntry). Runs on unmount,
  // debounced while scrolling, and on beforeunload so a refresh keeps it
  // fresh too.
  const savePaneScroll = useCallback(() => {
    if (restoreInFlightRef.current) return;
    const el = scrollRef.current;
    const node = nLatestRef.current;
    if (!el || !node || node.messages.length === 0) return;
    const lastSeen = node.messages.reduce((mx, m) => Math.max(mx, m.createdAt ?? 0), 0);
    // Mid-stream the tail keeps growing after the pane closes, so "at the
    // bottom now" is not "at the bottom on reopen" — save the anchor instead
    // and the user resumes at the point they stopped watching.
    const atBottom =
      node.status !== 'streaming' &&
      el.scrollTop >= el.scrollHeight - el.clientHeight - 24;
    let anchorId: string | null = null;
    let offset = 0;
    let block: PaneScrollEntry['block'];
    if (!atBottom) {
      const viewTop = el.getBoundingClientRect().top;
      for (const f of Array.from(el.querySelectorAll<HTMLElement>('[data-msg-id]'))) {
        const r = f.getBoundingClientRect();
        if (r.bottom > viewTop + 1) { // topmost message still (partly) visible
          anchorId = f.getAttribute('data-msg-id');
          offset = r.top - viewTop;
          const passage = readingBlockAt(f, viewTop + 1);
          if (passage) {
            const blocks = readingBlocks(f);
            block = { fromEnd: blocks.length - blocks.indexOf(passage), top: passage.getBoundingClientRect().top - viewTop };
          }
          break;
        }
      }
    }
    paneScrollCache.set(nodeId, { anchorId, offset, atBottom, lastSeen, block, folds: [...paneReading.openFolds] });
  }, [nodeId, paneReading]);
  const scrollSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const schedulePaneScrollSave = useCallback(() => {
    if (scrollSaveTimerRef.current != null) clearTimeout(scrollSaveTimerRef.current);
    scrollSaveTimerRef.current = setTimeout(() => {
      scrollSaveTimerRef.current = null;
      savePaneScroll();
    }, 250);
  }, [savePaneScroll]);

  // Put an idle pane's viewport on the target resolvePaneRestore() picked,
  // and hold it there. Progressive batches, media and composer measurements
  // can shift the anchor after mount. With overflow-anchor:none on the
  // container, nothing compensates for that drift, so the restore keeps
  // re-deriving the target from the anchor's live rect (ResizeObserver on
  // the content) until the layout goes quiet, the hard cap elapses, or the
  // user scrolls. The first pass runs synchronously, so a caller in a layout
  // effect positions the pre-paint frame. Only refs are read, so the mount
  // effect's first-render closure stays valid. While `until` (older pages
  // being read) is pending, a quiet layout does not end the hold: the pages
  // it prepends must not move the view.
  const holdPaneRestore = useCallback((el: HTMLDivElement, restore: PaneRestoreTarget, until?: Promise<unknown>) => {
    // Follow mode stays on only when we land at the bottom — otherwise the
    // streaming-follow / resize pins would yank the restored position back
    // down (this is what previously sent every followUps-bearing pane to
    // the bottom on open). The bottom case keeps follow ON, so the
    // existing follow pins take over once this restore finishes.
    followRef.current = restore.kind === 'bottom';
    const topOf = (id: string): number | null => {
      const msgEl = el.querySelector<HTMLElement>(`[data-msg-id="${id}"]`);
      return msgEl ? msgEl.getBoundingClientRect().top - el.getBoundingClientRect().top : null;
    };
    const targetFor = (): number => {
      if (restore.kind !== 'bottom' && restore.anchorId) {
        // A first unread message inside a collapsed fold is not mounted: land on the fold.
        const fold = restore.kind === 'unseen' ? el.querySelector<HTMLElement>('[data-unread-from]') : null;
        const delta = fold && fold.dataset.unreadFrom === restore.anchorId ? fold.getBoundingClientRect().top - el.getBoundingClientRect().top : topOf(restore.anchorId);
        const frame = restore.block && el.querySelector<HTMLElement>(`[data-msg-id="${restore.anchorId}"]`);
        const passage = frame ? readingBlocks(frame).at(-restore.block!.fromEnd) : undefined;
        if (passage) return Math.max(0, el.scrollTop + passage.getBoundingClientRect().top - el.getBoundingClientRect().top - restore.block!.top);
        if (delta !== null) return Math.max(0, el.scrollTop + delta - restore.offset);
        // Anchor message gone (deleted/trimmed) — fall through to bottom.
      }
      return el.scrollHeight - el.clientHeight;
    };
    let done = false;
    let ro: ResizeObserver | null = null;
    let quietTimer: ReturnType<typeof setTimeout> | null = null;
    let capTimer: ReturnType<typeof setTimeout> | null = null;
    restoreInFlightRef.current = true;
    const finish = () => {
      if (done) return;
      done = true;
      restoreInFlightRef.current = false;
      // A frame later: a pane that is unmounting has no transcript by then.
      requestAnimationFrame(() => fillShortHistoryRef.current());
      ro?.disconnect();
      if (quietTimer != null) clearTimeout(quietTimer);
      if (capTimer != null) clearTimeout(capTimer);
      el.removeEventListener('wheel', finish);
      el.removeEventListener('touchstart', finish);
      el.removeEventListener('pointerdown', finish);
    };
    cancelScrollRestoreRef.current = finish;
    let waiting = !!until;
    const armQuiet = () => {
      if (quietTimer != null) clearTimeout(quietTimer);
      // An image still loading above the place moves it once it shows.
      const loading = () => Array.from(el.querySelectorAll('img')).some((img) => !img.complete);
      quietTimer = waiting ? null : setTimeout(() => (loading() ? armQuiet() : finish()), RESTORE_QUIET_MS);
    };
    const settled = () => {
      waiting = false;
      if (!done) armQuiet();
    };
    void until?.then(settled, settled);
    const apply = () => {
      if (done) return;
      const target = targetFor();
      if (Math.abs(el.scrollTop - target) > 1) {
        // Our own writes emit scroll events; keep the follow-mode
        // direction detector from reading them as user intent.
        programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
        el.scrollTop = target;
        prevScrollTopRef.current = el.scrollTop;
        armQuiet();
      }
    };
    apply();
    armQuiet();
    capTimer = setTimeout(finish, RESTORE_MAX_MS);
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => apply());
      ro.observe(el);
      observeTranscript(ro, el);
    }
    el.addEventListener('wheel', finish, { passive: true });
    el.addEventListener('touchstart', finish, { passive: true });
    el.addEventListener('pointerdown', finish);
  }, []);

  // Land an opening pane on `restore`. When its unread replies reach past
  // the loaded page (pastPage), or the saved place is older than it (past),
  // the view holds on the oldest loaded message while older pages are read,
  // UNREAD_HISTORY_PAGES at most, until the first unread message or the place
  // is there, then it lands on its divider or that line. A place that is not
  // found (its message is gone, or further back) opens at the end.
  // Whatever else moves the view first ends the read and keeps its place:
  // the reader's input on the transcript, or anything that cancels the
  // restore (a jump, a scrub, Load older, another landing).
  const unreadReadRef = useRef<AbortController | null>(null);
  const ensureMountedFor = mount.ensure;
  const landPane = useCallback((el: HTMLDivElement, restore: PaneRestoreTarget, unread: OpenUnread) => {
    const node = nLatestRef.current;
    setUnreadStart(restore.unread);
    const { past } = restore;
    const pastPage = (current: ChatNodeState) => (past ? !current.messages.some((m) => m.id === past.anchorId) : unreadBoundary(current, unread)?.pastPage);
    if (!node || !(past || (restore.kind === 'unseen' && restore.unread?.pastPage))) {
      holdPaneRestore(el, restore);
      return;
    }
    unreadReadRef.current?.abort();
    const reading = new AbortController();
    unreadReadRef.current = reading;
    const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    const stop = () => reading.abort();
    for (const input of inputs) el.addEventListener(input, stop, { passive: true });
    let frame = 0;
    reading.signal.addEventListener('abort', () => {
      cancelAnimationFrame(frame);
      for (const input of inputs) el.removeEventListener(input, stop);
    }, { once: true });
    // The node as the read leaves it, which this pane renders a commit later.
    let latest = node;
    const read = loadOlderUntil(nodeId, (current) => { latest = current; return !pastPage(current); },
      { maxPages: UNREAD_HISTORY_PAGES, signal: reading.signal });
    holdPaneRestore(el, restore, read);
    const finishHold = cancelScrollRestoreRef.current;
    cancelScrollRestoreRef.current = () => { reading.abort(); finishHold?.(); };
    // `reading` is aborted however the landing ends, which detaches its listeners.
    read.then(({ pages }) => {
      if (past && !reading.signal.aborted && pastPage(latest)) {
        reading.abort();
        finishHold?.();
        holdPaneRestore(el, { kind: 'bottom', offset: 0 });
        return;
      }
      const next = past ?? (!reading.signal.aborted && pages > 0
        ? paneRestoreFor(nodeId, latest, unread, latest.status === 'streaming' || !!latest.followUpsGenerating)
        : null);
      if (reading.signal.aborted || !next?.anchorId || next.kind !== (past ? 'anchor' : 'unseen')) { reading.abort(); return; }
      const anchorId = next.anchorId;
      setUnreadStart(next.unread);
      ensureMountedFor(anchorId);
      const inTime = frameDeadline(1000);
      // What the read brought mounts with a later commit; a reply that never
      // does leaves the view where it is.
      const land = () => {
        if (reading.signal.aborted) return;
        if (!el.querySelector(`[data-msg-id="${anchorId.replace(/["\\]/g, '\\$&')}"]`)) {
          if (inTime()) frame = requestAnimationFrame(land);
          else reading.abort();
          return;
        }
        reading.abort();
        finishHold?.();
        releaseMountHold();
        holdPaneRestore(el, next);
      };
      land();
    }, () => reading.abort());
  }, [holdPaneRestore, loadOlderUntil, nodeId, ensureMountedFor, releaseMountHold]);

  // Position the viewport on mount. Streaming panes are handled by follow
  // mode unless they have unread replies; idle panes land on the target
  // picked by paneRestoreFor() (unread divider → saved anchor → bottom),
  // held by holdPaneRestore.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let liveTrustRaf: number | null = null;
    const live = n?.status === 'streaming' || !!n?.followUpsGenerating;
    openUnreadRef.current = n ? unreadToShow(n) : undefined;
    if (n?.unreadOnOpen !== undefined) dispatch({ type: 'unread-on-open-shown', nodeId });
    const restore = n ? paneRestoreFor(nodeId, n, openUnreadRef.current, live) : null;
    if (restore) {
      didRestoreRef.current = true;
      landPane(el, restore, openUnreadRef.current);
    } else {
      // Live pane (streaming / follow-ups generating) or no messages yet:
      // there is no restore pass, but StrictMode's dev double-mount still
      // fires this effect's cleanup synchronously, before any frame — where
      // the mount layout is still unsettled. Guard that
      // window too so the cleanup save can't poison the entry; the flag
      // clears one frame after mount, once geometry is real.
      restoreInFlightRef.current = true;
      liveTrustRaf = requestAnimationFrame(() => {
        liveTrustRaf = null;
        restoreInFlightRef.current = false;
      });
    }
    window.addEventListener('beforeunload', savePaneScroll);
    return () => {
      // Unmounting mid-restore (StrictMode's dev double-mount, or an
      // open-and-close within RESTORE_QUIET_MS) skips the save: the
      // half-restored position would overwrite the entry this restore was
      // reading, and the stale entry is strictly better data.
      const restoreWasActive = restoreInFlightRef.current;
      cancelScrollRestoreRef.current?.();
      if (liveTrustRaf != null) {
        cancelAnimationFrame(liveTrustRaf);
        restoreInFlightRef.current = false;
      }
      window.removeEventListener('beforeunload', savePaneScroll);
      if (scrollSaveTimerRef.current != null) {
        clearTimeout(scrollSaveTimerRef.current);
        scrollSaveTimerRef.current = null;
      }
      if (!restoreWasActive) savePaneScroll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Lazy-load scroll restore retry ───────────────────────────────────
  // When a tree is lazy-loaded, the mount effect fires with messages === []
  // and resolvePaneRestore returns null — the pane stays at the top. Once
  // `messages-loaded` installs the real message bodies (messagesLoaded flips
  // to true and messages.length > 0), this effect runs the restore that the
  // mount effect couldn't. It only fires once (guarded by didRestoreRef) and
  // holds the same target the mount restore would have.
  const messagesLoaded = n?.messagesLoaded || !!n?.historyBefore;
  const messagesLen = n?.messages.length ?? 0;
  useLayoutEffect(() => {
    if (didRestoreRef.current) return;
    if (!n || messagesLoaded === false || messagesLen === 0) return;
    didRestoreRef.current = true;
    // The history that just arrived is not a send: its newest user message
    // would otherwise start the send glide (below), which runs after this
    // layout effect and carries the restored viewport to the bottom.
    for (let i = n.messages.length - 1; i >= 0; i--) {
      if (n.messages[i].role === 'user') { prevSentMsgIdRef.current = sentMessageKey(n.messages[i]); break; }
    }
    const el = scrollRef.current;
    if (!el) return;
    const live = n.status === 'streaming' || !!n.followUpsGenerating;
    const restore = paneRestoreFor(nodeId, n, openUnreadRef.current ?? unreadToShow(n), live);
    if (restore) landPane(el, restore, openUnreadRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messagesLoaded, messagesLen]);

  const composerHandle = useRef<ComposerShellHandle>(null);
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
  // The commit that swaps the leaving banner for the composer still has the
  // banner's 12px clearance (composerMounted flips in the next, synchronous
  // render). Anything that reads layout in that commit (the phone composer
  // snapshots itself) makes the browser clamp scrollTop to the taller, less
  // padded transcript, and the clearance growing back does not undo it. So
  // the banner records how far the transcript sat from its end as it
  // leaves, and the composer's arrival puts it back there.
  const slotSwapFromEndRef = useRef<number | null>(null);
  const recordSlotSwap = useCallback(() => {
    const el = scrollRef.current;
    slotSwapFromEndRef.current = el ? el.scrollHeight - el.clientHeight - el.scrollTop : null;
  }, []);
  useLayoutEffect(() => {
    const fromEnd = slotSwapFromEndRef.current;
    slotSwapFromEndRef.current = null;
    const el = scrollRef.current;
    if (!composerMounted || fromEnd === null || !el) return;
    const top = Math.max(0, el.scrollHeight - el.clientHeight - fromEnd);
    if (Math.abs(top - el.scrollTop) < 1) return;
    programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
    el.scrollTop = top;
    prevScrollTopRef.current = el.scrollTop;
  }, [composerMounted]);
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
  const markUserScrollIntent = useCallback(() => {
    userScrollIntentUntilRef.current = performance.now() + USER_SCROLL_INTENT_WINDOW_MS;
  }, []);
  // The phone scrubber moves the transcript for the reader: stop tailing the
  // reply and any glide or restore still running. Dragging back to the
  // bottom resumes following through the ordinary scroll handler. Like a
  // drag on the transcript, it lowers the keyboard.
  const handleScrub = useCallback((phase: 'start' | 'move') => {
    if (phase === 'start') {
      blurWithin(composerHandle.current?.el);
      cancelScrollRestoreRef.current?.();
      sendGlideRef.current?.();
      followRef.current = false;
    }
    markUserScrollIntent();
  }, [markUserScrollIntent]);
  const markUserScrollIntentFromKey = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      e.key === 'ArrowUp' ||
      e.key === 'PageUp' ||
      e.key === 'Home' ||
      (e.key === ' ' && e.shiftKey)
    ) {
      markUserScrollIntent();
    }
  }, [markUserScrollIntent]);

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
  }, [openArtifactPane, activeProject, nodeProjectId]);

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

  // The floating card covers the transcript's bottom, so when it grows (a
  // phone composer opening from its one-row rest, a quote bar, more lines,
  // the keyboard lifting it)
  // scroll by the growth to keep the last lines in view. Tail-follow only
  // pins while a reply is live; an idle transcript would otherwise lose its
  // last lines under the card. A transcript read above its bottom stays
  // where it is. Shrinking needs nothing: the browser clamps.
  // The first measurement replaces the initial 96px guess and is not growth.
  const prevComposerRoomRef = useRef<number | 'guess'>('guess');
  useLayoutEffect(() => {
    const prev = prevComposerRoomRef.current;
    prevComposerRoomRef.current = composerHeight === 96 && prev === 'guess' ? 'guess' : composerRoom;
    if (prev === 'guess') return;
    const grew = composerRoom - prev;
    const el = scrollRef.current;
    if (!el || grew <= 0 || !composerMounted) return;
    // The bottom padding has already grown by `grew`; measure against the old end.
    const fromOldBottom = el.scrollHeight - grew - el.clientHeight - el.scrollTop;
    if (fromOldBottom > 24) return;
    programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
    el.scrollTop += grew;
    prevScrollTopRef.current = el.scrollTop;
  }, [composerHeight, composerRoom, composerMounted]);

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

  const lastMsg = shownNode?.messages[shownNode ? shownNode.messages.length - 1 : 0];
  // Tool calls and thinking streams grow without touching `text`, so include
  // them in the deps — otherwise the viewport stays put while a tool chip or
  // reasoning chunk pushes content below the fold.
  const lastToolSig = lastMsg?.toolCalls
    .map((t) => `${t.id}:${t.status}:${t.title.length}:${t.kind?.length ?? 0}:${t.detail?.length ?? 0}`)
    .join('|');
  const lastPlanSig = lastMsg?.plan
    ?.map((p) => `${p.status}:${p.priority}:${p.content.length}`)
    .join('|');
  const subagentSig = shownNode?.subagents
    ?.map((s) => `${s.sessionId}:${s.status}:${s.currentTool?.length ?? 0}:${s.statusMessage?.length ?? 0}`)
    .join('|');
  // Streaming assistant content lands in `blocks` (via
  // projectAssistantStreamEvent), NOT in `m.text`. So the effect below has to
  // depend on a block-derived signature, not just text length, otherwise it
  // never re-runs while the agent is streaming.
  const lastBlockSig = lastMsg?.blocks
    ?.map((b) =>
      b.kind === 'tool'
        ? `t:${b.toolCallId}`
        : b.kind === 'image'
          ? `i:${b.path}`
          : b.kind === 'blocks'
            ? `k:${b.id}`
          : b.kind === 'user-input'
            ? `u:${b.requestId}`
            : `${b.kind[0]}:${b.rawText.length}`,
    )
    .join('|');
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Two distinct behaviours:
    //   1. Just-sent user message → glide the thread up by what the send
    //      added, so the message and the reply's placeholder rest just above
    //      the composer (sendScroll.ts). Re-engages follow mode so streaming
    //      output that arrives next keeps tailing the bottom.
    //   2. Streaming assistant content → if follow mode is on, schedule a
    //      pinFollow via rAF. The ResizeObserver below handles keeping
    //      scroll pinned as content height grows (line breaks).
    // Find the most-recent user message — the reducer pairs every user
    // send with an empty assistant placeholder on the same tick, so
    // `lastMsg.role` is usually 'assistant' even right after a send.
    // Backward scan (no array copy): this effect re-runs on nearly every
    // stream chunk, so a full [...messages].reverse() per chunk is wasteful.
    let latestUser: NonNullable<typeof n>['messages'][number] | undefined;
    if (shownNode?.messages) {
      for (let i = shownNode.messages.length - 1; i >= 0; i--) {
        if (shownNode.messages[i].role === 'user') { latestUser = shownNode.messages[i]; break; }
      }
    }
    const latestKey = latestUser && sentMessageKey(latestUser);
    const newUser = latestKey !== prevSentMsgIdRef.current ? latestUser : undefined;
    if (latestKey) prevSentMsgIdRef.current = latestKey;
    // A delayed or abandoned replacement may expose the surviving tail.
    // Neither that row nor the replacement starts a send glide.
    const rerun = rerunScrollRef.current;
    const replacing = !!rerun && (latestKey === rerun.userMessageId || latestKey === rerun.previousUserKey);
    if (newUser && !replacing && isPersonTranscriptMessage(newUser)) {
      rerunScrollRef.current = null;
      followRef.current = true;
      sendGlideRef.current?.();
      // A send takes the reader to the tail; an unread landing still reading must not pull the view back up.
      unreadReadRef.current?.abort();
      if (unreadStart) {
        cancelScrollRestoreRef.current?.();
        setUnreadStart(undefined);
      }
      // Follow-pinning waits for the glide; the cap only matters if the glide
      // never ends (a background tab pauses its frames).
      userMsgPinUntilRef.current = performance.now() + 1500;
      const release = () => {
        sendGlideRef.current = null;
        userMsgPinUntilRef.current = 0;
      };
      // A phone send that lowered the keyboard: Safari carries the page down
      // as it leaves, so the thread rises on the keyboard's curve, not its own.
      const withKeyboard = performance.now() < keyboardSendUntilRef.current;
      keyboardSendUntilRef.current = 0;
      sendGlideRef.current = glideToTail(el, {
        target: () => Math.max(0, el.scrollHeight - el.clientHeight),
        reduce: prefersReducedMotion(),
        timing: withKeyboard ? KEYBOARD_MOVE : undefined,
        onFrame: () => {
          programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
          prevScrollTopRef.current = el.scrollTop;
        },
        onDone: () => {
          release();
          pinFnRef.current?.();
        },
        onInterrupt: () => {
          // The reader took the scroll mid-glide: leave it with them, and let
          // their next scroll events count as theirs.
          release();
          followRef.current = false;
          programmaticScrollUntilRef.current = 0;
        },
      });
      return;
    }
    // Follow: track the reply's tail so its bottom edge sits just above the
    // floating composer card, as the send glide left it.
    const pinFollow = () => {
      if (!followRef.current) return;
      const click = userClickLayoutRef.current;
      if (click && el.scrollHeight !== click.scrollHeight && clickChangedLayout(click)) {
        userClickLayoutRef.current = null;
        followRef.current = false;
        return;
      }
      if (performance.now() < userMsgPinUntilRef.current) return;
      // Tail anchor uses the bottom of the *last visible content child*
      // — not just the last assistant message — so newly-rendered
      // siblings (follow-ups placeholder, mcp errors, subagent banner)
      // get tracked too. Skip aria-hidden children so decoration doesn't
      // push the tail past the real content.
      const inner = transcriptList(el);
      let contentBottom = 0;
      if (inner) {
        for (const c of Array.from(inner.children) as HTMLElement[]) {
          if (c.getAttribute('aria-hidden') === 'true') continue;
          const b = c.offsetTop + c.offsetHeight;
          if (b > contentBottom) contentBottom = b;
        }
      }
      const composerClearance = composerRoom + COMPOSER_CLEARANCE;
      const tail = contentBottom > 0
        ? contentBottom - el.clientHeight + composerClearance
        : el.scrollHeight - el.clientHeight;
      const maxScroll = el.scrollHeight - el.clientHeight;
      // Streaming markdown can briefly shrink/reflow as blocks become lists,
      // code fences, or headings. While follow-mode is active, avoid chasing
      // those transient upward measurements; only advance toward the tail.
      const nextScrollTop = nextFollowScrollTop({
        currentScrollTop: el.scrollTop,
        maxScroll,
        tail,
      });
      if (nextScrollTop !== el.scrollTop) {
        el.scrollTop = nextScrollTop;
      }
      prevScrollTopRef.current = el.scrollTop;
    };
    // Keep tail-following active through the follow-up phase too. The
    // follow-up tool often lands after text streaming has already flipped
    // the node back to idle; if we stop pinning at that boundary, the final
    // question can render underneath the floating composer.
    const streaming = shownNode?.status === 'streaming';
    // The answer itself can reach its full height a frame or two after the
    // node goes idle (a stream whose last chunk and end arrive together), so
    // following outlasts the stream by TAIL_SETTLE_MS. Without it the end of
    // a long answer stays below the fold (send-scroll.spec.ts).
    if (followSawStreamingRef.current && !streaming) tailSettleUntilRef.current = performance.now() + TAIL_SETTLE_MS;
    followSawStreamingRef.current = streaming;
    // The cards of a Bot's talk (quiet) go on growing after its reply, as the tasks they show move.
    const pinsLive = streaming || !!shownNode?.followUpsGenerating || (shownNode?.followUps.length ?? 0) > 0 || quiet;
    const settling = !pinsLive && performance.now() < tailSettleUntilRef.current;
    const shouldPinTail = pinsLive || settling;
    // The settling pin checks its window when the ResizeObserver runs it, so it
    // lapses without this effect running again.
    pinFnRef.current = pinsLive
      ? pinFollow
      : settling
        ? () => { if (performance.now() < tailSettleUntilRef.current) pinFollow(); }
        : null;
    if (followRef.current && lastMsg?.role === 'assistant' && shouldPinTail) {
      if (performance.now() < userMsgPinUntilRef.current) return;
      requestAnimationFrame(pinFollow);
    }
  }, [
    unreadStart,
    shownNode?.messages.length,
    shownNode?.status,
    shownNode?.followUpsGenerating,
    shownNode?.followUps.length,
    !!shownNode?.mcpServerError,
    shownNode?.subagents?.length,
    subagentSig,
    lastMsg?.id,
    lastMsg?.role,
    lastMsg?.toolCalls.length,
    lastToolSig,
    lastPlanSig,
    lastBlockSig,
    composerRoom,
    anchorsByMessage,
    quiet,
  ]);

  // When the pane's width changes (e.g. opening a sibling shrinks the grid
  // column), or streamed markdown grows/reflows between network chunks, the
  // scroll position no longer reads as "at bottom" even though the user was.
  // Re-pin if follow-mode is still active.
  //
  // ResizeObserver fires BEFORE paint in modern browsers (after layout, before
  // the next composite/paint step). By calling pinFnRef.current() synchronously
  // here (no rAF wrapper), the scrollTop adjustment lands in the same frame as
  // the height change — eliminating the 1-frame flash where new content appears
  // below the viewport before scroll catches up.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let frame: number | null = null;
    const pin = () => {
      // Synchronous pin — ResizeObserver already fires after layout/before paint,
      // so this scrollTop write takes effect within the same frame.
      keepReadingPosition();
      pinFnRef.current?.();
    };
    // Fallback rAF pin for animation-end callbacks (non-critical path)
    const pinDeferred = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        keepReadingPosition();
        pinFnRef.current?.();
      });
    };
    const ro = new ResizeObserver(() => {
      if (sidebarAnimatingRef.current) return;
      pin();
    });
    ro.observe(el);
    observeTranscript(ro, el);
    animationEndCallbacks.add(pinDeferred);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      ro.disconnect();
      animationEndCallbacks.delete(pinDeferred);
    };
  }, [keepReadingPosition]);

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
  useHoldScrollOnKeyboard(scrollRef, phone, () => {
    programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
  });
  useDismissKeyboardOnDrag(scrollRef, phone, () => composerHandle.current?.el);
  const wasFocusedRef = useRef(isFocused);
  const ensureMountedForUnread = mount.ensure;
  useLayoutEffect(() => {
    const was = wasFocusedRef.current;
    const node = nLatestRef.current;
    // A hidden phone pane's node held still (useChatNode): what finished out of
    // sight comes with the next render, and the pane lands with it.
    if (isFocused && !was && readNode && readNode(nodeId) !== node) return;
    wasFocusedRef.current = isFocused;
    const el = scrollRef.current;
    if (!isFocused || was || !el || !node) return;
    const live = node.status === 'streaming' || !!node.followUpsGenerating;
    const unread = unreadToShow(node);
    const restore = paneRestoreFor(nodeId, node, unread, live);
    openUnreadRef.current = unread;
    if (restore?.kind !== 'unseen' || !restore.anchorId) {
      setUnreadStart(undefined);
      return;
    }
    ensureMountedForUnread(restore.anchorId);
    cancelScrollRestoreRef.current?.();
    landPane(el, restore, unread);
  }, [isFocused, n, nodeId, readNode, landPane, ensureMountedForUnread]);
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
    || !!document.activeElement?.matches('.terminal-sidebar :focus-visible'), []);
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
  }, [isFocused, streaming, quotedText, phone, composerFocusIsTaken]);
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

  const ensureMounted = mount.ensure;
  const releaseMount = mount.release;
  // The pane's one way to scroll to a message. The message may still be
  // loading, so it is looked for over a few seconds. The mount restore and
  // follow mode stand down, or they would pull the view back to the tail.
  // Frames above it render at their real height as they come into view; hold
  // the message (or the matched text) in the middle until its position settles.
  const jumpToMessage = useCallback((messageId: string | null, options: {
    /**
     * What to land on: 'message'; a passage's mark key ({ quote }), which
     * lands on the passage when it is marked there; or the find bar's match:
     * PaneFind's own Range, so it lands on what the counter counts. Nothing
     * flashes: the jump is the scroll.
     */
    flash?: 'message' | { quote: string; held?: boolean } | { range: Range };
    onDone?: () => void;
  } = {}): (() => void) => {
    let frame = 0;
    // A message still mounting gets five seconds to appear.
    const inTime = frameDeadline(5000);
    const done = () => options.onDone?.();
    if (messageId) ensureMounted(messageId);
    const step = () => {
      const target = messageId ? scrollRef.current?.querySelector<HTMLElement>(`[data-msg-id="${messageId.replace(/["\\]/g, '\\$&')}"]`) : null;
      if (messageId && !target && inTime()) { frame = requestAnimationFrame(step); return; }
      if (!target) { frame = requestAnimationFrame(() => { frame = requestAnimationFrame(done); }); return; }
      cancelScrollRestoreRef.current?.();
      releaseMount();
      followRef.current = false;
      let anchor = target;
      const flash = options.flash;
      const quote = typeof flash === 'object' && 'quote' in flash ? flash : null;
      const passage = quote ? quoteMarksIn(target, quote.quote) : [];
      if (quote && passage.length > 0) {
        anchor = passage[0];
      } else if (typeof flash === 'object' && 'range' in flash) {
        // Find lands on its match.
        anchor = flash.range.startContainer.parentElement ?? target;
      }
      // A passage lands by its whole extent (quoteLandingTop); anything else is centred.
      const place = () => {
        const scroller = scrollRef.current;
        if (passage.length === 0 || !scroller) { anchor.scrollIntoView({ block: 'center' }); return; }
        const pane = scroller.getBoundingClientRect();
        const top = passage[0].getBoundingClientRect().top;
        const height = passage[passage.length - 1].getBoundingClientRect().bottom - top;
        scroller.scrollTop += top - pane.top - quoteLandingTop(height, pane.height);
      };
      let last = Number.NaN;
      let stable = 0;
      // Held until the anchor keeps still three frames, or for a second at most.
      const holding = frameDeadline(1000);
      const hold = () => {
        programmaticScrollUntilRef.current = performance.now() + 200;
        place();
        const top = anchor.getBoundingClientRect().top;
        stable = Math.abs(top - last) < 1 ? stable + 1 : 0;
        last = top;
        frame = requestAnimationFrame(stable < 3 && holding() ? hold : done);
      };
      hold();
    };
    frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); };
  }, [ensureMounted, releaseMount]);

  useEffect(() => {
    const scroller = scrollRef.current;
    const onMarkdownJump = () => {
      cancelScrollRestoreRef.current?.();
      releaseMount();
      followRef.current = false;
      programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
    };
    scroller?.addEventListener('michi:markdown-jump', onMarkdownJump);
    return () => scroller?.removeEventListener('michi:markdown-jump', onMarkdownJump);
  }, [releaseMount, nodeId]);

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
    unreadReadRef.current?.abort();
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
  }, [sourceJump, historyReady, jumpToMessage, loadOlderUntil, ensureCompleteHistory, nodeId]);

  // Find searches what is loaded. Where older pages are unread it reads them
  // as it opens (on a phone, when asked), FIND_HISTORY_PAGES at a time.
  const hasOlderHistory = !!n?.historyBefore;
  const [findOlder, setFindOlder] = useState<'reading' | 'more' | 'failed' | undefined>();
  const findReadRef = useRef<AbortController | null>(null);
  const readOlderForFind = useCallback(() => {
    findReadRef.current?.abort();
    const reading = new AbortController();
    findReadRef.current = reading;
    setFindOlder('reading');
    loadOlderUntil(nodeId, () => false, { maxPages: FIND_HISTORY_PAGES, signal: reading.signal }).then(
      ({ more }) => { if (!reading.signal.aborted) setFindOlder(more ? 'more' : undefined); },
      () => { if (!reading.signal.aborted) setFindOlder('failed'); },
    );
  }, [loadOlderUntil, nodeId]);
  useEffect(() => {
    if (!findOpen || !hasOlderHistory) return;
    if (phone) setFindOlder('more');
    else readOlderForFind();
    return () => {
      findReadRef.current?.abort();
      findReadRef.current = null;
      setFindOlder(undefined);
    };
  }, [findOpen, hasOlderHistory, phone, readOlderForFind]);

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
  }, [editingMessageId]);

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
    keyboardSendUntilRef.current = loweredKeyboard ? performance.now() + KEYBOARD_SEND_WINDOW_MS : 0;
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
        onWheel={(e) => {
          if (e.deltaY < 0) markUserScrollIntent();
        }}
        onTouchMove={markUserScrollIntent}
        onPointerDown={markUserScrollIntent}
        onClickCapture={(e) => {
          // Capture runs before the toggle's own handler (which may stop
          // propagation), so this is the height before the click's change.
          const target = e.target instanceof Element ? e.target : null;
          const block = target?.closest<HTMLElement>('[data-msg-id]') ?? null;
          const controlsId = target?.closest('[aria-controls]')?.getAttribute('aria-controls');
          const controlled = controlsId ? document.getElementById(controlsId) : null;
          const record: UserClickLayout = {
            scrollHeight: e.currentTarget.scrollHeight,
            block,
            blockHeight: block?.offsetHeight ?? 0,
            controlled,
            controlledHeight: controlled?.offsetHeight ?? 0,
          };
          const disclosure = target?.closest('[aria-expanded]');
          if (disclosure && e.currentTarget.contains(disclosure)) beginDisclosure(e.currentTarget, disclosure, controlled);
          userClickLayoutRef.current = record;
          window.setTimeout(() => {
            if (userClickLayoutRef.current === record) userClickLayoutRef.current = null;
          }, USER_CLICK_LAYOUT_WINDOW_MS);
        }}
        onKeyDown={markUserScrollIntentFromKey}
        onScroll={(e) => {
          // Keep the persisted anchor fresh so a refresh (which skips React
          // unmount) still restores to the latest position.
          schedulePaneScrollSave();
          const el = e.currentTarget;
          // The width changed under the reader: the layout moved the view
          // (a clamp, a rewrap), not the reader, and the resize observer
          // puts it back (keepReadingPosition).
          if (readingPositionStale(el, readingPositionRef.current)) {
            prevScrollTopRef.current = el.scrollTop;
            return;
          }
          if (readingBlockRedrawn(readingPositionRef.current)) keepReadingPosition();
          else readingPositionRef.current = readReadingPosition(el, PANE_TOP_FADE, readingPositionRef.current) ?? readingPositionRef.current;
          const prev = prevScrollTopRef.current;
          const cur = el.scrollTop;
          const distFromBottom = el.scrollHeight - cur - el.clientHeight;
          const programmatic = performance.now() < programmaticScrollUntilRef.current;
          if (programmatic) {
            prevScrollTopRef.current = cur;
            return;
          }
          const userInitiated = performance.now() < userScrollIntentUntilRef.current;
          if (userInitiated && cur < prev - 4 && distFromBottom > 64) {
            followRef.current = false;
          } else if (distFromBottom < 24) {
            followRef.current = true;
          }
          // Reading upward toward the start of the loaded page fetches the
          // previous one before the reader reaches it. Only the reader's own
          // scrolling counts: mount positioning starts at the top for a frame.
          if (userInitiated && cur < prev && cur < el.clientHeight * OLDER_PREFETCH_VIEWPORTS) {
            // Messages already here but not mounted come first.
            if (mount.from > 0) mount.mountMore();
            else if (nLatestRef.current?.historyBefore) void loadOlder();
          }
          prevScrollTopRef.current = cur;
        }}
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
