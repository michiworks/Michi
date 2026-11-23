import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseWorkflowRunDto, type WorkflowNodeDto, type WorkflowRunDtoV1 } from '../src/workflowRuns';
import { applyWorkflowRunPatch, diffWorkflowRun, parseWorkflowRunPatch } from '../src/workflowRunPatch';
import type { MultiModelGraphView } from '../src/multiModelGraph';

const run = (patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 => ({
  version: 1, id: 'wfr_1', runtime: 'claude', nativeId: 'wf', workspaceId: 'ws', nodeId: 'n1', parentToolCallId: null,
  name: 'audit', status: 'running', log: [], actions: ['stop'], startedAt: 1, updatedAt: 1, revision: 1,
  nodes: Array.from({ length: 120 }, (_, i) => ({ id: `agent:${i}`, kind: 'agent' as const, title: `slice ${i}`, status: 'running' as const, prompt: 'p'.repeat(2_000), currentTool: 'Read a.ts' })),
  ...patch,
});

test('a change to one step carries that step\'s changed fields only, and rebuilds the run', () => {
  const before = run();
  const after = run({
    revision: 2, updatedAt: 2, usage: { totalTokens: 9 },
    nodes: before.nodes.map((node, i) => (i === 7 ? { ...node, status: 'completed' as const, currentTool: undefined, result: 'done' } : node)),
  });
  const patch = diffWorkflowRun(before, after);
  assert.deepEqual(patch, {
    id: 'wfr_1', baseRevision: 1, revision: 2, set: { updatedAt: 2, usage: { totalTokens: 9 } },
    nodes: [{ id: 'agent:7', set: { status: 'completed', result: 'done' }, unset: ['currentTool'] }],
  });
  assert.ok(JSON.stringify(patch).length < JSON.stringify(after).length / 500);
  // As the wire has it: a field set to undefined is not there.
  assert.deepEqual(applyWorkflowRunPatch(before, parseWorkflowRunPatch(JSON.parse(JSON.stringify(patch)))!), JSON.parse(JSON.stringify(after)));
});

test('new, gone and moved steps come with the order; run fields can go', () => {
  const before = run({ statusDetail: 'Working', nodes: run().nodes.slice(0, 3) });
  const after = run({ revision: 5, nodes: [before.nodes[2], before.nodes[0], { id: 'agent:new', kind: 'agent', title: 'new', status: 'queued' }] });
  const patch = diffWorkflowRun(before, after);
  assert.deepEqual(patch.order, ['agent:2', 'agent:0', 'agent:new']);
  assert.deepEqual(patch.unset, ['statusDetail']);
  assert.deepEqual(applyWorkflowRunPatch(before, patch), after);
});

describe('a workflow plan run', () => {
  // The plan's graph view (multiModelGraph.ts) rides on the run as a field like any other.
  const view = { version: 2, phase: 'running', title: 'Payments retry', steps: [{ id: 'review', lane: 'reviewer', status: 'running', wave: 2, segments: [] }] } as unknown as MultiModelGraphView;
  const step: WorkflowNodeDto = {
    id: 'review', parentId: 'lane:reviewer', kind: 'agent', title: 'Reviewer', status: 'running', stepId: 'review', lane: 'reviewer', wave: 2,
    currentTool: 'Read a.ts', toolCount: 3, activeMs: 60_000, activeSince: 5, lastEventAt: 10,
  };
  const planRun = (nodes: WorkflowNodeDto[], revision = 1): WorkflowRunDtoV1 => ({
    ...run({ runtime: 'michi', revision, nodes: [{ id: 'lane:reviewer', kind: 'group', title: 'Reviewer', status: 'running' }, ...nodes] }),
    multiModelGraph: structuredClone(view),
  } as WorkflowRunDtoV1);

  test('a tool change patches the step\'s node alone and does not resend the view', () => {
    const patch = diffWorkflowRun(planRun([step]), planRun([{ ...step, currentTool: 'Grep retry', toolCount: 4, lastEventAt: 1_510 }], 2));
    assert.deepEqual(patch, {
      id: 'wfr_1', baseRevision: 1, revision: 2,
      nodes: [{ id: 'review', set: { currentTool: 'Grep retry', toolCount: 4, lastEventAt: 1_510 } }],
    });
  });

  test('a step\'s plan fields come and go by patch, and the patched run parses with them', () => {
    const before = planRun([step]);
    const stalled = planRun([{
      ...step, needsYouRank: 1, stalledSince: 310, blockedBy: { kind: 'stalled', text: 'has had no output for 6 min', refs: [], root: 'Reviewer has had no output for 6 min' },
      inputs: [{ stepId: 'draft', chars: 6_210, truncated: true, status: 'used' }],
    }], 2);
    const patch = diffWorkflowRun(before, stalled);
    assert.deepEqual(patch.nodes, [{ id: 'review', set: { needsYouRank: 1, stalledSince: 310, blockedBy: stalled.nodes[1].blockedBy, inputs: stalled.nodes[1].inputs } }]);
    const patched = applyWorkflowRunPatch(before, parseWorkflowRunPatch(JSON.parse(JSON.stringify(patch)))!)!;
    assert.deepEqual(parseWorkflowRunDto(patched)?.nodes, stalled.nodes);
    const moving = planRun([{ ...step, inputs: stalled.nodes[1].inputs }], 3);
    assert.deepEqual(diffWorkflowRun(stalled, moving).nodes, [{ id: 'review', unset: ['needsYouRank', 'stalledSince', 'blockedBy'] }]);
  });
});

test('a patch applies only to the run and revision it was made against', () => {
  const patch = diffWorkflowRun(run(), run({ revision: 2 }));
  assert.equal(applyWorkflowRunPatch(run({ revision: 3 }), patch), null);
  assert.equal(applyWorkflowRunPatch(run({ id: 'wfr_2' }), patch), null);
  assert.equal(parseWorkflowRunPatch({ id: 'wfr_1', baseRevision: 1 }), null);
  assert.equal(parseWorkflowRunPatch({ id: 'wfr_1', baseRevision: 1, revision: 2, nodes: [{ set: {} }] }), null);
});
