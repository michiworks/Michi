import React, { useId } from 'react';
import type { SubagentInfo } from '../../../state/chatTypes';
import { formatDurationMs, isFailedStatus, isRunningStatus } from '../toolCallGrouping';
import { openBackgroundWork, useBackgroundWorkNodeId } from '../backgroundWork/backgroundWorkEvents';
import { useConversationSubagent, useSubagentToneCounts } from '../backgroundWork/useConversationSubagent';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { FadeOnChange, GlyphSwap } from '../agentBlockMotion';
import { AgentRunTierMark } from '../agentRuns/AgentRunControls';
import { ClearedSteps } from './ClearedSteps';
import { CloseIcon, PanelRightOpenIcon } from '../icons';
import { HoverTip } from '../../ui/Popover';
import { StateGlyph } from '../backgroundWork/workCardParts';
import { AgentFace } from '../backgroundWork/WorkFace';
import { agentSeed } from '../backgroundWork/workItems';
import {
  SUBAGENT_TONE_COLOR,
  SUBAGENT_TONE_LABEL,
  rosterAllDone,
  shownSubagent,
  subagentDurationMs,
  subagentMissionSummary,
  subagentShownDurationMs,
  subagentSummary,
  subagentToolStatus,
  subagentTone,
  type SubagentSummaryTone,
  type SubagentTone,
} from './subagentPresentation';
import './AtWorkCard.css';

const MONO = 'var(--font-mono)';
const OPENS_ASIDE_STYLE: React.CSSProperties = {
  color: 'var(--term-muted)', flexShrink: 0, alignSelf: 'center', gridColumn: 5, justifySelf: 'end',
};

const ellipsis: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/**
 * Running → breathing dot, failed → red ×, completed → Background work's
 * green ✓, otherwise (stopped, ended, in background) a quiet dot. Without a
 * `tone`, a finished status reads completed, as its word does. A change of
 * kind cross-scales.
 */
export function SubagentStatusGlyph({ status, tone }: { status: string | undefined; tone?: SubagentTone }) {
  const failed = isFailedStatus(status);
  const running = isRunningStatus(status);
  const completed = !failed && !running && (tone === undefined || tone === 'completed');
  return (
    <GlyphSwap glyph={failed ? 'failed' : running ? 'running' : completed ? 'completed' : 'done'} style={{ width: 8, ...(failed ? null : { alignSelf: 'center' }) }}>
      {failed ? (
        <CloseIcon size={8} style={{ color: 'var(--term-danger)' }} />
      ) : completed ? (
        <StateGlyph state="completed" />
      ) : (
        <span aria-hidden className={running ? 'term-dot-i term-dot-i--run' : 'term-dot-i'} />
      )}
    </GlyphSwap>
  );
}

/**
 * Status word in the tone color, plus how long it took. Nothing while it
 * still runs: a background agent's recorded end is its launch turn's, not
 * its own. `active` is the conversation's view (subagentTone). A new word,
 * and the duration once it appears, fade in.
 */
export function SubagentToneLabel({ subagent, active, fontSize = 'var(--fs-xs)' }: { subagent: SubagentInfo; active?: boolean; fontSize?: string }) {
  const tone = subagentTone(subagent, active);
  const duration = tone === 'running' || tone === 'background'
    ? undefined
    : active === undefined ? subagentDurationMs(subagent) : subagentShownDurationMs(subagent, active, Date.now());
  return (
    <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 6, flexShrink: 0, fontSize }}>
      <FadeOnChange k={tone} style={{ color: SUBAGENT_TONE_COLOR[tone] }}>{SUBAGENT_TONE_LABEL[tone]}</FadeOnChange>
      <FadeOnChange k={duration !== undefined ? 'duration' : null} style={{ fontFamily: MONO, color: 'var(--term-muted)' }}>
        {duration !== undefined && formatDurationMs(duration)}
      </FadeOnChange>
    </span>
  );
}

const SUMMARY_COLOR: Partial<Record<SubagentSummaryTone, string>> = {
  result: 'var(--term-mid)',
  error: 'var(--term-danger-text)',
  mission: 'var(--term-muted)',
};

/** The error, the result's first line or the mission. */
export function SubagentSummaryText({ summary }: { summary: { tone: SubagentSummaryTone; text: string } }) {
  return (
    <span
      data-testid="subagent-summary-text"
      data-summary-tone={summary.tone}
      style={{ ...ellipsis, flex: 1, fontSize: 'var(--fs-xl)', color: SUMMARY_COLOR[summary.tone] }}
    >
      {summary.text}
    </span>
  );
}

// Name, summary and status share a baseline; the leading glyph centres itself (.agent-line--sub > .agent-line__ico).
const lineStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: 8,
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  fontFamily: 'var(--ui-font)',
  textAlign: 'left',
};

/** No fill or ink: the button's class (.agent-line) owns both, hover included. */
const buttonReset: React.CSSProperties = {
  border: 0,
  margin: 0,
  font: 'inherit',
  cursor: 'pointer',
};

/**
 * One subagent on one line: glyph, name, what it does now (or returned),
 * status. With a roster entry and a conversation to scope to, the whole line
 * opens the Background work drawer on that agent; the transcript itself no
 * longer unfolds task, activity or result.
 *
 * In a conversation the line shows the agent as the conversation knows it,
 * like the drawer. A background agent's line records its launch instead
 * (`launched`): the turn did not wait for it, so the line is not a turn
 * signal (UX-AG-03); the conversation's card (AtWorkCard) and the drawer say
 * how it is doing (owner 2026-12-09).
 */
export function SubagentSummaryLine({
  subagent: ownCopy,
  name,
  status: ownStatus,
  turnedAway,
  fallback,
  launched = false,
  glyph,
  style,
  className,
}: {
  /** The roster entry. Without one there is nothing to open. */
  subagent?: SubagentInfo;
  name: string;
  /** Tool-status vocabulary (a delegation chip's status). */
  status: string | undefined;
  /**
   * The call never started an agent and nothing failed (the delegation policy
   * redirected it): this word, quietly, in place of the failed mark and word.
   */
  turnedAway?: string;
  /** Mission from the delegation input when the roster has none. */
  fallback?: string;
  /**
   * Its parent did not wait for it (SubagentInfo.background): the line names
   * its task and, quietly, "started", and later turns leave it so.
   */
  launched?: boolean;
  /** Leading glyph naming the kind; the status dot sits beside the label. */
  glyph: React.ReactNode;
  style?: React.CSSProperties;
  className: string;
}) {
  const nodeId = useBackgroundWorkNodeId();
  const hintId = useId();
  // Another turn holds a copy of this agent too (a newer status, or the
  // launch turn's steps): show the folded copy and its status. With one
  // copy only, the caller's status stands (it knows legacy rosters).
  const conversation = useConversationSubagent(nodeId, ownCopy?.sessionId);
  const shown = launched ? shownSubagent(ownCopy, undefined) : shownSubagent(ownCopy, conversation);
  const { subagent, active } = shown;
  const status = shown.folded ? subagentToolStatus(shown.subagent, shown.active) : ownStatus;
  // Shown in place of the status: how the call ended, not how the agent is doing.
  const callWord = turnedAway ?? (launched ? 'started' : undefined);
  const running = !launched && isRunningStatus(status);
  const failed = !callWord && isFailedStatus(status);
  // The agent's own tone when the line shows it, else the status word alone.
  const tone = subagent && status === subagentToolStatus(subagent, active) ? subagentTone(subagent, active) : undefined;
  // While it runs the line names its task, not what it does now: Background work shows that.
  const summary = running || launched
    ? subagentMissionSummary(subagent, { fallback, title: name })
    : subagentSummary(subagent, { running, fallback, title: name });
  const statusColor = failed ? 'var(--term-danger-text)' : running ? 'var(--term-run)' : 'var(--term-digest)';
  const statusTone = failed ? 'failed' : running ? 'running' : 'completed';
  const statusSize = 'var(--fs-md)';
  const nameLook: React.CSSProperties = { fontSize: 'var(--fs-xl)', fontWeight: 500, color: failed ? 'var(--term-danger-text)' : 'var(--term-mid)' };
  const content = (
    <>
      {glyph}
      <span data-subagent-name="" style={{ ...ellipsis, flexShrink: 0, maxWidth: '45%', ...nameLook }}>
        {name}
      </span>
      {summary ? <SubagentSummaryText summary={summary} /> : <span style={{ flex: 1 }} />}
      {/* An Agent Run whose changes land at once says so with its tier's glyph. */}
      {subagent && <AgentRunTierMark sessionId={subagent.sessionId} />}
      <span style={{ flexShrink: 0, paddingLeft: 8, display: 'inline-flex', alignItems: 'baseline', gap: 5 }}>
        {callWord ? <span style={{ fontSize: statusSize, color: 'var(--term-muted)' }}>{callWord}</span> : <>
          {/* The leading glyph names the kind; the dot says the state. */}
          <SubagentStatusGlyph status={status} tone={tone} />
          {subagent && tone
            ? <SubagentToneLabel subagent={subagent} active={active} fontSize={statusSize} />
            : <FadeOnChange k={statusTone} style={{ fontSize: statusSize, color: statusColor }}>{SUBAGENT_TONE_LABEL[statusTone]}</FadeOnChange>}
        </>}
      </span>
    </>
  );
  const line = !subagent || !nodeId ? (
    <div data-testid="subagent-summary" className={className} style={{ ...lineStyle, ...style }}>{content}</div>
  ) : (
    <HoverTip label="Show in background work">
      <button
        type="button"
        data-testid="subagent-summary"
        data-subagent-id={subagent.sessionId}
        aria-haspopup="dialog"
        aria-describedby={hintId}
        className={className}
        onClick={() => openBackgroundWork({ nodeId, focus: { kind: 'subagent', sessionId: subagent.sessionId } })}
        style={{ ...buttonReset, ...lineStyle, ...style }}
      >
        {/* The line's content is its name (what the agent does or returned); the hint is its description. */}
        {content}
        <PanelRightOpenIcon size={13} style={OPENS_ASIDE_STYLE} />
        <span id={hintId} hidden>Show in background work</span>
      </button>
    </HoverTip>
  );
  return subagent?.eventsClearedAt === undefined ? line : <>{line}<ClearedSteps /></>;
}

/**
 * The conversation's inline roster (inlineSubagentRoster) once every agent is
 * Done, when its card (AtWorkCard) is gone: one part of the answer's meta
 * line, their faces and "3 agents" (fewer faces and "3" on a phone, where
 * more does not fit beside Explore further). It shows when the meta line does: at rest under the
 * latest answer, on hover or a tap under an earlier one. It opens the
 * Background work drawer on these agents.
 */
export function MessageSubagentsMeta({ subagents }: { subagents: readonly SubagentInfo[] }) {
  const nodeId = useBackgroundWorkNodeId();
  const hintId = useId();
  const phone = usePhoneLayout();
  const counts = useSubagentToneCounts(nodeId, subagents);
  if (subagents.length === 0 || !rosterAllDone(counts)) return null;
  const count = subagents.length;
  const name = `${count} ${count === 1 ? 'subagent' : 'subagents'}`;
  const content = (
    <>
      <span className="at-work-faces" aria-hidden="true">
        {subagents.slice(0, phone ? 3 : 6).map(({ sessionId }) => <AgentFace key={sessionId} seed={agentSeed(sessionId)} size={16} mood="done" />)}
      </span>
      <span>{phone ? count : `${count} ${count === 1 ? 'agent' : 'agents'}`}</span>
    </>
  );
  if (!nodeId) {
    return (
      <span className="t-answer-meta__part">
        <span data-testid="message-subagents-meta" className="t-answer-meta__agents" role="img" aria-label={name}>{content}</span>
      </span>
    );
  }
  return (
    <span className="t-answer-meta__part">
      <HoverTip label="Show in background work">
        <button
          type="button"
          data-testid="message-subagents-meta"
          className="t-answer-meta__agents"
          aria-label={name}
          aria-haspopup="dialog"
          aria-describedby={hintId}
          // The meta text's usage title is not this button's.
          title=""
          onClick={(e) => {
            e.stopPropagation();
            openBackgroundWork({ nodeId, subagentIds: subagents.map((subagent) => subagent.sessionId) });
          }}
        >
          {content}
        </button>
      </HoverTip>
      <span id={hintId} hidden>Show in background work</span>
    </span>
  );
}
