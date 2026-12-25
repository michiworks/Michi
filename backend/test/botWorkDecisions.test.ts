import { test } from 'node:test';
import assert from 'node:assert/strict';
import { botFixtures } from './helpers/botFixtures';
import { workDecisions } from '../src/services/bots/work/decisions';
import { botEvents } from '../src/services/bots/events';
import { runInTransaction } from '../src/services/db';

botFixtures();
const input = { botId: 'builder', nodeId: 'builder-main', taskId: null, source: 'question' as const,
  ref: 'cause', question: 'Choose', options: [{ label: 'First' }, { label: 'Second' }] };

test('decisions deduplicate, store visible labels and allow changing a Bot choice once', () => {
  const taken = workDecisions.take('alice', { ...input, pick: 0 });
  assert.equal(taken.answer, 'First');
  const calls: boolean[] = [];
  const off = workDecisions.onAnswer((_owner, _decision, { changed }) => calls.push(changed));
  try {
    const changed = workDecisions.answer('alice', taken.id, { option: 1, by: 'user' });
    assert.equal(changed.answer, 'Second'); assert.equal(changed.answeredBy, 'user');
    assert.deepEqual(calls, [true]);
    assert.deepEqual(workDecisions.answer('alice', taken.id, { text: 'Second', by: 'user' }), changed);
    assert.throws(() => workDecisions.answer('alice', taken.id, { text: 'Third', by: 'user' }), { code: 'conflict' });
  } finally { off(); }
  const asked = workDecisions.ask('alice', input);
  assert.deepEqual(workDecisions.ask('alice', { ...input, question: 'Duplicate' }), asked);
  assert.throws(() => workDecisions.take('alice', { ...input, stakes: 'pays', pick: 0 }), { code: 'forbidden' });
  assert.equal(workDecisions.get('bob', asked.id), null);
  assert.throws(() => workDecisions.answer('bob', asked.id, { text: 'No', by: 'user' }), { code: 'not_found' });
});

test('only live cards and approvals expire; writes and hooks roll back together', () => {
  const rows = (['question', 'run', 'card', 'approval'] as const).map(source => workDecisions.ask('alice', { ...input, source, ref: source }));
  workDecisions.expire('alice', input.nodeId);
  assert.deepEqual(rows.map(row => workDecisions.get('alice', row.id)!.status), ['open', 'open', 'expired', 'expired']);
  const off = workDecisions.onAnswer(() => { throw Error('Cannot wake'); });
  const frames: unknown[] = [], unsub = botEvents.subscribe('alice', e => frames.push(e));
  try {
    assert.throws(() => workDecisions.answer('alice', rows[0].id, { text: 'Answer', by: 'user' }), /Cannot wake/);
    assert.equal(workDecisions.get('alice', rows[0].id)!.status, 'open');
    assert.deepEqual(frames, []);
  } finally { off(); unsub(); }
  assert.throws(() => runInTransaction(() => { workDecisions.withdraw('alice', [rows[0].id, 'alien']); }), /alien/);
  assert.equal(workDecisions.get('alice', rows[0].id)!.status, 'open');
  workDecisions.settled('alice', 'run', 'run', 'Approved');
  assert.equal(workDecisions.get('alice', rows[1].id)!.answer, 'Approved');
});
