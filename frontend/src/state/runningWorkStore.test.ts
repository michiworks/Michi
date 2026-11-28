import { afterEach, describe, expect, it, vi } from 'vitest';
import { RUNNING_WORK_EVENT, type RunningWorkEntryV1, type RunningWorkFrameV1 } from 'michi-shared';
import { backendEntityId } from '../config/backendIdentity';
import {
  forgetRunningWorkConnection, openRunningWorkFeed, requireRunningWorkConnections, resetRunningWorkStore, runningWorkEntries,
  serverRunningWorkNodeIds, serverSubagentOnlyNodeIds, subscribeRunningWork,
} from './runningWorkStore';

const entry = (nodeId: string, patch: Partial<RunningWorkEntryV1> = {}): RunningWorkEntryV1 =>
  ({ nodeId, workspaceId: 'ws', subagents: 1, workflows: 0, ...patch });

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Body = DistributiveOmit<RunningWorkFrameV1, 'protocol' | 'epoch'> & { epoch?: string };

function frame(body: Body): string {
  return JSON.stringify({ protocol: 'v1', epoch: 'e1', ...body });
}

/** One feed attempt of `connectionId`: running_work frames and the feed's other frames. */
function attempt(connectionId = 'local') {
  const feed = openRunningWorkFeed(connectionId);
  return {
    feed,
    send: (body: Body) => feed.frame(RUNNING_WORK_EVENT, frame(body)),
    other: () => feed.frame('session_state', '{}'),
  };
}

const listed = () => {
  const ids = serverRunningWorkNodeIds();
  return ids ? [...ids].sort() : null;
};

afterEach(() => resetRunningWorkStore());

describe('runningWorkStore', () => {
  it('holds no list before any feed, and none while a feed has not sent its first frame', () => {
    expect(serverRunningWorkNodeIds()).toBeNull();
    attempt();
    expect(serverRunningWorkNodeIds()).toBeNull();
  });

  it('a snapshot first sets the list; upserts and removes change it in order', () => {
    const { send, other } = attempt();
    expect(send({ seq: 4, type: 'snapshot', entries: [entry('n1')] })).toBe(true);
    expect(other()).toBe(false);
    expect(listed()).toEqual(['n1']);
    send({ seq: 5, type: 'upsert', entry: entry('n2', { workflows: 1, subagents: 0 }) });
    send({ seq: 6, type: 'remove', nodeId: 'n1' });
    expect(listed()).toEqual(['n2']);
    expect(runningWorkEntries('local')).toEqual([entry('n2', { workflows: 1, subagents: 0 })]);
  });

  it('lists a conversation for its commands, and not as one its subagents alone keep running', () => {
    const { send } = attempt();
    send({ seq: 1, type: 'snapshot', entries: [entry('n1'), entry('n2', { commands: 1 }), entry('n3', { subagents: 0, commands: 2 })] });
    expect(listed()).toEqual(['n1', 'n2', 'n3']);
    expect([...serverSubagentOnlyNodeIds()]).toEqual(['n1']);
  });

  it('keeps the same Set until a conversation joins or leaves, and tells subscribers', () => {
    const listener = vi.fn();
    subscribeRunningWork(listener);
    const { send } = attempt();
    send({ seq: 0, type: 'snapshot', entries: [entry('n1')] });
    const first = serverRunningWorkNodeIds();
    send({ seq: 1, type: 'upsert', entry: entry('n1', { subagents: 3 }) });
    expect(serverRunningWorkNodeIds()).toBe(first);
    send({ seq: 2, type: 'remove', nodeId: 'n-unknown' });
    expect(serverRunningWorkNodeIds()).toBe(first);
    send({ seq: 3, type: 'upsert', entry: entry('n2') });
    expect(serverRunningWorkNodeIds()).not.toBe(first);
    expect(listener).toHaveBeenCalled();
  });

  it('a backend whose first frame is not the snapshot keeps no list (an older backend)', () => {
    const { send, other } = attempt();
    other();
    send({ seq: 0, type: 'snapshot', entries: [entry('n1')] });
    // A later snapshot in the same attempt is still taken: the backend does send the list.
    expect(listed()).toEqual(['n1']);

    const second = attempt();
    second.other();
    expect(serverRunningWorkNodeIds()).toBeNull();
  });

  it('an attempt that ends before its first frame leaves no list', () => {
    const { send, feed } = attempt();
    send({ seq: 0, type: 'snapshot', entries: [entry('n1')] });
    attempt().feed.close(false);
    expect(serverRunningWorkNodeIds()).toBeNull();
    feed.close(false);
    expect(serverRunningWorkNodeIds()).toBeNull();
  });

  it('a skipped number, another epoch or an unreadable frame drops the list until the next snapshot', () => {
    for (const bad of [
      (send: (body: Body) => boolean) => send({ seq: 3, type: 'upsert', entry: entry('n2') }),
      (send: (body: Body) => boolean) => send({ seq: 2, type: 'remove', nodeId: 'n1', epoch: 'e2' }),
      (send: (body: Body) => boolean) => send({ seq: 2, type: 'upsert', entry: { nodeId: '' } as RunningWorkEntryV1 }),
    ]) {
      resetRunningWorkStore();
      const { send } = attempt();
      send({ seq: 1, type: 'snapshot', entries: [entry('n1')] });
      bad(send);
      expect(serverRunningWorkNodeIds()).toBeNull();
      send({ seq: 2, type: 'upsert', entry: entry('n3') });
      expect(serverRunningWorkNodeIds(), 'later frames do not bring it back').toBeNull();
      attempt().send({ seq: 9, type: 'snapshot', entries: [entry('n4')] });
      expect(listed()).toEqual(['n4']);
    }
  });

  it('a delta as the first frame of an attempt is a gap', () => {
    attempt().send({ seq: 1, type: 'snapshot', entries: [entry('n1')] });
    attempt().send({ seq: 2, type: 'upsert', entry: entry('n2') });
    expect(serverRunningWorkNodeIds()).toBeNull();
  });

  it('keeps its last word while the feed reconnects, until the next snapshot; a stopped feed forgets its connection', () => {
    const first = attempt();
    first.send({ seq: 0, type: 'snapshot', entries: [entry('n1')] });
    first.feed.close(false);
    expect(listed()).toEqual(['n1']);
    const second = attempt();
    expect(listed(), 'the new attempt has not spoken yet').toEqual(['n1']);
    second.send({ seq: 0, type: 'snapshot', entries: [] });
    expect(listed()).toEqual([]);
    // Frames of the attempt that ended are ignored.
    first.send({ seq: 1, type: 'upsert', entry: entry('n9') });
    expect(listed()).toEqual([]);
    second.feed.close(true);
    expect(serverRunningWorkNodeIds()).toBeNull();
  });

  it('answers only while every connection holds a list, with this window\'s ids for remote conversations', () => {
    attempt('local').send({ seq: 0, type: 'snapshot', entries: [entry('n1')] });
    const remote = attempt('gw');
    expect(serverRunningWorkNodeIds(), 'the remote feed has not spoken').toBeNull();
    remote.send({ seq: 0, type: 'snapshot', entries: [entry('n1'), entry('n2')] });
    expect(listed()).toEqual(['n1', backendEntityId('gw', 'n1'), backendEntityId('gw', 'n2')].sort());
    remote.feed.close(true);
    expect(listed()).toEqual(['n1']);
  });

  it('answers only once every connection the workspaces name holds a list, also one whose feed has not opened', () => {
    requireRunningWorkConnections(['local', 'gw']);
    attempt('local').send({ seq: 0, type: 'snapshot', entries: [entry('n1')] });
    expect(serverRunningWorkNodeIds(), 'the remote feed has not opened: its running work is unknown').toBeNull();
    attempt('gw').send({ seq: 0, type: 'snapshot', entries: [] });
    expect(listed()).toEqual(['n1']);
    requireRunningWorkConnections(['local']);
    expect(listed()).toEqual(['n1']);
  });

  it('a stopped transport forgets its connection, also between attempts', () => {
    requireRunningWorkConnections(['local', 'gw']);
    attempt('local').send({ seq: 0, type: 'snapshot', entries: [entry('n1')] });
    const remote = attempt('gw');
    remote.send({ seq: 0, type: 'snapshot', entries: [entry('n2')] });
    remote.feed.close(false);
    expect(runningWorkEntries('gw')?.map((item) => item.nodeId), 'its last word while it reconnects').toEqual(['n2']);
    forgetRunningWorkConnection('gw');
    expect(runningWorkEntries('gw')).toBeNull();
    expect(serverRunningWorkNodeIds(), 'a workspace still names it').toBeNull();
    requireRunningWorkConnections(['local']);
    expect(listed()).toEqual(['n1']);
  });
});
