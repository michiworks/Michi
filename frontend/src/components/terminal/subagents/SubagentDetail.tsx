import React, { useId, useState } from 'react';
import { isAgentRunSessionId } from '../agentRuns/agentRunSubagent';
import { AgentRunDetailChanges, AgentRunDetailFoot, AgentRunDetailHead, useAgentRunNeedsYou } from '../agentRuns/AgentRunControls';
import { formatTokenCount } from 'michi-shared';
import type { SubagentActivity, SubagentInfo } from '../../../state/chatTypes';
import MarkdownContent from '../../MarkdownContent';
import { formatDurationMs, isFailedStatus, isRunningStatus } from '../toolCallGrouping';
import { stepParts, subagentToolCount, subagentTone } from './subagentPresentation';
import { ClearedSteps } from './ClearedSteps';
import { ClampedSection, DetailFold, DetailFooter } from './detailParts';
import { CloseIcon, TurningChevronRightIcon } from '../icons';

/**
 * The expanded body of a subagent in the Background work drawer, opened in
 * place under its row. It shows little until asked: what the agent does now
 * (its newest steps while it runs), what it needs, and what it returned or
 * why it failed. Its changes, its steps and its task wait behind fold rows,
 * and the last row says what ran it beside its one action.
 *
 * It follows a workflow agent's detail: no box and no fill, every part
 * starting where the row's name starts. Its length is on the row, on the
 * row's one clock, so the detail does not repeat it.
 */

const MONO = 'var(--font-mono)';
/** The newest steps the opened list shows before "N earlier", the live block's lines counted. */
const ACTIVITY_PREVIEW = 12;
/** The newest steps shown while it runs, above the folds. */
const LIVE_STEPS = 3;
const NO_ACTIVITY: readonly SubagentActivity[] = [];

const ellipsis: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/** A tool as a small label and its argument in quiet mono, like the row's summary. */
function StepLine({ item, now }: { item: SubagentActivity; now: boolean }) {
  const { tool, arg } = stepParts(item);
  if (!tool) {
    return <span style={{ ...ellipsis, flex: 1, fontSize: 'var(--fs-sm)', color: 'var(--term-mid)' }}>{arg}</span>;
  }
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
      <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', lineHeight: '16px', padding: '0 5px', borderRadius: 'var(--ui-radius-sm)', background: 'var(--term-alt)', color: 'var(--term-mid)' }}>{tool}</span>
      {arg && <span style={{ ...ellipsis, fontFamily: MONO, fontSize: 'var(--fs-xs)', color: now ? 'var(--term-fg)' : 'var(--term-muted)', fontVariantLigatures: 'none' }}>{arg}</span>}
    </span>
  );
}

function stepFailed(item: SubagentActivity): boolean {
  return isFailedStatus(item.status) || item.status === 'interrupted';
}

/** A step's line, in the live block and in the list: its failure mark, what it is, and "now" or how long it took. */
function StepBody({ item, running }: { item: SubagentActivity; running: boolean }) {
  // The step at work while the agent runs: said by its place and "now", not a light.
  const now = running && item.kind === 'tool' && isRunningStatus(item.status);
  const duration = item.startedAt !== undefined && item.endedAt !== undefined && item.endedAt >= item.startedAt
    ? item.endedAt - item.startedAt
    : undefined;
  return (
    <>
      {stepFailed(item) && <CloseIcon size={8} style={{ flexShrink: 0, color: 'var(--term-danger)' }} />}
      <StepLine item={item} now={now} />
      {(now || duration !== undefined) && (
        <span style={{ flexShrink: 0, paddingLeft: 8, fontFamily: MONO, fontSize: 'var(--fs-xs)', color: now ? 'var(--term-fg)' : 'var(--term-faint)' }}>
          {now ? 'now' : formatDurationMs(duration!)}
        </span>
      )}
    </>
  );
}

function ActivityRow({ item, running, startOpen }: { item: SubagentActivity; running: boolean; startOpen: boolean }) {
  const hasOutput = item.kind === 'tool' && !!item.output;
  const [open, setOpen] = useState(startOpen && hasOutput);
  return (
    <li data-testid="subagent-activity-row" data-activity-kind={item.kind}>
      <div
        role={hasOutput ? 'button' : undefined}
        tabIndex={hasOutput ? 0 : undefined}
        aria-expanded={hasOutput ? open : undefined}
        onClick={hasOutput ? () => setOpen((value) => !value) : undefined}
        onKeyDown={hasOutput ? (event) => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpen((value) => !value); }
        } : undefined}
        className="subagent-step"
      >
        <StepBody item={item} running={running} />
        {hasOutput && (
          <span aria-hidden className="subagent-step__chev-box">
            <TurningChevronRightIcon size="sm" groupClassName="subagent-step__chev" />
          </span>
        )}
      </div>
      {open && hasOutput && (
        <pre className="term-scrollbar subagent-step__out" data-failed={stepFailed(item) || undefined}>{item.output}</pre>
      )}
    </li>
  );
}

/** The newest steps while it runs, newest on top: lines to read, with nothing to open. */
function LiveSteps({ items }: { items: readonly SubagentActivity[] }) {
  return (
    <ul data-testid="subagent-live" aria-label="Latest steps" className="subagent-live">
      {items.map((item) => (
        <li key={item.id} data-testid="subagent-live-step" className="subagent-live__line">
          <StepBody item={item} running />
        </li>
      ))}
    </ul>
  );
}

/**
 * Every step behind one fold row, newest first. The steps the live block
 * shows are not repeated; the newest twelve (the live block's counted) list
 * at once and the rest wait behind "N earlier". A failed agent's newest
 * failed step starts with its output open, the first time the list opens.
 * While the live block shows, the row is the rest of the list under it,
 * "N earlier" in the compact density, and there is none when it shows all.
 */
function Steps({ subagent, live, running, failed }: {
  subagent: SubagentInfo;
  /** How many of the newest steps the live block shows. */
  live: number;
  running: boolean;
  failed: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [earlierOpen, setEarlierOpen] = useState(false);
  const [firstOpening, setFirstOpening] = useState(true);
  const panelId = useId();
  const earlierId = useId();
  const cleared = subagent.eventsClearedAt !== undefined;
  const activity = subagent.activity ?? NO_ACTIVITY;
  const dropped = subagent.activityDropped ?? 0;
  const rest = activity.slice(0, activity.length - live).reverse();
  const shown = Math.max(0, ACTIVITY_PREVIEW - live);
  const first = rest.slice(0, shown);
  const earlier = rest.slice(shown);
  const failedSteps = failed ? activity.filter(stepFailed) : NO_ACTIVITY;
  const startOpenId = firstOpening ? failedSteps[failedSteps.length - 1]?.id : undefined;
  const count = cleared ? undefined : (
    <>
      {activity.length + dropped}
      {failedSteps.length > 0 && <span className="subagent-fold__bad"> · {failedSteps.length} failed</span>}
    </>
  );
  // Every step is in the live block: nothing is left to fold.
  if (!cleared && rest.length === 0 && dropped === 0) return null;
  // Under the live block the row reads as what is left of the list.
  const underLive = live > 0 && !cleared;
  const list = (label: string, items: readonly SubagentActivity[]) => items.length > 0 && (
    <ol aria-label={label} className="subagent-steps">
      {items.map((item) => <ActivityRow key={item.id} item={item} running={running} startOpen={item.id === startOpenId} />)}
    </ol>
  );
  const notKept = dropped > 0 && (
    <div className="subagent-steps__dropped">{dropped} earlier {dropped === 1 ? 'step' : 'steps'} not kept</div>
  );
  const toggle = () => {
    // Closing ends the first opening: a failed step's output opens by itself once.
    if (open) setFirstOpening(false);
    setOpen((value) => !value);
  };
  return (
    <>
      {underLive
        ? <DetailFold label={`${rest.length + dropped} earlier`} density="compact" open={open} onToggle={toggle} controls={open ? panelId : undefined} />
        : <DetailFold label="Steps" count={count} open={open} onToggle={toggle} controls={open ? panelId : undefined} />}
      {open && (
        <div id={panelId} className="subagent-panel">
          {cleared ? <ClearedSteps /> : (
            <>
              {list('Steps', first)}
              {earlier.length > 0 ? (
                <>
                  <DetailFold label={`${earlier.length} earlier`} density="compact" open={earlierOpen} onToggle={() => setEarlierOpen((value) => !value)} controls={earlierOpen ? earlierId : undefined} />
                  {earlierOpen && <div id={earlierId} className="subagent-panel">{list('Earlier steps', earlier)}{notKept}</div>}
                </>
              ) : notKept}
            </>
          )}
        </div>
      )}
    </>
  );
}

/** Stable DOM id tying a Background work row to the detail it expands. */
export function subagentDetailDomId(subagent: SubagentInfo): string {
  return `subagent-detail-${subagent.sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

export function SubagentDetail({ subagent, active, style, id }: {
  id?: string;
  subagent: SubagentInfo;
  /**
   * Whether the conversation counts it as running (isSubagentRunningIn). A
   * `working` entry it does not count shows no live step; without it,
   * `working` is taken at its word.
   */
  active?: boolean;
  /** Placement under the row (its margins line the text up with the row's name). */
  style?: React.CSSProperties;
}) {
  const activity = subagent.activity ?? NO_ACTIVITY;
  const running = subagent.status === 'working' && active !== false;
  const agentRun = isAgentRunSessionId(subagent.sessionId);
  const tone = subagentTone(subagent, active);
  // Reads "stopped" (SUBAGENT_TONE_LABEL), so its error is a reason, not a failure.
  const stopped = tone === 'cancelled';
  const cleared = subagent.eventsClearedAt !== undefined;
  const hasSteps = cleared || activity.length + (subagent.activityDropped ?? 0) > 0;
  // A Run that waits on the person leads with its request, not with the steps before it.
  const needsYou = useAgentRunNeedsYou(subagent.sessionId);
  const live = running && !cleared && !needsYou ? activity.slice(-LIVE_STEPS).reverse() : NO_ACTIVITY;
  const hasBody = !!subagent.prompt || hasSteps || !!subagent.error || !!subagent.result;
  const note = subagent.background && subagent.status !== 'working' && !subagent.outcome
    ? { text: 'Still running after this turn ended. Its result arrives with a later reply.', quiet: false }
    : !hasBody && !subagent.background
      ? { text: running ? 'Waiting for the first step…' : 'The runtime reported no detail for this subagent.', quiet: true }
      : undefined;
  const tokens = subagent.usage?.totalTokens !== undefined ? `${formatTokenCount(subagent.usage.totalTokens)} tokens` : undefined;
  // The Steps row counts the steps; where it shows no count, the footer keeps the runtime's tool count.
  const toolCount = !hasSteps || cleared ? subagentToolCount(subagent) : 0;
  const tools = toolCount > 0 ? `${toolCount} ${toolCount === 1 ? 'tool' : 'tools'}` : undefined;
  const ownLine = [subagent.model, tokens, tools, subagent.source];
  return (
    <div id={id ?? subagentDetailDomId(subagent)} data-testid="subagent-detail" className="subagent-detail" style={style}>
      {/* What an Agent Run waits on the person for, above what it does. */}
      {agentRun && <AgentRunDetailHead sessionId={subagent.sessionId} />}
      {live.length > 0 && <LiveSteps items={live} />}
      {subagent.error && (
        <ClampedSection kind="error" name={stopped ? 'Why it stopped' : 'Error'} label={stopped ? 'Why it stopped' : undefined} text={subagent.error}>
          <pre
            data-testid="subagent-error"
            data-error-tone={stopped ? 'stopped' : 'error'}
            style={{ margin: 0, fontFamily: MONO, fontSize: 'var(--fs-xs)', lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: stopped ? 'var(--term-mid)' : 'var(--term-danger-text)' }}
          >
            {subagent.error}
          </pre>
        </ClampedSection>
      )}
      {subagent.result && (
        <ClampedSection kind="result" name="Result" text={subagent.result}>
          <div data-testid="subagent-result" className="subagent-result">
            {/* Typography has no prose-xs; the wrapper size scales its em-based children. The detail's own size, as the task's. */}
            <MarkdownContent text={subagent.result} size="sm" style={{ fontSize: 'var(--fs-sm)', lineHeight: 1.5 }} />
          </div>
        </ClampedSection>
      )}
      {agentRun && <AgentRunDetailChanges sessionId={subagent.sessionId} />}
      {hasSteps && <Steps subagent={subagent} live={live.length} running={running} failed={tone === 'failed'} />}
      {subagent.prompt && (
        <ClampedSection kind="task" name="Task" label="Task" text={subagent.prompt}>
          <div data-testid="subagent-task" className="subagent-task-text">{subagent.prompt}</div>
        </ClampedSection>
      )}
      {note && <div className="subagent-note" data-quiet={note.quiet || undefined}>{note.text}</div>}
      {/* What ran it and what it cost; an Agent Run's line names its runtime and carries Stop and Open as chat. */}
      {agentRun
        ? <AgentRunDetailFoot sessionId={subagent.sessionId} counted={[tokens, tools]} unread={ownLine} />
        : <DetailFooter items={ownLine} />}
    </div>
  );
}
