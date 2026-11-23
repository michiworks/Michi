import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isPresetName, parsePresetDraftResult, validatePresetBody } from '../src/index';

function body(): Record<string, unknown> {
  return {
    name: ' review-loop ',
    title: 'Review loop',
    whenToUse: 'A change needs a draft, reviews from other models and a revision',
    args: [{ name: 'task', hint: 'the change to review', required: true }, { name: 'pr', hint: '', required: false }],
    slots: [
      { key: 'author', label: 'Author', default: { runtime: 'claude', model: 'opus', effort: 'high' } },
      { key: 'reviewers', label: 'Reviewers', default: { runtime: 'codex' } },
    ],
    plan: {
      title: '',
      lanes: [
        { key: 'author', label: 'Author', runtime: 'slot:author', context: 'fork', access: 'write' },
        { key: 'ra', label: 'Reviewer A', runtime: 'slot:reviewers', context: 'fresh', access: 'read-only' },
        { key: 'rb', label: 'Reviewer B', runtime: 'kiro', context: 'fresh', access: 'read-only' },
      ],
      steps: [{ id: 'draft', lane: 'author', prompt: 'Draft {task}', inputs: [], minInputs: 0, quorumWaitMin: 0, timeoutMin: 20 }],
      finish: { kind: 'deliver', step: 'draft' },
      limits: {},
    },
  };
}

describe('workflow presets', () => {
  test('names: 2-32 lowercase letters, digits and "-", starting with a letter, none of Michi\'s own commands', () => {
    for (const name of ['ab', 'review-loop', 'r2-d2', `a${'b'.repeat(31)}`]) assert.equal(isPresetName(name), true, name);
    for (const name of ['', 'a', 'Review', '2nd', '-x', 'a_b', 'a:b', `a${'b'.repeat(32)}`, 'compare', 'compact', 'fan-out', 'branch', 'btw']) {
      assert.equal(isPresetName(name), false, name);
    }
  });

  test('a valid preset reads back with its strings trimmed and its plan as written', () => {
    const result = validatePresetBody(body());
    assert.ok(result.ok);
    assert.equal(result.preset.name, 'review-loop');
    assert.deepEqual(result.preset.slots[0].default, { runtime: 'claude', model: 'opus', effort: 'high' });
    assert.deepEqual(result.preset.plan, body().plan);
  });

  test('names every field that is wrong, with how to fix it', () => {
    const broken = body();
    broken.name = 'compare';
    broken.title = '';
    broken.args = [{ name: 'pr', hint: 'x', required: true }, { name: 'pr', hint: 'y', required: 'yes' }];
    broken.slots = [
      { key: 'author', label: 'Author', default: { runtime: 'slot:reviewers' } },
      { key: 'spare', label: 'Spare', default: { runtime: 'kiro' } },
    ];
    (broken.plan as { steps: unknown[] }).steps.push({ id: 'review', lane: 'ra' });
    const result = validatePresetBody(broken);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.deepEqual(result.problems.map((problem) => problem.path), [
      'name', 'title', 'args[1].name', 'args[1].required', 'args', 'slots[0].default.runtime',
      'plan.lanes[1].runtime', 'slots[1]', 'plan.steps[1].prompt',
    ]);
    assert.match(result.problems[0].message, /\/compare is one of Michi's own commands/);
    assert.match(result.problems[4].fix, /Add the argument "task"/);
    assert.ok(result.problems.every((problem) => problem.fix.length > 0));
    assert.deepEqual(validatePresetBody({ ...body(), plan: { lanes: [] } }).ok, false);
  });

  test('a draft\'s propose result names its run and the draft\'s revision', () => {
    const result = { status: 'preset_proposed', runId: 'wfr_1', draftRevision: 2, overwrites: { name: 'review-loop', revision: 1 }, next: 'End your turn.' };
    assert.deepEqual(parsePresetDraftResult(result), { status: 'preset_proposed', runId: 'wfr_1', draftRevision: 2 });
    for (const patch of [{ status: 'proposed' }, { runId: 'mm_1' }, { draftRevision: 0 }, { draftRevision: '2' }]) {
      assert.equal(parsePresetDraftResult({ ...result, ...patch }), null, JSON.stringify(patch));
    }
  });
});
