import { describe, expect, it } from 'vitest';
import type { BackgroundTaskInfo } from 'michi-shared';
import { initialWorkflowDomainState, workflowDomainReducer, type WorkflowDomainState } from './workflowDomain';

const task = (taskId: string): BackgroundTaskInfo => ({ taskId, kind: 'shell', description: taskId, status: 'running', startedAt: 1 });

describe('workflowDomainReducer: background tasks', () => {
  it('replaces a feed on a snapshot, sets the nodes a change names, and forgets the feed when it is unknown', () => {
    const update = (state: WorkflowDomainState, snapshot: boolean, nodes: Record<string, BackgroundTaskInfo[]>) =>
      workflowDomainReducer(state, { type: 'backgroundTasks', feedKey: 'feed', update: { snapshot, nodes } });
    let state = update(initialWorkflowDomainState, true, { n1: [task('a')] });
    state = update(state, false, { n2: [task('b')] });
    expect([...state.backgroundTasks.feed.keys()]).toEqual(['n1', 'n2']);
    state = update(state, false, { n1: [] });
    expect([...state.backgroundTasks.feed.keys()]).toEqual(['n2']);
    // A change that names nothing keeps the same state.
    expect(update(state, false, {})).toBe(state);
    state = update(state, true, {});
    expect(state.backgroundTasks.feed.size).toBe(0);
    state = workflowDomainReducer(state, { type: 'backgroundSubagentsUnknown', feedKey: 'feed' });
    expect(Object.hasOwn(state.backgroundTasks, 'feed')).toBe(false);
  });
});
