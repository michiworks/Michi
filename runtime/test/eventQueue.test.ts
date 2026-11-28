import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventQueue } from '../src/core/eventQueue';

describe('EventQueue', () => {
  it('dispose releases a blocked waiter with null', async () => {
    const q = new EventQueue(() => {});

    const pullPromise = q.pull();
    q.dispose();

    const result = await pullPromise;
    assert.equal(result, null);
  });

  it('takeBufferedThroughTurnEnd removes events through the first buffered turn_end, or changes nothing', async () => {
    const q = new EventQueue(() => {});
    try {
      q.push({ kind: 'chunk', text: 'a' });
      assert.equal(q.takeBufferedThroughTurnEnd(), null);
      q.push({ kind: 'turn_end', stopReason: 'error' });
      q.push({ kind: 'chunk', text: 'next' });
      assert.deepEqual(q.takeBufferedThroughTurnEnd(), { kind: 'turn_end', stopReason: 'error' });
      assert.deepEqual(await q.pull(), { kind: 'chunk', text: 'next' });
    } finally { q.dispose(); }
  });
});
