import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PlanV2 } from 'michi-shared';
import { normalizePlanV2, validatePlanV2, type GraphPlanError, type GraphReadyRuntime } from '../src/services/multiModel/graph/graphPlan';

const READY: GraphReadyRuntime[] = [
  { runtimeId: 'claude', label: 'Claude', enabled: true, workflowLane: true },
  { runtimeId: 'codex', label: 'Codex', enabled: true, workflowLane: true },
  { runtimeId: 'crew', label: 'Kiro Crew', enabled: true, workflowLane: false },
  { runtimeId: 'pi', label: 'Pi', enabled: false, workflowLane: true },
];

/** The review loop: Claude drafts, two Codex reviewers read it, Claude revises and the chat gets the revision. */
function reviewLoop(): Record<string, any> {
  return {
    title: 'Payments retry design',
    task: 'Claude writes the design, Codex reviews it twice, Claude revises it',
    lanes: [
      { key: 'author', label: 'Author', runtime: 'claude', model: 'opus', context: 'fork' },
      { key: 'reviewer-a', label: 'Reviewer A', runtime: 'codex', model: 'gpt-5' },
      { key: 'reviewer-b', label: 'Reviewer B', runtime: 'codex', model: 'gpt-5' },
    ],
    steps: [
      { id: 'draft', lane: 'author', prompt: 'Write the design.' },
      { id: 'review-a', lane: 'reviewer-a', prompt: 'Review it.', inputs: ['draft'] },
      { id: 'review-b', lane: 'reviewer-b', prompt: 'Review it.', inputs: [{ step: 'draft', select: 'final' }] },
      { id: 'revise', lane: 'author', prompt: 'Revise it.', inputs: ['review-a', 'review-b'], minInputs: 1 },
    ],
    finish: { kind: 'deliver', step: 'revise' },
  };
}

function normalized(raw: unknown): PlanV2 {
  const result = normalizePlanV2(raw, READY);
  assert.ok(result.ok, JSON.stringify(!result.ok && result.errors));
  return result.plan;
}

function errorsOf(raw: unknown): GraphPlanError[] {
  const result = normalizePlanV2(raw, READY);
  assert.equal(result.ok, false);
  return result.ok ? [] : result.errors;
}

describe('normalizePlanV2', () => {
  test('fills every default', () => {
    const plan = normalized(reviewLoop());
    assert.deepEqual(plan.lanes.map(({ key, context, access }) => ({ key, context, access })), [
      { key: 'author', context: 'fork', access: 'write' },
      { key: 'reviewer-a', context: 'fresh', access: 'read-only' },
      { key: 'reviewer-b', context: 'fresh', access: 'read-only' },
    ]);
    const [draft, reviewA, reviewB, revise] = plan.steps;
    assert.deepEqual(draft, { id: 'draft', lane: 'author', prompt: 'Write the design.', inputs: [], minInputs: 0, quorumWaitMin: 0, timeoutMin: 20 });
    assert.deepEqual(reviewA.inputs, [{ step: 'draft', select: 'final' }]);
    assert.deepEqual(reviewB.inputs, reviewA.inputs);
    assert.equal(reviewA.minInputs, 1);
    assert.deepEqual([revise.minInputs, revise.quorumWaitMin], [1, 10]);
    assert.deepEqual({ version: plan.version, planRevision: plan.planRevision, limits: plan.limits, finish: plan.finish },
      { version: 2, planRevision: 1, limits: {}, finish: { kind: 'deliver', step: 'revise' } });
  });

  test('a finish left out, or without from, synthesizes every step no other step reads', () => {
    const raw = reviewLoop();
    delete raw.finish;
    raw.steps.push({ id: 'summary', lane: 'reviewer-a', prompt: 'Summarize the reviews.', inputs: ['review-a', 'review-b'] });
    assert.deepEqual(normalized(raw).finish, { kind: 'synthesize', from: ['revise', 'summary'] });
    assert.deepEqual(normalized({ ...raw, finish: { kind: 'synthesize' } }).finish, { kind: 'synthesize', from: ['revise', 'summary'] });
    assert.deepEqual(normalized({ ...raw, finish: { kind: 'synthesize', from: ['draft'] } }).finish, { kind: 'synthesize', from: ['draft'] });
  });

  test('makes missing ids from labels, else from the lane and position, never taking an id the plan gives', () => {
    const plan = normalized({
      task: 'Compare', finish: { kind: 'synthesize' },
      lanes: [{ label: 'Reviewer A', runtime: 'codex' }, { label: '42', runtime: 'claude' }, { key: 'l3', label: 'Reviewer A', runtime: 'claude' }],
      steps: [
        { lane: 'reviewer-a', prompt: 'Look.', label: 'First Look!' },
        { lane: 'reviewer-a', prompt: 'Again.' },
        { id: 'reviewer-a-3', lane: 'l2', prompt: 'Taken id.' },
        { lane: 'reviewer-a', prompt: 'And again.' },
        { lane: 'l3', prompt: 'Same label as the first lane.', label: 'First look' },
      ],
    });
    assert.deepEqual(plan.lanes.map((lane) => lane.key), ['reviewer-a', 'l2', 'l3']);
    assert.deepEqual(plan.steps.map((step) => step.id), ['first-look', 'reviewer-a-2', 'reviewer-a-3', 's4', 'l3-1']);
  });

  test('keeps the budget and drops what it does not know', () => {
    const plan = normalized({ ...reviewLoop(), limits: { budgetTokens: 200_000 }, planRevision: 9, presetRef: { name: 'x', revision: 1 }, extra: true });
    assert.deepEqual(plan.limits, { budgetTokens: 200_000 });
    assert.equal(plan.planRevision, 1);
    assert.equal('presetRef' in plan, false);
    assert.equal('extra' in plan, false);
  });

  test('lets several lanes run the same model', () => {
    const plan = normalized(reviewLoop());
    assert.equal(plan.lanes[1].model, plan.lanes[2].model);
    assert.equal(plan.lanes[1].runtime, plan.lanes[2].runtime);
  });

  test('reports each malformed field with its path and stops before validation', () => {
    const raw = reviewLoop();
    raw.lanes[1] = { ...raw.lanes[1], label: 7, access: 'admin' };
    raw.steps[1] = { ...raw.steps[1], inputs: [{ step: 'draft', select: 'all' }], timeoutMin: 'soon' };
    raw.steps[2].lane = 'nowhere';
    raw.finish = { kind: 'email' };
    const errors = errorsOf(raw);
    assert.deepEqual(errors.map((error) => [error.code, error.path]), [
      ['plan_invalid', 'lanes[1].label'],
      ['plan_invalid', 'lanes[1].access'],
      ['plan_invalid', 'steps[1].inputs[0]'],
      ['plan_invalid', 'steps[1].timeoutMin'],
      ['plan_invalid', 'finish.kind'],
    ]);
    assert.match(errors[1].fix, /"read-only" or "write"/);
    assert.deepEqual(errorsOf(null).map((error) => error.path), ['plan']);
    assert.deepEqual(errorsOf({ task: 'x', lanes: {}, steps: 'none' }).map((error) => error.path), ['lanes', 'steps']);
  });
});

describe('validatePlanV2 fix-it errors', () => {
  const cases: Array<{ name: string; edit: (raw: Record<string, any>) => void; code?: string; path: string; fix: RegExp }> = [
    { name: 'empty task', edit: (raw) => { raw.task = ' '; }, path: 'task', fix: /request/ },
    { name: 'invalid lane key', edit: (raw) => { raw.lanes[1].key = 'Reviewer'; raw.steps[1].lane = 'Reviewer'; }, path: 'lanes[1].key', fix: /lowercase letters/ },
    { name: 'reserved lane key', edit: (raw) => { raw.lanes[1].key = 'lane'; raw.steps[1].lane = 'lane'; }, path: 'lanes[1].key', fix: /not "lane"/ },
    { name: 'reserved lane prefix', edit: (raw) => { raw.lanes[1].key = 'lane-a'; raw.steps[1].lane = 'lane-a'; }, path: 'lanes[1].key', fix: /starting with "lane-"/ },
    { name: 'duplicate lane key', edit: (raw) => { raw.lanes[2].key = 'reviewer-a'; raw.steps[2].lane = 'reviewer-a'; }, path: 'lanes[2].key', fix: /its own key/ },
    { name: 'reserved step id', edit: (raw) => { raw.steps[3].id = 'finish'; raw.finish.step = 'finish'; }, path: 'steps[3].id', fix: /not "finish"/ },
    { name: 'duplicate step id', edit: (raw) => { raw.steps[2].id = 'review-a'; raw.steps[3].inputs = ['review-a']; }, path: 'steps[2].id', fix: /its own id/ },
    { name: 'unknown lane', edit: (raw) => { raw.steps[1].lane = 'reviewer-z'; }, path: 'steps[1].lane', fix: /"author", "reviewer-a", "reviewer-b"/ },
    { name: 'unknown input', edit: (raw) => { raw.steps[3].inputs = ['review-a', 'review-z']; }, path: 'steps[3].inputs[1]', fix: /"draft", "review-a"/ },
    { name: 'duplicate input', edit: (raw) => { raw.steps[3].inputs = ['review-a', 'review-a']; }, path: 'steps[3].inputs[1]', fix: /once/ },
    { name: 'own answer', edit: (raw) => { raw.steps[0].inputs = ['draft']; }, path: 'steps[0].inputs[0]', fix: /Drop this input/ },
    { name: 'later step of its lane', edit: (raw) => { raw.steps[0].inputs = ['revise']; raw.steps[0].minInputs = 1; }, path: 'steps[0].inputs[0]', fix: /Move "revise" before "draft"/ },
    { name: 'minInputs above the inputs', edit: (raw) => { raw.steps[3].minInputs = 3; }, path: 'steps[3].minInputs', fix: /from 1 to 2/ },
    { name: 'minInputs without inputs', edit: (raw) => { raw.steps[0].minInputs = 1; }, path: 'steps[0].minInputs', fix: /without inputs/ },
    { name: 'negative quorum wait', edit: (raw) => { raw.steps[3].quorumWaitMin = -1; }, path: 'steps[3].quorumWaitMin', fix: /0 or more/ },
    { name: 'no timeout', edit: (raw) => { raw.steps[1].timeoutMin = 0; }, path: 'steps[1].timeoutMin', fix: /active time/ },
    { name: 'unknown deliver step', edit: (raw) => { raw.finish.step = 'publish'; }, path: 'finish.step', fix: /"revise"/ },
    { name: 'unknown synthesized step', edit: (raw) => { raw.finish = { kind: 'synthesize', from: ['revise', 'publish'] }; }, path: 'finish.from[1]', fix: /step ids/ },
    { name: 'bad budget', edit: (raw) => { raw.limits = { budgetTokens: 1.5 }; }, path: 'limits.budgetTokens', fix: /whole number/ },
    { name: 'disabled runtime', edit: (raw) => { raw.lanes[1].runtime = 'pi'; }, code: 'lane_runtime_refused', path: 'lanes[1].runtime', fix: /"claude", "codex"/ },
    { name: 'unknown runtime', edit: (raw) => { raw.lanes[1].runtime = 'gemini'; }, code: 'lane_runtime_refused', path: 'lanes[1].runtime', fix: /"claude", "codex"/ },
    { name: 'runtime without workflow lanes', edit: (raw) => { raw.lanes[2].runtime = 'crew'; }, code: 'lane_runtime_refused', path: 'lanes[2].runtime', fix: /"claude", "codex"/ },
  ];

  for (const { name, edit, code = 'plan_invalid', path, fix } of cases) {
    test(name, () => {
      const raw = reviewLoop();
      edit(raw);
      const errors = errorsOf(raw);
      assert.deepEqual(errors.map((error) => [error.code, error.path]), [[code, path]]);
      assert.match(errors[0].fix, fix);
      assert.ok(errors[0].message.length > 0);
    });
  }

  test('a refused runtime says so when no runtime can run a lane', () => {
    const [error] = validatePlanV2(normalized(reviewLoop()), READY.map((runtime) => ({ ...runtime, workflowLane: false })));
    assert.equal(error.code, 'lane_runtime_refused');
    assert.match(error.message, /Claude cannot run a workflow lane/);
    assert.match(error.fix, /multi-model plan/);
  });
});

describe('validatePlanV2 limits and cycles', () => {
  test('allows 6 lanes and 12 steps, refuses 7 and 13', () => {
    const plan = (lanes: number, steps: number): PlanV2 => normalized({
      task: 'Wide',
      lanes: Array.from({ length: lanes }, (_, i) => ({ key: `l${i}`, label: `Lane ${i}`, runtime: 'codex' })),
      steps: Array.from({ length: steps }, (_, i) => ({ id: `s${i}`, lane: `l${i % lanes}`, prompt: 'Go.' })),
    });
    const wide = plan(6, 12);
    wide.lanes.push({ ...wide.lanes[0], key: 'l6' });
    wide.steps.push({ ...wide.steps[0], id: 's12' });
    assert.deepEqual(validatePlanV2(wide, READY).map((error) => error.path), ['lanes', 'steps']);
  });

  test('a plan of more steps than the turns cover says so', () => {
    const plan = normalized(reviewLoop());
    plan.steps = Array.from({ length: 24 }, (_, i) => ({ ...plan.steps[0], id: `s${i}` }));
    plan.finish = { kind: 'synthesize', from: ['s0'] };
    const errors = validatePlanV2(plan, READY);
    assert.deepEqual(errors.map((error) => error.path), ['steps', 'steps']);
    assert.match(errors[1].message, /need 25 turns; a run has 24/);
  });

  test('finds a cycle across lanes, through the order of a lane', () => {
    const raw = reviewLoop();
    // review-a waits for revise, which runs after draft on author and reads review-a.
    raw.steps[1].inputs = ['revise'];
    const errors = errorsOf(raw);
    assert.deepEqual(errors.map((error) => [error.code, error.path]), [['plan_invalid', 'steps[1].inputs[0]']]);
    assert.match(errors[0].message, /"review-a" → "revise" → "review-a"/);
  });

  test('blames a cycle that closes through a lane order on one of its inputs', () => {
    const raw = reviewLoop();
    // draft (author, first) reads review-b; review-b runs after review-a on its lane; review-a reads revise, which follows draft.
    raw.lanes = raw.lanes.slice(0, 2);
    raw.steps = [
      { id: 'draft', lane: 'author', prompt: 'Draft.', inputs: ['review-b'] },
      { id: 'review-a', lane: 'reviewer-a', prompt: 'A.', inputs: ['revise'] },
      { id: 'review-b', lane: 'reviewer-a', prompt: 'B.' },
      { id: 'revise', lane: 'author', prompt: 'Revise.' },
    ];
    const errors = errorsOf(raw);
    assert.equal(errors.length, 1);
    assert.match(errors[0].path, /^steps\[[01]\]\.inputs\[0\]$/);
    assert.match(errors[0].message, /cycle/);
  });
});
