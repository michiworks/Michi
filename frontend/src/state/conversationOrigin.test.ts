import { describe, expect, it } from 'vitest';
import { jobRowJob, jobRowsShownBy, newestJobRuns, recentKindOf, type JobListing } from './conversationOrigin';
import { mapNodeRowScalars } from './chatHydration';
import { serializeNodeRow } from './workspacePersistenceRows';
import { backendEntityId } from '../config/backendIdentity';
import type { ChatNodeState, Project, Tree } from './chatTypes';

const node = (nodeId: string, extra: Partial<ChatNodeState> = {}) => ({
  nodeId, chatId: null, projectId: 'p1', kind: 'chat', messages: [], followUps: [], status: 'idle', ...extra,
}) as ChatNodeState;
const tree = (id: string, rootNodeId: string, createdAt: number, lastActiveAt = createdAt, extra: Partial<Tree> = {}): Tree =>
  ({ id, rootNodeId, createdAt, lastActiveAt, ...extra });
const project = (id: string, trees: Tree[], extra: Partial<Project> = {}): Project => ({
  id, name: id, createdAt: 0, activeTreeId: trees[0]?.id ?? null, chatIds: trees.map((t) => t.rootNodeId), edges: [], trees, ...extra,
});

describe('recentKindOf', () => {
  it('reads who started a root, and a claim makes it the person’s', () => {
    expect(recentKindOf(node('a')), 'no columns (an older backend)').toBe('yours');
    expect(recentKindOf(node('a', { origin: null, originJobId: null, claimedAt: null }))).toBe('yours');
    expect(recentKindOf(node('a', { origin: 'scheduled', originJobId: 'job-1' }))).toBe('scheduled');
    expect(recentKindOf(node('a', { origin: 'scheduled', originJobId: 'job-1', claimedAt: 5 }))).toBe('yours');
    expect(recentKindOf(node('a', { origin: 'michi' }))).toBe('michi');
    expect(recentKindOf(node('a', { origin: 'michi', claimedAt: 5 }))).toBe('yours');
    // No job to list it under: it does not leave Recent.
    expect(recentKindOf(node('a', { origin: 'scheduled', originJobId: null }))).toBe('yours');
    expect(recentKindOf(undefined)).toBe('yours');
  });

  it('hydrates the server’s columns read-only and never writes them back', () => {
    const marked = mapNodeRowScalars({ id: 'run', origin: 'scheduled', origin_job_id: 'job-1', claimed_at: 42 });
    expect([marked.origin, marked.originJobId, marked.claimedAt]).toEqual(['scheduled', 'job-1', 42]);
    const older = mapNodeRowScalars({ id: 'run' });
    expect([older.origin, older.originJobId, older.claimedAt]).toEqual([null, null, null]);
    expect(recentKindOf(older)).toBe('yours');
    const row = serializeNodeRow(project('p1', [tree('t', 'run', 1)]), { run: node('run', { origin: 'michi', originJobId: 'j', claimedAt: 1 }) }, 'run');
    expect(row).not.toHaveProperty('origin');
    expect(row).not.toHaveProperty('origin_job_id');
    expect(row).not.toHaveProperty('claimed_at');
  });
});

describe('newestJobRuns', () => {
  it('keeps each job’s newest run, claimed or not, among the listed threads', () => {
    const nodes = {
      old: node('old', { origin: 'scheduled', originJobId: 'job-1' }),
      mid: node('mid', { origin: 'scheduled', originJobId: 'job-1', claimedAt: 9 }),
      gone: node('gone', { origin: 'scheduled', originJobId: 'job-1', deletedAt: 1 }),
      other: node('other', { origin: 'scheduled', originJobId: 'job-2' }),
      hidden: node('hidden', { origin: 'scheduled', originJobId: 'job-3', scheduledOnlyJobId: 'job-3' }),
      mine: node('mine'),
    };
    const p1 = project('p1', [
      tree('t-old', 'old', 10, 99),
      tree('t-mid', 'mid', 20),
      tree('t-gone', 'gone', 30),
      tree('t-other', 'other', 5),
      tree('t-hidden', 'hidden', 5),
      tree('t-mine', 'mine', 50),
    ]);
    const runs = newestJobRuns([p1], nodes);
    expect([...runs.keys()].sort()).toEqual(['job-1', 'job-2']);
    // Newest by creation, not activity; a trashed run is not listed.
    expect(runs.get('job-1')?.tree.id).toBe('t-mid');
    expect(runs.get('job-2')?.tree.id).toBe('t-other');
  });

  it('names a remote workspace’s job as the job lists do', () => {
    const remote = backendEntityId('box', 'ws');
    const p = project(remote, [tree('t', 'run', 1)], { backendConnectionId: 'box' });
    const runs = newestJobRuns([p], { run: node('run', { origin: 'scheduled', originJobId: 'job-1' }) });
    expect([...runs.keys()]).toEqual([backendEntityId('box', 'job-1')]);
  });
});

describe('jobRowJob', () => {
  const machine = (over: Partial<JobListing> = {}): JobListing => ({ connectionId: 'local', jobs: [], loading: false, error: null, unavailable: false, ...over });
  const job = (id: string, over: Partial<JobListing['jobs'][number]> = {}) => ({ id, name: `Job ${id}`, enabled: true, autoPaused: false, visibility: 'workspace' as const, ...over });

  it('names a listed job, dims a paused one, and drops a gone or Scheduled-only one', () => {
    const machines = [machine({ jobs: [job('a'), job('b', { enabled: false }), job('c', { autoPaused: true }), job('d', { visibility: 'scheduled' })] })];
    expect(jobRowJob('a', machines)).toEqual({ kind: 'job', name: 'Job a', paused: false });
    expect(jobRowJob('b', machines)).toEqual({ kind: 'job', name: 'Job b', paused: true });
    expect(jobRowJob('c', machines)).toEqual({ kind: 'job', name: 'Job c', paused: true });
    expect(jobRowJob('d', machines)).toEqual({ kind: 'none' });
    expect(jobRowJob('deleted', machines)).toEqual({ kind: 'none' });
    expect(jobRowsShownBy(machines)('deleted')).toBe(false);
  });

  it('keeps the row of a job whose machine’s list is not known', () => {
    expect(jobRowJob('a', [machine({ loading: true })])).toEqual({ kind: 'unknown' });
    expect(jobRowJob('a', [machine({ error: 'offline' })])).toEqual({ kind: 'unknown' });
    expect(jobRowJob('a', [machine({ unavailable: true })])).toEqual({ kind: 'unknown' });
    // A remote machine no view asked for yet.
    expect(jobRowJob(backendEntityId('box', 'a'), [machine()])).toEqual({ kind: 'unknown' });
    expect(jobRowsShownBy([machine({ loading: true })])('a')).toBe(true);
  });
});
