import { useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { ChatNodeStoreContext, shallowArrayEqual, useNodesSelector } from './chatStore';
import type { ChatNodeState } from './chatTypes';
import { conversationSubagents, countActiveSubagents, hasPendingBackgroundSubagent } from './backgroundWork';
import { useServerRunningWorkNodeIds, useServerSubagentOnlyNodeIds } from './runningWorkStore';
import { usePendingSubagentWorkspaceIds } from './nodeStatusHooks';
import {
  useBackgroundSubagentLiveness, useOpenWorkflowNodeIds, useOptionalWorkflowDomain, type BackgroundSubagentLiveness,
} from './workflowDomain';
import { useAgentRunParentNodeIds } from './agentRunParents';

const NO_IDS: readonly string[] = [];

function sortedOrNone(ids: string[] | undefined): readonly string[] {
  return ids ? ids.sort() : NO_IDS;
}

const runningSubagentIds = new WeakMap<
  Record<string, ChatNodeState>,
  { liveness: BackgroundSubagentLiveness; ids: readonly string[] }
>();

/**
 * Conversations with a background subagent still running, sorted. Worked
 * out once per nodes map and liveness, which every caller shares (each
 * sidebar workspace row, the tree, Activity), and only for conversations
 * that have spawned a subagent: the others cannot have one running, so
 * their liveness is not looked up.
 * @testonly exported for tests; callers use useRunningWorkNodeIds.
 */
export function nodesWithRunningSubagents(
  nodes: Record<string, ChatNodeState>,
  liveness: BackgroundSubagentLiveness,
): readonly string[] {
  const cached = runningSubagentIds.get(nodes);
  if (cached?.liveness === liveness) return cached.ids;
  let ids: string[] | undefined;
  for (const node of Object.values(nodes)) {
    if (node.kind !== 'chat' || node.deletedAt || conversationSubagents(node).length === 0) continue;
    if (countActiveSubagents(node, liveness(node.projectId, node.nodeId)) > 0) (ids ??= []).push(node.nodeId);
  }
  const result = sortedOrNone(ids);
  runningSubagentIds.set(nodes, { liveness, ids: result });
  return result;
}

const selectNoNodes = (): readonly string[] => NO_IDS;
const NO_NODES: ReadonlySet<string> = Object.freeze(new Set<string>());

/**
 * The window's copy of the conversation has seen its background subagents
 * end: it holds at least one, and none still waits for an outcome. A copy
 * that holds none (history not loaded, or an agent it has not seen yet)
 * says nothing.
 * @testonly exported for tests; callers use useRunningWorkNodeIds.
 */
export function backgroundSubagentsSettled(node: ChatNodeState | undefined): boolean {
  if (!node || node.kind !== 'chat') return false;
  return conversationSubagents(node).some((entry) => entry.backgrounded) && !hasPendingBackgroundSubagent(node);
}

/**
 * Of `candidates`, the conversations whose window copy has seen their
 * background subagents end (backgroundSubagentsSettled). Reads and
 * subscribes to those nodes alone; the same Set while its members stay.
 */
function useSettledNodeIds(candidates: ReadonlySet<string>): ReadonlySet<string> {
  const store = useContext(ChatNodeStoreContext);
  const last = useRef<{ candidates: ReadonlySet<string>; nodes: Array<ChatNodeState | undefined>; value: ReadonlySet<string> } | null>(null);
  const subscribe = useCallback((listener: () => void) => {
    if (!store || candidates.size === 0) return () => {};
    const unsubscribes = [...candidates].map((nodeId) => store.subscribeNode(nodeId, listener));
    return () => { for (const unsubscribe of unsubscribes) unsubscribe(); };
  }, [store, candidates]);
  const getSnapshot = useCallback((): ReadonlySet<string> => {
    if (!store || candidates.size === 0) return NO_NODES;
    const ids = [...candidates];
    const nodes = ids.map((nodeId) => store.getNode(nodeId));
    const cached = last.current;
    if (cached?.candidates === candidates && nodes.every((node, index) => node === cached.nodes[index])) return cached.value;
    const settled = ids.filter((_, index) => backgroundSubagentsSettled(nodes[index]));
    const kept = cached?.value;
    const value = settled.length === 0 ? NO_NODES
      : kept && kept.size === settled.length && settled.every((id) => kept.has(id)) ? kept : new Set(settled);
    last.current = { candidates, nodes, value };
    return value;
  }, [store, candidates]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** What serverWithOpenWorkflows last answered, which every caller shares. */
let lastServerRunning: ReadonlySet<string> | null = null;

/**
 * `server` without the `settled` conversations, with `workflows` added; the
 * Set it last answered while the members stay the same.
 * @testonly exported for tests; callers use useRunningWorkNodeIds.
 */
export function serverWithOpenWorkflows(
  server: ReadonlySet<string>,
  settled: ReadonlySet<string>,
  workflows: ReadonlySet<string>,
): ReadonlySet<string> {
  let next = server;
  const edit = () => (next === server ? (next = new Set(server)) : next) as Set<string>;
  for (const id of settled) if (next.has(id)) edit().delete(id);
  for (const id of workflows) if (!next.has(id)) edit().add(id);
  const kept = lastServerRunning;
  if (kept && kept.size === next.size && [...next].every((id) => kept.has(id))) return kept;
  return (lastServerRunning = next);
}

/**
 * The backends' running-work lists (runningWorkStore) with the open
 * workflow runs this window knows, or null while some connection keeps no
 * list. A conversation listed for its background subagents alone leaves as
 * soon as the window's copy has seen them end: the outcome comes on the
 * chat stream, before the backend's list lets go of it (the registry's
 * removal grace). That only takes entries away, never adds one.
 */
function useServerRunningWork(workflows: ReadonlySet<string>): ReadonlySet<string> | null {
  const server = useServerRunningWorkNodeIds();
  const settled = useSettledNodeIds(useServerSubagentOnlyNodeIds());
  return useMemo(() => (server ? serverWithOpenWorkflows(server, settled, workflows) : null), [server, settled, workflows]);
}

/**
 * Conversations whose work goes on after their turn ended, which the sidebar
 * lists as running: an open workflow run, a background subagent still
 * running (countActiveSubagents, as the pane-title badge counts it), a
 * background command (only the backend's list knows those), or an Agent Run
 * of theirs that has not ended (useAgentRunParentNodeIds). The
 * same set until one starts or ends, so stream chunks and run progress do not
 * re-render callers.
 *
 * Once every backend connection sent its running-work list, that list (with
 * the open workflow runs and Agent Runs this window knows) answers, and the
 * nodes are not walked; until then, and for a backend that keeps none, the
 * window works the set out itself below.
 */
export function useRunningWorkNodeIds(): ReadonlySet<string> {
  const known = useWindowRunningWork();
  const server = useServerRunningWork(known);
  const liveness = useBackgroundSubagentLiveness();
  const select = useCallback((nodes: Record<string, ChatNodeState>) => nodesWithRunningSubagents(nodes, liveness), [liveness]);
  const subagents = useNodesSelector(server ? selectNoNodes : select, shallowArrayEqual);
  const derived = useMemo(() => {
    if (subagents.length === 0) return known;
    const all = new Set(known);
    for (const id of subagents) all.add(id);
    return all;
  }, [known, subagents]);
  return server ?? derived;
}

/**
 * The open workflow runs and the unfinished Agent Runs this window knows
 * (useAgentRunParentNodeIds): no backend's running-work list has those.
 * The same Set until a conversation joins or leaves either.
 */
function useWindowRunningWork(): ReadonlySet<string> {
  const workflows = useOpenWorkflowNodeIds();
  const agentRuns = useAgentRunParentNodeIds().running;
  return useMemo(() => {
    if (agentRuns.size === 0) return workflows;
    if (workflows.size === 0) return agentRuns;
    const all = new Set(workflows);
    for (const id of agentRuns) all.add(id);
    return all;
  }, [workflows, agentRuns]);
}

/**
 * Keeps the workflow feed of every workspace with a background agent still
 * pending live, also once nothing shows that workspace: its liveness and its
 * agents' endings come on that feed, and without them the sidebar would list
 * an agent whose process is gone as running. Judged by the roster alone, so
 * the feed's answer cannot release the feed that gave it. Also with the
 * backends' running-work lists: the sidebar no longer needs the liveness,
 * but pane badges, the Background work drawer and transcript lines still
 * read it, and a process's ends reach only its workspace's feed, also for
 * conversations outside the workspace on screen (the Companion pane's).
 */
export function useHoldBackgroundSubagentFeeds(): void {
  const subscribeWorkspace = useOptionalWorkflowDomain()?.subscribeWorkspace;
  // Kept by the node status index from the nodes that change, not a walk.
  const workspaceIds = usePendingSubagentWorkspaceIds();
  // Held across changes of the list: a workspace that stays on it keeps its
  // subscription, rather than dropping its liveness and reconnecting.
  const held = useRef(new Map<string, () => void>());
  useEffect(() => {
    if (!subscribeWorkspace) return;
    const wanted = new Set(workspaceIds);
    for (const workspaceId of wanted) {
      if (!held.current.has(workspaceId)) held.current.set(workspaceId, subscribeWorkspace(workspaceId));
    }
    for (const [workspaceId, release] of held.current) {
      if (wanted.has(workspaceId)) continue;
      held.current.delete(workspaceId);
      release();
    }
  }, [subscribeWorkspace, workspaceIds]);
  useEffect(() => {
    const subscriptions = held.current;
    return () => {
      for (const release of subscriptions.values()) release();
      subscriptions.clear();
    };
  }, [subscribeWorkspace]);
}
