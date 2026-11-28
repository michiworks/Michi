import { afterEach, describe, expect, it } from 'vitest';
import { AgentRunCompletionMode, AgentRunInvocationMode, AgentRunStatus, AgentRunWaitingReason } from 'michi-shared';
import type { AgentRunDtoV1 } from 'michi-shared';

import {
  collectAgentRunNotifications, createAgentRunNotificationTracker, isAgentRunNotificationCurrent,
  isAgentRunNotificationServerDecided,
} from './agentRunNotifications';
import { agentResourceKey } from './agentIdentity';
import { noteServerAttentionCapabilities, resetServerAttentionStore } from '../services/serverAttentionStore';

function located(status: AgentRunStatus, waitingReason: AgentRunWaitingReason | null = null) {
  return {
    backendConnectionId: 'backend-a',
    value: {
      id: 'run-1', status, waitingReason, task: 'Inspect the change', invocationMode: AgentRunInvocationMode.Manual,
      parentNodeId: null, parentRunId: null,
      effectiveDefinition: { name: 'Reviewer' }, resultBundle: null,
    } as AgentRunDtoV1,
  };
}

describe('collectAgentRunNotifications', () => {
  it.each([{ parentNodeId: 'chat' }, { parentRunId: 'parent' }])('silences parent permission review on replay and still announces the next question (%o)', (parent) => {
    const tracker = createAgentRunNotificationTracker();
    const run = located(AgentRunStatus.Waiting, AgentRunWaitingReason.Permission);
    Object.assign(run.value, parent, { invocationMode: AgentRunInvocationMode.Delegated });
    expect(tracker.collect({ runs: [run] })).toEqual([]);
    expect(tracker.collect({ runs: [run] })).toEqual([]);
    for (const waitingReason of [AgentRunWaitingReason.UserInput, AgentRunWaitingReason.Context]) {
      const question = { ...run, value: { ...run.value, waitingReason } };
      expect(tracker.collect({ runs: [question] }).map((item) => item.attention)).toEqual(['needs_input']);
    }
    const workflow = { ...run, value: { ...run.value, workflowRunId: 'script' } };
    expect(tracker.collect({ runs: [workflow] }).map((item) => item.kind)).toEqual(['permission']);
  });

  it('leaves a delegated Run\'s completion to the parent that receives it', () => {
    const delegated = (completionMode: AgentRunCompletionMode, status = AgentRunStatus.Completed) => {
      const run = located(status);
      return { ...run, value: { ...run.value, parentNodeId: 'chat', invocationMode: AgentRunInvocationMode.Delegated, completionMode } };
    };
    for (const mode of [AgentRunCompletionMode.Wait, AgentRunCompletionMode.Wake]) {
      expect(collectAgentRunNotifications({ runs: [delegated(mode)], previous: {}, openedAt: 0 }).notifications, mode).toEqual([]);
      expect(collectAgentRunNotifications({ runs: [delegated(mode, AgentRunStatus.Failed)], previous: {}, openedAt: 0 }).notifications.map((item) => item.kind), mode).toEqual(['failed']);
    }
    for (const mode of [AgentRunCompletionMode.Detach, AgentRunCompletionMode.Notify]) {
      expect(collectAgentRunNotifications({ runs: [delegated(mode)], previous: {}, openedAt: 0 }).notifications.map((item) => item.kind), mode).toEqual(['completed']);
    }
  });

  it('notifies waiting, failure, and completion transitions once across replay', () => {
    let state = {};
    let result = collectAgentRunNotifications({ runs: [located(AgentRunStatus.Waiting, AgentRunWaitingReason.Permission)], previous: state, openedAt: 0 });
    expect(result.notifications.map((item) => item.kind)).toEqual(['permission']);
    state = result.state;
    result = collectAgentRunNotifications({ runs: [located(AgentRunStatus.Waiting, AgentRunWaitingReason.Permission)], previous: state, openedAt: 0 });
    expect(result.notifications).toEqual([]);
    result = collectAgentRunNotifications({ runs: [located(AgentRunStatus.Failed)], previous: result.state, openedAt: 0 });
    expect(result.notifications.map((item) => item.kind)).toEqual(['failed']);
    result = collectAgentRunNotifications({ runs: [located(AgentRunStatus.Completed)], previous: result.state, openedAt: 0 });
    expect(result.notifications.map((item) => item.kind)).toEqual(['completed']);
  });

  it('holds a permission the parent agent decides until it moves to the user', () => {
    let result = collectAgentRunNotifications({ runs: [located(AgentRunStatus.Waiting, AgentRunWaitingReason.ParentInput)], previous: {}, openedAt: 0 });
    expect(result.notifications).toEqual([]);
    result = collectAgentRunNotifications({ runs: [located(AgentRunStatus.Waiting, AgentRunWaitingReason.Permission)], previous: result.state, openedAt: 0 });
    expect(result.notifications.map((item) => item.kind)).toEqual(['permission']);
  });

  it('tells the attention policy what kind of notice each one is', () => {
    const runs = [
      located(AgentRunStatus.Waiting, AgentRunWaitingReason.Permission),
      { ...located(AgentRunStatus.Waiting), backendConnectionId: 'backend-b' },
      { ...located(AgentRunStatus.Failed), backendConnectionId: 'backend-c' },
      { ...located(AgentRunStatus.Completed), backendConnectionId: 'backend-d' },
    ];
    const { notifications } = collectAgentRunNotifications({ runs, previous: {}, openedAt: 0 });
    expect(notifications.map((item) => [item.kind, item.attention])).toEqual([
      ['permission', 'needs_input'], ['waiting', 'needs_input'], ['failed', 'failed'], ['completed', 'finished'],
    ]);
  });

  it('says why a failed Run stopped, else what its task was, and what a completed one concluded', () => {
    const notice = (status: AgentRunStatus, overrides: Partial<AgentRunDtoV1>) => {
      const run = located(status);
      return collectAgentRunNotifications({ runs: [{ ...run, value: { ...run.value, ...overrides } }], previous: {}, openedAt: 0 }).notifications[0];
    };
    expect(notice(AgentRunStatus.Failed, { stopReason: { code: 'runtime_auth', message: 'unexpected status 403 Forbidden' } }))
      .toMatchObject({ title: 'Reviewer failed', body: 'unexpected status 403 Forbidden' });
    expect(notice(AgentRunStatus.Failed, {})).toMatchObject({ title: 'Reviewer failed', body: 'Inspect the change' });
    const resultBundle = { handoff: { conclusion: 'Done', artifactsOrChanges: '', unresolvedIssues: '' } } as AgentRunDtoV1['resultBundle'];
    expect(notice(AgentRunStatus.Completed, { resultBundle })).toMatchObject({ title: 'Reviewer completed', body: 'Done' });
  });

  it('retains replay dedupe in a per-window tracker', () => {
    const tracker = createAgentRunNotificationTracker();
    expect(tracker.collect({ runs: [located(AgentRunStatus.Completed)] })).toHaveLength(1);
    expect(tracker.collect({ runs: [located(AgentRunStatus.Completed)] })).toEqual([]);
  });

  it('does not announce again, after a reload, a Run that ended before the window opened', () => {
    const tracker = createAgentRunNotificationTracker({}, 1_000);
    const as = (id: string, status: AgentRunStatus, completedAt: number | null, waitingReason: AgentRunWaitingReason | null = null) => {
      const run = located(status, waitingReason);
      return { ...run, value: { ...run.value, id, completedAt } };
    };
    const kinds = (runs: ReturnType<typeof as>[]) => tracker.collect({ runs }).map((item) => item.kind);
    expect(kinds([as('failed-before', AgentRunStatus.Failed, 500), as('done-before', AgentRunStatus.Completed, 999)])).toEqual([]);
    expect(kinds([as('failed-after', AgentRunStatus.Failed, 1_000)])).toEqual(['failed']);
    // Seen running first, its end is announced whatever the backend's clock says.
    expect(kinds([as('live', AgentRunStatus.Running, null)])).toEqual([]);
    expect(kinds([as('live', AgentRunStatus.Failed, 900)])).toEqual(['failed']);
    // A question asked before the window opened still waits on the user.
    expect(kinds([as('asked', AgentRunStatus.Waiting, null, AgentRunWaitingReason.UserInput)])).toEqual(['waiting']);
  });

  it('is current only while the Run is still in the state that raised it', () => {
    const [waiting] = collectAgentRunNotifications({ runs: [located(AgentRunStatus.Waiting, AgentRunWaitingReason.Permission)], previous: {}, openedAt: 0 }).notifications;
    const key = agentResourceKey({ backendConnectionId: 'backend-a', id: 'run-1' });
    expect(isAgentRunNotificationCurrent(waiting!, { [key]: located(AgentRunStatus.Waiting, AgentRunWaitingReason.Permission) })).toBe(true);
    expect(isAgentRunNotificationCurrent(waiting!, { [key]: located(AgentRunStatus.Running) })).toBe(false);
    expect(isAgentRunNotificationCurrent(waiting!, {})).toBe(false);
  });
});

describe('isAgentRunNotificationServerDecided', () => {
  afterEach(() => resetServerAttentionStore());

  const notice = (status: AgentRunStatus, completionMode: AgentRunCompletionMode, waitingReason: AgentRunWaitingReason | null = null) => {
    const run = located(status, waitingReason);
    return collectAgentRunNotifications({ runs: [{ ...run, value: { ...run.value, completionMode } }], previous: {}, openedAt: 0 }).notifications[0]!;
  };

  it('leaves a notify-mode Run that ended to a backend that decides attention', () => {
    expect(isAgentRunNotificationServerDecided(notice(AgentRunStatus.Completed, AgentRunCompletionMode.Notify)), 'an older backend').toBe(false);
    noteServerAttentionCapabilities('backend-a', { attention: 'v1' });
    expect(isAgentRunNotificationServerDecided(notice(AgentRunStatus.Completed, AgentRunCompletionMode.Notify))).toBe(true);
    expect(isAgentRunNotificationServerDecided(notice(AgentRunStatus.Failed, AgentRunCompletionMode.Notify))).toBe(true);
    // The server announces neither a Run waiting on the user nor one it is not asked to notify about.
    expect(isAgentRunNotificationServerDecided(notice(AgentRunStatus.Waiting, AgentRunCompletionMode.Notify, AgentRunWaitingReason.Permission))).toBe(false);
    for (const mode of [AgentRunCompletionMode.Wait, AgentRunCompletionMode.Wake, AgentRunCompletionMode.Detach]) {
      expect(isAgentRunNotificationServerDecided(notice(AgentRunStatus.Completed, mode)), mode).toBe(false);
    }
  });
});
