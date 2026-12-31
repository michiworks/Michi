import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WORK_TOOL } from 'michi-shared';
import { botInstructions } from '../src/agents/botInstructions';
import { botSessionBinding } from '../src/agents/botSessionOptions';
import { botSystemPrompt } from '../src/agents/preamble';
import { metaAgentToolsetOf, assertMetaAgentToolCatalog } from '../src/agents/metaAgentGuard';
import { getDb } from '../src/services/db';
import { workTasks } from '../src/services/bots/work/tasks';
import { botToolAllowed } from '../src/agents/botTools';
import type { WorkCaller, WorkRole } from '../src/services/bots/work/caller';
import { botFixtures } from './helpers/botFixtures';

botFixtures();

test('each role is told of the tools it has, and of no other', () => {
  for (const role of ['main', 'task', 'routine'] as const) {
    const text = botInstructions({ name: 'Builder', charter: 'Build small changes' }, role), caller = { role } as WorkCaller & { role: WorkRole };
    assert.match(text, /Build small changes/);
    for (const name of Object.values(WORK_TOOL)) if (new RegExp(`\\b${name}\\b`).test(text)) assert.ok(botToolAllowed(name, caller), `${role}: ${name}`);
    assert.doesNotMatch(text, /mark_done|step_start|handoff|ask_user/);
  }
  assert.doesNotMatch(botInstructions({ name: 'Builder', charter: ' ' }, 'main'), /What you look after/);
});

test('a role that makes files is told to save them, and may; the main conversation makes none', () => {
  for (const role of ['main', 'task', 'routine'] as const) {
    const told = /\bsave_artifact\b/.test(botInstructions({ name: 'Builder', charter: '' }, role));
    assert.equal(told, role !== 'main', role);
    assert.equal(botToolAllowed('save_artifact', { role } as WorkCaller), told, role);
  }
});

test('a Bot seeds its conversations with its runtime, permission, instructions and a closed catalog for the main one', async () => {
  getDb().prepare("UPDATE bots SET permission_tier='yolo',role_text='Build small changes' WHERE id='builder'").run();
  const main = botSessionBinding('builder-main', 'alice')!;
  assert.equal(main.effectiveDefinition.runtimeProfile.runtimeId, 'codex');
  assert.deepEqual(main.permission, { mode: 'yolo', approveForMe: false });
  assert.equal(main.sessionOptions?.enableFollowUps, false);
  assert.equal(botSystemPrompt(main.sessionOptions?.toolProfile), main.sessionOptions?.bootstrapInstructions);
  assert.equal(metaAgentToolsetOf(main.sessionOptions?.toolProfile), 'chat');
  assert.throws(() => assertMetaAgentToolCatalog({ runtimeId: 'claude', profile: main.sessionOptions?.toolProfile, observed: ['Bash'] }), /restriction check failed/);
  const opened = await workTasks.open('alice', { botId: 'builder', title: 'Ship it', detail: '', operationId: 'one' });
  const task = botSessionBinding(opened.nodeId!, 'alice')!;
  assert.equal(task.sessionOptions?.toolProfile?.restricted, undefined);
  assert.equal(metaAgentToolsetOf(task.sessionOptions?.toolProfile), null);
  assert.match(task.sessionOptions!.bootstrapInstructions!, /You are working on one task/);
  assert.notEqual(task.profileHash, main.profileHash);
  getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,title,created_at) VALUES('plain','ws','chat','Plain',1)").run();
  assert.equal(botSessionBinding('plain', 'alice'), null);
});
