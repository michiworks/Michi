import type { RunStatus, RunSummaryV1, WorkflowRunDtoV1 } from 'michi-shared';
import { remoteEntityIdentity } from '../../../config/backendIdentity';
import type { RunIndex, RunTreeEntry } from '../../../state/runsDomain';
import type { CardLeafState } from './workflowCardModel';

/**
 * Where the Background work drawer puts a Run, from the unified Run tree
 * (state/runsDomain.tsx): under the card of the nearest Run above it that
 * has a card in the drawer. The old domains still draw every card; the tree
 * only says what nests where, and how each nested Run stands.
 */

/** A drawer item that stands for a Run. */
export interface RunCard {
  id: string;
  /**
   * A workflow card keeps its place: its controls and approvals are its own.
   * An Agent Run's row moves under the card of a Run above it.
   */
  kind: 'workflow' | 'agent';
}

/** The Agent Run rows the drawer lists under another card instead: a Run above each has a card in the drawer. */
export function runsNestedUnderCards(cards: readonly RunCard[], index: RunIndex | null): ReadonlySet<string> {
  const nested = new Set<string>();
  if (!index) return nested;
  const listed = new Set(cards.map((card) => card.id));
  for (const card of cards) {
    if (card.kind !== 'agent') continue;
    const seen = new Set([card.id]);
    let parent = index.byId[card.id]?.parentRunId ?? null;
    while (parent !== null && !seen.has(parent)) {
      if (listed.has(parent)) {
        nested.add(card.id);
        break;
      }
      seen.add(parent);
      parent = index.byId[parent]?.parentRunId ?? null;
    }
  }
  return nested;
}

/** Whether a card draws `child` as one of its own rows; `direct`: the card's Run is its parent. */
export type CardDraws = (child: RunSummaryV1, direct: boolean) => boolean;

function serverNodeId(id: string): string {
  try {
    return remoteEntityIdentity(id)?.id ?? id;
  } catch {
    return id;
  }
}

const drawsCache = new WeakMap<WorkflowRunDtoV1, CardDraws>();

/**
 * What a workflow card already shows as its rows: its branches and say()
 * threads (every thread directly under it, and any its steps open), and the
 * Agent Runs its steps open. One function per run object, so memoized
 * readers keep their value.
 */
export function workflowCardDraws(run: WorkflowRunDtoV1): CardDraws {
  const cached = drawsCache.get(run);
  if (cached) return cached;
  const runIds = new Set<string>();
  const threads = new Set<string>();
  for (const node of run.nodes) {
    if (!node.open) continue;
    if ('run' in node.open) runIds.add(node.open.run);
    else threads.add(serverNodeId(node.open.thread));
  }
  for (const thread of run.multiModel?.threads ?? []) {
    if (thread.childNodeId) threads.add(serverNodeId(thread.childNodeId));
  }
  const draws: CardDraws = (child, direct) => runIds.has(child.id)
    || (child.executor === 'thread' && (direct || (child.nodeId !== null && threads.has(serverNodeId(child.nodeId)))));
  drawsCache.set(run, draws);
  return draws;
}

export interface NestedRun {
  run: RunSummaryV1;
  /** 0 for a Run right under the card (or under a row the card draws itself). */
  depth: number;
}

/**
 * The Runs a card lists under it, each before its own children: everything
 * below its Run in `tree` (useRunTree), less what the card draws itself
 * (whose children come up a level) and the workflow cards listed on their
 * own, with what runs under them.
 */
export function nestedRuns(cardId: string, tree: readonly RunTreeEntry[], draws: CardDraws | undefined, isWorkflowCard: (id: string) => boolean): NestedRun[] {
  const children = new Map<string, RunSummaryV1[]>();
  for (const { run } of tree) {
    if (run.parentRunId === null) continue;
    const list = children.get(run.parentRunId);
    if (list) list.push(run);
    else children.set(run.parentRunId, [run]);
  }
  const rows: NestedRun[] = [];
  const seen = new Set([cardId]);
  const walk = (parentId: string, depth: number, direct: boolean) => {
    for (const child of children.get(parentId) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      if (isWorkflowCard(child.id)) continue;
      if (draws?.(child, direct)) {
        walk(child.id, depth, false);
        continue;
      }
      rows.push({ run: child, depth });
      walk(child.id, depth + 1, false);
    }
  };
  walk(cardId, 0, true);
  return rows;
}

/** The unified status in the drawer's words (an Agent Run's match RUN_STATUS_LABEL). */
export const RUN_STATUS_WORD: Record<RunStatus, string> = {
  proposed: 'Proposed', queued: 'Queued', preparing: 'Preparing', running: 'Running', waiting: 'Waiting',
  paused: 'Paused', idle: 'Idle', recovering: 'Recovering', completed: 'Done', failed: 'Failed',
  cancelled: 'Stopped', interrupted: 'Interrupted',
};

/** The row glyph's state: only what differs from running gets a mark. */
export function runLeafState(status: RunStatus): CardLeafState {
  switch (status) {
    case 'completed': return 'completed';
    case 'failed': return 'failed';
    case 'cancelled':
    case 'interrupted': return 'cancelled';
    case 'proposed':
    case 'queued':
    case 'preparing': return 'queued';
    case 'waiting': return 'waiting';
    case 'paused': return 'paused';
    default: return 'running';
  }
}
