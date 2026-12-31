import React from 'react';
import { animate, motion } from 'motion/react';
import type { RuntimeHealthResult } from '../../services/api';
import type { ChatMessage, ChatNodeState, ToolCallState } from '../../state/chatTypes';
import type { Prefs } from '../../state/prefs';
import { messageDensity } from '../../state/density';
import { visibleMessageText } from '../../state/assistantBlocks';
import { FollowUpRow } from '../FollowUpRow';
import { DARK_PALETTES } from './tokens';
import { MessageBlock, NodeUserInputContext, type FollowUpsToggle, type RetryModelOption, type TurnUsageInfo } from './MessageBlock';
import { isCarryOnInput, isEmptyReply, isLeftOutOfList, mergeRunUsage, messageRunPositions, throttledRetriesIn } from './messageRuns';
import { ContinuationJoint, throttleTrail } from './failedTurnWait';
import { steerLayout, SteerSlotContext } from './steerPlacement';
import { MessagesLoadingPlaceholder } from './MessagesLoadingPlaceholder';
import { useBannerArrival } from './useBannerArrival';
import { StreamActivityIndicator, deriveStreamActivity } from './StreamActivityIndicator';
import { isAwaitingUserInput } from '../../state/askUserSelectors';
import { onRerun, type ChildAnchor, type RerunReplacement } from '../../state/branchAnchors';
import { sameChatQuoteOrigins, type QuoteOrigin } from '../../state/quoteOrigins';
import { replyQuotesByMessage } from '../../state/replyQuotes';
import { countRender } from '../../services/renderCounters';
import { shouldShowFollowUps } from '../../state/followUpsVisibility';
import { usageIsUnverifiable, type RuntimeWarning } from 'michi-shared';
import { useOptionalAgentDomain } from '../../state/agentDomain';
import { useOptionalStructuralSelector } from '../../state/chatStore';
import { backendConnectionIdForWorkspace } from '../../config/backendConnections';
import { useWorkflowPlacementsForNode, workflowRunKey, type WorkflowPlacement } from '../../state/workflowDomain';
import { latestAssistantMessageId, messageSubagentRoster, workflowMessageResolver } from '../../state/backgroundWork';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { inlineSubagentRoster } from './subagents/subagentPresentation';
import { BackgroundWorkNodeContext, openWorkflowRunDrawer } from './backgroundWork/backgroundWorkEvents';
import { AtWorkCard } from './subagents/AtWorkCard';
import { AtWorkAgents } from './subagents/atWorkAgents';
import { MichiLinkConnectionContext } from './assistant/linkConnection';
import { agentRunRosterByMessage, linkRunsToSpawnCalls, selectConversationAgentRuns } from './agentRuns/agentRunSubagent';
import type { AgentResourceIdentity } from '../../state/agentIdentity';
import type { SubagentInfo } from '../../state/chatTypes';
import { useSourceReference } from '../../state/sourceNav/sourceNav';
import { SourceReferenceMark } from './source/SourceReferenceMark';
import { isFresh } from '../../motion/useFresh';
import { DUR, TRANSITION } from '../../motion/tokens';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { useMetaChatDecorations } from '../../state/metaChat/metaChatDecorations';
import type { MultiModelBranchControls } from './multiModelBranch';
import { unloadedOlderMessageCount } from '../../state/nodeMessageCount';
import { ChevronDownIcon, CloseIcon, SpinnerIcon, WarningIcon } from './icons';
import { MergeSourcesLine } from './MergeSourcesLine';
import type { MergeSource } from '../../state/mergeSources';
import { DeferredToolCallsScope } from '../../state/deferredToolCalls';
import { useDeferredToolPrefetch } from './deferredToolPrefetch';
import { turnTaintNoteAt } from '../../state/companion/turnTaintNote';
import { AWAITING_CURRENT_STEP, AwaitingApprovalContext, LineCollabFold } from './AgentLineBlocks';
import { collabFoldWords, planCollabFolds, type CollabFold } from './collabFold';
import { TranscriptHeaderMessageContext } from './transcriptHeaderMessage';
import type { PaneCapabilities } from './paneCapabilities';
import { formatMessageTime, shouldShowMessageTime } from '../../lib/messageTime';
import { HandoffReceipt } from './HandoffReceipt';


const clockTime = (ms?: number) => (ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : undefined);

/** The last part of the run `part` belongs to: the first run end after it. */
function runEndAfter(part: Element): Element | null {
  let at = part.nextElementSibling;
  while (at && !at.hasAttribute('data-run-end')) at = at.nextElementSibling;
  return at;
}

/**
 * Hovering an earlier part of a run marks its last part, which then shows the
 * run's actions (index.css), without rendering the list. Native events, as
 * :hover follows the page: React's enter and leave follow its own tree, where
 * an image viewer is inside the message that opened it, and a viewer that
 * closes under the pointer never sends the message a leave.
 */
function useRunHoverMark(listRef: React.RefObject<HTMLElement | null>): void {
  React.useEffect(() => {
    const listEl = listRef.current;
    if (!listEl) return;
    let marked: Element | null = null;
    const pointerOn = (target: EventTarget | null) => {
      const part = target instanceof Element && listEl.contains(target)
        ? target.closest('.terminal-message-frame[data-run-part]') : null;
      const end = part && runEndAfter(part);
      if (end === marked) return;
      marked?.removeAttribute('data-run-hovered');
      end?.setAttribute('data-run-hovered', '');
      marked = end;
    };
    const onOver = (event: MouseEvent) => pointerOn(event.target);
    const onOut = (event: MouseEvent) => pointerOn(event.relatedTarget);
    listEl.addEventListener('mouseover', onOver);
    listEl.addEventListener('mouseout', onOut);
    return () => {
      listEl.removeEventListener('mouseover', onOver);
      listEl.removeEventListener('mouseout', onOut);
      marked?.removeAttribute('data-run-hovered');
    };
  }, [listRef]);
}

/** What a collaboration turn sent the user (show_to_user), as a reply of its own. */
function toldMessage(source: ChatMessage, text: string, n: number): ChatMessage {
  const id = `${source.id}#told-${n}`;
  return { ...source, id, clientKey: undefined, text, toolCalls: [], blocks: [{ id: `${id}-b`, kind: 'answer', rawText: text }], streaming: false, subagents: undefined, plan: undefined };
}

// The chrome under the messages, memoized: each takes only the fields it
// shows, so streamed chunks skip it (MO-17).
const McpServerError = React.memo(McpServerErrorInner);
const RuntimeWarningBanner = React.memo(RuntimeWarningBannerInner);
/** Where the follow-ups' toggle is: at the end of the answer's meta line (MessageActions),
 *  on a line under the collaboration fold that hides that line, or on a ruled line of its own. */
type FollowUpsHeading = 'meta' | 'fold' | 'own';

const FollowUpsSection = React.memo(FollowUpsSectionInner);

// The un-dim keeps the transition too, so leaving edit mode fades back in.
// Positioned: the reply a rerun replaced fades out over the new one's frame
// (LeavingReplies); a settled frame's `contain: content` makes it one anyway.
const FRAME_STYLE: React.CSSProperties = { transition: 'opacity var(--t-enter)', position: 'relative' };
const DIMMED_FRAME_STYLE: React.CSSProperties = { ...FRAME_STYLE, opacity: 0.38 };
// Over the new reply's content column: the frames inside bleed as live ones do.
const LEAVING_STYLE: React.CSSProperties = {
  position: 'absolute', top: 0, left: 'var(--message-frame-bleed-start)', right: 'var(--message-frame-bleed-end)',
  pointerEvents: 'none', zIndex: 1,
};
const LEAVING_FROM = { opacity: 1 } as const;
const LEAVING_TRANSITION = { ...TRANSITION.exit, ease: 'linear' } as const;
const LEAVING_TO = { opacity: 0 } as const;

/**
 * Whether a message plays its entrance: it was created while this list was
 * on screen, moments ago. Hydrated, lazily loaded and older history predate
 * the list, and a remounted list starts with everything settled.
 */
export function isFreshMessage(createdAt: number | undefined, listMountedAt: number, now = Date.now()): boolean {
  return createdAt !== undefined && createdAt >= listMountedAt && isFresh(createdAt, now);
}

/**
 * The usage line a finished reply shows, from its own or the node's summary.
 * `hidden` keeps only the duration, which times the reply's end and its Work.
 */
function replyUsageInfo(node: ChatNodeState, i: number, hidden = false): TurnUsageInfo | undefined {
  const m = node.messages[i];
  const usage = m.usageSummary ?? (i === node.messages.length - 1 ? node.usageSummary : undefined);
  if (m.role === 'user' || m.streaming || !usage) return undefined;
  if (hidden) return { durationMs: usage.turnDurationMs };
  if (usage.source === 'unverifiable' || (!usage.charge && usageIsUnverifiable(usage.source, usage.totalCredits))) {
    return { durationMs: usage.turnDurationMs, unverifiable: true };
  }
  return {
    durationMs: usage.turnDurationMs,
    credits: usage.charge ? undefined : usage.totalCredits,
    charge: usage.charge,
    totalTokens: usage.totalTokens,
    inputTokens: usage.inputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    outputTokens: usage.outputTokens,
    reasoningOutputTokens: usage.reasoningOutputTokens,
    contextUsagePercentage: node.contextUsagePercentage,
  };
}

/**
 * A message's roster with its Agent Runs' entries after its own, the same
 * array while neither part changes: MessageBlock compares its roster by
 * identity, so a stream chunk keeps every finished message's render.
 */
function useRosterWithRuns(runRoster: ReadonlyMap<string, SubagentInfo[]>) {
  const cache = React.useRef(new Map<string, {
    base: readonly SubagentInfo[] | undefined; runs: SubagentInfo[]; toolCalls: readonly ToolCallState[]; merged: readonly SubagentInfo[];
  }>());
  return (message: ChatMessage, base: readonly SubagentInfo[] | undefined): readonly SubagentInfo[] | undefined => {
    const runs = runRoster.get(message.id);
    if (!runs) { cache.current.delete(message.id); return base; }
    const cached = cache.current.get(message.id);
    if (cached && cached.base === base && cached.runs === runs && cached.toolCalls === message.toolCalls) return cached.merged;
    // Each Run on the spawn_agent call that started it, its runtime's call id or not.
    const linked = linkRunsToSpawnCalls(runs, message.toolCalls);
    const merged = cached && cached.base === base && cached.runs === runs && sameEntries(cached.merged, base, linked)
      ? cached.merged
      : [...(base ?? []), ...linked];
    cache.current.set(message.id, { base, runs, toolCalls: message.toolCalls, merged });
    return merged;
  };
}

/** Whether `merged` is `base` followed by `linked`, entry for entry: a chunk that changes no link keeps the roster. */
function sameEntries(merged: readonly SubagentInfo[], base: readonly SubagentInfo[] | undefined, linked: readonly SubagentInfo[]): boolean {
  const offset = base?.length ?? 0;
  return merged.length === offset + linked.length && linked.every((entry, i) => merged[offset + i] === entry);
}

interface PaneMessageListProps {
  node: ChatNodeState;
  messageTimes?: PaneCapabilities['messageTimes'];
  usage?: PaneCapabilities['usage'];
  /** 'shown': no turn folds into "Talked with …". */
  threadTurns?: PaneCapabilities['threadTurns'];
  /** How a reply is made is left out (PaneCapabilities `process`). */
  quiet?: boolean;
  /**
   * The first message to mount (TPane's progressiveMount): those above it
   * come in later batches. 0, the default, mounts them all.
   */
  mountFrom?: number;
  /** The first unread message: a collapsed fold holding it marks itself for the pane's landing. */
  unreadFrom?: string;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  mergeSources?: readonly MergeSource[];
  prefs: Prefs;
  contentStyle: React.CSSProperties;
  streaming: boolean;
  onRetryTurn: (userMessageIndex: number) => void;
  onRetryTurnOnModel?: (userMessageIndex: number, modelId: string) => void;
  retryModels?: readonly RetryModelOption[];
  onRunAgain?: (userMessageIndex: number) => void;
  /** Carry on the latest turn its answer marks stopped or ended early (chatStore resumeLastTurn). */
  onContinueTurn?: () => void;
  onContinueFollowUp: (question: string) => void;
  /** Absent: follow-ups offer no Branch. */
  onBranchFollowUp?: (question: string) => void;
  followUpsDisabled?: boolean;
  editingMessageId?: string | null;
  onEditStart?: (messageId: string) => void;
  onEditSave?: (messageIndex: number, newText: string) => void;
  onEditCancel?: () => void;
  /**
   * Map from assistant message id → child branch anchors forked from that
   * message. Built by buildAnchorMap() in TPane and passed down so this
   * component stays pure/testable.
   *
   * Every anchor renders as a BranchAnchorRow turn marker after the anchored
   * message. A branch made from a selection (quotedText) also underlines the
   * quoted passage inside the message (BranchQuoteUnderline).
   */
  anchorsByMessage?: Map<string, ChildAnchor[]>;
  /** Called when the user clicks a child-branch title. */
  onOpenBranch?: (childNodeId: string) => void;
  /** A branch's first message and the parent reply it quoted (branchQuoteOrigin). */
  branchQuote?: { messageId: string; origin: QuoteOrigin } | null;
  /** Called when the user goes back to a sent quote's passage. */
  onOpenQuoteOrigin?: (origin: QuoteOrigin) => void;
  /** Called when user clicks the per-message branch icon. */
  onBranchFromMessage?: (messageId: string) => void;
  /** Lowercased context names for highlighting @mentions in user messages. */
  contextNames?: ReadonlySet<string>;
  /** Called when user clicks a mention chip. */
  onMentionClick?: (name: string, kind: string, nodeId?: string) => void;
  /** Probe backend connectivity for the connection/auth error-tail button. */
  onTestConnection?: () => Promise<RuntimeHealthResult>;
  /** Don't resume on the failed line: the continuation Michi waits to start is withdrawn. */
  onDeclineContinuation?: () => Promise<void>;
  /** A transcript to read only: no retry, edit, branch or follow-up actions. */
  readOnly?: boolean;
  /**
   * The node's last turn was a multi-model plan step and failed
   * (failedPlanStep): its Retry goes through the run's row, which follows
   * only the turns it started, or the tail points to the plan.
   */
  planStep?: MultiModelBranchControls;
}

function InheritedHistoryDivider({ inheritedCount, forkedFromNodeId }: { inheritedCount: number; forkedFromNodeId?: string }) {
  return (
    <div
      className="t-inherited-divider"
      role="separator"
      aria-label={`Inherited history: ${inheritedCount} messages`}
      data-inherited-count={inheritedCount}
      title={forkedFromNodeId
        ? `Copied from ${forkedFromNodeId} when this thread was extracted.`
        : 'Copied from the parent conversation when this thread was extracted.'}
    >
      <span>Inherited history · {inheritedCount} messages</span>
    </div>
  );
}

function MessageTimeDivider({ createdAt }: { createdAt: number }) {
  const time = formatMessageTime(createdAt);
  return (
    <div className="t-message-time" role="separator" aria-label={time}>
      <time dateTime={new Date(createdAt).toISOString()}>{time}</time>
    </div>
  );
}

function PaneMessageListInner({
  node: liveNode,
  messageTimes = 'actions',
  usage = 'shown',
  threadTurns = 'folded',
  quiet = false,
  mountFrom = 0,
  unreadFrom,
  loadingOlder = false,
  onLoadOlder,
  mergeSources,
  prefs,
  contentStyle,
  streaming,
  onRetryTurn,
  onRetryTurnOnModel,
  retryModels,
  onRunAgain,
  onContinueTurn,
  onContinueFollowUp,
  onBranchFollowUp,
  followUpsDisabled = false,
  anchorsByMessage,
  onOpenBranch,
  branchQuote,
  onOpenQuoteOrigin,
  onBranchFromMessage,
  editingMessageId,
  onEditStart,
  onEditSave,
  onEditCancel,
  contextNames,
  onMentionClick,
  onTestConnection,
  onDeclineContinuation,
  readOnly = false,
  planStep,
}: PaneMessageListProps) {
  // A rerun the store announced (Retry, Edit-and-resend). When its trim
  // commits before the resend lands (a /name lookup, the remote or a linked
  // chat's history keeps the send waiting), the list still draws the
  // messages as they were: the rows above keep their spacing and tail state,
  // and from the replaced message on it shows the rows it had, inert.
  const [rerun, setRerun] = React.useState<{
    replacement: RerunReplacement;
    messagesThen: ChatMessage[];
    heldFrom: number;
    held: React.ReactElement[];
    replies: React.ReactNode;
  } | null>(null);
  const heldRerun = rerun
    && !liveNode.messages.some(m => m.id === rerun.replacement.replacedId)
    && !liveNode.messages.some(m => (m.clientKey ?? m.id) === rerun.replacement.userMessageId)
    ? rerun : null;
  // Only while the live list is exactly what the trim left: a message that
  // arrives meanwhile (another window's send) is shown, with the held rows before it.
  const heldMessages = heldRerun && liveNode.messages.length === heldRerun.heldFrom
    && liveNode.messages.at(-1)?.id === heldRerun.messagesThen[heldRerun.heldFrom - 1]?.id
    ? heldRerun.messagesThen : undefined;
  const node = React.useMemo(
    () => (heldMessages ? { ...liveNode, messages: heldMessages } : liveNode),
    [liveNode, heldMessages],
  );
  // PaneMessageList also supports provider-free render/perf unit tests.
  const agentDomain = useOptionalAgentDomain();
  const sourceReference = useSourceReference(node.nodeId);
  const referenceLabel = sourceReference?.label ?? null;
  const referenceMark = React.useMemo(() => <SourceReferenceMark label={referenceLabel} />, [referenceLabel]);
  const nodeWorkflowRuns = useWorkflowPlacementsForNode(node.nodeId);
  const nodeId = node.nodeId;
  // "Open →" shows the run in the Background work drawer. Stable across
  // stream chunks, so memoized workflow cards skip them.
  // Placements are this node's runs, so the node is the run's owner.
  const openWorkflowRun = React.useCallback((identity: AgentResourceIdentity) => {
    openWorkflowRunDrawer(nodeId, workflowRunKey(identity));
  }, [nodeId]);
  const backendConnectionId = backendConnectionIdForWorkspace(node.projectId);
  // The Agent Runs this conversation started, as subagents of the messages
  // whose turns started them: the spawn_agent call shows as the Run's
  // subagent line. Rebuilt per change to the Runs, never per streamed chunk.
  const agentRuns = agentDomain?.state.runs;
  const agentRunEvents = agentDomain?.state.eventsByRun;
  const agentRunInteractions = agentDomain?.state.interactionsByRun;
  const runRoster = React.useMemo(
    () => agentRunRosterByMessage(selectConversationAgentRuns(agentRuns, agentRunEvents, nodeId, backendConnectionId, agentRunInteractions)),
    [agentRuns, agentRunEvents, nodeId, backendConnectionId, agentRunInteractions],
  );
  const rosterWithRuns = useRosterWithRuns(runRoster);
  // Recomputes on every stream chunk (the reducer hands a fresh messages
  // array each chunk); the helper scans backward without copying.
  const tailAssistantId = React.useMemo(() => latestAssistantMessageId(node.messages), [node.messages]);
  const { messages, pendingComments, composerDraft, pendingQueued } = node;
  const replyQuotes = React.useMemo(
    () => replyQuotesByMessage({ messages, pendingComments, composerDraft, pendingQueued }),
    [messages, pendingComments, composerDraft, pendingQueued],
  );
  const quoteOrigins = React.useMemo(
    () => sameChatQuoteOrigins(node.nodeId, messages, replyQuotes),
    [node.nodeId, messages, replyQuotes],
  );
  // The agents at work, waited for or not, as one card under the newest reply that reports any.
  const inlineSubagents = React.useMemo(() => inlineSubagentRoster(node, runRoster), [node, runRoster]);
  // Workflow runs this chat launched, attached to the message whose tool
  // call launched them. A run without a known launcher goes to the last
  // assistant message that existed when it started, so it stays in place
  // as the conversation grows.
  // The Background work drawer applies the same placement (history rule).
  const workflowsByMessage = React.useMemo(() => {
    const byMessage = new Map<string, WorkflowPlacement[]>();
    if (nodeWorkflowRuns.length === 0) return byMessage;
    const messageFor = workflowMessageResolver(node.messages);
    for (const placement of nodeWorkflowRuns) {
      const messageId = messageFor(placement);
      if (!messageId) continue;
      const list = byMessage.get(messageId) ?? [];
      list.push(placement);
      byMessage.set(messageId, list);
    }
    return byMessage;
  }, [nodeWorkflowRuns, node.messages]);
  const [tailAnswerSmoothing, setTailAnswerSmoothing] = React.useState(false);
  const handleTailSmoothingChange = React.useCallback((isSmoothing: boolean) => {
    setTailAnswerSmoothing(isSmoothing);
  }, []);
  const [listMountedAt] = React.useState(() => Date.now());
  // Replies this list watched stream: the diff receipt their turn's end
  // brings grows in, once. One that comes with the history (opened, lazily
  // loaded, remounted by a retry or edit) renders settled.
  const streamedHereRef = React.useRef(new Set<string>());
  // The reply whose turn ended while this list watched it: its follow-ups pop
  // in once (TR-29), whether they show in that commit or once its text has
  // drained. Restored, remounted and re-expanded follow-ups render settled.
  const followUpsArriveForRef = React.useRef<string | null>(null);
  const tailMessage = node.messages[node.messages.length - 1];
  const tailReplyKey = tailMessage?.role === 'assistant' ? tailMessage.clientKey ?? tailMessage.id : null;
  React.useLayoutEffect(() => {
    if (!tailReplyKey) return;
    if (node.status === 'streaming') streamedHereRef.current.add(tailReplyKey);
    // The turn ended and its text drained: its receipt, if any, has mounted.
    else if (!tailAnswerSmoothing && streamedHereRef.current.delete(tailReplyKey)) followUpsArriveForRef.current = tailReplyKey;
  }, [node.status, tailReplyKey, tailAnswerSmoothing]);
  const followUpsArrive = !!tailReplyKey
    && (streamedHereRef.current.has(tailReplyKey) || followUpsArriveForRef.current === tailReplyKey);
  const followUpsArrived = React.useCallback(() => { followUpsArriveForRef.current = null; }, []);
  // A window may leave messages out (the Companion's quiet turns); a hidden
  // last message takes its live activity row and reply space along. Its
  // follow-ups are its own choices: all of them, open, with no toggle.
  const decorations = useMetaChatDecorations();
  const followUpLimit = decorations ? 3 : prefs.followUpCount;
  // Kept across turns: the section unmounts while a turn runs. A toggle ends
  // the pop, so re-expanding never replays it. A phone starts them folded
  // unless Settings says otherwise; changing that, or crossing into or out of
  // the phone layout, starts over from it.
  const phone = usePhoneLayout();
  const followUpsStartCollapsed = !decorations && phone && !prefs.expandFollowUpsOnPhone;
  const [followUpsCollapsed, setFollowUpsCollapsed] = React.useState(followUpsStartCollapsed);
  const [collapsedFrom, setCollapsedFrom] = React.useState(followUpsStartCollapsed);
  if (collapsedFrom !== followUpsStartCollapsed) {
    setCollapsedFrom(followUpsStartCollapsed);
    setFollowUpsCollapsed(followUpsStartCollapsed);
  }
  const toggleFollowUps = React.useCallback(() => {
    followUpsArriveForRef.current = null;
    setFollowUpsCollapsed((value) => !value);
  }, []);
  // Suppress follow-ups while the turn is still running, and after it failed:
  // any left are an earlier reply's. node.status is persisted in the DB and
  // survives hydration, unlike message-level m.streaming which mapMessageRow()
  // resets to false on load.
  const turnStillRunning = node.status === 'streaming';

  const showFollowUps = node.messagesLoaded === false && !node.historyBefore
    ? false
    : turnStillRunning || node.status === 'error'
    ? false
    : shouldShowFollowUps(
        node.followUps.length,
        tailAnswerSmoothing,
        // The runtime boundary only marks received text as complete. Its
        // typewriter backlog must finish before follow-ups appear, including
        // while a hidden metadata tail drains and after the final done event.
        !!node.followUpsGenerating && !node.visibleResponseComplete,
      );

  // A send clears the follow-ups: the section stays, as it last was, while
  // it fades out (120ms) and the new bubble fades in. Any other removal (a
  // loading state replaced, the answer still typing) is immediate, as it
  // always was.
  // Bridge only a skeleton this list showed for this reply. Rows may arrive
  // before done or before its displayed text drains (TR-34).
  const loadingReply = React.useRef<string | null | undefined>(undefined);
  const loading = prefs.enableFollowUps && (followUpsLoading(node) || (
    loadingReply.current === tailReplyKey && node.followUps.length > 0 && !showFollowUps && node.status !== 'error'
  ));
  React.useLayoutEffect(() => {
    loadingReply.current = loading ? tailReplyKey : undefined;
  }, [loading, tailReplyKey]);
  const showSection = loading || (prefs.enableFollowUps && showFollowUps);
  const lastShownRef = React.useRef<ChatNodeState | null>(null);
  React.useLayoutEffect(() => {
    if (showSection) lastShownRef.current = node;
  });
  const [wasShown, setWasShown] = React.useState(showSection);
  const [leavingNode, setLeavingNode] = React.useState<ChatNodeState | null>(null);
  if (wasShown !== showSection) {
    setWasShown(showSection);
    setLeavingNode(!showSection && sentFromHere(lastShownRef.current, node) ? lastShownRef.current : null);
  }
  const followUpsLeft = React.useCallback(() => setLeavingNode(null), []);
  const followUpsNode = showSection ? node : leavingNode;
  const followUpsContentId = React.useId();

  countRender('PaneMessageList', node.nodeId, {
    status: node.status,
    messages: node.messages.length,
    followUps: node.followUps.length,
  });
  const isDark = DARK_PALETTES.has(prefs.terminalPalette);

  // Placeholder state: node has messages in the DB but they haven't loaded yet.
  // Show a subtle loading indicator instead of bare follow-ups.
  const isPlaceholder = node.messagesLoaded === false && node.messages.length === 0 && (node.messageCount ?? 0) > 0;
  // Messages before this cut were copied from the parent chain by extraction.
  const historyOffset = unloadedOlderMessageCount(node);
  const inheritedCount = Math.max(0, Math.min((node.inheritedMessageCount ?? 0) - historyOffset, node.messages.length));

  const steers = React.useMemo(() => steerLayout(node.messages), [node.messages]);
  const runPositions = React.useMemo(
    () => messageRunPositions(node.messages, inheritedCount > 0 ? inheritedCount : undefined),
    [node.messages, inheritedCount],
  );
  // The meta line that counts the inline roster once all are Done: its
  // message's own, or its run's last part when later replies continue it.
  const rosterMetaId = React.useMemo(() => {
    if (!inlineSubagents) return undefined;
    let at = node.messages.findIndex((message) => message.id === inlineSubagents.messageId);
    while (at >= 0 && runPositions[at]?.runContinues) {
      at += 1;
      while (at < node.messages.length && isCarryOnInput(node.messages[at])) at += 1;
    }
    return at >= 0 ? node.messages[at]?.id : undefined;
  }, [inlineSubagents, node.messages, runPositions]);

  // When each throttled try behind the failed line went out (its Details shows them).
  const tailTrail = React.useMemo(() => {
    if (node.status !== 'error') return undefined;
    const last = node.messages.findLastIndex((message) => message.role === 'user');
    return last >= 0 && node.messages[last].autoContinue?.reason === 'throttled' ? throttleTrail(node.messages, last) : undefined;
  }, [node.messages, node.status]);

  // The failed plan step's turn: its user message and what follows it.
  const failedStepFrom = planStep && !readOnly ? node.messages.findLastIndex((message) => message.role === 'user') : -1;

  // A pending question or permission holds the step for the person (UX-AG-03).
  const awaitingApproval = isAwaitingUserInput(node) ? AWAITING_CURRENT_STEP
    : node.pendingPermission ? node.pendingPermission.toolCallId ?? AWAITING_CURRENT_STEP : null;
  const userInputCtx = React.useMemo(
    () => ({ userInput: node.pendingUserInput, nodeId: node.nodeId }),
    [node.pendingUserInput, node.nodeId],
  );
  // What the pane's header shows above the list (a Bot task's goal) is not drawn again in it.
  const inHeader = React.useContext(TranscriptHeaderMessageContext);
  const windowHides = decorations?.hideMessage;
  const hideMessage = React.useMemo<typeof windowHides>(() => (!inHeader ? windowHides
    : (message, index, all) => inHeader(message) || !!windowHides?.(message, index, all)), [inHeader, windowHides]);
  // Finished turns whose calls came without their bodies: read when on screen.
  const listRef = React.useRef<HTMLDivElement>(null);
  const deferredSignature = React.useMemo(() => node.messages
    .filter((message) => message.role === 'assistant' && message.toolCalls.some((tool) => tool.deferred))
    .map((message) => message.id).join('\n'), [node.messages]);
  useDeferredToolPrefetch(listRef, node.nodeId, deferredSignature);
  useRunHoverMark(listRef);
  const rerunKeysRef = React.useRef(new Map<string, string>());
  const replacement = rerun?.replacement;
  const landedAt = replacement ? node.messages.findIndex(m => (m.clientKey ?? m.id) === replacement.userMessageId) : -1;
  const reduceMotion = useReducedMotion(prefs.reduceMotion);
  const leaving = landedAt >= 0 && !reduceMotion ? rerun?.replies : null;
  const leavingDone = React.useCallback(() => setRerun(current => current === rerun ? null : current), [rerun]);
  React.useLayoutEffect(() => {
    if (!replacement) return;
    const abandon = () => {
      rerunKeysRef.current.delete(replacement.userMessageId);
      setRerun(current => current?.replacement === replacement ? null : current);
    };
    if (replacement.signal.aborted) abandon();
    else replacement.signal.addEventListener('abort', abandon);
    return () => replacement.signal.removeEventListener('abort', abandon);
  }, [replacement]);
  const collabFolds = React.useMemo(
    () => (threadTurns === 'shown' ? new Map<number, CollabFold>() : planCollabFolds(node.messages, node.status === 'streaming', inHeader)),
    [node.messages, node.status, inHeader, threadTurns],
  );
  const tailHidden = !!hideMessage && !!tailMessage && hideMessage(tailMessage, node.messages.length - 1, node.messages);
  // The follow-ups' heading is the toggle at the end of the answer's meta
  // line, when the answer above them shows that line (finished, drained, not
  // left out); otherwise the section keeps its own heading line. While they
  // load, the line is still to come: the section draws none. A leaving
  // section keeps what it had. A last turn folded into a collaboration line
  // hides its meta line, unless a reply it sent the user carries it: then the
  // heading line goes between the fold and the rows (owner 2026-12-23).
  const tailFolded = [...collabFolds.values()].some((fold) => fold.end === node.messages.length
    && !fold.told.some((told) => told.messageIndex === fold.end - 1));
  const tailShowsMeta = tailMessage?.role === 'assistant' && !tailHidden && !tailFolded && !tailMessage.streaming
    && node.status !== 'streaming' && !tailAnswerSmoothing;
  const followUpsHeadingNow: FollowUpsHeading = tailFolded ? 'fold'
    : (loading ? tailMessage?.role === 'assistant' && !tailHidden : tailShowsMeta) ? 'meta' : 'own';
  const lastHeadingRef = React.useRef(followUpsHeadingNow);
  React.useLayoutEffect(() => {
    if (showSection) lastHeadingRef.current = followUpsHeadingNow;
  });
  const followUpsHeading = showSection ? followUpsHeadingNow : lastHeadingRef.current;
  const shownFollowUps = Math.min(node.followUps.length, followUpLimit);
  const followUpsToggle = React.useMemo<FollowUpsToggle | undefined>(
    () => (showSection && tailShowsMeta && shownFollowUps > 0
      ? { count: shownFollowUps, collapsed: followUpsCollapsed, contentId: followUpsContentId, onToggle: toggleFollowUps }
      : undefined),
    [showSection, tailShowsMeta, shownFollowUps, followUpsCollapsed, followUpsContentId, toggleFollowUps],
  );
  // The one card of agents and commands at work stands under the roster's
  // reply. A reply folded into a collaboration line would hide it, so it
  // stands at the end then; one a window leaves out keeps its agents out too.
  const rosterAt = rosterMetaId && !quiet ? node.messages.findIndex((message) => message.id === rosterMetaId) : -1;
  const rosterPlace = rosterAt < 0 || hideMessage?.(node.messages[rosterAt], rosterAt, node.messages) ? null
    : [...collabFolds.values()].some((fold) => rosterAt >= fold.start && rosterAt < fold.end) ? 'tail' : 'reply';
  const inlineAgents = inlineSubagents?.subagents;
  const cardAgents = rosterPlace ? inlineAgents : undefined;
  // The tail chrome below takes only the fields it shows, so chunk commits skip it.
  // Where the process is left out, the reply's own dots say it is there until it says something.
  const activity = quiet && tailMessage?.role === 'assistant' ? null : deriveStreamActivity(node, {
    showThoughts: prefs.showThoughts,
    stepsFrom: prefs.enableSteps ? steers.byReply.get(tailMessage?.id ?? '')?.at(-1)?.at ?? 0 : undefined,
    cardAgents,
  });

  // A steered message that a reply shows inside renders there, through
  // SteerSlotContext, and is left out of the list (steerPlacement), as
  // Michi's carry-on prompts and the empty parts they carried on are
  // (isLeftOutOfList).
  const leftOut = (m: ChatMessage, i: number) => isLeftOutOfList(m, steers, runPositions[i]);
  const nextShownRole = (i: number) => {
    for (let k = i + 1; k < node.messages.length; k++) {
      if (!leftOut(node.messages[k], k)) return node.messages[k].role;
    }
    return undefined;
  };
  const renderRow = (m: ChatMessage, i: number, nextRole = nextShownRole(i), phase: 'live' | 'held' | 'leaving' = 'live', time?: number) => {
    const ghost = phase === 'leaving';
    const held = phase === 'held';
    const isUser = m.role === 'user';
    // Replies with no user message between them read as one message:
    // the meta line (actions and the run's usage) shows on its last
    // part, and copy takes the whole run.
    const run = runPositions[i];
    const endsRun = run.continuesRun && !run.runContinues;
    const runParts = endsRun ? node.messages.slice(run.start, i + 1) : null;
    const isErrorTail =
      !isUser &&
      i === node.messages.length - 1 &&
      node.status === 'error';
    let userIdx = i;
    while (userIdx >= 0 && node.messages[userIdx].role !== 'user') userIdx--;
    // Michi's continuation prompts are not drawn: where the run had written
    // nothing before the last one (throttled tries, say), Retry sends the
    // person's own message again instead of Michi's prompt.
    const opener = run.start - 1;
    const retryIdx = !!node.messages[userIdx]?.autoContinue && opener >= 0 && opener < userIdx
      && node.messages[opener].role === 'user' && !isCarryOnInput(node.messages[opener])
      && node.messages.slice(run.start, userIdx).every((part) => part.role === 'user' || isEmptyReply(part)) ? opener : userIdx;
    const retryable = !readOnly && !streaming && !!node.messages[retryIdx]?.text;
    // Where Michi carried the reply on after it had written something, a
    // line between the parts says why (ContinuationJoint).
    const carriedFrom = !isUser && run.continuesRun ? node.messages[i - 1]?.autoContinue : undefined;
    const joint = carriedFrom && node.messages.slice(run.start, i - 1).some((part) => part.role === 'assistant' && !isEmptyReply(part))
      ? carriedFrom : undefined;
    const isStreamingTail =
      !isUser &&
      i === node.messages.length - 1 &&
      node.status === 'streaming';
    // The latest answer, finished: its meta line stays shown on touch and in
    // the phone layout (index.css, [data-msg-actions='pinned']). A failed one
    // has the error row's own actions instead; a streaming one has none yet.
    const isLatestAnswer = !isUser && i === node.messages.length - 1 && !isStreamingTail && !isErrorTail;

    // Collect branch anchors for this message. They are passed into
    // MessageBlock and rendered between the message body and the
    // MessageActions row, so the marker sits closer to the message
    // content than the action chrome; quoted passages are underlined in
    // the body. The array comes from the anchor map, stable across chunks.
    const anchorsForMsg = anchorsByMessage?.get(m.id) ?? [];

    const editingIdx = editingMessageId
      ? node.messages.findIndex((msg) => msg.id === editingMessageId)
      : -1;
    const isDownstream = editingIdx >= 0 && i > editingIdx;
    // The durable roster lives on the message that spawned the agents.
    // Messages saved before rosters were persisted fall back to the live
    // node roster, which only ever belongs to the tail turn.
    const ownRoster = messageSubagentRoster(node, m, tailAssistantId);
    const roster = isUser ? ownRoster : rosterWithRuns(m, ownRoster);
    // A resend keeps the row of the message it replaced, from the commit it lands in.
    const ownKey = m.clientKey ?? m.id;
    const rowKey = rerunKeysRef.current.get(ownKey) ?? ownKey;
    const fresh = isFreshMessage(m.arrivedAt ?? m.createdAt, listMountedAt);
    const inFailedStep = failedStepFrom >= 0 && i >= failedStepFrom;
    // The meta line's time is when the reply ended: this part's own start and
    // duration, not the run's summed duration. Older replies have no duration.
    const ownDuration = isUser ? undefined : replyUsageInfo(node, i)?.durationMs;

    return (
      // clientKey survives realign-assistant-id, so the rename does not
      // remount the row (and replay its entrance or drop its state).
      <React.Fragment key={rowKey}>
        {i === inheritedCount && inheritedCount > 0 && (
          <InheritedHistoryDivider inheritedCount={inheritedCount} forkedFromNodeId={node.forkedFromNodeId} />
        )}
        {time !== undefined && <MessageTimeDivider createdAt={time} />}
        {isUser && m.handoffReceipt && <HandoffReceipt receipt={m.handoffReceipt} />}
        <div
          data-msg-id={ghost ? undefined : m.id}
          data-role={m.role}
          // Spacing before the next turn and the user action row's
          // placement depend on what follows (index.css).
          data-next-role={nextRole}
          data-streaming-tail={isStreamingTail ? 'true' : undefined}
          data-source-referenced={sourceReference?.messageId === m.id ? 'true' : undefined}
          data-run-part={run.runContinues ? 'true' : undefined}
          data-run-end={endsRun ? 'true' : undefined}
          data-followups={i === node.messages.length - 1 && followUpsNode && !readOnly && followUpsHeading === 'meta' ? 'meta' : undefined}
          data-deferred-tools={!isUser && m.toolCalls.some((tool) => tool.deferred) ? 'true' : undefined}
          className="terminal-message-frame"
          inert={held || undefined}
          aria-hidden={held || undefined}
          style={isDownstream ? DIMMED_FRAME_STYLE : FRAME_STYLE}
        >
          {joint && <ContinuationJoint source={joint} />}
          <DeferredToolCallsScope nodeId={node.nodeId} messageId={m.id}>
          <MessageBlock
            m={m}
            messageTimes={messageTimes}
            fresh={!ghost && fresh}
            highlight={sourceReference?.messageId === m.id ? referenceMark : undefined}
            workspaceId={node.projectId}
            nodeId={node.nodeId}
            backendConnectionId={backendConnectionId}
            index={i}
            taintNote={isUser ? turnTaintNoteAt(node.messages, i) : null}
            isDark={isDark}
            editing={m.id === editingMessageId}
            // The meta line, like the follow-ups, waits for the typewriter to drain.
            hideActions={isStreamingTail || (m.id === tailAssistantId && tailAnswerSmoothing)}
            pinned={isLatestAnswer}
            continuesRun={run.continuesRun}
            runContinues={run.runContinues}
            actionsAtRest={m.role !== 'user' && i === node.messages.length - 1}
            followUpsToggle={i === node.messages.length - 1 ? followUpsToggle : undefined}
            // Agents no delegation chip claims (Crew runs, background
            // completions, legacy rosters): one card, at the end of the
            // newest run that lists one. Once all are Done the meta line
            // counts them instead.
            rosterSubagents={!quiet && rosterMetaId === m.id ? inlineAgents : undefined}
            rosterCard={rosterPlace === 'reply'}
            finishedAt={ownDuration !== undefined && m.createdAt ? m.createdAt + ownDuration : undefined}
            changesReceipt={!isUser && node.status !== 'streaming' && !tailAnswerSmoothing && i === node.messages.length - 1}
            changesReceiptEnters={streamedHereRef.current.has(rowKey)}
            hidePendingIndicator={isStreamingTail && activity !== null}
            onEditSave={m.id === editingMessageId ? (newText) => onEditSave?.(i, newText) : undefined}
            onEditCancel={m.id === editingMessageId ? onEditCancel : undefined}
            turnRunning={isUser && streaming}
            copyText={() => (runParts
              ? runParts.filter((part) => part.role === 'assistant').map(visibleMessageText).filter(Boolean).join('\n\n')
              : visibleMessageText(m))}
            onRetry={retryable ? inFailedStep ? planStep?.retry : () => onRetryTurn(retryIdx) : undefined}
            retryModels={isErrorTail ? retryModels : undefined}
            onRetryOnModel={retryable && isErrorTail && !inFailedStep && onRetryTurnOnModel
              ? (modelId) => onRetryTurnOnModel(retryIdx, modelId) : undefined}
            hasLaterMessages={node.messages.slice(i + 1).some((message, k) => message.role === 'user' && !leftOut(message, i + 1 + k))}
            onEdit={
              !readOnly && isUser && !streaming && !editingMessageId
                ? () => onEditStart?.(m.id)
                : undefined
            }
            onBranch={
              !readOnly && !streaming && onBranchFromMessage
                ? () => onBranchFromMessage(m.id)
                : undefined
            }
            isErrorTail={isErrorTail}
            errorMessage={isErrorTail ? node.error : undefined}
            errorKind={isErrorTail ? node.errorKind : undefined}
            errorRecovery={isErrorTail ? node.errorRecovery : undefined}
            onRunAgain={!readOnly && isErrorTail && onRunAgain && !streaming && !inFailedStep ? () => {
              const userIdx = node.messages.slice(0, i).findLastIndex((msg) => msg.role === 'user');
              if (userIdx >= 0) onRunAgain(userIdx);
            } : undefined}
            onContinue={!readOnly && isLatestAnswer && m.turnEnd && !inFailedStep ? onContinueTurn : undefined}
            onTestConnection={isErrorTail ? onTestConnection : undefined}
            errorPlan={isErrorTail ? node.errorPlan : undefined}
            errorSource={isErrorTail ? node.messages[userIdx]?.autoContinue : undefined}
            errorTrail={isErrorTail ? tailTrail : undefined}
            errorFailedAt={isErrorTail ? node.errorCompletedAt : undefined}
            onDeclineContinuation={!readOnly && isErrorTail ? onDeclineContinuation : undefined}
            planStep={isErrorTail && inFailedStep ? planStep : undefined}
            freshContext={isUser && m.threadMessage?.plan ? node.freshContext : undefined}
            showThoughts={prefs.showThoughts}
            showSteps={prefs.enableSteps}
            density={messageDensity(prefs.sidebarDensity)}
            usageInfo={endsRun
              ? mergeRunUsage(runParts!.map((_, k) => replyUsageInfo(node, run.start + k, usage === 'hidden')))
              : replyUsageInfo(node, i, usage === 'hidden')}
            retries={endsRun && !isErrorTail ? throttledRetriesIn(node.messages, run.start, i) : 0}
            subagents={quiet ? undefined : roster}
            runtimeId={node.runtimeId}
            quoteAnchors={anchorsForMsg.some((a) => a.quotedText) ? anchorsForMsg : undefined}
            replyQuotes={isUser ? undefined : replyQuotes.get(m.id)}
            quoteOrigin={!isUser ? undefined : branchQuote?.messageId === m.id ? branchQuote.origin : quoteOrigins.get(m.id)}
            onOpenQuoteOrigin={isUser ? onOpenQuoteOrigin : undefined}
            turnAnchors={anchorsForMsg.length > 0 ? anchorsForMsg : undefined}
            workflowRuns={isUser || quiet ? undefined : workflowsByMessage.get(m.id)}
            onOpenWorkflowRun={openWorkflowRun}
            onOpenBranch={onOpenBranch}
            contextNames={contextNames}
            onMentionClick={onMentionClick}
            steers={isUser ? undefined : steers.byReply.get(m.id)}
            onVisibleSmoothingChange={
              !ghost && !isUser && m.id === tailAssistantId ? handleTailSmoothingChange : undefined
            }
            readOnly={readOnly}
          />
          </DeferredToolCallsScope>
          {/* The reply a rerun replaced, over the new one while it fades out: inert from the first frame (MO-09). */}
          {phase === 'live' && leaving && i === landedAt + 1 && !isUser && (
            <motion.div
              className="terminal-message-leaving"
              initial={LEAVING_FROM}
              animate={LEAVING_TO}
              transition={LEAVING_TRANSITION}
              onAnimationComplete={leavingDone}
              aria-hidden
              inert
              style={LEAVING_STYLE}
            >
              {leaving}
            </motion.div>
          )}
        </div>
      </React.Fragment>
    );
  };
  const renderSteer = (id: string, phase: 'live' | 'leaving' = 'live') => {
    const i = steers.inline.get(id);
    const m = i === undefined ? undefined : node.messages[i];
    return m && i !== undefined && !hideMessage?.(m, i, node.messages) ? renderRow(m, i, 'assistant', phase) : null;
  };

  // Rows and collaboration folds in display order; a row before a fold
  // keeps an answer's spacing, as a fold reads as a line in the flow.
  type Entry = ({ kind: 'row'; m: ChatMessage; i: number } | { kind: 'fold'; i: number; fold: CollabFold }) & { time?: number };
  const shown = (m: ChatMessage, i: number) => !(i < mountFrom || hideMessage?.(m, i, node.messages) || leftOut(m, i));
  const entries: Entry[] = [];
  for (let i = 0; i < node.messages.length; i++) {
    const fold = collabFolds.get(i);
    if (!fold) {
      if (shown(node.messages[i], i)) entries.push({ kind: 'row', m: node.messages[i], i });
      continue;
    }
    entries.push({ kind: 'fold', fold, i });
    fold.told.forEach((told, n) => {
      entries.push({ kind: 'row', m: toldMessage(node.messages[told.messageIndex], told.text, n), i: told.messageIndex });
    });
    i = fold.end - 1;
  }
  // Calculate in the full display order, before slicing for a held/leaving
  // rerun. Inner fold rows and inline steers never receive a time divider.
  if (messageTimes === 'between') {
    let previous: ChatMessage | undefined;
    for (const entry of entries) {
      if (entry.kind === 'row') {
        if ((!previous || !runPositions[entry.i].continuesRun)
          && shouldShowMessageTime(entry.m.createdAt, previous?.createdAt)) entry.time = entry.m.createdAt;
        previous = entry.m;
      } else {
        const folded = node.messages.slice(entry.fold.start, entry.fold.end).filter((m, offset) => shown(m, entry.fold.start + offset));
        const first = folded[0];
        if (first && shouldShowMessageTime(first.createdAt, previous?.createdAt)) entry.time = first.createdAt;
        previous = folded.at(-1) ?? previous;
      }
    }
  }
  const renderEntries = (selected = entries, phase: 'live' | 'held' | 'leaving' = 'live') => {
    return selected.map((entry, e) => {
      const beforeFold = selected[e + 1]?.kind === 'fold';
      if (entry.kind === 'row') return renderRow(entry.m, entry.i, beforeFold ? 'assistant' : undefined, phase, entry.time);
      const { fold } = entry;
      const inner: React.ReactNode[] = [];
      for (let k = fold.start; k < fold.end; k++) {
        if (shown(node.messages[k], k)) inner.push(renderRow(node.messages[k], k, k === fold.end - 1 ? 'assistant' : undefined, phase));
      }
      const words = collabFoldWords(fold);
      const folded = node.messages.slice(fold.start, fold.end);
      const lastStart = folded.findLast((msg) => msg.role === 'user');
      return (
        <React.Fragment key={`collab-${node.messages[fold.start].id}`}>
          {entry.time !== undefined && <MessageTimeDivider createdAt={entry.time} />}
          <LineCollabFold lead={words.lead} rest={words.rest} inert={phase === 'held'}
            at={fold.live ? undefined : clockTime(lastStart?.createdAt)} live={fold.live} find={(query) => folded.some(query.message)}
            unreadFrom={folded.some(message => message.id === unreadFrom) ? unreadFrom : undefined}
            beforeFollowUps={fold.end === node.messages.length && !!followUpsNode && !readOnly && followUpsHeading === 'fold'}>
            {inner}
          </LineCollabFold>
        </React.Fragment>
      );
    });
  };
  const captureRerun = React.useEffectEvent((announced: RerunReplacement) => {
    if (announced.nodeId !== nodeId) return;
    const at = node.messages.findIndex(m => m.id === announced.replacedId);
    if (at < 0) return;
    const oldEntries = entries.filter(entry => entry.i >= at);
    const held = renderEntries(oldEntries, 'held');
    // Resolve the key in this mounted list. A previous retry may already own
    // the original row even after the server realigned its optimistic id.
    const keys = rerunKeysRef.current;
    keys.set(announced.userMessageId, keys.get(announced.rowKey) ?? announced.rowKey);
    const downstream = reduceMotion ? [] : renderEntries(oldEntries.filter(entry => entry.i > at), 'leaving');
    setRerun({ replacement: announced, messagesThen: node.messages, heldFrom: at, held, replies: downstream.length ? (
      <NodeUserInputContext.Provider value={userInputCtx}>
        <AwaitingApprovalContext.Provider value={awaitingApproval}>
          <SteerSlotContext.Provider value={id => renderSteer(id, 'leaving')}>{downstream}</SteerSlotContext.Provider>
        </AwaitingApprovalContext.Provider>
      </NodeUserInputContext.Provider>
    ) : null });
  });
  React.useLayoutEffect(() => onRerun(announced => captureRerun(announced)), []);
  const hasLeavingRow = !!leaving && entries.some(entry => entry.kind === 'row' && entry.i === landedAt + 1 && entry.m.role === 'assistant');
  React.useLayoutEffect(() => {
    if (landedAt >= 0 && !hasLeavingRow) leavingDone();
  }, [landedAt, hasLeavingRow, leavingDone]);
  const rows = renderEntries();
  if (heldRerun) {
    const first = entries.findIndex(entry => entry.i >= heldRerun.heldFrom);
    const from = first < 0 ? rows.length : first;
    // Drawn from the messages as they were, the rows from the replaced one on
    // are the held ones; otherwise they go before what arrived since.
    rows.splice(from, heldMessages ? rows.length - from : 0, ...heldRerun.held);
  }

  return (
    <NodeUserInputContext.Provider value={userInputCtx}>
    <AwaitingApprovalContext.Provider value={awaitingApproval}>
    <BackgroundWorkNodeContext.Provider value={nodeId}>
    {/* An agent on the thread's backend wrote its michi:// links in that backend's ids. */}
    <MichiLinkConnectionContext.Provider value={backendConnectionId}>
    <SteerSlotContext.Provider value={renderSteer}>
    <div style={contentStyle} ref={listRef}>
      {/* Older pages load as the reader nears them, or on their own when the
          thread is too short to scroll; the button is for when neither ran,
          as after a failed read. */}
      {node.historyBefore && onLoadOlder && mountFrom === 0 && (loadingOlder ? (
        <div role="status" className="t-older-loading mb-4 flex w-full items-center justify-center gap-2 border border-transparent px-3 py-2 text-sm text-fg-subtle">
          <SpinnerIcon className="motion-safe:animate-spin" aria-hidden="true" />
          Loading older messages…
        </div>
      ) : (
        <button type="button" onClick={() => onLoadOlder()}
          className="mb-4 w-full rounded border border-line px-3 py-2 text-sm text-fg-subtle hover:bg-surface">
          Load older messages
        </button>
      ))}
      {mergeSources && <MergeSourcesLine sources={mergeSources} onMentionClick={onMentionClick} />}
      {!node.historyBefore && !isPlaceholder && mountFrom === 0 && decorations?.leading}

      {isPlaceholder && (
        <MessagesLoadingPlaceholder key={node.nodeId} nodeId={node.nodeId} connectionId={backendConnectionId}
          reduceMotion={prefs.reduceMotion} />
      )}
      <AtWorkAgents nodeId={nodeId} roster={cardAgents}>{rows}</AtWorkAgents>

      {inheritedCount > 0 && inheritedCount === node.messages.length && (
        <InheritedHistoryDivider inheritedCount={inheritedCount} forkedFromNodeId={node.forkedFromNodeId} />
      )}

      {/* A fold still replying spins on its own line. */}
      {!tailHidden && ![...collabFolds.values()].some((fold) => fold.live) && (
        <StreamActivityIndicator
          mode={activity?.mode}
          label={activity?.label}
          detail={activity?.detail}
          waiting={activity?.waiting}
          quiet={quiet}
          streamingStartedAt={node.streamingStartedAt}
          live={node.status === 'streaming' && !node.visibleResponseComplete}
        />
      )}
      {node.kind === 'chat' && !tailHidden && !quiet && (
        <AtWorkCard nodeId={nodeId} workspaceId={node.projectId} agents={rosterPlace === 'tail' ? inlineAgents : undefined}
          tail={{ streaming: node.status === 'streaming', elsewhere: rosterPlace === 'reply' ? inlineAgents : undefined }} />
      )}
      <McpServerError error={node.mcpServerError} />
      <RuntimeWarningBanner nodeId={nodeId} />
      {followUpsNode && !readOnly && (
        <FollowUpsSection
          followUps={followUpsNode.followUps}
          status={followUpsNode.status}
          visibleResponseComplete={followUpsNode.visibleResponseComplete}
          loading={loading}
          reduced={reduceMotion}
          leaving={!showSection}
          onLeft={followUpsLeft}
          // Rows show only once the turn ended: set while it runs, the flag
          // would only re-render the memoized section on a streamed chunk.
          arriving={showSection && !turnStillRunning && followUpsArrive}
          onArrived={followUpsArrived}
          collapsed={followUpsCollapsed}
          onToggleCollapsed={toggleFollowUps}
          contentId={followUpsContentId}
          heading={followUpsHeading}
          limit={followUpLimit}
          onContinueFollowUp={onContinueFollowUp}
          onBranchFollowUp={onBranchFollowUp}
          disabled={followUpsDisabled}
        />
      )}
    </div>
    </SteerSlotContext.Provider>
    </MichiLinkConnectionContext.Provider>
    </BackgroundWorkNodeContext.Provider>
    </AwaitingApprovalContext.Provider>
    </NodeUserInputContext.Provider>
  );
}

/**
 * Whether the list shows the same for both states of its node. The draft is
 * on the node, so each key typed makes a new one; the list reads only the
 * draft's quote (replyQuotesByMessage), not its words.
 */
function sameNodeToList(prev: ChatNodeState, next: ChatNodeState): boolean {
  if (prev === next) return true;
  const was = prev.composerDraft;
  const is = next.composerDraft;
  if (was?.quotedText !== is?.quotedText || was?.quoteSource !== is?.quoteSource) return false;
  const fields = new Set([...Object.keys(prev), ...Object.keys(next)] as Array<keyof ChatNodeState>);
  fields.delete('composerDraft');
  return [...fields].every((field) => prev[field] === next[field]);
}

export const PaneMessageList = React.memo(PaneMessageListInner, (prev, next) =>
  sameNodeToList(prev.node, next.node) &&
  (prev.messageTimes ?? 'actions') === (next.messageTimes ?? 'actions') &&
  prev.usage === next.usage &&
  prev.threadTurns === next.threadTurns &&
  prev.unreadFrom === next.unreadFrom &&
  (prev.mountFrom ?? 0) === (next.mountFrom ?? 0) &&
  (prev.loadingOlder ?? false) === (next.loadingOlder ?? false) &&
  prev.mergeSources === next.mergeSources &&
  prev.prefs === next.prefs &&
  prev.quiet === next.quiet &&
  prev.contentStyle === next.contentStyle &&
  prev.streaming === next.streaming &&
  prev.onRetryTurn === next.onRetryTurn &&
  prev.onRetryTurnOnModel === next.onRetryTurnOnModel &&
  prev.retryModels === next.retryModels &&
  prev.onContinueTurn === next.onContinueTurn &&
  prev.onContinueFollowUp === next.onContinueFollowUp &&
  prev.onBranchFollowUp === next.onBranchFollowUp &&
  (prev.followUpsDisabled ?? false) === (next.followUpsDisabled ?? false) &&
  (prev.readOnly ?? false) === (next.readOnly ?? false) &&
  prev.anchorsByMessage === next.anchorsByMessage &&
  prev.onOpenBranch === next.onOpenBranch &&
  prev.branchQuote === next.branchQuote &&
  prev.onOpenQuoteOrigin === next.onOpenQuoteOrigin &&
  prev.onBranchFromMessage === next.onBranchFromMessage &&
  prev.contextNames === next.contextNames &&
  prev.onMentionClick === next.onMentionClick &&
  prev.editingMessageId === next.editingMessageId &&
  prev.onEditStart === next.onEditStart &&
  prev.onEditSave === next.onEditSave &&
  prev.onEditCancel === next.onEditCancel &&
  prev.onTestConnection === next.onTestConnection &&
  prev.onDeclineContinuation === next.onDeclineContinuation &&
  prev.planStep === next.planStep,
);

PaneMessageList.displayName = 'PaneMessageList';

interface LatestWarning {
  warning: RuntimeWarning;
  /** The message that carries it, else the turn it came in. */
  ownerId: string;
}

/**
 * Claude's API retries, which history still holds as warnings: the CLI
 * retried each one itself, so none was a failure. New retries arrive as
 * activity (retry_start) and are never stored.
 */
const isStoredRetry = (warning: RuntimeWarning) => warning.source === 'anthropic-api';

/** The node's newest runtime warning, from a message or else the node. */
function latestWarning(node: ChatNodeState | undefined): LatestWarning | null {
  if (!node) return null;
  const last = node.messages.at(-1);
  const latest = last?.warnings?.findLast(w => !isStoredRetry(w));
  if (last && latest) return { warning: latest, ownerId: last.id };

  const live = node.warning;
  if (live?.code === 'model_fallback' && node.status === 'streaming') {
    // The reducer keeps the node copy across turns. Stamped warnings name their
    // turn, and an unstamped warning shares its object with the owning message.
    const current = 'turnId' in live && typeof live.turnId === 'string'
      ? live.turnId === node.activeTurnId
      : !node.messages.some(message => message.warnings?.includes(live));
    if (current && !isStoredRetry(live)) return { warning: live, ownerId: node.activeTurnId ?? '' };
  }
  for (let i = node.messages.length - 2; i >= 0; i--) {
    const message = node.messages[i];
    const warning = message.warnings?.findLast(w => !isStoredRetry(w) && w.code !== 'model_fallback');
    if (warning) return { warning, ownerId: message.id };
  }
  return live && !isStoredRetry(live) && live.code !== 'model_fallback'
    ? { warning: live, ownerId: node.activeTurnId ?? '' } : null;
}

const sameWarning = (a: LatestWarning | null, b: LatestWarning | null) =>
  a === b || (!!a && !!b && a.warning === b.warning && a.ownerId === b.ownerId);

/**
 * Reads the warning on the structure channel: the 'warning' action is not
 * HIGH_FREQ, so streamed chunks neither re-render the banner nor re-scan the
 * messages.
 */
function RuntimeWarningBannerInner({ nodeId }: { nodeId: string }) {
  const select = React.useCallback((nodes: Record<string, ChatNodeState>) => latestWarning(nodes[nodeId]), [nodeId]);
  const latest = useOptionalStructuralSelector(select, sameWarning);
  const [dismissedKey, setDismissedKey] = React.useState<string>();
  const warning = latest?.warning;
  const key = latest ? `${latest.ownerId}:${latest.warning.source}:${latest.warning.category}:${latest.warning.message}` : undefined;
  const arrival = useBannerArrival(!!warning && key !== dismissedKey);
  if (!warning || key === dismissedKey) return null;
  const label = warning.source === 'mcp' ? `MCP server "${warning.serverName ?? 'unknown'}"` : warning.source;
  return <div role="status" data-banner-arrival={arrival} className="t-pre-block" style={{ margin: '8px 0', display: 'flex', gap: 8 }}>
    <span style={{ flex: 1, overflowWrap: 'anywhere' }}>{label}: {warning.message}</span>
    <button type="button" aria-label="Dismiss warning" onClick={() => setDismissedKey(key)}><CloseIcon size="sm" /></button>
  </div>;
}

function McpServerErrorInner({ error }: { error: ChatNodeState['mcpServerError'] }) {
  const [dismissed, setDismissed] = React.useState(false);

  // Reset local dismiss when the error identity changes (new failure on same node).
  const errorKey = error ? `${error.serverName}::${error.error}` : null;
  React.useEffect(() => { setDismissed(false); }, [errorKey]);

  const arrival = useBannerArrival(!!error && !dismissed);
  if (!error || dismissed) return null;

  return (
    <div
      role="alert"
      data-banner-arrival={arrival}
      style={{
        margin: '8px 0',
        padding: '6px 10px',
        fontSize: 'var(--fs-sm)',
        color: 'var(--term-danger-text)',
        border: '1px solid var(--term-danger)',
        borderRadius: 'var(--ui-radius)',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      }}
    >
      <WarningIcon size="sm" style={{ flexShrink: 0 }} />
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        MCP server &quot;{error.serverName}&quot; failed: {error.error}
      </span>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => setDismissed(true)}
        style={{
          cursor: 'pointer',
          color: 'var(--term-danger)',
          background: 'none',
          border: 'none',
          padding: '0 4px',
          font: 'inherit',
          fontSize: 'var(--fs-lg)',
          lineHeight: 1,
          opacity: 0.7,
          flexShrink: 0,
          display: 'inline-flex',
        }}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

type FollowUpFields = Pick<ChatNodeState, 'followUps' | 'status' | 'visibleResponseComplete' | 'followUpsGenerating'>;

function followUpsLoading(node: FollowUpFields): boolean {
  return node.status === 'streaming' && !!node.followUpsGenerating && node.followUps.length === 0;
}

function lastUserKey(node: ChatNodeState): string | undefined {
  const message = node.messages.findLast((m) => m.role === 'user');
  return message ? message.clientKey ?? message.id : undefined;
}

/**
 * The follow-ups the section last showed went because a message was just
 * sent (user-send clears them and starts the turn under a new user
 * message). A loading state, a turn without a new message, or follow-ups
 * that ran out are not sends.
 */
function sentFromHere(shown: ChatNodeState | null, node: ChatNodeState): boolean {
  if (!shown || shown.followUps.length === 0) return false;
  if (node.status !== 'streaming' || node.followUps.length > 0 || node.followUpsGenerating) return false;
  const sent = node.messages.findLast((m) => m.role === 'user');
  return !!sent && isFresh(sent.createdAt) && lastUserKey(node) !== lastUserKey(shown);
}

function FollowUpsSectionInner({
  followUps,
  status,
  visibleResponseComplete,
  loading,
  reduced,
  leaving,
  onLeft,
  arriving,
  onArrived,
  collapsed,
  onToggleCollapsed,
  contentId,
  heading,
  limit,
  onContinueFollowUp,
  onBranchFollowUp,
  disabled,
}: FollowUpFields & {
  loading: boolean;
  reduced: boolean;
  /** A send cleared it: fade out (120ms), then onLeft. */
  leaving: boolean;
  onLeft: () => void;
  /** Its turn ended on screen: the rows pop in; the last one's end calls onArrived. */
  arriving: boolean;
  onArrived: () => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** The rows' container, which the toggle controls. */
  contentId: string;
  heading: FollowUpsHeading;
  /** How many suggestions show (Settings › Follow-up questions). */
  limit: number;
  onContinueFollowUp: (question: string) => void;
  /** Absent: follow-ups offer no Branch. */
  onBranchFollowUp?: (question: string) => void;
  disabled: boolean;
}) {
  const present = !leaving;
  // Counted as in the meta line, which this heading stands in for.
  const foldCount = heading === 'fold' && !loading ? Math.min(followUps.length, limit) : 0;
  const sectionRef = React.useRef<HTMLElement>(null);
  React.useLayoutEffect(() => {
    const el = sectionRef.current;
    if (!leaving || !el) return;
    const controls = animate(el, { opacity: 0 }, { duration: DUR.brief, ease: 'linear', onComplete: onLeft });
    return () => {
      controls.stop();
      // Shown again (the send was refused and its follow-ups came back).
      el.style.opacity = '';
    };
  }, [leaving, onLeft]);
  const [wasLoading, setWasLoading] = React.useState(loading);
  const [fading, setFading] = React.useState(false);
  if (wasLoading !== loading) {
    setWasLoading(loading);
    setFading(!loading && !reduced && !collapsed);
  }
  React.useEffect(() => {
    if (reduced && arriving && !loading) onArrived();
  }, [reduced, arriving, loading, onArrived]);
  // On a phone a background branch leaves the screen as it was, so the button
  // keeps the trace: it reads Branched. New follow-ups start clean.
  const phone = usePhoneLayout();
  const [branched, setBranched] = React.useState<ReadonlySet<string>>(() => new Set());
  const [branchedFor, setBranchedFor] = React.useState(followUps);
  if (branchedFor !== followUps) {
    setBranchedFor(followUps);
    setBranched(new Set());
  }

  return (
    <section
      ref={sectionRef}
      className="t-followups"
      data-heading={heading === 'own' ? undefined : heading}
      aria-label="Explore further"
      aria-busy={loading}
      // A leaving section is no longer part of the page.
      aria-hidden={present ? undefined : true}
      inert={!present}
    >
      {heading !== 'meta' && <h3 className="t-followups-heading">
        <button
          type="button"
          className="t-followups-toggle"
          aria-label={foldCount ? `Explore further, ${foldCount}` : undefined}
          aria-expanded={!collapsed}
          aria-controls={contentId}
          onClick={onToggleCollapsed}
        >
          Explore further
          {foldCount > 0 && <span className="t-followups-count" aria-hidden>{foldCount}</span>}
          <span className="t-followups-chevron" aria-hidden><ChevronDownIcon /></span>
        </button>
      </h3>}
      <div id={contentId} hidden={collapsed}>
        {loading && <span className="sr-only" role="status">Preparing next steps…</span>}
        <div className="t-followup-layers">
          {(loading || (fading && !reduced && !collapsed)) && <div className="t-followup-placeholder" aria-hidden inert
            data-leaving={loading ? undefined : ''}
            onAnimationEnd={event => { if (event.target === event.currentTarget) setFading(false); }}>
            {Array.from({ length: limit }, (_, i) => <div key={i} className="t-followup-skeleton" />)}
          </div>}
          {!loading && <div className="t-followup-choices">{followUps.slice(0, limit).map((q, i, shown) => (
              <FollowUpRow
                key={i}
                index={i}
                question={q}
                arriving={arriving && !reduced}
                onArrived={i === shown.length - 1 ? onArrived : undefined}
                disabled={disabled || (status === 'streaming' && !visibleResponseComplete)}
                onContinue={onContinueFollowUp}
                onBranch={onBranchFollowUp && ((question) => {
                  if (phone) setBranched((prev) => new Set(prev).add(question));
                  onBranchFollowUp(question);
                })}
                branched={phone && branched.has(q)}
              />
          ))}</div>}
        </div>
      </div>
    </section>
  );
}
