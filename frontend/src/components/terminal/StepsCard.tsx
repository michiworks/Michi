import React, { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import type { AssistantBlock, SubagentInfo, ToolCallState } from '../../state/chatTypes';
import { useDeferredToolBodies } from '../../state/deferredToolCalls';
import { SPINNER_DELAY_MS } from '../../motion/tokens';
import {
  AgentTurnContext, AWAITING_CURRENT_STEP, AwaitingApprovalContext, Duration, Glyph, LineRow, StepRows, liveDuration, settledDuration,
  useRunClock, workRecord, type LineView, type StepRowItem,
} from './AgentLineBlocks';
import { LineDrawerBody, useLineDrawer } from './agentBlockMotion';
import { findRecoveries, isRunningStatus, stepName, summarizeWork, toolOutcomeIcon } from './toolCallGrouping';
import type { FindProbe } from './findFolds';
import { stepItems, type ReplyStep, type StepItem, type StepRow, type StepSplit, type StepStatus } from './stepParts';
import { visibleGroupTools } from './subagents/subagentPresentation';
import { WorkRow, type WorkMark } from './WorkRow';
import { LABEL_DWELL_MS, useDwell } from './useDwell';
import './StepsCard.css';

const SPOKEN: Record<StepStatus, string> = { completed: 'Done', in_progress: 'In progress', blocked: 'Blocked', pending: 'To do' };

/** The row's mark. A step under way in a turn that is over is a muted dot: it ended part-way. */
function stepMark(status: StepStatus, live: boolean, held: boolean): WorkMark {
  if (status === 'completed') return 'done';
  if (status === 'blocked') return 'waiting';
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

/** The latest call of the step under way, each shown for a moment at least. */
function LatestCall({ text }: { text: string }) {
  return useDwell(text, text, LABEL_DWELL_MS, true);
}

interface PartProps {
  foldKey: string;
  items: readonly StepItem[];
  subagents?: readonly SubagentInfo[];
  renderThought: StepsCardProps['renderThought'];
  renderRemark: StepsCardProps['renderRemark'];
  thoughtStyle?: 'headings';
  /** The rows over the part, given whether it is open; each spreads `button` when a click opens the part. */
  children: (open: boolean, button: React.ButtonHTMLAttributes<HTMLButtonElement> | null) => React.ReactNode;
}

/** One part of the card: its steps' rows, and under them, once opened, what was done, in the order it happened. */
function Part({ foldKey, items, subagents, renderThought, renderRemark, thoughtStyle, children }: PartProps) {
  const drawer = useLineDrawer(foldKey);
  const bodyId = useId();
  const partRef = useRef<HTMLDivElement>(null);
  const headsRef = useRef<HTMLDivElement>(null);
  const turn = useContext(AgentTurnContext);
  const tools = useMemo(() => items.flatMap((item) => (item.kind === 'tool' ? [item.tool] : [])), [items]);
  const recovered = useMemo(() => turn?.recovered ?? findRecoveries(tools), [turn, tools]);
  const bodies = useDeferredToolBodies();
  const loadBodies = bodies?.load;
  const anyDeferred = tools.some((tool) => tool.deferred);
  useEffect(() => { if (drawer.open && anyDeferred) loadBodies?.(); }, [drawer.open, anyDeferred, loadBodies]);
  const toggle = () => {
    // Its rows stay at the top while the part is read. Shut from there, the part first goes back under them, so
    // the row that was clicked does not move.
    const part = partRef.current;
    const heads = headsRef.current;
    if (drawer.open && part && heads) {
      const stuck = heads.getBoundingClientRect().top - part.getBoundingClientRect().top;
      const scroller = part.closest<HTMLElement>('.terminal-pane__transcript');
      if (stuck > 0 && scroller) scroller.scrollTop -= stuck;
    }
    drawer.toggle();
  };
  const find: FindProbe = (query) => items.some((item) => (item.kind === 'tool' ? query.tool(item.tool) : item.kind === 'remark' && query.text(item.text)));
  const rows = (): StepRowItem[] => items.map((item) => (item.kind === 'tool' ? item
    : item.kind === 'thought' ? { kind: 'text', key: item.key, text: item.text }
      : { kind: 'node', key: item.key, node: <div className="steps-card__remark">{renderRemark(item.text, item.streaming)}</div> }));
  const streamingText = (key: string) => items.some((item) => item.key === key && item.kind === 'thought' && item.streaming);
  return (
    <div ref={partRef} className="steps-card__part">
      {drawer.open && <div className="steps-card__cover" aria-hidden="true" />}
      <div ref={headsRef} className="steps-card__heads">
        {children(drawer.open, items.length > 0 ? { type: 'button', 'aria-expanded': drawer.open, 'aria-controls': bodyId, onClick: toggle } : null)}
      </div>
      <LineDrawerBody drawer={drawer} id={bodyId} className="agent-line-body" innerClassName="steps-card__work" find={find}>
        <StepRows items={rows()} recovered={recovered} subagents={subagents} clockKey={turn?.clockKey} renderProse={renderThought} thoughtStyle={thoughtStyle} streamingText={streamingText} />
      </LineDrawerBody>
    </div>
  );
}

function StepHead({ step, live, held, open, latest, button }: {
  step: ReplyStep;
  live: boolean;
  held: boolean;
  open: boolean;
  latest?: string;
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
      end={<StepTime step={step} live={live} />}
      second={blocked ? step.note : waits ? (latest ? `Waiting for you: ${latest}` : 'Waiting for you')
        : running && live && !open && latest ? <LatestCall text={latest} /> : undefined}
      secondTone={blocked || waits ? 'waiting' : 'muted'}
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
 * how long the turn has worked and on what, and under it the steps. A step
 * opens in place, to what was done for it. The turn over, the card folds to
 * its line above the answer, as any finished work does (LineWorkFold); one
 * with a blocked step stays open and says what it waits for.
 */
export function StepsCard({
  foldKey, split, toolsById, live, settled, startedAt, durationMs, showThoughts, subagents, readsCard, renderThought, renderRemark, thoughtStyle,
}: StepsCardProps) {
  const awaiting = useContext(AwaitingApprovalContext);
  const clockKey = useContext(AgentTurnContext)?.clockKey;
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
  const record = useMemo(() => workRecord({ tools: split.tools, notes: 0, subagents }), [split.tools, subagents]);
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
  const part = { subagents, renderThought, renderRemark, thoughtStyle };
  return (
    <div className="agent-line-workfold steps-card" data-open={drawer.open ? '' : undefined}>
      <div className="agent-line-run steps-card__run">
        <LineRow view={view} live={live} expanded={drawer.open} controls={bodyId} onToggle={drawer.toggle} />
        <LineDrawerBody drawer={drawer} id={bodyId} className="agent-line-body" find={find}>
          {before.length > 0 && (
            <Part {...part} foldKey={`${foldKey} before`} items={before}>
              {(_open, button) => <BeforeHead items={before} button={button} />}
            </Part>
          )}
          {split.rows.map((row) => <Row key={row.key} {...part} foldKey={`${foldKey} ${row.key}`} row={row} items={items(row.blocks)} live={live} held={held} />)}
        </LineDrawerBody>
      </div>
    </div>
  );
}

function Row({ row, live, held, ...part }: Omit<PartProps, 'children'> & { row: StepRow; live: boolean; held: boolean }) {
  const last = part.items.findLast((item) => item.kind === 'tool');
  const latest = last?.kind === 'tool' ? stepName(last.tool).text : undefined;
  return (
    <Part {...part}>
      {(open, button) => row.steps.map((step, k) => (
        <StepHead key={k} step={step} live={live} held={held} open={open} latest={latest} button={step.status === 'pending' ? null : button} />
      ))}
    </Part>
  );
}

/** What the agent did before it wrote its steps, in one muted row. */
function BeforeHead({ items, button }: { items: readonly StepItem[]; button: React.ButtonHTMLAttributes<HTMLButtonElement> | null }) {
  const tools = items.flatMap((item) => (item.kind === 'tool' ? [item.tool] : []));
  const text = tools.length > 0 ? summarizeWork(tools).text : items.some((item) => item.kind === 'remark') ? 'Notes' : 'Thoughts';
  return (
    <WorkRow className="steps-card__step steps-card__step--before" mark={null} glyph={<Glyph name={tools.length > 0 ? toolOutcomeIcon(tools[0]) : 'steps'} />} button={button}>
      {text}
    </WorkRow>
  );
}
