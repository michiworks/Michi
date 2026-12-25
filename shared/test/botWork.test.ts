import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type BotProfile, type DecisionDto, type WorkFacts, type WorkSuggestion, type WorkTask, type WorkTaskDto,
  botsOf, needsYou, onlyAsks, parseWorkCardOutput, sinceYouLeft, stepCount, stepsOf, suggestionsOf, taskGroups, topTask, taskMap, withWorkState,
} from '../src/botWork';

const task = (id: string, over: Partial<WorkTask> = {}): WorkTask => ({
  id, botId: 'travel', parentId: null, afterId: null, position: 0, title: id, detail: '', detailWas: null, place: over.parentId ? 'inline' : 'own',
  workspaceId: 'w', nodeId: over.parentId ? null : `n-${id}`, turnId: null, outcome: null, result: null, answer: null, did: [], why: null, words: [], waitsFor: null, checkAt: null,
  routineId: null, from: null, haltedAt: null, closedAt: over.outcome ? 9 : null, seenAt: null, createdAt: 0, updatedAt: 0, ...over,
});
const facts = (over: Partial<WorkFacts> = {}): WorkFacts => ({ openDecision: new Map(), busyNodes: new Set(), activeTurns: new Set(), ...over });
const states = (tasks: WorkTask[], over: Partial<WorkFacts> = {}) => new Map(withWorkState(tasks, facts(over)).map((t) => [t.id, t]));
const decision = (id: string, over: Partial<DecisionDto> = {}): DecisionDto => ({
  id, botId: 'travel', workspaceId: 'w', taskId: null, nodeId: 'n', source: 'question', ref: null, question: id, why: null, options: [], pick: null, act: null,
  stakes: 'none', answer: null, answeredBy: null, status: 'open', askedAt: 0, answeredAt: null, dueAt: null, seenAt: null, ...over,
});
const bot = (id: string, archivedAt: number | null = null) => ({ id, archivedAt }) as BotProfile;

test('a question on a step shows on the task it is in, over the work beside it', () => {
  const read = states([task('home'), task('flights', { parentId: 'home' }), task('gifts', { parentId: 'home', turnId: 't1' })],
    { openDecision: new Map([['flights', 'd1']]), activeTurns: new Set(['t1']) });
  assert.deepEqual(read.get('home')?.wait, { on: 'you', decisionId: 'd1' });
  assert.equal(read.get('home')?.state, 'needs_you');
  assert.equal(read.get('gifts')?.state, 'working');
});

test('an answered task goes on; an inline step works only in the turn that took it', () => {
  const tasks = [task('home'), task('a', { parentId: 'home', turnId: 'old' })];
  assert.equal(states(tasks, { activeTurns: new Set(['new']) }).get('a')?.state, 'waiting');
  assert.equal(states(tasks, { activeTurns: new Set(['old']) }).get('home')?.state, 'working');
  assert.equal(states(tasks, { busyNodes: new Set(['n-home']) }).get('home')?.state, 'working');
});

test('a stopped task stops everything in it, whatever still runs, and hides its questions', () => {
  const tasks = [task('home', { haltedAt: 5 }), task('a', { parentId: 'home', turnId: 't' }), task('done', { parentId: 'home', outcome: 'done' })];
  const read = states(tasks, { openDecision: new Map([['a', 'd1']]), activeTurns: new Set(['t']) });
  assert.equal(read.get('home')?.state, 'stopped');
  assert.equal(read.get('a')?.state, 'stopped');
  assert.equal(read.get('done')?.state, 'done');
  assert.deepEqual(needsYou({ bots: [bot('travel')], tasks: [...read.values()], decisions: [decision('d1', { taskId: 'a' })] }), []);
});

test('waiting names who it waits for: someone outside, a step before it, or nobody', () => {
  const read = states([
    task('norway'), task('huts', { parentId: 'norway', waitsFor: 'Flåm', checkAt: 7 }), task('budget', { parentId: 'norway', afterId: 'huts' }), task('idle'),
  ]);
  assert.deepEqual(read.get('huts')?.wait, { on: 'outside', who: 'Flåm', checkAt: 7 });
  assert.deepEqual(read.get('budget')?.wait, { on: 'task', taskIds: ['huts'] });
  assert.deepEqual(read.get('norway')?.wait, { on: 'outside', who: 'Flåm', checkAt: 7 });
  assert.deepEqual(read.get('idle')?.wait, { on: 'nobody' });
});

test('a task whose open steps all have nobody to wait for has nobody either', () => {
  assert.deepEqual(states([task('home'), task('a', { parentId: 'home' })]).get('home')?.wait, { on: 'nobody' });
});

test('rows that name each other as parents do not hang a window', () => {
  assert.equal(states([task('a', { parentId: 'b' }), task('b', { parentId: 'a' })]).size, 2);
  assert.equal(topTask(taskMap([task('a', { parentId: 'b' }), task('b', { parentId: 'a' })]), 'a')?.id !== undefined, true);
});

test('Needs you: what is due comes first, then what waited longest; archived Bots are quiet', () => {
  const decisions = [decision('late', { askedAt: 1 }), decision('due', { askedAt: 9, dueAt: 20 }), decision('later', { askedAt: 5 }),
    decision('gone', { botId: 'old' }), decision('shut', { status: 'withdrawn' })];
  assert.deepEqual(needsYou({ bots: [bot('travel'), bot('old', 3)], tasks: [], decisions }).map((d) => d.id), ['due', 'late', 'later']);
});

test('Since you left: results and failures not seen, what the Bot took, and nothing for an uneventful end', () => {
  const tasks = states([
    task('passports', { outcome: 'done', result: 'Ready', closedAt: 5 }), task('quiet', { outcome: 'done', result: null }),
    task('seen', { outcome: 'done', result: 'x', seenAt: 6 }), task('broke', { outcome: 'failed', closedAt: 8 }), task('dropped', { outcome: 'dropped', result: 'x' }),
  ]);
  const news = sinceYouLeft({ tasks: [...tasks.values()], decisions: [decision('p', { status: 'answered', answeredBy: 'bot' }), decision('u', { status: 'answered', answeredBy: 'user' })] }, 'travel');
  assert.deepEqual(news.tasks.map((t) => t.id), ['broke', 'passports']);
  assert.deepEqual(news.picked.map((d) => d.id), ['p']);
});

test('steps read in order and a dropped one is counted by neither side', () => {
  const tasks = [task('t'), task('b', { parentId: 't', position: 2 }), task('a', { parentId: 't', position: 1, outcome: 'done' }), task('x', { parentId: 't', position: 3, outcome: 'dropped' })];
  assert.deepEqual(stepsOf(tasks, 't').map((s) => s.id), ['a', 'b', 'x']);
  assert.deepEqual(stepCount(stepsOf(tasks, 't')), { done: 1, all: 2 });
});

test('the Bots of a task, its owner first', () => {
  assert.deepEqual(botsOf([task('t', { botId: 'builder' }), task('a', { parentId: 't', botId: 'front' }), task('b', { parentId: 'a', botId: 'builder' }), task('c', { parentId: 't', botId: 'tester', position: 1 })], 't'),
    ['builder', 'front', 'tester']);
});

test('only a question leaves the step running', () => {
  for (const text of ['how is it going?', '进度怎么样了', '到哪一步了', 'Is Otaru far from the airport?', '这家有早餐吗', 'status']) assert.equal(onlyAsks(text), true, text);
  for (const text of ['Make it two nights', 'Can you keep it under ¥20,000?', '能不能改成两晚？', '孩子也去', 'We are three now. Is that ok?', '要不换成小樽？', 'also check parking']) assert.equal(onlyAsks(text), false, text);
});

test('a card is drawn only from an output that names a task', () => {
  assert.deepEqual(parseWorkCardOutput('{"taskId":"t1","title":"Home"}'), { taskId: 't1', title: 'Home' });
  for (const value of ['{', null, { taskId: '' , title: 'x' }, { taskId: 't' }]) assert.equal(parseWorkCardOutput(value), null);
});

test('every task of a snapshot keeps its own row', () => {
  const read: WorkTaskDto[] = withWorkState([task('a', { detail: 'x' })], facts());
  assert.equal(read[0].detail, 'x');
});

test('the list of a Bot’s tasks: what is due first, a part another Bot handed to it, and of every Bot the top tasks alone', () => {
  const tasks = withWorkState([
    task('later', { createdAt: 1 }), task('first', { createdAt: 2 }), task('runs', { createdAt: 3 }), task('idle', { createdAt: 4 }),
    task('halted', { createdAt: 5, haltedAt: 6 }), task('old', { outcome: 'done', closedAt: 1 }), task('new', { outcome: 'dropped', closedAt: 2 }),
    task('site', { botId: 'builder' }), task('text', { parentId: 'site', place: 'own', nodeId: 'n-text' }), task('mine', { parentId: 'runs' }),
    task('lost', { botId: 'archived' }),
  ], facts({ openDecision: new Map([['later', 'd1'], ['first', 'd2']]), busyNodes: new Set(['n-runs']) }));
  const snapshot = { bots: [bot('travel'), bot('builder')], tasks, decisions: [decision('d1', { taskId: 'later', dueAt: 20 }), decision('d2', { taskId: 'first', dueAt: 10 })] };
  const ids = (botId: string | null) => Object.fromEntries(Object.entries(taskGroups(snapshot, botId)).map(([group, rows]) => [group, rows.map((row) => row.id)]));
  assert.deepEqual(ids('travel'), { needs_you: ['first', 'later'], working: ['runs'], waiting: ['text', 'idle', 'halted'], done: ['new', 'old'] });
  assert.deepEqual(ids(null), { needs_you: ['first', 'later'], working: ['runs'], waiting: ['site', 'idle', 'halted'], done: ['new', 'old'] });
});

test('a suggestion goes when its time is over', () => {
  const suggestions = [{ id: 'a', botId: 'travel', until: 10 }, { id: 'b', botId: 'builder', until: 20 }] as WorkSuggestion[];
  assert.deepEqual(suggestionsOf({ suggestions }, null, 9).map((one) => one.id), ['a', 'b']);
  assert.deepEqual(suggestionsOf({ suggestions }, null, 10).map((one) => one.id), ['b']);
  assert.deepEqual(suggestionsOf({ suggestions }, 'travel', 9).map((one) => one.id), ['a']);
});
