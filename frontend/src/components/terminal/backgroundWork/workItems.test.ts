import { describe, expect, it } from 'vitest';
import { workSections, type WorkItem } from './workItems';

const item = (key: string, patch: Partial<WorkItem> = {}): WorkItem => ({
  key, ref: { nodeId: 'n', focus: { kind: 'subagent', sessionId: key } }, kind: 'agent', title: key, seed: key, state: 'running', reason: null, active: true, startedAt: 0, ...patch,
});
const ended = (key: string, endedAt: number, patch: Partial<WorkItem> = {}) => item(key, { active: false, state: 'done', endedAt, ...patch });
const keys = (items: readonly WorkItem[]) => items.map(({ key }) => key);

describe('workSections', () => {
  it('orders what needs the person: the longest wait, then failures and changes, the latest first', () => {
    const { needs } = workSections([
      ended('changes-old', 10, { reason: 'changes' }), ended('failed-old', 20, { reason: 'failed' }), item('asks-new', { reason: 'asks', startedAt: 9 }),
      ended('changes-new', 30, { reason: 'changes' }), ended('failed-new', 40, { reason: 'failed' }), item('asks-old', { reason: 'asks', startedAt: 3 }),
    ]);
    expect(keys(needs)).toEqual(['asks-old', 'asks-new', 'failed-new', 'failed-old', 'changes-new', 'changes-old']);
  });

  it('lists workflows, agents, then commands as they started, and the done ones latest first', () => {
    const { running, done, needs } = workSections([
      item('cmd', { kind: 'command' }), item('late', { startedAt: 5 }), item('early', { startedAt: 2 }), item('multi', { kind: 'multi', startedAt: 9 }),
      item('flow', { kind: 'workflow', startedAt: 7 }), ended('first', 10), ended('last', 30),
    ]);
    expect(needs).toEqual([]);
    expect(keys(running)).toEqual(['flow', 'multi', 'early', 'late', 'cmd']);
    expect(keys(done)).toEqual(['last', 'first']);
  });

  it('keeps an ended item among the running ones while a Run it started still runs', () => {
    const { running, done } = workSections([ended('parent', 5), ended('other', 6)], ({ key }) => key === 'parent');
    expect(keys(running)).toEqual(['parent']);
    expect(keys(done)).toEqual(['other']);
  });
});
