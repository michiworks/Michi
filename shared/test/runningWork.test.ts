import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  RUNNING_WORK_EVENT,
  RUNNING_WORK_LIMITS,
  encodeRunningWorkFrame,
  parseRunningWorkFrame,
  type RunningWorkFrameV1,
} from '../src/index';

// The running-work wire contract: frames a window accepts, and the ones it drops.

const entry = { nodeId: 'n1', workspaceId: 'ws-1', subagents: 2, workflows: 1 };
const base = { protocol: 'v1', epoch: 'e1', seq: 3 } as const;

describe('running-work wire contract', () => {
  test('encodes one SSE frame that parses back to itself', () => {
    const frames: RunningWorkFrameV1[] = [
      { ...base, type: 'snapshot', entries: [entry] },
      { ...base, type: 'upsert', entry },
      { ...base, type: 'upsert', entry: { ...entry, commands: 2 } },
      { ...base, type: 'remove', nodeId: 'n1' },
    ];
    for (const frame of frames) {
      const encoded = encodeRunningWorkFrame(frame);
      assert.match(encoded, new RegExp(`^event: ${RUNNING_WORK_EVENT}\\ndata: [^\\n]+\\n\\n$`));
      assert.deepEqual(parseRunningWorkFrame(JSON.parse(encoded.split('\ndata: ')[1])), frame);
    }
  });

  test('drops frames of another protocol, without a cursor, or of an unknown type', () => {
    assert.equal(parseRunningWorkFrame({ ...base, protocol: 'v2', type: 'remove', nodeId: 'n1' }), null);
    assert.equal(parseRunningWorkFrame({ ...base, epoch: '', type: 'remove', nodeId: 'n1' }), null);
    assert.equal(parseRunningWorkFrame({ ...base, seq: -1, type: 'remove', nodeId: 'n1' }), null);
    assert.equal(parseRunningWorkFrame({ ...base, seq: 1.5, type: 'remove', nodeId: 'n1' }), null);
    assert.equal(parseRunningWorkFrame({ ...base, type: 'clear' }), null);
    assert.equal(parseRunningWorkFrame(null), null);
    assert.equal(parseRunningWorkFrame([]), null);
  });

  test('drops malformed entries and ids, and a whole snapshot with one of them', () => {
    assert.equal(parseRunningWorkFrame({ ...base, type: 'upsert', entry: { ...entry, subagents: -1 } }), null);
    assert.equal(parseRunningWorkFrame({ ...base, type: 'upsert', entry: { ...entry, commands: 1.5 } }), null);
    assert.equal(parseRunningWorkFrame({ ...base, type: 'upsert', entry: { ...entry, workspaceId: '' } }), null);
    assert.equal(parseRunningWorkFrame({ ...base, type: 'remove', nodeId: 'x'.repeat(RUNNING_WORK_LIMITS.idLength + 1) }), null);
    assert.equal(parseRunningWorkFrame({ ...base, type: 'snapshot', entries: [entry, { nodeId: 'n2' }] }), null);
    assert.equal(parseRunningWorkFrame({ ...base, type: 'snapshot', entries: 'n1' }), null);
    const tooMany = Array.from({ length: RUNNING_WORK_LIMITS.entries + 1 }, (_, i) => ({ ...entry, nodeId: `n${i}` }));
    assert.equal(parseRunningWorkFrame({ ...base, type: 'snapshot', entries: tooMany }), null);
  });

  test('keeps only the known fields', () => {
    const parsed = parseRunningWorkFrame({ ...base, type: 'upsert', entry: { ...entry, title: 'secret' }, extra: true });
    assert.deepEqual(parsed, { ...base, type: 'upsert', entry });
  });
});
