/**
 * The backend half of the running-work parity fixture
 * (fixtures/runningWorkParity/cases.json; the window's half is
 * frontend/src/state/runningWorkParity.test.ts): each step's events go
 * through the real registry, workflow hub and index, wired as server.ts
 * wires them, and the index must list `listed` while the registry's
 * workspace feed says what the window's `liveness` holds.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import type { SubagentEnd, WorkflowRunDtoV1, WorkspaceStructureChangedEvent } from 'michi-shared';
import { BackgroundSubagentRegistry, REMOVAL_GRACE_MS } from '../src/services/backgroundSubagentRegistry';
import { RunningWorkIndex, connectRunningWorkIndex, type NodePlacement } from '../src/services/runningWork/runningWorkIndex';
import { WorkflowRunHub } from '../src/services/workflowRunHub';
import type { WorkflowRunRecord, WorkflowRunStore } from '../src/services/workflowRunsRepository';

type Event =
  | { report: { node: string; source?: string; ids: string[]; running?: string[] } }
  | { end: { node: string; source?: string; ends: Array<{ sessionId: string; outcome: string }> } }
  | { run: { id: string; node: string; status: WorkflowRunDtoV1['status']; proposed?: boolean } }
  | { trash: string }
  | { restore: string }
  | { restart: true };

interface Step {
  window?: 'connected' | 'disconnected' | 'reconnected';
  events: Event[];
  afterGrace?: boolean;
  liveness: { stale?: boolean; ids: Record<string, string[]> };
  listed: string[];
  shown?: string[];
  windowSettles?: string;
  old?: string[];
  difference?: string;
}

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/runningWorkParity/cases.json'), 'utf8')) as {
  workspace: string;
  cases: Array<{ name: string; steps: Step[] }>;
};
const OWNER = 'local-user';
const WORKSPACE = fixture.workspace;
const cases = fixture.cases;

class MemoryRunStore implements WorkflowRunStore {
  private readonly rows = new Map<string, WorkflowRunRecord>();
  upsert(ownerUserId: string, run: WorkflowRunDtoV1): void { this.rows.set(run.id, { ownerUserId, run }); }
  get(ownerUserId: string, id: string): WorkflowRunDtoV1 | null {
    const row = this.rows.get(id);
    return row?.ownerUserId === ownerUserId ? row.run : null;
  }
  list(): WorkflowRunDtoV1[] { return []; }
  listOpen(): WorkflowRunRecord[] { return [...this.rows.values()].filter((row) => row.run.status === 'running' || row.run.status === 'paused'); }
  workspaceOwnedBy(): boolean { return true; }
  workspaceOfNode(): string | null { return WORKSPACE; }
}

/** One backend process: its registry, hub and index, connected as server.ts connects them. */
function backend(store: MemoryRunStore, placements: Map<string, NodePlacement>) {
  const registry = new BackgroundSubagentRegistry({ resolveWorkspace: () => WORKSPACE });
  const hub = new WorkflowRunHub(store);
  const index = new RunningWorkIndex({
    ownerScoped: () => false,
    ownerMatches: () => true,
    resolvePlacement: (nodeId) => placements.get(nodeId) ?? { workspaceId: WORKSPACE, ownerUserId: null, live: true },
  });
  hub.recover();
  hub.settleDeferred(new Set());
  let structureSend: ((event: WorkspaceStructureChangedEvent) => void) | null = null;
  const disconnect = connectRunningWorkIndex(index, {
    registry, hub, structure: { subscribe: (subscriber) => { structureSend = subscriber.send; return () => { structureSend = null; }; } },
  });
  let seq = 0;
  const structure = (op: 'deleted' | 'restored', nodeId: string) => structureSend?.({
    epoch: 'parity', seq: ++seq, changes: [{ entity: 'node', op, workspaceId: WORKSPACE, nodeId }],
  });
  return { registry, hub, index, structure, close: () => { disconnect(); hub.flush(); } };
}

function play(t: TestContext, steps: Step[]): void {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = new MemoryRunStore();
  const placements = new Map<string, NodePlacement>();
  let current = backend(store, placements);
  t.after(() => current.close());
  steps.forEach((step, at) => {
    const label = `step ${at + 1}`;
    for (const event of step.events) {
      if ('report' in event) {
        const { node, source = 'claude:1', ids, running } = event.report;
        current.registry.report({ ownerUserId: OWNER, workspaceId: WORKSPACE, nodeId: node }, source, ids, running);
      } else if ('end' in event) {
        const { node, source = 'claude:1', ends } = event.end;
        current.registry.end({ ownerUserId: OWNER, workspaceId: WORKSPACE, nodeId: node }, source, ends as SubagentEnd[]);
      } else if ('run' in event) {
        const { id, node, status, proposed } = event.run;
        current.hub.update({ ownerUserId: OWNER, workspaceId: WORKSPACE, nodeId: node }, proposed ? 'michi' : 'claude', id, (run) => ({
          ...run, status, ...(proposed ? { multiModel: { phase: 'proposed' } as never } : {}),
        }));
      } else if ('trash' in event || 'restore' in event) {
        const nodeId = 'trash' in event ? event.trash : event.restore;
        placements.set(nodeId, { workspaceId: WORKSPACE, ownerUserId: null, live: 'restore' in event });
        current.structure('trash' in event ? 'deleted' : 'restored', nodeId);
      } else if ('restart' in event) {
        current.close();
        current = backend(store, placements);
      }
    }
    if (step.afterGrace) t.mock.timers.tick(REMOVAL_GRACE_MS);
    assert.deepEqual(current.index.snapshot(OWNER).entries.map((entry) => entry.nodeId).sort(), [...step.listed].sort(), `${label}: listed`);
    // What the window's liveness holds is what this registry's workspace feed says, unless the feed is down.
    if (step.window !== 'disconnected') {
      assert.equal(step.liveness.stale, undefined, `${label}: a connected feed is not stale`);
      assert.deepEqual(current.registry.snapshot(OWNER, WORKSPACE), step.liveness.ids, `${label}: liveness`);
    } else {
      assert.equal(step.liveness.stale, true, `${label}: a reconnecting window holds the feed's last word`);
    }
  });
}

describe('running-work parity fixture, backend', () => {
  test('every step states its window view, and names any difference from the old derivation', () => {
    for (const { name, steps } of cases) {
      for (const [at, step] of steps.entries()) {
        const label = `${name}, step ${at + 1}`;
        const shown = step.shown ?? step.listed;
        if (step.windowSettles) {
          assert.ok(shown.every((id) => step.listed.includes(id)) && shown.length < step.listed.length,
            `${label}: the window only drops listed conversations`);
        } else if (step.window !== 'disconnected') {
          assert.deepEqual(shown, step.listed, `${label}: a connected window shows the list`);
        }
        const old = step.old ?? shown;
        const same = JSON.stringify([...old].sort()) === JSON.stringify([...shown].sort());
        assert.equal(same, !step.difference, `${label}: a difference is named exactly when there is one`);
      }
    }
  });

  for (const { name, steps } of cases) {
    test(name, (t) => play(t, steps));
  }
});
