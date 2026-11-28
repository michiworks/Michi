import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentRunDtoV1, AgentRunEventV1 } from 'michi-shared';
import { AgentRunEventType, AgentRunStatus } from 'michi-shared';
import type { AgentRunSubscriptionOptions } from '../services/api/agentRuns';
import { SseHttpError } from '../services/api/sseParser';
import { HttpResponseError } from '../services/api/httpError';
import {
  type AgentDomainApi, AgentDomainProvider, agentDomainReducer,
  initialAgentDomainState, useAgentDomain,
} from './agentDomain';
import { knownAgentRunParentNodeId } from './agentRunNotifications';
import { agentResourceKey, locatedAgentResource } from './agentIdentity';

const hash = 'a'.repeat(64);
const runFixture = (backend: string, overrides: Partial<AgentRunDtoV1> = {}) => locatedAgentResource(backend, {
  version: 1, id: 'same-run', ownerUserId: 'owner', workspaceId: `workspace-${backend}`, definitionId: null,
  definitionRevision: null,
  effectiveDefinition: { version: 1, name: 'Worker', description: 'Does work.', instructions: 'Do work.', runtimeProfile: { version: 1, runtimeId: 'pi' }, fallbackChain: [], capabilitySnapshot: { version: 1, entries: [] }, permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 0, maxConcurrentRuns: 1, maxWallTimeMs: 60_000, maxAttempts: 1 }, contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: false, allowArtifactContext: false, maxEstimatedChars: 10_000 } },
  invocationMode: 'delegated', completionMode: 'notify', parentRunId: null, parentNodeId: 'node-1', parentTurnId: 'turn-1', parentMessageId: 'message-1', parentToolCallId: null,
  task: 'Task', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null,
  executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp', sourceWorkspaceId: `workspace-${backend}`, snapshotHash: hash, createdAt: 1 },
  status: AgentRunStatus.Running, waitingReason: null, activeAttemptId: 'attempt-1', resultBundle: null,
  latestEventSeq: -1, createdAt: 1, startedAt: 1, completedAt: null, archivedAt: null, expiresAt: null,
  ...overrides,
} as AgentRunDtoV1);

function detail(resource: ReturnType<typeof runFixture>, events: AgentRunEventV1[] = []) {
  return locatedAgentResource(resource.backendConnectionId, { run: resource.value, events, interactions: [], attempts: [], delegation: null });
}

const statusEvent = (seq: number, from: AgentRunStatus, to: AgentRunStatus): AgentRunEventV1 => ({
  version: 1, runId: 'same-run', seq, attemptId: 'attempt-1', type: AgentRunEventType.RunStatusChanged,
  payload: { version: 1, from, to, waitingReason: null }, createdAt: 100 + seq,
});

describe('Agent domain reducer', () => {
  it('follows committed interaction and recovery events, even with late list and detail snapshots', () => {
    const resource = runFixture('local');
    const key = agentResourceKey({ backendConnectionId: 'local', id: resource.value.id });
    let state = agentDomainReducer(initialAgentDomainState, { type: 'upsert-runs', resources: [resource] });
    const apply = (seq: number, type: AgentRunEventType, payload: AgentRunEventV1['payload']) => {
      const event = { ...statusEvent(seq, AgentRunStatus.Running, AgentRunStatus.Waiting), type, payload };
      state = agentDomainReducer(state, { type: 'apply-event', backendConnectionId: 'local', event });
    };
    apply(0, AgentRunEventType.InteractionRequested, { kind: 'permission', request: {} });
    expect(state.runs[key].value.status).toBe('running');
    apply(1, AgentRunEventType.InteractionRequested, { interactionId: 'i', kind: 'user_input' });
    state = agentDomainReducer(state, { type: 'upsert-runs', resources: [resource] });
    expect(state.runs[key].value).toMatchObject({ status: 'waiting', waitingReason: 'user_input' });
    apply(2, AgentRunEventType.InteractionResolved, { interactionId: 'i', status: 'resolved' });
    expect(state.runs[key].value).toMatchObject({ status: 'running', waitingReason: null });
    apply(3, AgentRunEventType.RecoveryStarted, { attemptId: 'a' });
    state = agentDomainReducer(state, { type: 'replace-run-feed', resource, events: [] });
    expect(state.runs[key].value.status).toBe('recovering');
    expect(state.cursors[key]).toBe(3);
  });

  it('dedupes sequence numbers, rejects out-of-order events, and keeps terminal state idempotent', () => {
    const resource = runFixture('remote-a');
    let state = agentDomainReducer(initialAgentDomainState, { type: 'upsert-runs', resources: [resource] });
    state = agentDomainReducer(state, { type: 'apply-event', backendConnectionId: 'remote-a', event: statusEvent(0, AgentRunStatus.Running, AgentRunStatus.Completed) });
    expect(Object.values(state.runs)[0].value.status).toBe(AgentRunStatus.Completed);
    expect(state.cursors[agentResourceKey({ backendConnectionId: 'remote-a', id: 'same-run' })]).toBe(0);
    expect(agentDomainReducer(state, { type: 'apply-event', backendConnectionId: 'remote-a', event: statusEvent(0, AgentRunStatus.Running, AgentRunStatus.Completed) })).toBe(state);
    expect(agentDomainReducer(state, { type: 'apply-event', backendConnectionId: 'remote-a', event: statusEvent(2, AgentRunStatus.Completed, AgentRunStatus.Running) })).toBe(state);
    state = agentDomainReducer(state, { type: 'apply-event', backendConnectionId: 'remote-a', event: statusEvent(1, AgentRunStatus.Completed, AgentRunStatus.Running) });
    expect(Object.values(state.runs)[0].value.status).toBe(AgentRunStatus.Completed);
    expect(state.eventsByRun[agentResourceKey({ backendConnectionId: 'remote-a', id: 'same-run' })]).toHaveLength(2);
  });
});

describe('AgentDomainProvider subscriptions', () => {
  it('restores Runs past the first workspace page and discovers completions missed while disconnected', async () => {
    const pages = Array.from({ length: 100 }, (_, i) => runFixture('local', { id: `r${i}` }));
    let last = runFixture('local', { id: 'tail' });
    let feed!: AgentRunSubscriptionOptions;
    const api: AgentDomainApi = {
      listRuns: vi.fn(async (query) => query.cursor === 'r99' ? [last] : pages),
      getDetail: vi.fn(), getEvents: vi.fn(), spawnRun: vi.fn(), cancelRun: vi.fn(), sendInput: vi.fn(),
      subscribe: (_workspaceId, options) => { feed = options; return () => {}; },
    };
    const wrapper = ({ children }: { children: React.ReactNode }) => <AgentDomainProvider api={api}>{children}</AgentDomainProvider>;
    const { result } = renderHook(() => useAgentDomain(), { wrapper });
    act(() => { result.current.subscribeWorkspace('workspace-local'); });
    // Saved Runs are readable even if the first live connection fails.
    await act(async () => feed.onDisconnect?.(new Error('Live connection unavailable')));
    const key = agentResourceKey({ backendConnectionId: 'local', id: 'tail' });
    expect(result.current.state.runs[key].value.status).toBe(AgentRunStatus.Running);
    last = runFixture('local', { id: 'tail', status: AgentRunStatus.Completed, completedAt: 11, latestEventSeq: 5 });
    await act(async () => feed.onOpen?.());
    expect(result.current.state.runs[key].value.status).toBe(AgentRunStatus.Completed);
  });

  it('reconciles a sequence gap authoritatively and reports malformed frames without corrupting state', async () => {
    let subscription: AgentRunSubscriptionOptions | null = null;
    const authoritative = runFixture('local', { latestEventSeq: 2 });
    const getDetail = vi.fn(async () => detail(authoritative));
    const getEvents = vi.fn(async () => [statusEvent(0, AgentRunStatus.Running, AgentRunStatus.Completed)]);
    const api: AgentDomainApi = {
      listRuns: async () => [runFixture('local')], spawnRun: async () => runFixture('local'),
      getDetail, getEvents,
      subscribe: (_workspaceId, options) => { subscription = options; return () => {}; },
      sendInput: async () => {}, cancelRun: async () => {},
    };
    const wrapper = ({ children }: { children: React.ReactNode }) => <AgentDomainProvider api={api}>{children}</AgentDomainProvider>;
    const { result } = renderHook(() => useAgentDomain(), { wrapper });
    await act(async () => { await result.current.loadRuns({ version: 1, workspaceId: 'workspace-local' }); });
    act(() => { result.current.subscribeWorkspace('workspace-local'); });
    await act(async () => { await subscription!.onEnvelope({ version: 1, event: 'agent_run_event', runId: 'same-run', seq: 2, eventData: statusEvent(2, AgentRunStatus.Running, AgentRunStatus.Completed), gapAfterSeq: null, emittedAt: 10 }); });
    expect(getDetail).toHaveBeenCalledWith({ backendConnectionId: 'local', id: 'same-run' });
    expect(getEvents).toHaveBeenCalledWith({ backendConnectionId: 'local', id: 'same-run' }, -1);
    await waitFor(() => expect(result.current.state.cursors[agentResourceKey({ backendConnectionId: 'local', id: 'same-run' })]).toBe(0));
    const before = result.current.state.runs;
    act(() => { subscription!.onMalformed?.(new Error('wrong version'), '{}'); });
    expect(result.current.state.runs).toBe(before);
    expect(result.current.state.errors.at(-1)).toBe('wrong version');
  });

  it('reconnects with backoff from the cursors applied since, until the workspace is refused or released', async () => {
    vi.useFakeTimers();
    try {
      const feeds: AgentRunSubscriptionOptions[] = [];
      const api: AgentDomainApi = {
        listRuns: async () => [runFixture('local')], spawnRun: async () => runFixture('local'),
        getDetail: async () => detail(runFixture('local')), getEvents: async () => [],
        subscribe: (_workspaceId, options) => { feeds.push(options); return () => {}; },
        sendInput: async () => {}, cancelRun: async () => {},
      };
      const wrapper = ({ children }: { children: React.ReactNode }) => <AgentDomainProvider api={api}>{children}</AgentDomainProvider>;
      const { result } = renderHook(() => useAgentDomain(), { wrapper });
      await act(async () => { await result.current.loadRuns({ version: 1, workspaceId: 'workspace-local' }); });
      let release = () => {};
      act(() => { release = result.current.subscribeWorkspace('workspace-local'); });
      await act(async () => { await feeds[0].onEnvelope({ version: 1, event: 'agent_run_event', runId: 'same-run', seq: 0, eventData: statusEvent(0, AgentRunStatus.Running, AgentRunStatus.Running), gapAfterSeq: null, emittedAt: 10 }); });

      act(() => feeds[0].onDisconnect?.(new Error('backend restarted')));
      act(() => { vi.advanceTimersByTime(999); });
      expect(feeds).toHaveLength(1);
      act(() => { vi.advanceTimersByTime(1); });
      expect(feeds).toHaveLength(2);
      expect(feeds[1].cursors).toEqual({ 'same-run': 0 });
      result.current.subscribeWorkspace('workspace-local')();
      expect(feeds, 'one feed per workspace while it reconnects').toHaveLength(2);

      act(() => feeds[1].onDisconnect?.());
      act(() => { vi.advanceTimersByTime(1_999); });
      expect(feeds, 'the delay doubles').toHaveLength(2);
      act(() => { vi.advanceTimersByTime(1); });
      expect(feeds).toHaveLength(3);
      act(() => { feeds[2].onOpen?.(); feeds[2].onDisconnect?.(); });
      act(() => { vi.advanceTimersByTime(1_000); });
      expect(feeds, 'an open feed starts the delay over').toHaveLength(4);

      act(() => feeds[3].onDisconnect?.(new SseHttpError(403)));
      act(() => { vi.advanceTimersByTime(60_000); });
      expect(feeds, 'a refused workspace is not retried').toHaveLength(4);

      act(() => { release = result.current.subscribeWorkspace('workspace-local'); });
      expect(feeds).toHaveLength(5);
      act(() => { feeds[4].onDisconnect?.(); release(); });
      act(() => { vi.advanceTimersByTime(60_000); });
      expect(feeds, 'a released feed is not retried').toHaveLength(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a Run deleted on the server from the cursors after a 404, and stops when nothing was dropped', async () => {
    vi.useFakeTimers();
    try {
      const feeds: AgentRunSubscriptionOptions[] = [];
      const getDetail = vi.fn(async () => { throw new HttpResponseError('not_found', 404); });
      const api: AgentDomainApi = {
        listRuns: async () => [runFixture('local')], spawnRun: async () => runFixture('local'),
        getDetail, getEvents: async () => [],
        subscribe: (_workspaceId, options) => { feeds.push(options); return () => {}; },
        sendInput: async () => {}, cancelRun: async () => {},
      };
      const wrapper = ({ children }: { children: React.ReactNode }) => <AgentDomainProvider api={api}>{children}</AgentDomainProvider>;
      const { result } = renderHook(() => useAgentDomain(), { wrapper });
      await act(async () => { await result.current.loadRuns({ version: 1, workspaceId: 'workspace-local' }); });
      act(() => { result.current.subscribeWorkspace('workspace-local'); });
      await act(async () => { await feeds[0].onEnvelope({ version: 1, event: 'agent_run_event', runId: 'same-run', seq: 0, eventData: statusEvent(0, AgentRunStatus.Running, AgentRunStatus.Running), gapAfterSeq: null, emittedAt: 10 }); });

      act(() => feeds[0].onDisconnect?.(new Error('backend restarted')));
      act(() => { vi.advanceTimersByTime(1_000); });
      expect(feeds[1].cursors).toEqual({ 'same-run': 0 });

      await act(async () => { feeds[1].onDisconnect?.(new SseHttpError(404)); await Promise.resolve(); await Promise.resolve(); });
      expect(getDetail).toHaveBeenCalledWith({ backendConnectionId: 'local', id: 'same-run' });
      act(() => { vi.advanceTimersByTime(1_000); });
      expect(feeds).toHaveLength(3);
      expect(feeds[2].cursors, 'the deleted Run is no longer resumed').toEqual({});

      await act(async () => { feeds[2].onDisconnect?.(new SseHttpError(404)); await Promise.resolve(); await Promise.resolve(); });
      act(() => { vi.advanceTimersByTime(60_000); });
      expect(feeds, 'a 404 with nothing left to drop is not retried').toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('AgentDomainProvider feed holds', () => {
  it('shares one feed per workspace and keeps it while a Run of it has not ended', async () => {
    let feed!: AgentRunSubscriptionOptions;
    const unsubscribed: string[] = [];
    let listed = [runFixture('local')];
    const subscribe = vi.fn((workspaceId: string, options: AgentRunSubscriptionOptions) => {
      feed = options;
      return () => { unsubscribed.push(workspaceId); };
    });
    const api: AgentDomainApi = {
      listRuns: vi.fn(async () => listed),
      getDetail: vi.fn(async () => detail(runFixture('local', { status: AgentRunStatus.Completed, completedAt: 100, latestEventSeq: 0 }),
        [statusEvent(0, AgentRunStatus.Running, AgentRunStatus.Completed)])),
      getEvents: vi.fn(), spawnRun: vi.fn(), cancelRun: vi.fn(), sendInput: vi.fn(),
      subscribe,
    };
    const wrapper = ({ children }: { children: React.ReactNode }) => <AgentDomainProvider api={api}>{children}</AgentDomainProvider>;
    const { result, unmount } = renderHook(() => useAgentDomain(), { wrapper });
    let first = () => {};
    let second = () => {};
    act(() => { first = result.current.subscribeWorkspace('workspace-local'); second = result.current.subscribeWorkspace('workspace-local'); });
    expect(subscribe).toHaveBeenCalledTimes(1);
    act(() => first());
    act(() => first());
    expect(unsubscribed, 'released twice, still one subscriber left').toEqual([]);

    // The snapshot brings a running Run: the workspace stays live after its last subscriber leaves.
    await act(async () => feed.onOpen?.());
    act(() => second());
    expect(unsubscribed).toEqual([]);
    expect(subscribe).toHaveBeenCalledTimes(1);

    await act(async () => { await feed.onEnvelope({ version: 1, event: 'agent_run_event', runId: 'same-run', seq: 0, eventData: statusEvent(0, AgentRunStatus.Running, AgentRunStatus.Completed), gapAfterSeq: null, emittedAt: 10 }); });
    expect(unsubscribed, 'the Run ended').toEqual(['workspace-local']);

    // A Run a later subscriber finds holds its workspace until the provider goes.
    listed = [runFixture('local', { id: 'next' })];
    act(() => { first = result.current.subscribeWorkspace('workspace-local'); });
    await act(async () => feed.onOpen?.());
    act(() => first());
    expect(unsubscribed).toEqual(['workspace-local']);
    unmount();
    expect(unsubscribed).toEqual(['workspace-local', 'workspace-local']);
  });
});

describe('knownAgentRunParentNodeId', () => {
  it('names the chat of a Run the mounted provider has loaded, for readers above it, and nothing once it unmounts', async () => {
    const api: AgentDomainApi = {
      listRuns: async () => [runFixture('remote-a')], spawnRun: async () => runFixture('remote-a'),
      getDetail: async () => detail(runFixture('remote-a')), getEvents: async () => [], subscribe: () => () => {},
      sendInput: async () => {}, cancelRun: async () => {},
    };
    const wrapper = ({ children }: { children: React.ReactNode }) => <AgentDomainProvider api={api}>{children}</AgentDomainProvider>;
    const { result, unmount } = renderHook(() => useAgentDomain(), { wrapper });
    const identity = { backendConnectionId: 'remote-a', id: 'same-run' };
    expect(knownAgentRunParentNodeId(identity)).toBeNull();
    await act(async () => { await result.current.loadRuns({ version: 1, workspaceId: 'workspace-remote-a' }); });
    expect(knownAgentRunParentNodeId(identity)).toBe('node-1');
    expect(knownAgentRunParentNodeId({ backendConnectionId: 'remote-b', id: 'same-run' }), 'another backend').toBeNull();
    unmount();
    expect(knownAgentRunParentNodeId(identity)).toBeNull();
  });
});
