import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { diffWorkflowRun, stepRecordOf, type PlanV2, type WorkflowRunDtoV1 } from 'michi-shared';
import type { RunStateV2, StepStateV2 } from '../src/services/multiModel/types';
import { graphRunPatch, graphRunView, type GraphRunRecord, type GraphViewInput } from '../src/services/multiModel/graph/graphView';
import { buildStepRecords, type LedgerLive, type StepLiveActivity } from '../src/services/multiModel/graph/stepLedger';

const NOW = 1_000_000_000;
const MIN = 60_000;

/** Author drafts, Reviewer reviews the draft, Author revises with the review. */
function plan(): PlanV2 {
  const step = (id: string, lane: string, inputs: string[] = []) => ({
    id, lane, prompt: `Do ${id}.`, inputs: inputs.map((input) => ({ step: input, select: 'final' as const })),
    minInputs: inputs.length, quorumWaitMin: 10, timeoutMin: 20,
  });
  return {
    version: 2, title: 'Payments retry', task: 'Review the retry design', planRevision: 1, limits: { budgetTokens: 100_000 },
    lanes: [
      { key: 'author', label: 'Author', runtime: 'claude', model: 'opus', context: 'fork', access: 'write' },
      { key: 'reviewer', label: 'Reviewer', runtime: 'codex', context: 'fresh', access: 'read-only' },
    ],
    steps: [step('draft', 'author'), step('review', 'reviewer', ['draft']), step('revise', 'author', ['review'])],
    finish: { kind: 'deliver', step: 'revise' },
  };
}

function stepState(extra: Partial<StepStateV2> = {}): StepStateV2 {
  return { status: 'pending', attempt: 0, attempts: [], activeMs: 0, waitingMs: 0, segments: [], ...extra };
}

function runRecord(phase: RunStateV2['phase'] = 'running', extra: Partial<GraphRunRecord> = {}): GraphRunRecord {
  return {
    id: 'wfr_run', callerNodeId: 'n-caller', callerMessageId: 'm-propose', createdAt: NOW - 30 * MIN, startedAt: NOW - 20 * MIN, endedAt: null,
    plan: plan(),
    state: {
      version: 2, phase,
      autonomy: { mode: 'ask', approveForMe: true, confirmedAt: NOW - 20 * MIN, restore: [] },
      budget: { limitTokens: 100_000, usedTokens: 1_200, extensions: 0, unknownSteps: [] },
      lanes: {
        author: { childNodeId: 'n-author', generation: 0, previousChildNodeIds: [] },
        reviewer: { childNodeId: 'n-rev', generation: 1, previousChildNodeIds: ['n-rev-old'] },
      },
      steps: {
        draft: stepState({
          status: 'completed', turnId: 'mm-1-w-author-g0-draft-a1', attempt: 1, startedAt: NOW - 19 * MIN, endedAt: NOW - 10 * MIN,
          attempts: [{ attempt: 1, turnId: 'mm-1-w-author-g0-draft-a1', outcome: 'completed', tokens: { total: 1_200 } }],
          activeMs: 9 * MIN, excerpt: 'The draft.', tokens: { total: 1_200 },
          segments: [{ k: 'active', from: NOW - 19 * MIN, to: NOW - 10 * MIN }],
        }),
        review: stepState({
          status: 'running', turnId: 'mm-1-w-reviewer-g1-review-a1', attempt: 1, queuedAt: NOW - 10 * MIN, startedAt: NOW - 9 * MIN,
          activeSince: NOW - 9 * MIN, inputsReceived: [{ stepId: 'draft', chars: 10, truncated: false, status: 'used' }],
          segments: [{ k: 'active', from: NOW - 9 * MIN }],
        }),
        revise: stepState(),
      },
      finish: { status: 'pending', attempt: 0 },
    },
    ...extra,
  };
}

const reading: StepLiveActivity = {
  now: 'Running Read a.ts', excerpt: 'So far the retry', currentTool: 'Read a.ts', toolCount: 3, lastEventAt: NOW - 10_000, usage: { total: 300 },
};

function liveOf(activity: StepLiveActivity): LedgerLive {
  return {
    activity: (stepId) => (stepId === 'review' ? activity : undefined),
    holdsSession: () => false,
    approvalTitle: () => undefined,
    admission: { run: { used: 1, limit: 4 }, runtime: () => ({ used: 1, limit: 2 }), heldBy: () => null },
    turnsUsed: 2,
    labels: (lane) => ({ runtimeLabel: lane.runtime === 'claude' ? 'Claude' : 'Codex', modelLabel: lane.model ?? 'Default model' }),
  };
}

function inputOf(record = runRecord(), activity = reading): GraphViewInput {
  return { record, live: liveOf(activity), hubRun: null, autonomyChoices: ['ask', 'approve'], settling: false, now: NOW };
}

describe('graphRunView', () => {
  test('puts a container per lane, a leaf per step under it and the finish, and what changes while a step runs on its leaf', () => {
    const input = inputOf();
    const { view, nodes } = graphRunView(input);
    assert.deepEqual(nodes.map((node) => [node.id, node.kind, node.parentId, node.status, node.title]), [
      ['lane:author', 'group', undefined, 'running', 'Author'],
      ['lane:reviewer', 'group', undefined, 'running', 'Reviewer'],
      ['draft', 'agent', 'lane:author', 'completed', 'draft'],
      ['review', 'agent', 'lane:reviewer', 'running', 'Reviewer'],
      ['revise', 'agent', 'lane:author', 'queued', 'revise'],
      ['finish', 'agent', undefined, 'queued', 'Deliver revise'],
    ]);
    const review = nodes.find((node) => node.id === 'review')!;
    assert.deepEqual(
      [review.stepId, review.lane, review.wave, review.currentTool, review.statusMessage, review.toolCount, review.result, review.lastEventAt],
      ['review', 'reviewer', 2, 'Read a.ts', 'Running Read a.ts', 3, 'So far the retry', NOW - 10_000],
    );
    assert.deepEqual([review.activeMs, review.activeSince, nodes.find((node) => node.id === 'draft')!.activeMs], [undefined, NOW - 9 * MIN, 9 * MIN]);
    assert.deepEqual(view.steps.map((step) => [step.id, step.wave, step.status]), [['draft', 1, 'completed'], ['review', 2, 'running'], ['revise', 3, 'pending']]);
    assert.deepEqual(view.lanes.map((lane) => [lane.childNodeId, lane.previousChildNodeIds]), [['n-author', undefined], ['n-rev', ['n-rev-old']]]);
    assert.equal(view.autonomy, 'approve');

    const grepping = graphRunView(inputOf(runRecord(), { ...reading, now: 'Running Grep retry', currentTool: 'Grep retry', toolCount: 4 }));
    assert.deepEqual(grepping.view, view, 'a tool change leaves the view as it was');
    assert.deepEqual(grepping.nodes.filter((node, index) => JSON.stringify(node) !== JSON.stringify(nodes[index])).map((node) => node.id), ['review']);

    // What the cards read back (stepRecordOf, counting the open stretch to the same time) is the ledger's record.
    for (const record of buildStepRecords(input.record, input.live, null, NOW)) {
      assert.deepEqual(stepRecordOf({ multiModelGraph: view, nodes }, record.stepId, NOW), record, record.stepId);
    }
  });

  test('names the caller message of the finish turn once that turn is past the queue', () => {
    const lastMessageId = (finish: RunStateV2['finish']) => {
      const record = runRecord();
      record.state.finish = finish;
      return graphRunView(inputOf(record)).view.lastMessageId;
    };
    assert.equal(lastMessageId({ status: 'pending', attempt: 0 }), undefined);
    assert.equal(lastMessageId({ status: 'queued', attempt: 1, turnId: 'mm-1-fin-a1', startedAt: NOW }), undefined);
    // ChatHub's id for the caller's self-turn, as multi-model's synthesis message has.
    assert.equal(lastMessageId({ status: 'running', attempt: 1, turnId: 'mm-1-fin-a1', startedAt: NOW }), 'self-n-caller-mm-1-fin-a1');
    assert.equal(lastMessageId({ status: 'completed', attempt: 1, turnId: 'mm-1-fin-a1', startedAt: NOW, endedAt: NOW }), 'self-n-caller-mm-1-fin-a1');
  });

  test('a step that only runs changes no snapshot as time passes', () => {
    const at = (now: number, revision: number): WorkflowRunDtoV1 => ({
      version: 1, id: 'wfr_run', runtime: 'michi', nativeId: 'mm_run', workspaceId: 'ws-a', nodeId: 'n-caller', parentToolCallId: null,
      log: [], actions: ['stop'], updatedAt: NOW, revision, ...graphRunPatch({ ...inputOf(), now }),
    });
    assert.deepEqual(diffWorkflowRun(at(NOW, 1), at(NOW + 2 * MIN, 2)), { id: 'wfr_run', baseRevision: 1, revision: 2 });
  });
});

describe('graphRunPatch', () => {
  test('writes every field the run owns, so a re-attached run loses the interrupted mark recovery gave it', () => {
    const paused = graphRunPatch(inputOf(runRecord('paused')));
    assert.equal('interrupted' in paused, true);
    const recovered = { interrupted: true, status: 'cancelled', endedAt: NOW - MIN } as Partial<WorkflowRunDtoV1>;
    assert.deepEqual({ ...recovered, ...paused }.interrupted, undefined);
    assert.deepEqual([paused.status, paused.endedAt, paused.usage, paused.multiModelGraph.phase], ['paused', undefined, { totalTokens: 1_200 }, 'paused']);

    const ended = graphRunPatch(inputOf(runRecord('interrupted', { endedAt: NOW })));
    assert.deepEqual([ended.status, ended.endedAt], ['cancelled', NOW]);
  });
});
