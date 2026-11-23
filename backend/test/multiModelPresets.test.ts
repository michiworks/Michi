import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PresetBody, PresetV1 } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import type { GraphReadyRuntime } from '../src/services/multiModel/graph/graphPlan';
import { savePreset, readPresets } from '../src/services/multiModel/graph/presetStore';
import { expandPreset, listPresets } from '../src/services/multiModel/graph/presets';

// isolateUserDirs (the test preload) points MICHI_DATA_DIR at a temporary directory for this file.

const OWNER = 'local-user';
const READY: GraphReadyRuntime[] = [
  { runtimeId: 'claude', label: 'Claude', enabled: true, workflowLane: true },
  { runtimeId: 'codex', label: 'Codex', enabled: true, workflowLane: true },
  { runtimeId: 'kiro', label: 'Kiro', enabled: false, workflowLane: true },
];

/** Claude drafts, Codex reviews on the reviewers slot, Claude revises; as a confirmed draft stores it. */
function reviewLoop(name = 'review-loop'): PresetBody {
  return {
    name,
    title: 'Review loop',
    whenToUse: 'A change needs a draft, a review by another model and a revision',
    args: [{ name: 'task', hint: 'the change', required: true }, { name: 'pr', hint: 'a pull request', required: false }],
    slots: [
      { key: 'author', label: 'Author', default: { runtime: 'claude', model: 'opus' } },
      { key: 'reviewers', label: 'Reviewers', default: { runtime: 'codex', model: 'gpt-5', effort: 'high' } },
    ],
    plan: {
      title: '',
      lanes: [
        { key: 'author', label: 'Author', runtime: 'slot:author', context: 'fork', access: 'write' },
        { key: 'reviewer', label: 'Reviewer', runtime: 'slot:reviewers', model: 'ignored', context: 'fresh', access: 'read-only' },
      ],
      steps: [
        { id: 'draft', lane: 'author', prompt: 'Draft {task}. See {pr}. Keep {other}.', inputs: [], minInputs: 0, quorumWaitMin: 0, timeoutMin: 20 },
        { id: 'review', lane: 'reviewer', prompt: 'Review the draft of {task}.', inputs: [{ step: 'draft', select: 'final' }], minInputs: 1, quorumWaitMin: 0, timeoutMin: 20 },
      ],
      finish: { kind: 'deliver', step: 'review' },
      limits: {},
    },
  };
}

function preset(body: PresetBody = reviewLoop(), revision = 1): PresetV1 {
  return { version: 1, ...body, revision, updatedAt: 1 };
}

const presetJson = (patch: Record<string, unknown> = {}) => {
  const { name: _name, ...body } = reviewLoop();
  return JSON.stringify({ version: 1, ...body, ...patch });
};

describe('workflow presets', () => {
  before(() => {
    closeDb();
    initDb();
    getDb().exec("INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('ws-a', 'A', NULL, 1, 1), ('ws-b', 'B', NULL, 1, 1)");
  });
  beforeEach(() => {
    getDb().exec('DELETE FROM workflow_presets');
    process.env.MICHI_WORKFLOW_PLANS = 'on';
    delete process.env.MICHI_DISABLE_MULTI_MODEL;
  });
  after(() => {
    delete process.env.MICHI_WORKFLOW_PLANS;
    closeDb();
  });

  test('the table keeps a name once per owner and workspace, refuses json that is not a version 1 preset, and goes with its workspace', () => {
    const insert = getDb().prepare(`INSERT INTO workflow_presets (id, owner_user_id, workspace_id, name, json, created_at, updated_at)
      VALUES (?, ?, ?, 'review-loop', ?, 1, 1)`);
    insert.run('p1', OWNER, 'ws-a', presetJson());
    insert.run('p2', OWNER, 'ws-b', presetJson());
    insert.run('p3', OWNER, null, presetJson());
    insert.run('p4', 'someone-else', 'ws-a', presetJson());
    assert.throws(() => insert.run('p5', OWNER, 'ws-a', presetJson()), /UNIQUE/);
    assert.throws(() => insert.run('p6', OWNER, null, presetJson()), /UNIQUE/, 'the presets of every workspace are one scope');
    assert.throws(() => insert.run('p7', 'other', null, '{"version":1'), /CHECK/);
    assert.throws(() => insert.run('p8', 'other', null, presetJson({ version: 2 })), /CHECK/);
    assert.equal(getDb().prepare("SELECT revision FROM workflow_presets WHERE id = 'p1'").get()?.revision, 1);

    getDb().exec("DELETE FROM workspaces WHERE id = 'ws-b'");
    assert.deepEqual(getDb().prepare('SELECT id FROM workflow_presets ORDER BY id').all().map((row) => row.id), ['p1', 'p3', 'p4']);
    getDb().exec("INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('ws-b', 'B', NULL, 1, 1)");
  });

  test('a new name saves at revision 1, a taken one is refused, and an overwrite of the revision named raises it by one', () => {
    const scope = { ownerUserId: OWNER, workspaceId: 'ws-a' };
    assert.deepEqual(savePreset(scope, reviewLoop(), 10), { ok: true, preset: { ...preset(), updatedAt: 10, workspaceId: 'ws-a' } });
    assert.deepEqual(savePreset(scope, reviewLoop(), 11), { ok: false, code: 'name_taken' });
    assert.equal(savePreset({ ownerUserId: OWNER, workspaceId: null }, reviewLoop(), 12).ok, true);

    const updated = { ...reviewLoop(), whenToUse: 'Any change worth a second opinion' };
    assert.deepEqual(savePreset(scope, updated, 20, 1), { ok: true, preset: { ...preset(updated, 2), updatedAt: 20, workspaceId: 'ws-a' } });
    assert.deepEqual(savePreset(scope, updated, 21, 1), { ok: false, code: 'changed' }, 'revision 1 was overwritten already');
    assert.deepEqual(savePreset({ ownerUserId: 'someone-else', workspaceId: 'ws-a' }, updated, 22, 2), { ok: false, code: 'changed' });
    assert.deepEqual(savePreset(scope, reviewLoop('other'), 23, 1), { ok: false, code: 'changed' });
    assert.deepEqual(readPresets(OWNER, 'ws-a').map((stored) => [stored.workspaceId, stored.revision, stored.whenToUse, stored.updatedAt]), [
      ['ws-a', 2, 'Any change worth a second opinion', 20],
      [null, 1, reviewLoop().whenToUse, 12],
    ]);
  });

  test('a chat sees its owner\'s presets, its workspace\'s before those of every workspace, and none while workflow plans are off', () => {
    savePreset({ ownerUserId: OWNER, workspaceId: null }, reviewLoop(), 1);
    savePreset({ ownerUserId: OWNER, workspaceId: null }, reviewLoop('triage'), 1);
    savePreset({ ownerUserId: OWNER, workspaceId: 'ws-a' }, { ...reviewLoop(), title: 'Review loop for A' }, 1);
    savePreset({ ownerUserId: OWNER, workspaceId: 'ws-b' }, reviewLoop('only-b'), 1);
    savePreset({ ownerUserId: 'someone-else', workspaceId: 'ws-a' }, reviewLoop('theirs'), 1);
    getDb().prepare(`INSERT INTO workflow_presets (id, owner_user_id, workspace_id, name, json, created_at, updated_at)
      VALUES ('bad', ?, 'ws-a', 'broken', ?, 1, 1)`).run(OWNER, presetJson({ args: [] }));

    const names = (workspaceId: string | null) => listPresets(OWNER, workspaceId).map((stored) => `${stored.name}@${stored.workspaceId ?? '*'}`);
    // Shadowed by the workspace's own; the unreadable row is skipped.
    assert.deepEqual(names('ws-a'), ['review-loop@ws-a', 'triage@*']);
    assert.equal(listPresets(OWNER, 'ws-a')[0].title, 'Review loop for A');
    assert.deepEqual(names(null), ['review-loop@*', 'triage@*']);
    assert.deepEqual(listPresets('someone-else', 'ws-b'), []);

    process.env.MICHI_WORKFLOW_PLANS = 'off';
    assert.deepEqual(names('ws-a'), []);
    process.env.MICHI_WORKFLOW_PLANS = 'on';
    process.env.MICHI_DISABLE_MULTI_MODEL = '1';
    assert.deepEqual(names('ws-a'), []);
  });

  test('expanding fills each slot\'s model and each argument as written, takes the task, and names the preset\'s revision', () => {
    const task = 'the $& cache {task} {pr}';
    const result = expandPreset(preset(reviewLoop(), 3), { task: ` ${task} ` }, READY);
    assert.ok(result.ok, JSON.stringify(!result.ok && result.errors));
    const { plan } = result;
    assert.deepEqual([plan.title, plan.task, plan.presetRef, plan.planRevision], ['Review loop', task, { name: 'review-loop', revision: 3 }, 1]);
    assert.deepEqual(plan.lanes.map(({ key, runtime, model, effort }) => ({ key, runtime, model, effort })), [
      { key: 'author', runtime: 'claude', model: 'opus', effort: undefined },
      { key: 'reviewer', runtime: 'codex', model: 'gpt-5', effort: 'high' },
    ]);
    assert.deepEqual(plan.steps.map((step) => step.prompt), [`Draft ${task}. See . Keep {other}.`, `Review the draft of ${task}.`]);
    assert.deepEqual(plan.finish, { kind: 'deliver', step: 'review' });
  });

  test('expanding names each argument that is wrong, and refuses a slot whose runtime is not ready', () => {
    const paths = (args: unknown) => {
      const result = expandPreset(preset(), args, READY);
      return result.ok ? [] : result.errors.map((error) => `${error.code} ${error.path}`);
    };
    assert.deepEqual(paths(undefined), ['plan_invalid args.task']);
    assert.deepEqual(paths({ task: '  ', pr: 7, scope: 'x' }), ['plan_invalid args.pr', 'plan_invalid args.scope', 'plan_invalid args.task']);
    assert.deepEqual(paths(['task']), ['plan_invalid args']);
    const kiro = reviewLoop();
    kiro.slots[1].default = { runtime: 'kiro' };
    const refused = expandPreset(preset(kiro), { task: 'x' }, READY);
    assert.deepEqual(refused.ok ? [] : refused.errors.map((error) => `${error.code} ${error.path}`), ['lane_runtime_refused lanes[1].runtime']);
  });
});
