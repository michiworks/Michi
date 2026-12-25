import React, { useRef } from 'react';
import { MotionConfig } from 'motion/react';
import { LabelSwap } from './agentBlockMotion';
import { LABEL_DWELL_MS, useDwell } from './useDwell';
import type { AssistantBlock, ChatNodeState, SubagentInfo, ToolCallState } from '../../state/chatTypes';
import type { PlanEntry } from '../../services/api';
import { answerBlockShowsText, blocksShowNothing, splitAssistantRuns, tailRunsFormAgentCluster } from '../../state/streamingProjection';
import { hasAssistantBlocks } from '../../state/assistantBlocks';
import { isRunningStatus, isHiddenInternalTool } from './toolCallGrouping';
import { hasSteps } from './stepParts';
import { linkRunsToSpawnCalls } from './agentRuns/agentRunSubagent';
import { useNow } from '../../hooks/useNow';
import { useFresh } from '../../motion/useFresh';
import { isAwaitingUserInput } from '../../state/askUserSelectors';
import { formatElapsedMs } from './toolCallGrouping';

/**
 * Phase 1 "backend is working" indicator — runtime-agnostic.
 *
 * The stream pipe already carries every signal we need (thought/tool deltas,
 * heartbeats), but the UI only showed liveness in three narrow spots: the
 * in-bubble three-dot placeholder (brand-new turn only), the blinking answer
 * cursor (visible-text only), and a static tool chip. That leaves long silent
 * gaps — a 30s bash call, or extended thinking while thoughts are collapsed —
 * looking frozen. This row fills exactly those gaps by deriving a descriptive
 * label from existing node state. No new stream event required.
 *
 * Deliberately returns null while visible answer text is streaming (the cursor
 * already shows that), while the turn is brand-new and empty (MessageBlock's
 * ThinkingIndicator owns that; when this row does show a label for that turn,
 * PaneMessageList hides those dots instead), while the tail thought block's header already
 * shows a live Thinking…/Working… status, and while subagents the turn waits
 * for are working (their delegation lines spin). Agents in the conversation's
 * card (AtWorkCard) have still marks there and no line, so they do not count.
 */

export interface StreamActivity {
  /** Short human label, e.g. "Thinking", "Running bash", "Working". */
  label: string;
  /**
   * Optional leading qualifier rendered before the label, e.g. "Step 3/7".
   * Kiro-only (derived from plan entries); Claude never emits a plan so this
   * stays undefined and the row degrades to the Phase 1 label alone.
   */
  detail?: string;
  /** Runtime prose and plan text can change inside one activity. */
  mode: string;
  /** The agent is waiting on the person; no motion or elapsed counter. */
  waiting?: boolean;
}

const MAX_PLAN_STEP = 48;

function truncate(value: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, Math.max(0, max - 1))}…`;
}

/**
 * Derive a "Step N/M · <content>" activity from a Kiro plan. Returns null when
 * there's no plan, no in-progress entry, or the entries are malformed. The
 * step number is the 1-based position of the in-progress entry within the full
 * list (not a count of completed), matching how the plan reads top-to-bottom.
 */
function planStepActivity(plan: PlanEntry[] | undefined): StreamActivity | null {
  if (!plan || plan.length === 0) return null;
  const idx = plan.findIndex((e) => e.status === 'in_progress');
  if (idx < 0) return null;
  const entry = plan[idx];
  const content = entry.content?.trim();
  return {
    mode: `step-${idx}`,
    detail: `Step ${idx + 1}/${plan.length}`,
    label: content ? truncate(content, MAX_PLAN_STEP) : 'Working',
  };
}

/**
 * How the message list renders thoughts. When omitted, no thought block is
 * assumed to be visible and the fallback labels always render.
 */
export interface StreamActivityRenderContext {
  /** prefs.showThoughts — thought blocks render at all. */
  showThoughts: boolean;
  /** Where the reply's last stretch starts (after a steered message), while steps draw as a card (prefs.enableSteps). */
  stepsFrom?: number;
  /** The agents the conversation's card shows (AtWorkCard): neither they nor the calls that started them have a line. */
  cardAgents?: readonly SubagentInfo[];
}

/**
 * True when the tail thought block's line is already showing a live
 * "Thinking…"/"Working…" status, making the bare fallback row a duplicate.
 * Mirrors BlockAssistantBody, which keeps the tail agent cluster live for the
 * whole streaming message (running tools are already handled before this is
 * consulted).
 */
function thoughtHeaderIsLive(
  blocks: readonly AssistantBlock[],
  messageStreaming: boolean,
  ctx: StreamActivityRenderContext | undefined,
): boolean {
  if (!ctx?.showThoughts || !messageStreaming) return false;
  return tailRunsFormAgentCluster(splitAssistantRuns(blocks));
}

/**
 * The newest tool group of a streaming turn stays live between its calls (the
 * row says "Working…" after a pause), so that row is the live signal: true when
 * the turn's last run ends in a group with a visible tool (MessageBlock passes
 * that group `live`).
 */
function toolRowIsLive(blocks: readonly AssistantBlock[], toolCalls: readonly ToolCallState[]): boolean {
  const runs = splitAssistantRuns(blocks);
  const tail = runs[runs.length - 1];
  if (!tail || tail.kind !== 'answer') return false;
  for (let i = tail.blocks.length - 1; i >= 0; i--) {
    const block = tail.blocks[i];
    if (block.kind === 'answer' && !answerBlockShowsText(block)) continue;
    if (block.kind !== 'tool') return false;
    const tool = toolCalls.find((t) => t.id === block.toolCallId);
    if (tool && !isHiddenInternalTool(tool.title)) return true;
  }
  return false;
}

/**
 * The pending permission's tool row is on screen: that row already reads
 * "Waiting for you" (AwaitingApprovalContext), so the standalone row stays out.
 */
function toolRowShowsPermission(node: ChatNodeState): boolean {
  const last = node.messages[node.messages.length - 1];
  const toolCallId = node.pendingPermission?.toolCallId;
  return last?.role === 'assistant' && last.toolCalls.some(
    (t) => isRunningStatus(t.status) && !isHiddenInternalTool(t.title) && (!toolCallId || t.id === toolCallId),
  );
}

/**
 * Pure label derivation. Returns null when no standalone row should render.
 * Exported for unit testing — keep it free of React/timing concerns.
 */
export function deriveStreamActivity(
  node: ChatNodeState,
  ctx?: StreamActivityRenderContext,
): StreamActivity | null {
  if (node.status === 'idle' && node.runtimeActivity) return { label: node.runtimeActivity, mode: 'runtime' };
  if (node.status !== 'streaming' || node.visibleResponseComplete) return null;
  // A question or a permission request holds the turn for the person: no dots, no clock.
  if (isAwaitingUserInput(node) || (node.pendingPermission && !toolRowShowsPermission(node))) {
    return { mode: 'waiting', label: 'Waiting for you', waiting: true };
  }
  if (node.cancelPhase === 'requested') return { mode: 'cancel-requested', label: 'Cancel requested' };
  if (node.cancelPhase === 'acknowledged') return { mode: 'cancel-acknowledged', label: 'Cancel acknowledged' };
  if (node.runtimeActivity) return { label: node.runtimeActivity, mode: 'runtime' };
  if (node.compacting) return { mode: 'compacting', label: 'Compacting' };

  const last = node.messages[node.messages.length - 1];
  const inCard = ctx?.cardAgents?.length ? linkRunsToSpawnCalls(ctx.cardAgents, last?.toolCalls ?? []) : undefined;
  // Working subagents have their own live lines. Don't double up while any of them are working.
  if (node.subagents?.some((s) => s.status === 'working' && !inCard?.some((agent) => agent.sessionId === s.sessionId))) return null;

  if (!last || last.role !== 'assistant') return { mode: 'working', label: 'Working' };
  // The calls with a line in the transcript.
  const toolCalls = inCard ? last.toolCalls.filter((tool) => !inCard.some((agent) => agent.parentToolCallId === tool.id)) : last.toolCalls;

  // Nothing on screen yet → MessageBlock's in-bubble dots own this, on the
  // same test it shows them by.
  const blocks = last.blocks ?? [];
  const hasNothingYet = hasAssistantBlocks(last)
    ? blocksShowNothing(blocks)
    : !last.text && !last.thought && last.toolCalls.length === 0;
  if (hasNothingYet) return null;

  // ToolCallGroup already shows visible running tools in both collapsed and
  // expanded states. Suppress this standalone row instead of repeating the
  // same status below the chips.
  const hasRunningTool = toolCalls.some(
    (t) => isRunningStatus(t.status) && !isHiddenInternalTool(t.title),
  );
  if (hasRunningTool) return null;

  // Hidden internal tools (set_branch_overview, set_follow_ups, etc.) aren't
  // rendered by ToolCallGroup, but ThinkingRunView's toolsActive check still
  // detects them and shows "Working…" in the ThoughtCard header. Suppress
  // this standalone indicator to avoid a duplicate "Working" row.
  const hasHiddenRunningTool = last.toolCalls.some(
    (t) => isRunningStatus(t.status) && isHiddenInternalTool(t.title),
  );
  if (hasHiddenRunningTool) return null;

  // The steps card's line is the live row, from its first list to the end of the reply.
  if (last.streaming && ctx?.stepsFrom !== undefined && hasSteps(blocks, last.toolCalls, ctx.stepsFrom)) return null;

  // While visible answer text streams, the text itself conveys liveness —
  // stay quiet regardless of plan state. An answer that shows nothing yet
  // (whitespace, a sentinel line) is not that. If the stream has gone idle
  // for over 2s (e.g. kiro-cli writing a file without emitting a tool_call
  // running event), fall through so the user sees "Working" dots.
  const tail = blocks[blocks.length - 1];
  if (tail?.kind === 'answer' && tail.streaming && answerBlockShowsText(tail)) {
    const idle = node.streamingIdleMs ?? 0;
    if (idle < 2000) return null;
    // Fall through — cursor hasn't moved in 2s, show activity indicator.
  }

  // The thought block's own header already says "Thinking…"/"Working…" with a
  // live timer; a second row underneath repeats it, plan step or not (the plan
  // block above marks the step in progress).
  if (thoughtHeaderIsLive(blocks, !!last.streaming, ctx)) return null;
  // Likewise the live tool row.
  if (last.streaming && toolRowIsLive(blocks, toolCalls)) return null;

  // Plan progress: richer than the bare Thinking/Working fallbacks, so it
  // takes over in a gap no other row shows as live. A runtime that emits no
  // plan falls straight through to the fallbacks below.
  const planStep = planStepActivity(last.plan);
  if (planStep) return planStep;

  // Tail block tells us what the model is mid-producing.
  if (tail?.kind === 'thinking' && tail.streaming) return { mode: 'thinking', label: 'Thinking' };

  // Blocks exist but nothing is actively streaming and no tool is running:
  // a real between-steps gap (e.g. extended thinking with thoughts collapsed,
  // or the model deciding its next move). This is the case that read as frozen.
  return { mode: 'working', label: 'Working' };
}

/** Only surface an elapsed counter once a turn has run long enough to matter. */
const ELAPSED_GRACE_MS = 3000;

const ROW_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  margin: '8px 0',
  fontSize: 'var(--fs-sm)',
  fontFamily: 'var(--ui-font)',
  color: 'var(--term-muted)',
};

/**
 * The row. It decides once, as it mounts, whether to fade in: only when its
 * turn has just started on screen; a re-show later in the turn or a remount
 * renders settled (MO-01). The indicator above it stays mounted for the
 * whole list, so the decision lives here, where each showing mounts.
 */
function ActivityRow({ startedAt, ariaLabel, children }: {
  startedAt?: number;
  ariaLabel: string;
  children: React.ReactNode;
}) {
  const fresh = useFresh(startedAt);
  return (
    <div role="status" aria-live="polite" aria-label={ariaLabel} className="t-stream-activity" data-fresh={fresh ? '' : undefined} style={ROW_STYLE}>
      {children}
    </div>
  );
}

function StreamActivityIndicatorInner({
  label: nextLabel,
  mode,
  detail: nextDetail,
  streamingStartedAt,
  live,
  waiting: nextWaiting = false,
  quiet = false,
}: {
  /** deriveStreamActivity's label; none renders nothing. */
  label?: string;
  mode?: string;
  detail?: string;
  streamingStartedAt?: number;
  /** The turn is streaming and its visible response is not complete. */
  live: boolean;
  waiting?: boolean;
  /** The dots alone, named only for the screen reader. */
  quiet?: boolean;
}) {
  // Elapsed ticker. Seeded from the store's streamingStartedAt so the timer
  // survives unmount/remount cycles (e.g. switching threads and back). Falls
  // back to mount-time if the field is somehow missing. The 1s setState
  // re-renders only this row — never the message list.
  const startRef = useRef<number>(streamingStartedAt ?? Date.now());
  if (streamingStartedAt && streamingStartedAt !== startRef.current) {
    startRef.current = streamingStartedAt;
  }
  const previouslyVisible = useRef(!!nextLabel);
  const next = React.useMemo(() => ({ label: nextLabel, detail: nextDetail, waiting: nextWaiting, mode: mode ?? '' }),
    [nextLabel, nextDetail, nextWaiting, mode]);
  const shown = useDwell(next, next.mode, LABEL_DWELL_MS, !!nextLabel && !!previouslyVisible.current);
  React.useLayoutEffect(() => { previouslyVisible.current = !!nextLabel; }, [nextLabel]);
  const { label, detail, waiting } = shown;
  // Stay mounted across label flips, but tick only for a visible running row.
  const ticking = live && !!label && !waiting;
  const elapsedMs = useNow(1_000, ticking) - startRef.current;

  // Render nothing (but stay mounted, preserving the timer across label flips
  // within a turn) when there's no standalone activity to show.
  if (!label) return null;

  const showElapsed = !quiet && ticking && elapsedMs >= ELAPSED_GRACE_MS;

  // The live region announces the activity when it changes, never the
  // ticking seconds (ST-27): they stay out of the label and aria-hidden.
  const ariaLabel = `${detail ? `${detail}, ` : ''}${label}`;

  return (
    <ActivityRow startedAt={streamingStartedAt} ariaLabel={ariaLabel}>
      <MotionConfig reducedMotion="always">
        <LabelSwap k={shown.mode} style={{ flex: '1 1 auto' }} layerStyle={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {!waiting && <span aria-hidden style={{ display: 'inline-flex', alignItems: 'center' }}>
            <span className="typing-dot" />
            <span className="typing-dot" style={{ animationDelay: '.15s' }} />
            <span className="typing-dot" style={{ animationDelay: '.3s' }} />
          </span>}
          {!quiet && detail && (
            <span style={{ color: 'var(--term-run)', fontVariantNumeric: 'tabular-nums' }}>
              {detail}
            </span>
          )}
          {!quiet && <span style={{ minWidth: 0, flex: '1 1 auto', overflowWrap: 'anywhere', color: waiting ? 'var(--term-waiting-text)' : undefined }}>
            {label}
          </span>}
        </LabelSwap>
      </MotionConfig>
      {showElapsed && (
        <span aria-hidden style={{ marginLeft: 'auto', flexShrink: 0, color: 'var(--term-muted)', fontVariantNumeric: 'tabular-nums' }}>
          {formatElapsedMs(elapsedMs)}
        </span>
      )}
    </ActivityRow>
  );
}

/**
 * Memoized on primitives (PaneMessageList derives the label once per render
 * with deriveStreamActivity), so streamed chunks skip it: it re-renders when
 * the label, detail or liveness changes, plus its own 1s tick.
 */
export const StreamActivityIndicator = React.memo(StreamActivityIndicatorInner);
