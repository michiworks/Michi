import { isolatedConfigDir } from './isolatedConfigDir';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveWorkflowTool } from '../src/agents/saveWorkflowTool';
import { askUserApprover, type HostApprovalRequest, type HostApprovalResult } from '../src/agents/hostApproval';
import { closeDb, getDb } from '../src/services/db';
import { callerWorkflowRecipe } from '../src/services/workflows/callerLibrary';
import { scriptWorkflowsFeature } from '../src/services/workflows/featureGate';
import { readWorkflowTemplate, type WorkflowLibraryRoots } from '../src/services/workflows/library';
import { isWorkflowTrusted, listWorkflowTrust } from '../src/services/workflows/trust';
import { activeTurnRow } from './helpers/checkinNodes';
import { caller, CALLER, FakeSteps, makeService, OWNER, runOf, setupDb, THREAD_NODE, until, WORKSPACE } from './helpers/scriptWorkflows';

const content = (result: Awaited<ReturnType<typeof saveWorkflowTool>>) => result.content[0]!.text;
const value = (result: Awaited<ReturnType<typeof saveWorkflowTool>>) => JSON.parse(content(result));
const code = (result: Awaited<ReturnType<typeof saveWorkflowTool>>) => /^([A-Z_]+):/.exec(content(result))?.[1];
function card(answer: HostApprovalResult = { approved: true }, during?: () => void) {
  const shown: HostApprovalRequest[] = [];
  return { shown, approve: async (request: HostApprovalRequest) => { shown.push(request); during?.(); return answer; } };
}
const script = (name = 'review-notes', body = 'return 1') => `export const meta = {
  name: '${name}', description: 'Review and write notes',
  agents: {
    reader: { runtime: 'claude', model: 'claude-opus-5-5', access: 'read-only' },
    writer: { runtime: 'codex', model: 'openai.gpt-6.1', access: 'write' },
  },
  phases: [{ title: 'Inspect', agents: ['reader'] }, { title: 'Write notes', agents: ['writer'] }],
}
${body}`;

let repo: string;
let roots: WorkflowLibraryRoots;
let steps: FakeSteps;
let service: ReturnType<typeof makeService>['service'];
let hub: ReturnType<typeof makeService>['hub'];
let turn = 0;
const file = (name: string, location: 'repo' | 'personal' = 'repo') => path.join(
  location === 'repo' ? path.join(repo, '.michi') : isolatedConfigDir, 'workflows', `${name}.js`);
function write(name: string, text: string, location: 'repo' | 'personal' = 'repo') {
  fs.mkdirSync(path.dirname(file(name, location)), { recursive: true });
  fs.writeFileSync(file(name, location), text);
}
function userTurn(assistant = `a-save-${++turn}`) {
  getDb().prepare("UPDATE turns SET status = 'done' WHERE node_id = ?").run(CALLER);
  activeTurnRow(CALLER, `save-turn-${++turn}`, assistant);
}
const save = (args: unknown, approval = card()) => saveWorkflowTool(caller(), args, approval.approve, service);

before(setupDb);
beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'save-workflow-'));
  roots = { workspaceDir: repo, configDir: isolatedConfigDir };
  getDb().prepare('UPDATE workspaces SET cwd = ? WHERE id = ?').run(repo, WORKSPACE);
  getDb().exec('DELETE FROM workflow_trust');
  getDb().prepare('UPDATE nodes SET memory_mode = NULL WHERE id = ?').run(CALLER);
  scriptWorkflowsFeature.apply({ enableAgentRuns: true });
  userTurn();
  steps = new FakeSteps(() => 'done');
  ({ service, hub } = makeService(steps, {
    recipes: callerWorkflowRecipe,
    turnOrigin: () => ({ kind: 'user', typed: '/review-notes' }),
    // Even with approval required, the saved, trusted recipe starts directly.
    approvalFor: () => ({ mode: 'trust', needsApproval: true }),
  }));
});
afterEach(async () => {
  await service.close();
  scriptWorkflowsFeature.apply(null);
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(path.join(isolatedConfigDir, 'workflows'), { recursive: true, force: true });
});
after(closeDb);

describe('save_workflow', () => {
  test('approval writes and trusts only; /name then starts at once through the shared decision', async () => {
    const approval = card();
    const source = script();
    assert.deepEqual(value(await save({ name: 'review-notes', script: source }, approval)), {
      status: 'saved', name: 'review-notes', location: 'repo', next: '/review-notes runs this workflow.',
    });
    assert.equal(fs.readFileSync(file('review-notes'), 'utf8'), source);
    assert.equal(steps.calls.length, 0, 'saving does not run any step');
    assert.deepEqual(approval.shown, [{
      toolName: 'save_workflow', title: 'Save workflow “/review-notes”?', approveLabel: 'Save',
      presentation: { verb: 'Save', subject: '/review-notes' },
      lines: [
        'Where: This repo · .michi/workflows/review-notes.js',
        'Steps: Inspect, Write notes',
        'Agents: reader claude claude-opus-5-5 · Read-only; writer codex openai.gpt-6.1 · Write in a worktree',
        `Script: “${source}”`,
      ],
    }]);
    const template = readWorkflowTemplate(roots, 'repo', 'review-notes')!;
    assert.equal(isWorkflowTrusted(listWorkflowTrust(OWNER, WORKSPACE), template), true);
    assert.equal(isWorkflowTrusted(listWorkflowTrust('another-owner', WORKSPACE), template), false);
    const started = await service.runTemplate(caller(), { name: 'review-notes' });
    assert.equal(started.status, 'workflow_started');
    await until(() => runOf(hub, started.runId).status === 'completed', 'saved workflow to finish');
  });

  test('declined, unanswered and unavailable approval write and trust nothing; the shared decline is Cancel', async () => {
    for (const reason of ['declined', 'no_answer', 'unavailable'] as const) {
      const result = await save({ name: 'review-notes', script: script() }, card({ approved: false, reason }));
      assert.equal(reason === 'unavailable' ? code(result) : value(result).status,
        reason === 'unavailable' ? 'APPROVAL_UNAVAILABLE' : 'declined');
      assert.equal(fs.existsSync(file('review-notes')), false);
      assert.deepEqual(listWorkflowTrust(OWNER, WORKSPACE), []);
    }
    const approve = askUserApprover(async questions => {
      assert.deepEqual(questions[0]!.options?.map(option => option.label), ['Save', 'Cancel']);
      return { [questions[0]!.question]: 'Cancel' };
    }, 'Workflow');
    assert.equal(value(await saveWorkflowTool(caller(), { name: 'review-notes', script: script() }, approve, service)).status, 'declined');
    assert.equal(fs.existsSync(file('review-notes')), false);
  });

  test('same-name update shows the old and new script; identical content has no card', async () => {
    const old = script();
    const next = script('review-notes', 'return 2');
    write('review-notes', old);
    const approval = card();
    assert.equal(value(await save({ name: 'review-notes', script: next }, approval)).status, 'saved');
    assert.equal(approval.shown[0]!.lines.at(-1), `Script: “${old}” → “${next}”`);
    assert.equal(fs.readFileSync(file('review-notes'), 'utf8'), next);
    assert.deepEqual(value(await save({ name: 'review-notes', script: next }, approval)), { status: 'unchanged' });
    assert.equal(approval.shown.length, 1);
  });

  test('changed, deleted or newly appeared files conflict and are never overwritten or trusted', async () => {
    const old = script();
    const elsewhere = script('review-notes', 'return 3');
    for (const kind of ['changed', 'deleted', 'appeared'] as const) {
      fs.rmSync(file('review-notes'), { force: true });
      if (kind !== 'appeared') write('review-notes', old);
      const approval = card({ approved: true }, () => {
        if (kind === 'deleted') fs.unlinkSync(file('review-notes'));
        else write('review-notes', elsewhere);
      });
      const result = await save({ name: 'review-notes', script: script('review-notes', 'return 2') }, approval);
      assert.equal(result.isError, true);
      assert.equal(value(result).status, 'conflict');
      assert.equal(kind === 'deleted' ? fs.existsSync(file('review-notes')) : fs.readFileSync(file('review-notes'), 'utf8'),
        kind === 'deleted' ? false : elsewhere);
      assert.deepEqual(listWorkflowTrust(OWNER, WORKSPACE), []);
    }
  });

  test('built-ins are hidden, and Just me says when the repo hides it; source-specific updates do not change the repo', async () => {
    const repoScript = script('review-loop');
    write('review-loop', repoScript);
    const approval = card();
    const mine = script('review-loop', 'return 2');
    assert.equal(value(await save({ name: 'review-loop', location: 'personal', script: mine }, approval)).status, 'saved');
    assert.ok(approval.shown[0]!.lines.includes('Hides: Built-in /review-loop'));
    assert.ok(approval.shown[0]!.lines.includes('Hidden by: /review-loop in this repo'));
    assert.ok(approval.shown[0]!.lines[0]!.startsWith('Where: Just me · '));
    assert.equal(approval.shown[0]!.lines.at(-1), `Script: “${mine}”`, 'no personal version existed');
    assert.equal(fs.readFileSync(file('review-loop'), 'utf8'), repoScript);
    assert.equal(readWorkflowTemplate(roots, 'personal', 'review-loop')?.shadowedBy, 'repo');
    assert.equal(readWorkflowTemplate(roots, 'builtin', 'review-loop')?.source, 'builtin');
  });

  test('without a workspace folder, the default is Just me', async () => {
    getDb().prepare('UPDATE workspaces SET cwd = NULL WHERE id = ?').run(WORKSPACE);
    const approval = card();
    assert.equal(value(await save({ name: 'review-notes', script: script() }, approval)).location, 'personal');
    assert.ok(approval.shown[0]!.lines[0]!.startsWith('Where: Just me · '));
    assert.equal(fs.existsSync(file('review-notes', 'personal')), true);
  });

  test('a finished built-in run saves its actual script and is marked saved; another chat or owner cannot save it', async () => {
    await service.close();
    const source = script('review-loop');
    ({ service, hub } = makeService(steps, { recipes: () => ({ name: 'review-loop', source: 'builtin', script: source, trusted: false }) }));
    const { runId } = await service.runTemplate(caller(), { name: 'review-loop' });
    const args = { name: 'review-loop', fromRunId: runId };
    const approval = card();
    assert.equal(code(await save(args, approval)), 'NOT_FOUND', 'unfinished');
    await service.start(OWNER, runId);
    await until(() => runOf(hub, runId).status === 'completed', 'built-in run to end');
    activeTurnRow(THREAD_NODE, `other-turn-${++turn}`, 'a-other');
    assert.equal(code(await saveWorkflowTool({ ...caller(), nodeId: THREAD_NODE }, args, approval.approve, service)), 'NOT_FOUND');
    assert.equal(service.savableScript('another-owner', runId, CALLER), null);
    const cloud = process.env.MICHI_CLOUD;
    process.env.MICHI_CLOUD = '1';
    try {
      assert.equal(code(await saveWorkflowTool({ ...caller(), ownerUserId: 'another-owner' }, args, approval.approve, service)), 'REFUSED');
    } finally {
      if (cloud === undefined) delete process.env.MICHI_CLOUD;
      else process.env.MICHI_CLOUD = cloud;
    }
    assert.equal(approval.shown.length, 0);
    assert.equal(value(await save(args, approval)).status, 'saved');
    assert.equal(fs.readFileSync(file('review-loop'), 'utf8'), source);
    assert.deepEqual(runOf(hub, runId).save, { name: 'review-loop', hides: 'builtin', saved: { source: 'repo' } });
  });

  test('invalid arguments, syntax and metadata fail before a card or write', async () => {
    const approval = card();
    for (const args of [
      { name: '../escape', script: script() },
      { name: 'review-notes' },
      { name: 'review-notes', script: script(), fromRunId: 'wfr_0123456789abcdef01234567' },
      { name: 'review-notes', script: script(), location: 'builtin' },
      { name: 'review-notes', script: script(), unexpected: true },
      { name: 'review-notes', script: 'not a workflow' },
      { name: 'review-notes', script: script('review-notes', 'return (') },
      { name: 'review-notes', script: script().replace("access: 'read-only'", "access: 'unrestricted'") },
    ]) assert.equal((await save(args, approval)).isError, true);
    assert.equal(approval.shown.length, 0);
    assert.equal(fs.existsSync(file('review-notes')), false);
  });

  test('Agent Runs, unattended and temporary chats refuse before the card; a different turn cannot approve', async () => {
    const args = { name: 'review-notes', script: script() };
    const approval = card();
    assert.equal(code(await saveWorkflowTool({ ...caller(), isAgentRun: true }, args, approval.approve, service)), 'REFUSED');
    userTurn('self-wake');
    assert.equal(code(await save(args, approval)), 'REFUSED');
    userTurn();
    getDb().prepare("UPDATE nodes SET memory_mode = 'off' WHERE id = ?").run(CALLER);
    assert.equal(code(await save(args, approval)), 'REFUSED');
    getDb().prepare('UPDATE nodes SET memory_mode = NULL WHERE id = ?').run(CALLER);
    assert.equal(approval.shown.length, 0);
    assert.equal(code(await save(args, card({ approved: true }, () => userTurn()))), 'REFUSED');
    assert.equal(fs.existsSync(file('review-notes')), false);
    assert.deepEqual(listWorkflowTrust(OWNER, WORKSPACE), []);
  });
});
