import React, { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import type { AssistantBlock, SubagentInfo, ToolCallState } from '../../state/chatTypes';
import { useDeferredToolBodies } from '../../state/deferredToolCalls';
import { SPINNER_DELAY_MS } from '../../motion/tokens';
import {
  AgentTurnContext, AWAITING_CURRENT_STEP, AwaitingApprovalContext, Duration, LineRow, StepList, isInCard, liveDuration,
  settledDuration, useRunClock, workRecord, type LineView, type StepRowItem,
} from './AgentLineBlocks';
import { LineDrawerBody, scrollParentOf, useLineDrawer } from './agentBlockMotion';
import { findRecoveries, isRunningStatus, stepName, summarizeWork } from './toolCallGrouping';
import type { FindProbe } from './findFolds';
import { stepItems, type ReplyStep, type StepItem, type StepRow, type StepSplit, type StepStatus } from './stepParts';
import { AtWorkAgentsContext } from './subagents/atWorkAgents';
import { visibleGroupTools } from './subagents/subagentPresentation';
import { WorkRow, type WorkMark } from './WorkRow';
import { LABEL_DWELL_MS, useDwell } from './useDwell';
import './StepsCard.css';

const SPOKEN: Record<StepStatus, string> = { completed: 'Done', in_progress: 'In progress', blocked: 'Blocked', pending: 'To do' };

/** The row's mark. A step under way in a turn that is over is a muted dot: it ended part-way. So is a blocked one: it mostly
    waits on something outside, not on the person (owner 2027-01-01). */
function stepMark(status: StepStatus, live: boolean, held: boolean): WorkMark {
  if (status === 'completed') return 'done';
  if (status === 'blocked') return 'stopped';
  if (status === 'pending') return 'pending';
  return held ? 'waiting' : live ? 'running' : 'stopped';
}

/** How long a step was in progress, ticking while it is; under a second it says nothing. */
function StepTime({ step, live }: { step: ReplyStep; live: boolean }) {
  const clockKey = useContext(AgentTurnContext)?.clockKey;
  const running = live && step.status === 'in_progress' && step.startedAt !== undefined;
  const { age } = useRunClock(running, step.startedAt, clockKey);
  const ms = running ? age + (step.ms ?? 0) : step.status === 'in_progress' ? 0 : step.ms ?? 0;
  if (ms < 1000) return null;
  return <Duration {...(running ? liveDuration : settledDuration)(ms)} />;
}

/** The part's calls that failed or did not run, counted as the card's line counts them all while it is shut. */
function PartFrag({ items, subagents, recovered }: Pick<PartProps, 'items' | 'subagents' | 'recovered'>) {
  const { frag } = workRecord({ tools: items.flatMap((item) => (item.kind === 'tool' ? [item.tool] : [])), notes: 0, subagents, recovered });
  return frag ? <span className="steps-card__frag">{frag.text}{frag.more && <span className="agent-line__more">{frag.more}</span>}</span> : null;
}

/** The latest call of the step under way, each shown for a moment at least. */
function LatestCall({ text }: { text: string }) {
  return useDwell(text, text, LABEL_DWELL_MS, true);
}

interface PartProps {
  foldKey: string;
  items: readonly StepItem[];
  subagents?: readonly SubagentInfo[];
  /** The turn's failed calls that a later one made good, in this part or another. */
  recovered: ReadonlyMap<string, string>;
  renderThought: StepsCardProps['renderThought'];
  renderRemark: StepsCardProps['renderRemark'];
  thoughtStyle?: 'headings';
  /** A step of it is under way: its list follows the newest call. */
  running: boolean;
  /** The rows over the part, given whether it is open; each spreads `button` when a click opens the part. */
  children: (open: boolean, button: React.ButtonHTMLAttributes<HTMLButtonElement> | null) => React.ReactNode;
}

/**
 * One part of the card: its steps' rows, and under them, once opened, what was
 * done, in the order it happened, in a list a few rows high. The rows stay
 * where they were clicked, as the part opens and as it shuts.
 */
function Part({ foldKey, items, subagents, recovered, renderThought, renderRemark, thoughtStyle, running, children }: PartProps) {
  const drawer = useLineDrawer(foldKey);
  const bodyId = useId();
  const partRef = useRef<HTMLDivElement>(null);
  const headsRef = useRef<HTMLDivElement>(null);
  const turn = useContext(AgentTurnContext);
  const tools = useMemo(() => items.flatMap((item) => (item.kind === 'tool' ? [item.tool] : [])), [items]);
  const bodies = useDeferredToolBodies();
  const loadBodies = bodies?.load;
  const anyDeferred = tools.some((tool) => tool.deferred);
  useEffect(() => { if (drawer.open && anyDeferred) loadBodies?.(); }, [drawer.open, anyDeferred, loadBodies]);
  // While the conversation's card has every agent the part started and it did nothing else, it would open on nothing.
  const atWork = useContext(AtWorkAgentsContext);
  const opens = items.some((item) => item.kind !== 'tool' || !isInCard(item.tool, subagents, atWork));
  /** Where the rows were as a click opened the part. */
  const openedAt = useRef<number | null>(null);
  const toggle = () => {
    // Its rows stay at the top while the part is read. Shut from there, the part first goes back under them, so
    // the row that was clicked does not move.
    const part = partRef.current;
    const heads = headsRef.current;
    if (drawer.open && part && heads) {
      const stuck = heads.getBoundingClientRect().top - part.getBoundingClientRect().top;
      const scroller = scrollParentOf(part);
      if (stuck > 0 && scroller) scroller.scrollTop -= stuck;
    }
    openedAt.current = !drawer.open && heads ? heads.getBoundingClientRect().top : null;
    drawer.toggle();
  };
  // Opened while partly above the line they stick at, the rows would drop to it: they stick where they were instead.
  useLayoutEffect(() => {
    const heads = headsRef.current;
    const at = openedAt.current;
    openedAt.current = null;
    if (!heads) return;
    heads.style.top = '';
    if (!drawer.open || at === null) return;
    const dropped = heads.getBoundingClientRect().top - at;
    if (dropped > 0.5) heads.style.top = `${(parseFloat(getComputedStyle(heads).top) || 0) - dropped}px`;
  }, [drawer.open]);
  const find: FindProbe = (query) => items.some((item) => (item.kind === 'tool' ? query.tool(item.tool) : item.kind === 'remark' && query.text(item.text)));
  const rows = (): StepRowItem[] => items.map((item) => (item.kind === 'tool' ? item
    : item.kind === 'thought' ? { kind: 'text', key: item.key, text: item.text }
      : { kind: 'node', key: item.key, node: <div className="steps-card__remark">{renderRemark(item.text, item.streaming)}</div> }));
  const last = items[items.length - 1];
  // A thought or a remark grows as it is written.
  const newest = `${items.length} ${last && last.kind !== 'tool' ? last.text.length : 0}`;
  const streamingText = (key: string) => items.some((item) => item.key === key && item.kind === 'thought' && item.streaming);
  return (
    <div ref={partRef} className="steps-card__part">
      {drawer.open && <div className="steps-card__cover" aria-hidden="true" />}
      <div ref={headsRef} className="steps-card__heads">
        {children(drawer.open, opens ? { type: 'button', 'aria-expanded': drawer.open, 'aria-controls': bodyId, onClick: toggle } : null)}
      </div>
      <LineDrawerBody drawer={drawer} id={bodyId} className="agent-line-body" innerClassName="steps-card__work" find={find}>
        <StepList items={rows()} live={running} newest={newest} recovered={recovered} subagents={subagents} clockKey={turn?.clockKey} renderProse={renderThought} thoughtStyle={thoughtStyle} streamingText={streamingText} />
      </LineDrawerBody>
    </div>
  );
}

function StepHead({ step, live, held, open, latest, frag, button }: {
  step: ReplyStep;
  live: boolean;
  held: boolean;
  open: boolean;
  latest?: string;
  frag?: React.ReactNode;
  button: React.ButtonHTMLAttributes<HTMLButtonElement> | null;
}) {
  const running = step.status === 'in_progress';
  const blocked = step.status === 'blocked';
  const waits = running && held;
  return (
    <WorkRow
      className="steps-card__step"
      data-status={step.status}
      mark={stepMark(step.status, live, held)}
      spoken={SPOKEN[step.status]}
      markEnd
      end={<>{frag}<StepTime step={step} live={live} /></>}
      second={blocked ? step.note : waits ? (latest ? `Waiting for you: ${latest}` : 'Waiting for you')
        : running && live && !open && latest ? <LatestCall text={latest} /> : undefined}
      secondTone={waits ? 'waiting' : 'muted'}
      button={button}
    >
      {step.text}
    </WorkRow>
  );
}

export interface StepsCardProps {
  /** Names the card and its parts among the folds the pane keeps open. */
  foldKey: string;
  split: StepSplit;
  /** The reply's calls by id. */
  toolsById: ReadonlyMap<string, ToolCallState>;
  /** The reply still streams. */
  live: boolean;
  /** The turn is over and its answer is all on screen: the card folds, unless a step is blocked. */
  settled: boolean;
  startedAt?: number;
  durationMs?: number;
  showThoughts: boolean;
  subagents?: readonly SubagentInfo[];
  /** The reader is in the card's work as the turn ends. */
  readsCard: () => boolean;
  renderThought: (text: string, streaming: boolean, key: string) => React.ReactNode;
  renderRemark: (text: string, streaming: boolean) => React.ReactNode;
  thoughtStyle?: 'headings';
}

/**
 * A reply's steps, as its agent wrote them (stepParts.ts): one line that says
 * how long the turn has worked and, while shut, on what and what failed; open,
 * each step says its own failures (owner 2026-12-28). A step opens in place, to
 * what was done for it. The turn over, the card folds to
 * its line above the answer, as any finished work does (LineWorkFold); one
 * with a blocked step stays open and says what it waits for.
 */
export function StepsCard({
  foldKey, split, toolsById, live, settled, startedAt, durationMs, showThoughts, subagents, readsCard, renderThought, renderRemark, thoughtStyle,
}: StepsCardProps) {
  const awaiting = useContext(AwaitingApprovalContext);
  const turn = useContext(AgentTurnContext);
  const clockKey = turn?.clockKey;
  const bodyId = useId();
  const folds = split.rest.length > 0 && !split.rows.some((row) => row.steps.some((step) => step.status === 'blocked'));
  const drawer = useLineDrawer(foldKey, () => !settled || !folds);
  const wasSettled = useRef(settled);
  useLayoutEffect(() => {
    const ends = settled && !wasSettled.current;
    wasSettled.current = settled;
    if (ends && folds && drawer.open && !readsCard() && !drawer.bodyRef.current?.querySelector('.steps-card__step[aria-expanded="true"]')) drawer.toggle();
  }, [settled, folds, drawer, readsCard]);

  const held = live && awaiting !== null && (awaiting === AWAITING_CURRENT_STEP || split.tools.some((tool) => tool.id === awaiting && isRunningStatus(tool.status)));
  const { age } = useRunClock(live && !held, startedAt, clockKey);
  const recovered = useMemo(() => turn?.recovered ?? findRecoveries(split.tools), [turn, split.tools]);
  const record = useMemo(
    () => (drawer.open ? null : workRecord({ tools: split.tools, notes: 0, subagents, recovered })),
    [drawer.open, split.tools, subagents, recovered],
  );
  const time = live ? (age >= 1000 ? liveDuration(age) : null) : durationMs !== undefined ? settledDuration(durationMs) : null;
  const words = live ? 'Working' : time ? 'Worked for' : 'Worked';
  const view: LineView = held ? { ...record, icon: 'wait', lead: 'Waiting for you', waiting: true } : {
    ...record,
    icon: live && age >= SPINNER_DELAY_MS ? 'spin' : 'steps',
    // Live, the seconds tick inside the lead without it counting as a new one.
    lead: live || !time ? words : `${words} ${time.text}`,
    leadNode: time ? <>{words} <Duration {...time} /></> : undefined,
  };

  const items = (blocks: readonly AssistantBlock[]) => {
    const all = stepItems(blocks, toolsById, showThoughts);
    const shown = new Map(visibleGroupTools(all.flatMap((item) => (item.kind === 'tool' ? [item.tool] : [])), subagents).map((tool) => [tool.id, tool]));
    return all.flatMap((item): StepItem[] => {
      if (item.kind !== 'tool') return [item];
      const tool = shown.get(item.tool.id);
      return tool ? [{ ...item, tool }] : [];
    });
  };
  const before = items(split.before);
  const find: FindProbe = (query) => split.tools.some(query.tool) || query.answers(split.before)
    || split.rows.some((row) => query.answers(row.blocks) || row.steps.some((step) => query.text(step.text) || query.text(step.note)));
  const part = { subagents, recovered, renderThought, renderRemark, thoughtStyle };
  return (
    <div className="agent-line-workfold steps-card" data-open={drawer.open ? '' : undefined}>
      <div className="agent-line-run steps-card__run">
        <LineRow view={view} live={live} expanded={drawer.open} controls={bodyId} onToggle={drawer.toggle} />
        <LineDrawerBody drawer={drawer} id={bodyId} className="agent-line-body" find={find}>
          {before.length > 0 && (
            <Part {...part} foldKey={`${foldKey} before`} items={before} running={false}>
              {(_open, button) => <BeforeHead items={before} frag={<PartFrag items={before} subagents={subagents} recovered={recovered} />} button={button} />}
            </Part>
          )}
          {split.rows.map((row) => <Row key={row.key} {...part} foldKey={`${foldKey} ${row.key}`} row={row} items={items(row.blocks)} live={live} held={held} />)}
        </LineDrawerBody>
      </div>
    </div>
  );
}

function Row({ row, live, held, ...part }: Omit<PartProps, 'children' | 'running'> & { row: StepRow; live: boolean; held: boolean }) {
  const last = part.items.findLast((item) => item.kind === 'tool');
  const latest = last?.kind === 'tool' ? stepName(last.tool).text : undefined;
  return (
    <Part {...part} running={live && row.steps.some((step) => step.status === 'in_progress')}>
      {(open, button) => row.steps.map((step, k) => (
        <StepHead key={k} step={step} live={live} held={held} open={open} latest={latest}
          // Steps that share their work say it once, on the row right over it.
          frag={k === row.steps.length - 1 && <PartFrag items={part.items} subagents={part.subagents} recovered={part.recovered} />}
          button={step.status === 'pending' ? null : button} />
      ))}
    </Part>
  );
}

/** What the agent did before it wrote its steps, in one muted row. */
function BeforeHead({ items, frag, button }: { items: readonly StepItem[]; frag: React.ReactNode; button: React.ButtonHTMLAttributes<HTMLButtonElement> | null }) {
  const tools = items.flatMap((item) => (item.kind === 'tool' ? [item.tool] : []));
  const text = tools.length > 0 ? summarizeWork(tools).text : items.some((item) => item.kind === 'remark') ? 'Notes' : 'Thoughts';
  return (
    <WorkRow className="steps-card__step steps-card__step--before" mark={null} markEnd end={frag} button={button}>
      {text}
    </WorkRow>
  );
}
