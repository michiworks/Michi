import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { WORK_TOOL, type BotScope } from 'michi-shared';
import { botEditTool } from '../src/agents/botEditTool';
import type { HostApprovalRequest } from '../src/agents/hostApproval';
import { registerRuntime, unregisterRuntime } from '../src/agents/registry';
import { botModeFeature } from '../src/services/bots/featureGate';
import { archiveProfile, profilesOf, updateProfile } from '../src/services/bots/work/profiles';
import { botRoutines, changeRoutine } from '../src/services/bots/work/routines';
import { workTasks } from '../src/services/bots/work/tasks';
import { getDb } from '../src/services/db';
import { ScheduledJobEventBus } from '../src/services/scheduledJobs/events';
import { ScheduledJobsRepository } from '../src/services/scheduledJobs/repository';
import { ScheduledJobScheduler } from '../src/services/scheduledJobs/scheduler';
import { recordUntrustedSource } from '../src/services/turnTrust';
import { activeTurnRow } from './helpers/checkinNodes';
import { workWorld, type Act } from './helpers/workWorld';

const T = WORK_TOOL;
const world = workWorld(), repo = new ScheduledJobsRepository();
const job = (id: string) => repo.getJob(id)!.record;
let routine = '';
/** What a turn the user typed into the Bot's conversation does. */
const asked = async (act: Act) => { world.next('builder-main', act); await world.type('builder-main', 'Please'); };

beforeEach(() => {
  botRoutines.attachScheduler(new ScheduledJobScheduler({
    repository: repo, executor: { processExitStopsExecution: true, start: async () => { throw new Error('not run here'); } }, events: new ScheduledJobEventBus(),
    workspaceExists: () => true, runtimeExists: () => true, runPolicy: botRoutines, instanceId: 'changes-test', maxConcurrentRuns: 1,
  }));
  routine = botRoutines.createRoutine('alice', 'builder', { name: 'Follow up', prompt: 'Look at the pull requests', schedule: { kind: 'every', everySeconds: 14_400 } }).jobId;
});

// ---------------------------------------------------------------- routines

test('the header names its routines, and one is paused at once with no card', async () => {
  await asked(async turn => {
    const id = /Your routines:\n- (job-[\w-]+) “Follow up” · Every 4 hours · on/.exec(turn.header)?.[1];
    assert.equal(id, routine);
    assert.equal((await turn.tool(T.changeRoutine, { routine: id, state: 'paused' })).state, 'paused');
  });
  await world.quiet();
  assert.equal(job(routine).enabled, false);
  assert.equal(job(routine).nextRunAt, null);
  assert.deepEqual(world.cards, []);
  await asked(turn => { assert.match(turn.header, /“Follow up” · Every 4 hours · paused/); });
  await world.quiet();
});

test('turning a routine on or changing it waits for a card that shows what it was and will be', async () => {
  await asked(async turn => {
    assert.equal((await turn.tool(T.changeRoutine, { routine })).prompt, 'Look at the pull requests', 'the id alone reads it');
    await turn.tool(T.changeRoutine, { routine, state: 'paused' });
    await turn.tool(T.changeRoutine, { routine, state: 'on' });
    const now = await turn.tool(T.changeRoutine, { routine, name: 'Morning look', schedule: { kind: 'cron', expression: '0 9 * * *', timezone: 'Asia/Tokyo' }, prompt: 'Look once' });
    assert.deepEqual([now.name, now.schedule.expression, now.state], ['Morning look', '0 9 * * *', 'on']);
  });
  await world.quiet();
  assert.deepEqual(world.cards.map(card => [card.title, card.approveLabel]), [['Turn on routine “Follow up”?', 'Turn on'], ['Change routine “Follow up”?', 'Save']]);
  assert.deepEqual(world.cards[1]!.lines, [
    'Name: “Follow up” → “Morning look”', 'Runs: Every 4 hours → Daily at 09:00 (Asia/Tokyo)', 'Instructions: “Look at the pull requests” → “Look once”',
  ]);
  assert.equal(job(routine).prompt, 'Look once');
  assert.ok(job(routine).nextRunAt! > Date.now());
});

test('a routine stays as it was when the card is declined, when it changed meanwhile, and in a turn nobody typed', async () => {
  world.answerCard = async () => ({ approved: false, reason: 'declined' });
  await asked(async turn => { assert.equal((await turn.tool(T.changeRoutine, { routine, prompt: 'Other' })).status, 'declined'); });
  await world.quiet();
  world.answerCard = async () => { changeRoutine('alice', 'builder', routine, { name: 'By hand' }); return { approved: true }; };
  await asked(async turn => { await assert.rejects(turn.tool(T.changeRoutine, { routine, prompt: 'Other' }), /changed while the card was open/); });
  await world.quiet();
  assert.deepEqual([job(routine).name, job(routine).prompt], ['By hand', 'Look at the pull requests']);
  world.next('builder-main', async turn => {
    const rename = getDb().prepare('UPDATE turns SET assistant_message_id=? WHERE turn_id=?');
    const { id } = getDb().prepare('SELECT assistant_message_id AS id FROM turns WHERE turn_id=?').get(turn.turnId) as { id: string };
    rename.run('self-wake', turn.turnId);
    await assert.rejects(turn.tool(T.changeRoutine, { routine, state: 'paused' }), /turn sent by the user/);
    rename.run(id, turn.turnId);
  });
  await world.type('builder-main', 'x');
  await world.quiet();
  assert.equal(job(routine).enabled, true);
});

test('a Bot changes its own routines only, and a time that has passed is refused before any card', async () => {
  const other = botRoutines.createRoutine('alice', 'reviewer', { name: 'Review', prompt: 'x', schedule: { kind: 'every', everySeconds: 3600 } }).jobId;
  await asked(async turn => {
    await assert.rejects(turn.tool(T.changeRoutine, { routine: other, state: 'paused' }), /Routine not found/);
    await assert.rejects(turn.tool(T.changeRoutine, { routine, schedule: { kind: 'at', at: '2020-01-01T00:00:00Z' } }), /future|past/i);
    await assert.rejects(turn.tool(T.changeRoutine, { routine, schedule: { kind: 'every', everySeconds: 1 } }), /minute|second/i);
  });
  await world.quiet();
  assert.equal(job(other).enabled, true);
  assert.deepEqual(world.cards, []);
});

// ---------------------------------------------------------------- tasks

test('a task is stopped and goes on again from the Bot’s conversation, its own only', async () => {
  const task = await world.start({}, turn => turn.stopped, async turn => {
    assert.match(turn.text, /If the user had stopped it, that is over/);
    await turn.tool(T.finish, { result: 'Done' });
  });
  await world.until(() => world.turnsOf(task.nodeId!).length === 1, 'the task starts');
  const foreign = await workTasks.open('alice', { botId: 'reviewer', title: 'Not yours', detail: '', operationId: 'foreign' });
  await asked(async turn => {
    assert.deepEqual(await turn.tool(T.stop, { task: task.id, state: 'stopped' }), { taskId: task.id, title: 'Ship it' });
    await assert.rejects(turn.tool(T.stop, { task: foreign.id, state: 'stopped' }), /no task .* of yours/);
  });
  await world.quiet();
  assert.equal(workTasks.get('alice', task.id)!.state, 'stopped');
  await asked(async turn => {
    await turn.tool(T.stop, { task: task.id, state: 'going' });
    await assert.rejects(turn.tool(T.stop, { task: task.id, state: 'going' }), /not stopped|closed/);
  });
  await world.quiet();
  assert.equal(workTasks.get('alice', task.id)!.state, 'done');
  assert.deepEqual(world.cards, []);
});

// ---------------------------------------------------------------- Bots

const models = [{ id: 'gpt', label: 'GPT', supportedReasoningLevels: ['low', 'high'] }, { id: 'gpt-mini', label: 'GPT Mini', supportedReasoningLevels: ['low', 'high'] }];
function runtimes(t: { after(fn: () => void): void }): void {
  const capabilities = { reasoning: true, supportedReasoningLevels: ['low', 'high'], providerModels: false };
  registerRuntime({ id: 'codex', capabilities, listModels: async () => models } as never);
  registerRuntime({ id: 'claude', capabilities, listModels: async () => [{ id: 'opus', label: 'Opus', isDefault: true }] } as never);
  t.after(() => { unregisterRuntime('codex'); unregisterRuntime('claude'); });
}
const bot = (name: string) => profilesOf('alice').find(one => one.name === name)!;
/** edit_bot in a turn the user typed: in the Bot's conversation, or in an ordinary one. */
async function edit(args: Record<string, unknown>, node = 'builder-main', approve?: (card: HostApprovalRequest) => Promise<{ approved: true } | { approved: false; reason: 'declined' }>) {
  const result = await botEditTool({ ownerUserId: 'alice', workspaceId: 'ws', nodeId: node, isAgentRun: false }, args,
    approve ?? (async card => { world.cards.push(card); return { approved: true }; }));
  const said = result.content[0]!.text;
  if (result.isError) throw new Error(said);
  return JSON.parse(said);
}
let typed = 0;
function typing(node: string): void { typed++; activeTurnRow(node, `typed-${typed}`, `a-typed-${typed}`); }
const endTurns = () => getDb().prepare("UPDATE turns SET status='done'").run();

test('a Bot changes its own name, face, color and model at once', async t => {
  runtimes(t); typing('builder-main');
  try {
    const { bot: now, applies } = await edit({ action: 'update', fields: { name: 'Mason', face: 'brick', color: 'Pink', model: 'gpt mini', effort: 'low' } });
    assert.deepEqual([now.name, now.face, now.color, now.model, now.effort, now.you], ['Mason', 'brick', 'pink', 'gpt-mini', 'low', true]);
    assert.match(applies, /next turn/);
    assert.equal(bot('Mason').id, 'builder');
    assert.deepEqual(world.cards, []);
    assert.equal((await edit({ action: 'update', fields: { name: 'Mason' } })).status, 'unchanged');
    await assert.rejects(edit({ action: 'update', fields: { model: 'gpt-9' } }), /no model “gpt-9”.*gpt, gpt-mini/);
    await assert.rejects(edit({ action: 'update', fields: { effort: 'max' } }), /efforts are: low, high/);
    await assert.rejects(edit({ action: 'update', fields: { runtime: 'nope' } }), /no runtime “nope”.*codex, claude/);
    await edit({ action: 'update', fields: { runtime: 'claude', model: 'opus' } });
    assert.equal(bot('Mason').runtime.runtimeId, 'claude');
  } finally { endTurns(); }
});

test('what a Bot looks after and where wait for a card; after outside content so does its name', async () => {
  typing('builder-main');
  try {
    await edit({ action: 'update', fields: { charter: 'Small changes', where: ['Other', 'Workspace/docs'] } });
    assert.deepEqual(world.cards[0]!.lines, ['Where: every project → Other, Workspace/docs', 'What it looks after: “” → “Small changes”']);
    assert.deepEqual(bot('builder').scope, [{ workspaceId: 'other' }, { workspaceId: 'ws', path: 'docs' }] satisfies BotScope[]);
    assert.equal((await edit({ action: 'update', fields: { charter: 'Else' } }, 'builder-main', async () => ({ approved: false, reason: 'declined' }))).status, 'declined');
    await assert.rejects(edit({ action: 'update', fields: { charter: 'Else' } }, 'builder-main', async () => {
      updateProfile('alice', 'builder', { hue: 3, expectRevision: bot('builder').revision }); return { approved: true };
    }), /changed while the card was open/);
    await assert.rejects(edit({ action: 'update', fields: { where: ['Nowhere'] } }), /no project “Nowhere”. There are: Other, Workspace/);
    assert.equal(bot('builder').charter, 'Small changes');
    recordUntrustedSource({ nodeId: 'builder-main', turnId: `typed-${typed}` }, { tool: 'web_fetch', runtimeId: 'codex' });
    await edit({ action: 'update', fields: { name: 'Mason' } });
    assert.equal(world.cards.length, 2);
    assert.equal(world.cards[1]!.lines.at(-1), 'Name: builder → Mason');
  } finally { endTurns(); }
});

test('permissions, and Michi’s name, face and place among the Bots, stay the user’s', async () => {
  getDb().prepare("UPDATE bots SET builtin=1 WHERE id='reviewer'").run(); typing('builder-main');
  try {
    for (const key of ['permissionTier', 'permissions']) await assert.rejects(edit({ action: 'update', fields: { [key]: 'yolo' } }), /REFUSED: Only the user/);
    await assert.rejects(edit({ action: 'update', bot: 'reviewer', fields: { color: 'pink' } }), /keeps its name and face/);
    await assert.rejects(edit({ action: 'archive', bot: 'reviewer' }), /Michi stays/);
    await assert.rejects(edit({ action: 'update', bot: 'foreign-bot', fields: { name: 'Mine' } }), /There is no Bot “foreign-bot”/);
    assert.equal(world.cards.length, 0);
    assert.equal(bot('builder').permissionTier, 'approve_for_me');
  } finally { endTurns(); }
});

test('an ordinary conversation lists, makes, archives and restores Bots, each change on a card', async t => {
  runtimes(t);
  getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,title,created_at) VALUES('plain','ws','chat','Plain',1)").run();
  typing('plain');
  try {
    assert.deepEqual((await edit({ action: 'list' }, 'plain')).bots.map((one: { name: string }) => one.name), ['builder', 'reviewer']);
    await assert.rejects(edit({ action: 'update', fields: { name: 'x' } }, 'plain'), /Name the Bot/);
    await edit({ action: 'create', fields: { name: 'Travel', charter: 'My trips', where: ['Other'], runtime: 'claude', model: 'opus' } }, 'plain');
    assert.deepEqual(world.cards[0]!.lines, ['Model: claude · opus · low', 'Where: Other', 'Permissions: Trust', 'What it looks after: “My trips”']);
    assert.deepEqual([bot('Travel').charter, bot('Travel').permissionTier, bot('Travel').homeWorkspaceId], ['My trips', 'trust', 'other']);
    await edit({ action: 'archive', bot: 'travel' }, 'plain');
    assert.notEqual(bot('Travel').archivedAt, null);
    await edit({ action: 'restore', bot: 'Travel' }, 'plain');
    assert.equal(bot('Travel').archivedAt, null);
    assert.deepEqual(world.cards.map(card => card.approveLabel), ['Create', 'Archive', 'Restore']);
    archiveProfile('alice', bot('Travel').id, true);
    botModeFeature.apply(null);
    await assert.rejects(edit({ action: 'list' }, 'plain'), /UNAVAILABLE: Bots are off/);
  } finally { endTurns(); }
});
