import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  GRAPH_LIMITS,
  isWorkflowRunActive,
  isWorkflowRunAwaitingStart,
  parseMultiModelGraphField,
  parseWorkflowRunDto,
  trimGraphView,
  type MultiModelGraphView,
} from '../src/index';

function fullView(): MultiModelGraphView {
  return {
    version: 2,
    phase: 'running',
    pauseReason: 'budget',
    pauseRequested: true,
    title: 'Review the payments retry design',
    taskPreview: 'Claude drafts, Codex and Kiro review, Claude revises',
    planRevision: 2,
    presetRef: { name: 'review-loop', revision: 1 },
    callerNodeId: 'n-caller',
    callerMessageId: 'm-assistant',
    autonomyChoices: ['ask', 'approve'],
    autonomy: 'ask',
    budget: { limitTokens: 1_500_000, usedTokens: 412_000, unknownSteps: ['review-c'] },
    lanes: [
      {
        key: 'author', label: 'Author', runtimeId: 'claude', providerId: null, modelId: 'opus', effort: 'high',
        runtimeLabel: 'Claude', modelLabel: 'Opus', context: 'fork', access: 'write',
        childNodeId: 'n-author', previousChildNodeIds: ['n-old'],
      },
      {
        key: 'reviewer-c', label: 'Reviewer C', runtimeId: 'kiro', providerId: null, modelId: null, effort: null,
        runtimeLabel: 'Kiro', modelLabel: 'Default model', context: 'fresh', access: 'read-only', childNodeId: null,
      },
    ],
    steps: [
      {
        id: 'draft', lane: 'author', label: 'Draft', status: 'completed', wave: 1, access: 'write', context: 'fork',
        inputs: [], minInputs: 0, promptPreview: 'Write the design.', attempt: 1, turnId: 'mm-1-w-author-g0-draft-a1',
        startedAt: 10, endedAt: 20, segments: [{ k: 'queued', from: 5, to: 10 }, { k: 'active', from: 10, to: 20 }],
      },
      {
        id: 'review-c', lane: 'reviewer-c', status: 'waiting', wave: 2, needsYouRank: 1, access: 'read-only', context: 'fresh',
        inputs: ['draft'], minInputs: 1, promptPreview: 'Review it.', attempt: 2, startedAt: 21,
        errorKind: 'rate_limit', error: 'Rate limited', notice: 'Approval timed out', skippedByUser: true,
        segments: [{ k: 'approval', from: 30 }],
      },
      {
        id: 'revise', lane: 'author', status: 'pending', wave: 3, access: 'write', context: 'fork',
        inputs: ['review-c', 'draft'], minInputs: 1, quorumWaitMin: 10, promptPreview: 'Revise.', segments: [],
      },
    ],
    finish: { kind: 'deliver', step: 'revise', status: 'pending', attempt: 1, turnId: 'mm-1-fin-a1', startedAt: 40, endedAt: 50, error: 'x' },
    startedAt: 5,
    lastMessageId: 'self-n-caller-mm-1-fin-a1',
    settling: true,
    presetDraft: {
      revision: 2, status: 'proposed', name: 'review-loop', title: 'Review loop', whenToUse: 'A change needs reviews',
      args: [{ name: 'task', hint: 'the change', required: true }],
      slots: [{ key: 'author', label: 'Author', runtimeId: 'claude', runtimeLabel: 'Claude', modelLabel: 'Opus' }],
      overwrites: 1,
      answered: [{ revision: 1, status: 'saved', name: 'review-loop', title: 'Review loop', presetRevision: 1 }],
    },
  };
}

describe('parseMultiModelGraphField', () => {
  test('round-trips a full view', () => {
    const view = fullView();
    assert.deepEqual(parseMultiModelGraphField(JSON.parse(JSON.stringify(view))), view);
  });

  test('clamps text to its limits and drops what it does not whitelist', () => {
    const long = 'x'.repeat(10_000);
    const raw = fullView() as unknown as Record<string, any>;
    Object.assign(raw, { title: long, taskPreview: long, extra: 'dropped', autonomy: 'root', phase: 'paused' });
    Object.assign(raw.lanes[0], { label: long, context: 'both', access: 'admin' });
    Object.assign(raw.steps[1], { promptPreview: long, error: long, notice: long, status: 'exploded', errorKind: 'meteor', blockedBy: {} });
    raw.steps[1].segments = [{ k: 'nap', from: 1 }, { k: 'active', from: 'x' }, ...Array.from({ length: 50 }, (_, i) => ({ k: 'active', from: i }))];
    raw.autonomyChoices = ['ask', 'ask', 'sudo', 'yolo'];
    const view = parseMultiModelGraphField(raw) as MultiModelGraphView;
    assert.equal(view.title.length, GRAPH_LIMITS.title);
    assert.equal(view.taskPreview.length, GRAPH_LIMITS.taskPreview);
    assert.equal(view.lanes[0].label.length, GRAPH_LIMITS.label);
    assert.equal(view.steps[1].promptPreview.length, GRAPH_LIMITS.promptPreview);
    assert.equal(view.steps[1].error!.length, GRAPH_LIMITS.error);
    assert.equal(view.steps[1].notice!.length, GRAPH_LIMITS.notice);
    assert.equal(view.phase, 'paused');
    assert.equal('extra' in view, false);
    assert.equal(view.autonomy, undefined);
    assert.deepEqual(view.autonomyChoices, ['ask', 'yolo']);
    assert.equal(view.lanes[0].context, 'fresh');
    assert.equal(view.lanes[0].access, 'read-only');
    assert.equal(view.steps[1].status, 'pending');
    assert.equal(view.steps[1].errorKind, undefined);
    assert.equal('blockedBy' in view.steps[1], false);
    assert.equal(view.steps[1].segments.length, GRAPH_LIMITS.segments);
    assert.deepEqual(view.steps[1].segments[GRAPH_LIMITS.segments - 1], { k: 'active', from: 49 });
  });

  test('keeps a preset draft with a name, a revision and a known status, and its slots with a key and a runtime', () => {
    const raw = fullView() as unknown as Record<string, any>;
    raw.presetDraft.slots.push({ key: 'Bad Key', runtimeId: 'codex' }, { key: 'reviewers', label: 'Reviewers' });
    raw.presetDraft.args.push({ hint: 'no name' });
    raw.presetDraft.answered.push({ revision: 2, status: 'proposed', name: 'review-loop' }, { revision: 0, status: 'discarded', name: 'x' }, { revision: 2, status: 'saved' });
    assert.deepEqual((parseMultiModelGraphField(raw) as MultiModelGraphView).presetDraft, fullView().presetDraft);
    for (const patch of [{ status: 'pending' }, { revision: 0 }, { name: '' }]) {
      const broken = { ...fullView(), presetDraft: { ...fullView().presetDraft, ...patch } };
      assert.equal((parseMultiModelGraphField(broken) as MultiModelGraphView).presetDraft, undefined, JSON.stringify(patch));
    }
  });

  test('keeps lanes and steps with valid ids, steps on a kept lane, within the caps', () => {
    const raw = fullView() as unknown as Record<string, any>;
    const lane = raw.lanes[1];
    const step = raw.steps[1];
    raw.lanes = [{ ...lane, key: 'lane' }, { ...lane, key: 'lane-b' }, { ...lane, key: 'Upper' }, { ...lane, runtimeId: '' },
      ...Array.from({ length: 8 }, (_, i) => ({ ...lane, key: `r${i}` })), { ...lane, key: 'r0' }];
    raw.steps = [{ ...step, id: 'finish', lane: 'r0' }, { ...step, id: 's', lane: 'r7' }, { ...step, id: 'ok', lane: 'r0', inputs: ['finish', 'a', 'a', 3] },
      ...Array.from({ length: 14 }, (_, i) => ({ ...step, id: `s${i}`, lane: 'r1' })), { ...step, id: 'ok', lane: 'r2' }];
    const view = parseMultiModelGraphField(raw) as MultiModelGraphView;
    assert.deepEqual(view.lanes.map((item) => item.key), ['r0', 'r1', 'r2', 'r3', 'r4', 'r5']);
    assert.equal(view.steps.length, GRAPH_LIMITS.steps);
    assert.deepEqual(view.steps[0], { ...step, id: 'ok', lane: 'r0', inputs: ['a'] });
    assert.ok(view.steps.every((item) => item.lane === 'r0' || item.lane === 'r1'));
  });

  test('fills defaults for a minimal view', () => {
    const view = parseMultiModelGraphField({
      version: 2, phase: 'proposed', callerNodeId: 'n',
      lanes: [{ key: 'a', runtimeId: 'codex' }],
      steps: [{ id: 's1', lane: 'a', inputs: ['s0'], minInputs: 5, quorumWaitMin: 10 }],
    });
    assert.deepEqual(view, {
      version: 2, phase: 'proposed', title: 'Workflow', taskPreview: '', planRevision: 1, callerNodeId: 'n', callerMessageId: null,
      autonomyChoices: [], budget: { limitTokens: null, usedTokens: 0 },
      lanes: [{ key: 'a', label: 'a', runtimeId: 'codex', providerId: null, modelId: null, effort: null, runtimeLabel: 'codex',
        modelLabel: 'Default model', context: 'fresh', access: 'read-only', childNodeId: null }],
      steps: [{ id: 's1', lane: 'a', status: 'pending', wave: 1, access: 'read-only', context: 'fresh', inputs: ['s0'], minInputs: 1,
        promptPreview: '', segments: [] }],
      finish: { kind: 'synthesize', status: 'pending' },
    });
  });

  test('rejects an unknown phase, a missing callerNodeId, non-array lanes or steps, and versions below 2', () => {
    const raw = fullView() as unknown as Record<string, unknown>;
    for (const bad of [{ phase: 'dreaming' }, { callerNodeId: undefined }, { lanes: {} }, { steps: 'x' }, { version: 1 }, { version: '2' }, { version: 2.5 }]) {
      assert.equal(parseMultiModelGraphField({ ...raw, ...bad }), null, JSON.stringify(bad));
    }
    assert.equal(parseMultiModelGraphField(null), null);
    assert.equal(parseMultiModelGraphField([raw]), null);
  });
});

describe('the stub for a newer version', () => {
  test('keeps the version, phase and title of a higher version and nothing else', () => {
    assert.deepEqual(parseMultiModelGraphField({ ...fullView(), version: 3, phase: 'proposed', lanes: 'new shape' }), {
      version: 3, phase: 'proposed', title: 'Review the payments retry design', unsupported: true,
    });
  });

  test('clamps the phase and title, and defaults them', () => {
    const stub = parseMultiModelGraphField({ version: 7, phase: 'p'.repeat(100), title: 't'.repeat(500) });
    assert.deepEqual(stub && { ...stub, phase: stub.phase.length, title: stub.title.length }, { version: 7, phase: 40, title: GRAPH_LIMITS.title, unsupported: true });
    assert.deepEqual(parseMultiModelGraphField({ version: 4 }), { version: 4, phase: '', title: 'Workflow', unsupported: true });
  });
});

describe('trimGraphView', () => {
  const long = 'y'.repeat(2_000);
  const longView = (): MultiModelGraphView => {
    const view = fullView();
    Object.assign(view.steps[1], { promptPreview: long, error: long, notice: long });
    view.finish.error = long;
    return view;
  };

  for (const max of [1_000, 200, 60]) {
    test(`clamps text fields to ${max}, never labels, ids or segments`, () => {
      const source = longView();
      const view = trimGraphView(source, max);
      const step = view.steps[1];
      for (const key of ['promptPreview', 'error', 'notice'] as const) assert.equal(step[key]!.length, max, key);
      assert.equal(view.finish.error!.length, max);
      assert.equal(view.lanes[1].label, 'Reviewer C');
      assert.equal(view.title, source.title);
      assert.deepEqual(step.segments, source.steps[1].segments);
      assert.equal(view.steps[0].turnId, 'mm-1-w-author-g0-draft-a1');
    });
  }

  test('at 0, prompt previews become empty and the optional text is dropped', () => {
    const source = longView();
    const view = trimGraphView(source, 0);
    assert.ok(view.steps.every((step) => step.promptPreview === ''));
    for (const key of ['error', 'notice'] as const) assert.equal(key in view.steps[1], false, key);
    assert.equal('error' in view.finish, false);
    assert.equal(source.steps[1].promptPreview, long);
  });
});

describe('a workflow run with a plan view', () => {
  function run(patch: Record<string, unknown>) {
    return parseWorkflowRunDto(JSON.parse(JSON.stringify({
      version: 1, id: 'wfr_1', runtime: 'michi', nativeId: 'mm_1', workspaceId: 'ws-1', nodeId: 'n-caller', parentToolCallId: null,
      name: 'Review', status: 'paused', nodes: [], log: [], actions: [], startedAt: 1, updatedAt: 1, revision: 1, ...patch,
    })))!;
  }
  const stub = (phase: string, status = 'running') => run({ status, multiModelGraph: { version: 3, phase, title: 'Next' } });

  test('carries the view on a michi run only, and never beside a v1 view', () => {
    assert.deepEqual(run({ multiModelGraph: fullView() }).multiModelGraph, fullView());
    assert.equal(run({ runtime: 'claude', multiModelGraph: fullView() }).multiModelGraph, undefined);
    const both = run({ multiModel: { version: 1, phase: 'running', callerNodeId: 'n-caller', threads: [] }, multiModelGraph: fullView() });
    assert.deepEqual([both.multiModel?.version, both.multiModelGraph], [1, undefined]);
  });

  test('a proposed plan awaits Start, a stub of a newer version too', () => {
    const proposed = run({ multiModelGraph: { ...fullView(), phase: 'proposed' } });
    assert.deepEqual([isWorkflowRunAwaitingStart(proposed), isWorkflowRunActive(proposed)], [true, false]);
    const newer = stub('proposed', 'paused');
    assert.deepEqual(newer.multiModelGraph, { version: 3, phase: 'proposed', title: 'Next', unsupported: true });
    assert.deepEqual([isWorkflowRunAwaitingStart(newer), isWorkflowRunActive(newer)], [true, false]);
    const running = run({ status: 'running', multiModelGraph: fullView() });
    assert.deepEqual([isWorkflowRunAwaitingStart(running), isWorkflowRunActive(running)], [false, true]);
  });

  test('a stub is active only while open and in a phase this build knows runs work', () => {
    assert.deepEqual([stub('running'), stub('paused', 'paused'), stub('reviewing'), stub('running', 'completed')].map(isWorkflowRunActive),
      [true, true, false, false]);
  });
});
