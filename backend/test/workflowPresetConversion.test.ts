/**
 * Workflow presets become script workflow templates when workflow plans
 * retire (presetConversion.ts, plan §2.3): each saved preset is written
 * once into the personal directory, a name it already has getting -2, and
 * the template runs from there as the plan did: lanes as branch threads,
 * each step after its inputs with them quoted in, the finish delivering a
 * step's answer or writing one answer from the steps'.
 */
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDb } from '../src/services/db';
import { readWorkflowTemplate, workflowLibraryRoots } from '../src/services/workflows/library';
import { convertWorkflowPresets } from '../src/services/workflows/presetConversion';
import { caller, FakeSteps, makeService, OWNER, runOf, setupDb, until, WORKSPACE, type StepCall } from './helpers/scriptWorkflows';

const REVIEW_LOOP = {
  version: 1, title: 'Review loop', whenToUse: 'A design needs a review by another model',
  args: [{ name: 'task', hint: 'the design', required: true }, { name: 'focus-area', hint: 'what to look at', required: false }],
  slots: [{ key: 'reviewers', label: 'Reviewers', default: { runtime: 'codex', model: 'gpt-a' } }],
  plan: {
    title: '',
    lanes: [
      { key: 'author', label: 'Author', runtime: 'claude', model: 'opus', context: 'fork', access: 'write' },
      { key: 'reviewer', label: 'Reviewer', runtime: 'slot:reviewers', context: 'fresh', access: 'read-only' },
    ],
    steps: [
      { id: 'draft', lane: 'author', label: 'Draft', prompt: 'Draft {task}.', inputs: [], minInputs: 0, quorumWaitMin: 0, timeoutMin: 20 },
      { id: 'review', lane: 'reviewer', prompt: 'Review it, minding {focus-area}.', inputs: [{ step: 'draft', select: 'final' }], minInputs: 1, quorumWaitMin: 0, timeoutMin: 20 },
      { id: 'revise', lane: 'author', label: 'Revise', prompt: 'Revise the draft.', inputs: [{ step: 'review', select: 'final' }], minInputs: 1, quorumWaitMin: 0, timeoutMin: 20 },
    ],
    finish: { kind: 'deliver', step: 'revise' },
    limits: { budgetTokens: 500_000 },
  },
};

const COMPARE = {
  ...REVIEW_LOOP,
  title: 'Two views',
  plan: {
    ...REVIEW_LOOP.plan,
    steps: [
      { id: 'one', lane: 'author', prompt: 'Answer {task}.', inputs: [], minInputs: 0, quorumWaitMin: 0, timeoutMin: 20 },
      { id: 'two', lane: 'reviewer', prompt: 'Answer {task} too.', inputs: [], minInputs: 0, quorumWaitMin: 0, timeoutMin: 20 },
    ],
    finish: { kind: 'synthesize' },
    limits: {},
  },
};

function insertPreset(id: string, workspaceId: string | null, name: string, body: object, revision = 1): void {
  getDb().prepare(`INSERT INTO workflow_presets (id, owner_user_id, workspace_id, name, json, revision, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)`).run(id, OWNER, workspaceId, name, JSON.stringify(body), revision, revision);
}

describe('workflow presets as templates', () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-presets-'));
  const env = { ...process.env, MICHI_CONFIG_DIR: configDir };
  const roots = workflowLibraryRoots(null, OWNER, env);

  before(() => {
    setupDb();
    insertPreset('p-global', null, 'review-loop', REVIEW_LOOP, 3);
    insertPreset('p-workspace', WORKSPACE, 'review-loop', COMPARE);
    insertPreset('p-broken', null, 'broken', { version: 1, title: 'No arguments', whenToUse: 'never', args: [], slots: [], plan: REVIEW_LOOP.plan });
  });

  test('each preset is written once into the personal directory; a taken name gets -2; one that does not read is skipped', () => {
    const first = convertWorkflowPresets(env);
    assert.deepEqual(first.converted, [{ presetId: 'p-global', name: 'review-loop' }, { presetId: 'p-workspace', name: 'review-loop-2' }]);
    assert.deepEqual(first.skipped.map((entry) => entry.presetId), ['p-broken']);
    assert.deepEqual(fs.readdirSync(path.join(configDir, 'workflows')).sort(), ['review-loop-2.js', 'review-loop.js']);
    const template = readWorkflowTemplate(roots, 'personal', 'review-loop')!;
    assert.match(template.script, /^\/\/ Converted from the workflow preset \/review-loop \(version 3\) when workflow plans were retired\./);
    assert.match(readWorkflowTemplate(roots, 'personal', 'review-loop-2')!.script, /\(version 1, of workspace ws-wf\)/);

    fs.rmSync(path.join(configDir, 'workflows', 'review-loop-2.js'));
    assert.deepEqual(convertWorkflowPresets(env), { converted: [], skipped: [] }, 'once: a file the user deleted stays deleted');
    assert.equal(fs.existsSync(path.join(configDir, 'workflows', 'review-loop-2.js')), false);
    assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM workflow_presets').get()!.n, 3, 'the presets stay as they were');
  });

  test('the converted preset runs from the personal directory: lanes as threads, each step after its inputs, the finish delivers', async () => {
    const answer = (call: StepCall) => `${call.label ?? call.role} answer`;
    const steps = new FakeSteps(answer);
    const { service, hub } = makeService(steps, {
      recipes: (_owner, _workspace, name) => {
        const template = readWorkflowTemplate(roots, 'personal', name);
        return template ? { name, source: 'personal', script: template.script, trusted: false } : null;
      },
    });
    try {
      const proposal = await service.runTemplate(caller(), { name: 'review-loop', args: { task: 'the retry design', focus_area: 'idempotency' } });
      assert.equal(proposal.status, 'proposed', 'a converted preset is not trusted by being converted');
      const plan = runOf(hub, proposal.runId).scriptPlan!;
      assert.deepEqual(plan.phases.map((phase) => phase.title), ['Draft', 'review', 'Revise']);
      assert.deepEqual(plan.roles.map((role) => [role.key, role.runtimeId, role.modelId, role.access, role.executor]),
        [['author', 'claude', 'opus', 'write', 'thread'], ['reviewer', 'codex', 'gpt-a', 'read-only', 'thread']]);
      await service.start(OWNER, proposal.runId);
      await until(() => runOf(hub, proposal.runId).status === 'completed', 'the converted preset to end');
      assert.deepEqual(steps.calls.map((call) => [call.kind, call.role, call.label]),
        [['say', 'author', 'Draft'], ['say', 'reviewer', 'review'], ['say', 'author', 'Revise']]);
      assert.equal(steps.calls[0].prompt, 'Draft the retry design.');
      assert.match(steps.calls[1].prompt, /^Review it, minding idempotency\.\n\nWhat the steps before this one answered:\n[\s\S]*Draft answer/);
      assert.match(steps.calls[2].prompt, /review answer/);
      assert.equal(runOf(hub, proposal.runId).result, 'Revise answer');
    } finally {
      await service.close();
    }
  });

  test('a preset that synthesized writes one answer from its steps\' with the chat\'s own model', async () => {
    // The workspace preset's template, which the first test deleted, written again.
    getDb().prepare("DELETE FROM meta WHERE key = 'workflowPresetConverted:p-workspace'").run();
    assert.deepEqual(convertWorkflowPresets(env).converted, [{ presetId: 'p-workspace', name: 'review-loop-2' }]);
    const steps = new FakeSteps((call) => `${call.label ?? call.role} answer`);
    const { service, hub } = makeService(steps, {
      recipes: (_owner, _workspace, name) => {
        const template = readWorkflowTemplate(roots, 'personal', name);
        return template ? { name, source: 'personal', script: template.script, trusted: false } : null;
      },
    });
    try {
      const proposal = await service.runTemplate(caller(), { name: 'review-loop-2', args: { task: 'LRU or LFU?' } });
      await service.start(OWNER, proposal.runId);
      await until(() => runOf(hub, proposal.runId).status === 'completed', 'the synthesis to end');
      assert.deepEqual(steps.calls.map((call) => [call.kind, call.role, call.label]).sort(),
        [['agent', '', 'Answer'], ['say', 'author', 'one'], ['say', 'reviewer', 'two']]);
      const synthesis = steps.calls.find((call) => call.kind === 'agent')!;
      assert.match(synthesis.prompt, /^The user asked: LRU or LFU\?\n\nWrite one answer to that from what these steps of the workflow answered:\n[\s\S]*one answer[\s\S]*two answer/);
      assert.equal(runOf(hub, proposal.runId).result, 'Answer answer');
    } finally {
      await service.close();
    }
  });
});
