import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipCodePoints, codePoints, isBotsChangedEvent, nodePermissionForTier } from '../src/bots';

test('code points count emoji and CJK as one each', () => {
  assert.equal(codePoints('找原因'), 3);
  assert.equal(codePoints('👍🏽'), 2);
  assert.equal(clipCodePoints('一二三四五', 3), '一二三');
});

test('tiers map to node permission fields', () => {
  assert.deepEqual(nodePermissionForTier('approve_for_me'), { mode: 'ask', approveForMe: true });
  assert.deepEqual(nodePermissionForTier('yolo'), { mode: 'yolo', approveForMe: false });
});

test('a change event is read only when it is whole', () => {
  assert.equal(isBotsChangedEvent({ change: 'work', botId: 'b', workspaceId: 'w', at: 1 }), true);
  assert.equal(isBotsChangedEvent({ change: 'now', botId: 'b', workspaceId: 'w', now: { taskId: 't', now: null }, at: 1 }), true);
  assert.equal(isBotsChangedEvent({ change: 'now', botId: 'b', workspaceId: 'w', at: 1 }), false);
  assert.equal(isBotsChangedEvent({ change: 'other', botId: 'b', workspaceId: 'w' }), false);
});
