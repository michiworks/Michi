import React from 'react';
import { animate } from 'motion/react';
import type { ChatMessage, ChatNodeState } from '../../state/chatTypes';
import type { Prefs } from '../../state/prefs';
import { messageDensity } from '../../state/density';
import { visibleMessageText } from '../../state/assistantBlocks';
import { FollowUpRow } from '../FollowUpRow';
import { DARK_PALETTES } from './tokens';
import { MessageBlock, NodeUserInputContext, type FollowUpsToggle, type TurnUsageInfo } from './MessageBlock';
import { isAgentRunWakeInput, mergeRunUsage, messageRunPositions } from './messageRuns';
import { steerLayout, SteerSlotContext } from './steerPlacement';
import { DiffReceipt } from './DiffReceipt';
import { MessagesLoadingPlaceholder } from './MessagesLoadingPlaceholder';
import { StreamActivityIndicator, deriveStreamActivity } from './StreamActivityIndicator';
import type { ChildAnchor } from '../../state/branchAnchors';
import { replyQuotesByMessage } from '../../state/replyQuotes';
import { countRender } from '../../services/renderCounters';
import { shouldShowFollowUps } from '../../state/followUpsVisibility';
import { usageIsUnverifiable, type RuntimeWarning } from 'michi-shared';
import { useOptionalAgentDomain } from '../../state/agentDomain';
import { useOptionalStructuralSelector } from '../../state/chatStore';
import { backendConnectionIdForWorkspace } from '../../config/backendConnections';
import { MessageSubagents } from './subagents/SubagentRoster';
import { useWorkflowPlacementsForNode, workflowRunKey, type WorkflowPlacement } from '../../state/workflowDomain';
import { latestAssistantMessageId, messageSubagentRoster, workflowMessageResolver } from '../../state/backgroundWork';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { inlineSubagentRoster } from './subagents/subagentPresentation';
import { BackgroundWorkNodeContext, openWorkflowRunDrawer } from './backgroundWork/backgroundWorkEvents';
import { BackgroundCommandsLine } from './backgroundWork/BackgroundCommandsLine';
import { MichiLinkConnectionContext } from './assistant/linkConnection';
import { agentRunRosterByMessage, selectConversationAgentRuns } from './agentRuns/agentRunSubagent';
import type { AgentResourceIdentity } from '../../state/agentIdentity';
import type { SubagentInfo } from '../../state/chatTypes';
import { useSourceReference } from '../../state/sourceNav/sourceNav';
import { SourceReferenceMark } from './source/SourceReferenceMark';
import { isFresh } from '../../motion/useFresh';
import { DUR } from '../../motion/tokens';
import { useMetaChatDecorations } from '../../state/metaChat/metaChatDecorations';
import type { MultiModelBranchControls } from './multiModelBranch';
import { unloadedOlderMessageCount } from '../../state/nodeMessageCount';
import { ChatIcon, ChevronDownIcon, CloseIcon, SpinnerIcon, WarningIcon } from './icons';
import { DeferredToolCallsScope } from '../../state/deferredToolCalls';
import { useDeferredToolPrefetch } from './deferredToolPrefetch';
import { turnTaintNoteAt } from '../../state/companion/turnTaintNote';
import { AWAITING_CURRENT_STEP, AwaitingApprovalContext, LineCollabFold } from './AgentLineBlocks';
import { collabFoldWords, planCollabFolds, type CollabFold } from './collabFold';


const clockTime = (ms?: number) => (ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : undefined);

/** What a collaboration turn sent the user (show_to_user), as a reply of its own. */
function toldMessage(source: ChatMessage, text: string, n: number): ChatMessage {
  const id = `${source.id}#told-${n}`;
  return { ...source, id, clientKey: undefined, text, toolCalls: [], blocks: [{ id: `${id}-b`, kind: 'answer', rawText: text }], streaming: false, subagents: undefined, plan: undefined };
}

// The chrome under the messages, memoized: each takes only the fields it
// shows, so streamed chunks skip it (MO-17).
const MergeSourcesNotice = React.memo(MergeSourcesNoticeInner);
const McpServerError = React.memo(McpServerErrorInner);
const RuntimeWarningBanner = React.memo(RuntimeWarningBannerInner);
const FollowUpsSection = React.memo(FollowUpsSectionInner);

// The un-dim keeps the transition too, so leaving edit mode fades back in.
const FRAME_STYLE: React.CSSProperties = { transition: 'opacity var(--t-enter)' };
const DIMMED_FRAME_STYLE: React.CSSProperties = { ...FRAME_STYLE, opacity: 0.38 };

/**
 * Whether a message plays its entrance: it was created while this list was
 * on screen, moments ago. Hydrated, lazily loaded and older history predate
 * the list, and a remounted list starts with everything settled.
 */
export function isFreshMessage(createdAt: number | undefined, listMountedAt: number, now = Date.now()): boolean {
  return createdAt !== undefined && createdAt >= listMountedAt && isFresh(createdAt, now);
}

/** The usage line a finished reply shows, from its own or the node's summary. */
function replyUsageInfo(node: ChatNodeState, i: number): TurnUsageInfo | undefined {
  const m = node.messages[i];
  const usage = m.usageSummary ?? (i === node.messages.length - 1 ? node.usageSummary : undefined);
  if (m.role === 'user' || m.streaming || !usage) return undefined;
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
  const cache = React.useRef(new Map<string, { base: readonly SubagentInfo[] | undefined; runs: SubagentInfo[]; merged: readonly SubagentInfo[] }>());
  return (messageId: string, base: readonly SubagentInfo[] | undefined): readonly SubagentInfo[] | undefined => {
    const runs = runRoster.get(messageId);
    if (!runs) { cache.current.delete(messageId); return base; }
    const cached = cache.current.get(messageId);
    if (cached && cached.base === base && cached.runs === runs) return cached.merged;
    const merged = [...(base ?? []), ...runs];
    cache.current.set(messageId, { base, runs, merged });
    return merged;
  };
}

interface PaneMessageListProps {
  node: ChatNodeState;
  /**
   * The first message to mount (TPane's progressiveMount): those above it
   * come in later batches. 0, the default, mounts them all.
   */
  mountFrom?: number;
  /** The first unread message: a collapsed fold holding it marks itself for the pane's landing. */
  unreadFrom?: string;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  mergeSourceLabels?: readonly string[];
  prefs: Prefs;
  contentStyle: React.CSSProperties;
  streaming: boolean;
  onRetryTurn: (userMessageIndex: number) => void;
  onRunAgain?: (userMessageIndex: number) => void;
  /** Carry on the latest turn its answer marks stopped or ended early (chatStore resumeLastTurn). */
  onContinueTurn?: () => void;
  onEditUserMessage: (text: string) => void;
  onContinueFollowUp: (question: string) => void;
  onBranchFollowUp: (question: string) => void;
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
  /** Called when user clicks the per-message branch icon. */
  onBranchFromMessage?: (messageId: string) => void;
  /** Lowercased context names for highlighting @mentions in user messages. */
  contextNames?: ReadonlySet<string>;
  /** Called when user clicks a mention chip. */
  onMentionClick?: (name: string, kind: string, nodeId?: string) => void;
  /** Probe backend connectivity for the connection/auth error-tail button. */
  onTestConnection?: () => Promise<{ ok: boolean; detail?: string }>;
  /** A transcript to read only: no retry, edit, branch or follow-up actions. */
  readOnly?: boolean;
  /**
   * The node's last turn was a multi-model plan step and failed
   * (failedPlanStep): its Retry goes through the run's row, which follows
   * only the turns it started, or the tail points to the plan.
   */
  planStep?: MultiModelBranchControls;
}

function PaneMessageListInner({
  node,
  mountFrom = 0,
  unreadFrom,
  loadingOlder = false,
  onLoadOlder,
  mergeSourceLabels,
  prefs,
  contentStyle,
  streaming,
  onRetryTurn,
  onRunAgain,
  onContinueTurn,
  onEditUserMessage,
  onContinueFollowUp,
  onBranchFollowUp,
  followUpsDisabled = false,
  anchorsByMessage,
  onOpenBranch,
  onBranchFromMessage,
  editingMessageId,
  onEditStart,
  onEditSave,
  onEditCancel,
  contextNames,
  onMentionClick,
  onTestConnection,
  readOnly = false,
  planStep,
}: PaneMessageListProps) {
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
  const inlineSubagents = React.useMemo(() => inlineSubagentRoster(node), [node]);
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
  const showSection = prefs.enableFollowUps && (followUpsLoading(node) || showFollowUps);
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

  // The failed plan step's turn: its user message and what follows it.
  const failedStepFrom = planStep && !readOnly ? node.messages.findLastIndex((message) => message.role === 'user') : -1;

  // The step a permission request holds reads as waiting for you, not running (UX-AG-03).
  const awaitingApproval = node.pendingPermission ? node.pendingPermission.toolCallId ?? AWAITING_CURRENT_STEP : null;
  const userInputCtx = React.useMemo(
    () => ({ userInput: node.pendingUserInput, nodeId: node.nodeId }),
    [node.pendingUserInput, node.nodeId],
  );
  const hideMessage = decorations?.hideMessage;
  // Finished turns whose calls came without their bodies: read when on screen.
  const listRef = React.useRef<HTMLDivElement>(null);
  const deferredSignature = React.useMemo(() => node.messages
    .filter((message) => message.role === 'assistant' && message.toolCalls.some((tool) => tool.deferred))
    .map((message) => message.id).join('\n'), [node.messages]);
  useDeferredToolPrefetch(listRef, node.nodeId, deferredSignature);
  const collabFolds = React.useMemo(
    () => planCollabFolds(node.messages, node.status === 'streaming'),
    [node.messages, node.status],
  );
  const tailHidden = !!hideMessage && !!tailMessage && hideMessage(tailMessage, node.messages.length - 1, node.messages);
  // The follow-ups' heading is the toggle at the end of the answer's meta
  // line, when the answer above them shows that line (finished, drained, not
  // left out); otherwise the section keeps its own heading line. While they
  // load, the line is still to come: the section draws none. A leaving
  // section keeps what it had.
  const tailShowsMeta = tailMessage?.role === 'assistant' && !tailHidden && !tailMessage.streaming
    && node.status !== 'streaming' && !tailAnswerSmoothing;
  const followUpsHeadingInMetaNow = followUpsLoading(node)
    ? tailMessage?.role === 'assistant' && !tailHidden
    : tailShowsMeta;
  const lastHeadingInMetaRef = React.useRef(followUpsHeadingInMetaNow);
  React.useLayoutEffect(() => {
    if (showSection) lastHeadingInMetaRef.current = followUpsHeadingInMetaNow;
  });
  const followUpsHeadingInMeta = showSection ? followUpsHeadingInMetaNow : lastHeadingInMetaRef.current;
  const shownFollowUps = Math.min(node.followUps.length, followUpLimit);
  const followUpsToggle = React.useMemo<FollowUpsToggle | undefined>(
    () => (showSection && tailShowsMeta && shownFollowUps > 0
      ? { count: shownFollowUps, collapsed: followUpsCollapsed, contentId: followUpsContentId, onToggle: toggleFollowUps }
      : undefined),
    [showSection, tailShowsMeta, shownFollowUps, followUpsCollapsed, followUpsContentId, toggleFollowUps],
  );
  // The tail chrome below takes only the fields it shows, so chunk commits skip it.
  const activity = deriveStreamActivity(node, { showThoughts: prefs.showThoughts });

  // A steered message that a reply shows inside renders there, through
  // SteerSlotContext, and is left out of the list (steerPlacement). An
  // Agent Run wake's prompt is left out too (isAgentRunWakeInput).
  const leftOut = (m: ChatMessage) => steers.inline.has(m.id) || isAgentRunWakeInput(m);
  const nextShownRole = (i: number) => {
    for (let k = i + 1; k < node.messages.length; k++) {
      if (!leftOut(node.messages[k])) return node.messages[k].role;
    }
    return undefined;
  };
  const renderRow = (m: ChatMessage, i: number, nextRole = nextShownRole(i)) => {
    const isUser = m.role === 'user';
    let retryText: string | undefined;
    if (isUser) {
      retryText = m.text;
    } else {
      for (let j = i - 1; j >= 0; j--) {
        if (node.messages[j].role === 'user') {
          retryText = node.messages[j].text;
          break;
        }
      }
    }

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
    const isStreamingTail =
      !isUser &&
      i === node.messages.length - 1 &&
      node.status === 'streaming';
    // The latest answer, finished: its meta line stays shown. A failed one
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
    const roster = isUser ? ownRoster : rosterWithRuns(m.id, ownRoster);
    const rowKey = m.clientKey ?? m.id;
    const fresh = isFreshMessage(m.arrivedAt ?? m.createdAt, listMountedAt);
    const inFailedStep = failedStepFrom >= 0 && i >= failedStepFrom;

    return (
      // clientKey survives realign-assistant-id, so the rename does not
      // remount the row (and replay its entrance or drop its state).
      <React.Fragment key={rowKey}>
        {i === inheritedCount && inheritedCount > 0 && (
          <div
            className="t-inherited-divider"
            role="separator"
            aria-label={`Inherited history: ${inheritedCount} messages`}
            data-inherited-count={inheritedCount}
            title={node.forkedFromNodeId
              ? `Copied from ${node.forkedFromNodeId} when this thread was extracted.`
              : 'Copied from the parent conversation when this thread was extracted.'}
          >
            <span>Inherited history · {inheritedCount} messages</span>
          </div>
        )}
        <div
          data-msg-id={m.id}
          data-role={m.role}
          // Spacing before the next turn and the user action row's
          // placement depend on what follows (index.css).
          data-next-role={nextRole}
          data-streaming-tail={isStreamingTail ? 'true' : undefined}
          data-source-referenced={sourceReference?.messageId === m.id ? 'true' : undefined}
          data-run-part={run.runContinues ? 'true' : undefined}
          data-run-end={endsRun ? 'true' : undefined}
          data-deferred-tools={!isUser && m.toolCalls.some((tool) => tool.deferred) ? 'true' : undefined}
          className="terminal-message-frame"
          style={isDownstream ? DIMMED_FRAME_STYLE : FRAME_STYLE}
        >
          <DeferredToolCallsScope nodeId={node.nodeId} messageId={m.id}>
          <MessageBlock
            m={m}
            fresh={fresh}
            highlight={sourceReference?.messageId === m.id ? referenceMark : undefined}
            workspaceId={node.projectId}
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
            hidePendingIndicator={isStreamingTail && activity !== null}
            onEditSave={m.id === editingMessageId ? (newText) => onEditSave?.(i, newText) : undefined}
            onEditCancel={m.id === editingMessageId ? onEditCancel : undefined}
            copyText={() => (runParts
              ? runParts.filter((part) => part.role === 'assistant').map(visibleMessageText).filter(Boolean).join('\n\n')
              : visibleMessageText(m))}
            onRetry={
              readOnly || streaming || !retryText
                ? undefined
                : inFailedStep
                ? planStep?.retry
                : () => {
                    const userIdx = isUser
                      ? i
                      : node.messages.slice(0, i).findLastIndex((msg) => msg.role === 'user');
                    if (userIdx < 0) return;
                    onRetryTurn(userIdx);
                  }
            }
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
            planStep={isErrorTail && inFailedStep ? planStep : undefined}
            freshContext={isUser && m.threadMessage?.plan ? node.freshContext : undefined}
            showThoughts={prefs.showThoughts}
            density={messageDensity(prefs.sidebarDensity)}
            usageInfo={endsRun
              ? mergeRunUsage(runParts!.map((_, k) => replyUsageInfo(node, run.start + k)))
              : replyUsageInfo(node, i)}
            subagents={roster}
            runtimeId={node.runtimeId}
            quoteAnchors={anchorsForMsg.some((a) => a.quotedText) ? anchorsForMsg : undefined}
            replyQuotes={isUser ? undefined : replyQuotes.get(m.id)}
            turnAnchors={anchorsForMsg.length > 0 ? anchorsForMsg : undefined}
            workflowRuns={isUser ? undefined : workflowsByMessage.get(m.id)}
            onOpenWorkflowRun={openWorkflowRun}
            onOpenBranch={onOpenBranch}
            contextNames={contextNames}
            onMentionClick={onMentionClick}
            steers={isUser ? undefined : steers.byReply.get(m.id)}
            onVisibleSmoothingChange={
              !isUser && m.id === tailAssistantId ? handleTailSmoothingChange : undefined
            }
            readOnly={readOnly}
          />
          </DeferredToolCallsScope>
          {!isUser &&
            node.status !== 'streaming' &&
            !tailAnswerSmoothing &&
            i === node.messages.length - 1 && (
              <DiffReceipt message={m} workspaceId={node.projectId} enter={streamedHereRef.current.has(rowKey)} />
            )}
          {/* Agents no delegation chip claims (Crew runs, background
              completions, legacy rosters): one roster, under the newest
              message that lists one. */}
          {inlineSubagents?.messageId === m.id && <MessageSubagents subagents={inlineSubagents.subagents} />}
        </div>
      </React.Fragment>
    );
  };
  const renderSteer = (id: string) => {
    const i = steers.inline.get(id);
    const m = i === undefined ? undefined : node.messages[i];
    return m && i !== undefined && !hideMessage?.(m, i, node.messages) ? renderRow(m, i, 'assistant') : null;
  };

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
      <MergeSourcesNotice mergeSources={node.mergeSources} parentNodeId={node.parentNodeId} sourceLabels={mergeSourceLabels} />
      {!node.historyBefore && !isPlaceholder && mountFrom === 0 && decorations?.leading}

      {isPlaceholder && (
        <MessagesLoadingPlaceholder key={node.nodeId} nodeId={node.nodeId} connectionId={backendConnectionId}
          reduceMotion={prefs.reduceMotion} />
      )}
      {(() => {
        // Rows and collaboration folds in display order; a row before a fold
        // keeps an answer's spacing, as a fold reads as a line in the flow.
        type Entry = { kind: 'row'; m: ChatMessage; i: number } | { kind: 'fold'; fold: CollabFold };
        const shown = (m: ChatMessage, i: number) => !(i < mountFrom || hideMessage?.(m, i, node.messages) || leftOut(m));
        const entries: Entry[] = [];
        for (let i = 0; i < node.messages.length; i++) {
          const fold = collabFolds.get(i);
          if (!fold) {
            if (shown(node.messages[i], i)) entries.push({ kind: 'row', m: node.messages[i], i });
            continue;
          }
          entries.push({ kind: 'fold', fold });
          fold.told.forEach((told, n) => entries.push({ kind: 'row', m: toldMessage(node.messages[told.messageIndex], told.text, n), i: told.messageIndex }));
          i = fold.end - 1;
        }
        return entries.map((entry, e) => {
          const beforeFold = entries[e + 1]?.kind === 'fold';
          if (entry.kind === 'row') return renderRow(entry.m, entry.i, beforeFold ? 'assistant' : undefined);
          const { fold } = entry;
          const inner: React.ReactNode[] = [];
          for (let k = fold.start; k < fold.end; k++) {
            if (shown(node.messages[k], k)) inner.push(renderRow(node.messages[k], k, k === fold.end - 1 ? 'assistant' : undefined));
          }
          const words = collabFoldWords(fold);
          const folded = node.messages.slice(fold.start, fold.end);
          const lastStart = folded.findLast((msg) => msg.role === 'user');
          return (
            <LineCollabFold key={`collab-${node.messages[fold.start].id}`} lead={words.lead} rest={words.rest}
              at={fold.live ? undefined : clockTime(lastStart?.createdAt)} live={fold.live} find={(query) => folded.some(query.message)}
              unreadFrom={folded.some(message => message.id === unreadFrom) ? unreadFrom : undefined}>
              {inner}
            </LineCollabFold>
          );
        });
      })()}

      {inheritedCount > 0 && inheritedCount === node.messages.length && (
        <div
          className="t-inherited-divider"
          role="separator"
          aria-label={`Inherited history: ${inheritedCount} messages`}
          data-inherited-count={inheritedCount}
          title={node.forkedFromNodeId
            ? `Copied from ${node.forkedFromNodeId} when this thread was extracted.`
            : 'Copied from the parent conversation when this thread was extracted.'}
        >
          <span>Inherited history · {inheritedCount} messages</span>
        </div>
      )}

      {/* A fold still replying spins on its own line. */}
      {!tailHidden && ![...collabFolds.values()].some((fold) => fold.live) && (
        <StreamActivityIndicator
          label={activity?.label}
          detail={activity?.detail}
          streamingStartedAt={node.streamingStartedAt}
          live={node.status === 'streaming' && !node.visibleResponseComplete}
        />
      )}
      {node.kind === 'chat' && !tailHidden && (
        <BackgroundCommandsLine workspaceId={node.projectId} nodeId={nodeId} streaming={node.status === 'streaming'} />
      )}
      <McpServerError error={node.mcpServerError} />
      <RuntimeWarningBanner nodeId={nodeId} />
      {followUpsNode && !readOnly && (
        <FollowUpsSection
          followUps={followUpsNode.followUps}
          status={followUpsNode.status}
          visibleResponseComplete={followUpsNode.visibleResponseComplete}
          followUpsGenerating={followUpsNode.followUpsGenerating}
          leaving={!showSection}
          onLeft={followUpsLeft}
          // Rows show only once the turn ended: set while it runs, the flag
          // would only re-render the memoized section on a streamed chunk.
          arriving={showSection && !turnStillRunning && followUpsArrive}
          onArrived={followUpsArrived}
          collapsed={followUpsCollapsed}
          onToggleCollapsed={toggleFollowUps}
          contentId={followUpsContentId}
          headingInMeta={followUpsHeadingInMeta}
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

export const PaneMessageList = React.memo(PaneMessageListInner, (prev, next) =>
  prev.node === next.node &&
  prev.unreadFrom === next.unreadFrom &&
  (prev.mountFrom ?? 0) === (next.mountFrom ?? 0) &&
  (prev.loadingOlder ?? false) === (next.loadingOlder ?? false) &&
  prev.mergeSourceLabels === next.mergeSourceLabels &&
  prev.prefs === next.prefs &&
  prev.contentStyle === next.contentStyle &&
  prev.streaming === next.streaming &&
  prev.onRetryTurn === next.onRetryTurn &&
  prev.onContinueTurn === next.onContinueTurn &&
  prev.onEditUserMessage === next.onEditUserMessage &&
  prev.onContinueFollowUp === next.onContinueFollowUp &&
  prev.onBranchFollowUp === next.onBranchFollowUp &&
  (prev.followUpsDisabled ?? false) === (next.followUpsDisabled ?? false) &&
  (prev.readOnly ?? false) === (next.readOnly ?? false) &&
  prev.anchorsByMessage === next.anchorsByMessage &&
  prev.onOpenBranch === next.onOpenBranch &&
  prev.onBranchFromMessage === next.onBranchFromMessage &&
  prev.contextNames === next.contextNames &&
  prev.onMentionClick === next.onMentionClick &&
  prev.editingMessageId === next.editingMessageId &&
  prev.onEditStart === next.onEditStart &&
  prev.onEditSave === next.onEditSave &&
  prev.onEditCancel === next.onEditCancel &&
  prev.onTestConnection === next.onTestConnection &&
  prev.planStep === next.planStep,
);

PaneMessageList.displayName = 'PaneMessageList';

function MergeSourcesNoticeInner({
  mergeSources,
  parentNodeId,
  sourceLabels,
}: {
  mergeSources?: readonly string[];
  parentNodeId?: string;
  sourceLabels?: readonly string[];
}) {
  if ((mergeSources?.length ?? 0) === 0) return null;
  const sourceIds = [
    ...(parentNodeId ? [parentNodeId] : []),
    ...(mergeSources ?? []),
  ];
  const allSources = sourceLabels ?? sourceIds;

  return (
    <div className="t-pre-block tone-mauve" style={{ margin: '0 0 12px 0' }}>
      <div className="t-pre-block-col">
        <div className="t-pre-block-cap">
          synthesizing <b>{allSources.length}</b> threads
        </div>
        {allSources.map((label, i) => {
          return (
            <div key={`${label}-${i}`} className="t-pre-block-quoted" title={label}>
              <ChatIcon size="sm" style={{ verticalAlign: 'text-bottom' }} /> {label}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface LatestWarning {
  warning: RuntimeWarning;
  /** The message that carries it, else the turn it came in. */
  ownerId: string;
}

/** The node's newest runtime warning, from a message or else the node. */
function latestWarning(node: ChatNodeState | undefined): LatestWarning | null {
  if (!node) return null;
  const owner = node.messages.findLast(message => message.warnings?.length);
  const warning = owner?.warnings?.at(-1) ?? node.warning;
  return warning ? { warning, ownerId: owner?.id ?? node.activeTurnId ?? '' } : null;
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
  if (!warning || key === dismissedKey) return null;
  const label = warning.source === 'mcp' ? `MCP server "${warning.serverName ?? 'unknown'}"` : warning.source;
  return <div role="status" className="t-pre-block" style={{ margin: '8px 0', display: 'flex', gap: 8 }}>
    <span style={{ flex: 1, overflowWrap: 'anywhere' }}>{label}: {warning.message}</span>
    <button type="button" aria-label="Dismiss warning" onClick={() => setDismissedKey(key)}><CloseIcon size="sm" /></button>
  </div>;
}

function McpServerErrorInner({ error }: { error: ChatNodeState['mcpServerError'] }) {
  const [dismissed, setDismissed] = React.useState(false);

  // Reset local dismiss when the error identity changes (new failure on same node).
  const errorKey = error ? `${error.serverName}::${error.error}` : null;
  React.useEffect(() => { setDismissed(false); }, [errorKey]);

  if (!error || dismissed) return null;

  return (
    <div
      role="alert"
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
  followUpsGenerating,
  leaving,
  onLeft,
  arriving,
  onArrived,
  collapsed,
  onToggleCollapsed,
  contentId,
  headingInMeta,
  limit,
  onContinueFollowUp,
  onBranchFollowUp,
  disabled,
}: FollowUpFields & {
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
  /** The toggle sits in the answer's meta line (MessageActions), so the
   *  section draws no heading line or rule of its own. */
  headingInMeta: boolean;
  /** How many suggestions show (Settings › Follow-up questions). */
  limit: number;
  onContinueFollowUp: (question: string) => void;
  onBranchFollowUp: (question: string) => void;
  disabled: boolean;
}) {
  const present = !leaving;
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
  const loading = followUpsLoading({ followUps, status, followUpsGenerating });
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
      data-heading={headingInMeta ? 'meta' : undefined}
      aria-label="Explore further"
      aria-busy={loading}
      // A leaving section is no longer part of the page.
      aria-hidden={present ? undefined : true}
      inert={!present}
    >
      {!headingInMeta && <h3 className="t-followups-heading">
        <button
          type="button"
          className="t-followups-toggle"
          aria-expanded={!collapsed}
          aria-controls={contentId}
          onClick={onToggleCollapsed}
        >
          Explore further
          <span className="t-followups-chevron" aria-hidden><ChevronDownIcon /></span>
        </button>
      </h3>}
      <div id={contentId} hidden={collapsed}>
        {loading ? (
          <>
            <div className="t-followups-loading" role="status"><SpinnerIcon className="motion-safe:animate-spin" />Preparing next steps…</div>
            <div aria-hidden>{Array.from({ length: limit }, (_, i) => <div key={i} className="t-followup-skeleton" />)}</div>
          </>
        ) : followUps.slice(0, limit).map((q, i, shown) => (
          <FollowUpRow
            key={i}
            index={i}
            question={q}
            arriving={arriving}
            onArrived={i === shown.length - 1 ? onArrived : undefined}
            disabled={disabled || (status === 'streaming' && !visibleResponseComplete)}
            onContinue={onContinueFollowUp}
            onBranch={(question) => {
              if (phone) setBranched((prev) => new Set(prev).add(question));
              onBranchFollowUp(question);
            }}
            branched={phone && branched.has(q)}
          />
        ))}
      </div>
    </section>
  );
}
