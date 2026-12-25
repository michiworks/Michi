import { PaneReadingContext, type PaneReading } from './PaneReadingContext';
import { passageStart } from './readingPosition';
import { ASSISTANT_THREAD_MESSAGE_TITLE, closesFence, type AutoContinuePlan, type AutoContinueSource, type CrWakeSource, formatTokenCount, isCheckinNodeId, openingFence, THROTTLED_BACKOFF_MS, type DurableUserInput, type MarkdownFence, type ThreadMessagePlanSource, type ThreadMessageSource, type UsageCharge } from 'michi-shared';
import { CrWakeComments } from './review/CrWakeComments';
import React, { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, MotionGlobalConfig, PresenceContext, animate, motion, useIsPresent, useReducedMotionConfig } from 'motion/react';
import { useStillLayer } from '../../motion/reducedMotion';
import { DUR, EASE } from '../../motion/tokens';
import { AssistantBlock, ChatMessage, ToolCallState, SubagentInfo, UserInputRequest } from '../../state/chatTypes';
import { turnErrorAction } from '../../state/turnErrorRecovery';
import { interruptionCauseOfKind } from '../../state/turnInterruption';
import { useRuntimeLabel } from '../../state/skillCatalog';
import { skillSourceLabel } from '../../state/slashEntries';
import { isSubagentActive } from '../../state/backgroundWork';
import { isRunningStatus, isHiddenInternalTool, toolSpanMs } from './toolCallGrouping';
import { AgentTurnContext, LineRun, LineWorkFold, MessageAgentRuns, useAgentTurnInfo, type LineRunItem } from './AgentLineBlocks';
import { splitFinishedTurn } from './workFold';
import { hasSteps, splitSteps, type StepSplit } from './stepParts';
import { StepsCard } from './StepsCard';
import { isEmptyReply, isPersonTranscriptMessage } from './messageRuns';
import { sameSteers, splitReplyAtSteers, steersAmong, SteerSlotContext, type ReplySegment, type SteerInterjection } from './steerPlacement';
import { sameRoster, visibleGroupTools } from './subagents/subagentPresentation';
import { MessageSubagentsMeta } from './subagents/SubagentRoster';
import { AtWorkCard } from './subagents/AtWorkCard';
import { DiffReceipt } from './DiffReceipt';
import { activityWindow, activityWindowMs } from './agentBlockTiming';
import { ToolCallGroup } from './ToolCallGroup';
import { TurnReceipts } from './TurnReceipts';
import { FoldLine } from './FoldLine';
import { useClipped } from './ContextItem';
import { MultiModelReceipt } from './multiModel/MultiModelReceipt';
import { WorkflowScriptReceipt } from './workflows/WorkflowScriptReceipt';
import { DelegationPolicyReceipt } from './delegation/DelegationPolicyReceipt';
import { MessageWorkflowRuns } from './workflows/MessageWorkflowRuns';
import type { WorkflowPlacement } from '../../state/workflowDomain';
import type { AgentResourceIdentity } from '../../state/agentIdentity';
import type { TerminalDensity } from '../../state/prefs';
import { GlyphSwap, LabelSwap, Reveal, RevealOnShow, revealOpened } from './agentBlockMotion';
import { CopyFeedbackGlyph } from './CopyFeedbackGlyph';
import { useFindReveal, type FindProbe } from './findFolds';
import type { PlanEntry, RuntimeHealthResult } from '../../services/api';
import MarkdownContent from '../MarkdownContent';
import { AnswerRunTargetContext, CodeBlockRunContext, type CodeBlockRunTarget } from '../CodeBlockRunContext';
import { CodeBlockRunTargetProvider } from '../CodeBlockRunTarget';
import { MarkdownTableLiveContext } from '../MarkdownFeatureTable';
import { michiOneLine } from './content/michiPlainText';
import { QuoteChip } from './QuoteChip';
import { AttachmentPills } from './AttachmentPills';
import { CommentChips } from './CommentChips';
import {
  blocksShowNothing,
  carryEqual,
  isClusterableAnswerRun,
  sameBlockRefs,
  sameToolRefs,
  splitAssistantRuns,
  useAnswerRunStream,
  useVisibleStream,
  type AssistantRun,
  type SentinelCarry,
} from '../../state/streamingProjection';
import { answerVisibleText, assistantRawHead, hasAssistantBlocks, visibleMessageText } from '../../state/assistantBlocks';
import type { ChildAnchor } from '../../state/branchAnchors';
import { replyQuoteKey, replyQuotesEqual, type ReplyQuote } from '../../state/replyQuotes';
import { quoteOriginEqual, type QuoteOrigin } from '../../state/quoteOrigins';
import { ANCHOR_GROW_FROM, ANCHOR_GROW_STYLE, ANCHOR_GROW_TO, BranchAnchorRow } from './BranchAnchorRow';
import { isFresh } from '../../motion/useFresh';
import { BranchQuoteMarks } from './BranchQuoteMarks';
import { ImageBlockView } from './ImageBlockView';
import { ChatBlocksView, heldBlockSets, type DrawnBlockSets } from './ChatBlocksView';
import { CHAT_BLOCK_STRINGS } from './chatBlocks/chatBlockLocale';
import { withoutDrawnBlocksCalls } from './chatBlocks/drawnBlocksCalls';
import { withoutWorkflowCardCalls } from './workflows/scriptToolResult';
import { SteeringReports } from './SteeringReports';
import { streamingMarkdownBlocksEnabled } from './streamingMarkdownBlocksFlag';
import { focusPaneComposer, openPaneModelPicker } from './paneFocus';
import { BackoffBars, BackoffRail, autoContinueCaption, authNote, throttledFor, throttledOut, turnMachineName, waitingWords } from './failedTurnWait';
import { requestRemoteAuthentication } from '../../state/remoteAuthentication';
import { useBackendConnections } from '../../state/useBackendConnections';
import { getKnownBackendConnections, isLocalConnectionId } from '../../config/backendConnections';
import { remoteEntityIdentity } from '../../config/backendIdentity';
import { openAgentRun } from '../../state/agentRunNotifications';
import { useNow } from '../../hooks/useNow';
import { ActionMenu } from '../ui/ActionMenu';
import { ErrorDetails } from '../ui/ErrorDetails';
import { Button } from '../ui/controls';
import './ErrorTail.css';
import { HoverTip } from '../ui/Popover';
import UserInputBanner, { ResolvedUserInput } from './UserInputBanner';
import { useChatActions, useOptionalNodesSelector } from '../../state/chatStore';
import { askAnsweredInChat } from './askAnsweredInChat';
import { useIsCompanionNodeId } from '../../state/companion/companionStore';
import { openCompanionPanel } from '../../state/companion/companionPanel';
import { useCompanionName } from '../../state/companion/companionName';
import { CompanionGlyph } from './companion/CompanionGlyph';
import { BranchIcon, CheckIcon, ChevronDownIcon, ClockIcon, CloseIcon, CodeReviewIcon, EditIcon, ForkIcon, KeyIcon, LockIcon, PlayIcon, RetryIcon, ServerIcon, SubagentIcon, TurningChevronRightIcon } from './icons';
import { useMetaChatDecorations } from '../../state/metaChat/metaChatDecorations';
import { formatMessageTime } from '../../lib/messageTime';
import type { PaneCapabilities } from './paneCapabilities';
import { CONTENT_LANG_HEAD, contentLang } from '../../lib/contentLang';
import { useCopyFeedback } from '../../hooks/useCopyFeedback';
import { isImeComposing } from '../../lib/ime';
import { kbd } from '../../lib/platform';
import type { MultiModelBranchControls } from './multiModelBranch';
import { TurnEndNote } from './TurnEndNote';
import { MarkdownLinkRendererContext } from '../markdownLinkRenderer';
import { TURN_TAINT_LINE, type TurnTaintNote } from '../../state/companion/turnTaintNote';
import { AnswerUiScopeContext } from '../answerUi/answerUiScope';

const StreamingMarkdownContent = React.lazy(() => import('./StreamingMarkdownContent'));

// The footers of an open edit and a Retry confirmation (user messages).
const REPLACES_HINT = 'Replaces this message and everything after it';
const TURN_RUNNING_HINT = 'Wait for the current reply to finish';

/**
 * Context providing the current node's pendingUserInput so that inline
 * user-input segments can render without prop-drilling through memoized layers.
 */
export interface NodeUserInputContextValue {
  userInput: UserInputRequest | null | undefined;
  nodeId: string;
}

export const NodeUserInputContext = createContext<NodeUserInputContextValue | null>(null);

/** Renders a user-input segment inline within the weave pipeline. */
function InlineUserInputSegment({ requestId, interaction }: { requestId: number; interaction?: DurableUserInput }) {
  const ctx = useContext(NodeUserInputContext);
  const ctxNodeId = ctx?.nodeId;
  // A boolean that flips once: the selector runs on commits, the segment renders only when it changes.
  const answeredInChat = useOptionalNodesSelector(useCallback((nodes) => !!ctxNodeId && askAnsweredInChat(nodes[ctxNodeId], requestId), [ctxNodeId, requestId]));
  const current = ctx?.userInput;
  const matchesCurrent = current?.requestId === requestId && (!interaction || !current.interactionId || current.interactionId === interaction.interactionId);
  const ui: UserInputRequest | undefined = interaction
    ? { ...interaction, resolved: interaction.status !== 'pending', interrupted: interaction.status === 'interrupted', receivedAt: matchesCurrent ? current?.receivedAt : undefined }
    : matchesCurrent ? current : undefined;
  if (!ui) return null;
  if (ui.resolved) return <ResolvedUserInput userInput={ui} answeredInChat={answeredInChat && !ui.answers.length && !ui.interrupted} />;
  if (!matchesCurrent || !ctx) return <UserInputBanner userInput={ui} readOnly onSubmit={() => {}} onSkip={() => {}} />;
  return <ActiveUserInputSegment userInput={ui} nodeId={ctx.nodeId} />;
}

function ActiveUserInputSegment({ userInput, nodeId }: { userInput: UserInputRequest; nodeId: string }) {
  const { resolveUserInputRequest, skipUserInputRequest } = useChatActions();
  return <UserInputBanner userInput={userInput} nodeId={nodeId}
    onSubmit={(answers) => resolveUserInputRequest(nodeId, answers)}
    onSkip={() => skipUserInputRequest(nodeId)} />;
}

/** The "Explore further" toggle the latest answer's meta line carries for
 *  the follow-ups under it (PaneMessageList). Pass a memoized object: it takes
 *  part in memoization. */
export interface FollowUpsToggle {
  count: number;
  collapsed: boolean;
  /** The follow-up rows' container. */
  contentId: string;
  onToggle: () => void;
}

export interface TurnUsageInfo {
  durationMs?: number;
  credits?: number;
  charge?: UsageCharge;
  unverifiable?: boolean;
  totalTokens?: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  contextUsagePercentage?: number;
}

/**
 * The usage part of an answer's meta line: its tokens, else its cost. The
 * in/out breakdown, the duration and the context share are in usageTitle.
 * `unit` is the word a phone leaves to screen readers (index.css).
 */
function usageMetaText(usage: TurnUsageInfo): { text: string; unit?: string } | null {
  if (usage.unverifiable) return { text: 'usage unverifiable' };
  if (usage.totalTokens !== undefined) return { text: formatTokenCount(usage.totalTokens), unit: 'tokens' };
  if (usage.charge) {
    const estimate = usage.charge.provenance === 'sdk_estimate' || usage.charge.provenance === 'catalog_estimate' ? 'estimated ' : '';
    return { text: `${estimate}${usage.charge.amount.toFixed(usage.charge.unit === 'USD' ? 4 : 2)} ${usage.charge.unit}` };
  }
  if (usage.credits !== undefined) return { text: `${usage.credits.toFixed(2)} credits` };
  return null;
}

function usageTitle(usage: TurnUsageInfo): string {
  const details = usage.durationMs === undefined ? [] : [`Duration ${(usage.durationMs / 1000).toFixed(1)} seconds`];
  if (usage.charge) details.push(`${usage.charge.amount} ${usage.charge.unit} (${usage.charge.provenance.replaceAll('_', ' ')})`);
  if (usage.totalTokens !== undefined) details.push(`${Math.round(usage.totalTokens).toLocaleString('en-US')} total tokens`);
  if (usage.inputTokens !== undefined) details.push(`${Math.round(usage.inputTokens).toLocaleString('en-US')} input tokens`);
  if (usage.cachedInputTokens !== undefined && usage.cachedInputTokens > 0) {
    details.push(`${Math.round(usage.cachedInputTokens).toLocaleString('en-US')} cached input tokens`);
  }
  if (usage.outputTokens !== undefined) details.push(`${Math.round(usage.outputTokens).toLocaleString('en-US')} output tokens`);
  if (usage.reasoningOutputTokens !== undefined && usage.reasoningOutputTokens > 0) {
    details.push(`${Math.round(usage.reasoningOutputTokens).toLocaleString('en-US')} reasoning tokens`);
  }
  if (usage.contextUsagePercentage !== undefined) {
    details.push(`${usage.contextUsagePercentage.toFixed(1)}% context used`);
  }
  return details.join(', ');
}

function mentionPattern(label: string): RegExp {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|(?<=\\s))@(${escaped})(?=\\s|[,;:!?）)}\\]"]|$)`, 'giu');
}

function messageExcerpt(message: ChatMessage, index: number, contextNames?: ReadonlySet<string>): string {
  let text = visibleMessageText(message);
  if (message.role === 'user' && text.includes('@')) {
    const labels = new Set([...(contextNames ?? []), ...(message.mentions ?? []).map(mention => mention.label)]);
    for (const label of [...labels].sort((a, b) => b.length - a.length)) {
      text = text.replace(mentionPattern(label), ' ');
    }
  }
  const plain = michiOneLine(text);
  const head = plain.match(/^.{1,24}/u)?.[0];
  if (!head) return `Message ${index + 1}`;
  return head.length < plain.length ? `${head.trimEnd()}…` : head;
}

/**
 * A message's action row. Under a user message: copy, retry, edit, branch
 * and the time, on hover. Under an answer it is the answer's meta line
 * (`answer`): copy, retry and branch, then "time · tokens" at the chrome's
 * 12px, all of it shown together. index.css shows it while its message is
 * hovered (a tap on a touch screen, unless it lands on a control), while
 * keyboard focus is in the answer or on the row's own buttons, and, on touch
 * and in the phone layout, at rest when `pinned`; a pointer over a message,
 * even a streaming one, commits no render (ST-27).
 */
function MessageActions({
  pinned = false,
  restVisible = false,
  answer = false,
  message,
  index,
  contextNames,
  time,
  copyText,
  onRetry,
  retryRef,
  onEdit,
  editRef,
  onBranch,
  usageInfo,
  retries = 0,
  followUps,
  subagents,
}: {
  /** The latest answer's meta line: shown at rest on touch and in the phone layout. */
  pinned?: boolean;
  /** Touch screens show this row without a tap (index.css). */
  restVisible?: boolean;
  answer?: boolean;
  message: ChatMessage;
  index: number;
  contextNames?: ReadonlySet<string>;
  time: string;
  /** The words Copy puts on the clipboard, read at the press. */
  copyText: () => string;
  onRetry?: () => void;
  retryRef?: React.Ref<HTMLButtonElement>;
  onEdit?: () => void;
  /** The Edit button, which takes focus back when its inline edit closes. */
  editRef?: React.Ref<HTMLButtonElement>;
  onBranch?: () => void;
  usageInfo?: TurnUsageInfo | null;
  /** Throttled tries Michi made before this answer came through: the meta text counts them. */
  retries?: number;
  followUps?: FollowUpsToggle;
  /** The conversation's inline roster: the meta text counts it once all are Done. */
  subagents?: readonly SubagentInfo[];
}) {
  const { result: copyResult, status: copyStatus, copy } = useCopyFeedback();
  const excerpt = useMemo(() => messageExcerpt(message, index, contextNames), [message, index, contextNames]);
  const usage = answer && usageInfo ? usageMetaText(usageInfo) : null;
  const usageDetails = answer && usageInfo ? usageTitle(usageInfo) : '';
  return (
    <div
      data-msg-actions={pinned ? 'pinned' : restVisible ? 'rest' : undefined}
      data-find-skip
      className={answer ? 't-answer-meta' : undefined}
      style={answer ? undefined : { display: 'flex', alignItems: 'center', marginTop: 4, paddingLeft: 0 }}
    >
      <div className="t-msg-actions" style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
        <HoverTip label="Copy message">
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); void copy(copyText()); }}
            className="t-icon-btn t-rest-ink"
            data-message-action="copy"
            aria-label={`Copy message: “${excerpt}”`}
          >
            <CopyFeedbackGlyph copied={copyResult === 'copied'} />
          </button>
        </HoverTip>
        {/* Only while there is a result: a transcript would otherwise hold a live region per message. */}
        {copyStatus && <span className="sr-only" role="status">{copyStatus}</span>}
        {onRetry && (
          <HoverTip label="Retry this turn">
            <button
              ref={retryRef}
              type="button"
              onClick={(e) => { e.stopPropagation(); onRetry(); }}
              className="t-icon-btn t-rest-ink"
              aria-label={`Retry this turn: “${excerpt}”`}
            >
              <RetryIcon />
            </button>
          </HoverTip>
        )}
        {onEdit && (
          <HoverTip label="Edit and resend">
            <button
              ref={editRef}
              type="button"
              onClick={(e) => { e.stopPropagation(); onEdit(); }}
              className="t-icon-btn t-rest-ink"
              aria-label={`Edit and resend: “${excerpt}”`}
            >
              <EditIcon />
            </button>
          </HoverTip>
        )}
        {onBranch && (
          <HoverTip label="Branch from here">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onBranch(); }}
              className="t-icon-btn t-rest-ink"
              aria-label={`Branch from here: “${excerpt}”`}
            >
              <BranchIcon />
            </button>
          </HoverTip>
        )}
        {answer ? (
          (time || usage || retries > 0 || !!subagents?.length) && (
            // Parts are joined by a CSS "·" (index.css), so a surface that
            // hides the usage part (the Meta agent window) leaves no stray dot.
            <span className="t-answer-meta__text" title={usageDetails || undefined}>
              {time && <span className="t-answer-meta__part">{time}</span>}
              {usage && (
                <span className="t-answer-meta__part" data-testid="turn-usage">
                  {usage.text}{usage.unit && <span className="t-answer-meta__unit"> {usage.unit}</span>}
                </span>
              )}
              {retries > 0 && (
                <span className="t-answer-meta__part" data-testid="turn-retries"
                  title={`Throttled ${retries === 1 ? 'once' : `${retries} times`}: Michi retried until the answer came through`}>
                  {retries} {retries === 1 ? 'retry' : 'retries'}
                </span>
              )}
              {subagents && subagents.length > 0 && <MessageSubagentsMeta subagents={subagents} />}
            </span>
          )
        ) : time && (
          <span
            className="t-msg-meta"
            style={{ fontSize: 'var(--msg-meta-size, var(--fs-xs))', fontFamily: 'var(--ui-font)', color: 'var(--term-muted)', marginLeft: 4 }}
          >
            {time}
          </span>
        )}
      </div>
      {/* Outside the hover reveal: it shows whenever the follow-ups do. */}
      {answer && followUps && (
        <button
          type="button"
          className="t-text-btn t-followups-meta-toggle"
          aria-label={`Explore further, ${followUps.count}`}
          aria-expanded={!followUps.collapsed}
          aria-controls={followUps.contentId}
          onClick={(e) => { e.stopPropagation(); followUps.onToggle(); }}
        >
          Explore further
          <span className="t-followups-count" aria-hidden>{followUps.count}</span>
          <ChevronDownIcon size="sm" aria-hidden />
        </button>
      )}
    </div>
  );
}

/** The plan on the agent lines' grid: each mark in the 16px icon column, hung where a line's icon hangs, and its words where a line's words start (AgentLineBlocks.css). */
function TermPlanBlock({ entries }: { entries: PlanEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <div className="t-plan">
      <div className="t-plan__body">
        <div className="t-plan__kicker">Plan</div>
        {entries.map((e, i) => (
          <div key={i} className="t-plan-entry" data-status={e.status}>
            <GlyphSwap glyph={e.status} justify="center" style={{ height: 18 }}>
              {e.status === 'completed' ? <CheckIcon size="sm" /> : e.status === 'in_progress' ? '›' : '·'}
            </GlyphSwap>
            <span>{e.content}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── Motion (motion.dev) ──
   Only what arrives while a message is on screen animates: everything a
   MessageBlock renders on its first commit (hydration, lazy loads, remounts)
   is settled. Streamed Markdown never animates and loops stay in CSS. */

interface MessageMotionScope {
  /** True once the message has committed; blocks mounting later are new. */
  mounted: { current: boolean };
  drawnImages: Set<string>;
}

const MessageMotionContext = createContext<MessageMotionScope | null>(null);

/** True when a block arrives live (it fades in), false to render it settled.
 *  Decided on the block's first render. */
function useBlockEntrance(live: boolean | undefined): boolean {
  const scope = useContext(MessageMotionContext);
  const [enters] = useState(() => !!live && !!scope?.mounted.current);
  return enters;
}

/** Codex reasoning summaries are headings ("**Checking the diff**"), one per line: as plain text, a repeat dropped. */
function codexHeadings(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const heading = line
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/__(.+?)__/g, '$1')
      .replace(/\*(.+?)\*/g, '$1')
      .replace(/_(.+?)_/g, '$1')
      .replace(/`(.+?)`/g, '$1')
      .trim();
    if (heading && heading !== out[out.length - 1]) out.push(heading);
  }
  return out;
}

/**
 * Codex's reasoning headings. Between an opened run's steps they make one
 * subheading over the calls they led to ("Checking X · Choosing Y"); in a
 * thought-only body, a line each (AgentLineBlocks.css). Not a checklist: they
 * say what Codex was thinking about, not tasks it finished.
 */
function CodexStepList({ text, streaming }: { text: string; streaming?: boolean }) {
  const parts = codexHeadings(text);
  if (parts.length === 0) return null;
  return (
    <p className="codex-steps">
      {parts.map((part, i) => (
        <React.Fragment key={i}>
          {i > 0 && <><span className="codex-steps__sep" aria-hidden>·</span><span className="sr-only">; </span></>}
          <span className="codex-steps__item">
            {part}
            {streaming && i === parts.length - 1 && <span className="typing-dot codex-steps__dot" aria-hidden />}
          </span>
        </React.Fragment>
      ))}
    </p>
  );
}

/**
 * Ephemeral thinking timer: stamps when `streaming` first turns true and
 * reports elapsed ms once it turns false. Hydrated (never-streaming) messages
 * return undefined — the label degrades to a duration-less form.
 */
function useThinkingTimer(streaming: boolean | undefined): number | undefined {
  const startRef = useRef<number | null>(null);
  const [elapsed, setElapsed] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (streaming && startRef.current == null) {
      startRef.current = Date.now();
      return;
    }
    if (!streaming && startRef.current != null) {
      setElapsed((prev) => prev ?? Date.now() - startRef.current!);
    }
  }, [streaming]);
  return elapsed;
}

/** Interleaved thought-body content for merged agent clusters: thought prose
 *  chunks and tool groups in their original stream order. */
export type ThoughtSegment =
  | { key: string; kind: 'text'; text: string }
  | { key: string; kind: 'tools'; tools: ToolCallState[] };

/** A thought chunk in an opened block or step: Markdown, or Codex's headings. */
function renderThoughtProse(runtimeId: string | null | undefined, chunk: string, streaming: boolean | undefined, key?: string) {
  if (runtimeId === 'codex') return <CodexStepList key={key} text={chunk} streaming={streaming} />;
  const prose = { text: chunk, size: 'xs', className: '[&_a]:underline' } as const;
  const settled = <MarkdownContent key={key} {...prose} />;
  if (!streaming || !streamingMarkdownBlocksEnabled()) return settled;
  // The streaming segment re-parses at the answer's cadence (MO-18), not on
  // every commit; it takes no character fade, which stays the answer's.
  return (
    <React.Suspense key={key} fallback={settled}>
      <StreamingMarkdownContent {...prose} />
    </React.Suspense>
  );
}

export function TermThoughtBlock({
  text,
  streaming,
  phase,
  runtimeId,
  durationMs,
  startedAt,
  endedAt,
  segments,
  subagents,
}: {
  text?: string;
  streaming?: boolean;
  phase?: StreamPhase;
  runtimeId?: string | null;
  /** Fallback duration (e.g. tool-span of the run) for hydrated turns. */
  durationMs?: number;
  /** Durable activity window (backend clock, see agentBlockTiming). With
   *  `endedAt` too it gives the finished duration. */
  startedAt?: number;
  endedAt?: number;
  /** When provided, the run renders these interleaved chunks instead of `text`. */
  segments?: readonly ThoughtSegment[];
  /** Roster for tool groups rendered from `segments`. */
  subagents?: readonly SubagentInfo[];
}) {
  const liveElapsed = useThinkingTimer(streaming);
  // A block that starts streaming while its message is on screen fades in;
  // one already there renders settled.
  const enters = useBlockEntrance(streaming);
  if (!text && !segments?.length) return null;

  // Duration is the durable activity window when the blocks carry it;
  // otherwise (legacy turns) the mount-scoped live timer when this block
  // streamed here, or the tool-span for hydrated turns.
  const dur = activityWindowMs(startedAt, endedAt) ?? liveElapsed ?? durationMs;

  const thoughtProse = (chunk: string, chunkStreaming: boolean | undefined, key?: string) => renderThoughtProse(runtimeId, chunk, chunkStreaming, key);

  // One disclosure line, the same box live and settled.
  const items: LineRunItem[] = segments
    ? segments.flatMap((seg): LineRunItem[] => (seg.kind === 'text'
      ? [{ kind: 'text', key: seg.key, text: seg.text }]
      : visibleGroupTools(seg.tools, subagents).map((tool) => ({ kind: 'tool', key: tool.id, tool }))))
    : text ? [{ kind: 'text', key: 'thought', text }] : [];
  // Only hidden plumbing tools and no thought: nothing to say once settled.
  if (!streaming && items.length === 0) return null;
  return (
    <LineRun
      items={items}
      live={!!streaming}
      phase={phase}
      startedAt={startedAt}
      durationMs={dur}
      subagents={subagents}
      renderProse={thoughtProse}
      thoughtStyle={runtimeId === 'codex' ? 'headings' : undefined}
      enter={enters}
      kind="thought"
    />
  );
}

function ThinkingIndicator() {
  // Three bouncing dots — purely a "something is happening" placeholder
  // shown only while the assistant has streaming=true but no blocks/text/
  // thought/tools have arrived yet. Replaces the older "Thinking…" copy
  // which overclaimed what was actually happening (mostly network wait,
  // not reasoning). Reuses the existing bounce-dot @keyframes in index.css.
  // Entrance and exit belong to PendingIndicatorSlot.
  return (
    <div style={{ padding: '6px 0' }} aria-label="Loading" role="status">
      <span className="typing-dot" />
      <span className="typing-dot" style={{ animationDelay: '.15s' }} />
      <span className="typing-dot" style={{ animationDelay: '.3s' }} />
    </div>
  );
}

function PendingDots({ ref }: { ref?: React.Ref<HTMLDivElement> }) {
  const present = useIsPresent();
  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: { duration: DUR.brief } }}
      exit={{ opacity: 0, transition: { duration: DUR.dismiss } }}
      // Leaving dots are no longer a status.
      aria-hidden={present ? undefined : true}
      inert={!present}
    >
      <ThinkingIndicator />
    </motion.div>
  );
}

/**
 * Where the pending dots sit. When the first content replaces them they fade
 * out in place (popped out of the flow, so nothing jumps). Placed before the
 * message's content. Memoized: streamed chunks re-render its parent, not it.
 */
const PendingIndicatorSlot = React.memo(function PendingIndicatorSlot({ show }: { show: boolean }) {
  return (
    // The positioned parent popLayout needs for the leaving dots. Always
    // mounted, so the line chrome's opening-run rule skips it (AgentLineBlocks.css).
    <div className="t-pending-slot" style={{ position: 'relative' }}>
      <AnimatePresence initial={false} mode="popLayout">
        {show && <PendingDots key="pending" />}
      </AnimatePresence>
    </div>
  );
});

/**
 * Under a user message of an ordinary chat whose live session read
 * check-in material on an earlier turn (the route's companionTurn.carriedTaint,
 * w3-fix D17): why its tools ask, once, on the first such message
 * (turnTaintNoteAt). The agent's own conversation draws its route lines itself
 * (CompanionChatTab's afterMessage decoration). The route arrives after the
 * send: under a message sent on screen (`enter`) the note grows in.
 */
function CarriedTaintNote({ note, enter }: { note: TurnTaintNote | null | undefined; enter: boolean }) {
  return (
    <RevealOnShow show={note === 'carried'} enter={enter}>
      <p
        role="note"
        className="terminal-message-turn-note"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4, margin: '4px 0 0', fontFamily: 'var(--ui-font)', fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}
      >
        <LockIcon size="sm" aria-hidden="true" />{TURN_TAINT_LINE.carried}
      </p>
    </RevealOnShow>
  );
}

/**
 * A relayed user message's source line. A follow-up the agent sent
 * (DESIGN-v2 §4: `companionSend`, or any message from its conversation, a
 * check-in, or an earlier assistant conversation: ⌘J's or Scheduled's,
 * which send as ASSISTANT_THREAD_MESSAGE_TITLE) reads "From <name>", says
 * "Sent by <name>", and opens the panel: those conversations live in the
 * hidden workspace, never opened as a pane there. The store is subscribed,
 * so a message drawn before /assistant answered follows once it does
 * (W3-F3-review #6). Any other thread's message names that thread and opens
 * it (ThreadSourceCaption: a reply, a multi-model plan step).
 */
function ThreadMessageSourceLine({ message, freshContext, onMentionClick }: {
  message: Pick<ChatMessage, 'threadMessage' | 'companionSend'>;
  freshContext?: boolean;
  onMentionClick?: (name: string, kind: string, nodeId?: string) => void;
}) {
  const source = message.threadMessage;
  const fromNodeId = source?.fromNodeId ?? '';
  const fromCompanion = useIsCompanionNodeId(fromNodeId);
  if (message.companionSend || isCheckinNodeId(fromNodeId) || fromCompanion
    || source?.fromTitle === ASSISTANT_THREAD_MESSAGE_TITLE) return <CompanionSendSourceLine source={source} />;
  if (!source) return null;
  return <ThreadSourceCaption source={source} freshContext={freshContext} onMentionClick={onMentionClick} />;
}

/** "From <name>", in ThreadSourceCaption's words for a reply or a plan step. */
function CompanionSendSourceLine({ source }: { source?: ThreadMessageSource }) {
  const name = useCompanionName();
  const plan = source?.plan;
  return (
    <div className="terminal-message-thread-source" data-companion-send="" title={plan ? PLAN_SOURCE_TITLE : `Sent by ${name}`}>
      {plan && <span className="mm-plan-caption-icon"><ForkIcon /></span>}
      {source?.kind === 'reply' && !plan ? 'Reply from' : 'From'}{' '}
      <button
        type="button"
        className="terminal-message-thread-link"
        onClick={(event) => {
          // Not a mention: the bubble's own handler would open the hidden conversation as a pane.
          event.stopPropagation();
          openCompanionPanel({ tab: 'chat' });
        }}
      >
        {name}
      </button>
      {plan && planStepCaption(plan)}
    </div>
  );
}

/**
 * Wrap `@name` tokens inside `text` in `<span class="mention-chip">` tags
 * so they render as styled clickable chips. Matches known context names greedily
 * (longest first) so names with spaces resolve correctly.
 *
 * When `nodeMentions` are provided, also wraps `@title` tokens for node mentions
 * with an additional `data-node-id` attribute for click navigation; `pageMentions`
 * (unified pages) do the same with `data-page-id`. remarkLiteralHtml keeps these chips.
 */
export function highlightMentions(
  text: string,
  contextNames: ReadonlySet<string>,
  nodeMentions?: ReadonlyArray<{ label: string; nodeId: string }>,
  pageMentions?: ReadonlyArray<{ label: string; pageId: string }>,
): string {
  return createMentionHighlighter(contextNames, nodeMentions, pageMentions)(text);
}

type MentionChip = { label: string; kind: 'page' | 'node' | 'context'; id?: string };

function mentionChip(matched: string, { kind, id }: MentionChip): string {
  const htmlEsc = matched.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const idEsc = kind === 'page' ? id?.replace(/&/g, '&amp;').replace(/"/g, '&quot;') : id?.replace(/"/g, '&quot;');
  const target = kind === 'context' ? '' : ` data-${kind}-id="${idEsc}"`;
  return `<span class="mention-chip" data-mention="${htmlEsc}" data-mention-kind="${kind}"${target}>@${htmlEsc}</span>`;
}

function createMentionHighlighter(
  contextNames: ReadonlySet<string>,
  nodeMentions?: ReadonlyArray<{ label: string; nodeId: string }>,
  pageMentions?: ReadonlyArray<{ label: string; pageId: string }>,
): (text: string) => string {
  // Keep the original priority: pages, nodes, contexts; longest first within each.
  const entries: MentionChip[] = [
    ...(pageMentions ?? []).map(({ label, pageId }) => ({ label, kind: 'page' as const, id: pageId })).sort((a, b) => b.label.length - a.label.length),
    ...(nodeMentions ?? []).map(({ label, nodeId }) => ({ label, kind: 'node' as const, id: nodeId })).sort((a, b) => b.label.length - a.label.length),
    ...[...contextNames].sort((a, b) => b.length - a.length).map(label => ({ label, kind: 'context' as const })),
  ];
  if (!entries.length) return text => text;
  // A label/id containing @ can introduce another match inside generated chip HTML.
  // Preserve those legacy rewrites, including their ordering, on this rare path.
  if (entries.some(({ label, id }) => label.includes('@') || id?.includes('@'))) {
    const patterns = entries.map(entry => ({ entry, pattern: mentionPattern(entry.label) }));
    return text => {
      if (!text.includes('@')) return text;
      for (const { entry, pattern } of patterns) text = text.replace(pattern, (_full, matched: string) => mentionChip(matched, entry));
      return text;
    };
  }
  // Captures identify the winning entry without case-folding labels ourselves:
  // /iu also equates Unicode forms such as the Kelvin sign and K.
  const alternatives = entries.map(({ label }) => `(${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`);
  const pattern = new RegExp(`(?:^|(?<=\\s))@(?:${alternatives.join('|')})(?=\\s|[,;:!?）)}\\]"]|$)`, 'giu');
  return text => {
    if (!text.includes('@')) return text;
    return text.replace(pattern, (_full, ...captures: unknown[]) => {
      const index = entries.findIndex((_entry, i) => captures[i] !== undefined);
      return mentionChip(captures[index] as string, entries[index]);
    });
  };
}

/**
 * Display-time markdown prep for USER message text. Chat line breaks are
 * literal `\n` (Shift+Enter, pasted email bodies), but markdown collapses a
 * single newline into a space — so suffix every plain line with the two-space
 * hard-break marker. Lines inside fenced code blocks stay verbatim (trailing
 * spaces there would leak into the code), and blank lines already separate
 * paragraphs. `m.text` itself is never modified — copy/edit/retry keep the
 * exact typed characters.
 */
export function userTextToMarkdown(text: string): string {
  const lines = text.split('\n');
  let fence: MarkdownFence | null = null;
  return lines
    .map((line, i) => {
      if (fence) {
        if (closesFence(line, fence)) fence = null;
        return line;
      }
      fence = openingFence(line.trimStart());
      if (fence || i === lines.length - 1 || line.trim() === '') return line;
      // A break before a blank line is meaningless (the blank line already
      // ends the paragraph) — keep those lines byte-identical.
      if (lines[i + 1].trim() === '') return line;
      return `${line}  `;
    })
    .join('\n');
}

/** A user message shows its text as written, `<tags>` included; its CR, task and ticket links are smart links. */
const USER_FEATURES: import('../MarkdownContent').MarkdownFeatureProfile = {
  literalHtml: true,
};

/** A user message whose @mentions open on click: its chips are buttons. */
const USER_MENTION_FEATURES: import('../MarkdownContent').MarkdownFeatureProfile = {
  ...USER_FEATURES,
  mentionButtons: true,
};

/** Feature profile for answer-segment Markdown: enables table controls
 *  (copy / download / fullscreen toolbar + auto-measure-then-lock column
 *  widths to prevent reflow during streaming), draws Mermaid fences, and
 *  renders CR, task and ticket links as smart links. */
const ANSWER_FEATURES: import('../MarkdownContent').MarkdownFeatureProfile = {
  mermaid: true,
  answerUi: true,
  tableControls: true,
};

function renderSegments(
  segments: ReturnType<typeof useVisibleStream>['segments'],
  isDark: boolean,
  subagents?: readonly SubagentInfo[],
  opts?: {
    streamingMarkdownBlocks?: boolean;
    /** The last segment is the newest content of a streaming turn. */
    liveTail?: boolean;
    runTarget?: CodeBlockRunTarget | null;
    /** The message and run the text is in: with the segment it scopes each ```ui program (answerUiScope). */
    answerUiScope?: string;
  },
) {
  let chipIdx = 0;
  const lastTextIndex = opts?.streamingMarkdownBlocks
    ? segments.reduce((last, seg, index) => (seg.kind === 'text' ? index : last), -1)
    : -1;
  const useStreamingBlocks = lastTextIndex >= 0 && streamingMarkdownBlocksEnabled();
  const scoped = (segmentIndex: number, key: string, node: React.ReactNode) => opts?.answerUiScope
    ? <AnswerUiScopeContext.Provider key={key} value={`${opts.answerUiScope}:${segmentIndex}`}>{node}</AnswerUiScopeContext.Provider>
    : node;
  return segments.map((seg, segmentIndex) => {
    if (seg.kind === 'text') {
      if (useStreamingBlocks && segmentIndex === lastTextIndex) {
        return scoped(segmentIndex, `text-${chipIdx}`, (
          <React.Suspense
            key={`text-${chipIdx}`}
            fallback={(
              <MarkdownContent
                text={seg.text}
                size="sm"
                className={isDark ? 'prose-invert' : ''}
                revealTailChars={seg.revealTailChars}
                features={ANSWER_FEATURES}
              />
            )}
          >
            <StreamingMarkdownContent
              text={seg.text}
              size="sm"
              className={isDark ? 'prose-invert' : ''}
              revealTailChars={seg.revealTailChars}
              features={ANSWER_FEATURES}
            />
          </React.Suspense>
        ));
      }
      return scoped(segmentIndex, `text-${chipIdx}`, (
        <CodeBlockRunContext.Provider key={`text-${chipIdx}`} value={opts?.streamingMarkdownBlocks || seg.revealTailChars ? null : opts?.runTarget ?? null}>
        <MarkdownContent
          text={seg.text}
          size="sm"
          className={isDark ? 'prose-invert' : ''}
          revealTailChars={seg.revealTailChars}
          features={ANSWER_FEATURES}
        />
        </CodeBlockRunContext.Provider>
      ));
    }
    if (seg.kind === 'user-input') {
      chipIdx += 1;
      return <InlineUserInputSegment key={seg.interaction?.interactionId ?? `ui-${seg.requestId}`} requestId={seg.requestId} interaction={seg.interaction} />;
    }
    chipIdx += 1;
    return (
      <ToolCallGroup
        key={seg.tools[0].id}
        tools={seg.tools}
        subagents={subagents}
        live={!!opts?.liveTail && segmentIndex === segments.length - 1}
      />
    );
  });
}

function toolMap(toolCalls: readonly ToolCallState[]): Map<string, ToolCallState> {
  return new Map(toolCalls.map((tool) => [tool.id, tool]));
}

function relevantTools(blocks: readonly AssistantBlock[], toolsById: ReadonlyMap<string, ToolCallState>): ToolCallState[] {
  return blocks.flatMap((block): ToolCallState[] => {
    if (block.kind !== 'tool') return [];
    const tool = toolsById.get(block.toolCallId);
    return tool ? [tool] : [];
  });
}

interface AnswerRunViewProps {
  blocks: AssistantBlock[];
  tools: ToolCallState[];
  incomingCarry?: SentinelCarry;
  isDark: boolean;
  subagents?: readonly SubagentInfo[];
  runtimeId?: string | null;
  onSmoothingChange?: (isSmoothing: boolean) => void;
  /** This run is the newest content of a streaming turn (ToolCallGroup `live`). */
  liveTail?: boolean;
  /** The message and run, which name the run's ```ui programs. */
  answerUiScope?: string;
}

function AnswerRunViewInner({
  blocks,
  tools,
  incomingCarry,
  isDark,
  subagents,
  runtimeId,
  onSmoothingChange,
  liveTail,
  answerUiScope,
}: AnswerRunViewProps) {
  const toolsById = useMemo(() => toolMap(tools), [tools]);
  const { segments, isSmoothing } = useAnswerRunStream(blocks, toolsById, incomingCarry, runtimeId);
  const streaming = blocks.some((b) => b.kind === 'answer' && b.streaming);
  const turnLive = useContext(MarkdownTableLiveContext);
  const runTarget = useContext(AnswerRunTargetContext);
  // Update follow-up visibility before paint, including a short answer whose
  // final text and metadata arrive together while the parent still sees false.
  useLayoutEffect(() => {
    onSmoothingChange?.(isSmoothing);
  }, [isSmoothing, onSmoothingChange]);
  return (
    <MarkdownTableLiveContext.Provider value={turnLive || streaming || isSmoothing}>
      {renderSegments(segments, isDark, subagents, { streamingMarkdownBlocks: streaming || isSmoothing, liveTail, runTarget, answerUiScope })}
    </MarkdownTableLiveContext.Provider>
  );
}

const AnswerRunView = React.memo(AnswerRunViewInner, (prev, next) =>
  sameBlockRefs(prev.blocks, next.blocks) &&
  sameToolRefs(prev.tools, next.tools) &&
  carryEqual(prev.incomingCarry, next.incomingCarry) &&
  prev.isDark === next.isDark &&
  prev.subagents === next.subagents &&
  prev.runtimeId === next.runtimeId &&
  prev.onSmoothingChange === next.onSmoothingChange &&
  prev.liveTail === next.liveTail &&
  prev.answerUiScope === next.answerUiScope,
);

/* ── Agent-run clustering ──
   Consecutive thinking runs and tool-only answer runs merge into ONE agent
   block: a single thought line whose body interleaves thought prose and
   tool groups in stream order. Answer runs with visible text break clusters. */

type RenderCluster =
  | { kind: 'agent'; id: string; runs: AssistantRun[] }
  | { kind: 'run'; run: AssistantRun };

const isAgentRun = (run: AssistantRun) => run.kind === 'thinking' || isClusterableAnswerRun(run);

/** True when the agent-run stretch starting at `from` and walking by `step`
 *  contains a thinking run, i.e. it renders as an agent block. */
function agentStretchHasThinking(runs: readonly AssistantRun[], from: number, step: 1 | -1): boolean {
  for (let i = from; i >= 0 && i < runs.length && isAgentRun(runs[i]); i += step) {
    if (runs[i].kind === 'thinking') return true;
  }
  return false;
}

/** Tool blocks (and blank answer fragments between them) at one edge of a run.
 *  Returns how many blocks to peel; 0 unless a visible tool is among them, so
 *  hidden metadata tools never turn a "Thoughts" block into "Worked". */
function edgeToolBlockCount(
  blocks: readonly AssistantBlock[],
  fromEnd: boolean,
  byId: ReadonlyMap<string, ToolCallState>,
): number {
  let count = 0;
  let visibleTool = false;
  for (let k = 0; k < blocks.length; k++) {
    const block = blocks[fromEnd ? blocks.length - 1 - k : k];
    if (block.kind === 'tool') {
      const tool = byId.get(block.toolCallId);
      if (tool && !isHiddenInternalTool(tool.title)) visibleTool = true;
    } else if (!(block.kind === 'answer' && !block.rawText?.trim())) {
      break;
    }
    count++;
  }
  return visibleTool ? count : 0;
}

/**
 * An answer run's prose and its tool calls share one run, so tools the agent
 * ran right after saying what it would do ("Checking first:") sat in a
 * separate group next to the following thought block. Split such edge tools
 * off as tool-only runs when the neighbouring stretch forms an agent block,
 * so clusterAgentRuns merges them into it. Prose keeps the run's id and carry:
 * tool blocks contribute no text to sentinel projection.
 */
function detachEdgeTools(
  runs: AssistantRun[],
  byId: ReadonlyMap<string, ToolCallState>,
): AssistantRun[] {
  const out: AssistantRun[] = [];
  runs.forEach((run, i) => {
    if (run.kind !== 'answer' || isClusterableAnswerRun(run)) {
      out.push(run);
      return;
    }
    let { blocks } = run;
    const lead = agentStretchHasThinking(runs, i - 1, -1) ? edgeToolBlockCount(blocks, false, byId) : 0;
    const leading = blocks.slice(0, lead);
    blocks = blocks.slice(lead);
    const trail = agentStretchHasThinking(runs, i + 1, 1) ? edgeToolBlockCount(blocks, true, byId) : 0;
    const trailing = blocks.slice(blocks.length - trail);
    blocks = blocks.slice(0, blocks.length - trail);
    if (leading.length > 0) out.push({ id: leading[0].id, kind: 'answer', blocks: leading });
    out.push(leading.length > 0 || trailing.length > 0 ? { ...run, blocks } : run);
    if (trailing.length > 0) out.push({ id: trailing[0].id, kind: 'answer', blocks: trailing });
  });
  return out;
}

function clusterAgentRuns(runs: AssistantRun[]): RenderCluster[] {
  const out: RenderCluster[] = [];
  let buf: AssistantRun[] = [];
  const flush = () => {
    if (buf.length === 0) return;
    if (buf.some((r) => r.kind === 'thinking')) {
      out.push({ kind: 'agent', id: buf[0].id, runs: buf });
    } else {
      // Tool-only answer runs with no thinking neighbours keep their plain
      // rendering — a thought header with zero thoughts would be a lie.
      for (const r of buf) out.push({ kind: 'run', run: r });
    }
    buf = [];
  };
  for (const run of runs) {
    if (run.kind === 'thinking' || isClusterableAnswerRun(run)) {
      buf.push(run);
    } else {
      flush();
      out.push({ kind: 'run', run });
    }
  }
  flush();
  return out;
}

type StreamPhase = 'thinking' | 'working' | 'done';

interface AgentClusterViewProps {
  runs: AssistantRun[];
  tools: ToolCallState[];
  streaming: boolean;
  phase: StreamPhase;
  subagents?: readonly SubagentInfo[];
  runtimeId?: string | null;
  /** Durable activity window, forwarded to TermThoughtBlock. */
  startedAt?: number;
  endedAt?: number;
}

function AgentClusterViewInner({
  runs, tools, streaming, phase, subagents, runtimeId, startedAt, endedAt,
}: AgentClusterViewProps) {
  const toolsById = useMemo(() => toolMap(tools), [tools]);
  const segments = useMemo(() => {
    const out: ThoughtSegment[] = [];
    for (const run of runs) {
      for (const block of run.blocks) {
        if (block.kind === 'thinking') {
          if (!block.rawText) continue;
          const last = out[out.length - 1];
          // Adjacent thinking blocks are stream fragments of one thought:
          // concatenate raw.
          if (last?.kind === 'text') last.text += block.rawText;
          else out.push({ key: block.id, kind: 'text', text: block.rawText });
        } else if (block.kind === 'tool') {
          const tool = toolsById.get(block.toolCallId);
          if (!tool) continue;
          const last = out[out.length - 1];
          if (last?.kind === 'tools') last.tools.push(tool);
          else out.push({ key: block.id, kind: 'tools', tools: [tool] });
        }
      }
    }
    return out;
  }, [runs, toolsById]);
  const spanMs = useMemo(() => toolSpanMs(tools), [tools]);
  return (
    <TermThoughtBlock
      segments={segments}
      streaming={streaming}
      phase={phase}
      runtimeId={runtimeId}
      durationMs={spanMs}
      startedAt={startedAt}
      endedAt={endedAt}
      subagents={subagents}
    />
  );
}

function sameRunRefs(a: AssistantRun[], b: AssistantRun[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || !sameBlockRefs(a[i].blocks, b[i].blocks)) return false;
  }
  return true;
}

const AgentClusterView = React.memo(AgentClusterViewInner, (prev, next) =>
  sameRunRefs(prev.runs, next.runs) &&
  sameToolRefs(prev.tools, next.tools) &&
  prev.streaming === next.streaming &&
  prev.phase === next.phase &&
  prev.subagents === next.subagents &&
  prev.runtimeId === next.runtimeId &&
  prev.startedAt === next.startedAt &&
  prev.endedAt === next.endedAt,
);

function LegacyAssistantBody({
  m,
  isDark,
  subagents,
  runtimeId,
  onSmoothingChange,
}: {
  m: ChatMessage;
  isDark: boolean;
  subagents?: readonly SubagentInfo[];
  runtimeId?: string | null;
  onSmoothingChange?: (isSmoothing: boolean) => void;
}) {
  const { segments, isSmoothing } = useVisibleStream(m, runtimeId);
  const runTarget = useContext(AnswerRunTargetContext);
  useLayoutEffect(() => {
    onSmoothingChange?.(isSmoothing);
  }, [isSmoothing, onSmoothingChange]);
  return (
    <MarkdownTableLiveContext.Provider value={!!m.streaming || isSmoothing}>
      {renderSegments(segments, isDark, subagents, { streamingMarkdownBlocks: !!m.streaming || isSmoothing, runTarget, answerUiScope: m.id })}
    </MarkdownTableLiveContext.Provider>
  );
}

interface BlockAssistantRunsProps {
  m: ChatMessage;
  isDark: boolean;
  showThoughts: boolean;
  subagents?: readonly SubagentInfo[];
  runtimeId?: string | null;
  onSmoothingChange?: (isSmoothing: boolean) => void;
  hidePendingIndicator?: boolean;
  /** The block sets this reply has drawn (BlockAssistantBody's): only one that arrives on screen enters. */
  drawnBlockSets?: DrawnBlockSets;
}

/**
 * The assistant body, cut into stretches where messages were steered in. A
 * finished turn folds each stretch's work (BlockAssistantStretch): once the
 * turn is over, not just its visible answer (`turnActive`), the answer has
 * finished revealing and no background agent it started still runs.
 */
function BlockAssistantBody({ turnActive, turnDurationMs, showSteps, steers: replySteers, m: message, ...rest }: BlockAssistantRunsProps & {
  turnActive: boolean;
  /** Settings › Experimental › Steps for longer work: a reply that lists its steps draws them as a card. */
  showSteps?: boolean;
  /** The turn's duration from its usage summary, when known. */
  turnDurationMs?: number;
  /** Messages steered into the turn, shown where they arrived (steerPlacement). */
  steers?: readonly SteerInterjection[];
}) {
  // A finished show_blocks call whose blocks the reply draws, or a workflow call whose card it has, has no row: the card says what it did.
  const shownBlocks = useMemo(
    () => withoutWorkflowCardCalls(withoutDrawnBlocksCalls(message.blocks, message.toolCalls), message.toolCalls),
    [message.blocks, message.toolCalls],
  );
  const m = useMemo(() => (shownBlocks === message.blocks ? message : { ...message, blocks: shownBlocks }), [message, shownBlocks]);
  // A steered message counts the reply's own blocks above it, a hidden row too: it stays under the same ones.
  const steers = useMemo(() => steersAmong(replySteers, message.blocks, shownBlocks), [replySteers, message.blocks, shownBlocks]);
  // The body is drawn with the reply's first block, before a block set can come: the sets it holds now were here
  // already (a reload, a thread opened while its turn runs, a remount), and only a set added from here on enters.
  // The turn's fold and its stretches between steered messages draw the sets again under new parents; this record
  // stays and keeps them settled (MO-01).
  const [drawnBlockSets] = useState(() => heldBlockSets(message.blocks));
  const props = { ...rest, m, drawnBlockSets };
  const { subagents, onSmoothingChange } = props;
  const [smoothing, setSmoothing] = useState(false);
  const reportSmoothing = useCallback((isSmoothing: boolean) => {
    setSmoothing(isSmoothing);
    onSmoothingChange?.(isSmoothing);
  }, [onSmoothingChange]);
  const settled = !turnActive && !smoothing && !subagents?.some(isSubagentActive);
  const previousSegments = useRef<ReplySegment[] | undefined>(undefined);
  const segments = useMemo(() => {
    const next = steers?.length ? splitReplyAtSteers(m.blocks ?? [], steers, previousSegments.current) : undefined;
    previousSegments.current = next;
    return next;
  }, [m.blocks, steers]);
  // Only the last stretch is live; each one before a steered message is done.
  const stretches = useMemo(() => segments?.map((segment, k) => (k === segments.length - 1
    ? { ...m, blocks: segment.blocks }
    : { ...m, blocks: segment.blocks, streaming: false })), [m, segments]);
  if (!segments || !stretches) {
    // Keyed like the first stretch, so the body stays mounted when a message is steered in.
    return <BlockAssistantStretch key="head" {...props} showSteps={showSteps} settled={settled} turnDurationMs={turnDurationMs} onSmoothingChange={reportSmoothing} />;
  }
  const last = segments.length - 1;
  return (
    <>
      {segments.flatMap((segment, k) => {
        const shown = segment.blocks.length > 0 || k === last;
        // Each stretch after the first is keyed by the steered message above it, which never moves.
        const key = k === 0 ? 'head' : `after:${segments[k - 1].steerId}`;
        return [
          shown && (
            <BlockAssistantStretch
              key={key}
              {...props}
              m={stretches[k]}
              showSteps={showSteps}
              steered={k > 0}
              settled={settled}
              onSmoothingChange={k === last ? reportSmoothing : undefined}
              hidePendingIndicator={k === last ? props.hidePendingIndicator : true}
            />
          ),
          segment.steerId && <SteerSlot key={`steer:${segment.steerId}`} id={segment.steerId} />,
        ];
      })}
    </>
  );
}

/** A steered message inside its reply, rendered by the list that placed it. */
function SteerSlot({ id }: { id: string }) {
  const content = useContext(SteerSlotContext)?.(id);
  return content ? <div className="terminal-steer-interjection">{content}</div> : null;
}

const letters = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '');

/** The reader is on a passage of this message that its final answer does not hold. */
function readsWork(reading: PaneReading | null, messageId: string, final: readonly AssistantBlock[]): boolean {
  const at = reading?.position.current;
  if (!at?.block || at.atEnd || at.frame?.dataset.msgId !== messageId) return false;
  const passage = letters(passageStart(at.block)).slice(0, 24);
  return !!passage && !letters(final.map((block) => (block.kind === 'answer' ? block.rawText : '')).join('')).includes(passage);
}

/**
 * One stretch of the assistant body (all of it without steered messages). A
 * finished stretch folds its work into one LineWorkFold row above its final
 * answer (workFold.splitFinishedTurn); one whose agent listed its steps draws
 * its work in their card, live and finished (StepsStretch).
 */
function BlockAssistantStretch({ settled, turnDurationMs, showSteps, steered = false, ...props }: BlockAssistantRunsProps & {
  settled: boolean;
  turnDurationMs?: number;
  showSteps?: boolean;
  /** It follows a message steered in. */
  steered?: boolean;
}) {
  const { m, showThoughts, subagents, onSmoothingChange } = props;
  const reading = useContext(PaneReadingContext);
  const live = !!m.streaming;
  const steps = useMemo(
    () => (showSteps ? splitSteps(m.blocks, m.toolCalls, { live, steered, subagents }) : null),
    [showSteps, m.blocks, m.toolCalls, live, steered, subagents],
  );
  const split = useMemo(
    () => (settled && !steps ? splitFinishedTurn(m.blocks, m.toolCalls, showThoughts) : null),
    [settled, steps, m.blocks, m.toolCalls, showThoughts],
  );
  const parts = useMemo(() => split && {
    work: { ...m, blocks: split.work },
    lifted: { ...m, blocks: split.lifted },
    final: { ...m, blocks: split.final },
  }, [m, split]);
  const durationMs = useMemo(() => {
    if (!split || turnDurationMs != null) return turnDurationMs;
    const span = activityWindow(m.blocks ?? [], toolMap(m.toolCalls));
    return activityWindowMs(span.startedAt, span.endedAt);
  }, [split, turnDurationMs, m.blocks, m.toolCalls]);
  if (steps) return <StepsStretch {...props} split={steps} settled={settled} turnDurationMs={turnDurationMs} />;
  if (!split || !parts) return <BlockAssistantRuns {...props} />;
  const findWork: FindProbe = (query) => split.tools.some(query.tool) || query.answers(split.work);
  return (
    <>
      {/* Work the reader is in stays open under them as the turn ends. */}
      <LineWorkFold foldKey={`${m.id}:${split.tools[0]?.id}`} startOpen={() => readsWork(reading, m.id, split.final)} tools={split.tools} notes={split.notes} durationMs={durationMs} subagents={subagents} find={findWork}>
        <BlockAssistantRuns {...props} m={parts.work} onSmoothingChange={undefined} />
      </LineWorkFold>
      {split.lifted.length > 0 && <BlockAssistantRuns {...props} m={parts.lifted} onSmoothingChange={undefined} />}
      <BlockAssistantRuns {...props} m={parts.final} onSmoothingChange={onSmoothingChange} />
    </>
  );
}

/** What the agent says between two calls of a step: the answer's Markdown at a step's size. */
function renderRemark(text: string, streaming: boolean) {
  const prose = { text, size: 'xs', features: ANSWER_FEATURES } as const;
  const settled = <MarkdownContent {...prose} />;
  if (!streaming || !streamingMarkdownBlocksEnabled()) return settled;
  return <React.Suspense fallback={settled}><StreamingMarkdownContent {...prose} /></React.Suspense>;
}

/** A stretch whose agent listed its steps: their card, and the answer under it (stepParts.ts). */
function StepsStretch({ split, settled, turnDurationMs, ...props }: BlockAssistantRunsProps & {
  split: StepSplit;
  settled: boolean;
  turnDurationMs?: number;
}) {
  const { m, showThoughts, subagents, runtimeId } = props;
  const reading = useContext(PaneReadingContext);
  const toolsById = useMemo(() => toolMap(m.toolCalls), [m.toolCalls]);
  const worked = useMemo(() => activityWindow(m.blocks ?? [], toolsById), [m.blocks, toolsById]);
  const parts = useMemo(() => ({
    above: { ...m, blocks: split.above, streaming: false },
    lifted: { ...m, blocks: split.lifted },
    rest: { ...m, blocks: split.rest },
  }), [m, split]);
  return (
    <>
      {split.above.length > 0 && <BlockAssistantRuns {...props} m={parts.above} onSmoothingChange={undefined} />}
      <StepsCard
        foldKey={`${m.id}:${split.id}`}
        split={split}
        toolsById={toolsById}
        live={!!m.streaming}
        settled={settled}
        startedAt={worked.startedAt}
        durationMs={turnDurationMs ?? activityWindowMs(worked.startedAt, worked.endedAt)}
        showThoughts={showThoughts}
        subagents={subagents}
        readsCard={() => readsWork(reading, m.id, split.rest)}
        renderThought={(text, streaming, key) => renderThoughtProse(runtimeId, text, streaming, key)}
        renderRemark={renderRemark}
        thoughtStyle={runtimeId === 'codex' ? 'headings' : undefined}
      />
      {split.lifted.length > 0 && <BlockAssistantRuns {...props} m={parts.lifted} onSmoothingChange={undefined} hidePendingIndicator />}
      {/* Always there: with no answer yet it says nothing is still being revealed. */}
      <BlockAssistantRuns {...props} m={parts.rest} hidePendingIndicator />
    </>
  );
}

function BlockAssistantRuns({
  m,
  isDark,
  showThoughts,
  subagents,
  runtimeId,
  onSmoothingChange,
  hidePendingIndicator,
  drawnBlockSets,
}: BlockAssistantRunsProps) {
  const motionScope = useContext(MessageMotionContext);
  const runs = useMemo(() => splitAssistantRuns(m.blocks), [m.blocks]);
  const byId = useMemo(() => toolMap(m.toolCalls), [m.toolCalls]);
  const clusters = useMemo(
    // With thoughts hidden there is no agent block to join; keep tools
    // under the prose that introduced them.
    () => clusterAgentRuns(showThoughts ? detachEdgeTools(runs, byId) : runs),
    [runs, showThoughts, byId],
  );
  // Backward scans (no array copy). `runs` is rebuilt every chunk as blocks
  // grow, so the old [...runs].reverse().find() copied+reversed on every
  // streamed token of the actively-rendering message.
  // Tool-only answer runs never smooth (no text) — the callback targets the
  // last answer run that can actually stream prose.
  const tailAnswerRunId = useMemo(() => {
    for (let i = runs.length - 1; i >= 0; i--) {
      if (runs[i].kind === 'answer' && !isClusterableAnswerRun(runs[i])) return runs[i].id;
    }
    return undefined;
  }, [runs]);
  const liveThinkingId = useMemo(() => {
    for (let i = runs.length - 1; i >= 0; i--) {
      const run = runs[i];
      if (run.kind === 'thinking' && run.blocks.some((b) => b.kind === 'thinking' && b.streaming)) {
        return run.id;
      }
    }
    return undefined;
  }, [runs]);
  useLayoutEffect(() => {
    if (!tailAnswerRunId) onSmoothingChange?.(false);
  }, [onSmoothingChange, tailAnswerRunId]);
  return (
    <>
      <PendingIndicatorSlot show={!!m.streaming && !hidePendingIndicator && blocksShowNothing(m.blocks ?? [])} />
      {clusters.map((cluster, clusterIndex) => {
        const following = clusters[clusterIndex + 1];
        const nextBlock = following
          ? (following.kind === 'agent' ? following.runs[0]?.blocks[0] : following.run.blocks[0])
          : undefined;
        if (cluster.kind === 'agent') {
          const clusterTools = cluster.runs.flatMap((r) => relevantTools(r.blocks, byId));
          if (!showThoughts) {
            // Thought prose is hidden, but tool activity from answer-section
            // runs stays visible — parity with the un-clustered rendering.
            const lastRun = cluster.runs[cluster.runs.length - 1];
            return cluster.runs.filter(isClusterableAnswerRun).map((run) => (
              <AnswerRunView
                key={run.id}
                blocks={run.blocks}
                tools={relevantTools(run.blocks, byId)}
                incomingCarry={run.incomingCarry}
                isDark={isDark}
                subagents={subagents}
                runtimeId={runtimeId}
                answerUiScope={`${m.id}:${run.id}`}
                liveTail={!!m.streaming && clusterIndex === clusters.length - 1 && run === lastRun}
              />
            ));
          }
          // Keep the block live (tail body visible) while thought tokens or
          // one of its tools are active. Also keep the tail agent cluster live
          // during a between-steps gap: its "Working…" header is then the only
          // liveness signal (StreamActivityIndicator defers to it via
          // tailRunsFormAgentCluster). Once a later answer/image run exists,
          // this cluster is no longer the tail and remains completed.
          const isTailAgentCluster = clusterIndex === clusters.length - 1;
          const isThinking =
            isTailAgentCluster && cluster.runs.some((r) => r.id === liveThinkingId);
          const isTooling =
            isTailAgentCluster &&
            !isThinking &&
            !!m.streaming &&
            clusterTools.some((t) => isRunningStatus(t.status));
          const isBetweenSteps =
            isTailAgentCluster &&
            !isThinking &&
            !isTooling &&
            !!m.streaming;
          const active = isThinking || isTooling || isBetweenSteps;
          const phase: StreamPhase = isThinking ? 'thinking' : active ? 'working' : 'done';
          const activity = activityWindow(cluster.runs.flatMap((r) => r.blocks), byId, nextBlock);
          return (
            <AgentClusterView
              key={cluster.id}
              runs={cluster.runs}
              tools={clusterTools}
              streaming={active}
              phase={phase}
              subagents={subagents}
              runtimeId={runtimeId}
              startedAt={activity.startedAt}
              endedAt={activity.endedAt}
            />
          );
        }
        const run = cluster.run;
        const tools = relevantTools(run.blocks, byId);
        if (run.kind === 'image') {
          return <ImageBlockView key={run.id} blocks={run.blocks} live={!!m.streaming} drawn={motionScope?.drawnImages} />;
        }
        if (run.kind === 'blocks') {
          return <ChatBlocksView key={run.id} blocks={run.blocks} messageId={m.id} live={!!m.streaming} drawn={drawnBlockSets} />;
        }
        return (
          <AnswerRunView
            key={run.id}
            blocks={run.blocks}
            tools={tools}
            incomingCarry={run.incomingCarry}
            isDark={isDark}
            subagents={subagents}
            runtimeId={runtimeId}
            onSmoothingChange={run.id === tailAnswerRunId ? onSmoothingChange : undefined}
            answerUiScope={`${m.id}:${run.id}`}
            liveTail={!!m.streaming && clusterIndex === clusters.length - 1}
          />
        );
      })}
    </>
  );
}

// User messages taller than this many lines collapse behind a "Show more"
// toggle with a fade-out gradient. Measured against the content's computed
// line-height so it tracks the (slider-driven) message font size.
const USER_COLLAPSE_MAX_LINES = 8;

// A collapsed message fades out at its clamp instead of cutting off. A mask
// on the clamped content, not a gradient of the bubble's colour painted over
// it: the bubble is a translucent lift over whatever it sits on
// (--term-user-bubble-bg), so there is no one colour to fade into.
const COLLAPSE_FADE_EM = 2.6;
const COLLAPSE_FADE = `linear-gradient(to bottom, black calc(100% - ${COLLAPSE_FADE_EM}em), transparent)`;

/** "Show more" under a long user message, and the plan messages' Show toggles. */
const USER_TEXT_TOGGLE_STYLE: React.CSSProperties = {
  marginTop: 4,
  padding: 0,
  border: 'none',
  background: 'transparent',
  cursor: 'pointer',
  fontFamily: 'var(--ui-font)',
  fontSize: 'var(--fs-md)',
  letterSpacing: 'var(--ls-wide)',
};

/**
 * The long-message height tween (TR-18), shared by Show more and a review
 * prompt's Show all: the body switches between a short form `shutHeight()`
 * tall and its full height. Call the returned `measure` on the click, before
 * `expanded` changes: it reads the height to start from, or returns false when
 * nothing will tween (no short height yet, reduced motion). A tween that
 * shuts calls `onShut` when it ends, so the short form can take over then.
 */
function useToggleHeightTween(
  contentRef: React.RefObject<HTMLDivElement | null>,
  expanded: boolean,
  shutHeight: () => number | null,
  onShut: () => void,
  /** Set when find opened it: it opens at once and scrolls nothing (find scrolls to its match). */
  quietRef?: React.RefObject<boolean>,
  onOpened?: () => void,
): () => boolean {
  const reduceMotion = useReducedMotionConfig() ?? false;
  /** The height a toggle starts from, measured on the click. */
  const toggleFromRef = useRef<number | null>(null);
  const heightMotionRef = useRef<{ stop: () => void } | null>(null);

  const measure = () => {
    const el = contentRef.current;
    heightMotionRef.current?.stop();
    heightMotionRef.current = null;
    const from = el && shutHeight() != null && !reduceMotion ? el.getBoundingClientRect().height : null;
    toggleFromRef.current = from;
    return from !== null;
  };

  // Open 260ms / shut 160ms. Hand-written (skipped under reduced motion).
  // The first frame lands in the click's own commit, 1px past the start, so
  // the transcript height changes there and TPane leaves follow mode, as it
  // did when the clamp just snapped. Opening then scrolls the text into view;
  // shutting scrolls nothing back.
  useLayoutEffect(() => {
    const el = contentRef.current;
    const from = toggleFromRef.current;
    toggleFromRef.current = null;
    const quiet = quietRef?.current;
    if (quietRef) quietRef.current = false;
    if (!el || quiet) return;
    const smooth = !reduceMotion && !MotionGlobalConfig.skipAnimations;
    const clampHeight = shutHeight();
    if (from === null || clampHeight == null) {
      if (expanded) revealOpened(el, smooth);
      return;
    }
    const to = expanded ? el.scrollHeight : clampHeight;
    const start = expanded ? from + 1 : Math.max(clampHeight, from - 1);
    el.style.overflow = 'hidden';
    el.style.height = `${start}px`;
    // Written by hand, with a guard: an element animation can write its last
    // frame after onComplete, which would leave a fixed height behind.
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      heightMotionRef.current = null;
      el.style.height = '';
      el.style.overflow = '';
      if (!expanded) onShut();
      // At the end of the transcript there was no room to scroll into until now.
      else {
        onOpened?.();
        revealOpened(el, smooth);
      }
    };
    heightMotionRef.current = animate(start, to, {
      duration: expanded ? DUR.expand : DUR.collapse,
      ease: EASE.drawer,
      onUpdate: (h) => {
        if (!done) el.style.height = `${h}px`;
      },
      onComplete: finish,
    });
    if (expanded) revealOpened(el, smooth, el.getBoundingClientRect().top + to);
    // The short height is read, not watched: a re-measure must not restart this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded]);
  useEffect(() => () => heightMotionRef.current?.stop(), []);
  return measure;
}

/**
 * Clamps long user message bodies to USER_COLLAPSE_MAX_LINES with a bottom
 * fade + "Show more"/"Show less" toggle. Measurement uses scrollHeight (which
 * ignores the max-height clamp) against `lineHeight * MAX_LINES`, re-run via a
 * ResizeObserver so wrapping changes (pane resize, font slider) stay correct.
 */
function CollapsibleUserText({
  contentKey,
  children,
}: {
  contentKey: string;
  children: React.ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const contentId = React.useId();
  const [overflowing, setOverflowing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [clampHeight, setClampHeight] = useState<number | null>(null);
  // The clamp style is on. Expanding drops it at once; collapsing keeps it
  // off until the height has come down to it.
  const [clamping, setClamping] = useState(true);
  const openedByFindRef = useRef(false);
  const [opening, setOpening] = useState(false);
  const measure = useToggleHeightTween(contentRef, expanded, () => clampHeight, () => setClamping(true), openedByFindRef, () => setOpening(false));

  const toggle = () => {
    const tweens = measure();
    const next = !expanded;
    setOpening(next && tweens);
    setExpanded(next);
    if (next || !tweens) setClamping(!next);
  };

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const measure = () => {
      // A pane mounted at zero width makes every message look overflowing;
      // the observer measures again once the content has a width.
      if (el.clientWidth === 0) return;
      const cs = window.getComputedStyle(el);
      let lineHeight = parseFloat(cs.lineHeight);
      if (!Number.isFinite(lineHeight) || lineHeight <= 0) {
        lineHeight = (parseFloat(cs.fontSize) || 14) * 1.6;
      }
      const threshold = Math.round(lineHeight * USER_COLLAPSE_MAX_LINES);
      // scrollHeight reports the full content height regardless of the clamp,
      // so this stays stable across the collapsed/expanded toggle (no loop).
      const isOver = el.scrollHeight > threshold + 2;
      setOverflowing(isOver);
      setClampHeight(isOver ? threshold : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [contentKey]);

  const collapsed = overflowing && !expanded;
  // Find visits a match the clamp cuts off or fades out: the message opens.
  useFindReveal(contentRef, collapsed, (range) => {
    const el = contentRef.current;
    if (!el) return false;
    const fade = COLLAPSE_FADE_EM * (parseFloat(getComputedStyle(el).fontSize) || 0);
    if (range.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom - fade) return false;
    openedByFindRef.current = true;
    setExpanded(true);
    setClamping(false);
  });

  return (
    <div style={{ position: 'relative' }}>
      <div
        ref={contentRef}
        id={contentId}
        style={{
          position: 'relative',
          ...(collapsed || opening ? { maskImage: COLLAPSE_FADE, WebkitMaskImage: COLLAPSE_FADE } : null),
          ...(collapsed && clamping && clampHeight != null
            ? { maxHeight: clampHeight, overflow: 'hidden' }
            : null),
        }}
      >
        {children}
      </div>
      {overflowing && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            toggle();
          }}
          className="t-hover-fg t-user-text-toggle"
          aria-expanded={expanded}
          aria-controls={contentId}
          style={USER_TEXT_TOGGLE_STYLE}
        >
          <LabelSwap k={expanded ? 'less' : 'more'}>{expanded ? 'Show less' : 'Show more'}</LabelSwap>
        </button>
      )}
    </div>
  );
}

/**
 * A plan's review prompt: its instruction paragraph, with the peers' answers
 * behind Show all. It opens and shuts with Show more's height tween; shutting
 * keeps the whole text until the height has come down to the paragraph's.
 */
function ReviewPromptText({ text, head, renderText }: {
  text: string;
  head: string;
  renderText: (text: string) => React.ReactNode;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [whole, setWhole] = useState(false);
  /** The paragraph's height, measured while it shows alone: where Show less comes down to. */
  const headHeightRef = useRef<number | null>(null);
  const measure = useToggleHeightTween(bodyRef, open, () => headHeightRef.current, () => setWhole(false));
  const toggle = () => {
    if (!whole && bodyRef.current) headHeightRef.current = bodyRef.current.getBoundingClientRect().height;
    const tweens = measure();
    setOpen(!open);
    if (!open || !tweens) setWhole(!open);
  };
  return (
    <>
      <div ref={bodyRef}>{renderText(whole ? text : head)}</div>
      <button
        type="button"
        className="t-hover-fg t-user-text-toggle"
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); toggle(); }}
        style={USER_TEXT_TOGGLE_STYLE}
      >
        {open ? 'Show less' : 'Show all'}
      </button>
    </>
  );
}

/** A run opens with the first three lines of its prompt above the answer. */
function ScheduledPrompt({ text, lang, children }: { text: string; lang?: string; children: React.ReactNode }) {
  const [view, setView] = useState<'preview' | 'full' | 'hidden'>('preview');
  const [closing, setClosing] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const bodyId = useId();
  const preview = view === 'preview' && !closing;
  const clipped = useClipped(!preview, text, body);
  const open = view === 'full' || (preview && !clipped);
  const quiet = useRef(false);
  const openedByClick = useRef(false);
  const measure = useToggleHeightTween(body, view === 'full',
    () => body.current ? 3 * parseFloat(getComputedStyle(body.current).lineHeight) : null,
    () => setClosing(false), quiet);

  const revealMatch = (rect: DOMRect) => {
    if (!body.current || rect.bottom <= body.current.getBoundingClientRect().bottom + 1) return false;
    quiet.current = true;
    setView('full');
  };
  useFindReveal(body, preview && clipped, range => revealMatch(range.getBoundingClientRect()));

  const toggle = () => {
    if (view === 'hidden' || !clipped) {
      openedByClick.current = view === 'hidden';
      setView(view === 'hidden' ? 'preview' : 'hidden');
    } else {
      const tween = measure();
      setClosing(view === 'full' && tween);
      setView(view === 'full' ? 'preview' : 'full');
    }
  };
  return (
    <div className="mm-plan-result">
      <FoldLine className="mm-plan-result__line" lead={<span className="ic"><ClockIcon /></span>}
        open={open} onToggle={toggle} controls={view === 'hidden' ? undefined : bodyId}>
        Scheduled prompt
      </FoldLine>
      <Reveal show={view !== 'hidden'} scrollOnOpen={openedByClick}
        find={{ probe: query => query.text(text), reveal: () => { quiet.current = true; setView('full'); } }}>
        <div ref={body} id={bodyId} lang={lang} className="terminal-message terminal-message-system mm-plan-result__body"
          style={{ wordBreak: 'break-word', color: 'var(--term-fg)' }}
          data-prompt-preview={preview || undefined}
          onFocusCapture={event => { if (preview && clipped) revealMatch(event.target.getBoundingClientRect()); }}>
          {children}
        </div>
      </Reveal>
    </div>
  );
}

export interface RetryModelOption {
  id: string;
  label: string;
}

/** Another way to recover, offered in the ▾ beside the failure line's own action. */
interface RecoveryChoice {
  id: string;
  label: string;
  onSelect: () => void;
}

/** The failure line's own action: the one thing to do next. */
interface RecoveryAction {
  testId: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  disabled?: boolean;
  onClick: () => void;
}

/**
 * The line below a failed assistant turn: what failed, where, and one action
 * (UX-CT-03). The words and their × are the only red (ST-16); the action is
 * the shared Button, the other ways to recover open from the ▾ joined to it,
 * and the note and the raw text fold under Details. Nothing else on screen
 * repeats the action: the answer's meta line has no Retry on a failed turn
 * and the composer's plate stays Send. By `errorKind`:
 *   - interrupted (a restart, expired credentials): Resume carries the turn
 *     on from its kept partial output. Typing a message works as well.
 *   - unknown outcome: Check original turn; Run again, in the ▾, asks first
 *     and keeps the output.
 *   - connection, sign-in: Retry, with Test connection in the ▾ (a
 *     force-respawn probe).
 *   - overloaded or a usage limit: Retry, with the other models to retry
 *     on and Switch model… in the ▾; a throttle Michi retried five times
 *     says how long it tried, with its five tries as dots.
 *   - refused (403): no action; a retry would be refused again.
 *   - anything else: Turn failed, with the message itself in view.
 * While Michi waits to continue the turn by itself (`plan`, backend
 * services/autoContinue.ts) the line is quiet, not red, with a clock: it
 * waits for a time or a sign-in, not on the user.
 *   - limited: Usage limit reached · resumes at 14:05, Don't resume, with
 *     Retry now and the models in the ▾.
 *   - throttled: Throttled · retrying in 3:42, Retry now; its tries are
 *     dots on the line, and Details draws each wait as a bar.
 *   - auth: Auth expired on <machine> · resumes after sign-in, Sign in
 *     (the Topbar's sign-in terminal), with Resume now and Don't resume.
 * Don't resume withdraws the wait on the turn's backend: the line is then
 * the plain failure.
 */
function ErrorTail({
  errorMessage,
  errorKind,
  errorRecovery,
  onRetry,
  retryModels,
  onRetryOnModel,
  onRunAgain,
  onTestConnection,
  planStep,
  runtimeId,
  workspaceId,
  plan,
  source,
  trail,
  failedAt,
  backendConnectionId,
  onDecline,
}: {
  errorMessage?: string;
  errorKind?: string;
  errorRecovery?: 'checking' | 'unavailable';
  /** The continuation Michi waits to start for this turn; null or absent: none waits. */
  plan?: AutoContinuePlan | null;
  /** The failed turn's request was Michi's continuation of the turn before it. */
  source?: AutoContinueSource;
  /** When each throttled try behind the turn went out (failedTurnWait throttleTrail). */
  trail?: readonly (number | undefined)[];
  failedAt?: number;
  /** The backend the turn ran on: its machine is the one to sign in. */
  backendConnectionId?: string;
  /** Don't resume: withdraws the wait on the turn's backend. */
  onDecline?: () => Promise<void>;
  onRetry?: () => void;
  retryModels?: readonly RetryModelOption[];
  onRetryOnModel?: (modelId: string) => void;
  onRunAgain?: () => void;
  onTestConnection?: () => Promise<RuntimeHealthResult>;
  /** The turn was a multi-model plan step: its run retries it, or the plan is where to go. */
  planStep?: MultiModelBranchControls;
  runtimeId?: string | null;
  workspaceId?: string;
}) {
  const runtime = useRuntimeLabel(workspaceId, runtimeId ?? undefined) ?? 'Agent';
  const [testState, setTestState] = useState<'idle' | 'testing' | 'ok' | 'fail' | 'unsupported' | 'not_registered'>('idle');
  const [testDetail, setTestDetail] = useState<string | undefined>();
  const [confirmRerun, setConfirmRerun] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLButtonElement | null>(null);
  const [declining, setDeclining] = useState<'busy' | 'failed' | undefined>();
  const detailsId = useId();
  // A plan step's turn is the run's to carry on.
  const wait = planStep ? undefined : plan ?? undefined;
  const now = useNow(1000, wait?.reason === 'throttled');
  const connections = useBackendConnections();
  const machine = turnMachineName(backendConnectionId, connections);
  // The line ends the transcript, so what a click opens under it would open
  // under the composer: a body opened by hand scrolls itself into view.
  const detailsByClick = useRef(false);
  const confirmByClick = useRef(false);
  // Keep current result hands the keyboard back to the control that offered
  // Run again, in the commit that removes the confirmation (ST-10).
  const choicesRef = useRef<HTMLButtonElement>(null);
  const keptRef = useRef(false);
  useLayoutEffect(() => {
    if (confirmRerun || !keptRef.current) return;
    keptRef.current = false;
    choicesRef.current?.focus();
  }, [confirmRerun]);

  const runTest = async () => {
    if (!onTestConnection || testState === 'testing') return;
    setTestState('testing');
    setTestDetail(undefined);
    const result = await onTestConnection();
    setTestState(result.ok ? 'ok' : result.code ?? 'fail');
    setTestDetail(result.detail);
  };

  const isConnection = errorKind === 'connection';
  const isAuth = errorKind === 'auth';
  const forbidden = errorKind === 'provider_forbidden';
  // Codex without `codex login`: not Kiro's session (credential refresh), and nothing was sent, so no resume.
  const loginRequired = errorKind === 'login_required';
  // A plan step's turn is the run's: no resume, inspection or rerun in the pane.
  const action = planStep ? undefined : turnErrorAction(errorKind);
  const inspectOriginal = action === 'inspect-existing-turn';
  const resumable = action === 'resume-turn';
  const credentialsExpired = resumable && interruptionCauseOfKind(errorKind) === 'credentials';
  const checking = errorRecovery === 'checking';

  // What failed, then where or what to do first. Connection: we already retried once, so say so.
  const limitedOrThrottled = errorKind === 'provider_overloaded' || errorKind === 'provider_limited';
  const gaveUp = !wait && throttledOut(source) && (errorKind === 'provider_overloaded' || !errorKind);
  // A throttle's tries, as dots on the line and bars in Details: those made, and the one it waits for.
  const tries = wait?.reason === 'throttled'
    ? { made: wait.n - 1, of: wait.of, progress: Math.min(1, Math.max(0, 1 - (wait.at - now) / (THROTTLED_BACKOFF_MS[wait.n - 1] ?? 1))) }
    : gaveUp ? { made: source!.n, of: source!.of } : undefined;
  const [what, rest]: [string, string?] = wait
    ? waitingWords(wait, now, machine)
    : gaveUp
      ? ['Still throttled', throttledFor(source!.n)]
    : errorKind === 'provider_limited'
      ? ['Usage limit reached', 'this turn']
    : resumable
    ? credentialsExpired ? [`${runtime} credentials expired`, 'sign in again, then resume'] : ['Turn interrupted', 'Michi restarted']
    : inspectOriginal
    ? errorKind === 'turn_persistence_failed' ? ['Result could not be saved']
      : errorKind === 'turn_outcome_unknown' ? ['Couldn’t reach Michi', 'the message may not have arrived']
      : ['Original result is not confirmed']
    : isConnection
    ? [`Cannot reach ${runtime}`, 'auto-retry failed']
    : loginRequired
      ? ['Codex is not signed in', 'run codex login, then retry']
    : isAuth
      ? [`${runtime} session expired`, 'sign in again']
    : errorKind === 'provider_overloaded'
      ? [`${runtime} is overloaded`, 'this turn']
    : forbidden
      ? [`${runtime} refused the request (403)`]
      : ['Turn failed'];
  // An unclassified failure's message is its only explanation, so it stays in view; a named cause folds it.
  const named = what !== 'Turn failed';

  const decline = onDecline && (() => {
    setDeclining('busy');
    onDecline().then(() => setDeclining(undefined), () => setDeclining('failed'));
  });
  // The pane's model chip opens once the menu that offered it has closed.
  const switchModel = (anchor: HTMLElement | null) => () => { window.setTimeout(() => openPaneModelPicker(anchor), 0); };
  const waitOwn: RecoveryAction | undefined = !wait ? undefined
    : wait.reason === 'limited'
      ? decline && { testId: 'error-tail-decline', label: 'Don’t resume', disabled: declining === 'busy', onClick: decline }
    : wait.reason === 'throttled'
      ? onRetry && { testId: 'error-tail-retry', icon: <RetryIcon size="sm" />, label: 'Retry now', onClick: onRetry }
    : onRetry && { testId: 'error-tail-retry', icon: <PlayIcon size="sm" />, label: 'Resume now', onClick: onRetry };
  const own: RecoveryAction | undefined = wait ? waitOwn : planStep
    ? planStep.retrying ? { testId: 'error-tail-retry', label: 'Retrying…', disabled: true, onClick: () => {} }
      : planStep.retry && !isAuth && !forbidden
        ? { testId: 'error-tail-retry', icon: <RetryIcon size="sm" />, label: 'Retry', disabled: planStep.busy, onClick: () => planStep.retry?.() }
        : { testId: 'error-tail-open-plan', label: 'Open plan', onClick: () => planStep.openPlan() }
    : !forbidden && (resumable || !isAuth) && onRetry
      ? {
        testId: 'error-tail-retry',
        disabled: checking,
        onClick: () => { setConfirmRerun(false); onRetry(); },
        ...(resumable ? { icon: <PlayIcon size="sm" />, label: 'Resume' }
          : inspectOriginal ? { label: checking ? 'Checking original turn…' : 'Check original turn' }
          : { icon: <RetryIcon size="sm" />, label: 'Retry' }),
      }
      : undefined;
  const choices: RecoveryChoice[] = [];
  const modelChoices = (withSwitch: boolean) => {
    if (onRetry && onRetryOnModel) {
      for (const model of retryModels ?? []) choices.push({ id: `model:${model.id}`, label: `Retry on ${model.label}`, onSelect: () => onRetryOnModel(model.id) });
    }
    // While it waits, picking another model for the next send is a way out too.
    if (withSwitch && onRetry) choices.push({ id: 'switch-model', label: 'Switch model…', onSelect: switchModel(menuAnchor) });
  };
  if (wait?.reason === 'limited') {
    if (onRetry) choices.push({ id: 'retry', label: 'Retry now', onSelect: onRetry });
    modelChoices(true);
  } else if (wait?.reason === 'throttled') {
    modelChoices(true);
    if (decline) choices.push({ id: 'decline', label: 'Don’t retry', onSelect: decline });
  } else if (wait) {
    if (decline) choices.push({ id: 'decline', label: 'Don’t resume', onSelect: decline });
  } else if (!planStep && limitedOrThrottled) {
    modelChoices(false);
  }
  if (!wait && inspectOriginal && onRunAgain) choices.push({ id: 'run-again', label: 'Run again…', onSelect: () => { confirmByClick.current = !confirmRerun; setConfirmRerun(true); } });
  if (!wait && (isConnection || isAuth || loginRequired) && onTestConnection) choices.push({ id: 'test-connection', label: 'Test connection', onSelect: () => { void runTest(); } });
  // With no action of its own, the line's button is the first of the other ways.
  const promoted = own ? undefined : choices.shift();
  const shown: RecoveryAction | undefined = own ?? (promoted && {
    testId: `error-tail-${promoted.id}`, label: promoted.label, onClick: promoted.onSelect, disabled: checking || testState === 'testing',
  });

  const note = wait
    ? wait.reason === 'auth' ? authNote(machine, failedAt) : undefined
    : resumable
    ? credentialsExpired
      ? 'The agent\'s credentials expired while this task was running. Sign in again first, then Resume carries on from here. The output above is kept and its tool calls may already have taken effect.'
      : 'Michi restarted while this task was running. The output above is kept and its tool calls may already have taken effect. Resume carries on from here; typing a new message works too.'
    : inspectOriginal
      ? 'Existing output is kept. Check the original task before running it again; it may already have performed actions.'
      : undefined;
  const shownMessage = (wait || !resumable) && testState !== 'ok' ? errorMessage?.trim() || undefined : undefined;
  const raw = named ? shownMessage : undefined;
  const hasDetails = !!note || !!raw || !!tries;

  return (
    <div className="error-tail" data-tone={wait ? 'wait' : undefined}>
      <div className="error-tail__line">
        <span className="error-tail__words">
          {wait ? <ClockIcon size="sm" className="error-tail__mark" /> : <CloseIcon size="sm" className="error-tail__mark" />}
          {/* The failure answers the user's send: it is announced (ST-17). Its note and raw text wait under Details. A wait is told, not alerted. */}
          <span role={wait ? 'status' : 'alert'} data-testid="error-tail-words">
            <span className="error-tail__what">{what}</span>
            {rest && <span className="error-tail__rest"><span aria-hidden="true"> · </span>{rest}</span>}
          </span>
          {tries && <BackoffRail made={tries.made} of={tries.of} progress={tries.progress} />}
        </span>
        {shown && (
          <span className="error-tail__action">
            <Button
              ref={choices.length === 0 ? choicesRef : undefined}
              size="sm"
              data-testid={shown.testId}
              disabled={shown.disabled}
              onClick={(e) => { e.stopPropagation(); shown.onClick(); }}
            >
              {shown.icon}{shown.label}
            </Button>
            {choices.length > 0 && (
              <Button
                ref={choicesRef}
                size="sm"
                aria-label="More recovery actions"
                aria-haspopup="menu"
                aria-expanded={!!menuAnchor}
                disabled={checking || testState === 'testing'}
                onClick={(e) => { e.stopPropagation(); setMenuAnchor(menuAnchor ? null : e.currentTarget); }}
              >
                <ChevronDownIcon size="sm" aria-hidden />
              </Button>
            )}
          </span>
        )}
        {hasDetails && (
          <button
            type="button"
            className="error-tail__details"
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            onClick={(e) => { e.stopPropagation(); detailsByClick.current = !detailsOpen; setDetailsOpen(!detailsOpen); }}
          >
            Details<TurningChevronRightIcon size="sm" groupClassName="error-tail__chev" />
          </button>
        )}
      </div>
      <AnimatePresence>
        {menuAnchor && <ActionMenu anchor={menuAnchor} onClose={() => setMenuAnchor(null)} label="More recovery actions"
          items={choices.map(({ id, label, onSelect }) => ({ id, label, onSelect }))} />}
      </AnimatePresence>
      {hasDetails && (
        <div id={detailsId}>
          <Reveal show={detailsOpen} scrollOnOpen={detailsByClick}
            find={{ probe: (query) => query.text(`${note ?? ''}\n${raw ?? ''}`), reveal: () => setDetailsOpen(true) }}>
            <div className="error-tail__body">
              {tries && <BackoffBars made={tries.made} of={tries.of} trail={trail} nextAt={wait?.reason === 'throttled' ? wait.at : undefined} />}
              {note && <p>{note}</p>}
              {raw && <pre className="term-scrollbar">{raw}</pre>}
            </div>
          </Reveal>
        </div>
      )}
      {/* What pressing Check original turn found: it stays in view, as the button is back to what it said. */}
      {inspectOriginal && errorRecovery === 'unavailable' && (
        <div role="status" className="error-tail__status">The original result could not be confirmed. Existing output is kept.</div>
      )}
      <RevealOnShow show={inspectOriginal && confirmRerun && !checking && !!onRunAgain} scrollOnOpen={confirmByClick}>
        <div role="group" aria-label="Confirm running again" className="error-tail__confirm">
          <p>This sends the same request again and may repeat file changes or other actions. The previous output will stay in this conversation.</p>
          {/* The rerun starts a turn, which takes this whole row away: the
              composer, already there, takes focus first. */}
          <Button size="sm" onClick={(e) => { e.stopPropagation(); focusPaneComposer(e.currentTarget); setConfirmRerun(false); onRunAgain?.(); }}>Run again anyway</Button>
          <Button size="sm" onClick={(e) => { e.stopPropagation(); keptRef.current = true; setConfirmRerun(false); }}>Keep current result</Button>
        </div>
      </RevealOnShow>
      {declining === 'failed' && (
        <div role="alert" className="error-tail__status" data-tone="danger">Couldn’t reach Michi to cancel it</div>
      )}
      {planStep?.error && (
        <div role="alert" className="error-tail__status" data-tone="danger">
          Retry failed: {planStep.error}
        </div>
      )}
      {testState === 'testing' && <div role="status" className="error-tail__status">Testing the connection to {runtime}…</div>}
      {testState === 'ok' && (
        <div className="error-tail__status" data-tone="ok">
          {resumable ? 'Connection restored — select Resume to carry on.' : 'Connection restored — select Retry to resend.'}
        </div>
      )}
      {(testState === 'unsupported' || testState === 'not_registered') && (
        <div role="status" className="error-tail__status">
          {testState === 'not_registered' ? `${runtime} is not registered. Check its setup in Settings.`
            : `${runtime} has no connection test. ${resumable && onRetry ? 'Select Resume to continue this turn.'
              : !planStep && onRetry && !isAuth && !inspectOriginal && !forbidden ? 'Select Retry to resend this turn.' : 'Check its setup in Settings.'}`}
        </div>
      )}
      {testState === 'fail' && (
        <div className="error-tail__status" data-tone="danger">
          <span>Connection to {runtime} not confirmed</span>
          <ErrorDetails text={testDetail} />
        </div>
      )}
      {!named && shownMessage && <div className="error-tail__raw">{shownMessage}</div>}
    </div>
  );
}

interface MessageBlockProps {
  m: ChatMessage;
  /** When the reply ended (its last part's start plus its own duration): the meta line's time. Without it, when it started. */
  finishedAt?: number;
  /** The turn's ± N files changed, between the answer and its meta line. */
  changesReceipt?: boolean;
  /** The receipt grows in: the turn just ended on screen (read when it mounts). */
  changesReceiptEnters?: boolean;
  messageTimes?: PaneCapabilities['messageTimes'];
  workspaceId?: string;
  nodeId?: string;
  backendConnectionId?: string;
  index: number;
  isDark: boolean;
  onRetry?: () => void;
  retryModels?: readonly RetryModelOption[];
  onRetryOnModel?: (modelId: string) => void;
  /** A later turn would be removed by Retry. The current turn's answer does not count. */
  hasLaterMessages?: boolean;
  onEdit?: () => void;
  /** Fork a new blank child branch anchored at this message. */
  onBranch?: () => void;
  copyText: () => string;
  showThoughts: boolean;
  /** A reply that lists its steps draws them as a card (StepsCard). */
  showSteps?: boolean;
  density: TerminalDensity;
  usageInfo?: TurnUsageInfo | null;
  /** The run's last part: the throttled tries Michi made before its answer came through (meta line). */
  retries?: number;
  isErrorTail?: boolean;
  errorMessage?: string;
  /** Runtime/storage/transport classification, including uncertain turn outcomes. */
  errorKind?: string;
  errorRecovery?: 'checking' | 'unavailable';
  onRunAgain?: () => void;
  /** The latest answer's turn ended early or was stopped: its line under the answer offers Continue. */
  onContinue?: () => void;
  /** Probe backend connectivity ("Test connection"). Present only when the
   * error is connection/auth class and a cwd/workspace is resolvable. */
  onTestConnection?: () => Promise<RuntimeHealthResult>;
  /** Error tail of a failed multi-model plan step: Retry goes through the run (or points to the plan). */
  planStep?: MultiModelBranchControls;
  /** Error tail: the continuation Michi waits to start for the turn (ChatNodeState.errorPlan). */
  errorPlan?: AutoContinuePlan | null;
  /** Error tail: the failed turn's request was Michi's continuation (its user message's autoContinue). */
  errorSource?: AutoContinueSource;
  /** Error tail: when each throttled try behind the turn went out. */
  errorTrail?: readonly (number | undefined)[];
  errorFailedAt?: number;
  /** Error tail: Don't resume. */
  onDeclineContinuation?: () => Promise<void>;
  /** The branch got no history (the node's fresh_context): a plan prompt's caption says Fresh, whatever it asked. */
  freshContext?: boolean;
  subagents?: readonly SubagentInfo[];
  runtimeId?: string | null;
  editing?: boolean;
  onEditSave?: (newText: string) => void;
  onEditCancel?: () => void;
  /**
   * A turn runs on the conversation (this window's or another device's). An
   * open editor's Resend and an open Retry confirmation would cancel and
   * trim it, so they wait: aria-disabled, the reason in the footer (ST-12).
   */
  turnRunning?: boolean;
  /**
   * Child branch anchors of this message. Those whose first message quotes
   * a passage of it (quotedText, from Branch on a selection) underline that
   * passage where it renders (BranchQuoteMarks / BranchQuoteUnderline), and
   * hovering it shows the branches. The branches keep their turn markers
   * too: touch screens have no hover, and a selection that crossed messages
   * or picked up UI text cannot be found again. Others are ignored.
   */
  quoteAnchors?: ChildAnchor[];
  /** Passages of this reply that later comments and quotes replied to: underlined too. */
  replyQuotes?: readonly ReplyQuote[];
  /** Where this user message's quote was taken from, so its row goes back there (quoteOrigins). */
  quoteOrigin?: QuoteOrigin;
  onOpenQuoteOrigin?: (origin: QuoteOrigin) => void;
  /**
   * Turn-marker anchors for child branches forked from this message.
   * Rendered as <BranchAnchorRow> rows below the message body and above
   * the MessageActions (retry/edit/copy/time) row, so the marker sits
   * closer to the message content than the action chrome.
   */
  turnAnchors?: ChildAnchor[];
  /**
   * Workflow runs this reply launched. Their cards sit under the body and
   * above the MessageActions row, inside the message's own spacing, so the
   * next message keeps its distance and the row's arrival at the end of the
   * turn does not push them down.
   */
  workflowRuns?: readonly WorkflowPlacement[];
  onOpenWorkflowRun?: (identity: AgentResourceIdentity, name: string) => void;
  /** Called when user clicks a turn marker title or a quote-underline anchor. */
  onOpenBranch?: (childNodeId: string) => void;
  /** Lowercased context names for highlighting @mentions in user messages. */
  contextNames?: ReadonlySet<string>;
  /** The line under a user message about why its tools ask, chosen by the list (turnTaintNoteAt). */
  taintNote?: TurnTaintNote | null;
  /** Called when user clicks a mention chip in a user message. */
  onMentionClick?: (name: string, kind: string, nodeId?: string) => void;
  /** Reports whether the visible typewriter is still catching up to raw text. */
  onVisibleSmoothingChange?: (isSmoothing: boolean) => void;
  /** Messages steered into this reply's turn, shown where they arrived (steerPlacement). */
  steers?: readonly SteerInterjection[];
  /** Hide the MessageActions row (copy/retry/edit/branch/time) for the
   *  streaming-tail message. Used by PaneMessageList to suppress completion
   *  UI when the node is still streaming after hydration (m.streaming is
   *  false but the turn has not finished). */
  hideActions?: boolean;
  /** The latest answer, complete: on touch and in the phone layout its meta
   *  line (copy/retry/branch, time · tokens) stays shown instead of waiting
   *  for a tap. With a mouse it shows on hover or focus, as earlier answers'
   *  do everywhere (owner 2026-12-22). The Meta agent window keeps every row on hover. */
  pinned?: boolean;
  /** A reply directly before this one, with no user message between them,
   *  reads as the same message: no speaker label of its own (the Meta agent
   *  window's decorations label replies). */
  continuesRun?: boolean;
  /** A reply follows this one in the same run, so the run's actions and
   *  usage show under that last part instead of here. */
  runContinues?: boolean;
  /** The pane's latest reply: on touch its actions show without a tap. */
  actionsAtRest?: boolean;
  /** The follow-ups under this answer: its meta line ends in their toggle. */
  followUpsToggle?: FollowUpsToggle;
  /** The conversation's inline roster (inlineSubagentRoster) when this
   *  answer's meta line is the one under it: that line counts it once all are Done. */
  rosterSubagents?: readonly SubagentInfo[];
  /** Until then the roster's card (AtWorkCard) stands above that line. */
  rosterCard?: boolean;
  /** Hide the in-bubble pending dots because the pane's activity row already
   *  shows a labelled status (e.g. "Restoring original Claude session"). */
  hidePendingIndicator?: boolean;
  /** Frames the message, with this mark above it; the hover actions stay
   *  below the frame. Pass a stable element: it takes part in memoization. */
  highlight?: React.ReactNode;
  /** Play the entrance on mount: the message was just created (PaneMessageList
   *  decides). Read on the first render only, so it is not memoized. */
  fresh?: boolean;
  /** A Scheduled-only transcript (TPane readOnly): receipts under the reply
   *  drop their run controls; approvals can still be answered. */
  readOnly?: boolean;
}

const PLAN_SOURCE_TITLE = 'Sent by the multi-model plan you started';

/**
 * "Results from 3 branches" (the synthesis wake), "Late result from 1 branch" (an addendum), "Answer from
 * revise" (a workflow plan's finish delivering that step's answer).
 */
function planResultCaption(plan: ThreadMessagePlanSource): string {
  if (plan.step === 'deliver') return `Answer from ${plan.stepId ?? 'a workflow step'}`;
  const count = plan.branches ?? 0;
  const branches = `${count} ${count === 1 ? 'branch' : 'branches'}`;
  return plan.step === 'synthesis' ? `Results from ${branches}` : `Late result${count === 1 ? '' : 's'} from ${branches}`;
}

/** "Today" in a source line: opens Today on the item the conversation was started for. */
function TodayItemLink({ itemId }: { itemId: string }) {
  return (
    <button
      type="button"
      className="terminal-message-thread-link"
      onClick={(event) => {
        // Not a mention: the bubble's own handler would open it as one.
        event.stopPropagation();
        openCompanionPanel({ focusItem: itemId });
      }}
    >
      Today
    </button>
  );
}

/** The CR a CR follow's wake is about, in its source line; it opens the CR. */
function CrSourceLink({ cr }: { cr: string }) {
  return <span>{cr}</span>;
}

/** The chat that spawned this one, in its source line; it opens that chat. */
function SpawnParentLink({ fromNodeId, fromTitle, onMentionClick }: {
  fromNodeId: string;
  fromTitle: string;
  onMentionClick?: (name: string, kind: string, nodeId?: string) => void;
}) {
  const name = fromTitle || 'another thread';
  if (!onMentionClick) return <>{name}</>;
  return (
    <button
      type="button"
      className="terminal-message-thread-link"
      onClick={(event) => {
        event.stopPropagation();
        onMentionClick(name, 'node', fromNodeId);
      }}
    >
      {name}
    </button>
  );
}

/**
 * Why a CR wake came, in the words Today's review rows use (owner
 * 2026-12-09): `↩ Replied` and the comment count, `✕ <analyzer> failed`,
 * then a conflict, the approval or ready to merge.
 */
function crWakeReasons(wake: CrWakeSource): string[] {
  const reasons: string[] = [];
  const events = new Set(wake.events);
  if (events.has('comment')) {
    reasons.push('↩ Replied');
    const count = wake.commentCount ?? wake.comments?.length ?? 0;
    if (count > 0) reasons.push(`${count} ${count === 1 ? 'comment' : 'comments'}`);
  }
  if (events.has('analyzer')) {
    const [first, ...rest] = wake.analyzers ?? [];
    reasons.push(first ? `✕ ${first}${rest.length > 0 ? ` +${rest.length}` : ''} failed` : '✕ Check failed');
  }
  if (events.has('conflict')) reasons.push('✕ Conflict');
  if (events.has('mergeable')) reasons.push('✓ Ready to merge');
  else if (events.has('approved')) reasons.push('✓ Approved');
  return reasons;
}

const PEER_OUTCOME_WORDS: Record<NonNullable<ThreadMessageSource['outcome']>, string> = {
  completed: 'Done', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Stopped', not_started: "Didn't start",
};

/**
 * A Run's result names its Run and the thread that holds it on that machine: the title opens
 * that thread there, with the Run in view, when this window reaches that machine.
 */
function peerResultTitle(source: ThreadMessageSource): React.ReactNode {
  const title = source.fromTitle ?? (source.about === 'agent_run' ? 'Agent Run' : source.about === 'scheduled_job' ? 'Scheduled job' : 'a thread');
  let run: ReturnType<typeof remoteEntityIdentity> = null;
  let holder: ReturnType<typeof remoteEntityIdentity> = null;
  if (source.about === 'agent_run' && source.kind === 'reply' && !source.declined && source.fromRunId) {
    try {
      run = remoteEntityIdentity(source.fromRunId);
      holder = remoteEntityIdentity(source.fromNodeId);
    } catch { /* Malformed stored reference: the result can still unfold. */ }
  }
  if (!run || holder?.connectionId !== run.connectionId || !getKnownBackendConnections().some((item) => item.id === run.connectionId)) return `“${title}”`;
  const identity = { backendConnectionId: run.connectionId, id: run.id };
  return <button type="button" className="terminal-message-thread-link" aria-label={`Open ${title} on ${source.fromMachine}`}
    onClick={(event) => { event.stopPropagation(); openAgentRun(identity, undefined, source.fromNodeId); }}>“{title}”</button>;
}

function systemInputLine(
  message: ChatMessage,
  ownBubble: boolean,
  onMentionClick?: (name: string, kind: string, nodeId?: string) => void,
): { icon: React.ReactNode; caption: React.ReactNode; title?: string; open?: true; crWake?: CrWakeSource } | undefined {
  if (ownBubble || message.role !== 'user') return undefined;
  const plan = message.threadMessage?.plan;
  if (plan?.step === 'synthesis' || plan?.step === 'addendum' || plan?.step === 'deliver') {
    return { icon: <ForkIcon />, caption: planResultCaption(plan), title: PLAN_SOURCE_TITLE };
  }
  // A result or message from another machine: one row that unfolds its text. A reply
  // starts folded; what that machine asks this thread to do starts open.
  const remote = !plan ? message.threadMessage : undefined;
  if (remote?.fromMachine) {
    const reply = remote.kind === 'reply';
    const outcome = remote.declined ? 'Declined' : reply && remote.about && remote.outcome
      ? remote.about === 'scheduled_job' && remote.outcome === 'completed' ? 'Created' : PEER_OUTCOME_WORDS[remote.outcome] : undefined;
    return {
      icon: <ServerIcon />,
      caption: <span>From {remote.fromMachine} · {peerResultTitle(remote)}{outcome ? ` · ${outcome}` : ''}</span>,
      title: remote.declined ? `Declined on ${remote.fromMachine}` : remote.about && reply
        ? `${remote.about === 'agent_run' ? 'Agent Run' : 'Scheduled job'} on ${remote.fromMachine}${outcome ? ` · ${outcome}` : ''}`
        : reply ? `A thread on ${remote.fromMachine} answered`
          : remote.about ? `A thread on ${remote.fromMachine} asked for this Agent Run` : `Sent from a thread on ${remote.fromMachine}`,
      ...(reply ? {} : { open: true as const }),
    };
  }
  if (message.threadMessage || message.companionSend) return undefined; // Their source links head the relayed text.
  if (message.crWake) {
    const reasons = crWakeReasons(message.crWake);
    return {
      icon: <CodeReviewIcon />,
      caption: <span>From <CrSourceLink cr={message.crWake.cr} />{reasons.map((reason) => ` · ${reason}`).join('')}</span>,
      title: 'A CR this chat follows changed',
      crWake: message.crWake,
    };
  }
  if (message.autoContinue) return { icon: <RetryIcon />, caption: autoContinueCaption(message.autoContinue) };
  const from = message.startedFrom;
  if (from?.kind === 'today' && from.auto) {
    return { icon: <CompanionGlyph />, caption: <span>From <TodayItemLink itemId={from.itemId} /> · Automatic</span>, title: 'Michi started this for a Today item on its own', open: true };
  }
  if (from?.kind === 'thread') {
    return { icon: <SubagentIcon />, caption: <span>From <SpawnParentLink fromNodeId={from.fromNodeId} fromTitle={from.fromTitle} onMentionClick={onMentionClick} /></span> };
  }
  return { icon: <SubagentIcon />, caption: 'Michi started this turn' };
}

/**
 * " · Plan step 1 · Fork", " · Plan step 3 · Review 2/2": what a branch's
 * relayed prompt is, numbered as the card numbers its steps (the answer is
 * step 1, review round r is step r + 1). A fork branch that got no history
 * (`freshContext`) says Fresh. A workflow plan's step is named with its
 * lane: " · Workflow step review-a · Reviewer A", or " · Lane ra" from a
 * message that carries only the lane's key.
 */
function planStepCaption(plan: ThreadMessagePlanSource, freshContext?: boolean): string {
  if (plan.step === 'step') {
    const lane = plan.laneLabel ? ` · ${plan.laneLabel}` : plan.laneKey ? ` · Lane ${plan.laneKey}` : '';
    return ` · Workflow step${plan.stepId ? ` ${plan.stepId}` : ''}${lane}`;
  }
  if (plan.step === 'answer') {
    const context = freshContext ? 'fresh' : plan.context;
    return ` · Plan step 1${context ? ` · ${context === 'fresh' ? 'Fresh' : 'With context'}` : ''}`;
  }
  const round = plan.round ?? 1;
  return ` · Plan step ${round + 1} · Review${plan.rounds === 2 ? ` ${round}/${plan.rounds}` : ''}`;
}

/**
 * Who sent a relayed message: another thread's agent, a reply, or a
 * multi-model plan step (captioned with the caller's runtime, "From Claude
 * Code · Plan step 1 · Fork"). The sender links to its thread.
 */
function ThreadSourceCaption({ source, freshContext, onMentionClick }: {
  source: ThreadMessageSource;
  freshContext?: boolean;
  onMentionClick?: (name: string, kind: string, nodeId?: string) => void;
}) {
  const plan = source.plan;
  const name = source.fromTitle ?? 'another thread';
  const label = plan?.fromLabel ?? name;
  return (
    <div
      className="terminal-message-thread-source"
      title={plan ? PLAN_SOURCE_TITLE
        : source.kind === 'reply'
          ? "Another thread's answer to a message this thread sent it, written by that thread's agent"
          : 'Written by the agent in another thread and delivered with your approval'}
    >
      {plan && <span className="mm-plan-caption-icon"><ForkIcon /></span>}
      {source.kind === 'reply' && !plan ? 'Reply from' : 'From'}{' '}
      {onMentionClick ? (
        <button
          type="button"
          className="terminal-message-thread-link"
          data-mention={name}
          data-mention-kind="node"
          data-node-id={source.fromNodeId}
        >
          {label}
        </button>
      ) : label}
      {plan && planStepCaption(plan, freshContext)}
    </div>
  );
}

/**
 * "Branches N" under a reply. A branch made just now (its edge is under a
 * second old) grows in: the whole section when it appears with it, otherwise
 * the new row. Branches there on mount (hydration, remounts) render settled.
 */
function BranchAnchorsSection({ anchors, onOpenBranch }: {
  anchors: ChildAnchor[];
  onOpenBranch?: (childNodeId: string) => void;
}) {
  const [grows] = useState(() => anchors.some((a) => isFresh(a.createdAt)));
  // Rows mounting after the section's first commit decide their own entrance.
  const mountedRef = useRef(false);
  useLayoutEffect(() => {
    mountedRef.current = true;
  }, []);
  const section = (
    <section className="t-branch-anchors" aria-label="Branches from this reply">
      <h3 className="t-branch-anchors-heading">Branches <span>{anchors.length}</span></h3>
      <div className="t-branch-anchors-list">
        {anchors.map((a) => (
          <BranchAnchorRow
            key={`anchor-${a.childNodeId}`}
            title={a.title}
            automaticallyNamed={a.automaticallyNamed}
            messageCount={a.messageCount ?? 0}
            createdAt={a.createdAt}
            status={a.status}
            onOpen={() => onOpenBranch?.(a.childNodeId)}
            enter={mountedRef.current && isFresh(a.createdAt)}
          />
        ))}
      </div>
    </section>
  );
  if (!grows) return section;
  return (
    <motion.div initial={ANCHOR_GROW_FROM} animate={ANCHOR_GROW_TO} style={ANCHOR_GROW_STYLE}>
      {section}
    </motion.div>
  );
}

/** Which skill a user message ran, and who provides it: Michi for the library, Built-in for Michi's own, else the runtime's label. */
function SkillCaption({ skill, workspaceId }: { skill: NonNullable<ChatMessage['skill']>; workspaceId?: string }) {
  const runtime = useRuntimeLabel(workspaceId, skill.origin === 'runtime' ? skill.runtimeId : undefined);
  const source = skillSourceLabel(skill.origin, runtime ?? '');
  return <div className="terminal-message-skill" title={`Ran the ${skill.name} skill`}>Skill{source ? ` · ${source}` : ''}</div>;
}

/** A highlighted message's frame, its mark first; any other message as it is. */
function MessageHighlight({ mark, children }: { mark: React.ReactNode; children: React.ReactNode }) {
  if (mark == null || mark === false) return <>{children}</>;
  return <div className="terminal-message-highlight">{mark}{children}</div>;
}

// A sent bubble only fades in: the transcript's send glide (sendScroll.ts)
// carries it up from behind the composer with the thread, so it needs no
// travel or growth of its own. The reply placeholder fades in under it.
const USER_ENTRANCE = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  transition: { duration: 0.32, delay: 0.04, ease: [0.25, 0.8, 0.25, 1] },
} as const;
const ASSISTANT_ENTRANCE = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  transition: { duration: DUR.brief, ease: 'linear' },
} as const;

const EDIT_FADE = { duration: DUR.dismiss, ease: 'linear' } as const;
const EDIT_HIDDEN = { opacity: 0 };
const EDIT_VISIBLE = { opacity: 1, transition: { duration: DUR.dismiss, ease: EASE.out } };

function UserMessageLayer({ children }: { children: React.ReactNode }) {
  const present = useIsPresent();
  const still = useStillLayer(present);
  return (
    <motion.div
      className="user-message-layer"
      data-leaving={present ? undefined : ''}
      inert={!present}
      aria-hidden={present ? undefined : true}
      initial={still ? false : EDIT_HIDDEN}
      animate={EDIT_VISIBLE}
      exit={still ? still.exit : EDIT_HIDDEN}
      transition={EDIT_FADE}
      style={still?.style}
    >
      {children}
    </motion.div>
  );
}

function MessageBlockInner({
  m,
  finishedAt,
  changesReceipt,
  changesReceiptEnters,
  messageTimes = 'actions',
  workspaceId,
  nodeId,
  backendConnectionId,
  index,
  isDark,
  onRetry,
  retryModels,
  onRetryOnModel,
  hasLaterMessages = false,
  onEdit,
  onBranch,
  copyText,
  showThoughts,
  showSteps,
  density,
  usageInfo,
  retries = 0,
  isErrorTail,
  errorMessage,
  errorKind,
  errorRecovery,
  onRunAgain,
  onContinue,
  onTestConnection,
  planStep,
  errorPlan,
  errorSource,
  errorTrail,
  errorFailedAt,
  onDeclineContinuation,
  freshContext,
  subagents,
  runtimeId,
  quoteAnchors,
  replyQuotes,
  quoteOrigin,
  onOpenQuoteOrigin,
  turnAnchors,
  workflowRuns,
  onOpenWorkflowRun,
  onOpenBranch,
  contextNames,
  taintNote,
  onMentionClick,
  onVisibleSmoothingChange,
  editing,
  onEditSave,
  turnRunning = false,
  onEditCancel,
  hideActions,
  pinned,
  continuesRun,
  runContinues,
  actionsAtRest,
  followUpsToggle,
  rosterSubagents,
  rosterCard,
  hidePendingIndicator,
  highlight,
  fresh,
  readOnly,
  steers,
}: MessageBlockProps) {
  // A system input shows its caption until opened, unless its line opens shown; a click decides after that.
  const [planBodyToggled, setPlanBodyOpen] = useState<boolean>();
  const planOpenedByClick = useRef(false);
  const [answerOpen, setAnswerOpen] = useState(false);
  // The text an Answered or source line folds (FoldLine); a message shows at most one of them.
  const foldBodyId = useId();
  const [editText, setEditText] = useState(m.text);
  const editAreaRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const retryCancelRef = useRef<HTMLButtonElement>(null);
  const retryCancelledRef = useRef(false);
  const [confirmRetry, setConfirmRetry] = useState(false);
  const editHintId = useId();
  const cancelRetry = () => {
    retryCancelledRef.current = true;
    setConfirmRetry(false);
  };
  const runRetry = () => {
    setConfirmRetry(false);
    onRetry?.();
  };
  useLayoutEffect(() => {
    if (confirmRetry) retryCancelRef.current?.focus();
    else if (retryCancelledRef.current) {
      retryCancelledRef.current = false;
      retryButtonRef.current?.focus();
    }
  }, [confirmRetry]);
  // Esc and Cancel hand the keyboard back to this message's Edit button, in
  // the commit that unmounts the field (ST-10). Save starts a turn, which
  // hides Edit, so TPane gives the composer focus instead.
  const editCancelledRef = useRef(false);
  const cancelEdit = () => {
    editCancelledRef.current = true;
    onEditCancel?.();
  };
  useLayoutEffect(() => {
    if (editing || !editCancelledRef.current) return;
    editCancelledRef.current = false;
    if (editButtonRef.current) editButtonRef.current.focus();
    else focusPaneComposer(rootRef.current);
  }, [editing]);
  const isUser = m.role === 'user';
  const personMessage = isPersonTranscriptMessage(m);
  // What the user handed over from Today with ✦ (they read and sent its
  // message), and the task of an agent they opened as a chat, read as theirs,
  // under their source. The turn stays Michi's.
  const from = isUser ? m.startedFrom : undefined;
  const handedOver = from && (from.kind === 'today' ? !from.auto : from.agentRun) ? from : undefined;
  const ownBubble = personMessage || !!handedOver;
  // A Chinese, Japanese or Korean message says so on its container, which its
  // streamed segments inherit: the CJK face and a screen reader's voice follow
  // the whole message's text (UX-CT-07). Until a reply's answer starts, its
  // shown thoughts decide, so the tag is there from the first line. A reply
  // is read from its head, which holds contentLang's sample of prose: a
  // stream only appends, so once the head is full, later frames keep the tag
  // without reading the answer again.
  const answerHead = isUser ? '' : assistantRawHead(m, 'answer', CONTENT_LANG_HEAD);
  const thoughtHead = isUser || !showThoughts ? '' : assistantRawHead(m, 'thinking', CONTENT_LANG_HEAD);
  const userText = isUser ? m.text : '';
  const userMentions = isUser ? m.mentions : undefined;
  const lang = useMemo(() => {
    if (isUser) return contentLang(userText, userMentions?.map((x) => x.label));
    const answer = answerVisibleText(answerHead);
    return contentLang(answer.trim() || !showThoughts ? answer : thoughtHead);
  }, [isUser, userText, userMentions, answerHead, thoughtHead, showThoughts]);
  const decorations = useMetaChatDecorations();
  // Line-chrome tool rows read recoveries across the whole turn and its clock.
  const agentTurn = useAgentTurnInfo(m.toolCalls, m.id);
  // Decided once: hydrated, lazily loaded and remounted messages render
  // settled. Every new user bubble fades in where it lands, whether it was
  // typed, drained from the queue, steered or picked from the follow-ups.
  const [entrance] = useState(() => (fresh ? (ownBubble ? USER_ENTRANCE : ASSISTANT_ENTRANCE) : null));
  // Sections that arrive later under it grow in only then (TR-36).
  const lateEnter = entrance !== null;
  const [motionScope] = useState<MessageMotionScope>(() => ({
    mounted: { current: false },
    drawnImages: new Set(m.blocks?.flatMap(block => block.kind === 'image' ? [block.id] : [])),
  }));
  useLayoutEffect(() => {
    motionScope.mounted.current = true;
  }, [motionScope]);

  useEffect(() => {
    if (editing) {
      setEditText(m.text);
      requestAnimationFrame(() => {
        const ta = editAreaRef.current;
        if (ta) { ta.focus(); ta.selectionStart = ta.selectionEnd = ta.value.length; }
      });
    }
  }, [editing, m.text]);
  const userFeatures = onMentionClick ? USER_MENTION_FEATURES : USER_FEATURES;
  const highlightUserMentions = useMemo(() => {
    if (!isUser) return (text: string) => text;
    return createMentionHighlighter(
      contextNames ?? new Set(),
      m.mentions?.filter(x => x.kind === 'node').map(x => ({ label: x.label, nodeId: x.refId })),
      m.mentions?.filter(x => x.kind === 'page').map(x => ({ label: x.label, pageId: x.refId })),
    );
  }, [contextNames, isUser, m.mentions]);
  const userMarkdown = (text: string) => userTextToMarkdown(highlightUserMentions(text));
  const blockAnswerWords = personMessage && m.blockAnswer ? CHAT_BLOCK_STRINGS : undefined;
  const plan = isUser ? m.threadMessage?.plan : undefined;
  const scheduledPrompt = isUser && !ownBubble && !!m.scheduledJobId && !m.threadMessage && !m.companionSend;
  const systemLine = scheduledPrompt ? undefined : systemInputLine(m, ownBubble, onMentionClick);
  const planBodyOpen = planBodyToggled ?? !!systemLine?.open;
  // A review prompt opens with its instruction paragraph; the peers' answers follow behind Show all.
  const reviewParagraphs = plan?.step === 'review' ? m.text.trim().split(/\n\s*\n/) : [];
  const reviewHead = reviewParagraphs.length > 1 ? reviewParagraphs[0] : undefined;
  // A turn that failed before it wrote anything: the error tail stands alone,
  // without a "> michi" label over an empty body.
  const emptyFailedReply = !isUser && !!isErrorTail && !m.streaming && isEmptyReply(m) && !subagents?.length;
  const contents = (
    <>
      <BranchQuoteMarks anchors={quoteAnchors} replyQuotes={replyQuotes} onOpenBranch={onOpenBranch}>
      <MessageHighlight mark={highlight}>
      {/* A pane's answers carry no speaker line: every answer in a thread is
          its agent's, and the meta line under it says the rest. Its space
          under the user message stays (--answer-lead, index.css). The Meta
          agent window still labels its replies. */}
      {!isUser && !continuesRun && !emptyFailedReply && decorations?.assistantLabel != null && (
        <div
          data-find-skip
          style={{
            color: 'var(--term-muted)',
            fontSize: 'var(--msg-label-size)',
            marginBottom: 'var(--msg-label-gap)',
            textAlign: 'left',
          }}
        >
          {decorations.assistantLabelFor?.(m) ?? decorations.assistantLabel}
        </div>
      )}
      {isUser ? (
        // The editor and the bubble cross-fade in place (TR-33): Resend puts
        // the edited message back in this same row, so its bubble arrives
        // from the editor rather than from nothing. Whatever is here when the
        // row mounts renders settled.
        <div style={{ position: 'relative', minWidth: 0 }}>
        <AnimatePresence initial={false}>
        <UserMessageLayer key={editing && personMessage ? 'editor' : 'message'}>
        {editing && personMessage ? (
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <div className="terminal-message-user-editing">
              <textarea
                ref={editAreaRef}
                className="user-edit-area"
                aria-label="Edit message"
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    if (turnRunning) return;
                    const trimmed = editText.trim();
                    if (trimmed && trimmed !== m.text) onEditSave?.(trimmed);
                    else cancelEdit();
                  }
                }}
                spellCheck={false}
              />
              <div className="user-edit-footer">
                <button className="user-edit-action" onClick={cancelEdit}>
                  Cancel <kbd>Esc</kbd>
                </button>
                <span className="user-edit-hint" id={`${editHintId}-edit`}>{turnRunning ? TURN_RUNNING_HINT : REPLACES_HINT}</span>
                <button
                  className="user-edit-action"
                  aria-disabled={turnRunning || undefined}
                  aria-describedby={turnRunning ? `${editHintId}-edit` : undefined}
                  onClick={() => {
                    if (turnRunning) return;
                    const trimmed = editText.trim();
                    if (trimmed && trimmed !== m.text) onEditSave?.(trimmed);
                    else cancelEdit();
                  }}
                >
                  Resend <kbd>{kbd('mod', 'enter')}</kbd>
                </button>
              </div>
            </div>
          </div>
        ) : blockAnswerWords && m.blockAnswer ? (
          // An answer to a block a reply showed (show_blocks): the block itself
          // shows what was picked, so the message is one line, its text a click away.
          // Its words follow the card's: Chinese for a Chinese title.
          <div className="t-block-answer">
            <FoldLine
              className="t-block-answer__line"
              lead={<span className="t-block-answer__mark" aria-hidden>↳</span>}
              open={answerOpen}
              onToggle={() => setAnswerOpen((open) => !open)}
              controls={answerOpen ? foldBodyId : undefined}
            >
              {m.blockAnswer.title ? blockAnswerWords.answered(m.blockAnswer.title) : blockAnswerWords.answeredUntitled}
            </FoldLine>
            {answerOpen && (
              <div
                id={foldBodyId}
                className="terminal-message terminal-message-user"
                lang={lang}
                data-density={density}
                style={{ fontFamily: 'var(--ui-font)', lineHeight: 'var(--message-body-leading)', letterSpacing: 0, color: 'var(--term-fg)', wordBreak: 'break-word' }}
              >
                <MarkdownContent text={userMarkdown(m.text)} size="sm" className={isDark ? 'prose-invert' : ''} features={USER_FEATURES} />
              </div>
            )}
          </div>
        ) : scheduledPrompt ? (
          <ScheduledPrompt text={m.text} lang={lang}>
            <MarkdownContent text={userMarkdown(m.text)} size="sm" className={isDark ? 'prose-invert' : ''} features={USER_FEATURES} />
          </ScheduledPrompt>
        ) : systemLine ? (
          <div className="mm-plan-result" title={systemLine.title}>
            <FoldLine
              className="mm-plan-result__line"
              lead={<span className="ic">{systemLine.icon}</span>}
              open={planBodyOpen}
              onToggle={() => {
                planOpenedByClick.current = !planBodyOpen;
                setPlanBodyOpen(!planBodyOpen);
              }}
              controls={planBodyOpen ? foldBodyId : undefined}
            >
              {systemLine.caption}
            </FoldLine>
            <Reveal show={planBodyOpen} scrollOnOpen={planOpenedByClick} find={{ probe: (query) => query.text(m.text), reveal: () => setPlanBodyOpen(true) }}>
              <div
                id={foldBodyId}
                className="terminal-message terminal-message-system mm-plan-result__body"
                lang={lang}
                data-density={density}
                style={{ fontFamily: 'var(--ui-font)', lineHeight: 'var(--message-body-leading)', letterSpacing: 0, color: 'var(--term-fg)', wordBreak: 'break-word' }}
              >
                {systemLine.crWake
                  ? <CrWakeComments wake={systemLine.crWake} fallback={<MarkdownContent text={userMarkdown(m.text)} size="sm" className={isDark ? 'prose-invert' : ''} features={USER_FEATURES} />} />
                  : <MarkdownContent text={userMarkdown(m.text)} size="sm" className={isDark ? 'prose-invert' : ''} features={USER_FEATURES} />}
              </div>
            </Reveal>
          </div>
        ) : (
        <div style={ownBubble ? { display: 'flex', justifyContent: 'flex-end' } : undefined}>
          <div
            className={`terminal-message ${ownBubble ? 'terminal-message-user' : 'terminal-message-system'}`}
            lang={lang}
            data-density={density}
            onClick={onMentionClick ? (e) => {
              const chip = (e.target as HTMLElement).closest('[data-mention]');
              if (chip) {
                const el = chip as HTMLElement;
                const name = el.dataset.mention!;
                const kind = el.dataset.mentionKind ?? 'context';
                // A chat's node id, or a page's id (kind 'page').
                const refId = el.dataset.nodeId ?? el.dataset.pageId;
                onMentionClick(name, kind, refId);
              }
            } : undefined}
            style={{
              fontFamily: 'var(--ui-font)',
              lineHeight: 'var(--message-body-leading)',
              letterSpacing: 0,
              color: 'var(--term-fg)',
              wordBreak: 'break-word',
            }}
          >
            {(m.threadMessage || m.companionSend) && <ThreadMessageSourceLine message={m} freshContext={freshContext} onMentionClick={onMentionClick} />}
            {handedOver && <div className="terminal-message-thread-source">From {handedOver.kind === 'today' ? <TodayItemLink itemId={handedOver.itemId} />
              : <SpawnParentLink fromNodeId={handedOver.fromNodeId} fromTitle={handedOver.fromTitle} onMentionClick={onMentionClick} />}</div>}
            {m.steered && <div className="terminal-message-steered" title="Sent to the active turn">Steered</div>}
            {m.skill && <SkillCaption skill={m.skill} workspaceId={workspaceId} />}
            {m.comments && m.comments.length > 0 && <CommentChips comments={m.comments} messageId={m.id} />}
            {m.quotedText && <QuoteChip text={m.quotedText} source={m.quoteSource} replyKey={replyQuoteKey(m.id, 'quote')} origin={quoteOrigin} onOpenOrigin={onOpenQuoteOrigin} />}
            {m.attachments && m.attachments.length > 0 && (
              <AttachmentPills items={m.attachments} workspaceId={workspaceId} />
            )}
            {m.streaming ? (
              <MarkdownContent
                text={userMarkdown(m.text)}
                size="sm"
                className={isDark ? 'prose-invert' : ''}
                features={userFeatures}
              />
            ) : reviewHead !== undefined ? (
              <ReviewPromptText
                text={m.text}
                head={reviewHead}
                renderText={(text) => (
                  <MarkdownContent
                    text={userMarkdown(text)}
                    size="sm"
                    className={isDark ? 'prose-invert' : ''}
                    features={userFeatures}
                  />
                )}
              />
            ) : (
              <CollapsibleUserText contentKey={m.text}>
                <MarkdownContent
                  text={userMarkdown(m.text)}
                  size="sm"
                  className={isDark ? 'prose-invert' : ''}
                  features={userFeatures}
                />
              </CollapsibleUserText>
            )}
          </div>
        </div>
        )}
        </UserMessageLayer>
        </AnimatePresence>
        </div>
      ) : (
        <div
          className={emptyFailedReply ? undefined : 'terminal-message terminal-message-assistant'}
          lang={lang}
          data-density={density}
          style={emptyFailedReply ? { display: 'contents' } : {
            // The pane's density scale (index.css); the user bubble's padding is CSS too.
            paddingTop: 'var(--msg-assistant-pad)',
            paddingBottom: 'var(--msg-assistant-pad)',
            // AI is flush left; user bubble floats independently on the right.
            paddingLeft: 0,
            paddingRight: 0,
            // Explicit 'none' so jsdom serializes borderLeft to '' (asserted by MessageBlock.test.tsx).
            borderLeft: 'none',
            borderRadius: 'var(--term-message-radius, 0px)',
            background: 'transparent',
            color: 'var(--term-fg)',
            fontFamily: 'var(--ui-font)',
          }}
        >
          <CodeBlockRunTargetProvider workspaceId={workspaceId} nodeId={nodeId} messageId={m.id} disabled={!!m.streaming || !!hideActions || !!readOnly}>
          <AgentTurnContext.Provider value={agentTurn}>
          {/* Earlier runs keep their columns while the tail drains. Each run also
              sees its own backlog in the commit that updates its markdown. */}
          <MarkdownTableLiveContext.Provider value={!!m.streaming || !!hideActions}>
          {/* One list per reply: the agent's own steps take the runtime's plan's place. */}
          {showThoughts && m.plan && m.plan.length > 0 && !(showSteps && hasSteps(m.blocks ?? [], m.toolCalls)) && (
            <TermPlanBlock entries={m.plan} />
          )}
          {!hasAssistantBlocks(m) && showThoughts && m.thought && (
            <TermThoughtBlock text={m.thought} streaming={m.streaming} runtimeId={runtimeId} />
          )}
          {!hasAssistantBlocks(m) && (
            <PendingIndicatorSlot show={!!m.streaming && !hidePendingIndicator && !m.text && !m.thought && m.toolCalls.length === 0} />
          )}
          {hasAssistantBlocks(m) ? (
            <BlockAssistantBody
              m={m}
              isDark={isDark}
              showThoughts={showThoughts}
              showSteps={showSteps}
              subagents={subagents}
              runtimeId={runtimeId}
              onSmoothingChange={onVisibleSmoothingChange}
              hidePendingIndicator={hidePendingIndicator}
              turnActive={!!m.streaming || !!hideActions}
              steers={steers}
              turnDurationMs={usageInfo?.durationMs}
            />
          ) : emptyFailedReply ? null : (
            <LegacyAssistantBody
              m={m}
              isDark={isDark}
              subagents={subagents}
              runtimeId={runtimeId}
              onSmoothingChange={onVisibleSmoothingChange}
            />
          )}
          </MarkdownTableLiveContext.Provider>
          </AgentTurnContext.Provider>
          </CodeBlockRunTargetProvider>
        </div>
      )}
      {!isUser && <SteeringReports reports={m.steeringReports} />}
      {!isUser && <TurnReceipts tools={m.toolCalls} workspaceId={workspaceId} backendConnectionId={backendConnectionId} enter={lateEnter} />}
      {!isUser && <MultiModelReceipt tools={m.toolCalls} backendConnectionId={backendConnectionId} readOnly={readOnly} />}
      {!isUser && <WorkflowScriptReceipt tools={m.toolCalls} backendConnectionId={backendConnectionId} readOnly={readOnly} />}
      {!isUser && <DelegationPolicyReceipt tools={m.toolCalls} backendConnectionId={backendConnectionId} readOnly={readOnly} />}
      {/* What the reply was based on: it reads its own store (only where PaneMessageList offers it), so this block's props stay as they are. */}
      {!isUser && <MessageAgentRuns subagents={subagents} toolCalls={m.toolCalls} />}
      {!isUser && workflowRuns && workflowRuns.length > 0 && (
        <MessageWorkflowRuns runs={workflowRuns} onOpen={onOpenWorkflowRun} enter={lateEnter} />
      )}
      <RevealOnShow show={!isUser && !!m.turnEnd && !(m.streaming || hideActions || isErrorTail)} enter={lateEnter}>
        {m.turnEnd && <TurnEndNote mark={m.turnEnd} onContinue={onContinue} />}
      </RevealOnShow>
      <RevealOnShow show={!isUser && !m.streaming && !!isErrorTail} enter={lateEnter}>
        <ErrorTail
          errorMessage={errorMessage}
          errorKind={errorKind}
          errorRecovery={errorRecovery}
          onRetry={onRetry}
          retryModels={retryModels}
          onRetryOnModel={onRetryOnModel}
          onRunAgain={onRunAgain}
          onTestConnection={onTestConnection}
          planStep={planStep}
          runtimeId={runtimeId}
          workspaceId={workspaceId}
          plan={errorPlan}
          source={errorSource}
          trail={errorTrail}
          failedAt={errorFailedAt}
          backendConnectionId={backendConnectionId}
          onDecline={onDeclineContinuation}
        />
      </RevealOnShow>
      {turnAnchors && turnAnchors.length > 0 && (
        <BranchAnchorsSection anchors={turnAnchors} onOpenBranch={onOpenBranch} />
      )}
      </MessageHighlight>
      </BranchQuoteMarks>
      <RevealOnShow show={confirmRetry && !editing}>
        <div
          className="user-edit-footer"
          role="group"
          aria-label="Retry this turn"
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelRetry(); }
            if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (!turnRunning) runRetry(); }
          }}
        >
          <button type="button" ref={retryCancelRef} className="user-edit-action" onClick={cancelRetry}>
            Cancel <kbd>Esc</kbd>
          </button>
          <span className="user-edit-hint" id={`${editHintId}-retry`}>{turnRunning ? TURN_RUNNING_HINT : REPLACES_HINT}</span>
          <button type="button" className="user-edit-action" onClick={turnRunning ? undefined : runRetry}
            aria-disabled={turnRunning || undefined} aria-describedby={turnRunning ? `${editHintId}-retry` : undefined}>
            Retry <kbd>↵</kbd>
          </button>
        </div>
      </RevealOnShow>
      {/* What the turn left, between its answer and the meta line: files changed, then the agents still at work. */}
      {!isUser && changesReceipt && workspaceId !== undefined && (
        <DiffReceipt message={m} workspaceId={workspaceId} enter={changesReceiptEnters} />
      )}
      {!isUser && rosterSubagents && rosterCard && <AtWorkCard nodeId={nodeId ?? null} workspaceId={workspaceId} agents={rosterSubagents} />}
      {!(m.streaming || hideActions || runContinues || editing || confirmRetry) && (
        isUser ? (
          // In a pane transcript the row floats under the message, over the
          // next line, instead of holding space (.t-user-msg-actions in
          // index.css): at the bubble's right edge, or at the left edge of a
          // line from elsewhere (a result, a thread message, a wake). It takes
          // pointers only while its buttons show, so its box never swallows a
          // click or tap meant for that line.
          <div className={ownBubble ? 't-user-msg-actions' : 't-user-msg-actions t-user-msg-actions--start'} style={{ display: 'flex', justifyContent: ownBubble ? 'flex-end' : 'flex-start' }}>
            <MessageActions
              message={m}
              index={index}
              contextNames={contextNames}
              time={messageTimes === 'actions' ? formatMessageTime(m.createdAt) : ''}
              copyText={copyText}
              onRetry={onRetry ? () => {
                if (hasLaterMessages) setConfirmRetry(true);
                else onRetry();
              } : undefined}
              retryRef={retryButtonRef}
              onEdit={personMessage ? onEdit : undefined}
              editRef={editButtonRef}
              onBranch={onBranch}
              usageInfo={usageInfo}
            />
          </div>
        ) : (
          // The answer's meta line. Edit belongs to the user's message.
          <MessageActions
            message={m}
            index={index}
            answer
            pinned={!!pinned && !decorations}
            restVisible={actionsAtRest}
            time={messageTimes === 'actions' ? formatMessageTime(finishedAt ?? m.createdAt) : ''}
            copyText={copyText}
            // A failed turn's line has the action; the meta line does not repeat it.
            onRetry={isErrorTail ? undefined : onRetry}
            onBranch={onBranch}
            usageInfo={usageInfo}
            retries={retries}
            followUps={followUpsToggle}
            subagents={rosterSubagents}
          />
        )
      )}
      {decorations?.afterMessage ? decorations.afterMessage(m, { taintNote: taintNote ?? null }) : <CarriedTaintNote note={taintNote} enter={lateEnter} />}
    </>
  );
  // A user message is the containing block of its floating action row.
  const rootStyle: React.CSSProperties = isUser
    ? { marginBottom: 'var(--msg-gap)', position: 'relative' }
    : { marginBottom: 'var(--msg-gap)' };
  // `entrance` never changes, so neither does the root's element type: a
  // settled message keeps a plain div. The null PresenceContext lets the
  // message decide its own entrances: inside an AnimatePresence child that
  // was there on first render, motion would otherwise skip the entrance of
  // everything mounting later (this bubble, arriving thought blocks).
  // One message's own link policy (a posted check-in's allow-list, DESIGN-v2 §2.8).
  const messageLinks = !isUser ? decorations?.linkRendererFor?.(m) : undefined;
  const body = messageLinks
    ? <MarkdownLinkRendererContext.Provider value={messageLinks}>{contents}</MarkdownLinkRendererContext.Provider>
    : contents;
  return (
    <PresenceContext.Provider value={null}>
    <MessageMotionContext.Provider value={motionScope}>
      {entrance ? (
        <motion.div ref={rootRef} {...entrance} style={rootStyle}>
          {body}
        </motion.div>
      ) : (
        <div ref={rootRef} style={rootStyle}>
          {body}
        </div>
      )}
    </MessageMotionContext.Provider>
    </PresenceContext.Provider>
  );
}

function usageEqual(
  a: MessageBlockProps['usageInfo'],
  b: MessageBlockProps['usageInfo'],
): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  return a.durationMs === b.durationMs
    && a.credits === b.credits
    && a.unverifiable === b.unverifiable
    && a.totalTokens === b.totalTokens
    && a.inputTokens === b.inputTokens
    && a.cachedInputTokens === b.cachedInputTokens
    && a.outputTokens === b.outputTokens
    && a.reasoningOutputTokens === b.reasoningOutputTokens
    && a.contextUsagePercentage === b.contextUsagePercentage;
}

/** The list regroups each chunk; its placements keep their identity. */
function sameItems<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return !a?.length && !b?.length;
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function childAnchorsEqual(
  a: MessageBlockProps['turnAnchors'],
  b: MessageBlockProps['turnAnchors'],
): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (
      left.childNodeId !== right.childNodeId ||
      left.title !== right.title ||
      (left.messageCount ?? 0) !== (right.messageCount ?? 0) ||
      left.createdAt !== right.createdAt ||
      left.status !== right.status ||
      left.quotedText !== right.quotedText ||
      left.question !== right.question ||
      left.reply !== right.reply
    ) {
      return false;
    }
  }
  return true;
}

const MessageBlock = React.memo(MessageBlockInner, (prev, next) =>
  prev.m === next.m &&
  prev.finishedAt === next.finishedAt &&
  !!prev.changesReceipt === !!next.changesReceipt &&
  (prev.messageTimes ?? 'actions') === (next.messageTimes ?? 'actions') &&
  prev.workspaceId === next.workspaceId &&
  prev.nodeId === next.nodeId &&
  prev.backendConnectionId === next.backendConnectionId &&
  prev.index === next.index &&
  prev.isDark === next.isDark &&
  prev.showThoughts === next.showThoughts &&
  !!prev.showSteps === !!next.showSteps &&
  prev.density === next.density &&
  !!prev.onRetry === !!next.onRetry &&
  prev.retryModels === next.retryModels &&
  prev.onRetryOnModel === next.onRetryOnModel &&
  !!prev.hasLaterMessages === !!next.hasLaterMessages &&
  !!prev.onEdit === !!next.onEdit &&
  prev.editing === next.editing &&
  !!prev.turnRunning === !!next.turnRunning &&
  usageEqual(prev.usageInfo, next.usageInfo) &&
  (prev.retries ?? 0) === (next.retries ?? 0) &&
  !!prev.isErrorTail === !!next.isErrorTail &&
  prev.errorMessage === next.errorMessage &&
  prev.errorKind === next.errorKind &&
  prev.errorRecovery === next.errorRecovery &&
  prev.onRunAgain === next.onRunAgain &&
  !!prev.onContinue === !!next.onContinue &&
  prev.onTestConnection === next.onTestConnection &&
  prev.planStep === next.planStep &&
  prev.errorPlan === next.errorPlan &&
  prev.errorSource === next.errorSource &&
  prev.errorTrail === next.errorTrail &&
  prev.errorFailedAt === next.errorFailedAt &&
  prev.onDeclineContinuation === next.onDeclineContinuation &&
  !!prev.freshContext === !!next.freshContext &&
  prev.subagents === next.subagents &&
  prev.runtimeId === next.runtimeId &&
  childAnchorsEqual(prev.quoteAnchors, next.quoteAnchors) &&
  replyQuotesEqual(prev.replyQuotes, next.replyQuotes) &&
  quoteOriginEqual(prev.quoteOrigin, next.quoteOrigin) &&
  prev.onOpenQuoteOrigin === next.onOpenQuoteOrigin &&
  childAnchorsEqual(prev.turnAnchors, next.turnAnchors) &&
  sameItems(prev.workflowRuns, next.workflowRuns) &&
  prev.onOpenWorkflowRun === next.onOpenWorkflowRun &&
  prev.onOpenBranch === next.onOpenBranch &&
  prev.contextNames === next.contextNames &&
  (prev.taintNote ?? null) === (next.taintNote ?? null) &&
  prev.onMentionClick === next.onMentionClick &&
  prev.onVisibleSmoothingChange === next.onVisibleSmoothingChange &&
  sameSteers(prev.steers, next.steers) &&
  !!prev.hidePendingIndicator === !!next.hidePendingIndicator &&
  !!prev.hideActions === !!next.hideActions &&
  !!prev.pinned === !!next.pinned &&
  !!prev.continuesRun === !!next.continuesRun &&
  !!prev.runContinues === !!next.runContinues &&
  !!prev.readOnly === !!next.readOnly &&
  // A new reply moves "latest" off the previous one, whose `m` is unchanged.
  !!prev.actionsAtRest === !!next.actionsAtRest &&
  prev.followUpsToggle === next.followUpsToggle &&
  sameRoster(prev.rosterSubagents, next.rosterSubagents) &&
  !!prev.rosterCard === !!next.rosterCard &&
  prev.highlight === next.highlight,
  // `fresh` is left out on purpose: it is read on mount only and turns false
  // a second later, which must not re-render every recent message. So is
  // `changesReceiptEnters`: the receipt reads it when it mounts.
);

export { MessageBlock };
export type { MessageBlockProps };
