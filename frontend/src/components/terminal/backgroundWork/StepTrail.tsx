import React, { useId, useMemo, useState } from 'react';
import type { SubagentActivity, ToolCallState } from '../../../state/chatTypes';
import MarkdownContent from '../../MarkdownContent';
import { AwaitingApprovalContext, LineRow, LiveGlyphContext, liveDuration, settledDuration, StepRows, ToolPathRootsContext, type StepRowItem } from '../AgentLineBlocks';
import { LineDrawerBody, useLineDrawer } from '../agentBlockMotion';
import { findRecoveries, isFailedStatus, isRunningStatus, toolOutcomeIcon } from '../toolCallGrouping';
import { stepParts } from '../subagents/subagentPresentation';
import { ClearedSteps } from '../subagents/ClearedSteps';
import { MoreLine } from './WorkList';
import { useWorkClock } from './workClock';

/** The latest finished steps shown; what came before folds behind one line. */
const LATEST = 3;
/** A fold of one row is no shorter than the row. */
const FOLD_MIN = 2;
const NO_ROOTS: readonly string[] = [];

const prose = (text: string, _streaming: boolean, key: string) => <MarkdownContent key={key} text={text} className="bgw-prose" />;

function isStep(item: StepRowItem): boolean {
  return item.kind !== 'text';
}

/** Where the shown part begins: LATEST steps from the end (one more while the last still runs), with the words that led to them. */
function cutAt(items: readonly StepRowItem[], live: boolean): number {
  let left = LATEST + (live ? 1 : 0);
  let at = items.length;
  while (at > 0 && left > 0) {
    at -= 1;
    if (isStep(items[at])) left -= 1;
  }
  if (at > 0 && !isStep(items[at - 1])) at -= 1;
  return items.slice(0, at).filter(isStep).length >= FOLD_MIN ? at : 0;
}

/** Between steps, or before the first: it works, and since when. */
function WorkingRow({ since }: { since?: number }) {
  const now = useWorkClock();
  const age = since === undefined ? 0 : now - since;
  return (
    <div className="agent-line-run agent-line-run--step">
      <LineRow step live view={{ icon: 'dot', lead: 'Working…', meta: age >= 1_000 ? liveDuration(age) : null }} />
    </div>
  );
}

export function StepTrail({ items, running, waitingOn, dropped = 0, cleared = false, roots = NO_ROOTS, since, atWork }: {
  items: readonly StepRowItem[];
  running: boolean;
  /** It waits for the person: its step at work is held, not running. */
  waitingOn?: string | null;
  /** Steps no longer kept. */
  dropped?: number;
  cleared?: boolean;
  /** The folder its paths read from. */
  roots?: readonly string[];
  /** Its last row is at work now, where the rows are not calls. */
  atWork?: boolean;
  /** When the gap it is in began. */
  since?: number;
}) {
  const [open, setOpen] = useState(false);
  const earlierId = useId();
  const tools = useMemo(() => items.flatMap((item) => (item.kind === 'tool' ? [item.tool] : [])), [items]);
  const recovered = useMemo(() => findRecoveries(tools), [tools]);
  const last = items[items.length - 1];
  const lastRuns = atWork ?? (last?.kind === 'tool' && isRunningStatus(last.tool.status));
  const at = cutAt(items, lastRuns);
  const earlier = items.slice(0, at);
  const steps = earlier.filter(isStep).length + dropped;
  const gap = running && !waitingOn && !lastRuns;
  if (cleared) return <div className="bgw-steps"><ClearedSteps /></div>;
  if (items.length === 0 && !gap) return null;
  return (
    <LiveGlyphContext.Provider value="dot">
      <AwaitingApprovalContext.Provider value={waitingOn ?? null}>
        <ToolPathRootsContext.Provider value={roots}>
          <div className="bgw-steps" data-testid="background-work-steps">
            {steps > 0 && (
              <MoreLine testId="background-work-earlier" open={open} onToggle={() => setOpen((value) => !value)}>
                {`${steps} earlier ${steps === 1 ? 'step' : 'steps'}`}
              </MoreLine>
            )}
            {open && steps > 0 && (
              <div id={earlierId}>
                {dropped > 0 && <p className="bgw-note">{dropped} not kept</p>}
                <StepRows items={earlier} recovered={recovered} renderProse={prose} />
              </div>
            )}
            <StepRows items={items.slice(at)} recovered={recovered} renderProse={prose} />
            {gap && <WorkingRow since={since} />}
          </div>
        </ToolPathRootsContext.Provider>
      </AwaitingApprovalContext.Provider>
    </LiveGlyphContext.Provider>
  );
}

/* ── A runtime's own agent reports its steps as activity, not as calls ── */

function ActivityStep({ item, running }: { item: SubagentActivity; running: boolean }) {
  const drawer = useLineDrawer(`activity ${item.id}`);
  const bodyId = useId();
  const now = useWorkClock();
  const live = running && isRunningStatus(item.status);
  const failed = isFailedStatus(item.status) || item.status === 'interrupted';
  const { tool, arg } = stepParts(item);
  const took = item.startedAt !== undefined && item.endedAt !== undefined ? item.endedAt - item.startedAt : undefined;
  const age = live && item.startedAt !== undefined ? now - item.startedAt : 0;
  const hasOutput = !!item.output;
  // Only its kind and title are read, for the icon.
  const call = { id: item.id, title: item.title, kind: item.toolKind?.toLowerCase(), status: item.status ?? 'completed' } as ToolCallState;
  return (
    <div className="agent-line-run agent-line-run--step">
      <LineRow step live={live} expanded={drawer.open} controls={hasOutput ? bodyId : undefined} onToggle={hasOutput ? drawer.toggle : undefined}
        view={{
          icon: live ? 'dot' : failed ? 'fail' : toolOutcomeIcon(call), lead: tool ?? arg, rest: tool ? arg : undefined, restKind: 'cmd',
          meta: live ? (age >= 1_000 ? liveDuration(age) : null) : took !== undefined && took >= 1_000 ? settledDuration(took) : null,
        }} />
      {hasOutput && (
        <LineDrawerBody drawer={drawer} id={bodyId} className="agent-line-body">
          <pre className="bgw-output term-scrollbar">{item.output}</pre>
        </LineDrawerBody>
      )}
    </div>
  );
}

export function activityItems(activity: readonly SubagentActivity[], running: boolean): StepRowItem[] {
  return activity.map((item): StepRowItem => (item.kind === 'message'
    ? { kind: 'text', key: item.id, text: item.title }
    : { kind: 'node', key: item.id, node: <ActivityStep item={item} running={running} /> }));
}
