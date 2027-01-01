import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, createContext, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  isWorkflowScriptRun, isWorkflowWorkNode, plural, type RunSummaryV1, type WorkflowApprovalDto, type WorkflowNodeDto, type WorkflowRunDtoV1,
} from 'michi-shared';
import { useOptionalChatActions } from '../../../state/chatStore';
import { LineDrawerBody, useLineDrawer } from '../agentBlockMotion';
import { Duration, liveDuration, settledDuration } from '../AgentLineBlocks';
import type { FindProbe } from '../findFolds';
import { AgentIcon, HourglassIcon, RepeatIcon, WorkflowIcon } from '../icons';
import { ModelAvatar } from '../multiModel/ModelAvatar';
import { PaneReadingContext } from '../PaneReadingContext';
import { Seat, SeatLink, SeatLinks } from '../Seat';
import { firstPlainLine } from '../subagents/subagentPresentation';
import { readResultValue } from '../backgroundWork/resultValue';
import { WorkFace } from '../backgroundWork/WorkFace';
import { leafWorkState, stepSeed } from '../backgroundWork/WorkflowStep';
import { leafLabel, type CardLeafState } from '../backgroundWork/workflowCardModel';
import {
  loopNoun, loopRound, stageCount, stageRows, stageSubline, stageTally,
  type CardRow, type CardStage, type NodeTree, type StageState,
} from '../backgroundWork/workflowStages';
import { MARK_SPOKEN, type WorkMark } from '../WorkRow';
import { nodeDurationMs, watchSummary, workflowApprovalSource, workflowNodeActivity, workflowNow } from './workflowPresentation';
import { runtimeName } from './RuntimeDot';
import { StepRunChildren, workflowStepRunId } from './StepRunChildren';
import type { WorkflowScriptRunCommands } from './workflowScriptCommands';

/**
 * A running workflow's stages side by side: a column each, its agents and
 * steps as seats under its name. A seat opens to one panel under all the
 * columns: what it does now, what it waits for, why it failed or what it
 * gave back. A stage of many agents is one tile of faces that opens to their
 * list, and with more stages than columns the ended and the coming ones
 * stand together. Every state comes from workflowStages.ts.
 */

const NONE_OPEN: ReadonlySet<string> = new Set();
/** Lines of a result an opened row shows; the rest is in Background work. */
const RESULT_LINES = 4;

/** A result or a reason as a few plain lines. Nothing for JSON, which reads as a tree in Background work. */
export function fewLines(text: string | undefined): string | undefined {
  if (!text || readResultValue(text) !== undefined) return undefined;
  const lines = text.split('\n').filter((line) => !line.trim().startsWith('```')).flatMap((line) => firstPlainLine(line) ?? []);
  return lines.slice(0, RESULT_LINES).join('\n') || undefined;
}

/** The small way out of an opened row, to the run in the drawer. */
export function OpenInBackgroundWork({ onOpen }: { onOpen?: () => void }) {
  if (!onOpen) return null;
  return <button type="button" className="wf-text-btn" onClick={onOpen}>View details</button>;
}

/** A row's time: spoken in words, nothing under a second. */
export function RowTime({ ms, live }: { ms: number | undefined; live: boolean }) {
  return ms !== undefined && ms >= 1000 ? <Duration {...(live ? liveDuration : settledDuration)(ms)} /> : null;
}

const LIVE: ReadonlySet<StageState> = new Set(['running', 'waiting', 'watch']);

/** A stage's time: its own, else from its first agent's start to its last one's end, or now. */
function stageMs({ node, leaves }: CardStage, now: number): number | undefined {
  const own = node ? nodeDurationMs(node, now) : undefined;
  if (own !== undefined) return own;
  const begun = leaves.filter((leaf) => leaf.startedAt !== undefined);
  if (begun.length === 0) return undefined;
  const end = begun.some((leaf) => leaf.endedAt === undefined) ? now : Math.max(...begun.map((leaf) => leaf.endedAt ?? 0));
  return Math.max(0, end - Math.min(...begun.map((leaf) => leaf.startedAt ?? end)));
}

const MARK: Record<StageState, WorkMark> = {
  done: 'done', failed: 'failed', running: 'running', waiting: 'waiting', queued: 'pending', stopped: 'stopped',
  // Waits on something outside, not on the person: muted.
  watch: 'stopped',
};

/** An agent's state as its stage's would be named. */
const AS_STAGE: Record<CardLeafState, StageState> = {
  queued: 'queued', running: 'running', paused: 'stopped', waiting: 'waiting', completed: 'done', failed: 'failed', cancelled: 'stopped', skipped: 'stopped',
};

const STATE_WORD: Record<CardLeafState, string> = {
  queued: 'not started', running: 'running', paused: 'paused', waiting: 'waiting for you',
  completed: 'done', failed: 'failed', cancelled: 'stopped', skipped: 'skipped',
};

/** What an agent's line says after its name. */
function leafSays(run: WorkflowRunDtoV1, node: WorkflowNodeDto, state: CardLeafState, now: number): string {
  if (node.kind === 'watch' && isWorkflowScriptRun(run) && (state === 'running' || state === 'paused')) return watchSummary(node, now) ?? STATE_WORD[state];
  const said = state === 'running' ? workflowNodeActivity(node)
    : state === 'failed' ? firstPlainLine(node.error)
      : state === 'completed' && readResultValue(node.result) === undefined ? firstPlainLine(node.result) : undefined;
  return said ?? STATE_WORD[state];
}

/** What the run waits on the person for: the first request, and how many more. */
function asksLine(asks: readonly WorkflowApprovalDto[]): string {
  return `Waiting for you: ${asks[0].title}${asks.length > 1 ? `, and ${asks.length - 1} more` : ''}`;
}

/** A request with no stage to stand under: marked among an open card's rows; `alone` under a shut one, where the fill and the words say it. */
export function WorkflowAsksRow({ asks, alone }: { asks: readonly WorkflowApprovalDto[]; alone?: boolean }) {
  return <Seat size="s" className={alone ? 'wf-seat wf-asks' : 'wf-seat'} mark={alone ? null : 'waiting'} spoken=""><span className="wf-waits">{asksLine(asks)}</span></Seat>;
}

/* ── Which columns ── */

/** At most this many columns side by side. */
export const MAX_COLUMNS = 4;

type StageColumn = { kind: 'stage'; key: string; stage: CardStage } | { kind: 'fold'; key: 'done' | 'later'; stages: readonly CardStage[] };

/**
 * A column per stage. Past four, the done ones at the front stand as one
 * column, then the ones not started at the end; what is at work or waits for
 * the person never does. Should there still be more, they go on in a next row.
 */
function stageColumns(stages: readonly CardStage[], asked: { has: (key: string) => boolean }): StageColumn[] {
  const column = (stage: CardStage): StageColumn => ({ kind: 'stage', key: stage.key, stage });
  if (stages.length <= MAX_COLUMNS) return stages.map(column);
  const folds = (stage: CardStage, state: StageState) => stage.state === state && !asked.has(stage.key);
  let from = 0;
  while (from < stages.length && folds(stages[from], 'done')) from += 1;
  if (from < 2) from = 0;
  let to = stages.length;
  if (stages.length - from + (from > 0 ? 1 : 0) > MAX_COLUMNS) {
    while (to > from && folds(stages[to - 1], 'queued')) to -= 1;
    if (stages.length - to < 2) to = stages.length;
  }
  return [
    ...(from > 0 ? [{ kind: 'fold', key: 'done', stages: stages.slice(0, from) } as const] : []),
    ...stages.slice(from, to).map(column),
    ...(to < stages.length ? [{ kind: 'fold', key: 'later', stages: stages.slice(to) } as const] : []),
  ];
}

/* ── One seat open in the card ── */

interface CardPanel {
  /** Where the panels stand, under the columns. */
  host: HTMLElement | null;
  /** The seat that opens by itself: what waits for the person, else what failed. */
  lead: string | undefined;
  /** The open seat, and the one the person opened. */
  open: RefObject<{ key: string; hide: () => void } | null>;
  byHand: RefObject<string | null>;
  /** The keys of this card's seats begin with it. */
  prefix: string;
}
const CardPanelContext = createContext<CardPanel | null>(null);

/** A seat's panel, drawn under all the columns. The card has one: opening a seat shuts the other. */
function usePanel(foldKey: string, { waiting, find, body }: { waiting: boolean; find: FindProbe; body: () => ReactNode }) {
  const card = useContext(CardPanelContext);
  const openFolds = useContext(PaneReadingContext)?.openFolds;
  const isLead = card?.lead === foldKey;
  // What the person opened stays; else the seat that needs them opens, unless the pane remembers another open.
  const mayLead = () => {
    const at = card?.open.current;
    return at ? at.key !== card?.byHand.current : ![...openFolds ?? []].some((key) => key.startsWith(card?.prefix ?? foldKey));
  };
  const drawer = useLineDrawer(foldKey, () => isLead && mayLead());
  const { open, hide, reveal, toggle } = drawer;
  const id = useId();
  useLayoutEffect(() => {
    if (!open || !card) return undefined;
    const at = card.open.current;
    if (at && at.key !== foldKey) at.hide();
    const mine = { key: foldKey, hide };
    card.open.current = mine;
    return () => { if (card.open.current === mine) card.open.current = null; };
  }, [open, card, foldKey, hide]);
  const wasLead = useRef(isLead);
  useEffect(() => {
    if (!card || wasLead.current === isLead) return;
    wasLead.current = isLead;
    const at = card.open.current;
    if (!isLead) {
      if (at?.key === foldKey && card.byHand.current !== foldKey) hide();
    } else if (!at || at.key !== card.byHand.current) reveal();
  }, [card, isLead, foldKey, hide, reveal]);
  const click = useCallback(() => {
    if (card) {
      const at = card.open.current;
      if (!open && at && at.key !== foldKey) at.hide();
      card.byHand.current = open ? null : foldKey;
    }
    toggle();
  }, [card, open, foldKey, toggle]);
  const panel = card?.host && createPortal(
    <LineDrawerBody drawer={drawer} id={id} className="wf-panel" innerClassName={waiting ? 'seat-panel is-waiting' : 'seat-panel'} find={find}>{body()}</LineDrawerBody>,
    card.host,
  );
  return { button: { 'aria-expanded': open, 'aria-controls': id, onClick: click }, panel };
}

/* ── A stage's seats ── */

/** What every part of the card reads of the run. */
interface RunView {
  run: WorkflowRunDtoV1;
  tree: NodeTree;
  waiting: ReadonlySet<string>;
  now: number;
  /** The run's own Runs, to find a step's. */
  stepRuns: readonly RunSummaryV1[];
  /** What the run offers for a step of it. */
  commands: WorkflowScriptRunCommands;
  onOpen?: () => void;
}

/** One seat: an agent or a step, an inner loop with what it runs now, the stage itself, or a request that names no step. */
interface Task {
  key: string;
  name: string;
  node?: WorkflowNodeDto;
  state: StageState;
  leafState?: CardLeafState;
  /** Its own row, then the work inside it. */
  rows: readonly CardRow[];
  asks: readonly WorkflowApprovalDto[];
}

/** How a seat looks, and what it waits on the person for. */
interface Look { mark: WorkMark; spoken?: string; says?: string }

const sectionOf = (stage: CardStage) => (stage.node?.kind === 'phase' ? stage.node : undefined);
const workOf = (stage: CardStage) => [...stage.leaves, ...(stage.waits ?? [])];
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A stage's seats in the order its work was made, so they keep their place as it goes on. */
function stageTasks({ run, tree, waiting }: RunView, stage: CardStage, asks: readonly WorkflowApprovalDto[]): Task[] {
  // A step that is its own stage, or a stage with no work known yet.
  if (stage.node && (workOf(stage).length === 0 || stage.leaves[0] === stage.node)) {
    return [{ key: 'self', name: stage.title, node: stage.node, state: stage.state, rows: [], asks }];
  }
  const order = new Map(run.nodes.map((node, index) => [node.id, index]));
  const open = new Set([stage.key, ...order.keys()].map((id) => `${id}:done`));
  const groups: Array<{ row: Extract<CardRow, { node: WorkflowNodeDto }>; rows: CardRow[] }> = [];
  for (const row of stageRows(tree, stage, { waiting, open, cap: Infinity })) {
    if (row.kind === 'fold' || row.kind === 'more') continue;
    if (row.indent > 0 && groups.length > 0) groups[groups.length - 1].rows.push(row);
    else groups.push({ row, rows: [row] });
  }
  groups.sort((a, b) => (order.get(a.row.node.id) ?? 0) - (order.get(b.row.node.id) ?? 0));
  const named = new Set<WorkflowApprovalDto>();
  const tasks = groups.map(({ row, rows }): Task => {
    const mine = asks.filter((ask) => ask.nodeId !== undefined && rows.some((item) => 'node' in item && item.node.id === ask.nodeId));
    for (const ask of mine) named.add(ask);
    const watching = row.node.kind === 'watch' && row.state === 'running' && isWorkflowScriptRun(run);
    return {
      key: row.key, name: leafLabel(row.node, sectionOf(stage)), node: row.node, state: watching ? 'watch' : AS_STAGE[row.state], leafState: row.state, rows, asks: mine,
    };
  });
  const rest = asks.filter((ask) => !named.has(ask));
  if (rest.length > 0) {
    const from = new Set(rest.map((ask) => workflowApprovalSource(run, ask).label));
    tasks.push({ key: 'ask', name: capital((from.size === 1 && [...from][0]) || 'needs you'), state: 'waiting', rows: [], asks: rest });
  }
  return tasks;
}

/** A seat's or a stage's mark where the run's own state changes it. */
function lookOf(run: WorkflowRunDtoV1, { state, leafState, asks }: Pick<Task, 'state' | 'leafState' | 'asks'>, current: boolean): Look {
  const mark = MARK[state];
  if (asks.length > 0) return { mark: 'waiting', spoken: 'Needs you', says: asksLine(asks) };
  if (leafState === 'skipped') return { mark, spoken: 'Skipped' };
  if (!LIVE.has(state) && leafState !== 'paused') return { mark };
  if (run.status === 'paused') {
    return current ? { mark: 'waiting', spoken: 'Paused', says: run.statusDetail ? `Paused: ${run.statusDetail}` : 'Paused' } : { mark: 'stopped', spoken: 'Paused' };
  }
  if (leafState === 'paused') return { mark, spoken: 'Paused' };
  if (state === 'waiting') return { mark, spoken: 'Needs you', says: 'Waiting for your answer' };
  return state === 'watch' ? { mark, spoken: 'Waiting' } : { mark };
}

function Lead({ run, node }: { run: WorkflowRunDtoV1; node?: WorkflowNodeDto }) {
  const runtimeId = node?.runtime ?? (node?.model ? run.runtime : undefined);
  if (runtimeId) return <ModelAvatar small runtimeId={runtimeId} label={runtimeName(runtimeId)} />;
  const Icon = node?.kind === 'watch' ? HourglassIcon : node?.kind === 'loop' ? RepeatIcon : node?.kind === 'agent' || node?.kind === 'step' ? AgentIcon : WorkflowIcon;
  return <Icon size="lg" />;
}

/* ── What a seat opens to ── */

/** An agent of a list: its name, what it does or left, its time, and the Runs it started. */
function AgentLine({ view: { run, now, stepRuns }, stage, row }: { view: RunView; stage: CardStage; row: CardRow }) {
  if (row.kind === 'fold' || row.kind === 'more') return <li className="wf-open__line">{row.count} {row.kind === 'fold' ? 'done' : 'more'}</li>;
  const { node, state } = row;
  const word = STATE_WORD[state];
  const says = row.kind === 'loop' ? [row.tail, row.text].filter(Boolean).join(', ') || word : leafSays(run, node, state, now);
  const runId = row.kind === 'leaf' ? workflowStepRunId(run.id, node, stepRuns) : undefined;
  return (
    <li>
      <div className="wf-open__line" data-testid="workflow-stage-agent" data-state={state}>
        <span className="wf-open__says" title={says}>
          {leafLabel(node, sectionOf(stage))}: {says !== word && <span className="sr-only">{word}, </span>}<span className="wf-open__state">{says}</span>
        </span>
        <span className="wf-open__time"><RowTime ms={state === 'queued' || state === 'skipped' ? undefined : nodeDurationMs(node, now)} live={state === 'running'} /></span>
      </div>
      {runId && <StepRunChildren runId={runId} workspaceId={run.workspaceId} step={node.title} />}
    </li>
  );
}

/** What one agent or step says in its own panel, whose seat has its name and state. */
function taskSays({ now }: RunView, { node, state, leafState }: Task, look: Look): { text: string; tone?: 'waiting' | 'failed'; now?: boolean } {
  if (look.says) return { text: look.says, tone: 'waiting' };
  if (!node) return { text: '' };
  if (state === 'failed') return { text: fewLines(node.error) ?? firstPlainLine(node.error) ?? fewLines(node.statusMessage) ?? STATE_WORD.failed, tone: 'failed' };
  if (state === 'done') return { text: fewLines(node.result) ?? STATE_WORD.completed };
  if (state === 'running' && (isWorkflowWorkNode(node) || node.kind === 'watch')) return { text: workflowNodeActivity(node), now: true };
  if (state === 'watch') return { text: watchSummary(node, now) ?? STATE_WORD.running };
  return { text: STATE_WORD[leafState ?? (state === 'running' ? 'running' : 'cancelled')] };
}

/** The ways on from a seat: what its step offers, its chat, and the run in Background work. */
function TaskLinks({ view: { commands, onOpen }, nodes, thread }: { view: RunView; nodes: readonly WorkflowNodeDto[]; thread?: string }) {
  const chat = useOptionalChatActions();
  const links: ReactNode[] = [];
  const add = (node: WorkflowNodeDto, label: string, act: ((nodeId: string) => void) | undefined, strong = false) => {
    if (act) links.push(<SeatLink key={`${node.id} ${label}`} strong={strong} onClick={() => act(node.id)}>{nodes.length > 1 ? `${label}: ${node.title}` : label}</SeatLink>);
  };
  for (const node of nodes) {
    if (node.status === 'failed') add(node, 'Try again', commands.retryStep, true);
    if (node.kind !== 'watch' || (node.status !== 'running' && node.status !== 'paused')) continue;
    if (node.status === 'paused' && commands.refreshAuthentication) add(node, 'Refresh Authentication', commands.refreshAuthentication, true);
    else add(node, 'Check now', commands.checkWait);
    add(node, 'Stop waiting', commands.stopWait);
  }
  if (thread && chat) links.push(<SeatLink key="chat" onClick={() => chat.revealNode(thread)}>Open chat</SeatLink>);
  if (links.length === 0 && !onOpen) return null;
  return <SeatLinks>{links}{onOpen && <SeatLink end onClick={onOpen}>View details</SeatLink>}</SeatLinks>;
}

/** What the stage says over its agents: which attempt this is, and once done its own result. */
function StageWords({ view, stage, task }: { view: RunView; stage: CardStage; task?: Task }) {
  const subline = stageSubline(view.tree, stage);
  const result = stage.state === 'done' && stage.node && stage.node !== task?.node ? fewLines(stage.node.result) : undefined;
  return (
    <>
      {subline && <p className="wf-open__text">{capital([subline.text, subline.note].filter(Boolean).join(', '))}</p>}
      {result && <p className="wf-open__text">{result}</p>}
    </>
  );
}

function TaskBody({ view, stage, task, look }: { view: RunView; stage: CardStage; task: Task; look: Look }) {
  const { run, now, stepRuns } = view;
  const { node, rows } = task;
  const nodes = rows.length > 1 ? rows.flatMap((row) => ('node' in row ? [row.node] : [])) : node ? [node] : [];
  const says = taskSays(view, task, look);
  const list = rows.length > 1 || rows[0]?.kind === 'loop';
  const paused = look.says && node?.kind === 'watch' ? watchSummary(node, now) : undefined;
  const runId = !list && node ? workflowStepRunId(run.id, node, stepRuns) : undefined;
  return (
    <div className="wf-open" data-testid="workflow-stage-body">
      {(!list || look.says) && (
        <div className="wf-open__own" data-testid={list || !node ? undefined : 'workflow-stage-agent'} data-state={task.leafState ?? task.state}>
          <p className="wf-open__text" data-tone={says.tone} data-testid={says.now ? 'workflow-now' : undefined}>{says.text}</p>
          {!list && node && <span className="wf-open__time"><RowTime ms={nodeDurationMs(node, now)} live={LIVE.has(task.state)} /></span>}
        </div>
      )}
      {paused && <p className="wf-open__text">{paused}</p>}
      {list && <ul aria-label={`Agents in ${task.name}`}>{rows.map((row) => <AgentLine key={row.key} view={view} stage={stage} row={row} />)}</ul>}
      <StageWords view={view} stage={stage} task={task} />
      {runId && <StepRunChildren runId={runId} workspaceId={run.workspaceId} step={node?.title} />}
      <TaskLinks view={view} nodes={nodes} thread={!list && node?.open && 'thread' in node.open ? node.open.thread : undefined} />
    </div>
  );
}

export const probeOf = (nodes: readonly (WorkflowNodeDto | undefined)[], asks: readonly WorkflowApprovalDto[], run: WorkflowRunDtoV1): FindProbe => (query) => (
  nodes.some((node) => node && (query.text(node.title) || query.text(node.result) || query.text(node.error) || query.text(node.statusMessage) || query.text(node.prompt)))
  || asks.some((ask) => query.text(ask.title)) || query.text(run.statusDetail)
);

function OpenSeat({ view, stage, task, look, foldKey }: { view: RunView; stage: CardStage; task: Task; look: Look; foldKey: string }) {
  const nodes = task.rows.flatMap((row) => ('node' in row ? [row.node] : []));
  const { button, panel } = usePanel(foldKey, {
    waiting: look.mark === 'waiting', find: probeOf([task.node, stage.node, ...nodes], task.asks, view.run),
    body: () => <TaskBody view={view} stage={stage} task={task} look={look} />,
  });
  return <><TaskSeat run={view.run} task={task} look={look} button={button} />{panel}</>;
}

function TaskSeat({ run, task, look, button }: { run: WorkflowRunDtoV1; task: Task; look: Look; button?: React.ButtonHTMLAttributes<HTMLButtonElement> }) {
  return (
    <Seat size="s" className="wf-seat" data-testid="workflow-stage-seat" mark={look.mark} spoken={look.spoken} lead={<Lead run={run} node={task.node} />} button={button}>
      {task.name}
    </Seat>
  );
}

/* ── Many agents in one tile ── */

/** Agents a stage shows as seats; more are one tile of faces. */
const SEATS_MAX = 4;
/** Faces in the tile; the rest is a number. */
const FACES_MAX = 40;

/** "9 done, 1 failed, 4 running", of these states. */
function countWords(states: readonly CardLeafState[]): string {
  const counts = new Map<string, number>();
  for (const state of states) counts.set(STATE_WORD[state], (counts.get(STATE_WORD[state]) ?? 0) + 1);
  return [...counts].map(([word, count]) => `${count} ${word}`).join(', ');
}

function FacesSeat({ view, stage, asks, look, foldKey }: { view: RunView; stage: CardStage; asks: readonly WorkflowApprovalDto[]; look: Look; foldKey: string }) {
  const { run, tree, waiting } = view;
  const { states } = stageTally(run, tree, stage, waiting);
  // The snapshot leaves out some of a very large stage; the tally counts them after its own.
  const omitted = states.slice(stage.leaves.length);
  const { button, panel } = usePanel(foldKey, {
    waiting: look.mark === 'waiting', find: probeOf([stage.node, ...workOf(stage)], asks, run),
    body: () => (
      <div className="wf-open" data-testid="workflow-stage-body">
        {look.says && <p className="wf-open__text" data-tone="waiting">{look.says}</p>}
        <StageWords view={view} stage={stage} />
        <ul aria-label={`Agents in ${stage.title}`}>
          {stageRows(tree, stage, { waiting, open: NONE_OPEN }).map((row) => <AgentLine key={row.key} view={view} stage={stage} row={row} />)}
          {omitted.length > 0 && <li className="wf-open__line">{omitted.length} not listed: {countWords(omitted)}</li>}
        </ul>
        <TaskLinks view={view} nodes={workOf(stage).filter((node) => node.status === 'failed' || node.kind === 'watch')} />
      </div>
    ),
  });
  const more = states.length - Math.min(stage.leaves.length, FACES_MAX);
  const props = {
    className: 'seat wf-seat wf-faces', 'data-size': 's', 'data-mark': look.mark, 'data-testid': 'workflow-stage-seat',
    'aria-label': `${look.spoken ?? MARK_SPOKEN[look.mark]}: ${stage.title}, ${countWords(states)}`,
  };
  const faces = (
    <>
      {stage.leaves.slice(0, FACES_MAX).map((leaf, index) => (
        <span key={leaf.id} className="wf-face" data-state={states[index]}><WorkFace kind="agent" seed={stepSeed(run, leaf)} state={leafWorkState(states[index])} size={22} /></span>
      ))}
      {more > 0 && <span className="wf-faces__more">+{more}</span>}
    </>
  );
  // None of them begun: nothing to open yet.
  if (stage.state === 'queued' && asks.length === 0) return <div role="img" {...props}>{faces}</div>;
  return <><button type="button" {...props} {...button}>{faces}</button>{panel}</>;
}

/* ── Columns ── */

export function StageColumnFrame({ name, end, idle = false, spoken, children, ...data }: {
  name: string;
  end?: ReactNode;
  /** Not begun: muted. */
  idle?: boolean;
  spoken?: string;
  children?: ReactNode;
} & { [data: `data-${string}`]: string | undefined }) {
  return (
    <div role="group" aria-label={name} className="wf-stage" data-idle={idle ? '' : undefined} {...data}>
      <div className="wf-stage__head">
        <span className="wf-stage__name" title={name}>{spoken && <span className="sr-only">{spoken}: </span>}{name}</span>
        {end && <span className="wf-stage__end">{end}</span>}
      </div>
      <div className="wf-stage__seats">{children}</div>
    </div>
  );
}

/** After a stage's name: its round while it loops, how many are done of more than three, and once it ended its time. */
function stageEnd({ run, tree, waiting, now }: RunView, stage: CardStage): ReactNode {
  if (stage.state === 'queued') return undefined;
  const { text } = stageCount(run, tree, stage, waiting);
  if (LIVE.has(stage.state)) {
    if (stage.node?.kind === 'loop') {
      const max = stage.node.loop?.maxIterations;
      return `${loopNoun(stage.node)} ${loopRound(tree, stage.node)}${max ? `/${max}` : ''}`;
    }
    return text && stageTally(run, tree, stage, waiting).total > 3 ? text.replace('/', ' of ') : undefined;
  }
  return <>{text && `${text} `}<RowTime ms={stageMs(stage, now)} live={false} /></>;
}

/** Stages that stand together: how many, opening to each with its time and what it gave. */
function StagesFold({ view, column, foldKey }: { view: RunView; column: Extract<StageColumn, { kind: 'fold' }>; foldKey: string }) {
  const { run, now, stepRuns } = view;
  const done = column.key === 'done';
  const name = done ? 'Done' : 'Later';
  const says = (stage: CardStage) => {
    const names = stage.leaves.filter((leaf) => leaf !== stage.node).map((leaf) => leafLabel(leaf, sectionOf(stage)));
    if (!done) return names.join(', ') || STATE_WORD.queued;
    return firstPlainLine(fewLines(stage.node?.result ?? (stage.leaves.length === 1 ? stage.leaves[0].result : undefined))) ?? (names.length > 1 ? `${names.length} done` : STATE_WORD.completed);
  };
  const { button, panel } = usePanel(foldKey, {
    waiting: false, find: probeOf(column.stages.flatMap((stage) => [stage.node, ...stage.leaves]), [], run),
    body: () => (
      <div className="wf-open" data-testid="workflow-stage-body">
        <ul aria-label={`${name} stages`}>
          {column.stages.map((stage) => (
            <li key={stage.key}>
              <div className="wf-open__line" data-testid="workflow-folded-stage" data-stage-state={stage.state}>
                <span className="wf-open__says" title={says(stage)}>{stage.title}: <span className="wf-open__state">{says(stage)}</span></span>
                <span className="wf-open__time">{done && <RowTime ms={stageMs(stage, now)} live={false} />}</span>
              </div>
              {stage.leaves.map((leaf) => {
                const runId = workflowStepRunId(run.id, leaf, stepRuns);
                return runId && <StepRunChildren key={leaf.id} runId={runId} workspaceId={run.workspaceId} step={leaf.title} />;
              })}
            </li>
          ))}
        </ul>
        <TaskLinks view={view} nodes={[]} />
      </div>
    ),
  });
  const total = done ? column.stages.reduce((sum, stage) => sum + (stageMs(stage, now) ?? 0), 0) : undefined;
  return (
    <StageColumnFrame name={name} idle={!done} end={<RowTime ms={total} live={false} />} data-testid="workflow-stage-fold">
      <Seat size="s" className="wf-seat" mark={done ? 'done' : 'pending'} lead={<WorkflowIcon size="lg" />} button={button}>{plural(column.stages.length, 'stage')}</Seat>
      {panel}
    </StageColumnFrame>
  );
}

/** What a stage says that none of its seats can: it failed or paused by itself, or stands between two agents. */
function stageNote({ run, now }: RunView, stage: CardStage, looks: readonly Look[], current: boolean): { text: string; tone?: 'waiting' | 'failed'; now?: boolean; wait?: boolean } | undefined {
  const has = (mark: WorkMark) => looks.some((look) => look.mark === mark);
  if (stage.state === 'failed') return has('failed') ? undefined : { text: `${stage.title}: ${firstPlainLine(stage.node?.error) ?? firstPlainLine(stage.node?.statusMessage) ?? STATE_WORD.failed}`, tone: 'failed' };
  if (!LIVE.has(stage.state) || has('waiting')) return undefined;
  const { says } = lookOf(run, { state: stage.state, asks: [] }, current);
  if (says) return { text: says, tone: 'waiting' };
  const mine = workOf(stage);
  if (!current || run.status === 'paused' || mine.some((node) => node.status === 'running' && isWorkflowWorkNode(node))) return undefined;
  const doing = workflowNow({ ...run, nodes: mine }, now);
  return doing && { text: doing.step && doing.step !== stage.title ? `${doing.step}: ${doing.detail}` : doing.detail, now: true, wait: doing.wait };
}

/** The running card's columns, the panel under them, and a line for what no seat can say. */
export function WorkflowColumns({ stages, asks, current, ...view }: RunView & {
  stages: readonly CardStage[];
  /** What each stage waits on the person for. */
  asks: ReadonlyMap<string, readonly WorkflowApprovalDto[]>;
  /** The stage the run is at. */
  current: CardStage | undefined;
}) {
  const { run, tree, waiting } = view;
  const [host, setHost] = useState<HTMLElement | null>(null);
  const open = useRef<{ key: string; hide: () => void } | null>(null);
  const byHand = useRef<string | null>(null);
  const prefix = `workflow ${run.id} `;
  const columns = stageColumns(stages, asks).map((column) => {
    if (column.kind === 'fold') return { column, seats: [], note: undefined };
    const { stage } = column;
    const mine = asks.get(stage.key) ?? [];
    const at = stage === current;
    const look = lookOf(run, { state: stage.state, asks: mine }, at);
    const { total, failed } = stageTally(run, tree, stage, waiting);
    const many = total > SEATS_MAX;
    const seats = (many ? [{ key: 'agents', task: undefined, look }] : stageTasks(view, stage, mine).map((task) => ({ key: task.key, task, look: lookOf(run, task, at) })))
      .map((seat) => ({ ...seat, foldKey: `${prefix}${stage.key} ${seat.key}`, failed: seat.look.mark === 'failed' || (many && failed > 0) }));
    return { column, look, mine, seats, note: stageNote(view, stage, seats.map((seat) => seat.look), at) };
  });
  const seats = columns.flatMap((item) => item.seats);
  const lead = (seats.find((seat) => seat.look.mark === 'waiting') ?? seats.find((seat) => seat.failed))?.foldKey;
  // Paused between two stages: none of them says so.
  const between = run.status === 'paused' && asks.size === 0 && !stages.some((stage) => LIVE.has(stage.state));
  const [card, setCard] = useState<CardPanel>(() => ({ host, lead, open, byHand, prefix }));
  if (card.host !== host || card.lead !== lead || card.prefix !== prefix) setCard({ host, lead, open, byHand, prefix });
  return (
    <CardPanelContext.Provider value={card}>
      <div className="wf-cols" style={{ '--wf-cols': Math.min(MAX_COLUMNS, columns.length) } as React.CSSProperties}>
        {columns.map((item) => {
          if (item.column.kind === 'fold') return <StagesFold key={item.column.key} view={view} column={item.column} foldKey={`${prefix}${item.column.key}`} />;
          const { stage } = item.column;
          const look = item.look ?? { mark: MARK[stage.state] };
          return (
            <StageColumnFrame key={stage.key} name={stage.title} end={stageEnd(view, stage)} idle={look.mark === 'pending'} spoken={look.spoken ?? MARK_SPOKEN[look.mark]}
              data-testid="workflow-stage-row" data-stage-state={stage.state} data-mark={look.mark}>
              {item.seats.map((seat) => {
                if (!seat.task) return <FacesSeat key={seat.key} view={view} stage={stage} asks={item.mine ?? []} look={seat.look} foldKey={seat.foldKey} />;
                const begun = seat.task.asks.length > 0 || (seat.task.state !== 'queued' && seat.task.leafState !== 'skipped');
                return begun ? <OpenSeat key={seat.key} view={view} stage={stage} task={seat.task} look={seat.look} foldKey={seat.foldKey} />
                  : <TaskSeat key={seat.key} run={run} task={seat.task} look={seat.look} />;
              })}
            </StageColumnFrame>
          );
        })}
      </div>
      <div ref={setHost} className="wf-panels" />
      {between && <p className="wf-line" data-tone="waiting">{run.statusDetail ? `Paused: ${run.statusDetail}` : 'Paused'}</p>}
      {columns.map(({ column, note }) => note && (
        <p key={column.key} className="wf-line" data-tone={note.tone} data-testid={note.now ? 'workflow-now' : undefined} data-wait={note.wait ? '' : undefined}>{note.text}</p>
      ))}
    </CardPanelContext.Provider>
  );
}
