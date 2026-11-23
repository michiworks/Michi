import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  boundWorkflowRun,
  GRAPH_LIMITS,
  isWorkflowRunActive,
  isWorkflowRunAwaitingStart,
  parseWorkflowRunDto,
  summarizeWorkflowRun,
  WORKFLOW_LIMITS,
  type MultiModelGraphView,
  type MultiModelRunView,
  type WorkflowNodeDto,
  type WorkflowRunDtoV1,
} from '../src/index';

function view(phase: MultiModelRunView['phase'], promptPreview = 'Compare the caches.'): MultiModelRunView {
  return {
    version: 1, phase, title: 'Caches', askPreview: 'Ask Codex too', callerNodeId: 'n-caller', callerMessageId: 'm-1',
    callerRuntimeId: 'claude', callerRuntimeLabel: 'Claude Code', callerModelLabel: 'Opus', permissionMode: 'ask', reviewRounds: 1,
    threads: [{
      key: 't1', runtimeId: 'codex', providerId: null, modelId: 'gpt', reasoning: null, runtimeLabel: 'Codex', modelLabel: 'GPT',
      context: 'fork', promptPreview, childNodeId: null, steps: [],
    }],
    synthesis: { status: 'pending' },
  };
}

function run(overrides: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_1', runtime: 'michi', nativeId: 'mm_1', workspaceId: 'ws-1', nodeId: 'n-caller', parentToolCallId: null,
    name: 'Caches', status: 'paused', nodes: [], log: [], actions: [], startedAt: 1, updatedAt: 1, revision: 1,
    multiModel: view('proposed'), ...overrides,
  };
}

describe('michi workflow runs', () => {
  test('parseWorkflowRunDto accepts runtime michi with its view', () => {
    const parsed = parseWorkflowRunDto(JSON.parse(JSON.stringify(run())));
    assert.equal(parsed?.runtime, 'michi');
    assert.deepEqual(parsed?.multiModel, view('proposed'));
  });

  test('a michi run without a valid view still parses, without multiModel', () => {
    const missing = parseWorkflowRunDto({ ...run(), multiModel: undefined });
    assert.equal(missing?.runtime, 'michi');
    assert.equal(missing && 'multiModel' in missing, false);
    const invalid = parseWorkflowRunDto({ ...run(), multiModel: { version: 2 } });
    assert.equal(invalid && 'multiModel' in invalid, false);
  });

  test('a view on another runtime is dropped', () => {
    const parsed = parseWorkflowRunDto({ ...run(), runtime: 'claude' });
    assert.equal(parsed?.runtime, 'claude');
    assert.equal(parsed && 'multiModel' in parsed, false);
  });

  test('boundWorkflowRun trims the view under budget and keeps its skeleton', () => {
    const big = run({ multiModel: view('running', 'p'.repeat(200_000)) });
    const bounded = boundWorkflowRun(big, 20_000);
    assert.ok(JSON.stringify(bounded).length <= 20_000);
    assert.equal(bounded.multiModel?.threads[0].key, 't1');
    assert.equal(bounded.multiModel?.threads[0].modelLabel, 'GPT');
    assert.ok(bounded.multiModel!.threads[0].promptPreview.length < 4_000);
    const small = run();
    assert.equal(boundWorkflowRun(small), small, 'a small run is returned as is');
  });

  test('a proposed plan is open but awaiting Start, so it is not active', () => {
    const proposed = run();
    assert.equal(isWorkflowRunAwaitingStart(proposed), true);
    assert.equal(isWorkflowRunActive(proposed), false);
    const running = run({ status: 'running', multiModel: view('running') });
    assert.equal(isWorkflowRunAwaitingStart(running), false);
    assert.equal(isWorkflowRunActive(running), true);
    assert.equal(isWorkflowRunActive(run({ status: 'completed', multiModel: view('completed') })), false);
    const claude = run({ runtime: 'claude', status: 'paused', multiModel: undefined });
    assert.equal(isWorkflowRunAwaitingStart(claude), false);
    assert.equal(isWorkflowRunActive(claude), true, 'a paused Claude workflow is still active work');
  });
});

describe('workflow plan runs', () => {
  const stepNode = (): WorkflowNodeDto => ({
    id: 'review', parentId: 'lane:reviewer', kind: 'agent', title: 'Reviewer', status: 'running',
    stepId: 'review', lane: 'reviewer', wave: 2, needsYouRank: 1, errorKind: 'rate_limit',
    blockedBy: { kind: 'stalled', text: 'has had no output for 6 min', refs: [], root: 'Reviewer has had no output for 6 min' },
    activeMs: 60_000, waitingMs: 5_000, waitingSince: 12, queuedAt: 10, stalledSince: 20, lastEventAt: 15, attemptsCount: 2,
    inputs: [
      { stepId: 'draft', chars: 6_210, truncated: true, status: 'used' },
      { stepId: 'review-c', chars: 0, truncated: false, status: 'missing', reason: 'skipped by the user' },
    ],
  });
  const planRun = (nodes: unknown[]) => ({ ...run({ status: 'running', multiModel: undefined }), nodes });

  test('parseWorkflowRunDto keeps a plan step\'s fields', () => {
    assert.deepEqual(parseWorkflowRunDto(JSON.parse(JSON.stringify(planRun([stepNode()]))))?.nodes, [stepNode()]);
  });

  test('parseWorkflowRunDto drops the plan step fields it cannot trust and clamps their text', () => {
    const long = 'x'.repeat(1_000);
    const [unusable, clamped] = parseWorkflowRunDto(planRun([
      { ...stepNode(), stepId: 'Not An Id', lane: 'lane-x', wave: 'two', errorKind: 'meteor', blockedBy: { kind: 'boredom', text: 'x', refs: [] }, inputs: 'all' },
      {
        ...stepNode(), id: 'b',
        blockedBy: { kind: 'inputs', text: long, refs: ['draft', 3, '', 'r'.repeat(WORKFLOW_LIMITS.title + 1)], root: long, needsYou: true, completed: 1 },
        inputs: [
          { stepId: 'finish', chars: 1, status: 'used' }, { stepId: 'draft', chars: 'many', status: 'used' }, { stepId: 'draft', chars: 1, status: 'eaten' },
          ...Array.from({ length: 14 }, (_, i) => ({ stepId: `s${i}`, chars: i, truncated: 'yes', status: 'late', reason: long })),
        ],
      },
    ]))!.nodes;
    for (const key of ['stepId', 'lane', 'wave', 'errorKind', 'blockedBy', 'inputs'] as const) assert.equal(key in unusable, false, key);
    assert.deepEqual(clamped.blockedBy && { ...clamped.blockedBy, text: clamped.blockedBy.text.length, root: clamped.blockedBy.root?.length },
      { kind: 'inputs', text: GRAPH_LIMITS.blockedText, refs: ['draft'], completed: 1, root: GRAPH_LIMITS.blockedText, needsYou: true });
    assert.equal(clamped.inputs?.length, GRAPH_LIMITS.inputs);
    assert.deepEqual({ ...clamped.inputs![0], reason: clamped.inputs![0].reason?.length }, { stepId: 's0', chars: 0, truncated: false, status: 'late', reason: WORKFLOW_LIMITS.line });
  });

  test('trimming a plan run trims its view and why its steps\' inputs are missing, never its approvals', () => {
    const view: MultiModelGraphView = {
      version: 2, phase: 'running', title: 'Payments retry', taskPreview: '', planRevision: 1, callerNodeId: 'n-caller', callerMessageId: null,
      autonomyChoices: ['ask'], budget: { limitTokens: null, usedTokens: 0 },
      lanes: [{ key: 'reviewer', label: 'Reviewer', runtimeId: 'codex', providerId: null, modelId: null, effort: null, runtimeLabel: 'Codex',
        modelLabel: 'GPT', context: 'fresh', access: 'read-only', childNodeId: 'n-rev' }],
      steps: [{ id: 'review', lane: 'reviewer', status: 'waiting', wave: 2, access: 'read-only', context: 'fresh', inputs: ['draft'], minInputs: 1,
        promptPreview: 'p'.repeat(4_000), error: 'e'.repeat(400), segments: [{ k: 'approval', from: 1 }] }],
      finish: { kind: 'synthesize', status: 'pending' },
    };
    const step = { ...stepNode(), inputs: Array.from({ length: 12 }, (_, i) => ({ stepId: `s${i}`, chars: 0, truncated: false, status: 'missing' as const, reason: 'r'.repeat(400) })) };
    const approval = { id: 'appr-1', nodeId: 'review', title: 'gh pr view 123', detail: 'd'.repeat(4_000), options: [{ optionId: 'allow', name: 'Allow' }], requestedAt: 1 };
    const big = { ...run({ status: 'running', multiModel: undefined, approvals: [approval], nodes: [step] }), multiModelGraph: view } as WorkflowRunDtoV1;
    const graphOf = (trimmed: WorkflowRunDtoV1) => (trimmed as WorkflowRunDtoV1 & { multiModelGraph: MultiModelGraphView }).multiModelGraph;

    const bounded = boundWorkflowRun(big, 9_000);
    assert.ok(JSON.stringify(bounded).length <= 9_000);
    assert.deepEqual(bounded.approvals, [approval]);
    assert.ok(graphOf(bounded).steps[0].promptPreview.length < 4_000);
    assert.deepEqual(graphOf(bounded).steps[0].segments, view.steps[0].segments);
    assert.ok(bounded.nodes[0].inputs!.every((input) => input.reason!.length < 400 && input.status === 'missing'));
    assert.deepEqual(bounded.nodes[0].blockedBy, step.blockedBy);

    const summary = summarizeWorkflowRun(big);
    assert.deepEqual(summary.approvals, [approval]);
    assert.equal('inputs' in summary.nodes[0], false);
    assert.deepEqual([graphOf(summary).steps[0].promptPreview, graphOf(summary).steps[0].status, 'error' in graphOf(summary).steps[0]], ['', 'waiting', false]);
  });
});
