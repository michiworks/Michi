import { describe, expect, it } from 'vitest';
import type { ChatNodeState, Project } from '../chatTypes';
import { homeGreetingText, timeOfDayGreeting } from './homeGreeting';
import { homeWhen } from './homeNow';
import { workspacesByRecentUse } from './homeWorkspaceOrder';

const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 11, 12, 14, 20);

function node(nodeId: string, extra: Partial<ChatNodeState> = {}): ChatNodeState {
  return { nodeId, chatId: null, projectId: 'p1', kind: 'chat', title: nodeId, messages: [], followUps: [], status: 'idle', ...extra } as ChatNodeState;
}

describe('Home greeting (Q45)', () => {
  it('greets by the time of day', () => {
    expect([at(2026, 11, 12, 4), at(2026, 11, 12, 5), at(2026, 11, 12, 11, 59), at(2026, 11, 12, 12), at(2026, 11, 12, 18)].map(timeOfDayGreeting))
      .toEqual(['Good evening', 'Good morning', 'Good morning', 'Good afternoon', 'Good evening']);
  });

  it('uses Michi\'s latest line while it is fresh, then the time of day', () => {
    expect(homeGreetingText(NOW, { text: 'Two reviews came back overnight.', at: NOW - 3_600_000 })).toBe('Two reviews came back overnight.');
    // No fixed window: a line stands while Today is as it described it (Q08).
    const at = NOW - 5 * 3_600_000;
    const before = { changedAt: at - 60_000, resolvedAt: null };
    expect(homeGreetingText(NOW, { text: 'Two need you.', at }, [before])).toBe('Two need you.');
    expect(homeGreetingText(NOW, { text: 'Two need you.', at }, [before, { changedAt: at + 1, resolvedAt: null }])).toBe('Good afternoon');
    expect(homeGreetingText(NOW, { text: 'Two need you.', at }, [{ changedAt: at - 60_000, resolvedAt: at + 1 }])).toBe('Good afternoon');
    expect(homeGreetingText(NOW, { text: '  ', at: NOW })).toBe('Good afternoon');
    expect(homeGreetingText(NOW, null)).toBe('Good afternoon');
  });
});

describe('a row’s time', () => {
  it('reads the way the sidebar does: today\'s age, Yesterday, the weekday, then the date', () => {
    expect(homeWhen(NOW - 20_000, NOW)).toBe('Just now');
    expect(homeWhen(NOW - 5 * 60_000, NOW)).toBe('5m ago');
    expect(homeWhen(NOW - 2 * 3_600_000, NOW)).toBe('2h ago');
    expect(homeWhen(at(2026, 11, 11, 23), NOW)).toBe('Yesterday');
    expect(homeWhen(at(2026, 11, 10, 9), NOW)).toBe('Tue');
    expect(homeWhen(at(2026, 11, 3, 9), NOW)).toBe('Nov 3');
  });
});

describe('the workspace chip order', () => {
  const project = (id: string, extra: Partial<Project> = {}) =>
    ({ id, name: id, createdAt: 0, activeTreeId: null, chatIds: [], edges: [], trees: [], ...extra }) as unknown as Project;
  const tree = (id: string, rootNodeId: string, lastActiveAt: number, extra: object = {}) => ({ id, rootNodeId, createdAt: 0, lastActiveAt, ...extra });

  it('puts the active workspace first, then the most recently used; background runs and archived threads do not count', () => {
    const projects = [
      project('chatted', { chatIds: ['c'], trees: [tree('t-c', 'c', 30)] }),
      project('maintained', { chatIds: ['m', 's'], trees: [tree('t-m', 'm', 90), tree('t-s', 's', 80)] }),
      project('archived', { chatIds: ['o'], trees: [tree('t-o', 'o', 70, { archivedAt: 71 })] }),
      project('viewed', { chatIds: ['v'], trees: [tree('t-v', 'v', 10)] }),
      project('new', { createdAt: 40 }),
      project('active', { createdAt: 1 }),
    ];
    const nodes = {
      c: node('c'),
      m: node('m', { maintenanceJobId: 'job' }),
      s: node('s', { scheduledOnlyJobId: 'job', viewedAt: 0 }),
      o: node('o'),
      v: node('v', { viewedAt: 50 }),
    };
    expect(workspacesByRecentUse(projects, nodes, 'active').map((p) => p.id))
      .toEqual(['active', 'viewed', 'new', 'chatted', 'maintained', 'archived']);
  });
});
