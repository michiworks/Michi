import { isWorkflowScriptRun, type BackgroundTaskInfo, type WorkflowRunDtoV1 } from 'michi-shared';
import type { ChatNodeState } from '../../../state/chatTypes';
import type { BackgroundWork, BackgroundSubagentItem } from '../../../state/backgroundWork';
import type { LocatedWorkflowRun } from '../../../state/workflowDomain';
import { conversationTurn, needsYou, workflowAsksYou, type NeedsYouReason } from '../../../state/needsYou';
import { agentRunIdentityOfSession } from '../agentRuns/agentRunSubagent';
import { agentResourceKey } from '../../../state/agentIdentity';
import { firstPlainLine, subagentRowTitle, subagentShownDurationMs, subagentTone } from '../subagents/subagentPresentation';
import { isCompareScriptRun } from '../multiModel/compareRun';
import { commandOutcome, commandTitle } from './commandOutput';
import { workflowDisplayName } from './workflowCardModel';
import { itemKey, type WorkRef } from './workKeys';

/**
 * The Background work list as data: every item of the conversations in
 * scope, flat, in its section (what needs the person, what runs, what is
 * done). An item is plain values, so a row re-renders only when what it
 * shows changes, not with every event of an agent.
 */

export type WorkKind = 'agent' | 'workflow' | 'multi' | 'command';
export type WorkState = 'running' | 'waiting' | 'done' | 'failed' | 'stopped';

export interface WorkItem {
  key: string;
  ref: WorkRef;
  kind: WorkKind;
  title: string;
  /** What its face is drawn from. */
  seed: string;
  state: WorkState;
  /** Why it needs the person; null when it does not. */
  reason: NeedsYouReason | null;
  active: boolean;
  startedAt?: number;
  endedAt?: number;
  /** How long it took, once it ended. */
  durationMs?: number;
  /** Why it failed, in one line. */
  error?: string;
  /** The Run it stands for in the unified Run tree. */
  runId?: string;
  /** Its workflow, for the row's stage bar and the card. */
  run?: LocatedWorkflowRun;
  /** Its conversation's name, when that is not the one the drawer was opened on. */
  from?: string;
}

export interface ItemContext {
  /** openedWork.at */
  openedAt: (key: string) => number | undefined;
  /** agentResourceKey of the Runs whose changes wait (useRunsWithChanges). */
  withChanges: ReadonlySet<string>;
  from?: string;
}

/** The face of an agent: its Run's id, else its session's. */
export function agentSeed(sessionId: string): string {
  return agentRunIdentityOfSession(sessionId)?.id ?? sessionId;
}

function agentItem(node: ChatNodeState, item: BackgroundSubagentItem, context: ItemContext): WorkItem {
  const { subagent, active } = item;
  const focus = { kind: 'subagent', sessionId: subagent.sessionId } as const;
  const key = itemKey(node.nodeId, focus);
  const identity = agentRunIdentityOfSession(subagent.sessionId);
  const tone = subagentTone(subagent, active);
  const failed = !active && tone === 'failed';
  return {
    key, ref: { nodeId: node.nodeId, focus }, kind: 'agent',
    title: subagentRowTitle(subagent).title,
    seed: agentSeed(subagent.sessionId),
    state: active ? (item.needsYou ? 'waiting' : 'running') : failed ? 'failed' : tone === 'cancelled' ? 'stopped' : 'done',
    active,
    reason: needsYou({
      asks: item.needsYou, failed,
      changes: !!identity && context.withChanges.has(agentResourceKey(identity)),
      endedAt: subagent.endedAt, openedAt: context.openedAt(key),
    }, conversationTurn(node)),
    startedAt: subagent.startedAt,
    ...(active ? {} : { endedAt: subagent.endedAt, durationMs: subagentShownDurationMs(subagent, false, Date.now()) }),
    ...(failed ? { error: firstPlainLine(subagent.error) } : {}),
    ...(identity ? { runId: identity.id } : {}),
    from: context.from,
  };
}

/** Why a run failed: what it says of itself, else its first failed step's error. */
export function workflowError(run: Pick<WorkflowRunDtoV1, 'statusDetail' | 'nodes'>): string | undefined {
  return firstPlainLine(run.statusDetail) ?? firstPlainLine(run.nodes.find((node) => node.status === 'failed' && node.error)?.error);
}

export function workflowState(run: WorkflowRunDtoV1, active: boolean): WorkState {
  if (workflowAsksYou(run)) return 'waiting';
  if (active) return 'running';
  return run.status === 'failed' ? 'failed' : run.status === 'cancelled' ? 'stopped' : 'done';
}

/** A multi-model run, on its own engine or as the workflow engine's Compare. */
export function isMultiModelRun(run: WorkflowRunDtoV1): boolean {
  return isCompareScriptRun(run) || (run.runtime === 'michi' && !!run.multiModel && !isWorkflowScriptRun(run));
}

function workflowItem(node: ChatNodeState, { run: located, runKey, active }: BackgroundWork['workflows'][number], context: ItemContext): WorkItem {
  const run = located.value;
  const focus = { kind: 'workflow', runKey } as const;
  const key = itemKey(node.nodeId, focus);
  const state = workflowState(run, active);
  return {
    key, ref: { nodeId: node.nodeId, focus }, kind: isMultiModelRun(run) ? 'multi' : 'workflow',
    title: workflowDisplayName(run.name), seed: run.id, state, active,
    reason: needsYou({
      asks: workflowAsksYou(run), failed: !active && state === 'failed',
      // A workflow's own changes stand until they are applied or discarded, as inside it.
      changes: !active && run.changes?.status === 'pending', changesStand: true,
      endedAt: run.endedAt, openedAt: context.openedAt(key),
    }, conversationTurn(node)),
    startedAt: run.startedAt,
    ...(active ? {} : { endedAt: run.endedAt, durationMs: run.endedAt === undefined ? undefined : Math.max(0, run.endedAt - run.startedAt) }),
    ...(state === 'failed' ? { error: workflowError(run) } : {}),
    runId: run.id, run: located, from: context.from,
  };
}

function commandItem(node: ChatNodeState, task: BackgroundTaskInfo, active: boolean, context: ItemContext): WorkItem {
  const focus = { kind: 'command', taskId: task.taskId } as const;
  const key = itemKey(node.nodeId, focus);
  const failed = task.status === 'failed';
  return {
    key, ref: { nodeId: node.nodeId, focus }, kind: 'command',
    title: commandTitle(task), seed: task.taskId, active,
    state: active ? 'running' : failed ? 'failed' : task.status === 'stopped' ? 'stopped' : 'done',
    reason: needsYou({ failed, endedAt: task.endedAt, openedAt: context.openedAt(key) }, conversationTurn(node)),
    startedAt: task.startedAt,
    ...(active ? {} : {
      endedAt: task.endedAt,
      durationMs: task.endedAt !== undefined && task.startedAt !== undefined ? Math.max(0, task.endedAt - task.startedAt) : undefined,
    }),
    ...(failed ? { error: commandOutcome(task) } : {}),
    from: context.from,
  };
}

/** One conversation's items. */
export function workItems(node: ChatNodeState, work: BackgroundWork, context: ItemContext): WorkItem[] {
  return [
    ...work.workflows.map((item) => workflowItem(node, item, context)),
    ...work.subagents.map((item) => agentItem(node, item, context)),
    ...work.commands.map(({ task, active }) => commandItem(node, task, active, context)),
  ];
}

export interface WorkSections {
  needs: WorkItem[];
  running: WorkItem[];
  done: WorkItem[];
}

const REASON_RANK: Record<NeedsYouReason, number> = { asks: 0, failed: 1, changes: 2 };

/**
 * The three sections. What needs the person: asks first, the longest wait on
 * top, then failures and changes, the latest first. Running: workflows, then
 * agents, then commands, in the order they started. Done: the latest first.
 * `familyRuns`: an ended item stays with the running ones while a Run it
 * started still runs, so that Run keeps its place under it.
 */
export function workSections(items: readonly WorkItem[], familyRuns: (item: WorkItem) => boolean = () => false): WorkSections {
  const started = (item: WorkItem) => item.startedAt ?? 0;
  const ended = (item: WorkItem) => item.endedAt ?? item.startedAt ?? 0;
  const needs = items.filter((item) => item.reason !== null);
  needs.sort((a, b) => REASON_RANK[a.reason!] - REASON_RANK[b.reason!] || (a.reason === 'asks' ? started(a) - started(b) : ended(b) - ended(a)));
  const rest = items.filter((item) => item.reason === null);
  const running = rest.filter((item) => item.active || familyRuns(item));
  const done = rest.filter((item) => !running.includes(item));
  const kind: Record<WorkKind, number> = { workflow: 0, multi: 0, agent: 1, command: 2 };
  return {
    needs,
    running: running.sort((a, b) => kind[a.kind] - kind[b.kind] || started(a) - started(b)),
    done: done.sort((a, b) => ended(b) - ended(a)),
  };
}
