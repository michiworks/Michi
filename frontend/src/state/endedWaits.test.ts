import { afterEach, describe, expect, it } from 'vitest';
import { noteEndedWaits, resetEndedWaitsForTest, waitEndedHere } from './endedWaits';
import type { ChatNodeState } from './chatTypes';

afterEach(() => resetEndedWaitsForTest());

const approving = { nodeId: 'n1', messages: [], pendingPermission: { requestId: 1, title: 'Push', options: [] } } as unknown as ChatNodeState;
const idle = { ...approving, pendingPermission: null } as ChatNodeState;
const row = (wait: string, waitingSince: number) => ({ subtype: 'michi_waiting' as const, facts: { wait, nodeId: 'n1', waitingSince } });

describe('a conversation wait this window saw end', () => {
  it('takes Today’s row for it away, and only that wait’s', () => {
    expect(waitEndedHere(row('approval', 100), { n1: idle })).toBe(false);
    noteEndedWaits('n1', approving, idle, 500);
    expect(waitEndedHere(row('approval', 100), { n1: idle })).toBe(true);
    expect(waitEndedHere(row('question', 100), { n1: idle })).toBe(false);
    expect(waitEndedHere({ ...row('approval', 100), subtype: 'michi_stalled' }, { n1: idle })).toBe(false);
  });

  it('keeps a wait that began after it, or one the conversation holds again', () => {
    noteEndedWaits('n1', approving, idle, 500);
    expect(waitEndedHere(row('approval', 900), { n1: idle })).toBe(false);
    expect(waitEndedHere(row('approval', 100), { n1: approving })).toBe(false);
  });
});
