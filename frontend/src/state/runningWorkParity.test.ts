import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RUNNING_WORK_EVENT,
  isWorkflowRunActive,
  type RunningWorkEntryV1,
  type RunningWorkFrameV1,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import parity from '../../../backend/test/fixtures/runningWorkParity/cases.json';
import { resetPendingSightingsForTest } from './backgroundWork';
import type { ChatNodeState, SubagentInfo } from './chatTypes';
import { backgroundSubagentsSettled, nodesWithRunningSubagents, serverWithOpenWorkflows } from './runningWork';
import {
  openRunningWorkFeed, resetRunningWorkStore, serverRunningWorkNodeIds, serverSubagentOnlyNodeIds, type RunningWorkFeed,
} from './runningWorkStore';
import type { BackgroundSubagentLiveness } from './workflowDomain';

/**
 * The window's half of the running-work parity fixture (the backend's half
 * is backend/test/runningWorkParity.test.ts). Per step: the old derivation
 * (nodesWithRunningSubagents over the step's rosters and liveness, with
 * the open workflow runs) must give `old`, and the store, fed the backend's
 * list frame by frame as the feed delivers it, must show `shown` (less the
 * subagent-only conversations the window's copy has seen settle, as
 * useRunningWorkNodeIds drops them). A reconnecting window keeps the list's
 * last word, as it keeps the liveness feed's. Where the two differ the
 * fixture names why.
 */

interface Step {
  window?: 'connected' | 'disconnected' | 'reconnected';
  nodes: Record<string, { roster: Array<Partial<SubagentInfo> & { sessionId: string }>; deleted?: boolean }>;
  liveness: { stale?: boolean; ids: Record<string, string[]> };
  runs?: Array<{ id: string; node: string; status: WorkflowRunDtoV1['status']; proposed?: boolean }>;
  listed: string[];
  shown?: string[];
  windowSettles?: string;
  old?: string[];
  difference?: string;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const WORKSPACE = parity.workspace;
const cases = parity.cases as unknown as Array<{ name: string; steps: Step[] }>;

function chat(nodeId: string, node: Step['nodes'][string]): ChatNodeState {
  const roster = node.roster.map((entry) => ({
    sessionName: '', agentName: '', initialQuery: '', status: 'working', group: '', dependsOn: [], startedAt: 1_000, ...entry,
  }) as SubagentInfo);
  return {
    nodeId, kind: 'chat', chatId: null, projectId: WORKSPACE, followUps: [], status: 'idle',
    ...(node.deleted ? { deletedAt: 1 } : {}),
    messages: [{ id: `${nodeId}-a1`, role: 'assistant', text: '', toolCalls: [], subagents: roster }],
  } as ChatNodeState;
}

function openRunIds(runs: Step['runs']): string[] {
  return (runs ?? [])
    .filter((run) => isWorkflowRunActive({
      status: run.status, runtime: run.proposed ? 'michi' : 'claude', ...(run.proposed ? { multiModel: { phase: 'proposed' } as never } : {}),
    }))
    .map((run) => run.node);
}

/** The old derivation: running background subagents by roster and liveness, and open runs. */
function oldDerivation(step: Step, staleSince: number): string[] {
  const nodes = Object.fromEntries(Object.entries(step.nodes).map(([nodeId, node]) => [nodeId, chat(nodeId, node)]));
  const liveness: BackgroundSubagentLiveness = (_workspaceId, nodeId) => {
    const ids = new Set(step.liveness.ids[nodeId] ?? []);
    return step.liveness.stale ? { ids, staleSince } : ids;
  };
  return [...new Set([...nodesWithRunningSubagents(nodes, liveness), ...openRunIds(step.runs)])].sort();
}

/**
 * A backend's frames for one connection, as its index sends them. A
 * conversation with an open run is listed for it, else for its subagents.
 */
function backendFeed() {
  let feed: RunningWorkFeed | null = null;
  let seq = 0;
  let listed = new Map<string, RunningWorkEntryV1>();
  const send = (frame: DistributiveOmit<RunningWorkFrameV1, 'protocol' | 'epoch'>) =>
    feed!.frame(RUNNING_WORK_EVENT, JSON.stringify({ protocol: 'v1', epoch: 'e1', ...frame }));
  const entry = (nodeId: string, runs: readonly string[]): RunningWorkEntryV1 => (runs.includes(nodeId)
    ? { nodeId, workspaceId: WORKSPACE, subagents: 0, workflows: 1 }
    : { nodeId, workspaceId: WORKSPACE, subagents: 1, workflows: 0 });
  return {
    /** A feed attempt opens: the snapshot is its first frame. */
    open(nodeIds: string[], runs: readonly string[]) {
      feed = openRunningWorkFeed('local');
      listed = new Map(nodeIds.map((nodeId) => [nodeId, entry(nodeId, runs)]));
      send({ seq, type: 'snapshot', entries: [...listed.values()] });
      // The feed's other frames follow.
      feed.frame('session_state', '{}');
    },
    /** The backend's list changed: one frame per conversation that joined, changed or left. */
    change(nodeIds: string[], runs: readonly string[]) {
      const next = new Set(nodeIds);
      for (const nodeId of next) {
        const value = entry(nodeId, runs);
        if (JSON.stringify(listed.get(nodeId)) === JSON.stringify(value)) continue;
        listed.set(nodeId, value);
        send({ seq: ++seq, type: 'upsert', entry: value });
      }
      for (const nodeId of [...listed.keys()]) {
        if (next.has(nodeId)) continue;
        listed.delete(nodeId);
        send({ seq: ++seq, type: 'remove', nodeId });
      }
    },
    /** The feed drops; the window reconnects later. */
    lose() { feed!.close(false); },
  };
}

beforeEach(() => {
  resetRunningWorkStore();
  resetPendingSightingsForTest();
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
});
afterEach(() => {
  vi.useRealTimers();
  resetPendingSightingsForTest();
  resetRunningWorkStore();
});

describe('running-work parity fixture, window', () => {
  for (const { name, steps } of cases) {
    it(name, () => {
      const backend = backendFeed();
      let connected = false;
      steps.forEach((step, at) => {
        const label = `step ${at + 1}`;
        vi.advanceTimersByTime(1_000);
        // A feed that went down lost its liveness at the start of this step: after any agent seen before.
        const old = oldDerivation(step, Date.now());
        expect(old, `${label}: old derivation`).toEqual([...(step.old ?? step.shown ?? step.listed)].sort());

        const runs = openRunIds(step.runs);
        if (step.window === 'disconnected') {
          if (connected) backend.lose();
          connected = false;
        } else if (!connected || step.window === 'reconnected') {
          backend.open(step.listed, runs);
          connected = true;
        } else {
          backend.change(step.listed, runs);
        }
        // As useRunningWorkNodeIds: the list, less what the window's copy has seen settle, with its open runs.
        const server = serverRunningWorkNodeIds();
        const settled = new Set([...serverSubagentOnlyNodeIds()]
          .filter((nodeId) => step.nodes[nodeId] && backgroundSubagentsSettled(chat(nodeId, step.nodes[nodeId]))));
        const shown = server ? [...serverWithOpenWorkflows(server, settled, new Set(runs))].sort() : ['<no list>'];
        expect(shown, `${label}: shown`).toEqual([...(step.shown ?? step.listed)].sort());
        if (step.difference) expect(old, `${label}: the named difference`).not.toEqual(shown);
        else expect(old, `${label}: parity`).toEqual(shown);
      });
    });
  }
});
