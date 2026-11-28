import { describe, it, expect } from 'vitest';
import { deriveActivityData } from './ActivityView';
import type { ChatNodeState, Project } from '../../state/chatTypes';

describe('ActivityView time bucketing', () => {
  it('activity yesterday goes to "yesterday"', () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const yesterdayNoon = today.getTime() - 12 * 3600_000;
    const project: Project = {
      id: 'p1', name: 'One', createdAt: 0, activeTreeId: 't', chatIds: ['root'], edges: [],
      trees: [{ id: 't', rootNodeId: 'root', createdAt: 0, lastActiveAt: yesterdayNoon }],
    };
    const nodes = {
      root: { nodeId: 'root', chatId: null, projectId: 'p1', kind: 'chat', messages: [], followUps: [], status: 'idle' } as ChatNodeState,
    };
    expect(deriveActivityData([project], nodes).map((item) => item.bucket)).toEqual(['yesterday']);
  });
});
