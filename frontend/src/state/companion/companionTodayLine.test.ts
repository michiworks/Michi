import { afterEach, describe, expect, it, vi } from 'vitest';
import { companionItem, companionSnapshot } from '../../test/companionFixtures';
import { noteEndedWaits, resetEndedWaitsForTest } from '../endedWaits';
import type { ChatNodeState } from '../chatTypes';
import { companionTodayView, companionTodayWaitingRows } from './companionToday';
import {
  companionTodayItemAnswer,
  companionTodayLinePlace,
  companionTodaySteps,
  getCompanionTodayLine,
  leaveCompanionTodayItem,
  noteCompanionTodayItemOpened,
  resetCompanionTodayLineForTests,
  setCompanionTodayLineNote,
} from './companionTodayLine';

const NOW = 10_000_000;
const MIN = 60_000;

/** Five things that wait: two conversations (one row), a failed job, two CRs with comments (one row); and one that does not. */
const items = [
  companionItem('cr-new', { title: 'CR-2 needs attention', severity: 'digest', changedAt: NOW - 5 * MIN, facts: { cr: 'CR-2', title: 'Newer CR' } }),
  companionItem('job', {
    source: 'michi', subtype: 'michi_scheduled_failed', severity: 'now', title: 'Release notes failed', changedAt: NOW - 20 * MIN,
    target: { kind: 'node', workspaceId: 'ws', nodeId: 'run-node' }, facts: { jobId: 'j1', runId: 'r1', jobName: 'Release notes' },
  }),
  companionItem('ask', {
    source: 'michi', subtype: 'michi_waiting', severity: 'now', title: 'Pick a name', changedAt: NOW - 2 * MIN,
    target: { kind: 'node', workspaceId: 'ws', nodeId: 'n-ask' }, facts: { wait: 'question', nodeId: 'n-ask', waitingSince: NOW - 2 * MIN },
  }),
  companionItem('cr-old', { title: 'CR-1 needs attention', severity: 'digest', changedAt: NOW - 90 * MIN, facts: { cr: 'CR-1', title: 'Older CR' } }),
  companionItem('approve', {
    source: 'michi', subtype: 'michi_waiting', severity: 'now', title: 'Build the sync', changedAt: NOW - 30 * MIN,
    target: { kind: 'node', workspaceId: 'ws', nodeId: 'n-approve' }, facts: { wait: 'approval', nodeId: 'n-approve', waitingSince: NOW - 30 * MIN },
  }),
  companionItem('merged', { subtype: 'cr_merged', bucket: 'fyi', severity: 'silent', title: 'CR-9 merged' }),
];
const snapshot = companionSnapshot({ items });
const rows = () => companionTodayWaitingRows(snapshot.items, snapshot.settings.displayName, NOW);

afterEach(() => {
  resetCompanionTodayLineForTests();
  resetEndedWaitsForTest();
});

describe('companionTodaySteps', () => {
  it('counts what Today’s Needs you counts, in Today’s order: its rows from the top, a group’s items as the group lists them', () => {
    const view = companionTodayView({ items: snapshot.items, settings: snapshot.settings, activity: [] }, NOW);
    const today = [...view.waiting.rows, ...view.waiting.spill];
    const steps = companionTodaySteps(rows());
    // What interrupts first (the conversations, longest wait on top, then the job), then the CRs, oldest first.
    expect(steps.map((step) => step.item.id)).toEqual(['approve', 'ask', 'job', 'cr-old', 'cr-new']);
    expect(steps.map((step) => step.item.id)).toEqual(today.flatMap((entry) => entry.items.map((item) => item.id)));
    expect(steps).toHaveLength(view.waiting.count);
  });

  it('includes the rows Today folds under "N more need you", after the ones it shows', () => {
    const many = companionSnapshot({
      items: [
        ...items,
        companionItem('pipe', { source: 'pipeline', subtype: 'pipeline_blocked', severity: 'digest', title: 'MyService is blocked', changedAt: NOW - 200 * MIN, facts: { pipeline: 'MyService' } }),
        companionItem('review', { subtype: 'cr_review_requested', severity: 'digest', title: 'Review CR-7', changedAt: NOW - 300 * MIN, facts: { cr: 'CR-7' } }),
      ],
    });
    const view = companionTodayView({ items: many.items, settings: many.settings, activity: [] }, NOW);
    expect(view.waiting.spill.length).toBeGreaterThan(0);
    const steps = companionTodaySteps(companionTodayWaitingRows(many.items, many.settings.displayName, NOW));
    expect(steps.map((step) => step.item.id)).toEqual([...view.waiting.rows, ...view.waiting.spill].flatMap((entry) => entry.items.map((item) => item.id)));
    expect(steps).toHaveLength(view.waiting.count);
  });

  it('calls an item what its row calls it, and one of a group what its line in the group says', () => {
    const today = rows();
    const steps = companionTodaySteps(today);
    const job = today.find((entry) => entry.kind === 'job-failed')!;
    expect(steps.find((step) => step.item.id === 'job')!.title).toBe(job.title);
    const group = today.find((entry) => entry.kind === 'michi-waiting')!;
    expect(group.members).toHaveLength(2);
    expect(steps.find((step) => step.item.id === 'ask')!.title).toBe(group.members!.find((member) => member.items[0].id === 'ask')!.title);
  });
});

describe('companionTodayLinePlace', () => {
  it('says where the open item stands and which ones are beside it', () => {
    const steps = companionTodaySteps(rows());
    const second = companionTodayLinePlace(steps, 'ask')!;
    expect(second).toMatchObject({ index: 1, count: 5 });
    expect(second.previous?.item.id).toBe('approve');
    expect(second.next?.item.id).toBe('job');
    expect(companionTodayLinePlace(steps, 'approve')!.previous).toBeNull();
    expect(companionTodayLinePlace(steps, 'cr-new')!.next).toBeNull();
  });

  it('has no place for an item that is not one of Needs you’s, or for none', () => {
    const steps = companionTodaySteps(rows());
    expect(companionTodayLinePlace(steps, 'merged')).toBeNull();
    expect(companionTodayLinePlace(steps, null)).toBeNull();
  });
});

describe('the line’s state', () => {
  it('keeps the open item and the note in memory only: nothing is stored', () => {
    const local = vi.spyOn(Storage.prototype, 'setItem');
    noteCompanionTodayItemOpened(items[2], 'n-ask');
    setCompanionTodayLineNote({ word: 'Reviewed', id: 'job', version: 'v1', title: 'Release notes failed' });
    expect(getCompanionTodayLine()).toEqual({
      open: { item: items[2], nodeId: 'n-ask' },
      note: { word: 'Reviewed', id: 'job', version: 'v1', title: 'Release notes failed' },
    });
    expect(local).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    local.mockRestore();
  });

  it('keeps the note when another item opens, and drops both when the user leaves', () => {
    setCompanionTodayLineNote({ word: 'Answered', id: 'ask', title: 'Pick a name' });
    noteCompanionTodayItemOpened(items[1], null);
    expect(getCompanionTodayLine().note?.id).toBe('ask');
    leaveCompanionTodayItem();
    expect(getCompanionTodayLine()).toEqual({ open: null, note: null });
  });
});

describe('companionTodayItemAnswer', () => {
  const node = (patch: Partial<ChatNodeState>): ChatNodeState => ({ nodeId: 'n', status: 'streaming', messages: [], ...patch } as ChatNodeState);
  const permission = { requestId: 1, title: 'Run npm install', options: [] } as unknown as NonNullable<ChatNodeState['pendingPermission']>;
  const question = { requestId: 2, questions: [], answers: [] } as NonNullable<ChatNodeState['pendingUserInput']>;
  const approve = items[4];
  const ask = items[2];

  it('is nothing while the approval still waits, and for an item that is no waiting conversation', () => {
    const waiting = node({ nodeId: 'n-approve', pendingPermission: permission });
    expect(companionTodayItemAnswer(approve, { 'n-approve': waiting })).toBeNull();
    expect(companionTodayItemAnswer(items[0], {})).toBeNull();
    expect(companionTodayItemAnswer(null, {})).toBeNull();
  });

  it('reads an approval as answered when it clears and the turn goes on (Allow and Deny alike)', () => {
    const waiting = node({ nodeId: 'n-approve', pendingPermission: permission });
    const answered = node({ nodeId: 'n-approve', pendingPermission: null });
    noteEndedWaits('n-approve', waiting, answered, NOW);
    expect(companionTodayItemAnswer(approve, { 'n-approve': answered })).toBe('answered');
  });

  it('reads an approval a stopped turn cleared as ended, not answered', () => {
    const waiting = node({ nodeId: 'n-approve', pendingPermission: permission });
    const stopped = node({ nodeId: 'n-approve', pendingPermission: null, status: 'idle' });
    noteEndedWaits('n-approve', waiting, stopped, NOW);
    expect(companionTodayItemAnswer(approve, { 'n-approve': stopped })).toBe('ended');
  });

  it('reads a question as answered when its answers are kept, and as ended when it was skipped', () => {
    const waiting = node({ nodeId: 'n-ask', pendingUserInput: question });
    const answered = node({ nodeId: 'n-ask', pendingUserInput: { ...question, resolved: true, answers: [{ question: 'Name?', answer: 'Loomis' }] } });
    noteEndedWaits('n-ask', waiting, answered, NOW);
    expect(companionTodayItemAnswer(ask, { 'n-ask': answered })).toBe('answered');
    const skipped = node({ nodeId: 'n-ask', pendingUserInput: { ...question, resolved: true, answers: [] } });
    expect(companionTodayItemAnswer(ask, { 'n-ask': skipped })).toBe('ended');
  });

  it('ignores a wait that ended before this one began', () => {
    const waiting = node({ nodeId: 'n-approve', pendingPermission: permission });
    const cleared = node({ nodeId: 'n-approve', pendingPermission: null });
    noteEndedWaits('n-approve', waiting, cleared, NOW - 60 * MIN);
    expect(companionTodayItemAnswer(approve, { 'n-approve': cleared })).toBeNull();
  });
});
