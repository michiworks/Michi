import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THREAD_WAKE_MAX_HOPS, WORK_TOOL } from 'michi-shared';
import { workWorld, type Act, type AgentTurn } from './helpers/workWorld';
import { chatHub } from '../src/agents/chatHub';
import { botSessionBinding } from '../src/agents/botSessionOptions';
import { runPageTool } from '../src/agents/pageTools';
import { getDb, runInTransaction } from '../src/services/db';
import { ScheduledJobsRepository } from '../src/services/scheduledJobs/repository';
import { botRoutines, SAID_BY_ROUTINE } from '../src/services/bots/work/routines';
import { workDecisions } from '../src/services/bots/work/decisions';
import { workTasks } from '../src/services/bots/work/tasks';
import { workSpeech } from '../src/services/bots/work/speech';
import { settleWork, sweepWork } from '../src/services/bots/work/wakes';
import { getTurnTrust, recordUntrustedSource } from '../src/services/turnTrust';

const T = WORK_TOOL;
const world = workWorld();
const now = (id: string) => workTasks.get('alice', id)!;
/** Both Bots at home in one workspace: a question goes from one conversation to the other. */
function neighbours(): void {
  getDb().prepare("UPDATE bots SET default_workspace_id='ws' WHERE id='reviewer'").run();
  getDb().prepare("UPDATE nodes SET workspace_id='ws' WHERE id='reviewer-main'").run();
}

test('the Bot’s conversation hands work out and does none; a task has the work tools and not the routine one', async () => {
  let main: string[] = [], inTask: string[] = [];
  const tries = async (turn: AgentTurn) => {
    const refused: string[] = [];
    for (const name of Object.values(T)) await turn.tool(name, {}).catch((error: Error) => { if (/not available/.test(error.message)) refused.push(name); });
    return refused;
  };
  world.next('builder-main', async turn => { main = await tries(turn); });
  await world.type('builder-main', 'Hello');
  await world.start({}, async turn => { inTask = await tries(turn); await turn.tool(T.finish, { result: 'x' }).catch(() => {}); });
  await world.quiet();
  assert.deepEqual(main.sort(), [T.ask, T.change, T.edit, T.finish, T.step, T.steps, T.suggest, T.wait].sort());
  assert.deepEqual(inTask, [T.routine, T.changeRoutine, T.stop]);
});

test('a second word about the same work goes to the task that is going on, with the id the header gives', async () => {
  const task = await world.start({}, turn => turn.stopped, async turn => {
    assert.match(turn.text, /^Only the phone/);
    await turn.tool(T.finish, { result: 'Phone works' });
  });
  await world.until(() => world.turnsOf(task.nodeId!).length === 1, 'the task starts');
  world.next('builder-main', async turn => {
    const id = /- (w-\w+) “Ship it” · working/.exec(turn.header)![1]!;
    await turn.tool(T.say, { task: id, text: 'Only the phone' });
    await assert.rejects(turn.tool(T.say, { task: 'w-nothere', text: 'x' }), /There is no task w-nothere of yours/);
  });
  await world.type('builder-main', 'Only the phone please');
  await world.quiet();
  assert.deepEqual(now(task.id).words.map(word => word.by), ['bot']);
  assert.equal(now(task.id).state, 'done');
});

test('the reply language follows what the person wrote, not what a wake or another Bot said', async () => {
  world.next('builder-main', async turn => { assert.match(turn.header, /Reply in Chinese\./); await turn.tool(T.open, { title: '修键盘', detail: 'Fix the keyboard' }); });
  await world.type('builder-main', '修一下手机键盘');
  await world.quiet();
  const task = workTasks.openOf('alice', 'builder')[0]!;
  assert.match(world.turnsOf(task.nodeId!)[0]!.header, /Reply in Chinese\./);
  await workSpeech.say('alice', task.id, { text: 'In English from here', by: 'user' });
  await world.quiet();
  assert.match(world.turnsOf(task.nodeId!).at(-1)!.header, /Reply in English\./);
});

test('another Bot’s part goes under the task, answers to it, and its own Bot sees it in its header', async () => {
  let part = '';
  const task = await world.start({}, async turn => {
    part = (await turn.tool(T.open, { title: 'Check it', detail: 'Check the patch', bot: 'Reviewer' })).taskId;
    world.next(now(part).nodeId!, async other => { assert.match(other.header, /\[Michi · reviewer · task/); await other.tool(T.wait, { who: 'the build' }); });
  }, async turn => { await turn.tool(T.finish, { result: 'Shipped' }); });
  await world.quiet();
  assert.equal(now(part).botId, 'reviewer');
  assert.equal(now(part).parentId, task.id);
  await world.type('reviewer-main', 'What are you on?');
  assert.match(world.turnsOf('reviewer-main')[0]!.header, /“Check it” \(part of “Ship it”\) · waiting for the build/);
  world.next(now(part).nodeId!, async other => { await other.tool(T.finish, { result: 'Looks good' }); });
  workTasks.waitFor('alice', part, null); settleWork('alice', part);
  await world.quiet();
  assert.equal(now(task.id).state, 'done');
});

test('a question to another Bot is answered back into the task that asked, once', async () => {
  neighbours();
  world.next('reviewer-main', turn => { assert.match(turn.text, /Is this patch correct\?/); assert.doesNotMatch(turn.text, /show_to_user/); return 'Looks right'; });
  const task = await world.start({}, async turn => {
    await turn.tool(T.askBot, { bot: 'reviewer', question: 'Is this patch correct?' });
    assert.equal(now(/task (w-\w+)/.exec(turn.header)![1]!).waitsFor, 'reviewer');
  }, async turn => { assert.match(turn.text, /Looks right/); assert.doesNotMatch(turn.text, /send_to_thread|show_to_user/); await turn.tool(T.finish, { result: 'Checked' }); });
  await world.quiet();
  assert.equal(world.turnsOf('reviewer-main').length, 1);
  assert.equal(world.turnsOf(task.nodeId!).length, 2);
  assert.equal(now(task.id).state, 'done');
});

test('two Bots cannot keep each other awake: the chain of questions has an end', async () => {
  neighbours();
  let refused = '';
  const ask = (bot: string): Act => async turn => {
    await turn.tool(T.askBot, { bot, question: 'And then?' }).catch((error: Error) => { refused = error.message; });
  };
  for (let i = 0; i < 10; i++) { world.next('builder-main', ask('reviewer')); world.next('reviewer-main', ask('builder')); }
  await world.type('builder-main', 'Start');
  await world.quiet();
  assert.match(refused, /WAKE_LIMIT/);
  assert.ok(world.turns.length <= THREAD_WAKE_MAX_HOPS * 2 + 1, `${world.turns.length} turns`);
});

test('what a task read from outside goes with what it hands on, and a clean one carries nothing', async () => {
  let part = '';
  const task = await world.start({}, async turn => {
    recordUntrustedSource({ nodeId: turn.nodeId, turnId: turn.turnId }, { tool: 'web_fetch', runtimeId: 'codex' });
    part = (await turn.tool(T.open, { title: 'Write', detail: 'Write what the page said' })).taskId;
  });
  await world.quiet();
  const first = (id: string) => getTurnTrust({ nodeId: now(id).nodeId!, turnId: world.turnsOf(now(id).nodeId!)[0]!.turnId });
  assert.equal(first(part).untrusted, true);
  assert.equal(getTurnTrust({ nodeId: 'builder-main', turnId: world.turnsOf('builder-main')[0]!.turnId }).untrusted, false);
  const clean = await world.start({}, async turn => { await turn.tool(T.finish, { result: 'Done' }); });
  await world.quiet();
  assert.equal(first(clean.id).untrusted, false);
  // Handed to another Bot, and said to a task that goes on.
  let handed = '';
  const waiting = await world.start({}, turn => turn.tool(T.wait, { who: 'the bank' }).then(() => {}));
  world.next('builder-main', async turn => {
    recordUntrustedSource({ nodeId: turn.nodeId, turnId: turn.turnId }, { tool: 'web_fetch', runtimeId: 'codex' });
    handed = (await turn.tool(T.open, { title: 'Check', detail: 'Check the page', bot: 'reviewer' })).taskId;
    await turn.tool(T.say, { task: waiting.id, text: 'The page says otherwise' });
  });
  await world.type('builder-main', 'Tell them');
  await world.quiet();
  assert.equal(first(handed).untrusted, true);
  assert.equal(now(handed).from?.nodeId, 'builder-main');
  assert.equal(getTurnTrust({ nodeId: waiting.nodeId!, turnId: world.turnsOf(waiting.nodeId!)[1]!.turnId }).untrusted, true);
  assert.ok(task);
});

test('a task a failed routine opened waits for its answer: nothing starts it, and what is said there is about the question', async () => {
  const task = await workTasks.open('alice', { botId: 'builder', title: 'Morning news', detail: 'Sign-in expired', operationId: 'routine:r1' });
  workDecisions.ask('alice', { botId: 'builder', nodeId: task.nodeId!, taskId: task.id, source: 'question', ref: 'routine:["credentials","x"]', question: 'Sign in again?', options: [{ label: 'Done' }] });
  settleWork('alice', task.id); sweepWork();
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 0);
  await workSpeech.say('alice', task.id, { text: 'Which account?', by: 'user' });
  await world.quiet();
  assert.equal(world.turnsOf(task.nodeId!).length, 1);
  assert.doesNotMatch(world.turnsOf(task.nodeId!)[0]!.text, /Start this task/);
});

test('what a routine found is posted into its Bot’s conversation once, also after a restart, and read by its next turn', async () => {
  const db = getDb(), repo = new ScheduledJobsRepository();
  /** A row with what it says; every other required column gets a value of its kind. */
  const insert = (table: string, values: Record<string, string | number>) => {
    const columns = db.prepare(`SELECT name,type FROM pragma_table_info('${table}') WHERE "notnull"=1 AND dflt_value IS NULL`).all() as Array<{ name: string; type: string }>;
    for (const { name, type } of columns) values[name] ??= type === 'INTEGER' ? 5 : 'x';
    db.prepare(`INSERT INTO ${table}(${Object.keys(values).join(',')}) VALUES(${Object.keys(values).map(() => '?').join(',')})`).run(...Object.values(values));
  };
  insert('scheduled_jobs', { id: 'job', name: 'News', workspace_id: 'ws', schedule: '{"kind":"every","everySeconds":3600}', runtime_id: 'codex',
    permission_mode: 'ask', session_mode: 'fresh', bot_id: 'builder', owner_user_id: 'alice', timeout_seconds: 600, enabled: 1 });
  db.prepare("INSERT INTO nodes(id,workspace_id,bot_id,kind,title,created_at,scheduled_only_job_id) VALUES('run-node','ws','builder','chat','News',1,'job')").run();
  world.next('run-node', turn => { assert.match(turn.header, /a run of your routine/); return 'Rain tomorrow.'; });
  await world.type('run-node', 'Read it');
  insert('scheduled_job_runs', { id: 'run-1', job_id: 'job', workspace_id: 'ws', trigger: 'scheduled', status: 'succeeded', node_id: 'run-node', turn_id: world.turnsOf('run-node')[0]!.turnId });
  insert('scheduled_job_runs', { id: 'run-2', job_id: 'job', workspace_id: 'ws', trigger: 'scheduled', status: 'succeeded', node_id: 'run-node', turn_id: world.turnsOf('run-node')[0]!.turnId });
  const finished = (id: string, outcome: 'spoke' | 'nothing') => runInTransaction(() => botRoutines.finished(repo.getJob('job')!.record, repo.getRun(id)!, Date.now(), { outcome }));
  finished('run-1', 'spoke'); finished('run-2', 'nothing');
  const said = () => (db.prepare("SELECT m.content FROM messages m WHERE m.node_id='builder-main' AND m.role='assistant'").all() as Array<{ content: string }>).map(row => row.content);
  await world.until(() => (db.prepare("SELECT routine_news AS n FROM scheduled_job_runs WHERE id='run-1'").get() as { n: number }).n === 0, 'the news is posted');
  assert.deepEqual(said(), ['Rain tomorrow.']);
  db.prepare("UPDATE scheduled_job_runs SET routine_news=1 WHERE id='run-1'").run();
  await botRoutines.tick(Date.now());
  await world.until(() => (db.prepare("SELECT routine_news AS n FROM scheduled_job_runs WHERE id='run-1'").get() as { n: number }).n === 0, 'it is found there');
  assert.deepEqual(said(), ['Rain tomorrow.'], 'the crash between the post and its mark says it once');
  assert.equal(world.turnsOf('builder-main').length, 0, 'a post is not a turn of the agent');
  await world.type('builder-main', 'Umbrella?');
  assert.match(world.turnsOf('builder-main')[0]!.header, /A routine of yours wrote here: Rain tomorrow\./);
  await assert.rejects(chatHub.postSelfMessage({ chatId: 'run-node', nodeId: 'run-node', turnId: `${SAID_BY_ROUTINE}x`, text: 'x' }), /not an assistant conversation/);
});

test('list_tasks shows a Bot its own tasks only', async () => {
  const task = await world.start({}, turn => turn.tool(T.wait, { who: 'the bank' }).then(() => {}));
  await workTasks.open('alice', { botId: 'reviewer', title: 'Not yours', detail: '', operationId: 'other' });
  await world.quiet();
  const result = runPageTool('list_tasks', { ownerUserId: 'alice', workspaceId: 'ws', nodeId: 'builder-main', ownerKind: 'chat_node' }, { bot: 'reviewer' });
  assert.deepEqual(JSON.parse(result.content[0]!.text).items.map((item: { id: string }) => item.id), [task.id]);
  await world.quiet();
});

test('an archived Bot’s conversation opens no session, and a side talk opens an ordinary one', async () => {
  const task = await world.start({}, turn => turn.tool(T.wait, { who: 'the bank' }).then(() => {}));
  await world.quiet();
  getDb().prepare("INSERT INTO nodes(id,workspace_id,bot_id,parent_node_id,kind,title,created_at) VALUES('side','ws','builder',?,'chat','Side',1)").run(task.nodeId);
  assert.equal(botSessionBinding('side', 'alice'), null);
  assert.equal(botSessionBinding(task.nodeId!, 'alice')!.sessionOptions!.toolProfile!.restricted, undefined);
  assert.equal(botSessionBinding('builder-main', 'alice')!.sessionOptions!.toolProfile!.restricted, true);
  getDb().prepare("UPDATE bots SET archived_at=1 WHERE id='builder'").run();
  assert.throws(() => botSessionBinding('builder-main', 'alice'), /archived/);
});
