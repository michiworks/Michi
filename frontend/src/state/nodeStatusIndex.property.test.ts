/**
 * The node status index against the whole-map scans it replaces. Random
 * sequences of real reducer actions (reduceNodes, noted with
 * touchedNodeIds as the store's dispatch notes them) mixed with the writes
 * that bypass dispatch (hydration, trash and restore, moves, visibility
 * changes), project edits and focus moves. After every step each slice must
 * equal its reference, keep its identity while unchanged, and move its
 * version whenever a reader's answer can change.
 */
import { describe, expect, it, vi } from 'vitest';
import { reduceNodes } from './chatReducers';
import { descendants } from './tree';
import type { ChatAction, ChatMessage, ChatNodeState, Project, ProjectEdge, Tree } from './chatTypes';
import { diffNodeIds, NodeChangeTracker, touchedNodeIds } from './nodeChanges';
import {
  NodeStatusIndex,
  nodeStatusesAmong,
  selectPendingSubagentWorkspaceIds,
  type NodeStatusSlice,
} from './nodeStatusIndex';
import { pendingWaitsEqual, selectPendingWaits } from './askUserSelectors';
import { selectTurnOutcomes, turnOutcomesEqual } from './turnOutcomes';
import {
  countUnread,
  isUnreadCandidate,
  nodeStatusesEqual,
  selectProjectNodeStatuses,
  selectUnreadTotal,
  treeHasUnread,
  treeHasUnreadAmong,
  workspaceHasUnread,
  workspaceHasUnreadAmong,
} from './sidebarSelectors';
import { hasPendingBackgroundSubagent } from './backgroundWork';
import { selectStreamingNodeIds } from './nodeActivity';
import { cachedBranchChildrenOf } from './branchChildrenCache';

type Nodes = Record<string, ChatNodeState>;

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

// ── References: the scans as their consumers wrote them before the index ──

/** TerminalShell's former deleted-id key. */
const deletedKey = (nodes: Nodes) => Object.entries(nodes).filter(([, node]) => node.deletedAt).map(([id]) => id).sort().join('\0');
/** MobilePaneSwitcher's former live ids of the active workspace. */
const aliveIds = (nodes: Nodes, activeProjectId: string) =>
  Object.keys(nodes).filter((key) => nodes[key].projectId === activeProjectId && !nodes[key].deletedAt);
/** MobilePaneSwitcher's former per-row status. */
const paneStatus = (nodes: Nodes, id: string) =>
  nodes[id]?.status === 'streaming' && !nodes[id]?.visibleResponseComplete ? 'streaming' : nodes[id]?.status === 'error' ? 'error' : 'idle';
/** useHoldBackgroundSubagentFeeds' scan (runningWork.ts), verbatim. */
function holdFeedsSelect(nodes: Nodes): readonly string[] {
  let ids: Set<string> | undefined;
  for (const node of Object.values(nodes)) {
    if (node.kind !== 'chat' || node.deletedAt || ids?.has(node.projectId)) continue;
    if (hasPendingBackgroundSubagent(node)) (ids ??= new Set()).add(node.projectId);
  }
  return ids ? [...ids].sort() : [];
}

const sorted = (ids: Iterable<string>) => [...ids].sort();

// ── The world a sequence drives ──

interface World {
  nodes: Nodes;
  projects: Project[];
  focus: string | null;
  now: number;
}

const IDS = Array.from({ length: 12 }, (_, i) => `n${i}`);
const PROJECTS = ['p0', 'p1', 'p2'];

function project(id: string): Project {
  return { id, name: id, chatIds: [], edges: [], trees: [], activeTreeId: null, createdAt: 0, ...(id === 'p2' ? { system: 'assistant' as const } : {}) } as Project;
}

function lastAssistant(node: ChatNodeState | undefined): string | undefined {
  return node?.messages.findLast((m) => m.role === 'assistant')?.id;
}

/** Real actions over the world's nodes, mostly ones that land. */
function randomAction(rand: () => number, world: World): ChatAction {
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)];
  const existing = Object.keys(world.nodes);
  const id = existing.length > 0 && rand() < 0.9 ? pick(existing) : pick(IDS);
  const node = world.nodes[id];
  const assistantId = lastAssistant(node) ?? `${id}-a0`;
  const turn = `${id}-t${Math.floor(rand() * 3)}`;
  world.now += 1 + Math.floor(rand() * 5);
  const kinds = [
    () => ({ type: 'create', nodeId: pick(IDS), projectId: pick(PROJECTS) }),
    () => ({ type: 'user-send', nodeId: id, userText: 'hi', assistantId: `${id}-a${world.now}` }),
    () => ({ type: 'chunk', nodeId: id, assistantId, text: 'x' }),
    () => ({ type: 'thought', nodeId: id, assistantId, text: 'hm' }),
    () => ({ type: 'tool-call', nodeId: id, assistantId, tool: { id: `tool-${world.now}`, title: 'Read', status: 'in_progress' } }),
    () => ({ type: 'heartbeat', nodeId: id, idleMs: 10 }),
    () => ({ type: 'done', nodeId: id, assistantId, turnId: turn, completedAt: world.now }),
    () => ({ type: 'done', nodeId: id, assistantId, turnId: turn, completion: { completionSeq: world.now, seenCompletionSeq: rand() < 0.5 ? world.now : 0 } }),
    () => ({ type: 'error', nodeId: id, assistantId, message: 'boom', errorKind: pick([undefined, 'runtime_restarted', 'auth_expired', 'other']), turnId: turn, completedAt: world.now }),
    () => ({ type: 'observer-turn-start', nodeId: id, turnId: turn, assistantId: `${id}-o${world.now}`, userText: 'from elsewhere' }),
    () => ({ type: 'optimistic-cancel', nodeId: id }),
    () => ({ type: 'visible-response-complete', nodeId: id, assistantId }),
    () => ({
      type: 'user-input-request', nodeId: id,
      userInput: { requestId: Math.floor(rand() * 3), questions: [{ question: pick(['Which?', 'Sure?']), options: [], multiSelect: false }], answers: [], ...(rand() < 0.7 ? { since: world.now - Math.floor(rand() * 40) } : {}) },
    }),
    () => ({ type: 'user-input-resolved', nodeId: id, answers: [], outcome: 'answered' }),
    () => ({ type: 'permission-request', nodeId: id, permission: { requestId: Math.floor(rand() * 3), title: pick(['Run', 'Push']), options: [], since: world.now - Math.floor(rand() * 40) } }),
    () => ({ type: 'permission-resolved', nodeId: id }),
    () => ({ type: 'node-viewed', nodeId: id, viewedAt: world.now, seen: rand() < 0.5 }),
    () => ({ type: 'mark-all-read', viewedAt: world.now }),
    () => ({ type: 'set-title', nodeId: id, title: pick(['A', 'B', 'C']) }),
    () => ({ type: 'set-pane-width', nodeId: id, width: 400 }),
    () => ({ type: 'subagent-list-update', nodeId: id, subagents: [{ sessionId: 'sa', status: 'working', background: true, name: 'helper' }] }),
    () => ({ type: 'subagent-list-update', nodeId: id, subagents: [{ sessionId: 'sa', status: 'completed', outcome: 'completed' }] }),
    () => ({ type: 'agent-spawn', parentNodeId: id, projectId: node?.projectId ?? 'p0', nodes: [{ nodeId: pick(IDS), chatId: 'c', title: 'spawned' }] }),
    () => ({ type: 'clear-positions', nodeIds: [id, pick(IDS)] }),
    () => ({ type: 'messages-loaded', nodeIds: [id], messagesByNode: { [id]: [
      { id: `${id}-u1`, role: 'user', text: 'q' } as ChatMessage,
      { id: `${id}-a1`, role: 'assistant', text: 'a', toolCalls: [], blocks: [] } as unknown as ChatMessage,
    ] } }),
    () => ({ type: 'create-digest', nodeId: pick(IDS), projectId: pick(PROJECTS), sources: [] }),
    () => ({ type: 'digest-generated', nodeId: id, content: 'sum', sourceFingerprints: {}, generatedAt: world.now }),
    () => ({ type: 'set-composer-draft', nodeId: id, draft: { value: 'typing', mentions: [] } }),
  ];
  return pick(kinds)() as ChatAction;
}

/** Writes that bypass dispatch, as the store's trash, hydration, install and move paths make them. */
function randomWrite(rand: () => number, world: World): void {
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)];
  const ids = Object.keys(world.nodes);
  if (ids.length === 0) return;
  const id = pick(ids);
  const node = world.nodes[id];
  const writes = [
    // Trash a node and what hangs below it (useTrashActions.deleteSubtree).
    () => {
      const p = world.projects.find((candidate) => candidate.id === node.projectId);
      const dead = p ? descendants(id, p.edges) : new Set<string>();
      dead.add(id);
      const next = { ...world.nodes };
      for (const target of dead) if (next[target]) next[target] = { ...next[target], deletedAt: world.now, deletionGroupId: `g-${world.now}` };
      world.nodes = next;
    },
    // Restore a group.
    () => {
      const group = node.deletionGroupId;
      const next = { ...world.nodes };
      for (const [target, candidate] of Object.entries(next)) {
        if (candidate.deletedAt && (!group || candidate.deletionGroupId === group)) {
          const { deletedAt: _deletedAt, deletionGroupId: _group, ...rest } = candidate;
          next[target] = rest as ChatNodeState;
        }
      }
      world.nodes = next;
    },
    // Move to another workspace (structure feed / moveTreeToWorkspace).
    () => {
      const to = pick(PROJECTS);
      world.nodes = { ...world.nodes, [id]: { ...node, projectId: to } };
      world.projects = world.projects.map((p) => {
        if (p.id === to) return { ...p, chatIds: [...new Set([...p.chatIds, id])], trees: [...p.trees, { id: `t-${id}-${world.now}`, rootNodeId: id, createdAt: 0, lastActiveAt: world.now }] };
        return { ...p, chatIds: p.chatIds.filter((c) => c !== id), trees: p.trees.filter((t) => t.rootNodeId !== id), edges: p.edges.filter((e) => e.source !== id && e.target !== id) };
      });
    },
    // Hydrate: every node a new object, keys in a new order, maybe one gone.
    () => {
      const keys = Object.keys(world.nodes).sort(() => rand() - 0.5);
      const drop = rand() < 0.3 ? pick(keys) : undefined;
      const next: Nodes = {};
      for (const key of keys) if (key !== drop) next[key] = { ...world.nodes[key] };
      world.nodes = next;
    },
    // Visibility: a page's or a maintenance run's conversation, or a plain one again.
    () => {
      const hidden = rand() < 0.5;
      world.nodes = { ...world.nodes, [id]: { ...node, pageId: hidden ? 'page-1' : undefined, maintenanceJobId: undefined } };
    },
    // Completion facts a backend read installs.
    () => {
      world.nodes = { ...world.nodes, [id]: { ...node, completionSeq: (node.completionSeq ?? 0) + 1, seenCompletionSeq: rand() < 0.5 ? (node.completionSeq ?? 0) + 1 : node.seenCompletionSeq } };
    },
  ];
  pick(writes)();
}

function randomProjectEdit(rand: () => number, world: World): void {
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)];
  const p = pick(world.projects);
  const members = Object.keys(world.nodes).filter((id) => world.nodes[id].projectId === p.id);
  const edits = [
    () => {
      if (members.length < 2) return;
      const edge: ProjectEdge = { source: pick(members), target: pick(members), kind: pick([undefined, 'branch', 'merge', 'link'] as const) };
      world.projects = world.projects.map((q) => q.id === p.id ? { ...q, edges: [...q.edges, edge] } : q);
    },
    () => {
      if (members.length === 0) return;
      const root = pick(members);
      const tree: Tree = { id: `t-${root}-${world.now}`, rootNodeId: root, createdAt: 0, lastActiveAt: world.now };
      world.projects = world.projects.map((q) => q.id === p.id ? { ...q, chatIds: [...new Set([...q.chatIds, ...members])], trees: [...q.trees, tree] } : q);
    },
    () => {
      if (p.trees.length === 0) return;
      const target = pick(p.trees);
      world.projects = world.projects.map((q) => q.id === p.id
        ? { ...q, trees: q.trees.map((t) => t.id === target.id ? { ...t, archivedAt: t.archivedAt ? undefined : world.now } : t) } : q);
    },
    () => { world.projects = world.projects.map((q) => q.id === p.id ? { ...q, archivedAt: q.archivedAt ? undefined : world.now } : q); },
  ];
  pick(edits)();
}

// ── The check after each step ──

interface Seen {
  versions: Record<NodeStatusSlice, number>;
  values: Partial<Record<NodeStatusSlice, unknown>>;
  unread?: { projects: Project[]; focus: string | null; answers: string };
}

const SLICES: NodeStatusSlice[] = ['streaming', 'turnOutcomes', 'pendingWaits', 'deleted', 'unread', 'nonIdleStatuses', 'paneStatuses', 'liveIds', 'pendingSubagentWorkspaces'];

function unreadAnswers(world: World, candidates: ReadonlySet<string> | null): string {
  const { nodes, projects, focus } = world;
  const answers: unknown[] = [countUnread(projects, nodes, focus, candidates)];
  for (const p of projects) {
    answers.push(workspaceHasUnreadAmong(p, nodes, focus, candidates, cachedBranchChildrenOf(p.edges)));
    for (const t of p.trees) answers.push(treeHasUnreadAmong(t, p.edges, nodes, focus, candidates, cachedBranchChildrenOf(p.edges)));
  }
  return JSON.stringify(answers);
}

function check(index: NodeStatusIndex, world: World, seen: Seen | null, where: string): Seen {
  const { nodes, projects, focus } = world;
  const at = (what: string) => `${where}: ${what}`;

  expect(sorted(index.streamingNodeIds()), at('streaming')).toEqual(sorted(selectStreamingNodeIds(nodes)));
  expect(turnOutcomesEqual(index.turnOutcomes(), selectTurnOutcomes(nodes)), at('turn outcomes')).toBe(true);
  expect(pendingWaitsEqual(index.pendingWaits(), selectPendingWaits(nodes)), at('waits')).toBe(true);
  expect(sorted(index.deletedNodeIds()).join('\0'), at('deleted')).toBe(deletedKey(nodes));

  // Unread: the indexed walks answer what the full walks answer, for every workspace, thread and the total.
  const candidates = index.unreadCandidates().candidates;
  expect(sorted(candidates), at('unread candidates')).toEqual(sorted(Object.keys(nodes).filter((id) => isUnreadCandidate(nodes[id]))));
  expect(countUnread(projects, nodes, focus, candidates), at('unread total')).toBe(selectUnreadTotal(projects, nodes, focus));
  for (const p of projects) {
    const childrenOf = cachedBranchChildrenOf(p.edges);
    expect(workspaceHasUnreadAmong(p, nodes, focus, candidates, childrenOf), at(`workspace ${p.id} unread`)).toBe(workspaceHasUnread(p, nodes, focus));
    for (const t of p.trees) {
      expect(treeHasUnreadAmong(t, p.edges, nodes, focus, candidates, childrenOf), at(`tree ${t.id} unread`)).toBe(treeHasUnread(t, p.edges, nodes, focus));
    }
    expect(nodeStatusesEqual(nodeStatusesAmong(index.nonIdleStatuses(), p.chatIds), selectProjectNodeStatuses(p.chatIds, nodes)), at(`statuses ${p.id}`)).toBe(true);
    expect(sorted(index.liveNodeIds(p.id)), at(`live ${p.id}`)).toEqual(sorted(aliveIds(nodes, p.id)));
  }
  const allIds = Object.keys(nodes);
  expect(nodeStatusesEqual(nodeStatusesAmong(index.nonIdleStatuses(), allIds), selectProjectNodeStatuses(allIds, nodes)), at('statuses, all')).toBe(true);
  for (const id of IDS) expect(index.paneStatuses().get(id) ?? 'idle', at(`pane ${id}`)).toBe(paneStatus(nodes, id));
  expect(index.pendingSubagentWorkspaceIds(), at('pending subagents')).toEqual(holdFeedsSelect(nodes));
  expect(index.pendingSubagentWorkspaceIds()).toEqual(selectPendingSubagentWorkspaceIds(nodes));

  // Identity: a slice whose version did not move hands back the same value;
  // one whose contents did not change keeps its value.
  const versions = Object.fromEntries(SLICES.map((slice) => [slice, index.version(slice)])) as Record<NodeStatusSlice, number>;
  const values: Seen['values'] = {
    streaming: index.streamingNodeIds(),
    turnOutcomes: index.turnOutcomes(),
    pendingWaits: index.pendingWaits(),
    deleted: index.deletedNodeIds(),
    unread: index.unreadCandidates(),
    nonIdleStatuses: index.nonIdleStatuses(),
    paneStatuses: index.paneStatuses(),
    pendingSubagentWorkspaces: index.pendingSubagentWorkspaceIds(),
  };
  if (seen) {
    for (const slice of Object.keys(values) as NodeStatusSlice[]) {
      if (versions[slice] === seen.versions[slice]) expect(values[slice], at(`${slice} kept while its version stood`)).toBe(seen.values[slice]);
      else expect(values[slice], at(`${slice} replaced when its version moved`)).not.toBe(seen.values[slice]);
    }
    const sameContents: Partial<Record<NodeStatusSlice, boolean>> = {
      streaming: JSON.stringify(sorted(values.streaming as Set<string>)) === JSON.stringify(sorted(seen.values.streaming as Set<string>)),
      deleted: JSON.stringify(sorted(values.deleted as Set<string>)) === JSON.stringify(sorted(seen.values.deleted as Set<string>)),
      pendingWaits: pendingWaitsEqual(values.pendingWaits as never, seen.values.pendingWaits as never),
      turnOutcomes: turnOutcomesEqual(values.turnOutcomes as never, seen.values.turnOutcomes as never),
    };
    for (const [slice, same] of Object.entries(sameContents)) {
      if (same) expect(values[slice as NodeStatusSlice], at(`${slice} kept while equal`)).toBe(seen.values[slice as NodeStatusSlice]);
    }
  }

  // Readers of the unread slice re-run only when its version moves (or their
  // own inputs change): with neither, every answer must stand.
  const answers = unreadAnswers(world, candidates);
  if (seen?.unread && versions.unread === seen.versions.unread && seen.unread.projects === projects && seen.unread.focus === focus) {
    expect(answers, at('unread answers changed without a version move')).toBe(seen.unread.answers);
  }
  return { versions, values, unread: { projects, focus, answers } };
}

function run(seed: number, steps: number) {
  const rand = seeded(seed);
  const world: World = { nodes: {}, projects: PROJECTS.map(project), focus: null, now: 1_000 };
  // One index checked after every step, one only now and then, so changes pile up between catch-ups.
  const eager = new NodeStatusIndex(() => world.nodes);
  const lazy = new NodeStatusIndex(() => world.nodes);
  // The store's notification path: its ids must be exactly the changed ones.
  const notify = new NodeChangeTracker(world.nodes);
  let seenEager: Seen | null = null;
  let seenLazy: Seen | null = null;

  for (let step = 0; step < steps; step += 1) {
    const where = `seed ${seed} step ${step}`;
    const roll = rand();
    if (roll < 0.7) {
      const action = randomAction(rand, world);
      const previous = world.nodes;
      const next = reduceNodes(previous, action);
      const touched = touchedNodeIds(action);
      if (touched) for (const id of diffNodeIds(previous, next)) expect(touched, `${where}: ${action.type} changed ${id}`).toContain(id);
      world.nodes = next;
      eager.note(previous, next, touched);
      lazy.note(previous, next, touched);
      notify.note(previous, next, touched);
    } else if (roll < 0.85) {
      randomWrite(rand, world);
    } else if (roll < 0.95) {
      randomProjectEdit(rand, world);
    } else {
      const ids = Object.keys(world.nodes);
      world.focus = ids.length > 0 && rand() < 0.8 ? ids[Math.floor(rand() * ids.length)] : null;
    }

    if (rand() < 0.3) {
      const base = notify.from;
      const expected = diffNodeIds(base, world.nodes);
      expect(sorted(notify.take(world.nodes).ids), `${where}: notified ids`).toEqual(sorted(expected));
    }
    seenEager = check(eager, world, seenEager, `${where} (eager)`);
    if (rand() < 0.2) {
      if (rand() < 0.5) lazy.commit();
      seenLazy = check(lazy, world, seenLazy, `${where} (lazy)`);
    }
  }
  // A rebuild from the whole map agrees with what the steps built.
  expect(eager.selfCheck()).toEqual([]);
  expect(lazy.selfCheck()).toEqual([]);
}

describe('NodeStatusIndex', () => {
  // 80 seeds × 90 steps take about 5 s on an idle machine, the default limit, so
  // under the full suite's four workers the sweep timed out without failing a check.
  it('matches the whole-map scans after every step of random action sequences', () => {
    for (let seed = 1; seed <= 80; seed += 1) run(seed, 90);
  }, 20_000);

  it('reaches the cases it is meant to cover', () => {
    // Guard against a generator that never produces the states under test.
    const reached = new Set<string>();
    for (let seed = 1; seed <= 80; seed += 1) {
      const rand = seeded(seed);
      const world: World = { nodes: {}, projects: PROJECTS.map(project), focus: null, now: 1_000 };
      const index = new NodeStatusIndex(() => world.nodes);
      for (let step = 0; step < 90; step += 1) {
        const roll = rand();
        if (roll < 0.7) {
          const previous = world.nodes;
          const action = randomAction(rand, world);
          world.nodes = reduceNodes(previous, action);
          index.note(previous, world.nodes, touchedNodeIds(action));
        } else if (roll < 0.85) randomWrite(rand, world);
        else if (roll < 0.95) randomProjectEdit(rand, world);
        else world.focus = Object.keys(world.nodes)[0] ?? null;
        if (index.streamingNodeIds().size) reached.add('streaming');
        if (index.pendingWaits().some((wait) => wait.kind === 'question')) reached.add('ask');
        if (index.pendingWaits().some((wait) => wait.kind === 'approval')) reached.add('approval');
        if (Object.values(index.turnOutcomes()).some((o) => o.status === 'error')) reached.add('error');
        if (index.deletedNodeIds().size) reached.add('deleted');
        if (selectUnreadTotal(world.projects, world.nodes, world.focus) > 0) reached.add('unread listed');
        if (index.pendingSubagentWorkspaceIds().length) reached.add('pending subagent');
        if ([...index.paneStatuses().values()].includes('streaming')) reached.add('pane working');
      }
    }
    expect(sorted(reached)).toEqual(sorted(['streaming', 'ask', 'approval', 'error', 'deleted', 'unread listed', 'pending subagent', 'pane working']));
  });
});

describe('NodeChangeTracker', () => {
  const node = (nodeId: string, over: Partial<ChatNodeState> = {}): ChatNodeState => (
    { nodeId, kind: 'chat', chatId: null, projectId: 'p', messages: [], followUps: [], status: 'idle', ...over } as ChatNodeState
  );

  it('names only the touched nodes after dispatches, and compares whole maps after any other write', () => {
    const a = { x: node('x'), y: node('y') };
    const tracker = new NodeChangeTracker(a);
    const b = { ...a, x: node('x', { title: 't' }) };
    tracker.note(a, b, ['x']);
    expect(tracker.take(b)).toEqual({ ids: new Set(['x']), full: false });

    // A write the tracker was not told of: the next take compares everything.
    const c = { ...b, y: node('y', { title: 'u' }) };
    const d = { ...c, x: node('x', { title: 'v' }) };
    tracker.note(c, d, ['x']);
    expect(tracker.take(d)).toEqual({ ids: new Set(['x', 'y']), full: true });

    // An action that names no ids (mark-all-read) also compares everything.
    const e = { ...d, y: node('y', { title: 'w' }) };
    tracker.note(d, e, null);
    expect(tracker.take(e)).toEqual({ ids: new Set(['y']), full: true });
  });

  it('fails a test when a dispatch changed a node its action did not name', () => {
    const a = { x: node('x'), y: node('y') };
    const tracker = new NodeChangeTracker(a);
    const b = { ...a, y: node('y', { title: 'missed' }) };
    tracker.note(a, b, ['x']);
    expect(() => tracker.take(b)).toThrow(/did not name.*y/);
  });
});

describe('NodeStatusIndex self-check', () => {
  it('finds and replaces a slice a write it was not told of left stale', () => {
    let nodes: Nodes = { x: { nodeId: 'x', kind: 'chat', chatId: null, projectId: 'p', messages: [], followUps: [], status: 'idle' } as ChatNodeState };
    const index = new NodeStatusIndex(() => nodes);
    expect(index.streamingNodeIds().size).toBe(0);
    // Changed in place: no new map, no new node, nothing for a diff to see.
    (nodes.x as { status: string }).status = 'streaming';
    expect(index.streamingNodeIds().size).toBe(0);
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { errors.push(args); };
    try {
      expect(index.selfCheck()).toEqual(['streaming', 'turnOutcomes', 'nonIdleStatuses', 'paneStatuses']);
    } finally {
      console.error = original;
    }
    expect(errors).toHaveLength(1);
    expect([...index.streamingNodeIds()]).toEqual(['x']);
    nodes = { ...nodes };
    expect([...index.streamingNodeIds()]).toEqual(['x']);
  });

  it('rebuilds every N commits with the dev switch on, and never with it off', () => {
    const scope = globalThis as { window?: { __MICHI_NODE_INDEX_SELF_CHECK__?: number } };
    const hadWindow = 'window' in scope;
    const index = new NodeStatusIndex(() => ({}));
    const selfCheck = vi.spyOn(index, 'selfCheck');
    try {
      scope.window = {};
      for (let i = 0; i < 4; i += 1) index.commit();
      expect(selfCheck).not.toHaveBeenCalled();
      scope.window = { __MICHI_NODE_INDEX_SELF_CHECK__: 2 };
      for (let i = 0; i < 4; i += 1) index.commit();
      expect(selfCheck).toHaveBeenCalledTimes(2);
    } finally {
      if (hadWindow) delete scope.window?.__MICHI_NODE_INDEX_SELF_CHECK__;
      else delete scope.window;
    }
  });
});
